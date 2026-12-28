// Public config for browser cloud sync when Vercel env is set.
// Only SUPABASE_URL + anon key are exposed (anon key is public-ish; rows are
// gated by secret sync-code hash in RLS). Service-role key is NEVER returned.
module.exports = (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const url = process.env.SUPABASE_URL || null;
  const anonKey = process.env.SUPABASE_ANON_KEY || null;
  return res.status(200).json({ configured: Boolean(url && anonKey), supabaseUrl: url, anonKey });
};
