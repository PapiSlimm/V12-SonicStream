import { open, Database } from 'sqlite';
import pg from 'pg';
import { config } from './config.js';
import fs from 'fs';
import path from 'path';
import { snakeToCamel } from './utils/naming.js';
import { registry } from './services/ServiceRegistry.js';

// Money columns use Postgres NUMERIC for EXACT decimal storage (floats can't
// represent cents exactly). node-postgres returns NUMERIC (type OID 1700) as a
// STRING by default to avoid precision loss; this app treats money as JS numbers
// (dollars), so parse it back to a number. Any realistic monetary value stays
// well within JS safe-integer range, and storage + SQL aggregation stay exact in
// Postgres regardless. Set once at module load, before any query runs.
pg.types.setTypeParser(1700, (v: string | null) => (v === null ? null : parseFloat(v)));

let db: any = null;
let isPg = false;
let isConnected = false;

let dbReadyResolve: () => void;
export const dbReady = new Promise<void>((resolve) => {
  dbReadyResolve = resolve;
});

// Convert SQLite/MySQL parameter placeholder '?' into PostgreSQL dynamic sequential '$1, $2, ...' placeholders
function mapQueryPlaceholders(sql: string): string {
  let paramIndex = 1;
  return sql.replace(/\?/g, () => `$${paramIndex++}`);
}

// PG param coercion (2026-10-08): our schema uses INTEGER 0/1 flag columns
// (SQLite heritage), but node-postgres sends a JS boolean as the literal
// 'false'/'true', which PG rejects for integer columns
// ("invalid input syntax for type integer"). This broke /api/auth/register
// in production. Coerce booleans to 0/1 for every PG-bound parameter list.
function pgParams(params: any[]): any[] {
  return params.map(p => typeof p === 'boolean' ? (p ? 1 : 0) : p);
}

