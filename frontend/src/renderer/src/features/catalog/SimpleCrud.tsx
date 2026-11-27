import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { Button, Checkbox, ConfirmDialog, DataTable, Field, Input, Modal, NumberInput, Select, type ColumnDef } from '@renderer/components/ui';
import { errorMessage } from '@renderer/api/client';
import { toast } from '@renderer/stores/toastStore';

type Row = Record<string, unknown> & { id: string };

export interface CrudField {
  key: string;
  label: string;
  type: 'text' | 'number' | 'bool' | 'percentBp' | 'select';
  required?: boolean;
  default?: unknown;
  options?: { value: string; label: string }[];
}

interface CrudApi {
  all(): Promise<unknown[]>;
  create(b: Record<string, unknown>): Promise<unknown>;
  update(id: string, b: Record<string, unknown>): Promise<unknown>;
  remove(id: string): Promise<unknown>;
}

/** Table + modal editor for small master-data lists (categories, brands, units, tax classes …). */
export function SimpleCrud({ queryKey, api, title, fields, columns }: {
  queryKey: string;
  api: CrudApi;
  title: string;
  fields: CrudField[];
  columns: { key: string; label: string; render?: (r: Row) => string }[];
}) {
  const qc = useQueryClient();
  const data = useQuery({ queryKey: [queryKey, 'all'], queryFn: () => api.all() as Promise<Row[]> });
  const [edit, setEdit] = useState<Row | 'new' | null>(null);
  const [del, setDel] = useState<Row | null>(null);
  const cols: ColumnDef<Row, unknown>[] = columns.map((c) => ({ id: c.key, header: c.label, accessorFn: (r) => (c.render ? c.render(r) : String(r[c.key] ?? '')) }));
  const refresh = () => void qc.invalidateQueries({ queryKey: [queryKey] });
  return (
    <>
      <div className="mb-4 flex justify-end">
        <Button icon={<Plus className="h-4 w-4" />} onClick={() => setEdit('new')}>
          New {title.toLowerCase()}
        </Button>
      </div>
      <DataTable data={data.data ?? []} columns={cols} loading={data.isLoading} onRowClick={setEdit} />
      {edit && <Editor title={title} fields={fields} row={edit === 'new' ? null : edit} api={api} onClose={() => setEdit(null)} onDone={refresh} onDelete={(r) => (setEdit(null), setDel(r))} />}
      <ConfirmDialog
        open={!!del}
        onClose={() => setDel(null)}
        title={`Delete ${title.toLowerCase()}?`}
        danger
        confirmLabel="Delete"
        onConfirm={async () => {
          try {
            await api.remove(del!.id);
            toast.success('Deleted');
            refresh();
          } catch (e) {
            toast.error('Not deleted', errorMessage(e));
          }
          setDel(null);
        }}
      />
    </>
  );
}

function Editor({ title, fields, row, api, onClose, onDone, onDelete }: { title: string; fields: CrudField[]; row: Row | null; api: CrudApi; onClose: () => void; onDone: () => void; onDelete: (r: Row) => void }) {
  const [v, setV] = useState<Record<string, unknown>>(() =>
    Object.fromEntries(fields.map((f) => [f.key, row ? (f.type === 'percentBp' ? Number(row[f.key] ?? 0) / 100 : row[f.key]) : (f.default ?? (f.type === 'bool' ? false : f.type === 'select' ? f.options?.[0]?.value : ''))])),
  );
  const save = useMutation({
    mutationFn: () => {
      const body = Object.fromEntries(
        fields.map((f) => {
          const x = v[f.key];
          if (f.type === 'percentBp') return [f.key, Math.round(Number(x ?? 0) * 100)];
          if (f.type === 'number') return [f.key, x === '' || x === null ? 0 : Number(x)];
          if (f.type === 'text') return [f.key, x === '' ? (f.required ? '' : null) : x];
          return [f.key, x];
        }),
      );
      return row ? api.update(row.id, body) : api.create(body);
    },
    onSuccess: () => {
      toast.success(`${title} saved`);
      onDone();
      onClose();
    },
    onError: (e) => toast.error('Not saved', errorMessage(e)),
  });
  return (
    <Modal
      open
      onClose={onClose}
      title={row ? `Edit ${title.toLowerCase()}` : `New ${title.toLowerCase()}`}
      size="sm"
      footer={
        <>
          {row && (
            <Button variant="ghost" className="text-danger" onClick={() => onDelete(row)}>
              Delete
            </Button>
          )}
          <div className="flex-1" />
          <Button loading={save.isPending} disabled={fields.some((f) => f.required && !String(v[f.key] ?? '').trim())} onClick={() => save.mutate()}>
            Save
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {fields.map((f) =>
          f.type === 'bool' ? (
            <Checkbox key={f.key} checked={!!v[f.key]} onChange={(x) => setV({ ...v, [f.key]: x })} label={f.label} />
          ) : (
            <Field key={f.key} label={f.label} required={f.required}>
              {f.type === 'select' ? (
                <Select value={String(v[f.key] ?? '')} onChange={(e) => setV({ ...v, [f.key]: e.target.value })}>
                  {f.options?.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </Select>
              ) : f.type === 'text' ? (
                <Input value={String(v[f.key] ?? '')} onChange={(e) => setV({ ...v, [f.key]: e.target.value })} />
              ) : (
                <NumberInput value={v[f.key] === '' || v[f.key] === undefined ? null : Number(v[f.key])} decimals={f.type === 'percentBp' ? 2 : 0} onChange={(x) => setV({ ...v, [f.key]: x })} />
              )}
            </Field>
          ),
        )}
      </div>
    </Modal>
  );
}
