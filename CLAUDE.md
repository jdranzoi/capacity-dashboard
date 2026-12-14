# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

# capacity-dashboard — Project Instructions

**Product name:** Workforce Intelligence (Engineering Operations Intelligence Platform).

## What this repo is

Passive consumption interface for leadership and account management.
Not a replacement for the agent — the agent remains the power-user tool.

**Audience:**
- Leadership: aggregate utilization, bench rate, trend charts
- Account managers: project-level staffing view, SLA flags
- EM: quick read-only access when not at Claude Code workstation

**This repo does NOT own:**
- Agent skills or CLAUDE.md logic (those live in [capacity](../capacity/CLAUDE.md))
- MCP servers (those live in [capacity-mcp](../capacity-mcp/CLAUDE.md))
- Supabase schema migrations (those live in [capacity-mcp](../capacity-mcp/doc/SCHEMA_V2_PLAN.md))
- Any write path to the database (all writes come from [capacity-mcp](../capacity-mcp/CLAUDE.md) ingestion script)

## Tech stack

Next.js 16, React 19, TypeScript, Tailwind CSS v4, shadcn/ui (Base UI), TanStack Table, `nuqs` for URL state.
**Charts are hand-written SVG** — there is no chart library (see `.cursor/rules/svg-charts.mdc` before touching any chart).
Supabase Auth with Google OAuth for authentication (`@supabase/ssr`). Supabase (service role, server-side only) for all data reads.
Deployed on Vercel.

**Next.js 16 differs from training data** (see `AGENTS.md`): read the relevant guide in `node_modules/next/dist/docs/` before using an unfamiliar API. Notably, request interception lives in `proxy.ts` (exported `proxy` function), not `middleware.ts`.

## Commands

Package manager is **pnpm**.

| Task | Command |
|---|---|
| Dev server (localhost:3000, Google sign-in required) | `pnpm dev` |
| Production build — the pre-PR check | `pnpm build` |
| Type-check only | `pnpm exec tsc --noEmit` |
| Regenerate `lib/supabase/database.types.ts` from live schema | `pnpm db:types` (needs `supabase login` first) |

There is **no test runner and no lint script** configured. Verification is `pnpm build` plus checking the page in the running app. Data-heavy pages need a Supabase project that ingestion has populated.

