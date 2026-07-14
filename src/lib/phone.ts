// Normaliza un teléfono de texto libre a formato internacional para la Cloud
// API de WhatsApp (solo dígitos, con código de país, sin "+").
//
// Derivado de turnero-web/src/lib/phone.ts pero con una diferencia deliberada:
// acá NO se agrega el "9" de celular argentino. wa.me (web) lo exige; la Cloud
// API lo acepta sin 9 y lo normaliza sola (devuelve el wa_id 549... en
// contacts), y la allowed list del modo test lo rechaza con 9 (error 131030).
//
// Los teléfonos se guardan como texto libre (sin formato garantizado), así que
// la normalización es CONSERVADORA: si no puede producir un número plausible
// devuelve null y el motor de recordatorios marca el mensaje como fallido en
// vez de enviar a un número inventado.

const DEFAULT_COUNTRY_CODE = '54'; // Argentina

/**
 * Devuelve el número listo para la API (solo dígitos, con código de país) o
 * null si el input no puede normalizarse a algo plausible.
 */
export function normalizePhoneForWhatsApp(
  raw: string | null | undefined,
  countryCode: string = DEFAULT_COUNTRY_CODE,
): string | null {
  if (!raw) return null;

  let digits = raw.replace(/\D/g, '');
  if (!digits) return null;

  // Prefijo de acceso internacional (00...) → se descarta.
  digits = digits.replace(/^00/, '');

  // Si ya trae el código de país, lo separamos para trabajar la parte nacional.
  if (digits.startsWith(countryCode)) {
    digits = digits.slice(countryCode.length);
  }

  if (countryCode === DEFAULT_COUNTRY_CODE) {
    digits = normalizeArgentinaNational(digits);
  } else {
    // Otros países: solo quitamos un 0 troncal inicial.
    digits = digits.replace(/^0/, '');
  }

  if (!digits) return null;

  const full = countryCode + digits;
  // Rango plausible para un número internacional (E.164: máx 15 dígitos).
  if (full.length < 10 || full.length > 15) return null;

  return full;
}

/**
 * Normalización de la parte nacional argentina para la Cloud API.
 * Converge todo al formato SIN el 9 de celular (54 + área + abonado): es el
 * que usa el propio panel de Meta y el que exige la allowed list del modo
 * test. Maneja el "15" legacy solo en el caso dominante (área 11).
 */
function normalizeArgentinaNational(national: string): string {
  // Prefijo troncal 0 (ej. 0351 → 351).
  national = national.replace(/^0/, '');
  // Números guardados como "+54 9 ..." o "9 351 ...": se quita el 9.
  national = national.replace(/^9/, '');
  // Buenos Aires (área 11) con "15" legacy: 11 + 15 + abonado → sin el 15.
  if (national.startsWith('11') && national.slice(2, 4) === '15') {
    national = '11' + national.slice(4);
  }
  return national;
}
