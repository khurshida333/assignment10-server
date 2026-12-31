// server/src/modules/categories/category.service.js
import { runInTransaction } from "../../config/transactions.js";
import { UPLOAD_PURPOSES } from "../../infrastructure/cloudinary/cloudinary-policy.js";
import { isAllowedCatalogueImageUrl } from "../../infrastructure/cloudinary/cloudinary-verifier.js";
import { AuditLog } from "../../models/audit-log.model.js";
import { Category } from "../../models/category.model.js";
import { Product } from "../../models/product.model.js";
import { recordAuditLog } from "../../services/audit-log.service.js";
import {
  BusinessRuleError,
  ConflictError,
  ResourceNotFoundError,
} from "../../shared/api-errors.js";
import { RequestValidationError } from "../../shared/auth-errors.js";
import { buildPaginationMeta } from "../../shared/pagination.js";
import { SLUG_PATTERN, slugify } from "../../shared/slug.js";
import { MAX_CATEGORY_SLUG_LENGTH } from "./category.validation.js";

export const MAX_CATEGORY_DEPTH = 5;
export const CATEGORY_SORT = Object.freeze({ sortOrder: 1, _id: 1 });
export const CATEGORY_AUDIT_ACTIONS = Object.freeze({
  CREATED: "category.created",
  UPDATED: "category.updated",
  ACTIVATED: "category.activated",
  DEACTIVATED: "category.deactivated",
});

