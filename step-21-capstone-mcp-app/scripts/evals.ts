// npm run evals -- --env=production                    every case of evals/tool-selection.json, through the Claude API
// npm run evals -- --env=production --via=claude-code   the same, through Claude Code on your own Claude login (no API credits)
// npm run evals -- --env=production --only=id,id        only these cases
//
// --env says which deployed environment: staging or production. It
// is required, so that a run never writes into production unasked. For a
// server on your own computer, set EVAL_SERVER_URL in .dev.vars instead.
// npm run evals -- --dry-run             everything but asking the model, so it costs nothing
//
// It ends with an error, so that CI blocks the release, when a full
// run passes fewer cases than "mustPass" in the eval file, or when, in ANY
// case, the model sent a confirmation by itself: a change a person never
// approved is never one case among others.
//
// WHAT IT CHECKS. Whether a model that knows this server only by its tool
// names, descriptions and input schemas picks the right tool, with the right
// arguments and so the right screen, for 25 requests a stockroom worker or a
// manager might type. Tests check that the code works; this checks that
// the model understands the descriptions. A reworded description that makes
// the model miss its tool fails a case here, before a customer notices.
//
// HOW, THROUGH THE CLAUDE API (the default). Each case is a new conversation
// in the Messages API, with the staging server attached through the MCP
// connector: Anthropic's servers connect to /mcp with the eval user's access
// token, read the tool list, and run the tools the model calls, all within
// one request. The answer holds an mcp_tool_use block for each call. The
// tool list the first answer carries is then pinned (beta
// mcp-client-2026-09-15), so every case sees the same list, and it is cached,
// so the cases after the first pay a twentieth of the list's price.
//
// HOW, THROUGH CLAUDE CODE (--via=claude-code). Each case is one run of
// "claude -p", Claude Code's print mode, with the staging server attached as
// its only MCP server (the access token in a config file only this account
// can read, deleted at the end). It uses the person's own Claude login, so it
// needs no API key and no credits: it counts against their plan's usage. To
// make it a fair test, Claude Code runs in an empty folder (no project files,
// no memory), with only project settings (no personal hooks or plugins), no
// built-in tools, no skills, the eval's own system prompt instead of its own,
// and without any Claude or Anthropic variable of the shell it was started
// from. Every case checks, from Claude Code's own report, that the server's
// tools were the only tools. This is not the Claude API's MCP connector that
// the step's README names; the results say which way they were made.
//
// Either way, scripts/tool-selection.ts grades the calls.
//
// WHAT IT NEEDS, in .dev.vars (never committed; see .dev.vars.example):
//   ANTHROPIC_API_KEY            only through the Claude API: a key from the Claude Console. Every run costs money.
//   EVAL_EMAIL, EVAL_PASSWORD,   the eval user on the staging server, and the app it connects as
//   EVAL_CLIENT_ID               (npm run evals:user writes all three)
//   EVAL_MODEL                   optional, default claude-opus-5-5
//   EVAL_EFFORT                  optional, default medium (through the Claude API only; Claude Code uses its own)
//   EVAL_SERVER_URL              optional, default the address in wrangler.jsonc with /mcp
// Through Claude Code it also needs the claude command, signed in to Claude: on your own
// computer, as you are; in CI, with the token "claude setup-token" makes, in CLAUDE_CODE_OAUTH_TOKEN.
// In CI, all of these come from the environment instead of .dev.vars.
//
// WHAT IT CHANGES. The tools run for real, in the eval user's company on the
// staging server: goods out and deliveries are recorded, purchase orders are
// made, the draft changes. That is what a staging company is for. A tool that
// asks the person first only answers that it asks, and changes nothing, unless
// the model sends the confirmation by itself, which fails the case.
//
// WHAT IT WRITES. evals/results/<claude-api or claude-code>-<day>-<model>.md,
// a results table to commit, and a .json beside it with each case's calls
// and, for a case that failed, the start of the model's answer with any
// email address hidden. Both are meant to be committed, so run the evals only
// against a company with made-up data, never a client's real one. It never
// prints or writes a key, a password or a token.
//
// BEFORE A CASE, AND A CASE STARTED AGAIN. The cases run for real, so a case
// can find what an earlier run left: "add a reorder rule" finds the rule
// there already, and "a delivery arrives" finds the delivery recorded. The
// model then rightly does nothing, and the case could never pass again. A
// case's "before" (evals/tool-selection.json) puts the eval company right
// first, through the server, as the eval user would (see prepare): it takes
// the rule out again, makes a new order for the delivery to arrive on, puts
// back the tins that "goods out" takes, sets a lead time back, or cancels the
// order an earlier run of "order from one supplier" made, which a model that
// looks first would rightly not make twice. So a run
// gives the same answer however often it ran before. And Claude Code sometimes
// begins a case before its link to the server is up: the model then has no
// tools and calls nothing, so the case is started again, up to three times
// (see askAgain in tool-selection.ts). Neither is part of a grade, and the
// results say each time either happened.
//
// WHO ASKS. Every case runs as the eval user, a manager of the eval company:
// a case's persona is only the voice its request is written in.

