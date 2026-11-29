CREATE TYPE "public"."alert_condition" AS ENUM('crossing', 'crossing_up', 'crossing_down', 'greater_than', 'less_than');--> statement-breakpoint
CREATE TYPE "public"."alert_frequency" AS ENUM('once', 'every_time');--> statement-breakpoint
CREATE TYPE "public"."alert_status" AS ENUM('active', 'triggered', 'paused');--> statement-breakpoint
CREATE TABLE "alert" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"ticker" text NOT NULL,
	"condition" "alert_condition" NOT NULL,
	"price" double precision NOT NULL,
	"frequency" "alert_frequency" DEFAULT 'once' NOT NULL,
	"message" text DEFAULT '' NOT NULL,
	"webhook_url" text,
	"webhook_secret" text NOT NULL,
	"status" "alert_status" DEFAULT 'active' NOT NULL,
	"last_triggered_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "alert_event" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"alert_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"ticker" text NOT NULL,
	"condition" "alert_condition" NOT NULL,
	"level" double precision NOT NULL,
	"price" double precision NOT NULL,
	"message" text DEFAULT '' NOT NULL,
	"fired_at" timestamp with time zone DEFAULT now() NOT NULL,
	"webhook_status" smallint
);
--> statement-breakpoint
ALTER TABLE "alert" ADD CONSTRAINT "alert_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "alert_event" ADD CONSTRAINT "alert_event_alert_id_alert_id_fk" FOREIGN KEY ("alert_id") REFERENCES "public"."alert"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "alert_event" ADD CONSTRAINT "alert_event_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "alert_user_idx" ON "alert" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "alert_active_ticker_idx" ON "alert" USING btree ("status","ticker");--> statement-breakpoint
CREATE INDEX "alert_event_user_fired_idx" ON "alert_event" USING btree ("user_id","fired_at");