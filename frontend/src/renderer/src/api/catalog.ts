import { del, get, getList, patch, post } from './client';
import type { Brand, Category, CustomerGroup, ExpenseCategory, ListQuery, Outlet, Promotion, Register, TaxClass, Unit } from '@renderer/types/api';

/** Simple CRUD resources (all support ?all=true to fetch everything). */
function crud<T, I = Partial<T>>(base: string) {
  return {
    all: async () => (await getList<T>(base, { all: 'true' })).items,
    list: (q: ListQuery) => getList<T>(base, q),
    get: (id: string) => get<T>(`${base}/${id}`),
    create: (b: I) => post<T>(base, b),
    update: (id: string, b: Partial<I>) => patch<T>(`${base}/${id}`, b),
    remove: (id: string) => del(`${base}/${id}`),
  };
}

export const categoriesApi = crud<Category>('/categories');
export const brandsApi = crud<Brand>('/brands');
export const unitsApi = crud<Unit>('/units');
export const taxClassesApi = crud<TaxClass>('/tax-classes');
export const customerGroupsApi = crud<CustomerGroup>('/customer-groups');
export const expenseCategoriesApi = crud<ExpenseCategory>('/expense-categories');
export const outletsApi = crud<Outlet>('/outlets');
export const registersApi = crud<Register>('/registers');

export const promotionsApi = {
  list: () => get<Promotion[]>('/promotions'),
  create: (b: Partial<Promotion>) => post<Promotion>('/promotions', b),
  update: (id: string, b: Partial<Promotion>) => patch<Promotion>(`/promotions/${id}`, b),
  remove: (id: string) => del(`/promotions/${id}`),
};
