import { eq, sql as dsql } from 'drizzle-orm';
import { closeAll, db, getTenantDb, tenantSchema } from './index.js';
import { tenants, users } from './global/schema.js';
import { hashPassword } from '../lib/auth.js';
import { createTenantSchema, schemaNameFor } from '../lib/tenant-provisioning.js';

const {
  employees,
  treatments,
  clients,
  packages,
  packageTreatments,
  products,
  appointments,
  appointmentPayments,
  packagePayments,
  productSales,
  salePayments,
  cashRegisters,
  cashExpenses,
  settings,
} = tenantSchema;

const SETTINGS_DEFAULTS = [
  { key: 'boxes_count', value: '5', description: 'Cantidad de boxes/camillas activas' },
  {
    key: 'boxes_name_singular',
    value: 'Camilla',
    description: 'Nombre singular del box (Camilla, Oficina, Sala, etc)',
  },
  { key: 'boxes_name_plural', value: 'Camillas', description: 'Nombre plural' },
  { key: 'schedule_start', value: '08:00', description: 'Hora de apertura' },
  { key: 'schedule_end', value: '21:00', description: 'Hora de cierre' },
];

const SLUG = 'demo';
const OWNER_EMAIL = 'admin@demo.com';

function todayAt(hour: number, minute = 0): Date {
  const d = new Date();
  d.setHours(hour, minute, 0, 0);
  return d;
}

function yesterdayAt(hour: number, minute = 0): Date {
  const d = new Date();
  d.setDate(d.getDate() - 1);
  d.setHours(hour, minute, 0, 0);
  return d;
}

