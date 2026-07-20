import { describe, expect, it } from 'vitest';
import {
  computeSlots,
  resolveAssignment,
  type AvailabilityInput,
  type ScheduleWindow,
} from '../src/modules/public-booking/availability.js';
import { BOOKING_CONFIG_DEFAULTS, type BookingConfig } from '../src/modules/booking/config.js';
import type { OccupiedInterval } from '../src/modules/public-booking/repository.js';
import { localInstant } from '../src/modules/public-booking/time.js';

// ─────────────────────────────────────────────────────────────────────────────
// Suite masiva del MOTOR DE DISPONIBILIDAD (funciones puras). Cubre toda la
// matriz de configuraciones con las que un consultorio saca turnos:
//   - modo camillas (peluquería/estética por espacio) vs modo profesional
//   - whitelist de camillas por servicio + contención entre servicios
//   - tope por aparato propio (max_concurrent) + serviceUnitIndex
//   - operadores elegibles, horarios, franco, filtro por profesional (stylist)
//   - horario de la clínica (turnos partidos), duración, buffer, antelación
//   - combinaciones "todo junto"
//   - invariantes de no-sobreasignación (no perjudicar a la clínica)
// El engine es puro: `computeSlots(input)` (lista) y `resolveAssignment(input, min)`
// (asignación concreta). Testeamos por esas dos superficies públicas.
// ─────────────────────────────────────────────────────────────────────────────

const DATE = '2026-08-03'; // lunes
const H = (h: number, m = 0) => h * 60 + m; // hora → minutos desde medianoche
const T = 'svc-main'; // servicio bajo prueba
const T2 = 'svc-other'; // otro servicio (para contención cross-service)

function cfg(over: Partial<BookingConfig> = {}): BookingConfig {
  return {
    ...BOOKING_CONFIG_DEFAULTS,
    minNoticeHours: 0,
    bufferMinutes: 0,
    slotIntervalMinutes: 30,
    boxesCount: 3,
    operatorRequired: false,
    ...over,
  };
}

interface OccOpts {
  room?: number | null;
  employeeId?: string | null;
  treatmentId?: string;
  serviceUnitIndex?: number | null;
}
function occ(startMin: number, dur: number, o: OccOpts = {}): OccupiedInterval {
  return {
    start: localInstant(DATE, startMin),
    durationMinutes: dur,
    room: o.room ?? null,
    employeeId: o.employeeId ?? null,
    treatmentId: o.treatmentId ?? T,
    serviceUnitIndex: o.serviceUnitIndex ?? null,
  };
}

function sched(...windows: [number, number][]): ScheduleWindow[] {
  return windows.map(([s, e]) => ({ startMin: s, endMin: e }));
}

function input(over: Partial<AvailabilityInput> = {}): AvailabilityInput {
  return {
    date: DATE,
    durationMinutes: 60,
    config: cfg(),
    occupied: [],
    now: localInstant(DATE, 0),
    dayWindows: [{ startMin: H(9), endMin: H(18) }],
    allowedRooms: null,
    treatmentId: T,
    maxConcurrent: null,
    eligibleEmployeeIds: [],
    schedulesByEmployee: new Map(),
    employeesOff: new Set(),
    employeeFilter: null,
    ...over,
  };
}

// ── A · Modo CAMILLAS (operatorRequired = false) ─────────────────────────────

