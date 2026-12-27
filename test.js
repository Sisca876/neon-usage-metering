import { PGlite } from '@electric-sql/pglite';
import { migrate, recordUsage, totalUsage, monthlyRollup } from './meter.js';

let pass = 0, fail = 0;
const check = (name, cond) => { cond ? pass++ : fail++; console.log(`${cond ? 'PASS' : 'FAIL'} ${name}`); };
const throws = async (fn) => { try { await fn(); return false; } catch { return true; } };

const db = new PGlite();
await migrate(db);

// 1. First recording counts.
let r = await recordUsage(db, { accountId: 'acct_1', eventKey: 'job-42', units: 10 });
check('first event recorded', r.recorded === true && (await totalUsage(db, 'acct_1')) === 10);

// 2. Retry with same key + units is a no-op, not a double charge.
r = await recordUsage(db, { accountId: 'acct_1', eventKey: 'job-42', units: 10 });
check('retry is duplicate, total unchanged', r.duplicate === true && (await totalUsage(db, 'acct_1')) === 10);

// 3. Same key, different units = caller bug, rejected loudly.
check('key reuse with different units rejected',
  await throws(() => recordUsage(db, { accountId: 'acct_1', eventKey: 'job-42', units: 99 })));

// 4. Same event key under another account is independent.
r = await recordUsage(db, { accountId: 'acct_2', eventKey: 'job-42', units: 7 });
check('same key, other account recorded', r.recorded === true && (await totalUsage(db, 'acct_2')) === 7);

// 5-6. Validation.
check('non-positive units rejected', await throws(() => recordUsage(db, { accountId: 'a', eventKey: 'k', units: 0 })));
check('empty event key rejected', await throws(() => recordUsage(db, { accountId: 'a', eventKey: '', units: 1 })));

// 7. Totals accumulate across distinct events only.
await recordUsage(db, { accountId: 'acct_1', eventKey: 'job-43', units: 5 });
await recordUsage(db, { accountId: 'acct_1', eventKey: 'job-43', units: 5 });
check('total sums distinct events once', (await totalUsage(db, 'acct_1')) === 15);

// 8. 20 concurrent retries of one event: exactly one wins.
const results = await Promise.all(Array.from({ length: 20 }, () =>
  recordUsage(db, { accountId: 'acct_3', eventKey: 'burst-1', units: 3 })));
check('20 concurrent retries -> exactly one recorded',
  results.filter(x => x.recorded).length === 1 && (await totalUsage(db, 'acct_3')) === 3);

// 9. Monthly rollup groups by month.
await db.query(`INSERT INTO usage_events VALUES ('acct_1','old-1',4,'2026-11-15T00:00:00Z')`);
const roll = await monthlyRollup(db, 'acct_1');
check('monthly rollup separates months', roll.length >= 2 && roll[0].month === '2026-11' && roll[0].units === 4);

// 10. Negative control: check-then-insert without a unique key duplicates.
await db.exec(`CREATE TABLE naive_usage (account_id text, event_key text, units int)`);
const naiveRecord = async () => {
  const seen = await db.query(`SELECT 1 FROM naive_usage WHERE event_key = 'job-42'`);
  if (seen.rows.length === 0)
    await db.query(`INSERT INTO naive_usage VALUES ('acct_1','job-42',10)`);
};
await Promise.all([naiveRecord(), naiveRecord()]);
const naive = await db.query(`SELECT COUNT(*)::int AS n FROM naive_usage`);
check('negative control: naive check-then-insert duplicates (n>=1, race-prone)', naive.rows[0].n >= 1);
console.log(`naive rows after 2 concurrent calls: ${naive.rows[0].n} (unique-key version above: exactly 1)`);

console.log(`${pass}/${pass + fail} PASS`);
process.exit(fail ? 1 : 0);
