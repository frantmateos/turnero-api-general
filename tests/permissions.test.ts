import type { FastifyReply, FastifyRequest } from 'fastify';
import { describe, expect, it } from 'vitest';
import { AppError } from '../src/lib/errors.js';
import { requirePermission } from '../src/lib/permissions.js';

// Arma un request mínimo: requirePermission solo mira el rol, el método y la
// URL del route (la del patrón, con :params, no la URL real).
function req(role: string, method: string, path: string): FastifyRequest {
  return {
    user: { role },
    method,
    routeOptions: { url: `/api/v1/:tenantId${path}` },
  } as unknown as FastifyRequest;
}

const reply = {} as FastifyReply;

async function allowed(role: string, method: string, path: string): Promise<boolean> {
  try {
    await requirePermission(req(role, method, path), reply);
    return true;
  } catch (err) {
    expect(err).toBeInstanceOf(AppError);
    expect((err as AppError).status).toBe(403);
    return false;
  }
}

describe('requirePermission', () => {
  it('deja pasar todo a owner y admin', async () => {
    for (const role of ['owner', 'admin']) {
      expect(await allowed(role, 'GET', '/reports/summary')).toBe(true);
      expect(await allowed(role, 'PATCH', '/settings')).toBe(true);
      expect(await allowed(role, 'POST', '/users')).toBe(true);
    }
  });

  it('staff opera agenda, clientes, ventas y caja', async () => {
    expect(await allowed('staff', 'GET', '/appointments')).toBe(true);
    expect(await allowed('staff', 'DELETE', '/appointments/:id/payments/:paymentId')).toBe(true);
    expect(await allowed('staff', 'PUT', '/clients/:id/record')).toBe(true);
    expect(await allowed('staff', 'DELETE', '/sales/:id')).toBe(true);
    expect(await allowed('staff', 'POST', '/cash-register/reopen')).toBe(true);
    expect(await allowed('staff', 'DELETE', '/cash-register/expenses/:id')).toBe(true);
    expect(await allowed('staff', 'DELETE', '/packages/:id/payments/:paymentId')).toBe(true);
  });

  it('staff lee los catálogos que necesita la agenda pero no los edita', async () => {
    expect(await allowed('staff', 'GET', '/treatments')).toBe(true);
    expect(await allowed('staff', 'GET', '/employees/:id/schedule')).toBe(true);
    expect(await allowed('staff', 'GET', '/settings')).toBe(true);
    expect(await allowed('staff', 'POST', '/treatments')).toBe(false);
    expect(await allowed('staff', 'PATCH', '/settings')).toBe(false);
    expect(await allowed('staff', 'DELETE', '/employees/:id')).toBe(false);
  });

  it('staff no accede a reportes, configuración del sitio, facturación ni usuarios', async () => {
    expect(await allowed('staff', 'GET', '/reports/summary')).toBe(false);
    expect(await allowed('staff', 'GET', '/reports/pending-counts')).toBe(true); // badge del sidebar
    expect(await allowed('staff', 'GET', '/team-members')).toBe(false);
    expect(await allowed('staff', 'POST', '/billing/cancel')).toBe(false);
    expect(await allowed('staff', 'GET', '/billing/status')).toBe(true);
    expect(await allowed('staff', 'GET', '/users')).toBe(false);
    expect(await allowed('staff', 'POST', '/mp-connect/start')).toBe(false);
  });

  it('un rol desconocido no escala privilegios (se trata como staff)', async () => {
    expect(await allowed('receptionist', 'GET', '/appointments')).toBe(true);
    expect(await allowed('receptionist', 'GET', '/reports/summary')).toBe(false);
    expect(await allowed('superadmin', 'POST', '/users')).toBe(false);
  });

  it('el prefijo matchea por segmento completo, no por substring', async () => {
    expect(await allowed('staff', 'GET', '/client-records/template')).toBe(false);
    expect(await allowed('staff', 'PUT', '/client-records/template')).toBe(false);
  });
});
