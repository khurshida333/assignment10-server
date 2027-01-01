// server/src/modules/manager/manager.service.js
import { loadEnv } from "../../config/env.js";
import { runInTransaction } from "../../config/transactions.js";
import { Store } from "../../models/store.model.js";
import { StoreProduct } from "../../models/store-product.model.js";
import { Product } from "../../models/product.model.js";
import { Order } from "../../models/order.model.js";
import { InventoryMovement } from "../../models/inventory-movement.model.js";
import {
  BusinessRuleError,
  ConflictError,
  ResourceNotFoundError,
} from "../../shared/api-errors.js";
import { createNotificationsService } from "../notifications/notifications.service.js";
import { createProductService } from "../products/product.service.js";

const ALLOWED_ORDER_TRANSITIONS = Object.freeze({
  pending: ["confirmed", "cancelled"],
  confirmed: ["processing", "cancelled"],
  processing: ["ready_for_delivery", "cancelled"],
  ready_for_delivery: ["out_for_delivery"],
  out_for_delivery: ["delivered"],
  delivered: [],
  cancelled: [],
});

export function createManagerService({
  config = loadEnv(),
  storeModel = Store,
  storeProductModel = StoreProduct,
  productModel = Product,
  orderModel = Order,
  movementModel = InventoryMovement,
  runTransaction = runInTransaction,
  notificationsService = createNotificationsService(),
  productService = createProductService({ config }),
  now = () => new Date(),
} = {}) {
  async function assertManagedStore(userId, storeId, session = null) {
    const query = storeModel.findOne({ _id: storeId, managerId: userId });
    const store = session ? await query.session(session) : await query;
    if (!store) {
      throw new ResourceNotFoundError("Managed store not found.");
    }
    return store;
  }

  async function listMyStores(userId) {
    const stores = await storeModel
      .find({ managerId: userId })
      .sort({ createdAt: -1 })
      .lean();
    return {
      items: stores.map((s) => ({
        id: String(s._id),
        name: s.name,
        slug: s.slug,
        description: s.description,
        logoUrl: s.logoUrl ?? null,
        bannerUrl: s.bannerUrl ?? null,
        phone: s.phone,
        email: s.email,
        status: s.status,
        address: s.address,
      })),
    };
  }

  async function updateStoreProfile(userId, storeId, updates) {
    const store = await assertManagedStore(userId, storeId);
    for (const [key, value] of Object.entries(updates)) {
      if (value !== undefined) {
        store[key] = value;
      }
    }
    await store.save();
    return {
      store: {
        id: String(store._id),
        name: store.name,
        slug: store.slug,
        description: store.description,
        logoUrl: store.logoUrl ?? null,
        bannerUrl: store.bannerUrl ?? null,
        phone: store.phone,
        email: store.email,
        status: store.status,
        address: store.address,
      },
    };
  }

  async function listStoreOffers(userId, storeId) {
    await assertManagedStore(userId, storeId);
    const offers = await storeProductModel
      .find({ storeId })
      .sort({ createdAt: -1 })
      .lean();
    const productIds = [...new Set(offers.map((o) => String(o.productId)))];
    const products = await productModel
      .find({ _id: { $in: productIds } })
      .select("name slug brand unit baseQuantity")
      .lean();
    const productMap = new Map(products.map((p) => [String(p._id), p]));

    return {
      items: offers.map((o) => {
        const product = productMap.get(String(o.productId));
        return {
          id: String(o._id),
          productId: String(o.productId),
          productName: product?.name ?? "Product",
          brand: product?.brand ?? "",
          unit: product?.unit ?? "",
          baseQuantity: product?.baseQuantity ?? null,
          sku: o.sku,
          regularPrice: o.regularPrice,
          discountedPrice: o.discountedPrice ?? null,
          stockOnHand: o.stockOnHand,
          reservedStock: o.reservedStock,
          availableStock: Math.max(0, o.stockOnHand - o.reservedStock),
          status: o.status,
        };
      }),
    };
  }

  async function createStoreOffer(userId, storeId, input) {
    await assertManagedStore(userId, storeId);
    const product = await productModel.findById(input.productId).lean();
    if (!product || !product.isActive) {
      throw new ResourceNotFoundError("Active product not found.");
    }
    if (
      input.discountedPrice !== null &&
      input.discountedPrice >= input.regularPrice
    ) {
      throw new BusinessRuleError(
        "discountedPrice must be less than regularPrice.",
      );
    }

    try {
      const offer = await storeProductModel.create({
        storeId,
        productId: input.productId,
        sku: input.sku,
        regularPrice: input.regularPrice,
        discountedPrice: input.discountedPrice,
        stockOnHand: input.stockOnHand,
        reservedStock: 0,
        status: input.status,
      });
      return { offerId: String(offer._id) };
    } catch (error) {
      if (error?.code === 11000) {
        throw new ConflictError(
          "An offer for this product or SKU already exists.",
        );
      }
      throw error;
    }
  }

  async function createProductAndOffer(userId, storeId, input, context = {}) {
    await assertManagedStore(userId, storeId);

    const product = await productService.createProduct(
      {
        name: input.name,
        slug: input.slug,
        brand: input.brand,
        description: input.description,
        categoryId: input.categoryId,
        unit: input.unit,
        baseQuantity: input.baseQuantity,
        images: input.images,
        comparisonGroupId: input.comparisonGroupId ?? null,
        attributes: input.attributes,
      },
      context,
    );

    const offer = await createStoreOffer(userId, storeId, {
      productId: product.id,
      sku: input.sku,
      regularPrice: input.regularPrice,
      discountedPrice: input.discountedPrice ?? null,
      stockOnHand: input.stockOnHand ?? 0,
      status: input.status ?? "active",
    });

    return { product, offer };
  }

  async function updateStoreOffer(userId, storeId, storeProductId, updates) {
    await assertManagedStore(userId, storeId);
    const offer = await storeProductModel.findOne({
      _id: storeProductId,
      storeId,
    });
    if (!offer) {
      throw new ResourceNotFoundError("Store offer not found.");
    }
    const nextRegular = updates.regularPrice ?? offer.regularPrice;
    const nextDiscount =
      updates.discountedPrice !== undefined
        ? updates.discountedPrice
        : offer.discountedPrice;
    if (nextDiscount !== null && nextDiscount >= nextRegular) {
      throw new BusinessRuleError(
        "discountedPrice must be less than regularPrice.",
      );
    }
    offer.regularPrice = nextRegular;
    offer.discountedPrice = nextDiscount;
    if (updates.status !== undefined) {
      offer.status = updates.status;
    }
    await offer.save();
    return {
      offer: {
        id: String(offer._id),
        regularPrice: offer.regularPrice,
        discountedPrice: offer.discountedPrice,
        status: offer.status,
      },
    };
  }

  async function adjustInventory(userId, storeId, storeProductId, input) {
    return runTransaction(async (session) => {
      await assertManagedStore(userId, storeId, session);
      const offer = await storeProductModel
        .findOne({ _id: storeProductId, storeId })
        .session(session);
      if (!offer) {
        throw new ResourceNotFoundError("Store offer not found.");
      }
      const stockBefore = offer.stockOnHand;
      const stockAfter = stockBefore + input.quantityDelta;
      if (stockAfter < offer.reservedStock) {
        throw new BusinessRuleError(
          `Stock cannot drop below reserved quantity (${offer.reservedStock}).`,
        );
      }
      offer.stockOnHand = stockAfter;
      await offer.save({ session });

      await movementModel.create(
        [
          {
            storeId,
            storeProductId,
            actorId: userId,
            type: input.type,
            quantityDelta: input.quantityDelta,
            stockBefore,
            stockAfter,
            note: input.note,
          },
        ],
        { session },
      );

      return {
        storeProductId: String(offer._id),
        stockOnHand: offer.stockOnHand,
        reservedStock: offer.reservedStock,
        availableStock: offer.stockOnHand - offer.reservedStock,
      };
    });
  }

  async function listInventoryMovements(userId, storeId) {
    await assertManagedStore(userId, storeId);
    const items = await movementModel
      .find({ storeId })
      .sort({ createdAt: -1 })
      .limit(100)
      .lean();
    return {
      items: items.map((m) => ({
        id: String(m._id),
        storeProductId: String(m.storeProductId),
        type: m.type,
        quantityDelta: m.quantityDelta,
        stockBefore: m.stockBefore,
        stockAfter: m.stockAfter,
        note: m.note,
        createdAt: m.createdAt,
      })),
    };
  }

  async function listLowStock(userId, storeId, threshold = 5) {
    await assertManagedStore(userId, storeId);
    const offers = await storeProductModel
      .find({
        storeId,
        $expr: {
          $lte: [{ $subtract: ["$stockOnHand", "$reservedStock"] }, threshold],
        },
      })
      .lean();
    return {
      items: offers.map((o) => ({
        id: String(o._id),
        sku: o.sku,
        stockOnHand: o.stockOnHand,
        reservedStock: o.reservedStock,
        availableStock: Math.max(0, o.stockOnHand - o.reservedStock),
      })),
    };
  }

  async function listManagerOrders(userId) {
    const stores = await storeModel
      .find({ managerId: userId })
      .select("_id")
      .lean();
    const storeIds = stores.map((s) => s._id);
    const orders = await orderModel
      .find({ storeId: { $in: storeIds } })
      .sort({ createdAt: -1 })
      .lean();
    return {
      items: orders.map((o) => ({
        id: String(o._id),
        orderNumber: o.orderNumber,
        storeId: String(o.storeId),
        orderStatus: o.orderStatus,
        paymentStatus: o.paymentStatus,
        totalAmount: o.totalAmount,
        itemCount: o.items.length,
        createdAt: o.createdAt,
      })),
    };
  }

  async function updateOrderStatus(userId, orderId, input) {
    const stores = await storeModel
      .find({ managerId: userId })
      .select("_id")
      .lean();
    const storeIds = stores.map((s) => s._id);
    const order = await orderModel.findOne({
      _id: orderId,
      storeId: { $in: storeIds },
    });
    if (!order) {
      throw new ResourceNotFoundError("Managed order not found.");
    }

    const allowed = ALLOWED_ORDER_TRANSITIONS[order.orderStatus] ?? [];
    if (!allowed.includes(input.orderStatus)) {
      throw new BusinessRuleError(
        `Cannot transition order from "${order.orderStatus}" to "${input.orderStatus}".`,
      );
    }

    const previousStatus = order.orderStatus;
    order.orderStatus = input.orderStatus;
    order.statusHistory.push({
      previousStatus,
      newStatus: input.orderStatus,
      changedBy: userId,
      note: input.note || `Updated by store manager to ${input.orderStatus}.`,
      changedAt: now(),
    });
    await order.save();

    await notificationsService.createNotification({
      recipientUserId: order.userId,
      type: "order.status_updated",
      title: `Order ${order.orderNumber} ${input.orderStatus.replaceAll("_", " ")}`,
      message:
        input.note ||
        `Your order ${order.orderNumber} status is now ${input.orderStatus.replaceAll("_", " ")}.`,
      actionUrl: `/orders/${order._id}`,
      metadata: {
        orderId: String(order._id),
        orderNumber: order.orderNumber,
        previousStatus,
        newStatus: input.orderStatus,
      },
    });

    return {
      order: {
        id: String(order._id),
        orderNumber: order.orderNumber,
        orderStatus: order.orderStatus,
        paymentStatus: order.paymentStatus,
      },
    };
  }

  async function getStoreAnalytics(userId, storeId) {
    const store = await assertManagedStore(userId, storeId);
    const [summary] = await orderModel.aggregate([
      { $match: { storeId: store._id } },
      {
        $group: {
          _id: null,
          totalOrders: { $sum: 1 },
          deliveredOrders: {
            $sum: { $cond: [{ $eq: ["$orderStatus", "delivered"] }, 1, 0] },
          },
          cancelledOrders: {
            $sum: { $cond: [{ $eq: ["$orderStatus", "cancelled"] }, 1, 0] },
          },
          grossRevenue: {
            $sum: {
              $cond: [
                { $ne: ["$orderStatus", "cancelled"] },
                "$totalAmount",
                0,
              ],
            },
          },
        },
      },
    ]);

    return {
      analytics: {
        storeId: String(store._id),
        totalOrders: summary?.totalOrders ?? 0,
        deliveredOrders: summary?.deliveredOrders ?? 0,
        cancelledOrders: summary?.cancelledOrders ?? 0,
        grossRevenue: summary?.grossRevenue ?? 0,
      },
    };
  }

  return Object.freeze({
    listMyStores,
    updateStoreProfile,
    listStoreOffers,
    createStoreOffer,
    createProductAndOffer,
    updateStoreOffer,
    adjustInventory,
    listInventoryMovements,
    listLowStock,
    listManagerOrders,
    updateOrderStatus,
    getStoreAnalytics,
  });
}