ALTER TABLE "dunning_cases" ADD COLUMN "letter_snapshot" jsonb;--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "ldap_entry_uuid" varchar(64);