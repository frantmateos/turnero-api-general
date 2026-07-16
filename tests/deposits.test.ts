import { describe, expect, it } from 'vitest';
import { computeDeposit, parsePolicy, type DepositPolicy } from '../src/modules/deposits/service.js';
import { encryptSecret, decryptSecret } from '../src/lib/crypto.js';

function policy(over: Partial<DepositPolicy> = {}): DepositPolicy {
  return {
    enabled: true,
    mode: 'fixed',
    amount: 5000,
    percent: 30,
    expiryMinutes: 1440,
    cancellationHours: 24,
    clinicName: '',
    ...over,
  };
}

describe('computeDeposit', () => {
  it('devuelve el monto fijo de la política', () => {
    expect(computeDeposit(policy({ mode: 'fixed', amount: 5000 }), {
      price: '20000',
      treatmentDepositMode: null,
      treatmentDepositValue: null,
    })).toBe(5000);
  });

  it('calcula el porcentaje del precio', () => {
    expect(computeDeposit(policy({ mode: 'percent', percent: 30 }), {
      price: '20000',
      treatmentDepositMode: null,
      treatmentDepositValue: null,
    })).toBe(6000);
  });

  it('cobra el 100% en modo full', () => {
    expect(computeDeposit(policy({ mode: 'full' }), {
      price: '15000',
      treatmentDepositMode: null,
      treatmentDepositValue: null,
    })).toBe(15000);
  });

  it('nunca supera el precio del turno', () => {
    expect(computeDeposit(policy({ mode: 'fixed', amount: 99999 }), {
      price: '15000',
      treatmentDepositMode: null,
      treatmentDepositValue: null,
    })).toBe(15000);
  });

  it('devuelve null si la política está deshabilitada', () => {
    expect(computeDeposit(policy({ enabled: false }), {
      price: '20000',
      treatmentDepositMode: null,
      treatmentDepositValue: null,
    })).toBeNull();
  });

  it('el override por tratamiento pisa la política global (incluso deshabilitada)', () => {
    expect(computeDeposit(policy({ enabled: false }), {
      price: '20000',
      treatmentDepositMode: 'percent',
      treatmentDepositValue: '50',
    })).toBe(10000);
  });

  it('devuelve null si percent no tiene precio', () => {
    expect(computeDeposit(policy({ mode: 'percent', percent: 30 }), {
      price: null,
      treatmentDepositMode: null,
      treatmentDepositValue: null,
    })).toBeNull();
  });
});

describe('parsePolicy', () => {
  it('coerce las settings KV a la política tipada', () => {
    const p = parsePolicy({
      deposit_enabled: 'true',
      deposit_mode: 'percent',
      deposit_amount: '5000',
      deposit_percent: '40',
      deposit_cancellation_hours: '48',
      clinic_name: 'Estética X',
    });
    expect(p.enabled).toBe(true);
    expect(p.mode).toBe('percent');
    expect(p.percent).toBe(40);
    expect(p.cancellationHours).toBe(48);
    expect(p.clinicName).toBe('Estética X');
  });

  it('default: deshabilitada y modo fixed', () => {
    const p = parsePolicy({});
    expect(p.enabled).toBe(false);
    expect(p.mode).toBe('fixed');
  });
});

describe('crypto (AES-256-GCM)', () => {
  it('round-trip: descifra lo que cifró', () => {
    const secret = 'APP_USR-1234567890-token-secreto';
    expect(decryptSecret(encryptSecret(secret))).toBe(secret);
  });

  it('cada cifrado usa un IV distinto (no determinístico)', () => {
    expect(encryptSecret('x')).not.toBe(encryptSecret('x'));
  });

  it('falla al descifrar un payload manipulado', () => {
    const enc = encryptSecret('secreto');
    const tampered = enc.slice(0, -4) + 'AAAA';
    expect(() => decryptSecret(tampered)).toThrow();
  });
});
