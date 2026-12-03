// Skills, across companies: can a company ever get another company's playbook?
//
// Four companies. Alpha, Charlie and Delta share the shared tables. Bravo is
// an enterprise company with a database of its own. Alpha, Bravo and Charlie
// each have a playbook, and every line of it is marked with its company, so
// one line in the wrong answer shows at once. Delta has set none. Each
// database also holds a trap: the playbook of a company that does not use it.
//
// THE ADDRESS HOLDS NO COMPANY. Every company asks for the same address,
// skill://company-playbook/SKILL.md, and each gets its own page. So there is
// no address that could name another company's playbook, and the tests below
// try the ones a person might guess.
//
// Two locks keep the companies apart: the "where org_id = $1" in the query,
// and row-level security in the database. Each is tested here with the other
// out of the way.

import { skillEntry } from "@modelcontextprotocol/server/ext/skills";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { READ_PLAYBOOK_SQL, WRITE_PLAYBOOK_SQL } from "../../src/playbook";
import { PLAYBOOK_SKILL } from "../../src/playbook-skill";
import { REVIEW_SKILL } from "../../src/skill-files";
import { skillUri } from "../../src/skills";
import { memberOf } from "../../test/companies";
import { newUser } from "../../test/connect";
import { dataOf, mcpClient, textOf } from "../../test/mcp";
import { DEDICATED, opened, seedCompany, sql, sqlAsServer, withoutRowLevelSecurity } from "../../test/sales-db";
import { ALPHA_ONLY, BRAVO_ONLY, type User, WRONG_DATABASE, sharedAndDedicated } from "./two-companies";

type Entry = { uri: string; frontmatter: { name: string; description: string; metadata?: Record<string, string> }; resources: { uri: string; digest: string; size: number }[] | "dynamic" };
type Cached = { cacheScope?: string; ttlMs?: number };
type Listed = Cached & { skills: Entry[] };
type Got = Cached & { skill: Entry };
type Read = Cached & { contents: { uri: string; mimeType?: string; text?: string }[] };
type Shown = { playbook: { salesTargets: string[]; productTerms: string[]; signOffSteps: string[]; version: number } | null };

const PAGE = skillUri(PLAYBOOK_SKILL);
const REVIEW = skillUri(REVIEW_SKILL);
/** What only Charlie has. */
const CHARLIE_ONLY = /charlieonly/i;

let alpha: User;
let bravo: User;
let charlie: User;
let delta: User;

beforeAll(async () => {
  // Alpha and Bravo come with a playbook each, and a trap in the database each does not use (see two-companies.ts).
  ({ alpha, bravo } = await sharedAndDedicated());

  // A third company in the same shared tables as Alpha. Its admin sets its playbook through the tool.
  charlie = await newUser("Charlie Admin");
  await seedCompany(charlie.orgId);
  const set = await mcpClient(charlie.accessToken).callTool("update_company_playbook", {
    sales_targets: ["Monthly revenue of Rs 900,000 (charlieonly)"],
    product_terms: ["Sugar 5kg: at most 40 bags to an order (charlieonly)"],
    sign_off_steps: ["The charlieonly director signs the review"],
    expected_version: 0,
  });
  expect(set.result.isError, textOf(set)).toBeFalsy();

  // A fourth, in the same shared tables, that has set no playbook.
  delta = await newUser("Delta Admin");
  await seedCompany(delta.orgId);
});

const list = (user: { accessToken: string }) => mcpClient(user.accessToken).ask<Listed>("skills/list");
const get = (user: { accessToken: string }, uri = PAGE) => mcpClient(user.accessToken).ask<Got>("skills/get", { uri });
const read = (user: { accessToken: string }, uri = PAGE) => mcpClient(user.accessToken).ask<Read>("resources/read", { uri });
const page = async (user: { accessToken: string }) => (await read(user)).contents[0]?.text ?? "";
const playbookOf = (entries: Listed) => entries.skills.find((skill) => skill.frontmatter.name === PLAYBOOK_SKILL);
const digestOf = (entry: Entry | undefined) => (entry && entry.resources !== "dynamic" ? entry.resources[0]?.digest : undefined);

