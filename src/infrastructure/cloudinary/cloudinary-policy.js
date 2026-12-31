// server/src/infrastructure/cloudinary/cloudinary-policy.js
export const UPLOAD_PURPOSES = Object.freeze({
  PRODUCT_IMAGE: "product_image",
  CATEGORY_IMAGE: "category_image",
});

export const UPLOAD_PURPOSE_VALUES = Object.freeze(
  Object.values(UPLOAD_PURPOSES),
);

export const ALLOWED_IMAGE_MIME_TYPES = Object.freeze([
  "image/jpeg",
  "image/png",
  "image/webp",
]);

export const ALLOWED_IMAGE_FORMATS = Object.freeze([
  "jpg",
  "jpeg",
  "png",
  "webp",
]);

export const MAX_IMAGE_BYTES = 5 * 1024 * 1024; // 5 MiB
export const MIN_IMAGE_DIMENSION = 16;
export const MAX_IMAGE_DIMENSION = 10000;
export const SIGNATURE_TTL_SECONDS = 300;
export const PUBLIC_UPLOAD_ROOT = "greenbasket/uploads";
export const ADMIN_API_TIMEOUT_MS = 8000;

export const SIGNED_TRANSFORMATION = "f_auto,q_auto";
