import {
  DEFAULT_SETTINGS,
  MS_PER_HOUR,
  MS_PER_MINUTE,
  NUDGE_CAP_WINDOW_HOURS,
  NUDGE_FLOW_WINDOW_MINUTES,
  NUDGE_MAX_PER_EPISODE,
  NUDGE_MIN_GAP_MINUTES,
  NUDGE_SNOOZE_GAP_MINUTES,
} from "../../shared/constants";
import type { NowView, Settings } from "../../shared/types";

export type NudgeSkipReason =
  | "nudges_disabled"
  | "paused"
  | "level_not_break"
  | "no_episode"
  | "daily_cap"
  | "episode_cap"
  | "too_soon"
  | "recent_flow";

export type NudgeDecision =
  | { send: true }
  | { send: false; reason: NudgeSkipReason };

export interface RecentNudge {
  id?: string;
  at: number;
  episodeKey?: string;
  episode_key?: string;
  status:
    | "pending"
    | "taken"
    | "snoozed"
    | "flow"
    | "dismissed"
    | "expired";
  actedAt?: number | null;
  acted_at?: number | null;
}

export interface DecideNudgeInput {
  view: NowView;
  episodeKey: string | null;
  recentNudges: readonly RecentNudge[];
  settings: Pick<Settings, "nudgesEnabled" | "pausedUntil" | "maxNudgesPerDay">;
  now: number;
}

function nudgeEpisodeKey(nudge: RecentNudge): string {
  return nudge.episodeKey ?? nudge.episode_key ?? "";
}

function nudgeActedAt(nudge: RecentNudge): number | null {
  return nudge.actedAt ?? nudge.acted_at ?? null;
}

export function decideNudge(input: DecideNudgeInput): NudgeDecision {
  const { view, episodeKey, recentNudges, settings, now } = input;

  if (settings.nudgesEnabled === false) {
    return { send: false, reason: "nudges_disabled" };
  }
  if (settings.pausedUntil !== null && settings.pausedUntil !== undefined && settings.pausedUntil > now) {
    return { send: false, reason: "paused" };
  }
  if (!view.need || view.need.level !== "break") {
    return { send: false, reason: "level_not_break" };
  }
  if (
    episodeKey === null ||
    view.episode === null ||
    view.episode.key !== episodeKey
  ) {
    return { send: false, reason: "no_episode" };
  }

  const dayCutoff = now - NUDGE_CAP_WINDOW_HOURS * MS_PER_HOUR;
  const inLastDay = recentNudges.filter((nudge) => nudge.at >= dayCutoff);
  const maxPerDay =
    settings.maxNudgesPerDay ?? DEFAULT_SETTINGS.maxNudgesPerDay;
  if (inLastDay.length >= maxPerDay) {
    return { send: false, reason: "daily_cap" };
  }

  const forEpisode = recentNudges.filter(
    (nudge) => nudgeEpisodeKey(nudge) === episodeKey,
  );
  if (forEpisode.length >= NUDGE_MAX_PER_EPISODE) {
    return { send: false, reason: "episode_cap" };
  }

  const lastNudge = [...recentNudges].sort((a, b) => b.at - a.at)[0];
  if (lastNudge) {
    if (lastNudge.status === "snoozed") {
      const actedAt = nudgeActedAt(lastNudge);
      if (actedAt !== null) {
        if (now - actedAt < NUDGE_SNOOZE_GAP_MINUTES * MS_PER_MINUTE) {
          return { send: false, reason: "too_soon" };
        }
      } else if (now - lastNudge.at < NUDGE_MIN_GAP_MINUTES * MS_PER_MINUTE) {
        return { send: false, reason: "too_soon" };
      }
    } else if (now - lastNudge.at < NUDGE_MIN_GAP_MINUTES * MS_PER_MINUTE) {
      return { send: false, reason: "too_soon" };
    }
  }

  const hasRecentFlow = recentNudges.some(
    (nudge) =>
      nudgeEpisodeKey(nudge) === episodeKey &&
      nudge.status === "flow" &&
      now - (nudgeActedAt(nudge) ?? nudge.at) <
        NUDGE_FLOW_WINDOW_MINUTES * MS_PER_MINUTE,
  );
  if (hasRecentFlow) {
    return { send: false, reason: "recent_flow" };
  }

  return { send: true };
}
