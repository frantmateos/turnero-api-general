CREATE TABLE "mp_webhook_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"mp_event_id" text,
	"topic" text,
	"resource_id" text,
	"signature_valid" boolean NOT NULL,
	"payload" jsonb,
	"processing_status" text NOT NULL,
	"error_detail" text,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "mp_pending_subscription_id" text;--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "mp_pending_payer_email" text;--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "mp_pending_created_at" timestamp with time zone;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_mp_webhook_events_dedupe" ON "mp_webhook_events" USING btree ("topic","resource_id","mp_event_id") WHERE "mp_webhook_events"."mp_event_id" is not null;--> statement-breakpoint
CREATE INDEX "idx_tenants_mp_pending_subscription_id" ON "tenants" USING btree ("mp_pending_subscription_id");