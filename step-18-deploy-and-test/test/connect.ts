// Signs a test user in and connects a test app, step by step, the way a person
// connects Claude or ChatGPT. Nothing is faked: the tests get their tokens from
// the same sign-in flow a real client uses.

import { exports } from "cloudflare:workers";

const ORIGIN = "http://localhost";
const PASSWORD = "a long password for tests";

/** Where the sign-in server sends the test app back to. Nothing is ever fetched from it. */
export const REDIRECT_URI = "https://client.example/callback";

let nextVisitor = 1;
/**
 * The address of the nth browser of a test file: one of the 65,536 addresses
 * of 198.18.0.0/16, a range kept for tests. (A range of 256 ran out in a file
 * with many people, and every browser after that shared one sign-up limit.)
 */
const visitorAddress = (n: number) => `198.18.${Math.floor(n / 256) % 256}.${n % 256}`;

/**
 * A browser for the tests. It remembers cookies between requests, as a real
 * browser does, and sends every request straight to this Worker.
 */
export class Browser {
  private cookies = new Map<string, string>();
  // Sign-in is rate limited per visitor address, so each browser gets its own.
  private address = visitorAddress(nextVisitor++);

  async fetch(
    path: string,
    init: {
      method?: string;
      json?: unknown;
      form?: Record<string, string>;
      bearer?: string;
      /** The site the request claims to come from. Leave it out for this Worker's own pages. */
      origin?: string;
    } = {},
  ) {
    const headers = new Headers({
      // A real request always has a Host header. This one never crosses a
      // network, so the test sets it by hand.
      Host: "localhost",
      Origin: init.origin ?? ORIGIN,
      "CF-Connecting-IP": this.address,
      // What a browser sends when a person opens a page.
      Accept: "text/html",
      "Sec-Fetch-Mode": "navigate",
    });
    if (this.cookies.size > 0) {
      headers.set("Cookie", [...this.cookies].map(([name, value]) => `${name}=${value}`).join("; "));
    }
    if (init.bearer) headers.set("Authorization", `Bearer ${init.bearer}`);

    let body: string | undefined;
    if (init.json !== undefined) {
      headers.set("Content-Type", "application/json");
      headers.set("Accept", "application/json");
      headers.set("Sec-Fetch-Mode", "cors");
      body = JSON.stringify(init.json);
    } else if (init.form !== undefined) {
      headers.set("Content-Type", "application/x-www-form-urlencoded;charset=UTF-8");
      headers.set("Accept", "application/json");
      body = new URLSearchParams(init.form).toString();
    }

    const response = await exports.default.fetch(
      new Request(new URL(path, ORIGIN), {
        method: init.method ?? (body ? "POST" : "GET"),
        headers,
        body,
        // Hand each redirect back to the test, so it can see where the server sends the person.
        redirect: "manual",
      }),
    );

    for (const cookie of response.headers.getSetCookie()) {
      const [pair = ""] = cookie.split(";");
      const name = pair.slice(0, pair.indexOf("="));
      const value = pair.slice(pair.indexOf("=") + 1);
      if (value === "" || /max-age=0/i.test(cookie)) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
    return response;
  }

  /** Sends JSON and returns the JSON answer, or throws with the server's reason. */
  async post<Answer>(path: string, json: unknown): Promise<Answer> {
    const response = await this.fetch(path, { json });
    const answer = await response.json();
    if (!response.ok) throw new Error(`${path} answered ${response.status}: ${JSON.stringify(answer)}`);
    return answer as Answer;
  }
}

/** Creates an account. The server signs the new user in and makes their personal company. */
export async function signUp(email: string, name = "Test User"): Promise<Browser> {
  const browser = new Browser();
  await browser.post("/api/auth/sign-up/email", { name, email, password: PASSWORD });
  return browser;
}

/** Signs in to an account that already exists. */
export async function signIn(email: string): Promise<Browser> {
  const browser = new Browser();
  await browser.post("/api/auth/sign-in/email", { email, password: PASSWORD });
  return browser;
}

/** What the sign-in server tells every client about itself. */
type ServerMetadata = {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  registration_endpoint: string;
};

/** Reads the server's description of itself, as every client does first. */
export async function discover(): Promise<ServerMetadata> {
  const response = await new Browser().fetch("/.well-known/oauth-authorization-server/api/auth");
  return (await response.json()) as ServerMetadata;
}

/** Registers a new test app and returns its client id. */
export async function registerClient(
  redirectUri = REDIRECT_URI,
  /** "native" for an app on the person's own device, which is sent back to localhost. */
  applicationType: "web" | "native" = "web",
): Promise<string> {
  const server = await discover();
  const client = await new Browser().post<{ client_id: string }>(server.registration_endpoint, {
    client_name: "Test App",
    application_type: applicationType,
    redirect_uris: [redirectUri],
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    // A public client: it has no secret, and proves itself with PKCE instead.
    token_endpoint_auth_method: "none",
  });
  return client.client_id;
}

function base64Url(bytes: ArrayBuffer | Uint8Array): string {
  const text = String.fromCharCode(...new Uint8Array(bytes));
  return btoa(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** The tokens a connected app holds, and what the access token says. */
export type Connection = {
  accessToken: string;
  refreshToken: string;
  /** Tells the app who signed in. It is not for calling /mcp. */
  idToken: string;
  clientId: string;
  /** The user id in the token. */
  userId: string;
  /** The company id in the token. */
  orgId: string;
  claims: Record<string, unknown>;
};

export type ConnectOptions = {
  clientId?: string;
  /** For a user with more than one company: the name of the one to choose. */
  company?: string;
  /** The address the token is asked for. Leave it out to ask for /mcp. */
  resource?: string | null;
  /**
   * Runs while the consent page is on screen, before the test presses Allow.
   * It lets a test change something behind the page's back.
   */
  whileConsentIsOpen?: () => Promise<void>;
  /**
   * The scopes the app asks for, separated by spaces (step 16). Leave it out to
   * ask for none, and get what an app gets by default: all of them.
   */
  scope?: string;
  /**
   * The scopes the person leaves ticked on the consent page (step 16), as the
   * page sends them. Leave it out when they untick nothing.
   */
  consentScope?: string;
};

/**
 * Connects a test app for the user signed in to this browser, and returns its tokens.
 *
 * These are the steps of the OAuth authorization code flow with PKCE:
 *   1. the app sends the person to the sign-in server,
 *   2. the person chooses a company, if they have more than one,
 *   3. the person allows the app,
 *   4. the app swaps the code it got back for tokens.
 */
export async function connect(browser: Browser, options: ConnectOptions = {}): Promise<Connection> {
  const server = await discover();
  const clientId = options.clientId ?? (await registerClient());
  const resource = options.resource === undefined ? `${ORIGIN}/mcp` : options.resource;

  // PKCE: the app keeps a secret (the verifier) and sends only its hash. Later
  // it proves it is the same app by showing the secret itself.
  const verifier = base64Url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = base64Url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
  const state = base64Url(crypto.getRandomValues(new Uint8Array(8)));

  // 1. The app sends the person to the sign-in server.
  const authorize = new URL(server.authorization_endpoint);
  authorize.search = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: REDIRECT_URI,
    code_challenge: challenge,
    code_challenge_method: "S256",
    state,
    ...(resource ? { resource } : {}),
    ...(options.scope ? { scope: options.scope } : {}),
  }).toString();
  let page = await nextPage(await browser.fetch(authorize.pathname + authorize.search));

  // 2. Choose a company.
  if (page.pathname === "/select-company") {
    const html = await (await browser.fetch(page.pathname + page.search)).text();
    // The page escapes names for HTML, so turn the apostrophe back before comparing.
    const choices = [...html.matchAll(/data-company="([^"]+)">([^<]+)</g)].map(([, id, label]) => ({
      id,
      label: label?.replace(/&#39;/g, "'"),
    }));
    const choice = choices.find((candidate) => candidate.label?.includes(options.company ?? ""));
    if (!choice) throw new Error(`No company "${options.company}" among: ${JSON.stringify(choices)}`);

