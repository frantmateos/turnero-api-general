import { sql } from 'drizzle-orm';
import {
  boolean,
  date,
  index,
  integer,
  numeric,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

// Timestamps with timezone: for exact moments in time (payments, events).
// Timestamps without timezone (timestamp): only for created_at audit columns.
const timestamptz = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

// Per-tenant tables. No schema prefix — resolved dynamically via
// `SET search_path = tenant_xxx, public` per request.

export const employees = pgTable('employees', {
  id: uuid('id').primaryKey().defaultRandom(),
  firstName: text('first_name').notNull(),
  lastName: text('last_name').notNull(),
  active: boolean('active').default(true).notNull(),
  color: text('color'),
  shift: text('shift'), // 'morning' | 'afternoon' | 'both'
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const treatments = pgTable('treatments', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  description: text('description'),
  durationMinutes: integer('duration_minutes').default(60).notNull(),
  price: numeric('price', { precision: 10, scale: 2 }).notNull(),
  active: boolean('active').default(true).notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  // Override de seña por tratamiento (pisa la política global de la clínica).
  // NULL = heredar política global; fixed | percent | full
  depositMode: text('deposit_mode'),
  // Valor asociado al modo: monto en 'fixed', porcentaje (0-100) en 'percent'.
  depositValue: numeric('deposit_value', { precision: 10, scale: 2 }),
});

export const clients = pgTable('clients', {
  id: uuid('id').primaryKey().defaultRandom(),
  firstName: text('first_name').notNull(),
  lastName: text('last_name').notNull(),
  phone: text('phone'),
  email: text('email'),
  birthDate: date('birth_date'),
  notes: text('notes'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  deletedAt: timestamp('deleted_at'),
});

export const packages = pgTable('packages', {
  id: uuid('id').primaryKey().defaultRandom(),
  clientId: uuid('client_id')
    .references(() => clients.id)
    .notNull(),
  name: text('name').default('').notNull(),
  totalSessions: integer('total_sessions').notNull(),
  usedSessions: integer('used_sessions').default(0).notNull(),
  totalPrice: numeric('total_price', { precision: 10, scale: 2 }).notNull(),
  // full_payment | per_session
  paymentMode: text('payment_mode')
    .$type<'full_payment' | 'per_session'>()
    .default('full_payment')
    .notNull(),
  purchaseDate: date('purchase_date')
    .notNull()
    .default(sql`CURRENT_DATE`),
  active: boolean('active').default(true).notNull(),
  // active | completed | cancelled
  status: text('status').$type<'active' | 'completed' | 'cancelled'>().default('active').notNull(),
  notes: text('notes'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  deletedAt: timestamp('deleted_at'),
});

// Treatments allowed per package: defines which treatments can consume sessions
// from the pool. A package has 1 or more.
export const packageTreatments = pgTable(
  'package_treatments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    packageId: uuid('package_id')
      .references(() => packages.id, { onDelete: 'cascade' })
      .notNull(),
    treatmentId: uuid('treatment_id')
      .references(() => treatments.id)
      .notNull(),
    sessionsCount: integer('sessions_count').default(1).notNull(),
    sessionsUsed: integer('sessions_used').default(0).notNull(),
  },
  (t) => ({
    uniqPackageTreatment: unique().on(t.packageId, t.treatmentId),
  }),
);

// Reusable package definitions (tenant-level catalog). A template is instantiated
// into a per-client `packages` row when assigned. Sessions are tracked per treatment.
export const packageTemplates = pgTable('package_templates', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  description: text('description'),
  basePrice: numeric('base_price', { precision: 10, scale: 2 }),
  isActive: boolean('is_active').default(true).notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  deletedAt: timestamp('deleted_at'),
});

export const packageTemplateTreatments = pgTable(
  'package_template_treatments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    packageTemplateId: uuid('package_template_id')
      .references(() => packageTemplates.id, { onDelete: 'cascade' })
      .notNull(),
    treatmentId: uuid('treatment_id')
      .references(() => treatments.id)
      .notNull(),
    sessionsCount: integer('sessions_count').notNull(),
  },
  (t) => ({
    uniqTemplateTreatment: unique().on(t.packageTemplateId, t.treatmentId),
  }),
);

export const appointments = pgTable('appointments', {
  id: uuid('id').primaryKey().defaultRandom(),
  clientId: uuid('client_id').references(() => clients.id), // nullable
  treatmentId: uuid('treatment_id')
    .references(() => treatments.id)
    .notNull(),
  employeeId: uuid('employee_id').references(() => employees.id), // nullable
  packageId: uuid('package_id').references(() => packages.id), // nullable
  packageTreatmentId: uuid('package_treatment_id').references(() => packageTreatments.id), // nullable
  room: integer('room').notNull(), // 1 to N
  datetime: timestamp('datetime', { withTimezone: true }).notNull(),
  durationMinutes: integer('duration_minutes').notNull(),
  // Two independent dimensions:
  attendance: text('attendance').default('expected').notNull(),
  // expected | present | absent
  paymentStatus: text('payment_status').default('unpaid').notNull(),
  // unpaid | partial | paid | covered_by_package
  amountPaid: numeric('amount_paid', { precision: 10, scale: 2 }).default('0').notNull(),
  price: numeric('price', { precision: 10, scale: 2 }),
  notes: text('notes'),
  // Cuándo se envió el recordatorio por email (NULL = no enviado). Idempotencia.
  reminderSentAt: timestamp('reminder_sent_at', { withTimezone: true }),
  // Respuesta del paciente al recordatorio de WhatsApp, denormalizada acá para
  // que la agenda la muestre sin JOIN. none | confirmed | declined.
  confirmationStatus: text('confirmation_status').default('none').notNull(),
  confirmationAt: timestamp('confirmation_at', { withTimezone: true }),
  // Estado de la seña denormalizado para mostrarlo en la agenda sin JOIN.
  // none | pending | paid | refunded | expired
  depositStatus: text('deposit_status').default('none').notNull(),
  depositAmount: numeric('deposit_amount', { precision: 10, scale: 2 }),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

// Recordatorios por WhatsApp: una fila por mensaje enviado u omitido. Es a la
// vez el claim de idempotencia del motor de envío (índice único parcial por
// turno+offset) y la fuente de las estadísticas. `superseded` invalida filas
// al reprogramar el turno, habilitando el re-envío para la fecha nueva.
export const reminderMessages = pgTable(
  'reminder_messages',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    appointmentId: uuid('appointment_id')
      .references(() => appointments.id, { onDelete: 'cascade' })
      .notNull(),
    offsetHours: integer('offset_hours').notNull(),
    templateKey: text('template_key').notNull(),
    phone: text('phone').notNull(),
    waMessageId: text('wa_message_id'),
    // sent | delivered | read | failed | skipped
    status: text('status').default('sent').notNull(),
    errorCode: integer('error_code'),
    // none | confirmed | declined
    response: text('response').default('none').notNull(),
    respondedAt: timestamptz('responded_at'),
    superseded: boolean('superseded').default(false).notNull(),
    createdAt: timestamptz('created_at').defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('uniq_reminder_messages_appt_offset')
      .on(t.appointmentId, t.offsetHours)
      .where(sql`NOT superseded`),
    index('idx_reminder_messages_wa_message_id').on(t.waMessageId),
    index('idx_reminder_messages_created_at').on(t.createdAt),
  ],
);

export const appointmentPayments = pgTable('appointment_payments', {
  id: uuid('id').primaryKey().defaultRandom(),
  appointmentId: uuid('appointment_id')
    .references(() => appointments.id)
    .notNull(),
  amount: numeric('amount', { precision: 10, scale: 2 }).notNull(),
  method: text('method').notNull(), // cash|transfer|debit|credit|mercadopago
  status: text('status').default('paid').notNull(), // paid|pending|partial
  date: timestamptz('date').defaultNow().notNull(),
  notes: text('notes'),
});

// Ciclo de vida de cada seña generada para un turno. La plata cae en la cuenta
// MP del tenant (OAuth Connect); esta tabla solo rastrea el estado. Al aprobarse
// se registra además un appointment_payment (method='mercadopago') para que la
// caja descuente el saldo automáticamente.
export const appointmentDeposits = pgTable(
  'appointment_deposits',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    appointmentId: uuid('appointment_id')
      .references(() => appointments.id, { onDelete: 'cascade' })
      .notNull(),
    provider: text('provider').notNull(), // mercadopago | transfer | cash
    amount: numeric('amount', { precision: 10, scale: 2 }).notNull(),
    // pending | approved | rejected | expired | cancelled | refunded
    status: text('status').default('pending').notNull(),
    mpPreferenceId: text('mp_preference_id'),
    mpPaymentId: text('mp_payment_id'),
    // "<tenantSchema>:<depositId>" — rutea el pago en el webhook sin contexto.
    externalReference: text('external_reference').unique(),
    initPoint: text('init_point'),
    expiresAt: timestamptz('expires_at'),
    paidAt: timestamptz('paid_at'),
    refundedAt: timestamptz('refunded_at'),
    refundAmount: numeric('refund_amount', { precision: 10, scale: 2 }),
    createdAt: timestamptz('created_at').defaultNow().notNull(),
  },
  (t) => [
    index('idx_appointment_deposits_appointment_id').on(t.appointmentId),
    index('idx_appointment_deposits_mp_payment_id').on(t.mpPaymentId),
    index('idx_appointment_deposits_status').on(t.status),
  ],
);

export const packagePayments = pgTable('package_payments', {
  id: uuid('id').primaryKey().defaultRandom(),
  packageId: uuid('package_id')
    .references(() => packages.id)
    .notNull(),
  amount: numeric('amount', { precision: 10, scale: 2 }).notNull(),
  method: text('method').notNull(), // cash|transfer|debit|credit|mercadopago
  date: timestamptz('date').defaultNow().notNull(),
  notes: text('notes'),
  registeredBy: uuid('registered_by'), // user UUID (global schema, no FK constraint)
});

export const products = pgTable('products', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  brand: text('brand'),
  price: numeric('price', { precision: 10, scale: 2 }).notNull(),
  stock: integer('stock').default(0).notNull(),
  minStock: integer('min_stock').default(5).notNull(),
  // When false, the product is sold without stock control: sales don't check or
  // decrement stock, and low-stock alerts are suppressed.
  trackStock: boolean('track_stock').default(true).notNull(),
  active: boolean('active').default(true).notNull(),
});

