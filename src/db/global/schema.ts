import { boolean, index, integer, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';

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
  pastDueAt: timestamptz('past_due_at'),
  // Fecha hasta la que el tenant conserva acceso tras cancelar (= next_payment_date
  // del período ya pagado). Mientras subscriptionStatus='canceled' y esta fecha es
  // futura, el tenant sigue activo; el job de expiración lo desactiva al vencer.
  subscriptionEndsAt: timestamptz('subscription_ends_at'),
  trialReminderSentAt: timestamptz('trial_reminder_sent_at'),
  // Claim del email inmediato de pago rechazado (dunning): evita reenviarlo en
  // cada reintento de MP. Se limpia al recuperar el pago (volver a active).
  pastDueReminderSentAt: timestamptz('past_due_reminder_sent_at'),
  // Claim del "último aviso" antes de suspender por fin de gracia. Se limpia al
  // recuperar el pago.
  pastDueFinalNoticeSentAt: timestamptz('past_due_final_notice_sent_at'),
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
}, (t) => [
  // Lookups por token/id externo en login: sin índice son seq scans de una
  // tabla que crece con el total de tenants.
  index('idx_users_google_id').on(t.googleId),
  index('idx_users_password_reset_token').on(t.passwordResetToken),
]);

// Método de pago no sensible asociado al tenant: solo datos que PCI permite
// almacenar (marca, últimos 4 dígitos, vencimiento) para mostrarle al cliente
// qué tarjeta quedó cobrando. NUNCA el PAN completo, el CVV ni el card token.
// Una fila por tenant (la tarjeta vigente): unique en tenant_id para upsert.
export const tenantPaymentMethods = pgTable('tenant_payment_method', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id')
    .notNull()
    .unique()
    .references(() => tenants.id, { onDelete: 'cascade' }),
  brand: text('brand'), // visa | master | amex | ...
  lastFour: text('last_four'), // "0604"
  expMonth: integer('exp_month'), // 1-12
  expYear: integer('exp_year'), // 2030
  updatedAt: timestamptz('updated_at').defaultNow().notNull(),
});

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

// Índice global de mensajes de WhatsApp salientes. Los eventos del webhook
// (delivered/read/failed) traen solo el wamid, sin contexto de tenant: esta
// tabla los rutea al schema correcto. También cuenta los envíos del día contra
// el tier de destinatarios de Meta (250/día inicial, WHATSAPP_DAILY_LIMIT).
export const whatsappMessageIndex = pgTable('whatsapp_message_index', {
  waMessageId: text('wa_message_id').primaryKey(),
  tenantSchema: text('tenant_schema').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
}, (t) => [
  index('idx_whatsapp_message_index_created_at').on(t.createdAt),
]);

export type Tenant = typeof tenants.$inferSelect;
export type User = typeof users.$inferSelect;
export type TenantPaymentMethod = typeof tenantPaymentMethods.$inferSelect;
export type RefreshToken = typeof refreshTokens.$inferSelect;
