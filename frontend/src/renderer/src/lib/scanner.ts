/**
 * Keyboard-wedge barcode scanner detection: a scanner "types" characters less than ~30 ms apart
 * and ends with Enter. Human typing is much slower, so bursts can be told apart from typing.
 */
export interface ScannerOptions {
  maxGapMs?: number;
  minLength?: number;
}

export class ScannerDetector {
  private buffer = '';
  private lastTs = 0;
  private fastCount = 0;
  private readonly maxGap: number;
  private readonly minLength: number;

  constructor(opts: ScannerOptions = {}) {
    this.maxGap = opts.maxGapMs ?? 30;
    this.minLength = opts.minLength ?? 4;
  }

  /**
   * Feed one key. Returns the scanned code when a burst ends with Enter, otherwise null.
   * `isBurst` tells the caller whether the current key is part of a fast burst (so it can be
   * swallowed instead of being typed into a focused input).
   */
  feed(key: string, ts: number): { code: string | null; isBurst: boolean } {
    const gap = ts - this.lastTs;
    this.lastTs = ts;
    if (key === 'Enter') {
      const code = this.buffer;
      const burst = this.fastCount >= this.minLength - 1 && code.length >= this.minLength && gap <= this.maxGap * 4;
      this.reset();
      return { code: burst ? code : null, isBurst: burst };
    }
    if (key.length !== 1) {
      this.reset();
      return { code: null, isBurst: false };
    }
    if (gap > this.maxGap) {
      this.buffer = key;
      this.fastCount = 0;
      return { code: null, isBurst: false };
    }
    this.buffer += key;
    this.fastCount++;
    return { code: null, isBurst: this.fastCount >= 2 };
  }

  reset() {
    this.buffer = '';
    this.fastCount = 0;
  }
}
