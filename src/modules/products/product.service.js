// server/src/modules/products/product.service.js
import mongoose from "mongoose";
import { runInTransaction } from "../../config/transactions.js";
import { UPLOAD_PURPOSES } from "../../infrastructure/cloudinary/cloudinary-policy.js";
import { isAllowedCatalogueImageUrl } from "../../infrastructure/cloudinary/cloudinary-verifier.js";
import { AuditLog } from "../../models/audit-log.model.js";
import { Category } from "../../models/category.model.js";
import { PRODUCT_UNITS, Product } from "../../models/product.model.js";
import {
  STORE_PRODUCT_STATUSES,
  StoreProduct,
} from "../../models/store-product.model.js";
import { STORE_STATUSES, Store } from "../../models/store.model.js";
import { recordAuditLog } from "../../services/audit-log.service.js";
import {
  BusinessRuleError,
  ConflictError,
  ResourceNotFoundError,
} from "../../shared/api-errors.js";
import { RequestValidationError } from "../../shared/auth-errors.js";
import { buildPaginationMeta } from "../../shared/pagination.js";
import { SLUG_PATTERN, slugify } from "../../shared/slug.js";
import { compareOffers, isComparableProducts } from "./comparison.js";
import {
  calculateDiscountPercent,
  calculateEffectivePrice,
} from "./pricing.js";
import { MAX_PRODUCT_SLUG_LENGTH } from "./product.validation.js";

export const PRODUCT_AUDIT_ACTIONS = Object.freeze({
  CREATED: "product.created",
  UPDATED: "product.updated",
  ACTIVATED: "product.activated",
  DEACTIVATED: "product.deactivated",
});

export function presentProduct(doc) {
  return {
    id: doc._id.toString(),
    name: doc.name,
    slug: doc.slug,
    brand: doc.brand,
    description: doc.description ?? "",
    categoryId: doc.categoryId ? doc.categoryId.toString() : null,
    unit: doc.unit,
    baseQuantity: doc.baseQuantity,
    images: Array.isArray(doc.images) ? [...doc.images] : [],
    comparisonGroupId: doc.comparisonGroupId
      ? doc.comparisonGroupId.toString()
      : null,
    attributes:
      doc.attributes && typeof doc.attributes === "object"
        ? { ...doc.attributes }
        : {},
    isActive: doc.isActive === true,
    createdAt:
      doc.createdAt instanceof Date
        ? doc.createdAt.toISOString()
        : doc.createdAt,
    updatedAt:
      doc.updatedAt instanceof Date
        ? doc.updatedAt.toISOString()
        : doc.updatedAt,
  };
}

function resolveSlugForCreate(name, providedSlug) {
  if (providedSlug !== undefined) {
    return providedSlug;
  }

  const generated = slugify(name);
  if (
    generated.length < 2 ||
    generated.length > MAX_PRODUCT_SLUG_LENGTH ||
    !SLUG_PATTERN.test(generated)
  ) {
    throw new RequestValidationError([
      {
        field: "slug",
        message:
          "Could not derive a valid slug from the product name. Provide an explicit slug.",
      },
    ]);
  }

  return generated;
}

function assertValidProductImages(images, cloudinaryConfig) {
  if (images === undefined) {
    return;
  }

  if (images.length === 0) {
    return;
  }

  if (!cloudinaryConfig?.enabled || !cloudinaryConfig?.cloudName) {
    throw new BusinessRuleError(
      "Product images are not allowed when Cloudinary is disabled.",
    );
  }

  for (const url of images) {
    if (
      !isAllowedCatalogueImageUrl(
        url,
        cloudinaryConfig.cloudName,
        UPLOAD_PURPOSES.PRODUCT_IMAGE,
      )
    ) {
      throw new BusinessRuleError(
        "Product images must be verified Cloudinary product_image URLs for the configured cloud.",
      );
    }
  }
}

