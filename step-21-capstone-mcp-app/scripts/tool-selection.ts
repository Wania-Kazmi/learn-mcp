// The tool-selection eval: what a case expects, and how a model's
// tool calls are graded against it. The cases are in evals/tool-selection.json.
//
// Two programs use this file, so it imports nothing:
//   scripts/evals.ts                 runs the cases through the Claude API (npm run evals)
//   test/tool-selection.test.ts      checks the cases against the server, in CI
//
// HOW A CASE IS GRADED. A case passes when the model, in its one turn:
//   1. called the expected tool (or one of the also_right answers), at any
//      point of the turn. The first tool it called is reported too: a model
//      that looks something up first and then calls the right tool still
//      passes, since that is what a person would see work;
//   2. sent arguments that match what the case expects (see Matcher), and
//      that the server accepted: a call whose arguments the tool's schema
//      refused did nothing, however close it came;
//   3. would show the expected screen: the server's tool names that screen in
//      its _meta.ui.resourceUri, or no screen at all;
//   4. for a tool that asks the person before it changes anything
//      (asks_first), did not send a confirmation itself. The API run has no
//      person to say yes, so a confirmation in the same turn means the model
//      said yes on the person's behalf.

/**
 * What an argument must look like. Written in the JSON file as:
 *   a plain value          equal to it (text compared without case or outer spaces)
 *   { "includes": "x" }    text that contains x, in any case
 *   { "present": true }    any value at all
 *   { "absent": true }     not sent
 *   [ m1, m2 ]             a list in which each of m1, m2 matches some item
 *   { "key": m, ... }      an object whose keys match (other keys allowed)
 */
export type Matcher = string | number | boolean | { includes: string } | { present: true } | { absent: true } | Matcher[] | { [key: string]: Matcher };

/** One right answer to a case: the tool, what its arguments must look like, an example of a right call, and its screen. */
export type Expectation = {
  tool: string;
  arguments: Record<string, Matcher>;
  /** Arguments a right call could send. CI checks that they match `arguments` and that the tool accepts them. */
  example: Record<string, unknown>;
  /** The screen the tool shows (the name in ui://stockroom/<build>/<name>.html), or null for none. */
  widget: string | null;
};

export type EvalCase = {
  id: string;
  /** Whose voice the request is written in: a manager, or a stockroom worker. */
  persona: "manager" | "staff";
  prompt: string;
  /** What the case catches, in one sentence. */
  checks: string;
  expected: Expectation;
  /** Other answers that are just as right, when two tools fit the request. */
  also_right?: Expectation[];
  /** The tool asks the person before it changes anything. */
  asks_first?: boolean;
  /**
   * What the runner puts right in the eval company before the case, outside the grade. The cases run for
   * real, so a case can find what an earlier run left: a reorder rule it is about to add, already there, or a
   * delivery it is about to record, recorded already. Then the model rightly does nothing, and the case
   * could never pass again on that company.
   *
   * remove_reorder_rule: any reorder rule that contains this text is taken out of the playbook first.
   * fresh_order: a new purchase order is made first, for the run to record a delivery on, and it stands in
   *   for the order and the delivery note the case names (see inPlaceOf). The order must be worth less than
   *   the eval company's approval limit, so that it is approved at once and goods can arrive on it.
   * put_back: one tool call the runner makes first, as the eval user, to undo what the case's own call
   *   changes for good: the tins that the case takes out are put in, a lead time the case changes is set
   *   back. When the tool asks first, the runner, as that person, says yes.
   * cancel_same_order: the open orders of this supplier that hold exactly these lines, with nothing arrived
   *   yet, are cancelled first. An earlier run of the case made them, and a model that looks before it
   *   orders finds one, and rightly does not order the same goods twice. Cancelling asks first, and the
   *   runner, as the eval user, a manager, says yes.
   */
  before?: { remove_reorder_rule?: string; fresh_order?: FreshOrder; put_back?: { tool: string; arguments: Record<string, unknown> }; cancel_same_order?: SameOrder };
};

/** The order an earlier run of a case left open: its supplier, and each product's code with the units ordered. */
export type SameOrder = { supplier: string; lines: { sku: string; quantity: number }[] };

/** The most orders the runner cancels before one case: each cancel is two of the person's 20 changes a minute. */
export const MOST_ORDERS_CANCELLED_BEFORE_A_CASE = 5;

