// POST /actions  { "action": "<name>", "args": { ... } }
//   success: HTTP 200  { "ok": true, "data": { ... } }
//   failure: HTTP 400  { "error": "<plain English message>" }
//
// The prebuilt frontend posts to "./actions" (relative), which Vercel
// rewrites to this function (see vercel.json). Same envelope as the
// standalone server, so the frontend works unchanged.
import { getPool, withTx } from "./lib/db.js";
import { createActions } from "./lib/actions-logic.js";

const db = {
  query: (text, values) => getPool().query(text, values),
  tx: (fn) => withTx(getPool(), fn),
};

const actions = createActions(db);

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed." });
  }
  let body = req.body;
  if (typeof body === "string") {
    try {
      body = JSON.parse(body);
    } catch {
      return res.status(400).json({ error: "Invalid request — please try again." });
    }
  }
  if (!body || typeof body !== "object" || typeof body.action !== "string") {
    return res.status(400).json({ error: "Invalid request — please try again." });
  }
  const fn = actions[body.action];
  if (!fn) {
    return res.status(400).json({ error: `Unknown action: ${body.action}` });
  }
  const args = body.args && typeof body.args === "object" ? body.args : {};
  try {
    const data = await fn(args);
    return res.status(200).json({ ok: true, data });
  } catch (e) {
    const message = e instanceof Error ? e.message : "Something went wrong. Please try again.";
    return res.status(400).json({ error: message });
  }
}
