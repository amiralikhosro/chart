CREATE TYPE "public"."script_visibility" AS ENUM('private', 'public');--> statement-breakpoint
CREATE TABLE "script" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"source" text NOT NULL,
	"visibility" "script_visibility" DEFAULT 'private' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "script" ADD CONSTRAINT "script_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "script_user_idx" ON "script" USING btree ("user_id","updated_at");--> statement-breakpoint
CREATE INDEX "script_public_idx" ON "script" USING btree ("visibility","updated_at");