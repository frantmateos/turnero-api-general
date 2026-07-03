import * as nodeCrypto from 'node:crypto';
import type { FastifyBaseLogger } from 'fastify';
import type { Static } from '@sinclair/typebox';
import { hashPassword, verifyPassword } from '../../lib/auth.js';
import { AppError, Errors } from '../../lib/errors.js';
import { sendPasswordResetEmail } from '../../lib/email.js';
import {
  generateUniqueSlug,
  schemaNameFor,
  applyTenantSchemaDdl,
} from '../../lib/tenant-provisioning.js';
import { revokeRefresh, rotateRefresh, revokeAllForUser } from '../../lib/token-store.js';
import { db, sql } from '../../db/index.js';
import { tenants, users, type User } from '../../db/global/schema.js';
import {
  findUserByEmail,
  findUserById,
  findUserByPasswordResetToken,
  updateUser,
} from './repository.js';
import type { RegisterTenantBody } from './schema.js';

// El token de reset se guarda hasheado: si la DB se filtra (backup, dump de
// logs, SQLi en otro lado), un token pendiente no permite tomar la cuenta.
// El token plano solo viaja en el email.
function hashResetToken(token: string): string {
  return nodeCrypto.createHash('sha256').update(token).digest('hex');
}

export async function login(
  email: string,
  password: string,
  log: FastifyBaseLogger,
): Promise<User> {
  const user = await findUserByEmail(email);
  if (!user || !user.active) {
    throw new AppError(401, 'INVALID_CREDENTIALS', 'Email o contraseña incorrectos');
  }
  if (!user.passwordHash) {
    throw new AppError(401, 'INVALID_CREDENTIALS', 'Esta cuenta usa Google para ingresar');
  }
  const ok = await verifyPassword(password, user.passwordHash);
  if (!ok) {
    throw new AppError(401, 'INVALID_CREDENTIALS', 'Email o contraseña incorrectos');
  }
  log.info({ userId: user.id, tenantId: user.tenantId }, 'Login exitoso');
  return user;
}

export async function registerTenant(
  data: Static<typeof RegisterTenantBody>,
  log: FastifyBaseLogger,
): Promise<{ user: User; tenantId: string }> {
  const { businessName, email, password, firstName, lastName } = data;

  const existingUser = await findUserByEmail(email);
  if (existingUser) throw new AppError(409, 'EMAIL_TAKEN', 'Este email ya tiene una cuenta');

  const slug = await generateUniqueSlug(businessName);
  const schemaName = schemaNameFor(slug);

  const schemaExists = await sql`
    SELECT schema_name FROM information_schema.schemata WHERE schema_name = ${schemaName}
  `;
  if (schemaExists.length > 0) {
    throw new AppError(409, 'SCHEMA_EXISTS', 'Error de provisión interno. Contactá soporte.');
  }
  await sql.unsafe(`CREATE SCHEMA "${schemaName}"`);

  let createdUser: User;
  let tenantId: string;

  try {
    const passwordHash = await hashPassword(password);

    await db.transaction(async (tx) => {
      const [tenant] = await tx
        .insert(tenants)
        .values({
          name: businessName,
          schemaName,
          slug,
          plan: 'trial',
          trialEndsAt: new Date(Date.now() + 14 * 24 * 60 * 60 * 1000),
          active: true,
        })
        .returning();

      const [user] = await tx
        .insert(users)
        .values({
          tenantId: tenant!.id,
          email,
          passwordHash,
          role: 'owner',
          firstName,
          lastName,
          active: true,
          emailVerified: true,
        })
        .returning();

      createdUser = user!;
      tenantId = tenant!.id;
    });

    await applyTenantSchemaDdl(schemaName);
  } catch (err) {
    log.error({ err, schemaName }, 'Fallo provisionando tenant: revirtiendo schema');
    await sql.unsafe(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`).catch(() => undefined);
    throw err;
  }

  log.info({ tenantId: tenantId!, userId: createdUser!.id }, 'Tenant provisionado (registro)');
  return { user: createdUser!, tenantId: tenantId! };
}

export async function forgotPassword(email: string, log: FastifyBaseLogger): Promise<void> {
  const user = await findUserByEmail(email);
  if (!user || !user.active) return;

  const resetToken = nodeCrypto.randomUUID();
  const resetExpiresAt = new Date(Date.now() + 15 * 60 * 1000); // 15 minutes

  await updateUser(user.id, {
    passwordResetToken: hashResetToken(resetToken),
    passwordResetExpiresAt: resetExpiresAt,
  });

  await sendPasswordResetEmail(email, resetToken).catch((err) => {
    log.warn({ err, userId: user.id }, 'Error enviando email de reset');
  });
}

export async function resetPassword(
  token: string,
  newPassword: string,
  log: FastifyBaseLogger,
): Promise<void> {
  const user = await findUserByPasswordResetToken(hashResetToken(token));
  if (!user) {
    throw new AppError(404, 'TOKEN_NOT_FOUND', 'Link de recuperación inválido');
  }
  if (!user.passwordResetExpiresAt || user.passwordResetExpiresAt < new Date()) {
    throw new AppError(410, 'TOKEN_EXPIRED', 'El link de recuperación expiró. Pedí uno nuevo.');
  }
  const passwordHash = await hashPassword(newPassword);
  await updateUser(user.id, {
    passwordHash,
    passwordResetToken: null,
    passwordResetExpiresAt: null,
  });
  await revokeAllForUser(user.id);
  log.info({ userId: user.id }, 'Contraseña restablecida');
}


export async function getMe(userId: string): Promise<User> {
  const user = await findUserById(userId);
  if (!user) throw Errors.notFound('Usuario no encontrado', 'USER_NOT_FOUND');
  return user;
}

export async function refreshSession(
  refreshToken: string,
): Promise<{ user: User; refreshToken: string }> {
  const rotated = await rotateRefresh(refreshToken);
  if (!rotated) {
    throw new AppError(401, 'INVALID_REFRESH', 'Refresh token inválido o expirado');
  }
  const user = await findUserById(rotated.userId);
  if (!user || !user.active) {
    await revokeRefresh(rotated.token);
    throw new AppError(401, 'INVALID_REFRESH', 'Refresh token inválido o expirado');
  }
  return { user, refreshToken: rotated.token };
}

export async function logout(refreshToken: string): Promise<void> {
  await revokeRefresh(refreshToken);
}
