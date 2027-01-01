//server/src/modules/seller-applications/seller-applications.service.js
//server/src/modules/seller-applications/seller-applications.service.js
import { randomBytes } from "node:crypto";
import { loadEnv } from "../../config/env.js";
import { createNotificationsService } from "../notifications/notifications.service.js";
import { runInTransaction } from "../../config/transactions.js";
import {
  SellerApplication,
  SELLER_APPLICATION_STATUSES,
} from "../../models/seller-application.model.js";
import { SellerApplicationMessage } from "../../models/seller-application-message.model.js";
import {
  SellerOnboardingPayment,
  ONBOARDING_PAYMENT_STATUSES,
} from "../../models/seller-onboarding-payment.model.js";
import { Store, STORE_STATUSES } from "../../models/store.model.js";
import { User } from "../../models/user.model.js";
import { ROLES } from "../../shared/roles.js";
import { slugify } from "../../shared/slug.js";
import {
  BusinessRuleError,
  ConflictError,
  ResourceNotFoundError,
} from "../../shared/api-errors.js";

export const DEFAULT_ONBOARDING_FEE_BDT = 1000;

function generateOnboardingTranId(now) {
  const stamp = now()
    .toISOString()
    .replace(/[-:TZ.]/g, "")
    .slice(0, 14);
  return `GBONB-${stamp}-${randomBytes(4).toString("hex").toUpperCase()}`;
}

function presentApplication(app, messages = [], payment = null) {
  return {
    id: String(app._id),
    userId: String(app.userId),
    businessName: app.businessName,
    storeName: app.storeName,
    storeSlug: app.storeSlug,
    phone: app.phone,
    address: app.address,
    documentUrl: app.documentUrl ?? null,
    documentPublicId: app.documentPublicId ?? null,
    status: app.status,
    adminNote: app.adminNote ?? null,
    approvedFeeAmount: app.approvedFeeAmount ?? null,
    reviewedAt: app.reviewedAt ?? null,
    activatedAt: app.activatedAt ?? null,
    createdStoreId: app.createdStoreId ? String(app.createdStoreId) : null,
    createdAt: app.createdAt,
    updatedAt: app.updatedAt,
    messages: messages.map((msg) => ({
      id: String(msg._id),
      senderId: String(msg.senderId),
      senderRole: msg.senderRole,
      message: msg.message,
      documentUrl: msg.documentUrl ?? null,
      createdAt: msg.createdAt,
    })),
    payment: payment
      ? {
          id: String(payment._id),
          tranId: payment.tranId,
          amount: payment.amount,
          currency: payment.currency,
          status: payment.status,
          gatewayUrl: payment.gatewayUrl ?? null,
          paidAt: payment.paidAt ?? null,
        }
      : null,
  };
}

