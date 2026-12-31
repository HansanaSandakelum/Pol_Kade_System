import fs from 'node:fs';
import express, { Router } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import pinoHttp from 'pino-http';
import swaggerUi from 'swagger-ui-express';
import { OpenApiGeneratorV31 } from '@asteasolutions/zod-to-openapi';
import { env } from './config/env';
import { registry } from './lib/http';
import { logger } from './lib/logger';
import { errorHandler, notFoundHandler } from './middleware/errorHandler';
import { maintenanceGuard } from './middleware/maintenance';
import { requestId } from './middleware/requestId';
import { authRouter } from './modules/auth/routes';
import { backupRouter } from './modules/backup/routes';
import { resetRouter } from './modules/reset/routes';
import {
  brandsRouter,
  categoriesRouter,
  customerGroupsRouter,
  expenseCategoriesRouter,
  outletsRouter,
  registersRouter,
  taxClassesRouter,
  unitsRouter,
} from './modules/catalog.routes';
import { creditRouter } from './modules/credit/routes';
import { customersRouter } from './modules/customers/routes';
import { expensesRouter } from './modules/expenses/routes';
import { giftCardsRouter } from './modules/giftCards/routes';
import { grnsRouter } from './modules/grns/routes';
import { healthRouter } from './modules/health/routes';
import { inventoryRouter } from './modules/inventory/routes';
import { productsRouter } from './modules/products/routes';
import { promotionsRouter } from './modules/promotions/routes';
import { purchaseOrdersRouter } from './modules/purchaseOrders/routes';
import { reportsRouter } from './modules/reports/routes';
import { rolesRouter } from './modules/roles/routes';
import { heldBillsRouter, salesRouter } from './modules/sales/routes';
import { sessionsRouter } from './modules/sessions/routes';
import { settingsRouter } from './modules/settings/routes';
import { supplierReturnsRouter } from './modules/supplierReturns/routes';
import { suppliersRouter } from './modules/suppliers/routes';
import { usersRouter } from './modules/users/routes';
import { cloudAdminRouter, cloudSyncRouter } from './modules/cloud/routes';
import { syncRouter } from './modules/sync/routes';

export function buildOpenApi() {
  return new OpenApiGeneratorV31(registry.definitions).generateDocument({
    openapi: '3.1.0',
    info: {
      title: 'GrocerEase POS API',
      version: env.version,
      description:
        'Local offline REST API for the GrocerEase POS. Money is integer cents (LKR), quantities have up to 3 decimals. ' +
        'Success: `{ data, meta? }`. Error: `{ error: { code, message, details } }`.',
    },
    servers: [{ url: `http://localhost:${env.PORT}` }],
  });
}

/** mode: "shop" = the POS API (default); "cloud" = only the cloud sync endpoints (docs/SYNC.md). */
export function buildApp(opts: { mode?: "shop" | "cloud" } = {}) {
  const mode = opts.mode ?? env.APP_MODE;
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', false);
  app.set('query parser', 'extended');

  app.use(requestId);
  app.use(
    pinoHttp({
      logger,
      genReqId: (req) => (req as any).id,
      autoLogging: { ignore: (req) => req.url === '/api/v1/health' },
      customLogLevel: (_req, res, err) => (err || res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info'),
    }),
  );
  app.use(helmet({ contentSecurityPolicy: false, crossOriginResourcePolicy: { policy: 'cross-origin' } }));
  app.use(
    cors({
      origin: (origin, cb) => {
        // Electron file:// pages send Origin "null" (or none at all).
        if (!origin || origin === 'null' || origin.startsWith('file://')) return cb(null, true);
        if (env.corsOrigins.includes(origin)) return cb(null, true);
        if (env.NODE_ENV !== 'production' && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) return cb(null, true);
        return cb(null, false);
      },
      exposedHeaders: ['X-Access-Token', 'X-Request-Id', 'Content-Disposition', 'Idempotent-Replay'],
    }),
  );
  // Cloud pushes carry up to ~3.5 MB per batch (serverless hosts cap requests at 4.5 MB).
  app.use(express.json({ limit: mode === 'cloud' ? '4mb' : '1mb' }));
  // Maintenance (a restore on the shop PC) belongs to the shop; the cloud server never pauses.
  if (mode === 'shop') app.use(maintenanceGuard);

  const api = Router();
  // API answers are never cached by the browser. A cached answer (replayed on "304 Not Modified") would bring back the
  // X-Access-Token it carried, i.e. an old login, which the app would then use and get logged out with.
  api.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  api.use('/health', healthRouter);
  if (mode === 'cloud') {
    api.use('/sync', cloudSyncRouter);
    api.use('/cloud', cloudAdminRouter);
    app.use('/api/v1', api);
    app.use(notFoundHandler);
    app.use(errorHandler);
    return app;
  }

  fs.mkdirSync(env.UPLOAD_DIR, { recursive: true });
  app.use('/uploads', express.static(env.UPLOAD_DIR, { fallthrough: false, index: false, dotfiles: 'deny', maxAge: '7d' }));
  api.use('/auth', authRouter);
  api.use('/users', usersRouter);
  api.use('/roles', rolesRouter);
  api.use('/outlets', outletsRouter);
  api.use('/registers', registersRouter);
  api.use('/register-sessions', sessionsRouter);
  api.use('/settings', settingsRouter);
  api.use('/products', productsRouter);
  api.use('/categories', categoriesRouter);
  api.use('/brands', brandsRouter);
  api.use('/units', unitsRouter);
  api.use('/tax-classes', taxClassesRouter);
  api.use('/promotions', promotionsRouter);
  api.use('/customer-groups', customerGroupsRouter);
  api.use('/sales', salesRouter);
  api.use('/held-bills', heldBillsRouter);
  api.use('/customers', customersRouter);
  api.use('/credit', creditRouter);
  api.use('/gift-cards', giftCardsRouter);
  api.use('/inventory', inventoryRouter);
  api.use('/suppliers', suppliersRouter);
  api.use('/purchase-orders', purchaseOrdersRouter);
  api.use('/grns', grnsRouter);
  api.use('/supplier-returns', supplierReturnsRouter);
  api.use('/expenses', expensesRouter);
  api.use('/expense-categories', expenseCategoriesRouter);
  api.use('/reports', reportsRouter);
  api.use('/backup', backupRouter);
  api.use('/reset', resetRouter);
  api.use('/sync', syncRouter);
  app.use('/api/v1', api);

  if (env.ENABLE_DOCS) {
    const doc = buildOpenApi();
    app.get('/docs/openapi.json', (_req, res) => res.json(doc));
    app.use('/docs', swaggerUi.serve, swaggerUi.setup(doc, { customSiteTitle: 'GrocerEase POS API' }));
  }

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
