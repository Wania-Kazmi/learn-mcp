// The release number (step 18, see RELEASES.md): one number, said the same in
// src/release.ts, package.json and CHANGELOG.md, and told to chat apps.

import { describe, expect, it } from "vitest";
import changelog from "../CHANGELOG.md?raw";
import packageJson from "../package.json";
import { RELEASE } from "../src/release";
import { userWithSampleData } from "./companies";
import { mcpClient } from "./mcp";

describe("the release number", () => {
  it("is the same in release.ts, package.json and the newest entry of the changelog", () => {
    expect(RELEASE).toMatch(/^\d+\.\d+\.\d+$/);
    expect(packageJson.version).toBe(RELEASE);
    const newest = /^## (\S+)/m.exec(changelog)?.[1];
    expect(newest).toBe(RELEASE);
  });

  it("is what the server tells a chat app it is", async () => {
    const admin = await userWithSampleData("Release Number");
    // Since the 2026-07-28 spec a server names itself in the _meta of its answers, not in a handshake.
    const discovered = await mcpClient(admin.accessToken).ask<{ _meta?: Record<string, unknown> }>("server/discover");
    expect(discovered._meta?.["io.modelcontextprotocol/serverInfo"]).toMatchObject({ name: packageJson.name, version: RELEASE });
  });
});
