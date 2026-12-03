// npm run eval:retrieval             with the stand-in embedder: no network, what CI runs
// npm run eval:retrieval -- --real   with the real model (needs "npx wrangler login")
//
// MEASURES THE SEARCH, with the question set in evals/retrieval.json.
//
// Two numbers come out of it:
//
//   found in the top three   Of the questions the policies answer, for how
//                            many is the expected rule among the passages
//                            the search returns?
//   abstained                Of the questions the policies do not answer,
//                            for how many does the search return nothing?
//
// It exits with an error when either number is below "mustReach" in the
// file. So a change that makes the search worse fails here, before anyone
// trusts an answer that is no longer right.
//
// HOW. It starts a Postgres inside this program (no Neon needed), runs the
// migrations, loads each set of sample policies for a company of its own,
// and asks every question the way the server does: as the server's database
// user, in a read-only transaction with the company and the vector index's
// setting set, with the server's own SQL and the server's own "close enough"
// filter (both in src/search-sql.ts), at the model's own threshold.
//
// It does not go through the tools themselves. "npm test" does that, with
// the same question set (test/retrieval.test.ts).
//
// With --real it also measures the product questions in evals/products.json.

import { readFileSync } from "node:fs";
import { asVector } from "../src/embedding-check.ts";
import { MOST_PASSAGES, MOST_PRODUCTS, POLICY_SEARCH_SQL, PRODUCT_NAME_SQL, PRODUCT_SEARCH_SQL, closeEnough, wordsOf } from "../src/search-sql.ts";
import { DEMO_COMPANY, copyCompany } from "./company-data.ts";
import { type ScriptEmbedder, realEmbedder, testEmbedder } from "./embedders.ts";
import { OWNER_ROLE, startLocalPostgres } from "./local-postgres.ts";
import { SERVER_ROLE } from "./role-check.ts";
import { POLICY_SETS, type PolicySet, prepareCompany } from "./search-data.ts";

type Question = { policies: PolicySet; question: string; expect: { document: string; line: number } | "abstain" };
type QuestionSet = { mustReach: { foundInTopThree: number; abstained: number }; questions: Question[] };
type ProductQuestion = { lookingFor: string; expect: string; kind?: "code" };

const real = process.argv.includes("--real");
const set = JSON.parse(readFileSync("evals/retrieval.json", "utf8")) as QuestionSet;

let embedder: ScriptEmbedder;
try {
  embedder = real ? await realEmbedder() : testEmbedder();
} catch {
  console.error('Could not reach Workers AI. Sign in first with "npx wrangler login", then run this again.');
  process.exit(1);
}

/** The company each set of policies is loaded for. */
const companyOf = (policies: PolicySet): string => `eval-${policies}`;
const two = (similarity: number): string => similarity.toFixed(2);

const { db, become } = await startLocalPostgres();
let failed = false;

