/* eslint-disable no-console */
// Diagnóstico de storage S3: prueba las credenciales REALES (de las env S3_*)
// contra el bucket con varias configuraciones y reporta cuál funciona. Correr en
// el entorno donde están las variables (Railway → Console):
//     pnpm tsx scripts/s3-diag.ts
// No expone secretos: solo imprime longitudes y el resultado de cada intento.
import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3';

const endpoint = process.env.S3_ENDPOINT ?? '';
const bucket = process.env.S3_BUCKET ?? '';
const accessKeyId = process.env.S3_ACCESS_KEY_ID ?? '';
const secretAccessKey = process.env.S3_SECRET_ACCESS_KEY ?? '';
const publicUrl = process.env.S3_PUBLIC_URL ?? '';

console.log('── Config detectada ─────────────────────────');
console.log('S3_ENDPOINT       =', endpoint || '(vacío)');
console.log('S3_BUCKET         =', bucket || '(vacío)');
console.log('S3_PUBLIC_URL     =', publicUrl || '(vacío)');
console.log('S3_ACCESS_KEY_ID  =', accessKeyId ? `${accessKeyId.slice(0, 4)}… (len ${accessKeyId.length})` : '(vacío)');
console.log('S3_SECRET…        =', secretAccessKey ? `(len ${secretAccessKey.length})` : '(vacío)');
console.log(
  'espacios en credenciales? key:',
  accessKeyId !== accessKeyId.trim() ? '⚠️ SÍ' : 'no',
  '| secret:',
  secretAccessKey !== secretAccessKey.trim() ? '⚠️ SÍ' : 'no',
);
console.log('reloj del contenedor =', new Date().toISOString());
console.log('');

if (!endpoint || !bucket || !accessKeyId || !secretAccessKey) {
  console.log('⚠️  Faltan variables base; no se puede probar la firma.');
  process.exit(1);
}

interface Combo {
  label: string;
  forcePathStyle: boolean;
  region: string;
  noChecksum: boolean;
}

const COMBOS: Combo[] = [
  { label: 'virtual-hosted · region=auto · sin-checksum', forcePathStyle: false, region: 'auto', noChecksum: true },
  { label: 'path-style     · region=auto · sin-checksum', forcePathStyle: true, region: 'auto', noChecksum: true },
  { label: 'virtual-hosted · region=us-east-1 · sin-checksum', forcePathStyle: false, region: 'us-east-1', noChecksum: true },
  { label: 'virtual-hosted · region=auto · checksum-default', forcePathStyle: false, region: 'auto', noChecksum: false },
];

async function tryCombo(c: Combo): Promise<void> {
  // Credenciales SIN espacios (por si el valor trae \n al final).
  const client = new S3Client({
    region: c.region,
    endpoint,
    forcePathStyle: c.forcePathStyle,
    credentials: { accessKeyId: accessKeyId.trim(), secretAccessKey: secretAccessKey.trim() },
    ...(c.noChecksum
      ? { requestChecksumCalculation: 'WHEN_REQUIRED', responseChecksumValidation: 'WHEN_REQUIRED' }
      : {}),
  });
  const key = `diag/test-${Date.now()}.txt`;
  try {
    // PUT directo (da un error XML con código exacto, a diferencia de HeadBucket).
    await client.send(
      new PutObjectCommand({ Bucket: bucket, Key: key, Body: 'hello', ContentType: 'text/plain' }),
    );
    console.log(`✅  ${c.label}  → PUT OK  (subió ${key})`);
  } catch (e) {
    const err = e as {
      name?: string;
      Code?: string;
      message?: string;
      $metadata?: { httpStatusCode?: number };
    };
    console.log(
      `❌  ${c.label}  → code=${err.Code ?? err.name ?? 'Error'} http=${err.$metadata?.httpStatusCode ?? '?'} :: ${(err.message ?? '').slice(0, 80)}`,
    );
  }
}

async function main(): Promise<void> {
  console.log('── Probando configuraciones ─────────────────');
  for (const c of COMBOS) {
    await tryCombo(c);
  }
  console.log('');
  console.log('Si alguna dice OK → esa es la config a usar (te digo cómo aplicarla).');
  console.log('Si TODAS fallan con SignatureDoesNotMatch → es Tigris/Railway, hay que migrar a R2.');
}

void main();
