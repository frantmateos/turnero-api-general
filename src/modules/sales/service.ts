import type { FastifyBaseLogger } from 'fastify';
import type { Static } from '@sinclair/typebox';
import { Errors } from '../../lib/errors.js';
import { toMoney } from '../../lib/money.js';
import { resolveRange } from '../../lib/date-range.js';
import type { TenantDb } from '../../db/index.js';
import { ensureCashRegisterOpenToday } from '../cash-register/service.js';
import * as repo from './repository.js';
import type { CreateSaleBody, ListSalesQuery, RecordSalePaymentBody } from './schema.js';

export function list(db: TenantDb, query: Static<typeof ListSalesQuery>) {
  // Sin filtros el listado devolvería toda la historia de ventas: default
  // últimos 30 días. `date` puntual se respeta tal cual.
  if (query.date) return repo.list(db, { date: query.date });
  const range = resolveRange(query, { defaultDays: 30, maxDays: 366 });
  return repo.list(db, range);
}

export async function create(
  db: TenantDb,
  body: Static<typeof CreateSaleBody>,
  log: FastifyBaseLogger,
) {
  const [, product] = await Promise.all([
    ensureCashRegisterOpenToday(db, body.localDate!),
    repo.findActiveProduct(db, body.productId),
  ]);
  if (!product || !product.active) {
    throw Errors.notFound('Producto no encontrado', 'PRODUCT_NOT_FOUND');
  }

  const quantity = body.quantity ?? 1;
  const unitPriceNum = Number(body.unitPrice ?? product.price);
  const total = unitPriceNum * quantity;

  let amountPaid = 0;
  let paymentMethod: string | null = null;

  if (body.paymentStatus === 'paid') {
    if (!body.paymentMethod) {
      throw Errors.badRequest('El método de pago es requerido', 'PAYMENT_METHOD_REQUIRED');
    }
    amountPaid = total;
    paymentMethod = body.paymentMethod;
  } else if (body.paymentStatus === 'partial') {
    if (!body.paymentMethod) {
      throw Errors.badRequest('El método de pago es requerido', 'PAYMENT_METHOD_REQUIRED');
    }
    const amount = Number(body.amountPaid ?? 0);
    if (!Number.isFinite(amount) || amount <= 0) {
      throw Errors.badRequest('El monto abonado debe ser mayor a 0', 'INVALID_AMOUNT');
    }
    if (amount >= total) {
      throw Errors.badRequest('El monto parcial debe ser menor al total', 'INVALID_AMOUNT');
    }
    amountPaid = amount;
    paymentMethod = body.paymentMethod;
  } else {
    amountPaid = 0;
    paymentMethod = null;
  }

  const saleId = await repo.createWithStock(db, {
    productId: body.productId,
    clientId: body.clientId ?? null,
    quantity,
    unitPrice: toMoney(unitPriceNum),
    paymentStatus: body.paymentStatus,
    amountPaid: toMoney(amountPaid),
    paymentMethod,
    trackStock: product.trackStock,
  });

  if (!saleId) {
    throw Errors.conflict('Stock insuficiente para la venta', 'INSUFFICIENT_STOCK');
  }

  log.info(
    { saleId, productId: body.productId, quantity, total, paymentStatus: body.paymentStatus },
    'Venta creada',
  );

  const sale = await repo.findById(db, saleId);
  return sale!;
}

export async function recordPayment(
  db: TenantDb,
  id: string,
  body: Static<typeof RecordSalePaymentBody>,
  log: FastifyBaseLogger,
) {
  const [, sale] = await Promise.all([ensureCashRegisterOpenToday(db, body.localDate!), repo.findById(db, id)]);
  if (!sale) throw Errors.notFound('Venta no encontrada', 'SALE_NOT_FOUND');
  if (sale.paymentStatus === 'paid') {
    throw Errors.conflict('La venta ya está pagada', 'SALE_ALREADY_PAID');
  }

  const amount = Number(body.amount);
  if (!Number.isFinite(amount) || amount <= 0) {
    throw Errors.badRequest('El monto debe ser mayor a 0', 'INVALID_AMOUNT');
  }
  const balance = Number(sale.pendingBalance);
  if (amount > balance + 0.001) {
    throw Errors.conflict('El monto excede el saldo pendiente', 'AMOUNT_EXCEEDS_BALANCE');
  }

  await repo.addPaymentAtomic(db, {
    saleId: id,
    amount: toMoney(amount),
    method: body.method,
    notes: body.notes ?? null,
  });
  log.info({ saleId: id, amount, method: body.method }, 'Pago de venta registrado');

  const updated = await repo.findById(db, id);
  return updated!;
}

export async function deleteSale(
  db: TenantDb,
  saleId: string,
  role: string,
  localDate: string,
  log: FastifyBaseLogger,
): Promise<void> {
  if (role !== 'owner' && role !== 'admin') {
    throw Errors.forbidden('Solo owner o admin pueden anular ventas', 'INSUFFICIENT_ROLE');
  }

  const [, sale] = await Promise.all([
    ensureCashRegisterOpenToday(db, localDate),
    repo.findSaleForDelete(db, saleId),
  ]);
  if (!sale) throw Errors.notFound('Venta no encontrada', 'SALE_NOT_FOUND');

  const deleted = await repo.deleteSaleAtomic(db, { saleId, localDate });
  if (!deleted) {
    throw Errors.conflict('La venta no pertenece a la caja de hoy', 'CASH_REGISTER_NOT_OPEN');
  }
  log.info({ saleId, productId: sale.productId, quantity: sale.quantity }, 'Venta anulada');
}

export function pendingSales(db: TenantDb, opts?: { clientId?: string }) {
  return repo.pendingSales(db, opts);
}
