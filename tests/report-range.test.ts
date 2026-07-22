import { describe, expect, it } from 'vitest';
import { previousRange } from '../src/lib/date-range.js';

describe('previousRange', () => {
  it('devuelve el período inmediatamente anterior del mismo largo', () => {
    // 30 días (inclusive): 2026-06-22 … 2026-07-21 → 2026-05-23 … 2026-06-21
    expect(previousRange('2026-06-22', '2026-07-21')).toEqual({
      from: '2026-05-23',
      to: '2026-06-21',
    });
  });

  it('un solo día se compara contra el día anterior', () => {
    expect(previousRange('2026-07-21', '2026-07-21')).toEqual({
      from: '2026-07-20',
      to: '2026-07-20',
    });
  });

  it('el período previo termina justo antes del actual (sin solaparse)', () => {
    const { to } = previousRange('2026-03-01', '2026-03-07');
    expect(to).toBe('2026-02-28');
  });
});
