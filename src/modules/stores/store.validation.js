// server/src/modules/stores/store.validation.js
import { z } from "zod";
import { objectIdParamSchema } from "../../shared/object-id.js";
import { paginationQuerySchema } from "../../shared/pagination.js";

export const PUBLIC_STORE_SORT_VALUES = Object.freeze([
  "name_asc",
  "name_desc",
  "newest",
]);

export const storeIdParamSchema = objectIdParamSchema("storeId").strict();

export const listPublicStoresQuerySchema = z
  .object({
    page: paginationQuerySchema.shape.page,
    limit: paginationQuerySchema.shape.limit,
    sort: z.enum(PUBLIC_STORE_SORT_VALUES).default("name_asc"),
  })
  .strict();
