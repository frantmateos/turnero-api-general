CREATE TABLE "whatsapp_message_index" (
	"wa_message_id" text PRIMARY KEY NOT NULL,
	"tenant_schema" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "idx_whatsapp_message_index_created_at" ON "whatsapp_message_index" USING btree ("created_at");