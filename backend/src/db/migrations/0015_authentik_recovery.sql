CREATE TABLE "authentik_recovery_jobs" (
	"id" serial PRIMARY KEY NOT NULL,
	"username" varchar(150) NOT NULL,
	"status" varchar(16) DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp DEFAULT now() NOT NULL,
	"last_error" varchar(200),
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "authentik_recovery_jobs_one_pending" ON "authentik_recovery_jobs" USING btree ("username") WHERE "authentik_recovery_jobs"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "authentik_recovery_jobs_due" ON "authentik_recovery_jobs" USING btree ("status","next_attempt_at");