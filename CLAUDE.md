# CLAUDE.md — estetica-api

## What this project is
Backend for EstéticaOS: multi-tenant SaaS for aesthetic clinic management.
Fastify + TypeScript + Drizzle ORM + PostgreSQL.
Each tenant (clinic) has its own PostgreSQL schema.

## Exact stack
- Runtime: Node.js 20
- Framework: Fastify 4
- ORM: Drizzle ORM with drizzle-kit for migrations
- DB: PostgreSQL 16
- Auth: @fastify/jwt for tokens, bcrypt for passwords
- Validation: @sinclair/typebox (integrated with Fastify natively)
- Testing: Vitest
- Linting: ESLint + Prettier

## Folder structure
```
src/
├── config/           # env vars, constants
├── db/
│   ├── global/       # global tables schema (tenants, users)
│   ├── tenant/       # per-tenant tables schema (clients, appointments, etc)
│   ├── migrations/   # drizzle-kit generated files
│   └── index.ts      # connection and exports
├── lib/
│   ├── tenant.ts     # tenant resolution middleware
│   ├── auth.ts       # auth helpers
│   └── errors.ts     # global error handlers
├── modules/
│   ├── auth/
│   ├── appointments/
│   ├── clients/
│   ├── treatments/
│   ├── packages/
│   ├── employees/
│   ├── cash-register/
│   ├── sales/
│   ├── products/
│   ├── reports/
│   └── settings/
├── types/            # shared exportable types
│   └── index.ts
└── server.ts         # entry point
```

Each module has: `router.ts`, `service.ts`, `schema.ts` (TypeBox), `repository.ts`.

## Language standard — English only
All code identifiers, DB names, and API fields must be in English. No exceptions.

### DB naming
- Table names: `employees`, `treatments`, `clients`, `packages`, `package_treatments`, `appointments`, `appointment_payments`, `package_payments`, `products`, `product_sales`, `sale_payments`, `settings`, `cash_registers`, `cash_expenses`
- Column names: English snake_case (`first_name`, `payment_status`, `opening_balance`, etc.)
- Enum values: English (`morning`/`afternoon`/`both`, `present`/`absent`/`expected`, `cash`/`transfer`/`debit`/`credit`/`mercadopago`, `paid`/`unpaid`/`partial`/`covered_by_package`, `full_payment`/`per_session`, `change`/`expense`)
- No Spanish column names, table names, or enum values ever

### TypeScript naming
- Variables, functions, types, interfaces: English camelCase/PascalCase
- File names and directory names: English (`employees/`, `cash-register/`, etc.)
- Error codes: English (`APPOINTMENT_OVERLAP`, `PACKAGE_EXHAUSTED`, `CASH_REGISTER_CLOSED`, etc.)
- Request/response body fields: English (`firstName`, `paymentStatus`, `totalSessions`, etc.)

### What may remain in Spanish
Only user-facing strings: error messages shown to end users, email body text.
Example: `throw new AppError(409, 'APPOINTMENT_OVERLAP', 'La camilla ya está ocupada')` — the code is English, the message is Spanish.

## Async conventions
All I/O operations must be non-blocking and async. Never block the event loop.

- **Always use `await`** for DB queries, file I/O, external API calls, crypto operations.
- **Independent operations run in parallel** with `Promise.all()` or `Promise.allSettled()` — never await them sequentially if they don't depend on each other.
  ```ts
  // Wrong — sequential, slower
  const a = await repo.findA(db);
  const b = await repo.findB(db);

  // Correct — parallel
  const [a, b] = await Promise.all([repo.findA(db), repo.findB(db)]);
  ```
- **Fire-and-forget side effects** (email sending, cache invalidation, logging) use `.catch()` to swallow errors without blocking the response:
  ```ts
  sendEmail(to, token).catch((err) => console.error('[email]', err));
  ```
- **Atomic DB operations** (multi-table writes, payment recording) use `db.transaction()`.
- **No `setTimeout` or `setInterval`** for polling — use proper async patterns.
- Never use synchronous Node.js APIs (`fs.readFileSync`, `crypto.randomBytes` without callback, etc.) in request handlers.

## Code rules
- Always strict TypeScript (`strict: true` in tsconfig)
- Never `any`. Use `unknown` and validate if the type is unclear.
- All endpoints have TypeBox schema for both request and response
- Errors are always thrown using the helper from `src/lib/errors.ts`
- DB queries always go in the module's `repository.ts`, never in service or router
- The service contains business logic, not direct queries

## Multi-tenant
- The tenant is resolved per request via path-based UUID in the URL (`/api/v1/:tenantId/...`)
- The middleware in `src/lib/tenant.ts` runs `SET search_path = tenant_xxx` before each query
- NEVER hardcode a tenant_id in queries. Always use the search_path.
- The global schema lives in `public`, tenant schemas are `tenant_[slug]`

## Required environment variables
```
DATABASE_URL=postgresql://user:pass@host:5432/estetica_os
JWT_SECRET=very_long_secret_here
NODE_ENV=development
PORT=3001
CORS_ORIGIN=http://localhost:3000
LOG_LEVEL=info   # optional. fatal|error|warn|info|debug|trace|silent (default info; 'silent' in test)
```

## Logging
Structured JSON logs via the shared Pino instance in `src/lib/logger.ts` (used by
Fastify and by non-request code via `moduleLogger(name)`). Request logs carry
`reqId` (+ `tenantId`/`userId` once auth/tenant resolve). Secrets are redacted
(`REDACT_PATHS`). Levels: `error` = unexpected failures; `warn` = handled-but-notable
(4xx, MP card rejections, best-effort failures); `info` = key state changes/mutations;
`debug` = granular steps (off in prod by default). Never put tokens/passwords/card
tokens/payer emails in messages — pass structured fields and rely on redaction.

## Commands
```bash
pnpm dev          # development with tsx watch
pnpm build        # compile to dist/
pnpm start        # production
pnpm db:generate  # generate migrations with drizzle-kit
pnpm db:migrate   # apply migrations
pnpm db:seed      # seed demo data
pnpm test         # vitest
pnpm lint         # eslint
```

## How to provision a new tenant (clinic)
1. Insert into `public.tenants`
2. Run `CREATE SCHEMA tenant_[slug]`
3. Apply all tenant schema DDL to the new schema
This is encapsulated in `src/lib/tenant-provisioning.ts`

## API conventions
- All endpoints under `/api/v1/`
- Success responses always `{ data: T }`
- Errors always `{ error: string, code: string }`
- Dates always ISO 8601 strings
- IDs always UUID v4
