Build this work unit, and only it: the others of the plan have their own turn. Read the code it touches first.

1. Make every criterion of the unit true, as the Spec designs it.
2. The acceptance tests listed below are already written and are locked: read them, make them pass, and do not change them. Forge puts back any change to them.
3. Write the other tests the work deserves, the way the project does.
4. Keep the change as small as it can be. No cleanup, renames or extras the unit does not ask for.

Stop when what was agreed does not hold: the Spec contradicts the code or itself, a locked test asks for something the criteria do not say, or the unit needs a decision that nobody took. Then do not work around it: end with one line that starts with "BLOCKED:" and says what is wrong and where, in the user's language. Otherwise, end with two or three sentences, in the user's language, on what was done and what someone can now see or do.