function assertValidUnitAndQuantity(unit, baseQuantity) {
  if (!Number.isFinite(baseQuantity) || baseQuantity <= 0) {
    throw new BusinessRuleError(
      "baseQuantity must be a positive finite number.",
    );
  }

  if (unit === PRODUCT_UNITS.PIECE && !Number.isSafeInteger(baseQuantity)) {
    throw new BusinessRuleError(
      "baseQuantity must be a positive integer when unit is piece.",
    );
  }
}

function mapDuplicateKeyError(error) {
  if (error?.code === 11000) {
    return new ConflictError("A product with this slug already exists.");
  }

  return error;
}

function arraysEqual(left = [], right = []) {
  if (left.length !== right.length) {
    return false;
  }
  return left.every((value, index) => value === right[index]);
}

function objectsEqual(left = {}, right = {}) {
  const leftKeys = Object.keys(left).sort();
  const rightKeys = Object.keys(right).sort();
  if (!arraysEqual(leftKeys, rightKeys)) {
    return false;
  }
  return leftKeys.every((key) => left[key] === right[key]);
}

async function assertActiveCategory(categoryId, categoryModel, session) {
  const category = await categoryModel
    .findById(categoryId)
    .select("_id isActive")
    .session(session)
    .lean();

  if (!category) {
    throw new BusinessRuleError("Referenced category does not exist.");
  }

  if (!category.isActive) {
    throw new BusinessRuleError("Referenced category must be active.");
  }
}

async function assertComparisonGroupProductExists(
  comparisonGroupId,
  selfId,
  productModel,
  session,
) {
  if (comparisonGroupId === null || comparisonGroupId === undefined) {
    return;
  }

  if (selfId !== null && String(comparisonGroupId) === String(selfId)) {
    return;
  }

  const groupProduct = await productModel
    .findById(comparisonGroupId)
    .select("_id")
    .session(session)
    .lean();

  if (!groupProduct) {
    throw new BusinessRuleError(
      "Referenced comparisonGroupId product does not exist.",
    );
  }
}

export function presentPublicStore(store) {
  return {
    id: store._id.toString(),
    name: store.name,
    slug: store.slug,
    logoUrl: store.logoUrl ?? null,
  };
}

export function presentPublicOffer(offer) {
  return {
    id: offer._id.toString(),
    productId: offer.productId.toString(),
    store: presentPublicStore(offer.store),
    regularPrice: offer.regularPrice,
    discountedPrice: offer.discountedPrice ?? null,
    effectivePrice: offer.effectivePrice,
    discountPercent: calculateDiscountPercent(
      offer.regularPrice,
      offer.discountedPrice,
    ),
    inStock: offer.inStock === true,
    isFeatured: offer.isFeatured === true,
    isLowestPrice: offer.isLowestPrice === true,
    isUniqueLowestPrice: offer.isUniqueLowestPrice === true,
    nextCheapestPrice: offer.nextCheapestPrice ?? null,
    priceDifferenceAmount: offer.priceDifferenceAmount ?? null,
    priceAdvantagePercent: offer.priceAdvantagePercent ?? null,
  };
}

function buildEligibleOfferDoc(doc, storesById) {
  if (doc.status !== STORE_PRODUCT_STATUSES.ACTIVE) {
    return null;
  }

  const store = storesById.get(doc.storeId?.toString());
  if (!store || store.status !== STORE_STATUSES.ACTIVE) {
    return null;
  }

  let effectivePrice;
  try {
    effectivePrice = calculateEffectivePrice(
      doc.regularPrice,
      doc.discountedPrice,
    );
  } catch {
    return null;
  }

  const stockValid =
    Number.isSafeInteger(doc.stockOnHand) &&
    doc.stockOnHand >= 0 &&
    Number.isSafeInteger(doc.reservedStock) &&
    doc.reservedStock >= 0 &&
    doc.reservedStock <= doc.stockOnHand;
  const inStock = stockValid && doc.stockOnHand - doc.reservedStock > 0;

  return {
    ...doc,
    store,
    effectivePrice,
    inStock,
  };
}

