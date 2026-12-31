// server/src/modules/coupons/coupons.service.js
import {
  Coupon,
  COUPON_DISCOUNT_TYPES,
  normalizeCouponCode,
} from "../../models/coupon.model.js";
import {
  CouponRedemption,
  COUPON_REDEMPTION_STATUSES,
} from "../../models/coupon-redemption.model.js";
import {
  BusinessRuleError,
  ConflictError,
  ResourceNotFoundError,
} from "../../shared/api-errors.js";

function presentCoupon(coupon) {
  return {
    id: String(coupon._id),
    code: coupon.code,
    description: coupon.description ?? "",
    discountType: coupon.discountType,
    discountValue: coupon.discountValue,
    maxDiscountAmount: coupon.maxDiscountAmount ?? null,
    minSubtotal: coupon.minSubtotal,
    usageLimit: coupon.usageLimit ?? null,
    usedCount: coupon.usedCount,
    perUserLimit: coupon.perUserLimit,
    startsAt: coupon.startsAt ?? null,
    expiresAt: coupon.expiresAt ?? null,
    isActive: Boolean(coupon.isActive),
  };
}

export function computeCouponDiscount(coupon, eligibleAmount) {
  if (!eligibleAmount || eligibleAmount <= 0) {
    return 0;
  }

  let rawDiscount;
  if (coupon.discountType === COUPON_DISCOUNT_TYPES.PERCENTAGE) {
    rawDiscount = Math.floor((eligibleAmount * coupon.discountValue) / 100);
    if (
      coupon.maxDiscountAmount !== null &&
      coupon.maxDiscountAmount !== undefined
    ) {
      rawDiscount = Math.min(rawDiscount, coupon.maxDiscountAmount);
    }
  } else {
    rawDiscount = coupon.discountValue;
  }

  return Math.max(0, Math.min(rawDiscount, eligibleAmount));
}

export function createCouponsService({
  couponModel = Coupon,
  redemptionModel = CouponRedemption,
  now = () => new Date(),
} = {}) {
  async function listCoupons() {
    const coupons = await couponModel.find({}).sort({ createdAt: -1 }).lean();
    return { items: coupons.map(presentCoupon) };
  }

  async function createCoupon(input) {
    const code = normalizeCouponCode(input.code);
    try {
      const created = await couponModel.create({
        ...input,
        code,
        startsAt: input.startsAt ? new Date(input.startsAt) : null,
        expiresAt: input.expiresAt ? new Date(input.expiresAt) : null,
      });
      return { coupon: presentCoupon(created) };
    } catch (error) {
      if (error?.code === 11000) {
        throw new ConflictError("A coupon with this code already exists.");
      }
      throw error;
    }
  }

  async function updateCoupon(couponId, updates) {
    const setFields = {};
    for (const [key, value] of Object.entries(updates)) {
      if (value === undefined) continue;
      if (key === "startsAt" || key === "expiresAt") {
        setFields[key] = value ? new Date(value) : null;
      } else {
        setFields[key] = value;
      }
    }
    const updated = await couponModel
      .findByIdAndUpdate(couponId, { $set: setFields }, { new: true })
      .lean();
    if (!updated) {
      throw new ResourceNotFoundError("Coupon not found.");
    }
    return { coupon: presentCoupon(updated) };
  }

  async function evaluateCouponForUser(
    codeInput,
    userId,
    eligibleAmount,
    session,
  ) {
    const normalized = normalizeCouponCode(codeInput);
    if (!normalized) {
      return null;
    }

    const couponQuery = couponModel.findOne({ code: normalized });
    const coupon = session
      ? await couponQuery.session(session).lean()
      : await couponQuery.lean();

    if (!coupon || !coupon.isActive) {
      throw new BusinessRuleError("Coupon code is invalid or inactive.");
    }

    const currentTime = now();
    if (coupon.startsAt && new Date(coupon.startsAt) > currentTime) {
      throw new BusinessRuleError("Coupon is not active yet.");
    }
    if (coupon.expiresAt && new Date(coupon.expiresAt) < currentTime) {
      throw new BusinessRuleError("Coupon has expired.");
    }
    if (eligibleAmount < coupon.minSubtotal) {
      throw new BusinessRuleError(
        `This coupon requires a minimum order amount of ${coupon.minSubtotal} BDT.`,
      );
    }
    if (
      coupon.usageLimit !== null &&
      coupon.usageLimit !== undefined &&
      coupon.usedCount >= coupon.usageLimit
    ) {
      throw new BusinessRuleError("Coupon usage limit has been reached.");
    }

    const userCountQuery = redemptionModel.countDocuments({
      couponId: coupon._id,
      userId,
      status: {
        $in: [
          COUPON_REDEMPTION_STATUSES.RESERVED,
          COUPON_REDEMPTION_STATUSES.REDEEMED,
        ],
      },
    });
    const userRedemptionsCount = session
      ? await userCountQuery.session(session)
      : await userCountQuery;

    if (userRedemptionsCount >= coupon.perUserLimit) {
      throw new BusinessRuleError(
        "You have already reached the usage limit for this coupon.",
      );
    }

    const discountAmount = computeCouponDiscount(coupon, eligibleAmount);
    return { coupon, discountAmount };
  }

  async function reserveCouponForCheckout({
    codeInput,
    userId,
    checkoutId,
    eligibleAmount,
    session,
  }) {
    const evaluated = await evaluateCouponForUser(
      codeInput,
      userId,
      eligibleAmount,
      session,
    );
    if (!evaluated) {
      return { couponId: null, couponCode: null, discountAmount: 0 };
    }

    const { coupon, discountAmount } = evaluated;
    const filter = {
      _id: coupon._id,
      isActive: true,
      ...(coupon.usageLimit !== null && coupon.usageLimit !== undefined
        ? { usedCount: { $lt: coupon.usageLimit } }
        : {}),
    };

    const updatedCoupon = await couponModel.findOneAndUpdate(
      filter,
      { $inc: { usedCount: 1 } },
      { new: true, session },
    );
    if (!updatedCoupon) {
      throw new BusinessRuleError("Coupon is no longer available.");
    }

    await redemptionModel.create(
      [
        {
          couponId: coupon._id,
          userId,
          checkoutId,
          discountAmount,
          status: COUPON_REDEMPTION_STATUSES.RESERVED,
        },
      ],
      { session },
    );

    return {
      couponId: coupon._id,
      couponCode: coupon.code,
      discountAmount,
    };
  }

  return Object.freeze({
    listCoupons,
    createCoupon,
    updateCoupon,
    evaluateCouponForUser,
    reserveCouponForCheckout,
  });
}
