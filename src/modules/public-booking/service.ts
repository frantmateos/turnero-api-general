import { createHash, randomBytes } from 'node:crypto';
import { config } from '../../config/index.js';
import { and, eq } from 'drizzle-orm';
import { currentLocalDate, db as globalDb, getTenantDb, type TenantDb } from '../../db/index.js';
import { users, type Tenant } from '../../db/global/schema.js';
import {
  sendBookingApprovedEmail,
  sendBookingReceivedEmail,
  sendBookingRequestToClinicEmail,
  type BookingEmailData,
} from '../../lib/email.js';
import { moduleLogger } from '../../lib/logger.js';
import { Errors } from '../../lib/errors.js';
import { normalizePhoneForWhatsApp } from '../../lib/phone.js';
import { lookupTenantByBookingSlug } from '../../lib/tenant.js';
import { readBookingConfig, type BookingConfig } from '../booking/config.js';
import { findActiveByTenantId } from '../mp-connect/repository.js';
import { computeDeposit, createLink as createDepositLink, parsePolicy } from '../deposits/service.js';
import { readDepositSettings, releaseBookingHold } from '../deposits/repository.js';
import * as productsRepo from '../products/repository.js';
import * as teamRepo from '../team-members/repository.js';
import * as galleryRepo from '../gallery/repository.js';
import * as testimonialsRepo from '../testimonials/repository.js';
import {
  computeSlots,
  resolveAssignment,
  type AvailabilityInput,
  type ScheduleWindow,
} from './availability.js';
import * as repo from './repository.js';
import { dayBounds, timeToMinutes, weekdayOf } from './time.js';

const log = moduleLogger('public-booking');

const MANAGE_TOKEN_TTL_MS = 90 * 24 * 60 * 60_000;

// Ventana para pagar la seña en el pay-to-book. El turno queda como HOLD (ocupa
// el cupo) durante este tiempo; si no se paga, el job de conciliación lo libera.
// Corto a propósito: no queremos bloquear un horario por un pago abandonado.
const HOLD_EXPIRY_MINUTES = 30;

export const CONSENT_VERSION = '2026-07-v1';
export const CONSENT_TEXT =
  'Acepto que mis datos personales y de contacto sean tratados por el consultorio para gestionar mi turno y mi historial de tratamientos, conforme a la Ley 25.326 de Protección de Datos Personales.';

function sha256(v: string): string {
  return createHash('sha256').update(v).digest('hex');
}
function newOpaqueToken(): string {
  return randomBytes(32).toString('base64url');
}

// Resuelve el tenant público por booking_slug y su config. Lanza si el tenant no
// existe, está inactivo, o la auto-reserva está apagada.
export async function loadContext(
  slug: string,
): Promise<{ tenant: Tenant; db: TenantDb; cfg: BookingConfig }> {
  const tenant = await lookupTenantByBookingSlug(slug);
  if (!tenant || !tenant.active) {
    throw Errors.notFound('Página de reservas no disponible', 'BOOKING_NOT_FOUND');
  }
  const db = getTenantDb(tenant.schemaName);
  const cfg = await readBookingConfig(db);
  if (!cfg.enabled) {
    throw Errors.notFound('Página de reservas no disponible', 'BOOKING_DISABLED');
  }
  return { tenant, db, cfg };
}

// Un servicio es reservable online solo si está en la allow-list del tenant
// (o si la lista es 'all'). Se valida en TODO el write/read path público, no solo
// en el listado: `/clinic` oculta los no habilitados, pero sin este guard un ID
// directo podía saltarse el filtro y reservar un servicio no ofrecido online.
function treatmentAllowed(cfg: BookingConfig, treatmentId: string): boolean {
  return cfg.allowedTreatments === 'all' || cfg.allowedTreatments.includes(treatmentId);
}

