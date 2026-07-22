// Datos ficticios para VER los indicadores visuales de seña en la agenda.
// Crea ~6 turnos en una fecha fija (hoy + 2 días) cubriendo todos los estados de
// seña. Idempotente: borra los turnos demo previos (notes 'DEMO_SENA…') antes de
// recrearlos. Uso:  pnpm exec tsx scripts/seed-senas-demo.ts [tenantId]
import { and, eq, inArray, like } from 'drizzle-orm';
import { db as globalDb, getTenantDb, closeAll } from '../src/db/index.js';
import { tenants } from '../src/db/global/schema.js';
import { schemaNameFor } from '../src/lib/tenant-provisioning.js';
import {
  appointmentDeposits,
  appointmentPayments,
  appointments,
  clients,
  treatments,
} from '../src/db/tenant/schema.js';

const TENANT_ID = process.argv[2] ?? '92ac2c4a-f74a-4265-9f19-2cbcc781a347';
const DEPOSIT = '4500.00';
const PRICE = '15000.00';

// Cada fila = un turno demo con su estado de seña (y el pago/asistencia que lo
// acompaña, para ver también la franja izquierda junto al badge).
const DEMO = [
  { h: 9, label: 'sin seña', depositStatus: 'none', deposit: null, attendance: 'expected', paymentStatus: 'unpaid', amountPaid: '0.00', payment: false },
  { h: 10, label: 'seña pendiente', depositStatus: 'pending', deposit: 'pending', attendance: 'expected', paymentStatus: 'unpaid', amountPaid: '0.00', payment: false },
  { h: 11, label: 'seña cobrada', depositStatus: 'paid', deposit: 'approved', attendance: 'expected', paymentStatus: 'partial', amountPaid: DEPOSIT, payment: true },
  { h: 12, label: 'seña vencida', depositStatus: 'expired', deposit: 'expired', attendance: 'expected', paymentStatus: 'unpaid', amountPaid: '0.00', payment: false },
  { h: 13, label: 'seña reembolsada', depositStatus: 'refunded', deposit: 'refunded', attendance: 'expected', paymentStatus: 'unpaid', amountPaid: '0.00', payment: false },
  { h: 14, label: 'seña cobrada · presente · pago total', depositStatus: 'paid', deposit: 'approved', attendance: 'present', paymentStatus: 'paid', amountPaid: PRICE, payment: true },
] as const;

function dateInDays(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}

async function findOrCreateTreatment(tdb: ReturnType<typeof getTenantDb>): Promise<string> {
  const [existing] = await tdb
    .select({ id: treatments.id })
    .from(treatments)
    .where(eq(treatments.name, 'Demo seña'))
    .limit(1);
  if (existing) return existing.id;
  const [created] = await tdb
    .insert(treatments)
    .values({ name: 'Demo seña', durationMinutes: 45, price: PRICE })
    .returning({ id: treatments.id });
  return created!.id;
}

async function findOrCreateClient(tdb: ReturnType<typeof getTenantDb>): Promise<string> {
  const [existing] = await tdb
    .select({ id: clients.id })
    .from(clients)
    .where(eq(clients.firstName, 'Demo'))
    .limit(1);
  if (existing) return existing.id;
  const [created] = await tdb
    .insert(clients)
    .values({ firstName: 'Demo', lastName: 'Paciente' })
    .returning({ id: clients.id });
  return created!.id;
}

async function main() {
  const [tenant] = await globalDb
    .select({ slug: tenants.slug })
    .from(tenants)
    .where(eq(tenants.id, TENANT_ID))
    .limit(1);
  if (!tenant) throw new Error(`Tenant no encontrado: ${TENANT_ID}`);

  const schemaName = schemaNameFor(tenant.slug);
  const tdb = getTenantDb(schemaName);

  // 1) Limpiar la demo previa (los payments no cascadean → borrarlos primero).
  const prev = await tdb
    .select({ id: appointments.id })
    .from(appointments)
    .where(like(appointments.notes, 'DEMO_SENA%'));
  const prevIds = prev.map((r) => r.id);
  if (prevIds.length) {
    await tdb.delete(appointmentPayments).where(inArray(appointmentPayments.appointmentId, prevIds));
    await tdb.delete(appointments).where(inArray(appointments.id, prevIds)); // deposits cascadean
  }

  const [treatmentId, clientId] = await Promise.all([
    findOrCreateTreatment(tdb),
    findOrCreateClient(tdb),
  ]);

  const date = dateInDays(2);

  // 2) Crear los turnos demo (mismo box, 1h de separación → sin solapamiento).
  for (const row of DEMO) {
    const hh = String(row.h).padStart(2, '0');
    const datetime = new Date(`${date}T${hh}:00:00-03:00`);
    const [appt] = await tdb
      .insert(appointments)
      .values({
        clientId,
        treatmentId,
        room: 1,
        datetime,
        durationMinutes: 45,
        price: PRICE,
        attendance: row.attendance,
        paymentStatus: row.paymentStatus,
        amountPaid: row.amountPaid,
        depositStatus: row.depositStatus,
        depositAmount: row.deposit ? DEPOSIT : null,
        notes: `DEMO_SENA · ${row.label}`,
      })
      .returning({ id: appointments.id });

    if (row.deposit) {
      await tdb.insert(appointmentDeposits).values({
        appointmentId: appt!.id,
        provider: 'mercadopago',
        amount: DEPOSIT,
        status: row.deposit,
        ...(row.deposit === 'approved' ? { mpPaymentId: 'demo', paidAt: new Date() } : {}),
        ...(row.deposit === 'refunded' ? { refundedAt: new Date(), refundAmount: DEPOSIT } : {}),
      });
    }
    if (row.payment) {
      await tdb.insert(appointmentPayments).values({
        appointmentId: appt!.id,
        amount: DEPOSIT,
        method: 'mercadopago',
        notes: 'Seña',
      });
    }
  }

  console.log(`OK → ${DEMO.length} turnos demo en ${schemaName}, fecha ${date} (09:00–14:00, box 1).`);
  console.log('Abrí la agenda de esa fecha para ver los indicadores de seña.');
}

main()
  .then(() => closeAll())
  .catch(async (e) => {
    console.error(e);
    await closeAll();
    process.exit(1);
  });