async function main(): Promise<void> {
  console.log('Seeding...');

  const tenant = await createTenantSchema({
    slug: SLUG,
    name: 'Estética Demo',
    failIfExists: false,
  });
  console.log(`Tenant: ${tenant.slug} (${tenant.schemaName}) — ID: ${tenant.id}`);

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
  } else {
    if (!owner.emailVerified) {
      await db.update(users).set({ emailVerified: true }).where(eq(users.id, owner.id));
      console.log(`Owner actualizado: emailVerified=true`);
    } else {
      console.log(`Owner ya existe: ${OWNER_EMAIL}`);
    }
  }

  {
    const tdb = getTenantDb(schemaNameFor(SLUG));

    const empRows = await tdb.select({ n: dsql<number>`count(*)::int` }).from(employees);
    const empCount = empRows[0]?.n ?? 0;

    if (empCount === 0) {
      const emp = await tdb
        .insert(employees)
        .values([
          { firstName: 'Laura', lastName: 'Gómez', shift: 'morning', color: '#7C3AED' },
          { firstName: 'Sofía', lastName: 'Ruiz', shift: 'afternoon', color: '#EC4899' },
          { firstName: 'Marina', lastName: 'López', shift: 'both', color: '#059669' },
        ])
        .returning();

      const trat = await tdb
        .insert(treatments)
        .values([
          { name: 'Drenaje linfático', durationMinutes: 60, price: '15000.00' },
          { name: 'Masaje descontracturante', durationMinutes: 60, price: '12000.00' },
          { name: 'Radiofrecuencia facial', durationMinutes: 45, price: '18000.00' },
          { name: 'Hidratación facial', durationMinutes: 60, price: '14000.00' },
          { name: 'Presoterapia', durationMinutes: 45, price: '10000.00' },
        ])
        .returning();

      const cli = await tdb
        .insert(clients)
        .values([
          { firstName: 'María', lastName: 'Fernández', phone: '3514567890', email: 'maria.f@example.com' },
          { firstName: 'Lucía', lastName: 'Martínez', phone: '3517654321' },
          { firstName: 'Valentina', lastName: 'Sosa', phone: '3512223344' },
          { firstName: 'Camila', lastName: 'Romero', phone: '3519988776' },
          { firstName: 'Florencia', lastName: 'Díaz', phone: '3515551212' },
        ])
        .returning();

      const drenaje = trat.find((t) => t.name === 'Drenaje linfático')!;
      const radio = trat.find((t) => t.name === 'Radiofrecuencia facial')!;
      const preso = trat.find((t) => t.name === 'Presoterapia')!;

      const pkgsSeed = await tdb
        .insert(packages)
        .values([
          {
            clientId: cli[0]!.id,
            name: 'Drenaje linfático x10 sesiones',
            totalSessions: 10,
            usedSessions: 4,
            totalPrice: '120000.00',
            paymentMode: 'full_payment',
          },
          {
            clientId: cli[1]!.id,
            name: 'Combo Reafirmante',
            totalSessions: 12,
            usedSessions: 5,
            totalPrice: '180000.00',
            paymentMode: 'per_session',
          },
        ])
        .returning();

      await tdb.insert(packageTreatments).values([
        { packageId: pkgsSeed[0]!.id, treatmentId: drenaje.id },
        { packageId: pkgsSeed[1]!.id, treatmentId: drenaje.id },
        { packageId: pkgsSeed[1]!.id, treatmentId: radio.id },
        { packageId: pkgsSeed[1]!.id, treatmentId: preso.id },
      ]);

      await tdb.insert(packagePayments).values({
        packageId: pkgsSeed[0]!.id,
        amount: '120000.00',
        method: 'cash',
      });

      await tdb.insert(products).values([
        { name: 'Crema Reafirmante 200ml', price: '8500.00', stock: 10 },
        { name: 'Aceite de masajes 500ml', price: '6500.00', stock: 15 },
        { name: 'Suero vitamina C', price: '12000.00', stock: 8 },
      ]);

      console.log('Datos de negocio insertados (empleadas, tratamientos, clientes, paquetes, productos).');
    } else {
      console.log('Datos de negocio ya existen, se omiten.');
    }

    const apptRows = await tdb.select({ n: dsql<number>`count(*)::int` }).from(appointments);
    const apptCount = apptRows[0]?.n ?? 0;

    if (apptCount === 0) {
      const empList = await tdb.select().from(employees);
      const tratList = await tdb.select().from(treatments);
      const cliList = await tdb.select().from(clients);

      const empBy = (n: string) => empList.find((e) => e.firstName === n)!;
      const tratBy = (n: string) => tratList.find((t) => t.name === n)!;
      const cliBy = (n: string) => cliList.find((c) => c.firstName === n)!;

      const laura = empBy('Laura');
      const sofia = empBy('Sofía');
      const marina = empBy('Marina');
      const drenaje = tratBy('Drenaje linfático');
      const masaje = tratBy('Masaje descontracturante');
      const radio = tratBy('Radiofrecuencia facial');
      const hidratacion = tratBy('Hidratación facial');
      const presoterapia = tratBy('Presoterapia');
      const maria = cliBy('María');
      const lucia = cliBy('Lucía');
      const valentina = cliBy('Valentina');
      const camila = cliBy('Camila');
      const florencia = cliBy('Florencia');

      const pkgMaria = (
        await tdb.select().from(packages).where(eq(packages.clientId, maria.id))
      )[0]!;
      const pkgLucia = (
        await tdb.select().from(packages).where(eq(packages.clientId, lucia.id))
      )[0]!;

      await tdb.insert(appointments).values([
        {
          clientId: maria.id,
          treatmentId: drenaje.id,
          employeeId: laura.id,
          room: 1,
          datetime: todayAt(9),
          durationMinutes: 60,
          attendance: 'present',
          paymentStatus: 'paid',
          amountPaid: '15000.00',
          price: '15000.00',
        },
        {
          clientId: lucia.id,
          treatmentId: radio.id,
          employeeId: sofia.id,
          room: 2,
          datetime: todayAt(10),
          durationMinutes: 45,
          attendance: 'present',
          paymentStatus: 'paid',
          amountPaid: '18000.00',
          price: '18000.00',
          packageId: pkgLucia.id,
        },
        {
          clientId: valentina.id,
          treatmentId: masaje.id,
          employeeId: marina.id,
          room: 3,
          datetime: todayAt(11),
          durationMinutes: 60,
          attendance: 'present',
          paymentStatus: 'unpaid',
          amountPaid: '0',
          price: '12000.00',
        },
        {
          clientId: camila.id,
          treatmentId: hidratacion.id,
          employeeId: laura.id,
          room: 1,
          datetime: todayAt(13),
          durationMinutes: 60,
          attendance: 'present',
          paymentStatus: 'partial',
          amountPaid: '7000.00',
          price: '14000.00',
        },
        {
          clientId: maria.id,
          treatmentId: drenaje.id,
          employeeId: sofia.id,
          room: 2,
          datetime: todayAt(15),
          durationMinutes: 60,
          attendance: 'present',
          paymentStatus: 'covered_by_package',
          amountPaid: '0',
          price: '15000.00',
          packageId: pkgMaria.id,
        },
        {
          clientId: florencia.id,
          treatmentId: presoterapia.id,
          employeeId: marina.id,
          room: 4,
          datetime: todayAt(17),
          durationMinutes: 45,
          attendance: 'expected',
          paymentStatus: 'unpaid',
          amountPaid: '0',
          price: '10000.00',
        },
        {
          clientId: null,
          treatmentId: masaje.id,
          employeeId: laura.id,
          room: 5,
          datetime: todayAt(18),
          durationMinutes: 60,
          attendance: 'expected',
          paymentStatus: 'unpaid',
          amountPaid: '0',
          price: '12000.00',
        },
        {
          clientId: valentina.id,
          treatmentId: radio.id,
          employeeId: sofia.id,
          room: 3,
          datetime: todayAt(8),
          durationMinutes: 45,
          attendance: 'absent',
          paymentStatus: 'unpaid',
          amountPaid: '0',
          price: '18000.00',
        },
      ]);

      await tdb.insert(appointments).values([
        {
          clientId: lucia.id,
          treatmentId: drenaje.id,
          employeeId: laura.id,
          room: 1,
          datetime: yesterdayAt(9),
          durationMinutes: 60,
          attendance: 'present',
          paymentStatus: 'paid',
          amountPaid: '15000.00',
          price: '15000.00',
          packageId: pkgLucia.id,
        },
        {
          clientId: lucia.id,
          treatmentId: drenaje.id,
          employeeId: sofia.id,
          room: 2,
          datetime: yesterdayAt(11),
          durationMinutes: 60,
          attendance: 'present',
          paymentStatus: 'paid',
          amountPaid: '15000.00',
          price: '15000.00',
          packageId: pkgLucia.id,
        },
        {
          clientId: lucia.id,
          treatmentId: radio.id,
          employeeId: marina.id,
          room: 3,
          datetime: yesterdayAt(13),
          durationMinutes: 45,
          attendance: 'present',
          paymentStatus: 'paid',
          amountPaid: '18000.00',
          price: '18000.00',
          packageId: pkgLucia.id,
        },
        {
          clientId: lucia.id,
          treatmentId: presoterapia.id,
          employeeId: laura.id,
          room: 4,
          datetime: yesterdayAt(15),
          durationMinutes: 45,
          attendance: 'present',
          paymentStatus: 'paid',
          amountPaid: '10000.00',
          price: '10000.00',
          packageId: pkgLucia.id,
        },
      ]);

      const apptWithPayment = await tdb
        .select({ id: appointments.id, amountPaid: appointments.amountPaid })
        .from(appointments);
      const paymentValues = apptWithPayment
        .filter((t) => Number(t.amountPaid) > 0)
        .map((t) => ({ appointmentId: t.id, amount: t.amountPaid, method: 'cash' as const }));
      if (paymentValues.length > 0) {
        await tdb.insert(appointmentPayments).values(paymentValues);
      }

      console.log(`Turnos demo insertados (${apptWithPayment.length} turnos, ${paymentValues.length} pagos).`);
    } else {
      console.log('Turnos ya existen, se omiten.');
    }

    const todayStr = new Date().toISOString().slice(0, 10);
    const todayCashRegister = await tdb
      .select()
      .from(cashRegisters)
      .where(eq(cashRegisters.date, todayStr));

    if (todayCashRegister.length === 0) {
      const [cashReg] = await tdb
        .insert(cashRegisters)
        .values({ date: todayStr, openingBalance: '50000.00', openedById: owner!.id })
        .returning();

      await tdb.insert(cashExpenses).values([
        {
          cashRegisterId: cashReg!.id,
          type: 'change',
          amount: '2000.00',
          description: 'Vuelto Ana López',
          recordedById: owner!.id,
        },
        {
          cashRegisterId: cashReg!.id,
          type: 'expense',
          amount: '5500.00',
          description: 'Almuerzo del equipo',
          recordedById: owner!.id,
        },
      ]);
      console.log('Caja del día abierta (saldo inicial $50.000) con 2 egresos de ejemplo.');
    } else {
      console.log('Caja del día ya existe, se omite.');
    }

    const salesRows = await tdb.select({ n: dsql<number>`count(*)::int` }).from(productSales);
    if ((salesRows[0]?.n ?? 0) === 0) {
      const prodList = await tdb.select().from(products);
      const cliList = await tdb.select().from(clients);
      const prodBy = (n: string) => prodList.find((p) => p.name === n)!;
      const cliBy = (n: string) => cliList.find((c) => c.firstName === n)!;

      const crema = prodBy('Crema Reafirmante 200ml');
      const aceite = prodBy('Aceite de masajes 500ml');
      const suero = prodBy('Suero vitamina C');
      const valentina = cliBy('Valentina');
      const camila = cliBy('Camila');

      const [sPaid] = await tdb
        .insert(productSales)
        .values({
          productId: crema.id,
          quantity: 1,
          unitPrice: crema.price,
          paymentStatus: 'paid',
          amountPaid: crema.price,
          paymentMethod: 'cash',
        })
        .returning();
      await tdb.insert(salePayments).values({
        saleId: sPaid!.id,
        amount: crema.price,
        method: 'cash',
      });

      await tdb.insert(productSales).values({
        productId: suero.id,
        clientId: valentina.id,
        quantity: 1,
        unitPrice: suero.price,
        paymentStatus: 'pending',
        amountPaid: '0',
        paymentMethod: null,
      });

      const half = (Number(aceite.price) / 2).toFixed(2);
      const [sPartial] = await tdb
        .insert(productSales)
        .values({
          productId: aceite.id,
          clientId: camila.id,
          quantity: 1,
          unitPrice: aceite.price,
          paymentStatus: 'partial',
          amountPaid: half,
          paymentMethod: 'cash',
        })
        .returning();
      await tdb.insert(salePayments).values({
        saleId: sPartial!.id,
        amount: half,
        method: 'cash',
      });

      console.log('Ventas de ejemplo insertadas (1 pagada, 1 pendiente, 1 parcial).');
    } else {
      console.log('Ventas ya existen, se omiten.');
    }

    await tdb.insert(settings).values(SETTINGS_DEFAULTS).onConflictDoNothing();
    console.log('Configuración por defecto asegurada (boxes, horarios).');
  }

  await closeAll();
  console.log('Seed completado.');
}

main().catch(async (err) => {
  console.error('Error en seed:', err);
  await closeAll().catch(() => undefined);
  process.exit(1);
});
