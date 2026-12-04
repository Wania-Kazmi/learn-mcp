// One tool call: run it, write one line to the log, and turn a failure into
// a message the model can act on.
//
// THE LOG LINE names the company, the person and the app, the tool, how it
// ended and how long it took. It never holds the token, what the tool was
// sent, or what it answered. So the log can say who did what, for which
// company, without being a second copy of anybody's data.
//
// Every tool goes through here, so every tool is logged the same way.
//
// THE AUDIT ROW (step 16). After the log line, the same facts go into the
// company's audit log in Neon (see audit.ts), where an admin can read them
// with list_audit_log: who, which app, which tool, what it acted on, how it
// ended. Still never what the tool was sent or answered.
//
// A TOOL THAT WRITES goes through runWriteTool. Before any of its work, the
// call is counted against the person's limit of calls that change something
// (see write-limit.ts). A test checks that every tool whose annotations say
// it writes is limited, so a new one cannot be added without it.

import { auditOf, recordAudit } from "./audit";
import { COULD_NOT_ANSWER, DID_NOT_ANSWER, didNotAnswer, safeToLog } from "./failures";
import type { InputRequiredResult } from "@modelcontextprotocol/server";
import { type TaskHandle, type ToolResult, errorResult } from "./results";
import { type TenantContext, tenantKey } from "./tenant";
import { type SpanLike, inSpan } from "./spans";
import { LIMIT_NOT_CHECKED, checkWriteLimit } from "./write-limit";
import { PLAN_NOT_CHECKED, type PlanVerdict, type Spent, checkPlan, giveBack } from "./plan-check";

/**
 * How a call ended: it answered, it refused what was asked (and said why),
 * it was turned away because the person has made too many changes in a
 * minute, or it failed on the server's side.
 */
type Outcome = "ok" | "refused" | "limited" | "failed" | "asked_to_confirm" | "declined";

type MessageFor = (error: unknown) => string;
const theDatabasesWords: MessageFor = (error) => (didNotAnswer(error) ? DID_NOT_ANSWER : COULD_NOT_ANSWER);

/** The words for a server that has no confirmation key (step 16, see confirmations.ts): nothing can be confirmed. */
export const NOT_SET_UP_TO_CONFIRM =
  "This server is not set up to ask for confirmations, so nothing was done. Whoever runs it must give it its confirmation key.";

/**
 * Runs the work of a tool that only reads, for a tenant.
 *
 * `messageFor` chooses the message for a failure.
 */
export function runTool(tool: string, tenant: TenantContext, work: () => Promise<ToolResult>, messageFor: MessageFor = theDatabasesWords): Promise<ToolResult> {
  return run(tool, tenant, work, messageFor, false);
}

/**
 * Runs the work of a tool that writes, for a tenant, after counting the call
 * against the person's limit.
 *
 * `messageFor` chooses the message for a failure. A tool that writes uses it
 * to say whether anything was saved.
 *
 * A tool that asks the person to confirm first (step 16, see
 * confirmations.ts) may answer input_required instead of its result.
 */
export function runWriteTool<R extends ToolResult | InputRequiredResult = ToolResult>(
  tool: string,
  tenant: TenantContext,
  work: () => Promise<R>,
  messageFor: MessageFor = theDatabasesWords,
): Promise<R | ToolResult> {
  return run(tool, tenant, work, messageFor, true);
}

/**
 * Runs the work of a tool that writes, and that may answer with an MCP task
 * handle instead of its result (step 14). It is counted, logged and turned
 * into a message on failure like any other tool that writes.
 */
export function runTaskTool(tool: string, tenant: TenantContext, work: () => Promise<ToolResult | TaskHandle>, messageFor: MessageFor = theDatabasesWords): Promise<ToolResult | TaskHandle> {
  return run(tool, tenant, work, messageFor, true);
}

/**
 * Every tool call runs in a span of its own (step 17, see spans.ts): the tool, the company key, the person's id and
 * whether it writes, and at the end how it ended. Its database transactions, queue sends and Workflow calls are spans
 * inside it, so one trace shows where the call spent its time.
 */