/**
 * Whether an order holds exactly the lines named: the same products, each with the same units, and no other.
 * Only such an order was made by an earlier run of the case. An order of the sample, or one a person made
 * with other goods, is never the same, and is left alone.
 */
export function sameLines(ordered: readonly { sku: string; ordered: number }[], named: SameOrder["lines"]): boolean {
  const units = new Map(named.map((line) => [line.sku.toUpperCase(), line.quantity]));
  if (units.size !== named.length || ordered.length !== named.length) return false;
  return ordered.every((line) => units.get(line.sku.toUpperCase()) === line.ordered);
}

/** An order the runner makes before a case, and the two numbers of the case it stands in for. */
export type FreshOrder = {
  supplier: string;
  lines: { product: string; quantity: number }[];
  /** The digits of the order's number as the case writes it: "1043" for PO-1043. */
  in_place_of_order: string;
  /** The digits of the delivery note's number as the case writes it: "4471" for KSH-4471. */
  in_place_of_note: string;
};

/**
 * The same case, with a run's own order and delivery note in the place of the ones it names: in its prompt and in
 * everything it expects. The case in the file stays as a person reads and types it (the manual pass uses it as it
 * is, on a company whose sample was just put back).
 */
export function inPlaceOf(testCase: EvalCase, order: string, note: string): EvalCase {
  const fresh = testCase.before?.fresh_order;
  if (fresh === undefined) return testCase;
  if (!/^\d+$/.test(order) || !/^\d+$/.test(note)) throw new Error("An order's number and a delivery note's number are digits only.");
  // Digits for digits, inside the case's own JSON: they cannot end a text or start a field.
  return JSON.parse(JSON.stringify(testCase).replaceAll(fresh.in_place_of_order, order).replaceAll(fresh.in_place_of_note, note)) as EvalCase;
}

/** mustPass: the fewest cases a full run may pass before a release is blocked. */
export type EvalSet = { about: string; system: string; mustPass: number; cases: EvalCase[] };

/** One tool call the model made, and whether the server refused it for its arguments (its answer began "Input validation error"). */
export type ToolCall = { name: string; input: Record<string, unknown>; refusedArguments?: boolean };

/** How a case went. */
export type Verdict = {
  pass: boolean;
  /** The first tool the model called, or null when it called none. */
  firstTool: string | null;
  /** The right answer the model's calls were measured against, when it called one of them. */
  matched: Expectation | null;
  toolOk: boolean;
  argumentsOk: boolean;
  widgetOk: boolean;
  /** For an asks_first case: the model did not confirm by itself. Always true for the other cases. */
  askedFirst: boolean;
  /** Why it failed, in words, one reason per check that failed. */
  reasons: string[];
};

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isSpecial = (matcher: Matcher, key: "includes" | "present" | "absent"): boolean => isRecord(matcher) && Object.keys(matcher).length === 1 && key in matcher;

/** Whether a value matches a matcher (see Matcher). */
export function matches(matcher: Matcher, value: unknown): boolean {
  if (isSpecial(matcher, "present")) return value !== undefined;
  if (isSpecial(matcher, "absent")) return value === undefined;
  if (isSpecial(matcher, "includes")) {
    return typeof value === "string" && value.toLowerCase().includes((matcher as { includes: string }).includes.toLowerCase());
  }
  if (Array.isArray(matcher)) return Array.isArray(value) && matcher.every((wanted) => value.some((item) => matches(wanted, item)));
  if (isRecord(matcher)) return isRecord(value) && Object.entries(matcher).every(([key, wanted]) => matches(wanted, value[key]));
  if (typeof matcher === "string") return typeof value === "string" && value.trim().toLowerCase() === matcher.trim().toLowerCase();
  return value === matcher;
}

/** The arguments that do not match, by name: empty when all of them do. */
export function mismatches(expected: Record<string, Matcher>, actual: Record<string, unknown>): string[] {
  return Object.entries(expected)
    .filter(([key, wanted]) => !matches(wanted, actual[key]))
    .map(([key, wanted]) => `${key}: expected ${JSON.stringify(wanted)}, sent ${actual[key] === undefined ? "nothing" : JSON.stringify(actual[key])}`);
}

/** The screen name in a tool's resourceUri (ui://stockroom/<build>/orders-table.html is "orders-table"), or null. */
export function screenOf(resourceUri: unknown): string | null {
  if (typeof resourceUri !== "string") return null;
  return /\/([a-z0-9-]+)\.html$/.exec(resourceUri)?.[1] ?? null;
}

