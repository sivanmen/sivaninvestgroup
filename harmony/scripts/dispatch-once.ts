// One dispatch pass from cron (scheduler=local only). Safe alongside the in-process scheduler: dispatchOnce()
// takes the scheduler lease in the `locks` table, so two runners never claim at the same time.
import { settings } from '../src/config.ts';
import { pool } from '../src/lib/db.ts';
import { dispatchOnce } from '../src/jobs/worker.ts';
import { dispatchEnabled } from '../src/routes/internal.ts';
if (settings.scheduler === 'local' && (await dispatchEnabled())) {
  const r = await dispatchOnce();
  if (r.claimed) console.log(JSON.stringify({ dispatch: r }));
}
await pool.end();