describe('Motor · modo camillas: base', () => {
  it('día vacío: slots cubren toda la ventana al intervalo', () => {
    const slots = computeSlots(input()); // 9-18, dur 60, step 30
    expect(slots[0]).toBe('09:00');
    expect(slots.at(-1)).toBe('17:00'); // último que termina 18:00
    expect(slots).toContain('12:30');
    // 9:00..17:00 cada 30' = 17 inicios
    expect(slots.length).toBe(17);
    expect(slots).not.toContain('17:30'); // terminaría 18:30, fuera de horario
  });

  it('con 3 camillas y 1 ocupada, el horario sigue disponible en otra camilla', () => {
    const i = input({ occupied: [occ(H(10), 60, { room: 1 })] });
    const r = resolveAssignment(i, H(10));
    expect(r.ok).toBe(true);
    expect(r.room).not.toBe(1); // asigna 2 o 3
    expect(computeSlots(i)).toContain('10:00');
  });

  it('todas las camillas ocupadas → ese horario NO se ofrece', () => {
    const i = input({
      occupied: [
        occ(H(10), 60, { room: 1 }),
        occ(H(10), 60, { room: 2 }),
        occ(H(10), 60, { room: 3 }),
      ],
    });
    expect(resolveAssignment(i, H(10)).ok).toBe(false);
    expect(computeSlots(i)).not.toContain('10:00');
  });

  it('asigna la camilla libre más baja', () => {
    const i = input({ occupied: [occ(H(10), 60, { room: 1 })] });
    expect(resolveAssignment(i, H(10)).room).toBe(2);
  });
});

describe('Motor · camillas: whitelist por servicio + contención cross-service', () => {
  it('servicio restringido a la camilla 2: si la 2 está ocupada, no hay turno (aunque 1 y 3 libres)', () => {
    const i = input({
      allowedRooms: [2],
      occupied: [occ(H(10), 60, { room: 2, treatmentId: T2 })],
    });
    expect(resolveAssignment(i, H(10)).ok).toBe(false);
  });

  it('servicio restringido a la camilla 2: asigna exactamente la 2', () => {
    const i = input({ allowedRooms: [2] });
    expect(resolveAssignment(i, H(10)).room).toBe(2);
  });

  it('camillas compartidas: otro servicio ocupando la única camilla habilitada bloquea', () => {
    const i = input({
      allowedRooms: [1],
      occupied: [occ(H(10), 60, { room: 1, treatmentId: T2 })],
    });
    expect(resolveAssignment(i, H(10)).ok).toBe(false);
    // pero a las 11 (libre) sí
    expect(resolveAssignment(i, H(11)).ok).toBe(true);
  });
});

describe('Motor · camillas: buffer entre turnos', () => {
  it('sin buffer, back-to-back permitido (una camilla)', () => {
    const i = input({
      config: cfg({ boxesCount: 1 }),
      dayWindows: [{ startMin: H(9), endMin: H(12) }],
      occupied: [occ(H(10), 60, { room: 1 })],
    });
    // 9:00-10:00 pega justo con el turno 10:00-11:00 → permitido
    expect(resolveAssignment(i, H(9)).ok).toBe(true);
  });

  it('con buffer 30, el slot pegado se bloquea (garantiza separación)', () => {
    const i = input({
      config: cfg({ boxesCount: 1, bufferMinutes: 30 }),
      dayWindows: [{ startMin: H(9), endMin: H(12) }],
      occupied: [occ(H(10), 60, { room: 1 })],
    });
    expect(resolveAssignment(i, H(9)).ok).toBe(false); // 9-10 queda a <30' del 10-11
    expect(resolveAssignment(i, H(8, 30)).ok).toBe(false); // fuera de ventana igual
  });
});

// ── A2 · Cupo por FRANJA (capacidad variable por hora, modo boxes) ───────────

