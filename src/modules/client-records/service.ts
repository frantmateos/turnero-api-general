import { Errors } from '../../lib/errors.js';
import type { TenantDb } from '../../db/index.js';
import type { ClientRecordTemplate, RecordField, TemplateDoc } from '../../db/tenant/schema.js';
import * as repo from './repository.js';
import { PRESETS, findPreset } from './presets.js';

// Vista pública del template (sin isActive/createdAt).
function toTemplate(row: ClientRecordTemplate) {
  return {
    id: row.id,
    name: row.name,
    sourcePreset: row.sourcePreset,
    schema: row.schema,
    version: row.version,
    updatedAt: row.updatedAt,
  };
}

export function listPresets() {
  return PRESETS.map((p) => ({ key: p.key, name: p.name, schema: p.schema }));
}

export async function getTemplate(db: TenantDb) {
  const row = await repo.getActiveTemplate(db);
  return row ? toTemplate(row) : null;
}

export async function saveTemplate(db: TenantDb, body: { name: string; schema: TemplateDoc }) {
  assertUniqueKeys(body.schema);
  const row = await repo.upsertActiveTemplate(db, {
    name: body.name,
    schema: body.schema,
    sourcePreset: null,
  });
  return toTemplate(row);
}

export async function applyPreset(db: TenantDb, presetKey: string) {
  const preset = findPreset(presetKey);
  if (!preset) throw Errors.badRequest('Plantilla base inexistente', 'PRESET_NOT_FOUND');
  const row = await repo.upsertActiveTemplate(db, {
    name: preset.name,
    schema: preset.schema,
    sourcePreset: preset.key,
  });
  return toTemplate(row);
}

export async function getClientRecord(db: TenantDb, clientId: string) {
  if (!(await repo.clientExists(db, clientId))) {
    throw Errors.notFound('Cliente no encontrado', 'CLIENT_NOT_FOUND');
  }
  const [templateRow, record] = await Promise.all([
    repo.getActiveTemplate(db),
    repo.getRecord(db, clientId),
  ]);
  return {
    template: templateRow ? toTemplate(templateRow) : null,
    data: record?.data ?? {},
  };
}

export async function saveClientRecord(
  db: TenantDb,
  clientId: string,
  data: Record<string, unknown>,
  updatedBy: string | null,
) {
  if (!(await repo.clientExists(db, clientId))) {
    throw Errors.notFound('Cliente no encontrado', 'CLIENT_NOT_FOUND');
  }
  const templateRow = await repo.getActiveTemplate(db);
  if (templateRow) validateAgainstTemplate(templateRow.schema, data);

  const record = await repo.upsertRecord(db, {
    clientId,
    templateId: templateRow?.id ?? null,
    templateVersion: templateRow?.version ?? null,
    data,
    updatedBy,
  });
  return {
    template: templateRow ? toTemplate(templateRow) : null,
    data: record.data,
  };
}

// ── Validación ────────────────────────────────────────────────────────────────

// Las respuestas se guardan en un objeto plano por field.key: dos campos con la
// misma key se pisarían. Se valida al guardar la plantilla.
function assertUniqueKeys(schema: TemplateDoc): void {
  const seen = new Set<string>();
  for (const section of schema.sections) {
    for (const field of section.fields) {
      if (seen.has(field.key)) {
        throw Errors.badRequest(`Hay campos con la misma clave: "${field.key}"`, 'DUPLICATE_FIELD_KEY');
      }
      seen.add(field.key);
    }
  }
}

function isEmpty(value: unknown): boolean {
  return (
    value === undefined ||
    value === null ||
    value === '' ||
    (Array.isArray(value) && value.length === 0)
  );
}

// Valida las respuestas contra los campos de la plantilla. Las claves ajenas a la
// plantilla (respuestas huérfanas de una versión anterior) se conservan intactas.
function validateAgainstTemplate(schema: TemplateDoc, data: Record<string, unknown>): void {
  for (const section of schema.sections) {
    for (const field of section.fields) {
      const value = data[field.key];

      if (isEmpty(value)) {
        if (field.required) {
          throw Errors.badRequest(`El campo "${field.label}" es obligatorio`, 'RECORD_FIELD_REQUIRED');
        }
        continue;
      }
      assertFieldType(field, value);
    }
  }
}

function assertFieldType(field: RecordField, value: unknown): void {
  const invalid = () =>
    Errors.badRequest(`El campo "${field.label}" tiene un valor inválido`, 'RECORD_FIELD_INVALID');

  switch (field.type) {
    case 'text':
    case 'textarea':
    case 'date':
      if (typeof value !== 'string') throw invalid();
      break;
    case 'number':
      if (typeof value !== 'number' || !Number.isFinite(value)) throw invalid();
      break;
    case 'boolean':
      if (typeof value !== 'boolean') throw invalid();
      break;
    case 'select':
      if (typeof value !== 'string') throw invalid();
      if (field.options && field.options.length > 0 && !field.options.includes(value)) throw invalid();
      break;
    case 'multiselect':
      if (!Array.isArray(value) || !value.every((v) => typeof v === 'string')) throw invalid();
      if (field.options && field.options.length > 0) {
        const allowed = new Set(field.options);
        if (!value.every((v) => allowed.has(v as string))) throw invalid();
      }
      break;
    default:
      throw invalid();
  }
}