export const productSales = pgTable('product_sales', {
  id: uuid('id').primaryKey().defaultRandom(),
  clientId: uuid('client_id').references(() => clients.id), // nullable
  productId: uuid('product_id')
    .references(() => products.id)
    .notNull(),
  quantity: integer('quantity').default(1).notNull(),
  unitPrice: numeric('unit_price', { precision: 10, scale: 2 }).notNull(),
  paymentMethod: text('payment_method'), // null if paymentStatus = 'pending'
  paymentStatus: text('payment_status').default('paid').notNull(), // paid|partial|pending
  amountPaid: numeric('amount_paid', { precision: 10, scale: 2 }).default('0').notNull(),
  date: timestamptz('date').defaultNow().notNull(),
});

export const salePayments = pgTable('sale_payments', {
  id: uuid('id').primaryKey().defaultRandom(),
  saleId: uuid('sale_id')
    .references(() => productSales.id)
    .notNull(),
  amount: numeric('amount', { precision: 10, scale: 2 }).notNull(),
  method: text('method').notNull(),
  date: timestamptz('date').defaultNow().notNull(),
  notes: text('notes'),
});

export const settings = pgTable('settings', {
  id: uuid('id').primaryKey().defaultRandom(),
  key: text('key').unique().notNull(),
  value: text('value').notNull(),
  description: text('description'),
});