function summarizeProductOffers(eligibleDocs = []) {
  const offerCount = eligibleDocs.length;
  const inStockOffers = eligibleDocs.filter((offer) => offer.inStock);
  const inStockOfferCount = inStockOffers.length;

  let lowestEffectivePrice = null;
  let hasDiscount = false;

  for (const offer of inStockOffers) {
    if (
      lowestEffectivePrice === null ||
      offer.effectivePrice < lowestEffectivePrice
    ) {
      lowestEffectivePrice = offer.effectivePrice;
    }
    if (offer.effectivePrice < offer.regularPrice) {
      hasDiscount = true;
    }
  }

  return {
    offerCount,
    inStockOfferCount,
    lowestEffectivePrice,
    hasDiscount,
  };
}

function sortPublicOffers(offers) {
  return [...offers].sort((a, b) => {
    if (a.inStock !== b.inStock) {
      return a.inStock ? -1 : 1;
    }
    if (a.effectivePrice !== b.effectivePrice) {
      return a.effectivePrice - b.effectivePrice;
    }
    const storeA = a.store.id;
    const storeB = b.store.id;
    if (storeA !== storeB) {
      return storeA.localeCompare(storeB);
    }
    return a.id.localeCompare(b.id);
  });
}

function resolvePublicSortStage(sort, useTextSearch) {
  switch (sort) {
    case "name_asc":
      return { name: 1, _id: 1 };
    case "name_desc":
      return { name: -1, _id: -1 };
    case "price_asc":
      return { _hasSortPrice: 1, _sortPrice: 1, _id: 1 };
    case "price_desc":
      return { _hasSortPrice: 1, _sortPrice: -1, _id: 1 };
    case "newest":
    default:
      return useTextSearch
        ? { _textScore: -1, _id: -1 }
        : { createdAt: -1, _id: -1 };
  }
}

function buildPublicProductPresentation(doc, eligibleDocs = []) {
  const compared = compareOffers(eligibleDocs);
  return {
    product: {
      ...presentProduct(doc),
      offerSummary: summarizeProductOffers(eligibleDocs),
    },
    offers: sortPublicOffers(compared.map(presentPublicOffer)),
  };
}

function presentPublicProductWithOffers(doc, eligibleDocs = []) {
  const { product, offers } = buildPublicProductPresentation(doc, eligibleDocs);
  return { ...product, offers };
}

function sortComparableProducts(products) {
  return [...products].sort((a, b) => {
    const priceA = a.offerSummary.lowestEffectivePrice;
    const priceB = b.offerSummary.lowestEffectivePrice;
    const hasPriceA = priceA === null ? 1 : 0;
    const hasPriceB = priceB === null ? 1 : 0;
    if (hasPriceA !== hasPriceB) {
      return hasPriceA - hasPriceB;
    }
    if (priceA !== null && priceA !== priceB) {
      return priceA - priceB;
    }
    return a.id.localeCompare(b.id);
  });
}

