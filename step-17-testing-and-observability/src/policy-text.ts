// Splitting a policy document into passages: one passage for each rule.
//
// WHY ONE RULE EACH. A search returns passages, and an answer cites them. If
// a passage were a whole page, the citation would point at a page and a
// person would have to read all of it to check the answer. With one rule in
// each passage, the citation points at one line.
//
// A document is plain text. A rule is a line that starts with its number:
//
//     # Discount policy
//
//     Owner: Sales manager
//
//     1. A salesperson may give a discount of up to 15% without asking anyone.
//     2. A discount above 15% needs the sales manager's approval.
//        It must be given before the order is confirmed.
//
// Line 5 starts the first rule and line 6 the second. The indented line
// below rule 2 belongs to it. The heading and the owner line are no rules, so
// they are no passages.
//
// This file uses nothing from the Worker, so the loading script on your own
// computer (scripts/embed.ts) splits a document in exactly the same way.

/** The most characters a document may hold. */
export const MOST_DOCUMENT_CHARACTERS = 12_000;
/** The most rules a document may hold. Each rule is embedded, and the embeddings are made in one call. */
export const MOST_RULES = 60;
/** The longest a rule may be. A rule much longer than this is several rules. */
export const LONGEST_RULE = 600;

/** One rule, and the line of the document it starts on (counted from 1). */
export type Passage = { line: number; content: string };

export type Split =
  | {
      passages: Passage[];
      /** Lines that are no heading and belong to no rule, such as "Owner: Sales manager". They are not stored. */
      ignoredLines: number;
    }
  | {
      /** What is wrong with the document, and what to send instead. */
      problem: string;
    };

/** A line that starts a rule: a number, then a dot or a bracket, then the rule. */
const RULE_START = /^\s*\d{1,3}[.)]\s+(\S.*)$/;
/** A heading, as in Markdown. */
const HEADING = /^\s*#/;

/** Splits a document into one passage for each numbered rule. */
export function splitIntoPassages(text: string): Split {
  if (text.length > MOST_DOCUMENT_CHARACTERS) {
    return {
      problem: `The document is too large: ${text.length.toLocaleString("en-US")} characters, and the most is ${MOST_DOCUMENT_CHARACTERS.toLocaleString("en-US")}. Split it into several documents, one for each subject, and load each one.`,
    };
  }

  const passages: Passage[] = [];
  let ignoredLines = 0;
  // The rule that the lines below still belong to, if any.
  let open: Passage | null = null;

  // Windows writes line ends as two characters. Either kind counts as one line end.
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  for (const [index, line] of lines.entries()) {
    const ruleText = RULE_START.exec(line)?.[1];
    if (ruleText !== undefined) {
      open = { line: index + 1, content: ruleText };
      passages.push(open);
    } else if (line.trim() === "" || HEADING.test(line)) {
      // An empty line or a heading ends the rule above it.
      open = null;
    } else if (open) {
      // More of the rule above.
      open.content += ` ${line.trim()}`;
    } else {
      ignoredLines++;
    }
  }

  if (passages.length === 0) {
    return {
      problem: 'The document has no numbered rules. Write each rule on a line of its own, starting with its number, such as "1. A discount above 15% needs approval."',
    };
  }
  if (passages.length > MOST_RULES) {
    return {
      problem: `The document has ${passages.length} rules, and the most is ${MOST_RULES}. Split it into several documents, one for each subject, and load each one.`,
    };
  }

  for (const passage of passages) {
    // Runs of spaces and tabs become one space, so the same rule always has the same text.
    passage.content = passage.content.replace(/\s+/g, " ").trim();
    if (passage.content.length > LONGEST_RULE) {
      return {
        problem: `The rule on line ${passage.line} is ${passage.content.length} characters long, and the most is ${LONGEST_RULE}. A rule that long is several rules: give each one its own number.`,
      };
    }
  }

  return { passages, ignoredLines };
}
