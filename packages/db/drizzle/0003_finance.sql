CREATE TABLE "payments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"request_id" text NOT NULL,
	"method" text NOT NULL,
	"amount_kopecks" bigint NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"paid_at" timestamp with time zone,
	"comment" text,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payments_method_check" CHECK ("payments"."method" in ('cash', 'bank_transfer', 'terminal_card', 'sbp', 'online_acquiring')),
	CONSTRAINT "payments_status_check" CHECK ("payments"."status" in ('pending', 'succeeded', 'failed', 'unknown', 'cancelled')),
	CONSTRAINT "payments_amount_check" CHECK ("payments"."amount_kopecks" > 0)
);
--> statement-breakpoint
CREATE TABLE "refunds" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"payment_id" uuid NOT NULL,
	"request_id" text NOT NULL,
	"method" text NOT NULL,
	"amount_kopecks" bigint NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"reason" text NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "refunds_method_check" CHECK ("refunds"."method" in ('cash', 'bank_transfer', 'terminal_card', 'sbp', 'online_acquiring')),
	CONSTRAINT "refunds_status_check" CHECK ("refunds"."status" in ('pending', 'succeeded', 'failed', 'blocked_external', 'cancelled')),
	CONSTRAINT "refunds_amount_check" CHECK ("refunds"."amount_kopecks" > 0),
	CONSTRAINT "refunds_reason_not_empty_check" CHECK (length(btrim("refunds"."reason")) > 0)
);
--> statement-breakpoint
CREATE TABLE "terminal_commands" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"payment_id" uuid,
	"refund_id" uuid,
	"provider" text DEFAULT 'alfa' NOT NULL,
	"kind" text NOT NULL,
	"amount_kopecks" bigint NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"provider_ref" text,
	"error_code" text,
	"error_message" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "terminal_commands_provider_check" CHECK ("terminal_commands"."provider" = 'alfa'),
	CONSTRAINT "terminal_commands_kind_check" CHECK ("terminal_commands"."kind" in ('charge', 'refund', 'cancel')),
	CONSTRAINT "terminal_commands_status_check" CHECK ("terminal_commands"."status" in ('pending', 'sent', 'succeeded', 'failed', 'unknown', 'cancelled', 'blocked_external')),
	CONSTRAINT "terminal_commands_amount_check" CHECK ("terminal_commands"."amount_kopecks" > 0)
);
--> statement-breakpoint
CREATE TABLE "fiscal_receipts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"payment_id" uuid,
	"refund_id" uuid,
	"provider" text DEFAULT 'comitet' NOT NULL,
	"kind" text NOT NULL,
	"amount_kopecks" bigint NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"fiscal_doc_no" text,
	"error_code" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fiscal_receipts_provider_check" CHECK ("fiscal_receipts"."provider" = 'comitet'),
	CONSTRAINT "fiscal_receipts_kind_check" CHECK ("fiscal_receipts"."kind" in ('sale', 'refund')),
	CONSTRAINT "fiscal_receipts_status_check" CHECK ("fiscal_receipts"."status" in ('pending', 'succeeded', 'failed', 'blocked_external')),
	CONSTRAINT "fiscal_receipts_amount_check" CHECK ("fiscal_receipts"."amount_kopecks" > 0)
);
--> statement-breakpoint
CREATE TABLE "financial_categories" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"name" text NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "financial_categories_kind_check" CHECK ("financial_categories"."kind" in ('income', 'expense')),
	CONSTRAINT "financial_categories_name_not_empty_check" CHECK (length(btrim("financial_categories"."name")) > 0)
);
--> statement-breakpoint
CREATE TABLE "financial_entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"category_id" uuid,
	"account" text NOT NULL,
	"amount_kopecks" bigint NOT NULL,
	"occurred_at" date NOT NULL,
	"comment" text,
	"source" text NOT NULL,
	"order_id" uuid,
	"payment_id" uuid,
	"refund_id" uuid,
	"reversal_of_id" uuid,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "financial_entries_kind_check" CHECK ("financial_entries"."kind" in ('income', 'expense', 'refund', 'reversal')),
	CONSTRAINT "financial_entries_account_check" CHECK ("financial_entries"."account" in ('cash', 'bank', 'terminal', 'online')),
	CONSTRAINT "financial_entries_source_check" CHECK ("financial_entries"."source" in ('manual', 'payment', 'refund', 'reversal')),
	CONSTRAINT "financial_entries_amount_check" CHECK ("financial_entries"."amount_kopecks" <> 0),
	CONSTRAINT "financial_entries_reversal_check" CHECK (("financial_entries"."kind" = 'reversal') = ("financial_entries"."reversal_of_id" is not null))
);
--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_payment_id_payments_id_fk" FOREIGN KEY ("payment_id") REFERENCES "public"."payments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "terminal_commands" ADD CONSTRAINT "terminal_commands_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "terminal_commands" ADD CONSTRAINT "terminal_commands_payment_id_payments_id_fk" FOREIGN KEY ("payment_id") REFERENCES "public"."payments"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "terminal_commands" ADD CONSTRAINT "terminal_commands_refund_id_refunds_id_fk" FOREIGN KEY ("refund_id") REFERENCES "public"."refunds"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fiscal_receipts" ADD CONSTRAINT "fiscal_receipts_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fiscal_receipts" ADD CONSTRAINT "fiscal_receipts_payment_id_payments_id_fk" FOREIGN KEY ("payment_id") REFERENCES "public"."payments"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fiscal_receipts" ADD CONSTRAINT "fiscal_receipts_refund_id_refunds_id_fk" FOREIGN KEY ("refund_id") REFERENCES "public"."refunds"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "financial_categories" ADD CONSTRAINT "financial_categories_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "financial_entries" ADD CONSTRAINT "financial_entries_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "financial_entries" ADD CONSTRAINT "financial_entries_category_id_financial_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."financial_categories"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "financial_entries" ADD CONSTRAINT "financial_entries_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "financial_entries" ADD CONSTRAINT "financial_entries_payment_id_payments_id_fk" FOREIGN KEY ("payment_id") REFERENCES "public"."payments"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "financial_entries" ADD CONSTRAINT "financial_entries_refund_id_refunds_id_fk" FOREIGN KEY ("refund_id") REFERENCES "public"."refunds"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "financial_entries" ADD CONSTRAINT "financial_entries_reversal_of_id_financial_entries_id_fk" FOREIGN KEY ("reversal_of_id") REFERENCES "public"."financial_entries"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "financial_entries" ADD CONSTRAINT "financial_entries_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "payments_company_request_uq" ON "payments" USING btree ("company_id","request_id");--> statement-breakpoint
CREATE INDEX "payments_company_order_idx" ON "payments" USING btree ("company_id","order_id");--> statement-breakpoint
CREATE UNIQUE INDEX "refunds_company_request_uq" ON "refunds" USING btree ("company_id","request_id");--> statement-breakpoint
CREATE INDEX "refunds_company_order_idx" ON "refunds" USING btree ("company_id","order_id");--> statement-breakpoint
CREATE INDEX "refunds_payment_idx" ON "refunds" USING btree ("payment_id");--> statement-breakpoint
CREATE INDEX "terminal_commands_company_status_idx" ON "terminal_commands" USING btree ("company_id","status");--> statement-breakpoint
CREATE INDEX "terminal_commands_payment_idx" ON "terminal_commands" USING btree ("payment_id");--> statement-breakpoint
CREATE INDEX "fiscal_receipts_company_status_idx" ON "fiscal_receipts" USING btree ("company_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "financial_categories_company_kind_name_uq" ON "financial_categories" USING btree ("company_id","kind",lower("name"));--> statement-breakpoint
CREATE INDEX "financial_entries_company_occurred_idx" ON "financial_entries" USING btree ("company_id","occurred_at");--> statement-breakpoint
CREATE INDEX "financial_entries_company_kind_idx" ON "financial_entries" USING btree ("company_id","kind");--> statement-breakpoint
CREATE UNIQUE INDEX "financial_entries_payment_source_uq" ON "financial_entries" USING btree ("payment_id") WHERE "financial_entries"."source" = 'payment';--> statement-breakpoint
CREATE UNIQUE INDEX "financial_entries_refund_source_uq" ON "financial_entries" USING btree ("refund_id") WHERE "financial_entries"."source" = 'refund';--> statement-breakpoint
CREATE UNIQUE INDEX "financial_entries_reversal_source_uq" ON "financial_entries" USING btree ("reversal_of_id") WHERE "financial_entries"."source" = 'reversal';