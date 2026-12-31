CREATE TABLE "avito_ad_ids" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"profile_id" uuid NOT NULL,
	"product_key" text NOT NULL,
	"ad_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "avito_ad_ids_product_key_check" CHECK (length("avito_ad_ids"."product_key") between 1 and 1000),
	CONSTRAINT "avito_ad_ids_ad_id_check" CHECK ("avito_ad_ids"."ad_id" ~ '^[a-zA-Z0-9_-]{1,64}$')
);
--> statement-breakpoint
CREATE TABLE "avito_export_profiles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"name" text NOT NULL,
	"format" text NOT NULL,
	"base_profile_id" uuid,
	"definition" jsonb NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"active_generation_id" uuid,
	"enabled" boolean DEFAULT false NOT NULL,
	"create_request_id" text NOT NULL,
	"create_request_hash" text NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "avito_export_profiles_format_check" CHECK ("avito_export_profiles"."format" in ('ads', 'stock')),
	CONSTRAINT "avito_export_profiles_base_check" CHECK (("avito_export_profiles"."format" = 'ads' and "avito_export_profiles"."base_profile_id" is null) or ("avito_export_profiles"."format" = 'stock' and "avito_export_profiles"."base_profile_id" is not null)),
	CONSTRAINT "avito_export_profiles_name_check" CHECK (length(btrim("avito_export_profiles"."name")) between 1 and 200),
	CONSTRAINT "avito_export_profiles_version_check" CHECK ("avito_export_profiles"."version" >= 1),
	CONSTRAINT "avito_export_profiles_request_hash_check" CHECK ("avito_export_profiles"."create_request_hash" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "avito_feed_tokens" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"profile_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"token_version" integer DEFAULT 1 NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "avito_feed_tokens_token_hash_check" CHECK ("avito_feed_tokens"."token_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "avito_feed_tokens_version_check" CHECK ("avito_feed_tokens"."token_version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "avito_generations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"profile_id" uuid NOT NULL,
	"profile_version" integer NOT NULL,
	"format" text NOT NULL,
	"request_id" text NOT NULL,
	"request_hash" text NOT NULL,
	"status" text DEFAULT 'candidate' NOT NULL,
	"snapshot" jsonb NOT NULL,
	"xml_sha256" text,
	"xml_size_bytes" bigint,
	"xml_storage_key" text,
	"manifest" jsonb,
	"report" jsonb,
	"preview" jsonb,
	"guards" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"failure_message" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	"activated_at" timestamp with time zone,
	CONSTRAINT "avito_generations_format_check" CHECK ("avito_generations"."format" in ('ads', 'stock')),
	CONSTRAINT "avito_generations_status_check" CHECK ("avito_generations"."status" in ('candidate', 'active', 'archived', 'failed')),
	CONSTRAINT "avito_generations_xml_sha256_check" CHECK ("avito_generations"."xml_sha256" is null or "avito_generations"."xml_sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "avito_generations_xml_size_check" CHECK ("avito_generations"."xml_size_bytes" is null or "avito_generations"."xml_size_bytes" > 0),
	CONSTRAINT "avito_generations_request_hash_check" CHECK ("avito_generations"."request_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "avito_generations_profile_version_check" CHECK ("avito_generations"."profile_version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "avito_profile_sources" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"profile_id" uuid NOT NULL,
	"source_id" uuid NOT NULL,
	"warehouse_ids" text[] DEFAULT '{}'::text[] NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "avito_ad_ids" ADD CONSTRAINT "avito_ad_ids_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "avito_ad_ids" ADD CONSTRAINT "avito_ad_ids_profile_id_avito_export_profiles_id_fk" FOREIGN KEY ("profile_id") REFERENCES "public"."avito_export_profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "avito_export_profiles" ADD CONSTRAINT "avito_export_profiles_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "avito_export_profiles" ADD CONSTRAINT "avito_export_profiles_base_profile_id_avito_export_profiles_id_fk" FOREIGN KEY ("base_profile_id") REFERENCES "public"."avito_export_profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "avito_export_profiles" ADD CONSTRAINT "avito_export_profiles_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "avito_feed_tokens" ADD CONSTRAINT "avito_feed_tokens_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "avito_feed_tokens" ADD CONSTRAINT "avito_feed_tokens_profile_id_avito_export_profiles_id_fk" FOREIGN KEY ("profile_id") REFERENCES "public"."avito_export_profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "avito_feed_tokens" ADD CONSTRAINT "avito_feed_tokens_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "avito_generations" ADD CONSTRAINT "avito_generations_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "avito_generations" ADD CONSTRAINT "avito_generations_profile_id_avito_export_profiles_id_fk" FOREIGN KEY ("profile_id") REFERENCES "public"."avito_export_profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "avito_generations" ADD CONSTRAINT "avito_generations_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "avito_profile_sources" ADD CONSTRAINT "avito_profile_sources_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "avito_profile_sources" ADD CONSTRAINT "avito_profile_sources_profile_id_avito_export_profiles_id_fk" FOREIGN KEY ("profile_id") REFERENCES "public"."avito_export_profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "avito_profile_sources" ADD CONSTRAINT "avito_profile_sources_source_id_supplier_price_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."supplier_price_sources"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "avito_ad_ids_profile_product_uq" ON "avito_ad_ids" USING btree ("profile_id","product_key");--> statement-breakpoint
CREATE UNIQUE INDEX "avito_ad_ids_profile_ad_uq" ON "avito_ad_ids" USING btree ("profile_id","ad_id");--> statement-breakpoint
CREATE INDEX "avito_ad_ids_company_profile_idx" ON "avito_ad_ids" USING btree ("company_id","profile_id");--> statement-breakpoint
CREATE UNIQUE INDEX "avito_export_profiles_company_name_uq" ON "avito_export_profiles" USING btree ("company_id","name");--> statement-breakpoint
CREATE UNIQUE INDEX "avito_export_profiles_company_request_uq" ON "avito_export_profiles" USING btree ("company_id","create_request_id");--> statement-breakpoint
CREATE INDEX "avito_export_profiles_company_created_idx" ON "avito_export_profiles" USING btree ("company_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "avito_feed_tokens_token_hash_uq" ON "avito_feed_tokens" USING btree ("token_hash");--> statement-breakpoint
CREATE UNIQUE INDEX "avito_feed_tokens_profile_version_uq" ON "avito_feed_tokens" USING btree ("profile_id","token_version");--> statement-breakpoint
CREATE UNIQUE INDEX "avito_feed_tokens_one_enabled_uq" ON "avito_feed_tokens" USING btree ("profile_id") WHERE "avito_feed_tokens"."enabled";--> statement-breakpoint
CREATE UNIQUE INDEX "avito_generations_profile_request_uq" ON "avito_generations" USING btree ("profile_id","request_id");--> statement-breakpoint
CREATE UNIQUE INDEX "avito_generations_one_active_uq" ON "avito_generations" USING btree ("profile_id") WHERE "avito_generations"."status" = 'active';--> statement-breakpoint
CREATE INDEX "avito_generations_company_profile_created_idx" ON "avito_generations" USING btree ("company_id","profile_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "avito_profile_sources_profile_source_uq" ON "avito_profile_sources" USING btree ("profile_id","source_id");--> statement-breakpoint
CREATE INDEX "avito_profile_sources_source_idx" ON "avito_profile_sources" USING btree ("source_id");--> statement-breakpoint
CREATE INDEX "avito_profile_sources_company_profile_idx" ON "avito_profile_sources" USING btree ("company_id","profile_id");