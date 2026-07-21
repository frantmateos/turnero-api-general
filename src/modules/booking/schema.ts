import { Type } from '@sinclair/typebox';
import { DataResponse, ErrorResponse, IsoDateTime, Nullable } from '../../lib/schemas.js';

// ── Config de reservas ───────────────────────────────────────────────────────

const ApprovalMode = Type.Union([
  Type.Literal('manual'),
  Type.Literal('new_clients_only'),
  Type.Literal('instant'),
]);
const AllowedTreatments = Type.Union([
  Type.Literal('all'),
  Type.Array(Type.String({ format: 'uuid' })),
]);
const RoomLabels = Type.Record(Type.String(), Type.String());
const FontPair = Type.Union([
  Type.Literal('classic'),
  Type.Literal('editorial'),
  Type.Literal('modern'),
  Type.Literal('warm'),
]);
const LayoutPreset = Type.Union([
  Type.Literal('clinico'),
  Type.Literal('editorial'),
  Type.Literal('bold'),
]);
const HexColor = Type.String({ pattern: '^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$' });
const FaqList = Type.Array(
  Type.Object({ q: Type.String({ maxLength: 200 }), a: Type.String({ maxLength: 1000 }) }),
);

export const BookingConfigSchema = Type.Object({
  enabled: Type.Boolean(),
  operatorRequired: Type.Boolean(),
  approvalMode: ApprovalMode,
  minNoticeHours: Type.Integer({ minimum: 0 }),
  maxAdvanceDays: Type.Integer({ minimum: 1 }),
  slotIntervalMinutes: Type.Integer({ minimum: 5 }),
  bufferMinutes: Type.Integer({ minimum: 0 }),
  allowedTreatments: AllowedTreatments,
  cancellationCutoffHours: Type.Integer({ minimum: 0 }),
  allowClientCancel: Type.Boolean(),
  allowReschedule: Type.Boolean(),
  rescheduleCutoffHours: Type.Integer({ minimum: 0 }),
  showPrices: Type.Boolean(),
  pendingExpiryHours: Type.Integer({ minimum: 0 }),
  autoblockNoshows: Type.Integer({ minimum: 0 }),
  depositRequired: Type.Boolean(),
  address: Type.String(),
  welcomeText: Type.String(),
  instagram: Type.String(),
  contactPhone: Type.String(),
  logoUrl: Type.String(),
  coverUrl: Type.String(),
  primaryColor: Type.String(),
  secondaryColor: Type.String(),
  fontPair: FontPair,
  layoutPreset: LayoutPreset,
  tagline: Type.String(),
  aboutText: Type.String(),
  faq: FaqList,
  theme: Type.Union([Type.Literal('light'), Type.Literal('dark')]),
  notifyEmail: Type.String(),
  roomLabels: RoomLabels,
  scheduleStart: Type.String(),
  scheduleEnd: Type.String(),
  boxesCount: Type.Integer({ minimum: 1 }),
  // Slug público + link armado (derivados de la tabla global tenants + APP_URL).
  bookingSlug: Nullable(Type.String()),
  bookingUrl: Nullable(Type.String()),
});

export const BookingConfigResponse = DataResponse(BookingConfigSchema);

// Todos los campos opcionales: el front manda solo lo que cambia. `bookingSlug`
// se valida por unicidad global; el resto van al KV settings.
export const UpdateBookingConfigBody = Type.Partial(
  Type.Object({
    enabled: Type.Boolean(),
    operatorRequired: Type.Boolean(),
    approvalMode: ApprovalMode,
    minNoticeHours: Type.Integer({ minimum: 0 }),
    maxAdvanceDays: Type.Integer({ minimum: 1 }),
    slotIntervalMinutes: Type.Integer({ minimum: 5 }),
    bufferMinutes: Type.Integer({ minimum: 0 }),
    allowedTreatments: AllowedTreatments,
    cancellationCutoffHours: Type.Integer({ minimum: 0 }),
    allowClientCancel: Type.Boolean(),
    allowReschedule: Type.Boolean(),
    rescheduleCutoffHours: Type.Integer({ minimum: 0 }),
    showPrices: Type.Boolean(),
    pendingExpiryHours: Type.Integer({ minimum: 0 }),
    autoblockNoshows: Type.Integer({ minimum: 0 }),
    depositRequired: Type.Boolean(),
    address: Type.String(),
    welcomeText: Type.String(),
    instagram: Type.String(),
    contactPhone: Type.String(),
    // logoUrl/coverUrl se setean vía el endpoint de upload; acá solo se permite
    // vaciarlos (mandar '') para quitar la imagen.
    logoUrl: Type.String({ maxLength: 500 }),
    coverUrl: Type.String({ maxLength: 500 }),
    primaryColor: HexColor,
    secondaryColor: HexColor,
    fontPair: FontPair,
    layoutPreset: LayoutPreset,
    tagline: Type.String({ maxLength: 80 }),
    aboutText: Type.String({ maxLength: 600 }),
    faq: FaqList,
    theme: Type.Union([Type.Literal('light'), Type.Literal('dark')]),
    notifyEmail: Type.String(),
    roomLabels: RoomLabels,
    bookingSlug: Type.String({ minLength: 3, maxLength: 40 }),
  }),
);

