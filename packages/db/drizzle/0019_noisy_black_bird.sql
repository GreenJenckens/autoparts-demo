CREATE TABLE "finance_fee_assessments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"payment_id" uuid,
	"refund_id" uuid,
	"method" text NOT NULL,
	"gross_kopecks" bigint NOT NULL,
	"tariff_snapshot" jsonb,
	"estimated_kopecks" bigint,
	"confirmed_kopecks" bigint,
	"confirmed_at" timestamp with time zone,
	"linked_expense_id" uuid,
	"reason" text,
	"version" integer DEFAULT 1 NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "finance_fee_assessments_target_check" CHECK ((case when "finance_fee_assessments"."payment_id" is null then 0 else 1 end) + (case when "finance_fee_assessments"."refund_id" is null then 0 else 1 end) = 1),
	CONSTRAINT "finance_fee_assessments_method_check" CHECK ("finance_fee_assessments"."method" in ('cash', 'bank_transfer', 'terminal_card', 'sbp', 'online_acquiring')),
	CONSTRAINT "finance_fee_assessments_gross_check" CHECK ("finance_fee_assessments"."gross_kopecks" > 0),
	CONSTRAINT "finance_fee_assessments_estimated_check" CHECK ("finance_fee_assessments"."estimated_kopecks" is null or "finance_fee_assessments"."estimated_kopecks" >= 0),
	CONSTRAINT "finance_fee_assessments_confirmed_check" CHECK ("finance_fee_assessments"."confirmed_kopecks" is null or "finance_fee_assessments"."confirmed_kopecks" >= 0),
	CONSTRAINT "finance_fee_assessments_version_check" CHECK ("finance_fee_assessments"."version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "finance_fee_settings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"revision" integer DEFAULT 0 NOT NULL,
	"definition" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "finance_fee_settings_revision_check" CHECK ("finance_fee_settings"."revision" >= 0)
);
--> statement-breakpoint
ALTER TABLE "finance_fee_assessments" ADD CONSTRAINT "finance_fee_assessments_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_fee_assessments" ADD CONSTRAINT "finance_fee_assessments_payment_id_payments_id_fk" FOREIGN KEY ("payment_id") REFERENCES "public"."payments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_fee_assessments" ADD CONSTRAINT "finance_fee_assessments_refund_id_refunds_id_fk" FOREIGN KEY ("refund_id") REFERENCES "public"."refunds"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_fee_assessments" ADD CONSTRAINT "finance_fee_assessments_linked_expense_id_financial_entries_id_fk" FOREIGN KEY ("linked_expense_id") REFERENCES "public"."financial_entries"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_fee_settings" ADD CONSTRAINT "finance_fee_settings_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "finance_fee_assessments_company_payment_uq" ON "finance_fee_assessments" USING btree ("company_id","payment_id") WHERE "finance_fee_assessments"."payment_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "finance_fee_assessments_company_refund_uq" ON "finance_fee_assessments" USING btree ("company_id","refund_id") WHERE "finance_fee_assessments"."refund_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "finance_fee_assessments_company_expense_uq" ON "finance_fee_assessments" USING btree ("company_id","linked_expense_id") WHERE "finance_fee_assessments"."linked_expense_id" is not null;--> statement-breakpoint
CREATE INDEX "finance_fee_assessments_company_occurred_idx" ON "finance_fee_assessments" USING btree ("company_id","occurred_at");--> statement-breakpoint
CREATE INDEX "finance_fee_assessments_company_method_idx" ON "finance_fee_assessments" USING btree ("company_id","method");--> statement-breakpoint
CREATE UNIQUE INDEX "finance_fee_settings_company_uq" ON "finance_fee_settings" USING btree ("company_id");