import { NUDGE_EVAL_LIVE_MINUTES } from "../../shared/constants";
import {
  listActiveConnectionUsers,
  listEvaluateUsers,
} from "../db/cron";
import { deleteExpiredStates } from "../db/oauth-states";
import { deleteExpiredSessions } from "../db/sessions";
import { storeTimeouts } from "../db/spans";
import { ensureUser, userExists } from "../db/users";
import {
  DEMO_USER_ID,
  modeForScheduled,
  type Env,
} from "../env";
import { runNudge } from "../nudge/run";
import { createHealthSource, syncStep } from "../health/sync";
import { evaluate } from "./evaluate";

async function evaluateAndNudge(
  env: Env,
  userId: string,
  now: number,
): Promise<void> {
  const evaluated = await evaluate(env, userId, now);
  await runNudge(env, userId, evaluated);
}

export async function runCron(env: Env, now: number): Promise<void> {
  // 1. Housekeeping. Each step has its own try/catch.
  try {
    await deleteExpiredSessions(env.DB, now);
  } catch {
    // A failure here must not stop later steps.
  }
  try {
    await deleteExpiredStates(env.DB, now);
  } catch {
    // A failure here must not stop later steps.
  }

  // 2. Sync every user with an active connection (or the demo user).
  try {
    const mode = modeForScheduled(env);
    let userIds: string[] = [];
    if (mode === "demo") {
      try {
        if (!(await userExists(env.DB, DEMO_USER_ID))) {
          await ensureUser(env.DB, DEMO_USER_ID, null);
        }
      } catch {
        // syncStep will simply skip if the user could not be created.
      }
      userIds = [DEMO_USER_ID];
    } else {
      userIds = await listActiveConnectionUsers(env.DB);
    }
    for (const userId of userIds) {
      try {
        const source = await createHealthSource(env, mode, userId, now);
        if (!source) continue;
        await syncStep(env, userId, now, source);
      } catch {
        // One user's failure never stops another user.
      }
    }
  } catch {
    // A failure in the sync step must not stop evaluate and nudge.
  }

  // 3. Evaluate and nudge eligible users.
  try {
    const liveCutoff = Math.floor(now / 60_000) - NUDGE_EVAL_LIVE_MINUTES;
    const userIds = await listEvaluateUsers(env.DB, liveCutoff);
    for (const userId of userIds) {
      try {
        await storeTimeouts(env.DB, userId, now);
        await evaluateAndNudge(env, userId, now);
      } catch {
        // One user's failure never stops another user.
      }
    }
  } catch {
    // Nothing after this step.
  }
}
