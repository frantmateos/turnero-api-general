# turnero-api

Backend for a multi-tenant SaaS that manages aesthetic clinics: appointments, clients,
treatments, packages, cash register, sales, subscriptions and automated WhatsApp reminders.

Running in production. This repository is a public snapshot for portfolio review.

**Stack:** Node.js 20 · TypeScript (strict) · Fastify 5 · PostgreSQL 16 · Drizzle ORM · Vitest

| | |
|---|---|
| Modules | 23 |
| HTTP endpoints | ~204 |
| Database tables | 39 (31 per-tenant, 8 global) |
| Scheduled jobs | 16 |
| Tests | 187 across 16 suites |

---

## Architecture

### Schema-per-tenant isolation

Each clinic gets its own PostgreSQL schema (`tenant_<slug>`). Shared data — tenants,
users, subscriptions — lives in `public`.

```
Request  →  /api/v1/:tenantId/appointments
              ↓
         tenant middleware  →  resolves tenantId, SET search_path = tenant_acme
              ↓
         router (TypeBox schemas)  →  service (business logic)  →  repository (SQL)
```

Queries never filter by `tenant_id`. Isolation is enforced by `search_path` at the
connection level, so a missing `WHERE` clause cannot leak another clinic's data —
the failure mode is "no rows", not "wrong rows".

The tradeoff is migrations: schema changes must be applied to every tenant schema.
`src/db/tenant-migrate.ts` iterates all tenants and applies pending migrations
transactionally, tracking each one in a per-schema journal (26 migrations to date).

### Module layout

Every module under `src/modules/` follows the same four-file shape:

```
router.ts       route definitions, auth guards, TypeBox request/response schemas
service.ts      business logic, transactions, orchestration
repository.ts   all SQL — no queries live anywhere else
schema.ts       TypeBox contracts, shared between validation and generated types
```

The boundary is enforced, not aspirational: services never import `db` directly.

---

## Notable subsystems

**Payments and subscriptions (Mercado Pago)**
Plan-associated subscriptions via MP Preapproval — MP owns the recurrence engine.
Local state machine handles trial, active, grace and dunning transitions, with a
reconciliation job that recovers from missed or out-of-order webhooks. Webhooks
validate HMAC-SHA256 signatures and are idempotent against replay.

**Deposits / anti-no-show**
Clinics connect their own MP account via OAuth (`mp-connect`), then charge a deposit
at booking time. Payment confirmation auto-approves the appointment; a slot HOLD
prevents double-booking during the payment window.

**WhatsApp reminders (Meta Cloud API)**
Templated reminders with interactive confirm/cancel buttons. Inbound webhook maps
button replies back to the appointment and updates its status. Per-tenant opt-in,
delivery stats, and phone normalization to E.164.

**Public self-booking**
Per-tenant public booking link with a configurable slug. Availability is computed
from clinic hours, box/professional capacity, treatment duration and existing
appointments. Supports auto-confirm or request-to-approve, with WhatsApp OTP
verification for the client.

**Roles and permissions**
Owner / admin / staff per tenant, resolved through a single default-deny table in
`src/lib/permissions.ts`. Adding a route without declaring its permission denies it
by default rather than exposing it.

**Scheduled jobs**
16 cron jobs (`src/jobs/`) covering reminders, trial and past-due enforcement,
billing and deposit reconciliation, booking-request expiry and refresh-token purge.

---

## Engineering decisions worth calling out

- **TypeBox as the single source of truth.** Request validation, response
  serialization and TypeScript types all derive from one schema per endpoint.
  Fastify serializes responses from the same schema, so undeclared fields cannot
  leak out of a handler.
- **Errors are structured.** `AppError(status, code, message)` — a stable machine
  code for the client, a human message for the UI. No stringly-typed error handling.
- **Structured logging with redaction.** One Pino instance; request logs carry
  `reqId`, `tenantId` and `userId`. Token and credential paths are redacted at the
  logger level rather than trusted to call sites.
- **Money never touches a float boundary.** Amounts are Postgres `numeric`, carried
  as decimal strings end to end and normalized through one `toMoney` helper, so
  rounding happens in exactly one place instead of at every call site.
- **`strict: true`, no `any`.** Unknown shapes are `unknown` and validated.
- **Parallel by default.** Independent I/O runs under `Promise.all`; multi-table
  writes run in transactions.

---

## Running locally

```bash
pnpm install
cp .env.example .env        # set DATABASE_URL and JWT_SECRET
pnpm db:migrate             # global schema
pnpm db:seed                # demo tenant + sample data
pnpm dev                    # http://localhost:3001
```

```bash
pnpm test                   # vitest, 187 tests
pnpm lint                   # eslint
pnpm build                  # tsc → dist/
```

Tests run against a real PostgreSQL instance — each suite provisions and tears down
its own tenant schema, so there are no mocked repositories and no shared fixture state.

---

## API conventions

| | |
|---|---|
| Base path | `/api/v1/` |
| Success | `{ "data": T }` |
| Error | `{ "error": string, "code": string }` |
| Dates | ISO 8601 |
| IDs | UUID v4 |
| Auth | JWT access token + rotating refresh token |

Code, database identifiers and API fields are English throughout. Only end-user-facing
strings (error messages, email and WhatsApp copy) are in Spanish.

---

## License

All rights reserved. Published for review purposes; not licensed for reuse or
redistribution.
