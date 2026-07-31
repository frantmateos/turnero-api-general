import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';

const timestamptz = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

export const tenants = pgTable('tenants', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  schemaName: text('schema_name').unique().notNull(),
  plan: text('plan').default('trial').notNull(), // trial | active | expired | past_due | paused | canceled
  active: boolean('active').default(true).notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  slug: text('slug').unique().notNull(),
  // Slug público editable del link de auto-reserva (app.com/reservar/<booking_slug>).
  // Separado de `slug` (que está atado al schema name y es inmutable): la clínica
  // puede editarlo. Unique global porque la ruta pública resuelve el tenant por
  // este valor ANTES de conocer su schema. Nullable: solo se setea al activar.
  bookingSlug: text('booking_slug').unique(),
  trialEndsAt: timestamptz('trial_ends_at'),
  mpSubscriptionId: text('mp_subscription_id'),
  subscriptionStatus: text('subscription_status'), // pending | active | past_due | canceled | paused
  // Preapproval `pending` "en vuelo" para un reemplazo (cambio de tarjeta /
  // reactivación) cuando ya hay una suscripción vigente. Al autorizarse en MP,
  // el webhook la promociona a mp_subscription_id y cancela la anterior. En un
  // alta nueva sin suscripción previa la pending va directo a mp_subscription_id.
  mpPendingSubscriptionId: text('mp_pending_subscription_id'),
  // Email de MP con el que se creó la pending en vuelo (puede diferir del email
  // de mikangu). Se usa para saber si un reintento pide regenerar con otro email.
  mpPendingPayerEmail: text('mp_pending_payer_email'),
  // Momento en que se creó la pending en curso (alta nueva o reemplazo). Lo usa
  // el cron de conciliación para sincronizar pendings viejas y abandonar las que
  // llevan demasiado sin autorizarse. Se limpia al promover o cancelar la pending.
  mpPendingCreatedAt: timestamptz('mp_pending_created_at'),
  // Modelo "cobro propio" (Payments API): la tarjeta vive en MP bajo un customer;
  // acá guardamos solo las referencias (nunca el PAN). El cron dispara cada cobro.
  mpCustomerId: text('mp_customer_id'),
  mpCardId: text('mp_card_id'),
  // Ancla de recurrencia: cuándo toca el próximo cobro. Fuente de verdad del ciclo
  // (MP ya no gestiona la recurrencia en este modelo).
  nextChargeAt: timestamptz('next_charge_at'),
  // Reintentos del período en curso (se resetea al cobrar OK).
  billingRetryCount: integer('billing_retry_count').default(0).notNull(),
  pastDueAt: timestamptz('past_due_at'),
  // Fecha hasta la que el tenant conserva acceso tras cancelar (= next_payment_date
  // del período ya pagado). Mientras subscriptionStatus='canceled' y esta fecha es
  // futura, el tenant sigue activo; el job de expiración lo desactiva al vencer.
  subscriptionEndsAt: timestamptz('subscription_ends_at'),
  // Contraseña que protege las secciones sensibles (reportes + totales de caja).
  // Se carga manualmente en la DB, caso por caso: no hay UI para setearla. NULL
  // (el default) = sin candado, el tenant ve todo como siempre. Es un secreto
  // compartido del consultorio, NO una credencial de usuario: por eso vive acá y
  // no en `users`, y por eso NO se hashea (decisión explícita del dueño para
  // poder cargarla con un UPDATE directo). Nunca se devuelve por la API.
  reportsPassword: text('reports_password'),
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
  // El webhook también resuelve por la pending en vuelo antes de promocionarla.
  index('idx_tenants_mp_pending_subscription_id').on(t.mpPendingSubscriptionId),
]);

export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').references(() => tenants.id, { onDelete: 'cascade' }),
  email: text('email').unique().notNull(),
  passwordHash: text('password_hash'),
  role: text('role').notNull(), // owner | admin | staff (ver lib/permissions.ts)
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
  // Claim del aviso "tu tarjeta está por vencer" (job card-expiry-reminder).
  // Se limpia cuando cambia el vencimiento (tarjeta nueva = nuevo ciclo de aviso).
  expiryNotifiedAt: timestamptz('expiry_notified_at'),
  updatedAt: timestamptz('updated_at').defaultNow().notNull(),
});

