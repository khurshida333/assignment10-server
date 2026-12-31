// server/src/modules/cart/cart.validation.js
import mongoose from "mongoose";
import { z } from "zod";

export const emptyQuerySchema = z.strictObject({});
export const emptyBodySchema = z.preprocess(
  (value) => (value === undefined ? {} : value),
  z.strictObject({}),
);

const objectIdSchema = z.string().regex(/^[a-f\d]{24}$/i, "Invalid ID format.");

export const cartItemParamsSchema = z.strictObject({
  storeProductId: objectIdSchema,
});

export const addCartItemSchema = z.strictObject({
  storeProductId: objectIdSchema,
  quantity: z.number().int().min(1),
});

export const updateCartItemSchema = z.strictObject({
  quantity: z.number().int().min(1),
});

export function toCartObjectId(value) {
  return new mongoose.Types.ObjectId(value);
}
