CREATE TABLE "members_fields" (
	"member_id" integer NOT NULL,
	"field_id" integer NOT NULL,
	CONSTRAINT "members_fields_member_id_field_id_pk" PRIMARY KEY("member_id","field_id")
);
--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "course_id" integer;--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "degree" varchar(50);--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "semester" integer;--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "messaged" boolean DEFAULT false;--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "talked_to" boolean DEFAULT false;--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "briefed_about_club" boolean DEFAULT false;--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "briefed_about_security" boolean DEFAULT false;--> statement-breakpoint
ALTER TABLE "members_fields" ADD CONSTRAINT "members_fields_member_id_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."members"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "members_fields" ADD CONSTRAINT "members_fields_field_id_fields_id_fk" FOREIGN KEY ("field_id") REFERENCES "public"."fields"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "members" ADD CONSTRAINT "members_course_id_courses_id_fk" FOREIGN KEY ("course_id") REFERENCES "public"."courses"("id") ON DELETE no action ON UPDATE no action;