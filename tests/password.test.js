// server/tests/password.test.js
import argon2 from "argon2";
import { describe, expect, it } from "vitest";
import {
  ARGON2ID_OPTIONS,
  PASSWORD_ERROR_CODES,
  PASSWORD_POLICY,
  PasswordValidationError,
  hashPassword,
  isValidPassword,
  needsPasswordRehash,
  validatePassword,
  verifyPassword,
} from "../src/shared/password.js";

describe("password utilities", () => {
  it("validates the PRD password rules without trimming", () => {
    expect(PASSWORD_POLICY.MIN_LENGTH).toBe(6);
    expect(PASSWORD_POLICY.MAX_LENGTH).toBe(128);

    for (const validPassword of [
      "Abcdef",
      "Password1",
      " UPPERlower ",
      `${"A"}${"a".repeat(PASSWORD_POLICY.MAX_LENGTH - 1)}`,
    ]) {
      expect(isValidPassword(validPassword)).toBe(true);
    }

    for (const invalidPassword of [
      "Abcde",
      "abcdef",
      "ABCDEF",
      "123456",
      "ABCDE1",
      "A".repeat(PASSWORD_POLICY.MAX_LENGTH) + "a",
      null,
      undefined,
      123456,
      ["Abcdef"],
      { password: "Abcdef" },
    ]) {
      expect(isValidPassword(invalidPassword)).toBe(false);
    }
  });

  it("throws a generic validation error without exposing the supplied password", () => {
    const suppliedPassword = "lowercase-only-secret";

    let caughtError;
    try {
      validatePassword(suppliedPassword);
    } catch (error) {
      caughtError = error;
    }

    expect(caughtError).toBeInstanceOf(PasswordValidationError);
    expect(caughtError.code).toBe(PASSWORD_ERROR_CODES.INVALID_PASSWORD);
    expect(caughtError.message).toBe(
      "Password does not meet the required policy.",
    );
    expect(caughtError.message).not.toContain(suppliedPassword);
  });

  it("hashes with Argon2id and verifies the exact password", async () => {
    const password = "CorrectHorse1";
    const hash = await hashPassword(password);

    expect(hash).toMatch(/^\$argon2id\$v=19\$/);
    expect(hash).toContain("m=65536,t=3,p=1");
    expect(hash).not.toContain(password);
    expect(ARGON2ID_OPTIONS.type).toBe(argon2.argon2id);
    expect(needsPasswordRehash(hash)).toBe(false);

    await expect(verifyPassword(password, hash)).resolves.toEqual({
      valid: true,
      needsRehash: false,
    });
    await expect(verifyPassword("WrongHorse1", hash)).resolves.toEqual({
      valid: false,
      needsRehash: false,
    });
  });

  it("never silently trims passwords during hashing or verification", async () => {
    const exactPassword = "  ExactPass  ";
    const hash = await hashPassword(exactPassword);

    await expect(verifyPassword(exactPassword, hash)).resolves.toEqual({
      valid: true,
      needsRehash: false,
    });
    await expect(verifyPassword(exactPassword.trim(), hash)).resolves.toEqual({
      valid: false,
      needsRehash: false,
    });
  });

  it("detects when a stored hash uses older Argon2id parameters", async () => {
    const password = "NeedsRehash1";
    const weakerHash = await argon2.hash(password, {
      type: argon2.argon2id,
      memoryCost: 8192,
      timeCost: 1,
      parallelism: 1,
      hashLength: 16,
    });

    expect(needsPasswordRehash(weakerHash)).toBe(true);
    await expect(verifyPassword(password, weakerHash)).resolves.toEqual({
      valid: true,
      needsRehash: true,
    });
  });

  it("returns generic invalid results for malformed hashes and oversized inputs", async () => {
    const validHash = await hashPassword("ValidPass1");

    await expect(
      verifyPassword("ValidPass1", "not-a-valid-hash"),
    ).resolves.toEqual({
      valid: false,
      needsRehash: false,
    });
    await expect(verifyPassword("ValidPass1", null)).resolves.toEqual({
      valid: false,
      needsRehash: false,
    });
    await expect(
      verifyPassword(
        "A".repeat(PASSWORD_POLICY.MAX_LENGTH + 1) + "a",
        validHash,
      ),
    ).resolves.toEqual({
      valid: false,
      needsRehash: false,
    });
    await expect(verifyPassword(null, validHash)).resolves.toEqual({
      valid: false,
      needsRehash: false,
    });

    expect(needsPasswordRehash("not-a-valid-hash")).toBe(false);
    expect(needsPasswordRehash(null)).toBe(false);
  });

  it("rejects invalid passwords before hashing", async () => {
    await expect(hashPassword("abcdef")).rejects.toBeInstanceOf(
      PasswordValidationError,
    );
    await expect(hashPassword("ABCDEF")).rejects.toBeInstanceOf(
      PasswordValidationError,
    );
    await expect(hashPassword("Abcde")).rejects.toBeInstanceOf(
      PasswordValidationError,
    );
  });
});
