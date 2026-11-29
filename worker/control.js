/* ══════════════════════════════════════════════════════════════════
   THE CONTROL ROOM (registry, Phase 2): /control, the admin's only.

   Served by the worker itself, beside its API, so the session cookie is
   first party, HttpOnly and SameSite=Strict (a page on thekaal.co calling
   a workers.dev API could not keep one: browsers block that cookie). The
   page is control-page.js; this file is who may do what.

   Every route under /control/api needs a session that is the admin's AND
   has given the authenticator's code. Every write also needs the X-KAAL
   header and a same-origin Origin, and is written to audit_log with its
   before and after. Nothing here trusts the browser for a number, a
   price, a state or a date it can check itself.

   The existing desk (/desk) keeps working beside this until the owner
   retires it.
   ══════════════════════════════════════════════════════════════════ */
import { dossier } from "./owners.js";
import { SW_JS, MANIFEST, iconPng, KINDS, vapidKeys, subscribe, unsubscribe, subsOf, prefsOf, savePrefs, notifyOwner } from "./push.js";
import { authOn, adminEmail, adminOwner, startLogin, verifyLogin, sessionOf, openSession, endSession, revokeAll, sessionCookie, clearCookie, totpEnroll, totpCheck, twoFactorOn, codeEmail, normEmail, sha256, same } from "./auth.js";
import { LETTERS, STAGE_LETTER, STAFF_LETTERS, sample, whatsappNote } from "./letters.js";
import { STAGES, ORDER_STATUSES, iso, istDay, pad2, clean, windowEnds, setting, seriesSize, moveOrder, queueDelivered, queuePlaced, warrantyWindow, returnVars, longDay, nextOwnerNo, mintClaim } from "./orders.js";
import { queueLetter, flushOutbox, retryLetter } from "./outbox.js";
import { controlPage } from "./control-page.js";
import { lateOrders } from "./sla.js";
import { approvalsList, decideRequest, decideTransfer, mediaOf } from "./approvals.js";
import { registryOn, normPhone, audit, SERIES } from "./registry.js";

const PIECE_STATUSES = ["available", "held", "placed", "delivered", "registered", "returned", "reported_stolen", "retired", "withheld"];
const PIECE_ID = /^S\d{2}-\d{2}$/;

function headers(extra) {
  return Object.assign({
    "Cache-Control": "no-store", "X-Robots-Tag": "noindex, nofollow, noarchive", "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff", "X-Frame-Options": "DENY"
  }, extra || {});
}
const out = (body, status, extra) => new Response(JSON.stringify(body), { status: status || 200, headers: headers(Object.assign({ "Content-Type": "application/json" }, extra || {})) });
function writeOk(request) {
  if (request.headers.get("X-KAAL") !== "1") return false;
  const origin = request.headers.get("Origin");
  return !origin || origin === new URL(request.url).origin;
}
async function body(request) { try { return await request.json(); } catch (e) { return null; } }

/* What a visitor sees when the registry is not switched on here, said in
   the words of what is actually missing and the one button that fixes it.
   A browser gets a page, anything else gets the same facts as JSON. */
function offReply(request, env, path) {
  const mode = env.STAGING === "on" ? "staging" : "live";
  let why;
  if (String(env.REGISTRY || "on").toLowerCase() === "off") why = "The registry is switched off (REGISTRY is \"off\"). Set it back to \"on\" in wrangler.toml, then run setup-worker in mode " + mode + ".";
  else if (!(env.DB && typeof env.DB.prepare === "function")) why = "This worker has no registry database yet. Run the setup-worker workflow in mode " + mode + " (GitHub, Actions, setup-worker, Run workflow). Mode deploy does not create it.";
  else why = "The control room's sign-in key is not set (AUTH_SECRET). Run the setup-worker workflow in mode " + mode + ".";
  if (request.method === "GET" && path === "/control" && String(request.headers.get("Accept") || "").includes("text/html")) {
    const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>KAAL control room</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f6f3ee;color:#1a1814;font:16px/1.55 system-ui,sans-serif}main{max-width:30rem;padding:2rem 1.25rem}h1{font:600 1.1rem system-ui;letter-spacing:.08em;text-transform:uppercase}p{margin:.8rem 0}</style></head><body><main><h1>The control room is not switched on</h1><p>The worker is running, but ${why.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</p><p>Steps: docs/registry-live.md in the repository.</p></main></body></html>`;
    return new Response(html, { status: 503, headers: headers({ "Content-Type": "text/html; charset=utf-8" }) });
  }
  return out({ ok: false, reason: "off", why }, 503);
}

