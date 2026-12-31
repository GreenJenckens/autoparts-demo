CREATE TABLE "avito_photo_cache" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"brand_norm" text NOT NULL,
	"article_norm" text NOT NULL,
	"status" text NOT NULL,
	"sha256" text,
	"storage_key" text,
	"bytes" integer,
	"source" text,
	"source_url" text,
	"fetched_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "avito_photo_cache_status_check" CHECK ("avito_photo_cache"."status" in ('found', 'not_found')),
	CONSTRAINT "avito_photo_cache_found_check" CHECK (("avito_photo_cache"."status" = 'found' and "avito_photo_cache"."sha256" is not null and "avito_photo_cache"."storage_key" is not null and "avito_photo_cache"."bytes" is not null and "avito_photo_cache"."source" is not null) or ("avito_photo_cache"."status" = 'not_found' and "avito_photo_cache"."sha256" is null and "avito_photo_cache"."storage_key" is null and "avito_photo_cache"."bytes" is null and "avito_photo_cache"."source" is null)),
	CONSTRAINT "avito_photo_cache_sha_check" CHECK ("avito_photo_cache"."sha256" is null or "avito_photo_cache"."sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "avito_photo_cache_bytes_check" CHECK ("avito_photo_cache"."bytes" is null or ("avito_photo_cache"."bytes" between 10240 and 10485760)),
	CONSTRAINT "avito_photo_cache_source_check" CHECK ("avito_photo_cache"."source" is null or "avito_photo_cache"."source" ~ '^(library|supplier:[a-z0-9_-]{1,40}|google|yandex)$'),
	CONSTRAINT "avito_photo_cache_source_url_check" CHECK ("avito_photo_cache"."source_url" is null or length("avito_photo_cache"."source_url") between 1 and 2048),
	CONSTRAINT "avito_photo_cache_brand_check" CHECK (length(btrim("avito_photo_cache"."brand_norm")) between 1 and 160),
	CONSTRAINT "avito_photo_cache_article_check" CHECK (length(btrim("avito_photo_cache"."article_norm")) between 1 and 240)
);
--> statement-breakpoint
ALTER TABLE "avito_photo_cache" ADD CONSTRAINT "avito_photo_cache_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "avito_photo_cache_company_pair_uq" ON "avito_photo_cache" USING btree ("company_id","brand_norm","article_norm");--> statement-breakpoint
CREATE INDEX "avito_photo_cache_company_idx" ON "avito_photo_cache" USING btree ("company_id");--> statement-breakpoint
CREATE INDEX "avito_photo_cache_company_fetched_idx" ON "avito_photo_cache" USING btree ("company_id","fetched_at");