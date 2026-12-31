// server/src/modules/cart/cart.service.js
import { Category } from "../../models/category.model.js";
import { Cart } from "../../models/cart.model.js";
import { Product } from "../../models/product.model.js";
import {
  StoreProduct,
  STORE_PRODUCT_STATUSES,
} from "../../models/store-product.model.js";
import { Store, STORE_STATUSES } from "../../models/store.model.js";
import { calculateEffectivePrice } from "../products/pricing.js";
import {
  BusinessRuleError,
  ConflictError,
  ResourceNotFoundError,
  ApiError,
} from "../../shared/api-errors.js";

function isStockValid(offer) {
  return (
    Number.isSafeInteger(offer.stockOnHand) &&
    offer.stockOnHand >= 0 &&
    Number.isSafeInteger(offer.reservedStock) &&
    offer.reservedStock >= 0 &&
    offer.reservedStock <= offer.stockOnHand
  );
}

function effectivePrice(offer) {
  try {
    return calculateEffectivePrice(offer.regularPrice, offer.discountedPrice);
  } catch {
    return null;
  }
}

function hasDuplicateOfferItems(items) {
  const ids = items.map((item) => String(item.storeProductId));
  return new Set(ids).size !== ids.length;
}

export function createCartService({
  cartModel = Cart,
  storeProductModel = StoreProduct,
  productModel = Product,
  storeModel = Store,
  categoryModel = Category,
  now = () => new Date(),
} = {}) {
  async function getOrCreateCart(userId) {
    try {
      return await cartModel.findOneAndUpdate(
        { userId },
        { $setOnInsert: { userId, items: [] } },
        { upsert: true, returnDocument: "after", setDefaultsOnInsert: true },
      );
    } catch (error) {
      if (error?.code === 11000) {
        return cartModel.findOne({ userId });
      }
      throw error;
    }
  }

  async function saveCart(cart) {
    try {
      await cart.save();
    } catch (error) {
      if (error?.name === "VersionError") {
        throw new ConflictError(
          "Cart changed concurrently. Refresh and retry.",
        );
      }
      throw error;
    }
  }

  async function presentCart(cart) {
    const items = cart?.items ?? [];
    const offers = await storeProductModel
      .find({ _id: { $in: items.map((item) => item.storeProductId) } })
      .select(
        "_id productId storeId regularPrice discountedPrice stockOnHand reservedStock status",
      )
      .lean();
    const offerById = new Map(
      offers.map((offer) => [String(offer._id), offer]),
    );
    const productIds = [
      ...new Set(offers.map((offer) => String(offer.productId))),
    ];
    const storeIds = [...new Set(offers.map((offer) => String(offer.storeId)))];
    const [products, stores] = await Promise.all([
      productModel
        .find({ _id: { $in: productIds } })
        .select(
          "name slug brand unit baseQuantity images attributes isActive categoryId",
        )
        .lean(),
      storeModel
        .find({ _id: { $in: storeIds } })
        .select("name slug status")
        .lean(),
    ]);
    const productsById = new Map(
      products.map((product) => [String(product._id), product]),
    );
    const storesById = new Map(
      stores.map((store) => [String(store._id), store]),
    );
    const categories = await categoryModel
      .find({
        _id: {
          $in: [
            ...new Set(products.map((product) => String(product.categoryId))),
          ],
        },
      })
      .select("_id isActive")
      .lean();
    const activeCategoryIds = new Set(
      categories
        .filter((category) => category.isActive)
        .map((category) => String(category._id)),
    );

    return {
      id: cart?._id ? String(cart._id) : null,
      updatedAt: cart?.updatedAt ?? null,
      items: items.map((item) => {
        const offer = offerById.get(String(item.storeProductId));
        const product = offer
          ? productsById.get(String(offer.productId))
          : null;
        const store = offer ? storesById.get(String(offer.storeId)) : null;
        const price = offer ? effectivePrice(offer) : null;
        const stockValid = offer ? isStockValid(offer) : false;
        const availableQuantity = stockValid
          ? Math.max(0, offer.stockOnHand - offer.reservedStock)
          : 0;
        const available = Boolean(
          offer &&
          offer.status === STORE_PRODUCT_STATUSES.ACTIVE &&
          product?.isActive === true &&
          activeCategoryIds.has(String(product.categoryId)) &&
          store?.status === STORE_STATUSES.ACTIVE &&
          price !== null &&
          Number.isSafeInteger(price * item.quantity) &&
          availableQuantity >= item.quantity,
        );
        return {
          storeProductId: String(item.storeProductId),
          productId: product ? String(product._id) : String(item.productId),
          storeId: store ? String(offer.storeId) : String(item.storeId),
          quantity: item.quantity,
          name: product?.name ?? "Unavailable product",
          slug: product?.slug ?? null,
          brand: product?.brand ?? "",
          images: product?.images ?? [],
          unit: product?.unit ?? "",
          baseQuantity: product?.baseQuantity ?? null,
          variant: product?.attributes?.variant ?? "",
          storeName: store?.name ?? "Unavailable store",
          regularPrice: price !== null ? offer.regularPrice : null,
          discountedPrice:
            price !== null ? (offer.discountedPrice ?? null) : null,
          effectivePrice: price,
          lineTotal:
            price !== null && Number.isSafeInteger(price * item.quantity)
              ? price * item.quantity
              : null,
          available,
          availableQuantity,
          unavailableReason: available
            ? null
            : "This offer is no longer available at the requested quantity.",
        };
      }),
    };
  }

  async function assertOfferCanBeAdded(storeProductId, quantity) {
    const offer = await storeProductModel.findById(storeProductId).lean();
    if (!offer || offer.status !== STORE_PRODUCT_STATUSES.ACTIVE) {
      throw new ResourceNotFoundError("Store offer not found.");
    }
    const [product, store] = await Promise.all([
      productModel
        .findById(offer.productId)
        .select("isActive categoryId")
        .lean(),
      storeModel.findById(offer.storeId).select("status").lean(),
    ]);
    const category = product
      ? await categoryModel
          .findById(product.categoryId)
          .select("isActive")
          .lean()
      : null;
    if (
      !product?.isActive ||
      !category?.isActive ||
      store?.status !== STORE_STATUSES.ACTIVE
    ) {
      throw new ResourceNotFoundError("Store offer not found.");
    }
    if (effectivePrice(offer) === null || !isStockValid(offer)) {
      throw new BusinessRuleError(
        "Store offer has invalid price or inventory data.",
      );
    }
    const availableQuantity = offer.stockOnHand - offer.reservedStock;
    if (availableQuantity < quantity) {
      throw new ApiError(
        409,
        "INSUFFICIENT_STOCK",
        "The requested quantity is not available.",
      );
    }
    return offer;
  }

  async function getCart(userId) {
    const cart = await cartModel.findOne({ userId }).lean();
    return presentCart(cart);
  }

  async function addItem(userId, { storeProductId, quantity }) {
    const offer = await assertOfferCanBeAdded(storeProductId, quantity);
    const cart = await getOrCreateCart(userId);
    const existing = cart.items.find(
      (item) => String(item.storeProductId) === String(offer._id),
    );
    const nextQuantity = (existing?.quantity ?? 0) + quantity;
    if (offer.stockOnHand - offer.reservedStock < nextQuantity) {
      throw new ApiError(
        409,
        "INSUFFICIENT_STOCK",
        "The requested quantity is not available.",
      );
    }
    if (existing) {
      existing.quantity = nextQuantity;
    } else {
      cart.items.push({
        storeProductId: offer._id,
        productId: offer.productId,
        storeId: offer.storeId,
        quantity,
        addedAt: now(),
      });
    }
    if (hasDuplicateOfferItems(cart.items)) {
      throw new ConflictError("Cart contains a duplicate store offer.");
    }
    await saveCart(cart);
    return presentCart(cart);
  }

  async function updateItem(userId, storeProductId, quantity) {
    await assertOfferCanBeAdded(storeProductId, quantity);
    const cart = await cartModel.findOne({ userId });
    if (!cart) throw new ResourceNotFoundError("Cart item not found.");
    const item = cart.items.find(
      (entry) => String(entry.storeProductId) === String(storeProductId),
    );
    if (!item) throw new ResourceNotFoundError("Cart item not found.");
    item.quantity = quantity;
    await saveCart(cart);
    return presentCart(cart);
  }

  async function removeItem(userId, storeProductId) {
    const cart = await cartModel.findOne({ userId });
    if (!cart) return presentCart(null);
    cart.items = cart.items.filter(
      (item) => String(item.storeProductId) !== String(storeProductId),
    );
    await saveCart(cart);
    return presentCart(cart);
  }

  async function clearCart(userId) {
    const cart = await cartModel.findOne({ userId });
    if (!cart) return presentCart(null);
    cart.items = [];
    await saveCart(cart);
    return presentCart(cart);
  }

  return Object.freeze({ getCart, addItem, updateItem, removeItem, clearCart });
}
