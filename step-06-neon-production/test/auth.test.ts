// The door on /mcp: who gets in, who does not, and what a client that is
// turned away is told.

import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Browser, REDIRECT_URI, connect, discover, newUser, registerClient, signIn, signUp } from "./connect";
import { dataOf, mcpClient } from "./mcp";

type Members = { company: string; members: { name: string; email: string; role: string }[] };

describe("signing in", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("turns away a request with no token, and says where to sign in", async () => {
    const response = await mcpClient(null).raw("tools/list");
    expect(response.status).toBe(401);

    // The header points at a document that describes this server.
    const challenge = response.headers.get("WWW-Authenticate") ?? "";
    const metadataUrl = /resource_metadata="([^"]+)"/.exec(challenge)?.[1] ?? "";
    expect(metadataUrl).toBe("http://localhost/.well-known/oauth-protected-resource/mcp");

    // That document names the address tokens are made for, and the sign-in server.
    const metadata = await (await new Browser().fetch(new URL(metadataUrl).pathname)).json();
    expect(metadata).toMatchObject({
      resource: "http://localhost/mcp",
      authorization_servers: ["http://localhost/api/auth"],
    });
  });

  it("describes the sign-in server the way MCP clients expect", async () => {
    const response = await new Browser().fetch("/.well-known/oauth-authorization-server/api/auth");
    const server = (await response.json()) as Record<string, unknown>;

    expect(server.issuer).toBe("http://localhost/api/auth");
    expect(server.authorization_endpoint).toBe("http://localhost/api/auth/oauth2/authorize");
    expect(server.token_endpoint).toBe("http://localhost/api/auth/oauth2/token");
    // An app may introduce itself with a metadata document, or register as the fallback.
    expect(server.client_id_metadata_document_supported).toBe(true);
    expect(server.registration_endpoint).toBe("http://localhost/api/auth/oauth2/register");
    // PKCE is required, and only its safe form is offered.
    expect(server.code_challenge_methods_supported).toEqual(["S256"]);
    // Every token belongs to a person: no app can get one for itself.
    expect(server.grant_types_supported).toEqual(["authorization_code", "refresh_token"]);
  });

  it("turns away a made-up token and a token that someone changed", async () => {
    const user = await newUser();

    const madeUp = await mcpClient("not-a-real-token").raw("tools/list");
    expect(madeUp.status).toBe(401);

    // Change the company inside a real token. The signature no longer matches.
    const [header, , signature] = user.accessToken.split(".");
    const forgedClaims = btoa(JSON.stringify({ ...user.claims, org_id: "another-company" }))
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
    const forged = await mcpClient(`${header}.${forgedClaims}.${signature}`).raw("tools/list");
    expect(forged.status).toBe(401);
    expect(forged.headers.get("WWW-Authenticate")).toContain("invalid_token");
  });

  it("turns away a token that was not made for /mcp", async () => {
    const browser = await signUp(`audience-${crypto.randomUUID()}@example.com`);
    // The app asks for a token without naming /mcp as its destination.
    const { accessToken } = await connect(browser, { resource: null });

    // It is a real token: the sign-in server itself accepts it.
    const profile = await new Browser().fetch("/api/auth/oauth2/userinfo", { bearer: accessToken });
    expect(profile.status).toBe(200);

    // But /mcp refuses it, because it was not made for /mcp.
    const response = await mcpClient(accessToken).raw("tools/list");
    expect(response.status).toBe(401);
  });

  it("refuses to make a token for another server's address", async () => {
    const browser = await signUp(`target-${crypto.randomUUID()}@example.com`);
    await expect(connect(browser, { resource: "https://other.example/mcp" })).rejects.toThrow(
      /invalid_target/,
    );
  });

  it("lets a signed-in user in, with a token made for /mcp and for one company", async () => {
    const user = await newUser();

    expect(user.claims.iss).toBe("http://localhost/api/auth");
    expect(user.claims.aud).toContain("http://localhost/mcp");
    expect(user.userId).toBeTruthy();
    expect(user.orgId).toBeTruthy();

    const tools = await mcpClient(user.accessToken).listTools();
    expect(tools.map((tool) => tool.name)).toContain("describe_schema");
  });

  it("gives a new user a personal company, with the user as its admin", async () => {
    const user = await newUser("Sara Malik");

    const reply = await mcpClient(user.accessToken).callTool("list_company_members");
    const { company, members } = dataOf<Members>(reply);

    expect(company).toBe("Sara Malik's company");
    expect(members).toEqual([expect.objectContaining({ name: "Sara Malik", email: user.email, role: "admin" })]);
  });

  it("stops accepting an access token after ten minutes", async () => {
    const user = await newUser();
    const client = mcpClient(user.accessToken);
    expect((await client.raw("tools/list")).status).toBe(200);

    // Nine minutes later it still works.
    const start = Date.now();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(start + 9 * 60 * 1000);
    expect((await client.raw("tools/list")).status).toBe(200);

    // Eleven minutes later it does not.
    vi.setSystemTime(start + 11 * 60 * 1000);
    const late = await client.raw("tools/list");
    expect(late.status).toBe(401);
    expect(late.headers.get("WWW-Authenticate")).toContain("invalid_token");
  });

  it("gives a refresh token that works once", async () => {
    const user = await newUser();
    const server = await discover();
    const refresh = (token: string) =>
      new Browser().fetch(new URL(server.token_endpoint).pathname, {
        form: { grant_type: "refresh_token", refresh_token: token, client_id: user.clientId },
      });

    // The first use gives a new access token and a new refresh token.
    const first = await refresh(user.refreshToken);
    const renewed = (await first.json()) as { access_token: string; refresh_token: string };
    expect(first.status).toBe(200);
    expect(renewed.refresh_token).not.toBe(user.refreshToken);
    expect((await mcpClient(renewed.access_token).raw("tools/list")).status).toBe(200);

    // Using the old one again looks like theft, so it is refused.
    const again = await refresh(user.refreshToken);
    expect(again.status).toBe(400);
  });

  it("locks out a user who was removed from the company, on the very next call", async () => {
    const user = await newUser();
    const client = mcpClient(user.accessToken);
    expect((await client.raw("tools/list")).status).toBe(200);

    await env.DB.prepare("DELETE FROM member WHERE userId = ? AND organizationId = ?")
      .bind(user.userId, user.orgId)
      .run();

    // The token is still valid, but the database says they no longer belong.
    const response = await client.raw("tools/list");
    expect(response.status).toBe(401);
    expect(response.headers.get("WWW-Authenticate")).toContain("resource_metadata=");

    // A refresh gives them no new token for that company either.
    const server = await discover();
    const refresh = await new Browser().fetch(new URL(server.token_endpoint).pathname, {
      form: { grant_type: "refresh_token", refresh_token: user.refreshToken, client_id: user.clientId },
    });
    expect(refresh.status).toBe(400);
    expect(await refresh.json()).toMatchObject({ error: "invalid_grant" });
  });

  it("only sends a person back to an address the app registered", async () => {
    const browser = await signUp(`redirect-${crypto.randomUUID()}@example.com`);
    const clientId = await registerClient(REDIRECT_URI);
    const server = await discover();

    const authorize = new URL(server.authorization_endpoint);
    authorize.search = new URLSearchParams({
      response_type: "code",
      client_id: clientId,
      redirect_uri: "https://attacker.example/steal",
      code_challenge: "x".repeat(43),
      code_challenge_method: "S256",
      state: "abc",
      resource: "http://localhost/mcp",
    }).toString();

    // The person is sent to this Worker's own error page, never to the attacker.
    const response = await browser.fetch(authorize.pathname + authorize.search);
    const location = response.headers.get("Location") ?? "";
    expect(location).toMatch(/^\/sign-in-error\?error=invalid_redirect/);
    expect(location).not.toContain("attacker.example");
    expect(location).not.toContain("code=");
  });

  it("only reads an app's metadata document from a site on its list", async () => {
    const browser = await signUp(`document-${crypto.randomUUID()}@example.com`);
    const server = await discover();

    const authorize = new URL(server.authorization_endpoint);
    authorize.search = new URLSearchParams({
      response_type: "code",
      // An app that introduces itself with a document on a site nobody listed.
      client_id: "https://unknown-site.example/client.json",
      redirect_uri: "https://unknown-site.example/callback",
      code_challenge: "x".repeat(43),
      code_challenge_method: "S256",
      state: "abc",
      resource: "http://localhost/mcp",
    }).toString();

    const response = await browser.fetch(authorize.pathname + authorize.search);
    expect(response.status).toBe(400);
    expect(await response.text()).toContain("not permitted");
  });

  it("refuses an app that does not use PKCE", async () => {
    const browser = await signUp(`pkce-${crypto.randomUUID()}@example.com`);
    const clientId = await registerClient();
    const server = await discover();

    const authorize = new URL(server.authorization_endpoint);
    authorize.search = new URLSearchParams({
      response_type: "code",
      client_id: clientId,
      redirect_uri: REDIRECT_URI,
      state: "abc",
      resource: "http://localhost/mcp",
    }).toString();

    const response = await browser.fetch(authorize.pathname + authorize.search);
    const location = response.headers.get("Location") ?? "";
    expect(location).toContain("error=");
    expect(location).not.toContain("code=");
  });

  it("does not hand a signed-in browser a token outside the OAuth flow", async () => {
    const email = `session-${crypto.randomUUID()}@example.com`;
    await signUp(email);
    const browser = await signIn(email);

    // Better Auth's own /token route would turn a browser session into a token. It is switched off.
    const response = await browser.fetch("/api/auth/token");
    expect(response.status).toBe(404);
  });

  it("shows the sign-in page locked down, and never lets another site frame it", async () => {
    const response = await new Browser().fetch("/sign-in");
    expect(response.status).toBe(200);

    const policy = response.headers.get("Content-Security-Policy") ?? "";
    expect(policy).toContain("default-src 'none'");
    expect(policy).toContain("frame-ancestors 'none'");
    expect(response.headers.get("Cache-Control")).toBe("no-store");
  });

  it("does not show the consent page for a request the sign-in server did not sign", async () => {
    const user = await newUser();
    const response = await user.browser.fetch(
      "/consent?client_id=whatever&redirect_uri=https%3A%2F%2Fattacker.example&sig=made-up&exp=9999999999",
    );
    expect(response.status).toBe(400);
    expect(await response.text()).toContain("This page has expired");
  });
});
