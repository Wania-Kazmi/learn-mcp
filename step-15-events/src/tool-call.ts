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
// A TOOL THAT WRITES goes through runWriteTool. Before any of its work, the
// call is counted against the person's limit of calls that change something
// (see write-limit.ts). A test checks that every tool whose annotations say
// it writes is limited, so a new one cannot be added without it.

import { COULD_NOT_ANSWER, DID_NOT_ANSWER, didNotAnswer, safeToLog } from "./failures";
import { type TaskHandle, type ToolResult, errorResult } from "./results";
import { type TenantContext, tenantKey } from "./tenant";
import { LIMIT_NOT_CHECKED, checkWriteLimit } from "./write-limit";

/**
 * How a call ended: it answered, it refused what was asked (and said why),
 * it was turned away because the person has made too many changes in a
 * minute, or it failed on the server's side.
 */
type Outcome = "ok" | "refused" | "limited" | "failed";

type MessageFor = (error: unknown) => string;
const theDatabasesWords: MessageFor = (error) => (didNotAnswer(error) ? DID_NOT_ANSWER : COULD_NOT_ANSWER);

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
 */
export function runWriteTool(tool: string, tenant: TenantContext, work: () => Promise<ToolResult>, messageFor: MessageFor = theDatabasesWords): Promise<ToolResult> {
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

async function run<R extends ToolResult | TaskHandle>(tool: string, tenant: TenantContext, work: () => Promise<R>, messageFor: MessageFor, writes: boolean): Promise<R | ToolResult> {
  const started = Date.now();
  let outcome: Outcome = "ok";
  let failure: Record<string, string> = {};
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
        return errorResult(LIMIT_NOT_CHECKED);
      }
      if (turnedAway !== null) {
        outcome = "limited";
        return errorResult(turnedAway);
      }
    }
    const result = await work();
    if ("isError" in result && result.isError) outcome = "refused";
    return result;
  } catch (error) {
    outcome = "failed";
    // The kind of failure and the database's error code. Never its message, which can quote a row.
    failure = safeToLog(error);
    return errorResult(messageFor(error));
  } finally {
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
  }
}