export async function getClinic(tenantId: string, db: TenantDb, cfg: BookingConfig) {
  const [clinicName, treatments, hoursRows] = await Promise.all([
    repo.getSettingValue(db, 'clinic_name'),
    repo.listBookableTreatments(db, cfg.allowedTreatments),
    repo.getClinicHours(db),
  ]);

  // Pay-to-book: si está activo y MercadoPago vinculado, calculamos la seña de
  // cada servicio para mostrarla en el flujo (el monto no puede quedar oculto).
  const depositRequired = cfg.depositRequired && (await findActiveByTenantId(tenantId)) != null;
  const policy = depositRequired ? parsePolicy(await readDepositSettings(db)) : null;
  const depositFor = (t: (typeof treatments)[number]): string | null => {
    if (!policy) return null;
    const amount = computeDeposit(policy, {
      price: t.price,
      treatmentDepositMode: t.depositMode,
      treatmentDepositValue: t.depositValue,
    });
    return amount != null && amount > 0 ? amount.toFixed(2) : null;
  };

  const publicTreatments = treatments.map((t) => ({
    id: t.id,
    name: t.name,
    durationMinutes: t.durationMinutes,
    price: t.price,
    depositAmount: depositFor(t),
  }));

  return {
    clinicName: clinicName || 'Consultorio',
    operatorRequired: cfg.operatorRequired,
    showPrices: cfg.showPrices,
    depositRequired,
    address: cfg.address,
    welcomeText: cfg.welcomeText,
    instagram: cfg.instagram,
    contactPhone: cfg.contactPhone,
    logoUrl: cfg.logoUrl,
    coverUrl: cfg.coverUrl,
    primaryColor: cfg.primaryColor,
    secondaryColor: cfg.secondaryColor,
    fontPair: cfg.fontPair,
    layoutPreset: cfg.layoutPreset,
    tagline: cfg.tagline,
    aboutText: cfg.aboutText,
    faq: cfg.faq,
    theme: cfg.theme,
    // Horarios de atención (HH:MM) para la sección "Ubicación y horarios".
    hours: hoursRows.map((h) => ({
      weekday: h.weekday,
      startTime: h.startTime.slice(0, 5),
      endTime: h.endTime.slice(0, 5),
    })),
    treatments: cfg.showPrices
      ? publicTreatments
      : publicTreatments.map((t) => ({ ...t, price: '', depositAmount: null })),
  };
}

// Catálogo público de productos: los del inventario marcados como visibles en la
// vitrina (activos + show_in_catalog). Vitrina de la página de reservas.
export async function listProducts(db: TenantDb) {
  const rows = await productsRepo.listCatalog(db);
  return rows.map((p) => ({
    id: p.id,
    name: p.name,
    description: p.description,
    price: p.price,
    imageUrl: p.imageUrl,
  }));
}

// Equipo público: miembros activos ordenados. Vitrina de la página.
export async function listTeam(db: TenantDb) {
  const rows = await teamRepo.listActive(db);
  return rows.map((m) => ({
    id: m.id,
    name: m.name,
    role: m.role,
    bio: m.bio,
    photoUrl: m.photoUrl,
  }));
}

// Galería pública: todas las imágenes ordenadas.
export async function listGallery(db: TenantDb) {
  const rows = await galleryRepo.listAll(db);
  return rows.map((g) => ({ id: g.id, imageUrl: g.imageUrl, caption: g.caption }));
}

// Reseñas públicas: activas, ordenadas.
export async function listTestimonials(db: TenantDb) {
  const rows = await testimonialsRepo.listActive(db);
  return rows.map((t) => ({
    id: t.id,
    authorName: t.authorName,
    text: t.text,
    photoUrl: t.photoUrl,
    rating: t.rating,
  }));
}

// Empleadas elegibles para el tratamiento (solo si se asignan operadores, para el
// paso "elegí profesional" del wizard).
export async function getEligibleEmployees(db: TenantDb, cfg: BookingConfig, treatmentId: string) {
  if (!cfg.operatorRequired || !treatmentAllowed(cfg, treatmentId)) return [];
  return repo.listEligibleEmployees(db, treatmentId);
}

