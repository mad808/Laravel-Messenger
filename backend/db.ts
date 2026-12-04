import session from 'express-session';
import pg from 'pg';

const { Pool } = pg;

let pool: pg.Pool | null = null;
let dbEnabled = false;

export function isDbEnabled(): boolean {
  return dbEnabled;
}

export async function initDatabase(): Promise<boolean> {
  const connType = (process.env.DB_CONNECTION || '').toLowerCase();
  const databaseUrl = process.env.DATABASE_URL;

  if (connType !== 'pgsql' && !databaseUrl) {
    return false;
  }

  const config: pg.PoolConfig = databaseUrl
    ? { connectionString: databaseUrl }
    : {
        host: process.env.DB_HOST || '127.0.0.1',
        port: Number(process.env.DB_PORT || 5432),
        database: process.env.DB_DATABASE || 'messenger_db',
        user: process.env.DB_USERNAME || 'messenger_user',
        password: process.env.DB_PASSWORD || '',
      };

  const candidate = new Pool({
    ...config,
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
  });

  await candidate.query('SELECT 1');

  await candidate.query(`
    CREATE TABLE IF NOT EXISTS fm_store_state (
      id INTEGER PRIMARY KEY,
      payload JSONB NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  await candidate.query(`
    CREATE TABLE IF NOT EXISTS fm_sessions (
      sid VARCHAR(255) PRIMARY KEY,
      sess JSONB NOT NULL,
      expire TIMESTAMPTZ NOT NULL
    );
  `);

  await candidate.query(`
    CREATE INDEX IF NOT EXISTS fm_sessions_expire_idx ON fm_sessions (expire);
  `);

  pool = candidate;
  dbEnabled = true;
  return true;
}

export async function loadStoreState(): Promise<Record<string, unknown> | null> {
  if (!pool || !dbEnabled) return null;
  const res = await pool.query<{ payload: Record<string, unknown> }>(
    'SELECT payload FROM fm_store_state WHERE id = $1',
    [1]
  );
  return res.rows[0]?.payload ?? null;
}

let writeQueue: Promise<void> = Promise.resolve();

export function saveStoreState(payload: Record<string, unknown>): Promise<void> {
  if (!pool || !dbEnabled) return Promise.resolve();
  const activePool = pool;
  writeQueue = writeQueue
    .then(async () => {
      await activePool.query(
        `INSERT INTO fm_store_state (id, payload, updated_at)
         VALUES ($1, $2::jsonb, NOW())
         ON CONFLICT (id) DO UPDATE SET payload = EXCLUDED.payload, updated_at = NOW()`,
        [1, JSON.stringify(payload)]
      );
    })
    .catch((err) => {
      console.error('[PostgreSQL Save Error]', err);
    });
  return writeQueue;
}

export async function closeDatabase(): Promise<void> {
  try {
    await writeQueue;
  } catch {
    // ignore
  }
  if (pool) {
    await pool.end();
    pool = null;
    dbEnabled = false;
  }
}

export class PgSessionStore extends session.Store {
  override get(sid: string, cb: (err?: unknown, session?: session.SessionData | null) => void): void {
    if (!pool || !dbEnabled) return cb(null, null);
    pool
      .query<{ sess: session.SessionData }>(
        'SELECT sess FROM fm_sessions WHERE sid = $1 AND expire > NOW()',
        [sid]
      )
      .then((res) => cb(null, res.rows[0]?.sess ?? null))
      .catch((err) => cb(err));
  }

  override set(sid: string, sess: session.SessionData, cb?: (err?: unknown) => void): void {
    if (!pool || !dbEnabled) {
      if (cb) cb();
      return;
    }
    const maxAge = sess.cookie?.maxAge ?? 7 * 24 * 3600_000;
    const expire = new Date(Date.now() + maxAge);
    pool
      .query(
        `INSERT INTO fm_sessions (sid, sess, expire)
         VALUES ($1, $2::jsonb, $3)
         ON CONFLICT (sid) DO UPDATE SET sess = EXCLUDED.sess, expire = EXCLUDED.expire`,
        [sid, JSON.stringify(sess), expire.toISOString()]
      )
      .then(() => cb && cb())
      .catch((err) => cb && cb(err));
  }

  override destroy(sid: string, cb?: (err?: unknown) => void): void {
    if (!pool || !dbEnabled) {
      if (cb) cb();
      return;
    }
    pool
      .query('DELETE FROM fm_sessions WHERE sid = $1', [sid])
      .then(() => cb && cb())
      .catch((err) => cb && cb(err));
  }

  override touch(sid: string, sess: session.SessionData, cb?: (err?: unknown) => void): void {
    if (!pool || !dbEnabled) {
      if (cb) cb();
      return;
    }
    const maxAge = sess.cookie?.maxAge ?? 7 * 24 * 3600_000;
    const expire = new Date(Date.now() + maxAge);
    pool
      .query('UPDATE fm_sessions SET expire = $2 WHERE sid = $1', [sid, expire.toISOString()])
      .then(() => cb && cb())
      .catch((err) => cb && cb(err));
  }
}
