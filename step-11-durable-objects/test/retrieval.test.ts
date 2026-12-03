// The retrieval question set (evals/retrieval.json), asked through the real
// tool, the way a client asks: twelve questions in a user's own words, each
// with the rule that should come back, or "abstain".
//
// Two numbers are counted, and the run fails when either is below what the
// file says it must reach:
//
//   found in the top three   the expected rule is among the passages returned
//   abstained                an off-topic question gets no passage at all
//
// "npm run eval:retrieval" counts the same two numbers with a script, and
// with --real it uses the real model. Here the stand-in embedder is used, so
// this proves the wiring (the tool, the company, the threshold, the
// citation), on every run, with no network.

import { beforeAll, describe, expect, it } from "vitest";
import questionSet from "../evals/retrieval.json";
import { splitIntoPassages } from "../src/policy-text";
import { type User, memberOf, userWithSampleData } from "./companies";
import type { Connection } from "./connect";
import { dataOf, mcpClient, textOf } from "./mcp";
import { prepareForSearch } from "./sales-db";

type PolicySet = "standard" | "strict";
type Expect = { document: string; line: number } | "abstain";
type Question = { policies: PolicySet; question: string; expect: Expect };
type Answer = { abstained: boolean; passages: { document: string; line: number; content: string; similarity: number }[] };

const questions = questionSet.questions as Question[];
const files = import.meta.glob<string>("../policies/*/*.md", { query: "?raw", import: "default", eager: true });

/** A member of a company that has one set of the sample policies. */
const askers = {} as Record<PolicySet, Connection>;

beforeAll(async () => {
  for (const policies of ["standard", "strict"] as const) {
    const admin: User = await userWithSampleData(`Eval ${policies} Admin`);
    await prepareForSearch(admin.orgId, policies);
    askers[policies] = await memberOf(admin, `Eval ${policies} Admin`);
  }
});

describe("the question set itself", () => {
  it("has twelve questions: for each company, five that its policies answer and one that they do not", () => {
    expect(questions).toHaveLength(12);
    for (const policies of ["standard", "strict"] as const) {
      const own = questions.filter((question) => question.policies === policies);
      expect(own, policies).toHaveLength(6);
      expect(own.filter((question) => question.expect === "abstain"), policies).toHaveLength(1);
    }
    expect(new Set(questions.map((question) => question.question)).size).toBe(12);
  });

  it("expects, for every question, a rule that really stands on that line of that document", () => {
    for (const { policies, question, expect: expected } of questions) {
      if (expected === "abstain") continue;
      const split = splitIntoPassages(files[`../policies/${policies}/${expected.document}.md`] ?? "");
      expect("passages" in split && split.passages.some((passage) => passage.line === expected.line), question).toBe(true);
    }
  });

  it("asks in the user's own words, not by repeating the rule", () => {
    for (const { policies, question, expect: expected } of questions) {
      if (expected === "abstain") continue;
      const split = splitIntoPassages(files[`../policies/${policies}/${expected.document}.md`] ?? "");
      const rule = "passages" in split ? (split.passages.find((passage) => passage.line === expected.line)?.content ?? "") : "";
      // No run of four words of the rule is in the question.
      const words = rule.toLowerCase().split(/\s+/);
      for (let at = 0; at + 4 <= words.length; at++) {
        expect(question.toLowerCase(), question).not.toContain(words.slice(at, at + 4).join(" "));
      }
    }
  });

  it("sets a bar that is at most every question, and at least most of them", () => {
    const answerable = questions.filter((question) => question.expect !== "abstain").length;
    expect(questionSet.mustReach.foundInTopThree).toBeLessThanOrEqual(answerable);
    expect(questionSet.mustReach.foundInTopThree).toBeGreaterThanOrEqual(8);
    expect(questionSet.mustReach.abstained).toBe(questions.length - answerable);
  });
});

describe("the search, measured with the question set", () => {
  it("finds the expected rule in the top three, and abstains when it should, as often as the file demands", async () => {
    let found = 0;
    let abstained = 0;
    const missed: string[] = [];

    for (const { policies, question, expect: expected } of questions) {
      const reply = await mcpClient(askers[policies].accessToken).callTool("search_sales_policy", { question });
      expect(reply.result.isError, `${question}: ${textOf(reply)}`).toBeFalsy();
      const answer = dataOf<Answer>(reply);

      if (expected === "abstain") {
        if (answer.abstained && answer.passages.length === 0) abstained++;
        else missed.push(`should have abstained: ${question}`);
      } else if (answer.passages.some((passage) => passage.document === expected.document && passage.line === expected.line)) {
        found++;
      } else {
        missed.push(`${expected.document}:${expected.line} not returned for: ${question}`);
      }
      // Whatever came back is at most three passages, and each can be cited.
      expect(answer.passages.length, question).toBeLessThanOrEqual(3);
      for (const passage of answer.passages) expect(passage, question).toMatchObject({ document: expect.any(String), line: expect.any(Number), content: expect.any(String) });
    }

    expect(found, missed.join("\n")).toBeGreaterThanOrEqual(questionSet.mustReach.foundInTopThree);
    expect(abstained, missed.join("\n")).toBeGreaterThanOrEqual(questionSet.mustReach.abstained);
  });

  it("answers each company from its own policies: the same subject, a different limit", async () => {
    const limitOf = async (policies: PolicySet): Promise<string> => {
      const reply = await mcpClient(askers[policies].accessToken).callTool("search_sales_policy", { question: "What is the biggest discount I can give on my own?" });
      return dataOf<Answer>(reply).passages[0]?.content ?? "";
    };

    expect(await limitOf("standard")).toBe("A salesperson may give a discount of up to 15% on an order without asking anyone.");
    expect(await limitOf("strict")).toBe("A salesperson may give a discount of up to 10% on an order without asking anyone.");
  });
});