// Ventanas de atención de la clínica para un día. Si el tenant no configuró
// horario semanal, cae al horario plano de agenda (Lun-Sáb; domingo cerrado).
function clinicWindowsForDate(
  cfg: BookingConfig,
  allHours: { weekday: number; startTime: string; endTime: string; capacity: number | null }[],
  date: string,
): ScheduleWindow[] {
  const weekday = weekdayOf(date);
  if (allHours.length === 0) {
    // Fallback: sin config, abrir Lun-Sáb con el horario plano; domingo cerrado.
    if (weekday === 0) return [];
    return [{ startMin: timeToMinutes(cfg.scheduleStart), endMin: timeToMinutes(cfg.scheduleEnd) }];
  }
  return allHours
    .filter((h) => h.weekday === weekday)
    .map((h) => ({
      startMin: timeToMinutes(h.startTime),
      endMin: timeToMinutes(h.endTime),
      capacity: h.capacity,
    }));
}

// Arma el input del motor para un día + tratamiento (horario semanal, camillas
// permitidas y, si aplica, datos de profesionales).
async function buildInput(
  db: TenantDb,
  cfg: BookingConfig,
  date: string,
  treatmentId: string,
  durationMinutes: number,
  maxConcurrent: number | null,
  employeeFilter: string | null,
  now: Date,
  // Al reprogramar, se excluye el propio turno de la ocupación: si no, su slot
  // actual (y los adyacentes por buffer) aparecerían como tomados por él mismo.
  excludeAppointmentId: string | null = null,
): Promise<AvailabilityInput> {
  const { start, end } = dayBounds(date);
  const [occupied, allHours, allowed] = await Promise.all([
    repo.occupiedForDay(db, start, end, excludeAppointmentId),
    repo.getClinicHours(db),
    repo.allowedRoomsForTreatment(db, treatmentId),
  ]);

  const input: AvailabilityInput = {
    date,
    durationMinutes,
    config: cfg,
    occupied,
    now,
    dayWindows: clinicWindowsForDate(cfg, allHours, date),
    allowedRooms: allowed.length > 0 ? allowed : null,
    treatmentId,
    maxConcurrent,
    eligibleEmployeeIds: [],
    schedulesByEmployee: new Map<string, ScheduleWindow[]>(),
    employeesOff: new Set<string>(),
    employeeFilter,
  };

  if (!cfg.operatorRequired) return input;

  const eligible = await repo.listEligibleEmployees(db, treatmentId);
  const ids = eligible.map((e) => e.id);
  const [schedules, off] = await Promise.all([
    repo.schedulesForWeekday(db, weekdayOf(date), ids),
    repo.employeesOffOnDate(db, date, ids),
  ]);
  const map = new Map<string, ScheduleWindow[]>();
  for (const s of schedules) {
    const arr = map.get(s.employeeId) ?? [];
    arr.push({ startMin: timeToMinutes(s.startTime), endMin: timeToMinutes(s.endTime) });
    map.set(s.employeeId, arr);
  }
  input.eligibleEmployeeIds = ids;
  input.schedulesByEmployee = map;
  input.employeesOff = off;
  return input;
}

// Valida rango de la fecha (no pasado, dentro de ventana, no cerrada).
async function dateBookable(
  db: TenantDb,
  schemaName: string,
  cfg: BookingConfig,
  date: string,
): Promise<boolean> {
  const today = await currentLocalDate(schemaName);
  if (date < today) return false;
  const max = new Date(`${today}T00:00:00Z`);
  max.setUTCDate(max.getUTCDate() + cfg.maxAdvanceDays);
  const maxStr = max.toISOString().slice(0, 10);
  if (date > maxStr) return false;
  return !(await repo.isClosedDate(db, date));
}

