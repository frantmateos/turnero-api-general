import type { Static } from '@sinclair/typebox';
import { Errors } from '../../lib/errors.js';
import type { TenantDb } from '../../db/index.js';
import type { Client } from '../../db/tenant/schema.js';
import * as repo from './repository.js';
import * as packagesService from '../packages/service.js';
import type { CreateClientBody, UpdateClientBody } from './schema.js';

export function list(
  db: TenantDb,
  query: { q?: string; limit?: number; offset?: number },
): Promise<repo.ClientPage> {
  return repo.search(db, query.q, query.limit ?? 50, query.offset ?? 0);
}

export function inactiveStats(db: TenantDb, inactiveSince: string) {
  return repo.inactiveStats(db, inactiveSince);
}

export function create(db: TenantDb, data: Static<typeof CreateClientBody>): Promise<Client> {
  return repo.create(db, data);
}

export async function update(
  db: TenantDb,
  id: string,
  data: Static<typeof UpdateClientBody>,
): Promise<Client> {
  const row = await repo.update(db, id, data);
  if (!row) throw Errors.notFound('Cliente no encontrado', 'CLIENT_NOT_FOUND');
  return row;
}

export async function remove(db: TenantDb, id: string): Promise<void> {
  const row = await repo.softDelete(db, id);
  if (!row) throw Errors.notFound('Cliente no encontrado', 'CLIENT_NOT_FOUND');
}

export async function profile(db: TenantDb, id: string) {
  const client = await repo.findById(db, id);
  if (!client || client.deletedAt) {
    throw Errors.notFound('Cliente no encontrado', 'CLIENT_NOT_FOUND');
  }

  const [pkgs, appointments, sales, pendingBalance] = await Promise.all([
    packagesService.listByClient(db, id),
    repo.recentAppointments(db, id, 20),
    repo.recentSales(db, id, 10),
    repo.pendingBalance(db, id),
  ]);

  return {
    client,
    activePackages: pkgs.filter((p) => p.active),
    historicPackages: pkgs.filter((p) => !p.active),
    recentAppointments: appointments,
    recentSales: sales,
    pendingBalance,
  };
}