export function createProductService({
  config,
  productModel = Product,
  categoryModel = Category,
  storeProductModel = StoreProduct,
  storeModel = Store,
  auditModel = AuditLog,
  runTransaction = runInTransaction,
  auditRecorder = recordAuditLog,
} = {}) {
  const cloudinaryConfig = config?.CLOUDINARY;

  async function loadEligibleOffersByProduct(productIds) {
    const offersByProduct = new Map();
    if (productIds.length === 0) {
      return offersByProduct;
    }

    const storeProductDocs = await storeProductModel
      .find({
        productId: { $in: productIds },
        status: STORE_PRODUCT_STATUSES.ACTIVE,
      })
      .select(
        "_id productId storeId regularPrice discountedPrice stockOnHand reservedStock status isFeatured",
      )
      .lean();

    if (storeProductDocs.length === 0) {
      return offersByProduct;
    }

    const storeIdSet = new Set(
      storeProductDocs.map((doc) => doc.storeId?.toString()).filter(Boolean),
    );
    const activeStores = await storeModel
      .find({
        _id: { $in: [...storeIdSet] },
        status: STORE_STATUSES.ACTIVE,
      })
      .select("_id name slug logoUrl status")
      .lean();

    const storesById = new Map(
      activeStores.map((store) => [store._id.toString(), store]),
    );

    for (const doc of storeProductDocs) {
      const eligibleDoc = buildEligibleOfferDoc(doc, storesById);
      if (!eligibleDoc) {
        continue;
      }

      const key = doc.productId.toString();
      const bucket = offersByProduct.get(key) ?? [];
      bucket.push(eligibleDoc);
      offersByProduct.set(key, bucket);
    }

    return offersByProduct;
  }

  async function listPublicProducts({
    page,
    limit,
    q,
    categoryId,
    storeId,
    brand,
    minPrice,
    maxPrice,
    inStock,
    discounted,
    featured,
    sort = "newest",
  }) {
    const initialMatch = { isActive: true };
    if (categoryId !== undefined) {
      initialMatch.categoryId = new mongoose.Types.ObjectId(categoryId);
    }
    if (brand !== undefined) {
      initialMatch.brand = brand;
    }
    const useTextSearch = typeof q === "string" && q.length > 0;
    if (useTextSearch) {
      initialMatch.$text = { $search: q };
    }

    const hasOfferFilter =
      storeId !== undefined ||
      minPrice !== undefined ||
      maxPrice !== undefined ||
      inStock !== undefined ||
      discounted !== undefined ||
      featured !== undefined;

    const offerLookupPipeline = [
      {
        $match: {
          $expr: { $eq: ["$productId", "$$productId"] },
          status: STORE_PRODUCT_STATUSES.ACTIVE,
        },
      },
      {
        $lookup: {
          from: storeModel.collection.name,
          let: { storeId: "$storeId" },
          pipeline: [
            {
              $match: {
                $expr: { $eq: ["$_id", "$$storeId"] },
                status: STORE_STATUSES.ACTIVE,
              },
            },
            { $project: { _id: 1 } },
          ],
          as: "_activeStore",
        },
      },
      { $match: { "_activeStore.0": { $exists: true } } },
      {
        $addFields: {
          _priceValid: {
            $and: [
              { $isNumber: "$regularPrice" },
              { $gt: ["$regularPrice", 0] },
              { $eq: ["$regularPrice", { $trunc: "$regularPrice" }] },
              {
                $or: [
                  { $eq: [{ $ifNull: ["$discountedPrice", null] }, null] },
                  {
                    $and: [
                      { $isNumber: "$discountedPrice" },
                      { $gte: ["$discountedPrice", 0] },
                      {
                        $eq: [
                          "$discountedPrice",
                          { $trunc: "$discountedPrice" },
                        ],
                      },
                    ],
                  },
                ],
              },
            ],
          },
          _stockValid: {
            $and: [
              { $isNumber: "$stockOnHand" },
              { $gte: ["$stockOnHand", 0] },
              { $eq: ["$stockOnHand", { $trunc: "$stockOnHand" }] },
              { $isNumber: "$reservedStock" },
              { $gte: ["$reservedStock", 0] },
              { $eq: ["$reservedStock", { $trunc: "$reservedStock" }] },
              { $lte: ["$reservedStock", "$stockOnHand"] },
            ],
          },
        },
      },
      { $match: { _priceValid: true } },
      {
        $addFields: {
          _effectivePrice: {
            $cond: [
              {
                $and: [
                  { $ne: [{ $ifNull: ["$discountedPrice", null] }, null] },
                  { $gt: ["$discountedPrice", 0] },
                  { $lt: ["$discountedPrice", "$regularPrice"] },
                ],
              },
              "$discountedPrice",
              "$regularPrice",
            ],
          },
          _inStock: {
            $and: [
              "$_stockValid",
              { $gt: [{ $subtract: ["$stockOnHand", "$reservedStock"] }, 0] },
            ],
          },
          _hasDiscount: {
            $and: [
              { $ne: [{ $ifNull: ["$discountedPrice", null] }, null] },
              { $gt: ["$discountedPrice", 0] },
              { $lt: ["$discountedPrice", "$regularPrice"] },
            ],
          },
        },
      },
      {
        $project: {
          _id: 1,
          productId: 1,
          storeId: 1,
          _effectivePrice: 1,
          _inStock: 1,
          _hasDiscount: 1,
          isFeatured: 1,
        },
      },
    ];

    const pipeline = [
      { $match: initialMatch },
      ...(useTextSearch
        ? [{ $addFields: { _textScore: { $meta: "textScore" } } }]
        : []),
      {
        $lookup: {
          from: categoryModel.collection.name,
          let: { categoryId: "$categoryId" },
          pipeline: [
            {
              $match: {
                $expr: { $eq: ["$_id", "$$categoryId"] },
                isActive: true,
              },
            },
            { $project: { _id: 1 } },
          ],
          as: "_activeCategory",
        },
      },
      { $match: { "_activeCategory.0": { $exists: true } } },
      {
        $lookup: {
          from: storeProductModel.collection.name,
          let: { productId: "$_id" },
          pipeline: offerLookupPipeline,
          as: "_eligibleOffers",
        },
      },
      {
        $addFields: {
          _inStockOffers: {
            $filter: {
              input: "$_eligibleOffers",
              as: "offer",
              cond: { $eq: ["$$offer._inStock", true] },
            },
          },
        },
      },
    ];

    if (hasOfferFilter) {
      const candidateExprConditions = [];
      if (storeId !== undefined) {
        candidateExprConditions.push({
          $eq: ["$$offer.storeId", new mongoose.Types.ObjectId(storeId)],
        });
      }
      if (inStock !== undefined) {
        candidateExprConditions.push({ $eq: ["$$offer._inStock", inStock] });
      }
      if (minPrice !== undefined) {
        candidateExprConditions.push({
          $gte: ["$$offer._effectivePrice", minPrice],
        });
      }
      if (maxPrice !== undefined) {
        candidateExprConditions.push({
          $lte: ["$$offer._effectivePrice", maxPrice],
        });
      }
      if (discounted !== undefined) {
        candidateExprConditions.push({
          $eq: ["$$offer._hasDiscount", discounted],
        });
      }
      if (featured !== undefined) {
        candidateExprConditions.push({
          $eq: [{ $ifNull: ["$$offer.isFeatured", false] }, featured],
        });
      }

      const matchCond =
        candidateExprConditions.length === 1
          ? candidateExprConditions[0]
          : { $and: candidateExprConditions };
      pipeline.push(
        {
          $addFields: {
            _matchingOffers: {
              $filter: {
                input: "$_eligibleOffers",
                as: "offer",
                cond: matchCond,
              },
            },
          },
        },
        { $match: { "_matchingOffers.0": { $exists: true } } },
      );
    }

    const skip = (page - 1) * limit;
    pipeline.push(
      {
        $addFields: {
          _sortPrice: hasOfferFilter
            ? { $min: "$_matchingOffers._effectivePrice" }
            : {
                $min: {
                  $cond: [
                    { $gt: [{ $size: "$_inStockOffers" }, 0] },
                    "$_inStockOffers._effectivePrice",
                    "$_eligibleOffers._effectivePrice",
                  ],
                },
              },
        },
      },
      {
        $addFields: {
          _hasSortPrice: {
            $cond: [{ $ne: [{ $ifNull: ["$_sortPrice", null] }, null] }, 0, 1],
          },
        },
      },
      { $sort: resolvePublicSortStage(sort, useTextSearch) },
      {
        $facet: {
          items: [
            { $skip: skip },
            { $limit: limit },
            {
              $project: {
                _activeCategory: 0,
                _eligibleOffers: 0,
                _inStockOffers: 0,
                _matchingOffers: 0,
                _sortPrice: 0,
                _hasSortPrice: 0,
                _textScore: 0,
              },
            },
          ],
          total: [{ $count: "count" }],
        },
      },
    );

    const [aggregateResult] = await productModel.aggregate(pipeline);
    const docs = aggregateResult?.items ?? [];
    const totalItems = aggregateResult?.total?.[0]?.count ?? 0;

    const offersByProduct = await loadEligibleOffersByProduct(
      docs.map((doc) => doc._id),
    );

    const items = docs.map((doc) => ({
      ...presentProduct(doc),
      offerSummary: summarizeProductOffers(
        offersByProduct.get(doc._id.toString()) ?? [],
      ),
    }));

    return {
      items,
      pagination: buildPaginationMeta({ page, limit, totalItems }),
    };
  }

  async function loadPublicProductDoc(productId) {
    const product = await productModel
      .findOne({ _id: productId, isActive: true })
      .lean();

    if (!product) {
      throw new ResourceNotFoundError("Product not found.");
    }

    const category = await categoryModel
      .findOne({ _id: product.categoryId, isActive: true })
      .select("_id")
      .lean();

    if (!category) {
      throw new ResourceNotFoundError("Product not found.");
    }

    return product;
  }

  async function getPublicProductOffers(productId) {
    const product = await loadPublicProductDoc(productId);
    const offersByProduct = await loadEligibleOffersByProduct([product._id]);
    const eligibleDocs = offersByProduct.get(product._id.toString()) ?? [];
    const compared = compareOffers(eligibleDocs);
    const offers = sortPublicOffers(compared.map(presentPublicOffer));

    return {
      productId: product._id.toString(),
      offers,
    };
  }

  async function getPublicProductById(productId) {
    const product = await loadPublicProductDoc(productId);
    const offersByProduct = await loadEligibleOffersByProduct([product._id]);
    const eligibleDocs = offersByProduct.get(product._id.toString()) ?? [];

    return buildPublicProductPresentation(product, eligibleDocs);
  }

  async function comparePublicProducts(productId) {
    const anchor = await loadPublicProductDoc(productId);
    const groupId = anchor.comparisonGroupId;

    if (!groupId) {
      throw new ResourceNotFoundError(
        "Comparison is not available for this product.",
      );
    }

    const candidates = await productModel
      .find({
        comparisonGroupId: groupId,
        isActive: true,
        _id: { $ne: anchor._id },
      })
      .lean();

    const compatible = candidates.filter((candidate) =>
      isComparableProducts(anchor, candidate),
    );

    if (compatible.length === 0) {
      throw new ResourceNotFoundError(
        "Comparison is not available for this product.",
      );
    }

    const offersByProduct = await loadEligibleOffersByProduct([
      anchor._id,
      ...compatible.map((product) => product._id),
    ]);

    const present = (product) =>
      presentPublicProductWithOffers(
        product,
        offersByProduct.get(product._id.toString()) ?? [],
      );

    return {
      anchor: present(anchor),
      products: sortComparableProducts(compatible.map(present)),
    };
  }

  async function listAdminProducts({
    page,
    limit,
    isActive,
    categoryId,
    comparisonGroupId,
    brand,
    q,
  }) {
    const filter = {};

    if (typeof isActive === "boolean") {
      filter.isActive = isActive;
    }
    if (categoryId !== undefined) {
      filter.categoryId = categoryId;
    }
    if (comparisonGroupId !== undefined) {
      filter.comparisonGroupId = comparisonGroupId;
    }
    if (brand !== undefined) {
      filter.brand = brand;
    }

    const useTextSearch = typeof q === "string" && q.length > 0;
    if (useTextSearch) {
      filter.$text = { $search: q };
    }

    const skip = (page - 1) * limit;
    let query = productModel.find(filter);

    if (useTextSearch) {
      query = query
        .select({ score: { $meta: "textScore" } })
        .sort({ score: { $meta: "textScore" }, _id: -1 });
    } else {
      query = query.sort({ createdAt: -1, _id: -1 });
    }

    const [docs, totalItems] = await Promise.all([
      query.skip(skip).limit(limit).lean(),
      productModel.countDocuments(filter),
    ]);

    return {
      items: docs.map(presentProduct),
      pagination: buildPaginationMeta({ page, limit, totalItems }),
    };
  }

  async function getAdminProductById(productId) {
    const doc = await productModel.findById(productId).lean();

    if (!doc) {
      throw new ResourceNotFoundError("Product not found.");
    }

    return presentProduct(doc);
  }

  async function createProduct(input, context = {}) {
    assertValidProductImages(input.images, cloudinaryConfig);
    assertValidUnitAndQuantity(input.unit, input.baseQuantity);
    const slug = resolveSlugForCreate(input.name, input.slug);

    try {
      return await runTransaction(async (session) => {
        await assertActiveCategory(input.categoryId, categoryModel, session);
        await assertComparisonGroupProductExists(
          input.comparisonGroupId ?? null,
          null,
          productModel,
          session,
        );

        const product = new productModel({
          name: input.name,
          slug,
          brand: input.brand,
          description: input.description ?? "",
          categoryId: input.categoryId,
          unit: input.unit,
          baseQuantity: input.baseQuantity,
          images: input.images ?? [],
          comparisonGroupId: input.comparisonGroupId ?? null,
          attributes: input.attributes ?? {},
          isActive: true,
        });

        await product.save({ session });

        await auditRecorder(
          {
            actorType: "user",
            actorId: context.actor?.id,
            action: PRODUCT_AUDIT_ACTIONS.CREATED,
            targetType: "product",
            targetId: product._id,
            metadata: {
              newStatus: "active",
              changedFields: [
                "name",
                "slug",
                "brand",
                "description",
                "categoryId",
                "unit",
                "baseQuantity",
                "images",
                "comparisonGroupId",
                "attributes",
                "isActive",
              ],
            },
            requestId: context.requestId,
            ipAddress: context.ipAddress,
            session,
          },
          { auditModel },
        );

        return presentProduct(product);
      });
    } catch (error) {
      throw mapDuplicateKeyError(error);
    }
  }

  async function updateProduct(productId, input, context = {}) {
    if (input.images !== undefined) {
      assertValidProductImages(input.images, cloudinaryConfig);
    }

    try {
      return await runTransaction(async (session) => {
        const product = await productModel.findById(productId).session(session);

        if (!product) {
          throw new ResourceNotFoundError("Product not found.");
        }

        const wasActive = product.isActive === true;
        const nextIsActive =
          input.isActive !== undefined ? input.isActive : wasActive;
        const activating = !wasActive && nextIsActive;
        const deactivating = wasActive && !nextIsActive;

        const nextCategoryId =
          input.categoryId !== undefined
            ? input.categoryId
            : product.categoryId.toString();
        const categoryChanged =
          nextCategoryId !== product.categoryId.toString();

        if (categoryChanged || activating) {
          await assertActiveCategory(nextCategoryId, categoryModel, session);
        }

        const previousComparisonGroupId = product.comparisonGroupId
          ? product.comparisonGroupId.toString()
          : null;
        const nextComparisonGroupId =
          input.comparisonGroupId !== undefined
            ? input.comparisonGroupId
            : previousComparisonGroupId;
        const comparisonGroupChanged =
          nextComparisonGroupId !== previousComparisonGroupId;

        if (comparisonGroupChanged) {
          await assertComparisonGroupProductExists(
            nextComparisonGroupId,
            product._id,
            productModel,
            session,
          );
        }

        const nextUnit = input.unit !== undefined ? input.unit : product.unit;
        const nextBaseQuantity =
          input.baseQuantity !== undefined
            ? input.baseQuantity
            : product.baseQuantity;
        assertValidUnitAndQuantity(nextUnit, nextBaseQuantity);

        const changedFields = [];

        if (input.name !== undefined && input.name !== product.name) {
          product.name = input.name;
          changedFields.push("name");
        }
        if (input.slug !== undefined && input.slug !== product.slug) {
          product.slug = input.slug;
          changedFields.push("slug");
        }
        if (input.brand !== undefined && input.brand !== product.brand) {
          product.brand = input.brand;
          changedFields.push("brand");
        }
        if (
          input.description !== undefined &&
          input.description !== product.description
        ) {
          product.description = input.description;
          changedFields.push("description");
        }
        if (categoryChanged) {
          product.categoryId = nextCategoryId;
          changedFields.push("categoryId");
        }
        if (input.unit !== undefined && input.unit !== product.unit) {
          product.unit = input.unit;
          changedFields.push("unit");
        }
        if (
          input.baseQuantity !== undefined &&
          input.baseQuantity !== product.baseQuantity
        ) {
          product.baseQuantity = input.baseQuantity;
          changedFields.push("baseQuantity");
        }
        if (
          input.images !== undefined &&
          !arraysEqual(input.images, product.images)
        ) {
          product.images = input.images;
          changedFields.push("images");
        }
        if (comparisonGroupChanged) {
          product.comparisonGroupId = nextComparisonGroupId;
          changedFields.push("comparisonGroupId");
        }
        if (
          input.attributes !== undefined &&
          !objectsEqual(input.attributes, product.attributes)
        ) {
          product.attributes = input.attributes;
          changedFields.push("attributes");
        }
        if (input.isActive !== undefined && input.isActive !== wasActive) {
          product.isActive = input.isActive;
          changedFields.push("isActive");
        }

        if (changedFields.length === 0) {
          return presentProduct(product);
        }

        await product.save({ session });

        let action = PRODUCT_AUDIT_ACTIONS.UPDATED;
        const metadata = { changedFields };

        if (activating) {
          action = PRODUCT_AUDIT_ACTIONS.ACTIVATED;
          metadata.previousStatus = "inactive";
          metadata.newStatus = "active";
        } else if (deactivating) {
          action = PRODUCT_AUDIT_ACTIONS.DEACTIVATED;
          metadata.previousStatus = "active";
          metadata.newStatus = "inactive";
        }

        await auditRecorder(
          {
            actorType: "user",
            actorId: context.actor?.id,
            action,
            targetType: "product",
            targetId: product._id,
            metadata,
            requestId: context.requestId,
            ipAddress: context.ipAddress,
            session,
          },
          { auditModel },
        );

        return presentProduct(product);
      });
    } catch (error) {
      throw mapDuplicateKeyError(error);
    }
  }

  async function deactivateProduct(productId, context = {}) {
    return runTransaction(async (session) => {
      const product = await productModel.findById(productId).session(session);

      if (!product) {
        throw new ResourceNotFoundError("Product not found.");
      }

      if (!product.isActive) {
        return presentProduct(product);
      }

      product.isActive = false;
      await product.save({ session });

      await auditRecorder(
        {
          actorType: "user",
          actorId: context.actor?.id,
          action: PRODUCT_AUDIT_ACTIONS.DEACTIVATED,
          targetType: "product",
          targetId: product._id,
          metadata: {
            previousStatus: "active",
            newStatus: "inactive",
            changedFields: ["isActive"],
          },
          requestId: context.requestId,
          ipAddress: context.ipAddress,
          session,
        },
        { auditModel },
      );

      return presentProduct(product);
    });
  }

  return {
    listPublicProducts,
    getPublicProductById,
    getPublicProductOffers,
    comparePublicProducts,
    listAdminProducts,
    getAdminProductById,
    createProduct,
    updateProduct,
    deactivateProduct,
  };
}
