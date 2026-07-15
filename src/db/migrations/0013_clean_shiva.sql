ALTER TABLE "tenants" ADD COLUMN "booking_slug" text;--> statement-breakpoint
ALTER TABLE "tenants" ADD CONSTRAINT "tenants_booking_slug_unique" UNIQUE("booking_slug");