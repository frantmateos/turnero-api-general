import { inArray } from 'drizzle-orm';
import type { TenantDb } from '../../db/index.js';
import { settings } from '../../db/tenant/schema.js';

// Configuración de auto-reserva, derivada del KV `settings`. Se lee tanto desde
// el módulo autenticado (para editarla) como desde las rutas públicas (para el
// motor de disponibilidad). Reusa las claves de agenda ya existentes
// (schedule_start/end, boxes_count) y agrega las propias del booking.

export type ApprovalMode = 'manual' | 'new_clients_only' | 'instant';
export type FontPair = 'classic' | 'editorial' | 'modern' | 'warm';
export type LayoutPreset = 'clinico' | 'editorial' | 'bold';

export const FONT_PAIRS: readonly FontPair[] = ['classic', 'editorial', 'modern', 'warm'];
export const LAYOUT_PRESETS: readonly LayoutPreset[] = ['clinico', 'editorial', 'bold'];

export interface BookingConfig {
  enabled: boolean;
  // Motor unificado: si true, un servicio necesita un operador elegible libre
  // además de una camilla válida. Si false, capacidad solo por camillas.
  operatorRequired: boolean;
  approvalMode: ApprovalMode;
  minNoticeHours: number;
  maxAdvanceDays: number;
  slotIntervalMinutes: number;
  bufferMinutes: number;
  // 'all' = todos los tratamientos activos; o lista de treatmentId habilitados.
  allowedTreatments: 'all' | string[];
  cancellationCutoffHours: number;
  allowClientCancel: boolean;
  allowReschedule: boolean;
  rescheduleCutoffHours: number;
  showPrices: boolean;
  pendingExpiryHours: number;
  autoblockNoshows: number; // 0 = off
  // Pay-to-book: si true, el cliente debe pagar la seña para confirmar la reserva
  // online (requiere MercadoPago vinculado + seña configurada en el servicio).
  depositRequired: boolean;
  // Presentación de la página pública.
  address: string;
  welcomeText: string;
  instagram: string;
  contactPhone: string;
  // Branding de la página pública. logoUrl/coverUrl apuntan al object storage
  // (se setean vía el endpoint de upload, no editables como texto libre).
  logoUrl: string;
  coverUrl: string;
  primaryColor: string; // hex, ej '#7c3aed'
  secondaryColor: string; // hex, acento secundario del preset
  fontPair: FontPair; // par tipográfico curado
  layoutPreset: LayoutPreset; // preset visual de la página
  tagline: string; // subtítulo editable ("Reservá tu turno online")
  aboutText: string; // "Sobre nosotros" (2-4 líneas)
  faq: { q: string; a: string }[]; // preguntas frecuentes editables
  theme: 'light' | 'dark';
  // Email al que avisar de solicitudes nuevas (vacío = owners del tenant).
  notifyEmail: string;
  // Etiquetas de camilla: { "2": "Sala láser" }.
  roomLabels: Record<string, string>;
  // Reusadas de la config de agenda existente.
  scheduleStart: string; // 'HH:MM'
  scheduleEnd: string; // 'HH:MM'
  boxesCount: number;
}

// Claves KV que componen la config de reserva (+ las de agenda reusadas).
export const BOOKING_SETTING_KEYS = [
  'online_booking_enabled',
  'booking_operator_required',
  'booking_capacity_mode', // legacy, para back-compat al leer
  'booking_approval_mode',
  'booking_min_notice_hours',
  'booking_max_advance_days',
  'booking_slot_interval_minutes',
  'booking_buffer_minutes',
  'booking_allowed_treatments',
  'booking_cancellation_cutoff_hours',
  'booking_allow_client_cancel',
  'booking_allow_reschedule',
  'booking_reschedule_cutoff_hours',
  'booking_show_prices',
  'booking_pending_expiry_hours',
  'booking_autoblock_noshows',
  'booking_deposit_required',
  'booking_address',
  'booking_welcome_text',
  'booking_instagram',
  'booking_contact_phone',
  'booking_logo_url',
  'booking_cover_url',
  'booking_primary_color',
  'booking_secondary_color',
  'booking_font_pair',
  'booking_layout_preset',
  'booking_tagline',
  'booking_about_text',
  'booking_faq',
  'booking_theme',
  'booking_notify_email',
  'booking_room_labels',
  'schedule_start',
  'schedule_end',
  'boxes_count',
] as const;

export const BOOKING_CONFIG_DEFAULTS: BookingConfig = {
  enabled: false,
  operatorRequired: false,
  approvalMode: 'manual',
  minNoticeHours: 2,
  maxAdvanceDays: 60,
  slotIntervalMinutes: 30,
  bufferMinutes: 0,
  allowedTreatments: 'all',
  cancellationCutoffHours: 24,
  allowClientCancel: true,
  allowReschedule: true,
  rescheduleCutoffHours: 24,
  showPrices: true,
  pendingExpiryHours: 48,
  autoblockNoshows: 0,
  depositRequired: false,
  address: '',
  welcomeText: '',
  instagram: '',
  contactPhone: '',
  logoUrl: '',
  coverUrl: '',
  primaryColor: '#5B6B54',
  secondaryColor: '#ECEAE0',
  fontPair: 'classic',
  layoutPreset: 'clinico',
  tagline: 'Reservá tu turno online',
  aboutText: '',
  faq: [],
  theme: 'light',
  notifyEmail: '',
  roomLabels: {},
  scheduleStart: '09:00',
  scheduleEnd: '20:00',
  boxesCount: 3,
};

function parseInt10(value: string | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) ? n : fallback;
}

