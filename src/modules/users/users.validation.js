// server/src/modules/users/users.validation.js
import { z } from "zod";

function isValidPhotoUrl(value) {
  if (value === null || value === "") {
    return true;
  }
  try {
    const parsed = new URL(value);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

export const updateMeBodySchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1, "name must not be empty")
      .max(120, "name must be at most 120 characters")
      .optional(),
    phone: z
      .string()
      .trim()
      .max(32, "phone must be at most 32 characters")
      .nullable()
      .optional(),
    photoURL: z
      .string()
      .trim()
      .max(2048, "photoURL must be at most 2048 characters")
      .refine(isValidPhotoUrl, {
        message: "photoURL must be a valid http or https URL",
      })
      .nullable()
      .optional(),
  })
  .strict()
  .refine(
    (data) =>
      data.name !== undefined ||
      data.phone !== undefined ||
      data.photoURL !== undefined,
    {
      message: "At least one profile field must be provided.",
    },
  );
