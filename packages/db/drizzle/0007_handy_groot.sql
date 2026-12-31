ALTER TABLE "supplier_connections" DROP CONSTRAINT "supplier_connections_supplier_id_check";--> statement-breakpoint
ALTER TABLE "supplier_routes" DROP CONSTRAINT "supplier_routes_supplier_id_check";--> statement-breakpoint
ALTER TABLE "quote_offers" DROP CONSTRAINT "quote_offers_supplier_id_check";--> statement-breakpoint
ALTER TABLE "quote_sources" DROP CONSTRAINT "quote_sources_supplier_id_check";--> statement-breakpoint
ALTER TABLE "cart_items" DROP CONSTRAINT "cart_items_supplier_id_check";--> statement-breakpoint
ALTER TABLE "order_items" DROP CONSTRAINT "order_items_supplier_id_check";--> statement-breakpoint
ALTER TABLE "supplier_orders" DROP CONSTRAINT "supplier_orders_supplier_id_check";--> statement-breakpoint
ALTER TABLE "returns" DROP CONSTRAINT "returns_supplier_id_check";--> statement-breakpoint
ALTER TABLE "supplier_connections" ADD CONSTRAINT "supplier_connections_supplier_id_check" CHECK ("supplier_connections"."supplier_id" in ('rossko', 'voskhod', 'unicon', 'forum', 'atrust', 'tiss', 'megaros', 'armtek'));--> statement-breakpoint
ALTER TABLE "supplier_routes" ADD CONSTRAINT "supplier_routes_supplier_id_check" CHECK ("supplier_routes"."supplier_id" in ('rossko', 'voskhod', 'unicon', 'forum', 'atrust', 'tiss', 'megaros', 'armtek'));--> statement-breakpoint
ALTER TABLE "quote_offers" ADD CONSTRAINT "quote_offers_supplier_id_check" CHECK ("quote_offers"."supplier_id" in ('rossko', 'voskhod', 'unicon', 'forum', 'atrust', 'tiss', 'megaros', 'armtek'));--> statement-breakpoint
ALTER TABLE "quote_sources" ADD CONSTRAINT "quote_sources_supplier_id_check" CHECK ("quote_sources"."supplier_id" in ('rossko', 'voskhod', 'unicon', 'forum', 'atrust', 'tiss', 'megaros', 'armtek'));--> statement-breakpoint
ALTER TABLE "cart_items" ADD CONSTRAINT "cart_items_supplier_id_check" CHECK ("cart_items"."supplier_id" is null or "cart_items"."supplier_id" in ('rossko', 'voskhod', 'unicon', 'forum', 'atrust', 'tiss', 'megaros', 'armtek'));--> statement-breakpoint
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_supplier_id_check" CHECK ("order_items"."supplier_id" is null or "order_items"."supplier_id" in ('rossko', 'voskhod', 'unicon', 'forum', 'atrust', 'tiss', 'megaros', 'armtek'));--> statement-breakpoint
ALTER TABLE "supplier_orders" ADD CONSTRAINT "supplier_orders_supplier_id_check" CHECK ("supplier_orders"."supplier_id" in ('rossko', 'voskhod', 'unicon', 'forum', 'atrust', 'tiss', 'megaros', 'armtek'));--> statement-breakpoint
ALTER TABLE "returns" ADD CONSTRAINT "returns_supplier_id_check" CHECK ("returns"."supplier_id" is null or "returns"."supplier_id" in ('rossko', 'voskhod', 'unicon', 'forum', 'atrust', 'tiss', 'megaros', 'armtek'));