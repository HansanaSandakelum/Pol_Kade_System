import { useState } from 'react';
import { CheckCircle2, FileSpreadsheet, Upload } from 'lucide-react';
import { Button, Modal } from '@renderer/components/ui';
import { errorMessage } from '@renderer/api/client';
import { toast } from '@renderer/stores/toastStore';
import { saveFile } from '../receipts/print';

interface ImportResult {
  dryRun: boolean;
  total: number;
  valid: number;
  create?: number;
  update?: number;
  errors: { row: number; message: string }[];
  applied: boolean;
}

/** CSV/XLSX import with a validation preview (dry run) and error rows before applying. */
export function ImportDialog({ title, columns, onClose, run, onDone }: {
  title: string;
  columns: string;
  onClose: () => void;
  run: (file: Blob, name: string, dryRun: boolean) => Promise<ImportResult>;
  onDone: () => void;
}) {
  const [file, setFile] = useState<{ blob: Blob; name: string } | null>(null);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [busy, setBusy] = useState(false);

  const pick = async () => {
    if (window.pos) {
      const f = await window.pos.files.openFile([{ name: 'CSV / Excel', extensions: ['csv', 'xlsx'] }]);
      if (f) choose(new Blob([new Uint8Array(f.data)]), f.name);
    } else {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = '.csv,.xlsx';
      input.onchange = () => input.files?.[0] && choose(input.files[0], input.files[0].name);
      input.click();
    }
  };
  const choose = async (blob: Blob, name: string) => {
    setFile({ blob, name });
    setBusy(true);
    try {
      setResult(await run(blob, name, true));
    } catch (e) {
      toast.error('File could not be read', errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const apply = async () => {
    if (!file) return;
    setBusy(true);
    try {
      const r = await run(file.blob, file.name, false);
      setResult(r);
      if (r.applied) {
        toast.success('Import finished', `${r.valid} rows imported`);
        onDone();
        onClose();
      }
    } catch (e) {
      toast.error('Import failed', errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      open
      onClose={onClose}
      title={title}
      size="lg"
      footer={
        <>
          <Button variant="secondary" icon={<Upload className="h-4 w-4" />} onClick={() => void pick()} loading={busy && !result}>
            {file ? 'Choose another file' : 'Choose file'}
          </Button>
          <Button disabled={!result || result.errors.length > 0 || result.valid === 0} loading={busy && !!result} onClick={() => void apply()}>
            Import {result?.valid ?? ''} rows
          </Button>
        </>
      }
    >
      <p className="text-sm text-muted">
        CSV or Excel with a header row. Columns: <span className="font-mono text-[12px] text-ink">{columns}</span>. Prices are in rupees (e.g. 250.00).
      </p>
      {file && (
        <p className="mt-4 flex items-center gap-2 text-sm">
          <FileSpreadsheet className="h-4 w-4 text-accent" /> {file.name}
        </p>
      )}
      {result && (
        <div className="mt-4 rounded-xl bg-card p-4 text-sm">
          <p className="flex items-center gap-2 font-medium">
            <CheckCircle2 className="h-4 w-4 text-success" /> {result.valid} of {result.total} rows are valid
            {result.create !== undefined && ` · ${result.create} new, ${result.update} updated`}
          </p>
          {result.errors.length > 0 && (
            <div className="mt-3 max-h-60 overflow-y-auto rounded-lg bg-danger-tint p-3 text-danger">
              <p className="mb-1 font-semibold">{result.errors.length} rows need fixing — nothing is imported until all are valid:</p>
              {result.errors.map((e) => (
                <p key={e.row}>
                  Row {e.row}: {e.message}
                </p>
              ))}
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}

export async function exportFile(fetcher: () => Promise<{ data: Uint8Array; fileName: string }>, fallbackName: string) {
  try {
    const r = await fetcher();
    const name = r.fileName && r.fileName !== 'download' ? r.fileName : fallbackName;
    await saveFile(r.data, name, [{ name: name.endsWith('.csv') ? 'CSV' : 'Excel', extensions: [name.split('.').pop() ?? 'xlsx'] }]);
  } catch (e) {
    toast.error('Export failed', errorMessage(e));
  }
}
