import { and, asc, eq } from 'drizzle-orm';
import type { TenantDb } from '../../db/index.js';
import { teamMembers, type TeamMember } from '../../db/tenant/schema.js';

type NewTeamMember = typeof teamMembers.$inferInsert;

const ordered = [asc(teamMembers.sortOrder), asc(teamMembers.createdAt)] as const;

export function listAll(db: TenantDb): Promise<TeamMember[]> {
  return db.select().from(teamMembers).orderBy(...ordered);
}

export function listActive(db: TenantDb): Promise<TeamMember[]> {
  return db.select().from(teamMembers).where(eq(teamMembers.active, true)).orderBy(...ordered);
}

export async function findById(db: TenantDb, id: string): Promise<TeamMember | undefined> {
  const [row] = await db.select().from(teamMembers).where(eq(teamMembers.id, id)).limit(1);
  return row;
}

export async function create(db: TenantDb, data: NewTeamMember): Promise<TeamMember> {
  const [row] = await db.insert(teamMembers).values(data).returning();
  return row!;
}

export async function update(
  db: TenantDb,
  id: string,
  data: Partial<NewTeamMember>,
): Promise<TeamMember | undefined> {
  const [row] = await db.update(teamMembers).set(data).where(eq(teamMembers.id, id)).returning();
  return row;
}

export async function softDelete(db: TenantDb, id: string): Promise<TeamMember | undefined> {
  const [row] = await db
    .update(teamMembers)
    .set({ active: false })
    .where(and(eq(teamMembers.id, id), eq(teamMembers.active, true)))
    .returning();
  return row;
}

export async function reorder(db: TenantDb, ids: string[]): Promise<void> {
  await db.transaction(async (tx) => {
    await Promise.all(
      ids.map((id, index) =>
        tx.update(teamMembers).set({ sortOrder: index }).where(eq(teamMembers.id, id)),
      ),
    );
  });
}
