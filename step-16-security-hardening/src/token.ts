// Checks the access token that comes with a request to /mcp.
//
// The sign-in server signs every access token with a private key. The public
// half of that key is enough to check a signature, and it can not make one.
// So this file never needs the secret: it reads the public keys and checks.
//
// It does not load Better Auth. /mcp is called far more often than anyone
// signs in, and this keeps each call light.

import { type JWK, type JWTPayload, createLocalJWKSet, errors, jwtVerify } from "jose";

/** What a token must say to be accepted. */
export type TokenRules = {
  /** The sign-in server that must have issued it. */
  issuer: string;
  /** The address it must have been made for. */
  resource: string;
  /** How long the sign-in server lets an access token live, in seconds. */
  lifetimeSeconds: number;
};

/** What a verified access token says. `azp` is the id of the app it was given to. */
export type AccessTokenClaims = JWTPayload & { azp: string };

/**
 * Returns what the token says, or null when the token is not acceptable.
 *
 * One call checks all of this:
 *   - the signature, so nobody changed or made up the token,
 *   - the issuer, so it came from this server's own sign-in server,
 *   - the audience, so it was made for /mcp and not for something else,
 *   - the expiry, so an old token stops working,
 *   - the type, so it is an access token and not another kind of signed token.
 */
export async function verifyAccessToken(
  db: D1Database,
  token: string,
  rules: TokenRules,
): Promise<AccessTokenClaims | null> {
  // Not even shaped like a signed token (three parts of base64url): refused before the keys are read, so that any
  // text in an Authorization header does not cost a read of the sign-in database (step 16).
  if (!/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token)) return null;

  // Better Auth's jwt plugin keeps its keys in this table. When a key is
  // retired it gets an expiry date, and no new token is signed with it. A
  // token signed just before that moment is still honest, so the key stays
  // good for as long as that last token can live, and no longer.
  const stillGood = new Date(Date.now() - rules.lifetimeSeconds * 1000).toISOString();
  const rows = await db
    .prepare("SELECT id, publicKey FROM jwks WHERE expiresAt IS NULL OR expiresAt > ?")
    .bind(stillGood)
    .all<{ id: string; publicKey: string }>();
  const keys = rows.results.map((row) => ({ ...(JSON.parse(row.publicKey) as JWK), kid: row.id }));

  try {
    const { payload } = await jwtVerify(token, createLocalJWKSet({ keys }), {
      issuer: rules.issuer,
      audience: rules.resource,
      // The one signing method this server uses. A token that names any other is refused.
      algorithms: ["EdDSA"],
      typ: "at+jwt",
      requiredClaims: ["exp", "sub", "azp"],
    });

    // A token tied to a client's own key must come with a proof this server
    // does not check, so it is refused instead of being accepted without one.
    if (payload.cnf !== undefined) return null;

    // "azp" names the app the token was given to. Being present is not
    // enough: it must be a real name, not an empty text or a number.
    const { azp } = payload;
    if (typeof azp !== "string" || azp === "") return null;

    return { ...payload, azp };
  } catch (error) {
    // The token failed a check. Anything else, such as the database not
    // answering, is a real fault and must not look like a bad token.
    if (error instanceof errors.JOSEError) return null;
    throw error;
  }
}
