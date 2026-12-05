import { createHmac } from "node:crypto";
import { isIP } from "node:net";

export const config = { maxDuration: 15 };

const SUPABASE_URL = process.env.SUPABASE_URL || "https://fmkmrrqseijcgcawqzoj.supabase.co";
const SUPABASE_KEY = process.env.SUPABASE_ANON_KEY || "sb_publishable__fM5rGKVNvICUJCoAJL6Jg_xZHtp9ES";
const SUPABASE_SERVICE_KEY = String(process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim();
const IP_HASH_SECRET = String(process.env.REPORT_IP_HASH_SECRET || SUPABASE_SERVICE_KEY).trim();
const ON_VERCEL = process.env.VERCEL === "1";
const REQUIRE_IP = ON_VERCEL && process.env.VERCEL_ENV !== "preview" && process.env.VERCEL_ENV !== "development";
const TABLE = "viva_reports";
const MAX_MESSAGE = 8000;
const MAX_CONTEXT = 24000;
const MAX_BODY = 65536;
const MAX_DEPTH = 4;
const MAX_ARRAY = 20;
const KINDS = new Set(["chat", "photo", "meal", "other"]);

const EMAIL_RE = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi;
const JWT_RE = /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g;
const BEARER_RE = /\bBearer\s+[A-Za-z0-9._~+/-]{8,}=*/gi;
const KEY_RE = /\b(?:sk|pk|rk|ghp|github_pat|xox[baprs])[-_][A-Za-z0-9_-]{8,}\b/g;
const CPF_RE = /\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b/g;
const PHONE_RE = /\b(?:\+?55\s?)?\(?\d{2}\)?\s?9?\d{4}[- ]?\d{4}\b/g;

const CONTEXT_SCHEMA = {
  app: { type: "string", max: 40 },
  createdAt: { type: "string", max: 40 },
  screen: { type: "string", max: 40 },
  answer: { type: "string", max: 4000 },
  profile: {
    type: "object",
    fields: {
      age: { type: "number" },
      goal: { type: "string", max: 20 },
      aiEnabled: { type: "boolean" }
    }
  },
  today: {
    type: "object",
    fields: {
      totals: {
        type: "object",
        fields: {
          kcal: { type: "number" },
          protein: { type: "number" },
          carbs: { type: "number" },
          fat: { type: "number" }
        }
      },
      meals: [{
        type: "object",
        fields: {
          label: { type: "string", max: 40 },
          itemCount: { type: "number" }
        }
      }]
    }
  },
  userAgent: { type: "string", max: 300 },
  url: { type: "url", max: 500 }
};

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

function plainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function sanitizeString(value, max) {
  return String(value || "")
    .replace(EMAIL_RE, "[email]")
    .replace(JWT_RE, "[token]")
    .replace(BEARER_RE, "Bearer [token]")
    .replace(KEY_RE, "[key]")
    .replace(CPF_RE, "[cpf]")
    .replace(PHONE_RE, "[telefone]")
    .slice(0, max);
}

function sanitizeUrl(value, max) {
  try {
    const url = new URL(String(value));
    if (!/^https?:$/.test(url.protocol)) return null;
    return `${url.origin}${url.pathname}`.slice(0, max);
  } catch {
    return null;
  }
}

function cleanValue(value, rule, depth = 0) {
  if (value === null || value === undefined || depth > MAX_DEPTH) return null;
  if (Array.isArray(rule)) {
    if (!Array.isArray(value)) return null;
    return value.slice(0, MAX_ARRAY)
      .map((item) => cleanValue(item, rule[0], depth + 1))
      .filter((item) => item !== null);
  }
  if (rule.type === "string") {
    return typeof value === "string" ? sanitizeString(value, rule.max) : null;
  }
  if (rule.type === "number") {
    return typeof value === "number" && Number.isFinite(value) ? value : null;
  }
  if (rule.type === "boolean") {
    return typeof value === "boolean" ? value : null;
  }
  if (rule.type === "url") {
    return typeof value === "string" ? sanitizeUrl(value, rule.max) : null;
  }
  if (rule.type === "object") {
    if (!plainObject(value)) return null;
    const out = {};
    for (const [key, childRule] of Object.entries(rule.fields)) {
      if (!Object.prototype.hasOwnProperty.call(value, key)) continue;
      const clean = cleanValue(value[key], childRule, depth + 1);
      if (clean !== null) out[key] = clean;
    }
    return out;
  }
  return null;
}

function contextFrom(body) {
  const source = plainObject(body.context) ? body.context : body;
  const context = {};
  for (const [key, rule] of Object.entries(CONTEXT_SCHEMA)) {
    if (!Object.prototype.hasOwnProperty.call(source, key)) continue;
    const clean = cleanValue(source[key], rule, 0);
    if (clean !== null) context[key] = clean;
  }
  return context;
}

function byteSize(value) {
  const text = JSON.stringify(value);
  return typeof Buffer === "undefined" ? text.length : Buffer.byteLength(text, "utf8");
}

function requestIp(req) {
  if (!ON_VERCEL) return null;
  const raw = String(req.headers?.["x-vercel-forwarded-for"] || "").trim();
  if (!raw || raw.includes(",")) return null;
  return isIP(raw) ? raw : null;
}

function hashIp(ip) {
  return createHmac("sha256", IP_HASH_SECRET).update(ip).digest("hex");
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

  if (!SUPABASE_SERVICE_KEY) {
    console.error(JSON.stringify({ event: "viva_report_rate_limit_not_configured" }));
    json(res, 503, { error: "rate_limit_unavailable" });
    return;
  }

  const ip = requestIp(req);
  if (REQUIRE_IP && !ip) {
    console.error(JSON.stringify({ event: "viva_report_ip_unavailable" }));
    json(res, 503, { error: "rate_limit_unavailable" });
    return;
  }
  if (ip && !IP_HASH_SECRET) {
    console.error(JSON.stringify({ event: "viva_report_ip_hash_not_configured" }));
    json(res, 503, { error: "rate_limit_unavailable" });
    return;
  }
  const ipHash = ip ? hashIp(ip) : null;

  // A cota é consumida antes de ler o corpo: payloads inválidos também contam.
  // A RPC é service_role-only; o user.id vem do JWT já validado acima.
  const quotaRes = await fetch(`${SUPABASE_URL}/rest/v1/rpc/viva_consume_report_quota`, {
    method: "POST",
    headers: {
      apikey: SUPABASE_SERVICE_KEY,
      Authorization: `Bearer ${SUPABASE_SERVICE_KEY}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({ p_user_id: user.id, p_ip_hash: ipHash })
  }).catch(() => null);
  if (!quotaRes || !quotaRes.ok) {
    console.error(JSON.stringify({
      event: "viva_report_rate_limit_unavailable",
      status: quotaRes?.status || 0
    }));
    json(res, 503, { error: "rate_limit_unavailable" });
    return;
  }

  const quotaData = await quotaRes.json().catch(() => null);
  const quota = Array.isArray(quotaData) ? quotaData[0] : quotaData;
  if (!quota || typeof quota.allowed !== "boolean") {
    console.error(JSON.stringify({ event: "viva_report_rate_limit_invalid" }));
    json(res, 503, { error: "rate_limit_unavailable" });
    return;
  }
  if (!quota.allowed) {
    const retryAfter = Math.max(1, Math.min(Number(quota.retry_after) || 60, 86400));
    res.setHeader("Retry-After", String(retryAfter));
    json(res, 429, { error: "rate_limited" });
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

  const bodySize = byteSize(body);
  if (bodySize > MAX_BODY) {
    json(res, 413, { error: "payload_too_large" });
    return;
  }

  if (body.context !== undefined && !plainObject(body.context)) {
    json(res, 400, { error: "invalid_context" });
    return;
  }
  if (body.version !== undefined && typeof body.version !== "string") {
    json(res, 400, { error: "invalid_version" });
    return;
  }
  if (body.kind !== undefined && typeof body.kind !== "string") {
    json(res, 400, { error: "invalid_kind" });
    return;
  }
  if (body.question !== undefined && typeof body.question !== "string") {
    json(res, 400, { error: "invalid_message" });
    return;
  }

  const version = /^\d{1,3}(?:\.\d{1,3}){1,3}$/.test(body.version || "") ? body.version : "";
  const kind = String(body.kind || "chat").trim().toLowerCase().slice(0, 40);
  if (!KINDS.has(kind)) {
    json(res, 400, { error: "invalid_kind" });
    return;
  }

  if ((body.question || "").length > MAX_MESSAGE) {
    json(res, 413, { error: "message_too_large" });
    return;
  }

  const message = sanitizeString(body.question || "", MAX_MESSAGE);
  const context = contextFrom(body);
  if (byteSize(context) > MAX_CONTEXT) {
    json(res, 413, { error: "context_too_large" });
    return;
  }

  const report = {
    user_id: user.id,
    app_version: version,
    kind,
    message,
    context
  };

  const insert = await fetch(`${SUPABASE_URL}/rest/v1/${TABLE}`, {
    method: "POST",
    headers: {
      apikey: SUPABASE_SERVICE_KEY,
      Authorization: `Bearer ${SUPABASE_SERVICE_KEY}`,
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
