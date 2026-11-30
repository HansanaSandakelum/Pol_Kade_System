-- Every registered customer is a credit customer.
-- Open an account (shop default limit and term from settings, zero balance) for each
-- active customer that doesn't have one yet. The walk-in record never gets credit.
INSERT INTO "credit_accounts" ("customer_id", "credit_limit", "term_days")
SELECT c."id",
       COALESCE((SELECT (s."data" -> 'credit' ->> 'defaultLimit')::bigint FROM "settings" s WHERE s."id" = 1), 500000),
       COALESCE((SELECT (s."data" -> 'credit' ->> 'termDays')::int FROM "settings" s WHERE s."id" = 1), 14)
FROM "customers" c
WHERE NOT c."is_walk_in_default"
  AND c."deleted_at" IS NULL
  AND NOT EXISTS (SELECT 1 FROM "credit_accounts" a WHERE a."customer_id" = c."id");
