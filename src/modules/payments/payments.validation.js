// server/src/modules/payments/payments.validation.js
import { z } from "zod";

const objectIdSchema = z
  .string()
  .trim()
  .regex(/^[a-f\d]{24}$/i, "Must be a valid ID.");

export const initPaymentBodySchema = z
  .object({
    checkoutId: objectIdSchema,
  })
  .strict();

export const sslCommerzCallbackBodySchema = z
  .object({
    tran_id: z.string().trim().min(1),
    val_id: z.string().trim().optional(),
    status: z.string().trim().optional(),
    amount: z.union([z.string(), z.number()]).optional(),
    currency: z.string().trim().optional(),
    bank_tran_id: z.string().trim().optional(),
    card_type: z.string().trim().optional(),
    error: z.string().trim().optional(),
  })
  .passthrough();

export const paymentIdParamSchema = z.object({
  paymentId: objectIdSchema,
});
