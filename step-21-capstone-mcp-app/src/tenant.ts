// The tenant context: who a request is answered for.
//
// A tenant is one customer company. Every request to /mcp is answered for one
// person in one company, and this file works that out once, at the front
// door, from trusted places only:
//
//   - the verified token says who the person is and which company they chose
//     when they connected,
//   - the membership table says whether they still belong to that company
//     today, and what their role in it is.
//
// The result is handed to every tool. Nothing in it ever comes from what a
// tool is sent, a header, the address or anything the model writes.
//
// The helpers at the end build every name that must carry the company: keys
// and object names, so that no such name is ever built by hand.

import { z } from "zod";
import { COMPANY_CLAIM } from "./auth";
import { currentRole } from "./companies";
import { ServerFault } from "./failures";

/**
 * Better Auth makes ids from letters and digits. Anything else is refused
 * here, before it is used. The company id decides which rows of the sales
 * database a call may touch, so it must be exactly what Better Auth made.
 */
const ID = /^[A-Za-z0-9_-]{1,64}$/;
const idSchema = z.string().regex(ID);

export const tenantSchema = z.object({
  /** The company. From the verified token only. */
  orgId: idSchema,
  /** The person. From the verified token only. */
  userId: idSchema,
  /** What the person may do in the company. Read from the membership table on every request. */
  role: z.enum(["admin", "member"]),
  /** The app the token was given to, such as Claude. It is written to the log. */
  app: z.string().min(1).max(2048),
  /** One id for this request. It ties the log lines of one call together. */
  requestId: z.string().regex(/^[A-Za-z0-9-]{8,64}$/),
});

/** The person and the company that one request is answered for. */
export type TenantContext = Readonly<z.infer<typeof tenantSchema>>;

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
export async function resolveTenant(db: D1Database, claims: TokenClaims, requestId: string = crypto.randomUUID()): Promise<TenantContext | null> {
  const ids = z.object({ userId: idSchema, orgId: idSchema }).safeParse({
    userId: claims.sub,
    orgId: claims[COMPANY_CLAIM],
  });
  if (!ids.success) return null;

  const role = await currentRole(db, ids.data.orgId, ids.data.userId);
  if (!role) return null;

  return {
    ...ids.data,
    role,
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
 * Every key that carries a company is built here: the name of a Durable
 * Object, the key of a person's call counter, the tenant field of a log line.
 * Two companies can then never share one, because the company is the first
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

// ---------------------------------------------------------------------------
// Work outside an MCP call
// ---------------------------------------------------------------------------

/**
 * What work outside an MCP call is done for: the company, the person and a
 * request id. Today that is the audit row the sign-in server writes when
 * somebody joins a company (see audit.ts).
 *
 * It holds no role on purpose: the role is looked up again, with
 * tenantFromEnvelope, right before the work acts.
 */
export const tenantEnvelopeSchema = z.strictObject({
  orgId: idSchema,
  userId: idSchema,
  requestId: z.string().regex(/^[A-Za-z0-9-]{8,64}$/),
});
export type TenantEnvelope = Readonly<z.infer<typeof tenantEnvelopeSchema>>;

/**
 * Builds the tenant context for work that was started earlier, as things
 * stand NOW: the person's membership and role are read again.
 *
 * Returns null when the envelope is not a real one, or when the person no
 * longer belongs to the company. The handler must then stop, write down why,
 * and do nothing.
 */
export async function tenantFromEnvelope(db: D1Database, envelope: unknown): Promise<TenantContext | null> {
  // An envelope with any other field in it is refused, so nothing can be
  // slipped in beside the three ids: not a role, and not a second company.
  const checked = tenantEnvelopeSchema.safeParse(envelope);
  if (!checked.success) return null;

  const role = await currentRole(db, checked.data.orgId, checked.data.userId);
  if (!role) return null;

  return { ...checked.data, role, app: "background-work" };
}
