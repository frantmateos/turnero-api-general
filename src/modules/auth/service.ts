import crypto from 'crypto';
import type { Static } from '@sinclair/typebox';
import { hashPassword, verifyPassword } from '../../lib/auth.js';
import { AppError, Errors } from '../../lib/errors.js';
import { sendVerificationEmail, sendPasswordResetEmail } from '../../lib/email.js';
import {
  generateUniqueSlug,
  schemaNameFor,
  applyTenantSchemaDdl,
} from '../../lib/tenant-provisioning.js';
import { revokeRefresh, rotateRefresh, revokeAllForUser } from '../../lib/token-store.js';
import { lookupTenantById } from '../../lib/tenant.js';
import { eq } from 'drizzle-orm';
import { db, sql } from '../../db/index.js';
import { tenants, users, type User } from '../../db/global/schema.js';
import {
  findUserByEmail,
  findUserById,
  findUserByEmailVerificationToken,
  findUserByPasswordResetToken,
  updateUser,
} from './repository.js';
import type { RegisterTenantBody } from './schema.js';

const resendCooldown = new Map<string, number>();
const RESEND_COOLDOWN_MS = 60_000;

export async function login(email: string, password: string): Promise<User> {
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
  return user;
}

export async function registerTenant(
  data: Static<typeof RegisterTenantBody>,
): Promise<{ message: string }> {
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

  const emailVerificationToken = crypto.randomUUID();
  const emailVerificationExpiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);

  try {
    const passwordHash = await hashPassword(password);

    await db.transaction(async (tx) => {
      await tx
        .insert(tenants)
        .values({
          name: businessName,
          schemaName,
          slug,
          plan: 'trial',
          trialEndsAt: new Date(Date.now() + 14 * 24 * 60 * 60 * 1000),
          active: true,
        });

      const [tenant] = await tx
        .select()
        .from(tenants)
        .where(eq(tenants.slug, slug))
        .limit(1);

      await tx.insert(users).values({
        tenantId: tenant!.id,
        email,
        passwordHash,
        role: 'owner',
        firstName,
        lastName,
        active: true,
        emailVerified: false,
        emailVerificationToken,
        emailVerificationExpiresAt,
      });
    });

    await applyTenantSchemaDdl(schemaName);
  } catch (err) {
    await sql.unsafe(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`).catch(() => undefined);
    throw err;
  }

  await sendVerificationEmail(email, emailVerificationToken, businessName).catch((emailErr) => {
    console.error('[auth] Error enviando email de verificación:', emailErr);
  });

  return { message: 'Cuenta creada. Revisá tu email para verificarla.' };
}

export async function verifyEmail(token: string): Promise<{ user: User; tenantId: string }> {
  const user = await findUserByEmailVerificationToken(token);
  if (!user) {
    throw new AppError(404, 'TOKEN_NOT_FOUND', 'Link de verificación inválido');
  }
  if (!user.emailVerificationExpiresAt || user.emailVerificationExpiresAt < new Date()) {
    throw new AppError(410, 'TOKEN_EXPIRED', 'El link de verificación expiró. Pedí uno nuevo.');
  }
  const updated = await updateUser(user.id, {
    emailVerified: true,
    emailVerificationToken: null,
    emailVerificationExpiresAt: null,
  });
  if (!updated.tenantId) {
    throw new AppError(500, 'USER_WITHOUT_TENANT', 'El usuario no tiene consultorio asociado');
  }
  return { user: updated, tenantId: updated.tenantId };
}

export async function forgotPassword(email: string): Promise<void> {
  const user = await findUserByEmail(email);
  if (!user || !user.active) return;

  const resetToken = crypto.randomUUID();
  const resetExpiresAt = new Date(Date.now() + 15 * 60 * 1000); // 15 minutes

  await updateUser(user.id, {
    passwordResetToken: resetToken,
    passwordResetExpiresAt: resetExpiresAt,
  });

  await sendPasswordResetEmail(email, resetToken).catch((err) => {
    console.error('[auth] Error enviando email de reset:', err);
  });
}

export async function resetPassword(token: string, newPassword: string): Promise<void> {
  const user = await findUserByPasswordResetToken(token);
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
  revokeAllForUser(user.id);
}

export async function resendVerification(email: string): Promise<void> {
  const lastSent = resendCooldown.get(email);
  if (lastSent && Date.now() - lastSent < RESEND_COOLDOWN_MS) {
    throw new AppError(429, 'RESEND_COOLDOWN', 'Esperá un minuto antes de reenviar el email');
  }

  const user = await findUserByEmail(email);
  if (!user || user.emailVerified) return;

  const emailVerificationToken = crypto.randomUUID();
  const emailVerificationExpiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
  await updateUser(user.id, { emailVerificationToken, emailVerificationExpiresAt });

  const tenant = user.tenantId ? await lookupTenantById(user.tenantId) : null;
  const businessName = tenant?.name ?? email;

  resendCooldown.set(email, Date.now());
  await sendVerificationEmail(email, emailVerificationToken, businessName).catch((err) => {
    console.error('[auth] Error reenviando email de verificación:', err);
  });
}

export async function getMe(userId: string): Promise<User> {
  const user = await findUserById(userId);
  if (!user) throw Errors.notFound('Usuario no encontrado', 'USER_NOT_FOUND');
  return user;
}

export async function refreshSession(
  refreshToken: string,
): Promise<{ user: User; refreshToken: string }> {
  const rotated = rotateRefresh(refreshToken);
  if (!rotated) {
    throw new AppError(401, 'INVALID_REFRESH', 'Refresh token inválido o expirado');
  }
  const user = await findUserById(rotated.userId);
  if (!user || !user.active) {
    revokeRefresh(rotated.token);
    throw new AppError(401, 'INVALID_REFRESH', 'Refresh token inválido o expirado');
  }
  return { user, refreshToken: rotated.token };
}

export function logout(refreshToken: string): void {
  revokeRefresh(refreshToken);
}
