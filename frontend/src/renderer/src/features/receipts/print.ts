import { useConfigStore } from '@renderer/stores/configStore';
import { toast } from '@renderer/stores/toastStore';
import { useReceiptPreview } from '@renderer/stores/receiptPreviewStore';

const titleOf = (html: string) => (/<title>([^<]*)<\/title>/i.exec(html)?.[1] ?? 'Receipt').trim() || 'Receipt';

/** Show a receipt on screen, exactly as it prints (with Print / Save as PDF). */
export function previewReceipt(html: string, title = titleOf(html)) {
  useReceiptPreview.getState().show({ html, title, fileName: title.replace(/[^\w.-]+/g, '_') });
}

/**
 * Print a receipt (sale, credit slip, payment, X/Z report): silently on the receipt printer chosen in
 * Setup → Hardware. With no receipt printer chosen, it is shown on screen instead — printing "silently" to
 * whatever Windows' default printer is (often none, or "Print to PDF") would show nothing at all.
 */
export async function printReceiptHtml(html: string, copies = 1) {
  const cfg = useConfigStore.getState().config;
  if (window.pos && !cfg.receiptPrinter) return previewReceipt(html);
  return printOnReceiptPrinter(html, copies);
}

/** Print on the receipt printer, no dialog (browser fallback: print dialog). */
export async function printOnReceiptPrinter(html: string, copies = 1) {
  const cfg = useConfigStore.getState().config;
  try {
    if (window.pos) {
      await window.pos.printer.printReceipt(html, { printerName: cfg.receiptPrinter, widthMm: cfg.receiptWidthMm, copies });
    } else {
      browserPrint(html);
    }
  } catch (e) {
    toast.error('Receipt was not printed', e instanceof Error ? e.message : String(e));
  }
}

export async function openDrawer() {
  const cfg = useConfigStore.getState().config;
  if (!window.pos || !cfg.receiptPrinter) return;
  try {
    await window.pos.printer.openCashDrawer(cfg.receiptPrinter);
  } catch (e) {
    toast.warning('Cash drawer did not open', e instanceof Error ? e.message : String(e));
  }
}

/** A4 document: Electron print dialog, or the browser's. */
export async function printDocument(html: string) {
  if (window.pos) await window.pos.printer.printHtml(html, {});
  else browserPrint(html);
}

export async function saveAsPdf(html: string, fileName: string) {
  if (!window.pos) return browserPrint(html);
  const path = await window.pos.printer.printToPDF(html, fileName);
  if (path) toast.success('PDF saved', path);
}

function browserPrint(html: string) {
  const f = document.createElement('iframe');
  f.style.position = 'fixed';
  f.style.width = '0';
  f.style.height = '0';
  f.style.border = '0';
  document.body.appendChild(f);
  f.contentDocument!.open();
  f.contentDocument!.write(html);
  f.contentDocument!.close();
  setTimeout(() => {
    f.contentWindow?.print();
    setTimeout(() => f.remove(), 1000);
  }, 100);
}

/** Save bytes to a file (Electron dialog, or browser download). */
export async function saveFile(data: Uint8Array, fileName: string, filters: { name: string; extensions: string[] }[]) {
  if (window.pos) {
    const p = await window.pos.files.saveAs(data, fileName, filters);
    if (p) toast.success('Saved', p);
    return;
  }
  const url = URL.createObjectURL(new Blob([new Uint8Array(data)]));
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
