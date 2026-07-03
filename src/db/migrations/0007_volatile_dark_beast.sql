ALTER TABLE "tenants" ADD COLUMN "subscription_ends_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "past_due_reminder_sent_at" timestamp with time zone;
