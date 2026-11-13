CREATE TABLE "captcha_used_challenges" (
	"hash" varchar(64) PRIMARY KEY NOT NULL,
	"expires_at" timestamp NOT NULL
);
--> statement-breakpoint
CREATE INDEX "captcha_used_challenges_expires_at" ON "captcha_used_challenges" USING btree ("expires_at");