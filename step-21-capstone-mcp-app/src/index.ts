// The Worker's front door. Every request arrives here and goes to one of these places:
//
//   /mcp                          the MCP server, for callers with a valid token only
//   /api/auth/* and /.well-known/*  Better Auth: sign-in, tokens and the discovery documents
//   /sign-in, /select-company, /consent   the pages a person sees while connecting
//   /invitation                   the page for accepting an invitation to a company
//   /sign-in-error                the page shown when connecting cannot continue
//   /stripe/webhook               Stripe's signed events, the only way a plan changes (step 20, see stripe-webhook.ts)
//   /billing/checkout             the door to Stripe's page behind an upgrade link (step 20, see billing-pages.ts)
//   /billing/done, /billing/cancelled, /plans   the plain pages of paying (step 20)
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
import { waitUntil } from "cloudflare:workers";
import { APIError } from "better-auth/api";
import { ACCESS_TOKEN_SECONDS, type Auth, createAuth, mcpResource, tokenIssuer } from "./auth";
import { type TenantContext, resolveTenant, tenantKey, tenantSchema } from "./tenant";
import { recordAudit } from "./audit";
import { callLimitReached } from "./call-limit";
import { KNOWN_METHODS, MOST_BODY_BYTES, SCOPES, SCOPE_WORDS, type Scope, TOOL_SCOPES, methodOf, scopeGranted, scopeNeeded, scopesOf } from "./scopes";
import { describeRequest } from "./spans";
import { lineFor, unrunCall } from "./unrun-calls";
import { routerFor } from "./tenant-router";
import { companiesOf, companyForConnection, currentRole } from "./companies";
import { safeToLog } from "./failures";
import { consentPage, invitationPage, invitationUnusablePage, messagePage, noCompanyPage, selectCompanyPage, signInPage } from "./pages";
import { createServer } from "./server";
import { verifyAccessToken } from "./token";

import { checkoutCancelled, checkoutDone, showCheckout, showPlans } from "./billing-pages";
import { stripeWebhook } from "./stripe-webhook";
import { consumeDeadImports, consumeImports } from "./import-consumer";
import { eventHeaderMismatch } from "./event-methods";
import { consumeDeadEvents, consumeEvents } from "./event-queue";
import { queueRole } from "./queue-roles";

