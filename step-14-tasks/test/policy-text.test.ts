// Splitting a policy document into passages: one for each numbered rule.

import { describe, expect, it } from "vitest";
import { LONGEST_RULE, MOST_DOCUMENT_CHARACTERS, MOST_RULES, type Passage, splitIntoPassages } from "../src/policy-text";

/** The passages of a document that is expected to split. */
function passagesOf(text: string): Passage[] {
  const split = splitIntoPassages(text);
  if ("problem" in split) throw new Error(split.problem);
  return split.passages;
}

/** The problem with a document that is expected to be turned away. */
function problemWith(text: string): string {
  const split = splitIntoPassages(text);
  return "problem" in split ? split.problem : "";
}

describe("one passage for each rule", () => {
  it("gives each numbered rule a passage, with the line it starts on", () => {
    const text = ["# Discount policy", "", "Owner: Sales manager", "", "1. Up to 15% without asking anyone.", "2. Above 15% needs approval."].join("\n");

    expect(splitIntoPassages(text)).toEqual({
      passages: [
        { line: 5, content: "Up to 15% without asking anyone." },
        { line: 6, content: "Above 15% needs approval." },
      ],
      // "Owner: Sales manager" is no rule and no heading.
      ignoredLines: 1,
    });
  });

  it("keeps a rule's following lines with it, until an empty line or a heading", () => {
    const text = ["1. A discount above 15% needs approval.", "   It must be given before the order is confirmed.", "", "A stray line.", "## Returns", "2. Unopened goods may come back."].join("\n");

    expect(splitIntoPassages(text)).toEqual({
      passages: [
        { line: 1, content: "A discount above 15% needs approval. It must be given before the order is confirmed." },
        { line: 6, content: "Unopened goods may come back." },
      ],
      ignoredLines: 1,
    });
  });

  it("reads '1)' as well as '1.', and numbers that are not in order", () => {
    expect(passagesOf("1) First.\n7) Second.\n  12.   Third, after spaces.")).toEqual([
      { line: 1, content: "First." },
      { line: 2, content: "Second." },
      { line: 3, content: "Third, after spaces." },
    ]);
  });

  it("does not take a number inside a sentence, or an amount, for a rule", () => {
    expect(problemWith("Orders above 50,000 rupees get 2.5 percent off.\n15% is the limit.")).toContain("no numbered rules");
    // A number with nothing after it is not a rule either.
    expect(problemWith("1.\n2. ")).toContain("no numbered rules");
  });

  it("counts lines the same way whatever the line ends are, and tidies the spaces inside a rule", () => {
    const windows = "# Policy\r\n\r\n1. A   rule\twith   odd spacing.\r\n2. Another.";
    expect(passagesOf(windows)).toEqual([
      { line: 3, content: "A rule with odd spacing." },
      { line: 4, content: "Another." },
    ]);
    expect(passagesOf(windows.replace(/\r\n/g, "\r"))).toEqual(passagesOf(windows));
    expect(passagesOf(windows.replace(/\r\n/g, "\n"))).toEqual(passagesOf(windows));
  });

  it("splits every sample policy into its five rules, on lines 5 to 9", () => {
    const files = import.meta.glob<string>("../policies/*/*.md", { query: "?raw", import: "default", eager: true });
    expect(Object.keys(files).sort()).toEqual(["standard", "strict"].flatMap((set) => ["credit-terms", "discounts", "returns"].map((name) => `../policies/${set}/${name}.md`)));

    for (const [path, text] of Object.entries(files)) {
      const split = splitIntoPassages(text);
      if ("problem" in split) throw new Error(`${path}: ${split.problem}`);
      expect(split.passages.map((passage) => passage.line), path).toEqual([5, 6, 7, 8, 9]);
      // Only the "Owner:" line is left out.
      expect(split.ignoredLines, path).toBe(1);
      for (const passage of split.passages) expect(passage.content, path).toMatch(/^[A-Z].*\.$/);
    }
  });
});

describe("a document that is turned away", () => {
  it("says so when the document is too large, and what to do", () => {
    const large = `1. ${"a".repeat(MOST_DOCUMENT_CHARACTERS)}`;
    expect(problemWith(large)).toBe("The document is too large: 12,003 characters, and the most is 12,000. Split it into several documents, one for each subject, and load each one.");
    // Exactly at the limit is still read (and then judged like any other).
    expect(problemWith("1. A rule.\n".padEnd(MOST_DOCUMENT_CHARACTERS, " "))).toBe("");
  });

  it("says so when there are no numbered rules", () => {
    for (const text of ["", "   \n\n", "# Only a heading", "Discounts are at the manager's discretion.\n- a bullet\n* another"]) {
      expect(problemWith(text), JSON.stringify(text)).toBe('The document has no numbered rules. Write each rule on a line of its own, starting with its number, such as "1. A discount above 15% needs approval."');
    }
  });

  it("says so when there are too many rules", () => {
    const rules = (count: number) => Array.from({ length: count }, (_, index) => `${index + 1}. Rule.`).join("\n");
    expect(passagesOf(rules(MOST_RULES))).toHaveLength(MOST_RULES);
    expect(problemWith(rules(MOST_RULES + 1))).toBe("The document has 61 rules, and the most is 60. Split it into several documents, one for each subject, and load each one.");
  });

  it("names the line of a rule that is too long", () => {
    const long = `1. Short.\n2. ${"a".repeat(LONGEST_RULE + 1)}`;
    expect(problemWith(long)).toBe("The rule on line 2 is 601 characters long, and the most is 600. A rule that long is several rules: give each one its own number.");
    expect(passagesOf(`1. ${"a".repeat(LONGEST_RULE)}`)).toHaveLength(1);
    // A rule that only becomes too long through the lines below it is caught too.
    expect(problemWith(`1. ${"a".repeat(400)}\n${"b".repeat(300)}`)).toContain("The rule on line 1 is 701 characters long");
  });
});
