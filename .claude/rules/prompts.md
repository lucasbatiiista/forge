---
paths:
  - "packages/core/src/prompts/**"
  - "packages/core/src/flow/**"
  - "packages/core/src/llm/**"
  - "packages/core/src/mcp/**"
  - "packages/core/src/projects/summary*.ts"
  - "packages/core/test/prompts.test.ts"
---

# Prompts

**Every text that tells an AI what to do is a markdown file in `packages/core/src/prompts/`, never a string in the code.** The code picks, fills in and joins texts; it does not write one.

| Path | What |
|---|---|
| `intents/` | What the user's agent does at each stage of an intent, answered by `next_step`: `triage`, `split`, `interview`, `requirements`, `spec`, `work-plan`; `-revision` when there is a version already, `-approval` while the stage waits for the user, `-child` for a delivery of a divided intent; `stops` for when there is nothing to do; `diagnosis` (Bugfix) and `mini-spec` (Express, Refactor), with what is common to both in `short` |
| `review/` | What the agent that reviews a document reads: `requirements` or `spec` (what to look for), `answer` (the form of the answer), `material` (what it is given) |
| `agents/` | How an agent is started or resumed, and what it can do where it runs: the page, a terminal, one answer |
| `build/*.md` | The construction: who writes the tests and the code, what goes back to them, the three reviewers, who starts an empty repo, the review of the whole in the closing, and what changes with the type of intent (`profiles`) |
| `summary.md`, `json-only.md`, `mcp-server.md` | The project summary; asking again for JSON; what a client reads when it connects |
| `prompts.ts` | The only file that imports the `.md` (as text, so the binary embeds them) |

- A new prompt: a kebab-case `.md` named after what it is for, in the folder of who reads it, and its line in `prompts.ts`. English; the text itself says to talk to the user in the user's language.
- `{{name}}` is filled in by `fill`, which refuses a missing value. Conditions stay in the code: the optional part is a text of its own.
- Several short texts of one subject share a file, each under a `## name` (`parts`). A long text has a file to itself.
- What stays in the code, because it is part of a contract and changes with it: the descriptions of the MCP tools and of their fields, the `fields` of a delivery, and error messages.
- The sections of the requirements and of the Spec are said in `requirements.md` and `spec.md`, and those of the short documents in `diagnosis.md` and `mini-spec.md`, and checked by `flow/prd-text.ts`: change both together. `test/prompts.test.ts` compares them, and fails on instructions written in the code or on a file nobody uses.
- A change of wording changes what agents do: commit it apart from code changes, and try it with a real agent.
