// The tenant context: who a request is answered for.
//
// A tenant is one customer company. Every request to /mcp is answered for one
// person in one company, and this file works that out once, at the front
// door, from trusted places only:
//
//   - the verified token says who the person is and which company they chose
//     when they connected,
//   - the membership table says whether they still belong to that company
//     today, and what their role in it is,
//   - the tenants table says which database that company's data lives in.
//
// The result is handed to every tool. Nothing in it ever comes from what a
// tool is sent, a header, the address or anything the model writes.
//
// The helpers at the end build every name that must carry the company: keys,
// object names, and the envelope that travels with work that runs later.
// Later steps use them, so that no such name is ever built by hand.

import { z } from "zod";
import { COMPANY_CLAIM } from "./auth";
import { currentRole } from "./companies";
import { ServerFault } from "./failures";

/** How a company's data is kept apart: in the shared tables, or in a database of its own (see TENANCY.md). */
export const TIERS = ["shared", "dedicated"] as const;
export type Tier = (typeof TIERS)[number];

/**
 * The databases a company's sales data can live in. Each name is a Hyperdrive
 * binding in wrangler.jsonc. A database that is not on this list can never be
 * chosen, whatever a table says.
 */
export const DATABASES = ["HYPERDRIVE", "HYPERDRIVE_DEDICATED_1"] as const;
export type DatabaseName = (typeof DATABASES)[number];
/** The database with the shared tables. Every company uses it unless it has one of its own. */
export const SHARED_DATABASE: DatabaseName = "HYPERDRIVE";

/**
 * Better Auth makes ids from letters and digits. Anything else is refused
 * here, before it is used. The company id decides which rows of the sales
 * database a call may touch, so it must be exactly what Better Auth made.
 */
const ID = /^[A-Za-z0-9_-]{1,64}$/;
const idSchema = z.string().regex(ID);

export const tenantSchema = z
  .object({
    /** The company. From the verified token only. */
    orgId: idSchema,
    /** The person. From the verified token only. */
    userId: idSchema,
    /** What the person may do in the company. Read from the membership table on every request. */
    role: z.enum(["admin", "member"]),
    /** Shared tables, or a database of the company's own. */
    tier: z.enum(TIERS),
    /** The database the company's data lives in. Tools never read this: forTenant does. */
    database: z.enum(DATABASES),
    /** The app the token was given to, such as Claude. It is written to the log. */
    app: z.string().min(1).max(2048),
    /** One id for this request. It ties the log lines of one call together, and travels with work that runs later. */
    requestId: z.string().regex(/^[A-Za-z0-9-]{8,64}$/),
  })
  // The two always go together: the shared tier is the shared database.
  .refine((tenant) => (tenant.tier === "shared") === (tenant.database === SHARED_DATABASE));

/** The person, the company and the company's database that one request is answered for. */
export type TenantContext = Readonly<z.infer<typeof tenantSchema>>;

/** Where a company's data lives. The tenant router works it out (see tenant-router.ts). */
export type Route = Readonly<{ tier: Tier; database: DatabaseName }>;

/** The parts of a verified token that this file reads. */
type TokenClaims = { sub?: unknown; azp?: unknown; [claim: string]: unknown };

/**
 * Builds the tenant context for a verified token.
 *
 * Membership and role are read from the database on every request, never
 * from the token. So when somebody is removed from a company, or an admin is
 * made a member, their very next call is answered with the new rights, and
 * not ten minutes later when their token runs out.
 *
 * Returns null when the person no longer belongs to the company in the token.
 */
export async function resolveTenant(
  db: D1Database,
  claims: TokenClaims,
  routeOf: (orgId: string) => Promise<Route>,
  requestId: string = crypto.randomUUID(),
): Promise<TenantContext | null> {
  const ids = z.object({ userId: idSchema, orgId: idSchema }).safeParse({
    userId: claims.sub,
    orgId: claims[COMPANY_CLAIM],
  });
  if (!ids.success) return null;

  const role = await currentRole(db, ids.data.orgId, ids.data.userId);
  if (!role) return null;

  // Only now, for a person who really belongs to the company, is the
  // company's database looked up.
  const route = await routeOf(ids.data.orgId);
  return {
    ...ids.data,
    role,
    ...route,
    app: typeof claims.azp === "string" && claims.azp !== "" ? claims.azp.slice(0, 2048) : "unknown",
    requestId,
  };
}

// ---------------------------------------------------------------------------
// Names that carry the company
// ---------------------------------------------------------------------------

