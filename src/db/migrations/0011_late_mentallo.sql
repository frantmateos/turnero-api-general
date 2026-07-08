CREATE TABLE "billing_charges" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"mp_payment_id" text,
	"amount" integer NOT NULL,
	"period_start" timestamp with time zone,
	"status" text NOT NULL,
	"status_detail" text,
	"kind" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "billing_charges_idempotency_key_unique" UNIQUE("idempotency_key")
);
--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "mp_customer_id" text;--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "mp_card_id" text;--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "next_charge_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "billing_retry_count" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "billing_charges" ADD CONSTRAINT "billing_charges_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_billing_charges_tenant_id" ON "billing_charges" USING btree ("tenant_id");