export async function getAvailability(
  tenant: Tenant,
  db: TenantDb,
  cfg: BookingConfig,
  params: { date: string; treatmentId: string; employeeId?: string | null },
): Promise<{ slots: string[] }> {
  const treatment = await repo.treatmentById(db, params.treatmentId);
  if (!treatment || !treatmentAllowed(cfg, params.treatmentId)) {
    throw Errors.notFound('Tratamiento no encontrado', 'TREATMENT_NOT_FOUND');
  }
  if (!(await dateBookable(db, tenant.schemaName, cfg, params.date))) return { slots: [] };

  const now = new Date();
  const input = await buildInput(
    db,
    cfg,
    params.date,
    params.treatmentId,
    treatment.durationMinutes,
    treatment.maxConcurrent,
    params.employeeId ?? null,
    now,
  );
  return { slots: computeSlots(input) };
}

// Crea el turno de una sola vez (sin OTP): valida disponibilidad, resuelve
// camilla/operador y lo inserta. El exclusion constraint es el guard de carrera.
export async function createBooking(
  tenant: Tenant,
  db: TenantDb,
  cfg: BookingConfig,
  params: {
    date: string;
    time: string;
    treatmentId: string;
    employeeId?: string | null;
    firstName: string;
    lastName: string;
    phone: string;
    email?: string | null;
    countryCode?: string;
    consent: boolean;
    notes?: string | null;
    ip: string | null;
    userAgent: string | null;
  },
): Promise<{
  appointmentId: string;
  manageToken: string;
  status: 'pending' | 'approved' | 'payment_pending';
  // Link de pago de MercadoPago cuando la reserva requiere seña (pay-to-book).
  initPoint?: string;
}> {
  if (!params.consent) {
    throw Errors.badRequest('Falta aceptar el tratamiento de datos', 'CONSENT_REQUIRED');
  }
  const phone = normalizePhoneForWhatsApp(params.phone, params.countryCode ?? '54');
  if (!phone) throw Errors.badRequest('Número de teléfono inválido', 'INVALID_PHONE');

  const treatment = await repo.treatmentById(db, params.treatmentId);
  if (!treatment || !treatmentAllowed(cfg, params.treatmentId)) {
    throw Errors.notFound('Tratamiento no encontrado', 'TREATMENT_NOT_FOUND');
  }
  if (!(await dateBookable(db, tenant.schemaName, cfg, params.date))) {
    throw Errors.conflict('Ese día no está disponible', 'DATE_UNAVAILABLE');
  }

  const now = new Date();
  const input = await buildInput(
    db,
    cfg,
    params.date,
    params.treatmentId,
    treatment.durationMinutes,
    treatment.maxConcurrent,
    params.employeeId ?? null,
    now,
  );
  const assignment = resolveAssignment(input, timeToMinutes(params.time));
  if (!assignment.ok || assignment.room == null) {
    throw Errors.conflict('Ese horario ya no está disponible', 'SLOT_TAKEN');
  }
  const datetime = new Date(`${params.date}T${params.time}:00-03:00`);

  // Find-or-create paciente por teléfono normalizado.
  const client = await findOrCreateClient(db, {
    firstName: params.firstName,
    lastName: params.lastName,
    phone,
    email: params.email ?? null,
  });
  if (client.blocked) {
    throw Errors.forbidden(
      'No pudimos procesar tu reserva. Comunicate con el consultorio.',
      'CLIENT_BLOCKED',
    );
  }

  // Pay-to-book: la reserva exige seña si el tenant lo activó, tiene MercadoPago
  // vinculado, y el servicio tiene una seña > 0. En ese caso el turno nace como
  // HOLD (payment_pending): ocupa el cupo pero se confirma recién al pagar.
  let depositAmount: number | null = null;
  if (cfg.depositRequired && (await findActiveByTenantId(tenant.id))) {
    const policy = parsePolicy(await readDepositSettings(db));
    depositAmount = computeDeposit(policy, {
      price: treatment.price,
      treatmentDepositMode: treatment.depositMode,
      treatmentDepositValue: treatment.depositValue,
    });
  }
  const payToBook = depositAmount != null && depositAmount > 0;

  // Modo de aprobación: instant / auto para conocidas / manual. Con pay-to-book
  // el pago es la confirmación, así que el turno arranca en payment_pending.
  const status: 'pending' | 'approved' | 'payment_pending' = payToBook
    ? 'payment_pending'
    : cfg.approvalMode === 'instant'
      ? 'approved'
      : cfg.approvalMode === 'new_clients_only' && client.existed
        ? 'approved'
        : 'pending';

  const manageToken = newOpaqueToken();
  let appointmentId: string;
  try {
    appointmentId = await db.transaction(async (tx) => {
      const id = await repo.insertBookingAppointment(tx, {
        clientId: client.id,
        treatmentId: params.treatmentId,
        employeeId: assignment.employeeId,
        room: assignment.room!,
        serviceUnitIndex: assignment.serviceUnitIndex,
        datetime,
        durationMinutes: treatment.durationMinutes,
        price: treatment.price,
        notes: params.notes ?? null,
        bookingStatus: status,
      });
      await repo.insertManageToken(tx, {
        appointmentId: id,
        tokenHash: sha256(manageToken),
        expiresAt: new Date(now.getTime() + MANAGE_TOKEN_TTL_MS),
      });
      await repo.insertConsent(tx, {
        appointmentId: id,
        clientId: client.id,
        consentVersion: CONSENT_VERSION,
        consentText: CONSENT_TEXT,
        ip: params.ip,
        userAgent: params.userAgent,
      });
      return id;
    });
  } catch (err) {
    // Violación del exclusion constraint: la camilla se ocupó en la carrera.
    if (isExclusionViolation(err)) {
      throw Errors.conflict('Ese horario se acaba de ocupar. Elegí otro.', 'SLOT_TAKEN');
    }
    throw err;
  }

  // Pay-to-book: generar el link de pago. Si falla, se libera el HOLD (no dejamos
  // un cupo reservado sin forma de pagarlo) y se propaga el error.
  if (payToBook) {
    const manageUrl = tenant.bookingSlug
      ? `${config.appUrl}/reservar/${tenant.bookingSlug}/gestionar/${manageToken}`
      : `${config.appUrl}/${tenant.id}/agenda`;
    let initPoint: string;
    try {
      const link = await createDepositLink(tenant.id, db, appointmentId, log, {
        backUrl: manageUrl,
        expiryMinutes: HOLD_EXPIRY_MINUTES,
      });
      initPoint = link.initPoint!;
    } catch (err) {
      await releaseBookingHold(db, appointmentId).catch(() => {});
      log.warn({ err, appointmentId }, 'No se pudo generar el link de seña: HOLD liberado');
      throw err;
    }
    // Sin emails todavía: el turno se confirma (y se avisa) recién al pagar.
    return { appointmentId, manageToken, status, initPoint };
  }

  // Notificaciones best-effort: no bloquean ni fallan la reserva.
  void notifyOnCreate(tenant, db, cfg, {
    status,
    patientEmail: params.email ?? null,
    patientName: params.firstName,
    patientPhone: phone,
    when: datetime,
    treatmentName: treatment.name,
    durationMinutes: treatment.durationMinutes,
    manageToken,
  }).catch((err) => log.warn({ err }, 'No se pudieron enviar los avisos de reserva'));

  return { appointmentId, manageToken, status };
}

