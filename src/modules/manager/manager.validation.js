//server/src/modules/manager/manager.validation.js
import { z } from "zod";
import { ORDER_STATUSES } from "../../models/order.model.js";
import { INVENTORY_MOVEMENT_TYPES } from "../../models/inventory-movement.model.js";
import {
  PRODUCT_UNITS,
  PRODUCT_UNIT_VALUES,
} from "../../models/product.model.js";
import { SLUG_PATTERN } from "../../shared/slug.js";
import {
  MAX_PRODUCT_ATTRIBUTE_KEYS,
  MAX_PRODUCT_IMAGES,
  MAX_PRODUCT_SLUG_LENGTH,
} from "../products/product.validation.js";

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

const productImagesInputSchema = z
  .array(
    z
      .string()
      .trim()
      .min(1, "Image URL must not be empty.")
      .max(2048, "Image URL must be 2048 characters or fewer."),
  )
  .max(
    MAX_PRODUCT_IMAGES,
    `Product may have at most ${MAX_PRODUCT_IMAGES} images.`,
  )
  .refine((urls) => new Set(urls).size === urls.length, {
    message: "Product images must not contain duplicate URLs.",
  });

const productAttributesInputSchema = z
  .record(z.string(), z.unknown())
  .superRefine((attributes, ctx) => {
    const keys = Object.keys(attributes);
    if (keys.length > MAX_PRODUCT_ATTRIBUTE_KEYS) {
      ctx.addIssue({
        code: "custom",
        message: `attributes may contain at most ${MAX_PRODUCT_ATTRIBUTE_KEYS} keys.`,
      });
    }
  });

export const createStoreProductBodySchema = z
  .object({
    // Base catalogue product fields
    name: z.string().trim().min(2).max(160),
    slug: z
      .string()
      .trim()
      .toLowerCase()
      .min(2)
      .max(MAX_PRODUCT_SLUG_LENGTH)
      .regex(SLUG_PATTERN)
      .optional(),
    brand: z.string().trim().min(1).max(100),
    description: z.string().trim().max(4000).optional().default(""),
    categoryId: objectIdSchema,
    unit: z.enum(PRODUCT_UNIT_VALUES).default(PRODUCT_UNITS.PIECE),
    baseQuantity: z.number().finite().min(0.000001).default(1),
    images: productImagesInputSchema.optional().default([]),
    comparisonGroupId: objectIdSchema.nullable().optional(),
    attributes: productAttributesInputSchema.optional().default({}),

    // Store offer & initial stock fields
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
  .strict()
  .superRefine((data, ctx) => {
    if (
      data.unit === PRODUCT_UNITS.PIECE &&
      !Number.isSafeInteger(data.baseQuantity)
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["baseQuantity"],
        message: "baseQuantity must be a positive integer when unit is piece.",
      });
    }
  });