export const cashRegisters = pgTable('cash_registers', {
  id: uuid('id').primaryKey().defaultRandom(),
  date: date('date').unique().notNull(),
  openingBalance: numeric('opening_balance', { precision: 10, scale: 2 }).default('0').notNull(),
  closingBalance: numeric('closing_balance', { precision: 10, scale: 2 }), // null until closed
  closed: boolean('closed').default(false).notNull(),
  openingNotes: text('opening_notes'),
  closingNotes: text('closing_notes'),
  openedById: uuid('opened_by_id'),
  closedById: uuid('closed_by_id'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const cashExpenses = pgTable('cash_expenses', {
  id: uuid('id').primaryKey().defaultRandom(),
  cashRegisterId: uuid('cash_register_id')
    .references(() => cashRegisters.id)
    .notNull(),
  type: text('type').notNull(), // 'change' | 'expense'
  amount: numeric('amount', { precision: 10, scale: 2 }).notNull(),
  description: text('description').notNull(),
  recordedById: uuid('recorded_by_id'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export type Employee = typeof employees.$inferSelect;
export type Treatment = typeof treatments.$inferSelect;
export type Client = typeof clients.$inferSelect;
export type Package = typeof packages.$inferSelect;
export type PackageTreatment = typeof packageTreatments.$inferSelect;
export type PackageTemplate = typeof packageTemplates.$inferSelect;
export type PackageTemplateTreatment = typeof packageTemplateTreatments.$inferSelect;
export type Appointment = typeof appointments.$inferSelect;
export type AppointmentPayment = typeof appointmentPayments.$inferSelect;
export type AppointmentDeposit = typeof appointmentDeposits.$inferSelect;
export type PackagePayment = typeof packagePayments.$inferSelect;
export type Product = typeof products.$inferSelect;
export type ProductSale = typeof productSales.$inferSelect;
export type SalePayment = typeof salePayments.$inferSelect;
export type CashRegister = typeof cashRegisters.$inferSelect;
export type CashExpense = typeof cashExpenses.$inferSelect;
export type Setting = typeof settings.$inferSelect;
export type ReminderMessage = typeof reminderMessages.$inferSelect;