export async function control(request, env, ctx, path, T) {
  const method = request.method;
  if (!registryOn(env) || !authOn(env)) {
    if (path.startsWith("/photo/")) return new Response("Not found", { status: 404 });
    return offReply(request, env, path);
  }

  /* ── Public: a piece's own photograph ── */
  if (path.startsWith("/photo/") && method === "GET") {
    const id = path.slice(7);
    if (!PIECE_ID.test(id) || !env.KAAL_STATE) return new Response("Not found", { status: 404 });
    const got = await env.KAAL_STATE.getWithMetadata("photo:" + id, "arrayBuffer").catch(() => null);
    if (!got || !got.value) return new Response("Not found", { status: 404 });
    const type = (got.metadata && got.metadata.type) || "image/jpeg";
    return new Response(got.value, { headers: { "Content-Type": type, "Cache-Control": "public, max-age=86400", "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'", "Access-Control-Allow-Origin": "*" } });
  }

  /* ── The Home Screen app's helper, manifest and icons (worker/push.js) ── */
  if (method === "GET" && path === "/control/sw.js") return new Response(SW_JS, { headers: headers({ "Content-Type": "text/javascript; charset=utf-8", "Service-Worker-Allowed": "/control" }) });
  if (method === "GET" && path === "/control/manifest.webmanifest") return new Response(MANIFEST, { headers: headers({ "Content-Type": "application/manifest+json" }) });
  if (method === "GET" && /^\/control\/icon-(192|512)\.png$/.test(path)) return new Response(iconPng(path.slice(9)), { headers: { "Content-Type": "image/png", "Cache-Control": "public, max-age=604800", "X-Content-Type-Options": "nosniff" } });

  /* ── The page ── */
  if (path === "/control" && method === "GET") {
    const nonce = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))));
    return new Response(controlPage(nonce, { staging: env.STAGING === "on" }), { headers: headers({
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; frame-src 'self'; worker-src 'self'; manifest-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`
    }) });
  }

  /* ── Signing in ── */
  if (path.startsWith("/auth/")) return authRoute(request, env, ctx, path, T);

  /* ── Everything else is the admin's, after the second factor ── */
  const s = await sessionOf(env, request);
  if (!s) return out({ ok: false, reason: "signed-out" }, 401);
  if (!s.admin) return out({ ok: false, reason: "not-admin" }, 403);
  if (!s.mfa) return out({ ok: false, reason: "mfa" }, 401);
  const actor = "admin:" + s.owner.id;

  if (path === "/control/preview" && method === "GET") return preview(env, new URL(request.url), T);
  if (!path.startsWith("/control/api/")) return out({ ok: false, reason: "not-found" }, 404);
  const route = path.slice("/control/api".length);
  if (method === "POST" && !writeOk(request)) return out({ ok: false, reason: "refused" }, 403);

  try {
    if (method === "GET" && route === "/overview") return out(await overview(env, T));
    if (method === "GET" && route === "/orders") return out(await listOrders(env));
    if (method === "POST" && route === "/import") {
      const r = await T.importPaid(env);
      await audit(env, actor, "registry.import.asked", "registry", null, { ok: r.ok });
      return out(r, r.ok ? 200 : 502);
    }
    if (method === "POST" && route === "/orders/manual") return pastSale(env, actor, await body(request) || {}, T, ctx);
    if (method === "POST" && route === "/orders/paid") return paidByHand(env, ctx, T, actor, await body(request) || {});
    if (method === "GET" && route === "/orders/prefill") return out(await paidPrefill(env, new URL(request.url).searchParams));
    let m = /^\/orders\/(\d+)\/link$/.exec(route);
    if (method === "POST" && m) return claimLink(env, ctx, T, actor, +m[1], await body(request) || {});
    m = /^\/orders\/(\d+)\/(stage|returned|refund)$/.exec(route);
    if (method === "POST" && m) {
      const b = await body(request) || {};
      if (m[2] === "stage") return stage(env, ctx, T, actor, +m[1], b);
      if (m[2] === "returned") return markReturned(env, actor, +m[1], b);
      return refund(env, T, actor, +m[1], b);
    }
    if (method === "GET" && route === "/pieces") return out(await listPieces(env, T));
    /* On sale, or kept back: the registry, the live page and the site file at once. */
    m = /^\/pieces\/(\d{1,2})\/sale$/.exec(route);
    if (method === "POST" && m) {
      const b = await body(request) || {};
      const r = await T.setOnSale(env, actor, +m[1], !!b.on, clean(b.reason, 200) || (b.on ? "put on sale from the command centre" : "kept back from the command centre"));
      return out(r, r.ok ? 200 : 409);
    }
    if (method === "GET" && route === "/activity") return out(await activity(env, T, new URL(request.url).searchParams));
    /* Who writes the one note to someone who nearly bought: the mode, the queue, a sample. */
    if ((route === "/followups" || route.startsWith("/followups/")) && T.followups) {
      const sub = route.slice("/followups".length).replace(/^\//, ""), b = method === "POST" ? (await body(request) || {}) : {};
      const r = await T.followups(method, sub, b);
      if (method === "POST" && r.body && r.body.ok && sub) await audit(env, actor, /^wa\//.test(sub) ? "whatsapp." + sub.slice(3) : /\/send$/.test(sub) ? "followup.send" : /\/skip$/.test(sub) ? "followup.skip" : sub === "mode" ? "followup.mode" : "followup.sample", "followups", null, { mode: b.mode, edited: !!(b.subject || b.body) || undefined });
      return out(r.body, r.http);
    }
    if (route.startsWith("/push/")) return pushRoute(request, env, s, actor, route.slice(6));
    m = /^\/pieces\/(S\d{2}-\d{2})(\/photo)?$/.exec(route);
    if (method === "POST" && m) return m[2] ? photo(request, env, T, actor, m[1]) : piece(env, T, actor, m[1], await body(request) || {});
    if (method === "GET" && route === "/owners") return out(await listOwners(env, new URL(request.url).searchParams.get("q") || ""));
    /* An owner's own page, exactly as they see it: the admin's view of every owner's dossier. */
    m = /^\/owners\/(\d+)\/dossier$/.exec(route);
    if (method === "GET" && m) {
      const w = await env.DB.prepare("SELECT * FROM owners WHERE id = ?1 AND deleted_at IS NULL").bind(+m[1]).first();
      if (!w) return out({ ok: false, reason: "not-found" }, 404);
      return out(await dossier(env, w));
    }
    if (method === "GET" && route === "/owners/live") return out(await ownersLive(env));
    m = /^\/owners\/(\d+)(\/revoke)?$/.exec(route);
    if (method === "GET" && m && !m[2]) return out(await ownerDetail(env, +m[1]));
    if (method === "POST" && m) return m[2] ? revokeOwner(env, actor, +m[1]) : ownerUpdate(env, actor, +m[1], await body(request) || {});
    if (method === "GET" && route === "/approvals") return out(await approvalsList(env));
    m = /^\/(requests|transfers)\/(\d+)\/decide$/.exec(route);
    if (method === "POST" && m) {
      const deps = { siteUrl: T.siteUrl, workerUrl: T.workerUrl, kick: (ids) => kick(env, ctx, T, ids) };
      const r = m[1] === "requests" ? await decideRequest(env, deps, actor, +m[2], await body(request) || {}) : await decideTransfer(env, deps, actor, +m[2], await body(request) || {});
      return out(r.body, r.http);
    }
    if (method === "GET" && route === "/media") {
      const f = await mediaOf(env, new URL(request.url).searchParams.get("k"));
      if (!f) return out({ ok: false, reason: "not-found" }, 404);
      return new Response(f.body, { headers: headers({ "Content-Type": f.type, "Content-Disposition": "inline", "Content-Security-Policy": "default-src 'none'; media-src 'self'; img-src 'self'" }) });
    }
    if (method === "GET" && route === "/emails") return out(await emails(env));
    m = /^\/emails\/(\d+)\/retry$/.exec(route);
    if (method === "POST" && m) { const ok = await retryLetter(env, +m[1]); if (ok) kick(env, ctx, T, [+m[1]]); await audit(env, actor, "email.retry", "email:" + m[1], null, { ok }); return out({ ok }); }
    if (method === "POST" && route === "/emails/test") return testLetter(env, ctx, T, actor, await body(request) || {});
    if (method === "GET" && route === "/settings") return out(await settings(env));
    if (method === "POST" && route === "/settings") return saveSettings(env, actor, await body(request) || {});
    if (method === "POST" && route === "/blocked") return blocked(env, actor, await body(request) || {});
    if (method === "GET" && route === "/audit") return out(await auditList(env));
    m = /^\/export\/(orders|owners|pieces)\.csv$/.exec(route);
    if (method === "GET" && m) return exportCsv(env, m[1]);
    if (method === "GET" && route === "/export/shiprocket.csv") return shiprocketCsv(env, actor, new URL(request.url));
    if (method === "GET" && route === "/backup") return backup(env, actor);
    if (method === "GET" && route === "/sessions") {
      const r = await env.DB.prepare("SELECT created_at, expires_at, user_agent, CASE WHEN id = ?2 THEN 1 ELSE 0 END AS here FROM sessions WHERE owner_id = ?1 AND scope = 'control' AND revoked_at IS NULL AND expires_at > ?3 ORDER BY created_at DESC LIMIT 20")
        .bind(s.owner.id, s.sid, iso()).all();
      return out({ ok: true, sessions: (r.results || []).map(x => ({ since: x.created_at, until: x.expires_at, device: deviceLabel(x.user_agent), here: !!x.here })) });
    }
    if (method === "POST" && route === "/sessions/revoke") {
      const n = await revokeAll(env, s.owner.id);
      /* The old desk's cookies are signed with this, so they go too. */
      if (env.KAAL_STATE) await env.KAAL_STATE.put("desk:epoch", String(Date.now())).catch(() => null);
      await audit(env, actor, "auth.revoke_all", "session", null, { revoked: n });
      return out({ ok: true, revoked: n }, 200, { "Set-Cookie": clearCookie() });
    }
  } catch (e) {
    console.log("Control room error:", route, String(e).slice(0, 200));
    return out({ ok: false, reason: "error", why: "Something failed on our side. Nothing was changed; try again." }, 500);
  }
  return out({ ok: false, reason: "not-found" }, 404);
}

/* ══ The passcode (the command centre's chosen lock) ══
   DESK_PASSCODE, the same secret the desk used. A right one opens a
   thirty day session on that device. Guarded three ways: eight wrong tries
   per connection in fifteen minutes, then that connection waits; thirty
   wrong tries from anywhere in an hour, then the passcode stops working
   for the rest of that hour (the emailed code still does) and the admin is
   emailed once; and every sign-in from a device not seen before emails the
   admin which device, roughly where, and what to do if it was not them. */
const PASS_TRIES = 8, PASS_TRIES_S = 15 * 60, PASS_ALL_MAX = 30, PASS_ALL_S = 3600, PASS_SESSION_MS = 30 * 86400 * 1000;
function deviceLabel(ua) {
  ua = String(ua || "");
  const os = /iPhone/.test(ua) ? "iPhone" : /iPad/.test(ua) ? "iPad" : /Android/.test(ua) ? "Android phone" : /Macintosh/.test(ua) ? "Mac" : /Windows/.test(ua) ? "Windows computer" : /Linux/.test(ua) ? "Linux computer" : "a device";
  const br = /Edg\//.test(ua) ? "Edge" : /CriOS|Chrome\//.test(ua) ? "Chrome" : /FxiOS|Firefox\//.test(ua) ? "Firefox" : /Safari\//.test(ua) ? "Safari" : "";
  return os + (br ? ", " + br : "");
}
function placeOf(request) {
  const cf = (request && request.cf) || {};
  return [cf.city, cf.region, cf.country].filter(Boolean).join(", ");
}
async function passcodeLogin(request, env, ctx, b, T) {
  if (!env.DESK_PASSCODE) return out({ ok: false, reason: "off", why: "No passcode is set yet (DESK_PASSCODE). Use an emailed code." }, 503);
  const kv = env.KAAL_STATE;
  const ipKey = "rl:pass:" + (await sha256((request.headers.get("cf-connecting-ip") || "unknown") + "|" + env.AUTH_SECRET)).slice(0, 32);
  const num = async (k) => kv ? parseInt((await kv.get(k).catch(() => null)) || "0", 10) || 0 : 0;
  const [tries, all] = await Promise.all([num(ipKey), num("rl:pass:all")]);
  if (all >= PASS_ALL_MAX) return out({ ok: false, reason: "paused" }, 429);
  if (tries >= PASS_TRIES) return out({ ok: false, reason: "rate" }, 429);
  const given = String(b.passcode || "").trim().slice(0, 200);
  const right = !!given && same(await sha256("pass|" + given), await sha256("pass|" + String(env.DESK_PASSCODE).trim()));
  const send = (subject, text) => {
    const html = "<div style=\"font:15px/1.6 -apple-system,Segoe UI,sans-serif;color:#1a1814;max-width:520px\">" +
      text.split("\n\n").map(p => "<p>" + p.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/\n/g, "<br>") + "</p>").join("") + "</div>";
    const job = T.sendEmail(env, adminEmail(env), subject, text, html).catch(() => null);
    if (ctx && ctx.waitUntil) ctx.waitUntil(job);
  };
  if (!right) {
    if (kv) {
      await kv.put(ipKey, String(tries + 1), { expirationTtl: PASS_TRIES_S }).catch(() => null);
      await kv.put("rl:pass:all", String(all + 1), { expirationTtl: PASS_ALL_S }).catch(() => null);
    }
    if (all + 1 === PASS_ALL_MAX) send("KAAL command centre: passcode sign-in paused for an hour",
      `${PASS_ALL_MAX} wrong passcodes were tried in the last hour, so the passcode does not open the command centre until the hour is up. The emailed code still does.\n\nIf this was not you guessing, someone is trying. Change DESK_PASSCODE (GitHub, Settings, Secrets and variables, Actions), then run setup-worker in mode live.`);
    return out({ ok: false, reason: "wrong", left: Math.max(0, PASS_TRIES - tries - 1) }, 401);
  }
  const owner = await adminOwner(env);
  const ua = String(request.headers.get("user-agent") || "").slice(0, 200);
  const known = await env.DB.prepare("SELECT 1 AS x FROM sessions WHERE owner_id = ?1 AND scope = 'control' AND user_agent = ?2 LIMIT 1").bind(owner.id, ua).first();
  const { token, maxAge } = await openSession(env, owner, ua, "control", PASS_SESSION_MS);
  const where = placeOf(request), device = deviceLabel(ua);
  if (!known) send("New sign-in to the KAAL command centre",
    `The command centre was opened with the passcode on a device it had not seen before.\n\nDevice: ${device}\nRoughly where: ${where || "not known"}\nWhen: ${new Date(Date.now() + 5.5 * 3600000).toISOString().slice(0, 16).replace("T", " ")} India time\n\nIf this was you, there is nothing to do.\n\nIf it was not: change DESK_PASSCODE (GitHub, Settings, Secrets and variables, Actions), run setup-worker in mode live, then open the command centre, Settings, and press Sign out every device.`);
  await audit(env, "admin:" + owner.id, "auth.passcode", "session", null, { device, where, newDevice: !known });
  const mfa = !twoFactorOn(env) ? "none" : owner.totp_confirmed_at ? "needed" : "enroll";
  return out({ ok: true, role: "admin", mfa }, 200, { "Set-Cookie": sessionCookie(token, maxAge) });
}

/* Sends queued letters now, after the response, so a tap is never slower
   than the database write. */
function kick(env, ctx, T, ids) {
  const job = flushOutbox(env, (to, subject, text, html) => T.sendEmail(env, to, subject, text, html), ids).catch(e => console.log("Outbox flush failed:", String(e).slice(0, 160)));
  if (ctx && ctx.waitUntil) ctx.waitUntil(job);
}

/* ══ Signing in ══ */
async function authRoute(request, env, ctx, path, T) {
  if (request.method !== "POST") return out({ ok: false, reason: "not-found" }, 404);
  if (!writeOk(request)) return out({ ok: false, reason: "refused" }, 403);
  const b = await body(request) || {};

  if (path === "/auth/start") {
    const r = await startLogin(env, b.email);
    if (r.send) {
      const m = codeEmail(r.send.code, T.siteUrl(env));
      const job = T.sendEmail(env, r.send.to, m.subject, m.text, m.html).catch(() => null);
      if (ctx && ctx.waitUntil) ctx.waitUntil(job);
    }
    if (r.reason === "invalid") return out({ ok: false, reason: "invalid" }, 400);
    /* The same answer whether or not the address is known. */
    return out({ ok: true });
  }
  if (path === "/auth/passcode") return passcodeLogin(request, env, ctx, b, T);
  if (path === "/auth/verify") {
    const r = await verifyLogin(env, b.email, b.code, request.headers.get("user-agent"));
    if (!r.ok) return out({ ok: false, reason: r.reason }, 401);
    if (r.owner.role === "admin") await audit(env, "admin:" + r.owner.id, "auth.code", "session", null, { mfa: r.mfa });
    return out({ ok: true, role: r.owner.role, mfa: r.mfa }, 200, { "Set-Cookie": sessionCookie(r.token, r.maxAge) });
  }
  const s = await sessionOf(env, request);
  if (path === "/auth/logout") {
    if (s) await endSession(env, s.sid);
    return out({ ok: true }, 200, { "Set-Cookie": clearCookie() });
  }
  /* Asking "who am I" while signed out is the page's first question, not an error. */
  if (!s) return out({ ok: false, reason: "signed-out" }, path === "/auth/me" ? 200 : 401);
  if (path === "/auth/totp/enroll") {
    const e = await totpEnroll(env, s);
    return e ? out({ ok: true, key: e.key, uri: e.uri }) : out({ ok: false, reason: "not-allowed" }, 403);
  }
  if (path === "/auth/totp") {
    const r = await totpCheck(env, s, b.code);
    await audit(env, "admin:" + s.owner.id, r.ok ? (r.enrolled ? "auth.totp.enrolled" : "auth.totp") : "auth.totp.failed", "session", null, { reason: r.reason || "" });
    if (!r.ok) return out({ ok: false, reason: r.reason }, 401, r.reason === "locked" ? { "Set-Cookie": clearCookie() } : {});
    return out({ ok: true });
  }
  if (path === "/auth/me") return out({ ok: true, email: s.owner.email, role: s.owner.role, mfa: s.mfa, enrolled: !!s.owner.totp_confirmed_at });
  return out({ ok: false, reason: "not-found" }, 404);
}

/* ══ Overview ══ */
async function overview(env, T) {
  const pieces = (await env.DB.prepare(
    "SELECT p.number, p.status, p.colorway, r.state FROM pieces p JOIN public_registry r ON r.series = p.series AND r.number = p.number WHERE p.series = ?1 ORDER BY p.number"
  ).bind(SERIES).all()).results || [];
  const counts = {};
  for (const r of (await env.DB.prepare("SELECT status, COUNT(*) AS c FROM orders GROUP BY status").all()).results || []) counts[r.status] = r.c;
  const rev = await env.DB.prepare("SELECT COALESCE(SUM(amount_paise), 0) AS p FROM orders WHERE status NOT IN ('cancelled','returned')").first();
  const open = (await env.DB.prepare(
    "SELECT id, piece_id, delivered_on, return_window_ends_at FROM orders WHERE status = 'delivered' AND return_window_ends_at > ?1 ORDER BY return_window_ends_at"
  ).bind(iso()).all()).results || [];
  const approvals = await env.DB.prepare("SELECT (SELECT COUNT(*) FROM requests WHERE status IN ('open','info_needed')) + (SELECT COUNT(*) FROM transfer_requests WHERE status = 'accepted') AS c").first();
  const mail = {};
  for (const r of (await env.DB.prepare("SELECT status, COUNT(*) AS c FROM email_outbox GROUP BY status").all()).results || []) mail[r.status] = r.c;
  const hook = env.KAAL_STATE ? await env.KAAL_STATE.get("seen:webhook").catch(() => null) : null;
  const imported = env.KAAL_STATE ? await env.KAAL_STATE.get("registry:imported", "json").catch(() => null) : null;
  /* What has sat too long: the brief's three promises. The same check
     emails the owner once each (worker/sla.js). */
  const late = await lateOrders(env);
  const courier = (await env.DB.prepare("SELECT awb, status, outcome, received_at FROM courier_events WHERE outcome IN ('unmatched','alert') ORDER BY id DESC LIMIT 5").all()).results || [];
  return {
    ok: true, staging: env.STAGING === "on", now: iso(), today: istDay(),
    pieces, sold: pieces.filter(p => p.state === "sold").length, size: pieces.length,
    revenue: rev ? rev.p : 0, stages: counts,
    returnWindows: open.map(o => ({ id: o.id, piece: o.piece_id, delivered: o.delivered_on, endsAt: o.return_window_ends_at,
      daysLeft: Math.max(0, Math.ceil((Date.parse(o.return_window_ends_at) - Date.now()) / 86400000)) })),
    approvals: approvals ? approvals.c : 0, emails: mail, imported,
    late: late.map(o => ({ id: o.id, piece: o.piece_id, status: o.status, why: o.why })), courier,
    health: [
      { label: "Database", ok: true, detail: "The registry answers." },
      { label: "Payment webhook", ok: !!hook, detail: hook ? "Last heard from Razorpay " + hook : "Not heard from yet on this worker." },
      { label: "Emails", ok: !mail.failed, detail: `${mail.sent || 0} sent, ${mail.queued || 0} waiting, ${mail.failed || 0} failed.` },
      twoFactorOn(env) ? { label: "Second factor", ok: true, detail: "Every action here needs the authenticator's code." } : { label: "Sign-in", ok: true, detail: "The emailed code is the only lock, so guard that mailbox with 2-step verification." }
    ]
  };
}

/* ══ Orders ══ */
async function listOrders(env) {
  const rows = (await env.DB.prepare(
    `SELECT o.id, o.piece_id, p.number, p.colorway, o.status, o.cancel_reason, o.buyer_name, o.email, o.phone, o.city, o.state, o.pincode,
            o.address_line1, o.address_line2, o.gift, o.gift_note, o.amount_paise, o.razorpay_payment_id, o.razorpay_order_id, o.paid_at,
            o.inspected_at, o.packed_at, o.dispatched_at, o.delivered_on, o.return_window_ends_at, o.registered_at,
            o.courier, o.tracking_number, o.tracking_url, o.refund_id, o.paid_via, o.paid_ref, o.paid_note
       FROM orders o JOIN pieces p ON p.id = o.piece_id ORDER BY o.id DESC LIMIT 200`
  ).all()).results || [];
  const sent = {};
  for (const r of (await env.DB.prepare("SELECT dedupe_key, status FROM email_outbox WHERE dedupe_key LIKE 'stage:%'").all()).results || []) sent[r.dedupe_key] = r.status;
  return { ok: true, today: istDay(), orders: rows.map(o => Object.assign(o, {
    next: o.status === "cancelled" || o.status === "returned" || o.status === "registered" ? null : STAGES[STAGES.indexOf(o.status) + 1] || null,
    letters: Object.fromEntries(STAGES.slice(1).map(st => [st, sent[`stage:${o.id}:${st}`] || ""])),
    returnOpen: o.status === "delivered" && o.return_window_ends_at && Date.parse(o.return_window_ends_at) > Date.now()
  })) };
}

/* A stage change. Forward, one step at a time, with its email; or, for a
   correction, any status with a reason and no email (silent). The 10
   second Undo lives in the page: nothing reaches here until it has run
   out. The work itself is worker/orders.js, shared with the courier. */
async function stage(env, ctx, T, actor, id, b) {
  const r = await moveOrder(env, { siteUrl: T.siteUrl, kick: (ids) => kick(env, ctx, T, ids) }, actor, id, b);
  return out(r.body, r.http);
}

/* "Resend registration link" mails the owner a fresh link and leaves the
   earlier ones working; "Regenerate" first revokes every unused one (for a
   link that went astray); "WhatsApp" makes a fresh link and hands back the
   message and the number, for the owner of the shop to send from their
   own phone (nothing is sent from here). Only for a delivered, unregistered
   piece. */
async function claimLink(env, ctx, T, actor, id, b) {
  const o = await env.DB.prepare("SELECT o.*, p.number FROM orders o JOIN pieces p ON p.id = o.piece_id WHERE o.id = ?1").bind(id).first();
  if (!o) return out({ ok: false, reason: "unknown-order" }, 404);
  if (o.status !== "delivered") return out({ ok: false, reason: "state", why: o.status === "registered" ? "This piece is already registered." : "A registration link is for a delivered piece. Mark it delivered first." }, 409);
  if (b.mode === "whatsapp") {
    const url = `${T.siteUrl(env)}/claim?t=${await mintClaim(env, o)}`;
    const text = whatsappNote(Object.assign({ n: o.number, size: await seriesSize(env, o.series), claimUrl: url, ownerNo: await nextOwnerNo(env, o.piece_id) }, await returnVars(env, o)));
    await audit(env, actor, "order.link.whatsapp", "order:" + id, { status: o.status }, { via: "whatsapp" }, o.series);
    return out({ ok: true, text, phone: waPhone(o.phone) });
  }
  if (!o.email) return out({ ok: false, reason: "email", why: "This order has no email address to send it to." }, 400);
  const regen = b.mode === "regenerate";
  if (regen) await env.DB.prepare("UPDATE claim_tokens SET revoked_at = ?1 WHERE order_id = ?2 AND used_at IS NULL AND revoked_at IS NULL").bind(iso(), id).run();
  const q = await queueDelivered(env, T.siteUrl(env), o, `link:${id}:${Date.now()}`);
  if (q) kick(env, ctx, T, [q]);
  await audit(env, actor, regen ? "order.link.regenerate" : "order.link.resend", "order:" + id, { status: o.status }, { to: o.email, queued: !!q }, o.series);
  return out({ ok: true, to: o.email });
}

/* An Indian mobile as WhatsApp wants it: country code and digits only. */
function waPhone(p) {
  let d = String(p || "").replace(/\D/g, "");
  if (d.length === 11 && d[0] === "0") d = d.slice(1);
  if (d.length === 10) d = "91" + d;
  return d.length >= 11 && d.length <= 15 ? d : "";
}

/* ══ A sale recorded by hand ══
   Whether a number can be sold by hand now, and if not, why, in words.
   What matters is whether a live order holds it (anything not cancelled
   or returned), not the piece's last state: a checkout that was opened
   and abandoned leaves the piece "held" long after the ten minutes are
   over, and a number kept back for someone is "withheld". Both are free
   to sell. Registered, stolen and retired pieces are not. */
const LIVE_ORDER = "status NOT IN ('cancelled','returned')";
const HAND_OK = ["available", "held", "withheld", "placed", "returned", "delivered"];
async function sellable(env, n) {
  const p = n >= 1 ? await env.DB.prepare("SELECT * FROM pieces WHERE series = ?1 AND number = ?2").bind(SERIES, n).first() : null;
  if (!p) return { code: 400, reason: "piece", why: "No such number." };
  const live = await env.DB.prepare(`SELECT id, status, buyer_name FROM orders WHERE piece_id = ?1 AND ${LIVE_ORDER} ORDER BY id DESC LIMIT 1`).bind(p.id).first();
  if (live) return { p, code: 409, reason: "taken", why: `No. ${pad2(n)} already has an order (${live.status}${live.buyer_name ? ", " + live.buyer_name : ""}). It is in Orders.` };
  if (HAND_OK.indexOf(p.status) < 0) {
    const why = { registered: "is registered to its owner", reported_stolen: "is flagged as stolen", retired: "is retired: put it back on sale first (The twenty)" }[p.status] || "is " + p.status;
    return { p, code: 409, reason: "taken", why: `No. ${pad2(n)} ${why}.` };
  }
  return { p };
}
/* The piece is the new order's, unless another live order took it a
   moment ago (then the new order is taken back out). */
async function placeByHand(env, p, orderId, status) {
  return env.DB.prepare(
    `UPDATE pieces SET status = ?1, order_ref = ?2, held_by = NULL, held_until = NULL, updated_at = ?3
      WHERE id = ?4 AND status IN (${HAND_OK.map(s => `'${s}'`).join(",")})
        AND (order_ref IS NULL OR order_ref = ?2 OR order_ref NOT IN (SELECT id FROM orders WHERE piece_id = ?4 AND ${LIVE_ORDER} AND id <> ?2))
      RETURNING id`).bind(status, orderId, iso(), p.id).first();
}

/* A sale made before the registry (Nos. 01 and 02): typed in once, from
   the owner's own records, and kept like any other order, except that it
   can never be refunded from here (no payment of this checkout's exists).
   Only for a piece that has no live order. No email is sent to anyone. */
async function pastSale(env, actor, b, T, ctx) {
  const n = parseInt(b.n, 10);
  const s = await sellable(env, n);
  if (s.why) return out({ ok: false, reason: s.reason, why: s.why }, s.code);
  const p = s.p;
  const name = clean(b.name, 80), email = normEmail(b.email), phone = normPhone(b.phone);
  const today = istDay(), paid = String(b.paid_on || ""), del = String(b.delivered_on || "");
  if (!name) return out({ ok: false, reason: "name", why: "The buyer's name." }, 400);
  if (!/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(email)) return out({ ok: false, reason: "email", why: "The buyer's email: it becomes how they sign in to the registry." }, 400);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(paid) || paid > today) return out({ ok: false, reason: "paid", why: "The day it was paid, not in the future." }, 400);
  if (del && (!/^\d{4}-\d{2}-\d{2}$/.test(del) || del > today || del < paid)) return out({ ok: false, reason: "delivered", why: "The delivery day: after it was paid, not in the future." }, 400);
  const series = await env.DB.prepare("SELECT price_paise, return_days FROM series WHERE code = ?1").bind(p.series).first();
  const amount = Math.round(parseFloat(b.amount_rupees || "0") * 100) || (series && series.price_paise) || 0;
  const status = del ? "delivered" : "placed";
  const row = await env.DB.prepare(
    `INSERT INTO orders (series, piece_id, razorpay_payment_id, buyer_name, email, phone, address_line1, city, state, pincode, amount_paise, status, paid_at,
       delivered_on, return_window_ends_at, created_at, updated_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?16) RETURNING id`
  ).bind(p.series, p.id, "manual:" + crypto.randomUUID(), name, email, phone || null, clean(b.line1, 120) || null, clean(b.city, 60) || null, clean(b.state, 40) || null,
    String(b.pin || "").replace(/\D/g, "").slice(0, 6) || null, amount, status, iso(Date.parse(paid + "T12:00:00.000+05:30")),
    del || null, del ? windowEnds(del, (series && series.return_days) || 7) : null, iso()).first();
  const placed = await placeByHand(env, p, row.id, del ? "delivered" : "placed");
  if (!placed) {
    await env.DB.prepare("DELETE FROM orders WHERE id = ?1").bind(row.id).run();
    return out({ ok: false, reason: "taken", why: `No. ${pad2(n)} was given an order a moment ago.` }, 409);
  }
  await audit(env, actor, "order.past_sale", "order:" + row.id, { piece: p.status }, { piece: p.id, status, paid_on: paid, delivered_on: del || null, email }, p.series);
  /* Sold is sold: the shop stops offering it, whatever it showed before. */
  if (T && T.soldByHand) await T.soldByHand(ctx, { n, paise: amount, pid: "manual", email, phone, quiet: true });
  return out({ ok: true, id: row.id });
}

/* Mark as paid: the owner was paid outside the checkout (UPI, a bank
   transfer, cash, a card machine, a payment link), usually by someone
   whose payment failed on the site. One sheet, filled in from what they
   already gave (their checkout, or their visitor history), and the sale
   is then everything a sale through the checkout is: an order in the
   registry, the piece placed, the number gone from the shop within
   seconds (KV now; the site file follows), "Paid" on their history and
   in the live view, and, when asked, the Placed letter to the buyer.
   A Razorpay payment for the same checkout arriving later is then a
   second payment for one watch, which the webhook already refunds.
   Never refundable from here: the money did not come through Razorpay. */
const PAID_VIA = { upi: "UPI", bank: "Bank transfer", cash: "Cash", card: "Card machine", link: "Payment link", other: "Other" };
async function paidByHand(env, ctx, T, actor, b) {
  const n = parseInt(b.n, 10);
  const today = istDay(), paid = String(b.paid_on || today), del = String(b.delivered_on || "");
  const name = clean(b.name, 80), email = normEmail(b.email), phone = normPhone(b.phone);
  const via = PAID_VIA[b.via] ? String(b.via) : "upi", ref = clean(b.ref, 80), note = clean(b.note, 300);
  const rzp = /^order_\w{6,40}$/.test(String(b.rzp || "")) ? String(b.rzp) : null;
  if (!(n >= 1)) return out({ ok: false, reason: "piece", why: "Which number they paid for." }, 400);
  if (!name) return out({ ok: false, reason: "name", why: "The buyer's name." }, 400);
  if (b.email && !/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(email)) return out({ ok: false, reason: "email", why: "That email does not look right. Leave it empty if you do not have one." }, 400);
  if (String(b.phone || "").trim() && !phone) return out({ ok: false, reason: "phone", why: "That phone number does not look right." }, 400);
  if (!email && !phone) return out({ ok: false, reason: "contact", why: "Their email or phone, so the order can reach them." }, 400);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(paid) || paid > today) return out({ ok: false, reason: "paid", why: "The day they paid, not in the future." }, 400);
  if (del && (!/^\d{4}-\d{2}-\d{2}$/.test(del) || del > today || del < paid)) return out({ ok: false, reason: "delivered", why: "The delivery day: after they paid, not in the future." }, 400);
  const s = await sellable(env, n);
  if (s.why) return out({ ok: false, reason: s.reason, why: s.why }, s.code);
  const p = s.p;
  const series = await env.DB.prepare("SELECT price_paise, return_days FROM series WHERE code = ?1").bind(p.series).first();
  const rupees = String(b.amount_rupees == null ? "" : b.amount_rupees).replace(/[₹,\s]/g, "");
  const amount = rupees ? Math.round(parseFloat(rupees) * 100) : ((series && series.price_paise) || 0);
  if (!(amount >= 100)) return out({ ok: false, reason: "amount", why: "The amount they paid, in rupees." }, 400);
  const status = del ? "delivered" : "placed";
  const paidAt = paid === today ? iso() : iso(Date.parse(paid + "T12:00:00.000+05:30"));
  const row = await env.DB.prepare(
    `INSERT INTO orders (series, piece_id, razorpay_order_id, razorpay_payment_id, buyer_name, email, phone, address_line1, address_line2, city, state, pincode,
       gift, gift_note, amount_paise, status, paid_at, delivered_on, return_window_ends_at, paid_via, paid_ref, paid_note, created_at, updated_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?23) RETURNING *`
  ).bind(p.series, p.id, rzp, "manual:" + crypto.randomUUID(), name, email || null, phone || null, clean(b.line1, 120) || null, clean(b.line2, 120) || null,
    clean(b.city, 60) || null, clean(b.state, 40) || null, String(b.pin || "").replace(/\D/g, "").slice(0, 6) || null, b.gift ? 1 : 0, clean(b.gift_note, 300) || null,
    amount, status, paidAt, del || null, del ? windowEnds(del, (series && series.return_days) || 7) : null, via, ref || null, note || null, iso()).first();
  const placed = await placeByHand(env, p, row.id, status);
  if (!placed) {
    await env.DB.prepare("DELETE FROM orders WHERE id = ?1").bind(row.id).run();
    return out({ ok: false, reason: "taken", why: `No. ${pad2(n)} was given an order a moment ago. It is in Orders.` }, 409);
  }
  await audit(env, actor, "order.paid_by_hand", "order:" + row.id, { piece: p.status },
    { piece: p.id, status, amount, via: PAID_VIA[via], ref: ref || null, email: email || null, phone: phone || null, checkout: rzp, visitor: parseInt(b.k, 10) || null, letter: !!b.send }, p.series);
  /* The shop, the live view and their history, as a sale through the checkout. */
  if (T && T.soldByHand) await T.soldByHand(ctx, { n, paise: amount, pid: row.razorpay_payment_id, rzp, email, phone, k: parseInt(b.k, 10) || 0 });
  /* Their confirmation, the same Placed letter a checkout sends: only when asked, only with an email, never for one already delivered. */
  let letter = "";
  if (b.send && email && !del) {
    const q = await queuePlaced(env, T.siteUrl(env), row);
    if (q > 0) kick(env, ctx, T, [q]);
    letter = q > 0 || q === -1 ? "queued" : "off";
  }
  return out({ ok: true, id: row.id, n, letter, via: PAID_VIA[via] });
}

/* What the sheet starts from: what they typed at their checkout (kept for
   that checkout), the number's state, and the price. Nothing is written. */
async function paidPrefill(env, q) {
  const n = parseInt(q.get("n"), 10) || 0, rzp = /^order_\w{6,40}$/.test(String(q.get("rzp") || "")) ? String(q.get("rzp")) : "";
  const ship = rzp && env.KAAL_STATE ? await env.KAAL_STATE.get("ship:" + rzp, "json").catch(() => null) : null;
  const who = (ship && ship.buyer) || {};
  const s = n ? await sellable(env, n) : null;
  const series = await env.DB.prepare("SELECT price_paise FROM series WHERE code = ?1").bind(SERIES).first();
  const heldNow = !!(s && s.p && !s.why && s.p.status === "held" && s.p.held_until && s.p.held_until > Date.now());
  return { ok: true, today: istDay(), price: (series && series.price_paise) || 0, n, colorway: s && s.p ? s.p.colorway : "",
    free: s ? !s.why : null, why: s ? s.why || "" : "", heldNow,
    buyer: { name: who.name || (ship && ship.name) || "", email: who.email || "", phone: who.phone || "",
      line1: (ship && ship.line1) || "", line2: (ship && ship.line2) || "", city: (ship && ship.city) || "", state: (ship && ship.state) || "", pin: (ship && ship.pin) || "",
      gift: !!(ship && ship.gift), gift_note: (ship && ship.gift_note) || "" } };
}

/* Returned: only while the return window is open and the piece is not
   registered. The buyer joins blocked_buyers (the shop's rule: never sold
   to again). The refund itself is the separate, confirmed Refund. */
async function markReturned(env, actor, id, b) {
  const o = await env.DB.prepare("SELECT o.*, p.number, p.status AS piece_status FROM orders o JOIN pieces p ON p.id = o.piece_id WHERE o.id = ?1").bind(id).first();
  if (!o) return out({ ok: false, reason: "unknown-order" }, 404);
  if (o.status !== "delivered" || o.piece_status === "registered" || !o.return_window_ends_at || Date.parse(o.return_window_ends_at) <= Date.now()) {
    return out({ ok: false, reason: "window", why: "A return can be marked only while the seven days are open and the piece is not registered." }, 409);
  }
  await env.DB.prepare("UPDATE orders SET status = 'returned', updated_at = ?1 WHERE id = ?2").bind(iso(), id).run();
  await env.DB.prepare("UPDATE pieces SET status = 'returned', updated_at = ?1 WHERE id = ?2").bind(iso(), o.piece_id).run();
  if (o.email || o.phone) {
    await env.DB.prepare("INSERT INTO blocked_buyers (email, phone, reason) VALUES (?1, ?2, ?3)")
      .bind(o.email || null, normPhone(o.phone) || null, `Returned No. ${pad2(o.number)} (order ${o.id})`).run();
  }
  await audit(env, actor, "order.returned", "order:" + id, { status: o.status }, { status: "returned", blocked: true, reason: clean(b.reason, 200) }, o.series);
  return out({ ok: true });
}

/* Refund, in full, through Razorpay. Asked to type the number, because it
   moves money and cannot be undone. The order is cancelled (if it was not
   yet returned); the piece is left 'returned', not put back on sale: that
   is a separate decision on the Pieces screen. */
async function refund(env, T, actor, id, b) {
  const o = await env.DB.prepare("SELECT o.*, p.number FROM orders o JOIN pieces p ON p.id = o.piece_id WHERE o.id = ?1").bind(id).first();
  if (!o) return out({ ok: false, reason: "unknown-order" }, 404);
  if (String(b.confirm || "").replace(/\D/g, "") !== pad2(o.number) && String(b.confirm || "").replace(/\D/g, "") !== String(o.number)) {
    return out({ ok: false, reason: "confirm", why: `Type ${pad2(o.number)} to confirm the refund.` }, 400);
  }
  if (o.refund_id) return out({ ok: false, reason: "done", why: "Already refunded: " + o.refund_id }, 409);
  if (/^manual:/.test(o.razorpay_payment_id)) return out({ ok: false, reason: "manual", why: "This sale was recorded by hand, not paid through this checkout. Refund it the way it was paid." }, 409);
  const claim = await env.DB.prepare("UPDATE orders SET refund_requested_at = ?1 WHERE id = ?2 AND refund_requested_at IS NULL AND refund_id IS NULL RETURNING id").bind(iso(), id).first();
  if (!claim) return out({ ok: false, reason: "busy", why: "A refund for this order is already being asked for." }, 409);
  const r = await T.refundPayment(env, o.razorpay_payment_id, o.amount_paise, b.reason === "return" ? "return" : "cancel", o.number, "kaal-");
  if (!r.id) {
    await env.DB.prepare("UPDATE orders SET refund_requested_at = NULL WHERE id = ?1").bind(id).run();
    await audit(env, actor, "order.refund.failed", "order:" + id, null, { error: r.error }, o.series);
    return out({ ok: false, reason: "razorpay", why: "Razorpay did not refund it: " + r.error }, 502);
  }
  const status = o.status === "returned" ? "returned" : "cancelled";
  await env.DB.prepare("UPDATE orders SET refund_id = ?1, refunded_at = ?2, status = ?3, cancel_reason = COALESCE(cancel_reason, ?4), updated_at = ?2 WHERE id = ?5")
    .bind(r.id, iso(), status, status === "cancelled" ? "refund" : null, id).run();
  await env.DB.prepare("UPDATE pieces SET status = 'returned', updated_at = ?1 WHERE id = ?2 AND status NOT IN ('registered')").bind(iso(), o.piece_id).run();
  await audit(env, actor, "order.refunded", "order:" + id, { status: o.status }, { status, refund: r.id }, o.series);
  return out({ ok: true, refund: r.id });
}

/* ══ Pieces ══ */
async function listPieces(env, T) {
  const rows = (await env.DB.prepare(
    `SELECT p.id, p.series, p.number, p.colorway, p.status, p.photo_url, p.notes, p.held_until, r.state, r.owner_no, r.owner_since,
            (SELECT COUNT(*) FROM orders o WHERE o.piece_id = p.id) AS orders
       FROM pieces p JOIN public_registry r ON r.series = p.series AND r.number = p.number ORDER BY p.series, p.number`
  ).all()).results || [];
  /* What the shop itself shows as gone right now (KV), so a number free in
     the registry and still shown as gone can be put right with one tap. */
  const shopSold = T && T.soldNow ? ((await T.soldNow().catch(() => null)) || []) : [];
  return { ok: true, pieces: rows, statuses: PIECE_STATUSES, shopSold };
}
async function piece(env, T, actor, id, b) {
  const p = await env.DB.prepare("SELECT * FROM pieces WHERE id = ?1").bind(id).first();
  if (!p) return out({ ok: false, reason: "unknown-piece" }, 404);
  const set = {};
  if (b.status !== undefined && b.status !== p.status) {
    if (PIECE_STATUSES.indexOf(b.status) < 0 || b.status === "held") return out({ ok: false, reason: "bad-status" }, 400);
    if (clean(b.reason, 200).length < 3) return out({ ok: false, reason: "reason", why: "A status override needs a reason, in a few words." }, 400);
    set.status = b.status;
    if (b.status === "available") { set.held_by = null; set.held_until = null; set.order_ref = null; }
  }
  if (b.colorway !== undefined) { const c = clean(b.colorway, 30); if (!c) return out({ ok: false, reason: "colorway" }, 400); set.colorway = c; }
  if (b.notes !== undefined) set.notes = clean(b.notes, 2000) || null;
  const cols = Object.keys(set);
  if (!cols.length) return out({ ok: true, unchanged: true });
  set.updated_at = iso(); cols.push("updated_at");
  await env.DB.prepare(`UPDATE pieces SET ${cols.map((c, i) => `${c} = ?${i + 1}`).join(", ")} WHERE id = ?${cols.length + 1}`).bind(...cols.map(c => set[c]), id).run();
  await audit(env, actor, "piece.update", "piece:" + id, { status: p.status, colorway: p.colorway, notes: p.notes ? "(set)" : null },
    { status: set.status, colorway: set.colorway, notes: b.notes !== undefined ? "(changed)" : undefined, reason: clean(b.reason, 200) || undefined }, p.series);
  /* On sale, or kept back, is the live site's sold list too (staging skips
     it), and the answer says whether the site file took it. */
  if ((set.status === "available" || set.status === "withheld") && T.setOnSale) {
    const r = await T.setOnSale(env, actor, p.number, set.status === "available", "control room: " + clean(b.reason, 80));
    return out({ ok: true, site: r.site || "" });
  }
  return out({ ok: true });
}
/* A photograph of that exact watch: JPEG, PNG or WebP, up to 3 MB, kept in
   KV (no card on file needed, unlike R2) and served at /photo/S01-07. */
async function photo(request, env, T, actor, id) {
  const p = await env.DB.prepare("SELECT id, series FROM pieces WHERE id = ?1").bind(id).first();
  if (!p || !env.KAAL_STATE) return out({ ok: false, reason: "unknown-piece" }, 404);
  const type = (request.headers.get("Content-Type") || "").split(";")[0].trim();
  if (["image/jpeg", "image/png", "image/webp"].indexOf(type) < 0) return out({ ok: false, reason: "type", why: "A JPEG, PNG or WebP, please." }, 415);
  const buf = await request.arrayBuffer();
  if (!buf.byteLength || buf.byteLength > 3 * 1024 * 1024) return out({ ok: false, reason: "size", why: "Up to 3 MB. Export it smaller from Photos and try again." }, 413);
  /* The bytes have to be what they say they are. */
  const h = new Uint8Array(buf.slice(0, 12));
  const real = (type === "image/jpeg" && h[0] === 0xff && h[1] === 0xd8) || (type === "image/png" && h[0] === 0x89 && h[1] === 0x50) ||
    (type === "image/webp" && h[0] === 0x52 && h[1] === 0x49 && h[8] === 0x57 && h[9] === 0x45);
  if (!real) return out({ ok: false, reason: "type", why: "That file is not the image it says it is." }, 415);
  await env.KAAL_STATE.put("photo:" + id, buf, { metadata: { type } });
  const url = `${T.workerUrl(env)}/photo/${id}?v=${Date.now().toString(36)}`;
  await env.DB.prepare("UPDATE pieces SET photo_url = ?1, updated_at = ?2 WHERE id = ?3").bind(url, iso(), id).run();
  await audit(env, actor, "piece.photo", "piece:" + id, null, { bytes: buf.byteLength, type }, p.series);
  return out({ ok: true, url });
}

/* ══ Owners ══ */
async function listOwners(env, q) {
  const like = "%" + clean(q, 60).toLowerCase() + "%";
  const rows = (await env.DB.prepare(
    `SELECT w.id, w.email, w.name, w.phone, w.city, w.state, w.role, w.show_city_publicly, w.created_at,
            (SELECT GROUP_CONCAT(o.piece_id) FROM ownerships o WHERE o.owner_id = w.id AND o.to_at IS NULL) AS pieces
       FROM owners w WHERE w.deleted_at IS NULL AND (?1 = '%%' OR lower(w.email) LIKE ?1 OR lower(COALESCE(w.name,'')) LIKE ?1 OR COALESCE(w.phone,'') LIKE ?1)
      ORDER BY w.id DESC LIMIT 100`
  ).bind(like).all()).results || [];
  return { ok: true, owners: rows };
}
async function ownerDetail(env, id) {
  const w = await env.DB.prepare("SELECT id, email, name, phone, city, state, role, show_city_publicly, created_at, data_consent_at, city_consent_at FROM owners WHERE id = ?1").bind(id).first();
  if (!w) return { ok: false, reason: "unknown-owner" };
  const chain = (await env.DB.prepare(
    `SELECT o.piece_id, o.owner_no, o.from_at, o.to_at, o.acquired_via, w2.id AS owner_id, w2.email
       FROM ownerships o JOIN owners w2 ON w2.id = o.owner_id
      WHERE o.piece_id IN (SELECT piece_id FROM ownerships WHERE owner_id = ?1) ORDER BY o.piece_id, o.owner_no`
  ).bind(id).all()).results || [];
  const sessions = await env.DB.prepare("SELECT COUNT(*) AS c FROM sessions WHERE owner_id = ?1 AND revoked_at IS NULL AND expires_at > ?2").bind(id, iso()).first();
  return { ok: true, owner: w, chain, sessions: sessions ? sessions.c : 0 };
}
async function ownerUpdate(env, actor, id, b) {
  const w = await env.DB.prepare("SELECT * FROM owners WHERE id = ?1 AND deleted_at IS NULL").bind(id).first();
  if (!w) return out({ ok: false, reason: "unknown-owner" }, 404);
  const set = {};
  if (b.name !== undefined) set.name = clean(b.name, 80) || null;
  if (b.phone !== undefined) set.phone = normPhone(b.phone) || null;
  if (b.city !== undefined) set.city = clean(b.city, 60) || null;
  if (b.state !== undefined) set.state = clean(b.state, 40) || null;
  if (b.email !== undefined) {
    const e = normEmail(b.email);
    if (!/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(e)) return out({ ok: false, reason: "email" }, 400);
    if (e !== w.email && await env.DB.prepare("SELECT 1 AS x FROM owners WHERE email = ?1").bind(e).first()) return out({ ok: false, reason: "taken", why: "Another owner already signs in with that email." }, 409);
    set.email = e;
  }
  const cols = Object.keys(set);
  if (!cols.length) return out({ ok: true, unchanged: true });
  set.updated_at = iso(); cols.push("updated_at");
  await env.DB.prepare(`UPDATE owners SET ${cols.map((c, i) => `${c} = ?${i + 1}`).join(", ")} WHERE id = ?${cols.length + 1}`).bind(...cols.map(c => set[c]), id).run();
  /* A new sign-in address signs every device out. */
  if (set.email) await revokeAll(env, id);
  const pick = (o) => Object.fromEntries(cols.filter(c => c !== "updated_at").map(c => [c, o[c]]));
  await audit(env, actor, "owner.update", "owner:" + id, pick(w), pick(set));
  return out({ ok: true });
}
async function revokeOwner(env, actor, id) {
  const n = await revokeAll(env, id);
  await audit(env, actor, "owner.revoke", "owner:" + id, null, { sessions: n });
  return out({ ok: true, revoked: n });
}

/* ══ Emails ══ */
async function emails(env) {
  const rows = (await env.DB.prepare("SELECT id, template, to_email, subject, status, attempts, last_error, created_at, sent_at, next_attempt_at FROM email_outbox ORDER BY id DESC LIMIT 100").all()).results || [];
  return { ok: true, emails: rows, templates: Object.keys(LETTERS) };
}
async function testLetter(env, ctx, T, actor, b) {
  const t = String(b.template || "");
  if (!LETTERS[t]) return out({ ok: false, reason: "template" }, 400);
  const vars = { site: T.siteUrl(env), n: 7, size: 20, courier: "Delhivery", tracking: "SAMPLE123456", trackingUrl: "https://www.delhivery.com/track/package/SAMPLE123456",
    claimUrl: `${T.siteUrl(env)}/claim?t=sample`, ownerNo: 1, registeredOn: "26 October 2026", warrantyEnd: "23:59 on 24 October 2028", trackUrl: "" };
  const id = await queueLetter(env, { template: t, to: adminEmail(env), vars, dedupe: null });
  kick(env, ctx, T, [id]);
  await audit(env, actor, "email.test", "template:" + t, null, { to: adminEmail(env) });
  return out({ ok: true, to: adminEmail(env) });
}
/* The email a stage would send, rendered, for the Preview button: from a
   real order when one is named, else from sample data. */
async function preview(env, url, T) {
  const t = url.searchParams.get("t") || "";
  if (!LETTERS[t]) return new Response("No such letter.", { status: 404, headers: headers() });
  let m = sample(t, T.siteUrl(env));
  const oid = parseInt(url.searchParams.get("o") || "", 10);
  if (oid) {
    const o = await env.DB.prepare("SELECT o.*, p.number FROM orders o JOIN pieces p ON p.id = o.piece_id WHERE o.id = ?1").bind(oid).first();
    if (o) m = LETTERS[t]({ site: T.siteUrl(env), n: o.number, size: await seriesSize(env, o.series), courier: url.searchParams.get("courier") || o.courier || "the courier",
      tracking: url.searchParams.get("tracking") || o.tracking_number || "(tracking number)", trackingUrl: url.searchParams.get("url") || o.tracking_url || "",
      claimUrl: `${T.siteUrl(env)}/claim?t=(sent-with-the-email)`, ownerNo: await nextOwnerNo(env, o.piece_id), trackUrl: "",
      ...(o.return_window_ends_at ? await returnVars(env, o) : { returnDays: 7, returnEndsOn: longDay(istDay(Date.now() + 7 * 86400000)) }) });
  }
  const page = url.searchParams.get("format") === "text" ? `<pre style="white-space:pre-wrap;font:14px/1.6 ui-monospace,Menlo,monospace;padding:16px">${m.text.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</pre>` : m.html;
  return new Response(page, { headers: headers({ "Content-Type": "text/html; charset=utf-8", "X-Frame-Options": "SAMEORIGIN",
    "Content-Security-Policy": "default-src 'none'; img-src https: data:; style-src 'unsafe-inline'; frame-ancestors 'self'" }) });
}

/* ══ Settings ══ */
async function settings(env) {
  const rows = (await env.DB.prepare("SELECT key, value FROM settings").all()).results || [];
  const series = (await env.DB.prepare("SELECT code, name, size, price_paise, warranty_months, return_days, manufactured, retired_at FROM series").all()).results || [];
  const blocked = (await env.DB.prepare("SELECT id, email, phone, reason, created_at FROM blocked_buyers ORDER BY id DESC").all()).results || [];
  return { ok: true, settings: Object.fromEntries(rows.map(r => [r.key, r.value])), series, blocked, sender: "connect@thekaal.co", admin: adminEmail(env) };
}
const SETTING_KEYS = { transfers_need_approval: /^[01]$/, stage_emails: /^[01]$/, sender_name: /^.{1,40}$/, warranty_terms: /^[\s\S]{0,4000}$/, guide_video_url: /^(https:\/\/[^\s"'<>]{4,300})?$/ };
async function saveSettings(env, actor, b) {
  const changed = {};
  for (const k of Object.keys(b.settings || {})) {
    const v = String(b.settings[k]);
    if (!SETTING_KEYS[k] || !SETTING_KEYS[k].test(v)) return out({ ok: false, reason: "bad-setting", key: k }, 400);
    const before = await setting(env, k, null);
    if (before === v) continue;
    await env.DB.prepare("INSERT INTO settings (key, value, updated_at) VALUES (?1, ?2, ?3) ON CONFLICT (key) DO UPDATE SET value = ?2, updated_at = ?3").bind(k, v, iso()).run();
    changed[k] = { before, after: k === "warranty_terms" ? "(text)" : v };
  }
  if (b.series && b.series.code) {
    const s = await env.DB.prepare("SELECT * FROM series WHERE code = ?1").bind(String(b.series.code)).first();
    if (!s) return out({ ok: false, reason: "unknown-series" }, 404);
    const rd = parseInt(b.series.return_days, 10), wm = parseInt(b.series.warranty_months, 10);
    if (!(rd >= 7 && rd <= 30) || !(wm >= 12 && wm <= 60)) return out({ ok: false, reason: "bad-series", why: "Return days 7 to 30 (the law's minimum is honoured), warranty 12 to 60 months." }, 400);
    if (rd !== s.return_days || wm !== s.warranty_months) {
      await env.DB.prepare("UPDATE series SET return_days = ?1, warranty_months = ?2 WHERE code = ?3").bind(rd, wm, s.code).run();
      changed["series:" + s.code] = { before: { return_days: s.return_days, warranty_months: s.warranty_months }, after: { return_days: rd, warranty_months: wm } };
    }
  }
  if (Object.keys(changed).length) await audit(env, actor, "settings.update", "settings", null, changed);
  return out({ ok: true, changed: Object.keys(changed) });
}
async function blocked(env, actor, b) {
  if (b.remove) {
    const r = await env.DB.prepare("DELETE FROM blocked_buyers WHERE id = ?1 RETURNING email, phone, reason").bind(parseInt(b.remove, 10)).first();
    if (r) await audit(env, actor, "blocked.remove", "blocked:" + b.remove, r, null);
    return out({ ok: !!r });
  }
  const email = normEmail(b.email) || null, phone = normPhone(b.phone) || null, reason = clean(b.reason, 200);
  if (!email && !phone) return out({ ok: false, reason: "empty", why: "An email or a phone number." }, 400);
  if (reason.length < 3) return out({ ok: false, reason: "reason", why: "Say why, in a few words." }, 400);
  const r = await env.DB.prepare("INSERT INTO blocked_buyers (email, phone, reason) VALUES (?1, ?2, ?3) RETURNING id").bind(email, phone, reason).first();
  await audit(env, actor, "blocked.add", "blocked:" + r.id, null, { email, phone, reason });
  return out({ ok: true, id: r.id });
}

/* ══ Audit, export, backup ══ */
/* ══ Every owner at a glance: who holds what, and each warranty's clock ══ */
async function ownersLive(env) {
  const rows = (await env.DB.prepare(
    `SELECT w.id, w.name, w.email, w.city, w.show_city_publicly, w.show_name_publicly, o.owner_no, o.from_at, p.number, p.colorway, p.status, s.warranty_months,
            (SELECT delivered_on FROM orders x WHERE x.piece_id = p.id AND x.delivered_on IS NOT NULL ORDER BY x.id LIMIT 1) AS delivered_on,
            (SELECT COUNT(*) FROM requests r WHERE r.piece_id = p.id AND r.status IN ('open','info_needed')) AS open_requests
       FROM ownerships o JOIN owners w ON w.id = o.owner_id JOIN pieces p ON p.id = o.piece_id JOIN series s ON s.code = o.series
      WHERE o.to_at IS NULL AND w.deleted_at IS NULL ORDER BY p.number`
  ).all()).results || [];
  return { ok: true, now: Date.now(), owners: rows.map(r => {
    const w = warrantyWindow(r.delivered_on, r.warranty_months);
    return { id: r.id, name: r.name || "", email: r.email, city: r.city || "", n: r.number, colorway: r.colorway, ownerNo: r.owner_no, since: r.from_at,
      status: r.status, openRequests: r.open_requests, cityPublic: !!r.show_city_publicly, initialsPublic: !!r.show_name_publicly,
      warranty: w ? { startMs: w.startMs, endMs: w.endMs, endDay: w.endDay } : null };
  }) };
}

/* ══ Phone alerts ══ */
async function pushRoute(request, env, s, actor, what) {
  const method = request.method;
  if (!env.KAAL_STATE) return out({ ok: false, why: "No store on this worker." }, 503);
  if (method === "GET" && what === "state") {
    const [v, subs, prefs] = await Promise.all([vapidKeys(env), subsOf(env), prefsOf(env)]);
    return out({ ok: true, key: v.pub, devices: subs.map(x => ({ device: x.device, at: x.at, id: x.endpoint.slice(-12) })), endpoints: subs.map(x => x.endpoint), prefs, kinds: KINDS });
  }
  if (method !== "POST") return out({ ok: false, reason: "not-found" }, 404);
  const b = await body(request) || {};
  if (what === "subscribe") {
    const r = await subscribe(env, b.sub, deviceLabel(request.headers.get("User-Agent")));
    if (r.ok) await audit(env, actor, "push.subscribe", "push", null, { devices: r.devices });
    return out(r, r.ok ? 200 : 400);
  }
  if (what === "unsubscribe") { const r = await unsubscribe(env, b.endpoint ? String(b.endpoint) : ""); await audit(env, actor, "push.unsubscribe", "push", null, r); return out(r); }
  if (what === "prefs") return out({ ok: true, prefs: await savePrefs(env, b.prefs || {}) });
  if (what === "test") {
    const n = await notifyOwner(env, { kind: "sale", title: "KAAL · phone alerts are on", body: "This is how a sale will arrive: the number, the amount, one tap to the order.", url: "/control#today", tag: "test" });
    return out({ ok: n > 0, sent: n, why: n ? "" : "No device took it. Turn alerts on again on this phone." });
  }
  return out({ ok: false, reason: "not-found" }, 404);
}

/* ══ Activity: everything, as it happens ══
   The visitors' own steps (the Stats object keeps them), and every change
   made by you, the owners and the system (the audit log), on one line of
   time, newest first. `since` is a moment in ms; `f` narrows it. */
const ACT_MONEY = /^(paid|pay_failed|pay_closed|checkout)$/, ACT_INTENT = /^(number|dial|early_dial|caseback_view|details|details_closed|gift|deeplink|ctx_cta|hero|hero_complete|film|view|list)$/;
async function activity(env, T, q) {
  const now = Date.now(), since = Math.max(now - 14 * 86400000, parseInt(q.get("since"), 10) || now - 86400000), f = q.get("f") || "all";
  const wantVisitors = f !== "you" && f !== "system" && f !== "owners";
  const [vis, aud] = await Promise.all([
    wantVisitors && T.activity ? T.activity("since=" + since + "&lim=300") : { rows: [] },
    f === "money" || f === "intent" || f === "visits" ? { results: [] } : env.DB.prepare("SELECT id, at, actor, action, target, after FROM audit_log WHERE at >= ?1 ORDER BY id DESC LIMIT 200").bind(new Date(since).toISOString()).all()
  ]);
  let rows = (vis.rows || []).map(r => Object.assign({ src: "visitor" }, r));
  if (f === "money") rows = rows.filter(r => ACT_MONEY.test(r.e));
  else if (f === "intent") rows = rows.filter(r => ACT_INTENT.test(r.e) || ACT_MONEY.test(r.e));
  else if (f === "visits") rows = rows.filter(r => r.e === "visit" || r.e === "page");
  for (const a of aud.results || []) {
    const who = /^admin:/.test(a.actor) ? "you" : /^owner:/.test(a.actor) ? "owners" : "system";
    if (f !== "all" && f !== who) continue;
    rows.push({ src: who, t: Date.parse(a.at), e: a.action, txt: auditText(a), target: a.target || "" });
  }
  rows.sort((a, b) => b.t - a.t);
  return { ok: true, now, since, rows: rows.slice(0, 300) };
}
const AUDIT_WORDS = {
  "order.stage": "Order moved on", "order.correct": "Order corrected without email", "order.returned": "Marked returned",
  "order.refunded": "Refunded", "order.refund.failed": "Refund failed", "order.past_sale": "A past sale recorded", "order.duplicate": "Second payment for one watch",
  "order.link.resend": "Registration link sent", "order.link.regenerate": "New registration link sent", "order.link.whatsapp": "Registration link made for WhatsApp",
  "piece.update": "Piece changed", "piece.sale": "On sale or kept back", "piece.photo": "Photograph added", "piece.placed": "Piece placed with an order",
  "owner.update": "Owner's details changed", "owner.revoke": "Owner signed out everywhere", "owner.register": "An owner registered their piece", "owner.recovery": "Owner recovery",
  "auth.passcode": "Command centre opened with the passcode", "auth.code": "Signed in with an emailed code", "auth.revoke_all": "Command centre signed out everywhere",
  "registry.import": "Brought in from Razorpay", "registry.import.asked": "Import asked for", "settings.update": "Settings changed",
  "email.retry": "Email sent again", "email.test": "Test email sent", "push.subscribe": "Phone alerts turned on", "push.unsubscribe": "Phone alerts turned off",
  "request.new": "An owner asked for something", "transfer.start": "Transfer started", "transfer.accept": "Transfer accepted", "transfer.cancel": "Transfer cancelled",
  "transfer.complete": "Transfer completed", "transfer.reject": "Transfer refused", "courier.alert": "Courier alert", "courier.unmatched": "Courier event matched to no order",
  "blocked.add": "Buyer blocked", "blocked.remove": "Buyer unblocked", "backup.download": "Backup downloaded",
  "followup.send": "Follow-up note sent, approved by you", "followup.skip": "Follow-up skipped", "followup.mode": "Follow-up mode changed", "followup.sample": "Sample follow-up written"
};
function auditText(a) {
  let after = {};
  try { after = JSON.parse(a.after || "{}") || {}; } catch (e) { after = {}; }
  const base = AUDIT_WORDS[a.action] || (/^request\./.test(a.action) ? "Request " + a.action.slice(8).replace(/_/g, " ") : a.action.replace(/[._]/g, " "));
  const bits = [];
  if (after.status) bits.push(String(after.status).replace("_", " "));
  if (after.to) bits.push("to " + String(after.to).slice(0, 40));
  if (after.reason) bits.push(String(after.reason).slice(0, 80));
  if (after.site) bits.push("site file: " + after.site);
  const piece = /^piece:(S\d{2}-(\d{2}))$/.exec(a.target || "");
  if (a.action === "piece.sale" && piece) {
    const site = after.site === "ok" || after.site === "already" ? "" : after.site === "skipped" ? " (staging)" : " · the site file is behind";
    return `No. ${piece[2]} ${after.status === "available" ? "put on sale" : "kept back"}${after.reason ? " · " + String(after.reason).slice(0, 80) : ""}${site}`;
  }
  return base + (piece ? " · No. " + piece[2] : "") + (bits.length ? " · " + bits.join(", ") : "");
}

async function auditList(env) {
  const rows = (await env.DB.prepare("SELECT id, at, actor, action, target, before, after FROM audit_log ORDER BY id DESC LIMIT 300").all()).results || [];
  return { ok: true, audit: rows };
}
function csvCell(v) {
  let s = String(v == null ? "" : v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
async function exportCsv(env, what) {
  const sql = {
    orders: "SELECT id, series, piece_id, status, cancel_reason, buyer_name, email, phone, address_line1, address_line2, city, state, pincode, gift, gift_note, amount_paise, razorpay_order_id, razorpay_payment_id, paid_at, inspected_at, packed_at, dispatched_at, courier, tracking_number, tracking_url, delivered_on, return_window_ends_at, registered_at, refund_id, refunded_at, paid_via, paid_ref, paid_note FROM orders ORDER BY id",
    owners: "SELECT id, email, name, phone, city, state, show_city_publicly, role, data_consent_at, city_consent_at, created_at FROM owners WHERE deleted_at IS NULL ORDER BY id",
    pieces: "SELECT p.id, p.series, p.number, p.colorway, p.status, p.photo_url, p.notes, r.state, r.owner_no, r.owner_since FROM pieces p JOIN public_registry r ON r.series = p.series AND r.number = p.number ORDER BY p.series, p.number"
  }[what];
  const rows = (await env.DB.prepare(sql).all()).results || [];
  const cols = rows.length ? Object.keys(rows[0]) : [];
  const text = "﻿" + [cols, ...rows.map(r => cols.map(c => r[c]))].map(r => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
  return new Response(text, { headers: headers({ "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="kaal-${what}-${istDay()}.csv"` }) });
}
/* ── Shiprocket's bulk order file (Orders, Add Order, Bulk Upload) ──
   One order per watch, so each has its own tracking number, and its Order
   Id is "KAAL-S01-04": the form courier.js reads back from Shiprocket's
   tracking, so each piece's Dispatched and Delivered follow on their own.
   Prepaid, the address and phone as the order has them, Shiprocket's own
   messages off (KAAL writes its own), the box as given and kept for next
   time. Only a paid order not yet with a courier, with a full address: any
   number that is not is refused by name, and no file is made, so a half
   file is never uploaded. No byte-order mark: Shiprocket reads the first
   header by its name. Each download is in the audit log. */