// Envía los emails de la reserva recién creada (paciente + clínica).
async function notifyOnCreate(
  tenant: Tenant,
  db: TenantDb,
  cfg: BookingConfig,
  data: {
    status: 'pending' | 'approved' | 'payment_pending';
    patientEmail: string | null;
    patientName: string;
    patientPhone: string | null;
    when: Date;
    treatmentName: string | null;
    durationMinutes: number;
    manageToken: string;
  },
): Promise<void> {
  const clinicName = (await repo.getSettingValue(db, 'clinic_name')) || 'Consultorio';
  const manageUrl = tenant.bookingSlug
    ? `${config.appUrl}/reservar/${tenant.bookingSlug}/gestionar/${data.manageToken}`
    : undefined;
  const base: BookingEmailData = {
    patientName: data.patientName,
    clinicName,
    when: data.when,
    treatmentName: data.treatmentName,
    durationMinutes: data.durationMinutes,
    manageUrl,
  };

  if (data.patientEmail) {
    if (data.status === 'approved') await sendBookingApprovedEmail(data.patientEmail, base);
    else await sendBookingReceivedEmail(data.patientEmail, base);
  }

  // A la clínica solo cuando queda pendiente de su aprobación.
  if (data.status === 'pending') {
    const to = await clinicNotifyEmail(cfg, tenant.id);
    if (to) {
      await sendBookingRequestToClinicEmail(to, {
        clinicName,
        patientName: data.patientName,
        patientPhone: data.patientPhone,
        when: data.when,
        treatmentName: data.treatmentName,
        manageUrl: `${config.appUrl}/${tenant.id}/agenda`,
      });
    }
  }
}

