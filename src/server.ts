import * as fs from "fs";
import * as http from "http";
import * as path from "path";

// Tiny chat/P&L UI server — no dependencies. Serves src/chat-ui/index.html
// and /api/state (state.json written by the paper loop).
const PORT = Number(process.env.UI_PORT || 3000);
const STATE_PATH = path.join(__dirname, "..", "state.json");
// tsc does not copy .html into dist/, so resolve src/chat-ui first, dist/chat-ui as fallback.
const UI_PATH = fs.existsSync(path.join(__dirname, "..", "src", "chat-ui", "index.html"))
  ? path.join(__dirname, "..", "src", "chat-ui", "index.html")
  : path.join(__dirname, "chat-ui", "index.html");

const server = http.createServer((req, res) => {
  if (req.url === "/api/state") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(fs.existsSync(STATE_PATH) ? fs.readFileSync(STATE_PATH) : "{}");
    return;
  }
  res.writeHead(200, { "content-type": "text/html" });
  res.end(fs.readFileSync(UI_PATH));
});
server.listen(PORT, () => console.log(`Gogo HSK UI on http://localhost:${PORT} — /api/state for live positions/P&L`));
