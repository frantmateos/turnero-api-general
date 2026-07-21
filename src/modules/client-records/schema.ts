import { Type } from '@sinclair/typebox';
import { DataResponse, IsoDateTime, Nullable } from '../../lib/schemas.js';

const RecordFieldType = Type.Union([
  Type.Literal('text'),
  Type.Literal('textarea'),
  Type.Literal('number'),
  Type.Literal('date'),
  Type.Literal('boolean'),
  Type.Literal('select'),
  Type.Literal('multiselect'),
]);

const RecordField = Type.Object({
  key: Type.String({ minLength: 1, maxLength: 60 }),
  label: Type.String({ minLength: 1, maxLength: 120 }),
  type: RecordFieldType,
  required: Type.Optional(Type.Boolean()),
  options: Type.Optional(Type.Array(Type.String({ minLength: 1 }))),
});

const RecordSection = Type.Object({
  key: Type.String({ minLength: 1, maxLength: 60 }),
  label: Type.String({ minLength: 1, maxLength: 120 }),
  fields: Type.Array(RecordField),
});

// Documento de la plantilla: secciones con campos.
export const TemplateDoc = Type.Object({
  sections: Type.Array(RecordSection),
});

const Template = Type.Object({
  id: Type.String({ format: 'uuid' }),
  name: Type.String(),
  sourcePreset: Nullable(Type.String()),
  schema: TemplateDoc,
  version: Type.Integer(),
  updatedAt: IsoDateTime,
});

// Respuestas del cliente: objeto plano keyeado por field.key. Valores dinámicos
// (string | number | boolean | string[] | null), validados contra la plantilla.
const RecordData = Type.Record(Type.String(), Type.Unknown());

// ── Plantilla ────────────────────────────────────────────────────────────────

export const PresetsResponse = DataResponse(
  Type.Array(
    Type.Object({
      key: Type.String(),
      name: Type.String(),
      schema: TemplateDoc,
    }),
  ),
);

export const TemplateResponse = DataResponse(Nullable(Template));

export const UpsertTemplateBody = Type.Object({
  name: Type.String({ minLength: 1, maxLength: 120 }),
  schema: TemplateDoc,
});

export const FromPresetBody = Type.Object({
  presetKey: Type.String({ minLength: 1 }),
});

// ── Ficha del cliente ────────────────────────────────────────────────────────

export const ClientRecordResponse = DataResponse(
  Type.Object({
    template: Nullable(Template),
    data: RecordData,
  }),
);

export const UpsertRecordBody = Type.Object({
  data: RecordData,
});
