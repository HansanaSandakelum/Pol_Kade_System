import { FileDown, Printer, Settings2 } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { Button, Modal } from '@renderer/components/ui';
import { useConfigStore } from '@renderer/stores/configStore';
import { useReceiptPreview } from '@renderer/stores/receiptPreviewStore';
import { useCan } from '@renderer/stores/authStore';
import { printDocument, printOnReceiptPrinter, saveAsPdf } from './print';

/** Shows a receipt exactly as it prints (same HTML, same paper width), with print / PDF buttons. Mounted once in the app shell. */
export function ReceiptPreviewDialog() {
  const { queue, next, closeAll } = useReceiptPreview();
  const cfg = useConfigStore((s) => s.config);
  const navigate = useNavigate();
  const canSetup = useCan('settings.manage');
  const r = queue[0];
  if (!r) return null;
  // Thermal paper width on screen: 80 mm ≈ 302 px, 58 mm ≈ 219 px (at 96 dpi), plus the iframe margin.
  const width = Math.round((cfg.receiptWidthMm / 25.4) * 96) + 24;
  const more = queue.length - 1;

  return (
    <Modal
      open
      onClose={closeAll}
      title={r.title}
      description={cfg.receiptPrinter ? `Receipt printer: ${cfg.receiptPrinter}` : 'No receipt printer chosen — receipts are shown here instead of printed.'}
      size="md"
      footer={
        <>
          {!cfg.receiptPrinter && canSetup && (
            <Button
              variant="ghost"
              size="sm"
              icon={<Settings2 className="h-4 w-4" />}
              onClick={() => {
                closeAll();
                navigate('/setup?section=hardware');
              }}
            >
              Choose printer
            </Button>
          )}
          <div className="flex-1" />
          <Button variant="secondary" icon={<FileDown className="h-4 w-4" />} onClick={() => void saveAsPdf(r.html, r.fileName)}>
            Save as PDF
          </Button>
          {cfg.receiptPrinter ? (
            <Button variant="secondary" icon={<Printer className="h-4 w-4" />} onClick={() => void printOnReceiptPrinter(r.html)}>
              Print
            </Button>
          ) : (
            <Button variant="secondary" icon={<Printer className="h-4 w-4" />} onClick={() => void printDocument(r.html)}>
              Print…
            </Button>
          )}
          <Button onClick={more ? next : closeAll}>{more ? `Next (${more} more)` : 'Close'}</Button>
        </>
      }
    >
      <div className="flex justify-center rounded-xl bg-raised p-4">
        <iframe
          title={r.title}
          srcDoc={r.html}
          sandbox=""
          className="h-[60vh] rounded-md bg-white shadow-card"
          style={{ width }}
        />
      </div>
    </Modal>
  );
}
