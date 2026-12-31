CREATE TABLE "supplier_order_contacts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"name" text NOT NULL,
	"phone" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "supplier_order_contacts_name_check" CHECK (length(btrim("supplier_order_contacts"."name")) > 0),
	CONSTRAINT "supplier_order_contacts_phone_check" CHECK (length(btrim("supplier_order_contacts"."phone")) > 0)
);
--> statement-breakpoint
ALTER TABLE "supplier_order_items" ADD COLUMN "brand" text;--> statement-breakpoint
ALTER TABLE "supplier_order_items" ADD COLUMN "article" text;--> statement-breakpoint
ALTER TABLE "supplier_order_items" ADD COLUMN "unit_price_kopecks" bigint;--> statement-breakpoint
ALTER TABLE "supplier_order_items" ADD COLUMN "warehouse_id" text;--> statement-breakpoint
ALTER TABLE "supplier_order_items" ADD COLUMN "comment" text;--> statement-breakpoint
ALTER TABLE "supplier_orders" ADD COLUMN "params" jsonb;--> statement-breakpoint
ALTER TABLE "supplier_orders" ADD COLUMN "currency" text DEFAULT 'RUB' NOT NULL;--> statement-breakpoint
ALTER TABLE "supplier_orders" ADD COLUMN "total_kopecks" bigint;--> statement-breakpoint
ALTER TABLE "supplier_orders" ADD COLUMN "contact_name" text;--> statement-breakpoint
ALTER TABLE "supplier_orders" ADD COLUMN "contact_phone" text;--> statement-breakpoint
ALTER TABLE "supplier_orders" ADD COLUMN "payment_method_id" text;--> statement-breakpoint
ALTER TABLE "supplier_orders" ADD COLUMN "delivery_method_id" text;--> statement-breakpoint
ALTER TABLE "supplier_orders" ADD COLUMN "address_id" text;--> statement-breakpoint
ALTER TABLE "supplier_orders" ADD COLUMN "organization_id" text;--> statement-breakpoint
ALTER TABLE "supplier_orders" ADD COLUMN "partial_delivery" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "supplier_orders" ADD COLUMN "comment" text;--> statement-breakpoint
ALTER TABLE "supplier_orders" ADD COLUMN "check_status" text;--> statement-breakpoint
ALTER TABLE "supplier_orders" ADD COLUMN "checked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "supplier_order_contacts" ADD CONSTRAINT "supplier_order_contacts_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_order_contacts" ADD CONSTRAINT "supplier_order_contacts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "supplier_order_contacts_company_user_uq" ON "supplier_order_contacts" USING btree ("company_id","user_id");--> statement-breakpoint
ALTER TABLE "supplier_order_items" ADD CONSTRAINT "supplier_order_items_unit_price_check" CHECK ("supplier_order_items"."unit_price_kopecks" is null or "supplier_order_items"."unit_price_kopecks" >= 0);--> statement-breakpoint
ALTER TABLE "supplier_orders" ADD CONSTRAINT "supplier_orders_check_status_check" CHECK ("supplier_orders"."check_status" is null or "supplier_orders"."check_status" in ('not_checked', 'ok', 'failed', 'unsupported'));--> statement-breakpoint
ALTER TABLE "supplier_orders" ADD CONSTRAINT "supplier_orders_total_check" CHECK ("supplier_orders"."total_kopecks" is null or "supplier_orders"."total_kopecks" >= 0);