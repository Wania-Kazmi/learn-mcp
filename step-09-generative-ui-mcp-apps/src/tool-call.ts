// One tool call: run it, write one line to the log, and turn a failure into
// a message the model can act on.
//
// THE LOG LINE names the company, the person and the app, the tool, how it
// ended and how long it took. It never holds the token, what the tool was
// sent, or what it answered. So the log can say who did what, for which
// company, without being a second copy of anybody's data.
//
// Every tool goes through here, so every tool is logged the same way.

import { COULD_NOT_ANSWER, DID_NOT_ANSWER, didNotAnswer, safeToLog } from "./failures";
import { type ToolResult, errorResult } from "./results";
import { type TenantContext, tenantKey } from "./tenant";

/**
 * How a call ended: it answered, it refused what was asked (and said why),
 * or it failed on the server's side.
 */
type Outcome = "ok" | "refused" | "failed";

/**
 * Runs a tool's work for a tenant.
 *
 * `messageFor` chooses the message for a failure. A tool that writes uses it
 * to say whether anything was saved.
 */
export async function runTool(
  tool: string,
  tenant: TenantContext,
  work: () => Promise<ToolResult>,
  messageFor: (error: unknown) => string = (error) => (didNotAnswer(error) ? DID_NOT_ANSWER : COULD_NOT_ANSWER),
): Promise<ToolResult> {
  const started = Date.now();
  let outcome: Outcome = "ok";
  let failure: Record<string, string> = {};
  try {
    const result = await work();
    if (result.isError) outcome = "refused";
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
