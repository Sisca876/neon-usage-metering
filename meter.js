// Usage metering on Postgres (Neon-ready): exactly-once billing events.
// The unique primary key is the arbiter; ON CONFLICT turns a retry into
// a no-op instead of a double charge. Runs on any Postgres — the tests
// use PGlite (real Postgres compiled to WASM), production would use a
// Neon connection string with the same SQL.

export async function migrate(db) {
  await db.exec(`
    CREATE TABLE IF NOT EXISTS usage_events (
      account_id  text        NOT NULL,
      event_key   text        NOT NULL,
      units       integer     NOT NULL CHECK (units > 0),
      created_at  timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (account_id, event_key)
    );
    CREATE INDEX IF NOT EXISTS usage_events_account_time
      ON usage_events (account_id, created_at);
  `);
}

function validate({ accountId, eventKey, units }) {
  if (!accountId || typeof accountId !== 'string') throw new Error('accountId required');
  if (!eventKey || typeof eventKey !== 'string' || eventKey.length > 200)
    throw new Error('eventKey required (max 200 chars)');
  if (!Number.isInteger(units) || units <= 0) throw new Error('units must be a positive integer');
}

// Record one usage event exactly once. A retry with the same
// (accountId, eventKey) and the same units returns duplicate:true and
// changes nothing. The same key with different units is a caller bug
// and is rejected loudly instead of silently miscounting.
export async function recordUsage(db, input) {
  validate(input);
  const { accountId, eventKey, units } = input;
  const inserted = await db.query(
    `INSERT INTO usage_events (account_id, event_key, units)
     VALUES ($1, $2, $3)
     ON CONFLICT (account_id, event_key) DO NOTHING
     RETURNING units`,
    [accountId, eventKey, units],
  );
  if (inserted.rows.length === 1) return { recorded: true, duplicate: false, units };
  const existing = await db.query(
    `SELECT units FROM usage_events WHERE account_id = $1 AND event_key = $2`,
    [accountId, eventKey],
  );
  const prior = existing.rows[0].units;
  if (prior !== units)
    throw new Error(`event_key reuse with different units: was ${prior}, got ${units}`);
  return { recorded: false, duplicate: true, units: prior };
}

export async function totalUsage(db, accountId) {
  const r = await db.query(
    `SELECT COALESCE(SUM(units), 0)::int AS total FROM usage_events WHERE account_id = $1`,
    [accountId],
  );
  return r.rows[0].total;
}

export async function monthlyRollup(db, accountId) {
  const r = await db.query(
    `SELECT to_char(date_trunc('month', created_at), 'YYYY-MM') AS month,
            SUM(units)::int AS units, COUNT(*)::int AS events
       FROM usage_events WHERE account_id = $1
      GROUP BY 1 ORDER BY 1`,
    [accountId],
  );
  return r.rows;
}
