// server/src/shared/password.js
import argon2 from "argon2";

export const PASSWORD_POLICY = Object.freeze({
  MIN_LENGTH: 6,
  MAX_LENGTH: 128,
});

export const PASSWORD_ERROR_CODES = Object.freeze({
  INVALID_PASSWORD: "INVALID_PASSWORD",
});

export const ARGON2ID_OPTIONS = Object.freeze({
  type: argon2.argon2id,
  memoryCost: 65536,
  timeCost: 3,
  parallelism: 1,
  hashLength: 32,
});

export class PasswordValidationError extends Error {
  constructor() {
    super("Password does not meet the required policy.");
    this.name = "PasswordValidationError";
    this.code = PASSWORD_ERROR_CODES.INVALID_PASSWORD;
  }
}

export function isValidPassword(password) {
  return (
    typeof password === "string" &&
    password.length >= PASSWORD_POLICY.MIN_LENGTH &&
    password.length <= PASSWORD_POLICY.MAX_LENGTH &&
    /[A-Z]/.test(password) &&
    /[a-z]/.test(password)
  );
}

export function validatePassword(password) {
  if (!isValidPassword(password)) {
    throw new PasswordValidationError();
  }
}

export async function hashPassword(password) {
  validatePassword(password);
  return argon2.hash(password, ARGON2ID_OPTIONS);
}

export function needsPasswordRehash(passwordHash) {
  if (typeof passwordHash !== "string" || passwordHash.length === 0) {
    return false;
  }

  try {
    return argon2.needsRehash(passwordHash, ARGON2ID_OPTIONS);
  } catch {
    return false;
  }
}

export async function verifyPassword(password, passwordHash) {
  if (
    typeof password !== "string" ||
    password.length === 0 ||
    password.length > PASSWORD_POLICY.MAX_LENGTH ||
    typeof passwordHash !== "string" ||
    passwordHash.length === 0
  ) {
    return { valid: false, needsRehash: false };
  }

  try {
    const valid = await argon2.verify(passwordHash, password);
    if (!valid) {
      return { valid: false, needsRehash: false };
    }

    return {
      valid: true,
      needsRehash: needsPasswordRehash(passwordHash),
    };
  } catch {
    return { valid: false, needsRehash: false };
  }
}
