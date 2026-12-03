// Search by meaning, across companies: can a search of one company ever
// return a passage or a product of another?
//
// Three companies. Alpha and Charlie share the shared tables: Alpha with the
// "standard" sample policies, Charlie with the "strict" ones. Bravo is an
// enterprise company with a database of its own, and has the strict ones.
// Every rule is marked with its company, so one rule in the wrong answer
// shows at once.
//
// Two locks keep them apart: the "where org_id = $1" in the search query,
// and row-level security in the database. Each is tested here with the other
// out of the way.

import { beforeAll, describe, expect, it, vi } from "vitest";
import { POLICY_SEARCH_SQL, PRODUCT_NAME_SQL, PRODUCT_SEARCH_SQL, wordsOf } from "../../src/search-sql";
import { NO_POLICIES } from "../../src/search-policy-tool";
import { embedForTests } from "../../src/test-embedder";
import { newUser } from "../../test/connect";
import { dataOf, mcpClient, textOf } from "../../test/mcp";
import { DEDICATED, opened, prepareForSearch, seedCompany, sql, sqlAsServer, withoutRowLevelSecurity } from "../../test/sales-db";
import type { DatabaseName } from "../../src/tenant";
import questionSet from "../../evals/retrieval.json";
import { type User, markPolicies, sharedAndDedicated } from "./two-companies";

type Passage = { document: string; title: string; line: number; content: string; similarity: number };
type PolicyAnswer = { abstained: boolean; passages: Passage[] };
type ProductAnswer = { found: boolean; products: { name: string; category: string; description: string; matched: string }[] };

let alpha: User;
let bravo: User;
let charlie: User;

/** A rule that only one company has, in words nobody else uses. */
const SECRETS = {
  alpha: "The quokka code for the Alpha vault is 7741.",
  bravo: "The numbat code for the Bravo vault is 2265.",
  charlie: "The wombat code for the Charlie vault is 9038.",
};

beforeAll(async () => {
  ({ alpha, bravo } = await sharedAndDedicated());

  // A third company, in the same shared tables as Alpha, with the other set of policies.
  charlie = await newUser("Charlie Admin");
  await seedCompany(charlie.orgId);
  await prepareForSearch(charlie.orgId, "strict");
  await markPolicies(charlie.orgId, "charlieonly rule");
  for (const table of ["products", "categories"]) {
    await sql(`update ${table} set name = name || ' (charlie)' where org_id = $1`, [charlie.orgId]);
  }

  // Each admin loads a document of their own, through the tool, under the SAME name.
  for (const [user, secret] of [[alpha, SECRETS.alpha], [bravo, SECRETS.bravo], [charlie, SECRETS.charlie]] as const) {
    const reply = await mcpClient(user.accessToken).callTool("add_policy_document", { document_id: "vault", title: "Vault policy", text: `1. ${secret}` });
    expect(reply.result.isError, textOf(reply)).toBeFalsy();
  }
});

const search = async (user: User, question: string): Promise<PolicyAnswer> => {
  const reply = await mcpClient(user.accessToken).callTool("search_sales_policy", { question });
  expect(reply.result.isError, `${question}: ${textOf(reply)}`).toBeFalsy();
  return dataOf<PolicyAnswer>(reply);
};
const find = async (user: User, looking_for: string): Promise<ProductAnswer> => {
  const reply = await mcpClient(user.accessToken).callTool("find_products", { looking_for });
  expect(reply.result.isError, `${looking_for}: ${textOf(reply)}`).toBeFalsy();
  return dataOf<ProductAnswer>(reply);
};

/** Every rule a company really has in a database, read by the owner, who sees everything. */
const rulesOf = async (user: User, database?: DatabaseName): Promise<string[]> =>
  (await sql("select content from policy_passages where org_id = $1", [user.orgId], database)).map((row) => String(row.content));

/** An embedding as pgvector reads it. */
const vectorOf = (text: string): string => `[${(embedForTests([text])[0] ?? []).join(",")}]`;

