-- Cloud sync, part 1: change log.
-- Every insert / update / delete on a synced table is recorded in "sync_changes" by a trigger.
-- The sync agent later sends the current version of those rows to the cloud and removes the
-- confirmed entries. See docs/SYNC.md.
--
-- ADDING A NEW TABLE IN A LATER MIGRATION: end that migration with
--     SELECT grocerease_sync_install();
-- (tests/sync-queue.test.ts fails if a table is neither tracked nor listed in grocerease_sync_excluded()).

-- CreateTable
CREATE TABLE "sync_changes" (
    "seq" BIGSERIAL NOT NULL,
    "table_name" TEXT NOT NULL,
    "row_key" JSONB NOT NULL,
    "op" CHAR(1) NOT NULL,
    "changed_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "sync_changes_pkey" PRIMARY KEY ("seq")
);
ALTER TABLE "sync_changes" ADD CONSTRAINT "sync_changes_op" CHECK ("op" IN ('U', 'D'));

-- CreateTable
CREATE TABLE "sync_state" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "cloud_url" TEXT,
    "device_id" TEXT,
    "device_key" TEXT,
    "last_attempt_at" TIMESTAMPTZ(6),
    "last_success_at" TIMESTAMPTZ(6),
    "last_error" TEXT,
    "pushed_total" BIGINT NOT NULL DEFAULT 0,
    "snapshot_queued_at" TIMESTAMPTZ(6),
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "sync_state_pkey" PRIMARY KEY ("id")
);
ALTER TABLE "sync_state" ADD CONSTRAINT "sync_state_single_row" CHECK ("id" = 1);
INSERT INTO "sync_state" ("id") VALUES (1);

-- CreateIndex
CREATE INDEX "sync_changes_changed_at_idx" ON "sync_changes"("changed_at");

-- ── Tables that never go to the cloud ─────────────────────────
-- Temporary (idempotency keys, override tokens, held bills), meaningful only on this PC
-- (backup log), or the sync bookkeeping itself.
CREATE OR REPLACE FUNCTION grocerease_sync_excluded() RETURNS text[] LANGUAGE sql IMMUTABLE AS $$
  SELECT ARRAY['_prisma_migrations', 'sync_changes', 'sync_state',
               'idempotency_keys', 'override_tokens', 'held_bills', 'backup_logs']::text[]
$$;

-- ── Capture trigger ───────────────────────────────────────────
-- Trigger arguments = the table's primary-key column names.
-- Records only the key: the agent reads the row's *current* state when it sends it.
-- Writes made with  SET LOCAL grocerease.sync_capture = 'off'  (e.g. a restore from the cloud)
-- are not recorded, so they are never sent back.
CREATE OR REPLACE FUNCTION grocerease_sync_capture() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  k text;
  nj jsonb;
  oj jsonb;
  new_key jsonb := '{}'::jsonb;
  old_key jsonb := '{}'::jsonb;
BEGIN
  IF coalesce(current_setting('grocerease.sync_capture', true), '') = 'off' THEN
    RETURN NULL;
  END IF;
  IF TG_OP <> 'DELETE' THEN nj := to_jsonb(NEW); END IF;
  IF TG_OP <> 'INSERT' THEN oj := to_jsonb(OLD); END IF;
  FOREACH k IN ARRAY TG_ARGV LOOP
    IF nj IS NOT NULL THEN new_key := new_key || jsonb_build_object(k, nj -> k); END IF;
    IF oj IS NOT NULL THEN old_key := old_key || jsonb_build_object(k, oj -> k); END IF;
  END LOOP;
  -- A deleted row, or an update that changed the primary key: the old key is gone.
  IF TG_OP = 'DELETE' OR (TG_OP = 'UPDATE' AND old_key <> new_key) THEN
    INSERT INTO "sync_changes" ("table_name", "row_key", "op") VALUES (TG_TABLE_NAME, old_key, 'D');
  END IF;
  IF TG_OP <> 'DELETE' THEN
    INSERT INTO "sync_changes" ("table_name", "row_key", "op") VALUES (TG_TABLE_NAME, new_key, 'U');
  END IF;
  RETURN NULL;
END $$;

