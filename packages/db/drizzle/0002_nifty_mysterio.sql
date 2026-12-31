CREATE TABLE "cart_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"cart_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"supplier_id" text,
	"brand" text NOT NULL,
	"article" text NOT NULL,
	"name" text NOT NULL,
	"qty" integer NOT NULL,
	"purchase_price_kopecks" bigint,
	"retail_price_kopecks" bigint NOT NULL,
	"delivery_days" integer DEFAULT 0 NOT NULL,
	"is_original" boolean DEFAULT false NOT NULL,
	"quote_offer_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cart_items_qty_check" CHECK ("cart_items"."qty" > 0 and "cart_items"."qty" <= 1000),
	CONSTRAINT "cart_items_retail_check" CHECK ("cart_items"."retail_price_kopecks" >= 0),
	CONSTRAINT "cart_items_purchase_check" CHECK ("cart_items"."purchase_price_kopecks" is null or "cart_items"."purchase_price_kopecks" >= 0),
	CONSTRAINT "cart_items_delivery_days_check" CHECK ("cart_items"."delivery_days" >= 0),
	CONSTRAINT "cart_items_supplier_id_check" CHECK ("cart_items"."supplier_id" is null or "cart_items"."supplier_id" in ('rossko', 'voskhod', 'unicon', 'forum', 'atrust', 'tiss', 'megaros')),
	CONSTRAINT "cart_items_brand_not_empty_check" CHECK (length(btrim("cart_items"."brand")) > 0),
	CONSTRAINT "cart_items_article_not_empty_check" CHECK (length(btrim("cart_items"."article")) > 0),
	CONSTRAINT "cart_items_name_not_empty_check" CHECK (length(btrim("cart_items"."name")) > 0)
);
--> statement-breakpoint
CREATE TABLE "carts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "clients" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"name" text NOT NULL,
	"phone" text NOT NULL,
	"email" text,
	"note" text,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "clients_name_not_empty_check" CHECK (length(btrim("clients"."name")) > 0),
	CONSTRAINT "clients_phone_not_empty_check" CHECK (length(btrim("clients"."phone")) > 0),
	CONSTRAINT "clients_version_check" CHECK ("clients"."version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "order_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"order_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"supplier_id" text,
	"brand" text NOT NULL,
	"article" text NOT NULL,
	"name" text NOT NULL,
	"qty" integer NOT NULL,
	"issued_qty" integer DEFAULT 0 NOT NULL,
	"returned_qty" integer DEFAULT 0 NOT NULL,
	"purchase_price_kopecks" bigint,
	"retail_price_kopecks" bigint NOT NULL,
	"margin_kopecks" bigint,
	"delivery_days" integer DEFAULT 0 NOT NULL,
	"is_original" boolean DEFAULT false NOT NULL,
	"quote_offer_id" uuid,
	CONSTRAINT "order_items_qty_check" CHECK ("order_items"."qty" > 0),
	CONSTRAINT "order_items_issued_qty_check" CHECK ("order_items"."issued_qty" >= 0 and "order_items"."issued_qty" <= "order_items"."qty"),
	CONSTRAINT "order_items_returned_qty_check" CHECK ("order_items"."returned_qty" >= 0 and "order_items"."returned_qty" <= "order_items"."issued_qty"),
	CONSTRAINT "order_items_purchase_check" CHECK ("order_items"."purchase_price_kopecks" is null or "order_items"."purchase_price_kopecks" >= 0),
	CONSTRAINT "order_items_retail_check" CHECK ("order_items"."retail_price_kopecks" >= 0),
	CONSTRAINT "order_items_delivery_days_check" CHECK ("order_items"."delivery_days" >= 0),
	CONSTRAINT "order_items_supplier_id_check" CHECK ("order_items"."supplier_id" is null or "order_items"."supplier_id" in ('rossko', 'voskhod', 'unicon', 'forum', 'atrust', 'tiss', 'megaros'))
);
--> statement-breakpoint
CREATE TABLE "order_status_history" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"order_id" uuid NOT NULL,
	"from_status" text,
	"to_status" text NOT NULL,
	"reason" text,
	"actor_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "order_status_history_to_status_check" CHECK ("order_status_history"."to_status" in ('draft', 'confirmed', 'supplier_ordered', 'received', 'ready', 'issued', 'cancelled'))
);
--> statement-breakpoint
CREATE TABLE "orders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"number" bigint GENERATED ALWAYS AS IDENTITY (sequence name "orders_number_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"client_id" uuid,
	"client_name" text NOT NULL,
	"client_phone" text NOT NULL,
	"client_email" text,
	"status" text DEFAULT 'draft' NOT NULL,
	"currency" text DEFAULT 'RUB' NOT NULL,
	"total_retail_kopecks" bigint NOT NULL,
	"total_purchase_kopecks" bigint,
	"comment" text,
	"cancel_reason" text,
	"version" integer DEFAULT 1 NOT NULL,
	"request_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "orders_status_check" CHECK ("orders"."status" in ('draft', 'confirmed', 'supplier_ordered', 'received', 'ready', 'issued', 'cancelled')),
	CONSTRAINT "orders_currency_check" CHECK ("orders"."currency" = 'RUB'),
	CONSTRAINT "orders_total_retail_check" CHECK ("orders"."total_retail_kopecks" >= 0),
	CONSTRAINT "orders_total_purchase_check" CHECK ("orders"."total_purchase_kopecks" is null or "orders"."total_purchase_kopecks" >= 0),
	CONSTRAINT "orders_version_check" CHECK ("orders"."version" >= 1),
	CONSTRAINT "orders_client_name_not_empty_check" CHECK (length(btrim("orders"."client_name")) > 0)
);
--> statement-breakpoint
CREATE TABLE "supplier_order_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"supplier_order_id" uuid NOT NULL,
	"order_item_id" uuid NOT NULL,
	"qty" integer NOT NULL,
	CONSTRAINT "supplier_order_items_qty_check" CHECK ("supplier_order_items"."qty" > 0)
);
--> statement-breakpoint
CREATE TABLE "supplier_orders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"supplier_id" text NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"external_order_id" text,
	"send_method" text,
	"error_code" text,
	"error_message" text,
	"sent_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "supplier_orders_supplier_id_check" CHECK ("supplier_orders"."supplier_id" in ('rossko', 'voskhod', 'unicon', 'forum', 'atrust', 'tiss', 'megaros')),
	CONSTRAINT "supplier_orders_status_check" CHECK ("supplier_orders"."status" in ('draft', 'sent', 'confirmed', 'received', 'cancelled', 'failed', 'blocked_external')),
	CONSTRAINT "supplier_orders_send_method_check" CHECK ("supplier_orders"."send_method" is null or "supplier_orders"."send_method" in ('api', 'manual'))
);
--> statement-breakpoint
CREATE TABLE "lots" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"receipt_item_id" uuid NOT NULL,
	"order_item_id" uuid NOT NULL,
	"warehouse_code" text DEFAULT 'transit' NOT NULL,
	"qty_received" integer NOT NULL,
	"qty_remaining" integer NOT NULL,
	"purchase_price_kopecks" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "lots_qty_received_check" CHECK ("lots"."qty_received" >= 0),
	CONSTRAINT "lots_qty_remaining_check" CHECK ("lots"."qty_remaining" >= 0 and "lots"."qty_remaining" <= "lots"."qty_received"),
	CONSTRAINT "lots_purchase_check" CHECK ("lots"."purchase_price_kopecks" >= 0)
);
--> statement-breakpoint
CREATE TABLE "receipt_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"receipt_id" uuid NOT NULL,
	"order_item_id" uuid NOT NULL,
	"qty_expected" integer NOT NULL,
	"qty_received" integer DEFAULT 0 NOT NULL,
	"purchase_price_kopecks" bigint NOT NULL,
	CONSTRAINT "receipt_items_qty_expected_check" CHECK ("receipt_items"."qty_expected" > 0),
	CONSTRAINT "receipt_items_qty_received_check" CHECK ("receipt_items"."qty_received" >= 0 and "receipt_items"."qty_received" <= "receipt_items"."qty_expected"),
	CONSTRAINT "receipt_items_purchase_check" CHECK ("receipt_items"."purchase_price_kopecks" >= 0)
);
--> statement-breakpoint
CREATE TABLE "receipts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "receipts_status_check" CHECK ("receipts"."status" in ('draft', 'partially_received', 'received', 'cancelled')),
	CONSTRAINT "receipts_version_check" CHECK ("receipts"."version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "reservations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"order_item_id" uuid NOT NULL,
	"lot_id" uuid NOT NULL,
	"qty" integer NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "reservations_qty_check" CHECK ("reservations"."qty" > 0),
	CONSTRAINT "reservations_status_check" CHECK ("reservations"."status" in ('active', 'released', 'consumed'))
);
--> statement-breakpoint
CREATE TABLE "stock_movements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"lot_id" uuid,
	"order_id" uuid,
	"order_item_id" uuid,
	"qty" integer NOT NULL,
	"warehouse_code" text DEFAULT 'transit' NOT NULL,
	"actor_user_id" uuid,
	"reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_movements_kind_check" CHECK ("stock_movements"."kind" in ('receipt_in', 'issue_out', 'return_in', 'supplier_return_out', 'reserve', 'release')),
	CONSTRAINT "stock_movements_qty_not_zero_check" CHECK ("stock_movements"."qty" <> 0)
);
--> statement-breakpoint
CREATE TABLE "issue_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"issue_id" uuid NOT NULL,
	"order_item_id" uuid NOT NULL,
	"lot_id" uuid NOT NULL,
	"qty" integer NOT NULL,
	CONSTRAINT "issue_items_qty_check" CHECK ("issue_items"."qty" > 0)
);
--> statement-breakpoint
CREATE TABLE "issues" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"number" bigint GENERATED ALWAYS AS IDENTITY (sequence name "issues_number_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"status" text DEFAULT 'issued' NOT NULL,
	"actor_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "issues_status_check" CHECK ("issues"."status" = 'issued')
);
--> statement-breakpoint
CREATE TABLE "return_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"return_id" uuid NOT NULL,
	"order_item_id" uuid NOT NULL,
	"lot_id" uuid,
	"qty" integer NOT NULL,
	"purchase_price_kopecks" bigint,
	CONSTRAINT "return_items_qty_check" CHECK ("return_items"."qty" > 0),
	CONSTRAINT "return_items_purchase_check" CHECK ("return_items"."purchase_price_kopecks" is null or "return_items"."purchase_price_kopecks" >= 0)
);
--> statement-breakpoint
CREATE TABLE "returns" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"number" bigint GENERATED ALWAYS AS IDENTITY (sequence name "returns_number_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"status" text DEFAULT 'completed' NOT NULL,
	"reason" text NOT NULL,
	"amount_kopecks" bigint,
	"supplier_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"actor_user_id" uuid,
	CONSTRAINT "returns_kind_check" CHECK ("returns"."kind" in ('customer', 'supplier')),
	CONSTRAINT "returns_status_check" CHECK ("returns"."status" = 'completed'),
	CONSTRAINT "returns_reason_not_empty_check" CHECK (length(btrim("returns"."reason")) > 0),
	CONSTRAINT "returns_amount_check" CHECK ("returns"."amount_kopecks" is null or "returns"."amount_kopecks" >= 0),
	CONSTRAINT "returns_supplier_id_check" CHECK ("returns"."supplier_id" is null or "returns"."supplier_id" in ('rossko', 'voskhod', 'unicon', 'forum', 'atrust', 'tiss', 'megaros'))
);
--> statement-breakpoint
ALTER TABLE "cart_items" ADD CONSTRAINT "cart_items_cart_id_carts_id_fk" FOREIGN KEY ("cart_id") REFERENCES "public"."carts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "carts" ADD CONSTRAINT "carts_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "carts" ADD CONSTRAINT "carts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "clients" ADD CONSTRAINT "clients_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_status_history" ADD CONSTRAINT "order_status_history_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_status_history" ADD CONSTRAINT "order_status_history_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_order_items" ADD CONSTRAINT "supplier_order_items_supplier_order_id_supplier_orders_id_fk" FOREIGN KEY ("supplier_order_id") REFERENCES "public"."supplier_orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_order_items" ADD CONSTRAINT "supplier_order_items_order_item_id_order_items_id_fk" FOREIGN KEY ("order_item_id") REFERENCES "public"."order_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_orders" ADD CONSTRAINT "supplier_orders_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_orders" ADD CONSTRAINT "supplier_orders_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lots" ADD CONSTRAINT "lots_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lots" ADD CONSTRAINT "lots_receipt_item_id_receipt_items_id_fk" FOREIGN KEY ("receipt_item_id") REFERENCES "public"."receipt_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lots" ADD CONSTRAINT "lots_order_item_id_order_items_id_fk" FOREIGN KEY ("order_item_id") REFERENCES "public"."order_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "receipt_items" ADD CONSTRAINT "receipt_items_receipt_id_receipts_id_fk" FOREIGN KEY ("receipt_id") REFERENCES "public"."receipts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "receipt_items" ADD CONSTRAINT "receipt_items_order_item_id_order_items_id_fk" FOREIGN KEY ("order_item_id") REFERENCES "public"."order_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "receipts" ADD CONSTRAINT "receipts_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "receipts" ADD CONSTRAINT "receipts_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reservations" ADD CONSTRAINT "reservations_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reservations" ADD CONSTRAINT "reservations_order_item_id_order_items_id_fk" FOREIGN KEY ("order_item_id") REFERENCES "public"."order_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reservations" ADD CONSTRAINT "reservations_lot_id_lots_id_fk" FOREIGN KEY ("lot_id") REFERENCES "public"."lots"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_lot_id_lots_id_fk" FOREIGN KEY ("lot_id") REFERENCES "public"."lots"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_order_item_id_order_items_id_fk" FOREIGN KEY ("order_item_id") REFERENCES "public"."order_items"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_items" ADD CONSTRAINT "issue_items_issue_id_issues_id_fk" FOREIGN KEY ("issue_id") REFERENCES "public"."issues"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_items" ADD CONSTRAINT "issue_items_order_item_id_order_items_id_fk" FOREIGN KEY ("order_item_id") REFERENCES "public"."order_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_items" ADD CONSTRAINT "issue_items_lot_id_lots_id_fk" FOREIGN KEY ("lot_id") REFERENCES "public"."lots"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issues" ADD CONSTRAINT "issues_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issues" ADD CONSTRAINT "issues_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issues" ADD CONSTRAINT "issues_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "return_items" ADD CONSTRAINT "return_items_return_id_returns_id_fk" FOREIGN KEY ("return_id") REFERENCES "public"."returns"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "return_items" ADD CONSTRAINT "return_items_order_item_id_order_items_id_fk" FOREIGN KEY ("order_item_id") REFERENCES "public"."order_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "return_items" ADD CONSTRAINT "return_items_lot_id_lots_id_fk" FOREIGN KEY ("lot_id") REFERENCES "public"."lots"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "returns" ADD CONSTRAINT "returns_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "returns" ADD CONSTRAINT "returns_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "returns" ADD CONSTRAINT "returns_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "cart_items_cart_position_idx" ON "cart_items" USING btree ("cart_id","position");--> statement-breakpoint
CREATE UNIQUE INDEX "carts_company_user_uq" ON "carts" USING btree ("company_id","user_id");--> statement-breakpoint
CREATE INDEX "carts_company_idx" ON "carts" USING btree ("company_id");--> statement-breakpoint
CREATE INDEX "clients_company_name_lower_idx" ON "clients" USING btree ("company_id",lower("name"));--> statement-breakpoint
CREATE INDEX "clients_company_phone_idx" ON "clients" USING btree ("company_id","phone");--> statement-breakpoint
CREATE INDEX "order_items_order_idx" ON "order_items" USING btree ("order_id");--> statement-breakpoint
CREATE INDEX "order_status_history_order_idx" ON "order_status_history" USING btree ("order_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "orders_number_uq" ON "orders" USING btree ("number");--> statement-breakpoint
CREATE UNIQUE INDEX "orders_company_request_uq" ON "orders" USING btree ("company_id","request_id");--> statement-breakpoint
CREATE INDEX "orders_company_created_idx" ON "orders" USING btree ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "orders_company_status_idx" ON "orders" USING btree ("company_id","status");--> statement-breakpoint
CREATE INDEX "supplier_order_items_supplier_order_idx" ON "supplier_order_items" USING btree ("supplier_order_id");--> statement-breakpoint
CREATE UNIQUE INDEX "supplier_order_items_order_item_uq" ON "supplier_order_items" USING btree ("supplier_order_id","order_item_id");--> statement-breakpoint
CREATE UNIQUE INDEX "supplier_orders_active_uq" ON "supplier_orders" USING btree ("order_id","supplier_id") WHERE "supplier_orders"."status" in ('draft', 'sent', 'confirmed', 'blocked_external');--> statement-breakpoint
CREATE INDEX "supplier_orders_company_status_idx" ON "supplier_orders" USING btree ("company_id","status");--> statement-breakpoint
CREATE INDEX "supplier_orders_order_idx" ON "supplier_orders" USING btree ("order_id");--> statement-breakpoint
CREATE INDEX "lots_company_remaining_idx" ON "lots" USING btree ("company_id","qty_remaining") WHERE "lots"."qty_remaining" > 0;--> statement-breakpoint
CREATE INDEX "lots_order_item_idx" ON "lots" USING btree ("order_item_id");--> statement-breakpoint
CREATE UNIQUE INDEX "receipt_items_receipt_order_item_uq" ON "receipt_items" USING btree ("receipt_id","order_item_id");--> statement-breakpoint
CREATE UNIQUE INDEX "receipts_order_uq" ON "receipts" USING btree ("order_id");--> statement-breakpoint
CREATE INDEX "receipts_company_status_idx" ON "receipts" USING btree ("company_id","status");--> statement-breakpoint
CREATE INDEX "reservations_order_item_idx" ON "reservations" USING btree ("order_item_id");--> statement-breakpoint
CREATE INDEX "reservations_company_status_idx" ON "reservations" USING btree ("company_id","status");--> statement-breakpoint
CREATE INDEX "stock_movements_company_created_idx" ON "stock_movements" USING btree ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "issue_items_issue_idx" ON "issue_items" USING btree ("issue_id");--> statement-breakpoint
CREATE UNIQUE INDEX "issues_number_uq" ON "issues" USING btree ("number");--> statement-breakpoint
CREATE INDEX "issues_order_idx" ON "issues" USING btree ("order_id");--> statement-breakpoint
CREATE INDEX "return_items_return_idx" ON "return_items" USING btree ("return_id");--> statement-breakpoint
CREATE UNIQUE INDEX "returns_number_uq" ON "returns" USING btree ("number");--> statement-breakpoint
CREATE INDEX "returns_order_idx" ON "returns" USING btree ("order_id","created_at");