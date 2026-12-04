/* ══════════════════════════════════════════════════════════════════
   EMAIL API: Send custom emails via Resend without exposing the API key.

   POST /api/send-email
   Headers:
     - X-Email-Token: YOUR_EMAIL_TOKEN (set in wrangler.toml as EMAIL_API_TOKEN)
   Body:
     {
       "to": "customer@example.com",
       "subject": "Subject line",
       "html": "<p>HTML content</p>",
       "from": "KAAL <connect@thekaal.co>"  // optional, defaults to MAIL_FROM
     }
══════════════════════════════════════════════════════════════════ */

export async function emailApi(request, env) {
  const method = request.method;

  // Only POST allowed
  if (method !== "POST") {
    return new Response(JSON.stringify({ ok: false, reason: "method-not-allowed" }), { status: 405 });
  }

  // Check authentication token
  const token = request.headers.get("X-Email-Token");
  if (!token || token !== env.EMAIL_API_TOKEN) {
    return new Response(JSON.stringify({ ok: false, reason: "unauthorized" }), { status: 401 });
  }

  // Parse request body
  let body;
  try {
    body = await request.json();
  } catch (e) {
    return new Response(JSON.stringify({ ok: false, reason: "invalid-json" }), { status: 400 });
  }

  // Validate required fields
  const { to, subject, html, from } = body;
  if (!to || !subject || !html) {
    return new Response(JSON.stringify({ ok: false, reason: "missing-fields", required: ["to", "subject", "html"] }), { status: 400 });
  }

  // Validate email format
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) {
    return new Response(JSON.stringify({ ok: false, reason: "invalid-email" }), { status: 400 });
  }

  // Check if Resend API key is available
  if (!env.RESEND_API_KEY) {
    return new Response(JSON.stringify({ ok: false, reason: "no-resend-key" }), { status: 503 });
  }

  // Send via Resend
  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${env.RESEND_API_KEY}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        from: from || env.MAIL_FROM || "KAAL <connect@thekaal.co>",
        to: to,
        subject: subject,
        html: html
      })
    });

    const result = await response.json();

    if (!response.ok) {
      return new Response(JSON.stringify({ ok: false, reason: "resend-error", error: result }), { status: response.status });
    }

    return new Response(JSON.stringify({ ok: true, id: result.id, email: to }), { status: 200 });
  } catch (error) {
    return new Response(JSON.stringify({ ok: false, reason: "request-failed", error: error.message }), { status: 500 });
  }
}
