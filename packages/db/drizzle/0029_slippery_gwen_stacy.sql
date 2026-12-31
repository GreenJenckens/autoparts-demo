CREATE TABLE "site_customer_sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"customer_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ip" text,
	"user_agent" text,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "site_customer_sessions_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "site_customer_tokens" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"customer_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"token_hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "site_customer_tokens_kind_check" CHECK ("site_customer_tokens"."kind" in ('email_verify', 'password_reset'))
);
--> statement-breakpoint
CREATE TABLE "site_customers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"email" text NOT NULL,
	"password_hash" text NOT NULL,
	"first_name" text NOT NULL,
	"last_name" text NOT NULL,
	"phone" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"email_verified_at" timestamp with time zone,
	"consent_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "site_customers_status_check" CHECK ("site_customers"."status" in ('pending', 'active', 'blocked')),
	CONSTRAINT "site_customers_email_check" CHECK (length(btrim("site_customers"."email")) between 3 and 320),
	CONSTRAINT "site_customers_phone_check" CHECK (length(btrim("site_customers"."phone")) between 5 and 40),
	CONSTRAINT "site_customers_name_check" CHECK (length(btrim("site_customers"."first_name")) between 1 and 120),
	CONSTRAINT "site_customers_last_name_check" CHECK (length(btrim("site_customers"."last_name")) between 1 and 120)
);
--> statement-breakpoint
ALTER TABLE "site_customer_sessions" ADD CONSTRAINT "site_customer_sessions_customer_id_site_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."site_customers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "site_customer_tokens" ADD CONSTRAINT "site_customer_tokens_customer_id_site_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."site_customers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "site_customers" ADD CONSTRAINT "site_customers_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "site_customer_sessions_token_uq" ON "site_customer_sessions" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "site_customer_sessions_customer_idx" ON "site_customer_sessions" USING btree ("customer_id");--> statement-breakpoint
CREATE INDEX "site_customer_sessions_expires_idx" ON "site_customer_sessions" USING btree ("expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "site_customer_tokens_hash_uq" ON "site_customer_tokens" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "site_customer_tokens_customer_kind_idx" ON "site_customer_tokens" USING btree ("customer_id","kind");--> statement-breakpoint
CREATE UNIQUE INDEX "site_customers_company_email_uq" ON "site_customers" USING btree ("company_id",lower("email"));--> statement-breakpoint
CREATE INDEX "site_customers_company_created_idx" ON "site_customers" USING btree ("company_id","created_at");