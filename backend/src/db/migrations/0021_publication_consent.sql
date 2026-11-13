ALTER TABLE "members" ADD COLUMN "publication_consent_at" timestamp;--> statement-breakpoint
ALTER TABLE "membership_applications" ADD COLUMN "consent_publication_at" timestamp;