// server/src/modules/products/pricing.js

function assertPositiveSafeInteger(value, name) {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new RangeError(`${name} must be a positive safe integer (poisha).`);
  }
}

function assertOptionalNonNegativeSafeInteger(value, name) {
  if (value === null || value === undefined) {
    return;
  }

  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(
      `${name} must be a nonnegative safe integer (poisha), null, or undefined.`,
    );
  }
}

export function roundPercentHalfUpOneDecimal(numerator, denominator) {
  if (!Number.isSafeInteger(numerator)) {
    throw new RangeError("numerator must be a safe integer.");
  }

  if (!Number.isSafeInteger(denominator) || denominator <= 0) {
    throw new RangeError("denominator must be a positive safe integer.");
  }

  if (numerator === 0) {
    return 0;
  }

  const isNegative = numerator < 0;
  const absNumerator = BigInt(isNegative ? -numerator : numerator);
  const den = BigInt(denominator);
  const tenths = (absNumerator * 1000n + den / 2n) / den;
  const rounded = Number(tenths) / 10;

  if (rounded === 0) {
    return 0;
  }

  return isNegative ? -rounded : rounded;
}

export function calculateEffectivePrice(regularPrice, discountedPrice) {
  assertPositiveSafeInteger(regularPrice, "regularPrice");
  assertOptionalNonNegativeSafeInteger(discountedPrice, "discountedPrice");

  if (
    discountedPrice !== null &&
    discountedPrice !== undefined &&
    discountedPrice > 0 &&
    discountedPrice < regularPrice
  ) {
    return discountedPrice;
  }

  return regularPrice;
}

export function calculateDiscountPercent(regularPrice, discountedPrice) {
  assertPositiveSafeInteger(regularPrice, "regularPrice");
  assertOptionalNonNegativeSafeInteger(discountedPrice, "discountedPrice");

  if (
    discountedPrice === null ||
    discountedPrice === undefined ||
    discountedPrice === 0 ||
    discountedPrice >= regularPrice
  ) {
    return 0;
  }

  return roundPercentHalfUpOneDecimal(
    regularPrice - discountedPrice,
    regularPrice,
  );
}
