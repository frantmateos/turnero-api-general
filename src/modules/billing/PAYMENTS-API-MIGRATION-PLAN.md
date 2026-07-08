# Plan de migración: MP Payments API — cobro propio recurrente (card-on-file / MIT)

## Contexto y decisión

La suscripción de MP (`/preapproval`) no deja enriquecer datos antifraude y su flujo
server-to-server con `card_token` rechaza (`cc_rejected_high_risk`). El flujo hosteado
(init_point) aprueba pero **exige `payer_email` y valida la coincidencia** (confirmado en vivo
contra la API). Para tener **tarjeta in-app sin pedir email de MP**, migramos al modelo
**"cobro propio"**: guardamos la tarjeta en MP (Customers & Cards) y **nosotros disparamos un
`POST /v1/payments` cada mes** (MIT — merchant-initiated transaction), con enriquecimiento
(DNI, `device_id`, 3DS, `additional_info`) que el antifraude sí valora.

**Ya no es una suscripción de MP: MP procesa cada cobro, y nosotros somos el motor de
recurrencia** (cron + dunning, que ya existen). La tarjeta la guarda MP; en nuestra DB solo
viven `customer_id` + `card_id` (refs opacas) + marca/últimos4/venc (ya lo guardamos). El PAN
nunca toca nuestros servers (Bricks tokeniza client-side).

### ⚠️ Prerrequisitos y riesgos (leer antes de construir)
1. **Cuenta flageada**: MIT vía Payments API desde una cuenta con historial de
   `cc_rejected_high_risk` **puede seguir rechazando**. El enriquecimiento ayuda a una cuenta
   sana. → **Fase 0 (gate): risk review de MP + validación de aprobación en sandbox/prod-piloto
   ANTES de construir todo.** Si no aprueba, no se sigue.
3. **3DS**: el primer cobro (CIT) puede requerir un challenge (mini-redirect/iframe) → hay que
   manejar el estado `pending` con `three_ds_info`. Los MIT recurrentes están exentos de 3DS.
4. **Consentimiento**: el cobro recurrente requiere autorización explícita del titular
   (términos aceptados al guardar la tarjeta) — dato legal, dejar registro.
5. **PCI**: se mantiene liviano (SAQ A) usando la tokenización de MP; documentar.
6. Detalles finos de MP a confirmar con la skill `mp-integrate` / MCP en implementación
   (marcados como ⓘ abajo): campos exactos del token desde tarjeta guardada, indicador de MIT
   recurrente, y render del challenge 3DS.

### Coexistencia con el trabajo actual
La rama `suscripciones-branch` tiene la migración a init_point (sin commitear). Este modelo es
una **tercera dirección**. Para no tirar trabajo ni quedar atados: se construye detrás de una
**abstracción `BillingProvider`**, de modo que el init_point de MP quede como **fallback** y
Payway pueda pilotearse después sin reescribir el core (dunning/gating/estado son compartidos).

---

## Arquitectura — abstracción de proveedor

El **core de billing es agnóstico**: estados del tenant, gracia, dunning, gating por `active`,
jobs. Lo específico del proveedor se aísla en una interfaz:

```
interface BillingProvider {
  // Alta: primer cobro (CIT) con la tarjeta recién tokenizada + guardado de la tarjeta.
  createSubscription(tenant, { cardToken, deviceId, payer }): Promise<ChargeResult & { customerId, cardId }>
  // Cobro recurrente (MIT) con la tarjeta guardada.
  chargeRecurring(tenant): Promise<ChargeResult>
  // Cambio de tarjeta: guarda la nueva y reemplaza la vigente.
  replaceCard(tenant, { cardToken, deviceId }): Promise<{ cardId, brand, lastFour, expMonth, expYear }>
  // Datos no sensibles de la tarjeta (para mostrar).
  getCardInfo(customerId, cardId): Promise<CardInfo>
}
type ChargeResult = { status: 'approved'|'rejected'|'in_process', paymentId, statusDetail?, threeDs? }
```