function parseBool(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined) return fallback;
  return value === 'true';
}

function parseAllowedTreatments(value: string | undefined): 'all' | string[] {
  if (!value || value === 'all') return 'all';
  const ids = value
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return ids.length ? ids : 'all';
}

function parseRoomLabels(value: string | undefined): Record<string, string> {
  if (!value) return {};
  try {
    const parsed: unknown = JSON.parse(value);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, string>;
    }
  } catch {
    // valor corrupto: ignorar
  }
  return {};
}

function parseApprovalMode(value: string | undefined): ApprovalMode {
  if (value === 'new_clients_only' || value === 'instant') return value;
  return 'manual';
}

function parseTheme(value: string | undefined): 'light' | 'dark' {
  return value === 'dark' ? 'dark' : 'light';
}

function parseFontPair(value: string | undefined): FontPair {
  return FONT_PAIRS.includes(value as FontPair) ? (value as FontPair) : 'classic';
}

function parseLayoutPreset(value: string | undefined): LayoutPreset {
  return LAYOUT_PRESETS.includes(value as LayoutPreset) ? (value as LayoutPreset) : 'clinico';
}

// FAQ = JSON `[{q,a}]`. Ignora entradas mal formadas o valor corrupto.
function parseFaq(value: string | undefined): { q: string; a: string }[] {
  if (!value) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (e): e is { q: string; a: string } =>
          !!e && typeof e === 'object' && typeof (e as { q: unknown }).q === 'string' &&
          typeof (e as { a: unknown }).a === 'string',
      )
      .map((e) => ({ q: e.q, a: e.a }));
  } catch {
    return [];
  }
}

// Solo aceptamos hex #RGB o #RRGGBB; cualquier otra cosa cae al default (evita
// inyectar valores arbitrarios en el style de la página pública).
function parseHexColor(value: string | undefined, fallback: string): string {
  if (value && /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(value)) return value;
  return fallback;
}

// Lee y parsea la config de reserva del tenant (aplica defaults por clave).
export async function readBookingConfig(db: TenantDb): Promise<BookingConfig> {
  const rows = await db
    .select({ key: settings.key, value: settings.value })
    .from(settings)
    .where(inArray(settings.key, [...BOOKING_SETTING_KEYS]));
  const map = Object.fromEntries(rows.map((r) => [r.key, r.value])) as Record<string, string>;
  const d = BOOKING_CONFIG_DEFAULTS;

  // Back-compat: si no está la clave nueva, derivar del capacity_mode viejo.
  const operatorRequired =
    map['booking_operator_required'] !== undefined
      ? parseBool(map['booking_operator_required'], d.operatorRequired)
      : map['booking_capacity_mode'] === 'professional';

  return {
    enabled: parseBool(map['online_booking_enabled'], d.enabled),
    operatorRequired,
    approvalMode: parseApprovalMode(map['booking_approval_mode']),
    minNoticeHours: parseInt10(map['booking_min_notice_hours'], d.minNoticeHours),
    maxAdvanceDays: parseInt10(map['booking_max_advance_days'], d.maxAdvanceDays),
    slotIntervalMinutes: parseInt10(map['booking_slot_interval_minutes'], d.slotIntervalMinutes),
    bufferMinutes: parseInt10(map['booking_buffer_minutes'], d.bufferMinutes),
    allowedTreatments: parseAllowedTreatments(map['booking_allowed_treatments']),
    cancellationCutoffHours: parseInt10(
      map['booking_cancellation_cutoff_hours'],
      d.cancellationCutoffHours,
    ),
    allowClientCancel: parseBool(map['booking_allow_client_cancel'], d.allowClientCancel),
    allowReschedule: parseBool(map['booking_allow_reschedule'], d.allowReschedule),
    rescheduleCutoffHours: parseInt10(
      map['booking_reschedule_cutoff_hours'],
      d.rescheduleCutoffHours,
    ),
    showPrices: parseBool(map['booking_show_prices'], d.showPrices),
    pendingExpiryHours: parseInt10(map['booking_pending_expiry_hours'], d.pendingExpiryHours),
    autoblockNoshows: parseInt10(map['booking_autoblock_noshows'], d.autoblockNoshows),
    depositRequired: parseBool(map['booking_deposit_required'], d.depositRequired),
    address: map['booking_address'] ?? d.address,
    welcomeText: map['booking_welcome_text'] ?? d.welcomeText,
    instagram: map['booking_instagram'] ?? d.instagram,
    contactPhone: map['booking_contact_phone'] ?? d.contactPhone,
    logoUrl: map['booking_logo_url'] ?? d.logoUrl,
    coverUrl: map['booking_cover_url'] ?? d.coverUrl,
    primaryColor: parseHexColor(map['booking_primary_color'], d.primaryColor),
    secondaryColor: parseHexColor(map['booking_secondary_color'], d.secondaryColor),
    fontPair: parseFontPair(map['booking_font_pair']),
    layoutPreset: parseLayoutPreset(map['booking_layout_preset']),
    tagline: map['booking_tagline'] ?? d.tagline,
    aboutText: map['booking_about_text'] ?? d.aboutText,
    faq: parseFaq(map['booking_faq']),
    theme: parseTheme(map['booking_theme']),
    notifyEmail: map['booking_notify_email'] ?? d.notifyEmail,
    roomLabels: parseRoomLabels(map['booking_room_labels']),
    scheduleStart: map['schedule_start'] || d.scheduleStart,
    scheduleEnd: map['schedule_end'] || d.scheduleEnd,
    boxesCount: parseInt10(map['boxes_count'], d.boxesCount),
  };
}
