// How passwords are stored and checked.

import { hashPassword as hashWithScrypt } from "better-auth/crypto";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { hashPassword, verifyPassword } from "../src/password";
import { signIn, signUp } from "./connect";

describe("stored passwords", () => {
  it("never stores the password itself", async () => {
    const stored = await hashPassword("correct horse battery staple");

    expect(stored).toMatch(/^pbkdf2-sha256\$100000\$[0-9a-f]{32}\$[0-9a-f]{64}$/);
    expect(stored).not.toContain("correct horse");
  });

  it("stores the same password differently each time", async () => {
    const first = await hashPassword("correct horse battery staple");
    const second = await hashPassword("correct horse battery staple");

    // Each one has its own random salt.
    expect(first).not.toBe(second);
    expect(await verifyPassword({ hash: first, password: "correct horse battery staple" })).toBe(true);
    expect(await verifyPassword({ hash: second, password: "correct horse battery staple" })).toBe(true);
  });

  it("refuses a wrong password, and a stored text that was changed", async () => {
    const stored = await hashPassword("correct horse battery staple");

    expect(await verifyPassword({ hash: stored, password: "correct horse battery stapl" })).toBe(false);
    expect(await verifyPassword({ hash: stored, password: "" })).toBe(false);

    const lastCharacter = stored.endsWith("0") ? "1" : "0";
    const changed = stored.slice(0, -1) + lastCharacter;
    expect(await verifyPassword({ hash: changed, password: "correct horse battery staple" })).toBe(false);
  });

  it("refuses stored text that is damaged or asks for too much work", async () => {
    const [label, , salt, result] = (await hashPassword("a password")).split("$");

    for (const stored of [
      `${label}$0$${salt}$${result}`,
      `${label}$abc$${salt}$${result}`,
      `${label}$999999999$${salt}$${result}`,
      `${label}$100000$${salt}`,
      `${label}$100000$$`,
    ]) {
      expect(await verifyPassword({ hash: stored, password: "a password" })).toBe(false);
    }
  });

  it("still accepts a password that was stored with Better Auth's default", async () => {
    const stored = await hashWithScrypt("an older password");

    expect(await verifyPassword({ hash: stored, password: "an older password" })).toBe(true);
    expect(await verifyPassword({ hash: stored, password: "not that password" })).toBe(false);
  });

  it("is what signing up and signing in really use", async () => {
    const email = `stored-${crypto.randomUUID()}@example.com`;
    await signUp(email);

    const row = await env.DB.prepare(
      "SELECT account.password FROM account JOIN user ON user.id = account.userId WHERE user.email = ?",
    )
      .bind(email)
      .first<{ password: string }>();
    expect(row?.password).toMatch(/^pbkdf2-sha256\$100000\$/);

    // Signing in with the same password works. It throws if the server refuses.
    await signIn(email);
  });
});
