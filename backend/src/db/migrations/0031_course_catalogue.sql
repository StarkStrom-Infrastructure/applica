ALTER TABLE "courses" ADD COLUMN "university" varchar(255);--> statement-breakpoint
ALTER TABLE "courses" ADD COLUMN "active" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "course_other" varchar(255);--> statement-breakpoint
ALTER TABLE "membership_applications" ADD COLUMN "course_other" varchar(255);