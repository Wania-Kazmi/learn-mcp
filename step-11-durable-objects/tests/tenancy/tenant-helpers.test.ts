// The tenant module on its own: the context it builds, and the helpers that
// put the company into every name the server makes.

import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { ServerFault } from "../../src/failures";
import {
  type Route,
  SHARED_DATABASE,
  envelopeOf,
  resolveTenant,
  tenantEnvelopeSchema,
  tenantFromEnvelope,
  tenantKey,
  tenantObjectName,
  tenantSchema,
} from "../../src/tenant";
import { newUser } from "../../test/connect";
import { tenantFor } from "../../test/sales-db";

const shared: Route = { tier: "shared", database: SHARED_DATABASE };
const dedicated: Route = { tier: "dedicated", database: "HYPERDRIVE_DEDICATED_1" };
const always = (route: Route) => async () => route;

const setRole = (userId: string, orgId: string, role: string) =>
  env.DB.prepare("UPDATE member SET role = ? WHERE userId = ? AND organizationId = ?").bind(role, userId, orgId).run();
const removeFrom = (userId: string, orgId: string) =>
  env.DB.prepare("DELETE FROM member WHERE userId = ? AND organizationId = ?").bind(userId, orgId).run();

describe("the tenant context", () => {
  it("is built from the token's person and company, the database's role and the router's answer", async () => {
    const user = await newUser("Context Admin");
    const tenant = await resolveTenant(env.DB, { sub: user.userId, org_id: user.orgId, azp: "the-claude-app" }, always(shared), "request-0001");

    expect(tenant).toEqual({
      orgId: user.orgId,
      userId: user.userId,
      role: "admin",
      tier: "shared",
      database: SHARED_DATABASE,
      app: "the-claude-app",
      requestId: "request-0001",
    });
    expect(tenantSchema.safeParse(tenant).success).toBe(true);
  });

  it("gives an enterprise company its own database, and nothing else about the context changes", async () => {
    const user = await newUser("Enterprise Admin");
    const tenant = await resolveTenant(env.DB, { sub: user.userId, org_id: user.orgId, azp: "app" }, always(dedicated));

    expect(tenant).toMatchObject({ orgId: user.orgId, role: "admin", tier: "dedicated", database: "HYPERDRIVE_DEDICATED_1" });
  });

  it("makes a new id for every request", async () => {
    const user = await newUser("Request Admin");
    const claims = { sub: user.userId, org_id: user.orgId, azp: "app" };
    const [one, two] = await Promise.all([resolveTenant(env.DB, claims, always(shared)), resolveTenant(env.DB, claims, always(shared))]);

    expect(one?.requestId).toMatch(/^[0-9a-f-]{36}$/);
    expect(one?.requestId).not.toBe(two?.requestId);
  });

  it("reads the role from the database, whatever a token says", async () => {
    const user = await newUser("Role Admin");
    // A token cannot name its own role: a claim called "role" is not read at all.
    const claims = { sub: user.userId, org_id: user.orgId, azp: "app", role: "admin" };

    await setRole(user.userId, user.orgId, "member");
    expect((await resolveTenant(env.DB, claims, always(shared)))?.role).toBe("member");
    await setRole(user.userId, user.orgId, "owner");
    expect((await resolveTenant(env.DB, claims, always(shared)))?.role).toBe("admin");
  });

  it("is refused for a person who was removed from the company, and the router is not even asked", async () => {
    const user = await newUser("Removed Person");
    await removeFrom(user.userId, user.orgId);
    let asked = false;
    const tenant = await resolveTenant(env.DB, { sub: user.userId, org_id: user.orgId, azp: "app" }, async () => {
      asked = true;
      return shared;
    });

    expect(tenant).toBeNull();
    expect(asked).toBe(false);
  });

  it("is refused for a company the person does not belong to", async () => {
    const [mine, theirs] = await Promise.all([newUser("Mine"), newUser("Theirs")]);
    expect(await resolveTenant(env.DB, { sub: mine.userId, org_id: theirs.orgId, azp: "app" }, always(shared))).toBeNull();
  });

  it("is refused for a token with no company, no person, or ids that Better Auth never makes", async () => {
    const user = await newUser("Odd Token");
    for (const claims of [
      { sub: user.userId },
      { org_id: user.orgId },
      { sub: user.userId, org_id: "" },
      { sub: user.userId, org_id: "demo' or '1'='1" },
      { sub: user.userId, org_id: ["a", "b"] },
      { sub: `${user.userId}\n`, org_id: user.orgId },
      { sub: user.userId, org_id: "x".repeat(65) },
    ]) {
      expect(await resolveTenant(env.DB, claims, always(shared)), JSON.stringify(claims)).toBeNull();
    }
  });

  it("cannot say 'shared' and name another database, or the other way round", () => {
    const tenant = tenantFor("some-company");
    expect(tenantSchema.safeParse(tenant).success).toBe(true);
    expect(tenantSchema.safeParse({ ...tenant, tier: "dedicated" }).success).toBe(false);
    expect(tenantSchema.safeParse({ ...tenant, database: "HYPERDRIVE_DEDICATED_1" }).success).toBe(false);
    expect(tenantSchema.safeParse({ ...tenant, database: "SOMEBODY_ELSES_DATABASE" }).success).toBe(false);
  });
});

