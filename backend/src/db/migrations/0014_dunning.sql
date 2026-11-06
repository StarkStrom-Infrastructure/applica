CREATE TYPE "public"."dunning_status" AS ENUM('open', 'paid', 'cancelled');--> statement-breakpoint
CREATE TABLE "dunning_cases" (
	"id" serial PRIMARY KEY NOT NULL,
	"member_id" integer NOT NULL,
	"semesters" text[] NOT NULL,
	"semester_fee_cents" integer NOT NULL,
	"chargeback_fee_cents" integer DEFAULT 0 NOT NULL,
	"amount_cents" integer NOT NULL,
	"stage" integer DEFAULT 1 NOT NULL,
	"due_date" date NOT NULL,
	"status" "dunning_status" DEFAULT 'open' NOT NULL,
	"recipient_email" varchar(255) NOT NULL,
	"signer_name" varchar(200) NOT NULL,
	"signer_phone" varchar(50),
	"free_text" varchar(2000),
	"first_sent_at" timestamp DEFAULT now() NOT NULL,
	"first_sent_by" varchar(255) NOT NULL,
	"first_due_date" date NOT NULL,
	"second_sent_at" timestamp,
	"second_sent_by" varchar(255),
	"closed_at" timestamp,
	"closed_by" varchar(255),
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "dunning_cases" ADD CONSTRAINT "dunning_cases_member_id_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."members"("id") ON DELETE cascade ON UPDATE no action;