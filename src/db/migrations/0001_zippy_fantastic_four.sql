ALTER TABLE "tenants" ADD COLUMN "mp_subscription_id" text;--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "subscription_status" text;--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "trial_reminder_sent_at" timestamp with time zone;