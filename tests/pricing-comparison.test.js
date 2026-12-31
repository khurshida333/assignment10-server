// server/tests/pricing-comparison.test.js
import mongoose from "mongoose";
import { describe, expect, it } from "vitest";
import {
  calculateEffectivePrice,
  calculateDiscountPercent,
  roundPercentHalfUpOneDecimal,
} from "../src/modules/products/pricing.js";
import {
  isComparableProducts,
  resolveStoreId,
  compareOffers,
} from "../src/modules/products/comparison.js";

const CAT_ID = "60c72b2f9b1d8b2d88f12345";
const OTHER_CAT_ID = "60c72b2f9b1d8b2d88f99999";
const PROD_1 = "60c72b2f9b1d8b2d88f00001";
const PROD_2 = "60c72b2f9b1d8b2d88f00002";
const GROUP_1 = "60c72b2f9b1d8b2d88f50001";
const GROUP_2 = "60c72b2f9b1d8b2d88f50002";
const STORE_1 = "60c72b2f9b1d8b2d88f11111";
const STORE_2 = "60c72b2f9b1d8b2d88f22222";
const STORE_3 = "60c72b2f9b1d8b2d88f33333";

function makeOffer(overrides = {}) {
  return {
    _id: "o1",
    storeId: STORE_1,
    regularPrice: 18000,
    discountedPrice: null,
    stockOnHand: 10,
    reservedStock: 0,
    status: "active",
    inStock: true,
    ...overrides,
  };
}

describe("Pricing Domain Logic", () => {
  it("calculates effective price correctly with valid discounts and no-discount cases", () => {
    expect(calculateEffectivePrice(20000, 16400)).toBe(16400);
    expect(calculateEffectivePrice(20000, null)).toBe(20000);
    expect(calculateEffectivePrice(20000, undefined)).toBe(20000);
    expect(calculateEffectivePrice(20000, 0)).toBe(20000);
    expect(calculateEffectivePrice(20000, 20000)).toBe(20000);
    expect(calculateEffectivePrice(20000, 25000)).toBe(20000);
  });

  it("rejects invalid regularPrice and discountedPrice values with RangeError without coercion", () => {
    const invalidRegular = [
      0,
      -1,
      -20000,
      199.5,
      NaN,
      Infinity,
      -Infinity,
      Number.MAX_SAFE_INTEGER + 1,
      "20000",
      null,
      undefined,
      true,
      {},
    ];

    for (const value of invalidRegular) {
      expect(() => calculateEffectivePrice(value, null)).toThrow(RangeError);
      expect(() => calculateDiscountPercent(value, 100)).toThrow(RangeError);
    }

    const invalidDiscounted = [
      -1,
      -500,
      16400.5,
      NaN,
      Infinity,
      -Infinity,
      Number.MAX_SAFE_INTEGER + 1,
      "16400",
      true,
      {},
    ];

    for (const value of invalidDiscounted) {
      expect(() => calculateEffectivePrice(20000, value)).toThrow(RangeError);
      expect(() => calculateDiscountPercent(20000, value)).toThrow(RangeError);
    }
  });

  it("calculates discount percent with safe-integer half-up rounding", () => {
    expect(calculateDiscountPercent(20000, 16400)).toBe(18);
    expect(calculateDiscountPercent(300, 100)).toBe(66.7);
    expect(calculateDiscountPercent(2000, 1999)).toBe(0.1); // exact 0.05% -> 0.1
    expect(calculateDiscountPercent(2001, 2000)).toBe(0); // 0.049975% -> 0
    expect(calculateDiscountPercent(10000, 9995)).toBe(0.1); // exact 0.05% -> 0.1
    expect(calculateDiscountPercent(20000, 20000)).toBe(0);
    expect(calculateDiscountPercent(20000, 25000)).toBe(0);
    expect(calculateDiscountPercent(20000, 0)).toBe(0);
    expect(calculateDiscountPercent(20000, null)).toBe(0);
    expect(calculateDiscountPercent(20000, undefined)).toBe(0);
  });

  it("rounds percentages symmetrically half-up for positive, negative, zero, and huge safe integers", () => {
    expect(roundPercentHalfUpOneDecimal(1, 2000)).toBe(0.1);
    expect(roundPercentHalfUpOneDecimal(-1, 2000)).toBe(-0.1);
    expect(roundPercentHalfUpOneDecimal(1, 2001)).toBe(0);
    expect(roundPercentHalfUpOneDecimal(-1, 2001)).toBe(0);
    expect(Object.is(roundPercentHalfUpOneDecimal(-1, 2001), -0)).toBe(false);
    expect(roundPercentHalfUpOneDecimal(0, 100)).toBe(0);
    expect(
      roundPercentHalfUpOneDecimal(
        Number.MAX_SAFE_INTEGER - 1,
        Number.MAX_SAFE_INTEGER,
      ),
    ).toBe(100);
    expect(() => roundPercentHalfUpOneDecimal(1.5, 10)).toThrow(RangeError);
    expect(() => roundPercentHalfUpOneDecimal(1, 0)).toThrow(RangeError);
    expect(() => roundPercentHalfUpOneDecimal(1, -10)).toThrow(RangeError);
  });
});

