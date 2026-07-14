// Constantes de billing compartidas entre el service, el webhook y los jobs.

// Días de gracia tras un pago rechazado: el tenant conserva el acceso durante
// este período mientras MercadoPago reintenta el cobro. Alineado con la ventana
// de reintentos de MP (~10 días / 4 intentos) para no cortar el acceso antes de
// que un reintento legítimo pueda recuperar el pago.
export const GRACE_DAYS = 10;

// Modelo "cobro propio": días entre reintentos de un cobro recurrente rechazado
// (por motivos reintentables, p. ej. sin fondos). El cron reintenta cada N días
// dentro de la ventana de gracia; al vencer la gracia, past-due-enforcement corta.
export const BILLING_RETRY_INTERVAL_DAYS = 3;
