// Server-side access to Supabase. Runs only inside Vercel Functions, never in the browser.
// The Vercel ↔ Supabase integration sets these variables automatically.
const URL_VARS = ["SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_URL"];
const KEY_VARS = ["SUPABASE_SERVICE_ROLE_KEY", "SUPABASE_SECRET_KEY"];

const firstEnv = names => names.map(n => process.env[n]).find(Boolean);

export function supabaseConfigured() {
  return Boolean(firstEnv(URL_VARS) && firstEnv(KEY_VARS));
}

// Calls a Postgres function defined in supabase/schema.sql.
export async function rpc(name, args = {}) {
  const base = firstEnv(URL_VARS);
  const key = firstEnv(KEY_VARS);
  if (!base || !key) throw new Error("Supabase is not configured");

  const headers = { "Content-Type": "application/json", apikey: key };
  // Older service_role keys are JWTs and also go in Authorization; newer sb_secret_ keys must not.
  if (!key.startsWith("sb_")) headers.Authorization = `Bearer ${key}`;

  const res = await fetch(`${base.replace(/\/+$/, "")}/rest/v1/rpc/${name}`, {
    method: "POST",
    headers,
    body: JSON.stringify(args),
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new Error(`Supabase ${name} failed (${res.status}): ${detail.slice(0, 300)}`);
  }
  return res.json();
}
