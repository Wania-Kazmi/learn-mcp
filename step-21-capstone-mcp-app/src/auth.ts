// The sign-in server.
//
// Better Auth runs inside this same Worker and does three jobs: it signs
// people in, it keeps companies and roles, and it gives Claude and ChatGPT the
// tokens they send with every request to /mcp.
//
// Better Auth has many more routes than this step uses. The front door in
// index.ts lets only the used ones through, so everything else it could do
// stays out of reach from the internet.

import { cimd } from "@better-auth/cimd";
import { mcp } from "@better-auth/mcp";
import { SCOPES } from "./scopes";
import { type BetterAuthOptions, betterAuth } from "better-auth";
import { APIError } from "better-auth/api";
import { jwt, organization } from "better-auth/plugins";
import { type Company, type Role, companiesOf, companyForConnection, currentRole } from "./companies";
import { hashPassword, verifyPassword } from "./password";
import { recordJoin } from "./audit";

/** The token claim that carries the company the user connected as. */
export const COMPANY_CLAIM = "org_id";

/** How long an access token is valid, in seconds. */
export const ACCESS_TOKEN_SECONDS = 600;

/** What a person is told when the admin who invited them may no longer invite. */
export const INVITER_LOST_THE_RIGHT = "The manager who invited you can no longer invite people to this company. Ask one of its managers for a new link.";

/**
 * How long a stored app is still trusted when its metadata document cannot
 * be fetched just now (see cimd below).
 */
export const STORED_APP_IS_TRUSTED_FOR = "24h";

/** The longest name a person may sign up with. It is shown on pages and in tool results. */
const LONGEST_NAME = 80;

/**
 * An app may introduce itself with a metadata document, a small file at a web
 * address that it owns. This Worker fetches that file, so it only does so for
 * addresses on these sites. Any other app has to register instead.
 */
const METADATA_DOCUMENT_SITES = ["claude.ai", "claude.com", "anthropic.com", "chatgpt.com", "openai.com"];

