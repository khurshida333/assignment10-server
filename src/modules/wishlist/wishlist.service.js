// server/src/modules/wishlist/wishlist.service.js
import { Wishlist } from "../../models/wishlist.model.js";
import { Product } from "../../models/product.model.js";
import { Category } from "../../models/category.model.js";
import {
  StoreProduct,
  STORE_PRODUCT_STATUSES,
} from "../../models/store-product.model.js";
import { Store, STORE_STATUSES } from "../../models/store.model.js";
import { ResourceNotFoundError } from "../../shared/api-errors.js";
import { calculateEffectivePrice } from "../products/pricing.js";

export function createWishlistService({
  wishlistModel = Wishlist,
  productModel = Product,
  categoryModel = Category,
  storeProductModel = StoreProduct,
  storeModel = Store,
  now = () => new Date(),
} = {}) {
  async function presentWishlist(wishlist) {
    const items = wishlist?.items ?? [];
    const productIds = [
      ...new Set(items.map((item) => String(item.productId))),
    ];
    const storeProductIds = [
      ...new Set(
        items
          .map((item) =>
            item.storeProductId ? String(item.storeProductId) : null,
          )
          .filter(Boolean),
      ),
    ];

    const [products, offers] = await Promise.all([
      productModel
        .find({ _id: { $in: productIds } })
        .select("name slug brand unit baseQuantity images isActive categoryId")
        .lean(),
      storeProductModel
        .find({
          $or: [
            { _id: { $in: storeProductIds } },
            {
              productId: { $in: productIds },
              status: STORE_PRODUCT_STATUSES.ACTIVE,
            },
          ],
        })
        .select(
          "_id productId storeId regularPrice discountedPrice stockOnHand reservedStock status",
        )
        .lean(),
    ]);

    const categoryIds = [
      ...new Set(products.map((product) => String(product.categoryId))),
    ];
    const storeIds = [...new Set(offers.map((offer) => String(offer.storeId)))];

    const [categories, stores] = await Promise.all([
      categoryModel
        .find({ _id: { $in: categoryIds } })
        .select("_id name isActive")
        .lean(),
      storeModel
        .find({ _id: { $in: storeIds } })
        .select("name status")
        .lean(),
    ]);

    const productMap = new Map(products.map((p) => [String(p._id), p]));
    const categoryMap = new Map(categories.map((c) => [String(c._id), c]));
    const storeMap = new Map(stores.map((s) => [String(s._id), s]));
    const offerMap = new Map(offers.map((o) => [String(o._id), o]));

    return {
      id: wishlist?._id ? String(wishlist._id) : null,
      items: items.map((item) => {
        const product = productMap.get(String(item.productId));
        const category = product
          ? categoryMap.get(String(product.categoryId))
          : null;
        const preferredOffer = item.storeProductId
          ? offerMap.get(String(item.storeProductId))
          : null;
        const activeOffer =
          preferredOffer &&
          preferredOffer.status === STORE_PRODUCT_STATUSES.ACTIVE &&
          storeMap.get(String(preferredOffer.storeId))?.status ===
            STORE_STATUSES.ACTIVE
            ? preferredOffer
            : (offers.find(
                (offer) =>
                  String(offer.productId) === String(item.productId) &&
                  offer.status === STORE_PRODUCT_STATUSES.ACTIVE &&
                  storeMap.get(String(offer.storeId))?.status ===
                    STORE_STATUSES.ACTIVE,
              ) ?? null);

        let effectivePrice = null;
        if (activeOffer) {
          try {
            effectivePrice = calculateEffectivePrice(
              activeOffer.regularPrice,
              activeOffer.discountedPrice,
            );
          } catch {
            effectivePrice = null;
          }
        }

        const availableQuantity = activeOffer
          ? Math.max(0, activeOffer.stockOnHand - activeOffer.reservedStock)
          : 0;

        return {
          productId: String(item.productId),
          name: product?.name ?? "Unavailable product",
          slug: product?.slug ?? null,
          brand: product?.brand ?? "",
          unit: product?.unit ?? "",
          baseQuantity: product?.baseQuantity ?? null,
          images: product?.images ?? [],
          categoryName: category?.name ?? null,
          available: Boolean(
            product?.isActive &&
            category?.isActive &&
            activeOffer &&
            effectivePrice !== null,
          ),
          bestOffer: activeOffer
            ? {
                storeProductId: String(activeOffer._id),
                storeId: String(activeOffer.storeId),
                storeName:
                  storeMap.get(String(activeOffer.storeId))?.name ?? "Store",
                regularPrice: activeOffer.regularPrice,
                discountedPrice: activeOffer.discountedPrice ?? null,
                effectivePrice,
                inStock: availableQuantity > 0,
                availableQuantity,
              }
            : null,
          addedAt: item.addedAt,
        };
      }),
    };
  }

  async function getWishlist(userId) {
    const wishlist = await wishlistModel.findOne({ userId }).lean();
    return presentWishlist(wishlist);
  }

  async function addItem(userId, { productId, storeProductId = null }) {
    const product = await productModel
      .findById(productId)
      .select("_id isActive categoryId")
      .lean();
    if (!product || !product.isActive) {
      throw new ResourceNotFoundError("Product not found.");
    }
    const category = await categoryModel
      .findById(product.categoryId)
      .select("_id isActive")
      .lean();
    if (!category || !category.isActive) {
      throw new ResourceNotFoundError("Product category not found.");
    }

    let resolvedOfferId = null;
    if (storeProductId) {
      const offer = await storeProductModel
        .findById(storeProductId)
        .select("_id productId storeId status")
        .lean();
      const store = offer
        ? await storeModel.findById(offer.storeId).select("status").lean()
        : null;
      if (
        !offer ||
        String(offer.productId) !== String(productId) ||
        offer.status !== STORE_PRODUCT_STATUSES.ACTIVE ||
        store?.status !== STORE_STATUSES.ACTIVE
      ) {
        throw new ResourceNotFoundError("Store offer not found.");
      }
      resolvedOfferId = offer._id;
    }

    const existing = await wishlistModel.findOne({ userId });
    if (!existing) {
      const created = await wishlistModel.create({
        userId,
        items: [
          {
            productId: product._id,
            storeProductId: resolvedOfferId,
            addedAt: now(),
          },
        ],
      });
      return presentWishlist(created);
    }

    const index = existing.items.findIndex(
      (entry) => String(entry.productId) === String(product._id),
    );
    if (index >= 0) {
      if (resolvedOfferId) {
        existing.items[index].storeProductId = resolvedOfferId;
      }
    } else {
      existing.items.unshift({
        productId: product._id,
        storeProductId: resolvedOfferId,
        addedAt: now(),
      });
    }

    await existing.save();
    return presentWishlist(existing);
  }

  async function removeItem(userId, productId) {
    const wishlist = await wishlistModel.findOne({ userId });
    if (!wishlist) {
      return presentWishlist(null);
    }
    wishlist.items = wishlist.items.filter(
      (item) => String(item.productId) !== String(productId),
    );
    await wishlist.save();
    return presentWishlist(wishlist);
  }

  return Object.freeze({ getWishlist, addItem, removeItem });
}
