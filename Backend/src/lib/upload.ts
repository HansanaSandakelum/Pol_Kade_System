import multer from 'multer';

/** Uploads are kept in memory (≤ 5 MB) and written by the service with generated names. */
export const uploadSingle = (field = 'file') =>
  multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024, files: 1 } }).single(field);
