CREATE TABLE "fapi_photo_cache" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"brand_norm" text NOT NULL,
	"article_norm" text NOT NULL,
	"manufacturer_dbi" text NOT NULL,
	"sha256" text NOT NULL,
	"storage_key" text NOT NULL,
	"bytes" integer NOT NULL,
	"fetched_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fapi_photo_cache_sha256_check" CHECK ("fapi_photo_cache"."sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "fapi_photo_cache_bytes_check" CHECK ("fapi_photo_cache"."bytes" > 0 and "fapi_photo_cache"."bytes" <= 5242880)
);
--> statement-breakpoint
ALTER TABLE "fapi_photo_cache" ADD CONSTRAINT "fapi_photo_cache_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "fapi_photo_cache_company_brand_article_uq" ON "fapi_photo_cache" USING btree ("company_id","brand_norm","article_norm");--> statement-breakpoint
CREATE INDEX "fapi_photo_cache_company_idx" ON "fapi_photo_cache" USING btree ("company_id");--> statement-breakpoint
CREATE INDEX "fapi_photo_cache_company_fetched_idx" ON "fapi_photo_cache" USING btree ("company_id","fetched_at");