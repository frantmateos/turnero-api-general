import { moduleLogger } from '../lib/logger.js';
import { purgeExpired } from '../lib/token-store.js';

const log = moduleLogger('refresh-token-purge');

// Borra refresh tokens vencidos o revocados hace más de 30 días. La tabla
// crece con cada login/rotación; sin purga acumula filas muertas sin límite.
export async function runRefreshTokenPurge(): Promise<void> {
  const deleted = await purgeExpired();
  log.info({ deleted }, 'Purga de refresh tokens completada');
}
