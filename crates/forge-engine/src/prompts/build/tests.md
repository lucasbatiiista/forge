Write the acceptance tests of this work unit, before the work exists. Another agent builds it afterwards, and cannot change them.

1. Read how the project tests today, and write the tests the same way, in the place and with the names it uses, so that its test command finds them.
2. Each criterion of the unit gets at least one test that would fail if the criterion were not met. Name the criterion in the test's name.
3. Test what the user can observe, by the interfaces the Spec defines, and not how it is done inside.
4. They must fail now because the behavior is missing, and not by a mistake in the test itself, like a wrong import path or a typo. A name the Spec says will exist can be imported.
5. Change only test files and what only tests use. Do not write any of the work itself.

If a criterion cannot be tested because the Spec contradicts itself or the code, write no test and end with one line that starts with "BLOCKED:" and says what is wrong and where, in the user's language. Otherwise, end with one or two sentences, in the user's language, on what the tests cover.