/** A name a person gives at sign-up: no control, format or invisible characters, and no line or paragraph break. */
const PLAIN_NAME = /^[^\p{Cc}\p{Cf}\p{Co}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800<>`\\]+$/u;

/** What the setup needs to know about the place it runs in. */
export type AuthSettings = {
  /** The public address of this Worker, for example https://…workers.dev. */
  baseURL: string;
  /** The secret key that protects sessions and the token signing keys. */
  secret: string;
  /** The companies a user belongs to, read from the database. */
  companiesOf: (userId: string) => Promise<Company[]>;
  /** A user's role in one company right now, read from the database. Null when they are not a member. */
  roleIn: (orgId: string, userId: string) => Promise<Role | null>;
  /** Called when somebody joined a company through an invitation: its audit row. */
  joined?: (orgId: string, userId: string, invitationId: string) => Promise<void>;
};

/** The address every token is made for. A token for any other address is refused. */
export function mcpResource(baseURL: string): string {
  return `${baseURL}/mcp`;
}

/** The name the sign-in server writes into every token as its issuer. */
export function tokenIssuer(baseURL: string): string {
  return `${baseURL}/api/auth`;
}

/**
 * Everything about the sign-in server except where its data is stored.
 * The Worker adds the D1 database (see createAuth below). The command-line
 * tool that generates the tables adds a throwaway database (see auth.cli.ts).
 */
export function authOptions(settings: AuthSettings) {
  return {
    baseURL: settings.baseURL,
    secret: settings.secret,

    // People sign in with an email and a password. The password is stored
    // with a function light enough for the Free plan (see password.ts).
    emailAndPassword: {
      enabled: true,
      password: { hash: hashPassword, verify: verifyPassword },
    },

    // Better Auth's own /token route gives a signed-in browser a token that
    // was not made for /mcp. It is switched off, so the only tokens that exist
    // are the ones from the OAuth flow below.
    disabledPaths: ["/token"],

    // On Cloudflare the visitor's address is in this header. Rate limits use it.
    advanced: { ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] } },

    // When sign-in cannot continue, show this Worker's own page (see index.ts).
    onAPIError: { errorURL: "/sign-in-error" },

    rateLimit: {
      enabled: true,
      // Count attempts in the database. A Worker's memory is not shared
      // between its copies, so a count kept in memory would limit nothing.
      storage: "database",
      // Every counted request costs one database write, and the Free plan has
      // a daily number of those. Reading the public documents is not counted,
      // so nobody can use the writes up just by fetching them.
      customRules: { "/.well-known/**": false, "/jwks": false },
    },

    plugins: [
      // Signs the access tokens, and publishes the public keys that check them.
      jwt({
        // The signing method is fixed here because token.ts accepts only this one.
        jwks: { keyPairConfig: { alg: "EdDSA", crv: "Ed25519" } },
        // Better Auth would otherwise add a token to the answer of every
        // session check, in a header. Nothing here uses it, and like /token
        // above it would be a token that was not made for /mcp.
        disableSettingJwtHeader: true,
      }),

      // Companies and roles. The creator of a company is its admin.
      organization({
        creatorRole: "admin",
        organizationHooks: {
          // An invitation is the word of the admin who made it (see members.ts).
          // That admin may have been removed from the company since, or made
          // a member. Then their word no longer counts, and nobody can join
          // on it. So the right is checked here again, at the moment somebody
          // tries to join, and not only when the invitation was made.
          beforeAcceptInvitation: async ({ invitation }) => {
            if ((await settings.roleIn(invitation.organizationId, invitation.inviterId)) !== "admin") {
              throw new APIError("FORBIDDEN", { message: INVITER_LOST_THE_RIGHT });
            }
          },
          // Joining gives a person the company's data: the company's audit log says who joined, on which invitation.
          afterAcceptInvitation: async ({ invitation, user }) => {
            await settings.joined?.(invitation.organizationId, user.id, invitation.id);
          },
        },
      }),

      // Makes this Worker the OAuth sign-in server for the MCP endpoint.
      mcp({
        loginPage: "/sign-in",
        consentPage: "/consent",

        // Tokens are made for this one address and are refused anywhere else.
        resource: mcpResource(settings.baseURL),

        // Every token belongs to a person. No app gets a token for itself.
        grantTypes: ["authorization_code", "refresh_token"],

        // What an app may ask for: the sign-in scopes, and this server's own
        // three (see scopes.ts). What it gets is what the person approves on
        // the consent page; each call is then checked against it (index.ts).
        scopes: ["openid", "profile", "email", "offline_access", ...SCOPES],

        // No DPoP. A DPoP-bound token must come with a proof that /mcp does not
        // check, so the door refuses every such token (see token.ts). Better
        // Auth offers DPoP to any app that asks, and has no switch to turn it
        // off. Accepting no signing method at all for a DPoP proof does that:
        // the discovery documents then say "dpop_signing_alg_values_supported:
        // []", and no app is told it may bind its tokens.
        dpop: { signingAlgorithms: [] },

        // Short-lived, because a signed token cannot be taken back once issued.
        accessTokenExpiresIn: ACCESS_TOKEN_SECONDS,
        // A refresh token works once. Using an old one again is treated as theft.
        refreshTokenReuseInterval: 0,

        // An app that cannot introduce itself with a metadata document may
        // register instead. The spec still allows this as the fallback.
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,

        // This Worker builds Better Auth for every request, so remember for
        // the life of the process that the resource row is already stored.
        resourceSeedScope: "process",

        // After sign-in, a person with more than one company picks one.
        postLogin: {
          page: "/select-company",
          shouldRedirect: async ({ user, session, isContinuation }) => {
            const companies = await settings.companiesOf(user.id);
            // One company: there is nothing to choose.
            if (companies.length === 1) return false;
            // Several companies: coming back from the picker with a real
            // choice is enough. Anything else shows the picker.
            const chosen = companyForConnection(companies, session.activeOrganizationId);
            if (isContinuation && chosen) return false;
            return true;
          },
          // The company is stored with the consent, so it reaches the token.
          consentReferenceId: async ({ user, session }) => {
            const companies = await settings.companiesOf(user.id);
            const company = companyForConnection(companies, session.activeOrganizationId);
            if (!company) {
              throw new APIError("BAD_REQUEST", { message: "Choose a company before you connect." });
            }
            return company.id;
          },
        },

        // Write the chosen company into the token. /mcp reads it from there,
        // never from anything a tool is given. This runs for every new token,
        // also when an old one is refreshed, so a person who was removed from
        // the company gets no new token for it.
        customAccessTokenClaims: async ({ user, referenceId }) => {
          const companies = user ? await settings.companiesOf(user.id) : [];
          if (!referenceId || !companies.some((company) => company.id === referenceId)) {
            // "invalid_grant" is the standard way to tell a client that its
            // permission has ended and the person must connect again.
            throw new APIError("BAD_REQUEST", {
              error: "invalid_grant",
              error_description: "You no longer belong to the company this connection was made for.",
            });
          }
          return { [COMPANY_CLAIM]: referenceId };
        },
      }),

      // Lets an app introduce itself with a metadata document, which the MCP
      // spec now prefers over registering.
      cimd({
        metadataProfile: "mcp-2026-07-28",
        isMetadataDocumentUrlAllowed: (clientIdUrl) => {
          const host = new URL(clientIdUrl).hostname;
          return METADATA_DOCUMENT_SITES.some((site) => host === site || host.endsWith(`.${site}`));
        },
        // Redirects are not followed, so a document cannot send the Worker elsewhere.
        fetchClientMetadataResource: (input, init) => fetch(input, { ...init, redirect: "manual" }),
        // This Worker builds the sign-in server for every request, so nothing
        // about an app is remembered in memory. The app's document is fetched
        // from the app's own site each time the app is looked up: when a
        // person connects, on the page that asks them to allow it, and each
        // time the app renews its token. When that fetch fails for a moment
        // (the site is slow, or answers with a server error), keep trusting
        // what was stored when the document was last read, for at most a
        // day. Without this, one slow answer from the app's site would stop a
        // person from connecting. A day is the longest the library allows.
        metadataStaleIfError: STORED_APP_IS_TRUSTED_FOR,
      }),
    ],
  } satisfies BetterAuthOptions;
}

/**
 * Builds the sign-in server for one request.
 *
 * It is built per request, not once, because its setup talks to the database,
 * and a Worker may only use a database connection in the request that opened it.
 */
export function createAuth(env: Env) {
  // Without its secret, Better Auth falls back to a value that anyone can look
  // up, and every session and token could then be forged. So stop instead.
  if (typeof env.BETTER_AUTH_SECRET !== "string" || env.BETTER_AUTH_SECRET.length < 32) {
    // The front door logs the kind of a failure, never its message. So this
    // one is given a name that says what is wrong.
    const fault = new Error("BETTER_AUTH_SECRET is missing or shorter than 32 characters.");
    fault.name = "MissingSecret";
    throw fault;
  }

  /**
   * Gives a person their personal company, with them as its admin, unless
   * they already belong to a company.
   *
   * D1 can not save a user and a company as one step. So this is written to
   * be safe to run again: if an earlier try stopped half-way, the next
   * sign-in finishes the job instead of leaving the account stuck.
   *
   * IT NEVER PUTS A PERSON BACK INTO A COMPANY THEY WERE REMOVED FROM. A
   * personal company grows into a real one once its founder invites people.
   * If another admin later removes the founder, the company is still there
   * under the founder's personal name, with other people in it. A half-made
   * company has nobody in it. So only an EMPTY company is finished, and a
   * person who was removed from theirs gets a new, empty one instead.
   */
  const ensureCompany = async (userId: string): Promise<void> => {
    if ((await companiesOf(env.DB, userId)).length > 0) return;

    let slug = `personal-${userId.toLowerCase()}`;
    const earlier = await env.DB.prepare(
      'SELECT id, (SELECT count(*) FROM member WHERE member.organizationId = organization.id) AS members FROM organization WHERE slug = ?',
    )
      .bind(slug)
      .first<{ id: string; members: number }>();
    if (earlier && earlier.members === 0) {
      // The company was saved earlier, but the person was never put in it.
      await auth.api.addMember({ body: { userId, organizationId: earlier.id, role: "admin" } });
      return;
    }
    // Other people are in it, so this person was removed from it. It is no
    // longer theirs. They start again with a company of their own.
    if (earlier) slug = `${slug}-${crypto.randomUUID().slice(0, 8)}`;

    const user = await env.DB.prepare("SELECT name FROM user WHERE id = ?")
      .bind(userId)
      .first<{ name: string }>();
    await auth.api.createOrganization({
      body: { name: `${user?.name ?? "My"}'s company`, slug, userId },
    });
  };

  const auth = betterAuth({
    ...authOptions({
      baseURL: env.BETTER_AUTH_URL,
      secret: env.BETTER_AUTH_SECRET,
      companiesOf: (userId) => companiesOf(env.DB, userId),
      roleIn: (orgId, userId) => currentRole(env.DB, orgId, userId),
      joined: recordJoin,
    }),
    database: env.DB,

    databaseHooks: {
      user: {
        create: {
          // A name is shown on pages and in tool results, so it has a sensible length.
          before: async (user) => {
            const name = user.name.trim();
            if (name.length < 1 || name.length > LONGEST_NAME) {
              throw new APIError("BAD_REQUEST", {
                message: `Your name must be 1 to ${LONGEST_NAME} characters long.`,
              });
            }
            // A name goes into tool results, forms and the audit log, which models read: a line break or a
            // hidden character in it could start a line of its own there, or hide words, and < > ` \\ could pass
            // for markup. (In a sentence the server also puts a name in quotes: see named in people.ts.)
            if (!PLAIN_NAME.test(name)) {
              throw new APIError("BAD_REQUEST", {
                message: "Your name may hold only plain text on one line: no line breaks, no control or invisible characters, and none of < > ` \\.",
              });
            }
            return { data: { ...user, name } };
          },
        },
      },
      session: {
        create: {
          // Every sign-in starts a session. A first sign-in is where a person
          // gets their personal company.
          before: async (session) => {
            await ensureCompany(session.userId);
          },
        },
      },
    },
  });

  return auth;
}

export type Auth = ReturnType<typeof createAuth>;
