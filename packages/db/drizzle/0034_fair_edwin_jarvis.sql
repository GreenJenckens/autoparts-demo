CREATE TABLE "bonus_transactions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"phone" text NOT NULL,
	"site_customer_id" uuid,
	"client_id" uuid,
	"order_kind" text DEFAULT 'manual' NOT NULL,
	"order_id" uuid,
	"kind" text NOT NULL,
	"amount_kopecks" bigint NOT NULL,
	"reason" text,
	"actor_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bonus_kind_check" CHECK ("bonus_transactions"."kind" in ('accrual', 'spend', 'adjustment')),
	CONSTRAINT "bonus_order_kind_check" CHECK ("bonus_transactions"."order_kind" in ('site_order', 'crm_order', 'manual')),
	CONSTRAINT "bonus_amount_check" CHECK ("bonus_transactions"."amount_kopecks" <> 0),
	CONSTRAINT "bonus_sign_check" CHECK (("bonus_transactions"."kind" = 'accrual' and "bonus_transactions"."amount_kopecks" > 0) or ("bonus_transactions"."kind" = 'spend' and "bonus_transactions"."amount_kopecks" < 0) or "bonus_transactions"."kind" = 'adjustment')
);
--> statement-breakpoint
ALTER TABLE "bonus_transactions" ADD CONSTRAINT "bonus_transactions_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bonus_transactions" ADD CONSTRAINT "bonus_transactions_site_customer_id_site_customers_id_fk" FOREIGN KEY ("site_customer_id") REFERENCES "public"."site_customers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bonus_transactions" ADD CONSTRAINT "bonus_transactions_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bonus_transactions" ADD CONSTRAINT "bonus_transactions_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "bonus_company_phone_idx" ON "bonus_transactions" USING btree ("company_id","phone");--> statement-breakpoint
CREATE INDEX "bonus_order_idx" ON "bonus_transactions" USING btree ("order_kind","order_id");--> statement-breakpoint
CREATE UNIQUE INDEX "bonus_accrual_once_uq" ON "bonus_transactions" USING btree ("company_id","order_kind","order_id") WHERE "bonus_transactions"."kind" = 'accrual';