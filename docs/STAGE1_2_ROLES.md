# Stage 1.2 — app roles in the dashboard

**Status:** PROPOSED (2026-11-20). Not started.
**Owner:** `capacity-dashboard`
**Related:** D-018 (Google Workspace sign-in), [capacity-mcp/doc/STAGE2_1_REMOTE.md](../../capacity-mcp/doc/STAGE2_1_REMOTE.md) (remote MCP uses the same role), `mcp_access` (capacity-mcp migration 035)

## Goal

One app role per user, assigned by an admin in the dashboard, read by both the dashboard and the remote `workforce-data` MCP. A signed-in user without a role sees nothing until an admin assigns one.

## State at the start (2026-11-20)

| Piece | Today |
|---|---|
| Sign-in | Google only (Email provider and new sign-ups disabled in Supabase Auth); Google client is Internal to the Mira Workspace |
| Role storage | `auth.users.raw_app_meta_data.role`, set by hand in Supabase |
| Enforcement | None. `proxy.ts` → `updateSession` checks the session only; any signed-in user sees every view |
| Role use | Label in the header (`components/layout/header.tsx`) |

## Roles

`admin`, `leadership`, `hr`, `pm`, `account_manager`, `sales`, `finance`. One role per user.

Dashboard access for now: any role sees every view. Per-role views are out of scope for this stage.

## Scope

1. **No role, no data.** `updateSession` reads `app_metadata.role`. A signed-in user without a known role is redirected to an access-pending page (no data loaders run). `/login`, `/auth/*`, `/oauth/*` and `/api/revalidate` stay reachable.
2. **Role management, admin only.** A page under the dashboard (for example `/admin/users`) lists users (email, role, created, last sign-in) and lets an `admin` set or clear a role. Server-side only, with the service role (`auth.admin.updateUserById` writing `app_metadata.role`). Every route and server action of the page checks that the caller is `admin`.
3. **Role vocabulary in one place.** A shared constant with the seven roles and their labels, used by the header, the gate and the admin page.
4. **Re-enable sign-ups.** Once scope 1 is live, turn "Allow new users to sign up" back on in Supabase Auth: a new Mira user signs in with Google, lands on access pending, and waits for an admin.

## Decisions to record

- **Write path.** The dashboard writes nothing but `audit_log` today. Writing `app_metadata.role` on `auth.users` (not a data table) needs an explicit decision in `capacity/doc/DECISIONS.md` before code.
- **Role change latency.** The role travels inside the JWT, so a change applies on the next token refresh (up to the JWT expiry, 1 h by default). Decide whether that is acceptable or the admin action also signs the user out.
- **Audit.** Whether role changes are written to `audit_log` (who changed whom, from and to).

## Verification

- A new Mira account signs in and sees only the access-pending page; no Supabase data query runs.
- After an admin assigns a role, the user sees the dashboard after the next refresh.
- A non-admin gets 403 on the admin page and its server actions.
- `pnpm build` passes.
