export interface SessionRowWithUser {
  id_hash: string;
  user_id: string;
  expires_at: number;
  email: string | null;
}

export async function insertSession(
  db: D1Database,
  row: {
    idHash: string;
    userId: string;
    createdAt: number;
    expiresAt: number;
  },
): Promise<void> {
  await db
    .prepare(
      "INSERT INTO sessions (id_hash, user_id, created_at, expires_at) VALUES (?1, ?2, ?3, ?4)",
    )
    .bind(row.idHash, row.userId, row.createdAt, row.expiresAt)
    .run();
}

export async function findSession(
  db: D1Database,
  idHash: string,
): Promise<SessionRowWithUser | null> {
  return db
    .prepare(
      "SELECT s.id_hash, s.user_id, s.expires_at, u.email FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id_hash = ?1",
    )
    .bind(idHash)
    .first<SessionRowWithUser>();
}

export async function deleteSessionByIdHash(
  db: D1Database,
  idHash: string,
): Promise<void> {
  await db
    .prepare("DELETE FROM sessions WHERE id_hash = ?1")
    .bind(idHash)
    .run();
}

export async function deleteSessionsForUser(
  db: D1Database,
  userId: string,
): Promise<void> {
  await db
    .prepare("DELETE FROM sessions WHERE user_id = ?1")
    .bind(userId)
    .run();
}

export async function deleteExpiredSessions(
  db: D1Database,
  now: number,
): Promise<void> {
  await db
    .prepare("DELETE FROM sessions WHERE expires_at <= ?1")
    .bind(now)
    .run();
}
