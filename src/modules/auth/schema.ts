import { Type } from '@sinclair/typebox';
import { DataResponse } from '../../lib/schemas.js';

export const UserPublic = Type.Object({
  id: Type.String({ format: 'uuid' }),
  firstName: Type.String(),
  lastName: Type.String(),
  email: Type.String(),
  role: Type.String(),
  tenantId: Type.String({ format: 'uuid' }),
  emailVerified: Type.Boolean(),
});

export const LoginBody = Type.Object({
  email: Type.String({ format: 'email' }),
  password: Type.String({ minLength: 1 }),
});

export const LoginResponse = DataResponse(
  Type.Object({
    accessToken: Type.String(),
    refreshToken: Type.String(),
    token: Type.String(),
    user: UserPublic,
  }),
);

export const RefreshBody = Type.Object({
  refreshToken: Type.String({ minLength: 1 }),
});

export const RefreshResponse = DataResponse(
  Type.Object({
    accessToken: Type.String(),
    refreshToken: Type.String(),
  }),
);

export const LogoutBody = Type.Object({
  refreshToken: Type.String({ minLength: 1 }),
});

export const LogoutResponse = DataResponse(Type.Object({ ok: Type.Boolean() }));

export const RegisterTenantBody = Type.Object({
  businessName: Type.String({ minLength: 1 }),
  email: Type.String({ format: 'email' }),
  password: Type.String({ minLength: 8 }),
  firstName: Type.String({ minLength: 1 }),
  lastName: Type.String({ minLength: 1 }),
});

export const RegisterResponse = DataResponse(
  Type.Object({
    message: Type.String(),
  }),
);

export const MeResponse = DataResponse(UserPublic);

export const VerifyEmailParams = Type.Object({
  token: Type.String({ minLength: 1 }),
});

export const VerifyEmailResponse = DataResponse(
  Type.Object({
    accessToken: Type.String(),
    refreshToken: Type.String(),
    tenantId: Type.String({ format: 'uuid' }),
  }),
);

export const ForgotPasswordBody = Type.Object({
  email: Type.String({ format: 'email' }),
});

export const ForgotPasswordResponse = DataResponse(Type.Object({ message: Type.String() }));

export const ResetPasswordBody = Type.Object({
  token: Type.String({ minLength: 1 }),
  newPassword: Type.String({ minLength: 8 }),
});

export const ResetPasswordResponse = DataResponse(Type.Object({ ok: Type.Boolean() }));

export const ResendVerificationBody = Type.Object({
  email: Type.String({ format: 'email' }),
});

export const ResendVerificationResponse = DataResponse(Type.Object({ message: Type.String() }));