describe('Motor · cupo por franja (capacidad variable)', () => {
  it('franja con capacidad 3: el 4° en paralelo NO se da aunque sobren boxes', () => {
    const i = input({
      config: cfg({ boxesCount: 5 }),
      dayWindows: [{ startMin: H(9), endMin: H(18), capacity: 3 }],
      occupied: [
        occ(H(10), 60, { room: 1 }),
        occ(H(10), 60, { room: 2 }),
        occ(H(10), 60, { room: 3 }),
      ],
    });
    expect(resolveAssignment(i, H(10)).ok).toBe(false); // boxes 4 y 5 libres, pero cupo 3
  });

  it('franja con capacidad 3 y 2 turnos: hay lugar', () => {
    const i = input({
      config: cfg({ boxesCount: 5 }),
      dayWindows: [{ startMin: H(9), endMin: H(18), capacity: 3 }],
      occupied: [occ(H(10), 60, { room: 1 }), occ(H(10), 60, { room: 2 })],
    });
    expect(resolveAssignment(i, H(10)).ok).toBe(true);
  });

  it('mañana 3 / tarde 4: cada franja aplica su cupo', () => {
    const morning3 = Array.from({ length: 3 }, (_, k) => occ(H(10), 60, { room: k + 1 }));
    const afternoon3 = Array.from({ length: 3 }, (_, k) => occ(H(15), 60, { room: k + 1 }));
    const i = input({
      config: cfg({ boxesCount: 5 }),
      dayWindows: [
        { startMin: H(9), endMin: H(13), capacity: 3 },
        { startMin: H(13), endMin: H(18), capacity: 4 },
      ],
      occupied: [...morning3, ...afternoon3],
    });
    expect(resolveAssignment(i, H(10)).ok).toBe(false); // mañana: 3 ocupa el cupo 3
    expect(resolveAssignment(i, H(15)).ok).toBe(true); // tarde: 3 < cupo 4
  });

  it('el cupo de la franja cuenta TODOS los servicios (clínico-wide)', () => {
    const i = input({
      config: cfg({ boxesCount: 5 }),
      dayWindows: [{ startMin: H(9), endMin: H(18), capacity: 1 }],
      occupied: [occ(H(10), 60, { room: 1, treatmentId: T2 })],
    });
    expect(resolveAssignment(i, H(10)).ok).toBe(false); // otro servicio ya llenó el cupo 1
  });

  it('el cupo usa solapamiento REAL (el buffer no infla el conteo de la franja)', () => {
    const i = input({
      config: cfg({ boxesCount: 5, bufferMinutes: 30 }),
      dayWindows: [{ startMin: H(9), endMin: H(18), capacity: 1 }],
      occupied: [occ(H(10), 60, { room: 1 })], // 10:00-11:00
    });
    // 11:00-12:00 no se solapa realmente con 10:00-11:00 → cupo libre (aunque el
    // buffer haga que la camilla 1 siga "ocupada"): usa otra camilla y entra.
    expect(resolveAssignment(i, H(11)).ok).toBe(true);
  });

  it('capacity null → sin tope de franja (lo limitan los boxes)', () => {
    const i = input({
      config: cfg({ boxesCount: 2 }),
      dayWindows: [{ startMin: H(9), endMin: H(18) }], // sin capacity
      occupied: [occ(H(10), 60, { room: 1 }), occ(H(10), 60, { room: 2 })],
    });
    expect(resolveAssignment(i, H(10)).ok).toBe(false); // 2 boxes ocupados = tope por boxes
  });
});

// ── B · Tope por APARATO propio (max_concurrent) ─────────────────────────────

describe('Motor · max_concurrent (aparato/equipo propio)', () => {
  it('cap 2 con 3 camillas: el 3° en paralelo NO se da (aunque sobre camilla)', () => {
    const i = input({
      maxConcurrent: 2,
      occupied: [
        occ(H(10), 60, { room: 1, treatmentId: T, serviceUnitIndex: 1 }),
        occ(H(10), 60, { room: 2, treatmentId: T, serviceUnitIndex: 2 }),
      ],
    });
    expect(resolveAssignment(i, H(10)).ok).toBe(false); // room 3 libre pero cap alcanzado
  });

  it('cap 2 con 1 turno del servicio: hay lugar y asigna el cupo libre más bajo', () => {
    const i = input({
      maxConcurrent: 2,
      occupied: [occ(H(10), 60, { room: 1, treatmentId: T, serviceUnitIndex: 1 })],
    });
    const r = resolveAssignment(i, H(10));
    expect(r.ok).toBe(true);
    expect(r.serviceUnitIndex).toBe(2);
  });

  it('el cupo cuenta SOLO el mismo servicio (otro servicio no consume el aparato)', () => {
    const i = input({
      maxConcurrent: 1,
      occupied: [occ(H(10), 60, { room: 1, treatmentId: T2, serviceUnitIndex: 1 })],
    });
    expect(resolveAssignment(i, H(10)).ok).toBe(true); // T2 no cuenta contra T
  });

  it('asigna el índice de cupo libre más bajo (rellena huecos)', () => {
    const i = input({
      maxConcurrent: 3,
      occupied: [occ(H(10), 60, { room: 1, treatmentId: T, serviceUnitIndex: 2 })],
    });
    expect(resolveAssignment(i, H(10)).serviceUnitIndex).toBe(1); // 1 está libre
  });

  it('turnos de staff (sin índice) igual cuentan para el tope por cantidad', () => {
    const i = input({
      maxConcurrent: 2,
      occupied: [
        occ(H(10), 60, { room: 1, treatmentId: T, serviceUnitIndex: null }),
        occ(H(10), 60, { room: 2, treatmentId: T, serviceUnitIndex: null }),
      ],
    });
    expect(resolveAssignment(i, H(10)).ok).toBe(false); // 2 solapados = cap
  });
});