describe("tenantKey: every key starts with the company", () => {
  const tenant = tenantFor("acme-7");

  it("puts the company first, then the parts", () => {
    expect(tenantKey(tenant)).toBe("org:acme-7");
    expect(tenantKey(tenant, "settings")).toBe("org:acme-7:settings");
    expect(tenantKey(tenant, "user", "u_1", "draft")).toBe("org:acme-7:user:u_1:draft");
  });

  it("gives two companies different keys for the same thing", () => {
    expect(tenantKey(tenantFor("acme-7"), "settings")).not.toBe(tenantKey(tenantFor("acme-8"), "settings"));
  });

  it("refuses a part that could reach into another company's keys", () => {
    // With a colon in a part, "org:acme-7:x" plus "other:settings" could be read as somebody else's name.
    for (const part of ["", "a:b", "org:acme-8:settings", "../acme-8", "with space", "line\nbreak", "x".repeat(65), "*"]) {
      expect(() => tenantKey(tenant, part), JSON.stringify(part)).toThrow(ServerFault);
    }
  });

  it("refuses to build a key for something that is not a company id", () => {
    for (const orgId of ["", "acme:8", "acme 7", "x".repeat(65)]) {
      expect(() => tenantKey({ orgId }, "settings"), JSON.stringify(orgId)).toThrow(ServerFault);
    }
  });
});

describe("tenantObjectName: one name for a person in a company", () => {
  const tenant = tenantFor("acme-7", { userId: "u_42" });

  it("names a person's own state by company and person", () => {
    expect(tenantObjectName(tenant)).toBe("org:acme-7:user:u_42");
  });

  it("names state for the whole company by the company alone", () => {
    expect(tenantObjectName(tenant, "company")).toBe("org:acme-7");
  });

  it("gives the same person in two companies two different names", () => {
    expect(tenantObjectName(tenantFor("acme-7", { userId: "u_42" }))).not.toBe(tenantObjectName(tenantFor("acme-8", { userId: "u_42" })));
  });
});

describe("the tenant envelope, for work that runs later", () => {
  it("carries the company, the person and the request, and nothing else", () => {
    const tenant = tenantFor("acme-7", { userId: "u_42", role: "admin", requestId: "request-0042" });
    expect(envelopeOf(tenant)).toEqual({ orgId: "acme-7", userId: "u_42", requestId: "request-0042" });
  });

  it("refuses an envelope with anything added to it, such as a role", () => {
    const envelope = { orgId: "acme-7", userId: "u_42", requestId: "request-0042" };
    expect(tenantEnvelopeSchema.safeParse(envelope).success).toBe(true);
    expect(tenantEnvelopeSchema.safeParse({ ...envelope, role: "admin" }).success).toBe(false);
    expect(tenantEnvelopeSchema.safeParse({ ...envelope, tier: "dedicated" }).success).toBe(false);
    expect(tenantEnvelopeSchema.safeParse({ orgId: "acme-7", userId: "u_42" }).success).toBe(false);
  });

  it("is turned back into a context with the role the person has NOW", async () => {
    const user = await newUser("Later Admin");
    const envelope = { orgId: user.orgId, userId: user.userId, requestId: "request-0043" };

    expect(await tenantFromEnvelope(env.DB, envelope, always(shared))).toMatchObject({ role: "admin", requestId: "request-0043", app: "background-work" });

    // Demoted while the work was waiting: the work sees a member.
    await setRole(user.userId, user.orgId, "member");
    expect((await tenantFromEnvelope(env.DB, envelope, always(shared)))?.role).toBe("member");

    // Removed while the work was waiting: there is no context, so the work must stop.
    await removeFrom(user.userId, user.orgId);
    expect(await tenantFromEnvelope(env.DB, envelope, always(shared))).toBeNull();
  });

  it("is refused when it is not an envelope", async () => {
    const user = await newUser("Envelope Admin");
    for (const envelope of [null, "org:x", {}, { orgId: user.orgId, userId: user.userId, requestId: "request-0044", role: "admin" }]) {
      expect(await tenantFromEnvelope(env.DB, envelope, always(shared)), JSON.stringify(envelope)).toBeNull();
    }
  });
});
