// server/scripts/seed-dev.js
// Development-only idempotent seed data for the public marketplace.
// Never run against production: seeding bypasses seller onboarding/payment activation
// and creates an active store manager placeholder with no passwordHash.
import { fileURLToPath } from "node:url";
import { connectDatabase, disconnectDatabase } from "../src/config/database.js";
import { loadEnv } from "../src/config/env.js";
import { Category } from "../src/models/category.model.js";
import { Product } from "../src/models/product.model.js";
import { Store } from "../src/models/store.model.js";
import { StoreProduct } from "../src/models/store-product.model.js";
import { User } from "../src/models/user.model.js";

const DEV_MANAGER_EMAIL = "seed-manager@greenbasket.local";

// Fixed ObjectIds make repeated runs deterministic without hardcoding document IDs
// into the public frontend.
const COMPARISON_GROUPS = Object.freeze({
  OIL_1L: "60c72b2f9b1d8b2d88f10009",
  OIL_5L: "60c72b2f9b1d8b2d88f1000a",
  RICE_1KG: "60c72b2f9b1d8b2d88f1000b",
  RICE_5KG: "60c72b2f9b1d8b2d88f1000c",
  MILK_1L: "60c72b2f9b1d8b2d88f1000d",
});

const CATEGORIES = [
  {
    name: "Cooking Oil",
    slug: "cooking-oil",
    description: "Everyday cooking oils in standardized bottle sizes.",
    sortOrder: 1,
  },
  {
    name: "Rice and Grains",
    slug: "rice-and-grains",
    description: "Rice, lentils, and pantry grains.",
    sortOrder: 2,
  },
  {
    name: "Dairy",
    slug: "dairy",
    description: "Milk and fresh dairy essentials.",
    sortOrder: 3,
  },
  {
    name: "Fresh Produce",
    slug: "fresh-produce",
    description: "Fresh vegetables and fruit.",
    sortOrder: 4,
  },
];

const STORES = [
  {
    name: "Green Valley Grocery",
    slug: "green-valley-grocery",
    description: "Fresh produce and everyday essentials for your kitchen.",
    address: {
      street: "12 Green Valley Road",
      area: "Dhanmondi",
      city: "Dhaka",
      district: "Dhaka",
      postalCode: "1209",
    },
  },
  {
    name: "City Fresh Market",
    slug: "city-fresh-market",
    description: "Neighborhood groceries with daily stock updates.",
    address: {
      street: "45 Market Street",
      area: "Gulshan",
      city: "Dhaka",
      district: "Dhaka",
      postalCode: "1212",
    },
  },
  {
    name: "Riverside Mart",
    slug: "riverside-mart",
    description: "Pantry staples and household groceries.",
    address: {
      street: "8 Riverside Avenue",
      area: "Uttara",
      city: "Dhaka",
      district: "Dhaka",
      postalCode: "1230",
    },
  },
];