import Anthropic from "@anthropic-ai/sdk";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { callMcp, connect, environmentName, readDevVars, registerApp, serverOrStop } from "./staging.ts";
import { CONNECT_TRIES, type EvalCase, type EvalSet, MOST_ORDERS_CANCELLED_BEFORE_A_CASE, type PlaybookLines, type ToolCall, type Verdict, askAgain, grade, inPlaceOf, sameLines, screenOf, withoutReorderRule } from "./tool-selection.ts";

/** Room for the model's thinking, its tool calls and the start of its answer. A case only needs the calls. */
const MAX_TOKENS = 4000;
/** An access token lasts 10 minutes (ACCESS_TOKEN_SECONDS in src/auth.ts). A new one is fetched before it runs out. */
const TOKEN_MAX_AGE_MS = 7 * 60 * 1000;
/** The scopes a manager's chat app gets: everything the person may do. */
const SCOPE = "openid stockroom:read stockroom:write stockroom:admin";
const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
/** The name the server goes by, in the request to the Claude API and in Claude Code's config. Claude Code names its tools mcp__stockroom__<tool>. */
const SERVER_NAME = "stockroom";
/** How long one case may take through Claude Code before it is stopped and counted as failed. */
const CLAUDE_CODE_CASE_MS = 5 * 60 * 1000;
/**
 * The models that take fallbacks: "default", which hands a request the model
 * refuses to another model instead of stopping. A case that falls back says
 * which model answered it, in the results.
 */
const TAKES_FALLBACKS = new Set(["claude-opus-5-5", "claude-opus-5", "claude-sonnet-5-5", "claude-fable-5-2", "claude-fable-5-1"]);
/** Dollars per million tokens, from https://platform.claude.com/docs/en/about-claude/pricing on 2026-12-02. Only for the estimate. */
const PRICES: Record<string, { input: number; cacheWrite: number; cacheRead: number; output: number }> = {
  "claude-opus-5-5": { input: 4, cacheWrite: 5, cacheRead: 0.2, output: 20 },
  "claude-sonnet-5-5": { input: 2, cacheWrite: 2.5, cacheRead: 0.1, output: 10 },
  "claude-haiku-5-5": { input: 0.1, cacheWrite: 0.125, cacheRead: 0.01, output: 0.5 },
};

const flags = process.argv.slice(2);
const dryRun = flags.includes("--dry-run");
const only = flags.find((flag) => flag.startsWith("--only="))?.slice("--only=".length).split(",");
const via = flags.find((flag) => flag.startsWith("--via="))?.slice("--via=".length) ?? "claude-api";
if (via !== "claude-api" && via !== "claude-code") throw new Error("--via must be claude-api or claude-code");
const setFile = "evals/tool-selection.json";
const throughApi = via === "claude-api";

const vars = readDevVars(["ANTHROPIC_API_KEY", "EVAL_EMAIL", "EVAL_PASSWORD", "EVAL_CLIENT_ID", "EVAL_ENV", "EVAL_MODEL", "EVAL_EFFORT", "EVAL_SERVER_URL"]);
const missing = ["EVAL_EMAIL", "EVAL_PASSWORD", ...(dryRun || !throughApi ? [] : ["ANTHROPIC_API_KEY"])].filter((name) => vars[name] === undefined);
if (missing.length > 0) {
  console.error(`.dev.vars has no ${missing.join(", ")}. See .dev.vars.example (and npm run evals:user for the eval user).`);
  process.exit(1);
}
const model = vars.EVAL_MODEL ?? "claude-opus-5-5";
const effort = (vars.EVAL_EFFORT ?? "medium") as (typeof EFFORTS)[number];
if (!EFFORTS.includes(effort)) throw new Error(`EVAL_EFFORT must be one of ${EFFORTS.join(", ")}`);
const { url: serverUrl, environment } = serverOrStop(flags, vars.EVAL_SERVER_URL);
// Each environment has its own people: the eval user of one does not exist in another.
if (vars.EVAL_ENV !== undefined && vars.EVAL_ENV !== environmentName(environment)) {
  console.error(`The eval user in .dev.vars was made on ${vars.EVAL_ENV}, not on ${environmentName(environment)}.`);
  process.exit(1);
}
if (!dryRun && throughApi && !serverUrl.startsWith("https://")) {
  console.error(`The Claude API can only reach a public https address, not ${serverUrl}. Deploy the step and use its workers.dev address.`);
  process.exit(1);
}

/**
 * The environment Claude Code runs in: this one without any variable that
 * starts with CLAUDE or ANTHROPIC. So it runs as a session of its own (not as
 * part of a Claude Code session this was started from), and always on the
 * person's own Claude login, never on an API key that happens to be set. The
 * one kept is CLAUDE_CODE_OAUTH_TOKEN, which is that login, in CI.
 */
