ALTER TABLE "members" ADD COLUMN "publication_consent_version" varchar(20);--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "publication_consent_withdrawn_at" timestamp;--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "publication_consent_withdrawn_version" varchar(20);