CREATE TYPE "public"."paper_order_status" AS ENUM('open', 'filled', 'cancelled', 'rejected');--> statement-breakpoint
CREATE TYPE "public"."paper_order_type" AS ENUM('market', 'limit', 'stop');--> statement-breakpoint
CREATE TYPE "public"."paper_side" AS ENUM('buy', 'sell');--> statement-breakpoint
CREATE TABLE "paper_account" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"currency" text DEFAULT 'USDT' NOT NULL,
	"balance" double precision NOT NULL,
	"initial_balance" double precision NOT NULL,
	"fee_rate" double precision DEFAULT 0.001 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "paper_account_user_id_unique" UNIQUE("user_id")
);
--> statement-breakpoint
CREATE TABLE "paper_fill" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"account_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"ticker" text NOT NULL,
	"side" "paper_side" NOT NULL,
	"qty" double precision NOT NULL,
	"price" double precision NOT NULL,
	"fee" double precision NOT NULL,
	"realized_pnl" double precision NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "paper_order" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"account_id" uuid NOT NULL,
	"ticker" text NOT NULL,
	"side" "paper_side" NOT NULL,
	"type" "paper_order_type" NOT NULL,
	"qty" double precision NOT NULL,
	"limit_price" double precision,
	"stop_price" double precision,
	"take_profit" double precision,
	"stop_loss" double precision,
	"reduce_only" boolean DEFAULT false NOT NULL,
	"parent_id" uuid,
	"oco_group" uuid,
	"status" "paper_order_status" DEFAULT 'open' NOT NULL,
	"filled_qty" double precision DEFAULT 0 NOT NULL,
	"filled_price" double precision,
	"reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "paper_position" (
	"account_id" uuid NOT NULL,
	"ticker" text NOT NULL,
	"qty" double precision NOT NULL,
	"avg_price" double precision NOT NULL,
	"opened_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "paper_position_account_id_ticker_pk" PRIMARY KEY("account_id","ticker")
);
--> statement-breakpoint
ALTER TABLE "paper_account" ADD CONSTRAINT "paper_account_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "paper_fill" ADD CONSTRAINT "paper_fill_account_id_paper_account_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."paper_account"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "paper_fill" ADD CONSTRAINT "paper_fill_order_id_paper_order_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."paper_order"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "paper_order" ADD CONSTRAINT "paper_order_account_id_paper_account_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."paper_account"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "paper_position" ADD CONSTRAINT "paper_position_account_id_paper_account_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."paper_account"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "paper_fill_account_created_idx" ON "paper_fill" USING btree ("account_id","created_at");--> statement-breakpoint
CREATE INDEX "paper_order_account_status_idx" ON "paper_order" USING btree ("account_id","status");--> statement-breakpoint
CREATE INDEX "paper_order_open_idx" ON "paper_order" USING btree ("status","ticker");