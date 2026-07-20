// Helpers de fecha/hora para el motor de disponibilidad. Todo el sistema opera
// en horario de Argentina (UTC-3, sin DST vigente), igual que los pools de DB y
// los recordatorios. Construimos los instantes con el offset fijo '-03:00'.
// Si Argentina volviera a tener DST, esto es lo único a revisar.

export const AR_OFFSET = '-03:00';

// 'HH:MM' o 'HH:MM:SS' → minutos desde medianoche.
export function timeToMinutes(t: string): number {
  const [h, m] = t.split(':');
  return Number(h) * 60 + Number(m);
}

// minutos desde medianoche → 'HH:MM'.
export function minutesToTime(min: number): string {
  const h = Math.floor(min / 60);
  const m = min % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

// Instante (Date UTC) de una fecha AR + minutos desde medianoche.
export function localInstant(date: string, minutesFromMidnight: number): Date {
  return new Date(`${date}T${minutesToTime(minutesFromMidnight)}:00${AR_OFFSET}`);
}

// Límites [inicio, fin) del día AR como instantes UTC.
export function dayBounds(date: string): { start: Date; end: Date } {
  return { start: localInstant(date, 0), end: localInstant(date, 24 * 60) };
}

// Día de la semana (0=domingo..6=sábado) de una fecha calendario AR, robusto a
// la timezone del proceso: se evalúa al mediodía UTC del mismo día calendario.
export function weekdayOf(date: string): number {
  return new Date(`${date}T12:00:00Z`).getUTCDay();
}

// minutos desde medianoche AR de un instante (para ubicar un turno existente en
// la grilla del día).
export function instantToMinutes(d: Date, date: string): number {
  return Math.round((d.getTime() - localInstant(date, 0).getTime()) / 60000);
}
