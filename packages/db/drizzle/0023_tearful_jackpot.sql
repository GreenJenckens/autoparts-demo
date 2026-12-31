CREATE TABLE "user_recovery_codes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"code_hash" text NOT NULL,
	"used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_recovery_codes_hash_check" CHECK ("user_recovery_codes"."code_hash" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "user_totp" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"secret_ciphertext" text NOT NULL,
	"enabled_at" timestamp with time zone,
	"last_accepted_step" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_totp_ciphertext_check" CHECK (length("user_totp"."secret_ciphertext") between 10 and 4096),
	CONSTRAINT "user_totp_last_step_check" CHECK ("user_totp"."last_accepted_step" is null or "user_totp"."last_accepted_step" >= 0)
);
--> statement-breakpoint
CREATE TABLE "user_totp_challenges" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_totp_challenges_token_check" CHECK ("user_totp_challenges"."token_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "user_totp_challenges_attempts_check" CHECK ("user_totp_challenges"."attempts" between 0 and 10),
	CONSTRAINT "user_totp_challenges_expiry_check" CHECK ("user_totp_challenges"."expires_at" > "user_totp_challenges"."created_at")
);
--> statement-breakpoint
ALTER TABLE "user_recovery_codes" ADD CONSTRAINT "user_recovery_codes_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_totp" ADD CONSTRAINT "user_totp_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_totp_challenges" ADD CONSTRAINT "user_totp_challenges_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "user_recovery_codes_user_hash_uq" ON "user_recovery_codes" USING btree ("user_id","code_hash");--> statement-breakpoint
CREATE INDEX "user_recovery_codes_user_idx" ON "user_recovery_codes" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "user_totp_challenges_token_uq" ON "user_totp_challenges" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "user_totp_challenges_user_idx" ON "user_totp_challenges" USING btree ("user_id","created_at");