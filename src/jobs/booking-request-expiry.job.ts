import { eq } from 'drizzle-orm';
import { db, getTenantPool } from '../db/index.js';
import { tenants } from '../db/global/schema.js';
import { sendBookingExpiredEmail } from '../lib/email.js';
import { moduleLogger } from '../lib/logger.js';

const log = moduleLogger('booking-request-expiry');
const TENANT_CONCURRENCY = 8;
const DEFAULT_EXPIRY_HOURS = 48;

interface ExpiringRequest {
  id: string;
  email: string | null;
  firstName: string | null;
  datetime: string; // ISO UTC
  durationMinutes: number;
  treatmentName: string | null;
}

// Job: da de baja solicitudes de auto-reserva pendientes que no se aprobaron a
// tiempo (más viejas que el límite configurado, o cuyo turno ya pasó). Libera el
// slot (attendance='absent', booking_status='rejected') y avisa a la paciente.
export async function runBookingRequestExpiry(): Promise<void> {
  const activeTenants = await db
    .select({ schemaName: tenants.schemaName })
    .from(tenants)
    .where(eq(tenants.active, true));

  let total = 0;
  for (let i = 0; i < activeTenants.length; i += TENANT_CONCURRENCY) {
    const batch = activeTenants.slice(i, i + TENANT_CONCURRENCY);
    const results = await Promise.allSettled(batch.map((t) => processTenant(t.schemaName)));
    results.forEach((r, idx) => {
      if (r.status === 'fulfilled') total += r.value;
      else log.error({ err: r.reason, schema: batch[idx]?.schemaName }, 'Error expirando solicitudes');
    });
  }
  if (total > 0) log.info({ expired: total }, 'Solicitudes vencidas dadas de baja');
}

async function processTenant(schemaName: string): Promise<number> {
  const { client } = getTenantPool(schemaName);

  const [settingRow] = await client<{ value: string }[]>`
    SELECT value FROM settings WHERE key = 'booking_pending_expiry_hours' LIMIT 1
  `;
  const expiryHours = settingRow ? Number.parseInt(settingRow.value, 10) : DEFAULT_EXPIRY_HOURS;
  const hours = Number.isFinite(expiryHours) ? expiryHours : DEFAULT_EXPIRY_HOURS;

  const [clinicRow] = await client<{ value: string }[]>`
    SELECT value FROM settings WHERE key = 'clinic_name' LIMIT 1
  `;
  const clinicName = clinicRow?.value || 'Consultorio';

  const rows = await client<ExpiringRequest[]>`
    SELECT a.id,
           c.email,
           c.first_name AS "firstName",
           to_char(a.datetime AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS datetime,
           a.duration_minutes AS "durationMinutes",
           t.name AS "treatmentName"
    FROM appointments a
    LEFT JOIN clients c ON c.id = a.client_id
    LEFT JOIN treatments t ON t.id = a.treatment_id
    WHERE a.source = 'self_booking'
      AND a.booking_status = 'pending'
      AND (a.created_at < now() - make_interval(hours => ${hours}) OR a.datetime < now())
  `;
  if (rows.length === 0) return 0;

  const ids = rows.map((r) => r.id);
  await client`
    UPDATE appointments SET attendance = 'absent', booking_status = 'rejected'
    WHERE id = ANY(${ids})
  `;

  await Promise.allSettled(
    rows
      .filter((r) => r.email)
      .map((r) =>
        sendBookingExpiredEmail(r.email!, {
          patientName: r.firstName ?? 'Hola',
          clinicName,
          when: new Date(r.datetime),
          treatmentName: r.treatmentName,
          durationMinutes: r.durationMinutes,
        }),
      ),
  );

  log.info({ schema: schemaName, expired: rows.length }, 'Solicitudes vencidas');
  return rows.length;
}
