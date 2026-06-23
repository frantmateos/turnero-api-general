import { Type, type TSchema } from '@sinclair/typebox';

// Wrapper de respuesta exitosa: { data: T }.
export const DataResponse = <T extends TSchema>(data: T) =>
  Type.Object({ data }, { additionalProperties: false });

// Respuesta de error uniforme: { error, code }.
export const ErrorResponse = Type.Object({
  error: Type.String(),
  code: Type.String(),
});

// Param :id como UUID.
export const IdParam = Type.Object({
  id: Type.String({ format: 'uuid' }),
});

// Tipos reutilizables.
export const Money = Type.String({ description: 'Monto decimal como string, ej "15000.00"' });

// Las columnas timestamp llegan como Date desde el driver y se serializan a
// ISO 8601. A nivel de tipos aceptamos Date | string; en runtime el schema es
// un string con formato date-time (fast-json-stringify serializa el Date).
export const IsoDateTime = Type.Unsafe<string | Date>({
  type: 'string',
  format: 'date-time',
  description: 'Fecha-hora ISO 8601',
});

export const Nullable = <T extends TSchema>(schema: T) => Type.Union([schema, Type.Null()]);