describe("Product Comparability and Store Identity", () => {
  it("treats the same canonical productId as comparable when metadata matches", () => {
    const p1 = {
      _id: new mongoose.Types.ObjectId(PROD_1),
      categoryId: new mongoose.Types.ObjectId(CAT_ID),
      unit: "litre",
      baseQuantity: 1,
      attributes: { variant: "Refined" },
    };
    const p2 = {
      productId: PROD_1,
      category: { _id: CAT_ID },
      unit: "litre",
      baseQuantity: 1,
      attributes: { variant: "refined " },
    };

    expect(isComparableProducts(p1, p2)).toBe(true);
  });

  it("compares different products only when they share an explicit comparisonGroupId", () => {
    const base = {
      categoryId: CAT_ID,
      unit: "litre",
      baseQuantity: 1,
      attributes: { variant: "refined" },
    };

    // Same category/attributes without comparisonGroupId must NOT be treated as comparable
    expect(
      isComparableProducts({ ...base, _id: PROD_1 }, { ...base, _id: PROD_2 }),
    ).toBe(false);

    // Different comparisonGroupIds -> not comparable
    expect(
      isComparableProducts(
        { ...base, _id: PROD_1, comparisonGroupId: GROUP_1 },
        { ...base, _id: PROD_2, comparisonGroupId: GROUP_2 },
      ),
    ).toBe(false);

    // Shared comparisonGroupId -> comparable
    expect(
      isComparableProducts(
        { ...base, _id: PROD_1, comparisonGroupId: GROUP_1 },
        { ...base, _id: PROD_2, comparisonGroupId: GROUP_1 },
      ),
    ).toBe(true);
  });

  it("rejects missing identifiers, mismatched categories/variants, and invalid units or quantities", () => {
    const valid = {
      _id: PROD_1,
      categoryId: CAT_ID,
      unit: "kg",
      baseQuantity: 1,
      attributes: { variant: "white" },
    };

    expect(isComparableProducts(null, valid)).toBe(false);
    expect(isComparableProducts({ ...valid, _id: undefined }, valid)).toBe(
      false,
    );
    expect(
      isComparableProducts({ ...valid, categoryId: undefined }, valid),
    ).toBe(false);
    expect(
      isComparableProducts({ ...valid, categoryId: OTHER_CAT_ID }, valid),
    ).toBe(false);
    expect(isComparableProducts({ ...valid, unit: "box" }, valid)).toBe(false);
    expect(isComparableProducts({ ...valid, unit: "litre" }, valid)).toBe(
      false,
    );
    expect(isComparableProducts({ ...valid, baseQuantity: 0 }, valid)).toBe(
      false,
    );
    expect(isComparableProducts({ ...valid, baseQuantity: -1 }, valid)).toBe(
      false,
    );
    expect(isComparableProducts({ ...valid, baseQuantity: 1.5 }, valid)).toBe(
      false,
    );
    expect(isComparableProducts({ ...valid, baseQuantity: 2 }, valid)).toBe(
      false,
    );
    expect(
      isComparableProducts(
        { ...valid, attributes: { variant: "brown" } },
        valid,
      ),
    ).toBe(false);
    expect(
      isComparableProducts({ ...valid, attributes: { variant: 123 } }, valid),
    ).toBe(false);
  });

  it("resolves ObjectId, string, populated storeId, and store._id consistently", () => {
    const oid = new mongoose.Types.ObjectId(STORE_1);
    expect(resolveStoreId({ storeId: oid })).toBe(STORE_1);
    expect(resolveStoreId({ storeId: STORE_1.toUpperCase() })).toBe(STORE_1);
    expect(resolveStoreId({ storeId: { _id: oid, status: "active" } })).toBe(
      STORE_1,
    );
    expect(resolveStoreId({ store: { _id: STORE_2, status: "active" } })).toBe(
      STORE_2,
    );
    expect(resolveStoreId({ storeId: null })).toBeNull();
    expect(resolveStoreId({ storeId: "not-an-object-id" })).toBeNull();
    expect(resolveStoreId({})).toBeNull();
  });
});

