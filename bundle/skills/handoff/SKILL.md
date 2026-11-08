---
name: handoff
description: Formalize the Forge baton pass between sessions. Use at Forge stage points (Spec approved, end of a slice frontier, before closing), when the context window crosses the Forge thresholds (120k suggest, 300k recommend, 500k force), or when the user asks to continue in a fresh chat. Writes a structured handoff for the current unit and continues in a new session via /forge:continue.
argument-hint: "What will the next session focus on? (optional)"
---

# Forge handoff

Hand the current unit over to a fresh session in a predictable way. The Forge state is the source of truth, not this conversation: the handoff only points the next session at what is already recorded and adds what lives only here (where we stopped, what is in flight, what comes next).

Adapted from the user's `handoff` skill (summarize for a fresh agent, reference instead of duplicating, suggest skills, redact secrets) and bound to the Forge flow.

## When to hand off

**Stage points** (always a proposal, never imposed):

- Spec approved (discovery is over, execution starts)
- End of each slice frontier
- Before the closing phase

Propose it when the unit or the conversation is large. A small Task can run in a single chat; skip the proposal there.

**Context size** (check with `forge context --self --json`):

| Used context | Zone | What to do |
|---|---|---|
| up to 120k | Ideal | Nothing. Above 120k, mention it once and suggest a handoff at the next natural stop |
| 300k | Alert | Recommend a handoff at every natural stop (end of a step, a gate, a slice) until it happens |
| 500k | Hard limit | Force the handoff: finish the current atomic step, then hand off without asking. If it is not possible (launcher unavailable, agent cannot open a session, the user is mid-answer), warn the user and continue |

The user can always decline a proposal and keep going in the same chat.

## Steps

1. **Read the state:** `forge status <unit> --json`.
2. **Reach a clean point:**
   - Wait for running subagents to finish, or record them as in flight.
   - Do not leave a worktree mid-edit. Commit finished work; list anything uncommitted.
   - Do not hand off in the middle of a gate or an open question to the user. Get the answer, or record it as pending.
   - Make sure every decision taken in this session is already recorded through `forge` commands. A decision that only exists in this chat is lost.
3. **Write the draft** to `drafts/handoff.md` inside the unit folder (the only area of the Forge state an agent writes directly), following the template below.
4. **Submit it:** `forge handoff submit <unit> --file <draft>`. The Forge validates the sections, checks for secrets, stores `handoff.md`, and records the session id, context size and reason in the telemetry.
5. **Propose the new session** (skip the question at the hard limit):
   "We finished <stage>. Shall I continue in a new chat?"
   On yes: `forge continue <unit> --new-session`. The launcher opens the agent with `/forge:continue <unit>`.
6. **Stop working on the unit here.** Tell the user where the new session opened.

## Template

```markdown
# Handoff · <unit id> · <title>

- Track / type: <feature · feat>
- Stage: <e.g. slices · frontier 2>
- Unit branch: <feat/0012-transactions-month/unit>
- Reason: <stage point | context alert (310k) | hard limit (500k) | user request>
- Next session focus: <from the arguments, if any>

## Where we stopped
<1–5 lines>

## What comes next
1. <ordered steps>

## Pending for the user
- <questions, gates, MRs waiting for review>

## In flight
- <worktrees with uncommitted changes, running subagents, open MRs>

## References
- <paths and URLs: prd.md or issue, spec.md, slice.md, MRs, ADRs>

## Suggested skills and specialists
- <e.g. /forge:build, /forge:review; specialists frontend-react, backend-dotnet>
```

## Rules

- **Reference, do not duplicate.** PRD, Spec, slices, MRs, issues, ADRs and commits are already in the state or in the repos. Point to them by path or URL.
- **Redact** API keys, passwords, tokens and personal data.
- **Keep it short.** The next session reads the Forge state with `/forge:continue`; the handoff covers only what the state cannot say.
- **One handoff per baton pass.** A new handoff replaces the previous one; older ones stay in the unit history.
