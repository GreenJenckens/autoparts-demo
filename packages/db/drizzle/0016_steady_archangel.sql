CREATE TABLE "price_mail_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"mailbox_id" uuid NOT NULL,
	"uid_validity" bigint NOT NULL,
	"uid" bigint NOT NULL,
	"from_addr" text NOT NULL,
	"subject" text NOT NULL,
	"filename" text,
	"received_at" timestamp with time zone NOT NULL,
	"status" text NOT NULL,
	"source_id" uuid,
	"file_id" uuid,
	"eml_storage_key" text,
	"error_message" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "price_mail_events_status_check" CHECK ("price_mail_events"."status" in ('matched', 'ignored', 'error', 'duplicate')),
	CONSTRAINT "price_mail_events_uid_check" CHECK ("price_mail_events"."uid" > 0),
	CONSTRAINT "price_mail_events_uid_validity_check" CHECK ("price_mail_events"."uid_validity" > 0),
	CONSTRAINT "price_mail_events_message_check" CHECK (length("price_mail_events"."from_addr") <= 254 and length("price_mail_events"."subject") <= 1000)
);
--> statement-breakpoint
CREATE TABLE "price_mailboxes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"provider" text DEFAULT 'mail_ru' NOT NULL,
	"email" text NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"sender_filters" jsonb NOT NULL,
	"subject_filter" text NOT NULL,
	"filename_filter" text NOT NULL,
	"source_id" uuid,
	"last_uid_validity" bigint,
	"last_checked_at" timestamp with time zone,
	"last_check_status" text DEFAULT 'not_checked' NOT NULL,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "price_mailboxes_provider_check" CHECK ("price_mailboxes"."provider" in ('mail_ru', 'yandex', 'gmail')),
	CONSTRAINT "price_mailboxes_email_check" CHECK ("price_mailboxes"."email" ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
	CONSTRAINT "price_mailboxes_sender_filters_check" CHECK (jsonb_typeof("price_mailboxes"."sender_filters") = 'array' and jsonb_array_length("price_mailboxes"."sender_filters") > 0),
	CONSTRAINT "price_mailboxes_subject_filter_check" CHECK (length(btrim("price_mailboxes"."subject_filter")) between 1 and 500),
	CONSTRAINT "price_mailboxes_filename_filter_check" CHECK (length(btrim("price_mailboxes"."filename_filter")) between 1 and 500),
	CONSTRAINT "price_mailboxes_check_status_check" CHECK ("price_mailboxes"."last_check_status" in ('not_checked', 'connected', 'error', 'blocked_external')),
	CONSTRAINT "price_mailboxes_uid_validity_check" CHECK ("price_mailboxes"."last_uid_validity" is null or "price_mailboxes"."last_uid_validity" > 0)
);
--> statement-breakpoint
ALTER TABLE "integration_secrets" DROP CONSTRAINT "integration_secrets_kind_check";--> statement-breakpoint
ALTER TABLE "price_mail_events" ADD CONSTRAINT "price_mail_events_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "price_mail_events" ADD CONSTRAINT "price_mail_events_mailbox_id_price_mailboxes_id_fk" FOREIGN KEY ("mailbox_id") REFERENCES "public"."price_mailboxes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "price_mail_events" ADD CONSTRAINT "price_mail_events_source_id_supplier_price_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."supplier_price_sources"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "price_mail_events" ADD CONSTRAINT "price_mail_events_file_id_price_received_files_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."price_received_files"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "price_mailboxes" ADD CONSTRAINT "price_mailboxes_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "price_mailboxes" ADD CONSTRAINT "price_mailboxes_source_id_supplier_price_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."supplier_price_sources"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "price_mail_events_mailbox_uid_uq" ON "price_mail_events" USING btree ("mailbox_id","uid_validity","uid");--> statement-breakpoint
CREATE INDEX "price_mail_events_company_created_idx" ON "price_mail_events" USING btree ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "price_mail_events_mailbox_status_idx" ON "price_mail_events" USING btree ("mailbox_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "price_mailboxes_company_uq" ON "price_mailboxes" USING btree ("company_id");--> statement-breakpoint
CREATE INDEX "price_mailboxes_enabled_idx" ON "price_mailboxes" USING btree ("enabled");--> statement-breakpoint
ALTER TABLE "integration_secrets" ADD CONSTRAINT "integration_secrets_kind_check" CHECK ("integration_secrets"."kind" in ('supplier', 'terminal', 'fiscal', 'fapi', 'mail'));