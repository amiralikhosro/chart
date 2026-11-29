CREATE INDEX "alert_event_alert_idx" ON "alert_event" USING btree ("alert_id");--> statement-breakpoint
CREATE INDEX "alert_event_fired_idx" ON "alert_event" USING btree ("fired_at");--> statement-breakpoint
CREATE INDEX "paper_fill_order_idx" ON "paper_fill" USING btree ("order_id");--> statement-breakpoint
CREATE INDEX "paper_order_oco_open_idx" ON "paper_order" USING btree ("oco_group") WHERE "paper_order"."status" = 'open';