// Vinculación OAuth de la cuenta de MercadoPago de cada tenant (MercadoPago
// Connect). Con estos tokens la plataforma crea cobros de seña EN NOMBRE del
// tenant: la plata cae directo en SU cuenta (no hay escrow). Los tokens se
// guardan CIFRADOS (AES-256-GCM, lib/crypto) porque son recuperables (hay que
// usarlos para llamar a la API de MP). Una fila por tenant: unique en tenant_id.
// Distinto de tenant_payment_method (que es la tarjeta con la que el tenant paga
// SU suscripción SaaS); acá el tenant es el COBRADOR, no el pagador.
export const tenantMpConnections = pgTable('tenant_mp_connection', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id')
    .notNull()
    .unique()
    .references(() => tenants.id, { onDelete: 'cascade' }),
  // user_id de MP del vendedor (collector). Sirve para verificar que una cuenta
  // no se reasigne a otro tenant y para diagnóstico.
  mpUserId: text('mp_user_id').notNull(),
  publicKey: text('public_key'),
  // access_token y refresh_token cifrados (formato iv:tag:ct de lib/crypto).
  accessTokenEnc: text('access_token_enc').notNull(),
  refreshTokenEnc: text('refresh_token_enc'),
  // Vencimiento del access_token (MP: 180 días). El job de conciliación lo
  // refresca proactivamente antes de que expire.
  tokenExpiresAt: timestamptz('token_expires_at'),
  scope: text('scope'),
  connectedAt: timestamptz('connected_at').defaultNow().notNull(),
  // Se setea al desvincular (revoke) sin borrar la fila, para auditoría.
  revokedAt: timestamptz('revoked_at'),
}, (t) => [
  index('idx_tenant_mp_connection_mp_user_id').on(t.mpUserId),
]);

// Log crudo de notificaciones de MercadoPago. Sirve para auditoría (qué mandó
// MP y qué hicimos) y para dedupe de reintentos. La idempotencia principal sigue
// siendo el patch por estado absoluto en webhook.ts; esto es una segunda barrera.
// `mpEventId` es el id de la notificación (query `id` o body `id`); puede venir
// null en algunos eventos, por eso el índice de dedupe es parcial (solo cuando
// hay id estable). El `payload` es el body crudo para poder reprocesar/auditar.
export const mpWebhookEvents = pgTable('mp_webhook_events', {
  id: uuid('id').primaryKey().defaultRandom(),
  mpEventId: text('mp_event_id'),
  topic: text('topic'), // subscription_preapproval | subscription_authorized_payment | ...
  resourceId: text('resource_id'), // data.id del recurso (preapproval / authorized_payment)
  signatureValid: boolean('signature_valid').notNull(),
  payload: jsonb('payload'),
  processingStatus: text('processing_status').notNull(), // received | processed | failed | ignored
  errorDetail: text('error_detail'),
  receivedAt: timestamptz('received_at').defaultNow().notNull(),
}, (t) => [
  // Dedupe de reintentos de MP: una misma notificación (topic+resource+eventId)
  // se procesa una sola vez. Parcial porque mp_event_id puede ser null (no
  // deduplicamos eventos sin id estable; caen a la idempotencia por estado).
  uniqueIndex('uq_mp_webhook_events_dedupe')
    .on(t.topic, t.resourceId, t.mpEventId)
    .where(sql`${t.mpEventId} is not null`),
]);

// Log de cada intento de cobro (modelo "cobro propio"). Auditoría + dunning +
// idempotencia (el unique de idempotency_key evita doble cobro ante reintentos
// del cron/webhook) + reporte. Una fila por intento.
export const billingCharges = pgTable('billing_charges', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id, { onDelete: 'cascade' }),
  mpPaymentId: text('mp_payment_id'),
  amount: integer('amount').notNull(),
  periodStart: timestamptz('period_start'), // inicio del período que cubre el cobro
  status: text('status').notNull(), // approved | rejected | in_process | error
  statusDetail: text('status_detail'), // cc_rejected_* | accredited | pending_challenge | ...
  kind: text('kind').notNull(), // initial | recurring | card_change
  // Clave de idempotencia = tenant:period[:attempt]; evita cobrar dos veces.
  idempotencyKey: text('idempotency_key').notNull().unique(),
  createdAt: timestamptz('created_at').defaultNow().notNull(),
}, (t) => [
  index('idx_billing_charges_tenant_id').on(t.tenantId),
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
export type MpWebhookEvent = typeof mpWebhookEvents.$inferSelect;
export type BillingCharge = typeof billingCharges.$inferSelect;
export type TenantMpConnection = typeof tenantMpConnections.$inferSelect;
