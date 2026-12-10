import { describe, expect, it } from 'vitest';
import { matchedLocalName, searchIndex, searchText } from '@renderer/api/productIndex';
import type { IndexProduct } from '@renderer/types/api';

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

const ZWJ = '‍';
const list = [
  product({ id: 'cola', name: 'Coca-Cola 400ml', nameSi: 'කොකා කෝලා 400ml', nameTa: 'கோகா கோலா 400ml', barcodes: [{ code: '4791234567890', packQty: 1 }] }),
  product({ id: 'rice', name: 'Samba Rice 5kg', nameSi: 'සම්බා සහල් 5kg', nameTa: 'சம்பா அரிசி 5kg' }),
  // ශ්‍රී (Sri) written WITH the zero-width joiner, as many Sinhala keyboards do
  product({ id: 'sri', name: 'Sri Lanka Tea 100g', nameSi: `ශ්${ZWJ}රී ලංකා තේ 100g` }),
  product({ id: 'soap', name: 'Sunlight Soap', sku: 'SOAP-01' }),
];
const ids = (q: string) => searchIndex(list, q).map((p) => p.id);

describe('till search in English, Sinhala and Tamil', () => {
  it('finds products by their Sinhala name', () => {
    expect(ids('කොකා')).toEqual(['cola']);
    expect(ids('සහල්')).toEqual(['rice']);
  });

  it('finds products by their Tamil name', () => {
    expect(ids('கோகா')).toEqual(['cola']);
    expect(ids('அரிசி')).toEqual(['rice']);
  });

  it('ශ්‍රී matches with or without the invisible joiner', () => {
    expect(ids(`ශ්${ZWJ}රී`)).toEqual(['sri']);
    expect(ids('ශ්රී')).toEqual(['sri']); // typed without ZWJ
    expect(searchText(`ශ්${ZWJ}රී`)).toBe(searchText('ශ්රී'));
  });

  it('several words in any order, as in English', () => {
    expect(ids('400ml කෝලා')).toEqual(['cola']);
  });

  it('English, SKU and barcode search work as before', () => {
    expect(ids('coca')).toEqual(['cola']);
    expect(ids('rice 5kg')).toEqual(['rice']);
    expect(ids('soap-01')).toEqual(['soap']);
    expect(ids('4791234567890')).toEqual(['cola']);
    expect(ids('')).toEqual([]);
  });

  it('shows the matching local name under the result — only when the English name did not match', () => {
    expect(matchedLocalName(list[0], 'කොකා')).toBe('කොකා කෝලා 400ml');
    expect(matchedLocalName(list[0], 'கோகா')).toBe('கோகா கோலா 400ml');
    expect(matchedLocalName(list[0], 'coca')).toBeNull();
    expect(matchedLocalName(list[3], 'කොකා')).toBeNull(); // no local name at all
  });
});
