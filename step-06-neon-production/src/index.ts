// The Worker's front door. Every request arrives here and goes to one of four places:
//
//   /mcp                          the MCP server, for callers with a valid token only
//   /api/auth/* and /.well-known/*  Better Auth: sign-in, tokens and the discovery documents
//   /sign-in, /select-company, /consent   the pages a person sees while connecting
//   /sign-in-error                the page shown when connecting cannot continue
//
// Anything else gets "Not found".

import { verifyOAuthQueryParams } from "@better-auth/oauth-provider";
import { createMcpHandler } from "agents/mcp/server";
import { ACCESS_TOKEN_SECONDS, type Auth, createAuth, mcpResource, tokenIssuer } from "./auth";
import { callerSchema, resolveCaller } from "./caller";
import { companiesOf, companyForConnection } from "./companies";
import { safeToLog } from "./failures";
import { consentPage, messagePage, selectCompanyPage, signInPage } from "./pages";
import { createServer } from "./server";
import { verifyAccessToken } from "./token";

// Created once, when the Worker starts. It holds nothing about any request:
// for each one it builds a new server for the caller that the door below verified.
const mcpHandler = createMcpHandler(
  (context) => createServer(callerSchema.parse(context.authInfo?.extra?.caller)),
  {
    route: "/mcp",
    // Claude and ChatGPT call this server from their own servers, not from a
    // web page. So no page on any site is given permission to read its
    // answers, and no CORS header is sent, here or on the sign-in routes.
    corsOptions: false,
    // When the handler itself fails, the client gets a plain "internal error".
    // Without this line nothing would be written down. Only the kind of error
    // is logged: its message could quote what was sent.
    onerror: (error) => console.error(JSON.stringify({ event: "mcp_handler_failed", ...safeToLog(error) })),
  },
);

/**
 * The Better Auth routes this step uses. Better Auth has many more, for
 * example to list a company's members or to change a role. Those would be a
 * second way to do things that the tools here guard, so they are not let
 * through: a route that is not on this list answers "Not found".
 */