const PRODUCTS = [
  {
    name: "Sunflower Cooking Oil 1L",
    slug: "freshdrop-sunflower-cooking-oil-1l",
    brand: "FreshDrop",
    description: "Refined sunflower cooking oil in a 1 litre bottle.",
    categorySlug: "cooking-oil",
    unit: "litre",
    baseQuantity: 1,
    comparisonGroupId: COMPARISON_GROUPS.OIL_1L,
    attributes: { type: "sunflower", variant: "refined" },
  },
  {
    name: "Sunflower Cooking Oil 1L",
    slug: "golden-sun-sunflower-cooking-oil-1l",
    brand: "Golden Sun",
    description: "Refined sunflower cooking oil in a 1 litre bottle.",
    categorySlug: "cooking-oil",
    unit: "litre",
    baseQuantity: 1,
    comparisonGroupId: COMPARISON_GROUPS.OIL_1L,
    attributes: { type: "sunflower", variant: "refined" },
  },
  {
    name: "Sunflower Cooking Oil 5L",
    slug: "freshdrop-sunflower-cooking-oil-5l",
    brand: "FreshDrop",
    description: "Refined sunflower cooking oil in a 5 litre jar.",
    categorySlug: "cooking-oil",
    unit: "litre",
    baseQuantity: 5,
    comparisonGroupId: COMPARISON_GROUPS.OIL_5L,
    attributes: { type: "sunflower", variant: "refined" },
  },
  {
    name: "Basmati Rice 1kg",
    slug: "aroma-fields-basmati-rice-1kg",
    brand: "Aroma Fields",
    description: "Aged basmati rice, 1 kilogram pack.",
    categorySlug: "rice-and-grains",
    unit: "kg",
    baseQuantity: 1,
    comparisonGroupId: COMPARISON_GROUPS.RICE_1KG,
    attributes: { variant: "aged" },
  },
  {
    name: "Basmati Rice 1kg",
    slug: "golden-harvest-basmati-rice-1kg",
    brand: "Golden Harvest",
    description: "Aged basmati rice, 1 kilogram pack.",
    categorySlug: "rice-and-grains",
    unit: "kg",
    baseQuantity: 1,
    comparisonGroupId: COMPARISON_GROUPS.RICE_1KG,
    attributes: { variant: "aged" },
  },
  {
    name: "Basmati Rice 5kg",
    slug: "aroma-fields-basmati-rice-5kg",
    brand: "Aroma Fields",
    description: "Aged basmati rice, 5 kilogram bag.",
    categorySlug: "rice-and-grains",
    unit: "kg",
    baseQuantity: 5,
    comparisonGroupId: COMPARISON_GROUPS.RICE_5KG,
    attributes: { variant: "aged" },
  },
  {
    name: "Fresh Whole Milk 1L",
    slug: "dairy-best-whole-milk-1l",
    brand: "Dairy Best",
    description: "Pasteurized whole milk in a 1 litre carton.",
    categorySlug: "dairy",
    unit: "litre",
    baseQuantity: 1,
    comparisonGroupId: COMPARISON_GROUPS.MILK_1L,
    attributes: { variant: "whole" },
  },
  {
    name: "Farm Tomatoes 1kg",
    slug: "green-fields-tomatoes-1kg",
    brand: "Green Fields",
    description: "Fresh vine-ripened tomatoes, 1 kilogram.",
    categorySlug: "fresh-produce",
    unit: "kg",
    baseQuantity: 1,
    comparisonGroupId: null,
    attributes: { variant: "vine" },
  },
  {
    name: "Seasonal Mangoes 1kg",
    slug: "green-fields-seasonal-mangoes-1kg",
    brand: "Green Fields",
    description: "Inactive example product kept for local filter checks.",
    categorySlug: "fresh-produce",
    unit: "kg",
    baseQuantity: 1,
    comparisonGroupId: null,
    attributes: { variant: "seasonal" },
    isActive: false,
  },
];

