import type { PrismaClient } from '@prisma/client';
import { prisma } from '../../db/prisma';

/**
 * The database the cloud routes use. In a real cloud server this is the normal client (DATABASE_URL);
 * tests run a shop and a cloud in one process and point the cloud routes at a second database.
 */
let override: PrismaClient | null = null;

export const cloudDb = (): PrismaClient => override ?? prisma;

export function useCloudDb(db: PrismaClient | null) {
  override = db;
}
