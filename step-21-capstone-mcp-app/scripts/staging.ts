// Reaching the staging server from a script, as a person and a chat app would
// (step 17): sign up or sign in with an email and a password, connect an app
// with the OAuth flow a chat app runs (PKCE, the consent page answered yes),
// and call /mcp with the access token it gets.
//
// Used by npm run evals (scripts/evals.ts) and npm run evals:user
// (scripts/eval-user.ts). Nothing here prints a password, a cookie or a token.

import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { type Environment, addressOf, environmentOf } from "./environments.ts";

/** The protocol version this server speaks (the 2026-07-28 spec): no handshake, every request says it. */
const PROTOCOL_VERSION = "2026-07-28";
/** Where the app says the sign-in should come back. The script reads the code from the address, so nothing needs to listen there. */
const REDIRECT_URI = "https://evals.stockroom.example/callback";
const b64url = (bytes: Buffer): string => bytes.toString("base64url");

/**
 * The values of these keys in .dev.vars, and nothing else of the file. A key
 * the file does not have is taken from the environment, as CI passes its
 * secrets (step 18). .dev.vars holds secrets: never print what this returns.
 */
export function readDevVars(names: readonly string[], file = ".dev.vars"): Record<string, string | undefined> {
  let text = "";
  try {
    text = readFileSync(file, "utf8");
  } catch {
    // No .dev.vars yet: every value is missing, and the caller says which ones it needs.
  }
  const values: Record<string, string | undefined> = {};
  for (const line of text.split("\n")) {
    const match = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (match && names.includes(match[1])) values[match[1]] = match[2].replace(/^"(.*)"$/, "$1") || undefined;
  }
  for (const name of names) values[name] ??= process.env[name] || undefined;
  return values;
}

/**
 * The public address of an environment's server, as wrangler.jsonc names it
 * (its BETTER_AUTH_URL): "" is production, the top level.
 */
export function stagingAddress(environment: Environment = ""): string {
  return addressOf(readFileSync("wrangler.jsonc", "utf8"), environment);
}

export { environmentOf };

/**
 * The address of the server a script works on, and which environment it is.
 * EVAL_SERVER_URL is for a server not in wrangler.jsonc, such as one on your
 * own computer; otherwise --env says which (step 18). A script that writes
 * data is never pointed at production unasked: with neither, it stops.
 */
export function serverOf(args: readonly string[], serverUrl: string | undefined): { url: string; environment: Environment | "local" } {
  const named = args.some((arg) => arg === "--env" || arg.startsWith("--env="));
  if (serverUrl !== undefined) {
    if (named) throw new Error("Give EVAL_SERVER_URL or --env, not both: they could name two servers.");
    return { url: serverUrl.endsWith("/mcp") ? serverUrl : `${serverUrl.replace(/\/$/, "")}/mcp`, environment: "local" };
  }
  const environment = environmentOf(args, { required: true });
  return { url: `${stagingAddress(environment)}/mcp`, environment };
}

/** serverOf for a command-line script: a refusal is printed as one plain sentence, and the script stops. */
export function serverOrStop(args: readonly string[], serverUrl: string | undefined): { url: string; environment: Environment | "local" } {
  try {
    return serverOf(args, serverUrl);
  } catch (error) {
    console.error(`${error instanceof Error ? error.message : String(error)} Nothing was done.`);
    process.exit(1);
  }
}

/** The name an environment is written with in .dev.vars and in messages. */
export const environmentName = (environment: Environment | "local"): string => (environment === "" ? "production" : environment);

