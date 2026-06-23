import type { FastifyReply } from 'fastify';

// Error de negocio con status HTTP y código estable para el cliente.
export class AppError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'AppError';
  }
}

// Respuesta de error uniforme: { error, code }.
export function sendError(
  reply: FastifyReply,
  status: number,
  code: string,
  message: string,
): FastifyReply {
  return reply.status(status).send({ error: message, code });
}

// Atajos para los errores más comunes.
export const Errors = {
  notFound: (message = 'Recurso no encontrado', code = 'NOT_FOUND') =>
    new AppError(404, code, message),
  badRequest: (message: string, code = 'BAD_REQUEST') => new AppError(400, code, message),
  unauthorized: (message = 'No autenticado', code = 'UNAUTHORIZED') =>
    new AppError(401, code, message),
  forbidden: (message = 'No autorizado', code = 'FORBIDDEN') => new AppError(403, code, message),
  conflict: (message: string, code = 'CONFLICT') => new AppError(409, code, message),
};
