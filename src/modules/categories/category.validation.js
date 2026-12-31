// server/src/modules/categories/category.validation.js
import { z } from "zod";
import { SLUG_PATTERN } from "../../shared/slug.js";
import { objectIdParamSchema, objectIdSchema } from "../../shared/object-id.js";
import { paginationQuerySchema } from "../../shared/pagination.js";

export const MAX_CATEGORY_SLUG_LENGTH = 120;

const categoryNameSchema = z
  .string()
  .trim()
  .min(2, "Category name must be at least 2 characters.")
  .max(100, "Category name must be 100 characters or fewer.");

const categorySlugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(2, "Slug must be at least 2 characters.")
  .max(
    MAX_CATEGORY_SLUG_LENGTH,
    `Slug must be ${MAX_CATEGORY_SLUG_LENGTH} characters or fewer.`,
  )
  .regex(
    SLUG_PATTERN,
    "Slug may only contain lowercase letters, numbers, and single hyphens.",
  );

const categoryDescriptionSchema = z
  .string()
  .trim()
  .max(1000, "Description must be 1000 characters or fewer.")
  .optional();

const categoryImageSchema = z
  .string()
  .trim()
  .min(1, "Image URL must not be empty.")
  .max(2048, "Image URL must be 2048 characters or fewer.")
  .nullable()
  .optional();

const categorySortOrderSchema = z
  .number()
  .int("sortOrder must be an integer.")
  .min(0, "sortOrder must be nonnegative.");

const parentIdQuerySchema = z
  .union([z.literal("null"), objectIdSchema])
  .optional();

const booleanQuerySchema = z
  .enum(["true", "false"])
  .transform((value) => value === "true")
  .optional();

export const categoryIdParamSchema = objectIdParamSchema("categoryId").strict();

export const listPublicCategoriesQuerySchema = z
  .object({
    page: paginationQuerySchema.shape.page,
    limit: paginationQuerySchema.shape.limit,
    parentId: parentIdQuerySchema,
  })
  .strict();

export const listAdminCategoriesQuerySchema = z
  .object({
    page: paginationQuerySchema.shape.page,
    limit: paginationQuerySchema.shape.limit,
    parentId: parentIdQuerySchema,
    isActive: booleanQuerySchema,
  })
  .strict();

export const createCategorySchema = z
  .object({
    name: categoryNameSchema,
    slug: categorySlugSchema.optional(),
    description: categoryDescriptionSchema,
    image: categoryImageSchema,
    parentId: objectIdSchema.nullable().optional(),
    sortOrder: categorySortOrderSchema.default(0),
  })
  .strict();

export const updateCategorySchema = z
  .object({
    name: categoryNameSchema.optional(),
    slug: categorySlugSchema.optional(),
    description: categoryDescriptionSchema,
    image: categoryImageSchema,
    parentId: objectIdSchema.nullable().optional(),
    isActive: z.boolean().optional(),
    sortOrder: categorySortOrderSchema.optional(),
  })
  .strict()
  .refine((body) => Object.keys(body).length > 0, {
    message: "At least one field must be provided for update.",
  });
