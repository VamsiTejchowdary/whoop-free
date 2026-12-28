// WhoopFree read endpoint for Muse dashboard.
// GET /api/metrics?code=<sync-code>&days=30
// Server env (Vercel, never in repo): SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY
// (preferred) or SUPABASE_ANON_KEY. Sync code is SHA-256 hashed server-side and
// matched against daily_metrics.sync_code_hash — code itself is never stored.
const crypto = require("crypto");
module.exports = async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Cache-Control", "no-store");
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY;
  if (!url || !key) return res.status(501).json({ error: "cloud_not_configured",
    setup: "Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY (or SUPABASE_ANON_KEY) in Vercel env, run supabase/schema.sql, save sync settings in app." });
  const code = (req.query && req.query.code) || "";
  if (!code || code.length < 12) return res.status(400).json({ error: "sync_code_required_min_12_chars" });
  const days = Math.min(365, Math.max(1, parseInt(req.query.days || "30", 10) || 30));
  const since = new Date(Date.now() - days * 864e5).toISOString().slice(0, 10);
  const hash = crypto.createHash("sha256").update(code).digest("hex");
  const q = `${url.replace(/\/$/, "")}/rest/v1/daily_metrics?select=metric_date,device,recovery,hrv_rmssd_ms,resting_hr,strain,sleep_performance,sleep_hours,sleep_need,sleep_stages,respiratory_rate,spo2,skin_temp_c,steps,journal,payload,updated_at&sync_code_hash=eq.${hash}&metric_date=gte.${since}&order=metric_date.desc`;
  try {
    const r = await fetch(q, { headers: { apikey: key, Authorization: `Bearer ${key}`, "x-sync-hash": hash } });
    const body = await r.json().catch(() => []);
    if (!r.ok) return res.status(502).json({ error: "supabase_error", status: r.status, detail: body && body.message });
    return res.status(200).json({ days, count: body.length, latest: body[0] || null, metrics: body });
  } catch (e) { return res.status(502).json({ error: "fetch_failed", detail: String(e.message || e) }); }
};
