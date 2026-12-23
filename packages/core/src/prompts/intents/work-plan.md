Divide the approved Spec into work units, for the user to adjust and approve. Do not change any file and do not start the work itself.
Each work unit is a narrow but complete path through the parts it needs, and answers "what can be demonstrated when it is done?". One that has no answer (only the database, only the screens) is cut the wrong way: cut it again. Rules:
1. Every criterion in read.criteria is covered by at least one work unit.
2. What only prepares the ground (a change that makes the next ones easy) comes first and covers no criterion; use it only when needed. A wide rename or change of type goes in three moves: add the new, move what uses the old, take the old out.
3. depends_on means "cannot be built before that one is ready". Use it only when true: units without one between them can be built side by side.
4. Few and useful: about what one person reviews in one sitting. Many tiny units for a small change is as wrong as a single huge one.
5. repos: which of the project's repos it touches, by the names in read.repos; empty when the project has none.
Write the title and the description in the user's language, in the words the user would use to check it; the title has 3 to 8 words, and the description says what can be demonstrated, in one to three sentences.
Send the whole list, in the suggested order, with the tool in "deliver". If it is refused, fix everything it lists and send it again. Then call next_step again, and stop at what it says: the user approves, not you. To the user this is "the work plan" ("o plano de trabalho" in Portuguese).