// ── C · Modo PROFESIONAL (operatorRequired = true) ───────────────────────────

function profInput(over: Partial<AvailabilityInput> = {}): AvailabilityInput {
  const full = sched([H(9), H(18)]);
  return input({
    config: cfg({ operatorRequired: true }),
    eligibleEmployeeIds: ['A', 'B'],
    schedulesByEmployee: new Map([
      ['A', full],
      ['B', full],
    ]),
    ...over,
  });
}

describe('Motor · modo profesional: elegibilidad y asignación', () => {
  it('con operadores elegibles y agendados, asigna uno (el primero libre)', () => {
    const r = resolveAssignment(profInput(), H(10));
    expect(r.ok).toBe(true);
    expect(['A', 'B']).toContain(r.employeeId);
  });

  it('sin operadores elegibles → no hay turno', () => {
    const i = profInput({ eligibleEmployeeIds: [], schedulesByEmployee: new Map() });
    expect(resolveAssignment(i, H(10)).ok).toBe(false);
  });

  it('elegible pero sin horario agendado ese día → no hay turno', () => {
    const i = profInput({
      eligibleEmployeeIds: ['A'],
      schedulesByEmployee: new Map([['A', sched()]]), // sin ventanas
    });
    expect(resolveAssignment(i, H(10)).ok).toBe(false);
  });

  it('operador de franco (off) se excluye', () => {
    const i = profInput({
      eligibleEmployeeIds: ['A'],
      schedulesByEmployee: new Map([['A', sched([H(9), H(18)])]]),
      employeesOff: new Set(['A']),
    });
    expect(resolveAssignment(i, H(10)).ok).toBe(false);
  });
});

describe('Motor · peluquería: elegir profesional específico sin choques', () => {
  it('filtro por stylist B → asigna B', () => {
    const r = resolveAssignment(profInput({ employeeFilter: 'B' }), H(10));
    expect(r.ok).toBe(true);
    expect(r.employeeId).toBe('B');
  });

  it('si B está ocupado, el turno con B NO se da (aunque A esté libre)', () => {
    const i = profInput({
      employeeFilter: 'B',
      occupied: [occ(H(10), 60, { room: 1, employeeId: 'B' })],
    });
    expect(resolveAssignment(i, H(10)).ok).toBe(false);
  });

  it('sin filtro: si A está ocupado, cae en B (no se pierde el turno)', () => {
    const i = profInput({ occupied: [occ(H(10), 60, { room: 1, employeeId: 'A' })] });
    const r = resolveAssignment(i, H(10));
    expect(r.ok).toBe(true);
    expect(r.employeeId).toBe('B');
  });

  it('un profesional NO se agenda dos veces a la misma hora', () => {
    // Solo A elegible, A ocupado 10-11 → 10:00 no disponible
    const i = profInput({
      eligibleEmployeeIds: ['A'],
      schedulesByEmployee: new Map([['A', sched([H(9), H(18)])]]),
      occupied: [occ(H(10), 60, { room: 1, employeeId: 'A' })],
    });
    expect(resolveAssignment(i, H(10)).ok).toBe(false);
    // a las 11 (libre) sí
    expect(resolveAssignment(i, H(11)).employeeId).toBe('A');
  });
});

