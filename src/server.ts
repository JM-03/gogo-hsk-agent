import * as fs from "fs";
import * as http from "http";
import * as path from "path";

// Tiny chat/P&L UI server — no dependencies. Serves src/chat-ui/index.html,
// /api/state (state.json written by the paper loop), /api/config (risk limits
// the user can adjust live — the loop re-reads them every cycle), and
// /api/kill + /api/rearm (persisted kill switch in risk-state.json).
const PORT = Number(process.env.UI_PORT || 3000);
const STATE_PATH = path.join(__dirname, "..", "state.json");
const CONFIG_PATH = path.join(__dirname, "..", "risk-config.json");
const RISK_STATE_PATH = path.join(__dirname, "..", "risk-state.json");
// tsc does not copy .html into dist/, so resolve src/chat-ui first, dist/chat-ui as fallback.
const UI_PATH = fs.existsSync(path.join(__dirname, "..", "src", "chat-ui", "index.html"))
  ? path.join(__dirname, "..", "src", "chat-ui", "index.html")
  : path.join(__dirname, "chat-ui", "index.html");

const DEFAULT_CONFIG = { maxTradeUsdt: 25, dailyLossLimitUsdt: 50, maxExposureUsdt: 150, maxSlippageBps: 250 };

function readJson(p: string, fallback: unknown): unknown {
  try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch { return fallback; }
}
function writeJson(p: string, v: unknown): void {
  fs.writeFileSync(p, JSON.stringify(v, null, 2));
}
function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    let b = "";
    req.on("data", (c: Buffer) => { b += c.toString(); });
    req.on("end", () => resolve(b));
  });
}

const server = http.createServer(async (req, res) => {
  const send = (code: number, body: unknown, type = "application/json") => {
    res.writeHead(code, { "content-type": type });
    res.end(typeof body === "string" ? body : JSON.stringify(body));
  };
  if (req.url === "/api/state") return send(200, readJson(STATE_PATH, {}));
  if (req.url === "/api/config" && req.method === "GET") return send(200, readJson(CONFIG_PATH, DEFAULT_CONFIG));
  if (req.url === "/api/config" && req.method === "POST") {
    try {
      const j = JSON.parse(await readBody(req)) as Record<string, number>;
      const cfg = {
        maxTradeUsdt: Math.min(Math.max(1, Number(j.maxTradeUsdt) || 25), 25), // on-chain cap is $25
        dailyLossLimitUsdt: Math.min(Math.max(5, Number(j.dailyLossLimitUsdt) || 50), 500),
        maxExposureUsdt: Math.min(Math.max(25, Number(j.maxExposureUsdt) || 150), 500),
        maxSlippageBps: Math.min(Math.max(50, Number(j.maxSlippageBps) || 250), 500),
      };
      writeJson(CONFIG_PATH, cfg);
      return send(200, { ok: true, config: cfg });
    } catch { return send(400, { ok: false, error: "bad json" }); }
  }
  if (req.url === "/api/kill" && req.method === "POST") {
    const st = readJson(RISK_STATE_PATH, {}) as Record<string, unknown>;
    writeJson(RISK_STATE_PATH, { ...st, killed: true, killReason: "manual kill from UI", date: new Date().toISOString().slice(0, 10) });
    return send(200, { ok: true, killed: true });
  }
  if (req.url === "/api/rearm" && req.method === "POST") {
    const st = readJson(RISK_STATE_PATH, {}) as Record<string, unknown>;
    writeJson(RISK_STATE_PATH, { ...st, killed: false, killReason: null, date: new Date().toISOString().slice(0, 10) });
    return send(200, { ok: true, killed: false });
  }
  res.writeHead(200, { "content-type": "text/html" });
  res.end(fs.readFileSync(UI_PATH));
});
server.listen(PORT, () => console.log(`Gogo HSK UI on http://localhost:${PORT} — /api/state for live positions/P&L, /api/config to adjust risk limits`));
