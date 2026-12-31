CREATE TABLE "terminal_agents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"terminal_id" uuid NOT NULL,
	"agent_token_hash" text NOT NULL,
	"installation_nonce" text NOT NULL,
	"workstation" text,
	"agent_version" text,
	"driver" jsonb,
	"terminal_facts" jsonb,
	"capabilities" text[],
	"last_seen_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "terminal_agents_token_hash_check" CHECK ("terminal_agents"."agent_token_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "terminal_agents_installation_nonce_check" CHECK (length("terminal_agents"."installation_nonce") between 16 and 200),
	CONSTRAINT "terminal_agents_workstation_check" CHECK ("terminal_agents"."workstation" is null or length("terminal_agents"."workstation") <= 160),
	CONSTRAINT "terminal_agents_agent_version_check" CHECK ("terminal_agents"."agent_version" is null or length("terminal_agents"."agent_version") <= 100)
);
--> statement-breakpoint
CREATE TABLE "terminal_pairings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"terminal_id" uuid NOT NULL,
	"code_hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	"installation_nonce" text,
	"workstation" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "terminal_pairings_code_hash_check" CHECK ("terminal_pairings"."code_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "terminal_pairings_expires_check" CHECK ("terminal_pairings"."expires_at" > "terminal_pairings"."created_at"),
	CONSTRAINT "terminal_pairings_installation_nonce_check" CHECK ("terminal_pairings"."installation_nonce" is null or length("terminal_pairings"."installation_nonce") between 16 and 200)
);
--> statement-breakpoint
CREATE TABLE "terminal_settings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"name" text NOT NULL,
	"workstation" text DEFAULT '' NOT NULL,
	"com_port" text,
	"bank_terminal_id" text,
	"version" integer DEFAULT 1 NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "terminal_settings_name_check" CHECK (length(btrim("terminal_settings"."name")) between 1 and 120),
	CONSTRAINT "terminal_settings_workstation_check" CHECK (length("terminal_settings"."workstation") <= 160),
	CONSTRAINT "terminal_settings_com_port_check" CHECK ("terminal_settings"."com_port" is null or length("terminal_settings"."com_port") <= 32),
	CONSTRAINT "terminal_settings_bank_terminal_id_check" CHECK ("terminal_settings"."bank_terminal_id" is null or length("terminal_settings"."bank_terminal_id") <= 64),
	CONSTRAINT "terminal_settings_version_check" CHECK ("terminal_settings"."version" >= 1)
);
--> statement-breakpoint
ALTER TABLE "terminal_commands" ADD COLUMN "order_id" uuid;--> statement-breakpoint
ALTER TABLE "terminal_commands" ADD COLUMN "terminal_id" uuid;--> statement-breakpoint
ALTER TABLE "terminal_commands" ADD COLUMN "agent_id" uuid;--> statement-breakpoint
ALTER TABLE "terminal_commands" ADD COLUMN "protocol_kind" text;--> statement-breakpoint
ALTER TABLE "terminal_commands" ADD COLUMN "agent_state" text;--> statement-breakpoint
ALTER TABLE "terminal_commands" ADD COLUMN "contract_id" text;--> statement-breakpoint
ALTER TABLE "terminal_commands" ADD COLUMN "claim_token_hash" text;--> statement-breakpoint
ALTER TABLE "terminal_commands" ADD COLUMN "claim_expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "terminal_commands" ADD COLUMN "expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "terminal_commands" ADD COLUMN "started_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "terminal_commands" ADD COLUMN "finished_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "terminal_commands" ADD COLUMN "result" jsonb;--> statement-breakpoint
ALTER TABLE "terminal_commands" ADD COLUMN "result_hash" text;--> statement-breakpoint
ALTER TABLE "terminal_commands" ADD COLUMN "source_command_id" uuid;--> statement-breakpoint
ALTER TABLE "terminal_commands" ADD COLUMN "source_bank_operation" jsonb;--> statement-breakpoint
ALTER TABLE "terminal_commands" ADD COLUMN "report_type" text;--> statement-breakpoint
ALTER TABLE "terminal_commands" ADD COLUMN "request_id" uuid;--> statement-breakpoint
ALTER TABLE "terminal_commands" ADD COLUMN "created_by" uuid;--> statement-breakpoint
ALTER TABLE "terminal_agents" ADD CONSTRAINT "terminal_agents_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "terminal_agents" ADD CONSTRAINT "terminal_agents_terminal_id_terminal_settings_id_fk" FOREIGN KEY ("terminal_id") REFERENCES "public"."terminal_settings"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "terminal_pairings" ADD CONSTRAINT "terminal_pairings_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "terminal_pairings" ADD CONSTRAINT "terminal_pairings_terminal_id_terminal_settings_id_fk" FOREIGN KEY ("terminal_id") REFERENCES "public"."terminal_settings"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "terminal_pairings" ADD CONSTRAINT "terminal_pairings_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "terminal_settings" ADD CONSTRAINT "terminal_settings_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "terminal_settings" ADD CONSTRAINT "terminal_settings_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "terminal_agents_token_hash_uq" ON "terminal_agents" USING btree ("agent_token_hash");--> statement-breakpoint
CREATE UNIQUE INDEX "terminal_agents_one_active_uq" ON "terminal_agents" USING btree ("company_id","terminal_id") WHERE "terminal_agents"."revoked_at" is null;--> statement-breakpoint
CREATE INDEX "terminal_agents_company_last_seen_idx" ON "terminal_agents" USING btree ("company_id","last_seen_at");--> statement-breakpoint
CREATE UNIQUE INDEX "terminal_pairings_code_hash_uq" ON "terminal_pairings" USING btree ("code_hash");--> statement-breakpoint
CREATE INDEX "terminal_pairings_company_expires_idx" ON "terminal_pairings" USING btree ("company_id","expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "terminal_settings_company_uq" ON "terminal_settings" USING btree ("company_id");--> statement-breakpoint
ALTER TABLE "terminal_commands" ADD CONSTRAINT "terminal_commands_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "terminal_commands" ADD CONSTRAINT "terminal_commands_terminal_id_terminal_settings_id_fk" FOREIGN KEY ("terminal_id") REFERENCES "public"."terminal_settings"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "terminal_commands" ADD CONSTRAINT "terminal_commands_agent_id_terminal_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."terminal_agents"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "terminal_commands" ADD CONSTRAINT "terminal_commands_source_command_id_terminal_commands_id_fk" FOREIGN KEY ("source_command_id") REFERENCES "public"."terminal_commands"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "terminal_commands" ADD CONSTRAINT "terminal_commands_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "terminal_commands_company_order_created_idx" ON "terminal_commands" USING btree ("company_id","order_id","created_at");--> statement-breakpoint
CREATE INDEX "terminal_commands_company_agent_state_idx" ON "terminal_commands" USING btree ("company_id","agent_state");--> statement-breakpoint
CREATE INDEX "terminal_commands_agent_idx" ON "terminal_commands" USING btree ("agent_id");--> statement-breakpoint
CREATE UNIQUE INDEX "terminal_commands_one_in_flight_uq" ON "terminal_commands" USING btree ("terminal_id") WHERE "terminal_commands"."agent_state" in ('claimed', 'started');--> statement-breakpoint
CREATE UNIQUE INDEX "terminal_commands_company_request_uq" ON "terminal_commands" USING btree ("company_id","request_id") WHERE "terminal_commands"."request_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "terminal_commands_provider_ref_uq" ON "terminal_commands" USING btree ("provider","provider_ref") WHERE "terminal_commands"."provider_ref" is not null;--> statement-breakpoint
ALTER TABLE "terminal_commands" ADD CONSTRAINT "terminal_commands_protocol_kind_check" CHECK ("terminal_commands"."protocol_kind" is null or "terminal_commands"."protocol_kind" in ('purchase_card', 'purchase_sbp', 'refund', 'cancel'));--> statement-breakpoint
ALTER TABLE "terminal_commands" ADD CONSTRAINT "terminal_commands_agent_state_check" CHECK ("terminal_commands"."agent_state" is null or "terminal_commands"."agent_state" in ('queued', 'claimed', 'started', 'approved', 'declined', 'cancelled', 'failed', 'unknown', 'unsupported'));--> statement-breakpoint
ALTER TABLE "terminal_commands" ADD CONSTRAINT "terminal_commands_claim_token_hash_check" CHECK ("terminal_commands"."claim_token_hash" is null or "terminal_commands"."claim_token_hash" ~ '^[0-9a-f]{64}$');--> statement-breakpoint
ALTER TABLE "terminal_commands" ADD CONSTRAINT "terminal_commands_result_hash_check" CHECK ("terminal_commands"."result_hash" is null or "terminal_commands"."result_hash" ~ '^[0-9a-f]{64}$');