/** A browser for a script: it keeps the cookies the server sets, and sends them back. */
function browser(base: string) {
  const cookies = new Map<string, string>();
  // On your own computer the server tells visitors apart by this header (Cloudflare sets it in production).
  const visitor: Record<string, string> = base.includes("localhost") ? { "cf-connecting-ip": `198.51.100.${20 + Math.floor(Math.random() * 200)}` } : {};
  return async function send(path: string, body?: { json?: unknown; form?: Record<string, string> }): Promise<Response> {
    const headers: Record<string, string> = { origin: base, accept: "application/json", "user-agent": "stockroom-evals/1.0", ...visitor };
    if (cookies.size > 0) headers.cookie = [...cookies].map(([name, value]) => `${name}=${value}`).join("; ");
    let payload: string | undefined;
    if (body?.json !== undefined) [headers["content-type"], payload] = ["application/json", JSON.stringify(body.json)];
    if (body?.form !== undefined) [headers["content-type"], payload] = ["application/x-www-form-urlencoded", new URLSearchParams(body.form).toString()];
    const response = await fetch(new URL(path, base), { method: payload === undefined ? "GET" : "POST", headers, body: payload, redirect: "manual" });
    for (const cookie of response.headers.getSetCookie()) {
      const pair = cookie.split(";")[0];
      const name = pair.slice(0, pair.indexOf("="));
      const value = pair.slice(pair.indexOf("=") + 1);
      if (value === "" || /max-age=0/i.test(cookie)) cookies.delete(name);
      else cookies.set(name, value);
    }
    return response;
  };
}

/** Sends one request, and once more after a pause when the server says there were too many (429). */
async function patiently(request: () => Promise<Response>): Promise<Response> {
  const first = await request();
  if (first.status !== 429) return first;
  const wait = Math.min(65, Number(first.headers.get("retry-after")) || 30);
  console.log(`  (the server asked to wait ${wait} s: too many sign-ins or app registrations from here)`);
  await new Promise((resolve) => setTimeout(resolve, wait * 1000));
  return request();
}

/** Signs up a new person, which also makes their company. */
export async function signUp(base: string, person: { email: string; password: string; name: string }): Promise<void> {
  const response = await patiently(() => browser(base)("/api/auth/sign-up/email", { json: person }));
  if (!response.ok) throw new Error(`sign-up answered ${response.status}: ${(await response.text()).slice(0, 200)}`);
}

export type Connection = { accessToken: string; orgId: string; userId: string; scope: string };

/** Where the server's sign-in lives: the resource /mcp names, and its authorization server's addresses. */
async function signInServerOf(base: string) {
  const resource = (await (await fetch(new URL("/.well-known/oauth-protected-resource/mcp", base))).json()) as { resource: string; authorization_servers: string[] };
  const issuer = new URL(resource.authorization_servers[0]);
  const server = (await (await fetch(new URL(`/.well-known/oauth-authorization-server${issuer.pathname}`, issuer.origin))).json()) as {
    registration_endpoint: string;
    authorization_endpoint: string;
    token_endpoint: string;
  };
  return { resource: resource.resource, server };
}

/**
 * Registers an app the way a chat app does (Dynamic Client Registration), and
 * returns its client id: a public name for the app, not a secret. Register it
 * once and keep the id (npm run evals:user writes it into .dev.vars as
 * EVAL_CLIENT_ID), so that each run does not leave one more app behind.
 */
export async function registerApp(base: string): Promise<string> {
  const { server } = await signInServerOf(base);
  const registered = await patiently(() =>
    fetch(server.registration_endpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ client_name: "Stockroom evals", redirect_uris: [REDIRECT_URI], grant_types: ["authorization_code"], response_types: ["code"], token_endpoint_auth_method: "none" }),
    }),
  );
  const app = (await registered.json()) as { client_id?: string };
  if (!app.client_id) throw new Error(`registering the app answered ${registered.status}`);
  return app.client_id;
}

/**
 * Signs in and connects the app the way a chat app does, and returns its access
 * token: open the sign-in server's authorize address, answer the consent page
 * with yes when it is shown, and swap the code for a token. The
 * token lasts 10 minutes (ACCESS_TOKEN_SECONDS in src/auth.ts): connect again
 * for a new one.
 */
