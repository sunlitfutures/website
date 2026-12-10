// Local preview with live reload: serves public/ on 127.0.0.1 and reloads
// the open page whenever a file changes. No dependencies.
// Usage: [HOSTS=127.0.0.1,100.x.y.z] node dev.mjs [port]   (default 4173)
// From a laptop: ssh -N -L 4173:127.0.0.1:4173 <this server>, then open http://localhost:4173
import http from "node:http";
import fs from "node:fs";
import path from "node:path";

const root = path.join(path.dirname(new URL(import.meta.url).pathname), "public");
const port = Number(process.argv[2] || 4173);
const types = { ".html": "text/html; charset=utf-8", ".css": "text/css", ".js": "text/javascript", ".mjs": "text/javascript", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".ico": "image/x-icon", ".woff2": "font/woff2", ".csv": "text/csv" };
const clients = new Set();
const reload = `<script>new EventSource("/__reload").onmessage = () => location.reload();</script>`;

let timer;
fs.watch(root, { recursive: true }, () => {
  clearTimeout(timer);
  timer = setTimeout(() => { for (const c of clients) c.write("data: reload\n\n"); }, 80);
});

const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://x");
  if (url.pathname === "/__reload") {
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store" });
    res.write(": hi\n\n");
    clients.add(res);
    req.on("close", () => clients.delete(res));
    return;
  }
  let file = path.normalize(path.join(root, decodeURIComponent(url.pathname)));
  if (!file.startsWith(root)) { res.writeHead(403).end(); return; }
  if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, "index.html");
  if (!fs.existsSync(file) && fs.existsSync(file + ".html")) file += ".html";
  if (!fs.existsSync(file)) { res.writeHead(404, { "content-type": "text/plain" }).end("Not found"); return; }
  const ext = path.extname(file);
  let body = fs.readFileSync(file);
  if (ext === ".html") body = body.toString().replace("</body>", reload + "</body>");
  res.writeHead(200, { "content-type": types[ext] || "application/octet-stream", "cache-control": "no-store" });
  res.end(body);
});
// HOSTS: addresses to listen on, comma separated (default 127.0.0.1). A
// private network address (like Tailscale's) lets a laptop open it directly.
for (const host of (process.env.HOSTS || "127.0.0.1").split(",")) {
  const s = host === "127.0.0.1" ? server : http.createServer((req, res) => server.emit("request", req, res));
  s.listen(port, host, () => console.log(`preview on http://${host}:${port}`));
}
