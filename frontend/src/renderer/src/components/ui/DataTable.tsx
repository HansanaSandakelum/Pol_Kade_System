import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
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
  /**
   * Height of the scrolling body (the header row stays visible). Default "fit": down to the bottom of the window, so the
   * pagination bar is always on screen. A CSS length sets it; "none" = no limit (the page scrolls instead).
   */
  maxHeight?: 'fit' | 'none' | (string & {});
}

const PAGER_HEIGHT = 37;
/** Space kept under a fitted table: the page's bottom padding plus a little air. */
const FIT_GAP = 16;
/** A fitted table never gets shorter than this, even low on a long page (it then scrolls inside). */
const MIN_FIT = 280;

/**
 * Max height that lets an element reach the bottom of its scroll area: the app's <main>, or the window inside dialogs.
 * Re-measured when the window or the content above changes size.
 */
function useFitHeight(enabled: boolean, reserve: number) {
  const ref = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState<number>();
  useLayoutEffect(() => {
    const el = ref.current;
    if (!enabled || !el) return;
    const scroller = el.closest('main');
    const measure = () => {
      const top = el.getBoundingClientRect().top;
      const available = scroller ? scroller.clientHeight - (top - scroller.getBoundingClientRect().top + scroller.scrollTop) : window.innerHeight - top;
      setHeight(Math.max(MIN_FIT, Math.floor(available - reserve)));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(scroller ?? document.body);
    if (scroller?.firstElementChild) ro.observe(scroller.firstElementChild);
    window.addEventListener('resize', measure);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [enabled, reserve]);
  return [ref, height] as const;
}

export function DataTable<T>({ data, columns, loading, sorting, onSortingChange, columnVisibility, onRowClick, empty, footer, page, className, rowClassName, maxHeight = 'fit' }: DataTableProps<T>) {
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
  const hasPager = !!page && page.total > page.pageSize;
  const [fitRef, fitHeight] = useFitHeight(maxHeight === 'fit', hasPager ? PAGER_HEIGHT + FIT_GAP : FIT_GAP);
  const bodyMax = maxHeight === 'fit' ? fitHeight : maxHeight === 'none' ? undefined : maxHeight;

  return (
    <div className={cn('overflow-hidden rounded-panel bg-card px-1', className)}>
      <div ref={fitRef} className="overflow-auto" style={{ maxHeight: bodyMax }}>
        <table className="w-full border-collapse text-[13px]">
          <thead className="sticky top-0 z-10 bg-card shadow-[0_1px_0_rgb(var(--c-line)/0.7)]">
            {table.getHeaderGroups().map((hg) => (
              <tr key={hg.id} className="border-b border-line/70">
                {hg.headers.map((h) => {
                  const align = h.column.columnDef.meta?.align ?? 'left';
                  const sortable = h.column.getCanSort() && h.column.columnDef.enableSorting !== false;
                  const dir = h.column.getIsSorted();
                  return (
                    <th
                      key={h.id}
                      style={{ width: h.column.columnDef.meta?.width }}
                      className={cn('whitespace-nowrap px-3 py-2 text-label font-normal text-muted', align === 'right' ? 'text-right' : align === 'center' ? 'text-center' : 'text-left')}
                    >
                      {h.isPlaceholder ? null : sortable ? (
                        <button className={cn('inline-flex items-center gap-1 hover:text-ink', dir && 'text-ink')} onClick={h.column.getToggleSortingHandler()}>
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
                      <td key={c.id} className="px-3 py-1.5">
                        <Skeleton className="h-4 w-full" />
                      </td>
                    ))}
                  </tr>
                ))
              : table.getRowModel().rows.map((row, i) => (
                  <tr
                    key={row.id}
                    onClick={onRowClick ? () => onRowClick(row.original) : undefined}
                    className={cn('border-b border-line/60 transition-colors last:border-0', i % 2 === 1 && 'bg-zebra', onRowClick && 'cursor-pointer hover:bg-accent-tint', rowClassName?.(row.original))}
                  >
                    {row.getVisibleCells().map((cell) => {
                      const align = cell.column.columnDef.meta?.align ?? 'left';
                      return (
                        <td key={cell.id} className={cn('px-3 py-1.5 text-ink', align === 'right' && 'text-right tabular-nums', align === 'center' && 'text-center')}>
                          {flexRender(cell.column.columnDef.cell, cell.getContext())}
                        </td>
                      );
                    })}
                  </tr>
                ))}
          </tbody>
          {footer && !loading && data.length > 0 && <tfoot className="border-t-2 border-line font-semibold">{footer}</tfoot>}
        </table>
      </div>
      {!loading && data.length === 0 && (empty ?? <EmptyState title="Nothing here yet" />)}
      {hasPager && (
        <div className="flex items-center justify-between border-t border-line px-3 text-[13px] text-muted" style={{ height: PAGER_HEIGHT }}>
          <span>
            {(page.page - 1) * page.pageSize + 1}–{Math.min(page.page * page.pageSize, page.total)} of {page.total}
          </span>
          <div className="flex items-center gap-1">
            <button className="rounded-full p-1.5 hover:bg-ink/5 disabled:opacity-30" disabled={page.page <= 1} onClick={() => page.onPage(page.page - 1)} aria-label="Previous page">
              <ChevronLeft className="h-4 w-4" />
            </button>
            <span className="px-2">
              Page {page.page} / {pages}
            </span>
            <button className="rounded-full p-1.5 hover:bg-ink/5 disabled:opacity-30" disabled={page.page >= pages} onClick={() => page.onPage(page.page + 1)} aria-label="Next page">
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