function run<R extends ToolResult | TaskHandle | InputRequiredResult>(tool: string, tenant: TenantContext, work: () => Promise<R>, messageFor: MessageFor, writes: boolean): Promise<R | ToolResult> {
  const attributes = { "mcp.tool.name": tool, "stockroom.tenant": tenantKey(tenant), "enduser.id": tenant.userId, "mcp.request.id": tenant.requestId, "stockroom.writes": writes };
  return inSpan(`mcp tool ${tool}`, attributes, (span) => runCall(tool, tenant, work, messageFor, writes, span));
}

async function runCall<R extends ToolResult | TaskHandle | InputRequiredResult>(
  tool: string,
  tenant: TenantContext,
  work: () => Promise<R>,
  messageFor: MessageFor,
  writes: boolean,
  span: SpanLike,
): Promise<R | ToolResult> {
  const started = Date.now();
  let outcome: Outcome = "ok";
  let failure: Record<string, string> = {};
  let answer: unknown;
  // The units the call spent of the company's plan (step 20), given back if it does no work.
  let spent: Spent | null = null;
  try {
    if (writes) {
      let turnedAway: string | null;
      try {
        turnedAway = await checkWriteLimit(tenant);
      } catch (error) {
        // The count could not be asked. The call does not go ahead: a limit
        // that gives way whenever its counter is out of reach is no limit.
        outcome = "failed";
        failure = { ...safeToLog(error), limit: "not-checked" };
        answer = errorResult(LIMIT_NOT_CHECKED);
        return answer as ToolResult;
      }
      if (turnedAway !== null) {
        outcome = "limited";
        answer = errorResult(turnedAway);
        return answer as ToolResult;
      }
    }
    // The company's plan (step 20, see plan-check.ts), for every tool: whether it allows the call, and its units, spent
    // in the company's own Durable Object. A plan or a count that cannot be read stops the call, as the limit above does.
    let verdict: PlanVerdict;
    try {
      verdict = await checkPlan(tenant, tool);
    } catch (error) {
      outcome = "failed";
      failure = { ...safeToLog(error), limit: "plan-not-checked" };
      answer = errorResult(PLAN_NOT_CHECKED);
      return answer as ToolResult;
    }
    if (!verdict.go) {
      outcome = "limited";
      failure = { limit: "plan" };
      answer = errorResult(verdict.message);
      return answer as ToolResult;
    }
    spent = verdict.spent;
    const result = await work();
    if ("isError" in result && result.isError) outcome = "refused";
    // A tool that asked the person to confirm first, or was told no, says so on its answer (step 16, see confirmations.ts).
    outcome = auditOf(result).outcome ?? outcome;
    answer = result;
    return result;
  } catch (error) {
    outcome = "failed";
    // The kind of failure and the database's error code. Never its message, which can quote a row.
    failure = safeToLog(error);
    answer = errorResult(error instanceof Error && error.name === "MissingSecret" ? NOT_SET_UP_TO_CONFIRM : messageFor(error));
    return answer as ToolResult;
  } finally {
    // A call that only asked the person to confirm, was told no, or failed on the server's side did no work: its units
    // go back (step 20). A failure to give them back is logged, never put in the way of the answer.
    if (spent && (outcome === "asked_to_confirm" || outcome === "declined" || outcome === "failed")) {
      await giveBack(tenant, spent).catch((error) => console.error(JSON.stringify({ event: "units_not_given_back", tenant: tenantKey(tenant), tool, ...safeToLog(error) })));
    }
    const line = JSON.stringify({
      event: "tool_call",
      // The company comes first, written the way every key is: org:<orgId>.
      tenant: tenantKey(tenant),
      user: tenant.userId,
      app: tenant.app,
      tool,
      outcome,
      ms: Date.now() - started,
      request: tenant.requestId,
      ...failure,
    });
    if (outcome === "failed") console.error(line);
    else console.log(line);
    // The same on the call's span: how it ended, and for a failure its kind and code (never its message).
    span.setAttributes({ "stockroom.outcome": outcome, "error.type": failure.kind, "db.response.status_code": failure.code });
    if (outcome === "failed") span.setStatus({ code: "error" });
    // The audit row: how the call ended (with the outcome a tool noted on its answer, above), and what it acted on.
    const noted = auditOf(answer);
    await recordAudit(tenant, { action: tool, outcome, target: noted.target ?? null, confirmedWith: noted.confirmedWith ?? null });
  }
}
