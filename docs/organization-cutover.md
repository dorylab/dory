# Organization Cutover

This repo now treats `better-auth` `activeOrganizationId` as the only runtime source of the current tenant context.

## What Changed

- Current tenant resolution now depends on `session.active_organization_id`.
- Runtime code no longer reads or writes `user.default_team_id`.
- Electron finalize/consume only propagate `activeOrganizationId`.
- The `user.default_team_id` column is removed by:
  - `apps/web/lib/database/postgres/migrations/0005_ambiguous_pride.sql`
  - `apps/web/lib/database/pglite/migrations/0005_wooden_nekra.sql`

## Deployment Order

1. Deploy the application code that writes `session.active_organization_id`.
2. Run the existing backfill migration:
   - `apps/web/lib/database/postgres/migrations/0004_dapper_snowbird.sql`
   This copies `user.default_team_id -> session.active_organization_id` for existing sessions.
3. Verify active sessions have `active_organization_id` populated.
4. Deploy the final strict-only code.
5. Run the drop-column migration:
   - `apps/web/lib/database/postgres/migrations/0005_ambiguous_pride.sql`

For local/pglite environments, apply the matching `0004_*` then `0005_*` migrations and keep `apps/web/lib/database/pglite/migrations.json` in sync.

## Operational Expectation

- Users with very old sessions created before the `0004_*` backfill may lose current workspace context.
- The safe recovery path is re-authentication so a fresh session is created with `activeOrganizationId`.
- Because tenant context is now strict, missing `activeOrganizationId` will surface as unauthorized or missing-workspace behavior instead of silently falling back.

## Verification

- `yarn workspace web run typecheck`
- `npx tsx --test apps/web/scripts/tests/current-organization.test.ts`

## Rollback Note

- Application rollback is only safe before applying `0005_*`.
- After dropping `user.default_team_id`, rolling back to code that still expects that column will fail.

## Organization RBAC rollout (0060)

1. Before enabling ownership transfers, run the query below on each installation. Resolve each returned organization with its administrator. The transfer endpoint rejects inconsistent ownership.
2. Apply the matching PostgreSQL or PGlite migration. Deploy the updated authority, permission readers, workers and clients with `DORY_CUSTOM_ROLE_ASSIGNMENT_ENABLED=false`. Existing organization IDs, URLs, sessions and built-in role keys remain valid.
3. Tell users that Viewer can open visible results and reports. Executing SQL or browsing source tables requires additional grants. Member retains SQL writes and needs a different role for Dory exports and organization audit. Database grants still apply independently.
4. Enable custom role assignment on the authority after Web, Desktop, CLI, MCP and Agent readers have been upgraded. Signed-in Desktop requires a reachable authority on each controlled request. Refresh the Desktop session to provision its authorization ticket.
5. For rollback, disable new custom assignments and invitation acceptance for custom roles. Reassign each affected member and cancel and reissue pending invitations with an explicitly selected built-in role. Verify the second query returns no rows before rolling back readers.

```sql
SELECT o.id, o.owner_user_id
FROM organizations o LEFT JOIN members m ON m.organization_id = o.id
GROUP BY o.id, o.owner_user_id
HAVING count(*) FILTER (WHERE m.role = 'owner') <> 1
    OR count(*) FILTER (WHERE m.role = 'owner' AND m.user_id = o.owner_user_id
                        AND coalesce(m.status, 'active') = 'active') <> 1;

SELECT 'member' AS source, organization_id, id, role FROM members
WHERE role NOT IN ('owner', 'admin', 'member', 'viewer')
UNION ALL
SELECT 'invitation', organization_id, id, role FROM invitation
WHERE status = 'pending' AND expires_at > now()
  AND role NOT IN ('admin', 'member', 'viewer');
```

### Feature-based roles

Migration 0062 copies an existing custom role’s workspace access to Work, Reports, schema comparisons and artifacts. Workspace readers also retain Agent run history. A new custom role starts with every feature off. Partial grants appear as custom access and survive edits to other features.

Upgrade the authority and all enforcement processes together, including standalone CLI and embedded Desktop servers, before assigning independent feature levels. Pause role edits during the upgrade. Older processes enforce the shared workspace grant and cannot enforce a split between Work and Reports. Before rolling back, explicitly reconcile custom roles that grant different levels for these features. Viewer now opens saved reports. Data Analyst can create Work and reports, run read-only queries and export results.
