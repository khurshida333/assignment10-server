//server/src/modules/planner/planner.routes.js
import { Router } from "express";
import { z } from "zod";
import { validateBody } from "../../middleware/validate-request.js";
import { Product } from "../../models/product.model.js";
import { StoreProduct } from "../../models/store-product.model.js";

const plannerRequestSchema = z
  .object({
    budget: z.number().int().min(100).max(1_000_000),
    keywords: z.array(z.string().trim().min(1).max(60)).min(1).max(15),
  })
  .strict();

export function createPlannerRouter() {
  const router = Router();

  router.post(
    "/suggest",
    validateBody(plannerRequestSchema),
    async (req, res, next) => {
      try {
        const { budget, keywords } = req.body;
        const regexes = keywords.map(
          (kw) => new RegExp(kw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i"),
        );

        const matchedProducts = await Product.find({
          isActive: true,
          $or: regexes.map((rx) => ({ name: rx })),
        })
          .select("_id name unit baseQuantity")
          .limit(30)
          .lean();

        const productIds = matchedProducts.map((p) => p._id);
        const offers = await StoreProduct.find({
          productId: { $in: productIds },
          status: "active",
          $expr: { $gt: ["$stockOnHand", "$reservedStock"] },
        })
          .sort({ discountedPrice: 1, regularPrice: 1 })
          .lean();

        const productMap = new Map(
          matchedProducts.map((p) => [String(p._id), p]),
        );

        const picked = [];
        const seenProducts = new Set();
        let estimatedTotal = 0;

        for (const offer of offers) {
          const pId = String(offer.productId);
          if (seenProducts.has(pId)) continue;
          const unitPrice = offer.discountedPrice ?? offer.regularPrice;
          if (estimatedTotal + unitPrice > budget) continue;

          const product = productMap.get(pId);
          seenProducts.add(pId);
          estimatedTotal += unitPrice;
          picked.push({
            storeProductId: String(offer._id),
            productId: pId,
            productName: product?.name ?? "Product",
            unitPrice,
            sku: offer.sku,
          });
        }

        res.json({
          success: true,
          data: {
            budget,
            estimatedTotal,
            remainingBudget: budget - estimatedTotal,
            items: picked,
          },
        });
      } catch (error) {
        next(error);
      }
    },
  );

  return router;
}

export default createPlannerRouter;
