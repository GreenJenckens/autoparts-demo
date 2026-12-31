CREATE TABLE "supplier_connections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"supplier_id" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"settings" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "supplier_connections_supplier_id_check" CHECK ("supplier_connections"."supplier_id" in ('rossko', 'voskhod', 'unicon', 'forum', 'atrust', 'tiss', 'megaros'))
);
--> statement-breakpoint
CREATE TABLE "supplier_routes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"supplier_id" text NOT NULL,
	"name" text NOT NULL,
	"delivery_days_min" integer NOT NULL,
	"delivery_days_max" integer NOT NULL,
	"cutoff_time" time,
	"priority" integer DEFAULT 0 NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "supplier_routes_supplier_id_check" CHECK ("supplier_routes"."supplier_id" in ('rossko', 'voskhod', 'unicon', 'forum', 'atrust', 'tiss', 'megaros')),
	CONSTRAINT "supplier_routes_delivery_days_check" CHECK ("supplier_routes"."delivery_days_min" >= 0 and "supplier_routes"."delivery_days_max" >= "supplier_routes"."delivery_days_min"),
	CONSTRAINT "supplier_routes_name_not_empty_check" CHECK (length(btrim("supplier_routes"."name")) > 0)
);
--> statement-breakpoint
CREATE TABLE "price_profiles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"name" text NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"markup_bp" integer NOT NULL,
	"fixed_kopecks" bigint DEFAULT 0 NOT NULL,
	"rounding" text NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "price_profiles_rounding_check" CHECK ("price_profiles"."rounding" in ('none', 'up_1', 'up_10', 'up_100')),
	CONSTRAINT "price_profiles_name_not_empty_check" CHECK (length(btrim("price_profiles"."name")) > 0),
	CONSTRAINT "price_profiles_markup_bp_check" CHECK ("price_profiles"."markup_bp" >= -10000),
	CONSTRAINT "price_profiles_fixed_kopecks_check" CHECK ("price_profiles"."fixed_kopecks" >= 0),
	CONSTRAINT "price_profiles_version_check" CHECK ("price_profiles"."version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "price_profile_history" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"profile_id" uuid NOT NULL,
	"actor_user_id" uuid,
	"before" jsonb,
	"after" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "quote_offers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"search_id" uuid NOT NULL,
	"supplier_id" text NOT NULL,
	"brand" text NOT NULL,
	"article" text NOT NULL,
	"name" text NOT NULL,
	"purchase_price_kopecks" bigint NOT NULL,
	"quantity" integer NOT NULL,
	"delivery_days" integer NOT NULL,
	"is_original" boolean NOT NULL,
	"raw" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "quote_offers_supplier_id_check" CHECK ("quote_offers"."supplier_id" in ('rossko', 'voskhod', 'unicon', 'forum', 'atrust', 'tiss', 'megaros')),
	CONSTRAINT "quote_offers_purchase_price_check" CHECK ("quote_offers"."purchase_price_kopecks" >= 0),
	CONSTRAINT "quote_offers_quantity_check" CHECK ("quote_offers"."quantity" >= 0),
	CONSTRAINT "quote_offers_delivery_days_check" CHECK ("quote_offers"."delivery_days" >= 0)
);
--> statement-breakpoint
CREATE TABLE "quote_searches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"article" text NOT NULL,
	"brand" text,
	"exact_only" boolean DEFAULT true NOT NULL,
	"status" text NOT NULL,
	"request_id" text NOT NULL,
	"profile_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	CONSTRAINT "quote_searches_status_check" CHECK ("quote_searches"."status" in ('completed', 'partial', 'failed')),
	CONSTRAINT "quote_searches_article_not_empty_check" CHECK (length(btrim("quote_searches"."article")) > 0)
);
--> statement-breakpoint
CREATE TABLE "quote_sources" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"search_id" uuid NOT NULL,
	"supplier_id" text NOT NULL,
	"status" text NOT NULL,
	"error_code" text,
	"error_message" text,
	"offer_count" integer DEFAULT 0 NOT NULL,
	"duration_ms" integer DEFAULT 0 NOT NULL,
	"fetched_at" timestamp with time zone,
	CONSTRAINT "quote_sources_supplier_id_check" CHECK ("quote_sources"."supplier_id" in ('rossko', 'voskhod', 'unicon', 'forum', 'atrust', 'tiss', 'megaros')),
	CONSTRAINT "quote_sources_status_check" CHECK ("quote_sources"."status" in ('ready', 'blocked_external', 'error')),
	CONSTRAINT "quote_sources_offer_count_check" CHECK ("quote_sources"."offer_count" >= 0),
	CONSTRAINT "quote_sources_duration_ms_check" CHECK ("quote_sources"."duration_ms" >= 0 and "quote_sources"."duration_ms" <= 120000)
);
--> statement-breakpoint
CREATE TABLE "fapi_cache" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"article_key" text NOT NULL,
	"brand" text,
	"payload" jsonb NOT NULL,
	"credits_spent" integer DEFAULT 0 NOT NULL,
	"fetched_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "fapi_credit_ledger" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"request_id" text NOT NULL,
	"article_key" text NOT NULL,
	"credits" integer NOT NULL,
	"balance_after" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "supplier_connections" ADD CONSTRAINT "supplier_connections_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_routes" ADD CONSTRAINT "supplier_routes_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "price_profiles" ADD CONSTRAINT "price_profiles_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "price_profile_history" ADD CONSTRAINT "price_profile_history_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "price_profile_history" ADD CONSTRAINT "price_profile_history_profile_id_price_profiles_id_fk" FOREIGN KEY ("profile_id") REFERENCES "public"."price_profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "price_profile_history" ADD CONSTRAINT "price_profile_history_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quote_offers" ADD CONSTRAINT "quote_offers_search_id_quote_searches_id_fk" FOREIGN KEY ("search_id") REFERENCES "public"."quote_searches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quote_searches" ADD CONSTRAINT "quote_searches_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quote_searches" ADD CONSTRAINT "quote_searches_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quote_searches" ADD CONSTRAINT "quote_searches_profile_id_price_profiles_id_fk" FOREIGN KEY ("profile_id") REFERENCES "public"."price_profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quote_sources" ADD CONSTRAINT "quote_sources_search_id_quote_searches_id_fk" FOREIGN KEY ("search_id") REFERENCES "public"."quote_searches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fapi_cache" ADD CONSTRAINT "fapi_cache_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fapi_credit_ledger" ADD CONSTRAINT "fapi_credit_ledger_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "supplier_connections_company_supplier_uq" ON "supplier_connections" USING btree ("company_id","supplier_id");--> statement-breakpoint
