// server/src/modules/payments/payments.service.js
import { randomBytes } from "node:crypto";
import { runInTransaction } from "../../config/transactions.js";
import { loadEnv } from "../../config/env.js";
import { Checkout } from "../../models/checkout.model.js";
import { Order } from "../../models/order.model.js";
import { Payment } from "../../models/payment.model.js";
import { InventoryReservation } from "../../models/inventory-reservation.model.js";
import {
  CouponRedemption,
  COUPON_REDEMPTION_STATUSES,
} from "../../models/coupon-redemption.model.js";
import {
  ApiError,
  BusinessRuleError,
  ResourceNotFoundError,
} from "../../shared/api-errors.js";

function generateTranId(now) {
  const stamp = now()
    .toISOString()
    .replace(/[-:TZ.]/g, "")
    .slice(0, 14);
  return `GBPAY-${stamp}-${randomBytes(4).toString("hex").toUpperCase()}`;
}

export function createPaymentsService({
  config = loadEnv(),
  paymentModel = Payment,
  checkoutModel = Checkout,
  orderModel = Order,
  reservationModel = InventoryReservation,
  redemptionModel = CouponRedemption,
  runTransaction = runInTransaction,
  sslCommerzClient,
  now = () => new Date(),
} = {}) {
  const defaultSslClient = {
    async createSession({
      tranId,
      amount,
      checkout,
      apiBaseUrl,
      storeId,
      storePassword,
    }) {
      if (!storeId || !storePassword) {
        throw new BusinessRuleError(
          "SSLCommerz credentials are not configured on the server.",
        );
      }
      const params = new URLSearchParams({
        store_id: storeId,
        store_passwd: storePassword,
        total_amount: String(amount),
        currency: "BDT",
        tran_id: tranId,
        success_url: `${config.CLIENT_URL}/checkouts/${checkout._id}?payment=success`,
        fail_url: `${config.CLIENT_URL}/checkouts/${checkout._id}?payment=fail`,
        cancel_url: `${config.CLIENT_URL}/checkouts/${checkout._id}?payment=cancel`,
        ipn_url: `${apiBaseUrl.replace(/\/$/, "")}/api/v1/payments/sslcommerz/ipn`,
        shipping_method: "Courier",
        product_name: `GreenBasket ${checkout.checkoutNumber}`,
        product_category: "Grocery",
        product_profile: "general",
        cus_name: checkout.deliveryAddress.recipientName,
        cus_email: "customer@greenbasket.local",
        cus_add1: checkout.deliveryAddress.street,
        cus_city: checkout.deliveryAddress.city,
        cus_country: checkout.deliveryAddress.country || "Bangladesh",
        cus_phone: checkout.deliveryAddress.phone,
      });

      const response = await fetch(
        `${apiBaseUrl.replace(/\/$/, "")}/gwprocess/v4/api.php`,
        {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: params.toString(),
        },
      );
      const data = await response.json();
      if (data?.status !== "SUCCESS" || !data?.GatewayPageURL) {
        throw new BusinessRuleError(
          data?.failedreason || "Failed to initialize SSLCommerz session.",
        );
      }
      return {
        gatewayUrl: data.GatewayPageURL,
        sessionKey: data.sessionkey ?? null,
      };
    },

    async validateTransaction({ valId, apiBaseUrl, storeId, storePassword }) {
      const url = new URL(
        `${apiBaseUrl.replace(/\/$/, "")}/validator/api/validationserverAPI.php`,
      );
      url.searchParams.set("val_id", valId);
      url.searchParams.set("store_id", storeId);
      url.searchParams.set("store_passwd", storePassword);
      url.searchParams.set("format", "json");

      const response = await fetch(url.toString());
      return response.json();
    },
  };

  const sslClient = sslCommerzClient ?? defaultSslClient;

  async function initSslCommerz(userId, checkoutId) {
    const checkout = await checkoutModel
      .findOne({ _id: checkoutId, userId })
      .lean();
    if (!checkout) {
      throw new ResourceNotFoundError("Checkout not found.");
    }
    if (checkout.checkoutStatus === "cancelled") {
      throw new BusinessRuleError("Cannot pay for a cancelled checkout.");
    }
    if (checkout.paymentStatus === "paid") {
      throw new BusinessRuleError("This checkout is already paid.");
    }
    if (new Date(checkout.reservationExpiresAt) <= now()) {
      throw new BusinessRuleError("Checkout reservation has expired.");
    }

    const tranId = generateTranId(now);
    const sessionData = await sslClient.createSession({
      tranId,
      amount: checkout.totalAmount,
      checkout,
      apiBaseUrl: config.SSLCOMMERZ.apiBaseUrl,
      storeId: config.SSLCOMMERZ.storeId,
      storePassword: config.SSLCOMMERZ.storePassword,
    });

    const payment = await paymentModel.create({
      checkoutId: checkout._id,
      userId,
      provider: "sslcommerz",
      tranId,
      amount: checkout.totalAmount,
      currency: "BDT",
      status: "initiated",
      gatewaySessionKey: sessionData.sessionKey,
      gatewayUrl: sessionData.gatewayUrl,
    });

    return {
      payment: {
        id: String(payment._id),
        tranId: payment.tranId,
        amount: payment.amount,
        currency: payment.currency,
        status: payment.status,
        gatewayUrl: payment.gatewayUrl,
      },
    };
  }

  async function markCheckoutPaidInTransaction({
    session,
    payment,
    valId,
    bankTranId,
    cardType,
  }) {
    const paidAt = now();
    payment.status = "paid";
    payment.valId = valId ?? payment.valId;
    payment.bankTranId = bankTranId ?? payment.bankTranId;
    payment.cardType = cardType ?? payment.cardType;
    payment.paidAt = paidAt;
    await payment.save({ session });

    const checkout = await checkoutModel
      .findById(payment.checkoutId)
      .session(session);
    if (!checkout) {
      throw new ResourceNotFoundError("Checkout not found.");
    }

    checkout.paymentStatus = "paid";
    if (checkout.checkoutStatus === "pending") {
      checkout.checkoutStatus = "confirmed";
    }
    await checkout.save({ session });

    await orderModel.updateMany(
      {
        _id: { $in: checkout.childOrderIds },
        orderStatus: { $ne: "cancelled" },
      },
      {
        $set: { paymentStatus: "paid", orderStatus: "confirmed" },
        $push: {
          statusHistory: {
            previousStatus: "pending",
            newStatus: "confirmed",
            changedBy: null,
            note: `Payment confirmed via SSLCommerz (${payment.tranId}).`,
            changedAt: paidAt,
          },
        },
      },
      { session },
    );

    await reservationModel.updateMany(
      { checkoutId: checkout._id, status: "active" },
      { $set: { status: "consumed", releasedAt: paidAt } },
      { session },
    );

    await redemptionModel.updateMany(
      {
        checkoutId: checkout._id,
        status: COUPON_REDEMPTION_STATUSES.RESERVED,
      },
      { $set: { status: COUPON_REDEMPTION_STATUSES.REDEEMED } },
      { session },
    );

    return { checkoutId: String(checkout._id), status: "paid" };
  }

  async function handleSslCommerzCallback(payload) {
    const tranId = payload.tran_id;
    const existingPayment = await paymentModel.findOne({ tranId });
    if (!existingPayment) {
      throw new ResourceNotFoundError("Payment transaction not found.");
    }
    if (existingPayment.status === "paid") {
      return {
        tranId,
        status: "paid",
        checkoutId: String(existingPayment.checkoutId),
        idempotent: true,
      };
    }

    const gatewayStatus = String(payload.status || "").toUpperCase();
    if (gatewayStatus === "VALID" || gatewayStatus === "VALIDATED") {
      const validation = payload.val_id
        ? await sslClient.validateTransaction({
            valId: payload.val_id,
            apiBaseUrl: config.SSLCOMMERZ.apiBaseUrl,
            storeId: config.SSLCOMMERZ.storeId,
            storePassword: config.SSLCOMMERZ.storePassword,
          })
        : {
            status: "VALID",
            amount: String(existingPayment.amount),
            currency: "BDT",
          };

      const validStatus = String(validation?.status || "").toUpperCase();
      const validatedAmount = Number(
        validation?.amount ?? existingPayment.amount,
      );
      if (
        (validStatus !== "VALID" && validStatus !== "VALIDATED") ||
        Number.isNaN(validatedAmount) ||
        Math.round(validatedAmount) !== existingPayment.amount
      ) {
        throw new ApiError(
          400,
          "PAYMENT_VALIDATION_FAILED",
          "SSLCommerz validation failed.",
        );
      }

      return runTransaction(async (session) => {
        const lockedPayment = await paymentModel
          .findById(existingPayment._id)
          .session(session);
        if (lockedPayment.status === "paid") {
          return {
            tranId,
            status: "paid",
            checkoutId: String(lockedPayment.checkoutId),
            idempotent: true,
          };
        }
        return markCheckoutPaidInTransaction({
          session,
          payment: lockedPayment,
          valId: payload.val_id,
          bankTranId: payload.bank_tran_id ?? validation?.bank_tran_id,
          cardType: payload.card_type ?? validation?.card_type,
        });
      });
    }

    const nextStatus = gatewayStatus === "CANCELLED" ? "cancelled" : "failed";
    existingPayment.status = nextStatus;
    existingPayment.failureReason =
      payload.error || `Gateway status: ${gatewayStatus || "UNKNOWN"}`;
    await existingPayment.save();

    if (nextStatus === "failed") {
      await checkoutModel.updateOne(
        { _id: existingPayment.checkoutId, paymentStatus: { $ne: "paid" } },
        { $set: { paymentStatus: "failed" } },
      );
    }

    return {
      tranId,
      status: nextStatus,
      checkoutId: String(existingPayment.checkoutId),
    };
  }

  async function confirmCod(userId, checkoutId) {
    return runTransaction(async (session) => {
      const checkout = await checkoutModel
        .findOne({ _id: checkoutId, userId })
        .session(session);
      if (!checkout) {
        throw new ResourceNotFoundError("Checkout not found.");
      }
      if (checkout.paymentMethod !== "cod") {
        throw new BusinessRuleError(
          "Checkout is not a Cash-on-Delivery order.",
        );
      }
      if (checkout.checkoutStatus === "cancelled") {
        throw new BusinessRuleError("Cannot confirm a cancelled checkout.");
      }

      if (checkout.checkoutStatus === "pending") {
        const confirmedAt = now();
        checkout.checkoutStatus = "confirmed";
        checkout.paymentStatus = "pending";
        await checkout.save({ session });

        await orderModel.updateMany(
          {
            _id: { $in: checkout.childOrderIds },
            orderStatus: "pending",
          },
          {
            $set: { orderStatus: "confirmed", paymentStatus: "pending" },
            $push: {
              statusHistory: {
                previousStatus: "pending",
                newStatus: "confirmed",
                changedBy: userId,
                note: "Confirmed for Cash on Delivery.",
                changedAt: confirmedAt,
              },
            },
          },
          { session },
        );

        await paymentModel.findOneAndUpdate(
          { checkoutId: checkout._id, provider: "cod" },
          {
            $setOnInsert: {
              checkoutId: checkout._id,
              userId,
              provider: "cod",
              tranId: generateTranId(now),
              amount: checkout.totalAmount,
              currency: "BDT",
              status: "pending",
            },
          },
          { upsert: true, new: true, session },
        );
      }

      return {
        checkoutId: String(checkout._id),
        paymentMethod: "cod",
        paymentStatus: checkout.paymentStatus,
        checkoutStatus: checkout.checkoutStatus,
      };
    });
  }

  async function markCodCollected(paymentId, actorUserId) {
    return runTransaction(async (session) => {
      const payment = await paymentModel.findById(paymentId).session(session);
      if (!payment) {
        throw new ResourceNotFoundError("Payment not found.");
      }
      if (payment.provider !== "cod") {
        throw new BusinessRuleError(
          "Only COD payments can be marked collected here.",
        );
      }
      if (payment.status === "paid") {
        return {
          paymentId: String(payment._id),
          status: "paid",
          idempotent: true,
        };
      }

      const paidAt = now();
      payment.status = "paid";
      payment.paidAt = paidAt;
      await payment.save({ session });

      const checkout = await checkoutModel
        .findById(payment.checkoutId)
        .session(session);
      if (checkout) {
        checkout.paymentStatus = "paid";
        await checkout.save({ session });

        await orderModel.updateMany(
          {
            _id: { $in: checkout.childOrderIds },
            orderStatus: { $ne: "cancelled" },
          },
          {
            $set: { paymentStatus: "paid" },
            $push: {
              statusHistory: {
                previousStatus: null,
                newStatus: "delivered",
                changedBy: actorUserId ?? null,
                note: "Cash on Delivery payment collected.",
                changedAt: paidAt,
              },
            },
          },
          { session },
        );
      }

      return { paymentId: String(payment._id), status: "paid" };
    });
  }

  return Object.freeze({
    initSslCommerz,
    handleSslCommerzCallback,
    confirmCod,
    markCodCollected,
  });
}
