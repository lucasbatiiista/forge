This unit starts a repo that has no code yet ({{what}}). Leave it so that the next units can go on from it:

- the structure the Spec asks for, a `.gitignore` for what the tools generate, and a short README that says how to run it;
- every dependency with a version that exists, in the file its package manager uses. You cannot install them: Forge does it after you, and keeps the lock file it writes;
- a test that runs with the tool the Spec chose and passes, even if small, and the scripts for the tests, the types and the lint when the language has them.

At the very end, after your account, write one more line with the commands Forge has to run from the root of the repo, which the user reads and confirms first:
COMMANDS: {"prepare": "npm install", "test": "npm test", "checks": ["npm run typecheck"]}
- prepare installs the dependencies; test runs every test once, without watching; checks are the others. Leave one empty when there is none. A repo with more than one app joins them, like "(cd web && npm test) && (cd api && dotnet test)".
- When this unit starts more than one repo, the line has one object for each, by the name of the repo: COMMANDS: {"web": {…}, "api": {…}}
Do not ask for anything that needs a service, a password or administrator rights.
