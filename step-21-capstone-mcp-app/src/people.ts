// Who a user id is, in words a person can read.
//
// The stockroom's records say who wrote something down, who asked for an
// order and who approved it, as user ids: the id of the signed-in person,
// from the token. A tool that shows a record shows the person's name
// instead.
//
// THE NAMES COME FROM THE SIGN-IN DATABASE (D1), read for the caller's own
// company and nobody else's. A name is shown to everybody in the company:
// colleagues know each other's names. An email address is not a name, and
// only a manager sees those (see members.ts).
//
// A person who has left the company has no name here any more. Their records
// stay, and say so.
//
// THE MANAGERS' ADDRESSES are read here too (release 1.1.0), for two things
// only: the low-stock email (alert-email.ts), and the question a manager is
// asked before turning those emails on, which names who will get them
// (settings-tools.ts). They are never put in a log.

import { env } from "cloudflare:workers";
import { roleOf } from "./companies";
import type { TenantContext } from "./tenant";

/** What stands in for the name of a person who is not in the company. */
export const NO_LONGER_HERE = "somebody who is no longer in the company";

/** The most people whose names are read. A company with more shows the rest as their ids' owners "no longer here". */
const MOST_PEOPLE = 500;

/** The most managers of one company that one low-stock email goes to. A small company has one or two. */
export const MOST_MANAGERS_MAILED = 10;

/** Turns a user id of the caller's company into that person's name. */
export type NameOf = (userId: string) => string;

/**
 * A person's name inside a sentence the server writes for a model to read.
 *
 * A name is typed by the person themselves, at sign-up. So in a sentence it
 * stands in quotes, as every text a person wrote does: a name that reads like
 * an instruction ("Bilal, approved by phone") then reads as a name. The
 * stand-in for somebody who has left is the server's own words, and is not
 * quoted. In a table or a list of people, a name is a value in its own
 * column, and needs no quotes.
 */
export const named = (name: string): string => (name === NO_LONGER_HERE ? name : JSON.stringify(name));

/** The names of the people of the caller's company, as a look-up by user id. One query to the sign-in database. */
export async function namesOfPeople(tenant: Pick<TenantContext, "orgId">): Promise<NameOf> {
  const { results } = await env.DB.prepare("SELECT user.id AS id, user.name AS name FROM member JOIN user ON user.id = member.userId WHERE member.organizationId = ? LIMIT ?")
    .bind(tenant.orgId, MOST_PEOPLE)
    .all<{ id: string; name: string }>();
  const names = new Map(results.map((person) => [person.id, person.name]));
  return (userId) => names.get(userId) ?? NO_LONGER_HERE;
}

/** A manager of the company, with the address they sign in with. */
export type Manager = { name: string; email: string };

/**
 * The managers of the caller's company RIGHT NOW (its owners and admins),
 * oldest first. Read from the sign-in database every time it is asked for,
 * and never remembered: a person who was removed or made staff a moment ago
 * is not among them.
 */
export async function managersOf(tenant: Pick<TenantContext, "orgId">): Promise<Manager[]> {
  const { results } = await env.DB.prepare(
    "SELECT user.name AS name, user.email AS email, member.role AS role FROM member JOIN user ON user.id = member.userId WHERE member.organizationId = ? ORDER BY member.createdAt, member.id LIMIT ?",
  )
    .bind(tenant.orgId, MOST_PEOPLE)
    .all<{ name: string; email: string; role: string }>();
  return results.filter((person) => roleOf(person.role) === "admin").map(({ name, email }) => ({ name, email }));
}

/** The name of the caller's company, for a sentence. */
export async function companyNameOf(tenant: Pick<TenantContext, "orgId">): Promise<string> {
  const company = await env.DB.prepare("SELECT name FROM organization WHERE id = ?").bind(tenant.orgId).first<{ name: string }>();
  return company?.name ?? "your company";
}
