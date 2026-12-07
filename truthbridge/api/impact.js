// GET /api/impact — public totals for the impact dashboard. No personal data leaves the database.
// Average shipping cost comes from the recorded shipments; set SHIPPING_COST in Vercel to override it.
// Set BIBLE_COST (CAD per Bible) to show the cost of the Bibles themselves.
import { rpc, supabaseConfigured } from "./_lib/supabase.js";

const num = v => (v === undefined || v === null || v === "" || isNaN(Number(v)) ? null : Number(v));

export async function GET() {
  if (!supabaseConfigured()) return Response.json({ error: "Database not configured." }, { status: 503 });
  try {
    const t = await rpc("bible_request_impact");
    return Response.json(
      {
        requested: t.requested,
        shipped: t.shipped,
        provinces: t.provinces,
        fulfillmentDays: num(t.fulfillmentDays),
        bibleCost: num(process.env.BIBLE_COST),
        shippingCost: num(process.env.SHIPPING_COST) ?? num(t.shippingCost),
        shippingBasis: num(process.env.SHIPPING_COST) == null ? t.shippingBasis : t.shipped,
      },
      { headers: { "Cache-Control": "public, max-age=300" } }
    );
  } catch (e) {
    console.error(e);
    return Response.json({ error: "Impact figures are unavailable right now." }, { status: 502 });
  }
}
