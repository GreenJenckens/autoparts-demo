CREATE TABLE "avito_photo_snapshots" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"profile_id" uuid NOT NULL,
	"generation_id" uuid NOT NULL,
	"sha256" text NOT NULL,
	"mime" text NOT NULL,
	"size_bytes" bigint NOT NULL,
	"article" text NOT NULL,
	"brand" text NOT NULL,
	"photo_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "avito_photo_snapshots_sha_check" CHECK ("avito_photo_snapshots"."sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "avito_photo_snapshots_mime_check" CHECK ("avito_photo_snapshots"."mime" in ('image/jpeg', 'image/png', 'image/webp')),
	CONSTRAINT "avito_photo_snapshots_size_check" CHECK ("avito_photo_snapshots"."size_bytes" > 0),
	CONSTRAINT "avito_photo_snapshots_article_check" CHECK (length(btrim("avito_photo_snapshots"."article")) between 1 and 240),
	CONSTRAINT "avito_photo_snapshots_brand_check" CHECK (length(btrim("avito_photo_snapshots"."brand")) between 1 and 160)
);
--> statement-breakpoint
ALTER TABLE "avito_photo_snapshots" ADD CONSTRAINT "avito_photo_snapshots_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "avito_photo_snapshots" ADD CONSTRAINT "avito_photo_snapshots_profile_id_avito_export_profiles_id_fk" FOREIGN KEY ("profile_id") REFERENCES "public"."avito_export_profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "avito_photo_snapshots" ADD CONSTRAINT "avito_photo_snapshots_generation_id_avito_generations_id_fk" FOREIGN KEY ("generation_id") REFERENCES "public"."avito_generations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "avito_photo_snapshots_generation_sha_uq" ON "avito_photo_snapshots" USING btree ("generation_id","sha256");--> statement-breakpoint
CREATE INDEX "avito_photo_snapshots_profile_sha_idx" ON "avito_photo_snapshots" USING btree ("profile_id","sha256");--> statement-breakpoint
CREATE INDEX "avito_photo_snapshots_company_generation_idx" ON "avito_photo_snapshots" USING btree ("company_id","generation_id");