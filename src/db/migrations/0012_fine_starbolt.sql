ALTER TABLE "billing_charges" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "mp_webhook_events" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "tenant_payment_method" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
DROP TABLE "billing_charges" CASCADE;--> statement-breakpoint
DROP TABLE "mp_webhook_events" CASCADE;--> statement-breakpoint
DROP TABLE "tenant_payment_method" CASCADE;--> statement-breakpoint
DROP INDEX "idx_tenants_mp_subscription_id";--> statement-breakpoint
DROP INDEX "idx_tenants_mp_pending_subscription_id";--> statement-breakpoint
ALTER TABLE "tenants" DROP COLUMN "plan";--> statement-breakpoint
ALTER TABLE "tenants" DROP COLUMN "trial_ends_at";--> statement-breakpoint
ALTER TABLE "tenants" DROP COLUMN "mp_subscription_id";--> statement-breakpoint
ALTER TABLE "tenants" DROP COLUMN "subscription_status";--> statement-breakpoint
ALTER TABLE "tenants" DROP COLUMN "mp_pending_subscription_id";--> statement-breakpoint
ALTER TABLE "tenants" DROP COLUMN "mp_pending_payer_email";--> statement-breakpoint
ALTER TABLE "tenants" DROP COLUMN "mp_pending_created_at";--> statement-breakpoint
ALTER TABLE "tenants" DROP COLUMN "mp_customer_id";--> statement-breakpoint
ALTER TABLE "tenants" DROP COLUMN "mp_card_id";--> statement-breakpoint
ALTER TABLE "tenants" DROP COLUMN "next_charge_at";--> statement-breakpoint
ALTER TABLE "tenants" DROP COLUMN "billing_retry_count";--> statement-breakpoint
ALTER TABLE "tenants" DROP COLUMN "past_due_at";--> statement-breakpoint
ALTER TABLE "tenants" DROP COLUMN "subscription_ends_at";--> statement-breakpoint
ALTER TABLE "tenants" DROP COLUMN "trial_reminder_sent_at";--> statement-breakpoint
ALTER TABLE "tenants" DROP COLUMN "past_due_reminder_sent_at";--> statement-breakpoint
ALTER TABLE "tenants" DROP COLUMN "past_due_final_notice_sent_at";