// server/src/infrastructure/cloudinary/cloudinary-verifier.js
import { isValidObjectId } from "../../shared/object-id.js";
import {
  ALLOWED_IMAGE_FORMATS,
  ADMIN_API_TIMEOUT_MS,
  MAX_IMAGE_BYTES,
  MIN_IMAGE_DIMENSION,
  MAX_IMAGE_DIMENSION,
  PUBLIC_UPLOAD_ROOT,
  SIGNED_TRANSFORMATION,
  UPLOAD_PURPOSE_VALUES,
} from "./cloudinary-policy.js";
import {
  ResourceNotFoundError,
  BusinessRuleError,
  UpstreamServiceError,
} from "../../shared/api-errors.js";

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const CLOUD_NAME_PATTERN = /^[a-z0-9][a-z0-9-]{1,62}$/;
const OBJECT_ID_SEGMENT_SOURCE = "[0-9a-fA-F]{24}";
const UUID_SEGMENT_SOURCE =
  "[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}";
const PURPOSE_SEGMENT_SOURCE =
  UPLOAD_PURPOSE_VALUES.map(escapeRegExp).join("|");
const FORMAT_SEGMENT_SOURCE = ALLOWED_IMAGE_FORMATS.map(escapeRegExp).join("|");
const ESCAPED_UPLOAD_ROOT = escapeRegExp(PUBLIC_UPLOAD_ROOT);
const ESCAPED_TRANSFORMATION = escapeRegExp(SIGNED_TRANSFORMATION);
const UPLOAD_ROOT_SEGMENT_COUNT = PUBLIC_UPLOAD_ROOT.split("/").length;

export const PUBLIC_ID_PATTERN = new RegExp(
  `^${ESCAPED_UPLOAD_ROOT}/${OBJECT_ID_SEGMENT_SOURCE}/(?:${PURPOSE_SEGMENT_SOURCE})/${UUID_SEGMENT_SOURCE}$`,
);

function normalizeObjectIdString(value) {
  if (!isValidObjectId(value)) {
    return null;
  }
  return typeof value === "string"
    ? value.trim().toLowerCase()
    : value.toHexString().toLowerCase();
}

export function isAllowedCatalogueImageUrl(url, cloudName, expectedPurpose) {
  if (
    typeof url !== "string" ||
    url.length === 0 ||
    typeof cloudName !== "string" ||
    !CLOUD_NAME_PATTERN.test(cloudName)
  ) {
    return false;
  }

  let purposeSource = `(?:${PURPOSE_SEGMENT_SOURCE})`;
  if (expectedPurpose !== undefined) {
    if (
      typeof expectedPurpose !== "string" ||
      !UPLOAD_PURPOSE_VALUES.includes(expectedPurpose)
    ) {
      return false;
    }
    purposeSource = escapeRegExp(expectedPurpose);
  }

  const escapedCloud = escapeRegExp(cloudName);
  const pattern = new RegExp(
    `^https://res\\.cloudinary\\.com/${escapedCloud}/image/upload/${ESCAPED_TRANSFORMATION}/v[1-9][0-9]*/${ESCAPED_UPLOAD_ROOT}/${OBJECT_ID_SEGMENT_SOURCE}/${purposeSource}/${UUID_SEGMENT_SOURCE}\\.(?:${FORMAT_SEGMENT_SOURCE})$`,
  );

  return pattern.test(url);
}