describe('Motor · profesional: horarios partidos del staff', () => {
  it('A trabaja mañana y B tarde: cada horario cae en quien corresponde', () => {
    const i = profInput({
      schedulesByEmployee: new Map([
        ['A', sched([H(9), H(13)])],
        ['B', sched([H(13), H(18)])],
      ]),
    });
    expect(resolveAssignment(i, H(10)).employeeId).toBe('A');
    expect(resolveAssignment(i, H(15)).employeeId).toBe('B');
    // 12:30 (dur 60 → 13:30) no entra en la ventana de A (termina 13) ni de B (empieza 13)
    expect(resolveAssignment(i, H(12, 30)).ok).toBe(false);
  });
});

describe('Motor · profesional + camilla ambos requeridos', () => {
  it('operador libre pero sin camilla → no hay turno', () => {
    const i = profInput({
      config: cfg({ operatorRequired: true, boxesCount: 1 }),
      occupied: [occ(H(10), 60, { room: 1, treatmentId: T2 })], // única camilla ocupada por otro servicio
    });
    expect(resolveAssignment(i, H(10)).ok).toBe(false);
  });
});

// ── D · Horario de la clínica / ventanas / duración ──────────────────────────

describe('Motor · horario de atención y duración', () => {
  it('turnos partidos: hay slots en ambas franjas, ninguno en el hueco', () => {
    const slots = computeSlots(
      input({
        dayWindows: [
          { startMin: H(9), endMin: H(12) },
          { startMin: H(16), endMin: H(20) },
        ],
      }),
    );
    expect(slots).toContain('09:00');
    expect(slots).toContain('16:00');
    expect(slots).not.toContain('13:00'); // en el hueco
    expect(slots).not.toContain('12:00'); // 12-13 se sale de la franja mañana
  });

  it('la duración debe entrar entera en una franja (no cruza el hueco)', () => {
    const slots = computeSlots(
      input({
        durationMinutes: 90,
        dayWindows: [{ startMin: H(9), endMin: H(12) }],
      }),
    );
    // dur 90 en ventana 9-12: 10:30-12:00 es el último; 11:00 (→12:30) se saldría
    expect(slots).toEqual(['09:00', '09:30', '10:00', '10:30']);
  });

  it('día cerrado (sin ventanas) → sin turnos', () => {
    expect(computeSlots(input({ dayWindows: [] }))).toEqual([]);
  });

  it('servicio más largo que la ventana → sin turnos', () => {
    const slots = computeSlots(
      input({ durationMinutes: 240, dayWindows: [{ startMin: H(9), endMin: H(12) }] }),
    );
    expect(slots).toEqual([]);
  });
});

// ── E · Antelación mínima e intervalo ────────────────────────────────────────

describe('Motor · antelación mínima e intervalo de slots', () => {
  it('minNoticeHours=2 filtra los slots demasiado próximos', () => {
    const i = input({
      config: cfg({ minNoticeHours: 2 }),
      now: localInstant(DATE, H(9)), // "ahora" son las 9
    });
    expect(resolveAssignment(i, H(10)).ok).toBe(false); // 10:00 < 9+2h
    expect(resolveAssignment(i, H(11)).ok).toBe(true); // 11:00 = límite exacto
  });

  it('intervalo 15 ofrece el doble de granularidad que 30', () => {
    const s15 = computeSlots(input({ config: cfg({ slotIntervalMinutes: 15 }) }));
    const s30 = computeSlots(input({ config: cfg({ slotIntervalMinutes: 30 }) }));
    expect(s15).toContain('09:15');
    expect(s30).not.toContain('09:15');
    expect(s15.length).toBeGreaterThan(s30.length);
  });
});

// ── F · TODO junto: profesional + camillas + aparato ─────────────────────────

