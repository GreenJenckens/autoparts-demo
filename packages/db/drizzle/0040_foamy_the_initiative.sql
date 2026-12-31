ALTER TABLE "supplier_connections" DROP CONSTRAINT "supplier_connections_supplier_id_check";--> statement-breakpoint
ALTER TABLE "supplier_routes" DROP CONSTRAINT "supplier_routes_supplier_id_check";--> statement-breakpoint
ALTER TABLE "supplier_price_sources" DROP CONSTRAINT "supplier_price_sources_supplier_id_check";--> statement-breakpoint
ALTER TABLE "cart_items" DROP CONSTRAINT "cart_items_supplier_id_check";--> statement-breakpoint
ALTER TABLE "order_items" DROP CONSTRAINT "order_items_supplier_id_check";--> statement-breakpoint
ALTER TABLE "supplier_orders" DROP CONSTRAINT "supplier_orders_supplier_id_check";--> statement-breakpoint
ALTER TABLE "returns" DROP CONSTRAINT "returns_supplier_id_check";--> statement-breakpoint
ALTER TABLE "supplier_connections" ADD CONSTRAINT "supplier_connections_supplier_id_check" CHECK ("supplier_connections"."supplier_id" in ('rossko', 'voskhod', 'unicon', 'forum', 'atrust', 'tiss', 'megaros', 'armtek', 'partkom', 'partkom_alt'));--> statement-breakpoint
ALTER TABLE "supplier_routes" ADD CONSTRAINT "supplier_routes_supplier_id_check" CHECK ("supplier_routes"."supplier_id" in ('rossko', 'voskhod', 'unicon', 'forum', 'atrust', 'tiss', 'megaros', 'armtek', 'partkom', 'partkom_alt'));--> statement-breakpoint
ALTER TABLE "supplier_price_sources" ADD CONSTRAINT "supplier_price_sources_supplier_id_check" CHECK (supplier_id in ('rossko', 'voskhod', 'unicon', 'forum', 'atrust', 'tiss', 'megaros', 'armtek', 'partkom', 'partkom_alt'));--> statement-breakpoint
ALTER TABLE "cart_items" ADD CONSTRAINT "cart_items_supplier_id_check" CHECK ("cart_items"."supplier_id" is null or "cart_items"."supplier_id" in ('rossko', 'voskhod', 'unicon', 'forum', 'atrust', 'tiss', 'megaros', 'armtek', 'partkom', 'partkom_alt'));--> statement-breakpoint
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_supplier_id_check" CHECK ("order_items"."supplier_id" is null or "order_items"."supplier_id" in ('rossko', 'voskhod', 'unicon', 'forum', 'atrust', 'tiss', 'megaros', 'armtek', 'partkom', 'partkom_alt'));--> statement-breakpoint
ALTER TABLE "supplier_orders" ADD CONSTRAINT "supplier_orders_supplier_id_check" CHECK ("supplier_orders"."supplier_id" in ('rossko', 'voskhod', 'unicon', 'forum', 'atrust', 'tiss', 'megaros', 'armtek', 'partkom', 'partkom_alt'));--> statement-breakpoint
ALTER TABLE "returns" ADD CONSTRAINT "returns_supplier_id_check" CHECK ("returns"."supplier_id" is null or "returns"."supplier_id" in ('rossko', 'voskhod', 'unicon', 'forum', 'atrust', 'tiss', 'megaros', 'armtek', 'partkom', 'partkom_alt'));