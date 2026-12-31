CREATE TABLE "site_customer_vehicles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"input_hash" text NOT NULL,
	"input_label" text NOT NULL,
	"chassis_code" text,
	"make" text NOT NULL,
	"model" text NOT NULL,
	"generation" text DEFAULT '' NOT NULL,
	"body_type" text,
	"years_from" integer,
	"years_to" integer,
	"engine" text,
	"drive" text,
	"transmission" text,
	"confidence" text DEFAULT 'probable' NOT NULL,
	"source_url" text,
	"fapi_make_id" integer,
	"fapi_model_id" integer,
	"fapi_modification_id" integer,
	"label" text NOT NULL,
	"is_primary" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "site_customer_vehicles_kind_check" CHECK ("site_customer_vehicles"."kind" in ('vin', 'frame', 'manual')),
	CONSTRAINT "site_customer_vehicles_confidence_check" CHECK ("site_customer_vehicles"."confidence" in ('decoded', 'verified', 'probable')),
	CONSTRAINT "site_customer_vehicles_years_check" CHECK (("site_customer_vehicles"."years_from" is null or "site_customer_vehicles"."years_from" between 1950 and 2100) and ("site_customer_vehicles"."years_to" is null or "site_customer_vehicles"."years_to" between 1950 and 2100) and ("site_customer_vehicles"."years_from" is null or "site_customer_vehicles"."years_to" is null or "site_customer_vehicles"."years_from" <= "site_customer_vehicles"."years_to")),
	CONSTRAINT "site_customer_vehicles_label_check" CHECK (length(btrim("site_customer_vehicles"."label")) between 1 and 200)
);
--> statement-breakpoint
CREATE TABLE "vehicle_frame_prefixes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"prefix" text NOT NULL,
	"make" text NOT NULL,
	"model" text NOT NULL,
	"generation" text DEFAULT '' NOT NULL,
	"body_type" text,
	"years_from" integer,
	"years_to" integer,
	"engine" text,
	"drive" text,
	"transmission" text,
	"fapi_model_name" text,
	"fapi_generation_code" text,
	"confidence" text DEFAULT 'probable' NOT NULL,
	"source_url" text,
	"notes" text,
	"enabled" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "vehicle_frame_prefixes_prefix_check" CHECK ("vehicle_frame_prefixes"."prefix" ~ '^[A-Z0-9]{2,15}$'),
	CONSTRAINT "vehicle_frame_prefixes_confidence_check" CHECK ("vehicle_frame_prefixes"."confidence" in ('verified', 'probable')),
	CONSTRAINT "vehicle_frame_prefixes_years_check" CHECK (("vehicle_frame_prefixes"."years_from" is null or "vehicle_frame_prefixes"."years_from" between 1950 and 2100) and ("vehicle_frame_prefixes"."years_to" is null or "vehicle_frame_prefixes"."years_to" between 1950 and 2100) and ("vehicle_frame_prefixes"."years_from" is null or "vehicle_frame_prefixes"."years_to" is null or "vehicle_frame_prefixes"."years_from" <= "vehicle_frame_prefixes"."years_to")),
	CONSTRAINT "vehicle_frame_prefixes_make_check" CHECK (length(btrim("vehicle_frame_prefixes"."make")) between 1 and 80),
	CONSTRAINT "vehicle_frame_prefixes_model_check" CHECK (length(btrim("vehicle_frame_prefixes"."model")) between 1 and 120)
);
--> statement-breakpoint
CREATE TABLE "vehicle_vin_cache" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"vin_hash" text NOT NULL,
	"provider" text DEFAULT 'nhtsa' NOT NULL,
	"payload" jsonb NOT NULL,
	"fetched_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "vehicle_vin_cache_hash_check" CHECK ("vehicle_vin_cache"."vin_hash" ~ '^[a-f0-9]{64}$')
);
--> statement-breakpoint
ALTER TABLE "site_customer_vehicles" ADD CONSTRAINT "site_customer_vehicles_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "site_customer_vehicles" ADD CONSTRAINT "site_customer_vehicles_customer_id_site_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."site_customers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vehicle_vin_cache" ADD CONSTRAINT "vehicle_vin_cache_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "site_customer_vehicles_customer_hash_uq" ON "site_customer_vehicles" USING btree ("customer_id","input_hash");--> statement-breakpoint
CREATE INDEX "site_customer_vehicles_customer_idx" ON "site_customer_vehicles" USING btree ("customer_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "vehicle_frame_prefixes_identity_uq" ON "vehicle_frame_prefixes" USING btree ("prefix","make","model","generation");--> statement-breakpoint
CREATE INDEX "vehicle_frame_prefixes_prefix_idx" ON "vehicle_frame_prefixes" USING btree ("prefix");--> statement-breakpoint
CREATE UNIQUE INDEX "vehicle_vin_cache_company_hash_uq" ON "vehicle_vin_cache" USING btree ("company_id","vin_hash");--> statement-breakpoint
CREATE INDEX "vehicle_vin_cache_expires_idx" ON "vehicle_vin_cache" USING btree ("expires_at");