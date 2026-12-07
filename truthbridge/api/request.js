// POST /api/request — saves a free Bible request to Supabase and emails the ministry.
import { createHash } from "node:crypto";
import { rpc, supabaseConfigured } from "./_lib/supabase.js";
import { capacity, monthlyLimit } from "./_lib/capacity.js";
import { notifyNewRequest } from "./_lib/notify.js";

const PROVINCES = new Set(["AB","BC","MB","NB","NL","NS","NT","NU","ON","PE","QC","SK","YT"]);
const POSTAL = /^[ABCEGHJ-NPRSTVXY]\d[ABCEGHJ-NPRSTV-Z] ?\d[ABCEGHJ-NPRSTV-Z]\d$/i;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_PER_IP_PER_DAY = 5;
const CONTACT = "contact@truthbridgeministries.org";

const json = (body, status = 200) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
const err = (error, status = 400, extra = {}) => json({ error, ...extra }, status);
const clean = (v, max) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");

async function verifyTurnstile(token, ip, secret) {
  const body = new FormData();
  body.append("secret", secret);
  body.append("response", token || "");
  if (ip) body.append("remoteip", ip);
  const r = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", { method: "POST", body });
  const out = await r.json().catch(() => ({}));
  return out.success === true;
}

export async function POST(request) {
  if (!supabaseConfigured()) return err("The request system isn't configured yet. Please try again later.", 503);

  let data;
  try {
    const ct = request.headers.get("content-type") || "";
    data = ct.includes("application/json") ? await request.json() : Object.fromEntries(await request.formData());
  } catch {
    return err("We couldn't read your request. Please try again.");
  }
  if (!data || typeof data !== "object") return err("We couldn't read your request. Please try again.");

  // Honeypot: bots fill hidden fields. Pretend success.
  if (data.website) return json({ ok: true });

  let cap;
  try {
    cap = await capacity();
  } catch (e) {
    console.error(e);
    return err(`Sorry, something went wrong on our side. Please try again, or email ${CONTACT}.`, 500);
  }
  if (!cap.open) {
    return err("This month's free Bible requests are full. Please try again next month.", 429, { full: true, reopens: cap.reopens });
  }

  const ip = (request.headers.get("x-forwarded-for") || "").split(",")[0].trim() || request.headers.get("x-real-ip") || "";

  if (process.env.TURNSTILE_SECRET) {
    const ok = await verifyTurnstile(data["cf-turnstile-response"], ip, process.env.TURNSTILE_SECRET);
    if (!ok) return err("Please complete the verification check and try again.");
  }

  const r = {
    name: clean(data.name, 120),
    email: clean(data.email, 200).toLowerCase(),
    phone: clean(data.phone, 30),
    street: clean(data.address1, 200),
    street2: clean(data.address2, 200),
    city: clean(data.city, 100),
    province: clean(data.province, 2).toUpperCase(),
    postal_code: clean(data.postal, 7).toUpperCase().replace(/\s/g, ""),
    heard: clean(data.heard, 200),
    message: typeof data.message === "string" ? data.message.trim().slice(0, 2000) : "",
    source: clean(data.source, 100).toLowerCase().replace(/[^a-z0-9.-]/g, "") || "direct",
  };

  if (!r.name || !r.street || !r.city) return err("Please fill in your name and full mailing address.");
  if (!PROVINCES.has(r.province)) return err("Please choose your province or territory.");
  if (!POSTAL.test(r.postal_code)) return err("Please enter a valid Canadian postal code.");
  if (r.email && !EMAIL.test(r.email)) return err("That email address doesn't look right.");
  if (data.consent !== true && data.consent !== "on" && data.consent !== "true") {
    return err("Please agree to the privacy policy so we can mail your Bible.");
  }
  r.postal_code = `${r.postal_code.slice(0, 3)} ${r.postal_code.slice(3)}`;

  // Rate limiting uses a salted hash of the IP address; raw IPs are never stored.
  r.ip_hash = ip ? createHash("sha256").update(`${process.env.IP_SALT || "truthbridge"}:${ip}`).digest("hex") : "";

  let out;
  try {
    out = await rpc("submit_bible_request", { r, monthly_limit: monthlyLimit(), max_per_ip_per_day: MAX_PER_IP_PER_DAY });
  } catch (e) {
    console.error(e);
    return err(`Sorry, something went wrong on our side. Please try again, or email ${CONTACT}.`, 500);
  }

  if (!out.ok) {
    if (out.code === "full") {
      return err("This month's free Bible requests are full. Please try again next month.", 429, { full: true, reopens: cap.reopens });
    }
    if (out.code === "rate_limited") {
      return err("We've received several requests from your connection today. Please try again tomorrow.", 429);
    }
    if (out.code === "already_requested") {
      return err(`Our records show you've already requested a Bible — we send one per person. If you think this is a mistake, please email ${CONTACT}.`, 409);
    }
    return err(`Sorry, something went wrong on our side. Please try again, or email ${CONTACT}.`, 500);
  }

  // The request is saved; a failed email must not turn it into an error for the visitor.
  try {
    await notifyNewRequest(r, { id: out.id, duplicateOf: out.duplicate_of, remaining: Math.max(0, cap.limit - cap.used - 1) });
  } catch (e) {
    console.error("New-request email failed:", e);
  }

  return json({ ok: true });
}

export function GET() {
  return err("Method not allowed", 405);
}
