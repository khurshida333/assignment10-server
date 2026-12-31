// server/src/modules/home/home.service.js
import { createCategoryService } from "../categories/category.service.js";
import { createProductService } from "../products/product.service.js";
import { createStoreService } from "../stores/store.service.js";

// Marketing copy only; all catalogue, offer, category, and store content
// returned by this endpoint comes from the database through public services.
export const HERO_SLIDES = Object.freeze([
  {
    id: "compare-prices",
    eyebrow: "Compare before you buy",
    heading: "Everyday groceries, clearer prices",
    description:
      "Discover equivalent products across active grocery stores and see backend-verified store offers side by side.",
    imageUrl: null,
    icon: "🥦",
    ctaLabel: "Shop now",
    ctaHref: "/shop",
  },
  {
    id: "special-offers",
    eyebrow: "Special offers",
    heading: "Spot real discounts on pantry staples",
    description:
      "Browse active discounted offers with original prices and savings calculated from eligible in-stock store prices.",
    imageUrl: null,
    icon: "🏷️",
    ctaLabel: "Shop now",
    ctaHref: "/shop?discounted=true",
  },
  {
    id: "local-stores",
    eyebrow: "Active grocery stores",
    heading: "Explore trusted neighborhood stores",
    description:
      "Find active stores, their product catalogues, and comparable offers in one place.",
    imageUrl: null,
    icon: "🛒",
    ctaLabel: "Shop now",
    ctaHref: "/stores",
  },
]);

const CATEGORY_LIMIT = 12;
const FEATURED_LIMIT = 8;
const DISCOUNTED_LIMIT = 8;
const STORE_LIMIT = 6;

export function createHomeService({
  config,
  categoryService = createCategoryService({ config }),
  productService = createProductService({ config }),
  storeService = createStoreService({ config }),
} = {}) {
  async function getHomeSections() {
    const [categories, featured, discounted, stores] = await Promise.all([
      categoryService.listPublicCategories({
        page: 1,
        limit: CATEGORY_LIMIT,
      }),
      productService.listPublicProducts({
        page: 1,
        limit: FEATURED_LIMIT,
        featured: true,
        sort: "price_asc",
      }),
      productService.listPublicProducts({
        page: 1,
        limit: DISCOUNTED_LIMIT,
        discounted: true,
        sort: "price_asc",
      }),
      storeService.listPublicStores({
        page: 1,
        limit: STORE_LIMIT,
        sort: "name_asc",
      }),
    ]);

    return {
      heroSlides: HERO_SLIDES.map((slide) => ({ ...slide })),
      categories: categories.items,
      featuredProducts: featured.items,
      specialOffers: discounted.items,
      stores: stores.items,
    };
  }

  return { getHomeSections };
}
