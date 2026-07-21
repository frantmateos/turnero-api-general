import { and, eq, isNull, sql } from 'drizzle-orm';
import type { TenantDb } from '../../db/index.js';
import {
  clientRecords,
  clientRecordTemplates,
  clients,
  type ClientRecord,
  type ClientRecordTemplate,
  type TemplateDoc,
} from '../../db/tenant/schema.js';

export async function clientExists(db: TenantDb, clientId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: clients.id })
    .from(clients)
    .where(and(eq(clients.id, clientId), isNull(clients.deletedAt)))
    .limit(1);
  return Boolean(row);
}

export async function getActiveTemplate(db: TenantDb): Promise<ClientRecordTemplate | undefined> {
  const [row] = await db
    .select()
    .from(clientRecordTemplates)
    .where(eq(clientRecordTemplates.isActive, true))
    .limit(1);
  return row;
}

// Reemplaza (o crea) el único template activo del tenant. Actualiza en el mismo
// registro para no orfanar las respuestas ya cargadas (que referencian su id) y
// bumpea la versión.
export async function upsertActiveTemplate(
  db: TenantDb,
  input: { name: string; schema: TemplateDoc; sourcePreset: string | null },
): Promise<ClientRecordTemplate> {
  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(clientRecordTemplates)
      .where(eq(clientRecordTemplates.isActive, true))
      .limit(1);

    if (existing) {
      const [row] = await tx
        .update(clientRecordTemplates)
        .set({
          name: input.name,
          schema: input.schema,
          sourcePreset: input.sourcePreset,
          version: existing.version + 1,
          updatedAt: new Date(),
        })
        .where(eq(clientRecordTemplates.id, existing.id))
        .returning();
      return row!;
    }

    const [row] = await tx
      .insert(clientRecordTemplates)
      .values({
        name: input.name,
        schema: input.schema,
        sourcePreset: input.sourcePreset,
        isActive: true,
      })
      .returning();
    return row!;
  });
}

export async function getRecord(db: TenantDb, clientId: string): Promise<ClientRecord | undefined> {
  const [row] = await db
    .select()
    .from(clientRecords)
    .where(eq(clientRecords.clientId, clientId))
    .limit(1);
  return row;
}

export async function upsertRecord(
  db: TenantDb,
  input: {
    clientId: string;
    templateId: string | null;
    templateVersion: number | null;
    data: Record<string, unknown>;
    updatedBy: string | null;
  },
): Promise<ClientRecord> {
  const [row] = await db
    .insert(clientRecords)
    .values(input)
    .onConflictDoUpdate({
      target: clientRecords.clientId,
      set: {
        templateId: input.templateId,
        templateVersion: input.templateVersion,
        data: input.data,
        updatedBy: input.updatedBy,
        updatedAt: sql`now()`,
      },
    })
    .returning();
  return row!;
}