export function createSellerApplicationsService({
  config = loadEnv(),
  applicationModel = SellerApplication,
  messageModel = SellerApplicationMessage,
  onboardingPaymentModel = SellerOnboardingPayment,
  storeModel = Store,
  userModel = User,
  runTransaction = runInTransaction,
  defaultFeeAmount = DEFAULT_ONBOARDING_FEE_BDT,
  now = () => new Date(),
  notificationsService = createNotificationsService(),
} = {}) {
  async function submitApplication(userId, input) {
    const activeOpen = await applicationModel.findOne({
      userId,
      status: {
        $in: [
          SELLER_APPLICATION_STATUSES.PENDING,
          SELLER_APPLICATION_STATUSES.NEEDS_INFO,
          SELLER_APPLICATION_STATUSES.APPROVED,
        ],
      },
    });
    if (activeOpen) {
      throw new ConflictError(
        "You already have an active seller application in progress.",
      );
    }

    const baseSlug = slugify(input.storeSlug || input.storeName) || "store";
    const existingSlug = await storeModel.findOne({ slug: baseSlug }).lean();
    const storeSlug = existingSlug
      ? `${baseSlug}-${randomBytes(2).toString("hex")}`
      : baseSlug;

    const app = await applicationModel.create({
      userId,
      businessName: input.businessName,
      storeName: input.storeName,
      storeSlug,
      phone: input.phone,
      address: input.address,
      documentUrl: input.documentUrl ?? null,
      documentPublicId: input.documentPublicId ?? null,
      status: SELLER_APPLICATION_STATUSES.PENDING,
    });
    await notificationsService.createNotification({
      recipientRole: ROLES.ADMIN,
      type: "seller_app.submitted",
      title: "New seller application",
      message: `${input.businessName} applied to open "${input.storeName}".`,
      actionUrl: "/admin/seller-applications",
      metadata: { applicationId: String(app._id), storeName: input.storeName },
    });

    await messageModel.create({
      applicationId: app._id,
      senderId: userId,
      senderRole: ROLES.CUSTOMER,
      message: `Submitted seller application for "${input.storeName}" (${input.businessName}).`,
      documentUrl: input.documentUrl ?? null,
    });

    return { application: presentApplication(app) };
  }

  async function listMyApplications(userId) {
    const apps = await applicationModel
      .find({ userId })
      .sort({ createdAt: -1 })
      .lean();
    const appIds = apps.map((a) => a._id);
    const [messages, payments] = await Promise.all([
      messageModel
        .find({ applicationId: { $in: appIds } })
        .sort({ createdAt: 1 })
        .lean(),
      onboardingPaymentModel
        .find({ applicationId: { $in: appIds } })
        .sort({ createdAt: -1 })
        .lean(),
    ]);

    const messagesByApp = new Map();
    for (const msg of messages) {
      const key = String(msg.applicationId);
      const list = messagesByApp.get(key) ?? [];
      list.push(msg);
      messagesByApp.set(key, list);
    }

    const paymentByApp = new Map();
    for (const pay of payments) {
      const key = String(pay.applicationId);
      if (!paymentByApp.has(key)) {
        paymentByApp.set(key, pay);
      }
    }

    return {
      items: apps.map((app) =>
        presentApplication(
          app,
          messagesByApp.get(String(app._id)) ?? [],
          paymentByApp.get(String(app._id)) ?? null,
        ),
      ),
    };
  }

  async function replyToApplication(userId, applicationId, input) {
    const app = await applicationModel.findOne({ _id: applicationId, userId });
    if (!app) {
      throw new ResourceNotFoundError("Seller application not found.");
    }
    if (
      app.status !== SELLER_APPLICATION_STATUSES.NEEDS_INFO &&
      app.status !== SELLER_APPLICATION_STATUSES.PENDING
    ) {
      throw new BusinessRuleError(
        "Replies are only allowed while an application is pending or needs info.",
      );
    }

    if (input.documentUrl) {
      app.documentUrl = input.documentUrl;
    }
    if (app.status === SELLER_APPLICATION_STATUSES.NEEDS_INFO) {
      app.status = SELLER_APPLICATION_STATUSES.PENDING;
    }
    await app.save();

    await messageModel.create({
      applicationId: app._id,
      senderId: userId,
      senderRole: ROLES.CUSTOMER,
      message: input.message,
      documentUrl: input.documentUrl ?? null,
    });

    const messages = await messageModel
      .find({ applicationId: app._id })
      .sort({ createdAt: 1 })
      .lean();
    return { application: presentApplication(app, messages) };
  }

  async function listAdminApplications({ status } = {}) {
    const filter = status ? { status } : {};
    const apps = await applicationModel
      .find(filter)
      .sort({ createdAt: -1 })
      .lean();
    const appIds = apps.map((a) => a._id);
    const messages = await messageModel
      .find({ applicationId: { $in: appIds } })
      .sort({ createdAt: 1 })
      .lean();
    const messagesByApp = new Map();
    for (const msg of messages) {
      const key = String(msg.applicationId);
      const list = messagesByApp.get(key) ?? [];
      list.push(msg);
      messagesByApp.set(key, list);
    }
    return {
      items: apps.map((app) =>
        presentApplication(app, messagesByApp.get(String(app._id)) ?? []),
      ),
    };
  }

  async function reviewApplication(adminUserId, applicationId, input) {
    const app = await applicationModel.findById(applicationId);
    if (!app) {
      throw new ResourceNotFoundError("Seller application not found.");
    }
    if (app.status === SELLER_APPLICATION_STATUSES.ACTIVATED) {
      throw new BusinessRuleError("Application is already activated.");
    }

    const reviewedAt = now();
    if (input.decision === "needs_info") {
      app.status = SELLER_APPLICATION_STATUSES.NEEDS_INFO;
      app.adminNote = input.note || "Additional information requested.";
      app.reviewedBy = adminUserId;
      app.reviewedAt = reviewedAt;
      await app.save();
    } else if (input.decision === "reject") {
      app.status = SELLER_APPLICATION_STATUSES.REJECTED;
      app.adminNote = input.note;
      app.reviewedBy = adminUserId;
      app.reviewedAt = reviewedAt;
      await app.save();
    } else if (input.decision === "approve") {
      app.status = SELLER_APPLICATION_STATUSES.APPROVED;
      app.adminNote = input.note || "Approved for onboarding fee payment.";
      app.approvedFeeAmount =
        typeof input.feeAmount === "number"
          ? input.feeAmount
          : defaultFeeAmount;
      app.reviewedBy = adminUserId;
      app.reviewedAt = reviewedAt;
      await app.save();
    }
    const notificationCopy =
      input.decision === "approve"
        ? {
            type: "seller_app.approved",
            title: "Seller application approved!",
            message: `Your store "${app.storeName}" is approved. Pay the onboarding fee (BDT ${app.approvedFeeAmount}) to activate your Seller Dashboard, or continue as a customer.`,
          }
        : input.decision === "needs_info"
          ? {
              type: "seller_app.needs_info",
              title: "More info needed for your seller application",
              message: app.adminNote,
            }
          : {
              type: "seller_app.rejected",
              title: "Seller application rejected",
              message: app.adminNote,
            };

    await notificationsService.createNotification({
      recipientUserId: app.userId,
      ...notificationCopy,
      actionUrl: "/become-seller",
      metadata: { applicationId: String(app._id), status: app.status },
    });

    if (input.note) {
      await messageModel.create({
        applicationId: app._id,
        senderId: adminUserId,
        senderRole: ROLES.ADMIN,
        message: input.note,
      });
    }

    const messages = await messageModel
      .find({ applicationId: app._id })
      .sort({ createdAt: 1 })
      .lean();
    return { application: presentApplication(app, messages) };
  }

  async function initOnboardingPayment(userId, applicationId) {
    const app = await applicationModel.findOne({ _id: applicationId, userId });
    if (!app) {
      throw new ResourceNotFoundError("Seller application not found.");
    }
    if (app.status !== SELLER_APPLICATION_STATUSES.APPROVED) {
      throw new BusinessRuleError(
        "Onboarding fee can only be initiated for an approved application.",
      );
    }

    const amount =
      typeof app.approvedFeeAmount === "number"
        ? app.approvedFeeAmount
        : defaultFeeAmount;
    const tranId = generateOnboardingTranId(now);
    const localCompleteUrl = `/api/v1/seller-applications/${app._id}/onboarding-payment/complete`;

    let gatewayUrl = localCompleteUrl;
    const { apiBaseUrl, storeId, storePassword } = config.SSLCOMMERZ ?? {};

    if (apiBaseUrl && storeId && storePassword) {
      const applicant = await userModel
        .findById(userId)
        .select("name email")
        .lean();
      const recipientName = applicant?.name || app.businessName || "Seller";
      const streetAddress = app.address?.street || "Bangladesh";
      const cityName = app.address?.city || "Dhaka";
      const countryName = app.address?.country || "Bangladesh";
      const serverOrigin =
        config.API_BASE_URL?.replace(/\/$/, "") ||
        "https://assignment10-server-e3w1.onrender.com";
      const callbackBase = `${serverOrigin}/api/v1/seller-applications/onboarding-payment/callback?applicationId=${encodeURIComponent(String(app._id))}`;

      const params = new URLSearchParams({
        store_id: storeId,
        store_passwd: storePassword,
        total_amount: String(amount),
        currency: "BDT",
        tran_id: tranId,
        success_url: `${callbackBase}&onboarding=success`,
        fail_url: `${callbackBase}&onboarding=fail`,
        cancel_url: `${callbackBase}&onboarding=cancel`,
        shipping_method: "Courier",
        product_name: `GreenBasket Seller Onboarding (${app.storeName})`,
        product_category: "Subscription",
        product_profile: "general",
        cus_name: recipientName,
        cus_email: applicant?.email || "seller@greenbasket.local",
        cus_add1: streetAddress,
        cus_city: cityName,
        cus_country: countryName,
        cus_phone: app.phone,
        ship_name: recipientName,
        ship_add1: streetAddress,
        ship_city: cityName,
        ship_country: countryName,
        ship_postcode: app.address?.postalCode || "1000",
      });

      const response = await fetch(
        `${String(apiBaseUrl).replace(/\/$/, "")}/gwprocess/v4/api.php`,
        {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: params.toString(),
        },
      );
      const data = await response.json();
      if (data?.status === "SUCCESS" && data?.GatewayPageURL) {
        gatewayUrl = data.GatewayPageURL;
      } else {
        throw new BusinessRuleError(
          data?.failedreason ||
            "Failed to initialize SSLCommerz onboarding session.",
        );
      }
    }

    const payment = await onboardingPaymentModel.create({
      applicationId: app._id,
      userId,
      tranId,
      amount,
      currency: "BDT",
      status: ONBOARDING_PAYMENT_STATUSES.INITIATED,
      gatewayUrl,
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

  async function handleOnboardingCallback({
    applicationId,
    outcome,
    gatewayPayload = {},
  }) {
    const app = await applicationModel.findById(applicationId);
    if (!app) {
      return null;
    }

    const tranId = gatewayPayload.tran_id
      ? String(gatewayPayload.tran_id)
      : null;
    const filter = tranId
      ? { applicationId: app._id, tranId }
      : { applicationId: app._id, status: ONBOARDING_PAYMENT_STATUSES.INITIATED };

    if (outcome === "fail") {
      await onboardingPaymentModel.findOneAndUpdate(
        filter,
        { $set: { status: ONBOARDING_PAYMENT_STATUSES.FAILED } },
        { sort: { createdAt: -1 } },
      );
    } else if (outcome === "cancel") {
      await onboardingPaymentModel.findOneAndUpdate(
        filter,
        { $set: { status: ONBOARDING_PAYMENT_STATUSES.CANCELLED } },
        { sort: { createdAt: -1 } },
      );
    }

    return { applicationId: String(app._id), outcome };
  }

  async function completeOnboardingPaymentAndActivate(userId, applicationId) {
    return runTransaction(async (session) => {
      const app = await applicationModel
        .findOne({ _id: applicationId, userId })
        .session(session);
      if (!app) {
        throw new ResourceNotFoundError("Seller application not found.");
      }

      if (app.status === SELLER_APPLICATION_STATUSES.ACTIVATED) {
        return {
          applicationId: String(app._id),
          status: SELLER_APPLICATION_STATUSES.ACTIVATED,
          storeId: app.createdStoreId ? String(app.createdStoreId) : null,
          idempotent: true,
        };
      }

      if (app.status !== SELLER_APPLICATION_STATUSES.APPROVED) {
        throw new BusinessRuleError(
          "Application must be approved before activation.",
        );
      }

      const paidAt = now();
      const amount =
        typeof app.approvedFeeAmount === "number"
          ? app.approvedFeeAmount
          : defaultFeeAmount;

      await onboardingPaymentModel.findOneAndUpdate(
        { applicationId: app._id, userId },
        {
          $setOnInsert: {
            applicationId: app._id,
            userId,
            tranId: generateOnboardingTranId(now),
            amount,
            currency: "BDT",
          },
          $set: {
            status: ONBOARDING_PAYMENT_STATUSES.PAID,
            paidAt,
          },
        },
        { upsert: true, new: true, session },
      );

      const user = await userModel.findById(userId).session(session);
      if (!user) {
        throw new ResourceNotFoundError("Applicant user not found.");
      }

      const nextRoles = new Set(
        Array.isArray(user.roles) ? user.roles : [ROLES.CUSTOMER],
      );
      nextRoles.add(ROLES.CUSTOMER);
      nextRoles.add(ROLES.STORE_MANAGER);
      user.roles = [...nextRoles];
      await user.save({ session });

      let store = await storeModel
        .findOne({ sellerApplicationId: app._id })
        .session(session);
      if (!store) {
        const [createdStore] = await storeModel.create(
          [
            {
              name: app.storeName,
              slug: app.storeSlug,
              description: `${app.businessName} official store`,
              phone: app.phone,
              address: app.address,
              managerId: user._id,
              sellerApplicationId: app._id,
              status: STORE_STATUSES.ACTIVE,
            },
          ],
          { session },
        );
        store = createdStore;
      }

      app.status = SELLER_APPLICATION_STATUSES.ACTIVATED;
      app.activatedAt = paidAt;
      app.createdStoreId = store._id;
      await app.save({ session });
      await notificationsService.createNotification({
        recipientUserId: userId,
        type: "seller_app.activated",
        title: "Welcome to your Seller Dashboard!",
        message: `Onboarding payment confirmed. "${app.storeName}" is now active.`,
        actionUrl: "/manager",
        metadata: { applicationId: String(app._id), storeId: String(store._id) },
      });

      return {
        applicationId: String(app._id),
        status: SELLER_APPLICATION_STATUSES.ACTIVATED,
        storeId: String(store._id),
        roles: user.roles,
      };
    });
  }

  return Object.freeze({
    submitApplication,
    listMyApplications,
    replyToApplication,
    listAdminApplications,
    reviewApplication,
    initOnboardingPayment,
    handleOnboardingCallback,
    completeOnboardingPaymentAndActivate,
  });
}