// Email de aviso a la clínica: el configurado, o el del owner del tenant.
async function clinicNotifyEmail(cfg: BookingConfig, tenantId: string): Promise<string | null> {
  if (cfg.notifyEmail) return cfg.notifyEmail;
  const [owner] = await globalDb
    .select({ email: users.email })
    .from(users)
    .where(and(eq(users.tenantId, tenantId), eq(users.role, 'owner')))
    .limit(1);
  return owner?.email ?? null;
}

function isExclusionViolation(err: unknown): boolean {
  return typeof err === 'object' && err !== null && 'code' in err && (err as { code?: string }).code === '23P01';
}

// Reusa la ficha si el teléfono normalizado matchea exactamente; si no, crea una
// nueva (que el staff podrá fusionar si detecta un duplicado). `existed` habilita
// la auto-aprobación de pacientes conocidas; `blocked` corta el booking.
async function findOrCreateClient(
  db: TenantDb,
  data: { firstName: string; lastName: string; phone: string; email: string | null },
): Promise<{ id: string; existed: boolean; blocked: boolean }> {
  const lastDigits = data.phone.slice(-8);
  const candidates = await repo.findClientsByPhoneDigits(db, lastDigits);
  const match = candidates.find((c) => normalizePhoneForWhatsApp(c.phone) === data.phone);
  if (match) return { id: match.id, existed: true, blocked: match.blockedFromBooking };
  const created = await repo.createClient(db, data);
  return { id: created.id, existed: false, blocked: false };
}

// ── Autogestión (cancelar/reprogramar sin login) ─────────────────────────────

export async function getManage(db: TenantDb, cfg: BookingConfig, token: string) {
  const now = new Date();
  const appt = await repo.findAppointmentByManageToken(db, sha256(token), now);
  if (!appt) throw Errors.notFound('Turno no encontrado', 'BOOKING_NOT_FOUND');
  const alive = appt.attendance !== 'absent' && appt.bookingStatus !== 'rejected';
  const canCancel =
    cfg.allowClientCancel &&
    alive &&
    appt.datetime.getTime() > now.getTime() + cfg.cancellationCutoffHours * 3600_000;
  const canReschedule =
    cfg.allowReschedule &&
    alive &&
    appt.datetime.getTime() > now.getTime() + cfg.rescheduleCutoffHours * 3600_000;
  return {
    datetime: appt.datetime,
    durationMinutes: appt.durationMinutes,
    treatmentName: appt.treatmentName,
    status: appt.bookingStatus,
    canCancel,
    canReschedule,
  };
}

