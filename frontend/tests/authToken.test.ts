import { describe, expect, it } from 'vitest';
import { shouldAcceptToken, tokenIssuedAt } from '@renderer/api/client';

/** An unsigned token with the given "iat" (the client only reads the payload, it never checks the signature). */
const tok = (iat: number) => `h.${btoa(JSON.stringify({ sub: 'u', iat })).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_')}.sig`;

describe('renewed login tokens', () => {
  it('reads when a token was issued', () => {
    expect(tokenIssuedAt(tok(1798011034))).toBe(1798011034);
    expect(tokenIssuedAt('not-a-token')).toBe(0);
    expect(tokenIssuedAt(null)).toBe(0);
  });

  it('takes a newer token', () => {
    expect(shouldAcceptToken(tok(2000), tok(1000))).toBe(true);
    expect(shouldAcceptToken(tok(2000), null)).toBe(true);
  });

  it('ignores an older token, e.g. replayed from a cached "304 Not Modified" answer', () => {
    expect(shouldAcceptToken(tok(1000), tok(2000))).toBe(false);
    expect(shouldAcceptToken(tok(2000), tok(2000))).toBe(false);
  });

  it('ignores missing or unreadable values', () => {
    expect(shouldAcceptToken(undefined, tok(1000))).toBe(false);
    expect(shouldAcceptToken('', tok(1000))).toBe(false);
    expect(shouldAcceptToken('garbage', tok(1000))).toBe(false);
  });
});
