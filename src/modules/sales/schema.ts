import { Type } from '@sinclair/typebox';
import { DataResponse, IsoDateTime, Money, Nullable } from '../../lib/schemas.js';

const PaymentMethod = Type.Union([
  Type.Literal('cash'),
  Type.Literal('transfer'),
  Type.Literal('debit'),
  Type.Literal('credit'),
  Type.Literal('mercadopago'),
]);

const SalePaymentStatus = Type.Union([
  Type.Literal('paid'),
  Type.Literal('partial'),
  Type.Literal('pending'),
]);

export const Sale = Type.Object({
  id: Type.String({ format: 'uuid' }),
  date: IsoDateTime,
  clientId: Nullable(Type.String({ format: 'uuid' })),
  clientFirstName: Nullable(Type.String()),
  clientLastName: Nullable(Type.String()),
  productId: Type.String({ format: 'uuid' }),
  productName: Nullable(Type.String()),
  quantity: Type.Integer(),
  unitPrice: Money,
  total: Money,
  paymentMethod: Nullable(Type.String()),
  paymentStatus: Type.String(),
  amountPaid: Money,
  pendingBalance: Money,
});

export const SaleListResponse = DataResponse(Type.Array(Sale));
export const SaleResponse = DataResponse(Sale);

export const ListSalesQuery = Type.Object({
  date: Type.Optional(Type.String({ pattern: '^\\d{4}-\\d{2}-\\d{2}$' })),
  from: Type.Optional(Type.String({ pattern: '^\\d{4}-\\d{2}-\\d{2}$' })),
  to: Type.Optional(Type.String({ pattern: '^\\d{4}-\\d{2}-\\d{2}$' })),
});

export const CreateSaleBody = Type.Object({
  localDate: Type.Optional(Type.String({ pattern: '^\\d{4}-\\d{2}-\\d{2}$' })),
  productId: Type.String({ format: 'uuid' }),
  clientId: Type.Optional(Nullable(Type.String({ format: 'uuid' }))),
  quantity: Type.Optional(Type.Integer({ minimum: 1 })),
  unitPrice: Type.Optional(Type.Union([Type.Number({ minimum: 0 }), Type.String()])),
  paymentStatus: SalePaymentStatus,
  amountPaid: Type.Optional(Type.Union([Type.Number({ minimum: 0 }), Type.String()])),
  paymentMethod: Type.Optional(PaymentMethod),
  notes: Type.Optional(Type.String()),
});

export const RecordSalePaymentBody = Type.Object({
  localDate: Type.Optional(Type.String({ pattern: '^\\d{4}-\\d{2}-\\d{2}$' })),
  amount: Type.Union([Type.Number({ exclusiveMinimum: 0 }), Type.String()]),
  method: PaymentMethod,
  notes: Type.Optional(Type.String()),
});

export const SaleIdParam = Type.Object({
  id: Type.String({ format: 'uuid' }),
});

export const PendingSale = Type.Object({
  id: Type.String({ format: 'uuid' }),
  date: IsoDateTime,
  quantity: Type.Integer(),
  unitPrice: Money,
  total: Money,
  amountPaid: Money,
  pendingBalance: Money,
  paymentStatus: Type.String(),
  productName: Nullable(Type.String()),
  productBrand: Nullable(Type.String()),
  clientId: Nullable(Type.String({ format: 'uuid' })),
  clientFirstName: Nullable(Type.String()),
  clientLastName: Nullable(Type.String()),
  clientPhone: Nullable(Type.String()),
});

export const PendingSalesResponse = DataResponse(Type.Array(PendingSale));
