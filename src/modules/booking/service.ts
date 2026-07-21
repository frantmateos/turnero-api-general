import type { Static } from '@sinclair/typebox';
import { and, eq, ne } from 'drizzle-orm';
import { config } from '../../config/index.js';
import { db as globalDb } from '../../db/index.js';
import { tenants, type Tenant } from '../../db/global/schema.js';
import type { TenantDb } from '../../db/index.js';
import { sendBookingApprovedEmail, sendBookingRejectedEmail } from '../../lib/email.js';
import { Errors } from '../../lib/errors.js';
import { invalidateBookingSlugCache, invalidateTenantCache } from '../../lib/tenant.js';
import { slugify } from '../../lib/tenant-provisioning.js';
import { uploadImage } from '../../lib/storage.js';
import { upsert as upsertSetting } from '../settings/repository.js';
import { readBookingConfig, type BookingConfig } from './config.js';
import * as repo from './repository.js';
import type { CreateClosedDateBody, UpdateBookingConfigBody } from './schema.js';

function buildBookingUrl(bookingSlug: string | null): string | null {
  return bookingSlug ? `${config.appUrl}/reservar/${bookingSlug}` : null;
}

export async function getConfig(db: TenantDb, tenant: Tenant) {
  const cfg = await readBookingConfig(db);
  return { ...cfg, bookingSlug: tenant.bookingSlug, bookingUrl: buildBookingUrl(tenant.bookingSlug) };
}

// Mapea los campos de la config al KV settings (todo se persiste como string).
function settingUpdatesFromBody(
  body: Static<typeof UpdateBookingConfigBody>,
): { key: string; value: string }[] {
  const out: { key: string; value: string }[] = [];
  const push = (key: string, value: string) => out.push({ key, value });

  if (body.enabled !== undefined) push('online_booking_enabled', String(body.enabled));
  if (body.operatorRequired !== undefined)
    push('booking_operator_required', String(body.operatorRequired));
  if (body.approvalMode !== undefined) push('booking_approval_mode', body.approvalMode);
  if (body.minNoticeHours !== undefined)
    push('booking_min_notice_hours', String(body.minNoticeHours));
  if (body.maxAdvanceDays !== undefined)
    push('booking_max_advance_days', String(body.maxAdvanceDays));
  if (body.slotIntervalMinutes !== undefined)
    push('booking_slot_interval_minutes', String(body.slotIntervalMinutes));
  if (body.bufferMinutes !== undefined) push('booking_buffer_minutes', String(body.bufferMinutes));
  if (body.allowedTreatments !== undefined)
    push(
      'booking_allowed_treatments',
      body.allowedTreatments === 'all' ? 'all' : body.allowedTreatments.join(','),
    );
  if (body.cancellationCutoffHours !== undefined)
    push('booking_cancellation_cutoff_hours', String(body.cancellationCutoffHours));
  if (body.allowClientCancel !== undefined)
    push('booking_allow_client_cancel', String(body.allowClientCancel));
  if (body.allowReschedule !== undefined)
    push('booking_allow_reschedule', String(body.allowReschedule));
  if (body.rescheduleCutoffHours !== undefined)
    push('booking_reschedule_cutoff_hours', String(body.rescheduleCutoffHours));
  if (body.showPrices !== undefined) push('booking_show_prices', String(body.showPrices));
  if (body.pendingExpiryHours !== undefined)
    push('booking_pending_expiry_hours', String(body.pendingExpiryHours));
  if (body.autoblockNoshows !== undefined)
    push('booking_autoblock_noshows', String(body.autoblockNoshows));
  if (body.depositRequired !== undefined)
    push('booking_deposit_required', String(body.depositRequired));
  if (body.address !== undefined) push('booking_address', body.address);
  if (body.welcomeText !== undefined) push('booking_welcome_text', body.welcomeText);
  if (body.instagram !== undefined) push('booking_instagram', body.instagram);
  if (body.contactPhone !== undefined) push('booking_contact_phone', body.contactPhone);
  if (body.logoUrl !== undefined) push('booking_logo_url', body.logoUrl);
  if (body.coverUrl !== undefined) push('booking_cover_url', body.coverUrl);
  if (body.primaryColor !== undefined) push('booking_primary_color', body.primaryColor);
  if (body.secondaryColor !== undefined) push('booking_secondary_color', body.secondaryColor);
  if (body.fontPair !== undefined) push('booking_font_pair', body.fontPair);
  if (body.layoutPreset !== undefined) push('booking_layout_preset', body.layoutPreset);
  if (body.tagline !== undefined) push('booking_tagline', body.tagline);
  if (body.aboutText !== undefined) push('booking_about_text', body.aboutText);
  if (body.faq !== undefined) push('booking_faq', JSON.stringify(body.faq));
  if (body.theme !== undefined) push('booking_theme', body.theme);
  if (body.notifyEmail !== undefined) push('booking_notify_email', body.notifyEmail);
  if (body.roomLabels !== undefined) push('booking_room_labels', JSON.stringify(body.roomLabels));
  return out;
}

