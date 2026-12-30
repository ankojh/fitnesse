import { NUDGE_EVAL_LIVE_MINUTES } from "../../shared/constants";
import { deleteExpiredStates } from "../db/oauth-states";
import { deleteExpiredSessions } from "../db/sessions";
import { ensureUser, userExists } from "../db/users";
import {
  DEMO_USER_ID,
  modeForScheduled,
  type Env,
} from "../env";
import { createHealthSource, syncStep } from "../health/sync";

async function evaluateAndNudge(
  _env: Env,
  _userId: string,
  _now: number,
): Promise<void> {
  // Filled in by the nudge ticket.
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
      const result = await env.DB.prepare(
        "SELECT user_id FROM connections WHERE status = 'active'",
      ).all<{ user_id: string }>();
      userIds = result.results.map((row) => row.user_id);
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
    const result = await env.DB.prepare(
      `SELECT user_id FROM connections WHERE status = 'active'
       UNION
       SELECT user_id FROM spans WHERE ended_at IS NULL
       UNION
       SELECT DISTINCT user_id FROM minutes
       WHERE (live_hr IS NOT NULL OR live_rmssd IS NOT NULL OR live_resp IS NOT NULL)
         AND minute >= ?1`,
    )
      .bind(liveCutoff)
      .all<{ user_id: string }>();
    for (const row of result.results) {
      try {
        await evaluateAndNudge(env, row.user_id, now);
      } catch {
        // One user's failure never stops another user.
      }
    }
  } catch {
    // Nothing after this step.
  }
}
