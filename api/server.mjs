// The website's contact form. POST /api/contact with JSON
// {name, email, company, message, hp}. Sends the message to the team's inbox
// through Resend, with reply-to set to the sender. No dependencies.
import http from "node:http";

const PORT = Number(process.env.PORT || 8080);
const KEY = process.env.RESEND_API_KEY || "";
const TO = process.env.CONTACT_TO || "hello@sunlitfutures.com";
const FROM = process.env.CONTACT_FROM || "Sunlit website <noreply@sunlitfutures.com>";
const ORIGINS = new Set((process.env.CONTACT_ORIGINS ||
  "https://sunlitfutures.com,https://www.sunlitfutures.com,https://staging.sunlitfutures.com").split(","));

// Limits: 5 sends per address per 10 minutes, 200 a day for the whole site.
const perIp = new Map();
let day = { start: Date.now(), n: 0 };
function allowed(ip) {
  const now = Date.now();
  if (now - day.start > 86_400_000) day = { start: now, n: 0 };
  if (day.n >= 200) return false;
  const hits = (perIp.get(ip) || []).filter(t => now - t < 600_000);
  if (hits.length >= 5) { perIp.set(ip, hits); return false; }
  hits.push(now); perIp.set(ip, hits); day.n++;
  return true;
}
setInterval(() => { const now = Date.now(); for (const [ip, h] of perIp) if (!h.some(t => now - t < 600_000)) perIp.delete(ip); }, 600_000).unref();

const esc = s => String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const clean = (v, max) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const EMAIL = /^[^\s@<>()",;:]+@[^\s@<>()",;:]+\.[a-z]{2,}$/i;

function send(res, code, body, origin) {
  const h = { "content-type": "application/json", "cache-control": "no-store", vary: "Origin" };
  if (origin && ORIGINS.has(origin)) {
    h["access-control-allow-origin"] = origin;
    h["access-control-allow-methods"] = "POST, OPTIONS";
    h["access-control-allow-headers"] = "content-type";
    h["access-control-max-age"] = "600";
  }
  res.writeHead(code, h);
  res.end(body === null ? "" : JSON.stringify(body));
}

http.createServer((req, res) => {
  const origin = req.headers.origin || "";
  if (req.url !== "/api/contact") return send(res, 404, { error: "Not found." }, origin);
  if (req.method === "OPTIONS") return send(res, ORIGINS.has(origin) ? 204 : 403, null, origin);
  if (req.method !== "POST") return send(res, 405, { error: "Use POST." }, origin);
  // Browsers always send Origin on a POST; a request without one is a script.
  if (!ORIGINS.has(origin)) return send(res, 403, { error: "Not allowed from this site." }, origin);

  let raw = "";
  req.setEncoding("utf8");
  req.on("data", c => { raw += c; if (raw.length > 20_000) req.destroy(); });
  req.on("end", async () => {
    let d;
    try { d = JSON.parse(raw || "{}"); } catch { return send(res, 400, { error: "Send JSON." }, origin); }
    if (!d || typeof d !== "object" || Array.isArray(d)) return send(res, 400, { error: "Send JSON." }, origin);
    // A filled hidden field means a bot. Say yes and send nothing.
    if (clean(d.hp, 200)) return send(res, 200, { ok: true }, origin);
    const name = clean(d.name, 200), email = clean(d.email, 254), company = clean(d.company, 200), message = clean(d.message, 5000);
    if (!EMAIL.test(email)) return send(res, 400, { error: "Enter a valid email address." }, origin);
    if (!message) return send(res, 400, { error: "Write a message." }, origin);
    // Caddy appends the real client address last; earlier entries can be forged.
    const ip = String(req.headers["x-forwarded-for"] || req.socket.remoteAddress || "").split(",").pop().trim();
    if (!allowed(ip)) return send(res, 429, { error: "Too many messages. Try again in a few minutes." }, origin);
    if (!KEY) { console.log("contact (no mail key set):", JSON.stringify({ name, email, company, len: message.length })); return send(res, 200, { ok: true }, origin); }

    const who = name || email;
    const text = `${message}\n\n---\nName: ${name || "(none)"}\nEmail: ${email}\nCompany: ${company || "(none)"}\nSent from the contact form on ${origin || "sunlitfutures.com"}`;
    const html = `<p style="white-space:pre-wrap">${esc(message)}</p><hr><p>Name: ${esc(name || "(none)")}<br>Email: ${esc(email)}<br>Company: ${esc(company || "(none)")}<br>Sent from the contact form on ${esc(origin || "sunlitfutures.com")}</p>`;
    try {
      const r = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { authorization: `Bearer ${KEY}`, "content-type": "application/json" },
        body: JSON.stringify({ from: FROM, to: [TO], reply_to: email, subject: `Website message from ${who}`.slice(0, 200), text, html }),
      });
      if (!r.ok) { console.error("resend", r.status, (await r.text()).slice(0, 300)); return send(res, 502, { error: "The message didn't send. Email hello@sunlitfutures.com instead." }, origin); }
      console.log("contact sent", new Date().toISOString(), company ? "with company" : "");
      send(res, 200, { ok: true }, origin);
    } catch (e) {
      console.error("resend", e.message);
      send(res, 502, { error: "The message didn't send. Email hello@sunlitfutures.com instead." }, origin);
    }
  });
}).listen(PORT, () => console.log(`contact form on :${PORT}`));

// One bad request must never take the form down.
process.on("uncaughtException", e => console.error("uncaught", e && e.stack || e));
process.on("unhandledRejection", e => console.error("unhandled", e && e.stack || e));
