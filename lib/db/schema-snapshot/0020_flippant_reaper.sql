ALTER TABLE "mena_products" ADD COLUMN "post_text" text;--> statement-breakpoint
ALTER TABLE "mena_products" ADD COLUMN "post_text_source" text;--> statement-breakpoint
ALTER TABLE "mena_products" ADD COLUMN "post_text_meta" jsonb;--> statement-breakpoint
ALTER TABLE "mena_products" ADD COLUMN "post_text_updated_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "mena_products" ADD CONSTRAINT "mena_products_post_text_check" CHECK ("mena_products"."post_text_source" IS NULL OR "mena_products"."post_text_source" IN ('ai', 'manual'));--> statement-breakpoint
ALTER TABLE "mena_products" ADD CONSTRAINT "mena_products_post_text_pair_check" CHECK (("mena_products"."post_text" IS NULL) = ("mena_products"."post_text_source" IS NULL));