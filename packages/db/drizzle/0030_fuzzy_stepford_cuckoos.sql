CREATE TABLE "site_catalog_cache" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"cache_key" text NOT NULL,
	"payload" jsonb NOT NULL,
	"credits_spent" integer DEFAULT 0 NOT NULL,
	"fetched_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "site_catalog_cache_kind_check" CHECK ("site_catalog_cache"."kind" in ('manufacturers', 'models', 'modifications', 'tree', 'parts', 'offers')),
	CONSTRAINT "site_catalog_cache_credits_check" CHECK ("site_catalog_cache"."credits_spent" >= 0),
	CONSTRAINT "site_catalog_cache_key_check" CHECK (length("site_catalog_cache"."cache_key") between 1 and 500)
);
--> statement-breakpoint
ALTER TABLE "site_catalog_cache" ADD CONSTRAINT "site_catalog_cache_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "site_catalog_cache_company_kind_key_uq" ON "site_catalog_cache" USING btree ("company_id","kind","cache_key");--> statement-breakpoint
CREATE INDEX "site_catalog_cache_expires_idx" ON "site_catalog_cache" USING btree ("expires_at");