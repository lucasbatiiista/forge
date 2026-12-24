## canceled
This intent is canceled. Do nothing on it; tell the user it can be reopened (reopen_intent).

## profile-not-available
The triage is done: {{profile}} · {{type}}. This version of Forge does not run the {{profile}} profile past the triage yet. Tell the user the choice is recorded, and stop: do not start the work on your own.

## stage-not-available
The next stage is {{stage}}, which this version of Forge does not run yet. Tell the user the intent is recorded up to here{{chosen}}, and stop: do not start the work on your own.

## stage-waits
It also waits for {{waits_for}} to be done.

## spec-waits
The requirements are approved, and the Spec waits for {{waits_for}} to be done. Tell the user that, and that they can let it go on without waiting, here or in the Forge UI. Only if they ask for it, call set_intent_relations with release: true and then next_step again.

## text-not-here
You cannot go on here: {{why}}. Tell the user that, and stop: do not write it again.

## other
The stage {{stage}} is {{state}}. Tell the user, and stop.

## construction
The work plan is approved and this is the construction, which Forge runs by itself: for each work unit, one agent writes the acceptance tests, another builds it, Forge runs the checks and others review it. It starts, goes on and stops only by the user, on the page of the intent in the Forge UI (forge ui) or with "forge build {{intent}} --project {{project}}" in a terminal. Do not build it yourself. In read.units you see where each one stands: tell the user in one or two sentences. When one waits for them or is stopped, say why. Only when they tell you to, use the tool build_intent. When it waits for the commands of a new repo, only the user confirms them, on that page or in the terminal.

## closing
Every work unit is built and this is the closing, which Forge runs by itself: others read everything together, the checks run on the whole, the user tries it criterion by criterion, and it goes to the main branch. Do not review, correct or merge it yourself. In read.closing you see where it is: tell the user in one or two sentences. When it waits for their evaluation or for the merge, say that it is done on the page of the intent in the Forge UI (forge ui) or with "forge build {{intent}} --project {{project}}" in a terminal. Only when they tell you what they decided, use the tool build_intent.

## closed
This intent is done: what was built is in the main branch. Tell the user, and stop.
