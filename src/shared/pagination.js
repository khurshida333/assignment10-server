// server/src/shared/pagination.js
import { z } from "zod";

export const paginationQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(10000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export function buildPaginationMeta({ page, limit, totalItems }) {
  const safePage = Math.max(1, Number.isInteger(page) ? page : 1);
  const safeLimit = Math.max(1, Number.isInteger(limit) ? limit : 20);
  const safeTotal = Math.max(0, Number.isInteger(totalItems) ? totalItems : 0);

  const totalPages = safeTotal === 0 ? 0 : Math.ceil(safeTotal / safeLimit);
  const hasNextPage = safeTotal > 0 && safePage < totalPages;
  const hasPreviousPage = safeTotal > 0 && safePage > 1;

  return {
    page: safePage,
    limit: safeLimit,
    totalItems: safeTotal,
    totalPages,
    hasNextPage,
    hasPreviousPage,
  };
}
