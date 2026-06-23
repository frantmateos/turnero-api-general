// Las columnas numeric de Postgres se manejan como string en drizzle.
// Normalizamos cualquier entrada (number | string) a un string decimal.
export function toMoney(value: number | string): string {
  const num = typeof value === 'string' ? Number(value) : value;
  if (!Number.isFinite(num)) {
    throw new Error(`Monto inválido: ${value}`);
  }
  return num.toFixed(2);
}
