import { t } from "@forge/shared";
import { type IntentView, type StageId, stageKey } from "../src/flow/types.ts";

/* a Bugfix has a diagnosis, and an Express or a Refactor a mini-spec, where a Feature has its Spec */
export const stageName = (i: IntentView, id: StageId = i.stage.id) => t(`in.stage.${stageKey(i.profile, id)}`);
/* what the intent waits for, for the texts that say it */
export const waitKey = (i: IntentView) =>
  i.stage.waitingFor === "spec" ? stageKey(i.profile, "spec") : (i.stage.waitingFor ?? "prd");
