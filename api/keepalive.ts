/**
 * Daily Vercel Cron target (see vercel.json) whose only job is to make real
 * database activity on the Supabase project so a free-tier project never looks
 * inactive enough to get paused. A plain read wasn't enough — Supabase paused-
 * project warnings arrived even with a daily SELECT — so this *writes*: it
 * upserts a small heartbeat row into app_data.
 *
 * The heartbeat is a second row (id "heartbeat"), not the app's data row
 * (id "main"): api/data.ts only ever reads and writes "main", so this can
 * never touch the user's data or the updated_at the cloud-sync reconciliation
 * compares. Nothing from the database is returned.
 *
 * Vercel sends `Authorization: Bearer $CRON_SECRET` automatically when that
 * env var is set; if it is, require it, otherwise the endpoint is harmless
 * enough to leave open.
 */
export default async function handler(req: any, res: any) {
  const cronSecret = process.env.CRON_SECRET;
  if (cronSecret && req.headers.authorization !== `Bearer ${cronSecret}`) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }

  const key = process.env.SUPABASE_SECRET_KEY as string;
  const now = new Date().toISOString();
  const resp = await fetch(`${process.env.SUPABASE_URL}/rest/v1/app_data`, {
    method: "POST",
    headers: {
      apikey: key,
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json",
      Prefer: "resolution=merge-duplicates",
    },
    body: JSON.stringify([{ id: "heartbeat", data: { lastPing: now }, updated_at: now }]),
  });
  if (!resp.ok) {
    // Shows up in Vercel's function logs, which is where a failed run gets diagnosed.
    console.error("keepalive: Supabase rejected the heartbeat write", resp.status, await resp.text());
    res.status(502).json({ error: "Upstream error" });
    return;
  }
  res.status(200).json({ ok: true });
}
