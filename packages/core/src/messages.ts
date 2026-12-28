/* English messages of the core (D159 default). Portuguese is registered later (D175: structure only). */
import { register } from "@forge/shared";

register("en", {
  "help.body": `forge · structured agentic development (core {version})

Usage:
  forge                 the Home: every project and its summary
  forge home [--json]   the same, or its data in the --json envelope
  forge ui [--port n] [--no-open]
                        starts the local UI (127.0.0.1) on the Home and opens
                        the browser; reuses the UI already running on the port
  forge update [--check] [--json]
                        installs the latest release (--check only tells)
  forge mcp             the MCP server over stdio, started by an agent
  forge mcp install|uninstall|status [--json]
                        registers the MCP server with the agents found here
  forge summary <project> [--refresh [--lang en|pt]]
                [--ttl <minutes>|general] [--json]
                        its AI summary; --refresh writes it again, --ttl sets
                        how long it holds (0: only when asked)
  forge summary --ttl <minutes>
                        how long every project's summary holds
  forge tools [--json]  the programs Forge can use here, and which are missing
  forge model [--agent a | --provider p --model m [--url u]] [--json]
                        what writes them: your own agent, with your
                        subscription, or a model by API or on this machine
  forge status [--project p] [--all] [--json]
                        the software factory's intents and where each stands
                        (--all: canceled ones too)
  forge issues --project p [--search text]
                        open issues of its GitHub and GitLab repos
  forge intent create --project p
        (--task id | --issue link | --idea-file f | --title "…")
                      [--profile p --type t] [--json]
                      [--parent i] [--depends-on i,j]
  forge intent show|cancel|reopen <intent> [--project p] [--json]
                        an intent is its number (0012) or its full name
  forge intent delete <intent> [--project p] [--json]
                        a canceled one, out of the lists and the activity
  forge intent restore <code> --project p
                        brings a deleted one back
  forge start --project p (--task id | --issue link | --idea-file f)
        [--agent a]
                        creates the intent and opens the agent on it, here
  forge continue <intent> [--project p] [--agent a]
                        opens the agent (claude-code, opencode, antigravity;
                        the last one used by default) on an intent, here
  forge approve <intent> triage --profile p --type t [--title "…"]
                        confirms the intent type
  forge approve <intent> triage --split
                        splits a large intent into several instead
  forge approve <intent> split --version n [--file f] | --one
                        creates the proposed intents (f: the changed list), or
                        goes back to a single one
  forge interview answer <intent> --file f | --recommended
                        answers the agent's open questions
  forge prd show <intent> [--version n] [--compare n]
  forge spec show <intent> [--version n] [--compare n]
  forge plan show <intent>
                        the requirements, or what changed since version n
  forge approve <intent> prd|spec|plan --version n
  forge build <intent> [status|stop|diff [--unit u]|log [--unit u] [--after n]]
                        the construction: where each work unit stands, what
                        changed and what happened, line by line
  forge build <intent> start [--mode auto|review] [--text "…"]
              [--prepare "cmd"] [--test "cmd"] [--check "cmd"]
              [--commands f] [--repos f] [--yes] [--accept]
                        agents build the approved plan, one unit at a time;
                        the commands are the repo's, and check their work.
                        --yes confirms the repos and the commands it shows;
                        --accept goes on with what the closing found
  forge build <intent> approve | changes --text "…"
                        your decision on the unit that waits for you
  forge build <intent> evaluate --ok | --file f
                        what you saw when trying it, criterion by criterion
  forge build <intent> merge [--mode local|mr] [--push]
                        into the main branch: here, or by a merge request
  forge approve <intent> level --level all|impact|auto
  forge changes <intent> prd|spec|plan --version n --file f
                        approves that version, or says what to change in it
  forge review run|show <intent> [spec|requirements]
                        has another agent read the document before you do, or
                        shows what it found and what became of it
  forge review settings [--project p] [--spec on|off] [--requirements on|off]
                        [--code on|off] [--agent a]
                        which documents are reviewed by themselves, for all the
                        projects or one (general: as in all the others), and by
                        which agent (intent: the one working on the intent)
  forge intent relate <intent> [--depends-on i,j|none] [--order n|none]
                      [--parent i|none] [--release|--hold]
                        what it needs ready, and going on without waiting
  forge intent location --project p [--repo r [--path t] | --default]
                        where the requirements of its next intents go: a repo
                        of the project, or Forge itself
  forge intent next <intent>
  forge intent propose <intent> --profile p --type t --title "…" --reason "…"
                       [--large]
  forge interview ask <intent> --file f
  forge interview fact <intent> --file f
  forge interview close <intent>
  forge intent split <intent> --file f
  forge prd submit <intent> --file f --base n [--note "…"]
  forge spec submit <intent> --file f --base n --requirements n [--note "…"]
  forge review answer <intent> --file f
  forge plan submit <intent> --file f --base n --spec n [--note "…"]
                        for an agent: what to do now, and what it delivers
  forge --help          this help
  forge --version       version

FORGE_HOME overrides ~/.forge.`,
  "help.noProjects":
    "No projects yet in {home}/projects. Run `forge init` to create one (coming in Phase 0), or add a pulse.md by hand.",
  "err.unknownCommand": "unknown command: {cmd}",
  "err.summaryUsage": "say which project (--lang is en or pt), or --ttl <minutes> for all of them",
  "err.modelUsage": "forge model takes only options",
  "sum.none": "No summary yet",
  "sum.ttl": "Written again after (minutes; 0: only when asked): {n}",
  "sum.expired": "expired",
  "model.none": "No AI model on this machine yet",
  "err.unknownFlag": "unknown flag: {flag}",
  "err.missingValue": "{flag} needs a value",
  "err.intentRef": "say which intent: forge intent {cmd} <intent>",
  "issues.noRepos": "this project has no GitHub or GitLab repo; add them in the project's settings",
  "issues.none": "no open issue",
  "err.needsProject": "say which project: --project <id>",
  "err.file": "cannot read {file}",
  "err.locationUsage":
    "use: forge intent location --project <id> [--repo <repo> [--path <folder with {id}>] | --default]",
  "intent.inRepo": "in the repo {repo}, in {path}",
  "intent.inForge": "in Forge ({home})",
  "err.approveUsage":
    "use: forge approve <intent> triage --profile <profile> --type <type> (or --split), or forge approve <intent> split --version <n> (or --one), forge approve <intent> prd|spec|plan --version <n> (plan: --file <file> with the list as you want it), or forge approve <intent> level --level <all|impact|auto>",
  "err.specUsage":
    "use: forge spec show <intent> [--version <n>] [--compare <n>], or forge spec submit <intent> --file <file> --base <n> [--requirements <n>] [--repos <names>]",
  "err.reviewUsage":
    "use: forge review run|show <intent> [spec|requirements], forge review answer <intent> --file <file>, or forge review settings [--project <id>] [--spec on|off|general] [--requirements on|off|general] [--code on|off|general] [--agent <agent>|intent|general]",
  "review.running": "{agent} is reviewing it; this takes a minute or two",
  "review.none": "no review yet",
  "review.by": "{agent} · version {version} · findings: {n} · {seconds} s",
  "review.failed": "the last review did not finish: {why}",
  "review.fixed": "fixed",
  "review.kept": "kept as it was",
  "review.on": "on",
  "review.off": "off",
  "review.settings": "review by another agent: Spec {spec}, requirements {requirements}, code {code}; agent: {agent}",
  "err.planUsage": "use: forge plan show <intent>, or forge plan submit <intent> --file <file> --base <n> --spec <n>",
  "err.prdUsage":
    "use: forge prd show <intent> [--version <n>] [--compare <n>], or forge prd submit <intent> --file <file> --base <n>",
  "err.changesUsage": "use: forge changes <intent> prd|spec|plan --version <n> --file <file>",
  "err.interviewUsage":
    "use: forge interview ask|answer|fact <intent> --file <file> (answer also takes --recommended), or forge interview close <intent>",
  "err.continueUsage": "say which intent: forge continue <intent>",
  "agent.unknown": "could not read {name}'s config; if it does not find the forge MCP server, run `forge mcp install`",
  "intent.deliveries": "Split · {done} of {total} done",
  "intent.parent": "part of {id} · {title}",
  "intent.dependsOn": "depends on {id} · {title}",
  "intent.phase": "phase {n}",
  "intent.stalled": "may have stopped",
  "intent.byAi": "created by AI · {agent}",
  "intent.none": "no intents in progress",
  "intent.created": "✔ intent {id} created: {title}",
  "intent.existing": "· this task already has intent {id} in progress: {title}",
  "intent.canceled": "canceled",
  "intent.deleted": "Deleted {id} · {title}",
  "intent.deletedUndo": "To bring it back: forge intent restore {trash} --project {project}",
  "intent.invalid": "cannot be read: {reason}",
  "intent.notAvailable": "not available yet",
  "stage.triage": "Triage",
  "stage.split": "Split",
  "stage.interview": "Interview",
  "stage.prd": "Requirements",
  "stage.spec": "Spec",
  "stage.diagnosis": "Diagnosis",
  "stage.mini": "Mini-spec",
  "stage.plan": "Work plan",
  "stage.construction": "Construction",
  "stage.closing": "Closing",
  "err.buildUsage":
    "use: forge build <intent> [status|start|approve|changes|evaluate|merge|mode <auto|review>|diff|log|stop]",
  "build.step.prepare": "preparing",
  "build.step.tests": "acceptance tests",
  "build.step.code": "building",
  "build.step.checks": "checks",
  "build.step.review": "review",
  "build.step.merge": "ready to go in",
  "build.step.evaluate": "for you to try",
  "build.role.tests": "writing the tests",
  "build.role.code": "building",
  "build.role.review-spec": "reviewing against what was agreed",
  "build.role.review-code": "reviewing the code",
  "build.role.review-tests": "reviewing the tests",
  "build.role.forge": "running the checks",
  "build.attempt": "attempt {n} of {of}",
  "build.risk": "It touches something the Spec marks as risky: {risk}",
  "build.branch": "Branch: {branch}",
  "build.stopping": "Stopping. What was done stays.",
  "build.none": "(no command found)",
  "build.confirm":
    'Before it starts, this is what Forge creates here and what it runs to check the agents\' work, with your permissions:\n{list}\nRepeat with --yes to confirm, or change the folder with --folder <path> and the commands with --test "…", --prepare "…" and --check "…".',
  "build.repo.new": "{name}: new repo in {path}",
  "build.repo.files": "{name}: new repo in {path}, which already has files",
  "build.repo.link": "{name}: the repo in {path}, to be linked to the project",
  "build.repo.missing": "{name}: no folder on this machine",
  "build.repo.cannot": "{name}: a repo cannot go in {path}; choose another place with --folder <path>",
  "build.repo.nowhere": "{name}: say where with --folder <path>",
  "build.whichFolder": "--folder is for a single repo to create; for several, send them with --repos <file.json>",
  "build.repo.inside": "{name}: {path} has another repo in it or around it",
  "build.repoThere": "also as a private repo on {host}",
  "build.repoFiles": "in the first commit: {list}",
  "build.repoOut": "left out: {list}",
  "build.whichRepo": "this plan has several repos: give the commands of each in a file, with --commands",
  "build.evaluateHow":
    'say --ok when every criterion is right, or --file with {"criteria": [{"id": "C1", "ok": false, "note": "…"}]}',
  "build.tryAt": "To try it: {path}",
  "build.failed": "failed",
  "build.merge.open": "open",
  "build.merge.done": "merged",
  "build.merge.failed": "failed",
  "build.why.prepare": "The command that prepares the repo failed:",
  "build.why.agent": "The agent could not run:",
  "build.why.baseline": "The checks already fail before any change:",
  "build.why.green": "The acceptance tests pass before the work exists:",
  "build.why.not-reproduced": "The test passes with the problem still there, so nothing shows it:",
  "build.why.no-tests": "No acceptance test was written:",
  "build.why.spec": "What was agreed does not hold:",
  "build.why.attempts": "It did not pass after every attempt:",
  "build.why.failed": "This is still wrong after the corrections:",
  "build.why.nothing": "The agent changed nothing (--accept goes on without a change, --text says what to do):",
  "build.why.conflict": "It conflicts with the intent's branch:",
  "plan.none": "There is no work plan yet",
  "plan.head": "Version {n}, from version {spec} of the Spec",
  "plan.after": "after {list}",
  "plan.prepares": "prepares the others",
  "plan.repo": "New repo {name}, in {folder}",
  "plan.repoThere": "New repo {name}, in {folder}, also private on {host}",
  "plan.uncovered": "Not covered by any work unit: {list}",
  "state.pending": "pending",
  "state.running": "running",
  "state.waiting": "waiting for you",
  "state.changes": "changes requested",
  "state.blocked": "blocked",
  "state.done": "done",
  "state.skipped": "skipped",
  "err.seeHelp": "run `forge --help`",
  "err.home": "cannot read the Forge home",
  "err.homeHint": "check FORGE_HOME or the permissions of ~/.forge",
  "err.port": "port {port} is in use",
  "err.portHint": "use `forge ui --port <n>`",
  "err.portOtherHome": "port {port} is in use by a Forge UI of another home ({home})",
  "err.badPort": "invalid port: {port}",
  "err.updateHint": "check the connection, or install again with the install script",
  "err.updateFromSource": "this forge runs from source",
  "err.updateFromSourceHint": "update it with `git pull && bun install && bun run install-local`",
  "home.title": "Home",
  "home.active": "Active",
  "home.waiting": "Waiting",
  "home.dueSoon": "Due soon",
  "home.paused": "Paused",
  "home.planned": "Planned",
  "home.tip": "tip: forge ui · the pulse lives in ~/.forge/projects/<id>/pulse.md",
  "signal.cooling": "cooling",
  "signal.overdue": "overdue {days}d",
  "signal.dueSoon": "due in {days}d",
  "signal.dueToday": "due today",
  "signal.invalid": "invalid pulse: {reason}",
  "ui.listening": "Forge UI on {url}  (Ctrl+C to stop)",
  "tools.missing": "{name}: not installed; see {install}",
  "mcp.none": "no supported agent found (Claude Code, Codex, Gemini CLI, OpenCode, Antigravity CLI)",
  "mcp.registered": "✔ {name}: forge MCP registered",
  "mcp.removed": "✔ {name}: forge MCP removed",
  "mcp.notRegistered": "· {name}: not registered",
  "mcp.unknown": "? {name}: could not read its config",
  "mcp.failed": "✖ {name}: {message}",
  "mcp.manual": "    by hand: {manual}",
  "mcp.notFound": "· {name}: not installed",
  "update.latest": "forge {current} is the latest version",
  "update.available": "forge {latest} is available (this is {current}): run `forge update`",
  "update.installing": "updating forge {current} → {latest}…",
  "update.mcp": "forge MCP server registered with your agents",
  "update.mcpFailed": "could not register the MCP server; run `forge mcp install`",
  "update.done": "forge {latest} installed; restart a running `forge ui` to use it",
  "ui.reused": "Forge UI already running on {url} (core {version}); opening it",
});