// The Durable Object class of this Worker. Cloudflare finds a class by the
// name it is exported under from this file (see "migrations" in wrangler.jsonc).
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
    // The same bound as the door's (step 16), so that the two never disagree.
    maxRequestBodySize: MOST_BODY_BYTES,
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

      // Stripe's events (step 20). Checked by their signature, not by a sign-in: Stripe has none.
      if (url.pathname === "/stripe/webhook") return await stripeWebhook(request);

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
        // Paying, outside the chat (step 20).
        if (url.pathname === "/billing/checkout") return await shownOrTryAgain("checkout", () => showCheckout(request, env));
        if (url.pathname === "/billing/done") return checkoutDone();
        if (url.pathname === "/billing/cancelled") return checkoutCancelled();
        if (url.pathname === "/plans") return showPlans();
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
    // By what the queue is for, so that each environment's own queues reach the same code (step 18, see queue-roles.ts).
    switch (queueRole(batch.queue)) {
      case "order-imports":
        return consumeImports(batch);
      case "order-imports-dlq":
        return consumeDeadImports(batch);
      // The deliveries of the company's events to webhook subscriptions (step 15).
      case "events":
        return consumeEvents(batch);
      case "events-dlq":
        return consumeDeadEvents(batch);
    }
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
      page === "invitation"
        ? "Wait a moment, then open your invitation link again."
        : page === "checkout"
          ? "Nothing was charged. Wait a moment, then open your upgrade link again."
          : "Go back to Claude or ChatGPT and connect again.",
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
 * The door to /mcp. A request passes these checks, in this order:
 *
 *   1. It carries a token.
 *   2. The token is real: signed by this server's sign-in server, made for
 *      this exact address, and not expired (see token.ts).
 *   3. The database says the token's user still belongs to the token's company.
 *   4. The token's scopes allow what the request asks for (step 16, see
 *      scopes.ts): the person gave this app that right on the consent page.
 *   5. The person has not used up their calls of this minute (step 16, see
 *      call-limit.ts).
 *
 * A request that fails 1 to 3 gets a 401 that tells the client where to sign
 * in; 4, a 403 that names the scope it needs, so that the app can ask for it;
 * 5, a 429 that says when to try again. Only a request that passes them all
 * reaches the MCP server.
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

  // What the request asks for, read from its body without using it up.
  const call = await methodOf(request);
  // The request's own span (step 17) says who and what, so a trace can be found by company or by tool. Ids and names
  // of this server's only: a tool's name is put there only when it is one of the server's (see auditAction).
  describeRequest({
    "stockroom.tenant": tenantKey(tenant),
    "enduser.id": tenant.userId,
    "mcp.request.id": tenant.requestId,
    ...(call && typeof call === "object" ? { "mcp.method.name": call.method === "tools/call" ? "tools/call" : auditAction({ method: call.method }), "mcp.tool.name": call.toolName === undefined ? undefined : auditAction(call) } : {}),
  });

  // One message per request (step 16). MCP dropped JSON-RPC batches in its 2025-06-18 revision, but the SDK still
  // serves them to older clients. A batch would carry its calls past the scope check and the call limit below, which
  // read one method from the body, so it is refused before either.
  if (call === "batch") return turnedAway("batch", batchRefused());
  // A body larger than any real request is refused before it is parsed (step 16).
  if (call === "too large") return turnedAway("too large", tooLarge());

  // 4. The limit on all calls (step 16), before anything else is done for the call. Not written to the audit log, only
  // logged: a row for each call of a flood would make the flood twice as heavy. It comes before the scope check, so
  // that calls the scope refuses are counted too, and their audit rows cannot flood the log.
  if (await callLimitReached(tenant, call?.toolName)) {
    console.log(JSON.stringify({ event: "call_limited", tenant: tenantKey(tenant), user: tenant.userId, app: tenant.app, request: tenant.requestId }));
    return turnedAway("call limit", tooManyCalls());
  }

  // 5. The scope (step 16). A refusal goes into the company's audit log: an app asking for more than it was given is
  // worth knowing about.
  if (call) {
    const needed = scopeNeeded(call.method, call.toolName);
    if (!scopeGranted(needed, scopesOf(claims.scope))) {
      await recordAudit(tenant, { action: auditAction(call), outcome: "refused" });
      return turnedAway("missing scope", insufficientScope(resource, needed));
    }
  }

  // An events/* request must name its event in the Mcp-Name header too (step 15). The SDK checks this header for
  // its own methods only, so the check is here, once the caller is known: a mismatch is answered with 400.
  const mismatch = await eventHeaderMismatch(request);
  if (mismatch) return mismatch;

  const started = Date.now();
  const response = await mcpHandler.fetch(request, {
    authInfo: {
      token,
      clientId: claims.azp,
      scopes: typeof claims.scope === "string" ? claims.scope.split(" ") : [],
      expiresAt: claims.exp,
      extra: { tenant },
    },
  });
  if (call?.method === "tools/call") {
    const writing = logUnrunCall(response.clone(), tenant, call, started);
    // A JSON answer is complete already, so its line is written before it goes. A streamed answer (older chat apps)
    // is read after it has gone, so the stream is not held up.
    if ((response.headers.get("content-type") ?? "").startsWith("application/json")) await writing;
    else waitUntil(writing);
  }
  return response;
}

/**
 * The log line of a tool call the MCP SDK answered by itself (step 17, see unrun-calls.ts): arguments the tool's
 * input schema refuses, or a tool the server does not have, which the tool never saw; or an answer that broke the
 * tool's own output schema, which the tool logged as ok. Only the kind is logged, never the SDK's words.
 */
async function logUnrunCall(answer: Response, tenant: TenantContext, call: { method: string; toolName?: string }, started: number): Promise<void> {
  const why = unrunCall(await answer.text());
  if (why === null) return;
  // auditAction names a tool only when it is one of the server's.
  const facts = { tenant: tenantKey(tenant), user: tenant.userId, app: tenant.app, request: tenant.requestId, tool: auditAction(call), ms: Date.now() - started };
  const { level, line } = lineFor(why, facts);
  console[level](JSON.stringify(line));
  describeRequest({ "stockroom.outcome": why === "InvalidOutput" ? "failed" : "refused", "error.type": why });
}

