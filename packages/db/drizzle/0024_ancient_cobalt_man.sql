ALTER TABLE "supplier_price_sources" ADD COLUMN "channel" text DEFAULT 'manual' NOT NULL;--> statement-breakpoint
ALTER TABLE "supplier_price_sources" ADD COLUMN "automatic_import" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "supplier_price_sources" ADD COLUMN "mail_senders" jsonb;--> statement-breakpoint
ALTER TABLE "supplier_price_sources" ADD COLUMN "mail_subject_filter" text;--> statement-breakpoint
ALTER TABLE "supplier_price_sources" ADD COLUMN "mail_filename_filter" text;--> statement-breakpoint
ALTER TABLE "supplier_price_sources" ADD COLUMN "last_mail_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "supplier_price_sources_channel_idx" ON "supplier_price_sources" USING btree ("channel");--> statement-breakpoint
ALTER TABLE "supplier_price_sources" ADD CONSTRAINT "supplier_price_sources_channel_check" CHECK ("supplier_price_sources"."channel" in ('manual', 'url', 'mail'));--> statement-breakpoint
ALTER TABLE "supplier_price_sources" ADD CONSTRAINT "supplier_price_sources_mail_senders_check" CHECK ("supplier_price_sources"."mail_senders" is null or jsonb_typeof("supplier_price_sources"."mail_senders") = 'array');--> statement-breakpoint
-- Перенос текущих фильтров единственного ящика на source ROSSKO (старая модель:
-- один ящик на компанию). Если source_id ящика не задан — берём enabled ROSSKO.
UPDATE "supplier_price_sources" AS s
SET "channel" = 'mail',
    "automatic_import" = true,
    "mail_senders" = COALESCE(
      (SELECT m."sender_filters" FROM "price_mailboxes" m
       WHERE m."enabled" = true
       ORDER BY m."updated_at" DESC NULLS LAST LIMIT 1),
      '["fixture-418@example.test"]'::jsonb
    ),
    "mail_subject_filter" = COALESCE(
      (SELECT m."subject_filter" FROM "price_mailboxes" m
       WHERE m."enabled" = true
       ORDER BY m."updated_at" DESC NULLS LAST LIMIT 1),
      '*ПРАЙС*'
    ),
    "mail_filename_filter" = COALESCE(
      (SELECT m."filename_filter" FROM "price_mailboxes" m
       WHERE m."enabled" = true
       ORDER BY m."updated_at" DESC NULLS LAST LIMIT 1),
      '*'
    ),
    "last_mail_at" = (
      SELECT m."last_checked_at" FROM "price_mailboxes" m
      WHERE m."enabled" = true
      ORDER BY m."updated_at" DESC NULLS LAST LIMIT 1
    )
WHERE s."id" = COALESCE(
  (SELECT m."source_id" FROM "price_mailboxes" m
   WHERE m."source_id" IS NOT NULL
   ORDER BY m."enabled" DESC, m."updated_at" DESC NULLS LAST LIMIT 1),
  (SELECT src."id" FROM "supplier_price_sources" src
   WHERE src."supplier_id" = 'rossko' AND src."enabled" = true
   ORDER BY src."created_at" ASC LIMIT 1)
);
