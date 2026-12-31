CREATE TABLE "photo_library_settings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"url" text,
	"last_check_status" text DEFAULT 'not_checked' NOT NULL,
	"last_check_at" timestamp with time zone,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "photo_library_settings_status_check" CHECK ("photo_library_settings"."last_check_status" in ('not_checked', 'connected', 'blocked_external', 'error'))
);
--> statement-breakpoint
ALTER TABLE "integration_secrets" DROP CONSTRAINT "integration_secrets_kind_check";--> statement-breakpoint
ALTER TABLE "photo_library_settings" ADD CONSTRAINT "photo_library_settings_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "photo_library_settings_company_uq" ON "photo_library_settings" USING btree ("company_id");--> statement-breakpoint
ALTER TABLE "integration_secrets" ADD CONSTRAINT "integration_secrets_kind_check" CHECK ("integration_secrets"."kind" in ('supplier', 'terminal', 'fiscal', 'fapi', 'mail', 'photo'));