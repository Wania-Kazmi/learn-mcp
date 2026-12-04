// The companies a person belongs to, and their role in each.
//
// Better Auth keeps companies in its "organization" table, and who belongs to
// each one in its "member" table. This file is the one place that reads them:
// for the sign-in pages, for the rule about which company a connection is
// for, and for the role check that every request to /mcp starts with.

export type Company = {
  id: string;
  name: string;
  /** The person's role in this company, as Better Auth stores it. */
  role: string;
};

/** The companies a user belongs to, with the user's role in each. */
export async function companiesOf(db: D1Database, userId: string): Promise<Company[]> {
  const rows = await db
    .prepare(
      `SELECT organization.id, organization.name, member.role
         FROM member JOIN organization ON organization.id = member.organizationId
        WHERE member.userId = ?
        ORDER BY organization.name`,
    )
    .bind(userId)
    .all<Company>();
  return rows.results;
}

/**
 * The company a new connection is for.
 *
 * A person with one company connects as that company. A person with several
 * connects as the one they chose in the picker. The answer is undefined when
 * they have several and have not chosen, or when the choice is not one of theirs.
 *
 * This rule is written once, here. The sign-in server uses it to decide
 * whether to show the picker and which company goes into the token, and the
 * consent page uses it to show that same company.
 */
export function companyForConnection(companies: Company[], chosenId: unknown): Company | undefined {
  if (companies.length === 1) return companies[0];
  return companies.find((company) => company.id === chosenId);
}

/** What a person may do in a company. An admin may also change settings and invite or remove people. */
export type Role = "admin" | "member";

/**
 * The person's role in the company RIGHT NOW, or null when they are not a
 * member of it. It is read from the database every time it is asked for, and
 * never remembered: removing somebody, or making an admin a member, counts
 * from the next question on.
 */
export async function currentRole(db: D1Database, orgId: string, userId: string): Promise<Role | null> {
  const membership = await db
    .prepare("SELECT role FROM member WHERE userId = ? AND organizationId = ?")
    .bind(userId, orgId)
    .first<{ role: string }>();
  return membership ? roleOf(membership.role) : null;
}

/**
 * Better Auth stores one or more role names, separated by commas. An owner may
 * do everything an admin may, so both count as admin here.
 */
export function roleOf(stored: string): Role {
  const names = stored.split(",").map((name) => name.trim());
  return names.includes("admin") || names.includes("owner") ? "admin" : "member";
}

/**
 * A role in the words people read. The sign-in system's names (owner, admin,
 * member) stay in the data; a sentence or a list says "manager" or "staff".
 */
export const roleInWords = (stored: string): "manager" | "staff" => (roleOf(stored) === "admin" ? "manager" : "staff");

/** The same for the middle of a sentence: "as a manager", "as one of its staff". */
export const asRoleInWords = (stored: string): string => (roleOf(stored) === "admin" ? "a manager" : "one of its staff");
