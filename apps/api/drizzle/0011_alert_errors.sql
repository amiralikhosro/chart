ALTER TABLE "alert" ADD COLUMN "error" text;--> statement-breakpoint
ALTER TABLE "alert" ADD COLUMN "armed_at" timestamp with time zone DEFAULT now() NOT NULL;