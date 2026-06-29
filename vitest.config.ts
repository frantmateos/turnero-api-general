import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // El config de la app carga `.env` vía dotenv al importarse. En tests no
    // queremos las credenciales reales de MP: dejamos estas variables en blanco
    // para que `optional()` las resuelva como undefined. En particular, sin
    // MP_WEBHOOK_SECRET el webhook omite la verificación de firma (modo dev),
    // que es lo que ejercitan los tests con payloads sin firmar.
    // dotenv no sobrescribe claves ya presentes, así que estos valores ganan.
    env: {
      MP_WEBHOOK_SECRET: '',
      MP_ACCESS_TOKEN: '',
    },
  },
});