/** Each company that has a playbook, with what only it has and what it must never be shown. */
const companies = () =>
  [
    { name: "Alpha", user: alpha, own: /alphaonly playbook/i, others: [BRAVO_ONLY, CHARLIE_ONLY, WRONG_DATABASE] },
    { name: "Bravo", user: bravo, own: /\(bravo\)/i, others: [ALPHA_ONLY, CHARLIE_ONLY, WRONG_DATABASE] },
    { name: "Charlie", user: charlie, own: CHARLIE_ONLY, others: [ALPHA_ONLY, BRAVO_ONLY, WRONG_DATABASE] },
  ] as const;

// ---------------------------------------------------------------------------
// Each company gets its own
// ---------------------------------------------------------------------------

describe("each company gets its own playbook as a skill", () => {
  it("lists the shared skill and the caller's own playbook, and each company's playbook is a different page", async () => {
    const digests = new Set<string | undefined>();
    for (const { name, user } of companies()) {
      const listed = await list(user);
      expect(listed.skills.map((skill) => skill.uri), name).toEqual([REVIEW, PAGE]);
      digests.add(digestOf(playbookOf(listed)));
    }
    // The same address for all three, and three different digests: three different pages.
    expect(digests.size).toBe(3);
    expect(digests.has(undefined)).toBe(false);
  });

  it("serves each company its own lines, through the list, the entry and the page, under one address", async () => {
    for (const { name, user, own } of companies()) {
      const entry = playbookOf(await list(user));
      const text = await page(user);

      // The entry by its address is the entry in the list, and the page is the page that entry announces.
      expect((await get(user)).skill, name).toEqual(entry);
      expect(await skillEntry(PLAYBOOK_SKILL, { "SKILL.md": text }), name).toEqual(entry);
      // The page holds the company's own lines.
      expect(text, name).toMatch(own);
      expect(text.match(/^\d+\. "/gm)?.length, name).toBe(name === "Charlie" ? 3 : 5);
    }
  });

  it("never shows a line of another company's playbook: not in the list, the entry, the page, the ordinary list of pages, or the playbook tool", async () => {
    for (const { name, user, others } of companies()) {
      const client = mcpClient(user.accessToken);
      const replies = {
        "skills/list": await client.send("skills/list"),
        "skills/get": await client.send("skills/get", { uri: PAGE }),
        "resources/read": await client.send("resources/read", { uri: PAGE }),
        "resources/list": await client.send("resources/list"),
        get_company_playbook: await client.callTool("get_company_playbook"),
      };
      for (const [what, reply] of Object.entries(replies)) {
        for (const other of others) expect(JSON.stringify(reply), `${name}, ${what}`).not.toMatch(other);
      }
    }
  });

  it("gives a company that has set no playbook no playbook skill, although its neighbours in the same tables have one", async () => {
    expect((await list(delta)).skills.map((skill) => skill.uri)).toEqual([REVIEW]);
    for (const method of ["skills/get", "resources/read"]) {
      const reply = await mcpClient(delta.accessToken).send(method, { uri: PAGE });
      expect(reply.error?.code, method).toBe(-32602);
      expect(JSON.stringify(reply), method).not.toMatch(/alphaonly|charlieonly|bravo|Monthly revenue/i);
    }
    expect(dataOf<Shown>(await mcpClient(delta.accessToken).callTool("get_company_playbook")).playbook).toBeNull();
    const pages = (await mcpClient(delta.accessToken).ask<{ resources: { uri: string }[] }>("resources/list")).resources.map((resource) => resource.uri);
    expect(pages).toContain(REVIEW);
    expect(pages).not.toContain(PAGE);
  });

  it("has no address that names another company's playbook", async () => {
    const guesses = [
      `skill://${bravo.orgId}/company-playbook/SKILL.md`,
      `skill://company-playbook/${bravo.orgId}/SKILL.md`,
      `skill://company-playbook/SKILL.md?org=${bravo.orgId}`,
      `skill://company-playbook/SKILL.md#${bravo.orgId}`,
      `skill://company-playbook-${bravo.orgId}/SKILL.md`,
      `skill://company-playbook/${bravo.orgId}.md`,
      `skill://org:${bravo.orgId}/company-playbook/SKILL.md`,
      "skill://company-playbook/../company-playbook/SKILL.md/..",
      "skill://bravo/company-playbook/SKILL.md",
      "skill://company-playbooks/SKILL.md",
    ];
    for (const uri of guesses) {
      for (const method of ["skills/get", "resources/read"]) {
        const reply = await mcpClient(alpha.accessToken).send(method, { uri });
        expect(reply.error?.code, `${method} ${uri}`).toBe(-32602);
        // A refusal may repeat the address that was asked for. Apart from that echo, nothing of Bravo is in it.
        expect(JSON.stringify(reply).split(uri).join(""), `${method} ${uri}`).not.toMatch(BRAVO_ONLY);
      }
    }
    // And no tool input names one either.
    for (const [tool, input] of [["get_company_playbook", {}], ["update_company_playbook", { sales_targets: ["A target"], product_terms: [], sign_off_steps: [], expected_version: 0 }]] as const) {
      const reply = await mcpClient(alpha.accessToken).callTool(tool, { ...input, org_id: bravo.orgId });
      expect(reply.result.isError, tool).toBe(true);
      expect(textOf(reply), tool).toContain(`${tool} does not take: org_id`);
    }
  });

  it("answers the enterprise company from its own database only, and a shared-tier company from the shared one only", async () => {
    for (const [user, database] of [[bravo, DEDICATED], [alpha, "HYPERDRIVE"]] as const) {
      // One ordinary call first, so that the front door has looked up where this company's data lives and remembers it.
      await mcpClient(user.accessToken).callTool("get_company_settings");
      const start = opened.length;
      await list(user);
      await get(user);
      await read(user);
      await mcpClient(user.accessToken).callTool("get_company_playbook");
      // Four calls, four connections, each to the company's own database and to no other.
      expect(opened.slice(start), user.email).toEqual([database, database, database, database]);
    }
  });

  it("says of every answer that only this caller may keep it", async () => {
    for (const { name, user } of companies()) {
      expect((await list(user)).cacheScope, name).toBe("private");
      expect((await get(user)).cacheScope, name).toBe("private");
      expect((await read(user)).cacheScope, name).toBe("private");
      expect((await read(user, REVIEW)).cacheScope, name).toBe("private");
      expect((await mcpClient(user.accessToken).ask<Cached>("resources/list")).cacheScope, name).toBe("private");
    }
  });
});

// ---------------------------------------------------------------------------
// The two locks, one at a time
// ---------------------------------------------------------------------------

describe("the two locks on a playbook, one at a time", () => {
  it("keeps the companies apart by the query alone, with row-level security out of the way", async () => {
    await withoutRowLevelSecurity(async () => {
      expect(await page(alpha)).toMatch(/alphaonly playbook/i);
      expect(await page(alpha)).not.toMatch(CHARLIE_ONLY);
      expect(await page(charlie)).toMatch(CHARLIE_ONLY);
      expect(await page(charlie)).not.toMatch(ALPHA_ONLY);
      // And the company with no playbook still has none, with every neighbour's row in plain sight.
      expect((await list(delta)).skills.map((skill) => skill.uri)).toEqual([REVIEW]);
      expect(dataOf<Shown>(await mcpClient(delta.accessToken).callTool("get_company_playbook")).playbook).toBeNull();
    });
  });

  it("keeps the companies apart by row-level security alone, for a query with no company in it", async () => {
    const everyRow = "select org_id, array_to_string(sales_targets, ' | ') as targets from company_playbooks order by org_id";

    // As the server's database user, with a company set: that company's row, and no other.
    expect(await sqlAsServer(alpha.orgId, everyRow)).toEqual([{ org_id: alpha.orgId, targets: expect.stringMatching(/alphaonly playbook/) }]);
    expect(await sqlAsServer(charlie.orgId, everyRow)).toEqual([{ org_id: charlie.orgId, targets: expect.stringMatching(CHARLIE_ONLY) }]);
    expect(await sqlAsServer(delta.orgId, everyRow)).toEqual([]);
    // With no company set at all, nothing.
    expect(await sqlAsServer(null, everyRow)).toEqual([]);
    // The owner of the database sees them all, so the rows really are there: Alpha's, Charlie's, and the
    // stale copy of Bravo's that the trap left in this database. (Other test files add companies of their own.)
    const everybodys = (await sql(everyRow)).map((row) => row.org_id);
    for (const user of [alpha, bravo, charlie]) expect(everybodys).toContain(user.orgId);
    expect(everybodys).not.toContain(delta.orgId);
  });

  it("runs the server's own queries for the company that is set, and for no other", async () => {
    // The query asks for Charlie's row. The transaction is Alpha's. Row-level security answers for Alpha: nothing of Charlie.
    expect(await sqlAsServer(alpha.orgId, READ_PLAYBOOK_SQL, [charlie.orgId])).toEqual([]);
    expect(await sqlAsServer(alpha.orgId, READ_PLAYBOOK_SQL, [alpha.orgId])).toHaveLength(1);
    // And writing Charlie's row from Alpha's transaction is refused by the database.
    const lines = [JSON.stringify(["A target written by somebody else"]), "[]", "[]"];
    // The last value is the version the write is based on: Charlie's real one, so that only the lock can be what stops it.
    await expect(sqlAsServer(alpha.orgId, WRITE_PLAYBOOK_SQL, [charlie.orgId, ...lines, "an-intruder", 1])).rejects.toThrow(/row-level security/);
    await expect(sqlAsServer(alpha.orgId, WRITE_PLAYBOOK_SQL, [delta.orgId, ...lines, "an-intruder", 0])).rejects.toThrow(/row-level security/);
    await expect(sqlAsServer(null, WRITE_PLAYBOOK_SQL, [delta.orgId, ...lines, "an-intruder", 0])).rejects.toThrow(/row-level security/);
    expect(await sql("select count(*)::int as n from company_playbooks where updated_by = 'an-intruder'")).toEqual([{ n: 0 }]);
  });
});

// ---------------------------------------------------------------------------
// Setting a playbook
// ---------------------------------------------------------------------------

describe("setting a playbook", () => {
  /**
   * The playbooks of this file's own four companies, in one database. Other
   * test files run at the same time against the same test database, and add
   * and change playbooks of companies of their own. So this looks at the four
   * companies here and at nobody else.
   */
  const rows = (database?: typeof DEDICATED) =>
    sql(
      "select org_id, version, array_to_string(sales_targets, ' | ') as targets from company_playbooks where org_id = any($1::text[]) order by org_id",
      [[alpha.orgId, bravo.orgId, charlie.orgId, delta.orgId]],
      database,
    );
  /** The rows that were there before and are different now. */
  const changedSince = (before: Awaited<ReturnType<typeof rows>>, after: Awaited<ReturnType<typeof rows>>) =>
    after.filter((row) => {
      const was = before.find((earlier) => earlier.org_id === row.org_id);
      return was === undefined || JSON.stringify(was) !== JSON.stringify(row);
    });

  it("changes one's own playbook only, although every company has one under the same address", async () => {
    const before = { alpha: digestOf(playbookOf(await list(alpha))), bravo: digestOf(playbookOf(await list(bravo))), charlie: digestOf(playbookOf(await list(charlie))) };
    const sharedBefore = await rows();
    const dedicatedBefore = await rows(DEDICATED);

    const reply = await mcpClient(charlie.accessToken).callTool("update_company_playbook", {
      sales_targets: ["Monthly revenue of Rs 950,000 (charlieonly)"],
      product_terms: ["Sugar 5kg: at most 40 bags to an order (charlieonly)"],
      sign_off_steps: ["The charlieonly director signs the review"],
      expected_version: 1,
    });
    expect(reply.result.isError, textOf(reply)).toBeFalsy();

    // Charlie's page changed, and so did its digest: a chat app asks Charlie's users to approve it again.
    expect(digestOf(playbookOf(await list(charlie)))).not.toBe(before.charlie);
    // Nobody else's did. Their users are not asked anything.
    expect(digestOf(playbookOf(await list(alpha)))).toBe(before.alpha);
    expect(digestOf(playbookOf(await list(bravo)))).toBe(before.bravo);
    // In the databases: one row changed, Charlie's, in the shared one.
    expect(changedSince(sharedBefore, await rows())).toEqual([{ org_id: charlie.orgId, version: 2, targets: "Monthly revenue of Rs 950,000 (charlieonly)" }]);
    expect(changedSince(dedicatedBefore, await rows(DEDICATED))).toEqual([]);
  });

  it("stores an enterprise company's playbook in its own database, and leaves the stale copy in the shared one alone", async () => {
    const sharedBefore = await rows();
    const reply = await mcpClient(bravo.accessToken).callTool("update_company_playbook", {
      sales_targets: ["Monthly revenue of Rs 2,000,000 (bravo)"],
      product_terms: [],
      sign_off_steps: ["The (bravo) board signs the review"],
      expected_version: 1,
    });
    expect(reply.result.isError, textOf(reply)).toBeFalsy();

    expect(await sql("select array_to_string(sales_targets, ' | ') as targets from company_playbooks where org_id = $1", [bravo.orgId], DEDICATED)).toEqual([{ targets: "Monthly revenue of Rs 2,000,000 (bravo)" }]);
    // The shared database, where a trap row of Bravo's sits, was not touched.
    expect(changedSince(sharedBefore, await rows())).toEqual([]);
    expect(sharedBefore.map((row) => row.org_id)).toContain(bravo.orgId);
    expect(await page(bravo)).toContain('"Monthly revenue of Rs 2,000,000 (bravo)"');
    expect(await page(bravo)).not.toMatch(WRONG_DATABASE);
  });

  it("is refused for a member, who can still read their own company's playbook and nobody else's", async () => {
    const member = await memberOf(alpha, "Alpha Admin");
    const before = await rows();

    const refused = await mcpClient(member.accessToken).callTool("update_company_playbook", { sales_targets: ["A member's target"], product_terms: [], sign_off_steps: [], expected_version: 1 });
    expect(refused.result.isError).toBe(true);
    expect(textOf(refused)).toContain("Not allowed (403 Forbidden): only an admin of your company can change its playbook");
    expect(changedSince(before, await rows())).toEqual([]);

    // The member's list, entry and page are the admin's: the same company's.
    expect((await list(member)).skills).toEqual((await list(alpha)).skills);
    expect(await page(member)).toBe(await page(alpha));
    expect(await page(member)).not.toMatch(BRAVO_ONLY);
    expect(await page(member)).not.toMatch(CHARLIE_ONLY);
  });
});

// ---------------------------------------------------------------------------
// The shared skill
// ---------------------------------------------------------------------------

describe("the shared skill, across companies", () => {
  it("is the same page for every company, and holds nothing of any of them", async () => {
    const pages = await Promise.all([alpha, bravo, charlie, delta].map(async (user) => (await read(user, REVIEW)).contents[0]?.text ?? ""));

    expect(new Set(pages).size).toBe(1);
    expect(pages[0]).toContain("# Monthly sales review");
    for (const mark of [ALPHA_ONLY, BRAVO_ONLY, CHARLIE_ONLY, WRONG_DATABASE]) expect(pages[0]).not.toMatch(mark);
    for (const user of [alpha, bravo, charlie, delta]) {
      expect(pages[0]).not.toContain(user.orgId);
      expect(pages[0]).not.toContain(user.email);
    }
    // Its entry is the same for every company too: the same digests.
    const entries = await Promise.all([alpha, bravo, charlie, delta].map(async (user) => (await list(user)).skills[0]));
    expect(new Set(entries.map((entry) => JSON.stringify(entry))).size).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// Without a token, and in the log
// ---------------------------------------------------------------------------

describe("skills for nobody, and skills in the log", () => {
  it("hands no list, no entry and no page to a caller without a valid token", async () => {
    for (const token of [null, "not-a-token", alpha.idToken]) {
      const stranger = mcpClient(token);
      for (const [method, params] of [["skills/list", {}], ["skills/get", { uri: PAGE }], ["resources/read", { uri: PAGE }], ["resources/read", { uri: REVIEW }]] as const) {
        const response = await stranger.raw(method, params);
        expect(response.status, `${method} ${String(token).slice(0, 12)}`).toBe(401);
        expect(await response.text(), method).not.toMatch(/playbook|Monthly sales review/i);
      }
    }
  });

  it("writes one line for each call, with the caller's own company first and not one line of the playbook", async () => {
    const log = vi.spyOn(console, "log");
    try {
      await list(bravo);
      await get(bravo);
      await read(bravo);

      const lines = log.mock.calls.map((call) => String(call[0])).filter((line) => line.includes('"event":"skill_call"'));
      expect(lines).toHaveLength(3);
      for (const line of lines) {
        expect(line).toMatch(new RegExp(`^\\{"event":"skill_call","tenant":"org:${bravo.orgId}","user":"${bravo.userId}"`));
        expect(line).not.toContain(alpha.orgId);
        expect(line).not.toMatch(/Monthly revenue|board signs|\(bravo\)|eyJ/);
      }
    } finally {
      log.mockRestore();
    }
  });
});
