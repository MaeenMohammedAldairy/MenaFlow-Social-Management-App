ALTER TABLE "mena_whatsapp_group_selections" ALTER COLUMN "product_auto_extract" SET DEFAULT true;--> statement-breakpoint
ALTER TABLE "mena_whatsapp_connections" ADD COLUMN "unlinked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "mena_products" ADD COLUMN "price_north" numeric(12, 2);--> statement-breakpoint
ALTER TABLE "mena_products" ADD COLUMN "currency_north" text;--> statement-breakpoint
ALTER TABLE "mena_products" ADD COLUMN "price_south" numeric(12, 2);--> statement-breakpoint
ALTER TABLE "mena_products" ADD COLUMN "currency_south" text;--> statement-breakpoint
ALTER TABLE "mena_products" ADD CONSTRAINT "mena_products_price_north_check" CHECK ("mena_products"."price_north" IS NULL OR ("mena_products"."price_north" >= 0 AND "mena_products"."currency_north" IS NOT NULL));--> statement-breakpoint
ALTER TABLE "mena_products" ADD CONSTRAINT "mena_products_currency_north_check" CHECK ("mena_products"."currency_north" IS NULL OR "mena_products"."currency_north" ~ '^[A-Z]{3}$');--> statement-breakpoint
ALTER TABLE "mena_products" ADD CONSTRAINT "mena_products_price_south_check" CHECK ("mena_products"."price_south" IS NULL OR ("mena_products"."price_south" >= 0 AND "mena_products"."currency_south" IS NOT NULL));--> statement-breakpoint
ALTER TABLE "mena_products" ADD CONSTRAINT "mena_products_currency_south_check" CHECK ("mena_products"."currency_south" IS NULL OR "mena_products"."currency_south" ~ '^[A-Z]{3}$');