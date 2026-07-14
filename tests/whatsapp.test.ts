import { describe, expect, it } from 'vitest';
import { normalizePhoneForWhatsApp } from '../src/lib/phone.js';
import {
  buildReminderRequestBody,
  decodeButtonPayload,
  encodeButtonPayload,
  isPermanentErrorCode,
  resolveTemplate,
  REMINDER_TEMPLATES,
} from '../src/lib/whatsapp.js';

describe('normalizePhoneForWhatsApp', () => {
  // La Cloud API usa el formato argentino SIN el 9 de celular (a diferencia de
  // wa.me en el frontend): 54 + área + abonado.
  it('agrega 54 a un número argentino pelado, sin el 9', () => {
    expect(normalizePhoneForWhatsApp('11 2345-6789')).toBe('541123456789');
  });

  it('quita el 9 a un número guardado como +54 9', () => {
    expect(normalizePhoneForWhatsApp('+54 9 11 2345-6789')).toBe('541123456789');
  });

  it('quita el 0 troncal', () => {
    expect(normalizePhoneForWhatsApp('0351 230-7845')).toBe('543512307845');
  });

  it('quita el 15 legacy en el área 11', () => {
    expect(normalizePhoneForWhatsApp('011 15-2345-6789')).toBe('541123456789');
  });

  it('quita el prefijo internacional 00', () => {
    expect(normalizePhoneForWhatsApp('0054 9 11 2345 6789')).toBe('541123456789');
  });

  it('devuelve null para basura o vacío', () => {
    expect(normalizePhoneForWhatsApp('sin teléfono')).toBeNull();
    expect(normalizePhoneForWhatsApp('')).toBeNull();
    expect(normalizePhoneForWhatsApp(null)).toBeNull();
    expect(normalizePhoneForWhatsApp('123')).toBeNull();
  });

  it('respeta otros códigos de país sin lógica argentina', () => {
    expect(normalizePhoneForWhatsApp('099 123 456', '598')).toBe('59899123456');
  });
});

describe('button payload codec', () => {
  const payload = {
    tenantSchema: 'tenant_demo',
    appointmentId: '3f1c2b6a-0000-4000-8000-000000000001',
    reply: 'yes' as const,
  };

  it('codifica y decodifica ida y vuelta', () => {
    expect(decodeButtonPayload(encodeButtonPayload(payload))).toEqual(payload);
  });

  it('rechaza payloads malformados o con reply inválido', () => {
    expect(decodeButtonPayload('no es json')).toBeNull();
    expect(decodeButtonPayload('{"t":"x"}')).toBeNull();
    expect(decodeButtonPayload('{"t":"x","a":"y","r":"maybe"}')).toBeNull();
    expect(decodeButtonPayload('[1,2]')).toBeNull();
  });
});

describe('buildReminderRequestBody', () => {
  const data = {
    patientName: 'Ana',
    clinicName: 'Estética Luna',
    when: new Date('2026-07-10T14:30:00.000Z'), // 11:30 hora Argentina
    treatmentName: 'Limpieza facial',
  };

  it('arma la plantilla con las 5 variables y los 2 botones con payload', () => {
    const body = buildReminderRequestBody('5491123456789', REMINDER_TEMPLATES.casual!, data, {
      yes: 'PAYLOAD_YES',
      no: 'PAYLOAD_NO',
    });

    expect(body.to).toBe('5491123456789');
    expect(body.type).toBe('template');
    const template = body.template as {
      name: string;
      components: { type: string; parameters: { type: string; text?: string; payload?: string }[] }[];
    };
    expect(template.name).toBe('reminder_casual');

    const bodyParams = template.components[0]!.parameters.map((p) => p.text);
    expect(bodyParams[0]).toBe('Ana');
    expect(bodyParams[1]).toBe('Limpieza facial');
    expect(bodyParams[3]).toBe('11:30'); // hora Argentina, no UTC
    expect(bodyParams[4]).toBe('Estética Luna');

    expect(template.components[1]!.parameters[0]!.payload).toBe('PAYLOAD_YES');
    expect(template.components[2]!.parameters[0]!.payload).toBe('PAYLOAD_NO');
  });

  it('usa fallbacks cuando faltan tratamiento y nombre de clínica', () => {
    const body = buildReminderRequestBody(
      '5491123456789',
      REMINDER_TEMPLATES.casual!,
      { ...data, treatmentName: null, clinicName: '' },
      { yes: 'y', no: 'n' },
    );
    const params = (body.template as { components: { parameters: { text?: string }[] }[] })
      .components[0]!.parameters;
    expect(params[1]!.text).toBe('tu sesión');
    expect(params[4]!.text).toBe('nuestro consultorio');
  });

  it('agrega el teléfono de contacto como 6ª variable en la plantilla formal', () => {
    const body = buildReminderRequestBody(
      '5491123456789',
      REMINDER_TEMPLATES.formal!,
      { ...data, contactPhone: '+54 351 123-4567' },
      { yes: 'y', no: 'n' },
    );
    const template = body.template as {
      name: string;
      components: { parameters: { text?: string }[] }[];
    };
    expect(template.name).toBe('reminder_formal');
    const bodyParams = template.components[0]!.parameters.map((p) => p.text);
    expect(bodyParams).toHaveLength(6);
    expect(bodyParams[5]).toBe('+54 351 123-4567');
  });

  it('agrega hora límite (6ª) y teléfono (7ª) en la plantilla con política de cancelación', () => {
    const body = buildReminderRequestBody(
      '5491123456789',
      REMINDER_TEMPLATES.formal_cancellation!,
      { ...data, cancellationCutoff: '18', contactPhone: '+54 351 123-4567' },
      { yes: 'y', no: 'n' },
    );
    const template = body.template as {
      name: string;
      components: { parameters: { text?: string }[] }[];
    };
    expect(template.name).toBe('reminder_cancelacion_v2');
    const bodyParams = template.components[0]!.parameters.map((p) => p.text);
    expect(bodyParams).toHaveLength(7);
    expect(bodyParams[5]).toBe('18');
    expect(bodyParams[6]).toBe('+54 351 123-4567');
  });

  it('usa la hora límite por defecto (20) si la plantilla la requiere y no se pasó', () => {
    const body = buildReminderRequestBody(
      '5491123456789',
      REMINDER_TEMPLATES.formal_cancellation!,
      { ...data, cancellationCutoff: null, contactPhone: '+54 351 123-4567' },
      { yes: 'y', no: 'n' },
    );
    const params = (body.template as { components: { parameters: { text?: string }[] }[] })
      .components[0]!.parameters;
    expect(params).toHaveLength(7);
    expect(params[5]!.text).toBe('20');
  });
});

describe('template registry y errores', () => {
  it('resuelve la plantilla por key con fallback al default', () => {
    expect(resolveTemplate('formal').metaName).toBe('reminder_formal');
    expect(resolveTemplate('inexistente').key).toBe('casual');
    expect(resolveTemplate(undefined).key).toBe('casual');
  });

  it('clasifica códigos permanentes vs transitorios', () => {
    expect(isPermanentErrorCode(131026)).toBe(true); // sin WhatsApp
    expect(isPermanentErrorCode(132001)).toBe(true); // plantilla inexistente
    expect(isPermanentErrorCode(130429)).toBe(false); // rate limit → reintenta
    expect(isPermanentErrorCode(undefined)).toBe(false);
  });
});
