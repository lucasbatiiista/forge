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
