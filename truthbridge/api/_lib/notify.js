// Emails the ministry about each new Bible request.
// Switched off until RESEND_API_KEY is set in Vercel (see README → "Email notifications").
//   NOTIFY_EMAIL  who receives it; several addresses may be separated by commas
//   NOTIFY_FROM   sender; must be on a domain verified in Resend
const DEFAULT_TO = "contact@truthbridgeministries.org";
const DEFAULT_FROM = "Truth Bridge Bible Requests <requests@truthbridgeministries.org>";

export async function notifyNewRequest(r, { id, duplicateOf, remaining }) {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) return { sent: false, reason: "not configured" };

  const to = (process.env.NOTIFY_EMAIL || DEFAULT_TO).split(",").map(s => s.trim()).filter(Boolean);
  const lines = [
    "A new free Bible request has arrived.",
    "",
    `Name:      ${r.name}`,
    `Email:     ${r.email || "—"}`,
    `Phone:     ${r.phone || "—"}`,
    "",
    "Mailing address:",
    `  ${r.street}`,
    ...(r.street2 ? [`  ${r.street2}`] : []),
    `  ${r.city}, ${r.province}  ${r.postal_code}`,
    "",
    `Heard about us: ${r.heard || "—"}`,
    `Came from:      ${r.source}`,
    "",
    "Message / prayer request:",
    r.message ? r.message : "—",
    "",
    ...(duplicateOf ? [`Note: someone at this address already requested a Bible in the last 12 months (request ${duplicateOf}).`, ""] : []),
    `Request id: ${id}`,
    `Requests left this month: ${remaining}`,
  ];

  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      from: process.env.NOTIFY_FROM || DEFAULT_FROM,
      to,
      ...(r.email ? { reply_to: r.email } : {}),
      subject: `New Bible request: ${r.name} (${r.city}, ${r.province})`,
      text: lines.join("\n"),
    }),
    signal: AbortSignal.timeout(6000),
  });
  if (!res.ok) throw new Error(`Resend failed (${res.status}): ${(await res.text().catch(() => "")).slice(0, 300)}`);
  return { sent: true };
}
