import * as nodeCrypto from 'node:crypto';
import type { FastifyBaseLogger } from 'fastify';
import type { Static } from '@sinclair/typebox';
import { invalidateUserActiveCache } from '../../lib/auth.js';
import { AppError, Errors } from '../../lib/errors.js';
import { sendInviteEmail } from '../../lib/email.js';
import { revokeAllForUser } from '../../lib/token-store.js';
import type { Tenant, User } from '../../db/global/schema.js';
import { findUserByEmail } from '../auth/repository.js';
import { hashResetToken, isPendingInvite } from '../auth/service.js';
import * as repo from './repository.js';
import type { InviteUserBody, UpdateUserBody } from './schema.js';

const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

// Etiquetas de cara al usuario (el email y la UI); los valores en DB son inglés.
const ROLE_LABELS: Record<string, string> = {
  owner: 'Dueño',
  admin: 'Administrador',
  staff: 'Administrativo',
};

interface PublicUser {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  role: string;
  status: 'pending' | 'active' | 'disabled';
  createdAt: string;
}

function toPublic(user: User): PublicUser {
  return {
    id: user.id,
    email: user.email,
    firstName: user.firstName,
    lastName: user.lastName,
    role: user.role,
    status: isPendingInvite(user) ? 'pending' : user.active ? 'active' : 'disabled',
    createdAt: user.createdAt.toISOString(),
  };
}

export async function list(tenantId: string): Promise<PublicUser[]> {
  const rows = await repo.listByTenant(tenantId);
  return rows.map(toPublic);
}

// En la DB solo queda el sha256 del token; el plano viaja únicamente en el mail.
function newInviteToken() {
  const token = nodeCrypto.randomUUID();
  return {
    token,
    passwordResetToken: hashResetToken(token),
    passwordResetExpiresAt: new Date(Date.now() + INVITE_TTL_MS),
  };
}

// El email es best-effort: si Resend falla, el usuario queda pendiente y la
// invitación se puede reenviar desde la UI.
async function sendInvite(
  user: User,
  token: string,
  clinicName: string,
  log: FastifyBaseLogger,
): Promise<void> {
  await sendInviteEmail(user.email, {
    token,
    firstName: user.firstName,
    clinicName,
    roleLabel: ROLE_LABELS[user.role] ?? user.role,
  }).catch((err) => {
    log.warn({ err, userId: user.id }, 'Error enviando email de invitación');
  });
}

export async function invite(
  tenant: Tenant,
  body: Static<typeof InviteUserBody>,
  log: FastifyBaseLogger,
): Promise<PublicUser> {
  const email = body.email.trim().toLowerCase();
  // El email es único a nivel global (una cuenta = un consultorio), así que un
  // email ya usado en OTRO consultorio también choca acá.
  if (await findUserByEmail(email)) {
    throw new AppError(409, 'EMAIL_TAKEN', 'Ese email ya tiene una cuenta');
  }

  const { token, ...invite } = newInviteToken();
  const created = await repo.insertInvited({
    tenantId: tenant.id,
    email,
    firstName: body.firstName.trim(),
    lastName: body.lastName.trim(),
    role: body.role,
    ...invite,
  });

  await sendInvite(created, token, tenant.name, log);
  log.info({ userId: created.id, tenantId: tenant.id, role: body.role }, 'Usuario invitado');
  return toPublic(created);
}

// Busca el usuario dentro del tenant y valida que se lo pueda modificar.
async function findEditable(id: string, tenantId: string, actorId: string): Promise<User> {
  const target = await repo.findInTenant(id, tenantId);
  if (!target) throw Errors.notFound('Usuario no encontrado', 'USER_NOT_FOUND');
  if (target.id === actorId) {
    throw Errors.forbidden('No podés modificar tu propia cuenta', 'CANNOT_EDIT_SELF');
  }
  // El owner es el contacto de facturación del consultorio: si se lo pudiera
  // degradar o dar de baja, la cuenta quedaría sin destinatario para los avisos
  // de cobro y sin nadie que pueda cancelar la suscripción.
  if (target.role === 'owner') {
    throw Errors.forbidden('No se puede modificar al dueño del consultorio', 'CANNOT_EDIT_OWNER');
  }
  return target;
}

export async function update(
  tenantId: string,
  id: string,
  actorId: string,
  body: Static<typeof UpdateUserBody>,
  log: FastifyBaseLogger,
): Promise<PublicUser> {
  const target = await findEditable(id, tenantId, actorId);
  if (body.active === true && isPendingInvite(target)) {
    throw Errors.conflict('La invitación todavía no fue aceptada', 'INVITE_PENDING');
  }

  const updated = await repo.updateInTenant(id, tenantId, {
    ...(body.role ? { role: body.role } : {}),
    ...(body.active === undefined ? {} : { active: body.active }),
  });

  invalidateUserActiveCache(id);
  if (body.active === false) {
    // Sin esto la sesión abierta sobrevive hasta que expire su refresh token.
    await revokeAllForUser(id);
  }
  log.info({ userId: id, tenantId, patch: body }, 'Usuario actualizado');
  return toPublic(updated!);
}

// Baja lógica: nunca se borra la fila porque el usuario quedó referenciado en
// cajas cerradas y auditorías.
export async function deactivate(
  tenantId: string,
  id: string,
  actorId: string,
  log: FastifyBaseLogger,
): Promise<PublicUser> {
  return update(tenantId, id, actorId, { active: false }, log);
}

export async function resendInvite(
  tenant: Tenant,
  id: string,
  actorId: string,
  log: FastifyBaseLogger,
): Promise<PublicUser> {
  const target = await findEditable(id, tenant.id, actorId);
  if (!isPendingInvite(target)) {
    throw Errors.conflict('Ese usuario ya aceptó la invitación', 'INVITE_ALREADY_ACCEPTED');
  }
  const { token, ...invite } = newInviteToken();
  const updated = await repo.updateInTenant(id, tenant.id, invite);
  await sendInvite(target, token, tenant.name, log);
  return toPublic(updated!);
}
