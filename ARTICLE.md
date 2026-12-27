# Usage Metering on Postgres Without Double-Charging Retries

*Self-initiated sample. The SQL is plain Postgres and runs unchanged on
Neon; the tests execute it against PGlite (real Postgres compiled to
WASM) so every claim below is runnable without a cloud account. It is
not client work and was not run against a live Neon project.*

Usage-based billing has one unforgivable bug: charging twice for the
same work. It happens innocently. Your worker finishes a job, records
10 units, and the response is lost — a timeout, a deploy, a killed
container. The caller retries. If "record usage" is a plain `INSERT`,
the customer just paid 20 units for 10 units of work, and you find out
from a support ticket, not from your tests.

The fix is not a lock, a queue, or careful timing. It is letting the
database arbitrate: give every billable event a stable key, make that
key unique, and turn the retry into a no-op.

## The schema is the contract

```sql
CREATE TABLE usage_events (
  account_id  text        NOT NULL,
  event_key   text        NOT NULL,
  units       integer     NOT NULL CHECK (units > 0),
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, event_key)
);
```

Two decisions matter here. First, the primary key is composite:
`(account_id, event_key)`. Event keys only need to be unique per
account, so two customers can both have a `job-42` without colliding —
the tests prove this case explicitly. Second, `units` carries a
`CHECK (units > 0)`: negative or zero usage is a caller bug, and the
database is the last line of defense even if application validation is
bypassed.

The event key itself is the caller's responsibility, and this is where
most metering systems quietly break. The key must identify the *work*,
not the *attempt*: a job ID, an idempotency key from the original API
request, a deterministic hash of the input. If the caller generates a
fresh UUID per retry, no schema can save you — every retry looks like
new work, because as far as the database can tell, it is.

## Recording: insert, or learn it already happened

```sql
INSERT INTO usage_events (account_id, event_key, units)
VALUES ($1, $2, $3)
ON CONFLICT (account_id, event_key) DO NOTHING
RETURNING units;
```

`ON CONFLICT DO NOTHING` plus `RETURNING` gives you an atomic
test-and-set in one round trip. If a row comes back, you recorded the
event. If nothing comes back, the event already exists — a retry —
and you fetch the stored row to decide what that means:

- **Same units:** a genuine retry. Return `duplicate: true`, change
  nothing. The caller's retry loop can stop; the charge stands once.
- **Different units:** the same key now claims different work. That is
  never a retry; it is a bug in the caller (key reuse, a recomputed
  quantity, two code paths minting the same key). Reject loudly. The
  worst outcome in billing is not an error — it is a silently wrong
  number that reconciles with nothing.

Note what is *not* here: no `SELECT` before the `INSERT`. Check-then-
insert is the classic race — two concurrent retries both see "not
recorded yet", both insert, both charge. The test suite includes this
as a negative control: the naive version, run concurrently, produced
**2 rows for one event**, while the unique-key version under 20
concurrent retries produced exactly 1. That contrast is the whole
article in one assertion.

## Reading: totals and rollups are just queries

Because each event is stored once, billing reads need no dedupe logic:

```sql
SELECT COALESCE(SUM(units), 0) FROM usage_events WHERE account_id = $1;

SELECT date_trunc('month', created_at) AS month,
       SUM(units), COUNT(*)
  FROM usage_events WHERE account_id = $1
 GROUP BY 1 ORDER BY 1;
```

An index on `(account_id, created_at)` keeps both cheap as the table
grows. Keeping raw events (instead of only a running counter) also
buys you an audit trail: when a customer disputes a bill, you can list
the exact event keys that produced the number.

## What this does not prove

Honest limits, stated plainly. The tests run on PGlite — a real
Postgres engine, so constraint, conflict, and aggregation semantics
are genuine — but a single in-process instance. It does not prove
behavior across Neon's serverless driver, connection pooling, or
multi-region replicas; the SQL is standard and portable, but "runs on
Neon" is a claim about compatibility, not a load test. Concurrency in
the tests is interleaved calls on one connection; the unique-key
guarantee itself is enforced by Postgres under real parallel
connections too, but that specific topology is not what was measured
here. And nothing here solves key generation: if your callers cannot
produce a stable key per unit of work, fix that first — it is the
actual hard part, and it lives in your API contract, not your schema.

## The takeaway

Exactly-once billing is not a distributed-systems research project.
It is a composite primary key, one `ON CONFLICT` clause, a loud error
on key reuse with different amounts, and callers who key events by the
work instead of the attempt. Build that, test the retry and the race
as first-class cases — including a negative control that shows the
naive version failing — and the double-charge support ticket never
gets written.
