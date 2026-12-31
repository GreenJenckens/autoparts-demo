CREATE TABLE "integration_secrets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"integration_id" text NOT NULL,
	"ciphertext" text NOT NULL,
	"key_version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "integration_secrets_kind_check" CHECK ("integration_secrets"."kind" in ('supplier', 'terminal', 'fiscal', 'fapi')),
	CONSTRAINT "integration_secrets_integration_id_check" CHECK ("integration_secrets"."integration_id" ~ '^[a-z0-9][a-z0-9_-]{0,63}$'),
	CONSTRAINT "integration_secrets_key_version_check" CHECK ("integration_secrets"."key_version" >= 1),
	CONSTRAINT "integration_secrets_ciphertext_check" CHECK (length("integration_secrets"."ciphertext") > 0)
);
--> statement-breakpoint
ALTER TABLE "integration_secrets" ADD CONSTRAINT "integration_secrets_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "integration_secrets_company_kind_integration_uq" ON "integration_secrets" USING btree ("company_id","kind","integration_id");--> statement-breakpoint
CREATE INDEX "integration_secrets_company_kind_idx" ON "integration_secrets" USING btree ("company_id","kind");