/** One part of a key: letters, digits, dots, dashes and underscores. Never a colon, which separates the parts. */
const KEY_PART = /^[A-Za-z0-9._-]{1,64}$/;

/**
 * A key that belongs to one company: "org:<orgId>:<part>:<part>".
 *
 * Every key in Workers KV, and every cache entry, is built here. Two
 * companies can then never share an entry, because the company is the first
 * thing in the name, and a part cannot hold a colon to forge another's name.
 */
export function tenantKey(ctx: Pick<TenantContext, "orgId">, ...parts: string[]): string {
  if (!ID.test(ctx.orgId)) throw new ServerFault("A key needs the id of a real company.");
  for (const part of parts) {
    if (!KEY_PART.test(part)) throw new ServerFault("A part of a key must be 1 to 64 letters, digits, dots, dashes or underscores.");
  }
  return ["org", ctx.orgId, ...parts].join(":");
}

/**
 * The name of a Durable Object (from step 11): one person's own state in one
 * company, "org:<orgId>:user:<userId>", or state for the whole company,
 * "org:<orgId>". It is built from the verified ids, never from a tool's input.
 */
export function tenantObjectName(ctx: Pick<TenantContext, "orgId" | "userId">, scope: "user" | "company" = "user"): string {
  return scope === "company" ? tenantKey(ctx) : tenantKey(ctx, "user", ctx.userId);
}

/** What a Workflow instance's id may hold (Cloudflare's rule), and its length. */
const RUN_ID = /^[a-zA-Z0-9_][a-zA-Z0-9-_]{0,99}$/;

/**
 * The id of one run of a Workflow (from step 13): "org_<orgId>_<kind>_<id>",
 * such as org_Ab12..._report_0f5c2b0e-....
 *
 * A run's id is unique within its Workflow, which every company shares, and
 * may hold only letters, digits, dashes and underscores. So the company comes
 * first, as in every other name, joined with underscores instead of colons.
 * It is built from the verified company and an id the server made itself,
 * never from what a tool was sent alone: a tool that is given another
 * company's report id builds the name of a run that does not exist.
 */
export function tenantRunId(ctx: Pick<TenantContext, "orgId">, kind: string, id: string): string {
  if (!ID.test(ctx.orgId)) throw new ServerFault("A run's id needs the id of a real company.");
  if (!/^[a-z]{1,20}$/.test(kind) || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id)) {
    throw new ServerFault("A run's id is made of a kind of a few small letters and a UUID.");
  }
  const runId = ["org", ctx.orgId, kind, id].join("_");
  if (!RUN_ID.test(runId)) throw new ServerFault("A run's id may hold only letters, digits, dashes and underscores, up to 100 of them.");
  return runId;
}

// ---------------------------------------------------------------------------
// Work that runs later
// ---------------------------------------------------------------------------

/**
 * What travels with every queue message, Workflow run, task and event (from
 * step 12): the company, the person and the request that started the work.
 *
 * It holds no role on purpose. Work can run long after the request that
 * started it, and the person may have been removed or demoted since. The
 * handler looks the role up again, with tenantFromEnvelope, right before it
 * acts.
 */
export const tenantEnvelopeSchema = z.strictObject({
  orgId: idSchema,
  userId: idSchema,
  requestId: z.string().regex(/^[A-Za-z0-9-]{8,64}$/),
});
export type TenantEnvelope = Readonly<z.infer<typeof tenantEnvelopeSchema>>;

/** The envelope to send along with work that this request starts. */
export function envelopeOf(ctx: TenantContext): TenantEnvelope {
  return { orgId: ctx.orgId, userId: ctx.userId, requestId: ctx.requestId };
}

/**
 * Builds the tenant context for work that was started earlier, as things
 * stand NOW: the person's membership and role are read again.
 *
 * Returns null when the envelope is not a real one, or when the person no
 * longer belongs to the company. The handler must then stop, write down why,
 * and do nothing.
 */
export async function tenantFromEnvelope(
  db: D1Database,
  envelope: unknown,
  routeOf: (orgId: string) => Promise<Route>,
): Promise<TenantContext | null> {
  // An envelope with any other field in it is refused, so nothing can be
  // slipped in beside the three ids: not a role, and not a second company.
  const checked = tenantEnvelopeSchema.safeParse(envelope);
  if (!checked.success) return null;

  const role = await currentRole(db, checked.data.orgId, checked.data.userId);
  if (!role) return null;

  const route = await routeOf(checked.data.orgId);
  return { ...checked.data, role, ...route, app: "background-work" };
}