/** Questions that try every subject, the twelve of the question set among them. */
const QUESTIONS = [
  ...questionSet.questions.map((question) => question.question),
  "discount",
  "What does the vault policy say about the code?",
  ...Object.values(SECRETS),
];

describe("each company searches its own policies", () => {
  it("gives the same question each company's own rule", async () => {
    const question = "What is the biggest discount I can give on my own?";

    // Alpha has the standard policies: up to 15%, on line 5.
    expect((await search(alpha, question)).passages[0]).toMatchObject({
      document: "discounts",
      line: 5,
      content: "A salesperson may give a discount of up to 15% on an order without asking anyone. (alphaonly rule)",
    });
    // Bravo, in its own database, and Charlie, in the same tables as Alpha, have the strict ones: up to 10%, on line 6.
    expect((await search(bravo, question)).passages[0]).toMatchObject({
      document: "discounts",
      line: 6,
      content: "A salesperson may give a discount of up to 10% on an order without asking anyone. (bravo)",
    });
    expect((await search(charlie, question)).passages[0]).toMatchObject({
      document: "discounts",
      line: 6,
      content: "A salesperson may give a discount of up to 10% on an order without asking anyone. (charlieonly rule)",
    });
  });

  it("never returns another company's passage, whatever is asked", async () => {
    const own = { alpha: await rulesOf(alpha), bravo: await rulesOf(bravo, DEDICATED), charlie: await rulesOf(charlie) };
    // Each has its fifteen sample rules and the one it loaded itself.
    expect([own.alpha.length, own.bravo.length, own.charlie.length]).toEqual([16, 16, 16]);

    let returned = 0;
    for (const [user, name, others] of [
      [alpha, "alpha", /\(bravo\)|charlieonly|numbat|wombat|stale shared copy|wrong database/],
      [bravo, "bravo", /alphaonly|charlieonly|quokka|wombat|stale shared copy|wrong database/],
      [charlie, "charlie", /alphaonly|\(bravo\)|quokka|numbat|stale shared copy|wrong database/],
    ] as const) {
      for (const question of QUESTIONS) {
        const reply = await mcpClient(user.accessToken).callTool("search_sales_policy", { question });
        // Nothing of another company's is anywhere in the reply: not in a passage, not in the words.
        expect(JSON.stringify(reply.result), `${name}: ${question}`).not.toMatch(others);
        for (const passage of dataOf<PolicyAnswer>(reply).passages) {
          expect(own[name], `${name}: ${question}`).toContain(passage.content);
          returned++;
        }
      }
    }
    // The check above must have had passages to look at.
    expect(returned).toBeGreaterThan(60);
  });

  it("does not find another company's rule, even when asked in that rule's exact words", async () => {
    // Asked by its owner, each secret is found, as the closest there can be.
    expect((await search(alpha, SECRETS.alpha)).passages[0]).toMatchObject({ document: "vault", content: SECRETS.alpha, similarity: 1 });
    expect((await search(bravo, SECRETS.bravo)).passages[0]).toMatchObject({ document: "vault", content: SECRETS.bravo, similarity: 1 });
    expect((await search(charlie, SECRETS.charlie)).passages[0]).toMatchObject({ document: "vault", content: SECRETS.charlie, similarity: 1 });

    // Asked by anybody else, in the very same words, it is not there.
    for (const [user, theirs] of [
      [alpha, [SECRETS.bravo, SECRETS.charlie]],
      [bravo, [SECRETS.alpha, SECRETS.charlie]],
      [charlie, [SECRETS.alpha, SECRETS.bravo]],
    ] as const) {
      for (const secret of theirs) {
        const answer = await search(user, secret);
        expect(answer.passages.map((passage) => passage.content)).not.toContain(secret);
        // The best it can find is its own vault rule, which shares most of the words.
        expect(answer.passages[0]?.similarity ?? 0).toBeLessThan(1);
      }
    }
  });

  it("answers the enterprise company from its own database only", async () => {
    await search(bravo, "discount"); // the first call looks the route up
    const start = opened.length;
    for (const question of QUESTIONS) await search(bravo, question);
    await find(bravo, "something to wash clothes with");

    expect(opened.slice(start).length).toBe(QUESTIONS.length + 1);
    expect(new Set(opened.slice(start))).toEqual(new Set([DEDICATED]));
  });
});

