import type { FastifyInstance } from 'fastify';
import { Type } from '@sinclair/typebox';
import { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { requireTenantDb, resolveLocalDate } from '../../lib/auth.js';
import { sensitiveGuard, tenantGuard } from '../../lib/guards.js';
import { isUnlocked } from '../../lib/section-lock.js';
import { ErrorResponse } from '../../lib/schemas.js';
import {
  CashRegisterStateResponse,
  CloseCashRegisterBody,
  DateParam,
  ExpenseDateQuery,
  ExpenseIdParam,
  ExpenseListResponse,
  ExpenseResponse,
  HistoryQuery,
  HistoryResponse,
  OpenCashRegisterBody,
  RecordExpenseBody,
  TodayQuery,
} from './schema.js';
import * as service from './service.js';

export async function cashRegisterRoutes(app: FastifyInstance): Promise<void> {
  const r = app.withTypeProvider<TypeBoxTypeProvider>();

  r.get(
    '/cash-register/today',
    { preHandler: tenantGuard, schema: { querystring: TodayQuery, response: { 200: CashRegisterStateResponse } } },
    async (req) => ({
      data: await service.todayStatus(
        requireTenantDb(req),
        await resolveLocalDate(req, req.query.date),
        isUnlocked(req),
      ),
    }),
  );

  // El historial es todo totales por día: se bloquea entero.
  r.get(
    '/cash-register/history',
    {
      preHandler: sensitiveGuard,
      schema: { querystring: HistoryQuery, response: { 200: HistoryResponse } },
    },
    async (req) => ({ data: await service.history(requireTenantDb(req), req.query.month) }),
  );

  r.get(
    '/cash-register/:date',
    {
      preHandler: tenantGuard,
      schema: {
        params: DateParam,
        querystring: TodayQuery,
        response: { 200: CashRegisterStateResponse, 400: ErrorResponse },
      },
    },
    async (req) => ({
      data: await service.statusByDate(
        requireTenantDb(req),
        req.params.date,
        await resolveLocalDate(req, req.query.date),
        isUnlocked(req),
      ),
    }),
  );

  r.post(
    '/cash-register/open',
    {
      preHandler: tenantGuard,
      schema: {
        body: OpenCashRegisterBody,
        response: { 200: CashRegisterStateResponse, 409: ErrorResponse },
      },
    },
    async (req) => ({
      data: await service.open(requireTenantDb(req), { ...req.body, date: await resolveLocalDate(req, req.body.date) }, req.user.userId, req.log, isUnlocked(req)),
    }),
  );

  r.post(
    '/cash-register/close',
    {
      preHandler: tenantGuard,
      schema: {
        body: CloseCashRegisterBody,
        response: { 200: CashRegisterStateResponse, 409: ErrorResponse },
      },
    },
    async (req) => ({
      data: await service.close(requireTenantDb(req), { ...req.body, date: await resolveLocalDate(req, req.body.date) }, req.user.userId, req.log, isUnlocked(req)),
    }),
  );

  r.post(
    '/cash-register/reopen',
    {
      preHandler: tenantGuard,
      schema: {
        querystring: TodayQuery,
        response: { 200: CashRegisterStateResponse, 403: ErrorResponse, 409: ErrorResponse },
      },
    },
    async (req) => ({
      data: await service.reopenToday(requireTenantDb(req), await resolveLocalDate(req, req.query.date), req.user.userId, req.user.role, req.log, isUnlocked(req)),
    }),
  );

  r.get(
    '/cash-register/expenses',
    {
      preHandler: tenantGuard,
      schema: { querystring: ExpenseDateQuery, response: { 200: ExpenseListResponse } },
    },
    async (req) => ({
      data: await service.listExpenses(requireTenantDb(req), req.query.date),
    }),
  );

  r.post(
    '/cash-register/expenses',
    {
      preHandler: tenantGuard,
      schema: {
        body: RecordExpenseBody,
        response: {
          200: ExpenseResponse,
          400: ErrorResponse,
          404: ErrorResponse,
          409: ErrorResponse,
        },
      },
    },
    async (req) => ({
      data: await service.recordExpense(requireTenantDb(req), req.body, req.user.userId, req.log),
    }),
  );

  r.delete(
    '/cash-register/expenses/:id',
    {
      preHandler: tenantGuard,
      schema: {
        params: ExpenseIdParam,
        response: {
          204: Type.Null(),
          403: ErrorResponse,
          404: ErrorResponse,
          409: ErrorResponse,
        },
      },
    },
    async (req, reply) => {
      await service.deleteExpense(requireTenantDb(req), req.params.id, req.user.role);
      return reply.status(204).send(null);
    },
  );
}
