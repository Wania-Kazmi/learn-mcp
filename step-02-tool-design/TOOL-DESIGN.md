# A bad tool beside a good one

Both tools save an account note. `process`, in `src/bad-tool.ts`, is bad on purpose and is never deployed. `create_note`, in `src/tools.ts`, is the real one.

## What the model sees

The model never reads the code. It chooses and calls a tool from the listing alone, so this is everything it knows about each one.

`process`:

```json
{
  "name": "process",
  "inputSchema": {
    "type": "object",
    "properties": {
      "data": { "type": "string" },
      "type": { "type": "string" }
    },
    "required": ["data"]
  }
}
```

`create_note`, with its output schema left out to keep this short:

```json
{
  "name": "create_note",
  "title": "Create a note",
  "description": "Save a new account note, for example after a call, meeting or visit with a customer. Returns the saved note with its new id. get_note and delete_note take that id.",
  "inputSchema": {
    "type": "object",
    "properties": {
      "account": {
        "type": "string",
        "minLength": 1,
        "maxLength": 80,
        "description": "The customer or account the note is about, for example \"Karachi Foods\"."
      },
      "kind": {
        "type": "string",
        "enum": ["call", "meeting", "email", "visit", "other"],
        "default": "other",
        "description": "How the contact happened. Use \"other\" when none of the choices fits."
      },
      "body": {
        "type": "string",
        "minLength": 1,
        "maxLength": 2000,
        "description": "What happened or what was agreed, in plain words."
      }
    },
    "required": ["account", "body"]
  },
  "annotations": {
    "readOnlyHint": false,
    "destructiveHint": false,
    "idempotentHint": false,
    "openWorldHint": false
  }
}
```

## The differences

| | `process` (bad) | `create_note` (good) | Why it matters |
| --- | --- | --- | --- |
| Name | Vague | Names the action and the thing | The name is the first thing the model matches against the request |
| Description | None | Says what it does, when to use it and what it returns | Without one, the model has to guess when the tool applies |
| Input | Two free-text fields | Three named fields with limits, a fixed list of kinds and an example | The model knows what goes where |
| Bad input | Accepted and saved | Refused, with a message that says what a correct value looks like | The model can fix its own call instead of saving junk |
| Result | "ok" | The saved note with its id, as text and as typed data | Without the id, the model cannot read or delete the note next |
| Safety marks | None | Marked as a tool that writes but removes nothing | The client knows when to ask the user first |
| Failures | A raw JavaScript error | A plain message with a next step | The model can recover, and no internal detail leaks |

## One request, two outcomes

A sales rep says: "Note that I phoned Ali at Karachi Foods. He wants a price list on Friday."

**With `process`.** Nothing in the listing says this tool saves notes, so the model may not call it at all. If it does, it has to guess what `data` and `type` mean. Suppose it sends the whole sentence as `data` and `"phone"` as `type`. The tool accepts both. It saves the whole sentence as the account name with an empty note, quietly turns "phone" into "other", and answers "ok". The rep now has a broken note, and the model has no id to fix or delete it.

**With `create_note`.** The description matches the request, and the schema tells the model to send `account: "Karachi Foods"`, `kind: "call"` and the note text as `body`. If it sent `kind: "phone"` instead, the reply would be "kind must be one of: call, meeting, email, visit, other.", and the model would correct its call. The reply carries the new id, so "delete that note" works on the next turn.

## What is tested and what is not

`test/bad-tool.test.ts` checks the facts above: what each tool tells the model about itself, what input each one accepts, and what each one returns. How often a model picks each tool is reasoning here, not a measurement. Step 17 adds evals that measure it.
