// The way from a tool to the signed-in person's own Durable Object.
//
// THE NAME IS BUILT HERE AND NOWHERE ELSE, from the tenant context that the
// front door verified: "org:<orgId>:user:<userId>" (see tenantObjectName in
// tenant.ts). No tool passes a name, and nothing a tool was sent is part of
// one. So a call can only ever reach the object of the person who made it,
// in the company they connected as.

import { env } from "cloudflare:workers";
import { type TenantContext, tenantObjectName } from "./tenant";
import type { Caller } from "./user-state";

/** The verified ids a call to the object is made for. The object checks them against its own name. */
export const callerOf = (tenant: TenantContext): Caller => ({ orgId: tenant.orgId, userId: tenant.userId });

/**
 * The signed-in person's own object, in the company they connected as.
 *
 * Getting it costs nothing and wakes nothing: the object only starts when
 * one of its methods is called.
 */
export function myState(tenant: TenantContext) {
  return env.USER_STATE.getByName(tenantObjectName(tenant));
}

/**
 * The company's own object (step 15): the list of the company's people who
 * have webhook subscriptions. Named "org:<orgId>" from the verified company,
 * and nothing else.
 */
export function companyState(tenant: Pick<TenantContext, "orgId" | "userId">) {
  return env.USER_STATE.getByName(tenantObjectName(tenant, "company"));
}

/**
 * A person's object, for background work (step 15): the ids come from a
 * queue message's tenant envelope, which this server wrote, and the work
 * looks the person up in the database before it acts for them.
 */
export function stateOf(caller: Caller) {
  return env.USER_STATE.getByName(tenantObjectName(caller));
}

/**
 * The person's own object could not be reached, or failed while it worked.
 *
 * It has a name of its own so that a tool can say so. Told as "the sales
 * database did not answer", it would send the user looking in the wrong
 * place: a draft does not live in the sales database.
 */
export class StateUnavailable extends Error {
  constructor() {
    super("The signed-in person's own Durable Object could not be reached, or failed.");
    this.name = "StateUnavailable";
  }
}

/**
 * Calls the signed-in person's own object. Any failure of the object comes
 * back as StateUnavailable. Its own message is not passed on: it is the
 * runtime's, not words for a user.
 */
export async function withMyState<T>(tenant: TenantContext, call: (state: ReturnType<typeof myState>, caller: Caller) => Promise<T>): Promise<T> {
  try {
    return await call(myState(tenant), callerOf(tenant));
  } catch {
    throw new StateUnavailable();
  }
}
