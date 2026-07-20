import type { BookingConfig } from '../booking/config.js';
import type { OccupiedInterval } from './repository.js';
import { instantToMinutes, localInstant } from './time.js';

// Ventana horaria (minutos desde medianoche) — de la clínica o de un profesional.
export interface ScheduleWindow {
  startMin: number;
  endMin: number;
  // Solo en ventanas de la clínica (modo boxes): tope de turnos en paralelo de
  // esa franja. undefined/null = sin tope propio → lo limita la cantidad de boxes.
  capacity?: number | null;
}

export interface AvailabilityInput {
  date: string; // 'YYYY-MM-DD' (AR)
  durationMinutes: number;
  config: BookingConfig;
  occupied: OccupiedInterval[];
  now: Date;
  // Ventanas de atención de la clínica para ESE día (horario semanal). Vacío = cerrado.
  dayWindows: ScheduleWindow[];
  // Camillas habilitadas para el servicio. null = todas (1..boxesCount).
  allowedRooms: number[] | null;
  // Servicio que se está reservando (para contar sus turnos en paralelo).
  treatmentId: string;
  // Tope de turnos del servicio en paralelo. null = sin límite propio.
  maxConcurrent: number | null;
  // Solo cuando operatorRequired:
  eligibleEmployeeIds: string[];
  schedulesByEmployee: Map<string, ScheduleWindow[]>;
  employeesOff: Set<string>;
  employeeFilter?: string | null;
}

// Resultado de evaluar un slot: si es reservable y con qué recurso concreto se
// materializaría (para el insert). Sin operador, employeeId = null.
export interface SlotAssignment {
  ok: boolean;
  room: number | null;
  employeeId: string | null;
  // Cupo del servicio asignado (1..maxConcurrent) o null si no hay tope.
  serviceUnitIndex: number | null;
}

interface OccInMinutes {
  start: number; // con buffer (para camillas / no-solapamiento por recurso)
  end: number;
  rawStart: number; // sin buffer (para el cupo clínico-wide de la franja)
  rawEnd: number;
  room: number | null;
  employeeId: string | null;
  treatmentId: string;
  serviceUnitIndex: number | null;
}

// Pre-computa los intervalos ocupados en minutos del día, expandidos por el
// buffer en ambos extremos (garantiza `buffer` de separación real). Guarda
// además el intervalo crudo (sin buffer) para el cupo por franja.
function toMinuteOccupancy(input: AvailabilityInput): OccInMinutes[] {
  const buffer = input.config.bufferMinutes;
  return input.occupied.map((o) => {
    const start = instantToMinutes(o.start, input.date);
    const end = start + o.durationMinutes;
    return {
      start: start - buffer,
      end: end + buffer,
      rawStart: start,
      rawEnd: end,
      room: o.room,
      employeeId: o.employeeId,
      treatmentId: o.treatmentId,
      serviceUnitIndex: o.serviceUnitIndex,
    };
  });
}

function overlaps(aStart: number, aEnd: number, bStart: number, bEnd: number): boolean {
  return aStart < bEnd && bStart < aEnd;
}

// Camillas habilitadas para el servicio (resuelve null → todas).
function allowedRoomSet(input: AvailabilityInput): number[] {
  if (input.allowedRooms && input.allowedRooms.length > 0) return input.allowedRooms;
  return Array.from({ length: input.config.boxesCount }, (_, i) => i + 1);
}

