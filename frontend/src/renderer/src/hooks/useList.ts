import { useEffect, useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type { SortingState } from '@tanstack/react-table';
import type { ListQuery, Paged } from '@renderer/types/api';

export function useDebounced<T>(value: T, ms = 250) {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

/** Server-side paged list: page, debounced search, sort and filters → TanStack Query. */
export function useServerList<T, F extends Record<string, string | number | boolean | undefined | null>>(key: string, fetcher: (q: ListQuery & F) => Promise<Paged<T>>, filters: F, opts: { pageSize?: number; defaultSort?: SortingState } = {}) {
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [sorting, setSorting] = useState<SortingState>(opts.defaultSort ?? []);
  const debounced = useDebounced(search);
  const pageSize = opts.pageSize ?? 25;
  const sort = sorting[0] ? `${sorting[0].id}:${sorting[0].desc ? 'desc' : 'asc'}` : undefined;
  const filterKey = JSON.stringify(filters);
  useEffect(() => setPage(1), [debounced, filterKey, sort]);
  const query = useQuery({
    queryKey: [key, page, pageSize, debounced, sort, filterKey],
    queryFn: () => fetcher({ page, pageSize, search: debounced || undefined, sort, ...filters }),
    placeholderData: keepPreviousData,
  });
  return {
    query,
    items: query.data?.items ?? [],
    total: query.data?.meta.total ?? 0,
    meta: query.data?.meta,
    search,
    setSearch,
    sorting,
    setSorting,
    pageProps: { page, pageSize, total: query.data?.meta.total ?? 0, onPage: setPage },
  };
}
