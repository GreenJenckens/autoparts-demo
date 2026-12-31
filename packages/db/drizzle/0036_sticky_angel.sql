ALTER TABLE "site_orders" ADD COLUMN "bonus_spent_kopecks" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "site_orders" ADD COLUMN "bonus_accrued_kopecks" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "site_orders" ADD CONSTRAINT "site_orders_bonus_spent_check" CHECK ("site_orders"."bonus_spent_kopecks" >= 0);--> statement-breakpoint
ALTER TABLE "site_orders" ADD CONSTRAINT "site_orders_bonus_accrued_check" CHECK ("site_orders"."bonus_accrued_kopecks" >= 0);