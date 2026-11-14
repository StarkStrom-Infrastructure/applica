CREATE TABLE "sepa_member_flags" (
	"member_id" integer PRIMARY KEY NOT NULL,
	"invalid_mandate_signed_on" date,
	"invalid_iban_fingerprint" char(64),
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "dunning_cases" ADD COLUMN "origin" varchar(16) DEFAULT 'notice' NOT NULL;--> statement-breakpoint
ALTER TABLE "sepa_run_items" ADD COLUMN "return_code" varchar(4);--> statement-breakpoint
ALTER TABLE "sepa_run_items" ADD COLUMN "returned_on" date;--> statement-breakpoint
ALTER TABLE "sepa_run_items" ADD COLUMN "return_fee_cents" integer;--> statement-breakpoint
ALTER TABLE "sepa_run_items" ADD COLUMN "returned_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "sepa_run_items" ADD COLUMN "returned_by" varchar(128);--> statement-breakpoint
ALTER TABLE "sepa_run_items" ADD COLUMN "dunning_case_id" integer;--> statement-breakpoint
ALTER TABLE "sepa_member_flags" ADD CONSTRAINT "sepa_member_flags_member_id_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."members"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sepa_run_items" ADD CONSTRAINT "sepa_run_items_dunning_case_id_dunning_cases_id_fk" FOREIGN KEY ("dunning_case_id") REFERENCES "public"."dunning_cases"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "dunning_cases" ALTER COLUMN "first_sent_at" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "dunning_cases" ALTER COLUMN "first_sent_at" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "dunning_cases" ALTER COLUMN "first_sent_by" DROP NOT NULL;
