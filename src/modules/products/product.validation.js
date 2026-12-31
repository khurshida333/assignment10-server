// server/src/modules/products/product.validation.js
import { z } from "zod";
import {
  PRODUCT_UNITS,
  PRODUCT_UNIT_VALUES,
} from "../../models/product.model.js";
import { objectIdParamSchema, objectIdSchema } from "../../shared/object-id.js";
import { paginationQuerySchema } from "../../shared/pagination.js";
import { SLUG_PATTERN } from "../../shared/slug.js";

export const MAX_PRODUCT_SLUG_LENGTH = 180;
export const MAX_PRODUCT_IMAGES = 8;
export const MAX_PRODUCT_ATTRIBUTE_KEYS = 30;
export const MAX_SEARCH_QUERY_LENGTH = 100;
export const PRODUCT_SORT_VALUES = Object.freeze([
  "newest",
  "name_asc",
  "name_desc",
  "price_asc",
  "price_desc",
]);

const ATTRIBUTE_KEY_PATTERN = /^[a-zA-Z][a-zA-Z0-9_]{0,49}$/;

const productNameSchema = z
  .string()
  .trim()
  .min(2, "Product name must be at least 2 characters.")
  .max(160, "Product name must be 160 characters or fewer.");

const productSlugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(2, "Slug must be at least 2 characters.")
  .max(
    MAX_PRODUCT_SLUG_LENGTH,
    `Slug must be ${MAX_PRODUCT_SLUG_LENGTH} characters or fewer.`,
  )
  .regex(
    SLUG_PATTERN,
    "Slug may only contain lowercase letters, numbers, and single hyphens.",
  );

const productBrandSchema = z
  .string()
  .trim()
  .min(1, "Brand is required.")
  .max(100, "Brand must be 100 characters or fewer.");

const productDescriptionSchema = z
  .string()
  .trim()
  .max(4000, "Description must be 4000 characters or fewer.")
  .optional();

const productUnitSchema = z.enum(PRODUCT_UNIT_VALUES);

const productBaseQuantitySchema = z
  .number()
  .finite("baseQuantity must be a finite number.")
  .min(0.000001, "baseQuantity must be greater than zero.");

const productImagesSchema = z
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

const productAttributesSchema = z
  .record(z.string(), z.unknown())
  .superRefine((attributes, ctx) => {
    const keys = Object.keys(attributes);
    if (keys.length > MAX_PRODUCT_ATTRIBUTE_KEYS) {
      ctx.addIssue({
        code: "custom",
        message: `attributes may contain at most ${MAX_PRODUCT_ATTRIBUTE_KEYS} keys.`,
      });
      return;
    }

    for (const key of keys) {
      if (
        !ATTRIBUTE_KEY_PATTERN.test(key) ||
        key.includes("$") ||
        key.includes(".")
      ) {
        ctx.addIssue({
          code: "custom",
          path: [key],
          message: "Attribute key is invalid.",
        });
        continue;
      }

      const value = attributes[key];
      if (
        value !== null &&
        typeof value !== "string" &&
        typeof value !== "number" &&
        typeof value !== "boolean"
      ) {
        ctx.addIssue({
          code: "custom",
          path: [key],
          message: "Attribute value must be a primitive or null.",
        });
      } else if (typeof value === "string" && value.length > 100) {
        ctx.addIssue({
          code: "custom",
          path: [key],
          message: "Attribute string value must be 100 characters or fewer.",
        });
      } else if (typeof value === "number" && !Number.isFinite(value)) {
        ctx.addIssue({
          code: "custom",
          path: [key],
          message: "Attribute numeric value must be finite.",
        });
      }
    }
  });

const booleanQuerySchema = z
  .enum(["true", "false"])
  .transform((value) => value === "true")
  .optional();

const searchQuerySchema = z
  .string()
  .trim()
  .max(
    MAX_SEARCH_QUERY_LENGTH,
    `Search query must be ${MAX_SEARCH_QUERY_LENGTH} characters or fewer.`,
  )
  .transform((value) => (value.length === 0 ? undefined : value))
  .optional();

const nonNegativePoishaQuerySchema = z
  .string()
  .trim()
  .regex(/^(0|[1-9][0-9]*)$/, "Price must be a nonnegative integer (poisha).")
  .transform((value) => Number(value))
  .refine((value) => Number.isSafeInteger(value) && value >= 0, {
    message: "Price must be a nonnegative safe integer (poisha).",
  })
  .optional();

export const productIdParamSchema = objectIdParamSchema("productId").strict();

export const listPublicProductsQuerySchema = z
  .object({
    page: paginationQuerySchema.shape.page,
    limit: paginationQuerySchema.shape.limit,
    q: searchQuerySchema,
    categoryId: objectIdSchema.optional(),
    storeId: objectIdSchema.optional(),
    brand: z.string().trim().min(1).max(100).optional(),
    minPrice: nonNegativePoishaQuerySchema,
    maxPrice: nonNegativePoishaQuerySchema,
    inStock: booleanQuerySchema,
    discounted: booleanQuerySchema,
    featured: booleanQuerySchema,
    sort: z.enum(PRODUCT_SORT_VALUES).default("newest"),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (
      data.minPrice !== undefined &&
      data.maxPrice !== undefined &&
      data.minPrice > data.maxPrice
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["maxPrice"],
        message: "maxPrice must be greater than or equal to minPrice.",
      });
    }
  });

export const listAdminProductsQuerySchema = z
  .object({
    page: paginationQuerySchema.shape.page,
    limit: paginationQuerySchema.shape.limit,
    isActive: booleanQuerySchema,
    categoryId: objectIdSchema.optional(),
    comparisonGroupId: objectIdSchema.optional(),
    brand: z.string().trim().min(1).max(100).optional(),
    q: searchQuerySchema,
  })
  .strict();

export const createProductSchema = z
  .object({
    name: productNameSchema,
    slug: productSlugSchema.optional(),
    brand: productBrandSchema,
    description: productDescriptionSchema,
    categoryId: objectIdSchema,
    unit: productUnitSchema,
    baseQuantity: productBaseQuantitySchema,
    images: productImagesSchema.default([]),
    comparisonGroupId: objectIdSchema.nullable().optional(),
    attributes: productAttributesSchema.default({}),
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

export const updateProductSchema = z
  .object({
    name: productNameSchema.optional(),
    slug: productSlugSchema.optional(),
    brand: productBrandSchema.optional(),
    description: productDescriptionSchema,
    categoryId: objectIdSchema.optional(),
    unit: productUnitSchema.optional(),
    baseQuantity: productBaseQuantitySchema.optional(),
    images: productImagesSchema.optional(),
    comparisonGroupId: objectIdSchema.nullable().optional(),
    attributes: productAttributesSchema.optional(),
    isActive: z.boolean().optional(),
  })
  .strict()
  .refine((body) => Object.keys(body).length > 0, {
    message: "At least one field must be provided for update.",
  })
  .superRefine((data, ctx) => {
    if (
      data.unit === PRODUCT_UNITS.PIECE &&
      data.baseQuantity !== undefined &&
      !Number.isSafeInteger(data.baseQuantity)
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["baseQuantity"],
        message: "baseQuantity must be a positive integer when unit is piece.",
      });
    }
  });
