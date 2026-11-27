CREATE TABLE "instruction_acknowledgements" (
	"id" serial PRIMARY KEY NOT NULL,
	"member_id" integer NOT NULL,
	"instruction_id" integer NOT NULL,
	"version" integer NOT NULL,
	"signature_png" text,
	"signed_place" varchar(255),
	"signed_at" timestamp DEFAULT now() NOT NULL,
	"confirmed_by" varchar(255),
	"confirmed_at" timestamp,
	"method" varchar(16) DEFAULT 'signature' NOT NULL,
	"recorded_by" varchar(255),
	"note" varchar(500)
);
--> statement-breakpoint
CREATE TABLE "instruction_assignments" (
	"instruction_id" integer NOT NULL,
	"member_id" integer NOT NULL,
	"assigned_by" varchar(255) NOT NULL,
	"assigned_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "instruction_assignments_instruction_id_member_id_pk" PRIMARY KEY("instruction_id","member_id")
);
--> statement-breakpoint
CREATE TABLE "instruction_fields" (
	"instruction_id" integer NOT NULL,
	"field_id" integer NOT NULL,
	CONSTRAINT "instruction_fields_instruction_id_field_id_pk" PRIMARY KEY("instruction_id","field_id")
);
--> statement-breakpoint
CREATE TABLE "instructions" (
	"id" serial PRIMARY KEY NOT NULL,
	"name" varchar(255) NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"validity_months" integer,
	"applies_to_all" boolean DEFAULT false NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "instructions_name_unique" UNIQUE("name")
);
--> statement-breakpoint
ALTER TABLE "instruction_acknowledgements" ADD CONSTRAINT "instruction_acknowledgements_member_id_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."members"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "instruction_acknowledgements" ADD CONSTRAINT "instruction_acknowledgements_instruction_id_instructions_id_fk" FOREIGN KEY ("instruction_id") REFERENCES "public"."instructions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "instruction_assignments" ADD CONSTRAINT "instruction_assignments_instruction_id_instructions_id_fk" FOREIGN KEY ("instruction_id") REFERENCES "public"."instructions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "instruction_assignments" ADD CONSTRAINT "instruction_assignments_member_id_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."members"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "instruction_fields" ADD CONSTRAINT "instruction_fields_instruction_id_instructions_id_fk" FOREIGN KEY ("instruction_id") REFERENCES "public"."instructions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "instruction_fields" ADD CONSTRAINT "instruction_fields_field_id_fields_id_fk" FOREIGN KEY ("field_id") REFERENCES "public"."fields"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "instruction_ack_member_idx" ON "instruction_acknowledgements" USING btree ("member_id","instruction_id");--> statement-breakpoint
CREATE UNIQUE INDEX "instruction_ack_one_pending" ON "instruction_acknowledgements" USING btree ("member_id","instruction_id","version") WHERE confirmed_at IS NULL;