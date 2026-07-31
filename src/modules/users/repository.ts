import { and, asc, eq } from 'drizzle-orm';
import { db } from '../../db/index.js';
import { users, type User } from '../../db/global/schema.js';

// Los usuarios viven en el schema global (`public.users`), no en el del tenant:
// por eso este repo usa `db` y filtra por tenant_id a mano en cada query.

export function listByTenant(tenantId: string): Promise<User[]> {
  return db
    .select()
    .from(users)
    .where(eq(users.tenantId, tenantId))
    .orderBy(asc(users.createdAt));
}

export async function findInTenant(id: string, tenantId: string): Promise<User | undefined> {
  const [row] = await db
    .select()
    .from(users)
    .where(and(eq(users.id, id), eq(users.tenantId, tenantId)))
    .limit(1);
  return row;
}

export async function insertInvited(input: {
  tenantId: string;
  email: string;
  firstName: string;
  lastName: string;
  role: string;
  passwordResetToken: string;
  passwordResetExpiresAt: Date;
}): Promise<User> {
  const [row] = await db
    .insert(users)
    .values({ ...input, active: false, emailVerified: false })
    .returning();
  return row!;
}

export async function updateInTenant(
  id: string,
  tenantId: string,
  patch: Partial<{
    role: string;
    active: boolean;
    passwordResetToken: string | null;
    passwordResetExpiresAt: Date | null;
  }>,
): Promise<User | undefined> {
  const [row] = await db
    .update(users)
    .set(patch)
    .where(and(eq(users.id, id), eq(users.tenantId, tenantId)))
    .returning();
  return row;
}
