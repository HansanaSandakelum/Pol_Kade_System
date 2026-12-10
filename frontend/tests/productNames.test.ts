import { beforeEach, describe, expect, it } from 'vitest';
import { displayName, lineName } from '@renderer/lib/productNames';
import { useUiStore } from '@renderer/stores/uiStore';

const cola = { name: 'Coca-Cola 400ml', nameSi: 'කොකා කෝලා 400ml', nameTa: 'கோகா கோலா 400ml' };
const soap = { name: 'Sunlight Soap', nameSi: null, nameTa: '  ' }; // no Sinhala name, blank Tamil name

describe('product names on the till in the cashier’s language', () => {
  it('English: the English name only', () => {
    expect(displayName(cola, 'en')).toEqual({ main: 'Coca-Cola 400ml', sub: null });
  });

  it('Sinhala / Tamil: the local name big, the English name underneath', () => {
    expect(displayName(cola, 'si')).toEqual({ main: 'කොකා කෝලා 400ml', sub: 'Coca-Cola 400ml' });
    expect(displayName(cola, 'ta')).toEqual({ main: 'கோகா கோலா 400ml', sub: 'Coca-Cola 400ml' });
  });

  it('a product without a name in that language shows its English name', () => {
    expect(displayName(soap, 'si')).toEqual({ main: 'Sunlight Soap', sub: null });
    expect(displayName(soap, 'ta')).toEqual({ main: 'Sunlight Soap', sub: null }); // blank counts as none
  });

  it('bill lines take the local name from the product list; misc items keep their typed name', () => {
    const byId = new Map([['p-cola', cola]]);
    expect(lineName(byId, 'p-cola', 'Coca-Cola 400ml', 'si').main).toBe('කොකා කෝලා 400ml');
    expect(lineName(byId, null, 'Bag', 'si')).toEqual({ main: 'Bag', sub: null }); // misc item
    expect(lineName(byId, 'p-gone', 'Old item', 'si')).toEqual({ main: 'Old item', sub: null }); // not in the list
  });
});

describe('the choice is remembered per cashier on this PC', () => {
  beforeEach(() => useUiStore.setState({ productNames: {} }));

  it('each cashier keeps their own language', () => {
    const s = useUiStore.getState();
    s.setProductNames('kasun', 'si');
    s.setProductNames('priya', 'ta');
    expect(useUiStore.getState().productNames).toEqual({ kasun: 'si', priya: 'ta' });
    useUiStore.getState().setProductNames('kasun', 'en');
    expect(useUiStore.getState().productNames).toEqual({ kasun: 'en', priya: 'ta' });
  });
});
