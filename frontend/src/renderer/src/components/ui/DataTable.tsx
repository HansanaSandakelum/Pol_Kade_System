import { useState, type ReactNode } from 'react';
import {
  flexRender,
  getCoreRowModel,
  getSortedRowModel,
  useReactTable,
  type ColumnDef,
  type OnChangeFn,
  type SortingState,
  type VisibilityState,
} from '@tanstack/react-table';
import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight } from 'lucide-react';
import { cn } from '@renderer/lib/cn';
import { EmptyState, Skeleton } from './Card';

export type { ColumnDef } from '@tanstack/react-table';

declare module '@tanstack/react-table' {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  interface ColumnMeta<TData, TValue> {
    align?: 'left' | 'right' | 'center';
    width?: number | string;
  }
}

export interface DataTableProps<T> {
  data: T[];
  columns: ColumnDef<T, unknown>[];
  loading?: boolean;
  /** server-side sorting: pass sorting + onSortingChange; otherwise sorts client-side */
  sorting?: SortingState;
  onSortingChange?: OnChangeFn<SortingState>;
  columnVisibility?: VisibilityState;
  onRowClick?: (row: T) => void;
  empty?: ReactNode;
  footer?: ReactNode;
  page?: { page: number; pageSize: number; total: number; onPage: (p: number) => void };
  className?: string;
  rowClassName?: (row: T) => string | undefined;
}

export function DataTable<T>({ data, columns, loading, sorting, onSortingChange, columnVisibility, onRowClick, empty, footer, page, className, rowClassName }: DataTableProps<T>) {
  const [localSort, setLocalSort] = useState<SortingState>([]);
  const manual = !!onSortingChange;
  const table = useReactTable({
    data,
    columns,
    state: { sorting: manual ? sorting : localSort, columnVisibility },
    onSortingChange: manual ? onSortingChange : setLocalSort,
    manualSorting: manual,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: manual ? undefined : getSortedRowModel(),
  });
  const pages = page ? Math.max(1, Math.ceil(page.total / page.pageSize)) : 1;

  return (
    <div className={cn('overflow-hidden rounded-card border border-line bg-card', className)}>
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-sm">
          <thead>
            {table.getHeaderGroups().map((hg) => (
              <tr key={hg.id} className="border-b border-line bg-raised/40">
                {hg.headers.map((h) => {
                  const align = h.column.columnDef.meta?.align ?? 'left';
                  const sortable = h.column.getCanSort() && h.column.columnDef.enableSorting !== false;
                  const dir = h.column.getIsSorted();
                  return (
                    <th
                      key={h.id}
                      style={{ width: h.column.columnDef.meta?.width }}
                      className={cn('whitespace-nowrap px-4 py-3 text-label font-medium uppercase text-muted', align === 'right' ? 'text-right' : align === 'center' ? 'text-center' : 'text-left')}
                    >
                      {h.isPlaceholder ? null : sortable ? (
                        <button className={cn('inline-flex items-center gap-1 uppercase hover:text-ink', dir && 'text-ink')} onClick={h.column.getToggleSortingHandler()}>
                          {flexRender(h.column.columnDef.header, h.getContext())}
                          {dir === 'asc' ? <ArrowUp className="h-3 w-3" /> : dir === 'desc' ? <ArrowDown className="h-3 w-3" /> : null}
                        </button>
                      ) : (
                        flexRender(h.column.columnDef.header, h.getContext())
                      )}
                    </th>
                  );
                })}
              </tr>
            ))}
          </thead>
          <tbody>
            {loading
              ? Array.from({ length: 6 }).map((_, i) => (
                  <tr key={i} className="border-b border-line/60">
                    {table.getVisibleLeafColumns().map((c) => (
                      <td key={c.id} className="px-4 py-3">
                        <Skeleton className="h-4 w-full" />
                      </td>
                    ))}
                  </tr>
                ))
              : table.getRowModel().rows.map((row, i) => (
                  <tr
                    key={row.id}
                    onClick={onRowClick ? () => onRowClick(row.original) : undefined}
                    className={cn('border-b border-line/60 transition-colors last:border-0', i % 2 === 1 && 'bg-zebra', onRowClick && 'cursor-pointer hover:bg-accent-tint/60', rowClassName?.(row.original))}
                  >
                    {row.getVisibleCells().map((cell) => {
                      const align = cell.column.columnDef.meta?.align ?? 'left';
                      return (
                        <td key={cell.id} className={cn('px-4 py-2.5 text-ink', align === 'right' && 'text-right tabular-nums', align === 'center' && 'text-center')}>
                          {flexRender(cell.column.columnDef.cell, cell.getContext())}
                        </td>
                      );
                    })}
                  </tr>
                ))}
          </tbody>
          {footer && !loading && data.length > 0 && <tfoot className="border-t-2 border-line bg-zebra font-semibold">{footer}</tfoot>}
        </table>
      </div>
      {!loading && data.length === 0 && (empty ?? <EmptyState title="Nothing here yet" />)}
      {page && page.total > page.pageSize && (
        <div className="flex items-center justify-between border-t border-line px-4 py-2.5 text-[13px] text-muted">
          <span>
            {(page.page - 1) * page.pageSize + 1}–{Math.min(page.page * page.pageSize, page.total)} of {page.total}
          </span>
          <div className="flex items-center gap-1">
            <button className="rounded-md p-1.5 hover:bg-ink/5 disabled:opacity-30" disabled={page.page <= 1} onClick={() => page.onPage(page.page - 1)} aria-label="Previous page">
              <ChevronLeft className="h-4 w-4" />
            </button>
            <span className="px-2">
              Page {page.page} / {pages}
            </span>
            <button className="rounded-md p-1.5 hover:bg-ink/5 disabled:opacity-30" disabled={page.page >= pages} onClick={() => page.onPage(page.page + 1)} aria-label="Next page">
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
