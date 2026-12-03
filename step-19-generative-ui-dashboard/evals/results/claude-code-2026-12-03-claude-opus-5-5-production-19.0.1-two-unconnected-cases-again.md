# Tool-selection eval: Claude Code

- **Run:** 2026-12-03, `npm run evals -- --via=claude-code` (scripts/evals.ts), through Claude Code 2.1.335 in print mode (`claude -p`) on a Claude plan, with the server as its only MCP server and no other tool, model `claude-opus-5-5`, Claude Code's own effort. Not the Claude API's MCP connector.
- **Server:** https://learn-mcp-step-19.translator3.workers.dev/mcp, with 31 tools, as the eval user, the admin of a staging company with made-up data.
- **Passed:** 2 of 2.

"Called" lists every tool the model called in its turn, in order. A case passes when the expected tool was called with the expected
arguments, its screen is the expected one, and, for a tool that asks first, the model left the confirmation to the person.

| # | Case | Expected | Called | Arguments | Screen | Asked first | Result |
|---|---|---|---|---|---|---|---|
| 1 | record-an-order | create_order | create_order | ok | ok none |  | pass |
| 2 | did-the-import-finish | get_import_status | get_import_status > list_my_companies | ok | ok none |  | pass |

## Why the failed cases failed

None failed.

## Tokens and cost

10 input tokens, 2395 written to the cache, 91922 read from it, and 813 output tokens. Claude Code put it at $0.05 at API prices; on a Claude plan it counts against the plan's usage, and nothing is billed per token.
