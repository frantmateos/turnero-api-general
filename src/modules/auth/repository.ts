import { eq } from 'drizzle-orm';
import { db } from '../../db/index.js';
import { users, type User } from '../../db/global/schema.js';

export async function findUserByEmail(email: string): Promise<User | undefined> {
  const [user] = await db.select().from(users).where(eq(users.email, email)).limit(1);
  return user;
}

export async function findUserById(id: string): Promise<User | undefined> {
  const [user] = await db.select().from(users).where(eq(users.id, id)).limit(1);
  return user;
}

export async function findUserByEmailVerificationToken(token: string): Promise<User | undefined> {
  const [user] = await db
    .select()
    .from(users)
    .where(eq(users.emailVerificationToken, token))
    .limit(1);
  return user;
}

export async function findUserByPasswordResetToken(token: string): Promise<User | undefined> {
  const [user] = await db
    .select()
    .from(users)
    .where(eq(users.passwordResetToken, token))
    .limit(1);
  return user;
}

export async function findUserByGoogleId(googleId: string): Promise<User | undefined> {
  const [user] = await db.select().from(users).where(eq(users.googleId, googleId)).limit(1);
  return user;
}

export async function insertOwner(input: {
  tenantId: string;
  email: string;
  passwordHash?: string;
  googleId?: string;
  firstName: string;
  lastName: string;
  emailVerified?: boolean;
  emailVerificationToken?: string;
  emailVerificationExpiresAt?: Date;
}): Promise<User> {
  const [user] = await db
    .insert(users)
    .values({ ...input, role: 'owner' })
    .returning();
  return user!;
}

export async function updateUser(
  id: string,
  patch: Partial<{
    emailVerified: boolean;
    emailVerificationToken: string | null;
    emailVerificationExpiresAt: Date | null;
    passwordHash: string;
    passwordResetToken: string | null;
    passwordResetExpiresAt: Date | null;
    googleId: string;
  }>,
): Promise<User> {
  const [updated] = await db.update(users).set(patch).where(eq(users.id, id)).returning();
  return updated!;
}
