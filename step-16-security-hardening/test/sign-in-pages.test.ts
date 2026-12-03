// What a person sees when a sign-in page cannot be shown.
//
// Found on the live server on 30 November 2026, while connecting ChatGPT: the
// page that asks "Allow this app?" ended in the platform's raw error page.
// To say which app is asking, the sign-in server reads the app's own
// description from the app's website, and that website did not answer in
// time. Two things came of it, and each has tests here:
//
//   1. A slow or failing answer from the app's website no longer stops a
//      person from connecting: the server keeps trusting what it stored when
//      it last read the app's description, for at most a day.
//   2. Whatever goes wrong on a page, the person gets this Worker's own page
//      that says to connect again, and one line is logged with the kind of
//      failure only.

import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { STORED_APP_IS_TRUSTED_FOR } from "../src/auth";
import worker from "../src/index";
import { type Browser, REDIRECT_URI, discover, newUser, registerClient, signUp } from "./connect";
import { dataOf, mcpClient } from "./mcp";

/** An app that introduces itself with a metadata document, as Claude and ChatGPT do. The test answers for its website. */
const APP = "https://claude.ai/oauth/stand-in-app.json";
const APP_RETURNS_TO = "https://claude.ai/api/mcp/stand-in-callback";
const APP_DOCUMENT = {
  client_id: APP,
  client_name: "Stand-in App",
  redirect_uris: [APP_RETURNS_TO],
  grant_types: ["authorization_code", "refresh_token"],
  response_types: ["code"],
  token_endpoint_auth_method: "none",
};

const TRY_AGAIN_TITLE = "This page could not be shown right now";
const TRY_AGAIN_WORDS = "Go back to Claude or ChatGPT and connect again.";
/** A person on an invitation link is not connecting an app, so the page says something else. */
const OPEN_THE_LINK_AGAIN = "Wait a moment, then open your invitation link again.";

/** Opens the address an app sends a person to, and returns the page they land on. */
async function openConnectPage(browser: Browser, clientId: string, redirectUri = REDIRECT_URI): Promise<URL> {
  const server = await discover();
  const authorize = new URL(server.authorization_endpoint);
  authorize.search = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: redirectUri,
    code_challenge: "x".repeat(43),
    code_challenge_method: "S256",
    state: "abc",
    resource: "http://localhost/mcp",
  }).toString();
  const response = await browser.fetch(authorize.pathname + authorize.search);
  return new URL(response.headers.get("Location") ?? "", "http://localhost");
}

/**
 * Answers for the app's website. `answer.now` says what the website does at
 * this moment: serve the document, or fail in one of the ways a real site
 * can. Every other address is fetched as usual.
 */
function standInForTheAppsWebsite(answer: { now: "document" | 503 | 404 }) {
  const realFetch = globalThis.fetch.bind(globalThis);
  let asked = 0;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const address = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (address !== APP) return realFetch(input, init);
    asked++;
    if (answer.now !== "document") return new Response("not now", { status: answer.now });
    return Response.json(APP_DOCUMENT, { headers: { "cache-control": "public, max-age=300" } });
  });
  return { asked: () => asked };
}

/**
 * Makes the sign-in database fail for the statements that match, the way a
 * database fault does, and leaves every other statement alone. The words of
 * the fault are made up, so a test can check that they reach neither a page
 * nor the log.
 */
function databaseFaultFor(matches: RegExp) {
  const prepare = env.DB.prepare.bind(env.DB);
  let failed = 0;
  vi.spyOn(env.DB, "prepare").mockImplementation((sql: string) => {
    if (!matches.test(sql)) return prepare(sql);
    failed++;
    throw new Error("D1_ERROR: a made-up fault for table member_of_somebody at https://db.example/secret");
  });
  return { failed: () => failed };
}

/** Collects what the Worker writes to its error log. */
function errorLog() {
  const lines: string[] = [];
  vi.spyOn(console, "error").mockImplementation((line: unknown) => void lines.push(String(line)));
  return {
    lines,
    of: (event: string) => lines.filter((line) => line.includes(`"${event}"`)).map((line) => JSON.parse(line) as Record<string, string>),
  };
}

