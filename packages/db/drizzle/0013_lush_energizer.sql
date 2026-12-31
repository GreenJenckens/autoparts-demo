ALTER TABLE "supplier_routes" ADD COLUMN "code" text;--> statement-breakpoint
ALTER TABLE "supplier_routes" ADD COLUMN "enabled" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "supplier_routes" ADD COLUMN "warehouse_ids" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "supplier_routes" ADD COLUMN "filters" jsonb DEFAULT '{"brands":{"include":[],"exclude":[]},"articles":{"include":[],"exclude":[]},"description":{"include":[],"exclude":[]},"purchasePrice":{"from":null,"to":null},"sourceMinHours":{"from":null,"to":null}}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "supplier_routes" ADD COLUMN "color" text;--> statement-breakpoint
ALTER TABLE "supplier_routes" ADD COLUMN "delivery_mode" text DEFAULT 'supplier' NOT NULL;--> statement-breakpoint
ALTER TABLE "supplier_routes" ADD COLUMN "delivery_min_hours" integer;--> statement-breakpoint
ALTER TABLE "supplier_routes" ADD COLUMN "delivery_max_hours" integer;--> statement-breakpoint
ALTER TABLE "supplier_routes" ADD COLUMN "delivery_text" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "supplier_routes" ADD COLUMN "archived_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "supplier_routes" ADD COLUMN "version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
CREATE INDEX "supplier_routes_company_active_idx" ON "supplier_routes" USING btree ("company_id","priority","created_at") WHERE "supplier_routes"."enabled" and "supplier_routes"."active" and "supplier_routes"."archived_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "supplier_routes_company_supplier_code_uq" ON "supplier_routes" USING btree ("company_id","supplier_id",lower("code")) WHERE "supplier_routes"."code" is not null;--> statement-breakpoint
ALTER TABLE "supplier_routes" ADD CONSTRAINT "supplier_routes_delivery_mode_check" CHECK ("supplier_routes"."delivery_mode" in ('supplier', 'fixed', 'add', 'text'));--> statement-breakpoint
ALTER TABLE "supplier_routes" ADD CONSTRAINT "supplier_routes_color_check" CHECK ("supplier_routes"."color" is null or "supplier_routes"."color" ~ '^#[0-9a-fA-F]{6}$');--> statement-breakpoint
ALTER TABLE "supplier_routes" ADD CONSTRAINT "supplier_routes_version_check" CHECK ("supplier_routes"."version" >= 1);--> statement-breakpoint
ALTER TABLE "supplier_routes" ADD CONSTRAINT "supplier_routes_delivery_hours_check" CHECK (("supplier_routes"."delivery_min_hours" is null or "supplier_routes"."delivery_min_hours" >= 0)
        and ("supplier_routes"."delivery_max_hours" is null or "supplier_routes"."delivery_max_hours" >= 0)
        and ("supplier_routes"."delivery_min_hours" is null or "supplier_routes"."delivery_max_hours" is null or "supplier_routes"."delivery_max_hours" >= "supplier_routes"."delivery_min_hours"));--> statement-breakpoint
ALTER TABLE "supplier_routes" ADD CONSTRAINT "supplier_routes_delivery_mode_values_check" CHECK (("supplier_routes"."delivery_mode" not in ('fixed', 'add') or ("supplier_routes"."delivery_min_hours" is not null and "supplier_routes"."delivery_max_hours" is not null))
        and ("supplier_routes"."delivery_mode" <> 'text' or length(btrim("supplier_routes"."delivery_text")) > 0));--> statement-breakpoint
ALTER TABLE "supplier_routes" ADD CONSTRAINT "supplier_routes_code_check" CHECK ("supplier_routes"."code" is null or "supplier_routes"."code" ~ '^[A-Za-z0-9_-]{1,64}$');
-- 10E: legacy active → enabled (маршруты с active=false остаются выключенными)
UPDATE "supplier_routes" SET "enabled" = "active";--> statement-breakpoint
