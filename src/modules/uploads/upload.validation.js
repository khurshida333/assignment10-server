// server/src/modules/uploads/upload.validation.js
import { z } from "zod";
import {
  UPLOAD_PURPOSE_VALUES,
  ALLOWED_IMAGE_MIME_TYPES,
  MAX_IMAGE_BYTES,
} from "../../infrastructure/cloudinary/cloudinary-policy.js";
import { PUBLIC_ID_PATTERN } from "../../infrastructure/cloudinary/cloudinary-verifier.js";

export const signatureBodySchema = z
  .object({
    purpose: z.enum(UPLOAD_PURPOSE_VALUES),
    contentType: z.enum(ALLOWED_IMAGE_MIME_TYPES),
    fileSize: z.number().int().min(1).max(MAX_IMAGE_BYTES),
  })
  .strict();

export const completeBodySchema = z
  .object({
    purpose: z.enum(UPLOAD_PURPOSE_VALUES),
    publicId: z
      .string()
      .trim()
      .min(1)
      .max(300)
      .regex(PUBLIC_ID_PATTERN, "Invalid uploaded asset public ID format."),
  })
  .strict();
