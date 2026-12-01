import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readRuntime, runtimeFile } from '../../src/main/services/server';

/** The app finds the installed shop server through %ProgramData%\GrocerEase\runtime.json (written by setup.mjs). */
describe('runtime.json from the installer', () => {
  let tmp: string;
  let saved: string | undefined;
  beforeEach(() => {
    saved = process.env.ProgramData;
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'grocerease-runtime-'));
    process.env.ProgramData = tmp;
  });
  afterEach(() => {
    process.env.ProgramData = saved;
    fs.rmSync(tmp, { recursive: true, force: true });
  });
  const write = (v: unknown) => {
    fs.mkdirSync(path.dirname(runtimeFile()), { recursive: true });
    fs.writeFileSync(runtimeFile(), typeof v === 'string' ? v : JSON.stringify(v));
  };

  it('no installed server → null (development PC)', () => {
    expect(readRuntime()).toBeNull();
  });

  it('reads the address and port the installer chose', () => {
    write({ apiUrl: 'http://127.0.0.1:5150', version: '1.0.0', services: true, dataDir: 'C:\\ProgramData\\GrocerEase', apiPort: 5150 });
    expect(runtimeFile()).toBe(path.join(tmp, 'GrocerEase', 'runtime.json'));
    expect(readRuntime()).toEqual({ apiUrl: 'http://127.0.0.1:5150', version: '1.0.0', services: true, dataDir: 'C:\\ProgramData\\GrocerEase' });
  });

  it('ignores a broken file or an address that is not this PC', () => {
    write('{ not json');
    expect(readRuntime()).toBeNull();
    write({ apiUrl: 'http://evil.example.com:5050', services: true });
    expect(readRuntime()).toBeNull();
    write({ apiUrl: 'http://127.0.0.1:5050/../x' });
    expect(readRuntime()).toBeNull();
  });
});
