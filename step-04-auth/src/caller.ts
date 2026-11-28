// Who is calling.
//
// Every request to /mcp is answered for one person in one company. This file
// works that out once per request, from two trusted places only:
//
//   - the verified token says who the user is and which company they chose
//     when they connected,
//   - the database says whether they still belong to that company, and their role.
//
// Nothing here ever comes from what a tool is given.

import { z } from "zod";
import { COMPANY_CLAIM } from "./auth";

/**
 * Better Auth makes ids from letters and digits. The ids become part of
 * storage keys, so anything else is refused: an id with a ":" in it could
 * otherwise point into another user's keys.
 */
const idSchema = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);

export const callerSchema = z.object({
  userId: idSchema,
  orgId: idSchema,
  role: z.enum(["admin", "member"]),
});

/** The person a request is answered for. */
export type Caller = z.infer<typeof callerSchema>;

/** The parts of a verified token that this file reads. */
type TokenClaims = { sub?: unknown; [claim: string]: unknown };

/**
 * Looks up the caller for a verified token.
 *
 * The role is read from the database on every request, never from the token.
 * So when an admin is made a member, or someone is removed from a company,
 * their very next call is answered with the new rights.
 *
 * Returns null when the user no longer belongs to the company in the token.
 */
export async function resolveCaller(db: D1Database, claims: TokenClaims): Promise<Caller | null> {
  const ids = z.object({ userId: idSchema, orgId: idSchema }).safeParse({
    userId: claims.sub,
    orgId: claims[COMPANY_CLAIM],
  });
  if (!ids.success) return null;

  const membership = await db
    .prepare("SELECT role FROM member WHERE userId = ? AND organizationId = ?")
    .bind(ids.data.userId, ids.data.orgId)
    .first<{ role: string }>();
  if (!membership) return null;

  return { ...ids.data, role: roleOf(membership.role) };
}

/**
 * Better Auth stores one or more role names, separated by commas. An owner may
 * do everything an admin may, so both count as admin here.
 */
function roleOf(stored: string): Caller["role"] {
  const names = stored.split(",").map((name) => name.trim());
  return names.includes("admin") || names.includes("owner") ? "admin" : "member";
}

/**
 * The start of every storage key that belongs to this caller. Keys are built
 * here and nowhere else, so each user can only reach their own.
 */
export function userKeyPrefix(caller: Caller): string {
  return `org:${caller.orgId}:user:${caller.userId}:`;
}
