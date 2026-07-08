# Billing — suscripciones con MercadoPago (checkout hosteado)

Cobro de la suscripción SaaS de cada tenant (clínica) a Kangu. **No** son los
pagos internos de las clínicas a sus pacientes.

## Modelo: preapproval `pending` + `init_point`

El pago **siempre** ocurre en el **checkout hosteado de MercadoPago**. La app
nunca recibe ni transporta datos ni tokens de tarjeta.

Flujo de alta / reactivación / cambio de tarjeta:

1. `POST /billing/subscribe` (o `/billing/payment-method`) con `{ payerEmail? }`.
2. El backend crea una **preapproval en `status: 'pending'` sin `card_token`**
   (`createPendingSubscription`) con `auto_recurring` mensual y
   `external_reference = tenantId`. MP devuelve un **`init_point`**.
3. El frontend redirige al pagador al `init_point`. Carga la tarjeta en el sitio
   de MP y vuelve por `back_url` (`/{tenantId}/settings/billing?from=mp`).
4. MP autoriza y dispara el webhook `subscription_preapproval`; el receptor
   consulta el estado real y activa el tenant. El primer cobro
   (`subscription_authorized_payment` approved) persiste la marca/últimos 4 de la
   tarjeta en `tenant_payment_method` (dato no sensible, vía `getPayment`).

Se migró desde el flujo viejo (Brick `CardPayment` → `card_token` → preapproval
`authorized` server-to-server) porque el antifraude de MP lo rechazaba de forma
sistemática en producción. El Brick quedó archivado en la rama
`legacy/brick-checkout` de `turnero-web`.

### ⚠️ Coincidencia de email (CONFIRMADO empíricamente)

MP **exige que el email con el que el pagador completa el checkout** (logueado o
como **invitado** — disponible en AR) **coincida exactamente con el `payer_email`**
de la preapproval. Si no coincide, MP rechaza con *"Tu e-mail no coincide con el
de la suscripción"* (verificado con un test buyer, 2026-07-07). Por eso el
frontend muestra un diálogo de **un paso** (`MpEmailRedirectDialog`) donde el
pagador confirma/corrige el email de su cuenta de MP antes de redirigir
(precargado con `users.email`, editable). No se puede omitir este paso.

`payerEmail` es un campo del body de `/billing/subscribe` y `/billing/payment-method`
(TypeBox lo marca opcional para tolerar el default = `users.email`, pero el
frontend siempre lo envía desde el diálogo). El matching con el tenant igual lo
hace `external_reference = tenantId` (independiente del email).

## Reemplazo (cambio de tarjeta / reactivación)

Con una suscripción vigente se crea una **nueva preapproval pending "en vuelo"**
(`mp_pending_subscription_id`) sin tocar la vigente. Al autorizarse, el webhook
la **promociona** (`mp_subscription_id ← pending`) y **cancela la anterior**
(best-effort; si falla, la retoma el cron de conciliación). El tenant nunca pierde
acceso durante el reemplazo.

## Idempotencia y webhooks

- Todo evento se registra crudo en `mp_webhook_events` (auditoría) y se
  **deduplica** por `(topic, resource_id, mp_event_id)` cuando MP manda un id de
  notificación estable.
- La idempotencia principal es el **patch por estado absoluto**: el webhook no
  confía en el payload, consulta el recurso real en MP y fija valores absolutos.
- Firma `x-signature` validada con HMAC-SHA256 + ventana anti-replay.
- Ante error transitorio se responde 500 (MP reintenta) y se **libera el slot de
  dedupe** para que el reintento se reprocese.

## Cron de conciliación (`billing-reconciliation`, diario)

Cubre webhooks perdidos: promociona pendings autorizadas que no notificaron,
libera pendings abandonadas, y sincroniza suscripciones que MP canceló/pausó sin
avisar.

## Configuración

- Env backend: `MP_ACCESS_TOKEN`, `MP_WEBHOOK_SECRET`, `MP_PLAN_AMOUNT_ARS`,
  `APP_URL` (HTTPS en prod). Ver `src/config/index.ts`.
- En el panel de MP Developers deben estar configurados los webhooks de
  `subscription_preapproval` y `subscription_authorized_payment` apuntando a
  `POST /webhooks/mercadopago`.
- El frontend ya **no** usa `@mercadopago/sdk-react` ni `NEXT_PUBLIC_MP_PUBLIC_KEY`.