CREATE INDEX "supplier_connections_company_idx" ON "supplier_connections" USING btree ("company_id");--> statement-breakpoint
CREATE INDEX "supplier_routes_company_supplier_idx" ON "supplier_routes" USING btree ("company_id","supplier_id");--> statement-breakpoint
CREATE INDEX "price_profiles_company_idx" ON "price_profiles" USING btree ("company_id");--> statement-breakpoint
CREATE UNIQUE INDEX "price_profiles_default_uq" ON "price_profiles" USING btree ("company_id") WHERE "price_profiles"."is_default";--> statement-breakpoint
CREATE INDEX "price_profile_history_profile_idx" ON "price_profile_history" USING btree ("profile_id","created_at");--> statement-breakpoint
CREATE INDEX "quote_offers_search_idx" ON "quote_offers" USING btree ("search_id");--> statement-breakpoint
CREATE INDEX "quote_offers_search_supplier_idx" ON "quote_offers" USING btree ("search_id","supplier_id");--> statement-breakpoint
CREATE UNIQUE INDEX "quote_searches_company_request_uq" ON "quote_searches" USING btree ("company_id","request_id");--> statement-breakpoint
CREATE INDEX "quote_searches_company_created_idx" ON "quote_searches" USING btree ("company_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "quote_sources_search_supplier_uq" ON "quote_sources" USING btree ("search_id","supplier_id");--> statement-breakpoint
CREATE UNIQUE INDEX "fapi_cache_company_article_uq" ON "fapi_cache" USING btree ("company_id","article_key");--> statement-breakpoint
CREATE INDEX "fapi_cache_expires_idx" ON "fapi_cache" USING btree ("expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "fapi_credit_ledger_company_request_uq" ON "fapi_credit_ledger" USING btree ("company_id","request_id");--> statement-breakpoint
CREATE INDEX "fapi_credit_ledger_company_created_idx" ON "fapi_credit_ledger" USING btree ("company_id","created_at");