export function presentCategory(doc) {
  return {
    id: doc._id.toString(),
    name: doc.name,
    slug: doc.slug,
    description: doc.description ?? "",
    image: doc.image ?? null,
    parentId: doc.parentId ? doc.parentId.toString() : null,
    isActive: doc.isActive === true,
    sortOrder: doc.sortOrder,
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

function buildListFilter({ parentId, isActive }) {
  const filter = {};

  if (typeof isActive === "boolean") {
    filter.isActive = isActive;
  }

  if (parentId !== undefined) {
    filter.parentId = parentId === "null" ? null : parentId;
  }

  return filter;
}

function resolveSlugForCreate(name, providedSlug) {
  if (providedSlug !== undefined) {
    return providedSlug;
  }

  const generated = slugify(name);
  if (
    generated.length < 2 ||
    generated.length > MAX_CATEGORY_SLUG_LENGTH ||
    !SLUG_PATTERN.test(generated)
  ) {
    throw new RequestValidationError([
      {
        field: "slug",
        message:
          "Could not derive a valid slug from the category name. Provide an explicit slug.",
      },
    ]);
  }

  return generated;
}

function assertValidCategoryImage(image, cloudinaryConfig) {
  if (image === undefined || image === null) {
    return;
  }

  if (!cloudinaryConfig?.enabled || !cloudinaryConfig?.cloudName) {
    throw new BusinessRuleError(
      "Category images are not allowed when Cloudinary is disabled.",
    );
  }

  if (
    !isAllowedCatalogueImageUrl(
      image,
      cloudinaryConfig.cloudName,
      UPLOAD_PURPOSES.CATEGORY_IMAGE,
    )
  ) {
    throw new BusinessRuleError(
      "Category image must be a verified Cloudinary category_image URL for the configured cloud.",
    );
  }
}

function mapDuplicateKeyError(error) {
  if (error?.code === 11000) {
    return new ConflictError("A category with this slug already exists.");
  }

  return error;
}

async function resolveParentChain({
  parentId,
  selfId = null,
  requireActive = true,
  categoryModel,
  session,
}) {
  const targetId = String(parentId);
  if (selfId !== null && targetId === String(selfId)) {
    throw new BusinessRuleError("A category cannot be its own parent.");
  }

  const visited = new Set();
  let currentId = targetId;
  let parentDoc = null;
  let depth = 0;

  while (currentId !== null) {
    if (selfId !== null && currentId === String(selfId)) {
      throw new BusinessRuleError("Category hierarchy cannot contain cycles.");
    }

    if (visited.has(currentId)) {
      throw new BusinessRuleError("Category hierarchy cannot contain cycles.");
    }

    visited.add(currentId);
    const doc = await categoryModel
      .findById(currentId)
      .select("_id parentId isActive")
      .session(session)
      .lean();

    if (!doc) {
      throw new BusinessRuleError("Referenced parent category does not exist.");
    }

    if (depth === 0) {
      parentDoc = doc;
      if (requireActive && !doc.isActive) {
        throw new BusinessRuleError(
          "Referenced parent category must be active.",
        );
      }
    }

    depth += 1;
    if (depth > MAX_CATEGORY_DEPTH) {
      throw new BusinessRuleError(
        `Category nesting depth must not exceed ${MAX_CATEGORY_DEPTH} levels.`,
      );
    }

    currentId = doc.parentId ? doc.parentId.toString() : null;
  }

  return { parentDoc, depth };
}

async function getSubtreeHeight({ categoryId, categoryModel, session }) {
  const visited = new Set([String(categoryId)]);
  let frontier = [categoryId];
  let height = 0;

  while (frontier.length > 0) {
    const children = await categoryModel
      .find({ parentId: { $in: frontier } })
      .select("_id")
      .session(session)
      .lean();

    const nextFrontier = [];
    for (const child of children) {
      const childId = child._id.toString();
      if (visited.has(childId)) {
        throw new BusinessRuleError(
          "Category hierarchy cannot contain cycles.",
        );
      }
      visited.add(childId);
      nextFrontier.push(child._id);
    }

    if (nextFrontier.length > 0) {
      height += 1;
      if (height >= MAX_CATEGORY_DEPTH) {
        throw new BusinessRuleError(
          `Category nesting depth must not exceed ${MAX_CATEGORY_DEPTH} levels.`,
        );
      }
    }

    frontier = nextFrontier;
  }

  return height;
}

async function assertCanDeactivate({
  categoryId,
  categoryModel,
  productModel,
  session,
}) {
  const activeChildCount = await categoryModel
    .countDocuments({ parentId: categoryId, isActive: true })
    .session(session);
  if (activeChildCount > 0) {
    throw new ConflictError(
      "Cannot deactivate a category while active child categories exist.",
    );
  }

  const activeProductCount = await productModel
    .countDocuments({ categoryId, isActive: true })
    .session(session);
  if (activeProductCount > 0) {
    throw new ConflictError(
      "Cannot deactivate a category while active products reference it.",
    );
  }
}

export function createCategoryService({
  config,
  categoryModel = Category,
  productModel = Product,
  auditModel = AuditLog,
  runTransaction = runInTransaction,
  auditRecorder = recordAuditLog,
} = {}) {
  const cloudinaryConfig = config?.CLOUDINARY;

  async function listCategories(filter, { page, limit }) {
    const skip = (page - 1) * limit;
    const [docs, totalItems] = await Promise.all([
      categoryModel
        .find(filter)
        .sort(CATEGORY_SORT)
        .skip(skip)
        .limit(limit)
        .lean(),
      categoryModel.countDocuments(filter),
    ]);

    return {
      items: docs.map(presentCategory),
      pagination: buildPaginationMeta({ page, limit, totalItems }),
    };
  }

  async function listPublicCategories({ page, limit, parentId }) {
    return listCategories(buildListFilter({ parentId, isActive: true }), {
      page,
      limit,
    });
  }

  async function getPublicCategoryById(categoryId) {
    const doc = await categoryModel
      .findOne({ _id: categoryId, isActive: true })
      .lean();

    if (!doc) {
      throw new ResourceNotFoundError("Category not found.");
    }

    return presentCategory(doc);
  }

  async function listAdminCategories({ page, limit, parentId, isActive }) {
    return listCategories(buildListFilter({ parentId, isActive }), {
      page,
      limit,
    });
  }

  async function getAdminCategoryById(categoryId) {
    const doc = await categoryModel.findById(categoryId).lean();

    if (!doc) {
      throw new ResourceNotFoundError("Category not found.");
    }

    return presentCategory(doc);
  }

  async function createCategory(input, context = {}) {
    assertValidCategoryImage(input.image, cloudinaryConfig);
    const slug = resolveSlugForCreate(input.name, input.slug);

    try {
      return await runTransaction(async (session) => {
        const parentId = input.parentId ?? null;

        if (parentId !== null) {
          const { depth: parentDepth } = await resolveParentChain({
            parentId,
            requireActive: true,
            categoryModel,
            session,
          });
          if (parentDepth + 1 > MAX_CATEGORY_DEPTH) {
            throw new BusinessRuleError(
              `Category nesting depth must not exceed ${MAX_CATEGORY_DEPTH} levels.`,
            );
          }
        }

        const category = new categoryModel({
          name: input.name,
          slug,
          description: input.description ?? "",
          image: input.image ?? null,
          parentId,
          isActive: true,
          sortOrder: input.sortOrder ?? 0,
        });

        await category.save({ session });

        const changedFields = [
          "name",
          "slug",
          "description",
          "image",
          "parentId",
          "isActive",
          "sortOrder",
        ];

        await auditRecorder(
          {
            actorType: "user",
            actorId: context.actor?.id,
            action: CATEGORY_AUDIT_ACTIONS.CREATED,
            targetType: "category",
            targetId: category._id,
            metadata: {
              newStatus: "active",
              changedFields,
            },
            requestId: context.requestId,
            ipAddress: context.ipAddress,
            session,
          },
          { auditModel },
        );

        return presentCategory(category);
      });
    } catch (error) {
      throw mapDuplicateKeyError(error);
    }
  }

  async function updateCategory(categoryId, input, context = {}) {
    if (input.image !== undefined) {
      assertValidCategoryImage(input.image, cloudinaryConfig);
    }

    try {
      return await runTransaction(async (session) => {
        const category = await categoryModel
          .findById(categoryId)
          .session(session);

        if (!category) {
          throw new ResourceNotFoundError("Category not found.");
        }

        const wasActive = category.isActive === true;
        const nextIsActive =
          input.isActive !== undefined ? input.isActive : wasActive;
        const previousParentId = category.parentId
          ? category.parentId.toString()
          : null;
        const nextParentId =
          input.parentId !== undefined ? input.parentId : previousParentId;
        const parentChanged = nextParentId !== previousParentId;
        const activating = !wasActive && nextIsActive;
        const deactivating = wasActive && !nextIsActive;

        if (deactivating) {
          await assertCanDeactivate({
            categoryId: category._id,
            categoryModel,
            productModel,
            session,
          });
        }

        if (nextParentId !== null && (parentChanged || activating)) {
          const { depth: parentDepth } = await resolveParentChain({
            parentId: nextParentId,
            selfId: category._id,
            requireActive: nextIsActive,
            categoryModel,
            session,
          });

          const subtreeHeight = parentChanged
            ? await getSubtreeHeight({
                categoryId: category._id,
                categoryModel,
                session,
              })
            : 0;

          if (parentDepth + 1 + subtreeHeight > MAX_CATEGORY_DEPTH) {
            throw new BusinessRuleError(
              `Category nesting depth must not exceed ${MAX_CATEGORY_DEPTH} levels.`,
            );
          }
        }

        const changedFields = [];

        if (input.name !== undefined && input.name !== category.name) {
          category.name = input.name;
          changedFields.push("name");
        }
        if (input.slug !== undefined && input.slug !== category.slug) {
          category.slug = input.slug;
          changedFields.push("slug");
        }
        if (
          input.description !== undefined &&
          input.description !== category.description
        ) {
          category.description = input.description;
          changedFields.push("description");
        }
        if (input.image !== undefined && input.image !== category.image) {
          category.image = input.image;
          changedFields.push("image");
        }
        if (parentChanged) {
          category.parentId = nextParentId;
          changedFields.push("parentId");
        }
        if (
          input.sortOrder !== undefined &&
          input.sortOrder !== category.sortOrder
        ) {
          category.sortOrder = input.sortOrder;
          changedFields.push("sortOrder");
        }
        if (input.isActive !== undefined && input.isActive !== wasActive) {
          category.isActive = input.isActive;
          changedFields.push("isActive");
        }

        if (changedFields.length === 0) {
          return presentCategory(category);
        }

        await category.save({ session });

        let action = CATEGORY_AUDIT_ACTIONS.UPDATED;
        const metadata = { changedFields };

        if (activating) {
          action = CATEGORY_AUDIT_ACTIONS.ACTIVATED;
          metadata.previousStatus = "inactive";
          metadata.newStatus = "active";
        } else if (deactivating) {
          action = CATEGORY_AUDIT_ACTIONS.DEACTIVATED;
          metadata.previousStatus = "active";
          metadata.newStatus = "inactive";
        }

        await auditRecorder(
          {
            actorType: "user",
            actorId: context.actor?.id,
            action,
            targetType: "category",
            targetId: category._id,
            metadata,
            requestId: context.requestId,
            ipAddress: context.ipAddress,
            session,
          },
          { auditModel },
        );

        return presentCategory(category);
      });
    } catch (error) {
      throw mapDuplicateKeyError(error);
    }
  }

  async function deactivateCategory(categoryId, context = {}) {
    return runTransaction(async (session) => {
      const category = await categoryModel
        .findById(categoryId)
        .session(session);

      if (!category) {
        throw new ResourceNotFoundError("Category not found.");
      }

      if (!category.isActive) {
        return presentCategory(category);
      }

      await assertCanDeactivate({
        categoryId: category._id,
        categoryModel,
        productModel,
        session,
      });

      category.isActive = false;
      await category.save({ session });

      await auditRecorder(
        {
          actorType: "user",
          actorId: context.actor?.id,
          action: CATEGORY_AUDIT_ACTIONS.DEACTIVATED,
          targetType: "category",
          targetId: category._id,
          metadata: {
            previousStatus: "active",
            newStatus: "inactive",
            changedFields: ["isActive"],
          },
          requestId: context.requestId,
          ipAddress: context.ipAddress,
          session,
        },
        { auditModel },
      );

      return presentCategory(category);
    });
  }

  return {
    listPublicCategories,
    getPublicCategoryById,
    listAdminCategories,
    getAdminCategoryById,
    createCategory,
    updateCategory,
    deactivateCategory,
  };
}
