import {
  MINUTES_BACKFILL_DAYS,
  MS_PER_DAY,
  NIGHTS_BACKFILL_DAYS,
} from "../../shared/constants";
import type { ScopeGroup } from "../../shared/types";
import { scopeGroupsFromScopes } from "../auth/google";

export type ConnectionStatus =
  | "active"
  | "needs_reauth"
  | "not_linked"
  | "disconnected";

export interface ConnectionRow {
  user_id: string;
  rev: number;
  health_user_id: string | null;
  refresh_token_enc: string | null;
  access_token_enc: string | null;
  access_expires_at: number | null;
  scopes: string;
  status: ConnectionStatus;
  connected_at: number | null;
  updated_at: number;
}

export async function getConnection(
  db: D1Database,
  userId: string,
): Promise<ConnectionRow | null> {
  return db
    .prepare(
      "SELECT user_id, rev, health_user_id, refresh_token_enc, access_token_enc, access_expires_at, scopes, status, connected_at, updated_at FROM connections WHERE user_id = ?1",
    )
    .bind(userId)
    .first<ConnectionRow>();
}

export async function saveConnected(
  db: D1Database,
  input: {
    userId: string;
    healthUserId: string;
    refreshTokenEnc: string;
    accessTokenEnc: string;
    accessExpiresAt: number;
    scopes: string;
    now: number;
  },
): Promise<void> {
  const existing = await db
    .prepare("SELECT scopes FROM connections WHERE user_id = ?1")
    .bind(input.userId)
    .first<{ scopes: string }>();
  const oldGroups: Set<ScopeGroup> = existing
    ? scopeGroupsFromScopes(existing.scopes)
    : new Set();
  const newGroups = scopeGroupsFromScopes(input.scopes);
  const addsScopeGroup =
    existing === null ||
    [...newGroups].some((group) => !oldGroups.has(group));

  const connection = db
    .prepare(
      `INSERT INTO connections
        (user_id, rev, health_user_id, refresh_token_enc, access_token_enc, access_expires_at, scopes, status, connected_at, updated_at)
       VALUES (?1, 1, ?2, ?3, ?4, ?5, ?6, 'active', ?7, ?7)
       ON CONFLICT(user_id) DO UPDATE SET
         rev = connections.rev + 1,
         health_user_id = excluded.health_user_id,
         refresh_token_enc = excluded.refresh_token_enc,
         access_token_enc = excluded.access_token_enc,
         access_expires_at = excluded.access_expires_at,
         scopes = excluded.scopes,
         status = 'active',
         connected_at = excluded.connected_at,
         updated_at = excluded.updated_at`,
    )
    .bind(
      input.userId,
      input.healthUserId,
      input.refreshTokenEnc,
      input.accessTokenEnc,
      input.accessExpiresAt,
      input.scopes,
      input.now,
    );

  const resetParts = db
    .prepare(
      "UPDATE sync_parts SET due_at = ?2, fail_count = 0, last_error = NULL WHERE user_id = ?1",
    )
    .bind(input.userId, input.now);

  const statements = [connection, resetParts];

  if (addsScopeGroup) {
    statements.push(
      db
        .prepare(
          `INSERT INTO sync_parts (user_id, part, due_at, cursor, range_end)
           VALUES (?1, 'minutes_backfill', ?2, ?3, ?2)
           ON CONFLICT(user_id, part) DO UPDATE SET
             due_at = excluded.due_at,
             cursor = excluded.cursor,
             range_end = excluded.range_end,
             fail_count = 0,
             last_error = NULL,
             last_ok_at = NULL
           WHERE sync_parts.cursor IS NULL OR sync_parts.cursor >= sync_parts.range_end`,
        )
        .bind(
          input.userId,
          input.now,
          input.now - MINUTES_BACKFILL_DAYS * MS_PER_DAY,
        ),
      db
        .prepare(
          `INSERT INTO sync_parts (user_id, part, due_at, cursor, range_end)
           VALUES (?1, 'nights_backfill', ?2, ?3, ?2)
           ON CONFLICT(user_id, part) DO UPDATE SET
             due_at = excluded.due_at,
             cursor = excluded.cursor,
             range_end = excluded.range_end,
             fail_count = 0,
             last_error = NULL,
             last_ok_at = NULL
           WHERE sync_parts.cursor IS NULL OR sync_parts.cursor >= sync_parts.range_end`,
        )
        .bind(
          input.userId,
          input.now,
          input.now - NIGHTS_BACKFILL_DAYS * MS_PER_DAY,
        ),
    );
  }

  await db.batch(statements);
}

export async function markNotLinked(
  db: D1Database,
  input: { userId: string; now: number },
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO connections
        (user_id, rev, health_user_id, refresh_token_enc, access_token_enc, access_expires_at, scopes, status, connected_at, updated_at)
       VALUES (?1, 1, NULL, NULL, NULL, NULL, '', 'not_linked', NULL, ?2)
       ON CONFLICT(user_id) DO UPDATE SET
         rev = connections.rev + 1,
         refresh_token_enc = NULL,
         access_token_enc = NULL,
         access_expires_at = NULL,
         scopes = '',
         status = 'not_linked',
         connected_at = NULL,
         updated_at = excluded.updated_at`,
    )
    .bind(input.userId, input.now)
    .run();
}

export async function updateConnectionTokens(
  db: D1Database,
  input: {
    userId: string;
    rev: number;
    accessTokenEnc: string;
    accessExpiresAt: number;
    refreshTokenEnc: string;
    now: number;
  },
): Promise<boolean> {
  const result = await db
    .prepare(
      "UPDATE connections SET access_token_enc = ?3, access_expires_at = ?4, refresh_token_enc = ?5, updated_at = ?6 WHERE user_id = ?1 AND rev = ?2",
    )
    .bind(
      input.userId,
      input.rev,
      input.accessTokenEnc,
      input.accessExpiresAt,
      input.refreshTokenEnc,
      input.now,
    )
    .run();
  return (result.meta.changes ?? 0) > 0;
}

export async function markNeedsReauth(
  db: D1Database,
  input: { userId: string; rev: number; now: number },
): Promise<void> {
  await db
    .prepare(
      "UPDATE connections SET status = 'needs_reauth', updated_at = ?3 WHERE user_id = ?1 AND rev = ?2",
    )
    .bind(input.userId, input.rev, input.now)
    .run();
}

export async function disconnectConnection(
  db: D1Database,
  input: { userId: string; now: number },
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO connections (user_id, rev, status, updated_at)
       VALUES (?1, 1, 'disconnected', ?2)
       ON CONFLICT(user_id) DO UPDATE SET
         refresh_token_enc = NULL,
         access_token_enc = NULL,
         access_expires_at = NULL,
         status = 'disconnected',
         rev = connections.rev + 1,
         updated_at = excluded.updated_at`,
    )
    .bind(input.userId, input.now)
    .run();
}
