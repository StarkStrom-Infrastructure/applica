-- Jobs of 1.7.0 were sent after the welcome mail; carrying them over would
-- send the welcome mail twice, so all of them are dropped.
DELETE FROM "authentik_recovery_jobs";--> statement-breakpoint
ALTER TABLE "authentik_recovery_jobs" ADD COLUMN "member_id" integer;--> statement-breakpoint
DROP INDEX "authentik_recovery_jobs_one_pending";--> statement-breakpoint
ALTER TABLE "authentik_recovery_jobs" DROP COLUMN "username";--> statement-breakpoint
ALTER TABLE "authentik_recovery_jobs" ALTER COLUMN "member_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "authentik_recovery_jobs" ADD CONSTRAINT "authentik_recovery_jobs_member_id_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."members"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "authentik_recovery_jobs_one_pending" ON "authentik_recovery_jobs" USING btree ("member_id") WHERE "authentik_recovery_jobs"."status" = 'pending';
