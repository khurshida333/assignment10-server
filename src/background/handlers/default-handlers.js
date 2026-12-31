// server/src/background/handlers/default-handlers.js
import { createCheckoutService } from "../../modules/checkout/checkout.service.js";
import { registerDefaultEmailHandler } from "./email.handler.js";
import { registerReservationExpiryHandler } from "./reservation-expiry.handler.js";

export function registerDefaultHandlers(registry, dependencies = {}) {
  registerDefaultEmailHandler(registry, dependencies);
  const checkoutService =
    dependencies.checkoutService ??
    createCheckoutService({
      outboxService: dependencies.outboxService,
      jobService: dependencies.jobService,
    });
  registerReservationExpiryHandler(registry, { checkoutService });
  return registry;
}
