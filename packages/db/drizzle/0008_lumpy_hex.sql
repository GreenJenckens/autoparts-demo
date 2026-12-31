ALTER TABLE "quote_offers" ADD COLUMN "cross_source" text;--> statement-breakpoint
ALTER TABLE "quote_searches" ADD COLUMN "fapi_status" text;--> statement-breakpoint
ALTER TABLE "quote_searches" ADD COLUMN "fapi_analog_count" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "quote_searches" ADD COLUMN "fapi_matched_count" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "quote_offers" ADD CONSTRAINT "quote_offers_cross_source_check" CHECK ("quote_offers"."cross_source" is null or "quote_offers"."cross_source" in ('fapi', 'supplier'));--> statement-breakpoint
ALTER TABLE "quote_searches" ADD CONSTRAINT "quote_searches_fapi_status_check" CHECK ("quote_searches"."fapi_status" is null or "quote_searches"."fapi_status" in ('ready', 'blocked_external', 'error'));--> statement-breakpoint
ALTER TABLE "quote_searches" ADD CONSTRAINT "quote_searches_fapi_counts_check" CHECK ("quote_searches"."fapi_analog_count" >= 0 and "quote_searches"."fapi_matched_count" >= 0);