// The companies a person belongs to.
//
// Better Auth keeps companies in its "organization" table, and who belongs to
// each one in its "member" table. This file is the one place that reads them
// for the sign-in pages and for the rule about which company a connection is for.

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
