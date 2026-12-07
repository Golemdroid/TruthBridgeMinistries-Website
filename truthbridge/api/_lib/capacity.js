// Monthly request cap. Set MONTHLY_LIMIT in Vercel to change it; "0" pauses requests. Months follow UTC.
import { rpc } from "./supabase.js";

const DEFAULT_MONTHLY_LIMIT = 20;

export function monthlyLimit() {
  const n = parseInt(process.env.MONTHLY_LIMIT, 10);
  return Number.isInteger(n) && n >= 0 ? n : DEFAULT_MONTHLY_LIMIT;
}

// First day of next month, e.g. "2027-01-01".
export function reopensOn(now = new Date()) {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString().slice(0, 10);
}

export async function capacity() {
  const limit = monthlyLimit();
  const used = await rpc("bible_requests_this_month");
  return { limit, used, open: used < limit, reopens: reopensOn() };
}
