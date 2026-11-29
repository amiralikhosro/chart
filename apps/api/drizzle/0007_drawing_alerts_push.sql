ALTER TYPE "public"."alert_kind" ADD VALUE 'drawing';--> statement-breakpoint
CREATE TABLE "push_subscription" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"endpoint" text NOT NULL,
	"p256dh" text NOT NULL,
	"auth" text NOT NULL,
	"user_agent" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "push_subscription_endpoint_unique" UNIQUE("endpoint")
);
--> statement-breakpoint
ALTER TABLE "alert" DROP CONSTRAINT "alert_kind_fields";--> statement-breakpoint
ALTER TABLE "alert" ADD COLUMN "line" jsonb;--> statement-breakpoint
ALTER TABLE "alert" ADD COLUMN "drawing_id" text;--> statement-breakpoint
ALTER TABLE "push_subscription" ADD CONSTRAINT "push_subscription_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "push_subscription_user_idx" ON "push_subscription" USING btree ("user_id");--> statement-breakpoint
ALTER TABLE "alert" ADD CONSTRAINT "alert_kind_fields" CHECK (("alert"."kind" = 'price' AND "alert"."condition" IS NOT NULL AND "alert"."price" IS NOT NULL)
        OR ("alert"."kind" = 'script' AND "alert"."interval" IS NOT NULL AND "alert"."script_source" IS NOT NULL
            AND "alert"."alert_index" IS NOT NULL)
        OR ("alert"."kind"::text = 'drawing' AND "alert"."condition" IS NOT NULL AND "alert"."line" IS NOT NULL));