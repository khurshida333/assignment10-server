// server/src/modules/checkout/checkout.validation.js
import { z } from "zod";
import { CHECKOUT_PAYMENT_METHODS } from "../../models/checkout.model.js";

export const emptyQuerySchema = z.strictObject({});

const trimmedText = (min, max) => z.string().trim().min(min).max(max);
const objectIdSchema = z.string().regex(/^[a-f\d]{24}$/i, "Invalid ID format.");

export const deliveryAddressSchema = z.strictObject({
  recipientName: trimmedText(1, 120),
  phone: trimmedText(7, 32),
  addressLine: trimmedText(1, 240),
  area: z.string().trim().max(80).optional().default(""),
  city: trimmedText(1, 80),
  postalCode: z.string().trim().max(20).optional().default(""),
});

const couponCodeSchema = z.string().trim().min(1).max(64).optional();

export const quoteCheckoutSchema = z.strictObject({
  deliveryAddress: deliveryAddressSchema,
  couponCode: couponCodeSchema,
});

export const createCheckoutSchema = z.strictObject({
  deliveryAddress: deliveryAddressSchema,
  paymentMethod: z.enum(CHECKOUT_PAYMENT_METHODS),
  couponCode: couponCodeSchema,
});

export const cancelOrderBodySchema = z.preprocess(
  (value) => (value === undefined ? {} : value),
  z.strictObject({}),
);

export const checkoutParamsSchema = z.strictObject({
  checkoutId: objectIdSchema,
});

export const orderParamsSchema = z.strictObject({
  orderId: objectIdSchema,
});

export const paginationQuerySchema = z.strictObject({
  page: z.coerce.number().int().min(1).max(10000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});
