import { Type } from '@sinclair/typebox';
import { DataResponse, IsoDateTime, Nullable } from '../../lib/schemas.js';

const Shift = Type.Union([
  Type.Literal('morning'),
  Type.Literal('afternoon'),
  Type.Literal('both'),
]);

export const Employee = Type.Object({
  id: Type.String({ format: 'uuid' }),
  firstName: Type.String(),
  lastName: Type.String(),
  active: Type.Boolean(),
  color: Nullable(Type.String()),
  shift: Nullable(Type.String()),
  createdAt: IsoDateTime,
});

export const EmployeeListResponse = DataResponse(Type.Array(Employee));
export const EmployeeResponse = DataResponse(Employee);

export const CreateEmployeeBody = Type.Object({
  firstName: Type.String({ minLength: 1 }),
  lastName: Type.String({ minLength: 1 }),
  color: Type.Optional(Nullable(Type.String())),
  shift: Type.Optional(Nullable(Shift)),
});

export const UpdateEmployeeBody = Type.Partial(
  Type.Object({
    firstName: Type.String({ minLength: 1 }),
    lastName: Type.String({ minLength: 1 }),
    active: Type.Boolean(),
    color: Nullable(Type.String()),
    shift: Nullable(Shift),
  }),
);

// ── Scheduling por profesional (modo professional de auto-reserva) ────────────

// 'HH:MM' o 'HH:MM:SS' (Postgres `time`).
const TimeString = Type.String({ pattern: '^([01]\\d|2[0-3]):[0-5]\\d(:[0-5]\\d)?$' });

export const ScheduleEntry = Type.Object({
  weekday: Type.Integer({ minimum: 0, maximum: 6 }), // 0=domingo .. 6=sábado
  startTime: TimeString,
  endTime: TimeString,
});

export const ScheduleResponse = DataResponse(Type.Array(ScheduleEntry));
// El PUT reemplaza el horario completo de la empleada (idempotente).
export const PutScheduleBody = Type.Object({ entries: Type.Array(ScheduleEntry) });

export const EligibleTreatmentsResponse = DataResponse(
  Type.Object({ treatmentIds: Type.Array(Type.String({ format: 'uuid' })) }),
);
export const PutTreatmentsBody = Type.Object({
  treatmentIds: Type.Array(Type.String({ format: 'uuid' })),
});

export const TimeOff = Type.Object({
  id: Type.String({ format: 'uuid' }),
  startDate: Type.String(),
  endDate: Type.String(),
  reason: Nullable(Type.String()),
  createdAt: IsoDateTime,
});
export const TimeOffListResponse = DataResponse(Type.Array(TimeOff));
export const TimeOffResponse = DataResponse(TimeOff);
export const CreateTimeOffBody = Type.Object({
  startDate: Type.String({ format: 'date' }),
  endDate: Type.String({ format: 'date' }),
  reason: Type.Optional(Nullable(Type.String())),
});
