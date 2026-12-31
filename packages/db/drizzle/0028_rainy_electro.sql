ALTER TABLE "avito_photo_cache" DROP CONSTRAINT "avito_photo_cache_found_check";--> statement-breakpoint
ALTER TABLE "avito_photo_cache" ADD COLUMN "source_domain" text;--> statement-breakpoint
ALTER TABLE "avito_photo_cache" ADD COLUMN "trust" text;--> statement-breakpoint
ALTER TABLE "avito_photo_cache" ADD COLUMN "reason" text;--> statement-breakpoint
ALTER TABLE "avito_photo_cache" ADD CONSTRAINT "avito_photo_cache_source_domain_check" CHECK ("avito_photo_cache"."source_domain" is null or length(btrim("avito_photo_cache"."source_domain")) between 1 and 253);--> statement-breakpoint
ALTER TABLE "avito_photo_cache" ADD CONSTRAINT "avito_photo_cache_trust_check" CHECK ("avito_photo_cache"."trust" is null or "avito_photo_cache"."trust" in ('manufacturer', 'supplier', 'external'));--> statement-breakpoint
ALTER TABLE "avito_photo_cache" ADD CONSTRAINT "avito_photo_cache_reason_check" CHECK ("avito_photo_cache"."reason" is null or length("avito_photo_cache"."reason") between 1 and 500);--> statement-breakpoint
-- Backfill существующих строк до добавления нового found-check:
-- source_domain из host source_url (или unknown), trust по source, reason для not_found.
UPDATE "avito_photo_cache"
SET "source_domain" = left(
      CASE WHEN "source_url" LIKE 'http%://%'
           THEN split_part(split_part("source_url", '://', 2), '/', 1)
           ELSE 'unknown' END, 253),
    "trust" = CASE WHEN "source" LIKE 'supplier:%' THEN 'supplier' ELSE 'external' END
WHERE "status" = 'found' AND ("source_domain" IS NULL OR "trust" IS NULL);--> statement-breakpoint
UPDATE "avito_photo_cache"
SET "reason" = COALESCE("reason", 'legacy_not_found')
WHERE "status" = 'not_found' AND "reason" IS NULL;--> statement-breakpoint
ALTER TABLE "avito_photo_cache" ADD CONSTRAINT "avito_photo_cache_found_check" CHECK (("avito_photo_cache"."status" = 'found' and "avito_photo_cache"."sha256" is not null and "avito_photo_cache"."source" is not null and "avito_photo_cache"."source_domain" is not null and "avito_photo_cache"."trust" is not null) or ("avito_photo_cache"."status" = 'not_found' and "avito_photo_cache"."sha256" is null and "avito_photo_cache"."storage_key" is null and "avito_photo_cache"."bytes" is null and "avito_photo_cache"."source" is null and "avito_photo_cache"."source_domain" is null and "avito_photo_cache"."trust" is null));