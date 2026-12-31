// server/tests/marketplace-models.test.js
import { describe, expect, it, beforeAll, afterEach, afterAll } from "vitest";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import mongoose from "mongoose";
import { connectDatabase, disconnectDatabase } from "../src/config/database.js";
import { Store } from "../src/models/store.model.js";
import { Category } from "../src/models/category.model.js";
import { Product } from "../src/models/product.model.js";
import { StoreProduct } from "../src/models/store-product.model.js";

describe("Marketplace Models and Indexes", () => {
  let replSet;

  beforeAll(async () => {
    replSet = await MongoMemoryReplSet.create({
      binary: { version: "7.0.14" },
    });
    await connectDatabase({
      NODE_ENV: "test",
      MONGODB_URI: replSet.getUri(),
      MONGODB_DB_NAME: "greenbasket_models_test",
    });
    await Promise.all([
      Store.init(),
      Category.init(),
      Product.init(),
      StoreProduct.init(),
    ]);
  });

  afterEach(async () => {
    await Promise.all([
      Store.collection.deleteMany({}),
      Category.collection.deleteMany({}),
      Product.collection.deleteMany({}),
      StoreProduct.collection.deleteMany({}),
    ]);
  });

  afterAll(async () => {
    await disconnectDatabase();
    await replSet.stop();
  });

  it("enforces store unique slug and unique sparse sellerApplicationId with null conversion", async () => {
    const userId = new mongoose.Types.ObjectId();
    const store1 = await Store.create({
      name: "Fresh Valley",
      slug: "fresh-valley",
      logoUrl: "https://example.com/logo.png",
      bannerUrl: "https://example.com/banner.png",
      address: {
        street: "123 Main St",
        area: "Dhanmondi",
        city: "Dhaka",
        district: "Dhaka",
        postalCode: "1209",
      },
      managerId: userId,
      status: "active",
      sellerApplicationId: null,
    });
    expect(store1.sellerApplicationId).toBeUndefined();
    expect(store1.logoUrl).toBe("https://example.com/logo.png");
    expect(store1.bannerUrl).toBe("https://example.com/banner.png");
    expect(store1.address.country).toBe("Bangladesh");

    const store2 = await Store.create({
      name: "Green Grocer",
      slug: "green-grocer",
      address: { street: "456 Market Rd", city: "Dhaka" },
      managerId: userId,
      status: "active",
      sellerApplicationId: null,
    });
    expect(store2.sellerApplicationId).toBeUndefined();

    // Duplicate slug should fail
    await expect(
      Store.create({
        name: "Fresh Valley Duplicate",
        slug: "fresh-valley",
        address: { street: "789 Other St", city: "Dhaka" },
        managerId: userId,
      }),
    ).rejects.toThrow();

    // Non-null unique sellerApplicationId
    const appId = new mongoose.Types.ObjectId();
    const store3 = await Store.create({
      name: "Onboarding Store",
      slug: "onboarding-store",
      address: { street: "99 Park Ave", city: "Dhaka" },
      managerId: userId,
      status: "active",
      sellerApplicationId: appId,
    });
    expect(store3.sellerApplicationId.toString()).toBe(appId.toString());

    await expect(
      Store.create({
        name: "Onboarding Store 2",
        slug: "onboarding-store-2",
        address: { street: "100 Park Ave", city: "Dhaka" },
        managerId: userId,
        sellerApplicationId: appId,
      }),
    ).rejects.toThrow();
  });

  it("enforces canonical store image fields, approved address schema, and active managerId requirement", async () => {
    const userId = new mongoose.Types.ObjectId();

    await expect(
      Store.create({
        name: "Legacy Alias Logo",
        slug: "legacy-alias-logo",
        logo: "https://example.com/logo.png",
        address: { street: "10 Road", city: "Dhaka" },
        managerId: userId,
      }),
    ).rejects.toThrow();

    await expect(
      Store.create({
        name: "Legacy Alias Banner",
        slug: "legacy-alias-banner",
        banner: "https://example.com/banner.png",
        address: { street: "10 Road", city: "Dhaka" },
        managerId: userId,
      }),
    ).rejects.toThrow();

    await expect(
      Store.create({
        name: "Old Address Field",
        slug: "old-address-field",
        address: { line1: "10 Road", city: "Dhaka" },
        managerId: userId,
      }),
    ).rejects.toThrow();

    await expect(
      Store.create({
        name: "Active Without Manager",
        slug: "active-without-manager",
        address: { street: "10 Road", city: "Dhaka" },
        status: "active",
        managerId: null,
      }),
    ).rejects.toThrow(/managerId/);
  });

  it("enforces category unique slug and sortOrder integer validation", async () => {
    const cat = await Category.create({
      name: "Vegetables",
      slug: "vegetables",
      sortOrder: 1,
    });
    expect(cat.sortOrder).toBe(1);

    await expect(
      Category.create({
        name: "Duplicate Veg",
        slug: "vegetables",
        sortOrder: 2,
      }),
    ).rejects.toThrow();

    await expect(
      Category.create({
        name: "Bad Sort",
        slug: "bad-sort",
        sortOrder: 1.5,
      }),
    ).rejects.toThrow();
  });

  it("enforces product unique slug, unit/baseQuantity rules, and flat attributes validation", async () => {
    const categoryId = new mongoose.Types.ObjectId();
    const prod = await Product.create({
      name: "Organic Rice",
      slug: "organic-rice",
      brand: "Harvest",
      categoryId,
      unit: "kg",
      baseQuantity: 1,
      attributes: { type: "basmati", variant: "white" },
    });
    expect(prod.slug).toBe("organic-rice");

    await expect(
      Product.create({
        name: "Fractional Eggs",
        slug: "fractional-eggs",
        brand: "Farm",
        categoryId,
        unit: "piece",
        baseQuantity: 1.5,
      }),
    ).rejects.toThrow(/baseQuantity/);

    // Invalid attribute key with $ or .
    await expect(
      Product.create({
        name: "Bad Attr",
        slug: "bad-attr",
        brand: "Harvest",
        categoryId,
        unit: "kg",
        baseQuantity: 1,
        attributes: { "bad.key": "value" },
      }),
    ).rejects.toThrow();

    await expect(
      Product.create({
        name: "Bad Attr 2",
        slug: "bad-attr-2",
        brand: "Harvest",
        categoryId,
        unit: "kg",
        baseQuantity: 1,
        attributes: { $nested: "value" },
      }),
    ).rejects.toThrow();
  });

  it("enforces storeProduct unique productId+storeId, SKU uniqueness per store, and price/stock validation", async () => {
    const storeId1 = new mongoose.Types.ObjectId();
    const storeId2 = new mongoose.Types.ObjectId();
    const productId1 = new mongoose.Types.ObjectId();
    const productId2 = new mongoose.Types.ObjectId();
    const productId3 = new mongoose.Types.ObjectId();
    const productId4 = new mongoose.Types.ObjectId();
    const productId5 = new mongoose.Types.ObjectId();

    const sp1 = await StoreProduct.create({
      productId: productId1,
      storeId: storeId1,
      sku: "SKU-001",
      regularPrice: 15000,
      discountedPrice: 12000,
      stockOnHand: 50,
      reservedStock: 5,
    });
    expect(sp1.regularPrice).toBe(15000);

    // Duplicate productId + storeId should fail
    await expect(
      StoreProduct.create({
        productId: productId1,
        storeId: storeId1,
        regularPrice: 16000,
      }),
    ).rejects.toThrow();

    // Duplicate non-empty SKU in same store should fail (including surrounding whitespace)
    await expect(
      StoreProduct.create({
        productId: productId2,
        storeId: storeId1,
        sku: " SKU-001 ",
        regularPrice: 10000,
      }),
    ).rejects.toThrow();

    // Same non-empty SKU is permitted in a different store
    const spOtherStore = await StoreProduct.create({
      productId: productId1,
      storeId: storeId2,
      sku: "SKU-001",
      regularPrice: 14500,
    });
    expect(spOtherStore.sku).toBe("SKU-001");

    // Missing, null, empty, and whitespace-only SKUs normalize to null and do not collide
    const spMissing = await StoreProduct.create({
      productId: productId2,
      storeId: storeId1,
      regularPrice: 9000,
    });
    const spNull = await StoreProduct.create({
      productId: productId3,
      storeId: storeId1,
      sku: null,
      regularPrice: 9100,
    });
    const spEmpty = await StoreProduct.create({
      productId: productId4,
      storeId: storeId1,
      sku: "",
      regularPrice: 9200,
    });
    const spWhitespace = await StoreProduct.create({
      productId: productId5,
      storeId: storeId1,
      sku: "   ",
      regularPrice: 9300,
    });
    expect(spMissing.sku).toBeNull();
    expect(spNull.sku).toBeNull();
    expect(spEmpty.sku).toBeNull();
    expect(spWhitespace.sku).toBeNull();

    // Discounted price >= regular price fails pre-validate
    await expect(
      StoreProduct.create({
        productId: new mongoose.Types.ObjectId(),
        storeId: storeId1,
        regularPrice: 10000,
        discountedPrice: 10000,
      }),
    ).rejects.toThrow();

    // Reserved stock > stock on hand fails pre-validate
    await expect(
      StoreProduct.create({
        productId: new mongoose.Types.ObjectId(),
        storeId: storeId1,
        regularPrice: 10000,
        stockOnHand: 10,
        reservedStock: 15,
      }),
    ).rejects.toThrow();
  });

  it("defines expected MongoDB indexes without mixing sparse and partialFilterExpression", async () => {
    const [storeIndexes, categoryIndexes, productIndexes, storeProductIndexes] =
      await Promise.all([
        Store.collection.indexes(),
        Category.collection.indexes(),
        Product.collection.indexes(),
        StoreProduct.collection.indexes(),
      ]);

    expect(
      storeIndexes.find((idx) => idx.name === "stores_slug_unique"),
    ).toMatchObject({ key: { slug: 1 }, unique: true });
    expect(
      storeIndexes.find(
        (idx) => idx.name === "stores_seller_application_unique",
      ),
    ).toMatchObject({
      key: { sellerApplicationId: 1 },
      unique: true,
      sparse: true,
    });

    expect(
      categoryIndexes.find((idx) => idx.name === "categories_slug_unique"),
    ).toMatchObject({ key: { slug: 1 }, unique: true });

    expect(
      productIndexes.find((idx) => idx.name === "products_slug_unique"),
    ).toMatchObject({ key: { slug: 1 }, unique: true });

    expect(
      storeProductIndexes.find(
        (idx) => idx.name === "store_products_product_store_unique",
      ),
    ).toMatchObject({ key: { productId: 1, storeId: 1 }, unique: true });

    const skuIndex = storeProductIndexes.find(
      (idx) => idx.name === "store_products_sku_partial_unique",
    );
    expect(skuIndex).toMatchObject({
      key: { storeId: 1, sku: 1 },
      unique: true,
      partialFilterExpression: { sku: { $type: "string" } },
    });
    expect(skuIndex.sparse).toBeUndefined();
  });
});
