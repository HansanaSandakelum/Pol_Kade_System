import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import sharp from 'sharp';
import { beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '../src/db/prisma';
import { api, auth, createProduct, login, openSession, receive, resetDb, sell, stockOf, supplier } from './helpers';

describe('catalog and purchasing', () => {
  let admin: string;
  let cashier: string;

  beforeEach(async () => {
    await resetDb();
    admin = await login('admin');
    cashier = await login('cashier');
  });

  it('product CRUD, lookup-index delta, labels, soft delete frees the barcode', async () => {
    const cat = (await api().post('/api/v1/categories').set(auth(admin)).send({ name: 'Tea' })).body.data;
    const p = await createProduct(admin, { name: 'Black Tea 100g', categoryId: cat.id, barcodes: [{ code: '4791111111116' }, { code: '4791111111123', packQty: 12 }] });
    expect(p.sku).toMatch(/^P\d{6}$/);
    expect((await api().post('/api/v1/products').set(auth(cashier)).send({ name: 'x', sellingPrice: 1 })).status).toBe(403);

    const pack = await api().get('/api/v1/products/lookup?barcode=4791111111123').set(auth(cashier));
    expect(pack.body.data.qty).toBe(12);
    const bySku = await api().get(`/api/v1/products/lookup?barcode=${p.sku}`).set(auth(cashier));
    expect(bySku.body.data.source).toBe('sku');

    const full = await api().get('/api/v1/products/lookup-index').set(auth(cashier));
    expect(full.body.data.items).toHaveLength(1);
    const since = full.body.data.serverTime;
    expect((await api().get(`/api/v1/products/lookup-index?since=${encodeURIComponent(since)}`).set(auth(cashier))).body.data.items).toHaveLength(0);
    await new Promise((r) => setTimeout(r, 20));
    const upd = await api().patch(`/api/v1/products/${p.id}`).set(auth(admin)).send({ sellingPrice: 12000, isFavourite: true });
    expect(upd.body.data.sellingPrice).toBe(12000);
    expect(await prisma.auditLog.count({ where: { action: 'product.price_change' } })).toBe(1);
    const delta = await api().get(`/api/v1/products/lookup-index?since=${encodeURIComponent(since)}`).set(auth(cashier));
    expect(delta.body.data.items[0].price).toBe(12000);

    const list = await api().get('/api/v1/products?search=Black&favourite=true').set(auth(cashier));
    expect(list.body.meta.total).toBe(1);
    const labels = await api().get(`/api/v1/products/labels?ids=${p.id}`).set(auth(cashier));
    expect(labels.body.data[0]).toMatchObject({ barcode: '4791111111116', price: 12000 });
    const one = await api().get(`/api/v1/products/${p.id}`).set(auth(cashier));
    expect(one.body.data.barcodes).toHaveLength(2);

    expect((await api().delete(`/api/v1/products/${p.id}`).set(auth(admin))).status).toBe(200);
    const deletedIdx = await api().get(`/api/v1/products/lookup-index?since=${encodeURIComponent(since)}`).set(auth(cashier));
    expect(deletedIdx.body.data.items[0].active).toBe(false);
    const again = await createProduct(admin, { name: 'Black Tea 100g (new)', barcodes: [{ code: '4791111111116' }] });
    expect(again.barcodes[0].code).toBe('4791111111116');
  });

  it('bulk price update: preview then apply', async () => {
    const cat = (await api().post('/api/v1/categories').set(auth(admin)).send({ name: 'Soap' })).body.data;
    await createProduct(admin, { categoryId: cat.id, sellingPrice: 10000, costPrice: 8000 });
    await createProduct(admin, { categoryId: cat.id, sellingPrice: 20000, costPrice: 15000 });
    const preview = await api().post('/api/v1/products/bulk-price-update').set(auth(admin)).send({ categoryId: cat.id, mode: 'percent', value: 10, roundToCents: 500 });
    expect(preview.body.data.preview).toBe(true);
    expect(preview.body.data.changes.map((c: any) => c.newPrice).sort()).toEqual([11000, 22000]);
    expect(await prisma.product.count({ where: { sellingPrice: 11000n } })).toBe(0);
    const applied = await api().post('/api/v1/products/bulk-price-update').set(auth(admin)).send({ categoryId: cat.id, mode: 'margin_on_cost', value: 25, preview: false });
    // cost 8000 + 25 % = 10000 (already the price → not a change); cost 15000 + 25 % = 18750
    expect(applied.body.data.count).toBe(1);
    expect(await prisma.product.count({ where: { sellingPrice: { in: [10000n, 18750n] } } })).toBe(2);
    expect((await api().post('/api/v1/products/bulk-price-update').set(auth(admin)).send({ mode: 'set', value: 1 })).status).toBe(422);
  });

  it('CSV import (dry run, errors, apply) and CSV/XLSX export', async () => {
    const csv = [
      'sku,name,category,brand,unit,barcodes,selling_price,cost_price,reorder_level,sold_by_weight',
      'RICE1,Samba Rice,Rice,Ceylon Gold,kg,,260.00,210,10,yes',
      'TEA1,"Black Tea, 200g",Tea,Golden Leaf,pcs,4792222222225|4792222222232*12,640,500,5,no',
    ].join('\n');
    const dry = await api().post('/api/v1/products/import?dryRun=true').set(auth(admin)).attach('file', Buffer.from(csv), 'products.csv');
    expect(dry.body.data).toMatchObject({ dryRun: true, valid: 2, create: 2, applied: false });
    expect(await prisma.product.count()).toBe(0);

    const bad = await api().post('/api/v1/products/import?dryRun=false').set(auth(admin)).attach('file', Buffer.from('name,selling_price,unit\nX,,kg\nY,10,litres'), 'bad.csv');
    expect(bad.body.data.errors).toHaveLength(2);
    expect(bad.body.data.applied).toBe(false);

    const ok = await api().post('/api/v1/products/import?dryRun=false').set(auth(admin)).attach('file', Buffer.from(csv), 'products.csv');
    expect(ok.body.data.applied).toBe(true);
    const tea = await prisma.product.findUniqueOrThrow({ where: { sku: 'TEA1' }, include: { barcodes: true, category: true } });
    expect(tea.name).toBe('Black Tea, 200g');
    expect(Number(tea.sellingPrice)).toBe(64000);
    expect(tea.barcodes).toHaveLength(2);
    expect(tea.category?.name).toBe('Tea');
    const reimport = await api().post('/api/v1/products/import?dryRun=true').set(auth(admin)).attach('file', Buffer.from(csv), 'products.csv');
    expect(reimport.body.data.update).toBe(2);

    const exportCsv = await api().get('/api/v1/products/export?format=csv').set(auth(admin));
    expect(exportCsv.text).toContain('Samba Rice');
    expect(exportCsv.text).toContain('260');
    const exportXlsx = await api().get('/api/v1/products/export?format=xlsx').set(auth(admin)).buffer(true).parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    const xlsxImport = await api().post('/api/v1/products/import?dryRun=true').set(auth(admin)).attach('file', exportXlsx.body as Buffer, 'products.xlsx');
    expect(xlsxImport.body.data.valid).toBe(2);

    const customers = await api().post('/api/v1/customers/import?dryRun=false').set(auth(admin)).attach('file', Buffer.from('name,phone\nAmal,0771112223\nBimal,0771112224'), 'c.csv');
    expect(customers.body.data.applied).toBe(true);
    expect((await api().get('/api/v1/customers/export').set(auth(admin))).text).toContain('Amal');
  });

  it('xlsx import reads files whose cell notes are stored outside xl/commentsN.xml', async () => {
    // ExcelJS writes the note as xl/comments1.xml; move it where some other tools put it (valid Excel, but ExcelJS crashed on it).
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Products');
    ws.addRow(['name', 'selling_price', 'barcodes']);
    ws.addRow(['Noted Biscuit', '120', '4793333333331']);
    ws.getCell('B1').note = 'Prices in rupees';
    const zip = await JSZip.loadAsync(Buffer.from(await wb.xlsx.writeBuffer()));
    const comments = Object.keys(zip.files).find((n) => /^xl\/comments\d+\.xml$/.test(n))!;
    zip.file('xl/comments/comment1.xml', await zip.file(comments)!.async('string'));
    zip.remove(comments);
    const types = await zip.file('[Content_Types].xml')!.async('string');
    zip.file('[Content_Types].xml', types.replace(`/${comments}`, '/xl/comments/comment1.xml'));
    const relsName = 'xl/worksheets/_rels/sheet1.xml.rels';
    const rels = await zip.file(relsName)!.async('string');
    zip.file(relsName, rels.replace(/Target="[^"]*comments\d+\.xml"/, 'Target="/xl/comments/comment1.xml"'));
    const file = await zip.generateAsync({ type: 'nodebuffer' });
    await expect(new ExcelJS.Workbook().xlsx.load(file as any)).rejects.toThrow(); // the case being fixed

    const res = await api().post('/api/v1/products/import?dryRun=false').set(auth(admin)).attach('file', file, 'noted.xlsx');
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ valid: 1, create: 1, applied: true });
    const p = await prisma.product.findFirstOrThrow({ where: { name: 'Noted Biscuit' }, include: { barcodes: true } });
    expect(Number(p.sellingPrice)).toBe(12000);
    expect(p.barcodes[0].code).toBe('4793333333331');
  });

  it('product image upload is resized and served', async () => {
    const p = await createProduct(admin, {});
    const png = await sharp({ create: { width: 1200, height: 800, channels: 3, background: '#3a7' } }).png().toBuffer();
    const up = await api().post(`/api/v1/products/${p.id}/image`).set(auth(admin)).attach('file', png, { filename: 'p.png', contentType: 'image/png' });
    expect(up.status).toBe(200);
    const img = await api().get(up.body.data.imageUrl);
    expect(img.status).toBe(200);
    const meta = await sharp(img.body).metadata();
    expect(meta.width).toBeLessThanOrEqual(400);
  });

  it('purchase order → GRN against PO → status; reorder suggestions; GRN list/detail; supplier ledger', async () => {
    const sup = await supplier(admin, 'Kandy Rice Mills');
    const p = await createProduct(admin, { sellingPrice: 26000, reorderLevel: 10, reorderQty: 50 });
    await prisma.productSupplier.create({ data: { productId: p.id, supplierId: sup.id, lastCost: 21000n } });
    const sug = await api().get('/api/v1/purchase-orders/suggest').set(auth(admin));
    expect(sug.body.data.groups[0].supplierName).toBe('Kandy Rice Mills');
    expect(sug.body.data.groups[0].items[0].suggestedQty).toBe(50);

    const po = (await api().post('/api/v1/purchase-orders').set(auth(admin)).send({ supplierId: sup.id, lines: [{ productId: p.id, qtyOrdered: 50, unitCost: 21000 }] })).body.data;
    expect(po.poNo).toMatch(/^PO-\d{4}-00001$/);
    expect(po.total).toBe(1050000);
    expect((await api().post('/api/v1/grns').set(auth(admin)).send({ supplierId: sup.id, poId: po.id, lines: [{ productId: p.id, qty: 1, unitCost: 1 }] })).status).toBe(422); // draft
    await api().post(`/api/v1/purchase-orders/${po.id}/status`).set(auth(admin)).send({ status: 'ordered' });
    expect((await api().post(`/api/v1/purchase-orders/${po.id}/status`).set(auth(admin)).send({ status: 'draft' })).status).toBe(200);
    await api().post(`/api/v1/purchase-orders/${po.id}/status`).set(auth(admin)).send({ status: 'ordered' });
    const bad = await api().post(`/api/v1/purchase-orders/${po.id}/status`).set(auth(admin)).send({ status: 'received' });
    expect(bad.status).toBe(409);

    const g1 = await api().post('/api/v1/grns').set(auth(admin)).send({ supplierId: sup.id, poId: po.id, invoiceNo: 'INV-1', discount: 5000, lines: [{ productId: p.id, qty: 20, unitCost: 21000 }] });
    expect(g1.status).toBe(201);
    expect(g1.body.data.total).toBe(420000 - 5000);
    expect(Number((await prisma.product.findUniqueOrThrow({ where: { id: p.id } })).reorderLevel)).toBe(10);
    expect((await prisma.purchaseOrder.findUniqueOrThrow({ where: { id: po.id } })).status).toBe('partially_received');
    const paidGrn = await api().post('/api/v1/grns').set(auth(admin)).send({
      supplierId: sup.id,
      poId: po.id,
      payments: [{ amount: 60000, method: 'cash' }, { amount: 40000, method: 'card' }],
      lines: [{ productId: p.id, qty: 30, unitCost: 21000, reorderLevel: 12.5 }],
    });
    expect(paidGrn.status).toBe(201);
    expect(Number((await prisma.product.findUniqueOrThrow({ where: { id: p.id } })).reorderLevel)).toBe(12.5);
    const splitPayments = await prisma.supplierPayment.findMany({ where: { supplierId: sup.id }, select: { amount: true, method: true } });
    expect(splitPayments).toEqual(expect.arrayContaining([{ amount: 60000n, method: 'cash' }, { amount: 40000n, method: 'card' }]));
    expect((await prisma.purchaseOrder.findUniqueOrThrow({ where: { id: po.id } })).status).toBe('received');
    expect(await stockOf(p.id)).toBe(50);

    const list = await api().get(`/api/v1/grns?supplierId=${sup.id}`).set(auth(admin));
    expect(list.body.meta.total).toBe(2);
    expect(list.body.data).toEqual(expect.arrayContaining([expect.objectContaining({ poNo: po.poNo })]));
    const poSearch = await api().get(`/api/v1/grns?search=${encodeURIComponent(po.poNo)}`).set(auth(admin));
    expect(poSearch.body.meta.total).toBe(2);
    const detail = await api().get(`/api/v1/grns/${g1.body.data.id}`).set(auth(admin));
    expect(detail.body.data.lines[0].product.id).toBe(p.id);
    const laterPayment = await api().post(`/api/v1/grns/${paidGrn.body.data.id}/payments`).set(auth(admin)).send({
      payments: [{ amount: 20000, method: 'cash' }, { amount: 30000, method: 'card' }],
    });
    expect(laterPayment.status).toBe(201);
    expect(laterPayment.body.data.grn.paidAmount).toBe(150000);
    const ledger = await api().get(`/api/v1/suppliers/${sup.id}/ledger`).set(auth(admin));
    expect(ledger.body.data.balance).toBe(415000 + 630000 - 100000 - 50000);
    expect(ledger.body.data.entries).toHaveLength(6);
    expect((await api().get(`/api/v1/purchase-orders/${po.id}`).set(auth(admin))).body.data.lines[0].qtyReceived).toBe(50);
    expect((await api().get('/api/v1/purchase-orders?status=received').set(auth(admin))).body.meta.total).toBe(1);
    expect((await api().delete(`/api/v1/suppliers/${sup.id}`).set(auth(admin))).status).toBe(409);

    const draft = (await api().post('/api/v1/purchase-orders').set(auth(admin)).send({ supplierId: sup.id, lines: [{ productId: p.id, qtyOrdered: 5, unitCost: 100 }] })).body.data;
    const edited = await api().patch(`/api/v1/purchase-orders/${draft.id}`).set(auth(admin)).send({ lines: [{ productId: p.id, qtyOrdered: 7, unitCost: 100 }], notes: 'urgent' });
    expect(edited.body.data.total).toBe(700);
    expect((await api().delete(`/api/v1/purchase-orders/${draft.id}`).set(auth(admin))).body.data.deleted).toBe(true);
  });

  it('stock transfer between outlets keeps batches and cost', async () => {
    const sup = await supplier(admin);
    const p = await createProduct(admin, { sellingPrice: 10000, trackBatches: true });
    await receive(admin, sup.id, [{ productId: p.id, qty: 10, unitCost: 7000, batchNo: 'T1', expiryDate: '2027-05-01' }]);
    const branch = (await api().post('/api/v1/outlets').set(auth(admin)).send({ code: 'BR2', name: 'Branch 2' })).body.data;
    const t = (await api().post('/api/v1/inventory/transfers').set(auth(admin)).send({ toOutletId: branch.id, lines: [{ productId: p.id, qty: 4 }] })).body.data;
    expect(t.status).toBe('draft');
    expect((await api().post(`/api/v1/inventory/transfers/${t.id}/receive`).set(auth(admin))).status).toBe(409);
    await api().post(`/api/v1/inventory/transfers/${t.id}/dispatch`).set(auth(admin));
    expect(await stockOf(p.id)).toBe(6);
    await api().post(`/api/v1/inventory/transfers/${t.id}/receive`).set(auth(admin));
    const dest = await prisma.stockLevel.findUniqueOrThrow({ where: { productId_outletId: { productId: p.id, outletId: branch.id } } });
    expect(dest.qty.toNumber()).toBe(4);
    const destBatch = await prisma.stockBatch.findFirstOrThrow({ where: { outletId: branch.id, productId: p.id } });
    expect([destBatch.batchNo, Number(destBatch.unitCost)]).toEqual(['T1', 7000]);
    expect((await api().get('/api/v1/inventory/transfers?status=received').set(auth(admin))).body.data).toHaveLength(1);
    const mv = await api().get(`/api/v1/inventory/movements?productId=${p.id}`).set(auth(admin));
    expect(mv.body.data.map((m: any) => m.type)).toEqual(expect.arrayContaining(['grn', 'transfer_out']));
  });

  it('negative stock: sale beyond stock, then a GRN fills the deficit first', async () => {
    const sup = await supplier(admin);
    const p = await createProduct(admin, { sellingPrice: 1000, costPrice: 500 });
    const session = await openSession(cashier);
    await sell(cashier, session, { lines: [{ productId: p.id, qty: 3 }], payments: [{ method: 'cash', amount: 3000 }], total: 3000 });
    expect(await stockOf(p.id)).toBe(-3);
    await receive(admin, sup.id, [{ productId: p.id, qty: 10, unitCost: 600 }]);
    expect(await stockOf(p.id)).toBe(7);
    const batches = await prisma.stockBatch.findMany({ where: { productId: p.id } });
    expect(batches.reduce((a, b) => a + b.qtyRemaining.toNumber(), 0)).toBe(7);
  });

  it('master data CRUD, users and roles', async () => {
    const brand = await api().post('/api/v1/brands').set(auth(admin)).send({ name: 'Lanka Fresh' });
    expect(brand.status).toBe(201);
    expect((await api().patch(`/api/v1/brands/${brand.body.data.id}`).set(auth(admin)).send({ name: 'Lanka Fresh Ltd' })).body.data.name).toBe('Lanka Fresh Ltd');
    expect((await api().get('/api/v1/brands?search=fresh').set(auth(admin))).body.meta.total).toBe(1);
    expect((await api().delete(`/api/v1/brands/${brand.body.data.id}`).set(auth(admin))).status).toBe(200);
    expect((await api().get(`/api/v1/brands/${brand.body.data.id}`).set(auth(admin))).status).toBe(404);
    expect((await api().get('/api/v1/units?all=true').set(auth(cashier))).body.data.length).toBeGreaterThanOrEqual(7);

    const role = await api().post('/api/v1/roles').set(auth(admin)).send({ name: 'Supervisor', permissions: ['sale.create', 'sale.void'] });
    expect(role.status).toBe(201);
    const user = await api().post('/api/v1/users').set(auth(admin)).send({ name: 'Sup One', username: 'sup1', password: 'Password123', pin: '5555', roleId: role.body.data.id });
    expect(user.status).toBe(201);
    const clash = await api().post('/api/v1/users').set(auth(admin)).send({ name: 'Sup Two', username: 'sup2', password: 'Password123', pin: '5555', roleId: role.body.data.id });
    expect(clash.status).toBe(409);
    expect((await api().delete(`/api/v1/roles/${role.body.data.id}`).set(auth(admin))).status).toBe(409);
    expect((await api().get('/api/v1/users').set(auth(admin))).body.meta.total).toBe(4);
    expect((await api().get('/api/v1/users').set(auth(cashier))).status).toBe(403);
    await api().patch(`/api/v1/users/${user.body.data.id}`).set(auth(admin)).send({ active: false });
    expect((await api().post('/api/v1/auth/login').send({ username: 'sup1', password: 'Password123' })).status).toBe(401);

    const settings = await api().patch('/api/v1/settings').set(auth(admin)).send({ shop: { name: 'Perera Stores' } });
    expect(settings.body.data.shop.name).toBe('Perera Stores');
    expect(settings.body.data.tax.enabled).toBe(false);
    expect((await api().patch('/api/v1/settings').set(auth(admin)).send({ rounding: { nearestCents: -5 } })).status).toBe(422);
    expect((await api().patch('/api/v1/settings').set(auth(cashier)).send({})).status).toBe(403);
  });
});