// Horario semanal de la clínica.
export const ClinicHoursEntry = Type.Object({
  weekday: Type.Integer({ minimum: 0, maximum: 6 }),
  startTime: Type.String({ pattern: '^([01]\\d|2[0-3]):[0-5]\\d(:[0-5]\\d)?$' }),
  endTime: Type.String({ pattern: '^([01]\\d|2[0-3]):[0-5]\\d(:[0-5]\\d)?$' }),
  // Turnos en paralelo de esa franja (modo boxes). Nullable/ausente = usa boxes.
  capacity: Type.Optional(Nullable(Type.Integer({ minimum: 1 }))),
});
export const ClinicHoursResponse = DataResponse(Type.Array(ClinicHoursEntry));
export const PutClinicHoursBody = Type.Object({ entries: Type.Array(ClinicHoursEntry) });

// Camillas / operadores por servicio.
export const TreatmentRoomsResponse = DataResponse(
  Type.Object({ rooms: Type.Array(Type.Integer()) }),
);
export const PutTreatmentRoomsBody = Type.Object({ rooms: Type.Array(Type.Integer({ minimum: 1 })) });
export const TreatmentOperatorsResponse = DataResponse(
  Type.Object({ employeeIds: Type.Array(Type.String({ format: 'uuid' })) }),
);
export const PutTreatmentOperatorsBody = Type.Object({
  employeeIds: Type.Array(Type.String({ format: 'uuid' })),
});

// Tope de turnos en paralelo por servicio. null = sin límite propio.
export const TreatmentCapacityResponse = DataResponse(
  Type.Object({ maxConcurrent: Nullable(Type.Integer({ minimum: 1 })) }),
);
export const PutTreatmentCapacityBody = Type.Object({
  maxConcurrent: Nullable(Type.Integer({ minimum: 1 })),
});

// ── Solicitudes de auto-reserva ──────────────────────────────────────────────

export const BookingRequest = Type.Object({
  id: Type.String({ format: 'uuid' }),
  datetime: IsoDateTime,
  durationMinutes: Type.Integer(),
  room: Type.Integer(),
  bookingStatus: Type.String(),
  treatmentId: Type.String({ format: 'uuid' }),
  treatmentName: Nullable(Type.String()),
  clientId: Nullable(Type.String({ format: 'uuid' })),
  clientName: Nullable(Type.String()),
  clientPhone: Nullable(Type.String()),
  employeeId: Nullable(Type.String({ format: 'uuid' })),
  employeeName: Nullable(Type.String()),
  notes: Nullable(Type.String()),
  createdAt: IsoDateTime,
});

export const BookingRequestListResponse = DataResponse(Type.Array(BookingRequest));

export const BookingRequestStatusQuery = Type.Object({
  status: Type.Optional(
    Type.Union([Type.Literal('pending'), Type.Literal('approved'), Type.Literal('rejected')]),
  ),
});

// ── Feriados / cierres de clínica ────────────────────────────────────────────

export const ClosedDate = Type.Object({
  id: Type.String({ format: 'uuid' }),
  date: Type.String(),
  reason: Nullable(Type.String()),
  createdAt: IsoDateTime,
});

export const ClosedDateListResponse = DataResponse(Type.Array(ClosedDate));
export const ClosedDateResponse = DataResponse(ClosedDate);

export const CreateClosedDateBody = Type.Object({
  date: Type.String({ format: 'date' }),
  reason: Type.Optional(Nullable(Type.String())),
});

export { ErrorResponse };
