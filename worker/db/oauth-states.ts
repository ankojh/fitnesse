export type OAuthPurpose = "signin" | "connect";

export interface OAuthStateRow {
  state_hash: string;
  purpose: OAuthPurpose;
  verifier: string;
  nonce: string;
  session_hash: string | null;
  expires_at: number;
}

export async function insertOAuthState(
  db: D1Database,
  row: {
    stateHash: string;
    purpose: OAuthPurpose;
    verifier: string;
    nonce: string;
    sessionHash: string | null;
    expiresAt: number;
  },
): Promise<void> {
  await db
    .prepare(
      "INSERT INTO oauth_states (state_hash, purpose, verifier, nonce, session_hash, expires_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
    )
    .bind(
      row.stateHash,
      row.purpose,
      row.verifier,
      row.nonce,
      row.sessionHash,
      row.expiresAt,
    )
    .run();
}

export async function countUnexpiredStates(
  db: D1Database,
  now: number,
): Promise<number> {
  const row = await db
    .prepare("SELECT COUNT(*) AS n FROM oauth_states WHERE expires_at > ?1")
    .bind(now)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

export async function deleteExpiredStates(
  db: D1Database,
  now: number,
): Promise<void> {
  await db
    .prepare("DELETE FROM oauth_states WHERE expires_at <= ?1")
    .bind(now)
    .run();
}

export async function consumeOAuthState(
  db: D1Database,
  input: {
    stateHash: string;
    purpose: OAuthPurpose;
    sessionHash: string | null;
    now: number;
  },
): Promise<OAuthStateRow | null> {
  return db
    .prepare(
      "DELETE FROM oauth_states WHERE state_hash = ?1 AND purpose = ?2 AND expires_at > ?3 AND session_hash IS ?4 RETURNING *",
    )
    .bind(input.stateHash, input.purpose, input.now, input.sessionHash)
    .first<OAuthStateRow>();
}
