// One-off: setea logo/portada de branding para previsualizar la página pública
// SIN storage conectado (apunta a imágenes públicas de prueba). No sube nada.
import { eq } from 'drizzle-orm';
import { db as globalDb, getTenantDb, closeAll } from '../src/db/index.js';
import { tenants } from '../src/db/global/schema.js';
import { schemaNameFor } from '../src/lib/tenant-provisioning.js';
import { upsert } from '../src/modules/settings/repository.js';

const TENANT_ID = process.argv[2] ?? '92ac2c4a-f74a-4265-9f19-2cbcc781a347';
const COVER = 'https://picsum.photos/seed/kangu-cover/1200/500';
const LOGO = 'https://picsum.photos/seed/kangu-logo/240/240';

async function main() {
  const [tenant] = await globalDb
    .select({ slug: tenants.slug, bookingSlug: tenants.bookingSlug })
    .from(tenants)
    .where(eq(tenants.id, TENANT_ID))
    .limit(1);
  if (!tenant) throw new Error(`Tenant no encontrado: ${TENANT_ID}`);

  const schemaName = schemaNameFor(tenant.slug);
  const tdb = getTenantDb(schemaName);

  await upsert(tdb, 'booking_cover_url', COVER);
  await upsert(tdb, 'booking_logo_url', LOGO);

  console.log(`OK → schema ${schemaName} (bookingSlug=${tenant.bookingSlug})`);
  console.log(`  booking_cover_url = ${COVER}`);
  console.log(`  booking_logo_url  = ${LOGO}`);
}

main()
  .then(() => closeAll())
  .catch(async (e) => {
    console.error(e);
    await closeAll();
    process.exit(1);
  });
