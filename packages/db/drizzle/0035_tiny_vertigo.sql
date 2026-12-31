CREATE TABLE "site_payments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"provider" text DEFAULT 'alfa' NOT NULL,
	"provider_order_id" text,
	"order_number" text NOT NULL,
	"amount_kopecks" bigint NOT NULL,
	"status" text DEFAULT 'created' NOT NULL,
	"form_url" text,
	"last_error" text,
	"paid_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "site_payments_status_check" CHECK ("site_payments"."status" in ('created', 'paid', 'failed', 'refunded', 'cancelled')),
	CONSTRAINT "site_payments_amount_check" CHECK ("site_payments"."amount_kopecks" > 0)
);
--> statement-breakpoint
ALTER TABLE "site_payments" ADD CONSTRAINT "site_payments_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "site_payments" ADD CONSTRAINT "site_payments_order_id_site_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."site_orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "site_payments_order_idx" ON "site_payments" USING btree ("order_id");--> statement-breakpoint
CREATE INDEX "site_payments_provider_order_idx" ON "site_payments" USING btree ("provider","provider_order_id");