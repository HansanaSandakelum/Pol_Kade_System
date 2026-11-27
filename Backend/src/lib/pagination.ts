import type { Pagination } from './zod';

export function pageArgs(p: Pagination) {
  return { skip: (p.page - 1) * p.pageSize, take: p.pageSize };
}

/** Parse `sort=field:dir` against an allow-list; falls back to the default. */
export function sortArgs<T extends string>(
  sort: string | undefined,
  allowed: readonly T[],
  fallback: Record<string, 'asc' | 'desc'>,
): Record<string, 'asc' | 'desc'> {
  if (!sort) return fallback;
  const [field, dir] = sort.split(':') as [T, 'asc' | 'desc'];
  return allowed.includes(field) ? { [field]: dir } : fallback;
}

export class ListResult<T> {
  constructor(
    readonly items: T[],
    readonly meta: { page: number; pageSize: number; total: number },
  ) {}
}

export const listResult = <T>(items: T[], p: Pagination, total: number) =>
  new ListResult(items, { page: p.page, pageSize: p.pageSize, total });
