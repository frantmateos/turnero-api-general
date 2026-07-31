import * as nodeCrypto from 'node:crypto';
import { eq } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import type { Static } from '@sinclair/typebox';
import { hashPassword, invalidateUserActiveCache, verifyPassword } from '../../lib/auth.js';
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
  findUserByGoogleId,
  findUserById,
  findUserByPasswordResetToken,
  updateUser,
} from './repository.js';
import type { RegisterTenantBody } from './schema.js';

// El token de reset se guarda hasheado: si la DB se filtra (backup, dump de
// logs, SQLi en otro lado), un token pendiente no permite tomar la cuenta.
// El token plano solo viaja en el email.
export function hashResetToken(token: string): string {
  return nodeCrypto.createHash('sha256').update(token).digest('hex');
}

// Un usuario invitado que todavía no aceptó: la fila ya existe (con su tenant y
// su rol) pero sin contraseña y desactivada, así que no puede loguearse. El
// token de invitación reusa las columnas de reset (mismo modelo: token hasheado
// + vencimiento), por eso no hace falta una tabla `invitations`.
export function isPendingInvite(user: User): boolean {
  return !user.active && !user.passwordHash && !!user.tenantId;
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

// Perfil normalizado que devuelve Google en el userinfo tras el OAuth flow.
// `emailVerified` es la claim `email_verified` de Google: es la única prueba de
// que Google confirmó ese email, y de ella depende poder vincular por email sin
// riesgo de secuestro de cuenta.
export interface GoogleProfile {
  sub: string;
  email: string;
  emailVerified: boolean;
  firstName: string;
  lastName: string;
}

// Provisiona un tenant nuevo para un usuario que entra por Google y no tenía
// cuenta. Réplica de `registerTenant` pero sin contraseña (la cuenta es
// solo-Google) y con `googleId` seteado. El email ya viene verificado por Google.
async function provisionGoogleTenant(
  profile: GoogleProfile,
  log: FastifyBaseLogger,
): Promise<User> {
  const slug = await generateUniqueSlug(profile.email.split('@')[0] ?? 'consultorio');
  const schemaName = schemaNameFor(slug);

  const schemaExists = await sql`
    SELECT schema_name FROM information_schema.schemata WHERE schema_name = ${schemaName}
  `;
  if (schemaExists.length > 0) {
    throw new AppError(409, 'SCHEMA_EXISTS', 'Error de provisión interno. Contactá soporte.');
  }
  await sql.unsafe(`CREATE SCHEMA "${schemaName}"`);

  let createdUser: User;
  try {
    await db.transaction(async (tx) => {
      const [tenant] = await tx
        .insert(tenants)
        .values({
          name: profile.firstName || profile.email,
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
          email: profile.email,
          googleId: profile.sub,
          role: 'owner',
          firstName: profile.firstName,
          lastName: profile.lastName,
          active: true,
          emailVerified: true,
        })
        .returning();

      createdUser = user!;
    });

    await applyTenantSchemaDdl(schemaName);
  } catch (err) {
    log.error({ err, schemaName }, 'Fallo provisionando tenant por Google: revirtiendo schema');
    await sql.unsafe(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`).catch(() => undefined);
    throw err;
  }

  log.info({ tenantId: createdUser!.tenantId, userId: createdUser!.id }, 'Tenant provisionado (Google)');
  return createdUser!;
}

// Resuelve (o crea) el usuario detrás de un login con Google.
// 1) Match por `google_id`: el OAuth flow ya probó la titularidad de esa cuenta
//    Google, así que es el camino más seguro y no depende del email.
// 2) Fallback por email: SOLO si Google marcó el email como verificado. Sin ese
//    chequeo, alguien con un email Google no verificado podría vincularse a una
//    cuenta local existente (secuestro de cuenta) — el hueco que marcó la
//    auditoría de seguridad.
// 3) Sin match: se provisiona un tenant nuevo (el email ya está verificado).
//
// Caso invitación: si el email verificado por Google coincide con una invitación
// pendiente, el alta se completa acá mismo — que Google confirme ese email es la
// misma prueba de titularidad que da el link del mail, así que el invitado puede
// entrar con Google sin pasar por el formulario de contraseña.
export async function resolveGoogleUser(
  profile: GoogleProfile,
  log: FastifyBaseLogger,
): Promise<User> {
  const byGoogleId = await findUserByGoogleId(profile.sub);
  if (byGoogleId) return ensureActive(byGoogleId);

  if (!profile.emailVerified) {
    throw new AppError(
      401,
      'GOOGLE_EMAIL_NOT_VERIFIED',
      'Tu cuenta de Google no tiene el email verificado',
    );
  }

  const byEmail = await findUserByEmail(profile.email);
  if (byEmail) {
    if (isPendingInvite(byEmail)) return acceptInviteWithGoogle(byEmail, profile.sub, log);
    ensureActive(byEmail);
    if (!byEmail.googleId) {
      log.info({ userId: byEmail.id }, 'Vinculando google_id a cuenta existente');
      return updateUser(byEmail.id, { googleId: profile.sub });
    }
    return byEmail;
  }

  return provisionGoogleTenant(profile, log);
}

// Una cuenta dada de baja no debe poder abrir sesión por Google. Sin esto el
// callback le setea la cookie y recién falla en el primer request autenticado.
function ensureActive(user: User): User {
  if (!user.active) {
    throw new AppError(403, 'USER_INACTIVE', 'La cuenta no está activa');
  }
  return user;
}

async function acceptInviteWithGoogle(
  user: User,
  googleId: string,
  log: FastifyBaseLogger,
): Promise<User> {
  if (!user.passwordResetExpiresAt || user.passwordResetExpiresAt < new Date()) {
    throw new AppError(410, 'INVITE_EXPIRED', 'La invitación expiró. Pedí una nueva.');
  }
  const updated = await updateUser(user.id, {
    googleId,
    active: true,
    emailVerified: true,
    passwordResetToken: null,
    passwordResetExpiresAt: null,
  });
  invalidateUserActiveCache(user.id);
  log.info({ userId: user.id, tenantId: user.tenantId }, 'Invitación aceptada con Google');
  return updated;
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


// Resuelve la invitación detrás de un token para poder pintar la pantalla de
// alta (a quién invitaron y a qué consultorio). No devuelve nada sensible.
export async function getInvite(
  token: string,
): Promise<{ email: string; firstName: string; clinicName: string }> {
  const user = await findUserByPasswordResetToken(hashResetToken(token));
  if (!user || !isPendingInvite(user)) {
    throw new AppError(404, 'INVITE_NOT_FOUND', 'Invitación inválida o ya utilizada');
  }
  if (!user.passwordResetExpiresAt || user.passwordResetExpiresAt < new Date()) {
    throw new AppError(410, 'INVITE_EXPIRED', 'La invitación expiró. Pedí una nueva.');
  }
  const [tenant] = await db
    .select({ name: tenants.name })
    .from(tenants)
    .where(eq(tenants.id, user.tenantId!))
    .limit(1);
  return { email: user.email, firstName: user.firstName, clinicName: tenant?.name ?? '' };
}

// Cierra el alta de un invitado: fija su contraseña y activa la cuenta. Deja el
// email como verificado porque el link llegó a esa casilla.
export async function acceptInvite(
  token: string,
  password: string,
  log: FastifyBaseLogger,
): Promise<User> {
  const user = await findUserByPasswordResetToken(hashResetToken(token));
  if (!user || !isPendingInvite(user)) {
    throw new AppError(404, 'INVITE_NOT_FOUND', 'Invitación inválida o ya utilizada');
  }
  if (!user.passwordResetExpiresAt || user.passwordResetExpiresAt < new Date()) {
    throw new AppError(410, 'INVITE_EXPIRED', 'La invitación expiró. Pedí una nueva.');
  }
  const updated = await updateUser(user.id, {
    passwordHash: await hashPassword(password),
    active: true,
    emailVerified: true,
    passwordResetToken: null,
    passwordResetExpiresAt: null,
  });
  invalidateUserActiveCache(user.id);
  log.info({ userId: user.id, tenantId: user.tenantId }, 'Invitación aceptada');
  return updated;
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
