import type { FastifyInstance } from 'fastify';
import { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { requireTenant } from '../../lib/auth.js';
import { tenantGuard } from '../../lib/guards.js';
import {
  BillingStatusResponse,
  CancelResponse,
  SubscribeBody,
  SubscribeResponse,
} from './schema.js';
import * as service from './service.js';

export async function billingRoutes(app: FastifyInstance): Promise<void> {
  const r = app.withTypeProvider<TypeBoxTypeProvider>();

  r.get(
    '/billing/status',
    { preHandler: tenantGuard, schema: { response: { 200: BillingStatusResponse } } },
    async (req) => ({ data: await service.getStatus(requireTenant(req).id) }),
  );

  r.post(
    '/billing/subscribe',
    {
      preHandler: tenantGuard,
      schema: { body: SubscribeBody, response: { 200: SubscribeResponse } },
    },
    async (req) => ({ data: await service.subscribe(requireTenant(req).id, req.body.payerEmail) }),
  );

  r.post(
    '/billing/cancel',
    { preHandler: tenantGuard, schema: { response: { 200: CancelResponse } } },
    async (req) => {
      await service.cancel(requireTenant(req).id);
      return { data: { ok: true } };
    },
  );
}
