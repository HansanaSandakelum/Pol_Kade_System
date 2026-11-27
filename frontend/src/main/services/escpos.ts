/**
 * Raw ESC/POS output on Windows without native modules: the bytes are written to a temp file and
 * sent to the printer queue as a RAW document through winspool.drv (via a small PowerShell helper).
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** ESC p m t1 t2 — kick drawer pin 2: ESC p 0 25 250 */
export const DRAWER_KICK = Uint8Array.from([0x1b, 0x70, 0x00, 25, 250]);

const PS_SCRIPT = `
param([string]$Printer, [string]$File)
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class RawPrinter {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public class DOCINFO { public string pDocName; public string pOutputFile; public string pDataType; }
  [DllImport("winspool.drv", CharSet = CharSet.Unicode, SetLastError = true)] public static extern bool OpenPrinter(string n, out IntPtr h, IntPtr d);
  [DllImport("winspool.drv", SetLastError = true)] public static extern bool ClosePrinter(IntPtr h);
  [DllImport("winspool.drv", CharSet = CharSet.Unicode, SetLastError = true)] public static extern int StartDocPrinter(IntPtr h, int level, DOCINFO di);
  [DllImport("winspool.drv", SetLastError = true)] public static extern bool EndDocPrinter(IntPtr h);
  [DllImport("winspool.drv", SetLastError = true)] public static extern bool StartPagePrinter(IntPtr h);
  [DllImport("winspool.drv", SetLastError = true)] public static extern bool EndPagePrinter(IntPtr h);
  [DllImport("winspool.drv", SetLastError = true)] public static extern bool WritePrinter(IntPtr h, byte[] b, int c, out int w);
  public static void Send(string printer, byte[] data) {
    IntPtr h;
    if (!OpenPrinter(printer, out h, IntPtr.Zero)) throw new Exception("Cannot open printer " + printer);
    try {
      var di = new DOCINFO { pDocName = "GrocerEase RAW", pDataType = "RAW" };
      if (StartDocPrinter(h, 1, di) == 0) throw new Exception("StartDocPrinter failed");
      StartPagePrinter(h); int w; WritePrinter(h, data, data.Length, out w); EndPagePrinter(h); EndDocPrinter(h);
    } finally { ClosePrinter(h); }
  }
}
"@
[RawPrinter]::Send($Printer, [System.IO.File]::ReadAllBytes($File))
`;

export async function sendRaw(printerName: string, data: Uint8Array): Promise<void> {
  if (process.platform !== 'win32') throw new Error('Raw printing is only supported on Windows');
  if (!printerName) throw new Error('No receipt printer selected (Setup → Hardware)');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gpos-'));
  const script = path.join(dir, 'raw.ps1');
  const bin = path.join(dir, 'data.bin');
  fs.writeFileSync(script, PS_SCRIPT);
  fs.writeFileSync(bin, Buffer.from(data));
  try {
    await new Promise<void>((resolve, reject) => {
      execFile(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, '-Printer', printerName, '-File', bin],
        { windowsHide: true, timeout: 15000 },
        (err, _stdout, stderr) => (err ? reject(new Error(stderr?.toString().trim() || err.message)) : resolve()),
      );
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