describe('Motor · combinación completa (todo junto)', () => {
  const combo = (over: Partial<AvailabilityInput> = {}) =>
    input({
      config: cfg({ operatorRequired: true, boxesCount: 3 }),
      allowedRooms: [1, 2, 3],
      maxConcurrent: 2,
      eligibleEmployeeIds: ['A', 'B'],
      schedulesByEmployee: new Map([
        ['A', sched([H(9), H(18)])],
        ['B', sched([H(9), H(18)])],
      ]),
      ...over,
    });

  it('con un turno del servicio (A, cupo 1): el 2° va a B con cupo 2', () => {
    const r = resolveAssignment(
      combo({ occupied: [occ(H(10), 60, { room: 1, employeeId: 'A', treatmentId: T, serviceUnitIndex: 1 })] }),
      H(10),
    );
    expect(r.ok).toBe(true);
    expect(r.employeeId).toBe('B');
    expect(r.serviceUnitIndex).toBe(2);
    expect(r.room).toBe(2);
  });

  it('el aparato es el cuello de botella: con cap 2 alcanzado, no hay turno aunque sobren camilla y operador', () => {
    const i = combo({
      maxConcurrent: 2,
      eligibleEmployeeIds: ['A', 'B', 'C'],
      schedulesByEmployee: new Map([
        ['A', sched([H(9), H(18)])],
        ['B', sched([H(9), H(18)])],
        ['C', sched([H(9), H(18)])],
      ]),
      occupied: [
        occ(H(10), 60, { room: 1, employeeId: 'A', treatmentId: T, serviceUnitIndex: 1 }),
        occ(H(10), 60, { room: 2, employeeId: 'B', treatmentId: T, serviceUnitIndex: 2 }),
      ],
    });
    // room 3 libre, C libre, pero cap 2 → NO
    expect(resolveAssignment(i, H(10)).ok).toBe(false);
  });

  it('los operadores son el cuello de botella: 2 camillas y aparato libre, pero un solo operador ocupado', () => {
    const i = combo({
      maxConcurrent: null,
      eligibleEmployeeIds: ['A'],
      schedulesByEmployee: new Map([['A', sched([H(9), H(18)])]]),
      occupied: [occ(H(10), 60, { room: 1, employeeId: 'A', treatmentId: T })],
    });
    expect(resolveAssignment(i, H(10)).ok).toBe(false); // único operador ocupado
  });
});

// ── G · Invariantes: el motor NO sobre-asigna (no perjudica a la clínica) ─────

describe('Motor · invariantes anti-sobreasignación', () => {
  it('nunca asigna una camilla ya ocupada', () => {
    const i = input({ occupied: [occ(H(10), 60, { room: 1 }), occ(H(10), 60, { room: 2 })] });
    const r = resolveAssignment(i, H(10));
    expect(r.ok).toBe(true);
    expect([1, 2]).not.toContain(r.room); // debe ser la 3
    expect(r.room).toBe(3);
  });

  it('nunca supera el tope del aparato (no aparece un 3° cupo con cap 2)', () => {
    // Saturamos: 2 turnos del servicio en paralelo, cap 2 → cualquier 3° NO
    const i = input({
      maxConcurrent: 2,
      config: cfg({ boxesCount: 5 }), // muchas camillas: el límite debe ser el aparato
      occupied: [
        occ(H(10), 60, { room: 1, treatmentId: T, serviceUnitIndex: 1 }),
        occ(H(10), 60, { room: 2, treatmentId: T, serviceUnitIndex: 2 }),
      ],
    });
    expect(resolveAssignment(i, H(10)).ok).toBe(false);
  });

  it('nunca agenda al mismo profesional en dos turnos solapados', () => {
    const i = profInput({
      eligibleEmployeeIds: ['A'],
      schedulesByEmployee: new Map([['A', sched([H(9), H(18)])]]),
      occupied: [occ(H(10, 30), 60, { room: 1, employeeId: 'A' })], // A ocupado 10:30-11:30
    });
    // slot 10:00 (10-11) se solapa con 10:30-11:30 → A ocupado → NO
    expect(resolveAssignment(i, H(10)).ok).toBe(false);
  });
});