/** A log line may hold these fields and nothing else: all of them fixed words, none of them data. */
function expectOnlyTheKind(logged: Record<string, string> | undefined) {
  expect(logged).toBeDefined();
  for (const [field, value] of Object.entries(logged ?? {})) {
    expect(["event", "page", "kind", "status", "reason"], field).toContain(field);
    // No address, no email, no sentence: one short word.
    expect(value, field).toMatch(/^[A-Za-z0-9_-]{1,60}$/);
  }
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("an app whose website does not answer for a moment", () => {
  it("is still shown on the consent page, and can still be allowed, from what the server stored", async () => {
    const website = { now: "document" as "document" | 503 | 404 };
    const stood = standInForTheAppsWebsite(website);
    const user = await newUser("Stand-in Admin");

    // The app sends the person to the server, which reads the app's document and stores it.
    const page = await openConnectPage(user.browser, APP, APP_RETURNS_TO);
    expect(page.pathname).toBe("/consent");
    expect(stood.asked()).toBeGreaterThan(0);
    const stored = await env.DB.prepare("SELECT name FROM oauthClient WHERE clientId = ?").bind(APP).first<{ name: string }>();
    expect(stored?.name).toBe("Stand-in App");

    // Now the app's website fails, the way a busy site does.
    website.now = 503;
    const askedBefore = stood.asked();
    const shown = await user.browser.fetch(page.pathname + page.search);

    // The server did ask the website again, got no document, and used what it had stored.
    expect(stood.asked()).toBeGreaterThan(askedBefore);
    expect(shown.status).toBe(200);
    expect(await shown.text()).toContain("Stand-in App");

    // Pressing Allow works too, and sends the person back to the app.
    const allowed = await user.browser.fetch("/api/auth/oauth2/consent", { json: { accept: true, oauth_query: page.search.slice(1) } });
    expect(allowed.status).toBe(200);
    const next = new URL(((await allowed.json()) as { url: string }).url);
    expect(next.origin + next.pathname).toBe(APP_RETURNS_TO);
    expect(next.searchParams.get("code")).toBeTruthy();
  });

  it("is trusted from the stored copy for a day, and no longer", async () => {
    expect(STORED_APP_IS_TRUSTED_FOR).toBe("24h");

    const website = { now: "document" as "document" | 503 | 404 };
    standInForTheAppsWebsite(website);
    const user = await newUser("Stand-in Admin");
    const page = await openConnectPage(user.browser, APP, APP_RETURNS_TO);
    website.now = 503;
    const lastRead = (hoursAgo: number) =>
      env.DB.prepare("UPDATE oauthClient SET updatedAt = ? WHERE clientId = ?")
        .bind(new Date(Date.now() - hoursAgo * 60 * 60 * 1000).toISOString(), APP)
        .run();

    // Read 23 hours ago: still trusted.
    await lastRead(23);
    expect((await user.browser.fetch(page.pathname + page.search)).status).toBe(200);

    // Read 25 hours ago: too old to trust without asking the website, and the website does not answer.
    await lastRead(25);
    const log = errorLog();
    const tooOld = await user.browser.fetch(page.pathname + page.search);
    expect(tooOld.status).toBe(503);
    expect(await tooOld.text()).toContain(TRY_AGAIN_TITLE);
    expect(log.of("page_failed")).toHaveLength(1);
  });

  it("is not trusted from the stored copy when its website says the document is gone", async () => {
    const website = { now: "document" as "document" | 503 | 404 };
    standInForTheAppsWebsite(website);
    const user = await newUser("Stand-in Admin");
    const page = await openConnectPage(user.browser, APP, APP_RETURNS_TO);

    // Not a passing fault: the website answers, and says there is no such document.
    website.now = 404;
    const log = errorLog();
    const shown = await user.browser.fetch(page.pathname + page.search);

    expect(shown.status).toBe(503);
    const html = await shown.text();
    expect(html).toContain(TRY_AGAIN_TITLE);
    expect(html).not.toContain("Stand-in App");
    expectOnlyTheKind(log.of("page_failed")[0]);
  });
});

describe("a page that cannot be shown", () => {
  it("says so on this Worker's own page when the app on the consent page cannot be looked up, and logs only the kind", async () => {
    const user = await newUser("Page Admin");
    const clientId = await registerClient();
    const page = await openConnectPage(user.browser, clientId);
    expect(page.pathname).toBe("/consent");

    // Behind the page's back, the app's record is gone.
    await env.DB.prepare("DELETE FROM oauthClient WHERE clientId = ?").bind(clientId).run();
    const log = errorLog();
    const shown = await user.browser.fetch(page.pathname + page.search);

    // "Not available just now", on a page of this Worker's own, with a way forward.
    expect(shown.status).toBe(503);
    expect(shown.headers.get("content-type")).toContain("text/html");
    expect(shown.headers.get("content-security-policy")).toContain("default-src 'none'");
    const html = await shown.text();
    expect(html).toContain(TRY_AGAIN_TITLE);
    expect(html).toContain(TRY_AGAIN_WORDS);
    expect(html).toContain("Stockroom");

    // One line in the log, with the page and the kind of failure, and nothing that could be anybody's data.
    const logged = log.of("page_failed");
    expect(logged).toHaveLength(1);
    expect(logged[0]).toMatchObject({ event: "page_failed", page: "consent" });
    expect(logged[0]?.kind).toBeTruthy();
    expectOnlyTheKind(logged[0]);
    const everything = log.lines.join("\n");
    expect(everything).not.toContain(clientId);
    expect(everything).not.toContain(user.email);
    expect(everything).not.toMatch(/https?:\/\//);
  });

  it("says the same when the company picker cannot read the person's companies", async () => {
    // A person with two companies is sent to the picker.
    const [admin, person] = await Promise.all([newUser("Admin Ali"), newUser("A Colleague")]);
    await env.DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, 'member', ?)")
      .bind(crypto.randomUUID().replace(/-/g, ""), admin.orgId, person.userId, new Date().toISOString())
      .run();
    const page = await openConnectPage(person.browser, person.clientId);
    expect(page.pathname).toBe("/select-company");

    // For a moment the person's companies cannot be read, as when the database has a fault.
    const log = errorLog();
    const fault = databaseFaultFor(/FROM member JOIN organization/);
    const shown = await person.browser.fetch(page.pathname + page.search);
    expect(fault.failed()).toBe(1);

    expect(shown.status).toBe(503);
    const html = await shown.text();
    expect(html).toContain(TRY_AGAIN_TITLE);
    expect(html).toContain(TRY_AGAIN_WORDS);
    const logged = log.of("page_failed");
    expect(logged).toHaveLength(1);
    expect(logged[0]).toMatchObject({ event: "page_failed", page: "select-company" });
    expectOnlyTheKind(logged[0]);
    // Nothing of the fault's own words reaches the page or the log.
    expect(html + log.lines.join("\n")).not.toMatch(/made-up|member_of_somebody|db\.example|D1_ERROR/);

    // Once the fault has passed, the same address shows the picker.
    vi.restoreAllMocks();
    const again = await person.browser.fetch(page.pathname + page.search);
    expect(again.status).toBe(200);
    expect(await again.text()).toContain("data-company=");
  });

  it("tells an invited person to try again, and not that their invitation cannot be used, when the invitation cannot be read for a moment", async () => {
    const admin = await newUser("Admin Ali");
    const email = `guest-${crypto.randomUUID().slice(0, 8)}@example.com`;
    const invited = await mcpClient(admin.accessToken).callTool("invite_member", { email });
    const link = new URL(dataOf<{ invitation: { link: string } }>(invited).invitation.link);
    const guest = await signUp(email, "Guest Gul");

    // The guest is signed in, and that still works. Reading the invitation itself fails, as in a database fault.
    const log = errorLog();
    const fault = databaseFaultFor(/from "invitation"/i);
    const shown = await guest.fetch(link.pathname + link.search);
    expect(fault.failed()).toBeGreaterThan(0);

    // A fault is not an answer about the invitation. The page must not send
    // the person away to ask for a new link when theirs is still good.
    expect(shown.status).toBe(503);
    const html = await shown.text();
    expect(html).toContain(TRY_AGAIN_TITLE);
    expect(html).toContain(OPEN_THE_LINK_AGAIN);
    expect(html).not.toContain("This invitation cannot be used");
    const logged = log.of("page_failed");
    expect(logged).toHaveLength(1);
    expect(logged[0]).toMatchObject({ event: "page_failed", page: "invitation" });
    expectOnlyTheKind(logged[0]);
    // The key of the invitation is in the address of the page. It is not in the log, and neither are the fault's own words.
    expect(log.lines.join("\n")).not.toContain(link.searchParams.get("id") ?? "no id");
    expect(html + log.lines.join("\n")).not.toMatch(/made-up|member_of_somebody|db\.example|D1_ERROR/);

    // Once the fault has passed, the same link shows the invitation.
    vi.restoreAllMocks();
    const again = await guest.fetch(link.pathname + link.search);
    expect(again.status).toBe(200);
    expect(await again.text()).toContain("Join Admin Ali&#39;s company?");
  });

  it("still says 'this invitation cannot be used' when the sign-in server itself refuses the invitation", async () => {
    // A refusal is an answer about the invitation, not a fault: here the link is for somebody else.
    const admin = await newUser("Admin Ali");
    const invited = await mcpClient(admin.accessToken).callTool("invite_member", { email: `somebody-${crypto.randomUUID().slice(0, 8)}@example.com` });
    const link = new URL(dataOf<{ invitation: { link: string } }>(invited).invitation.link);
    const stranger = await signUp(`stranger-${crypto.randomUUID().slice(0, 8)}@example.com`, "Stranger Sam");

    const log = errorLog();
    const shown = await stranger.fetch(link.pathname + link.search);

    expect(shown.status).toBe(400);
    const html = await shown.text();
    expect(html).toContain("This invitation cannot be used");
    expect(html).not.toContain(TRY_AGAIN_TITLE);
    // A refusal is not a failure of the page, so nothing is logged as one.
    expect(log.of("page_failed")).toEqual([]);
  });
});

describe("a failure that nobody expected", () => {
  // The Worker itself, called with settings in which the sign-in server
  // cannot be built at all: its secret is missing.
  const broken = { ...env, BETTER_AUTH_SECRET: "" } as Env;
  const ask = (path: string) =>
    worker.fetch(new Request(`http://localhost${path}`, { headers: { Host: "localhost" } }) as never, broken) as Promise<Response>;

  it("is answered with a short message in JSON, never with the platform's raw error page", async () => {
    const log = errorLog();

    for (const path of ["/api/auth/jwks", "/.well-known/oauth-authorization-server/api/auth", "/api/auth/oauth2/token"]) {
      const response = await ask(path);
      expect(response.status, path).toBe(500);
      expect(await response.json(), path).toEqual({
        error: "server_error",
        error_description: "The server could not answer just now. Try again in a moment.",
      });
    }

    // One line for each, and it names what is wrong without quoting anything.
    const logged = log.of("request_failed");
    expect(logged).toHaveLength(3);
    for (const line of logged) {
      expect(line).toEqual({ event: "request_failed", kind: "MissingSecret" });
    }
  });

  it("is answered on a page with this Worker's own page, and leaves the pages that need nothing alone", async () => {
    const log = errorLog();

    for (const [path, page] of [["/consent?x=1", "consent"], ["/select-company?x=1", "select-company"], [`/invitation?id=${"a".repeat(32)}`, "invitation"]] as const) {
      const response = await ask(path);
      expect(response.status, path).toBe(503);
      expect(await response.text(), path).toContain(TRY_AGAIN_TITLE);
      expect(log.of("page_failed").at(-1), path).toEqual({ event: "page_failed", page, kind: "MissingSecret" });
    }

    // The sign-in page is plain text and needs no sign-in server. An unknown address is still "Not found".
    expect((await ask("/sign-in")).status).toBe(200);
    expect((await ask("/no-such-page")).status).toBe(404);
    expect(log.of("request_failed")).toEqual([]);
  });
});

describe("the door of /mcp, when it cannot check who is calling", () => {
  it("answers 'internal error' in the form the app understands, does not send the person to sign in again, and works again once the fault has passed", async () => {
    const user = await newUser("Door Admin");
    const client = mcpClient(user.accessToken);
    const before = await client.raw("tools/list");
    expect(before.status).toBe(200);
    await before.text();

    // For a moment the keys that check a token cannot be read, as in a database fault.
    const log = errorLog();
    const fault = databaseFaultFor(/SELECT id, publicKey FROM jwks/);
    const answer = await client.raw("tools/list");
    expect(fault.failed()).toBeGreaterThan(0);

    // "Internal error", as an app expects it from an MCP server.
    expect(answer.status).toBe(500);
    const body = await answer.text();
    expect(JSON.parse(body)).toEqual({
      jsonrpc: "2.0",
      error: { code: -32603, message: "The server could not check who is calling just now. Try again in a moment." },
      id: null,
    });
    // Not "sign in again". Nothing is known to be wrong with the token: it could
    // not be checked. A 401 would make the app ask the person to sign in for nothing.
    expect(answer.status).not.toBe(401);
    expect(answer.headers.get("WWW-Authenticate")).toBeNull();

    // One line in the log, with the kind of failure only.
    const logged = log.of("mcp_door_failed");
    expect(logged).toHaveLength(1);
    expect(logged[0]?.kind).toBeTruthy();
    expectOnlyTheKind(logged[0]);
    // Neither the fault's own words nor any part of the token reach the answer or the log.
    const everything = body + log.lines.join("\n");
    expect(everything).not.toMatch(/made-up|member_of_somebody|db\.example|D1_ERROR/);
    for (const part of user.accessToken.split(".")) expect(everything).not.toContain(part);

    // Once the fault has passed, the same token works again.
    vi.restoreAllMocks();
    const after = await client.raw("tools/list");
    expect(after.status).toBe(200);
    await after.text();
  });
});
