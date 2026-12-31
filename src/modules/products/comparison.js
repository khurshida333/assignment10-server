// server/src/modules/products/comparison.js
import mongoose from "mongoose";
import {
  PRODUCT_UNITS,
  PRODUCT_UNIT_VALUES,
} from "../../models/product.model.js";
import { STORE_STATUSES } from "../../models/store.model.js";
import { STORE_PRODUCT_STATUSES } from "../../models/store-product.model.js";
import { isValidObjectId } from "../../shared/object-id.js";
import {
  calculateEffectivePrice,
  roundPercentHalfUpOneDecimal,
} from "./pricing.js";

const VALID_PRODUCT_UNITS = new Set(PRODUCT_UNIT_VALUES);

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function normalizeObjectId(value) {
  if (value === null || value === undefined) {
    return null;
  }

  if (value instanceof mongoose.Types.ObjectId) {
    return value.toHexString().toLowerCase();
  }

  if (typeof value === "string") {
    const trimmed = value.trim();
    return isValidObjectId(trimmed) ? trimmed.toLowerCase() : null;
  }

  if (
    typeof value === "object" &&
    value._id !== undefined &&
    value._id !== value
  ) {
    return normalizeObjectId(value._id);
  }

  return null;
}

export function resolveStoreId(offer) {
  if (!offer || typeof offer !== "object") {
    return null;
  }

  if (offer.storeId !== undefined && offer.storeId !== null) {
    return normalizeObjectId(offer.storeId);
  }

  if (offer.store && typeof offer.store === "object") {
    return normalizeObjectId(offer.store._id);
  }

  return null;
}

function resolvePopulatedStore(offer) {
  if (
    offer.store &&
    typeof offer.store === "object" &&
    !(offer.store instanceof mongoose.Types.ObjectId)
  ) {
    return offer.store;
  }

  if (
    offer.storeId &&
    typeof offer.storeId === "object" &&
    !(offer.storeId instanceof mongoose.Types.ObjectId)
  ) {
    return offer.storeId;
  }

  return null;
}

function resolveVariant(product) {
  const raw = product.attributes?.variant;
  if (raw === undefined || raw === null) {
    return "";
  }
  if (typeof raw !== "string") {
    return null;
  }
  return raw.trim().toLowerCase();
}

function isValidBaseQuantity(unit, baseQuantity) {
  if (
    typeof baseQuantity !== "number" ||
    !Number.isFinite(baseQuantity) ||
    baseQuantity <= 0
  ) {
    return false;
  }

  if (unit === PRODUCT_UNITS.PIECE) {
    return Number.isSafeInteger(baseQuantity);
  }

  return true;
}

export function isComparableProducts(productA, productB) {
  if (!isPlainObject(productA) || !isPlainObject(productB)) {
    return false;
  }

  const productIdA = normalizeObjectId(productA._id ?? productA.productId);
  const productIdB = normalizeObjectId(productB._id ?? productB.productId);
  if (!productIdA || !productIdB) {
    return false;
  }

  const catA = normalizeObjectId(productA.categoryId ?? productA.category?._id);
  const catB = normalizeObjectId(productB.categoryId ?? productB.category?._id);
  if (!catA || !catB || catA !== catB) {
    return false;
  }

  if (
    typeof productA.unit !== "string" ||
    typeof productB.unit !== "string" ||
    !VALID_PRODUCT_UNITS.has(productA.unit) ||
    !VALID_PRODUCT_UNITS.has(productB.unit) ||
    productA.unit !== productB.unit
  ) {
    return false;
  }

  if (
    !isValidBaseQuantity(productA.unit, productA.baseQuantity) ||
    !isValidBaseQuantity(productB.unit, productB.baseQuantity) ||
    productA.baseQuantity !== productB.baseQuantity
  ) {
    return false;
  }

  const varA = resolveVariant(productA);
  const varB = resolveVariant(productB);
  if (varA === null || varB === null || varA !== varB) {
    return false;
  }

  if (productIdA === productIdB) {
    return true;
  }

  const groupA = normalizeObjectId(productA.comparisonGroupId);
  const groupB = normalizeObjectId(productB.comparisonGroupId);
  if (!groupA || !groupB) {
    return false;
  }

  return groupA === groupB;
}