// Evalúa un slot que empieza en `startMin` (minutos desde medianoche AR).
export function evaluateSlot(
  input: AvailabilityInput,
  occ: OccInMinutes[],
  startMin: number,
): SlotAssignment {
  const NO: SlotAssignment = { ok: false, room: null, employeeId: null, serviceUnitIndex: null };
  const { config, durationMinutes } = input;
  const endMin = startMin + durationMinutes;

  // Antelación mínima.
  const instant = localInstant(input.date, startMin);
  if (instant.getTime() < input.now.getTime() + config.minNoticeHours * 3600_000) return NO;

  // Dentro del horario de atención de la clínica: la ventana del día que lo contiene.
  const window = input.dayWindows.find((w) => startMin >= w.startMin && endMin <= w.endMin);
  if (!window) return NO;

  const overlapping = occ.filter((o) => overlaps(startMin, endMin, o.start, o.end));

  // Cupo de la franja (modo boxes): tope de turnos EN PARALELO de la clínica en
  // esa ventana (ej.: mañana 3, tarde 4). Cuenta el solapamiento real (sin
  // buffer) de todos los turnos, de cualquier servicio. null = sin tope → boxes.
  if (window.capacity != null) {
    const concurrent = occ.filter((o) => overlaps(startMin, endMin, o.rawStart, o.rawEnd)).length;
    if (concurrent >= window.capacity) return NO;
  }

  // Capacidad: camillas habilitadas para el servicio que estén libres.
  const allowed = allowedRoomSet(input);
  const usedRooms = new Set(
    overlapping.map((o) => o.room).filter((r): r is number => r != null),
  );
  const assignedRoom = allowed.find((r) => !usedRooms.has(r));
  if (assignedRoom === undefined) return NO;

  // Tope de turnos del servicio en paralelo (ej.: 2 equipos de láser). Cuenta
  // TODOS los turnos solapados del mismo servicio (staff + auto-reserva); si hay
  // cupo, asigna el índice libre más bajo. El guard de carrera real es el
  // exclusion constraint `appts_no_service_overlap`.
  let serviceUnitIndex: number | null = null;
  if (input.maxConcurrent != null) {
    const sameService = overlapping.filter((o) => o.treatmentId === input.treatmentId);
    if (sameService.length >= input.maxConcurrent) return NO;
    const usedUnits = new Set(
      sameService.map((o) => o.serviceUnitIndex).filter((u): u is number => u != null),
    );
    for (let u = 1; u <= input.maxConcurrent; u++) {
      if (!usedUnits.has(u)) {
        serviceUnitIndex = u;
        break;
      }
    }
    if (serviceUnitIndex === null) return NO; // defensivo: no debería ocurrir
  }

  // Sin operador requerido: alcanza con camilla libre.
  if (!config.operatorRequired) {
    return { ok: true, room: assignedRoom, employeeId: null, serviceUnitIndex };
  }

  // Con operador: buscar uno elegible, agendado y libre.
  const candidates = input.eligibleEmployeeIds.filter(
    (id) => !input.employeesOff.has(id) && (!input.employeeFilter || input.employeeFilter === id),
  );
  for (const empId of candidates) {
    const windows = input.schedulesByEmployee.get(empId) ?? [];
    const scheduled = windows.some((w) => startMin >= w.startMin && endMin <= w.endMin);
    if (!scheduled) continue;
    const busy = overlapping.some((o) => o.employeeId === empId);
    if (busy) continue;
    return { ok: true, room: assignedRoom, employeeId: empId, serviceUnitIndex };
  }
  return NO;
}

// Lista los horarios de inicio disponibles ('HH:MM') para el día, recorriendo
// cada ventana de atención de la clínica.
export function computeSlots(input: AvailabilityInput): string[] {
  const occ = toMinuteOccupancy(input);
  const step = input.config.slotIntervalMinutes;
  const seen = new Set<number>();
  const out: string[] = [];

  for (const w of input.dayWindows) {
    for (let t = w.startMin; t + input.durationMinutes <= w.endMin; t += step) {
      if (seen.has(t)) continue;
      seen.add(t);
      if (evaluateSlot(input, occ, t).ok) {
        out.push(`${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`);
      }
    }
  }
  out.sort();
  return out;
}

// Resuelve la asignación concreta (room/employee) para un horario dado, o null si
// dejó de estar disponible (revalidación en el momento de confirmar).
export function resolveAssignment(input: AvailabilityInput, startMin: number): SlotAssignment {
  const occ = toMinuteOccupancy(input);
  return evaluateSlot(input, occ, startMin);
}
