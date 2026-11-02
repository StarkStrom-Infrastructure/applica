CREATE TYPE "public"."payment_method" AS ENUM('direct_debit', 'transfer');--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "payment_method" "payment_method" DEFAULT 'direct_debit' NOT NULL;