// Setea el booking_slug (global, editable) validando unicidad global. Devuelve el
// slug normalizado. Lanza si queda vacío o si ya lo usa otro tenant.
async function setBookingSlug(tenantId: string, raw: string): Promise<string> {
  const slug = slugify(raw);
  if (slug.length < 3) {
    throw Errors.badRequest(
      'El link debe tener al menos 3 caracteres válidos (letras, números y guiones)',
      'INVALID_BOOKING_SLUG',
    );
  }
  const [taken] = await globalDb
    .select({ id: tenants.id })
    .from(tenants)
    .where(and(eq(tenants.bookingSlug, slug), ne(tenants.id, tenantId)))
    .limit(1);
  if (taken) {
    throw Errors.conflict('Ese link ya está en uso por otro consultorio', 'BOOKING_SLUG_TAKEN');
  }
  await globalDb.update(tenants).set({ bookingSlug: slug }).where(eq(tenants.id, tenantId));
  invalidateBookingSlugCache();
  invalidateTenantCache(tenantId);
  return slug;
}

export async function updateConfig(
  db: TenantDb,
  tenant: Tenant,
  body: Static<typeof UpdateBookingConfigBody>,
): Promise<BookingConfig & { bookingSlug: string | null; bookingUrl: string | null }> {
  // El slug va a la tabla global; el resto al KV settings.
  let bookingSlug = tenant.bookingSlug;
  if (body.bookingSlug !== undefined) {
    bookingSlug = await setBookingSlug(tenant.id, body.bookingSlug);
  }

  // Activar la reserva exige tener un slug (si no, el link no existe).
  if (body.enabled === true && !bookingSlug) {
    throw Errors.badRequest(
      'Definí primero el link de reserva antes de activar la auto-reserva',
      'BOOKING_SLUG_REQUIRED',
    );
  }

  const updates = settingUpdatesFromBody(body);
  await Promise.all(updates.map(({ key, value }) => upsertSetting(db, key, value)));

  const cfg = await readBookingConfig(db);
  return { ...cfg, bookingSlug, bookingUrl: buildBookingUrl(bookingSlug) };
}

export type BrandingField = 'logo' | 'cover';

const BRANDING_SETTING_KEY: Record<BrandingField, string> = {
  logo: 'booking_logo_url',
  cover: 'booking_cover_url',
};

// Sube una imagen de branding (logo o portada) al object storage y persiste su
// URL en el KV settings del tenant. Devuelve la URL pública resultante.
export async function uploadBranding(
  db: TenantDb,
  tenant: Tenant,
  field: BrandingField,
  buffer: Buffer,
  contentType: string,
): Promise<{ url: string }> {
  const url = await uploadImage(buffer, contentType, `branding/${tenant.id}/${field}`);
  await upsertSetting(db, BRANDING_SETTING_KEY[field], url);
  return { url };
}

// ── Solicitudes ──────────────────────────────────────────────────────────────

export function listRequests(db: TenantDb, status: 'pending' | 'approved' | 'rejected') {
  return repo.listRequests(db, status);
}

export async function approveRequest(db: TenantDb, id: string): Promise<void> {
  const info = await repo.requestNotificationData(db, id);
  const ok = await repo.approveRequest(db, id);
  if (!ok) throw Errors.notFound('Solicitud no encontrada o ya resuelta', 'BOOKING_REQUEST_NOT_FOUND');
  void notifyRequestResolution(db, info, 'approved');
}