const SR_HEAD = ["*Order Id", "Order Date as dd-mm-yyyy hh:MM", "*Channel", "*Payment Method(COD/Prepaid)", "*Customer First Name", "Customer Last Name",
  "Email (Optional)", "*Customer Mobile", "Customer Alternate Mobile", "*Shipping Address Line 1", "Shipping Address Line 2", "*Shipping Address Country",
  "*Shipping Address State", "*Shipping Address City", "*Shipping Address Postcode", "Billing Address Line 1", "Billing Address Line 2",
  "Billing Address Country", "Billing Address State", "Billing Address City", "Billing Address Postcode", "*Master SKU", "*Product Name",
  "*Product Quantity", "Tax %", "*Selling Price(Per Unit Item, Inclusive of Tax)", "Discount(Per Unit Item)", "Shipping Charges(Per Order)",
  "COD Charges(Per Order)", "Gift Wrap Charges(Per Order)", "Total Discount (Per Order)", "*Length (cm)", "*Breadth (cm)", "*Height (cm)",
  "*Weight Of Shipment(kg)", "Send Notification(True/False)", "Comment", "HSN Code", "Location Id", "Reseller Name", "Company Name", "latitude",
  "longitude", "Verified Order", "Is documents", "Order Type", "Order tag"];
const SHIPPABLE = ["placed", "inspected", "packed"];
export function srMobile(v) {
  let d = String(v == null ? "" : v).replace(/\D/g, "");
  if (d.length === 12 && d.startsWith("91")) d = d.slice(2);
  else if (d.length === 11 && d.startsWith("0")) d = d.slice(1);
  return /^[6-9]\d{9}$/.test(d) ? d : "";
}
export function srDate(isoAt) {
  const ms = Date.parse(isoAt || "");
  if (!(ms > 0)) return "";
  const t = new Date(ms + 5.5 * 3600000).toISOString();
  return `${t.slice(8, 10)}-${t.slice(5, 7)}-${t.slice(0, 4)} ${t.slice(11, 16)}`;
}
async function shiprocketCsv(env, actor, url) {
  const q = url.searchParams;
  const say = (msg, status) => new Response(msg + "\n", { status: status || 400, headers: headers({ "Content-Type": "text/plain; charset=utf-8" }) });
  const nums = [...new Set(String(q.get("n") || "").split(/[^0-9]+/).filter(Boolean).map(Number))].filter(n => n >= 1 && n <= 99).sort((a, b) => a - b);
  if (!nums.length) return say("Say which numbers go in the file, for example: 4, 8");
  const given = ["l", "b", "h", "kg"].some(k => String(q.get(k) || "").trim());
  let box = { l: q.get("l"), b: q.get("b"), h: q.get("h"), kg: q.get("kg") };
  if (!given) { try { box = JSON.parse(await setting(env, "ship_box", "null")) || {}; } catch (e) { box = {}; } }
  const dim = (v, max) => { const x = parseFloat(String(v == null ? "" : v).trim().replace(",", ".")); return x > 0 && x <= max ? Math.round(x * 1000) / 1000 : 0; };
  const L = dim(box.l, 200), B = dim(box.b, 200), H = dim(box.h, 200), KG = dim(box.kg, 30);
  if (!(L && B && H && KG)) return say("Shiprocket needs the box: length, breadth and height in cm, and the packed weight in kg. Fill all four (they are kept for next time).");

  const rows = (await env.DB.prepare(
    `SELECT o.*, p.number, p.colorway FROM orders o JOIN pieces p ON p.id = o.piece_id
      WHERE p.series = ?1 AND p.number IN (${nums.map((_, i) => "?" + (i + 2)).join(",")}) AND o.status NOT IN ('cancelled','returned') ORDER BY p.number, o.id DESC`
  ).bind(SERIES, ...nums).all()).results || [];
  const problems = [], lines = [];
  for (const n of nums) {
    const o = rows.find(r => r.number === n), no = "No. " + pad2(n);
    if (!o) { problems.push(`${no} has no paid order.`); continue; }
    if (SHIPPABLE.indexOf(o.status) < 0) { problems.push(`${no} is already ${o.status}${o.tracking_number ? " (tracking " + o.tracking_number + ")" : ""}: it is not shipped again.`); continue; }
    if (!(o.amount_paise > 0)) { problems.push(`${no} is a house order of Rs 0, not a sale to ship.`); continue; }
    const mobile = srMobile(o.phone), pin = String(o.pincode || "").replace(/\s/g, "");
    const miss = [!String(o.buyer_name || "").trim() && "name", !String(o.address_line1 || "").trim() && "address", !String(o.city || "").trim() && "city",
      !String(o.state || "").trim() && "state", !/^[1-9]\d{5}$/.test(pin) && "6-digit pincode", !mobile && "10-digit mobile"].filter(Boolean);
    if (miss.length) { problems.push(`${no}'s order is missing its ${miss.join(", ")}. Add it on the order first.`); continue; }
    const name = String(o.buyer_name).trim().split(/\s+/);
    const row = {
      "*Order Id": `KAAL-${SERIES}-${pad2(n)}`, "Order Date as dd-mm-yyyy hh:MM": srDate(o.paid_at), "*Channel": "CUSTOM", "*Payment Method(COD/Prepaid)": "Prepaid",
      "*Customer First Name": name[0], "Customer Last Name": name.slice(1).join(" "), "Email (Optional)": o.email || "", "*Customer Mobile": mobile,
      "*Shipping Address Line 1": String(o.address_line1).trim(), "Shipping Address Line 2": String(o.address_line2 || "").trim(), "*Shipping Address Country": "India",
      "*Shipping Address State": String(o.state).trim(), "*Shipping Address City": String(o.city).trim(), "*Shipping Address Postcode": pin,
      "*Master SKU": `KAAL-${SERIES}-${pad2(n)}`, "*Product Name": `KAAL Series ${SERIES.slice(1)}, No. ${pad2(n)}${o.colorway ? " (" + o.colorway + ")" : ""}`,
      "*Product Quantity": 1, "*Selling Price(Per Unit Item, Inclusive of Tax)": String(o.amount_paise / 100),
      "*Length (cm)": L, "*Breadth (cm)": B, "*Height (cm)": H, "*Weight Of Shipment(kg)": KG, "Send Notification(True/False)": "False",
      "Order tag": `KAAL ${SERIES}`
    };
    lines.push(SR_HEAD.map(h => row[h] == null ? "" : row[h]));
  }
  if (problems.length) return say("No file was made, so nothing half-done reaches Shiprocket:\n\n" + problems.join("\n"), 409);
  if (given) await env.DB.prepare("INSERT INTO settings (key, value, updated_at) VALUES ('ship_box', ?1, ?2) ON CONFLICT (key) DO UPDATE SET value = ?1, updated_at = ?2")
    .bind(JSON.stringify({ l: L, b: B, h: H, kg: KG }), iso()).run();
  await audit(env, actor, "export.shiprocket", "orders", null, { numbers: nums, box: { l: L, b: B, h: H, kg: KG } });
  const text = [SR_HEAD, ...lines].map(r => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
  return new Response(text, { headers: headers({ "Content-Type": "text/csv; charset=utf-8",
    "Content-Disposition": `attachment; filename="kaal-shiprocket-${nums.map(pad2).join("-")}-${istDay()}.csv"` }) });
}
/* Everything the registry holds, as one JSON file, except what must
   never leave it: sign-in codes, sessions and the authenticator secret. */
async function backup(env, actor) {
  const tables = ["series", "pieces", "orders", "owners", "ownerships", "claim_tokens", "transfer_requests", "requests", "service_log", "email_outbox", "audit_log", "blocked_buyers", "settings"];
  const dump = { made_at: iso(), tables: {} };
  for (const t of tables) {
    let rows = (await env.DB.prepare(`SELECT * FROM ${t}`).all()).results || [];
    if (t === "owners") rows = rows.map(r => Object.assign({}, r, { totp_secret_enc: r.totp_secret_enc ? "(withheld)" : null }));
    dump.tables[t] = rows;
  }
  await audit(env, actor, "backup.download", "registry", null, { tables: tables.length });
  return new Response(JSON.stringify(dump, null, 1), { headers: headers({ "Content-Type": "application/json", "Content-Disposition": `attachment; filename="kaal-registry-${istDay()}.json"` }) });
}
