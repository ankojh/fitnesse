import { DEFAULT_SETTINGS } from "../../shared/constants";
import type { Settings } from "../../shared/types";

function mergeDefaults(value: unknown): Settings {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return { ...DEFAULT_SETTINGS };
  }
  return { ...DEFAULT_SETTINGS, ...(value as Partial<Settings>) };
}

export function parseSettingsJson(json: string | null | undefined): Settings {
  if (!json) return { ...DEFAULT_SETTINGS };
  try {
    return mergeDefaults(JSON.parse(json) as unknown);
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export async function getSettings(
  db: D1Database,
  userId: string,
): Promise<Settings> {
  const row = await db
    .prepare("SELECT json FROM settings WHERE user_id = ?1")
    .bind(userId)
    .first<{ json: string }>();
  return parseSettingsJson(row?.json);
}

export async function saveSettings(
  db: D1Database,
  userId: string,
  settings: Settings,
): Promise<void> {
  await db
    .prepare(
      "INSERT INTO settings (user_id, json, updated_at) VALUES (?1, ?2, ?3) ON CONFLICT(user_id) DO UPDATE SET json = excluded.json, updated_at = excluded.updated_at",
    )
    .bind(userId, JSON.stringify(settings), Date.now())
    .run();
}
