CREATE TYPE "public"."sepa_run_status" AS ENUM('draft', 'prenotified', 'exported', 'cancelled');--> statement-breakpoint
CREATE TABLE "sepa_run_items" (
	"id" serial PRIMARY KEY NOT NULL,
	"run_id" integer NOT NULL,
	"member_id" integer,
	"amount_cents" integer NOT NULL,
	"mandate_ref" varchar(35) NOT NULL,
	"mandate_signed_on" date NOT NULL,
	"end_to_end_id" varchar(35) NOT NULL,
	"prenotify_claimed_at" timestamp with time zone,
	"prenotified_at" timestamp with time zone,
	"iban_fingerprint" char(64),
	"removed_at" timestamp with time zone,
	"prenotification_error" varchar(64),
	"return_status" varchar(32)
);
--> statement-breakpoint
CREATE TABLE "sepa_runs" (
	"id" serial PRIMARY KEY NOT NULL,
	"created_by" varchar(128) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"collection_date" date NOT NULL,
	"remittance_info" varchar(140) NOT NULL,
	"status" "sepa_run_status" DEFAULT 'draft' NOT NULL,
	"msg_id" varchar(35) NOT NULL,
	"item_count" integer DEFAULT 0 NOT NULL,
	"total_cents" integer DEFAULT 0 NOT NULL,
	"exported_at" timestamp with time zone,
	"xml_sha256" char(64),
	"xml_encrypted" text,
	"prenotify_lock_at" timestamp with time zone,
	CONSTRAINT "sepa_runs_msg_id_unique" UNIQUE("msg_id")
);
--> statement-breakpoint
ALTER TABLE "sepa_run_items" ADD CONSTRAINT "sepa_run_items_run_id_sepa_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."sepa_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sepa_run_items" ADD CONSTRAINT "sepa_run_items_member_id_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."members"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "sepa_run_items_run_member" ON "sepa_run_items" USING btree ("run_id","member_id");--> statement-breakpoint
CREATE INDEX "sepa_run_items_member" ON "sepa_run_items" USING btree ("member_id");