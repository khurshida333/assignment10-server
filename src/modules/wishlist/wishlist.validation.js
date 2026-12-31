// server/src/modules/wishlist/wishlist.validation.js
import { z } from "zod";

const objectIdSchema = z
  .string()
  .trim()
  .regex(/^[a-f\d]{24}$/i, "Must be a valid ID.");

export const addWishlistItemBodySchema = z
  .object({
    productId: objectIdSchema,
    storeProductId: objectIdSchema.nullable().optional(),
  })
  .strict();

export const productIdParamSchema = z.object({
  productId: objectIdSchema,
});