export async function cancelBooking(db: TenantDb, cfg: BookingConfig, token: string): Promise<void> {
  const now = new Date();
  const appt = await repo.findAppointmentByManageToken(db, sha256(token), now);
  if (!appt) throw Errors.notFound('Turno no encontrado', 'BOOKING_NOT_FOUND');
  if (!cfg.allowClientCancel) {
    throw Errors.forbidden('La cancelación online no está habilitada', 'CANCEL_DISABLED');
  }
  if (appt.attendance === 'absent' || appt.bookingStatus === 'rejected') {
    throw Errors.conflict('El turno ya está cancelado', 'ALREADY_CANCELLED');
  }
  if (appt.datetime.getTime() <= now.getTime() + cfg.cancellationCutoffHours * 3600_000) {
    throw Errors.conflict('Pasó el plazo para cancelar online. Comunicate con el consultorio.', 'CANCEL_CUTOFF');
  }
  await repo.cancelAppointment(db, appt.appointmentId);
}

// Horarios disponibles para reprogramar (scopeado al token; usa el servicio del
// turno sin exponer su treatmentId).
export async function getRescheduleSlots(
  tenant: Tenant,
  db: TenantDb,
  cfg: BookingConfig,
  token: string,
  date: string,
): Promise<{ slots: string[] }> {
  if (!cfg.allowReschedule) return { slots: [] };
  const now = new Date();
  const appt = await repo.findAppointmentByManageToken(db, sha256(token), now);
  if (!appt) throw Errors.notFound('Turno no encontrado', 'BOOKING_NOT_FOUND');
  if (!(await dateBookable(db, tenant.schemaName, cfg, date))) return { slots: [] };

  const input = await buildInput(
    db,
    cfg,
    date,
    appt.treatmentId,
    appt.durationMinutes,
    appt.maxConcurrent,
    null,
    now,
    appt.appointmentId,
  );
  return { slots: computeSlots(input) };
}

// Reprograma un turno auto-reservado a un nuevo horario del mismo servicio.
export async function rescheduleBooking(
  tenant: Tenant,
  db: TenantDb,
  cfg: BookingConfig,
  token: string,
  params: { date: string; time: string },
): Promise<void> {
  const now = new Date();
  const appt = await repo.findAppointmentByManageToken(db, sha256(token), now);
  if (!appt) throw Errors.notFound('Turno no encontrado', 'BOOKING_NOT_FOUND');
  if (!cfg.allowReschedule) {
    throw Errors.forbidden('La reprogramación online no está habilitada', 'RESCHEDULE_DISABLED');
  }
  if (appt.attendance === 'absent' || appt.bookingStatus === 'rejected') {
    throw Errors.conflict('El turno ya no está activo', 'NOT_ACTIVE');
  }
  if (appt.datetime.getTime() <= now.getTime() + cfg.rescheduleCutoffHours * 3600_000) {
    throw Errors.conflict('Pasó el plazo para reprogramar online.', 'RESCHEDULE_CUTOFF');
  }
  if (!(await dateBookable(db, tenant.schemaName, cfg, params.date))) {
    throw Errors.conflict('Ese día no está disponible', 'DATE_UNAVAILABLE');
  }

  const input = await buildInput(
    db,
    cfg,
    params.date,
    appt.treatmentId,
    appt.durationMinutes,
    appt.maxConcurrent,
    null,
    now,
    appt.appointmentId,
  );
  const assignment = resolveAssignment(input, timeToMinutes(params.time));
  if (!assignment.ok || assignment.room == null) {
    throw Errors.conflict('Ese horario ya no está disponible', 'SLOT_TAKEN');
  }

  const newDatetime = new Date(`${params.date}T${params.time}:00-03:00`);
  try {
    await repo.moveAppointment(db, appt.appointmentId, {
      datetime: newDatetime,
      room: assignment.room,
      employeeId: assignment.employeeId,
      serviceUnitIndex: assignment.serviceUnitIndex,
    });
  } catch (err) {
    if (isExclusionViolation(err)) {
      throw Errors.conflict('Ese horario se acaba de ocupar. Elegí otro.', 'SLOT_TAKEN');
    }
    throw err;
  }
}
