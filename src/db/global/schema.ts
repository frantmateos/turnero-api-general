import { boolean, index, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';

const timestamptz = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

export const tenants = pgTable('tenants', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  schemaName: text('schema_name').unique().notNull(),
  plan: text('plan').default('trial').notNull(), // trial | active | suspended | cancelled
  active: boolean('active').default(true).notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  slug: text('slug').unique().notNull(),
  trialEndsAt: timestamptz('trial_ends_at'),
  mpSubscriptionId: text('mp_subscription_id'),
  subscriptionStatus: text('subscription_status'), // trialing | active | past_due | canceled | paused
  trialReminderSentAt: timestamptz('trial_reminder_sent_at'),
}, (t) => [
  // El webhook de MP busca el tenant por mp_subscription_id en cada evento.
  index('idx_tenants_mp_subscription_id').on(t.mpSubscriptionId),
]);

export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').references(() => tenants.id, { onDelete: 'cascade' }),
  email: text('email').unique().notNull(),
  passwordHash: text('password_hash'),
  role: text('role').notNull(), // owner | admin | receptionist
  firstName: text('first_name').notNull(),
  lastName: text('last_name').notNull(),
  active: boolean('active').default(true).notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  emailVerified: boolean('email_verified').default(false).notNull(),
  emailVerificationToken: text('email_verification_token'),
  emailVerificationExpiresAt: timestamptz('email_verification_expires_at'),
  passwordResetToken: text('password_reset_token'),
  passwordResetExpiresAt: timestamptz('password_reset_expires_at'),
  googleId: text('google_id'),
});

export type Tenant = typeof tenants.$inferSelect;
export type User = typeof users.$inferSelect;