    await browser.post("/api/auth/organization/set-active", { organizationId: choice.id });
    const next = await browser.post<{ url: string }>("/api/auth/oauth2/continue", {
      postLogin: true,
      oauth_query: page.search.slice(1),
    });
    page = new URL(next.url, ORIGIN);
  }

  // 3. Allow the app. The test does what the consent page's own script does.
  if (page.pathname === "/consent") {
    const html = await (await browser.fetch(page.pathname + page.search)).text();
    await options.whileConsentIsOpen?.();

    // For a person with several companies, the page chooses the company it
    // showed once more before it sends the answer.
    const shownCompany = /id="allow"[^>]*data-company="([^"]*)"/.exec(html)?.[1];
    if (shownCompany) {
      await browser.post("/api/auth/organization/set-active", { organizationId: shownCompany });
    }

    const next = await browser.post<{ url: string }>("/api/auth/oauth2/consent", {
      accept: true,
      oauth_query: page.search.slice(1),
      ...(options.consentScope ? { scope: options.consentScope } : {}),
    });
    page = new URL(next.url, ORIGIN);
  }

  const code = page.searchParams.get("code");
  if (!code || page.searchParams.get("state") !== state) {
    throw new Error(`The app did not get a code back. It was sent to: ${page.href}`);
  }

  // 4. Swap the code for tokens. The app does this itself, without the browser's cookies.
  const response = await new Browser().fetch(new URL(server.token_endpoint).pathname, {
    form: {
      grant_type: "authorization_code",
      code,
      redirect_uri: REDIRECT_URI,
      client_id: clientId,
      code_verifier: verifier,
      ...(resource ? { resource } : {}),
    },
  });
  const tokens = (await response.json()) as {
    access_token?: string;
    refresh_token?: string;
    id_token?: string;
  };
  if (!response.ok || !tokens.access_token) {
    throw new Error(`The token request answered ${response.status}: ${JSON.stringify(tokens)}`);
  }

  const claims = readClaims(tokens.access_token);
  return {
    accessToken: tokens.access_token,
    refreshToken: tokens.refresh_token ?? "",
    idToken: tokens.id_token ?? "",
    clientId,
    userId: String(claims.sub ?? ""),
    orgId: String(claims.org_id ?? ""),
    claims,
  };
}

/** Where a response sends the browser next. */
async function nextPage(response: Response): Promise<URL> {
  const location = response.headers.get("Location");
  if (!location) throw new Error(`Expected a redirect, got ${response.status}: ${await response.text()}`);
  return new URL(location, ORIGIN);
}

/**
 * Reads what a token says, without checking it. Only the tests do this, to
 * look inside. The server never trusts a token it has not verified.
 */
export function readClaims(token: string): Record<string, unknown> {
  const payload = token.split(".")[1];
  if (!payload) return {};
  return JSON.parse(atob(payload.replace(/-/g, "+").replace(/_/g, "/"))) as Record<string, unknown>;
}

let userNumber = 1;

/** Signs up a brand-new user and connects an app for them, in one call. */
export async function newUser(name = "Test User"): Promise<Connection & { email: string; browser: Browser }> {
  const email = `user${userNumber++}-${crypto.randomUUID().slice(0, 8)}@example.com`;
  const browser = await signUp(email, name);
  return { ...(await connect(browser)), email, browser };
}