export async function rejectRequest(db: TenantDb, id: string): Promise<void> {
  const info = await repo.requestNotificationData(db, id);
  const ok = await repo.rejectRequest(db, id);
  if (!ok) throw Errors.notFound('Solicitud no encontrada o ya resuelta', 'BOOKING_REQUEST_NOT_FOUND');
  void notifyRequestResolution(db, info, 'rejected');
}

// Email best-effort al paciente al aprobar/rechazar. No bloquea la acción.
async function notifyRequestResolution(
  db: TenantDb,
  info: Awaited<ReturnType<typeof repo.requestNotificationData>>,
  outcome: 'approved' | 'rejected',
): Promise<void> {
  if (!info?.email) return;
  const clinicName = (await repo.getSettingValue(db, 'clinic_name')) || 'Consultorio';
  const data = {
    patientName: info.firstName ?? 'Hola',
    clinicName,
    when: new Date(info.datetime),
    treatmentName: info.treatmentName,
    durationMinutes: info.durationMinutes,
  };
  const send = outcome === 'approved' ? sendBookingApprovedEmail : sendBookingRejectedEmail;
  await send(info.email, data).catch(() => undefined);
}

// ── Feriados / cierres ───────────────────────────────────────────────────────

export function listClosedDates(db: TenantDb) {
  return repo.listClosedDates(db);
}

export function createClosedDate(db: TenantDb, body: Static<typeof CreateClosedDateBody>) {
  return repo.createClosedDate(db, { date: body.date, reason: body.reason ?? null });
}

export async function deleteClosedDate(db: TenantDb, id: string): Promise<void> {
  const ok = await repo.deleteClosedDate(db, id);
  if (!ok) throw Errors.notFound('Fecha no encontrada', 'CLOSED_DATE_NOT_FOUND');
}

// ── Horario semanal ──────────────────────────────────────────────────────────

export function getClinicHours(db: TenantDb) {
  return repo.getClinicHours(db);
}

export async function putClinicHours(
  db: TenantDb,
  entries: { weekday: number; startTime: string; endTime: string; capacity?: number | null }[],
) {
  for (const e of entries) {
    if (e.startTime >= e.endTime) {
      throw Errors.badRequest('La hora de inicio debe ser anterior a la de fin', 'INVALID_HOURS');
    }
  }
  await repo.replaceClinicHours(db, entries);
  return repo.getClinicHours(db);
}

// ── Camillas / operadores por servicio ───────────────────────────────────────

export async function getTreatmentRooms(db: TenantDb, treatmentId: string) {
  return { rooms: await repo.getTreatmentRooms(db, treatmentId) };
}

export async function putTreatmentRooms(db: TenantDb, treatmentId: string, rooms: number[]) {
  // Dedup + orden estable.
  const unique = [...new Set(rooms)].sort((a, b) => a - b);
  await repo.replaceTreatmentRooms(db, treatmentId, unique);
  return { rooms: unique };
}

export async function getTreatmentCapacity(db: TenantDb, treatmentId: string) {
  return { maxConcurrent: await repo.getTreatmentMaxConcurrent(db, treatmentId) };
}

export async function putTreatmentCapacity(
  db: TenantDb,
  treatmentId: string,
  maxConcurrent: number | null,
) {
  const ok = await repo.setTreatmentMaxConcurrent(db, treatmentId, maxConcurrent);
  if (!ok) throw Errors.notFound('Servicio no encontrado', 'TREATMENT_NOT_FOUND');
  return { maxConcurrent };
}

export async function getTreatmentOperators(db: TenantDb, treatmentId: string) {
  return { employeeIds: await repo.getTreatmentOperators(db, treatmentId) };
}

export async function putTreatmentOperators(
  db: TenantDb,
  treatmentId: string,
  employeeIds: string[],
) {
  await repo.replaceTreatmentOperators(db, treatmentId, [...new Set(employeeIds)]);
  return { employeeIds: await repo.getTreatmentOperators(db, treatmentId) };
}