Implementación `MpPaymentsProvider` (esta migración). Futuro: `MpHostedProvider` (init_point ya
hecho), `PaywayProvider`. Config elige el activo (`BILLING_PROVIDER=mp_payments`).

---

## Modelo de datos (migración `0011`)

En `tenants` (o mejor, separar la parte de billing):
- `mp_customer_id text` — customer de MP del tenant (una vez).
- `mp_card_id text` — tarjeta vigente guardada en MP.
- `next_charge_at timestamptz` — **ancla de recurrencia**: cuándo toca el próximo cobro. Es la
  fuente de verdad del ciclo (MP ya no lo maneja).
- `billing_retry_count integer default 0` — reintentos del período en curso.
- (se conservan `plan`, `active`, `subscription_status`, `past_due_at`, `subscription_ends_at`,
  claims de dunning, `tenant_payment_method` con brand/last4/exp).

Nueva tabla **`billing_charges`** (log de cada intento de cobro — auditoría, dunning,
idempotencia, reporte):
- `id uuid pk`, `tenant_id`, `mp_payment_id text`, `amount integer`, `period_start date`,
  `status text` (approved|rejected|in_process|error), `status_detail text`, `kind text`
  (initial|recurring|card_change), `idempotency_key text unique`, `created_at timestamptz`.
- Índice por `tenant_id`, unique por `idempotency_key` (evita doble cobro en reintentos del job).

---

## Fases

### Fase 0 — Gate: aprobación real (NO construir sin esto)
- Pedir **risk review** a MP soporte citando los `payment_id` rechazados.
- Validar aprobación con un cobro real enriquecido: `POST /v1/payments` con DNI + `device_id` +
  3DS usando el test user / una tarjeta real de bajo monto. Confirmar `approved`.
- Si sigue rechazando por cuenta flageada → **parar y evaluar Payway** (mismo modelo, cuenta
  nueva). Este gate decide MP-Payments vs Payway.

### Fase 1 — `mp.client.ts`: Payments API
Nuevas funciones (ⓘ confirmar params exactos con mp-integrate/MCP):
- `getOrCreateCustomer(email)` → `GET /v1/customers/search?email=` ó `POST /v1/customers` → `customer_id`.
- `saveCard(customerId, cardToken)` → `POST /v1/customers/{id}/cards` → `card_id` (+ brand/last4/exp).
- `tokenFromSavedCard(cardId)` → `POST /v1/card_tokens` con `{ card_id }` (MIT: sin CVV) → token efímero. ⓘ
- `createPayment({ token, amount, payer, additionalInfo, deviceId?, threeDs?, idempotencyKey, metadata })`
  → `POST /v1/payments`. Devuelve `{ status, status_detail, id, three_ds_info? }`.
  - CIT (alta): incluye `X-meli-session-id: deviceId`, `three_d_secure_mode: 'optional'`, `additional_info` completo.
  - MIT (recurrente): marca de pago recurrente sin interacción ⓘ; sin 3DS/CVV.
- `getPayment(id)` (ya existe) para releer `status_detail`.
Reusar `mpFetch` (auth, timeout, manejo de errores, `X-Idempotency-Key`).

### Fase 2 — Modelo de datos
Editar `db/global/schema.ts` (columnas nuevas + `billing_charges`), `pnpm db:generate` → `0011`.
Helpers en `repository.ts`: set/get `mp_customer_id`/`mp_card_id`/`next_charge_at`/`retry_count`,
insertar `billing_charge`, buscar tenants con cobro vencido.

### Fase 3 — Alta (primer cobro CIT)
`POST /billing/subscribe` body `{ cardToken, deviceId, dni? }`:
1. `getOrCreateCustomer(ownerEmail)` + `saveCard` → guardar `customer_id`/`card_id`.
2. `createPayment` CIT (monto del plan, payer con DNI, additional_info, deviceId, 3DS).
3. Aplicar resultado (state machine, abajo). Si `pending` por 3DS → devolver `threeDs` al front
   para el challenge; el webhook confirma.
