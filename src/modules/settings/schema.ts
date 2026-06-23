import { Type } from '@sinclair/typebox';
import { DataResponse } from '../../lib/schemas.js';

export const SettingsMap = Type.Record(Type.String(), Type.String());
export const SettingsResponse = DataResponse(SettingsMap);

export const UpdateSettingsBody = Type.Array(
  Type.Object({
    key: Type.String({ minLength: 1 }),
    value: Type.String(),
  }),
  { minItems: 1 },
);
