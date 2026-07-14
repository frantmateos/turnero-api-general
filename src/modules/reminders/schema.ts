import { Type } from '@sinclair/typebox';
import { DataResponse, IsoDateTime, Nullable } from '../../lib/schemas.js';

const DateOnly = Type.String({ pattern: '^\\d{4}-\\d{2}-\\d{2}$' });

export const StatsQuery = Type.Object({
  from: Type.Optional(DateOnly),
  to: Type.Optional(DateOnly),
});

export const ReminderStats = Type.Object({
  sent: Type.Integer(),
  delivered: Type.Integer(),
  read: Type.Integer(),
  failed: Type.Integer(),
  confirmed: Type.Integer(),
  declined: Type.Integer(),
  /** Enviados sin respuesta ni fallo (todavía puede contestar). */
  pending: Type.Integer(),
  /** confirmed / sent — 0 si no hubo envíos. */
  confirmationRate: Type.Number(),
});

export const ReminderStatsResponse = DataResponse(ReminderStats);

export const ReminderUsage = Type.Object({
  /** Mensajes enviados en el mes calendario en curso (hora ARG). */
  monthlySent: Type.Integer(),
  /** Cupo mensual del tenant (override propio o default de plataforma). */
  monthlyLimit: Type.Integer(),
  /** Restantes = max(0, limit - sent). */
  remaining: Type.Integer(),
  /** Primer día del mes siguiente (YYYY-MM-01), cuándo se renueva el cupo. */
  resetsAt: Type.String(),
});

export const ReminderUsageResponse = DataResponse(ReminderUsage);

export const MessagesQuery = Type.Object({
  from: Type.Optional(DateOnly),
  to: Type.Optional(DateOnly),
  page: Type.Optional(Type.Integer({ minimum: 1 })),
  pageSize: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
});

export const ReminderMessageItem = Type.Object({
  id: Type.String({ format: 'uuid' }),
  createdAt: IsoDateTime,
  offsetHours: Type.Integer(),
  templateKey: Type.String(),
  phone: Type.String(),
  status: Type.String(), // sent | delivered | read | failed
  errorCode: Nullable(Type.Integer()),
  response: Type.String(), // none | confirmed | declined
  respondedAt: Nullable(IsoDateTime),
  appointmentId: Type.String({ format: 'uuid' }),
  appointmentDatetime: IsoDateTime,
  clientFirstName: Nullable(Type.String()),
  clientLastName: Nullable(Type.String()),
  treatmentName: Nullable(Type.String()),
});

export const ReminderMessagesResponse = DataResponse(
  Type.Object({
    items: Type.Array(ReminderMessageItem),
    total: Type.Integer(),
    page: Type.Integer(),
    pageSize: Type.Integer(),
  }),
);

export const ReminderTemplateItem = Type.Object({
  key: Type.String(),
  preview: Type.String(),
  buttons: Type.Object({ yes: Type.String(), no: Type.String() }),
  requiresCancellationCutoff: Type.Boolean(),
  requiresContactPhone: Type.Boolean(),
});

export const ReminderTemplatesResponse = DataResponse(Type.Array(ReminderTemplateItem));
