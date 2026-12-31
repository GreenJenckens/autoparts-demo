CREATE TABLE "api_keys" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"name" text NOT NULL,
	"prefix" text NOT NULL,
	"key_hash" text NOT NULL,
	"scopes" text[] NOT NULL,
	"created_by_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_used_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "api_keys_name_not_empty_check" CHECK (length(btrim("api_keys"."name")) > 0),
	CONSTRAINT "api_keys_name_length_check" CHECK (length("api_keys"."name") <= 100),
	CONSTRAINT "api_keys_prefix_not_empty_check" CHECK (length("api_keys"."prefix") > 0),
	CONSTRAINT "api_keys_scopes_not_empty_check" CHECK (array_length("api_keys"."scopes", 1) >= 1)
);
--> statement-breakpoint
ALTER TABLE "companies" ADD COLUMN "legal_form" text DEFAULT 'ooo' NOT NULL;--> statement-breakpoint
ALTER TABLE "companies" ADD COLUMN "full_name" text;--> statement-breakpoint
ALTER TABLE "companies" ADD COLUMN "kpp" text;--> statement-breakpoint
ALTER TABLE "companies" ADD COLUMN "ogrn" text;--> statement-breakpoint
ALTER TABLE "companies" ADD COLUMN "ogrnip" text;--> statement-breakpoint
ALTER TABLE "companies" ADD COLUMN "legal_address" text;--> statement-breakpoint
ALTER TABLE "companies" ADD COLUMN "actual_address" text;--> statement-breakpoint
ALTER TABLE "companies" ADD COLUMN "phone" text;--> statement-breakpoint
ALTER TABLE "companies" ADD COLUMN "email" text;--> statement-breakpoint
ALTER TABLE "companies" ADD COLUMN "website" text;--> statement-breakpoint
ALTER TABLE "companies" ADD COLUMN "bank_name" text;--> statement-breakpoint
ALTER TABLE "companies" ADD COLUMN "bank_bik" text;--> statement-breakpoint
ALTER TABLE "companies" ADD COLUMN "bank_account" text;--> statement-breakpoint
ALTER TABLE "companies" ADD COLUMN "bank_corr_account" text;--> statement-breakpoint
ALTER TABLE "companies" ADD COLUMN "signatory_name" text;--> statement-breakpoint
ALTER TABLE "companies" ADD COLUMN "signatory_title" text;--> statement-breakpoint
ALTER TABLE "companies" ADD COLUMN "timezone" text DEFAULT 'Etc/GMT-6' NOT NULL;--> statement-breakpoint
ALTER TABLE "companies" ADD COLUMN "version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "companies" ADD COLUMN "updated_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "invite_expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "reset_token_hash" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "reset_expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "api_keys" ADD CONSTRAINT "api_keys_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "api_keys" ADD CONSTRAINT "api_keys_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "api_keys_key_hash_uq" ON "api_keys" USING btree ("key_hash");--> statement-breakpoint
CREATE INDEX "api_keys_company_created_idx" ON "api_keys" USING btree ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "audit_log_company_actor_created_idx" ON "audit_log" USING btree ("company_id","actor_user_id","created_at");--> statement-breakpoint
ALTER TABLE "companies" ADD CONSTRAINT "companies_legal_form_check" CHECK ("companies"."legal_form" in ('ooo', 'ip'));--> statement-breakpoint
ALTER TABLE "companies" ADD CONSTRAINT "companies_version_check" CHECK ("companies"."version" >= 1);--> statement-breakpoint
ALTER TABLE "companies" ADD CONSTRAINT "companies_inn_format_check" CHECK ("companies"."inn" is null or "companies"."inn" ~ '^(\d{10}|\d{12})$');--> statement-breakpoint
ALTER TABLE "companies" ADD CONSTRAINT "companies_kpp_format_check" CHECK ("companies"."kpp" is null or "companies"."kpp" ~ '^\d{9}$');--> statement-breakpoint
ALTER TABLE "companies" ADD CONSTRAINT "companies_ogrn_format_check" CHECK ("companies"."ogrn" is null or "companies"."ogrn" ~ '^\d{13}$');--> statement-breakpoint
ALTER TABLE "companies" ADD CONSTRAINT "companies_ogrnip_format_check" CHECK ("companies"."ogrnip" is null or "companies"."ogrnip" ~ '^\d{15}$');--> statement-breakpoint
ALTER TABLE "companies" ADD CONSTRAINT "companies_bank_bik_format_check" CHECK ("companies"."bank_bik" is null or "companies"."bank_bik" ~ '^\d{9}$');--> statement-breakpoint
ALTER TABLE "companies" ADD CONSTRAINT "companies_bank_account_format_check" CHECK ("companies"."bank_account" is null or "companies"."bank_account" ~ '^\d{20}$');--> statement-breakpoint
ALTER TABLE "companies" ADD CONSTRAINT "companies_bank_corr_account_format_check" CHECK ("companies"."bank_corr_account" is null or "companies"."bank_corr_account" ~ '^\d{20}$');--> statement-breakpoint
ALTER TABLE "companies" ADD CONSTRAINT "companies_email_normalized_check" CHECK ("companies"."email" is null or "companies"."email" = lower(btrim("companies"."email")));--> statement-breakpoint
ALTER TABLE "companies" ADD CONSTRAINT "companies_timezone_not_empty_check" CHECK (length(btrim("companies"."timezone")) > 0);--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_invited_invite_check" CHECK ("users"."status" <> 'invited' or ("users"."invite_token_hash" is not null and "users"."invite_expires_at" is not null));--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_reset_pair_check" CHECK (("users"."reset_token_hash" is null) = ("users"."reset_expires_at" is null));