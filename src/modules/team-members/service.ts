import type { Static } from '@sinclair/typebox';
import { Errors } from '../../lib/errors.js';
import { uploadImage } from '../../lib/storage.js';
import type { TenantDb } from '../../db/index.js';
import type { TeamMember } from '../../db/tenant/schema.js';
import * as repo from './repository.js';
import type { CreateTeamMemberBody, UpdateTeamMemberBody } from './schema.js';

const NOT_FOUND = () => Errors.notFound('Miembro no encontrado', 'TEAM_MEMBER_NOT_FOUND');

export function list(db: TenantDb): Promise<TeamMember[]> {
  return repo.listAll(db);
}

export function listPublic(db: TenantDb): Promise<TeamMember[]> {
  return repo.listActive(db);
}

export function create(
  db: TenantDb,
  data: Static<typeof CreateTeamMemberBody>,
): Promise<TeamMember> {
  return repo.create(db, data);
}

export async function update(
  db: TenantDb,
  id: string,
  data: Static<typeof UpdateTeamMemberBody>,
): Promise<TeamMember> {
  const row = await repo.update(db, id, data);
  if (!row) throw NOT_FOUND();
  return row;
}

export async function remove(db: TenantDb, id: string): Promise<TeamMember> {
  const row = await repo.softDelete(db, id);
  if (!row) throw NOT_FOUND();
  return row;
}

export function reorder(db: TenantDb, ids: string[]): Promise<void> {
  return repo.reorder(db, ids);
}

export async function uploadPhoto(
  db: TenantDb,
  tenantId: string,
  id: string,
  buffer: Buffer,
  contentType: string,
): Promise<{ url: string }> {
  const existing = await repo.findById(db, id);
  if (!existing) throw NOT_FOUND();
  const url = await uploadImage(buffer, contentType, `team/${tenantId}`);
  await repo.update(db, id, { photoUrl: url });
  return { url };
}
