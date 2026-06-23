import { eq } from 'drizzle-orm';
import { closeAll, db, getTenantDb, tenantSchema } from './index.js';
import { users } from './global/schema.js';
import { hashPassword } from '../lib/auth.js';
import { createTenantSchema, schemaNameFor } from '../lib/tenant-provisioning.js';

// Massive seed for the `demo` tenant: generates ~4 months of history to see the system
// "as if it has been running for months". RESETS transactional data and regenerates.
// Idempotent: each run produces the same dataset (PRNG with seed).
//
// Usage: pnpm db:seed-bulk

const {
  employees,
  treatments,
  clients,
  packages,
  packageTreatments,
  products,
  appointments,
  appointmentPayments,
  productSales,
  salePayments,
  cashRegisters,
  cashExpenses,
  settings,
} = tenantSchema;

const SLUG = 'demo';
const OWNER_EMAIL = 'admin@demo.com';
const HISTORY_DAYS = 120;

// ---- Deterministic PRNG (mulberry32) for reproducible dataset ----
let _seed = 0x9e3779b9;
function rng(): number {
  _seed |= 0;
  _seed = (_seed + 0x6d2b79f5) | 0;
  let t = Math.imul(_seed ^ (_seed >>> 15), 1 | _seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const randInt = (a: number, b: number): number => a + Math.floor(rng() * (b - a + 1));
const pick = <T>(arr: T[]): T => arr[Math.floor(rng() * arr.length)]!;
const chance = (p: number): boolean => rng() < p;
const money = (n: number): string => n.toFixed(2);

function pickMethod(): string {
  const r = rng();
  if (r < 0.45) return 'cash';
  if (r < 0.65) return 'debit';
  if (r < 0.78) return 'transfer';
  if (r < 0.9) return 'credit';
  return 'mercadopago';
}

function dayAt(daysAgo: number, hour: number, minute = 0): Date {
  const d = new Date();
  d.setDate(d.getDate() - daysAgo);
  d.setHours(hour, minute, 0, 0);
  return d;
}
function ymdLocal(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

const FIRST_NAMES = [
  'María', 'Lucía', 'Valentina', 'Camila', 'Florencia', 'Sofía', 'Martina', 'Julieta',
  'Agustina', 'Carla', 'Paula', 'Romina', 'Daniela', 'Gabriela', 'Micaela', 'Antonella',
  'Belén', 'Rocío', 'Brenda', 'Natalia', 'Carolina', 'Verónica', 'Andrea', 'Mariana',
  'Celeste', 'Noelia', 'Yamila', 'Cintia', 'Melina', 'Tamara', 'Aldana', 'Abril',
];
const LAST_NAMES = [
  'Fernández', 'Martínez', 'Sosa', 'Romero', 'Díaz', 'Gómez', 'Ruiz', 'López',
  'Pérez', 'García', 'Sánchez', 'Torres', 'Flores', 'Acosta', 'Benítez', 'Molina',
  'Silva', 'Rojas', 'Castro', 'Ortiz', 'Núñez', 'Vega', 'Herrera', 'Aguirre',
];

interface TreatmentSpec {
  name: string;
  durationMinutes: number;
  price: string;
  packageSessions?: number;
}
const TREATMENT_SPECS: TreatmentSpec[] = [
  { name: 'Drenaje linfático', durationMinutes: 60, price: '15000.00', packageSessions: 10 },
  { name: 'Masaje descontracturante', durationMinutes: 60, price: '12000.00' },
  { name: 'Radiofrecuencia facial', durationMinutes: 45, price: '18000.00', packageSessions: 6 },
  { name: 'Hidratación facial', durationMinutes: 60, price: '14000.00' },
  { name: 'Presoterapia', durationMinutes: 45, price: '10000.00', packageSessions: 8 },
  { name: 'Limpieza facial profunda', durationMinutes: 60, price: '13000.00' },
  { name: 'Depilación láser piernas', durationMinutes: 45, price: '20000.00', packageSessions: 8 },
  { name: 'Depilación láser axilas', durationMinutes: 20, price: '8000.00', packageSessions: 8 },
  { name: 'Peeling químico', durationMinutes: 45, price: '16000.00', packageSessions: 4 },
  { name: 'Maderoterapia', durationMinutes: 60, price: '13000.00', packageSessions: 10 },
  { name: 'Lifting de pestañas', durationMinutes: 60, price: '11000.00' },
  { name: 'Microblading', durationMinutes: 90, price: '25000.00' },
];

const PRODUCT_SPECS = [
  { name: 'Crema Reafirmante 200ml', brand: 'DermaLux', price: '8500.00' },
  { name: 'Aceite de masajes 500ml', brand: 'Relax', price: '6500.00' },
  { name: 'Suero vitamina C', brand: 'GlowSkin', price: '12000.00' },
  { name: 'Protector solar FPS50', brand: 'SunCare', price: '9500.00' },
  { name: 'Mascarilla de colágeno x5', brand: 'GlowSkin', price: '7000.00' },
  { name: 'Gel reductor 250ml', brand: 'BodyFit', price: '11000.00' },
  { name: 'Crema de manos 100ml', brand: 'DermaLux', price: '4500.00' },
  { name: 'Exfoliante corporal 300ml', brand: 'Relax', price: '7800.00' },
  { name: 'Sérum ácido hialurónico', brand: 'GlowSkin', price: '15500.00' },
  { name: 'Tónico facial 200ml', brand: 'PureSkin', price: '5500.00' },
];

const EMPLOYEE_SPECS = [
  { firstName: 'Laura', lastName: 'Gómez', shift: 'morning', color: '#7C3AED' },
  { firstName: 'Sofía', lastName: 'Ruiz', shift: 'afternoon', color: '#EC4899' },
  { firstName: 'Marina', lastName: 'López', shift: 'both', color: '#059669' },
  { firstName: 'Ana', lastName: 'Pérez', shift: 'morning', color: '#F59E0B' },
  { firstName: 'Carla', lastName: 'Torres', shift: 'afternoon', color: '#3B82F6' },
  { firstName: 'Julieta', lastName: 'Vega', shift: 'both', color: '#EF4444' },
];

const SETTINGS_DEFAULTS = [
  { key: 'boxes_count', value: '5', description: 'Cantidad de boxes/camillas activas' },
  { key: 'boxes_name_singular', value: 'Camilla', description: 'Nombre singular del box' },
  { key: 'boxes_name_plural', value: 'Camillas', description: 'Nombre plural' },
  { key: 'schedule_start', value: '08:00', description: 'Hora de apertura' },
  { key: 'schedule_end', value: '21:00', description: 'Hora de cierre' },
];

type Tdb = ReturnType<typeof getTenantDb>;

async function wipe(tdb: Tdb): Promise<void> {
  await tdb.delete(appointmentPayments);
  await tdb.delete(salePayments);
  await tdb.delete(cashExpenses);
  await tdb.delete(productSales);
  await tdb.delete(appointments);
  await tdb.delete(packages);
  await tdb.delete(cashRegisters);
  await tdb.delete(clients);
  await tdb.delete(products);
  await tdb.delete(treatments);
  await tdb.delete(employees);
}

async function main(): Promise<void> {
  console.log('Seed masivo del tenant demo (RESET + ~4 meses de historia)...');

  const tenant = await createTenantSchema({ slug: SLUG, name: 'Estética Demo', failIfExists: false });
  console.log(`Tenant: ${tenant.slug} (${tenant.schemaName})`);

  let [owner] = await db.select().from(users).where(eq(users.email, OWNER_EMAIL)).limit(1);
  if (!owner) {
    const passwordHash = await hashPassword('Admin1234!');
    [owner] = await db
      .insert(users)
      .values({
        tenantId: tenant.id,
        email: OWNER_EMAIL,
        passwordHash,
        role: 'owner',
        firstName: 'Admin',
        lastName: 'Demo',
        emailVerified: true,
      })
      .returning();
    console.log(`Owner creado: ${OWNER_EMAIL} / Admin1234!`);
  }
  const ownerId = owner!.id;

  const tdb = getTenantDb(schemaNameFor(SLUG));

  console.log('Limpiando datos previos...');
  await wipe(tdb);

  // ---- Catalog ----
  const empRows = await tdb.insert(employees).values(EMPLOYEE_SPECS).returning();
  const treatRows = await tdb
    .insert(treatments)
    .values(TREATMENT_SPECS.map(({ packageSessions: _s, ...t }) => t))
    .returning();
  const sessionsByName = new Map(
    TREATMENT_SPECS.filter((t) => t.packageSessions != null).map((t) => [t.name, t.packageSessions!]),
  );
  const prodRows = await tdb
    .insert(products)
    .values(PRODUCT_SPECS.map((p) => ({ ...p, stock: randInt(20, 150), minStock: 5 })))
    .returning();

  // ---- Clients (~80) ----
  const clientValues = Array.from({ length: 80 }, (_, i) => {
    const firstName = pick(FIRST_NAMES);
    const lastName = pick(LAST_NAMES);
    return {
      firstName,
      lastName,
      phone: `351${randInt(2000000, 7999999)}`,
      email: chance(0.5)
        ? `${firstName}.${lastName}${i}`.toLowerCase().normalize('NFD').replace(/[^a-z0-9.]/g, '') +
          '@example.com'
        : null,
    };
  });
  const clientRows = await tdb.insert(clients).values(clientValues).returning();
  console.log(
    `Catálogo: ${empRows.length} empleadas, ${treatRows.length} tratamientos, ${prodRows.length} productos, ${clientRows.length} clientes.`,
  );

  // ---- Packages for ~16 clients (single packable treatment) ----
  const treatsWithPackage = treatRows.filter((t) => sessionsByName.has(t.name));
  interface PkgState {
    id: string;
    clientId: string;
    treatmentIds: string[];
    total: number;
    used: number;
  }
  const pkgState: PkgState[] = [];
  const clientsWithPackage = [...clientRows].sort(() => rng() - 0.5).slice(0, 16);
  for (const cli of clientsWithPackage) {
    const treat = pick(treatsWithPackage);
    const total = sessionsByName.get(treat.name)!;
    const [row] = await tdb
      .insert(packages)
      .values({
        clientId: cli.id,
        name: `${treat.name} x${total} sesiones`,
        totalSessions: total,
        usedSessions: 0,
        totalPrice: money(Number(treat.price) * total),
        purchaseDate: ymdLocal(dayAt(randInt(60, 110), 10)),
      })
      .returning();
    await tdb
      .insert(packageTreatments)
      .values({ packageId: row!.id, treatmentId: treat.id });
    pkgState.push({ id: row!.id, clientId: cli.id, treatmentIds: [treat.id], total, used: 0 });
  }

  // ---- Day-by-day generation ----
  let totalAppts = 0;
  let totalPayments = 0;
  let totalSalesCount = 0;
  let totalRegisters = 0;

  for (let daysAgo = HISTORY_DAYS; daysAgo >= 1; daysAgo--) {
    const base = dayAt(daysAgo, 9);
    if (base.getDay() === 0) continue; // closed on Sundays

    const usedSlots = new Set<string>();
    const apptCount = randInt(5, 14);
    let cashForDay = 0;

    const apptSpecs: {
      value: typeof appointments.$inferInsert;
      payment?: { amount: string; method: string };
    }[] = [];

    for (let i = 0; i < apptCount; i++) {
      const hour = randInt(9, 19);
      const room = randInt(1, 5);
      const slot = `${room}-${hour}`;
      if (usedSlots.has(slot)) continue;
      usedSlots.add(slot);

      const treat = pick(treatRows);
      const emp = pick(empRows);
      const withClient = chance(0.9);
      const cli = withClient ? pick(clientRows) : null;
      const price = treat.price;
      const datetime = dayAt(daysAgo, hour, pick([0, 15, 30]));

      const present = chance(0.85);
      if (!present) {
        apptSpecs.push({
          value: {
            clientId: cli?.id ?? null,
            treatmentId: treat.id,
            employeeId: emp.id,
            room,
            datetime,
            durationMinutes: treat.durationMinutes,
            attendance: 'absent',
            paymentStatus: 'unpaid',
            amountPaid: '0',
            price,
          },
        });
        continue;
      }

      const pkg =
        cli && chance(0.5)
          ? pkgState.find(
              (p) =>
                p.clientId === cli.id && p.treatmentIds.includes(treat.id) && p.used < p.total,
            )
          : undefined;
      if (pkg) {
        pkg.used++;
        apptSpecs.push({
          value: {
            clientId: cli!.id,
            treatmentId: treat.id,
            employeeId: emp.id,
            room,
            datetime,
            durationMinutes: treat.durationMinutes,
            attendance: 'present',
            paymentStatus: 'covered_by_package',
            amountPaid: '0',
            price,
            packageId: pkg.id,
          },
        });
        continue;
      }

      const r = rng();
      const method = pickMethod();
      if (r < 0.74) {
        if (method === 'cash') cashForDay += Number(price);
        apptSpecs.push({
          value: {
            clientId: cli?.id ?? null,
            treatmentId: treat.id,
            employeeId: emp.id,
            room,
            datetime,
            durationMinutes: treat.durationMinutes,
            attendance: 'present',
            paymentStatus: 'paid',
            amountPaid: price,
            price,
          },
          payment: { amount: price, method },
        });
      } else if (r < 0.86) {
        const partial = money(Number(price) * (0.3 + rng() * 0.4));
        if (method === 'cash') cashForDay += Number(partial);
        apptSpecs.push({
          value: {
            clientId: cli?.id ?? null,
            treatmentId: treat.id,
            employeeId: emp.id,
            room,
            datetime,
            durationMinutes: treat.durationMinutes,
            attendance: 'present',
            paymentStatus: 'partial',
            amountPaid: partial,
            price,
          },
          payment: { amount: partial, method },
        });
      } else {
        apptSpecs.push({
          value: {
            clientId: cli?.id ?? null,
            treatmentId: treat.id,
            employeeId: emp.id,
            room,
            datetime,
            durationMinutes: treat.durationMinutes,
            attendance: 'present',
            paymentStatus: 'unpaid',
            amountPaid: '0',
            price,
          },
        });
      }
    }

    if (apptSpecs.length > 0) {
      const inserted = await tdb
        .insert(appointments)
        .values(apptSpecs.map((s) => s.value))
        .returning({ id: appointments.id });
      const paymentRows = apptSpecs
        .map((s, idx) =>
          s.payment
            ? {
                appointmentId: inserted[idx]!.id,
                amount: s.payment.amount,
                method: s.payment.method,
                date: s.value.datetime as Date,
              }
            : null,
        )
        .filter((p): p is NonNullable<typeof p> => p !== null);
      if (paymentRows.length > 0) {
        await tdb.insert(appointmentPayments).values(paymentRows);
        totalPayments += paymentRows.length;
      }
      totalAppts += apptSpecs.length;
    }

    // ---- Sales for the day (0-4) ----
    const saleCount = randInt(0, 4);
    for (let i = 0; i < saleCount; i++) {
      const prod = pick(prodRows);
      const quantity = randInt(1, 3);
      const total = Number(prod.price) * quantity;
      const date = dayAt(daysAgo, randInt(10, 19), pick([0, 20, 40]));
      const withClient = chance(0.55);
      const cli = withClient ? pick(clientRows) : null;
      const method = pickMethod();

      const r = rng();
      let paymentStatus: 'paid' | 'partial' | 'pending';
      let amountPaid: number;
      if (r < 0.8) {
        paymentStatus = 'paid';
        amountPaid = total;
      } else if (r < 0.9) {
        paymentStatus = 'partial';
        amountPaid = Math.round(total * (0.3 + rng() * 0.4));
      } else {
        paymentStatus = 'pending';
        amountPaid = 0;
      }

      const [sale] = await tdb
        .insert(productSales)
        .values({
          productId: prod.id,
          clientId: cli?.id ?? null,
          quantity,
          unitPrice: prod.price,
          paymentStatus,
          amountPaid: money(amountPaid),
          paymentMethod: paymentStatus === 'pending' ? null : method,
          date,
        })
        .returning({ id: productSales.id });

      if (amountPaid > 0) {
        await tdb.insert(salePayments).values({
          saleId: sale!.id,
          amount: money(amountPaid),
          method,
          date,
        });
        if (method === 'cash') cashForDay += amountPaid;
      }
      totalSalesCount++;
    }

    // ---- Cash register (closed, balanced) + expenses ----
    const dateStr = ymdLocal(base);
    const openingBalance = randInt(30000, 80000);
    const [cashReg] = await tdb
      .insert(cashRegisters)
      .values({
        date: dateStr,
        openingBalance: money(openingBalance),
        closed: true,
        openedById: ownerId,
        closedById: ownerId,
      })
      .returning({ id: cashRegisters.id });

    let outflowForDay = 0;
    const expenseCount = randInt(0, 2);
    for (let i = 0; i < expenseCount; i++) {
      const type = chance(0.5) ? 'change' : 'expense';
      const amount = type === 'change' ? randInt(500, 3000) : randInt(2000, 12000);
      outflowForDay += amount;
      await tdb.insert(cashExpenses).values({
        cashRegisterId: cashReg!.id,
        type,
        amount: money(amount),
        description: type === 'change' ? 'Vuelto cliente' : pick(['Insumos', 'Limpieza', 'Café/almuerzo', 'Delivery']),
        recordedById: ownerId,
        createdAt: dayAt(daysAgo, 20),
      });
    }

    await tdb
      .update(cashRegisters)
      .set({ closingBalance: money(openingBalance + cashForDay - outflowForDay) })
      .where(eq(cashRegisters.id, cashReg!.id));
    totalRegisters++;
  }

  // ---- TODAY: open register + some appointments ----
  const todayStr = ymdLocal(new Date());
  const [todayReg] = await tdb
    .insert(cashRegisters)
    .values({ date: todayStr, openingBalance: '50000.00', openedById: ownerId })
    .returning({ id: cashRegisters.id });
  await tdb.insert(cashExpenses).values({
    cashRegisterId: todayReg!.id,
    type: 'expense',
    amount: '4500.00',
    description: 'Insumos del día',
    recordedById: ownerId,
  });

  const todayAppts: (typeof appointments.$inferInsert)[] = [];
  const todaySlots = new Set<string>();
  for (let i = 0; i < 10; i++) {
    const hour = randInt(9, 19);
    const room = randInt(1, 5);
    const slot = `${room}-${hour}`;
    if (todaySlots.has(slot)) continue;
    todaySlots.add(slot);
    const treat = pick(treatRows);
    const emp = pick(empRows);
    const cli = chance(0.85) ? pick(clientRows) : null;
    const nowHour = new Date().getHours();
    const passed = hour <= nowHour;
    todayAppts.push({
      clientId: cli?.id ?? null,
      treatmentId: treat.id,
      employeeId: emp.id,
      room,
      datetime: dayAt(0, hour, pick([0, 15, 30])),
      durationMinutes: treat.durationMinutes,
      attendance: passed ? 'present' : 'expected',
      paymentStatus: passed && chance(0.6) ? 'paid' : 'unpaid',
      amountPaid: passed && chance(0.6) ? treat.price : '0',
      price: treat.price,
    });
  }
  if (todayAppts.length > 0) {
    const ins = await tdb.insert(appointments).values(todayAppts).returning({ id: appointments.id });
    const todayPayments = todayAppts
      .map((t, idx) =>
        t.paymentStatus === 'paid'
          ? { appointmentId: ins[idx]!.id, amount: t.amountPaid as string, method: pickMethod() }
          : null,
      )
      .filter((p): p is NonNullable<typeof p> => p !== null);
    if (todayPayments.length > 0) await tdb.insert(appointmentPayments).values(todayPayments);
    totalAppts += todayAppts.length;
    totalPayments += todayPayments.length;
  }

  // ---- Reconcile package usage ----
  for (const p of pkgState) {
    await tdb
      .update(packages)
      .set({ usedSessions: p.used, active: p.used < p.total })
      .where(eq(packages.id, p.id));
  }

  // ---- Settings ----
  await tdb.insert(settings).values(SETTINGS_DEFAULTS).onConflictDoNothing();

  console.log(
    `\nGenerado: ${totalAppts} turnos, ${totalPayments} pagos de turno, ${totalSalesCount} ventas, ${totalRegisters} cajas cerradas + caja de hoy abierta, ${pkgState.length} paquetes.`,
  );
  console.log(`Login: ${OWNER_EMAIL} / Admin1234!  (tenant: ${SLUG})`);

  await closeAll();
  console.log('Seed masivo completado.');
}

main().catch(async (err) => {
  console.error('Error en seed masivo:', err);
  await closeAll().catch(() => undefined);
  process.exit(1);
});
