// server/tests/roles-presenter.test.js
import mongoose from "mongoose";
import { describe, expect, it } from "vitest";
import {
  ACCOUNT_STATUSES,
  ACCOUNT_STATUS_VALUES,
  DEFAULT_PUBLIC_ROLES,
  ROLES,
  ROLE_VALUES,
  hasAnyRole,
  hasRole,
  isValidAccountStatus,
  isValidRole,
  isValidRoleSet,
} from "../src/shared/roles.js";
import { presentUser } from "../src/shared/user-presenter.js";

describe("role and account status definitions", () => {
  it("exports the approved roles and account statuses as frozen constants", () => {
    expect(ROLES).toEqual({
      CUSTOMER: "customer",
      STORE_MANAGER: "store_manager",
      ADMIN: "admin",
    });
    expect(ROLE_VALUES).toEqual(["customer", "store_manager", "admin"]);
    expect(ACCOUNT_STATUSES).toEqual({
      ACTIVE: "active",
      INACTIVE: "inactive",
      SUSPENDED: "suspended",
    });
    expect(ACCOUNT_STATUS_VALUES).toEqual(["active", "inactive", "suspended"]);
    expect(DEFAULT_PUBLIC_ROLES).toEqual(["customer"]);

    expect(Object.isFrozen(ROLES)).toBe(true);
    expect(Object.isFrozen(ROLE_VALUES)).toBe(true);
    expect(Object.isFrozen(ACCOUNT_STATUSES)).toBe(true);
    expect(Object.isFrozen(ACCOUNT_STATUS_VALUES)).toBe(true);
    expect(Object.isFrozen(DEFAULT_PUBLIC_ROLES)).toBe(true);
  });

  it("recognizes only the approved role and status values", () => {
    for (const role of ROLE_VALUES) {
      expect(isValidRole(role)).toBe(true);
    }

    for (const invalidRole of [
      "customer ",
      "Customer",
      "owner",
      "super_admin",
      "",
      null,
      undefined,
    ]) {
      expect(isValidRole(invalidRole)).toBe(false);
    }

    for (const status of ACCOUNT_STATUS_VALUES) {
      expect(isValidAccountStatus(status)).toBe(true);
    }

    for (const invalidStatus of ["pending", "Active", "", null, undefined]) {
      expect(isValidAccountStatus(invalidStatus)).toBe(false);
    }
  });

  it("validates role sets and enforces that store_manager retains customer", () => {
    expect(isValidRoleSet(["customer"])).toBe(true);
    expect(isValidRoleSet(["customer", "store_manager"])).toBe(true);
    expect(isValidRoleSet(["admin"])).toBe(true);

    expect(isValidRoleSet([])).toBe(false);
    expect(isValidRoleSet("customer")).toBe(false);
    expect(isValidRoleSet(["store_manager"])).toBe(false);
    expect(isValidRoleSet(["admin", "store_manager"])).toBe(false);
    expect(isValidRoleSet(["customer", "customer"])).toBe(false);
    expect(isValidRoleSet(["customer", "owner"])).toBe(false);
    expect(isValidRoleSet(null)).toBe(false);
  });

  it("checks role membership with the minimal role-policy helpers", () => {
    expect(hasRole(["customer", "store_manager"], "store_manager")).toBe(true);
    expect(hasRole(["customer", "store_manager"], "admin")).toBe(false);
    expect(hasRole(["customer"], "owner")).toBe(false);
    expect(hasRole(null, "customer")).toBe(false);
    expect(hasRole("customer", "customer")).toBe(false);

    expect(
      hasAnyRole(["customer", "store_manager"], ["admin", "store_manager"]),
    ).toBe(true);
    expect(hasAnyRole(["customer"], ["admin", "store_manager"])).toBe(false);
    expect(hasAnyRole(null, ["customer"])).toBe(false);
  });
});

describe("presentUser", () => {
  it("returns only the explicit public allowlist and copies roles", () => {
    const userId = new mongoose.Types.ObjectId();
    const input = {
      _id: userId,
      name: "Rahim Ahmed",
      email: "rahim@example.com",
      photoURL: "https://example.com/profile.jpg",
      phone: "+8801000000000",
      roles: ["customer", "store_manager"],
      status: "active",
      emailVerifiedAt: new Date(),
      createdAt: new Date(),
      updatedAt: new Date(),
      passwordHash: "secret-password-hash",
      refreshTokenHash: "secret-refresh-hash",
      sessionId: "secret-session",
      securityStamp: "secret-stamp",
      isAdmin: true,
    };

    const presented = presentUser(input);

    expect(Object.keys(presented).sort()).toEqual(
      ["id", "name", "email", "photoURL", "roles", "status"].sort(),
    );
    expect(presented).toEqual({
      id: userId.toString(),
      name: "Rahim Ahmed",
      email: "rahim@example.com",
      photoURL: "https://example.com/profile.jpg",
      roles: ["customer", "store_manager"],
      status: "active",
    });
    expect(presented).not.toHaveProperty("passwordHash");
    expect(presented).not.toHaveProperty("refreshTokenHash");
    expect(presented).not.toHaveProperty("phone");
    expect(presented).not.toHaveProperty("emailVerifiedAt");
    expect(presented).not.toHaveProperty("securityStamp");
    expect(presented.roles).not.toBe(input.roles);

    presented.roles.push("admin");
    expect(input.roles).toEqual(["customer", "store_manager"]);
  });

  it("accepts string ids, defaults a missing photo URL to null, and copies roles", () => {
    const roles = ["customer"];

    const presented = presentUser({
      _id: "507f1f77bcf86cd799439011",
      name: "Google User",
      email: "google@example.com",
      roles,
      status: "active",
    });

    expect(presented).toEqual({
      id: "507f1f77bcf86cd799439011",
      name: "Google User",
      email: "google@example.com",
      photoURL: null,
      roles: ["customer"],
      status: "active",
    });
    expect(presented.roles).not.toBe(roles);
  });

  it("uses the lean id field when no _id is present", () => {
    const presented = presentUser({
      id: "user-id",
      name: "Lean User",
      email: "lean@example.com",
      photoURL: null,
      roles: ["customer"],
      status: "inactive",
    });

    expect(presented.id).toBe("user-id");
    expect(presented.status).toBe("inactive");
  });

  it("rejects missing records or records without an id", () => {
    expect(() => presentUser(null)).toThrow(TypeError);
    expect(() => presentUser(undefined)).toThrow(TypeError);
    expect(() => presentUser("")).toThrow(TypeError);
    expect(() =>
      presentUser({ name: "No Id", email: "no-id@example.com" }),
    ).toThrow(/must include an id/);
  });
});
