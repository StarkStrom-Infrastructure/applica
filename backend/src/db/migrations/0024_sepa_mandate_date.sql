CREATE TYPE "public"."sepa_mandate_date_source" AS ENUM('application', 'entry_date', 'board');--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "sepa_mandate_signed_on" date;--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "sepa_mandate_date_source" "sepa_mandate_date_source";--> statement-breakpoint
-- Backfill for members paying by direct debit (transfer payers stay NULL).
-- 1) accepted online application: the SEPA consent day (Berlin calendar day of the UTC timestamp), else the signing day
UPDATE "members" m
SET "sepa_mandate_signed_on" = COALESCE((a."consent_sepa_at" AT TIME ZONE 'UTC' AT TIME ZONE 'Europe/Berlin')::date, a."signed_at"),
    "sepa_mandate_date_source" = 'application'
FROM "membership_applications" a
WHERE a."member_id" = m."id"
  AND a."status" = 'accepted'
  AND m."payment_method" = 'direct_debit'
  AND COALESCE((a."consent_sepa_at" AT TIME ZONE 'UTC' AT TIME ZONE 'Europe/Berlin')::date, a."signed_at") IS NOT NULL;--> statement-breakpoint
-- 2) everyone else (paper members): the entry date is the signature date
UPDATE "members"
SET "sepa_mandate_signed_on" = "membership_start_date",
    "sepa_mandate_date_source" = 'entry_date'
WHERE "payment_method" = 'direct_debit'
  AND "sepa_mandate_signed_on" IS NULL;