export async function connect(base: string, person: { email: string; password: string }, scope: string, clientId: string): Promise<Connection> {
  const send = browser(base);
  const signedIn = await patiently(() => send("/api/auth/sign-in/email", { json: person }));
  if (!signedIn.ok) throw new Error(`sign-in answered ${signedIn.status}: check EVAL_EMAIL and EVAL_PASSWORD in .dev.vars (npm run evals:user makes them)`);
  const { resource, server } = await signInServerOf(base);

  // PKCE: the token is only given to whoever holds the verifier this script made.
  const verifier = b64url(randomBytes(32));
  const authorize = new URL(server.authorization_endpoint);
  authorize.search = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: REDIRECT_URI,
    code_challenge: b64url(createHash("sha256").update(verifier).digest()),
    code_challenge_method: "S256",
    state: b64url(randomBytes(8)),
    scope,
    resource,
  }).toString();
  const opened = await send(authorize.pathname + authorize.search);
  let page = new URL(opened.headers.get("location") ?? ((await opened.json()) as { url: string }).url, base);
  if (page.pathname === "/consent") {
    // The consent page names the company the app will work in; the browser makes it the active one, as the page's own script does.
    const html = await (await send(page.pathname + page.search)).text();
    const company = /id="allow"[^>]*data-company="([^"]*)"/.exec(html)?.[1];
    if (company) await send("/api/auth/organization/set-active", { json: { organizationId: company } });
    const answered = await send("/api/auth/oauth2/consent", { json: { accept: true, oauth_query: page.search.slice(1) } });
    page = new URL(((await answered.json()) as { url: string }).url, base);
  }
  const code = page.searchParams.get("code");
  if (!code) throw new Error(`the sign-in gave no code (it stopped at ${page.pathname}): a person with more than one company is not supported here`);

  const swapped = await browser(base)(new URL(server.token_endpoint).pathname, {
    form: { grant_type: "authorization_code", code, redirect_uri: REDIRECT_URI, client_id: clientId, code_verifier: verifier, resource },
  });
  const tokens = (await swapped.json()) as { access_token?: string; scope?: string };
  if (!tokens.access_token) throw new Error(`the token request answered ${swapped.status}`);
  // The token's claims are readable by anybody (it is signed, not hidden): the company and the person it was made for.
  const claims = JSON.parse(Buffer.from(tokens.access_token.split(".")[1], "base64url").toString()) as { org_id: string; sub: string };
  return { accessToken: tokens.access_token, orgId: claims.org_id, userId: claims.sub, scope: tokens.scope ?? "" };
}

/** One request to the MCP server, as the 2026-07-28 protocol sends it: the version and the client in every request. */
export async function callMcp<Result>(serverUrl: string, token: string, method: string, params: Record<string, unknown> = {}): Promise<{ status: number; result?: Result; error?: { code: number; message: string } }> {
  const response = await fetch(serverUrl, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${token}`,
      "mcp-protocol-version": PROTOCOL_VERSION,
      "mcp-method": method,
      // The spec asks for what the request is about in a header too: a tool's or a prompt's name, or a resource's address.
      ...(typeof params.name === "string" ? { "mcp-name": params.name } : typeof params.uri === "string" ? { "mcp-name": params.uri } : {}),
      "user-agent": "stockroom-evals/1.0",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method,
      params: {
        ...params,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": PROTOCOL_VERSION,
          "io.modelcontextprotocol/clientCapabilities": {},
          "io.modelcontextprotocol/clientInfo": { name: "stockroom-evals", version: "1.0" },
        },
      },
    }),
  });
  const text = await response.text();
  // The answer comes as plain JSON or as one server-sent event.
  const json = text.trimStart().startsWith("{") ? text : (text.split("\n").find((line) => line.startsWith("data:"))?.slice(5) ?? "{}");
  const reply = JSON.parse(json) as { result?: Result; error?: { code: number; message: string } };
  return { status: response.status, ...reply };
}