const OPEN_AUTH_ROUTES = new Set([
  // Used by this Worker's own pages.
  "/api/auth/sign-up/email",
  "/api/auth/sign-in/email",
  "/api/auth/sign-out",
  "/api/auth/organization/set-active",
  "/api/auth/oauth2/continue",
  "/api/auth/oauth2/consent",
  // Used by the apps that connect. The discovery documents name each of them.
  "/api/auth/oauth2/authorize",
  "/api/auth/oauth2/token",
  "/api/auth/oauth2/register",
  "/api/auth/oauth2/userinfo",
  "/api/auth/oauth2/introspect",
  "/api/auth/oauth2/revoke",
  "/api/auth/oauth2/end-session",
  "/api/auth/jwks",
  "/api/auth/.well-known/openid-configuration",
]);

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/mcp") return protectedMcp(request, env);

    // The discovery documents, and the open sign-in routes.
    if (url.pathname.startsWith("/.well-known/") || OPEN_AUTH_ROUTES.has(url.pathname)) {
      return createAuth(env).handler(request);
    }

    if (request.method === "GET") {
      if (url.pathname === "/sign-in") return signInPage();
      if (url.pathname === "/select-company") return showCompanyPicker(request, env, createAuth(env));
      if (url.pathname === "/consent") return showConsent(request, env, createAuth(env));
      if (url.pathname === "/sign-in-error") return showError(url);
    }

    return new Response("Not found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;

/**
 * The door to /mcp. A request passes three checks, in this order:
 *
 *   1. It carries a token.
 *   2. The token is real: signed by this server's sign-in server, made for
 *      this exact address, and not expired (see token.ts).
 *   3. The database says the token's user still belongs to the token's company.
 *
 * A request that fails any of them gets a 401 that tells the client where to
 * sign in. Only a request that passes all three reaches the MCP server.
 */
async function protectedMcp(request: Request, env: Env): Promise<Response> {
  const resource = mcpResource(env.BETTER_AUTH_URL);

  const token = /^Bearer\s+(\S+)$/i.exec(request.headers.get("authorization") ?? "")?.[1];
  if (!token) return unauthorized(resource);

  const claims = await verifyAccessToken(env.DB, token, {
    issuer: tokenIssuer(env.BETTER_AUTH_URL),
    resource,
    lifetimeSeconds: ACCESS_TOKEN_SECONDS,
  });
  if (!claims) return unauthorized(resource, "The access token is not valid for this server, or it has expired.");

  const caller = await resolveCaller(env.DB, claims);
  if (!caller) {
    // A real token, but its user has left the company it names. Signing in
    // again lets them choose only a company they belong to today.
    return unauthorized(resource, "You no longer belong to the company this connection was made for.");
  }

  return mcpHandler.fetch(request, {
    authInfo: {
      token,
      clientId: claims.azp,
      scopes: typeof claims.scope === "string" ? claims.scope.split(" ") : [],
      expiresAt: claims.exp,
      extra: { caller },
    },
  });
}

/**
 * The answer to a request that may not come in.
 *
 * The WWW-Authenticate header is how an MCP client learns where to sign in:
 * it names a document that describes this server and its sign-in server.
 * When a token was sent but refused, the header also says why.
 */
function unauthorized(resource: string, reason?: string): Response {
  const metadata = new URL(resource);
  metadata.pathname = `/.well-known/oauth-protected-resource${metadata.pathname}`;

  const challenge = [
    ...(reason ? ['error="invalid_token"', `error_description="${reason}"`] : []),
    `resource_metadata="${metadata.href}"`,
  ].join(", ");

  return Response.json(
    { jsonrpc: "2.0", error: { code: -32000, message: reason ?? "Sign in to use this server." }, id: null },
    { status: 401, headers: { "WWW-Authenticate": `Bearer ${challenge}` } },
  );
}

/**
 * Better Auth sends a person here when connecting cannot continue, with the
 * reason in the address. Anyone can write anything into an address, so the
 * page shows fixed words and, at most, a short error code.
 */
function showError(url: URL): Response {
  const code = url.searchParams.get("error") ?? "";
  const shownCode = /^[a-z_]{1,40}$/.test(code) ? ` (${code})` : "";
  return messagePage(
    "Connecting did not work",
    `Go back to Claude or ChatGPT and connect again${shownCode}.`,
  );
}

/**
 * Checks what both pages below need before they show anything: that Better
 * Auth really signed the request in the page's address, and who is signed in.
 */
async function signedRequest(request: Request, auth: Auth) {
  const url = new URL(request.url);
  const { secret } = await auth.$context;

  if (!(await verifyOAuthQueryParams(url.search.slice(1), secret))) {
    return {
      stop: messagePage("This page has expired", "Go back to Claude or ChatGPT and connect again."),
    };
  }

  const session = await auth.api.getSession({ headers: request.headers });
  if (!session) return { stop: Response.redirect(`${url.origin}/sign-in${url.search}`, 302) };

  return { url, session };
}

async function showCompanyPicker(request: Request, env: Env, auth: Auth): Promise<Response> {
  const signed = await signedRequest(request, auth);
  if (signed.stop) return signed.stop;

  const companies = await companiesOf(env.DB, signed.session.user.id);
  if (companies.length === 0) {
    // Signing in gives a person a company when they have none.
    return messagePage("You have no company yet", "Sign out, sign in again, and then connect again.");
  }
  return selectCompanyPage(companies);
}

async function showConsent(request: Request, env: Env, auth: Auth): Promise<Response> {
  const signed = await signedRequest(request, auth);
  if (signed.stop) return signed.stop;
  const { url, session } = signed;

  // The same rule the token follows, so the page names the company the token will be for.
  const companies = await companiesOf(env.DB, session.user.id);
  const company = companyForConnection(companies, session.session.activeOrganizationId);
  if (!company) return Response.redirect(`${url.origin}/select-company${url.search}`, 302);

  const client = await auth.api.getOAuthClientPublic({
    query: { client_id: url.searchParams.get("client_id") ?? "" },
    headers: request.headers,
  });

  return consentPage({
    clientName: client.client_name ?? "An app",
    returnTo: describeReturnAddress(url.searchParams.get("redirect_uri") ?? ""),
    companyName: company.name,
    // A person with several companies could change their choice in another
    // tab while this page is open. The page sends this id again when they
    // press Allow, so the token is for the company the page showed.
    companyToConfirm: companies.length > 1 ? company.id : undefined,
    userEmail: session.user.email,
  });
}

/**
 * How the consent page names the place a person is sent back to.
 *
 * For a website that is its name, such as "claude.ai". An app on the person's
 * own device is sent back to an address that is not a website, for example
 * "http://localhost:3118/callback" or "com.example.app:/callback". Such an
 * address has no site name worth showing, so it is shown whole.
 */
function describeReturnAddress(address: string): string {
  try {
    const parsed = new URL(address);
    return parsed.protocol === "https:" ? parsed.host : address;
  } catch {
    return address;
  }
}
