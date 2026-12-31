CREATE TABLE "purchase_accounting_profiles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"definition" jsonb NOT NULL,
	"effective_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "purchase_accounting_profiles_version_check" CHECK ("purchase_accounting_profiles"."version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "purchase_document_verifications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"receipt_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"confirmed" boolean NOT NULL,
	"reason" text NOT NULL,
	"supplier_document_number" text,
	"supplier_document_date" date,
	"occurred_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "purchase_document_verifications_version_check" CHECK ("purchase_document_verifications"."version" >= 1),
	CONSTRAINT "purchase_document_verifications_reason_check" CHECK (length(btrim("purchase_document_verifications"."reason")) between 2 and 500),
	CONSTRAINT "purchase_document_verifications_number_check" CHECK ("purchase_document_verifications"."supplier_document_number" is null or length("purchase_document_verifications"."supplier_document_number") between 1 and 160)
);
--> statement-breakpoint
CREATE TABLE "purchase_payment_allocations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"expense_entry_id" uuid NOT NULL,
	"lot_id" uuid NOT NULL,
	"amount_kopecks" bigint NOT NULL,
	"reversal_of" uuid,
	"reason" text NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"request_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "purchase_payment_allocations_amount_check" CHECK ("purchase_payment_allocations"."amount_kopecks" > 0),
	CONSTRAINT "purchase_payment_allocations_reason_check" CHECK (length(btrim("purchase_payment_allocations"."reason")) between 2 and 500)
);
--> statement-breakpoint
ALTER TABLE "purchase_accounting_profiles" ADD CONSTRAINT "purchase_accounting_profiles_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_document_verifications" ADD CONSTRAINT "purchase_document_verifications_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_document_verifications" ADD CONSTRAINT "purchase_document_verifications_receipt_id_receipts_id_fk" FOREIGN KEY ("receipt_id") REFERENCES "public"."receipts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_payment_allocations" ADD CONSTRAINT "purchase_payment_allocations_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_payment_allocations" ADD CONSTRAINT "purchase_payment_allocations_expense_entry_id_financial_entries_id_fk" FOREIGN KEY ("expense_entry_id") REFERENCES "public"."financial_entries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_payment_allocations" ADD CONSTRAINT "purchase_payment_allocations_lot_id_lots_id_fk" FOREIGN KEY ("lot_id") REFERENCES "public"."lots"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_payment_allocations" ADD CONSTRAINT "purchase_payment_allocations_reversal_of_purchase_payment_allocations_id_fk" FOREIGN KEY ("reversal_of") REFERENCES "public"."purchase_payment_allocations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "purchase_accounting_profiles_company_version_uq" ON "purchase_accounting_profiles" USING btree ("company_id","version");--> statement-breakpoint
CREATE INDEX "purchase_accounting_profiles_company_created_idx" ON "purchase_accounting_profiles" USING btree ("company_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "purchase_document_verifications_company_receipt_version_uq" ON "purchase_document_verifications" USING btree ("company_id","receipt_id","version");--> statement-breakpoint
CREATE INDEX "purchase_document_verifications_company_receipt_idx" ON "purchase_document_verifications" USING btree ("company_id","receipt_id");--> statement-breakpoint
CREATE UNIQUE INDEX "purchase_payment_allocations_company_request_uq" ON "purchase_payment_allocations" USING btree ("company_id","request_id");--> statement-breakpoint
CREATE UNIQUE INDEX "purchase_payment_allocations_company_reversal_uq" ON "purchase_payment_allocations" USING btree ("company_id","reversal_of") WHERE "purchase_payment_allocations"."reversal_of" is not null;--> statement-breakpoint
CREATE INDEX "purchase_payment_allocations_company_expense_idx" ON "purchase_payment_allocations" USING btree ("company_id","expense_entry_id");--> statement-breakpoint
CREATE INDEX "purchase_payment_allocations_company_lot_idx" ON "purchase_payment_allocations" USING btree ("company_id","lot_id");