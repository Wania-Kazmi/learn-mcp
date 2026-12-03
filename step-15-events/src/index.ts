// The Worker's front door. Every request arrives here and goes to one of these places:
//
//   /mcp                          the MCP server, for callers with a valid token only
//   /api/auth/* and /.well-known/*  Better Auth: sign-in, tokens and the discovery documents
//   /sign-in, /select-company, /consent   the pages a person sees while connecting
//   /invitation                   the page for accepting an invitation to a company
//   /sign-in-error                the page shown when connecting cannot continue
//
// Anything else gets "Not found".
//
// Cloudflare also calls this Worker without a request: queue() below gets
// the messages of a bulk import, in the background (see import-consumer.ts).
//
// NO REQUEST ENDS IN THE PLATFORM'S RAW ERROR PAGE. If showing a page fails,
// the person gets this Worker's own page, which says to connect again. If
// the door of /mcp fails before the MCP server is reached, the app gets an
// error in the form it understands, and is not told to sign in again. If
// anything else fails unexpectedly, the caller gets a short answer in JSON.
// Each of them writes one line to the log, with the kind of failure only.
// What fails inside the MCP server is handled there (see onerror below, and
// the tools' own messages).

import { verifyOAuthQueryParams } from "@better-auth/oauth-provider";
import { createMcpHandler } from "agents/mcp/server";
import { APIError } from "better-auth/api";
import { ACCESS_TOKEN_SECONDS, type Auth, createAuth, mcpResource, tokenIssuer } from "./auth";
import { type TenantContext, resolveTenant, tenantSchema } from "./tenant";
import { routerFor } from "./tenant-router";
import { companiesOf, companyForConnection, currentRole } from "./companies";
import { safeToLog } from "./failures";
import { consentPage, invitationPage, invitationUnusablePage, messagePage, noCompanyPage, selectCompanyPage, signInPage } from "./pages";
import { createServer } from "./server";
import { verifyAccessToken } from "./token";

import { IMPORT_DEAD_LETTER_QUEUE, IMPORT_QUEUE } from "./import-queue";
import { consumeDeadImports, consumeImports } from "./import-consumer";
import { eventHeaderMismatch } from "./event-methods";
import { EVENT_DEAD_LETTER_QUEUE, EVENT_QUEUE, consumeDeadEvents, consumeEvents } from "./event-queue";

// The Durable Object class of this Worker. Cloudflare finds a class by the
// name it is exported under from this file (see "exports" in wrangler.jsonc).
export { UserState } from "./user-state";
// The Workflow that makes a year-end sales report (step 13). Cloudflare finds its class here, by the name in wrangler.jsonc.
export { GenerateSalesReport } from "./sales-report-workflow";

// Created once, when the Worker starts. It holds nothing about any request:
// for each one it builds a new server for the caller that the door below verified.
const mcpHandler = createMcpHandler(
  (context) => createServer(tenantSchema.parse(context.authInfo?.extra?.tenant)),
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
  // Answering an invitation. Both need the invitation's long random id.
  "/api/auth/organization/accept-invitation",
  "/api/auth/organization/reject-invitation",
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

    if (url.pathname === "/mcp") {
      try {
        // Awaited here, so that a failure of the door is caught below. Waiting
        // for the answer does not read its body, so an answer that is sent
        // piece by piece still is.
        return await protectedMcp(request, env);
      } catch (error) {
        // The door itself failed before the MCP server was reached: for
        // example, the keys that check a token could not be read. The app
        // gets "internal error", in the form it understands, with status 500.
        //
        // NOT a 401, and no WWW-Authenticate header. Nothing is known to be
        // wrong with the token: it could not be checked. A 401 would make the
        // app ask the person to sign in again, for nothing.
        console.error(JSON.stringify({ event: "mcp_door_failed", ...failureToLog(error) }));
        return Response.json(
          {
            jsonrpc: "2.0",
            error: { code: -32603, message: "The server could not check who is calling just now. Try again in a moment." },
            id: null,
          },
          { status: 500 },
        );
      }
    }

    try {
      // The discovery documents, and the open sign-in routes. The answer is
      // awaited here, so that a failure is caught below.
      if (url.pathname.startsWith("/.well-known/") || OPEN_AUTH_ROUTES.has(url.pathname)) {
        return await createAuth(env).handler(request);
      }

      if (request.method === "GET") {
        if (url.pathname === "/sign-in") return signInPage();
        if (url.pathname === "/select-company") {
          return await shownOrTryAgain("select-company", () => showCompanyPicker(request, env, createAuth(env)));
        }
        if (url.pathname === "/consent") {
          return await shownOrTryAgain("consent", () => showConsent(request, env, createAuth(env)));
        }
        if (url.pathname === "/invitation") {
          return await shownOrTryAgain("invitation", () => showInvitation(request, env));
        }
        if (url.pathname === "/sign-in-error") return showError(url);
      }

      return new Response("Not found", { status: 404 });
    } catch (error) {
      // The last net, for a failure nobody expected. Without it the caller
      // would get the platform's raw error page, and nothing would say why.
      console.error(JSON.stringify({ event: "request_failed", ...failureToLog(error) }));
      return Response.json(
        { error: "server_error", error_description: "The server could not answer just now. Try again in a moment." },
        { status: 500 },
      );
    }
  },

  // The background work of bulk imports (step 12). Cloudflare calls this with
  // a batch of messages from one of the two queues this Worker consumes (see
  // "queues" in wrangler.jsonc).
  async queue(batch) {
    if (batch.queue === IMPORT_QUEUE) return consumeImports(batch);
    if (batch.queue === IMPORT_DEAD_LETTER_QUEUE) return consumeDeadImports(batch);
    // The deliveries of the company's events to webhook subscriptions (step 15).
    if (batch.queue === EVENT_QUEUE) return consumeEvents(batch);
    if (batch.queue === EVENT_DEAD_LETTER_QUEUE) return consumeDeadEvents(batch);
    // A queue this Worker does not know. Its messages are left to be tried again, and the log says so.
    console.error(JSON.stringify({ event: "queue_unknown", queue: batch.queue, messages: batch.messages.length }));
    batch.retryAll();
  },
} satisfies ExportedHandler<Env>;

