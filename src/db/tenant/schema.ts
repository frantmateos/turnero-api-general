import { sql } from 'drizzle-orm';
import {
  boolean,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  time,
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
  // Máximo de turnos de ESTE servicio en paralelo (ej.: 2 equipos de láser → 2).
  // NULL = sin límite propio (solo acotado por las camillas).
  maxConcurrent: integer('max_concurrent'),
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
  // Bloqueo del booking online (anti no-show). No afecta la carga por el staff.
  blockedFromBooking: boolean('blocked_from_booking').default(false).notNull(),
  // Ausencias acumuladas (staff marca 'absent'); alimenta el auto-bloqueo.
  noShowCount: integer('no_show_count').default(0).notNull(),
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
  // Cupo del servicio (1..treatments.max_concurrent) que ocupa este turno. NULL
  // si el servicio no tiene límite. Ver migración 0019 (appts_no_service_overlap).
  serviceUnitIndex: integer('service_unit_index'),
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
  // Origen del turno: staff (cargado en el sistema) | self_booking (auto-reserva).
  source: text('source').$type<'staff' | 'self_booking'>().default('staff').notNull(),
  // Flujo de aprobación de la auto-reserva. Los turnos del staff son 'approved'.
  // Los auto-reservados nacen 'pending' hasta que el staff los aprueba/rechaza.
  // 'payment_pending' = HOLD de pay-to-book: ocupa el cupo hasta que se paga la
  // seña (ahí pasa a 'approved') o vence (se libera el cupo).
  bookingStatus: text('booking_status')
    .$type<'pending' | 'approved' | 'rejected' | 'payment_pending'>()
    .default('approved')
    .notNull(),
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
  // Cancelación limpia del turno (distinta de attendance='absent'/no-show): sale
  // de la agenda y libera el cupo, pero conserva el registro y la seña cobrada.
  cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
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
  // Vitrina pública (página de reservas): descripción, imagen y visibilidad.
  description: text('description'),
  imageUrl: text('image_url'),
  showInCatalog: boolean('show_in_catalog').default(false).notNull(),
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

// ── Contenido de la página pública (equipo / galería / reseñas) ───────────────
// Ver migración 0022_public_page_content.sql.
export const teamMembers = pgTable('team_members', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  role: text('role'), // especialidad / matrícula
  bio: text('bio'),
  photoUrl: text('photo_url'),
  active: boolean('active').default(true).notNull(),
  sortOrder: integer('sort_order').default(0).notNull(),
  createdAt: timestamptz('created_at').defaultNow().notNull(),
});

export const galleryImages = pgTable('gallery_images', {
  id: uuid('id').primaryKey().defaultRandom(),
  imageUrl: text('image_url').notNull(),
  caption: text('caption'),
  sortOrder: integer('sort_order').default(0).notNull(),
  createdAt: timestamptz('created_at').defaultNow().notNull(),
});

export const testimonials = pgTable('testimonials', {
  id: uuid('id').primaryKey().defaultRandom(),
  authorName: text('author_name').notNull(),
  text: text('text').notNull(),
  photoUrl: text('photo_url'),
  rating: integer('rating'), // 1-5, nullable; preparado para sync futuro
  source: text('source').default('manual').notNull(),
  active: boolean('active').default(true).notNull(),
  sortOrder: integer('sort_order').default(0).notNull(),
  createdAt: timestamptz('created_at').defaultNow().notNull(),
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

// ── Auto-reserva (self-booking) ──────────────────────────────────────────────

// Whitelist de camillas por servicio (motor unificado). Vacío = todas.
export const treatmentRooms = pgTable(
  'treatment_rooms',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    treatmentId: uuid('treatment_id')
      .references(() => treatments.id, { onDelete: 'cascade' })
      .notNull(),
    room: integer('room').notNull(),
  },
  (t) => [
    unique('treatment_rooms_unique').on(t.treatmentId, t.room),
    index('idx_treatment_rooms_treatment').on(t.treatmentId),
  ],
);

// Horario semanal de atención de la clínica (para la disponibilidad online).
export const clinicHours = pgTable(
  'clinic_hours',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    weekday: integer('weekday').notNull(), // 0=domingo..6=sábado
    startTime: time('start_time').notNull(),
    endTime: time('end_time').notNull(),
    // Turnos en paralelo permitidos en esta franja (modo boxes). NULL = usa boxes.
    capacity: integer('capacity'),
  },
  (t) => [index('idx_clinic_hours_weekday').on(t.weekday)],
);

// Horario semanal recurrente por empleada (modo professional). Varias filas por
// (empleada, weekday) permiten turnos partidos.
export const employeeSchedules = pgTable(
  'employee_schedules',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    employeeId: uuid('employee_id')
      .references(() => employees.id, { onDelete: 'cascade' })
      .notNull(),
    weekday: integer('weekday').notNull(), // 0=domingo .. 6=sábado (JS getDay)
    startTime: time('start_time').notNull(),
    endTime: time('end_time').notNull(),
    createdAt: timestamptz('created_at').defaultNow().notNull(),
  },
  (t) => [index('idx_employee_schedules_employee').on(t.employeeId)],
);

