// server/src/modules/ai-chat/ai-chat.routes.js
import { Router } from "express";
import { z } from "zod";
import { validateBody } from "../../middleware/validate-request.js";
import { Store } from "../../models/store.model.js";
import { Category } from "../../models/category.model.js";
import { Product } from "../../models/product.model.js";
import { StoreProduct } from "../../models/store-product.model.js";

const chatBodySchema = z
  .object({
    message: z.string().trim().min(1).max(1500),
    history: z
      .array(
        z.object({
          role: z.enum(["user", "model"]),
          text: z.string().trim().min(1).max(1500),
        }),
      )
      .max(10)
      .optional()
      .default([]),
  })
  .strict();

async function buildGreenBasketContext() {
  const [stores, categories, products, offers] = await Promise.all([
    Store.find({ status: "active" })
      .select("name address.city")
      .limit(20)
      .lean(),
    Category.find({ isActive: true }).select("name").limit(30).lean(),
    Product.find({ isActive: true })
      .select("_id name brand unit baseQuantity")
      .limit(40)
      .lean(),
    StoreProduct.find({
      status: "active",
      $expr: { $gt: ["$stockOnHand", "$reservedStock"] },
    })
      .select("productId regularPrice discountedPrice")
      .limit(60)
      .lean(),
  ]);

  const lowestPriceByProduct = new Map();
  for (const offer of offers) {
    const key = String(offer.productId);
    const price = offer.discountedPrice ?? offer.regularPrice;
    const prev = lowestPriceByProduct.get(key);
    if (prev === undefined || price < prev) {
      lowestPriceByProduct.set(key, price);
    }
  }

  const productLines = products.map((p) => {
    const price = lowestPriceByProduct.get(String(p._id));
    const qty = p.baseQuantity ? `${p.baseQuantity} ${p.unit}` : p.unit;
    return `- ${p.name} (${qty})${price !== undefined ? `: from ৳${price}` : ""}`;
  });

  return [
    "You are GreenBasket Assistant, the official shopping and business assistant for GreenBasket, a multi-store online grocery marketplace in Bangladesh.",
    "Platform facts:",
    "- Customers can browse products, compare prices across stores, add items to cart from multiple stores, apply coupons, and place orders.",
    "- Payment methods: SSLCommerz (online cards/mobile banking/net banking) and Cash on Delivery (COD).",
    "- Sellers can apply via Become a Seller (/become-seller). After admin approval and onboarding fee payment, they receive Store Manager access to manage inventory, offers, and orders.",
    "- Keep answers concise, helpful, accurate, and grounded strictly in the catalog below. Never invent products, prices, or policies.",
    `Active stores: ${stores.map((s) => `${s.name} (${s.address?.city ?? "Bangladesh"})`).join(", ") || "None listed yet"}.`,
    `Categories: ${categories.map((c) => c.name).join(", ") || "None listed yet"}.`,
    "Current in-stock sample catalog:",
    ...productLines,
  ].join("\n");
}

export function createAiChatRouter() {
  const router = Router();

  router.post(
    "/chat",
    validateBody(chatBodySchema),
    async (req, res, next) => {
      try {
        const apiKey = process.env.GEMINI_API_KEY;
        const rawModel = process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";
        const model = rawModel.replace(/^models\//, "");
        if (!apiKey) {
          return res.status(503).json({
            success: false,
            error: {
              code: "AI_NOT_CONFIGURED",
              message: "GEMINI_API_KEY is not configured on the server.",
            },
          });
        }

        const systemContext = await buildGreenBasketContext();
        const contents = [
          ...req.body.history.map((turn) => ({
            role: turn.role,
            parts: [{ text: turn.text }],
          })),
          { role: "user", parts: [{ text: req.body.message }] },
        ];

        const response = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              system_instruction: { parts: [{ text: systemContext }] },
              contents,
            }),
          },
        );

        const data = await response.json();
        if (!response.ok) {
          return res.status(response.status === 429 ? 429 : 502).json({
            success: false,
            error: {
              code: "AI_PROVIDER_ERROR",
              message: data?.error?.message || "AI service failed to respond.",
            },
          });
        }

        const reply =
          data?.candidates?.[0]?.content?.parts?.[0]?.text?.trim() ||
          "Sorry, I could not generate a response right now.";

        res.json({ success: true, data: { reply } });
      } catch (error) {
        next(error);
      }
    },
  );

  return router;
}

export default createAiChatRouter;