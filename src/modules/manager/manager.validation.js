//server/src/modules/manager/manager.validation.js
import { z } from "zod";
import { ORDER_STATUSES } from "../../models/order.model.js";
import { INVENTORY_MOVEMENT_TYPES } from "../../models/inventory-movement.model.js";

const objectIdSchema = z
  .string()
  .trim()
  .regex(/^[a-f\d]{24}$/i, "Must be a valid ID.");

export const storeIdParamSchema = z.object({ storeId: objectIdSchema });
export const offerIdParamSchema = z.object({
  storeId: objectIdSchema,
  storeProductId: objectIdSchema,
});
export const orderIdParamSchema = z.object({ orderId: objectIdSchema });

const optionalImageUrlSchema = z
  .string()
  .trim()
  .max(2048)
  .refine((val) => {
    try {
      const parsed = new URL(val);
      return parsed.protocol === "http:" || parsed.protocol === "https:";
    } catch {
      return false;
    }
  }, "Must be a valid HTTP or HTTPS URL.")
  .nullable()
  .optional();
  
export const updateStoreProfileBodySchema = z
  .object({
    name: z.string().trim().min(2).max(120).optional(),
    description: z.string().trim().max(2000).optional(),
    logoUrl: optionalImageUrlSchema,
    bannerUrl: optionalImageUrlSchema,
    phone: z.string().trim().max(30).nullable().optional(),
    email: z.string().trim().email().max(254).nullable().optional(),
  })
  .strict();

export const createOfferBodySchema = z
  .object({
    productId: objectIdSchema,
    sku: z.string().trim().min(1).max(80),
    regularPrice: z.number().int().min(1),
    discountedPrice: z
      .number()
      .int()
      .min(1)
      .nullable()
      .optional()
      .default(null),
    stockOnHand: z.number().int().min(0).default(0),
    status: z.enum(["active", "inactive"]).optional().default("active"),
  })
  .strict();

export const updateOfferBodySchema = z
  .object({
    regularPrice: z.number().int().min(1).optional(),
    discountedPrice: z.number().int().min(1).nullable().optional(),
    status: z.enum(["active", "inactive"]).optional(),
  })
  .strict();

export const adjustInventoryBodySchema = z
  .object({
    type: z.enum(INVENTORY_MOVEMENT_TYPES),
    quantityDelta: z
      .number()
      .int()
      .refine((v) => v !== 0, "Delta cannot be 0."),
    note: z.string().trim().max(300).optional().default(""),
  })
  .strict();

export const updateOrderStatusBodySchema = z
  .object({
    orderStatus: z.enum(ORDER_STATUSES),
    note: z.string().trim().max(500).optional().default(""),
  })
  .strict();

export const lowStockQuerySchema = z
  .object({
    threshold: z.coerce.number().int().min(0).max(1000).optional().default(5),
  })
  .strict();

  