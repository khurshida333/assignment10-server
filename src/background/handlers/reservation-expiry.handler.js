// server/src/background/handlers/reservation-expiry.handler.js
import { PermanentHandlerError } from "../background-policy.js";

const OBJECT_ID_PATTERN = /^[a-f\d]{24}$/i;

export function createReservationExpiryHandler({ checkoutService } = {}) {
  if (
    !checkoutService ||
    typeof checkoutService.expireCheckoutReservations !== "function"
  ) {
    throw new TypeError(
      "checkoutService.expireCheckoutReservations is required.",
    );
  }

  return async function handleReservationExpiry({ payload }) {
    const checkoutId = payload?.checkoutId;
    if (typeof checkoutId !== "string" || !OBJECT_ID_PATTERN.test(checkoutId)) {
      throw new PermanentHandlerError(
        "Reservation-expiry job has an invalid checkoutId.",
        "INVALID_PAYLOAD",
      );
    }
    return checkoutService.expireCheckoutReservations(checkoutId);
  };
}

export function registerReservationExpiryHandler(registry, options) {
  registry.register(
    "inventory.reservation.expire",
    createReservationExpiryHandler(options),
  );
  return registry;
}
