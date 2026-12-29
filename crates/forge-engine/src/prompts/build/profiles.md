## bugfix-tests
This work unit corrects something that does not work. Your test is what proves the problem: it has to fail now because of it, in the way the diagnosis says, and pass when it is corrected. Test the case the user sees, at the level where the cause can be reached, and give the other criteria a test too when nothing covers them. When the diagnosis is wrong about how it happens, end with a line that starts with "BLOCKED:" and what you found.

## bugfix-code
This work unit corrects something that does not work. The locked test shows the problem. Correct the cause the diagnosis gives, not only the case in the test, and look for the same mistake close to it. Leave nothing that was there only to investigate. When the cause is another one, correct the right one if it stays inside the criteria, and say so at the end.

## bugfix-green
The test you wrote passes with the problem still there, so it does not show it. Look again at how it happens in the diagnosis and correct the test so that it fails because of the problem. If the diagnosis is wrong, or the problem cannot be reached by a test, end with one line that starts with "BLOCKED:" and says what you found.

## refactor-code
This work unit changes the structure of the code and not what it does. No new test was written for it: every test the repo already has is locked, passes now, and has to pass after without being changed. Forge puts back any change to them. You can add tests, never change what they expect. When one would have to change, the behavior changes too: do not go around it, end with one line that starts with "BLOCKED:" and says which test and why.

## refactor-review
This is a refactor: the structure changes and the behavior does not. The acceptance tests are the ones the repo already had, which nobody could change, so having no new test is not a finding. A change in what the code does, for any input, is always serious.

## failing
The tests of this repo already fail before any work of this unit. It can be the very problem to correct, or something else. What came out:

{{output}}

A test that fails now says little by itself, so make sure that yours fails because of the problem, and not because of what already failed. When what fails has nothing to do with this work unit and it could not be ready without correcting it, end with one line that starts with "BLOCKED:" and says what it is.

## later
The document changed after part of it was built: that part is already in the code, with its tests. Compare the criteria with what is there and do only what is missing or different now. Leave as they are the tests that still say what is right.
