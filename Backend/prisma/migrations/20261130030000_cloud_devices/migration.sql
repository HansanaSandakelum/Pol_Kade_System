-- Cloud sync, part 2: tables used only by the cloud server (APP_MODE=cloud).
-- They exist (empty) on a shop PC too, so both run the same migrations — and they are never synced.

-- CreateTable
CREATE TABLE "cloud_devices" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "key_hash" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_push_at" TIMESTAMPTZ(6),
    "pushed_ops" BIGINT NOT NULL DEFAULT 0,
    "revoked_at" TIMESTAMPTZ(6),
    CONSTRAINT "cloud_devices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cloud_pairing_codes" (
    "code_hash" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "used_at" TIMESTAMPTZ(6),
    "device_id" UUID,
    CONSTRAINT "cloud_pairing_codes_pkey" PRIMARY KEY ("code_hash")
);

-- Never sync the cloud's own tables.
CREATE OR REPLACE FUNCTION grocerease_sync_excluded() RETURNS text[] LANGUAGE sql IMMUTABLE AS $$
  SELECT ARRAY['_prisma_migrations', 'sync_changes', 'sync_state',
               'idempotency_keys', 'override_tokens', 'held_bills', 'backup_logs',
               'cloud_devices', 'cloud_pairing_codes']::text[]
$$;

SELECT grocerease_sync_install();
