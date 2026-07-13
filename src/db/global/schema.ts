import {
  boolean,
  index,
  pgTable,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';

const timestamptz = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

export const tenants = pgTable('tenants', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  schemaName: text('schema_name').unique().notNull(),
  active: boolean('active').default(true).notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  slug: text('slug').unique().notNull(),
  // Suscripción MP (checkout hosteado). `mpSubscriptionId` guarda el id del
  // preapproval; `subscriptionStatus` su estado. El webhook los sincroniza.
  // No gatea el acceso todavía (solo tracking).
  mpSubscriptionId: text('mp_subscription_id'),
  subscriptionStatus: text('subscription_status'), // pending | authorized | paused | cancelled
}, (t) => [
  // El webhook resuelve el tenant por el id del preapproval en cada evento.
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
}, (t) => [
  // Lookups por token/id externo en login: sin índice son seq scans de una
  // tabla que crece con el total de tenants.
  index('idx_users_google_id').on(t.googleId),
  index('idx_users_password_reset_token').on(t.passwordResetToken),
]);

// Refresh tokens de sesión. Se persiste solo el sha256 del token opaco (el
// plano solo lo tiene el cliente). Las filas rotadas quedan con revoked_at en
// vez de borrarse: si alguien presenta un token ya rotado (robo + reuso) se
// detecta y se revoca toda la familia. family_id agrupa la cadena de rotaciones
// de un mismo login.
export const refreshTokens = pgTable('refresh_tokens', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  tokenHash: text('token_hash').unique().notNull(),
  familyId: uuid('family_id').notNull(),
  expiresAt: timestamptz('expires_at').notNull(),
  revokedAt: timestamptz('revoked_at'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
}, (t) => [
  index('idx_refresh_tokens_user_id').on(t.userId),
  index('idx_refresh_tokens_family_id').on(t.familyId),
]);

export type Tenant = typeof tenants.$inferSelect;
export type User = typeof users.$inferSelect;
export type RefreshToken = typeof refreshTokens.$inferSelect;
