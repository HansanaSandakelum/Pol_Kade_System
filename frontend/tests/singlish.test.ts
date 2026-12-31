import { describe, expect, it } from 'vitest';
import { matchedLocalName, searchIndex } from '@renderer/api/productIndex';
import { hasSinhala, phoneticKey, romanizeSinhala, sinhalaKey } from '@renderer/lib/singlish';
import type { IndexProduct } from '@renderer/types/api';

const ZWJ = '\u200D';

describe('romanizeSinhala', () => {
  it.each([
    ['කාඩ්', 'kad'],
    ['පරිප්පු', 'parippu'],
    ['සීනි', 'sini'],
    ['ලූනු', 'lunu'],
    ['කරවල', 'karavala'],
    ['ඇඹුල්', 'ambul'],
    [`ශ්${ZWJ}රීපාලි`, 'sripali'],
    [`අයිස්ක්${ZWJ}රීම්`, 'ayiskrim'],
    ['ලංකා', 'lanka'],
    ['DIANA චොක්ලට් 360G', 'diana coklat 360g'],
  ])('%s → %s', (si, latin) => {
    expect(romanizeSinhala(si)).toBe(latin);
  });

  it('detects Sinhala letters', () => {
    expect(hasSinhala('සීනි 1kg')).toBe(true);
    expect(hasSinhala('Sugar 1kg')).toBe(false);
  });
});

describe('phoneticKey folds common Singlish spellings', () => {
  it.each([
    ['seeni', 'sini'],
    ['loonu', 'lunu'],
    ['karawala', 'karavala'],
    ['parippu', 'paripu'],
    ['thee', 'the'],
    ['shreepali', 'sripali'],
    ['kaadi', 'kadi'],
  ])('%s ≈ %s', (a, b) => {
    expect(phoneticKey(a)).toBe(phoneticKey(b));
  });

  it('typed text meets the romanised product name', () => {
    expect(phoneticKey('seeni')).toBe(sinhalaKey('සීනි'));
    expect(phoneticKey('thee')).toBe(sinhalaKey('තේ'));
    expect(phoneticKey('inguru')).toBe(sinhalaKey('ඉගුරු'));
  });
});

const product = (o: Partial<IndexProduct> & Pick<IndexProduct, 'id' | 'name'>): IndexProduct => ({
  nameSi: null,
  nameTa: null,
  sku: o.id.toUpperCase(),
  pluCode: null,
  price: 10000,
  wholesalePrice: null,
  mrp: null,
  unit: 'pcs',
  soldByWeight: false,
  categoryId: null,
  isFavourite: false,
  trackStock: true,
  creditAllowed: true,
  taxRateBp: 0,
  imageUrl: null,
  stockOnHand: 10,
  active: true,
  barcodes: [],
  updatedAt: '2026-12-07T00:00:00Z',
  ...o,
});

// Names as the shop's own list has them: many products are Sinhala-only
const list = [
  product({ id: 'sugar', name: 'සීනි 1kg' }),
  product({ id: 'dhal', name: 'පරිප්පු 500g' }),
  product({ id: 'onion', name: 'රතු ලූනු' }),
  product({ id: 'karawala', name: 'කරවල' }),
  product({ id: 'teadust', name: 'තේ කුඩු 100g' }),
  product({ id: 'card', name: '100 කාඩ්' }),
  product({ id: 'sripali', name: `ශ්${ZWJ}රීපාලි සබන්` }),
  product({ id: 'cola', name: 'Coca-Cola 400ml', nameSi: 'කොකා කෝලා 400ml' }),
  product({ id: 'jones', name: 'Jones Tea 100g' }),
];
const top = (q: string) => searchIndex(list, q)[0]?.id;

describe('Singlish search finds Sinhala product names', () => {
  it.each([
    ['seeni', 'sugar'],
    ['sini', 'sugar'],
    ['parippu', 'dhal'],
    ['paripu', 'dhal'],
    ['loonu', 'onion'],
    ['lunu', 'onion'],
    ['rathu lunu', 'onion'],
    ['lunu rathu', 'onion'],
    ['karawala', 'karawala'],
    ['karavala', 'karawala'],
    ['thee', 'teadust'],
    ['the', 'teadust'],
    ['kadi', 'card'],
    ['kaadi', 'card'],
    ['shreepali', 'sripali'],
  ])('%s → %s', (q, id) => {
    expect(top(q)).toBe(id);
  });

  it('English name matches still rank first', () => {
    expect(top('coca')).toBe('cola');
    expect(top('tea')).toBe('jones');
  });

  it('does not match unrelated products', () => {
    expect(searchIndex(list, 'seeni').map((p) => p.id)).toEqual(['sugar']);
    expect(searchIndex(list, 'xyzq')).toEqual([]);
  });

  it('shows the Sinhala name when the Singlish matched it', () => {
    expect(matchedLocalName(list[7], 'kokaa')).toBe('කොකා කෝලා 400ml');
    expect(matchedLocalName(list[7], 'coca')).toBeNull();
  });
});