-- Primary-key columns of a table, in key order.
CREATE OR REPLACE FUNCTION grocerease_sync_pk_columns(tbl regclass) RETURNS text[] LANGUAGE sql STABLE AS $$
  SELECT array_agg(a.attname::text ORDER BY array_position(i.indkey::int2[], a.attnum))
  FROM pg_index i
  JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey)
  WHERE i.indrelid = tbl AND i.indisprimary
$$;

-- Synced tables = every table in "public" except the excluded ones.
CREATE OR REPLACE FUNCTION grocerease_sync_tables() RETURNS SETOF text LANGUAGE sql STABLE AS $$
  SELECT c.relname::text FROM pg_class c
  WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r'
    AND NOT (c.relname = ANY (grocerease_sync_excluded()))
  ORDER BY c.relname
$$;

-- ── Install / refresh the triggers on every synced table (safe to run again) ──
CREATE OR REPLACE FUNCTION grocerease_sync_install() RETURNS int LANGUAGE plpgsql AS $$
DECLARE
  t text;
  cols text[];
  args text;
  n int := 0;
BEGIN
  FOR t IN SELECT grocerease_sync_tables() LOOP
    cols := grocerease_sync_pk_columns(format('public.%I', t)::regclass);
    IF cols IS NULL THEN
      RAISE EXCEPTION 'Table % has no primary key — cloud sync needs one', t;
    END IF;
    SELECT string_agg(quote_literal(c), ', ') INTO args FROM unnest(cols) c;
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON %I', t || '_sync_ins_del', t);
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON %I', t || '_sync_upd', t);
    EXECUTE format('CREATE TRIGGER %I AFTER INSERT OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION grocerease_sync_capture(%s)',
                   t || '_sync_ins_del', t, args);
    -- Updates that change nothing are not recorded.
    EXECUTE format('CREATE TRIGGER %I AFTER UPDATE ON %I FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION grocerease_sync_capture(%s)',
                   t || '_sync_upd', t, args);
    n := n + 1;
  END LOOP;
  RETURN n;
END $$;

-- ── Queue every existing row (first sync / full re-send) ──────
-- Tables are queued parents-first (a table comes after the tables its foreign keys point to),
-- rows in primary-key order (UUIDv7 = creation order, so parent categories come first).
CREATE OR REPLACE FUNCTION grocerease_sync_queue_all() RETURNS bigint LANGUAGE plpgsql AS $$
DECLARE
  pending text[];
  t text;
  pick text;
  cols text[];
  keyexpr text;
  ordexpr text;
  c bigint;
  n bigint := 0;
BEGIN
  SELECT array_agg(x) INTO pending FROM grocerease_sync_tables() x;
  WHILE coalesce(array_length(pending, 1), 0) > 0 LOOP
    pick := NULL;
    FOREACH t IN ARRAY pending LOOP
      IF NOT EXISTS (
        SELECT 1 FROM pg_constraint fk JOIN pg_class p ON p.oid = fk.confrelid
        WHERE fk.contype = 'f' AND fk.conrelid = format('public.%I', t)::regclass
          AND fk.confrelid <> fk.conrelid AND p.relname = ANY (pending)
      ) THEN
        pick := t;
        EXIT;
      END IF;
    END LOOP;
    pick := coalesce(pick, pending[1]); -- a foreign-key cycle: take the next one anyway
    cols := grocerease_sync_pk_columns(format('public.%I', pick)::regclass);
    SELECT string_agg(format('%L, t.%I', col, col), ', '), string_agg(format('t.%I', col), ', ')
      INTO keyexpr, ordexpr FROM unnest(cols) col;
    EXECUTE format('INSERT INTO "sync_changes" ("table_name", "row_key", "op") SELECT %L, jsonb_build_object(%s), ''U'' FROM %I t ORDER BY %s',
                   pick, keyexpr, pick, ordexpr);
    GET DIAGNOSTICS c = ROW_COUNT;
    n := n + c;
    pending := array_remove(pending, pick);
  END LOOP;
  INSERT INTO "sync_state" ("id", "snapshot_queued_at", "updated_at") VALUES (1, now(), now())
  ON CONFLICT ("id") DO UPDATE SET "snapshot_queued_at" = now(), "updated_at" = now();
  RETURN n;
END $$;

SELECT grocerease_sync_install();
SELECT grocerease_sync_queue_all();
