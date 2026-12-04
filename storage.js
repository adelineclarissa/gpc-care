import { DatabaseSync } from 'node:sqlite';

export async function openStorage(production, initialState) {
  const filename = process.env.CRM_DB || (production ? 'churchcare.sqlite' : 'demo.sqlite');
  const initial = JSON.stringify(initialState);
  if (!process.env.CRM_PGHOST) {
    const db = new DatabaseSync(filename);
    db.exec('CREATE TABLE IF NOT EXISTS app_mode (id INTEGER PRIMARY KEY, production INTEGER NOT NULL)');
    db.prepare('INSERT OR IGNORE INTO app_mode VALUES (1,?)').run(Number(production));
    checkMode(db.prepare('SELECT production FROM app_mode WHERE id=1').get(), production);
    db.exec('PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS data (id INTEGER PRIMARY KEY, version INTEGER NOT NULL, state TEXT NOT NULL); CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, user TEXT NOT NULL, expires INTEGER NOT NULL)');
    db.prepare('INSERT OR IGNORE INTO data VALUES (1,0,?)').run(initial);
    return {
      read: () => db.prepare('SELECT version,state FROM data WHERE id=1').get(),
      write: (state, version) => db.prepare('UPDATE data SET state=?,version=version+1 WHERE id=1 AND version=?').run(JSON.stringify(state), version).changes,
      session: (token, now) => db.prepare('SELECT user FROM sessions WHERE token=? AND expires>?').get(token, now),
      saveSession: (token, user, now, expires) => {
        db.prepare('DELETE FROM sessions WHERE expires<=?').run(now);
        db.prepare('INSERT INTO sessions VALUES (?,?,?)').run(token, user, expires);
      },
      deleteSession: token => db.prepare('DELETE FROM sessions WHERE token=?').run(token),
    };
  }

  const { default: pg } = await import('pg');
  const pool = new pg.Pool({
    host: process.env.CRM_PGHOST,
    database: process.env.CRM_PGDATABASE,
    user: process.env.CRM_PGUSER,
    password: process.env.CRM_PGPASSWORD,
    connectionTimeoutMillis: 5000,
    options: production ? '-c search_path=gpc_production' : undefined,
  });
  pool.on('error', error => console.error('PostgreSQL idle connection error:', error.message));
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(481622019)');
    if (production) await client.query('CREATE SCHEMA IF NOT EXISTS gpc_production');
    await client.query(`
      CREATE TABLE IF NOT EXISTS gpc_app_mode (id INTEGER PRIMARY KEY, production INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS gpc_data (id INTEGER PRIMARY KEY, version INTEGER NOT NULL, state TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS gpc_sessions (token TEXT PRIMARY KEY, user_id TEXT NOT NULL, expires BIGINT NOT NULL)
    `);
    await client.query('INSERT INTO gpc_app_mode VALUES (1,$1) ON CONFLICT DO NOTHING', [Number(production)]);
    checkMode((await client.query('SELECT production FROM gpc_app_mode WHERE id=1')).rows[0], production);
    if (production) {
      await client.query(`CREATE TABLE IF NOT EXISTS gpc_users (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE,
        role TEXT NOT NULL CHECK (role IN ('Admin','Elder','Staff')),
        password_hash TEXT NOT NULL
      )`);
      await client.query('CREATE TABLE IF NOT EXISTS gpc_passwords (user_id TEXT PRIMARY KEY, credential TEXT NOT NULL)');
      await client.query('INSERT INTO gpc_data VALUES (1,0,$1) ON CONFLICT DO NOTHING', [initial]);
    } else if (!(await client.query('SELECT 1 FROM gpc_data WHERE id=1')).rowCount) {
      // Import once, during cutover. The source stays available for rollback.
      const source = new DatabaseSync(filename, { readOnly: true });
      try {
        checkMode(source.prepare('SELECT production FROM app_mode WHERE id=1').get(), production);
        const { version, state } = source.prepare('SELECT version,state FROM data WHERE id=1').get();
        await client.query('INSERT INTO gpc_data VALUES (1,$1,$2)', [version, state]);
        const sessions = source.prepare('SELECT token,user,expires FROM sessions WHERE expires>?').all(Date.now());
        for (const { token, user, expires } of sessions) {
          await client.query('INSERT INTO gpc_sessions VALUES ($1,$2,$3)', [token, user, expires]);
        }
        console.log('Imported SQLite state at version', version, 'and', sessions.length, 'active sessions');
      } finally {
        source.close();
      }
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }

  async function withCredentials(user, expected, operation) {
    const connection = await pool.connect();
    try {
      await connection.query('BEGIN');
      await connection.query('SELECT pg_advisory_xact_lock(481622020,hashtext($1))', [user]);
      const row = (await connection.query('SELECT credential FROM gpc_passwords WHERE user_id=$1', [user])).rows[0];
      const matches = (row?.credential ?? null) === expected;
      if (matches) await operation(connection);
      await connection.query('COMMIT');
      return matches;
    } catch (error) {
      await connection.query('ROLLBACK');
      throw error;
    } finally {
      connection.release();
    }
  }

  return {
    listPasswords: production ? async () => new Map((await pool.query(
      'SELECT user_id,credential FROM gpc_passwords'
    )).rows.map(row => [row.user_id,row.credential])) : undefined,
    changePassword: production ? (user, expected, credential) => withCredentials(user, expected, async connection => {
      await connection.query('INSERT INTO gpc_passwords VALUES ($1,$2) ON CONFLICT (user_id) DO UPDATE SET credential=excluded.credential', [user,credential]);
      await connection.query('DELETE FROM gpc_sessions WHERE user_id=$1', [user]);
    }) : undefined,
    listUsers: production ? async () => (await pool.query(
      'SELECT id,name,email,role,password_hash AS "passwordHash" FROM gpc_users ORDER BY name,id'
    )).rows : undefined,
    createUser: production ? async ({id,name,email,role,passwordHash}) => (await pool.query(
      'INSERT INTO gpc_users (id,name,email,role,password_hash) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (email) DO NOTHING',
      [id,name,email,role,passwordHash]
    )).rowCount : undefined,
    read: async () => (await pool.query('SELECT version,state FROM gpc_data WHERE id=1')).rows[0],
    write: async (state, version) => (await pool.query('UPDATE gpc_data SET state=$1,version=version+1 WHERE id=1 AND version=$2', [JSON.stringify(state), version])).rowCount,
    session: async (token, now) => (await pool.query('SELECT user_id AS "user" FROM gpc_sessions WHERE token=$1 AND expires>$2', [token, now])).rows[0],
    saveSession: async (token, user, now, expires, expected) => {
      const save = async connection => {
        await connection.query('DELETE FROM gpc_sessions WHERE expires<=$1', [now]);
        await connection.query('INSERT INTO gpc_sessions VALUES ($1,$2,$3)', [token,user,expires]);
      };
      if (production) return withCredentials(user, expected, save);
      await save(pool);
      return true;
    },
    deleteSession: token => pool.query('DELETE FROM gpc_sessions WHERE token=$1', [token]),
  };
}

function checkMode(row, production) {
  if (row?.production !== Number(production)) throw Error('Use separate databases for demo and production.');
}
