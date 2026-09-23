CREATE TYPE "public"."membershipapplicationstatus" AS ENUM('pending', 'approved', 'rejected');--> statement-breakpoint
CREATE TYPE "public"."membershiptype" AS ENUM('regular', 'supporting');--> statement-breakpoint
CREATE TABLE "membership_applications" (
	"id" serial PRIMARY KEY NOT NULL,
	"first_name" varchar(100) NOT NULL,
	"last_name" varchar(100) NOT NULL,
	"email" varchar(255) NOT NULL,
	"phone" varchar(50),
	"birth_date" varchar(10),
	"street" varchar(255) NOT NULL,
	"city" varchar(100) NOT NULL,
	"postal_code" varchar(20) NOT NULL,
	"country" varchar(100) DEFAULT 'Deutschland' NOT NULL,
	"iban" varchar(34) NOT NULL,
	"membership_type" "membershiptype" DEFAULT 'regular' NOT NULL,
	"status" "membershipapplicationstatus" DEFAULT 'pending' NOT NULL,
	"signature_data" varchar(10000),
	"signature_date" timestamp,
	"notes" varchar(2000),
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"processed_at" timestamp,
	"processed_by" varchar(100)
);
