# AutoParts Demo

Fictional portfolio project by **GreenJenckens**: a full-stack auto-parts storefront,
internal CRM, and API, with PostgreSQL-backed operational workflows.

## Included

- Buyer storefront: part-search, catalog, customer account, cart, checkout,
  vehicle garage, and request workflows.
- CRM: catalog, quotes, orders, warehouse, users/roles, finance, document workflow,
  integration configuration and reporting.
- API: Fastify, validation, sessions, RBAC, audit, background jobs; Drizzle schema
  and migrations; interfaces and adapters for external integrations.
- TypeScript/React/Vite frontend, shared components, unit/integration tests,
  and local browser-test harness.

This is a fictional demonstration, not a live parts seller, not its private
history, customer records, supplier accounts or production infrastructure.
All addresses, contacts and fixtures are examples. Vehicle-prefix lookup uses three fictional examples; document-template labels are generic demo entries. Do not enter personal or
payment details in the demo. The generated legal pages are not legal documents.

## Local setup

Recommended: Node.js 22 or newer, pnpm 11.28.10, PostgreSQL 17 (or Docker Compose).
Install dependencies with `pnpm install --frozen-lockfile`.

1. Copy `.env.example` to `.env` locally. Create a new strong
   `AUTOPARTS_DB_PASSWORD` and place the URL-encoded password in
   `DATABASE_URL`. Set a separate new `SEED_PASSWORD` (12+ characters).
   Never commit the resulting file.
2. Start a dedicated demo database: `pnpm db:up`. Alternatively, create a
   PostgreSQL database named `autoparts_demo` on loopback port 55492 with
   your own local database credentials.
3. Run `pnpm db:migrate` then `pnpm db:seed` to create fictional demo accounts.
   Use the locally chosen seed password; the seed command displays the example
   account emails and generated company ID. Set the printed ID as `SITE_COMPANY_ID`
   in your local `.env` if you want the storefront backed by the seeded company.
4. In separate local terminals run `pnpm dev:api`, `pnpm dev:crm`,
   and `pnpm dev:site`. Open CRM at http://127.0.0.1:5173 and site at
   http://127.0.0.1:5174. API is on loopback port 3001.
   The local worker (`pnpm --filter @autopartsdemo/api dev:worker`) is optional.

With no live flags the runtime accepts only a dedicated local demo database,
binds to loopback, blocks outbound TCP connections and external DNS from the server process except the local DB connection, and wraps
supplier order submission as read-only. AI is off by default. The storefront
can display example pages without any actual supplier, mail, payment or AI account.

## Integration adapters

The source code retains protocol adapters, not previous supplier connections.
Use `.env.integrations.example` for names of optional configuration values.
Real connections require deliberate runtime opt-in (`AUTOPARTS_DEMO_ENABLE_LIVE=true`
and `LIVE_MODE=true`), your own credentials, and explicit
`LIVE_ALLOW_ORDERS=true` for supplier order submission. Treat a live deployment
as a new installation: review each endpoint, credentials, permissions,
security, legal terms, and data protection independently.

Do not use the default demo mode as a production deployment. The demo guard is an application-level precaution, not an operating-system network sandbox; run untrusted extensions in an isolated environment.

## Verification

Run `pnpm typecheck`, `pnpm build`, and `pnpm test`.
Database integration tests must use a separate local database named
`autoparts_demo_test` and an explicit sanitized `DATABASE_URL`.
Browser E2E tests require Playwright Chromium and a dedicated local test database. Set E2E_DATABASE_URL to autoparts_demo_test (database user demo_user, same local port), and SEED_PASSWORD to a new local password. The preparation script recreates only that exact test database using ICU ru-RU on PostgreSQL 17.
No test should contact actual suppliers or payment systems.

## License

MIT for the original software; see LICENSE and THIRD-PARTY-NOTICES.md for
redistributed fonts and third-party dependency notice.
