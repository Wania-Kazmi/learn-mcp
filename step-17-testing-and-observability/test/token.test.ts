// The token check, on its own. These tests make their own signing key, put its
// public half where the sign-in server keeps its keys, and then try every way
// a token can be wrong.

import { env } from "cloudflare:workers";
import { SignJWT, exportJWK, generateKeyPair } from "jose";
import { beforeAll, describe, expect, it } from "vitest";
import { verifyAccessToken } from "../src/token";
import { newUser } from "./connect";
import { mcpClient } from "./mcp";

const RULES = { issuer: "http://localhost/api/auth", resource: "http://localhost/mcp", lifetimeSeconds: 600 };
const KEY_ID = "test-key";

/** The claims of a token that should be accepted. Each test changes one thing. */
const GOOD_CLAIMS = {
  iss: RULES.issuer,
  aud: RULES.resource,
  sub: "user123",
  azp: "client123",
  org_id: "company123",
};

type KeyPair = Awaited<ReturnType<typeof generateKeyPair>>;
let signingKey: KeyPair;
let strangersKey: KeyPair;

/** Signs a token the way the sign-in server does, with the changes a test asks for. */
async function makeToken(
  options: {
    claims?: Record<string, unknown>;
    type?: string;
    expires?: string;
    key?: KeyPair;
  } = {},
): Promise<string> {
  return new SignJWT({ ...GOOD_CLAIMS, ...options.claims })
    .setProtectedHeader({ alg: "EdDSA", kid: KEY_ID, typ: options.type ?? "at+jwt" })
    .setIssuedAt()
    .setExpirationTime(options.expires ?? "10 minutes")
    .sign((options.key ?? signingKey).privateKey);
}

const check = (token: string) => verifyAccessToken(env.DB, token, RULES);

beforeAll(async () => {
  signingKey = await generateKeyPair("EdDSA", { crv: "Ed25519", extractable: true });
  strangersKey = await generateKeyPair("EdDSA", { crv: "Ed25519", extractable: true });

  // One real sign-in first, so the sign-in server has made its own key.
  await newUser();

  // Then the test key is added beside it. Checking a token needs only the
  // public half. The old date keeps the sign-in server signing with its own
  // key, because it always signs with the newest one.
  await env.DB.prepare("INSERT OR REPLACE INTO jwks (id, publicKey, privateKey, createdAt) VALUES (?, ?, ?, ?)")
    .bind(
      KEY_ID,
      JSON.stringify(await exportJWK(signingKey.publicKey)),
      "not-needed-to-check-a-token",
      "2000-01-01T00:00:00.000Z",
    )
    .run();
});

describe("the token check", () => {
  it("accepts a token that is right in every way", async () => {
    const claims = await check(await makeToken());
    expect(claims).toMatchObject({ sub: "user123", org_id: "company123" });
  });

  it("refuses a token signed with somebody else's key", async () => {
    // Every claim is right, and it even names the real key. Only the signature is not ours.
    expect(await check(await makeToken({ key: strangersKey }))).toBeNull();
  });

  it("refuses a token from another sign-in server", async () => {
    expect(await check(await makeToken({ claims: { iss: "https://other.example/api/auth" } }))).toBeNull();
  });

  it("refuses a token made for another address", async () => {
    expect(await check(await makeToken({ claims: { aud: "https://other.example/mcp" } }))).toBeNull();
    // An ID token is made for the app itself, so its audience is the app's id.
    expect(await check(await makeToken({ claims: { aud: "client123" } }))).toBeNull();
  });

  it("refuses a token that has expired", async () => {
    expect(await check(await makeToken({ expires: "-1 minute" }))).toBeNull();
  });

  it("refuses a signed token that is not an access token", async () => {
    expect(await check(await makeToken({ type: "JWT" }))).toBeNull();
  });

  it("refuses a token with no user, or with no app", async () => {
    expect(await check(await makeToken({ claims: { sub: undefined } }))).toBeNull();
    expect(await check(await makeToken({ claims: { azp: undefined } }))).toBeNull();
  });

  it("refuses a token whose app is named by an empty text or by something that is not text", async () => {
    expect(await check(await makeToken({ claims: { azp: "" } }))).toBeNull();
    expect(await check(await makeToken({ claims: { azp: 12345 } }))).toBeNull();
    expect(await check(await makeToken({ claims: { azp: ["client123"] } }))).toBeNull();
  });

  it("refuses a token that claims to need no signature", async () => {
    const [, payload] = (await makeToken()).split(".");
    const header = btoa(JSON.stringify({ alg: "none", typ: "at+jwt", kid: KEY_ID })).replace(/=+$/, "");
    expect(await check(`${header}.${payload}.`)).toBeNull();
  });

  it("refuses a token signed with the public key used as a password", async () => {
    // A classic trick: the public key is public, so sign with it as a shared
    // secret and hope the server accepts that signing method. It does not.
    const publicKeyText = new TextEncoder().encode(JSON.stringify(await exportJWK(signingKey.publicKey)));
    const forged = await new SignJWT(GOOD_CLAIMS)
      .setProtectedHeader({ alg: "HS256", kid: KEY_ID, typ: "at+jwt" })
      .setExpirationTime("10 minutes")
      .sign(publicKeyText);
    expect(await check(forged)).toBeNull();
  });

  it("refuses a token that is tied to a client's own key", async () => {
    expect(await check(await makeToken({ claims: { cnf: { jkt: "a-key-thumbprint" } } }))).toBeNull();
  });

  it("keeps a retired key only for as long as its last token can live", async () => {
    const retire = (minutesAgo: number) =>
      env.DB.prepare("UPDATE jwks SET expiresAt = ? WHERE id = ?")
        .bind(new Date(Date.now() - minutesAgo * 60_000).toISOString(), KEY_ID)
        .run();
    const token = await makeToken();

    // Retired a minute ago: a token it signed just before may still be alive.
    await retire(1);
    const justRetired = await check(token);

    // Retired eleven minutes ago: every token it signed has expired by now.
    await retire(11);
    const longRetired = await check(token);

    await env.DB.prepare("UPDATE jwks SET expiresAt = NULL WHERE id = ?").bind(KEY_ID).run();

    expect(justRetired).not.toBeNull();
    expect(longRetired).toBeNull();
  });

  it("refuses text that is not a token at all", async () => {
    for (const text of ["", "abc", "a.b.c", "....", "null"]) {
      expect(await check(text)).toBeNull();
    }
  });
});

describe("the token check at the door", () => {
  it("refuses the ID token that comes with sign-in, though the same key signed it", async () => {
    const user = await newUser();
    expect(user.idToken).toBeTruthy();

    const response = await mcpClient(user.idToken).raw("tools/list");
    expect(response.status).toBe(401);
    expect(response.headers.get("WWW-Authenticate")).toContain("invalid_token");
  });

  it("accepts only a token that is sent as a Bearer token", async () => {
    const user = await newUser();
    const send = (authorization: string) =>
      mcpClient(null).raw("tools/list", {}, undefined, { Authorization: authorization });

    expect((await send(`Bearer ${user.accessToken}`)).status).toBe(200);
    expect((await send(user.accessToken)).status).toBe(401);
    expect((await send(`Basic ${user.accessToken}`)).status).toBe(401);
  });

  it("lets a real token in only while its user belongs to its company", async () => {
    // A perfectly signed token, for a user and a company that do not exist.
    const response = await mcpClient(await makeToken()).raw("tools/list");
    expect(response.status).toBe(401);
    expect(response.headers.get("WWW-Authenticate")).toContain("no longer belong");
  });
});