4. Aprobado → `active`, `next_charge_at = hoy + 1 mes`, persistir tarjeta (brand/last4/exp).
Rate limit estricto (card-testing). Registrar en `billing_charges`.

### Fase 4 — Cron de cobro recurrente (MIT) + state machine
Nuevo job diario `billing-charge.job.ts` (o extender scheduler):
1. Buscar tenants `active`/`past_due` con `next_charge_at <= hoy` (y past_due dentro de reintentos).
2. Por tenant (idempotency key = `tenant:period`): `tokenFromSavedCard` → `createPayment` MIT.
3. Aplicar resultado (state machine). Batch con concurrencia acotada + advisory lock.

### Fase 5 — Dunning + gracia + suspensión (reusar)
Reusar `GRACE_DAYS`, `past-due-reminder`, `past-due-enforcement`, emails. Ajustar textos por
`status_detail` (sin fondos vs tarjeta deshabilitada vs autorizá con el banco). El corte de
acceso (`active=false`) al vencer la gracia ya está.

### Fase 6 — Cambio de tarjeta + recovery
`POST /billing/payment-method` `{ cardToken, deviceId }`: `saveCard` nueva → `replaceCard`
(update `mp_card_id`). Si el tenant está `past_due`, intentar **cobro inmediato** con la nueva
tarjeta → si aprueba, `active` + limpiar dunning. La tarjeta vieja se puede borrar de MP
(`DELETE /v1/customers/{id}/cards/{cardId}`) best-effort.

### Fase 7 — Webhooks (topic `payment`) + conciliación
- Registrar topic **`payment`** en MP → `POST /webhooks/mercadopago` (reusar firma HMAC + dedupe
  `mp_webhook_events`). `GET /v1/payments/{data.id}` → aplicar state machine por `status`/`status_detail`.
  Cubre confirmaciones 3DS y cambios asíncronos (`in_process` → `approved`/`rejected`).
- Cron de conciliación: cobros `in_process` viejos → releer; `next_charge_at` vencidos sin
  cargo → reintentar; idempotencia por `billing_charges`.

### Fase 8 — Frontend
- Reactivar Bricks (`@mercadopago/sdk-react` `CardPayment` o Secure Fields) para tokenizar in-app
  + **cargar `security.js` de MP para el `device_id`** (recuperar de la rama `legacy/brick-checkout`).
- Form de alta: tarjeta + **DNI** (requerido para enriquecer). Sin pedir email de MP.
- **Manejo de 3DS**: si el back devuelve challenge, renderizar el iframe/redirect de MP y esperar
  el resultado (webhook + polling del status). ⓘ
- Pantalla de billing: estados (active, procesando, past_due con motivo, tarjeta por vencer,
  suspendido) — reusar componentes; cambiar el submit a `{cardToken, deviceId, dni}`.

### Fase 9 — Tests, quality y docs
- Tests: alta aprobada/rechazada, guardado de tarjeta, cobro MIT aprobado/rechazado por cada
  `status_detail`, gracia/suspensión, cambio de tarjeta + recovery, 3DS pending→approved,
  dedupe/idempotencia de `billing_charges`, webhook payment.
- **Bonus**: con Payments API **sí** aplica el `quality_evaluation` del MCP (requiere un
  `payment_id` de test de los últimos 7 días) — correr la homologación oficial.
- Docs: actualizar README de billing + CLAUDE.md; baja del flujo init_point si se reemplaza.

---

## Máquina de estados — resultados de cobro (el corazón del pedido)

Entrada: `status` + `status_detail` de `/v1/payments`. Se aplica igual en alta (CIT), cron (MIT) y
webhook (idempotente por `payment_id` + `billing_charges`).

