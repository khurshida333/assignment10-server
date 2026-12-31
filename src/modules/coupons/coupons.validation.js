// server/src/modules/coupons/coupons.validation.js
import { z } from "zod";
import { COUPON_DISCOUNT_TYPE_VALUES } from "../../models/coupon.model.js";

const objectIdSchema = z
  .string()
  .trim()
  .regex(/^[a-f\d]{24}$/i, "Must be a valid coupon ID.");

const optionalDateSchema = z
  .union([z.string().datetime(), z.date(), z.null()])
  .optional();

export const createCouponBodySchema = z
  .object({
    code: z.string().trim().min(3).max(40),
    description: z.string().trim().max(240).optional().default(""),
    discountType: z.enum(COUPON_DISCOUNT_TYPE_VALUES),
    discountValue: z.number().int().min(1),
    maxDiscountAmount: z
      .number()
      .int()
      .min(1)
      .nullable()
      .optional()
      .default(null),
    minSubtotal: z.number().int().min(0).optional().default(0),
    usageLimit: z.number().int().min(1).nullable().optional().default(null),
    perUserLimit: z.number().int().min(1).optional().default(1),
    startsAt: optionalDateSchema,
    expiresAt: optionalDateSchema,
    isActive: z.boolean().optional().default(true),
  })
  .strict()
  .refine(
    (data) => data.discountType !== "percentage" || data.discountValue <= 100,
    {
      message: "Percentage discountValue must be between 1 and 100.",
      path: ["discountValue"],
    },
  );

export const updateCouponBodySchema = z
  .object({
    description: z.string().trim().max(240).optional(),
    maxDiscountAmount: z.number().int().min(1).nullable().optional(),
    minSubtotal: z.number().int().min(0).optional(),
    usageLimit: z.number().int().min(1).nullable().optional(),
    perUserLimit: z.number().int().min(1).optional(),
    startsAt: optionalDateSchema,
    expiresAt: optionalDateSchema,
    isActive: z.boolean().optional(),
  })
  .strict();

export const couponIdParamSchema = z.object({
  couponId: objectIdSchema,
});
