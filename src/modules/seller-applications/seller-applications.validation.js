import { z } from "zod";
import { SELLER_APPLICATION_STATUS_VALUES } from "../../models/seller-application.model.js";

const objectIdSchema = z
  .string()
  .trim()
  .regex(/^[a-f\d]{24}$/i, "Must be a valid ID.");

const optionalUrlSchema = z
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

const sellerAddressSchema = z
  .object({
    street: z.string().trim().min(1).max(160),
    area: z.string().trim().max(80).nullable().optional().default(null),
    city: z.string().trim().min(1).max(80),
    district: z.string().trim().max(80).nullable().optional().default(null),
    postalCode: z.string().trim().max(20).nullable().optional().default(null),
    country: z.string().trim().min(1).max(80).optional().default("Bangladesh"),
  })
  .strict();

export const createSellerApplicationBodySchema = z
  .object({
    businessName: z.string().trim().min(2).max(140),
    storeName: z.string().trim().min(2).max(120),
    storeSlug: z
      .string()
      .trim()
      .lowercase()
      .min(2)
      .max(140)
      .regex(
        /^[a-z0-9]+(?:-[a-z0-9]+)*$/,
        "Slug must be lowercase letters, numbers, and hyphens.",
      )
      .optional(),
    phone: z.string().trim().min(6).max(30),
    address: sellerAddressSchema,
    documentUrl: optionalUrlSchema,
    documentPublicId: z.string().trim().max(512).nullable().optional(),
  })
  .strict();

export const replySellerApplicationBodySchema = z
  .object({
    message: z.string().trim().min(1).max(2000),
    documentUrl: optionalUrlSchema,
  })
  .strict();

export const adminReviewSellerApplicationBodySchema = z
  .object({
    decision: z.enum(["needs_info", "approve", "reject"]),
    note: z.string().trim().max(1000).optional().default(""),
    feeAmount: z.number().int().min(0).optional(),
  })
  .strict()
  .refine((data) => data.decision !== "reject" || data.note.trim().length > 0, {
    message:
      "A rejection reason note is required when rejecting an application.",
    path: ["note"],
  });

export const applicationIdParamSchema = z.object({
  applicationId: objectIdSchema,
});

export const adminSellerApplicationsQuerySchema = z
  .object({
    status: z.enum(SELLER_APPLICATION_STATUS_VALUES).optional(),
  })
  .strict();
