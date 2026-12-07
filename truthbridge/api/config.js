// GET /api/config — public, non-secret settings the front end needs, including whether requests are open this month.
import { supabaseConfigured } from "./_lib/supabase.js";
import { capacity } from "./_lib/capacity.js";

export async function GET() {
  const cap = supabaseConfigured() ? await capacity().catch(e => (console.error(e), null)) : null;
  return Response.json(
    {
      turnstileSiteKey: process.env.TURNSTILE_SITE_KEY || null,
      requests: cap && { open: cap.open, limit: cap.limit, remaining: Math.max(0, cap.limit - cap.used), reopens: cap.reopens },
    },
    { headers: { "Cache-Control": "public, max-age=30" } }
  );
}