// Prices are integer poisha: 16400 = ৳164.00.
// The FreshDrop ৳164.00 vs Golden Sun ৳180.00 compatible-product offers
// reproduce the PRD 8.9% cross-product comparison example. Store-offer
// advantage within one product is calculated separately against that product's
// next-cheapest eligible offer (৳185.00 for FreshDrop at City Fresh Market).
const OFFERS = [
  {
    productSlug: "freshdrop-sunflower-cooking-oil-1l",
    storeSlug: "green-valley-grocery",
    sku: "GVG-OIL-1L-FD",
    regularPrice: 18000,
    discountedPrice: 16400,
    stockOnHand: 25,
    isFeatured: true,
    status: "active",
  },
  {
    productSlug: "freshdrop-sunflower-cooking-oil-1l",
    storeSlug: "city-fresh-market",
    sku: "CFM-OIL-1L-FD",
    regularPrice: 18500,
    discountedPrice: null,
    stockOnHand: 18,
    isFeatured: false,
    status: "active",
  },
  {
    productSlug: "freshdrop-sunflower-cooking-oil-1l",
    storeSlug: "riverside-mart",
    sku: "RVM-OIL-1L-FD",
    regularPrice: 19000,
    discountedPrice: 17500,
    stockOnHand: 0,
    isFeatured: false,
    status: "active",
  },
  {
    productSlug: "golden-sun-sunflower-cooking-oil-1l",
    storeSlug: "city-fresh-market",
    sku: "CFM-OIL-1L-GS",
    regularPrice: 18000,
    discountedPrice: null,
    stockOnHand: 12,
    isFeatured: false,
    status: "active",
  },
  {
    productSlug: "golden-sun-sunflower-cooking-oil-1l",
    storeSlug: "riverside-mart",
    sku: "RVM-OIL-1L-GS",
    regularPrice: 18200,
    discountedPrice: null,
    stockOnHand: 10,
    isFeatured: false,
    status: "active",
  },
  {
    productSlug: "freshdrop-sunflower-cooking-oil-5l",
    storeSlug: "green-valley-grocery",
    sku: "GVG-OIL-5L-FD",
    regularPrice: 82000,
    discountedPrice: 78500,
    stockOnHand: 6,
    isFeatured: true,
    status: "active",
  },
  {
    productSlug: "aroma-fields-basmati-rice-1kg",
    storeSlug: "green-valley-grocery",
    sku: "GVG-RICE-1K-AF",
    regularPrice: 14500,
    discountedPrice: 13200,
    stockOnHand: 40,
    isFeatured: true,
    status: "active",
  },
  {
    productSlug: "aroma-fields-basmati-rice-1kg",
    storeSlug: "city-fresh-market",
    sku: "CFM-RICE-1K-AF",
    regularPrice: 14800,
    discountedPrice: null,
    stockOnHand: 30,
    isFeatured: false,
    status: "active",
  },
  {
    productSlug: "golden-harvest-basmati-rice-1kg",
    storeSlug: "riverside-mart",
    sku: "RVM-RICE-1K-GH",
    regularPrice: 13900,
    discountedPrice: 12900,
    stockOnHand: 22,
    isFeatured: true,
    status: "active",
  },
  {
    productSlug: "golden-harvest-basmati-rice-1kg",
    storeSlug: "city-fresh-market",
    sku: "CFM-RICE-1K-GH",
    regularPrice: 14200,
    discountedPrice: null,
    stockOnHand: 15,
    isFeatured: false,
    status: "active",
  },
  {
    productSlug: "aroma-fields-basmati-rice-5kg",
    storeSlug: "green-valley-grocery",
    sku: "GVG-RICE-5K-AF",
    regularPrice: 69000,
    discountedPrice: null,
    stockOnHand: 8,
    isFeatured: false,
    status: "active",
  },
  {
    productSlug: "dairy-best-whole-milk-1l",
    storeSlug: "green-valley-grocery",
    sku: "GVG-MILK-1L-DB",
    regularPrice: 12500,
    discountedPrice: 11900,
    stockOnHand: 32,
    isFeatured: true,
    status: "active",
  },
  {
    productSlug: "dairy-best-whole-milk-1l",
    storeSlug: "city-fresh-market",
    sku: "CFM-MILK-1L-DB",
    regularPrice: 12800,
    discountedPrice: null,
    stockOnHand: 20,
    isFeatured: false,
    status: "active",
  },
  {
    productSlug: "dairy-best-whole-milk-1l",
    storeSlug: "riverside-mart",
    sku: "RVM-MILK-1L-DB",
    regularPrice: 13000,
    discountedPrice: 12400,
    stockOnHand: 14,
    isFeatured: false,
    status: "active",
  },
  {
    productSlug: "green-fields-tomatoes-1kg",
    storeSlug: "city-fresh-market",
    sku: "CFM-TOM-1K-GF",
    regularPrice: 9000,
    discountedPrice: 7800,
    stockOnHand: 16,
    isFeatured: true,
    status: "active",
  },
  {
    productSlug: "green-fields-tomatoes-1kg",
    storeSlug: "green-valley-grocery",
    sku: "GVG-TOM-1K-GF-INACTIVE",
    regularPrice: 8500,
    discountedPrice: 7900,
    stockOnHand: 12,
    isFeatured: false,
    status: "inactive",
  },
];

export function assertSafeSeedEnvironment(config) {
  const dbName = String(config?.MONGODB_DB_NAME ?? "").toLowerCase();

  if (config?.NODE_ENV === "production" || dbName === "greenbasket") {
    throw new Error(
      "Development seeding is refused for production environments and the production database name.",
    );
  }

  if (dbName.includes("prod")) {
    throw new Error(
      "Development seeding is refused for databases whose name contains 'prod'.",
    );
  }
}

