CREATE TABLE "fiscal_settings" (
	"company_id" uuid PRIMARY KEY NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"payment_address" text,
	"company_inn" text,
	"sno" integer,
	"default_vat" text,
	"fiscal_responsibility" text DEFAULT 'unset' NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"last_checked_at" timestamp with time zone,
	"last_check_status" text,
	"last_check_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fiscal_settings_responsibility_check" CHECK ("fiscal_settings"."fiscal_responsibility" in ('unset', 'crm', 'external')),
	CONSTRAINT "fiscal_settings_sno_check" CHECK ("fiscal_settings"."sno" is null or "fiscal_settings"."sno" in (0, 1, 2, 4, 5)),
	CONSTRAINT "fiscal_settings_vat_check" CHECK ("fiscal_settings"."default_vat" is null or "fiscal_settings"."default_vat" in ('no', '0', '5', '7', '10', '20', '22', '105', '107', '110', '120', '122')),
	CONSTRAINT "fiscal_settings_inn_check" CHECK ("fiscal_settings"."company_inn" is null or "fiscal_settings"."company_inn" ~ '^(?:[0-9]{10}|[0-9]{12})$'),
	CONSTRAINT "fiscal_settings_payment_address_check" CHECK ("fiscal_settings"."payment_address" is null or length(btrim("fiscal_settings"."payment_address")) > 0),
	CONSTRAINT "fiscal_settings_check_status_check" CHECK ("fiscal_settings"."last_check_status" is null or "fiscal_settings"."last_check_status" in ('ready', 'error', 'blocked_external')),
	CONSTRAINT "fiscal_settings_version_check" CHECK ("fiscal_settings"."version" >= 1)
);
--> statement-breakpoint
ALTER TABLE "fiscal_receipts" DROP CONSTRAINT "fiscal_receipts_status_check";--> statement-breakpoint
ALTER TABLE "fiscal_receipts" ADD COLUMN "purpose" text;--> statement-breakpoint
ALTER TABLE "fiscal_receipts" ADD COLUMN "preview" jsonb;--> statement-breakpoint
ALTER TABLE "fiscal_receipts" ADD COLUMN "preview_hash" text;--> statement-breakpoint
ALTER TABLE "fiscal_receipts" ADD COLUMN "task_id" text;--> statement-breakpoint
ALTER TABLE "fiscal_receipts" ADD COLUMN "provider_state" text;--> statement-breakpoint
ALTER TABLE "fiscal_receipts" ADD COLUMN "fiscal_data" jsonb;--> statement-breakpoint
ALTER TABLE "fiscal_receipts" ADD COLUMN "request_id" uuid;--> statement-breakpoint
ALTER TABLE "fiscal_receipts" ADD COLUMN "dispatched_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "fiscal_receipts" ADD COLUMN "last_synced_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "fiscal_receipts" ADD COLUMN "error_message" text;--> statement-breakpoint
ALTER TABLE "fiscal_settings" ADD CONSTRAINT "fiscal_settings_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "fiscal_receipts_company_payment_idx" ON "fiscal_receipts" USING btree ("company_id","payment_id");--> statement-breakpoint
CREATE UNIQUE INDEX "fiscal_receipts_company_request_uq" ON "fiscal_receipts" USING btree ("company_id","request_id") WHERE "fiscal_receipts"."request_id" is not null;--> statement-breakpoint
ALTER TABLE "fiscal_receipts" ADD CONSTRAINT "fiscal_receipts_purpose_check" CHECK ("fiscal_receipts"."purpose" is null or "fiscal_receipts"."purpose" in ('payment', 'settlement'));--> statement-breakpoint
ALTER TABLE "fiscal_receipts" ADD CONSTRAINT "fiscal_receipts_status_check" CHECK ("fiscal_receipts"."status" in ('pending', 'queued', 'succeeded', 'failed', 'unknown', 'blocked_external'));