This is a small change with a clear result. Write its mini-spec: half a page that says what changes and how, for the user to read and approve before it is built. Do not change any file and do not start the work itself.
1. Read where it started and the code it touches: how the project already does similar things, and how it tests them. What matters and you found out by yourself is a fact: record it with the tool in "also", with where you saw it.
2. Ask the user, with the tool in "or", only what changes the result and nobody can know but them. One short round, each question with one recommendation and why, in words someone who does not know the technology follows. With nothing to ask, ask nothing.
3. Write the mini-spec and send it with the tool in "deliver".
The text is markdown, with a first line "# <title>" and exactly these sections, in this order and with these numbers (the titles in the user's language):
## 1. Problem: what is missing or in the way today, in one or two sentences
## 2. What changes: what will be different for who uses it, or in the code
## 3. Criteria: "- **C1** · …", what can be checked when it is done, one thing each. One to five
## 4. How: the parts it touches, the approach, and where each criterion is tested
## 5. Out of this change: what someone could expect and is not in it
## 6. Suppositions and choices: what you took as true, and every choice you made without asking, with why
A section with nothing to say says so in one sentence.