try {
  // Each company gets the sample catalogue and one set of policies.
  await become(OWNER_ROLE);
  for (const policies of POLICY_SETS) {
    await copyCompany(db, DEMO_COMPANY, companyOf(policies));
    await prepareCompany(db, companyOf(policies), policies, embedder);
  }

  /** Runs one of the server's searches as the server would: its database user, one transaction, the company set. */
  async function asCompany<Row>(company: string, sql: string, params: unknown[]): Promise<Row[]> {
    await become(SERVER_ROLE);
    await db.exec("begin read only");
    try {
      // The same three settings a search gets from the server (see src/for-tenant.ts).
      await db.query("select set_config('app.tenant_id', $1, true), set_config('statement_timeout', $2, true), set_config('hnsw.iterative_scan', 'strict_order', true)", [company, "5000"]);
      return (await db.query<Row>(sql, params)).rows;
    } finally {
      await db.exec("rollback");
    }
  }

  // ---- the question set: policies ------------------------------------------

  const threshold = embedder.thresholds.policies;
  const vectors = await embedder.embed(set.questions.map((question) => question.question));

  console.log(`The retrieval question set, with ${embedder.model}. A passage counts from a similarity of ${threshold}.\n`);
  let found = 0;
  let abstained = 0;
  let lowestExpected = 1;
  let highestOffTopic = 0;

  for (const [index, question] of set.questions.entries()) {
    const company = companyOf(question.policies);
    // Ten are read, to show where the expected rule stands. The search itself returns three.
    const nearest = await asCompany<{ document: string; line: number; similarity: number }>(company, POLICY_SEARCH_SQL, [company, asVector(vectors[index] ?? []), embedder.model, 10]);
    const returned = closeEnough(nearest.slice(0, MOST_PASSAGES), threshold);
    const top = nearest.slice(0, MOST_PASSAGES).map((passage) => `${passage.document}:${passage.line} ${two(passage.similarity)}`).join(", ");

    let verdict: string;
    if (question.expect === "abstain") {
      const ok = returned.length === 0;
      if (ok) abstained++;
      highestOffTopic = Math.max(highestOffTopic, nearest[0]?.similarity ?? 0);
      verdict = ok ? "abstained" : "ANSWERED";
    } else {
      const { document, line } = question.expect;
      const place = nearest.findIndex((passage) => passage.document === document && passage.line === line) + 1;
      const ok = returned.some((passage) => passage.document === document && passage.line === line);
      if (ok) found++;
      if (place > 0) lowestExpected = Math.min(lowestExpected, nearest[place - 1]?.similarity ?? 0);
      verdict = ok ? `found, place ${place}` : place > 0 ? `MISSED, place ${place}` : "MISSED";
    }
    console.log(`  ${verdict.padEnd(15)}  ${question.policies.padEnd(8)}  ${question.question}`);
    console.log(`  ${" ".repeat(15)}  ${" ".repeat(8)}  nearest: ${top}`);
  }

  const answerable = set.questions.filter((question) => question.expect !== "abstain").length;
  const offTopic = set.questions.length - answerable;
  console.log(`\nFound in the top three: ${found} of ${answerable}   (must reach ${set.mustReach.foundInTopThree})`);
  console.log(`Abstained:              ${abstained} of ${offTopic}   (must reach ${set.mustReach.abstained})`);
  console.log(
    `The expected rules scored ${two(lowestExpected)} or more, and the best passage for an off-topic question ${two(highestOffTopic)} or less. A threshold between the two keeps both numbers.`,
  );
  failed = found < set.mustReach.foundInTopThree || abstained < set.mustReach.abstained;

  // ---- for information: products, with the real model only -------------------

  if (real) {
    const products = (JSON.parse(readFileSync("evals/products.json", "utf8")) as { questions: ProductQuestion[] }).questions;
    const line = embedder.thresholds.products;
    const asked = await embedder.embed(products.map((product) => product.lookingFor));
    const company = companyOf("standard");

    console.log(`\nProducts, for information. A product counts as close in meaning from a similarity of ${line}.\n`);
    const tally = { meaning: 0, words: 0, both: 0, fits: 0, codeByMeaning: 0, codeByWords: 0, codes: 0, turnedAway: 0, nothing: 0 };
    for (const [index, product] of products.entries()) {
      const nearest = await asCompany<{ name: string; similarity: number }>(company, PRODUCT_SEARCH_SQL, [company, asVector(asked[index] ?? []), embedder.model, MOST_PRODUCTS]);
      const named = await asCompany<{ name: string }>(company, PRODUCT_NAME_SQL, [company, wordsOf(product.lookingFor), MOST_PRODUCTS]);
      const byMeaning = closeEnough(nearest, line).map((one) => one.name);
      const byWords = named.map((one) => one.name);
      const top = nearest.slice(0, 3).map((one) => `${one.name} ${two(one.similarity)}`).join(", ");

      let verdict: string;
      if (product.expect === "nothing") {
        tally.nothing++;
        const ok = byMeaning.length === 0 && byWords.length === 0;
        if (ok) tally.turnedAway++;
        verdict = ok ? "turned away" : "RETURNED SOMETHING";
      } else {
        const meaning = byMeaning.includes(product.expect);
        const words = byWords.includes(product.expect);
        if (product.kind === "code") {
          tally.codes++;
          if (meaning) tally.codeByMeaning++;
          if (words) tally.codeByWords++;
        } else {
          tally.fits++;
          if (meaning) tally.meaning++;
          if (words) tally.words++;
        }
        if (meaning || words) tally.both++;
        verdict = `meaning: ${meaning ? "found" : "MISSED"}, words: ${words ? "found" : "missed"}`;
      }
      console.log(`  ${verdict.padEnd(31)}  ${product.lookingFor}`);
      console.log(`  ${" ".repeat(31)}  nearest by meaning: ${top}`);
    }
    console.log(`\nAsked by what it is for:   by meaning ${tally.meaning} of ${tally.fits}, by words ${tally.words} of ${tally.fits}`);
    console.log(`Asked by a pack size:      by meaning ${tally.codeByMeaning} of ${tally.codes}, by words ${tally.codeByWords} of ${tally.codes}`);
    console.log(`Either search, merged:     ${tally.both} of ${tally.fits + tally.codes}`);
    console.log(`Nothing fits, turned away: ${tally.turnedAway} of ${tally.nothing}`);
  }
} finally {
  await db.close();
  await embedder.close();
}

if (failed) {
  console.error("\nFAILED: the search is worse than the question set allows. See the lines marked MISSED or ANSWERED above.");
  process.exit(1);
}
console.log("\nPassed.");
