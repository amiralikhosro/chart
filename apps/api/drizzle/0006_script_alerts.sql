CREATE TYPE "public"."alert_kind" AS ENUM('price', 'script');--> statement-breakpoint
ALTER TABLE "alert" ALTER COLUMN "condition" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "alert" ALTER COLUMN "price" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "alert_event" ALTER COLUMN "condition" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "alert_event" ALTER COLUMN "level" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "alert" ADD COLUMN "kind" "alert_kind" DEFAULT 'price' NOT NULL;--> statement-breakpoint
ALTER TABLE "alert" ADD COLUMN "interval" text;--> statement-breakpoint
ALTER TABLE "alert" ADD COLUMN "script_name" text;--> statement-breakpoint
ALTER TABLE "alert" ADD COLUMN "script_source" text;--> statement-breakpoint
ALTER TABLE "alert" ADD COLUMN "script_inputs" jsonb;--> statement-breakpoint
ALTER TABLE "alert" ADD COLUMN "alert_index" smallint;--> statement-breakpoint
ALTER TABLE "alert" ADD CONSTRAINT "alert_kind_fields" CHECK (("alert"."kind" = 'price' AND "alert"."condition" IS NOT NULL AND "alert"."price" IS NOT NULL)
        OR ("alert"."kind" = 'script' AND "alert"."interval" IS NOT NULL AND "alert"."script_source" IS NOT NULL
            AND "alert"."alert_index" IS NOT NULL));