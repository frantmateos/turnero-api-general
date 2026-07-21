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
      // WhatsApp: sin app secret la firma se omite (modo dev) y sin access
      // token el cliente no llama a Meta (las auto-respuestas son no-op).
      // El verify token sí se fija para poder testear el GET de verificación.
      WHATSAPP_ACCESS_TOKEN: '',
      WHATSAPP_PHONE_NUMBER_ID: '',
      WHATSAPP_APP_SECRET: '',
      WHATSAPP_WEBHOOK_VERIFY_TOKEN: 'test-verify-token',
      // Clave de cifrado de tokens (32 bytes base64) para ejercitar lib/crypto
      // y el flujo de MercadoPago Connect en tests.
      DEPOSITS_TOKEN_ENC_KEY: 'lelxlN9bLXRy1S5GxV2zcjuBR5GES/7gPsbHndM/DNY=',
      // Sin Resend los tests no envían emails reales (el OTP de reserva se
      // valida vía devCode que el endpoint devuelve fuera de producción).
      RESEND_API_KEY: '',
    },
  },
});
