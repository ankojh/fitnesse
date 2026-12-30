import {
  MS_PER_HOUR,
  NUDGE_CAP_WINDOW_HOURS,
} from "../../shared/constants";
import type { NowView } from "../../shared/types";
import {
  expireOtherPendingNudges,
  getRecentNudges,
  insertNudgeIfAllowed,
} from "../db/nudges";
import { getSettings } from "../db/settings";
import type { Env } from "../env";
import { decideNudge } from "./policy";
import { sendNudgePush } from "./push";

export interface EvaluateResult {
  view: NowView;
  episodeKey: string | null;
}

export async function runNudge(
  env: Env,
  userId: string,
  evaluated: EvaluateResult,
  fetchImpl: typeof fetch = (input, init) => fetch(input, init),
): Promise<NowView> {
  const now = evaluated.view.now;
  const [settings, recentNudges] = await Promise.all([
    getSettings(env.DB, userId),
    getRecentNudges(
      env.DB,
      userId,
      now - NUDGE_CAP_WINDOW_HOURS * MS_PER_HOUR,
    ),
  ]);
  const episodeKey = evaluated.episodeKey;
  const decision = decideNudge({
    view: evaluated.view,
    episodeKey,
    recentNudges,
    settings,
    now,
  });
  if (!decision.send || episodeKey === null) {
    return evaluated.view;
  }

  const plannedMin = evaluated.view.need?.breakMin ?? 5;
  const id = crypto.randomUUID();
  const inserted = await insertNudgeIfAllowed(env.DB, {
    id,
    userId,
    now,
    episodeKey,
    plannedMin,
    maxNudgesPerDay: settings.maxNudgesPerDay,
  });
  if (!inserted) {
    return evaluated.view;
  }

  const view: NowView = {
    ...evaluated.view,
    nudge: {
      id,
      plannedMin,
      at: now,
    },
  };

  try {
    await expireOtherPendingNudges(env.DB, userId, id);
  } catch {
    // Only stale pending rows are affected; the new nudge is still valid.
  }
  try {
    await sendNudgePush(env, userId, id, fetchImpl, now);
  } catch {
    // The in-app nudge is already stored and still works.
  }
  return view;
}
