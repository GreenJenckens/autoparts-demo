CREATE TABLE "site_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"customer_id" uuid,
	"name" text NOT NULL,
	"phone" text NOT NULL,
	"email" text,
	"vehicle" text,
	"part" text NOT NULL,
	"comment" text,
	"status" text DEFAULT 'new' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "site_requests_status_check" CHECK ("site_requests"."status" in ('new', 'in_progress', 'done', 'cancelled')),
	CONSTRAINT "site_requests_name_check" CHECK (length(btrim("site_requests"."name")) between 1 and 200),
	CONSTRAINT "site_requests_phone_check" CHECK (length(btrim("site_requests"."phone")) between 5 and 40),
	CONSTRAINT "site_requests_part_check" CHECK (length(btrim("site_requests"."part")) between 2 and 500)
);
--> statement-breakpoint
ALTER TABLE "site_requests" ADD CONSTRAINT "site_requests_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "site_requests" ADD CONSTRAINT "site_requests_customer_id_site_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."site_customers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "site_requests_company_created_idx" ON "site_requests" USING btree ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "site_requests_company_status_idx" ON "site_requests" USING btree ("company_id","status");