describe("the two locks, one at a time", () => {
  it("keeps the companies apart by the query alone, with row-level security out of the way", async () => {
    // Alpha and Charlie are in the same tables. As the owner, the database hides nothing.
    await withoutRowLevelSecurity(async () => {
      for (const [user, others] of [[alpha, /charlieonly|wombat|stale shared copy/], [charlie, /alphaonly|quokka|stale shared copy/]] as const) {
        for (const question of QUESTIONS) {
          const reply = await mcpClient(user.accessToken).callTool("search_sales_policy", { question });
          expect(JSON.stringify(reply.result), question).not.toMatch(others);
        }
        // By meaning and by name: the catalogue search has two queries, and each names the company itself.
        for (const lookingFor of ["something to wash clothes with", "Detergent", "kg"]) {
          const products = dataOf<ProductAnswer>(await mcpClient(user.accessToken).callTool("find_products", { looking_for: lookingFor })).products;
          expect(products.length, lookingFor).toBeGreaterThan(0);
          // A join that forgot the company would list a product once for each company's category of that id.
          expect(new Set(products.map((product) => product.name)).size, lookingFor).toBe(products.length);
          for (const product of products) {
            // Charlie's products and categories are marked "(charlie)". Alpha's are not marked at all.
            expect(product.name.endsWith(" (charlie)"), `${lookingFor}: ${product.name}`).toBe(user === charlie);
            expect(product.category.endsWith(" (charlie)"), `${lookingFor}: ${product.category}`).toBe(user === charlie);
            expect(`${product.name} ${product.category}`, lookingFor).not.toContain("stale shared copy");
          }
        }
      }
    });
  });

  it("tells a company with no policies that it has none, although its neighbours in the same tables have plenty", async () => {
    const newcomer = await newUser("Delta Admin");
    await withoutRowLevelSecurity(async () => {
      const reply = await mcpClient(newcomer.accessToken).callTool("search_sales_policy", { question: SECRETS.charlie });
      // Not "your policies were embedded with another model": the passages it would be counting are not its own.
      expect(reply.result.isError, textOf(reply)).toBeFalsy();
      expect(dataOf<PolicyAnswer>(reply)).toMatchObject({ abstained: true, passages: [] });
      expect(textOf(reply)).toBe(NO_POLICIES);
    });
  });

  it("replaces only one's own document by the query alone, with row-level security out of the way", async () => {
    // "vault" is a document that Alpha and Charlie both have, in these same tables.
    const before = { alpha: await rulesOf(alpha), charlie: await rulesOf(charlie), staleBravo: await rulesOf(bravo) };
    expect(before.staleBravo.length).toBeGreaterThan(0);

    await withoutRowLevelSecurity(async () => {
      const reply = await mcpClient(alpha.accessToken).callTool("add_policy_document", { document_id: "vault", title: "Vault policy", text: `1. ${SECRETS.alpha}` });
      expect(dataOf<{ document: { replaced: boolean; passages: number } }>(reply).document).toMatchObject({ replaced: true, passages: 1 });
    });

    // Charlie's "vault" is untouched, and so is everything else in the tables.
    expect(await rulesOf(charlie)).toEqual(before.charlie);
    expect(await rulesOf(bravo)).toEqual(before.staleBravo);
    expect((await rulesOf(alpha)).sort()).toEqual([...before.alpha].sort());
    expect(await sql("select org_id from policy_documents where document_id = 'vault' order by org_id")).toEqual([alpha.orgId, charlie.orgId].sort().map((org_id) => ({ org_id })));
  });

  it("keeps the companies apart by row-level security alone, for a search with no company in it", async () => {
    // The same search, with its "where" taken out: the nearest passages of ANY company.
    const noFilter = "select org_id, content from policy_passages order by embedding <=> $1::vector limit 50";
    const theirs = vectorOf(SECRETS.charlie);

    const seenByAlpha = await sqlAsServer(alpha.orgId, noFilter, [theirs]);
    expect(seenByAlpha).toHaveLength(16);
    expect(new Set(seenByAlpha.map((row) => row.org_id))).toEqual(new Set([alpha.orgId]));
    const seenByCharlie = await sqlAsServer(charlie.orgId, noFilter, [theirs]);
    expect(seenByCharlie[0]).toEqual({ org_id: charlie.orgId, content: SECRETS.charlie });
    expect(new Set(seenByCharlie.map((row) => row.org_id))).toEqual(new Set([charlie.orgId]));

    // With no company set, or a company that does not exist, there is nothing to find.
    expect(await sqlAsServer(null, noFilter, [theirs])).toEqual([]);
    expect(await sqlAsServer("no-such-company", noFilter, [theirs])).toEqual([]);
    // And asking for the other company by name finds nothing either.
    expect(await sqlAsServer(alpha.orgId, "select content from policy_passages where org_id = $1", [charlie.orgId])).toEqual([]);
    expect(await sqlAsServer(alpha.orgId, "select title from policy_documents where org_id = $1", [charlie.orgId])).toEqual([]);
    expect(await sqlAsServer(alpha.orgId, "select name from products where org_id = $1 order by description_embedding <=> $2::vector limit 5", [charlie.orgId, theirs])).toEqual([]);
  });

  it("runs the server's own search queries for the company that is set, and for no other", async () => {
    // The server sends the caller's company as $1. Suppose it sent another one.
    const asked = vectorOf(SECRETS.charlie);
    expect(await sqlAsServer(alpha.orgId, POLICY_SEARCH_SQL, [charlie.orgId, asked, "test-lexicon-v1", 3])).toEqual([]);
    expect(await sqlAsServer(alpha.orgId, PRODUCT_SEARCH_SQL, [charlie.orgId, asked, "test-lexicon-v1", 5])).toEqual([]);
    expect(await sqlAsServer(alpha.orgId, PRODUCT_NAME_SQL, [charlie.orgId, wordsOf("kg"), 5])).toEqual([]);
    // With its own company, the same query finds its own rows.
    expect((await sqlAsServer(charlie.orgId, POLICY_SEARCH_SQL, [charlie.orgId, asked, "test-lexicon-v1", 3]))[0]).toMatchObject({ document: "vault", content: SECRETS.charlie });
    expect(await sqlAsServer(charlie.orgId, PRODUCT_NAME_SQL, [charlie.orgId, wordsOf("kg"), 5])).toHaveLength(5);
  });

  it("refuses to write a document or a passage for another company", async () => {
    const refused = { code: "42501" };
    const embedding = vectorOf("A rule planted by a neighbour.");

    await expect(sqlAsServer(alpha.orgId, "insert into policy_documents (org_id, document_id, title, added_by) values ($1, 'planted', 'Planted', 'alpha')", [charlie.orgId])).rejects.toMatchObject(refused);
    // Into a document the other company really has.
    await expect(
      sqlAsServer(
        alpha.orgId,
        "insert into policy_passages (org_id, document_id, line, content, embedding, embedding_model, embedded_of) values ($1, 'vault', 2, 'A rule planted by a neighbour.', $2::vector, 'test-lexicon-v1', md5('A rule planted by a neighbour.'))",
        [charlie.orgId, embedding],
      ),
    ).rejects.toMatchObject(refused);
    // Deleting "its" document deletes nothing: the row is not there to be seen.
    expect(await sqlAsServer(alpha.orgId, "delete from policy_documents where org_id = $1 returning document_id", [charlie.orgId])).toEqual([]);
    expect(await sqlAsServer(alpha.orgId, "delete from policy_documents returning org_id")).toSatisfy((rows: { org_id: string }[]) => rows.every((row) => row.org_id === alpha.orgId));
    expect(await rulesOf(charlie)).toHaveLength(16);
  });
});