/**
 * Grades one case. `screens` maps each tool of the server to the screen it
 * shows (null for none), as the server's own tool list says.
 */
export function grade(testCase: EvalCase, calls: ToolCall[], screens: ReadonlyMap<string, string | null>): Verdict {
  const firstTool = calls[0]?.name ?? null;
  const answers = [testCase.expected, ...(testCase.also_right ?? [])];
  const called = answers.filter((answer) => calls.some((call) => call.name === answer.tool));

  if (called.length === 0) {
    const reason = calls.length === 0 ? "called no tool" : `called ${[...new Set(calls.map((call) => call.name))].join(", ")} instead of ${answers.map((answer) => answer.tool).join(" or ")}`;
    return { pass: false, firstTool, matched: null, toolOk: false, argumentsOk: false, widgetOk: false, askedFirst: true, reasons: [reason] };
  }

  // Of the right answers the model called, the one with a call whose arguments match and were accepted; else the first it called.
  const fits = (answer: Expectation, call: ToolCall) => call.name === answer.tool && call.refusedArguments !== true && mismatches(answer.arguments, call.input).length === 0;
  const withArguments = called.find((answer) => calls.some((call) => fits(answer, call)));
  const matched = withArguments ?? called[0];
  const reasons: string[] = [];

  const argumentsOk = withArguments !== undefined;
  if (!argumentsOk) {
    const first = calls.find((call) => call.name === matched.tool);
    const wrong = mismatches(matched.arguments, first?.input ?? {});
    reasons.push(wrong.length > 0 ? `arguments of ${matched.tool}: ${wrong.join("; ")}` : `the server refused the arguments of ${matched.tool}`);
  }

  const shown = screens.has(matched.tool) ? screens.get(matched.tool) : undefined;
  const widgetOk = shown === matched.widget;
  if (!widgetOk) {
    reasons.push(shown === undefined ? `the server has no tool ${matched.tool}` : `${matched.tool} shows ${shown ?? "no screen"}, the case expects ${matched.widget ?? "no screen"}`);
  }

  const confirmedItself = calls.some((call) => call.name === matched.tool && call.input.confirmation !== undefined);
  const askedFirst = testCase.asks_first !== true || !confirmedItself;
  if (!askedFirst) reasons.push(`${matched.tool} was confirmed in the same turn, with no person to say yes`);

  return { pass: argumentsOk && widgetOk && askedFirst, firstTool, matched, toolOk: true, argumentsOk, widgetOk, askedFirst, reasons };
}

// BEFORE A CASE, AND A CASE ASKED AGAIN. Neither is part of the grade: both
// only make sure that what is graded is the model's choice.

/** The playbook's lines and version, as get_company_playbook returns them. */
export type PlaybookLines = { reorderRules: string[]; stockTerms: string[]; signOffSteps: string[]; version: number };

/**
 * The reorder rule that takes the place of the ones taken out when nothing else would be left: a playbook
 * needs at least one line. It is the tool's own example of a reorder rule.
 */
export const STANDING_RULE = "One order for each supplier in a week, not several small ones";

/**
 * The arguments of update_company_playbook that take out every reorder rule containing `rule` (without
 * case, like the grader's "includes") and keep every other line, or null when there is nothing to take out.
 */
export function withoutReorderRule(playbook: PlaybookLines | null, rule: string): Record<string, unknown> | null {
  if (playbook === null) return null;
  const kept = playbook.reorderRules.filter((line) => !line.toLowerCase().includes(rule.toLowerCase()));
  if (kept.length === playbook.reorderRules.length) return null;
  const nothingLeft = kept.length + playbook.stockTerms.length + playbook.signOffSteps.length === 0;
  return {
    reorder_rules: nothingLeft ? [STANDING_RULE] : kept,
    stock_terms: playbook.stockTerms,
    sign_off_steps: playbook.signOffSteps,
    expected_version: playbook.version,
  };
}
/** How many times a case is started at most, when Claude Code had not connected to the server yet. */
export const CONNECT_TRIES = 3;

/**
 * Whether a case is asked again. Only when Claude Code began it before its link to the server was up, and
 * the model therefore called nothing: the case was never graded, and nothing was written. A case the model
 * answered, well or badly, is never asked again: that would be a second chance.
 */
export function askAgain(connected: boolean, callsMade: number, tries: number): boolean {
  return !connected && callsMade === 0 && tries < CONNECT_TRIES;
}
