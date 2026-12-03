export const config = { maxDuration: 15 };

const SUPABASE_URL = process.env.SUPABASE_URL || "https://fmkmrrqseijcgcawqzoj.supabase.co";
const SUPABASE_KEY = process.env.SUPABASE_ANON_KEY || "sb_publishable__fM5rGKVNvICUJCoAJL6Jg_xZHtp9ES";
const TABLE = "viva_reports";
const MAX_MESSAGE = 8000;
const MAX_CONTEXT = 24000;
const MAX_BODY = 65536;
const KINDS = new Set(["chat", "photo", "meal", "other"]);
const CONTEXT_KEYS = [
  "app",
  "createdAt",
  "screen",
  "answer",
  "conversation",
  "profile",
  "targets",
  "today",
  "userAgent",
  "url"
];

function json(res, status, body) {
  res.status(status);
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.send(JSON.stringify(body));
}

function readBody(req) {
  if (req.body && typeof req.body === "object") return req.body;
  if (typeof req.body === "string") {
    try { return JSON.parse(req.body); } catch { return null; }
  }
  return null;
}

function clip(value, max) {
  return String(value || "").slice(0, max);
}

function plainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function contextFrom(body) {
  const source = plainObject(body.context) ? body.context : body;
  const context = {};
  for (const key of CONTEXT_KEYS) {
    if (Object.prototype.hasOwnProperty.call(source, key)) context[key] = source[key];
  }
  return context;
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    json(res, 405, { error: "method_not_allowed" });
    return;
  }

  const token = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  if (!token) {
    json(res, 401, { error: "unauthorized" });
    return;
  }

  const userRes = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
    headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${token}` }
  }).catch(() => null);
  if (!userRes || !userRes.ok) {
    json(res, 401, { error: "unauthorized" });
    return;
  }
  const user = await userRes.json().catch(() => null);
  if (!user?.id) {
    json(res, 401, { error: "unauthorized" });
    return;
  }

  const declaredSize = Number(req.headers?.["content-length"] || 0);
  if (Number.isFinite(declaredSize) && declaredSize > MAX_BODY) {
    json(res, 413, { error: "payload_too_large" });
    return;
  }

  const body = readBody(req);
  if (!plainObject(body)) {
    json(res, 400, { error: "invalid_body" });
    return;
  }

  const bodySize = JSON.stringify(body).length;
  if (bodySize > MAX_BODY) {
    json(res, 413, { error: "payload_too_large" });
    return;
  }

  if (body.context !== undefined && !plainObject(body.context)) {
    json(res, 400, { error: "invalid_context" });
    return;
  }

  const kind = clip(body.kind || "chat", 40).trim().toLowerCase();
  if (!KINDS.has(kind)) {
    json(res, 400, { error: "invalid_kind" });
    return;
  }

  const message = typeof body.question === "string" ? body.question : "";
  if (message.length > MAX_MESSAGE) {
    json(res, 413, { error: "message_too_large" });
    return;
  }

  const context = contextFrom(body);
  const contextSize = JSON.stringify(context).length;
  if (contextSize > MAX_CONTEXT) {
    json(res, 413, { error: "context_too_large" });
    return;
  }

  const report = {
    user_id: user.id,
    app_version: clip(body.version, 40),
    kind,
    message,
    context
  };

  const insert = await fetch(`${SUPABASE_URL}/rest/v1/${TABLE}`, {
    method: "POST",
    headers: {
      apikey: SUPABASE_KEY,
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      Prefer: "return=minimal"
    },
    body: JSON.stringify(report)
  }).catch(() => null);

  if (!insert || !insert.ok) {
    console.error(JSON.stringify({
      event: "viva_report_not_stored",
      status: insert?.status || 0,
      kind,
      size: bodySize
    }));
    json(res, 202, { ok: true, stored: false });
    return;
  }

  json(res, 200, { ok: true, stored: true });
}
