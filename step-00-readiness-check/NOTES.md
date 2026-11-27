# Step 00: Readiness Check, my notes

Checked on 27 November 2026, on macOS.

## Tool versions

| Tool | Version |
| --- | --- |
| Node.js | v24.18.0 |
| npm | 11.16.0 |
| Git | 2.54.0 |
| Wrangler | 4.168.0 |

## How I work

I use Claude Code in the terminal at the repo root instead of a Claude project, and the git command line with the GitHub CLI instead of GitHub Desktop. Claude commits or pushes only when I ask it to.

## The seven checks

| Check | Passed? | What I read |
| --- | --- | --- |
| 1. Git and GitHub | Not yet by myself. Claude forked and cloned the repo with the GitHub CLI, and I asked Claude to commit this file, tag it `step-00-done` and push it for me. Still to do: commit, tag and push a step myself. | Nothing yet |
| 2. The terminal | Yes. All four version commands worked. A variable set with `export` was gone in a new terminal window, because it only lives in the shell that set it. | Nothing needed |
| 3. Reading TypeScript | Yes, on the second try. I got the `await` and 404 questions right. I missed the first question until I went through how a Zod rule (`.int()`) makes `safeParse` fail. | Went through schemas and `safeParse` with Claude. The book covers them in [14.4](https://agentfactory.panaversity.org/building-ai-workers/structuring-programs/data-models-and-schemas/#what-is-a-schema) and [14.5](https://agentfactory.panaversity.org/building-ai-workers/structuring-programs/schema-rules/#what-rules-can-a-schema-hold). |
| 4. HTTP, JSON and APIs | Yes. I found the status code (200), the `content-type` header and `"default_branch": "main"`, and I knew a missing repo gives 404. | Nothing needed |
| 5. SQL basics | Yes, with a walkthrough. The whole query was too much at first, so I went through `JOIN`, `WHERE`, `GROUP BY` and `SUM` one at a time, then primary and foreign keys. | To read before step 5: [19.2](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/tables-rows-and-keys-from-zero/) and [19.3](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/reading-sql/) |
| 6. Keeping secrets safe | Yes, on the retake. The first time I said `.env` instead of `.dev.vars`, and twice I missed that a leaked key must be revoked and replaced first. On the retake I got both right. I needed a reminder of the command for the deployed Worker, `wrangler secret put`. | Went through it with Claude. The book covers it in [14.7, "Where does the key go?"](https://agentfactory.panaversity.org/building-ai-workers/structuring-programs/json-and-rest-apis/#where-does-the-key-go), [field guide F0](https://agentfactory.panaversity.org/building-ai-workers/connectors-and-mcp/field-guide-connectors/#f0-keys-on-your-computer) and [17.8, "Where do the secrets live?"](https://agentfactory.panaversity.org/building-ai-workers/connectors-and-mcp/securing-a-remote-server/#where-do-the-secrets-live). |
| 7. Working with Claude in a Claude project | Yes, in Claude Code in the terminal instead of a Claude project. I turned permission prompts back on (the session had started with them skipped). I started `build-mcp-server` myself and got the answer, a remote server over Streamable HTTP, with no files edited. I approved the edit that updated these notes. Claude listed what it can reach: my GitHub account through the GitHub CLI, no Cloudflare login yet, and no keys in the environment. | Nothing needed |
