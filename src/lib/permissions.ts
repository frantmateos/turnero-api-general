import type { FastifyReply, FastifyRequest } from 'fastify';
import { AppError } from './errors.js';

// Roles del sistema. Solo hay dos niveles reales de acceso:
//  - `owner` / `admin`: acceso total. `owner` es el que creó el consultorio (es
//    el contacto de facturación al que le escriben los jobs de trial/dunning y
//    el único que puede cancelar la suscripción); en todo lo demás es un admin.
//  - `staff` ("Administrativo" en la UI): opera el día a día — agenda, clientes,
//    ventas y caja (incluido borrar pagos, reabrir la caja y borrar gastos) —
//    pero no ve reportes ni toca configuración, facturación o usuarios.
export const ROLES = ['owner', 'admin', 'staff'] as const;
export type Role = (typeof ROLES)[number];

// Roles con acceso total. Cualquier rol que no esté acá se trata como `staff`
// (nivel mínimo), así un rol desconocido nunca escala privilegios.
const FULL_ACCESS = new Set<string>(['owner', 'admin']);

export function hasFullAccess(role: string): boolean {
  return FULL_ACCESS.has(role);
}

const TENANT_ROUTE_PREFIX = '/api/v1/:tenantId';

// Allowlist de lo que puede tocar `staff`. Es DEFAULT-DENY a propósito: una ruta
// nueva queda restringida a admin hasta que se la agregue acá explícitamente
// (romperse de más es visible; filtrarse de menos, no). El match es por prefijo
// de segmento sobre la URL del route (con sus :params), no sobre la URL real.
const STAFF_ALLOWED: ReadonlyArray<readonly [method: string, prefix: string]> = [
  ['*', '/appointments'], // agenda (incluye pagos, asistencia y señas)
  ['*', '/clients'], // clientes, sus paquetes y su ficha clínica
  ['*', '/packages'],
  ['*', '/sales'],
  ['*', '/cash-register'], // operar caja: abrir, cerrar, reabrir, gastos
  ['*', '/deposits'],
  ['GET', '/treatments'], // lectura: la agenda y ventas los necesitan
  ['GET', '/employees'],
  ['GET', '/products'],
  ['GET', '/package-templates'],
  ['GET', '/settings'],
  ['GET', '/booking'], // config de auto-reserva: solo lectura
  ['POST', '/booking/requests'], // aprobar/rechazar solicitudes de turno
  ['GET', '/reports/pending-counts'], // badge del sidebar (solo un conteo)
  ['GET', '/billing/status'], // banner de plan/trial; no expone secretos
];

function isStaffAllowed(method: string, path: string): boolean {
  return STAFF_ALLOWED.some(
    ([allowedMethod, prefix]) =>
      (allowedMethod === '*' || allowedMethod === method) &&
      (path === prefix || path.startsWith(`${prefix}/`)),
  );
}

// preHandler: aplica la matriz de permisos por rol. Va después de `authenticate`
// (necesita req.user) y se monta en los guards de tenant, así que cubre toda
// ruta autenticada sin tener que tocar cada router. Es `async` aunque no haga
// I/O: un preHandler de dos parámetros DEBE devolver una promesa o Fastify se
// queda esperando y el request nunca responde.
export async function requirePermission(req: FastifyRequest, _reply: FastifyReply): Promise<void> {
  if (hasFullAccess(req.user.role)) return;

  const url = req.routeOptions.url ?? '';
  const path = url.startsWith(TENANT_ROUTE_PREFIX) ? url.slice(TENANT_ROUTE_PREFIX.length) : '';

  if (!isStaffAllowed(req.method, path)) {
    throw new AppError(403, 'FORBIDDEN_ROLE', 'Tu rol no tiene acceso a esta sección');
  }
}
