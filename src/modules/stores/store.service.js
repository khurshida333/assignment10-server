// server/src/modules/stores/store.service.js
import { STORE_STATUSES, Store } from "../../models/store.model.js";
import { ResourceNotFoundError } from "../../shared/api-errors.js";
import { buildPaginationMeta } from "../../shared/pagination.js";

export function presentPublicStoreDetail(doc) {
  return {
    id: doc._id.toString(),
    name: doc.name,
    slug: doc.slug,
    description: doc.description ?? "",
    logoUrl: doc.logoUrl ?? null,
    bannerUrl: doc.bannerUrl ?? null,
    createdAt:
      doc.createdAt instanceof Date
        ? doc.createdAt.toISOString()
        : doc.createdAt,
    updatedAt:
      doc.updatedAt instanceof Date
        ? doc.updatedAt.toISOString()
        : doc.updatedAt,
  };
}

function resolvePublicStoreSort(sort) {
  switch (sort) {
    case "name_desc":
      return { name: -1, _id: -1 };
    case "newest":
      return { createdAt: -1, _id: -1 };
    case "name_asc":
    default:
      return { name: 1, _id: 1 };
  }
}

export function createStoreService({ storeModel = Store } = {}) {
  async function listPublicStores({ page, limit, sort }) {
    const filter = { status: STORE_STATUSES.ACTIVE };
    const skip = (page - 1) * limit;

    const [docs, totalItems] = await Promise.all([
      storeModel
        .find(filter)
        .sort(resolvePublicStoreSort(sort))
        .skip(skip)
        .limit(limit)
        .lean(),
      storeModel.countDocuments(filter),
    ]);

    return {
      items: docs.map(presentPublicStoreDetail),
      pagination: buildPaginationMeta({ page, limit, totalItems }),
    };
  }

  async function getPublicStoreById(storeId) {
    const doc = await storeModel
      .findOne({ _id: storeId, status: STORE_STATUSES.ACTIVE })
      .lean();

    if (!doc) {
      throw new ResourceNotFoundError("Store not found.");
    }

    return presentPublicStoreDetail(doc);
  }

  return {
    listPublicStores,
    getPublicStoreById,
  };
}