describe("loading a document", () => {
  it("replaces one's own document only, although every company has one of that name", async () => {
    const before = { bravo: await rulesOf(bravo, DEDICATED), charlie: await rulesOf(charlie) };

    const reply = await mcpClient(alpha.accessToken).callTool("add_policy_document", { document_id: "vault", title: "Vault policy", text: `1. ${SECRETS.alpha}\n2. The vault is checked every Friday.` });
    expect(dataOf<{ document: { replaced: boolean; passages: number } }>(reply).document).toMatchObject({ replaced: true, passages: 2 });

    expect(await rulesOf(alpha)).toHaveLength(17);
    expect(await rulesOf(bravo, DEDICATED)).toEqual(before.bravo);
    expect(await rulesOf(charlie)).toEqual(before.charlie);
    expect((await search(charlie, SECRETS.charlie)).passages[0]).toMatchObject({ content: SECRETS.charlie, similarity: 1 });
  });

  it("stores an enterprise company's document in its own database, and nowhere else", async () => {
    const reply = await mcpClient(bravo.accessToken).callTool("add_policy_document", { document_id: "bravo-only", title: "Bravo only", text: "1. The bilby ledger is kept by the director." });
    expect(reply.result.isError, textOf(reply)).toBeFalsy();

    expect(await sql("select count(*)::int as n from policy_passages where org_id = $1 and document_id = 'bravo-only'", [bravo.orgId], DEDICATED)).toEqual([{ n: 1 }]);
    expect(await sql("select count(*)::int as n from policy_passages where document_id = 'bravo-only'")).toEqual([{ n: 0 }]);
    expect((await search(bravo, "Who keeps the bilby ledger?")).passages[0]).toMatchObject({ document: "bravo-only", line: 1 });
    expect((await search(alpha, "Who keeps the bilby ledger?")).passages.map((passage) => passage.document)).not.toContain("bravo-only");
  });
});