function addResult(accumulator, result) {
  accumulator.inserted += result.upsertedCount ?? 0;
  accumulator.modified += result.modifiedCount ?? 0;
  return accumulator;
}

export async function seedDevelopmentData() {
  await Promise.all([
    Category.init(),
    Product.init(),
    Store.init(),
    StoreProduct.init(),
    User.init(),
  ]);

  // An active store requires managerId. This placeholder has no passwordHash,
  // so it cannot authenticate via email/password; it exists only to satisfy the
  // approved active-store invariant in local development data.
  const manager = await User.findOneAndUpdate(
    { email: DEV_MANAGER_EMAIL },
    {
      $set: {
        name: "Development Store Manager",
        roles: ["customer", "store_manager"],
        status: "active",
      },
    },
    { upsert: true, returnDocument: "after", setDefaultsOnInsert: true },
  );

  const categoryIds = new Map();
  const categoryCounts = { inserted: 0, modified: 0 };
  for (const item of CATEGORIES) {
    const result = await Category.updateOne(
      { slug: item.slug },
      {
        $set: {
          name: item.name,
          description: item.description,
          isActive: true,
          sortOrder: item.sortOrder,
          image: null,
          parentId: null,
        },
      },
      { upsert: true, setDefaultsOnInsert: true },
    );
    addResult(categoryCounts, result);
    const doc = await Category.findOne({ slug: item.slug }).lean();
    categoryIds.set(item.slug, doc._id);
  }

  const storeIds = new Map();
  const storeCounts = { inserted: 0, modified: 0 };
  for (const item of STORES) {
    const result = await Store.updateOne(
      { slug: item.slug },
      {
        $set: {
          name: item.name,
          description: item.description,
          address: item.address,
          managerId: manager._id,
          status: "active",
          logoUrl: null,
          bannerUrl: null,
          phone: null,
          email: null,
        },
      },
      { upsert: true, setDefaultsOnInsert: true },
    );
    addResult(storeCounts, result);
    const doc = await Store.findOne({ slug: item.slug }).lean();
    storeIds.set(item.slug, doc._id);
  }

  const productIds = new Map();
  const productCounts = { inserted: 0, modified: 0 };
  for (const item of PRODUCTS) {
    const result = await Product.updateOne(
      { slug: item.slug },
      {
        $set: {
          name: item.name,
          brand: item.brand,
          description: item.description,
          categoryId: categoryIds.get(item.categorySlug),
          unit: item.unit,
          baseQuantity: item.baseQuantity,
          comparisonGroupId: item.comparisonGroupId,
          attributes: item.attributes,
          isActive: item.isActive ?? true,
          images: [],
        },
      },
      { upsert: true, setDefaultsOnInsert: true },
    );
    addResult(productCounts, result);
    const doc = await Product.findOne({ slug: item.slug }).lean();
    productIds.set(item.slug, doc._id);
  }

  const offerCounts = { inserted: 0, modified: 0 };
  for (const item of OFFERS) {
    const result = await StoreProduct.updateOne(
      {
        productId: productIds.get(item.productSlug),
        storeId: storeIds.get(item.storeSlug),
      },
      {
        $set: {
          sku: item.sku,
          regularPrice: item.regularPrice,
          discountedPrice: item.discountedPrice,
          stockOnHand: item.stockOnHand,
          reservedStock: 0,
          isFeatured: item.isFeatured,
          status: item.status,
        },
      },
      { upsert: true, setDefaultsOnInsert: true },
    );
    addResult(offerCounts, result);
  }

  return {
    categories: { count: CATEGORIES.length, ...categoryCounts },
    stores: { count: STORES.length, ...storeCounts },
    products: { count: PRODUCTS.length, ...productCounts },
    offers: { count: OFFERS.length, ...offerCounts },
  };
}

export async function runSeedCli() {
  const config = loadEnv();
  assertSafeSeedEnvironment(config);
  await connectDatabase(config);
  try {
    const summary = await seedDevelopmentData();
    console.info("Development seed complete:", JSON.stringify(summary));
    return summary;
  } finally {
    await disconnectDatabase();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  runSeedCli().catch((error) => {
    console.error("Development seed failed:", error.message);
    process.exitCode = 1;
  });
}
