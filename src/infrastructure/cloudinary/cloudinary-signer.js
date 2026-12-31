// server/src/infrastructure/cloudinary/cloudinary-signer.js
import { createHash, randomUUID } from "node:crypto";
import { isValidObjectId } from "../../shared/object-id.js";
import {
  ALLOWED_IMAGE_FORMATS,
  PUBLIC_UPLOAD_ROOT,
  SIGNATURE_TTL_SECONDS,
  UPLOAD_PURPOSE_VALUES,
} from "./cloudinary-policy.js";

const CLOUD_NAME_PATTERN = /^[a-z0-9][a-z0-9-]{1,62}$/;
const EXCLUDED_SIGNATURE_PARAMS = new Set([
  "api_key",
  "cloud_name",
  "file",
  "resource_type",
  "signature",
]);

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function signUploadParams({ params, apiSecret } = {}) {
  if (!isPlainObject(params)) {
    throw new TypeError("Params object is required for signing.");
  }
  if (!apiSecret || typeof apiSecret !== "string") {
    throw new TypeError("Cloudinary API secret is required.");
  }

  const sortedKeys = Object.keys(params)
    .filter(
      (key) =>
        !EXCLUDED_SIGNATURE_PARAMS.has(key) &&
        params[key] !== undefined &&
        params[key] !== null &&
        params[key] !== "",
    )
    .sort();

  const toSign = sortedKeys
    .map((key) => {
      const value = Array.isArray(params[key])
        ? params[key].join(",")
        : String(params[key]);
      return `${key}=${value}`;
    })
    .join("&");

  return createHash("sha1")
    .update(toSign + apiSecret, "utf8")
    .digest("hex");
}

export function buildUploadSignature({
  purpose,
  userId,
  cloudName,
  apiKey,
  apiSecret,
  now = new Date(),
} = {}) {
  if (
    typeof cloudName !== "string" ||
    !CLOUD_NAME_PATTERN.test(cloudName) ||
    typeof apiKey !== "string" ||
    apiKey.trim().length === 0 ||
    typeof apiSecret !== "string" ||
    apiSecret.trim().length === 0
  ) {
    throw new Error("Cloudinary credentials are not fully configured.");
  }
  if (typeof purpose !== "string" || !UPLOAD_PURPOSE_VALUES.includes(purpose)) {
    throw new TypeError("Unsupported upload purpose.");
  }
  if (!isValidObjectId(userId)) {
    throw new TypeError("A valid ObjectId userId is required.");
  }
  if (!(now instanceof Date) || Number.isNaN(now.getTime())) {
    throw new TypeError("A valid Date is required for now.");
  }

  const normalizedUserId =
    typeof userId === "string"
      ? userId.trim().toLowerCase()
      : userId.toHexString().toLowerCase();
  const timestamp = Math.floor(now.getTime() / 1000);
  const publicId = `${PUBLIC_UPLOAD_ROOT}/${normalizedUserId}/${purpose}/${randomUUID().toLowerCase()}`;

  const params = {
    allowed_formats: ALLOWED_IMAGE_FORMATS.join(","),
    overwrite: "false",
    public_id: publicId,
    timestamp: String(timestamp),
  };

  const signature = signUploadParams({ params, apiSecret });
  const expiresAt = new Date(
    (timestamp + SIGNATURE_TTL_SECONDS) * 1000,
  ).toISOString();

  return {
    cloudName,
    apiKey,
    uploadUrl: `https://api.cloudinary.com/v1_1/${cloudName}/image/upload`,
    params,
    signature,
    expiresAt,
  };
}
