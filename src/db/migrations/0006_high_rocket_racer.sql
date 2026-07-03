CREATE INDEX "idx_users_google_id" ON "users" USING btree ("google_id");--> statement-breakpoint
CREATE INDEX "idx_users_password_reset_token" ON "users" USING btree ("password_reset_token");