CREATE TABLE "price_import_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"source_id" uuid NOT NULL,
	"file_id" uuid,
	"mapping" jsonb NOT NULL,
	"parser_version" text NOT NULL,
	"row_count" integer NOT NULL,
	"error_count" integer DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'preview' NOT NULL,
	"activated_at" timestamp with time zone,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "price_import_versions_status_check" CHECK ("price_import_versions"."status" in ('preview', 'active', 'archived')),
	CONSTRAINT "price_import_versions_row_count_check" CHECK ("price_import_versions"."row_count" >= 0),
	CONSTRAINT "price_import_versions_error_count_check" CHECK ("price_import_versions"."error_count" >= 0)
);
--> statement-breakpoint
CREATE TABLE "price_imported_offers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"version_id" uuid NOT NULL,
	"brand" text NOT NULL,
	"article" text NOT NULL,
	"price_kopecks" bigint NOT NULL,
	"currency" char(3) DEFAULT 'RUB' NOT NULL,
	"delivery_days" integer,
	"quantity" integer,
	"raw" jsonb,
	CONSTRAINT "price_imported_offers_price_check" CHECK ("price_imported_offers"."price_kopecks" >= 0),
	CONSTRAINT "price_imported_offers_currency_check" CHECK (length("price_imported_offers"."currency") = 3),
	CONSTRAINT "price_imported_offers_delivery_check" CHECK ("price_imported_offers"."delivery_days" is null or "price_imported_offers"."delivery_days" >= 0),
	CONSTRAINT "price_imported_offers_quantity_check" CHECK ("price_imported_offers"."quantity" is null or "price_imported_offers"."quantity" >= 0),
	CONSTRAINT "price_imported_offers_article_check" CHECK (length(btrim("price_imported_offers"."article")) > 0)
);
--> statement-breakpoint
CREATE TABLE "price_received_files" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"source_id" uuid NOT NULL,
	"filename" text NOT NULL,
	"size_bytes" integer NOT NULL,
	"sha256" text NOT NULL,
	"storage_key" text NOT NULL,
	"kind" text DEFAULT 'manual' NOT NULL,
	"status" text DEFAULT 'received' NOT NULL,
	"error_message" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "price_received_files_kind_check" CHECK ("price_received_files"."kind" in ('manual', 'url')),
	CONSTRAINT "price_received_files_status_check" CHECK ("price_received_files"."status" in ('received', 'parsed', 'error')),
	CONSTRAINT "price_received_files_size_check" CHECK ("price_received_files"."size_bytes" > 0),
	CONSTRAINT "price_received_files_sha256_check" CHECK ("price_received_files"."sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "price_received_files_filename_check" CHECK (length(btrim("price_received_files"."filename")) between 1 and 255)
);
--> statement-breakpoint
CREATE TABLE "supplier_price_sources" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"supplier_id" text NOT NULL,
	"name" text NOT NULL,
	"kind" text DEFAULT 'manual' NOT NULL,
	"url" text,
	"enabled" boolean DEFAULT true NOT NULL,
	"mapping" jsonb,
	"active_version_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "supplier_price_sources_supplier_id_check" CHECK (supplier_id in ('rossko', 'voskhod', 'unicon', 'forum', 'atrust', 'tiss', 'megaros', 'armtek')),
	CONSTRAINT "supplier_price_sources_kind_check" CHECK ("supplier_price_sources"."kind" in ('manual', 'url')),
	CONSTRAINT "supplier_price_sources_name_check" CHECK (length(btrim("supplier_price_sources"."name")) between 1 and 200),
	CONSTRAINT "supplier_price_sources_url_check" CHECK ("supplier_price_sources"."kind" <> 'url' or ("supplier_price_sources"."url" is not null and "supplier_price_sources"."url" ~ '^https://')),
	CONSTRAINT "supplier_price_sources_manual_url_check" CHECK ("supplier_price_sources"."kind" <> 'manual' or "supplier_price_sources"."url" is null)
);
--> statement-breakpoint
ALTER TABLE "price_import_versions" ADD CONSTRAINT "price_import_versions_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "price_import_versions" ADD CONSTRAINT "price_import_versions_source_id_supplier_price_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."supplier_price_sources"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "price_import_versions" ADD CONSTRAINT "price_import_versions_file_id_price_received_files_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."price_received_files"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "price_import_versions" ADD CONSTRAINT "price_import_versions_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "price_imported_offers" ADD CONSTRAINT "price_imported_offers_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "price_imported_offers" ADD CONSTRAINT "price_imported_offers_version_id_price_import_versions_id_fk" FOREIGN KEY ("version_id") REFERENCES "public"."price_import_versions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "price_received_files" ADD CONSTRAINT "price_received_files_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "price_received_files" ADD CONSTRAINT "price_received_files_source_id_supplier_price_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."supplier_price_sources"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_price_sources" ADD CONSTRAINT "supplier_price_sources_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "price_import_versions_company_source_idx" ON "price_import_versions" USING btree ("company_id","source_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "price_import_versions_one_active_uq" ON "price_import_versions" USING btree ("source_id") WHERE "price_import_versions"."status" = 'active';--> statement-breakpoint
CREATE INDEX "price_imported_offers_version_idx" ON "price_imported_offers" USING btree ("version_id");--> statement-breakpoint
CREATE INDEX "price_imported_offers_company_article_idx" ON "price_imported_offers" USING btree ("company_id","article");--> statement-breakpoint
CREATE INDEX "price_received_files_company_source_idx" ON "price_received_files" USING btree ("company_id","source_id");--> statement-breakpoint
CREATE INDEX "price_received_files_source_created_idx" ON "price_received_files" USING btree ("source_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "supplier_price_sources_company_supplier_name_uq" ON "supplier_price_sources" USING btree ("company_id","supplier_id","name");--> statement-breakpoint
CREATE INDEX "supplier_price_sources_company_supplier_idx" ON "supplier_price_sources" USING btree ("company_id","supplier_id");