// server/src/background/handler-registry.js
import { assertValidBackgroundType } from "./background-policy.js";

export class HandlerRegistryError extends Error {
  constructor(message) {
    super(message);
    this.name = "HandlerRegistryError";
    this.code = "HANDLER_REGISTRY_ERROR";
  }
}

/**
 * Explicit allowlist of event/job type -> handler function.
 * No filesystem discovery or dynamic import from record strings.
 */
export function createHandlerRegistry() {
  const handlers = new Map();

  function register(type, handler) {
    try {
      assertValidBackgroundType(type, "handler type");
    } catch (error) {
      throw new HandlerRegistryError(error.message);
    }

    if (typeof handler !== "function") {
      throw new HandlerRegistryError(
        `Handler for "${type}" must be a function.`,
      );
    }

    if (handlers.has(type)) {
      throw new HandlerRegistryError(
        `Handler for "${type}" is already registered.`,
      );
    }

    handlers.set(type, handler);
    return registry;
  }

  function resolve(type) {
    if (typeof type !== "string") {
      return undefined;
    }

    return handlers.get(type);
  }

  function has(type) {
    return handlers.has(type);
  }

  function listTypes() {
    return [...handlers.keys()];
  }

  const registry = Object.freeze({
    register,
    resolve,
    has,
    listTypes,
  });

  return registry;
}
