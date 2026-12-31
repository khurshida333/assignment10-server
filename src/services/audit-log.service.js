// server/src/services/audit-log.service.js
import {
  AUDIT_ACTOR_TYPES,
  AUDIT_ACTOR_TYPE_VALUES,
  AuditLog,
} from "../models/audit-log.model.js";
import { isValidObjectId } from "../shared/object-id.js";

export async function recordAuditLog(
  {
    actorType = AUDIT_ACTOR_TYPES.USER,
    actorId = null,
    action,
    targetType,
    targetId,
    metadata = {},
    requestId,
    ipAddress,
    session,
  } = {},
  { auditModel = AuditLog } = {},
) {
  if (!AUDIT_ACTOR_TYPE_VALUES.includes(actorType)) {
    throw new TypeError("actorType must be user or system.");
  }

  if (actorType === AUDIT_ACTOR_TYPES.USER) {
    if (!isValidObjectId(actorId)) {
      throw new TypeError(
        "A valid ObjectId actorId is required for user actors.",
      );
    }
  } else if (actorId !== null && actorId !== undefined) {
    throw new TypeError("actorId must be null or omitted for system actors.");
  }

  const normalizedAction = typeof action === "string" ? action.trim() : "";
  if (!normalizedAction) {
    throw new TypeError("A non-empty action is required.");
  }

  const normalizedTargetType =
    typeof targetType === "string" ? targetType.trim() : "";
  if (!normalizedTargetType) {
    throw new TypeError("A non-empty targetType is required.");
  }

  if (!isValidObjectId(targetId)) {
    throw new TypeError("A valid ObjectId targetId is required.");
  }

  const record = new auditModel({
    actorType,
    actorId: actorType === AUDIT_ACTOR_TYPES.SYSTEM ? null : actorId,
    action: normalizedAction,
    targetType: normalizedTargetType,
    targetId,
    metadata,
    requestId,
    ipAddress,
  });

  if (session) {
    await record.save({ session });
  } else {
    await record.save();
  }

  return record;
}