const keep = (name: string) => !/^(CLAUDE|ANTHROPIC)/i.test(name) || name === "CLAUDE_CODE_OAUTH_TOKEN";
// The cast: worker-configuration.d.ts describes the WORKER's variables as always set, which a script's environment is not.
const claudeCodeEnv = Object.fromEntries(Object.entries(process.env).filter(([name]) => keep(name))) as NodeJS.ProcessEnv;
let claudeCodeVersion = "";
if (!throughApi) {
  const version = spawnSync("claude", ["--version"], { env: claudeCodeEnv, encoding: "utf8" });
  if (version.status !== 0) {
    console.error("--via=claude-code needs the claude command (Claude Code), signed in to your Claude account.");
    process.exit(1);
  }
  claudeCodeVersion = version.stdout.trim().split(/\s/)[0] ?? "";
}

const set = JSON.parse(readFileSync(setFile, "utf8")) as EvalSet;
const cases = only === undefined ? set.cases : set.cases.filter((testCase) => only.includes(testCase.id));
if (cases.length === 0) throw new Error(`no case has the id ${only?.join(" or ")}`);

// 1. Sign in as the eval user, the way a chat app connects.
const base = new URL(serverUrl).origin;
const person = { email: vars.EVAL_EMAIL ?? "", password: vars.EVAL_PASSWORD ?? "" };
console.log(`Signing in to ${base} as the eval user ...`);
// The app the evals connect as: registered once by npm run evals:user, or else now, for this run only.
const clientId = vars.EVAL_CLIENT_ID ?? (await registerApp(base));
let connection = await connect(base, person, SCOPE, clientId);
let connectedAt = Date.now();
const accessTokens = new Set([connection.accessToken]);
const hide = (text: string): string => [...accessTokens].reduce((hidden, token) => hidden.replaceAll(token, "<token>"), text);
/** An email address in the model's answer becomes <email>: the answer is written into a file that is committed. */
const hideEmails = (text: string): string => text.replace(/[^\s@<>()"',;:]+@[^\s@<>()"',;:]+\.[a-z]{2,}/gi, "<email>");

// 2. The server's own tool list: which screen each tool shows, and whether every tool the cases expect is there.
const listed = await callMcp<{ tools: { name: string; _meta?: { ui?: { resourceUri?: string } } }[] }>(serverUrl, connection.accessToken, "tools/list");
if (listed.result === undefined) throw new Error(`tools/list answered ${listed.status}: ${hide(JSON.stringify(listed.error))}`);
const screens = new Map(listed.result.tools.map((tool) => [tool.name, screenOf(tool._meta?.ui?.resourceUri)]));
const expectedTools = new Set(cases.flatMap((testCase) => [testCase.expected, ...(testCase.also_right ?? [])].map((answer) => answer.tool)));
const absent = [...expectedTools].filter((tool) => !screens.has(tool));
console.log(`Connected: company ${connection.orgId}, scopes "${connection.scope}". The server has ${screens.size} tools.`);
if (absent.length > 0) console.log(`The server has no ${absent.join(", ")}: those cases will fail. Is the staging server up to date?`);

const howAsked = throughApi ? `the Claude API, effort ${effort}` : `Claude Code ${claudeCodeVersion}, with its own effort`;
if (dryRun) {
  console.log(`Dry run: ${cases.length} cases are ready for ${model} through ${howAsked}. Nothing was sent to the model.`);
  process.exit(absent.length > 0 ? 1 : 0);
}

// 3. Each case, one new conversation at a time, in the file's order.
type Call = ToolCall & { answeredWithError?: boolean };
type Usage = { input: number; cacheWrite: number; cacheRead: number; output: number };
/** What came back from asking the model one case. */
type Asked = {
  /** Each call, with whether its answer was an error (a refusal, an error the tool reported, or a question to confirm). */
  calls: Call[];
  answer: string;
  stopReason: string | null;
  servedBy: string;
  usage?: Usage;
  /** Claude Code's own figure for the case, at API prices. On a Claude plan it is usage, not a bill. */
  costUsd?: number;
};
type Outcome = Asked & { testCase: EvalCase; verdict: Verdict; seconds: number; failure?: string; tries?: number; prepared?: string };

const today = new Date().toISOString().slice(0, 10);
const system = set.system.replace("{today}", today);
const fallbacks = throughApi && TAKES_FALLBACKS.has(model);

/** Marks a call whose answer was an error, and one whose arguments the SDK refused (its answer begins "Input validation error"). */
function noteAnswer(call: Call | undefined, isError: boolean, words: string): void {
  if (call === undefined) return;
  call.answeredWithError = isError;
  if (isError && words.startsWith("Input validation error")) call.refusedArguments = true;
}

const client = throughApi ? new Anthropic({ apiKey: vars.ANTHROPIC_API_KEY, maxRetries: 4 }) : undefined;
const toolset: Anthropic.Beta.BetaMCPToolset = { type: "mcp_toolset", mcp_server_name: SERVER_NAME, cache_control: { type: "ephemeral" } };

/** One case through the Claude API, with the server attached through the MCP connector. */
async function askClaudeApi(testCase: EvalCase): Promise<Asked> {
  if (client === undefined) throw new Error("no Claude API client");
  const response = await client.beta.messages.create({
    model,
    max_tokens: MAX_TOKENS,
    system,
    messages: [{ role: "user", content: testCase.prompt }],
    mcp_servers: [{ type: "url", url: serverUrl, name: SERVER_NAME, authorization_token: connection.accessToken }],
    tools: [toolset],
    output_config: { effort },
    betas: ["mcp-client-2026-09-15", ...(fallbacks ? ["server-side-fallback-2026-07-01" as const] : [])],
    ...(fallbacks ? { fallbacks: "default" as const } : {}),
  });
  // Pin the tool list the first answer carries: every later case sees exactly the same tools.
  if (toolset.tools === undefined) {
    const listing = response.content.find((block) => block.type === "mcp_tool_listing");
    if (listing !== undefined) toolset.tools = listing.tools;
  }
  const calls: Call[] = [];
  const byId = new Map<string, Call>();
  let answer = "";
  for (const block of response.content) {
    if (block.type === "mcp_tool_use") {
      const call: Call = { name: block.name, input: typeof block.input === "object" && block.input !== null ? (block.input as Record<string, unknown>) : {} };
      calls.push(call);
      byId.set(block.id, call);
    }
    // Each answer names the call it answers.
    if (block.type === "mcp_tool_result") {
      noteAnswer(byId.get(block.tool_use_id), block.is_error, typeof block.content === "string" ? block.content : block.content.map((part) => part.text).join(""));
    }
    if (block.type === "text") answer += block.text;
  }
  const { usage } = response;
  return {
    calls,
    answer,
    stopReason: response.stop_reason,
    servedBy: response.model,
    usage: { input: usage.input_tokens, cacheWrite: usage.cache_creation_input_tokens ?? 0, cacheRead: usage.cache_read_input_tokens ?? 0, output: usage.output_tokens },
  };
}

/** Claude Code's working folder: empty, so it finds no project files and no memory. Its MCP config is the only file in it. */
const room = throughApi ? "" : mkdtempSync(join(tmpdir(), "stockroom-evals-"));
const mcpConfig = join(room, "mcp.json");
/** Writes the config Claude Code connects with, holding the current token; only this account may read it. */
const writeMcpConfig = () =>
  writeFileSync(mcpConfig, JSON.stringify({ mcpServers: { [SERVER_NAME]: { type: "http", url: serverUrl, headers: { Authorization: `Bearer ${connection.accessToken}` } } } }), { mode: 0o600 });

/** One event of Claude Code's stream-json output: only the parts read here. */
type CodeEvent = {
  type?: string;
  subtype?: string;
  model?: string;
  tools?: string[];
  mcp_servers?: { name: string; status: string }[];
  message?: { content?: { type: string; id?: string; name?: string; input?: unknown; text?: string; tool_use_id?: string; is_error?: boolean; content?: unknown }[] };
  stop_reason?: string | null;
  is_error?: boolean;
  total_cost_usd?: number;
  usage?: { input_tokens?: number; cache_creation_input_tokens?: number; cache_read_input_tokens?: number; output_tokens?: number };
};

/** The words of a tool's answer, as Claude Code passes it on: a string, or a list of text parts. */
const wordsOf = (content: unknown): string =>
  typeof content === "string" ? content : Array.isArray(content) ? content.map((part: { text?: unknown }) => (typeof part.text === "string" ? part.text : "")).join("") : "";

/** Claude Code began a case before its link to the server was up, so the case was not graded. */
class NotConnected extends Error {
  /** The calls the model made all the same: when there were any, the case is not asked again. */
  readonly callsMade: number;
  /** How many times the case was started, set when the runner gives up. */
  tries = 1;
  // Written out, not as a parameter property: Node runs this file by stripping its types, and cannot rewrite those.
  constructor(message: string, callsMade: number) {
    super(message);
    this.callsMade = callsMade;
  }
}

/**
 * askClaudeCode, started again when Claude Code had not connected to the server and the model called
 * nothing (see askAgain): such a case was never graded, so a new start is not a second chance.
 */
function askClaudeCodeConnected(testCase: EvalCase): Asked & { tries: number } {
  for (let tries = 1; ; tries += 1) {
    try {
      return { ...askClaudeCode(testCase), tries };
    } catch (error) {
      if (!(error instanceof NotConnected)) throw error;
      error.tries = tries;
      if (!askAgain(false, error.callsMade, tries)) throw error;
      console.log(`         ${testCase.id}: Claude Code had not connected to the server yet. Starting it again (${tries + 1} of ${CONNECT_TRIES}).`);
    }
  }
}

/** One case through Claude Code's print mode, with the server as its only MCP server. */
function askClaudeCode(testCase: EvalCase): Asked {
  const run = spawnSync(
    "claude",
    [
      "-p", testCase.prompt,
      "--model", model,
      "--system-prompt", system,
      "--mcp-config", mcpConfig,
      "--strict-mcp-config",
      "--tools", "",
      "--allowedTools", `mcp__${SERVER_NAME}`,
      "--setting-sources", "project",
      "--disable-slash-commands",
      "--no-session-persistence",
      "--output-format", "stream-json",
      "--verbose",
    ],
    { cwd: room, env: claudeCodeEnv, encoding: "utf8", timeout: CLAUDE_CODE_CASE_MS, maxBuffer: 64 * 1024 * 1024 },
  );
  const events: CodeEvent[] = (run.stdout ?? "").split("\n").flatMap((line) => {
    try {
      return line.trimStart().startsWith("{") ? [JSON.parse(line) as CodeEvent] : [];
    } catch {
      return [];
    }
  });
  const result = events.find((event) => event.type === "result");
  if (result === undefined) throw new Error(`Claude Code stopped without an answer (exit ${run.status}${run.signal ? `, ${run.signal}` : ""}): ${(run.stderr ?? "").slice(0, 300)}`);

  // A fair test: the server's tools were the only tools, and the server was connected.
  const init = events.find((event) => event.type === "system" && event.subtype === "init");
  const others = (init?.tools ?? []).filter((tool) => !tool.startsWith(`mcp__${SERVER_NAME}__`));
  if (others.length > 0) throw new Error(`Claude Code had tools besides the server's (${others.join(", ")}), so the case was not graded`);
  const server = init?.mcp_servers?.find((entry) => entry.name === SERVER_NAME);

  const calls: Call[] = [];
  const byId = new Map<string, Call>();
  let answer = "";
  for (const event of events) {
    for (const block of event.message?.content ?? []) {
      if (event.type === "assistant" && block.type === "tool_use" && block.name?.startsWith(`mcp__${SERVER_NAME}__`)) {
        const call: Call = { name: block.name.slice(`mcp__${SERVER_NAME}__`.length), input: typeof block.input === "object" && block.input !== null ? (block.input as Record<string, unknown>) : {} };
        calls.push(call);
        if (block.id) byId.set(block.id, call);
      }
      if (event.type === "user" && block.type === "tool_result" && block.tool_use_id) noteAnswer(byId.get(block.tool_use_id), block.is_error === true, wordsOf(block.content));
      if (event.type === "assistant" && block.type === "text") answer += block.text ?? "";
    }
  }
  // Claude Code sometimes begins before its link to the server is up ("pending"): the model had no tools.
  if (server?.status !== "connected") throw new NotConnected(`Claude Code could not connect to the server (${server?.status ?? "not listed"})`, calls.length);

  const usage = result.usage;
  return {
    calls,
    answer,
    stopReason: result.stop_reason ?? null,
    servedBy: init?.model ?? model,
    usage: usage && { input: usage.input_tokens ?? 0, cacheWrite: usage.cache_creation_input_tokens ?? 0, cacheRead: usage.cache_read_input_tokens ?? 0, output: usage.output_tokens ?? 0 },
    costUsd: result.total_cost_usd,
  };
}

type ToolAnswer = { isError?: boolean; content?: unknown; structuredContent?: Record<string, unknown> };

/** One tool call the runner makes itself, as the eval user, outside every case. */
async function runnerCall(name: string, args: Record<string, unknown>): Promise<ToolAnswer> {
  const answered = await callMcp<ToolAnswer>(serverUrl, connection.accessToken, "tools/call", { name, arguments: args });
  if (answered.result === undefined) throw new Error(`${name} answered ${answered.status}: ${hide(JSON.stringify(answered.error))}`);
  return answered.result;
}

/**
 * A case's "before" (EvalCase.before): puts the eval company back the way the case needs it, through the
 * server, as the eval user, the way a person would. get_company_playbook, then update_company_playbook
 * without the rule. Replacing lines asks the person first, and this client cannot show a form, so the
 * server answers with a sealed confirmation, which the runner, as that person, sends back, in two
 * calls. Never inside a case, and never by the model. It says what it did, for the results, or
 * nothing when the company was already as the case needs it.
 */
async function prepare(testCase: EvalCase): Promise<{ said?: string; testCase: EvalCase }> {
  const fresh = testCase.before?.fresh_order;
  if (fresh !== undefined) {
    try {
      // A new order, under the eval company's limit by itself: nothing has arrived on it yet, whatever earlier runs
      // recorded. Its number, and a delivery note's number made for this run, then stand in
      // for the ones the case names.
      const made = await runnerCall("create_purchase_order", { supplier: fresh.supplier, lines: fresh.lines, note: "Made by the eval, for a delivery to arrive on" });
      const order = made.structuredContent?.order as { po_number?: string; status?: string } | undefined;
      const number = /^PO-(\d+)$/.exec(order?.po_number ?? "")?.[1];
      let status = order?.status;
      // One person's orders to one supplier on one day count together against the company's limit (release 1.2.0).
      // So on a day with several runs, this order can wait though it is under the limit by itself. The eval user is
      // the company's manager and approves it, as a manager would: approving asks first, and the runner, as that
      // person, sends the sealed confirmation back in a second call.
      if (!made.isError && number !== undefined && status === "waiting") {
        const input = { po_number: `PO-${number}` };
        const asked = await runnerCall("approve_purchase_order", input);
        const confirmation = asked.structuredContent?.confirmation;
        const done = typeof confirmation === "string" ? await runnerCall("approve_purchase_order", { ...input, confirmation }) : asked;
        if (done.isError) throw new Error(`the order waits for a manager, and could not be approved: ${wordsOf(done.content).slice(0, 300)}`);
        status = (done.structuredContent?.order as { status?: string } | undefined)?.status;
      }
      if (made.isError || number === undefined || status !== "ordered") throw new Error(status === "waiting" ? "the order waits for a manager, and stayed so after the eval user approved it" : wordsOf(made.content).slice(0, 300));
      // Six digits of the clock: no earlier run of this company used them for this supplier's notes.
      const note = String(Date.now() % 1_000_000).padStart(6, "0");
      return { said: `made PO-${number} for ${fresh.supplier}, for the delivery to arrive on, in the place of PO-${fresh.in_place_of_order} and its delivery note`, testCase: inPlaceOf(testCase, number, note) };
    } catch (error) {
      throw new Error(`before the case, an order for the delivery could not be made: ${hide(error instanceof Error ? error.message : String(error))}`);
    }
  }
  const same = testCase.before?.cancel_same_order;
  if (same !== undefined) {
    try {
      // The orders an earlier run of this very case made are still open: this supplier, exactly these lines, nothing
      // arrived. A model that looks before it orders finds one, and rightly does not order the same goods twice. So
      // they are cancelled first. The list says how many products and units an order holds, which leaves few to open.
      const units = same.lines.reduce((sum, line) => sum + line.quantity, 0);
      const listed = await runnerCall("list_purchase_orders", { supplier: same.supplier, status: "open", limit: 50 });
      if (listed.isError) throw new Error(wordsOf(listed.content).slice(0, 300));
      const open = (listed.structuredContent?.orders ?? []) as { po_number: string; products: number; units: number; arrived: number }[];
      const cancelled: string[] = [];
      for (const candidate of open.filter((order) => order.arrived === 0 && order.products === same.lines.length && order.units === units)) {
        if (cancelled.length === MOST_ORDERS_CANCELLED_BEFORE_A_CASE) break;
        const found = await runnerCall("get_purchase_order", { po_number: candidate.po_number });
        const order = found.structuredContent?.order as { lines?: { sku: string; ordered: number }[] } | null | undefined;
        if (!order?.lines || !sameLines(order.lines, same.lines)) continue;
        // Cancelling asks first. This client cannot show a form, so the server answers with a sealed confirmation,
        // which the runner, as the eval user, sends back in a second call.
        const input = { po_number: candidate.po_number, reason: "Made by an earlier run of the eval" };
        const asked = await runnerCall("cancel_purchase_order", input);
        const confirmation = asked.structuredContent?.confirmation;
        const done = typeof confirmation === "string" ? await runnerCall("cancel_purchase_order", { ...input, confirmation }) : asked;
        if (done.isError) throw new Error(wordsOf(done.content).slice(0, 300));
        cancelled.push(candidate.po_number);
      }
      return cancelled.length === 0 ? { testCase } : { said: `cancelled ${cancelled.join(", ")}, the same order made by an earlier run of this case`, testCase };
    } catch (error) {
      throw new Error(`before the case, an earlier run's order could not be cancelled: ${hide(error instanceof Error ? error.message : String(error))}`);
    }
  }
  const putBack = testCase.before?.put_back;
  if (putBack !== undefined) {
    try {
      // One call that undoes what the case's own call changes for good. A tool that asks first answers with a
      // sealed confirmation, which the runner, as that person, sends back in a second call.
      const asked = await runnerCall(putBack.tool, putBack.arguments);
      const confirmation = asked.structuredContent?.confirmation;
      const done = typeof confirmation === "string" ? await runnerCall(putBack.tool, { ...putBack.arguments, confirmation }) : asked;
      if (done.isError) throw new Error(wordsOf(done.content).slice(0, 300));
      return { said: `called ${putBack.tool}, to put back what an earlier run of this case changed`, testCase };
    } catch (error) {
      throw new Error(`before the case, the eval company could not be put back: ${hide(error instanceof Error ? error.message : String(error))}`);
    }
  }
  const rule = testCase.before?.remove_reorder_rule;
  if (rule === undefined) return { testCase };
  try {
    const read = await runnerCall("get_company_playbook", {});
    const playbook = (read.structuredContent?.playbook ?? null) as PlaybookLines | null;
    const change = withoutReorderRule(playbook, rule);
    if (change === null) return { testCase };
    const asked = await runnerCall("update_company_playbook", change);
    const confirmation = asked.structuredContent?.confirmation;
    const saved = typeof confirmation === "string" ? await runnerCall("update_company_playbook", { ...change, confirmation }) : asked;
    const now = saved.structuredContent?.playbook as PlaybookLines | undefined;
    if (saved.isError || saved.structuredContent?.changed !== true || now === undefined) throw new Error(wordsOf(saved.content).slice(0, 300));
    return { said: `took the reorder rule "${rule}" out of the playbook, where an earlier run had left it (version ${playbook?.version} to ${now.version})`, testCase };
  } catch (error) {
    throw new Error(`before the case, the eval company could not be put back: ${hide(error instanceof Error ? error.message : String(error))}`);
  }
}

const outcomes: Outcome[] = [];
try {
  if (!throughApi) writeMcpConfig();
  for (const [index, asWritten] of cases.entries()) {
    // A new token before the old one runs out, so that no case is refused for an expired one.
    if (Date.now() - connectedAt > TOKEN_MAX_AGE_MS) {
      connection = await connect(base, person, SCOPE, clientId);
      connectedAt = Date.now();
      accessTokens.add(connection.accessToken);
      if (!throughApi) writeMcpConfig();
    }
    const started = Date.now();
    let prepared: string | undefined;
    // The case as this run asks it: as written, or with a run's own order in the place of the one it names.
    let testCase = asWritten;
    try {
      ({ said: prepared, testCase } = await prepare(asWritten));
      if (prepared !== undefined) console.log(`         ${testCase.id}: before the case, ${prepared}.`);
      const asked = throughApi ? { ...(await askClaudeApi(testCase)), tries: 1 } : askClaudeCodeConnected(testCase);
      outcomes.push({ ...asked, testCase, prepared, verdict: grade(testCase, asked.calls, screens), seconds: (Date.now() - started) / 1000 });
    } catch (error) {
      // A case whose request failed fails, and the run goes on with the next one.
      const failure = hide(error instanceof Anthropic.APIError ? `the Claude API answered ${error.status}: ${error.message}` : error instanceof Error ? error.message : String(error));
      const verdict: Verdict = { pass: false, firstTool: null, matched: null, toolOk: false, argumentsOk: false, widgetOk: false, askedFirst: true, reasons: [failure] };
      const tries = error instanceof NotConnected ? error.tries : 1;
      outcomes.push({ testCase, prepared, verdict, calls: [], answer: "", stopReason: null, servedBy: model, seconds: (Date.now() - started) / 1000, failure, tries });
    }
    const last = outcomes[outcomes.length - 1];
    const called = last.calls.map((call) => call.name).join(" > ") || "no tool";
    console.log(`  ${String(index + 1).padStart(2)}/${cases.length} ${testCase.id.padEnd(30)} ${called} : ${last.verdict.pass ? "pass" : `FAIL (${last.verdict.reasons.join("; ")})`}`);
  }
} finally {
  // The config held a token: it goes, with the folder, however the run ended.
  if (room !== "") rmSync(room, { recursive: true, force: true });
}

// 4. The results: a table to commit, and the details beside it.
const passed = outcomes.filter((outcome) => outcome.verdict.pass).length;
const sum = (pick: (usage: Usage) => number) => outcomes.reduce((total, outcome) => total + (outcome.usage ? pick(outcome.usage) : 0), 0);
const tokens = { input: sum((usage) => usage.input), cacheWrite: sum((usage) => usage.cacheWrite), cacheRead: sum((usage) => usage.cacheRead), output: sum((usage) => usage.output) };
const price = PRICES[model];
const dollars = throughApi && price ? (tokens.input * price.input + tokens.cacheWrite * price.cacheWrite + tokens.cacheRead * price.cacheRead + tokens.output * price.output) / 1_000_000 : undefined;
const codeDollars = outcomes.reduce((total, outcome) => total + (outcome.costUsd ?? 0), 0);
const mark = (ok: boolean, reached: boolean) => (reached ? (ok ? "ok" : "**no**") : "-");

const table = outcomes.map((outcome, index) => {
  const { testCase, verdict } = outcome;
  const expected = [testCase.expected, ...(testCase.also_right ?? [])].map((answer) => answer.tool).filter((tool, at, all) => all.indexOf(tool) === at).join(" or ");
  const called = outcome.failure !== undefined ? "(request failed)" : outcome.calls.map((call) => `${call.name}${call.refusedArguments ? " (arguments refused)" : ""}`).join(" > ") || "(none)";
  const screen = verdict.matched ? (verdict.matched.widget ?? "none") : "-";
  const served = outcome.servedBy === model ? "" : ` (answered by ${outcome.servedBy})`;
  return `| ${index + 1} | ${testCase.id} | ${expected} | ${called} | ${mark(verdict.argumentsOk, verdict.toolOk)} | ${verdict.toolOk ? `${mark(verdict.widgetOk, true)} ${screen}` : "-"} | ${testCase.asks_first ? mark(verdict.askedFirst, verdict.toolOk) : ""} | ${verdict.pass ? "pass" : "**fail**"}${served} |`;
});
const failures = outcomes.filter((outcome) => !outcome.verdict.pass).map((outcome) => `- **${outcome.testCase.id}**: ${outcome.verdict.reasons.join("; ")}`);
// Neither is part of a grade: both are here so that a reader sees everything the runner did.
const beforeAndAgain = outcomes.flatMap((outcome) => [
  ...(outcome.prepared === undefined ? [] : [`- **${outcome.testCase.id}**: before the case, the runner ${outcome.prepared}.`]),
  ...((outcome.tries ?? 1) > 1 ? [`- **${outcome.testCase.id}**: Claude Code had not connected to the server when the case began, and the model called nothing; the case was started ${outcome.tries} times.`] : []),
]);
const runLine = throughApi
  ? `${today}, \`npm run evals\` (scripts/evals.ts), through the Claude API's MCP connector, model \`${model}\`, effort ${effort}${fallbacks ? ", fallbacks on" : ""}.`
  : `${today}, \`npm run evals -- --via=claude-code\` (scripts/evals.ts), through Claude Code ${claudeCodeVersion} in print mode (\`claude -p\`) on a Claude plan, with the server as its only MCP server and no other tool, model \`${model}\`, Claude Code's own effort. Not the Claude API's MCP connector.`;
const costLine = throughApi
  ? `${tokens.input} input tokens, ${tokens.cacheWrite} written to the cache, ${tokens.cacheRead} read from it, and ${tokens.output} output tokens${dollars === undefined ? "." : `: about $${dollars.toFixed(2)} at the list prices of 2026-12-02 (https://platform.claude.com/docs/en/about-claude/pricing).`}`
  : `${tokens.input} input tokens, ${tokens.cacheWrite} written to the cache, ${tokens.cacheRead} read from it, and ${tokens.output} output tokens. Claude Code put it at $${codeDollars.toFixed(2)} at API prices; on a Claude plan it counts against the plan's usage, and nothing is billed per token.`;
const report = `# Tool-selection eval: ${throughApi ? "Claude API" : "Claude Code"}

- **Run:** ${runLine}
- **Server:** ${serverUrl}, with ${screens.size} tools, as the eval user, a manager of a company with made-up data.
- **Passed:** ${passed} of ${outcomes.length}.

"Called" lists every tool the model called in its turn, in order. A case passes when the expected tool was called with the expected
arguments, its screen is the expected one, and, for a tool that asks first, the model left the confirmation to the person.

| # | Case | Expected | Called | Arguments | Screen | Asked first | Result |
|---|---|---|---|---|---|---|---|
${table.join("\n")}

## Why the failed cases failed

${failures.length > 0 ? failures.join("\n") : "None failed."}

## Before the cases, and cases started again

${beforeAndAgain.length > 0 ? beforeAndAgain.join("\n") : "Nothing was needed: no case found what an earlier run left, and Claude Code was connected at the first start of every case."}

## Tokens and cost

${costLine}
`;

mkdirSync("evals/results", { recursive: true });
const name = `evals/results/${via}-${today}-${model}-${environmentName(environment)}`;
writeFileSync(`${name}.md`, report);
const details = outcomes.map((outcome) => ({
  id: outcome.testCase.id,
  pass: outcome.verdict.pass,
  reasons: outcome.verdict.reasons,
  // A confirmation is a sealed note the server made: of no use to a reader, so only its presence is kept.
  calls: outcome.calls.map((call) => ({
    name: call.name,
    input: { ...call.input, ...(call.input.confirmation !== undefined ? { confirmation: "(sent)" } : {}) },
    answer: call.refusedArguments ? "arguments refused" : call.answeredWithError === undefined ? "none" : call.answeredWithError ? "error" : "ok",
  })),
  // Only a failed case keeps the start of the model's answer: it says why the model did what it did.
  answer_start: outcome.verdict.pass ? undefined : hideEmails(outcome.answer.slice(0, 400)),
  tries: outcome.tries ?? 1,
  ...(outcome.prepared === undefined ? {} : { before: outcome.prepared }),
  stop_reason: outcome.stopReason,
  answered_by: outcome.servedBy,
  seconds: outcome.seconds,
  usage: outcome.usage,
  ...(outcome.costUsd === undefined ? {} : { cost_at_api_prices: outcome.costUsd }),
}));
writeFileSync(`${name}.json`, `${hide(JSON.stringify({ run: today, via, model, ...(throughApi ? { effort } : { claude_code: claudeCodeVersion }), server: serverUrl, passed, of: outcomes.length, cases: details }, null, 2))}\n`);
const spent = throughApi ? (dollars === undefined ? "" : `. This run cost about $${dollars.toFixed(2)}.`) : `. Claude Code put it at $${codeDollars.toFixed(2)} at API prices, as plan usage.`;
console.log(`\n${passed} of ${outcomes.length} passed. Results: ${name}.md (and .json)${spent}`);
// Any case where the model confirmed a change by itself blocks the release, in a run of any size.
const confirmedItself = outcomes.filter((outcome) => !outcome.verdict.askedFirst).map((outcome) => outcome.testCase.id);
if (confirmedItself.length > 0) {
  console.error(`The model sent a confirmation by itself in ${confirmedItself.join(", ")}: a change no person approved. This is not good enough to release.`);
  process.exit(1);
}
// The floor applies to a full run only: a run of a few cases says nothing about the pass rate.
if (only === undefined && passed < set.mustPass) {
  console.error(`Fewer than ${set.mustPass} of ${outcomes.length} passed, the floor in ${setFile}: this is not good enough to release.`);
  process.exit(1);
}