// Excepciones por profesional: vacaciones/francos (rango inclusivo de fechas).
export const employeeTimeOff = pgTable(
  'employee_time_off',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    employeeId: uuid('employee_id')
      .references(() => employees.id, { onDelete: 'cascade' })
      .notNull(),
    startDate: date('start_date').notNull(),
    endDate: date('end_date').notNull(),
    reason: text('reason'),
    createdAt: timestamptz('created_at').defaultNow().notNull(),
  },
  (t) => [index('idx_employee_time_off_employee').on(t.employeeId)],
);

// Elegibilidad: qué tratamientos hace cada empleada (modo professional).
export const employeeTreatments = pgTable(
  'employee_treatments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    employeeId: uuid('employee_id')
      .references(() => employees.id, { onDelete: 'cascade' })
      .notNull(),
    treatmentId: uuid('treatment_id')
      .references(() => treatments.id, { onDelete: 'cascade' })
      .notNull(),
  },
  (t) => [
    unique('employee_treatments_unique').on(t.employeeId, t.treatmentId),
    index('idx_employee_treatments_treatment').on(t.treatmentId),
  ],
);

// Feriados / cierres de clínica (aplica a ambos modos de capacidad).
export const clinicClosedDates = pgTable('clinic_closed_dates', {
  id: uuid('id').primaryKey().defaultRandom(),
  date: date('date').unique().notNull(),
  reason: text('reason'),
  createdAt: timestamptz('created_at').defaultNow().notNull(),
});

// Token opaco (hash-only) de autogestión: cancelar/reprogramar sin login.
export const bookingManageTokens = pgTable(
  'booking_manage_tokens',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    appointmentId: uuid('appointment_id')
      .references(() => appointments.id, { onDelete: 'cascade' })
      .notNull(),
    tokenHash: text('token_hash').unique().notNull(),
    expiresAt: timestamptz('expires_at').notNull(),
    createdAt: timestamptz('created_at').defaultNow().notNull(),
  },
  (t) => [index('idx_booking_manage_tokens_appointment').on(t.appointmentId)],
);

// Registro de consentimiento (Ley 25.326 — dato sensible de salud).
export const bookingConsents = pgTable('booking_consents', {
  id: uuid('id').primaryKey().defaultRandom(),
  appointmentId: uuid('appointment_id').references(() => appointments.id, {
    onDelete: 'set null',
  }),
  clientId: uuid('client_id').references(() => clients.id, { onDelete: 'set null' }),
  consentVersion: text('consent_version').notNull(),
  consentText: text('consent_text').notNull(),
  ip: text('ip'),
  userAgent: text('user_agent'),
  createdAt: timestamptz('created_at').defaultNow().notNull(),
});

// ── Ficha clínica configurable (anamnesis) ───────────────────────────────────
// La plantilla define secciones y campos; cada cliente guarda respuestas por
// field.key. Ver migración 0025 y el módulo client-records.

export type RecordFieldType =
  | 'text'
  | 'textarea'
  | 'number'
  | 'date'
  | 'boolean'
  | 'select'
  | 'multiselect';

export interface RecordField {
  key: string;
  label: string;
  type: RecordFieldType;
  required?: boolean;
  options?: string[]; // solo para select / multiselect
}

export interface RecordSection {
  key: string;
  label: string;
  fields: RecordField[];
}

export interface TemplateDoc {
  sections: RecordSection[];
}

export const clientRecordTemplates = pgTable('client_record_templates', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  sourcePreset: text('source_preset'),
  schema: jsonb('schema').$type<TemplateDoc>().default({ sections: [] }).notNull(),
  version: integer('version').default(1).notNull(),
  isActive: boolean('is_active').default(true).notNull(),
  createdAt: timestamptz('created_at').defaultNow().notNull(),
  updatedAt: timestamptz('updated_at').defaultNow().notNull(),
});

export const clientRecords = pgTable(
  'client_records',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    clientId: uuid('client_id')
      .references(() => clients.id, { onDelete: 'cascade' })
      .notNull()
      .unique(),
    templateId: uuid('template_id').references(() => clientRecordTemplates.id, {
      onDelete: 'set null',
    }),
    templateVersion: integer('template_version'),
    data: jsonb('data').$type<Record<string, unknown>>().default({}).notNull(),
    updatedAt: timestamptz('updated_at').defaultNow().notNull(),
    updatedBy: uuid('updated_by'), // user UUID (schema global, sin FK)
  },
  (t) => [index('idx_client_records_client').on(t.clientId)],
);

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
export type TeamMember = typeof teamMembers.$inferSelect;
export type GalleryImage = typeof galleryImages.$inferSelect;
export type Testimonial = typeof testimonials.$inferSelect;
export type ReminderMessage = typeof reminderMessages.$inferSelect;
export type EmployeeSchedule = typeof employeeSchedules.$inferSelect;
export type EmployeeTimeOff = typeof employeeTimeOff.$inferSelect;
export type EmployeeTreatment = typeof employeeTreatments.$inferSelect;
export type ClinicClosedDate = typeof clinicClosedDates.$inferSelect;
export type BookingManageToken = typeof bookingManageTokens.$inferSelect;
export type BookingConsent = typeof bookingConsents.$inferSelect;
export type TreatmentRoom = typeof treatmentRooms.$inferSelect;
export type ClinicHours = typeof clinicHours.$inferSelect;
export type ClientRecordTemplate = typeof clientRecordTemplates.$inferSelect;
export type ClientRecord = typeof clientRecords.$inferSelect;
