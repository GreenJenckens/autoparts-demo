CREATE TABLE "accounting_exchange_packages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"request_id" text NOT NULL,
	"request_hash" text NOT NULL,
	"content_hash" text NOT NULL,
	"event_count" integer NOT NULL,
	"period_from" date NOT NULL,
	"period_to" date NOT NULL,
	"snapshot" jsonb NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "accounting_exchange_packages_request_hash_check" CHECK ("accounting_exchange_packages"."request_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "accounting_exchange_packages_content_hash_check" CHECK ("accounting_exchange_packages"."content_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "accounting_exchange_packages_event_count_check" CHECK ("accounting_exchange_packages"."event_count" >= 0),
	CONSTRAINT "accounting_exchange_packages_period_check" CHECK ("accounting_exchange_packages"."period_from" <= "accounting_exchange_packages"."period_to")
);
--> statement-breakpoint
CREATE TABLE "accounting_exchange_settings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"revision" integer DEFAULT 0 NOT NULL,
	"definition" jsonb NOT NULL,
	"status" text DEFAULT 'not_connected' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "accounting_exchange_settings_revision_check" CHECK ("accounting_exchange_settings"."revision" >= 0),
	CONSTRAINT "accounting_exchange_settings_status_check" CHECK ("accounting_exchange_settings"."status" = 'not_connected')
);
--> statement-breakpoint
ALTER TABLE "accounting_exchange_packages" ADD CONSTRAINT "accounting_exchange_packages_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "accounting_exchange_packages" ADD CONSTRAINT "accounting_exchange_packages_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "accounting_exchange_settings" ADD CONSTRAINT "accounting_exchange_settings_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "accounting_exchange_packages_company_request_uq" ON "accounting_exchange_packages" USING btree ("company_id","request_id");--> statement-breakpoint
CREATE INDEX "accounting_exchange_packages_company_created_idx" ON "accounting_exchange_packages" USING btree ("company_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "accounting_exchange_settings_company_uq" ON "accounting_exchange_settings" USING btree ("company_id");