/**
 * Shows one of this Worker's own pages. If showing it fails, the person gets
 * this Worker's page that says so, never the platform's raw error page.
 *
 * A page can fail for a reason that passes by itself. The usual one: to say
 * which app is asking, the sign-in server reads the app's own description
 * from the app's website (see cimd in auth.ts), and that website did not
 * answer in time. So the page tells the person to try again, and the answer
 * is 503, "not available just now".
 */
async function shownOrTryAgain(page: string, show: () => Promise<Response>): Promise<Response> {
  try {
    return await show();
  } catch (error) {
    console.error(JSON.stringify({ event: "page_failed", page, ...failureToLog(error) }));
    // A person on an invitation link is not connecting an app: they open the link again.
    return messagePage(
      "This page could not be shown right now",
      page === "invitation" ? "Wait a moment, then open your invitation link again." : "Go back to Claude or ChatGPT and connect again.",
      503,
    );
  }
}

/**
 * What may be written down about a failure: what safeToLog allows (the kind
 * of error, see failures.ts) and, for an error from the sign-in server, its
 * two fixed words, such as BAD_REQUEST and invalid_client. Never its message
 * or its description: those can quote an address, or what somebody typed.
 */
function failureToLog(error: unknown): Record<string, string> {
  const details = safeToLog(error);
  if (typeof error !== "object" || error === null) return details;

  const { status, body } = error as { status?: unknown; body?: unknown };
  if (typeof status === "string" && /^[A-Z_]{2,40}$/.test(status)) details.status = status;
  const reason = typeof body === "object" && body !== null ? (body as { error?: unknown }).error : undefined;
  if (typeof reason === "string" && /^[a-z_]{2,40}$/.test(reason)) details.reason = reason;
  return details;
}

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

  let tenant: TenantContext | null;
  try {
    tenant = await resolveTenant(env.DB, claims, routerFor(env));
  } catch (error) {
    // The person and the company are known, but not where the company's data
    // lives: the tenants table could not be read, or it names a database this
    // server does not have. The call stops here. It is never answered from
    // another database.
    console.error(JSON.stringify({ event: "tenant_route_failed", ...safeToLog(error) }));
    return Response.json(
      { jsonrpc: "2.0", error: { code: -32603, message: "The server could not find where your company's data lives. Try again in a moment." }, id: null },
      { status: 500 },
    );
  }
  if (!tenant) {
    // A real token, but its user has left the company it names. Signing in
    // again lets them choose only a company they belong to today.
    return unauthorized(resource, "You no longer belong to the company this connection was made for.");
  }

  // An events/* request must name its event in the Mcp-Name header too (step 15). The SDK checks this header for
  // its own methods only, so the check is here, once the caller is known: a mismatch is answered with 400.
  const mismatch = await eventHeaderMismatch(request);
  if (mismatch) return mismatch;

  return mcpHandler.fetch(request, {
    authInfo: {
      token,
      clientId: claims.azp,
      scopes: typeof claims.scope === "string" ? claims.scope.split(" ") : [],
      expiresAt: claims.exp,
      extra: { tenant },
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
    // They were removed from the only company they had. Signing in is what
    // gives a person a company of their own, so the page offers to sign out.
    return noCompanyPage(signed.session.user.email);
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
 * The page behind an invitation link (see invite_member in members.ts).
 *
 * The id in the link is the key, so the page says as little as it can to
 * anybody else. A person who is not signed in sees the sign-in page. A
 * signed-in person sees the invitation only when Better Auth confirms that it
 * is still waiting and is addressed to their email address. Every other case
 * gets the same words, so the page does not tell a stranger whether an
 * invitation exists.
 */
async function showInvitation(request: Request, env: Env): Promise<Response> {
  const id = new URL(request.url).searchParams.get("id") ?? "";
  if (!/^[A-Za-z0-9]{16,64}$/.test(id)) {
    return messagePage("This invitation link is not complete", "Ask the person who invited you to send the link again.");
  }

  // The sign-in server is built only now, when it is about to be used.
  // Building it starts work that must finish inside this same request, so it
  // is never built on a path that returns without waiting for it.
  const auth = createAuth(env);
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session) return signInPage({ forInvitation: true });

  let invitation: Awaited<ReturnType<typeof auth.api.getInvitation>>;
  try {
    invitation = await auth.api.getInvitation({ query: { id }, headers: request.headers });
  } catch (error) {
    // Better Auth says no with an error of its own, a refusal in the 400s:
    // there is no such invitation, it is not waiting any more, or it is not
    // for this person. Any other failure is a fault, not an answer about the
    // invitation. It is passed on, and the person is told to try again, not
    // that their invitation cannot be used.
    if (error instanceof APIError && error.statusCode >= 400 && error.statusCode < 500) {
      return invitationUnusablePage(session.user.email);
    }
    throw error;
  }

  // The admin who made it must still be an admin today. Better Auth refuses
  // to join on such an invitation (see auth.ts), so the page does not offer it.
  if ((await currentRole(env.DB, invitation.organizationId, invitation.inviterId)) !== "admin") {
    return invitationUnusablePage(session.user.email);
  }

  return invitationPage({
    id,
    companyName: invitation.organizationName,
    role: invitation.role,
    inviterEmail: invitation.inviterEmail,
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