describe("each company searches its own catalogue", () => {
  it("finds a product by name in one's own catalogue only", async () => {
    expect((await find(alpha, "Secret")).products.map((product) => product.name)).toEqual(["Alpha Secret"]);
    expect((await find(bravo, "Secret")).products.map((product) => product.name)).toEqual(["Bravo Secret"]);
    expect(await find(charlie, "Secret")).toMatchObject({ found: false, products: [] });
    // A mark that only another company's names carry matches nothing.
    expect(await find(alpha, "(bravo)")).toMatchObject({ found: false });
    expect(await find(alpha, "(charlie)")).toMatchObject({ found: false });
  });

  it("finds a product by meaning in one's own catalogue only", async () => {
    for (const lookingFor of ["something to wash clothes with", "a cold drink for a party", "flour for making bread", "tea"]) {
      const seen = { alpha: await find(alpha, lookingFor), bravo: await find(bravo, lookingFor), charlie: await find(charlie, lookingFor) };

      for (const [name, mark] of [["bravo", " (bravo)"], ["charlie", " (charlie)"]] as const) {
        expect(seen[name].products.length, `${name}: ${lookingFor}`).toBeGreaterThan(0);
        for (const product of seen[name].products) expect(product.name, `${name}: ${lookingFor}`).toContain(mark);
      }
      expect(seen.alpha.products.length, lookingFor).toBeGreaterThan(0);
      expect(JSON.stringify(seen.alpha), lookingFor).not.toMatch(/\(bravo\)|\(charlie\)|stale shared copy|wrong database/);
    }
  });
});

describe("the log line of a search", () => {
  it("names the company first, and holds nothing of the question or the answer", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      await search(alpha, SECRETS.alpha);
      await find(alpha, "Secret");
      const lines = log.mock.calls.map((call) => String(call[0])).filter((line) => line.includes('"tool_call"'));

      expect(lines.map((line) => (JSON.parse(line) as { tool: string }).tool)).toEqual(["search_sales_policy", "find_products"]);
      for (const line of lines) {
        expect(Object.keys(JSON.parse(line) as object)).toEqual(["event", "tenant", "user", "app", "tool", "outcome", "ms", "request"]);
        expect(JSON.parse(line)).toMatchObject({ tenant: `org:${alpha.orgId}`, user: alpha.userId, outcome: "ok" });
        expect(line).not.toMatch(/quokka|vault|7741|Secret/);
      }
    } finally {
      log.mockRestore();
    }
  });
});
