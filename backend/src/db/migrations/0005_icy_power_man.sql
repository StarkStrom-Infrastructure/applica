ALTER TABLE "members" ADD COLUMN "membership_number" varchar(50);--> statement-breakpoint
ALTER TABLE "members" ADD CONSTRAINT "members_membership_number_unique" UNIQUE("membership_number");