| status / status_detail | Alta (CIT) | Recurrente (MIT) |
|---|---|---|
| `approved` | `active`, `next_charge_at=+1mes`, guardar tarjeta, limpiar dunning | igual: extender +1 mes, `retry_count=0`, limpiar dunning |
| `in_process` / `pending` (`pending_challenge` 3DS) | esperar challenge/webhook; sin acceso aún | esperar webhook; sin cambiar estado |
| `rejected` · `cc_rejected_insufficient_amount` (sin fondos) | no dar acceso; pedir reintento/otra tarjeta | `past_due` + gracia; email "sin fondos"; **reintentar** en el schedule |
| `rejected` · `cc_rejected_call_for_authorize` | mostrar "autorizá con tu banco y reintentá" | `past_due`; email "autorizá con tu banco"; reintentar |
| `rejected` · `cc_rejected_card_disabled` | pedir otra tarjeta | `past_due`; email "tarjeta deshabilitada, cambiala"; **no** reintentar la misma, esperar cambio |
| `rejected` · `cc_rejected_bad_filled_*` | error de datos → reingresar | no debería pasar en MIT (sin CVV); si pasa → cambio de tarjeta |
| `rejected` · `cc_rejected_high_risk` | pedir otra tarjeta / reintentar 1 vez | `past_due`; reintentar 1 vez; si persiste → cambio de tarjeta / revisión |
| `rejected` · `cc_rejected_duplicated_payment` | tratar como idempotencia (mismo período) | no re-cobrar; ya hay cargo del período |
| `rejected` · `cc_rejected_max_attempts` | pedir otra tarjeta | `past_due`; frenar reintentos; email cambio de tarjeta |
| `rejected` · `cc_rejected_other_reason` (motivo desconocido) | reintentar/otra tarjeta | `past_due` + gracia; reintentar en schedule |

**Reglas transversales:**
- **Primer cobro (alta) rechazado = sin acceso inmediato** (no regalar gracia sin historial de
  pago) — igual que hoy.
- **Gracia**: primer rechazo recurrente → `past_due`, `active` sigue true, `past_due_at=now`.
  Reintentos MIT en un **schedule propio** (p.ej. día 0, +2, +5, +8) dentro de `GRACE_DAYS=10`.
  Vencida la gracia → `past-due-enforcement` corta acceso (`active=false`).
- **Recuperación**: cualquier cobro `approved` (reintento o cambio de tarjeta) → `active`,
  limpiar `past_due_at` + claims de dunning + `retry_count`.
- **Cambio de tarjeta durante past_due** → cobro inmediato con la nueva; si aprueba, recupera.
- **Vencimiento de tarjeta**: job `card-expiry-reminder` (proactivo) + al rechazar por
  disabled/expired → forzar cambio de tarjeta.
- **Idempotencia**: cada intento usa `idempotency_key = tenant:period[:attempt]` y se registra en
  `billing_charges`; el webhook y el cron no duplican cobros.

---

## Verificación / QA
- Sandbox: tarjetas de test AR con nombre de titular = código de estado (`APRO`, `FUND`=sin
  fondos, `OTHE`, `CALL`, etc.) para ejercitar cada rama de la state machine.
- Validar: alta aprobada, primer cobro rechazado (sin acceso), cobro recurrente aprobado
  (extiende), rechazado (past_due+gracia+email correcto por motivo), reintento que recupera,
  cambio de tarjeta con recovery, 3DS challenge, vencimiento de gracia (corte).
- Correr `quality_evaluation` del MCP con un `payment_id` de test.
- `pnpm lint` + `tsc` + `pnpm test`; build front/back.

## Archivos afectados (estimado)
Backend: `modules/billing/mp.client.ts` (+Customers/Cards/Payments), `service.ts`, `webhook.ts`
(topic payment), `repository.ts`, `router.ts`, `schema.ts`, `constants.ts`, `db/global/schema.ts`
(+`0011`), `jobs/billing-charge.job.ts` (nuevo) + `scheduler.ts`, `jobs/billing-reconciliation.job.ts`,
`config/index.ts` (`BILLING_PROVIDER`), tests.
Frontend: reactivar `CardPaymentModal`/Bricks + `device_id`, form con DNI, manejo 3DS,
`useBillingStatus`, billing page, tipos.