function emptyComparisonFields() {
  return {
    isLowestPrice: false,
    isUniqueLowestPrice: false,
    nextCheapestPrice: null,
    priceDifferenceAmount: null,
    priceAdvantagePercent: null,
  };
}

function evaluateOffer(offer) {
  if (!offer || typeof offer !== "object") {
    return {
      output: {
        ...emptyComparisonFields(),
        effectivePrice: null,
        availableStock: null,
        inStock: false,
      },
      resolvedStoreId: null,
      eligible: false,
    };
  }

  const resolvedStoreId = resolveStoreId(offer);
  const populatedStore = resolvePopulatedStore(offer);
  const hasActiveStore =
    populatedStore === null || populatedStore.status === STORE_STATUSES.ACTIVE;
  const hasActiveStatus = offer.status === STORE_PRODUCT_STATUSES.ACTIVE;

  let effectivePrice;
  try {
    effectivePrice = calculateEffectivePrice(
      offer.regularPrice,
      offer.discountedPrice,
    );
  } catch {
    effectivePrice = null;
  }

  const stockValid =
    Number.isSafeInteger(offer.stockOnHand) &&
    offer.stockOnHand >= 0 &&
    Number.isSafeInteger(offer.reservedStock) &&
    offer.reservedStock >= 0 &&
    offer.reservedStock <= offer.stockOnHand;

  const availableStock = stockValid
    ? offer.stockOnHand - offer.reservedStock
    : null;
  const computedInStock = availableStock !== null && availableStock > 0;
  const eligible =
    resolvedStoreId !== null &&
    hasActiveStatus &&
    hasActiveStore &&
    offer.inStock === true &&
    effectivePrice !== null &&
    effectivePrice > 0 &&
    computedInStock;

  return {
    output: {
      ...offer,
      effectivePrice,
      availableStock,
      inStock: computedInStock,
    },
    resolvedStoreId,
    eligible,
  };
}

export function compareOffers(offers = []) {
  if (!Array.isArray(offers) || offers.length === 0) {
    return [];
  }

  const entries = offers.map(evaluateOffer);

  const eligibleEntries = entries
    .filter((entry) => entry.eligible)
    .sort((a, b) => {
      if (a.output.effectivePrice !== b.output.effectivePrice) {
        return a.output.effectivePrice - b.output.effectivePrice;
      }
      if (a.resolvedStoreId !== b.resolvedStoreId) {
        return a.resolvedStoreId.localeCompare(b.resolvedStoreId);
      }
      const idA = String(a.output._id ?? "");
      const idB = String(b.output._id ?? "");
      return idA.localeCompare(idB);
    });

  if (eligibleEntries.length === 0) {
    return entries.map((entry) => ({
      ...entry.output,
      ...emptyComparisonFields(),
    }));
  }

  const minPrice = eligibleEntries[0].output.effectivePrice;
  const lowestCount = eligibleEntries.filter(
    (entry) => entry.output.effectivePrice === minPrice,
  ).length;
  const isUniqueLowest = lowestCount === 1;

  return entries.map((entry) => {
    if (!entry.eligible) {
      return {
        ...entry.output,
        ...emptyComparisonFields(),
      };
    }

    const currentPrice = entry.output.effectivePrice;
    const isLowestPrice = currentPrice === minPrice;
    const isUniqueLowestPrice = isLowestPrice && isUniqueLowest;

    const alternative = eligibleEntries.find(
      (candidate) => candidate.resolvedStoreId !== entry.resolvedStoreId,
    );

    if (!alternative) {
      return {
        ...entry.output,
        isLowestPrice,
        isUniqueLowestPrice,
        nextCheapestPrice: null,
        priceDifferenceAmount: null,
        priceAdvantagePercent: null,
      };
    }

    const nextCheapestPrice = alternative.output.effectivePrice;
    const priceDifferenceAmount = nextCheapestPrice - currentPrice;
    const priceAdvantagePercent = roundPercentHalfUpOneDecimal(
      priceDifferenceAmount,
      nextCheapestPrice,
    );

    return {
      ...entry.output,
      isLowestPrice,
      isUniqueLowestPrice,
      nextCheapestPrice,
      priceDifferenceAmount,
      priceAdvantagePercent,
    };
  });
}
