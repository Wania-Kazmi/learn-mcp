// The tenant router: which database does this company's data live in?
//
// Most companies share one set of tables. An enterprise company has a
// database of its own. The answer is one row in the "tenants" table of the
// shared database (see db/migrations/0011_tenants.sql). A company with no
// row there is on the shared tier, which is where every company starts.
//
// This file is the one place that knows there are two kinds of company. The
// front door asks it once for each request, puts the answer into the tenant
// context, and forTenant opens that database. No tool ever asks.
//
// ONLY THE OPERATOR CHANGES THE TABLE, with a script on their own computer
// (npm run tenant:tier). The server's database user may read its own
// company's row and nothing more, so no tool call can move a company.

import { z } from "zod";
import { ServerFault } from "./failures";
import { forRouteLookup } from "./for-tenant";
import { DATABASES, type Route, SHARED_DATABASE, TIERS, tenantKey } from "./tenant";

/** Where every company starts: the shared tables. */
export const SHARED_ROUTE: Route = { tier: "shared", database: SHARED_DATABASE };

export const ROUTE_SQL = "select tier, database_binding from tenants where org_id = $1";

/** Every query in this file, by name (see ORDER_QUERIES in orders.ts). */
export const ROUTER_QUERIES = { ROUTE_SQL };

/**
 * A route is remembered in Workers KV for this long, to save a database
 * query on every request. So a company that the operator moves reaches every
 * location within about five minutes, and the operator's script clears the
 * entry to make it sooner.
 */
const REMEMBER_FOR_SECONDS = 300;

const routeSchema = z
  .object({ tier: z.enum(TIERS), database: z.enum(DATABASES) })
  .refine((route) => (route.tier === "shared") === (route.database === SHARED_DATABASE));

/**
 * Returns the function the front door uses to look a company's route up.
 *
 * If the table names a database this server does not have, the request
 * fails. It never falls back to the shared database: a company's data must
 * not be looked for, or written, in the wrong place.
 */
export function routerFor(env: Env): (orgId: string) => Promise<Route> {
  return async (orgId) => {
    const key = tenantKey({ orgId }, "route");

    // The copy in KV is a convenience. If KV cannot be read, ask the database.
    const remembered = routeSchema.safeParse(await env.TENANT_KV.get(key, "json").catch(() => null));
    if (remembered.success) return remembered.data;

    const row = (await forRouteLookup(orgId, (db) => db(ROUTE_SQL, [orgId]))).rows[0];
    const route = row ? routeSchema.safeParse({ tier: row.tier, database: row.database_binding }) : { success: true as const, data: SHARED_ROUTE };
    if (!route.success) throw new ServerFault("The tenants table names a database that this server does not have.");

    await env.TENANT_KV.put(key, JSON.stringify(route.data), { expirationTtl: REMEMBER_FOR_SECONDS }).catch(() => undefined);
    return route.data;
  };
}
