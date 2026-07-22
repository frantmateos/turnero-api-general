import { Type } from '@sinclair/typebox';
import { DataResponse, IsoDateTime, Money, Nullable } from '../../lib/schemas.js';

export const AttendanceStatus = Type.Union([
  Type.Literal('expected'),
  Type.Literal('present'),
  Type.Literal('absent'),
]);

export const PaymentStatus = Type.Union([
  Type.Literal('unpaid'),
  Type.Literal('partial'),
  Type.Literal('paid'),
  Type.Literal('covered_by_package'),
]);

// Respuesta del paciente al recordatorio de WhatsApp.
export const ConfirmationStatus = Type.Union([
  Type.Literal('none'),
  Type.Literal('confirmed'),
  Type.Literal('declined'),
]);

// Estado de envío del último recordatorio de WhatsApp vigente (null = aún no enviado).
export const ReminderStatus = Type.Union([
  Type.Literal('sent'),
  Type.Literal('delivered'),
  Type.Literal('read'),
  Type.Literal('failed'),
]);

// Estado de la seña del turno (denormalizado en appointments para la agenda).
export const DepositStatus = Type.Union([
  Type.Literal('none'),
  Type.Literal('pending'),
  Type.Literal('paid'),
  Type.Literal('refunded'),
  Type.Literal('expired'),
]);

const PaymentMethod = Type.Union([
  Type.Literal('cash'),
  Type.Literal('transfer'),
  Type.Literal('debit'),
  Type.Literal('credit'),
  Type.Literal('mercadopago'),
]);

const PaymentItem = Type.Object({
  id: Type.String({ format: 'uuid' }),
  amount: Money,
  method: Type.String(),
  status: Type.String(),
  date: IsoDateTime,
  notes: Nullable(Type.String()),
});

const appointmentBaseProps = {
  id: Type.String({ format: 'uuid' }),
  datetime: IsoDateTime,
  durationMinutes: Type.Integer(),
  room: Type.Integer(),
  attendance: AttendanceStatus,
  paymentStatus: PaymentStatus,
  confirmationStatus: ConfirmationStatus,
  confirmationAt: Nullable(IsoDateTime),
  reminderStatus: Nullable(ReminderStatus),
  reminderLastSentAt: Nullable(IsoDateTime),
  price: Nullable(Money),
  amountPaid: Money,
  pendingBalance: Money,
  depositStatus: DepositStatus,
  depositAmount: Nullable(Money),
  notes: Nullable(Type.String()),
  packageId: Nullable(Type.String({ format: 'uuid' })),
  clientId: Nullable(Type.String({ format: 'uuid' })),
  clientFirstName: Nullable(Type.String()),
  clientLastName: Nullable(Type.String()),
  clientPhone: Nullable(Type.String()),
  treatmentId: Type.String({ format: 'uuid' }),
  treatmentName: Nullable(Type.String()),
  employeeId: Nullable(Type.String({ format: 'uuid' })),
  employeeName: Nullable(Type.String()),
  employeeColor: Nullable(Type.String()),
};

export const AppointmentListItem = Type.Object(appointmentBaseProps);
export const AppointmentDetail = Type.Object({
  ...appointmentBaseProps,
  payments: Type.Array(PaymentItem),
});

export const AppointmentListResponse = DataResponse(Type.Array(AppointmentListItem));
export const AppointmentResponse = DataResponse(AppointmentDetail);

export const ListAppointmentsQuery = Type.Object({
  date: Type.Optional(Type.String({ pattern: '^\\d{4}-\\d{2}-\\d{2}$' })),
  from: Type.Optional(Type.String({ pattern: '^\\d{4}-\\d{2}-\\d{2}$' })),
  to: Type.Optional(Type.String({ pattern: '^\\d{4}-\\d{2}-\\d{2}$' })),
});

export const CreateAppointmentBody = Type.Object({
  clientId: Type.Optional(Nullable(Type.String({ format: 'uuid' }))),
  treatmentId: Type.String({ format: 'uuid' }),
  employeeId: Type.Optional(Nullable(Type.String({ format: 'uuid' }))),
  packageId: Type.Optional(Nullable(Type.String({ format: 'uuid' }))),
  packageTreatmentId: Type.Optional(Nullable(Type.String({ format: 'uuid' }))),
  room: Type.Integer({ minimum: 1, maximum: 5 }),
  datetime: Type.String({ format: 'date-time' }),
  durationMinutes: Type.Optional(Type.Integer({ minimum: 1 })),
  price: Type.Optional(Nullable(Type.Union([Type.Number({ minimum: 0 }), Type.String()]))),
  notes: Type.Optional(Nullable(Type.String())),
});

export const UpdateAppointmentBody = Type.Partial(
  Type.Object({
    datetime: Type.String({ format: 'date-time' }),
    room: Type.Integer({ minimum: 1, maximum: 5 }),
    treatmentId: Type.String({ format: 'uuid' }),
    employeeId: Nullable(Type.String({ format: 'uuid' })),
    price: Nullable(Type.Union([Type.Number({ minimum: 0 }), Type.String()])),
    notes: Nullable(Type.String()),
  }),
);

export const UpdateAttendanceBody = Type.Object({
  attendance: Type.Union([Type.Literal('present'), Type.Literal('absent')]),
});

export const RecordPaymentBody = Type.Object({
  localDate: Type.Optional(Type.String({ pattern: '^\\d{4}-\\d{2}-\\d{2}$' })),
  amount: Type.Union([Type.Number({ minimum: 0 }), Type.String()]),
  method: PaymentMethod,
  notes: Type.Optional(Nullable(Type.String())),
});

export const PendingPaymentItem = Type.Object({
  id: Type.String({ format: 'uuid' }),
  datetime: IsoDateTime,
  price: Nullable(Money),
  amountPaid: Money,
  pendingBalance: Money,
  paymentStatus: PaymentStatus,
  clientId: Nullable(Type.String({ format: 'uuid' })),
  clientFirstName: Nullable(Type.String()),
  clientLastName: Nullable(Type.String()),
  clientPhone: Nullable(Type.String()),
  treatmentName: Nullable(Type.String()),
  employeeName: Nullable(Type.String()),
});

export const PendingPaymentsResponse = DataResponse(Type.Array(PendingPaymentItem));

export const PaymentIdParam = Type.Object({
  id: Type.String({ format: 'uuid' }),
  paymentId: Type.String({ format: 'uuid' }),
});
