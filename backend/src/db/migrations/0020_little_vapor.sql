ALTER TABLE "dunning_cases" DROP CONSTRAINT "dunning_cases_member_id_members_id_fk";
--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "minimised_at" timestamp;--> statement-breakpoint
ALTER TABLE "dunning_cases" ADD CONSTRAINT "dunning_cases_member_id_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."members"("id") ON DELETE restrict ON UPDATE no action;