/** A request the door turned away (step 17): the request's span says why, so such traces can be counted. */
function turnedAway(why: string, response: Response): Response {
  describeRequest({ "stockroom.turned_away": why });
  return response;
}

/** The address of the document that describes /mcp and its sign-in server (RFC 9728). */
function metadataOf(resource: string): string {
  const metadata = new URL(resource);
  metadata.pathname = `/.well-known/oauth-protected-resource${metadata.pathname}`;
  return metadata.href;
}

/**
 * The answer to a request that may not come in.
 *
 * The WWW-Authenticate header is how an MCP client learns where to sign in:
 * it names a document that describes this server and its sign-in server, and
 * the scopes to ask for (step 16). When a token was sent but refused, the
 * header also says why.
 */
function unauthorized(resource: string, reason?: string): Response {
  const challenge = [
    ...(reason ? ['error="invalid_token"', `error_description="${reason}"`] : []),
    `scope="${SCOPES.join(" ")}"`,
    `resource_metadata="${metadataOf(resource)}"`,
  ].join(", ");

  return Response.json(
    { jsonrpc: "2.0", error: { code: -32000, message: reason ?? "Sign in to use this server." }, id: null },
    { status: 401, headers: { "WWW-Authenticate": `Bearer ${challenge}` } },
  );
}

/**
 * The answer to a request whose token lacks the scope it needs (step 16).
 *
 * 403 with an insufficient_scope challenge, as the MCP spec says: it names the
 * one scope the request needs, so that the app can ask the person for it and
 * try again (a "step-up"). The words say what the app was not allowed to do.
 */
function insufficientScope(resource: string, needed: Scope): Response {
  const words = `This app was not allowed to ${SCOPE_WORDS[needed]}. Connect it again, and allow that on the consent page.`;
  const challenge = ['error="insufficient_scope"', `scope="${needed}"`, `resource_metadata="${metadataOf(resource)}"`, `error_description="${words}"`].join(", ");
  return Response.json({ jsonrpc: "2.0", error: { code: -32000, message: words }, id: null }, { status: 403, headers: { "WWW-Authenticate": `Bearer ${challenge}` } });
}

/** The answer to a request body over MOST_BODY_BYTES (step 16): 413, and the bound. */
function tooLarge(): Response {
  return Response.json({ jsonrpc: "2.0", error: { code: -32600, message: `The request is too large: at most ${MOST_BODY_BYTES.toLocaleString("en-US")} bytes.` }, id: null }, { status: 413 });
}

/** The answer to a JSON-RPC batch (step 16): 400, and what to send instead. */
function batchRefused(): Response {
  return Response.json({ jsonrpc: "2.0", error: { code: -32600, message: "Send one JSON-RPC message per request: this server does not accept batches." }, id: null }, { status: 400 });
}

/** The answer to a call over the person's limit (step 16): 429, and when to try again. */
function tooManyCalls(): Response {
  return Response.json(
    { jsonrpc: "2.0", error: { code: -32000, message: "Too many calls in one minute from this person. Wait a minute, then try again." }, id: null },
    { status: 429, headers: { "Retry-After": "60" } },
  );
}

/**
 * The action an audit row names for a request refused at the door: a tool's
 * name when it is one of this server's tools, the method when it is one this
 * server answers, and "unknown" otherwise. Whatever else the request said is
 * never written: it came from outside.
 */
function auditAction(call: { method: string; toolName?: string }): string {
  if (call.toolName !== undefined) return Object.hasOwn(TOOL_SCOPES, call.toolName) ? call.toolName : "tools/call";
  return KNOWN_METHODS.has(call.method) ? call.method : "unknown";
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
    // What the app asked for (step 16), so that the page says what the token will allow, and the person can untick some
    // of it. The address was signed by the sign-in server, so the app cannot show the person less than it gets.
    scopes: url.searchParams.has("scope") ? (url.searchParams.get("scope") ?? "").split(" ").filter((scope) => scope !== "") : null,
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