export async function verifyUploadedAsset({
  publicId,
  expectedUserId,
  expectedPurpose,
  cloudName,
  apiKey,
  apiSecret,
  fetchImpl = globalThis.fetch,
  timeoutMs = ADMIN_API_TIMEOUT_MS,
} = {}) {
  if (
    typeof cloudName !== "string" ||
    !CLOUD_NAME_PATTERN.test(cloudName) ||
    typeof apiKey !== "string" ||
    apiKey.trim().length === 0 ||
    typeof apiSecret !== "string" ||
    apiSecret.trim().length === 0
  ) {
    throw new UpstreamServiceError("Cloudinary is not configured.");
  }

  const normalizedExpectedUserId = normalizeObjectIdString(expectedUserId);
  if (!normalizedExpectedUserId) {
    throw new BusinessRuleError("Invalid expected user identifier.");
  }

  if (
    typeof expectedPurpose !== "string" ||
    !UPLOAD_PURPOSE_VALUES.includes(expectedPurpose)
  ) {
    throw new BusinessRuleError("Invalid expected upload purpose.");
  }

  if (
    !publicId ||
    typeof publicId !== "string" ||
    !PUBLIC_ID_PATTERN.test(publicId)
  ) {
    throw new BusinessRuleError("Invalid uploaded asset public ID format.");
  }

  const segments = publicId.split("/");
  const ownerSegment = segments[UPLOAD_ROOT_SEGMENT_COUNT];
  const purposeSegment = segments[UPLOAD_ROOT_SEGMENT_COUNT + 1];

  if (
    ownerSegment.toLowerCase() !== normalizedExpectedUserId ||
    purposeSegment !== expectedPurpose
  ) {
    throw new BusinessRuleError(
      "Uploaded asset does not belong to the authenticated user or purpose.",
    );
  }

  const authHeader = `Basic ${Buffer.from(`${apiKey}:${apiSecret}`).toString("base64")}`;
  // Cloudinary Admin API resource URL uses raw publicId without encoding slashes.
  // PUBLIC_ID_PATTERN strictly forbids traversal, query, fragment, and percent-encoded chars.
  const apiUrl = `https://api.cloudinary.com/v1_1/${cloudName}/resources/image/upload/${publicId}`;

  let response;
  try {
    response = await fetchImpl(apiUrl, {
      method: "GET",
      headers: {
        Authorization: authHeader,
      },
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    if (error?.name === "AbortError" || error?.name === "TimeoutError") {
      throw new UpstreamServiceError("Cloudinary verification timed out.");
    }
    throw new UpstreamServiceError(
      "Failed to communicate with Cloudinary verification API.",
    );
  }

  if (response.status === 404) {
    throw new ResourceNotFoundError(
      "Uploaded asset was not found in Cloudinary.",
    );
  }
  if (!response.ok) {
    throw new UpstreamServiceError("Cloudinary verification request failed.");
  }

  let asset;
  try {
    asset = await response.json();
  } catch {
    throw new UpstreamServiceError(
      "Invalid response from Cloudinary verification API.",
    );
  }

  if (
    !asset ||
    typeof asset !== "object" ||
    Array.isArray(asset) ||
    asset.resource_type !== "image" ||
    asset.type !== "upload" ||
    asset.public_id !== publicId
  ) {
    throw new BusinessRuleError("Uploaded asset metadata verification failed.");
  }

  if (typeof asset.format !== "string") {
    throw new BusinessRuleError("Uploaded asset format is not allowed.");
  }
  const format = asset.format.toLowerCase();
  if (!ALLOWED_IMAGE_FORMATS.includes(format)) {
    throw new BusinessRuleError("Uploaded asset format is not allowed.");
  }

  const { bytes, width, height, version } = asset;
  if (!Number.isInteger(bytes) || bytes <= 0 || bytes > MAX_IMAGE_BYTES) {
    throw new BusinessRuleError(
      "Uploaded asset file size is invalid or exceeds limit.",
    );
  }

  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width < MIN_IMAGE_DIMENSION ||
    width > MAX_IMAGE_DIMENSION ||
    height < MIN_IMAGE_DIMENSION ||
    height > MAX_IMAGE_DIMENSION
  ) {
    throw new BusinessRuleError("Uploaded asset dimensions are invalid.");
  }

  if (!Number.isInteger(version) || version <= 0) {
    throw new BusinessRuleError("Uploaded asset version is invalid.");
  }

  const canonicalUrl = `https://res.cloudinary.com/${cloudName}/image/upload/${SIGNED_TRANSFORMATION}/v${version}/${publicId}.${format}`;

  return {
    url: canonicalUrl,
    publicId,
    format,
    bytes,
    width,
    height,
  };
}
