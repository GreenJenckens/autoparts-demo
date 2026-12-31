CREATE TABLE "print_documents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"template_code" text NOT NULL,
	"entity_type" text NOT NULL,
	"entity_id" uuid,
	"number" bigint GENERATED ALWAYS AS IDENTITY (sequence name "print_documents_number_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"format" text NOT NULL,
	"status" text DEFAULT 'ready' NOT NULL,
	"snapshot" jsonb NOT NULL,
	"file_path" text,
	"file_sha256" text,
	"file_size" integer,
	"error_message" text,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "print_documents_entity_type_check" CHECK ("print_documents"."entity_type" in ('order', 'receipt', 'issue', 'refund', 'report_sales')),
	CONSTRAINT "print_documents_format_check" CHECK ("print_documents"."format" in ('pdf', 'docx', 'xlsx')),
	CONSTRAINT "print_documents_status_check" CHECK ("print_documents"."status" in ('ready', 'failed')),
	CONSTRAINT "print_documents_ready_files_check" CHECK (("print_documents"."status" <> 'ready') or ("print_documents"."file_path" is not null and "print_documents"."file_sha256" is not null and "print_documents"."file_size" is not null and "print_documents"."file_size" > 0)),
	CONSTRAINT "print_documents_failed_error_check" CHECK (("print_documents"."status" <> 'failed') or "print_documents"."error_message" is not null)
);
--> statement-breakpoint
CREATE TABLE "print_templates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"base" text NOT NULL,
	"formats" text[] NOT NULL,
	"status" text NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "print_templates_status_check" CHECK ("print_templates"."status" in ('implemented', 'not_started', 'requires_legal_review', 'blocked_dataset')),
	CONSTRAINT "print_templates_code_check" CHECK ("print_templates"."code" ~ '^[0-9]{2}$'),
	CONSTRAINT "print_templates_version_check" CHECK ("print_templates"."version" >= 1)
);
--> statement-breakpoint
ALTER TABLE "print_documents" ADD CONSTRAINT "print_documents_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "print_documents" ADD CONSTRAINT "print_documents_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "print_documents_number_uq" ON "print_documents" USING btree ("number");--> statement-breakpoint
CREATE INDEX "print_documents_company_created_idx" ON "print_documents" USING btree ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "print_documents_company_entity_idx" ON "print_documents" USING btree ("company_id","entity_type","entity_id");--> statement-breakpoint
CREATE UNIQUE INDEX "print_templates_code_uq" ON "print_templates" USING btree ("code");