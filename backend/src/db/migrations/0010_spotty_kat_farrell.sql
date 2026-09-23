CREATE TYPE "public"."membership_application_status" AS ENUM('unconfirmed', 'pending', 'accepted', 'rejected');--> statement-breakpoint
CREATE TABLE "membership_application_fields" (
	"application_id" integer NOT NULL,
	"field_id" integer NOT NULL,
	CONSTRAINT "membership_application_fields_application_id_field_id_pk" PRIMARY KEY("application_id","field_id")
);
--> statement-breakpoint
CREATE TABLE "membership_applications" (
	"id" serial PRIMARY KEY NOT NULL,
	"first_name" varchar(100) NOT NULL,
	"last_name" varchar(100) NOT NULL,
	"birth_date" date,
	"faculty" varchar(255),
	"student_id" varchar(50),
	"street" varchar(255),
	"house_number" varchar(20),
	"postal_code" varchar(20),
	"city" varchar(100),
	"phone_landline" varchar(50),
	"phone_mobile" varchar(50),
	"email_university" varchar(255),
	"email_private" varchar(255) NOT NULL,
	"course_id" integer,
	"degree" varchar(50),
	"semester" integer,
	"emergency_contact_name" varchar(200),
	"emergency_contact_phone" varchar(50),
	"account_holder" varchar(255),
	"iban_encrypted" varchar(500),
	"bic_encrypted" varchar(500),
	"signature_png" text,
	"signed_place" varchar(255),
	"signed_at" date,
	"consent_statutes_at" timestamp,
	"consent_sepa_at" timestamp,
	"consent_nda_at" timestamp,
	"consent_privacy_at" timestamp,
	"status" "membership_application_status" DEFAULT 'unconfirmed' NOT NULL,
	"confirmation_token_hash" varchar(64),
	"confirmation_expires_at" timestamp,
	"confirmed_at" timestamp,
	"rejection_reason" varchar(2000),
	"reviewed_by" varchar(200),
	"reviewed_at" timestamp,
	"member_id" integer,
	"submitted_ip" varchar(45),
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "emergency_contact_name" varchar(200);--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "emergency_contact_phone" varchar(50);--> statement-breakpoint
ALTER TABLE "membership_application_fields" ADD CONSTRAINT "membership_application_fields_application_id_membership_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."membership_applications"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "membership_application_fields" ADD CONSTRAINT "membership_application_fields_field_id_fields_id_fk" FOREIGN KEY ("field_id") REFERENCES "public"."fields"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "membership_applications" ADD CONSTRAINT "membership_applications_course_id_courses_id_fk" FOREIGN KEY ("course_id") REFERENCES "public"."courses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "membership_applications" ADD CONSTRAINT "membership_applications_member_id_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."members"("id") ON DELETE set null ON UPDATE no action;