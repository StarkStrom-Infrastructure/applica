ALTER TABLE "members" ADD COLUMN "country" char(2);
--> statement-breakpoint
-- Members with a postal address live in Germany unless the board says otherwise
UPDATE "members" SET "country" = 'DE'
WHERE COALESCE(TRIM("postal_code"), '') <> '' OR COALESCE(TRIM("city"), '') <> '';
