import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@renderer/api/client';
import { useProductIndex } from '@renderer/api/productIndex';
import { useCartStore } from '@renderer/stores/cartStore';
import { healStaleCart } from '@renderer/features/sell/staleCart';

const base = { sku: 'S1', unit: 'pcs', soldByWeight: false, mrp: null, linePrice: null, barcode: null, misc: false, creditAllowed: true, imageUrl: null };

/** A bill saved on the PC before the shop data was replaced (restore / demo / fresh start). */
describe('a saved bill after the shop data was replaced', () => {
  const refresh = vi.fn(async () => undefined);
  beforeEach(() => {
    useCartStore.getState().clear();
    refresh.mockClear();
    useProductIndex.setState({ refresh });
  });

  it('removes exactly the products the server no longer has, and reloads the product list', () => {
    const s = useCartStore.getState();
    s.addLine({ ...base, productId: 'old-cola', name: 'Coca-Cola 400ml', qty: 2, listPrice: 35000 });
    s.addLine({ ...base, productId: 'still-here', name: 'Sunlight soap', qty: 1, listPrice: 12000 });
    s.addLine({ ...base, productId: 'old-tea', name: 'Tea 100g', qty: 1, listPrice: 34000 });
    const err = new ApiError('VALIDATION_ERROR', 'Invalid sale lines', 422, {
      issues: [
        { path: 'lines.0.productId', message: 'Product not found or inactive' },
        { path: 'lines.2.productId', message: 'Product not found or inactive' },
      ],
    });

    expect(healStaleCart(err)).toBe(true);
    expect(useCartStore.getState().lines.map((l) => l.name)).toEqual(['Sunlight soap']);
    expect(refresh).toHaveBeenCalledWith(true);
  });

  it('drops a customer that no longer exists', () => {
    useCartStore.getState().setCustomer({ id: 'old-customer', name: 'Ajith', phone: '0771234567', isWalkIn: false });
    expect(healStaleCart(new ApiError('NOT_FOUND', 'Customer not found', 404))).toBe(true);
    expect(useCartStore.getState().customer).toBeNull();
  });

  it('leaves the bill alone for other errors', () => {
    useCartStore.getState().addLine({ ...base, productId: 'p1', name: 'Rice', qty: 1, listPrice: 30000 });
    expect(healStaleCart(new ApiError('VALIDATION_ERROR', 'Invalid sale lines', 422, { issues: [{ path: 'lines.0.qty', message: 'Too many' }] }))).toBe(false);
    expect(healStaleCart(new ApiError('CREDIT_LIMIT_EXCEEDED', 'Credit limit exceeded', 409))).toBe(false);
    expect(healStaleCart(new Error('network'))).toBe(false);
    expect(useCartStore.getState().lines).toHaveLength(1);
    expect(refresh).not.toHaveBeenCalled();
  });
});