export async function initDB(): Promise<any> {
  if (isConnected && db) return db;
  
  const dbUrl = config.DATABASE_URL;
  
  if (dbUrl && (dbUrl.startsWith('postgres:') || dbUrl.startsWith('postgresql:'))) {
    isPg = true;
    // Log WHERE we're connecting (host only - never credentials) so silent
    // network blackholes are diagnosable from logs alone.
    let targetDesc = 'unparseable-url';
    try {
      const u = new URL(dbUrl);
      const sockHost = u.searchParams.get('host');
      targetDesc = sockHost ? `unix-socket ${sockHost}` : `tcp ${u.hostname}:${u.port || 5432}`;
    } catch {}
    console.log(`[DB] Connecting to PostgreSQL (${targetDesc})...`);
    const t0 = Date.now();

    // TLS: verify the server certificate when a CA is provided, so the database
    // connection can't be silently man-in-the-middled. Set DATABASE_CA_CERT to
    // the CA bundle (PEM contents, or a path to a .pem/.crt file — Render supplies
    // one for its managed Postgres). Local/socket/private-network targets use no
    // TLS. If no CA is configured for a REMOTE target we fall back to encrypted-
    // but-unverified and WARN, rather than hardening blindly and dropping a
    // working connection — set DATABASE_CA_CERT to close that gap.
    const isLocalTarget = dbUrl.includes('localhost') || dbUrl.includes('/cloudsql/') || /@10\./.test(dbUrl);
    let ssl: any = false;
    if (!isLocalTarget) {
      const caRaw = process.env.DATABASE_CA_CERT?.trim();
      let ca: string | undefined;
      if (caRaw) {
        try {
          ca = caRaw.includes('BEGIN CERTIFICATE') ? caRaw : fs.readFileSync(caRaw, 'utf8');
        } catch (e: any) {
          console.error(`[DB] DATABASE_CA_CERT is set but could not be read (${e?.message}); cannot verify TLS.`);
        }
      }
      if (ca) {
        ssl = { rejectUnauthorized: true, ca };
        console.log('[DB] TLS: verifying server certificate against DATABASE_CA_CERT.');
      } else {
        ssl = { rejectUnauthorized: false };
        console.warn('[DB] TLS WARNING: connecting ENCRYPTED but UNVERIFIED (rejectUnauthorized:false). Set DATABASE_CA_CERT to the database CA bundle to enable full certificate verification.');
      }
    }

    const pool = new pg.Pool({
      connectionString: dbUrl,
      ssl,
      max: 20,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 8000,
    });
    pool.on('error', (err) => console.error(`[DB] Pool background error: ${err.message}`));

    // Hard watchdog: whatever pg does internally, we will NOT hang silently.
    let client;
    try {
      client = await Promise.race([
        pool.connect(),
        new Promise((_, rej) => setTimeout(() => rej(new Error(`watchdog: no response from ${targetDesc} after 10s (network route/firewall suspect)`)), 10000)),
      ]) as pg.PoolClient;
      await client.query('SELECT 1');
      client.release();
    } catch (err: any) {
      console.error(`[DB] CONNECT FAILED after ${Date.now() - t0}ms -> ${targetDesc}`);
      console.error(`[DB] CAUSE: ${err?.message} (code: ${err?.code || 'none'})`);
      throw err;
    }

    db = pool;
    isConnected = true;
    console.log(`[DB] PostgreSQL connected successfully in ${Date.now() - t0}ms (${targetDesc})`);
    
    // Create tables if not exist
    await createTables();
    
    dbReadyResolve();
    registry.register('database', dbInterface);
    return db;
  }
  
  // SQLite (dev/local only). Loaded lazily so production containers - which use
  // Postgres and install with --ignore-scripts (no native sqlite3 binding built) -
  // never touch this module at startup. A top-level import here previously
  // crashed all three Cloud Run services before they could bind their port.
  console.log('[DB] Connecting to SQLite...');
  let sqlite3: any;
  try {
    sqlite3 = (await import('sqlite3')).default;
  } catch (err: any) {
    throw new Error(
      `SQLite driver unavailable (${err?.message}). This build is Postgres-only; ` +
      `set DATABASE_URL to a postgresql:// connection string.`
    );
  }
  const dbPath = dbUrl?.replace('sqlite:', '') || './sonicstream.db';
  
  // Ensure directory exists
  const dir = path.dirname(dbPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  
  db = await open({
    filename: dbPath,
    driver: sqlite3.Database,
    mode: sqlite3.OPEN_READWRITE | sqlite3.OPEN_CREATE,
  });
  
  // Enable foreign keys and set busy timeout (10 seconds)
  await db.exec('PRAGMA foreign_keys = ON;');
  await db.exec('PRAGMA busy_timeout = 10000;');
  
  isConnected = true;
  console.log('[DB] SQLite connected successfully');
  
  // Create tables
  await createTables();
  
  dbReadyResolve();
  registry.register('database', dbInterface);
  return db;
}

async function createTables(): Promise<void> {
  // ---- Schema-authority self-heal v2 (2026-07-28) -------------------------
  // db.ts's rival table blueprints are RETIRED. The MigrationService is the sole
  // schema authority. For each table the rival used to own: if it exists but
  // lacks its canonical marker column AND holds zero rows, drop it so the
  // canonical DDL (run via migrations) can rebuild it correctly. Non-empty
  // non-canonical tables are refused loudly - never dropped.
  // Boot-time schema self-heal can DROP tables on startup, so it is OFF by
  // default and runs ONLY when ENABLE_SCHEMA_SELFHEAL=1 is explicitly set — it
  // must never fire unattended. The MigrationService is the schema authority;
  // use this flag deliberately and briefly if a stale non-canonical table is
  // genuinely blocking a rebuild, then unset it.
  if (isPg && process.env.ENABLE_SCHEMA_SELFHEAL === '1') {
    console.warn('[DB] ENABLE_SCHEMA_SELFHEAL=1 — running boot-time schema self-heal (may DROP empty non-canonical tables).');
    const canonMarkers: Record<string, string> = {
      users: 'balance',
      tracks: 'owner_user_id',
      playlists: 'user_id',
      events: 'venue',
    };
    for (const [table, marker] of Object.entries(canonMarkers)) {
      try {
        const exists = await (db as any).query(
          "SELECT 1 FROM information_schema.tables WHERE table_name = $1", [table]
        );
        if (exists.rows.length === 0) continue;
        const hasMarker = await (db as any).query(
          "SELECT 1 FROM information_schema.columns WHERE table_name = $1 AND column_name = $2", [table, marker]
        );
        if (hasMarker.rows.length > 0) continue; // canonical already - leave it
        const cnt = await (db as any).query(`SELECT COUNT(*)::int AS c FROM ${table}`);
        if (cnt.rows[0].c === 0) {
          console.log(`[DB] SELF-HEAL v2: dropping empty non-canonical table "${table}" (missing marker "${marker}") - migrations will rebuild it canonically`);
          await (db as any).query(`DROP TABLE ${table} CASCADE`);
        } else {
          // Override: HEAL_FORCE_<TABLE>=1 authorizes dropping a non-empty
          // non-canonical table. Used once to clear failed-signup ghost rows
          // trapped in a hybrid-schema table so the canonical schema can rebuild.
          const forceKey = `HEAL_FORCE_${table.toUpperCase()}`;
          if (process.env[forceKey] === '1') {
            console.warn(`[DB] SELF-HEAL OVERRIDE (${forceKey}=1): dropping non-canonical "${table}" WITH ${cnt.rows[0].c} row(s) - rebuilding canonically`);
            await (db as any).query(`DROP TABLE ${table} CASCADE`);
          } else {
            console.error(`[DB] WARNING: non-canonical table "${table}" contains rows - refusing to drop. Set ${forceKey}=1 to force.`);
          }
        }
      } catch (e: any) {
        console.error(`[DB] Self-heal check failed for ${table}: ` + e.message);
      }
    }
  }

  try {
    // RETIRED (2026-07-28): db.ts's rival table blueprints are gone. The
    // MigrationService is the sole schema authority; server.ts runs it via
    // RUN_BOOTSTRAP=1 in production and always in development. The self-heal
    // above clears any empty non-canonical tables the old blueprints left.
    console.log('[DB] Schema deferred to MigrationService (sole authority); self-heal complete');
  } catch (err) {
    console.error('[DB] Error creating tables:', err);
    throw err;
  }
}

export async function closeDB(): Promise<void> {
  if (db) {
    try {
      if (isPg) {
        await db.end();
      } else {
        await db.close();
      }
      isConnected = false;
      console.log('[DB] Disconnected');
    } catch (err) {
      console.error('[DB] Error closing:', err);
    }
  }
}

// Support get() signature (as raw db getter) and get(sql, params) signature (query helper)
// Self-reconnect (2026-07-28): if any query finds the connection gone - whatever
// closed it (instance recycling, an errant shutdown path, a pool failure) - redial
// before failing. Concurrent callers share one reconnection attempt.
let reconnectPromise: Promise<any> | null = null;
async function ensureDB(): Promise<any> {
  if (db && isConnected) return db;
  if (!reconnectPromise) {
    console.warn('[DB] Connection missing at query time - attempting self-reconnect...');
    reconnectPromise = initDB()
      .then((d) => { console.log('[DB] Self-reconnect succeeded'); return d; })
      .finally(() => { reconnectPromise = null; });
  }
  return reconnectPromise;
}

export function get(): any;
export function get<T = any>(sql: string, params?: any[]): Promise<T | undefined>;
export function get<T = any>(sql?: string, params: any[] = []): any {
  if (sql === undefined) {
    if (!db || !isConnected) {
      throw new Error('Database not initialized. Call initDB() first.');
    }
    return db;
  }
  return getOne<T>(sql, params);
}

/**
 * Postgres has no implicit "last insert id": an INSERT without RETURNING yields no rows, so every
 * `run(INSERT ...).lastID` was null on Postgres (production) while it worked on SQLite (dev) — e.g.
 * POST /api/events created the row and then answered with an empty body. Append RETURNING * to plain
 * INSERTs so lastID is populated on both engines (works for any table; rows without `id` just give null).
 */
export function withReturning(pgSql: string): string {
  const trimmed = pgSql.replace(/;\s*$/, '');
  if (!/^\s*INSERT\s/i.test(trimmed) || /\bRETURNING\b/i.test(trimmed)) return pgSql;
  return `${trimmed} RETURNING *`;
}

export async function run(sql: string, params: any[] = []): Promise<any> {
  const dbInstance = await ensureDB();
  if (isPg) {
    const pgSql = withReturning(mapQueryPlaceholders(sql));
    const result = await dbInstance.query(pgSql, pgParams(params));
    return {
      lastID: result.rows?.[0]?.id || null,
      changes: result.rowCount || 0
    };
  }
  const result = await dbInstance.run(sql, params);
  return {
    lastID: result?.lastID ?? null,
    changes: result?.changes ?? 0
  };
}

export async function getOne<T = any>(sql: string, params: any[] = []): Promise<T | undefined> {
  const dbInstance = await ensureDB();
  if (isPg) {
    const pgSql = mapQueryPlaceholders(sql);
    const result = await dbInstance.query(pgSql, pgParams(params));
    return snakeToCamel(result.rows[0]) as T | undefined;
  }
  const result = await dbInstance.get(sql, params);
  return snakeToCamel(result) as T | undefined;
}

export async function getAll<T = any>(sql: string, params: any[] = []): Promise<T[]> {
  const dbInstance = await ensureDB();
  if (isPg) {
    const pgSql = mapQueryPlaceholders(sql);
    const result = await dbInstance.query(pgSql, pgParams(params));
    return snakeToCamel(result.rows) as T[];
  }
  const result = await dbInstance.all(sql, params);
  return snakeToCamel(result) as T[];
}

export function isPostgresDB(): boolean {
  return isPg;
}

// ── Cross-dialect SQL expression helpers ────────────────────────────────────
// SQLite date/time functions — datetime('now', ...), julianday(), strftime() —
// are NOT valid on Postgres and threw at runtime on every production query that
// used them. These emit the correct expression for the engine actually in use.
// Pass ONLY constant, code-authored interval/format literals here (never user
// input): the returned string is spliced directly into SQL.
export function sqlNow(): string {
  return isPg ? 'NOW()' : `datetime('now')`;
}
/** A timestamp `interval` in the PAST, e.g. '7 days', '30 days', '1 hour'. */
export function sqlSince(interval: string): string {
  return isPg ? `(NOW() - INTERVAL '${interval}')` : `datetime('now', '-${interval}')`;
}
/** Age of a timestamp column/expression in DAYS (float). */
export function sqlAgeDays(col: string): string {
  return isPg ? `(EXTRACT(EPOCH FROM (NOW() - ${col})) / 86400.0)` : `(julianday('now') - julianday(${col}))`;
}
/** Age of a timestamp column/expression in HOURS (float). */
export function sqlAgeHours(col: string): string {
  return isPg ? `(EXTRACT(EPOCH FROM (NOW() - ${col})) / 3600.0)` : `((julianday('now') - julianday(${col})) * 24)`;
}
/** Group key 'YYYY-MM' from a timestamp column/expression. */
export function sqlYearMonth(col: string): string {
  return isPg ? `to_char(${col}, 'YYYY-MM')` : `strftime('%Y-%m', ${col})`;
}

// ── Compatibility Wrappers & Exports ──────────────────────────────────────────
export const getDB = () => db;
export const isMySQL = () => false;
export const isPostgres = () => isPg;

export async function all<T = any>(sql: string, params: any[] = []): Promise<T[]> {
  return getAll<T>(sql, params);
}

export async function exec(sql: string): Promise<any> {
  const dbInstance = await ensureDB();
  if (isPg) {
    return dbInstance.query(sql);
  }
  return dbInstance.exec(sql);
}

export async function transaction<T>(callback: (tx: any) => Promise<T>, isolatedSQLite = false): Promise<T> {
  const dbInstance = await ensureDB();

  if (isPg) {
    const pool = dbInstance as pg.Pool;
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const tx = {
        exec: async (sql: string) => {
          const pgSql = mapQueryPlaceholders(sql);
          return client.query(pgSql);
        },
        get: async <U>(sql: string, params: any[] = []): Promise<U | undefined> => {
          const pgSql = mapQueryPlaceholders(sql);
          const r = await client.query(pgSql, pgParams(params));
          return snakeToCamel(r.rows[0]) as U | undefined;
        },
        all: async <U>(sql: string, params: any[] = []): Promise<U[]> => {
          const pgSql = mapQueryPlaceholders(sql);
          const r = await client.query(pgSql, pgParams(params));
          return snakeToCamel(r.rows) as U[];
        },
        run: async (sql: string, params: any[] = []) => {
          const pgSql = withReturning(mapQueryPlaceholders(sql));
          const r = await client.query(pgSql, pgParams(params));
          return {
            lastID: r.rows?.[0]?.id || null,
            changes: r.rowCount || 0
          };
        }
      };
      const result = await callback(tx);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  // Site Studio opts into a private SQLite file connection so unrelated
  // queries and concurrent transactions cannot join or roll back its writes.
  let sqliteConnection = dbInstance;
  if (isolatedSQLite) {
    const databases = await dbInstance.all('PRAGMA database_list');
    const filename = databases.find((entry: any) => entry.name === 'main')?.file;
    if (!filename) throw new Error('Isolated site transactions require a file-backed SQLite database');
    const driver = (await import('sqlite3')).default;
    sqliteConnection = await open({ filename, driver: driver.Database, mode: driver.OPEN_READWRITE });
    try {
      await sqliteConnection.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 10000;');
    } catch (error) {
      await sqliteConnection.close();
      throw error;
    }
  }
  let began = false;
  try {
    await sqliteConnection.exec(isolatedSQLite ? 'BEGIN IMMEDIATE TRANSACTION' : 'BEGIN DEFERRED TRANSACTION');
    began = true;
    const tx = {
      exec: async (sql: string) => {
        return sqliteConnection.exec(sql);
      },
      get: async <U>(sql: string, params: any[] = []): Promise<U | undefined> => {
        const r = await sqliteConnection.get(sql, params);
        return snakeToCamel(r);
      },
      all: async <U>(sql: string, params: any[] = []): Promise<U[]> => {
        const r = await sqliteConnection.all(sql, params);
        return snakeToCamel(r);
      },
      run: async (sql: string, params: any[] = []) => {
        const r = await sqliteConnection.run(sql, params);
        return {
          lastID: r?.lastID ?? null,
          changes: r?.changes ?? 0
        };
      }
    };
    const result = await callback(tx);
    await sqliteConnection.exec('COMMIT');
    return result;
  } catch (err) {
    if (began) await sqliteConnection.exec('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    if (isolatedSQLite) await sqliteConnection.close();
  }
}

const dbInterface = {
  initDB,
  closeDB,
  get,
  run,
  getOne,
  getAll,
  isPostgresDB,
  // compatibility
  getDB,
  isMySQL,
  isPostgres,
  all,
  exec,
  transaction
};

export { dbInterface as db };
export default dbInterface;
