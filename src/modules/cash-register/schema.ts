import { Type } from '@sinclair/typebox';
import { DataResponse, IsoDateTime, Money, Nullable } from '../../lib/schemas.js';

export const CashRegisterSchema = Type.Object({
  id: Type.String({ format: 'uuid' }),
  date: Type.String(),
  openingBalance: Money,
  closingBalance: Nullable(Money),
  closed: Type.Boolean(),
  openingNotes: Nullable(Type.String()),
  closingNotes: Nullable(Type.String()),
  openedById: Nullable(Type.String({ format: 'uuid' })),
  closedById: Nullable(Type.String({ format: 'uuid' })),
  createdAt: IsoDateTime,
});

export const CashRegisterSummary = Type.Object({
  totalCash: Money,
  totalTransfer: Money,
  totalDebit: Money,
  totalCredit: Money,
  totalMercadopago: Money,
  totalGeneral: Money,
  totalAppointments: Money,
  totalSales: Money,
  totalPackages: Money,
  totalChange: Money,
  totalExpenses: Money,
  totalOutflow: Money,
  pendingAppointments: Type.Integer(),
  pendingAppointmentsAmount: Money,
  pendingSales: Type.Integer(),
  pendingSalesAmount: Money,
  expectedCash: Money,
  difference: Nullable(Money),
  packageSessionsUsed: Type.Integer(),
  completedAppointments: Type.Integer(),
});

export const ExpenseType = Type.Union([Type.Literal('change'), Type.Literal('expense')]);

export const CashExpenseSchema = Type.Object({
  id: Type.String({ format: 'uuid' }),
  type: ExpenseType,
  amount: Money,
  description: Type.String(),
  createdAt: IsoDateTime,
});

export const CashMovement = Type.Object({
  id: Type.String(),
  type: Type.Union([
    Type.Literal('appointment'),
    Type.Literal('sale'),
    Type.Literal('package'),
    Type.Literal('outflow'),
  ]),
  time: IsoDateTime,
  description: Type.String(),
  clientName: Nullable(Type.String()),
  employeeName: Nullable(Type.String()),
  amount: Money,
  paymentMethod: Type.String(),
  appointmentId: Type.Optional(Nullable(Type.String({ format: 'uuid' }))),
  saleId: Type.Optional(Nullable(Type.String({ format: 'uuid' }))),
  quantity: Type.Optional(Nullable(Type.Integer())),
  trackStock: Type.Optional(Nullable(Type.Boolean())),
  outflowType: Type.Optional(Nullable(ExpenseType)),
});

export const PendingAppointmentSummary = Type.Object({
  id: Type.String({ format: 'uuid' }),
  datetime: IsoDateTime,
  price: Nullable(Money),
  clientName: Nullable(Type.String()),
  treatmentName: Nullable(Type.String()),
  employeeName: Nullable(Type.String()),
});

export const PendingSaleSummary = Type.Object({
  id: Type.String({ format: 'uuid' }),
  date: IsoDateTime,
  total: Money,
  amountPaid: Money,
  pendingBalance: Money,
  paymentStatus: Type.String(),
  productName: Nullable(Type.String()),
  clientName: Nullable(Type.String()),
});

export const CashRegisterState = Type.Object({
  open: Type.Boolean(),
  cashRegister: Nullable(CashRegisterSchema),
  summary: Nullable(CashRegisterSummary),
  feed: Type.Array(CashMovement),
  pendingAppointments: Type.Array(PendingAppointmentSummary),
  pendingSales: Type.Array(PendingSaleSummary),
  expenses: Type.Array(CashExpenseSchema),
});

export const CashRegisterStateResponse = DataResponse(CashRegisterState);

export const DateParam = Type.Object({
  date: Type.String({ pattern: '^\\d{4}-\\d{2}-\\d{2}$' }),
});

// YYYY-MM-DD in the client's local timezone — always sent by the front, never computed by the server.
export const LocalDate = Type.String({ pattern: '^\\d{4}-\\d{2}-\\d{2}$' });

export const OpenCashRegisterBody = Type.Object({
  date: Type.Optional(LocalDate),
  openingBalance: Type.Union([Type.Number({ minimum: 0 }), Type.String()]),
  openingNotes: Type.Optional(Nullable(Type.String())),
});

export const CloseCashRegisterBody = Type.Object({
  date: Type.Optional(LocalDate),
  closingBalance: Type.Union([Type.Number({ minimum: 0 }), Type.String()]),
  closingNotes: Type.Optional(Nullable(Type.String())),
});

export const TodayQuery = Type.Object({
  date: Type.Optional(LocalDate),
});

export const HistoryQuery = Type.Object({
  month: Type.Optional(Type.String({ pattern: '^\\d{4}-\\d{2}$' })),
});

export const HistoryDay = Type.Object({
  date: Type.String(),
  closed: Type.Boolean(),
  totalGeneral: Money,
  pendingAppointments: Type.Integer(),
});

export const HistoryResponse = DataResponse(Type.Array(HistoryDay));

export const RecordExpenseBody = Type.Object({
  type: ExpenseType,
  amount: Type.Union([Type.Number({ exclusiveMinimum: 0 }), Type.String()]),
  description: Type.String({ minLength: 3 }),
});

export const ExpenseResponse = DataResponse(CashExpenseSchema);
export const ExpenseListResponse = DataResponse(Type.Array(CashExpenseSchema));

export const ExpenseDateQuery = Type.Object({
  date: LocalDate,
});

export const ExpenseIdParam = Type.Object({
  id: Type.String({ format: 'uuid' }),
});
