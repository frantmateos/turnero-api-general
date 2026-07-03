import { and, asc, desc, eq, gte, inArray, sql } from 'drizzle-orm';
import type { SQL } from 'drizzle-orm';
import { dateRange, dayRange } from '../../lib/date-range.js';
import type { TenantDb } from '../../db/index.js';
import { clients, products, productSales, salePayments } from '../../db/tenant/schema.js';

const saleSelection = {
  id: productSales.id,
  date: productSales.date,
  clientId: productSales.clientId,
  clientFirstName: clients.firstName,
  clientLastName: clients.lastName,
  productId: productSales.productId,
  productName: products.name,
  quantity: productSales.quantity,
  unitPrice: productSales.unitPrice,
  total: sql<string>`(${productSales.unitPrice} * ${productSales.quantity})::text`,
  paymentMethod: productSales.paymentMethod,
  paymentStatus: productSales.paymentStatus,
  amountPaid: productSales.amountPaid,
  pendingBalance: sql<string>`GREATEST(0, ${productSales.unitPrice} * ${productSales.quantity} - ${productSales.amountPaid})::text`,
};

export function list(db: TenantDb, filters: { from?: string; to?: string; date?: string }) {
  const conds: SQL[] = [];
  if (filters.date) conds.push(...dayRange(productSales.date, filters.date));
  conds.push(...dateRange(productSales.date, filters.from, filters.to));

  const query = db
    .select(saleSelection)
    .from(productSales)
    .leftJoin(products, eq(products.id, productSales.productId))
    .leftJoin(clients, eq(clients.id, productSales.clientId));

  return (conds.length ? query.where(and(...conds)) : query).orderBy(desc(productSales.date));
}

export async function findById(db: TenantDb, id: string) {
  const [row] = await db
    .select(saleSelection)
    .from(productSales)
    .leftJoin(products, eq(products.id, productSales.productId))
    .leftJoin(clients, eq(clients.id, productSales.clientId))
    .where(eq(productSales.id, id))
    .limit(1);
  return row;
}

// Records the sale. When the product tracks stock, decrements it atomically and
// returns null if there isn't enough. When stock control is off, the sale is
// always recorded without touching stock. If there's a payment (partial or full),
// also inserts a row in sale_payments. Returns the sale id (or null if no stock).
export async function createWithStock(
  db: TenantDb,
  data: {
    productId: string;
    clientId: string | null;
    quantity: number;
    unitPrice: string;
    paymentStatus: 'paid' | 'partial' | 'pending';
    amountPaid: string;
    paymentMethod: string | null;
    trackStock: boolean;
  },
): Promise<string | null> {
  return db.transaction(async (tx) => {
    if (data.trackStock) {
      const updated = await tx
        .update(products)
        .set({ stock: sql`${products.stock} - ${data.quantity}` })
        .where(and(eq(products.id, data.productId), gte(products.stock, data.quantity)))
        .returning({ id: products.id });

      if (updated.length === 0) return null;
    }

    const [sale] = await tx
      .insert(productSales)
      .values({
        productId: data.productId,
        clientId: data.clientId,
        quantity: data.quantity,
        unitPrice: data.unitPrice,
        paymentStatus: data.paymentStatus,
        amountPaid: data.amountPaid,
        paymentMethod: data.paymentMethod,
      })
      .returning({ id: productSales.id });

    if (Number(data.amountPaid) > 0 && data.paymentMethod) {
      await tx.insert(salePayments).values({
        saleId: sale!.id,
        amount: data.amountPaid,
        method: data.paymentMethod,
      });
    }

    return sale!.id;
  });
}

