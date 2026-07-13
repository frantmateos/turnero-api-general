# Billing — suscripciones con MercadoPago (plan asociado, checkout hosteado)

Cobro de la suscripción SaaS de cada tenant (clínica) a Kangu. **No** son los
pagos internos de las clínicas a sus pacientes.

## Modelo: preapproval con **plan asociado** (`preapproval_plan`) + `init_point`

MP es el **motor de recurrencia**: debita mes a mes y **reintenta los rechazos
solo** (4 intentos / ~10 días; cancela la suscripción tras 3 cuotas fallidas).
El pago **siempre** ocurre en el **checkout hosteado de MercadoPago**; la app
nunca recibe ni transporta datos ni tokens de tarjeta.

El plan (`preapproval_plan`) se crea **una sola vez** en la cuenta de MP y su id
se configura en `MP_PREAPPROVAL_PLAN_ID`. Cada suscripción de un tenant se crea
asociada a ese plan.

Flujo de alta / reactivación / cambio de tarjeta:

1. `POST /billing/subscribe` (o `/billing/payment-method`) — **sin body**.
2. El backend crea una **preapproval asociada al plan** en `status: 'pending'`
   sin `card_token` (`createPendingSubscription`), con `preapproval_plan_id` y
   `external_reference = tenantId`. MP devuelve un **`init_point`**.
3. El frontend redirige al pagador al `init_point`. **Inicia sesión en MP o
   continúa como invitado**, carga la tarjeta en el sitio de MP y vuelve por
   `back_url` (`/{tenantId}/settings/billing?from=mp`).
4. MP autoriza y dispara el webhook `subscription_preapproval`; el receptor
   consulta el estado real y activa el tenant. Cada cobro mensual
   (`subscription_authorized_payment`) llega por webhook y persiste la
   marca/últimos 4 de la tarjeta en `tenant_payment_method` (dato no sensible).

### Sin `payer_email` → sin fricción de coincidencia de email

Al asociar la suscripción a un plan **no enviamos `payer_email`**: el pagador se
identifica en el checkout de MP, así que **desaparece** la exigencia (del modelo
`pending` sin plan) de que el email coincida con el de la suscripción. El mapeo
al tenant lo hace `external_reference = tenantId`.

> **Pendiente de spike (sandbox):** confirmar que `/preapproval` con
> `preapproval_plan_id` + `status: pending` y **sin** `payer_email` devuelve
> `init_point` y permite pago como invitado. Si MP lo exigiera, el fallback es
> reenviar `payer_email` o usar el link genérico del plan.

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

- Env backend: `MP_ACCESS_TOKEN`, `MP_WEBHOOK_SECRET`, `MP_PREAPPROVAL_PLAN_ID`,
  `MP_PLAN_AMOUNT_ARS`, `APP_URL` (HTTPS en prod). Ver `src/config/index.ts`.
- El plan (`preapproval_plan`) se crea una vez en la **cuenta productiva real**
  (no en una app de test) y su id va en `MP_PREAPPROVAL_PLAN_ID`.
- En el panel de MP Developers deben estar configurados los webhooks de
  `subscription_preapproval` y `subscription_authorized_payment` apuntando a
  `POST /webhooks/mercadopago`.
- El frontend ya **no** usa `@mercadopago/sdk-react` ni `NEXT_PUBLIC_MP_PUBLIC_KEY`
  ni pide el email del pagador (sin `MpEmailRedirectDialog`).
