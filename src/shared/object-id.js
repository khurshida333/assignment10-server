// server/src/shared/object-id.js
import { z } from "zod";
import mongoose from "mongoose";

const OBJECT_ID_PATTERN = /^[0-9a-fA-F]{24}$/;

export const objectIdSchema = z
  .string()
  .trim()
  .regex(OBJECT_ID_PATTERN, "Invalid ID format.");

export function objectIdParamSchema(paramName = "id") {
  return z.object({
    [paramName]: objectIdSchema,
  });
}

export function isValidObjectId(value) {
  if (!value) {
    return false;
  }
  if (value instanceof mongoose.Types.ObjectId) {
    return true;
  }
  return typeof value === "string" && OBJECT_ID_PATTERN.test(value.trim());
}
