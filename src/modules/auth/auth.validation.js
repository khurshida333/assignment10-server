// server/src/modules/auth/auth.validation.js
import { z } from "zod";
import { PASSWORD_POLICY, isValidPassword } from "../../shared/password.js";

function isValidPhotoUrl(value) {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

const emailSchema = z
  .string()
  .trim()
  .min(1, "Enter a valid email address.")
  .max(254, "Email must be 254 characters or fewer.")
  .email("Enter a valid email address.")
  .transform((value) => value.toLowerCase());

const nameSchema = z
  .string()
  .trim()
  .min(1, "Name is required.")
  .max(120, "Name must be 120 characters or fewer.");

const registrationPasswordSchema = z
  .string()
  .min(
    PASSWORD_POLICY.MIN_LENGTH,
    `Password must be at least ${PASSWORD_POLICY.MIN_LENGTH} characters.`,
  )
  .max(
    PASSWORD_POLICY.MAX_LENGTH,
    `Password must be ${PASSWORD_POLICY.MAX_LENGTH} characters or fewer.`,
  )
  .refine(
    isValidPassword,
    "Password must contain at least one uppercase and one lowercase letter.",
  );

const photoUrlSchema = z
  .string()
  .trim()
  .max(2048, "Photo URL must be 2048 characters or fewer.")
  .refine(isValidPhotoUrl, "Photo URL must be a valid HTTP or HTTPS URL.");

export const registerBodySchema = z
  .object({
    name: nameSchema,
    email: emailSchema,
    password: registrationPasswordSchema,
    photoURL: photoUrlSchema.nullable().optional(),
  })
  .strict();

export const loginBodySchema = z
  .object({
    email: emailSchema,
    password: z
      .string()
      .min(1, "Password is required.")
      .max(PASSWORD_POLICY.MAX_LENGTH, "Invalid email or password."),
  })
  .strict();
export const googleBodySchema = z
  .object({
    idToken: z.string().trim().min(1, "Google ID token is required."),
  })
  .strict();
