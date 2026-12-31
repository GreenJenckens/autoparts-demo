CREATE TABLE "site_order_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"order_id" uuid NOT NULL,
	"brand" text NOT NULL,
	"article" text NOT NULL,
	"name" text NOT NULL,
	"price_kopecks" integer NOT NULL,
	"quantity" integer NOT NULL,
	"delivery_days" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "site_order_items_price_check" CHECK ("site_order_items"."price_kopecks" >= 0),
	CONSTRAINT "site_order_items_quantity_check" CHECK ("site_order_items"."quantity" between 1 and 99),
	CONSTRAINT "site_order_items_delivery_check" CHECK ("site_order_items"."delivery_days" >= 0),
	CONSTRAINT "site_order_items_brand_check" CHECK (length(btrim("site_order_items"."brand")) between 1 and 120),
	CONSTRAINT "site_order_items_article_check" CHECK (length(btrim("site_order_items"."article")) between 1 and 240)
);
--> statement-breakpoint
CREATE TABLE "site_orders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"number" text NOT NULL,
	"status" text DEFAULT 'new' NOT NULL,
	"total_kopecks" integer NOT NULL,
	"customer_name" text NOT NULL,
	"phone" text NOT NULL,
	"email" text NOT NULL,
	"delivery_method" text NOT NULL,
	"address" text,
	"comment" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "site_orders_status_check" CHECK ("site_orders"."status" in ('new', 'confirmed', 'processing', 'ready', 'completed', 'cancelled')),
	CONSTRAINT "site_orders_total_check" CHECK ("site_orders"."total_kopecks" >= 0),
	CONSTRAINT "site_orders_delivery_check" CHECK ("site_orders"."delivery_method" in ('pickup', 'delivery')),
	CONSTRAINT "site_orders_name_check" CHECK (length(btrim("site_orders"."customer_name")) between 1 and 200),
	CONSTRAINT "site_orders_phone_check" CHECK (length(btrim("site_orders"."phone")) between 5 and 40),
	CONSTRAINT "site_orders_email_check" CHECK (length(btrim("site_orders"."email")) between 3 and 320),
	CONSTRAINT "site_orders_number_check" CHECK (length(btrim("site_orders"."number")) between 3 and 40)
);
--> statement-breakpoint
ALTER TABLE "site_order_items" ADD CONSTRAINT "site_order_items_order_id_site_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."site_orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "site_orders" ADD CONSTRAINT "site_orders_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "site_orders" ADD CONSTRAINT "site_orders_customer_id_site_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."site_customers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "site_order_items_order_idx" ON "site_order_items" USING btree ("order_id");--> statement-breakpoint
CREATE UNIQUE INDEX "site_orders_company_number_uq" ON "site_orders" USING btree ("company_id","number");--> statement-breakpoint
CREATE INDEX "site_orders_customer_created_idx" ON "site_orders" USING btree ("customer_id","created_at");