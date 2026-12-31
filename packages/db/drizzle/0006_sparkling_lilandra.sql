CREATE TABLE "worker_heartbeats" (
	"worker_id" text PRIMARY KEY NOT NULL,
	"last_heartbeat_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "job_queue" ADD COLUMN "company_id" uuid;--> statement-breakpoint
ALTER TABLE "job_queue" ADD COLUMN "status" text DEFAULT 'pending' NOT NULL;--> statement-breakpoint
ALTER TABLE "job_queue" ADD COLUMN "locked_by" text;--> statement-breakpoint
ALTER TABLE "job_queue" ADD COLUMN "lease_expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "job_queue" ADD COLUMN "max_attempts" integer DEFAULT 3 NOT NULL;--> statement-breakpoint
ALTER TABLE "job_queue" ADD COLUMN "last_error" text;--> statement-breakpoint
ALTER TABLE "job_queue" ADD COLUMN "idempotency_key" text;--> statement-breakpoint
ALTER TABLE "job_queue" ADD COLUMN "finished_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "job_queue" ADD COLUMN "updated_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
CREATE INDEX "worker_heartbeats_last_at_idx" ON "worker_heartbeats" USING btree ("last_heartbeat_at");--> statement-breakpoint
ALTER TABLE "job_queue" ADD CONSTRAINT "job_queue_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "job_queue_status_run_at_idx" ON "job_queue" USING btree ("status","run_at");--> statement-breakpoint
CREATE UNIQUE INDEX "job_queue_kind_idempotency_uq" ON "job_queue" USING btree ("kind","idempotency_key");--> statement-breakpoint
CREATE INDEX "job_queue_lease_idx" ON "job_queue" USING btree ("lease_expires_at") WHERE "job_queue"."status" = 'running';--> statement-breakpoint
ALTER TABLE "job_queue" ADD CONSTRAINT "job_queue_status_check" CHECK ("job_queue"."status" in ('pending', 'running', 'succeeded', 'failed'));--> statement-breakpoint
ALTER TABLE "job_queue" ADD CONSTRAINT "job_queue_attempts_check" CHECK ("job_queue"."attempts" >= 0);--> statement-breakpoint
ALTER TABLE "job_queue" ADD CONSTRAINT "job_queue_max_attempts_check" CHECK ("job_queue"."max_attempts" >= 1);--> statement-breakpoint
ALTER TABLE "job_queue" ADD CONSTRAINT "job_queue_attempts_max_check" CHECK ("job_queue"."attempts" <= "job_queue"."max_attempts");--> statement-breakpoint
ALTER TABLE "job_queue" ADD CONSTRAINT "job_queue_lease_check" CHECK (("job_queue"."status" = 'running') = ("job_queue"."lease_expires_at" is not null));--> statement-breakpoint
ALTER TABLE "job_queue" ADD CONSTRAINT "job_queue_idempotency_key_not_empty_check" CHECK ("job_queue"."idempotency_key" is null or length(btrim("job_queue"."idempotency_key")) > 0);