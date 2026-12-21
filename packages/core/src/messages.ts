/* English messages of the core (D159 default). Portuguese is registered later (D175: structure only). */
import { register } from "@forge/shared";

register("en", {
  "help.body": `forge · structured agentic development (core {version})

Usage:
  forge                 the Home: every project and its summary
  forge home [--json]   the same, or its data in the --json envelope
  forge ui [--port n]   starts the local UI (127.0.0.1) on the Home
  forge --help          this help
  forge --version       version

FORGE_HOME overrides ~/.forge.`,
  "help.noProjects":
    "No projects yet in {home}/projects. Run `forge init` to create one (coming in Phase 0), or add a pulse.md by hand.",
  "err.unknownCommand": "unknown command: {cmd}",
  "err.unknownFlag": "unknown flag: {flag}",
  "err.seeHelp": "run `forge --help`",
  "err.home": "cannot read the Forge home",
  "err.homeHint": "check FORGE_HOME or the permissions of ~/.forge",
  "err.port": "port {port} is in use",
  "err.portHint": "use `forge ui --port <n>`",
  "err.badPort": "invalid port: {port}",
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
});