// Records a subsequent payment and syncs amountPaid + paymentStatus atomically.
export async function addPaymentAtomic(
  db: TenantDb,
  data: { saleId: string; amount: string; method: string; notes: string | null },
) {
  return db.transaction(async (tx) => {
    await tx.insert(salePayments).values({
      saleId: data.saleId,
      amount: data.amount,
      method: data.method,
      notes: data.notes,
    });

    const total = sql`${productSales.unitPrice} * ${productSales.quantity}`;
    const [updated] = await tx
      .update(productSales)
      .set({
        amountPaid: sql`${productSales.amountPaid} + ${data.amount}::numeric`,
        paymentStatus: sql`CASE
          WHEN ${productSales.amountPaid} + ${data.amount}::numeric >= ${total} THEN 'paid'
          ELSE 'partial'
        END`,
      })
      .where(eq(productSales.id, data.saleId))
      .returning({ id: productSales.id });

    return updated!;
  });
}

export async function findSaleForDelete(db: TenantDb, saleId: string) {
  const [row] = await db
    .select({
      id: productSales.id,
      productId: productSales.productId,
      quantity: productSales.quantity,
      trackStock: products.trackStock,
      date: productSales.date,
    })
    .from(productSales)
    .leftJoin(products, eq(products.id, productSales.productId))
    .where(eq(productSales.id, saleId))
    .limit(1);
  return row;
}

// Annuls a sale atomically: restores stock (when the product tracks it), then
// deletes its payments and the sale itself. Scoped to localDate's caja day.
// Returns false if no sale matched that day (nothing changed). Inverse of
// createWithStock.
export async function deleteSaleAtomic(
  db: TenantDb,
  data: { saleId: string; localDate: string },
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [sale] = await tx
      .select({
        productId: productSales.productId,
        quantity: productSales.quantity,
        trackStock: products.trackStock,
      })
      .from(productSales)
      .leftJoin(products, eq(products.id, productSales.productId))
      .where(and(eq(productSales.id, data.saleId), ...dayRange(productSales.date, data.localDate)))
      .limit(1);

    if (!sale) return false;

    if (sale.trackStock) {
      await tx
        .update(products)
        .set({ stock: sql`${products.stock} + ${sale.quantity}` })
        .where(eq(products.id, sale.productId));
    }

    await tx.delete(salePayments).where(eq(salePayments.saleId, data.saleId));
    await tx.delete(productSales).where(eq(productSales.id, data.saleId));

    return true;
  });
}

export async function findActiveProduct(db: TenantDb, productId: string) {
  const [row] = await db
    .select({
      id: products.id,
      price: products.price,
      active: products.active,
      trackStock: products.trackStock,
    })
    .from(products)
    .where(eq(products.id, productId))
    .limit(1);
  return row;
}

// Sales with pending payment (pending or partial), optionally filtered by client.
// La lista global lleva piso de 12 meses + límite (crece para siempre); la
// consulta por cliente puntual se devuelve completa.
export function pendingSales(db: TenantDb, opts?: { clientId?: string }) {
  const conds: SQL[] = [inArray(productSales.paymentStatus, ['pending', 'partial'])];
  if (opts?.clientId) conds.push(eq(productSales.clientId, opts.clientId));
  else conds.push(sql`${productSales.date} >= now() - interval '12 months'`);

  return db
    .select({
      id: productSales.id,
      date: productSales.date,
      quantity: productSales.quantity,
      unitPrice: productSales.unitPrice,
      total: sql<string>`(${productSales.unitPrice} * ${productSales.quantity})::text`,
      amountPaid: productSales.amountPaid,
      pendingBalance: sql<string>`GREATEST(0, ${productSales.unitPrice} * ${productSales.quantity} - ${productSales.amountPaid})::text`,
      paymentStatus: productSales.paymentStatus,
      productName: products.name,
      productBrand: products.brand,
      clientId: productSales.clientId,
      clientFirstName: clients.firstName,
      clientLastName: clients.lastName,
      clientPhone: clients.phone,
    })
    .from(productSales)
    .leftJoin(products, eq(products.id, productSales.productId))
    .leftJoin(clients, eq(clients.id, productSales.clientId))
    .where(and(...conds))
    .orderBy(asc(productSales.date))
    .limit(opts?.clientId ? 1000 : 100);
}
