import { describe, expect, it } from 'vitest';
import { normalizeCloudUrl } from './client';

describe('cloud address', () => {
  it('accepts https and strips trailing slashes', () => {
    expect(normalizeCloudUrl(' https://sync.example.lk/ ')).toBe('https://sync.example.lk');
    expect(normalizeCloudUrl('https://example.lk/grocerease//')).toBe('https://example.lk/grocerease');
  });

  it('allows http only for this PC, and turns localhost into 127.0.0.1 (IPv4)', () => {
    expect(normalizeCloudUrl('http://localhost:5070')).toBe('http://127.0.0.1:5070');
    expect(normalizeCloudUrl('http://127.0.0.1:5070/')).toBe('http://127.0.0.1:5070');
    expect(() => normalizeCloudUrl('http://sync.example.lk')).toThrow(/https/);
  });

  it('refuses ports that web connections may not use (5060 = SIP)', () => {
    expect(() => normalizeCloudUrl('http://localhost:5060')).toThrow(/Port 5060 is blocked/);
    expect(() => normalizeCloudUrl('https://sync.example.lk:6667')).toThrow(/blocked/);
  });

  it('refuses something that is not an address', () => {
    expect(() => normalizeCloudUrl('my cloud')).toThrow(/Enter the cloud address/);
  });
});