describe("Offer Comparison Logic", () => {
  it("returns empty array for empty or non-array inputs", () => {
    expect(compareOffers([])).toEqual([]);
    expect(compareOffers(null)).toEqual([]);
    expect(compareOffers(undefined)).toEqual([]);
  });

  it("calculates per-offer comparison metrics across three stores with a unique lowest winner", () => {
    const offers = [
      makeOffer({
        _id: "o1",
        storeId: STORE_1,
        regularPrice: 18000,
      }),
      makeOffer({
        _id: "o2",
        storeId: STORE_2,
        regularPrice: 20000,
        discountedPrice: 16400, // lowest unique
        stockOnHand: 15,
        reservedStock: 2,
      }),
      makeOffer({
        _id: "o3",
        storeId: STORE_3,
        regularPrice: 21000,
      }),
    ];

    const result = compareOffers(offers);
    const o1 = result.find((o) => o._id === "o1");
    const o2 = result.find((o) => o._id === "o2");
    const o3 = result.find((o) => o._id === "o3");

    expect(o2).toMatchObject({
      effectivePrice: 16400,
      availableStock: 13,
      inStock: true,
      isLowestPrice: true,
      isUniqueLowestPrice: true,
      nextCheapestPrice: 18000,
      priceDifferenceAmount: 1600,
      priceAdvantagePercent: 8.9,
    });

    expect(o1).toMatchObject({
      effectivePrice: 18000,
      isLowestPrice: false,
      isUniqueLowestPrice: false,
      nextCheapestPrice: 16400,
      priceDifferenceAmount: -1600,
      priceAdvantagePercent: -9.8,
    });

    expect(o3).toMatchObject({
      effectivePrice: 21000,
      isLowestPrice: false,
      isUniqueLowestPrice: false,
      nextCheapestPrice: 16400,
      priceDifferenceAmount: -4600,
      priceAdvantagePercent: -28,
    });
  });

  it("handles lowest-price ties without declaring a unique winner", () => {
    const offers = [
      makeOffer({ _id: "o1", storeId: STORE_1, regularPrice: 15000 }),
      makeOffer({ _id: "o2", storeId: STORE_2, regularPrice: 15000 }),
      makeOffer({ _id: "o3", storeId: STORE_3, regularPrice: 18000 }),
    ];

    const result = compareOffers(offers);
    const o1 = result.find((o) => o._id === "o1");
    const o2 = result.find((o) => o._id === "o2");
    const o3 = result.find((o) => o._id === "o3");

    expect(o1).toMatchObject({
      isLowestPrice: true,
      isUniqueLowestPrice: false,
      nextCheapestPrice: 15000,
      priceDifferenceAmount: 0,
      priceAdvantagePercent: 0,
    });
    expect(o2).toMatchObject({
      isLowestPrice: true,
      isUniqueLowestPrice: false,
      nextCheapestPrice: 15000,
      priceDifferenceAmount: 0,
      priceAdvantagePercent: 0,
    });
    expect(o3).toMatchObject({
      isLowestPrice: false,
      isUniqueLowestPrice: false,
      nextCheapestPrice: 15000,
      priceDifferenceAmount: -3000,
      priceAdvantagePercent: -20,
    });
  });

  it("excludes all offers from the current offer's own store when finding alternatives", () => {
    const offers = [
      makeOffer({ _id: "a1", storeId: STORE_1, regularPrice: 15000 }),
      makeOffer({ _id: "a2", storeId: STORE_1, regularPrice: 17000 }),
      makeOffer({ _id: "b1", storeId: STORE_2, regularPrice: 18000 }),
    ];

    const result = compareOffers(offers);
    expect(result.find((o) => o._id === "a1")).toMatchObject({
      isLowestPrice: true,
      isUniqueLowestPrice: true,
      nextCheapestPrice: 18000,
      priceDifferenceAmount: 3000,
      priceAdvantagePercent: 16.7,
    });
    expect(result.find((o) => o._id === "a2")).toMatchObject({
      isLowestPrice: false,
      isUniqueLowestPrice: false,
      nextCheapestPrice: 18000,
      priceDifferenceAmount: 1000,
      priceAdvantagePercent: 5.6,
    });
    expect(result.find((o) => o._id === "b1")).toMatchObject({
      isLowestPrice: false,
      isUniqueLowestPrice: false,
      nextCheapestPrice: 15000,
      priceDifferenceAmount: -3000,
      priceAdvantagePercent: -20,
    });
  });

  it("excludes inactive offers, inactive stores, invalid stock/prices, and missing store IDs", () => {
    const offers = [
      makeOffer({
        _id: "inactive-offer",
        storeId: STORE_1,
        status: "inactive",
        regularPrice: 1000,
      }),
      makeOffer({
        _id: "inactive-store",
        storeId: { _id: STORE_2, status: "inactive" },
        regularPrice: 1000,
      }),
      makeOffer({
        _id: "not-in-stock-flag",
        storeId: STORE_2,
        inStock: false,
        regularPrice: 1000,
      }),
      makeOffer({
        _id: "zero-stock",
        storeId: STORE_2,
        stockOnHand: 0,
        reservedStock: 0,
        regularPrice: 1000,
      }),
      makeOffer({
        _id: "over-reserved",
        storeId: STORE_2,
        stockOnHand: 5,
        reservedStock: 6,
        regularPrice: 1000,
      }),
      makeOffer({
        _id: "float-stock",
        storeId: STORE_2,
        stockOnHand: 5.5,
        reservedStock: 0,
        regularPrice: 1000,
      }),
      makeOffer({ _id: "bad-price", storeId: STORE_2, regularPrice: "1000" }),
      makeOffer({
        _id: "bad-discount",
        storeId: STORE_2,
        regularPrice: 10000,
        discountedPrice: -10,
      }),
      makeOffer({ _id: "missing-store-1", storeId: null, regularPrice: 1000 }),
      makeOffer({
        _id: "missing-store-2",
        storeId: undefined,
        regularPrice: 1100,
      }),
      makeOffer({
        _id: "only-valid",
        storeId: new mongoose.Types.ObjectId(STORE_3),
        store: { _id: STORE_3, status: "active" },
        regularPrice: 15000,
      }),
    ];

    const result = compareOffers(offers);
    const valid = result.find((o) => o._id === "only-valid");
    expect(valid).toMatchObject({
      isLowestPrice: true,
      isUniqueLowestPrice: true,
      nextCheapestPrice: null,
      priceDifferenceAmount: null,
      priceAdvantagePercent: null,
    });

    for (const offer of result.filter((o) => o._id !== "only-valid")) {
      expect(offer).toMatchObject({
        isLowestPrice: false,
        isUniqueLowestPrice: false,
        nextCheapestPrice: null,
        priceDifferenceAmount: null,
        priceAdvantagePercent: null,
      });
    }
    expect(
      result.find((o) => o._id === "over-reserved").availableStock,
    ).toBeNull();
    expect(result.find((o) => o._id === "bad-price").effectivePrice).toBeNull();
  });

  it("handles all ineligible offers safely", () => {
    const result = compareOffers([
      makeOffer({ _id: "a", storeId: STORE_1, status: "inactive" }),
      makeOffer({
        _id: "b",
        storeId: STORE_2,
        stockOnHand: 2,
        reservedStock: 2,
      }),
    ]);

    for (const offer of result) {
      expect(offer).toMatchObject({
        isLowestPrice: false,
        isUniqueLowestPrice: false,
        nextCheapestPrice: null,
        priceDifferenceAmount: null,
        priceAdvantagePercent: null,
      });
    }
  });

  it("returns deterministic metrics across permutations and does not mutate input", () => {
    const o1 = Object.freeze(
      makeOffer({ _id: "o1", storeId: STORE_1, regularPrice: 19000 }),
    );
    const o2 = Object.freeze(
      makeOffer({
        _id: "o2",
        storeId: STORE_2.toUpperCase(),
        regularPrice: 16000,
      }),
    );
    const o3 = Object.freeze(
      makeOffer({
        _id: "o3",
        storeId: undefined,
        store: Object.freeze({
          _id: new mongoose.Types.ObjectId(STORE_3),
          status: "active",
        }),
        regularPrice: 17500,
      }),
    );

    const inputA = Object.freeze([o1, o2, o3]);
    const inputB = Object.freeze([o3, o1, o2]);

    const resA = compareOffers(inputA);
    const resB = compareOffers(inputB);

    for (const id of ["o1", "o2", "o3"]) {
      expect(resA.find((o) => o._id === id)).toEqual(
        resB.find((o) => o._id === id),
      );
    }
  });
});
