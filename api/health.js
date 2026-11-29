// GET /health -> { "ok": true, "time": "<ISO>" }
// Used by Vercel / uptime checks. Deliberately does NOT touch the
// database, so a database outage still answers "the function is up".
export default function handler(req, res) {
  if (req.method !== "GET" && req.method !== "HEAD") {
    return res.status(405).json({ error: "Method not allowed." });
  }
  return res.status(200).json({ ok: true, time: new Date().toISOString() });
}
