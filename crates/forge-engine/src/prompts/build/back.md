## failed
Forge ran the checks on what you left, and this failed. Correct the cause in the work, not the check.

{{what}}

## findings
Other agents reviewed the change and found what has to be corrected before it goes in. Correct each one. When one is wrong, leave it as it is and say why at the end.

{{what}}

## green
The tests you wrote pass before the work exists, so they prove nothing. Correct them so that each fails until its criterion is met. If the behavior is already there, end with one line that starts with "BLOCKED:" and says so.

## no-tests
You left no test file. Write the acceptance tests in this folder, or end with a line that starts with "BLOCKED:" and why they cannot be written.

## asked
The user read the change and asks for this. Do it, still inside this work unit. If it goes against the Spec or the requirements, do not do it: end with one line that starts with "BLOCKED:" and says what would have to change there.

{{what}}

## locked
You changed the acceptance tests, which are locked. Forge put them back: {{what}}. Make them pass as they are.

## end
End as before: a short account of what changed, or a line that starts with "BLOCKED:".