Env: copy `.env.example` to `.env.local` (`NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `DASHBOARD_SYNC_*`, optional `JIRA_BASE_URL`).

## Caching and sync freshness

Loaders use `'use cache'` + `cacheTag` with tags from `lib/data/cache-tags.ts` (per-snapshot tags via `cacheTagSnapshot(id)`). Invalidation is centralized in `lib/cache/invalidate-dashboard-cache.ts`. When adding a loader, tag it with an existing tag or add a new one and register it in the invalidator, otherwise it will not refresh after a sync.

Refresh paths:
1. **Post-sync push:** `capacity-mcp` ingestion `POST`s `/api/revalidate` with `Authorization: Bearer $DASHBOARD_SYNC_REVALIDATE_SECRET`.
2. **Open tab poll:** the client polls `/api/sync-version`; on a new `sync_snapshot.id` it calls `/api/sync-notify`, then `router.refresh()`.

Shared snapshot resolution and paged Supabase reads live in `lib/data/` (`latest-sync-snapshot.ts`, `paged-query.ts`) — reuse them rather than re-querying `sync_snapshot` or hand-rolling pagination.

## Data store

**Single data store: Supabase.** The dashboard is a pure read-only Supabase consumer.

There is no SQLite cache, no sync orchestrator, no local database. All views read
directly from Supabase tables populated by the `capacity-mcp` ingestion script.

This is a firm architectural decision (D-009). Do not reintroduce SQLite or a local cache.

### Schema version

The dashboard targets **v2 tables exclusively** (D-019). The v1 snapshot tables (`worklogs_snapshot`,
`plans_snapshot`, `project_actuals_snapshot`, `capacity_baseline`, `fragmentation_snapshot`) are
dropped by capacity-mcp migration 027 (D-027); the MCP agent tools read v2 as well. After that
migration is applied, run `pnpm db:types` so they leave `lib/supabase/database.types.ts`.

### v2 table inventory (read-only)

#### Dimension tables

| Table | Purpose |
|---|---|
| `dim_person` | Team members; carries `role_id FK → dim_role`, `zone_id FK → dim_zone` |
| `dim_project` | Project registry; `project_type` is raw Jira category (lowercase); `is_commercial` derived at sync (**D-011**). Dashboard reads these columns — never infer from `project_key`. `status`: `active`; `closed` ends a non-commercial project; `completed` / `cancelled` end a commercial one (D-033). Project views list every status with an Active filter. |
| `dim_project_type` | Project type vocabulary `(key, label, is_commercial)` (D-033). The dashboard takes type filters, groups and labels from it (`lib/data/load-project-types.ts`) — never hardcode a type list. |
| `dim_role` | Controlled role vocabulary: `(id, key, label)` — keys: `fsd`, `fed`, `qa`, `pm`, `tl`, `ux`, `ua` |
| `dim_zone` | Holiday zones: `(id, key, label)` |
| `dim_holiday` | Company-observed holidays with `zone_id FK → dim_zone` |
| `dim_date` | Date spine for calendar joins |
| `dim_issue` | Jira issues (MCT Training first consumer); taxonomy arrays + Original Estimate |

**D-021 (formal model):** No denormalized text copies of FK-target values (e.g. dropped `dim_person.role` / `zone` / `team`, `dim_project.client`). Join `dim_role`, `dim_zone`, etc. See `capacity/doc/DECISIONS.md`.

**D-011 (project type & commercial):** `dim_project.project_type` stores raw Jira `projectCategory.name` (lowercase). `dim_project.is_commercial` and stamped `fact_worklogs.is_commercial` come from ingestion (`COMMERCIAL_CATEGORIES` in capacity-mcp). **Commercial vs non-commercial logged hours** use `is_commercial`, not `project_type`. **`is_billable`** on worklogs is Tempo-derived (`billable_seconds > 0`) — independent of commercial. PTO is still `project_key = 'HR'`. Do not classify from project key in dashboard loaders.

#### Sync anchor

| Table | Purpose |
|---|---|
| `sync_snapshot` | One row per sync run (GitHub Actions or manual trigger). FK anchor for all snapshot fact tables. Use the latest `snapshot_id` per `(person_id, month_date)` for current-state views. |

#### Fact tables

| Table | Model | Unique key | Notes |
|---|---|---|---|
| `fact_worklogs` | Upsert (no `snapshot_id`) | `(person_id, project_id, log_date)` | Individual worklog entries; `is_commercial` stamped at sync; `is_billable` from Tempo. Use for logged/billable totals and commercial split. |
| `fact_plans` | Snapshot per sync | `(snapshot_id, person_id, project_id, issue_id, month_date)` | Planned hours per person per project per month. `plan_kind`: `delivery` \| `pto` (HR) \| `reserved` (PRE). Holds the capacity population plus contractors; `in_population` marks the population (D-035). **Planned** = delivery rows with `in_population`: filter with `DELIVERY_PLAN_FILTER` (`lib/data/delivery-plan-filter.ts`), never `is_pto = false` (D-029). Project-level views use `PROJECT_DELIVERY_PLAN_FILTER` (contractors included, like their worklogs) |
| `fact_pto_plan` | Snapshot per sync | `(snapshot_id, tempo_plan_id)` | HR plan items; source of planned PTO from the sync day on (D-030) |
| `fact_capacity` | Snapshot per sync | `(snapshot_id, person_id, month_date, source)` | Zone-adjusted net capacity over employed days; `employed_from` / `employed_through` = employed span of the month (D-034, null = whole month). Elapsed capacity is clipped to that span (`employedSpanByPerson`). |
| `fact_project_actuals` | Snapshot per sync | `(snapshot_id, project_id, month_date)` | Aggregate logged + billable hours per project |
| `fact_fragmentation` | Snapshot per sync | `(snapshot_id, person_id, month_date, source)` | Pre-computed fragmentation flags |
| `fact_bench` | Pre-computed per sync | `(snapshot_id, person_id, month_date)` | `availability_hours` is a generated column (`net_capacity_hours - planned_hours`) |
| `fact_month_ops` | Upsert | `(person_id, month_date)` | Derived month rollup (D-026): net/logged/commercial/PTO hours + `elapsed_net_weekdays`. Headcount = rows of the month (the capacity population, net capacity 0 included — D-034). |
| `fact_month_projects` | Upsert | `(project_id, month_date)` | Distinct projects with non-PTO logged hours (`logged_hours`, contractors included). `population_commercial_hours` / `population_non_commercial_hours`: capacity population only, sum to `fact_month_ops` commercial / non-commercial (migration 033). Join `dim_project` for `project_type`. |
| `dim_issue` | Upsert | `(project_id, issue_key)` | Jira issues; first consumer MCT Training. Arrays: fix_versions, components, labels. Estimate on the ticket. |
| `fact_issue_worklogs` | Upsert | `(issue_id, person_id, log_date)` | Tempo hours at issue grain. Do not merge with `fact_worklogs`. |

Write access: `audit_log` only (one row per `/api/chat` call).

### Query patterns by view

| View | Primary tables | Filter axes |
|---|---|---|
| Utilization by role/month | `fact_worklogs`, `fact_capacity`, `dim_person`, `dim_role`, `dim_date` | year, month, role, person |
| Net capacity available | `fact_capacity` (latest `snapshot_id`) | role, month, source |
| Project status | `fact_project_actuals`, `dim_project` | type, name, status, month |
| Bench grid | `fact_bench` (latest `snapshot_id`) | role, month |
| Fragmentation | `fact_fragmentation`, `fact_plans`, `dim_person`, `dim_project` | role, month, source |
| Same-period YoY | any fact table | `month_date` range spanning multiple years |
| Capacity Overview YoY + monthly breakdown | `fact_month_ops`, `fact_month_projects`, `dim_role`, `dim_project` | year; Projects card joins `is_commercial` (and type) on `dim_project`; matrix: quarters/year sum hours, average headcount, ratios of summed hours; rows expand by role (`fact_month_ops.role_id`) or by project type (`fact_month_projects` population hours); months after the current one (through December of next year, up to the sync horizon) come from the latest snapshot's `fact_capacity` + delivery `fact_plans`; a separate Contractors block (planned from `in_population = false` plans of each month's `source_capacity_snapshot_id`, logged from contractor worklogs; rows expand by person, then project) sits outside every KPI; PTO cells of synced months list in a tooltip the logged PTO (`fact_worklogs.is_pto`) left out by the month's canonical `fact_capacity` rules, with the reason (`lib/domain/pto-exclusions.ts`) |
| Utilization trend (intra-month) | `fact_project_actuals` filtered by `snapshot_id` | project, month |
| Overview (weekly cards on `/`) | `sync_snapshot`, `fact_capacity`, `fact_plans`, `fact_worklogs` | `month_date`, `snapshot_id`, worklog `log_date` (see *Overview page (`/`) — weekly metrics*) |
| Training (`/projects/training`) | `dim_issue`, `fact_issue_worklogs`, `dim_person` | MCT children; month on worklog `log_date`; taxonomy arrays (fix versions → components → labels) |
| Training year (`/projects/training-year`) | `dim_issue`, `fact_issue_worklogs`, `dim_person`, `dim_role` | All years with hours; same-period KPIs, role charts, and table; version/area charts vs prior year; month, role, version and component slices |
| Project activity (`/projects/activity`) | `fact_month_projects`, `dim_project` | Month; optional type; project key opens Overview detail panel |

**Current snapshot pattern:** For current-state views, resolve the `snapshot_id` from `v_current_snapshot`
(`getLatestSyncSnapshot`), then join fact tables on that ID. It is the latest present-day sync (D-037): a
re-sync of a past month writes a newer snapshot that must not stand in for the present, so never order
`sync_snapshot` by date yourself. Per-month views use the month's canonical snapshot (`v_month_snapshot`,
`v_dashboard_month_options`). Never hard-code a snapshot ID.

### Overview page (`/`) — weekly metrics (implementation contract)

**Population:** every capacity KPI covers the people with a `fact_capacity` row for the snapshot month (in-scope roles, no contractors — D-028, D-032). `getMonthFactBundle` applies it to plans, worklogs and PTO. Project views read `fact_worklogs` directly and keep contractor hours.

**Code:** `lib/domain/workload-metrics.ts` (formulas), `mv_person_day` via `lib/data/load-month-fact-bundle.ts` (PTO per day), `lib/overview/elapsed-net-weekdays.ts` (elapsed weekdays − holidays − PTO), `lib/overview/load-weekly-overview.ts`, `lib/overview/prorate-to-weeks.ts`, `components/overview/weekly-headline-section.tsx`.

The overview shows one card per **ISO week** (Monday start) that overlaps the **reference month**. Each card lists, in order:

| Row | Data source | Rules |
|-----|-------------|--------|
| Net capacity | `fact_capacity` | Latest `sync_snapshot` row; filter `month_date` to the month; sum `net_capacity_hours` by `person_id` (add across `source` if multiple rows per person). **Prorate** the org total to the week: Mon–Fri count in (week `∩` month) / Mon–Fri count in full month. |
| Planned | `fact_plans` | Same `snapshot_id` and `month_date`. Delivery plans only (`DELIVERY_PLAN_FILTER`: no PTO, no PRE reservations). Sum `planned_hours` org-wide, same proration as net capacity. |
| PTO | `mv_person_day` (capacity-mcp migration 035) | D-030, computed in the view: HR worklogs before the latest sync day, HR plan items (`fact_pto_plan`, recurrence expanded) from that day on; working days of the person's zone inside the employed span only; capped at 8h per day. Bucketed by date to the ISO week. The month total equals `sum(fact_capacity.pto_hours)`. |
| Billable / Logged | `fact_worklogs` | Non-`is_pto` rows: `billable_seconds` / `logged_seconds` to hours. Uses the MTD/sync worklog date cap below. |

**Weekly detail table — Utilization (derived row):** Org-level **logged utilization vs prorated net capacity** for each ISO week and for the MTD totals column. **Billable** is not used here — billable vs logged is **efficiency** (`billableVersusLoggedEfficiencyPct`), not utilization.

| Scope | Formula |
|---|---|
| Per week | `(logged_hours_week / net_capacity_hours_week) * 100`. Values rounded to the **nearest integer** for display (`roundDisplayStat` / shared formatters). When logged or net capacity for that cell is zero or negative, the UI shows an em dash (consistent with zero logged hours as empty). |
| MTD total column | `(sum of logged_hours across weeks shown) / (sum of net_capacity_hours across those weeks) * 100` — ratio of **summed** hours, not the average of weekly percentages. |

**Capacity fill** (weekly detail table row and org KPI): logged vs prorated net capacity at org roll-up. Implementation: `capacityFillPct` in `lib/domain/workload-metrics.ts`.

**Utilization** is a ratio of sums (D-032): **`loggedUtilizationPct(sum logged, sum elapsed capacity)`**. Elapsed capacity per person = `elapsed_net_weekdays × 8`, where **`elapsed_net_weekdays`** = weekdays through `asOf` − zone **`dim_holiday`** weekdays − PTO hours / 8 (`elapsedNetWeekdaysForPerson`). The same function serves person rows, roles, the org and multi-month ranges. Never average per-person percentages.

**Worklog `log_date` cap (billable + logged only):** `min(calendar end of month, start-of-day of last sync `sync_snapshot.created_at`, start of today)` so MTD and sync freshness stay consistent. Snapshot facts are **full-month** v2 values; they are not clipped to that day cap. **PTO** hours are full-month (see the PTO row above); only the elapsed-capacity calculation clips them to `asOf`.

**Proration note:** The split uses **calendar** Mon–Fri only (see `prorate-to-weeks.ts`). It does not yet use per-zone `dim_holiday` or `net_working_days` from `fact_capacity` to split within the month. If that alignment is required, change the weight function and update this section.

## Authentication

Supabase Auth with Google OAuth (Mira Commerce Google Workspace). See D-018.
Authentication is handled via `@supabase/ssr`. No Clerk — Clerk was evaluated and rejected (D-018).

Two clients:
- `createAuthClient` — anon key, session reads
- `createServiceClient` — service role key, all data reads (server-side only)

Roles are stored in `auth.users.raw_app_meta_data` as `{ "role": "admin" | "leadership" | "account_manager" }`.
Use `app_metadata` (not `user_metadata`) — it is immutable by the authenticated user.

| Role | Access |
|---|---|
| `admin` | All data — EM |
| `leadership` | All aggregate views |
| `account_manager` | Project-level only (filtered context) |

All routes require authentication. No public pages. Session is validated in `proxy.ts` → `updateSession` (`lib/supabase/middleware.ts`). Supabase clients live in `lib/supabase/server.ts` and `lib/supabase/client.ts`.

## Platform roadmap and resume point

**Before building or extending a section, read:**

| Doc | Purpose |
|---|---|
| [docs/PROJECT_STATUS.md](docs/PROJECT_STATUS.md) | **Resume here** — current phase, next subplan, route/code mapping |
| [docs/PLAN_MASTER.md](docs/PLAN_MASTER.md) | Master plan SP-0–SP-7: scope, data availability, implementation steps |
| [docs/SP2_CAPACITY_PLAN.md](docs/SP2_CAPACITY_PLAN.md) | **Active** — Capacity sub-section tracks (isolated loaders/components per route) |
| [docs/NAVIGATION_FUNCTIONAL.md](docs/NAVIGATION_FUNCTIONAL.md) | IA spec: Level 1/2 nav, mental model, role access, Phase 2 items |

**Implementation order:** SP-0 (navigation) is the hard dependency for all Phase 1 sections. Do not add new top-level routes outside the target structure without updating these docs.

**Current milestone:** always take it from [docs/PROJECT_STATUS.md](docs/PROJECT_STATUS.md) ("Next work") — do not rely on a copy here. After completing a subplan milestone, update that file's checklist and its "Last updated" line.

## Navigation (target) vs routes (today)

Each Level 1 section answers one question (see `NAVIGATION_FUNCTIONAL.md`).

| Section | Question | Target route | Phase |
|---|---|---|---|
| Overview | How healthy is the org? | `/` | 1 |
| Capacity | Can we absorb work? | `/capacity` | 1 |
| Teams | Which teams are healthy? | `/teams` | 1 |
| Projects | Which deliveries are at risk? | `/projects` | 1 |
| Insights | What requires intervention today? | — | 2 (deactivated; `/flags` is proto) |
| Reports | What does the trend look like historically? | — | 2 (deactivated) |

**Ask** (`/ask`) is a transversal utility — not a domain. It sits at the bottom of the sidebar, separated from Level 1 items. Calls `/api/chat` (C-004) — **not yet implemented** (no `app/api/chat` route exists).

**Pipeline (Zoho CRM):** pre-sales data is out of scope for Phase 1; when integrated it becomes part of Projects (see `NAVIGATION_FUNCTIONAL.md`).

### Routes in code (post–SP-0)

| Route | Content |
|---|---|
| `/` | Overview — weekly cards, KPIs, charts (*Overview page — weekly metrics*) |
| `/capacity` | Capacity section; Level 2 nav; sub-routes are shells → redirects to `/capacity/overview` |
| `/teams` | Teams utilization dashboard (migrated from `/team`) |
| `/teams/*` | Other Teams sub-sections — placeholders until SP-4 |
| `/projects` | Projects section; Level 2 shells → redirects to `/projects/portfolio` |
| `/ask` | Agent query interface (sidebar utility) |
| `/team` | Redirect → `/capacity/utilization` (legacy alias) |
| `/flags`, `/pipeline` | Redirect → `/` (legacy; SP-6 / Zoho future) |

**Navigation config:** `lib/navigation/section-nav-config.ts` · **Sidebar assembly:** `lib/navigation/sidebar-nav-config.ts` · Level 2 items live in the left sidebar under group headers (Capacity, People, Teams, Projects).

## Frontend design system

### Required skills — invoke before any UI work

Before writing or modifying any component, layout, or styling, invoke these three skills in order:

1. `/frontend-design` — commits to the aesthetic direction and guards against generic output
2. `/next-best-practices` — enforces RSC boundaries, async patterns, and file conventions
3. `/next-cache-components` — determines which server components get `'use cache'` and at what profile

Do not skip these even for small changes. They are the source of truth for how this UI is built.

### Established aesthetic direction

**Refined utilitarian dark-first.** Vercel-adjacent: monochromatic, high-contrast, data-legible.

- **Font:** Inter for UI sans text; JetBrains Mono for monospace (both via `next/font/google`). Do not add a second display font beyond this pairing.
- **Color space:** oklch throughout. All palette changes go in `app/globals.css` CSS custom properties only — never inline color values in components.
- **Dark mode:** default. The `<html>` element carries the `dark` class at root layout level.
- **Accent:** neutral (white-ish on dark, charcoal on light). No colored accents unless a specific data status demands it (e.g. `--destructive` for risk flags).
- **Borders:** hairline only — `oklch(1 0 0 / 8%)` on dark, `oklch(0.88 0 0)` on light. No heavy dividers.
- **Spacing:** generous negative space in content areas; tight, precise spacing within components.
- **Motion:** CSS transitions only (`transition-[width]`, `transition-colors`, `duration-150–200ms`). No Motion library unless a specific interaction cannot be done in CSS.

### Design constraints — what not to do

- Do not use Geist, Roboto, Space Grotesk, or any font other than Inter / JetBrains Mono for this app
- Do not use purple gradients, colorful card backgrounds, or bright accent palettes
- Do not inline color values — all colors come from CSS custom property tokens
- Do not add decorative illustrations, icons-as-art, or background textures unless explicitly requested
- Do not introduce new animation libraries (Framer Motion, Motion) for simple transitions
- Do not break the monochromatic palette for non-semantic reasons

### Sidebar collapse/expand pattern

The sidebar uses a CSS-variable-driven width transition. State is managed in a React context.

- `components/layout/sidebar-context.tsx` — `SidebarProvider` (`'use client'`) + `useSidebar()` hook; persists to `localStorage`
- `components/layout/sidebar.tsx` — reads `useSidebar()`; width driven by `--sidebar-w` / `--sidebar-w-collapsed` vars; labels fade out when collapsed; toggle button lives at sidebar bottom
- `app/(dashboard)/layout.tsx` — wraps children in `SidebarProvider`; provider is the only client boundary in the layout shell
- CSS vars: `--sidebar-w: 240px`, `--sidebar-w-collapsed: 52px`, transition `180ms cubic-bezier(0.4,0,0.2,1)`
- **Vercel-style nav:** Level 1 root list with chevrons; Level 2 drill-in when inside a domain (`resolveActiveSidebarGroup`). Back control returns to root nav (Overview).

The `Header` and all page content remain Server Components — they are passed as `{children}` props through the client provider, not rendered inside it.

### RSC and caching conventions

Enable PPR in `next.config.ts`:
```ts
const nextConfig = { cacheComponents: true }
```

| Component type | Directive | Profile |
|---|---|---|
| Auth session checks (layout, header) | none — must be fresh | — |
| Sync status, last-run metadata | `'use cache'` | `cacheLife('minutes')` |
| Aggregate data (capacity, bench, plans) | `'use cache'` | `cacheLife({ stale: 120, revalidate: 300 })` |
| Per-user or session-scoped data | extract outside cache, pass as arg | — |

Never put `cookies()` or `headers()` inside a `'use cache'` function. Extract at the Server Component level and pass as props.

### Display statistics (KPIs)

All **user-visible** headline statistics (hours, utilization and efficiency percentages, shares in donuts, weekly table roll-ups) use **whole numbers**, **rounded to the nearest integer** (`Math.round` via `roundDisplayStat` in `lib/format/display-stats.ts`). Do not add fractional digits in components unless a documented exception exists. Documented exception: per-day hours in the Capacity Overview PTO exclusions tooltip keep up to two decimals.

- Prefer **`fmtHoursKpi`**, **`fmtPct`**, and **`fmtHoursCell`** from `lib/overview/overview-metrics.ts` for text output.
- Loaders that feed those views (e.g. `load-weekly-overview`) normalize hour payloads with the same rounding so tables and charts stay aligned with labels.

Internal formulas may use floating-point until the display boundary; contracts such as **C-005** remain the source of truth for formal utilization math.

### Component authoring rules

- All styling via Tailwind utility classes + `cn()` (clsx + tailwind-merge). No `style={{}}` props for colors or spacing.
- Variants via CVA (`class-variance-authority`). Never branch on props with inline ternaries for more than one class.
- Use `data-slot` attributes on compound component parts so parent selectors can target them.
- `@container` queries for card-internal responsive layouts (already established in `components/ui/card.tsx`).
- Skeleton states use `components/ui/skeleton.tsx` — do not add new loading primitives.
- **Coming-soon placeholders:** full-page unbuilt routes use `*ComingSoonPage` (`data-slot="*-coming-soon-page"`); inline card placeholders use `*ComingSoonCard` (`data-slot="*-coming-soon-card"`).
- **Entity data tables** must be sortable and filterable per column via TanStack Table + shared `components/ui/data-table/*` (`interactive-data-table.tsx`, sortable headers, column filter inputs). Exempt fixed pivot matrices (e.g. Overview weekly detail metrics × weeks).
- New page-level data components go in `components/<section>/` mirroring the app route (e.g. `components/overview/`, `components/teams/`, `components/projects/`).

## Code organisation

### `components/`

| Folder | What lives here |
|---|---|
| `components/ui/` | Reusable UI primitives — no business logic, no Supabase calls (e.g. `kpi-metric-card`, `headcount-bar-chart`, `skeleton`, `data-table/*`) |
| `components/layout/` | Layout-level shells: sidebar, header, providers |
| `components/<section>/` | Section-specific data components mirroring the app route (`overview/`, `capacity/`, `teams/`, `people/`, `projects/`) |
| `components/<section>/_shared/` | Components shared across sub-routes within a section (e.g. `capacity/_shared/role-analytics-table.tsx`) |

Do not create `components/dashboard/` or any other catch-all folder — reusable UI primitives belong in `components/ui/`. Section-specific components belong in `components/<section>/`.

### `lib/`

The `lib/` tree has four tiers. **Do not mix tiers** — a Supabase loader does not belong in `lib/domain/`; a pure formula does not belong in a section folder.

| Tier | Folder(s) | Rules |
|---|---|---|
| **Pure formulas** | `lib/domain/` | No I/O. Cross-section business rules, KPI formulas, KPI contracts. Used by loaders, components, and tests alike. |
| **Section data layer** | `lib/capacity/`, `lib/overview/`, `lib/teams/`, `lib/projects/` | Supabase loaders and route-scoped aggregations. Mirrored sub-folder structure matches `app/(dashboard)/`. |
| **Cross-cutting data** | `lib/workforce/`, `lib/data/` | Roster/person logic and shared data infrastructure (snapshot resolution, paged queries, cache tags) used by multiple sections. |
| **Infrastructure** | `lib/table/`, `lib/format/`, `lib/ui/`, `lib/navigation/`, `lib/supabase/`, `lib/cache/`, `lib/dev/` | No business logic. Framework glue, formatting utilities, navigation config, Supabase client setup. `lib/dev/` is development-only (e.g. `perf-log.ts` no-ops in production). |

**KPI contracts** (e.g. `capacity-kpi-contract.ts`) belong in `lib/domain/` — they are cross-section definitions, not section-specific. Do not place them in a section folder.

## Security rules (non-negotiable)

- `ANTHROPIC_API_KEY` in Vercel env vars only — never in client bundle
- `SUPABASE_SERVICE_ROLE_KEY` in Vercel env vars only — never in client bundle
- No direct browser calls to Tempo, Zoho, Supabase, or Claude API
- All external calls go through Next.js API routes or server components
- Authentication required on all routes — no public pages
- Role-based data scoping: `account_manager` receives filtered context

## `/api/chat` contract (C-004)

```
POST /api/chat
Request:  { "message": string, "userRole": "admin | leadership | account_manager" }
Response: { "response": string }
```

- Supabase Auth session required — unauthenticated requests return 401
- Every call writes a row to Supabase `audit_log` (userId, timestamp, message summary)
- Role limits what data context the agent can reference in its response

## Utilization formula (C-005)

```
billable_utilization = billable_hours / (monthly_target × days_elapsed / total_working_days)
```

Must match `capacity/SKILL.md` exactly. If this formula changes, update `capacity/doc/CONTRACTS.md`
and `capacity/doc/DECISIONS.md` before changing any code here.

**Overview workload KPIs** (logged utilization, productivity, efficiency, weekly billable vs capacity, capacity-share ratios) live in `lib/domain/workload-metrics.ts`; keep UI and loaders free of duplicated formulas. **Display** of those KPIs uses integer rounding via `roundDisplayStat` and the shared formatters in `lib/overview/overview-metrics.ts` (see *Display statistics (KPIs)*).

**Utilization ops KPIs** use `components/capacity/_shared/capacity-ops-kpi-columns.tsx`: net vs elapsed capacity, commercial vs non-commercial logged hours, capacity fill (`logged / net capacity`), utilization (`logged / elapsed capacity`, ratio of sums), commercial utilization (`commercial hours / elapsed capacity`). **Capacity Overview** shows the same measures per month, quarter and year in its monthly breakdown matrix (`lib/capacity/overview/build-capacity-year-grid.ts`), plus planned hours and planned utilization (`planned / net capacity`). Tempo billable hours are not a headline KPI on those pages.

## Cross-repo coordination — READ FIRST

Before making any decision that crosses repo boundaries, consult the central registry in the `capacity` repo:

- **Decisions:** [capacity/doc/DECISIONS.md](../capacity/doc/DECISIONS.md)
- **Contracts:** [capacity/doc/CONTRACTS.md](../capacity/doc/CONTRACTS.md)

Contracts this repo consumes:
- **C-003** — Supabase schema (v2 tables; read-only except `audit_log`)
- **C-004** — Claude API proxy (this repo owns the implementation)
- **C-005** — Utilization formula (must match [capacity/SKILL.md](../capacity/) exactly)

**If you change the utilization formula or the `/api/chat` contract:**
1. Update `capacity/doc/CONTRACTS.md` first
2. Note the change in `capacity/doc/DECISIONS.md` if architectural

## What NOT to do

- Do not write to any Supabase table other than `audit_log`
- Do not add a SQLite database, local cache, or sync orchestrator (D-009)
- Do not add API keys or secrets to any file that could be committed
- Do not make external API calls from client components
- Do not add agent reasoning logic to the dashboard — keep it as a thin consumer
- Do not hard-code `snapshot_id` values — resolve the current one from `v_current_snapshot`
- Do not use Clerk — authentication is Supabase Auth with Google OAuth (D-018)
- Do not write context or documents in any language other than English
- Avoid usage of emojis
- Do not leave dead code: no `@deprecated` markers, unused fields, or "for later" stubs. When something becomes unused, delete it and its references in types, loaders, components and docs in the same change.
- Comment business rules only (domain meaning, formula intent, data-source contracts, non-obvious edge cases) — not implementation history or what the code already says.
