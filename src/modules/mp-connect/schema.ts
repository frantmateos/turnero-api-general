import { Type } from '@sinclair/typebox';
import { DataResponse, IsoDateTime, Nullable } from '../../lib/schemas.js';

export const MpConnectStatusResponse = DataResponse(
  Type.Object({
    configured: Type.Boolean(),
    linked: Type.Boolean(),
    mpUserId: Type.Optional(Nullable(Type.String())),
    connectedAt: Type.Optional(Nullable(IsoDateTime)),
  }),
);

export const MpConnectStartResponse = DataResponse(
  Type.Object({
    authUrl: Type.String(),
  }),
);

export const MpConnectDisconnectResponse = DataResponse(
  Type.Object({
    linked: Type.Boolean(),
  }),
);
