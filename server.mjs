import http from "node:http";
import fs from "node:fs";
import path from "node:path";

const PORT = Number(process.env.PORT || 8787);
const DATA_DIR = process.env.DATA_DIR || path.join(process.cwd(), "data");
const STORE_FILE = path.join(DATA_DIR, "store.json");
const API_KEY = String(process.env.ATENDE_API_KEY || "").trim();

function ensureStore() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (!fs.existsSync(STORE_FILE)) {
    const initial = {
      version: 0,
      updatedAt: "",
      solicitacoes: [],
      config: {},
    };
    fs.writeFileSync(STORE_FILE, JSON.stringify(initial, null, 2), "utf8");
  }
}

function readStore() {
  ensureStore();
  try {
    const raw = fs.readFileSync(STORE_FILE, "utf8");
    const parsed = JSON.parse(raw);
    return {
      version: Number(parsed.version || 0),
      updatedAt: String(parsed.updatedAt || ""),
      solicitacoes: Array.isArray(parsed.solicitacoes) ? parsed.solicitacoes : [],
      config: parsed.config && typeof parsed.config === "object" ? parsed.config : {},
    };
  } catch {
    return { version: 0, updatedAt: "", solicitacoes: [], config: {} };
  }
}

function writeStore(next) {
  ensureStore();
  const payload = {
    version: Number(next.version || 0),
    updatedAt: String(next.updatedAt || new Date().toISOString()),
    solicitacoes: Array.isArray(next.solicitacoes) ? next.solicitacoes : [],
    config: next.config && typeof next.config === "object" ? next.config : {},
  };
  fs.writeFileSync(STORE_FILE, JSON.stringify(payload, null, 2), "utf8");
  return payload;
}

function bumpStore(mutator) {
  const current = readStore();
  const next = mutator(current) || current;
  next.version = Number(current.version || 0) + 1;
  next.updatedAt = new Date().toISOString();
  return writeStore(next);
}

function corsHeaders() {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, PUT, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, X-Atende-Key, X-Atende-Token",
    "Cache-Control": "no-store",
  };
}

function sendJson(res, status, body) {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  res.writeHead(status, {
    ...corsHeaders(),
    "Content-Type": "application/json; charset=utf-8",
  });
  res.end(text);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      if (!raw.trim()) {
        resolve(null);
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch (error) {
        reject(error);
      }
    });
    req.on("error", reject);
  });
}

function isAuthorized(req) {
  if (!API_KEY) return true;
  const header = String(req.headers["x-atende-key"] || "").trim();
  return header === API_KEY;
}

function mergeSolicitacao(items, incoming) {
  const list = [...items];
  const incomingId = String(incoming.id || "");
  const index = list.findIndex((item) => String(item.id) === incomingId);
  if (index >= 0) {
    list[index] = incoming;
  } else {
    list.unshift(incoming);
  }
  return list;
}

function updateExisting(items, incomingItems) {
  const map = new Map(items.map((item) => [String(item.id), item]));
  for (const item of incomingItems) {
    if (!item || !item.id) continue;
    const id = String(item.id);
    if (map.has(id)) {
      map.set(id, item);
    }
  }
  return Array.from(map.values());
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
  const pathname = url.pathname.toLowerCase();

  if (req.method === "OPTIONS") {
    res.writeHead(204, corsHeaders());
    res.end();
    return;
  }

  if (pathname === "/api/ping") {
    sendJson(res, 200, { ok: true });
    return;
  }

  if (!isAuthorized(req)) {
    sendJson(res, 401, { error: "nao_autorizado" });
    return;
  }

  if (pathname === "/api/solicitacoes") {
    if (req.method === "GET") {
      const store = readStore();
      sendJson(res, 200, {
        version: store.version,
        updatedAt: store.updatedAt,
        solicitacoes: store.solicitacoes,
      });
      return;
    }

    if (req.method === "POST") {
      try {
        const item = await readBody(req);
        if (!item || typeof item !== "object") {
          sendJson(res, 400, { error: "expected_object" });
          return;
        }
        if (!item.id || !item.protocolo) {
          sendJson(res, 400, { error: "invalid_item" });
          return;
        }
        if (String(item.origem) !== "cliente") {
          sendJson(res, 403, { error: "origem_invalida" });
          return;
        }

        const store = readStore();
        const duplicate = store.solicitacoes.find(
          (entry) =>
            String(entry.protocolo) === String(item.protocolo) &&
            String(entry.id) !== String(item.id)
        );
        if (duplicate) {
          sendJson(res, 409, { error: "protocolo_duplicado" });
          return;
        }

        const saved = bumpStore((current) => ({
          ...current,
          solicitacoes: mergeSolicitacao(current.solicitacoes, item),
        }));

        sendJson(res, 200, {
          ok: true,
          version: saved.version,
          updatedAt: saved.updatedAt,
          id: String(item.id),
        });
      } catch {
        sendJson(res, 400, { error: "invalid_json" });
      }
      return;
    }

    if (req.method === "PUT") {
      try {
        const incoming = await readBody(req);
        if (!Array.isArray(incoming)) {
          sendJson(res, 400, { error: "expected_array" });
          return;
        }

        const saved = bumpStore((current) => ({
          ...current,
          solicitacoes: updateExisting(current.solicitacoes, incoming),
        }));

        sendJson(res, 200, {
          ok: true,
          version: saved.version,
          updatedAt: saved.updatedAt,
          total: saved.solicitacoes.length,
        });
      } catch {
        sendJson(res, 400, { error: "invalid_json" });
      }
      return;
    }
  }

  if (pathname === "/api/config") {
    if (req.method === "GET") {
      const store = readStore();
      sendJson(res, 200, store.config || {});
      return;
    }

    if (req.method === "PUT") {
      try {
        const cfg = await readBody(req);
        if (!cfg || typeof cfg !== "object") {
          sendJson(res, 400, { error: "expected_object" });
          return;
        }
        bumpStore((current) => ({
          ...current,
          config: cfg,
        }));
        sendJson(res, 200, { ok: true });
      } catch {
        sendJson(res, 400, { error: "invalid_json" });
      }
      return;
    }
  }

  sendJson(res, 404, { error: "not_found" });
});

ensureStore();
server.listen(PORT, "0.0.0.0", () => {
  console.log(`Atende Crédito cloud hub em http://0.0.0.0:${PORT}`);
});
