// 生成文件，不要手改。源码在 src/host.ts，改完运行 npm run build:host。
// src/core/logger.ts
import { appendFileSync, readdirSync, rmSync, statSync, unlinkSync } from "node:fs";
import { join as join2 } from "node:path";

// src/core/store.ts
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
function dshHome() {
  return process.env.DSH_HOME || join(homedir(), ".dsh");
}
function dataDir(...parts) {
  const base = process.env.LUMA_DATA_DIR || join(dshHome(), "plugins-data", "luma");
  return join(base, ...parts);
}
function configFile() {
  return dataDir("config.json");
}
function ensureDir(path) {
  mkdirSync(path, { recursive: true });
  return path;
}
function readJson(file, fallback) {
  try {
    let text = readFileSync(file, "utf8");
    if (text.charCodeAt(0) === 65279) text = text.slice(1);
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}
function writeJson(file, value) {
  ensureDir(dirname(file));
  const tmp = `${file}.tmp-${process.pid}`;
  writeFileSync(tmp, JSON.stringify(value, null, 2), "utf8");
  renameSync(tmp, file);
}

// src/core/redact.ts
var PATTERNS = [
  // Authorization: Bearer xxx（要先于下面的 key=value，否则只剩 "Bearer" 被抹掉）
  [/(Authorization["']?\s*[:=]\s*["']?)(?:Bearer\s+)?[A-Za-z0-9._~+/=-]{8,}/gi, "$1***"],
  // key=value / key: value
  [
    /((?:access[_-]?token|token|password|passwd|pwd|secret|api[_-]?key|cookie|authorization)["']?\s*[:=]\s*["']?)([^\s"',;&]{4,})/gi,
    "$1***"
  ],
  // Bearer xxx
  [/(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/g, "$1***"],
  // sk- 开头的密钥
  [/\bsk-[A-Za-z0-9_-]{16,}\b/g, "sk-***"],
  // URL 查询参数里的 token
  [/([?&](?:token|access_token|key)=)[^&\s]+/gi, "$1***"]
];
var known = /* @__PURE__ */ new Set();
function registerSecret(value) {
  const text = String(value ?? "");
  if (text.length >= 6) known.add(text);
}
function redact(text) {
  let out = String(text ?? "");
  for (const value of known) {
    if (value && out.includes(value)) out = out.split(value).join("***");
  }
  for (const [re, rep] of PATTERNS) out = out.replace(re, rep);
  return out;
}

// src/core/logger.ts
var RING_SIZE = 500;
var LEVELS = ["debug", "info", "warn", "error"];
function format(value) {
  if (value instanceof Error) return value.message;
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}
function createLogger(options = {}) {
  const retainDays = options.retainDays ?? 14;
  const ring = [];
  let lastCleanup = 0;
  function cleanup() {
    const now = Date.now();
    if (now - lastCleanup < 6 * 36e5) return;
    lastCleanup = now;
    const dir = ensureDir(dataDir("logs"));
    try {
      for (const name2 of readdirSync(dir)) {
        const path = join2(dir, name2);
        if (now - statSync(path).mtimeMs > retainDays * 864e5) unlinkSync(path);
      }
    } catch {
    }
  }
  function write(level, area, message) {
    const text = redact(message);
    const now = /* @__PURE__ */ new Date();
    const pad2 = (n) => String(n).padStart(2, "0");
    const day = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
    const time = `${pad2(now.getHours())}:${pad2(now.getMinutes())}:${pad2(now.getSeconds())}`;
    const entry = { t: now.getTime(), time, level, area, text };
    ring.push(entry);
    if (ring.length > RING_SIZE) ring.shift();
    try {
      appendFileSync(
        join2(ensureDir(dataDir("logs")), `luma-${day}.log`),
        `${day} ${time} [${level}] [${area}] ${text}
`,
        "utf8"
      );
    } catch {
    }
    try {
      const host = options.dsh?.logger;
      const line = `luma[${area}]: ${text}`;
      if (level === "error") host?.error?.(line);
      else if (level === "warn") host?.warn?.(line);
      else if (level === "info") host?.info?.(line);
    } catch {
    }
    cleanup();
    return entry;
  }
  return {
    child(area) {
      const sink = {};
      for (const level of LEVELS) {
        sink[level] = (...args) => {
          write(level, area, args.map(format).join(" "));
        };
      }
      return sink;
    },
    recent(limit = 200) {
      return ring.slice(-limit);
    },
    clear() {
      ring.length = 0;
      try {
        rmSync(dataDir("logs"), { recursive: true, force: true });
      } catch {
      }
    }
  };
}

// src/host/control.ts
import { spawn as spawn2 } from "node:child_process";
import { rmSync as rmSync2 } from "node:fs";

// src/core/config.ts
var DEFAULT_CONFIG = {
  botQQ: "",
  userQQ: "",
  autoAttach: false,
  snowluma: { dir: "", autoStart: false, webuiPort: 5099, webuiPassword: "", passwordAuto: false }
};
function asString(value) {
  return typeof value === "string" ? value.trim() : "";
}
function asBoolean(value, fallback) {
  return typeof value === "boolean" ? value : fallback;
}
function asPort(value, fallback) {
  const parsed = typeof value === "number" ? value : typeof value === "string" ? Number(value) : Number.NaN;
  return Number.isInteger(parsed) && parsed > 0 && parsed < 65536 ? parsed : fallback;
}
function normalizeConfig(raw) {
  const src = raw && typeof raw === "object" ? raw : {};
  const snowluma = src.snowluma && typeof src.snowluma === "object" ? src.snowluma : {};
  const autoStart = asBoolean(snowluma.autoStart, DEFAULT_CONFIG.snowluma.autoStart);
  return {
    botQQ: asString(src.botQQ),
    userQQ: asString(src.userQQ),
    // 自动接入依赖 SnowLuma 在运行：没开自动启动时这个开关没有意义，统一收成 false
    autoAttach: autoStart ? asBoolean(src.autoAttach, DEFAULT_CONFIG.autoAttach) : false,
    snowluma: {
      dir: asString(snowluma.dir),
      autoStart,
      webuiPort: asPort(snowluma.webuiPort, DEFAULT_CONFIG.snowluma.webuiPort),
      webuiPassword: asString(snowluma.webuiPassword),
      passwordAuto: asBoolean(snowluma.passwordAuto, DEFAULT_CONFIG.snowluma.passwordAuto)
    }
  };
}
function mergeConfig(base, patch) {
  const src = patch && typeof patch === "object" ? patch : {};
  const pick = (obj, key, fallback) => {
    const value = obj[key];
    return typeof value === "string" ? value.trim() : fallback;
  };
  const pickBoolean = (obj, key, fallback) => {
    const value = obj[key];
    return typeof value === "boolean" ? value : fallback;
  };
  const pickPort = (obj, key, fallback) => {
    return asPort(obj[key], fallback);
  };
  const snowluma = src.snowluma && typeof src.snowluma === "object" ? src.snowluma : {};
  const autoStart = pickBoolean(snowluma, "autoStart", base.snowluma.autoStart);
  return {
    botQQ: pick(src, "botQQ", base.botQQ),
    userQQ: pick(src, "userQQ", base.userQQ),
    // 自动接入依赖 SnowLuma 在运行：没开自动启动时这个开关没有意义，统一收成 false
    autoAttach: autoStart ? pickBoolean(src, "autoAttach", base.autoAttach) : false,
    snowluma: {
      dir: pick(snowluma, "dir", base.snowluma.dir),
      autoStart,
      webuiPort: pickPort(snowluma, "webuiPort", base.snowluma.webuiPort),
      webuiPassword: pick(snowluma, "webuiPassword", base.snowluma.webuiPassword),
      passwordAuto: pickBoolean(snowluma, "passwordAuto", base.snowluma.passwordAuto)
    }
  };
}
function loadConfig() {
  return normalizeConfig(readJson(configFile(), DEFAULT_CONFIG));
}
function saveConfig(next) {
  const config = normalizeConfig(next);
  writeJson(configFile(), config);
  return config;
}

// src/onebot/action.ts
async function callAction(endpoint, action, payload, timeoutMs) {
  const headers = { "content-type": "application/json" };
  if (endpoint.httpToken) headers.authorization = `Bearer ${endpoint.httpToken}`;
  const response = await fetch(`${endpoint.httpUrl.replace(/\/+$/, "")}/${action}`, {
    method: "POST",
    headers,
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(timeoutMs)
  });
  const text = await response.text();
  try {
    const json = JSON.parse(text);
    return json && typeof json === "object" ? json : {};
  } catch {
    throw new Error(`HTTP ${response.status}\uFF1A\u7F51\u5173\u8FD4\u56DE\u7684\u4E0D\u662F JSON`);
  }
}
function failText(json) {
  const message = typeof json.message === "string" ? json.message : "";
  const wording = typeof json.wording === "string" ? json.wording : "";
  return message || wording || "\u7F51\u5173\u6CA1\u6709\u8BF4\u660E\u539F\u56E0";
}
function errorDetail(error) {
  if (!(error instanceof Error)) return String(error);
  const cause = error.cause;
  const causeText = cause instanceof Error ? cause.message : cause ? String(cause) : "";
  return causeText ? `${error.name}: ${error.message}\uFF08\u539F\u56E0\uFF1A${causeText}\uFF09` : `${error.name}: ${error.message}`;
}

// src/onebot/snowluma/detect.ts
import net from "node:net";
import { existsSync as existsSync2, readFileSync as readFileSync2 } from "node:fs";
import { join as join3 } from "node:path";
var DOWNLOAD_PAGE = "https://github.com/SnowLuma/SnowLuma/releases/latest";
function readJsonSafe(file) {
  try {
    let text = readFileSync2(file, "utf8");
    if (text.charCodeAt(0) === 65279) text = text.slice(1);
    return JSON.parse(text);
  } catch {
    return null;
  }
}
function objectAt(value, key) {
  if (!value || typeof value !== "object") return {};
  const child = value[key];
  return child && typeof child === "object" ? child : {};
}
function stringAt(value, key) {
  if (!value || typeof value !== "object") return "";
  const child = value[key];
  return typeof child === "string" ? child : "";
}
function pickServer(list) {
  if (!Array.isArray(list)) return null;
  const items = list.filter((item) => Boolean(item) && typeof item === "object");
  return items.find((item) => item.enable !== false) ?? items[0] ?? null;
}
function detectInstall(dir) {
  const target = String(dir || "").trim();
  if (!target) return { installed: false, reason: "\u8FD8\u6CA1\u586B SnowLuma \u76EE\u5F55", dir: "", entry: "", nodeExe: "", version: "" };
  if (/[^\x00-\x7f]/.test(target)) {
    return {
      installed: false,
      reason: "\u76EE\u5F55\u91CC\u6709\u4E2D\u6587\uFF0C\u8BF7\u6362\u6210\u7EAF\u82F1\u6587\u8DEF\u5F84\uFF08\u4F8B\u5982 D:\\SnowLuma\uFF09",
      dir: target,
      entry: "",
      nodeExe: "",
      version: ""
    };
  }
  const entry = join3(target, "index.mjs");
  if (!existsSync2(entry)) {
    return {
      installed: false,
      reason: `\u5728 ${target} \u91CC\u6CA1\u627E\u5230 index.mjs\uFF0C\u8BF7\u786E\u8BA4 SnowLuma \u76EE\u5F55\u4F4D\u7F6E`,
      dir: target,
      entry: "",
      nodeExe: "",
      version: ""
    };
  }
  const nodeExe = join3(target, "node.exe");
  const release = readJsonSafe(join3(target, "release.json"));
  const pkg = readJsonSafe(join3(target, "package.json"));
  const version = stringAt(release, "version") || stringAt(pkg, "version") || "?";
  return { installed: true, reason: "", dir: target, entry, nodeExe: existsSync2(nodeExe) ? nodeExe : "", version };
}
function readOneBotEndpoint(dir, uin) {
  const cfgDir = join3(String(dir || "").trim(), "config");
  const global = readJsonSafe(join3(cfgDir, "onebot.json"));
  const per = readJsonSafe(join3(cfgDir, `onebot_${String(uin || "").trim()}.json`));
  const snapshot = stringAt(per, "mode") === "snapshot";
  const sources = snapshot ? [per] : [global, per].filter((item) => item !== null);
  let http = null;
  let ws = null;
  for (const source of sources) {
    const networks = objectAt(source, "networks");
    const foundHttp = pickServer(networks.httpServers);
    const foundWs = pickServer(networks.wsServers);
    if (foundHttp) http = foundHttp;
    if (foundWs) ws = foundWs;
  }
  const httpServer = http;
  const wsServer = ws;
  const hostOf2 = (server) => {
    const host = stringAt(server, "host");
    return !host || host === "0.0.0.0" || host === "::" ? "127.0.0.1" : host;
  };
  const portOf = (server) => {
    if (!server) return "";
    const port = server.port;
    return typeof port === "number" ? String(port) : typeof port === "string" ? port : "";
  };
  const pathOf = (server) => {
    const path = stringAt(server, "path");
    return path && path !== "/" ? path.startsWith("/") ? path : `/${path}` : "";
  };
  const httpPort = portOf(httpServer);
  const wsPort = portOf(wsServer);
  const httpToken = stringAt(httpServer, "accessToken");
  const wsToken = stringAt(wsServer, "accessToken");
  registerSecret(httpToken);
  registerSecret(wsToken);
  return {
    httpUrl: httpPort ? `http://${hostOf2(httpServer)}:${httpPort}${pathOf(httpServer)}` : "",
    wsUrl: wsPort ? `ws://${hostOf2(wsServer)}:${wsPort}${pathOf(wsServer)}` : "",
    httpToken,
    wsToken,
    found: Boolean(httpPort || wsPort)
  };
}
function endpointHostPort(url) {
  try {
    const parsed = new URL(String(url || ""));
    const port = Number(parsed.port || (parsed.protocol === "https:" || parsed.protocol === "wss:" ? 443 : 80));
    return parsed.hostname && port ? { host: parsed.hostname, port } : null;
  } catch {
    return null;
  }
}
function portOpen(target, options = {}) {
  const timeoutMs = options.timeoutMs ?? 800;
  return new Promise((resolve) => {
    let settled = false;
    const socket = net.connect({ host: target.host, port: target.port });
    const finish = (value) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(value);
    };
    socket.setTimeout(timeoutMs, () => finish(false));
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
  });
}
async function gatewayHealthy(endpoint, options = {}) {
  if (!endpoint.httpUrl) return false;
  try {
    const headers = { "content-type": "application/json" };
    if (endpoint.httpToken) headers.authorization = `Bearer ${endpoint.httpToken}`;
    const response = await fetch(`${endpoint.httpUrl.replace(/\/+$/, "")}/get_login_info`, {
      method: "POST",
      headers,
      body: "{}",
      signal: AbortSignal.timeout(options.timeoutMs ?? 1500)
    });
    const json = await response.json().catch(() => null);
    return Boolean(json && (json.status === "ok" || json.retcode === 0));
  } catch {
    return false;
  }
}

// src/onebot/snowluma/manager.ts
import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync as existsSync3, unlinkSync as unlinkSync2 } from "node:fs";
import { join as join4 } from "node:path";

// src/onebot/snowluma/webui.ts
var TOKEN_TTL = 30 * 6e4;
var SnowLumaWebUiError = class extends Error {
  status;
  code;
  /**
   * @param message 给主人看的说明。
   * @param options.status HTTP 状态码（0 = 根本没连上）。
   * @param options.code 分类：no-password / must-change / unauthorized / locked / stale / offline。
   */
  constructor(message, options = {}) {
    super(message);
    this.name = "SnowLumaWebUiError";
    this.status = options.status ?? 0;
    this.code = options.code ?? "";
  }
};
function toProcess(item) {
  if (!item || typeof item !== "object") return null;
  const raw = item;
  const pid = Number(raw.pid) || 0;
  if (pid <= 0) return null;
  const account = raw.account && typeof raw.account === "object" ? raw.account : {};
  const rawUin = String(account.uin ?? raw.uin ?? "").trim();
  return {
    pid,
    name: typeof raw.name === "string" ? raw.name : "",
    injected: raw.injected === true,
    connected: raw.connected === true,
    loggedIn: raw.loggedIn === true,
    status: typeof raw.status === "string" ? raw.status : "",
    error: typeof raw.error === "string" ? raw.error : "",
    uin: rawUin === "0" ? "" : rawUin,
    nickname: typeof account.nickname === "string" ? account.nickname : ""
  };
}
function createSnowLumaWebUi(options) {
  const { port, password } = options;
  let token = "";
  let tokenAt = 0;
  let tokenPassword = "";
  let inflight = null;
  let blocked = null;
  let last = {
    ok: false,
    message: "\u8FD8\u6CA1\u9A8C\u8BC1\u63A7\u5236\u53F0\u767B\u5F55\uFF1B\u70B9\u300C\u63A5\u5165\u300D\u6216\u300C\u770B\u770B\u6709\u54EA\u4E9B QQ \u8FDB\u7A0B\u300D\u65F6\u624D\u4F1A\u767B\u5F55",
    code: "unknown"
  };
  function base() {
    return `http://127.0.0.1:${port()}`;
  }
  function lockSeconds(response, message) {
    const header = response.headers.get("retry-after");
    if (header) {
      const seconds = Number(header);
      if (Number.isFinite(seconds) && seconds > 0) return seconds;
      const at = Date.parse(header);
      if (Number.isFinite(at)) return Math.max(1, Math.ceil((at - Date.now()) / 1e3));
    }
    const found = /(\d+)\s*秒/.exec(message);
    return found ? Number(found[1]) : 60;
  }
  function activeBlock(pw) {
    if (!blocked) return null;
    if (blocked.password !== pw || Date.now() >= blocked.until) {
      if (blocked.code === "locked") {
        last = { ok: false, message: "\u767B\u5F55\u51B7\u5374\u5DF2\u7ED3\u675F\uFF1B\u4E0B\u6B21\u64CD\u4F5C\u4F1A\u91CD\u65B0\u767B\u5F55", code: "unknown" };
      }
      blocked = null;
      return null;
    }
    return blocked;
  }
  async function doLogin(pw) {
    registerSecret(pw);
    let response;
    try {
      response = await fetch(`${base()}/api/login`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ password: pw }),
        signal: AbortSignal.timeout(15e3)
      });
    } catch (error) {
      last = { ok: false, message: `\u8FDE\u4E0D\u4E0A SnowLuma \u63A7\u5236\u53F0\uFF08${base()}\uFF09\uFF1A${error.message}`, code: "offline" };
      throw new SnowLumaWebUiError(last.message, { code: "offline" });
    }
    const body = await response.json().catch(() => ({}));
    if (body.mustChangePassword) {
      last = { ok: false, message: "SnowLuma \u8981\u6C42\u5148\u5728\u5B83\u81EA\u5DF1\u7684\u63A7\u5236\u53F0\u91CC\u6539\u4E00\u6B21\u5BC6\u7801", code: "must-change" };
      blocked = { password: pw, code: "must-change", message: last.message, until: Infinity };
      throw new SnowLumaWebUiError(last.message, { status: 403, code: "must-change" });
    }
    if (!body.success || !body.token) {
      const message = body.message || "\u767B\u5F55 SnowLuma \u63A7\u5236\u53F0\u5931\u8D25\uFF08\u5BC6\u7801\u4E0D\u5BF9\uFF1F\uFF09";
      if (response.status === 429 || /尝试过多|too many/i.test(message)) {
        const seconds = lockSeconds(response, message);
        last = { ok: false, message: `\u767B\u5F55\u5C1D\u8BD5\u8FC7\u591A\uFF0C\u8BF7 ${seconds} \u79D2\u540E\u91CD\u8BD5`, code: "locked" };
        blocked = { password: pw, code: "locked", message: last.message, until: Date.now() + seconds * 1e3 };
        throw new SnowLumaWebUiError(last.message, { status: response.status, code: "locked" });
      }
      last = { ok: false, message, code: "unauthorized" };
      blocked = { password: pw, code: "unauthorized", message, until: Infinity };
      throw new SnowLumaWebUiError(message, { status: response.status, code: "unauthorized" });
    }
    registerSecret(body.token);
    token = body.token;
    tokenAt = Date.now();
    tokenPassword = pw;
    blocked = null;
    last = { ok: true, message: "", code: "" };
    return token;
  }
  async function login() {
    const pw = password();
    if (token && tokenPassword === pw && Date.now() - tokenAt < TOKEN_TTL) return token;
    if (!pw) throw new SnowLumaWebUiError("\u8FD8\u6CA1\u62FF\u5230 SnowLuma \u63A7\u5236\u53F0\u5BC6\u7801", { code: "no-password" });
    const block = activeBlock(pw);
    if (block) {
      const wait = block.until === Infinity ? 0 : Math.max(1, Math.ceil((block.until - Date.now()) / 1e3));
      const message = block.code === "locked" && wait ? `\u767B\u5F55\u5C1D\u8BD5\u8FC7\u591A\uFF0C\u8BF7 ${wait} \u79D2\u540E\u91CD\u8BD5` : block.message;
      throw new SnowLumaWebUiError(message, { code: block.code });
    }
    if (!inflight) {
      inflight = doLogin(pw).finally(() => {
        inflight = null;
      });
    }
    return inflight;
  }
  async function api(path, init = {}, auth = true) {
    const headers = { "content-type": "application/json" };
    if (auth) headers["x-snowluma-token"] = await login();
    let response;
    try {
      response = await fetch(base() + path, {
        method: init.method ?? "GET",
        headers,
        body: init.body === void 0 ? void 0 : JSON.stringify(init.body),
        signal: AbortSignal.timeout(2e4)
      });
    } catch (error) {
      throw new SnowLumaWebUiError(`\u8FDE\u4E0D\u4E0A SnowLuma \u63A7\u5236\u53F0\uFF08${base()}\uFF09\uFF1A${error.message}`, {
        code: "offline"
      });
    }
    const body = await response.json().catch(() => ({}));
    if (response.status === 401 && auth) {
      token = "";
      last = { ok: false, message: "\u63A7\u5236\u53F0\u767B\u5F55\u5DF2\u5931\u6548\uFF0C\u4E0B\u6B21\u64CD\u4F5C\u4F1A\u81EA\u52A8\u91CD\u65B0\u767B\u5F55", code: "stale" };
    }
    if (!response.ok) {
      throw new SnowLumaWebUiError(body?.message || `SnowLuma \u63A7\u5236\u53F0\u8FD4\u56DE HTTP ${response.status}`, {
        status: response.status,
        code: response.status === 401 ? "unauthorized" : ""
      });
    }
    return body;
  }
  return {
    base,
    login,
    loginState() {
      const block = activeBlock(password());
      if (block && block.code === "locked") {
        const wait = Math.max(1, Math.ceil((block.until - Date.now()) / 1e3));
        return { ok: false, message: `\u767B\u5F55\u5C1D\u8BD5\u8FC7\u591A\uFF0C\u8BF7 ${wait} \u79D2\u540E\u91CD\u8BD5`, code: "locked" };
      }
      return { ...last };
    },
    async running() {
      try {
        const response = await fetch(`${base()}/api/status`, { signal: AbortSignal.timeout(3e3) });
        return response.status > 0;
      } catch {
        return false;
      }
    },
    hasToken() {
      return Boolean(token && tokenPassword === password() && Date.now() - tokenAt < TOKEN_TTL);
    },
    async processes() {
      const body = await api("/api/processes");
      const list = Array.isArray(body.list) ? body.list : [];
      return list.map(toProcess).filter((item) => item !== null);
    },
    /**
     * 让 SnowLuma 重新探测某个进程登录的账号（会强制作废它的账号缓存）。
     * @param pid 进程号。
     * @returns 最新进程信息；控制台没给回来时是 null。
     */
    async refreshProcess(pid) {
      const body = await api("/api/processes/" + pid + "/refresh", {
        method: "POST"
      });
      return body.success === true ? toProcess(body.process) : null;
    },
    async load(pid) {
      const body = await api(`/api/processes/${pid}/load`, { method: "POST" });
      return { ok: body.success === true, message: body.message || (body.success ? "" : "\u6CE8\u5165\u5931\u8D25") };
    },
    async unload(pid) {
      const body = await api(`/api/processes/${pid}/unload`, {
        method: "POST"
      });
      return { ok: body.success === true, message: body.message || (body.success ? "" : "\u64A4\u9500\u5931\u8D25") };
    },
    resetToken() {
      token = "";
      tokenAt = 0;
      tokenPassword = "";
      blocked = null;
      last = {
        ok: false,
        message: "\u8FD8\u6CA1\u9A8C\u8BC1\u63A7\u5236\u53F0\u767B\u5F55\uFF1B\u70B9\u300C\u63A5\u5165\u300D\u6216\u300C\u770B\u770B\u6709\u54EA\u4E9B QQ \u8FDB\u7A0B\u300D\u65F6\u624D\u4F1A\u767B\u5F55",
        code: "unknown"
      };
    }
  };
}

// src/onebot/snowluma/manager.ts
var START_TIMEOUT = 2e4;
var START_INTERVAL = 500;
var RECONCILE_INTERVAL = 5e3;
var RECONCILE_GRACE = 15e3;
var RELAY_KEEP = /\b(?:WARN|ERROR|FATAL)\b|\[Hook\]|\[OneBot[.\]]|SnowLuma starting/;
var RELAY_WARMUP_FAILED = /member warmup completed.*failed=[1-9]/;
function sleep(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}
function generatePassword() {
  const body = randomBytes(18).toString("base64url").replace(/[-_]/g, "");
  return `Ab${body.slice(0, 16)}#9!`;
}
function pickBotProcess(list, botUin) {
  const bot = String(botUin || "").trim();
  const all = [...list];
  const mine = all.filter((item) => item.uin === bot);
  if (mine.length > 1) return { proc: null, reason: "\u6709\u591A\u4E2A\u8FDB\u7A0B\u58F0\u79F0\u662F\u673A\u5668\u4EBA\u53F7\uFF0C\u4E3A\u5B89\u5168\u8D77\u89C1\u4E0D\u63A5\u5165" };
  const only = mine[0];
  if (only) return { proc: only, reason: "" };
  const unknown = all.filter((item) => !item.uin);
  if (unknown.length > 1) {
    return {
      proc: null,
      reason: "SnowLuma \u8BA4\u4E0D\u51FA\u8FD9\u51E0\u4E2A QQ \u8FDB\u7A0B\u767B\u5F55\u7684\u662F\u54EA\u4E2A\u53F7\uFF0C\u4E3A\u5B89\u5168\u8D77\u89C1\u4E0D\u63A5\u5165\u3002\u53EA\u5F00\u7740\u673A\u5668\u4EBA\u53F7\u90A3\u4E2A QQ \u518D\u70B9\u4E00\u6B21\u300C\u63A5\u5165\u673A\u5668\u4EBA\u53F7\u300D"
    };
  }
  const lone = unknown[0];
  if (lone) {
    return {
      proc: null,
      reason: `${lone.pid} \u8FDB\u7A0B\u7684 QQ \u672A\u767B\u5F55\uFF0C\u8BF7\u5148\u767B\u5F55 ${bot} \u7684 QQ \u5BA2\u6237\u7AEF`
    };
  }
  return { proc: null, reason: `\u8BF7\u6253\u5F00 ${bot} \u7684 QQ \u5BA2\u6237\u7AEF` };
}
function describeProcessListError(error) {
  const message = error.message;
  if (error instanceof SnowLumaWebUiError && error.code === "unauthorized") {
    return `${message}\uFF1A\u63D2\u4EF6\u4FDD\u5B58\u7684\u5BC6\u7801\u548C\u5F53\u524D\u542F\u52A8\u7684 SnowLuma \u7684\u5BC6\u7801\u4E0D\u4E00\u81F4\uFF0C\u8BF7\u70B9\u51FB\u300C\u91CD\u7F6E\u5BC6\u7801\u300D`;
  }
  return message;
}
function createSnowLumaManager(options) {
  const { dir, port, botQQ, endpoint, log } = options;
  const webui = createSnowLumaWebUi({ port, password: options.password });
  let child = null;
  let pending = null;
  let lastAttach = { at: 0, ok: false, message: "" };
  let pendingVerify = null;
  let lastInjectedPid = null;
  let botNickname = "";
  let botNicknameFor = "";
  let lastReconcileAt = 0;
  function rememberBotNickname(list) {
    const bot = botQQ();
    if (botNicknameFor !== bot) {
      botNickname = "";
      botNicknameFor = bot;
    }
    const found = list.find((item) => item.uin === bot && item.nickname);
    if (found) botNickname = found.nickname;
  }
  function alive() {
    return Boolean(child && child.exitCode === null && !child.killed);
  }
  async function probeListening() {
    if (await gatewayHealthy(endpoint())) return true;
    const target = endpointHostPort(endpoint().httpUrl) ?? endpointHostPort(endpoint().wsUrl);
    return target ? portOpen(target) : false;
  }
  async function findRunningPid() {
    const inst = detectInstall(dir());
    if (!inst.installed) return 0;
    const out = await new Promise((resolve) => {
      execFile(
        "netstat",
        ["-ano", "-p", "TCP"],
        { windowsHide: true },
        (error, stdout) => resolve(String(stdout || ""))
      );
    });
    const line = out.split(/\r?\n/).find((item) => new RegExp(`127\\.0\\.0\\.1:${port()}\\s+\\S+\\s+LISTENING`).test(item));
    const pid = Number(line ? line.trim().split(/\s+/).pop() : 0);
    if (!pid) return 0;
    const exePath = await new Promise((resolve) => {
      execFile(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-Command", `(Get-Process -Id ${pid}).Path`],
        { windowsHide: true },
        (error, stdout) => resolve(String(stdout || "").trim())
      );
    });
    return exePath.toLowerCase().startsWith(inst.dir.toLowerCase()) ? pid : 0;
  }
  async function healMissingPassword() {
    if (options.password()) return false;
    const inst = detectInstall(dir());
    if (!inst.installed) return false;
    const credentialFile = join4(inst.dir, "config", "webui.json");
    if (!existsSync3(credentialFile)) return false;
    if (child) {
      try {
        child.kill();
      } catch {
      }
    } else if (await webui.running()) {
      const pid = await findRunningPid();
      if (!pid) return false;
      try {
        process.kill(pid);
      } catch (error) {
        log.warn(`\u81EA\u6108\u63A7\u5236\u53F0\u5BC6\u7801\u5931\u8D25\uFF1A\u505C\u4E0D\u6389 SnowLuma\uFF08${error.message}\uFF09`);
        return false;
      }
    }
    for (let i = 0; i < 20 && await webui.running(); i += 1) await sleep(500);
    try {
      unlinkSync2(credentialFile);
    } catch {
    }
    options.savePassword(generatePassword(), true);
    webui.resetToken();
    log.info("\u914D\u7F6E\u91CC\u6CA1\u6709\u63A7\u5236\u53F0\u5BC6\u7801\uFF1A\u5DF2\u5220\u9664 SnowLuma \u65E7\u51ED\u636E\u5E76\u751F\u6210\u65B0\u5BC6\u7801\uFF0C\u91CD\u542F SnowLuma \u540E\u751F\u6548");
    return true;
  }
  function record(ok2, message) {
    lastAttach = { at: Date.now(), ok: ok2, message };
    if (ok2) log.info(message);
    else log.warn(message);
    return lastAttach;
  }
  async function launch() {
    const inst = detectInstall(dir());
    if (!inst.installed) {
      log.warn(`\u4E0D\u80FD\u542F\u52A8 SnowLuma\uFF1A${inst.reason}`);
      return { ok: false, message: inst.reason };
    }
    await healMissingPassword();
    if (await webui.running() || await probeListening()) {
      log.info("SnowLuma \u5DF2\u7ECF\u5728\u8FD0\u884C\uFF0C\u4E0D\u518D\u542F\u52A8\u7B2C\u4E8C\u4E2A\u5B9E\u4F8B");
      return { ok: true, message: "SnowLuma \u5DF2\u7ECF\u5728\u8FD0\u884C" };
    }
    lastAttach = { at: 0, ok: false, message: "" };
    lastInjectedPid = null;
    pendingVerify = null;
    const exe = inst.nodeExe || process.execPath;
    const env = { ...process.env, SNOWLUMA_HOOK_AUTOLOAD: "0", SNOWLUMA_UPDATE_CHECK: "0" };
    delete env.SNOWLUMA_HOOK_AUTOLOAD_ALL;
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.NODE_OPTIONS;
    delete env.SNOWLUMA_WEBUI_BOOTSTRAP_PASSWORD;
    if (!inst.nodeExe) env.ELECTRON_RUN_AS_NODE = "1";
    if (!existsSync3(join4(inst.dir, "config", "webui.json"))) {
      let pw = options.password();
      if (!pw) {
        pw = generatePassword();
        options.savePassword(pw, true);
        log.info("\u5DF2\u4E3A SnowLuma \u63A7\u5236\u53F0\u81EA\u52A8\u751F\u6210\u5BC6\u7801");
      }
      env.SNOWLUMA_WEBUI_BOOTSTRAP_PASSWORD = pw;
    }
    let proc;
    try {
      proc = spawn(exe, ["./index.mjs"], {
        cwd: inst.dir,
        env,
        windowsHide: true,
        detached: false,
        stdio: ["ignore", "pipe", "pipe"]
      });
    } catch (error) {
      return { ok: false, message: `\u542F\u52A8\u5931\u8D25\uFF1A${error.message}` };
    }
    child = proc;
    webui.resetToken();
    const relay = (chunk) => {
      for (const line of chunk.toString("utf8").split(/\r?\n/)) {
        const text = line.trim();
        if (!text) continue;
        if (/密码|password|credential|凭据|token/i.test(text)) continue;
        if (text.includes("[Event]") || text.includes("[Bridge.Action]")) continue;
        if (text.includes("rkeys loaded")) continue;
        const important = RELAY_KEEP.test(text) || RELAY_WARMUP_FAILED.test(text);
        if (!important) continue;
        const cut = text.slice(0, 400);
        if (/\b(ERROR|FATAL)\b/.test(text)) log.error(cut);
        else if (/\bWARN\b/.test(text)) log.warn(cut);
        else log.debug(cut);
      }
    };
    proc.stdout?.on("data", relay);
    proc.stderr?.on("data", relay);
    proc.on("exit", (code) => {
      log.warn(`SnowLuma \u9000\u51FA\u4E86\uFF08code ${code}\uFF09`);
      if (child === proc) child = null;
    });
    proc.on("error", (error) => {
      log.warn("\u542F\u52A8 SnowLuma \u51FA\u9519\uFF1A", error.message);
      if (child === proc) child = null;
    });
    log.info(`\u5DF2\u5728\u540E\u53F0\u542F\u52A8 SnowLuma\uFF08pid ${proc.pid ?? "?"}\uFF09`);
    for (let waited = 0; waited < START_TIMEOUT; waited += START_INTERVAL) {
      await sleep(START_INTERVAL);
      if (await webui.running()) {
        log.info(`SnowLuma \u63A7\u5236\u53F0\u5DF2\u542F\u52A8\uFF08${webui.base()}\uFF09`);
        void webui.login().catch(() => {
        });
        return { ok: true, message: "\u5DF2\u542F\u52A8" };
      }
      if (!alive()) return { ok: false, message: "SnowLuma \u542F\u52A8\u540E\u9A6C\u4E0A\u9000\u51FA\u4E86\uFF08\u770B\u65E5\u5FD7\u91CC\u7684 snowluma \u6BB5\uFF09" };
    }
    return { ok: false, message: "\u7B49\u4E86 20 \u79D2\u63A7\u5236\u53F0\u8FD8\u6CA1\u8D77\u6765\uFF08\u770B\u65E5\u5FD7\u91CC\u7684 snowluma \u6BB5\uFF09" };
  }
  function startOnce() {
    if (!pending) {
      pending = launch().finally(() => {
        pending = null;
      });
    }
    return pending;
  }
  function pidAlive(pid) {
    try {
      process.kill(pid, 0);
      return true;
    } catch (error) {
      return error.code === "EPERM";
    }
  }
  async function reconcileAttach(running) {
    if (!running) {
      if (lastAttach.ok) {
        lastAttach = { at: 0, ok: false, message: "" };
        log.info("SnowLuma \u5DF2\u505C\u6B62\uFF0C\u673A\u5668\u4EBA\u53F7\u7684\u63A5\u5165\u4E00\u5E76\u5931\u6548");
      }
      lastInjectedPid = null;
      pendingVerify = null;
      return;
    }
    if (lastInjectedPid !== null && !pidAlive(lastInjectedPid)) {
      const pid = lastInjectedPid;
      lastAttach = { at: 0, ok: false, message: "" };
      lastInjectedPid = null;
      if (pendingVerify === pid) pendingVerify = null;
      log.info(`\u673A\u5668\u4EBA\u53F7\u7684 QQ \u8FDB\u7A0B\uFF08pid ${pid}\uFF09\u5DF2\u9000\u51FA\uFF0C\u63A5\u5165\u72B6\u6001\u5DF2\u66F4\u6B63\u4E3A\u672A\u63A5\u5165`);
      return;
    }
    if (pendingVerify !== null && !pidAlive(pendingVerify)) pendingVerify = null;
    if (!webui.hasToken()) return;
    if (Date.now() - lastReconcileAt < RECONCILE_INTERVAL) return;
    lastReconcileAt = Date.now();
    const inGrace = lastAttach.ok && Date.now() - lastAttach.at < RECONCILE_GRACE;
    let list;
    try {
      list = await webui.processes();
    } catch {
      return;
    }
    rememberBotNickname(list);
    const bot = botQQ();
    const ours = (item) => item.pid === lastInjectedPid || item.pid === pendingVerify;
    const impostor = list.find(
      (item) => ours(item) && item.injected && bot !== "" && item.uin !== "" && item.uin !== bot
    );
    if (impostor) {
      const pid = impostor.pid;
      let undone = false;
      try {
        undone = (await webui.unload(pid)).ok;
      } catch (error) {
        log.warn(`\u64A4\u9500 pid ${pid} \u7684\u6CE8\u5165\u51FA\u9519\uFF1A${error.message}`);
      }
      if (undone) {
        lastAttach = {
          at: Date.now(),
          ok: false,
          message: `pid ${pid} \u767B\u5F55\u7684\u662F ${impostor.uin}\uFF0C\u4E0D\u662F\u673A\u5668\u4EBA\u53F7 ${bot}\uFF0C\u5DF2\u64A4\u9500\u63A5\u5165`
        };
        lastInjectedPid = null;
        pendingVerify = null;
        log.warn(lastAttach.message);
      } else {
        lastAttach = { at: 0, ok: false, message: "" };
        log.warn(`pid ${pid} \u767B\u5F55\u7684\u662F ${impostor.uin}\uFF0C\u4E0D\u662F\u673A\u5668\u4EBA\u53F7 ${bot}\uFF0C\u4F46\u64A4\u9500\u6CE8\u5165\u5931\u8D25\uFF0C\u4E0B\u4E00\u8F6E\u91CD\u8BD5`);
      }
      return;
    }
    const mine = list.find((item) => item.injected && item.connected && bot !== "" && item.uin === bot);
    const unresolved = pendingVerify !== null && list.some((item) => item.pid === pendingVerify && item.injected && item.connected && item.uin === "");
    if (mine) {
      lastInjectedPid = mine.pid;
      if (!lastAttach.ok) {
        lastAttach = { at: Date.now(), ok: true, message: `\u673A\u5668\u4EBA\u53F7\uFF08pid ${mine.pid}\uFF09\u5DF2\u63A5\u5165` };
        log.info(`\u53D1\u73B0\u673A\u5668\u4EBA\u53F7\u5DF2\u63A5\u5165\uFF08pid ${mine.pid}\uFF09\uFF0C\u63A5\u5165\u72B6\u6001\u5DF2\u66F4\u6B63`);
      }
    } else if (lastAttach.ok && !inGrace && !unresolved) {
      lastAttach = { at: 0, ok: false, message: "" };
      const hooked = lastInjectedPid !== null && list.some((item) => item.pid === lastInjectedPid && item.injected);
      if (!hooked) lastInjectedPid = null;
      if (pendingVerify !== null && !list.some((item) => item.pid === pendingVerify && item.injected)) {
        pendingVerify = null;
      }
      log.info("\u673A\u5668\u4EBA\u53F7\u7684\u63A5\u5165\u5DF2\u5931\u6548\uFF08\u8FDB\u7A0B\u4E0D\u5728\u6216 hook \u88AB\u64A4\u9500\uFF09\uFF0C\u63A5\u5165\u72B6\u6001\u5DF2\u66F4\u6B63\u4E3A\u672A\u63A5\u5165");
    }
  }
  return {
    async running() {
      return alive() || await webui.running() || await probeListening();
    },
    isStarting() {
      return pending !== null;
    },
    start: startOnce,
    processes() {
      return webui.processes().then((list) => {
        rememberBotNickname(list);
        return list;
      });
    },
    refreshProcess(pid) {
      return webui.refreshProcess(pid).then((proc) => {
        if (proc) rememberBotNickname([proc]);
        return proc;
      });
    },
    async attachBot(pid) {
      const bot = botQQ();
      if (!bot) return record(false, "\u8FD8\u6CA1\u586B\u673A\u5668\u4EBA QQ \u53F7");
      if (!await webui.running()) {
        return record(
          false,
          pending ? "SnowLuma \u6B63\u5728\u542F\u52A8\uFF1A\u7B49\u63A7\u5236\u53F0\u8D77\u6765\u518D\u63A5\u5165" : "SnowLuma \u672A\u542F\u52A8\uFF1A\u5148\u542F\u52A8 SnowLuma \u518D\u63A5\u5165"
        );
      }
      let list;
      try {
        list = await webui.processes();
      } catch (error) {
        return record(false, `\u8BFB\u4E0D\u5230 QQ \u8FDB\u7A0B\u5217\u8868\uFF1A${describeProcessListError(error)}`);
      }
      if (!list.some((item) => item.uin === bot) && list.some((item) => !item.uin)) {
        list = await Promise.all(
          list.map(async (item) => {
            if (item.uin) return item;
            try {
              return await webui.refreshProcess(item.pid) ?? item;
            } catch {
              return item;
            }
          })
        );
      }
      let proc = null;
      let reason = "";
      if (typeof pid === "number" && pid > 0) {
        const found = list.find((item) => item.pid === pid);
        if (!found) return record(false, `\u8FDB\u7A0B ${pid} \u5DF2\u7ECF\u4E0D\u5728\u4E86\uFF0C\u5237\u65B0\u5217\u8868\u518D\u8BD5`);
        if (!found.uin) return record(false, "\u8FD9\u4E2A\u8FDB\u7A0B\u8BA4\u4E0D\u51FA\u767B\u5F55\u7684\u53F7\uFF1B\u5148\u767B\u5F55\u52A9\u7406\u53F7\uFF0C\u7B49 SnowLuma \u8BC6\u522B\u540E\u518D\u8BD5");
        if (found.uin !== bot) return record(false, `\u8FD9\u4E2A\u8FDB\u7A0B\u767B\u5F55\u7684\u662F ${found.uin}\uFF0C\u4E0D\u662F\u52A9\u7406\u53F7 ${bot}`);
        proc = found;
      } else {
        const pick = pickBotProcess(list, bot);
        proc = pick.proc;
        reason = pick.reason;
      }
      if (!proc) return record(false, reason);
      rememberBotNickname([proc]);
      const stale = /* @__PURE__ */ new Set();
      for (const item of list) {
        if ((item.injected || item.connected) && item.pid !== proc.pid) stale.add(item.pid);
      }
      for (const oldPid of stale) {
        try {
          const undone = await webui.unload(oldPid);
          if (!undone.ok) {
            return record(
              false,
              `\u5207\u6362\u52A9\u7406\u53F7\u5931\u8D25\uFF1A\u64A4\u9500 pid ${oldPid} \u7684\u63A5\u5165\u6CA1\u6210\u529F\uFF08${undone.message}\uFF09\uFF0C\u672C\u6B21\u6CA1\u6709\u63A5\u5165\u65B0\u53F7`
            );
          }
          if (pendingVerify === oldPid) pendingVerify = null;
          if (lastInjectedPid === oldPid) lastInjectedPid = null;
          log.info(`\u5207\u6362\u52A9\u7406\u53F7\uFF1A\u5DF2\u64A4\u9500 pid ${oldPid} \u7684\u63A5\u5165`);
        } catch (error) {
          return record(
            false,
            `\u5207\u6362\u52A9\u7406\u53F7\u5931\u8D25\uFF1A\u64A4\u9500 pid ${oldPid} \u7684\u63A5\u5165\u51FA\u9519\uFF08${error.message}\uFF09\uFF0C\u672C\u6B21\u6CA1\u6709\u63A5\u5165\u65B0\u53F7`
          );
        }
      }
      if (proc.injected && proc.connected) {
        lastInjectedPid = proc.pid;
        lastAttach = { at: Date.now(), ok: true, message: `\u673A\u5668\u4EBA\u53F7\uFF08pid ${proc.pid}\uFF09\u5DF2\u63A5\u5165` };
        return lastAttach;
      }
      try {
        const result = await webui.load(proc.pid);
        if (result.ok) lastInjectedPid = proc.pid;
        return record(result.ok, result.ok ? `\u5DF2\u63A5\u5165 QQ \u8FDB\u7A0B\uFF08pid ${proc.pid}\uFF09` : `\u63A5\u5165\u5931\u8D25\uFF1A${result.message}`);
      } catch (error) {
        return record(false, `\u63A5\u5165\u5931\u8D25\uFF1A${error.message}`);
      }
    },
    async unloadLast(pid) {
      let target = typeof pid === "number" && pid > 0 ? pid : lastInjectedPid;
      if (!target) {
        try {
          const list = await webui.processes();
          const bot = botQQ();
          const found = list.find((item) => item.uin === bot && (item.injected || item.connected));
          target = found?.pid ?? 0;
        } catch (error) {
          return { ok: false, message: `\u8BFB\u4E0D\u5230 QQ \u8FDB\u7A0B\u5217\u8868\uFF1A${describeProcessListError(error)}` };
        }
      }
      if (!target) return { ok: false, message: "\u6CA1\u6709\u53EF\u64A4\u9500\u7684\u63A5\u5165\uFF1A\u5148\u5728\u7B2C 3 \u6B65\u63A5\u5165\u52A9\u7406\u53F7" };
      try {
        const result = await webui.unload(target);
        if (result.ok) {
          pendingVerify = null;
          if (lastInjectedPid === target) lastInjectedPid = null;
          lastAttach = { at: Date.now(), ok: false, message: `\u5DF2\u64A4\u9500 pid ${target} \u7684\u63A5\u5165` };
          log.info(lastAttach.message);
        } else {
          log.warn(`\u64A4\u9500 pid ${target} \u7684\u63A5\u5165\u5931\u8D25\uFF1A${result.message || "\u64A4\u9500\u5931\u8D25"}`);
        }
        return result;
      } catch (error) {
        return { ok: false, message: `\u64A4\u9500\u63A5\u5165\u5931\u8D25\uFF1A${error.message}` };
      }
    },
    reconcileAttach,
    async confirmLogin(uin) {
      const bot = botQQ();
      const pend = pendingVerify;
      if (String(uin) === bot) {
        if (pend !== null) {
          pendingVerify = null;
          lastAttach = { at: Date.now(), ok: true, message: `\u5DF2\u6838\u5BF9\uFF1Apid ${pend} \u767B\u5F55\u7684\u5C31\u662F\u673A\u5668\u4EBA\u53F7 ${bot}` };
          log.info(lastAttach.message);
        }
        return true;
      }
      pendingVerify = null;
      let undone = false;
      if (pend !== null) {
        if (lastInjectedPid === pend) lastInjectedPid = null;
        try {
          undone = (await webui.unload(pend)).ok;
        } catch (error) {
          log.warn("\u64A4\u9500\u63A5\u5165\u5931\u8D25\uFF1A", error.message);
        }
      }
      const tail = pend === null ? "" : undone ? "\uFF0C\u5E76\u64A4\u9500\u4E86\u63A5\u5165" : `\uFF1Bpid ${pend} \u7684\u63A5\u5165\u64A4\u4E0D\u6389\uFF0C\u91CD\u542F\u90A3\u4E2A QQ \u5C31\u6CA1\u4E86`;
      return record(false, `\u8FDE\u4E0A\u7684\u662F ${uin || "\u672A\u77E5\u53F7"}\uFF0C\u4E0D\u662F\u673A\u5668\u4EBA\u53F7 ${bot}\uFF0C\u5DF2\u65AD\u5F00\u4E0D\u7528${tail}`).ok;
    },
    loginState() {
      return webui.loginState();
    },
    password() {
      return options.password();
    },
    async resetPassword() {
      const inst = detectInstall(dir());
      if (!inst.installed) return { ok: false, message: inst.reason };
      if (child) {
        try {
          child.kill();
        } catch {
        }
      } else if (await webui.running()) {
        const pid = await findRunningPid();
        if (!pid) return { ok: false, message: "\u6709\u4E00\u4E2A SnowLuma \u5728\u8FD0\u884C\uFF0C\u4F46\u4E0D\u662F\u914D\u7F6E\u76EE\u5F55\u91CC\u90A3\u4EFD\uFF0C\u6CA1\u6CD5\u66FF\u4F60\u91CD\u7F6E" };
        try {
          process.kill(pid);
        } catch (error) {
          return { ok: false, message: `\u505C\u4E0D\u6389\u6B63\u5728\u8FD0\u884C\u7684 SnowLuma\uFF1A${error.message}` };
        }
      }
      for (let i = 0; i < 20 && await webui.running(); i += 1) await sleep(500);
      try {
        unlinkSync2(join4(inst.dir, "config", "webui.json"));
      } catch {
      }
      webui.resetToken();
      options.savePassword(generatePassword(), true);
      return startOnce();
    },
    healMissingPassword,
    reset() {
      lastAttach = { at: 0, ok: false, message: "" };
      pendingVerify = null;
      lastInjectedPid = null;
      botNickname = "";
      botNicknameFor = "";
      lastReconcileAt = 0;
      webui.resetToken();
      log.info("\u5DF2\u6E05\u7A7A SnowLuma \u4F1A\u8BDD\u7F13\u5B58");
    },
    dispose() {
      const proc = child;
      child = null;
      if (!proc || proc.exitCode !== null) return;
      try {
        proc.kill();
        log.info("\u63D2\u4EF6\u6536\u5C3E\uFF1A\u5DF2\u505C\u6389\u81EA\u5DF1\u542F\u52A8\u7684 SnowLuma");
      } catch {
      }
    },
    get ownsProcess() {
      return Boolean(child);
    },
    get lastAttach() {
      return lastAttach;
    },
    get botNickname() {
      return botNickname;
    },
    get webuiUrl() {
      return `${webui.base()}/`;
    }
  };
}

// src/host/control.ts
var AUTO_ATTACH_WINDOW = 6e4;
var AUTO_ATTACH_INTERVAL = 1e4;
var CONFIG_LABELS = {
  botQQ: "\u52A9\u624B QQ \u53F7",
  userQQ: "\u7BA1\u7406\u5458 QQ \u53F7",
  autoAttach: "\u81EA\u52A8\u63A5\u5165",
  "snowluma.dir": "SnowLuma \u76EE\u5F55",
  "snowluma.autoStart": "\u81EA\u52A8\u542F\u52A8",
  "snowluma.webuiPort": "\u63A7\u5236\u53F0\u7AEF\u53E3",
  "snowluma.webuiPassword": "\u63A7\u5236\u53F0\u5BC6\u7801",
  "snowluma.passwordAuto": "\u5BC6\u7801\u81EA\u52A8\u751F\u6210\u6807\u8BB0"
};
function flattenConfig(cfg) {
  return [
    ["botQQ", cfg.botQQ],
    ["userQQ", cfg.userQQ],
    ["autoAttach", cfg.autoAttach],
    ["snowluma.dir", cfg.snowluma.dir],
    ["snowluma.autoStart", cfg.snowluma.autoStart],
    ["snowluma.webuiPort", cfg.snowluma.webuiPort],
    ["snowluma.webuiPassword", cfg.snowluma.webuiPassword],
    ["snowluma.passwordAuto", cfg.snowluma.passwordAuto]
  ];
}
function formatConfigValue(value) {
  if (value === void 0) return "(\u65E0)";
  if (typeof value === "string") return value ? JSON.stringify(value) : "(\u7A7A)";
  return String(value);
}
function describeConfigChanges(before, after) {
  const prev = new Map(flattenConfig(before));
  const parts = [];
  for (const [key, value] of flattenConfig(after)) {
    const oldValue = prev.get(key);
    if (oldValue === value) continue;
    const label = CONFIG_LABELS[key] ?? key;
    if (key === "snowluma.webuiPassword") {
      parts.push(`${label}: (\u5DF2\u6539\u52A8\uFF0C\u4E0D\u6253\u5370)`);
      continue;
    }
    parts.push(`${label}: ${formatConfigValue(oldValue)} \u2192 ${formatConfigValue(value)}`);
  }
  return parts.join("\uFF1B");
}
function createControl(logger) {
  const log = logger.child("core");
  let cfg = loadConfig();
  let snowlumaRunning = false;
  let probingSnowLuma = false;
  function syncSecrets() {
    registerSecret(cfg.snowluma.webuiPassword);
  }
  syncSecrets();
  function snowlumaEndpoint() {
    if (!cfg.snowluma.dir) return { httpUrl: "", wsUrl: "", httpToken: "", wsToken: "", found: false };
    return readOneBotEndpoint(cfg.snowluma.dir, cfg.botQQ);
  }
  const snowluma = createSnowLumaManager({
    dir: () => cfg.snowluma.dir,
    port: () => cfg.snowluma.webuiPort,
    password: () => cfg.snowluma.webuiPassword,
    botQQ: () => cfg.botQQ,
    endpoint: () => snowlumaEndpoint(),
    // 控制台密码由插件自动生成并保存，主人不用管
    savePassword: (pw, auto) => {
      cfg = saveConfig({ ...cfg, snowluma: { ...cfg.snowluma, webuiPassword: pw, passwordAuto: auto } });
      syncSecrets();
    },
    log: logger.child("snowluma")
  });
  async function refreshSnowLumaRunning() {
    if (probingSnowLuma) return snowlumaRunning;
    probingSnowLuma = true;
    try {
      if (cfg.snowluma.dir) await snowluma.healMissingPassword();
      snowlumaRunning = await snowluma.running();
    } catch {
      snowlumaRunning = false;
    } finally {
      probingSnowLuma = false;
    }
    try {
      await snowluma.reconcileAttach(snowlumaRunning);
    } catch {
    }
    return snowlumaRunning;
  }
  async function autoStartSnowLuma() {
    const inst = detectInstall(cfg.snowluma.dir);
    if (!inst.installed) {
      log.info(`\u6CA1\u81EA\u52A8\u542F\u52A8 SnowLuma\uFF1A${inst.reason}`);
      return;
    }
    if (await snowluma.running()) {
      snowlumaRunning = true;
      log.info("SnowLuma \u5DF2\u7ECF\u5728\u8FD0\u884C");
      return;
    }
    const result = await snowluma.start();
    snowlumaRunning = result.ok;
    log.info(`\u81EA\u52A8\u542F\u52A8 SnowLuma\uFF1A${result.message}`);
  }
  async function autoAttachBot() {
    if (!cfg.botQQ) {
      log.info("\u6CA1\u81EA\u52A8\u63A5\u5165\uFF1A\u8FD8\u6CA1\u586B\u52A9\u624B QQ \u53F7");
      return;
    }
    if (!await snowluma.running()) {
      log.info("\u6CA1\u81EA\u52A8\u63A5\u5165\uFF1ASnowLuma \u6CA1\u5728\u8FD0\u884C");
      return;
    }
    const deadline = Date.now() + AUTO_ATTACH_WINDOW;
    for (; ; ) {
      const result = await snowluma.attachBot();
      if (result.ok) return;
      if (Date.now() >= deadline) return;
      await new Promise((resolve) => setTimeout(resolve, AUTO_ATTACH_INTERVAL));
    }
  }
  function status() {
    const inst = detectInstall(cfg.snowluma.dir);
    const auto = snowlumaEndpoint();
    const webuiState = snowluma.loginState();
    void refreshSnowLumaRunning();
    return {
      ok: true,
      botQQ: cfg.botQQ,
      botNickname: snowluma.botNickname,
      snowluma: {
        dir: cfg.snowluma.dir,
        installed: inst.installed,
        reason: inst.reason,
        version: inst.version,
        endpointFound: auto.found,
        httpUrl: auto.httpUrl,
        wsUrl: auto.wsUrl,
        running: snowlumaRunning,
        starting: snowluma.isStarting(),
        autoStart: cfg.snowluma.autoStart,
        owns: snowluma.ownsProcess,
        webui: {
          url: snowluma.webuiUrl,
          loggedIn: webuiState.ok,
          message: webuiState.message,
          code: webuiState.code,
          passwordAuto: cfg.snowluma.passwordAuto
        },
        attach: snowluma.lastAttach
      },
      configFile: configFile(),
      downloadPage: DOWNLOAD_PAGE,
      logs: logger.recent(200)
    };
  }
  async function snowlumaStart() {
    const result = await snowluma.start();
    snowlumaRunning = result.ok || await snowluma.running();
    return result;
  }
  async function snowlumaAttach(pid) {
    const result = await snowluma.attachBot(pid);
    return { ok: result.ok, message: result.message };
  }
  async function snowlumaUnload(pid) {
    return snowluma.unloadLast(pid);
  }
  async function snowlumaProcesses() {
    try {
      const list = await snowluma.processes();
      const refreshed = await Promise.all(
        list.map(async (item) => {
          log.info(`\u8FDB\u7A0B ${item.pid} \u7684\u8D26\u53F7  uin: ${item.uin}`);
          if (item.uin) return item;
          try {
            return await snowluma.refreshProcess(item.pid) ?? item;
          } catch {
            return item;
          }
        })
      );
      return {
        ok: true,
        list: refreshed,
        message: refreshed.length ? "" : "SnowLuma \u8FD8\u6CA1\u770B\u5230 QQ \u8FDB\u7A0B\uFF1A\u5148\u628A\u673A\u5668\u4EBA\u53F7\u90A3\u4E2A QQ \u6253\u5F00"
      };
    } catch (error) {
      return { ok: false, message: describeProcessListError(error), list: [] };
    }
  }
  async function snowlumaTestSend() {
    const bot = cfg.botQQ.trim();
    const owner = cfg.userQQ.trim();
    if (!/^\d{5,11}$/.test(bot)) return { ok: false, message: "\u673A\u5668\u4EBA QQ \u53F7\u8981 5~11 \u4F4D\u7EAF\u6570\u5B57" };
    if (!/^\d{5,11}$/.test(owner)) return { ok: false, message: "\u7BA1\u7406\u5458 QQ \u53F7\u8981 5~11 \u4F4D\u7EAF\u6570\u5B57" };
    if (bot === owner) return { ok: false, message: "\u7BA1\u7406\u5458 QQ \u53F7\u548C\u673A\u5668\u4EBA QQ \u53F7\u4E0D\u80FD\u76F8\u540C" };
    const inst = detectInstall(cfg.snowluma.dir);
    if (!inst.installed) return { ok: false, message: inst.reason };
    if (!await snowluma.running()) return { ok: false, message: "SnowLuma \u6CA1\u5728\u8FD0\u884C\uFF1A\u5148\u628A\u5B83\u542F\u52A8\u8D77\u6765" };
    const endpoint = snowlumaEndpoint();
    if (!endpoint.httpUrl) {
      return {
        ok: false,
        message: "SnowLuma \u914D\u7F6E\u91CC\u6CA1\u8BFB\u5230 OneBot HTTP \u5730\u5740\uFF1A\u5728 SnowLuma \u63A7\u5236\u53F0\u91CC\u7ED9\u5B83\u5F00\u4E00\u4E2A HTTP \u670D\u52A1"
      };
    }
    let json;
    try {
      json = await callAction(
        endpoint,
        "send_private_msg",
        {
          user_id: Number(owner),
          message: "\u3010Luma \u81EA\u6D4B\u3011\u6536\u5230\u8FD9\u6761\u6D88\u606F\u8BF4\u660E\u673A\u5668\u4EBA\u53F7\u5DF2\u7ECF\u80FD\u6B63\u5E38\u53D1\u6D88\u606F\u4E86\u3002",
          auto_escape: true
        },
        5e3
      );
    } catch (error) {
      const message = `\u6CA1\u8FDE\u4E0A QQ \u7F51\u5173\uFF1A${error instanceof Error ? error.message : String(error)}`;
      log.warn(`\u81EA\u6D4B\u6D88\u606F\u6CA1\u53D1\u51FA\u53BB\uFF1A${message}`);
      return { ok: false, message };
    }
    if (json.status !== "ok" && json.retcode !== 0) {
      const message = `\u53D1\u9001\u5931\u8D25\uFF1A${failText(json)}`;
      log.warn(`\u81EA\u6D4B\u6D88\u606F\u6CA1\u53D1\u51FA\u53BB\uFF1A${message}`);
      return { ok: false, message };
    }
    log.info("\u81EA\u6D4B\u6D88\u606F\u5DF2\u53D1\u5230\u7BA1\u7406\u5458 QQ");
    return { ok: true, message: "\u81EA\u6D4B\u6D88\u606F\u5DF2\u53D1\u51FA" };
  }
  async function snowlumaResetPassword() {
    const result = await snowluma.resetPassword();
    snowlumaRunning = result.ok || await snowluma.running();
    return result;
  }
  async function openLogsDir() {
    const dir = ensureDir(dataDir("logs"));
    return new Promise((resolve) => {
      const child = spawn2("explorer.exe", [dir], { detached: true, stdio: "ignore" });
      child.once("error", (error) => {
        log.warn(`\u6253\u5F00\u65E5\u5FD7\u6587\u4EF6\u5939\u5931\u8D25\uFF1A${error.message}`);
        resolve({ ok: false, message: `\u6253\u4E0D\u5F00\u65E5\u5FD7\u6587\u4EF6\u5939\uFF1A${error.message}` });
      });
      child.once("spawn", () => {
        child.unref();
        resolve({ ok: true, message: `\u65E5\u5FD7\u6587\u4EF6\u5939\u76EE\u5F55\uFF1A${dir}` });
      });
    });
  }
  return {
    /**
     * 插件装载时调用：先按需拉起 SnowLuma，再按需自动接入助手号。
     * @returns 两项都尽力做完（或失败记日志）后 resolve。
     */
    start() {
      return (async () => {
        if (cfg.snowluma.autoStart) await autoStartSnowLuma();
        if (cfg.autoAttach) await autoAttachBot();
      })().catch((error) => {
        log.warn("\u81EA\u52A8\u542F\u52A8 / \u81EA\u52A8\u63A5\u5165\u51FA\u9519\uFF1A", error.message);
      });
    },
    stop() {
      snowluma.dispose();
    },
    status,
    config() {
      return { ok: true, config: cfg, configFile: configFile() };
    },
    save(patch) {
      const before = cfg;
      cfg = saveConfig(mergeConfig(cfg, patch));
      syncSecrets();
      const changes = describeConfigChanges(before, cfg);
      log.info(changes ? `\u914D\u7F6E\u5DF2\u4FDD\u5B58\uFF1A${changes}` : "\u914D\u7F6E\u5DF2\u4FDD\u5B58\uFF1A\u6CA1\u6709\u53D8\u5316");
      return { ok: true, config: cfg, status: status() };
    },
    logs(limit = 200) {
      return { ok: true, logs: logger.recent(limit) };
    },
    reset() {
      snowluma.reset();
      snowlumaRunning = false;
      try {
        rmSync2(dataDir(), { recursive: true, force: true });
      } catch (error) {
        log.warn(`\u5220\u9664\u63D2\u4EF6\u6570\u636E\u76EE\u5F55\u5931\u8D25\uFF1A${error.message}`);
      }
      logger.clear();
      cfg = loadConfig();
      log.info("\u5DF2\u6E05\u7A7A\u63D2\u4EF6\u6570\u636E\uFF1A\u914D\u7F6E\u548C\u65E5\u5FD7\u56DE\u5230\u521D\u59CB\u72B6\u6001");
      return { ok: true, config: cfg, status: status() };
    },
    openLogsDir,
    checkDir(dir) {
      const inst = detectInstall(typeof dir === "string" ? dir : "");
      return { ok: true, installed: inst.installed, reason: inst.reason, version: inst.version };
    },
    snowlumaStart,
    snowlumaAttach,
    snowlumaUnload,
    snowlumaProcesses,
    snowlumaTestSend,
    snowlumaResetPassword,
    snowlumaPassword() {
      return { ok: true, password: snowluma.password(), auto: cfg.snowluma.passwordAuto };
    },
    endpoint() {
      return snowlumaEndpoint();
    }
  };
}

// src/host/routes.ts
function registerRoutes(options) {
  const { webServer, effect, prefix, control, runtime } = options;
  function send(res, code, body) {
    try {
      res.statusCode = code;
      res.setHeader?.("content-type", "application/json; charset=utf-8");
      res.setHeader?.("cache-control", "no-store");
      res.end?.(JSON.stringify(body));
    } catch {
    }
  }
  async function readBody(req) {
    let text = "";
    try {
      for await (const chunk of req) text += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
    } catch {
      return {};
    }
    try {
      return JSON.parse(text || "{}");
    } catch {
      return {};
    }
  }
  function pidOf(body) {
    const src = body && typeof body === "object" ? body : {};
    const value = typeof src.pid === "number" ? src.pid : Number(src.pid);
    return Number.isInteger(value) && value > 0 ? value : void 0;
  }
  async function answer(res, handler) {
    try {
      const result = await handler();
      if (result !== void 0) send(res, 200, result);
    } catch (error) {
      send(res, 200, { ok: false, message: redact(error?.message ?? String(error)) });
    }
  }
  function route(path, handler) {
    effect(
      () => webServer.register({
        kind: "exact",
        path: prefix + path,
        handler: (req, res) => {
          void answer(res, () => handler(req, res));
        }
      }),
      `luma: \u8DEF\u7531 ${path}`
    );
  }
  function logLimit(req) {
    try {
      const query = new URL(req.url ?? "/", "http://x").searchParams.get("limit");
      if (query) return Math.max(1, Math.min(500, Number(query) || 200));
    } catch {
    }
    return 200;
  }
  function messageLimit(req) {
    const query = queryValue(req, "limit");
    if (query) return Math.max(1, Math.min(1e3, Number(query) || 200));
    return 200;
  }
  function routePrefix(base, handler) {
    const full = prefix + base;
    effect(
      () => webServer.register({
        kind: "prefix",
        path: full,
        handler: (req, res) => {
          void answer(res, () => {
            const chatId = chatIdFrom(req, `${full}/`);
            if (chatId === null) return { ok: false, message: "\u7F3A\u5C11\u4F1A\u8BDD id" };
            return handler(chatId, req);
          });
        }
      }),
      `luma: \u8DEF\u7531 ${base}/:chatId`
    );
  }
  function chatIdFrom(req, base) {
    const path = (req.url ?? "/").split("?")[0] ?? "";
    if (!path.startsWith(base)) return null;
    const rest = path.slice(base.length);
    if (rest === "") return null;
    try {
      return decodeURIComponent(rest);
    } catch {
      return rest;
    }
  }
  function accessPatch(body) {
    const src = body && typeof body === "object" ? body : {};
    const patch = {};
    if (typeof src.read === "boolean") patch.read = src.read;
    if (typeof src.write === "boolean") patch.write = src.write;
    return patch;
  }
  function queryValue(req, name2) {
    try {
      return new URL(req.url ?? "/", "http://x").searchParams.get(name2) ?? "";
    } catch {
      return "";
    }
  }
  route("/status", () => control.status());
  route("/config", async (req) => {
    if (req.method !== "POST") return control.config();
    return control.save(await readBody(req));
  });
  route("/logs", (req) => control.logs(logLimit(req)));
  route("/reset", (req) => req.method === "POST" ? control.reset() : { ok: false, message: "\u8BF7\u7528 POST \u6E05\u7A7A\u63D2\u4EF6\u6570\u636E" });
  route(
    "/logs/open",
    (req) => req.method === "POST" ? control.openLogsDir() : { ok: false, message: "\u8BF7\u7528 POST \u6253\u5F00\u65E5\u5FD7\u6587\u4EF6\u5939" }
  );
  route("/snowluma/check", (req) => {
    let dir = "";
    try {
      dir = new URL(req.url ?? "/", "http://x").searchParams.get("dir") ?? "";
    } catch {
    }
    return control.checkDir(dir);
  });
  route("/snowluma/start", async () => {
    const result = await control.snowlumaStart();
    if (result.ok && control.endpoint().wsUrl === "") runtime.start();
    return result;
  });
  route("/snowluma/attach", async (req) => control.snowlumaAttach(pidOf(await readBody(req))));
  route("/snowluma/unload", async (req) => control.snowlumaUnload(pidOf(await readBody(req))));
  route("/snowluma/processes", () => control.snowlumaProcesses());
  route("/snowluma/test-send", () => control.snowlumaTestSend());
  route("/snowluma/reset-password", () => control.snowlumaResetPassword());
  route("/snowluma/password", () => control.snowlumaPassword());
  route("/access", () => ({ ok: true, owner: runtime.access.ownerChatId(), chats: runtime.access.list() }));
  route("/backfill", () => ({ ok: true, ...runtime.backfillState() }));
  route("/gaps", (req) => {
    const chatId = queryValue(req, "chatId");
    return { ok: true, gaps: runtime.gaps.list(chatId === "" ? void 0 : chatId) };
  });
  routePrefix("/access", async (chatId, req) => {
    if ((req.method ?? "GET").toUpperCase() !== "PUT") return { ok: false, message: "\u8BF7\u7528 PUT \u4FEE\u6539\u4F1A\u8BDD\u6743\u9650" };
    return { ok: true, ...runtime.setAccess(chatId, accessPatch(await readBody(req))) };
  });
  routePrefix("/feed", async (chatId, req) => {
    const method = (req.method ?? "GET").toUpperCase();
    if (method === "DELETE") return { ok: true, ...await runtime.removeChat(chatId, "api") };
    if (method === "GET") return { ok: true, chatId, messages: runtime.feed.read(chatId, { limit: messageLimit(req) }) };
    return { ok: false, message: "\u8BF7\u7528 GET \u8BFB\u53D6 / DELETE \u6E05\u9664\u4F1A\u8BDD\u6570\u636E" };
  });
}

// src/mock-qq/state.ts
var BOT = { uin: "88888", nick: "Luma" };
var MASTER = { uin: "10000", nick: "\u4E3B\u4EBA" };
var ACTORS = {
  master: MASTER,
  tongxueA: { uin: "20001", nick: "\u540C\u5B66A" },
  tongshiB: { uin: "20002", nick: "\u540C\u4E8BB" },
  lurenC: { uin: "30003", nick: "\u8DEF\u4EBAC" }
};
var CHATS = [
  { chatId: "private:10000", kind: "private", name: "\u4E3B\u4EBA\u79C1\u804A", actors: ["10000"] },
  { chatId: "private:20001", kind: "private", name: "\u540C\u5B66A\u79C1\u804A", actors: ["20001"] },
  { chatId: "private:20002", kind: "private", name: "\u540C\u4E8BB\u79C1\u804A", actors: ["20002"] },
  { chatId: "group:30001", kind: "group", name: "\u5927\u80A5\u9C7C\u6D4B\u8BD5\u7FA4", actors: ["10000", "20001", "20002"] },
  { chatId: "group:30002", kind: "group", name: "\u6478\u9C7C\u7FA4\uFF08\u4E3B\u4EBA\u4E0D\u5728\uFF09", actors: ["20001", "30003"] }
];
function actorByUin(uin) {
  if (uin === BOT.uin) return BOT;
  for (const actor of Object.values(ACTORS)) {
    if (actor.uin === uin) return actor;
  }
  return null;
}
function chatById(chatId) {
  return CHATS.find((chat) => chat.chatId === chatId) ?? null;
}
function canSend(chat, uin) {
  return uin === BOT.uin || chat.actors.includes(uin);
}
function createMockState(now = Date.now) {
  const messages = /* @__PURE__ */ new Map();
  let counter = 0;
  function bucketOf(chatId) {
    const chat = chatById(chatId);
    if (!chat) return null;
    let bucket = messages.get(chatId);
    if (!bucket) {
      bucket = [];
      messages.set(chatId, bucket);
    }
    return bucket;
  }
  return {
    append(chatId, uin, text) {
      const chat = chatById(chatId);
      if (!chat || !canSend(chat, uin)) return null;
      const actor = actorByUin(uin);
      if (!actor) return null;
      counter += 1;
      const rec = {
        v: 1,
        chatId,
        kind: chat.kind,
        mid: `mock-${counter}`,
        seq: counter,
        at: now(),
        uid: actor.uin,
        nick: actor.nick,
        role: chat.kind === "group" ? "member" : "",
        text,
        segs: text === "" ? [] : ["text"],
        // 与真实网关的归一化口径对齐：消息以 @机器人 开头才算 @ 了机器人
        atBot: /^\s*@Luma\b/.test(text),
        replyTo: null,
        recalled: false,
        src: "live",
        bf: null
      };
      const bucket = bucketOf(chatId);
      if (!bucket) return null;
      bucket.push(rec);
      return rec;
    },
    read(chatId, limit = 200) {
      const bucket = messages.get(chatId);
      if (bucket === void 0) return chatById(chatId) ? [] : null;
      return limit >= bucket.length ? [...bucket] : bucket.slice(bucket.length - limit);
    },
    reset() {
      messages.clear();
    }
  };
}

// src/mock-qq/routes.ts
function registerMockRoutes(options) {
  const { webServer, effect, prefix, mock } = options;
  function send(res, code, body) {
    try {
      res.statusCode = code;
      res.setHeader?.("content-type", "application/json; charset=utf-8");
      res.setHeader?.("cache-control", "no-store");
      res.end?.(JSON.stringify(body));
    } catch {
    }
  }
  async function readBody(req) {
    let text = "";
    try {
      for await (const chunk of req) text += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
    } catch {
      return {};
    }
    try {
      const parsed = JSON.parse(text || "{}");
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch {
      return {};
    }
  }
  async function answer(res, handler) {
    try {
      const result = await handler();
      if (result !== void 0) send(res, 200, result);
    } catch (error) {
      send(res, 200, { ok: false, message: redact(error?.message ?? String(error)) });
    }
  }
  function route(path, handler) {
    effect(
      () => webServer.register({
        kind: "exact",
        path: prefix + path,
        handler: (req, res) => {
          void answer(res, () => handler(req));
        }
      }),
      `luma: mock \u8DEF\u7531 ${path}`
    );
  }
  route("/mock/chats", () => ({ ok: true, chats: mock.views() }));
  const feedBase = prefix + "/mock/feed";
  effect(
    () => webServer.register({
      kind: "prefix",
      path: feedBase,
      handler: (req, res) => {
        void answer(res, () => {
          const path = (req.url ?? "/").split("?")[0] ?? "";
          if (!path.startsWith(`${feedBase}/`)) return { ok: false, message: "\u7F3A\u5C11\u4F1A\u8BDD id" };
          const chatId = decodeURIComponent(path.slice(`${feedBase}/`.length));
          if (chatId === "") return { ok: false, message: "\u7F3A\u5C11\u4F1A\u8BDD id" };
          const messages = mock.provider.readMessages(chatId);
          const known2 = mock.views().some((view) => view.chatId === chatId);
          if (!known2) return { ok: false, message: `\u4F1A\u8BDD\u4E0D\u5B58\u5728\uFF1A${chatId}` };
          return { ok: true, chatId, messages };
        });
      }
    }),
    "luma: mock \u8DEF\u7531 /mock/feed/:chatId"
  );
  route("/mock/send", async (req) => {
    if ((req.method ?? "POST").toUpperCase() !== "POST") return { ok: false, message: "\u8BF7\u7528 POST \u53D1\u9001\u6D88\u606F" };
    const body = await readBody(req);
    const chatId = typeof body.chatId === "string" ? body.chatId : "";
    const senderUin = typeof body.senderUin === "string" ? body.senderUin : "";
    const text = typeof body.text === "string" ? body.text : "";
    if (chatId === "" || senderUin === "") return { ok: false, message: "\u7F3A\u5C11\u4F1A\u8BDD\u6216\u53D1\u9001\u8005" };
    const rec = mock.send(chatId, senderUin, text);
    if (!rec) return { ok: false, message: "\u4F1A\u8BDD\u4E0D\u5B58\u5728\uFF0C\u6216\u8BE5\u8EAB\u4EFD\u4E0D\u5728\u8FD9\u4E2A\u4F1A\u8BDD\u91CC" };
    return { ok: true, mid: rec.mid };
  });
  route("/mock/reset", (req) => {
    if ((req.method ?? "POST").toUpperCase() !== "POST") return { ok: false, message: "\u8BF7\u7528 POST \u91CD\u7F6E\u6A21\u62DF" };
    mock.reset();
    return { ok: true };
  });
}

// src/mock-qq/index.ts
function createMockQQ(now = Date.now) {
  const state = createMockState(now);
  let agent = null;
  const subscribers = /* @__PURE__ */ new Set();
  function emit(rec) {
    agent?.(rec);
    for (const handler of subscribers) handler(rec);
  }
  function viewOf(chatId, messages) {
    const chat = chatById(chatId);
    if (!chat) throw new Error(`\u4F1A\u8BDD id \u4E0D\u5408\u6CD5\uFF1A${chatId}`);
    const senders = [];
    for (const uin of chat.actors) {
      const actor = actorByUin(uin);
      if (actor) senders.push({ uin: actor.uin, nick: actor.nick });
    }
    const lastRec = messages.length > 0 ? messages[messages.length - 1] : void 0;
    return {
      chatId,
      kind: chat.kind,
      name: chat.name,
      ownerIn: chat.actors.includes(MASTER.uin),
      memberCount: chat.actors.length + 1,
      senders,
      count: messages.length,
      last: lastRec ? { nick: lastRec.nick, text: lastRec.text, at: lastRec.at } : null
    };
  }
  function contactOf(chat) {
    return {
      kind: chat.kind,
      chatId: chat.chatId,
      name: chat.name,
      uin: chat.kind === "private" ? chat.actors[0] ?? "" : null,
      memberCount: chat.kind === "group" ? chat.actors.length + 1 : null,
      ownerIn: chat.actors.includes(MASTER.uin)
    };
  }
  const provider = {
    selfUin: BOT.uin,
    ownerUin: MASTER.uin,
    async sendMessage(target, text) {
      const rec = state.append(target.chatId, BOT.uin, text);
      return rec ? { ok: true, mid: rec.mid } : { ok: false, mid: null };
    },
    onMessage(handler) {
      subscribers.add(handler);
      return () => {
        subscribers.delete(handler);
      };
    },
    listContacts() {
      return CHATS.map((chat) => contactOf(chat));
    },
    listMembers(chatId) {
      const chat = chatById(chatId);
      if (!chat || chat.kind !== "group") return null;
      return chat.actors.map((uin) => actorByUin(uin)).filter((actor) => actor !== null).map((actor) => ({
        kind: "private",
        chatId: `private:${actor.uin}`,
        name: actor.nick,
        uin: actor.uin,
        memberCount: null,
        ownerIn: actor.uin === "10000"
      }));
    },
    readMessages(chatId, limit) {
      return state.read(chatId, limit) ?? [];
    }
  };
  return {
    provider,
    views() {
      return CHATS.map((chat) => viewOf(chat.chatId, state.read(chat.chatId) ?? []));
    },
    send(chatId, senderUin, text) {
      const rec = state.append(chatId, senderUin, text);
      if (rec) emit(rec);
      return rec;
    },
    reset() {
      state.reset();
    },
    setAgent(handler) {
      agent = handler;
    }
  };
}

// src/onebot/gateway.ts
function defaultWait(ms) {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
}
function defaultSocketFactory() {
  const candidate = globalThis.WebSocket;
  if (typeof candidate !== "function") return null;
  const Ctor = candidate;
  return (url) => new Ctor(url);
}
function hostOf(url) {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}
function withToken(wsUrl, token) {
  const clean = wsUrl.trim();
  if (token === "") return clean;
  return `${clean}${clean.includes("?") ? "&" : "?"}access_token=${encodeURIComponent(token)}`;
}
function createEventClient(options) {
  const now = options.now ?? Date.now;
  const log = options.log;
  const retryBaseMs = Math.max(0, options.retryBaseMs ?? 5e3);
  const retryMaxMs = Math.max(retryBaseMs, options.retryMaxMs ?? 6e4);
  const probeMs = Math.max(1, options.probeMs ?? 3e4);
  const connectTimeoutMs = Math.max(1, options.connectTimeoutMs ?? 1e4);
  const wait = options.wait ?? defaultWait;
  const factory = options.socket ?? defaultSocketFactory();
  let started = false;
  let stopped = false;
  let connected = false;
  let attempts = 0;
  let everReady = false;
  let warnedNoUrl = false;
  let warnedFailHost = "";
  let consecutiveFails = 0;
  let loopDone = Promise.resolve();
  let disconnectedAt = null;
  let current = null;
  let release = () => {
  };
  const stopSignal = new Promise((resolve) => {
    release = resolve;
  });
  async function waitOrStop(ms) {
    await Promise.race([wait(ms), stopSignal]);
  }
  function handleMessage(data) {
    if (typeof data !== "string") return false;
    let parsed;
    try {
      parsed = JSON.parse(data);
    } catch {
      log?.warn("OneBot \u63A8\u6765\u7684\u4E0D\u662F JSON\uFF0C\u5DF2\u4E22\u5F03");
      return false;
    }
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return false;
    const ev = parsed;
    if (typeof ev.echo === "string" && ev.echo !== "") return false;
    if (typeof ev.post_type !== "string") return false;
    const expected = (options.expectUin ?? "").trim();
    const self = ev.self_id;
    if (expected !== "" && self !== void 0 && self !== null && String(self) !== expected) {
      log?.error(`OneBot \u767B\u9519\u53F7\uFF1A\u4E8B\u4EF6 self_id=${String(self)}\uFF0C\u671F\u671B ${expected}\u3002\u65AD\u5F00\u8FDE\u63A5\u5E76\u4E22\u5F03\u8BE5\u4E8B\u4EF6`);
      consecutiveFails = 99;
      try {
        current?.close();
      } catch {
      }
      return false;
    }
    options.onEvent(ev);
    return expected === "" || self !== void 0 && self !== null;
  }
  function connectOnce(make, target) {
    return new Promise((resolve) => {
      const url = withToken(target.wsUrl, target.wsToken);
      let sock;
      try {
        sock = make(url);
      } catch (err) {
        log?.warn(`OneBot WS \u5730\u5740\u4E0D\u5408\u6CD5\uFF0C\u65E0\u6CD5\u8FDE\u63A5\uFF1A${err instanceof Error ? err.message : String(err)}`);
        consecutiveFails += 1;
        resolve();
        return;
      }
      current = sock;
      let settled = false;
      let opened = false;
      let verified = (options.expectUin ?? "").trim() === "";
      const markReady = () => {
        const at = now();
        if (!everReady) {
          everReady = true;
          log?.info(`OneBot \u4E8B\u4EF6\u8FDE\u63A5\u5DF2\u5EFA\u7ACB\uFF1A${hostOf(target.wsUrl)}`);
          options.onReady?.();
          return;
        }
        const from = disconnectedAt;
        if (from !== null) {
          log?.info(`OneBot \u4E8B\u4EF6\u8FDE\u63A5\u5DF2\u6062\u590D\uFF08\u65AD\u7EBF ${Math.round((at - from) / 1e3)} \u79D2\uFF09`);
          options.onReconnect?.({ from, to: at });
        }
        disconnectedAt = null;
      };
      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (current === sock) current = null;
        resolve();
      };
      const timer = setTimeout(() => {
        log?.warn(`OneBot WS \u5EFA\u8FDE\u8D85\u65F6\uFF08${connectTimeoutMs}ms\uFF09\uFF0C\u672C\u8F6E\u653E\u5F03`);
        try {
          sock.close();
        } catch {
        }
      }, connectTimeoutMs);
      timer.unref?.();
      sock.addEventListener("open", () => {
        clearTimeout(timer);
        opened = true;
        connected = true;
        consecutiveFails = 0;
        warnedFailHost = "";
        if (verified) markReady();
      });
      sock.addEventListener("message", (event) => {
        if (!opened) return;
        if (handleMessage(event.data) && !verified) {
          verified = true;
          markReady();
        }
      });
      sock.addEventListener("error", () => {
        if (opened) return;
        const host = hostOf(target.wsUrl);
        if (warnedFailHost !== host) {
          warnedFailHost = host;
          log?.warn(`OneBot WS \u8FDE\u4E0D\u4E0A\uFF1A${host}\uFF08\u81EA\u52A8\u91CD\u8BD5\u4E2D\uFF0C\u540C\u4E00\u5730\u5740\u8FDE\u7EED\u5931\u8D25\u4E0D\u518D\u91CD\u590D\u544A\u8B66\uFF09`);
        } else {
          log?.debug(`OneBot WS \u4ECD\u8FDE\u4E0D\u4E0A\uFF1A${host}\uFF08\u7B2C ${consecutiveFails + 1} \u6B21\u5931\u8D25\uFF09`);
        }
        try {
          sock.close();
        } catch {
        }
        finish();
      });
      sock.addEventListener("close", () => {
        if (opened) {
          opened = false;
          connected = false;
          disconnectedAt = now();
        } else {
          consecutiveFails += 1;
        }
        finish();
      });
      void stopSignal.then(() => {
        try {
          sock.close();
        } catch {
        }
        finish();
      });
    });
  }
  async function loop(make) {
    while (!stopped) {
      const target = options.endpoint();
      if (!target.wsUrl) {
        if (!warnedNoUrl) {
          warnedNoUrl = true;
          log?.warn("SnowLuma \u914D\u7F6E\u91CC\u6CA1\u8BFB\u5230 OneBot WS \u5730\u5740\uFF1A\u6682\u65F6\u6536\u4E0D\u5230\u5B9E\u65F6\u4E8B\u4EF6\uFF0C\u914D\u7F6E\u6539\u597D\u540E\u4F1A\u81EA\u52A8\u63A5\u4E0A");
        }
        await waitOrStop(probeMs);
        continue;
      }
      warnedNoUrl = false;
      attempts += 1;
      await connectOnce(make, target);
      if (stopped) break;
      const backoff = Math.min(retryMaxMs, retryBaseMs * 2 ** Math.min(consecutiveFails, 30));
      await waitOrStop(backoff);
    }
  }
  return {
    start() {
      if (started) return;
      started = true;
      if (factory === null) {
        log?.error("\u5F53\u524D Node \u6CA1\u6709 WebSocket \u5168\u5C40\u5BF9\u8C61\uFF0COneBot \u4E8B\u4EF6\u63A5\u5165\u4E0D\u53EF\u7528\uFF08\u9700\u8981 Node \u2265 22\uFF09");
        return;
      }
      loopDone = loop(factory);
    },
    async stop() {
      stopped = true;
      release();
      try {
        current?.close();
      } catch {
      }
      await loopDone;
    },
    state() {
      return { connected, attempts };
    }
  };
}

// src/qq-agent-loop/queue.ts
function createSerialQueue() {
  const pending = [];
  let running = false;
  let waiters = [];
  async function drain() {
    if (running) return;
    running = true;
    while (pending.length > 0) {
      const task = pending.shift();
      if (!task) break;
      try {
        await task();
      } catch {
      }
    }
    running = false;
    const waiting = waiters;
    waiters = [];
    for (const resolve of waiting) resolve();
  }
  return {
    push(task) {
      pending.push(task);
      void drain();
    },
    size() {
      return pending.length + (running ? 1 : 0);
    },
    idle() {
      if (!running && pending.length === 0) return Promise.resolve();
      return new Promise((resolve) => {
        waiters.push(resolve);
      });
    }
  };
}

// src/qq-agent-loop/router.ts
function createRouter(options) {
  const { provider, store, now, dispatch, log } = options;
  return {
    handle(rec) {
      if (!shouldHandle(provider, rec)) {
        log("skip", `\u8DF3\u8FC7 ${rec.chatId} \u7684\u6D88\u606F\uFF08${rec.nick}\uFF09\uFF1A\u975E\u5B9E\u65F6 / \u5DF2\u64A4\u56DE / \u673A\u5668\u4EBA\u81EA\u5DF1 / \u7A7A\u5185\u5BB9`);
        return;
      }
      log("message", `${rec.nick}(${rec.uid}) @ ${rec.chatId}\uFF1A${oneLine(rec.text)}`);
      const watches = store.subscriptions().filter((item) => item.status === "active" && inScope(item, rec));
      if (isMasterPrivate(provider, rec)) {
        const judgeIds2 = watches.filter((item) => item.trigger.type !== "keyword").map((item) => item.id);
        log("wake", judgeIds2.length > 0 ? `\u4E3B\u4EBA\u79C1\u804A\uFF0C\u5524\u9192 agent\uFF08\u5F85\u5224\u5B9A\u8BA2\u9605 ${judgeIds2.join("\u3001")}\uFF09` : "\u4E3B\u4EBA\u79C1\u804A\uFF0C\u5524\u9192 agent");
        dispatch({ kind: "master", rec, subscriptionIds: judgeIds2 });
        return;
      }
      for (const subscription of watches) {
        if (subscription.trigger.type !== "keyword") continue;
        if (!keywordMatches(subscription, rec.text)) continue;
        fire(subscription);
        log("wake", `\u8BA2\u9605 ${subscription.id} \u673A\u68B0\u547D\u4E2D\uFF0C\u5524\u9192 agent \u6267\u884C\uFF1A${subscription.triggerAction}`);
        dispatch({
          kind: "subscription",
          rec,
          subscriptionId: subscription.id,
          jobId: subscription.jobId,
          triggerAction: subscription.triggerAction
        });
      }
      const judgeIds = watches.filter((item) => item.trigger.type !== "keyword").map((item) => item.id);
      if (judgeIds.length > 0) {
        log("wake", `\u5524\u9192 agent \u5224\u5B9A\u8BA2\u9605 ${judgeIds.join("\u3001")} \u662F\u5426\u547D\u4E2D`);
        dispatch({ kind: "judge", rec, subscriptionIds: judgeIds });
      }
    }
  };
  function fire(subscription) {
    const at = now();
    store.updateSubscription(subscription.id, {
      triggeredCount: subscription.triggeredCount + 1,
      lastTriggeredAt: at,
      ...subscription.once ? { status: "ended" } : {}
    });
    if (subscription.jobId) {
      store.addToolResult(subscription.jobId, {
        name: "triggerSubscription",
        params: { id: subscription.id },
        returns: { ok: true, triggerAction: subscription.triggerAction, jobId: subscription.jobId },
        at
      });
    }
  }
}
function shouldHandle(provider, rec) {
  if (rec.src !== "live") return false;
  if (rec.recalled) return false;
  if (rec.uid === provider.selfUin) return false;
  return rec.text.trim() !== "";
}
function isMasterPrivate(provider, rec) {
  return rec.kind === "private" && rec.chatId === `private:${provider.ownerUin}`;
}
function inScope(subscription, rec) {
  return subscription.scope.some((scope) => {
    if (scope.chatId !== rec.chatId) return false;
    if (scope.senders === null || scope.senders.length === 0) return true;
    return scope.senders.includes(rec.uid);
  });
}
function keywordMatches(subscription, text) {
  if (subscription.trigger.type !== "keyword") return false;
  const keywords = subscription.trigger.keywords;
  if (keywords.length === 0) return true;
  const lower = text.toLowerCase();
  return keywords.some((word) => lower.includes(word.toLowerCase()));
}
function oneLine(text) {
  return text.replace(/\s+/g, " ").trim();
}

// src/qq-agent-loop/tools.ts
var TOOL_SCHEMAS = [
  {
    name: "queryContacts",
    description: "\u67E5\u8BE2\u673A\u5668\u4EBA\u6240\u5728\u7684\u4F1A\u8BDD\uFF08\u7FA4\u804A / \u79C1\u804A\uFF09\u3002\u4F20 chatId \u65F6\u5C55\u5F00\u8BE5\u7FA4\u6210\u5458\uFF1B\u4F20 keyword \u65F6\u6309\u540D\u5B57\u6216 chatId \u8FC7\u6EE4\u3002\u4E0D\u77E5\u9053 chatId \u65F6\u5148\u7528\u5B83\u3002",
    parameters: {
      type: "object",
      properties: {
        chatId: { type: "string", description: "\u8981\u5C55\u5F00\u6210\u5458\u7684\u7FA4\u4F1A\u8BDD id\uFF0C\u4F8B\u5982 group:30001" },
        keyword: { type: "string", description: "\u6309\u7FA4\u540D / \u6635\u79F0 / chatId \u8FC7\u6EE4" }
      },
      additionalProperties: false
    }
  },
  {
    name: "queryMessages",
    description: "\u8BFB\u53D6\u67D0\u4E2A\u4F1A\u8BDD\u6700\u8FD1\u7684\u6D88\u606F\u3002\u53EF\u7528\u4E8E\u786E\u8BA4\u4E0A\u4E0B\u6587\u6216\u6838\u5BF9\u8BA2\u9605\u6761\u4EF6\u3002",
    parameters: {
      type: "object",
      properties: {
        chatId: { type: "string", description: "\u4F1A\u8BDD id\uFF0C\u4F8B\u5982 group:30001 \u6216 private:10000" },
        limit: { type: "number", description: "\u53D6\u6700\u8FD1\u591A\u5C11\u6761\uFF0C\u9ED8\u8BA4 20\uFF0C\u6700\u591A 50" },
        keyword: { type: "string", description: "\u53EA\u4FDD\u7559\u5305\u542B\u8BE5\u5173\u952E\u8BCD\u7684\u6D88\u606F" }
      },
      required: ["chatId"],
      additionalProperties: false
    }
  },
  {
    name: "queryJobs",
    description: "\u67E5\u8BE2\u4EFB\u52A1\u5217\u8868\uFF1B\u4F20 id \u65F6\u67E5\u5355\u4E2A\u4EFB\u52A1\uFF08\u542B\u5B8C\u6574\u5DE5\u5177\u6267\u884C\u8D26\u672C\uFF09\u3002",
    parameters: {
      type: "object",
      properties: { id: { type: "string", description: "\u4EFB\u52A1 id\uFF0C\u4F8B\u5982 job-1" } },
      additionalProperties: false
    }
  },
  {
    name: "querySubscriptions",
    description: "\u67E5\u8BE2\u8BA2\u9605\u5217\u8868\uFF1B\u4F20 id \u65F6\u67E5\u5355\u4E2A\u8BA2\u9605\u3002",
    parameters: {
      type: "object",
      properties: { id: { type: "string", description: "\u8BA2\u9605 id\uFF0C\u4F8B\u5982 sub-1" } },
      additionalProperties: false
    }
  },
  {
    name: "job",
    description: "\u521B\u5EFA\u6216\u66F4\u65B0\u4E00\u4E2A\u957F\u671F\u4EFB\u52A1\u3002\u4E0D\u4F20 id \u8868\u793A\u65B0\u5EFA\uFF08\u8FD4\u56DE\u65B0 id\uFF09\uFF1B\u4F20 id \u8868\u793A\u66F4\u65B0\u6458\u8981 / \u72B6\u6001\u7B49\u5B57\u6BB5\u3002\u51E1\u662F\u9700\u8981\u8DE8\u591A\u8F6E\u63A8\u8FDB\u7684\u4E8B\uFF0C\u90FD\u5E94\u8BE5\u5EFA\u4EFB\u52A1\u3002",
    parameters: {
      type: "object",
      properties: {
        id: { type: "string", description: "\u8981\u66F4\u65B0\u7684\u4EFB\u52A1 id\uFF1B\u65B0\u5EFA\u65F6\u4E0D\u8981\u4F20" },
        name: { type: "string", description: "\u4EFB\u52A1\u540D" },
        description: { type: "string", description: "\u5B8C\u6574\u9700\u6C42\u63CF\u8FF0" },
        abstract: { type: "string", description: "\u5F53\u524D\u8FDB\u5C55\u6458\u8981\uFF0C\u4F9B\u4E0B\u4E00\u8F6E\u5FEB\u901F\u63A5\u4E0A" },
        state: { type: "string", enum: ["needs_info", "running", "done", "stopped"], description: "\u4EFB\u52A1\u72B6\u6001" }
      },
      additionalProperties: false
    }
  },
  {
    name: "sendMessage",
    description: "\u5F80\u6307\u5B9A\u4F1A\u8BDD\u53D1\u4E00\u6761\u6587\u5B57\u6D88\u606F\u3002\u4E0D\u9700\u8981\u56DE\u590D\u65F6\u4E0D\u8981\u8C03\u7528\u3002",
    parameters: {
      type: "object",
      properties: {
        target: {
          type: "object",
          description: "\u53D1\u5230\u54EA",
          properties: {
            kind: { type: "string", enum: ["group", "private"] },
            chatId: { type: "string", description: "\u4F1A\u8BDD id\uFF0C\u4F8B\u5982 private:10000" }
          },
          required: ["kind", "chatId"],
          additionalProperties: false
        },
        text: { type: "string", description: "\u6D88\u606F\u5185\u5BB9" }
      },
      required: ["target", "text"],
      additionalProperties: false
    }
  },
  {
    name: "ask",
    description: "\u5411\u67D0\u4EBA\u63D0\u95EE\u5E76\u7B49\u5F85\u56DE\u590D\uFF1A\u53D1\u51FA\u95EE\u9898\uFF0C\u540C\u65F6\u521B\u5EFA\u4E00\u4E2A reply \u8BA2\u9605\uFF0C\u5BF9\u65B9\u56DE\u590D\u540E\u81EA\u52A8\u5524\u9192\u5E76\u7EE7\u7EED\u63A8\u8FDB job\u3002\u9700\u8981\u4E3B\u4EBA\u786E\u8BA4\u4FE1\u606F\u65F6\u4F18\u5148\u7528\u5B83\u3002",
    parameters: {
      type: "object",
      properties: {
        jobId: { type: "string", description: "\u5173\u8054\u4EFB\u52A1 id" },
        target: {
          type: "object",
          description: "\u95EE\u8C01",
          properties: {
            kind: { type: "string", enum: ["group", "private"] },
            chatId: { type: "string" }
          },
          required: ["kind", "chatId"],
          additionalProperties: false
        },
        text: { type: "string", description: "\u95EE\u9898\u5185\u5BB9" },
        replyScope: {
          type: "object",
          description: "\u76D1\u542C\u54EA\u91CC\u7684\u56DE\u590D\uFF1B\u7F3A\u7701\u7B49\u4E8E target",
          properties: {
            kind: { type: "string", enum: ["group", "private"] },
            chatId: { type: "string" },
            senders: {
              type: "array",
              items: { type: "string" },
              description: "\u53EA\u76D1\u542C\u8FD9\u4E9B QQ \u53F7\uFF1B\u4E0D\u4F20\u8868\u793A\u4E0D\u9650\u5236\uFF0C\u7A7A\u6570\u7EC4\u8868\u793A\u4EFB\u610F\u4EBA"
            }
          },
          required: ["kind", "chatId"],
          additionalProperties: false
        }
      },
      required: ["jobId", "target", "text"],
      additionalProperties: false
    }
  },
  {
    name: "subscription",
    description: "\u521B\u5EFA\u4E00\u4E2A\u8BA2\u9605\uFF0C\u7528\u4E8E\u76EF\u4F4F\u67D0\u4E2A\u4F1A\u8BDD\u7684\u540E\u7EED\u6D88\u606F\u3002keyword \u7531\u7A0B\u5E8F\u673A\u68B0\u5339\u914D\uFF08keywords \u4E3A\u7A7A\u8868\u793A\u4EFB\u610F\u6D88\u606F\uFF09\uFF1Bsemantic / reply \u7531\u4F60\u5728\u6536\u5230\u6D88\u606F\u65F6\u5224\u65AD\u662F\u5426\u547D\u4E2D\u3002",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string", description: "\u4E00\u53E5\u8BDD\u6807\u9898\uFF0C\u8BF4\u660E\u5728\u7B49\u4EC0\u4E48" },
        jobId: { type: "string", description: "\u5173\u8054\u4EFB\u52A1 id\uFF1B\u7F3A\u7701\u7528\u5F53\u524D\u4EFB\u52A1" },
        scope: {
          type: "array",
          description: "\u76D1\u542C\u8303\u56F4\uFF08\u591A\u4E2A\u4F1A\u8BDD\u53D6\u5E76\u96C6\uFF09",
          items: {
            type: "object",
            properties: {
              kind: { type: "string", enum: ["group", "private"] },
              chatId: { type: "string" },
              senders: {
                type: "array",
                items: { type: "string" },
                description: "\u53EA\u76D1\u542C\u8FD9\u4E9B QQ \u53F7\uFF1B\u4E0D\u4F20\u8868\u793A\u4E0D\u9650\u5236\uFF0C\u7A7A\u6570\u7EC4\u8868\u793A\u4EFB\u610F\u4EBA"
              }
            },
            required: ["kind", "chatId"],
            additionalProperties: false
          }
        },
        trigger: {
          type: "object",
          description: "\u89E6\u53D1\u6761\u4EF6",
          properties: {
            type: { type: "string", enum: ["keyword", "semantic", "reply"] },
            keywords: { type: "array", items: { type: "string" }, description: "type=keyword \u65F6\u4F7F\u7528" },
            instruction: { type: "string", description: "type=semantic/reply \u65F6\u4F7F\u7528\uFF1A\u8FD9\u6761\u6D88\u606F\u662F\u5426\u6EE1\u8DB3\u8BE5\u6761\u4EF6" },
            mid: { type: "string", description: "type=reply \u65F6\u4F7F\u7528\uFF1A\u56DE\u590D\u54EA\u6761\u6D88\u606F" }
          },
          required: ["type"],
          additionalProperties: false
        },
        once: { type: "boolean", description: "\u53EA\u89E6\u53D1\u4E00\u6B21\uFF1F\u9ED8\u8BA4 false" },
        triggerAction: { type: "string", description: "\u547D\u4E2D\u540E\u4EA4\u7ED9 agent \u7684\u4E0B\u4E00\u6B65\u6307\u4EE4\uFF0C\u4F8B\u5982\u300C\u901A\u77E5 master\u300D" }
      },
      required: ["title", "scope", "trigger", "triggerAction"],
      additionalProperties: false
    }
  },
  {
    name: "triggerSubscription",
    description: "\u628A\u4E00\u4E2A\u8BA2\u9605\u6807\u8BB0\u4E3A\u5DF2\u89E6\u53D1\uFF0C\u5E76\u53D6\u56DE\u5B83\u7684 triggerAction\u3002\u4EC5\u5F53\u5F53\u524D\u6D88\u606F\u786E\u5B9E\u6EE1\u8DB3\u8BA2\u9605\u6761\u4EF6\u65F6\u8C03\u7528\u3002",
    parameters: {
      type: "object",
      properties: { id: { type: "string", description: "\u8BA2\u9605 id" } },
      required: ["id"],
      additionalProperties: false
    }
  }
];
async function runTool(name2, args, runtime) {
  switch (name2) {
    case "queryContacts":
      return queryContacts(args, runtime);
    case "queryMessages":
      return queryMessages(args, runtime);
    case "queryJobs":
      return queryJobs(args, runtime);
    case "querySubscriptions":
      return querySubscriptions(args, runtime);
    case "job":
      return upsertJob(args, runtime);
    case "sendMessage":
      return sendMessage(args, runtime);
    case "ask":
      return ask(args, runtime);
    case "subscription":
      return createSubscription(args, runtime);
    case "triggerSubscription":
      return triggerSubscription(args, runtime);
    default:
      return fail(`\u672A\u77E5\u5DE5\u5177\uFF1A${name2}`);
  }
}
function queryContacts(args, runtime) {
  const chatId = asText(args.chatId);
  if (chatId) {
    const members = runtime.provider.listMembers(chatId);
    if (!members) return fail(`\u4E0D\u662F\u7FA4\u4F1A\u8BDD\u6216\u4E0D\u5B58\u5728\uFF1A${chatId}`);
    return ok({ chatId, members: members.map(contactView) });
  }
  const keyword = asText(args.keyword).toLowerCase();
  const chats = runtime.provider.listContacts().filter((contact) => !keyword || contact.name.toLowerCase().includes(keyword) || contact.chatId.toLowerCase().includes(keyword));
  return ok({ chats: chats.map(contactView) });
}
function queryMessages(args, runtime) {
  const chatId = asText(args.chatId);
  if (!chatId) return fail("chatId \u4E0D\u80FD\u4E3A\u7A7A");
  const limit = clampNumber(args.limit, 20, 1, 50);
  const keyword = asText(args.keyword);
  const records = runtime.provider.readMessages(chatId, limit).filter((record) => !keyword || record.text.includes(keyword));
  return ok({
    chatId,
    messages: records.map((record) => ({
      at: record.at,
      uid: record.uid,
      nick: record.nick,
      role: record.role,
      text: record.recalled ? "\uFF08\u5DF2\u64A4\u56DE\uFF09" : record.text,
      atBot: record.atBot
    }))
  });
}
function queryJobs(args, runtime) {
  const id = asText(args.id);
  if (id) {
    const job = runtime.store.job(id);
    return job ? ok({ job }) : fail(`\u4EFB\u52A1\u4E0D\u5B58\u5728\uFF1A${id}`);
  }
  return ok({ jobs: runtime.store.jobs() });
}
function querySubscriptions(args, runtime) {
  const id = asText(args.id);
  if (id) {
    const subscription = runtime.store.subscription(id);
    return subscription ? ok({ subscription }) : fail(`\u8BA2\u9605\u4E0D\u5B58\u5728\uFF1A${id}`);
  }
  return ok({ subscriptions: runtime.store.subscriptions() });
}
function upsertJob(args, runtime) {
  const id = asText(args.id);
  const state = asJobState(args.state);
  if (args.state !== void 0 && !state) return fail(`state \u53EA\u80FD\u662F needs_info / running / done / stopped`);
  if (id) {
    const updated = runtime.store.updateJob(id, {
      name: asText(args.name) || void 0,
      description: args.description === void 0 ? void 0 : asText(args.description),
      abstract: args.abstract === void 0 ? void 0 : asText(args.abstract),
      state: state ?? void 0
    });
    if (!updated) return fail(`\u4EFB\u52A1\u4E0D\u5B58\u5728\uFF1A${id}`);
    return { returns: { ok: true, id }, jobId: id };
  }
  const job = runtime.store.createJob({
    name: asText(args.name) || void 0,
    description: args.description === void 0 ? void 0 : asText(args.description),
    abstract: args.abstract === void 0 ? void 0 : asText(args.abstract),
    state: state ?? void 0
  });
  return { returns: { ok: true, id: job.id }, jobId: job.id };
}
async function sendMessage(args, runtime) {
  const target = asTarget(args.target) ?? { kind: "private", chatId: runtime.chatId };
  const text = asText(args.text);
  if (!text) return fail("text \u4E0D\u80FD\u4E3A\u7A7A");
  const sent = await runtime.provider.sendMessage(target, text);
  if (!sent.ok) return fail(`\u53D1\u9001\u5931\u8D25\uFF1A${target.chatId} \u4E0D\u5B58\u5728\u6216\u4E0D\u53EF\u53D1`);
  return { returns: { ok: true, mid: sent.mid }, jobId: runtime.jobId };
}
async function ask(args, runtime) {
  const jobId = asText(args.jobId) || runtime.jobId;
  const target = asTarget(args.target);
  const question = asText(args.text);
  if (!jobId) return fail("ask \u9700\u8981 jobId\uFF08\u5148\u5EFA\u4EFB\u52A1\u518D\u63D0\u95EE\uFF09");
  if (!target) return fail("target \u9700\u8981 kind + chatId");
  if (!question) return fail("text \u4E0D\u80FD\u4E3A\u7A7A");
  const sent = await runtime.provider.sendMessage(target, question);
  if (!sent.ok || !sent.mid) return fail(`\u63D0\u95EE\u53D1\u9001\u5931\u8D25\uFF1A${target.chatId}`);
  const replyScope = asScope(args.replyScope) ?? { kind: target.kind, chatId: target.chatId, senders: null };
  const subscription = runtime.store.createSubscription({
    title: `\u7B49\u5F85 ${replyScope.chatId} \u56DE\u590D\uFF1A${question}`,
    jobId,
    scope: [replyScope],
    trigger: {
      type: "reply",
      mid: sent.mid,
      instruction: `\u672C\u6D88\u606F\u80FD\u5426\u56DE\u7B54 \u201C${question}\u201D \u8FD9\u4E2A\u95EE\u9898`
    },
    once: true,
    triggerAction: `\u7EE7\u7EED\u63A8\u8FDB job:${jobId}`
  });
  return {
    returns: { ok: true, jobId, subscriptionId: subscription.id, mid: sent.mid },
    jobId
  };
}
function createSubscription(args, runtime) {
  const title = asText(args.title);
  const scope = asScopes(args.scope);
  const trigger = asTrigger(args.trigger);
  const triggerAction = asText(args.triggerAction);
  if (!title) return fail("title \u4E0D\u80FD\u4E3A\u7A7A");
  if (!scope.length) return fail("scope \u81F3\u5C11\u9700\u8981\u4E00\u4E2A\u4F1A\u8BDD");
  if (!trigger) return fail("trigger.type \u53EA\u80FD\u662F keyword / semantic / reply\uFF0C\u4E14\u53C2\u6570\u5B8C\u6574");
  if (!triggerAction) return fail("triggerAction \u4E0D\u80FD\u4E3A\u7A7A");
  const jobId = asText(args.jobId) || runtime.jobId;
  const subscription = runtime.store.createSubscription({
    title,
    jobId,
    scope,
    trigger,
    once: args.once === true,
    triggerAction
  });
  return { returns: { ok: true, id: subscription.id }, jobId };
}
function triggerSubscription(args, runtime) {
  const id = asText(args.id);
  if (!id) return fail("id \u4E0D\u80FD\u4E3A\u7A7A");
  const subscription = runtime.store.subscription(id);
  if (!subscription) return fail(`\u8BA2\u9605\u4E0D\u5B58\u5728\uFF1A${id}`);
  if (subscription.status !== "active") return fail(`\u8BA2\u9605\u5DF2\u7ED3\u675F\uFF1A${id}`);
  runtime.store.updateSubscription(id, {
    triggeredCount: subscription.triggeredCount + 1,
    lastTriggeredAt: runtime.now(),
    ...subscription.once ? { status: "ended" } : {}
  });
  return {
    returns: { ok: true, triggerAction: subscription.triggerAction, jobId: subscription.jobId },
    jobId: subscription.jobId ?? runtime.jobId
  };
}
function contactView(contact) {
  return {
    kind: contact.kind,
    chatId: contact.chatId,
    name: contact.name,
    uin: contact.uin,
    memberCount: contact.memberCount,
    ownerIn: contact.ownerIn
  };
}
function fail(error) {
  return { returns: { ok: false, error }, jobId: null };
}
function ok(returns) {
  return { returns: { ok: true, ...returns }, jobId: null };
}
function asText(value) {
  return typeof value === "string" ? value.trim() : "";
}
function clampNumber(value, fallback, min, max) {
  const number = typeof value === "number" && Number.isFinite(value) ? Math.floor(value) : fallback;
  return Math.min(max, Math.max(min, number));
}
function asJobState(value) {
  return value === "needs_info" || value === "running" || value === "done" || value === "stopped" ? value : null;
}
function asTarget(value) {
  if (!value || typeof value !== "object") return null;
  const record = value;
  const kind = record.kind;
  const chatId = asText(record.chatId);
  if (kind !== "group" && kind !== "private" || !chatId) return null;
  return { kind, chatId };
}
function asScope(value) {
  const target = asTarget(value);
  if (!target) return null;
  const record = value;
  const senders = record.senders;
  return {
    kind: target.kind,
    chatId: target.chatId,
    senders: Array.isArray(senders) ? senders.filter((item) => typeof item === "string") : null
  };
}
function asScopes(value) {
  if (!Array.isArray(value)) return [];
  return value.map(asScope).filter((scope) => scope !== null);
}
function asTrigger(value) {
  if (!value || typeof value !== "object") return null;
  const record = value;
  const type = record.type;
  if (type === "keyword") {
    const keywords = Array.isArray(record.keywords) ? record.keywords.filter((item) => typeof item === "string" && item.trim().length > 0) : [];
    return { type: "keyword", keywords };
  }
  if (type === "semantic") {
    const instruction = asText(record.instruction);
    return instruction ? { type: "semantic", instruction } : null;
  }
  if (type === "reply") {
    const mid = asText(record.mid);
    const instruction = asText(record.instruction);
    return mid && instruction ? { type: "reply", mid, instruction } : null;
  }
  return null;
}

// src/qq-agent-loop/prompt.ts
var MESSAGES_PER_CHAT = 8;
function buildSystemPrompt() {
  return [
    "\u4F60\u662F\u4E00\u4E2A QQ \u52A9\u624B\uFF0C\u540D\u5B57\u53EB Luma\u3002\u4F60\u66FF\u4E3B\u4EBA\u5904\u7406 QQ \u4E0A\u7684\u6D88\u606F\uFF0C\u65E2\u80FD\u76F4\u63A5\u804A\u5929\uFF0C\u4E5F\u80FD\u957F\u671F\u8DDF\u8E2A\u4E8B\u60C5\u3002",
    "",
    "\u5DE5\u4F5C\u65B9\u5F0F\uFF1A",
    "- \u6BCF\u4E00\u8F6E\u90FD\u4F1A\u62FF\u5230\u5B8C\u6574\u73B0\u573A\uFF08\u4F1A\u8BDD\u5217\u8868\u3001\u6700\u8FD1\u6D88\u606F\u3001\u4EFB\u52A1\u3001\u8BA2\u9605\u3001\u672C\u6761\u6D88\u606F\u3001\u89E6\u53D1\u6765\u6E90\uFF09\uFF0C\u5DF2\u77E5\u4FE1\u606F\u4E0D\u7528\u91CD\u590D\u67E5\u8BE2\u3002",
    "- \u6240\u6709\u52A8\u4F5C\u90FD\u901A\u8FC7\u5DE5\u5177\u5B8C\u6210\uFF1B\u4E0D\u8981\u7F16\u9020 chatId\uFF0C\u4E00\u5F8B\u4F7F\u7528\u73B0\u573A\u5217\u51FA\u7684\u4F1A\u8BDD id\u3002",
    "- \u9700\u8981\u8DE8\u591A\u8F6E\u63A8\u8FDB\u7684\u4E8B\u60C5\uFF0C\u5148\u7528 job \u5DE5\u5177\u5EFA\u4EFB\u52A1\uFF1B\u4E4B\u540E\u7528\u540C\u4E00\u4E2A jobId \u66F4\u65B0\u6458\u8981\u548C\u72B6\u6001\u3002",
    "- \u9700\u8981\u67D0\u4EBA\u786E\u8BA4\u4FE1\u606F\u65F6\uFF0C\u7528 ask \u5DE5\u5177\uFF08\u53D1\u95EE\u9898 + \u81EA\u52A8\u5EFA reply \u8BA2\u9605\uFF09\uFF0C\u4E0D\u8981\u53EA\u53D1\u6D88\u606F\u50BB\u7B49\u3002",
    "- \u7528\u6237\u63D0\u5230\u7684\u7FA4\u540D/\u4EBA\u540D\uFF0C\u5982\u679C\u4F1A\u8BDD\u5217\u8868\u91CC\u6CA1\u6709\u5B8C\u5168\u540C\u540D\u7684\u4F1A\u8BDD\uFF0C\u5148\u7528 ask \u5411\u4E3B\u4EBA\u786E\u8BA4\u6307\u7684\u662F\u54EA\u4E00\u4E2A\uFF0C\u4E0D\u8981\u9760\u540D\u5B57\u5305\u542B\u5173\u7CFB\u81EA\u884C\u731C\u6D4B\u3002",
    "- \u5173\u952E\u4FE1\u606F\u5C1A\u672A\u786E\u8BA4\u7684\u4EFB\u52A1\uFF0Cstate \u7528 needs_info\uFF1B\u786E\u8BA4\u6E05\u695A\u5E76\u5F00\u59CB\u63A8\u8FDB\u540E\u518D\u6539\u6210 running\u3002",
    "- \u9700\u8981\u76EF\u4F4F\u540E\u7EED\u6D88\u606F\u65F6\uFF0C\u7528 subscription \u5DE5\u5177\uFF1A\u5173\u952E\u8BCD\u6761\u4EF6\u7528 keyword\uFF0C\u8BED\u4E49\u6761\u4EF6\u7528 semantic\uFF0C\u7B49\u5F85\u67D0\u6761\u6D88\u606F\u7684\u56DE\u590D\u7528 reply\u3002",
    "- \u5F53\u300C\u89E6\u53D1\u6765\u6E90\u300D\u663E\u793A\u67D0\u4E2A\u8BA2\u9605\u88AB\u547D\u4E2D\u65F6\uFF0C\u5FC5\u987B\u6267\u884C\u5B83\u7684\u89E6\u53D1\u52A8\u4F5C\u3002",
    "- \u5DE5\u5177\u8FD4\u56DE triggerAction \u65F6\uFF0C\u6309\u5B83\u7EE7\u7EED\u63A8\u8FDB\uFF0C\u76F4\u5230\u786E\u5B9E\u4E0D\u9700\u8981\u518D\u8C03\u7528\u5DE5\u5177\u3002",
    "- \u4EFB\u52A1\u72B6\u6001\u542B\u4E49\uFF1Aneeds_info \u7F3A\u4FE1\u606F\u3001running \u63A8\u8FDB\u4E2D\u3001done \u5B8C\u6210\u3001stopped \u505C\u6B62\u3002\u4EFB\u52A1\u6709\u65B0\u8FDB\u5C55\u5C31\u53CA\u65F6\u66F4\u65B0 abstract\u3002",
    "- \u666E\u901A\u6D88\u606F\u9700\u8981\u56DE\u5E94\u65F6\u624D\u8C03\u7528 sendMessage\uFF1B\u7FA4\u91CC\u6CA1 @ \u4F60\u7684\u95F2\u804A\u4E0D\u8981\u63D2\u8BDD\u3002",
    "- \u6700\u540E\u4E00\u8F6E\u5982\u679C\u4F60\u6709\u8BDD\u8981\u8BF4\uFF0C\u4E14\u5F53\u524D\u662F\u4E3B\u4EBA\u79C1\u804A\uFF0C\u53EF\u4EE5\u76F4\u63A5\u8F93\u51FA\u6587\u5B57\uFF08\u4F1A\u53D1\u7ED9\u4E3B\u4EBA\uFF09\uFF1B\u5176\u4ED6\u573A\u666F\u8BF7\u7528 sendMessage\u3002",
    "- \u4E0D\u8981\u8F93\u51FA\u4E0E\u5DE5\u5177\u65E0\u5173\u7684\u89E3\u91CA\u6027\u957F\u6587\u3002"
  ].join("\n");
}
function buildUserPrompt(input) {
  const { provider, store, wake, now } = input;
  const rec = wake.rec;
  const contacts = provider.listContacts();
  const lines = [];
  lines.push("# \u73B0\u5728", fmtTime(now), "");
  lines.push("# \u8EAB\u4EFD", `\u4F60\u662F QQ \u52A9\u624B Luma\uFF08QQ ${provider.selfUin}\uFF09\u3002\u4E3B\u4EBA QQ ${provider.ownerUin}\u3002`, "");
  lines.push("# \u4F1A\u8BDD\u5217\u8868");
  for (const contact of contacts) {
    const parts = [contact.chatId, contact.kind === "group" ? "\u7FA4\u804A" : "\u79C1\u804A"];
    if (contact.memberCount !== null) parts.push(`${contact.memberCount} \u4EBA`);
    if (contact.ownerIn) parts.push(contact.kind === "group" ? "\u4E3B\u4EBA\u5728\u7FA4" : "\u4E3B\u4EBA");
    lines.push(`- ${parts.join(" \xB7 ")}\uFF1A${contact.name}`);
  }
  lines.push("");
  lines.push("# \u6700\u8FD1\u6D88\u606F");
  let renderedChats = 0;
  for (const contact of contacts) {
    const records = provider.readMessages(contact.chatId, MESSAGES_PER_CHAT);
    if (records.length === 0) continue;
    renderedChats++;
    lines.push(`## ${contact.chatId} ${contact.name}`);
    for (const record of records) {
      const flags = [record.atBot ? "@\u6211" : "", record.recalled ? "\u5DF2\u64A4\u56DE" : ""].filter(Boolean);
      const suffix = flags.length > 0 ? `\uFF08${flags.join("\uFF0C")}\uFF09` : "";
      lines.push(`[${fmtTime(record.at)}] ${record.nick}(${record.uid}): ${record.text}${suffix}`);
    }
  }
  if (renderedChats === 0) lines.push("\uFF08\u6682\u65E0\u6D88\u606F\uFF09");
  lines.push("");
  lines.push("# \u4EFB\u52A1");
  const jobs = store.jobs();
  if (jobs.length === 0) lines.push("\uFF08\u6682\u65E0\u4EFB\u52A1\uFF09");
  for (const job of jobs) {
    lines.push(`- ${job.id} [${job.state}] ${job.name}`);
    if (job.description) lines.push(`  \u63CF\u8FF0\uFF1A${oneLine2(job.description)}`);
    if (job.abstract) lines.push(`  \u8FDB\u5C55\uFF1A${oneLine2(job.abstract)}`);
    lines.push(`  \u5DF2\u6267\u884C\u5DE5\u5177\uFF1A${job.toolExecutionResults.length} \u6B21`);
  }
  lines.push("");
  lines.push("# \u8BA2\u9605");
  const subscriptions = store.subscriptions();
  if (subscriptions.length === 0) lines.push("\uFF08\u6682\u65E0\u8BA2\u9605\uFF09");
  for (const subscription of subscriptions) {
    lines.push(`- ${subscription.id} [${subscription.status}] ${subscription.title}`);
    lines.push(`  \u76D1\u542C\uFF1A${subscription.scope.map(scopeText).join("\u3001")}`);
    lines.push(`  \u89E6\u53D1\uFF1A${triggerText(subscription)}`);
    lines.push(`  \u52A8\u4F5C\uFF1A${subscription.triggerAction}\uFF08\u5DF2\u89E6\u53D1 ${subscription.triggeredCount} \u6B21\uFF0C${subscription.once ? "\u4E00\u6B21\u6027" : "\u957F\u671F"}\uFF09`);
  }
  lines.push("");
  lines.push("# \u672C\u6761\u6D88\u606F");
  const senderName = rec.uid === provider.ownerUin ? "\u4E3B\u4EBA" : rec.nick;
  lines.push(`\u4F1A\u8BDD\uFF1A${rec.chatId}\uFF08${rec.kind === "group" ? "\u7FA4\u804A" : "\u79C1\u804A"}\uFF09`);
  lines.push(`\u53D1\u9001\u8005\uFF1A${senderName}\uFF08${rec.uid}\uFF09`);
  lines.push(`\u5185\u5BB9\uFF1A${rec.text}`);
  lines.push(`\u6D88\u606F id\uFF1A${rec.mid}`);
  if (rec.replyTo) lines.push(`\u56DE\u590D\u7684\u6D88\u606F id\uFF1A${rec.replyTo}`);
  lines.push(`@\u6211\uFF1A${rec.atBot ? "\u662F" : "\u5426"}`);
  lines.push("");
  lines.push("# \u89E6\u53D1\u6765\u6E90");
  if (wake.kind === "master") {
    lines.push("\u4E3B\u4EBA\u79C1\u804A\u6D88\u606F\uFF08\u5FC5\u5B9A\u5524\u9192\uFF09\u3002");
    if (wake.subscriptionIds.length > 0) {
      lines.push(`\u53E6\u5916\uFF0C\u8BA2\u9605 ${wake.subscriptionIds.join("\u3001")} \u843D\u5728\u8FD9\u6761\u6D88\u606F\u4E0A\uFF1A\u5982\u679C\u5B83\u6EE1\u8DB3\u6761\u4EF6\uFF0C\u8C03\u7528 triggerSubscription \u5E76\u6309\u5176 triggerAction \u7EE7\u7EED\u3002`);
    }
  } else if (wake.kind === "judge") {
    lines.push(`\u5B58\u5728\u5F85\u5224\u5B9A\u7684\u8BA2\u9605\uFF1A${wake.subscriptionIds.join("\u3001")}\u3002`);
    lines.push("\u5982\u679C\u672C\u6761\u6D88\u606F\u6EE1\u8DB3\u5176\u4E2D\u67D0\u4E2A\u8BA2\u9605\u7684\u6761\u4EF6\uFF0C\u8C03\u7528 triggerSubscription \u5E76\u6309\u5176 triggerAction \u7EE7\u7EED\uFF1B\u5426\u5219\u4E0D\u8981\u8C03\u7528\u4EFB\u4F55\u5DE5\u5177\u3002");
  } else {
    lines.push(`\u8BA2\u9605 ${wake.subscriptionId} \u88AB\u547D\u4E2D\u3002`);
    lines.push(`\u89E6\u53D1\u52A8\u4F5C\uFF1A${wake.triggerAction}`);
    if (wake.jobId) lines.push(`\u5173\u8054\u4EFB\u52A1\uFF1A${wake.jobId}`);
    lines.push("\u8BF7\u6267\u884C\u89E6\u53D1\u52A8\u4F5C\u3002");
  }
  return lines.join("\n");
}
function fmtTime(ts) {
  const date = new Date(ts);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
function pad(value) {
  return String(value).padStart(2, "0");
}
function oneLine2(text) {
  return text.replace(/\s+/g, " ").trim();
}
function scopeText(scope) {
  if (scope.senders === null) return scope.chatId;
  if (scope.senders.length === 0) return `${scope.chatId}\uFF08\u4EFB\u610F\u4EBA\uFF09`;
  return `${scope.chatId}\uFF08\u4EC5 ${scope.senders.join("\u3001")}\uFF09`;
}
function triggerText(subscription) {
  const trigger = subscription.trigger;
  if (trigger.type === "keyword") {
    return trigger.keywords.length === 0 ? "keyword\uFF1A\u4EFB\u610F\u6D88\u606F" : `keyword\uFF1A${trigger.keywords.join("\u3001")}`;
  }
  if (trigger.type === "semantic") return `semantic\uFF1A${trigger.instruction}`;
  return `reply(mid=${trigger.mid})\uFF1A${trigger.instruction}`;
}

// src/qq-agent-loop/loop.ts
var DEFAULT_MAX_ROUNDS = 6;
async function runWake(options, wake) {
  const { provider, store, now, log } = options;
  const maxRounds = options.maxRounds ?? DEFAULT_MAX_ROUNDS;
  const system = buildSystemPrompt();
  const messages = [
    { role: "user", content: [{ type: "text", text: buildUserPrompt({ provider, store, wake, now: now() }) }] }
  ];
  let jobId = initialJobId(store, wake);
  for (let round = 1; round <= maxRounds; round += 1) {
    if (!options.alive()) return;
    log("round", `\u7B2C ${round} \u8F6E`);
    let reply;
    try {
      reply = await options.llm().chat({ system, messages, tools: TOOL_SCHEMAS });
    } catch (error) {
      log("error", `\u6A21\u578B\u8BF7\u6C42\u5931\u8D25\uFF1A${messageOf(error)}`);
      return;
    }
    if (!options.alive()) return;
    if (reply.toolCalls.length === 0) {
      const text = reply.text.trim();
      if (text !== "") await handleFinalText(text, wake, provider);
      log("stop", "\u6CA1\u6709\u66F4\u591A\u5DE5\u5177\u8C03\u7528\uFF0C\u672C\u8F6E\u7ED3\u675F");
      return;
    }
    const blocks = [];
    if (reply.text !== "") blocks.push({ type: "text", text: reply.text });
    for (const call of reply.toolCalls) {
      blocks.push({ type: "tool-call", id: call.id, name: call.name, arguments: JSON.stringify(call.args) });
    }
    messages.push({ role: "assistant", content: blocks });
    for (const call of reply.toolCalls) {
      if (!options.alive()) return;
      let returns;
      let owner = null;
      try {
        const outcome = await runTool(call.name, call.args, {
          provider,
          store,
          now,
          jobId,
          chatId: wake.rec.chatId
        });
        returns = outcome.returns;
        owner = outcome.jobId;
      } catch (error) {
        returns = { ok: false, error: messageOf(error) };
      }
      if (owner) {
        jobId = owner;
        store.addToolResult(owner, { name: call.name, params: call.args, returns, at: now() });
      }
      log("tool", `${call.name}${returns.ok === false ? " \u5931\u8D25" : ""}\uFF1A${summarize(call.args, returns)}`);
      messages.push({
        role: "tool",
        toolCallId: call.id,
        content: [{ type: "text", text: JSON.stringify(returns) }]
      });
    }
  }
  log("stop", `\u8FBE\u5230\u6700\u5927\u8F6E\u6570 ${maxRounds}\uFF0C\u505C\u6B62`);
}
async function handleFinalText(text, wake, provider) {
  if (wake.kind !== "master") return;
  await provider.sendMessage({ kind: "private", chatId: `private:${provider.ownerUin}` }, text);
}
function initialJobId(store, wake) {
  if (wake.kind === "subscription") return wake.jobId;
  if (wake.kind === "judge") {
    for (const id of wake.subscriptionIds) {
      const job = store.subscription(id)?.jobId ?? null;
      if (job) return job;
    }
  }
  return null;
}
function messageOf(error) {
  return error instanceof Error ? error.message : String(error);
}
function summarize(args, returns) {
  const text = `${JSON.stringify(args)} \u2192 ${JSON.stringify(returns)}`;
  return text.length > 200 ? `${text.slice(0, 200)}\u2026` : text;
}

// src/qq-agent-loop/store.ts
function createStore(now) {
  let jobList = [];
  let subscriptionList = [];
  let jobSeq = 0;
  let subscriptionSeq = 0;
  return {
    jobs() {
      return jobList;
    },
    job(id) {
      return jobList.find((job) => job.id === id) ?? null;
    },
    createJob(input) {
      const at = now();
      const job = {
        id: `job-${++jobSeq}`,
        name: input.name?.trim() || "\u672A\u547D\u540D\u4EFB\u52A1",
        description: input.description ?? "",
        abstract: input.abstract ?? "",
        state: input.state ?? "needs_info",
        toolExecutionResults: [],
        createdAt: at,
        updatedAt: at
      };
      jobList.push(job);
      return job;
    },
    updateJob(id, patch) {
      const job = jobList.find((item) => item.id === id);
      if (!job) return null;
      if (patch.name !== void 0) job.name = patch.name.trim() || job.name;
      if (patch.description !== void 0) job.description = patch.description;
      if (patch.abstract !== void 0) job.abstract = patch.abstract;
      if (patch.state !== void 0) job.state = patch.state;
      job.updatedAt = now();
      return job;
    },
    addToolResult(jobId, result) {
      const job = jobList.find((item) => item.id === jobId);
      if (!job) return;
      job.toolExecutionResults.push(result);
      job.updatedAt = now();
    },
    subscriptions() {
      return subscriptionList;
    },
    subscription(id) {
      return subscriptionList.find((item) => item.id === id) ?? null;
    },
    createSubscription(input) {
      const subscription = {
        id: `sub-${++subscriptionSeq}`,
        title: input.title,
        jobId: input.jobId,
        scope: input.scope,
        trigger: input.trigger,
        once: input.once,
        triggerAction: input.triggerAction,
        status: "active",
        triggeredCount: 0,
        lastTriggeredAt: null,
        createdAt: now()
      };
      subscriptionList.push(subscription);
      return subscription;
    },
    updateSubscription(id, patch) {
      const subscription = subscriptionList.find((item) => item.id === id);
      if (!subscription) return null;
      if (patch.status !== void 0) subscription.status = patch.status;
      if (patch.triggeredCount !== void 0) subscription.triggeredCount = patch.triggeredCount;
      if (patch.lastTriggeredAt !== void 0) subscription.lastTriggeredAt = patch.lastTriggeredAt;
      return subscription;
    },
    reset() {
      jobList = [];
      subscriptionList = [];
      jobSeq = 0;
      subscriptionSeq = 0;
    }
  };
}

// src/qq-agent-loop/routes.ts
function registerAgentRoutes(options) {
  const { webServer, effect, prefix, agent } = options;
  function send(res, code, body) {
    try {
      res.statusCode = code;
      res.setHeader?.("content-type", "application/json; charset=utf-8");
      res.setHeader?.("cache-control", "no-store");
      res.end?.(JSON.stringify(body));
    } catch {
    }
  }
  async function answer(res, handler) {
    try {
      send(res, 200, await handler());
    } catch (error) {
      send(res, 200, { ok: false, message: redact(error?.message ?? String(error)) });
    }
  }
  function route(path, handler) {
    effect(
      () => webServer.register({
        kind: "exact",
        path: prefix + path,
        handler: (req, res) => {
          void answer(res, () => handler(req));
        }
      }),
      `luma: agent \u8DEF\u7531 ${path}`
    );
  }
  route("/agent/state", () => ({ ok: true, ...agent.snapshot() }));
  route("/agent/reset", (req) => {
    if ((req.method ?? "POST").toUpperCase() !== "POST") return { ok: false, message: "\u8BF7\u7528 POST \u91CD\u7F6E agent" };
    agent.reset();
    return { ok: true };
  });
}

// src/qq-agent-loop/llm.ts
function createHostLlm(options) {
  let fallbackCallSeq = 0;
  let messageSeq = 0;
  return {
    async chat({ system, messages, tools, signal }) {
      const service = options.getLlm();
      if (!service) throw new Error("\u5BBF\u4E3B\u6CA1\u6709 llm \u670D\u52A1\uFF0C\u65E0\u6CD5\u5524\u9192 agent");
      const selection = options.getModel()?.currentSelection();
      if (!selection) throw new Error("\u5BBF\u4E3B\u6CA1\u6709\u9ED8\u8BA4\u6A21\u578B\uFF0C\u65E0\u6CD5\u5524\u9192 agent");
      const route = { provider: selection.provider, model: selection.model };
      function stamp(message) {
        messageSeq += 1;
        const base = { ...message, id: `agent-msg-${messageSeq}` };
        if (message.role === "assistant") {
          return { ...base, source: { kind: "model", provider: route.provider, model: route.model } };
        }
        if (message.role === "tool") {
          return { ...base, source: { kind: "tool", callId: message.toolCallId } };
        }
        return { ...base, source: { kind: "user" } };
      }
      let text = "";
      const calls = /* @__PURE__ */ new Map();
      const chunks = service.stream({
        provider: route.provider,
        model: route.model,
        reasoningEffort: selection.reasoningEffort,
        system,
        messages: messages.map(stamp),
        tools,
        maxTokens: options.maxTokens ?? 2048,
        signal
      });
      for await (const chunk of chunks) {
        if (chunk.type === "text-delta") {
          text += chunk.text ?? "";
        } else if (chunk.type === "tool-call-delta") {
          const index = chunk.index ?? 0;
          const entry = calls.get(index) ?? { id: "", name: "", args: "" };
          if (chunk.id) entry.id = chunk.id;
          if (chunk.name) entry.name = chunk.name;
          if (chunk.argumentsDelta) entry.args += chunk.argumentsDelta;
          calls.set(index, entry);
        } else if (chunk.type === "finish") {
          const kind = typeof chunk.reason === "string" ? chunk.reason : chunk.reason?.kind;
          if (kind === "error" || kind === "aborted") {
            const failure = typeof chunk.reason === "object" ? chunk.reason?.failure?.message : void 0;
            throw new Error(failure || chunk.message || `\u6A21\u578B\u8BF7\u6C42\u672A\u5B8C\u6210\uFF08${kind}\uFF09`);
          }
        }
      }
      const toolCalls = [...calls.values()].filter((call) => call.name).map((call) => ({
        id: call.id || `call-${++fallbackCallSeq}`,
        name: call.name,
        args: parseArgs(call.args)
      }));
      return { text, toolCalls };
    }
  };
}
function parseArgs(raw) {
  try {
    const value = JSON.parse(raw);
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch {
    return {};
  }
}

// src/qq-agent-loop/index.ts
var MAX_EVENTS = 200;
function createAgentLoop(options) {
  const now = options.now ?? Date.now;
  const store = createStore(now);
  const queue = createSerialQueue();
  let events = [];
  let seq = 0;
  let generation = 0;
  function log(kind, text) {
    seq += 1;
    events.push({ seq, at: now(), kind, text });
    if (events.length > MAX_EVENTS) events = events.slice(events.length - MAX_EVENTS);
    options.log?.(`[${kind}] ${text}`);
  }
  function dispatch(wake) {
    const gen = generation;
    queue.push(async () => {
      if (gen !== generation) return;
      try {
        await runWake(
          {
            provider: options.provider,
            store,
            llm: options.llm,
            now,
            maxRounds: options.maxRounds,
            alive: () => gen === generation,
            log
          },
          wake
        );
      } catch (error) {
        log("error", `agent \u8FD0\u884C\u5931\u8D25\uFF1A${error instanceof Error ? error.message : String(error)}`);
      }
    });
  }
  const router = createRouter({ provider: options.provider, store, now, dispatch, log });
  return {
    handle(rec) {
      router.handle(rec);
    },
    snapshot() {
      return {
        busy: queue.size() > 0,
        queue: queue.size(),
        jobs: store.jobs(),
        subscriptions: store.subscriptions(),
        events: events.slice()
      };
    },
    reset() {
      generation += 1;
      store.reset();
      events = [];
      log("stop", "\u5DF2\u91CD\u7F6E agent \u72B6\u6001\uFF08\u4EFB\u52A1 / \u8BA2\u9605 / \u65E5\u5FD7\uFF09");
    },
    idle() {
      return queue.idle();
    }
  };
}

// src/qq-msg-store/access.ts
import { existsSync as existsSync4 } from "node:fs";
import { join as join5 } from "node:path";
var ACCESS_FILE = "access.json";
function emptyPerms() {
  return {
    read: false,
    write: false,
    readGrantedAt: null,
    writeGrantedAt: null,
    revokedReadAt: null,
    revokedWriteAt: null
  };
}
function asTime(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}
function normalizePerms(raw) {
  const src = raw && typeof raw === "object" ? raw : {};
  return {
    read: src.read === true,
    write: src.write === true,
    readGrantedAt: asTime(src.readGrantedAt),
    writeGrantedAt: asTime(src.writeGrantedAt),
    revokedReadAt: asTime(src.revokedReadAt),
    revokedWriteAt: asTime(src.revokedWriteAt)
  };
}
function createAccessStore(options) {
  const file = join5(options.dataDir ?? dataDir(), ACCESS_FILE);
  const now = options.now ?? Date.now;
  const log = options.log;
  function currentOwnerId() {
    const uin = typeof options.ownerUin === "function" ? options.ownerUin() : options.ownerUin;
    return uin ? `private:${uin}` : "";
  }
  const table = /* @__PURE__ */ new Map();
  const fallback = { chats: {} };
  const raw = readJson(file, fallback);
  if (raw === fallback && existsSync4(file)) {
    log?.warn(`access.json \u8BFB\u53D6\u5931\u8D25\uFF0C\u5DF2\u6309\u300C\u5168\u90E8\u672A\u6388\u6743\u300D\u5904\u7406\uFF1A${file}`);
  }
  const chats = raw && typeof raw.chats === "object" && raw.chats !== null ? raw.chats : {};
  for (const [chatId, value] of Object.entries(chats)) table.set(chatId, normalizePerms(value));
  function isOwner(chatId) {
    const ownerId = currentOwnerId();
    return ownerId !== "" && chatId === ownerId;
  }
  function ensure(chatId) {
    const existing = table.get(chatId);
    if (existing !== void 0) return existing;
    const fresh = emptyPerms();
    table.set(chatId, fresh);
    return fresh;
  }
  function persist() {
    const out = {};
    for (const [chatId, perms] of table) out[chatId] = perms;
    writeJson(file, { chats: out });
  }
  return {
    canRead(chatId) {
      if (isOwner(chatId)) return true;
      return table.get(chatId)?.read === true;
    },
    canWrite(chatId) {
      if (isOwner(chatId)) return true;
      return table.get(chatId)?.write === true;
    },
    grantRead(chatId) {
      if (isOwner(chatId) || table.get(chatId)?.read === true) return { changed: false };
      const perms = ensure(chatId);
      perms.read = true;
      perms.readGrantedAt = now();
      perms.revokedReadAt = null;
      persist();
      return { changed: true };
    },
    revokeRead(chatId) {
      const perms = table.get(chatId);
      if (isOwner(chatId) || perms?.read !== true) return { changed: false };
      perms.read = false;
      perms.revokedReadAt = now();
      persist();
      return { changed: true };
    },
    grantWrite(chatId) {
      if (isOwner(chatId) || table.get(chatId)?.write === true) return { changed: false };
      const perms = ensure(chatId);
      perms.write = true;
      perms.writeGrantedAt = now();
      perms.revokedWriteAt = null;
      persist();
      return { changed: true };
    },
    revokeWrite(chatId) {
      const perms = table.get(chatId);
      if (isOwner(chatId) || perms?.write !== true) return { changed: false };
      perms.write = false;
      perms.revokedWriteAt = now();
      persist();
      return { changed: true };
    },
    list() {
      const ownerId = currentOwnerId();
      return [...table.entries()].filter(([chatId]) => chatId !== ownerId).map(([chatId, perms]) => ({ chatId, ...perms })).sort((a, b) => a.chatId < b.chatId ? -1 : a.chatId > b.chatId ? 1 : 0);
    },
    ownerChatId() {
      return currentOwnerId();
    }
  };
}

// src/qq-msg-store/audit.ts
import { appendFileSync as appendFileSync2, mkdirSync as mkdirSync2, readFileSync as readFileSync3 } from "node:fs";
import { join as join6 } from "node:path";
function createAudit(options) {
  const now = options.now ?? Date.now;
  const log = options.log;
  const file = join6(options.dataDir, "audit.jsonl");
  function toLine(entry) {
    return redact(JSON.stringify(entry));
  }
  return {
    record(entry) {
      try {
        mkdirSync2(options.dataDir, { recursive: true });
        appendFileSync2(file, `${toLine({ ...entry, at: now() })}
`, "utf8");
      } catch (error) {
        log?.warn(`\u7559\u75D5\u5199\u5165\u5931\u8D25\uFF1A${error instanceof Error ? error.message : String(error)}`);
      }
    },
    list(limit) {
      let text = "";
      try {
        text = readFileSync3(file, "utf8");
      } catch {
        return [];
      }
      const out = [];
      for (const line of text.split("\n")) {
        if (line.trim() === "") continue;
        try {
          out.push(JSON.parse(line));
        } catch {
        }
      }
      return limit !== void 0 && out.length > limit ? out.slice(-limit) : out;
    }
  };
}

// src/qq-msg-store/history.ts
function numberOrNull(value) {
  const parsed = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : Number.NaN;
  return Number.isFinite(parsed) ? parsed : null;
}
function toMillis(time) {
  const value = numberOrNull(time);
  if (value === null || value <= 0) return 0;
  return Math.round(value > 1e12 ? value : value * 1e3);
}
function normalizeMessage(raw, selfUin) {
  const segs = [];
  const texts = [];
  let atBot = false;
  let replyTo = null;
  const segments = Array.isArray(raw) ? raw : typeof raw === "string" ? [{ type: "text", data: { text: raw.replace(/\[CQ:[^\]]*\]/g, "") } }] : [];
  for (const item of segments) {
    if (!item || typeof item !== "object") continue;
    const seg = item;
    const type = typeof seg.type === "string" ? seg.type : "";
    const data = seg.data && typeof seg.data === "object" ? seg.data : {};
    if (type) segs.push(type);
    switch (type) {
      case "text":
        texts.push(String(data.text ?? ""));
        break;
      case "at": {
        const qq = String(data.qq ?? "");
        if (selfUin !== "" && qq === selfUin) atBot = true;
        else texts.push(`@${String(data.name ?? qq)} `);
        break;
      }
      case "reply":
        replyTo = String(data.id ?? "") || null;
        break;
      case "face":
        texts.push("[\u8868\u60C5]");
        break;
      case "mface":
        texts.push("[\u8868\u60C5\u5305]");
        break;
      case "image":
        texts.push("[\u56FE\u7247]");
        break;
      case "record":
        texts.push("[\u8BED\u97F3]");
        break;
      case "video":
        texts.push("[\u89C6\u9891]");
        break;
      case "file":
        texts.push(`[\u6587\u4EF6 ${String(data.name ?? data.file ?? "")}]`);
        break;
      case "json":
      case "xml":
        texts.push("[\u5361\u7247\u6D88\u606F]");
        break;
      case "poke":
        texts.push("[\u6233\u4E00\u6233]");
        break;
      case "forward":
        texts.push("[\u5408\u5E76\u8F6C\u53D1]");
        break;
      default:
        break;
    }
  }
  const text = texts.join("").replace(/[ \t]{2,}/g, " ").replace(/\s+\n/g, "\n").trim();
  return { text, segs, atBot, replyTo };
}
function toFeedRecord(msg, chatId, bf, options = {}) {
  const sender = msg.sender ?? {};
  const uid = String(sender.user_id ?? msg.user_id ?? "");
  const messageId = msg.message_id ?? msg.real_id;
  const normalized = normalizeMessage(msg.message ?? msg.raw_message, options.selfUin ?? "");
  return {
    v: 1,
    chatId,
    kind: chatId.startsWith("group:") ? "group" : "private",
    mid: messageId === void 0 || messageId === null || messageId === "" ? null : String(messageId),
    seq: numberOrNull(msg.message_seq),
    at: toMillis(msg.time),
    uid,
    nick: String(sender.card || sender.nickname || uid),
    role: String(sender.role ?? ""),
    text: normalized.text,
    segs: normalized.segs,
    atBot: normalized.atBot,
    replyTo: normalized.replyTo,
    recalled: false,
    src: bf === null ? "live" : "backfill",
    bf
  };
}
function messagesOf(json) {
  const data = json.data && typeof json.data === "object" ? json.data : {};
  const list = data.messages ?? json.messages;
  return Array.isArray(list) ? list.filter((item) => Boolean(item) && typeof item === "object") : [];
}
async function fetchHistory(endpoint, action, idField, id, opts) {
  if (!endpoint.httpUrl) throw new Error("\u6CA1\u6709 OneBot HTTP \u5730\u5740\uFF1A\u8BF7\u5148\u5728 SnowLuma \u63A7\u5236\u53F0\u91CC\u5F00\u4E00\u4E2A HTTP \u670D\u52A1");
  const numeric = Number(String(id || "").trim());
  if (!Number.isInteger(numeric) || numeric <= 0) throw new Error(`${idField} \u4E0D\u5408\u6CD5\uFF1A${id}`);
  const payload = { [idField]: numeric, count: opts.count ?? 50 };
  if (opts.seq !== void 0) payload.message_seq = opts.seq;
  let json;
  try {
    json = await callAction(endpoint, action, payload, opts.timeoutMs ?? 8e3);
  } catch (error) {
    throw new Error(`${action} \u8BF7\u6C42\u5931\u8D25\uFF1A${errorDetail(error)}`);
  }
  if (!(json.status === "ok" || json.retcode === 0)) throw new Error(`${action} \u5931\u8D25\uFF1A${failText(json)}`);
  return messagesOf(json);
}
async function fetchGroupHistory(endpoint, groupId, opts = {}) {
  return fetchHistory(endpoint, "get_group_msg_history", "group_id", groupId, opts);
}
async function fetchFriendHistory(endpoint, userId, opts = {}) {
  return fetchHistory(endpoint, "get_friend_msg_history", "user_id", userId, opts);
}

// src/qq-msg-store/backfill.ts
var GAP_REASON = {
  /** 达到次数上限，更早的没拉。 */
  limit: "\u8D85\u4E0A\u9650",
  /** 有游标但翻到头也没命中，说明中间有断层。 */
  cursorMiss: "\u56DE\u6EAF\u4E0D\u5230\u6E38\u6807",
  /** 首次授予没有游标，翻到网关尽头为止。 */
  grantEnd: "grant\u56DE\u8865\u5230\u5934",
  /** 开机 / 重连时没有游标，翻到网关尽头为止。 */
  startEnd: "\u542F\u52A8\u56DE\u8865\u5230\u5934"
};
function realSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
function oldestSeq(page) {
  const first = page[0];
  const value = first?.message_seq;
  const parsed = typeof value === "number" ? value : typeof value === "string" && value !== "" ? Number(value) : Number.NaN;
  return Number.isFinite(parsed) ? parsed : null;
}
function createBackfillWorker(options) {
  const {
    feed,
    cursors,
    gaps,
    fetch: fetchPage,
    limits,
    pageSize = 50,
    requestIntervalMs = 500,
    sleep: sleep2 = realSleep,
    now = Date.now,
    selfUin = "",
    log
  } = options;
  let tail = Promise.resolve();
  let requests = 0;
  const progressCbs = [];
  const doneCbs = [];
  function emit(progress) {
    for (const cb of progressCbs) {
      try {
        cb(progress);
      } catch (error) {
        log?.warn(`\u56DE\u8865\u8FDB\u5EA6\u56DE\u8C03\u5F02\u5E38\uFF1A${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }
  function emitDone(done) {
    for (const cb of doneCbs) {
      try {
        cb(done);
      } catch (error) {
        log?.warn(`\u56DE\u8865\u7ED3\u675F\u56DE\u8C03\u5F02\u5E38\uFF1A${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }
  async function backfillChat(job) {
    const cap = Math.max(0, limits[job.reason]);
    const cursor = cursors.get(job.chatId);
    const hitMid = cursor?.lastMid ?? null;
    const collected = [];
    let seq;
    let fetched = 0;
    let hit = false;
    let reachedEnd = false;
    while (fetched < cap) {
      if (requests > 0) await sleep2(requestIntervalMs);
      const count = Math.min(pageSize, cap - fetched);
      let page;
      try {
        page = await fetchPage(job.chatId, { seq, count });
        requests += 1;
      } catch (error) {
        log?.warn(
          `\u56DE\u8865 ${job.chatId} \u7B2C ${requests + 1} \u6B21\u8BF7\u6C42\u5931\u8D25\uFF1A${error instanceof Error ? error.message : String(error)}`
        );
        return;
      }
      if (page.length === 0) {
        reachedEnd = true;
        break;
      }
      const records = page.map((msg) => toFeedRecord(msg, job.chatId, job.reason, { selfUin }));
      feed.appendIfAbsent(records);
      collected.push(...records);
      fetched += page.length;
      emit({ chatId: job.chatId, done: fetched, total: cap });
      if (hitMid !== null && page.some((msg) => String(msg.message_id ?? msg.real_id ?? "") === hitMid)) {
        hit = true;
        break;
      }
      const nextSeq = oldestSeq(page);
      if (page.length < count || nextSeq === null || nextSeq === seq) {
        reachedEnd = true;
        break;
      }
      seq = nextSeq;
    }
    if (!hit) {
      if (fetched >= cap) {
        gaps.record({ chatId: job.chatId, at: now(), reason: GAP_REASON.limit, bf: job.reason });
      } else if (reachedEnd) {
        gaps.record({
          chatId: job.chatId,
          at: now(),
          reason: hitMid === null ? job.reason === "grant" ? GAP_REASON.grantEnd : GAP_REASON.startEnd : GAP_REASON.cursorMiss,
          fromMid: hitMid,
          bf: job.reason
        });
      }
    }
    if (collected.length > 0) {
      let newest = collected[0];
      for (const rec of collected) if (rec.at >= newest.at) newest = rec;
      cursors.set(job.chatId, { lastMid: newest.mid, lastSeq: newest.seq, lastAt: newest.at });
    }
  }
  async function run(job) {
    let error = false;
    try {
      await backfillChat(job);
    } catch (err) {
      error = true;
      log?.warn(`\u56DE\u8865 ${job.chatId} \u5F02\u5E38\uFF1A${err instanceof Error ? err.message : String(err)}`);
    } finally {
      emitDone({ chatId: job.chatId, reason: job.reason, error });
    }
  }
  return {
    enqueue(job) {
      tail = tail.then(() => run(job));
    },
    onProgress(cb) {
      progressCbs.push(cb);
    },
    onDone(cb) {
      doneCbs.push(cb);
    },
    async idle() {
      await tail;
    }
  };
}

// src/qq-msg-store/cursors.ts
import { existsSync as existsSync5 } from "node:fs";
import { join as join7 } from "node:path";
function numberOrNull2(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}
function normalizeCursor(raw) {
  const src = raw && typeof raw === "object" ? raw : {};
  return {
    lastMid: typeof src.lastMid === "string" && src.lastMid !== "" ? src.lastMid : null,
    lastSeq: numberOrNull2(src.lastSeq),
    lastAt: numberOrNull2(src.lastAt) ?? 0
  };
}
function normalizeGap(raw) {
  if (!raw || typeof raw !== "object") return null;
  const src = raw;
  if (typeof src.chatId !== "string" || src.chatId === "") return null;
  if (typeof src.reason !== "string") return null;
  if (typeof src.at !== "number" || !Number.isFinite(src.at)) return null;
  const bf = src.bf === "grant" || src.bf === "restart" || src.bf === "reconnect" ? src.bf : "grant";
  return {
    chatId: src.chatId,
    at: src.at,
    reason: src.reason,
    fromMid: typeof src.fromMid === "string" ? src.fromMid : null,
    bf,
    fromAt: numberOrNull2(src.fromAt),
    toAt: numberOrNull2(src.toAt)
  };
}
function openCursors(options) {
  const file = join7(options.dataDir, "cursors.json");
  const fallback = {};
  const raw = readJson(file, fallback);
  if (raw === fallback && existsSync5(file)) options.log?.warn(`cursors.json \u8BFB\u53D6\u5931\u8D25\uFF0C\u5DF2\u6309\u7A7A\u6E38\u6807\u5904\u7406\uFF1A${file}`);
  const table = /* @__PURE__ */ new Map();
  for (const [chatId, value] of Object.entries(raw ?? {})) table.set(chatId, normalizeCursor(value));
  function persist() {
    const out = {};
    for (const [chatId, cursor] of table) out[chatId] = cursor;
    writeJson(file, out);
  }
  return {
    get(chatId) {
      return table.get(chatId) ?? null;
    },
    set(chatId, cursor) {
      table.set(chatId, normalizeCursor(cursor));
      persist();
    },
    remove(chatId) {
      if (!table.delete(chatId)) return false;
      persist();
      return true;
    },
    list() {
      return [...table.entries()].map(([chatId, cursor]) => ({ chatId, ...cursor })).sort((a, b) => b.lastAt - a.lastAt);
    }
  };
}
function openGaps(options) {
  const file = join7(options.dataDir, "gaps.json");
  const fallback = { gaps: [] };
  const raw = readJson(file, fallback);
  if (raw === fallback && existsSync5(file)) options.log?.warn(`gaps.json \u8BFB\u53D6\u5931\u8D25\uFF0C\u5DF2\u6309\u7A7A\u7F3A\u53E3\u5904\u7406\uFF1A${file}`);
  const items = [];
  if (Array.isArray(raw?.gaps)) {
    for (const value of raw.gaps) {
      const gap = normalizeGap(value);
      if (gap) items.push(gap);
    }
  }
  function persist() {
    writeJson(file, { gaps: items });
  }
  return {
    record(gap) {
      const normalized = normalizeGap(gap);
      if (normalized === null) return;
      items.push(normalized);
      persist();
    },
    clear(chatId) {
      let removed = 0;
      for (let i = items.length - 1; i >= 0; i -= 1) {
        if (items[i]?.chatId !== chatId) continue;
        items.splice(i, 1);
        removed += 1;
      }
      if (removed > 0) persist();
      return removed;
    },
    list(chatId) {
      const out = chatId === void 0 ? [...items] : items.filter((gap) => gap.chatId === chatId);
      return out.sort((a, b) => a.at - b.at);
    }
  };
}

// src/qq-msg-store/feed.ts
import { createHash } from "node:crypto";
import {
  closeSync,
  mkdirSync as mkdirSync3,
  openSync,
  readFileSync as readFileSync4,
  readdirSync as readdirSync2,
  readSync,
  renameSync as renameSync2,
  statSync as statSync2,
  unlinkSync as unlinkSync3,
  writeFileSync as writeFileSync2,
  writeSync
} from "node:fs";
import { appendFile } from "node:fs/promises";
import { join as join8 } from "node:path";
var SHARD_PATTERN = /^\d{4}-\d{2}-\d{2}\.jsonl$/;
var INDEX_DAYS = 2;
function idempotencyKey(rec) {
  const id = rec.mid || (rec.seq !== null ? String(rec.seq) : createHash("sha1").update(`${rec.at}|${rec.uid}|${rec.text}`).digest("hex"));
  return `${rec.chatId}#${id}`;
}
function dayKey(ts) {
  const d = new Date(ts);
  const pad2 = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}
function parseLine(line) {
  if (line.trim() === "") return null;
  try {
    const value = JSON.parse(line);
    if (value && typeof value.chatId === "string" && typeof value.at === "number") return value;
  } catch {
  }
  return null;
}
function openFeed(options) {
  const now = options.now ?? Date.now;
  const flushIntervalMs = options.flushIntervalMs ?? 200;
  const flushThreshold = options.flushThreshold ?? 50;
  const retentionDays = Math.max(1, options.retentionDays ?? 30);
  const log = options.log;
  const feedDir = join8(options.dataDir, "feed");
  mkdirSync3(feedDir, { recursive: true });
  const index = /* @__PURE__ */ new Set();
  const buffer = [];
  const inflight = [];
  const badKeys = /* @__PURE__ */ new Set();
  const pendingRecall = /* @__PURE__ */ new Map();
  let writing = Promise.resolve();
  let timer = null;
  let closed = false;
  function shardNames() {
    try {
      return readdirSync2(feedDir).filter((name2) => SHARD_PATTERN.test(name2)).sort();
    } catch {
      return [];
    }
  }
  function readShard(name2) {
    try {
      return readFileSync4(join8(feedDir, name2), "utf8").split("\n");
    } catch {
      return [];
    }
  }
  function ensureTrailingNewline(name2) {
    const path = join8(feedDir, name2);
    let fd = null;
    try {
      const size = statSync2(path).size;
      if (size === 0) return;
      fd = openSync(path, "r+");
      const last = Buffer.alloc(1);
      readSync(fd, last, 0, 1, size - 1);
      if (last[0] === 10) return;
      writeSync(fd, "\n", size);
      log?.warn(`feed \u5206\u7247 ${name2} \u672B\u5C3E\u7F3A\u6362\u884C\uFF08\u7591\u4F3C\u5D29\u6E83\u534A\u884C\uFF09\uFF0C\u5DF2\u8865\u6362\u884C\u9694\u79BB\uFF0C\u8BFB\u53D6\u65F6\u4F1A\u8DF3\u8FC7\u8BE5\u884C`);
    } catch (err) {
      log?.warn(`feed \u5206\u7247\u8865\u6362\u884C\u5931\u8D25\uFF1A${name2} ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      if (fd !== null) closeSync(fd);
    }
  }
  function cleanup() {
    const keep = /* @__PURE__ */ new Set();
    for (let i = 0; i < retentionDays; i += 1) keep.add(dayKey(now() - i * 864e5));
    for (const name2 of shardNames()) {
      if (keep.has(name2.slice(0, 10))) continue;
      try {
        unlinkSync3(join8(feedDir, name2));
      } catch {
        log?.warn(`feed \u5206\u7247\u5220\u9664\u5931\u8D25\uFF0C\u4FDD\u7559\uFF1A${name2}`);
      }
    }
  }
  function rebuildIndex() {
    const recent = /* @__PURE__ */ new Set();
    for (let i = 0; i < INDEX_DAYS; i += 1) recent.add(dayKey(now() - i * 864e5));
    for (const name2 of shardNames()) {
      if (!recent.has(name2.slice(0, 10))) continue;
      for (const line of readShard(name2)) {
        const rec = parseLine(line);
        if (rec) index.add(idempotencyKey(rec));
      }
    }
  }
  function patchShard(chatId, mid) {
    for (const name2 of shardNames().reverse()) {
      const path = join8(feedDir, name2);
      let text;
      try {
        text = readFileSync4(path, "utf8");
      } catch {
        continue;
      }
      const lines = text.split("\n");
      let hit = false;
      for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i];
        if (line === void 0 || !line.includes(mid)) continue;
        const rec = parseLine(line);
        if (!rec || rec.chatId !== chatId || rec.mid !== mid) continue;
        if (rec.recalled) return true;
        lines[i] = JSON.stringify({ ...rec, recalled: true });
        hit = true;
      }
      if (!hit) continue;
      try {
        const tmp = `${path}.tmp-${process.pid}`;
        writeFileSync2(tmp, lines.join("\n"), "utf8");
        renameSync2(tmp, path);
        return true;
      } catch (err) {
        log?.warn(`feed \u64A4\u56DE\u5893\u7891\u5199\u5165\u5931\u8D25\uFF1A${name2} ${err instanceof Error ? err.message : String(err)}`);
        return false;
      }
    }
    return false;
  }
  function clearTimer() {
    if (timer === null) return;
    clearTimeout(timer);
    timer = null;
  }
  function scheduleFlush() {
    if (timer !== null) return;
    timer = setTimeout(() => {
      timer = null;
      void flush();
    }, flushIntervalMs);
    timer.unref?.();
  }
  function startBatch() {
    clearTimer();
    if (buffer.length === 0) return writing;
    const batch = buffer.splice(0, buffer.length);
    for (const item of batch) inflight.push(item.rec);
    const byDay = /* @__PURE__ */ new Map();
    for (const { rec, day } of batch) {
      const line = JSON.stringify(rec);
      const lines = byDay.get(day);
      if (lines === void 0) byDay.set(day, [line]);
      else lines.push(line);
    }
    const settle = () => {
      for (const { rec } of batch) {
        const at = inflight.indexOf(rec);
        if (at >= 0) inflight.splice(at, 1);
      }
    };
    const write = async () => {
      try {
        for (const [day, lines] of byDay) {
          await appendFile(join8(feedDir, `${day}.jsonl`), lines.map((line) => `${line}
`).join(""), "utf8");
        }
        if (pendingRecall.size > 0) {
          for (const { chatId, mid } of pendingRecall.values()) patchShard(chatId, mid);
          pendingRecall.clear();
        }
      } catch (err) {
        buffer.unshift(...batch);
        log?.warn(`feed \u5199\u76D8\u5931\u8D25\uFF0C${batch.length} \u6761\u653E\u56DE\u7F13\u51B2\uFF1A${err instanceof Error ? err.message : String(err)}`);
      } finally {
        settle();
      }
    };
    writing = writing.then(write, write);
    return writing;
  }
  async function flush() {
    const tail = startBatch();
    await tail;
  }
  function push(recs) {
    let added = 0;
    for (const rec of recs) {
      const key = idempotencyKey(rec);
      if (index.has(key)) continue;
      index.add(key);
      buffer.push({ rec, day: dayKey(now()) });
      added += 1;
    }
    if (added === 0) return 0;
    if (buffer.length >= flushThreshold) void startBatch();
    else scheduleFlush();
    return added;
  }
  cleanup();
  for (const name2 of shardNames()) ensureTrailingNewline(name2);
  rebuildIndex();
  return {
    append(recs) {
      return push(recs);
    },
    appendIfAbsent(recs) {
      return push(recs);
    },
    read(chatId, opts = {}) {
      const seen = /* @__PURE__ */ new Set();
      const out = [];
      const take = (rec) => {
        if (rec.chatId !== chatId) return;
        if (opts.fromAt !== void 0 && rec.at < opts.fromAt) return;
        if (opts.toAt !== void 0 && rec.at > opts.toAt) return;
        const key = idempotencyKey(rec);
        if (seen.has(key)) return;
        seen.add(key);
        out.push(rec);
      };
      for (const name2 of shardNames()) {
        const lines = readShard(name2);
        for (let i = 0; i < lines.length; i += 1) {
          const line = lines[i];
          if (line === void 0 || line.trim() === "") continue;
          const rec = parseLine(line);
          if (rec === null) {
            badKeys.add(`${name2}:${i}`);
            continue;
          }
          take(rec);
        }
      }
      for (const rec of inflight) take(rec);
      for (const item of buffer) take(item.rec);
      out.sort((a, b) => a.at - b.at);
      return opts.limit !== void 0 && out.length > opts.limit ? out.slice(-opts.limit) : out;
    },
    markRecalled(chatId, mid) {
      for (const rec of buffer) {
        if (rec.rec.chatId === chatId && rec.rec.mid === mid) {
          rec.rec.recalled = true;
          return true;
        }
      }
      for (const rec of inflight) {
        if (rec.chatId === chatId && rec.mid === mid) {
          rec.recalled = true;
          pendingRecall.set(`${chatId}#${mid}`, { chatId, mid });
          return true;
        }
      }
      return patchShard(chatId, mid);
    },
    async removeChat(chatId) {
      await flush();
      let removed = 0;
      const drop = (rec) => {
        if (rec.chatId !== chatId) return false;
        index.delete(idempotencyKey(rec));
        removed += 1;
        return true;
      };
      for (let i = buffer.length - 1; i >= 0; i -= 1) {
        const item = buffer[i];
        if (item !== void 0 && drop(item.rec)) buffer.splice(i, 1);
      }
      for (let i = inflight.length - 1; i >= 0; i -= 1) {
        const rec = inflight[i];
        if (rec !== void 0 && drop(rec)) inflight.splice(i, 1);
      }
      for (const name2 of shardNames()) {
        const path = join8(feedDir, name2);
        let text;
        try {
          text = readFileSync4(path, "utf8");
        } catch {
          continue;
        }
        const lines = text.split("\n");
        const kept = [];
        let hit = false;
        for (const line of lines) {
          if (line.trim() === "") continue;
          const rec = parseLine(line);
          if (rec !== null && rec.chatId === chatId) {
            hit = true;
            index.delete(idempotencyKey(rec));
            removed += 1;
            continue;
          }
          kept.push(line);
        }
        if (!hit) continue;
        try {
          const tmp = `${path}.tmp-${process.pid}-rm`;
          writeFileSync2(tmp, kept.map((line) => `${line}
`).join(""), "utf8");
          renameSync2(tmp, path);
        } catch (err) {
          log?.warn(`feed \u6E05\u9664 ${chatId} \u5931\u8D25\uFF1A${name2} ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      return removed;
    },
    flush,
    stats() {
      return { badLines: badKeys.size, buffered: buffer.length, files: shardNames().length };
    },
    async close() {
      if (closed) return;
      closed = true;
      clearTimer();
      await flush();
    }
  };
}

// src/qq-msg-store/ingress.ts
function chatIdOf(ev) {
  const groupId = ev.group_id === void 0 || ev.group_id === null ? "" : String(ev.group_id);
  const userId = ev.user_id === void 0 || ev.user_id === null ? "" : String(ev.user_id);
  if (ev.post_type === "message" || ev.post_type === "message_sent") {
    if (ev.message_type === "group" && groupId !== "") return `group:${groupId}`;
    if (ev.message_type === "private" && userId !== "") return `private:${userId}`;
    return null;
  }
  if (ev.post_type === "request") {
    if (groupId !== "") return `group:${groupId}`;
    if (userId !== "") return `private:${userId}`;
    return null;
  }
  if (ev.post_type === "notice") {
    if (ev.notice_type === "group_recall" && groupId !== "") return `group:${groupId}`;
    if (ev.notice_type === "friend_recall" && userId !== "") return `private:${userId}`;
    return null;
  }
  return null;
}
function isSelf(ev, selfUin) {
  if (ev.post_type === "message_sent") return true;
  if (selfUin === "") return false;
  return String(ev.user_id ?? "") === selfUin || String(ev.sender?.user_id ?? "") === selfUin;
}
function isEmpty(ev) {
  const hasRaw = typeof ev.raw_message === "string" && ev.raw_message.trim() !== "";
  const message = ev.message;
  if (Array.isArray(message)) return message.length === 0 && !hasRaw;
  if (typeof message === "string") return message.trim() === "" && !hasRaw;
  return message === void 0 || message === null ? !hasRaw : false;
}
function createIngress(options) {
  const { access, feed, dispatch, selfUin, log } = options;
  function handleRequest(ev, chatId) {
    const rec = toFeedRecord(ev, chatId, null, { selfUin });
    rec.text = JSON.stringify(ev);
    rec.segs = ["request"];
    rec.mid = typeof ev.flag === "string" && ev.flag !== "" ? ev.flag : rec.mid;
    feed.append([rec]);
  }
  function handleNotice(ev, chatId) {
    if (ev.notice_type !== "group_recall" && ev.notice_type !== "friend_recall") return;
    const mid = ev.message_id === void 0 || ev.message_id === null ? "" : String(ev.message_id);
    if (mid === "") return;
    feed.markRecalled(chatId, mid);
  }
  function handle(ev) {
    const chatId = chatIdOf(ev);
    if (chatId === null) return;
    if (!access.canRead(chatId)) return;
    if (ev.post_type === "notice") {
      handleNotice(ev, chatId);
      return;
    }
    if (ev.post_type === "request") {
      handleRequest(ev, chatId);
      return;
    }
    if (ev.post_type !== "message" && ev.post_type !== "message_sent") return;
    if (isSelf(ev, selfUin) || isEmpty(ev)) return;
    const rec = toFeedRecord(ev, chatId, null, { selfUin });
    if (feed.append([rec]) > 0) {
      log?.debug(`${chatId} [${rec.src}] ${rec.nick}(${rec.uid}): ${rec.text}`);
      dispatch(rec);
    }
  }
  return {
    onEvent(ev) {
      try {
        handle(ev);
      } catch (error) {
        log?.warn(`\u4E8B\u4EF6\u5165\u53E3\u5904\u7406\u5931\u8D25\uFF1A${error instanceof Error ? error.message : String(error)}`);
      }
    }
  };
}

// src/qq-msg-store/runtime.ts
var DEFAULT_LIMITS = { grant: 500, restart: 200, reconnect: 50 };
function createFeedRuntime(options) {
  const now = options.now ?? Date.now;
  const log = options.log;
  const dir = options.dataDir ?? dataDir();
  const access = createAccessStore({ dataDir: dir, ownerUin: options.ownerUin, now, log });
  const feed = openFeed({ dataDir: dir, now, log });
  const cursors = openCursors({ dataDir: dir, log });
  const gaps = openGaps({ dataDir: dir, log });
  const audit = createAudit({ dataDir: dir, now, log });
  let current = null;
  let pending = 0;
  let last = null;
  const backfill = createBackfillWorker({
    feed,
    cursors,
    gaps,
    fetch: options.fetch ?? (async () => {
      throw new Error("OneBot \u7F51\u5173\u8FD8\u6CA1\u63A5\u5165\uFF0C\u56DE\u8865\u6682\u4E0D\u53EF\u7528");
    }),
    limits: options.limits ?? DEFAULT_LIMITS,
    pageSize: options.pageSize,
    requestIntervalMs: options.requestIntervalMs,
    sleep: options.sleep,
    now,
    selfUin: options.selfUin,
    log
  });
  backfill.onProgress((progress) => {
    current = { chatId: progress.chatId, done: progress.done, total: progress.total };
  });
  backfill.onDone((done) => {
    pending = Math.max(0, pending - 1);
    if (current?.chatId === done.chatId) current = null;
    last = { chatId: done.chatId, at: now() };
  });
  const ingress = createIngress({
    access,
    feed,
    dispatch: options.dispatch ?? (() => {
    }),
    selfUin: options.selfUin,
    log
  });
  function enqueueBackfill(chatId, reason) {
    pending += 1;
    backfill.enqueue({ chatId, reason });
  }
  function permsOf(chatId) {
    const found = access.list().find((item) => item.chatId === chatId);
    if (found) {
      return {
        read: found.read,
        write: found.write,
        readGrantedAt: found.readGrantedAt,
        writeGrantedAt: found.writeGrantedAt,
        revokedReadAt: found.revokedReadAt,
        revokedWriteAt: found.revokedWriteAt
      };
    }
    return {
      read: access.canRead(chatId),
      write: access.canWrite(chatId),
      readGrantedAt: null,
      writeGrantedAt: null,
      revokedReadAt: null,
      revokedWriteAt: null
    };
  }
  return {
    access,
    feed,
    cursors,
    gaps,
    audit,
    backfill,
    ingress,
    start() {
      const chats = /* @__PURE__ */ new Set();
      const owner = access.ownerChatId();
      if (owner !== "") chats.add(owner);
      for (const item of access.list()) if (item.read) chats.add(item.chatId);
      for (const chatId of chats) enqueueBackfill(chatId, "restart");
      if (chats.size > 0) log?.info(`\u542F\u52A8\u56DE\u8865\uFF1A${chats.size} \u4E2A\u4F1A\u8BDD\uFF08\u542B\u4E3B\u4EBA\u79C1\u804A\uFF09`);
    },
    noteDisconnect(from, to) {
      const chats = /* @__PURE__ */ new Set();
      const owner = access.ownerChatId();
      if (owner !== "") chats.add(owner);
      for (const item of access.list()) if (item.read) chats.add(item.chatId);
      if (chats.size === 0) return;
      for (const chatId of chats) {
        gaps.record({ chatId, at: to, reason: "\u8FDE\u63A5\u4E2D\u65AD", fromAt: from, toAt: to, bf: "reconnect" });
        enqueueBackfill(chatId, "reconnect");
      }
      log?.info(
        redact(`\u5B9E\u65F6\u8FDE\u63A5\u65AD\u7EBF ${Math.round((to - from) / 1e3)} \u79D2\u540E\u6062\u590D\uFF1A${chats.size} \u4E2A\u4F1A\u8BDD\u8BB0\u7F3A\u53E3\u5E76\u6392\u91CD\u8FDE\u56DE\u8865`)
      );
    },
    setAccess(chatId, patch) {
      let changed = false;
      let backfillStarted = false;
      if (patch.read === true) {
        const result = access.grantRead(chatId);
        changed = changed || result.changed;
        if (result.changed) {
          enqueueBackfill(chatId, "grant");
          backfillStarted = true;
        }
      } else if (patch.read === false) {
        changed = access.revokeRead(chatId).changed || changed;
      }
      if (patch.write === true) changed = access.grantWrite(chatId).changed || changed;
      else if (patch.write === false) changed = access.revokeWrite(chatId).changed || changed;
      const perms = permsOf(chatId);
      log?.info(
        redact(
          `\u4F1A\u8BDD\u6743\u9650 ${chatId}\uFF1A\u8BFB=${perms.read ? "\u5F00" : "\u5173"} \u5199=${perms.write ? "\u5F00" : "\u5173"}${changed ? "\uFF08\u5DF2\u53D8\u66F4\uFF09" : "\uFF08\u65E0\u53D8\u5316\uFF09"}`
        )
      );
      return { chatId, read: perms.read, write: perms.write, changed, backfillStarted, perms };
    },
    backfillState() {
      return { current, pending, last };
    },
    async removeChat(chatId, via = "api") {
      const removed = await feed.removeChat(chatId);
      const cursorsRemoved = cursors.remove(chatId);
      const gapsRemoved = gaps.clear(chatId);
      audit.record({ action: "feed.remove", chatId, removed, cursors: cursorsRemoved, gaps: gapsRemoved, via });
      log?.info(
        redact(
          `\u6E05\u9664\u4F1A\u8BDD\u6570\u636E ${chatId}\uFF1A\u6D88\u606F ${removed} \u6761\uFF0C\u6E38\u6807 ${cursorsRemoved ? "\u5DF2\u5220" : "\u65E0"}\uFF0C\u7F3A\u53E3 ${gapsRemoved} \u6761`
        )
      );
      return { chatId, removed, cursors: cursorsRemoved, gaps: gapsRemoved };
    },
    async idle() {
      await backfill.idle();
    },
    async close() {
      await feed.close();
    }
  };
}

// src/qq-msg-store/context.ts
var FRESH_DIRECTED_MS = 10 * 60 * 1e3;

// src/host.ts
var name = "luma";
var inject = ["webServer"];
var PREFIX = "/luma/api";
function apply(ctx) {
  const logger = createLogger({ dsh: ctx });
  const log = logger.child("core");
  const control = createControl(logger);
  const settings = control.config().config;
  const runtime = createFeedRuntime({
    // 主人号每次现取：面板改号后权限短路与回补立即跟随（与 Policy 热生效口径一致）
    ownerUin: () => control.config().config.userQQ,
    selfUin: settings.botQQ,
    log: logger.child("store"),
    // 回补靠它拉网关历史；地址每次现读，面板改了配置下一轮自动生效
    fetch: async (chatId, page) => {
      const endpoint = control.endpoint();
      if (chatId.startsWith("group:")) {
        return fetchGroupHistory(endpoint, chatId.slice("group:".length), { seq: page.seq, count: page.count });
      }
      if (chatId.startsWith("private:")) {
        return fetchFriendHistory(endpoint, chatId.slice("private:".length), {
          seq: page.seq,
          count: page.count
        });
      }
      throw new Error(`\u4F1A\u8BDD id \u4E0D\u5408\u6CD5\uFF1A${chatId}`);
    }
  });
  const webServer = ctx.webServer;
  if (!webServer) {
    log.warn("\u5BBF\u4E3B\u6CA1\u6709 webServer \u670D\u52A1\uFF0C\u9762\u677F\u63A5\u53E3\u4E0D\u6CE8\u518C\uFF08\u540E\u53F0\u7684 SnowLuma \u7BA1\u7406\u7167\u5E38\uFF09");
  } else {
    registerRoutes({
      webServer,
      effect: (install, label) => ctx.effect(install, label),
      prefix: PREFIX,
      control,
      runtime
    });
    const mock = createMockQQ();
    registerMockRoutes({
      webServer,
      effect: (install, label) => ctx.effect(install, label),
      prefix: PREFIX,
      mock
    });
    const agent = createAgentLoop({
      provider: mock.provider,
      llm: () => createHostLlm({
        getLlm: () => ctx.get("llm"),
        getModel: () => ctx.get("agentDefaultModel")
      }),
      now: () => Date.now(),
      log: (line) => log.info(line)
    });
    registerAgentRoutes({
      webServer,
      effect: (install, label) => ctx.effect(install, label),
      prefix: PREFIX,
      agent
    });
    mock.setAgent((rec) => agent.handle(rec));
  }
  const live = createEventClient({
    endpoint: () => control.endpoint(),
    expectUin: settings.botQQ,
    onEvent: (ev) => {
      runtime.ingress.onEvent(ev);
    },
    // 连接就绪 + 登录号核对通过（self_id 不符的会被丢弃并断开）→ 排一次 restart 回补；
    // 上面 SnowLuma 启动后那条仍然保留：没配 WS 地址时靠它兜底
    onReady: () => runtime.start(),
    onReconnect: ({ from, to }) => runtime.noteDisconnect(from, to),
    log: logger.child("gateway")
  });
  ctx.effect(
    () => () => {
      void runtime.close();
    },
    "luma: \u611F\u77E5\u5C42\u5B58\u50A8"
  );
  ctx.effect(() => {
    void control.start().then(() => {
      if (control.endpoint().wsUrl === "") runtime.start();
    });
    return () => {
      control.stop();
    };
  }, "luma: SnowLuma \u7BA1\u7406");
  ctx.effect(() => {
    live.start();
    return () => {
      void live.stop();
    };
  }, "luma: OneBot \u4E8B\u4EF6\u63A5\u5165");
}
export {
  apply,
  inject,
  name
};
//# sourceMappingURL=data:application/json;base64,ewogICJ2ZXJzaW9uIjogMywKICAic291cmNlcyI6IFsic3JjL2NvcmUvbG9nZ2VyLnRzIiwgInNyYy9jb3JlL3N0b3JlLnRzIiwgInNyYy9jb3JlL3JlZGFjdC50cyIsICJzcmMvaG9zdC9jb250cm9sLnRzIiwgInNyYy9jb3JlL2NvbmZpZy50cyIsICJzcmMvb25lYm90L2FjdGlvbi50cyIsICJzcmMvb25lYm90L3Nub3dsdW1hL2RldGVjdC50cyIsICJzcmMvb25lYm90L3Nub3dsdW1hL21hbmFnZXIudHMiLCAic3JjL29uZWJvdC9zbm93bHVtYS93ZWJ1aS50cyIsICJzcmMvaG9zdC9yb3V0ZXMudHMiLCAic3JjL21vY2stcXEvc3RhdGUudHMiLCAic3JjL21vY2stcXEvcm91dGVzLnRzIiwgInNyYy9tb2NrLXFxL2luZGV4LnRzIiwgInNyYy9vbmVib3QvZ2F0ZXdheS50cyIsICJzcmMvcXEtYWdlbnQtbG9vcC9xdWV1ZS50cyIsICJzcmMvcXEtYWdlbnQtbG9vcC9yb3V0ZXIudHMiLCAic3JjL3FxLWFnZW50LWxvb3AvdG9vbHMudHMiLCAic3JjL3FxLWFnZW50LWxvb3AvcHJvbXB0LnRzIiwgInNyYy9xcS1hZ2VudC1sb29wL2xvb3AudHMiLCAic3JjL3FxLWFnZW50LWxvb3Avc3RvcmUudHMiLCAic3JjL3FxLWFnZW50LWxvb3Avcm91dGVzLnRzIiwgInNyYy9xcS1hZ2VudC1sb29wL2xsbS50cyIsICJzcmMvcXEtYWdlbnQtbG9vcC9pbmRleC50cyIsICJzcmMvcXEtbXNnLXN0b3JlL2FjY2Vzcy50cyIsICJzcmMvcXEtbXNnLXN0b3JlL2F1ZGl0LnRzIiwgInNyYy9xcS1tc2ctc3RvcmUvaGlzdG9yeS50cyIsICJzcmMvcXEtbXNnLXN0b3JlL2JhY2tmaWxsLnRzIiwgInNyYy9xcS1tc2ctc3RvcmUvY3Vyc29ycy50cyIsICJzcmMvcXEtbXNnLXN0b3JlL2ZlZWQudHMiLCAic3JjL3FxLW1zZy1zdG9yZS9pbmdyZXNzLnRzIiwgInNyYy9xcS1tc2ctc3RvcmUvcnVudGltZS50cyIsICJzcmMvcXEtbXNnLXN0b3JlL2NvbnRleHQudHMiLCAic3JjL2hvc3QudHMiXSwKICAic291cmNlc0NvbnRlbnQiOiBbIi8vIEx1bWEgXHUwMEI3IFx1NjVFNVx1NUZEN1x1RkYxQVx1NjMwOVx1NTkyOVx1NTE5OVx1NjU4N1x1NEVGNiArIFx1NTE4NVx1NUI1OFx1NzNBRlx1NUY2Mlx1N0YxM1x1NTFCMlx1N0VEOVx1OTc2Mlx1Njc3Rlx1NzcwQlx1MzAwMlx1NjI0MFx1NjcwOVx1NjU4N1x1NjcyQ1x1NTE0OFx1ODEzMVx1NjU0Rlx1MzAwMlxyXG4vL1xyXG4vLyBcdTRFM0FcdTRFQzBcdTRFNDhcdTRFMERcdTc2RjRcdTYzQTUgY29uc29sZS5sb2dcdUZGMUFcdTVCQkZcdTRFM0JcdThERDFcdTU3MjggRFNIIFx1NzY4NCBOb2RlIFx1OEZEQlx1N0EwQlx1OTFDQ1x1RkYwQ1x1OTc2Mlx1Njc3Rlx1ODk4MVx1ODBGRFx1NzcwQlx1NTIzMFx1MzAwQ1x1NTIxQVx1NjI0RFx1NTNEMVx1NzUxRlx1NEU4Nlx1NEVDMFx1NEU0OFx1MzAwRFx1RkYwQ1xyXG4vLyBcdTYyNDBcdTRFRTVcdTVGQzVcdTk4N0JcdTc1NTlcdTRFMDBcdTRFRkRcdTU3MjhcdTUxODVcdTVCNThcdTkxQ0NcdUZGMENcdTc1MzEgL2x1bWEvYXBpL2xvZ3MgXHU4QkZCXHU1MUZBXHU2NzY1XHUzMDAyXHJcblxyXG5pbXBvcnQgeyBhcHBlbmRGaWxlU3luYywgcmVhZGRpclN5bmMsIHJtU3luYywgc3RhdFN5bmMsIHVubGlua1N5bmMgfSBmcm9tICdub2RlOmZzJ1xyXG5pbXBvcnQgeyBqb2luIH0gZnJvbSAnbm9kZTpwYXRoJ1xyXG5cclxuaW1wb3J0IHsgZGF0YURpciwgZW5zdXJlRGlyIH0gZnJvbSAnLi9zdG9yZS5qcydcclxuaW1wb3J0IHsgcmVkYWN0IH0gZnJvbSAnLi9yZWRhY3QuanMnXHJcblxyXG4vKiogXHU2NUU1XHU1RkQ3XHU3RUE3XHU1MjJCXHVGRjA4XHU2NTcwXHU1MDNDXHU4RDhBXHU1OTI3XHU4RDhBXHU0RTI1XHU5MUNEXHVGRjBDXHU5NzYyXHU2NzdGXHU2MzA5XHU3RUE3XHU1MjJCXHU4RkM3XHU2RUU0XHU2NUY2XHU3NTI4XHVGRjA5XHUzMDAyICovXHJcbmV4cG9ydCB0eXBlIExvZ0xldmVsID0gJ2RlYnVnJyB8ICdpbmZvJyB8ICd3YXJuJyB8ICdlcnJvcidcclxuXHJcbi8qKiBcdTRFMDBcdTY3NjFcdTY1RTVcdTVGRDdcdUZGMUFcdTk3NjJcdTY3N0ZcdTUzOUZcdTY4MzdcdTVDNTVcdTc5M0FcdUZGMENcdTRFMERcdTUxOERcdTg5RTNcdTY3OTBcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBMb2dFbnRyeSB7XHJcbiAgLyoqIFx1NkJFQlx1NzlEMlx1NjVGNlx1OTVGNFx1NjIzM1x1MzAwMiAqL1xyXG4gIHQ6IG51bWJlclxyXG4gIC8qKiBcdTVERjJcdTY4M0NcdTVGMEZcdTUzMTZcdTc2ODQgSEg6bW06c3NcdTMwMDIgKi9cclxuICB0aW1lOiBzdHJpbmdcclxuICBsZXZlbDogTG9nTGV2ZWxcclxuICAvKiogXHU2NzY1XHU2RTkwXHU2ODA3XHU3QjdFXHVGRjFBY29yZSAvIG9uZWJvdCAvIHNub3dsdW1hXHUzMDAyICovXHJcbiAgYXJlYTogc3RyaW5nXHJcbiAgLyoqIFx1NURGMlx1ODEzMVx1NjU0Rlx1NzY4NFx1NkI2M1x1NjU4N1x1MzAwMiAqL1xyXG4gIHRleHQ6IHN0cmluZ1xyXG59XHJcblxyXG4vKiogXHU5NzYyXHU1NDExXHU2N0QwXHU0RTJBXHU1MzNBXHU1N0RGXHU3Njg0XHU2NUU1XHU1RkQ3XHU1MUZBXHU1M0UzXHVGRjA4bG9nZ2VyLmNoaWxkKC4uLikgXHU3Njg0XHU4RkQ0XHU1NkRFXHU1MDNDXHVGRjA5XHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgTG9nU2luayB7XHJcbiAgZGVidWcoLi4uYXJnczogdW5rbm93bltdKTogdm9pZFxyXG4gIGluZm8oLi4uYXJnczogdW5rbm93bltdKTogdm9pZFxyXG4gIHdhcm4oLi4uYXJnczogdW5rbm93bltdKTogdm9pZFxyXG4gIGVycm9yKC4uLmFyZ3M6IHVua25vd25bXSk6IHZvaWRcclxufVxyXG5cclxuLyoqIFx1NjVFNVx1NUZEN1x1NTY2OFx1RkYxQVx1OEQxRlx1OEQyM1x1NTE5OVx1NjU4N1x1NEVGNlx1MzAwMVx1NzU1OVx1N0YxM1x1NTFCMlx1MzAwMVx1OEY2Q1x1NTNEMVx1N0VEOSBEU0ggXHU4MUVBXHU1REYxXHU3Njg0IGxvZ2dlclx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIExvZ2dlciB7XHJcbiAgLyoqIFx1NTNENlx1NEUwMFx1NEUyQVx1NUUyNlx1NTMzQVx1NTdERlx1NjgwN1x1N0I3RVx1NzY4NFx1NjVFNVx1NUZEN1x1NTFGQVx1NTNFM1x1MzAwMiAqL1xyXG4gIGNoaWxkKGFyZWE6IHN0cmluZyk6IExvZ1NpbmtcclxuICAvKiogXHU1M0Q2XHU2NzAwXHU4RkQxXHU3Njg0XHU4MkU1XHU1RTcyXHU2NzYxXHVGRjA4XHU2NUIwXHU3Njg0XHU1NzI4XHU1NDBFXHVGRjA5XHUzMDAyICovXHJcbiAgcmVjZW50KGxpbWl0PzogbnVtYmVyKTogTG9nRW50cnlbXVxyXG4gIC8qKiBcdTZFMDVcdTdBN0FcdTUxODVcdTVCNThcdTdGMTNcdTUxQjJcdTU0OENcdTY1RTVcdTVGRDdcdTY1ODdcdTRFRjZcdUZGMDhcdThDMDNcdThCRDVcdTc1MjhcdTMwMENcdTZFMDVcdTdBN0FcdTYzRDJcdTRFRjZcdTY1NzBcdTYzNkVcdTMwMERcdUZGMDlcdTMwMDIgKi9cclxuICBjbGVhcigpOiB2b2lkXHJcbn1cclxuXHJcbi8qKiBEU0ggXHU1QkJGXHU0RTNCIGxvZ2dlciBcdTc2ODRcdTY3MDBcdTVDMEZcdTVGNjJcdTYwMDFcdUZGMDhcdTZDQTFcdTY3MDlcdTRFNUZcdTRFMERcdTVGNzFcdTU0Q0RcdTYzRDJcdTRFRjZcdTY1RTVcdTVGRDdcdUZGMDlcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBEc2hMb2dnZXJIb3N0IHtcclxuICBsb2dnZXI/OiB7XHJcbiAgICBpbmZvPyhtZXNzYWdlOiBzdHJpbmcpOiB2b2lkXHJcbiAgICB3YXJuPyhtZXNzYWdlOiBzdHJpbmcpOiB2b2lkXHJcbiAgICBlcnJvcj8obWVzc2FnZTogc3RyaW5nKTogdm9pZFxyXG4gIH1cclxufVxyXG5cclxuLyoqIFx1NTE4NVx1NUI1OFx1OTFDQ1x1NEZERFx1NzU1OVx1NTkxQVx1NUMxMVx1Njc2MVx1N0VEOVx1OTc2Mlx1Njc3Rlx1MzAwMiAqL1xyXG5jb25zdCBSSU5HX1NJWkUgPSA1MDBcclxuY29uc3QgTEVWRUxTOiByZWFkb25seSBMb2dMZXZlbFtdID0gWydkZWJ1ZycsICdpbmZvJywgJ3dhcm4nLCAnZXJyb3InXVxyXG5cclxuLyoqXHJcbiAqIFx1NjI4QVx1NEVGQlx1NjEwRlx1NTNDMlx1NjU3MFx1NjJGQ1x1NjIxMFx1NEUwMFx1ODg0Q1x1NjU4N1x1NjcyQ1x1RkYxQUVycm9yIFx1NTNENiBtZXNzYWdlXHVGRjBDXHU1QkY5XHU4QzYxXHU4RDcwIEpTT05cdTMwMDJcclxuICogQHBhcmFtIHZhbHVlIFx1NTM1NVx1NEUyQVx1NTNDMlx1NjU3MFx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTUzRUZcdTc2RjRcdTYzQTVcdTUxOTlcdThGREJcdTY1RTVcdTVGRDdcdTc2ODRcdTVCNTdcdTdCMjZcdTRFMzJcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIGZvcm1hdCh2YWx1ZTogdW5rbm93bik6IHN0cmluZyB7XHJcbiAgaWYgKHZhbHVlIGluc3RhbmNlb2YgRXJyb3IpIHJldHVybiB2YWx1ZS5tZXNzYWdlXHJcbiAgaWYgKHR5cGVvZiB2YWx1ZSA9PT0gJ3N0cmluZycpIHJldHVybiB2YWx1ZVxyXG4gIHRyeSB7XHJcbiAgICByZXR1cm4gSlNPTi5zdHJpbmdpZnkodmFsdWUpXHJcbiAgfSBjYXRjaCB7XHJcbiAgICByZXR1cm4gU3RyaW5nKHZhbHVlKVxyXG4gIH1cclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NTIxQlx1NUVGQVx1NjVFNVx1NUZEN1x1NTY2OFx1MzAwMlxyXG4gKiBAcGFyYW0gb3B0aW9ucy5kc2ggRFNIIFx1NUJCRlx1NEUzQlx1NEUwQVx1NEUwQlx1NjU4N1x1RkYwOFx1NjcwOSBsb2dnZXIgXHU1QzMxXHU1NDBDXHU2QjY1XHU4RjZDXHU0RTAwXHU0RUZEXHU4RkM3XHU1M0JCXHVGRjBDXHU2NUI5XHU0RkJGXHU1NzI4IERTSCBcdTdFQzhcdTdBRUZcdTkxQ0NcdTc3MEJcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIG9wdGlvbnMucmV0YWluRGF5cyBcdTY1RTVcdTVGRDdcdTY1ODdcdTRFRjZcdTRGRERcdTc1NTlcdTU5MjlcdTY1NzBcdUZGMENcdThEODVcdTY3MUZcdTU3MjhcdTRFMEJcdTZCMjFcdTUxOTlcdTY1RTVcdTVGRDdcdTY1RjZcdTZFMDVcdTc0MDZcdTMwMDJcclxuICogQHJldHVybnMgXHU2NUU1XHU1RkQ3XHU1NjY4XHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gY3JlYXRlTG9nZ2VyKG9wdGlvbnM6IHsgZHNoPzogRHNoTG9nZ2VySG9zdDsgcmV0YWluRGF5cz86IG51bWJlciB9ID0ge30pOiBMb2dnZXIge1xyXG4gIGNvbnN0IHJldGFpbkRheXMgPSBvcHRpb25zLnJldGFpbkRheXMgPz8gMTRcclxuICBjb25zdCByaW5nOiBMb2dFbnRyeVtdID0gW11cclxuICBsZXQgbGFzdENsZWFudXAgPSAwXHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NTIyMFx1NjM4OVx1OEQ4NVx1OEZDN1x1NEZERFx1NzU1OVx1NTkyOVx1NjU3MFx1NzY4NFx1NjVFNVx1NUZEN1x1NjU4N1x1NEVGNlx1RkYwOFx1NjcwMFx1NTkxQSA2IFx1NUMwRlx1NjVGNlx1NTA1QVx1NEUwMFx1NkIyMVx1RkYwOVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIGNsZWFudXAoKTogdm9pZCB7XHJcbiAgICBjb25zdCBub3cgPSBEYXRlLm5vdygpXHJcbiAgICBpZiAobm93IC0gbGFzdENsZWFudXAgPCA2ICogMzYwMF8wMDApIHJldHVyblxyXG4gICAgbGFzdENsZWFudXAgPSBub3dcclxuICAgIGNvbnN0IGRpciA9IGVuc3VyZURpcihkYXRhRGlyKCdsb2dzJykpXHJcbiAgICB0cnkge1xyXG4gICAgICBmb3IgKGNvbnN0IG5hbWUgb2YgcmVhZGRpclN5bmMoZGlyKSkge1xyXG4gICAgICAgIGNvbnN0IHBhdGggPSBqb2luKGRpciwgbmFtZSlcclxuICAgICAgICBpZiAobm93IC0gc3RhdFN5bmMocGF0aCkubXRpbWVNcyA+IHJldGFpbkRheXMgKiA4NjQwMF8wMDApIHVubGlua1N5bmMocGF0aClcclxuICAgICAgfVxyXG4gICAgfSBjYXRjaCB7XHJcbiAgICAgIC8vIFx1NkUwNVx1NzQwNlx1NTkzMVx1OEQyNVx1NEUwRFx1NUY3MVx1NTRDRFx1NTE5OVx1NjVFNVx1NUZEN1xyXG4gICAgfVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU1MTk5XHU0RTAwXHU2NzYxXHU2NUU1XHU1RkQ3XHVGRjFBXHU4MTMxXHU2NTRGIFx1MjE5MiBcdThGREJcdTczQUZcdTVGNjJcdTdGMTNcdTUxQjIgXHUyMTkyIFx1OEZGRFx1NTJBMFx1NjU4N1x1NEVGNiBcdTIxOTIgXHU4RjZDXHU3RUQ5IERTSFx1MzAwMlxyXG4gICAqIEBwYXJhbSBsZXZlbCBcdTdFQTdcdTUyMkJcdTMwMDJcclxuICAgKiBAcGFyYW0gYXJlYSBcdTUzM0FcdTU3REZcdTY4MDdcdTdCN0VcdTMwMDJcclxuICAgKiBAcGFyYW0gbWVzc2FnZSBcdTY3MkFcdTgxMzFcdTY1NEZcdTc2ODRcdTZCNjNcdTY1ODdcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTUxOTlcdTUxNjVcdTc2ODRcdTkwQTNcdTY3NjFcdThCQjBcdTVGNTVcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiB3cml0ZShsZXZlbDogTG9nTGV2ZWwsIGFyZWE6IHN0cmluZywgbWVzc2FnZTogc3RyaW5nKTogTG9nRW50cnkge1xyXG4gICAgY29uc3QgdGV4dCA9IHJlZGFjdChtZXNzYWdlKVxyXG4gICAgY29uc3Qgbm93ID0gbmV3IERhdGUoKVxyXG4gICAgY29uc3QgcGFkID0gKG46IG51bWJlcik6IHN0cmluZyA9PiBTdHJpbmcobikucGFkU3RhcnQoMiwgJzAnKVxyXG4gICAgY29uc3QgZGF5ID0gYCR7bm93LmdldEZ1bGxZZWFyKCl9LSR7cGFkKG5vdy5nZXRNb250aCgpICsgMSl9LSR7cGFkKG5vdy5nZXREYXRlKCkpfWBcclxuICAgIGNvbnN0IHRpbWUgPSBgJHtwYWQobm93LmdldEhvdXJzKCkpfToke3BhZChub3cuZ2V0TWludXRlcygpKX06JHtwYWQobm93LmdldFNlY29uZHMoKSl9YFxyXG4gICAgY29uc3QgZW50cnk6IExvZ0VudHJ5ID0geyB0OiBub3cuZ2V0VGltZSgpLCB0aW1lLCBsZXZlbCwgYXJlYSwgdGV4dCB9XHJcbiAgICByaW5nLnB1c2goZW50cnkpXHJcbiAgICBpZiAocmluZy5sZW5ndGggPiBSSU5HX1NJWkUpIHJpbmcuc2hpZnQoKVxyXG4gICAgdHJ5IHtcclxuICAgICAgYXBwZW5kRmlsZVN5bmMoXHJcbiAgICAgICAgam9pbihlbnN1cmVEaXIoZGF0YURpcignbG9ncycpKSwgYGx1bWEtJHtkYXl9LmxvZ2ApLFxyXG4gICAgICAgIGAke2RheX0gJHt0aW1lfSBbJHtsZXZlbH1dIFske2FyZWF9XSAke3RleHR9XFxuYCxcclxuICAgICAgICAndXRmOCcsXHJcbiAgICAgIClcclxuICAgIH0gY2F0Y2gge1xyXG4gICAgICAvLyBcdTc4QzFcdTc2RDhcdTZFRTEgLyBcdTY3NDNcdTk2NTBcdTRFMERcdThEQjNcdTY1RjZcdTUzRUFcdTc1NTlcdTUxODVcdTVCNThcdTkxQ0NcdTc2ODRcclxuICAgIH1cclxuICAgIHRyeSB7XHJcbiAgICAgIGNvbnN0IGhvc3QgPSBvcHRpb25zLmRzaD8ubG9nZ2VyXHJcbiAgICAgIGNvbnN0IGxpbmUgPSBgbHVtYVske2FyZWF9XTogJHt0ZXh0fWBcclxuICAgICAgaWYgKGxldmVsID09PSAnZXJyb3InKSBob3N0Py5lcnJvcj8uKGxpbmUpXHJcbiAgICAgIGVsc2UgaWYgKGxldmVsID09PSAnd2FybicpIGhvc3Q/Lndhcm4/LihsaW5lKVxyXG4gICAgICBlbHNlIGlmIChsZXZlbCA9PT0gJ2luZm8nKSBob3N0Py5pbmZvPy4obGluZSlcclxuICAgIH0gY2F0Y2gge1xyXG4gICAgICAvLyBEU0ggbG9nZ2VyIFx1NUY2Mlx1NzJCNlx1NTNEOFx1NEU4Nlx1NEU1Rlx1NEUwRFx1NUY3MVx1NTRDRFx1NjcyQ1x1NjNEMlx1NEVGNlx1NjVFNVx1NUZEN1xyXG4gICAgfVxyXG4gICAgY2xlYW51cCgpXHJcbiAgICByZXR1cm4gZW50cnlcclxuICB9XHJcblxyXG4gIHJldHVybiB7XHJcbiAgICBjaGlsZChhcmVhOiBzdHJpbmcpOiBMb2dTaW5rIHtcclxuICAgICAgY29uc3Qgc2luayA9IHt9IGFzIExvZ1NpbmtcclxuICAgICAgZm9yIChjb25zdCBsZXZlbCBvZiBMRVZFTFMpIHtcclxuICAgICAgICBzaW5rW2xldmVsXSA9ICguLi5hcmdzOiB1bmtub3duW10pOiB2b2lkID0+IHtcclxuICAgICAgICAgIHdyaXRlKGxldmVsLCBhcmVhLCBhcmdzLm1hcChmb3JtYXQpLmpvaW4oJyAnKSlcclxuICAgICAgICB9XHJcbiAgICAgIH1cclxuICAgICAgcmV0dXJuIHNpbmtcclxuICAgIH0sXHJcbiAgICByZWNlbnQobGltaXQgPSAyMDApOiBMb2dFbnRyeVtdIHtcclxuICAgICAgcmV0dXJuIHJpbmcuc2xpY2UoLWxpbWl0KVxyXG4gICAgfSxcclxuICAgIGNsZWFyKCk6IHZvaWQge1xyXG4gICAgICByaW5nLmxlbmd0aCA9IDBcclxuICAgICAgdHJ5IHtcclxuICAgICAgICBybVN5bmMoZGF0YURpcignbG9ncycpLCB7IHJlY3Vyc2l2ZTogdHJ1ZSwgZm9yY2U6IHRydWUgfSlcclxuICAgICAgfSBjYXRjaCB7XHJcbiAgICAgICAgLy8gXHU1MjIwXHU0RTBEXHU2Mzg5XHU1QzMxXHU3NTU5XHU3NzQwXHVGRjBDXHU0RTBEXHU1RjcxXHU1NENEXHU5MTREXHU3RjZFXHU5MUNEXHU3RjZFXHJcbiAgICAgIH1cclxuICAgIH0sXHJcbiAgfVxyXG59XHJcbiIsICIvLyBMdW1hIFx1MDBCNyBcdTY1NzBcdTYzNkVcdTc2RUVcdTVGNTVcdTRFMEUgSlNPTiBcdThCRkJcdTUxOTlcdUZGMDhcdTY3MkNcdTVDNDJcdTRFMERcdTRGOURcdThENTZcdTRFRkJcdTRGNTUgRFNIIC8gT25lQm90IFx1NEVFM1x1NzgwMVx1RkYwOVxyXG4vL1xyXG4vLyBcdTYyNDBcdTY3MDlcdTg0M0RcdTc2RDhcdTc2ODRcdTRFMUNcdTg5N0ZcdTkwRkRcdTY1M0UgJVVTRVJQUk9GSUxFJVxcLmRzaFxccGx1Z2lucy1kYXRhXFxsdW1hXFwgXHU0RTBCXHVGRjBDXHU5MUNEXHU4OEM1XHU1MzQ3XHU3RUE3XHU0RTBEXHU0RTIyXHUzMDAyXHJcbi8vIFx1NTE5OVx1NjU4N1x1NEVGNlx1NEUwMFx1NUY4Qlx1MzAwQ1x1NTE0OFx1NTE5OVx1NEUzNFx1NjVGNlx1NjU4N1x1NEVGNlx1NTE4RFx1NjUzOVx1NTQwRFx1MzAwRFx1RkYwQ1x1OTA3Rlx1NTE0RFx1OEZEQlx1N0EwQlx1ODhBQlx1NUYzQVx1Njc0MFx1NjVGNlx1NzU1OVx1NEUwQlx1NTM0QVx1NjIyQSBKU09OXHUzMDAyXHJcblxyXG5pbXBvcnQgeyBleGlzdHNTeW5jLCBta2RpclN5bmMsIHJlYWRGaWxlU3luYywgcmVuYW1lU3luYywgd3JpdGVGaWxlU3luYyB9IGZyb20gJ25vZGU6ZnMnXHJcbmltcG9ydCB7IGhvbWVkaXIgfSBmcm9tICdub2RlOm9zJ1xyXG5pbXBvcnQgeyBkaXJuYW1lLCBqb2luIH0gZnJvbSAnbm9kZTpwYXRoJ1xyXG5cclxuZXhwb3J0IHsgZXhpc3RzU3luYyB9XHJcblxyXG4vKipcclxuICogRFNIIFx1NEUzQlx1NzZFRVx1NUY1NVx1RkYxQVx1NEYxOFx1NTE0OFx1OEJGQlx1NzNBRlx1NTg4M1x1NTNEOFx1OTFDRiBEU0hfSE9NRVx1RkYwQ1x1NTQyNlx1NTIxOVx1NzUyOCB+Ly5kc2hcdTMwMDJcclxuICogQHJldHVybnMgRFNIIFx1NjU3MFx1NjM2RVx1NjgzOVx1NzZFRVx1NUY1NVx1NzY4NFx1N0VERFx1NUJGOVx1OERFRlx1NUY4NFx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIGRzaEhvbWUoKTogc3RyaW5nIHtcclxuICByZXR1cm4gcHJvY2Vzcy5lbnYuRFNIX0hPTUUgfHwgam9pbihob21lZGlyKCksICcuZHNoJylcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NjNEMlx1NEVGNlx1NjU3MFx1NjM2RVx1NzZFRVx1NUY1NVx1RkYxQVx1OUVEOFx1OEJBNCB+Ly5kc2gvcGx1Z2lucy1kYXRhL2x1bWEvXHVGRjBDXHU1M0VGXHU3NTI4IExVTUFfREFUQV9ESVIgXHU4OTg2XHU3NkQ2XHVGRjA4XHU2RDRCXHU4QkQ1XHU3NTI4XHVGRjA5XHUzMDAyXHJcbiAqIEBwYXJhbSBwYXJ0cyBcdTRGOURcdTZCMjFcdTYyRkNcdTU3MjhcdTY1NzBcdTYzNkVcdTc2RUVcdTVGNTVcdTU0MEVcdTk3NjJcdTc2ODRcdTVCNTBcdThERUZcdTVGODRcdTMwMDJcclxuICogQHJldHVybnMgXHU2MkZDXHU1OTdEXHU3Njg0XHU3RUREXHU1QkY5XHU4REVGXHU1Rjg0XHVGRjA4XHU0RTBEXHU0RkREXHU4QkMxXHU1QjU4XHU1NzI4XHVGRjA5XHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gZGF0YURpciguLi5wYXJ0czogc3RyaW5nW10pOiBzdHJpbmcge1xyXG4gIGNvbnN0IGJhc2UgPSBwcm9jZXNzLmVudi5MVU1BX0RBVEFfRElSIHx8IGpvaW4oZHNoSG9tZSgpLCAncGx1Z2lucy1kYXRhJywgJ2x1bWEnKVxyXG4gIHJldHVybiBqb2luKGJhc2UsIC4uLnBhcnRzKVxyXG59XHJcblxyXG4vKipcclxuICogXHU5MTREXHU3RjZFXHU2NTg3XHU0RUY2XHU4REVGXHU1Rjg0XHVGRjFBfi8uZHNoL3BsdWdpbnMtZGF0YS9sdW1hL2NvbmZpZy5qc29uXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1N0VERFx1NUJGOVx1OERFRlx1NUY4NFx1RkYwOFx1NEUwRFx1NEZERFx1OEJDMVx1NUI1OFx1NTcyOFx1RkYwOVx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIGNvbmZpZ0ZpbGUoKTogc3RyaW5nIHtcclxuICByZXR1cm4gZGF0YURpcignY29uZmlnLmpzb24nKVxyXG59XHJcblxyXG4vKipcclxuICogXHU3ODZFXHU0RkREXHU3NkVFXHU1RjU1XHU1QjU4XHU1NzI4XHVGRjA4XHU5MDEyXHU1RjUyXHU1MjFCXHU1RUZBXHVGRjA5XHUzMDAyXHJcbiAqIEBwYXJhbSBwYXRoIFx1NzZFRVx1NjgwN1x1NzZFRVx1NUY1NVx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTU0MENcdTRFMDBcdTRFMkFcdThERUZcdTVGODRcdUZGMENcdTY1QjlcdTRGQkZcdTk0RkVcdTVGMEZcdTRGN0ZcdTc1MjhcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBlbnN1cmVEaXIocGF0aDogc3RyaW5nKTogc3RyaW5nIHtcclxuICBta2RpclN5bmMocGF0aCwgeyByZWN1cnNpdmU6IHRydWUgfSlcclxuICByZXR1cm4gcGF0aFxyXG59XHJcblxyXG4vKipcclxuICogXHU4QkZCIEpTT04gXHU2NTg3XHU0RUY2XHVGRjFCXHU2NTg3XHU0RUY2XHU0RTBEXHU1QjU4XHU1NzI4XHUzMDAxXHU1MTg1XHU1QkI5XHU1NzRGXHU2Mzg5XHUzMDAxXHU1QjU3XHU2QkI1XHU3QzdCXHU1NzhCXHU0RTBEXHU1QkY5XHU5MEZEXHU5MDAwXHU1NkRFIGZhbGxiYWNrXHVGRjBDXHU0RTBEXHU2MjlCXHU1RjAyXHU1RTM4XHUzMDAyXHJcbiAqIEBwYXJhbSBmaWxlIFx1NjU4N1x1NEVGNlx1N0VERFx1NUJGOVx1OERFRlx1NUY4NFx1MzAwMlxyXG4gKiBAcGFyYW0gZmFsbGJhY2sgXHU5RUQ4XHU4QkE0XHU1MDNDXHVGRjA4XHU0RjIwXHU1MUZEXHU2NTcwXHU1MjE5XHU2QkNGXHU2QjIxXHU3M0IwXHU3Qjk3XHVGRjA5XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1ODlFM1x1Njc5MFx1NTFGQVx1NzY4NFx1NTAzQ1x1NjIxNiBmYWxsYmFja1x1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIHJlYWRKc29uPFQ+KGZpbGU6IHN0cmluZywgZmFsbGJhY2s6IFQpOiBUIHtcclxuICB0cnkge1xyXG4gICAgbGV0IHRleHQgPSByZWFkRmlsZVN5bmMoZmlsZSwgJ3V0ZjgnKVxyXG4gICAgaWYgKHRleHQuY2hhckNvZGVBdCgwKSA9PT0gMHhmZWZmKSB0ZXh0ID0gdGV4dC5zbGljZSgxKVxyXG4gICAgcmV0dXJuIEpTT04ucGFyc2UodGV4dCkgYXMgVFxyXG4gIH0gY2F0Y2gge1xyXG4gICAgcmV0dXJuIGZhbGxiYWNrXHJcbiAgfVxyXG59XHJcblxyXG4vKipcclxuICogXHU1MTk5IEpTT04gXHU2NTg3XHU0RUY2XHVGRjA4VVRGLThcdTMwMDEyIFx1N0E3QVx1NjgzQ1x1N0YyOVx1OEZEQlx1MzAwMVx1NTE0OFx1NTE5OVx1NEUzNFx1NjVGNlx1NjU4N1x1NEVGNlx1NTE4RFx1NjUzOVx1NTQwRFx1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gZmlsZSBcdTY1ODdcdTRFRjZcdTdFRERcdTVCRjlcdThERUZcdTVGODRcdUZGMENcdTcyMzZcdTc2RUVcdTVGNTVcdTRGMUFcdTgxRUFcdTUyQThcdTUyMUJcdTVFRkFcdTMwMDJcclxuICogQHBhcmFtIHZhbHVlIFx1NEVGQlx1NjEwRlx1NTNFRlx1NUU4Rlx1NTIxN1x1NTMxNlx1NTAzQ1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiB3cml0ZUpzb24oZmlsZTogc3RyaW5nLCB2YWx1ZTogdW5rbm93bik6IHZvaWQge1xyXG4gIGVuc3VyZURpcihkaXJuYW1lKGZpbGUpKVxyXG4gIGNvbnN0IHRtcCA9IGAke2ZpbGV9LnRtcC0ke3Byb2Nlc3MucGlkfWBcclxuICB3cml0ZUZpbGVTeW5jKHRtcCwgSlNPTi5zdHJpbmdpZnkodmFsdWUsIG51bGwsIDIpLCAndXRmOCcpXHJcbiAgcmVuYW1lU3luYyh0bXAsIGZpbGUpXHJcbn1cclxuIiwgIi8vIEx1bWEgXHUwMEI3IFx1ODEzMVx1NjU0Rlx1RkYxQXRva2VuXHUzMDAxXHU1QkM2XHU3ODAxXHUzMDAxQ29va2llIFx1NEUwRFx1OEJCOFx1NTM5Rlx1NjgzN1x1NTFGQVx1NzNCMFx1NTcyOFx1NjVFNVx1NUZEN1x1NTQ4Q1x1OTc2Mlx1Njc3Rlx1NjNBNVx1NTNFM1x1OTFDQ1x1MzAwMlxyXG5cclxuLyoqIFx1NTZGQVx1NUI5QVx1ODlDNFx1NTIxOVx1RkYxQVx1NUUzOFx1ODlDMVx1NzY4NFx1MzAwQ1x1NzcwQlx1OEQ3N1x1Njc2NVx1NUMzMVx1NjYyRlx1NUJDNlx1OTRBNVx1MzAwRFx1NzY4NFx1NTE5OVx1NkNENVx1RkYwQ1x1NEUwMFx1NUY4Qlx1NjJCOVx1NjIxMCAqKipcdTMwMDIgKi9cclxuY29uc3QgUEFUVEVSTlM6IFJlYWRvbmx5QXJyYXk8cmVhZG9ubHkgW1JlZ0V4cCwgc3RyaW5nXT4gPSBbXHJcbiAgLy8gQXV0aG9yaXphdGlvbjogQmVhcmVyIHh4eFx1RkYwOFx1ODk4MVx1NTE0OFx1NEU4RVx1NEUwQlx1OTc2Mlx1NzY4NCBrZXk9dmFsdWVcdUZGMENcdTU0MjZcdTUyMTlcdTUzRUFcdTUyNjkgXCJCZWFyZXJcIiBcdTg4QUJcdTYyQjlcdTYzODlcdUZGMDlcclxuICBbLyhBdXRob3JpemF0aW9uW1wiJ10/XFxzKls6PV1cXHMqW1wiJ10/KSg/OkJlYXJlclxccyspP1tBLVphLXowLTkuX34rLz0tXXs4LH0vZ2ksICckMSoqKiddLFxyXG4gIC8vIGtleT12YWx1ZSAvIGtleTogdmFsdWVcclxuICBbXHJcbiAgICAvKCg/OmFjY2Vzc1tfLV0/dG9rZW58dG9rZW58cGFzc3dvcmR8cGFzc3dkfHB3ZHxzZWNyZXR8YXBpW18tXT9rZXl8Y29va2llfGF1dGhvcml6YXRpb24pW1wiJ10/XFxzKls6PV1cXHMqW1wiJ10/KShbXlxcc1wiJyw7Jl17NCx9KS9naSxcclxuICAgICckMSoqKicsXHJcbiAgXSxcclxuICAvLyBCZWFyZXIgeHh4XHJcbiAgWy8oQmVhcmVyXFxzKylbQS1aYS16MC05Ll9+Ky89LV17OCx9L2csICckMSoqKiddLFxyXG4gIC8vIHNrLSBcdTVGMDBcdTU5MzRcdTc2ODRcdTVCQzZcdTk0QTVcclxuICBbL1xcYnNrLVtBLVphLXowLTlfLV17MTYsfVxcYi9nLCAnc2stKioqJ10sXHJcbiAgLy8gVVJMIFx1NjdFNVx1OEJFMlx1NTNDMlx1NjU3MFx1OTFDQ1x1NzY4NCB0b2tlblxyXG4gIFsvKFs/Jl0oPzp0b2tlbnxhY2Nlc3NfdG9rZW58a2V5KT0pW14mXFxzXSsvZ2ksICckMSoqKiddLFxyXG5dXHJcblxyXG4vKiogXHU4RkQwXHU4ODRDXHU2NUY2XHU3NjdCXHU4QkIwXHU3Njg0XHU2NTRGXHU2MTFGXHU1MDNDXHVGRjA4XHU2QkQ0XHU1OTgyXHU1RjUzXHU1MjREIE9uZUJvdCB0b2tlblx1RkYwOVx1RkYxQVx1NTFGQVx1NzNCMFx1NUMzMVx1NjU3NFx1NkJCNVx1NjZGRlx1NjM2Mlx1MzAwMiAqL1xyXG5jb25zdCBrbm93biA9IG5ldyBTZXQ8c3RyaW5nPigpXHJcblxyXG4vKipcclxuICogXHU3NjdCXHU4QkIwXHU0RTAwXHU0RTJBXHU2NTRGXHU2MTFGXHU1MDNDXHVGRjBDXHU0RTRCXHU1NDBFXHU2MjQwXHU2NzA5XHU2NUU1XHU1RkQ3IC8gXHU2M0E1XHU1M0UzXHU2NTg3XHU2NzJDXHU5MUNDXHU1MUZBXHU3M0IwXHU1QjgzXHU5MEZEXHU0RjFBXHU4OEFCXHU2MkI5XHU2Mzg5XHUzMDAyXHJcbiAqIEBwYXJhbSB2YWx1ZSBcdTY1NEZcdTYxMUZcdTUwM0NcdUZGMUJcdTc3RURcdTRFOEUgNiBcdTVCNTdcdTdCMjZcdTc2ODRcdTRFMERcdTc2N0JcdThCQjBcdUZGMDhcdTU5MkFcdTVCQjlcdTY2MTNcdThCRUZcdTRGMjRcdTZCNjNcdTVFMzhcdTY1ODdcdTY3MkNcdUZGMDlcdTMwMDJcclxuICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gcmVnaXN0ZXJTZWNyZXQodmFsdWU6IHVua25vd24pOiB2b2lkIHtcclxuICBjb25zdCB0ZXh0ID0gU3RyaW5nKHZhbHVlID8/ICcnKVxyXG4gIGlmICh0ZXh0Lmxlbmd0aCA+PSA2KSBrbm93bi5hZGQodGV4dClcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NjI4QVx1NEUwMFx1NkJCNVx1NjU4N1x1NjcyQ1x1OTFDQ1x1NURGMlx1NzdFNVx1NzY4NFx1NjU0Rlx1NjExRlx1NTAzQ1x1MzAwMVx1NUUzOFx1ODlDMVx1NUJDNlx1OTRBNVx1NTE5OVx1NkNENVx1NTE2OFx1OTBFOFx1NjZGRlx1NjM2Mlx1NjIxMCAqKipcdTMwMDJcclxuICogQHBhcmFtIHRleHQgXHU1MzlGXHU1OUNCXHU2NTg3XHU2NzJDXHVGRjA4XHU0RUZCXHU2MTBGXHU3QzdCXHU1NzhCXHVGRjBDXHU1MTg1XHU5MEU4XHU4RjZDXHU1QjU3XHU3QjI2XHU0RTMyXHVGRjA5XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1ODEzMVx1NjU0Rlx1NTQwRVx1NzY4NFx1NjU4N1x1NjcyQ1x1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIHJlZGFjdCh0ZXh0OiB1bmtub3duKTogc3RyaW5nIHtcclxuICBsZXQgb3V0ID0gU3RyaW5nKHRleHQgPz8gJycpXHJcbiAgZm9yIChjb25zdCB2YWx1ZSBvZiBrbm93bikge1xyXG4gICAgaWYgKHZhbHVlICYmIG91dC5pbmNsdWRlcyh2YWx1ZSkpIG91dCA9IG91dC5zcGxpdCh2YWx1ZSkuam9pbignKioqJylcclxuICB9XHJcbiAgZm9yIChjb25zdCBbcmUsIHJlcF0gb2YgUEFUVEVSTlMpIG91dCA9IG91dC5yZXBsYWNlKHJlLCByZXApXHJcbiAgcmV0dXJuIG91dFxyXG59XHJcbiIsICIvLyBMdW1hIFx1MDBCNyBcdTYzQTdcdTUyMzZcdTk3NjJcdUZGMUFcdTkxNERcdTdGNkVcdTMwMDFTbm93THVtYSBcdThGREJcdTdBMEJcdTRFMEVcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTYzQTVcdTUxNjVcdTMwMDFcdTk3NjJcdTY3N0ZcdTcyQjZcdTYwMDFcdTMwMDJcclxuLy9cclxuLy8gXHUyNkEwIFFRIFx1N0Y1MVx1NTE3M1x1RkYwOE9uZUJvdFx1RkYwOVx1NzY4NFx1OEZERVx1NjNBNVx1OTAzQlx1OEY5MVx1NURGMlx1NzlGQlx1OTY2NFx1RkYwQ1x1N0I0OVx1Nzc0MFx1OTFDRFx1NTE5OVx1RkYxQVx1OEZEOVx1OTFDQ1x1NEUwRFx1NjMwMVx1NjcwOVx1NEVGQlx1NEY1NVx1OEZERVx1NjNBNVx1NzJCNlx1NjAwMVx1RkYwQ1xyXG4vLyAgIFx1NTNFQVx1NEZERFx1NzU1OVx1MzAwQ1x1OEJGQiBTbm93THVtYSBcdTkxNERcdTdGNkVcdTkxQ0NcdTc2ODRcdTU3MzBcdTU3NDBcdTMwMERcdThGRDlcdTRFMDBcdTRFMkFcdTgwRkRcdTUyOUJcdUZGMDhcdTc1MjhcdTY3NjVcdTUyMjRcdTY1QURcdTVCODNcdTY3MDlcdTZDQTFcdTY3MDlcdTU3MjhcdThERDFcdTMwMDFcdTdBRUZcdTUzRTNcdTU3MjhcdTU0RUFcdUZGMDlcdTMwMDJcclxuLy8gXHU1MjA2XHU1QzQyXHVGRjFBXHU4RkQ5XHU5MUNDXHU1M0VBXHU4QkE0XHUzMDBDXHU5MTREXHU3RjZFICsgU25vd0x1bWEgXHU3QkExXHU3NDA2XHU1NjY4ICsgXHU4NDNEXHU3NkQ4XHUzMDBEXHVGRjBDXHU0RTBEXHU4QkE0IEhUVFBcdUZGMDhyZXEvcmVzIFx1NTcyOCBob3N0L3JvdXRlcy50c1x1RkYwOVx1MzAwMVxyXG4vLyBcdTRFMERcdThCQTRcdTk3NjJcdTY3N0YgVUlcdUZGMENcdTYyNDBcdTRFRTVcdTgwRkRcdTgxMzFcdTc5QkIgd2ViU2VydmVyIFx1NTM1NVx1NzJFQ1x1NkQ0Qlx1OEJENVx1MzAwMlxyXG5cclxuaW1wb3J0IHsgc3Bhd24gfSBmcm9tICdub2RlOmNoaWxkX3Byb2Nlc3MnXHJcbmltcG9ydCB7IHJtU3luYyB9IGZyb20gJ25vZGU6ZnMnXHJcblxyXG5pbXBvcnQgeyBsb2FkQ29uZmlnLCBtZXJnZUNvbmZpZywgc2F2ZUNvbmZpZyB9IGZyb20gJy4uL2NvcmUvY29uZmlnLmpzJ1xyXG5pbXBvcnQgdHlwZSB7IEx1bWFDb25maWcgfSBmcm9tICcuLi9jb3JlL2NvbmZpZy5qcydcclxuaW1wb3J0IHR5cGUgeyBMb2dnZXIsIExvZ0VudHJ5IH0gZnJvbSAnLi4vY29yZS9sb2dnZXIuanMnXHJcbmltcG9ydCB7IHJlZ2lzdGVyU2VjcmV0IH0gZnJvbSAnLi4vY29yZS9yZWRhY3QuanMnXHJcbmltcG9ydCB7IGNvbmZpZ0ZpbGUsIGRhdGFEaXIsIGVuc3VyZURpciB9IGZyb20gJy4uL2NvcmUvc3RvcmUuanMnXHJcbmltcG9ydCB7IGNhbGxBY3Rpb24sIGZhaWxUZXh0IH0gZnJvbSAnLi4vb25lYm90L2FjdGlvbi5qcydcclxuaW1wb3J0IHsgZGV0ZWN0SW5zdGFsbCwgRE9XTkxPQURfUEFHRSwgcmVhZE9uZUJvdEVuZHBvaW50IH0gZnJvbSAnLi4vb25lYm90L3Nub3dsdW1hL2RldGVjdC5qcydcclxuaW1wb3J0IHR5cGUgeyBEZXRlY3RlZEVuZHBvaW50LCBJbnN0YWxsSW5mbyB9IGZyb20gJy4uL29uZWJvdC9zbm93bHVtYS9kZXRlY3QuanMnXHJcbmltcG9ydCB7IGNyZWF0ZVNub3dMdW1hTWFuYWdlciwgZGVzY3JpYmVQcm9jZXNzTGlzdEVycm9yIH0gZnJvbSAnLi4vb25lYm90L3Nub3dsdW1hL21hbmFnZXIuanMnXHJcbmltcG9ydCB0eXBlIHsgQXR0YWNoUmVzdWx0LCBTbm93THVtYU1hbmFnZXIgfSBmcm9tICcuLi9vbmVib3Qvc25vd2x1bWEvbWFuYWdlci5qcydcclxuaW1wb3J0IHR5cGUgeyBTbm93THVtYVByb2Nlc3MgfSBmcm9tICcuLi9vbmVib3Qvc25vd2x1bWEvd2VidWkuanMnXHJcblxyXG4vKiogXHU5NzYyXHU2NzdGIC9zdGF0dXMgXHU4RkQ0XHU1NkRFXHU3Njg0XHU1QjhDXHU2NTc0XHU1RkVCXHU3MTY3XHVGRjA4XHU1MjREXHU3QUVGIHNyYy9jbGllbnQvYXBpLnRzIFx1NzY4NCBTdGF0dXNQYXlsb2FkIFx1NEUwRVx1NkI2NFx1NUJGOVx1NUU5NFx1RkYwOVx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIFBhbmVsU3RhdHVzIHtcclxuICBvazogdHJ1ZVxyXG4gIGJvdFFROiBzdHJpbmdcclxuICAvKiogXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU3Njg0XHU2NjM1XHU3OUYwXHVGRjA4XHU0RUNFXHU4RkRCXHU3QTBCXHU1MjE3XHU4ODY4XHU5MUNDXHU4QkE0XHU1MjMwXHU3Njg0XHVGRjFCXHU4RkQ4XHU2Q0ExXHU4QkE0XHU1MjMwXHU1QzMxXHU2NjJGXHU3QTdBXHU0RTMyXHVGRjA5XHUzMDAyICovXHJcbiAgYm90Tmlja25hbWU6IHN0cmluZ1xyXG4gIHNub3dsdW1hOiB7XHJcbiAgICBkaXI6IHN0cmluZ1xyXG4gICAgaW5zdGFsbGVkOiBib29sZWFuXHJcbiAgICByZWFzb246IHN0cmluZ1xyXG4gICAgdmVyc2lvbjogc3RyaW5nXHJcbiAgICAvKiogU25vd0x1bWEgXHU5MTREXHU3RjZFXHU5MUNDXHU4QkZCXHU1MjMwXHU3Njg0IE9uZUJvdCBcdTU3MzBcdTU3NDBcdUZGMDhcdThCQ0FcdTY1QURcdTc1MjhcdUZGMUFcdTdBRUZcdTUzRTNcdTkxNERcdTU3MjhcdTU0RUFcdUZGMDlcdTMwMDIgKi9cclxuICAgIGVuZHBvaW50Rm91bmQ6IGJvb2xlYW5cclxuICAgIGh0dHBVcmw6IHN0cmluZ1xyXG4gICAgd3NVcmw6IHN0cmluZ1xyXG4gICAgLyoqIFx1NzNCMFx1NTcyOFx1NjcwOVx1NkNBMVx1NjcwOVx1NTcyOFx1OEZEMFx1ODg0Q1x1RkYwOFx1NjNBN1x1NTIzNlx1NTNGMFx1ODBGRFx1NTZERVx1OEJERFx1RkYwQ1x1NjIxNlx1N0FFRlx1NTNFM1x1NTcyOFx1NzZEMVx1NTQyQ1x1RkYwQ1x1NjIxNlx1NjNEMlx1NEVGNlx1NTQyRlx1NTJBOFx1NzY4NFx1OEZEQlx1N0EwQlx1OEZEOFx1NkQzQlx1Nzc0MFx1RkYwOVx1MzAwMiAqL1xyXG4gICAgcnVubmluZzogYm9vbGVhblxyXG4gICAgLyoqIFx1OTc2Mlx1Njc3Rlx1NTIxQVx1NzBCOVx1NEU4Nlx1MzAwQ1x1NTQyRlx1NTJBOFx1MzAwRFx1RkYwQ1x1OEZEOFx1NTcyOFx1N0I0OVx1N0VEM1x1Njc5Q1x1MzAwMiAqL1xyXG4gICAgc3RhcnRpbmc6IGJvb2xlYW5cclxuICAgIC8qKiBcdTZCQ0ZcdTZCMjFcdTU0MkZcdTUyQTggRFNIIFx1NjVGNlx1ODFFQVx1NTJBOFx1NTQyRlx1NTJBOFx1RkYwOFx1OTc2Mlx1Njc3Rlx1NUYwMFx1NTE3M1x1RkYwOVx1MzAwMiAqL1xyXG4gICAgYXV0b1N0YXJ0OiBib29sZWFuXHJcbiAgICAvKiogXHU2NjJGXHU0RTBEXHU2NjJGXHU2M0QyXHU0RUY2XHU4MUVBXHU1REYxXHU1NDJGXHU1MkE4XHU3Njg0XHU4RkQ5XHU0RTJBXHU4RkRCXHU3QTBCXHUzMDAyICovXHJcbiAgICBvd25zOiBib29sZWFuXHJcbiAgICAvKiogXHU2M0E3XHU1MjM2XHU1M0YwXHVGRjA4V2ViVUlcdUZGMDlcdThGRDlcdTRFMDBcdTRGQTdcdUZGMUFcdTk3NjJcdTY3N0ZcdTg5ODFcdTc1MjhcdTVCODNcdTUyMjRcdTY1QURcdTMwMENcdTgwRkRcdTRFMERcdTgwRkRcdTYzQTVcdTUxNjVcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTMwMERcdTMwMDIgKi9cclxuICAgIHdlYnVpOiB7XHJcbiAgICAgIC8qKiBcdTYzQTdcdTUyMzZcdTUzRjBcdTU3MzBcdTU3NDBcdTMwMDIgKi9cclxuICAgICAgdXJsOiBzdHJpbmdcclxuICAgICAgLyoqIFx1NjNEMlx1NEVGNlx1NjcwMFx1OEZEMVx1NEUwMFx1NkIyMVx1NURGMlx1NzdFNVx1NzY4NFx1NzY3Qlx1NUY1NVx1N0VEM1x1OEJCQVx1RkYwOFx1NEUwRFx1NTE4RFx1NzUyOFx1OEY2RVx1OEJFMlx1ODlFNlx1NTNEMVx1NzY3Qlx1NUY1NVx1RkYwOVx1MzAwMiAqL1xyXG4gICAgICBsb2dnZWRJbjogYm9vbGVhblxyXG4gICAgICAvKiogXHU3NjdCXHU1RjU1XHU0RTBEXHU0RTBBXHU2NUY2XHU3Njg0XHU0RTAwXHU1M0U1XHU0RUJBXHU4QkREXHUzMDAyICovXHJcbiAgICAgIG1lc3NhZ2U6IHN0cmluZ1xyXG4gICAgICAvKiogXHU3NjdCXHU1RjU1XHU3MkI2XHU2MDAxXHU1MjA2XHU3QzdCXHVGRjFBdW5rbm93biAvIHVuYXV0aG9yaXplZCAvIG11c3QtY2hhbmdlIC8gbG9ja2VkIC8gc3RhbGUgXHU3QjQ5XHUzMDAyICovXHJcbiAgICAgIGNvZGU6IHN0cmluZ1xyXG4gICAgICAvKiogXHU1QkM2XHU3ODAxXHU2NjJGXHU2M0QyXHU0RUY2XHU4MUVBXHU1MkE4XHU3NTFGXHU2MjEwXHU3Njg0XHVGRjA4XHU5NzYyXHU2NzdGXHU1M0VGXHU0RUU1XHU2NjNFXHU3OTNBXHVGRjA5XHUzMDAyICovXHJcbiAgICAgIHBhc3N3b3JkQXV0bzogYm9vbGVhblxyXG4gICAgfVxyXG4gICAgLyoqIFx1NjcwMFx1OEZEMVx1NEUwMFx1NkIyMVx1MzAwQ1x1NjNBNVx1NTE2NVx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1MzAwRFx1NzY4NFx1N0VEM1x1OEJCQVx1MzAwMiAqL1xyXG4gICAgYXR0YWNoOiBBdHRhY2hSZXN1bHRcclxuICB9XHJcbiAgY29uZmlnRmlsZTogc3RyaW5nXHJcbiAgZG93bmxvYWRQYWdlOiBzdHJpbmdcclxuICBsb2dzOiBMb2dFbnRyeVtdXHJcbn1cclxuXHJcbi8qKiBcdTYzQTdcdTUyMzZcdTk3NjJcdTVCRjlcdTU5MTZcdTY2QjRcdTk3MzJcdTc2ODRcdTUyQThcdTRGNUNcdUZGMUFcdThERUZcdTc1MzFcdTVDNDJcdTkwMTBcdTRFMkFcdThGNkNcdTUzRDFcdUZGMENcdTgxRUFcdThFQUJcdTRFMERcdTUwNUFcdTRFMUFcdTUyQTFcdTUyMjRcdTY1QURcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBMdW1hQ29udHJvbCB7XHJcbiAgLyoqIFx1NjNEMlx1NEVGNlx1ODhDNVx1OEY3RFx1NjVGNlx1OEMwM1x1NzUyOFx1RkYxQVx1NTJGRVx1NEU4Nlx1MzAwQ1x1ODFFQVx1NTJBOFx1NTQyRlx1NTJBOFx1MzAwRFx1NUMzMVx1NjI4QSBTbm93THVtYSBcdTYyQzlcdThENzdcdTY3NjVcdUZGMUJyZXNvbHZlIFx1NjVGNlx1ODFFQVx1NTJBOFx1NTQyRlx1NTJBOCAvIFx1ODFFQVx1NTJBOFx1NjNBNVx1NTE2NVx1NURGMlx1NUMzRFx1NTI5Qlx1NTA1QVx1OEZDN1x1MzAwMiAqL1xyXG4gIHN0YXJ0KCk6IFByb21pc2U8dm9pZD5cclxuICAvKiogXHU2M0QyXHU0RUY2XHU1Mzc4XHU4RjdEXHU2NUY2XHU4QzAzXHU3NTI4XHVGRjFBXHU1MDVDXHU2Mzg5XHU4MUVBXHU1REYxXHU1NDJGXHU1MkE4XHU3Njg0IFNub3dMdW1hXHUzMDAyICovXHJcbiAgc3RvcCgpOiB2b2lkXHJcbiAgLyoqIFx1NjJGQ1x1NEUwMFx1NEVGRFx1OTc2Mlx1Njc3Rlx1ODk4MVx1NzY4NFx1NUI4Q1x1NjU3NFx1NzJCNlx1NjAwMVx1MzAwMiAqL1xyXG4gIHN0YXR1cygpOiBQYW5lbFN0YXR1c1xyXG4gIC8qKiBcdThCRkJcdTVGNTNcdTUyNERcdTkxNERcdTdGNkVcdUZGMDhcdTk3NjJcdTY3N0YgR0VUIC9jb25maWdcdUZGMDlcdTMwMDIgKi9cclxuICBjb25maWcoKTogeyBvazogdHJ1ZTsgY29uZmlnOiBMdW1hQ29uZmlnOyBjb25maWdGaWxlOiBzdHJpbmcgfVxyXG4gIC8qKiBcdTU0MDhcdTVFNzZcdTVFNzZcdTRGRERcdTVCNThcdTk3NjJcdTY3N0ZcdTYzRDBcdTRFQTRcdTc2ODRcdTkxNERcdTdGNkVcdUZGMDhcdTk3NjJcdTY3N0YgUE9TVCAvY29uZmlnXHVGRjA5XHUzMDAyICovXHJcbiAgc2F2ZShwYXRjaDogdW5rbm93bik6IHsgb2s6IHRydWU7IGNvbmZpZzogTHVtYUNvbmZpZzsgc3RhdHVzOiBQYW5lbFN0YXR1cyB9XHJcbiAgLyoqIFx1NTNENlx1NjcwMFx1OEZEMVx1NjVFNVx1NUZEN1x1RkYwOFx1OTc2Mlx1Njc3RiBHRVQgL2xvZ3NcdUZGMDlcdTMwMDIgKi9cclxuICBsb2dzKGxpbWl0PzogbnVtYmVyKTogeyBvazogdHJ1ZTsgbG9nczogTG9nRW50cnlbXSB9XHJcbiAgLyoqIFx1NTcyOFx1N0NGQlx1N0VERlx1NjU4N1x1NEVGNlx1N0JBMVx1NzQwNlx1NTY2OFx1OTFDQ1x1NjI1M1x1NUYwMFx1NjVFNVx1NUZEN1x1NjU4N1x1NEVGNlx1NTkzOVx1RkYwOFx1OTc2Mlx1Njc3Rlx1MzAwQ1x1NjI1M1x1NUYwMFx1NjVFNVx1NUZEN1x1NjU4N1x1NEVGNlx1NTkzOVx1MzAwRFx1NjMwOVx1OTRBRVx1RkYwOVx1MzAwMiAqL1xyXG4gIG9wZW5Mb2dzRGlyKCk6IFByb21pc2U8eyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nIH0+XHJcbiAgLyoqIFx1NkUwNVx1N0E3QVx1NjNEMlx1NEVGNlx1NjU3MFx1NjM2RVx1RkYwOFx1OTE0RFx1N0Y2RSArIFx1NjVFNVx1NUZENyArIFx1NEYxQVx1OEJERFx1N0YxM1x1NUI1OFx1RkYwOVx1RkYwQ1x1OTc2Mlx1Njc3Rlx1MzAwQ1x1OEMwM1x1OEJENVx1MzAwRFx1NjMwOVx1OTRBRVx1NzUyOFx1MzAwMiAqL1xyXG4gIHJlc2V0KCk6IHsgb2s6IHRydWU7IGNvbmZpZzogTHVtYUNvbmZpZzsgc3RhdHVzOiBQYW5lbFN0YXR1cyB9XHJcbiAgLyoqIFx1NjgyMVx1OUE4Q1x1NjdEMFx1NEUyQVx1NzZFRVx1NUY1NVx1NjYyRlx1NEUwRFx1NjYyRlx1ODBGRFx1NzUyOFx1NzY4NCBTbm93THVtYVx1RkYwOFx1OTc2Mlx1Njc3Rlx1OEY5M1x1NTE2NVx1Njg0Nlx1OEZCOVx1NEUwQVx1NzY4NFx1NTM3M1x1NjVGNlx1NjhDMFx1NjdFNVx1RkYwQ1x1NEUwRFx1NTJBOFx1NURGMlx1NEZERFx1NUI1OFx1NzY4NFx1OTE0RFx1N0Y2RVx1RkYwOVx1MzAwMiAqL1xyXG4gIGNoZWNrRGlyKGRpcjogc3RyaW5nKTogeyBvazogdHJ1ZTsgaW5zdGFsbGVkOiBib29sZWFuOyByZWFzb246IHN0cmluZzsgdmVyc2lvbjogc3RyaW5nIH1cclxuICAvKiogXHU1NDJGXHU1MkE4IFNub3dMdW1hXHVGRjA4XHU5NzYyXHU2NzdGXHUzMDBDXHU1NDJGXHU1MkE4IFNub3dMdW1hXHUzMDBEXHU2MzA5XHU5NEFFXHVGRjA5XHUzMDAyICovXHJcbiAgc25vd2x1bWFTdGFydCgpOiBQcm9taXNlPHsgb2s6IGJvb2xlYW47IG1lc3NhZ2U6IHN0cmluZyB9PlxyXG4gIC8qKiBcdTUzRUFcdTdFRDlcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTZDRThcdTUxNjUgaG9va1x1RkYwOFx1OTc2Mlx1Njc3Rlx1MzAwQ1x1NjNBNVx1NTE2NVx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1MzAwRFx1NjMwOVx1OTRBRVx1RkYwOVx1MzAwMlx1NEYyMCBwaWQgXHU2NUY2XHU1M0VBXHU2Q0U4XHU1MTY1XHU4RkQ5XHU0RTAwXHU0RTJBXHU4RkRCXHU3QTBCXHUzMDAyICovXHJcbiAgc25vd2x1bWFBdHRhY2gocGlkPzogbnVtYmVyKTogUHJvbWlzZTx7IG9rOiBib29sZWFuOyBtZXNzYWdlOiBzdHJpbmcgfT5cclxuICAvKiogXHU2NEE0XHU5NTAwXHU2Q0U4XHU1MTY1XHUzMDAyICovXHJcbiAgc25vd2x1bWFVbmxvYWQocGlkPzogbnVtYmVyKTogUHJvbWlzZTx7IG9rOiBib29sZWFuOyBtZXNzYWdlOiBzdHJpbmcgfT5cclxuICAvKiogXHU4QkZCIFFRIFx1OEZEQlx1N0EwQlx1NTIxN1x1ODg2OFx1RkYwOFx1OTc2Mlx1Njc3Rlx1MzAwQ1x1NzcwQlx1NzcwQlx1NjcwOVx1NTRFQVx1NEU5QiBRUSBcdThGREJcdTdBMEJcdTMwMERcdUZGMDlcdTMwMDIgKi9cclxuICBzbm93bHVtYVByb2Nlc3NlcygpOiBQcm9taXNlPHsgb2s6IGJvb2xlYW47IG1lc3NhZ2U/OiBzdHJpbmc7IGxpc3Q6IFNub3dMdW1hUHJvY2Vzc1tdIH0+XHJcbiAgLyoqIFx1OEJBOVx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1N0VEOVx1N0JBMVx1NzQwNlx1NTQ1OFx1NTNEMVx1NEUwMFx1Njc2MVx1ODFFQVx1NkQ0Qlx1NkQ4OFx1NjA2Rlx1RkYwOFx1NTQxMVx1NUJGQ1x1N0IyQyA1IFx1NkI2NVx1RkYwOVx1MzAwMiAqL1xyXG4gIHNub3dsdW1hVGVzdFNlbmQoKTogUHJvbWlzZTx7IG9rOiBib29sZWFuOyBtZXNzYWdlOiBzdHJpbmcgfT5cclxuICAvKiogXHU5MUNEXHU3RjZFIFNub3dMdW1hIFx1NjNBN1x1NTIzNlx1NTNGMFx1NUJDNlx1NzgwMVx1RkYwOFx1NEU0Qlx1NTI0RFx1NjI0Qlx1NTJBOFx1OEJCRVx1OEZDN1x1NUJDNlx1NzgwMVx1MzAwMVx1NjNEMlx1NEVGNlx1NzY3Qlx1NEUwRFx1NEUwQVx1NjVGNlx1NzUyOFx1RkYwOVx1MzAwMiAqL1xyXG4gIHNub3dsdW1hUmVzZXRQYXNzd29yZCgpOiBQcm9taXNlPHsgb2s6IGJvb2xlYW47IG1lc3NhZ2U6IHN0cmluZyB9PlxyXG4gIC8qKiBcdTczQjBcdTU3MjhcdTVCNThcdTc2ODRcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQzZcdTc4MDFcdUZGMDhcdTk3NjJcdTY3N0ZcdTMwMENcdTY2M0VcdTc5M0FcdTVCQzZcdTc4MDFcdTMwMERcdUZGMENcdTUzRUFcdTU3MjhcdTY3MkNcdTY3M0FcdTk3NjJcdTY3N0ZcdTkxQ0NcdTc3MEJcdUZGMDlcdTMwMDIgKi9cclxuICBzbm93bHVtYVBhc3N3b3JkKCk6IHsgb2s6IHRydWU7IHBhc3N3b3JkOiBzdHJpbmc7IGF1dG86IGJvb2xlYW4gfVxyXG4gIC8qKiBcdTczQjBcdThCRkIgT25lQm90IFx1N0Y1MVx1NTE3M1x1NTczMFx1NTc0MFx1RkYwOFx1NTZERVx1ODg2NVx1NkJDRlx1NkIyMVx1OTBGRFx1NTNENlx1NjcwMFx1NjVCMFx1OTE0RFx1N0Y2RVx1RkYwQ1x1NjUzOVx1N0FFRlx1NTNFM1x1NTQwRVx1NEUwQlx1NEUwMFx1OEY2RVx1ODFFQVx1NTJBOFx1NzUxRlx1NjU0OFx1RkYwOVx1MzAwMiAqL1xyXG4gIGVuZHBvaW50KCk6IERldGVjdGVkRW5kcG9pbnRcclxufVxyXG5cclxuLyoqIFx1ODFFQVx1NTJBOFx1NjNBNVx1NTE2NVx1NzY4NFx1OTFDRFx1OEJENVx1N0E5N1x1NTNFM1x1NEUwRVx1OTVGNFx1OTY5NFx1RkYwOFx1NkJFQlx1NzlEMlx1RkYwOVx1RkYxQVFRIFx1NzY3Qlx1NUY1NVx1NjE2Mlx1NjVGNlx1NTkxQVx1N0I0OVx1NEUwMFx1NEYxQVx1NTEzRlx1RkYwQ1x1OEQ4NVx1NjVGNlx1NUMzMVx1NjUzRVx1NUYwM1x1MzAwMiAqL1xyXG5jb25zdCBBVVRPX0FUVEFDSF9XSU5ET1cgPSA2MDAwMFxyXG5jb25zdCBBVVRPX0FUVEFDSF9JTlRFUlZBTCA9IDEwMDAwXHJcblxyXG4vKiogXHU2QkNGXHU0RTJBXHU1QjU3XHU2QkI1XHU1NzI4XHU2NUU1XHU1RkQ3XHU5MUNDXHU3Njg0XHU1QzU1XHU3OTNBXHU1NDBEXHVGRjFBXHU5NTJFXHU2NjJGXHU2MkNEXHU1RTczXHU1NDBFXHU3Njg0XHU4REVGXHU1Rjg0XHVGRjBDXHU1MDNDXHU2NjJGXHU3RUQ5XHU0RTNCXHU0RUJBXHU3NzBCXHU3Njg0XHU1NDBEXHU1QjU3XHUzMDAyICovXHJcbmNvbnN0IENPTkZJR19MQUJFTFM6IFJlY29yZDxzdHJpbmcsIHN0cmluZz4gPSB7XHJcbiAgYm90UVE6ICdcdTUyQTlcdTYyNEIgUVEgXHU1M0Y3JyxcclxuICB1c2VyUVE6ICdcdTdCQTFcdTc0MDZcdTU0NTggUVEgXHU1M0Y3JyxcclxuICBhdXRvQXR0YWNoOiAnXHU4MUVBXHU1MkE4XHU2M0E1XHU1MTY1JyxcclxuICAnc25vd2x1bWEuZGlyJzogJ1Nub3dMdW1hIFx1NzZFRVx1NUY1NScsXHJcbiAgJ3Nub3dsdW1hLmF1dG9TdGFydCc6ICdcdTgxRUFcdTUyQThcdTU0MkZcdTUyQTgnLFxyXG4gICdzbm93bHVtYS53ZWJ1aVBvcnQnOiAnXHU2M0E3XHU1MjM2XHU1M0YwXHU3QUVGXHU1M0UzJyxcclxuICAnc25vd2x1bWEud2VidWlQYXNzd29yZCc6ICdcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQzZcdTc4MDEnLFxyXG4gICdzbm93bHVtYS5wYXNzd29yZEF1dG8nOiAnXHU1QkM2XHU3ODAxXHU4MUVBXHU1MkE4XHU3NTFGXHU2MjEwXHU2ODA3XHU4QkIwJyxcclxufVxyXG5cclxuLyoqIFx1OTE0RFx1N0Y2RVx1NTAzQ1x1NTcyOFx1NjVFNVx1NUZEN1x1OTFDQ1x1NzY4NFx1NUY2Mlx1NjAwMVx1RkYwOFx1NTM5Rlx1NTlDQlx1N0M3Qlx1NTc4Qlx1NTM3M1x1NTNFRlx1RkYwQ1x1NkJENFx1OEY4M1x1NzUyOFx1NEUyNVx1NjgzQ1x1NzZGOFx1N0I0OVx1RkYwOVx1MzAwMiAqL1xyXG50eXBlIENvbmZpZ1ZhbHVlID0gc3RyaW5nIHwgbnVtYmVyIHwgYm9vbGVhblxyXG5cclxuLyoqXHJcbiAqIFx1NjI4QVx1OTE0RFx1N0Y2RVx1NjJDRFx1NUU3M1x1NjIxMFx1MzAwQ1x1NUI1N1x1NkJCNVx1OERFRlx1NUY4NCBcdTIxOTIgXHU1MDNDXHUzMDBEXHVGRjBDXHU2NUI5XHU0RkJGXHU5MDEwXHU5ODc5XHU2QkQ0XHU4RjgzXHUzMDAyXHJcbiAqIEBwYXJhbSBjZmcgXHU1QjhDXHU2NTc0XHU5MTREXHU3RjZFXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NUI1N1x1NkJCNVx1OERFRlx1NUY4NFx1NEUwRVx1NUJGOVx1NUU5NFx1NzY4NFx1NTM5Rlx1NTlDQlx1NTAzQ1x1MzAwMlxyXG4gKi9cclxuZnVuY3Rpb24gZmxhdHRlbkNvbmZpZyhjZmc6IEx1bWFDb25maWcpOiBBcnJheTxbc3RyaW5nLCBDb25maWdWYWx1ZV0+IHtcclxuICByZXR1cm4gW1xyXG4gICAgWydib3RRUScsIGNmZy5ib3RRUV0sXHJcbiAgICBbJ3VzZXJRUScsIGNmZy51c2VyUVFdLFxyXG4gICAgWydhdXRvQXR0YWNoJywgY2ZnLmF1dG9BdHRhY2hdLFxyXG4gICAgWydzbm93bHVtYS5kaXInLCBjZmcuc25vd2x1bWEuZGlyXSxcclxuICAgIFsnc25vd2x1bWEuYXV0b1N0YXJ0JywgY2ZnLnNub3dsdW1hLmF1dG9TdGFydF0sXHJcbiAgICBbJ3Nub3dsdW1hLndlYnVpUG9ydCcsIGNmZy5zbm93bHVtYS53ZWJ1aVBvcnRdLFxyXG4gICAgWydzbm93bHVtYS53ZWJ1aVBhc3N3b3JkJywgY2ZnLnNub3dsdW1hLndlYnVpUGFzc3dvcmRdLFxyXG4gICAgWydzbm93bHVtYS5wYXNzd29yZEF1dG8nLCBjZmcuc25vd2x1bWEucGFzc3dvcmRBdXRvXSxcclxuICBdXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTYyOEFcdTkxNERcdTdGNkVcdTUwM0NcdThGNkNcdTYyMTBcdTY1RTVcdTVGRDdcdTkxQ0NcdTU5N0RcdThCRkJcdTc2ODRcdTY1ODdcdTY3MkNcdUZGMUFcdTdBN0FcdTRFMzJcdTY2M0VcdTc5M0EgKFx1N0E3QSlcdUZGMENcdTVCNTdcdTdCMjZcdTRFMzJcdTVFMjZcdTVGMTVcdTUzRjdcdTMwMDJcclxuICogQHBhcmFtIHZhbHVlIFx1OTE0RFx1N0Y2RVx1NTAzQ1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTVDNTVcdTc5M0FcdTY1ODdcdTY3MkNcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIGZvcm1hdENvbmZpZ1ZhbHVlKHZhbHVlOiBDb25maWdWYWx1ZSB8IHVuZGVmaW5lZCk6IHN0cmluZyB7XHJcbiAgaWYgKHZhbHVlID09PSB1bmRlZmluZWQpIHJldHVybiAnKFx1NjVFMCknXHJcbiAgaWYgKHR5cGVvZiB2YWx1ZSA9PT0gJ3N0cmluZycpIHJldHVybiB2YWx1ZSA/IEpTT04uc3RyaW5naWZ5KHZhbHVlKSA6ICcoXHU3QTdBKSdcclxuICByZXR1cm4gU3RyaW5nKHZhbHVlKVxyXG59XHJcblxyXG4vKipcclxuICogXHU3NTFGXHU2MjEwXHU5MTREXHU3RjZFXHU1M0Q4XHU2NkY0XHU4QkY0XHU2NjBFXHVGRjFBXHU1M0VBXHU1MjE3XHU1MUZBXHU1MjREXHU1NDBFXHU0RTBEXHU1NDBDXHU3Njg0XHU1QjU3XHU2QkI1XHVGRjBDXHU1RTc2XHU1RTI2XHU0RTBBXHU2NUU3XHU1MDNDXHU1NDhDXHU2NUIwXHU1MDNDXHUzMDAyXHJcbiAqIFx1NjNBN1x1NTIzNlx1NTNGMFx1NUJDNlx1NzgwMVx1NEUwRFx1NjI1M1x1NTM3MFx1NjYwRVx1NjU4N1x1RkYwOFx1NjVCMFx1NjVFN1x1NTAzQ1x1OTBGRFx1NEUwRFx1NTFGQVx1NzNCMFx1RkYwOVx1RkYwQ1x1NTNFQVx1OEJGNFx1NUI4M1x1NjcwOVx1NkNBMVx1NjcwOVx1ODhBQlx1NjUzOVx1NTJBOFx1MzAwMlxyXG4gKiBAcGFyYW0gYmVmb3JlIFx1NEZERFx1NUI1OFx1NTI0RFx1NzY4NFx1OTE0RFx1N0Y2RVx1MzAwMlxyXG4gKiBAcGFyYW0gYWZ0ZXIgXHU0RkREXHU1QjU4XHU1NDBFXHU3Njg0XHU5MTREXHU3RjZFXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NUY2Mlx1NTk4MiBgXHU1MkE5XHU2MjRCIFFRIFx1NTNGNzogXCIxMTFcIiBcdTIxOTIgXCIyMjJcIlx1RkYxQlx1NjNBN1x1NTIzNlx1NTNGMFx1N0FFRlx1NTNFMzogNTA5OSBcdTIxOTIgNjAwMGBcdUZGMUJcdTY1RTBcdTUzRDhcdTUzMTZcdTY1RjZcdThGRDRcdTU2REVcdTdBN0FcdTRFMzJcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIGRlc2NyaWJlQ29uZmlnQ2hhbmdlcyhiZWZvcmU6IEx1bWFDb25maWcsIGFmdGVyOiBMdW1hQ29uZmlnKTogc3RyaW5nIHtcclxuICBjb25zdCBwcmV2ID0gbmV3IE1hcChmbGF0dGVuQ29uZmlnKGJlZm9yZSkpXHJcbiAgY29uc3QgcGFydHM6IHN0cmluZ1tdID0gW11cclxuICBmb3IgKGNvbnN0IFtrZXksIHZhbHVlXSBvZiBmbGF0dGVuQ29uZmlnKGFmdGVyKSkge1xyXG4gICAgY29uc3Qgb2xkVmFsdWUgPSBwcmV2LmdldChrZXkpXHJcbiAgICBpZiAob2xkVmFsdWUgPT09IHZhbHVlKSBjb250aW51ZVxyXG4gICAgY29uc3QgbGFiZWwgPSBDT05GSUdfTEFCRUxTW2tleV0gPz8ga2V5XHJcbiAgICBpZiAoa2V5ID09PSAnc25vd2x1bWEud2VidWlQYXNzd29yZCcpIHtcclxuICAgICAgcGFydHMucHVzaChgJHtsYWJlbH06IChcdTVERjJcdTY1MzlcdTUyQThcdUZGMENcdTRFMERcdTYyNTNcdTUzNzApYClcclxuICAgICAgY29udGludWVcclxuICAgIH1cclxuICAgIHBhcnRzLnB1c2goYCR7bGFiZWx9OiAke2Zvcm1hdENvbmZpZ1ZhbHVlKG9sZFZhbHVlKX0gXHUyMTkyICR7Zm9ybWF0Q29uZmlnVmFsdWUodmFsdWUpfWApXHJcbiAgfVxyXG4gIHJldHVybiBwYXJ0cy5qb2luKCdcdUZGMUInKVxyXG59XHJcblxyXG4vKipcclxuICogXHU1MjFCXHU1RUZBXHU2M0E3XHU1MjM2XHU5NzYyXHUzMDAyXHJcbiAqIEBwYXJhbSBsb2dnZXIgXHU2M0QyXHU0RUY2XHU2NUU1XHU1RkQ3XHU1NjY4XHVGRjA4XHU1MTg1XHU5MEU4XHU2MzA5XHU1MzNBXHU1N0RGXHU1M0Q2IGNvcmUgLyBzbm93bHVtYSBcdTRFMjRcdTRFMkFcdTUxRkFcdTUzRTNcdUZGMDlcdTMwMDJcclxuICogQHJldHVybnMgXHU2M0E3XHU1MjM2XHU5NzYyXHU1QjlFXHU0RjhCXHVGRjBDXHU3MkI2XHU2MDAxXHU1MTY4XHU5MEU4XHU1QzAxXHU4OEM1XHU1NzI4XHU5NUVEXHU1MzA1XHU5MUNDXHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gY3JlYXRlQ29udHJvbChsb2dnZXI6IExvZ2dlcik6IEx1bWFDb250cm9sIHtcclxuICBjb25zdCBsb2cgPSBsb2dnZXIuY2hpbGQoJ2NvcmUnKVxyXG5cclxuICBsZXQgY2ZnOiBMdW1hQ29uZmlnID0gbG9hZENvbmZpZygpXHJcbiAgLyoqIFx1N0YxM1x1NUI1OFx1NEUwQVx1NEUwMFx1NkIyMVx1NjNBMlx1NkQ0Qlx1NTIzMFx1NzY4NFx1MzAwQ1Nub3dMdW1hIFx1NTcyOFx1OEZEMFx1ODg0Q1x1MzAwRFx1RkYwOFx1OTc2Mlx1Njc3Rlx1NzJCNlx1NjAwMVx1NjYyRlx1NTQwQ1x1NkI2NVx1NjJGQ1x1NzY4NFx1RkYwQ1x1NjNBMlx1NkQ0Qlx1NTcyOFx1NTQwRVx1NTNGMFx1NTIzN1x1NjVCMFx1RkYwOVx1MzAwMiAqL1xyXG4gIGxldCBzbm93bHVtYVJ1bm5pbmcgPSBmYWxzZVxyXG4gIC8qKiBcdTZCNjNcdTU3MjhcdTYzQTJcdTZENEJcdTRFMkRcdUZGMUFcdTU0MENcdTY1RjZcdTY3NjVcdTUxRTBcdTRFMkEgL3N0YXR1cyBcdTUzRUFcdTYzQTJcdTRFMDBcdTZCMjFcdTMwMDIgKi9cclxuICBsZXQgcHJvYmluZ1Nub3dMdW1hID0gZmFsc2VcclxuXHJcbiAgLyoqXHJcbiAgICogXHU3NjdCXHU4QkIwXHU1RjUzXHU1MjREXHU5MTREXHU3RjZFXHU5MUNDXHU3Njg0XHU2MjQwXHU2NzA5XHU2NTRGXHU2MTFGXHU1MDNDXHVGRjA4XHU2M0E3XHU1MjM2XHU1M0YwXHU1QkM2XHU3ODAxXHVGRjA5XHVGRjBDXHU0RkREXHU4QkMxXHU2NUU1XHU1RkQ3XHU5MUNDXHU1MUZBXHU3M0IwXHU1QzMxXHU4OEFCXHU2MkI5XHU2Mzg5XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gc3luY1NlY3JldHMoKTogdm9pZCB7XHJcbiAgICByZWdpc3RlclNlY3JldChjZmcuc25vd2x1bWEud2VidWlQYXNzd29yZClcclxuICB9XHJcblxyXG4gIHN5bmNTZWNyZXRzKClcclxuXHJcbiAgLyoqXHJcbiAgICogXHU0RUNFIFNub3dMdW1hIFx1NzY4NFx1OTE0RFx1N0Y2RVx1OTFDQ1x1OEJGQiBPbmVCb3QgXHU1NzMwXHU1NzQwXHVGRjA4XHU1M0VBXHU3QkExXHU4QkZCXHVGRjBDXHU0RTBEXHU4RkRFXHU2M0E1XHVGRjA5XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2OEMwXHU2RDRCXHU3RUQzXHU2NzlDXHVGRjFCXHU2Q0ExXHU1ODZCXHU3NkVFXHU1RjU1XHU2NUY2IGZvdW5kPWZhbHNlXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gc25vd2x1bWFFbmRwb2ludCgpOiBEZXRlY3RlZEVuZHBvaW50IHtcclxuICAgIGlmICghY2ZnLnNub3dsdW1hLmRpcikgcmV0dXJuIHsgaHR0cFVybDogJycsIHdzVXJsOiAnJywgaHR0cFRva2VuOiAnJywgd3NUb2tlbjogJycsIGZvdW5kOiBmYWxzZSB9XHJcbiAgICByZXR1cm4gcmVhZE9uZUJvdEVuZHBvaW50KGNmZy5zbm93bHVtYS5kaXIsIGNmZy5ib3RRUSlcclxuICB9XHJcblxyXG4gIGNvbnN0IHNub3dsdW1hOiBTbm93THVtYU1hbmFnZXIgPSBjcmVhdGVTbm93THVtYU1hbmFnZXIoe1xyXG4gICAgZGlyOiAoKSA9PiBjZmcuc25vd2x1bWEuZGlyLFxyXG4gICAgcG9ydDogKCkgPT4gY2ZnLnNub3dsdW1hLndlYnVpUG9ydCxcclxuICAgIHBhc3N3b3JkOiAoKSA9PiBjZmcuc25vd2x1bWEud2VidWlQYXNzd29yZCxcclxuICAgIGJvdFFROiAoKSA9PiBjZmcuYm90UVEsXHJcbiAgICBlbmRwb2ludDogKCkgPT4gc25vd2x1bWFFbmRwb2ludCgpLFxyXG4gICAgLy8gXHU2M0E3XHU1MjM2XHU1M0YwXHU1QkM2XHU3ODAxXHU3NTMxXHU2M0QyXHU0RUY2XHU4MUVBXHU1MkE4XHU3NTFGXHU2MjEwXHU1RTc2XHU0RkREXHU1QjU4XHVGRjBDXHU0RTNCXHU0RUJBXHU0RTBEXHU3NTI4XHU3QkExXHJcbiAgICBzYXZlUGFzc3dvcmQ6IChwdzogc3RyaW5nLCBhdXRvOiBib29sZWFuKTogdm9pZCA9PiB7XHJcbiAgICAgIGNmZyA9IHNhdmVDb25maWcoeyAuLi5jZmcsIHNub3dsdW1hOiB7IC4uLmNmZy5zbm93bHVtYSwgd2VidWlQYXNzd29yZDogcHcsIHBhc3N3b3JkQXV0bzogYXV0byB9IH0pXHJcbiAgICAgIHN5bmNTZWNyZXRzKClcclxuICAgIH0sXHJcbiAgICBsb2c6IGxvZ2dlci5jaGlsZCgnc25vd2x1bWEnKSxcclxuICB9KVxyXG5cclxuICAvKipcclxuICAgKiBcdTU0MEVcdTUzRjBcdTUyMzdcdTY1QjBcdTMwMENTbm93THVtYSBcdTU3MjhcdThGRDBcdTg4NENcdTMwMERcdTc2ODRcdTdGMTNcdTVCNThcdUZGMDgvc3RhdHVzIFx1NkJDRiAyIFx1NzlEMlx1NEYxQVx1OEMwM1x1NEUwMFx1NkIyMVx1RkYwQ1x1OEZEOVx1OTFDQ1x1NEUwRFx1OTYzQlx1NTg1RVx1NUI4M1x1RkYwOVx1MzAwMlxyXG4gICAqIFx1OTg3QVx1NEZCRlx1OEJBOVx1MzAwQ1FRIFx1NURGMlx1NjNBNVx1NTE2NVx1MzAwRFx1OERERlx1NEUwQVx1NzcxRlx1NUI5RVx1NzJCNlx1NjAwMVx1RkYxQVNub3dMdW1hIFx1NTA1Q1x1NEU4Nlx1MzAwMVFRIFx1NTE3M1x1NEU4Nlx1OTBGRFx1N0I5N1x1NjcyQVx1NjNBNVx1NTE2NVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NTIzN1x1NjVCMFx1NTQwRVx1NzY4NFx1N0VEM1x1Njc5Q1x1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIHJlZnJlc2hTbm93THVtYVJ1bm5pbmcoKTogUHJvbWlzZTxib29sZWFuPiB7XHJcbiAgICBpZiAocHJvYmluZ1Nub3dMdW1hKSByZXR1cm4gc25vd2x1bWFSdW5uaW5nXHJcbiAgICBwcm9iaW5nU25vd0x1bWEgPSB0cnVlXHJcbiAgICB0cnkge1xyXG4gICAgICAvLyBcdTYzRDJcdTRFRjZcdTY1NzBcdTYzNkVcdTg4QUJcdTZFMDVcdThGQzdcdTMwMDFTbm93THVtYSBcdThGRDhcdTc1NTlcdTc3NDBcdTY1RTdcdTUxRURcdTYzNkVcdTY1RjZcdUZGMENcdTUxNDhcdTYyOEFcdTU5MzFcdTY1NDhcdTc2ODRcdTVCQzZcdTc4MDFcdTgxRUFcdTYxMDhcdTYzODlcdUZGMENcdTU0MjZcdTUyMTlcdTRGMUFcdTRFMDBcdTc2RjRcdTc2N0JcdTVGNTVcdTRFMERcdTRFMEFcclxuICAgICAgaWYgKGNmZy5zbm93bHVtYS5kaXIpIGF3YWl0IHNub3dsdW1hLmhlYWxNaXNzaW5nUGFzc3dvcmQoKVxyXG4gICAgICBzbm93bHVtYVJ1bm5pbmcgPSBhd2FpdCBzbm93bHVtYS5ydW5uaW5nKClcclxuICAgIH0gY2F0Y2gge1xyXG4gICAgICBzbm93bHVtYVJ1bm5pbmcgPSBmYWxzZVxyXG4gICAgfSBmaW5hbGx5IHtcclxuICAgICAgcHJvYmluZ1Nub3dMdW1hID0gZmFsc2VcclxuICAgIH1cclxuICAgIHRyeSB7XHJcbiAgICAgIGF3YWl0IHNub3dsdW1hLnJlY29uY2lsZUF0dGFjaChzbm93bHVtYVJ1bm5pbmcpXHJcbiAgICB9IGNhdGNoIHtcclxuICAgICAgLy8gXHU1QkY5XHU4RDI2XHU1OTMxXHU4RDI1XHU0RTBEXHU1RjcxXHU1NENEXHU3MkI2XHU2MDAxXHU2NzJDXHU4RUFCXHVGRjBDXHU0RTBCXHU0RTAwXHU4RjZFXHU1MThEXHU1QkY5XHJcbiAgICB9XHJcbiAgICByZXR1cm4gc25vd2x1bWFSdW5uaW5nXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTYzRDJcdTRFRjZcdTg4QzVcdThGN0RcdTY1RjZcdTU5ODJcdTY3OUNcdTUyRkVcdTRFODZcdTMwMENcdTgxRUFcdTUyQThcdTU0MkZcdTUyQThcdTMwMERcdUZGMUFcdTYyOEEgU25vd0x1bWEgXHU2MkM5XHU4RDc3XHU2NzY1XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICovXHJcbiAgYXN5bmMgZnVuY3Rpb24gYXV0b1N0YXJ0U25vd0x1bWEoKTogUHJvbWlzZTx2b2lkPiB7XHJcbiAgICBjb25zdCBpbnN0ID0gZGV0ZWN0SW5zdGFsbChjZmcuc25vd2x1bWEuZGlyKVxyXG4gICAgaWYgKCFpbnN0Lmluc3RhbGxlZCkge1xyXG4gICAgICBsb2cuaW5mbyhgXHU2Q0ExXHU4MUVBXHU1MkE4XHU1NDJGXHU1MkE4IFNub3dMdW1hXHVGRjFBJHtpbnN0LnJlYXNvbn1gKVxyXG4gICAgICByZXR1cm5cclxuICAgIH1cclxuICAgIGlmIChhd2FpdCBzbm93bHVtYS5ydW5uaW5nKCkpIHtcclxuICAgICAgc25vd2x1bWFSdW5uaW5nID0gdHJ1ZVxyXG4gICAgICBsb2cuaW5mbygnU25vd0x1bWEgXHU1REYyXHU3RUNGXHU1NzI4XHU4RkQwXHU4ODRDJylcclxuICAgICAgcmV0dXJuXHJcbiAgICB9XHJcbiAgICBjb25zdCByZXN1bHQgPSBhd2FpdCBzbm93bHVtYS5zdGFydCgpXHJcbiAgICBzbm93bHVtYVJ1bm5pbmcgPSByZXN1bHQub2tcclxuICAgIGxvZy5pbmZvKGBcdTgxRUFcdTUyQThcdTU0MkZcdTUyQTggU25vd0x1bWFcdUZGMUEke3Jlc3VsdC5tZXNzYWdlfWApXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTYzRDJcdTRFRjZcdTg4QzVcdThGN0RcdTY1RjZcdTU5ODJcdTY3OUNcdTUyRkVcdTRFODZcdTMwMENcdTgxRUFcdTUyQThcdTYzQTVcdTUxNjVcdTMwMERcdUZGMUFcdTYzMDlcdTVERjJcdTRGRERcdTVCNThcdTc2ODRcdTUyQTlcdTYyNEJcdTUzRjdcdTZDRThcdTUxNjVcdUZGMENcdTk2NTBcdTY1RjZcdTkxQ0RcdThCRDVcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICAgKi9cclxuICBhc3luYyBmdW5jdGlvbiBhdXRvQXR0YWNoQm90KCk6IFByb21pc2U8dm9pZD4ge1xyXG4gICAgaWYgKCFjZmcuYm90UVEpIHtcclxuICAgICAgbG9nLmluZm8oJ1x1NkNBMVx1ODFFQVx1NTJBOFx1NjNBNVx1NTE2NVx1RkYxQVx1OEZEOFx1NkNBMVx1NTg2Qlx1NTJBOVx1NjI0QiBRUSBcdTUzRjcnKVxyXG4gICAgICByZXR1cm5cclxuICAgIH1cclxuICAgIGlmICghKGF3YWl0IHNub3dsdW1hLnJ1bm5pbmcoKSkpIHtcclxuICAgICAgbG9nLmluZm8oJ1x1NkNBMVx1ODFFQVx1NTJBOFx1NjNBNVx1NTE2NVx1RkYxQVNub3dMdW1hIFx1NkNBMVx1NTcyOFx1OEZEMFx1ODg0QycpXHJcbiAgICAgIHJldHVyblxyXG4gICAgfVxyXG4gICAgY29uc3QgZGVhZGxpbmUgPSBEYXRlLm5vdygpICsgQVVUT19BVFRBQ0hfV0lORE9XXHJcbiAgICBmb3IgKDs7KSB7XHJcbiAgICAgIGNvbnN0IHJlc3VsdCA9IGF3YWl0IHNub3dsdW1hLmF0dGFjaEJvdCgpXHJcbiAgICAgIGlmIChyZXN1bHQub2spIHJldHVyblxyXG4gICAgICBpZiAoRGF0ZS5ub3coKSA+PSBkZWFkbGluZSkgcmV0dXJuXHJcbiAgICAgIGF3YWl0IG5ldyBQcm9taXNlKChyZXNvbHZlKSA9PiBzZXRUaW1lb3V0KHJlc29sdmUsIEFVVE9fQVRUQUNIX0lOVEVSVkFMKSlcclxuICAgIH1cclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NjJGQ1x1NEUwMFx1NEVGRFx1OTc2Mlx1Njc3Rlx1ODk4MVx1NzY4NFx1NUI4Q1x1NjU3NFx1NzJCNlx1NjAwMVx1RkYwOFx1OTc2Mlx1Njc3Rlx1NkJDRiAyIFx1NzlEMlx1OEY2RVx1OEJFMlx1NEUwMFx1NkIyMVx1RkYwOVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NzJCNlx1NjAwMVx1NUJGOVx1OEM2MVx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIHN0YXR1cygpOiBQYW5lbFN0YXR1cyB7XHJcbiAgICBjb25zdCBpbnN0OiBJbnN0YWxsSW5mbyA9IGRldGVjdEluc3RhbGwoY2ZnLnNub3dsdW1hLmRpcilcclxuICAgIGNvbnN0IGF1dG8gPSBzbm93bHVtYUVuZHBvaW50KClcclxuICAgIGNvbnN0IHdlYnVpU3RhdGUgPSBzbm93bHVtYS5sb2dpblN0YXRlKClcclxuICAgIC8vIFx1NTNFQVx1NTcyOFx1NTQwRVx1NTNGMFx1NjNBMlx1MzAwQ1Nub3dMdW1hIFx1NTcyOFx1NEUwRFx1NTcyOFx1OEREMVx1MzAwRFx1RkYxQlx1NzY3Qlx1NUY1NVx1NjYyRlx1NjBGMFx1NjAyN1x1NzY4NFx1RkYwQ1x1OEY2RVx1OEJFMlx1N0VERFx1NEUwRFx1ODlFNlx1NTNEMSAvYXBpL2xvZ2luXHJcbiAgICB2b2lkIHJlZnJlc2hTbm93THVtYVJ1bm5pbmcoKVxyXG4gICAgcmV0dXJuIHtcclxuICAgICAgb2s6IHRydWUsXHJcbiAgICAgIGJvdFFROiBjZmcuYm90UVEsXHJcbiAgICAgIGJvdE5pY2tuYW1lOiBzbm93bHVtYS5ib3ROaWNrbmFtZSxcclxuICAgICAgc25vd2x1bWE6IHtcclxuICAgICAgICBkaXI6IGNmZy5zbm93bHVtYS5kaXIsXHJcbiAgICAgICAgaW5zdGFsbGVkOiBpbnN0Lmluc3RhbGxlZCxcclxuICAgICAgICByZWFzb246IGluc3QucmVhc29uLFxyXG4gICAgICAgIHZlcnNpb246IGluc3QudmVyc2lvbixcclxuICAgICAgICBlbmRwb2ludEZvdW5kOiBhdXRvLmZvdW5kLFxyXG4gICAgICAgIGh0dHBVcmw6IGF1dG8uaHR0cFVybCxcclxuICAgICAgICB3c1VybDogYXV0by53c1VybCxcclxuICAgICAgICBydW5uaW5nOiBzbm93bHVtYVJ1bm5pbmcsXHJcbiAgICAgICAgc3RhcnRpbmc6IHNub3dsdW1hLmlzU3RhcnRpbmcoKSxcclxuICAgICAgICBhdXRvU3RhcnQ6IGNmZy5zbm93bHVtYS5hdXRvU3RhcnQsXHJcbiAgICAgICAgb3duczogc25vd2x1bWEub3duc1Byb2Nlc3MsXHJcbiAgICAgICAgd2VidWk6IHtcclxuICAgICAgICAgIHVybDogc25vd2x1bWEud2VidWlVcmwsXHJcbiAgICAgICAgICBsb2dnZWRJbjogd2VidWlTdGF0ZS5vayxcclxuICAgICAgICAgIG1lc3NhZ2U6IHdlYnVpU3RhdGUubWVzc2FnZSxcclxuICAgICAgICAgIGNvZGU6IHdlYnVpU3RhdGUuY29kZSxcclxuICAgICAgICAgIHBhc3N3b3JkQXV0bzogY2ZnLnNub3dsdW1hLnBhc3N3b3JkQXV0byxcclxuICAgICAgICB9LFxyXG4gICAgICAgIGF0dGFjaDogc25vd2x1bWEubGFzdEF0dGFjaCxcclxuICAgICAgfSxcclxuICAgICAgY29uZmlnRmlsZTogY29uZmlnRmlsZSgpLFxyXG4gICAgICBkb3dubG9hZFBhZ2U6IERPV05MT0FEX1BBR0UsXHJcbiAgICAgIGxvZ3M6IGxvZ2dlci5yZWNlbnQoMjAwKSxcclxuICAgIH1cclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1OTc2Mlx1Njc3Rlx1NzBCOVx1MzAwQ1x1NTQyRlx1NTJBOCBTbm93THVtYVx1MzAwRFx1RkYxQVx1NjJDOVx1OEQ3N1x1OEZEQlx1N0EwQlx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NTQyRlx1NTJBOFx1N0VEM1x1Njc5Q1x1NEUwRVx1NEUwMFx1NTNFNVx1OEJERFx1OEJGNFx1NjYwRVx1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIHNub3dsdW1hU3RhcnQoKTogUHJvbWlzZTx7IG9rOiBib29sZWFuOyBtZXNzYWdlOiBzdHJpbmcgfT4ge1xyXG4gICAgY29uc3QgcmVzdWx0ID0gYXdhaXQgc25vd2x1bWEuc3RhcnQoKVxyXG4gICAgc25vd2x1bWFSdW5uaW5nID0gcmVzdWx0Lm9rIHx8IChhd2FpdCBzbm93bHVtYS5ydW5uaW5nKCkpXHJcbiAgICByZXR1cm4gcmVzdWx0XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTk3NjJcdTY3N0ZcdTcwQjlcdTMwMENcdTYzQTVcdTUxNjVcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTMwMERcdUZGMUFcdTUzRUFcdTdFRDlcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTZDRThcdTUxNjVcdTMwMDJcclxuICAgKiBAcGFyYW0gcGlkIFx1NjMwN1x1NUI5QVx1ODk4MVx1NkNFOFx1NTE2NVx1NzY4NFx1OEZEQlx1N0EwQlx1NTNGN1x1RkYwOFx1NTQxMVx1NUJGQ1x1OTAxMFx1ODg0Q1x1NkNFOFx1NTE2NVx1NjVGNlx1NEYyMFx1RkYwOVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjNBNVx1NTE2NVx1N0VEM1x1Njc5Q1x1NEUwRVx1NEUwMFx1NTNFNVx1OEJERFx1OEJGNFx1NjYwRVx1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIHNub3dsdW1hQXR0YWNoKHBpZD86IG51bWJlcik6IFByb21pc2U8eyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nIH0+IHtcclxuICAgIGNvbnN0IHJlc3VsdCA9IGF3YWl0IHNub3dsdW1hLmF0dGFjaEJvdChwaWQpXHJcbiAgICByZXR1cm4geyBvazogcmVzdWx0Lm9rLCBtZXNzYWdlOiByZXN1bHQubWVzc2FnZSB9XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTY0QTRcdTk1MDBcdTY3RDBcdTRFMkFcdThGREJcdTdBMEJcdTc2ODRcdTZDRThcdTUxNjVcdTMwMDJcclxuICAgKiBAcGFyYW0gcGlkIFx1NjMwN1x1NUI5QVx1OEZEQlx1N0EwQlx1NTNGN1x1RkYxQlx1NEUwRFx1NEYyMFx1NjVGNlx1NjRBNFx1OTUwMFx1NjcwMFx1OEZEMVx1NEUwMFx1NkIyMVx1NkNFOFx1NTE2NVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjRBNFx1OTUwMFx1N0VEM1x1Njc5Q1x1NEUwRVx1NEUwMFx1NTNFNVx1OEJERFx1OEJGNFx1NjYwRVx1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIHNub3dsdW1hVW5sb2FkKHBpZD86IG51bWJlcik6IFByb21pc2U8eyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nIH0+IHtcclxuICAgIHJldHVybiBzbm93bHVtYS51bmxvYWRMYXN0KHBpZClcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1OEJGQiBRUSBcdThGREJcdTdBMEJcdTUyMTdcdTg4NjhcdUZGMDhcdTk3NjJcdTY3N0ZcdTMwMENcdTc3MEJcdTc3MEJcdTY3MDlcdTU0RUFcdTRFOUIgUVEgXHU4RkRCXHU3QTBCXHUzMDBEXHVGRjA5XHUzMDAyXHJcbiAgICogXHU4QkE0XHU0RTBEXHU1MUZBXHU1M0Y3XHU3Njg0XHU4RkRCXHU3QTBCXHU0RjFBXHU4QkE5IFNub3dMdW1hIFx1OTFDRFx1NjVCMFx1NjNBMlx1NkQ0Qlx1NEUwMFx1NkIyMVx1OEQyNlx1NTNGN1x1RkYxQVx1NUI4M1x1NzY4NFx1OEQyNlx1NTNGN1x1N0YxM1x1NUI1OFx1NTNFQVx1NTcyOFx1MzAwQ1x1ODEwRlx1MzAwRFx1NjVGNlx1NTIzN1x1NjVCMFx1RkYwQ1xyXG4gICAqIFx1OTAwMFx1NTFGQVx1NTE4RFx1NzY3Qlx1NUY1NVx1NTQwRVx1NTNFRlx1ODBGRFx1NEUwMFx1NzZGNFx1OEZENFx1NTZERVx1NjVFN1x1NzY4NCBudWxsXHVGRjBDXHU1MTQ5XHU5NzYwXHU4QkZCXHU1MjE3XHU4ODY4XHU3RUEwXHU2QjYzXHU0RTBEXHU4RkM3XHU2NzY1XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU4RkRCXHU3QTBCXHU1MjE3XHU4ODY4XHVGRjFCXHU2M0E3XHU1MjM2XHU1M0YwXHU3NjdCXHU0RTBEXHU0RTBBXHU2NUY2IG9rPWZhbHNlICsgXHU1MzlGXHU1NkUwXHUzMDAyXHJcbiAgICovXHJcbiAgYXN5bmMgZnVuY3Rpb24gc25vd2x1bWFQcm9jZXNzZXMoKTogUHJvbWlzZTx7IG9rOiBib29sZWFuOyBtZXNzYWdlPzogc3RyaW5nOyBsaXN0OiBTbm93THVtYVByb2Nlc3NbXSB9PiB7XHJcbiAgICB0cnkge1xyXG4gICAgICBjb25zdCBsaXN0ID0gYXdhaXQgc25vd2x1bWEucHJvY2Vzc2VzKClcclxuICAgICAgY29uc3QgcmVmcmVzaGVkID0gYXdhaXQgUHJvbWlzZS5hbGwoXHJcbiAgICAgICAgbGlzdC5tYXAoYXN5bmMgKGl0ZW0pID0+IHtcclxuICAgICAgICAgIGxvZy5pbmZvKGBcdThGREJcdTdBMEIgJHtpdGVtLnBpZH0gXHU3Njg0XHU4RDI2XHU1M0Y3ICB1aW46ICR7aXRlbS51aW59YClcclxuICAgICAgICAgIGlmIChpdGVtLnVpbikgcmV0dXJuIGl0ZW1cclxuICAgICAgICAgIHRyeSB7XHJcbiAgICAgICAgICAgIHJldHVybiAoYXdhaXQgc25vd2x1bWEucmVmcmVzaFByb2Nlc3MoaXRlbS5waWQpKSA/PyBpdGVtXHJcbiAgICAgICAgICB9IGNhdGNoIHtcclxuICAgICAgICAgICAgLy8gXHU1MzU1XHU0RTJBXHU4RkRCXHU3QTBCXHU1MjM3XHU2NUIwXHU1OTMxXHU4RDI1XHU0RTBEXHU1RjcxXHU1NENEXHU2NTc0XHU1RjIwXHU1MjE3XHU4ODY4XHVGRjFBXHU0RkREXHU3NTU5XHU1MzlGXHU2ODM3XHVGRjBDXHU0RTNCXHU0RUJBXHU4RkQ4XHU4MEZEXHU3NzBCXHU1MjMwXHU1MTc2XHU0RUQ2XHU4RkRCXHU3QTBCXHJcbiAgICAgICAgICAgIHJldHVybiBpdGVtXHJcbiAgICAgICAgICB9XHJcbiAgICAgICAgfSksXHJcbiAgICAgIClcclxuICAgICAgcmV0dXJuIHtcclxuICAgICAgICBvazogdHJ1ZSxcclxuICAgICAgICBsaXN0OiByZWZyZXNoZWQsXHJcbiAgICAgICAgbWVzc2FnZTogcmVmcmVzaGVkLmxlbmd0aCA/ICcnIDogJ1Nub3dMdW1hIFx1OEZEOFx1NkNBMVx1NzcwQlx1NTIzMCBRUSBcdThGREJcdTdBMEJcdUZGMUFcdTUxNDhcdTYyOEFcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTkwQTNcdTRFMkEgUVEgXHU2MjUzXHU1RjAwJyxcclxuICAgICAgfVxyXG4gICAgfSBjYXRjaCAoZXJyb3IpIHtcclxuICAgICAgcmV0dXJuIHsgb2s6IGZhbHNlLCBtZXNzYWdlOiBkZXNjcmliZVByb2Nlc3NMaXN0RXJyb3IoZXJyb3IpLCBsaXN0OiBbXSB9XHJcbiAgICB9XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdThCQTlcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTdFRDlcdTdCQTFcdTc0MDZcdTU0NThcdTUzRDFcdTRFMDBcdTY3NjFcdTgxRUFcdTZENEJcdTZEODhcdTYwNkZcdUZGMUFcdTUxNDhcdTc4NkVcdThCQTRcdTkxNERcdTdGNkVcdTU0OEMgU25vd0x1bWEgXHU5MEZEXHU1NzI4XHU0RjREXHVGRjBDXHU1MThEXHU3NkY0XHU4RkRFIE9uZUJvdCBIVFRQIFx1NTNEMVx1OTAwMVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NTNEMVx1OTAwMVx1N0VEM1x1Njc5Q1x1NEUwRVx1NEUwMFx1NTNFNVx1OEJERFx1OEJGNFx1NjYwRVx1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIHNub3dsdW1hVGVzdFNlbmQoKTogUHJvbWlzZTx7IG9rOiBib29sZWFuOyBtZXNzYWdlOiBzdHJpbmcgfT4ge1xyXG4gICAgY29uc3QgYm90ID0gY2ZnLmJvdFFRLnRyaW0oKVxyXG4gICAgY29uc3Qgb3duZXIgPSBjZmcudXNlclFRLnRyaW0oKVxyXG4gICAgaWYgKCEvXlxcZHs1LDExfSQvLnRlc3QoYm90KSkgcmV0dXJuIHsgb2s6IGZhbHNlLCBtZXNzYWdlOiAnXHU2NzNBXHU1NjY4XHU0RUJBIFFRIFx1NTNGN1x1ODk4MSA1fjExIFx1NEY0RFx1N0VBRlx1NjU3MFx1NUI1NycgfVxyXG4gICAgaWYgKCEvXlxcZHs1LDExfSQvLnRlc3Qob3duZXIpKSByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6ICdcdTdCQTFcdTc0MDZcdTU0NTggUVEgXHU1M0Y3XHU4OTgxIDV+MTEgXHU0RjREXHU3RUFGXHU2NTcwXHU1QjU3JyB9XHJcbiAgICBpZiAoYm90ID09PSBvd25lcikgcmV0dXJuIHsgb2s6IGZhbHNlLCBtZXNzYWdlOiAnXHU3QkExXHU3NDA2XHU1NDU4IFFRIFx1NTNGN1x1NTQ4Q1x1NjczQVx1NTY2OFx1NEVCQSBRUSBcdTUzRjdcdTRFMERcdTgwRkRcdTc2RjhcdTU0MEMnIH1cclxuICAgIGNvbnN0IGluc3Q6IEluc3RhbGxJbmZvID0gZGV0ZWN0SW5zdGFsbChjZmcuc25vd2x1bWEuZGlyKVxyXG4gICAgaWYgKCFpbnN0Lmluc3RhbGxlZCkgcmV0dXJuIHsgb2s6IGZhbHNlLCBtZXNzYWdlOiBpbnN0LnJlYXNvbiB9XHJcbiAgICBpZiAoIShhd2FpdCBzbm93bHVtYS5ydW5uaW5nKCkpKSByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6ICdTbm93THVtYSBcdTZDQTFcdTU3MjhcdThGRDBcdTg4NENcdUZGMUFcdTUxNDhcdTYyOEFcdTVCODNcdTU0MkZcdTUyQThcdThENzdcdTY3NjUnIH1cclxuICAgIGNvbnN0IGVuZHBvaW50ID0gc25vd2x1bWFFbmRwb2ludCgpXHJcbiAgICBpZiAoIWVuZHBvaW50Lmh0dHBVcmwpIHtcclxuICAgICAgcmV0dXJuIHtcclxuICAgICAgICBvazogZmFsc2UsXHJcbiAgICAgICAgbWVzc2FnZTogJ1Nub3dMdW1hIFx1OTE0RFx1N0Y2RVx1OTFDQ1x1NkNBMVx1OEJGQlx1NTIzMCBPbmVCb3QgSFRUUCBcdTU3MzBcdTU3NDBcdUZGMUFcdTU3MjggU25vd0x1bWEgXHU2M0E3XHU1MjM2XHU1M0YwXHU5MUNDXHU3RUQ5XHU1QjgzXHU1RjAwXHU0RTAwXHU0RTJBIEhUVFAgXHU2NzBEXHU1MkExJyxcclxuICAgICAgfVxyXG4gICAgfVxyXG4gICAgbGV0IGpzb246IFJlY29yZDxzdHJpbmcsIHVua25vd24+XHJcbiAgICB0cnkge1xyXG4gICAgICBqc29uID0gYXdhaXQgY2FsbEFjdGlvbihcclxuICAgICAgICBlbmRwb2ludCxcclxuICAgICAgICAnc2VuZF9wcml2YXRlX21zZycsXHJcbiAgICAgICAge1xyXG4gICAgICAgICAgdXNlcl9pZDogTnVtYmVyKG93bmVyKSxcclxuICAgICAgICAgIG1lc3NhZ2U6ICdcdTMwMTBMdW1hIFx1ODFFQVx1NkQ0Qlx1MzAxMVx1NjUzNlx1NTIzMFx1OEZEOVx1Njc2MVx1NkQ4OFx1NjA2Rlx1OEJGNFx1NjYwRVx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1NURGMlx1N0VDRlx1ODBGRFx1NkI2M1x1NUUzOFx1NTNEMVx1NkQ4OFx1NjA2Rlx1NEU4Nlx1MzAwMicsXHJcbiAgICAgICAgICBhdXRvX2VzY2FwZTogdHJ1ZSxcclxuICAgICAgICB9LFxyXG4gICAgICAgIDUwMDAsXHJcbiAgICAgIClcclxuICAgIH0gY2F0Y2ggKGVycm9yKSB7XHJcbiAgICAgIGNvbnN0IG1lc3NhZ2UgPSBgXHU2Q0ExXHU4RkRFXHU0RTBBIFFRIFx1N0Y1MVx1NTE3M1x1RkYxQSR7ZXJyb3IgaW5zdGFuY2VvZiBFcnJvciA/IGVycm9yLm1lc3NhZ2UgOiBTdHJpbmcoZXJyb3IpfWBcclxuICAgICAgbG9nLndhcm4oYFx1ODFFQVx1NkQ0Qlx1NkQ4OFx1NjA2Rlx1NkNBMVx1NTNEMVx1NTFGQVx1NTNCQlx1RkYxQSR7bWVzc2FnZX1gKVxyXG4gICAgICByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2UgfVxyXG4gICAgfVxyXG4gICAgaWYgKGpzb24uc3RhdHVzICE9PSAnb2snICYmIGpzb24ucmV0Y29kZSAhPT0gMCkge1xyXG4gICAgICBjb25zdCBtZXNzYWdlID0gYFx1NTNEMVx1OTAwMVx1NTkzMVx1OEQyNVx1RkYxQSR7ZmFpbFRleHQoanNvbil9YFxyXG4gICAgICBsb2cud2FybihgXHU4MUVBXHU2RDRCXHU2RDg4XHU2MDZGXHU2Q0ExXHU1M0QxXHU1MUZBXHU1M0JCXHVGRjFBJHttZXNzYWdlfWApXHJcbiAgICAgIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZSB9XHJcbiAgICB9XHJcbiAgICBsb2cuaW5mbygnXHU4MUVBXHU2RDRCXHU2RDg4XHU2MDZGXHU1REYyXHU1M0QxXHU1MjMwXHU3QkExXHU3NDA2XHU1NDU4IFFRJylcclxuICAgIHJldHVybiB7IG9rOiB0cnVlLCBtZXNzYWdlOiAnXHU4MUVBXHU2RDRCXHU2RDg4XHU2MDZGXHU1REYyXHU1M0QxXHU1MUZBJyB9XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTkxQ0RcdTdGNkVcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQzZcdTc4MDFcdUZGMUFcdTUwNUMgU25vd0x1bWEgXHUyMTkyIFx1NTIyMFx1NjVFN1x1NTFFRFx1NjM2RSBcdTIxOTIgXHU3NTI4XHU2M0QyXHU0RUY2XHU3NTFGXHU2MjEwXHU3Njg0XHU2NUIwXHU1QkM2XHU3ODAxXHU5MUNEXHU1NDJGXHUzMDAyXHJcbiAgICogXHU3NTI4XHU0RThFXHUzMDBDXHU0RTRCXHU1MjREXHU2MjRCXHU1MkE4XHU4QkJFXHU4RkM3XHU1QkM2XHU3ODAxXHVGRjBDXHU2M0QyXHU0RUY2XHU3NjdCXHU0RTBEXHU0RTBBXHUzMDBEXHU3Njg0XHU2MEM1XHU1MUI1XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU3RUQzXHU2NzlDXHU0RTBFXHU0RTAwXHU1M0U1XHU4QkREXHU4QkY0XHU2NjBFXHUzMDAyXHJcbiAgICovXHJcbiAgYXN5bmMgZnVuY3Rpb24gc25vd2x1bWFSZXNldFBhc3N3b3JkKCk6IFByb21pc2U8eyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nIH0+IHtcclxuICAgIGNvbnN0IHJlc3VsdCA9IGF3YWl0IHNub3dsdW1hLnJlc2V0UGFzc3dvcmQoKVxyXG4gICAgc25vd2x1bWFSdW5uaW5nID0gcmVzdWx0Lm9rIHx8IChhd2FpdCBzbm93bHVtYS5ydW5uaW5nKCkpXHJcbiAgICByZXR1cm4gcmVzdWx0XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTU3MjhcdTdDRkJcdTdFREZcdTY1ODdcdTRFRjZcdTdCQTFcdTc0MDZcdTU2NjhcdTkxQ0NcdTYyNTNcdTVGMDBcdTY1RTVcdTVGRDdcdTY1ODdcdTRFRjZcdTU5MzlcdUZGMDhcdTRFMERcdTVCNThcdTU3MjhcdTVDMzFcdTUxNDhcdTVFRkFcdTUxRkFcdTY3NjVcdUZGMDlcdTMwMDJcclxuICAgKiBcdTRFMERcdTgwRkRcdTVFMjYgd2luZG93c0hpZGVcdUZGMUFOb2RlIFx1NEYxQVx1NjI4QVx1NUI4M1x1N0ZGQlx1OEJEMVx1NjIxMCBTVEFSVFVQSU5GTyBcdTc2ODQgU1dfSElERVx1RkYwQ1x1OEQ0NFx1NkU5MFx1N0JBMVx1NzQwNlx1NTY2OFx1N0E5N1x1NTNFM1x1NEYxQVx1OERERlx1Nzc0MFx1ODhBQlx1OTY5MFx1ODVDRlx1RkYwOFx1NjI1M1x1NUYwMFx1NTM3NFx1NzcwQlx1NEUwRFx1ODlDMVx1RkYwOVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1N0VEM1x1Njc5Q1x1NEUwRVx1NjU4N1x1NEVGNlx1NTkzOVx1OERFRlx1NUY4NFx1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIG9wZW5Mb2dzRGlyKCk6IFByb21pc2U8eyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nIH0+IHtcclxuICAgIGNvbnN0IGRpciA9IGVuc3VyZURpcihkYXRhRGlyKCdsb2dzJykpXHJcbiAgICByZXR1cm4gbmV3IFByb21pc2UoKHJlc29sdmUpID0+IHtcclxuICAgICAgY29uc3QgY2hpbGQgPSBzcGF3bignZXhwbG9yZXIuZXhlJywgW2Rpcl0sIHsgZGV0YWNoZWQ6IHRydWUsIHN0ZGlvOiAnaWdub3JlJyB9KVxyXG4gICAgICBjaGlsZC5vbmNlKCdlcnJvcicsIChlcnJvcjogRXJyb3IpID0+IHtcclxuICAgICAgICBsb2cud2FybihgXHU2MjUzXHU1RjAwXHU2NUU1XHU1RkQ3XHU2NTg3XHU0RUY2XHU1OTM5XHU1OTMxXHU4RDI1XHVGRjFBJHtlcnJvci5tZXNzYWdlfWApXHJcbiAgICAgICAgcmVzb2x2ZSh7IG9rOiBmYWxzZSwgbWVzc2FnZTogYFx1NjI1M1x1NEUwRFx1NUYwMFx1NjVFNVx1NUZEN1x1NjU4N1x1NEVGNlx1NTkzOVx1RkYxQSR7ZXJyb3IubWVzc2FnZX1gIH0pXHJcbiAgICAgIH0pXHJcbiAgICAgIGNoaWxkLm9uY2UoJ3NwYXduJywgKCkgPT4ge1xyXG4gICAgICAgIGNoaWxkLnVucmVmKClcclxuICAgICAgICByZXNvbHZlKHsgb2s6IHRydWUsIG1lc3NhZ2U6IGBcdTY1RTVcdTVGRDdcdTY1ODdcdTRFRjZcdTU5MzlcdTc2RUVcdTVGNTVcdUZGMUEke2Rpcn1gIH0pXHJcbiAgICAgIH0pXHJcbiAgICB9KVxyXG4gIH1cclxuXHJcbiAgcmV0dXJuIHtcclxuICAgIC8qKlxyXG4gICAgICogXHU2M0QyXHU0RUY2XHU4OEM1XHU4RjdEXHU2NUY2XHU4QzAzXHU3NTI4XHVGRjFBXHU1MTQ4XHU2MzA5XHU5NzAwXHU2MkM5XHU4RDc3IFNub3dMdW1hXHVGRjBDXHU1MThEXHU2MzA5XHU5NzAwXHU4MUVBXHU1MkE4XHU2M0E1XHU1MTY1XHU1MkE5XHU2MjRCXHU1M0Y3XHUzMDAyXHJcbiAgICAgKiBAcmV0dXJucyBcdTRFMjRcdTk4NzlcdTkwRkRcdTVDM0RcdTUyOUJcdTUwNUFcdTVCOENcdUZGMDhcdTYyMTZcdTU5MzFcdThEMjVcdThCQjBcdTY1RTVcdTVGRDdcdUZGMDlcdTU0MEUgcmVzb2x2ZVx1MzAwMlxyXG4gICAgICovXHJcbiAgICBzdGFydCgpOiBQcm9taXNlPHZvaWQ+IHtcclxuICAgICAgcmV0dXJuIChhc3luYyAoKSA9PiB7XHJcbiAgICAgICAgaWYgKGNmZy5zbm93bHVtYS5hdXRvU3RhcnQpIGF3YWl0IGF1dG9TdGFydFNub3dMdW1hKClcclxuICAgICAgICBpZiAoY2ZnLmF1dG9BdHRhY2gpIGF3YWl0IGF1dG9BdHRhY2hCb3QoKVxyXG4gICAgICB9KSgpLmNhdGNoKChlcnJvcjogdW5rbm93bikgPT4ge1xyXG4gICAgICAgIGxvZy53YXJuKCdcdTgxRUFcdTUyQThcdTU0MkZcdTUyQTggLyBcdTgxRUFcdTUyQThcdTYzQTVcdTUxNjVcdTUxRkFcdTk1MTlcdUZGMUEnLCAoZXJyb3IgYXMgRXJyb3IpLm1lc3NhZ2UpXHJcbiAgICAgIH0pXHJcbiAgICB9LFxyXG4gICAgc3RvcCgpOiB2b2lkIHtcclxuICAgICAgc25vd2x1bWEuZGlzcG9zZSgpXHJcbiAgICB9LFxyXG4gICAgc3RhdHVzLFxyXG4gICAgY29uZmlnKCk6IHsgb2s6IHRydWU7IGNvbmZpZzogTHVtYUNvbmZpZzsgY29uZmlnRmlsZTogc3RyaW5nIH0ge1xyXG4gICAgICByZXR1cm4geyBvazogdHJ1ZSwgY29uZmlnOiBjZmcsIGNvbmZpZ0ZpbGU6IGNvbmZpZ0ZpbGUoKSB9XHJcbiAgICB9LFxyXG4gICAgc2F2ZShwYXRjaDogdW5rbm93bik6IHsgb2s6IHRydWU7IGNvbmZpZzogTHVtYUNvbmZpZzsgc3RhdHVzOiBQYW5lbFN0YXR1cyB9IHtcclxuICAgICAgY29uc3QgYmVmb3JlID0gY2ZnXHJcbiAgICAgIGNmZyA9IHNhdmVDb25maWcobWVyZ2VDb25maWcoY2ZnLCBwYXRjaCkpXHJcbiAgICAgIHN5bmNTZWNyZXRzKClcclxuICAgICAgY29uc3QgY2hhbmdlcyA9IGRlc2NyaWJlQ29uZmlnQ2hhbmdlcyhiZWZvcmUsIGNmZylcclxuICAgICAgbG9nLmluZm8oY2hhbmdlcyA/IGBcdTkxNERcdTdGNkVcdTVERjJcdTRGRERcdTVCNThcdUZGMUEke2NoYW5nZXN9YCA6ICdcdTkxNERcdTdGNkVcdTVERjJcdTRGRERcdTVCNThcdUZGMUFcdTZDQTFcdTY3MDlcdTUzRDhcdTUzMTYnKVxyXG4gICAgICByZXR1cm4geyBvazogdHJ1ZSwgY29uZmlnOiBjZmcsIHN0YXR1czogc3RhdHVzKCkgfVxyXG4gICAgfSxcclxuICAgIGxvZ3MobGltaXQgPSAyMDApOiB7IG9rOiB0cnVlOyBsb2dzOiBMb2dFbnRyeVtdIH0ge1xyXG4gICAgICByZXR1cm4geyBvazogdHJ1ZSwgbG9nczogbG9nZ2VyLnJlY2VudChsaW1pdCkgfVxyXG4gICAgfSxcclxuICAgIHJlc2V0KCk6IHsgb2s6IHRydWU7IGNvbmZpZzogTHVtYUNvbmZpZzsgc3RhdHVzOiBQYW5lbFN0YXR1cyB9IHtcclxuICAgICAgLy8gXHU1MTQ4XHU2RTA1XHU0RjFBXHU4QkREXHU3RjEzXHU1QjU4XHVGRjBDXHU5MDdGXHU1MTREXHU5MUNEXHU3RjZFXHU1NDBFXHU4RkQ4XHU2NjNFXHU3OTNBXHU2NUU3XHU3Njg0XHU2M0E1XHU1MTY1XHU3RUQzXHU4QkJBIC8gXHU2NjM1XHU3OUYwIC8gXHU3NjdCXHU1RjU1IHRva2VuXHJcbiAgICAgIHNub3dsdW1hLnJlc2V0KClcclxuICAgICAgc25vd2x1bWFSdW5uaW5nID0gZmFsc2VcclxuICAgICAgdHJ5IHtcclxuICAgICAgICBybVN5bmMoZGF0YURpcigpLCB7IHJlY3Vyc2l2ZTogdHJ1ZSwgZm9yY2U6IHRydWUgfSlcclxuICAgICAgfSBjYXRjaCAoZXJyb3IpIHtcclxuICAgICAgICBsb2cud2FybihgXHU1MjIwXHU5NjY0XHU2M0QyXHU0RUY2XHU2NTcwXHU2MzZFXHU3NkVFXHU1RjU1XHU1OTMxXHU4RDI1XHVGRjFBJHsoZXJyb3IgYXMgRXJyb3IpLm1lc3NhZ2V9YClcclxuICAgICAgfVxyXG4gICAgICBsb2dnZXIuY2xlYXIoKVxyXG4gICAgICBjZmcgPSBsb2FkQ29uZmlnKClcclxuICAgICAgbG9nLmluZm8oJ1x1NURGMlx1NkUwNVx1N0E3QVx1NjNEMlx1NEVGNlx1NjU3MFx1NjM2RVx1RkYxQVx1OTE0RFx1N0Y2RVx1NTQ4Q1x1NjVFNVx1NUZEN1x1NTZERVx1NTIzMFx1NTIxRFx1NTlDQlx1NzJCNlx1NjAwMScpXHJcbiAgICAgIHJldHVybiB7IG9rOiB0cnVlLCBjb25maWc6IGNmZywgc3RhdHVzOiBzdGF0dXMoKSB9XHJcbiAgICB9LFxyXG4gICAgb3BlbkxvZ3NEaXIsXHJcbiAgICBjaGVja0RpcihkaXI6IHN0cmluZyk6IHsgb2s6IHRydWU7IGluc3RhbGxlZDogYm9vbGVhbjsgcmVhc29uOiBzdHJpbmc7IHZlcnNpb246IHN0cmluZyB9IHtcclxuICAgICAgY29uc3QgaW5zdDogSW5zdGFsbEluZm8gPSBkZXRlY3RJbnN0YWxsKHR5cGVvZiBkaXIgPT09ICdzdHJpbmcnID8gZGlyIDogJycpXHJcbiAgICAgIHJldHVybiB7IG9rOiB0cnVlLCBpbnN0YWxsZWQ6IGluc3QuaW5zdGFsbGVkLCByZWFzb246IGluc3QucmVhc29uLCB2ZXJzaW9uOiBpbnN0LnZlcnNpb24gfVxyXG4gICAgfSxcclxuICAgIHNub3dsdW1hU3RhcnQsXHJcbiAgICBzbm93bHVtYUF0dGFjaCxcclxuICAgIHNub3dsdW1hVW5sb2FkLFxyXG4gICAgc25vd2x1bWFQcm9jZXNzZXMsXHJcbiAgICBzbm93bHVtYVRlc3RTZW5kLFxyXG4gICAgc25vd2x1bWFSZXNldFBhc3N3b3JkLFxyXG4gICAgc25vd2x1bWFQYXNzd29yZCgpOiB7IG9rOiB0cnVlOyBwYXNzd29yZDogc3RyaW5nOyBhdXRvOiBib29sZWFuIH0ge1xyXG4gICAgICByZXR1cm4geyBvazogdHJ1ZSwgcGFzc3dvcmQ6IHNub3dsdW1hLnBhc3N3b3JkKCksIGF1dG86IGNmZy5zbm93bHVtYS5wYXNzd29yZEF1dG8gfVxyXG4gICAgfSxcclxuICAgIGVuZHBvaW50KCk6IERldGVjdGVkRW5kcG9pbnQge1xyXG4gICAgICByZXR1cm4gc25vd2x1bWFFbmRwb2ludCgpXHJcbiAgICB9LFxyXG4gIH1cclxufVxyXG4iLCAiLy8gTHVtYSBcdTAwQjcgXHU5MTREXHU3RjZFXHU4QkZCXHU1MTk5XHVGRjFBXHU5RUQ4XHU4QkE0XHU1MDNDXHUzMDAxXHU3QzdCXHU1NzhCXHU2NTM2XHU3QTg0XHUzMDAxXHU1NDA4XHU1RTc2XHU5NzYyXHU2NzdGXHU2M0QwXHU0RUE0XHU3Njg0XHU4ODY1XHU0RTAxXHUzMDAyXHJcbi8vXHJcbi8vIFx1NEUwRFx1NTA1QSB6b2RcdUZGMUFcdTVCNTdcdTZCQjVcdTVDMzFcdTkwQTNcdTRFNDhcdTUxRTBcdTRFMkFcdUZGMENcdTYyNEJcdTUxOTlcdTY1MzZcdTdBODRcdTUxRkRcdTY1NzBcdTVERjJcdTdFQ0ZcdTU5MUZcdTc1MjhcdUZGMENcdTRFNUZcdTkwN0ZcdTUxNERcdTVGMTVcdTUxNjVcdThGRDBcdTg4NENcdTY1RjZcdTRGOURcdThENTZcdTMwMDJcclxuLy8gXHU5MTREXHU3RjZFXHU4NDNEXHU1NzI4IH4vLmRzaC9wbHVnaW5zLWRhdGEvbHVtYS9jb25maWcuanNvblx1RkYwQ1x1OTc2Mlx1Njc3Rlx1NTNFRlx1NEVFNVx1OTAxQVx1OEZDNyAvbHVtYS9hcGkvY29uZmlnIFx1NjUzOVx1MzAwMlxyXG5cclxuaW1wb3J0IHsgY29uZmlnRmlsZSwgcmVhZEpzb24sIHdyaXRlSnNvbiB9IGZyb20gJy4vc3RvcmUuanMnXHJcblxyXG4vKiogU25vd0x1bWEgXHU3NkY4XHU1MTczXHU3Njg0XHU5MTREXHU3RjZFXHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgU25vd0x1bWFDb25maWcge1xyXG4gIC8qKiBcdTRFM0JcdTRFQkFcdTgxRUFcdTVERjFcdTg5RTNcdTUzOEJcdTUxRkFcdTY3NjVcdTc2ODQgU25vd0x1bWEgXHU3NkVFXHU1RjU1XHVGRjFCXHU3QTdBID0gXHU4RkQ4XHU2Q0ExXHU1ODZCXHUzMDAyICovXHJcbiAgZGlyOiBzdHJpbmdcclxuICAvKiogXHU2M0QyXHU0RUY2XHU4OEM1XHU4RjdEXHVGRjA4PSBcdTU0MkZcdTUyQTggRFNIXHVGRjA5XHU2NUY2XHU5ODdBXHU2MjRCXHU1NDJGXHU1MkE4IFNub3dMdW1hXHVGRjFCXHU5NzYyXHU2NzdGXHU0RTBBXHU3Njg0XHU1RjAwXHU1MTczXHVGRjBDXHU5RUQ4XHU4QkE0XHU1MTczXHUzMDAyICovXHJcbiAgYXV0b1N0YXJ0OiBib29sZWFuXHJcbiAgLyoqIFNub3dMdW1hIFx1NjNBN1x1NTIzNlx1NTNGMFx1RkYwOFdlYlVJXHVGRjA5XHU3QUVGXHU1M0UzXHVGRjFBXHU4QzAzXHU1QjgzXHU3Njg0XHU3QkExXHU3NDA2XHU2M0E1XHU1M0UzXHU4OTgxXHU3NTI4XHVGRjBDXHU5RUQ4XHU4QkE0IDUwOTlcdTMwMDIgKi9cclxuICB3ZWJ1aVBvcnQ6IG51bWJlclxyXG4gIC8qKiBcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQzZcdTc4MDFcdUZGMUFcdTYzRDJcdTRFRjZcdTgxRUFcdTUyQThcdTc1MUZcdTYyMTBcdTVFNzZcdTRGRERcdTVCNThcdUZGMENcdTc1MjhcdTY3NjVcdTc2N0JcdTVGNTVcdTVCODNcdTc2ODRcdTdCQTFcdTc0MDZcdTYzQTVcdTUzRTNcdUZGMDhcdTYzQTVcdTUxNjVcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTMwMDFcdTU0MENcdTYxMEZcdTUzNEZcdThCQUVcdUZGMDlcdTMwMDIgKi9cclxuICB3ZWJ1aVBhc3N3b3JkOiBzdHJpbmdcclxuICAvKiogXHU1QkM2XHU3ODAxXHU2NjJGXHU2M0QyXHU0RUY2XHU4MUVBXHU1MkE4XHU3NTFGXHU2MjEwXHU3Njg0XHVGRjA4XHU5NzYyXHU2NzdGXHU1M0VGXHU0RUU1XHU2NjNFXHU3OTNBXHU1MUZBXHU2NzY1XHVGRjBDXHU0RTNCXHU0RUJBXHU4MUVBXHU1REYxXHU4QkJFXHU3Njg0XHU1MjE5XHU2NjNFXHU3OTNBXHU0RTNBXHU3QTdBXHVGRjA5XHUzMDAyICovXHJcbiAgcGFzc3dvcmRBdXRvOiBib29sZWFuXHJcbn1cclxuXHJcbi8qKiBcdTYzRDJcdTRFRjZcdTUxNjhcdTkwRThcdTkxNERcdTdGNkVcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBMdW1hQ29uZmlnIHtcclxuICAvKiogXHU2NzNBXHU1NjY4XHU0RUJBIFFRIFx1NTNGN1x1RkYxQlx1NzUyOFx1Njc2NVx1NTcyOCBTbm93THVtYSBcdTkxQ0NcdThCQTRcdTUxRkFcdThCRTVcdTZDRThcdTUxNjVcdTU0RUFcdTRFMkEgUVEgXHU4RkRCXHU3QTBCXHUzMDAyICovXHJcbiAgYm90UVE6IHN0cmluZ1xyXG4gIC8qKiBcdTRFM0JcdTRFQkEgUVEgXHU1M0Y3XHVGRjFCXHU2NzQzXHU5NjUwXHU1MjI0XHU2NUFEXHU3NTI4XHVGRjBDXHU2M0QyXHU0RUY2XHU1M0VBXHU2NzBEXHU1MkExXHU4RkQ5XHU0RTJBXHU1M0Y3XHUzMDAyICovXHJcbiAgdXNlclFROiBzdHJpbmdcclxuICAvKiogXHU2M0QyXHU0RUY2XHU4OEM1XHU4RjdEXHVGRjA4PSBcdTU0MkZcdTUyQTggRFNIXHVGRjA5XHU2NUY2XHU3NTI4XHU1REYyXHU0RkREXHU1QjU4XHU3Njg0XHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU4MUVBXHU1MkE4XHU2M0E1XHU1MTY1XHVGRjFCXHU5NzYyXHU2NzdGXHU1RjAwXHU1MTczXHVGRjBDXHU5RUQ4XHU4QkE0XHU1MTczXHUzMDAyICovXHJcbiAgYXV0b0F0dGFjaDogYm9vbGVhblxyXG4gIHNub3dsdW1hOiBTbm93THVtYUNvbmZpZ1xyXG59XHJcblxyXG4vKiogXHU5RUQ4XHU4QkE0XHU5MTREXHU3RjZFXHVGRjFBXHU1MTY4XHU5MEU4XHU0RTNBXHU3QTdBXHUzMDAyXHU3QTdBXHU3NkVFXHU1RjU1ID0gXHU2Q0ExXHU4OEM1IFNub3dMdW1hXHUzMDAyICovXHJcbmV4cG9ydCBjb25zdCBERUZBVUxUX0NPTkZJRzogTHVtYUNvbmZpZyA9IHtcclxuICBib3RRUTogJycsXHJcbiAgdXNlclFROiAnJyxcclxuICBhdXRvQXR0YWNoOiBmYWxzZSxcclxuICBzbm93bHVtYTogeyBkaXI6ICcnLCBhdXRvU3RhcnQ6IGZhbHNlLCB3ZWJ1aVBvcnQ6IDUwOTksIHdlYnVpUGFzc3dvcmQ6ICcnLCBwYXNzd29yZEF1dG86IGZhbHNlIH0sXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTYyOEFcdTY3MkFcdTc3RTVcdTUwM0NcdTY1MzZcdTdBODRcdTYyMTBcdTVCNTdcdTdCMjZcdTRFMzJcdUZGMDhcdTUzQkJcdTYzODlcdTk5OTZcdTVDM0VcdTdBN0FcdTc2N0RcdUZGMDlcdUZGMENcdTk3NUVcdTVCNTdcdTdCMjZcdTRFMzJcdTRFMDBcdTVGOEJcdTVGNTNcdTdBN0FcdTMwMDJcclxuICogQHBhcmFtIHZhbHVlIFx1NTkxNlx1OTBFOFx1NEYyMFx1OEZEQlx1Njc2NVx1NzY4NFx1NTAzQ1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTY1MzZcdTdBODRcdTU0MEVcdTc2ODRcdTVCNTdcdTdCMjZcdTRFMzJcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIGFzU3RyaW5nKHZhbHVlOiB1bmtub3duKTogc3RyaW5nIHtcclxuICByZXR1cm4gdHlwZW9mIHZhbHVlID09PSAnc3RyaW5nJyA/IHZhbHVlLnRyaW0oKSA6ICcnXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTYyOEFcdTY3MkFcdTc3RTVcdTUwM0NcdTY1MzZcdTdBODRcdTYyMTBcdTVFMDNcdTVDMTRcdUZGMDhcdTUzRUFcdTY3MDlcdTc3MUZcdTZCNjNcdTc2ODQgdHJ1ZSAvIGZhbHNlIFx1NjI0RFx1N0I5N1x1NjU3MFx1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gdmFsdWUgXHU1OTE2XHU5MEU4XHU0RjIwXHU4RkRCXHU2NzY1XHU3Njg0XHU1MDNDXHUzMDAyXHJcbiAqIEBwYXJhbSBmYWxsYmFjayBcdTRFMERcdTY2MkZcdTVFMDNcdTVDMTRcdTY1RjZcdTc1MjhcdTc2ODRcdTlFRDhcdThCQTRcdTUwM0NcdTMwMDJcclxuICogQHJldHVybnMgXHU2NTM2XHU3QTg0XHU1NDBFXHU3Njg0XHU1RTAzXHU1QzE0XHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiBhc0Jvb2xlYW4odmFsdWU6IHVua25vd24sIGZhbGxiYWNrOiBib29sZWFuKTogYm9vbGVhbiB7XHJcbiAgcmV0dXJuIHR5cGVvZiB2YWx1ZSA9PT0gJ2Jvb2xlYW4nID8gdmFsdWUgOiBmYWxsYmFja1xyXG59XHJcblxyXG4vKipcclxuICogXHU2MjhBXHU2NzJBXHU3N0U1XHU1MDNDXHU2NTM2XHU3QTg0XHU2MjEwXHU1NDA4XHU2Q0Q1XHU3QUVGXHU1M0UzXHU1M0Y3XHVGRjA4MVx1MjAxMzY1NTM1XHVGRjA5XHUzMDAyXHJcbiAqIEBwYXJhbSB2YWx1ZSBcdTU5MTZcdTkwRThcdTRGMjBcdThGREJcdTY3NjVcdTc2ODRcdTUwM0NcdUZGMDhcdTY1NzBcdTVCNTdcdTYyMTZcdTY1NzBcdTVCNTdcdTVCNTdcdTdCMjZcdTRFMzJcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIGZhbGxiYWNrIFx1NEUwRFx1NTQwOFx1NkNENVx1NjVGNlx1NzUyOFx1NzY4NFx1OUVEOFx1OEJBNFx1N0FFRlx1NTNFM1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTY1MzZcdTdBODRcdTU0MEVcdTc2ODRcdTdBRUZcdTUzRTNcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIGFzUG9ydCh2YWx1ZTogdW5rbm93biwgZmFsbGJhY2s6IG51bWJlcik6IG51bWJlciB7XHJcbiAgY29uc3QgcGFyc2VkID0gdHlwZW9mIHZhbHVlID09PSAnbnVtYmVyJyA/IHZhbHVlIDogdHlwZW9mIHZhbHVlID09PSAnc3RyaW5nJyA/IE51bWJlcih2YWx1ZSkgOiBOdW1iZXIuTmFOXHJcbiAgcmV0dXJuIE51bWJlci5pc0ludGVnZXIocGFyc2VkKSAmJiBwYXJzZWQgPiAwICYmIHBhcnNlZCA8IDY1NTM2ID8gcGFyc2VkIDogZmFsbGJhY2tcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NjI4QVx1NTkxNlx1OTBFOFx1NjU3MFx1NjM2RVx1NjUzNlx1N0E4NFx1NjIxMFx1OTE0RFx1N0Y2RVx1NUJGOVx1OEM2MVx1RkYwQ1x1N0YzQVx1NUI1N1x1NkJCNVx1NTg2Qlx1OUVEOFx1OEJBNFx1NTAzQ1x1MzAwMlxyXG4gKiBcdTc1MjhcdTRFOEVcdTMwMENcdThCRkJcdTY1ODdcdTRFRjZcdTMwMERcdTU0OENcdTMwMENcdThCRkJcdTk3NjJcdTY3N0ZcdTYzRDBcdTRFQTRcdTc2ODQgSlNPTlx1MzAwRFx1NEUyNFx1NTkwNFx1MzAwMlxyXG4gKiBAcGFyYW0gcmF3IFx1NjcyQVx1NzdFNVx1N0VEM1x1Njc4NFx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTVCOENcdTY1NzRcdTkxNERcdTdGNkVcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBub3JtYWxpemVDb25maWcocmF3OiB1bmtub3duKTogTHVtYUNvbmZpZyB7XHJcbiAgY29uc3Qgc3JjID0gKHJhdyAmJiB0eXBlb2YgcmF3ID09PSAnb2JqZWN0JyA/IHJhdyA6IHt9KSBhcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPlxyXG4gIGNvbnN0IHNub3dsdW1hID0gKHNyYy5zbm93bHVtYSAmJiB0eXBlb2Ygc3JjLnNub3dsdW1hID09PSAnb2JqZWN0JyA/IHNyYy5zbm93bHVtYSA6IHt9KSBhcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPlxyXG4gIGNvbnN0IGF1dG9TdGFydCA9IGFzQm9vbGVhbihzbm93bHVtYS5hdXRvU3RhcnQsIERFRkFVTFRfQ09ORklHLnNub3dsdW1hLmF1dG9TdGFydClcclxuICByZXR1cm4ge1xyXG4gICAgYm90UVE6IGFzU3RyaW5nKHNyYy5ib3RRUSksXHJcbiAgICB1c2VyUVE6IGFzU3RyaW5nKHNyYy51c2VyUVEpLFxyXG4gICAgLy8gXHU4MUVBXHU1MkE4XHU2M0E1XHU1MTY1XHU0RjlEXHU4RDU2IFNub3dMdW1hIFx1NTcyOFx1OEZEMFx1ODg0Q1x1RkYxQVx1NkNBMVx1NUYwMFx1ODFFQVx1NTJBOFx1NTQyRlx1NTJBOFx1NjVGNlx1OEZEOVx1NEUyQVx1NUYwMFx1NTE3M1x1NkNBMVx1NjcwOVx1NjEwRlx1NEU0OVx1RkYwQ1x1N0VERlx1NEUwMFx1NjUzNlx1NjIxMCBmYWxzZVxyXG4gICAgYXV0b0F0dGFjaDogYXV0b1N0YXJ0ID8gYXNCb29sZWFuKHNyYy5hdXRvQXR0YWNoLCBERUZBVUxUX0NPTkZJRy5hdXRvQXR0YWNoKSA6IGZhbHNlLFxyXG4gICAgc25vd2x1bWE6IHtcclxuICAgICAgZGlyOiBhc1N0cmluZyhzbm93bHVtYS5kaXIpLFxyXG4gICAgICBhdXRvU3RhcnQsXHJcbiAgICAgIHdlYnVpUG9ydDogYXNQb3J0KHNub3dsdW1hLndlYnVpUG9ydCwgREVGQVVMVF9DT05GSUcuc25vd2x1bWEud2VidWlQb3J0KSxcclxuICAgICAgd2VidWlQYXNzd29yZDogYXNTdHJpbmcoc25vd2x1bWEud2VidWlQYXNzd29yZCksXHJcbiAgICAgIHBhc3N3b3JkQXV0bzogYXNCb29sZWFuKHNub3dsdW1hLnBhc3N3b3JkQXV0bywgREVGQVVMVF9DT05GSUcuc25vd2x1bWEucGFzc3dvcmRBdXRvKSxcclxuICAgIH0sXHJcbiAgfVxyXG59XHJcblxyXG4vKipcclxuICogXHU3NTI4XHU5NzYyXHU2NzdGXHU2M0QwXHU0RUE0XHU3Njg0XHU4ODY1XHU0RTAxXHU4OTg2XHU3NkQ2XHU3M0IwXHU2NzA5XHU5MTREXHU3RjZFXHVGRjFBXHU1M0VBXHU4QkE0XHU1MUZBXHU3M0IwXHU0RTE0XHU2NjJGXHU1QjU3XHU3QjI2XHU0RTMyXHU3Njg0XHU1QjU3XHU2QkI1XHVGRjBDXHU1MTc2XHU0RjU5XHU0RkREXHU2MzAxXHU1MzlGXHU1MDNDXHUzMDAyXHJcbiAqIEBwYXJhbSBiYXNlIFx1NzNCMFx1NjcwOVx1OTE0RFx1N0Y2RVx1MzAwMlxyXG4gKiBAcGFyYW0gcGF0Y2ggXHU5NzYyXHU2NzdGXHU2M0QwXHU0RUE0XHU3Njg0XHU2NzJBXHU3N0U1XHU3RUQzXHU2Nzg0XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NTQwOFx1NUU3Nlx1NTQwRVx1NzY4NFx1NjVCMFx1OTE0RFx1N0Y2RVx1RkYwOFx1NEUwRFx1NTE5OVx1NzZEOFx1RkYwOVx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIG1lcmdlQ29uZmlnKGJhc2U6IEx1bWFDb25maWcsIHBhdGNoOiB1bmtub3duKTogTHVtYUNvbmZpZyB7XHJcbiAgY29uc3Qgc3JjID0gKHBhdGNoICYmIHR5cGVvZiBwYXRjaCA9PT0gJ29iamVjdCcgPyBwYXRjaCA6IHt9KSBhcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPlxyXG4gIGNvbnN0IHBpY2sgPSAob2JqOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiwga2V5OiBzdHJpbmcsIGZhbGxiYWNrOiBzdHJpbmcpOiBzdHJpbmcgPT4ge1xyXG4gICAgY29uc3QgdmFsdWUgPSBvYmpba2V5XVxyXG4gICAgcmV0dXJuIHR5cGVvZiB2YWx1ZSA9PT0gJ3N0cmluZycgPyB2YWx1ZS50cmltKCkgOiBmYWxsYmFja1xyXG4gIH1cclxuICBjb25zdCBwaWNrQm9vbGVhbiA9IChvYmo6IFJlY29yZDxzdHJpbmcsIHVua25vd24+LCBrZXk6IHN0cmluZywgZmFsbGJhY2s6IGJvb2xlYW4pOiBib29sZWFuID0+IHtcclxuICAgIGNvbnN0IHZhbHVlID0gb2JqW2tleV1cclxuICAgIHJldHVybiB0eXBlb2YgdmFsdWUgPT09ICdib29sZWFuJyA/IHZhbHVlIDogZmFsbGJhY2tcclxuICB9XHJcbiAgY29uc3QgcGlja1BvcnQgPSAob2JqOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiwga2V5OiBzdHJpbmcsIGZhbGxiYWNrOiBudW1iZXIpOiBudW1iZXIgPT4ge1xyXG4gICAgcmV0dXJuIGFzUG9ydChvYmpba2V5XSwgZmFsbGJhY2spXHJcbiAgfVxyXG4gIGNvbnN0IHNub3dsdW1hID0gKHNyYy5zbm93bHVtYSAmJiB0eXBlb2Ygc3JjLnNub3dsdW1hID09PSAnb2JqZWN0JyA/IHNyYy5zbm93bHVtYSA6IHt9KSBhcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPlxyXG4gIGNvbnN0IGF1dG9TdGFydCA9IHBpY2tCb29sZWFuKHNub3dsdW1hLCAnYXV0b1N0YXJ0JywgYmFzZS5zbm93bHVtYS5hdXRvU3RhcnQpXHJcbiAgcmV0dXJuIHtcclxuICAgIGJvdFFROiBwaWNrKHNyYywgJ2JvdFFRJywgYmFzZS5ib3RRUSksXHJcbiAgICB1c2VyUVE6IHBpY2soc3JjLCAndXNlclFRJywgYmFzZS51c2VyUVEpLFxyXG4gICAgLy8gXHU4MUVBXHU1MkE4XHU2M0E1XHU1MTY1XHU0RjlEXHU4RDU2IFNub3dMdW1hIFx1NTcyOFx1OEZEMFx1ODg0Q1x1RkYxQVx1NkNBMVx1NUYwMFx1ODFFQVx1NTJBOFx1NTQyRlx1NTJBOFx1NjVGNlx1OEZEOVx1NEUyQVx1NUYwMFx1NTE3M1x1NkNBMVx1NjcwOVx1NjEwRlx1NEU0OVx1RkYwQ1x1N0VERlx1NEUwMFx1NjUzNlx1NjIxMCBmYWxzZVxyXG4gICAgYXV0b0F0dGFjaDogYXV0b1N0YXJ0ID8gcGlja0Jvb2xlYW4oc3JjLCAnYXV0b0F0dGFjaCcsIGJhc2UuYXV0b0F0dGFjaCkgOiBmYWxzZSxcclxuICAgIHNub3dsdW1hOiB7XHJcbiAgICAgIGRpcjogcGljayhzbm93bHVtYSwgJ2RpcicsIGJhc2Uuc25vd2x1bWEuZGlyKSxcclxuICAgICAgYXV0b1N0YXJ0LFxyXG4gICAgICB3ZWJ1aVBvcnQ6IHBpY2tQb3J0KHNub3dsdW1hLCAnd2VidWlQb3J0JywgYmFzZS5zbm93bHVtYS53ZWJ1aVBvcnQpLFxyXG4gICAgICB3ZWJ1aVBhc3N3b3JkOiBwaWNrKHNub3dsdW1hLCAnd2VidWlQYXNzd29yZCcsIGJhc2Uuc25vd2x1bWEud2VidWlQYXNzd29yZCksXHJcbiAgICAgIHBhc3N3b3JkQXV0bzogcGlja0Jvb2xlYW4oc25vd2x1bWEsICdwYXNzd29yZEF1dG8nLCBiYXNlLnNub3dsdW1hLnBhc3N3b3JkQXV0byksXHJcbiAgICB9LFxyXG4gIH1cclxufVxyXG5cclxuLyoqXHJcbiAqIFx1OEJGQlx1OTE0RFx1N0Y2RVx1RkYxQVx1NjU4N1x1NEVGNlx1NEUwRFx1NUI1OFx1NTcyOFx1NjIxNlx1NUI1N1x1NkJCNVx1NTc0Rlx1NEU4Nlx1OTBGRFx1OTAwMFx1NTZERVx1OUVEOFx1OEJBNFx1NTAzQ1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTVCOENcdTY1NzRcdTkxNERcdTdGNkVcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBsb2FkQ29uZmlnKCk6IEx1bWFDb25maWcge1xyXG4gIHJldHVybiBub3JtYWxpemVDb25maWcocmVhZEpzb248dW5rbm93bj4oY29uZmlnRmlsZSgpLCBERUZBVUxUX0NPTkZJRykpXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTUxOTlcdTkxNERcdTdGNkVcdUZGMUFcdTUxNDhcdTY1MzZcdTdBODRcdTUxOERcdTg0M0RcdTc2RDhcdUZGMENcdTRGRERcdThCQzFcdTc4QzFcdTc2RDhcdTRFMEFcdTZDMzhcdThGRENcdTY2MkZcdTVCOENcdTY1NzRcdTdFRDNcdTY3ODRcdTMwMDJcclxuICogQHBhcmFtIG5leHQgXHU1Rjg1XHU0RkREXHU1QjU4XHU3Njg0XHU5MTREXHU3RjZFXHVGRjA4XHU1M0VGXHU0RUU1XHU2NjJGXHU0RUZCXHU2MTBGXHU3RUQzXHU2Nzg0XHVGRjA5XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NUI5RVx1OTY0NVx1NTE5OVx1OEZEQlx1NTNCQlx1NzY4NFx1OTE0RFx1N0Y2RVx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIHNhdmVDb25maWcobmV4dDogdW5rbm93bik6IEx1bWFDb25maWcge1xyXG4gIGNvbnN0IGNvbmZpZyA9IG5vcm1hbGl6ZUNvbmZpZyhuZXh0KVxyXG4gIHdyaXRlSnNvbihjb25maWdGaWxlKCksIGNvbmZpZylcclxuICByZXR1cm4gY29uZmlnXHJcbn1cclxuIiwgIi8vIEx1bWEgXHUwMEI3IE9uZUJvdCB2MTEgSFRUUCBcdTUyQThcdTRGNUNcdUZGMUFcdTc2RjRcdThGREUgU25vd0x1bWEgXHU3Njg0IEhUVFAgXHU2M0E1XHU1M0UzXHU1M0QxXHU2RDg4XHU2MDZGXHUzMDAyXHJcbi8vXHJcbi8vIFx1OEZEOVx1OTFDQ1x1NEUwRFx1NUVGQSBXZWJTb2NrZXQgXHU4RkRFXHU2M0E1XHVGRjA4XHU0RThCXHU0RUY2XHU4QkEyXHU5NjA1XHU4RkQ4XHU2Q0ExXHU5MUNEXHU1MTk5XHVGRjA5XHVGRjBDXHU1M0VBXHU1MDVBXHUzMDBDXHU4QzAzXHU0RTAwXHU2QjIxXHU1MkE4XHU0RjVDXHUzMDAxXHU3NzBCXHU4RkQ0XHU1NkRFXHU1MDNDXHUzMDBEXHU4RkQ5XHU0RTAwXHU0RUY2XHU0RThCXHUzMDAyXHJcbi8vIFx1NTczMFx1NTc0MFx1NEUwRSB0b2tlbiBcdTY3NjVcdTgxRUEgU25vd0x1bWEgXHU3Njg0XHU5MTREXHU3RjZFXHVGRjA4XHU4OUMxIHNub3dsdW1hL2RldGVjdC50cyBcdTc2ODQgcmVhZE9uZUJvdEVuZHBvaW50XHVGRjA5XHUzMDAyXHJcblxyXG5pbXBvcnQgdHlwZSB7IE9uZUJvdEVuZHBvaW50IH0gZnJvbSAnLi90eXBlcy5qcydcclxuXHJcbi8qKlxyXG4gKiBcdThDMDNcdTRFMDBcdTZCMjEgT25lQm90IEhUVFAgXHU1MkE4XHU0RjVDXHUzMDAyXHJcbiAqIEBwYXJhbSBlbmRwb2ludCBcdTdGNTFcdTUxNzNcdTU3MzBcdTU3NDBcdUZGMDhcdTVGQzVcdTk4N0JcdTY3MDkgaHR0cFVybFx1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gYWN0aW9uIFx1NTJBOFx1NEY1Q1x1NTQwRFx1RkYwQ1x1NEY4Qlx1NTk4MiBzZW5kX3ByaXZhdGVfbXNnXHUzMDAyXHJcbiAqIEBwYXJhbSBwYXlsb2FkIFx1NTJBOFx1NEY1Q1x1NTNDMlx1NjU3MFx1MzAwMlxyXG4gKiBAcGFyYW0gdGltZW91dE1zIFx1OEQ4NVx1NjVGNlx1RkYwOFx1NkJFQlx1NzlEMlx1RkYwOVx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTdGNTFcdTUxNzNcdThGRDRcdTU2REVcdTc2ODQgSlNPTlx1RkYxQlx1OEZERVx1NEUwRFx1NEUwQSAvIFx1NEUwRFx1NjYyRiBKU09OIFx1NjVGNlx1NjI5Qlx1OTUxOVx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGFzeW5jIGZ1bmN0aW9uIGNhbGxBY3Rpb24oXHJcbiAgZW5kcG9pbnQ6IE9uZUJvdEVuZHBvaW50LFxyXG4gIGFjdGlvbjogc3RyaW5nLFxyXG4gIHBheWxvYWQ6IFJlY29yZDxzdHJpbmcsIHVua25vd24+LFxyXG4gIHRpbWVvdXRNczogbnVtYmVyLFxyXG4pOiBQcm9taXNlPFJlY29yZDxzdHJpbmcsIHVua25vd24+PiB7XHJcbiAgY29uc3QgaGVhZGVyczogUmVjb3JkPHN0cmluZywgc3RyaW5nPiA9IHsgJ2NvbnRlbnQtdHlwZSc6ICdhcHBsaWNhdGlvbi9qc29uJyB9XHJcbiAgaWYgKGVuZHBvaW50Lmh0dHBUb2tlbikgaGVhZGVycy5hdXRob3JpemF0aW9uID0gYEJlYXJlciAke2VuZHBvaW50Lmh0dHBUb2tlbn1gXHJcbiAgY29uc3QgcmVzcG9uc2UgPSBhd2FpdCBmZXRjaChgJHtlbmRwb2ludC5odHRwVXJsLnJlcGxhY2UoL1xcLyskLywgJycpfS8ke2FjdGlvbn1gLCB7XHJcbiAgICBtZXRob2Q6ICdQT1NUJyxcclxuICAgIGhlYWRlcnMsXHJcbiAgICBib2R5OiBKU09OLnN0cmluZ2lmeShwYXlsb2FkKSxcclxuICAgIHNpZ25hbDogQWJvcnRTaWduYWwudGltZW91dCh0aW1lb3V0TXMpLFxyXG4gIH0pXHJcbiAgY29uc3QgdGV4dCA9IGF3YWl0IHJlc3BvbnNlLnRleHQoKVxyXG4gIHRyeSB7XHJcbiAgICBjb25zdCBqc29uID0gSlNPTi5wYXJzZSh0ZXh0KSBhcyB1bmtub3duXHJcbiAgICByZXR1cm4ganNvbiAmJiB0eXBlb2YganNvbiA9PT0gJ29iamVjdCcgPyAoanNvbiBhcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPikgOiB7fVxyXG4gIH0gY2F0Y2gge1xyXG4gICAgdGhyb3cgbmV3IEVycm9yKGBIVFRQICR7cmVzcG9uc2Uuc3RhdHVzfVx1RkYxQVx1N0Y1MVx1NTE3M1x1OEZENFx1NTZERVx1NzY4NFx1NEUwRFx1NjYyRiBKU09OYClcclxuICB9XHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTUzRDZcdTdGNTFcdTUxNzNcdTU0Q0RcdTVFOTRcdTkxQ0NcdTc2ODRcdTRFMDBcdTUzRTVcdThCRERcdUZGMDhcdTU5MzFcdThEMjVcdTY1RjZcdTdFRDlcdTRFM0JcdTRFQkFcdTc3MEJcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIGpzb24gXHU3RjUxXHU1MTczXHU1NENEXHU1RTk0XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1OEJGNFx1NjYwRVx1NjU4N1x1NUI1N1x1RkYxQlx1N0Y1MVx1NTE3M1x1NkNBMVx1N0VEOVx1NUMzMVx1NzUyOFx1OTAxQVx1NzUyOFx1NjNBQVx1OEY5RVx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIGZhaWxUZXh0KGpzb246IFJlY29yZDxzdHJpbmcsIHVua25vd24+KTogc3RyaW5nIHtcclxuICBjb25zdCBtZXNzYWdlID0gdHlwZW9mIGpzb24ubWVzc2FnZSA9PT0gJ3N0cmluZycgPyBqc29uLm1lc3NhZ2UgOiAnJ1xyXG4gIGNvbnN0IHdvcmRpbmcgPSB0eXBlb2YganNvbi53b3JkaW5nID09PSAnc3RyaW5nJyA/IGpzb24ud29yZGluZyA6ICcnXHJcbiAgcmV0dXJuIG1lc3NhZ2UgfHwgd29yZGluZyB8fCAnXHU3RjUxXHU1MTczXHU2Q0ExXHU2NzA5XHU4QkY0XHU2NjBFXHU1MzlGXHU1NkUwJ1xyXG59XHJcblxyXG4vKipcclxuICogXHU2MjhBXHU1MzlGXHU1OUNCXHU5NTE5XHU4QkVGXHU2MkZDXHU2MjEwXHU0RTAwXHU4ODRDXHU1M0VGXHU4QkZCXHU2NTg3XHU2NzJDXHVGRjFBXHU1RTI2XHU5NTE5XHU4QkVGXHU3QzdCXHU1NzhCXHUzMDAxXHU2RDg4XHU2MDZGXHU1NDhDIGNhdXNlXHVGRjA4ZmV0Y2ggXHU3Njg0XHU3NzFGXHU1QjlFXHU1MzlGXHU1NkUwXHU4NUNGXHU1NzI4IGNhdXNlIFx1OTFDQ1x1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gZXJyb3IgY2F0Y2ggXHU1MjMwXHU3Njg0XHU0RUZCXHU2MTBGXHU1MDNDXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NEUwMFx1ODg0Q1x1OEJGNFx1NjYwRVx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIGVycm9yRGV0YWlsKGVycm9yOiB1bmtub3duKTogc3RyaW5nIHtcclxuICBpZiAoIShlcnJvciBpbnN0YW5jZW9mIEVycm9yKSkgcmV0dXJuIFN0cmluZyhlcnJvcilcclxuICBjb25zdCBjYXVzZSA9IChlcnJvciBhcyB7IGNhdXNlPzogdW5rbm93biB9KS5jYXVzZVxyXG4gIGNvbnN0IGNhdXNlVGV4dCA9IGNhdXNlIGluc3RhbmNlb2YgRXJyb3IgPyBjYXVzZS5tZXNzYWdlIDogY2F1c2UgPyBTdHJpbmcoY2F1c2UpIDogJydcclxuICByZXR1cm4gY2F1c2VUZXh0ID8gYCR7ZXJyb3IubmFtZX06ICR7ZXJyb3IubWVzc2FnZX1cdUZGMDhcdTUzOUZcdTU2RTBcdUZGMUEke2NhdXNlVGV4dH1cdUZGMDlgIDogYCR7ZXJyb3IubmFtZX06ICR7ZXJyb3IubWVzc2FnZX1gXHJcbn1cclxuIiwgIi8vIEx1bWEgXHUwMEI3IFNub3dMdW1hIFx1NjhDMFx1NkQ0Qlx1RkYxQVx1NEUzQlx1NEVCQVx1ODFFQVx1NURGMVx1ODlFM1x1NTM4Qlx1NTk3RFx1NzY4NFx1OTBBM1x1NEVGRFx1NTcyOFx1NEUwRFx1NTcyOFx1MzAwMVx1NUI4M1x1NzY4NCBPbmVCb3QgXHU3QUVGXHU1M0UzXHU1NDhDIHRva2VuIFx1NjYyRlx1NTkxQVx1NUMxMVx1MzAwMVx1N0Y1MVx1NTE3M1x1NkQzQlx1NkNBMVx1NkQzQlx1MzAwMlxyXG4vL1xyXG4vLyBcdTUzRUFcdTMwMENcdTc3MEJcdTMwMERcdTRFMERcdTMwMENcdTdCQTFcdTMwMERcdUZGMUFcdTRFMERcdTRFMEJcdThGN0RcdTMwMDFcdTRFMERcdTg5RTNcdTUzOEJcdTMwMDFcdTRFMERcdTU0MkZcdTUyQThcdTMwMDFcdTRFMERcdTY2RkZcdTRFM0JcdTRFQkFcdTU0MENcdTYxMEZcdTUzNEZcdThCQUVcdUZGMDhFVUxBIDUuNCBcdTc2ODRcdThGQjlcdTc1NENcdUZGMDlcdTMwMDJcclxuLy8gXHU1NDJGXHU1MDVDXHUzMDAxXHU2Q0U4XHU1MTY1XHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU2NTNFXHU1NzI4IG1hbmFnZXIudHNcdUZGMDhcdTRFMEJcdTRFMDBcdTk2MzZcdTZCQjVcdUZGMDlcdUZGMENcdThGRDlcdTkxQ0NcdTUzRUFcdTYzRDBcdTRGOUJcdTY3MDBcdTVDMEZcdThGREVcdTYzQTVcdTk1RURcdTczQUZcdTg5ODFcdTc1MjhcdTc2ODRcdThCRkJcdTgwRkRcdTUyOUJcdTMwMDJcclxuXHJcbmltcG9ydCBuZXQgZnJvbSAnbm9kZTpuZXQnXHJcbmltcG9ydCB7IGV4aXN0c1N5bmMsIHJlYWRGaWxlU3luYyB9IGZyb20gJ25vZGU6ZnMnXHJcbmltcG9ydCB7IGpvaW4gfSBmcm9tICdub2RlOnBhdGgnXHJcblxyXG5pbXBvcnQgeyByZWdpc3RlclNlY3JldCB9IGZyb20gJy4uLy4uL2NvcmUvcmVkYWN0LmpzJ1xyXG5pbXBvcnQgdHlwZSB7IE9uZUJvdEVuZHBvaW50IH0gZnJvbSAnLi4vdHlwZXMuanMnXHJcblxyXG4vKiogU25vd0x1bWEgXHU3Njg0XHU0RTBCXHU4RjdEXHU1NzMwXHU1NzQwXHVGRjFBXHU5NzYyXHU2NzdGXHU0RTBBXHU3RUQ5XHU0RTNCXHU0RUJBXHU2MzA3XHU4REVGXHU3NTI4XHUzMDAyICovXHJcbmV4cG9ydCBjb25zdCBET1dOTE9BRF9QQUdFID0gJ2h0dHBzOi8vZ2l0aHViLmNvbS9Tbm93THVtYS9Tbm93THVtYS9yZWxlYXNlcy9sYXRlc3QnXHJcblxyXG4vKiogXHU1Qjg5XHU4OEM1XHU2OEMwXHU2RDRCXHU3RUQzXHU2NzlDXHVGRjFBXHU1QjU3XHU2QkI1XHU2MDUyXHU1QjlBXHU1QjU4XHU1NzI4XHVGRjBDXHU4OEM1XHU2Q0ExXHU4OEM1XHU3NzBCIGluc3RhbGxlZFx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIEluc3RhbGxJbmZvIHtcclxuICAvKiogXHU3NkVFXHU1RjU1XHU5MUNDXHU2NzA5XHU2Q0ExXHU2NzA5IGluZGV4Lm1qc1x1MzAwMiAqL1xyXG4gIGluc3RhbGxlZDogYm9vbGVhblxyXG4gIC8qKiBcdTZDQTFcdTg4QzUgLyBcdTg4QzVcdTVGOTdcdTRFMERcdTVCRjlcdTc2ODRcdTUzOUZcdTU2RTBcdUZGMUJcdTg4QzVcdTU5N0RcdTRFODZcdTY2MkZcdTdBN0FcdTRFMzJcdTMwMDIgKi9cclxuICByZWFzb246IHN0cmluZ1xyXG4gIC8qKiBcdTg5QzRcdTgzMDNcdTUzMTZcdTU0MEVcdTc2ODRcdTc2RUVcdTVGNTVcdThERUZcdTVGODRcdTMwMDIgKi9cclxuICBkaXI6IHN0cmluZ1xyXG4gIC8qKiBcdTUxNjVcdTUzRTNcdTY1ODdcdTRFRjZcdTdFRERcdTVCRjlcdThERUZcdTVGODRcdTMwMDIgKi9cclxuICBlbnRyeTogc3RyaW5nXHJcbiAgLyoqIFx1ODFFQVx1NUUyNlx1NzY4NCBub2RlLmV4ZVx1RkYxQlx1N0E3QSA9IFx1NzUyOFx1NUJCRlx1NEUzQlx1OEZEQlx1N0EwQlx1NzY4NCBOb2RlIFx1NTQyRlx1NTJBOFx1MzAwMiAqL1xyXG4gIG5vZGVFeGU6IHN0cmluZ1xyXG4gIC8qKiBcdTcyNDhcdTY3MkNcdTUzRjdcdUZGMENcdThCRkJcdTRFMERcdTUyMzBcdTVDMzFcdTY2MkYgJz8nXHUzMDAyICovXHJcbiAgdmVyc2lvbjogc3RyaW5nXHJcbn1cclxuXHJcbi8qKiBcdTRFQ0UgU25vd0x1bWEgXHU5MTREXHU3RjZFXHU5MUNDXHU4QkZCXHU1MUZBXHU2NzY1XHU3Njg0XHU3RjUxXHU1MTczXHU1NzMwXHU1NzQwXHVGRjA4XHU1RTI2IGZvdW5kIFx1ODg2OFx1NzkzQVx1ODFGM1x1NUMxMVx1OEJGQlx1NTIzMFx1NEUwMFx1NEUyQVx1RkYwOVx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIERldGVjdGVkRW5kcG9pbnQgZXh0ZW5kcyBPbmVCb3RFbmRwb2ludCB7XHJcbiAgZm91bmQ6IGJvb2xlYW5cclxufVxyXG5cclxuLyoqXHJcbiAqIFx1OEJGQiBKU09OIFx1NjU4N1x1NEVGNlx1RkYwQ1x1NTc0Rlx1NjM4OVx1NUMzMVx1OEZENFx1NTZERSBudWxsXHVGRjA4U25vd0x1bWEgXHU3Njg0XHU5MTREXHU3RjZFXHU1M0VGXHU4MEZEXHU4OEFCXHU0RUJBXHU2MjRCXHU2NTM5XHU4RkM3XHVGRjA5XHUzMDAyXHJcbiAqIEBwYXJhbSBmaWxlIFx1NjU4N1x1NEVGNlx1OERFRlx1NUY4NFx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTg5RTNcdTY3OTBcdTdFRDNcdTY3OUNcdTYyMTYgbnVsbFx1MzAwMlxyXG4gKi9cclxuZnVuY3Rpb24gcmVhZEpzb25TYWZlKGZpbGU6IHN0cmluZyk6IHVua25vd24ge1xyXG4gIHRyeSB7XHJcbiAgICBsZXQgdGV4dCA9IHJlYWRGaWxlU3luYyhmaWxlLCAndXRmOCcpXHJcbiAgICBpZiAodGV4dC5jaGFyQ29kZUF0KDApID09PSAweGZlZmYpIHRleHQgPSB0ZXh0LnNsaWNlKDEpXHJcbiAgICByZXR1cm4gSlNPTi5wYXJzZSh0ZXh0KVxyXG4gIH0gY2F0Y2gge1xyXG4gICAgcmV0dXJuIG51bGxcclxuICB9XHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTUzRDZcdTVCRjlcdThDNjFcdTRFMEFcdTc2ODRcdTY3RDBcdTRFMkFcdTVCNTBcdTVCRjlcdThDNjFcdUZGMDhcdTRFMERcdTY2MkZcdTVCRjlcdThDNjFcdTVDMzFcdTdFRDlcdTdBN0FcdTVCRjlcdThDNjFcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIHZhbHVlIFx1NjcyQVx1NzdFNVx1NTAzQ1x1MzAwMlxyXG4gKiBAcGFyYW0ga2V5IFx1OTUyRVx1NTQwRFx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTVCNTBcdTVCRjlcdThDNjFcdUZGMENcdTRGRERcdThCQzFcdTUzRUZcdTVCODlcdTUxNjhcdThCRkJcdTVDNUVcdTYwMjdcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIG9iamVjdEF0KHZhbHVlOiB1bmtub3duLCBrZXk6IHN0cmluZyk6IFJlY29yZDxzdHJpbmcsIHVua25vd24+IHtcclxuICBpZiAoIXZhbHVlIHx8IHR5cGVvZiB2YWx1ZSAhPT0gJ29iamVjdCcpIHJldHVybiB7fVxyXG4gIGNvbnN0IGNoaWxkID0gKHZhbHVlIGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+KVtrZXldXHJcbiAgcmV0dXJuIGNoaWxkICYmIHR5cGVvZiBjaGlsZCA9PT0gJ29iamVjdCcgPyAoY2hpbGQgYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj4pIDoge31cclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NTNENlx1NUJGOVx1OEM2MVx1NEUwQVx1NzY4NFx1NUI1N1x1N0IyNlx1NEUzMlx1NUI1N1x1NkJCNVx1MzAwMlxyXG4gKiBAcGFyYW0gdmFsdWUgXHU2NzJBXHU3N0U1XHU1MDNDXHUzMDAyXHJcbiAqIEBwYXJhbSBrZXkgXHU5NTJFXHU1NDBEXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NUI1N1x1N0IyNlx1NEUzMlx1RkYxQlx1NEUwRFx1NjYyRlx1NUI1N1x1N0IyNlx1NEUzMlx1NjVGNlx1N0VEOVx1N0E3QVx1NEUzMlx1MzAwMlxyXG4gKi9cclxuZnVuY3Rpb24gc3RyaW5nQXQodmFsdWU6IHVua25vd24sIGtleTogc3RyaW5nKTogc3RyaW5nIHtcclxuICBpZiAoIXZhbHVlIHx8IHR5cGVvZiB2YWx1ZSAhPT0gJ29iamVjdCcpIHJldHVybiAnJ1xyXG4gIGNvbnN0IGNoaWxkID0gKHZhbHVlIGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+KVtrZXldXHJcbiAgcmV0dXJuIHR5cGVvZiBjaGlsZCA9PT0gJ3N0cmluZycgPyBjaGlsZCA6ICcnXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTUzRDZcdTY1NzBcdTdFQzRcdTkxQ0NcdTdCMkNcdTRFMDBcdTRFMkFcdTMwMENlbmFibGUgXHU0RTBEXHU0RTNBIGZhbHNlXHUzMDBEXHU3Njg0XHU1MTQzXHU3RDIwXHVGRjFCXHU5MEZEXHU2Q0ExXHU2NzA5XHU1QzMxXHU5MDAwXHU1NkRFXHU3QjJDXHU0RTAwXHU0RTJBXHU1MTQzXHU3RDIwXHUzMDAyXHJcbiAqIEBwYXJhbSBsaXN0IFx1NjcyQVx1NzdFNVx1NTAzQ1x1RkYwOFx1NjcxRlx1NjcxQlx1NjYyRlx1NjU3MFx1N0VDNFx1RkYwOVx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTYyN0VcdTUyMzBcdTc2ODRcdTUxNDNcdTdEMjBcdUZGMUJcdTZDQTFcdTY3MDlcdTUyMTkgbnVsbFx1MzAwMlxyXG4gKi9cclxuZnVuY3Rpb24gcGlja1NlcnZlcihsaXN0OiB1bmtub3duKTogUmVjb3JkPHN0cmluZywgdW5rbm93bj4gfCBudWxsIHtcclxuICBpZiAoIUFycmF5LmlzQXJyYXkobGlzdCkpIHJldHVybiBudWxsXHJcbiAgY29uc3QgaXRlbXMgPSBsaXN0LmZpbHRlcigoaXRlbSk6IGl0ZW0gaXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj4gPT4gQm9vbGVhbihpdGVtKSAmJiB0eXBlb2YgaXRlbSA9PT0gJ29iamVjdCcpXHJcbiAgcmV0dXJuIGl0ZW1zLmZpbmQoKGl0ZW0pID0+IGl0ZW0uZW5hYmxlICE9PSBmYWxzZSkgPz8gaXRlbXNbMF0gPz8gbnVsbFxyXG59XHJcblxyXG4vKipcclxuICogXHU2OEMwXHU2RDRCIFNub3dMdW1hIFx1NjYyRlx1NTQyNlx1ODhDNVx1NTk3RFx1MzAwMlxyXG4gKiBAcGFyYW0gZGlyIFx1NEUzQlx1NEVCQVx1NTg2Qlx1NzY4NFx1NzZFRVx1NUY1NVx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTY4QzBcdTZENEJcdTdFRDNcdTY3OUNcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBkZXRlY3RJbnN0YWxsKGRpcjogc3RyaW5nKTogSW5zdGFsbEluZm8ge1xyXG4gIGNvbnN0IHRhcmdldCA9IFN0cmluZyhkaXIgfHwgJycpLnRyaW0oKVxyXG4gIGlmICghdGFyZ2V0KSByZXR1cm4geyBpbnN0YWxsZWQ6IGZhbHNlLCByZWFzb246ICdcdThGRDhcdTZDQTFcdTU4NkIgU25vd0x1bWEgXHU3NkVFXHU1RjU1JywgZGlyOiAnJywgZW50cnk6ICcnLCBub2RlRXhlOiAnJywgdmVyc2lvbjogJycgfVxyXG4gIGlmICgvW15cXHgwMC1cXHg3Zl0vLnRlc3QodGFyZ2V0KSkge1xyXG4gICAgcmV0dXJuIHtcclxuICAgICAgaW5zdGFsbGVkOiBmYWxzZSxcclxuICAgICAgcmVhc29uOiAnXHU3NkVFXHU1RjU1XHU5MUNDXHU2NzA5XHU0RTJEXHU2NTg3XHVGRjBDXHU4QkY3XHU2MzYyXHU2MjEwXHU3RUFGXHU4MkYxXHU2NTg3XHU4REVGXHU1Rjg0XHVGRjA4XHU0RjhCXHU1OTgyIEQ6XFxcXFNub3dMdW1hXHVGRjA5JyxcclxuICAgICAgZGlyOiB0YXJnZXQsXHJcbiAgICAgIGVudHJ5OiAnJyxcclxuICAgICAgbm9kZUV4ZTogJycsXHJcbiAgICAgIHZlcnNpb246ICcnLFxyXG4gICAgfVxyXG4gIH1cclxuICBjb25zdCBlbnRyeSA9IGpvaW4odGFyZ2V0LCAnaW5kZXgubWpzJylcclxuICBpZiAoIWV4aXN0c1N5bmMoZW50cnkpKSB7XHJcbiAgICByZXR1cm4ge1xyXG4gICAgICBpbnN0YWxsZWQ6IGZhbHNlLFxyXG4gICAgICByZWFzb246IGBcdTU3MjggJHt0YXJnZXR9IFx1OTFDQ1x1NkNBMVx1NjI3RVx1NTIzMCBpbmRleC5tanNcdUZGMENcdThCRjdcdTc4NkVcdThCQTQgU25vd0x1bWEgXHU3NkVFXHU1RjU1XHU0RjREXHU3RjZFYCxcclxuICAgICAgZGlyOiB0YXJnZXQsXHJcbiAgICAgIGVudHJ5OiAnJyxcclxuICAgICAgbm9kZUV4ZTogJycsXHJcbiAgICAgIHZlcnNpb246ICcnLFxyXG4gICAgfVxyXG4gIH1cclxuICBjb25zdCBub2RlRXhlID0gam9pbih0YXJnZXQsICdub2RlLmV4ZScpXHJcbiAgY29uc3QgcmVsZWFzZSA9IHJlYWRKc29uU2FmZShqb2luKHRhcmdldCwgJ3JlbGVhc2UuanNvbicpKVxyXG4gIGNvbnN0IHBrZyA9IHJlYWRKc29uU2FmZShqb2luKHRhcmdldCwgJ3BhY2thZ2UuanNvbicpKVxyXG4gIGNvbnN0IHZlcnNpb24gPSBzdHJpbmdBdChyZWxlYXNlLCAndmVyc2lvbicpIHx8IHN0cmluZ0F0KHBrZywgJ3ZlcnNpb24nKSB8fCAnPydcclxuICByZXR1cm4geyBpbnN0YWxsZWQ6IHRydWUsIHJlYXNvbjogJycsIGRpcjogdGFyZ2V0LCBlbnRyeSwgbm9kZUV4ZTogZXhpc3RzU3luYyhub2RlRXhlKSA/IG5vZGVFeGUgOiAnJywgdmVyc2lvbiB9XHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTRFQ0UgU25vd0x1bWEgXHU3Njg0XHU5MTREXHU3RjZFXHU5MUNDXHU4QkZCXHU1MUZBXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU3Njg0IE9uZUJvdCBIVFRQIC8gV1MgXHU1NzMwXHU1NzQwXHU0RTBFIHRva2VuXHUzMDAyXHJcbiAqIFx1NTM1NVx1NTNGN1x1ODk4Nlx1NzZENlx1NjU4N1x1NEVGNiBvbmVib3RfPHVpbj4uanNvbiBcdTkxQ0MgbW9kZT1zbmFwc2hvdCBcdTY1RjZcdTg4NjhcdTc5M0FcdTMwMENcdTY1NzRcdTRFRkRcdTVGRUJcdTcxNjdcdTMwMERcdUZGMENcdTRFMERcdTUxOERcdTU0OENcdTUxNjhcdTVDNDBcdTUzRTBcdTUyQTBcdTMwMDJcclxuICogQHBhcmFtIGRpciBTbm93THVtYSBcdTc2RUVcdTVGNTVcdTMwMDJcclxuICogQHBhcmFtIHVpbiBcdTY3M0FcdTU2NjhcdTRFQkEgUVEgXHU1M0Y3XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NTczMFx1NTc0MFx1RkYxQlx1NEUwMFx1NEUyQVx1OTBGRFx1NkNBMVx1OEJGQlx1NTIzMFx1NjVGNiBmb3VuZD1mYWxzZVx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIHJlYWRPbmVCb3RFbmRwb2ludChkaXI6IHN0cmluZywgdWluOiBzdHJpbmcpOiBEZXRlY3RlZEVuZHBvaW50IHtcclxuICBjb25zdCBjZmdEaXIgPSBqb2luKFN0cmluZyhkaXIgfHwgJycpLnRyaW0oKSwgJ2NvbmZpZycpXHJcbiAgY29uc3QgZ2xvYmFsID0gcmVhZEpzb25TYWZlKGpvaW4oY2ZnRGlyLCAnb25lYm90Lmpzb24nKSlcclxuICBjb25zdCBwZXIgPSByZWFkSnNvblNhZmUoam9pbihjZmdEaXIsIGBvbmVib3RfJHtTdHJpbmcodWluIHx8ICcnKS50cmltKCl9Lmpzb25gKSlcclxuICBjb25zdCBzbmFwc2hvdCA9IHN0cmluZ0F0KHBlciwgJ21vZGUnKSA9PT0gJ3NuYXBzaG90J1xyXG4gIGNvbnN0IHNvdXJjZXMgPSBzbmFwc2hvdCA/IFtwZXJdIDogW2dsb2JhbCwgcGVyXS5maWx0ZXIoKGl0ZW0pID0+IGl0ZW0gIT09IG51bGwpXHJcbiAgbGV0IGh0dHA6IFJlY29yZDxzdHJpbmcsIHVua25vd24+IHwgbnVsbCA9IG51bGxcclxuICBsZXQgd3M6IFJlY29yZDxzdHJpbmcsIHVua25vd24+IHwgbnVsbCA9IG51bGxcclxuICBmb3IgKGNvbnN0IHNvdXJjZSBvZiBzb3VyY2VzKSB7XHJcbiAgICBjb25zdCBuZXR3b3JrcyA9IG9iamVjdEF0KHNvdXJjZSwgJ25ldHdvcmtzJylcclxuICAgIGNvbnN0IGZvdW5kSHR0cCA9IHBpY2tTZXJ2ZXIobmV0d29ya3MuaHR0cFNlcnZlcnMpXHJcbiAgICBjb25zdCBmb3VuZFdzID0gcGlja1NlcnZlcihuZXR3b3Jrcy53c1NlcnZlcnMpXHJcbiAgICBpZiAoZm91bmRIdHRwKSBodHRwID0gZm91bmRIdHRwXHJcbiAgICBpZiAoZm91bmRXcykgd3MgPSBmb3VuZFdzXHJcbiAgfVxyXG4gIGNvbnN0IGh0dHBTZXJ2ZXI6IFJlY29yZDxzdHJpbmcsIHVua25vd24+IHwgbnVsbCA9IGh0dHBcclxuICBjb25zdCB3c1NlcnZlcjogUmVjb3JkPHN0cmluZywgdW5rbm93bj4gfCBudWxsID0gd3NcclxuXHJcbiAgLyoqXHJcbiAgICogXHU3NkQxXHU1NDJDXHU1NzI4IDAuMC4wLjAgLyA6OiBcdTY1RjZcdTYzNjJcdTYyMTBcdTY3MkNcdTY3M0FcdTU2REVcdTczQUZcdTU3MzBcdTU3NDBcdTMwMDJcclxuICAgKiBAcGFyYW0gc2VydmVyIFx1OTE0RFx1N0Y2RVx1OTFDQ1x1NzY4NFx1NjcwRFx1NTJBMVx1OTg3OVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NTNFRlx1NzUyOFx1NEU4RVx1OEZERVx1NjNBNVx1NzY4NCBob3N0XHUzMDAyXHJcbiAgICovXHJcbiAgY29uc3QgaG9zdE9mID0gKHNlcnZlcjogUmVjb3JkPHN0cmluZywgdW5rbm93bj4gfCBudWxsKTogc3RyaW5nID0+IHtcclxuICAgIGNvbnN0IGhvc3QgPSBzdHJpbmdBdChzZXJ2ZXIsICdob3N0JylcclxuICAgIHJldHVybiAhaG9zdCB8fCBob3N0ID09PSAnMC4wLjAuMCcgfHwgaG9zdCA9PT0gJzo6JyA/ICcxMjcuMC4wLjEnIDogaG9zdFxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU1M0Q2XHU2NzBEXHU1MkExXHU5ODc5XHU5MUNDXHU3Njg0XHU3QUVGXHU1M0UzXHVGRjA4XHU1M0VGXHU4MEZEXHU2NjJGXHU2NTcwXHU1QjU3XHU2MjE2XHU1QjU3XHU3QjI2XHU0RTMyXHVGRjA5XHUzMDAyXHJcbiAgICogQHBhcmFtIHNlcnZlciBcdTkxNERcdTdGNkVcdTkxQ0NcdTc2ODRcdTY3MERcdTUyQTFcdTk4NzlcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTdBRUZcdTUzRTNcdTVCNTdcdTdCMjZcdTRFMzJcdUZGMUJcdThCRkJcdTRFMERcdTUyMzBcdTdFRDlcdTdBN0FcdTRFMzJcdTMwMDJcclxuICAgKi9cclxuICBjb25zdCBwb3J0T2YgPSAoc2VydmVyOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiB8IG51bGwpOiBzdHJpbmcgPT4ge1xyXG4gICAgaWYgKCFzZXJ2ZXIpIHJldHVybiAnJ1xyXG4gICAgY29uc3QgcG9ydCA9IHNlcnZlci5wb3J0XHJcbiAgICByZXR1cm4gdHlwZW9mIHBvcnQgPT09ICdudW1iZXInID8gU3RyaW5nKHBvcnQpIDogdHlwZW9mIHBvcnQgPT09ICdzdHJpbmcnID8gcG9ydCA6ICcnXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTUzRDZcdTY3MERcdTUyQTFcdTk4NzlcdTkxQ0NcdTc2ODQgcGF0aFx1RkYwOCcvJyBcdTdCNDlcdTRFOEVcdTZDQTFcdTY3MDlcdUZGMDlcdTMwMDJcclxuICAgKiBAcGFyYW0gc2VydmVyIFx1OTE0RFx1N0Y2RVx1OTFDQ1x1NzY4NFx1NjcwRFx1NTJBMVx1OTg3OVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NEVFNSAvIFx1NUYwMFx1NTkzNFx1NzY4NFx1OERFRlx1NUY4NFx1NjIxNlx1N0E3QVx1NEUzMlx1MzAwMlxyXG4gICAqL1xyXG4gIGNvbnN0IHBhdGhPZiA9IChzZXJ2ZXI6IFJlY29yZDxzdHJpbmcsIHVua25vd24+IHwgbnVsbCk6IHN0cmluZyA9PiB7XHJcbiAgICBjb25zdCBwYXRoID0gc3RyaW5nQXQoc2VydmVyLCAncGF0aCcpXHJcbiAgICByZXR1cm4gcGF0aCAmJiBwYXRoICE9PSAnLycgPyAocGF0aC5zdGFydHNXaXRoKCcvJykgPyBwYXRoIDogYC8ke3BhdGh9YCkgOiAnJ1xyXG4gIH1cclxuXHJcbiAgY29uc3QgaHR0cFBvcnQgPSBwb3J0T2YoaHR0cFNlcnZlcilcclxuICBjb25zdCB3c1BvcnQgPSBwb3J0T2Yod3NTZXJ2ZXIpXHJcbiAgY29uc3QgaHR0cFRva2VuID0gc3RyaW5nQXQoaHR0cFNlcnZlciwgJ2FjY2Vzc1Rva2VuJylcclxuICBjb25zdCB3c1Rva2VuID0gc3RyaW5nQXQod3NTZXJ2ZXIsICdhY2Nlc3NUb2tlbicpXHJcbiAgcmVnaXN0ZXJTZWNyZXQoaHR0cFRva2VuKVxyXG4gIHJlZ2lzdGVyU2VjcmV0KHdzVG9rZW4pXHJcbiAgcmV0dXJuIHtcclxuICAgIGh0dHBVcmw6IGh0dHBQb3J0ID8gYGh0dHA6Ly8ke2hvc3RPZihodHRwU2VydmVyKX06JHtodHRwUG9ydH0ke3BhdGhPZihodHRwU2VydmVyKX1gIDogJycsXHJcbiAgICB3c1VybDogd3NQb3J0ID8gYHdzOi8vJHtob3N0T2Yod3NTZXJ2ZXIpfToke3dzUG9ydH0ke3BhdGhPZih3c1NlcnZlcil9YCA6ICcnLFxyXG4gICAgaHR0cFRva2VuLFxyXG4gICAgd3NUb2tlbixcclxuICAgIGZvdW5kOiBCb29sZWFuKGh0dHBQb3J0IHx8IHdzUG9ydCksXHJcbiAgfVxyXG59XHJcblxyXG4vKipcclxuICogXHU0RUNFXHU1NzMwXHU1NzQwXHU5MUNDXHU2MkM2IGhvc3QgLyBwb3J0XHVGRjA4XHU2M0EyXHU3QUVGXHU1M0UzXHU3NTI4XHVGRjA5XHUzMDAyXHJcbiAqIEBwYXJhbSB1cmwgaHR0cChzKS93cyhzKSBcdTU3MzBcdTU3NDBcdTMwMDJcclxuICogQHJldHVybnMgaG9zdCBcdTRFMEUgcG9ydFx1RkYxQlx1ODlFM1x1Njc5MFx1NEUwRFx1NTFGQVx1Njc2NVx1N0VEOSBudWxsXHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gZW5kcG9pbnRIb3N0UG9ydCh1cmw6IHN0cmluZyk6IHsgaG9zdDogc3RyaW5nOyBwb3J0OiBudW1iZXIgfSB8IG51bGwge1xyXG4gIHRyeSB7XHJcbiAgICBjb25zdCBwYXJzZWQgPSBuZXcgVVJMKFN0cmluZyh1cmwgfHwgJycpKVxyXG4gICAgY29uc3QgcG9ydCA9IE51bWJlcihwYXJzZWQucG9ydCB8fCAocGFyc2VkLnByb3RvY29sID09PSAnaHR0cHM6JyB8fCBwYXJzZWQucHJvdG9jb2wgPT09ICd3c3M6JyA/IDQ0MyA6IDgwKSlcclxuICAgIHJldHVybiBwYXJzZWQuaG9zdG5hbWUgJiYgcG9ydCA/IHsgaG9zdDogcGFyc2VkLmhvc3RuYW1lLCBwb3J0IH0gOiBudWxsXHJcbiAgfSBjYXRjaCB7XHJcbiAgICByZXR1cm4gbnVsbFxyXG4gIH1cclxufVxyXG5cclxuLyoqXHJcbiAqIFx1OEZEOVx1NEUyQVx1N0FFRlx1NTNFM1x1NzNCMFx1NTcyOFx1ODBGRFx1NEUwRFx1ODBGRFx1OEZERVx1NEUwQVx1RkYwOFx1ODBGRFx1OEZERSA9IFx1NjcwOVx1N0EwQlx1NUU4Rlx1NTcyOFx1NzZEMVx1NTQyQ1x1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gdGFyZ2V0IGhvc3QgXHU0RTBFIHBvcnRcdTMwMDJcclxuICogQHBhcmFtIG9wdGlvbnMudGltZW91dE1zIFx1OEZERVx1NjNBNVx1OEQ4NVx1NjVGNlx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTY2MkZcdTU0MjZcdThGREVcdTVGOTdcdTRFMEFcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBwb3J0T3BlbihcclxuICB0YXJnZXQ6IHsgaG9zdDogc3RyaW5nOyBwb3J0OiBudW1iZXIgfSxcclxuICBvcHRpb25zOiB7IHRpbWVvdXRNcz86IG51bWJlciB9ID0ge30sXHJcbik6IFByb21pc2U8Ym9vbGVhbj4ge1xyXG4gIGNvbnN0IHRpbWVvdXRNcyA9IG9wdGlvbnMudGltZW91dE1zID8/IDgwMFxyXG4gIHJldHVybiBuZXcgUHJvbWlzZTxib29sZWFuPigocmVzb2x2ZSkgPT4ge1xyXG4gICAgbGV0IHNldHRsZWQgPSBmYWxzZVxyXG4gICAgY29uc3Qgc29ja2V0ID0gbmV0LmNvbm5lY3QoeyBob3N0OiB0YXJnZXQuaG9zdCwgcG9ydDogdGFyZ2V0LnBvcnQgfSlcclxuICAgIC8qKlxyXG4gICAgICogXHU2NTM2XHU1QzNFXHVGRjFBXHU0RkREXHU4QkMxXHU1M0VBIHJlc29sdmUgXHU0RTAwXHU2QjIxXHVGRjBDXHU1RTc2XHU5NTAwXHU2QkMxXHU2M0EyXHU2RDRCXHU3NTI4XHU3Njg0XHU4RkRFXHU2M0E1XHUzMDAyXHJcbiAgICAgKiBAcGFyYW0gdmFsdWUgXHU3RUQzXHU2NzlDXHUzMDAyXHJcbiAgICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICAgICAqL1xyXG4gICAgY29uc3QgZmluaXNoID0gKHZhbHVlOiBib29sZWFuKTogdm9pZCA9PiB7XHJcbiAgICAgIGlmIChzZXR0bGVkKSByZXR1cm5cclxuICAgICAgc2V0dGxlZCA9IHRydWVcclxuICAgICAgc29ja2V0LmRlc3Ryb3koKVxyXG4gICAgICByZXNvbHZlKHZhbHVlKVxyXG4gICAgfVxyXG4gICAgc29ja2V0LnNldFRpbWVvdXQodGltZW91dE1zLCAoKSA9PiBmaW5pc2goZmFsc2UpKVxyXG4gICAgc29ja2V0Lm9uY2UoJ2Nvbm5lY3QnLCAoKSA9PiBmaW5pc2godHJ1ZSkpXHJcbiAgICBzb2NrZXQub25jZSgnZXJyb3InLCAoKSA9PiBmaW5pc2goZmFsc2UpKVxyXG4gIH0pXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTdGNTFcdTUxNzNcdTY2MkZcdTRFMERcdTY2MkZcdTc3MUZcdTc2ODRcdTZEM0JcdTc3NDBcdUZGMDhcdTRFMERcdTUzRUFcdTc3MEJcdTdBRUZcdTUzRTNcdUZGMENcdTgwMENcdTY2MkZcdTc3MUZcdTgwRkRcdTU2REVcdTRFMDBcdTZCMjEgT25lQm90IFx1OEJGN1x1NkM0Mlx1RkYwOVx1MzAwMlxyXG4gKiBcdTc1MjhcdTY3NjVcdTUyMjRcdTY1QURcdTMwMENcdTVERjJcdTdFQ0ZcdTY3MDlcdTRFMDBcdTRFMkEgU25vd0x1bWEgXHU1NzI4XHU4REQxXHVGRjBDXHU3NkY0XHU2M0E1XHU1OTBEXHU3NTI4XHUzMDBEXHUzMDAyXHJcbiAqIEBwYXJhbSBlbmRwb2ludCBcdTdGNTFcdTUxNzNcdTU3MzBcdTU3NDBcdTMwMDJcclxuICogQHBhcmFtIG9wdGlvbnMudGltZW91dE1zIFx1OEQ4NVx1NjVGNlx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTY2MkZcdTU0MjZcdTUzRUZcdTc1MjhcdTMwMDJcclxuICovXHJcbmV4cG9ydCBhc3luYyBmdW5jdGlvbiBnYXRld2F5SGVhbHRoeShlbmRwb2ludDogT25lQm90RW5kcG9pbnQsIG9wdGlvbnM6IHsgdGltZW91dE1zPzogbnVtYmVyIH0gPSB7fSk6IFByb21pc2U8Ym9vbGVhbj4ge1xyXG4gIGlmICghZW5kcG9pbnQuaHR0cFVybCkgcmV0dXJuIGZhbHNlXHJcbiAgdHJ5IHtcclxuICAgIGNvbnN0IGhlYWRlcnM6IFJlY29yZDxzdHJpbmcsIHN0cmluZz4gPSB7ICdjb250ZW50LXR5cGUnOiAnYXBwbGljYXRpb24vanNvbicgfVxyXG4gICAgaWYgKGVuZHBvaW50Lmh0dHBUb2tlbikgaGVhZGVycy5hdXRob3JpemF0aW9uID0gYEJlYXJlciAke2VuZHBvaW50Lmh0dHBUb2tlbn1gXHJcbiAgICBjb25zdCByZXNwb25zZSA9IGF3YWl0IGZldGNoKGAke2VuZHBvaW50Lmh0dHBVcmwucmVwbGFjZSgvXFwvKyQvLCAnJyl9L2dldF9sb2dpbl9pbmZvYCwge1xyXG4gICAgICBtZXRob2Q6ICdQT1NUJyxcclxuICAgICAgaGVhZGVycyxcclxuICAgICAgYm9keTogJ3t9JyxcclxuICAgICAgc2lnbmFsOiBBYm9ydFNpZ25hbC50aW1lb3V0KG9wdGlvbnMudGltZW91dE1zID8/IDE1MDApLFxyXG4gICAgfSlcclxuICAgIGNvbnN0IGpzb24gPSAoYXdhaXQgcmVzcG9uc2UuanNvbigpLmNhdGNoKCgpID0+IG51bGwpKSBhcyB7IHN0YXR1cz86IHN0cmluZzsgcmV0Y29kZT86IG51bWJlciB9IHwgbnVsbFxyXG4gICAgcmV0dXJuIEJvb2xlYW4oanNvbiAmJiAoanNvbi5zdGF0dXMgPT09ICdvaycgfHwganNvbi5yZXRjb2RlID09PSAwKSlcclxuICB9IGNhdGNoIHtcclxuICAgIHJldHVybiBmYWxzZVxyXG4gIH1cclxufVxyXG4iLCAiLy8gTHVtYSBcdTAwQjcgU25vd0x1bWEgXHU4RkRCXHU3QTBCXHU3QkExXHU3NDA2ICsgXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU2M0E1XHU1MTY1XHUzMDAyXHJcbi8vXHJcbi8vIFx1MjZBMCBTbm93THVtYSBcdTc2ODQgRVVMQSBcdTdCMkMgNS40IFx1Njc2MVx1RkYxQVx1NjI4QVx1NUI4M1x1MzAwQ1x1NUU3Nlx1NTE2NVx1N0IyQ1x1NEUwOVx1NjVCOVx1NUI4OVx1ODhDNVx1NTMwNVx1NjIxNlx1OTAxQVx1OEZDN1x1ODFFQVx1NTJBOFx1NTMxNlx1ODExQVx1NjcyQ1x1OTBFOFx1N0Y3Mlx1MzAwRFx1OTcwMFx1ODk4MVx1NEY1Q1x1ODAwNVx1NEU2Nlx1OTc2Mlx1NjM4OFx1Njc0M1x1MzAwMlxyXG4vLyAgIFx1NjI0MFx1NEVFNVx1OEZEOVx1OTFDQ1x1NEUwRFx1NEUwQlx1OEY3RFx1MzAwMVx1NEUwRFx1ODlFM1x1NTM4Qlx1MzAwMVx1NEUwRFx1NjZGRlx1NEUzQlx1NEVCQVx1NTQwQ1x1NjEwRlx1NTM0Rlx1OEJBRVx1MjAxNFx1MjAxNFx1NTNFQVx1N0JBMVx1NzQwNlx1NEUzQlx1NEVCQVx1ODFFQVx1NURGMVx1ODhDNVx1NTk3RFx1MzAwMVx1NUU3Nlx1NTcyOFx1NUI4M1x1ODFFQVx1NURGMVx1NzY4NFx1NzU0Q1x1OTc2Mlx1OTFDQ1x1NTQwQ1x1NjEwRlx1OEZDN1x1NTM0Rlx1OEJBRVx1NzY4NFx1OTBBM1x1NEVGRFx1NTI2Rlx1NjcyQ1x1MzAwMlxyXG4vLyBcdTI2QTAgXHU2QzM4XHU4RkRDXHU0RTBEXHU1RjAwIGhvb2tBdXRvTG9hZFx1RkYxQVx1NTNFQVx1N0VEOVx1MzAwQ1x1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1NjI0MFx1NTcyOFx1NzY4NFx1OTBBM1x1NEUyQSBRUSBcdThGREJcdTdBMEJcdTMwMERcdTYyNEJcdTUyQThcdTYzQTVcdTUxNjVcdUZGMENcdTRFM0JcdTRFQkFcdTc2ODRcdTRFM0JcdTUzRjdcdTc4QjBcdTkwRkRcdTRFMERcdTc4QjBcdTMwMDJcclxuLy8gICBcdThCQTRcdTRFMERcdTUxRkFcdThGREJcdTdBMEJcdTc2N0JcdTVGNTVcdTc2ODRcdTY2MkZcdTU0RUFcdTRFMkFcdTUzRjdcdTY1RjZcdTVCODFcdTUzRUZcdTRFMERcdTYzQTVcdTUxNjVcdUZGMUFcdTkwMDBcdTUxRkFcdTc2N0JcdTVGNTVcdTc2ODQgUVEgXHU4RkRCXHU3QTBCXHU4QkE0XHU0RTBEXHU1MUZBXHU1M0Y3XHVGRjBDXHU2M0E1XHU4RkRCXHU1M0JCXHU1M0VBXHU0RjFBXHU1Rjk3XHU1MjMwXHU0RTAwXHU0RTJBXHU4RkRFXHU0RTBEXHU0RTBBXHU3Njg0IGhvb2tcdTMwMDJcclxuXHJcbmltcG9ydCB7IGV4ZWNGaWxlLCBzcGF3biB9IGZyb20gJ25vZGU6Y2hpbGRfcHJvY2VzcydcclxuaW1wb3J0IHR5cGUgeyBDaGlsZFByb2Nlc3MgfSBmcm9tICdub2RlOmNoaWxkX3Byb2Nlc3MnXHJcbmltcG9ydCB7IHJhbmRvbUJ5dGVzIH0gZnJvbSAnbm9kZTpjcnlwdG8nXHJcbmltcG9ydCB7IGV4aXN0c1N5bmMsIHVubGlua1N5bmMgfSBmcm9tICdub2RlOmZzJ1xyXG5pbXBvcnQgeyBqb2luIH0gZnJvbSAnbm9kZTpwYXRoJ1xyXG5cclxuaW1wb3J0IHR5cGUgeyBMb2dTaW5rIH0gZnJvbSAnLi4vLi4vY29yZS9sb2dnZXIuanMnXHJcbmltcG9ydCB0eXBlIHsgT25lQm90RW5kcG9pbnQgfSBmcm9tICcuLi90eXBlcy5qcydcclxuaW1wb3J0IHsgZGV0ZWN0SW5zdGFsbCwgZW5kcG9pbnRIb3N0UG9ydCwgZ2F0ZXdheUhlYWx0aHksIHBvcnRPcGVuIH0gZnJvbSAnLi9kZXRlY3QuanMnXHJcbmltcG9ydCB7IGNyZWF0ZVNub3dMdW1hV2ViVWksIFNub3dMdW1hV2ViVWlFcnJvciB9IGZyb20gJy4vd2VidWkuanMnXHJcbmltcG9ydCB0eXBlIHsgU25vd0x1bWFQcm9jZXNzLCBTbm93THVtYVdlYlVpIH0gZnJvbSAnLi93ZWJ1aS5qcydcclxuXHJcbi8qKiBcdTU0MkZcdTUyQTggLyBcdTYzQTVcdTUxNjVcdTc2ODRcdTdFRDNcdTY3OUNcdUZGMUFcdTdFRDlcdTk3NjJcdTY3N0ZcdTc2ODRcdTRFMDBcdTUzRTVcdThCRERcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBTbm93THVtYVJlc3VsdCB7XHJcbiAgLyoqIFx1NTJBOFx1NEY1Q1x1NjYyRlx1NTQyNlx1NjIxMFx1NTI5Rlx1MzAwMiAqL1xyXG4gIG9rOiBib29sZWFuXHJcbiAgLyoqIFx1OTc2Mlx1NTQxMVx1NEUzQlx1NEVCQVx1NzY4NFx1OEJGNFx1NjYwRVx1MzAwMiAqL1xyXG4gIG1lc3NhZ2U6IHN0cmluZ1xyXG59XHJcblxyXG4vKiogXHU0RTAwXHU2QjIxXHUzMDBDXHU2M0E1XHU1MTY1XHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHUzMDBEXHU3Njg0XHU3RUQzXHU4QkJBXHVGRjA4XHU5NzYyXHU2NzdGXHU1QzU1XHU3OTNBXHU2NUY2XHU5NUY0XHU3RUJGXHU3NTI4XHVGRjA5XHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgQXR0YWNoUmVzdWx0IGV4dGVuZHMgU25vd0x1bWFSZXN1bHQge1xyXG4gIC8qKiBcdTZCRUJcdTc5RDJcdTY1RjZcdTk1RjRcdTYyMzNcdTMwMDIgKi9cclxuICBhdDogbnVtYmVyXHJcbn1cclxuXHJcbi8qKiBcdTYzMTFcdTkwMDlcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdThGREJcdTdBMEJcdTc2ODRcdTdFRDNcdThCQkFcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBCb3RQcm9jZXNzUGljayB7XHJcbiAgLyoqIFx1OTAwOVx1NEUyRFx1NzY4NFx1OEZEQlx1N0EwQlx1RkYxQm51bGwgPSBcdTZDQTFcdTZDRDVcdTVCODlcdTUxNjhcdTU3MzBcdTkwMDlcdTMwMDIgKi9cclxuICBwcm9jOiBTbm93THVtYVByb2Nlc3MgfCBudWxsXHJcbiAgLyoqIFx1NkNBMVx1OTAwOVx1NEUyRFx1NjVGNlx1NzY4NFx1NTM5Rlx1NTZFMFx1RkYwOFx1N0VEOVx1NEUzQlx1NEVCQVx1NzcwQlx1RkYwOVx1MzAwMiAqL1xyXG4gIHJlYXNvbjogc3RyaW5nXHJcbn1cclxuXHJcbi8qKiBcdTdCQTFcdTc0MDYgU25vd0x1bWEgXHU5NzAwXHU4OTgxXHU3Njg0XHU1OTE2XHU5MEU4XHU4RjkzXHU1MTY1XHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgU25vd0x1bWFNYW5hZ2VyT3B0aW9ucyB7XHJcbiAgLyoqIFx1NEUzQlx1NEVCQVx1NTg2Qlx1NzY4NCBTbm93THVtYSBcdTc2RUVcdTVGNTVcdUZGMDhcdTczQjBcdTUzRDZcdUZGMUFcdTk3NjJcdTY3N0ZcdTY1MzlcdTkxNERcdTdGNkVcdTU0MEVcdTRFMERcdTc1MjhcdTkxQ0RcdTVFRkFcdTdCQTFcdTc0MDZcdTU2NjhcdUZGMDlcdTMwMDIgKi9cclxuICBkaXI6ICgpID0+IHN0cmluZ1xyXG4gIC8qKiBcdTYzQTdcdTUyMzZcdTUzRjBcdTdBRUZcdTUzRTNcdTMwMDIgKi9cclxuICBwb3J0OiAoKSA9PiBudW1iZXJcclxuICAvKiogXHU2M0E3XHU1MjM2XHU1M0YwXHU1QkM2XHU3ODAxXHUzMDAyICovXHJcbiAgcGFzc3dvcmQ6ICgpID0+IHN0cmluZ1xyXG4gIC8qKiBcdTRGRERcdTVCNThcdUZGMDhcdTYyMTZcdTY1MzlcdTYzODlcdUZGMDlcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQzZcdTc4MDFcdUZGMUJhdXRvPXRydWUgXHU4ODY4XHU3OTNBXHU2NjJGXHU2M0QyXHU0RUY2XHU4MUVBXHU1MkE4XHU3NTFGXHU2MjEwXHU3Njg0XHUzMDAyICovXHJcbiAgc2F2ZVBhc3N3b3JkOiAocHc6IHN0cmluZywgYXV0bzogYm9vbGVhbikgPT4gdm9pZFxyXG4gIC8qKiBcdTY3M0FcdTU2NjhcdTRFQkEgUVEgXHU1M0Y3XHVGRjA4XHU1M0VBXHU3RUQ5XHU1QjgzXHU2M0E1XHU1MTY1XHVGRjA5XHUzMDAyICovXHJcbiAgYm90UVE6ICgpID0+IHN0cmluZ1xyXG4gIC8qKiBcdTVGNTNcdTUyNERcdTc1MUZcdTY1NDhcdTc2ODQgT25lQm90IFx1NTczMFx1NTc0MFx1RkYwOFx1NTIyNFx1NjVBRFx1MzAwQ1x1NURGMlx1N0VDRlx1NjcwOVx1NUI5RVx1NEY4Qlx1NTcyOFx1OEREMVx1MzAwRFx1NzUyOFx1RkYwOVx1MzAwMiAqL1xyXG4gIGVuZHBvaW50OiAoKSA9PiBPbmVCb3RFbmRwb2ludFxyXG4gIC8qKiBcdTY1RTVcdTVGRDdcdTUxRkFcdTUzRTNcdUZGMDhzbm93bHVtYSBcdTUzM0FcdTU3REZcdUZGMDlcdTMwMDIgKi9cclxuICBsb2c6IExvZ1NpbmtcclxufVxyXG5cclxuLyoqIFx1NUJGOVx1NTkxNlx1NjZCNFx1OTczMlx1NzY4NFx1N0JBMVx1NzQwNlx1NTY2OFx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIFNub3dMdW1hTWFuYWdlciB7XHJcbiAgLyoqIFx1NzNCMFx1NTcyOFx1NjcwOVx1NkNBMVx1NjcwOVx1NTcyOFx1OEZEMFx1ODg0Q1x1RkYwOFx1NjNBN1x1NTIzNlx1NTNGMFx1ODBGRFx1NTZERVx1OEJERFx1RkYwQ1x1NjIxNlx1N0FFRlx1NTNFM1x1NTcyOFx1NzZEMVx1NTQyQ1x1RkYwQ1x1NjIxNlx1NjNEMlx1NEVGNlx1NTQyRlx1NTJBOFx1NzY4NFx1OEZEQlx1N0EwQlx1OEZEOFx1NkQzQlx1Nzc0MFx1RkYwOVx1MzAwMiAqL1xyXG4gIHJ1bm5pbmcoKTogUHJvbWlzZTxib29sZWFuPlxyXG4gIC8qKiBcdTU0MkZcdTUyQThcdThCRjdcdTZDNDJcdThGRDhcdTZDQTFcdTdFRDNcdTY3NUZcdUZGMDhcdTk3NjJcdTY3N0ZcdTYyOEFcdTYzMDlcdTk0QUVcdTY2M0VcdTc5M0FcdTYyMTBcdTMwMENcdTZCNjNcdTU3MjhcdTU0MkZcdTUyQThcdTMwMERcdUZGMDlcdTMwMDIgKi9cclxuICBpc1N0YXJ0aW5nKCk6IGJvb2xlYW5cclxuICAvKiogXHU1NDJGXHU1MkE4XHVGRjA4XHU4RkRFXHU3MEI5XHU0RTVGXHU1M0VBXHU0RjFBIHNwYXduIFx1NEUwMFx1NkIyMVx1RkYwOVx1MzAwMiAqL1xyXG4gIHN0YXJ0KCk6IFByb21pc2U8U25vd0x1bWFSZXN1bHQ+XHJcbiAgLyoqIFx1OEJGQiBRUSBcdThGREJcdTdBMEJcdTUyMTdcdTg4NjhcdUZGMDhcdTk3NjJcdTY3N0ZcdTMwMENcdTc3MEJcdTc3MEJcdTY3MDlcdTU0RUFcdTRFOUIgUVEgXHU4RkRCXHU3QTBCXHUzMDBEXHVGRjA5XHUzMDAyICovXHJcbiAgcHJvY2Vzc2VzKCk6IFByb21pc2U8U25vd0x1bWFQcm9jZXNzW10+XHJcbiAgLyoqXHJcbiAgICogXHU4QkE5IFNub3dMdW1hIFx1OTFDRFx1NjVCMFx1NjNBMlx1NkQ0Qlx1NjdEMFx1NEUyQVx1OEZEQlx1N0EwQlx1NzY3Qlx1NUY1NVx1NzY4NFx1OEQyNlx1NTNGN1x1RkYwOFx1NUYzQVx1NTIzNlx1NEY1Q1x1NUU5Rlx1NUI4M1x1NzY4NFx1OEQyNlx1NTNGN1x1N0YxM1x1NUI1OFx1RkYwOVx1MzAwMlxyXG4gICAqIEBwYXJhbSBwaWQgXHU4RkRCXHU3QTBCXHU1M0Y3XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NzAwXHU2NUIwXHU4RkRCXHU3QTBCXHU0RkUxXHU2MDZGXHVGRjFCXHU2M0E3XHU1MjM2XHU1M0YwXHU2Q0ExXHU3RUQ5XHU1NkRFXHU2NzY1XHU2NUY2XHU2NjJGIG51bGxcdTMwMDJcclxuICAgKi9cclxuICByZWZyZXNoUHJvY2VzcyhwaWQ6IG51bWJlcik6IFByb21pc2U8U25vd0x1bWFQcm9jZXNzIHwgbnVsbD5cclxuICAvKiogXHU1M0VBXHU3RUQ5XHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU2M0E1XHU1MTY1XHVGRjFCXHU1MjJCXHU3Njg0XHU1M0Y3XHU0RTBEXHU3OEIwXHUzMDAyXHU0RjIwIHBpZCBcdTY1RjZcdTUzRUFcdTYzQTVcdTUxNjVcdThGRDlcdTRFMDBcdTRFMkFcdThGREJcdTdBMEJcdUZGMDhcdTU0MTFcdTVCRkNcdTkwMTBcdTg4NENcdTYzQTVcdTUxNjVcdTc1MjhcdUZGMDlcdTMwMDIgKi9cclxuICBhdHRhY2hCb3QocGlkPzogbnVtYmVyKTogUHJvbWlzZTxBdHRhY2hSZXN1bHQ+XHJcbiAgLyoqIFx1NjRBNFx1OTUwMFx1NjcwMFx1OEZEMVx1NEUwMFx1NkIyMVx1RkYwOFx1NjIxNlx1NjMwN1x1NUI5QSBwaWRcdUZGMDlcdTc2ODRcdTYzQTVcdTUxNjVcdTMwMDIgKi9cclxuICB1bmxvYWRMYXN0KHBpZD86IG51bWJlcik6IFByb21pc2U8U25vd0x1bWFSZXN1bHQ+XHJcbiAgLyoqXHJcbiAgICogXHU1NDBFXHU1M0YwXHU1QkY5XHU4RDI2XHVGRjA4XHU3NTMxIC9zdGF0dXMgXHU4RjZFXHU4QkUyXHU5QTcxXHU1MkE4XHVGRjA5XHVGRjFBXHU4QkE5XHUzMDBDUVEgXHU1REYyXHU2M0E1XHU1MTY1XHUzMDBEXHU4RERGXHU0RTBBXHU3NzFGXHU1QjlFXHU3MkI2XHU2MDAxXHUzMDAyXHJcbiAgICogU25vd0x1bWEgXHU2Q0ExXHU1NzI4XHU4REQxXHU2NUY2XHU2Q0U4XHU1MTY1XHU5NjhGXHU0RTRCXHU2RDg4XHU1OTMxXHVGRjBDXHU0RjVDXHU1RTlGXHU2NUU3XHU3RUQzXHU4QkJBXHVGRjFCXHU1NzI4XHU4REQxXHU0RTE0XHU2MjRCXHU5MUNDXHU2NzA5XHU2NzA5XHU2NTQ4XHU3NjdCXHU1RjU1IHRva2VuIFx1NjVGNlx1NjgzOFx1NUJGOVx1OEZEQlx1N0EwQlx1NTIxN1x1ODg2OFx1RkYxQVxyXG4gICAqIFx1NTNFQVx1NjI4QVx1MzAwQ1x1OEQyNlx1NTNGN1x1Nzg2RVx1OEJBNFx1NjYyRlx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1MzAwRFx1NzY4NFx1OEZEQlx1N0EwQlx1N0I5N1x1NEY1Q1x1NURGMlx1NjNBNVx1NTE2NVx1RkYxQlx1OEJBNFx1NTFGQVx1Njc2NVx1NEUwRFx1NjYyRlx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1NzY4NFx1N0FDQlx1NTIzQlx1NjRBNFx1OTUwMFx1NkNFOFx1NTE2NVx1RkYxQlxyXG4gICAqIFx1OEJBNFx1NEUwRFx1NTFGQVx1NTNGN1x1NzY4NFx1N0VERFx1NEUwRFx1NTM0N1x1N0VBN1x1NjIxMFx1NURGMlx1NjNBNVx1NTE2NVx1MzAwMlxyXG4gICAqIFx1N0VERFx1NEUwRFx1ODlFNlx1NTNEMVx1NzY3Qlx1NUY1NVx1RkYxQVx1NkNBMSB0b2tlbiBcdTY1RjZcdTUzRUFcdTYzMDlcdThGRDBcdTg4NENcdTcyQjZcdTYwMDFcdTVCRjlcdThEMjZcdTMwMDJcclxuICAgKiBAcGFyYW0gcnVubmluZyBcdTVGNTNcdTUyNERcdTYzQTJcdTZENEJcdTUyMzBcdTc2ODQgU25vd0x1bWEgXHU4RkQwXHU4ODRDXHU3MkI2XHU2MDAxXHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICovXHJcbiAgcmVjb25jaWxlQXR0YWNoKHJ1bm5pbmc6IGJvb2xlYW4pOiBQcm9taXNlPHZvaWQ+XHJcbiAgLyoqIFx1OEZERVx1NEUwQVx1NEU0Qlx1NTQwRVx1NjgzOFx1NUJGOVx1NzY3Qlx1NUY1NVx1NzY4NFx1NTNGN1x1RkYxQVx1NEUwRFx1NjYyRlx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1NUMzMVx1NjRBNFx1OTUwMFx1OTBBM1x1NkIyMVx1NjNBNVx1NTE2NVx1MzAwMiAqL1xyXG4gIGNvbmZpcm1Mb2dpbih1aW46IHN0cmluZyk6IFByb21pc2U8Ym9vbGVhbj5cclxuICAvKiogXHU2NzAwXHU4RkQxXHU0RTAwXHU2QjIxXHU1REYyXHU3N0U1XHU3Njg0XHU2M0E3XHU1MjM2XHU1M0YwXHU3NjdCXHU1RjU1XHU3RUQzXHU4QkJBXHVGRjA4XHU1M0VBXHU4QkZCXHU3RjEzXHU1QjU4XHVGRjBDXHU0RTBEXHU0RjFBXHU4OUU2XHU1M0QxXHU3NjdCXHU1RjU1XHVGRjA5XHUzMDAyICovXHJcbiAgbG9naW5TdGF0ZSgpOiB7IG9rOiBib29sZWFuOyBtZXNzYWdlOiBzdHJpbmc7IGNvZGU6IHN0cmluZyB9XHJcbiAgLyoqIFx1NzNCMFx1NTcyOFx1NUI1OFx1NzY4NFx1NjNBN1x1NTIzNlx1NTNGMFx1NUJDNlx1NzgwMVx1RkYwOFx1OTc2Mlx1Njc3Rlx1MzAwQ1x1NjYzRVx1NzkzQVx1NUJDNlx1NzgwMVx1MzAwRFx1NzUyOFx1RkYwQ1x1NTNFQVx1NTcyOFx1NjcyQ1x1NjczQVx1OTc2Mlx1Njc3Rlx1OTFDQ1x1NzcwQlx1NUY5N1x1NTIzMFx1RkYwOVx1MzAwMiAqL1xyXG4gIHBhc3N3b3JkKCk6IHN0cmluZ1xyXG4gIC8qKiBcdTkxQ0RcdTdGNkVcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQzZcdTc4MDFcdUZGMUFcdTUwNUNcdTYzODkgU25vd0x1bWEgXHUyMTkyIFx1NTIyMFx1NjVFN1x1NTFFRFx1NjM2RSBcdTIxOTIgXHU3NTI4XHU2NUIwXHU1QkM2XHU3ODAxXHU5MUNEXHU1NDJGXHUzMDAyICovXHJcbiAgcmVzZXRQYXNzd29yZCgpOiBQcm9taXNlPFNub3dMdW1hUmVzdWx0PlxyXG4gIC8qKlxyXG4gICAqIFx1ODFFQVx1NjEwOFx1MzAwQ1x1NjNEMlx1NEVGNlx1OTE0RFx1N0Y2RVx1OTFDQ1x1NkNBMVx1NjcwOVx1NjNBN1x1NTIzNlx1NTNGMFx1NUJDNlx1NzgwMVx1MzAwMVx1NEY0NiBTbm93THVtYSBcdThGRDhcdTc1NTlcdTc3NDBcdTY1RTdcdTUxRURcdTYzNkVcdTMwMERcdUZGMUFcclxuICAgKiBcdTY1RTdcdTVCQzZcdTc4MDFcdTVERjJcdTY1RTBcdTRFQ0VcdTVGOTdcdTc3RTVcdUZGMENcdTUzRUFcdTgwRkRcdTUyMjBcdTYzODlcdTY1RTdcdTUxRURcdTYzNkVcdTVFNzZcdTc1MUZcdTYyMTBcdTY1QjBcdTVCQzZcdTc4MDFcdUZGMDhcdTZCNjNcdTU3MjhcdThGRDBcdTg4NENcdTY1RjZcdTRGMUFcdTUxNDhcdTUwNUNcdTYzODlcdTVCODNcdUZGMDlcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY2MkZcdTU0MjZcdTUwNUFcdTRFODZcdTgxRUFcdTYxMDhcdUZGMDh0cnVlIFx1ODg2OFx1NzkzQVx1NjVFN1x1NTFFRFx1NjM2RVx1NURGMlx1NTIyMFx1MzAwMVx1NjVCMFx1NUJDNlx1NzgwMVx1NURGMlx1NEZERFx1NUI1OFx1RkYwQ1x1OTFDRFx1NTQyRiBTbm93THVtYSBcdTU0MEVcdTc1MUZcdTY1NDhcdUZGMDlcdTMwMDJcclxuICAgKi9cclxuICBoZWFsTWlzc2luZ1Bhc3N3b3JkKCk6IFByb21pc2U8Ym9vbGVhbj5cclxuICAvKiogXHU2RTA1XHU3QTdBXHU2NzJDXHU2QjIxXHU0RjFBXHU4QkREXHU3Njg0XHU3RjEzXHU1QjU4XHVGRjA4XHU2M0E1XHU1MTY1XHU3RUQzXHU4QkJBIC8gXHU2NjM1XHU3OUYwIC8gXHU2M0E3XHU1MjM2XHU1M0YwIHRva2VuXHVGRjA5XHVGRjBDXHU0RTBEXHU1MkE4XHU2QjYzXHU1NzI4XHU4RkQwXHU4ODRDXHU3Njg0XHU4RkRCXHU3QTBCXHUzMDAyICovXHJcbiAgcmVzZXQoKTogdm9pZFxyXG4gIC8qKiBcdTYzRDJcdTRFRjZcdTUzNzhcdThGN0RcdTY1RjZcdThDMDNcdTc1MjhcdUZGMUFcdTUzRUFcdTUxNzNcdTYzODlcdTgxRUFcdTVERjFcdTU0MkZcdTUyQThcdTc2ODRcdTkwQTNcdTRFMkFcdThGREJcdTdBMEJcdTMwMDIgKi9cclxuICBkaXNwb3NlKCk6IHZvaWRcclxuICAvKiogXHU2M0QyXHU0RUY2XHU1NDJGXHU1MkE4XHU3Njg0XHU5MEEzXHU0RTJBIFNub3dMdW1hIFx1OEZEQlx1N0EwQlx1RkYwOFx1OTc2Mlx1Njc3Rlx1NjM2RVx1NkI2NFx1NTFCM1x1NUI5QVx1ODk4MVx1NEUwRFx1ODk4MVx1NjYzRVx1NzkzQVx1MzAwQ1x1NTA1Q1x1NkI2Mlx1MzAwRFx1RkYwOVx1MzAwMiAqL1xyXG4gIHJlYWRvbmx5IG93bnNQcm9jZXNzOiBib29sZWFuXHJcbiAgLyoqIFx1NjcwMFx1OEZEMVx1NEUwMFx1NkIyMVx1NjNBNVx1NTE2NVx1NzY4NFx1N0VEM1x1OEJCQVx1MzAwMiAqL1xyXG4gIHJlYWRvbmx5IGxhc3RBdHRhY2g6IEF0dGFjaFJlc3VsdFxyXG4gIC8qKiBcdTY3MDBcdThGRDFcdTRFMDBcdTZCMjFcdTRFQ0VcdThGREJcdTdBMEJcdTUyMTdcdTg4NjhcdTkxQ0NcdThCQTRcdTUyMzBcdTc2ODRcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTY2MzVcdTc5RjBcdUZGMDhcdThGRDhcdTZDQTFcdThCQTRcdTUyMzBcdTVDMzFcdTY2MkZcdTdBN0FcdTRFMzJcdUZGMDlcdTMwMDIgKi9cclxuICByZWFkb25seSBib3ROaWNrbmFtZTogc3RyaW5nXHJcbiAgLyoqIFx1NjNBN1x1NTIzNlx1NTNGMFx1NTczMFx1NTc0MFx1RkYwOFx1OTc2Mlx1Njc3Rlx1MzAwQ1x1NjI1M1x1NUYwMFx1NjNBN1x1NTIzNlx1NTNGMFx1MzAwRFx1NzUyOFx1RkYwOVx1MzAwMiAqL1xyXG4gIHJlYWRvbmx5IHdlYnVpVXJsOiBzdHJpbmdcclxufVxyXG5cclxuLyoqIFx1N0I0OVx1NjNBN1x1NTIzNlx1NTNGMFx1OEQ3N1x1Njc2NVx1NzY4NFx1NjcwMFx1OTU3Rlx1NjVGNlx1OTVGNFx1NEUwRVx1OEY2RVx1OEJFMlx1OTVGNFx1OTY5NFx1RkYwOFx1NkJFQlx1NzlEMlx1RkYwOVx1MzAwMiAqL1xyXG5jb25zdCBTVEFSVF9USU1FT1VUID0gMjAwMDBcclxuY29uc3QgU1RBUlRfSU5URVJWQUwgPSA1MDBcclxuXHJcbi8qKiBcdTYzQTVcdTUxNjVcdTcyQjZcdTYwMDFcdTVCRjlcdThEMjZcdUZGMUFcdThGREJcdTdBMEJcdTUyMTdcdTg4NjhcdTY4MzhcdTVCRjlcdTc2ODRcdTY3MDBcdTVDMEZcdTk1RjRcdTk2OTRcdUZGMDgvc3RhdHVzIFx1NEUyNFx1NzlEMlx1NEUwMFx1OEY2RVx1RkYwQ1x1NTIyQlx1NkJDRlx1OEY2RVx1OTBGRFx1NjI1M1x1NjI3MFx1NjNBN1x1NTIzNlx1NTNGMFx1RkYwOVx1MzAwMiAqL1xyXG5jb25zdCBSRUNPTkNJTEVfSU5URVJWQUwgPSA1MDAwXHJcbi8qKiBcdTYzQTVcdTUxNjVcdTcyQjZcdTYwMDFcdTVCRjlcdThEMjZcdUZGMUFcdTUyMUFcdTYzQTVcdTUxNjVcdTYyMTBcdTUyOUZcdTc2ODRcdTVCQkRcdTk2NTBcdTY3MUZcdUZGMDhcdTZCRUJcdTc5RDJcdUZGMDlcdUZGMENob29rIFx1OEZERVx1NjNBNVx1OEZEOFx1NkNBMVx1NUVGQVx1NTk3RFx1NzY4NFx1OEZEOVx1NTFFMFx1NzlEMlx1NTE4NVx1NTNFQVx1ODg2NVx1NEUwRFx1NEY1Q1x1NUU5Rlx1MzAwMiAqL1xyXG5jb25zdCBSRUNPTkNJTEVfR1JBQ0UgPSAxNTAwMFxyXG5cclxuLyoqIFx1OEY2Q1x1NTNEMSBTbm93THVtYSBcdThGOTNcdTUxRkFcdTY1RjZcdTRGRERcdTc1NTlcdTc2ODRcdTg4NENcdUZGMUFcdTU0NEFcdThCNjYvXHU5NTE5XHU4QkVGXHUzMDAxXHU2M0E1XHU1MTY1XHU2RDQxXHU3QTBCXHVGRjA4SG9va1x1RkYwOVx1MzAwMU9uZUJvdCBcdTcyQjZcdTYwMDFcdTRFMEVcdTU0MkZcdTUyQThcdTY4MDdcdThCQjBcdTMwMDIgKi9cclxuY29uc3QgUkVMQVlfS0VFUCA9IC9cXGIoPzpXQVJOfEVSUk9SfEZBVEFMKVxcYnxcXFtIb29rXFxdfFxcW09uZUJvdFsuXFxdXXxTbm93THVtYSBzdGFydGluZy9cclxuLyoqIFx1N0ZBNFx1NjIxMFx1NTQ1OFx1OTg4NFx1NzBFRFx1NTNFQVx1NTcyOFx1NTkzMVx1OEQyNVx1NjVGNlx1NEZERFx1NzU1OVx1RkYxQWZhaWxlZD0wIFx1NjYyRlx1NEY4Qlx1ODg0Q1x1N0VERlx1OEJBMVx1RkYwQ1x1NkNBMVx1NjcwOVx1NjM5Mlx1OTY5Q1x1NEVGN1x1NTAzQ1x1MzAwMiAqL1xyXG5jb25zdCBSRUxBWV9XQVJNVVBfRkFJTEVEID0gL21lbWJlciB3YXJtdXAgY29tcGxldGVkLipmYWlsZWQ9WzEtOV0vXHJcblxyXG4vKipcclxuICogXHU3QjQ5XHU0RTAwXHU0RTBCXHUzMDAyXHJcbiAqIEBwYXJhbSBtcyBcdTZCRUJcdTc5RDJcdTMwMDJcclxuICogQHJldHVybnMgXHU1MjMwXHU3MEI5XHU1NDBFIHJlc29sdmVcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIHNsZWVwKG1zOiBudW1iZXIpOiBQcm9taXNlPHZvaWQ+IHtcclxuICByZXR1cm4gbmV3IFByb21pc2UoKHJlc29sdmUpID0+IHtcclxuICAgIHNldFRpbWVvdXQocmVzb2x2ZSwgbXMpXHJcbiAgfSlcclxufVxyXG5cclxuLyoqXHJcbiAqIFNub3dMdW1hIFx1NjNBN1x1NTIzNlx1NTNGMFx1NUJDNlx1NzgwMVx1NzY4NFx1NUYzQVx1NUVBNlx1ODk4MVx1NkM0Mlx1RkYwOFx1NTQ4Q1x1NUI4M1x1ODFFQVx1NURGMVx1NzY4NFx1ODlDNFx1NTIxOVx1NEUwMFx1ODFGNFx1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gcHcgXHU1Rjg1XHU2OEMwXHU2N0U1XHU3Njg0XHU1QkM2XHU3ODAxXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NkNBMVx1NkVFMVx1OERCM1x1NzY4NFx1OTBBM1x1NTFFMFx1Njc2MVx1RkYxQlx1N0E3QVx1NjU3MFx1N0VDNCA9IFx1NTQwOFx1NjgzQ1x1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIHBhc3N3b3JkUHJvYmxlbXMocHc6IHN0cmluZyk6IHN0cmluZ1tdIHtcclxuICBjb25zdCB0ZXh0ID0gU3RyaW5nKHB3IHx8ICcnKVxyXG4gIGNvbnN0IHJ1bGVzOiBBcnJheTxbYm9vbGVhbiwgc3RyaW5nXT4gPSBbXHJcbiAgICBbdGV4dC5sZW5ndGggPj0gMTAsICdcdTgxRjNcdTVDMTEgMTAgXHU0RjREJ10sXHJcbiAgICBbL1thLXpdLy50ZXN0KHRleHQpLCAnXHU4OTgxXHU2NzA5XHU1QzBGXHU1MTk5XHU1QjU3XHU2QkNEJ10sXHJcbiAgICBbL1tBLVpdLy50ZXN0KHRleHQpLCAnXHU4OTgxXHU2NzA5XHU1OTI3XHU1MTk5XHU1QjU3XHU2QkNEJ10sXHJcbiAgICBbL1teQS1aYS16MC05XFxzXS8udGVzdCh0ZXh0KSwgJ1x1ODk4MVx1NjcwOVx1N0IyNlx1NTNGN1x1RkYwOFx1NkJENFx1NTk4MiAhIEAgI1x1RkYwOSddLFxyXG4gICAgWyEvXFxzLy50ZXN0KHRleHQpLCAnXHU0RTBEXHU4MEZEXHU2NzA5XHU3QTdBXHU2ODNDJ10sXHJcbiAgXVxyXG4gIHJldHVybiBydWxlcy5maWx0ZXIoKFtva10pID0+ICFvaykubWFwKChbLCB3aHldKSA9PiB3aHkpXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTc1MUZcdTYyMTBcdTZFRTFcdThEQjMgU25vd0x1bWEgXHU4OUM0XHU1MjE5XHU3Njg0XHU1RjNBXHU1QkM2XHU3ODAxXHVGRjFBXHUyMjY1MTAgXHU0RjREXHUzMDAxXHU2NzA5XHU1OTI3XHU1QzBGXHU1MTk5XHU1NDhDXHU3QjI2XHU1M0Y3XHUzMDAxXHU2NUUwXHU3QTdBXHU2ODNDXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NUJDNlx1NzgwMVx1RkYwOFx1NEUwRFx1ODk4MVx1NTE5OVx1OEZEQlx1NjVFNVx1NUZEN1x1RkYwOVx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIGdlbmVyYXRlUGFzc3dvcmQoKTogc3RyaW5nIHtcclxuICBjb25zdCBib2R5ID0gcmFuZG9tQnl0ZXMoMTgpLnRvU3RyaW5nKCdiYXNlNjR1cmwnKS5yZXBsYWNlKC9bLV9dL2csICcnKVxyXG4gIHJldHVybiBgQWIke2JvZHkuc2xpY2UoMCwgMTYpfSM5IWBcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NTNFQVx1NjMxMVx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1NjI0MFx1NTcyOFx1NzY4NFx1OTBBM1x1NEUyQSBRUSBcdThGREJcdTdBMEJcdTMwMDJcdThCQzZcdTUyMkJcdTRFMERcdTUxRkFcdTY3NjVcdTVDMzFcdThGRDRcdTU2REUgbnVsbFx1RkYwOFx1NUI4MVx1NTNFRlx1NEUwRFx1NjNBNVx1NTE2NVx1RkYwOVx1MzAwMlxyXG4gKlxyXG4gKiBcdThCQTRcdTRFMERcdTUxRkFcdTUzRjdcdTc2ODRcdThGREJcdTdBMEJcdTRFMERcdTYzQTVcdTUxNjVcdUZGMUFRUSBcdTkwMDBcdTUxRkFcdTc2N0JcdTVGNTVcdTU0MEVcdThGREJcdTdBMEJcdThGRDhcdTU3MjhcdUZGMENcdTRGNDYgU25vd0x1bWEgXHU4QkE0XHU0RTBEXHU1MUZBXHU1QjgzXHU3NjdCXHU1RjU1XHU3Njg0XHU2NjJGXHU1NEVBXHU0RTJBXHU1M0Y3XHVGRjBDXHJcbiAqIFx1NjNBNVx1OEZEQlx1NTNCQlx1NTNFQVx1NEYxQVx1NUY5N1x1NTIzMFx1NEUwMFx1NEUyQVx1OEZERVx1NEUwRFx1NEUwQVx1NzY4NCBob29rXHVGRjBDXHU4RkQ4XHU0RjFBXHU2MjhBXHUzMDBDXHU2Q0ExXHU2M0E1XHU0RTBBXHUzMDBEXHU5NTE5XHU2MkE1XHU2MjEwXHUzMDBDXHU1REYyXHU2M0E1XHU1MTY1XHUzMDBEXHUzMDAyXHJcbiAqIFx1NURGMlx1N0VDRlx1OEJBNFx1NTFGQVx1NjYyRlx1NTIyQlx1NzY4NFx1NTNGN1x1NzY4NFx1OEZEQlx1N0EwQlx1NkMzOFx1OEZEQ1x1NEUwRFx1NzhCMFx1MzAwMlxyXG4gKiBAcGFyYW0gbGlzdCBcdTYzQTdcdTUyMzZcdTUzRjBcdTdFRDlcdTc2ODRcdThGREJcdTdBMEJcdTUyMTdcdTg4NjhcdTMwMDJcclxuICogQHBhcmFtIGJvdFVpbiBcdTY3M0FcdTU2NjhcdTRFQkEgUVEgXHU1M0Y3XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1OTAwOVx1NEUyRFx1NzY4NFx1OEZEQlx1N0EwQlx1NEUwRVx1OEJGNFx1NjYwRVx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIHBpY2tCb3RQcm9jZXNzKGxpc3Q6IHJlYWRvbmx5IFNub3dMdW1hUHJvY2Vzc1tdLCBib3RVaW46IHN0cmluZyk6IEJvdFByb2Nlc3NQaWNrIHtcclxuICBjb25zdCBib3QgPSBTdHJpbmcoYm90VWluIHx8ICcnKS50cmltKClcclxuICBjb25zdCBhbGwgPSBbLi4ubGlzdF1cclxuICBjb25zdCBtaW5lID0gYWxsLmZpbHRlcigoaXRlbSkgPT4gaXRlbS51aW4gPT09IGJvdClcclxuICBpZiAobWluZS5sZW5ndGggPiAxKSByZXR1cm4geyBwcm9jOiBudWxsLCByZWFzb246ICdcdTY3MDlcdTU5MUFcdTRFMkFcdThGREJcdTdBMEJcdTU4RjBcdTc5RjBcdTY2MkZcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdUZGMENcdTRFM0FcdTVCODlcdTUxNjhcdThENzdcdTg5QzFcdTRFMERcdTYzQTVcdTUxNjUnIH1cclxuICBjb25zdCBvbmx5ID0gbWluZVswXVxyXG4gIGlmIChvbmx5KSByZXR1cm4geyBwcm9jOiBvbmx5LCByZWFzb246ICcnIH1cclxuICBjb25zdCB1bmtub3duID0gYWxsLmZpbHRlcigoaXRlbSkgPT4gIWl0ZW0udWluKVxyXG4gIGlmICh1bmtub3duLmxlbmd0aCA+IDEpIHtcclxuICAgIHJldHVybiB7XHJcbiAgICAgIHByb2M6IG51bGwsXHJcbiAgICAgIHJlYXNvbjpcclxuICAgICAgICAnU25vd0x1bWEgXHU4QkE0XHU0RTBEXHU1MUZBXHU4RkQ5XHU1MUUwXHU0RTJBIFFRIFx1OEZEQlx1N0EwQlx1NzY3Qlx1NUY1NVx1NzY4NFx1NjYyRlx1NTRFQVx1NEUyQVx1NTNGN1x1RkYwQ1x1NEUzQVx1NUI4OVx1NTE2OFx1OEQ3N1x1ODlDMVx1NEUwRFx1NjNBNVx1NTE2NVx1MzAwMlx1NTNFQVx1NUYwMFx1Nzc0MFx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1OTBBM1x1NEUyQSBRUSBcdTUxOERcdTcwQjlcdTRFMDBcdTZCMjFcdTMwMENcdTYzQTVcdTUxNjVcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTMwMEQnLFxyXG4gICAgfVxyXG4gIH1cclxuICBjb25zdCBsb25lID0gdW5rbm93blswXVxyXG4gIGlmIChsb25lKSB7XHJcbiAgICByZXR1cm4ge1xyXG4gICAgICBwcm9jOiBudWxsLFxyXG4gICAgICByZWFzb246IGAke2xvbmUucGlkfSBcdThGREJcdTdBMEJcdTc2ODQgUVEgXHU2NzJBXHU3NjdCXHU1RjU1XHVGRjBDXHU4QkY3XHU1MTQ4XHU3NjdCXHU1RjU1ICR7Ym90fSBcdTc2ODQgUVEgXHU1QkEyXHU2MjM3XHU3QUVGYCxcclxuICAgIH1cclxuICB9XHJcbiAgcmV0dXJuIHsgcHJvYzogbnVsbCwgcmVhc29uOiBgXHU4QkY3XHU2MjUzXHU1RjAwICR7Ym90fSBcdTc2ODQgUVEgXHU1QkEyXHU2MjM3XHU3QUVGYCB9XHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTYyOEFcdTMwMENcdThCRkIgUVEgXHU4RkRCXHU3QTBCXHU1MjE3XHU4ODY4XHU1OTMxXHU4RDI1XHUzMDBEXHU3Njg0XHU5NTE5XHU4QkVGXHU3RkZCXHU2MjEwXHU0RTNCXHU0RUJBXHU4MEZEXHU2NENEXHU0RjVDXHU3Njg0XHU4QkREXHVGRjFBXHJcbiAqIFx1NUJDNlx1NzgwMVx1NUJGOVx1NEUwRFx1NEUwQVx1RkYwOHVuYXV0aG9yaXplZFx1RkYwOVx1NjVGNlx1RkYwQ1x1NUYxNVx1NUJGQ1x1NEUzQlx1NEVCQVx1NTNCQlx1OTc2Mlx1Njc3Rlx1NzBCOVx1MzAwQ1x1OTFDRFx1N0Y2RVx1NjNBN1x1NTIzNlx1NTNGMFx1NUJDNlx1NzgwMVx1MzAwRFx1RkYwQ1x1ODAwQ1x1NEUwRFx1NjYyRlx1NTNFQVx1NzUyOVx1NEUwMFx1NTNFNVx1MzAwQ1x1NUJDNlx1NzgwMVx1OTUxOVx1OEJFRlx1MzAwRFx1MzAwMlxyXG4gKiBAcGFyYW0gZXJyb3IgXHU2MzU1XHU4M0I3XHU1MjMwXHU3Njg0XHU5NTE5XHU4QkVGXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1N0VEOVx1NEUzQlx1NEVCQVx1NzcwQlx1NzY4NFx1OEJGNFx1NjYwRVx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIGRlc2NyaWJlUHJvY2Vzc0xpc3RFcnJvcihlcnJvcjogdW5rbm93bik6IHN0cmluZyB7XHJcbiAgY29uc3QgbWVzc2FnZSA9IChlcnJvciBhcyBFcnJvcikubWVzc2FnZVxyXG4gIGlmIChlcnJvciBpbnN0YW5jZW9mIFNub3dMdW1hV2ViVWlFcnJvciAmJiBlcnJvci5jb2RlID09PSAndW5hdXRob3JpemVkJykge1xyXG4gICAgcmV0dXJuIGAke21lc3NhZ2V9XHVGRjFBXHU2M0QyXHU0RUY2XHU0RkREXHU1QjU4XHU3Njg0XHU1QkM2XHU3ODAxXHU1NDhDXHU1RjUzXHU1MjREXHU1NDJGXHU1MkE4XHU3Njg0IFNub3dMdW1hIFx1NzY4NFx1NUJDNlx1NzgwMVx1NEUwRFx1NEUwMFx1ODFGNFx1RkYwQ1x1OEJGN1x1NzBCOVx1NTFGQlx1MzAwQ1x1OTFDRFx1N0Y2RVx1NUJDNlx1NzgwMVx1MzAwRGBcclxuICB9XHJcbiAgcmV0dXJuIG1lc3NhZ2VcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NTIxQlx1NUVGQSBTbm93THVtYSBcdTdCQTFcdTc0MDZcdTU2NjhcdTMwMDJcclxuICogQHBhcmFtIG9wdGlvbnMgXHU4OUMxIFNub3dMdW1hTWFuYWdlck9wdGlvbnNcdTMwMDJcclxuICogQHJldHVybnMgXHU3QkExXHU3NDA2XHU1NjY4XHU1QjlFXHU0RjhCXHVGRjA4XHU4RkRCXHU3QTBCXHU1M0U1XHU2N0M0XHU1NDhDXHU2M0E3XHU1MjM2XHU1M0YwIHRva2VuIFx1OTBGRFx1NUMwMVx1ODhDNVx1NTcyOFx1OTVFRFx1NTMwNVx1OTFDQ1x1RkYwOVx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIGNyZWF0ZVNub3dMdW1hTWFuYWdlcihvcHRpb25zOiBTbm93THVtYU1hbmFnZXJPcHRpb25zKTogU25vd0x1bWFNYW5hZ2VyIHtcclxuICBjb25zdCB7IGRpciwgcG9ydCwgYm90UVEsIGVuZHBvaW50LCBsb2cgfSA9IG9wdGlvbnNcclxuICBjb25zdCB3ZWJ1aTogU25vd0x1bWFXZWJVaSA9IGNyZWF0ZVNub3dMdW1hV2ViVWkoeyBwb3J0LCBwYXNzd29yZDogb3B0aW9ucy5wYXNzd29yZCB9KVxyXG4gIC8qKiBcdTYzRDJcdTRFRjZcdTgxRUFcdTVERjFcdTU0MkZcdTUyQThcdTc2ODRcdThGREJcdTdBMEJcdUZGMUJudWxsID0gXHU0RTBEXHU2NjJGXHU2MjExXHU0RUVDXHU1NDJGXHU1MkE4XHU3Njg0XHVGRjBDXHU2MjE2XHU4MDA1XHU1REYyXHU3RUNGXHU5MDAwXHU1MUZBXHU0RTg2XHUzMDAyICovXHJcbiAgbGV0IGNoaWxkOiBDaGlsZFByb2Nlc3MgfCBudWxsID0gbnVsbFxyXG4gIC8qKiBcdTZCNjNcdTU3MjhcdTU0MkZcdTUyQThcdTRFMkRcdTc2ODRcdTkwQTNcdTRFMDBcdTZCMjFcdThDMDNcdTc1MjhcdUZGMDhcdThGREVcdTcwQjlcdTYzMDlcdTk0QUVcdTY1RjZcdTU5MERcdTc1MjhcdTVCODNcdUZGMENcdTRFMERcdTkxQ0RcdTU5MEQgc3Bhd25cdUZGMDlcdTMwMDIgKi9cclxuICBsZXQgcGVuZGluZzogUHJvbWlzZTxTbm93THVtYVJlc3VsdD4gfCBudWxsID0gbnVsbFxyXG4gIC8qKiBcdTY3MDBcdThGRDFcdTRFMDBcdTZCMjFcdTYzQTVcdTUxNjVcdTc2ODRcdTdFRDNcdThCQkFcdTMwMDIgKi9cclxuICBsZXQgbGFzdEF0dGFjaDogQXR0YWNoUmVzdWx0ID0geyBhdDogMCwgb2s6IGZhbHNlLCBtZXNzYWdlOiAnJyB9XHJcbiAgLyoqIFx1OEJBNFx1NEUwRFx1NTFGQVx1NTNGN1x1MzAwMVx1OTc2MFx1NEU4Qlx1NTQwRVx1NjgzOFx1NUJGOVx1NjI0RFx1NjNBNVx1NTE2NVx1NzY4NFx1OEZEQlx1N0EwQlx1RkYwOFx1NUY1M1x1NTI0RFx1NjNBNVx1NTE2NVx1NkQ0MVx1N0EwQlx1NEUwRFx1NEYxQVx1NEVBN1x1NzUxRlx1RkYwQ1x1NzU1OVx1N0VEOSBPbmVCb3QgXHU4RkRFXHU2M0E1XHU1QzQyXHU2M0E1XHU0RTBBXHU1NDBFXHU3Njg0XHU2ODM4XHU1QkY5XHVGRjA5XHUzMDAyICovXHJcbiAgbGV0IHBlbmRpbmdWZXJpZnk6IG51bWJlciB8IG51bGwgPSBudWxsXHJcbiAgLyoqIFx1NjcyQ1x1NkIyMVx1NzUzMVx1NjIxMVx1NEVFQ1x1NjNBNVx1NTE2NVx1NzY4NFx1OTBBM1x1NEUyQVx1OEZEQlx1N0EwQlx1NTNGN1x1RkYwOFx1NTIwN1x1NjM2Mlx1NTJBOVx1NzQwNlx1NTNGN1x1MzAwMVx1NjRBNFx1OTUwMFx1NjNBNVx1NTE2NVx1NjVGNlx1NzUyOFx1RkYwOVx1MzAwMiAqL1xyXG4gIGxldCBsYXN0SW5qZWN0ZWRQaWQ6IG51bWJlciB8IG51bGwgPSBudWxsXHJcbiAgLyoqIFx1N0YxM1x1NUI1OFx1OTFDQ1x1NzY4NFx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1NjYzNVx1NzlGMFx1RkYwOC9zdGF0dXMgXHU2NjJGXHU1NDBDXHU2QjY1XHU2MkZDXHU3Njg0XHVGRjBDXHU1M0VBXHU4MEZEXHU4QkZCXHU3RjEzXHU1QjU4XHVGRjA5XHUzMDAyICovXHJcbiAgbGV0IGJvdE5pY2tuYW1lID0gJydcclxuICAvKiogXHU4RkQ5XHU0RTJBXHU2NjM1XHU3OUYwXHU1QkY5XHU1RTk0XHU3Njg0XHU2NjJGXHU1NEVBXHU0RTJBXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHVGRjFCXHU2MzYyXHU0RTg2XHU1M0Y3XHU1QzMxXHU0RjVDXHU1RTlGXHU2NUU3XHU2NjM1XHU3OUYwXHUzMDAyICovXHJcbiAgbGV0IGJvdE5pY2tuYW1lRm9yID0gJydcclxuICAvKiogXHU0RTBBXHU0RTAwXHU2QjIxXHU2ODM4XHU1QkY5XHU4RkRCXHU3QTBCXHU1MjE3XHU4ODY4XHU3Njg0XHU2NUY2XHU5NUY0XHVGRjA4XHU1QkY5XHU4RDI2XHU4MjgyXHU2RDQxXHU3NTI4XHVGRjA5XHUzMDAyICovXHJcbiAgbGV0IGxhc3RSZWNvbmNpbGVBdCA9IDBcclxuXHJcbiAgLyoqXHJcbiAgICogXHU0RUNFXHU4RkRCXHU3QTBCXHU1MjE3XHU4ODY4XHU5MUNDXHU4QkE0XHU0RTAwXHU5MDREXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU3Njg0XHU2NjM1XHU3OUYwXHVGRjBDXHU1MTk5XHU4RkRCXHU3RjEzXHU1QjU4XHUzMDAyXHJcbiAgICogQHBhcmFtIGxpc3QgU25vd0x1bWEgXHU3NzBCXHU1MjMwXHU3Njg0IFFRIFx1OEZEQlx1N0EwQlx1NTIxN1x1ODg2OFx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIHJlbWVtYmVyQm90Tmlja25hbWUobGlzdDogU25vd0x1bWFQcm9jZXNzW10pOiB2b2lkIHtcclxuICAgIGNvbnN0IGJvdCA9IGJvdFFRKClcclxuICAgIGlmIChib3ROaWNrbmFtZUZvciAhPT0gYm90KSB7XHJcbiAgICAgIGJvdE5pY2tuYW1lID0gJydcclxuICAgICAgYm90Tmlja25hbWVGb3IgPSBib3RcclxuICAgIH1cclxuICAgIGNvbnN0IGZvdW5kID0gbGlzdC5maW5kKChpdGVtKSA9PiBpdGVtLnVpbiA9PT0gYm90ICYmIGl0ZW0ubmlja25hbWUpXHJcbiAgICBpZiAoZm91bmQpIGJvdE5pY2tuYW1lID0gZm91bmQubmlja25hbWVcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NjNEMlx1NEVGNlx1NTQyRlx1NTJBOFx1NzY4NFx1OTBBM1x1NEUyQVx1OEZEQlx1N0EwQlx1OEZEOFx1NkQzQlx1Nzc0MFx1NTQxN1x1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1OEZEQlx1N0EwQlx1NUI1OFx1NTcyOFx1NEUxNFx1NkNBMVx1OTAwMFx1NTFGQVx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIGFsaXZlKCk6IGJvb2xlYW4ge1xyXG4gICAgcmV0dXJuIEJvb2xlYW4oY2hpbGQgJiYgY2hpbGQuZXhpdENvZGUgPT09IG51bGwgJiYgIWNoaWxkLmtpbGxlZClcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1N0Y1MVx1NTE3M1x1N0FFRlx1NTNFMy9cdTYzQTVcdTUzRTNcdTY3MDlcdTZDQTFcdTY3MDlcdTU0Q0RcdTVFOTRcdUZGMDhcdTgwRkRcdTU0Q0RcdTVFOTQgPSBcdTVERjJcdTdFQ0ZcdTY3MDlcdTVCOUVcdTRGOEJcdTU3MjhcdThERDFcdUZGMENcdTUyMkJcdThENzdcdTdCMkNcdTRFOENcdTRFMkFcdUZGMDlcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY2MkZcdTU0MjZcdTVERjJcdTU3MjhcdThGRDBcdTg4NENcdTMwMDJcclxuICAgKi9cclxuICBhc3luYyBmdW5jdGlvbiBwcm9iZUxpc3RlbmluZygpOiBQcm9taXNlPGJvb2xlYW4+IHtcclxuICAgIGlmIChhd2FpdCBnYXRld2F5SGVhbHRoeShlbmRwb2ludCgpKSkgcmV0dXJuIHRydWVcclxuICAgIGNvbnN0IHRhcmdldCA9IGVuZHBvaW50SG9zdFBvcnQoZW5kcG9pbnQoKS5odHRwVXJsKSA/PyBlbmRwb2ludEhvc3RQb3J0KGVuZHBvaW50KCkud3NVcmwpXHJcbiAgICByZXR1cm4gdGFyZ2V0ID8gcG9ydE9wZW4odGFyZ2V0KSA6IGZhbHNlXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTYyN0VcdTUxRkFcdTUzNjBcdTc3NDBcdTYzQTdcdTUyMzZcdTUzRjBcdTdBRUZcdTUzRTNcdTMwMDFcdTRFMTRcdTc4NkVcdTVCOUVcdTY2MkZcdTkxNERcdTdGNkVcdTc2RUVcdTVGNTVcdTkxQ0NcdTkwQTNcdTRFRkQgU25vd0x1bWEgXHU3Njg0XHU4RkRCXHU3QTBCXHVGRjA4XHU5MUNEXHU3RjZFXHU1QkM2XHU3ODAxXHU2NUY2XHU4OTgxXHU1MTQ4XHU1MDVDXHU2Mzg5XHU1QjgzXHVGRjA5XHUzMDAyXHJcbiAgICogXHU1M0VBXHU4QkE0XHU4REVGXHU1Rjg0XHU1NzI4IFNub3dMdW1hIFx1NzZFRVx1NUY1NVx1NEUwQlx1NzY4NFx1OEZEQlx1N0EwQlx1RkYxQVx1NTIyQlx1NzY4NFx1N0EwQlx1NUU4Rlx1NTM2MFx1Nzc0MFx1OEZEOVx1NEUyQVx1N0FFRlx1NTNFM1x1NUMzMVx1NEUwRFx1NTJBOFx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1OEZEQlx1N0EwQlx1NTNGN1x1RkYxQlx1NjI3RVx1NEUwRFx1NTIzMFx1N0VEOSAwXHUzMDAyXHJcbiAgICovXHJcbiAgYXN5bmMgZnVuY3Rpb24gZmluZFJ1bm5pbmdQaWQoKTogUHJvbWlzZTxudW1iZXI+IHtcclxuICAgIGNvbnN0IGluc3QgPSBkZXRlY3RJbnN0YWxsKGRpcigpKVxyXG4gICAgaWYgKCFpbnN0Lmluc3RhbGxlZCkgcmV0dXJuIDBcclxuICAgIGNvbnN0IG91dCA9IGF3YWl0IG5ldyBQcm9taXNlPHN0cmluZz4oKHJlc29sdmUpID0+IHtcclxuICAgICAgZXhlY0ZpbGUoJ25ldHN0YXQnLCBbJy1hbm8nLCAnLXAnLCAnVENQJ10sIHsgd2luZG93c0hpZGU6IHRydWUgfSwgKGVycm9yLCBzdGRvdXQpID0+XHJcbiAgICAgICAgcmVzb2x2ZShTdHJpbmcoc3Rkb3V0IHx8ICcnKSksXHJcbiAgICAgIClcclxuICAgIH0pXHJcbiAgICBjb25zdCBsaW5lID0gb3V0XHJcbiAgICAgIC5zcGxpdCgvXFxyP1xcbi8pXHJcbiAgICAgIC5maW5kKChpdGVtKSA9PiBuZXcgUmVnRXhwKGAxMjdcXFxcLjBcXFxcLjBcXFxcLjE6JHtwb3J0KCl9XFxcXHMrXFxcXFMrXFxcXHMrTElTVEVOSU5HYCkudGVzdChpdGVtKSlcclxuICAgIGNvbnN0IHBpZCA9IE51bWJlcihsaW5lID8gbGluZS50cmltKCkuc3BsaXQoL1xccysvKS5wb3AoKSA6IDApXHJcbiAgICBpZiAoIXBpZCkgcmV0dXJuIDBcclxuICAgIGNvbnN0IGV4ZVBhdGggPSBhd2FpdCBuZXcgUHJvbWlzZTxzdHJpbmc+KChyZXNvbHZlKSA9PiB7XHJcbiAgICAgIGV4ZWNGaWxlKFxyXG4gICAgICAgICdwb3dlcnNoZWxsLmV4ZScsXHJcbiAgICAgICAgWyctTm9Qcm9maWxlJywgJy1Ob25JbnRlcmFjdGl2ZScsICctQ29tbWFuZCcsIGAoR2V0LVByb2Nlc3MgLUlkICR7cGlkfSkuUGF0aGBdLFxyXG4gICAgICAgIHsgd2luZG93c0hpZGU6IHRydWUgfSxcclxuICAgICAgICAoZXJyb3IsIHN0ZG91dCkgPT4gcmVzb2x2ZShTdHJpbmcoc3Rkb3V0IHx8ICcnKS50cmltKCkpLFxyXG4gICAgICApXHJcbiAgICB9KVxyXG4gICAgcmV0dXJuIGV4ZVBhdGgudG9Mb3dlckNhc2UoKS5zdGFydHNXaXRoKGluc3QuZGlyLnRvTG93ZXJDYXNlKCkpID8gcGlkIDogMFxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU4MUVBXHU2MTA4XHUzMDBDXHU2M0QyXHU0RUY2XHU5MTREXHU3RjZFXHU5MUNDXHU2Q0ExXHU2NzA5XHU2M0E3XHU1MjM2XHU1M0YwXHU1QkM2XHU3ODAxXHUzMDAxXHU0RjQ2IFNub3dMdW1hIFx1OEZEOFx1NzU1OVx1Nzc0MFx1NjVFN1x1NTFFRFx1NjM2RVx1MzAwRFx1MzAwMlxyXG4gICAqIFx1NTE3OFx1NTc4Qlx1NTczQVx1NjY2Rlx1RkYxQVx1NjNEMlx1NEVGNlx1NjU3MFx1NjM2RVx1NzZFRVx1NUY1NVx1ODhBQlx1NkUwNVx1N0E3QSAvIFx1OTFDRFx1ODhDNVx1RkYwQ1x1NEY0NiBTbm93THVtYSBcdTZDQTFcdTkxQ0RcdTg4QzVcdUZGMENcdTVCODNcdTc2ODQgY29uZmlnL3dlYnVpLmpzb24gXHU4RkQ4XHU1NzI4XHUzMDAyXHJcbiAgICogXHU2NUU3XHU1QkM2XHU3ODAxXHU2Q0ExXHU1NzMwXHU2NUI5XHU2MjdFXHU1NkRFXHU2NzY1XHVGRjBDXHU1M0VBXHU4MEZEXHU1MDVDXHU2Mzg5XHU2QjYzXHU1NzI4XHU4RkQwXHU4ODRDXHU3Njg0XHU1QjlFXHU0RjhCXHUzMDAxXHU1MjIwXHU2Mzg5XHU1MUVEXHU2MzZFXHVGRjBDXHU1MThEXHU3NTFGXHU2MjEwXHU0RTAwXHU0RTJBXHU2NUIwXHU1QkM2XHU3ODAxXHU1QjU4XHU4RkRCXHU5MTREXHU3RjZFXHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NjJGXHU1NDI2XHU1MDVBXHU0RTg2XHU4MUVBXHU2MTA4XHUzMDAyXHJcbiAgICovXHJcbiAgYXN5bmMgZnVuY3Rpb24gaGVhbE1pc3NpbmdQYXNzd29yZCgpOiBQcm9taXNlPGJvb2xlYW4+IHtcclxuICAgIGlmIChvcHRpb25zLnBhc3N3b3JkKCkpIHJldHVybiBmYWxzZVxyXG4gICAgY29uc3QgaW5zdCA9IGRldGVjdEluc3RhbGwoZGlyKCkpXHJcbiAgICBpZiAoIWluc3QuaW5zdGFsbGVkKSByZXR1cm4gZmFsc2VcclxuICAgIGNvbnN0IGNyZWRlbnRpYWxGaWxlID0gam9pbihpbnN0LmRpciwgJ2NvbmZpZycsICd3ZWJ1aS5qc29uJylcclxuICAgIGlmICghZXhpc3RzU3luYyhjcmVkZW50aWFsRmlsZSkpIHJldHVybiBmYWxzZVxyXG4gICAgLy8gXHU1MUVEXHU2MzZFXHU1M0VBXHU1NzI4XHU1NDJGXHU1MkE4XHU2NUY2XHU4QkZCXHU1M0Q2XHVGRjFBXHU0RTBEXHU5MUNEXHU1NDJGXHU1QzMxXHU2MzYyXHU0RTBEXHU2Mzg5XHU1QkM2XHU3ODAxXHVGRjBDXHU2MjQwXHU0RUU1XHU1MTQ4XHU2MjhBXHU2QjYzXHU1NzI4XHU4RkQwXHU4ODRDXHU3Njg0XHU1QjlFXHU0RjhCXHU1MDVDXHU2Mzg5XHJcbiAgICBpZiAoY2hpbGQpIHtcclxuICAgICAgdHJ5IHtcclxuICAgICAgICBjaGlsZC5raWxsKClcclxuICAgICAgfSBjYXRjaCB7XHJcbiAgICAgICAgLy8gXHU1REYyXHU3RUNGXHU5MDAwXHU0RTg2XHJcbiAgICAgIH1cclxuICAgIH0gZWxzZSBpZiAoYXdhaXQgd2VidWkucnVubmluZygpKSB7XHJcbiAgICAgIGNvbnN0IHBpZCA9IGF3YWl0IGZpbmRSdW5uaW5nUGlkKClcclxuICAgICAgaWYgKCFwaWQpIHJldHVybiBmYWxzZSAvLyBcdTdBRUZcdTUzRTNcdTg4QUJcdTUyMkJcdTc2ODRcdTdBMEJcdTVFOEZcdTUzNjBcdTc3NDBcdUZGMENcdTUyMkJcdTRFNzFcdTUyQThcclxuICAgICAgdHJ5IHtcclxuICAgICAgICBwcm9jZXNzLmtpbGwocGlkKVxyXG4gICAgICB9IGNhdGNoIChlcnJvcikge1xyXG4gICAgICAgIGxvZy53YXJuKGBcdTgxRUFcdTYxMDhcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQzZcdTc4MDFcdTU5MzFcdThEMjVcdUZGMUFcdTUwNUNcdTRFMERcdTYzODkgU25vd0x1bWFcdUZGMDgkeyhlcnJvciBhcyBFcnJvcikubWVzc2FnZX1cdUZGMDlgKVxyXG4gICAgICAgIHJldHVybiBmYWxzZVxyXG4gICAgICB9XHJcbiAgICB9XHJcbiAgICBmb3IgKGxldCBpID0gMDsgaSA8IDIwICYmIChhd2FpdCB3ZWJ1aS5ydW5uaW5nKCkpOyBpICs9IDEpIGF3YWl0IHNsZWVwKDUwMClcclxuICAgIHRyeSB7XHJcbiAgICAgIHVubGlua1N5bmMoY3JlZGVudGlhbEZpbGUpXHJcbiAgICB9IGNhdGNoIHtcclxuICAgICAgLy8gXHU1MjIwXHU0RTBEXHU2Mzg5XHU1QzMxXHU3RUU3XHU3RUVEXHU3NTFGXHU2MjEwXHU1QkM2XHU3ODAxXHVGRjBDXHU0RTBCXHU2QjIxXHU1NDJGXHU1MkE4XHU1M0VGXHU4MEZEXHU0RUNEXHU3MTM2XHU3NjdCXHU1RjU1XHU0RTBEXHU0RTBBXHJcbiAgICB9XHJcbiAgICBvcHRpb25zLnNhdmVQYXNzd29yZChnZW5lcmF0ZVBhc3N3b3JkKCksIHRydWUpXHJcbiAgICB3ZWJ1aS5yZXNldFRva2VuKClcclxuICAgIGxvZy5pbmZvKCdcdTkxNERcdTdGNkVcdTkxQ0NcdTZDQTFcdTY3MDlcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQzZcdTc4MDFcdUZGMUFcdTVERjJcdTUyMjBcdTk2NjQgU25vd0x1bWEgXHU2NUU3XHU1MUVEXHU2MzZFXHU1RTc2XHU3NTFGXHU2MjEwXHU2NUIwXHU1QkM2XHU3ODAxXHVGRjBDXHU5MUNEXHU1NDJGIFNub3dMdW1hIFx1NTQwRVx1NzUxRlx1NjU0OCcpXHJcbiAgICByZXR1cm4gdHJ1ZVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU4QkIwXHU0RTAwXHU2NzYxXHU2M0E1XHU1MTY1XHU3RUQzXHU4QkJBXHUzMDAyXHJcbiAgICogQHBhcmFtIG9rIFx1NjIxMFx1NTI5Rlx1NEUwRVx1NTQyNlx1MzAwMlxyXG4gICAqIEBwYXJhbSBtZXNzYWdlIFx1OEJGNFx1NjYwRVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1N0VEM1x1OEJCQVx1RkYwOFx1NTQwQ1x1NjVGNlx1NTE5OVx1OEZEQiBsYXN0QXR0YWNoXHVGRjA5XHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gcmVjb3JkKG9rOiBib29sZWFuLCBtZXNzYWdlOiBzdHJpbmcpOiBBdHRhY2hSZXN1bHQge1xyXG4gICAgbGFzdEF0dGFjaCA9IHsgYXQ6IERhdGUubm93KCksIG9rLCBtZXNzYWdlIH1cclxuICAgIGlmIChvaykgbG9nLmluZm8obWVzc2FnZSlcclxuICAgIGVsc2UgbG9nLndhcm4obWVzc2FnZSlcclxuICAgIHJldHVybiBsYXN0QXR0YWNoXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTc3MUZcdTZCNjNcdTYyQzlcdThENzdcdThGREJcdTdBMEJcdUZGMUFcdTY4QzBcdTZENEJcdTc2RUVcdTVGNTUgXHUyMTkyIFx1OTA3Rlx1NUYwMFx1NURGMlx1NjcwOVx1NUI5RVx1NEY4QiBcdTIxOTIgc3Bhd24gXHUyMTkyIFx1N0I0OVx1NjNBN1x1NTIzNlx1NTNGMFx1NTZERVx1OEJERFx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NTQyRlx1NTJBOFx1N0VEM1x1Njc5Q1x1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIGxhdW5jaCgpOiBQcm9taXNlPFNub3dMdW1hUmVzdWx0PiB7XHJcbiAgICBjb25zdCBpbnN0ID0gZGV0ZWN0SW5zdGFsbChkaXIoKSlcclxuICAgIGlmICghaW5zdC5pbnN0YWxsZWQpIHtcclxuICAgICAgbG9nLndhcm4oYFx1NEUwRFx1ODBGRFx1NTQyRlx1NTJBOCBTbm93THVtYVx1RkYxQSR7aW5zdC5yZWFzb259YClcclxuICAgICAgcmV0dXJuIHsgb2s6IGZhbHNlLCBtZXNzYWdlOiBpbnN0LnJlYXNvbiB9XHJcbiAgICB9XHJcbiAgICAvLyBcdTYzRDJcdTRFRjZcdTY1NzBcdTYzNkVcdTg4QUJcdTZFMDVcdThGQzdcdTMwMDFTbm93THVtYSBcdThGRDhcdTc1NTlcdTc3NDBcdTY1RTdcdTUxRURcdTYzNkVcdUZGMUFcdTUxNDhcdTc1MjhcdTY1QjBcdTVCQzZcdTc4MDFcdTY2RkZcdTYzODlcdUZGMENcdTU0MjZcdTUyMTlcdTYyRkZcdTdBN0FcdTVCQzZcdTc4MDFcdTc2N0JcdTVGNTVcdTRFMERcdTRFMEFcclxuICAgIGF3YWl0IGhlYWxNaXNzaW5nUGFzc3dvcmQoKVxyXG4gICAgLy8gXHU2M0E3XHU1MjM2XHU1M0YwXHU1NzI4XHUzMDAxXHU2MjE2XHU4MDA1IE9uZUJvdCBcdTdBRUZcdTUzRTNcdTU3MjhcdUZGMENcdTkwRkRcdThCRjRcdTY2MEVcdTVERjJcdTdFQ0ZcdTY3MDlcdTRFMDBcdTRFMkFcdTVCOUVcdTRGOEJcdUZGMUFcdTdFRERcdTRFMERcdTUxOERcdThENzdcdTdCMkNcdTRFOENcdTRFMkFcdUZGMDhcdTRGMUFcdTYyQTJcdTdBRUZcdTUzRTNcdUZGMDlcclxuICAgIGlmICgoYXdhaXQgd2VidWkucnVubmluZygpKSB8fCAoYXdhaXQgcHJvYmVMaXN0ZW5pbmcoKSkpIHtcclxuICAgICAgbG9nLmluZm8oJ1Nub3dMdW1hIFx1NURGMlx1N0VDRlx1NTcyOFx1OEZEMFx1ODg0Q1x1RkYwQ1x1NEUwRFx1NTE4RFx1NTQyRlx1NTJBOFx1N0IyQ1x1NEU4Q1x1NEUyQVx1NUI5RVx1NEY4QicpXHJcbiAgICAgIHJldHVybiB7IG9rOiB0cnVlLCBtZXNzYWdlOiAnU25vd0x1bWEgXHU1REYyXHU3RUNGXHU1NzI4XHU4RkQwXHU4ODRDJyB9XHJcbiAgICB9XHJcbiAgICAvLyBcdTY1QjBcdThGREJcdTdBMEJcdThENzdcdTY3NjVcdTU0MEVcdTY1RTdcdTc2ODRcdTYzQTVcdTUxNjVcdTkwRkRcdTRFMERcdTU3MjhcdTRFODZcdUZGMENcdTYzQTVcdTUxNjVcdTdFRDNcdThCQkFcdTRGNUNcdTVFOUZcdUZGMUJcdTVERjJcdTdFQ0ZcdTU3MjhcdThERDFcdTc2ODRcdTYwQzVcdTUxQjVcdTRFMERcdTUyQThcclxuICAgIGxhc3RBdHRhY2ggPSB7IGF0OiAwLCBvazogZmFsc2UsIG1lc3NhZ2U6ICcnIH1cclxuICAgIGxhc3RJbmplY3RlZFBpZCA9IG51bGxcclxuICAgIHBlbmRpbmdWZXJpZnkgPSBudWxsXHJcbiAgICBjb25zdCBleGUgPSBpbnN0Lm5vZGVFeGUgfHwgcHJvY2Vzcy5leGVjUGF0aFxyXG4gICAgY29uc3QgZW52OiBOb2RlSlMuUHJvY2Vzc0VudiA9IHsgLi4ucHJvY2Vzcy5lbnYsIFNOT1dMVU1BX0hPT0tfQVVUT0xPQUQ6ICcwJywgU05PV0xVTUFfVVBEQVRFX0NIRUNLOiAnMCcgfVxyXG4gICAgZGVsZXRlIGVudi5TTk9XTFVNQV9IT09LX0FVVE9MT0FEX0FMTFxyXG4gICAgZGVsZXRlIGVudi5FTEVDVFJPTl9SVU5fQVNfTk9ERVxyXG4gICAgZGVsZXRlIGVudi5OT0RFX09QVElPTlNcclxuICAgIGRlbGV0ZSBlbnYuU05PV0xVTUFfV0VCVUlfQk9PVFNUUkFQX1BBU1NXT1JEXHJcbiAgICAvLyBcdTZDQTFcdTVFMjZcdTgxRUFcdTVERjFcdTc2ODQgbm9kZS5leGVcdUZGMUFcdTc1MjhcdTVCQkZcdTRFM0JcdThGREJcdTdBMEJcdTc2ODQgTm9kZSBcdThENzdcdTY3NjVcdUZGMDhFbGVjdHJvbiBcdTVCQkZcdTRFM0JcdTg5ODFcdTk3NjBcdThGRDlcdTRFMkFcdTVGMDBcdTUxNzNcdTVGNTNcdTY2NkVcdTkwMUEgTm9kZSBcdThERDFcdUZGMDlcclxuICAgIGlmICghaW5zdC5ub2RlRXhlKSBlbnYuRUxFQ1RST05fUlVOX0FTX05PREUgPSAnMSdcclxuICAgIC8vIFx1NjNBN1x1NTIzNlx1NTNGMFx1NUJDNlx1NzgwMVx1NTE2OFx1ODFFQVx1NTJBOFx1RkYxQVx1OEZEOFx1NkNBMVx1NjcwOVx1NTFFRFx1NjM2RVx1NjU4N1x1NEVGNlx1RkYwOFx1N0IyQ1x1NEUwMFx1NkIyMVx1NTQyRlx1NTJBOCAvIFx1NTIxQVx1OTFDRFx1N0Y2RVx1RkYwOVx1NjVGNlx1RkYwQ1x1NzUzMVx1NjNEMlx1NEVGNlx1NzUxRlx1NjIxMFx1NUYzQVx1NUJDNlx1NzgwMVx1NEVBNFx1N0VEOSBTbm93THVtYSBcdTVGNTNcdTUyMURcdTU5Q0JcdTVCQzZcdTc4MDFcclxuICAgIGlmICghZXhpc3RzU3luYyhqb2luKGluc3QuZGlyLCAnY29uZmlnJywgJ3dlYnVpLmpzb24nKSkpIHtcclxuICAgICAgbGV0IHB3ID0gb3B0aW9ucy5wYXNzd29yZCgpXHJcbiAgICAgIGlmICghcHcpIHtcclxuICAgICAgICBwdyA9IGdlbmVyYXRlUGFzc3dvcmQoKVxyXG4gICAgICAgIG9wdGlvbnMuc2F2ZVBhc3N3b3JkKHB3LCB0cnVlKVxyXG4gICAgICAgIGxvZy5pbmZvKCdcdTVERjJcdTRFM0EgU25vd0x1bWEgXHU2M0E3XHU1MjM2XHU1M0YwXHU4MUVBXHU1MkE4XHU3NTFGXHU2MjEwXHU1QkM2XHU3ODAxJylcclxuICAgICAgfVxyXG4gICAgICBlbnYuU05PV0xVTUFfV0VCVUlfQk9PVFNUUkFQX1BBU1NXT1JEID0gcHdcclxuICAgIH1cclxuICAgIGxldCBwcm9jOiBDaGlsZFByb2Nlc3NcclxuICAgIHRyeSB7XHJcbiAgICAgIHByb2MgPSBzcGF3bihleGUsIFsnLi9pbmRleC5tanMnXSwge1xyXG4gICAgICAgIGN3ZDogaW5zdC5kaXIsXHJcbiAgICAgICAgZW52LFxyXG4gICAgICAgIHdpbmRvd3NIaWRlOiB0cnVlLFxyXG4gICAgICAgIGRldGFjaGVkOiBmYWxzZSxcclxuICAgICAgICBzdGRpbzogWydpZ25vcmUnLCAncGlwZScsICdwaXBlJ10sXHJcbiAgICAgIH0pXHJcbiAgICB9IGNhdGNoIChlcnJvcikge1xyXG4gICAgICByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6IGBcdTU0MkZcdTUyQThcdTU5MzFcdThEMjVcdUZGMUEkeyhlcnJvciBhcyBFcnJvcikubWVzc2FnZX1gIH1cclxuICAgIH1cclxuICAgIGNoaWxkID0gcHJvY1xyXG4gICAgLy8gXHU2MzYyXHU4RkRCXHU3QTBCXHU0RTg2XHVGRjBDXHU2NUU3IHRva2VuIFx1NEUwMFx1NUY4Qlx1NEY1Q1x1NUU5RlxyXG4gICAgd2VidWkucmVzZXRUb2tlbigpXHJcbiAgICAvKipcclxuICAgICAqIFx1OEY2Q1x1NTNEMVx1NUI1MFx1OEZEQlx1N0EwQlx1OEY5M1x1NTFGQVx1RkYxQVx1NTNFQVx1NzU1OVx1NjM5Mlx1OTY5Q1x1OTcwMFx1ODk4MVx1NzY4NFx1NTQ0QVx1OEI2Nlx1NEUwRVx1NTE3M1x1OTUyRVx1NzJCNlx1NjAwMVx1RkYxQlx1NTFFRFx1NjM2RVx1MzAwMVx1ODA0QVx1NTkyOVx1NjYwRVx1N0VDNlx1NTQ4Q1x1NEY4Qlx1ODg0Q1x1N0VERlx1OEJBMVx1NEUwRFx1OEZEQlx1NjVFNVx1NUZEN1x1MzAwMlxyXG4gICAgICogQHBhcmFtIGNodW5rIFx1NEUwMFx1NkJCNVx1OEY5M1x1NTFGQVx1MzAwMlxyXG4gICAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICAgKi9cclxuICAgIGNvbnN0IHJlbGF5ID0gKGNodW5rOiBCdWZmZXIpOiB2b2lkID0+IHtcclxuICAgICAgZm9yIChjb25zdCBsaW5lIG9mIGNodW5rLnRvU3RyaW5nKCd1dGY4Jykuc3BsaXQoL1xccj9cXG4vKSkge1xyXG4gICAgICAgIGNvbnN0IHRleHQgPSBsaW5lLnRyaW0oKVxyXG4gICAgICAgIGlmICghdGV4dCkgY29udGludWVcclxuICAgICAgICBpZiAoL1x1NUJDNlx1NzgwMXxwYXNzd29yZHxjcmVkZW50aWFsfFx1NTFFRFx1NjM2RXx0b2tlbi9pLnRlc3QodGV4dCkpIGNvbnRpbnVlXHJcbiAgICAgICAgaWYgKHRleHQuaW5jbHVkZXMoJ1tFdmVudF0nKSB8fCB0ZXh0LmluY2x1ZGVzKCdbQnJpZGdlLkFjdGlvbl0nKSkgY29udGludWVcclxuICAgICAgICAvLyBcdTc2N0RcdTU0MERcdTUzNTVcdUZGMUFcdTU0NEFcdThCNjYvXHU5NTE5XHU4QkVGXHUzMDAxXHU2M0E1XHU1MTY1XHU2RDQxXHU3QTBCXHUzMDAxT25lQm90IFx1NzJCNlx1NjAwMVx1NEUwRVx1NTQyRlx1NTJBOFx1NjgwN1x1OEJCMFx1RkYxQlx1ODA1NFx1N0NGQlx1NEVCQVx1N0YxM1x1NUI1OFx1N0I0OVx1NEY4Qlx1ODg0Q1x1N0VERlx1OEJBMVx1NzZGNFx1NjNBNVx1NEUyMlx1NjM4OVx1MzAwMlxyXG4gICAgICAgIGlmICh0ZXh0LmluY2x1ZGVzKCdya2V5cyBsb2FkZWQnKSkgY29udGludWVcclxuICAgICAgICBjb25zdCBpbXBvcnRhbnQgPSBSRUxBWV9LRUVQLnRlc3QodGV4dCkgfHwgUkVMQVlfV0FSTVVQX0ZBSUxFRC50ZXN0KHRleHQpXHJcbiAgICAgICAgaWYgKCFpbXBvcnRhbnQpIGNvbnRpbnVlXHJcbiAgICAgICAgY29uc3QgY3V0ID0gdGV4dC5zbGljZSgwLCA0MDApXHJcbiAgICAgICAgLy8gXHU2MjhBIFNub3dMdW1hIFx1ODFFQVx1NUUyNlx1NzY4NFx1N0VBN1x1NTIyQlx1NUUyNlx1OEZDN1x1Njc2NVx1RkYwQ1x1OTc2Mlx1Njc3Rlx1NjMwOVx1N0VBN1x1NTIyQlx1OEZDN1x1NkVFNFx1NjVGNlx1NTQ0QVx1OEI2Nlx1NEUwRFx1NEYxQVx1ODhBQiBkZWJ1ZyBcdTZERjlcdTZDQTFcdTMwMDJcclxuICAgICAgICBpZiAoL1xcYihFUlJPUnxGQVRBTClcXGIvLnRlc3QodGV4dCkpIGxvZy5lcnJvcihjdXQpXHJcbiAgICAgICAgZWxzZSBpZiAoL1xcYldBUk5cXGIvLnRlc3QodGV4dCkpIGxvZy53YXJuKGN1dClcclxuICAgICAgICBlbHNlIGxvZy5kZWJ1ZyhjdXQpXHJcbiAgICAgIH1cclxuICAgIH1cclxuICAgIHByb2Muc3Rkb3V0Py5vbignZGF0YScsIHJlbGF5KVxyXG4gICAgcHJvYy5zdGRlcnI/Lm9uKCdkYXRhJywgcmVsYXkpXHJcbiAgICBwcm9jLm9uKCdleGl0JywgKGNvZGUpID0+IHtcclxuICAgICAgbG9nLndhcm4oYFNub3dMdW1hIFx1OTAwMFx1NTFGQVx1NEU4Nlx1RkYwOGNvZGUgJHtjb2RlfVx1RkYwOWApXHJcbiAgICAgIGlmIChjaGlsZCA9PT0gcHJvYykgY2hpbGQgPSBudWxsXHJcbiAgICB9KVxyXG4gICAgcHJvYy5vbignZXJyb3InLCAoZXJyb3IpID0+IHtcclxuICAgICAgbG9nLndhcm4oJ1x1NTQyRlx1NTJBOCBTbm93THVtYSBcdTUxRkFcdTk1MTlcdUZGMUEnLCBlcnJvci5tZXNzYWdlKVxyXG4gICAgICBpZiAoY2hpbGQgPT09IHByb2MpIGNoaWxkID0gbnVsbFxyXG4gICAgfSlcclxuICAgIGxvZy5pbmZvKGBcdTVERjJcdTU3MjhcdTU0MEVcdTUzRjBcdTU0MkZcdTUyQTggU25vd0x1bWFcdUZGMDhwaWQgJHtwcm9jLnBpZCA/PyAnPyd9XHVGRjA5YClcclxuXHJcbiAgICBmb3IgKGxldCB3YWl0ZWQgPSAwOyB3YWl0ZWQgPCBTVEFSVF9USU1FT1VUOyB3YWl0ZWQgKz0gU1RBUlRfSU5URVJWQUwpIHtcclxuICAgICAgYXdhaXQgc2xlZXAoU1RBUlRfSU5URVJWQUwpXHJcbiAgICAgIGlmIChhd2FpdCB3ZWJ1aS5ydW5uaW5nKCkpIHtcclxuICAgICAgICBsb2cuaW5mbyhgU25vd0x1bWEgXHU2M0E3XHU1MjM2XHU1M0YwXHU1REYyXHU1NDJGXHU1MkE4XHVGRjA4JHt3ZWJ1aS5iYXNlKCl9XHVGRjA5YClcclxuICAgICAgICAvLyBcdTUyMUFcdTU0MkZcdTUyQThcdTY1RjZcdTVCQzZcdTc4MDFcdTY2MkZcdTYzRDJcdTRFRjZcdTgxRUFcdTVERjFcdTRFQTRcdThGQzdcdTUzQkJcdTc2ODRcdUZGMENcdTc2N0JcdTVGNTVcdTRFMDBcdTZCMjFcdTVGQzVcdTYyMTBcdUZGMUJcdTRFNEJcdTU0MEVcdTk3NjJcdTY3N0ZcdTVDMzFcdTgwRkRcdTY2M0VcdTc5M0FcdTUxQzZcdTc4NkVcdTcyQjZcdTYwMDFcclxuICAgICAgICB2b2lkIHdlYnVpLmxvZ2luKCkuY2F0Y2goKCkgPT4ge30pXHJcbiAgICAgICAgcmV0dXJuIHsgb2s6IHRydWUsIG1lc3NhZ2U6ICdcdTVERjJcdTU0MkZcdTUyQTgnIH1cclxuICAgICAgfVxyXG4gICAgICBpZiAoIWFsaXZlKCkpIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogJ1Nub3dMdW1hIFx1NTQyRlx1NTJBOFx1NTQwRVx1OUE2Q1x1NEUwQVx1OTAwMFx1NTFGQVx1NEU4Nlx1RkYwOFx1NzcwQlx1NjVFNVx1NUZEN1x1OTFDQ1x1NzY4NCBzbm93bHVtYSBcdTZCQjVcdUZGMDknIH1cclxuICAgIH1cclxuICAgIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogJ1x1N0I0OVx1NEU4NiAyMCBcdTc5RDJcdTYzQTdcdTUyMzZcdTUzRjBcdThGRDhcdTZDQTFcdThENzdcdTY3NjVcdUZGMDhcdTc3MEJcdTY1RTVcdTVGRDdcdTkxQ0NcdTc2ODQgc25vd2x1bWEgXHU2QkI1XHVGRjA5JyB9XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTU0MkZcdTUyQThcdTRFMDBcdTZCMjFcdUZGMDhcdThGREVcdTcwQjlcdTU5MERcdTc1MjhcdTU0MENcdTRFMDBcdTRFMkEgUHJvbWlzZVx1RkYwOVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NTQyRlx1NTJBOFx1N0VEM1x1Njc5Q1x1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIHN0YXJ0T25jZSgpOiBQcm9taXNlPFNub3dMdW1hUmVzdWx0PiB7XHJcbiAgICBpZiAoIXBlbmRpbmcpIHtcclxuICAgICAgcGVuZGluZyA9IGxhdW5jaCgpLmZpbmFsbHkoKCkgPT4ge1xyXG4gICAgICAgIHBlbmRpbmcgPSBudWxsXHJcbiAgICAgIH0pXHJcbiAgICB9XHJcbiAgICByZXR1cm4gcGVuZGluZ1xyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU4RkQ5XHU0RTJBXHU4RkRCXHU3QTBCXHU4RkQ4XHU1NzI4XHU0RTBEXHU1NzI4XHVGRjA4XHU1MjI0XHU2NUFEIFFRIFx1NjYyRlx1NTQyNlx1ODhBQlx1NTE3M1x1NjM4OVx1RkYxQlx1NEUwRFx1NEY5RFx1OEQ1NiBTbm93THVtYSBcdTYzQTdcdTUyMzZcdTUzRjBcdTc2N0JcdTVGNTVcdUZGMDlcdTMwMDJcclxuICAgKiBAcGFyYW0gcGlkIFx1OEZEQlx1N0EwQlx1NTNGN1x1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1OEZEQlx1N0EwQlx1NUI1OFx1NTcyOFx1RkYwOFx1NTQyQlx1NjVFMFx1Njc0M1x1OTY1MFx1NjdFNVx1OEJFMlx1RkYwQ1x1OTBBM1x1NEU1Rlx1OEJGNFx1NjYwRVx1NUI4M1x1OEZEOFx1NkQzQlx1Nzc0MFx1RkYwOVx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIHBpZEFsaXZlKHBpZDogbnVtYmVyKTogYm9vbGVhbiB7XHJcbiAgICB0cnkge1xyXG4gICAgICBwcm9jZXNzLmtpbGwocGlkLCAwKVxyXG4gICAgICByZXR1cm4gdHJ1ZVxyXG4gICAgfSBjYXRjaCAoZXJyb3IpIHtcclxuICAgICAgLy8gRVNSQ0ggPSBcdThGREJcdTdBMEJcdTRFMERcdTVCNThcdTU3MjhcdUZGMUJFUEVSTSA9IFx1OEZEQlx1N0EwQlx1NTcyOFx1NEY0Nlx1NkNBMVx1Njc0M1x1OTY1MFx1RkYwQ1x1NEVDRFx1NzEzNlx1N0I5N1x1NkQzQlx1Nzc0MFxyXG4gICAgICByZXR1cm4gKGVycm9yIGFzIE5vZGVKUy5FcnJub0V4Y2VwdGlvbikuY29kZSA9PT0gJ0VQRVJNJ1xyXG4gICAgfVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU1NDBFXHU1M0YwXHU1QkY5XHU4RDI2XHVGRjFBXHU4QkE5XHUzMDBDUVEgXHU1REYyXHU2M0E1XHU1MTY1XHUzMDBEXHU4RERGXHU0RTBBXHU3NzFGXHU1QjlFXHU3MkI2XHU2MDAxXHVGRjA4XHU1M0VBXHU4QkIwXHU3MkI2XHU2MDAxXHU3RkZCXHU4RjZDXHVGRjBDXHU0RTBEXHU1MjM3XHU2NUY2XHU5NUY0XHU3RUJGXHVGRjA5XHUzMDAyXHJcbiAgICogQHBhcmFtIHJ1bm5pbmcgXHU1RjUzXHU1MjREXHU2M0EyXHU2RDRCXHU1MjMwXHU3Njg0IFNub3dMdW1hIFx1OEZEMFx1ODg0Q1x1NzJCNlx1NjAwMVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIHJlY29uY2lsZUF0dGFjaChydW5uaW5nOiBib29sZWFuKTogUHJvbWlzZTx2b2lkPiB7XHJcbiAgICBpZiAoIXJ1bm5pbmcpIHtcclxuICAgICAgLy8gU25vd0x1bWEgXHU2Q0ExXHU0RTg2XHVGRjBDXHU2Q0U4XHU1MTY1XHU5NjhGXHU1QjgzXHU0RTAwXHU4RDc3XHU2Q0ExXHVGRjFBXHU2NUU3XHU3RUQzXHU4QkJBXHUzMDAxXHU4RkRCXHU3QTBCXHU1M0Y3XHUzMDAxXHU1Rjg1XHU2ODM4XHU1QkY5XHU0RTAwXHU1RjhCXHU0RjVDXHU1RTlGXHJcbiAgICAgIGlmIChsYXN0QXR0YWNoLm9rKSB7XHJcbiAgICAgICAgbGFzdEF0dGFjaCA9IHsgYXQ6IDAsIG9rOiBmYWxzZSwgbWVzc2FnZTogJycgfVxyXG4gICAgICAgIGxvZy5pbmZvKCdTbm93THVtYSBcdTVERjJcdTUwNUNcdTZCNjJcdUZGMENcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTc2ODRcdTYzQTVcdTUxNjVcdTRFMDBcdTVFNzZcdTU5MzFcdTY1NDgnKVxyXG4gICAgICB9XHJcbiAgICAgIGxhc3RJbmplY3RlZFBpZCA9IG51bGxcclxuICAgICAgcGVuZGluZ1ZlcmlmeSA9IG51bGxcclxuICAgICAgcmV0dXJuXHJcbiAgICB9XHJcbiAgICAvLyBcdTdCMkNcdTRFMDBcdTkwNTNcdUZGMDhcdTRFMERcdTk3MDBcdTg5ODFcdTYzQTdcdTUyMzZcdTUzRjBcdTc2N0JcdTVGNTVcdUZGMDlcdUZGMUFcdTYyMTFcdTRFRUNcdTZDRThcdTUxNjVcdThGQzdcdTc2ODRcdTkwQTNcdTRFMkEgUVEgXHU4RkRCXHU3QTBCXHU2Q0ExXHU0RTg2XHVGRjBDXHU2Q0U4XHU1MTY1XHU0RTAwXHU1QjlBXHU4RERGXHU3NzQwXHU2Q0ExXHU0RTg2XHJcbiAgICBpZiAobGFzdEluamVjdGVkUGlkICE9PSBudWxsICYmICFwaWRBbGl2ZShsYXN0SW5qZWN0ZWRQaWQpKSB7XHJcbiAgICAgIGNvbnN0IHBpZCA9IGxhc3RJbmplY3RlZFBpZFxyXG4gICAgICBsYXN0QXR0YWNoID0geyBhdDogMCwgb2s6IGZhbHNlLCBtZXNzYWdlOiAnJyB9XHJcbiAgICAgIGxhc3RJbmplY3RlZFBpZCA9IG51bGxcclxuICAgICAgaWYgKHBlbmRpbmdWZXJpZnkgPT09IHBpZCkgcGVuZGluZ1ZlcmlmeSA9IG51bGxcclxuICAgICAgbG9nLmluZm8oYFx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1NzY4NCBRUSBcdThGREJcdTdBMEJcdUZGMDhwaWQgJHtwaWR9XHVGRjA5XHU1REYyXHU5MDAwXHU1MUZBXHVGRjBDXHU2M0E1XHU1MTY1XHU3MkI2XHU2MDAxXHU1REYyXHU2NkY0XHU2QjYzXHU0RTNBXHU2NzJBXHU2M0E1XHU1MTY1YClcclxuICAgICAgcmV0dXJuXHJcbiAgICB9XHJcbiAgICAvLyBcdTVGODVcdTY4MzhcdTVCRjlcdTc2ODRcdThGREJcdTdBMEJcdTRFNUZcdTZDQTFcdTRFODZcdUZGMUFcdTZDQTFcdTY3MDkgaG9vayBcdTUzRUZcdTY4MzhcdTVCRjlcdUZGMENcdTYyNEJcdTY3QzRcdTRFMDBcdThENzdcdTRGNUNcdTVFOUZcclxuICAgIGlmIChwZW5kaW5nVmVyaWZ5ICE9PSBudWxsICYmICFwaWRBbGl2ZShwZW5kaW5nVmVyaWZ5KSkgcGVuZGluZ1ZlcmlmeSA9IG51bGxcclxuICAgIC8vIFx1N0IyQ1x1NEU4Q1x1OTA1M1x1OTcwMFx1ODk4MVx1NzY3Qlx1NUY1NVx1RkYxQVx1NkNBMSB0b2tlbiBcdTY1RjZcdThERjNcdThGQzdcdThGREJcdTdBMEJcdTY4MzhcdTVCRjlcdUZGMENcdTdFRERcdTRFMERcdTRFM0FcdTRFODZcdTVCRjlcdThEMjZcdTUzQkJcdTYyNTMgL2FwaS9sb2dpblxyXG4gICAgaWYgKCF3ZWJ1aS5oYXNUb2tlbigpKSByZXR1cm5cclxuICAgIGlmIChEYXRlLm5vdygpIC0gbGFzdFJlY29uY2lsZUF0IDwgUkVDT05DSUxFX0lOVEVSVkFMKSByZXR1cm5cclxuICAgIGxhc3RSZWNvbmNpbGVBdCA9IERhdGUubm93KClcclxuICAgIC8vIFx1NTIxQVx1NjNBNVx1NTE2NVx1NjIxMFx1NTI5Rlx1NzY4NFx1NTFFMFx1NzlEMlx1NTE4NSBob29rIFx1OEZERVx1NjNBNVx1NTNFRlx1ODBGRFx1OEZEOFx1NkNBMVx1NUVGQVx1NTk3RFx1RkYwQ1x1OEZEOVx1NjcxRlx1OTVGNFx1NTNFQVx1ODg2NVx1NEUwRFx1NEY1Q1x1NUU5RlxyXG4gICAgY29uc3QgaW5HcmFjZSA9IGxhc3RBdHRhY2gub2sgJiYgRGF0ZS5ub3coKSAtIGxhc3RBdHRhY2guYXQgPCBSRUNPTkNJTEVfR1JBQ0VcclxuICAgIGxldCBsaXN0OiBTbm93THVtYVByb2Nlc3NbXVxyXG4gICAgdHJ5IHtcclxuICAgICAgbGlzdCA9IGF3YWl0IHdlYnVpLnByb2Nlc3NlcygpXHJcbiAgICB9IGNhdGNoIHtcclxuICAgICAgLy8gXHU2M0E3XHU1MjM2XHU1M0YwXHU4RkQ5XHU4RjZFXHU2Q0ExXHU1NkRFXHU4QkREXHVGRjFBXHU0RkREXHU2MzAxXHU3M0IwXHU3MkI2XHVGRjBDXHU0RTBCXHU0RTAwXHU4RjZFXHU1MThEXHU1QkY5XHJcbiAgICAgIHJldHVyblxyXG4gICAgfVxyXG4gICAgcmVtZW1iZXJCb3ROaWNrbmFtZShsaXN0KVxyXG4gICAgY29uc3QgYm90ID0gYm90UVEoKVxyXG4gICAgLyoqXHJcbiAgICAgKiBcdThGRDlcdTRFMkFcdThGREJcdTdBMEJcdTY2MkZcdTRFMERcdTY2MkZcdTYyMTFcdTRFRUNcdTZDRThcdTUxNjVcdTc2ODRcdUZGMDhcdTY3MkNcdTZCMjFcdThCQjBcdTVGNTVcdTYyMTZcdTVGODVcdTY4MzhcdTVCRjlcdTc2ODRcdUZGMDlcdTMwMDJcdTUyMkJcdTRFQkFcdTYyNEJcdTUyQThcdTYzQTVcdTUxNjVcdTc2ODRcdThGREJcdTdBMEJcdTRFMDBcdTVGOEJcdTRFMERcdTc4QjBcdTMwMDJcclxuICAgICAqIEBwYXJhbSBpdGVtIFx1OEZEQlx1N0EwQlx1MzAwMlxyXG4gICAgICogQHJldHVybnMgXHU2NjJGID0gXHU1M0VGXHU0RUU1XHU2MzA5XHU1QkY5XHU4RDI2XHU3RUQzXHU4QkJBXHU1OTA0XHU3NDA2XHUzMDAyXHJcbiAgICAgKi9cclxuICAgIGNvbnN0IG91cnMgPSAoaXRlbTogU25vd0x1bWFQcm9jZXNzKTogYm9vbGVhbiA9PiBpdGVtLnBpZCA9PT0gbGFzdEluamVjdGVkUGlkIHx8IGl0ZW0ucGlkID09PSBwZW5kaW5nVmVyaWZ5XHJcbiAgICAvLyBcdThFQUJcdTRFRkRcdTVERjJcdTc4NkVcdThCQTRcdTRFMTRcdTRFMERcdTY2MkZcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdUZGMUFcdTdBQ0JcdTUyM0JcdTY0QTRcdTk1MDBcdTMwMDJcdTRFM0JcdTRFQkFcdTc2ODRcdTRFM0JcdTUzRjdcdTdFRERcdTRFMERcdTgwRkRcdTc1NTlcdTU3MjggaG9vayBcdTRFMEFcdUZGMDhcdTg5QzFcdTY1ODdcdTRFRjZcdTU5MzRcdTc2ODRcdTc4NkNcdTdFQTZcdTY3NUZcdUZGMDlcclxuICAgIGNvbnN0IGltcG9zdG9yID0gbGlzdC5maW5kKFxyXG4gICAgICAoaXRlbSkgPT4gb3VycyhpdGVtKSAmJiBpdGVtLmluamVjdGVkICYmIGJvdCAhPT0gJycgJiYgaXRlbS51aW4gIT09ICcnICYmIGl0ZW0udWluICE9PSBib3QsXHJcbiAgICApXHJcbiAgICBpZiAoaW1wb3N0b3IpIHtcclxuICAgICAgY29uc3QgcGlkID0gaW1wb3N0b3IucGlkXHJcbiAgICAgIGxldCB1bmRvbmUgPSBmYWxzZVxyXG4gICAgICB0cnkge1xyXG4gICAgICAgIHVuZG9uZSA9IChhd2FpdCB3ZWJ1aS51bmxvYWQocGlkKSkub2tcclxuICAgICAgfSBjYXRjaCAoZXJyb3IpIHtcclxuICAgICAgICBsb2cud2FybihgXHU2NEE0XHU5NTAwIHBpZCAke3BpZH0gXHU3Njg0XHU2Q0U4XHU1MTY1XHU1MUZBXHU5NTE5XHVGRjFBJHsoZXJyb3IgYXMgRXJyb3IpLm1lc3NhZ2V9YClcclxuICAgICAgfVxyXG4gICAgICBpZiAodW5kb25lKSB7XHJcbiAgICAgICAgbGFzdEF0dGFjaCA9IHtcclxuICAgICAgICAgIGF0OiBEYXRlLm5vdygpLFxyXG4gICAgICAgICAgb2s6IGZhbHNlLFxyXG4gICAgICAgICAgbWVzc2FnZTogYHBpZCAke3BpZH0gXHU3NjdCXHU1RjU1XHU3Njg0XHU2NjJGICR7aW1wb3N0b3IudWlufVx1RkYwQ1x1NEUwRFx1NjYyRlx1NjczQVx1NTY2OFx1NEVCQVx1NTNGNyAke2JvdH1cdUZGMENcdTVERjJcdTY0QTRcdTk1MDBcdTYzQTVcdTUxNjVgLFxyXG4gICAgICAgIH1cclxuICAgICAgICBsYXN0SW5qZWN0ZWRQaWQgPSBudWxsXHJcbiAgICAgICAgcGVuZGluZ1ZlcmlmeSA9IG51bGxcclxuICAgICAgICBsb2cud2FybihsYXN0QXR0YWNoLm1lc3NhZ2UpXHJcbiAgICAgIH0gZWxzZSB7XHJcbiAgICAgICAgLy8gXHU2NEE0XHU0RTBEXHU2Mzg5XHU1QzMxXHU2MzA5XHU2NzJBXHU2M0E1XHU1MTY1XHU1OTA0XHU3NDA2XHVGRjBDXHU0RTBCXHU0RTAwXHU4RjZFXHU2M0E1XHU3NzQwXHU2NEE0XHVGRjFBXHU1MjJCXHU4QkE5XHU5NTE5XHU4QkVGXHU4RDI2XHU1M0Y3XHU0RTAwXHU3NkY0XHU2MzAyXHU1NzI4IGhvb2sgXHU0RTBBXHJcbiAgICAgICAgbGFzdEF0dGFjaCA9IHsgYXQ6IDAsIG9rOiBmYWxzZSwgbWVzc2FnZTogJycgfVxyXG4gICAgICAgIGxvZy53YXJuKGBwaWQgJHtwaWR9IFx1NzY3Qlx1NUY1NVx1NzY4NFx1NjYyRiAke2ltcG9zdG9yLnVpbn1cdUZGMENcdTRFMERcdTY2MkZcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjcgJHtib3R9XHVGRjBDXHU0RjQ2XHU2NEE0XHU5NTAwXHU2Q0U4XHU1MTY1XHU1OTMxXHU4RDI1XHVGRjBDXHU0RTBCXHU0RTAwXHU4RjZFXHU5MUNEXHU4QkQ1YClcclxuICAgICAgfVxyXG4gICAgICByZXR1cm5cclxuICAgIH1cclxuICAgIC8vIFx1NTNFQVx1OEJBNFx1MzAwQ1x1OEQyNlx1NTNGN1x1Nzg2RVx1OEJBNFx1NjYyRlx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1MzAwRFx1NzY4NFx1OEZEQlx1N0EwQlx1RkYxQlx1OEJBNFx1NEUwRFx1NTFGQVx1NTNGN1x1NzY4NFx1N0VERFx1NEUwRFx1NTM0N1x1N0VBN1x1NjIxMFx1NURGMlx1NjNBNVx1NTE2NVxyXG4gICAgY29uc3QgbWluZSA9IGxpc3QuZmluZCgoaXRlbSkgPT4gaXRlbS5pbmplY3RlZCAmJiBpdGVtLmNvbm5lY3RlZCAmJiBib3QgIT09ICcnICYmIGl0ZW0udWluID09PSBib3QpXHJcbiAgICAvLyBcdTYyMTFcdTRFRUNcdTZDRThcdTUxNjVcdTc2ODRcdThGREJcdTdBMEJcdThGRDhcdTU3MjhcdTMwMDFcdThGREVcdTYzQTVcdTRFNUZcdTZCNjNcdTVFMzhcdUZGMENcdTUzRUFcdTY2MkYgU25vd0x1bWEgXHU4RkQ4XHU2Q0ExXHU2MkE1XHU1MUZBXHU4RDI2XHU1M0Y3XHVGRjFBXHU0RkREXHU2MzAxXHU1Rjg1XHU2ODM4XHU1QkY5XHVGRjBDXHU2NUUyXHU0RTBEXHU1MzQ3XHU3RUE3XHU0RTVGXHU0RTBEXHU0RjVDXHU1RTlGXHJcbiAgICBjb25zdCB1bnJlc29sdmVkID1cclxuICAgICAgcGVuZGluZ1ZlcmlmeSAhPT0gbnVsbCAmJlxyXG4gICAgICBsaXN0LnNvbWUoKGl0ZW0pID0+IGl0ZW0ucGlkID09PSBwZW5kaW5nVmVyaWZ5ICYmIGl0ZW0uaW5qZWN0ZWQgJiYgaXRlbS5jb25uZWN0ZWQgJiYgaXRlbS51aW4gPT09ICcnKVxyXG4gICAgaWYgKG1pbmUpIHtcclxuICAgICAgbGFzdEluamVjdGVkUGlkID0gbWluZS5waWRcclxuICAgICAgaWYgKCFsYXN0QXR0YWNoLm9rKSB7XHJcbiAgICAgICAgbGFzdEF0dGFjaCA9IHsgYXQ6IERhdGUubm93KCksIG9rOiB0cnVlLCBtZXNzYWdlOiBgXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHVGRjA4cGlkICR7bWluZS5waWR9XHVGRjA5XHU1REYyXHU2M0E1XHU1MTY1YCB9XHJcbiAgICAgICAgbG9nLmluZm8oYFx1NTNEMVx1NzNCMFx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1NURGMlx1NjNBNVx1NTE2NVx1RkYwOHBpZCAke21pbmUucGlkfVx1RkYwOVx1RkYwQ1x1NjNBNVx1NTE2NVx1NzJCNlx1NjAwMVx1NURGMlx1NjZGNFx1NkI2M2ApXHJcbiAgICAgIH1cclxuICAgIH0gZWxzZSBpZiAobGFzdEF0dGFjaC5vayAmJiAhaW5HcmFjZSAmJiAhdW5yZXNvbHZlZCkge1xyXG4gICAgICBsYXN0QXR0YWNoID0geyBhdDogMCwgb2s6IGZhbHNlLCBtZXNzYWdlOiAnJyB9XHJcbiAgICAgIC8vIGhvb2sgXHU4RkQ4XHU1NzI4XHU3Njg0XHU0RkREXHU3NTU5XHU4RkRCXHU3QTBCXHU1M0Y3XHVGRjA4XHU2NEE0XHU5NTAwXHU2NUY2XHU3NTI4XHVGRjA5XHVGRjBDaG9vayBcdTZDQTFcdTRFODZcdTc2ODRcdTRFMjJcdTYzODlcdUZGMUJcdTY4MzhcdTVCRjlcdTYyNEJcdTY3QzRcdTUzRUFcdTU3MjggaG9vayBcdTZDQTFcdTRFODZcdTY1RjZcdTRGNUNcdTVFOUZcclxuICAgICAgY29uc3QgaG9va2VkID0gbGFzdEluamVjdGVkUGlkICE9PSBudWxsICYmIGxpc3Quc29tZSgoaXRlbSkgPT4gaXRlbS5waWQgPT09IGxhc3RJbmplY3RlZFBpZCAmJiBpdGVtLmluamVjdGVkKVxyXG4gICAgICBpZiAoIWhvb2tlZCkgbGFzdEluamVjdGVkUGlkID0gbnVsbFxyXG4gICAgICBpZiAocGVuZGluZ1ZlcmlmeSAhPT0gbnVsbCAmJiAhbGlzdC5zb21lKChpdGVtKSA9PiBpdGVtLnBpZCA9PT0gcGVuZGluZ1ZlcmlmeSAmJiBpdGVtLmluamVjdGVkKSkge1xyXG4gICAgICAgIHBlbmRpbmdWZXJpZnkgPSBudWxsXHJcbiAgICAgIH1cclxuICAgICAgbG9nLmluZm8oJ1x1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1NzY4NFx1NjNBNVx1NTE2NVx1NURGMlx1NTkzMVx1NjU0OFx1RkYwOFx1OEZEQlx1N0EwQlx1NEUwRFx1NTcyOFx1NjIxNiBob29rIFx1ODhBQlx1NjRBNFx1OTUwMFx1RkYwOVx1RkYwQ1x1NjNBNVx1NTE2NVx1NzJCNlx1NjAwMVx1NURGMlx1NjZGNFx1NkI2M1x1NEUzQVx1NjcyQVx1NjNBNVx1NTE2NScpXHJcbiAgICB9XHJcbiAgfVxyXG5cclxuICByZXR1cm4ge1xyXG4gICAgYXN5bmMgcnVubmluZygpOiBQcm9taXNlPGJvb2xlYW4+IHtcclxuICAgICAgcmV0dXJuIGFsaXZlKCkgfHwgKGF3YWl0IHdlYnVpLnJ1bm5pbmcoKSkgfHwgKGF3YWl0IHByb2JlTGlzdGVuaW5nKCkpXHJcbiAgICB9LFxyXG4gICAgaXNTdGFydGluZygpOiBib29sZWFuIHtcclxuICAgICAgcmV0dXJuIHBlbmRpbmcgIT09IG51bGxcclxuICAgIH0sXHJcbiAgICBzdGFydDogc3RhcnRPbmNlLFxyXG4gICAgcHJvY2Vzc2VzKCk6IFByb21pc2U8U25vd0x1bWFQcm9jZXNzW10+IHtcclxuICAgICAgcmV0dXJuIHdlYnVpLnByb2Nlc3NlcygpLnRoZW4oKGxpc3QpID0+IHtcclxuICAgICAgICByZW1lbWJlckJvdE5pY2tuYW1lKGxpc3QpXHJcbiAgICAgICAgcmV0dXJuIGxpc3RcclxuICAgICAgfSlcclxuICAgIH0sXHJcbiAgICByZWZyZXNoUHJvY2VzcyhwaWQ6IG51bWJlcik6IFByb21pc2U8U25vd0x1bWFQcm9jZXNzIHwgbnVsbD4ge1xyXG4gICAgICByZXR1cm4gd2VidWkucmVmcmVzaFByb2Nlc3MocGlkKS50aGVuKChwcm9jKSA9PiB7XHJcbiAgICAgICAgaWYgKHByb2MpIHJlbWVtYmVyQm90Tmlja25hbWUoW3Byb2NdKVxyXG4gICAgICAgIHJldHVybiBwcm9jXHJcbiAgICAgIH0pXHJcbiAgICB9LFxyXG4gICAgYXN5bmMgYXR0YWNoQm90KHBpZD86IG51bWJlcik6IFByb21pc2U8QXR0YWNoUmVzdWx0PiB7XHJcbiAgICAgIGNvbnN0IGJvdCA9IGJvdFFRKClcclxuICAgICAgaWYgKCFib3QpIHJldHVybiByZWNvcmQoZmFsc2UsICdcdThGRDhcdTZDQTFcdTU4NkJcdTY3M0FcdTU2NjhcdTRFQkEgUVEgXHU1M0Y3JylcclxuICAgICAgLy8gXHU4QkZCXHU4RkRCXHU3QTBCXHU1MjE3XHU4ODY4XHU1RkM1XHU5ODdCXHU5NzYwXHU2M0E3XHU1MjM2XHU1M0YwXHVGRjFBXHU1QjgzXHU2Q0ExXHU1NzI4XHU4REQxXHU2NUY2XHU1MTQ4XHU3RUQ5XHU1MUZBXHU2NjBFXHU3ODZFXHU1MzlGXHU1NkUwXHVGRjBDXHU1MjJCXHU2MjhBIGZldGNoIFx1NzY4NFx1NUU5NVx1NUM0Mlx1NjJBNVx1OTUxOVx1NzZGNFx1NjNBNVx1NzUyOVx1N0VEOVx1NEUzQlx1NEVCQVxyXG4gICAgICBpZiAoIShhd2FpdCB3ZWJ1aS5ydW5uaW5nKCkpKSB7XHJcbiAgICAgICAgcmV0dXJuIHJlY29yZChcclxuICAgICAgICAgIGZhbHNlLFxyXG4gICAgICAgICAgcGVuZGluZyA/ICdTbm93THVtYSBcdTZCNjNcdTU3MjhcdTU0MkZcdTUyQThcdUZGMUFcdTdCNDlcdTYzQTdcdTUyMzZcdTUzRjBcdThENzdcdTY3NjVcdTUxOERcdTYzQTVcdTUxNjUnIDogJ1Nub3dMdW1hIFx1NjcyQVx1NTQyRlx1NTJBOFx1RkYxQVx1NTE0OFx1NTQyRlx1NTJBOCBTbm93THVtYSBcdTUxOERcdTYzQTVcdTUxNjUnLFxyXG4gICAgICAgIClcclxuICAgICAgfVxyXG4gICAgICBsZXQgbGlzdDogU25vd0x1bWFQcm9jZXNzW11cclxuICAgICAgdHJ5IHtcclxuICAgICAgICBsaXN0ID0gYXdhaXQgd2VidWkucHJvY2Vzc2VzKClcclxuICAgICAgfSBjYXRjaCAoZXJyb3IpIHtcclxuICAgICAgICByZXR1cm4gcmVjb3JkKGZhbHNlLCBgXHU4QkZCXHU0RTBEXHU1MjMwIFFRIFx1OEZEQlx1N0EwQlx1NTIxN1x1ODg2OFx1RkYxQSR7ZGVzY3JpYmVQcm9jZXNzTGlzdEVycm9yKGVycm9yKX1gKVxyXG4gICAgICB9XHJcbiAgICAgIC8vIFNub3dMdW1hIFx1NzY4NFx1OEQyNlx1NTNGN1x1N0YxM1x1NUI1OFx1NTNFQVx1NTcyOFx1NUI4M1x1ODFFQVx1NURGMVx1ODlDOVx1NUY5N1x1MzAwQ1x1ODEwRlx1MzAwRFx1NjVGNlx1NjI0RFx1NTIzN1x1NjVCMFx1RkYxQVFRIFx1OTAwMFx1NTFGQVx1NTE4RFx1NzY3Qlx1NUY1NVx1NTQwRVx1NTNFRlx1ODBGRFx1NEUwMFx1NzZGNFx1N0VEOVx1NjVFN1x1NzY4NCBudWxsXHUzMDAyXHJcbiAgICAgIC8vIFx1NkNBMVx1OEJBNFx1NTFGQVx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1MzAwMVx1NTNDOFx1NjcwOVx1OEJBNFx1NEUwRFx1NTFGQVx1NTNGN1x1NzY4NFx1OEZEQlx1N0EwQlx1NjVGNlx1RkYwQ1x1NTE0OFx1OEJBOVx1NjNBN1x1NTIzNlx1NTNGMFx1OTAxMFx1NEUyQVx1OTFDRFx1NjVCMFx1NjNBMlx1NkQ0Qlx1RkYwQ1x1NTE4RFx1NjMxMVx1MzAwMlxyXG4gICAgICBpZiAoIWxpc3Quc29tZSgoaXRlbSkgPT4gaXRlbS51aW4gPT09IGJvdCkgJiYgbGlzdC5zb21lKChpdGVtKSA9PiAhaXRlbS51aW4pKSB7XHJcbiAgICAgICAgbGlzdCA9IGF3YWl0IFByb21pc2UuYWxsKFxyXG4gICAgICAgICAgbGlzdC5tYXAoYXN5bmMgKGl0ZW0pID0+IHtcclxuICAgICAgICAgICAgaWYgKGl0ZW0udWluKSByZXR1cm4gaXRlbVxyXG4gICAgICAgICAgICB0cnkge1xyXG4gICAgICAgICAgICAgIHJldHVybiAoYXdhaXQgd2VidWkucmVmcmVzaFByb2Nlc3MoaXRlbS5waWQpKSA/PyBpdGVtXHJcbiAgICAgICAgICAgIH0gY2F0Y2gge1xyXG4gICAgICAgICAgICAgIHJldHVybiBpdGVtXHJcbiAgICAgICAgICAgIH1cclxuICAgICAgICAgIH0pLFxyXG4gICAgICAgIClcclxuICAgICAgfVxyXG4gICAgICBsZXQgcHJvYzogU25vd0x1bWFQcm9jZXNzIHwgbnVsbCA9IG51bGxcclxuICAgICAgbGV0IHJlYXNvbiA9ICcnXHJcbiAgICAgIGlmICh0eXBlb2YgcGlkID09PSAnbnVtYmVyJyAmJiBwaWQgPiAwKSB7XHJcbiAgICAgICAgLy8gXHU1NDExXHU1QkZDXHU5MDEwXHU4ODRDXHU2M0E1XHU1MTY1XHVGRjFBXHU1M0VBXHU4QkE0XHU3NTI4XHU2MjM3XHU3MEI5XHU3Njg0XHU5MEEzXHU0RTAwXHU0RTJBXHU4RkRCXHU3QTBCXHVGRjBDXHU0RTBEXHU1MThEXHU2MzA5XHU1M0Y3XHU5MUNEXHU2NUIwXHU2MzExXHJcbiAgICAgICAgY29uc3QgZm91bmQgPSBsaXN0LmZpbmQoKGl0ZW0pID0+IGl0ZW0ucGlkID09PSBwaWQpXHJcbiAgICAgICAgaWYgKCFmb3VuZCkgcmV0dXJuIHJlY29yZChmYWxzZSwgYFx1OEZEQlx1N0EwQiAke3BpZH0gXHU1REYyXHU3RUNGXHU0RTBEXHU1NzI4XHU0RTg2XHVGRjBDXHU1MjM3XHU2NUIwXHU1MjE3XHU4ODY4XHU1MThEXHU4QkQ1YClcclxuICAgICAgICBpZiAoIWZvdW5kLnVpbikgcmV0dXJuIHJlY29yZChmYWxzZSwgJ1x1OEZEOVx1NEUyQVx1OEZEQlx1N0EwQlx1OEJBNFx1NEUwRFx1NTFGQVx1NzY3Qlx1NUY1NVx1NzY4NFx1NTNGN1x1RkYxQlx1NTE0OFx1NzY3Qlx1NUY1NVx1NTJBOVx1NzQwNlx1NTNGN1x1RkYwQ1x1N0I0OSBTbm93THVtYSBcdThCQzZcdTUyMkJcdTU0MEVcdTUxOERcdThCRDUnKVxyXG4gICAgICAgIGlmIChmb3VuZC51aW4gIT09IGJvdCkgcmV0dXJuIHJlY29yZChmYWxzZSwgYFx1OEZEOVx1NEUyQVx1OEZEQlx1N0EwQlx1NzY3Qlx1NUY1NVx1NzY4NFx1NjYyRiAke2ZvdW5kLnVpbn1cdUZGMENcdTRFMERcdTY2MkZcdTUyQTlcdTc0MDZcdTUzRjcgJHtib3R9YClcclxuICAgICAgICBwcm9jID0gZm91bmRcclxuICAgICAgfSBlbHNlIHtcclxuICAgICAgICBjb25zdCBwaWNrID0gcGlja0JvdFByb2Nlc3MobGlzdCwgYm90KVxyXG4gICAgICAgIHByb2MgPSBwaWNrLnByb2NcclxuICAgICAgICByZWFzb24gPSBwaWNrLnJlYXNvblxyXG4gICAgICB9XHJcbiAgICAgIGlmICghcHJvYykgcmV0dXJuIHJlY29yZChmYWxzZSwgcmVhc29uKVxyXG4gICAgICByZW1lbWJlckJvdE5pY2tuYW1lKFtwcm9jXSlcclxuICAgICAgLy8gXHU1NDBDXHU0RTAwXHU2NUY2XHU5NUY0XHU1M0VBXHU0RkREXHU3NTU5XHU0RTAwXHU0RTJBXHU2M0E1XHU1MTY1XHVGRjFBXHU2M0E1XHU1MTY1XHU1MjREXHU1MTQ4XHU2NEE0XHU5NTAwXHU5NjY0XHU3NkVFXHU2ODA3XHU4RkRCXHU3QTBCXHU1OTE2XHU2MjQwXHU2NzA5XHU1REYyXHU2M0E1XHU1MTY1XHU3Njg0XHU4RkRCXHU3QTBCXHJcbiAgICAgIGNvbnN0IHN0YWxlID0gbmV3IFNldDxudW1iZXI+KClcclxuICAgICAgZm9yIChjb25zdCBpdGVtIG9mIGxpc3QpIHtcclxuICAgICAgICBpZiAoKGl0ZW0uaW5qZWN0ZWQgfHwgaXRlbS5jb25uZWN0ZWQpICYmIGl0ZW0ucGlkICE9PSBwcm9jLnBpZCkgc3RhbGUuYWRkKGl0ZW0ucGlkKVxyXG4gICAgICB9XHJcbiAgICAgIGZvciAoY29uc3Qgb2xkUGlkIG9mIHN0YWxlKSB7XHJcbiAgICAgICAgdHJ5IHtcclxuICAgICAgICAgIGNvbnN0IHVuZG9uZSA9IGF3YWl0IHdlYnVpLnVubG9hZChvbGRQaWQpXHJcbiAgICAgICAgICBpZiAoIXVuZG9uZS5vaykge1xyXG4gICAgICAgICAgICByZXR1cm4gcmVjb3JkKFxyXG4gICAgICAgICAgICAgIGZhbHNlLFxyXG4gICAgICAgICAgICAgIGBcdTUyMDdcdTYzNjJcdTUyQTlcdTc0MDZcdTUzRjdcdTU5MzFcdThEMjVcdUZGMUFcdTY0QTRcdTk1MDAgcGlkICR7b2xkUGlkfSBcdTc2ODRcdTYzQTVcdTUxNjVcdTZDQTFcdTYyMTBcdTUyOUZcdUZGMDgke3VuZG9uZS5tZXNzYWdlfVx1RkYwOVx1RkYwQ1x1NjcyQ1x1NkIyMVx1NkNBMVx1NjcwOVx1NjNBNVx1NTE2NVx1NjVCMFx1NTNGN2AsXHJcbiAgICAgICAgICAgIClcclxuICAgICAgICAgIH1cclxuICAgICAgICAgIGlmIChwZW5kaW5nVmVyaWZ5ID09PSBvbGRQaWQpIHBlbmRpbmdWZXJpZnkgPSBudWxsXHJcbiAgICAgICAgICBpZiAobGFzdEluamVjdGVkUGlkID09PSBvbGRQaWQpIGxhc3RJbmplY3RlZFBpZCA9IG51bGxcclxuICAgICAgICAgIGxvZy5pbmZvKGBcdTUyMDdcdTYzNjJcdTUyQTlcdTc0MDZcdTUzRjdcdUZGMUFcdTVERjJcdTY0QTRcdTk1MDAgcGlkICR7b2xkUGlkfSBcdTc2ODRcdTYzQTVcdTUxNjVgKVxyXG4gICAgICAgIH0gY2F0Y2ggKGVycm9yKSB7XHJcbiAgICAgICAgICByZXR1cm4gcmVjb3JkKFxyXG4gICAgICAgICAgICBmYWxzZSxcclxuICAgICAgICAgICAgYFx1NTIwN1x1NjM2Mlx1NTJBOVx1NzQwNlx1NTNGN1x1NTkzMVx1OEQyNVx1RkYxQVx1NjRBNFx1OTUwMCBwaWQgJHtvbGRQaWR9IFx1NzY4NFx1NjNBNVx1NTE2NVx1NTFGQVx1OTUxOVx1RkYwOCR7KGVycm9yIGFzIEVycm9yKS5tZXNzYWdlfVx1RkYwOVx1RkYwQ1x1NjcyQ1x1NkIyMVx1NkNBMVx1NjcwOVx1NjNBNVx1NTE2NVx1NjVCMFx1NTNGN2AsXHJcbiAgICAgICAgICApXHJcbiAgICAgICAgfVxyXG4gICAgICB9XHJcbiAgICAgIGlmIChwcm9jLmluamVjdGVkICYmIHByb2MuY29ubmVjdGVkKSB7XHJcbiAgICAgICAgbGFzdEluamVjdGVkUGlkID0gcHJvYy5waWRcclxuICAgICAgICBsYXN0QXR0YWNoID0geyBhdDogRGF0ZS5ub3coKSwgb2s6IHRydWUsIG1lc3NhZ2U6IGBcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdUZGMDhwaWQgJHtwcm9jLnBpZH1cdUZGMDlcdTVERjJcdTYzQTVcdTUxNjVgIH1cclxuICAgICAgICByZXR1cm4gbGFzdEF0dGFjaFxyXG4gICAgICB9XHJcbiAgICAgIHRyeSB7XHJcbiAgICAgICAgY29uc3QgcmVzdWx0ID0gYXdhaXQgd2VidWkubG9hZChwcm9jLnBpZClcclxuICAgICAgICBpZiAocmVzdWx0Lm9rKSBsYXN0SW5qZWN0ZWRQaWQgPSBwcm9jLnBpZFxyXG4gICAgICAgIHJldHVybiByZWNvcmQocmVzdWx0Lm9rLCByZXN1bHQub2sgPyBgXHU1REYyXHU2M0E1XHU1MTY1IFFRIFx1OEZEQlx1N0EwQlx1RkYwOHBpZCAke3Byb2MucGlkfVx1RkYwOWAgOiBgXHU2M0E1XHU1MTY1XHU1OTMxXHU4RDI1XHVGRjFBJHtyZXN1bHQubWVzc2FnZX1gKVxyXG4gICAgICB9IGNhdGNoIChlcnJvcikge1xyXG4gICAgICAgIHJldHVybiByZWNvcmQoZmFsc2UsIGBcdTYzQTVcdTUxNjVcdTU5MzFcdThEMjVcdUZGMUEkeyhlcnJvciBhcyBFcnJvcikubWVzc2FnZX1gKVxyXG4gICAgICB9XHJcbiAgICB9LFxyXG4gICAgYXN5bmMgdW5sb2FkTGFzdChwaWQ/OiBudW1iZXIpOiBQcm9taXNlPFNub3dMdW1hUmVzdWx0PiB7XHJcbiAgICAgIGxldCB0YXJnZXQgPSB0eXBlb2YgcGlkID09PSAnbnVtYmVyJyAmJiBwaWQgPiAwID8gcGlkIDogbGFzdEluamVjdGVkUGlkXHJcbiAgICAgIGlmICghdGFyZ2V0KSB7XHJcbiAgICAgICAgLy8gXHU2Q0ExXHU2NzA5XHU2NzJDXHU2QjIxXHU4QkIwXHU1RjU1XHVGRjA4XHU2QkQ0XHU1OTgyXHU2NjJGXHU0RTBBXHU2QjIxXHU0RjFBXHU4QkREXHU2M0E1XHU1MTY1XHU3Njg0XHVGRjA5XHVGRjFBXHU2MzA5XHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU2MjdFXHU5MEEzXHU0RTJBXHU1REYyXHU2M0E1XHU1MTY1XHU3Njg0XHU4RkRCXHU3QTBCXHJcbiAgICAgICAgdHJ5IHtcclxuICAgICAgICAgIGNvbnN0IGxpc3QgPSBhd2FpdCB3ZWJ1aS5wcm9jZXNzZXMoKVxyXG4gICAgICAgICAgY29uc3QgYm90ID0gYm90UVEoKVxyXG4gICAgICAgICAgY29uc3QgZm91bmQgPSBsaXN0LmZpbmQoKGl0ZW0pID0+IGl0ZW0udWluID09PSBib3QgJiYgKGl0ZW0uaW5qZWN0ZWQgfHwgaXRlbS5jb25uZWN0ZWQpKVxyXG4gICAgICAgICAgdGFyZ2V0ID0gZm91bmQ/LnBpZCA/PyAwXHJcbiAgICAgICAgfSBjYXRjaCAoZXJyb3IpIHtcclxuICAgICAgICAgIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogYFx1OEJGQlx1NEUwRFx1NTIzMCBRUSBcdThGREJcdTdBMEJcdTUyMTdcdTg4NjhcdUZGMUEke2Rlc2NyaWJlUHJvY2Vzc0xpc3RFcnJvcihlcnJvcil9YCB9XHJcbiAgICAgICAgfVxyXG4gICAgICB9XHJcbiAgICAgIGlmICghdGFyZ2V0KSByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6ICdcdTZDQTFcdTY3MDlcdTUzRUZcdTY0QTRcdTk1MDBcdTc2ODRcdTYzQTVcdTUxNjVcdUZGMUFcdTUxNDhcdTU3MjhcdTdCMkMgMyBcdTZCNjVcdTYzQTVcdTUxNjVcdTUyQTlcdTc0MDZcdTUzRjcnIH1cclxuICAgICAgdHJ5IHtcclxuICAgICAgICBjb25zdCByZXN1bHQgPSBhd2FpdCB3ZWJ1aS51bmxvYWQodGFyZ2V0KVxyXG4gICAgICAgIGlmIChyZXN1bHQub2spIHtcclxuICAgICAgICAgIHBlbmRpbmdWZXJpZnkgPSBudWxsXHJcbiAgICAgICAgICBpZiAobGFzdEluamVjdGVkUGlkID09PSB0YXJnZXQpIGxhc3RJbmplY3RlZFBpZCA9IG51bGxcclxuICAgICAgICAgIGxhc3RBdHRhY2ggPSB7IGF0OiBEYXRlLm5vdygpLCBvazogZmFsc2UsIG1lc3NhZ2U6IGBcdTVERjJcdTY0QTRcdTk1MDAgcGlkICR7dGFyZ2V0fSBcdTc2ODRcdTYzQTVcdTUxNjVgIH1cclxuICAgICAgICAgIGxvZy5pbmZvKGxhc3RBdHRhY2gubWVzc2FnZSlcclxuICAgICAgICB9IGVsc2Uge1xyXG4gICAgICAgICAgbG9nLndhcm4oYFx1NjRBNFx1OTUwMCBwaWQgJHt0YXJnZXR9IFx1NzY4NFx1NjNBNVx1NTE2NVx1NTkzMVx1OEQyNVx1RkYxQSR7cmVzdWx0Lm1lc3NhZ2UgfHwgJ1x1NjRBNFx1OTUwMFx1NTkzMVx1OEQyNSd9YClcclxuICAgICAgICB9XHJcbiAgICAgICAgcmV0dXJuIHJlc3VsdFxyXG4gICAgICB9IGNhdGNoIChlcnJvcikge1xyXG4gICAgICAgIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogYFx1NjRBNFx1OTUwMFx1NjNBNVx1NTE2NVx1NTkzMVx1OEQyNVx1RkYxQSR7KGVycm9yIGFzIEVycm9yKS5tZXNzYWdlfWAgfVxyXG4gICAgICB9XHJcbiAgICB9LFxyXG4gICAgcmVjb25jaWxlQXR0YWNoLFxyXG4gICAgYXN5bmMgY29uZmlybUxvZ2luKHVpbjogc3RyaW5nKTogUHJvbWlzZTxib29sZWFuPiB7XHJcbiAgICAgIGNvbnN0IGJvdCA9IGJvdFFRKClcclxuICAgICAgY29uc3QgcGVuZCA9IHBlbmRpbmdWZXJpZnlcclxuICAgICAgaWYgKFN0cmluZyh1aW4pID09PSBib3QpIHtcclxuICAgICAgICBpZiAocGVuZCAhPT0gbnVsbCkge1xyXG4gICAgICAgICAgcGVuZGluZ1ZlcmlmeSA9IG51bGxcclxuICAgICAgICAgIGxhc3RBdHRhY2ggPSB7IGF0OiBEYXRlLm5vdygpLCBvazogdHJ1ZSwgbWVzc2FnZTogYFx1NURGMlx1NjgzOFx1NUJGOVx1RkYxQXBpZCAke3BlbmR9IFx1NzY3Qlx1NUY1NVx1NzY4NFx1NUMzMVx1NjYyRlx1NjczQVx1NTY2OFx1NEVCQVx1NTNGNyAke2JvdH1gIH1cclxuICAgICAgICAgIGxvZy5pbmZvKGxhc3RBdHRhY2gubWVzc2FnZSlcclxuICAgICAgICB9XHJcbiAgICAgICAgcmV0dXJuIHRydWVcclxuICAgICAgfVxyXG4gICAgICBwZW5kaW5nVmVyaWZ5ID0gbnVsbFxyXG4gICAgICBsZXQgdW5kb25lID0gZmFsc2VcclxuICAgICAgaWYgKHBlbmQgIT09IG51bGwpIHtcclxuICAgICAgICBpZiAobGFzdEluamVjdGVkUGlkID09PSBwZW5kKSBsYXN0SW5qZWN0ZWRQaWQgPSBudWxsXHJcbiAgICAgICAgdHJ5IHtcclxuICAgICAgICAgIHVuZG9uZSA9IChhd2FpdCB3ZWJ1aS51bmxvYWQocGVuZCkpLm9rXHJcbiAgICAgICAgfSBjYXRjaCAoZXJyb3IpIHtcclxuICAgICAgICAgIGxvZy53YXJuKCdcdTY0QTRcdTk1MDBcdTYzQTVcdTUxNjVcdTU5MzFcdThEMjVcdUZGMUEnLCAoZXJyb3IgYXMgRXJyb3IpLm1lc3NhZ2UpXHJcbiAgICAgICAgfVxyXG4gICAgICB9XHJcbiAgICAgIGNvbnN0IHRhaWwgPSBwZW5kID09PSBudWxsID8gJycgOiB1bmRvbmUgPyAnXHVGRjBDXHU1RTc2XHU2NEE0XHU5NTAwXHU0RTg2XHU2M0E1XHU1MTY1JyA6IGBcdUZGMUJwaWQgJHtwZW5kfSBcdTc2ODRcdTYzQTVcdTUxNjVcdTY0QTRcdTRFMERcdTYzODlcdUZGMENcdTkxQ0RcdTU0MkZcdTkwQTNcdTRFMkEgUVEgXHU1QzMxXHU2Q0ExXHU0RTg2YFxyXG4gICAgICByZXR1cm4gcmVjb3JkKGZhbHNlLCBgXHU4RkRFXHU0RTBBXHU3Njg0XHU2NjJGICR7dWluIHx8ICdcdTY3MkFcdTc3RTVcdTUzRjcnfVx1RkYwQ1x1NEUwRFx1NjYyRlx1NjczQVx1NTY2OFx1NEVCQVx1NTNGNyAke2JvdH1cdUZGMENcdTVERjJcdTY1QURcdTVGMDBcdTRFMERcdTc1Mjgke3RhaWx9YCkub2tcclxuICAgIH0sXHJcbiAgICBsb2dpblN0YXRlKCk6IHsgb2s6IGJvb2xlYW47IG1lc3NhZ2U6IHN0cmluZzsgY29kZTogc3RyaW5nIH0ge1xyXG4gICAgICByZXR1cm4gd2VidWkubG9naW5TdGF0ZSgpXHJcbiAgICB9LFxyXG4gICAgcGFzc3dvcmQoKTogc3RyaW5nIHtcclxuICAgICAgcmV0dXJuIG9wdGlvbnMucGFzc3dvcmQoKVxyXG4gICAgfSxcclxuICAgIGFzeW5jIHJlc2V0UGFzc3dvcmQoKTogUHJvbWlzZTxTbm93THVtYVJlc3VsdD4ge1xyXG4gICAgICBjb25zdCBpbnN0ID0gZGV0ZWN0SW5zdGFsbChkaXIoKSlcclxuICAgICAgaWYgKCFpbnN0Lmluc3RhbGxlZCkgcmV0dXJuIHsgb2s6IGZhbHNlLCBtZXNzYWdlOiBpbnN0LnJlYXNvbiB9XHJcbiAgICAgIGlmIChjaGlsZCkge1xyXG4gICAgICAgIHRyeSB7XHJcbiAgICAgICAgICBjaGlsZC5raWxsKClcclxuICAgICAgICB9IGNhdGNoIHtcclxuICAgICAgICAgIC8vIFx1NURGMlx1N0VDRlx1OTAwMFx1NEU4NlxyXG4gICAgICAgIH1cclxuICAgICAgfSBlbHNlIGlmIChhd2FpdCB3ZWJ1aS5ydW5uaW5nKCkpIHtcclxuICAgICAgICAvLyBcdTRFMERcdTY2MkZcdTYzRDJcdTRFRjZcdTU0MkZcdTUyQThcdTc2ODRcdUZGMUFcdTc4NkVcdThCQTRcdTUzNjBcdTc3NDBcdTYzQTdcdTUyMzZcdTUzRjBcdTdBRUZcdTUzRTNcdTc2ODRcdTVDMzFcdTY2MkZcdTkxNERcdTdGNkVcdTc2RUVcdTVGNTVcdTkxQ0NcdTkwQTNcdTRFRkRcdUZGMENcdTYyNERcdTY1NjJcdTUwNUNcdTVCODNcclxuICAgICAgICBjb25zdCBwaWQgPSBhd2FpdCBmaW5kUnVubmluZ1BpZCgpXHJcbiAgICAgICAgaWYgKCFwaWQpIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogJ1x1NjcwOVx1NEUwMFx1NEUyQSBTbm93THVtYSBcdTU3MjhcdThGRDBcdTg4NENcdUZGMENcdTRGNDZcdTRFMERcdTY2MkZcdTkxNERcdTdGNkVcdTc2RUVcdTVGNTVcdTkxQ0NcdTkwQTNcdTRFRkRcdUZGMENcdTZDQTFcdTZDRDVcdTY2RkZcdTRGNjBcdTkxQ0RcdTdGNkUnIH1cclxuICAgICAgICB0cnkge1xyXG4gICAgICAgICAgcHJvY2Vzcy5raWxsKHBpZClcclxuICAgICAgICB9IGNhdGNoIChlcnJvcikge1xyXG4gICAgICAgICAgcmV0dXJuIHsgb2s6IGZhbHNlLCBtZXNzYWdlOiBgXHU1MDVDXHU0RTBEXHU2Mzg5XHU2QjYzXHU1NzI4XHU4RkQwXHU4ODRDXHU3Njg0IFNub3dMdW1hXHVGRjFBJHsoZXJyb3IgYXMgRXJyb3IpLm1lc3NhZ2V9YCB9XHJcbiAgICAgICAgfVxyXG4gICAgICB9XHJcbiAgICAgIGZvciAobGV0IGkgPSAwOyBpIDwgMjAgJiYgKGF3YWl0IHdlYnVpLnJ1bm5pbmcoKSk7IGkgKz0gMSkgYXdhaXQgc2xlZXAoNTAwKVxyXG4gICAgICB0cnkge1xyXG4gICAgICAgIHVubGlua1N5bmMoam9pbihpbnN0LmRpciwgJ2NvbmZpZycsICd3ZWJ1aS5qc29uJykpXHJcbiAgICAgIH0gY2F0Y2gge1xyXG4gICAgICAgIC8vIFx1NjcyQ1x1Njc2NVx1NUMzMVx1NkNBMVx1NjcwOVxyXG4gICAgICB9XHJcbiAgICAgIHdlYnVpLnJlc2V0VG9rZW4oKVxyXG4gICAgICBvcHRpb25zLnNhdmVQYXNzd29yZChnZW5lcmF0ZVBhc3N3b3JkKCksIHRydWUpXHJcbiAgICAgIHJldHVybiBzdGFydE9uY2UoKVxyXG4gICAgfSxcclxuICAgIGhlYWxNaXNzaW5nUGFzc3dvcmQsXHJcbiAgICByZXNldCgpOiB2b2lkIHtcclxuICAgICAgbGFzdEF0dGFjaCA9IHsgYXQ6IDAsIG9rOiBmYWxzZSwgbWVzc2FnZTogJycgfVxyXG4gICAgICBwZW5kaW5nVmVyaWZ5ID0gbnVsbFxyXG4gICAgICBsYXN0SW5qZWN0ZWRQaWQgPSBudWxsXHJcbiAgICAgIGJvdE5pY2tuYW1lID0gJydcclxuICAgICAgYm90Tmlja25hbWVGb3IgPSAnJ1xyXG4gICAgICBsYXN0UmVjb25jaWxlQXQgPSAwXHJcbiAgICAgIHdlYnVpLnJlc2V0VG9rZW4oKVxyXG4gICAgICBsb2cuaW5mbygnXHU1REYyXHU2RTA1XHU3QTdBIFNub3dMdW1hIFx1NEYxQVx1OEJERFx1N0YxM1x1NUI1OCcpXHJcbiAgICB9LFxyXG4gICAgZGlzcG9zZSgpOiB2b2lkIHtcclxuICAgICAgY29uc3QgcHJvYyA9IGNoaWxkXHJcbiAgICAgIGNoaWxkID0gbnVsbFxyXG4gICAgICBpZiAoIXByb2MgfHwgcHJvYy5leGl0Q29kZSAhPT0gbnVsbCkgcmV0dXJuXHJcbiAgICAgIHRyeSB7XHJcbiAgICAgICAgcHJvYy5raWxsKClcclxuICAgICAgICBsb2cuaW5mbygnXHU2M0QyXHU0RUY2XHU2NTM2XHU1QzNFXHVGRjFBXHU1REYyXHU1MDVDXHU2Mzg5XHU4MUVBXHU1REYxXHU1NDJGXHU1MkE4XHU3Njg0IFNub3dMdW1hJylcclxuICAgICAgfSBjYXRjaCB7XHJcbiAgICAgICAgLy8gXHU4RkRCXHU3QTBCXHU1REYyXHU3RUNGXHU4MUVBXHU1REYxXHU5MDAwXHU1MUZBXHU0RTg2XHJcbiAgICAgIH1cclxuICAgIH0sXHJcbiAgICBnZXQgb3duc1Byb2Nlc3MoKTogYm9vbGVhbiB7XHJcbiAgICAgIHJldHVybiBCb29sZWFuKGNoaWxkKVxyXG4gICAgfSxcclxuICAgIGdldCBsYXN0QXR0YWNoKCk6IEF0dGFjaFJlc3VsdCB7XHJcbiAgICAgIHJldHVybiBsYXN0QXR0YWNoXHJcbiAgICB9LFxyXG4gICAgZ2V0IGJvdE5pY2tuYW1lKCk6IHN0cmluZyB7XHJcbiAgICAgIHJldHVybiBib3ROaWNrbmFtZVxyXG4gICAgfSxcclxuICAgIGdldCB3ZWJ1aVVybCgpOiBzdHJpbmcge1xyXG4gICAgICByZXR1cm4gYCR7d2VidWkuYmFzZSgpfS9gXHJcbiAgICB9LFxyXG4gIH1cclxufVxyXG4iLCAiLy8gTHVtYSBcdTAwQjcgU25vd0x1bWEgXHU2M0E3XHU1MjM2XHU1M0YwXHVGRjA4V2ViVUlcdUZGMDlcdTVCQTJcdTYyMzdcdTdBRUZcdUZGMUFcdTc2N0JcdTVGNTVcdTYzNjIgdG9rZW5cdTMwMDFcdThCRkIgUVEgXHU4RkRCXHU3QTBCXHU1MjE3XHU4ODY4XHUzMDAxXHU2Q0U4XHU1MTY1IC8gXHU2NEE0XHU5NTAwXHU2Q0U4XHU1MTY1XHUzMDAyXHJcbi8vXHJcbi8vIFx1NTNFQVx1NTcyOCAxMjcuMC4wLjE6PHdlYnVpUG9ydD4gXHU0RTBBXHU1NDhDXHU2NzJDXHU2NzNBXHU3Njg0IFNub3dMdW1hIFx1OEJGNFx1OEJERFx1RkYwQ1x1NEUwRFx1NzhCMFx1NUI4M1x1NzY4NFx1NzUyOFx1NjIzN1x1NTM0Rlx1OEJBRVx1RkYwOFx1NTQwQ1x1NjEwRlx1NEUwRVx1NTQyNlx1NzUzMVx1NEUzQlx1NEVCQVx1NTFCM1x1NUI5QVx1RkYwOVx1MzAwMlxyXG4vLyBcdTVCQzZcdTc4MDFcdTc1MzFcdTYzRDJcdTRFRjZcdTc1MUZcdTYyMTBcdTVFNzZcdTRGRERcdTVCNThcdUZGMDhcdTdCMkNcdTRFMDBcdTZCMjFcdTU0MkZcdTUyQTggU25vd0x1bWEgXHU2NUY2XHU5MDFBXHU4RkM3IFNOT1dMVU1BX1dFQlVJX0JPT1RTVFJBUF9QQVNTV09SRCBcdTRFQTRcdTdFRDlcdTVCODNcdUZGMDlcdUZGMENcclxuLy8gXHU2MjQwXHU0RUU1XHU4RkQ5XHU5MUNDXHU1M0VBXHU3QkExXHUzMDBDXHU2MkZGXHU1QkM2XHU3ODAxXHU2MzYyIHRva2VuXHUzMDBEXHVGRjBDdG9rZW4gXHU4RkM3XHU2NzFGXHU2MjE2XHU1QkM2XHU3ODAxXHU1M0Q4XHU0RTg2XHU1QzMxXHU5MUNEXHU2NUIwXHU3NjdCXHU1RjU1XHUzMDAyXHJcblxyXG5pbXBvcnQgeyByZWdpc3RlclNlY3JldCB9IGZyb20gJy4uLy4uL2NvcmUvcmVkYWN0LmpzJ1xyXG5cclxuLyoqIFx1NjNBN1x1NTIzNlx1NTNGMFx1OTFDQ1x1NEUwMFx1NEUyQSBRUSBcdThGREJcdTdBMEJcdTc2ODRcdTcyQjZcdTYwMDFcdUZGMDhcdTVCNTdcdTZCQjVcdTg4QzFcdTUyNkFcdTgxRUEgL2FwaS9wcm9jZXNzZXNcdUZGMDlcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBTbm93THVtYVByb2Nlc3Mge1xyXG4gIC8qKiBcdThGREJcdTdBMEJcdTUzRjdcdTMwMDIgKi9cclxuICBwaWQ6IG51bWJlclxyXG4gIC8qKiBcdThGREJcdTdBMEJcdTU0MERcdUZGMDhcdTRFMDBcdTgyMkNcdTY2MkYgUVEuZXhlXHVGRjA5XHUzMDAyICovXHJcbiAgbmFtZTogc3RyaW5nXHJcbiAgLyoqIFNub3dMdW1hIFx1NURGMlx1N0VDRlx1NjI4QVx1OEZEOVx1NEUyQVx1OEZEQlx1N0EwQiBob29rIFx1NEUwQVx1NEU4Nlx1MzAwMiAqL1xyXG4gIGluamVjdGVkOiBib29sZWFuXHJcbiAgLyoqIGhvb2sgXHU0RTRCXHU1NDBFXHU3Njg0XHU4RkRFXHU2M0E1XHU2NjJGXHU1NDI2XHU2QjYzXHU1RTM4XHUzMDAyICovXHJcbiAgY29ubmVjdGVkOiBib29sZWFuXHJcbiAgLyoqIFx1OEZEOVx1NEUyQVx1OEZEQlx1N0EwQlx1OTFDQ1x1NzY4NCBRUSBcdTVERjJcdTdFQ0ZcdTc2N0JcdTVGNTVcdTMwMDIgKi9cclxuICBsb2dnZWRJbjogYm9vbGVhblxyXG4gIC8qKiBTbm93THVtYSBcdTdFRDlcdTc2ODRcdTUzOUZcdTU5Q0JcdTcyQjZcdTYwMDFcdTY1ODdcdTVCNTdcdTMwMDIgKi9cclxuICBzdGF0dXM6IHN0cmluZ1xyXG4gIC8qKiBTbm93THVtYSBcdTdFRDlcdTc2ODRcdTk1MTlcdThCRUZcdUZGMDhcdTZDQTFcdTY3MDlcdTVDMzFcdTY2MkZcdTdBN0FcdTRFMzJcdUZGMDlcdTMwMDIgKi9cclxuICBlcnJvcjogc3RyaW5nXHJcbiAgLyoqIFx1NzY3Qlx1NUY1NVx1NzY4NCBRUSBcdTUzRjdcdUZGMUJcdThCQTRcdTRFMERcdTUxRkFcdTY3NjVcdTY2MkZcdTdBN0FcdTRFMzJcdTMwMDIgKi9cclxuICB1aW46IHN0cmluZ1xyXG4gIC8qKiBcdTY2MzVcdTc5RjBcdTMwMDIgKi9cclxuICBuaWNrbmFtZTogc3RyaW5nXHJcbn1cclxuXHJcbi8qKiBcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQTJcdTYyMzdcdTdBRUZcdTk3MDBcdTg5ODFcdTc2ODRcdThGOTNcdTUxNjVcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBTbm93THVtYVdlYlVpT3B0aW9ucyB7XHJcbiAgLyoqIFx1NjNBN1x1NTIzNlx1NTNGMFx1N0FFRlx1NTNFM1x1RkYwOFx1NzNCMFx1NTNENlx1RkYwQ1x1OTc2Mlx1Njc3Rlx1NjUzOVx1NEU4Nlx1NEUwRFx1NzUyOFx1OTFDRFx1NUVGQVx1RkYwOVx1MzAwMiAqL1xyXG4gIHBvcnQ6ICgpID0+IG51bWJlclxyXG4gIC8qKiBcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQzZcdTc4MDFcdUZGMDhcdTczQjBcdTUzRDZcdUZGMDlcdTMwMDIgKi9cclxuICBwYXNzd29yZDogKCkgPT4gc3RyaW5nXHJcbn1cclxuXHJcbi8qKiBcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQTJcdTYyMzdcdTdBRUZcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBTbm93THVtYVdlYlVpIHtcclxuICAvKiogXHU2M0E3XHU1MjM2XHU1M0YwXHU1NzMwXHU1NzQwXHVGRjA4XHU5NzYyXHU2NzdGXHU0RTBBXHUzMDBDXHU2MjUzXHU1RjAwXHU2M0E3XHU1MjM2XHU1M0YwXHUzMDBEXHU3NTI4XHVGRjA5XHUzMDAyICovXHJcbiAgYmFzZSgpOiBzdHJpbmdcclxuICAvKiogXHU3NjdCXHU1RjU1XHU2MzYyIHRva2VuXHVGRjFCXHU2Q0ExXHU1QkM2XHU3ODAxIC8gXHU1QkM2XHU3ODAxXHU0RTBEXHU1QkY5XHU0RjFBXHU2MjlCXHU5NTE5XHUzMDAyICovXHJcbiAgbG9naW4oKTogUHJvbWlzZTxzdHJpbmc+XHJcbiAgLyoqIFx1NjNBN1x1NTIzNlx1NTNGMFx1OEZEQlx1N0EwQlx1NjYyRlx1NTQyNlx1NTcyOFx1RkYwOFx1ODBGRFx1NTZERSAvYXBpL3N0YXR1cyBcdTVDMzFcdTdCOTdcdUZGMDlcdTMwMDIgKi9cclxuICBydW5uaW5nKCk6IFByb21pc2U8Ym9vbGVhbj5cclxuICAvKiogXHU2NzAwXHU4RkQxXHU0RTAwXHU2QjIxXHU1REYyXHU3N0U1XHU3Njg0XHU3NjdCXHU1RjU1XHU3RUQzXHU4QkJBXHVGRjA4XHU1M0VBXHU4QkZCXHU3RjEzXHU1QjU4XHVGRjBDXHU0RTBEXHU0RjFBXHU4OUU2XHU1M0QxXHU3NzFGXHU1QjlFXHU3NjdCXHU1RjU1XHVGRjA5XHUzMDAyICovXHJcbiAgbG9naW5TdGF0ZSgpOiB7IG9rOiBib29sZWFuOyBtZXNzYWdlOiBzdHJpbmc7IGNvZGU6IHN0cmluZyB9XHJcbiAgLyoqIFx1NjI0Qlx1OTFDQ1x1NjcwOVx1NkNBMVx1NjcwOVx1OEZEOFx1NTcyOFx1NjcwOVx1NjU0OFx1NjcxRlx1NTE4NVx1NzY4NFx1NzY3Qlx1NUY1NSB0b2tlblx1RkYwOFx1NTQwRVx1NTNGMFx1NUJGOVx1OEQyNlx1NjM2RVx1NkI2NFx1NTFCM1x1NUI5QVx1ODBGRFx1NEUwRFx1ODBGRFx1NjdFNVx1OEZEQlx1N0EwQlx1NTIxN1x1ODg2OFx1RkYxQlx1NkNBMSB0b2tlbiBcdTVDMzFcdThERjNcdThGQzdcdUZGMENcdTdFRERcdTRFMERcdTg5RTZcdTUzRDFcdTc2N0JcdTVGNTVcdUZGMDlcdTMwMDIgKi9cclxuICBoYXNUb2tlbigpOiBib29sZWFuXHJcbiAgLyoqIFx1OEJGQiBRUSBcdThGREJcdTdBMEJcdTUyMTdcdTg4NjhcdTMwMDIgKi9cclxuICBwcm9jZXNzZXMoKTogUHJvbWlzZTxTbm93THVtYVByb2Nlc3NbXT5cclxuICAvKipcclxuICAgKiBcdThCQTkgU25vd0x1bWEgXHU5MUNEXHU2NUIwXHU2M0EyXHU2RDRCXHU2N0QwXHU0RTJBXHU4RkRCXHU3QTBCXHU3NjdCXHU1RjU1XHU3Njg0XHU4RDI2XHU1M0Y3XHVGRjA4XHU0RjFBXHU1RjNBXHU1MjM2XHU0RjVDXHU1RTlGXHU1QjgzXHU3Njg0XHU4RDI2XHU1M0Y3XHU3RjEzXHU1QjU4XHVGRjA5XHVGRjBDXHU4RkQ0XHU1NkRFXHU2NzAwXHU2NUIwXHU3Njg0XHU4RkRCXHU3QTBCXHU0RkUxXHU2MDZGXHUzMDAyXHJcbiAgICogQHBhcmFtIHBpZCBcdThGREJcdTdBMEJcdTUzRjdcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY3MDBcdTY1QjBcdThGREJcdTdBMEJcdTRGRTFcdTYwNkZcdUZGMUJcdTYzQTdcdTUyMzZcdTUzRjBcdTZDQTFcdTdFRDlcdTU2REVcdTY3NjVcdTY1RjZcdTY2MkYgbnVsbFx1MzAwMlxyXG4gICAqL1xyXG4gIHJlZnJlc2hQcm9jZXNzKHBpZDogbnVtYmVyKTogUHJvbWlzZTxTbm93THVtYVByb2Nlc3MgfCBudWxsPlxyXG4gIC8qKiBcdTdFRDlcdTY3RDBcdTRFMkFcdThGREJcdTdBMEJcdTZDRThcdTUxNjUgaG9va1x1MzAwMiAqL1xyXG4gIGxvYWQocGlkOiBudW1iZXIpOiBQcm9taXNlPHsgb2s6IGJvb2xlYW47IG1lc3NhZ2U6IHN0cmluZyB9PlxyXG4gIC8qKiBcdTY0QTRcdTk1MDBcdTY3RDBcdTRFMkFcdThGREJcdTdBMEJcdTc2ODRcdTZDRThcdTUxNjVcdTMwMDIgKi9cclxuICB1bmxvYWQocGlkOiBudW1iZXIpOiBQcm9taXNlPHsgb2s6IGJvb2xlYW47IG1lc3NhZ2U6IHN0cmluZyB9PlxyXG4gIC8qKiBcdTVGRDhcdTYzODlcdTdGMTNcdTVCNThcdTc2ODQgdG9rZW5cdUZGMDhcdTkxQ0RcdTU0MkYgU25vd0x1bWEgLyBcdTY1MzlcdTVCQzZcdTc4MDFcdTU0MEVcdThDMDNcdTc1MjhcdUZGMDlcdTMwMDIgKi9cclxuICByZXNldFRva2VuKCk6IHZvaWRcclxufVxyXG5cclxuLyoqIHRva2VuIFx1NjcwOVx1NjU0OFx1NjcxRlx1RkYxQTMwIFx1NTIwNlx1OTQ5Rlx1NUMzMVx1OTFDRFx1NjVCMFx1NzY3Qlx1NUY1NVx1NEUwMFx1NkIyMVx1RkYwQ1x1OTA3Rlx1NTE0RFx1NjJGRlx1Nzc0MFx1OEZDN1x1NjcxRiB0b2tlbiBcdTRFMDBcdTc2RjQgNDAxXHUzMDAyICovXHJcbmNvbnN0IFRPS0VOX1RUTCA9IDMwICogNjBfMDAwXHJcblxyXG4vKiogXHU3NjdCXHU1RjU1XHU1OTMxXHU4RDI1XHU1NDBFXHU3Njg0XHU1QzAxXHU5NTAxXHVGRjFBXHU1NDBDXHU0RTAwXHU1QkM2XHU3ODAxXHUzMDAxXHU1MUI3XHU1Mzc0XHU2Q0ExXHU1MjMwXHU0RTRCXHU1MjREXHU0RTBEXHU1MThEXHU2MjUzIC9hcGkvbG9naW5cdUZGMDhcdTk2MzJcdTZCNjJcdTYyOEFcdTVDMURcdThCRDVcdTZCMjFcdTY1NzBcdTgwMTdcdTUxNDlcdUZGMDlcdTMwMDIgKi9cclxuaW50ZXJmYWNlIExvZ2luQmxvY2sge1xyXG4gIC8qKiBcdTg5RTZcdTUzRDFcdTVDMDFcdTk1MDFcdTY1RjZcdTc2ODRcdTVCQzZcdTc4MDFcdUZGMUFcdTVCQzZcdTc4MDFcdTYzNjJcdTRFODZcdTVDMzFcdTgxRUFcdTUyQThcdTg5RTNcdTk2NjRcdTMwMDIgKi9cclxuICBwYXNzd29yZDogc3RyaW5nXHJcbiAgLyoqIFx1NUMwMVx1OTUwMVx1NTM5Rlx1NTZFMFx1NTIwNlx1N0M3Qlx1RkYwOFx1NEUwRSBTbm93THVtYVdlYlVpRXJyb3IuY29kZSBcdTRFMDBcdTgxRjRcdUZGMDlcdTMwMDIgKi9cclxuICBjb2RlOiBzdHJpbmdcclxuICAvKiogXHU3RUQ5XHU0RTNCXHU0RUJBXHU3NzBCXHU3Njg0XHU4QkY0XHU2NjBFXHUzMDAyICovXHJcbiAgbWVzc2FnZTogc3RyaW5nXHJcbiAgLyoqIFx1ODlFM1x1OTY2NFx1NjVGNlx1OTVGNFx1RkYwOFx1NkJFQlx1NzlEMlx1RkYwOVx1RkYxQkluZmluaXR5ID0gXHU3QjQ5XHU1QkM2XHU3ODAxXHU1M0Q4XHU2NkY0XHU2MjE2IHJlc2V0VG9rZW4gXHU2MjREXHU4OUUzXHU5NjY0XHUzMDAyICovXHJcbiAgdW50aWw6IG51bWJlclxyXG59XHJcblxyXG4vKiogXHU2M0E3XHU1MjM2XHU1M0YwXHU2M0E1XHU1M0UzXHU4QzAzXHU3NTI4XHU1OTMxXHU4RDI1XHVGRjFBc3RhdHVzIFx1NjYyRiBIVFRQIFx1NzJCNlx1NjAwMVx1NzgwMVx1RkYwQ2NvZGUgXHU2NjJGXHU2M0QyXHU0RUY2XHU4MUVBXHU1REYxXHU3Njg0XHU1MjA2XHU3QzdCXHUzMDAyICovXHJcbmV4cG9ydCBjbGFzcyBTbm93THVtYVdlYlVpRXJyb3IgZXh0ZW5kcyBFcnJvciB7XHJcbiAgcmVhZG9ubHkgc3RhdHVzOiBudW1iZXJcclxuICByZWFkb25seSBjb2RlOiBzdHJpbmdcclxuXHJcbiAgLyoqXHJcbiAgICogQHBhcmFtIG1lc3NhZ2UgXHU3RUQ5XHU0RTNCXHU0RUJBXHU3NzBCXHU3Njg0XHU4QkY0XHU2NjBFXHUzMDAyXHJcbiAgICogQHBhcmFtIG9wdGlvbnMuc3RhdHVzIEhUVFAgXHU3MkI2XHU2MDAxXHU3ODAxXHVGRjA4MCA9IFx1NjgzOVx1NjcyQ1x1NkNBMVx1OEZERVx1NEUwQVx1RkYwOVx1MzAwMlxyXG4gICAqIEBwYXJhbSBvcHRpb25zLmNvZGUgXHU1MjA2XHU3QzdCXHVGRjFBbm8tcGFzc3dvcmQgLyBtdXN0LWNoYW5nZSAvIHVuYXV0aG9yaXplZCAvIGxvY2tlZCAvIHN0YWxlIC8gb2ZmbGluZVx1MzAwMlxyXG4gICAqL1xyXG4gIGNvbnN0cnVjdG9yKG1lc3NhZ2U6IHN0cmluZywgb3B0aW9uczogeyBzdGF0dXM/OiBudW1iZXI7IGNvZGU/OiBzdHJpbmcgfSA9IHt9KSB7XHJcbiAgICBzdXBlcihtZXNzYWdlKVxyXG4gICAgdGhpcy5uYW1lID0gJ1Nub3dMdW1hV2ViVWlFcnJvcidcclxuICAgIHRoaXMuc3RhdHVzID0gb3B0aW9ucy5zdGF0dXMgPz8gMFxyXG4gICAgdGhpcy5jb2RlID0gb3B0aW9ucy5jb2RlID8/ICcnXHJcbiAgfVxyXG59XHJcblxyXG4vKipcclxuICogXHU2MjhBXHU0RTAwXHU0RTJBIC9hcGkvcHJvY2Vzc2VzIFx1Njc2MVx1NzZFRVx1ODhDMVx1NTI2QVx1NjIxMFx1OTc2Mlx1Njc3Rlx1NzUyOFx1NzY4NFx1N0VEM1x1Njc4NFx1MzAwMlxyXG4gKiBAcGFyYW0gaXRlbSBcdTYzQTdcdTUyMzZcdTUzRjBcdThGRDRcdTU2REVcdTc2ODRcdTUzOUZcdTU5Q0JcdTY3NjFcdTc2RUVcdTMwMDJcclxuICogQHJldHVybnMgXHU4RkRCXHU3QTBCXHU0RkUxXHU2MDZGXHVGRjFCXHU0RTBEXHU2NjJGXHU1QkY5XHU4QzYxXHU2MjE2IHBpZCBcdTRFMERcdTU0MDhcdTZDRDVcdTY1RjZcdTdFRDkgbnVsbFx1MzAwMlxyXG4gKi9cclxuZnVuY3Rpb24gdG9Qcm9jZXNzKGl0ZW06IHVua25vd24pOiBTbm93THVtYVByb2Nlc3MgfCBudWxsIHtcclxuICBpZiAoIWl0ZW0gfHwgdHlwZW9mIGl0ZW0gIT09ICdvYmplY3QnKSByZXR1cm4gbnVsbFxyXG4gIGNvbnN0IHJhdyA9IGl0ZW0gYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj5cclxuICBjb25zdCBwaWQgPSBOdW1iZXIocmF3LnBpZCkgfHwgMFxyXG4gIGlmIChwaWQgPD0gMCkgcmV0dXJuIG51bGxcclxuICBjb25zdCBhY2NvdW50ID0gKHJhdy5hY2NvdW50ICYmIHR5cGVvZiByYXcuYWNjb3VudCA9PT0gJ29iamVjdCcgPyByYXcuYWNjb3VudCA6IHt9KSBhcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPlxyXG4gIC8vIFNub3dMdW1hIFx1OEJBNFx1NEUwRFx1NTFGQVx1NTNGN1x1NjVGNlx1NTNFRlx1ODBGRFx1N0VEOSBudWxsIC8gJycgLyAnMCdcdUZGMUFcdTdFREZcdTRFMDBcdTYzMDlcdTdBN0FcdTRFMzJcdTU5MDRcdTc0MDZcdUZGMENcdTUyMkJcdTVGNTNcdTYyMTBcdTc3MUZcdTVCOUVcdThEMjZcdTUzRjdcclxuICBjb25zdCByYXdVaW4gPSBTdHJpbmcoYWNjb3VudC51aW4gPz8gcmF3LnVpbiA/PyAnJykudHJpbSgpXHJcbiAgcmV0dXJuIHtcclxuICAgIHBpZCxcclxuICAgIG5hbWU6IHR5cGVvZiByYXcubmFtZSA9PT0gJ3N0cmluZycgPyByYXcubmFtZSA6ICcnLFxyXG4gICAgaW5qZWN0ZWQ6IHJhdy5pbmplY3RlZCA9PT0gdHJ1ZSxcclxuICAgIGNvbm5lY3RlZDogcmF3LmNvbm5lY3RlZCA9PT0gdHJ1ZSxcclxuICAgIGxvZ2dlZEluOiByYXcubG9nZ2VkSW4gPT09IHRydWUsXHJcbiAgICBzdGF0dXM6IHR5cGVvZiByYXcuc3RhdHVzID09PSAnc3RyaW5nJyA/IHJhdy5zdGF0dXMgOiAnJyxcclxuICAgIGVycm9yOiB0eXBlb2YgcmF3LmVycm9yID09PSAnc3RyaW5nJyA/IHJhdy5lcnJvciA6ICcnLFxyXG4gICAgdWluOiByYXdVaW4gPT09ICcwJyA/ICcnIDogcmF3VWluLFxyXG4gICAgbmlja25hbWU6IHR5cGVvZiBhY2NvdW50Lm5pY2tuYW1lID09PSAnc3RyaW5nJyA/IGFjY291bnQubmlja25hbWUgOiAnJyxcclxuICB9XHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTUyMUJcdTVFRkFcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQTJcdTYyMzdcdTdBRUZcdTMwMDJcclxuICogQHBhcmFtIG9wdGlvbnMgXHU4OUMxIFNub3dMdW1hV2ViVWlPcHRpb25zXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NUJBMlx1NjIzN1x1N0FFRlx1NUI5RVx1NEY4Qlx1RkYwOHRva2VuIFx1N0YxM1x1NUI1OFx1NTcyOFx1OTVFRFx1NTMwNVx1OTFDQ1x1RkYwOVx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIGNyZWF0ZVNub3dMdW1hV2ViVWkob3B0aW9uczogU25vd0x1bWFXZWJVaU9wdGlvbnMpOiBTbm93THVtYVdlYlVpIHtcclxuICBjb25zdCB7IHBvcnQsIHBhc3N3b3JkIH0gPSBvcHRpb25zXHJcbiAgbGV0IHRva2VuID0gJydcclxuICBsZXQgdG9rZW5BdCA9IDBcclxuICBsZXQgdG9rZW5QYXNzd29yZCA9ICcnXHJcbiAgLyoqIFx1NkI2M1x1NTcyOFx1OEZEQlx1ODg0Q1x1NzY4NFx1NzY3Qlx1NUY1NVx1RkYwOFx1NUU3Nlx1NTNEMVx1OEMwM1x1NzUyOFx1NTE3MVx1NEVBQlx1NUI4M1x1RkYwQ1x1OTA3Rlx1NTE0RFx1NTQwQ1x1NjVGNlx1NjI1M1x1NTk3RFx1NTFFMFx1NkIyMSAvYXBpL2xvZ2luXHVGRjA5XHUzMDAyICovXHJcbiAgbGV0IGluZmxpZ2h0OiBQcm9taXNlPHN0cmluZz4gfCBudWxsID0gbnVsbFxyXG4gIC8qKiBcdTc2N0JcdTVGNTVcdTU5MzFcdThEMjVcdTU0MEVcdTc2ODRcdTVDMDFcdTk1MDFcdUZGMUJcdTVCQzZcdTc4MDFcdTYzNjJcdTRFODZcdTYyMTYgcmVzZXRUb2tlbiBcdTRFNEJcdTUyNERcdTRFMERcdTUxOERcdTVDMURcdThCRDVcdTMwMDIgKi9cclxuICBsZXQgYmxvY2tlZDogTG9naW5CbG9jayB8IG51bGwgPSBudWxsXHJcbiAgLyoqIFx1NjcwMFx1OEZEMVx1NEUwMFx1NkIyMVx1NURGMlx1NzdFNVx1NzY4NFx1NzY3Qlx1NUY1NVx1N0VEM1x1OEJCQVx1RkYwOFx1OTc2Mlx1Njc3Rlx1NzJCNlx1NjAwMVx1NTNFQVx1OEJGQlx1NUI4M1x1RkYwQ1x1NEUwRFx1NTE4RFx1OEY2RVx1OEJFMlx1ODlFNlx1NTNEMVx1NzY3Qlx1NUY1NVx1RkYwOVx1MzAwMiAqL1xyXG4gIGxldCBsYXN0OiB7IG9rOiBib29sZWFuOyBtZXNzYWdlOiBzdHJpbmc7IGNvZGU6IHN0cmluZyB9ID0ge1xyXG4gICAgb2s6IGZhbHNlLFxyXG4gICAgbWVzc2FnZTogJ1x1OEZEOFx1NkNBMVx1OUE4Q1x1OEJDMVx1NjNBN1x1NTIzNlx1NTNGMFx1NzY3Qlx1NUY1NVx1RkYxQlx1NzBCOVx1MzAwQ1x1NjNBNVx1NTE2NVx1MzAwRFx1NjIxNlx1MzAwQ1x1NzcwQlx1NzcwQlx1NjcwOVx1NTRFQVx1NEU5QiBRUSBcdThGREJcdTdBMEJcdTMwMERcdTY1RjZcdTYyNERcdTRGMUFcdTc2N0JcdTVGNTUnLFxyXG4gICAgY29kZTogJ3Vua25vd24nLFxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU2M0E3XHU1MjM2XHU1M0YwXHU2ODM5XHU1NzMwXHU1NzQwXHUzMDAyXHJcbiAgICogQHJldHVybnMgaHR0cDovLzEyNy4wLjAuMTo8cG9ydD5cdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBiYXNlKCk6IHN0cmluZyB7XHJcbiAgICByZXR1cm4gYGh0dHA6Ly8xMjcuMC4wLjE6JHtwb3J0KCl9YFxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU0RUNFIDQyOSBcdTU0Q0RcdTVFOTRcdTkxQ0NcdTdCOTdcdTUxRkFcdTg5ODFcdTdCNDlcdTU5MUFcdTVDMTFcdTc5RDJcdUZGMUFcdTRGMThcdTUxNDggUmV0cnktQWZ0ZXJcdUZGMENcdTUxNzZcdTZCMjFcdThCRkJcdTYzRDBcdTc5M0FcdTkxQ0NcdTc2ODRcdTMwMENOIFx1NzlEMlx1MzAwRFx1MzAwMlxyXG4gICAqIEBwYXJhbSByZXNwb25zZSBcdTU5MzFcdThEMjVcdTU0Q0RcdTVFOTRcdTMwMDJcclxuICAgKiBAcGFyYW0gbWVzc2FnZSBTbm93THVtYSBcdTdFRDlcdTc2ODRcdTYzRDBcdTc5M0FcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTUxQjdcdTUzNzRcdTc5RDJcdTY1NzBcdUZGMDhcdTgxRjNcdTVDMTEgMVx1RkYwOVx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIGxvY2tTZWNvbmRzKHJlc3BvbnNlOiBSZXNwb25zZSwgbWVzc2FnZTogc3RyaW5nKTogbnVtYmVyIHtcclxuICAgIGNvbnN0IGhlYWRlciA9IHJlc3BvbnNlLmhlYWRlcnMuZ2V0KCdyZXRyeS1hZnRlcicpXHJcbiAgICBpZiAoaGVhZGVyKSB7XHJcbiAgICAgIGNvbnN0IHNlY29uZHMgPSBOdW1iZXIoaGVhZGVyKVxyXG4gICAgICBpZiAoTnVtYmVyLmlzRmluaXRlKHNlY29uZHMpICYmIHNlY29uZHMgPiAwKSByZXR1cm4gc2Vjb25kc1xyXG4gICAgICBjb25zdCBhdCA9IERhdGUucGFyc2UoaGVhZGVyKVxyXG4gICAgICBpZiAoTnVtYmVyLmlzRmluaXRlKGF0KSkgcmV0dXJuIE1hdGgubWF4KDEsIE1hdGguY2VpbCgoYXQgLSBEYXRlLm5vdygpKSAvIDEwMDApKVxyXG4gICAgfVxyXG4gICAgY29uc3QgZm91bmQgPSAvKFxcZCspXFxzKlx1NzlEMi8uZXhlYyhtZXNzYWdlKVxyXG4gICAgcmV0dXJuIGZvdW5kID8gTnVtYmVyKGZvdW5kWzFdKSA6IDYwXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTc3MEJcdTVGNTNcdTUyNERcdTVCQzZcdTc4MDFcdTY3MDlcdTZDQTFcdTY3MDlcdThGRDhcdTU3MjhcdTc1MUZcdTY1NDhcdTc2ODRcdTVDMDFcdTk1MDFcdUZGMDhcdTVCQzZcdTc4MDFcdTYzNjJcdTRFODZcdTVDMzFcdTgxRUFcdTUyQThcdTg5RTNcdTk2NjRcdUZGMDlcdTMwMDJcclxuICAgKiBAcGFyYW0gcHcgXHU1RjUzXHU1MjREXHU1QkM2XHU3ODAxXHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU3NTFGXHU2NTQ4XHU0RTJEXHU3Njg0XHU1QzAxXHU5NTAxXHVGRjFCXHU2Q0ExXHU2NzA5XHU1MjE5IG51bGxcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBhY3RpdmVCbG9jayhwdzogc3RyaW5nKTogTG9naW5CbG9jayB8IG51bGwge1xyXG4gICAgaWYgKCFibG9ja2VkKSByZXR1cm4gbnVsbFxyXG4gICAgaWYgKGJsb2NrZWQucGFzc3dvcmQgIT09IHB3IHx8IERhdGUubm93KCkgPj0gYmxvY2tlZC51bnRpbCkge1xyXG4gICAgICAvLyBcdTUxQjdcdTUzNzRcdTdFRDNcdTY3NUZcdTU0MEVcdTYwNjJcdTU5MERcdTYyMTBcdTMwMENcdTY3MkFcdTc3RTVcdTMwMERcdUZGMUFcdTRFMEJcdTZCMjFcdTY0Q0RcdTRGNUNcdTRGMUFcdTkxQ0RcdTY1QjBcdTc2N0JcdTVGNTVcdUZGMENcdTUyMkJcdThCQTlcdTk3NjJcdTY3N0ZcdTRFMDBcdTc2RjRcdTUwNUNcdTU3MjhcdTkwQTNcdTUzRTVcdTY1RTdcdTYzRDBcdTc5M0FcdTRFMEFcclxuICAgICAgaWYgKGJsb2NrZWQuY29kZSA9PT0gJ2xvY2tlZCcpIHtcclxuICAgICAgICBsYXN0ID0geyBvazogZmFsc2UsIG1lc3NhZ2U6ICdcdTc2N0JcdTVGNTVcdTUxQjdcdTUzNzRcdTVERjJcdTdFRDNcdTY3NUZcdUZGMUJcdTRFMEJcdTZCMjFcdTY0Q0RcdTRGNUNcdTRGMUFcdTkxQ0RcdTY1QjBcdTc2N0JcdTVGNTUnLCBjb2RlOiAndW5rbm93bicgfVxyXG4gICAgICB9XHJcbiAgICAgIGJsb2NrZWQgPSBudWxsXHJcbiAgICAgIHJldHVybiBudWxsXHJcbiAgICB9XHJcbiAgICByZXR1cm4gYmxvY2tlZFxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU3NzFGXHU2QjYzXHU1M0QxXHU0RTAwXHU2QjIxXHU3NjdCXHU1RjU1XHU4QkY3XHU2QzQyXHVGRjA4XHU3NTMxIGxvZ2luIFx1NzY4NCBzaW5nbGUtZmxpZ2h0IFx1NTMwNVx1NEY0Rlx1RkYwOVx1MzAwMlxyXG4gICAqIEBwYXJhbSBwdyBcdTVGNTNcdTUyNERcdTVCQzZcdTc4MDFcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdThCQkZcdTk1RUVcdTRFRTRcdTcyNENcdTMwMDJcclxuICAgKi9cclxuICBhc3luYyBmdW5jdGlvbiBkb0xvZ2luKHB3OiBzdHJpbmcpOiBQcm9taXNlPHN0cmluZz4ge1xyXG4gICAgcmVnaXN0ZXJTZWNyZXQocHcpXHJcbiAgICBsZXQgcmVzcG9uc2U6IFJlc3BvbnNlXHJcbiAgICB0cnkge1xyXG4gICAgICByZXNwb25zZSA9IGF3YWl0IGZldGNoKGAke2Jhc2UoKX0vYXBpL2xvZ2luYCwge1xyXG4gICAgICAgIG1ldGhvZDogJ1BPU1QnLFxyXG4gICAgICAgIGhlYWRlcnM6IHsgJ2NvbnRlbnQtdHlwZSc6ICdhcHBsaWNhdGlvbi9qc29uJyB9LFxyXG4gICAgICAgIGJvZHk6IEpTT04uc3RyaW5naWZ5KHsgcGFzc3dvcmQ6IHB3IH0pLFxyXG4gICAgICAgIHNpZ25hbDogQWJvcnRTaWduYWwudGltZW91dCgxNTAwMCksXHJcbiAgICAgIH0pXHJcbiAgICB9IGNhdGNoIChlcnJvcikge1xyXG4gICAgICBsYXN0ID0geyBvazogZmFsc2UsIG1lc3NhZ2U6IGBcdThGREVcdTRFMERcdTRFMEEgU25vd0x1bWEgXHU2M0E3XHU1MjM2XHU1M0YwXHVGRjA4JHtiYXNlKCl9XHVGRjA5XHVGRjFBJHsoZXJyb3IgYXMgRXJyb3IpLm1lc3NhZ2V9YCwgY29kZTogJ29mZmxpbmUnIH1cclxuICAgICAgdGhyb3cgbmV3IFNub3dMdW1hV2ViVWlFcnJvcihsYXN0Lm1lc3NhZ2UsIHsgY29kZTogJ29mZmxpbmUnIH0pXHJcbiAgICB9XHJcbiAgICBjb25zdCBib2R5ID0gKGF3YWl0IHJlc3BvbnNlLmpzb24oKS5jYXRjaCgoKSA9PiAoe30pKSkgYXMge1xyXG4gICAgICBzdWNjZXNzPzogYm9vbGVhblxyXG4gICAgICB0b2tlbj86IHN0cmluZ1xyXG4gICAgICBtZXNzYWdlPzogc3RyaW5nXHJcbiAgICAgIG11c3RDaGFuZ2VQYXNzd29yZD86IGJvb2xlYW5cclxuICAgIH1cclxuICAgIGlmIChib2R5Lm11c3RDaGFuZ2VQYXNzd29yZCkge1xyXG4gICAgICBsYXN0ID0geyBvazogZmFsc2UsIG1lc3NhZ2U6ICdTbm93THVtYSBcdTg5ODFcdTZDNDJcdTUxNDhcdTU3MjhcdTVCODNcdTgxRUFcdTVERjFcdTc2ODRcdTYzQTdcdTUyMzZcdTUzRjBcdTkxQ0NcdTY1MzlcdTRFMDBcdTZCMjFcdTVCQzZcdTc4MDEnLCBjb2RlOiAnbXVzdC1jaGFuZ2UnIH1cclxuICAgICAgYmxvY2tlZCA9IHsgcGFzc3dvcmQ6IHB3LCBjb2RlOiAnbXVzdC1jaGFuZ2UnLCBtZXNzYWdlOiBsYXN0Lm1lc3NhZ2UsIHVudGlsOiBJbmZpbml0eSB9XHJcbiAgICAgIHRocm93IG5ldyBTbm93THVtYVdlYlVpRXJyb3IobGFzdC5tZXNzYWdlLCB7IHN0YXR1czogNDAzLCBjb2RlOiAnbXVzdC1jaGFuZ2UnIH0pXHJcbiAgICB9XHJcbiAgICBpZiAoIWJvZHkuc3VjY2VzcyB8fCAhYm9keS50b2tlbikge1xyXG4gICAgICBjb25zdCBtZXNzYWdlID0gYm9keS5tZXNzYWdlIHx8ICdcdTc2N0JcdTVGNTUgU25vd0x1bWEgXHU2M0E3XHU1MjM2XHU1M0YwXHU1OTMxXHU4RDI1XHVGRjA4XHU1QkM2XHU3ODAxXHU0RTBEXHU1QkY5XHVGRjFGXHVGRjA5J1xyXG4gICAgICAvLyBTbm93THVtYSBcdTUzRUFcdTVCRjlcdTc2N0JcdTVGNTVcdTVDMURcdThCRDVcdTk2NTBcdTZENDFcdUZGMUFcdTY0OUVcdTRFMEFcdTk2NTBcdTU0MEVcdTVDMzFcdTYzMDlcdTVCODNcdTdFRDlcdTc2ODRcdTc5RDJcdTY1NzBcdTUxQjdcdTUzNzRcdUZGMENcdTY3MUZcdTk1RjRcdTdFRERcdTRFMERcdTUxOERcdTYyNTMgL2FwaS9sb2dpblxyXG4gICAgICBpZiAocmVzcG9uc2Uuc3RhdHVzID09PSA0MjkgfHwgL1x1NUMxRFx1OEJENVx1OEZDN1x1NTkxQXx0b28gbWFueS9pLnRlc3QobWVzc2FnZSkpIHtcclxuICAgICAgICBjb25zdCBzZWNvbmRzID0gbG9ja1NlY29uZHMocmVzcG9uc2UsIG1lc3NhZ2UpXHJcbiAgICAgICAgbGFzdCA9IHsgb2s6IGZhbHNlLCBtZXNzYWdlOiBgXHU3NjdCXHU1RjU1XHU1QzFEXHU4QkQ1XHU4RkM3XHU1OTFBXHVGRjBDXHU4QkY3ICR7c2Vjb25kc30gXHU3OUQyXHU1NDBFXHU5MUNEXHU4QkQ1YCwgY29kZTogJ2xvY2tlZCcgfVxyXG4gICAgICAgIGJsb2NrZWQgPSB7IHBhc3N3b3JkOiBwdywgY29kZTogJ2xvY2tlZCcsIG1lc3NhZ2U6IGxhc3QubWVzc2FnZSwgdW50aWw6IERhdGUubm93KCkgKyBzZWNvbmRzICogMTAwMCB9XHJcbiAgICAgICAgdGhyb3cgbmV3IFNub3dMdW1hV2ViVWlFcnJvcihsYXN0Lm1lc3NhZ2UsIHsgc3RhdHVzOiByZXNwb25zZS5zdGF0dXMsIGNvZGU6ICdsb2NrZWQnIH0pXHJcbiAgICAgIH1cclxuICAgICAgLy8gXHU1QkM2XHU3ODAxXHU0RTBEXHU1QkY5IC8gXHU4OTgxXHU2QzQyXHU1MTQ4XHU2NTM5XHU1QkM2XHU3ODAxXHU4RkQ5XHU3QzdCXHU1OTMxXHU4RDI1XHU5MUNEXHU4QkQ1XHU0RTVGXHU2Q0ExXHU3NTI4XHVGRjFBXHU1MUJCXHU3RUQzXHU1MjMwXHU1QkM2XHU3ODAxXHU1M0Q4XHU2NkY0XHU2MjE2IHJlc2V0VG9rZW5cclxuICAgICAgbGFzdCA9IHsgb2s6IGZhbHNlLCBtZXNzYWdlLCBjb2RlOiAndW5hdXRob3JpemVkJyB9XHJcbiAgICAgIGJsb2NrZWQgPSB7IHBhc3N3b3JkOiBwdywgY29kZTogJ3VuYXV0aG9yaXplZCcsIG1lc3NhZ2UsIHVudGlsOiBJbmZpbml0eSB9XHJcbiAgICAgIHRocm93IG5ldyBTbm93THVtYVdlYlVpRXJyb3IobWVzc2FnZSwgeyBzdGF0dXM6IHJlc3BvbnNlLnN0YXR1cywgY29kZTogJ3VuYXV0aG9yaXplZCcgfSlcclxuICAgIH1cclxuICAgIHJlZ2lzdGVyU2VjcmV0KGJvZHkudG9rZW4pXHJcbiAgICB0b2tlbiA9IGJvZHkudG9rZW5cclxuICAgIHRva2VuQXQgPSBEYXRlLm5vdygpXHJcbiAgICB0b2tlblBhc3N3b3JkID0gcHdcclxuICAgIGJsb2NrZWQgPSBudWxsXHJcbiAgICBsYXN0ID0geyBvazogdHJ1ZSwgbWVzc2FnZTogJycsIGNvZGU6ICcnIH1cclxuICAgIHJldHVybiB0b2tlblxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU3NjdCXHU1RjU1XHU2MzYyIHRva2VuXHVGRjA4MzAgXHU1MjA2XHU5NDlGXHU1MTg1XHU1OTBEXHU3NTI4XHVGRjFCXHU1NDBDXHU0RTAwXHU2NUY2XHU1MjNCXHU1M0VBXHU1M0QxXHU0RTAwXHU2QjIxXHU4QkY3XHU2QzQyXHVGRjA5XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU4QkJGXHU5NUVFXHU0RUU0XHU3MjRDXHUzMDAyXHJcbiAgICovXHJcbiAgYXN5bmMgZnVuY3Rpb24gbG9naW4oKTogUHJvbWlzZTxzdHJpbmc+IHtcclxuICAgIGNvbnN0IHB3ID0gcGFzc3dvcmQoKVxyXG4gICAgaWYgKHRva2VuICYmIHRva2VuUGFzc3dvcmQgPT09IHB3ICYmIERhdGUubm93KCkgLSB0b2tlbkF0IDwgVE9LRU5fVFRMKSByZXR1cm4gdG9rZW5cclxuICAgIGlmICghcHcpIHRocm93IG5ldyBTbm93THVtYVdlYlVpRXJyb3IoJ1x1OEZEOFx1NkNBMVx1NjJGRlx1NTIzMCBTbm93THVtYSBcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQzZcdTc4MDEnLCB7IGNvZGU6ICduby1wYXNzd29yZCcgfSlcclxuICAgIGNvbnN0IGJsb2NrID0gYWN0aXZlQmxvY2socHcpXHJcbiAgICBpZiAoYmxvY2spIHtcclxuICAgICAgY29uc3Qgd2FpdCA9IGJsb2NrLnVudGlsID09PSBJbmZpbml0eSA/IDAgOiBNYXRoLm1heCgxLCBNYXRoLmNlaWwoKGJsb2NrLnVudGlsIC0gRGF0ZS5ub3coKSkgLyAxMDAwKSlcclxuICAgICAgY29uc3QgbWVzc2FnZSA9IGJsb2NrLmNvZGUgPT09ICdsb2NrZWQnICYmIHdhaXQgPyBgXHU3NjdCXHU1RjU1XHU1QzFEXHU4QkQ1XHU4RkM3XHU1OTFBXHVGRjBDXHU4QkY3ICR7d2FpdH0gXHU3OUQyXHU1NDBFXHU5MUNEXHU4QkQ1YCA6IGJsb2NrLm1lc3NhZ2VcclxuICAgICAgdGhyb3cgbmV3IFNub3dMdW1hV2ViVWlFcnJvcihtZXNzYWdlLCB7IGNvZGU6IGJsb2NrLmNvZGUgfSlcclxuICAgIH1cclxuICAgIGlmICghaW5mbGlnaHQpIHtcclxuICAgICAgaW5mbGlnaHQgPSBkb0xvZ2luKHB3KS5maW5hbGx5KCgpID0+IHtcclxuICAgICAgICBpbmZsaWdodCA9IG51bGxcclxuICAgICAgfSlcclxuICAgIH1cclxuICAgIHJldHVybiBpbmZsaWdodFxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU4QzAzXHU0RTAwXHU0RTJBXHU2M0E3XHU1MjM2XHU1M0YwXHU2M0E1XHU1M0UzXHUzMDAyXHJcbiAgICogQHBhcmFtIHBhdGggXHU3NkY4XHU1QkY5XHU4REVGXHU1Rjg0XHVGRjBDXHU0RjhCXHU1OTgyIC9hcGkvcHJvY2Vzc2VzXHUzMDAyXHJcbiAgICogQHBhcmFtIGluaXQgXHU4QkY3XHU2QzQyXHU1M0MyXHU2NTcwXHUzMDAyXHJcbiAgICogQHBhcmFtIGF1dGggXHU2NjJGXHU1NDI2XHU1RTI2IHRva2VuXHVGRjA4XHU3NjdCXHU1RjU1XHUzMDAxXHU3MkI2XHU2MDAxXHU2M0E1XHU1M0UzXHU0RTBEXHU5NzAwXHU4OTgxXHVGRjA5XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU4OUUzXHU2NzkwXHU1NDBFXHU3Njg0XHU1NENEXHU1RTk0XHU0RjUzXHUzMDAyXHJcbiAgICovXHJcbiAgYXN5bmMgZnVuY3Rpb24gYXBpPFQ+KHBhdGg6IHN0cmluZywgaW5pdDogeyBtZXRob2Q/OiBzdHJpbmc7IGJvZHk/OiB1bmtub3duIH0gPSB7fSwgYXV0aCA9IHRydWUpOiBQcm9taXNlPFQ+IHtcclxuICAgIGNvbnN0IGhlYWRlcnM6IFJlY29yZDxzdHJpbmcsIHN0cmluZz4gPSB7ICdjb250ZW50LXR5cGUnOiAnYXBwbGljYXRpb24vanNvbicgfVxyXG4gICAgaWYgKGF1dGgpIGhlYWRlcnNbJ3gtc25vd2x1bWEtdG9rZW4nXSA9IGF3YWl0IGxvZ2luKClcclxuICAgIGxldCByZXNwb25zZTogUmVzcG9uc2VcclxuICAgIHRyeSB7XHJcbiAgICAgIHJlc3BvbnNlID0gYXdhaXQgZmV0Y2goYmFzZSgpICsgcGF0aCwge1xyXG4gICAgICAgIG1ldGhvZDogaW5pdC5tZXRob2QgPz8gJ0dFVCcsXHJcbiAgICAgICAgaGVhZGVycyxcclxuICAgICAgICBib2R5OiBpbml0LmJvZHkgPT09IHVuZGVmaW5lZCA/IHVuZGVmaW5lZCA6IEpTT04uc3RyaW5naWZ5KGluaXQuYm9keSksXHJcbiAgICAgICAgc2lnbmFsOiBBYm9ydFNpZ25hbC50aW1lb3V0KDIwMDAwKSxcclxuICAgICAgfSlcclxuICAgIH0gY2F0Y2ggKGVycm9yKSB7XHJcbiAgICAgIHRocm93IG5ldyBTbm93THVtYVdlYlVpRXJyb3IoYFx1OEZERVx1NEUwRFx1NEUwQSBTbm93THVtYSBcdTYzQTdcdTUyMzZcdTUzRjBcdUZGMDgke2Jhc2UoKX1cdUZGMDlcdUZGMUEkeyhlcnJvciBhcyBFcnJvcikubWVzc2FnZX1gLCB7XHJcbiAgICAgICAgY29kZTogJ29mZmxpbmUnLFxyXG4gICAgICB9KVxyXG4gICAgfVxyXG4gICAgY29uc3QgYm9keSA9IChhd2FpdCByZXNwb25zZS5qc29uKCkuY2F0Y2goKCkgPT4gKHt9KSkpIGFzIFQgJiB7IG1lc3NhZ2U/OiBzdHJpbmcgfVxyXG4gICAgaWYgKHJlc3BvbnNlLnN0YXR1cyA9PT0gNDAxICYmIGF1dGgpIHtcclxuICAgICAgLy8gdG9rZW4gXHU4RkM3XHU2NzFGIC8gU25vd0x1bWEgXHU5MUNEXHU1NDJGXHVGRjFBXHU1M0VBXHU2RTA1IHRva2VuXHVGRjBDXHU0RTBCXHU2QjIxXHU2NENEXHU0RjVDXHU0RjFBXHU5MUNEXHU2NUIwXHU3NjdCXHU1RjU1XHU0RTAwXHU2QjIxXHJcbiAgICAgIHRva2VuID0gJydcclxuICAgICAgbGFzdCA9IHsgb2s6IGZhbHNlLCBtZXNzYWdlOiAnXHU2M0E3XHU1MjM2XHU1M0YwXHU3NjdCXHU1RjU1XHU1REYyXHU1OTMxXHU2NTQ4XHVGRjBDXHU0RTBCXHU2QjIxXHU2NENEXHU0RjVDXHU0RjFBXHU4MUVBXHU1MkE4XHU5MUNEXHU2NUIwXHU3NjdCXHU1RjU1JywgY29kZTogJ3N0YWxlJyB9XHJcbiAgICB9XHJcbiAgICBpZiAoIXJlc3BvbnNlLm9rKSB7XHJcbiAgICAgIHRocm93IG5ldyBTbm93THVtYVdlYlVpRXJyb3IoYm9keT8ubWVzc2FnZSB8fCBgU25vd0x1bWEgXHU2M0E3XHU1MjM2XHU1M0YwXHU4RkQ0XHU1NkRFIEhUVFAgJHtyZXNwb25zZS5zdGF0dXN9YCwge1xyXG4gICAgICAgIHN0YXR1czogcmVzcG9uc2Uuc3RhdHVzLFxyXG4gICAgICAgIGNvZGU6IHJlc3BvbnNlLnN0YXR1cyA9PT0gNDAxID8gJ3VuYXV0aG9yaXplZCcgOiAnJyxcclxuICAgICAgfSlcclxuICAgIH1cclxuICAgIHJldHVybiBib2R5XHJcbiAgfVxyXG5cclxuICByZXR1cm4ge1xyXG4gICAgYmFzZSxcclxuICAgIGxvZ2luLFxyXG4gICAgbG9naW5TdGF0ZSgpOiB7IG9rOiBib29sZWFuOyBtZXNzYWdlOiBzdHJpbmc7IGNvZGU6IHN0cmluZyB9IHtcclxuICAgICAgLy8gXHU1MUI3XHU1Mzc0XHU0RTJEXHU3Njg0XHU3OUQyXHU2NTcwXHU4OTgxXHU3M0IwXHU3Qjk3XHVGRjBDXHU5NzYyXHU2NzdGXHU2QkNGIDIgXHU3OUQyXHU4RjZFXHU4QkUyXHU2MjREXHU4MEZEXHU3NzBCXHU1MjMwXHU1MDEyXHU4QkExXHU2NUY2XHU1NzI4XHU4RDcwXHJcbiAgICAgIGNvbnN0IGJsb2NrID0gYWN0aXZlQmxvY2socGFzc3dvcmQoKSlcclxuICAgICAgaWYgKGJsb2NrICYmIGJsb2NrLmNvZGUgPT09ICdsb2NrZWQnKSB7XHJcbiAgICAgICAgY29uc3Qgd2FpdCA9IE1hdGgubWF4KDEsIE1hdGguY2VpbCgoYmxvY2sudW50aWwgLSBEYXRlLm5vdygpKSAvIDEwMDApKVxyXG4gICAgICAgIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogYFx1NzY3Qlx1NUY1NVx1NUMxRFx1OEJENVx1OEZDN1x1NTkxQVx1RkYwQ1x1OEJGNyAke3dhaXR9IFx1NzlEMlx1NTQwRVx1OTFDRFx1OEJENWAsIGNvZGU6ICdsb2NrZWQnIH1cclxuICAgICAgfVxyXG4gICAgICByZXR1cm4geyAuLi5sYXN0IH1cclxuICAgIH0sXHJcbiAgICBhc3luYyBydW5uaW5nKCk6IFByb21pc2U8Ym9vbGVhbj4ge1xyXG4gICAgICB0cnkge1xyXG4gICAgICAgIGNvbnN0IHJlc3BvbnNlID0gYXdhaXQgZmV0Y2goYCR7YmFzZSgpfS9hcGkvc3RhdHVzYCwgeyBzaWduYWw6IEFib3J0U2lnbmFsLnRpbWVvdXQoMzAwMCkgfSlcclxuICAgICAgICByZXR1cm4gcmVzcG9uc2Uuc3RhdHVzID4gMFxyXG4gICAgICB9IGNhdGNoIHtcclxuICAgICAgICByZXR1cm4gZmFsc2VcclxuICAgICAgfVxyXG4gICAgfSxcclxuICAgIGhhc1Rva2VuKCk6IGJvb2xlYW4ge1xyXG4gICAgICByZXR1cm4gQm9vbGVhbih0b2tlbiAmJiB0b2tlblBhc3N3b3JkID09PSBwYXNzd29yZCgpICYmIERhdGUubm93KCkgLSB0b2tlbkF0IDwgVE9LRU5fVFRMKVxyXG4gICAgfSxcclxuICAgIGFzeW5jIHByb2Nlc3NlcygpOiBQcm9taXNlPFNub3dMdW1hUHJvY2Vzc1tdPiB7XHJcbiAgICAgIGNvbnN0IGJvZHkgPSBhd2FpdCBhcGk8eyBsaXN0PzogdW5rbm93bltdIH0+KCcvYXBpL3Byb2Nlc3NlcycpXHJcbiAgICAgIGNvbnN0IGxpc3QgPSBBcnJheS5pc0FycmF5KGJvZHkubGlzdCkgPyBib2R5Lmxpc3QgOiBbXVxyXG4gICAgICByZXR1cm4gbGlzdC5tYXAodG9Qcm9jZXNzKS5maWx0ZXIoKGl0ZW0pOiBpdGVtIGlzIFNub3dMdW1hUHJvY2VzcyA9PiBpdGVtICE9PSBudWxsKVxyXG4gICAgfSxcclxuICAgIC8qKlxyXG4gICAgICogXHU4QkE5IFNub3dMdW1hIFx1OTFDRFx1NjVCMFx1NjNBMlx1NkQ0Qlx1NjdEMFx1NEUyQVx1OEZEQlx1N0EwQlx1NzY3Qlx1NUY1NVx1NzY4NFx1OEQyNlx1NTNGN1x1RkYwOFx1NEYxQVx1NUYzQVx1NTIzNlx1NEY1Q1x1NUU5Rlx1NUI4M1x1NzY4NFx1OEQyNlx1NTNGN1x1N0YxM1x1NUI1OFx1RkYwOVx1MzAwMlxyXG4gICAgICogQHBhcmFtIHBpZCBcdThGREJcdTdBMEJcdTUzRjdcdTMwMDJcclxuICAgICAqIEByZXR1cm5zIFx1NjcwMFx1NjVCMFx1OEZEQlx1N0EwQlx1NEZFMVx1NjA2Rlx1RkYxQlx1NjNBN1x1NTIzNlx1NTNGMFx1NkNBMVx1N0VEOVx1NTZERVx1Njc2NVx1NjVGNlx1NjYyRiBudWxsXHUzMDAyXHJcbiAgICAgKi9cclxuICAgIGFzeW5jIHJlZnJlc2hQcm9jZXNzKHBpZDogbnVtYmVyKTogUHJvbWlzZTxTbm93THVtYVByb2Nlc3MgfCBudWxsPiB7XHJcbiAgICAgIGNvbnN0IGJvZHkgPSBhd2FpdCBhcGk8eyBzdWNjZXNzPzogYm9vbGVhbjsgcHJvY2Vzcz86IHVua25vd24gfT4oJy9hcGkvcHJvY2Vzc2VzLycgKyBwaWQgKyAnL3JlZnJlc2gnLCB7XHJcbiAgICAgICAgbWV0aG9kOiAnUE9TVCcsXHJcbiAgICAgIH0pXHJcbiAgICAgIHJldHVybiBib2R5LnN1Y2Nlc3MgPT09IHRydWUgPyB0b1Byb2Nlc3MoYm9keS5wcm9jZXNzKSA6IG51bGxcclxuICAgIH0sXHJcbiAgICBhc3luYyBsb2FkKHBpZDogbnVtYmVyKTogUHJvbWlzZTx7IG9rOiBib29sZWFuOyBtZXNzYWdlOiBzdHJpbmcgfT4ge1xyXG4gICAgICBjb25zdCBib2R5ID0gYXdhaXQgYXBpPHsgc3VjY2Vzcz86IGJvb2xlYW47IG1lc3NhZ2U/OiBzdHJpbmcgfT4oYC9hcGkvcHJvY2Vzc2VzLyR7cGlkfS9sb2FkYCwgeyBtZXRob2Q6ICdQT1NUJyB9KVxyXG4gICAgICByZXR1cm4geyBvazogYm9keS5zdWNjZXNzID09PSB0cnVlLCBtZXNzYWdlOiBib2R5Lm1lc3NhZ2UgfHwgKGJvZHkuc3VjY2VzcyA/ICcnIDogJ1x1NkNFOFx1NTE2NVx1NTkzMVx1OEQyNScpIH1cclxuICAgIH0sXHJcbiAgICBhc3luYyB1bmxvYWQocGlkOiBudW1iZXIpOiBQcm9taXNlPHsgb2s6IGJvb2xlYW47IG1lc3NhZ2U6IHN0cmluZyB9PiB7XHJcbiAgICAgIGNvbnN0IGJvZHkgPSBhd2FpdCBhcGk8eyBzdWNjZXNzPzogYm9vbGVhbjsgbWVzc2FnZT86IHN0cmluZyB9PihgL2FwaS9wcm9jZXNzZXMvJHtwaWR9L3VubG9hZGAsIHtcclxuICAgICAgICBtZXRob2Q6ICdQT1NUJyxcclxuICAgICAgfSlcclxuICAgICAgcmV0dXJuIHsgb2s6IGJvZHkuc3VjY2VzcyA9PT0gdHJ1ZSwgbWVzc2FnZTogYm9keS5tZXNzYWdlIHx8IChib2R5LnN1Y2Nlc3MgPyAnJyA6ICdcdTY0QTRcdTk1MDBcdTU5MzFcdThEMjUnKSB9XHJcbiAgICB9LFxyXG4gICAgcmVzZXRUb2tlbigpOiB2b2lkIHtcclxuICAgICAgdG9rZW4gPSAnJ1xyXG4gICAgICB0b2tlbkF0ID0gMFxyXG4gICAgICB0b2tlblBhc3N3b3JkID0gJydcclxuICAgICAgYmxvY2tlZCA9IG51bGxcclxuICAgICAgbGFzdCA9IHtcclxuICAgICAgICBvazogZmFsc2UsXHJcbiAgICAgICAgbWVzc2FnZTogJ1x1OEZEOFx1NkNBMVx1OUE4Q1x1OEJDMVx1NjNBN1x1NTIzNlx1NTNGMFx1NzY3Qlx1NUY1NVx1RkYxQlx1NzBCOVx1MzAwQ1x1NjNBNVx1NTE2NVx1MzAwRFx1NjIxNlx1MzAwQ1x1NzcwQlx1NzcwQlx1NjcwOVx1NTRFQVx1NEU5QiBRUSBcdThGREJcdTdBMEJcdTMwMERcdTY1RjZcdTYyNERcdTRGMUFcdTc2N0JcdTVGNTUnLFxyXG4gICAgICAgIGNvZGU6ICd1bmtub3duJyxcclxuICAgICAgfVxyXG4gICAgfSxcclxuICB9XHJcbn1cclxuIiwgIi8vIEx1bWEgXHUwMEI3IFx1OTc2Mlx1Njc3RiBIVFRQIFx1NUM0Mlx1RkYxQVx1NjI4QSAvbHVtYS9hcGkvKiBcdTc2ODRcdThERUZcdTc1MzFcdTYzMDJcdTUyMzBcdTVCQkZcdTRFM0Igd2ViU2VydmVyIFx1NEUwQVx1MzAwMlxyXG4vL1xyXG4vLyBcdTUyMDZcdTVDNDJcdUZGMUFcdThGRDlcdTkxQ0NcdTUzRUFcdTUwNUFcdTMwMENIVFRQIFx1OEJFRFx1NEU0OVx1MzAwRFx1MjAxNFx1MjAxNFx1OEJGQlx1OEJGN1x1NkM0Mlx1NEY1M1x1MzAwMVx1NjJGQyBKU09OIFx1NTRDRFx1NUU5NFx1MzAwMVx1NTMwNVx1NUYwMlx1NUUzOFx1MzAwMVx1ODlFM1x1Njc5MFx1NjdFNVx1OEJFMlx1NTNDMlx1NjU3MFx1RkYxQlxyXG4vLyBcdTRFMUFcdTUyQTFcdTUyMjRcdTY1QURcdThGNkNcdTUzRDFcdTdFRDkgaG9zdC9jb250cm9sLnRzXHVGRjA4U25vd0x1bWEgXHU2M0E3XHU1MjM2XHU5NzYyXHVGRjA5XHU0RTBFIHFxLW1zZy1zdG9yZVx1RkYwOFx1NjExRlx1NzdFNVx1NUM0Mlx1RkYwOVx1MzAwMlxyXG4vLyBcdTYyNDBcdTRFRTVcdTUyQTBcdTRFMDBcdTY3NjFcdTY1QjBcdTYzQTVcdTUzRTNcdTY1RjZcdUZGMENcdTUzRUFcdTk3MDBcdTg5ODFcdTU3MjggY29udHJvbCAvIHJ1bnRpbWUgXHU1MkEwXHU0RTAwXHU0RTJBXHU2NUI5XHU2Q0Q1XHUzMDAyXHJcblxyXG5pbXBvcnQgdHlwZSB7IERpc3Bvc2FibGUsIEh0dHBSZXF1ZXN0LCBIdHRwUmVzcG9uc2UsIFdlYlNlcnZlclNlcnZpY2UgfSBmcm9tICcuLi90eXBlcy9ob3N0LWNvbnRleHQuanMnXHJcbmltcG9ydCB7IHJlZGFjdCB9IGZyb20gJy4uL2NvcmUvcmVkYWN0LmpzJ1xyXG5pbXBvcnQgdHlwZSB7IEZlZWRSdW50aW1lIH0gZnJvbSAnLi4vcXEtbXNnLXN0b3JlL2luZGV4LmpzJ1xyXG5pbXBvcnQgdHlwZSB7IEx1bWFDb250cm9sIH0gZnJvbSAnLi9jb250cm9sLmpzJ1xyXG5cclxuLyoqIFx1NEUwMFx1Njc2MVx1OERFRlx1NzUzMVx1NzY4NFx1NTkwNFx1NzQwNlx1NTFGRFx1NjU3MFx1RkYxQVx1OEZENFx1NTZERVx1NzY4NFx1NUJGOVx1OEM2MVx1NEYxQVx1ODhBQlx1NUU4Rlx1NTIxN1x1NTMxNlx1NjIxMCBKU09OXHUzMDAyICovXHJcbnR5cGUgSGFuZGxlciA9IChyZXE6IEh0dHBSZXF1ZXN0LCByZXM6IEh0dHBSZXNwb25zZSkgPT4gdW5rbm93biB8IFByb21pc2U8dW5rbm93bj5cclxuXHJcbi8qKiBcdTZDRThcdTUxOENcdThERUZcdTc1MzFcdTk3MDBcdTg5ODFcdTc2ODRcdTRGOURcdThENTZcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBSZWdpc3RlclJvdXRlc09wdGlvbnMge1xyXG4gIC8qKiBcdTVCQkZcdTRFM0JcdTYzRDBcdTRGOUJcdTc2ODRcdTk3NjJcdTY3N0YgSFRUUCBcdTY3MERcdTUyQTFcdTMwMDIgKi9cclxuICB3ZWJTZXJ2ZXI6IFdlYlNlcnZlclNlcnZpY2VcclxuICAvKiogXHU1QkJGXHU0RTNCXHU3NTFGXHU1NDdEXHU1NDY4XHU2NzFGXHU2Q0U4XHU1MThDXHU1NjY4XHVGRjA4Y3R4LmVmZmVjdFx1RkYwOVx1RkYwQ1x1NzUyOFx1Njc2NVx1NTcyOFx1NjNEMlx1NEVGNlx1NTM3OFx1OEY3RFx1NjVGNlx1NjQ1OFx1NjM4OVx1OERFRlx1NzUzMVx1MzAwMiAqL1xyXG4gIGVmZmVjdChpbnN0YWxsOiAoKSA9PiBEaXNwb3NhYmxlIHwgdm9pZCwgbGFiZWw/OiBzdHJpbmcpOiB2b2lkXHJcbiAgLyoqIFx1NjNBNVx1NTNFM1x1NTI0RFx1N0YwMFx1RkYwQ1x1NEY4Qlx1NTk4MiAvbHVtYS9hcGlcdTMwMDIgKi9cclxuICBwcmVmaXg6IHN0cmluZ1xyXG4gIC8qKiBcdThGREVcdTYzQTVcdTYzQTdcdTUyMzZcdTk3NjJcdTMwMDIgKi9cclxuICBjb250cm9sOiBMdW1hQ29udHJvbFxyXG4gIC8qKiBcdTYxMUZcdTc3RTVcdTVDNDJcdThGRDBcdTg4NENcdTY1RjZcdUZGMDhcdTY3NDNcdTk2NTAgLyBcdTVCNThcdTUwQTggLyBcdTU2REVcdTg4NjUgLyBcdTZFMDVcdTk2NjRcdUZGMDlcdTMwMDIgKi9cclxuICBydW50aW1lOiBGZWVkUnVudGltZVxyXG59XHJcblxyXG4vKipcclxuICogXHU2Q0U4XHU1MThDXHU1MTY4XHU5MEU4XHU5NzYyXHU2NzdGXHU2M0E1XHU1M0UzXHUzMDAyXHJcbiAqIEBwYXJhbSBvcHRpb25zIFx1ODlDMSBSZWdpc3RlclJvdXRlc09wdGlvbnNcdTMwMDJcclxuICogQHJldHVybnMgXHU2NUUwXHVGRjA4XHU4REVGXHU3NTMxXHU5NjhGXHU2M0QyXHU0RUY2XHU3NTFGXHU1NDdEXHU1NDY4XHU2NzFGXHU4MUVBXHU1MkE4XHU2Q0U4XHU5NTAwXHVGRjA5XHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gcmVnaXN0ZXJSb3V0ZXMob3B0aW9uczogUmVnaXN0ZXJSb3V0ZXNPcHRpb25zKTogdm9pZCB7XHJcbiAgY29uc3QgeyB3ZWJTZXJ2ZXIsIGVmZmVjdCwgcHJlZml4LCBjb250cm9sLCBydW50aW1lIH0gPSBvcHRpb25zXHJcblxyXG4gIC8qKlxyXG4gICAqIFx1OEZENFx1NTZERSBKU09OIFx1NTRDRFx1NUU5NFx1MzAwMlxyXG4gICAqIEBwYXJhbSByZXMgXHU1NENEXHU1RTk0XHU1QkY5XHU4QzYxXHUzMDAyXHJcbiAgICogQHBhcmFtIGNvZGUgSFRUUCBcdTcyQjZcdTYwMDFcdTc4MDFcdTMwMDJcclxuICAgKiBAcGFyYW0gYm9keSBcdTU0Q0RcdTVFOTRcdTRGNTNcdUZGMDhcdTgxRUFcdTUyQTggSlNPTiBcdTVFOEZcdTUyMTdcdTUzMTZcdUZGMDlcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBzZW5kKHJlczogSHR0cFJlc3BvbnNlLCBjb2RlOiBudW1iZXIsIGJvZHk6IHVua25vd24pOiB2b2lkIHtcclxuICAgIHRyeSB7XHJcbiAgICAgIHJlcy5zdGF0dXNDb2RlID0gY29kZVxyXG4gICAgICByZXMuc2V0SGVhZGVyPy4oJ2NvbnRlbnQtdHlwZScsICdhcHBsaWNhdGlvbi9qc29uOyBjaGFyc2V0PXV0Zi04JylcclxuICAgICAgcmVzLnNldEhlYWRlcj8uKCdjYWNoZS1jb250cm9sJywgJ25vLXN0b3JlJylcclxuICAgICAgcmVzLmVuZD8uKEpTT04uc3RyaW5naWZ5KGJvZHkpKVxyXG4gICAgfSBjYXRjaCB7XHJcbiAgICAgIC8vIFx1OEZERVx1NjNBNVx1NURGMlx1N0VDRlx1NjVBRFx1NEU4Nlx1RkYwQ1x1NTE5OVx1NEUwRFx1OEZEQlx1NTNCQlx1NUMzMVx1N0I5N1x1NEU4NlxyXG4gICAgfVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU4QkZCXHU1QjhDXHU2NTc0XHU0RTJBXHU4QkY3XHU2QzQyXHU0RjUzXHU1RTc2XHU4OUUzXHU2NzkwXHU2MjEwIEpTT05cdUZGMUJcdTg5RTNcdTY3OTBcdTU5MzFcdThEMjVcdTdFRDlcdTdBN0FcdTVCRjlcdThDNjFcdTMwMDJcclxuICAgKiBAcGFyYW0gcmVxIFx1OEJGN1x1NkM0Mlx1NUJGOVx1OEM2MVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1ODlFM1x1Njc5MFx1N0VEM1x1Njc5Q1x1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIHJlYWRCb2R5KHJlcTogSHR0cFJlcXVlc3QpOiBQcm9taXNlPHVua25vd24+IHtcclxuICAgIGxldCB0ZXh0ID0gJydcclxuICAgIHRyeSB7XHJcbiAgICAgIGZvciBhd2FpdCAoY29uc3QgY2h1bmsgb2YgcmVxKSB0ZXh0ICs9IHR5cGVvZiBjaHVuayA9PT0gJ3N0cmluZycgPyBjaHVuayA6IEJ1ZmZlci5mcm9tKGNodW5rKS50b1N0cmluZygndXRmOCcpXHJcbiAgICB9IGNhdGNoIHtcclxuICAgICAgcmV0dXJuIHt9XHJcbiAgICB9XHJcbiAgICB0cnkge1xyXG4gICAgICByZXR1cm4gSlNPTi5wYXJzZSh0ZXh0IHx8ICd7fScpIGFzIHVua25vd25cclxuICAgIH0gY2F0Y2gge1xyXG4gICAgICByZXR1cm4ge31cclxuICAgIH1cclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NEVDRVx1OEJGN1x1NkM0Mlx1NEY1M1x1OTFDQ1x1NTNENlx1OEZEQlx1N0EwQlx1NTNGN1x1RkYxQlx1NkNBMVx1N0VEOVx1NjIxNlx1NEUwRFx1NjYyRlx1NkI2M1x1NjU3NFx1NjU3MFx1NUMzMVx1OEZENFx1NTZERSB1bmRlZmluZWRcdTMwMDJcclxuICAgKiBAcGFyYW0gYm9keSBcdTg5RTNcdTY3OTBcdTU0MEVcdTc2ODRcdThCRjdcdTZDNDJcdTRGNTNcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTU0MDhcdTZDRDVcdTc2ODQgcGlkIFx1NjIxNiB1bmRlZmluZWRcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBwaWRPZihib2R5OiB1bmtub3duKTogbnVtYmVyIHwgdW5kZWZpbmVkIHtcclxuICAgIGNvbnN0IHNyYyA9IGJvZHkgJiYgdHlwZW9mIGJvZHkgPT09ICdvYmplY3QnID8gKGJvZHkgYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj4pIDoge31cclxuICAgIGNvbnN0IHZhbHVlID0gdHlwZW9mIHNyYy5waWQgPT09ICdudW1iZXInID8gc3JjLnBpZCA6IE51bWJlcihzcmMucGlkKVxyXG4gICAgcmV0dXJuIE51bWJlci5pc0ludGVnZXIodmFsdWUpICYmIHZhbHVlID4gMCA/IHZhbHVlIDogdW5kZWZpbmVkXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTYyNjdcdTg4NENcdTU5MDRcdTc0MDZcdTUxRkRcdTY1NzBcdTVFNzZcdTYyOEFcdTdFRDNcdTY3OUNcdTUxOTlcdTYyMTAgSlNPTlx1RkYxQlx1NUYwMlx1NUUzOFx1NEU1Rlx1NTMwNVx1NjIxMCAyMDAgKyBvazpmYWxzZVx1RkYwOFx1OTc2Mlx1Njc3Rlx1N0VERlx1NEUwMFx1NTkwNFx1NzQwNlx1RkYwOVx1MzAwMlxyXG4gICAqIEBwYXJhbSByZXMgXHU1NENEXHU1RTk0XHU1QkY5XHU4QzYxXHUzMDAyXHJcbiAgICogQHBhcmFtIGhhbmRsZXIgXHU1OTA0XHU3NDA2XHU1MUZEXHU2NTcwXHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICovXHJcbiAgYXN5bmMgZnVuY3Rpb24gYW5zd2VyKHJlczogSHR0cFJlc3BvbnNlLCBoYW5kbGVyOiAoKSA9PiB1bmtub3duIHwgUHJvbWlzZTx1bmtub3duPik6IFByb21pc2U8dm9pZD4ge1xyXG4gICAgdHJ5IHtcclxuICAgICAgY29uc3QgcmVzdWx0ID0gYXdhaXQgaGFuZGxlcigpXHJcbiAgICAgIGlmIChyZXN1bHQgIT09IHVuZGVmaW5lZCkgc2VuZChyZXMsIDIwMCwgcmVzdWx0KVxyXG4gICAgfSBjYXRjaCAoZXJyb3IpIHtcclxuICAgICAgc2VuZChyZXMsIDIwMCwgeyBvazogZmFsc2UsIG1lc3NhZ2U6IHJlZGFjdCgoZXJyb3IgYXMgRXJyb3IpPy5tZXNzYWdlID8/IFN0cmluZyhlcnJvcikpIH0pXHJcbiAgICB9XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTZDRThcdTUxOENcdTRFMDBcdTY3NjFcdTdDQkVcdTc4NkVcdThERUZcdTVGODRcdTc2ODRcdTk3NjJcdTY3N0ZcdTYzQTVcdTUzRTNcdUZGMENcdTYzRDJcdTRFRjZcdTUzNzhcdThGN0RcdTY1RjZcdTgxRUFcdTUyQThcdTY0NThcdTYzODlcdTMwMDJcclxuICAgKiBAcGFyYW0gcGF0aCBcdTc2RjhcdTVCRjkgcHJlZml4IFx1NzY4NFx1OERFRlx1NUY4NFx1MzAwMlxyXG4gICAqIEBwYXJhbSBoYW5kbGVyIFx1NTkwNFx1NzQwNlx1NTFGRFx1NjU3MFx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIHJvdXRlKHBhdGg6IHN0cmluZywgaGFuZGxlcjogSGFuZGxlcik6IHZvaWQge1xyXG4gICAgZWZmZWN0KFxyXG4gICAgICAoKSA9PlxyXG4gICAgICAgIHdlYlNlcnZlci5yZWdpc3Rlcih7XHJcbiAgICAgICAgICBraW5kOiAnZXhhY3QnLFxyXG4gICAgICAgICAgcGF0aDogcHJlZml4ICsgcGF0aCxcclxuICAgICAgICAgIGhhbmRsZXI6IChyZXEsIHJlcykgPT4ge1xyXG4gICAgICAgICAgICB2b2lkIGFuc3dlcihyZXMsICgpID0+IGhhbmRsZXIocmVxLCByZXMpKVxyXG4gICAgICAgICAgfSxcclxuICAgICAgICB9KSxcclxuICAgICAgYGx1bWE6IFx1OERFRlx1NzUzMSAke3BhdGh9YCxcclxuICAgIClcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NEVDRVx1NjdFNVx1OEJFMlx1NEUzMlx1OTFDQ1x1NTNENlx1NjVFNVx1NUZEN1x1Njc2MVx1NjU3MFx1RkYwODFcdTIwMTM1MDBcdUZGMENcdTlFRDhcdThCQTQgMjAwXHVGRjA5XHUzMDAyXHJcbiAgICogQHBhcmFtIHJlcSBcdThCRjdcdTZDNDJcdTVCRjlcdThDNjFcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTU0MDhcdTZDRDVcdTY3NjFcdTY1NzBcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBsb2dMaW1pdChyZXE6IEh0dHBSZXF1ZXN0KTogbnVtYmVyIHtcclxuICAgIHRyeSB7XHJcbiAgICAgIGNvbnN0IHF1ZXJ5ID0gbmV3IFVSTChyZXEudXJsID8/ICcvJywgJ2h0dHA6Ly94Jykuc2VhcmNoUGFyYW1zLmdldCgnbGltaXQnKVxyXG4gICAgICBpZiAocXVlcnkpIHJldHVybiBNYXRoLm1heCgxLCBNYXRoLm1pbig1MDAsIE51bWJlcihxdWVyeSkgfHwgMjAwKSlcclxuICAgIH0gY2F0Y2gge1xyXG4gICAgICAvLyBVUkwgXHU0RTBEXHU1NDA4XHU2Q0Q1XHU1QzMxXHU3NTI4XHU5RUQ4XHU4QkE0XHU2NzYxXHU2NTcwXHJcbiAgICB9XHJcbiAgICByZXR1cm4gMjAwXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTRFQ0VcdTY3RTVcdThCRTJcdTRFMzJcdTkxQ0NcdTUzRDZcdTZEODhcdTYwNkZcdTY3NjFcdTY1NzBcdUZGMDgxXHUyMDEzMTAwMFx1RkYwQ1x1OUVEOFx1OEJBNCAyMDBcdUZGMDlcdTMwMDJcclxuICAgKiBAcGFyYW0gcmVxIFx1OEJGN1x1NkM0Mlx1NUJGOVx1OEM2MVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NTQwOFx1NkNENVx1Njc2MVx1NjU3MFx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIG1lc3NhZ2VMaW1pdChyZXE6IEh0dHBSZXF1ZXN0KTogbnVtYmVyIHtcclxuICAgIGNvbnN0IHF1ZXJ5ID0gcXVlcnlWYWx1ZShyZXEsICdsaW1pdCcpXHJcbiAgICBpZiAocXVlcnkpIHJldHVybiBNYXRoLm1heCgxLCBNYXRoLm1pbigxMDAwLCBOdW1iZXIocXVlcnkpIHx8IDIwMCkpXHJcbiAgICByZXR1cm4gMjAwXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTZDRThcdTUxOENcdTRFMDBcdTY3NjFcdTVFMjZcdTRGMUFcdThCREQgaWQgXHU3Njg0XHU5NzYyXHU2NzdGXHU2M0E1XHU1M0UzXHVGRjA4XHU4REVGXHU1Rjg0XHU1RjYyXHU1OTgyIC9hY2Nlc3MvOmNoYXRJZFx1RkYwOVx1RkYwQ1x1NjNEMlx1NEVGNlx1NTM3OFx1OEY3RFx1NjVGNlx1ODFFQVx1NTJBOFx1NjQ1OFx1NjM4OVx1MzAwMlxyXG4gICAqIHdlYlNlcnZlciBcdTUzRUFcdThCQTQgZXhhY3QgLyBwcmVmaXggXHU0RTI0XHU3OUNEXHU1MzM5XHU5MTREXHVGRjBDXHU0RTE0XHU1MjREXHU3RjAwXHU4REVGXHU1Rjg0XHU0RTBEXHU4MEZEXHU1RTI2XHU3RUQzXHU1QzNFXHU2NTlDXHU2NzYwXHVGRjBDXHJcbiAgICogXHU2MjQwXHU0RUU1XHU4RkQ5XHU5MUNDXHU2MzA5XHU2NUUwXHU2NTlDXHU2NzYwXHU1MjREXHU3RjAwXHU2Q0U4XHU1MThDXHVGRjBDXHU1MThEXHU4MUVBXHU1REYxXHU0RUNFIFVSTCBcdTVDM0VcdTZCQjVcdTUzRDZcdTRGMUFcdThCREQgaWRcdTMwMDJcclxuICAgKiBAcGFyYW0gYmFzZSBcdTc2RjhcdTVCRjkgcHJlZml4IFx1NzY4NFx1NTI0RFx1N0YwMFx1RkYwOFx1NEUwRFx1NUUyNlx1N0VEM1x1NUMzRVx1NjU5Q1x1Njc2MFx1RkYwOVx1RkYwQ1x1NEY4Qlx1NTk4MiAvYWNjZXNzXHUzMDAyXHJcbiAgICogQHBhcmFtIGhhbmRsZXIgXHU1OTA0XHU3NDA2XHU1MUZEXHU2NTcwXHVGRjBDXHU3QjJDXHU0RTAwXHU0RTJBXHU1M0MyXHU2NTcwXHU2NjJGXHU4OUUzXHU3ODAxXHU1NDBFXHU3Njg0XHU0RjFBXHU4QkREIGlkXHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gcm91dGVQcmVmaXgoYmFzZTogc3RyaW5nLCBoYW5kbGVyOiAoY2hhdElkOiBzdHJpbmcsIHJlcTogSHR0cFJlcXVlc3QpID0+IHVua25vd24gfCBQcm9taXNlPHVua25vd24+KTogdm9pZCB7XHJcbiAgICBjb25zdCBmdWxsID0gcHJlZml4ICsgYmFzZVxyXG4gICAgZWZmZWN0KFxyXG4gICAgICAoKSA9PlxyXG4gICAgICAgIHdlYlNlcnZlci5yZWdpc3Rlcih7XHJcbiAgICAgICAgICBraW5kOiAncHJlZml4JyxcclxuICAgICAgICAgIHBhdGg6IGZ1bGwsXHJcbiAgICAgICAgICBoYW5kbGVyOiAocmVxLCByZXMpID0+IHtcclxuICAgICAgICAgICAgdm9pZCBhbnN3ZXIocmVzLCAoKSA9PiB7XHJcbiAgICAgICAgICAgICAgY29uc3QgY2hhdElkID0gY2hhdElkRnJvbShyZXEsIGAke2Z1bGx9L2ApXHJcbiAgICAgICAgICAgICAgaWYgKGNoYXRJZCA9PT0gbnVsbCkgcmV0dXJuIHsgb2s6IGZhbHNlLCBtZXNzYWdlOiAnXHU3RjNBXHU1QzExXHU0RjFBXHU4QkREIGlkJyB9XHJcbiAgICAgICAgICAgICAgcmV0dXJuIGhhbmRsZXIoY2hhdElkLCByZXEpXHJcbiAgICAgICAgICAgIH0pXHJcbiAgICAgICAgICB9LFxyXG4gICAgICAgIH0pLFxyXG4gICAgICBgbHVtYTogXHU4REVGXHU3NTMxICR7YmFzZX0vOmNoYXRJZGAsXHJcbiAgICApXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTRFQ0UgVVJMIFx1OTFDQ1x1NTNENlx1NTFGQVx1NTI0RFx1N0YwMFx1NTQwRVx1OTc2Mlx1NzY4NFx1NEYxQVx1OEJERCBpZCBcdTVFNzZcdTg5RTNcdTc4MDFcdTMwMDJcclxuICAgKiBAcGFyYW0gcmVxIFx1OEJGN1x1NkM0Mlx1NUJGOVx1OEM2MVx1MzAwMlxyXG4gICAqIEBwYXJhbSBiYXNlIFx1NUI4Q1x1NjU3NFx1NTI0RFx1N0YwMFx1RkYwOFx1NTQyQlx1N0VEM1x1NUMzRVx1NjU5Q1x1Njc2MFx1RkYwOVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NEYxQVx1OEJERCBpZFx1RkYxQlx1OERFRlx1NUY4NFx1NEUwRFx1NTMzOVx1OTE0RFx1NjIxNlx1NUMzRVx1NkJCNVx1NEUzQVx1N0E3QVx1NjVGNlx1OEZENFx1NTZERSBudWxsXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gY2hhdElkRnJvbShyZXE6IEh0dHBSZXF1ZXN0LCBiYXNlOiBzdHJpbmcpOiBzdHJpbmcgfCBudWxsIHtcclxuICAgIGNvbnN0IHBhdGggPSAocmVxLnVybCA/PyAnLycpLnNwbGl0KCc/JylbMF0gPz8gJydcclxuICAgIGlmICghcGF0aC5zdGFydHNXaXRoKGJhc2UpKSByZXR1cm4gbnVsbFxyXG4gICAgY29uc3QgcmVzdCA9IHBhdGguc2xpY2UoYmFzZS5sZW5ndGgpXHJcbiAgICBpZiAocmVzdCA9PT0gJycpIHJldHVybiBudWxsXHJcbiAgICB0cnkge1xyXG4gICAgICByZXR1cm4gZGVjb2RlVVJJQ29tcG9uZW50KHJlc3QpXHJcbiAgICB9IGNhdGNoIHtcclxuICAgICAgcmV0dXJuIHJlc3RcclxuICAgIH1cclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NEVDRVx1OEJGN1x1NkM0Mlx1NEY1M1x1OTFDQ1x1NTNENlx1OEJGQlx1NTE5OVx1NUYwMFx1NTE3M1x1RkYxQlx1OTc1RVx1NUUwM1x1NUMxNFx1NTAzQ1x1NEUwMFx1NUY4Qlx1NUZGRFx1NzU2NVx1MzAwMlxyXG4gICAqIEBwYXJhbSBib2R5IFx1ODlFM1x1Njc5MFx1NTQwRVx1NzY4NFx1OEJGN1x1NkM0Mlx1NEY1M1x1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NTNFQVx1NTQyQlx1NTQwOFx1NkNENVx1NUI1N1x1NkJCNVx1NzY4NFx1ODg2NVx1NEUwMVx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIGFjY2Vzc1BhdGNoKGJvZHk6IHVua25vd24pOiB7IHJlYWQ/OiBib29sZWFuOyB3cml0ZT86IGJvb2xlYW4gfSB7XHJcbiAgICBjb25zdCBzcmMgPSBib2R5ICYmIHR5cGVvZiBib2R5ID09PSAnb2JqZWN0JyA/IChib2R5IGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+KSA6IHt9XHJcbiAgICBjb25zdCBwYXRjaDogeyByZWFkPzogYm9vbGVhbjsgd3JpdGU/OiBib29sZWFuIH0gPSB7fVxyXG4gICAgaWYgKHR5cGVvZiBzcmMucmVhZCA9PT0gJ2Jvb2xlYW4nKSBwYXRjaC5yZWFkID0gc3JjLnJlYWRcclxuICAgIGlmICh0eXBlb2Ygc3JjLndyaXRlID09PSAnYm9vbGVhbicpIHBhdGNoLndyaXRlID0gc3JjLndyaXRlXHJcbiAgICByZXR1cm4gcGF0Y2hcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NEVDRVx1NjdFNVx1OEJFMlx1NEUzMlx1OTFDQ1x1NTNENlx1NEUwMFx1NEUyQVx1NTNDMlx1NjU3MFx1RkYwOFx1NTNENlx1NEUwRFx1NTIzMFx1OEZENFx1NTZERVx1N0E3QVx1NEUzMlx1RkYwOVx1MzAwMlxyXG4gICAqIEBwYXJhbSByZXEgXHU4QkY3XHU2QzQyXHU1QkY5XHU4QzYxXHUzMDAyXHJcbiAgICogQHBhcmFtIG5hbWUgXHU1M0MyXHU2NTcwXHU1NDBEXHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU1M0MyXHU2NTcwXHU1MDNDXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gcXVlcnlWYWx1ZShyZXE6IEh0dHBSZXF1ZXN0LCBuYW1lOiBzdHJpbmcpOiBzdHJpbmcge1xyXG4gICAgdHJ5IHtcclxuICAgICAgcmV0dXJuIG5ldyBVUkwocmVxLnVybCA/PyAnLycsICdodHRwOi8veCcpLnNlYXJjaFBhcmFtcy5nZXQobmFtZSkgPz8gJydcclxuICAgIH0gY2F0Y2gge1xyXG4gICAgICByZXR1cm4gJydcclxuICAgIH1cclxuICB9XHJcblxyXG4gIHJvdXRlKCcvc3RhdHVzJywgKCkgPT4gY29udHJvbC5zdGF0dXMoKSlcclxuXHJcbiAgcm91dGUoJy9jb25maWcnLCBhc3luYyAocmVxKSA9PiB7XHJcbiAgICAvLyBHRVQgXHU4QkZCXHU5MTREXHU3RjZFXHVGRjBDUE9TVCBcdTVCNThcdTkxNERcdTdGNkVcdUZGMDhcdTU0MkIgdG9rZW5cdUZGMENcdTY3MkNcdTY3M0FcdTk3NjJcdTY3N0ZcdTgxRUFcdTVERjFcdTc1MjhcdUZGMDlcclxuICAgIGlmIChyZXEubWV0aG9kICE9PSAnUE9TVCcpIHJldHVybiBjb250cm9sLmNvbmZpZygpXHJcbiAgICByZXR1cm4gY29udHJvbC5zYXZlKGF3YWl0IHJlYWRCb2R5KHJlcSkpXHJcbiAgfSlcclxuXHJcbiAgcm91dGUoJy9sb2dzJywgKHJlcSkgPT4gY29udHJvbC5sb2dzKGxvZ0xpbWl0KHJlcSkpKVxyXG5cclxuICAvLyBcdThDMDNcdThCRDVcdTc1MjhcdUZGMUFcdTZFMDVcdTdBN0FcdTkxNERcdTdGNkVcdTMwMDFcdTY1RTVcdTVGRDdcdTU0OENcdTRGMUFcdThCRERcdTdGMTNcdTVCNThcdTMwMDJcdTUzRUFcdTYzQTVcdTUzRDcgUE9TVFx1RkYwQ1x1OTA3Rlx1NTE0RFx1OEJFRlx1ODlFNlxyXG4gIHJvdXRlKCcvcmVzZXQnLCAocmVxKSA9PiAocmVxLm1ldGhvZCA9PT0gJ1BPU1QnID8gY29udHJvbC5yZXNldCgpIDogeyBvazogZmFsc2UsIG1lc3NhZ2U6ICdcdThCRjdcdTc1MjggUE9TVCBcdTZFMDVcdTdBN0FcdTYzRDJcdTRFRjZcdTY1NzBcdTYzNkUnIH0pKVxyXG5cclxuICAvLyBcdTUzRUFcdTYzQTVcdTUzRDcgUE9TVFx1RkYxQVx1OTA3Rlx1NTE0RCBHRVQgXHU5ODg0XHU1M0Q2IC8gXHU2NjZFXHU5MDFBXHU5NEZFXHU2M0E1XHU4QkVGXHU4OUU2XHVGRjBDXHU5ODdBXHU2MjRCXHU2NTM2XHU3QTg0XHU4REU4XHU3QUQ5XHU4OUU2XHU1M0QxXHU5NzYyXHJcbiAgcm91dGUoJy9sb2dzL29wZW4nLCAocmVxKSA9PlxyXG4gICAgcmVxLm1ldGhvZCA9PT0gJ1BPU1QnID8gY29udHJvbC5vcGVuTG9nc0RpcigpIDogeyBvazogZmFsc2UsIG1lc3NhZ2U6ICdcdThCRjdcdTc1MjggUE9TVCBcdTYyNTNcdTVGMDBcdTY1RTVcdTVGRDdcdTY1ODdcdTRFRjZcdTU5MzknIH0sXHJcbiAgKVxyXG5cclxuICByb3V0ZSgnL3Nub3dsdW1hL2NoZWNrJywgKHJlcSkgPT4ge1xyXG4gICAgbGV0IGRpciA9ICcnXHJcbiAgICB0cnkge1xyXG4gICAgICBkaXIgPSBuZXcgVVJMKHJlcS51cmwgPz8gJy8nLCAnaHR0cDovL3gnKS5zZWFyY2hQYXJhbXMuZ2V0KCdkaXInKSA/PyAnJ1xyXG4gICAgfSBjYXRjaCB7XHJcbiAgICAgIC8vIFVSTCBcdTRFMERcdTU0MDhcdTZDRDVcdTVDMzFcdTYzMDlcdTdBN0FcdTc2RUVcdTVGNTVcdTY4QzBcdTY3RTVcdUZGMDhcdThGRDRcdTU2REVcdTMwMENcdThGRDhcdTZDQTFcdTU4NkJcdTMwMERcdUZGMDlcclxuICAgIH1cclxuICAgIHJldHVybiBjb250cm9sLmNoZWNrRGlyKGRpcilcclxuICB9KVxyXG5cclxuICByb3V0ZSgnL3Nub3dsdW1hL3N0YXJ0JywgYXN5bmMgKCkgPT4ge1xyXG4gICAgY29uc3QgcmVzdWx0ID0gYXdhaXQgY29udHJvbC5zbm93bHVtYVN0YXJ0KClcclxuICAgIC8vIFx1N0Y1MVx1NTE3M1x1NTIxQVx1OEQ3N1x1Njc2NVx1RkYxQVx1NjI4QSBEU0ggXHU1MTczXHU5NUVEXHU2NzFGXHU5NUY0XHU3Njg0XHU2RDg4XHU2MDZGXHU4ODY1XHU0RTAwXHU2QjIxXHVGRjA4XHU1OTMxXHU4RDI1XHU0RTBEXHU4OTgxXHU3RDI3XHVGRjBDXHU0RTBCXHU2QjIxXHU1NDJGXHU1MkE4IC8gXHU5MUNEXHU4RkRFXHU0RjFBXHU1MThEXHU4QkQ1XHVGRjA5XHUzMDAyXHJcbiAgICAvLyBcdTUzRUFcdTUxNUNcdTVFOTVcdTMwMENcdTZDQTFcdTkxNEQgV1MgXHU1NzMwXHU1NzQwXHUzMDBEXHU3Njg0XHU1NzNBXHU2NjZGXHVGRjFCXHU5MTREXHU0RTg2IFdTIFx1NUMzMVx1N0I0OVx1NzY3Qlx1NUY1NVx1NTNGN1x1NjgzOFx1NUJGOVx1OTAxQVx1OEZDN1x1NzY4NCBvblJlYWR5XHUyMDE0XHUyMDE0XHJcbiAgICAvLyBcdThGREVcdTc2ODRcdTRFMERcdTY2MkZcdTUyQTlcdTYyNEJcdTgxRUFcdTVERjFcdTc2ODRcdTUzRjdcdTY1RjZcdTdFRERcdTRFMERcdTYyQzlcdTUzODZcdTUzRjJcdUZGMDhcdTg4NENcdTRFM0FcdTg4NjggUy0wMVx1RkYwOVxyXG4gICAgaWYgKHJlc3VsdC5vayAmJiBjb250cm9sLmVuZHBvaW50KCkud3NVcmwgPT09ICcnKSBydW50aW1lLnN0YXJ0KClcclxuICAgIHJldHVybiByZXN1bHRcclxuICB9KVxyXG5cclxuICByb3V0ZSgnL3Nub3dsdW1hL2F0dGFjaCcsIGFzeW5jIChyZXEpID0+IGNvbnRyb2wuc25vd2x1bWFBdHRhY2gocGlkT2YoYXdhaXQgcmVhZEJvZHkocmVxKSkpKVxyXG4gIHJvdXRlKCcvc25vd2x1bWEvdW5sb2FkJywgYXN5bmMgKHJlcSkgPT4gY29udHJvbC5zbm93bHVtYVVubG9hZChwaWRPZihhd2FpdCByZWFkQm9keShyZXEpKSkpXHJcblxyXG4gIHJvdXRlKCcvc25vd2x1bWEvcHJvY2Vzc2VzJywgKCkgPT4gY29udHJvbC5zbm93bHVtYVByb2Nlc3NlcygpKVxyXG5cclxuICByb3V0ZSgnL3Nub3dsdW1hL3Rlc3Qtc2VuZCcsICgpID0+IGNvbnRyb2wuc25vd2x1bWFUZXN0U2VuZCgpKVxyXG5cclxuICByb3V0ZSgnL3Nub3dsdW1hL3Jlc2V0LXBhc3N3b3JkJywgKCkgPT4gY29udHJvbC5zbm93bHVtYVJlc2V0UGFzc3dvcmQoKSlcclxuXHJcbiAgcm91dGUoJy9zbm93bHVtYS9wYXNzd29yZCcsICgpID0+IGNvbnRyb2wuc25vd2x1bWFQYXNzd29yZCgpKVxyXG5cclxuICAvLyAtLS0tLS0tLS0tIFx1NjExRlx1NzdFNVx1NUM0Mlx1RkYxQVx1NEYxQVx1OEJERFx1Njc0M1x1OTY1MCAvIFx1NTZERVx1ODg2NVx1OEZEQlx1NUVBNiAvIFx1N0YzQVx1NTNFMyAvIFx1NjMwOVx1NEYxQVx1OEJERFx1NkUwNVx1OTY2NCAtLS0tLS0tLS0tXHJcblxyXG4gIHJvdXRlKCcvYWNjZXNzJywgKCkgPT4gKHsgb2s6IHRydWUsIG93bmVyOiBydW50aW1lLmFjY2Vzcy5vd25lckNoYXRJZCgpLCBjaGF0czogcnVudGltZS5hY2Nlc3MubGlzdCgpIH0pKVxyXG5cclxuICByb3V0ZSgnL2JhY2tmaWxsJywgKCkgPT4gKHsgb2s6IHRydWUsIC4uLnJ1bnRpbWUuYmFja2ZpbGxTdGF0ZSgpIH0pKVxyXG5cclxuICByb3V0ZSgnL2dhcHMnLCAocmVxKSA9PiB7XHJcbiAgICBjb25zdCBjaGF0SWQgPSBxdWVyeVZhbHVlKHJlcSwgJ2NoYXRJZCcpXHJcbiAgICByZXR1cm4geyBvazogdHJ1ZSwgZ2FwczogcnVudGltZS5nYXBzLmxpc3QoY2hhdElkID09PSAnJyA/IHVuZGVmaW5lZCA6IGNoYXRJZCkgfVxyXG4gIH0pXHJcblxyXG4gIHJvdXRlUHJlZml4KCcvYWNjZXNzJywgYXN5bmMgKGNoYXRJZCwgcmVxKSA9PiB7XHJcbiAgICBpZiAoKHJlcS5tZXRob2QgPz8gJ0dFVCcpLnRvVXBwZXJDYXNlKCkgIT09ICdQVVQnKSByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6ICdcdThCRjdcdTc1MjggUFVUIFx1NEZFRVx1NjUzOVx1NEYxQVx1OEJERFx1Njc0M1x1OTY1MCcgfVxyXG4gICAgcmV0dXJuIHsgb2s6IHRydWUsIC4uLnJ1bnRpbWUuc2V0QWNjZXNzKGNoYXRJZCwgYWNjZXNzUGF0Y2goYXdhaXQgcmVhZEJvZHkocmVxKSkpIH1cclxuICB9KVxyXG5cclxuICAvLyBHRVQgXHU4QkZCXHU2NzAwXHU4RkQxIE4gXHU2NzYxXHVGRjA4XHU1RjAwXHU1M0QxXHU4QzAzXHU4QkQ1XHU3NTI4XHVGRjA5XHVGRjFCREVMRVRFIFx1NkUwNVx1OTY2NFx1RkYwOFx1NTI0RFx1N0FFRlx1NEYxQVx1NTE0OFx1NTA1QVx1NEU4Q1x1NkIyMVx1Nzg2RVx1OEJBNFx1RkYwQ1x1NEY0Nlx1NTQwRVx1N0FFRlx1NEUwRFx1NEY5RFx1OEQ1Nlx1NUI4M1x1RkYxQVxyXG4gIC8vIFx1NzZGNFx1NjNBNVx1OEMwM1x1NEU1Rlx1NjI2N1x1ODg0Q1x1RkYwQ2F1ZGl0IFx1OTFDQ1x1NzE2N1x1NjgzN1x1NzU1OVx1NzVENVx1RkYwOVxyXG4gIHJvdXRlUHJlZml4KCcvZmVlZCcsIGFzeW5jIChjaGF0SWQsIHJlcSkgPT4ge1xyXG4gICAgY29uc3QgbWV0aG9kID0gKHJlcS5tZXRob2QgPz8gJ0dFVCcpLnRvVXBwZXJDYXNlKClcclxuICAgIGlmIChtZXRob2QgPT09ICdERUxFVEUnKSByZXR1cm4geyBvazogdHJ1ZSwgLi4uKGF3YWl0IHJ1bnRpbWUucmVtb3ZlQ2hhdChjaGF0SWQsICdhcGknKSkgfVxyXG4gICAgaWYgKG1ldGhvZCA9PT0gJ0dFVCcpIHJldHVybiB7IG9rOiB0cnVlLCBjaGF0SWQsIG1lc3NhZ2VzOiBydW50aW1lLmZlZWQucmVhZChjaGF0SWQsIHsgbGltaXQ6IG1lc3NhZ2VMaW1pdChyZXEpIH0pIH1cclxuICAgIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogJ1x1OEJGN1x1NzUyOCBHRVQgXHU4QkZCXHU1M0Q2IC8gREVMRVRFIFx1NkUwNVx1OTY2NFx1NEYxQVx1OEJERFx1NjU3MFx1NjM2RScgfVxyXG4gIH0pXHJcbn1cclxuIiwgIi8vIEx1bWEgXHUwMEI3IG1vY2stcXEgXHU3Njg0XHU0RTE2XHU3NTRDXHU1QjlBXHU0RTQ5XHU0RTBFXHU2RDg4XHU2MDZGXHU1MTg1XHU1QjU4XHU2MDAxXHVGRjA4aG9zdCBcdTRGQTdcdUZGMENcdTRFMERcdTg0M0RcdTc2RDhcdTMwMDFcdTkxQ0RcdTU0MkZcdTUzNzNcdTkxQ0RcdTdGNkVcdUZGMDlcdTMwMDJcbi8vXG4vLyBcdTc2RUVcdTc2ODRcdUZGMUFcdTU3MjhcdTk3NjJcdTY3N0ZcdTRFMEFcdTYzRDBcdTRGOUJcdTRFMDBcdTRFMkFcdTMwMENhZ2VudCBcdThDMDNcdThCRDVcdTMwMERcdTc1MjhcdTc2ODRcdTZBMjFcdTYyREYgUVFcdTIwMTRcdTIwMTRcdTRFMERcdThGREUgU25vd0x1bWFcdTMwMDFcdTRFMERcdTUxOTkgcXEtbXNnLXN0b3JlXHVGRjBDXG4vLyBcdTRGNDZcdTRFQTdcdTUxRkFcdTc2ODRcdTZEODhcdTYwNkZcdTVGNjJcdTcyQjZcdTRFMEVcdTc3MUZcdTVCOUUgZmVlZCBcdTVCOENcdTUxNjhcdTRFMDBcdTgxRjRcdUZGMDhGZWVkUmVjb3JkXHVGRjA5XHVGRjBDYWdlbnQtbG9vcCBcdTVDMDZcdTY3NjVcdTc2RjRcdTYzQTVcdTZEODhcdThEMzlcdTMwMDJcbi8vXG4vLyBcdTRFMTZcdTc1NENcdThCQkVcdTVCOUFcdUZGMDg1IFx1NEUyQVx1NEYxQVx1OEJERFx1RkYwQ1x1ODk4Nlx1NzZENlx1OERFRlx1NzUzMVx1NzdFOVx1OTYzNVx1NzY4NFx1NTE2OFx1OTBFOFx1OERFRlx1NUY4NFx1RkYwOVx1RkYxQVxuLy8gICAxLiBwcml2YXRlOjEwMDAwIFx1NEUzQlx1NEVCQVx1NzlDMVx1ODA0QSAgICAgICAgICAgIFx1MjAxNFx1MjAxNCBtYXN0ZXIgXHU1RkM1XHU1QjlBXHU1NTI0XHU5MTkyXHU4REVGXHU1Rjg0XG4vLyAgIDIuIHByaXZhdGU6MjAwMDEgXHU1NDBDXHU1QjY2QSBcdTc5QzFcdTgwNEEgICAgICAgICAgXHUyMDE0XHUyMDE0IFx1NEVENlx1NEVCQVx1NzlDMVx1ODA0QVxuLy8gICAzLiBwcml2YXRlOjIwMDAyIFx1NTQwQ1x1NEU4QkIgXHU3OUMxXHU4MDRBICAgICAgICAgIFx1MjAxNFx1MjAxNCBcdTRFRDZcdTRFQkFcdTc5QzFcdTgwNEFcbi8vICAgNC4gZ3JvdXA6MzAwMDEgXHU1OTI3XHU4MEE1XHU5QzdDXHU2RDRCXHU4QkQ1XHU3RkE0XHVGRjA4XHU0RTNCXHU0RUJBXHU1NzI4XHVGRjA5IFx1MjAxNFx1MjAxNCBcdTdGQTRcdTgwNEEgKyBtYXN0ZXIgXHU1NzI4XHU1NzNBXHVGRjA4XHU1NDBEXHU1QjU3XHU0RTBFIFMxIFx1NEY4Qlx1NUI1MFx1NEUwMFx1ODFGNFx1RkYwQ1x1NEUwRFx1NTQyQlx1MzAwQ1x1NkQ0Qlx1OEJENVx1N0ZBNFx1MzAwRFx1NTE2OFx1NTQwRFx1RkYwOVxuLy8gICA1LiBncm91cDozMDAwMiBcdTY0NzhcdTlDN0NcdTdGQTRcdUZGMDhcdTRFM0JcdTRFQkFcdTRFMERcdTU3MjhcdUZGMDkgICAgXHUyMDE0XHUyMDE0IFx1N0ZBNFx1ODA0QSArIG1hc3RlciBcdTRFMERcdTU3MjhcdTU3M0FcblxuaW1wb3J0IHR5cGUgeyBGZWVkUmVjb3JkIH0gZnJvbSAnLi4vcXEtbXNnLXN0b3JlL2luZGV4LmpzJ1xuXG4vKiogXHU0RTAwXHU0RTJBXHU1M0MyXHU0RTBFXHU4MDA1XHU3Njg0XHU4RDQ0XHU2NTk5XHUzMDAyICovXG5leHBvcnQgaW50ZXJmYWNlIEFjdG9yIHtcbiAgLyoqIFFRIFx1NTNGN1x1MzAwMiAqL1xuICB1aW46IHN0cmluZ1xuICAvKiogXHU2NjM1XHU3OUYwXHUzMDAyICovXG4gIG5pY2s6IHN0cmluZ1xufVxuXG4vKiogXHU0RTAwXHU0RTJBXHU0RjFBXHU4QkREXHU3Njg0XHU5NzU5XHU2MDAxXHU1QjlBXHU0RTQ5XHUzMDAyICovXG5leHBvcnQgaW50ZXJmYWNlIENoYXREZWYge1xuICAvKiogXHU0RjFBXHU4QkREIGlkXHVGRjFBJ2dyb3VwOjEyMycgfCAncHJpdmF0ZTo3ODknXHUzMDAyICovXG4gIGNoYXRJZDogc3RyaW5nXG4gIC8qKiBcdTRGMUFcdThCRERcdTdDN0JcdTU3OEJcdTMwMDIgKi9cbiAga2luZDogJ2dyb3VwJyB8ICdwcml2YXRlJ1xuICAvKiogXHU2NjNFXHU3OTNBXHU1NDBEXHVGRjFBXHU3RkE0XHU1NDBEIC8gXHU3OUMxXHU4MDRBXHU1QkY5XHU2NUI5XHU3Njg0XHU2NjM1XHU3OUYwXHUzMDAyICovXG4gIG5hbWU6IHN0cmluZ1xuICAvKiogXHU0RjFBXHU4QkREXHU5MUNDXHU3Njg0XHU0RUJBXHU3QzdCXHU1M0MyXHU0RTBFXHU4MDA1XHVGRjA4dWluIFx1NTIxN1x1ODg2OFx1RkYwOVx1RkYxQlx1NjczQVx1NTY2OFx1NEVCQVx1NEUwRFx1N0I5N1x1NTcyOFx1NTE4NVx1MzAwMlx1NzlDMVx1ODA0QSA9IFx1NUJGOVx1NjVCOVx1NEUwMFx1NEVCQVx1RkYwQ1x1N0ZBNFx1ODA0QSA9IFx1N0ZBNFx1NjIxMFx1NTQ1OFx1MzAwMiAqL1xuICBhY3RvcnM6IHN0cmluZ1tdXG59XG5cbi8qKiBcdTY3M0FcdTU2NjhcdTRFQkFcdTgxRUFcdTVERjFcdTMwMDIgKi9cbmV4cG9ydCBjb25zdCBCT1Q6IEFjdG9yID0geyB1aW46ICc4ODg4OCcsIG5pY2s6ICdMdW1hJyB9XG4vKiogbWFzdGVyXHVGRjFBXHU0RTNCXHU0RUJBXHU3OUMxXHU4MDRBXHU2MDUyXHU1M0VGXHU1M0QxXHVGRjBDXHU3RkE0XHU4MDRBXHU5MUNDXHU1M0VBXHU1NzI4IGFjdG9ycyBcdTU0MkJcdTRFRDZcdTY1RjZcdTU3MjhcdTU3M0FcdTMwMDIgKi9cbmV4cG9ydCBjb25zdCBNQVNURVI6IEFjdG9yID0geyB1aW46ICcxMDAwMCcsIG5pY2s6ICdcdTRFM0JcdTRFQkEnIH1cblxuLyoqIFx1NTE2OFx1OTBFOFx1NEVCQVx1N0M3Qlx1NTNDMlx1NEUwRVx1ODAwNVx1RkYxQVx1OTc2Mlx1Njc3Rlx1NEUwQVx1NTNFRlx1NjI2RVx1NkYxNFx1NzY4NFx1NTNEMVx1OTAwMVx1ODAwNVx1NUMzMVx1NEVDRVx1OEZEOVx1NEUyQVx1ODg2OFx1OTFDQ1x1Njc2NVx1MzAwMiAqL1xuZXhwb3J0IGNvbnN0IEFDVE9SUzogUmVjb3JkPHN0cmluZywgQWN0b3I+ID0ge1xuICBtYXN0ZXI6IE1BU1RFUixcbiAgdG9uZ3h1ZUE6IHsgdWluOiAnMjAwMDEnLCBuaWNrOiAnXHU1NDBDXHU1QjY2QScgfSxcbiAgdG9uZ3NoaUI6IHsgdWluOiAnMjAwMDInLCBuaWNrOiAnXHU1NDBDXHU0RThCQicgfSxcbiAgbHVyZW5DOiB7IHVpbjogJzMwMDAzJywgbmljazogJ1x1OERFRlx1NEVCQUMnIH0sXG59XG5cbi8qKiBcdTUxNjhcdTkwRThcdTRGMUFcdThCRERcdTVCOUFcdTRFNDlcdUZGMUFcdTk4N0FcdTVFOEZcdTVDMzFcdTY2MkZcdTk3NjJcdTY3N0ZcdTRFMEFcdTc2ODRcdTVDNTVcdTc5M0FcdTk4N0FcdTVFOEZcdTMwMDIgKi9cbmV4cG9ydCBjb25zdCBDSEFUUzogQ2hhdERlZltdID0gW1xuICB7IGNoYXRJZDogJ3ByaXZhdGU6MTAwMDAnLCBraW5kOiAncHJpdmF0ZScsIG5hbWU6ICdcdTRFM0JcdTRFQkFcdTc5QzFcdTgwNEEnLCBhY3RvcnM6IFsnMTAwMDAnXSB9LFxuICB7IGNoYXRJZDogJ3ByaXZhdGU6MjAwMDEnLCBraW5kOiAncHJpdmF0ZScsIG5hbWU6ICdcdTU0MENcdTVCNjZBXHU3OUMxXHU4MDRBJywgYWN0b3JzOiBbJzIwMDAxJ10gfSxcbiAgeyBjaGF0SWQ6ICdwcml2YXRlOjIwMDAyJywga2luZDogJ3ByaXZhdGUnLCBuYW1lOiAnXHU1NDBDXHU0RThCQlx1NzlDMVx1ODA0QScsIGFjdG9yczogWycyMDAwMiddIH0sXG4gIHsgY2hhdElkOiAnZ3JvdXA6MzAwMDEnLCBraW5kOiAnZ3JvdXAnLCBuYW1lOiAnXHU1OTI3XHU4MEE1XHU5QzdDXHU2RDRCXHU4QkQ1XHU3RkE0JywgYWN0b3JzOiBbJzEwMDAwJywgJzIwMDAxJywgJzIwMDAyJ10gfSxcbiAgeyBjaGF0SWQ6ICdncm91cDozMDAwMicsIGtpbmQ6ICdncm91cCcsIG5hbWU6ICdcdTY0NzhcdTlDN0NcdTdGQTRcdUZGMDhcdTRFM0JcdTRFQkFcdTRFMERcdTU3MjhcdUZGMDknLCBhY3RvcnM6IFsnMjAwMDEnLCAnMzAwMDMnXSB9LFxuXVxuXG4vKipcbiAqIFx1NjMwOSB1aW4gXHU2MjdFXHU1M0MyXHU0RTBFXHU4MDA1XHU4RDQ0XHU2NTk5XHUzMDAyXG4gKiBAcGFyYW0gdWluIFFRIFx1NTNGN1x1MzAwMlxuICogQHJldHVybnMgXHU1M0MyXHU0RTBFXHU4MDA1XHVGRjFCXHU0RTBEXHU1NzI4XHU0RTE2XHU3NTRDXHU5MUNDXHVGRjA4XHU1NDJCXHU2NzNBXHU1NjY4XHU0RUJBXHVGRjA5XHU4RkQ0XHU1NkRFIG51bGxcdTMwMDJcbiAqL1xuZXhwb3J0IGZ1bmN0aW9uIGFjdG9yQnlVaW4odWluOiBzdHJpbmcpOiBBY3RvciB8IG51bGwge1xuICBpZiAodWluID09PSBCT1QudWluKSByZXR1cm4gQk9UXG4gIGZvciAoY29uc3QgYWN0b3Igb2YgT2JqZWN0LnZhbHVlcyhBQ1RPUlMpKSB7XG4gICAgaWYgKGFjdG9yLnVpbiA9PT0gdWluKSByZXR1cm4gYWN0b3JcbiAgfVxuICByZXR1cm4gbnVsbFxufVxuXG4vKipcbiAqIFx1NjMwOVx1NEYxQVx1OEJERCBpZCBcdTYyN0VcdTRGMUFcdThCRERcdTVCOUFcdTRFNDlcdTMwMDJcbiAqIEBwYXJhbSBjaGF0SWQgXHU0RjFBXHU4QkREIGlkXHUzMDAyXG4gKiBAcmV0dXJucyBcdTRGMUFcdThCRERcdTVCOUFcdTRFNDlcdUZGMUJcdTRFMERcdTVCNThcdTU3MjhcdThGRDRcdTU2REUgbnVsbFx1MzAwMlxuICovXG5leHBvcnQgZnVuY3Rpb24gY2hhdEJ5SWQoY2hhdElkOiBzdHJpbmcpOiBDaGF0RGVmIHwgbnVsbCB7XG4gIHJldHVybiBDSEFUUy5maW5kKChjaGF0KSA9PiBjaGF0LmNoYXRJZCA9PT0gY2hhdElkKSA/PyBudWxsXG59XG5cbi8qKlxuICogXHU2N0QwXHU0RTJBIHVpbiBcdTY2MkZcdTRFMERcdTY2MkZcdThGRDlcdTRFMkFcdTRGMUFcdThCRERcdTc2ODRcdTU0MDhcdTZDRDVcdTUzRDFcdTkwMDFcdTgwMDVcdUZGMDhcdTdGQTRcdTYyMTBcdTU0NTggLyBcdTc5QzFcdTgwNEFcdTVCRjlcdTY1QjkgLyBcdTY3M0FcdTU2NjhcdTRFQkFcdUZGMDlcdTMwMDJcbiAqIEBwYXJhbSBjaGF0IFx1NEYxQVx1OEJERFx1NUI5QVx1NEU0OVx1MzAwMlxuICogQHBhcmFtIHVpbiBcdTUzRDFcdTkwMDFcdTgwMDUgUVEgXHU1M0Y3XHUzMDAyXG4gKiBAcmV0dXJucyBcdTY2MkZcdTU0MjZcdTU0MDhcdTZDRDVcdTMwMDJcbiAqL1xuZXhwb3J0IGZ1bmN0aW9uIGNhblNlbmQoY2hhdDogQ2hhdERlZiwgdWluOiBzdHJpbmcpOiBib29sZWFuIHtcbiAgcmV0dXJuIHVpbiA9PT0gQk9ULnVpbiB8fCBjaGF0LmFjdG9ycy5pbmNsdWRlcyh1aW4pXG59XG5cbi8qKiBcdTZEODhcdTYwNkZcdTUxODVcdTVCNThcdTYwMDFcdUZGMUFhcHBlbmQgLyByZWFkIC8gcmVzZXRcdUZGMENcdTUxNjhcdTkwRThcdTU0MENcdTZCNjVcdTMwMDFcdTY1RTAgSU9cdTMwMDIgKi9cbmV4cG9ydCBpbnRlcmZhY2UgTW9ja1N0YXRlIHtcbiAgLyoqIFx1NUY4MFx1NjdEMFx1NEYxQVx1OEJERFx1OEZGRFx1NTJBMFx1NEUwMFx1Njc2MVx1NkQ4OFx1NjA2Rlx1RkYxQlx1NEYxQVx1OEJERFx1NjIxNlx1NTNEMVx1OTAwMVx1ODAwNVx1NEUwRFx1NTQwOFx1NkNENVx1NjVGNlx1OEZENFx1NTZERSBudWxsXHUzMDAyICovXG4gIGFwcGVuZChjaGF0SWQ6IHN0cmluZywgdWluOiBzdHJpbmcsIHRleHQ6IHN0cmluZyk6IEZlZWRSZWNvcmQgfCBudWxsXG4gIC8qKiBcdThCRkJcdTY3RDBcdTRGMUFcdThCRERcdTY3MDBcdThGRDFcdTc2ODRcdTZEODhcdTYwNkZcdUZGMDhcdTYzMDlcdTY1RjZcdTk1RjRcdTUzNDdcdTVFOEZcdThGRDRcdTU2REVcdTY3MDBcdTU0MEUgbGltaXQgXHU2NzYxXHVGRjA5XHVGRjFCXHU0RjFBXHU4QkREXHU0RTBEXHU1QjU4XHU1NzI4XHU4RkQ0XHU1NkRFIG51bGxcdTMwMDIgKi9cbiAgcmVhZChjaGF0SWQ6IHN0cmluZywgbGltaXQ/OiBudW1iZXIpOiBGZWVkUmVjb3JkW10gfCBudWxsXG4gIC8qKiBcdTZFMDVcdTdBN0FcdTUxNjhcdTkwRThcdTZEODhcdTYwNkZcdUZGMDhcdTkxQ0RcdTdGNkVcdTRFMTZcdTc1NENcdTc1MjhcdUZGMDlcdTMwMDIgKi9cbiAgcmVzZXQoKTogdm9pZFxufVxuXG4vKipcbiAqIFx1NUVGQVx1NEUwMFx1NEUyQVx1NkQ4OFx1NjA2Rlx1NTE4NVx1NUI1OFx1NjAwMVx1MzAwMlxuICogQHBhcmFtIG5vdyBcdTUzRDZcdTVGNTNcdTUyNERcdTY1RjZcdTUyM0JcdUZGMDhtc1x1RkYwOVx1RkYxQlx1NkQ0Qlx1OEJENVx1NkNFOFx1NTE2NVx1NTA0N1x1NjVGNlx1OTQ5Rlx1NzUyOFx1RkYwQ1x1OUVEOFx1OEJBNCBEYXRlLm5vd1x1MzAwMlxuICogQHJldHVybnMgXHU1MTg1XHU1QjU4XHU2MDAxXHU1QkY5XHU4QzYxXHUzMDAyXG4gKi9cbmV4cG9ydCBmdW5jdGlvbiBjcmVhdGVNb2NrU3RhdGUobm93OiAoKSA9PiBudW1iZXIgPSBEYXRlLm5vdyk6IE1vY2tTdGF0ZSB7XG4gIC8qKiBcdTZCQ0ZcdTRGMUFcdThCRERcdTc2ODRcdTZEODhcdTYwNkZcdTUyMTdcdTg4NjhcdUZGMUJrZXkgXHU2NjJGIGNoYXRJZFx1MzAwMiAqL1xuICBjb25zdCBtZXNzYWdlcyA9IG5ldyBNYXA8c3RyaW5nLCBGZWVkUmVjb3JkW10+KClcbiAgLyoqIFx1NTE2OFx1NUM0MFx1OTAxMlx1NTg5RVx1NzY4NFx1NkQ4OFx1NjA2Rlx1NUU4Rlx1NTNGN1x1RkYwQ21pZCBcdTRFMEUgc2VxIFx1OTBGRFx1NEVDRVx1NUI4M1x1Njc2NVx1MzAwMiAqL1xuICBsZXQgY291bnRlciA9IDBcblxuICAvKipcbiAgICogXHU3ODZFXHU0RkREXHU2N0QwXHU0RjFBXHU4QkREXHU3Njg0XHU2RDg4XHU2MDZGXHU1MjE3XHU4ODY4XHU1QjU4XHU1NzI4XHUzMDAyXG4gICAqIEBwYXJhbSBjaGF0SWQgXHU0RjFBXHU4QkREIGlkXHUzMDAyXG4gICAqIEByZXR1cm5zIFx1NkQ4OFx1NjA2Rlx1NTIxN1x1ODg2OFx1RkYxQlx1NEYxQVx1OEJERFx1NEUwRFx1NUI1OFx1NTcyOFx1OEZENFx1NTZERSBudWxsXHUzMDAyXG4gICAqL1xuICBmdW5jdGlvbiBidWNrZXRPZihjaGF0SWQ6IHN0cmluZyk6IEZlZWRSZWNvcmRbXSB8IG51bGwge1xuICAgIGNvbnN0IGNoYXQgPSBjaGF0QnlJZChjaGF0SWQpXG4gICAgaWYgKCFjaGF0KSByZXR1cm4gbnVsbFxuICAgIGxldCBidWNrZXQgPSBtZXNzYWdlcy5nZXQoY2hhdElkKVxuICAgIGlmICghYnVja2V0KSB7XG4gICAgICBidWNrZXQgPSBbXVxuICAgICAgbWVzc2FnZXMuc2V0KGNoYXRJZCwgYnVja2V0KVxuICAgIH1cbiAgICByZXR1cm4gYnVja2V0XG4gIH1cblxuICByZXR1cm4ge1xuICAgIGFwcGVuZChjaGF0SWQsIHVpbiwgdGV4dCkge1xuICAgICAgY29uc3QgY2hhdCA9IGNoYXRCeUlkKGNoYXRJZClcbiAgICAgIGlmICghY2hhdCB8fCAhY2FuU2VuZChjaGF0LCB1aW4pKSByZXR1cm4gbnVsbFxuICAgICAgY29uc3QgYWN0b3IgPSBhY3RvckJ5VWluKHVpbilcbiAgICAgIGlmICghYWN0b3IpIHJldHVybiBudWxsXG4gICAgICBjb3VudGVyICs9IDFcbiAgICAgIGNvbnN0IHJlYzogRmVlZFJlY29yZCA9IHtcbiAgICAgICAgdjogMSxcbiAgICAgICAgY2hhdElkLFxuICAgICAgICBraW5kOiBjaGF0LmtpbmQsXG4gICAgICAgIG1pZDogYG1vY2stJHtjb3VudGVyfWAsXG4gICAgICAgIHNlcTogY291bnRlcixcbiAgICAgICAgYXQ6IG5vdygpLFxuICAgICAgICB1aWQ6IGFjdG9yLnVpbixcbiAgICAgICAgbmljazogYWN0b3IubmljayxcbiAgICAgICAgcm9sZTogY2hhdC5raW5kID09PSAnZ3JvdXAnID8gJ21lbWJlcicgOiAnJyxcbiAgICAgICAgdGV4dCxcbiAgICAgICAgc2VnczogdGV4dCA9PT0gJycgPyBbXSA6IFsndGV4dCddLFxuICAgICAgICAvLyBcdTRFMEVcdTc3MUZcdTVCOUVcdTdGNTFcdTUxNzNcdTc2ODRcdTVGNTJcdTRFMDBcdTUzMTZcdTUzRTNcdTVGODRcdTVCRjlcdTlGNTBcdUZGMUFcdTZEODhcdTYwNkZcdTRFRTUgQFx1NjczQVx1NTY2OFx1NEVCQSBcdTVGMDBcdTU5MzRcdTYyNERcdTdCOTcgQCBcdTRFODZcdTY3M0FcdTU2NjhcdTRFQkFcbiAgICAgICAgYXRCb3Q6IC9eXFxzKkBMdW1hXFxiLy50ZXN0KHRleHQpLFxuICAgICAgICByZXBseVRvOiBudWxsLFxuICAgICAgICByZWNhbGxlZDogZmFsc2UsXG4gICAgICAgIHNyYzogJ2xpdmUnLFxuICAgICAgICBiZjogbnVsbCxcbiAgICAgIH1cbiAgICAgIGNvbnN0IGJ1Y2tldCA9IGJ1Y2tldE9mKGNoYXRJZClcbiAgICAgIGlmICghYnVja2V0KSByZXR1cm4gbnVsbFxuICAgICAgYnVja2V0LnB1c2gocmVjKVxuICAgICAgcmV0dXJuIHJlY1xuICAgIH0sXG4gICAgcmVhZChjaGF0SWQsIGxpbWl0ID0gMjAwKSB7XG4gICAgICBjb25zdCBidWNrZXQgPSBtZXNzYWdlcy5nZXQoY2hhdElkKVxuICAgICAgaWYgKGJ1Y2tldCA9PT0gdW5kZWZpbmVkKSByZXR1cm4gY2hhdEJ5SWQoY2hhdElkKSA/IFtdIDogbnVsbFxuICAgICAgcmV0dXJuIGxpbWl0ID49IGJ1Y2tldC5sZW5ndGggPyBbLi4uYnVja2V0XSA6IGJ1Y2tldC5zbGljZShidWNrZXQubGVuZ3RoIC0gbGltaXQpXG4gICAgfSxcbiAgICByZXNldCgpIHtcbiAgICAgIG1lc3NhZ2VzLmNsZWFyKClcbiAgICB9LFxuICB9XG59XG4iLCAiLy8gTHVtYSBcdTAwQjcgbW9jay1xcSBcdTc2ODQgSFRUUCBcdTVDNDJcdUZGMUFcdTYyOEEgL2x1bWEvYXBpL21vY2svKiBcdTYzMDJcdTUyMzBcdTVCQkZcdTRFM0Igd2ViU2VydmVyIFx1NEUwQVx1MzAwMlxuLy9cbi8vIFx1NTNFQVx1NTA1QVx1MzAwQ0hUVFAgXHU4QkVEXHU0RTQ5XHUzMDBEXHUyMDE0XHUyMDE0XHU4QkZCXHU4QkY3XHU2QzQyXHU0RjUzXHUzMDAxXHU2MkZDIEpTT04gXHU1NENEXHU1RTk0XHUzMDAxXHU1MzA1XHU1RjAyXHU1RTM4XHVGRjFCXHU0RTFBXHU1MkExXHU5MEZEXHU1NzI4IE1vY2tRUSBcdTRFMEFcdTMwMDJcbi8vIFx1OTc2Mlx1Njc3Rlx1MzAwQ2FnZW50IFx1OEMwM1x1OEJENVx1MzAwRFx1OTg3NVx1NTNFQVx1OEJBNFx1OEZEOVx1OTFDQ1x1NzY4NFx1NTZEQlx1NEUyQVx1NjNBNVx1NTNFM1x1RkYxQVxuLy8gICBHRVQgIC9tb2NrL2NoYXRzICAgICAgICBcdTRGMUFcdThCRERcdTUyMTdcdTg4NjhcdUZGMDhcdTU0MkJcdTUzRUZcdTYyNkVcdTZGMTRcdTc2ODRcdTUzRDFcdTkwMDFcdTgwMDVcdTRFMEVcdTY3MDBcdThGRDFcdTRFMDBcdTY3NjFcdTZEODhcdTYwNkZcdUZGMDlcbi8vICAgR0VUICAvbW9jay9mZWVkLzpjaGF0SWQgXHU2N0QwXHU0RTJBXHU0RjFBXHU4QkREXHU2NzAwXHU4RkQxXHU3Njg0XHU2RDg4XHU2MDZGXG4vLyAgIFBPU1QgL21vY2svc2VuZCAgICAgICAgIFx1NEVFNVx1NjdEMFx1NEUyQVx1NEVCQVx1N0M3Qlx1OEVBQlx1NEVGRFx1NTNEMVx1NkQ4OFx1NjA2Rlx1RkYwOGFnZW50IFx1NjNBNVx1NTE2NVx1NzBCOVx1RkYxQVx1ODQzRFx1NUU5M1x1NTQwRVx1NEYxQVx1NTZERVx1OEMwMyBhZ2VudFx1RkYwOVxuLy8gICBQT1NUIC9tb2NrL3Jlc2V0ICAgICAgICBcdTZFMDVcdTdBN0FcdTUxNjhcdTkwRThcdTZEODhcdTYwNkZcblxuaW1wb3J0IHR5cGUgeyBEaXNwb3NhYmxlLCBIdHRwUmVxdWVzdCwgSHR0cFJlc3BvbnNlLCBXZWJTZXJ2ZXJTZXJ2aWNlIH0gZnJvbSAnLi4vdHlwZXMvaG9zdC1jb250ZXh0LmpzJ1xuaW1wb3J0IHsgcmVkYWN0IH0gZnJvbSAnLi4vY29yZS9yZWRhY3QuanMnXG5pbXBvcnQgdHlwZSB7IE1vY2tRUSB9IGZyb20gJy4vaW5kZXguanMnXG5cbi8qKiBcdTZDRThcdTUxOEMgbW9jayBcdThERUZcdTc1MzFcdTk3MDBcdTg5ODFcdTc2ODRcdTRGOURcdThENTZcdTMwMDIgKi9cbmV4cG9ydCBpbnRlcmZhY2UgUmVnaXN0ZXJNb2NrUm91dGVzT3B0aW9ucyB7XG4gIC8qKiBcdTVCQkZcdTRFM0JcdTYzRDBcdTRGOUJcdTc2ODRcdTk3NjJcdTY3N0YgSFRUUCBcdTY3MERcdTUyQTFcdTMwMDIgKi9cbiAgd2ViU2VydmVyOiBXZWJTZXJ2ZXJTZXJ2aWNlXG4gIC8qKiBcdTVCQkZcdTRFM0JcdTc1MUZcdTU0N0RcdTU0NjhcdTY3MUZcdTZDRThcdTUxOENcdTU2NjhcdUZGMDhjdHguZWZmZWN0XHVGRjA5XHVGRjBDXHU3NTI4XHU2NzY1XHU1NzI4XHU2M0QyXHU0RUY2XHU1Mzc4XHU4RjdEXHU2NUY2XHU2NDU4XHU2Mzg5XHU4REVGXHU3NTMxXHUzMDAyICovXG4gIGVmZmVjdChpbnN0YWxsOiAoKSA9PiBEaXNwb3NhYmxlIHwgdm9pZCwgbGFiZWw/OiBzdHJpbmcpOiB2b2lkXG4gIC8qKiBcdTYzQTVcdTUzRTNcdTUyNERcdTdGMDBcdUZGMENcdTRGOEJcdTU5ODIgL2x1bWEvYXBpXHUzMDAyICovXG4gIHByZWZpeDogc3RyaW5nXG4gIC8qKiBtb2NrLXFxIFx1OEZEMFx1ODg0Q1x1NjVGNlx1MzAwMiAqL1xuICBtb2NrOiBNb2NrUVFcbn1cblxuLyoqXG4gKiBcdTZDRThcdTUxOENcdTUxNjhcdTkwRTggbW9jayBcdThDMDNcdThCRDVcdTYzQTVcdTUzRTNcdTMwMDJcbiAqIEBwYXJhbSBvcHRpb25zIFx1ODlDMSBSZWdpc3Rlck1vY2tSb3V0ZXNPcHRpb25zXHUzMDAyXG4gKiBAcmV0dXJucyBcdTY1RTBcdUZGMDhcdThERUZcdTc1MzFcdTk2OEZcdTYzRDJcdTRFRjZcdTc1MUZcdTU0N0RcdTU0NjhcdTY3MUZcdTgxRUFcdTUyQThcdTZDRThcdTk1MDBcdUZGMDlcdTMwMDJcbiAqL1xuZXhwb3J0IGZ1bmN0aW9uIHJlZ2lzdGVyTW9ja1JvdXRlcyhvcHRpb25zOiBSZWdpc3Rlck1vY2tSb3V0ZXNPcHRpb25zKTogdm9pZCB7XG4gIGNvbnN0IHsgd2ViU2VydmVyLCBlZmZlY3QsIHByZWZpeCwgbW9jayB9ID0gb3B0aW9uc1xuXG4gIC8qKlxuICAgKiBcdThGRDRcdTU2REUgSlNPTiBcdTU0Q0RcdTVFOTRcdTMwMDJcbiAgICogQHBhcmFtIHJlcyBcdTU0Q0RcdTVFOTRcdTVCRjlcdThDNjFcdTMwMDJcbiAgICogQHBhcmFtIGNvZGUgSFRUUCBcdTcyQjZcdTYwMDFcdTc4MDFcdTMwMDJcbiAgICogQHBhcmFtIGJvZHkgXHU1NENEXHU1RTk0XHU0RjUzXHVGRjA4XHU4MUVBXHU1MkE4IEpTT04gXHU1RThGXHU1MjE3XHU1MzE2XHVGRjA5XHUzMDAyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxuICAgKi9cbiAgZnVuY3Rpb24gc2VuZChyZXM6IEh0dHBSZXNwb25zZSwgY29kZTogbnVtYmVyLCBib2R5OiB1bmtub3duKTogdm9pZCB7XG4gICAgdHJ5IHtcbiAgICAgIHJlcy5zdGF0dXNDb2RlID0gY29kZVxuICAgICAgcmVzLnNldEhlYWRlcj8uKCdjb250ZW50LXR5cGUnLCAnYXBwbGljYXRpb24vanNvbjsgY2hhcnNldD11dGYtOCcpXG4gICAgICByZXMuc2V0SGVhZGVyPy4oJ2NhY2hlLWNvbnRyb2wnLCAnbm8tc3RvcmUnKVxuICAgICAgcmVzLmVuZD8uKEpTT04uc3RyaW5naWZ5KGJvZHkpKVxuICAgIH0gY2F0Y2gge1xuICAgICAgLy8gXHU4RkRFXHU2M0E1XHU1REYyXHU3RUNGXHU2NUFEXHU0RTg2XHVGRjBDXHU1MTk5XHU0RTBEXHU4RkRCXHU1M0JCXHU1QzMxXHU3Qjk3XHU0RTg2XG4gICAgfVxuICB9XG5cbiAgLyoqXG4gICAqIFx1OEJGQlx1NUI4Q1x1NjU3NFx1NEUyQVx1OEJGN1x1NkM0Mlx1NEY1M1x1NUU3Nlx1ODlFM1x1Njc5MFx1NjIxMCBKU09OXHVGRjFCXHU4OUUzXHU2NzkwXHU1OTMxXHU4RDI1XHU3RUQ5XHU3QTdBXHU1QkY5XHU4QzYxXHUzMDAyXG4gICAqIEBwYXJhbSByZXEgXHU4QkY3XHU2QzQyXHU1QkY5XHU4QzYxXHUzMDAyXG4gICAqIEByZXR1cm5zIFx1ODlFM1x1Njc5MFx1N0VEM1x1Njc5Q1x1MzAwMlxuICAgKi9cbiAgYXN5bmMgZnVuY3Rpb24gcmVhZEJvZHkocmVxOiBIdHRwUmVxdWVzdCk6IFByb21pc2U8UmVjb3JkPHN0cmluZywgdW5rbm93bj4+IHtcbiAgICBsZXQgdGV4dCA9ICcnXG4gICAgdHJ5IHtcbiAgICAgIGZvciBhd2FpdCAoY29uc3QgY2h1bmsgb2YgcmVxKSB0ZXh0ICs9IHR5cGVvZiBjaHVuayA9PT0gJ3N0cmluZycgPyBjaHVuayA6IEJ1ZmZlci5mcm9tKGNodW5rKS50b1N0cmluZygndXRmOCcpXG4gICAgfSBjYXRjaCB7XG4gICAgICByZXR1cm4ge31cbiAgICB9XG4gICAgdHJ5IHtcbiAgICAgIGNvbnN0IHBhcnNlZCA9IEpTT04ucGFyc2UodGV4dCB8fCAne30nKSBhcyB1bmtub3duXG4gICAgICByZXR1cm4gcGFyc2VkICYmIHR5cGVvZiBwYXJzZWQgPT09ICdvYmplY3QnID8gKHBhcnNlZCBhcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPikgOiB7fVxuICAgIH0gY2F0Y2gge1xuICAgICAgcmV0dXJuIHt9XG4gICAgfVxuICB9XG5cbiAgLyoqXG4gICAqIFx1NjI2N1x1ODg0Q1x1NTkwNFx1NzQwNlx1NTFGRFx1NjU3MFx1NUU3Nlx1NjI4QVx1N0VEM1x1Njc5Q1x1NTE5OVx1NjIxMCBKU09OXHVGRjFCXHU1RjAyXHU1RTM4XHU0RTVGXHU1MzA1XHU2MjEwIDIwMCArIG9rOmZhbHNlXHVGRjA4XHU5NzYyXHU2NzdGXHU3RURGXHU0RTAwXHU1OTA0XHU3NDA2XHVGRjA5XHUzMDAyXG4gICAqIEBwYXJhbSByZXMgXHU1NENEXHU1RTk0XHU1QkY5XHU4QzYxXHUzMDAyXG4gICAqIEBwYXJhbSBoYW5kbGVyIFx1NTkwNFx1NzQwNlx1NTFGRFx1NjU3MFx1MzAwMlxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcbiAgICovXG4gIGFzeW5jIGZ1bmN0aW9uIGFuc3dlcihyZXM6IEh0dHBSZXNwb25zZSwgaGFuZGxlcjogKCkgPT4gdW5rbm93biB8IFByb21pc2U8dW5rbm93bj4pOiBQcm9taXNlPHZvaWQ+IHtcbiAgICB0cnkge1xuICAgICAgY29uc3QgcmVzdWx0ID0gYXdhaXQgaGFuZGxlcigpXG4gICAgICBpZiAocmVzdWx0ICE9PSB1bmRlZmluZWQpIHNlbmQocmVzLCAyMDAsIHJlc3VsdClcbiAgICB9IGNhdGNoIChlcnJvcikge1xuICAgICAgc2VuZChyZXMsIDIwMCwgeyBvazogZmFsc2UsIG1lc3NhZ2U6IHJlZGFjdCgoZXJyb3IgYXMgRXJyb3IpPy5tZXNzYWdlID8/IFN0cmluZyhlcnJvcikpIH0pXG4gICAgfVxuICB9XG5cbiAgLyoqXG4gICAqIFx1NkNFOFx1NTE4Q1x1NEUwMFx1Njc2MVx1N0NCRVx1Nzg2RVx1OERFRlx1NUY4NFx1NzY4NFx1NjNBNVx1NTNFM1x1RkYwQ1x1NjNEMlx1NEVGNlx1NTM3OFx1OEY3RFx1NjVGNlx1ODFFQVx1NTJBOFx1NjQ1OFx1NjM4OVx1MzAwMlxuICAgKiBAcGFyYW0gcGF0aCBcdTc2RjhcdTVCRjkgcHJlZml4IFx1NzY4NFx1OERFRlx1NUY4NFx1MzAwMlxuICAgKiBAcGFyYW0gaGFuZGxlciBcdTU5MDRcdTc0MDZcdTUxRkRcdTY1NzBcdTMwMDJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXG4gICAqL1xuICBmdW5jdGlvbiByb3V0ZShwYXRoOiBzdHJpbmcsIGhhbmRsZXI6IChyZXE6IEh0dHBSZXF1ZXN0KSA9PiB1bmtub3duIHwgUHJvbWlzZTx1bmtub3duPik6IHZvaWQge1xuICAgIGVmZmVjdChcbiAgICAgICgpID0+XG4gICAgICAgIHdlYlNlcnZlci5yZWdpc3Rlcih7XG4gICAgICAgICAga2luZDogJ2V4YWN0JyxcbiAgICAgICAgICBwYXRoOiBwcmVmaXggKyBwYXRoLFxuICAgICAgICAgIGhhbmRsZXI6IChyZXEsIHJlcykgPT4ge1xuICAgICAgICAgICAgdm9pZCBhbnN3ZXIocmVzLCAoKSA9PiBoYW5kbGVyKHJlcSkpXG4gICAgICAgICAgfSxcbiAgICAgICAgfSksXG4gICAgICBgbHVtYTogbW9jayBcdThERUZcdTc1MzEgJHtwYXRofWAsXG4gICAgKVxuICB9XG5cbiAgLy8gLS0tLS0tLS0tLSBcdTRGMUFcdThCRERcdTUyMTdcdTg4NjggLS0tLS0tLS0tLVxuXG4gIHJvdXRlKCcvbW9jay9jaGF0cycsICgpID0+ICh7IG9rOiB0cnVlLCBjaGF0czogbW9jay52aWV3cygpIH0pKVxuXG4gIC8vIC0tLS0tLS0tLS0gXHU2N0QwXHU0RTJBXHU0RjFBXHU4QkREXHU3Njg0XHU2RDg4XHU2MDZGIC0tLS0tLS0tLS1cbiAgLy8gd2ViU2VydmVyIFx1NTNFQVx1OEJBNCBleGFjdCAvIHByZWZpeCBcdTRFMjRcdTc5Q0RcdTUzMzlcdTkxNERcdUZGMENcdTYzMDlcdTUyNERcdTdGMDBcdTZDRThcdTUxOENcdTU0MEVcdTgxRUFcdTVERjFcdTRFQ0UgVVJMIFx1NUMzRVx1NkJCNVx1NTNENlx1NEYxQVx1OEJERCBpZFx1MzAwMlxuICBjb25zdCBmZWVkQmFzZSA9IHByZWZpeCArICcvbW9jay9mZWVkJ1xuICBlZmZlY3QoXG4gICAgKCkgPT5cbiAgICAgIHdlYlNlcnZlci5yZWdpc3Rlcih7XG4gICAgICAgIGtpbmQ6ICdwcmVmaXgnLFxuICAgICAgICBwYXRoOiBmZWVkQmFzZSxcbiAgICAgICAgaGFuZGxlcjogKHJlcSwgcmVzKSA9PiB7XG4gICAgICAgICAgdm9pZCBhbnN3ZXIocmVzLCAoKSA9PiB7XG4gICAgICAgICAgICBjb25zdCBwYXRoID0gKHJlcS51cmwgPz8gJy8nKS5zcGxpdCgnPycpWzBdID8/ICcnXG4gICAgICAgICAgICBpZiAoIXBhdGguc3RhcnRzV2l0aChgJHtmZWVkQmFzZX0vYCkpIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogJ1x1N0YzQVx1NUMxMVx1NEYxQVx1OEJERCBpZCcgfVxuICAgICAgICAgICAgY29uc3QgY2hhdElkID0gZGVjb2RlVVJJQ29tcG9uZW50KHBhdGguc2xpY2UoYCR7ZmVlZEJhc2V9L2AubGVuZ3RoKSlcbiAgICAgICAgICAgIGlmIChjaGF0SWQgPT09ICcnKSByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6ICdcdTdGM0FcdTVDMTFcdTRGMUFcdThCREQgaWQnIH1cbiAgICAgICAgICAgIGNvbnN0IG1lc3NhZ2VzID0gbW9jay5wcm92aWRlci5yZWFkTWVzc2FnZXMoY2hhdElkKVxuICAgICAgICAgICAgLy8gcmVhZE1lc3NhZ2VzIFx1NUJGOVx1NEUwRFx1NUI1OFx1NTcyOFx1NzY4NFx1NEYxQVx1OEJERFx1N0VEOVx1N0E3QVx1NjU3MFx1N0VDNFx1RkYxQlx1NzUyOCB2aWV3cyBcdTUzM0FcdTUyMDZcdTRFMDBcdTRFMEJcdTY2RjRcdTUzQ0JcdTU5N0RcbiAgICAgICAgICAgIGNvbnN0IGtub3duID0gbW9jay52aWV3cygpLnNvbWUoKHZpZXcpID0+IHZpZXcuY2hhdElkID09PSBjaGF0SWQpXG4gICAgICAgICAgICBpZiAoIWtub3duKSByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6IGBcdTRGMUFcdThCRERcdTRFMERcdTVCNThcdTU3MjhcdUZGMUEke2NoYXRJZH1gIH1cbiAgICAgICAgICAgIHJldHVybiB7IG9rOiB0cnVlLCBjaGF0SWQsIG1lc3NhZ2VzIH1cbiAgICAgICAgICB9KVxuICAgICAgICB9LFxuICAgICAgfSksXG4gICAgJ2x1bWE6IG1vY2sgXHU4REVGXHU3NTMxIC9tb2NrL2ZlZWQvOmNoYXRJZCcsXG4gIClcblxuICAvLyAtLS0tLS0tLS0tIFx1NEVFNVx1NjdEMFx1NEUyQVx1NEVCQVx1N0M3Qlx1OEVBQlx1NEVGRFx1NTNEMVx1NkQ4OFx1NjA2RiAtLS0tLS0tLS0tXG5cbiAgcm91dGUoJy9tb2NrL3NlbmQnLCBhc3luYyAocmVxKSA9PiB7XG4gICAgaWYgKChyZXEubWV0aG9kID8/ICdQT1NUJykudG9VcHBlckNhc2UoKSAhPT0gJ1BPU1QnKSByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6ICdcdThCRjdcdTc1MjggUE9TVCBcdTUzRDFcdTkwMDFcdTZEODhcdTYwNkYnIH1cbiAgICBjb25zdCBib2R5ID0gYXdhaXQgcmVhZEJvZHkocmVxKVxuICAgIGNvbnN0IGNoYXRJZCA9IHR5cGVvZiBib2R5LmNoYXRJZCA9PT0gJ3N0cmluZycgPyBib2R5LmNoYXRJZCA6ICcnXG4gICAgY29uc3Qgc2VuZGVyVWluID0gdHlwZW9mIGJvZHkuc2VuZGVyVWluID09PSAnc3RyaW5nJyA/IGJvZHkuc2VuZGVyVWluIDogJydcbiAgICBjb25zdCB0ZXh0ID0gdHlwZW9mIGJvZHkudGV4dCA9PT0gJ3N0cmluZycgPyBib2R5LnRleHQgOiAnJ1xuICAgIGlmIChjaGF0SWQgPT09ICcnIHx8IHNlbmRlclVpbiA9PT0gJycpIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogJ1x1N0YzQVx1NUMxMVx1NEYxQVx1OEJERFx1NjIxNlx1NTNEMVx1OTAwMVx1ODAwNScgfVxuICAgIGNvbnN0IHJlYyA9IG1vY2suc2VuZChjaGF0SWQsIHNlbmRlclVpbiwgdGV4dClcbiAgICBpZiAoIXJlYykgcmV0dXJuIHsgb2s6IGZhbHNlLCBtZXNzYWdlOiAnXHU0RjFBXHU4QkREXHU0RTBEXHU1QjU4XHU1NzI4XHVGRjBDXHU2MjE2XHU4QkU1XHU4RUFCXHU0RUZEXHU0RTBEXHU1NzI4XHU4RkQ5XHU0RTJBXHU0RjFBXHU4QkREXHU5MUNDJyB9XG4gICAgcmV0dXJuIHsgb2s6IHRydWUsIG1pZDogcmVjLm1pZCB9XG4gIH0pXG5cbiAgLy8gLS0tLS0tLS0tLSBcdTkxQ0RcdTdGNkVcdTZBMjFcdTYyREYgLS0tLS0tLS0tLVxuXG4gIHJvdXRlKCcvbW9jay9yZXNldCcsIChyZXEpID0+IHtcbiAgICBpZiAoKHJlcS5tZXRob2QgPz8gJ1BPU1QnKS50b1VwcGVyQ2FzZSgpICE9PSAnUE9TVCcpIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogJ1x1OEJGN1x1NzUyOCBQT1NUIFx1OTFDRFx1N0Y2RVx1NkEyMVx1NjJERicgfVxuICAgIG1vY2sucmVzZXQoKVxuICAgIHJldHVybiB7IG9rOiB0cnVlIH1cbiAgfSlcbn1cbiIsICIvLyBMdW1hIFx1MDBCNyBtb2NrLXFxIFx1NTUyRlx1NEUwMFx1NUJGOVx1NTkxNlx1NTE2NVx1NTNFM1x1RkYxQVx1NTE4NVx1NUI1OFx1NjAwMVx1NkEyMVx1NjJERiBRUVx1RkYwQ1x1NEY5Qlx1MzAwQ2FnZW50IFx1OEMwM1x1OEJENVx1MzAwRFx1OTc2Mlx1Njc3Rlx1NzJFQ1x1N0FDQlx1OEREMVx1OTAxQSBhZ2VudFx1MzAwMlxuLy9cbi8vIFx1NEUwRFx1OEZERSBTbm93THVtYVx1MzAwMVx1NEUwRFx1NTE5OSBxcS1tc2ctc3RvcmUgXHU3Njg0IGZlZWRcdUZGMENcdTkxQ0RcdTU0MkZcdTUzNzNcdTkxQ0RcdTdGNkVcdUZGMUJcbi8vIFx1NEVBN1x1NTFGQVx1NzY4NFx1NkQ4OFx1NjA2Rlx1NUY2Mlx1NzJCNlx1NEUwRVx1NzcxRlx1NUI5RSBmZWVkIFx1OEJCMFx1NUY1NVx1RkYwOEZlZWRSZWNvcmRcdUZGMDlcdTVCOENcdTUxNjhcdTRFMDBcdTgxRjRcdTMwMDJcbi8vIGFnZW50LWxvb3AgXHU3Njg0XHU2M0E1XHU1MTY1XHU3MEI5XHU2NjJGIHNldEFnZW50XHVGRjFBXHU5NzYyXHU2NzdGXHU0RTBBXHU2NzA5XHU0RUJBXHU1M0QxXHU2RDg4XHU2MDZGIFx1MjE5MiBcdThGRDlcdTkxQ0NcdTU2REVcdThDMDMgXHUyMTkyIFx1NUMwNlx1Njc2NVx1NEVBNFx1N0VEOSByb3V0ZXJcdTMwMDJcbi8vIFx1NzZFRVx1NUY1NVx1NTkxNlx1OTBFOFx1RkYwOGhvc3QudHNcdUZGMDlcdTUzRUFcdTUxNDFcdThCQjhcdTRFQ0VcdTY3MkNcdTY1ODdcdTRFRjZcdTVCRkNcdTUxNjVcdUZGMENcdTUxODVcdTkwRThcdTVCOUVcdTczQjBcdTUzRUZcdTgxRUFcdTc1MzFcdTkxQ0RcdTY3ODRcdTMwMDJcblxuaW1wb3J0IHR5cGUgeyBGZWVkUmVjb3JkIH0gZnJvbSAnLi4vcXEtbXNnLXN0b3JlL2luZGV4LmpzJ1xuaW1wb3J0IHR5cGUgeyBDaGF0UHJvdmlkZXIsIENvbnRhY3QsIFNlbmRUYXJnZXQgfSBmcm9tICcuLi9xcS1hZ2VudC1sb29wL3BvcnRzLmpzJ1xuaW1wb3J0IHsgQk9ULCBDSEFUUywgTUFTVEVSLCBhY3RvckJ5VWluLCBjaGF0QnlJZCwgY3JlYXRlTW9ja1N0YXRlIH0gZnJvbSAnLi9zdGF0ZS5qcydcbmltcG9ydCB0eXBlIHsgQWN0b3IsIE1vY2tTdGF0ZSB9IGZyb20gJy4vc3RhdGUuanMnXG5cbi8vIFx1NzZFRVx1NUY1NVx1NTkxNlx1OTBFOFx1RkYwOGhvc3QudHNcdUZGMDlcdTUzRUFcdTRFQ0VcdThGRDlcdTkxQ0NcdTVCRkNcdTUxNjVcdUZGMUFcdThGRDBcdTg4NENcdTY1RjZcdTVERTVcdTUzODIgKyBIVFRQIFx1OERFRlx1NzUzMVx1NkNFOFx1NTE4Q1x1MzAwMlxuZXhwb3J0IHsgcmVnaXN0ZXJNb2NrUm91dGVzIH0gZnJvbSAnLi9yb3V0ZXMuanMnXG5leHBvcnQgdHlwZSB7IFJlZ2lzdGVyTW9ja1JvdXRlc09wdGlvbnMgfSBmcm9tICcuL3JvdXRlcy5qcydcblxuLyoqIFx1OTc2Mlx1Njc3Rlx1NEUwQVx1NEUwMFx1NEUyQVx1NEYxQVx1OEJERFx1NzY4NFx1ODlDNlx1NTZGRVx1RkYxQVx1NEYxQVx1OEJERFx1OEQ0NFx1NjU5OSArIFx1NTNFRlx1NjI2RVx1NkYxNFx1NzY4NFx1NTNEMVx1OTAwMVx1ODAwNSArIFx1NkQ4OFx1NjA2Rlx1Njk4Mlx1NTFCNVx1MzAwMiAqL1xuZXhwb3J0IGludGVyZmFjZSBNb2NrQ2hhdFZpZXcge1xuICBjaGF0SWQ6IHN0cmluZ1xuICBraW5kOiAnZ3JvdXAnIHwgJ3ByaXZhdGUnXG4gIG5hbWU6IHN0cmluZ1xuICAvKiogbWFzdGVyIFx1NjYyRlx1NTQyNlx1NTcyOFx1OEZEOVx1NEUyQVx1NEYxQVx1OEJERFx1OTFDQ1x1MzAwMiAqL1xuICBvd25lckluOiBib29sZWFuXG4gIC8qKiBcdTdGQTRcdTYyMTBcdTU0NThcdTY1NzBcdUZGMDhcdTU0MkJcdTY3M0FcdTU2NjhcdTRFQkFcdUZGMDlcdUZGMUJcdTc5QzFcdTgwNEFcdTRFM0EgMlx1RkYwOFx1NUJGOVx1NjVCOSArIFx1NjczQVx1NTY2OFx1NEVCQVx1RkYwOVx1MzAwMiAqL1xuICBtZW1iZXJDb3VudDogbnVtYmVyXG4gIC8qKiBcdTk3NjJcdTY3N0ZcdTRFMEFcdTUzRUZcdTYyNkVcdTZGMTRcdTc2ODRcdTUzRDFcdTkwMDFcdTgwMDVcdUZGMDhcdTRFQkFcdTdDN0JcdTYyMTBcdTU0NThcdUZGMUJcdTRFM0JcdTRFQkFcdTc5QzFcdTgwNEFcdTVDMzFcdTY2MkZcdTRFM0JcdTRFQkFcdTgxRUFcdTVERjFcdUZGMDlcdTMwMDIgKi9cbiAgc2VuZGVyczogeyB1aW46IHN0cmluZzsgbmljazogc3RyaW5nIH1bXVxuICAvKiogXHU1REYyXHU3RDJGXHU3OUVGXHU3Njg0XHU2RDg4XHU2MDZGXHU2NzYxXHU2NTcwXHUzMDAyICovXG4gIGNvdW50OiBudW1iZXJcbiAgLyoqIFx1NjcwMFx1OEZEMVx1NEUwMFx1Njc2MVx1NkQ4OFx1NjA2Rlx1RkYxQlx1NEYxQVx1OEJERFx1OEZEOFx1NkNBMVx1NkQ4OFx1NjA2Rlx1NjVGNlx1NEUzQSBudWxsXHUzMDAyICovXG4gIGxhc3Q6IHsgbmljazogc3RyaW5nOyB0ZXh0OiBzdHJpbmc7IGF0OiBudW1iZXIgfSB8IG51bGxcbn1cblxuLyoqIG1vY2stcXEgXHU4RkQwXHU4ODRDXHU2NUY2XHVGRjFBXHU4REVGXHU3NTMxXHU1QzQyXHVGRjA4bW9jay9yb3V0ZXMudHNcdUZGMDlcdTRFMEVcdTVDMDZcdTY3NjVcdTc2ODQgYWdlbnQtbG9vcCBcdTkwRkRcdTUzRUFcdThCQTRcdThGRDlcdTRFMDBcdTRFMkFcdTVCRjlcdThDNjFcdTMwMDIgKi9cbmV4cG9ydCBpbnRlcmZhY2UgTW9ja1FRIHtcbiAgLyoqIENoYXRQcm92aWRlciBcdTVCOUVcdTczQjBcdUZGMUFhZ2VudC1sb29wIFx1NjJGRlx1NTIzMFx1NUI4M1x1NUMzMVx1ODBGRFx1NjI4QSBtb2NrIFx1NEUxNlx1NzU0Q1x1NUY1M1x1NzcxRiBRUSBcdTc1MjhcdTMwMDIgKi9cbiAgcHJvdmlkZXI6IENoYXRQcm92aWRlclxuICAvKiogXHU1MTY4XHU5MEU4XHU0RjFBXHU4QkREXHU3Njg0XHU4OUM2XHU1NkZFXHVGRjA4XHU5NzYyXHU2NzdGXHU1REU2XHU0RkE3XHU1MjE3XHU4ODY4XHVGRjA5XHUzMDAyICovXG4gIHZpZXdzKCk6IE1vY2tDaGF0Vmlld1tdXG4gIC8qKiBcdTRFRTVcdTY3RDBcdTRFMkFcdTRFQkFcdTdDN0JcdThFQUJcdTRFRkRcdTUzRDFcdTZEODhcdTYwNkZcdUZGMDhcdTk3NjJcdTY3N0ZcdTUzRDFcdTkwMDFcdTY4NDZcdTUxNjVcdTUzRTNcdUZGMDlcdUZGMUJcdThGRDRcdTU2REVcdTg0M0RcdTVFOTNcdTc2ODRcdTZEODhcdTYwNkZcdUZGMENcdTk3NUVcdTZDRDVcdThGRDRcdTU2REUgbnVsbFx1MzAwMiAqL1xuICBzZW5kKGNoYXRJZDogc3RyaW5nLCBzZW5kZXJVaW46IHN0cmluZywgdGV4dDogc3RyaW5nKTogRmVlZFJlY29yZCB8IG51bGxcbiAgLyoqIFx1NkUwNVx1N0E3QVx1NTE2OFx1OTBFOFx1NkQ4OFx1NjA2Rlx1RkYwOFx1OTc2Mlx1Njc3Rlx1MzAwQ1x1OTFDRFx1N0Y2RVx1NkEyMVx1NjJERlx1MzAwRFx1NjMwOVx1OTRBRVx1RkYwOVx1MzAwMiAqL1xuICByZXNldCgpOiB2b2lkXG4gIC8qKlxuICAgKiBcdThCQkVcdTdGNkUgYWdlbnQgXHU2RDg4XHU2MDZGXHU1OTA0XHU3NDA2XHU1NjY4XHVGRjFBXHU0RUJBXHU3QzdCXHU2RDg4XHU2MDZGXHU4NDNEXHU1RTkzXHU1NDBFXHU1NkRFXHU4QzAzXHUzMDAyXG4gICAqIFx1NzcxRlx1NUI5RVx1N0Y1MVx1NTE3M1x1NEYxQVx1Nzg2Q1x1OEZDN1x1NkVFNFx1NjczQVx1NTY2OFx1NEVCQVx1ODFFQVx1NTNEMVx1NkQ4OFx1NjA2Rlx1RkYwQ1x1OEZEOVx1OTFDQ1x1NEZERFx1NjMwMVx1NTQwQ1x1NTNFM1x1NUY4NFx1RkYxQWJvdCBcdTc2ODQgc2VuZE1lc3NhZ2UgXHU0RTBEXHU4OUU2XHU1M0QxXHUzMDAyXG4gICAqL1xuICBzZXRBZ2VudChoYW5kbGVyOiAoKHJlYzogRmVlZFJlY29yZCkgPT4gdm9pZCkgfCBudWxsKTogdm9pZFxufVxuXG4vKipcbiAqIFx1NUVGQVx1NEUwMFx1NEUyQVx1NkEyMVx1NjJERiBRUSBcdThGRDBcdTg4NENcdTY1RjZcdTMwMDJcbiAqIEBwYXJhbSBub3cgXHU1M0Q2XHU1RjUzXHU1MjREXHU2NUY2XHU1MjNCXHVGRjA4bXNcdUZGMDlcdUZGMUJcdTZENEJcdThCRDVcdTZDRThcdTUxNjVcdTUwNDdcdTY1RjZcdTk0OUZcdTc1MjhcdUZGMENcdTlFRDhcdThCQTQgRGF0ZS5ub3dcdTMwMDJcbiAqIEByZXR1cm5zIFx1OEZEMFx1ODg0Q1x1NjVGNlx1NUJGOVx1OEM2MVx1MzAwMlxuICovXG5leHBvcnQgZnVuY3Rpb24gY3JlYXRlTW9ja1FRKG5vdzogKCkgPT4gbnVtYmVyID0gRGF0ZS5ub3cpOiBNb2NrUVEge1xuICBjb25zdCBzdGF0ZTogTW9ja1N0YXRlID0gY3JlYXRlTW9ja1N0YXRlKG5vdylcbiAgLyoqIGFnZW50IFx1NkQ4OFx1NjA2Rlx1NTkwNFx1NzQwNlx1NTY2OFx1RkYwOHNldEFnZW50IFx1OEJCRVx1N0Y2RVx1RkYwOVx1RkYxQlx1OTc2Mlx1Njc3Rlx1NkQ4OFx1NjA2Rlx1ODQzRFx1NUU5M1x1NTQwRVx1NTZERVx1OEMwM1x1MzAwMiAqL1xuICBsZXQgYWdlbnQ6ICgocmVjOiBGZWVkUmVjb3JkKSA9PiB2b2lkKSB8IG51bGwgPSBudWxsXG4gIC8qKiBwcm92aWRlci5vbk1lc3NhZ2UgXHU3Njg0XHU4QkEyXHU5NjA1XHU4MDA1XHVGRjFCXHU0RTBFIGFnZW50IFx1NEUwMFx1NUU3Nlx1NTcyOFx1NEVCQVx1N0M3Qlx1NkQ4OFx1NjA2Rlx1ODQzRFx1NUU5M1x1NTQwRVx1NjUzNlx1NTIzMFx1NTZERVx1OEMwM1x1MzAwMiAqL1xuICBjb25zdCBzdWJzY3JpYmVycyA9IG5ldyBTZXQ8KHJlYzogRmVlZFJlY29yZCkgPT4gdm9pZD4oKVxuXG4gIC8qKlxuICAgKiBcdTkwMUFcdTc3RTVcdTUxNjhcdTkwRThcdThCQTJcdTk2MDVcdTgwMDVcdUZGMDhhZ2VudCArIG9uTWVzc2FnZSBcdTc2ODRcdThCQTJcdTk2MDVcdTgwMDVcdUZGMDlcdUZGMUJcdTUzRUFcdTVCRjlcdTRFQkFcdTdDN0JcdTZEODhcdTYwNkZcdThDMDNcdTc1MjhcdTMwMDJcbiAgICogQHBhcmFtIHJlYyBcdTUyMUFcdTg0M0RcdTVFOTNcdTc2ODRcdTZEODhcdTYwNkZcdTMwMDJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXG4gICAqL1xuICBmdW5jdGlvbiBlbWl0KHJlYzogRmVlZFJlY29yZCk6IHZvaWQge1xuICAgIGFnZW50Py4ocmVjKVxuICAgIGZvciAoY29uc3QgaGFuZGxlciBvZiBzdWJzY3JpYmVycykgaGFuZGxlcihyZWMpXG4gIH1cblxuICAvKipcbiAgICogXHU1RUZBXHU0RTAwXHU0RTJBXHU0RjFBXHU4QkREXHU3Njg0XHU4OUM2XHU1NkZFXHUzMDAyXG4gICAqIEBwYXJhbSBjaGF0SWQgXHU0RjFBXHU4QkREIGlkXHUzMDAyXG4gICAqIEBwYXJhbSBtZXNzYWdlcyBcdThCRTVcdTRGMUFcdThCRERcdTVGNTNcdTUyNERcdTZEODhcdTYwNkZcdTMwMDJcbiAgICogQHJldHVybnMgXHU4OUM2XHU1NkZFXHU1QkY5XHU4QzYxXHUzMDAyXG4gICAqL1xuICBmdW5jdGlvbiB2aWV3T2YoY2hhdElkOiBzdHJpbmcsIG1lc3NhZ2VzOiBGZWVkUmVjb3JkW10pOiBNb2NrQ2hhdFZpZXcge1xuICAgIGNvbnN0IGNoYXQgPSBjaGF0QnlJZChjaGF0SWQpXG4gICAgaWYgKCFjaGF0KSB0aHJvdyBuZXcgRXJyb3IoYFx1NEYxQVx1OEJERCBpZCBcdTRFMERcdTU0MDhcdTZDRDVcdUZGMUEke2NoYXRJZH1gKVxuICAgIGNvbnN0IHNlbmRlcnM6IHsgdWluOiBzdHJpbmc7IG5pY2s6IHN0cmluZyB9W10gPSBbXVxuICAgIGZvciAoY29uc3QgdWluIG9mIGNoYXQuYWN0b3JzKSB7XG4gICAgICBjb25zdCBhY3RvciA9IGFjdG9yQnlVaW4odWluKVxuICAgICAgaWYgKGFjdG9yKSBzZW5kZXJzLnB1c2goeyB1aW46IGFjdG9yLnVpbiwgbmljazogYWN0b3IubmljayB9KVxuICAgIH1cbiAgICBjb25zdCBsYXN0UmVjID0gbWVzc2FnZXMubGVuZ3RoID4gMCA/IG1lc3NhZ2VzW21lc3NhZ2VzLmxlbmd0aCAtIDFdIDogdW5kZWZpbmVkXG4gICAgcmV0dXJuIHtcbiAgICAgIGNoYXRJZCxcbiAgICAgIGtpbmQ6IGNoYXQua2luZCxcbiAgICAgIG5hbWU6IGNoYXQubmFtZSxcbiAgICAgIG93bmVySW46IGNoYXQuYWN0b3JzLmluY2x1ZGVzKE1BU1RFUi51aW4pLFxuICAgICAgbWVtYmVyQ291bnQ6IGNoYXQuYWN0b3JzLmxlbmd0aCArIDEsXG4gICAgICBzZW5kZXJzLFxuICAgICAgY291bnQ6IG1lc3NhZ2VzLmxlbmd0aCxcbiAgICAgIGxhc3Q6IGxhc3RSZWMgPyB7IG5pY2s6IGxhc3RSZWMubmljaywgdGV4dDogbGFzdFJlYy50ZXh0LCBhdDogbGFzdFJlYy5hdCB9IDogbnVsbCxcbiAgICB9XG4gIH1cblxuICAvKipcbiAgICogXHU1RUZBXHU0RTAwXHU0RTJBXHU0RjFBXHU4QkREXHU3Njg0IENvbnRhY3RcdUZGMDhwcm92aWRlciBcdTc2ODQgbGlzdENvbnRhY3RzIC8gbGlzdE1lbWJlcnMgXHU3NTI4XHVGRjA5XHUzMDAyXG4gICAqIEBwYXJhbSBjaGF0IFx1NEYxQVx1OEJERFx1NUI5QVx1NEU0OVx1MzAwMlxuICAgKiBAcmV0dXJucyBcdTgwNTRcdTdDRkJcdTRFQkFcdTYzQ0ZcdThGRjBcdTMwMDJcbiAgICovXG4gIGZ1bmN0aW9uIGNvbnRhY3RPZihjaGF0OiB7IGNoYXRJZDogc3RyaW5nOyBraW5kOiAnZ3JvdXAnIHwgJ3ByaXZhdGUnOyBuYW1lOiBzdHJpbmc7IGFjdG9yczogc3RyaW5nW10gfSk6IENvbnRhY3Qge1xuICAgIHJldHVybiB7XG4gICAgICBraW5kOiBjaGF0LmtpbmQsXG4gICAgICBjaGF0SWQ6IGNoYXQuY2hhdElkLFxuICAgICAgbmFtZTogY2hhdC5uYW1lLFxuICAgICAgdWluOiBjaGF0LmtpbmQgPT09ICdwcml2YXRlJyA/IChjaGF0LmFjdG9yc1swXSA/PyAnJykgOiBudWxsLFxuICAgICAgbWVtYmVyQ291bnQ6IGNoYXQua2luZCA9PT0gJ2dyb3VwJyA/IGNoYXQuYWN0b3JzLmxlbmd0aCArIDEgOiBudWxsLFxuICAgICAgb3duZXJJbjogY2hhdC5hY3RvcnMuaW5jbHVkZXMoTUFTVEVSLnVpbiksXG4gICAgfVxuICB9XG5cbiAgY29uc3QgcHJvdmlkZXI6IENoYXRQcm92aWRlciA9IHtcbiAgICBzZWxmVWluOiBCT1QudWluLFxuICAgIG93bmVyVWluOiBNQVNURVIudWluLFxuICAgIGFzeW5jIHNlbmRNZXNzYWdlKHRhcmdldDogU2VuZFRhcmdldCwgdGV4dDogc3RyaW5nKSB7XG4gICAgICAvLyBcdTY3M0FcdTU2NjhcdTRFQkFcdTg5QzZcdTg5RDJcdTUzRDFcdTZEODhcdTYwNkZcdUZGMUFcdTg0M0RcdTVFOTNcdTRGNDZcdTRFMERcdTg5RTZcdTUzRDEgYWdlbnRcdUZGMDhcdTRFMEVcdTc3MUZcdTVCOUVcdTdGNTFcdTUxNzNcdThGQzdcdTZFRTRcdTgxRUFcdTUzRDFcdTZEODhcdTYwNkZcdTU0MENcdTUzRTNcdTVGODRcdUZGMDlcbiAgICAgIGNvbnN0IHJlYyA9IHN0YXRlLmFwcGVuZCh0YXJnZXQuY2hhdElkLCBCT1QudWluLCB0ZXh0KVxuICAgICAgcmV0dXJuIHJlYyA/IHsgb2s6IHRydWUsIG1pZDogcmVjLm1pZCB9IDogeyBvazogZmFsc2UsIG1pZDogbnVsbCB9XG4gICAgfSxcbiAgICBvbk1lc3NhZ2UoaGFuZGxlcjogKHJlYzogRmVlZFJlY29yZCkgPT4gdm9pZCkge1xuICAgICAgc3Vic2NyaWJlcnMuYWRkKGhhbmRsZXIpXG4gICAgICByZXR1cm4gKCkgPT4ge1xuICAgICAgICBzdWJzY3JpYmVycy5kZWxldGUoaGFuZGxlcilcbiAgICAgIH1cbiAgICB9LFxuICAgIGxpc3RDb250YWN0cygpIHtcbiAgICAgIHJldHVybiBDSEFUUy5tYXAoKGNoYXQpID0+IGNvbnRhY3RPZihjaGF0KSlcbiAgICB9LFxuICAgIGxpc3RNZW1iZXJzKGNoYXRJZDogc3RyaW5nKSB7XG4gICAgICBjb25zdCBjaGF0ID0gY2hhdEJ5SWQoY2hhdElkKVxuICAgICAgaWYgKCFjaGF0IHx8IGNoYXQua2luZCAhPT0gJ2dyb3VwJykgcmV0dXJuIG51bGxcbiAgICAgIHJldHVybiBjaGF0LmFjdG9yc1xuICAgICAgICAubWFwKCh1aW4pID0+IGFjdG9yQnlVaW4odWluKSlcbiAgICAgICAgLmZpbHRlcigoYWN0b3IpOiBhY3RvciBpcyBBY3RvciA9PiBhY3RvciAhPT0gbnVsbClcbiAgICAgICAgLm1hcCgoYWN0b3IpID0+ICh7XG4gICAgICAgICAga2luZDogJ3ByaXZhdGUnIGFzIGNvbnN0LFxuICAgICAgICAgIGNoYXRJZDogYHByaXZhdGU6JHthY3Rvci51aW59YCxcbiAgICAgICAgICBuYW1lOiBhY3Rvci5uaWNrLFxuICAgICAgICAgIHVpbjogYWN0b3IudWluLFxuICAgICAgICAgIG1lbWJlckNvdW50OiBudWxsLFxuICAgICAgICAgIG93bmVySW46IGFjdG9yLnVpbiA9PT0gJzEwMDAwJyxcbiAgICAgICAgfSkpXG4gICAgfSxcbiAgICByZWFkTWVzc2FnZXMoY2hhdElkOiBzdHJpbmcsIGxpbWl0PzogbnVtYmVyKSB7XG4gICAgICByZXR1cm4gc3RhdGUucmVhZChjaGF0SWQsIGxpbWl0KSA/PyBbXVxuICAgIH0sXG4gIH1cblxuICByZXR1cm4ge1xuICAgIHByb3ZpZGVyLFxuICAgIHZpZXdzKCkge1xuICAgICAgcmV0dXJuIENIQVRTLm1hcCgoY2hhdCkgPT4gdmlld09mKGNoYXQuY2hhdElkLCBzdGF0ZS5yZWFkKGNoYXQuY2hhdElkKSA/PyBbXSkpXG4gICAgfSxcbiAgICBzZW5kKGNoYXRJZCwgc2VuZGVyVWluLCB0ZXh0KSB7XG4gICAgICBjb25zdCByZWMgPSBzdGF0ZS5hcHBlbmQoY2hhdElkLCBzZW5kZXJVaW4sIHRleHQpXG4gICAgICBpZiAocmVjKSBlbWl0KHJlYylcbiAgICAgIHJldHVybiByZWNcbiAgICB9LFxuICAgIHJlc2V0KCkge1xuICAgICAgc3RhdGUucmVzZXQoKVxuICAgIH0sXG4gICAgc2V0QWdlbnQoaGFuZGxlcikge1xuICAgICAgYWdlbnQgPSBoYW5kbGVyXG4gICAgfSxcbiAgfVxufVxuIiwgIi8vIEx1bWEgXHUwMEI3IE9uZUJvdCBcdTRFOEJcdTRFRjZcdTYzQTVcdTUxNjVcdUZGMDhcdTUyMDZcdTZCNjVcdTVCOUVcdTczQjBcdTY1QjlcdTY4NDhcdTdCMkMgMCBcdTZCNjVcdUZGMDlcdUZGMUFcdThGREUgU25vd0x1bWEgXHU3Njg0XHU2QjYzXHU1NDExIFdTXHVGRjBDXHU2NTM2XHU1MTY4XHU5MUNGXHU0RThCXHU0RUY2XHUzMDAyXHJcbi8vXHJcbi8vIFx1ODA0Q1x1OEQyM1x1NTIzQlx1NjEwRlx1NjUzNlx1N0E4NFx1RkYxQVxyXG4vLyAgIC0gXHU1M0VBXHU4RDFGXHU4RDIzXHUzMDBDXHU4RkRFXHU2M0E1IFx1MjE5MiBcdTY1MzZcdTRFOEJcdTRFRjYgXHUyMTkyIFx1NTZERVx1OEMwMyBvbkV2ZW50XHUzMDBEXHVGRjBDXHU0RTBEXHU4OUUzXHU2NzkwXHUzMDAxXHU0RTBEXHU4RkM3XHU2RUU0XHUzMDAxXHU0RTBEXHU4NDNEXHU3NkQ4XHVGRjA4XHU5MEEzXHU2NjJGIHFxLW1zZy1zdG9yZS9pbmdyZXNzLnRzIFx1NzY4NFx1NEU4Qlx1RkYwOVx1RkYxQlxyXG4vLyAgIC0gXHU2NUFEXHU3RUJGXHU4MUVBXHU1MkE4XHU5MUNEXHU4RkRFXHVGRjFBXHU2MzA3XHU2NTcwXHU5MDAwXHU5MDdGXHVGRjA4XHU5RUQ4XHU4QkE0IDVzIFx1OEQ3N1x1NkI2NVx1MzAwMTYwcyBcdTVDMDFcdTk4NzZcdUZGMDlcdUZGMENcdTZCQ0ZcdTZCMjFcdTVDMURcdThCRDVcdTkwRkRcdTczQjBcdThCRkIgZW5kcG9pbnRcdUZGMENcclxuLy8gICAgIFx1OTc2Mlx1Njc3Rlx1OTFDQ1x1NjUzOVx1NEU4NiBTbm93THVtYSBcdTc2RUVcdTVGNTUgLyBcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdUZGMENcdTRFMEJcdTRFMDBcdThGNkVcdTgxRUFcdTUyQThcdTc1MUZcdTY1NDhcdUZGMUJcclxuLy8gICAtIFx1MzAwQ1x1NjZGRVx1N0VDRlx1OEZERVx1NEUwQVx1OEZDNyBcdTIxOTIgXHU2Mzg5XHU3RUJGIFx1MjE5MiBcdTUxOERcdThGREVcdTRFMEFcdTMwMERcdTg5QzZcdTRFM0FcdTY1QURcdTdFQkZcdTdBOTdcdTUzRTNcdUZGMENcdTU2REVcdThDMDMgb25SZWNvbm5lY3QoeyBmcm9tLCB0byB9KVx1RkYwQ1xyXG4vLyAgICAgXHU3NTMxXHU4OEM1XHU5MTREXHU1QzQyXHU4QkIwXHU3RjNBXHU1M0UzXHU1RTc2XHU2MzkyIHJlY29ubmVjdCBcdTU2REVcdTg4NjVcdUZGMDhcdThGREVcdTYzQTVcdTVDNDJcdTgxRUFcdTVERjFcdTRFMERcdTc3RTVcdTkwNTMgZmVlZCBcdTRFMEVcdTU2REVcdTg4NjVcdUZGMDlcdUZGMUJcclxuLy8gICAtIFx1NzY3Qlx1NUY1NVx1NTNGN1x1NjgzOFx1NUJGOVx1RkYxQVx1NEU4Qlx1NEVGNiBzZWxmX2lkIFx1NEUwRVx1NjcxRlx1NjcxQlx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1NEUwRFx1N0IyNlx1NjVGNlx1NEUyMlx1NUYwM1x1OEJFNVx1NEU4Qlx1NEVGNlx1NUU3Nlx1NjVBRFx1NUYwMFx1RkYwQ1xyXG4vLyAgICAgXHU2MzA5XHU2NzAwXHU5NTdGXHU5MDAwXHU5MDdGXHU5MUNEXHU4QkQ1XHUyMDE0XHUyMDE0XHU0RTNCXHU0RUJBXHU2MzYyXHU1NkRFXHU2QjYzXHU3ODZFXHU3Njg0XHU3NjdCXHU1RjU1XHU1M0Y3XHU1NDBFXHU4MEZEXHU4MUVBXHU2MTA4XHVGRjFCXHJcbi8vICAgLSBvblJlYWR5IC8gb25SZWNvbm5lY3QgXHU5MEZEXHU0RUU1XHUzMDBDXHU3NjdCXHU1RjU1XHU1M0Y3XHU2ODM4XHU1QkY5XHU5MDFBXHU4RkM3XHUzMDBEXHU0RTNBXHU1MjREXHU2M0QwXHVGRjA4XHU5MTREXHU0RTg2IGV4cGVjdFVpbiBcdTY1RjZcdTRFRTVcdTdCMkNcdTRFMDBcdTY3NjFcclxuLy8gICAgIHNlbGZfaWQgXHU1QkY5XHU1Rjk3XHU0RTBBXHU3Njg0XHU0RThCXHU0RUY2XHU0RTNBXHU1MUM2XHVGRjA5XHVGRjFBXHU4RkRFXHU3Njg0XHU0RTBEXHU2NjJGXHU1MkE5XHU2MjRCXHU4MUVBXHU1REYxXHU3Njg0XHU1M0Y3XHVGRjBDXHU0RTBBXHU1QzQyXHU3RUREXHU0RTBEXHU2MzZFXHU2QjY0XHU2MkM5XHU1Mzg2XHU1M0YyXHVGRjA4XHU4ODRDXHU0RTNBXHU4ODY4IFMtMDFcdUZGMDlcdUZGMUJcclxuLy8gICAtIHRva2VuIFx1OEQ3MCBVUkwgXHU2N0U1XHU4QkUyXHU1M0MyXHU2NTcwIGFjY2Vzc190b2tlblx1RkYxQU5vZGUgXHU4MUVBXHU1RTI2XHU3Njg0IFdlYlNvY2tldCBcdTRFMERcdTY1MkZcdTYzMDFcdTgxRUFcdTVCOUFcdTRFNDlcdThCRjdcdTZDNDJcdTU5MzRcdUZGMENcclxuLy8gICAgIE9uZUJvdCB2MTEgXHU1MTQxXHU4QkI4XHU2N0U1XHU4QkUyXHU1M0MyXHU2NTcwXHU5Mjc0XHU2NzQzXHUzMDAyXHJcbi8vXHJcbi8vIFx1NkNBMVx1OTE0RCBXUyBcdTU3MzBcdTU3NDBcdTY1RjZcdTRFMERcdTY2MkZcdTk1MTlcdThCRUZcdUZGMUFcdThCQjBcdTRFMDBcdTY3NjFcdTU0NEFcdThCNjZcdTU0MEVcdTVCOUFcdTY3MUZcdTkxQ0RcdTYzQTJcdUZGMDhcdTc1MjhcdTYyMzdcdTY1MzlcdTU5N0QgU25vd0x1bWEgXHU5MTREXHU3RjZFXHU1MzczXHU4MUVBXHU1MkE4XHU2M0E1XHU0RTBBXHVGRjA5XHUzMDAyXHJcblxyXG5pbXBvcnQgdHlwZSB7IExvZ1NpbmsgfSBmcm9tICcuLi9jb3JlL2xvZ2dlci5qcydcclxuaW1wb3J0IHR5cGUgeyBPbmVib3RFdmVudCB9IGZyb20gJy4vdHlwZXMuanMnXHJcblxyXG4vKiogXHU2RDRGXHU4OUM4XHU1NjY4XHU1RjBGIFdlYlNvY2tldCBcdTc2ODRcdTY3MDBcdTVDMEZcdTVGNjJcdTYwMDFcdUZGMDhOb2RlIFx1MjI2NSAyMiBcdTgxRUFcdTVFMjZcdUZGMENcdThGRDlcdTkxQ0NcdTUzRUFcdTc1MjhcdTUyMzBcdThGRDlcdTUxRTBcdTRFMkFcdTYyMTBcdTU0NThcdUZGMDlcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBSYXdTb2NrZXQge1xyXG4gIGNsb3NlKGNvZGU/OiBudW1iZXIsIHJlYXNvbj86IHN0cmluZyk6IHZvaWRcclxuICBhZGRFdmVudExpc3RlbmVyKHR5cGU6IHN0cmluZywgbGlzdGVuZXI6IChldmVudDogeyBkYXRhPzogdW5rbm93biB9KSA9PiB2b2lkKTogdm9pZFxyXG59XHJcblxyXG4vKiogXHU5MDIwXHU0RTAwXHU2NzYxXHU4RkRFXHU2M0E1XHU3Njg0XHU1REU1XHU1MzgyXHVGRjFCXHU5RUQ4XHU4QkE0XHU3NTI4XHU1MTY4XHU1QzQwIFdlYlNvY2tldFx1RkYwQ1x1NkQ0Qlx1OEJENVx1NkNFOFx1NTE2NVx1NTA0N1x1NEVGNlx1MzAwMiAqL1xyXG5leHBvcnQgdHlwZSBTb2NrZXRGYWN0b3J5ID0gKHVybDogc3RyaW5nKSA9PiBSYXdTb2NrZXRcclxuXHJcbi8qKiBcdThGREVcdTYzQTVcdTc2RUVcdTY4MDdcdUZGMUFcdTRFQ0UgU25vd0x1bWEgXHU5MTREXHU3RjZFXHU4QkZCXHU1MUZBXHU2NzY1XHU3Njg0IFdTIFx1NTczMFx1NTc0MFx1NEUwRSB0b2tlblx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIEdhdGV3YXlUYXJnZXQge1xyXG4gIHdzVXJsOiBzdHJpbmdcclxuICB3c1Rva2VuOiBzdHJpbmdcclxufVxyXG5cclxuLyoqIFx1NjVBRFx1N0VCRlx1N0E5N1x1NTNFM1x1RkYxQVx1NEVDRVx1NjhDMFx1NkQ0Qlx1NTIzMFx1NjM4OVx1N0VCRlx1NTIzMFx1OTFDRFx1NjVCMFx1OEZERVx1NEUwQVx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIFJlY29ubmVjdEluZm8ge1xyXG4gIC8qKiBcdTY4QzBcdTZENEJcdTUyMzBcdTYzODlcdTdFQkZcdTc2ODRcdTY1RjZcdTUyM0JcdUZGMDhtc1x1RkYwOVx1MzAwMiAqL1xyXG4gIGZyb206IG51bWJlclxyXG4gIC8qKiBcdTkxQ0RcdTY1QjBcdThGREVcdTRFMEFcdTc2ODRcdTY1RjZcdTUyM0JcdUZGMDhtc1x1RkYwOVx1MzAwMiAqL1xyXG4gIHRvOiBudW1iZXJcclxufVxyXG5cclxuLyoqIFx1NTIxQlx1NUVGQVx1NEU4Qlx1NEVGNlx1NUJBMlx1NjIzN1x1N0FFRlx1OTcwMFx1ODk4MVx1NzY4NFx1NEY5RFx1OEQ1Nlx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIEV2ZW50Q2xpZW50T3B0aW9ucyB7XHJcbiAgLyoqIFx1NkJDRlx1NkIyMVx1NUMxRFx1OEJENVx1OTBGRFx1NzNCMFx1OEJGQlx1RkYwOFx1OTE0RFx1N0Y2RVx1NjUzOVx1NEU4Nlx1NEUwQlx1NEUwMFx1OEY2RVx1NzUxRlx1NjU0OFx1RkYwOVx1MzAwMiAqL1xyXG4gIGVuZHBvaW50OiAoKSA9PiBHYXRld2F5VGFyZ2V0XHJcbiAgLyoqIFx1NjUzNlx1NTIzMFx1NEUwMFx1NEUyQVx1NEU4Qlx1NEVGNlx1NUMzMVx1NTZERVx1OEMwM1x1RkYwOFx1NEUwRFx1ODlFM1x1Njc5MFx1MzAwMVx1NEUwRFx1OEZDN1x1NkVFNFx1MjAxNFx1MjAxNFx1OTBBM1x1NjYyRiBpbmdyZXNzIFx1NzY4NFx1NEU4Qlx1RkYwOVx1MzAwMiAqL1xyXG4gIG9uRXZlbnQ6IChldjogT25lYm90RXZlbnQpID0+IHZvaWRcclxuICAvKiogXHU2NzFGXHU2NzFCXHU3Njg0XHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHVGRjFBXHU0RThCXHU0RUY2IHNlbGZfaWQgXHU0RTBEXHU3QjI2XHU2NUY2XHU0RTIyXHU1RjAzXHU1RTc2XHU2NUFEXHU1RjAwXHVGRjFCXHU3QTdBXHU0RTMyXHU4ODY4XHU3OTNBXHU0RTBEXHU2ODM4XHU1QkY5XHUzMDAyICovXHJcbiAgZXhwZWN0VWluPzogc3RyaW5nXHJcbiAgLyoqIFx1N0IyQ1x1NEUwMFx1NkIyMVx1MzAwQ1x1OEZERVx1NjNBNVx1NUMzMVx1N0VFQVx1NEUxNFx1NzY3Qlx1NUY1NVx1NTNGN1x1NjgzOFx1NUJGOVx1OTAxQVx1OEZDN1x1MzAwRFx1NjVGNlx1NTZERVx1OEMwM1x1RkYwOFx1ODhDNVx1OTE0RFx1NUM0Mlx1NTcyOFx1OEZEOVx1OTFDQ1x1NjM5MiByZXN0YXJ0IFx1NTZERVx1ODg2NVx1RkYwOVx1MzAwMiAqL1xyXG4gIG9uUmVhZHk/OiAoKSA9PiB2b2lkXHJcbiAgLyoqIFx1NjZGRVx1N0VDRlx1NUMzMVx1N0VFQVx1OEZDN1x1MzAwMVx1NjM4OVx1N0VCRlx1NTQwRVx1NTE4RFx1OEZERVx1NEUwQVx1NEUxNFx1NjgzOFx1NUJGOVx1OTAxQVx1OEZDN1x1NjVGNlx1NTZERVx1OEMwM1x1RkYwOFx1ODhDNVx1OTE0RFx1NUM0Mlx1OEJCMFx1N0YzQVx1NTNFM1x1MzAwMVx1NjM5MiByZWNvbm5lY3QgXHU1NkRFXHU4ODY1XHVGRjA5XHUzMDAyICovXHJcbiAgb25SZWNvbm5lY3Q/OiAoaW5mbzogUmVjb25uZWN0SW5mbykgPT4gdm9pZFxyXG4gIC8qKiBcdTUzRDZcdTVGNTNcdTUyNERcdTY1RjZcdTUyM0JcdUZGMENcdTlFRDhcdThCQTQgRGF0ZS5ub3dcdUZGMUJcdTZENEJcdThCRDVcdTZDRThcdTUxNjVcdTUwNDdcdTY1RjZcdTk0OUZcdTMwMDIgKi9cclxuICBub3c/OiAoKSA9PiBudW1iZXJcclxuICAvKiogXHU5MDAwXHU5MDdGIC8gXHU2M0EyXHU2RDRCXHU3QjQ5XHU1Rjg1XHVGRjBDXHU5RUQ4XHU4QkE0IHNldFRpbWVvdXRcdUZGMUJcdTZENEJcdThCRDVcdTZDRThcdTUxNjVcdTUxNERcdTc3MUZcdTdCNDlcdTMwMDIgKi9cclxuICB3YWl0PzogKG1zOiBudW1iZXIpID0+IFByb21pc2U8dm9pZD5cclxuICAvKiogXHU5MUNEXHU4QkQ1XHU5MDAwXHU5MDdGXHU4RDc3XHU2QjY1XHU5NUY0XHU5Njk0XHVGRjA4bXNcdUZGMDlcdUZGMENcdTlFRDhcdThCQTQgNTAwMFx1MzAwMiAqL1xyXG4gIHJldHJ5QmFzZU1zPzogbnVtYmVyXHJcbiAgLyoqIFx1OTFDRFx1OEJENVx1OTAwMFx1OTA3Rlx1NUMwMVx1OTg3Nlx1RkYwOG1zXHVGRjA5XHVGRjBDXHU5RUQ4XHU4QkE0IDYwMDAwXHUzMDAyICovXHJcbiAgcmV0cnlNYXhNcz86IG51bWJlclxyXG4gIC8qKiBcdTZDQTFcdTkxNEQgV1MgXHU1NzMwXHU1NzQwXHU2NUY2XHU3Njg0XHU5MUNEXHU2M0EyXHU5NUY0XHU5Njk0XHVGRjA4bXNcdUZGMDlcdUZGMENcdTlFRDhcdThCQTQgMzAwMDBcdTMwMDIgKi9cclxuICBwcm9iZU1zPzogbnVtYmVyXHJcbiAgLyoqIFx1NUVGQVx1OEZERVx1OEQ4NVx1NjVGNlx1RkYwOG1zXHVGRjA5XHVGRjBDXHU5RUQ4XHU4QkE0IDEwMDAwXHUzMDAyICovXHJcbiAgY29ubmVjdFRpbWVvdXRNcz86IG51bWJlclxyXG4gIC8qKiBcdTkwMjBcdThGREVcdTYzQTVcdTc2ODRcdTVERTVcdTUzODJcdUZGMUJcdTRFMERcdTRGMjBcdTc1MjhcdTUxNjhcdTVDNDAgV2ViU29ja2V0XHVGRjA4XHU2Q0ExXHU2NzA5XHU1MTY4XHU1QzQwXHU1QkY5XHU4QzYxXHU2NUY2XHU1QkEyXHU2MjM3XHU3QUVGXHU0RTBEXHU1NDJGXHU1MkE4XHU1RTc2XHU1NDRBXHU4QjY2XHVGRjA5XHUzMDAyICovXHJcbiAgc29ja2V0PzogU29ja2V0RmFjdG9yeVxyXG4gIC8qKiBcdTY1RTVcdTVGRDdcdTUxRkFcdTUzRTNcdTMwMDIgKi9cclxuICBsb2c/OiBMb2dTaW5rXHJcbn1cclxuXHJcbi8qKiBcdTRFOEJcdTRFRjZcdTVCQTJcdTYyMzdcdTdBRUZcdTUxRkFcdTUzRTNcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBFdmVudENsaWVudCB7XHJcbiAgLyoqIFx1NUYwMFx1NTlDQlx1OEZERVx1NjNBNVx1NUZBQVx1NzNBRlx1RkYwOFx1NUU0Mlx1N0I0OVx1RkYxQVx1NURGMlx1NTQyRlx1NTJBOFx1NTE4RFx1OEMwM1x1NjYyRlx1N0E3QVx1NjRDRFx1NEY1Q1x1RkYwOVx1MzAwMiAqL1xyXG4gIHN0YXJ0KCk6IHZvaWRcclxuICAvKiogXHU1MDVDXHU2QjYyXHVGRjFBXHU2NUFEXHU1RjAwXHU1RjUzXHU1MjREXHU4RkRFXHU2M0E1XHU1RTc2XHU3QjQ5XHU1RkFBXHU3M0FGXHU3NzFGXHU2QjYzXHU5MDAwXHU1MUZBXHUzMDAyICovXHJcbiAgc3RvcCgpOiBQcm9taXNlPHZvaWQ+XHJcbiAgLyoqIFx1OEZEMFx1ODg0Q1x1NjVGNlx1NzJCNlx1NjAwMVx1NUZFQlx1NzE2N1x1MzAwMiAqL1xyXG4gIHN0YXRlKCk6IHsgY29ubmVjdGVkOiBib29sZWFuOyBhdHRlbXB0czogbnVtYmVyIH1cclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NzcxRlx1N0I0OVx1NUY4NVx1RkYxQVx1NzUxRlx1NEVBN1x1NzNBRlx1NTg4M1x1NzUyOFx1RkYwQ3VucmVmIFx1NEZERFx1OEJDMVx1NEUwRFx1NjJENlx1NEY0Rlx1NUJCRlx1NEUzQlx1OTAwMFx1NTFGQVx1MzAwMlxyXG4gKiBAcGFyYW0gbXMgXHU2QkVCXHU3OUQyXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NTIzMFx1NzBCOVx1NTQwRSByZXNvbHZlXHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiBkZWZhdWx0V2FpdChtczogbnVtYmVyKTogUHJvbWlzZTx2b2lkPiB7XHJcbiAgcmV0dXJuIG5ldyBQcm9taXNlPHZvaWQ+KChyZXNvbHZlKSA9PiB7XHJcbiAgICBjb25zdCB0aW1lciA9IHNldFRpbWVvdXQocmVzb2x2ZSwgbXMpXHJcbiAgICB0aW1lci51bnJlZj8uKClcclxuICB9KVxyXG59XHJcblxyXG4vKipcclxuICogXHU5RUQ4XHU4QkE0XHU4RkRFXHU2M0E1XHU1REU1XHU1MzgyXHVGRjFBXHU3NTI4IE5vZGUgXHU4MUVBXHU1RTI2XHU3Njg0XHU1MTY4XHU1QzQwIFdlYlNvY2tldFx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTVERTVcdTUzODJcdUZGMUJcdTZDQTFcdTY3MDlcdTUxNjhcdTVDNDBcdTVCRjlcdThDNjFcdUZGMDhOb2RlIDwgMjJcdUZGMDlcdTY1RjZcdThGRDRcdTU2REUgbnVsbFx1MzAwMlxyXG4gKi9cclxuZnVuY3Rpb24gZGVmYXVsdFNvY2tldEZhY3RvcnkoKTogU29ja2V0RmFjdG9yeSB8IG51bGwge1xyXG4gIGNvbnN0IGNhbmRpZGF0ZSA9IChnbG9iYWxUaGlzIGFzIHsgV2ViU29ja2V0PzogdW5rbm93biB9KS5XZWJTb2NrZXRcclxuICBpZiAodHlwZW9mIGNhbmRpZGF0ZSAhPT0gJ2Z1bmN0aW9uJykgcmV0dXJuIG51bGxcclxuICBjb25zdCBDdG9yID0gY2FuZGlkYXRlIGFzIG5ldyAodXJsOiBzdHJpbmcpID0+IFJhd1NvY2tldFxyXG4gIHJldHVybiAodXJsOiBzdHJpbmcpOiBSYXdTb2NrZXQgPT4gbmV3IEN0b3IodXJsKVxyXG59XHJcblxyXG4vKipcclxuICogXHU1M0Q2XHU1NzMwXHU1NzQwXHU5MUNDXHU3Njg0IGhvc3Q6cG9ydFx1RkYwOFx1NjVFNVx1NUZEN1x1OTFDQ1x1NTNFQVx1NTFGQVx1NzNCMFx1OEZEOVx1NEUyQVx1RkYwQ1x1NEUwRFx1NTFGQVx1NzNCMCB0b2tlblx1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gdXJsIFx1NUI4Q1x1NjU3NFx1NTczMFx1NTc0MFx1MzAwMlxyXG4gKiBAcmV0dXJucyBob3N0OnBvcnRcdUZGMUJcdTg5RTNcdTY3OTBcdTRFMERcdTUxRkFcdTY3NjVcdThGRDRcdTU2REVcdTUzOUZcdTY1ODdcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIGhvc3RPZih1cmw6IHN0cmluZyk6IHN0cmluZyB7XHJcbiAgdHJ5IHtcclxuICAgIHJldHVybiBuZXcgVVJMKHVybCkuaG9zdFxyXG4gIH0gY2F0Y2gge1xyXG4gICAgcmV0dXJuIHVybFxyXG4gIH1cclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NjI4QSB0b2tlbiBcdTYyRkNcdThGREJcdTU3MzBcdTU3NDBcdTY3RTVcdThCRTJcdTUzQzJcdTY1NzBcdUZGMDhXZWJTb2NrZXQgXHU2Q0ExXHU2Q0Q1XHU1RTI2XHU4MUVBXHU1QjlBXHU0RTQ5XHU4QkY3XHU2QzQyXHU1OTM0XHVGRjA5XHUzMDAyXHJcbiAqIEBwYXJhbSB3c1VybCBXUyBcdTU3MzBcdTU3NDBcdTMwMDJcclxuICogQHBhcmFtIHRva2VuIFx1OEJCRlx1OTVFRVx1NEVFNFx1NzI0Q1x1RkYxQlx1N0E3QVx1NEUzMlx1NEUwRFx1NjJGQ1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTYyRkNcdTU5N0RcdTc2ODRcdTU3MzBcdTU3NDBcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIHdpdGhUb2tlbih3c1VybDogc3RyaW5nLCB0b2tlbjogc3RyaW5nKTogc3RyaW5nIHtcclxuICBjb25zdCBjbGVhbiA9IHdzVXJsLnRyaW0oKVxyXG4gIGlmICh0b2tlbiA9PT0gJycpIHJldHVybiBjbGVhblxyXG4gIHJldHVybiBgJHtjbGVhbn0ke2NsZWFuLmluY2x1ZGVzKCc/JykgPyAnJicgOiAnPyd9YWNjZXNzX3Rva2VuPSR7ZW5jb2RlVVJJQ29tcG9uZW50KHRva2VuKX1gXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTUyMUJcdTVFRkEgT25lQm90IFx1NEU4Qlx1NEVGNlx1NUJBMlx1NjIzN1x1N0FFRlx1MzAwMlxyXG4gKiBAcGFyYW0gb3B0aW9ucyBcdTg5QzEgRXZlbnRDbGllbnRPcHRpb25zXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NEU4Qlx1NEVGNlx1NUJBMlx1NjIzN1x1N0FFRlx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIGNyZWF0ZUV2ZW50Q2xpZW50KG9wdGlvbnM6IEV2ZW50Q2xpZW50T3B0aW9ucyk6IEV2ZW50Q2xpZW50IHtcclxuICBjb25zdCBub3cgPSBvcHRpb25zLm5vdyA/PyBEYXRlLm5vd1xyXG4gIGNvbnN0IGxvZyA9IG9wdGlvbnMubG9nXHJcbiAgY29uc3QgcmV0cnlCYXNlTXMgPSBNYXRoLm1heCgwLCBvcHRpb25zLnJldHJ5QmFzZU1zID8/IDUwMDApXHJcbiAgY29uc3QgcmV0cnlNYXhNcyA9IE1hdGgubWF4KHJldHJ5QmFzZU1zLCBvcHRpb25zLnJldHJ5TWF4TXMgPz8gNjBfMDAwKVxyXG4gIGNvbnN0IHByb2JlTXMgPSBNYXRoLm1heCgxLCBvcHRpb25zLnByb2JlTXMgPz8gMzBfMDAwKVxyXG4gIGNvbnN0IGNvbm5lY3RUaW1lb3V0TXMgPSBNYXRoLm1heCgxLCBvcHRpb25zLmNvbm5lY3RUaW1lb3V0TXMgPz8gMTBfMDAwKVxyXG4gIGNvbnN0IHdhaXQgPSBvcHRpb25zLndhaXQgPz8gZGVmYXVsdFdhaXRcclxuICBjb25zdCBmYWN0b3J5OiBTb2NrZXRGYWN0b3J5IHwgbnVsbCA9IG9wdGlvbnMuc29ja2V0ID8/IGRlZmF1bHRTb2NrZXRGYWN0b3J5KClcclxuXHJcbiAgbGV0IHN0YXJ0ZWQgPSBmYWxzZVxyXG4gIGxldCBzdG9wcGVkID0gZmFsc2VcclxuICBsZXQgY29ubmVjdGVkID0gZmFsc2VcclxuICBsZXQgYXR0ZW1wdHMgPSAwXHJcbiAgLyoqIG9uUmVhZHkgXHU2NjJGXHU1NDI2XHU1REYyXHU4OUU2XHU1M0QxXHU4RkM3XHVGRjFBXHU4OUU2XHU1M0QxXHU4RkM3XHU0RTRCXHU1NDBFXHVGRjBDXHUzMDBDXHU2Mzg5XHU3RUJGXHUyMTkyXHU1MThEXHU4RkRFXHU0RTBBXHUzMDBEXHU2MjREXHU3Qjk3IG9uUmVjb25uZWN0XHVGRjA4XHU4MDBDXHU0RTBEXHU2NjJGXHU3QjJDXHU0RTAwXHU2QjIxXHU1QzMxXHU3RUVBXHVGRjA5XHUzMDAyICovXHJcbiAgbGV0IGV2ZXJSZWFkeSA9IGZhbHNlXHJcbiAgbGV0IHdhcm5lZE5vVXJsID0gZmFsc2VcclxuICAvKiogXHU1REYyXHU3RUNGXHU0RTNBXHU1NEVBXHU0RTJBXHU1NzMwXHU1NzQwXHU1NDRBXHU4RkM3XHUzMDBDXHU4RkRFXHU0RTBEXHU0RTBBXHUzMDBEXHVGRjFBXHU1NDBDXHU0RTAwXHU1NzMwXHU1NzQwXHU3Njg0XHU4RkRFXHU3RUVEXHU1OTMxXHU4RDI1XHU1M0VBXHU1NDRBXHU4QjY2XHU0RTAwXHU2QjIxXHVGRjBDXHU5MDdGXHU1MTREXHU5MDAwXHU5MDdGXHU1QzAxXHU5ODc2XHU1NDBFXHU2QkNGXHU1MjA2XHU5NDlGXHU1MjM3XHU0RTAwXHU2NzYxXHUzMDAyICovXHJcbiAgbGV0IHdhcm5lZEZhaWxIb3N0ID0gJydcclxuICBsZXQgY29uc2VjdXRpdmVGYWlscyA9IDBcclxuICBsZXQgbG9vcERvbmU6IFByb21pc2U8dm9pZD4gPSBQcm9taXNlLnJlc29sdmUoKVxyXG4gIC8qKiBcdTY4QzBcdTZENEJcdTUyMzBcdTYzODlcdTdFQkZcdTc2ODRcdTY1RjZcdTUyM0JcdUZGMUJudWxsIFx1ODg2OFx1NzkzQVx1NUY1M1x1NTI0RFx1NTcyOFx1N0VCRlx1NjIxNlx1NEVDRVx1NkNBMVx1OEZERVx1NEUwQVx1OEZDN1x1MzAwMiAqL1xyXG4gIGxldCBkaXNjb25uZWN0ZWRBdDogbnVtYmVyIHwgbnVsbCA9IG51bGxcclxuICAvKiogXHU1RjUzXHU1MjREXHU4RkRFXHU2M0E1XHVGRjFCXHU3NjdCXHU5NTE5XHU1M0Y3XHU2NUY2XHU4OTgxXHU0RUNFXHU2RDg4XHU2MDZGXHU1NkRFXHU4QzAzXHU5MUNDXHU2MjhBXHU1QjgzXHU1MTczXHU2Mzg5XHUzMDAyICovXHJcbiAgbGV0IGN1cnJlbnQ6IFJhd1NvY2tldCB8IG51bGwgPSBudWxsXHJcbiAgLyoqIHN0b3AgXHU2NUY2XHU2NTNFXHU4ODRDXHU2MjQwXHU2NzA5XHU1NzI4XHU3QjQ5XHU3Njg0XHU5MDAwXHU5MDdGIC8gXHU2M0EyXHU2RDRCXHUzMDAyICovXHJcbiAgbGV0IHJlbGVhc2U6ICgpID0+IHZvaWQgPSAoKSA9PiB7fVxyXG4gIGNvbnN0IHN0b3BTaWduYWwgPSBuZXcgUHJvbWlzZTx2b2lkPigocmVzb2x2ZSkgPT4ge1xyXG4gICAgcmVsZWFzZSA9IHJlc29sdmVcclxuICB9KVxyXG5cclxuICAvKipcclxuICAgKiBcdTdCNDlcdTVGODVcdUZGMENcdTRGNDYgc3RvcCBcdTRGMThcdTUxNDhcdUZGMUFcdTUwNUNcdTVCQTJcdTYyMzdcdTdBRUZcdTRFMERcdTVGQzVcdTdCNDlcdTVCOENcdTkwMDBcdTkwN0ZcdTMwMDJcclxuICAgKiBAcGFyYW0gbXMgXHU2NzJDXHU2NzY1XHU4OTgxXHU3QjQ5XHU1OTFBXHU0RTQ1XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICovXHJcbiAgYXN5bmMgZnVuY3Rpb24gd2FpdE9yU3RvcChtczogbnVtYmVyKTogUHJvbWlzZTx2b2lkPiB7XHJcbiAgICBhd2FpdCBQcm9taXNlLnJhY2UoW3dhaXQobXMpLCBzdG9wU2lnbmFsXSlcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NTkwNFx1NzQwNlx1NEUwMFx1Njc2MVx1NjNBOFx1OTAwMVx1RkYxQUpTT04gXHUyMTkyIFx1NEU4Qlx1NEVGNiBcdTIxOTIgb25FdmVudFx1MzAwMlx1OTc1RSBKU09OXHUzMDAxXHU5NzVFXHU0RThCXHU0RUY2XHUzMDAxXHU3NjdCXHU5NTE5XHU1M0Y3XHU5MEZEXHU1QzMxXHU1NzMwXHU0RTIyXHU1RjAzXHUzMDAyXHJcbiAgICogQHBhcmFtIGRhdGEgXHU0RTAwXHU1RTI3XHU1MzlGXHU2NTg3XHVGRjA4XHU1M0VBXHU1M0VGXHU4MEZEXHU2NjJGXHU2NTg3XHU2NzJDXHU1RTI3XHVGRjBDXHU0RThDXHU4RkRCXHU1MjM2XHU1RTI3XHU3NkY0XHU2M0E1XHU0RTIyXHVGRjA5XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU4QkU1XHU0RThCXHU0RUY2XHU2NjJGXHU1NDI2XHU4QkMxXHU2NjBFXHU0RTg2XHU3NjdCXHU1RjU1XHU1M0Y3XHU2QjYzXHU3ODZFXHVGRjA4c2VsZl9pZCBcdTRFMEVcdTY3MUZcdTY3MUJcdTRFMDBcdTgxRjRcdUZGMDlcdTIwMTRcdTIwMTRvblJlYWR5IC8gb25SZWNvbm5lY3QgXHU3Njg0XHU4OUU2XHU1M0QxXHU0RjlEXHU2MzZFXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gaGFuZGxlTWVzc2FnZShkYXRhOiB1bmtub3duKTogYm9vbGVhbiB7XHJcbiAgICBpZiAodHlwZW9mIGRhdGEgIT09ICdzdHJpbmcnKSByZXR1cm4gZmFsc2VcclxuICAgIGxldCBwYXJzZWQ6IHVua25vd25cclxuICAgIHRyeSB7XHJcbiAgICAgIHBhcnNlZCA9IEpTT04ucGFyc2UoZGF0YSlcclxuICAgIH0gY2F0Y2gge1xyXG4gICAgICBsb2c/Lndhcm4oJ09uZUJvdCBcdTYzQThcdTY3NjVcdTc2ODRcdTRFMERcdTY2MkYgSlNPTlx1RkYwQ1x1NURGMlx1NEUyMlx1NUYwMycpXHJcbiAgICAgIHJldHVybiBmYWxzZVxyXG4gICAgfVxyXG4gICAgaWYgKHBhcnNlZCA9PT0gbnVsbCB8fCB0eXBlb2YgcGFyc2VkICE9PSAnb2JqZWN0JyB8fCBBcnJheS5pc0FycmF5KHBhcnNlZCkpIHJldHVybiBmYWxzZVxyXG4gICAgY29uc3QgZXYgPSBwYXJzZWQgYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj5cclxuICAgIC8vIGVjaG8gXHU2NjJGIFdTIFx1NTJBOFx1NEY1Q1x1NTRDRFx1NUU5NFx1RkYwOFx1NUMwNlx1Njc2NVx1NTcyOCBXUyBcdTRFMEFcdThDMDNcdTUyQThcdTRGNUNcdTYyNERcdTY3MDlcdUZGMDlcdUZGMENcdTRFMERcdTY2MkZcdTRFOEJcdTRFRjZcclxuICAgIGlmICh0eXBlb2YgZXYuZWNobyA9PT0gJ3N0cmluZycgJiYgZXYuZWNobyAhPT0gJycpIHJldHVybiBmYWxzZVxyXG4gICAgaWYgKHR5cGVvZiBldi5wb3N0X3R5cGUgIT09ICdzdHJpbmcnKSByZXR1cm4gZmFsc2VcclxuXHJcbiAgICBjb25zdCBleHBlY3RlZCA9IChvcHRpb25zLmV4cGVjdFVpbiA/PyAnJykudHJpbSgpXHJcbiAgICBjb25zdCBzZWxmID0gZXYuc2VsZl9pZFxyXG4gICAgaWYgKGV4cGVjdGVkICE9PSAnJyAmJiBzZWxmICE9PSB1bmRlZmluZWQgJiYgc2VsZiAhPT0gbnVsbCAmJiBTdHJpbmcoc2VsZikgIT09IGV4cGVjdGVkKSB7XHJcbiAgICAgIGxvZz8uZXJyb3IoYE9uZUJvdCBcdTc2N0JcdTk1MTlcdTUzRjdcdUZGMUFcdTRFOEJcdTRFRjYgc2VsZl9pZD0ke1N0cmluZyhzZWxmKX1cdUZGMENcdTY3MUZcdTY3MUIgJHtleHBlY3RlZH1cdTMwMDJcdTY1QURcdTVGMDBcdThGREVcdTYzQTVcdTVFNzZcdTRFMjJcdTVGMDNcdThCRTVcdTRFOEJcdTRFRjZgKVxyXG4gICAgICAvLyBcdTYzMDlcdTY3MDBcdTk1N0ZcdTkwMDBcdTkwN0ZcdTkxQ0RcdThCRDVcdUZGMUFcdTRFM0JcdTRFQkFcdTYzNjJcdTU2REVcdTZCNjNcdTc4NkVcdTc2N0JcdTVGNTVcdTUzRjdcdTU0MEVcdTgwRkRcdTgxRUFcdTYxMDhcclxuICAgICAgY29uc2VjdXRpdmVGYWlscyA9IDk5XHJcbiAgICAgIHRyeSB7XHJcbiAgICAgICAgY3VycmVudD8uY2xvc2UoKVxyXG4gICAgICB9IGNhdGNoIHtcclxuICAgICAgICAvLyBcdTVERjJcdTY1QURcdTVGMDBcclxuICAgICAgfVxyXG4gICAgICByZXR1cm4gZmFsc2VcclxuICAgIH1cclxuICAgIG9wdGlvbnMub25FdmVudChldiBhcyBPbmVib3RFdmVudClcclxuICAgIC8vIFx1NzY3Qlx1NUY1NVx1NTNGN1x1NjgzOFx1NUJGOVx1OTAxQVx1OEZDN1x1NzY4NFx1NTIyNFx1NjM2RVx1RkYxQVx1NkNBMVx1OTE0RCBleHBlY3RVaW4gXHU2NUUwXHU5NzAwXHU2ODM4XHU1QkY5XHVGRjFCXHU5MTREXHU0RTg2XHU1QzMxXHU4OTgxXHU2NzA5XHU0RTAwXHU2NzYxIHNlbGZfaWQgXHU1QkY5XHU1Rjk3XHU0RTBBXHU3Njg0XHU0RThCXHU0RUY2XHJcbiAgICAvLyBcdUZGMDhcdTZDQTFcdTVFMjYgc2VsZl9pZCBcdTc2ODRcdTRFOEJcdTRFRjZcdTcxNjdcdTVFMzhcdTYyOTVcdTdFRDkgb25FdmVudFx1RkYwQ1x1NEY0Nlx1OEJDMVx1NjYwRVx1NEUwRFx1NEU4Nlx1NzY3Qlx1NUY1NVx1NTNGN1x1RkYwQ1x1NUMzMVx1N0VFQVx1N0VFN1x1N0VFRFx1N0I0OVx1RkYwOVxyXG4gICAgcmV0dXJuIGV4cGVjdGVkID09PSAnJyB8fCAoc2VsZiAhPT0gdW5kZWZpbmVkICYmIHNlbGYgIT09IG51bGwpXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdThGREVcdTRFMDBcdTZCMjFcdTVFNzZcdTdCNDlcdTUyMzBcdTVCODNcdTUxNzNcdTk1RURcdUZGMDhcdTVFRkFcdThGREVcdTU5MzFcdThEMjVcdTRFNUZcdTU3MjhcdThGRDlcdTY3NjEgcHJvbWlzZSBcdTkxQ0NcdTY1MzZcdTVDM0VcdUZGMDlcdTMwMDJcclxuICAgKiBAcGFyYW0gdGFyZ2V0IFx1OEZERVx1NjNBNVx1NzZFRVx1NjgwN1x1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1OEZERVx1NjNBNVx1NTE3M1x1OTVFRFx1NTQwRSByZXNvbHZlXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gY29ubmVjdE9uY2UobWFrZTogU29ja2V0RmFjdG9yeSwgdGFyZ2V0OiBHYXRld2F5VGFyZ2V0KTogUHJvbWlzZTx2b2lkPiB7XHJcbiAgICByZXR1cm4gbmV3IFByb21pc2U8dm9pZD4oKHJlc29sdmUpID0+IHtcclxuICAgICAgY29uc3QgdXJsID0gd2l0aFRva2VuKHRhcmdldC53c1VybCwgdGFyZ2V0LndzVG9rZW4pXHJcbiAgICAgIGxldCBzb2NrOiBSYXdTb2NrZXRcclxuICAgICAgdHJ5IHtcclxuICAgICAgICBzb2NrID0gbWFrZSh1cmwpXHJcbiAgICAgIH0gY2F0Y2ggKGVycikge1xyXG4gICAgICAgIGxvZz8ud2FybihgT25lQm90IFdTIFx1NTczMFx1NTc0MFx1NEUwRFx1NTQwOFx1NkNENVx1RkYwQ1x1NjVFMFx1NkNENVx1OEZERVx1NjNBNVx1RkYxQSR7ZXJyIGluc3RhbmNlb2YgRXJyb3IgPyBlcnIubWVzc2FnZSA6IFN0cmluZyhlcnIpfWApXHJcbiAgICAgICAgY29uc2VjdXRpdmVGYWlscyArPSAxXHJcbiAgICAgICAgcmVzb2x2ZSgpXHJcbiAgICAgICAgcmV0dXJuXHJcbiAgICAgIH1cclxuICAgICAgY3VycmVudCA9IHNvY2tcclxuICAgICAgbGV0IHNldHRsZWQgPSBmYWxzZVxyXG4gICAgICBsZXQgb3BlbmVkID0gZmFsc2VcclxuICAgICAgLyoqIFx1NjcyQ1x1NkIyMVx1OEZERVx1NjNBNVx1NjYyRlx1NTQyNlx1NURGMlx1OTAxQVx1OEZDN1x1NzY3Qlx1NUY1NVx1NTNGN1x1NjgzOFx1NUJGOVx1RkYwOFx1NkNBMVx1OTE0RCBleHBlY3RVaW4gXHU2NUY2XHU1RUZBXHU4RkRFXHU1MzczXHU4OUM2XHU0RTNBXHU5MDFBXHU4RkM3XHVGRjA5XHUzMDAyICovXHJcbiAgICAgIGxldCB2ZXJpZmllZCA9IChvcHRpb25zLmV4cGVjdFVpbiA/PyAnJykudHJpbSgpID09PSAnJ1xyXG5cclxuICAgICAgLyoqXHJcbiAgICAgICAqIFx1OEZERVx1NjNBNVx1NUMzMVx1N0VFQVx1RkYwOFx1NzY3Qlx1NUY1NVx1NTNGN1x1NjgzOFx1NUJGOVx1OTAxQVx1OEZDN1x1NjI0RFx1N0I5N1x1RkYwOVx1RkYxQVx1OTk5Nlx1NkIyMVx1ODlFNlx1NTNEMSBvblJlYWR5XHVGRjFCXHU0RTRCXHU1NDBFXHU2QkNGXHU2QjIxXHUzMDBDXHU2Mzg5XHU3RUJGXHUyMTkyXHU1MThEXHU4RkRFXHU0RTBBXHUzMDBEXHU4OUU2XHU1M0QxIG9uUmVjb25uZWN0XHUzMDAyXHJcbiAgICAgICAqIFx1NjgzOFx1NUJGOVx1OTAxQVx1OEZDN1x1NTI0RFx1N0VERFx1NEUwRFx1ODlFNlx1NTNEMVx1MjAxNFx1MjAxNFx1OEZERVx1NzY4NFx1NEUwRFx1NjYyRlx1NTJBOVx1NjI0Qlx1ODFFQVx1NURGMVx1NzY4NFx1NTNGN1x1NjVGNlx1RkYwQ1x1NEUwQVx1NUM0Mlx1NEUwRFx1OEJFNVx1NjM2RVx1NkI2NFx1NjJDOVx1NTM4Nlx1NTNGMlx1RkYwOFx1ODg0Q1x1NEUzQVx1ODg2OCBTLTAxXHVGRjA5XHUzMDAyXHJcbiAgICAgICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAgICAgKi9cclxuICAgICAgY29uc3QgbWFya1JlYWR5ID0gKCk6IHZvaWQgPT4ge1xyXG4gICAgICAgIGNvbnN0IGF0ID0gbm93KClcclxuICAgICAgICBpZiAoIWV2ZXJSZWFkeSkge1xyXG4gICAgICAgICAgZXZlclJlYWR5ID0gdHJ1ZVxyXG4gICAgICAgICAgbG9nPy5pbmZvKGBPbmVCb3QgXHU0RThCXHU0RUY2XHU4RkRFXHU2M0E1XHU1REYyXHU1RUZBXHU3QUNCXHVGRjFBJHtob3N0T2YodGFyZ2V0LndzVXJsKX1gKVxyXG4gICAgICAgICAgb3B0aW9ucy5vblJlYWR5Py4oKVxyXG4gICAgICAgICAgcmV0dXJuXHJcbiAgICAgICAgfVxyXG4gICAgICAgIGNvbnN0IGZyb20gPSBkaXNjb25uZWN0ZWRBdFxyXG4gICAgICAgIGlmIChmcm9tICE9PSBudWxsKSB7XHJcbiAgICAgICAgICBsb2c/LmluZm8oYE9uZUJvdCBcdTRFOEJcdTRFRjZcdThGREVcdTYzQTVcdTVERjJcdTYwNjJcdTU5MERcdUZGMDhcdTY1QURcdTdFQkYgJHtNYXRoLnJvdW5kKChhdCAtIGZyb20pIC8gMTAwMCl9IFx1NzlEMlx1RkYwOWApXHJcbiAgICAgICAgICBvcHRpb25zLm9uUmVjb25uZWN0Py4oeyBmcm9tLCB0bzogYXQgfSlcclxuICAgICAgICB9XHJcbiAgICAgICAgZGlzY29ubmVjdGVkQXQgPSBudWxsXHJcbiAgICAgIH1cclxuXHJcbiAgICAgIC8qKiBcdTY1MzZcdTVDM0VcdUZGMUFcdTUzRUEgcmVzb2x2ZSBcdTRFMDBcdTZCMjFcdUZGMENcdTUwNUNcdTYzODlcdTVFRkFcdThGREVcdThEODVcdTY1RjZcdTVCOUFcdTY1RjZcdTU2NjhcdTMwMDIgKi9cclxuICAgICAgY29uc3QgZmluaXNoID0gKCk6IHZvaWQgPT4ge1xyXG4gICAgICAgIGlmIChzZXR0bGVkKSByZXR1cm5cclxuICAgICAgICBzZXR0bGVkID0gdHJ1ZVxyXG4gICAgICAgIGNsZWFyVGltZW91dCh0aW1lcilcclxuICAgICAgICBpZiAoY3VycmVudCA9PT0gc29jaykgY3VycmVudCA9IG51bGxcclxuICAgICAgICByZXNvbHZlKClcclxuICAgICAgfVxyXG5cclxuICAgICAgLy8gXHU1RUZBXHU4RkRFXHU4RDg1XHU2NUY2XHVGRjFBXHU2M0UxXHU2MjRCXHU0RTBEXHU1QjhDXHU1QzMxXHU2NUFEXHU2Mzg5XHVGRjBDXHU0RUE0XHU3RUQ5IGNsb3NlIFx1NjUzNlx1NUMzRVx1RkYwOFx1OTYzMlx1NkI2Mlx1NTM0QVx1OEZERVx1NjNBNVx1NjI4QVx1NUZBQVx1NzNBRlx1NjMwMlx1NkI3Qlx1RkYwOVxyXG4gICAgICBjb25zdCB0aW1lciA9IHNldFRpbWVvdXQoKCkgPT4ge1xyXG4gICAgICAgIGxvZz8ud2FybihgT25lQm90IFdTIFx1NUVGQVx1OEZERVx1OEQ4NVx1NjVGNlx1RkYwOCR7Y29ubmVjdFRpbWVvdXRNc31tc1x1RkYwOVx1RkYwQ1x1NjcyQ1x1OEY2RVx1NjUzRVx1NUYwM2ApXHJcbiAgICAgICAgdHJ5IHtcclxuICAgICAgICAgIHNvY2suY2xvc2UoKVxyXG4gICAgICAgIH0gY2F0Y2gge1xyXG4gICAgICAgICAgLy8gXHU1REYyXHU3RUNGXHU2QjdCXHU0RTg2XHJcbiAgICAgICAgfVxyXG4gICAgICB9LCBjb25uZWN0VGltZW91dE1zKVxyXG4gICAgICB0aW1lci51bnJlZj8uKClcclxuXHJcbiAgICAgIHNvY2suYWRkRXZlbnRMaXN0ZW5lcignb3BlbicsICgpID0+IHtcclxuICAgICAgICBjbGVhclRpbWVvdXQodGltZXIpXHJcbiAgICAgICAgb3BlbmVkID0gdHJ1ZVxyXG4gICAgICAgIGNvbm5lY3RlZCA9IHRydWVcclxuICAgICAgICBjb25zZWN1dGl2ZUZhaWxzID0gMFxyXG4gICAgICAgIC8vIFx1OEZERVx1NEUwQVx1OEZDN1x1NUMzMVx1NkUwNVx1NjM4OVx1NTQ0QVx1OEI2Nlx1OEJCMFx1NUZDNlx1RkYxQVx1NEVFNVx1NTQwRVx1NTE4RFx1NjM4OVx1N0VCRlx1NjYyRlx1NjVCMFx1NEUwMFx1OEY2RVx1NjU0NVx1OTY5Q1x1RkYwQ1x1NTAzQ1x1NUY5N1x1NTE4RFx1NTQ0QVx1OEI2Nlx1NEUwMFx1NkIyMVxyXG4gICAgICAgIHdhcm5lZEZhaWxIb3N0ID0gJydcclxuICAgICAgICAvLyBcdTZDQTFcdTkxNEQgZXhwZWN0VWluIFx1NjVGNlx1NjVFMFx1NEVDRVx1NjgzOFx1NUJGOVx1RkYwQ1x1NUVGQVx1OEZERVx1NTM3M1x1ODlDNlx1NEUzQVx1NUMzMVx1N0VFQVx1RkYxQlx1OTE0RFx1NEU4Nlx1NUMzMVx1N0I0OVx1N0IyQ1x1NEUwMFx1Njc2MSBzZWxmX2lkIFx1NUJGOVx1NUY5N1x1NEUwQVx1NzY4NFx1NEU4Qlx1NEVGNlxyXG4gICAgICAgIGlmICh2ZXJpZmllZCkgbWFya1JlYWR5KClcclxuICAgICAgfSlcclxuXHJcbiAgICAgIHNvY2suYWRkRXZlbnRMaXN0ZW5lcignbWVzc2FnZScsIChldmVudCkgPT4ge1xyXG4gICAgICAgIGlmICghb3BlbmVkKSByZXR1cm5cclxuICAgICAgICAvLyBcdTc2N0JcdTVGNTVcdTUzRjdcdTY4MzhcdTVCRjlcdTkwMUFcdThGQzdcdTc2ODRcdTdCMkNcdTRFMDBcdTY3NjFcdTRFOEJcdTRFRjZcdTYyNERcdTg5RTZcdTUzRDFcdTVDMzFcdTdFRUFcdUZGMUJcdTc2N0JcdTk1MTlcdTUzRjdcdUZGMDhcdTY4MzhcdTVCRjlcdTRFMERcdTkwMUFcdThGQzdcdUZGMDlcdTU3MjggaGFuZGxlTWVzc2FnZSBcdTkxQ0NcdTY1QURcdTVGMDBcclxuICAgICAgICBpZiAoaGFuZGxlTWVzc2FnZShldmVudC5kYXRhKSAmJiAhdmVyaWZpZWQpIHtcclxuICAgICAgICAgIHZlcmlmaWVkID0gdHJ1ZVxyXG4gICAgICAgICAgbWFya1JlYWR5KClcclxuICAgICAgICB9XHJcbiAgICAgIH0pXHJcblxyXG4gICAgICBzb2NrLmFkZEV2ZW50TGlzdGVuZXIoJ2Vycm9yJywgKCkgPT4ge1xyXG4gICAgICAgIGlmIChvcGVuZWQpIHJldHVyblxyXG4gICAgICAgIC8vIFx1NTQwQ1x1NEUwMFx1NkIyMVx1NjU0NVx1OTY5Q1x1NTNFQVx1NTQ0QVx1OEI2Nlx1NEUwMFx1Njc2MVx1RkYxQVx1OTAwMFx1OTA3Rlx1NUMwMVx1OTg3Nlx1NTQwRVx1NkJDRlx1OEY2RVx1OTBGRFx1NTIzNyB3YXJuIFx1NEYxQVx1NjI4QVx1OTc2Mlx1Njc3Rlx1NTQ4Q1x1N0VDOFx1N0FFRlx1NTIzN1x1NkVFMVx1RkYwQ1xyXG4gICAgICAgIC8vIFx1NjM5Mlx1OTY5Q1x1ODk4MVx1NzY4NFx1OTFDRFx1NTkwRFx1NEZFMVx1NjA2Rlx1OTY0RFx1N0VBN1x1NTIzMCBkZWJ1Z1x1RkYwOFx1OTc2Mlx1Njc3Rlx1NjMwOVx1N0VBN1x1NTIyQlx1OEZDN1x1NkVFNFx1NEVDRFx1NzcwQlx1NUY5N1x1NTIzMFx1RkYwOVxyXG4gICAgICAgIGNvbnN0IGhvc3QgPSBob3N0T2YodGFyZ2V0LndzVXJsKVxyXG4gICAgICAgIGlmICh3YXJuZWRGYWlsSG9zdCAhPT0gaG9zdCkge1xyXG4gICAgICAgICAgd2FybmVkRmFpbEhvc3QgPSBob3N0XHJcbiAgICAgICAgICBsb2c/Lndhcm4oYE9uZUJvdCBXUyBcdThGREVcdTRFMERcdTRFMEFcdUZGMUEke2hvc3R9XHVGRjA4XHU4MUVBXHU1MkE4XHU5MUNEXHU4QkQ1XHU0RTJEXHVGRjBDXHU1NDBDXHU0RTAwXHU1NzMwXHU1NzQwXHU4RkRFXHU3RUVEXHU1OTMxXHU4RDI1XHU0RTBEXHU1MThEXHU5MUNEXHU1OTBEXHU1NDRBXHU4QjY2XHVGRjA5YClcclxuICAgICAgICB9IGVsc2Uge1xyXG4gICAgICAgICAgbG9nPy5kZWJ1ZyhgT25lQm90IFdTIFx1NEVDRFx1OEZERVx1NEUwRFx1NEUwQVx1RkYxQSR7aG9zdH1cdUZGMDhcdTdCMkMgJHtjb25zZWN1dGl2ZUZhaWxzICsgMX0gXHU2QjIxXHU1OTMxXHU4RDI1XHVGRjA5YClcclxuICAgICAgICB9XHJcbiAgICAgICAgLy8gXHU2M0UxXHU2MjRCXHU4OEFCXHU2MkQyXHVGRjA4dG9rZW4gXHU0RTBEXHU1QkY5XHVGRjA5XHU2NUY2XHU2NzA5XHU3Njg0XHU1QjlFXHU3M0IwXHU1M0VBXHU1M0QxIGVycm9yIFx1NEUwRFx1NTNEMSBjbG9zZVx1RkYxQVxyXG4gICAgICAgIC8vIFx1NEUzQlx1NTJBOFx1NjUzNlx1NUMzRVx1RkYwQ1x1OEJBOVx1NEUzQlx1NUZBQVx1NzNBRlx1NzE2N1x1NUUzOFx1OTAwMFx1OTA3Rlx1OTFDRFx1OEJENVx1RkYwQ1x1NTIyQlx1NTcyOFx1OEZEOVx1Njc2MVx1NkI3Qlx1OEZERVx1NjNBNVx1NEUwQVx1NUU3Mlx1N0I0OVxyXG4gICAgICAgIHRyeSB7XHJcbiAgICAgICAgICBzb2NrLmNsb3NlKClcclxuICAgICAgICB9IGNhdGNoIHtcclxuICAgICAgICAgIC8vIFx1NURGMlx1N0VDRlx1NkI3Qlx1NEU4NlxyXG4gICAgICAgIH1cclxuICAgICAgICBmaW5pc2goKVxyXG4gICAgICB9KVxyXG5cclxuICAgICAgc29jay5hZGRFdmVudExpc3RlbmVyKCdjbG9zZScsICgpID0+IHtcclxuICAgICAgICBpZiAob3BlbmVkKSB7XHJcbiAgICAgICAgICBvcGVuZWQgPSBmYWxzZVxyXG4gICAgICAgICAgY29ubmVjdGVkID0gZmFsc2VcclxuICAgICAgICAgIGRpc2Nvbm5lY3RlZEF0ID0gbm93KClcclxuICAgICAgICB9IGVsc2Uge1xyXG4gICAgICAgICAgY29uc2VjdXRpdmVGYWlscyArPSAxXHJcbiAgICAgICAgfVxyXG4gICAgICAgIGZpbmlzaCgpXHJcbiAgICAgIH0pXHJcblxyXG4gICAgICAvLyBcdTUwNUNcdTY3M0FcdTUxNUNcdTVFOTVcdUZGMUFcdTY3RDBcdTRFOUJcdTU5MzFcdThEMjVcdThERUZcdTVGODRcdUZGMDhcdTYzRTFcdTYyNEJcdTg4QUJcdTYyRDJcdTU0MEVcdThGREVcdTYzQTVcdTg4QUJcdTYzOTBcdTY1QURcdUZGMDlcdTRFMERcdTRGRERcdThCQzFcdTg5RTZcdTUzRDEgY2xvc2VcdUZGMENcclxuICAgICAgLy8gXHU3QjQ5XHU1QjgzXHU1QzMxXHU3QjQ5XHU2MjEwXHU0RTg2XHU2MzAyXHU2QjdCXHUyMDE0XHUyMDE0c3RvcCBcdTY1RjZcdTRFM0JcdTUyQThcdTY1MzZcdTVDM0VcdUZGMENcdThCQTlcdTRFM0JcdTVGQUFcdTczQUZcdTgwRkRcdTkwMDBcdTUxRkFcclxuICAgICAgdm9pZCBzdG9wU2lnbmFsLnRoZW4oKCkgPT4ge1xyXG4gICAgICAgIHRyeSB7XHJcbiAgICAgICAgICBzb2NrLmNsb3NlKClcclxuICAgICAgICB9IGNhdGNoIHtcclxuICAgICAgICAgIC8vIFx1NURGMlx1NjVBRFx1NUYwMFxyXG4gICAgICAgIH1cclxuICAgICAgICBmaW5pc2goKVxyXG4gICAgICB9KVxyXG4gICAgfSlcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NEUzQlx1NUZBQVx1NzNBRlx1RkYxQVx1OEJGQlx1NTczMFx1NTc0MCBcdTIxOTIgXHU4RkRFIFx1MjE5MiBcdTdCNDlcdTVCODNcdTY1QUQgXHUyMTkyIFx1OTAwMFx1OTA3RiBcdTIxOTIgXHU1MThEXHU2NzY1XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICovXHJcbiAgYXN5bmMgZnVuY3Rpb24gbG9vcChtYWtlOiBTb2NrZXRGYWN0b3J5KTogUHJvbWlzZTx2b2lkPiB7XHJcbiAgICB3aGlsZSAoIXN0b3BwZWQpIHtcclxuICAgICAgY29uc3QgdGFyZ2V0ID0gb3B0aW9ucy5lbmRwb2ludCgpXHJcbiAgICAgIGlmICghdGFyZ2V0LndzVXJsKSB7XHJcbiAgICAgICAgaWYgKCF3YXJuZWROb1VybCkge1xyXG4gICAgICAgICAgd2FybmVkTm9VcmwgPSB0cnVlXHJcbiAgICAgICAgICBsb2c/Lndhcm4oJ1Nub3dMdW1hIFx1OTE0RFx1N0Y2RVx1OTFDQ1x1NkNBMVx1OEJGQlx1NTIzMCBPbmVCb3QgV1MgXHU1NzMwXHU1NzQwXHVGRjFBXHU2NjgyXHU2NUY2XHU2NTM2XHU0RTBEXHU1MjMwXHU1QjlFXHU2NUY2XHU0RThCXHU0RUY2XHVGRjBDXHU5MTREXHU3RjZFXHU2NTM5XHU1OTdEXHU1NDBFXHU0RjFBXHU4MUVBXHU1MkE4XHU2M0E1XHU0RTBBJylcclxuICAgICAgICB9XHJcbiAgICAgICAgYXdhaXQgd2FpdE9yU3RvcChwcm9iZU1zKVxyXG4gICAgICAgIGNvbnRpbnVlXHJcbiAgICAgIH1cclxuICAgICAgd2FybmVkTm9VcmwgPSBmYWxzZVxyXG4gICAgICBhdHRlbXB0cyArPSAxXHJcbiAgICAgIGF3YWl0IGNvbm5lY3RPbmNlKG1ha2UsIHRhcmdldClcclxuICAgICAgaWYgKHN0b3BwZWQpIGJyZWFrXHJcbiAgICAgIGNvbnN0IGJhY2tvZmYgPSBNYXRoLm1pbihyZXRyeU1heE1zLCByZXRyeUJhc2VNcyAqIDIgKiogTWF0aC5taW4oY29uc2VjdXRpdmVGYWlscywgMzApKVxyXG4gICAgICBhd2FpdCB3YWl0T3JTdG9wKGJhY2tvZmYpXHJcbiAgICB9XHJcbiAgfVxyXG5cclxuICByZXR1cm4ge1xyXG4gICAgc3RhcnQoKTogdm9pZCB7XHJcbiAgICAgIGlmIChzdGFydGVkKSByZXR1cm5cclxuICAgICAgc3RhcnRlZCA9IHRydWVcclxuICAgICAgaWYgKGZhY3RvcnkgPT09IG51bGwpIHtcclxuICAgICAgICBsb2c/LmVycm9yKCdcdTVGNTNcdTUyNEQgTm9kZSBcdTZDQTFcdTY3MDkgV2ViU29ja2V0IFx1NTE2OFx1NUM0MFx1NUJGOVx1OEM2MVx1RkYwQ09uZUJvdCBcdTRFOEJcdTRFRjZcdTYzQTVcdTUxNjVcdTRFMERcdTUzRUZcdTc1MjhcdUZGMDhcdTk3MDBcdTg5ODEgTm9kZSBcdTIyNjUgMjJcdUZGMDknKVxyXG4gICAgICAgIHJldHVyblxyXG4gICAgICB9XHJcbiAgICAgIGxvb3BEb25lID0gbG9vcChmYWN0b3J5KVxyXG4gICAgfSxcclxuXHJcbiAgICBhc3luYyBzdG9wKCk6IFByb21pc2U8dm9pZD4ge1xyXG4gICAgICBzdG9wcGVkID0gdHJ1ZVxyXG4gICAgICByZWxlYXNlKClcclxuICAgICAgdHJ5IHtcclxuICAgICAgICBjdXJyZW50Py5jbG9zZSgpXHJcbiAgICAgIH0gY2F0Y2gge1xyXG4gICAgICAgIC8vIFx1NURGMlx1NjVBRFx1NUYwMFxyXG4gICAgICB9XHJcbiAgICAgIGF3YWl0IGxvb3BEb25lXHJcbiAgICB9LFxyXG5cclxuICAgIHN0YXRlKCk6IHsgY29ubmVjdGVkOiBib29sZWFuOyBhdHRlbXB0czogbnVtYmVyIH0ge1xyXG4gICAgICByZXR1cm4geyBjb25uZWN0ZWQsIGF0dGVtcHRzIH1cclxuICAgIH0sXHJcbiAgfVxyXG59XHJcbiIsICIvLyBMdW1hIFx1MDBCNyBhZ2VudC1sb29wIFx1NzY4NFx1NEUzMlx1ODg0Q1x1OTYxRlx1NTIxN1x1MzAwMlxuLy9cbi8vIFx1NkJDRlx1NkIyMVx1NTUyNFx1OTE5Mlx1OTBGRFx1NEYxQVx1OEREMVx1NTkxQVx1OEY2RVx1NkEyMVx1NTc4QiArIFx1NURFNVx1NTE3N1x1RkYwQ1x1NTQwQ1x1NEUwMFx1NjVGNlx1NTIzQlx1NTNFQVx1NTE0MVx1OEJCOFx1NEUwMFx1NEUyQVx1NTUyNFx1OTE5Mlx1NTcyOFx1OEREMVx1RkYxQVxuLy8gXHU4RkQ5XHU2ODM3XHU0RTI0XHU2QjY1XHU0RTRCXHU5NUY0XHVGRjA4XHU2QkQ0XHU1OTgyXHUzMDBDXHU5NUVFXHU0RTg2XHU0RTNCXHU0RUJBXHUzMDBEXHU1NDhDXHUzMDBDXHU1RUZBXHU0RTg2XHU4QkEyXHU5NjA1XHUzMDBEXHVGRjA5XHU0RTBEXHU0RjFBXHU0RUE0XHU5NTE5XHVGRjBDXHU1QjlFXHU0RjUzXHU3MkI2XHU2MDAxXHU1OUNCXHU3RUM4XHU0RTAwXHU4MUY0XHUzMDAyXG4vLyBcdTU0MEVcdTY3NjVcdTc2ODRcdTU1MjRcdTkxOTJcdTYzOTJcdTk2MUZcdTdCNDlcdTVGODVcdUZGMENcdTk3NjJcdTY3N0ZcdTRFMEFcdTgwRkRcdTc3MEJcdTUyMzBcdTk2MUZcdTUyMTdcdTk1N0ZcdTVFQTZcdTMwMDJcblxuLyoqIFx1NEUzMlx1ODg0Q1x1OTYxRlx1NTIxN1x1RkYxQXB1c2ggXHU3QUNCXHU1MzczXHU4RkQ0XHU1NkRFXHVGRjBDXHU0RUZCXHU1MkExXHU2MzA5XHU1MTY1XHU5NjFGXHU5ODdBXHU1RThGXHU5MDEwXHU0RTJBXHU4REQxXHU1QjhDXHUzMDAyICovXG5leHBvcnQgaW50ZXJmYWNlIFNlcmlhbFF1ZXVlIHtcbiAgLyoqIFx1NjM5Mlx1NEUwMFx1NEUyQVx1NEVGQlx1NTJBMVx1RkYxQlx1NTE4NVx1OTBFOFx1ODFFQVx1NTJBOFx1NUYwMFx1NTlDQiBkcmFpblx1MzAwMiAqL1xuICBwdXNoKHRhc2s6ICgpID0+IFByb21pc2U8dm9pZD4pOiB2b2lkXG4gIC8qKiBcdTYzOTJcdTk2MUZcdTRFMkQgKyBcdTZCNjNcdTU3MjhcdThERDFcdTc2ODRcdTRFRkJcdTUyQTFcdTY1NzBcdUZGMDhcdTdBN0FcdTk1RjJcdTRFM0EgMFx1RkYwOVx1MzAwMiAqL1xuICBzaXplKCk6IG51bWJlclxuICAvKiogXHU3QjQ5XHU5NjFGXHU1MjE3XHU1RjdCXHU1RTk1XHU3QTdBXHU5NUYyXHUzMDAyICovXG4gIGlkbGUoKTogUHJvbWlzZTx2b2lkPlxufVxuXG4vKipcbiAqIFx1NUVGQVx1NEUwMFx1NEUyQVx1NEUzMlx1ODg0Q1x1OTYxRlx1NTIxN1x1MzAwMlxuICogQHJldHVybnMgXHU5NjFGXHU1MjE3XHU1QjlFXHU0RjhCXHUzMDAyXG4gKi9cbmV4cG9ydCBmdW5jdGlvbiBjcmVhdGVTZXJpYWxRdWV1ZSgpOiBTZXJpYWxRdWV1ZSB7XG4gIC8qKiBcdTVGODVcdThERDFcdTRFRkJcdTUyQTFcdUZGMENcdTUxNDhcdThGREJcdTUxNDhcdTUxRkFcdTMwMDIgKi9cbiAgY29uc3QgcGVuZGluZzogKCgpID0+IFByb21pc2U8dm9pZD4pW10gPSBbXVxuICAvKiogXHU2NjJGXHU1NDI2XHU1REYyXHU3RUNGXHU2NzA5XHU0RTAwXHU0RTJBIGRyYWluIFx1NTcyOFx1OEREMVx1MzAwMiAqL1xuICBsZXQgcnVubmluZyA9IGZhbHNlXG4gIC8qKiBpZGxlKCkgXHU3Njg0XHU3QjQ5XHU1Rjg1XHU4MDA1XHVGRjBDXHU5NjFGXHU1MjE3XHU3QTdBXHU5NUYyXHU2NUY2XHU3RURGXHU0RTAwXHU1NTI0XHU5MTkyXHUzMDAyICovXG4gIGxldCB3YWl0ZXJzOiAoKCkgPT4gdm9pZClbXSA9IFtdXG5cbiAgLyoqXG4gICAqIFx1OTAxMFx1NEUyQVx1OEREMVx1NUI4Q1x1OTYxRlx1NTIxN1x1OTFDQ1x1NzY4NFx1NEVGQlx1NTJBMVx1RkYxQlx1NTkzMVx1OEQyNVx1NzUzMVx1NEVGQlx1NTJBMVx1ODFFQVx1NURGMVx1NTkwNFx1NzQwNlx1RkYwQ1x1OTYxRlx1NTIxN1x1NTNFQVx1NEZERFx1OEJDMVx1N0VFN1x1N0VFRFx1NUY4MFx1NTQwRVx1OEREMVx1MzAwMlxuICAgKiBAcmV0dXJucyBcdTk2MUZcdTUyMTdcdThERDFcdTdBN0FcdTY1RjYgcmVzb2x2ZVx1MzAwMlxuICAgKi9cbiAgYXN5bmMgZnVuY3Rpb24gZHJhaW4oKTogUHJvbWlzZTx2b2lkPiB7XG4gICAgaWYgKHJ1bm5pbmcpIHJldHVyblxuICAgIHJ1bm5pbmcgPSB0cnVlXG4gICAgd2hpbGUgKHBlbmRpbmcubGVuZ3RoID4gMCkge1xuICAgICAgY29uc3QgdGFzayA9IHBlbmRpbmcuc2hpZnQoKVxuICAgICAgaWYgKCF0YXNrKSBicmVha1xuICAgICAgdHJ5IHtcbiAgICAgICAgYXdhaXQgdGFzaygpXG4gICAgICB9IGNhdGNoIHtcbiAgICAgICAgLy8gXHU0RUZCXHU1MkExXHU1MTg1XHU5MEU4XHU1REYyXHU3RUNGXHU4QkIwXHU4RkM3XHU5NTE5XHU4QkVGXHU2NUU1XHU1RkQ3XHVGRjFCXHU4RkQ5XHU5MUNDXHU1M0VBXHU0RkREXHU4QkMxXHU5NjFGXHU1MjE3XHU0RTBEXHU0RTJEXHU2NUFEXG4gICAgICB9XG4gICAgfVxuICAgIHJ1bm5pbmcgPSBmYWxzZVxuICAgIGNvbnN0IHdhaXRpbmcgPSB3YWl0ZXJzXG4gICAgd2FpdGVycyA9IFtdXG4gICAgZm9yIChjb25zdCByZXNvbHZlIG9mIHdhaXRpbmcpIHJlc29sdmUoKVxuICB9XG5cbiAgcmV0dXJuIHtcbiAgICBwdXNoKHRhc2spIHtcbiAgICAgIHBlbmRpbmcucHVzaCh0YXNrKVxuICAgICAgdm9pZCBkcmFpbigpXG4gICAgfSxcblxuICAgIHNpemUoKSB7XG4gICAgICByZXR1cm4gcGVuZGluZy5sZW5ndGggKyAocnVubmluZyA/IDEgOiAwKVxuICAgIH0sXG5cbiAgICBpZGxlKCkge1xuICAgICAgaWYgKCFydW5uaW5nICYmIHBlbmRpbmcubGVuZ3RoID09PSAwKSByZXR1cm4gUHJvbWlzZS5yZXNvbHZlKClcbiAgICAgIHJldHVybiBuZXcgUHJvbWlzZTx2b2lkPigocmVzb2x2ZSkgPT4ge1xuICAgICAgICB3YWl0ZXJzLnB1c2gocmVzb2x2ZSlcbiAgICAgIH0pXG4gICAgfSxcbiAgfVxufVxuIiwgIi8vIEx1bWEgXHUwMEI3IGFnZW50LWxvb3AgXHU3Njg0XHU2RDg4XHU2MDZGXHU4REVGXHU3NTMxXHVGRjA4XHU1NTI0XHU5MTkyXHU1MjI0XHU1QjlBXHVGRjA5XHUzMDAyXG4vL1xuLy8gXHU0RTAwXHU2NzYxXHU2RDg4XHU2MDZGXHU4RkRCXHU2NzY1XHVGRjBDXHU2MzA5IG1hcmtkb3duL3FxLWFnZW50LWxvb3AvXHU2NUI5XHU2ODQ4Lm1kIFx1NzY4NFx1OTg3QVx1NUU4Rlx1NTIyNFx1NUI5QVx1RkYxQVxuLy8gICBcdTI0NjAgXHU0RTNCXHU0RUJBXHU3OUMxXHU4MDRBXHVGRjFBXHU1RkM1XHU1QjlBXHU1NTI0XHU5MTkyXHVGRjA4XHU5ODdBXHU1RTI2XHU2MjhBXHU4NDNEXHU1NzI4XHU4MzAzXHU1NkY0XHU5MUNDXHU3Njg0IHJlcGx5IC8gc2VtYW50aWMgXHU4QkEyXHU5NjA1XHU0RUE0XHU3RUQ5IEFJIFx1NTIyNFx1NUI5QVx1RkYwOVx1RkYxQlxuLy8gICBcdTI0NjEga2V5d29yZCBcdThCQTJcdTk2MDVcdUZGMUFcdTdBMEJcdTVFOEZcdTY3M0FcdTY4QjBcdTU0N0RcdTRFMkRcdUZGMENcdTc2RjRcdTYzQTVcdTg5RTZcdTUzRDFcdUZGMDhcdTY1MzlcdThCQTJcdTk2MDVcdTcyQjZcdTYwMDEgKyBcdThCQjAgam9iIFx1OEQyNlx1NjcyQ1x1RkYwOVx1NTQwRVx1NTUyNFx1OTE5Mlx1RkYxQlxuLy8gICBcdTI0NjIgc2VtYW50aWMgLyByZXBseSBcdThCQTJcdTk2MDVcdUZGMUFcdTU1MjRcdTkxOTIgQUlcdUZGMENcdTc1MzEgQUkgXHU1MUIzXHU1QjlBXHU2NjJGXHU1NDI2XHU4QzAzXHU3NTI4IHRyaWdnZXJTdWJzY3JpcHRpb25cdTMwMDJcbi8vIFx1OERFRlx1NzUzMVx1NjcyQ1x1OEVBQlx1NEUwRFx1NTA1QVx1NkEyMVx1NTc4Qlx1OEMwM1x1NzUyOFx1RkYwQ1x1NTNFQVx1NjI4QSBXYWtlQ2F1c2UgXHU0RUE0XHU3RUQ5IGRpc3BhdGNoXHVGRjA4XHU0RTMyXHU4ODRDXHU5NjFGXHU1MjE3XHVGRjA5XHUzMDAyXG5cbmltcG9ydCB0eXBlIHsgRmVlZFJlY29yZCB9IGZyb20gJy4uL3FxLW1zZy1zdG9yZS9pbmRleC5qcydcbmltcG9ydCB0eXBlIHsgQ2hhdFByb3ZpZGVyIH0gZnJvbSAnLi9wb3J0cy5qcydcbmltcG9ydCB0eXBlIHsgRW50aXR5U3RvcmUgfSBmcm9tICcuL3N0b3JlLmpzJ1xuaW1wb3J0IHR5cGUgeyBBZ2VudEV2ZW50S2luZCwgU3Vic2NyaXB0aW9uLCBXYWtlQ2F1c2UgfSBmcm9tICcuL3R5cGVzLmpzJ1xuXG4vKiogXHU4REVGXHU3NTMxXHU0RjlEXHU4RDU2XHUzMDAyICovXG5leHBvcnQgaW50ZXJmYWNlIFJvdXRlck9wdGlvbnMge1xuICAvKiogUVEgXHU2MkJEXHU4QzYxXHVGRjA4XHU1M0VBXHU3NzBCIG93bmVyVWluIC8gc2VsZlVpblx1RkYwOVx1MzAwMiAqL1xuICBwcm92aWRlcjogQ2hhdFByb3ZpZGVyXG4gIC8qKiBcdTVCOUVcdTRGNTNcdTRFRDNcdTVFOTNcdUZGMDhcdTY3RTVcdThCQTJcdTk2MDVcdTMwMDFcdTY1MzlcdTg5RTZcdTUzRDFcdTcyQjZcdTYwMDFcdTMwMDFcdThCQjBcdThEMjZcdTY3MkNcdUZGMDlcdTMwMDIgKi9cbiAgc3RvcmU6IEVudGl0eVN0b3JlXG4gIC8qKiBcdTY1RjZcdTk0OUZcdTMwMDIgKi9cbiAgbm93OiAoKSA9PiBudW1iZXJcbiAgLyoqIFx1NjI4QVx1NEUwMFx1NkIyMVx1NTUyNFx1OTE5Mlx1NjM5Mlx1OEZEQlx1OTYxRlx1NTIxN1x1RkYwOFx1NzUzMSBpbmRleCBcdTZDRThcdTUxNjVcdUZGMENcdThERUZcdTc1MzFcdTRFMERcdTUxNzNcdTVGQzNcdTVFNzZcdTUzRDFcdTVCOUVcdTczQjBcdUZGMDlcdTMwMDIgKi9cbiAgZGlzcGF0Y2god2FrZTogV2FrZUNhdXNlKTogdm9pZFxuICAvKiogXHU4QkIwXHU1RjU1XHU0RTAwXHU2NzYxXHU2RDNCXHU1MkE4XHU2NUU1XHU1RkQ3XHUzMDAyICovXG4gIGxvZyhraW5kOiBBZ2VudEV2ZW50S2luZCwgdGV4dDogc3RyaW5nKTogdm9pZFxufVxuXG4vKiogXHU2RDg4XHU2MDZGXHU4REVGXHU3NTMxXHU1NjY4XHUzMDAyICovXG5leHBvcnQgaW50ZXJmYWNlIFJvdXRlciB7XG4gIC8qKiBcdTU5MDRcdTc0MDZcdTRFMDBcdTY3NjFcdTUyMUFcdTg0M0RcdTVFOTNcdTc2ODRcdTZEODhcdTYwNkZcdTMwMDIgKi9cbiAgaGFuZGxlKHJlYzogRmVlZFJlY29yZCk6IHZvaWRcbn1cblxuLyoqXG4gKiBcdTVFRkFcdTRFMDBcdTRFMkFcdTZEODhcdTYwNkZcdThERUZcdTc1MzFcdTU2NjhcdTMwMDJcbiAqIEBwYXJhbSBvcHRpb25zIFx1ODlDMSBSb3V0ZXJPcHRpb25zXHUzMDAyXG4gKiBAcmV0dXJucyBcdThERUZcdTc1MzFcdTU2NjhcdTVCOUVcdTRGOEJcdTMwMDJcbiAqL1xuZXhwb3J0IGZ1bmN0aW9uIGNyZWF0ZVJvdXRlcihvcHRpb25zOiBSb3V0ZXJPcHRpb25zKTogUm91dGVyIHtcbiAgY29uc3QgeyBwcm92aWRlciwgc3RvcmUsIG5vdywgZGlzcGF0Y2gsIGxvZyB9ID0gb3B0aW9uc1xuXG4gIHJldHVybiB7XG4gICAgaGFuZGxlKHJlYykge1xuICAgICAgaWYgKCFzaG91bGRIYW5kbGUocHJvdmlkZXIsIHJlYykpIHtcbiAgICAgICAgbG9nKCdza2lwJywgYFx1OERGM1x1OEZDNyAke3JlYy5jaGF0SWR9IFx1NzY4NFx1NkQ4OFx1NjA2Rlx1RkYwOCR7cmVjLm5pY2t9XHVGRjA5XHVGRjFBXHU5NzVFXHU1QjlFXHU2NUY2IC8gXHU1REYyXHU2NEE0XHU1NkRFIC8gXHU2NzNBXHU1NjY4XHU0RUJBXHU4MUVBXHU1REYxIC8gXHU3QTdBXHU1MTg1XHU1QkI5YClcbiAgICAgICAgcmV0dXJuXG4gICAgICB9XG4gICAgICBsb2coJ21lc3NhZ2UnLCBgJHtyZWMubmlja30oJHtyZWMudWlkfSkgQCAke3JlYy5jaGF0SWR9XHVGRjFBJHtvbmVMaW5lKHJlYy50ZXh0KX1gKVxuXG4gICAgICAvKiogXHU4NDNEXHU1NzI4XHU2NzJDXHU2NzYxXHU2RDg4XHU2MDZGXHU0RTBBXHU3Njg0XHU2RDNCXHU4REMzXHU4QkEyXHU5NjA1XHVGRjA4XHU4MzAzXHU1NkY0XHU1MzM5XHU5MTREXHVGRjA5XHUzMDAyICovXG4gICAgICBjb25zdCB3YXRjaGVzID0gc3RvcmUuc3Vic2NyaXB0aW9ucygpLmZpbHRlcigoaXRlbSkgPT4gaXRlbS5zdGF0dXMgPT09ICdhY3RpdmUnICYmIGluU2NvcGUoaXRlbSwgcmVjKSlcblxuICAgICAgLy8gXHUyNDYwIFx1NEUzQlx1NEVCQVx1NzlDMVx1ODA0QVx1NUZDNVx1NUI5QVx1NTUyNFx1OTE5Mlx1RkYxQlx1OTg3QVx1NjI0Qlx1NUUyNlx1NEUwQVx1OTcwMFx1ODk4MSBBSSBcdTUyMjRcdTVCOUFcdTc2ODRcdThCQTJcdTk2MDVcbiAgICAgIGlmIChpc01hc3RlclByaXZhdGUocHJvdmlkZXIsIHJlYykpIHtcbiAgICAgICAgY29uc3QganVkZ2VJZHMgPSB3YXRjaGVzLmZpbHRlcigoaXRlbSkgPT4gaXRlbS50cmlnZ2VyLnR5cGUgIT09ICdrZXl3b3JkJykubWFwKChpdGVtKSA9PiBpdGVtLmlkKVxuICAgICAgICBsb2coJ3dha2UnLCBqdWRnZUlkcy5sZW5ndGggPiAwID8gYFx1NEUzQlx1NEVCQVx1NzlDMVx1ODA0QVx1RkYwQ1x1NTUyNFx1OTE5MiBhZ2VudFx1RkYwOFx1NUY4NVx1NTIyNFx1NUI5QVx1OEJBMlx1OTYwNSAke2p1ZGdlSWRzLmpvaW4oJ1x1MzAwMScpfVx1RkYwOWAgOiAnXHU0RTNCXHU0RUJBXHU3OUMxXHU4MDRBXHVGRjBDXHU1NTI0XHU5MTkyIGFnZW50JylcbiAgICAgICAgZGlzcGF0Y2goeyBraW5kOiAnbWFzdGVyJywgcmVjLCBzdWJzY3JpcHRpb25JZHM6IGp1ZGdlSWRzIH0pXG4gICAgICAgIHJldHVyblxuICAgICAgfVxuXG4gICAgICAvLyBcdTI0NjEga2V5d29yZCBcdThCQTJcdTk2MDVcdUZGMUFcdTdBMEJcdTVFOEZcdTY3M0FcdTY4QjBcdTU0N0RcdTRFMkRcdUZGMENcdTc2RjRcdTYzQTVcdTg5RTZcdTUzRDFcbiAgICAgIGZvciAoY29uc3Qgc3Vic2NyaXB0aW9uIG9mIHdhdGNoZXMpIHtcbiAgICAgICAgaWYgKHN1YnNjcmlwdGlvbi50cmlnZ2VyLnR5cGUgIT09ICdrZXl3b3JkJykgY29udGludWVcbiAgICAgICAgaWYgKCFrZXl3b3JkTWF0Y2hlcyhzdWJzY3JpcHRpb24sIHJlYy50ZXh0KSkgY29udGludWVcbiAgICAgICAgZmlyZShzdWJzY3JpcHRpb24pXG4gICAgICAgIGxvZygnd2FrZScsIGBcdThCQTJcdTk2MDUgJHtzdWJzY3JpcHRpb24uaWR9IFx1NjczQVx1NjhCMFx1NTQ3RFx1NEUyRFx1RkYwQ1x1NTUyNFx1OTE5MiBhZ2VudCBcdTYyNjdcdTg4NENcdUZGMUEke3N1YnNjcmlwdGlvbi50cmlnZ2VyQWN0aW9ufWApXG4gICAgICAgIGRpc3BhdGNoKHtcbiAgICAgICAgICBraW5kOiAnc3Vic2NyaXB0aW9uJyxcbiAgICAgICAgICByZWMsXG4gICAgICAgICAgc3Vic2NyaXB0aW9uSWQ6IHN1YnNjcmlwdGlvbi5pZCxcbiAgICAgICAgICBqb2JJZDogc3Vic2NyaXB0aW9uLmpvYklkLFxuICAgICAgICAgIHRyaWdnZXJBY3Rpb246IHN1YnNjcmlwdGlvbi50cmlnZ2VyQWN0aW9uLFxuICAgICAgICB9KVxuICAgICAgfVxuXG4gICAgICAvLyBcdTI0NjIgc2VtYW50aWMgLyByZXBseVx1RkYxQVx1NTNFQiBBSSBcdTY3NjVcdTUyMjRcdTY1QURcdTY2MkZcdTU0MjZcdTU0N0RcdTRFMkRcbiAgICAgIGNvbnN0IGp1ZGdlSWRzID0gd2F0Y2hlcy5maWx0ZXIoKGl0ZW0pID0+IGl0ZW0udHJpZ2dlci50eXBlICE9PSAna2V5d29yZCcpLm1hcCgoaXRlbSkgPT4gaXRlbS5pZClcbiAgICAgIGlmIChqdWRnZUlkcy5sZW5ndGggPiAwKSB7XG4gICAgICAgIGxvZygnd2FrZScsIGBcdTU1MjRcdTkxOTIgYWdlbnQgXHU1MjI0XHU1QjlBXHU4QkEyXHU5NjA1ICR7anVkZ2VJZHMuam9pbignXHUzMDAxJyl9IFx1NjYyRlx1NTQyNlx1NTQ3RFx1NEUyRGApXG4gICAgICAgIGRpc3BhdGNoKHsga2luZDogJ2p1ZGdlJywgcmVjLCBzdWJzY3JpcHRpb25JZHM6IGp1ZGdlSWRzIH0pXG4gICAgICB9XG4gICAgfSxcbiAgfVxuXG4gIC8qKlxuICAgKiBcdTYyOEFcdThCQTJcdTk2MDVcdTY4MDdcdThCQjBcdTRFM0FcdTVERjJcdTg5RTZcdTUzRDFcdUZGMENcdTVFNzZcdTYyOEFcdThGRDlcdTZCMjFcdTg5RTZcdTUzRDFcdThCQjBcdThGREJcdTUxNzNcdTgwNTQgam9iIFx1NzY4NFx1OEQyNlx1NjcyQ1x1MzAwMlxuICAgKiBAcGFyYW0gc3Vic2NyaXB0aW9uIFx1NTQ3RFx1NEUyRFx1NzY4NFx1OEJBMlx1OTYwNVx1MzAwMlxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcbiAgICovXG4gIGZ1bmN0aW9uIGZpcmUoc3Vic2NyaXB0aW9uOiBTdWJzY3JpcHRpb24pOiB2b2lkIHtcbiAgICBjb25zdCBhdCA9IG5vdygpXG4gICAgc3RvcmUudXBkYXRlU3Vic2NyaXB0aW9uKHN1YnNjcmlwdGlvbi5pZCwge1xuICAgICAgdHJpZ2dlcmVkQ291bnQ6IHN1YnNjcmlwdGlvbi50cmlnZ2VyZWRDb3VudCArIDEsXG4gICAgICBsYXN0VHJpZ2dlcmVkQXQ6IGF0LFxuICAgICAgLi4uKHN1YnNjcmlwdGlvbi5vbmNlID8geyBzdGF0dXM6ICdlbmRlZCcgYXMgY29uc3QgfSA6IHt9KSxcbiAgICB9KVxuICAgIGlmIChzdWJzY3JpcHRpb24uam9iSWQpIHtcbiAgICAgIHN0b3JlLmFkZFRvb2xSZXN1bHQoc3Vic2NyaXB0aW9uLmpvYklkLCB7XG4gICAgICAgIG5hbWU6ICd0cmlnZ2VyU3Vic2NyaXB0aW9uJyxcbiAgICAgICAgcGFyYW1zOiB7IGlkOiBzdWJzY3JpcHRpb24uaWQgfSxcbiAgICAgICAgcmV0dXJuczogeyBvazogdHJ1ZSwgdHJpZ2dlckFjdGlvbjogc3Vic2NyaXB0aW9uLnRyaWdnZXJBY3Rpb24sIGpvYklkOiBzdWJzY3JpcHRpb24uam9iSWQgfSxcbiAgICAgICAgYXQsXG4gICAgICB9KVxuICAgIH1cbiAgfVxufVxuXG4vKipcbiAqIFx1NTIyNFx1NjVBRFx1OEZEOVx1Njc2MVx1NkQ4OFx1NjA2Rlx1NjYyRlx1NTQyNlx1NTAzQ1x1NUY5N1x1NTUyNFx1OTE5MiBhZ2VudFx1MzAwMlxuICogQHBhcmFtIHByb3ZpZGVyIFFRIFx1NjJCRFx1OEM2MVx1MzAwMlxuICogQHBhcmFtIHJlYyBcdTUyMUFcdTg0M0RcdTVFOTNcdTc2ODRcdTZEODhcdTYwNkZcdTMwMDJcbiAqIEByZXR1cm5zIFx1OTcwMFx1ODk4MVx1NTkwNFx1NzQwNlx1OEZENFx1NTZERSB0cnVlXHUzMDAyXG4gKi9cbmZ1bmN0aW9uIHNob3VsZEhhbmRsZShwcm92aWRlcjogQ2hhdFByb3ZpZGVyLCByZWM6IEZlZWRSZWNvcmQpOiBib29sZWFuIHtcbiAgaWYgKHJlYy5zcmMgIT09ICdsaXZlJykgcmV0dXJuIGZhbHNlXG4gIGlmIChyZWMucmVjYWxsZWQpIHJldHVybiBmYWxzZVxuICBpZiAocmVjLnVpZCA9PT0gcHJvdmlkZXIuc2VsZlVpbikgcmV0dXJuIGZhbHNlXG4gIHJldHVybiByZWMudGV4dC50cmltKCkgIT09ICcnXG59XG5cbi8qKlxuICogXHU1MjI0XHU2NUFEXHU2NjJGXHU0RTBEXHU2NjJGXHU0RTNCXHU0RUJBXHU3OUMxXHU4MDRBXHUzMDAyXG4gKiBAcGFyYW0gcHJvdmlkZXIgUVEgXHU2MkJEXHU4QzYxXHUzMDAyXG4gKiBAcGFyYW0gcmVjIFx1NkQ4OFx1NjA2Rlx1MzAwMlxuICogQHJldHVybnMgXHU2NjJGXHU0RTNCXHU0RUJBXHU3OUMxXHU4MDRBXHU4RkQ0XHU1NkRFIHRydWVcdTMwMDJcbiAqL1xuZnVuY3Rpb24gaXNNYXN0ZXJQcml2YXRlKHByb3ZpZGVyOiBDaGF0UHJvdmlkZXIsIHJlYzogRmVlZFJlY29yZCk6IGJvb2xlYW4ge1xuICByZXR1cm4gcmVjLmtpbmQgPT09ICdwcml2YXRlJyAmJiByZWMuY2hhdElkID09PSBgcHJpdmF0ZToke3Byb3ZpZGVyLm93bmVyVWlufWBcbn1cblxuLyoqXG4gKiBcdTUyMjRcdTY1QURcdTZEODhcdTYwNkZcdTY2MkZcdTU0MjZcdTg0M0RcdTU3MjhcdThCQTJcdTk2MDVcdTc2ODRcdTc2RDFcdTU0MkNcdTgzMDNcdTU2RjRcdTkxQ0NcdUZGMDhcdTU5MUFcdTRFMkFcdTRGMUFcdThCRERcdTUzRDZcdTVFNzZcdTk2QzZcdUZGMDlcdTMwMDJcbiAqIEBwYXJhbSBzdWJzY3JpcHRpb24gXHU4QkEyXHU5NjA1XHUzMDAyXG4gKiBAcGFyYW0gcmVjIFx1NkQ4OFx1NjA2Rlx1MzAwMlxuICogQHJldHVybnMgXHU4NDNEXHU1NzI4XHU4MzAzXHU1NkY0XHU5MUNDXHU4RkQ0XHU1NkRFIHRydWVcdTMwMDJcbiAqL1xuZnVuY3Rpb24gaW5TY29wZShzdWJzY3JpcHRpb246IFN1YnNjcmlwdGlvbiwgcmVjOiBGZWVkUmVjb3JkKTogYm9vbGVhbiB7XG4gIHJldHVybiBzdWJzY3JpcHRpb24uc2NvcGUuc29tZSgoc2NvcGUpID0+IHtcbiAgICBpZiAoc2NvcGUuY2hhdElkICE9PSByZWMuY2hhdElkKSByZXR1cm4gZmFsc2VcbiAgICAvLyBzZW5kZXJzIFx1NEUzQSBudWxsIC8gXHU3QTdBXHU2NTcwXHU3RUM0XHU5MEZEXHU4ODY4XHU3OTNBXHU0RTBEXHU5NjUwXHU1MjM2XHU1M0QxXHU5MDAxXHU4MDA1XG4gICAgaWYgKHNjb3BlLnNlbmRlcnMgPT09IG51bGwgfHwgc2NvcGUuc2VuZGVycy5sZW5ndGggPT09IDApIHJldHVybiB0cnVlXG4gICAgcmV0dXJuIHNjb3BlLnNlbmRlcnMuaW5jbHVkZXMocmVjLnVpZClcbiAgfSlcbn1cblxuLyoqXG4gKiBrZXl3b3JkIFx1ODlFNlx1NTNEMVx1Njc2MVx1NEVGNlx1NjYyRlx1NTQyNlx1NTQ3RFx1NEUyRFx1RkYwOGtleXdvcmRzIFx1NEUzQVx1N0E3QVx1ODg2OFx1NzkzQVx1NEVGQlx1NjEwRlx1NkQ4OFx1NjA2Rlx1RkYwOVx1MzAwMlxuICogQHBhcmFtIHN1YnNjcmlwdGlvbiBcdThCQTJcdTk2MDVcdTMwMDJcbiAqIEBwYXJhbSB0ZXh0IFx1NkQ4OFx1NjA2Rlx1NjU4N1x1NjcyQ1x1MzAwMlxuICogQHJldHVybnMgXHU1NDdEXHU0RTJEXHU4RkQ0XHU1NkRFIHRydWVcdTMwMDJcbiAqL1xuZnVuY3Rpb24ga2V5d29yZE1hdGNoZXMoc3Vic2NyaXB0aW9uOiBTdWJzY3JpcHRpb24sIHRleHQ6IHN0cmluZyk6IGJvb2xlYW4ge1xuICBpZiAoc3Vic2NyaXB0aW9uLnRyaWdnZXIudHlwZSAhPT0gJ2tleXdvcmQnKSByZXR1cm4gZmFsc2VcbiAgY29uc3Qga2V5d29yZHMgPSBzdWJzY3JpcHRpb24udHJpZ2dlci5rZXl3b3Jkc1xuICBpZiAoa2V5d29yZHMubGVuZ3RoID09PSAwKSByZXR1cm4gdHJ1ZVxuICBjb25zdCBsb3dlciA9IHRleHQudG9Mb3dlckNhc2UoKVxuICByZXR1cm4ga2V5d29yZHMuc29tZSgod29yZCkgPT4gbG93ZXIuaW5jbHVkZXMod29yZC50b0xvd2VyQ2FzZSgpKSlcbn1cblxuLyoqXG4gKiBcdTYyOEFcdTU5MUFcdTg4NENcdTY1ODdcdTY3MkNcdTUzOEJcdTYyMTBcdTRFMDBcdTg4NENcdUZGMDhcdTY1RTVcdTVGRDdcdTkxQ0NcdTc1MjhcdUZGMDlcdTMwMDJcbiAqIEBwYXJhbSB0ZXh0IFx1NTM5Rlx1NTlDQlx1NjU4N1x1NjcyQ1x1MzAwMlxuICogQHJldHVybnMgXHU1MzU1XHU4ODRDXHU2NTg3XHU2NzJDXHUzMDAyXG4gKi9cbmZ1bmN0aW9uIG9uZUxpbmUodGV4dDogc3RyaW5nKTogc3RyaW5nIHtcbiAgcmV0dXJuIHRleHQucmVwbGFjZSgvXFxzKy9nLCAnICcpLnRyaW0oKVxufVxuIiwgIi8vIEx1bWEgXHUwMEI3IGFnZW50LWxvb3AgXHU3Njg0XHU1REU1XHU1MTc3XHU5NkM2XHUzMDAyXG4vL1xuLy8gXHU2QTIxXHU1NzhCXHU1M0VBXHU4MEZEXHU5MDFBXHU4RkM3XHU4RkQ5XHU5MUNDXHU3Njg0XHU1REU1XHU1MTc3XHU2NTM5XHU1M0Q4XHU0RTE2XHU3NTRDXHVGRjFBXHU2N0U1XHU0RjFBXHU4QkREIC8gXHU2N0U1XHU2RDg4XHU2MDZGIC8gXHU1RUZBXHU0RUZCXHU1MkExIC8gXHU1M0QxXHU2RDg4XHU2MDZGIC8gXHU5NUVFXHU0RTNCXHU0RUJBIC9cbi8vIFx1NUVGQVx1OEJBMlx1OTYwNSAvIFx1ODlFNlx1NTNEMVx1OEJBMlx1OTYwNVx1MzAwMlx1NkJDRlx1NEUyQVx1NURFNVx1NTE3N1x1OTBGRFx1OEZENFx1NTZERVx1N0VBRiBKU09OXHVGRjBDbG9vcCBcdTRGMUFcdTYyOEFcdTVCODNcdThCQjBcdThGREJcdTVGNTNcdTUyNEQgSm9iIFx1NzY4NFx1OEQyNlx1NjcyQ1x1MzAwMlxuLy8gXHU1M0MyXHU2NTcwXHU2ODIxXHU5QThDXHU1OTMxXHU4RDI1XHU0RTBEXHU2MjlCXHU1RjAyXHU1RTM4XHVGRjBDXHU3RURGXHU0RTAwXHU4RkQ0XHU1NkRFIHsgb2s6ZmFsc2UsIGVycm9yIH1cdUZGMENcdThCQTlcdTZBMjFcdTU3OEJcdTgxRUFcdTVERjFcdTY1MzlcdTZCNjNcdTMwMDJcblxuaW1wb3J0IHR5cGUgeyBDaGF0UHJvdmlkZXIsIENvbnRhY3QsIFNlbmRUYXJnZXQgfSBmcm9tICcuL3BvcnRzLmpzJ1xuaW1wb3J0IHR5cGUgeyBFbnRpdHlTdG9yZSB9IGZyb20gJy4vc3RvcmUuanMnXG5pbXBvcnQgdHlwZSB7IFRvb2xTY2hlbWEgfSBmcm9tICcuL2xsbS5qcydcbmltcG9ydCB0eXBlIHsgSm9iU3RhdGUsIFN1YnNjcmlwdGlvbiwgU3Vic2NyaXB0aW9uVHJpZ2dlciwgV2F0Y2hTY29wZSB9IGZyb20gJy4vdHlwZXMuanMnXG5cbi8qKiBcdTRFMDBcdTZCMjFcdTVERTVcdTUxNzdcdTYyNjdcdTg4NENcdTc2ODRcdTczQUZcdTU4ODNcdTMwMDIgKi9cbmV4cG9ydCBpbnRlcmZhY2UgVG9vbFJ1bnRpbWUge1xuICAvKiogUVEgXHU2MkJEXHU4QzYxXHVGRjA4XHU1M0QxXHU2RDg4XHU2MDZGIC8gXHU2N0U1XHU0RjFBXHU4QkREIC8gXHU4QkZCXHU1Mzg2XHU1M0YyXHVGRjA5XHUzMDAyICovXG4gIHByb3ZpZGVyOiBDaGF0UHJvdmlkZXJcbiAgLyoqIFx1NUI5RVx1NEY1M1x1NEVEM1x1NUU5M1x1RkYwOFx1NEVGQlx1NTJBMSAvIFx1OEJBMlx1OTYwNVx1RkYwOVx1MzAwMiAqL1xuICBzdG9yZTogRW50aXR5U3RvcmVcbiAgLyoqIFx1NjVGNlx1OTQ5Rlx1MzAwMiAqL1xuICBub3c6ICgpID0+IG51bWJlclxuICAvKiogXHU1RjUzXHU1MjREXHU1NTI0XHU5MTkyXHU1MTczXHU4MDU0XHU3Njg0XHU0RUZCXHU1MkExXHVGRjFCXHU1REU1XHU1MTc3XHU2Q0ExXHU2MzA3XHU1QjlBIGpvYklkIFx1NjVGNlx1NzUyOFx1NUI4M1x1NUY1Mlx1OEQyNlx1MzAwMiAqL1xuICBqb2JJZDogc3RyaW5nIHwgbnVsbFxuICAvKiogXHU1RjUzXHU1MjREXHU1NTI0XHU5MTkyXHU2MjQwXHU1NzI4XHU0RjFBXHU4QkREXHVGRjFCXHU1REU1XHU1MTc3XHU1M0MyXHU2NTcwXHU3RjNBXHU3NzAxXHU2NUY2XHU1MTVDXHU1RTk1XHUzMDAyICovXG4gIGNoYXRJZDogc3RyaW5nXG59XG5cbi8qKiBcdTRFMDBcdTZCMjFcdTVERTVcdTUxNzdcdTYyNjdcdTg4NENcdTc2ODRcdTdFRDNcdTY3OUNcdTMwMDIgKi9cbmV4cG9ydCBpbnRlcmZhY2UgVG9vbE91dGNvbWUge1xuICAvKiogXHU4RkQ0XHU1NkRFXHU3RUQ5XHU2QTIxXHU1NzhCXHU3Njg0IEpTT05cdTMwMDIgKi9cbiAgcmV0dXJuczogUmVjb3JkPHN0cmluZywgdW5rbm93bj5cbiAgLyoqIFx1OEZEOVx1NkIyMVx1OEMwM1x1NzUyOFx1NUY1Mlx1NUM1RVx1NzY4NCBqb2JcdUZGMDhudWxsIFx1ODg2OFx1NzkzQVx1NEUwRFx1NTE2NVx1OEQyNlx1RkYwOVx1MzAwMiAqL1xuICBqb2JJZDogc3RyaW5nIHwgbnVsbFxufVxuXG4vKiogXHU3RUQ5XHU2QTIxXHU1NzhCXHU3NzBCXHU3Njg0XHU1REU1XHU1MTc3XHU1OEYwXHU2NjBFXHU1MjE3XHU4ODY4XHUzMDAyICovXG5leHBvcnQgY29uc3QgVE9PTF9TQ0hFTUFTOiBUb29sU2NoZW1hW10gPSBbXG4gIHtcbiAgICBuYW1lOiAncXVlcnlDb250YWN0cycsXG4gICAgZGVzY3JpcHRpb246XG4gICAgICAnXHU2N0U1XHU4QkUyXHU2NzNBXHU1NjY4XHU0RUJBXHU2MjQwXHU1NzI4XHU3Njg0XHU0RjFBXHU4QkREXHVGRjA4XHU3RkE0XHU4MDRBIC8gXHU3OUMxXHU4MDRBXHVGRjA5XHUzMDAyXHU0RjIwIGNoYXRJZCBcdTY1RjZcdTVDNTVcdTVGMDBcdThCRTVcdTdGQTRcdTYyMTBcdTU0NThcdUZGMUJcdTRGMjAga2V5d29yZCBcdTY1RjZcdTYzMDlcdTU0MERcdTVCNTdcdTYyMTYgY2hhdElkIFx1OEZDN1x1NkVFNFx1MzAwMlx1NEUwRFx1NzdFNVx1OTA1MyBjaGF0SWQgXHU2NUY2XHU1MTQ4XHU3NTI4XHU1QjgzXHUzMDAyJyxcbiAgICBwYXJhbWV0ZXJzOiB7XG4gICAgICB0eXBlOiAnb2JqZWN0JyxcbiAgICAgIHByb3BlcnRpZXM6IHtcbiAgICAgICAgY2hhdElkOiB7IHR5cGU6ICdzdHJpbmcnLCBkZXNjcmlwdGlvbjogJ1x1ODk4MVx1NUM1NVx1NUYwMFx1NjIxMFx1NTQ1OFx1NzY4NFx1N0ZBNFx1NEYxQVx1OEJERCBpZFx1RkYwQ1x1NEY4Qlx1NTk4MiBncm91cDozMDAwMScgfSxcbiAgICAgICAga2V5d29yZDogeyB0eXBlOiAnc3RyaW5nJywgZGVzY3JpcHRpb246ICdcdTYzMDlcdTdGQTRcdTU0MEQgLyBcdTY2MzVcdTc5RjAgLyBjaGF0SWQgXHU4RkM3XHU2RUU0JyB9LFxuICAgICAgfSxcbiAgICAgIGFkZGl0aW9uYWxQcm9wZXJ0aWVzOiBmYWxzZSxcbiAgICB9LFxuICB9LFxuICB7XG4gICAgbmFtZTogJ3F1ZXJ5TWVzc2FnZXMnLFxuICAgIGRlc2NyaXB0aW9uOiAnXHU4QkZCXHU1M0Q2XHU2N0QwXHU0RTJBXHU0RjFBXHU4QkREXHU2NzAwXHU4RkQxXHU3Njg0XHU2RDg4XHU2MDZGXHUzMDAyXHU1M0VGXHU3NTI4XHU0RThFXHU3ODZFXHU4QkE0XHU0RTBBXHU0RTBCXHU2NTg3XHU2MjE2XHU2ODM4XHU1QkY5XHU4QkEyXHU5NjA1XHU2NzYxXHU0RUY2XHUzMDAyJyxcbiAgICBwYXJhbWV0ZXJzOiB7XG4gICAgICB0eXBlOiAnb2JqZWN0JyxcbiAgICAgIHByb3BlcnRpZXM6IHtcbiAgICAgICAgY2hhdElkOiB7IHR5cGU6ICdzdHJpbmcnLCBkZXNjcmlwdGlvbjogJ1x1NEYxQVx1OEJERCBpZFx1RkYwQ1x1NEY4Qlx1NTk4MiBncm91cDozMDAwMSBcdTYyMTYgcHJpdmF0ZToxMDAwMCcgfSxcbiAgICAgICAgbGltaXQ6IHsgdHlwZTogJ251bWJlcicsIGRlc2NyaXB0aW9uOiAnXHU1M0Q2XHU2NzAwXHU4RkQxXHU1OTFBXHU1QzExXHU2NzYxXHVGRjBDXHU5RUQ4XHU4QkE0IDIwXHVGRjBDXHU2NzAwXHU1OTFBIDUwJyB9LFxuICAgICAgICBrZXl3b3JkOiB7IHR5cGU6ICdzdHJpbmcnLCBkZXNjcmlwdGlvbjogJ1x1NTNFQVx1NEZERFx1NzU1OVx1NTMwNVx1NTQyQlx1OEJFNVx1NTE3M1x1OTUyRVx1OEJDRFx1NzY4NFx1NkQ4OFx1NjA2RicgfSxcbiAgICAgIH0sXG4gICAgICByZXF1aXJlZDogWydjaGF0SWQnXSxcbiAgICAgIGFkZGl0aW9uYWxQcm9wZXJ0aWVzOiBmYWxzZSxcbiAgICB9LFxuICB9LFxuICB7XG4gICAgbmFtZTogJ3F1ZXJ5Sm9icycsXG4gICAgZGVzY3JpcHRpb246ICdcdTY3RTVcdThCRTJcdTRFRkJcdTUyQTFcdTUyMTdcdTg4NjhcdUZGMUJcdTRGMjAgaWQgXHU2NUY2XHU2N0U1XHU1MzU1XHU0RTJBXHU0RUZCXHU1MkExXHVGRjA4XHU1NDJCXHU1QjhDXHU2NTc0XHU1REU1XHU1MTc3XHU2MjY3XHU4ODRDXHU4RDI2XHU2NzJDXHVGRjA5XHUzMDAyJyxcbiAgICBwYXJhbWV0ZXJzOiB7XG4gICAgICB0eXBlOiAnb2JqZWN0JyxcbiAgICAgIHByb3BlcnRpZXM6IHsgaWQ6IHsgdHlwZTogJ3N0cmluZycsIGRlc2NyaXB0aW9uOiAnXHU0RUZCXHU1MkExIGlkXHVGRjBDXHU0RjhCXHU1OTgyIGpvYi0xJyB9IH0sXG4gICAgICBhZGRpdGlvbmFsUHJvcGVydGllczogZmFsc2UsXG4gICAgfSxcbiAgfSxcbiAge1xuICAgIG5hbWU6ICdxdWVyeVN1YnNjcmlwdGlvbnMnLFxuICAgIGRlc2NyaXB0aW9uOiAnXHU2N0U1XHU4QkUyXHU4QkEyXHU5NjA1XHU1MjE3XHU4ODY4XHVGRjFCXHU0RjIwIGlkIFx1NjVGNlx1NjdFNVx1NTM1NVx1NEUyQVx1OEJBMlx1OTYwNVx1MzAwMicsXG4gICAgcGFyYW1ldGVyczoge1xuICAgICAgdHlwZTogJ29iamVjdCcsXG4gICAgICBwcm9wZXJ0aWVzOiB7IGlkOiB7IHR5cGU6ICdzdHJpbmcnLCBkZXNjcmlwdGlvbjogJ1x1OEJBMlx1OTYwNSBpZFx1RkYwQ1x1NEY4Qlx1NTk4MiBzdWItMScgfSB9LFxuICAgICAgYWRkaXRpb25hbFByb3BlcnRpZXM6IGZhbHNlLFxuICAgIH0sXG4gIH0sXG4gIHtcbiAgICBuYW1lOiAnam9iJyxcbiAgICBkZXNjcmlwdGlvbjpcbiAgICAgICdcdTUyMUJcdTVFRkFcdTYyMTZcdTY2RjRcdTY1QjBcdTRFMDBcdTRFMkFcdTk1N0ZcdTY3MUZcdTRFRkJcdTUyQTFcdTMwMDJcdTRFMERcdTRGMjAgaWQgXHU4ODY4XHU3OTNBXHU2NUIwXHU1RUZBXHVGRjA4XHU4RkQ0XHU1NkRFXHU2NUIwIGlkXHVGRjA5XHVGRjFCXHU0RjIwIGlkIFx1ODg2OFx1NzkzQVx1NjZGNFx1NjVCMFx1NjQ1OFx1ODk4MSAvIFx1NzJCNlx1NjAwMVx1N0I0OVx1NUI1N1x1NkJCNVx1MzAwMlx1NTFFMVx1NjYyRlx1OTcwMFx1ODk4MVx1OERFOFx1NTkxQVx1OEY2RVx1NjNBOFx1OEZEQlx1NzY4NFx1NEU4Qlx1RkYwQ1x1OTBGRFx1NUU5NFx1OEJFNVx1NUVGQVx1NEVGQlx1NTJBMVx1MzAwMicsXG4gICAgcGFyYW1ldGVyczoge1xuICAgICAgdHlwZTogJ29iamVjdCcsXG4gICAgICBwcm9wZXJ0aWVzOiB7XG4gICAgICAgIGlkOiB7IHR5cGU6ICdzdHJpbmcnLCBkZXNjcmlwdGlvbjogJ1x1ODk4MVx1NjZGNFx1NjVCMFx1NzY4NFx1NEVGQlx1NTJBMSBpZFx1RkYxQlx1NjVCMFx1NUVGQVx1NjVGNlx1NEUwRFx1ODk4MVx1NEYyMCcgfSxcbiAgICAgICAgbmFtZTogeyB0eXBlOiAnc3RyaW5nJywgZGVzY3JpcHRpb246ICdcdTRFRkJcdTUyQTFcdTU0MEQnIH0sXG4gICAgICAgIGRlc2NyaXB0aW9uOiB7IHR5cGU6ICdzdHJpbmcnLCBkZXNjcmlwdGlvbjogJ1x1NUI4Q1x1NjU3NFx1OTcwMFx1NkM0Mlx1NjNDRlx1OEZGMCcgfSxcbiAgICAgICAgYWJzdHJhY3Q6IHsgdHlwZTogJ3N0cmluZycsIGRlc2NyaXB0aW9uOiAnXHU1RjUzXHU1MjREXHU4RkRCXHU1QzU1XHU2NDU4XHU4OTgxXHVGRjBDXHU0RjlCXHU0RTBCXHU0RTAwXHU4RjZFXHU1RkVCXHU5MDFGXHU2M0E1XHU0RTBBJyB9LFxuICAgICAgICBzdGF0ZTogeyB0eXBlOiAnc3RyaW5nJywgZW51bTogWyduZWVkc19pbmZvJywgJ3J1bm5pbmcnLCAnZG9uZScsICdzdG9wcGVkJ10sIGRlc2NyaXB0aW9uOiAnXHU0RUZCXHU1MkExXHU3MkI2XHU2MDAxJyB9LFxuICAgICAgfSxcbiAgICAgIGFkZGl0aW9uYWxQcm9wZXJ0aWVzOiBmYWxzZSxcbiAgICB9LFxuICB9LFxuICB7XG4gICAgbmFtZTogJ3NlbmRNZXNzYWdlJyxcbiAgICBkZXNjcmlwdGlvbjogJ1x1NUY4MFx1NjMwN1x1NUI5QVx1NEYxQVx1OEJERFx1NTNEMVx1NEUwMFx1Njc2MVx1NjU4N1x1NUI1N1x1NkQ4OFx1NjA2Rlx1MzAwMlx1NEUwRFx1OTcwMFx1ODk4MVx1NTZERVx1NTkwRFx1NjVGNlx1NEUwRFx1ODk4MVx1OEMwM1x1NzUyOFx1MzAwMicsXG4gICAgcGFyYW1ldGVyczoge1xuICAgICAgdHlwZTogJ29iamVjdCcsXG4gICAgICBwcm9wZXJ0aWVzOiB7XG4gICAgICAgIHRhcmdldDoge1xuICAgICAgICAgIHR5cGU6ICdvYmplY3QnLFxuICAgICAgICAgIGRlc2NyaXB0aW9uOiAnXHU1M0QxXHU1MjMwXHU1NEVBJyxcbiAgICAgICAgICBwcm9wZXJ0aWVzOiB7XG4gICAgICAgICAgICBraW5kOiB7IHR5cGU6ICdzdHJpbmcnLCBlbnVtOiBbJ2dyb3VwJywgJ3ByaXZhdGUnXSB9LFxuICAgICAgICAgICAgY2hhdElkOiB7IHR5cGU6ICdzdHJpbmcnLCBkZXNjcmlwdGlvbjogJ1x1NEYxQVx1OEJERCBpZFx1RkYwQ1x1NEY4Qlx1NTk4MiBwcml2YXRlOjEwMDAwJyB9LFxuICAgICAgICAgIH0sXG4gICAgICAgICAgcmVxdWlyZWQ6IFsna2luZCcsICdjaGF0SWQnXSxcbiAgICAgICAgICBhZGRpdGlvbmFsUHJvcGVydGllczogZmFsc2UsXG4gICAgICAgIH0sXG4gICAgICAgIHRleHQ6IHsgdHlwZTogJ3N0cmluZycsIGRlc2NyaXB0aW9uOiAnXHU2RDg4XHU2MDZGXHU1MTg1XHU1QkI5JyB9LFxuICAgICAgfSxcbiAgICAgIHJlcXVpcmVkOiBbJ3RhcmdldCcsICd0ZXh0J10sXG4gICAgICBhZGRpdGlvbmFsUHJvcGVydGllczogZmFsc2UsXG4gICAgfSxcbiAgfSxcbiAge1xuICAgIG5hbWU6ICdhc2snLFxuICAgIGRlc2NyaXB0aW9uOlxuICAgICAgJ1x1NTQxMVx1NjdEMFx1NEVCQVx1NjNEMFx1OTVFRVx1NUU3Nlx1N0I0OVx1NUY4NVx1NTZERVx1NTkwRFx1RkYxQVx1NTNEMVx1NTFGQVx1OTVFRVx1OTg5OFx1RkYwQ1x1NTQwQ1x1NjVGNlx1NTIxQlx1NUVGQVx1NEUwMFx1NEUyQSByZXBseSBcdThCQTJcdTk2MDVcdUZGMENcdTVCRjlcdTY1QjlcdTU2REVcdTU5MERcdTU0MEVcdTgxRUFcdTUyQThcdTU1MjRcdTkxOTJcdTVFNzZcdTdFRTdcdTdFRURcdTYzQThcdThGREIgam9iXHUzMDAyXHU5NzAwXHU4OTgxXHU0RTNCXHU0RUJBXHU3ODZFXHU4QkE0XHU0RkUxXHU2MDZGXHU2NUY2XHU0RjE4XHU1MTQ4XHU3NTI4XHU1QjgzXHUzMDAyJyxcbiAgICBwYXJhbWV0ZXJzOiB7XG4gICAgICB0eXBlOiAnb2JqZWN0JyxcbiAgICAgIHByb3BlcnRpZXM6IHtcbiAgICAgICAgam9iSWQ6IHsgdHlwZTogJ3N0cmluZycsIGRlc2NyaXB0aW9uOiAnXHU1MTczXHU4MDU0XHU0RUZCXHU1MkExIGlkJyB9LFxuICAgICAgICB0YXJnZXQ6IHtcbiAgICAgICAgICB0eXBlOiAnb2JqZWN0JyxcbiAgICAgICAgICBkZXNjcmlwdGlvbjogJ1x1OTVFRVx1OEMwMScsXG4gICAgICAgICAgcHJvcGVydGllczoge1xuICAgICAgICAgICAga2luZDogeyB0eXBlOiAnc3RyaW5nJywgZW51bTogWydncm91cCcsICdwcml2YXRlJ10gfSxcbiAgICAgICAgICAgIGNoYXRJZDogeyB0eXBlOiAnc3RyaW5nJyB9LFxuICAgICAgICAgIH0sXG4gICAgICAgICAgcmVxdWlyZWQ6IFsna2luZCcsICdjaGF0SWQnXSxcbiAgICAgICAgICBhZGRpdGlvbmFsUHJvcGVydGllczogZmFsc2UsXG4gICAgICAgIH0sXG4gICAgICAgIHRleHQ6IHsgdHlwZTogJ3N0cmluZycsIGRlc2NyaXB0aW9uOiAnXHU5NUVFXHU5ODk4XHU1MTg1XHU1QkI5JyB9LFxuICAgICAgICByZXBseVNjb3BlOiB7XG4gICAgICAgICAgdHlwZTogJ29iamVjdCcsXG4gICAgICAgICAgZGVzY3JpcHRpb246ICdcdTc2RDFcdTU0MkNcdTU0RUFcdTkxQ0NcdTc2ODRcdTU2REVcdTU5MERcdUZGMUJcdTdGM0FcdTc3MDFcdTdCNDlcdTRFOEUgdGFyZ2V0JyxcbiAgICAgICAgICBwcm9wZXJ0aWVzOiB7XG4gICAgICAgICAgICBraW5kOiB7IHR5cGU6ICdzdHJpbmcnLCBlbnVtOiBbJ2dyb3VwJywgJ3ByaXZhdGUnXSB9LFxuICAgICAgICAgICAgY2hhdElkOiB7IHR5cGU6ICdzdHJpbmcnIH0sXG4gICAgICAgICAgICBzZW5kZXJzOiB7XG4gICAgICAgICAgICAgIHR5cGU6ICdhcnJheScsXG4gICAgICAgICAgICAgIGl0ZW1zOiB7IHR5cGU6ICdzdHJpbmcnIH0sXG4gICAgICAgICAgICAgIGRlc2NyaXB0aW9uOiAnXHU1M0VBXHU3NkQxXHU1NDJDXHU4RkQ5XHU0RTlCIFFRIFx1NTNGN1x1RkYxQlx1NEUwRFx1NEYyMFx1ODg2OFx1NzkzQVx1NEUwRFx1OTY1MFx1NTIzNlx1RkYwQ1x1N0E3QVx1NjU3MFx1N0VDNFx1ODg2OFx1NzkzQVx1NEVGQlx1NjEwRlx1NEVCQScsXG4gICAgICAgICAgICB9LFxuICAgICAgICAgIH0sXG4gICAgICAgICAgcmVxdWlyZWQ6IFsna2luZCcsICdjaGF0SWQnXSxcbiAgICAgICAgICBhZGRpdGlvbmFsUHJvcGVydGllczogZmFsc2UsXG4gICAgICAgIH0sXG4gICAgICB9LFxuICAgICAgcmVxdWlyZWQ6IFsnam9iSWQnLCAndGFyZ2V0JywgJ3RleHQnXSxcbiAgICAgIGFkZGl0aW9uYWxQcm9wZXJ0aWVzOiBmYWxzZSxcbiAgICB9LFxuICB9LFxuICB7XG4gICAgbmFtZTogJ3N1YnNjcmlwdGlvbicsXG4gICAgZGVzY3JpcHRpb246XG4gICAgICAnXHU1MjFCXHU1RUZBXHU0RTAwXHU0RTJBXHU4QkEyXHU5NjA1XHVGRjBDXHU3NTI4XHU0RThFXHU3NkVGXHU0RjRGXHU2N0QwXHU0RTJBXHU0RjFBXHU4QkREXHU3Njg0XHU1NDBFXHU3RUVEXHU2RDg4XHU2MDZGXHUzMDAya2V5d29yZCBcdTc1MzFcdTdBMEJcdTVFOEZcdTY3M0FcdTY4QjBcdTUzMzlcdTkxNERcdUZGMDhrZXl3b3JkcyBcdTRFM0FcdTdBN0FcdTg4NjhcdTc5M0FcdTRFRkJcdTYxMEZcdTZEODhcdTYwNkZcdUZGMDlcdUZGMUJzZW1hbnRpYyAvIHJlcGx5IFx1NzUzMVx1NEY2MFx1NTcyOFx1NjUzNlx1NTIzMFx1NkQ4OFx1NjA2Rlx1NjVGNlx1NTIyNFx1NjVBRFx1NjYyRlx1NTQyNlx1NTQ3RFx1NEUyRFx1MzAwMicsXG4gICAgcGFyYW1ldGVyczoge1xuICAgICAgdHlwZTogJ29iamVjdCcsXG4gICAgICBwcm9wZXJ0aWVzOiB7XG4gICAgICAgIHRpdGxlOiB7IHR5cGU6ICdzdHJpbmcnLCBkZXNjcmlwdGlvbjogJ1x1NEUwMFx1NTNFNVx1OEJERFx1NjgwN1x1OTg5OFx1RkYwQ1x1OEJGNFx1NjYwRVx1NTcyOFx1N0I0OVx1NEVDMFx1NEU0OCcgfSxcbiAgICAgICAgam9iSWQ6IHsgdHlwZTogJ3N0cmluZycsIGRlc2NyaXB0aW9uOiAnXHU1MTczXHU4MDU0XHU0RUZCXHU1MkExIGlkXHVGRjFCXHU3RjNBXHU3NzAxXHU3NTI4XHU1RjUzXHU1MjREXHU0RUZCXHU1MkExJyB9LFxuICAgICAgICBzY29wZToge1xuICAgICAgICAgIHR5cGU6ICdhcnJheScsXG4gICAgICAgICAgZGVzY3JpcHRpb246ICdcdTc2RDFcdTU0MkNcdTgzMDNcdTU2RjRcdUZGMDhcdTU5MUFcdTRFMkFcdTRGMUFcdThCRERcdTUzRDZcdTVFNzZcdTk2QzZcdUZGMDknLFxuICAgICAgICAgIGl0ZW1zOiB7XG4gICAgICAgICAgICB0eXBlOiAnb2JqZWN0JyxcbiAgICAgICAgICAgIHByb3BlcnRpZXM6IHtcbiAgICAgICAgICAgICAga2luZDogeyB0eXBlOiAnc3RyaW5nJywgZW51bTogWydncm91cCcsICdwcml2YXRlJ10gfSxcbiAgICAgICAgICAgICAgY2hhdElkOiB7IHR5cGU6ICdzdHJpbmcnIH0sXG4gICAgICAgICAgICAgIHNlbmRlcnM6IHtcbiAgICAgICAgICAgICAgICB0eXBlOiAnYXJyYXknLFxuICAgICAgICAgICAgICAgIGl0ZW1zOiB7IHR5cGU6ICdzdHJpbmcnIH0sXG4gICAgICAgICAgICAgICAgZGVzY3JpcHRpb246ICdcdTUzRUFcdTc2RDFcdTU0MkNcdThGRDlcdTRFOUIgUVEgXHU1M0Y3XHVGRjFCXHU0RTBEXHU0RjIwXHU4ODY4XHU3OTNBXHU0RTBEXHU5NjUwXHU1MjM2XHVGRjBDXHU3QTdBXHU2NTcwXHU3RUM0XHU4ODY4XHU3OTNBXHU0RUZCXHU2MTBGXHU0RUJBJyxcbiAgICAgICAgICAgICAgfSxcbiAgICAgICAgICAgIH0sXG4gICAgICAgICAgICByZXF1aXJlZDogWydraW5kJywgJ2NoYXRJZCddLFxuICAgICAgICAgICAgYWRkaXRpb25hbFByb3BlcnRpZXM6IGZhbHNlLFxuICAgICAgICAgIH0sXG4gICAgICAgIH0sXG4gICAgICAgIHRyaWdnZXI6IHtcbiAgICAgICAgICB0eXBlOiAnb2JqZWN0JyxcbiAgICAgICAgICBkZXNjcmlwdGlvbjogJ1x1ODlFNlx1NTNEMVx1Njc2MVx1NEVGNicsXG4gICAgICAgICAgcHJvcGVydGllczoge1xuICAgICAgICAgICAgdHlwZTogeyB0eXBlOiAnc3RyaW5nJywgZW51bTogWydrZXl3b3JkJywgJ3NlbWFudGljJywgJ3JlcGx5J10gfSxcbiAgICAgICAgICAgIGtleXdvcmRzOiB7IHR5cGU6ICdhcnJheScsIGl0ZW1zOiB7IHR5cGU6ICdzdHJpbmcnIH0sIGRlc2NyaXB0aW9uOiAndHlwZT1rZXl3b3JkIFx1NjVGNlx1NEY3Rlx1NzUyOCcgfSxcbiAgICAgICAgICAgIGluc3RydWN0aW9uOiB7IHR5cGU6ICdzdHJpbmcnLCBkZXNjcmlwdGlvbjogJ3R5cGU9c2VtYW50aWMvcmVwbHkgXHU2NUY2XHU0RjdGXHU3NTI4XHVGRjFBXHU4RkQ5XHU2NzYxXHU2RDg4XHU2MDZGXHU2NjJGXHU1NDI2XHU2RUUxXHU4REIzXHU4QkU1XHU2NzYxXHU0RUY2JyB9LFxuICAgICAgICAgICAgbWlkOiB7IHR5cGU6ICdzdHJpbmcnLCBkZXNjcmlwdGlvbjogJ3R5cGU9cmVwbHkgXHU2NUY2XHU0RjdGXHU3NTI4XHVGRjFBXHU1NkRFXHU1OTBEXHU1NEVBXHU2NzYxXHU2RDg4XHU2MDZGJyB9LFxuICAgICAgICAgIH0sXG4gICAgICAgICAgcmVxdWlyZWQ6IFsndHlwZSddLFxuICAgICAgICAgIGFkZGl0aW9uYWxQcm9wZXJ0aWVzOiBmYWxzZSxcbiAgICAgICAgfSxcbiAgICAgICAgb25jZTogeyB0eXBlOiAnYm9vbGVhbicsIGRlc2NyaXB0aW9uOiAnXHU1M0VBXHU4OUU2XHU1M0QxXHU0RTAwXHU2QjIxXHVGRjFGXHU5RUQ4XHU4QkE0IGZhbHNlJyB9LFxuICAgICAgICB0cmlnZ2VyQWN0aW9uOiB7IHR5cGU6ICdzdHJpbmcnLCBkZXNjcmlwdGlvbjogJ1x1NTQ3RFx1NEUyRFx1NTQwRVx1NEVBNFx1N0VEOSBhZ2VudCBcdTc2ODRcdTRFMEJcdTRFMDBcdTZCNjVcdTYzMDdcdTRFRTRcdUZGMENcdTRGOEJcdTU5ODJcdTMwMENcdTkwMUFcdTc3RTUgbWFzdGVyXHUzMDBEJyB9LFxuICAgICAgfSxcbiAgICAgIHJlcXVpcmVkOiBbJ3RpdGxlJywgJ3Njb3BlJywgJ3RyaWdnZXInLCAndHJpZ2dlckFjdGlvbiddLFxuICAgICAgYWRkaXRpb25hbFByb3BlcnRpZXM6IGZhbHNlLFxuICAgIH0sXG4gIH0sXG4gIHtcbiAgICBuYW1lOiAndHJpZ2dlclN1YnNjcmlwdGlvbicsXG4gICAgZGVzY3JpcHRpb246ICdcdTYyOEFcdTRFMDBcdTRFMkFcdThCQTJcdTk2MDVcdTY4MDdcdThCQjBcdTRFM0FcdTVERjJcdTg5RTZcdTUzRDFcdUZGMENcdTVFNzZcdTUzRDZcdTU2REVcdTVCODNcdTc2ODQgdHJpZ2dlckFjdGlvblx1MzAwMlx1NEVDNVx1NUY1M1x1NUY1M1x1NTI0RFx1NkQ4OFx1NjA2Rlx1Nzg2RVx1NUI5RVx1NkVFMVx1OERCM1x1OEJBMlx1OTYwNVx1Njc2MVx1NEVGNlx1NjVGNlx1OEMwM1x1NzUyOFx1MzAwMicsXG4gICAgcGFyYW1ldGVyczoge1xuICAgICAgdHlwZTogJ29iamVjdCcsXG4gICAgICBwcm9wZXJ0aWVzOiB7IGlkOiB7IHR5cGU6ICdzdHJpbmcnLCBkZXNjcmlwdGlvbjogJ1x1OEJBMlx1OTYwNSBpZCcgfSB9LFxuICAgICAgcmVxdWlyZWQ6IFsnaWQnXSxcbiAgICAgIGFkZGl0aW9uYWxQcm9wZXJ0aWVzOiBmYWxzZSxcbiAgICB9LFxuICB9LFxuXVxuXG4vKipcbiAqIFx1NjI2N1x1ODg0Q1x1NEUwMFx1NEUyQVx1NURFNVx1NTE3N1x1MzAwMlxuICogQHBhcmFtIG5hbWUgXHU1REU1XHU1MTc3XHU1NDBEXHVGRjA4XHU0RTBFIFRPT0xfU0NIRU1BUyBcdTVCRjlcdTVFOTRcdUZGMDlcdTMwMDJcbiAqIEBwYXJhbSBhcmdzIFx1NkEyMVx1NTc4Qlx1N0VEOVx1NzY4NFx1NTNDMlx1NjU3MFx1MzAwMlxuICogQHBhcmFtIHJ1bnRpbWUgXHU2MjY3XHU4ODRDXHU3M0FGXHU1ODgzXHUzMDAyXG4gKiBAcmV0dXJucyBcdThGRDRcdTU2REVcdTdFRDlcdTZBMjFcdTU3OEJcdTc2ODQgSlNPTiArIFx1NUY1Mlx1NUM1RVx1NEVGQlx1NTJBMVx1MzAwMlxuICovXG5leHBvcnQgYXN5bmMgZnVuY3Rpb24gcnVuVG9vbChuYW1lOiBzdHJpbmcsIGFyZ3M6IFJlY29yZDxzdHJpbmcsIHVua25vd24+LCBydW50aW1lOiBUb29sUnVudGltZSk6IFByb21pc2U8VG9vbE91dGNvbWU+IHtcbiAgc3dpdGNoIChuYW1lKSB7XG4gICAgY2FzZSAncXVlcnlDb250YWN0cyc6XG4gICAgICByZXR1cm4gcXVlcnlDb250YWN0cyhhcmdzLCBydW50aW1lKVxuICAgIGNhc2UgJ3F1ZXJ5TWVzc2FnZXMnOlxuICAgICAgcmV0dXJuIHF1ZXJ5TWVzc2FnZXMoYXJncywgcnVudGltZSlcbiAgICBjYXNlICdxdWVyeUpvYnMnOlxuICAgICAgcmV0dXJuIHF1ZXJ5Sm9icyhhcmdzLCBydW50aW1lKVxuICAgIGNhc2UgJ3F1ZXJ5U3Vic2NyaXB0aW9ucyc6XG4gICAgICByZXR1cm4gcXVlcnlTdWJzY3JpcHRpb25zKGFyZ3MsIHJ1bnRpbWUpXG4gICAgY2FzZSAnam9iJzpcbiAgICAgIHJldHVybiB1cHNlcnRKb2IoYXJncywgcnVudGltZSlcbiAgICBjYXNlICdzZW5kTWVzc2FnZSc6XG4gICAgICByZXR1cm4gc2VuZE1lc3NhZ2UoYXJncywgcnVudGltZSlcbiAgICBjYXNlICdhc2snOlxuICAgICAgcmV0dXJuIGFzayhhcmdzLCBydW50aW1lKVxuICAgIGNhc2UgJ3N1YnNjcmlwdGlvbic6XG4gICAgICByZXR1cm4gY3JlYXRlU3Vic2NyaXB0aW9uKGFyZ3MsIHJ1bnRpbWUpXG4gICAgY2FzZSAndHJpZ2dlclN1YnNjcmlwdGlvbic6XG4gICAgICByZXR1cm4gdHJpZ2dlclN1YnNjcmlwdGlvbihhcmdzLCBydW50aW1lKVxuICAgIGRlZmF1bHQ6XG4gICAgICByZXR1cm4gZmFpbChgXHU2NzJBXHU3N0U1XHU1REU1XHU1MTc3XHVGRjFBJHtuYW1lfWApXG4gIH1cbn1cblxuLyoqXG4gKiBcdTY3RTVcdTRGMUFcdThCREQgLyBcdTdGQTRcdTYyMTBcdTU0NThcdTMwMDJcbiAqIEBwYXJhbSBhcmdzIFx1ODlDMSBUT09MX1NDSEVNQVNcdTMwMDJcbiAqIEBwYXJhbSBydW50aW1lIFx1NjI2N1x1ODg0Q1x1NzNBRlx1NTg4M1x1MzAwMlxuICogQHJldHVybnMgXHU0RjFBXHU4QkREXHU2MjE2XHU2MjEwXHU1NDU4XHU1MjE3XHU4ODY4XHUzMDAyXG4gKi9cbmZ1bmN0aW9uIHF1ZXJ5Q29udGFjdHMoYXJnczogUmVjb3JkPHN0cmluZywgdW5rbm93bj4sIHJ1bnRpbWU6IFRvb2xSdW50aW1lKTogVG9vbE91dGNvbWUge1xuICBjb25zdCBjaGF0SWQgPSBhc1RleHQoYXJncy5jaGF0SWQpXG4gIGlmIChjaGF0SWQpIHtcbiAgICBjb25zdCBtZW1iZXJzID0gcnVudGltZS5wcm92aWRlci5saXN0TWVtYmVycyhjaGF0SWQpXG4gICAgaWYgKCFtZW1iZXJzKSByZXR1cm4gZmFpbChgXHU0RTBEXHU2NjJGXHU3RkE0XHU0RjFBXHU4QkREXHU2MjE2XHU0RTBEXHU1QjU4XHU1NzI4XHVGRjFBJHtjaGF0SWR9YClcbiAgICByZXR1cm4gb2soeyBjaGF0SWQsIG1lbWJlcnM6IG1lbWJlcnMubWFwKGNvbnRhY3RWaWV3KSB9KVxuICB9XG4gIGNvbnN0IGtleXdvcmQgPSBhc1RleHQoYXJncy5rZXl3b3JkKS50b0xvd2VyQ2FzZSgpXG4gIGNvbnN0IGNoYXRzID0gcnVudGltZS5wcm92aWRlclxuICAgIC5saXN0Q29udGFjdHMoKVxuICAgIC5maWx0ZXIoKGNvbnRhY3QpID0+ICFrZXl3b3JkIHx8IGNvbnRhY3QubmFtZS50b0xvd2VyQ2FzZSgpLmluY2x1ZGVzKGtleXdvcmQpIHx8IGNvbnRhY3QuY2hhdElkLnRvTG93ZXJDYXNlKCkuaW5jbHVkZXMoa2V5d29yZCkpXG4gIHJldHVybiBvayh7IGNoYXRzOiBjaGF0cy5tYXAoY29udGFjdFZpZXcpIH0pXG59XG5cbi8qKlxuICogXHU4QkZCXHU0RjFBXHU4QkREXHU1Mzg2XHU1M0YyXHUzMDAyXG4gKiBAcGFyYW0gYXJncyBcdTg5QzEgVE9PTF9TQ0hFTUFTXHUzMDAyXG4gKiBAcGFyYW0gcnVudGltZSBcdTYyNjdcdTg4NENcdTczQUZcdTU4ODNcdTMwMDJcbiAqIEByZXR1cm5zIFx1NkQ4OFx1NjA2Rlx1NTIxN1x1ODg2OFx1RkYwOFx1NURGMlx1ODEzMVx1NTNCQlx1NTE4NVx1OTBFOFx1NUI1N1x1NkJCNVx1RkYwOVx1MzAwMlxuICovXG5mdW5jdGlvbiBxdWVyeU1lc3NhZ2VzKGFyZ3M6IFJlY29yZDxzdHJpbmcsIHVua25vd24+LCBydW50aW1lOiBUb29sUnVudGltZSk6IFRvb2xPdXRjb21lIHtcbiAgY29uc3QgY2hhdElkID0gYXNUZXh0KGFyZ3MuY2hhdElkKVxuICBpZiAoIWNoYXRJZCkgcmV0dXJuIGZhaWwoJ2NoYXRJZCBcdTRFMERcdTgwRkRcdTRFM0FcdTdBN0EnKVxuICBjb25zdCBsaW1pdCA9IGNsYW1wTnVtYmVyKGFyZ3MubGltaXQsIDIwLCAxLCA1MClcbiAgY29uc3Qga2V5d29yZCA9IGFzVGV4dChhcmdzLmtleXdvcmQpXG4gIGNvbnN0IHJlY29yZHMgPSBydW50aW1lLnByb3ZpZGVyXG4gICAgLnJlYWRNZXNzYWdlcyhjaGF0SWQsIGxpbWl0KVxuICAgIC5maWx0ZXIoKHJlY29yZCkgPT4gIWtleXdvcmQgfHwgcmVjb3JkLnRleHQuaW5jbHVkZXMoa2V5d29yZCkpXG4gIHJldHVybiBvayh7XG4gICAgY2hhdElkLFxuICAgIG1lc3NhZ2VzOiByZWNvcmRzLm1hcCgocmVjb3JkKSA9PiAoe1xuICAgICAgYXQ6IHJlY29yZC5hdCxcbiAgICAgIHVpZDogcmVjb3JkLnVpZCxcbiAgICAgIG5pY2s6IHJlY29yZC5uaWNrLFxuICAgICAgcm9sZTogcmVjb3JkLnJvbGUsXG4gICAgICB0ZXh0OiByZWNvcmQucmVjYWxsZWQgPyAnXHVGRjA4XHU1REYyXHU2NEE0XHU1NkRFXHVGRjA5JyA6IHJlY29yZC50ZXh0LFxuICAgICAgYXRCb3Q6IHJlY29yZC5hdEJvdCxcbiAgICB9KSksXG4gIH0pXG59XG5cbi8qKlxuICogXHU2N0U1XHU0RUZCXHU1MkExXHUzMDAyXG4gKiBAcGFyYW0gYXJncyBcdTg5QzEgVE9PTF9TQ0hFTUFTXHUzMDAyXG4gKiBAcGFyYW0gcnVudGltZSBcdTYyNjdcdTg4NENcdTczQUZcdTU4ODNcdTMwMDJcbiAqIEByZXR1cm5zIFx1NEVGQlx1NTJBMVx1NTIxN1x1ODg2OFx1NjIxNlx1NTM1NVx1NEUyQVx1NEVGQlx1NTJBMVx1MzAwMlxuICovXG5mdW5jdGlvbiBxdWVyeUpvYnMoYXJnczogUmVjb3JkPHN0cmluZywgdW5rbm93bj4sIHJ1bnRpbWU6IFRvb2xSdW50aW1lKTogVG9vbE91dGNvbWUge1xuICBjb25zdCBpZCA9IGFzVGV4dChhcmdzLmlkKVxuICBpZiAoaWQpIHtcbiAgICBjb25zdCBqb2IgPSBydW50aW1lLnN0b3JlLmpvYihpZClcbiAgICByZXR1cm4gam9iID8gb2soeyBqb2IgfSkgOiBmYWlsKGBcdTRFRkJcdTUyQTFcdTRFMERcdTVCNThcdTU3MjhcdUZGMUEke2lkfWApXG4gIH1cbiAgcmV0dXJuIG9rKHsgam9iczogcnVudGltZS5zdG9yZS5qb2JzKCkgfSlcbn1cblxuLyoqXG4gKiBcdTY3RTVcdThCQTJcdTk2MDVcdTMwMDJcbiAqIEBwYXJhbSBhcmdzIFx1ODlDMSBUT09MX1NDSEVNQVNcdTMwMDJcbiAqIEBwYXJhbSBydW50aW1lIFx1NjI2N1x1ODg0Q1x1NzNBRlx1NTg4M1x1MzAwMlxuICogQHJldHVybnMgXHU4QkEyXHU5NjA1XHU1MjE3XHU4ODY4XHU2MjE2XHU1MzU1XHU0RTJBXHU4QkEyXHU5NjA1XHUzMDAyXG4gKi9cbmZ1bmN0aW9uIHF1ZXJ5U3Vic2NyaXB0aW9ucyhhcmdzOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiwgcnVudGltZTogVG9vbFJ1bnRpbWUpOiBUb29sT3V0Y29tZSB7XG4gIGNvbnN0IGlkID0gYXNUZXh0KGFyZ3MuaWQpXG4gIGlmIChpZCkge1xuICAgIGNvbnN0IHN1YnNjcmlwdGlvbiA9IHJ1bnRpbWUuc3RvcmUuc3Vic2NyaXB0aW9uKGlkKVxuICAgIHJldHVybiBzdWJzY3JpcHRpb24gPyBvayh7IHN1YnNjcmlwdGlvbiB9KSA6IGZhaWwoYFx1OEJBMlx1OTYwNVx1NEUwRFx1NUI1OFx1NTcyOFx1RkYxQSR7aWR9YClcbiAgfVxuICByZXR1cm4gb2soeyBzdWJzY3JpcHRpb25zOiBydW50aW1lLnN0b3JlLnN1YnNjcmlwdGlvbnMoKSB9KVxufVxuXG4vKipcbiAqIFx1NjVCMFx1NUVGQVx1NjIxNlx1NjZGNFx1NjVCMFx1NEVGQlx1NTJBMVx1MzAwMlxuICogQHBhcmFtIGFyZ3MgXHU4OUMxIFRPT0xfU0NIRU1BU1x1MzAwMlxuICogQHBhcmFtIHJ1bnRpbWUgXHU2MjY3XHU4ODRDXHU3M0FGXHU1ODgzXHUzMDAyXG4gKiBAcmV0dXJucyBcdTRFRkJcdTUyQTEgaWRcdTMwMDJcbiAqL1xuZnVuY3Rpb24gdXBzZXJ0Sm9iKGFyZ3M6IFJlY29yZDxzdHJpbmcsIHVua25vd24+LCBydW50aW1lOiBUb29sUnVudGltZSk6IFRvb2xPdXRjb21lIHtcbiAgY29uc3QgaWQgPSBhc1RleHQoYXJncy5pZClcbiAgY29uc3Qgc3RhdGUgPSBhc0pvYlN0YXRlKGFyZ3Muc3RhdGUpXG4gIGlmIChhcmdzLnN0YXRlICE9PSB1bmRlZmluZWQgJiYgIXN0YXRlKSByZXR1cm4gZmFpbChgc3RhdGUgXHU1M0VBXHU4MEZEXHU2NjJGIG5lZWRzX2luZm8gLyBydW5uaW5nIC8gZG9uZSAvIHN0b3BwZWRgKVxuXG4gIGlmIChpZCkge1xuICAgIGNvbnN0IHVwZGF0ZWQgPSBydW50aW1lLnN0b3JlLnVwZGF0ZUpvYihpZCwge1xuICAgICAgbmFtZTogYXNUZXh0KGFyZ3MubmFtZSkgfHwgdW5kZWZpbmVkLFxuICAgICAgZGVzY3JpcHRpb246IGFyZ3MuZGVzY3JpcHRpb24gPT09IHVuZGVmaW5lZCA/IHVuZGVmaW5lZCA6IGFzVGV4dChhcmdzLmRlc2NyaXB0aW9uKSxcbiAgICAgIGFic3RyYWN0OiBhcmdzLmFic3RyYWN0ID09PSB1bmRlZmluZWQgPyB1bmRlZmluZWQgOiBhc1RleHQoYXJncy5hYnN0cmFjdCksXG4gICAgICBzdGF0ZTogc3RhdGUgPz8gdW5kZWZpbmVkLFxuICAgIH0pXG4gICAgaWYgKCF1cGRhdGVkKSByZXR1cm4gZmFpbChgXHU0RUZCXHU1MkExXHU0RTBEXHU1QjU4XHU1NzI4XHVGRjFBJHtpZH1gKVxuICAgIHJldHVybiB7IHJldHVybnM6IHsgb2s6IHRydWUsIGlkIH0sIGpvYklkOiBpZCB9XG4gIH1cblxuICBjb25zdCBqb2IgPSBydW50aW1lLnN0b3JlLmNyZWF0ZUpvYih7XG4gICAgbmFtZTogYXNUZXh0KGFyZ3MubmFtZSkgfHwgdW5kZWZpbmVkLFxuICAgIGRlc2NyaXB0aW9uOiBhcmdzLmRlc2NyaXB0aW9uID09PSB1bmRlZmluZWQgPyB1bmRlZmluZWQgOiBhc1RleHQoYXJncy5kZXNjcmlwdGlvbiksXG4gICAgYWJzdHJhY3Q6IGFyZ3MuYWJzdHJhY3QgPT09IHVuZGVmaW5lZCA/IHVuZGVmaW5lZCA6IGFzVGV4dChhcmdzLmFic3RyYWN0KSxcbiAgICBzdGF0ZTogc3RhdGUgPz8gdW5kZWZpbmVkLFxuICB9KVxuICByZXR1cm4geyByZXR1cm5zOiB7IG9rOiB0cnVlLCBpZDogam9iLmlkIH0sIGpvYklkOiBqb2IuaWQgfVxufVxuXG4vKipcbiAqIFx1NTNEMVx1NEUwMFx1Njc2MVx1NkQ4OFx1NjA2Rlx1MzAwMlxuICogQHBhcmFtIGFyZ3MgXHU4OUMxIFRPT0xfU0NIRU1BU1x1MzAwMlxuICogQHBhcmFtIHJ1bnRpbWUgXHU2MjY3XHU4ODRDXHU3M0FGXHU1ODgzXHUzMDAyXG4gKiBAcmV0dXJucyBvayArIG1pZFx1MzAwMlxuICovXG5hc3luYyBmdW5jdGlvbiBzZW5kTWVzc2FnZShhcmdzOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiwgcnVudGltZTogVG9vbFJ1bnRpbWUpOiBQcm9taXNlPFRvb2xPdXRjb21lPiB7XG4gIGNvbnN0IHRhcmdldCA9IGFzVGFyZ2V0KGFyZ3MudGFyZ2V0KSA/PyB7IGtpbmQ6ICdwcml2YXRlJyBhcyBjb25zdCwgY2hhdElkOiBydW50aW1lLmNoYXRJZCB9XG4gIGNvbnN0IHRleHQgPSBhc1RleHQoYXJncy50ZXh0KVxuICBpZiAoIXRleHQpIHJldHVybiBmYWlsKCd0ZXh0IFx1NEUwRFx1ODBGRFx1NEUzQVx1N0E3QScpXG4gIGNvbnN0IHNlbnQgPSBhd2FpdCBydW50aW1lLnByb3ZpZGVyLnNlbmRNZXNzYWdlKHRhcmdldCwgdGV4dClcbiAgaWYgKCFzZW50Lm9rKSByZXR1cm4gZmFpbChgXHU1M0QxXHU5MDAxXHU1OTMxXHU4RDI1XHVGRjFBJHt0YXJnZXQuY2hhdElkfSBcdTRFMERcdTVCNThcdTU3MjhcdTYyMTZcdTRFMERcdTUzRUZcdTUzRDFgKVxuICByZXR1cm4geyByZXR1cm5zOiB7IG9rOiB0cnVlLCBtaWQ6IHNlbnQubWlkIH0sIGpvYklkOiBydW50aW1lLmpvYklkIH1cbn1cblxuLyoqXG4gKiBcdTYzRDBcdTk1RUUgKyBcdTVFRkEgcmVwbHkgXHU4QkEyXHU5NjA1XHVGRjA4XHU0RTAwXHU2QjY1XHU1QjhDXHU2MjEwXHUzMDBDXHU5NUVFIG1hc3RlciBcdTVFNzZcdTdCNDlcdTU2REVcdTU5MERcdTMwMERcdUZGMDlcdTMwMDJcbiAqIEBwYXJhbSBhcmdzIFx1ODlDMSBUT09MX1NDSEVNQVNcdTMwMDJcbiAqIEBwYXJhbSBydW50aW1lIFx1NjI2N1x1ODg0Q1x1NzNBRlx1NTg4M1x1MzAwMlxuICogQHJldHVybnMgXHU4QkEyXHU5NjA1IGlkIFx1NEUwRSBtaWRcdTMwMDJcbiAqL1xuYXN5bmMgZnVuY3Rpb24gYXNrKGFyZ3M6IFJlY29yZDxzdHJpbmcsIHVua25vd24+LCBydW50aW1lOiBUb29sUnVudGltZSk6IFByb21pc2U8VG9vbE91dGNvbWU+IHtcbiAgY29uc3Qgam9iSWQgPSBhc1RleHQoYXJncy5qb2JJZCkgfHwgcnVudGltZS5qb2JJZFxuICBjb25zdCB0YXJnZXQgPSBhc1RhcmdldChhcmdzLnRhcmdldClcbiAgY29uc3QgcXVlc3Rpb24gPSBhc1RleHQoYXJncy50ZXh0KVxuICBpZiAoIWpvYklkKSByZXR1cm4gZmFpbCgnYXNrIFx1OTcwMFx1ODk4MSBqb2JJZFx1RkYwOFx1NTE0OFx1NUVGQVx1NEVGQlx1NTJBMVx1NTE4RFx1NjNEMFx1OTVFRVx1RkYwOScpXG4gIGlmICghdGFyZ2V0KSByZXR1cm4gZmFpbCgndGFyZ2V0IFx1OTcwMFx1ODk4MSBraW5kICsgY2hhdElkJylcbiAgaWYgKCFxdWVzdGlvbikgcmV0dXJuIGZhaWwoJ3RleHQgXHU0RTBEXHU4MEZEXHU0RTNBXHU3QTdBJylcblxuICBjb25zdCBzZW50ID0gYXdhaXQgcnVudGltZS5wcm92aWRlci5zZW5kTWVzc2FnZSh0YXJnZXQsIHF1ZXN0aW9uKVxuICBpZiAoIXNlbnQub2sgfHwgIXNlbnQubWlkKSByZXR1cm4gZmFpbChgXHU2M0QwXHU5NUVFXHU1M0QxXHU5MDAxXHU1OTMxXHU4RDI1XHVGRjFBJHt0YXJnZXQuY2hhdElkfWApXG5cbiAgY29uc3QgcmVwbHlTY29wZSA9IGFzU2NvcGUoYXJncy5yZXBseVNjb3BlKSA/PyB7IGtpbmQ6IHRhcmdldC5raW5kLCBjaGF0SWQ6IHRhcmdldC5jaGF0SWQsIHNlbmRlcnM6IG51bGwgfVxuICBjb25zdCBzdWJzY3JpcHRpb24gPSBydW50aW1lLnN0b3JlLmNyZWF0ZVN1YnNjcmlwdGlvbih7XG4gICAgdGl0bGU6IGBcdTdCNDlcdTVGODUgJHtyZXBseVNjb3BlLmNoYXRJZH0gXHU1NkRFXHU1OTBEXHVGRjFBJHtxdWVzdGlvbn1gLFxuICAgIGpvYklkLFxuICAgIHNjb3BlOiBbcmVwbHlTY29wZV0sXG4gICAgdHJpZ2dlcjoge1xuICAgICAgdHlwZTogJ3JlcGx5JyxcbiAgICAgIG1pZDogc2VudC5taWQsXG4gICAgICBpbnN0cnVjdGlvbjogYFx1NjcyQ1x1NkQ4OFx1NjA2Rlx1ODBGRFx1NTQyNlx1NTZERVx1N0I1NCBcdTIwMUMke3F1ZXN0aW9ufVx1MjAxRCBcdThGRDlcdTRFMkFcdTk1RUVcdTk4OThgLFxuICAgIH0sXG4gICAgb25jZTogdHJ1ZSxcbiAgICB0cmlnZ2VyQWN0aW9uOiBgXHU3RUU3XHU3RUVEXHU2M0E4XHU4RkRCIGpvYjoke2pvYklkfWAsXG4gIH0pXG4gIHJldHVybiB7XG4gICAgcmV0dXJuczogeyBvazogdHJ1ZSwgam9iSWQsIHN1YnNjcmlwdGlvbklkOiBzdWJzY3JpcHRpb24uaWQsIG1pZDogc2VudC5taWQgfSxcbiAgICBqb2JJZCxcbiAgfVxufVxuXG4vKipcbiAqIFx1NjVCMFx1NUVGQVx1OEJBMlx1OTYwNVx1MzAwMlxuICogQHBhcmFtIGFyZ3MgXHU4OUMxIFRPT0xfU0NIRU1BU1x1MzAwMlxuICogQHBhcmFtIHJ1bnRpbWUgXHU2MjY3XHU4ODRDXHU3M0FGXHU1ODgzXHUzMDAyXG4gKiBAcmV0dXJucyBcdThCQTJcdTk2MDUgaWRcdTMwMDJcbiAqL1xuZnVuY3Rpb24gY3JlYXRlU3Vic2NyaXB0aW9uKGFyZ3M6IFJlY29yZDxzdHJpbmcsIHVua25vd24+LCBydW50aW1lOiBUb29sUnVudGltZSk6IFRvb2xPdXRjb21lIHtcbiAgY29uc3QgdGl0bGUgPSBhc1RleHQoYXJncy50aXRsZSlcbiAgY29uc3Qgc2NvcGUgPSBhc1Njb3BlcyhhcmdzLnNjb3BlKVxuICBjb25zdCB0cmlnZ2VyID0gYXNUcmlnZ2VyKGFyZ3MudHJpZ2dlcilcbiAgY29uc3QgdHJpZ2dlckFjdGlvbiA9IGFzVGV4dChhcmdzLnRyaWdnZXJBY3Rpb24pXG4gIGlmICghdGl0bGUpIHJldHVybiBmYWlsKCd0aXRsZSBcdTRFMERcdTgwRkRcdTRFM0FcdTdBN0EnKVxuICBpZiAoIXNjb3BlLmxlbmd0aCkgcmV0dXJuIGZhaWwoJ3Njb3BlIFx1ODFGM1x1NUMxMVx1OTcwMFx1ODk4MVx1NEUwMFx1NEUyQVx1NEYxQVx1OEJERCcpXG4gIGlmICghdHJpZ2dlcikgcmV0dXJuIGZhaWwoJ3RyaWdnZXIudHlwZSBcdTUzRUFcdTgwRkRcdTY2MkYga2V5d29yZCAvIHNlbWFudGljIC8gcmVwbHlcdUZGMENcdTRFMTRcdTUzQzJcdTY1NzBcdTVCOENcdTY1NzQnKVxuICBpZiAoIXRyaWdnZXJBY3Rpb24pIHJldHVybiBmYWlsKCd0cmlnZ2VyQWN0aW9uIFx1NEUwRFx1ODBGRFx1NEUzQVx1N0E3QScpXG5cbiAgY29uc3Qgam9iSWQgPSBhc1RleHQoYXJncy5qb2JJZCkgfHwgcnVudGltZS5qb2JJZFxuICBjb25zdCBzdWJzY3JpcHRpb24gPSBydW50aW1lLnN0b3JlLmNyZWF0ZVN1YnNjcmlwdGlvbih7XG4gICAgdGl0bGUsXG4gICAgam9iSWQsXG4gICAgc2NvcGUsXG4gICAgdHJpZ2dlcixcbiAgICBvbmNlOiBhcmdzLm9uY2UgPT09IHRydWUsXG4gICAgdHJpZ2dlckFjdGlvbixcbiAgfSlcbiAgcmV0dXJuIHsgcmV0dXJuczogeyBvazogdHJ1ZSwgaWQ6IHN1YnNjcmlwdGlvbi5pZCB9LCBqb2JJZCB9XG59XG5cbi8qKlxuICogXHU2ODA3XHU4QkIwXHU4QkEyXHU5NjA1XHU1REYyXHU4OUU2XHU1M0QxXHUzMDAyXG4gKiBAcGFyYW0gYXJncyBcdTg5QzEgVE9PTF9TQ0hFTUFTXHUzMDAyXG4gKiBAcGFyYW0gcnVudGltZSBcdTYyNjdcdTg4NENcdTczQUZcdTU4ODNcdTMwMDJcbiAqIEByZXR1cm5zIHRyaWdnZXJBY3Rpb24gXHU0RTBFXHU1MTczXHU4MDU0XHU0RUZCXHU1MkExXHUzMDAyXG4gKi9cbmZ1bmN0aW9uIHRyaWdnZXJTdWJzY3JpcHRpb24oYXJnczogUmVjb3JkPHN0cmluZywgdW5rbm93bj4sIHJ1bnRpbWU6IFRvb2xSdW50aW1lKTogVG9vbE91dGNvbWUge1xuICBjb25zdCBpZCA9IGFzVGV4dChhcmdzLmlkKVxuICBpZiAoIWlkKSByZXR1cm4gZmFpbCgnaWQgXHU0RTBEXHU4MEZEXHU0RTNBXHU3QTdBJylcbiAgY29uc3Qgc3Vic2NyaXB0aW9uID0gcnVudGltZS5zdG9yZS5zdWJzY3JpcHRpb24oaWQpXG4gIGlmICghc3Vic2NyaXB0aW9uKSByZXR1cm4gZmFpbChgXHU4QkEyXHU5NjA1XHU0RTBEXHU1QjU4XHU1NzI4XHVGRjFBJHtpZH1gKVxuICBpZiAoc3Vic2NyaXB0aW9uLnN0YXR1cyAhPT0gJ2FjdGl2ZScpIHJldHVybiBmYWlsKGBcdThCQTJcdTk2MDVcdTVERjJcdTdFRDNcdTY3NUZcdUZGMUEke2lkfWApXG5cbiAgcnVudGltZS5zdG9yZS51cGRhdGVTdWJzY3JpcHRpb24oaWQsIHtcbiAgICB0cmlnZ2VyZWRDb3VudDogc3Vic2NyaXB0aW9uLnRyaWdnZXJlZENvdW50ICsgMSxcbiAgICBsYXN0VHJpZ2dlcmVkQXQ6IHJ1bnRpbWUubm93KCksXG4gICAgLi4uKHN1YnNjcmlwdGlvbi5vbmNlID8geyBzdGF0dXM6ICdlbmRlZCcgYXMgY29uc3QgfSA6IHt9KSxcbiAgfSlcbiAgcmV0dXJuIHtcbiAgICByZXR1cm5zOiB7IG9rOiB0cnVlLCB0cmlnZ2VyQWN0aW9uOiBzdWJzY3JpcHRpb24udHJpZ2dlckFjdGlvbiwgam9iSWQ6IHN1YnNjcmlwdGlvbi5qb2JJZCB9LFxuICAgIGpvYklkOiBzdWJzY3JpcHRpb24uam9iSWQgPz8gcnVudGltZS5qb2JJZCxcbiAgfVxufVxuXG4vKipcbiAqIFx1NjI4QVx1NEYxQVx1OEJERFx1NjNDRlx1OEZGMFx1NTM4Qlx1NjIxMFx1N0VEOVx1NkEyMVx1NTc4Qlx1NzcwQlx1NzY4NFx1N0VBRiBKU09OXHUzMDAyXG4gKiBAcGFyYW0gY29udGFjdCBcdTRGMUFcdThCRERcdTYzQ0ZcdThGRjBcdTMwMDJcbiAqIEByZXR1cm5zIFx1NTNFQVx1NEZERFx1NzU1OVx1NTFCM1x1N0I1Nlx1OTcwMFx1ODk4MVx1NzY4NFx1NUI1N1x1NkJCNVx1MzAwMlxuICovXG5mdW5jdGlvbiBjb250YWN0Vmlldyhjb250YWN0OiBDb250YWN0KTogUmVjb3JkPHN0cmluZywgdW5rbm93bj4ge1xuICByZXR1cm4ge1xuICAgIGtpbmQ6IGNvbnRhY3Qua2luZCxcbiAgICBjaGF0SWQ6IGNvbnRhY3QuY2hhdElkLFxuICAgIG5hbWU6IGNvbnRhY3QubmFtZSxcbiAgICB1aW46IGNvbnRhY3QudWluLFxuICAgIG1lbWJlckNvdW50OiBjb250YWN0Lm1lbWJlckNvdW50LFxuICAgIG93bmVySW46IGNvbnRhY3Qub3duZXJJbixcbiAgfVxufVxuXG4vKipcbiAqIFx1NTkzMVx1OEQyNVx1N0VEM1x1Njc5Q1x1MzAwMlxuICogQHBhcmFtIGVycm9yIFx1NEUwMFx1NTNFNVx1OEJERFx1NTM5Rlx1NTZFMFx1MzAwMlxuICogQHJldHVybnMgeyBvazpmYWxzZSwgZXJyb3IgfVx1MzAwMlxuICovXG5mdW5jdGlvbiBmYWlsKGVycm9yOiBzdHJpbmcpOiBUb29sT3V0Y29tZSB7XG4gIHJldHVybiB7IHJldHVybnM6IHsgb2s6IGZhbHNlLCBlcnJvciB9LCBqb2JJZDogbnVsbCB9XG59XG5cbi8qKlxuICogXHU2MjEwXHU1MjlGXHU3RUQzXHU2NzlDXHUzMDAyXG4gKiBAcGFyYW0gcmV0dXJucyBcdThGRDRcdTU2REVcdTVCNTdcdTZCQjVcdTMwMDJcbiAqIEByZXR1cm5zIHsgb2s6dHJ1ZSwgLi4ucmV0dXJucyB9XHUzMDAyXG4gKi9cbmZ1bmN0aW9uIG9rKHJldHVybnM6IFJlY29yZDxzdHJpbmcsIHVua25vd24+KTogVG9vbE91dGNvbWUge1xuICByZXR1cm4geyByZXR1cm5zOiB7IG9rOiB0cnVlLCAuLi5yZXR1cm5zIH0sIGpvYklkOiBudWxsIH1cbn1cblxuLyoqXG4gKiBcdThCRkJcdTVCNTdcdTdCMjZcdTRFMzJcdTUzQzJcdTY1NzBcdTMwMDJcbiAqIEBwYXJhbSB2YWx1ZSBcdTUzOUZcdTU5Q0JcdTUwM0NcdTMwMDJcbiAqIEByZXR1cm5zIFx1NTNCQlx1N0E3QVx1NzY3RFx1NTQwRVx1NzY4NFx1NUI1N1x1N0IyNlx1NEUzMlx1RkYxQlx1OTc1RVx1NUI1N1x1N0IyNlx1NEUzMlx1N0VEOVx1N0E3QVx1NEUzMlx1MzAwMlxuICovXG5mdW5jdGlvbiBhc1RleHQodmFsdWU6IHVua25vd24pOiBzdHJpbmcge1xuICByZXR1cm4gdHlwZW9mIHZhbHVlID09PSAnc3RyaW5nJyA/IHZhbHVlLnRyaW0oKSA6ICcnXG59XG5cbi8qKlxuICogXHU4QkZCXHU2NTcwXHU1QjU3XHU1M0MyXHU2NTcwXHU1RTc2XHU1OTM5XHU1MjMwXHU1MzNBXHU5NUY0XHU5MUNDXHUzMDAyXG4gKiBAcGFyYW0gdmFsdWUgXHU1MzlGXHU1OUNCXHU1MDNDXHUzMDAyXG4gKiBAcGFyYW0gZmFsbGJhY2sgXHU3RjNBXHU3NzAxXHU1MDNDXHUzMDAyXG4gKiBAcGFyYW0gbWluIFx1NEUwQlx1OTY1MFx1MzAwMlxuICogQHBhcmFtIG1heCBcdTRFMEFcdTk2NTBcdTMwMDJcbiAqIEByZXR1cm5zIFx1NTkzOVx1NTk3RFx1NzY4NFx1NjU3NFx1NjU3MFx1MzAwMlxuICovXG5mdW5jdGlvbiBjbGFtcE51bWJlcih2YWx1ZTogdW5rbm93biwgZmFsbGJhY2s6IG51bWJlciwgbWluOiBudW1iZXIsIG1heDogbnVtYmVyKTogbnVtYmVyIHtcbiAgY29uc3QgbnVtYmVyID0gdHlwZW9mIHZhbHVlID09PSAnbnVtYmVyJyAmJiBOdW1iZXIuaXNGaW5pdGUodmFsdWUpID8gTWF0aC5mbG9vcih2YWx1ZSkgOiBmYWxsYmFja1xuICByZXR1cm4gTWF0aC5taW4obWF4LCBNYXRoLm1heChtaW4sIG51bWJlcikpXG59XG5cbi8qKlxuICogXHU4QkZCXHU0RUZCXHU1MkExXHU3MkI2XHU2MDAxXHUzMDAyXG4gKiBAcGFyYW0gdmFsdWUgXHU1MzlGXHU1OUNCXHU1MDNDXHUzMDAyXG4gKiBAcmV0dXJucyBcdTU0MDhcdTZDRDVcdTcyQjZcdTYwMDFcdUZGMUJcdTRFMERcdTU0MDhcdTZDRDVcdTdFRDkgbnVsbFx1MzAwMlxuICovXG5mdW5jdGlvbiBhc0pvYlN0YXRlKHZhbHVlOiB1bmtub3duKTogSm9iU3RhdGUgfCBudWxsIHtcbiAgcmV0dXJuIHZhbHVlID09PSAnbmVlZHNfaW5mbycgfHwgdmFsdWUgPT09ICdydW5uaW5nJyB8fCB2YWx1ZSA9PT0gJ2RvbmUnIHx8IHZhbHVlID09PSAnc3RvcHBlZCcgPyB2YWx1ZSA6IG51bGxcbn1cblxuLyoqXG4gKiBcdThCRkJcdTUzRDFcdTkwMDFcdTc2RUVcdTY4MDdcdTMwMDJcbiAqIEBwYXJhbSB2YWx1ZSBcdTUzOUZcdTU5Q0JcdTUwM0NcdTMwMDJcbiAqIEByZXR1cm5zIFx1NTQwOFx1NkNENVx1NzZFRVx1NjgwN1x1RkYxQlx1NEUwRFx1NTQwOFx1NkNENVx1N0VEOSBudWxsXHUzMDAyXG4gKi9cbmZ1bmN0aW9uIGFzVGFyZ2V0KHZhbHVlOiB1bmtub3duKTogU2VuZFRhcmdldCB8IG51bGwge1xuICBpZiAoIXZhbHVlIHx8IHR5cGVvZiB2YWx1ZSAhPT0gJ29iamVjdCcpIHJldHVybiBudWxsXG4gIGNvbnN0IHJlY29yZCA9IHZhbHVlIGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+XG4gIGNvbnN0IGtpbmQgPSByZWNvcmQua2luZFxuICBjb25zdCBjaGF0SWQgPSBhc1RleHQocmVjb3JkLmNoYXRJZClcbiAgaWYgKChraW5kICE9PSAnZ3JvdXAnICYmIGtpbmQgIT09ICdwcml2YXRlJykgfHwgIWNoYXRJZCkgcmV0dXJuIG51bGxcbiAgcmV0dXJuIHsga2luZCwgY2hhdElkIH1cbn1cblxuLyoqXG4gKiBcdThCRkJcdTc2RDFcdTU0MkNcdTgzMDNcdTU2RjRcdTMwMDJcbiAqIEBwYXJhbSB2YWx1ZSBcdTUzOUZcdTU5Q0JcdTUwM0NcdTMwMDJcbiAqIEByZXR1cm5zIFx1NTQwOFx1NkNENVx1ODMwM1x1NTZGNFx1RkYxQlx1NEUwRFx1NTQwOFx1NkNENVx1N0VEOSBudWxsXHUzMDAyXG4gKi9cbmZ1bmN0aW9uIGFzU2NvcGUodmFsdWU6IHVua25vd24pOiBXYXRjaFNjb3BlIHwgbnVsbCB7XG4gIGNvbnN0IHRhcmdldCA9IGFzVGFyZ2V0KHZhbHVlKVxuICBpZiAoIXRhcmdldCkgcmV0dXJuIG51bGxcbiAgY29uc3QgcmVjb3JkID0gdmFsdWUgYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj5cbiAgY29uc3Qgc2VuZGVycyA9IHJlY29yZC5zZW5kZXJzXG4gIHJldHVybiB7XG4gICAga2luZDogdGFyZ2V0LmtpbmQsXG4gICAgY2hhdElkOiB0YXJnZXQuY2hhdElkLFxuICAgIHNlbmRlcnM6IEFycmF5LmlzQXJyYXkoc2VuZGVycykgPyBzZW5kZXJzLmZpbHRlcigoaXRlbSk6IGl0ZW0gaXMgc3RyaW5nID0+IHR5cGVvZiBpdGVtID09PSAnc3RyaW5nJykgOiBudWxsLFxuICB9XG59XG5cbi8qKlxuICogXHU4QkZCXHU3NkQxXHU1NDJDXHU4MzAzXHU1NkY0XHU2NTcwXHU3RUM0XHUzMDAyXG4gKiBAcGFyYW0gdmFsdWUgXHU1MzlGXHU1OUNCXHU1MDNDXHUzMDAyXG4gKiBAcmV0dXJucyBcdTU0MDhcdTZDRDVcdTgzMDNcdTU2RjRcdTUyMTdcdTg4NjhcdUZGMDhcdThERjNcdThGQzdcdTRFMERcdTU0MDhcdTZDRDVcdTk4NzlcdUZGMDlcdTMwMDJcbiAqL1xuZnVuY3Rpb24gYXNTY29wZXModmFsdWU6IHVua25vd24pOiBXYXRjaFNjb3BlW10ge1xuICBpZiAoIUFycmF5LmlzQXJyYXkodmFsdWUpKSByZXR1cm4gW11cbiAgcmV0dXJuIHZhbHVlLm1hcChhc1Njb3BlKS5maWx0ZXIoKHNjb3BlKTogc2NvcGUgaXMgV2F0Y2hTY29wZSA9PiBzY29wZSAhPT0gbnVsbClcbn1cblxuLyoqXG4gKiBcdThCRkJcdThCQTJcdTk2MDVcdTg5RTZcdTUzRDFcdTY3NjFcdTRFRjZcdTMwMDJcbiAqIEBwYXJhbSB2YWx1ZSBcdTUzOUZcdTU5Q0JcdTUwM0NcdTMwMDJcbiAqIEByZXR1cm5zIFx1NTQwOFx1NkNENVx1Njc2MVx1NEVGNlx1RkYxQlx1NEUwRFx1NTQwOFx1NkNENVx1N0VEOSBudWxsXHUzMDAyXG4gKi9cbmZ1bmN0aW9uIGFzVHJpZ2dlcih2YWx1ZTogdW5rbm93bik6IFN1YnNjcmlwdGlvblRyaWdnZXIgfCBudWxsIHtcbiAgaWYgKCF2YWx1ZSB8fCB0eXBlb2YgdmFsdWUgIT09ICdvYmplY3QnKSByZXR1cm4gbnVsbFxuICBjb25zdCByZWNvcmQgPSB2YWx1ZSBhcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPlxuICBjb25zdCB0eXBlID0gcmVjb3JkLnR5cGVcbiAgaWYgKHR5cGUgPT09ICdrZXl3b3JkJykge1xuICAgIGNvbnN0IGtleXdvcmRzID0gQXJyYXkuaXNBcnJheShyZWNvcmQua2V5d29yZHMpXG4gICAgICA/IHJlY29yZC5rZXl3b3Jkcy5maWx0ZXIoKGl0ZW0pOiBpdGVtIGlzIHN0cmluZyA9PiB0eXBlb2YgaXRlbSA9PT0gJ3N0cmluZycgJiYgaXRlbS50cmltKCkubGVuZ3RoID4gMClcbiAgICAgIDogW11cbiAgICByZXR1cm4geyB0eXBlOiAna2V5d29yZCcsIGtleXdvcmRzIH1cbiAgfVxuICBpZiAodHlwZSA9PT0gJ3NlbWFudGljJykge1xuICAgIGNvbnN0IGluc3RydWN0aW9uID0gYXNUZXh0KHJlY29yZC5pbnN0cnVjdGlvbilcbiAgICByZXR1cm4gaW5zdHJ1Y3Rpb24gPyB7IHR5cGU6ICdzZW1hbnRpYycsIGluc3RydWN0aW9uIH0gOiBudWxsXG4gIH1cbiAgaWYgKHR5cGUgPT09ICdyZXBseScpIHtcbiAgICBjb25zdCBtaWQgPSBhc1RleHQocmVjb3JkLm1pZClcbiAgICBjb25zdCBpbnN0cnVjdGlvbiA9IGFzVGV4dChyZWNvcmQuaW5zdHJ1Y3Rpb24pXG4gICAgcmV0dXJuIG1pZCAmJiBpbnN0cnVjdGlvbiA/IHsgdHlwZTogJ3JlcGx5JywgbWlkLCBpbnN0cnVjdGlvbiB9IDogbnVsbFxuICB9XG4gIHJldHVybiBudWxsXG59XG5cbi8qKiBcdThCQTJcdTk2MDVcdTg5RTZcdTUzRDFcdTY3NjFcdTRFRjZcdTY2MkZcdTU0MjZcdTk3MDBcdTg5ODEgQUkgXHU1MjI0XHU1QjlBXHVGRjA4cmVwbHkgLyBzZW1hbnRpY1x1RkYwOVx1MzAwMiAqL1xuZXhwb3J0IGZ1bmN0aW9uIG5lZWRzSnVkZ2VtZW50KHN1YnNjcmlwdGlvbjogU3Vic2NyaXB0aW9uKTogYm9vbGVhbiB7XG4gIHJldHVybiBzdWJzY3JpcHRpb24udHJpZ2dlci50eXBlICE9PSAna2V5d29yZCdcbn1cbiIsICIvLyBMdW1hIFx1MDBCNyBhZ2VudC1sb29wIFx1NzY4NFx1NjNEMFx1NzkzQVx1OEJDRFx1MzAwMlxuLy9cbi8vIFx1NkJDRlx1NkIyMVx1NTUyNFx1OTE5Mlx1OTBGRFx1OTFDRFx1NjVCMFx1NjJGQ1x1NEUwMFx1NEVGRFx1MzAwQ1x1NzNCMFx1NTczQVx1MzAwRFx1RkYxQVx1NEYxQVx1OEJERFx1NTIxN1x1ODg2OFx1MzAwMVx1NjcwMFx1OEZEMVx1NkQ4OFx1NjA2Rlx1MzAwMVx1NEVGQlx1NTJBMVx1MzAwMVx1OEJBMlx1OTYwNVx1MzAwMVx1NjcyQ1x1Njc2MVx1NkQ4OFx1NjA2Rlx1MzAwMVx1ODlFNlx1NTNEMVx1Njc2NVx1NkU5MFx1MzAwMlxuLy8gXHU0RTBEXHU1MDVBXHU4REU4XHU4RjZFXHU3RjEzXHU1QjU4XHVGRjBDXHU0RkREXHU4QkMxXHU2QTIxXHU1NzhCXHU3NzBCXHU1MjMwXHU3Njg0XHU3MkI2XHU2MDAxXHU1NDhDXHU0RUQzXHU1RTkzXHU5MUNDXHU3Njg0XHU1QjlFXHU0RjUzXHU0RTAwXHU4MUY0XHVGRjA4XHU4QzAzXHU4QkQ1XHU2NUY2XHU0RTVGXHU2NkY0XHU1QkI5XHU2NjEzXHU1OTBEXHU3M0IwXHVGRjA5XHUzMDAyXG5cbmltcG9ydCB0eXBlIHsgQ2hhdFByb3ZpZGVyIH0gZnJvbSAnLi9wb3J0cy5qcydcbmltcG9ydCB0eXBlIHsgRW50aXR5U3RvcmUgfSBmcm9tICcuL3N0b3JlLmpzJ1xuaW1wb3J0IHR5cGUgeyBTdWJzY3JpcHRpb24sIFdha2VDYXVzZSB9IGZyb20gJy4vdHlwZXMuanMnXG5cbi8qKiBcdTZCQ0ZcdTRFMkFcdTRGMUFcdThCRERcdTU3MjhcdTYzRDBcdTc5M0FcdThCQ0RcdTkxQ0NcdTVFMjZcdTU5MUFcdTVDMTFcdTY3NjFcdTY3MDBcdThGRDFcdTZEODhcdTYwNkZcdTMwMDIgKi9cbmNvbnN0IE1FU1NBR0VTX1BFUl9DSEFUID0gOFxuXG4vKipcbiAqIFx1N0NGQlx1N0VERlx1NjNEMFx1NzkzQVx1OEJDRFx1RkYxQVx1ODlEMlx1ODI3MiArIFx1NURFNVx1NTE3N1x1NEY3Rlx1NzUyOFx1ODlDNFx1NTIxOVx1MzAwMlxuICogQHJldHVybnMgXHU1NkZBXHU1QjlBXHU2NTg3XHU2ODQ4XHUzMDAyXG4gKi9cbmV4cG9ydCBmdW5jdGlvbiBidWlsZFN5c3RlbVByb21wdCgpOiBzdHJpbmcge1xuICByZXR1cm4gW1xuICAgICdcdTRGNjBcdTY2MkZcdTRFMDBcdTRFMkEgUVEgXHU1MkE5XHU2MjRCXHVGRjBDXHU1NDBEXHU1QjU3XHU1M0VCIEx1bWFcdTMwMDJcdTRGNjBcdTY2RkZcdTRFM0JcdTRFQkFcdTU5MDRcdTc0MDYgUVEgXHU0RTBBXHU3Njg0XHU2RDg4XHU2MDZGXHVGRjBDXHU2NUUyXHU4MEZEXHU3NkY0XHU2M0E1XHU4MDRBXHU1OTI5XHVGRjBDXHU0RTVGXHU4MEZEXHU5NTdGXHU2NzFGXHU4RERGXHU4RTJBXHU0RThCXHU2MEM1XHUzMDAyJyxcbiAgICAnJyxcbiAgICAnXHU1REU1XHU0RjVDXHU2NUI5XHU1RjBGXHVGRjFBJyxcbiAgICAnLSBcdTZCQ0ZcdTRFMDBcdThGNkVcdTkwRkRcdTRGMUFcdTYyRkZcdTUyMzBcdTVCOENcdTY1NzRcdTczQjBcdTU3M0FcdUZGMDhcdTRGMUFcdThCRERcdTUyMTdcdTg4NjhcdTMwMDFcdTY3MDBcdThGRDFcdTZEODhcdTYwNkZcdTMwMDFcdTRFRkJcdTUyQTFcdTMwMDFcdThCQTJcdTk2MDVcdTMwMDFcdTY3MkNcdTY3NjFcdTZEODhcdTYwNkZcdTMwMDFcdTg5RTZcdTUzRDFcdTY3NjVcdTZFOTBcdUZGMDlcdUZGMENcdTVERjJcdTc3RTVcdTRGRTFcdTYwNkZcdTRFMERcdTc1MjhcdTkxQ0RcdTU5MERcdTY3RTVcdThCRTJcdTMwMDInLFxuICAgICctIFx1NjI0MFx1NjcwOVx1NTJBOFx1NEY1Q1x1OTBGRFx1OTAxQVx1OEZDN1x1NURFNVx1NTE3N1x1NUI4Q1x1NjIxMFx1RkYxQlx1NEUwRFx1ODk4MVx1N0YxNlx1OTAyMCBjaGF0SWRcdUZGMENcdTRFMDBcdTVGOEJcdTRGN0ZcdTc1MjhcdTczQjBcdTU3M0FcdTUyMTdcdTUxRkFcdTc2ODRcdTRGMUFcdThCREQgaWRcdTMwMDInLFxuICAgICctIFx1OTcwMFx1ODk4MVx1OERFOFx1NTkxQVx1OEY2RVx1NjNBOFx1OEZEQlx1NzY4NFx1NEU4Qlx1NjBDNVx1RkYwQ1x1NTE0OFx1NzUyOCBqb2IgXHU1REU1XHU1MTc3XHU1RUZBXHU0RUZCXHU1MkExXHVGRjFCXHU0RTRCXHU1NDBFXHU3NTI4XHU1NDBDXHU0RTAwXHU0RTJBIGpvYklkIFx1NjZGNFx1NjVCMFx1NjQ1OFx1ODk4MVx1NTQ4Q1x1NzJCNlx1NjAwMVx1MzAwMicsXG4gICAgJy0gXHU5NzAwXHU4OTgxXHU2N0QwXHU0RUJBXHU3ODZFXHU4QkE0XHU0RkUxXHU2MDZGXHU2NUY2XHVGRjBDXHU3NTI4IGFzayBcdTVERTVcdTUxNzdcdUZGMDhcdTUzRDFcdTk1RUVcdTk4OTggKyBcdTgxRUFcdTUyQThcdTVFRkEgcmVwbHkgXHU4QkEyXHU5NjA1XHVGRjA5XHVGRjBDXHU0RTBEXHU4OTgxXHU1M0VBXHU1M0QxXHU2RDg4XHU2MDZGXHU1MEJCXHU3QjQ5XHUzMDAyJyxcbiAgICAnLSBcdTc1MjhcdTYyMzdcdTYzRDBcdTUyMzBcdTc2ODRcdTdGQTRcdTU0MEQvXHU0RUJBXHU1NDBEXHVGRjBDXHU1OTgyXHU2NzlDXHU0RjFBXHU4QkREXHU1MjE3XHU4ODY4XHU5MUNDXHU2Q0ExXHU2NzA5XHU1QjhDXHU1MTY4XHU1NDBDXHU1NDBEXHU3Njg0XHU0RjFBXHU4QkREXHVGRjBDXHU1MTQ4XHU3NTI4IGFzayBcdTU0MTFcdTRFM0JcdTRFQkFcdTc4NkVcdThCQTRcdTYzMDdcdTc2ODRcdTY2MkZcdTU0RUFcdTRFMDBcdTRFMkFcdUZGMENcdTRFMERcdTg5ODFcdTk3NjBcdTU0MERcdTVCNTdcdTUzMDVcdTU0MkJcdTUxNzNcdTdDRkJcdTgxRUFcdTg4NENcdTczMUNcdTZENEJcdTMwMDInLFxuICAgICctIFx1NTE3M1x1OTUyRVx1NEZFMVx1NjA2Rlx1NUMxQVx1NjcyQVx1Nzg2RVx1OEJBNFx1NzY4NFx1NEVGQlx1NTJBMVx1RkYwQ3N0YXRlIFx1NzUyOCBuZWVkc19pbmZvXHVGRjFCXHU3ODZFXHU4QkE0XHU2RTA1XHU2OTVBXHU1RTc2XHU1RjAwXHU1OUNCXHU2M0E4XHU4RkRCXHU1NDBFXHU1MThEXHU2NTM5XHU2MjEwIHJ1bm5pbmdcdTMwMDInLFxuICAgICctIFx1OTcwMFx1ODk4MVx1NzZFRlx1NEY0Rlx1NTQwRVx1N0VFRFx1NkQ4OFx1NjA2Rlx1NjVGNlx1RkYwQ1x1NzUyOCBzdWJzY3JpcHRpb24gXHU1REU1XHU1MTc3XHVGRjFBXHU1MTczXHU5NTJFXHU4QkNEXHU2NzYxXHU0RUY2XHU3NTI4IGtleXdvcmRcdUZGMENcdThCRURcdTRFNDlcdTY3NjFcdTRFRjZcdTc1Mjggc2VtYW50aWNcdUZGMENcdTdCNDlcdTVGODVcdTY3RDBcdTY3NjFcdTZEODhcdTYwNkZcdTc2ODRcdTU2REVcdTU5MERcdTc1MjggcmVwbHlcdTMwMDInLFxuICAgICctIFx1NUY1M1x1MzAwQ1x1ODlFNlx1NTNEMVx1Njc2NVx1NkU5MFx1MzAwRFx1NjYzRVx1NzkzQVx1NjdEMFx1NEUyQVx1OEJBMlx1OTYwNVx1ODhBQlx1NTQ3RFx1NEUyRFx1NjVGNlx1RkYwQ1x1NUZDNVx1OTg3Qlx1NjI2N1x1ODg0Q1x1NUI4M1x1NzY4NFx1ODlFNlx1NTNEMVx1NTJBOFx1NEY1Q1x1MzAwMicsXG4gICAgJy0gXHU1REU1XHU1MTc3XHU4RkQ0XHU1NkRFIHRyaWdnZXJBY3Rpb24gXHU2NUY2XHVGRjBDXHU2MzA5XHU1QjgzXHU3RUU3XHU3RUVEXHU2M0E4XHU4RkRCXHVGRjBDXHU3NkY0XHU1MjMwXHU3ODZFXHU1QjlFXHU0RTBEXHU5NzAwXHU4OTgxXHU1MThEXHU4QzAzXHU3NTI4XHU1REU1XHU1MTc3XHUzMDAyJyxcbiAgICAnLSBcdTRFRkJcdTUyQTFcdTcyQjZcdTYwMDFcdTU0MkJcdTRFNDlcdUZGMUFuZWVkc19pbmZvIFx1N0YzQVx1NEZFMVx1NjA2Rlx1MzAwMXJ1bm5pbmcgXHU2M0E4XHU4RkRCXHU0RTJEXHUzMDAxZG9uZSBcdTVCOENcdTYyMTBcdTMwMDFzdG9wcGVkIFx1NTA1Q1x1NkI2Mlx1MzAwMlx1NEVGQlx1NTJBMVx1NjcwOVx1NjVCMFx1OEZEQlx1NUM1NVx1NUMzMVx1NTNDQVx1NjVGNlx1NjZGNFx1NjVCMCBhYnN0cmFjdFx1MzAwMicsXG4gICAgJy0gXHU2NjZFXHU5MDFBXHU2RDg4XHU2MDZGXHU5NzAwXHU4OTgxXHU1NkRFXHU1RTk0XHU2NUY2XHU2MjREXHU4QzAzXHU3NTI4IHNlbmRNZXNzYWdlXHVGRjFCXHU3RkE0XHU5MUNDXHU2Q0ExIEAgXHU0RjYwXHU3Njg0XHU5NUYyXHU4MDRBXHU0RTBEXHU4OTgxXHU2M0QyXHU4QkREXHUzMDAyJyxcbiAgICAnLSBcdTY3MDBcdTU0MEVcdTRFMDBcdThGNkVcdTU5ODJcdTY3OUNcdTRGNjBcdTY3MDlcdThCRERcdTg5ODFcdThCRjRcdUZGMENcdTRFMTRcdTVGNTNcdTUyNERcdTY2MkZcdTRFM0JcdTRFQkFcdTc5QzFcdTgwNEFcdUZGMENcdTUzRUZcdTRFRTVcdTc2RjRcdTYzQTVcdThGOTNcdTUxRkFcdTY1ODdcdTVCNTdcdUZGMDhcdTRGMUFcdTUzRDFcdTdFRDlcdTRFM0JcdTRFQkFcdUZGMDlcdUZGMUJcdTUxNzZcdTRFRDZcdTU3M0FcdTY2NkZcdThCRjdcdTc1Mjggc2VuZE1lc3NhZ2VcdTMwMDInLFxuICAgICctIFx1NEUwRFx1ODk4MVx1OEY5M1x1NTFGQVx1NEUwRVx1NURFNVx1NTE3N1x1NjVFMFx1NTE3M1x1NzY4NFx1ODlFM1x1OTFDQVx1NjAyN1x1OTU3Rlx1NjU4N1x1MzAwMicsXG4gIF0uam9pbignXFxuJylcbn1cblxuLyoqXG4gKiBcdTYyRkNcdTUxRkFcdTY3MkNcdThGNkVcdTc2ODRcdTc1MjhcdTYyMzdcdTZEODhcdTYwNkZcdUZGMDhcdTczQjBcdTU3M0FcdTVGRUJcdTcxNjdcdUZGMDlcdTMwMDJcbiAqIEBwYXJhbSBpbnB1dCBwcm92aWRlciAvIHN0b3JlIC8gXHU1NTI0XHU5MTkyXHU2NzY1XHU2RTkwIC8gXHU1RjUzXHU1MjREXHU2NUY2XHU5NUY0XHUzMDAyXG4gKiBAcmV0dXJucyBcdTRFMDBcdTZCQjVcdTUzRUZcdThCRkJcdTc2ODRcdTczQjBcdTU3M0FcdTYzQ0ZcdThGRjBcdTMwMDJcbiAqL1xuZXhwb3J0IGZ1bmN0aW9uIGJ1aWxkVXNlclByb21wdChpbnB1dDoge1xuICBwcm92aWRlcjogQ2hhdFByb3ZpZGVyXG4gIHN0b3JlOiBFbnRpdHlTdG9yZVxuICB3YWtlOiBXYWtlQ2F1c2VcbiAgbm93OiBudW1iZXJcbn0pOiBzdHJpbmcge1xuICBjb25zdCB7IHByb3ZpZGVyLCBzdG9yZSwgd2FrZSwgbm93IH0gPSBpbnB1dFxuICBjb25zdCByZWMgPSB3YWtlLnJlY1xuICBjb25zdCBjb250YWN0cyA9IHByb3ZpZGVyLmxpc3RDb250YWN0cygpXG4gIGNvbnN0IGxpbmVzOiBzdHJpbmdbXSA9IFtdXG5cbiAgbGluZXMucHVzaCgnIyBcdTczQjBcdTU3MjgnLCBmbXRUaW1lKG5vdyksICcnKVxuICBsaW5lcy5wdXNoKCcjIFx1OEVBQlx1NEVGRCcsIGBcdTRGNjBcdTY2MkYgUVEgXHU1MkE5XHU2MjRCIEx1bWFcdUZGMDhRUSAke3Byb3ZpZGVyLnNlbGZVaW59XHVGRjA5XHUzMDAyXHU0RTNCXHU0RUJBIFFRICR7cHJvdmlkZXIub3duZXJVaW59XHUzMDAyYCwgJycpXG5cbiAgbGluZXMucHVzaCgnIyBcdTRGMUFcdThCRERcdTUyMTdcdTg4NjgnKVxuICBmb3IgKGNvbnN0IGNvbnRhY3Qgb2YgY29udGFjdHMpIHtcbiAgICBjb25zdCBwYXJ0cyA9IFtjb250YWN0LmNoYXRJZCwgY29udGFjdC5raW5kID09PSAnZ3JvdXAnID8gJ1x1N0ZBNFx1ODA0QScgOiAnXHU3OUMxXHU4MDRBJ11cbiAgICBpZiAoY29udGFjdC5tZW1iZXJDb3VudCAhPT0gbnVsbCkgcGFydHMucHVzaChgJHtjb250YWN0Lm1lbWJlckNvdW50fSBcdTRFQkFgKVxuICAgIGlmIChjb250YWN0Lm93bmVySW4pIHBhcnRzLnB1c2goY29udGFjdC5raW5kID09PSAnZ3JvdXAnID8gJ1x1NEUzQlx1NEVCQVx1NTcyOFx1N0ZBNCcgOiAnXHU0RTNCXHU0RUJBJylcbiAgICBsaW5lcy5wdXNoKGAtICR7cGFydHMuam9pbignIFx1MDBCNyAnKX1cdUZGMUEke2NvbnRhY3QubmFtZX1gKVxuICB9XG4gIGxpbmVzLnB1c2goJycpXG5cbiAgbGluZXMucHVzaCgnIyBcdTY3MDBcdThGRDFcdTZEODhcdTYwNkYnKVxuICBsZXQgcmVuZGVyZWRDaGF0cyA9IDBcbiAgZm9yIChjb25zdCBjb250YWN0IG9mIGNvbnRhY3RzKSB7XG4gICAgY29uc3QgcmVjb3JkcyA9IHByb3ZpZGVyLnJlYWRNZXNzYWdlcyhjb250YWN0LmNoYXRJZCwgTUVTU0FHRVNfUEVSX0NIQVQpXG4gICAgaWYgKHJlY29yZHMubGVuZ3RoID09PSAwKSBjb250aW51ZVxuICAgIHJlbmRlcmVkQ2hhdHMrK1xuICAgIGxpbmVzLnB1c2goYCMjICR7Y29udGFjdC5jaGF0SWR9ICR7Y29udGFjdC5uYW1lfWApXG4gICAgZm9yIChjb25zdCByZWNvcmQgb2YgcmVjb3Jkcykge1xuICAgICAgY29uc3QgZmxhZ3MgPSBbcmVjb3JkLmF0Qm90ID8gJ0BcdTYyMTEnIDogJycsIHJlY29yZC5yZWNhbGxlZCA/ICdcdTVERjJcdTY0QTRcdTU2REUnIDogJyddLmZpbHRlcihCb29sZWFuKVxuICAgICAgY29uc3Qgc3VmZml4ID0gZmxhZ3MubGVuZ3RoID4gMCA/IGBcdUZGMDgke2ZsYWdzLmpvaW4oJ1x1RkYwQycpfVx1RkYwOWAgOiAnJ1xuICAgICAgbGluZXMucHVzaChgWyR7Zm10VGltZShyZWNvcmQuYXQpfV0gJHtyZWNvcmQubmlja30oJHtyZWNvcmQudWlkfSk6ICR7cmVjb3JkLnRleHR9JHtzdWZmaXh9YClcbiAgICB9XG4gIH1cbiAgaWYgKHJlbmRlcmVkQ2hhdHMgPT09IDApIGxpbmVzLnB1c2goJ1x1RkYwOFx1NjY4Mlx1NjVFMFx1NkQ4OFx1NjA2Rlx1RkYwOScpXG4gIGxpbmVzLnB1c2goJycpXG5cbiAgbGluZXMucHVzaCgnIyBcdTRFRkJcdTUyQTEnKVxuICBjb25zdCBqb2JzID0gc3RvcmUuam9icygpXG4gIGlmIChqb2JzLmxlbmd0aCA9PT0gMCkgbGluZXMucHVzaCgnXHVGRjA4XHU2NjgyXHU2NUUwXHU0RUZCXHU1MkExXHVGRjA5JylcbiAgZm9yIChjb25zdCBqb2Igb2Ygam9icykge1xuICAgIGxpbmVzLnB1c2goYC0gJHtqb2IuaWR9IFske2pvYi5zdGF0ZX1dICR7am9iLm5hbWV9YClcbiAgICBpZiAoam9iLmRlc2NyaXB0aW9uKSBsaW5lcy5wdXNoKGAgIFx1NjNDRlx1OEZGMFx1RkYxQSR7b25lTGluZShqb2IuZGVzY3JpcHRpb24pfWApXG4gICAgaWYgKGpvYi5hYnN0cmFjdCkgbGluZXMucHVzaChgICBcdThGREJcdTVDNTVcdUZGMUEke29uZUxpbmUoam9iLmFic3RyYWN0KX1gKVxuICAgIGxpbmVzLnB1c2goYCAgXHU1REYyXHU2MjY3XHU4ODRDXHU1REU1XHU1MTc3XHVGRjFBJHtqb2IudG9vbEV4ZWN1dGlvblJlc3VsdHMubGVuZ3RofSBcdTZCMjFgKVxuICB9XG4gIGxpbmVzLnB1c2goJycpXG5cbiAgbGluZXMucHVzaCgnIyBcdThCQTJcdTk2MDUnKVxuICBjb25zdCBzdWJzY3JpcHRpb25zID0gc3RvcmUuc3Vic2NyaXB0aW9ucygpXG4gIGlmIChzdWJzY3JpcHRpb25zLmxlbmd0aCA9PT0gMCkgbGluZXMucHVzaCgnXHVGRjA4XHU2NjgyXHU2NUUwXHU4QkEyXHU5NjA1XHVGRjA5JylcbiAgZm9yIChjb25zdCBzdWJzY3JpcHRpb24gb2Ygc3Vic2NyaXB0aW9ucykge1xuICAgIGxpbmVzLnB1c2goYC0gJHtzdWJzY3JpcHRpb24uaWR9IFske3N1YnNjcmlwdGlvbi5zdGF0dXN9XSAke3N1YnNjcmlwdGlvbi50aXRsZX1gKVxuICAgIGxpbmVzLnB1c2goYCAgXHU3NkQxXHU1NDJDXHVGRjFBJHtzdWJzY3JpcHRpb24uc2NvcGUubWFwKHNjb3BlVGV4dCkuam9pbignXHUzMDAxJyl9YClcbiAgICBsaW5lcy5wdXNoKGAgIFx1ODlFNlx1NTNEMVx1RkYxQSR7dHJpZ2dlclRleHQoc3Vic2NyaXB0aW9uKX1gKVxuICAgIGxpbmVzLnB1c2goYCAgXHU1MkE4XHU0RjVDXHVGRjFBJHtzdWJzY3JpcHRpb24udHJpZ2dlckFjdGlvbn1cdUZGMDhcdTVERjJcdTg5RTZcdTUzRDEgJHtzdWJzY3JpcHRpb24udHJpZ2dlcmVkQ291bnR9IFx1NkIyMVx1RkYwQyR7c3Vic2NyaXB0aW9uLm9uY2UgPyAnXHU0RTAwXHU2QjIxXHU2MDI3JyA6ICdcdTk1N0ZcdTY3MUYnfVx1RkYwOWApXG4gIH1cbiAgbGluZXMucHVzaCgnJylcblxuICBsaW5lcy5wdXNoKCcjIFx1NjcyQ1x1Njc2MVx1NkQ4OFx1NjA2RicpXG4gIGNvbnN0IHNlbmRlck5hbWUgPSByZWMudWlkID09PSBwcm92aWRlci5vd25lclVpbiA/ICdcdTRFM0JcdTRFQkEnIDogcmVjLm5pY2tcbiAgbGluZXMucHVzaChgXHU0RjFBXHU4QkREXHVGRjFBJHtyZWMuY2hhdElkfVx1RkYwOCR7cmVjLmtpbmQgPT09ICdncm91cCcgPyAnXHU3RkE0XHU4MDRBJyA6ICdcdTc5QzFcdTgwNEEnfVx1RkYwOWApXG4gIGxpbmVzLnB1c2goYFx1NTNEMVx1OTAwMVx1ODAwNVx1RkYxQSR7c2VuZGVyTmFtZX1cdUZGMDgke3JlYy51aWR9XHVGRjA5YClcbiAgbGluZXMucHVzaChgXHU1MTg1XHU1QkI5XHVGRjFBJHtyZWMudGV4dH1gKVxuICBsaW5lcy5wdXNoKGBcdTZEODhcdTYwNkYgaWRcdUZGMUEke3JlYy5taWR9YClcbiAgaWYgKHJlYy5yZXBseVRvKSBsaW5lcy5wdXNoKGBcdTU2REVcdTU5MERcdTc2ODRcdTZEODhcdTYwNkYgaWRcdUZGMUEke3JlYy5yZXBseVRvfWApXG4gIGxpbmVzLnB1c2goYEBcdTYyMTFcdUZGMUEke3JlYy5hdEJvdCA/ICdcdTY2MkYnIDogJ1x1NTQyNid9YClcbiAgbGluZXMucHVzaCgnJylcblxuICBsaW5lcy5wdXNoKCcjIFx1ODlFNlx1NTNEMVx1Njc2NVx1NkU5MCcpXG4gIGlmICh3YWtlLmtpbmQgPT09ICdtYXN0ZXInKSB7XG4gICAgbGluZXMucHVzaCgnXHU0RTNCXHU0RUJBXHU3OUMxXHU4MDRBXHU2RDg4XHU2MDZGXHVGRjA4XHU1RkM1XHU1QjlBXHU1NTI0XHU5MTkyXHVGRjA5XHUzMDAyJylcbiAgICBpZiAod2FrZS5zdWJzY3JpcHRpb25JZHMubGVuZ3RoID4gMCkge1xuICAgICAgbGluZXMucHVzaChgXHU1M0U2XHU1OTE2XHVGRjBDXHU4QkEyXHU5NjA1ICR7d2FrZS5zdWJzY3JpcHRpb25JZHMuam9pbignXHUzMDAxJyl9IFx1ODQzRFx1NTcyOFx1OEZEOVx1Njc2MVx1NkQ4OFx1NjA2Rlx1NEUwQVx1RkYxQVx1NTk4Mlx1Njc5Q1x1NUI4M1x1NkVFMVx1OERCM1x1Njc2MVx1NEVGNlx1RkYwQ1x1OEMwM1x1NzUyOCB0cmlnZ2VyU3Vic2NyaXB0aW9uIFx1NUU3Nlx1NjMwOVx1NTE3NiB0cmlnZ2VyQWN0aW9uIFx1N0VFN1x1N0VFRFx1MzAwMmApXG4gICAgfVxuICB9IGVsc2UgaWYgKHdha2Uua2luZCA9PT0gJ2p1ZGdlJykge1xuICAgIGxpbmVzLnB1c2goYFx1NUI1OFx1NTcyOFx1NUY4NVx1NTIyNFx1NUI5QVx1NzY4NFx1OEJBMlx1OTYwNVx1RkYxQSR7d2FrZS5zdWJzY3JpcHRpb25JZHMuam9pbignXHUzMDAxJyl9XHUzMDAyYClcbiAgICBsaW5lcy5wdXNoKCdcdTU5ODJcdTY3OUNcdTY3MkNcdTY3NjFcdTZEODhcdTYwNkZcdTZFRTFcdThEQjNcdTUxNzZcdTRFMkRcdTY3RDBcdTRFMkFcdThCQTJcdTk2MDVcdTc2ODRcdTY3NjFcdTRFRjZcdUZGMENcdThDMDNcdTc1MjggdHJpZ2dlclN1YnNjcmlwdGlvbiBcdTVFNzZcdTYzMDlcdTUxNzYgdHJpZ2dlckFjdGlvbiBcdTdFRTdcdTdFRURcdUZGMUJcdTU0MjZcdTUyMTlcdTRFMERcdTg5ODFcdThDMDNcdTc1MjhcdTRFRkJcdTRGNTVcdTVERTVcdTUxNzdcdTMwMDInKVxuICB9IGVsc2Uge1xuICAgIGxpbmVzLnB1c2goYFx1OEJBMlx1OTYwNSAke3dha2Uuc3Vic2NyaXB0aW9uSWR9IFx1ODhBQlx1NTQ3RFx1NEUyRFx1MzAwMmApXG4gICAgbGluZXMucHVzaChgXHU4OUU2XHU1M0QxXHU1MkE4XHU0RjVDXHVGRjFBJHt3YWtlLnRyaWdnZXJBY3Rpb259YClcbiAgICBpZiAod2FrZS5qb2JJZCkgbGluZXMucHVzaChgXHU1MTczXHU4MDU0XHU0RUZCXHU1MkExXHVGRjFBJHt3YWtlLmpvYklkfWApXG4gICAgbGluZXMucHVzaCgnXHU4QkY3XHU2MjY3XHU4ODRDXHU4OUU2XHU1M0QxXHU1MkE4XHU0RjVDXHUzMDAyJylcbiAgfVxuXG4gIHJldHVybiBsaW5lcy5qb2luKCdcXG4nKVxufVxuXG4vKipcbiAqIFx1NjgzQ1x1NUYwRlx1NTMxNlx1NjcyQ1x1NTczMFx1NjVGNlx1OTVGNFx1RkYxQVx1NzdFRFx1NjgzQ1x1NUYwRlx1NzUyOFx1NEU4RVx1NkQ4OFx1NjA2Rlx1ODg0Q1x1RkYwQ1x1OTU3Rlx1NjgzQ1x1NUYwRlx1NzUyOFx1NEU4RVx1MzAwQ1x1NzNCMFx1NTcyOFx1MzAwRFx1MzAwMlxuICogQHBhcmFtIHRzIFx1NkJFQlx1NzlEMlx1NjVGNlx1OTVGNFx1NjIzM1x1MzAwMlxuICogQHJldHVybnMgeXl5eS1NTS1kZCBISDptbVx1MzAwMlxuICovXG5mdW5jdGlvbiBmbXRUaW1lKHRzOiBudW1iZXIpOiBzdHJpbmcge1xuICBjb25zdCBkYXRlID0gbmV3IERhdGUodHMpXG4gIHJldHVybiBgJHtkYXRlLmdldEZ1bGxZZWFyKCl9LSR7cGFkKGRhdGUuZ2V0TW9udGgoKSArIDEpfS0ke3BhZChkYXRlLmdldERhdGUoKSl9ICR7cGFkKGRhdGUuZ2V0SG91cnMoKSl9OiR7cGFkKGRhdGUuZ2V0TWludXRlcygpKX1gXG59XG5cbi8qKlxuICogXHU4ODY1XHU0RTI0XHU0RjREXHUzMDAyXG4gKiBAcGFyYW0gdmFsdWUgXHU2NTcwXHU1QjU3XHUzMDAyXG4gKiBAcmV0dXJucyBcdTRFMjRcdTRGNERcdTVCNTdcdTdCMjZcdTRFMzJcdTMwMDJcbiAqL1xuZnVuY3Rpb24gcGFkKHZhbHVlOiBudW1iZXIpOiBzdHJpbmcge1xuICByZXR1cm4gU3RyaW5nKHZhbHVlKS5wYWRTdGFydCgyLCAnMCcpXG59XG5cbi8qKlxuICogXHU2MjhBXHU1OTFBXHU4ODRDXHU2NTg3XHU2NzJDXHU1MzhCXHU2MjEwXHU0RTAwXHU4ODRDXHVGRjA4XHU0RUZCXHU1MkExXHU2M0NGXHU4RkYwIC8gXHU2NDU4XHU4OTgxXHU1M0VGXHU4MEZEXHU1RTI2XHU2MzYyXHU4ODRDXHVGRjA5XHUzMDAyXG4gKiBAcGFyYW0gdGV4dCBcdTUzOUZcdTU5Q0JcdTY1ODdcdTY3MkNcdTMwMDJcbiAqIEByZXR1cm5zIFx1NTM1NVx1ODg0Q1x1NjU4N1x1NjcyQ1x1MzAwMlxuICovXG5mdW5jdGlvbiBvbmVMaW5lKHRleHQ6IHN0cmluZyk6IHN0cmluZyB7XG4gIHJldHVybiB0ZXh0LnJlcGxhY2UoL1xccysvZywgJyAnKS50cmltKClcbn1cblxuLyoqXG4gKiBcdTZFMzJcdTY3RDNcdTc2RDFcdTU0MkNcdTgzMDNcdTU2RjRcdTMwMDJcbiAqIEBwYXJhbSBzY29wZSBcdTc2RDFcdTU0MkNcdTgzMDNcdTU2RjRcdTMwMDJcbiAqIEByZXR1cm5zIFx1NEUwMFx1ODg0Q1x1OEJGNFx1NjYwRVx1MzAwMlxuICovXG5mdW5jdGlvbiBzY29wZVRleHQoc2NvcGU6IFN1YnNjcmlwdGlvblsnc2NvcGUnXVtudW1iZXJdKTogc3RyaW5nIHtcbiAgaWYgKHNjb3BlLnNlbmRlcnMgPT09IG51bGwpIHJldHVybiBzY29wZS5jaGF0SWRcbiAgaWYgKHNjb3BlLnNlbmRlcnMubGVuZ3RoID09PSAwKSByZXR1cm4gYCR7c2NvcGUuY2hhdElkfVx1RkYwOFx1NEVGQlx1NjEwRlx1NEVCQVx1RkYwOWBcbiAgcmV0dXJuIGAke3Njb3BlLmNoYXRJZH1cdUZGMDhcdTRFQzUgJHtzY29wZS5zZW5kZXJzLmpvaW4oJ1x1MzAwMScpfVx1RkYwOWBcbn1cblxuLyoqXG4gKiBcdTZFMzJcdTY3RDNcdThCQTJcdTk2MDVcdTg5RTZcdTUzRDFcdTY3NjFcdTRFRjZcdTMwMDJcbiAqIEBwYXJhbSBzdWJzY3JpcHRpb24gXHU4QkEyXHU5NjA1XHUzMDAyXG4gKiBAcmV0dXJucyBcdTRFMDBcdTg4NENcdThCRjRcdTY2MEVcdTMwMDJcbiAqL1xuZnVuY3Rpb24gdHJpZ2dlclRleHQoc3Vic2NyaXB0aW9uOiBTdWJzY3JpcHRpb24pOiBzdHJpbmcge1xuICBjb25zdCB0cmlnZ2VyID0gc3Vic2NyaXB0aW9uLnRyaWdnZXJcbiAgaWYgKHRyaWdnZXIudHlwZSA9PT0gJ2tleXdvcmQnKSB7XG4gICAgcmV0dXJuIHRyaWdnZXIua2V5d29yZHMubGVuZ3RoID09PSAwID8gJ2tleXdvcmRcdUZGMUFcdTRFRkJcdTYxMEZcdTZEODhcdTYwNkYnIDogYGtleXdvcmRcdUZGMUEke3RyaWdnZXIua2V5d29yZHMuam9pbignXHUzMDAxJyl9YFxuICB9XG4gIGlmICh0cmlnZ2VyLnR5cGUgPT09ICdzZW1hbnRpYycpIHJldHVybiBgc2VtYW50aWNcdUZGMUEke3RyaWdnZXIuaW5zdHJ1Y3Rpb259YFxuICByZXR1cm4gYHJlcGx5KG1pZD0ke3RyaWdnZXIubWlkfSlcdUZGMUEke3RyaWdnZXIuaW5zdHJ1Y3Rpb259YFxufVxuIiwgIi8vIEx1bWEgXHUwMEI3IGFnZW50LWxvb3AgXHU3Njg0XHU2MjY3XHU4ODRDXHU1RkFBXHU3M0FGXHUzMDAyXG4vL1xuLy8gXHU0RTAwXHU2QjIxXHU1NTI0XHU5MTkyID0gXHU0RTAwXHU2QkI1XHU1OTFBXHU4RjZFXHU1QkY5XHU4QkREXHVGRjFBXHU2QTIxXHU1NzhCXHU1M0VGXHU0RUU1XHU4RkRFXHU3RUVEXHU4QzAzXHU3NTI4XHU1REU1XHU1MTc3XHVGRjBDXHU2QkNGXHU4RjZFXHU5MEZEXHU2MjhBXHU1REU1XHU1MTc3XHU3RUQzXHU2NzlDXHU1NkRFXHU3MDRDXHU3RUQ5XHU2QTIxXHU1NzhCXHVGRjBDXG4vLyBcdTc2RjRcdTUyMzBcdTZBMjFcdTU3OEJcdTRFMERcdTUxOERcdThDMDNcdTc1MjhcdTVERTVcdTUxNzdcdUZGMDhcdTYyMTZcdThGQkVcdTUyMzBcdTY3MDBcdTU5MjdcdThGNkVcdTY1NzBcdUZGMDlcdTMwMDJcbi8vIFx1NURFNVx1NTE3N1x1NjI2N1x1ODg0Q1x1NjIxMFx1NTI5Rlx1NjVGNlx1RkYwQ1x1N0VEM1x1Njc5Q1x1NEYxQVx1OEJCMFx1OEZEQlx1NTE3M1x1ODA1NCBKb2IgXHU3Njg0IHRvb2xFeGVjdXRpb25SZXN1bHRzIFx1OEQyNlx1NjcyQ1x1RkYwQ1x1NEY5Qlx1NEUwQlx1NEUwMFx1OEY2RS9cdTRFMEJcdTZCMjFcdTU1MjRcdTkxOTJcdTU5MERcdTc2RDhcdTMwMDJcblxuaW1wb3J0IHR5cGUgeyBBZ2VudENvbnRlbnRCbG9jaywgQWdlbnRNZXNzYWdlLCBMbG1DbGllbnQgfSBmcm9tICcuL2xsbS5qcydcbmltcG9ydCB0eXBlIHsgQ2hhdFByb3ZpZGVyIH0gZnJvbSAnLi9wb3J0cy5qcydcbmltcG9ydCB0eXBlIHsgRW50aXR5U3RvcmUgfSBmcm9tICcuL3N0b3JlLmpzJ1xuaW1wb3J0IHsgVE9PTF9TQ0hFTUFTLCBydW5Ub29sIH0gZnJvbSAnLi90b29scy5qcydcbmltcG9ydCB0eXBlIHsgQWdlbnRFdmVudEtpbmQsIFdha2VDYXVzZSB9IGZyb20gJy4vdHlwZXMuanMnXG5pbXBvcnQgeyBidWlsZFN5c3RlbVByb21wdCwgYnVpbGRVc2VyUHJvbXB0IH0gZnJvbSAnLi9wcm9tcHQuanMnXG5cbi8qKiBcdTYyNjdcdTg4NENcdTVGQUFcdTczQUZcdTRGOURcdThENTZcdTMwMDIgKi9cbmV4cG9ydCBpbnRlcmZhY2UgTG9vcE9wdGlvbnMge1xuICAvKiogUVEgXHU2MkJEXHU4QzYxXHVGRjA4XHU1M0QxXHU2RDg4XHU2MDZGIC8gXHU4QkZCXHU1Mzg2XHU1M0YyXHVGRjA5XHUzMDAyICovXG4gIHByb3ZpZGVyOiBDaGF0UHJvdmlkZXJcbiAgLyoqIFx1NUI5RVx1NEY1M1x1NEVEM1x1NUU5M1x1RkYwOFx1NEVGQlx1NTJBMSAvIFx1OEJBMlx1OTYwNSAvIFx1OEQyNlx1NjcyQ1x1RkYwOVx1MzAwMiAqL1xuICBzdG9yZTogRW50aXR5U3RvcmVcbiAgLyoqIFx1NTNENlx1NkEyMVx1NTc4Qlx1NUJBMlx1NjIzN1x1N0FFRlx1RkYwOFx1NkJDRlx1NkIyMVx1NzNCMFx1NTNENlx1RkYwQ1x1NUJCRlx1NEUzQlx1NjcwRFx1NTJBMVx1NTNFRlx1ODBGRFx1NTQwRVx1NkNFOFx1NTE4Q1x1RkYwOVx1MzAwMiAqL1xuICBsbG06ICgpID0+IExsbUNsaWVudFxuICAvKiogXHU2NUY2XHU5NDlGXHUzMDAyICovXG4gIG5vdzogKCkgPT4gbnVtYmVyXG4gIC8qKiBcdThGRDlcdTZCMjFcdTU1MjRcdTkxOTJcdTY2MkZcdTU0MjZcdThGRDhcdTY3MDlcdTY1NDhcdUZGMDhcdTk3NjJcdTY3N0ZcdTkxQ0RcdTdGNkVcdTU0MEVcdTY1RTdcdTRFRkJcdTUyQTFcdTRGMUFcdTRGNUNcdTVFOUZcdUZGMDlcdTMwMDIgKi9cbiAgYWxpdmU6ICgpID0+IGJvb2xlYW5cbiAgLyoqIFx1OEJCMFx1NUY1NVx1NkQzQlx1NTJBOFx1NjVFNVx1NUZEN1x1MzAwMiAqL1xuICBsb2coa2luZDogQWdlbnRFdmVudEtpbmQsIHRleHQ6IHN0cmluZyk6IHZvaWRcbiAgLyoqIFx1NTM1NVx1NkIyMVx1NTUyNFx1OTE5Mlx1NjcwMFx1NTkxQVx1OEREMVx1NTFFMFx1OEY2RVx1RkYwQ1x1OUVEOFx1OEJBNCA2XHUzMDAyICovXG4gIG1heFJvdW5kcz86IG51bWJlclxufVxuXG4vKiogXHU5RUQ4XHU4QkE0XHU2NzAwXHU1OTI3XHU4RjZFXHU2NTcwXHUzMDAyICovXG5jb25zdCBERUZBVUxUX01BWF9ST1VORFMgPSA2XG5cbi8qKlxuICogXHU4REQxXHU0RTAwXHU2QjIxXHU1NTI0XHU5MTkyXHVGRjFBXHU1OTFBXHU4RjZFXHU2QTIxXHU1NzhCICsgXHU1REU1XHU1MTc3XHVGRjBDXHU3NkY0XHU1MjMwXHU2QTIxXHU1NzhCXHU0RTBEXHU1MThEXHU4QzAzXHU3NTI4XHU1REU1XHU1MTc3XHUzMDAyXG4gKiBAcGFyYW0gb3B0aW9ucyBcdTg5QzEgTG9vcE9wdGlvbnNcdTMwMDJcbiAqIEBwYXJhbSB3YWtlIFx1NTUyNFx1OTE5Mlx1Njc2NVx1NkU5MFx1MzAwMlxuICogQHJldHVybnMgXHU1RkFBXHU3M0FGXHU3RUQzXHU2NzVGXHU2NUY2IHJlc29sdmVcdUZGMUJcdTZBMjFcdTU3OEJcdTYyMTZcdTVERTVcdTUxNzdcdTVGMDJcdTVFMzhcdTUzRUFcdThCQjBcdTVGNTVcdTY1RTVcdTVGRDdcdUZGMENcdTRFMERcdTYyOUJcdTUxRkFcdTMwMDJcbiAqL1xuZXhwb3J0IGFzeW5jIGZ1bmN0aW9uIHJ1bldha2Uob3B0aW9uczogTG9vcE9wdGlvbnMsIHdha2U6IFdha2VDYXVzZSk6IFByb21pc2U8dm9pZD4ge1xuICBjb25zdCB7IHByb3ZpZGVyLCBzdG9yZSwgbm93LCBsb2cgfSA9IG9wdGlvbnNcbiAgY29uc3QgbWF4Um91bmRzID0gb3B0aW9ucy5tYXhSb3VuZHMgPz8gREVGQVVMVF9NQVhfUk9VTkRTXG4gIGNvbnN0IHN5c3RlbSA9IGJ1aWxkU3lzdGVtUHJvbXB0KClcbiAgLyoqIFx1NUJGOVx1OEJERFx1NTM4Nlx1NTNGMlx1RkYxQVx1OTk5Nlx1Njc2MVx1NjYyRlx1NzNCMFx1NTczQVx1NUZFQlx1NzE2N1x1RkYwQ1x1NEU0Qlx1NTQwRVx1NjYyRiBhc3Npc3RhbnQgXHU1REU1XHU1MTc3XHU4QzAzXHU3NTI4XHU0RTBFIHRvb2wgXHU3RUQzXHU2NzlDXHUzMDAyICovXG4gIGNvbnN0IG1lc3NhZ2VzOiBBZ2VudE1lc3NhZ2VbXSA9IFtcbiAgICB7IHJvbGU6ICd1c2VyJywgY29udGVudDogW3sgdHlwZTogJ3RleHQnLCB0ZXh0OiBidWlsZFVzZXJQcm9tcHQoeyBwcm92aWRlciwgc3RvcmUsIHdha2UsIG5vdzogbm93KCkgfSkgfV0gfSxcbiAgXVxuICAvKiogXHU1RjUzXHU1MjREXHU1RjUyXHU1QzVFXHU0RUZCXHU1MkExXHVGRjFBXHU1REU1XHU1MTc3XHU2Q0ExXHU2MzA3XHU1QjlBIGpvYklkIFx1NjVGNlx1NzUyOFx1NUI4M1x1OEJCMFx1OEQyNlx1MzAwMiAqL1xuICBsZXQgam9iSWQgPSBpbml0aWFsSm9iSWQoc3RvcmUsIHdha2UpXG5cbiAgZm9yIChsZXQgcm91bmQgPSAxOyByb3VuZCA8PSBtYXhSb3VuZHM7IHJvdW5kICs9IDEpIHtcbiAgICBpZiAoIW9wdGlvbnMuYWxpdmUoKSkgcmV0dXJuXG4gICAgbG9nKCdyb3VuZCcsIGBcdTdCMkMgJHtyb3VuZH0gXHU4RjZFYClcblxuICAgIC8qKiBcdTY3MkNcdThGNkVcdTZBMjFcdTU3OEJcdTU2REVcdTU5MERcdTMwMDIgKi9cbiAgICBsZXQgcmVwbHlcbiAgICB0cnkge1xuICAgICAgcmVwbHkgPSBhd2FpdCBvcHRpb25zLmxsbSgpLmNoYXQoeyBzeXN0ZW0sIG1lc3NhZ2VzLCB0b29sczogVE9PTF9TQ0hFTUFTIH0pXG4gICAgfSBjYXRjaCAoZXJyb3IpIHtcbiAgICAgIGxvZygnZXJyb3InLCBgXHU2QTIxXHU1NzhCXHU4QkY3XHU2QzQyXHU1OTMxXHU4RDI1XHVGRjFBJHttZXNzYWdlT2YoZXJyb3IpfWApXG4gICAgICByZXR1cm5cbiAgICB9XG4gICAgaWYgKCFvcHRpb25zLmFsaXZlKCkpIHJldHVyblxuXG4gICAgLy8gXHU2Q0ExXHU2NzA5XHU1REU1XHU1MTc3XHU4QzAzXHU3NTI4XHVGRjFBXHU2NzJDXHU4RjZFXHU3RUQzXHU2NzVGXG4gICAgaWYgKHJlcGx5LnRvb2xDYWxscy5sZW5ndGggPT09IDApIHtcbiAgICAgIGNvbnN0IHRleHQgPSByZXBseS50ZXh0LnRyaW0oKVxuICAgICAgaWYgKHRleHQgIT09ICcnKSBhd2FpdCBoYW5kbGVGaW5hbFRleHQodGV4dCwgd2FrZSwgcHJvdmlkZXIpXG4gICAgICBsb2coJ3N0b3AnLCAnXHU2Q0ExXHU2NzA5XHU2NkY0XHU1OTFBXHU1REU1XHU1MTc3XHU4QzAzXHU3NTI4XHVGRjBDXHU2NzJDXHU4RjZFXHU3RUQzXHU2NzVGJylcbiAgICAgIHJldHVyblxuICAgIH1cblxuICAgIC8vIFx1NjI4QSBhc3Npc3RhbnQgXHU3Njg0XHU2NTg3XHU2NzJDICsgXHU1REU1XHU1MTc3XHU4QzAzXHU3NTI4XHU1MzlGXHU2ODM3XHU4QkIwXHU4RkRCXHU1Mzg2XHU1M0YyXHVGRjBDXHU0RkREXHU4QkMxIHRvb2wgXHU3RUQzXHU2NzlDXHU2NzA5XHU1QkY5XHU1RTk0XHU4QzAzXHU3NTI4XG4gICAgLyoqIGFzc2lzdGFudCBcdTUxODVcdTVCQjlcdTU3NTdcdTMwMDIgKi9cbiAgICBjb25zdCBibG9ja3M6IEFnZW50Q29udGVudEJsb2NrW10gPSBbXVxuICAgIGlmIChyZXBseS50ZXh0ICE9PSAnJykgYmxvY2tzLnB1c2goeyB0eXBlOiAndGV4dCcsIHRleHQ6IHJlcGx5LnRleHQgfSlcbiAgICBmb3IgKGNvbnN0IGNhbGwgb2YgcmVwbHkudG9vbENhbGxzKSB7XG4gICAgICBibG9ja3MucHVzaCh7IHR5cGU6ICd0b29sLWNhbGwnLCBpZDogY2FsbC5pZCwgbmFtZTogY2FsbC5uYW1lLCBhcmd1bWVudHM6IEpTT04uc3RyaW5naWZ5KGNhbGwuYXJncykgfSlcbiAgICB9XG4gICAgbWVzc2FnZXMucHVzaCh7IHJvbGU6ICdhc3Npc3RhbnQnLCBjb250ZW50OiBibG9ja3MgfSlcblxuICAgIC8vIFx1OTAxMFx1NEUyQVx1NjI2N1x1ODg0Q1x1NURFNVx1NTE3N1xuICAgIGZvciAoY29uc3QgY2FsbCBvZiByZXBseS50b29sQ2FsbHMpIHtcbiAgICAgIGlmICghb3B0aW9ucy5hbGl2ZSgpKSByZXR1cm5cbiAgICAgIC8qKiBcdTVERTVcdTUxNzdcdThGRDRcdTU2REVcdTMwMDIgKi9cbiAgICAgIGxldCByZXR1cm5zOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPlxuICAgICAgLyoqIFx1NURFNVx1NTE3N1x1NUY1Mlx1NUM1RVx1NzY4NFx1NEVGQlx1NTJBMVx1MzAwMiAqL1xuICAgICAgbGV0IG93bmVyOiBzdHJpbmcgfCBudWxsID0gbnVsbFxuICAgICAgdHJ5IHtcbiAgICAgICAgY29uc3Qgb3V0Y29tZSA9IGF3YWl0IHJ1blRvb2woY2FsbC5uYW1lLCBjYWxsLmFyZ3MsIHtcbiAgICAgICAgICBwcm92aWRlcixcbiAgICAgICAgICBzdG9yZSxcbiAgICAgICAgICBub3csXG4gICAgICAgICAgam9iSWQsXG4gICAgICAgICAgY2hhdElkOiB3YWtlLnJlYy5jaGF0SWQsXG4gICAgICAgIH0pXG4gICAgICAgIHJldHVybnMgPSBvdXRjb21lLnJldHVybnNcbiAgICAgICAgb3duZXIgPSBvdXRjb21lLmpvYklkXG4gICAgICB9IGNhdGNoIChlcnJvcikge1xuICAgICAgICByZXR1cm5zID0geyBvazogZmFsc2UsIGVycm9yOiBtZXNzYWdlT2YoZXJyb3IpIH1cbiAgICAgIH1cblxuICAgICAgaWYgKG93bmVyKSB7XG4gICAgICAgIGpvYklkID0gb3duZXJcbiAgICAgICAgc3RvcmUuYWRkVG9vbFJlc3VsdChvd25lciwgeyBuYW1lOiBjYWxsLm5hbWUsIHBhcmFtczogY2FsbC5hcmdzLCByZXR1cm5zLCBhdDogbm93KCkgfSlcbiAgICAgIH1cbiAgICAgIGxvZygndG9vbCcsIGAke2NhbGwubmFtZX0ke3JldHVybnMub2sgPT09IGZhbHNlID8gJyBcdTU5MzFcdThEMjUnIDogJyd9XHVGRjFBJHtzdW1tYXJpemUoY2FsbC5hcmdzLCByZXR1cm5zKX1gKVxuICAgICAgbWVzc2FnZXMucHVzaCh7XG4gICAgICAgIHJvbGU6ICd0b29sJyxcbiAgICAgICAgdG9vbENhbGxJZDogY2FsbC5pZCxcbiAgICAgICAgY29udGVudDogW3sgdHlwZTogJ3RleHQnLCB0ZXh0OiBKU09OLnN0cmluZ2lmeShyZXR1cm5zKSB9XSxcbiAgICAgIH0pXG4gICAgfVxuICB9XG5cbiAgbG9nKCdzdG9wJywgYFx1OEZCRVx1NTIzMFx1NjcwMFx1NTkyN1x1OEY2RVx1NjU3MCAke21heFJvdW5kc31cdUZGMENcdTUwNUNcdTZCNjJgKVxufVxuXG4vKipcbiAqIFx1NTkwNFx1NzQwNlx1NkEyMVx1NTc4Qlx1NjcwMFx1NTQwRVx1NEUwMFx1OEY2RVx1NzY4NFx1NjU4N1x1NUI1N1x1RkYxQVx1NEUzQlx1NEVCQVx1NzlDMVx1ODA0QVx1OTFDQ1x1NzZGNFx1NjNBNVx1NTZERVx1N0VEOVx1NEUzQlx1NEVCQVx1RkYwQ1x1NTE3Nlx1NEVENlx1NTczQVx1NjY2Rlx1NEUwRFx1NjRDNVx1ODFFQVx1NTNEMVx1OEEwMFx1MzAwMlxuICogQHBhcmFtIHRleHQgXHU2QTIxXHU1NzhCXHU4RjkzXHU1MUZBXHU3Njg0XHU2NTg3XHU1QjU3XHUzMDAyXG4gKiBAcGFyYW0gd2FrZSBcdTU1MjRcdTkxOTJcdTY3NjVcdTZFOTBcdTMwMDJcbiAqIEBwYXJhbSBwcm92aWRlciBRUSBcdTYyQkRcdThDNjFcdUZGMDhcdTUzRDFcdTZEODhcdTYwNkZcdTc1MjhcdUZGMDlcdTMwMDJcbiAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxuICovXG5hc3luYyBmdW5jdGlvbiBoYW5kbGVGaW5hbFRleHQodGV4dDogc3RyaW5nLCB3YWtlOiBXYWtlQ2F1c2UsIHByb3ZpZGVyOiBDaGF0UHJvdmlkZXIpOiBQcm9taXNlPHZvaWQ+IHtcbiAgLy8gXHU2NzJDXHU4RjZFXHU2Q0ExXHU2NzA5XHU1NDBFXHU3RUVEXHU1REU1XHU1MTc3XHU2NUY2XHVGRjBDXHU1M0VBXHU2NzA5XHU0RTNCXHU0RUJBXHU3OUMxXHU4MDRBXHU3Njg0XHU3RUFGXHU2NTg3XHU1QjU3XHU2MjREXHU1RjUzXHU0RjVDXHU1NkRFXHU1OTBEXHU1M0QxXHU1MUZBXHU1M0JCXG4gIGlmICh3YWtlLmtpbmQgIT09ICdtYXN0ZXInKSByZXR1cm5cbiAgYXdhaXQgcHJvdmlkZXIuc2VuZE1lc3NhZ2UoeyBraW5kOiAncHJpdmF0ZScsIGNoYXRJZDogYHByaXZhdGU6JHtwcm92aWRlci5vd25lclVpbn1gIH0sIHRleHQpXG59XG5cbi8qKlxuICogXHU1M0Q2XHU4RkQ5XHU2QjIxXHU1NTI0XHU5MTkyXHU3Njg0XHU1MjFEXHU1OUNCXHU1RjUyXHU1QzVFXHU0RUZCXHU1MkExXHUzMDAyXG4gKiBAcGFyYW0gc3RvcmUgXHU1QjlFXHU0RjUzXHU0RUQzXHU1RTkzXHUzMDAyXG4gKiBAcGFyYW0gd2FrZSBcdTU1MjRcdTkxOTJcdTY3NjVcdTZFOTBcdTMwMDJcbiAqIEByZXR1cm5zIFx1NEVGQlx1NTJBMSBpZFx1RkYxQlx1NkNBMVx1NjcwOVx1OEZENFx1NTZERSBudWxsXHUzMDAyXG4gKi9cbmZ1bmN0aW9uIGluaXRpYWxKb2JJZChzdG9yZTogRW50aXR5U3RvcmUsIHdha2U6IFdha2VDYXVzZSk6IHN0cmluZyB8IG51bGwge1xuICBpZiAod2FrZS5raW5kID09PSAnc3Vic2NyaXB0aW9uJykgcmV0dXJuIHdha2Uuam9iSWRcbiAgaWYgKHdha2Uua2luZCA9PT0gJ2p1ZGdlJykge1xuICAgIGZvciAoY29uc3QgaWQgb2Ygd2FrZS5zdWJzY3JpcHRpb25JZHMpIHtcbiAgICAgIGNvbnN0IGpvYiA9IHN0b3JlLnN1YnNjcmlwdGlvbihpZCk/LmpvYklkID8/IG51bGxcbiAgICAgIGlmIChqb2IpIHJldHVybiBqb2JcbiAgICB9XG4gIH1cbiAgcmV0dXJuIG51bGxcbn1cblxuLyoqXG4gKiBcdTYyOEFcdTk1MTlcdThCRUZcdTUzOEJcdTYyMTBcdTRFMDBcdTUzRTVcdThCRERcdTMwMDJcbiAqIEBwYXJhbSBlcnJvciBcdTYzNTVcdTgzQjdcdTUyMzBcdTc2ODRcdTVGMDJcdTVFMzhcdTMwMDJcbiAqIEByZXR1cm5zIFx1OTUxOVx1OEJFRlx1NjNDRlx1OEZGMFx1MzAwMlxuICovXG5mdW5jdGlvbiBtZXNzYWdlT2YoZXJyb3I6IHVua25vd24pOiBzdHJpbmcge1xuICByZXR1cm4gZXJyb3IgaW5zdGFuY2VvZiBFcnJvciA/IGVycm9yLm1lc3NhZ2UgOiBTdHJpbmcoZXJyb3IpXG59XG5cbi8qKlxuICogXHU2MjhBXHU0RTAwXHU2QjIxXHU1REU1XHU1MTc3XHU4QzAzXHU3NTI4XHU1MzhCXHU2MjEwXHU0RTAwXHU4ODRDXHU2NUU1XHU1RkQ3XHUzMDAyXG4gKiBAcGFyYW0gYXJncyBcdThDMDNcdTc1MjhcdTUzQzJcdTY1NzBcdTMwMDJcbiAqIEBwYXJhbSByZXR1cm5zIFx1OEZENFx1NTZERVx1N0VEM1x1Njc5Q1x1MzAwMlxuICogQHJldHVybnMgXHU0RTAwXHU4ODRDXHU4QkY0XHU2NjBFXHVGRjA4XHU2MjJBXHU2NUFEXHU1MjMwIDIwMCBcdTVCNTdcdUZGMDlcdTMwMDJcbiAqL1xuZnVuY3Rpb24gc3VtbWFyaXplKGFyZ3M6IFJlY29yZDxzdHJpbmcsIHVua25vd24+LCByZXR1cm5zOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPik6IHN0cmluZyB7XG4gIGNvbnN0IHRleHQgPSBgJHtKU09OLnN0cmluZ2lmeShhcmdzKX0gXHUyMTkyICR7SlNPTi5zdHJpbmdpZnkocmV0dXJucyl9YFxuICByZXR1cm4gdGV4dC5sZW5ndGggPiAyMDAgPyBgJHt0ZXh0LnNsaWNlKDAsIDIwMCl9XHUyMDI2YCA6IHRleHRcbn1cbiIsICIvLyBMdW1hIFx1MDBCNyBhZ2VudC1sb29wIFx1NzY4NFx1NUI5RVx1NEY1M1x1NEVEM1x1NUU5M1x1RkYxQUpvYiAvIFN1YnNjcmlwdGlvbiBcdTc2ODRcdTU4OUVcdTUyMjBcdTY1MzlcdTY3RTVcdTMwMDJcbi8vXG4vLyBcdTUzRUFcdTUwNUFcdTUxODVcdTVCNThcdTYwMDFcdTMwMDJtb2NrLXFxIFx1NEUxNlx1NzU0Q1x1OTFDQ1x1NzY4NFx1NEUwMFx1NTIwN1x1RkYwOFx1NTQyQlx1NkQ4OFx1NjA2Rlx1RkYwOVx1OTBGRFx1NjYyRlx1NTE4NVx1NUI1OFx1NjAwMVx1RkYwQ1x1OTFDRFx1NTQyRlx1NTM3M1x1NkUwNVx1N0E3QVx1RkYwQ1xuLy8gXHU4RkQ5XHU2ODM3XHU4QzAzXHU4QkQ1XHU5NzYyXHU2NzdGXHU3Njg0XHU4ODRDXHU0RTNBXHU1M0VGXHU5ODg0XHU2RDRCXHVGRjFCXHU2M0E1XHU3NzFGXHU1QjlFXHU3RjUxXHU1MTczXHU2NUY2XHU1MThEXHU2MzA5XHU1NDBDXHU0RTAwXHU2M0E1XHU1M0UzXHU2MzYyXHU2MzAxXHU0RTQ1XHU1MzE2XHU1QjlFXHU3M0IwXHUzMDAyXG5cbmltcG9ydCB0eXBlIHsgSm9iLCBKb2JTdGF0ZSwgU3Vic2NyaXB0aW9uLCBUb29sRXhlY3V0aW9uUmVzdWx0IH0gZnJvbSAnLi90eXBlcy5qcydcblxuLyoqIFx1NjVCMFx1NUVGQSBKb2IgXHU3Njg0XHU1MTY1XHU1M0MyXHUzMDAyICovXG5leHBvcnQgaW50ZXJmYWNlIENyZWF0ZUpvYklucHV0IHtcbiAgLyoqIFx1NTQwRFx1NUI1N1x1RkYxQlx1NEUwRFx1NEYyMFx1NjVGNlx1NzUyOFx1MzAwQ1x1NjcyQVx1NTQ3RFx1NTQwRFx1NEVGQlx1NTJBMVx1MzAwRFx1MzAwMiAqL1xuICBuYW1lPzogc3RyaW5nXG4gIC8qKiBcdTVCOENcdTY1NzRcdTk3MDBcdTZDNDJcdTYzQ0ZcdThGRjBcdTMwMDIgKi9cbiAgZGVzY3JpcHRpb24/OiBzdHJpbmdcbiAgLyoqIFx1NUY1M1x1NTI0RFx1OEZEQlx1NUM1NVx1NjQ1OFx1ODk4MVx1MzAwMiAqL1xuICBhYnN0cmFjdD86IHN0cmluZ1xuICAvKiogXHU1MjFEXHU1OUNCXHU3MkI2XHU2MDAxXHVGRjFCXHU5RUQ4XHU4QkE0IG5lZWRzX2luZm9cdTMwMDIgKi9cbiAgc3RhdGU/OiBKb2JTdGF0ZVxufVxuXG4vKiogXHU2NkY0XHU2NUIwIEpvYiBcdTc2ODRcdTUxNjVcdTUzQzJcdUZGMUFcdTUzRUFcdTY1MzlcdTRGMjBcdThGREJcdTY3NjVcdTc2ODRcdTVCNTdcdTZCQjVcdTMwMDIgKi9cbmV4cG9ydCBpbnRlcmZhY2UgVXBkYXRlSm9iSW5wdXQge1xuICBuYW1lPzogc3RyaW5nXG4gIGRlc2NyaXB0aW9uPzogc3RyaW5nXG4gIGFic3RyYWN0Pzogc3RyaW5nXG4gIHN0YXRlPzogSm9iU3RhdGVcbn1cblxuLyoqIFx1NjVCMFx1NUVGQSBTdWJzY3JpcHRpb24gXHU3Njg0XHU1MTY1XHU1M0MyXHUzMDAyICovXG5leHBvcnQgaW50ZXJmYWNlIENyZWF0ZVN1YnNjcmlwdGlvbklucHV0IHtcbiAgdGl0bGU6IHN0cmluZ1xuICBqb2JJZDogc3RyaW5nIHwgbnVsbFxuICBzY29wZTogU3Vic2NyaXB0aW9uWydzY29wZSddXG4gIHRyaWdnZXI6IFN1YnNjcmlwdGlvblsndHJpZ2dlciddXG4gIG9uY2U6IGJvb2xlYW5cbiAgdHJpZ2dlckFjdGlvbjogc3RyaW5nXG59XG5cbi8qKiBcdTVCOUVcdTRGNTNcdTRFRDNcdTVFOTNcdUZGMUFhZ2VudC1sb29wIFx1NTE4NVx1NTUyRlx1NEUwMFx1ODBGRFx1NjUzOSBKb2IgLyBTdWJzY3JpcHRpb24gXHU3Njg0XHU1NzMwXHU2NUI5XHUzMDAyICovXG5leHBvcnQgaW50ZXJmYWNlIEVudGl0eVN0b3JlIHtcbiAgLyoqIFx1NTE2OFx1OTBFOFx1NEVGQlx1NTJBMVx1RkYwOFx1NjMwOVx1NTIxQlx1NUVGQVx1OTg3QVx1NUU4Rlx1RkYwOVx1MzAwMiAqL1xuICBqb2JzKCk6IEpvYltdXG4gIC8qKiBcdTYzMDkgaWQgXHU1M0Q2XHU0RUZCXHU1MkExXHVGRjFCXHU0RTBEXHU1QjU4XHU1NzI4XHU4RkQ0XHU1NkRFIG51bGxcdTMwMDIgKi9cbiAgam9iKGlkOiBzdHJpbmcpOiBKb2IgfCBudWxsXG4gIC8qKiBcdTY1QjBcdTVFRkFcdTRFRkJcdTUyQTFcdTMwMDIgKi9cbiAgY3JlYXRlSm9iKGlucHV0OiBDcmVhdGVKb2JJbnB1dCk6IEpvYlxuICAvKiogXHU2NkY0XHU2NUIwXHU0RUZCXHU1MkExXHVGRjFCXHU0RTBEXHU1QjU4XHU1NzI4XHU4RkQ0XHU1NkRFIG51bGxcdTMwMDIgKi9cbiAgdXBkYXRlSm9iKGlkOiBzdHJpbmcsIHBhdGNoOiBVcGRhdGVKb2JJbnB1dCk6IEpvYiB8IG51bGxcbiAgLyoqIFx1NUY4MFx1NEVGQlx1NTJBMVx1NzY4NFx1OEQyNlx1NjcyQ1x1OTFDQ1x1OEZGRFx1NTJBMFx1NEUwMFx1Njc2MVx1NURFNVx1NTE3N1x1NjI2N1x1ODg0Q1x1OEJCMFx1NUY1NVx1RkYxQlx1NEVGQlx1NTJBMVx1NEUwRFx1NUI1OFx1NTcyOFx1NjVGNlx1OTc1OVx1OUVEOFx1NUZGRFx1NzU2NVx1MzAwMiAqL1xuICBhZGRUb29sUmVzdWx0KGpvYklkOiBzdHJpbmcsIHJlc3VsdDogVG9vbEV4ZWN1dGlvblJlc3VsdCk6IHZvaWRcbiAgLyoqIFx1NTE2OFx1OTBFOFx1OEJBMlx1OTYwNVx1RkYwOFx1NjMwOVx1NTIxQlx1NUVGQVx1OTg3QVx1NUU4Rlx1RkYwOVx1MzAwMiAqL1xuICBzdWJzY3JpcHRpb25zKCk6IFN1YnNjcmlwdGlvbltdXG4gIC8qKiBcdTYzMDkgaWQgXHU1M0Q2XHU4QkEyXHU5NjA1XHVGRjFCXHU0RTBEXHU1QjU4XHU1NzI4XHU4RkQ0XHU1NkRFIG51bGxcdTMwMDIgKi9cbiAgc3Vic2NyaXB0aW9uKGlkOiBzdHJpbmcpOiBTdWJzY3JpcHRpb24gfCBudWxsXG4gIC8qKiBcdTY1QjBcdTVFRkFcdThCQTJcdTk2MDVcdTMwMDIgKi9cbiAgY3JlYXRlU3Vic2NyaXB0aW9uKGlucHV0OiBDcmVhdGVTdWJzY3JpcHRpb25JbnB1dCk6IFN1YnNjcmlwdGlvblxuICAvKiogXHU2NkY0XHU2NUIwXHU4QkEyXHU5NjA1XHVGRjFCXHU0RTBEXHU1QjU4XHU1NzI4XHU4RkQ0XHU1NkRFIG51bGxcdTMwMDIgKi9cbiAgdXBkYXRlU3Vic2NyaXB0aW9uKGlkOiBzdHJpbmcsIHBhdGNoOiBQYXJ0aWFsPFBpY2s8U3Vic2NyaXB0aW9uLCAnc3RhdHVzJyB8ICd0cmlnZ2VyZWRDb3VudCcgfCAnbGFzdFRyaWdnZXJlZEF0Jz4+KTogU3Vic2NyaXB0aW9uIHwgbnVsbFxuICAvKiogXHU2RTA1XHU3QTdBXHU1MTY4XHU5MEU4XHU1QjlFXHU0RjUzXHVGRjA4XHU5NzYyXHU2NzdGXHUzMDBDXHU5MUNEXHU3RjZFXHU2QTIxXHU2MkRGXHUzMDBEXHU3NTI4XHVGRjA5XHUzMDAyICovXG4gIHJlc2V0KCk6IHZvaWRcbn1cblxuLyoqXG4gKiBcdTVFRkFcdTRFMDBcdTRFMkFcdTUxODVcdTVCNThcdTYwMDFcdTVCOUVcdTRGNTNcdTRFRDNcdTVFOTNcdTMwMDJcbiAqIEBwYXJhbSBub3cgXHU2NUY2XHU5NDlGXHVGRjA4XHU2RDRCXHU4QkQ1XHU1M0VGXHU2Q0U4XHU1MTY1XHU1MDQ3XHU2NUY2XHU5NDlGXHVGRjA5XHUzMDAyXG4gKiBAcmV0dXJucyBcdTRFRDNcdTVFOTNcdTVCOUVcdTRGOEJcdTMwMDJcbiAqL1xuZXhwb3J0IGZ1bmN0aW9uIGNyZWF0ZVN0b3JlKG5vdzogKCkgPT4gbnVtYmVyKTogRW50aXR5U3RvcmUge1xuICAvKiogXHU1MTY4XHU5MEU4XHU0RUZCXHU1MkExXHVGRjBDXHU0RkREXHU2MzAxXHU1MjFCXHU1RUZBXHU5ODdBXHU1RThGXHUzMDAyICovXG4gIGxldCBqb2JMaXN0OiBKb2JbXSA9IFtdXG4gIC8qKiBcdTUxNjhcdTkwRThcdThCQTJcdTk2MDVcdUZGMENcdTRGRERcdTYzMDFcdTUyMUJcdTVFRkFcdTk4N0FcdTVFOEZcdTMwMDIgKi9cbiAgbGV0IHN1YnNjcmlwdGlvbkxpc3Q6IFN1YnNjcmlwdGlvbltdID0gW11cbiAgLyoqIGpvYiBcdTc2ODRcdTgxRUFcdTU4OUVcdTVFOEZcdTUzRjdcdTMwMDIgKi9cbiAgbGV0IGpvYlNlcSA9IDBcbiAgLyoqIHN1YnNjcmlwdGlvbiBcdTc2ODRcdTgxRUFcdTU4OUVcdTVFOEZcdTUzRjdcdTMwMDIgKi9cbiAgbGV0IHN1YnNjcmlwdGlvblNlcSA9IDBcblxuICByZXR1cm4ge1xuICAgIGpvYnMoKSB7XG4gICAgICByZXR1cm4gam9iTGlzdFxuICAgIH0sXG5cbiAgICBqb2IoaWQpIHtcbiAgICAgIHJldHVybiBqb2JMaXN0LmZpbmQoKGpvYikgPT4gam9iLmlkID09PSBpZCkgPz8gbnVsbFxuICAgIH0sXG5cbiAgICBjcmVhdGVKb2IoaW5wdXQpIHtcbiAgICAgIGNvbnN0IGF0ID0gbm93KClcbiAgICAgIGNvbnN0IGpvYjogSm9iID0ge1xuICAgICAgICBpZDogYGpvYi0keysram9iU2VxfWAsXG4gICAgICAgIG5hbWU6IGlucHV0Lm5hbWU/LnRyaW0oKSB8fCAnXHU2NzJBXHU1NDdEXHU1NDBEXHU0RUZCXHU1MkExJyxcbiAgICAgICAgZGVzY3JpcHRpb246IGlucHV0LmRlc2NyaXB0aW9uID8/ICcnLFxuICAgICAgICBhYnN0cmFjdDogaW5wdXQuYWJzdHJhY3QgPz8gJycsXG4gICAgICAgIHN0YXRlOiBpbnB1dC5zdGF0ZSA/PyAnbmVlZHNfaW5mbycsXG4gICAgICAgIHRvb2xFeGVjdXRpb25SZXN1bHRzOiBbXSxcbiAgICAgICAgY3JlYXRlZEF0OiBhdCxcbiAgICAgICAgdXBkYXRlZEF0OiBhdCxcbiAgICAgIH1cbiAgICAgIGpvYkxpc3QucHVzaChqb2IpXG4gICAgICByZXR1cm4gam9iXG4gICAgfSxcblxuICAgIHVwZGF0ZUpvYihpZCwgcGF0Y2gpIHtcbiAgICAgIGNvbnN0IGpvYiA9IGpvYkxpc3QuZmluZCgoaXRlbSkgPT4gaXRlbS5pZCA9PT0gaWQpXG4gICAgICBpZiAoIWpvYikgcmV0dXJuIG51bGxcbiAgICAgIGlmIChwYXRjaC5uYW1lICE9PSB1bmRlZmluZWQpIGpvYi5uYW1lID0gcGF0Y2gubmFtZS50cmltKCkgfHwgam9iLm5hbWVcbiAgICAgIGlmIChwYXRjaC5kZXNjcmlwdGlvbiAhPT0gdW5kZWZpbmVkKSBqb2IuZGVzY3JpcHRpb24gPSBwYXRjaC5kZXNjcmlwdGlvblxuICAgICAgaWYgKHBhdGNoLmFic3RyYWN0ICE9PSB1bmRlZmluZWQpIGpvYi5hYnN0cmFjdCA9IHBhdGNoLmFic3RyYWN0XG4gICAgICBpZiAocGF0Y2guc3RhdGUgIT09IHVuZGVmaW5lZCkgam9iLnN0YXRlID0gcGF0Y2guc3RhdGVcbiAgICAgIGpvYi51cGRhdGVkQXQgPSBub3coKVxuICAgICAgcmV0dXJuIGpvYlxuICAgIH0sXG5cbiAgICBhZGRUb29sUmVzdWx0KGpvYklkLCByZXN1bHQpIHtcbiAgICAgIGNvbnN0IGpvYiA9IGpvYkxpc3QuZmluZCgoaXRlbSkgPT4gaXRlbS5pZCA9PT0gam9iSWQpXG4gICAgICBpZiAoIWpvYikgcmV0dXJuXG4gICAgICBqb2IudG9vbEV4ZWN1dGlvblJlc3VsdHMucHVzaChyZXN1bHQpXG4gICAgICBqb2IudXBkYXRlZEF0ID0gbm93KClcbiAgICB9LFxuXG4gICAgc3Vic2NyaXB0aW9ucygpIHtcbiAgICAgIHJldHVybiBzdWJzY3JpcHRpb25MaXN0XG4gICAgfSxcblxuICAgIHN1YnNjcmlwdGlvbihpZCkge1xuICAgICAgcmV0dXJuIHN1YnNjcmlwdGlvbkxpc3QuZmluZCgoaXRlbSkgPT4gaXRlbS5pZCA9PT0gaWQpID8/IG51bGxcbiAgICB9LFxuXG4gICAgY3JlYXRlU3Vic2NyaXB0aW9uKGlucHV0KSB7XG4gICAgICBjb25zdCBzdWJzY3JpcHRpb246IFN1YnNjcmlwdGlvbiA9IHtcbiAgICAgICAgaWQ6IGBzdWItJHsrK3N1YnNjcmlwdGlvblNlcX1gLFxuICAgICAgICB0aXRsZTogaW5wdXQudGl0bGUsXG4gICAgICAgIGpvYklkOiBpbnB1dC5qb2JJZCxcbiAgICAgICAgc2NvcGU6IGlucHV0LnNjb3BlLFxuICAgICAgICB0cmlnZ2VyOiBpbnB1dC50cmlnZ2VyLFxuICAgICAgICBvbmNlOiBpbnB1dC5vbmNlLFxuICAgICAgICB0cmlnZ2VyQWN0aW9uOiBpbnB1dC50cmlnZ2VyQWN0aW9uLFxuICAgICAgICBzdGF0dXM6ICdhY3RpdmUnLFxuICAgICAgICB0cmlnZ2VyZWRDb3VudDogMCxcbiAgICAgICAgbGFzdFRyaWdnZXJlZEF0OiBudWxsLFxuICAgICAgICBjcmVhdGVkQXQ6IG5vdygpLFxuICAgICAgfVxuICAgICAgc3Vic2NyaXB0aW9uTGlzdC5wdXNoKHN1YnNjcmlwdGlvbilcbiAgICAgIHJldHVybiBzdWJzY3JpcHRpb25cbiAgICB9LFxuXG4gICAgdXBkYXRlU3Vic2NyaXB0aW9uKGlkLCBwYXRjaCkge1xuICAgICAgY29uc3Qgc3Vic2NyaXB0aW9uID0gc3Vic2NyaXB0aW9uTGlzdC5maW5kKChpdGVtKSA9PiBpdGVtLmlkID09PSBpZClcbiAgICAgIGlmICghc3Vic2NyaXB0aW9uKSByZXR1cm4gbnVsbFxuICAgICAgaWYgKHBhdGNoLnN0YXR1cyAhPT0gdW5kZWZpbmVkKSBzdWJzY3JpcHRpb24uc3RhdHVzID0gcGF0Y2guc3RhdHVzXG4gICAgICBpZiAocGF0Y2gudHJpZ2dlcmVkQ291bnQgIT09IHVuZGVmaW5lZCkgc3Vic2NyaXB0aW9uLnRyaWdnZXJlZENvdW50ID0gcGF0Y2gudHJpZ2dlcmVkQ291bnRcbiAgICAgIGlmIChwYXRjaC5sYXN0VHJpZ2dlcmVkQXQgIT09IHVuZGVmaW5lZCkgc3Vic2NyaXB0aW9uLmxhc3RUcmlnZ2VyZWRBdCA9IHBhdGNoLmxhc3RUcmlnZ2VyZWRBdFxuICAgICAgcmV0dXJuIHN1YnNjcmlwdGlvblxuICAgIH0sXG5cbiAgICByZXNldCgpIHtcbiAgICAgIGpvYkxpc3QgPSBbXVxuICAgICAgc3Vic2NyaXB0aW9uTGlzdCA9IFtdXG4gICAgICBqb2JTZXEgPSAwXG4gICAgICBzdWJzY3JpcHRpb25TZXEgPSAwXG4gICAgfSxcbiAgfVxufVxuIiwgIi8vIEx1bWEgXHUwMEI3IGFnZW50LWxvb3AgXHU3Njg0IEhUVFAgXHU1QzQyXHVGRjFBXHU2MjhBIC9hZ2VudC8qIFx1NjMwMlx1NTIzMFx1NUJCRlx1NEUzQiB3ZWJTZXJ2ZXIgXHU0RTBBXHUzMDAyXG4vL1xuLy8gXHU5NzYyXHU2NzdGXHUzMDBDYWdlbnQgXHU4QzAzXHU4QkQ1XHUzMDBEXHU5ODc1XHU3NTI4XHU1QjgzXHU4OUMyXHU1QkRGIGFnZW50IFx1NzNCMFx1NTczQVx1RkYxQVxuLy8gICBHRVQgIC9hZ2VudC9zdGF0ZSAgXHU5NjFGXHU1MjE3IC8gXHU0RUZCXHU1MkExIC8gXHU4QkEyXHU5NjA1IC8gXHU2NzAwXHU4RkQxXHU2RDNCXHU1MkE4XHU2NUU1XHU1RkQ3XG4vLyAgIFBPU1QgL2FnZW50L3Jlc2V0ICBcdTZFMDVcdTdBN0FcdTRFRkJcdTUyQTFcdTRFMEVcdThCQTJcdTk2MDVcdUZGMDhcdTkxNERcdTU0MDggbW9jayBcdTc2ODRcdTMwMENcdTkxQ0RcdTdGNkVcdTZBMjFcdTYyREZcdTMwMERcdTRFMDBcdThENzdcdTc1MjhcdUZGMDlcbi8vIFx1NTNFQVx1NTA1QSBIVFRQIFx1OEJFRFx1NEU0OVx1RkYwQ1x1NEUxQVx1NTJBMVx1OTBGRFx1NTcyOCBBZ2VudExvb3AgXHU0RTBBXHUzMDAyXG5cbmltcG9ydCB0eXBlIHsgRGlzcG9zYWJsZSwgSHR0cFJlcXVlc3QsIEh0dHBSZXNwb25zZSwgV2ViU2VydmVyU2VydmljZSB9IGZyb20gJy4uL3R5cGVzL2hvc3QtY29udGV4dC5qcydcbmltcG9ydCB7IHJlZGFjdCB9IGZyb20gJy4uL2NvcmUvcmVkYWN0LmpzJ1xuaW1wb3J0IHR5cGUgeyBBZ2VudExvb3AgfSBmcm9tICcuL2luZGV4LmpzJ1xuXG4vKiogXHU2Q0U4XHU1MThDIGFnZW50IFx1OERFRlx1NzUzMVx1OTcwMFx1ODk4MVx1NzY4NFx1NEY5RFx1OEQ1Nlx1MzAwMiAqL1xuZXhwb3J0IGludGVyZmFjZSBSZWdpc3RlckFnZW50Um91dGVzT3B0aW9ucyB7XG4gIC8qKiBcdTVCQkZcdTRFM0JcdTYzRDBcdTRGOUJcdTc2ODRcdTk3NjJcdTY3N0YgSFRUUCBcdTY3MERcdTUyQTFcdTMwMDIgKi9cbiAgd2ViU2VydmVyOiBXZWJTZXJ2ZXJTZXJ2aWNlXG4gIC8qKiBcdTVCQkZcdTRFM0JcdTc1MUZcdTU0N0RcdTU0NjhcdTY3MUZcdTZDRThcdTUxOENcdTU2NjhcdUZGMDhjdHguZWZmZWN0XHVGRjA5XHVGRjBDXHU3NTI4XHU2NzY1XHU1NzI4XHU2M0QyXHU0RUY2XHU1Mzc4XHU4RjdEXHU2NUY2XHU2NDU4XHU2Mzg5XHU4REVGXHU3NTMxXHUzMDAyICovXG4gIGVmZmVjdChpbnN0YWxsOiAoKSA9PiBEaXNwb3NhYmxlIHwgdm9pZCwgbGFiZWw/OiBzdHJpbmcpOiB2b2lkXG4gIC8qKiBcdTYzQTVcdTUzRTNcdTUyNERcdTdGMDBcdUZGMENcdTRGOEJcdTU5ODIgL2x1bWEvYXBpXHUzMDAyICovXG4gIHByZWZpeDogc3RyaW5nXG4gIC8qKiBhZ2VudCBcdThGRDBcdTg4NENcdTY1RjZcdTMwMDIgKi9cbiAgYWdlbnQ6IEFnZW50TG9vcFxufVxuXG4vKipcbiAqIFx1NkNFOFx1NTE4QyBhZ2VudCBcdThDMDNcdThCRDVcdTYzQTVcdTUzRTNcdTMwMDJcbiAqIEBwYXJhbSBvcHRpb25zIFx1ODlDMSBSZWdpc3RlckFnZW50Um91dGVzT3B0aW9uc1x1MzAwMlxuICogQHJldHVybnMgXHU2NUUwXHVGRjA4XHU4REVGXHU3NTMxXHU5NjhGXHU2M0QyXHU0RUY2XHU3NTFGXHU1NDdEXHU1NDY4XHU2NzFGXHU4MUVBXHU1MkE4XHU2Q0U4XHU5NTAwXHVGRjA5XHUzMDAyXG4gKi9cbmV4cG9ydCBmdW5jdGlvbiByZWdpc3RlckFnZW50Um91dGVzKG9wdGlvbnM6IFJlZ2lzdGVyQWdlbnRSb3V0ZXNPcHRpb25zKTogdm9pZCB7XG4gIGNvbnN0IHsgd2ViU2VydmVyLCBlZmZlY3QsIHByZWZpeCwgYWdlbnQgfSA9IG9wdGlvbnNcblxuICAvKipcbiAgICogXHU4RkQ0XHU1NkRFIEpTT04gXHU1NENEXHU1RTk0XHUzMDAyXG4gICAqIEBwYXJhbSByZXMgXHU1NENEXHU1RTk0XHU1QkY5XHU4QzYxXHUzMDAyXG4gICAqIEBwYXJhbSBjb2RlIEhUVFAgXHU3MkI2XHU2MDAxXHU3ODAxXHUzMDAyXG4gICAqIEBwYXJhbSBib2R5IFx1NTRDRFx1NUU5NFx1NEY1M1x1RkYwOFx1ODFFQVx1NTJBOCBKU09OIFx1NUU4Rlx1NTIxN1x1NTMxNlx1RkYwOVx1MzAwMlxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcbiAgICovXG4gIGZ1bmN0aW9uIHNlbmQocmVzOiBIdHRwUmVzcG9uc2UsIGNvZGU6IG51bWJlciwgYm9keTogdW5rbm93bik6IHZvaWQge1xuICAgIHRyeSB7XG4gICAgICByZXMuc3RhdHVzQ29kZSA9IGNvZGVcbiAgICAgIHJlcy5zZXRIZWFkZXI/LignY29udGVudC10eXBlJywgJ2FwcGxpY2F0aW9uL2pzb247IGNoYXJzZXQ9dXRmLTgnKVxuICAgICAgcmVzLnNldEhlYWRlcj8uKCdjYWNoZS1jb250cm9sJywgJ25vLXN0b3JlJylcbiAgICAgIHJlcy5lbmQ/LihKU09OLnN0cmluZ2lmeShib2R5KSlcbiAgICB9IGNhdGNoIHtcbiAgICAgIC8vIFx1OEZERVx1NjNBNVx1NURGMlx1N0VDRlx1NjVBRFx1NEU4Nlx1RkYwQ1x1NTE5OVx1NEUwRFx1OEZEQlx1NTNCQlx1NUMzMVx1N0I5N1x1NEU4NlxuICAgIH1cbiAgfVxuXG4gIC8qKlxuICAgKiBcdTYyNjdcdTg4NENcdTU5MDRcdTc0MDZcdTUxRkRcdTY1NzBcdTVFNzZcdTYyOEFcdTdFRDNcdTY3OUNcdTUxOTlcdTYyMTAgSlNPTlx1RkYxQlx1NUYwMlx1NUUzOFx1NEU1Rlx1NTMwNVx1NjIxMCAyMDAgKyBvazpmYWxzZVx1RkYwOFx1OTc2Mlx1Njc3Rlx1N0VERlx1NEUwMFx1NTkwNFx1NzQwNlx1RkYwOVx1MzAwMlxuICAgKiBAcGFyYW0gcmVzIFx1NTRDRFx1NUU5NFx1NUJGOVx1OEM2MVx1MzAwMlxuICAgKiBAcGFyYW0gaGFuZGxlciBcdTU5MDRcdTc0MDZcdTUxRkRcdTY1NzBcdTMwMDJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXG4gICAqL1xuICBhc3luYyBmdW5jdGlvbiBhbnN3ZXIocmVzOiBIdHRwUmVzcG9uc2UsIGhhbmRsZXI6ICgpID0+IHVua25vd24gfCBQcm9taXNlPHVua25vd24+KTogUHJvbWlzZTx2b2lkPiB7XG4gICAgdHJ5IHtcbiAgICAgIHNlbmQocmVzLCAyMDAsIGF3YWl0IGhhbmRsZXIoKSlcbiAgICB9IGNhdGNoIChlcnJvcikge1xuICAgICAgc2VuZChyZXMsIDIwMCwgeyBvazogZmFsc2UsIG1lc3NhZ2U6IHJlZGFjdCgoZXJyb3IgYXMgRXJyb3IpPy5tZXNzYWdlID8/IFN0cmluZyhlcnJvcikpIH0pXG4gICAgfVxuICB9XG5cbiAgLyoqXG4gICAqIFx1NkNFOFx1NTE4Q1x1NEUwMFx1Njc2MVx1N0NCRVx1Nzg2RVx1OERFRlx1NUY4NFx1NzY4NFx1NjNBNVx1NTNFM1x1RkYwQ1x1NjNEMlx1NEVGNlx1NTM3OFx1OEY3RFx1NjVGNlx1ODFFQVx1NTJBOFx1NjQ1OFx1NjM4OVx1MzAwMlxuICAgKiBAcGFyYW0gcGF0aCBcdTc2RjhcdTVCRjkgcHJlZml4IFx1NzY4NFx1OERFRlx1NUY4NFx1MzAwMlxuICAgKiBAcGFyYW0gaGFuZGxlciBcdTU5MDRcdTc0MDZcdTUxRkRcdTY1NzBcdTMwMDJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXG4gICAqL1xuICBmdW5jdGlvbiByb3V0ZShwYXRoOiBzdHJpbmcsIGhhbmRsZXI6IChyZXE6IEh0dHBSZXF1ZXN0KSA9PiB1bmtub3duIHwgUHJvbWlzZTx1bmtub3duPik6IHZvaWQge1xuICAgIGVmZmVjdChcbiAgICAgICgpID0+XG4gICAgICAgIHdlYlNlcnZlci5yZWdpc3Rlcih7XG4gICAgICAgICAga2luZDogJ2V4YWN0JyxcbiAgICAgICAgICBwYXRoOiBwcmVmaXggKyBwYXRoLFxuICAgICAgICAgIGhhbmRsZXI6IChyZXEsIHJlcykgPT4ge1xuICAgICAgICAgICAgdm9pZCBhbnN3ZXIocmVzLCAoKSA9PiBoYW5kbGVyKHJlcSkpXG4gICAgICAgICAgfSxcbiAgICAgICAgfSksXG4gICAgICBgbHVtYTogYWdlbnQgXHU4REVGXHU3NTMxICR7cGF0aH1gLFxuICAgIClcbiAgfVxuXG4gIC8vIC0tLS0tLS0tLS0gYWdlbnQgXHU3M0IwXHU1NzNBIC0tLS0tLS0tLS1cbiAgcm91dGUoJy9hZ2VudC9zdGF0ZScsICgpID0+ICh7IG9rOiB0cnVlLCAuLi5hZ2VudC5zbmFwc2hvdCgpIH0pKVxuXG4gIC8vIC0tLS0tLS0tLS0gXHU5MUNEXHU3RjZFIGFnZW50IFx1NzJCNlx1NjAwMSAtLS0tLS0tLS0tXG4gIHJvdXRlKCcvYWdlbnQvcmVzZXQnLCAocmVxKSA9PiB7XG4gICAgaWYgKChyZXEubWV0aG9kID8/ICdQT1NUJykudG9VcHBlckNhc2UoKSAhPT0gJ1BPU1QnKSByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6ICdcdThCRjdcdTc1MjggUE9TVCBcdTkxQ0RcdTdGNkUgYWdlbnQnIH1cbiAgICBhZ2VudC5yZXNldCgpXG4gICAgcmV0dXJuIHsgb2s6IHRydWUgfVxuICB9KVxufVxuIiwgIi8vIEx1bWEgXHUwMEI3IGFnZW50LWxvb3AgXHU0RTBFXHU2QTIxXHU1NzhCXHU0RTRCXHU5NUY0XHU3Njg0XHU2NzAwXHU1QzBGXHU1OTUxXHU3RUE2XHUzMDAyXG4vL1xuLy8gXHU4RkQ5XHU5MUNDXHU1MjNCXHU2MTBGXHU0RTBEXHU0RjlEXHU4RDU2IGRzaCBcdTc2ODQgbGxtIFx1NTMwNVx1N0M3Qlx1NTc4Qlx1RkYxQWFnZW50LWxvb3AgXHU1M0VBXHU5NzAwXHU4OTgxXHUzMDBDXHU1M0QxXHU0RTAwXHU2QkI1XHU1QkY5XHU4QkREXHUzMDAxXHU2MkZGXHU1NkRFXHU2NTg3XHU1QjU3XHU1NDhDXHU1REU1XHU1MTc3XHU4QzAzXHU3NTI4XHUzMDBEXHUzMDAyXG4vLyAgIC0gXHU3NTFGXHU0RUE3XHVGRjFBY3JlYXRlSG9zdExsbSBcdTYyOEFcdTVCQkZcdTRFM0IgY3R4LmdldCgnbGxtJykuc3RyZWFtIFx1OTAwMlx1OTE0RFx1NjIxMCBMbG1DbGllbnRcdUZGMUJcbi8vICAgLSBcdTZENEJcdThCRDVcdUZGMUFcdTc2RjRcdTYzQTVcdTdFRDlcdTRFMDBcdTRFMkFcdTgxMUFcdTY3MkNcdTUzMTZcdTc2ODRcdTUwNDcgTGxtQ2xpZW50XHVGRjBDXHU1QzMxXHU4MEZEXHU1NkRFXHU2NTNFIFMxLm1kIFx1NzY4NFx1NTE2OFx1NkQ0MVx1N0EwQlx1MzAwMlxuXG4vKiogXHU0RTAwXHU2QkI1XHU2NTg3XHU1QjU3XHU1NzU3XHUzMDAyICovXG5leHBvcnQgaW50ZXJmYWNlIEFnZW50VGV4dEJsb2NrIHtcbiAgdHlwZTogJ3RleHQnXG4gIHRleHQ6IHN0cmluZ1xufVxuXG4vKiogXHU0RTAwXHU2QkI1XHU1REU1XHU1MTc3XHU4QzAzXHU3NTI4XHU1NzU3XHVGRjA4YXNzaXN0YW50IFx1NkQ4OFx1NjA2Rlx1OTFDQ1x1NTM5Rlx1NjgzN1x1NTZERVx1NEYyMFx1RkYwQ2FyZ3VtZW50cyBcdTY2MkYgSlNPTiBcdTVCNTdcdTdCMjZcdTRFMzJcdUZGMDlcdTMwMDIgKi9cbmV4cG9ydCBpbnRlcmZhY2UgQWdlbnRUb29sQ2FsbEJsb2NrIHtcbiAgdHlwZTogJ3Rvb2wtY2FsbCdcbiAgaWQ6IHN0cmluZ1xuICBuYW1lOiBzdHJpbmdcbiAgYXJndW1lbnRzOiBzdHJpbmdcbn1cblxuLyoqIFx1NkQ4OFx1NjA2Rlx1OTFDQ1x1NTNFRlx1ODBGRFx1NTFGQVx1NzNCMFx1NzY4NFx1NTc1N1x1MzAwMiAqL1xuZXhwb3J0IHR5cGUgQWdlbnRDb250ZW50QmxvY2sgPSBBZ2VudFRleHRCbG9jayB8IEFnZW50VG9vbENhbGxCbG9ja1xuXG4vKiogXHU1M0QxXHU3RUQ5XHU2QTIxXHU1NzhCXHU3Njg0XHU0RTAwXHU2NzYxXHU2RDg4XHU2MDZGXHVGRjA4XHU1M0VBXHU3NTI4XHU1MjMwIHJvbGUgLyBjb250ZW50IC8gdG9vbENhbGxJZFx1RkYwOVx1MzAwMiAqL1xuZXhwb3J0IHR5cGUgQWdlbnRNZXNzYWdlID1cbiAgfCB7IHJvbGU6ICd1c2VyJzsgY29udGVudDogQWdlbnRDb250ZW50QmxvY2tbXSB9XG4gIHwgeyByb2xlOiAnYXNzaXN0YW50JzsgY29udGVudDogQWdlbnRDb250ZW50QmxvY2tbXSB9XG4gIHwgeyByb2xlOiAndG9vbCc7IHRvb2xDYWxsSWQ6IHN0cmluZzsgY29udGVudDogQWdlbnRDb250ZW50QmxvY2tbXSB9XG5cbi8qKiBcdTdFRDlcdTZBMjFcdTU3OEJcdTc3MEJcdTc2ODRcdTVERTVcdTUxNzdcdTU4RjBcdTY2MEVcdUZGMDhKU09OIFNjaGVtYVx1RkYwOVx1MzAwMiAqL1xuZXhwb3J0IGludGVyZmFjZSBUb29sU2NoZW1hIHtcbiAgbmFtZTogc3RyaW5nXG4gIGRlc2NyaXB0aW9uOiBzdHJpbmdcbiAgcGFyYW1ldGVyczogUmVjb3JkPHN0cmluZywgdW5rbm93bj5cbn1cblxuLyoqIFx1NkEyMVx1NTc4Qlx1NEUwMFx1NkIyMVx1NTZERVx1NTkwRFx1ODlFM1x1Njc5MFx1NTQwRVx1NzY4NFx1N0VEM1x1Njc5Q1x1MzAwMiAqL1xuZXhwb3J0IGludGVyZmFjZSBMbG1SZXBseSB7XG4gIC8qKiBcdTY1ODdcdTVCNTdcdTkwRThcdTUyMDZcdUZGMDhcdTZDQTFcdTY3MDlcdTVDMzFcdTRFM0FcdTdBN0FcdTRFMzJcdUZGMDlcdTMwMDIgKi9cbiAgdGV4dDogc3RyaW5nXG4gIC8qKiBcdTVERTVcdTUxNzdcdThDMDNcdTc1MjhcdUZGMDhcdTZDQTFcdTY3MDlcdTVDMzFcdTRFM0FcdTdBN0FcdTY1NzBcdTdFQzRcdUZGMDlcdTMwMDIgKi9cbiAgdG9vbENhbGxzOiB7IGlkOiBzdHJpbmc7IG5hbWU6IHN0cmluZzsgYXJnczogUmVjb3JkPHN0cmluZywgdW5rbm93bj4gfVtdXG59XG5cbi8qKiBhZ2VudC1sb29wIFx1NEY5RFx1OEQ1Nlx1NzY4NFx1NkEyMVx1NTc4Qlx1NUJBMlx1NjIzN1x1N0FFRlx1MzAwMiAqL1xuZXhwb3J0IGludGVyZmFjZSBMbG1DbGllbnQge1xuICAvKipcbiAgICogXHU4REQxXHU0RTAwXHU2QjIxXHU2QTIxXHU1NzhCXHU4QkY3XHU2QzQyXHUzMDAyXG4gICAqIEBwYXJhbSBpbnB1dCBzeXN0ZW0gLyBcdTVCRjlcdThCRERcdTUzODZcdTUzRjIgLyBcdTVERTVcdTUxNzdcdTU4RjBcdTY2MEUgLyBcdTRFMkRcdTZCNjJcdTRGRTFcdTUzRjdcdTMwMDJcbiAgICogQHJldHVybnMgXHU2NTg3XHU1QjU3ICsgXHU1REU1XHU1MTc3XHU4QzAzXHU3NTI4XHUzMDAyXG4gICAqL1xuICBjaGF0KGlucHV0OiB7IHN5c3RlbTogc3RyaW5nOyBtZXNzYWdlczogQWdlbnRNZXNzYWdlW107IHRvb2xzOiBUb29sU2NoZW1hW107IHNpZ25hbD86IEFib3J0U2lnbmFsIH0pOiBQcm9taXNlPExsbVJlcGx5PlxufVxuXG4vKiogXHU1QkJGXHU0RTNCIGxsbSBcdTY3MERcdTUyQTFcdTc2ODRcdTY3MDBcdTVDMEZcdTVGNjJcdTYwMDFcdUZGMDhcdTUzRUFcdTU4RjBcdTY2MEVcdTc1MjhcdTUyMzBcdTc2ODQgc3RyZWFtXHVGRjA5XHUzMDAyICovXG5leHBvcnQgaW50ZXJmYWNlIEhvc3RMbG1TZXJ2aWNlIHtcbiAgc3RyZWFtKG9wdGlvbnM6IFJlY29yZDxzdHJpbmcsIHVua25vd24+KTogQXN5bmNJdGVyYWJsZTxIb3N0TGxtQ2h1bms+XG59XG5cbi8qKiBcdTVCQkZcdTRFM0Igc3RyZWFtIFx1NTQxMFx1NTFGQVx1NzY4NCBjaHVua1x1RkYwOFx1NUI1N1x1NkJCNVx1NEUwRVx1NjIxMVx1NEVFQ1x1NzUyOFx1NTIzMFx1NzY4NFx1OTBFOFx1NTIwNlx1NEUwMFx1ODFGNFx1RkYwOVx1MzAwMiAqL1xuZXhwb3J0IGludGVyZmFjZSBIb3N0TGxtQ2h1bmsge1xuICB0eXBlOiBzdHJpbmdcbiAgaW5kZXg/OiBudW1iZXJcbiAgdGV4dD86IHN0cmluZ1xuICBpZD86IHN0cmluZ1xuICBuYW1lPzogc3RyaW5nXG4gIGFyZ3VtZW50c0RlbHRhPzogc3RyaW5nXG4gIC8qKiBmaW5pc2ggXHU1MzlGXHU1NkUwXHVGRjFBXHU1QkJGXHU0RTNCXHU3RUQ5XHU3Njg0XHU2NjJGIHsga2luZCwgZmFpbHVyZSB9IFx1NUJGOVx1OEM2MVx1MzAwMiAqL1xuICByZWFzb24/OiBzdHJpbmcgfCB7IGtpbmQ/OiBzdHJpbmc7IGZhaWx1cmU/OiB7IGNvZGU/OiBzdHJpbmc7IG1lc3NhZ2U/OiBzdHJpbmcgfSB9XG4gIC8qKiBmaW5pc2ggXHU3Njg0XHU4ODY1XHU1MTQ1XHU4QkY0XHU2NjBFXHVGRjA4XHU5MEU4XHU1MjA2XHU5MDAyXHU5MTREXHU1NjY4XHU2NTNFXHU1NzI4XHU4RkQ5XHU5MUNDXHVGRjA5XHUzMDAyICovXG4gIG1lc3NhZ2U/OiBzdHJpbmdcbn1cblxuLyoqIFx1NUJCRlx1NEUzQlx1MzAwQ1x1OUVEOFx1OEJBNFx1NkEyMVx1NTc4Qlx1MzAwRFx1NjcwRFx1NTJBMVx1NzY4NFx1NjcwMFx1NUMwRlx1NUY2Mlx1NjAwMVx1MzAwMiAqL1xuZXhwb3J0IGludGVyZmFjZSBIb3N0RGVmYXVsdE1vZGVsIHtcbiAgY3VycmVudFNlbGVjdGlvbigpOiB7IHByb3ZpZGVyOiBzdHJpbmc7IG1vZGVsOiBzdHJpbmc7IHJlYXNvbmluZ0VmZm9ydD86IHN0cmluZyB9XG59XG5cbi8qKiBcdTc1MUZcdTRFQTdcdTczQUZcdTU4ODNcdTc2ODQgTGxtQ2xpZW50IFx1OTE0RFx1N0Y2RVx1MzAwMiAqL1xuZXhwb3J0IGludGVyZmFjZSBIb3N0TGxtT3B0aW9ucyB7XG4gIC8qKiBcdTUzRDYgbGxtIFx1NjcwRFx1NTJBMVx1RkYxQlx1NjNEMlx1NEVGNlx1NTQyRlx1NTJBOFx1NjVGNlx1NTNFRlx1ODBGRFx1OEZEOFx1NkNBMVx1NkNFOFx1NTE4Q1x1RkYwQ1x1NjI0MFx1NEVFNVx1NkJDRlx1NkIyMVx1OEMwM1x1NzUyOFx1NTE4RFx1NTNENlx1MzAwMiAqL1xuICBnZXRMbG06ICgpID0+IEhvc3RMbG1TZXJ2aWNlIHwgdW5kZWZpbmVkXG4gIC8qKiBcdTUzRDZcdTlFRDhcdThCQTRcdTZBMjFcdTU3OEJcdTkwMDlcdTYyRTlcdUZGMDhwcm92aWRlciAvIG1vZGVsIC8gcmVhc29uaW5nRWZmb3J0XHVGRjA5XHUzMDAyICovXG4gIGdldE1vZGVsOiAoKSA9PiBIb3N0RGVmYXVsdE1vZGVsIHwgdW5kZWZpbmVkXG4gIC8qKiBcdTUzNTVcdTZCMjFcdTU2REVcdTU5MERcdTc2ODRcdThGOTNcdTUxRkFcdTRFMEFcdTk2NTBcdUZGMENcdTlFRDhcdThCQTQgMjA0OFx1MzAwMiAqL1xuICBtYXhUb2tlbnM/OiBudW1iZXJcbn1cblxuLyoqXG4gKiBcdTYyOEFcdTVCQkZcdTRFM0JcdTc2ODQgbGxtLnN0cmVhbSBcdTkwMDJcdTkxNERcdTYyMTAgTGxtQ2xpZW50XHUzMDAyXG4gKiBAcGFyYW0gb3B0aW9ucyBcdTg5QzEgSG9zdExsbU9wdGlvbnNcdTMwMDJcbiAqIEByZXR1cm5zIFx1NTNFRlx1NzZGNFx1NjNBNVx1NEVBNFx1N0VEOSBhZ2VudC1sb29wIFx1NzY4NFx1NUJBMlx1NjIzN1x1N0FFRlx1MzAwMlxuICovXG5leHBvcnQgZnVuY3Rpb24gY3JlYXRlSG9zdExsbShvcHRpb25zOiBIb3N0TGxtT3B0aW9ucyk6IExsbUNsaWVudCB7XG4gIC8qKiBcdTZDQTFcdTY3MDkgaWQgXHU3Njg0XHU1REU1XHU1MTc3XHU4QzAzXHU3NTI4XHU4ODY1XHU0RTAwXHU0RTJBXHU3QTMzXHU1QjlBXHU1NTJGXHU0RTAwIGlkXHVGRjBDXHU5MDdGXHU1MTREXHU1OTFBXHU4RjZFXHU0RTRCXHU5NUY0XHU2NDlFXHU4RjY2XHUzMDAyICovXG4gIGxldCBmYWxsYmFja0NhbGxTZXEgPSAwXG4gIC8qKiBcdTZEODhcdTYwNkYgaWQgXHU1RThGXHU1M0Y3XHVGRjFBXHU1QkJGXHU0RTNCXHU0RjFBXHU2MjhBXHU2RDg4XHU2MDZGXHU1RjUzXHU2MzAxXHU0RTQ1XHU1QjlFXHU0RjUzXHU3NzBCXHU1Rjg1XHVGRjBDaWQgLyBzb3VyY2UgXHU1RkM1XHU5ODdCXHU5RjUwXHU1MTY4XHUzMDAyICovXG4gIGxldCBtZXNzYWdlU2VxID0gMFxuXG4gIHJldHVybiB7XG4gICAgYXN5bmMgY2hhdCh7IHN5c3RlbSwgbWVzc2FnZXMsIHRvb2xzLCBzaWduYWwgfSkge1xuICAgICAgY29uc3Qgc2VydmljZSA9IG9wdGlvbnMuZ2V0TGxtKClcbiAgICAgIGlmICghc2VydmljZSkgdGhyb3cgbmV3IEVycm9yKCdcdTVCQkZcdTRFM0JcdTZDQTFcdTY3MDkgbGxtIFx1NjcwRFx1NTJBMVx1RkYwQ1x1NjVFMFx1NkNENVx1NTUyNFx1OTE5MiBhZ2VudCcpXG4gICAgICBjb25zdCBzZWxlY3Rpb24gPSBvcHRpb25zLmdldE1vZGVsKCk/LmN1cnJlbnRTZWxlY3Rpb24oKVxuICAgICAgaWYgKCFzZWxlY3Rpb24pIHRocm93IG5ldyBFcnJvcignXHU1QkJGXHU0RTNCXHU2Q0ExXHU2NzA5XHU5RUQ4XHU4QkE0XHU2QTIxXHU1NzhCXHVGRjBDXHU2NUUwXHU2Q0Q1XHU1NTI0XHU5MTkyIGFnZW50JylcbiAgICAgIC8qKiBcdTY3MkNcdThGNkVcdTc2ODRcdTU2RkFcdTVCOUFcdThERUZcdTc1MzFcdUZGMDhcdTk1RURcdTUzMDVcdTUxODVcdTRGN0ZcdTc1MjhcdUZGMENcdTkwN0ZcdTUxNERcdTRFOENcdTZCMjFcdTY1MzZcdTdBODRcdUZGMDlcdTMwMDIgKi9cbiAgICAgIGNvbnN0IHJvdXRlID0geyBwcm92aWRlcjogc2VsZWN0aW9uLnByb3ZpZGVyLCBtb2RlbDogc2VsZWN0aW9uLm1vZGVsIH1cblxuICAgICAgLyoqXG4gICAgICAgKiBcdTdFRDlcdTZEODhcdTYwNkZcdTg4NjVcdTRFMEFcdTVCQkZcdTRFM0JcdTg5ODFcdTZDNDJcdTc2ODQgaWQgXHU0RTBFIHNvdXJjZVx1MzAwMlxuICAgICAgICogTGxtUnVudGltZSBcdTRGMUFcdThCRkIgYXNzaXN0YW50IFx1NkQ4OFx1NjA2Rlx1NzY4NCBzb3VyY2UucmVwbGF5U3RhdGVcdUZGMENcdTdGM0Egc291cmNlIFx1NEYxQVx1NzZGNFx1NjNBNVx1NjI5Qlx1OTUxOVx1MzAwMlxuICAgICAgICogQHBhcmFtIG1lc3NhZ2UgYWdlbnQgXHU0RkE3XHU3Njg0XHU3Q0JFXHU3QjgwXHU2RDg4XHU2MDZGXHUzMDAyXG4gICAgICAgKiBAcmV0dXJucyBcdTVCQkZcdTRFM0JcdTUzRUZcdTYzQTVcdTUzRDdcdTc2ODRcdTVCOENcdTY1NzRcdTZEODhcdTYwNkZcdTMwMDJcbiAgICAgICAqL1xuICAgICAgZnVuY3Rpb24gc3RhbXAobWVzc2FnZTogQWdlbnRNZXNzYWdlKTogUmVjb3JkPHN0cmluZywgdW5rbm93bj4ge1xuICAgICAgICBtZXNzYWdlU2VxICs9IDFcbiAgICAgICAgY29uc3QgYmFzZSA9IHsgLi4ubWVzc2FnZSwgaWQ6IGBhZ2VudC1tc2ctJHttZXNzYWdlU2VxfWAgfVxuICAgICAgICBpZiAobWVzc2FnZS5yb2xlID09PSAnYXNzaXN0YW50Jykge1xuICAgICAgICAgIHJldHVybiB7IC4uLmJhc2UsIHNvdXJjZTogeyBraW5kOiAnbW9kZWwnLCBwcm92aWRlcjogcm91dGUucHJvdmlkZXIsIG1vZGVsOiByb3V0ZS5tb2RlbCB9IH1cbiAgICAgICAgfVxuICAgICAgICBpZiAobWVzc2FnZS5yb2xlID09PSAndG9vbCcpIHtcbiAgICAgICAgICByZXR1cm4geyAuLi5iYXNlLCBzb3VyY2U6IHsga2luZDogJ3Rvb2wnLCBjYWxsSWQ6IG1lc3NhZ2UudG9vbENhbGxJZCB9IH1cbiAgICAgICAgfVxuICAgICAgICByZXR1cm4geyAuLi5iYXNlLCBzb3VyY2U6IHsga2luZDogJ3VzZXInIH0gfVxuICAgICAgfVxuXG4gICAgICBsZXQgdGV4dCA9ICcnXG4gICAgICAvKiogXHU2MzA5IGluZGV4IFx1ODA1QVx1NTQwOFx1NkQ0MVx1NUYwRlx1NURFNVx1NTE3N1x1OEMwM1x1NzUyOFx1MzAwMiAqL1xuICAgICAgY29uc3QgY2FsbHMgPSBuZXcgTWFwPG51bWJlciwgeyBpZDogc3RyaW5nOyBuYW1lOiBzdHJpbmc7IGFyZ3M6IHN0cmluZyB9PigpXG4gICAgICBjb25zdCBjaHVua3MgPSBzZXJ2aWNlLnN0cmVhbSh7XG4gICAgICAgIHByb3ZpZGVyOiByb3V0ZS5wcm92aWRlcixcbiAgICAgICAgbW9kZWw6IHJvdXRlLm1vZGVsLFxuICAgICAgICByZWFzb25pbmdFZmZvcnQ6IHNlbGVjdGlvbi5yZWFzb25pbmdFZmZvcnQsXG4gICAgICAgIHN5c3RlbSxcbiAgICAgICAgbWVzc2FnZXM6IG1lc3NhZ2VzLm1hcChzdGFtcCksXG4gICAgICAgIHRvb2xzLFxuICAgICAgICBtYXhUb2tlbnM6IG9wdGlvbnMubWF4VG9rZW5zID8/IDIwNDgsXG4gICAgICAgIHNpZ25hbCxcbiAgICAgIH0pXG4gICAgICBmb3IgYXdhaXQgKGNvbnN0IGNodW5rIG9mIGNodW5rcykge1xuICAgICAgICBpZiAoY2h1bmsudHlwZSA9PT0gJ3RleHQtZGVsdGEnKSB7XG4gICAgICAgICAgdGV4dCArPSBjaHVuay50ZXh0ID8/ICcnXG4gICAgICAgIH0gZWxzZSBpZiAoY2h1bmsudHlwZSA9PT0gJ3Rvb2wtY2FsbC1kZWx0YScpIHtcbiAgICAgICAgICBjb25zdCBpbmRleCA9IGNodW5rLmluZGV4ID8/IDBcbiAgICAgICAgICBjb25zdCBlbnRyeSA9IGNhbGxzLmdldChpbmRleCkgPz8geyBpZDogJycsIG5hbWU6ICcnLCBhcmdzOiAnJyB9XG4gICAgICAgICAgaWYgKGNodW5rLmlkKSBlbnRyeS5pZCA9IGNodW5rLmlkXG4gICAgICAgICAgaWYgKGNodW5rLm5hbWUpIGVudHJ5Lm5hbWUgPSBjaHVuay5uYW1lXG4gICAgICAgICAgaWYgKGNodW5rLmFyZ3VtZW50c0RlbHRhKSBlbnRyeS5hcmdzICs9IGNodW5rLmFyZ3VtZW50c0RlbHRhXG4gICAgICAgICAgY2FsbHMuc2V0KGluZGV4LCBlbnRyeSlcbiAgICAgICAgfSBlbHNlIGlmIChjaHVuay50eXBlID09PSAnZmluaXNoJykge1xuICAgICAgICAgIGNvbnN0IGtpbmQgPSB0eXBlb2YgY2h1bmsucmVhc29uID09PSAnc3RyaW5nJyA/IGNodW5rLnJlYXNvbiA6IGNodW5rLnJlYXNvbj8ua2luZFxuICAgICAgICAgIGlmIChraW5kID09PSAnZXJyb3InIHx8IGtpbmQgPT09ICdhYm9ydGVkJykge1xuICAgICAgICAgICAgY29uc3QgZmFpbHVyZSA9IHR5cGVvZiBjaHVuay5yZWFzb24gPT09ICdvYmplY3QnID8gY2h1bmsucmVhc29uPy5mYWlsdXJlPy5tZXNzYWdlIDogdW5kZWZpbmVkXG4gICAgICAgICAgICB0aHJvdyBuZXcgRXJyb3IoZmFpbHVyZSB8fCBjaHVuay5tZXNzYWdlIHx8IGBcdTZBMjFcdTU3OEJcdThCRjdcdTZDNDJcdTY3MkFcdTVCOENcdTYyMTBcdUZGMDgke2tpbmR9XHVGRjA5YClcbiAgICAgICAgICB9XG4gICAgICAgIH1cbiAgICAgIH1cblxuICAgICAgY29uc3QgdG9vbENhbGxzID0gWy4uLmNhbGxzLnZhbHVlcygpXVxuICAgICAgICAuZmlsdGVyKChjYWxsKSA9PiBjYWxsLm5hbWUpXG4gICAgICAgIC5tYXAoKGNhbGwpID0+ICh7XG4gICAgICAgICAgaWQ6IGNhbGwuaWQgfHwgYGNhbGwtJHsrK2ZhbGxiYWNrQ2FsbFNlcX1gLFxuICAgICAgICAgIG5hbWU6IGNhbGwubmFtZSxcbiAgICAgICAgICBhcmdzOiBwYXJzZUFyZ3MoY2FsbC5hcmdzKSxcbiAgICAgICAgfSkpXG4gICAgICByZXR1cm4geyB0ZXh0LCB0b29sQ2FsbHMgfVxuICAgIH0sXG4gIH1cbn1cblxuLyoqXG4gKiBcdTYyOEFcdTVERTVcdTUxNzdcdTUzQzJcdTY1NzAgSlNPTiBcdTVCNTdcdTdCMjZcdTRFMzJcdTg5RTNcdTY3OTBcdTYyMTBcdTVCRjlcdThDNjFcdUZGMUJcdTg5RTNcdTY3OTBcdTU5MzFcdThEMjVcdTY1RjZcdThGRDRcdTU2REVcdTdBN0FcdTVCRjlcdThDNjFcdUZGMDhcdTc1MzFcdTVERTVcdTUxNzdcdTgxRUFcdTVERjFcdTYyQTVcdTUzQzJcdTY1NzBcdTk1MTlcdUZGMDlcdTMwMDJcbiAqIEBwYXJhbSByYXcgXHU1MzlGXHU1OUNCIEpTT04gXHU1QjU3XHU3QjI2XHU0RTMyXHUzMDAyXG4gKiBAcmV0dXJucyBcdTUzQzJcdTY1NzBcdTVCRjlcdThDNjFcdTMwMDJcbiAqL1xuZnVuY3Rpb24gcGFyc2VBcmdzKHJhdzogc3RyaW5nKTogUmVjb3JkPHN0cmluZywgdW5rbm93bj4ge1xuICB0cnkge1xuICAgIGNvbnN0IHZhbHVlID0gSlNPTi5wYXJzZShyYXcpIGFzIHVua25vd25cbiAgICByZXR1cm4gdmFsdWUgJiYgdHlwZW9mIHZhbHVlID09PSAnb2JqZWN0JyAmJiAhQXJyYXkuaXNBcnJheSh2YWx1ZSkgPyAodmFsdWUgYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj4pIDoge31cbiAgfSBjYXRjaCB7XG4gICAgcmV0dXJuIHt9XG4gIH1cbn1cbiIsICIvLyBMdW1hIFx1MDBCNyBxcS1hZ2VudC1sb29wIFx1NTUyRlx1NEUwMFx1NUJGOVx1NTkxNlx1NTE2NVx1NTNFM1x1MzAwMlxuLy9cbi8vIFx1NjI4QVx1MzAwQ1x1NkQ4OFx1NjA2Rlx1OERFRlx1NzUzMSBcdTIxOTIgXHU0RTMyXHU4ODRDXHU5NjFGXHU1MjE3IFx1MjE5MiBcdTU5MUFcdThGNkVcdTZBMjFcdTU3OEIgKyBcdTVERTVcdTUxNzdcdTMwMERcdTg4QzVcdTYyMTBcdTRFMDBcdTRFMkFcdThGRDBcdTg4NENcdTY1RjZcdUZGMUFcbi8vICAgY29uc3QgYWdlbnQgPSBjcmVhdGVBZ2VudExvb3AoeyBwcm92aWRlciwgbGxtOiAoKSA9PiBjcmVhdGVIb3N0TGxtKC4uLikgfSlcbi8vICAgbW9jay5zZXRBZ2VudCgocmVjKSA9PiBhZ2VudC5oYW5kbGUocmVjKSlcbi8vIFx1OTc2Mlx1Njc3Rlx1OTAxQVx1OEZDNyByZWdpc3RlckFnZW50Um91dGVzIFx1OEJGQlx1NTNENiBzbmFwc2hvdCgpIFx1ODlDMlx1NUJERlx1NzNCMFx1NTczQVx1MzAwMlxuLy8gXHU3NkVFXHU1RjU1XHU1OTE2XHU5MEU4XHVGRjA4aG9zdC50cyAvIFx1OTc2Mlx1Njc3Rlx1RkYwOVx1NTNFQVx1NTE0MVx1OEJCOFx1NEVDRVx1NjcyQ1x1NjU4N1x1NEVGNlx1NUJGQ1x1NTE2NVx1MzAwMlxuXG5pbXBvcnQgdHlwZSB7IEZlZWRSZWNvcmQgfSBmcm9tICcuLi9xcS1tc2ctc3RvcmUvaW5kZXguanMnXG5pbXBvcnQgdHlwZSB7IExsbUNsaWVudCB9IGZyb20gJy4vbGxtLmpzJ1xuaW1wb3J0IHR5cGUgeyBDaGF0UHJvdmlkZXIgfSBmcm9tICcuL3BvcnRzLmpzJ1xuaW1wb3J0IHsgY3JlYXRlU2VyaWFsUXVldWUgfSBmcm9tICcuL3F1ZXVlLmpzJ1xuaW1wb3J0IHsgY3JlYXRlUm91dGVyIH0gZnJvbSAnLi9yb3V0ZXIuanMnXG5pbXBvcnQgeyBydW5XYWtlIH0gZnJvbSAnLi9sb29wLmpzJ1xuaW1wb3J0IHsgY3JlYXRlU3RvcmUgfSBmcm9tICcuL3N0b3JlLmpzJ1xuaW1wb3J0IHR5cGUgeyBBZ2VudEV2ZW50LCBBZ2VudEV2ZW50S2luZCwgQWdlbnRTbmFwc2hvdCwgV2FrZUNhdXNlIH0gZnJvbSAnLi90eXBlcy5qcydcblxuLy8gXHU3NkVFXHU1RjU1XHU1OTE2XHU5MEU4XHU1M0VBXHU0RUNFXHU4RkQ5XHU5MUNDXHU1QkZDXHU1MTY1XHVGRjFBXHU4RkQwXHU4ODRDXHU2NUY2XHU1REU1XHU1MzgyICsgSFRUUCBcdThERUZcdTc1MzEgKyBcdTUxNzNcdTk1MkVcdTdDN0JcdTU3OEJcdTMwMDJcbmV4cG9ydCB7IHJlZ2lzdGVyQWdlbnRSb3V0ZXMgfSBmcm9tICcuL3JvdXRlcy5qcydcbmV4cG9ydCB0eXBlIHsgUmVnaXN0ZXJBZ2VudFJvdXRlc09wdGlvbnMgfSBmcm9tICcuL3JvdXRlcy5qcydcbmV4cG9ydCB7IGNyZWF0ZUhvc3RMbG0gfSBmcm9tICcuL2xsbS5qcydcbmV4cG9ydCB0eXBlIHsgSG9zdExsbVNlcnZpY2UsIEhvc3REZWZhdWx0TW9kZWwsIExsbUNsaWVudCB9IGZyb20gJy4vbGxtLmpzJ1xuZXhwb3J0IHR5cGUgeyBDaGF0UHJvdmlkZXIgfSBmcm9tICcuL3BvcnRzLmpzJ1xuZXhwb3J0IHR5cGUge1xuICBBZ2VudEV2ZW50LFxuICBBZ2VudEV2ZW50S2luZCxcbiAgQWdlbnRTbmFwc2hvdCxcbiAgSm9iLFxuICBKb2JTdGF0ZSxcbiAgU3Vic2NyaXB0aW9uLFxuICBTdWJzY3JpcHRpb25UcmlnZ2VyLFxuICBUb29sRXhlY3V0aW9uUmVzdWx0LFxuICBXYXRjaFNjb3BlLFxufSBmcm9tICcuL3R5cGVzLmpzJ1xuXG4vKiogXHU0RThCXHU0RUY2XHU2NUU1XHU1RkQ3XHU2NzAwXHU1OTFBXHU0RkREXHU3NTU5XHU1OTFBXHU1QzExXHU2NzYxXHVGRjA4XHU5NzYyXHU2NzdGXHU1M0VBXHU1QzU1XHU3OTNBXHU2NzAwXHU4RkQxXHU0RTAwXHU2QkI1XHVGRjA5XHUzMDAyICovXG5jb25zdCBNQVhfRVZFTlRTID0gMjAwXG5cbi8qKiBhZ2VudCBcdThGRDBcdTg4NENcdTY1RjZcdTUyMUJcdTVFRkFcdTUzQzJcdTY1NzBcdTMwMDIgKi9cbmV4cG9ydCBpbnRlcmZhY2UgQWdlbnRMb29wT3B0aW9ucyB7XG4gIC8qKiBRUSBcdTYyQkRcdThDNjFcdUZGMDhtb2NrIFx1NjIxNlx1NzcxRlx1NUI5RVx1N0Y1MVx1NTE3M1x1RkYwOVx1MzAwMiAqL1xuICBwcm92aWRlcjogQ2hhdFByb3ZpZGVyXG4gIC8qKiBcdTUzRDZcdTZBMjFcdTU3OEJcdTVCQTJcdTYyMzdcdTdBRUZcdUZGMUJcdTZCQ0ZcdTZCMjFcdTU1MjRcdTkxOTJcdTczQjBcdTUzRDZcdUZGMENcdTVCQkZcdTRFM0JcdTY3MERcdTUyQTFcdTUzRUZcdTgwRkRcdTU0MEVcdTZDRThcdTUxOENcdTMwMDIgKi9cbiAgbGxtOiAoKSA9PiBMbG1DbGllbnRcbiAgLyoqIFx1NjVGNlx1OTQ5Rlx1RkYwQ1x1OUVEOFx1OEJBNCBEYXRlLm5vd1x1MzAwMiAqL1xuICBub3c/OiAoKSA9PiBudW1iZXJcbiAgLyoqIFx1OTg5RFx1NTkxNlx1NjVFNVx1NUZEN1x1NTFGQVx1NTNFM1x1RkYwOFx1NUJCRlx1NEUzQiBsb2dnZXJcdUZGMDlcdTMwMDIgKi9cbiAgbG9nPzogKGxpbmU6IHN0cmluZykgPT4gdm9pZFxuICAvKiogXHU1MzU1XHU2QjIxXHU1NTI0XHU5MTkyXHU2NzAwXHU1OTFBXHU4REQxXHU1MUUwXHU4RjZFXHVGRjBDXHU5RUQ4XHU4QkE0IDZcdTMwMDIgKi9cbiAgbWF4Um91bmRzPzogbnVtYmVyXG59XG5cbi8qKiBhZ2VudCBcdThGRDBcdTg4NENcdTY1RjZcdTMwMDIgKi9cbmV4cG9ydCBpbnRlcmZhY2UgQWdlbnRMb29wIHtcbiAgLyoqIFx1NTkwNFx1NzQwNlx1NEUwMFx1Njc2MVx1NTIxQVx1ODQzRFx1NUU5M1x1NzY4NFx1NkQ4OFx1NjA2Rlx1RkYwOFx1NzUzMSBtb2NrIC8gXHU3RjUxXHU1MTczXHU1NkRFXHU4QzAzXHVGRjA5XHUzMDAyICovXG4gIGhhbmRsZShyZWM6IEZlZWRSZWNvcmQpOiB2b2lkXG4gIC8qKiBcdTVGNTNcdTUyNERcdTczQjBcdTU3M0FcdTVGRUJcdTcxNjdcdUZGMDhcdTk3NjJcdTY3N0ZcdThGNkVcdThCRTJcdTc1MjhcdUZGMDlcdTMwMDIgKi9cbiAgc25hcHNob3QoKTogQWdlbnRTbmFwc2hvdFxuICAvKiogXHU2RTA1XHU3QTdBXHU0RUZCXHU1MkExXHUzMDAxXHU4QkEyXHU5NjA1XHU0RTBFXHU0RThCXHU0RUY2XHVGRjA4XHU2NUU3XHU1NTI0XHU5MTkyXHU4MUVBXHU1MkE4XHU0RjVDXHU1RTlGXHVGRjA5XHUzMDAyICovXG4gIHJlc2V0KCk6IHZvaWRcbiAgLyoqIFx1N0I0OVx1NUY1M1x1NTI0RFx1OTYxRlx1NTIxN1x1OEREMVx1N0E3QVx1RkYwOFx1NkQ0Qlx1OEJENVx1NzUyOFx1RkYwOVx1MzAwMiAqL1xuICBpZGxlKCk6IFByb21pc2U8dm9pZD5cbn1cblxuLyoqXG4gKiBcdTVFRkFcdTRFMDBcdTRFMkEgYWdlbnQgXHU4RkQwXHU4ODRDXHU2NUY2XHUzMDAyXG4gKiBAcGFyYW0gb3B0aW9ucyBcdTg5QzEgQWdlbnRMb29wT3B0aW9uc1x1MzAwMlxuICogQHJldHVybnMgXHU4RkQwXHU4ODRDXHU2NUY2XHU1QjlFXHU0RjhCXHUzMDAyXG4gKi9cbmV4cG9ydCBmdW5jdGlvbiBjcmVhdGVBZ2VudExvb3Aob3B0aW9uczogQWdlbnRMb29wT3B0aW9ucyk6IEFnZW50TG9vcCB7XG4gIGNvbnN0IG5vdyA9IG9wdGlvbnMubm93ID8/IERhdGUubm93XG4gIGNvbnN0IHN0b3JlID0gY3JlYXRlU3RvcmUobm93KVxuICBjb25zdCBxdWV1ZSA9IGNyZWF0ZVNlcmlhbFF1ZXVlKClcbiAgLyoqIFx1NjcwMFx1OEZEMVx1NkQzQlx1NTJBOFx1NjVFNVx1NUZEN1x1MzAwMiAqL1xuICBsZXQgZXZlbnRzOiBBZ2VudEV2ZW50W10gPSBbXVxuICAvKiogXHU2NUU1XHU1RkQ3XHU1RThGXHU1M0Y3XHUzMDAyICovXG4gIGxldCBzZXEgPSAwXG4gIC8qKiBcdTRFRTNcdTZCMjFcdUZGMUFyZXNldCBcdTY1RjYgKzFcdUZGMENcdTY1RTdcdTU1MjRcdTkxOTJcdTYzNkVcdTZCNjRcdTgxRUFcdTUyQThcdTRGNUNcdTVFOUZcdTMwMDIgKi9cbiAgbGV0IGdlbmVyYXRpb24gPSAwXG5cbiAgLyoqXG4gICAqIFx1OEJCMFx1NEUwMFx1Njc2MVx1NkQzQlx1NTJBOFx1NjVFNVx1NUZEN1x1RkYwOFx1NTQwQ1x1NjVGNlx1OEY2Q1x1N0VEOVx1NUJCRlx1NEUzQiBsb2dnZXJcdUZGMDlcdTMwMDJcbiAgICogQHBhcmFtIGtpbmQgXHU0RThCXHU0RUY2XHU3QzdCXHU1NzhCXHUzMDAyXG4gICAqIEBwYXJhbSB0ZXh0IFx1NjNDRlx1OEZGMFx1MzAwMlxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcbiAgICovXG4gIGZ1bmN0aW9uIGxvZyhraW5kOiBBZ2VudEV2ZW50S2luZCwgdGV4dDogc3RyaW5nKTogdm9pZCB7XG4gICAgc2VxICs9IDFcbiAgICBldmVudHMucHVzaCh7IHNlcSwgYXQ6IG5vdygpLCBraW5kLCB0ZXh0IH0pXG4gICAgaWYgKGV2ZW50cy5sZW5ndGggPiBNQVhfRVZFTlRTKSBldmVudHMgPSBldmVudHMuc2xpY2UoZXZlbnRzLmxlbmd0aCAtIE1BWF9FVkVOVFMpXG4gICAgb3B0aW9ucy5sb2c/LihgWyR7a2luZH1dICR7dGV4dH1gKVxuICB9XG5cbiAgLyoqXG4gICAqIFx1NjI4QVx1NEUwMFx1NkIyMVx1NTUyNFx1OTE5Mlx1NjM5Mlx1OEZEQlx1NEUzMlx1ODg0Q1x1OTYxRlx1NTIxN1x1RkYxQnJlc2V0IFx1NEU0Qlx1NTQwRVx1NjM5Mlx1OTYxRlx1NzY4NFx1NjVFN1x1NTUyNFx1OTE5Mlx1NzZGNFx1NjNBNVx1NEUyMlx1NUYwM1x1MzAwMlxuICAgKiBAcGFyYW0gd2FrZSBcdTU1MjRcdTkxOTJcdTY3NjVcdTZFOTBcdTMwMDJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXG4gICAqL1xuICBmdW5jdGlvbiBkaXNwYXRjaCh3YWtlOiBXYWtlQ2F1c2UpOiB2b2lkIHtcbiAgICBjb25zdCBnZW4gPSBnZW5lcmF0aW9uXG4gICAgcXVldWUucHVzaChhc3luYyAoKSA9PiB7XG4gICAgICBpZiAoZ2VuICE9PSBnZW5lcmF0aW9uKSByZXR1cm5cbiAgICAgIHRyeSB7XG4gICAgICAgIGF3YWl0IHJ1bldha2UoXG4gICAgICAgICAge1xuICAgICAgICAgICAgcHJvdmlkZXI6IG9wdGlvbnMucHJvdmlkZXIsXG4gICAgICAgICAgICBzdG9yZSxcbiAgICAgICAgICAgIGxsbTogb3B0aW9ucy5sbG0sXG4gICAgICAgICAgICBub3csXG4gICAgICAgICAgICBtYXhSb3VuZHM6IG9wdGlvbnMubWF4Um91bmRzLFxuICAgICAgICAgICAgYWxpdmU6ICgpID0+IGdlbiA9PT0gZ2VuZXJhdGlvbixcbiAgICAgICAgICAgIGxvZyxcbiAgICAgICAgICB9LFxuICAgICAgICAgIHdha2UsXG4gICAgICAgIClcbiAgICAgIH0gY2F0Y2ggKGVycm9yKSB7XG4gICAgICAgIGxvZygnZXJyb3InLCBgYWdlbnQgXHU4RkQwXHU4ODRDXHU1OTMxXHU4RDI1XHVGRjFBJHtlcnJvciBpbnN0YW5jZW9mIEVycm9yID8gZXJyb3IubWVzc2FnZSA6IFN0cmluZyhlcnJvcil9YClcbiAgICAgIH1cbiAgICB9KVxuICB9XG5cbiAgY29uc3Qgcm91dGVyID0gY3JlYXRlUm91dGVyKHsgcHJvdmlkZXI6IG9wdGlvbnMucHJvdmlkZXIsIHN0b3JlLCBub3csIGRpc3BhdGNoLCBsb2cgfSlcblxuICByZXR1cm4ge1xuICAgIGhhbmRsZShyZWMpIHtcbiAgICAgIHJvdXRlci5oYW5kbGUocmVjKVxuICAgIH0sXG5cbiAgICBzbmFwc2hvdCgpIHtcbiAgICAgIHJldHVybiB7XG4gICAgICAgIGJ1c3k6IHF1ZXVlLnNpemUoKSA+IDAsXG4gICAgICAgIHF1ZXVlOiBxdWV1ZS5zaXplKCksXG4gICAgICAgIGpvYnM6IHN0b3JlLmpvYnMoKSxcbiAgICAgICAgc3Vic2NyaXB0aW9uczogc3RvcmUuc3Vic2NyaXB0aW9ucygpLFxuICAgICAgICBldmVudHM6IGV2ZW50cy5zbGljZSgpLFxuICAgICAgfVxuICAgIH0sXG5cbiAgICByZXNldCgpIHtcbiAgICAgIGdlbmVyYXRpb24gKz0gMVxuICAgICAgc3RvcmUucmVzZXQoKVxuICAgICAgZXZlbnRzID0gW11cbiAgICAgIGxvZygnc3RvcCcsICdcdTVERjJcdTkxQ0RcdTdGNkUgYWdlbnQgXHU3MkI2XHU2MDAxXHVGRjA4XHU0RUZCXHU1MkExIC8gXHU4QkEyXHU5NjA1IC8gXHU2NUU1XHU1RkQ3XHVGRjA5JylcbiAgICB9LFxuXG4gICAgaWRsZSgpIHtcbiAgICAgIHJldHVybiBxdWV1ZS5pZGxlKClcbiAgICB9LFxuICB9XG59XG4iLCAiLy8gTHVtYSBcdTAwQjcgXHU0RjFBXHU4QkREXHU4QkZCXHU1MTk5XHU2NzQzXHU5NjUwXHVGRjA4XHU2NzJDXHU1QzQyXHU0RTBEXHU0RjlEXHU4RDU2XHU0RUZCXHU0RjU1IERTSCAvIE9uZUJvdCBcdTRFRTNcdTc4MDFcdUZGMDlcclxuLy9cclxuLy8gXHU4QkJFXHU4QkExXHU4OUMxXHUzMDBBUVEgXHU2RDg4XHU2MDZGXHU2M0E1XHU2NTM2XHU0RTBFXHU1QjU4XHU1MEE4XHU2NzNBXHU1MjM2XHUzMDBCXHUwMEE3XHU0RThDXHVGRjFBXHU2QkNGXHU0RTJBXHU0RjFBXHU4QkREXHU0RTI0XHU0RTJBXHU3MkVDXHU3QUNCXHU1RjAwXHU1MTczXHVGRjBDXHJcbi8vICAgXHU4QkZCXHU2NzQzXHU5NjUwID0gXHU1MTQxXHU4QkI4XHU2M0E1XHU2NTM2XHUzMDAxXHU1QjU4XHU1MEE4XHUzMDAxXHU2RDg4XHU4RDM5XHU4QkU1XHU0RjFBXHU4QkREXHU3Njg0XHU2RDg4XHU2MDZGXHVGRjA4XHU0RThCXHU0RUY2XHU1MTY1XHU1M0UzXHU3QjJDXHU0RTAwXHU5MDUzXHU5NUY4XHVGRjBDXHU3QkExXHU1MjMwXHU4NDNEXHU3NkQ4XHVGRjA5XHVGRjFCXHJcbi8vICAgXHU1MTk5XHU2NzQzXHU5NjUwID0gXHU1MTQxXHU4QkI4XHU1NDExXHU4QkU1XHU0RjFBXHU4QkREXHU1M0QxXHU5MDAxXHU0RUZCXHU0RjU1XHU1MTg1XHU1QkI5XHVGRjA4XHU2Mjk1XHU5MDEyXHU1QzQyXHU1NTJGXHU0RTAwXHU1MUZBXHU1M0UzXHU2OEMwXHU2N0U1XHVGRjA5XHUzMDAyXHJcbi8vXHJcbi8vIFx1NEUwOVx1Njc2MVx1Nzg2Q1x1ODlDNFx1NTIxOVx1RkYxQVxyXG4vLyAgIDEuIFx1NEUzQlx1NEVCQVx1NzlDMVx1ODA0QVx1NjA1Mlx1NEUzQVx1OEJGQiArIFx1NTE5OVx1RkYwQ1x1NzUzMVx1NEVFM1x1NzgwMVx1NzdFRFx1OERFRlx1NEZERFx1OEJDMVx1RkYwQ1x1NEUwRFx1NTE5OVx1OEZEQiBhY2Nlc3MuanNvblx1RkYwOFx1OTY5MFx1NzlDMVx1OTc2Mlx1NjcwMFx1NUMwRlx1RkYwOVx1RkYxQlxyXG4vLyAgIDIuIFx1Njc0M1x1OTY1MFx1NEUwMFx1NUY4Qlx1NjdFNVx1NTE4NVx1NUI1OFx1NzBFRFx1ODg2OFx1RkYwQ1x1NkJDRlx1NkIyMVx1NzNCMFx1NjdFNVx1NUY1M1x1NEUwQlx1NTAzQ1x1RkYwQ1x1NEUwRFx1N0YxM1x1NUI1OFx1NTIyNFx1NUI5QVx1N0VEM1x1Njc5Q1x1RkYwOFx1NjRBNFx1OTUwMFx1N0FDQlx1NTM3M1x1NzUxRlx1NjU0OFx1RkYwOVx1RkYxQlxyXG4vLyAgIDMuIFx1NTNFQVx1NjcwOSBmYWxzZSBcdTIxOTIgdHJ1ZSAvIHRydWUgXHUyMTkyIGZhbHNlIFx1NjI0RFx1N0I5N1x1NTNEOFx1NjZGNFx1RkYwQ1x1OTFDRFx1NTkwRFx1NjM4OFx1NEU4OFx1NEUwRFx1OTFDRFx1NTE5OVx1NjU4N1x1NEVGNlx1MzAwMlxyXG5cclxuaW1wb3J0IHsgZXhpc3RzU3luYyB9IGZyb20gJ25vZGU6ZnMnXHJcbmltcG9ydCB7IGpvaW4gfSBmcm9tICdub2RlOnBhdGgnXHJcblxyXG5pbXBvcnQgdHlwZSB7IExvZ1NpbmsgfSBmcm9tICcuLi9jb3JlL2xvZ2dlci5qcydcclxuaW1wb3J0IHsgZGF0YURpciBhcyBsdW1hRGF0YURpciwgcmVhZEpzb24sIHdyaXRlSnNvbiB9IGZyb20gJy4uL2NvcmUvc3RvcmUuanMnXHJcblxyXG4vKiogXHU0RTAwXHU0RTJBXHU0RjFBXHU4QkREXHU3Njg0XHU2NzQzXHU5NjUwXHU4QkIwXHU1RjU1XHVGRjA4YWNjZXNzLmpzb24gXHU3Njg0XHU0RTAwXHU2ODNDXHVGRjA5XHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgQ2hhdFBlcm1zIHtcclxuICAvKiogXHU4QkZCXHU2NzQzXHU5NjUwXHVGRjFBXHU1MTQxXHU4QkI4XHU2M0E1XHU2NTM2XHUzMDAxXHU1QjU4XHU1MEE4XHUzMDAxXHU2RDg4XHU4RDM5XHU4QkU1XHU0RjFBXHU4QkREXHU3Njg0XHU2RDg4XHU2MDZGXHUzMDAyICovXHJcbiAgcmVhZDogYm9vbGVhblxyXG4gIC8qKiBcdTUxOTlcdTY3NDNcdTk2NTBcdUZGMUFcdTUxNDFcdThCQjhcdTU0MTFcdThCRTVcdTRGMUFcdThCRERcdTUzRDFcdTkwMDFcdTRFRkJcdTRGNTVcdTUxODVcdTVCQjlcdTMwMDIgKi9cclxuICB3cml0ZTogYm9vbGVhblxyXG4gIC8qKiBcdThCRkJcdTY3NDNcdTk2NTBcdTYzODhcdTRFODhcdTY1RjZcdTUyM0JcdUZGMDhtc1x1RkYwOVx1RkYwQ1x1NTM4Nlx1NTNGMlx1NTZERVx1ODg2NVx1NzY4NFx1OEQ3N1x1NzBCOVx1NTIyNFx1NUI5QVx1NzUyOFx1RkYxQlx1NEVDRVx1NjcyQVx1NjM4OFx1NEU4OFx1NEUzQSBudWxsXHUzMDAyICovXHJcbiAgcmVhZEdyYW50ZWRBdDogbnVtYmVyIHwgbnVsbFxyXG4gIC8qKiBcdTUxOTlcdTY3NDNcdTk2NTBcdTYzODhcdTRFODhcdTY1RjZcdTUyM0JcdUZGMDhtc1x1RkYwOVx1MzAwMiAqL1xyXG4gIHdyaXRlR3JhbnRlZEF0OiBudW1iZXIgfCBudWxsXHJcbiAgLyoqIFx1OEJGQlx1Njc0M1x1OTY1MFx1NjRBNFx1OTUwMFx1NjVGNlx1NTIzQlx1RkYwOG1zXHVGRjA5XHVGRjBDXHU3NTI4XHU2NzY1XHU4OUUzXHU5MUNBXHUzMDBDXHU4RkQ5XHU2QkI1XHU2NUY2XHU5NUY0XHU0RTNBXHU0RUMwXHU0RTQ4XHU2Q0ExXHU2NzA5XHU4QkU1XHU0RjFBXHU4QkREXHU3Njg0XHU2RDg4XHU2MDZGXHUzMDBEXHUzMDAyICovXHJcbiAgcmV2b2tlZFJlYWRBdDogbnVtYmVyIHwgbnVsbFxyXG4gIC8qKiBcdTUxOTlcdTY3NDNcdTk2NTBcdTY0QTRcdTk1MDBcdTY1RjZcdTUyM0JcdUZGMDhtc1x1RkYwOVx1MzAwMiAqL1xyXG4gIHJldm9rZWRXcml0ZUF0OiBudW1iZXIgfCBudWxsXHJcbn1cclxuXHJcbi8qKiBcdTY3NDNcdTk2NTBcdTUxRkFcdTUzRTNcdUZGMUFcdTRFOEJcdTRFRjZcdTUxNjVcdTUzRTNcdTRFMEVcdTYyOTVcdTkwMTJcdTVDNDJcdTUzRUFcdTc1MjhcdThGRDlcdTUxRTBcdTRFMkFcdTY1QjlcdTZDRDVcdUZGMENcdTRFMERcdTc4QjBcdTVCNThcdTUwQThcdTdFQzZcdTgyODJcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBBY2Nlc3NTdG9yZSB7XHJcbiAgLyoqIFx1OEJFNVx1NEYxQVx1OEJERFx1NzNCMFx1NTcyOFx1ODBGRFx1NEUwRFx1ODBGRFx1OEJGQlx1RkYwOFx1NEUzQlx1NEVCQVx1NzlDMVx1ODA0QVx1NjA1Mlx1NEUzQSB0cnVlXHVGRjA5XHUzMDAyICovXHJcbiAgY2FuUmVhZChjaGF0SWQ6IHN0cmluZyk6IGJvb2xlYW5cclxuICAvKiogXHU4QkU1XHU0RjFBXHU4QkREXHU3M0IwXHU1NzI4XHU4MEZEXHU0RTBEXHU4MEZEXHU1MTk5XHVGRjA4XHU0RTNCXHU0RUJBXHU3OUMxXHU4MDRBXHU2MDUyXHU0RTNBIHRydWVcdUZGMDlcdTMwMDIgKi9cclxuICBjYW5Xcml0ZShjaGF0SWQ6IHN0cmluZyk6IGJvb2xlYW5cclxuICAvKiogXHU2Mzg4XHU0RTg4XHU4QkZCXHU2NzQzXHU5NjUwXHVGRjFCXHU4RkQ0XHU1NkRFXHU2NjJGXHU1NDI2XHU3NzFGXHU3Njg0XHU1M0QxXHU3NTFGXHU0RTg2IGZhbHNlIFx1MjE5MiB0cnVlXHVGRjA4XHU1NkRFXHU4ODY1XHU5NjFGXHU1MjE3XHU5NzYwXHU1QjgzXHU4OUU2XHU1M0QxXHVGRjA5XHUzMDAyICovXHJcbiAgZ3JhbnRSZWFkKGNoYXRJZDogc3RyaW5nKTogeyBjaGFuZ2VkOiBib29sZWFuIH1cclxuICAvKiogXHU2NEE0XHU5NTAwXHU4QkZCXHU2NzQzXHU5NjUwXHVGRjA4XHU1REYyXHU1QjU4XHU2NTcwXHU2MzZFXHU0RkREXHU3NTU5XHVGRjBDXHU1M0VBXHU2NjJGXHU1MDVDXHU2QjYyXHU2M0E1XHU2NTM2XHU0RTBFXHU2RDg4XHU4RDM5XHVGRjA5XHUzMDAyICovXHJcbiAgcmV2b2tlUmVhZChjaGF0SWQ6IHN0cmluZyk6IHsgY2hhbmdlZDogYm9vbGVhbiB9XHJcbiAgLyoqIFx1NjM4OFx1NEU4OFx1NTE5OVx1Njc0M1x1OTY1MFx1MzAwMiAqL1xyXG4gIGdyYW50V3JpdGUoY2hhdElkOiBzdHJpbmcpOiB7IGNoYW5nZWQ6IGJvb2xlYW4gfVxyXG4gIC8qKiBcdTY0QTRcdTk1MDBcdTUxOTlcdTY3NDNcdTk2NTBcdUZGMDhcdTdBQ0JcdTUzNzNcdTc1MUZcdTY1NDhcdUZGMENcdTYyOTVcdTkwMTJcdTVDNDJcdTRFMEJcdTZCMjFcdTY4QzBcdTY3RTVcdTVDMzFcdTYyRDJcdUZGMDlcdTMwMDIgKi9cclxuICByZXZva2VXcml0ZShjaGF0SWQ6IHN0cmluZyk6IHsgY2hhbmdlZDogYm9vbGVhbiB9XHJcbiAgLyoqIFx1NTIxN1x1NTFGQVx1NjI0MFx1NjcwOVx1ODQzRFx1OEZDN1x1NzZEOFx1NzY4NFx1NEYxQVx1OEJERFx1Njc0M1x1OTY1MFx1RkYwOFx1NEUwRFx1NTQyQlx1NEUzQlx1NEVCQVx1NzlDMVx1ODA0QVx1RkYwOVx1RkYwQ1x1NjMwOSBjaGF0SWQgXHU2MzkyXHU1RThGXHUzMDAyICovXHJcbiAgbGlzdCgpOiBBcnJheTx7IGNoYXRJZDogc3RyaW5nIH0gJiBDaGF0UGVybXM+XHJcbiAgLyoqIFx1NEUzQlx1NEVCQVx1NzlDMVx1ODA0QVx1NzY4NFx1NEYxQVx1OEJERCBpZFx1RkYwOFx1NUY2Mlx1NTk4MiBwcml2YXRlOjEwMDAxXHVGRjA5XHVGRjFCXHU2Q0ExXHU5MTREXHU0RTNCXHU0RUJBXHU1M0Y3XHU2NUY2XHU0RTNBXHU3QTdBXHU0RTMyXHUzMDAyICovXHJcbiAgb3duZXJDaGF0SWQoKTogc3RyaW5nXHJcbn1cclxuXHJcbi8qKiBcdTUyMUJcdTVFRkFcdTY3NDNcdTk2NTBcdTg4NjhcdTYyNDBcdTk3MDBcdTc2ODRcdTRGOURcdThENTZcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBBY2Nlc3NPcHRpb25zIHtcclxuICAvKiogXHU2NTcwXHU2MzZFXHU3NkVFXHU1RjU1XHVGRjFCXHU0RTBEXHU0RjIwXHU1MjE5XHU3NTI4IHN0b3JlLnRzIFx1NzY4NCBkYXRhRGlyKClcdUZGMDhcdTUzRDcgTFVNQV9EQVRBX0RJUiBcdTVGNzFcdTU0Q0RcdUZGMDlcdTMwMDIgKi9cclxuICBkYXRhRGlyPzogc3RyaW5nXHJcbiAgLyoqIFx1NEUzQlx1NEVCQSBRUSBcdTUzRjdcdUZGMDhcdTY3NjVcdTgxRUFcdTkxNERcdTdGNkVcdUZGMDlcdUZGMUJcdTRFM0FcdTdBN0FcdTY1RjZcdTRFMERcdTUwNUFcdTMwMENcdTRFM0JcdTRFQkFcdTc5QzFcdTgwNEFcdTYwNTJcdThCRkJcdTUxOTlcdTMwMERcdTc3RURcdThERUZcdTMwMDJcclxuICAgKiAgXHU0RjIwXHU1MUZEXHU2NTcwXHU2NUY2XHU2QkNGXHU2QjIxXHU3M0IwXHU1M0Q2XHVGRjA4XHU5NzYyXHU2NzdGXHU2NTM5XHU1M0Y3XHU1NDBFXHU3QUNCXHU1MzczXHU3NTFGXHU2NTQ4XHVGRjBDXHU0RTBFIFBvbGljeSBcdTcwRURcdTc1MUZcdTY1NDhcdTUzRTNcdTVGODRcdTRFMDBcdTgxRjRcdUZGMDlcdTMwMDIgKi9cclxuICBvd25lclVpbjogc3RyaW5nIHwgKCgpID0+IHN0cmluZylcclxuICAvKiogXHU1M0Q2XHU1RjUzXHU1MjREXHU2NUY2XHU1MjNCXHVGRjBDXHU5RUQ4XHU4QkE0IERhdGUubm93XHVGRjFCXHU2RDRCXHU4QkQ1XHU2Q0U4XHU1MTY1XHU1MDQ3XHU2NUY2XHU5NDlGXHUzMDAyICovXHJcbiAgbm93PzogKCkgPT4gbnVtYmVyXHJcbiAgLyoqIFx1NjVFNVx1NUZEN1x1NTFGQVx1NTNFM1x1RkYxQmFjY2Vzcy5qc29uIFx1NTc0Rlx1NjM4OVx1NjVGNlx1NTcyOFx1OEZEOVx1OTFDQ1x1NTQ0QVx1OEI2Nlx1MzAwMiAqL1xyXG4gIGxvZz86IExvZ1NpbmtcclxufVxyXG5cclxuLyoqIFx1NjU4N1x1NEVGNlx1NTQwRFx1RkYxQVx1Njc0M1x1OTY1MFx1ODQzRFx1NTcyOFx1NjU3MFx1NjM2RVx1NzZFRVx1NUY1NVx1NEUwQlx1NzY4NCBhY2Nlc3MuanNvblx1MzAwMiAqL1xyXG5jb25zdCBBQ0NFU1NfRklMRSA9ICdhY2Nlc3MuanNvbidcclxuXHJcbi8qKiBcdTY1ODdcdTRFRjZcdTUxODVcdTVCQjlcdTVGNjJcdTcyQjZcdUZGMUFcdTUzRUFcdTY3MDkgY2hhdHMgXHU0RTAwXHU1QzQyXHVGRjBDaWQgXHU1RjYyXHU1OTgyICdncm91cDoxMjMnIC8gJ3ByaXZhdGU6Nzg5J1x1MzAwMiAqL1xyXG5pbnRlcmZhY2UgQWNjZXNzRmlsZSB7XHJcbiAgY2hhdHM6IFJlY29yZDxzdHJpbmcsIHVua25vd24+XHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTkwMjBcdTRFMDBcdTRFRkRcdTdBN0FcdTY3NDNcdTk2NTBcdUZGMUFcdThCRkJcdTUxOTlcdTkwRkRcdTUxNzNcdTMwMDFcdTU2REJcdTRFMkFcdTY1RjZcdTUyM0JcdTkwRkRcdTdBN0FcdTMwMDJcclxuICogQHJldHVybnMgXHU2NUIwXHU3Njg0XHU2NzQzXHU5NjUwXHU1QkY5XHU4QzYxXHVGRjA4XHU2QkNGXHU2QjIxXHU4QzAzXHU3NTI4XHU5MEZEXHU2NjJGXHU2NUIwXHU1QjlFXHU0RjhCXHVGRjBDXHU5MDdGXHU1MTREXHU1MTcxXHU0RUFCXHU1RjE1XHU3NTI4XHVGRjA5XHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiBlbXB0eVBlcm1zKCk6IENoYXRQZXJtcyB7XHJcbiAgcmV0dXJuIHtcclxuICAgIHJlYWQ6IGZhbHNlLFxyXG4gICAgd3JpdGU6IGZhbHNlLFxyXG4gICAgcmVhZEdyYW50ZWRBdDogbnVsbCxcclxuICAgIHdyaXRlR3JhbnRlZEF0OiBudWxsLFxyXG4gICAgcmV2b2tlZFJlYWRBdDogbnVsbCxcclxuICAgIHJldm9rZWRXcml0ZUF0OiBudWxsLFxyXG4gIH1cclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NjI4QVx1NjcyQVx1NzdFNVx1NTAzQ1x1NjUzNlx1N0E4NFx1NjIxMFx1NkJFQlx1NzlEMlx1NjVGNlx1OTVGNFx1NjIzM1x1RkYwOFx1NTNFQVx1OEJBNFx1NjcwOVx1OTY1MFx1NjU3MFx1NUI1N1x1RkYwQ1x1NTE3Nlx1NEY1OVx1NUY1MyBudWxsXHVGRjA5XHUzMDAyXHJcbiAqIEBwYXJhbSB2YWx1ZSBcdTY1ODdcdTRFRjZcdTkxQ0NcdThCRkJcdTUyMzBcdTc2ODRcdTUzOUZcdTU5Q0JcdTUwM0NcdTMwMDJcclxuICogQHJldHVybnMgXHU1M0VGXHU3NTI4XHU3Njg0XHU2NUY2XHU5NUY0XHU2MjMzXHU2MjE2IG51bGxcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIGFzVGltZSh2YWx1ZTogdW5rbm93bik6IG51bWJlciB8IG51bGwge1xyXG4gIHJldHVybiB0eXBlb2YgdmFsdWUgPT09ICdudW1iZXInICYmIE51bWJlci5pc0Zpbml0ZSh2YWx1ZSkgPyB2YWx1ZSA6IG51bGxcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NjI4QVx1NjU4N1x1NEVGNlx1OTFDQ1x1NzY4NFx1NEUwMFx1NjgzQ1x1NjUzNlx1N0E4NFx1NjIxMCBDaGF0UGVybXNcdUZGMENcdTVCNTdcdTZCQjVcdTdDN0JcdTU3OEJcdTRFMERcdTVCRjlcdTRFMDBcdTVGOEJcdTYzMDlcdTlFRDhcdThCQTRcdTUwM0NcdTMwMDJcclxuICogQHBhcmFtIHJhdyBhY2Nlc3MuanNvbiBcdTkxQ0NcdTUzNTVcdTRFMkFcdTRGMUFcdThCRERcdTc2ODRcdTUzOUZcdTU5Q0JcdTUwM0NcdTMwMDJcclxuICogQHJldHVybnMgXHU2NTM2XHU3QTg0XHU1NDBFXHU3Njg0XHU2NzQzXHU5NjUwXHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiBub3JtYWxpemVQZXJtcyhyYXc6IHVua25vd24pOiBDaGF0UGVybXMge1xyXG4gIGNvbnN0IHNyYyA9IChyYXcgJiYgdHlwZW9mIHJhdyA9PT0gJ29iamVjdCcgPyByYXcgOiB7fSkgYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj5cclxuICByZXR1cm4ge1xyXG4gICAgcmVhZDogc3JjLnJlYWQgPT09IHRydWUsXHJcbiAgICB3cml0ZTogc3JjLndyaXRlID09PSB0cnVlLFxyXG4gICAgcmVhZEdyYW50ZWRBdDogYXNUaW1lKHNyYy5yZWFkR3JhbnRlZEF0KSxcclxuICAgIHdyaXRlR3JhbnRlZEF0OiBhc1RpbWUoc3JjLndyaXRlR3JhbnRlZEF0KSxcclxuICAgIHJldm9rZWRSZWFkQXQ6IGFzVGltZShzcmMucmV2b2tlZFJlYWRBdCksXHJcbiAgICByZXZva2VkV3JpdGVBdDogYXNUaW1lKHNyYy5yZXZva2VkV3JpdGVBdCksXHJcbiAgfVxyXG59XHJcblxyXG4vKipcclxuICogXHU1MjFCXHU1RUZBXHU2NzQzXHU5NjUwXHU4ODY4XHVGRjFBXHU1NDJGXHU1MkE4XHU2NUY2XHU4RjdEXHU1MTY1IGFjY2Vzcy5qc29uIFx1NUVGQVx1NTE4NVx1NUI1OFx1NzBFRFx1ODg2OFx1RkYwQ1x1NEU0Qlx1NTQwRVx1NkJDRlx1NkIyMVx1NTNEOFx1NjZGNFx1NTIzN1x1NzBFRFx1ODg2OCArIFx1NTM5Rlx1NUI1MFx1ODQzRFx1NzZEOFx1MzAwMlxyXG4gKiBAcGFyYW0gb3B0aW9ucyBcdTg5QzEgQWNjZXNzT3B0aW9uc1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTY3NDNcdTk2NTBcdTUxRkFcdTUzRTNcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBjcmVhdGVBY2Nlc3NTdG9yZShvcHRpb25zOiBBY2Nlc3NPcHRpb25zKTogQWNjZXNzU3RvcmUge1xyXG4gIGNvbnN0IGZpbGUgPSBqb2luKG9wdGlvbnMuZGF0YURpciA/PyBsdW1hRGF0YURpcigpLCBBQ0NFU1NfRklMRSlcclxuICBjb25zdCBub3cgPSBvcHRpb25zLm5vdyA/PyBEYXRlLm5vd1xyXG4gIGNvbnN0IGxvZyA9IG9wdGlvbnMubG9nXHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NzNCMFx1NTNENlx1NEUzQlx1NEVCQVx1NzlDMVx1ODA0QVx1NzY4NFx1NEYxQVx1OEJERCBpZFx1RkYwOFx1OTE0RFx1N0Y2RVx1NjUzOVx1NTNGN1x1NTQwRVx1N0FDQlx1NTM3M1x1OERERlx1OTY4Rlx1RkYwQ1x1NEUwRFx1N0YxM1x1NUI1OFx1RkYwOVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NUY2Mlx1NTk4MiBwcml2YXRlOjEwMDAxXHVGRjFCXHU2Q0ExXHU5MTREXHU0RTNCXHU0RUJBXHU1M0Y3XHU2NUY2XHU0RTNBXHU3QTdBXHU0RTMyXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gY3VycmVudE93bmVySWQoKTogc3RyaW5nIHtcclxuICAgIGNvbnN0IHVpbiA9IHR5cGVvZiBvcHRpb25zLm93bmVyVWluID09PSAnZnVuY3Rpb24nID8gb3B0aW9ucy5vd25lclVpbigpIDogb3B0aW9ucy5vd25lclVpblxyXG4gICAgcmV0dXJuIHVpbiA/IGBwcml2YXRlOiR7dWlufWAgOiAnJ1xyXG4gIH1cclxuXHJcbiAgLyoqIFx1NTE4NVx1NUI1OFx1NzBFRFx1ODg2OFx1RkYxQVx1NEU4Qlx1NEVGNlx1NTE2NVx1NTNFM1x1NkJDRlx1Njc2MVx1NkQ4OFx1NjA2Rlx1OTBGRFx1ODk4MVx1NjdFNVx1RkYwQ1x1NjI0MFx1NEVFNVx1NTNFQVx1NjdFNVx1OEZEOVx1OTFDQ1x1MzAwMVx1NEUwRFx1NjdFNVx1NzhDMVx1NzZEOFx1MzAwMiAqL1xyXG4gIGNvbnN0IHRhYmxlID0gbmV3IE1hcDxzdHJpbmcsIENoYXRQZXJtcz4oKVxyXG5cclxuICAvKiogcmVhZEpzb24gXHU3Njg0IGZhbGxiYWNrIFx1NzUyOFx1NEUwMFx1NEUyQVx1NTZGQVx1NUI5QVx1NUJGOVx1OEM2MVx1RkYwQ1x1OTc2MFx1NUYxNVx1NzUyOFx1NzZGOFx1N0I0OVx1NTIyNFx1NjVBRFx1MzAwQ1x1NjU4N1x1NEVGNlx1NTcyOFx1NEY0Nlx1OEJGQlx1NEUwRFx1NTFGQVx1Njc2NVx1MzAwRFx1MzAwMiAqL1xyXG4gIGNvbnN0IGZhbGxiYWNrOiBBY2Nlc3NGaWxlID0geyBjaGF0czoge30gfVxyXG4gIGNvbnN0IHJhdyA9IHJlYWRKc29uPEFjY2Vzc0ZpbGU+KGZpbGUsIGZhbGxiYWNrKVxyXG4gIGlmIChyYXcgPT09IGZhbGxiYWNrICYmIGV4aXN0c1N5bmMoZmlsZSkpIHtcclxuICAgIGxvZz8ud2FybihgYWNjZXNzLmpzb24gXHU4QkZCXHU1M0Q2XHU1OTMxXHU4RDI1XHVGRjBDXHU1REYyXHU2MzA5XHUzMDBDXHU1MTY4XHU5MEU4XHU2NzJBXHU2Mzg4XHU2NzQzXHUzMDBEXHU1OTA0XHU3NDA2XHVGRjFBJHtmaWxlfWApXHJcbiAgfVxyXG4gIGNvbnN0IGNoYXRzID0gcmF3ICYmIHR5cGVvZiByYXcuY2hhdHMgPT09ICdvYmplY3QnICYmIHJhdy5jaGF0cyAhPT0gbnVsbCA/IHJhdy5jaGF0cyA6IHt9XHJcbiAgZm9yIChjb25zdCBbY2hhdElkLCB2YWx1ZV0gb2YgT2JqZWN0LmVudHJpZXMoY2hhdHMpKSB0YWJsZS5zZXQoY2hhdElkLCBub3JtYWxpemVQZXJtcyh2YWx1ZSkpXHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NTIyNFx1NjVBRFx1NjYyRlx1NEUwRFx1NjYyRlx1NEUzQlx1NEVCQVx1NzlDMVx1ODA0QVx1RkYwOFx1NjA1Mlx1OEJGQlx1NTE5OVx1MzAwMVx1NEUwRFx1NTNFRlx1NTE3M1x1NzY4NFx1OTBBM1x1NEUwMFx1NjgzQ1x1RkYwOVx1MzAwMlxyXG4gICAqIEBwYXJhbSBjaGF0SWQgXHU0RjFBXHU4QkREIGlkXHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NjJGXHU0RTNCXHU0RUJBXHU3OUMxXHU4MDRBXHU4RkQ0XHU1NkRFIHRydWVcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBpc093bmVyKGNoYXRJZDogc3RyaW5nKTogYm9vbGVhbiB7XHJcbiAgICBjb25zdCBvd25lcklkID0gY3VycmVudE93bmVySWQoKVxyXG4gICAgcmV0dXJuIG93bmVySWQgIT09ICcnICYmIGNoYXRJZCA9PT0gb3duZXJJZFxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU1M0Q2XHU0RTAwXHU2ODNDXHU2NzQzXHU5NjUwXHVGRjBDXHU2Q0ExXHU2NzA5XHU1QzMxXHU2MzA5XHU3QTdBXHU2NzQzXHU5NjUwXHU1RUZBXHU0RTAwXHU2ODNDXHVGRjA4XHU4QzAzXHU3NTI4XHU2NUI5XHU5NjhGXHU1NDBFXHU2NTM5XHU1QjU3XHU2QkI1XHVGRjA5XHUzMDAyXHJcbiAgICogQHBhcmFtIGNoYXRJZCBcdTRGMUFcdThCREQgaWRcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTcwRURcdTg4NjhcdTkxQ0NcdTc2ODRcdTY3NDNcdTk2NTBcdTVCRjlcdThDNjFcdUZGMDhcdTUzRUZcdTc2RjRcdTYzQTVcdTY1MzlcdUZGMDlcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBlbnN1cmUoY2hhdElkOiBzdHJpbmcpOiBDaGF0UGVybXMge1xyXG4gICAgY29uc3QgZXhpc3RpbmcgPSB0YWJsZS5nZXQoY2hhdElkKVxyXG4gICAgaWYgKGV4aXN0aW5nICE9PSB1bmRlZmluZWQpIHJldHVybiBleGlzdGluZ1xyXG4gICAgY29uc3QgZnJlc2ggPSBlbXB0eVBlcm1zKClcclxuICAgIHRhYmxlLnNldChjaGF0SWQsIGZyZXNoKVxyXG4gICAgcmV0dXJuIGZyZXNoXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTYyOEFcdTcwRURcdTg4NjhcdTY1NzRcdTRGNTNcdTUxOTlcdTYyMTAgYWNjZXNzLmpzb25cdUZGMDhcdTUzOUZcdTVCNTBcdTUxOTlcdUZGMUFcdTUxNDhcdTRFMzRcdTY1RjZcdTY1ODdcdTRFRjZcdTUxOERcdTY1MzlcdTU0MERcdUZGMDlcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBwZXJzaXN0KCk6IHZvaWQge1xyXG4gICAgY29uc3Qgb3V0OiBSZWNvcmQ8c3RyaW5nLCBDaGF0UGVybXM+ID0ge31cclxuICAgIGZvciAoY29uc3QgW2NoYXRJZCwgcGVybXNdIG9mIHRhYmxlKSBvdXRbY2hhdElkXSA9IHBlcm1zXHJcbiAgICB3cml0ZUpzb24oZmlsZSwgeyBjaGF0czogb3V0IH0pXHJcbiAgfVxyXG5cclxuICByZXR1cm4ge1xyXG4gICAgY2FuUmVhZChjaGF0SWQ6IHN0cmluZyk6IGJvb2xlYW4ge1xyXG4gICAgICBpZiAoaXNPd25lcihjaGF0SWQpKSByZXR1cm4gdHJ1ZVxyXG4gICAgICByZXR1cm4gdGFibGUuZ2V0KGNoYXRJZCk/LnJlYWQgPT09IHRydWVcclxuICAgIH0sXHJcblxyXG4gICAgY2FuV3JpdGUoY2hhdElkOiBzdHJpbmcpOiBib29sZWFuIHtcclxuICAgICAgaWYgKGlzT3duZXIoY2hhdElkKSkgcmV0dXJuIHRydWVcclxuICAgICAgcmV0dXJuIHRhYmxlLmdldChjaGF0SWQpPy53cml0ZSA9PT0gdHJ1ZVxyXG4gICAgfSxcclxuXHJcbiAgICBncmFudFJlYWQoY2hhdElkOiBzdHJpbmcpOiB7IGNoYW5nZWQ6IGJvb2xlYW4gfSB7XHJcbiAgICAgIGlmIChpc093bmVyKGNoYXRJZCkgfHwgdGFibGUuZ2V0KGNoYXRJZCk/LnJlYWQgPT09IHRydWUpIHJldHVybiB7IGNoYW5nZWQ6IGZhbHNlIH1cclxuICAgICAgY29uc3QgcGVybXMgPSBlbnN1cmUoY2hhdElkKVxyXG4gICAgICBwZXJtcy5yZWFkID0gdHJ1ZVxyXG4gICAgICBwZXJtcy5yZWFkR3JhbnRlZEF0ID0gbm93KClcclxuICAgICAgcGVybXMucmV2b2tlZFJlYWRBdCA9IG51bGxcclxuICAgICAgcGVyc2lzdCgpXHJcbiAgICAgIHJldHVybiB7IGNoYW5nZWQ6IHRydWUgfVxyXG4gICAgfSxcclxuXHJcbiAgICByZXZva2VSZWFkKGNoYXRJZDogc3RyaW5nKTogeyBjaGFuZ2VkOiBib29sZWFuIH0ge1xyXG4gICAgICBjb25zdCBwZXJtcyA9IHRhYmxlLmdldChjaGF0SWQpXHJcbiAgICAgIGlmIChpc093bmVyKGNoYXRJZCkgfHwgcGVybXM/LnJlYWQgIT09IHRydWUpIHJldHVybiB7IGNoYW5nZWQ6IGZhbHNlIH1cclxuICAgICAgcGVybXMucmVhZCA9IGZhbHNlXHJcbiAgICAgIHBlcm1zLnJldm9rZWRSZWFkQXQgPSBub3coKVxyXG4gICAgICBwZXJzaXN0KClcclxuICAgICAgcmV0dXJuIHsgY2hhbmdlZDogdHJ1ZSB9XHJcbiAgICB9LFxyXG5cclxuICAgIGdyYW50V3JpdGUoY2hhdElkOiBzdHJpbmcpOiB7IGNoYW5nZWQ6IGJvb2xlYW4gfSB7XHJcbiAgICAgIGlmIChpc093bmVyKGNoYXRJZCkgfHwgdGFibGUuZ2V0KGNoYXRJZCk/LndyaXRlID09PSB0cnVlKSByZXR1cm4geyBjaGFuZ2VkOiBmYWxzZSB9XHJcbiAgICAgIGNvbnN0IHBlcm1zID0gZW5zdXJlKGNoYXRJZClcclxuICAgICAgcGVybXMud3JpdGUgPSB0cnVlXHJcbiAgICAgIHBlcm1zLndyaXRlR3JhbnRlZEF0ID0gbm93KClcclxuICAgICAgcGVybXMucmV2b2tlZFdyaXRlQXQgPSBudWxsXHJcbiAgICAgIHBlcnNpc3QoKVxyXG4gICAgICByZXR1cm4geyBjaGFuZ2VkOiB0cnVlIH1cclxuICAgIH0sXHJcblxyXG4gICAgcmV2b2tlV3JpdGUoY2hhdElkOiBzdHJpbmcpOiB7IGNoYW5nZWQ6IGJvb2xlYW4gfSB7XHJcbiAgICAgIGNvbnN0IHBlcm1zID0gdGFibGUuZ2V0KGNoYXRJZClcclxuICAgICAgaWYgKGlzT3duZXIoY2hhdElkKSB8fCBwZXJtcz8ud3JpdGUgIT09IHRydWUpIHJldHVybiB7IGNoYW5nZWQ6IGZhbHNlIH1cclxuICAgICAgcGVybXMud3JpdGUgPSBmYWxzZVxyXG4gICAgICBwZXJtcy5yZXZva2VkV3JpdGVBdCA9IG5vdygpXHJcbiAgICAgIHBlcnNpc3QoKVxyXG4gICAgICByZXR1cm4geyBjaGFuZ2VkOiB0cnVlIH1cclxuICAgIH0sXHJcblxyXG4gICAgbGlzdCgpOiBBcnJheTx7IGNoYXRJZDogc3RyaW5nIH0gJiBDaGF0UGVybXM+IHtcclxuICAgICAgY29uc3Qgb3duZXJJZCA9IGN1cnJlbnRPd25lcklkKClcclxuICAgICAgcmV0dXJuIFsuLi50YWJsZS5lbnRyaWVzKCldXHJcbiAgICAgICAgLmZpbHRlcigoW2NoYXRJZF0pID0+IGNoYXRJZCAhPT0gb3duZXJJZClcclxuICAgICAgICAubWFwKChbY2hhdElkLCBwZXJtc10pID0+ICh7IGNoYXRJZCwgLi4ucGVybXMgfSkpXHJcbiAgICAgICAgLnNvcnQoKGEsIGIpID0+IChhLmNoYXRJZCA8IGIuY2hhdElkID8gLTEgOiBhLmNoYXRJZCA+IGIuY2hhdElkID8gMSA6IDApKVxyXG4gICAgfSxcclxuXHJcbiAgICBvd25lckNoYXRJZCgpOiBzdHJpbmcge1xyXG4gICAgICByZXR1cm4gY3VycmVudE93bmVySWQoKVxyXG4gICAgfSxcclxuICB9XHJcbn1cclxuIiwgIi8vIEx1bWEgXHUwMEI3IFx1NjU0Rlx1NjExRlx1NTJBOFx1NEY1Q1x1NzU1OVx1NzVENVx1RkYwOFx1NjcyQ1x1NUM0Mlx1NEUwRFx1NEY5RFx1OEQ1NiBEU0ggLyBPbmVCb3RcdUZGMDlcclxuLy9cclxuLy8gXHU1M0VBXHU4QkIwXHUzMDBDXHU1MjIwXHU0RTg2XHU0RUMwXHU0RTQ4XHU0RTFDXHU4OTdGXHUzMDBEXHU4RkQ5XHU3QzdCXHU0RTBEXHU1M0VGXHU2MDYyXHU1OTBEXHU3Njg0XHU1MkE4XHU0RjVDXHVGRjBDXHU4NDNEXHU1NzI4IDxkYXRhRGlyPi9hdWRpdC5qc29ubFx1RkYxQVxyXG4vLyAgIC0gXHU0RTAwXHU2QjIxXHU1MkE4XHU0RjVDXHU0RTAwXHU4ODRDIEpTT05cdUZGMENhcHBlbmQtb25seVx1RkYwQ1x1NEUwRFx1NTA1QVx1OEY2RVx1OEY2Q1x1RkYxQlxyXG4vLyAgIC0gXHU1MTk5XHU1MTY1XHU1MjREXHU3RURGXHU0RTAwXHU4RkM3IHJlZGFjdFx1RkYwQ1x1OTA3Rlx1NTE0RFx1NTJBOFx1NEY1Q1x1NjNDRlx1OEZGMFx1OTFDQ1x1NkRGN1x1OEZEQiB0b2tlbiAvIFx1NUJDNlx1NzgwMVx1RkYxQlxyXG4vLyAgIC0gXHU1MjREXHU3QUVGXHU0RThDXHU2QjIxXHU3ODZFXHU4QkE0XHU1M0VBXHU2NjJGXHU0RjUzXHU5QThDXHVGRjBDXHU1NDBFXHU3QUVGXHU3NTU5XHU3NUQ1XHU2NjJGXHU1RTk1XHU3RUJGXHVGRjFBXHU3NkY0XHU2M0E1XHU4QzAzIEFQSSBcdTRFNUZcdTRGMUFcdTc1NTlcdTRFMDBcdTY3NjFcdTMwMDJcclxuXHJcbmltcG9ydCB7IGFwcGVuZEZpbGVTeW5jLCBta2RpclN5bmMsIHJlYWRGaWxlU3luYyB9IGZyb20gJ25vZGU6ZnMnXHJcbmltcG9ydCB7IGpvaW4gfSBmcm9tICdub2RlOnBhdGgnXHJcblxyXG5pbXBvcnQgdHlwZSB7IExvZ1NpbmsgfSBmcm9tICcuLi9jb3JlL2xvZ2dlci5qcydcclxuaW1wb3J0IHsgcmVkYWN0IH0gZnJvbSAnLi4vY29yZS9yZWRhY3QuanMnXHJcblxyXG4vKiogXHU3NTU5XHU3NUQ1XHU3Njg0XHU1MkE4XHU0RjVDXHU3QzdCXHU1NzhCXHVGRjA4XHU1QzA2XHU2NzY1XHU2NzA5XHU2NUIwXHU3Njg0XHU0RTBEXHU1M0VGXHU2MDYyXHU1OTBEXHU1MkE4XHU0RjVDXHU1QzMxXHU1RjgwXHU4RkQ5XHU5MUNDXHU1MkEwXHVGRjA5XHUzMDAyICovXHJcbmV4cG9ydCB0eXBlIEF1ZGl0QWN0aW9uID0gJ2ZlZWQucmVtb3ZlJ1xyXG5cclxuLyoqIFx1NEUwMFx1Njc2MVx1NzU1OVx1NzVENVx1OEJCMFx1NUY1NVx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIEF1ZGl0RW50cnkge1xyXG4gIC8qKiBcdTUyQThcdTRGNUNcdTUzRDFcdTc1MUZcdTc2ODRcdTY1RjZcdTUyM0JcdUZGMDhtc1x1RkYwOVx1MzAwMiAqL1xyXG4gIGF0OiBudW1iZXJcclxuICAvKiogXHU1MkE4XHU0RjVDXHU3QzdCXHU1NzhCXHUzMDAyICovXHJcbiAgYWN0aW9uOiBBdWRpdEFjdGlvblxyXG4gIC8qKiBcdTZEODlcdTUzQ0FcdTc2ODRcdTRGMUFcdThCREQgaWRcdTMwMDIgKi9cclxuICBjaGF0SWQ6IHN0cmluZ1xyXG4gIC8qKiBcdTY3MkNcdTZCMjFcdTUyMjBcdTYzODlcdTc2ODRcdTZEODhcdTYwNkZcdTY3NjFcdTY1NzBcdTMwMDIgKi9cclxuICByZW1vdmVkOiBudW1iZXJcclxuICAvKiogXHU2RTM4XHU2ODA3XHU2NjJGXHU1NDI2XHU0RTAwXHU1RTc2XHU1MjIwXHU5NjY0XHUzMDAyICovXHJcbiAgY3Vyc29ycz86IGJvb2xlYW5cclxuICAvKiogXHU0RTAwXHU1RTc2XHU1MjIwXHU5NjY0XHU3Njg0XHU3RjNBXHU1M0UzXHU2NzYxXHU2NTcwXHUzMDAyICovXHJcbiAgZ2Fwcz86IG51bWJlclxyXG4gIC8qKiBcdTg5RTZcdTUzRDFcdTY3NjVcdTZFOTBcdUZGMUFhcGkgPSBcdTk3NjJcdTY3N0ZcdTYzQTVcdTUzRTNcdTc2RjRcdTYzQTVcdThDMDNcdTc1MjhcdTMwMDIgKi9cclxuICB2aWE/OiBzdHJpbmdcclxufVxyXG5cclxuLyoqIFx1NzU1OVx1NzVENVx1NTFGQVx1NTNFM1x1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIEF1ZGl0U3RvcmUge1xyXG4gIC8qKiBcdThGRkRcdTUyQTBcdTRFMDBcdTY3NjFcdTc1NTlcdTc1RDVcdTVFNzZcdTg0M0RcdTc2RDhcdUZGMDhcdTU5MzFcdThEMjVcdTUzRUFcdTU0NEFcdThCNjZcdUZGMENcdTRFMERcdTVGNzFcdTU0Q0RcdTRFM0JcdTZENDFcdTdBMEJcdUZGMDlcdTMwMDIgKi9cclxuICByZWNvcmQoZW50cnk6IE9taXQ8QXVkaXRFbnRyeSwgJ2F0Jz4pOiB2b2lkXHJcbiAgLyoqIFx1OEJGQlx1NjcwMFx1OEZEMSBsaW1pdCBcdTY3NjFcdUZGMDhcdTY1QjBcdTc2ODRcdTU3MjhcdTU0MEVcdUZGMDlcdUZGMENcdTRGOUJcdTZENEJcdThCRDVcdTRFMEVcdTYzOTJcdTk2OUNcdTMwMDIgKi9cclxuICBsaXN0KGxpbWl0PzogbnVtYmVyKTogQXVkaXRFbnRyeVtdXHJcbn1cclxuXHJcbi8qKiBcdTYyNTNcdTVGMDBcdTc1NTlcdTc1RDVcdTVCNThcdTUwQThcdTk3MDBcdTg5ODFcdTc2ODRcdTRGOURcdThENTZcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBBdWRpdE9wdGlvbnMge1xyXG4gIC8qKiBcdTYzRDJcdTRFRjZcdTY1NzBcdTYzNkVcdTY4MzlcdTc2RUVcdTVGNTVcdUZGMUJcdTY1ODdcdTRFRjZcdTg0M0RcdTU3MjggPGRhdGFEaXI+L2F1ZGl0Lmpzb25sXHUzMDAyICovXHJcbiAgZGF0YURpcjogc3RyaW5nXHJcbiAgLyoqIFx1NTNENlx1NUY1M1x1NTI0RFx1NjVGNlx1NTIzQlx1RkYwQ1x1OUVEOFx1OEJBNCBEYXRlLm5vd1x1RkYxQlx1NkQ0Qlx1OEJENVx1NkNFOFx1NTE2NVx1NTA0N1x1NjVGNlx1OTQ5Rlx1MzAwMiAqL1xyXG4gIG5vdz86ICgpID0+IG51bWJlclxyXG4gIC8qKiBcdTY1RTVcdTVGRDdcdTUxRkFcdTUzRTNcdUZGMUFcdTUxOTlcdTU5MzFcdThEMjVcdTY1RjZcdTU0NEFcdThCNjZcdTMwMDIgKi9cclxuICBsb2c/OiBMb2dTaW5rXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTYyNTNcdTVGMDBcdTc1NTlcdTc1RDVcdTVCNThcdTUwQThcdTMwMDJcclxuICogQHBhcmFtIG9wdGlvbnMgXHU4OUMxIEF1ZGl0T3B0aW9uc1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTc1NTlcdTc1RDVcdTUxRkFcdTUzRTNcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBjcmVhdGVBdWRpdChvcHRpb25zOiBBdWRpdE9wdGlvbnMpOiBBdWRpdFN0b3JlIHtcclxuICBjb25zdCBub3cgPSBvcHRpb25zLm5vdyA/PyBEYXRlLm5vd1xyXG4gIGNvbnN0IGxvZyA9IG9wdGlvbnMubG9nXHJcbiAgY29uc3QgZmlsZSA9IGpvaW4ob3B0aW9ucy5kYXRhRGlyLCAnYXVkaXQuanNvbmwnKVxyXG5cclxuICAvKipcclxuICAgKiBcdTYyOEFcdTRFMDBcdTY3NjFcdThCQjBcdTVGNTVcdTVFOEZcdTUyMTdcdTUzMTZcdTYyMTBcdTRFMDBcdTg4NENcdUZGMDhcdTUxNDhcdTgxMzFcdTY1NEZcdTUxOERcdTg0M0RcdTc2RDhcdUZGMDlcdTMwMDJcclxuICAgKiBAcGFyYW0gZW50cnkgXHU1QjhDXHU2NTc0XHU4QkIwXHU1RjU1XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU0RTAwXHU4ODRDIEpTT05cdUZGMDhcdTRFMERcdTU0MkJcdTYzNjJcdTg4NENcdUZGMDlcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiB0b0xpbmUoZW50cnk6IEF1ZGl0RW50cnkpOiBzdHJpbmcge1xyXG4gICAgcmV0dXJuIHJlZGFjdChKU09OLnN0cmluZ2lmeShlbnRyeSkpXHJcbiAgfVxyXG5cclxuICByZXR1cm4ge1xyXG4gICAgcmVjb3JkKGVudHJ5OiBPbWl0PEF1ZGl0RW50cnksICdhdCc+KTogdm9pZCB7XHJcbiAgICAgIHRyeSB7XHJcbiAgICAgICAgbWtkaXJTeW5jKG9wdGlvbnMuZGF0YURpciwgeyByZWN1cnNpdmU6IHRydWUgfSlcclxuICAgICAgICBhcHBlbmRGaWxlU3luYyhmaWxlLCBgJHt0b0xpbmUoeyAuLi5lbnRyeSwgYXQ6IG5vdygpIH0pfVxcbmAsICd1dGY4JylcclxuICAgICAgfSBjYXRjaCAoZXJyb3IpIHtcclxuICAgICAgICBsb2c/Lndhcm4oYFx1NzU1OVx1NzVENVx1NTE5OVx1NTE2NVx1NTkzMVx1OEQyNVx1RkYxQSR7ZXJyb3IgaW5zdGFuY2VvZiBFcnJvciA/IGVycm9yLm1lc3NhZ2UgOiBTdHJpbmcoZXJyb3IpfWApXHJcbiAgICAgIH1cclxuICAgIH0sXHJcblxyXG4gICAgbGlzdChsaW1pdD86IG51bWJlcik6IEF1ZGl0RW50cnlbXSB7XHJcbiAgICAgIGxldCB0ZXh0ID0gJydcclxuICAgICAgdHJ5IHtcclxuICAgICAgICB0ZXh0ID0gcmVhZEZpbGVTeW5jKGZpbGUsICd1dGY4JylcclxuICAgICAgfSBjYXRjaCB7XHJcbiAgICAgICAgcmV0dXJuIFtdXHJcbiAgICAgIH1cclxuICAgICAgY29uc3Qgb3V0OiBBdWRpdEVudHJ5W10gPSBbXVxyXG4gICAgICBmb3IgKGNvbnN0IGxpbmUgb2YgdGV4dC5zcGxpdCgnXFxuJykpIHtcclxuICAgICAgICBpZiAobGluZS50cmltKCkgPT09ICcnKSBjb250aW51ZVxyXG4gICAgICAgIHRyeSB7XHJcbiAgICAgICAgICBvdXQucHVzaChKU09OLnBhcnNlKGxpbmUpIGFzIEF1ZGl0RW50cnkpXHJcbiAgICAgICAgfSBjYXRjaCB7XHJcbiAgICAgICAgICAvLyBcdTUzNEFcdTg4NENcdTUxOTlcdTUxNjVcdTRFMERcdTk2M0JcdTU4NUVcdThCRkJcdTUzRDZcdUZGMENcdThERjNcdThGQzdcdTUzNzNcdTUzRUZcclxuICAgICAgICB9XHJcbiAgICAgIH1cclxuICAgICAgcmV0dXJuIGxpbWl0ICE9PSB1bmRlZmluZWQgJiYgb3V0Lmxlbmd0aCA+IGxpbWl0ID8gb3V0LnNsaWNlKC1saW1pdCkgOiBvdXRcclxuICAgIH0sXHJcbiAgfVxyXG59XHJcbiIsICIvLyBMdW1hIFx1MDBCNyBPbmVCb3QgXHU1Mzg2XHU1M0YyXHU2RDg4XHU2MDZGXHU1MkE4XHU0RjVDXHU0RTBFXHU1RjUyXHU0RTAwXHU1MzE2XHJcbi8vXHJcbi8vIFx1NjcyQ1x1NUM0Mlx1NTNFQVx1NTA1QVx1NEUyNFx1NEVGNlx1NEU4Qlx1RkYxQVx1OEMwM1x1NEUwMFx1NkIyMSBnZXRfZ3JvdXBfbXNnX2hpc3RvcnkgLyBnZXRfZnJpZW5kX21zZ19oaXN0b3J5XHVGRjBDXHU2MjhBXHU1MzlGXHU1OUNCXHU2RDg4XHU2MDZGXHU1RjUyXHU0RTAwXHU1MzE2XHU2MjEwIEZlZWRSZWNvcmRcdTMwMDJcclxuLy8gXHU0RTBEXHU1MDVBXHU5MUNEXHU4QkQ1XHUzMDAxXHU0RTBEXHU1MDVBXHU5NjUwXHU2RDQxXHUzMDAxXHU0RTBEXHU1MDVBXHU3QjU2XHU3NTY1XHUyMDE0XHUyMDE0XHU2MzkyXHU5NjFGXHU0RTBFXHU5ODg0XHU3Qjk3XHU1NzI4IGJhY2tmaWxsLnRzXHUzMDAyXHJcbi8vXHJcbi8vIFx1NUI5RVx1NjVGNlx1NEU4Qlx1NEVGNlx1NEUwRVx1NTZERVx1ODg2NVx1NTE3MVx1NzUyOCB0b0ZlZWRSZWNvcmRcdUZGMENcdTRGRERcdThCQzFcdTRFMjRcdThGQjlcdTUxOTlcdTUxRkFcdTY3NjVcdTc2ODRcdTVFNDJcdTdCNDlcdTk1MkVcdTUzRTNcdTVGODRcdTRFMDBcdTgxRjRcdUZGMDhcdTg5QzFcdTMwMEFRUVx1NkQ4OFx1NjA2Rlx1NjNBNVx1NjUzNlx1NEUwRVx1NUI1OFx1NTBBOFx1NjczQVx1NTIzNlx1MzAwQlx1MDBBNzMuM1x1RkYwOVx1MzAwMlxyXG4vLyBcdTdGRkJcdTk4NzVcdTUzQzJcdTY1NzBcdTc1MjggbWVzc2FnZV9zZXFcdUZGMDhcdThCQkVcdThCQTFcdTY1ODdcdTY4NjNcdTY4MDdcdTRFODZcdTMwMENcdTVGQzVcdTk4N0JcdTc3MUZcdTY3M0FcdTlBOENcdThCQzFcdTMwMERcdUZGMUJcdTdGNTFcdTUxNzNcdTRFMERcdTY1MkZcdTYzMDFcdTY1RjZcdTUzRUFcdTgwRkRcdTUzRDZcdTY3MDBcdThGRDEgTiBcdTY3NjFcdTk3NjAgbWlkIFx1NTQ3RFx1NEUyRFx1RkYwOVx1MzAwMlxyXG5cclxuaW1wb3J0IHR5cGUgeyBGZWVkUmVjb3JkIH0gZnJvbSAnLi90eXBlcy5qcydcclxuaW1wb3J0IHsgY2FsbEFjdGlvbiwgZXJyb3JEZXRhaWwsIGZhaWxUZXh0IH0gZnJvbSAnLi4vb25lYm90L2FjdGlvbi5qcydcclxuaW1wb3J0IHR5cGUgeyBPbmVCb3RFbmRwb2ludCB9IGZyb20gJy4uL29uZWJvdC90eXBlcy5qcydcclxuXHJcbi8qKiBcdTdGNTFcdTUxNzNcdThGRDRcdTU2REVcdTc2ODRcdTRFMDBcdTY3NjFcdTUzODZcdTUzRjJcdTZEODhcdTYwNkZcdUZGMUFPbmVCb3QgdjExIFx1NkQ4OFx1NjA2Rlx1NEU4Qlx1NEVGNlx1NTNCQlx1NjM4OVx1NjNBOFx1OTAwMVx1NTkxNlx1NThGM1x1NTQwRVx1NzY4NFx1NUY2Mlx1NzJCNlx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIEhpc3RvcnlNc2cge1xyXG4gIC8qKiBRUSBcdTZEODhcdTYwNkYgaWRcdUZGMENcdTVFNDJcdTdCNDlcdTRFM0JcdTk1MkVcdTk5OTZcdTkwMDlcdTMwMDIgKi9cclxuICBtZXNzYWdlX2lkPzogbnVtYmVyIHwgc3RyaW5nXHJcbiAgLyoqIFNub3dMdW1hIFx1NTNFNlx1N0VEOVx1NzY4NFx1NzcxRlx1NUI5RVx1NkQ4OFx1NjA2RiBpZFx1RkYwQ21lc3NhZ2VfaWQgXHU3RjNBXHU1OTMxXHU2NUY2XHU1MTVDXHU1RTk1XHUzMDAyICovXHJcbiAgcmVhbF9pZD86IG51bWJlciB8IHN0cmluZ1xyXG4gIC8qKiBPbmVCb3QgbWVzc2FnZV9zZXFcdUZGMENcdTdGRkJcdTk4NzVcdTk1MUFcdTcwQjlcdTMwMDIgKi9cclxuICBtZXNzYWdlX3NlcT86IG51bWJlciB8IHN0cmluZ1xyXG4gIC8qKiBcdTc5RDJcdTdFQTdcdTY1RjZcdTk1RjRcdTYyMzNcdUZGMDhcdTRFMkFcdTUyMkJcdTVCOUVcdTczQjBcdTdFRDlcdTZCRUJcdTc5RDJcdUZGMEN0b0ZlZWRSZWNvcmQgXHU0RjFBXHU1MjI0XHU2NUFEXHVGRjA5XHUzMDAyICovXHJcbiAgdGltZT86IG51bWJlclxyXG4gIC8qKiBncm91cCAvIHByaXZhdGVcdUZGMENcdTUzODZcdTUzRjJcdTYzQTVcdTUzRTNcdTkxQ0NcdTUzRUZcdTgwRkRcdTRFMERcdTdFRDlcdUZGMENcdTYzMDlcdThCRjdcdTZDNDJcdTc2ODRcdTRGMUFcdThCRERcdTdDN0JcdTU3OEJcdTg5ODZcdTc2RDZcdTMwMDIgKi9cclxuICBtZXNzYWdlX3R5cGU/OiBzdHJpbmdcclxuICAvKiogXHU1M0QxXHU5MDAxXHU4MDA1IFFRIFx1NTNGN1x1RkYwOHNlbmRlciBcdTkxQ0NcdTRFNUZcdTUzRUZcdTgwRkRcdTY3MDlcdUZGMDlcdTMwMDIgKi9cclxuICB1c2VyX2lkPzogbnVtYmVyIHwgc3RyaW5nXHJcbiAgLyoqIFx1N0ZBNFx1NTNGN1x1RkYwQ1x1NzlDMVx1ODA0QVx1NkNBMVx1NjcwOVx1MzAwMiAqL1xyXG4gIGdyb3VwX2lkPzogbnVtYmVyIHwgc3RyaW5nXHJcbiAgLyoqIFx1NkQ4OFx1NjA2Rlx1NkJCNVx1NjU3MFx1N0VDNFx1RkYwQ1x1NjIxNlx1NUI1N1x1N0IyNlx1NEUzMlx1NUY2Mlx1NUYwRlx1NzY4NCBDUSBcdTc4MDFcdTMwMDIgKi9cclxuICBtZXNzYWdlPzogdW5rbm93blxyXG4gIC8qKiBcdTUzOUZcdTU5Q0IgQ1EgXHU3ODAxXHU2NTg3XHU2NzJDXHVGRjBDbWVzc2FnZSBcdTdGM0FcdTU5MzFcdTY1RjZcdTUxNUNcdTVFOTVcdTMwMDIgKi9cclxuICByYXdfbWVzc2FnZT86IHN0cmluZ1xyXG4gIC8qKiBcdTUzRDFcdTkwMDFcdTgwMDVcdTRGRTFcdTYwNkZcdTMwMDIgKi9cclxuICBzZW5kZXI/OiB7XHJcbiAgICB1c2VyX2lkPzogbnVtYmVyIHwgc3RyaW5nXHJcbiAgICBuaWNrbmFtZT86IHN0cmluZ1xyXG4gICAgY2FyZD86IHN0cmluZ1xyXG4gICAgcm9sZT86IHN0cmluZ1xyXG4gIH1cclxufVxyXG5cclxuLyoqIFx1NjJDOVx1NTM4Nlx1NTNGMlx1NjVGNlx1NzY4NFx1NTNFRlx1OTAwOVx1NTNDMlx1NjU3MFx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIEhpc3RvcnlPcHRpb25zIHtcclxuICAvKiogXHU3RkZCXHU5ODc1XHU5NTFBXHU3MEI5XHVGRjFBXHU0RUNFXHU4RkQ5XHU0RTJBIHNlcSBcdTVGODBcdTU2REVcdTUzRDZcdUZGMUJcdTRFMERcdTRGMjAgPSBcdTUzRDZcdTY3MDBcdThGRDFcdTRFMDBcdTk4NzVcdTMwMDIgKi9cclxuICBzZXE/OiBudW1iZXJcclxuICAvKiogXHU1MzU1XHU5ODc1XHU2NzYxXHU2NTcwXHVGRjBDXHU5RUQ4XHU4QkE0IDUwXHUzMDAyICovXHJcbiAgY291bnQ/OiBudW1iZXJcclxuICAvKiogXHU4RDg1XHU2NUY2XHVGRjA4XHU2QkVCXHU3OUQyXHVGRjA5XHVGRjBDXHU5RUQ4XHU4QkE0IDggXHU3OUQyXHUzMDAyICovXHJcbiAgdGltZW91dE1zPzogbnVtYmVyXHJcbn1cclxuXHJcbi8qKiBcdTVGNTJcdTRFMDBcdTUzMTZcdTRFMDBcdTY3NjFcdTZEODhcdTYwNkZcdTY1RjZcdTc1MjhcdTUyMzBcdTc2ODRcdTU5MTZcdTkwRThcdTRGRTFcdTYwNkZcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBOb3JtYWxpemVPcHRpb25zIHtcclxuICAvKiogXHU2NzNBXHU1NjY4XHU0RUJBIFFRIFx1NTNGN1x1RkYxQVx1NzUyOFx1Njc2NVx1NTIyNFx1NUI5QSBhdEJvdFx1RkYwQ1x1NEU1Rlx1NzUyOFx1Njc2NVx1NTNCQlx1NjM4OVx1NUJGOVx1NjczQVx1NTY2OFx1NEVCQVx1ODFFQVx1NURGMVx1NzY4NCBAIFx1NjU4N1x1NjcyQ1x1MzAwMiAqL1xyXG4gIHNlbGZVaW4/OiBzdHJpbmdcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NjI4QVx1NjcyQVx1NzdFNVx1NTAzQ1x1NjUzNlx1N0E4NFx1NjIxMFx1NjcwOVx1OTY1MFx1NjU3MFx1NUI1N1x1RkYwQ1x1OTc1RVx1NjU3MFx1NUI1N1x1OEZENFx1NTZERSBudWxsXHUzMDAyXHJcbiAqIEBwYXJhbSB2YWx1ZSBcdTUzOUZcdTU5Q0JcdTUwM0NcdUZGMDhcdTUzRUZcdTgwRkRcdTY2MkZcdTY1NzBcdTVCNTdcdTVCNTdcdTdCMjZcdTRFMzJcdUZGMDlcdTMwMDJcclxuICogQHJldHVybnMgXHU2NTcwXHU1QjU3XHU2MjE2IG51bGxcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIG51bWJlck9yTnVsbCh2YWx1ZTogdW5rbm93bik6IG51bWJlciB8IG51bGwge1xyXG4gIGNvbnN0IHBhcnNlZCA9XHJcbiAgICB0eXBlb2YgdmFsdWUgPT09ICdudW1iZXInID8gdmFsdWUgOiB0eXBlb2YgdmFsdWUgPT09ICdzdHJpbmcnICYmIHZhbHVlLnRyaW0oKSAhPT0gJycgPyBOdW1iZXIodmFsdWUpIDogTnVtYmVyLk5hTlxyXG4gIHJldHVybiBOdW1iZXIuaXNGaW5pdGUocGFyc2VkKSA/IHBhcnNlZCA6IG51bGxcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NjI4QVx1NzlEMlx1N0VBNyAvIFx1NkJFQlx1NzlEMlx1N0VBN1x1NjVGNlx1OTVGNFx1NjIzM1x1N0VERlx1NEUwMFx1NjIxMFx1NkJFQlx1NzlEMlx1RkYxQlx1N0YzQVx1NjVGNlx1OTVGNFx1OEZENFx1NTZERSAwXHVGRjA4XHU4QzAzXHU3NTI4XHU2NUI5XHU2MzA5XHUzMDBDXHU2NzJBXHU3N0U1XHU2NUY2XHU5NUY0XHUzMDBEXHU1OTA0XHU3NDA2XHVGRjA5XHUzMDAyXHJcbiAqIEBwYXJhbSB0aW1lIFx1N0Y1MVx1NTE3M1x1N0VEOVx1NzY4NCB0aW1lIFx1NUI1N1x1NkJCNVx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTZCRUJcdTc5RDJcdTY1RjZcdTk1RjRcdTYyMzNcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIHRvTWlsbGlzKHRpbWU6IHVua25vd24pOiBudW1iZXIge1xyXG4gIGNvbnN0IHZhbHVlID0gbnVtYmVyT3JOdWxsKHRpbWUpXHJcbiAgaWYgKHZhbHVlID09PSBudWxsIHx8IHZhbHVlIDw9IDApIHJldHVybiAwXHJcbiAgcmV0dXJuIE1hdGgucm91bmQodmFsdWUgPiAxZTEyID8gdmFsdWUgOiB2YWx1ZSAqIDEwMDApXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTYyOEFcdTZEODhcdTYwNkZcdTZCQjVcdTVGNTJcdTRFMDBcdTUzMTZcdTYyMTBcdTdFQUZcdTY1ODdcdTVCNTdcdTMwMDFcdTZCQjVcdTdDN0JcdTU3OEJcdTMwMDFAXHU2NzNBXHU1NjY4XHU0RUJBXHUzMDAxXHU1NkRFXHU1OTBEXHU3NkVFXHU2ODA3XHUzMDAyXHJcbiAqIFx1NUI1N1x1N0IyNlx1NEUzMlx1NUY2Mlx1NUYwRlx1NzY4NCBDUSBcdTc4MDFcdTUzRUFcdTUzRDZcdTUzQkJcdTYzODkgQ1EgXHU2ODA3XHU4QkIwXHU1NDBFXHU3Njg0XHU3RUFGXHU2NTg3XHU1QjU3XHVGRjA4XHU0RTBFXHU1M0MyXHU4MDAzXHU5ODc5XHU3NkVFIGluYm91bmQuanMgXHU1NDBDXHU1M0UzXHU1Rjg0XHVGRjA5XHUzMDAyXHJcbiAqIEBwYXJhbSByYXcgXHU2RDg4XHU2MDZGXHU2QkI1XHU2NTcwXHU3RUM0XHU2MjE2XHU1MzlGXHU1OUNCXHU1QjU3XHU3QjI2XHU0RTMyXHUzMDAyXHJcbiAqIEBwYXJhbSBzZWxmVWluIFx1NjczQVx1NTY2OFx1NEVCQSBRUSBcdTUzRjdcdUZGMDhcdTdBN0FcdTRFMzJcdTg4NjhcdTc5M0FcdTRFMERcdTc3RTVcdTkwNTNcdUZGMENcdTZCNjRcdTY1RjZcdTRFRkJcdTRGNTUgQCBcdTkwRkRcdTYzMDlcdTMwMENAXHU2N0QwXHU0RUJBXHUzMDBEXHU4QkIwXHU1RjU1XHVGRjA5XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NUY1Mlx1NEUwMFx1NTMxNlx1N0VEM1x1Njc5Q1x1MzAwMlxyXG4gKi9cclxuZnVuY3Rpb24gbm9ybWFsaXplTWVzc2FnZShcclxuICByYXc6IHVua25vd24sXHJcbiAgc2VsZlVpbjogc3RyaW5nLFxyXG4pOiB7IHRleHQ6IHN0cmluZzsgc2Vnczogc3RyaW5nW107IGF0Qm90OiBib29sZWFuOyByZXBseVRvOiBzdHJpbmcgfCBudWxsIH0ge1xyXG4gIGNvbnN0IHNlZ3M6IHN0cmluZ1tdID0gW11cclxuICBjb25zdCB0ZXh0czogc3RyaW5nW10gPSBbXVxyXG4gIGxldCBhdEJvdCA9IGZhbHNlXHJcbiAgbGV0IHJlcGx5VG86IHN0cmluZyB8IG51bGwgPSBudWxsXHJcblxyXG4gIGNvbnN0IHNlZ21lbnRzOiB1bmtub3duW10gPSBBcnJheS5pc0FycmF5KHJhdylcclxuICAgID8gcmF3XHJcbiAgICA6IHR5cGVvZiByYXcgPT09ICdzdHJpbmcnXHJcbiAgICAgID8gW3sgdHlwZTogJ3RleHQnLCBkYXRhOiB7IHRleHQ6IHJhdy5yZXBsYWNlKC9cXFtDUTpbXlxcXV0qXFxdL2csICcnKSB9IH1dXHJcbiAgICAgIDogW11cclxuXHJcbiAgZm9yIChjb25zdCBpdGVtIG9mIHNlZ21lbnRzKSB7XHJcbiAgICBpZiAoIWl0ZW0gfHwgdHlwZW9mIGl0ZW0gIT09ICdvYmplY3QnKSBjb250aW51ZVxyXG4gICAgY29uc3Qgc2VnID0gaXRlbSBhcyB7IHR5cGU/OiB1bmtub3duOyBkYXRhPzogdW5rbm93biB9XHJcbiAgICBjb25zdCB0eXBlID0gdHlwZW9mIHNlZy50eXBlID09PSAnc3RyaW5nJyA/IHNlZy50eXBlIDogJydcclxuICAgIGNvbnN0IGRhdGEgPSAoc2VnLmRhdGEgJiYgdHlwZW9mIHNlZy5kYXRhID09PSAnb2JqZWN0JyA/IHNlZy5kYXRhIDoge30pIGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+XHJcbiAgICBpZiAodHlwZSkgc2Vncy5wdXNoKHR5cGUpXHJcbiAgICBzd2l0Y2ggKHR5cGUpIHtcclxuICAgICAgY2FzZSAndGV4dCc6XHJcbiAgICAgICAgdGV4dHMucHVzaChTdHJpbmcoZGF0YS50ZXh0ID8/ICcnKSlcclxuICAgICAgICBicmVha1xyXG4gICAgICBjYXNlICdhdCc6IHtcclxuICAgICAgICBjb25zdCBxcSA9IFN0cmluZyhkYXRhLnFxID8/ICcnKVxyXG4gICAgICAgIGlmIChzZWxmVWluICE9PSAnJyAmJiBxcSA9PT0gc2VsZlVpbikgYXRCb3QgPSB0cnVlXHJcbiAgICAgICAgZWxzZSB0ZXh0cy5wdXNoKGBAJHtTdHJpbmcoZGF0YS5uYW1lID8/IHFxKX0gYClcclxuICAgICAgICBicmVha1xyXG4gICAgICB9XHJcbiAgICAgIGNhc2UgJ3JlcGx5JzpcclxuICAgICAgICByZXBseVRvID0gU3RyaW5nKGRhdGEuaWQgPz8gJycpIHx8IG51bGxcclxuICAgICAgICBicmVha1xyXG4gICAgICBjYXNlICdmYWNlJzpcclxuICAgICAgICB0ZXh0cy5wdXNoKCdbXHU4ODY4XHU2MEM1XScpXHJcbiAgICAgICAgYnJlYWtcclxuICAgICAgY2FzZSAnbWZhY2UnOlxyXG4gICAgICAgIHRleHRzLnB1c2goJ1tcdTg4NjhcdTYwQzVcdTUzMDVdJylcclxuICAgICAgICBicmVha1xyXG4gICAgICBjYXNlICdpbWFnZSc6XHJcbiAgICAgICAgdGV4dHMucHVzaCgnW1x1NTZGRVx1NzI0N10nKVxyXG4gICAgICAgIGJyZWFrXHJcbiAgICAgIGNhc2UgJ3JlY29yZCc6XHJcbiAgICAgICAgdGV4dHMucHVzaCgnW1x1OEJFRFx1OTdGM10nKVxyXG4gICAgICAgIGJyZWFrXHJcbiAgICAgIGNhc2UgJ3ZpZGVvJzpcclxuICAgICAgICB0ZXh0cy5wdXNoKCdbXHU4OUM2XHU5ODkxXScpXHJcbiAgICAgICAgYnJlYWtcclxuICAgICAgY2FzZSAnZmlsZSc6XHJcbiAgICAgICAgdGV4dHMucHVzaChgW1x1NjU4N1x1NEVGNiAke1N0cmluZyhkYXRhLm5hbWUgPz8gZGF0YS5maWxlID8/ICcnKX1dYClcclxuICAgICAgICBicmVha1xyXG4gICAgICBjYXNlICdqc29uJzpcclxuICAgICAgY2FzZSAneG1sJzpcclxuICAgICAgICB0ZXh0cy5wdXNoKCdbXHU1MzYxXHU3MjQ3XHU2RDg4XHU2MDZGXScpXHJcbiAgICAgICAgYnJlYWtcclxuICAgICAgY2FzZSAncG9rZSc6XHJcbiAgICAgICAgdGV4dHMucHVzaCgnW1x1NjIzM1x1NEUwMFx1NjIzM10nKVxyXG4gICAgICAgIGJyZWFrXHJcbiAgICAgIGNhc2UgJ2ZvcndhcmQnOlxyXG4gICAgICAgIHRleHRzLnB1c2goJ1tcdTU0MDhcdTVFNzZcdThGNkNcdTUzRDFdJylcclxuICAgICAgICBicmVha1xyXG4gICAgICBkZWZhdWx0OlxyXG4gICAgICAgIGJyZWFrXHJcbiAgICB9XHJcbiAgfVxyXG5cclxuICAvLyBAIFx1NkJCNVx1ODFFQVx1NUUyNlx1NUMzRVx1OTY4Rlx1N0E3QVx1NjgzQ1x1RkYwQ1x1NzI0N1x1NkJCNVx1OTk5Nlx1NUMzRVx1NTNDOFx1NUUzOFx1NjcwOVx1N0E3QVx1NjgzQ1x1RkYxQVx1NTQwOFx1NUU3Nlx1NTQwRVx1NjI4QVx1OEZERVx1N0VFRFx1N0E3QVx1NjgzQ1x1NjUzNlx1NjIxMFx1NEUwMFx1NEUyQVx1RkYwQ1x1OTA3Rlx1NTE0RFx1MzAwQ0BcdTY3NEVcdTU2REIgIFx1NEUwMFx1OEQ3N1x1MzAwRFxyXG4gIGNvbnN0IHRleHQgPSB0ZXh0c1xyXG4gICAgLmpvaW4oJycpXHJcbiAgICAucmVwbGFjZSgvWyBcXHRdezIsfS9nLCAnICcpXHJcbiAgICAucmVwbGFjZSgvXFxzK1xcbi9nLCAnXFxuJylcclxuICAgIC50cmltKClcclxuICByZXR1cm4geyB0ZXh0LCBzZWdzLCBhdEJvdCwgcmVwbHlUbyB9XHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTYyOEEgT25lQm90IFx1NTM5Rlx1NTlDQlx1NkQ4OFx1NjA2Rlx1NUY1Mlx1NEUwMFx1NTMxNlx1NjIxMCBmZWVkIFx1OEJCMFx1NUY1NVx1MzAwMlxyXG4gKiBcdTVCOUVcdTY1RjZcdTRFOEJcdTRFRjZcdTRFMEVcdTUzODZcdTUzRjJcdTU2REVcdTg4NjVcdTkwRkRcdThENzBcdThGRDlcdTRFMDBcdTRFRkRcdUZGMENcdTRGRERcdThCQzFcdTVFNDJcdTdCNDlcdTk1MkVcdUZGMDhtaWQgLyBzZXEgLyBcdTUxODVcdTVCQjlcdTU0QzhcdTVFMENcdUZGMDlcdTUzRTNcdTVGODRcdTRFMDBcdTgxRjRcdTMwMDJcclxuICogQHBhcmFtIG1zZyBcdTUzOUZcdTU5Q0JcdTZEODhcdTYwNkZcdTMwMDJcclxuICogQHBhcmFtIGNoYXRJZCBcdTRGMUFcdThCREQgaWRcdUZGMDgnZ3JvdXA6MTIzJyB8ICdwcml2YXRlOjc4OSdcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIGJmIFx1NTZERVx1ODg2NVx1NTM5Rlx1NTZFMFx1RkYxQlx1NUI5RVx1NjVGNlx1NkQ4OFx1NjA2Rlx1NEYyMCBudWxsXHUzMDAyXHJcbiAqIEBwYXJhbSBvcHRpb25zLnNlbGZVaW4gXHU2NzNBXHU1NjY4XHU0RUJBIFFRIFx1NTNGN1x1RkYwQ1x1NzUyOFx1Njc2NVx1NTIyNFx1NUI5QSBhdEJvdFx1MzAwMlxyXG4gKiBAcmV0dXJucyBmZWVkIFx1OEJCMFx1NUY1NVx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIHRvRmVlZFJlY29yZChcclxuICBtc2c6IEhpc3RvcnlNc2csXHJcbiAgY2hhdElkOiBzdHJpbmcsXHJcbiAgYmY6IEZlZWRSZWNvcmRbJ2JmJ10sXHJcbiAgb3B0aW9uczogTm9ybWFsaXplT3B0aW9ucyA9IHt9LFxyXG4pOiBGZWVkUmVjb3JkIHtcclxuICBjb25zdCBzZW5kZXIgPSBtc2cuc2VuZGVyID8/IHt9XHJcbiAgY29uc3QgdWlkID0gU3RyaW5nKHNlbmRlci51c2VyX2lkID8/IG1zZy51c2VyX2lkID8/ICcnKVxyXG4gIGNvbnN0IG1lc3NhZ2VJZCA9IG1zZy5tZXNzYWdlX2lkID8/IG1zZy5yZWFsX2lkXHJcbiAgY29uc3Qgbm9ybWFsaXplZCA9IG5vcm1hbGl6ZU1lc3NhZ2UobXNnLm1lc3NhZ2UgPz8gbXNnLnJhd19tZXNzYWdlLCBvcHRpb25zLnNlbGZVaW4gPz8gJycpXHJcblxyXG4gIHJldHVybiB7XHJcbiAgICB2OiAxLFxyXG4gICAgY2hhdElkLFxyXG4gICAga2luZDogY2hhdElkLnN0YXJ0c1dpdGgoJ2dyb3VwOicpID8gJ2dyb3VwJyA6ICdwcml2YXRlJyxcclxuICAgIG1pZDogbWVzc2FnZUlkID09PSB1bmRlZmluZWQgfHwgbWVzc2FnZUlkID09PSBudWxsIHx8IG1lc3NhZ2VJZCA9PT0gJycgPyBudWxsIDogU3RyaW5nKG1lc3NhZ2VJZCksXHJcbiAgICBzZXE6IG51bWJlck9yTnVsbChtc2cubWVzc2FnZV9zZXEpLFxyXG4gICAgYXQ6IHRvTWlsbGlzKG1zZy50aW1lKSxcclxuICAgIHVpZCxcclxuICAgIG5pY2s6IFN0cmluZyhzZW5kZXIuY2FyZCB8fCBzZW5kZXIubmlja25hbWUgfHwgdWlkKSxcclxuICAgIHJvbGU6IFN0cmluZyhzZW5kZXIucm9sZSA/PyAnJyksXHJcbiAgICB0ZXh0OiBub3JtYWxpemVkLnRleHQsXHJcbiAgICBzZWdzOiBub3JtYWxpemVkLnNlZ3MsXHJcbiAgICBhdEJvdDogbm9ybWFsaXplZC5hdEJvdCxcclxuICAgIHJlcGx5VG86IG5vcm1hbGl6ZWQucmVwbHlUbyxcclxuICAgIHJlY2FsbGVkOiBmYWxzZSxcclxuICAgIHNyYzogYmYgPT09IG51bGwgPyAnbGl2ZScgOiAnYmFja2ZpbGwnLFxyXG4gICAgYmYsXHJcbiAgfVxyXG59XHJcblxyXG4vKipcclxuICogXHU0RUNFXHU3RjUxXHU1MTczXHU1NENEXHU1RTk0XHU5MUNDXHU1M0Q2XHU1MUZBXHU2RDg4XHU2MDZGXHU2NTcwXHU3RUM0XHVGRjA4XHU1MTdDXHU1QkI5IGRhdGEubWVzc2FnZXMgXHU0RTBFXHU5ODc2XHU1QzQyIG1lc3NhZ2VzIFx1NEUyNFx1NzlDRFx1NTMwNVx1NkNENVx1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0ganNvbiBcdTdGNTFcdTUxNzNcdTU0Q0RcdTVFOTRcdTMwMDJcclxuICogQHJldHVybnMgXHU2RDg4XHU2MDZGXHU2NTcwXHU3RUM0XHVGRjA4XHU5NzVFXHU1QkY5XHU4QzYxXHU2NzYxXHU3NkVFXHU3NkY0XHU2M0E1XHU0RTIyXHU1RjAzXHVGRjA5XHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiBtZXNzYWdlc09mKGpzb246IFJlY29yZDxzdHJpbmcsIHVua25vd24+KTogSGlzdG9yeU1zZ1tdIHtcclxuICBjb25zdCBkYXRhID0ganNvbi5kYXRhICYmIHR5cGVvZiBqc29uLmRhdGEgPT09ICdvYmplY3QnID8gKGpzb24uZGF0YSBhcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPikgOiB7fVxyXG4gIGNvbnN0IGxpc3QgPSBkYXRhLm1lc3NhZ2VzID8/IGpzb24ubWVzc2FnZXNcclxuICByZXR1cm4gQXJyYXkuaXNBcnJheShsaXN0KSA/IGxpc3QuZmlsdGVyKChpdGVtKTogaXRlbSBpcyBIaXN0b3J5TXNnID0+IEJvb2xlYW4oaXRlbSkgJiYgdHlwZW9mIGl0ZW0gPT09ICdvYmplY3QnKSA6IFtdXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTYyQzlcdTRFMDBcdTk4NzVcdTUzODZcdTUzRjJcdTZEODhcdTYwNkZcdUZGMDhcdTdGQTQgLyBcdTc5QzFcdTgwNEFcdTUxNzFcdTc1MjhcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIGVuZHBvaW50IFx1N0Y1MVx1NTE3M1x1NTczMFx1NTc0MFx1MzAwMlxyXG4gKiBAcGFyYW0gYWN0aW9uIFx1NTJBOFx1NEY1Q1x1NTQwRFx1MzAwMlxyXG4gKiBAcGFyYW0gaWRGaWVsZCBcdTRGMUFcdThCREQgaWQgXHU3Njg0XHU1QjU3XHU2QkI1XHU1NDBEXHVGRjA4Z3JvdXBfaWQgLyB1c2VyX2lkXHVGRjA5XHUzMDAyXHJcbiAqIEBwYXJhbSBpZCBcdTRGMUFcdThCRERcdTUzRjdcdTMwMDJcclxuICogQHBhcmFtIG9wdHMgXHU3RkZCXHU5ODc1XHU0RTBFXHU4RDg1XHU2NUY2XHU1M0MyXHU2NTcwXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NTM5Rlx1NTlDQlx1NkQ4OFx1NjA2Rlx1NjU3MFx1N0VDNFx1RkYxQlx1NTkzMVx1OEQyNVx1NjI5Qlx1OTUxOVx1RkYwOFx1OTUxOVx1OEJFRlx1NEZFMVx1NjA2Rlx1NTQyQlx1NTM5Rlx1NTZFMFx1RkYwOVx1RkYwQ1x1NEUwRFx1OTFDRFx1OEJENVx1MzAwMlxyXG4gKi9cclxuYXN5bmMgZnVuY3Rpb24gZmV0Y2hIaXN0b3J5KFxyXG4gIGVuZHBvaW50OiBPbmVCb3RFbmRwb2ludCxcclxuICBhY3Rpb246IHN0cmluZyxcclxuICBpZEZpZWxkOiAnZ3JvdXBfaWQnIHwgJ3VzZXJfaWQnLFxyXG4gIGlkOiBzdHJpbmcsXHJcbiAgb3B0czogSGlzdG9yeU9wdGlvbnMsXHJcbik6IFByb21pc2U8SGlzdG9yeU1zZ1tdPiB7XHJcbiAgaWYgKCFlbmRwb2ludC5odHRwVXJsKSB0aHJvdyBuZXcgRXJyb3IoJ1x1NkNBMVx1NjcwOSBPbmVCb3QgSFRUUCBcdTU3MzBcdTU3NDBcdUZGMUFcdThCRjdcdTUxNDhcdTU3MjggU25vd0x1bWEgXHU2M0E3XHU1MjM2XHU1M0YwXHU5MUNDXHU1RjAwXHU0RTAwXHU0RTJBIEhUVFAgXHU2NzBEXHU1MkExJylcclxuICBjb25zdCBudW1lcmljID0gTnVtYmVyKFN0cmluZyhpZCB8fCAnJykudHJpbSgpKVxyXG4gIGlmICghTnVtYmVyLmlzSW50ZWdlcihudW1lcmljKSB8fCBudW1lcmljIDw9IDApIHRocm93IG5ldyBFcnJvcihgJHtpZEZpZWxkfSBcdTRFMERcdTU0MDhcdTZDRDVcdUZGMUEke2lkfWApXHJcblxyXG4gIGNvbnN0IHBheWxvYWQ6IFJlY29yZDxzdHJpbmcsIHVua25vd24+ID0geyBbaWRGaWVsZF06IG51bWVyaWMsIGNvdW50OiBvcHRzLmNvdW50ID8/IDUwIH1cclxuICBpZiAob3B0cy5zZXEgIT09IHVuZGVmaW5lZCkgcGF5bG9hZC5tZXNzYWdlX3NlcSA9IG9wdHMuc2VxXHJcblxyXG4gIGxldCBqc29uOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPlxyXG4gIHRyeSB7XHJcbiAgICBqc29uID0gYXdhaXQgY2FsbEFjdGlvbihlbmRwb2ludCwgYWN0aW9uLCBwYXlsb2FkLCBvcHRzLnRpbWVvdXRNcyA/PyA4MDAwKVxyXG4gIH0gY2F0Y2ggKGVycm9yKSB7XHJcbiAgICB0aHJvdyBuZXcgRXJyb3IoYCR7YWN0aW9ufSBcdThCRjdcdTZDNDJcdTU5MzFcdThEMjVcdUZGMUEke2Vycm9yRGV0YWlsKGVycm9yKX1gKVxyXG4gIH1cclxuICBpZiAoIShqc29uLnN0YXR1cyA9PT0gJ29rJyB8fCBqc29uLnJldGNvZGUgPT09IDApKSB0aHJvdyBuZXcgRXJyb3IoYCR7YWN0aW9ufSBcdTU5MzFcdThEMjVcdUZGMUEke2ZhaWxUZXh0KGpzb24pfWApXHJcbiAgcmV0dXJuIG1lc3NhZ2VzT2YoanNvbilcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NjJDOVx1N0ZBNFx1ODA0QVx1NTM4Nlx1NTNGMlx1MzAwMlxyXG4gKiBAcGFyYW0gZW5kcG9pbnQgXHU3RjUxXHU1MTczXHU1NzMwXHU1NzQwXHUzMDAyXHJcbiAqIEBwYXJhbSBncm91cElkIFx1N0ZBNFx1NTNGN1x1MzAwMlxyXG4gKiBAcGFyYW0gb3B0cyBcdTdGRkJcdTk4NzVcdTRFMEVcdThEODVcdTY1RjZcdTUzQzJcdTY1NzBcdTMwMDJcclxuICogQHJldHVybnMgXHU1MzlGXHU1OUNCXHU2RDg4XHU2MDZGXHU2NTcwXHU3RUM0XHVGRjA4XHU3RjUxXHU1MTczXHU3RUQ5XHU3Njg0XHU5ODdBXHU1RThGXHVGRjBDXHU5MDFBXHU1RTM4XHU2MzA5XHU2NUY2XHU5NUY0XHU1MzQ3XHU1RThGXHVGRjA5XHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgYXN5bmMgZnVuY3Rpb24gZmV0Y2hHcm91cEhpc3RvcnkoXHJcbiAgZW5kcG9pbnQ6IE9uZUJvdEVuZHBvaW50LFxyXG4gIGdyb3VwSWQ6IHN0cmluZyxcclxuICBvcHRzOiBIaXN0b3J5T3B0aW9ucyA9IHt9LFxyXG4pOiBQcm9taXNlPEhpc3RvcnlNc2dbXT4ge1xyXG4gIHJldHVybiBmZXRjaEhpc3RvcnkoZW5kcG9pbnQsICdnZXRfZ3JvdXBfbXNnX2hpc3RvcnknLCAnZ3JvdXBfaWQnLCBncm91cElkLCBvcHRzKVxyXG59XHJcblxyXG4vKipcclxuICogXHU2MkM5XHU3OUMxXHU4MDRBXHU1Mzg2XHU1M0YyXHUzMDAyXHJcbiAqIEBwYXJhbSBlbmRwb2ludCBcdTdGNTFcdTUxNzNcdTU3MzBcdTU3NDBcdTMwMDJcclxuICogQHBhcmFtIHVzZXJJZCBcdTVCRjlcdTY1QjkgUVEgXHU1M0Y3XHUzMDAyXHJcbiAqIEBwYXJhbSBvcHRzIFx1N0ZGQlx1OTg3NVx1NEUwRVx1OEQ4NVx1NjVGNlx1NTNDMlx1NjU3MFx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTUzOUZcdTU5Q0JcdTZEODhcdTYwNkZcdTY1NzBcdTdFQzRcdTMwMDJcclxuICovXHJcbmV4cG9ydCBhc3luYyBmdW5jdGlvbiBmZXRjaEZyaWVuZEhpc3RvcnkoXHJcbiAgZW5kcG9pbnQ6IE9uZUJvdEVuZHBvaW50LFxyXG4gIHVzZXJJZDogc3RyaW5nLFxyXG4gIG9wdHM6IEhpc3RvcnlPcHRpb25zID0ge30sXHJcbik6IFByb21pc2U8SGlzdG9yeU1zZ1tdPiB7XHJcbiAgcmV0dXJuIGZldGNoSGlzdG9yeShlbmRwb2ludCwgJ2dldF9mcmllbmRfbXNnX2hpc3RvcnknLCAndXNlcl9pZCcsIHVzZXJJZCwgb3B0cylcclxufVxyXG4iLCAiLy8gTHVtYSBcdTAwQjcgXHU1NkRFXHU4ODY1IHdvcmtlclx1RkYxQVx1NjI4QVx1N0Y1MVx1NTE3M1x1NTM4Nlx1NTNGMlx1ODg2NVx1OEZEQiBmZWVkXHVGRjBDXHU1RTc2XHU2MjhBXHUzMDBDXHU4ODY1XHU1MjMwXHU1NEVBXHUzMDBEXHUzMDBDXHU4ODY1XHU0RTBEXHU1MjMwXHU1NEVBXHUzMDBEXHU4QkIwXHU0RTBCXHU2NzY1XHJcbi8vXHJcbi8vIFx1OEJCRVx1OEJBMVx1ODlDMVx1MzAwQVFRIFx1NkQ4OFx1NjA2Rlx1NjNBNVx1NjUzNlx1NEUwRVx1NUI1OFx1NTBBOFx1NjczQVx1NTIzNlx1MzAwQlx1MDBBN1x1NTZEQiAvIFx1MDBBN1x1NEU5NFx1RkYxQVxyXG4vLyAgIC0gXHU1MTY4XHU1QzQwXHU1MzU1IHdvcmtlclx1RkYwQ0ZJRk8gXHU0RTMyXHU4ODRDXHVGRjBDXHU0RTAwXHU0RTJBXHU0RjFBXHU4QkREXHU2MkM5XHU1QjhDXHU1MThEXHU0RTBCXHU0RTAwXHU0RTJBXHVGRjA4XHU5NjUwXHU5MDFGXHU5NzYwXHU2Q0U4XHU1MTY1XHU3Njg0IHNsZWVwXHVGRjBDXHU2RDRCXHU4QkQ1XHU0RTBEXHU3NzFGXHU3QjQ5XHVGRjA5XHVGRjFCXHJcbi8vICAgLSBcdTRFQ0VcdTY3MDBcdTY1QjBcdTVGODBcdTU2REVcdTdGRkJcdTk4NzVcdUZGMENcdTc2RjRcdTUyMzBcdTU0N0RcdTRFMkRcdTZFMzhcdTY4MDcgbGFzdE1pZCAvIFx1N0ZGQlx1NTIzMFx1NTkzNCAvIFx1OEZCRVx1NEUwQVx1OTY1MFx1RkYxQlxyXG4vLyAgIC0gXHU1NDdEXHU0RTJEXHU2RTM4XHU2ODA3IFx1MjE5MiBcdTUwNUNcdTZCNjJcdTdGRkJcdTk4NzVcdUZGMUJcdTdGRkJcdTUyMzBcdTU5MzRcdTY3MkFcdTU0N0RcdTRFMkQgLyBcdThEODVcdTRFMEFcdTk2NTAgXHUyMTkyIFx1OEJCMCBnYXBzLmpzb25cdUZGMENcdTU2REVcdTdCNTRcdTMwMENcdTRFM0FcdTRFQzBcdTRFNDhcdTY2RjRcdTY1RTlcdTc2ODRcdTZDQTFcdTY3MDlcdTRFODZcdTMwMERcdUZGMUJcclxuLy8gICAtIFx1NjJDOVx1NTIzMFx1NzY4NFx1NkQ4OFx1NjA2Rlx1N0VERlx1NEUwMFx1OEQ3MCB0b0ZlZWRSZWNvcmQgKyBmZWVkLmFwcGVuZElmQWJzZW50XHVGRjBDXHU0RTBFIGxpdmUgXHU2RDQxXHU5NzYwXHU1RTQyXHU3QjQ5XHU5NTJFXHU4MUVBXHU3MTM2XHU5MUNEXHU1M0UwXHU1M0JCXHU5MUNEXHVGRjFCXHJcbi8vICAgLSBcdTY3RDBcdTk4NzVcdTU5MzFcdThEMjVcdTUzRUFcdThCQjBcdTY1RTVcdTVGRDdcdTMwMDFcdTRFMERcdTgxRUFcdTUyQThcdTkxQ0RcdThCRDVcdUZGMENcdTdFRTdcdTdFRURcdTRFMEJcdTRFMDBcdTRFMkFcdTRGMUFcdThCRERcdUZGMDhcdTk1MTlcdThCRUZcdThCQTFcdTY1NzBcdTRFMEVcdTkxQ0RcdThCRDVcdTc1NTlcdTdFRDlcdTdCNTZcdTc1NjVcdTVDNDJcdUZGMDlcdTMwMDJcclxuXHJcbmltcG9ydCB0eXBlIHsgTG9nU2luayB9IGZyb20gJy4uL2NvcmUvbG9nZ2VyLmpzJ1xyXG5pbXBvcnQgeyB0b0ZlZWRSZWNvcmQsIHR5cGUgSGlzdG9yeU1zZyB9IGZyb20gJy4vaGlzdG9yeS5qcydcclxuaW1wb3J0IHR5cGUgeyBGZWVkIH0gZnJvbSAnLi9mZWVkLmpzJ1xyXG5pbXBvcnQgdHlwZSB7IEN1cnNvclN0b3JlLCBHYXBTdG9yZSB9IGZyb20gJy4vY3Vyc29ycy5qcydcclxuaW1wb3J0IHR5cGUgeyBDdXJzb3IsIEZlZWRSZWNvcmQgfSBmcm9tICcuL3R5cGVzLmpzJ1xyXG5cclxuLyoqIFx1NTZERVx1ODg2NVx1NTM5Rlx1NTZFMFx1RkYxQVx1OTk5Nlx1NkIyMVx1NjM4OFx1NEU4OCAvIFx1NUYwMFx1NjczQVx1ODg2NVx1OUY1MCAvIFx1OTFDRFx1OEZERVx1ODg2NVx1OUY1MFx1MzAwMiAqL1xyXG5leHBvcnQgdHlwZSBCYWNrZmlsbFJlYXNvbiA9ICdncmFudCcgfCAncmVzdGFydCcgfCAncmVjb25uZWN0J1xyXG5cclxuLyoqIFx1NTZERVx1ODg2NVx1OEZEQlx1NUVBNlx1RkYxQVx1OTc2Mlx1Njc3Rlx1NEUwQVx1NzY4NFx1MzAwQ1x1NkI2M1x1NTcyOFx1NTQwQ1x1NkI2NVx1NTM4Nlx1NTNGMlx1RkYxQWRvbmUvdG90YWxcdTMwMERcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBCYWNrZmlsbFByb2dyZXNzIHtcclxuICAvKiogXHU0RjFBXHU4QkREIGlkXHUzMDAyICovXHJcbiAgY2hhdElkOiBzdHJpbmdcclxuICAvKiogXHU1REYyXHU1MTY1XHU1RTkzXHU2NzYxXHU2NTcwXHUzMDAyICovXHJcbiAgZG9uZTogbnVtYmVyXHJcbiAgLyoqIFx1NjcyQ1x1NkIyMVx1NEUwQVx1OTY1MFx1RkYwOFx1NjAzQlx1Njc2MVx1NjU3MFx1RkYwOVx1MzAwMiAqL1xyXG4gIHRvdGFsOiBudW1iZXJcclxufVxyXG5cclxuLyoqIFx1NTZERVx1ODg2NVx1NEY1Q1x1NEUxQVx1N0VEM1x1Njc1Rlx1NzY4NFx1OTAxQVx1NzdFNVx1RkYxQVx1NjIxMFx1NTI5Rlx1NEUwRVx1NTQyNlx1OTBGRFx1NTNEMVx1NEUwMFx1NkIyMVx1RkYwQ1x1ODhDNVx1OTE0RFx1NUM0Mlx1NzUyOFx1NUI4M1x1NkUwNVx1OEZEQlx1NUVBNlx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIEJhY2tmaWxsRG9uZSB7XHJcbiAgLyoqIFx1NEYxQVx1OEJERCBpZFx1MzAwMiAqL1xyXG4gIGNoYXRJZDogc3RyaW5nXHJcbiAgLyoqIFx1NTZERVx1ODg2NVx1NTM5Rlx1NTZFMFx1MzAwMiAqL1xyXG4gIHJlYXNvbjogQmFja2ZpbGxSZWFzb25cclxuICAvKiogXHU2NzJDXHU2QjIxXHU0RjVDXHU0RTFBXHU2NjJGXHU1NDI2XHU1NkUwXHU1RjAyXHU1RTM4XHU2M0QwXHU1MjREXHU3RUQzXHU2NzVGXHVGRjA4XHU3RkZCXHU5ODc1XHU1OTMxXHU4RDI1XHU0RTBEXHU3Qjk3XHU1RjAyXHU1RTM4XHVGRjBDXHU1M0VBXHU2NzA5XHU2MTBGXHU1OTE2XHU2MjREXHU0RTNBIHRydWVcdUZGMDlcdTMwMDIgKi9cclxuICBlcnJvcjogYm9vbGVhblxyXG59XHJcblxyXG4vKiogXHU1NkRFXHU4ODY1IHdvcmtlciBcdTUxRkFcdTUzRTNcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBCYWNrZmlsbFdvcmtlciB7XHJcbiAgLyoqIFx1NTE2NVx1OTYxRlx1NEUwMFx1NkIyMVx1NTZERVx1ODg2NVx1RkYxQlx1NEUzMlx1ODg0Q1x1NjI2N1x1ODg0Q1x1RkYwQ1x1OEMwM1x1NzUyOFx1NTM3M1x1OEZENFx1NTZERVx1MzAwMiAqL1xyXG4gIGVucXVldWUoam9iOiB7IGNoYXRJZDogc3RyaW5nOyByZWFzb246IEJhY2tmaWxsUmVhc29uIH0pOiB2b2lkXHJcbiAgLyoqIFx1NkNFOFx1NTE4Q1x1OEZEQlx1NUVBNlx1NTZERVx1OEMwM1x1RkYwOFx1NTNFRlx1NTkxQVx1NkIyMVx1NkNFOFx1NTE4Q1x1RkYwOVx1MzAwMiAqL1xyXG4gIG9uUHJvZ3Jlc3MoY2I6IChwcm9ncmVzczogQmFja2ZpbGxQcm9ncmVzcykgPT4gdm9pZCk6IHZvaWRcclxuICAvKiogXHU2Q0U4XHU1MThDXHU0RjVDXHU0RTFBXHU3RUQzXHU2NzVGXHU1NkRFXHU4QzAzXHVGRjA4XHU1M0VGXHU1OTFBXHU2QjIxXHU2Q0U4XHU1MThDXHVGRjA5XHVGRjBDXHU3NTI4XHU2NzY1XHU2MjhBXHUzMDBDXHU2QjYzXHU1NzI4XHU1NDBDXHU2QjY1XHUzMDBEXHU2RTA1XHU2Mzg5XHUzMDAyICovXHJcbiAgb25Eb25lKGNiOiAoZG9uZTogQmFja2ZpbGxEb25lKSA9PiB2b2lkKTogdm9pZFxyXG4gIC8qKiBcdTdCNDlcdTk2MUZcdTUyMTdcdTkxQ0NcdTYyNDBcdTY3MDlcdTRGNUNcdTRFMUFcdThERDFcdTVCOENcdUZGMDhcdTZENEJcdThCRDVcdTRFMEVcdTUzNzhcdThGN0RcdTY1RjZcdTc1MjhcdUZGMDlcdTMwMDIgKi9cclxuICBpZGxlKCk6IFByb21pc2U8dm9pZD5cclxufVxyXG5cclxuLyoqIFx1NjI1M1x1NUYwMFx1NTZERVx1ODg2NSB3b3JrZXIgXHU5NzAwXHU4OTgxXHU3Njg0XHU0RjlEXHU4RDU2XHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgQmFja2ZpbGxPcHRpb25zIHtcclxuICAvKiogZmVlZFx1RkYxQVx1NTZERVx1ODg2NVx1N0VEM1x1Njc5Q1x1ODQzRFx1NTIzMFx1OEZEOVx1OTFDQ1x1MzAwMiAqL1xyXG4gIGZlZWQ6IEZlZWRcclxuICAvKiogXHU2RTM4XHU2ODA3XHVGRjFBXHU1MUIzXHU1QjlBXHU0RUNFXHU1NEVBXHU2M0E1XHU0RTBBXHUzMDAxXHU4ODY1XHU1QjhDXHU1MTk5XHU1NkRFXHUzMDAyICovXHJcbiAgY3Vyc29yczogQ3Vyc29yU3RvcmVcclxuICAvKiogXHU3RjNBXHU1M0UzXHVGRjFBXHU4ODY1XHU0RTBEXHU1MjMwXHU3Njg0XHU5MEU4XHU1MjA2XHU3NTU5XHU3NUQ1XHUzMDAyICovXHJcbiAgZ2FwczogR2FwU3RvcmVcclxuICAvKiogXHU2MkM5XHU0RTAwXHU5ODc1XHU1Mzg2XHU1M0YyXHVGRjFCc2VxIFx1NEUzQSB1bmRlZmluZWQgXHU4ODY4XHU3OTNBXHUzMDBDXHU2NzAwXHU2NUIwXHU0RTAwXHU5ODc1XHUzMDBEXHUzMDAyICovXHJcbiAgZmV0Y2g6IChjaGF0SWQ6IHN0cmluZywgcGFnZTogeyBzZXE/OiBudW1iZXI7IGNvdW50OiBudW1iZXIgfSkgPT4gUHJvbWlzZTxIaXN0b3J5TXNnW10+XHJcbiAgLyoqIFx1NkJDRlx1NzlDRFx1NTM5Rlx1NTZFMFx1NzY4NFx1NkIyMVx1NjU3MFx1NEUwQVx1OTY1MFx1RkYwQ1x1OUVEOFx1OEJBNFx1OTE0RCA1MDAgLyAyMDAgLyA1MFx1MzAwMiAqL1xyXG4gIGxpbWl0czogUmVjb3JkPEJhY2tmaWxsUmVhc29uLCBudW1iZXI+XHJcbiAgLyoqIFx1NTM1NVx1OTg3NVx1Njc2MVx1NjU3MFx1RkYwQ1x1OUVEOFx1OEJBNCA1MFx1MzAwMiAqL1xyXG4gIHBhZ2VTaXplPzogbnVtYmVyXHJcbiAgLyoqIFx1NzZGOFx1OTBCQlx1NEUyNFx1NkIyMVx1OEJGN1x1NkM0Mlx1NEU0Qlx1OTVGNFx1NzY4NFx1N0I0OVx1NUY4NVx1RkYwQ1x1OUVEOFx1OEJBNCA1MDBtc1x1MzAwMiAqL1xyXG4gIHJlcXVlc3RJbnRlcnZhbE1zPzogbnVtYmVyXHJcbiAgLyoqIFx1N0I0OVx1NUY4NVx1NUI5RVx1NzNCMFx1RkYxQlx1NkQ0Qlx1OEJENVx1NkNFOFx1NTE2NVx1MzAwQ1x1NTNFQVx1NjNBOFx1OEZEQlx1NTA0N1x1NjVGNlx1OTQ5Rlx1MzAwRFx1NzY4NFx1NzI0OFx1NjcyQ1x1MzAwMiAqL1xyXG4gIHNsZWVwPzogKG1zOiBudW1iZXIpID0+IFByb21pc2U8dm9pZD5cclxuICAvKiogXHU1M0Q2XHU1RjUzXHU1MjREXHU2NUY2XHU1MjNCXHVGRjBDXHU5RUQ4XHU4QkE0IERhdGUubm93XHVGRjFCXHU2RDRCXHU4QkQ1XHU2Q0U4XHU1MTY1XHU1MDQ3XHU2NUY2XHU5NDlGXHUzMDAyICovXHJcbiAgbm93PzogKCkgPT4gbnVtYmVyXHJcbiAgLyoqIFx1NjczQVx1NTY2OFx1NEVCQSBRUSBcdTUzRjdcdUZGMUFcdTVGNTJcdTRFMDBcdTUzMTZcdTY1RjZcdTUyMjRcdTVCOUEgYXRCb3RcdTMwMDIgKi9cclxuICBzZWxmVWluPzogc3RyaW5nXHJcbiAgLyoqIFx1NjVFNVx1NUZEN1x1NTFGQVx1NTNFM1x1RkYxQVx1NTM1NVx1OTg3NVx1NTkzMVx1OEQyNVx1MzAwMVx1NEY1Q1x1NEUxQVx1NTkzMVx1OEQyNVx1NjVGNlx1NTQ0QVx1OEI2Nlx1MzAwMiAqL1xyXG4gIGxvZz86IExvZ1NpbmtcclxufVxyXG5cclxuLyoqIFx1N0YzQVx1NTNFM1x1NTM5Rlx1NTZFMFx1NjU4N1x1Njg0OFx1RkYwOFx1OTc2Mlx1Njc3Rlx1NEUwRVx1NkQ0Qlx1OEJENVx1OTBGRFx1NjMwOVx1OEZEOVx1NEUwOVx1NEUyQVx1NUI1N1x1N0IyNlx1NEUzMlx1NjVBRFx1OEEwMFx1RkYwOVx1MzAwMiAqL1xyXG5jb25zdCBHQVBfUkVBU09OID0ge1xyXG4gIC8qKiBcdThGQkVcdTUyMzBcdTZCMjFcdTY1NzBcdTRFMEFcdTk2NTBcdUZGMENcdTY2RjRcdTY1RTlcdTc2ODRcdTZDQTFcdTYyQzlcdTMwMDIgKi9cclxuICBsaW1pdDogJ1x1OEQ4NVx1NEUwQVx1OTY1MCcsXHJcbiAgLyoqIFx1NjcwOVx1NkUzOFx1NjgwN1x1NEY0Nlx1N0ZGQlx1NTIzMFx1NTkzNFx1NEU1Rlx1NkNBMVx1NTQ3RFx1NEUyRFx1RkYwQ1x1OEJGNFx1NjYwRVx1NEUyRFx1OTVGNFx1NjcwOVx1NjVBRFx1NUM0Mlx1MzAwMiAqL1xyXG4gIGN1cnNvck1pc3M6ICdcdTU2REVcdTZFQUZcdTRFMERcdTUyMzBcdTZFMzhcdTY4MDcnLFxyXG4gIC8qKiBcdTk5OTZcdTZCMjFcdTYzODhcdTRFODhcdTZDQTFcdTY3MDlcdTZFMzhcdTY4MDdcdUZGMENcdTdGRkJcdTUyMzBcdTdGNTFcdTUxNzNcdTVDM0RcdTU5MzRcdTRFM0FcdTZCNjJcdTMwMDIgKi9cclxuICBncmFudEVuZDogJ2dyYW50XHU1NkRFXHU4ODY1XHU1MjMwXHU1OTM0JyxcclxuICAvKiogXHU1RjAwXHU2NzNBIC8gXHU5MUNEXHU4RkRFXHU2NUY2XHU2Q0ExXHU2NzA5XHU2RTM4XHU2ODA3XHVGRjBDXHU3RkZCXHU1MjMwXHU3RjUxXHU1MTczXHU1QzNEXHU1OTM0XHU0RTNBXHU2QjYyXHUzMDAyICovXHJcbiAgc3RhcnRFbmQ6ICdcdTU0MkZcdTUyQThcdTU2REVcdTg4NjVcdTUyMzBcdTU5MzQnLFxyXG59XHJcblxyXG4vKipcclxuICogXHU3NzFGXHU3QjQ5XHU1Rjg1XHVGRjFBXHU3NTFGXHU0RUE3XHU3M0FGXHU1ODgzXHU3NTI4XHVGRjBDXHU2RDRCXHU4QkQ1XHU0RTAwXHU1RjhCXHU2Q0U4XHU1MTY1XHU1MDQ3XHU3Njg0XHUzMDAyXHJcbiAqIEBwYXJhbSBtcyBcdTZCRUJcdTc5RDJcdTMwMDJcclxuICogQHJldHVybnMgXHU1MjMwXHU3MEI5XHU1NDBFIHJlc29sdmVcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIHJlYWxTbGVlcChtczogbnVtYmVyKTogUHJvbWlzZTx2b2lkPiB7XHJcbiAgcmV0dXJuIG5ldyBQcm9taXNlKChyZXNvbHZlKSA9PiBzZXRUaW1lb3V0KHJlc29sdmUsIG1zKSlcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NEVDRVx1NEUwMFx1OTg3NVx1NTM5Rlx1NTlDQlx1NkQ4OFx1NjA2Rlx1OTFDQ1x1NTNENlx1N0ZGQlx1OTg3NVx1OTUxQVx1NzBCOVx1RkYwOFx1NjcyQ1x1OTg3NVx1NjcwMFx1NjVFOVx1NEUwMFx1Njc2MVx1NzY4NCBtZXNzYWdlX3NlcVx1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gcGFnZSBcdTY3MkNcdTk4NzVcdTZEODhcdTYwNkZcdUZGMDhcdTdGNTFcdTUxNzNcdTRFMDBcdTgyMkNcdTYzMDlcdTY1RjZcdTk1RjRcdTUzNDdcdTVFOEZcdUZGMDlcdTMwMDJcclxuICogQHJldHVybnMgXHU5NTFBXHU3MEI5IHNlcVx1RkYxQlx1NjJGRlx1NEUwRFx1NTIzMFx1OEZENFx1NTZERSBudWxsXHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiBvbGRlc3RTZXEocGFnZTogSGlzdG9yeU1zZ1tdKTogbnVtYmVyIHwgbnVsbCB7XHJcbiAgY29uc3QgZmlyc3QgPSBwYWdlWzBdXHJcbiAgY29uc3QgdmFsdWUgPSBmaXJzdD8ubWVzc2FnZV9zZXFcclxuICBjb25zdCBwYXJzZWQgPVxyXG4gICAgdHlwZW9mIHZhbHVlID09PSAnbnVtYmVyJyA/IHZhbHVlIDogdHlwZW9mIHZhbHVlID09PSAnc3RyaW5nJyAmJiB2YWx1ZSAhPT0gJycgPyBOdW1iZXIodmFsdWUpIDogTnVtYmVyLk5hTlxyXG4gIHJldHVybiBOdW1iZXIuaXNGaW5pdGUocGFyc2VkKSA/IHBhcnNlZCA6IG51bGxcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NTIxQlx1NUVGQVx1NTZERVx1ODg2NSB3b3JrZXJcdUZGMUFcdTUzRUFcdTY3MDlcdTRFMDBcdTY3NjFcdTYyNjdcdTg4NENcdTk0RkVcdUZGMENcdTUxNjVcdTk2MUZcdTUzNzNcdTYzOTJcdTk2MUZcdTMwMDJcclxuICogQHBhcmFtIG9wdGlvbnMgXHU4OUMxIEJhY2tmaWxsT3B0aW9uc1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTU2REVcdTg4NjUgd29ya2VyXHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gY3JlYXRlQmFja2ZpbGxXb3JrZXIob3B0aW9uczogQmFja2ZpbGxPcHRpb25zKTogQmFja2ZpbGxXb3JrZXIge1xyXG4gIGNvbnN0IHtcclxuICAgIGZlZWQsXHJcbiAgICBjdXJzb3JzLFxyXG4gICAgZ2FwcyxcclxuICAgIGZldGNoOiBmZXRjaFBhZ2UsXHJcbiAgICBsaW1pdHMsXHJcbiAgICBwYWdlU2l6ZSA9IDUwLFxyXG4gICAgcmVxdWVzdEludGVydmFsTXMgPSA1MDAsXHJcbiAgICBzbGVlcCA9IHJlYWxTbGVlcCxcclxuICAgIG5vdyA9IERhdGUubm93LFxyXG4gICAgc2VsZlVpbiA9ICcnLFxyXG4gICAgbG9nLFxyXG4gIH0gPSBvcHRpb25zXHJcblxyXG4gIC8qKiBcdTRFMzJcdTg4NENcdTYyNjdcdTg4NENcdTk0RkVcdUZGMUFcdTYyNDBcdTY3MDlcdTRGNUNcdTRFMUFcdTYzOTJcdTU3MjhcdThGRDlcdTRFMDBcdTY3NjFcdTk0RkVcdTRFMEFcdTMwMDIgKi9cclxuICBsZXQgdGFpbDogUHJvbWlzZTx2b2lkPiA9IFByb21pc2UucmVzb2x2ZSgpXHJcbiAgLyoqIFx1NTE2OFx1NUM0MFx1NURGMlx1NTNEMVx1NTFGQVx1NzY4NFx1OEJGN1x1NkM0Mlx1NjU3MFx1RkYxQVx1NTNFQVx1NjcwOVx1NUI4M1x1NEUzQSAwIFx1NjVGNlx1N0IyQ1x1NEUwMFx1OTg3NVx1N0FDQlx1NTIzQlx1NTNEMVx1RkYwQ1x1NEU0Qlx1NTQwRVx1NkJDRlx1OTg3NVx1NTE0OFx1N0I0OVx1NEUwMFx1NkIyMVx1MzAwMiAqL1xyXG4gIGxldCByZXF1ZXN0cyA9IDBcclxuICAvKiogXHU4RkRCXHU1RUE2XHU1NkRFXHU4QzAzXHU1MjE3XHU4ODY4XHUzMDAyICovXHJcbiAgY29uc3QgcHJvZ3Jlc3NDYnM6IEFycmF5PChwcm9ncmVzczogQmFja2ZpbGxQcm9ncmVzcykgPT4gdm9pZD4gPSBbXVxyXG4gIC8qKiBcdTRGNUNcdTRFMUFcdTdFRDNcdTY3NUZcdTU2REVcdThDMDNcdTUyMTdcdTg4NjhcdTMwMDIgKi9cclxuICBjb25zdCBkb25lQ2JzOiBBcnJheTwoZG9uZTogQmFja2ZpbGxEb25lKSA9PiB2b2lkPiA9IFtdXHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NUU3Rlx1NjRBRFx1OEZEQlx1NUVBNlx1N0VEOVx1NjI0MFx1NjcwOVx1NkNFOFx1NTE4Q1x1NjVCOVx1RkYxQlx1NTZERVx1OEMwM1x1NzUyOFx1NUI4M1x1ODFFQVx1NURGMVx1NTFGQVx1OTUxOVx1NEU1Rlx1NEUwRFx1ODBGRFx1NUUyNlx1NUQyOSB3b3JrZXJcdTMwMDJcclxuICAgKiBAcGFyYW0gcHJvZ3Jlc3MgXHU4RkRCXHU1RUE2XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gZW1pdChwcm9ncmVzczogQmFja2ZpbGxQcm9ncmVzcyk6IHZvaWQge1xyXG4gICAgZm9yIChjb25zdCBjYiBvZiBwcm9ncmVzc0Nicykge1xyXG4gICAgICB0cnkge1xyXG4gICAgICAgIGNiKHByb2dyZXNzKVxyXG4gICAgICB9IGNhdGNoIChlcnJvcikge1xyXG4gICAgICAgIGxvZz8ud2FybihgXHU1NkRFXHU4ODY1XHU4RkRCXHU1RUE2XHU1NkRFXHU4QzAzXHU1RjAyXHU1RTM4XHVGRjFBJHtlcnJvciBpbnN0YW5jZW9mIEVycm9yID8gZXJyb3IubWVzc2FnZSA6IFN0cmluZyhlcnJvcil9YClcclxuICAgICAgfVxyXG4gICAgfVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU1RTdGXHU2NEFEXHU0RjVDXHU0RTFBXHU3RUQzXHU2NzVGXHVGRjFCXHU1NDBDXHU2ODM3XHU0RTBEXHU1MTQxXHU4QkI4XHU1NkRFXHU4QzAzXHU1RjAyXHU1RTM4XHU1RjcxXHU1NENEXHU5NjFGXHU1MjE3XHUzMDAyXHJcbiAgICogQHBhcmFtIGRvbmUgXHU3RUQzXHU2NzVGXHU0RkUxXHU2MDZGXHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gZW1pdERvbmUoZG9uZTogQmFja2ZpbGxEb25lKTogdm9pZCB7XHJcbiAgICBmb3IgKGNvbnN0IGNiIG9mIGRvbmVDYnMpIHtcclxuICAgICAgdHJ5IHtcclxuICAgICAgICBjYihkb25lKVxyXG4gICAgICB9IGNhdGNoIChlcnJvcikge1xyXG4gICAgICAgIGxvZz8ud2FybihgXHU1NkRFXHU4ODY1XHU3RUQzXHU2NzVGXHU1NkRFXHU4QzAzXHU1RjAyXHU1RTM4XHVGRjFBJHtlcnJvciBpbnN0YW5jZW9mIEVycm9yID8gZXJyb3IubWVzc2FnZSA6IFN0cmluZyhlcnJvcil9YClcclxuICAgICAgfVxyXG4gICAgfVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU4REQxXHU0RTAwXHU0RTJBXHU0RjFBXHU4QkREXHU3Njg0XHU1NkRFXHU4ODY1XHVGRjFBXHU3RkZCXHU5ODc1IFx1MjE5MiBcdTUxNjVcdTVFOTMgXHUyMTkyIFx1NTQ3RFx1NEUyRC9cdTUyMzBcdTU5MzQvXHU4RDg1XHU5NjUwIFx1MjE5MiBcdTUxOTlcdTZFMzhcdTY4MDdcdTRFMEVcdTdGM0FcdTUzRTNcdTMwMDJcclxuICAgKiBAcGFyYW0gam9iIFx1NEYxQVx1OEJERFx1NEUwRVx1NTM5Rlx1NTZFMFx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIGJhY2tmaWxsQ2hhdChqb2I6IHsgY2hhdElkOiBzdHJpbmc7IHJlYXNvbjogQmFja2ZpbGxSZWFzb24gfSk6IFByb21pc2U8dm9pZD4ge1xyXG4gICAgY29uc3QgY2FwID0gTWF0aC5tYXgoMCwgbGltaXRzW2pvYi5yZWFzb25dKVxyXG4gICAgY29uc3QgY3Vyc29yID0gY3Vyc29ycy5nZXQoam9iLmNoYXRJZClcclxuICAgIC8qKiBcdTY3MDlcdTZFMzhcdTY4MDdcdTYyNERcdThDMDhcdTVGOTdcdTRFMEFcdTMwMENcdTU0N0RcdTRFMkRcdTMwMERcdUZGMUJcdTZDQTFcdTY3MDlcdTZFMzhcdTY4MDdcdTVDMzFcdTY2MkZcdTk5OTZcdTZCMjFcdTYzODhcdTRFODhcdTMwMDIgKi9cclxuICAgIGNvbnN0IGhpdE1pZCA9IGN1cnNvcj8ubGFzdE1pZCA/PyBudWxsXHJcbiAgICBjb25zdCBjb2xsZWN0ZWQ6IEZlZWRSZWNvcmRbXSA9IFtdXHJcbiAgICBsZXQgc2VxOiBudW1iZXIgfCB1bmRlZmluZWRcclxuICAgIGxldCBmZXRjaGVkID0gMFxyXG4gICAgbGV0IGhpdCA9IGZhbHNlXHJcbiAgICBsZXQgcmVhY2hlZEVuZCA9IGZhbHNlXHJcblxyXG4gICAgd2hpbGUgKGZldGNoZWQgPCBjYXApIHtcclxuICAgICAgaWYgKHJlcXVlc3RzID4gMCkgYXdhaXQgc2xlZXAocmVxdWVzdEludGVydmFsTXMpXHJcbiAgICAgIGNvbnN0IGNvdW50ID0gTWF0aC5taW4ocGFnZVNpemUsIGNhcCAtIGZldGNoZWQpXHJcbiAgICAgIGxldCBwYWdlOiBIaXN0b3J5TXNnW11cclxuICAgICAgdHJ5IHtcclxuICAgICAgICBwYWdlID0gYXdhaXQgZmV0Y2hQYWdlKGpvYi5jaGF0SWQsIHsgc2VxLCBjb3VudCB9KVxyXG4gICAgICAgIHJlcXVlc3RzICs9IDFcclxuICAgICAgfSBjYXRjaCAoZXJyb3IpIHtcclxuICAgICAgICBsb2c/Lndhcm4oXHJcbiAgICAgICAgICBgXHU1NkRFXHU4ODY1ICR7am9iLmNoYXRJZH0gXHU3QjJDICR7cmVxdWVzdHMgKyAxfSBcdTZCMjFcdThCRjdcdTZDNDJcdTU5MzFcdThEMjVcdUZGMUEke2Vycm9yIGluc3RhbmNlb2YgRXJyb3IgPyBlcnJvci5tZXNzYWdlIDogU3RyaW5nKGVycm9yKX1gLFxyXG4gICAgICAgIClcclxuICAgICAgICByZXR1cm5cclxuICAgICAgfVxyXG5cclxuICAgICAgaWYgKHBhZ2UubGVuZ3RoID09PSAwKSB7XHJcbiAgICAgICAgcmVhY2hlZEVuZCA9IHRydWVcclxuICAgICAgICBicmVha1xyXG4gICAgICB9XHJcblxyXG4gICAgICBjb25zdCByZWNvcmRzID0gcGFnZS5tYXAoKG1zZykgPT4gdG9GZWVkUmVjb3JkKG1zZywgam9iLmNoYXRJZCwgam9iLnJlYXNvbiwgeyBzZWxmVWluIH0pKVxyXG4gICAgICBmZWVkLmFwcGVuZElmQWJzZW50KHJlY29yZHMpXHJcbiAgICAgIGNvbGxlY3RlZC5wdXNoKC4uLnJlY29yZHMpXHJcbiAgICAgIGZldGNoZWQgKz0gcGFnZS5sZW5ndGhcclxuICAgICAgZW1pdCh7IGNoYXRJZDogam9iLmNoYXRJZCwgZG9uZTogZmV0Y2hlZCwgdG90YWw6IGNhcCB9KVxyXG5cclxuICAgICAgaWYgKGhpdE1pZCAhPT0gbnVsbCAmJiBwYWdlLnNvbWUoKG1zZykgPT4gU3RyaW5nKG1zZy5tZXNzYWdlX2lkID8/IG1zZy5yZWFsX2lkID8/ICcnKSA9PT0gaGl0TWlkKSkge1xyXG4gICAgICAgIGhpdCA9IHRydWVcclxuICAgICAgICBicmVha1xyXG4gICAgICB9XHJcblxyXG4gICAgICBjb25zdCBuZXh0U2VxID0gb2xkZXN0U2VxKHBhZ2UpXHJcbiAgICAgIGlmIChwYWdlLmxlbmd0aCA8IGNvdW50IHx8IG5leHRTZXEgPT09IG51bGwgfHwgbmV4dFNlcSA9PT0gc2VxKSB7XHJcbiAgICAgICAgcmVhY2hlZEVuZCA9IHRydWVcclxuICAgICAgICBicmVha1xyXG4gICAgICB9XHJcbiAgICAgIHNlcSA9IG5leHRTZXFcclxuICAgIH1cclxuXHJcbiAgICAvLyBcdTZDQTFcdTU0N0RcdTRFMkRcdTZFMzhcdTY4MDdcdUZGMUFcdTg5ODFcdTRFNDhcdThEODVcdTRFODZcdTRFMEFcdTk2NTBcdUZGMENcdTg5ODFcdTRFNDhcdTdGNTFcdTUxNzNcdTVDMzFcdThGRDlcdTRFNDhcdTU5MUFcdUZGMENcdTRFMjRcdTc5Q0RcdTkwRkRcdTg5ODFcdTc1NTlcdTc1RDVcclxuICAgIGlmICghaGl0KSB7XHJcbiAgICAgIGlmIChmZXRjaGVkID49IGNhcCkge1xyXG4gICAgICAgIGdhcHMucmVjb3JkKHsgY2hhdElkOiBqb2IuY2hhdElkLCBhdDogbm93KCksIHJlYXNvbjogR0FQX1JFQVNPTi5saW1pdCwgYmY6IGpvYi5yZWFzb24gfSlcclxuICAgICAgfSBlbHNlIGlmIChyZWFjaGVkRW5kKSB7XHJcbiAgICAgICAgZ2Fwcy5yZWNvcmQoe1xyXG4gICAgICAgICAgY2hhdElkOiBqb2IuY2hhdElkLFxyXG4gICAgICAgICAgYXQ6IG5vdygpLFxyXG4gICAgICAgICAgcmVhc29uOlxyXG4gICAgICAgICAgICBoaXRNaWQgPT09IG51bGxcclxuICAgICAgICAgICAgICA/IGpvYi5yZWFzb24gPT09ICdncmFudCdcclxuICAgICAgICAgICAgICAgID8gR0FQX1JFQVNPTi5ncmFudEVuZFxyXG4gICAgICAgICAgICAgICAgOiBHQVBfUkVBU09OLnN0YXJ0RW5kXHJcbiAgICAgICAgICAgICAgOiBHQVBfUkVBU09OLmN1cnNvck1pc3MsXHJcbiAgICAgICAgICBmcm9tTWlkOiBoaXRNaWQsXHJcbiAgICAgICAgICBiZjogam9iLnJlYXNvbixcclxuICAgICAgICB9KVxyXG4gICAgICB9XHJcbiAgICB9XHJcblxyXG4gICAgLy8gXHU2RTM4XHU2ODA3XHU1M0Q2XHUzMDBDXHU2NzJDXHU2QjIxXHU2MkM5XHU1MjMwXHU3Njg0XHU2NzAwXHU2NUIwXHU0RTAwXHU2NzYxXHUzMDBEXHVGRjFBXHU0RTBCXHU2QjIxXHU1RjAwXHU2NzNBL1x1OTFDRFx1OEZERVx1NEVDRVx1OEZEOVx1OTFDQ1x1NUY4MFx1NEUwQVx1NjNBNVxyXG4gICAgaWYgKGNvbGxlY3RlZC5sZW5ndGggPiAwKSB7XHJcbiAgICAgIGxldCBuZXdlc3QgPSBjb2xsZWN0ZWRbMF0gYXMgRmVlZFJlY29yZFxyXG4gICAgICBmb3IgKGNvbnN0IHJlYyBvZiBjb2xsZWN0ZWQpIGlmIChyZWMuYXQgPj0gbmV3ZXN0LmF0KSBuZXdlc3QgPSByZWNcclxuICAgICAgY3Vyc29ycy5zZXQoam9iLmNoYXRJZCwgeyBsYXN0TWlkOiBuZXdlc3QubWlkLCBsYXN0U2VxOiBuZXdlc3Quc2VxLCBsYXN0QXQ6IG5ld2VzdC5hdCB9IHNhdGlzZmllcyBDdXJzb3IpXHJcbiAgICB9XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdThERDFcdTRFMDBcdTRFMkFcdTRGNUNcdTRFMUFcdUZGMUFcdTRFRkJcdTRGNTVcdTVGMDJcdTVFMzhcdTkwRkRcdTUzRUFcdThCQjBcdTY1RTVcdTVGRDdcdUZGMENcdTRGRERcdThCQzFcdTk2MUZcdTUyMTdcdTRFMERcdTY1QURcdTMwMDJcclxuICAgKiBAcGFyYW0gam9iIFx1NEY1Q1x1NEUxQVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIHJ1bihqb2I6IHsgY2hhdElkOiBzdHJpbmc7IHJlYXNvbjogQmFja2ZpbGxSZWFzb24gfSk6IFByb21pc2U8dm9pZD4ge1xyXG4gICAgbGV0IGVycm9yID0gZmFsc2VcclxuICAgIHRyeSB7XHJcbiAgICAgIGF3YWl0IGJhY2tmaWxsQ2hhdChqb2IpXHJcbiAgICB9IGNhdGNoIChlcnIpIHtcclxuICAgICAgZXJyb3IgPSB0cnVlXHJcbiAgICAgIGxvZz8ud2FybihgXHU1NkRFXHU4ODY1ICR7am9iLmNoYXRJZH0gXHU1RjAyXHU1RTM4XHVGRjFBJHtlcnIgaW5zdGFuY2VvZiBFcnJvciA/IGVyci5tZXNzYWdlIDogU3RyaW5nKGVycil9YClcclxuICAgIH0gZmluYWxseSB7XHJcbiAgICAgIGVtaXREb25lKHsgY2hhdElkOiBqb2IuY2hhdElkLCByZWFzb246IGpvYi5yZWFzb24sIGVycm9yIH0pXHJcbiAgICB9XHJcbiAgfVxyXG5cclxuICByZXR1cm4ge1xyXG4gICAgZW5xdWV1ZShqb2I6IHsgY2hhdElkOiBzdHJpbmc7IHJlYXNvbjogQmFja2ZpbGxSZWFzb24gfSk6IHZvaWQge1xyXG4gICAgICB0YWlsID0gdGFpbC50aGVuKCgpID0+IHJ1bihqb2IpKVxyXG4gICAgfSxcclxuXHJcbiAgICBvblByb2dyZXNzKGNiOiAocHJvZ3Jlc3M6IEJhY2tmaWxsUHJvZ3Jlc3MpID0+IHZvaWQpOiB2b2lkIHtcclxuICAgICAgcHJvZ3Jlc3NDYnMucHVzaChjYilcclxuICAgIH0sXHJcblxyXG4gICAgb25Eb25lKGNiOiAoZG9uZTogQmFja2ZpbGxEb25lKSA9PiB2b2lkKTogdm9pZCB7XHJcbiAgICAgIGRvbmVDYnMucHVzaChjYilcclxuICAgIH0sXHJcblxyXG4gICAgYXN5bmMgaWRsZSgpOiBQcm9taXNlPHZvaWQ+IHtcclxuICAgICAgYXdhaXQgdGFpbFxyXG4gICAgfSxcclxuICB9XHJcbn1cclxuIiwgIi8vIEx1bWEgXHUwMEI3IFx1NkUzOFx1NjgwN1x1NEUwRVx1N0YzQVx1NTNFM1x1NzY4NFx1NUMwRlx1OEJGQlx1NTE5OVx1NUMwMVx1ODhDNVx1RkYwOFx1N0VBRlx1OTAzQlx1OEY5MVx1RkYwQ1x1NEUwRFx1NEY5RFx1OEQ1NiBEU0ggLyBPbmVCb3RcdUZGMDlcclxuLy9cclxuLy8gXHU0RTI0XHU0RTJBXHU2NTg3XHU0RUY2XHVGRjFBXHJcbi8vICAgY3Vyc29ycy5qc29uICBcdTZCQ0ZcdTRGMUFcdThCRERcdTRFMDBcdTY4M0NcdTZFMzhcdTY4MDdcdUZGMENcdTVFNzNcdTk0RkFcdTYyMTAgeyBcImdyb3VwOjEyM1wiOiB7IGxhc3RNaWQsIGxhc3RTZXEsIGxhc3RBdCB9IH1cdUZGMDhcdThCQkVcdThCQTEgXHUwMEE3NS4zXHVGRjA5XHJcbi8vICAgZ2Fwcy5qc29uICAgICBcdTg4NjVcdTRFMERcdTU2REVcdTY3NjVcdTc2ODRcdTdGM0FcdTUzRTNcdTY1NzBcdTdFQzRcdUZGMENcdTU2REVcdTdCNTRcdTMwMENcdTRFM0FcdTRFQzBcdTRFNDhcdTY2RjRcdTY1RTkvXHU2N0QwXHU2QkI1XHU2NUY2XHU5NUY0XHU2Q0ExXHU2NzA5XHU0RTg2XHUzMDBEXHVGRjA4XHU4QkJFXHU4QkExIFx1MDBBNzUuNFx1RkYwOVxyXG4vL1xyXG4vLyBcdThCRkJcdTUxOTlcdTUzRTNcdTVGODRcdUZGMUFcdThGN0RcdTUxNjVcdTRFMDBcdTZCMjFcdThGREJcdTUxODVcdTVCNThcdUZGMENcdTZCQ0ZcdTZCMjFcdTUzRDhcdTY2RjRcdTY1NzRcdTRGNTNcdTUzOUZcdTVCNTBcdTg0M0RcdTc2RDhcdUZGMDhjb3JlL3N0b3JlLnRzIFx1NzY4NCB3cml0ZUpzb25cdUZGMDlcdUZGMUJcclxuLy8gXHU2NTg3XHU0RUY2XHU1MTk5XHU1NzRGXHU2NUY2XHU2MzA5XHU3QTdBXHU2NTcwXHU2MzZFXHU1OTA0XHU3NDA2XHU1RTc2XHU1NDRBXHU4QjY2XHVGRjBDXHU4RkRCXHU3QTBCXHU0RTBEXHU1RDI5XHUzMDAyXHJcblxyXG5pbXBvcnQgeyBleGlzdHNTeW5jIH0gZnJvbSAnbm9kZTpmcydcclxuaW1wb3J0IHsgam9pbiB9IGZyb20gJ25vZGU6cGF0aCdcclxuXHJcbmltcG9ydCB0eXBlIHsgTG9nU2luayB9IGZyb20gJy4uL2NvcmUvbG9nZ2VyLmpzJ1xyXG5pbXBvcnQgeyByZWFkSnNvbiwgd3JpdGVKc29uIH0gZnJvbSAnLi4vY29yZS9zdG9yZS5qcydcclxuaW1wb3J0IHR5cGUgeyBDdXJzb3IsIEdhcCB9IGZyb20gJy4vdHlwZXMuanMnXHJcblxyXG4vKiogXHU2RTM4XHU2ODA3XHU1MUZBXHU1M0UzXHVGRjFBXHU1NkRFXHU4ODY1IHdvcmtlciBcdTUzRUFcdTc1MjggZ2V0IC8gc2V0XHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgQ3Vyc29yU3RvcmUge1xyXG4gIC8qKiBcdThCRkJcdTY3RDBcdTRGMUFcdThCRERcdTc2ODRcdTZFMzhcdTY4MDdcdUZGMUJcdTZDQTFcdTY3MDlcdThGRDRcdTU2REUgbnVsbFx1MzAwMiAqL1xyXG4gIGdldChjaGF0SWQ6IHN0cmluZyk6IEN1cnNvciB8IG51bGxcclxuICAvKiogXHU1MTk5XHU2N0QwXHU0RjFBXHU4QkREXHU2RTM4XHU2ODA3XHU1RTc2XHU4NDNEXHU3NkQ4XHUzMDAyICovXHJcbiAgc2V0KGNoYXRJZDogc3RyaW5nLCBjdXJzb3I6IEN1cnNvcik6IHZvaWRcclxuICAvKiogXHU1MjIwXHU2Mzg5XHU2N0QwXHU0RjFBXHU4QkREXHU2RTM4XHU2ODA3XHU1RTc2XHU4NDNEXHU3NkQ4XHVGRjFCXHU2NzJDXHU2NzY1XHU2Q0ExXHU2NzA5XHU1QzMxXHU4RkQ0XHU1NkRFIGZhbHNlXHUzMDAyICovXHJcbiAgcmVtb3ZlKGNoYXRJZDogc3RyaW5nKTogYm9vbGVhblxyXG4gIC8qKiBcdTUyMTdcdTUxRkFcdTUxNjhcdTkwRThcdTZFMzhcdTY4MDdcdUZGMENcdTYzMDkgbGFzdEF0IFx1OTY0RFx1NUU4Rlx1RkYwOFx1NjcwMFx1OEZEMVx1NkQzQlx1OERDM1x1NTcyOFx1NTI0RFx1RkYwQ1x1NEY5Qlx1NUYwMFx1NjczQVx1NTZERVx1ODg2NVx1NjM5Mlx1NEYxOFx1NTE0OFx1N0VBN1x1RkYwOVx1MzAwMiAqL1xyXG4gIGxpc3QoKTogQXJyYXk8eyBjaGF0SWQ6IHN0cmluZyB9ICYgQ3Vyc29yPlxyXG59XHJcblxyXG4vKiogXHU3RjNBXHU1M0UzXHU1MUZBXHU1M0UzXHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgR2FwU3RvcmUge1xyXG4gIC8qKiBcdThGRkRcdTUyQTBcdTRFMDBcdTY3NjFcdTdGM0FcdTUzRTNcdTVFNzZcdTg0M0RcdTc2RDhcdTMwMDIgKi9cclxuICByZWNvcmQoZ2FwOiBHYXApOiB2b2lkXHJcbiAgLyoqIFx1NkUwNVx1N0E3QVx1NjdEMFx1NEYxQVx1OEJERFx1NzY4NFx1N0YzQVx1NTNFM1x1NUU3Nlx1ODQzRFx1NzZEOFx1RkYwQ1x1OEZENFx1NTZERVx1NTIyMFx1NjM4OVx1NzY4NFx1Njc2MVx1NjU3MFx1MzAwMiAqL1xyXG4gIGNsZWFyKGNoYXRJZDogc3RyaW5nKTogbnVtYmVyXHJcbiAgLyoqIFx1NTIxN1x1NTFGQVx1N0YzQVx1NTNFM1x1RkYwOFx1NTNFRlx1NjMwOVx1NEYxQVx1OEJERFx1OEZDN1x1NkVFNFx1RkYwOVx1RkYwQ1x1NjMwOSBhdCBcdTUzNDdcdTVFOEZcdTMwMDIgKi9cclxuICBsaXN0KGNoYXRJZD86IHN0cmluZyk6IEdhcFtdXHJcbn1cclxuXHJcbi8qKiBcdTYyNTNcdTVGMDBcdTZFMzhcdTY4MDcgLyBcdTdGM0FcdTUzRTNcdTVCNThcdTUwQThcdTk3MDBcdTg5ODFcdTc2ODRcdTRGOURcdThENTZcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBTdG9yZU9wdGlvbnMge1xyXG4gIC8qKiBcdTYzRDJcdTRFRjZcdTY1NzBcdTYzNkVcdTY4MzlcdTc2RUVcdTVGNTVcdUZGMDhjdXJzb3JzLmpzb24gLyBnYXBzLmpzb24gXHU3NkY0XHU2M0E1XHU4NDNEXHU1NzI4XHU1QjgzXHU0RTBCXHU5NzYyXHVGRjA5XHUzMDAyICovXHJcbiAgZGF0YURpcjogc3RyaW5nXHJcbiAgLyoqIFx1NjVFNVx1NUZEN1x1NTFGQVx1NTNFM1x1RkYxQVx1NjU4N1x1NEVGNlx1NTE5OVx1NTc0Rlx1NjVGNlx1NTQ0QVx1OEI2Nlx1MzAwMiAqL1xyXG4gIGxvZz86IExvZ1NpbmtcclxufVxyXG5cclxuLyoqIFx1NkUzOFx1NjgwN1x1NjU4N1x1NEVGNlx1NTE4NVx1NUJCOVx1RkYxQVx1NUU3M1x1OTRGQVx1NzY4NCBjaGF0SWQgXHUyMTkyIEN1cnNvclx1MzAwMiAqL1xyXG50eXBlIEN1cnNvckZpbGUgPSBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPlxyXG5cclxuLyoqIFx1N0YzQVx1NTNFM1x1NjU4N1x1NEVGNlx1NTE4NVx1NUJCOVx1RkYxQVx1NEUwMFx1NEUyQVx1NjU3MFx1N0VDNFx1MzAwMiAqL1xyXG5pbnRlcmZhY2UgR2FwRmlsZSB7XHJcbiAgZ2Fwcz86IHVua25vd25cclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NjI4QVx1NjcyQVx1NzdFNVx1NTAzQ1x1NjUzNlx1N0E4NFx1NjIxMFx1NjcwOVx1OTY1MFx1NjU3MFx1NUI1N1x1RkYwQ1x1OTc1RVx1NjU3MFx1NUI1N1x1OEZENFx1NTZERSBudWxsXHUzMDAyXHJcbiAqIEBwYXJhbSB2YWx1ZSBcdTUzOUZcdTU5Q0JcdTUwM0NcdTMwMDJcclxuICogQHJldHVybnMgXHU2NTcwXHU1QjU3XHU2MjE2IG51bGxcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIG51bWJlck9yTnVsbCh2YWx1ZTogdW5rbm93bik6IG51bWJlciB8IG51bGwge1xyXG4gIHJldHVybiB0eXBlb2YgdmFsdWUgPT09ICdudW1iZXInICYmIE51bWJlci5pc0Zpbml0ZSh2YWx1ZSkgPyB2YWx1ZSA6IG51bGxcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NjI4QVx1NjU4N1x1NEVGNlx1OTFDQ1x1NzY4NFx1NEUwMFx1NjgzQ1x1NjUzNlx1N0E4NFx1NjIxMCBDdXJzb3JcdUZGMENcdTVCNTdcdTZCQjVcdTdDN0JcdTU3OEJcdTRFMERcdTVCRjlcdTRFMDBcdTVGOEJcdTYzMDlcdTlFRDhcdThCQTRcdTUwM0NcdTMwMDJcclxuICogQHBhcmFtIHJhdyBcdTUzOUZcdTU5Q0JcdTUwM0NcdTMwMDJcclxuICogQHJldHVybnMgXHU2NTM2XHU3QTg0XHU1NDBFXHU3Njg0XHU2RTM4XHU2ODA3XHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiBub3JtYWxpemVDdXJzb3IocmF3OiB1bmtub3duKTogQ3Vyc29yIHtcclxuICBjb25zdCBzcmMgPSAocmF3ICYmIHR5cGVvZiByYXcgPT09ICdvYmplY3QnID8gcmF3IDoge30pIGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+XHJcbiAgcmV0dXJuIHtcclxuICAgIGxhc3RNaWQ6IHR5cGVvZiBzcmMubGFzdE1pZCA9PT0gJ3N0cmluZycgJiYgc3JjLmxhc3RNaWQgIT09ICcnID8gc3JjLmxhc3RNaWQgOiBudWxsLFxyXG4gICAgbGFzdFNlcTogbnVtYmVyT3JOdWxsKHNyYy5sYXN0U2VxKSxcclxuICAgIGxhc3RBdDogbnVtYmVyT3JOdWxsKHNyYy5sYXN0QXQpID8/IDAsXHJcbiAgfVxyXG59XHJcblxyXG4vKipcclxuICogXHU2MjhBXHU2NTg3XHU0RUY2XHU5MUNDXHU3Njg0XHU0RTAwXHU2NzYxXHU2NTM2XHU3QTg0XHU2MjEwIEdhcFx1RkYwQ1x1N0YzQVx1NTE3M1x1OTUyRVx1NUI1N1x1NkJCNVx1NzY4NFx1NzZGNFx1NjNBNVx1NEUyMlx1NUYwM1x1RkYwOFx1OEZENFx1NTZERSBudWxsXHVGRjA5XHUzMDAyXHJcbiAqIEBwYXJhbSByYXcgXHU1MzlGXHU1OUNCXHU1MDNDXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1N0YzQVx1NTNFM1x1NjIxNiBudWxsXHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiBub3JtYWxpemVHYXAocmF3OiB1bmtub3duKTogR2FwIHwgbnVsbCB7XHJcbiAgaWYgKCFyYXcgfHwgdHlwZW9mIHJhdyAhPT0gJ29iamVjdCcpIHJldHVybiBudWxsXHJcbiAgY29uc3Qgc3JjID0gcmF3IGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+XHJcbiAgaWYgKHR5cGVvZiBzcmMuY2hhdElkICE9PSAnc3RyaW5nJyB8fCBzcmMuY2hhdElkID09PSAnJykgcmV0dXJuIG51bGxcclxuICBpZiAodHlwZW9mIHNyYy5yZWFzb24gIT09ICdzdHJpbmcnKSByZXR1cm4gbnVsbFxyXG4gIGlmICh0eXBlb2Ygc3JjLmF0ICE9PSAnbnVtYmVyJyB8fCAhTnVtYmVyLmlzRmluaXRlKHNyYy5hdCkpIHJldHVybiBudWxsXHJcbiAgY29uc3QgYmYgPSBzcmMuYmYgPT09ICdncmFudCcgfHwgc3JjLmJmID09PSAncmVzdGFydCcgfHwgc3JjLmJmID09PSAncmVjb25uZWN0JyA/IHNyYy5iZiA6ICdncmFudCdcclxuICByZXR1cm4ge1xyXG4gICAgY2hhdElkOiBzcmMuY2hhdElkLFxyXG4gICAgYXQ6IHNyYy5hdCxcclxuICAgIHJlYXNvbjogc3JjLnJlYXNvbixcclxuICAgIGZyb21NaWQ6IHR5cGVvZiBzcmMuZnJvbU1pZCA9PT0gJ3N0cmluZycgPyBzcmMuZnJvbU1pZCA6IG51bGwsXHJcbiAgICBiZixcclxuICAgIGZyb21BdDogbnVtYmVyT3JOdWxsKHNyYy5mcm9tQXQpLFxyXG4gICAgdG9BdDogbnVtYmVyT3JOdWxsKHNyYy50b0F0KSxcclxuICB9XHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTYyNTNcdTVGMDBcdTZFMzhcdTY4MDdcdTVCNThcdTUwQThcdUZGMUFcdTU0MkZcdTUyQThcdTY1RjZcdThGN0RcdTUxNjUgY3Vyc29ycy5qc29uXHVGRjBDXHU1M0Q4XHU2NkY0XHU1MzczXHU2NTc0XHU0RjUzXHU4NDNEXHU3NkQ4XHUzMDAyXHJcbiAqIEBwYXJhbSBvcHRpb25zIFx1ODlDMSBTdG9yZU9wdGlvbnNcdTMwMDJcclxuICogQHJldHVybnMgXHU2RTM4XHU2ODA3XHU1MUZBXHU1M0UzXHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gb3BlbkN1cnNvcnMob3B0aW9uczogU3RvcmVPcHRpb25zKTogQ3Vyc29yU3RvcmUge1xyXG4gIGNvbnN0IGZpbGUgPSBqb2luKG9wdGlvbnMuZGF0YURpciwgJ2N1cnNvcnMuanNvbicpXHJcbiAgY29uc3QgZmFsbGJhY2s6IEN1cnNvckZpbGUgPSB7fVxyXG4gIGNvbnN0IHJhdyA9IHJlYWRKc29uPEN1cnNvckZpbGU+KGZpbGUsIGZhbGxiYWNrKVxyXG4gIGlmIChyYXcgPT09IGZhbGxiYWNrICYmIGV4aXN0c1N5bmMoZmlsZSkpIG9wdGlvbnMubG9nPy53YXJuKGBjdXJzb3JzLmpzb24gXHU4QkZCXHU1M0Q2XHU1OTMxXHU4RDI1XHVGRjBDXHU1REYyXHU2MzA5XHU3QTdBXHU2RTM4XHU2ODA3XHU1OTA0XHU3NDA2XHVGRjFBJHtmaWxlfWApXHJcblxyXG4gIC8qKiBcdTUxODVcdTVCNThcdTcwRURcdTY1NzBcdTYzNkVcdUZGMUF3b3JrZXIgXHU2QkNGXHU5ODc1XHU5MEZEXHU4OTgxIGdldFx1RkYwQ1x1NEUwRFx1NzhCMFx1NzhDMVx1NzZEOFx1MzAwMiAqL1xyXG4gIGNvbnN0IHRhYmxlID0gbmV3IE1hcDxzdHJpbmcsIEN1cnNvcj4oKVxyXG4gIGZvciAoY29uc3QgW2NoYXRJZCwgdmFsdWVdIG9mIE9iamVjdC5lbnRyaWVzKHJhdyA/PyB7fSkpIHRhYmxlLnNldChjaGF0SWQsIG5vcm1hbGl6ZUN1cnNvcih2YWx1ZSkpXHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NjI4QVx1NTE4NVx1NUI1OFx1NjU3NFx1NEY1M1x1NTE5OVx1NjIxMCBjdXJzb3JzLmpzb25cdUZGMDhcdTUzOUZcdTVCNTBcdTUxOTlcdUZGMDlcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBwZXJzaXN0KCk6IHZvaWQge1xyXG4gICAgY29uc3Qgb3V0OiBSZWNvcmQ8c3RyaW5nLCBDdXJzb3I+ID0ge31cclxuICAgIGZvciAoY29uc3QgW2NoYXRJZCwgY3Vyc29yXSBvZiB0YWJsZSkgb3V0W2NoYXRJZF0gPSBjdXJzb3JcclxuICAgIHdyaXRlSnNvbihmaWxlLCBvdXQpXHJcbiAgfVxyXG5cclxuICByZXR1cm4ge1xyXG4gICAgZ2V0KGNoYXRJZDogc3RyaW5nKTogQ3Vyc29yIHwgbnVsbCB7XHJcbiAgICAgIHJldHVybiB0YWJsZS5nZXQoY2hhdElkKSA/PyBudWxsXHJcbiAgICB9LFxyXG5cclxuICAgIHNldChjaGF0SWQ6IHN0cmluZywgY3Vyc29yOiBDdXJzb3IpOiB2b2lkIHtcclxuICAgICAgdGFibGUuc2V0KGNoYXRJZCwgbm9ybWFsaXplQ3Vyc29yKGN1cnNvcikpXHJcbiAgICAgIHBlcnNpc3QoKVxyXG4gICAgfSxcclxuXHJcbiAgICByZW1vdmUoY2hhdElkOiBzdHJpbmcpOiBib29sZWFuIHtcclxuICAgICAgaWYgKCF0YWJsZS5kZWxldGUoY2hhdElkKSkgcmV0dXJuIGZhbHNlXHJcbiAgICAgIHBlcnNpc3QoKVxyXG4gICAgICByZXR1cm4gdHJ1ZVxyXG4gICAgfSxcclxuXHJcbiAgICBsaXN0KCk6IEFycmF5PHsgY2hhdElkOiBzdHJpbmcgfSAmIEN1cnNvcj4ge1xyXG4gICAgICByZXR1cm4gWy4uLnRhYmxlLmVudHJpZXMoKV0ubWFwKChbY2hhdElkLCBjdXJzb3JdKSA9PiAoeyBjaGF0SWQsIC4uLmN1cnNvciB9KSkuc29ydCgoYSwgYikgPT4gYi5sYXN0QXQgLSBhLmxhc3RBdClcclxuICAgIH0sXHJcbiAgfVxyXG59XHJcblxyXG4vKipcclxuICogXHU2MjUzXHU1RjAwXHU3RjNBXHU1M0UzXHU1QjU4XHU1MEE4XHVGRjFBXHU1NDJGXHU1MkE4XHU2NUY2XHU4RjdEXHU1MTY1IGdhcHMuanNvblx1RkYwQ1x1OEZGRFx1NTJBMFx1NTM3M1x1NjU3NFx1NEY1M1x1ODQzRFx1NzZEOFx1MzAwMlxyXG4gKiBAcGFyYW0gb3B0aW9ucyBcdTg5QzEgU3RvcmVPcHRpb25zXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1N0YzQVx1NTNFM1x1NTFGQVx1NTNFM1x1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIG9wZW5HYXBzKG9wdGlvbnM6IFN0b3JlT3B0aW9ucyk6IEdhcFN0b3JlIHtcclxuICBjb25zdCBmaWxlID0gam9pbihvcHRpb25zLmRhdGFEaXIsICdnYXBzLmpzb24nKVxyXG4gIGNvbnN0IGZhbGxiYWNrOiBHYXBGaWxlID0geyBnYXBzOiBbXSB9XHJcbiAgY29uc3QgcmF3ID0gcmVhZEpzb248R2FwRmlsZT4oZmlsZSwgZmFsbGJhY2spXHJcbiAgaWYgKHJhdyA9PT0gZmFsbGJhY2sgJiYgZXhpc3RzU3luYyhmaWxlKSkgb3B0aW9ucy5sb2c/Lndhcm4oYGdhcHMuanNvbiBcdThCRkJcdTUzRDZcdTU5MzFcdThEMjVcdUZGMENcdTVERjJcdTYzMDlcdTdBN0FcdTdGM0FcdTUzRTNcdTU5MDRcdTc0MDZcdUZGMUEke2ZpbGV9YClcclxuXHJcbiAgLyoqIFx1NTE4NVx1NUI1OFx1OTFDQ1x1NzY4NFx1N0YzQVx1NTNFM1x1NTIxN1x1ODg2OFx1RkYwOFx1NjMwOVx1OEZGRFx1NTJBMFx1OTg3QVx1NUU4Rlx1RkYwOVx1MzAwMiAqL1xyXG4gIGNvbnN0IGl0ZW1zOiBHYXBbXSA9IFtdXHJcbiAgaWYgKEFycmF5LmlzQXJyYXkocmF3Py5nYXBzKSkge1xyXG4gICAgZm9yIChjb25zdCB2YWx1ZSBvZiByYXcuZ2Fwcykge1xyXG4gICAgICBjb25zdCBnYXAgPSBub3JtYWxpemVHYXAodmFsdWUpXHJcbiAgICAgIGlmIChnYXApIGl0ZW1zLnB1c2goZ2FwKVxyXG4gICAgfVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU2MjhBXHU1MTg1XHU1QjU4XHU2NTc0XHU0RjUzXHU1MTk5XHU2MjEwIGdhcHMuanNvblx1RkYwOFx1NTM5Rlx1NUI1MFx1NTE5OVx1RkYwOVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIHBlcnNpc3QoKTogdm9pZCB7XHJcbiAgICB3cml0ZUpzb24oZmlsZSwgeyBnYXBzOiBpdGVtcyB9KVxyXG4gIH1cclxuXHJcbiAgcmV0dXJuIHtcclxuICAgIHJlY29yZChnYXA6IEdhcCk6IHZvaWQge1xyXG4gICAgICBjb25zdCBub3JtYWxpemVkID0gbm9ybWFsaXplR2FwKGdhcClcclxuICAgICAgaWYgKG5vcm1hbGl6ZWQgPT09IG51bGwpIHJldHVyblxyXG4gICAgICBpdGVtcy5wdXNoKG5vcm1hbGl6ZWQpXHJcbiAgICAgIHBlcnNpc3QoKVxyXG4gICAgfSxcclxuXHJcbiAgICBjbGVhcihjaGF0SWQ6IHN0cmluZyk6IG51bWJlciB7XHJcbiAgICAgIGxldCByZW1vdmVkID0gMFxyXG4gICAgICBmb3IgKGxldCBpID0gaXRlbXMubGVuZ3RoIC0gMTsgaSA+PSAwOyBpIC09IDEpIHtcclxuICAgICAgICBpZiAoaXRlbXNbaV0/LmNoYXRJZCAhPT0gY2hhdElkKSBjb250aW51ZVxyXG4gICAgICAgIGl0ZW1zLnNwbGljZShpLCAxKVxyXG4gICAgICAgIHJlbW92ZWQgKz0gMVxyXG4gICAgICB9XHJcbiAgICAgIGlmIChyZW1vdmVkID4gMCkgcGVyc2lzdCgpXHJcbiAgICAgIHJldHVybiByZW1vdmVkXHJcbiAgICB9LFxyXG5cclxuICAgIGxpc3QoY2hhdElkPzogc3RyaW5nKTogR2FwW10ge1xyXG4gICAgICBjb25zdCBvdXQgPSBjaGF0SWQgPT09IHVuZGVmaW5lZCA/IFsuLi5pdGVtc10gOiBpdGVtcy5maWx0ZXIoKGdhcCkgPT4gZ2FwLmNoYXRJZCA9PT0gY2hhdElkKVxyXG4gICAgICByZXR1cm4gb3V0LnNvcnQoKGEsIGIpID0+IGEuYXQgLSBiLmF0KVxyXG4gICAgfSxcclxuICB9XHJcbn1cclxuIiwgIi8vIEx1bWEgXHUwMEI3IGZlZWQgXHU1QjU4XHU1MEE4XHVGRjFBXHU2Mzg4XHU2NzQzXHU0RjFBXHU4QkREXHU3Njg0XHU1MTY4XHU5MUNGXHU0RThCXHU0RUY2XHVGRjBDXHU2MzA5XHU1OTI5XHU1MjA2XHU3MjQ3IGFwcGVuZC1vbmx5XHVGRjA4XHU2NzJDXHU1QzQyXHU0RTBEXHU0RjlEXHU4RDU2IERTSCAvIE9uZUJvdFx1RkYwOVxyXG4vL1xyXG4vLyBcdThCQkVcdThCQTFcdTg5QzFcdTMwMEFRUSBcdTZEODhcdTYwNkZcdTYzQTVcdTY1MzZcdTRFMEVcdTVCNThcdTUwQThcdTY3M0FcdTUyMzZcdTMwMEJcdTAwQTdcdTRFMDlcdUZGMUFcclxuLy8gICAtIFx1NEUwMFx1ODg0Q1x1NEUwMFx1Njc2MSBKU09OXHVGRjBDXHU4NDNEXHU1NzI4IDxkYXRhRGlyPi9mZWVkL1lZWVktTU0tREQuanNvbmxcdUZGMENcdTYzMDlcdTUxOTlcdTUxNjVcdTY1RjZcdTUyM0JcdTUyMDZcdTcyNDdcdUZGMUJcclxuLy8gICAtIFx1ODQzRFx1NzZEOFx1OTg3QVx1NUU4Rlx1NjYyRlx1NTIzMFx1OEZCRVx1OTg3QVx1NUU4Rlx1RkYwQ1x1OEJGQlx1NTNENlx1N0FFRlx1NEUwMFx1NUY4Qlx1NjMwOSBhdCBcdTYzOTJcdTVFOEZcdUZGMDhcdTU2REVcdTg4NjVcdTRGMUFcdTYzRDJcdTUxNjVcdTY2RjRcdTY1RTlcdTc2ODRcdTZEODhcdTYwNkZcdUZGMDlcdUZGMUJcclxuLy8gICAtIFx1NUU0Mlx1N0I0OSBrZXkgPSBjaGF0SWQgKyAnIycgKyAobWlkIHx8IHNlcSB8fCBzaGExKGF0fHVpZHx0ZXh0KSlcdUZGMENcdTU2REVcdTg4NjVcdTRFMEVcdTVCOUVcdTY1RjZcdTZENDFcdTVGQzVcdTcxMzZcdTkxQ0RcdTUzRTBcdUZGMUJcclxuLy8gICAtIFx1NTE4NVx1NUI1OFx1N0YxM1x1NTFCMlx1NjI3OVx1OTFDRlx1NTE5OVx1RkYwODIwMG1zIFx1NjIxNiA1MCBcdTY3NjFcdUZGMDlcdUZGMENmbHVzaCBcdThEMjNcdTRFRkJcdTRFQTRcdTdFRDlcdTVCQkZcdTRFM0JcdTc1MUZcdTU0N0RcdTU0NjhcdTY3MUZcdUZGMENcdTRFMERcdTYzMDIgcHJvY2Vzcy5vbignZXhpdCcpXHVGRjFCXHJcbi8vICAgLSBcdTU0MkZcdTUyQThcdTY1RjZcdTdFRDlcdTMwMENcdTZDQTFcdTY3MDlcdTYzNjJcdTg4NENcdTdFRDNcdTVDM0VcdTMwMERcdTc2ODRcdTUyMDZcdTcyNDdcdTg4NjVcdTRFMDBcdTRFMkEgJ1xcbidcdUZGMENcdTkwN0ZcdTUxNERcdTVEMjlcdTZFODNcdTc1NTlcdTRFMEJcdTc2ODRcdTUzNEFcdTg4NENcdTU0MUVcdTYzODlcdTkxQ0RcdTU0MkZcdTU0MEVcdTc2ODRcdTdCMkNcdTRFMDBcdTY3NjFcdThCQjBcdTVGNTVcdUZGMUJcclxuLy8gICAtIFx1NTM1NVx1OEZEQlx1N0EwQlx1NTE5OVx1NTA0N1x1OEJCRVx1RkYxQVx1NTkxQVx1NUI5RVx1NEY4Qlx1NEYxQVx1NjQ5RVx1NUU0Mlx1N0I0OVx1N0QyMlx1NUYxNVx1RkYwQ1x1NjcyQ1x1NUM0Mlx1NEUwRFx1NTA1QVx1NTIwNlx1NUUwM1x1NUYwRlx1MzAwMlxyXG5cclxuaW1wb3J0IHsgY3JlYXRlSGFzaCB9IGZyb20gJ25vZGU6Y3J5cHRvJ1xyXG5pbXBvcnQge1xyXG4gIGNsb3NlU3luYyxcclxuICBta2RpclN5bmMsXHJcbiAgb3BlblN5bmMsXHJcbiAgcmVhZEZpbGVTeW5jLFxyXG4gIHJlYWRkaXJTeW5jLFxyXG4gIHJlYWRTeW5jLFxyXG4gIHJlbmFtZVN5bmMsXHJcbiAgc3RhdFN5bmMsXHJcbiAgdW5saW5rU3luYyxcclxuICB3cml0ZUZpbGVTeW5jLFxyXG4gIHdyaXRlU3luYyxcclxufSBmcm9tICdub2RlOmZzJ1xyXG5pbXBvcnQgeyBhcHBlbmRGaWxlIH0gZnJvbSAnbm9kZTpmcy9wcm9taXNlcydcclxuaW1wb3J0IHsgam9pbiB9IGZyb20gJ25vZGU6cGF0aCdcclxuXHJcbmltcG9ydCB0eXBlIHsgTG9nU2luayB9IGZyb20gJy4uL2NvcmUvbG9nZ2VyLmpzJ1xyXG5pbXBvcnQgdHlwZSB7IEZlZWRSZWNvcmQgfSBmcm9tICcuL3R5cGVzLmpzJ1xyXG5cclxuLyoqIFx1NjVFNVx1NTIwNlx1NzI0N1x1NjU4N1x1NEVGNlx1NTQwRFx1RkYxQWZlZWQvWVlZWS1NTS1ERC5qc29ubFx1MzAwMiAqL1xyXG5jb25zdCBTSEFSRF9QQVRURVJOID0gL15cXGR7NH0tXFxkezJ9LVxcZHsyfVxcLmpzb25sJC9cclxuXHJcbi8qKiBcdTU0MkZcdTUyQThcdTY1RjZcdTkxQ0RcdTVFRkFcdTVFNDJcdTdCNDlcdTdEMjJcdTVGMTVcdTU2REVcdTY1M0VcdTc2ODRcdTY3MDBcdThGRDFcdTU5MjlcdTY1NzBcdTMwMDIgKi9cclxuY29uc3QgSU5ERVhfREFZUyA9IDJcclxuXHJcbi8qKiBcdThCRkJcdTUzRDZcdTY1RjZcdTdCNUJcdTkwMDlcdTc1MjhcdTc2ODRcdTRFMDBcdTdFQzRcdTY3NjFcdTRFRjZcdUZGMDhcdTUxNjhcdTkwRThcdTUzRUZcdTkwMDlcdUZGMENcdTkwRkRcdTdFRDlcdTVDMzFcdTY2MkZcdTRFQTRcdTk2QzZcdUZGMDlcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBSZWFkT3B0aW9ucyB7XHJcbiAgLyoqIFx1OEQ3N1x1NTlDQlx1NEU4Qlx1NEVGNlx1NjVGNlx1OTVGNFx1RkYwOFx1NTQyQlx1RkYwOVx1MzAwMiAqL1xyXG4gIGZyb21BdD86IG51bWJlclxyXG4gIC8qKiBcdTdFRDNcdTY3NUZcdTRFOEJcdTRFRjZcdTY1RjZcdTk1RjRcdUZGMDhcdTU0MkJcdUZGMDlcdTMwMDIgKi9cclxuICB0b0F0PzogbnVtYmVyXHJcbiAgLyoqIFx1NTNFQVx1NTNENlx1NjMwOSBhdCBcdTUzNDdcdTVFOEZcdTU0MEVcdTc2ODRcdTY3MDBcdTU0MEUgbGltaXQgXHU2NzYxXHVGRjA4XHU1MzczXHUzMDBDXHU2NzAwXHU4RkQxIE4gXHU2NzYxXHUzMDBEXHVGRjA5XHUzMDAyICovXHJcbiAgbGltaXQ/OiBudW1iZXJcclxufVxyXG5cclxuLyoqIGZlZWQgXHU1MUZBXHU1M0UzXHVGRjFBXHU1MTk5XHU1MTY1XHUzMDAxXHU4QkZCXHU1M0Q2XHUzMDAxXHU2NEE0XHU1NkRFXHU1ODkzXHU3ODkxXHUzMDAxXHU1MjM3XHU3NkQ4XHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgRmVlZCB7XHJcbiAgLyoqIFx1NUI5RVx1NjVGNlx1OERFRlx1NUY4NFx1RkYxQVx1NTNCQlx1OTFDRFx1NTQwRVx1OEZEQlx1N0YxM1x1NTFCMlx1RkYwQ1x1OEZENFx1NTZERVx1NjVCMFx1NTg5RVx1Njc2MVx1NjU3MFx1RkYwOFx1NUU0Mlx1N0I0OVx1NTQ3RFx1NEUyRFx1NEUwRFx1OEJBMVx1RkYwOVx1MzAwMiAqL1xyXG4gIGFwcGVuZChyZWNzOiBGZWVkUmVjb3JkW10pOiBudW1iZXJcclxuICAvKiogXHU1NkRFXHU4ODY1XHU4REVGXHU1Rjg0XHVGRjFBXHU1NDBDXHU0RTBBXHVGRjBDXHU4QkVEXHU0RTQ5XHU0RTBBXHU1RjNBXHU4QzAzXHUzMDBDXHU1REYyXHU3RUNGXHU2NzA5XHU1QzMxXHU4REYzXHU4RkM3XHUzMDBEXHUzMDAyICovXHJcbiAgYXBwZW5kSWZBYnNlbnQocmVjczogRmVlZFJlY29yZFtdKTogbnVtYmVyXHJcbiAgLyoqIFx1NjMwOVx1NEYxQVx1OEJERFx1OEJGQlx1NTNENlx1RkYxQVx1NTNFQVx1NjMwOSBjaGF0SWQgXHU4RkM3XHU2RUU0XHVGRjBDXHU4RjkzXHU1MUZBXHU0RTAwXHU1RjhCXHU2MzA5IGF0IFx1NTM0N1x1NUU4Rlx1MzAwMiAqL1xyXG4gIHJlYWQoY2hhdElkOiBzdHJpbmcsIG9wdHM/OiBSZWFkT3B0aW9ucyk6IEZlZWRSZWNvcmRbXVxyXG4gIC8qKiBcdTY0QTRcdTU2REVcdTU4OTNcdTc4OTFcdUZGMUFcdTYyOEFcdThCRTVcdTRGMUFcdThCRERcdThCRTUgbWlkIFx1NzY4NFx1ODg0Q1x1NjUzOVx1NjIxMCByZWNhbGxlZDp0cnVlXHVGRjBDXHU1MzlGXHU2NTg3XHU0RkREXHU3NTU5XHVGRjFCXHU2MjdFXHU0RTBEXHU1MjMwXHU4RkQ0XHU1NkRFIGZhbHNlXHUzMDAyICovXHJcbiAgbWFya1JlY2FsbGVkKGNoYXRJZDogc3RyaW5nLCBtaWQ6IHN0cmluZyk6IGJvb2xlYW5cclxuICAvKiogXHU2MzA5XHU0RjFBXHU4QkREXHU2RTA1XHU5NjY0XHVGRjFBXHU5MUNEXHU1MTk5XHU2NUU1XHU1MjA2XHU3MjQ3XHU1MjU0XHU5NjY0XHU4QkU1XHU0RjFBXHU4QkREXHU3Njg0XHU4ODRDXHVGRjA4XHU1MTQ4XHU1MTk5XHU0RTM0XHU2NUY2XHU2NTg3XHU0RUY2XHU1MThEXHU2NTM5XHU1NDBEXHVGRjA5XHVGRjBDXHU4RkQ0XHU1NkRFXHU1MjIwXHU5NjY0XHU2NzYxXHU2NTcwXHUzMDAyICovXHJcbiAgcmVtb3ZlQ2hhdChjaGF0SWQ6IHN0cmluZyk6IFByb21pc2U8bnVtYmVyPlxyXG4gIC8qKiBcdTYyOEFcdTdGMTNcdTUxQjJcdTUxNjhcdTkwRThcdTg0M0RcdTc2RDhcdUZGMDhcdTVFNzZcdTUzRDFcdThDMDNcdTc1MjhcdTgxRUFcdTUyQThcdTYzOTJcdTk2MUZcdUZGMENcdTdCNDlcdTc2ODRcdTY2MkZcdTk2MUZcdTUyMTdcdTVDM0VcdUZGMDlcdTMwMDIgKi9cclxuICBmbHVzaCgpOiBQcm9taXNlPHZvaWQ+XHJcbiAgLyoqIFx1OEZEMFx1ODg0Q1x1NjVGNlx1NEY1M1x1NjhDMFx1NjU3MFx1NUI1N1x1RkYxQVx1OEJGQlx1NTNENlx1OTA0N1x1NTIzMFx1NzY4NFx1NTc0Rlx1ODg0Q1x1NjU3MFx1MzAwMVx1NjcyQVx1ODQzRFx1NzZEOFx1Njc2MVx1NjU3MFx1MzAwMVx1NjVFNVx1NTIwNlx1NzI0N1x1NEUyQVx1NjU3MFx1MzAwMiAqL1xyXG4gIHN0YXRzKCk6IHsgYmFkTGluZXM6IG51bWJlcjsgYnVmZmVyZWQ6IG51bWJlcjsgZmlsZXM6IG51bWJlciB9XHJcbiAgLyoqIFx1NTA1Q1x1NUI5QVx1NjVGNlx1NTY2OFx1NUU3Nlx1NUYzQVx1NTIzNiBmbHVzaFx1RkYwQ1x1NEU0Qlx1NTQwRVx1NEUwRFx1NTE4RFx1NTE5OVx1NzZEOFx1MzAwMiAqL1xyXG4gIGNsb3NlKCk6IFByb21pc2U8dm9pZD5cclxufVxyXG5cclxuLyoqIFx1NjI1M1x1NUYwMCBmZWVkIFx1OTcwMFx1ODk4MVx1NzY4NFx1NEY5RFx1OEQ1Nlx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIE9wZW5GZWVkT3B0aW9ucyB7XHJcbiAgLyoqIFx1NjNEMlx1NEVGNlx1NjU3MFx1NjM2RVx1NjgzOVx1NzZFRVx1NUY1NVx1RkYxQlx1NjVFNVx1NTIwNlx1NzI0N1x1NUI5RVx1OTY0NVx1ODQzRFx1NTcyOCA8ZGF0YURpcj4vZmVlZC8gXHU0RTBCXHUzMDAyICovXHJcbiAgZGF0YURpcjogc3RyaW5nXHJcbiAgLyoqIFx1NTNENlx1NUY1M1x1NTI0RFx1NjVGNlx1NTIzQlx1RkYwQ1x1OUVEOFx1OEJBNCBEYXRlLm5vd1x1RkYxQlx1NkQ0Qlx1OEJENVx1NkNFOFx1NTE2NVx1NTA0N1x1NjVGNlx1OTQ5Rlx1RkYwOFx1NTIwNlx1NzI0N1x1NjVFNVx1NjcxRlx1MzAwMVx1NEZERFx1NzU1OVx1NjcxRlx1OTBGRFx1OTc2MFx1NUI4M1x1RkYwOVx1MzAwMiAqL1xyXG4gIG5vdz86ICgpID0+IG51bWJlclxyXG4gIC8qKiBcdTVCOUFcdTY1RjZcdTUyMzdcdTc2RDhcdTk1RjRcdTk2OTRcdUZGMDhtc1x1RkYwOVx1RkYwQ1x1OUVEOFx1OEJBNCAyMDBcdTMwMDIgKi9cclxuICBmbHVzaEludGVydmFsTXM/OiBudW1iZXJcclxuICAvKiogXHU3RjEzXHU1MUIyXHU1MjMwXHU1OTFBXHU1QzExXHU2NzYxXHU3QUNCXHU1MzczXHU1MjM3XHU3NkQ4XHVGRjBDXHU5RUQ4XHU4QkE0IDUwXHUzMDAyICovXHJcbiAgZmx1c2hUaHJlc2hvbGQ/OiBudW1iZXJcclxuICAvKiogXHU2NUU1XHU1MjA2XHU3MjQ3XHU0RkREXHU3NTU5XHU1OTI5XHU2NTcwXHVGRjBDXHU5RUQ4XHU4QkE0IDMwXHVGRjFCXHU4RDg1XHU2NzFGXHU1NzI4XHU1NDJGXHU1MkE4XHU1NDhDXHU4REU4XHU1OTI5XHU2NUY2XHU1MjIwXHU5NjY0XHUzMDAyICovXHJcbiAgcmV0ZW50aW9uRGF5cz86IG51bWJlclxyXG4gIC8qKiBcdTY1RTVcdTVGRDdcdTUxRkFcdTUzRTNcdUZGMUFcdTUyMzdcdTc2RDhcdTU5MzFcdThEMjVcdTMwMDFcdTZFMDVcdTc0MDZcdTU5MzFcdThEMjVcdTY1RjZcdTU0NEFcdThCNjZcdTMwMDIgKi9cclxuICBsb2c/OiBMb2dTaW5rXHJcbn1cclxuXHJcbi8qKiBcdTdGMTNcdTUxQjJcdTkxQ0NcdTc2ODRcdTRFMDBcdTY3NjFcdUZGMUFcdTVFMjZcdTRFMEFcdTUxOTlcdTUxNjVcdTVGNTNcdTU5MjlcdUZGMENcdTRGRERcdThCQzFcdThERThcdTU5MjkgZmx1c2ggXHU0RUNEXHU4MEZEXHU1MjA2XHU1MjMwXHU2QjYzXHU3ODZFXHU1MjA2XHU3MjQ3XHUzMDAyICovXHJcbmludGVyZmFjZSBQZW5kaW5nIHtcclxuICByZWM6IEZlZWRSZWNvcmRcclxuICBkYXk6IHN0cmluZ1xyXG59XHJcblxyXG4vKipcclxuICogXHU1RTQyXHU3QjQ5XHU5NTJFXHVGRjFBY2hhdElkICsgJyMnICsgKG1pZCB8fCBzZXEgfHwgc2hhMShhdHx1aWR8dGV4dCkpXHUzMDAyXHJcbiAqIFx1NEUwOVx1N0VBN1x1NTZERVx1OTAwMFx1NEZERFx1OEJDMVx1MzAwQ21pZCBcdTdGM0FcdTU5MzFcdTkwMDAgc2VxXHVGRjBDXHU0RTI0XHU4MDA1XHU5MEZEXHU3RjNBXHU1OTMxXHU5MDAwXHU1MTg1XHU1QkI5XHU1NEM4XHU1RTBDXHUzMDBEXHUzMDAyXHJcbiAqIEBwYXJhbSByZWMgZmVlZCBcdThCQjBcdTVGNTVcdTMwMDJcclxuICogQHJldHVybnMgXHU1RTQyXHU3QjQ5XHU5NTJFXHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gaWRlbXBvdGVuY3lLZXkocmVjOiBGZWVkUmVjb3JkKTogc3RyaW5nIHtcclxuICBjb25zdCBpZCA9XHJcbiAgICByZWMubWlkIHx8XHJcbiAgICAocmVjLnNlcSAhPT0gbnVsbCA/IFN0cmluZyhyZWMuc2VxKSA6IGNyZWF0ZUhhc2goJ3NoYTEnKS51cGRhdGUoYCR7cmVjLmF0fXwke3JlYy51aWR9fCR7cmVjLnRleHR9YCkuZGlnZXN0KCdoZXgnKSlcclxuICByZXR1cm4gYCR7cmVjLmNoYXRJZH0jJHtpZH1gXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTYyOEFcdTZCRUJcdTc5RDJcdTY1RjZcdTk1RjRcdTYyMzNcdTY4M0NcdTVGMEZcdTUzMTZcdTYyMTBcdTY3MkNcdTU3MzBcdTY1RTVcdTY3MUZcdUZGMDh5eXl5LU1NLWRkXHVGRjA5XHVGRjBDXHU1MjA2XHU3MjQ3XHU2NTg3XHU0RUY2XHU1NDBEXHU3NTI4XHUzMDAyXHJcbiAqIEBwYXJhbSB0cyBcdTZCRUJcdTc5RDJcdTY1RjZcdTk1RjRcdTYyMzNcdTMwMDJcclxuICogQHJldHVybnMgXHU2NzJDXHU1NzMwXHU2NUU1XHU2NzFGXHU1QjU3XHU3QjI2XHU0RTMyXHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiBkYXlLZXkodHM6IG51bWJlcik6IHN0cmluZyB7XHJcbiAgY29uc3QgZCA9IG5ldyBEYXRlKHRzKVxyXG4gIGNvbnN0IHBhZCA9IChuOiBudW1iZXIpOiBzdHJpbmcgPT4gU3RyaW5nKG4pLnBhZFN0YXJ0KDIsICcwJylcclxuICByZXR1cm4gYCR7ZC5nZXRGdWxsWWVhcigpfS0ke3BhZChkLmdldE1vbnRoKCkgKyAxKX0tJHtwYWQoZC5nZXREYXRlKCkpfWBcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1ODlFM1x1Njc5MFx1NEUwMFx1ODg0QyBKU09OTFx1RkYxQlx1N0E3QVx1ODg0Q1x1OEZENFx1NTZERSBudWxsIFx1NEUxNFx1NEUwRFx1N0I5N1x1NTc0Rlx1ODg0Q1x1RkYwQ1x1N0VEM1x1Njc4NFx1NEUwRFx1NUJGOVx1OEZENFx1NTZERSBudWxsIFx1NEUxNFx1N0I5N1x1NTc0Rlx1ODg0Q1x1MzAwMlxyXG4gKiBAcGFyYW0gbGluZSBcdTRFMDBcdTg4NENcdTUzOUZcdTY1ODdcdTMwMDJcclxuICogQHJldHVybnMgXHU4QkIwXHU1RjU1XHU2MjE2IG51bGxcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIHBhcnNlTGluZShsaW5lOiBzdHJpbmcpOiBGZWVkUmVjb3JkIHwgbnVsbCB7XHJcbiAgaWYgKGxpbmUudHJpbSgpID09PSAnJykgcmV0dXJuIG51bGxcclxuICB0cnkge1xyXG4gICAgY29uc3QgdmFsdWUgPSBKU09OLnBhcnNlKGxpbmUpIGFzIEZlZWRSZWNvcmRcclxuICAgIGlmICh2YWx1ZSAmJiB0eXBlb2YgdmFsdWUuY2hhdElkID09PSAnc3RyaW5nJyAmJiB0eXBlb2YgdmFsdWUuYXQgPT09ICdudW1iZXInKSByZXR1cm4gdmFsdWVcclxuICB9IGNhdGNoIHtcclxuICAgIC8vIFx1NTM0QVx1ODg0Q1x1NTE5OVx1NTE2NVx1NjYyRlx1NUQyOVx1NkU4M1x1NTQwRVx1NzY4NFx1NkI2M1x1NUUzOFx1NzNCMFx1OEM2MVx1RkYwQ1x1NEVBNFx1N0VEOVx1OEMwM1x1NzUyOFx1NjVCOVx1OEJBMVx1NjU3MFxyXG4gIH1cclxuICByZXR1cm4gbnVsbFxyXG59XHJcblxyXG4vKipcclxuICogXHU2MjUzXHU1RjAwIGZlZWRcdUZGMUFcdTc4NkVcdTRGRERcdTc2RUVcdTVGNTVcdTVCNThcdTU3MjhcdTMwMDFcdTZFMDVcdTc0MDZcdThEODVcdTY3MUZcdTUyMDZcdTcyNDdcdTMwMDFcdTkxQ0RcdTY1M0VcdTY3MDBcdThGRDFcdTRFMjRcdTU5MjlcdTkxQ0RcdTVFRkFcdTVFNDJcdTdCNDlcdTdEMjJcdTVGMTVcdTMwMDJcclxuICogQHBhcmFtIG9wdGlvbnMgXHU4OUMxIE9wZW5GZWVkT3B0aW9uc1x1MzAwMlxyXG4gKiBAcmV0dXJucyBmZWVkIFx1NTFGQVx1NTNFM1x1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIG9wZW5GZWVkKG9wdGlvbnM6IE9wZW5GZWVkT3B0aW9ucyk6IEZlZWQge1xyXG4gIGNvbnN0IG5vdyA9IG9wdGlvbnMubm93ID8/IERhdGUubm93XHJcbiAgY29uc3QgZmx1c2hJbnRlcnZhbE1zID0gb3B0aW9ucy5mbHVzaEludGVydmFsTXMgPz8gMjAwXHJcbiAgY29uc3QgZmx1c2hUaHJlc2hvbGQgPSBvcHRpb25zLmZsdXNoVGhyZXNob2xkID8/IDUwXHJcbiAgY29uc3QgcmV0ZW50aW9uRGF5cyA9IE1hdGgubWF4KDEsIG9wdGlvbnMucmV0ZW50aW9uRGF5cyA/PyAzMClcclxuICBjb25zdCBsb2cgPSBvcHRpb25zLmxvZ1xyXG4gIGNvbnN0IGZlZWREaXIgPSBqb2luKG9wdGlvbnMuZGF0YURpciwgJ2ZlZWQnKVxyXG4gIG1rZGlyU3luYyhmZWVkRGlyLCB7IHJlY3Vyc2l2ZTogdHJ1ZSB9KVxyXG5cclxuICAvKiogXHU1RTQyXHU3QjQ5XHU3RDIyXHU1RjE1XHVGRjFBXHU1M0VBXHU0RkREXHU3NTU5XHU2NzAwXHU4RkQxXHU0RTI0XHU1OTI5XHU3Njg0IGtleVx1RkYwQ1x1NTQyRlx1NTJBOFx1NjVGNlx1OTFDRFx1NjUzRVx1OTFDRFx1NUVGQVx1MzAwMiAqL1xyXG4gIGNvbnN0IGluZGV4ID0gbmV3IFNldDxzdHJpbmc+KClcclxuICAvKiogXHU1Rjg1XHU1MTk5XHU3RjEzXHU1MUIyXHUzMDAyICovXHJcbiAgY29uc3QgYnVmZmVyOiBQZW5kaW5nW10gPSBbXVxyXG4gIC8qKiBcdTZCNjNcdTU3MjhcdTUxOTlcdTUxNjVcdTc4QzFcdTc2RDhcdTc2ODRcdTRFMDBcdTYyNzlcdUZGMDhcdThCRkJcdTUzRDZcdTY1RjZcdTg5ODFcdTU0MDhcdTVFNzZcdUZGMENcdTkwN0ZcdTUxNERcdTUyMUEgZmx1c2ggXHU1QzMxXHUzMDBDXHU2RDg4XHU1OTMxXHUzMDBEXHVGRjA5XHUzMDAyICovXHJcbiAgY29uc3QgaW5mbGlnaHQ6IEZlZWRSZWNvcmRbXSA9IFtdXHJcbiAgLyoqIFx1OEJGQlx1NTNENlx1NjVGNlx1OTA0N1x1NTIzMFx1NzY4NFx1NTc0Rlx1ODg0Q1x1RkYwOGZpbGUjbGluZSBcdTUzQkJcdTkxQ0RcdUZGMENcdTkxQ0RcdTU5MEQgcmVhZCBcdTRFMERcdTkxQ0RcdTU5MERcdThCQTFcdTY1NzBcdUZGMDlcdTMwMDIgKi9cclxuICBjb25zdCBiYWRLZXlzID0gbmV3IFNldDxzdHJpbmc+KClcclxuICAvKiogXHU1MTk5XHU1MTY1XHU5MDE0XHU0RTJEXHU4OEFCXHU2NEE0XHU1NkRFXHU3Njg0XHU4QkIwXHU1RjU1XHVGRjBDXHU3QjQ5XHU4RkQ5XHU2Mjc5XHU1MTk5XHU1QjhDXHU1MThEXHU4ODY1XHU1ODkzXHU3ODkxXHUzMDAyICovXHJcbiAgY29uc3QgcGVuZGluZ1JlY2FsbCA9IG5ldyBNYXA8c3RyaW5nLCB7IGNoYXRJZDogc3RyaW5nOyBtaWQ6IHN0cmluZyB9PigpXHJcbiAgLyoqIFx1NTE5OVx1NzZEOFx1OTYxRlx1NTIxN1x1RkYxQVx1NjI0MFx1NjcwOVx1NjI3OVx1NkIyMVx1NEUzMlx1ODg0Q1x1NjI2N1x1ODg0Q1x1RkYwQ1x1NEZERFx1OEJDMVx1ODQzRFx1NzZEOFx1OTg3QVx1NUU4Rlx1MzAwMiAqL1xyXG4gIGxldCB3cml0aW5nOiBQcm9taXNlPHZvaWQ+ID0gUHJvbWlzZS5yZXNvbHZlKClcclxuICAvKiogXHU1QjlBXHU2NUY2XHU1MjM3XHU3NkQ4XHU1M0U1XHU2N0M0XHUzMDAyICovXHJcbiAgbGV0IHRpbWVyOiBSZXR1cm5UeXBlPHR5cGVvZiBzZXRUaW1lb3V0PiB8IG51bGwgPSBudWxsXHJcbiAgbGV0IGNsb3NlZCA9IGZhbHNlXHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NTIxN1x1NTFGQVx1NUY1M1x1NTI0RFx1NjI0MFx1NjcwOVx1NjVFNVx1NTIwNlx1NzI0N1x1NjU4N1x1NEVGNlx1NTQwRFx1RkYwOFx1NTM0N1x1NUU4RiA9IFx1NjVGNlx1OTVGNFx1NTM0N1x1NUU4Rlx1RkYwOVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjU4N1x1NEVGNlx1NTQwRFx1NjU3MFx1N0VDNFx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIHNoYXJkTmFtZXMoKTogc3RyaW5nW10ge1xyXG4gICAgdHJ5IHtcclxuICAgICAgcmV0dXJuIHJlYWRkaXJTeW5jKGZlZWREaXIpXHJcbiAgICAgICAgLmZpbHRlcigobmFtZSkgPT4gU0hBUkRfUEFUVEVSTi50ZXN0KG5hbWUpKVxyXG4gICAgICAgIC5zb3J0KClcclxuICAgIH0gY2F0Y2gge1xyXG4gICAgICByZXR1cm4gW11cclxuICAgIH1cclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1OEJGQlx1NEUwMFx1NEUyQVx1NjVFNVx1NTIwNlx1NzI0N1x1NzY4NFx1NTE2OFx1OTBFOFx1ODg0Q1x1RkYwOFx1OEJGQlx1NEUwRFx1NTIzMFx1NUMzMVx1NUY1M1x1N0E3QVx1NjU4N1x1NEVGNlx1RkYwOVx1MzAwMlxyXG4gICAqIEBwYXJhbSBuYW1lIFx1NTIwNlx1NzI0N1x1NjU4N1x1NEVGNlx1NTQwRFx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1ODg0Q1x1NjU3MFx1N0VDNFx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIHJlYWRTaGFyZChuYW1lOiBzdHJpbmcpOiBzdHJpbmdbXSB7XHJcbiAgICB0cnkge1xyXG4gICAgICByZXR1cm4gcmVhZEZpbGVTeW5jKGpvaW4oZmVlZERpciwgbmFtZSksICd1dGY4Jykuc3BsaXQoJ1xcbicpXHJcbiAgICB9IGNhdGNoIHtcclxuICAgICAgcmV0dXJuIFtdXHJcbiAgICB9XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTRGRERcdThCQzFcdTUyMDZcdTcyNDdcdTRFRTVcdTYzNjJcdTg4NENcdTdFRDNcdTVDM0VcdUZGMUFcdTVEMjlcdTZFODNcdTUzRUZcdTgwRkRcdTc1NTlcdTRFMEJcdTZDQTFcdTY3MDlcdTYzNjJcdTg4NENcdTc2ODRcdTUzNEFcdTg4NENcdUZGMENcdTkxQ0RcdTU0MkZcdTU0MEVcdTY1QjBcdThCQjBcdTVGNTVcdTRGMUFcdTc2RjRcdTYzQTVcdTdDOThcdTU3MjhcdTVCODNcdTU0MEVcdTk3NjJcdUZGMENcclxuICAgKiBcdThGREVcdTVFMjZcdTYyOEFcdTkxQ0RcdTU0MkZcdTU0MEVcdTc2ODRcdTdCMkNcdTRFMDBcdTY3NjFcdTRFNUZcdTUzRDhcdTYyMTBcdTU3NEZcdTg4NENcdTgwMENcdTZDMzhcdTRFNDVcdTRFMjJcdTU5MzFcdTMwMDJcdThGRDlcdTkxQ0NcdTUzRUFcdTg4NjVcdTRFMDBcdTRFMkEgJ1xcbidcdUZGMENcdTRFMERcdTY1MzlcdTUyQThcdTRFRkJcdTRGNTVcdTVERjJcdTY3MDlcdTUxODVcdTVCQjlcdTMwMDJcclxuICAgKiBAcGFyYW0gbmFtZSBcdTUyMDZcdTcyNDdcdTY1ODdcdTRFRjZcdTU0MERcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBlbnN1cmVUcmFpbGluZ05ld2xpbmUobmFtZTogc3RyaW5nKTogdm9pZCB7XHJcbiAgICBjb25zdCBwYXRoID0gam9pbihmZWVkRGlyLCBuYW1lKVxyXG4gICAgbGV0IGZkOiBudW1iZXIgfCBudWxsID0gbnVsbFxyXG4gICAgdHJ5IHtcclxuICAgICAgY29uc3Qgc2l6ZSA9IHN0YXRTeW5jKHBhdGgpLnNpemVcclxuICAgICAgaWYgKHNpemUgPT09IDApIHJldHVyblxyXG4gICAgICBmZCA9IG9wZW5TeW5jKHBhdGgsICdyKycpXHJcbiAgICAgIGNvbnN0IGxhc3QgPSBCdWZmZXIuYWxsb2MoMSlcclxuICAgICAgcmVhZFN5bmMoZmQsIGxhc3QsIDAsIDEsIHNpemUgLSAxKVxyXG4gICAgICBpZiAobGFzdFswXSA9PT0gMHgwYSkgcmV0dXJuXHJcbiAgICAgIHdyaXRlU3luYyhmZCwgJ1xcbicsIHNpemUpXHJcbiAgICAgIGxvZz8ud2FybihgZmVlZCBcdTUyMDZcdTcyNDcgJHtuYW1lfSBcdTY3MkJcdTVDM0VcdTdGM0FcdTYzNjJcdTg4NENcdUZGMDhcdTc1OTFcdTRGM0NcdTVEMjlcdTZFODNcdTUzNEFcdTg4NENcdUZGMDlcdUZGMENcdTVERjJcdTg4NjVcdTYzNjJcdTg4NENcdTk2OTRcdTc5QkJcdUZGMENcdThCRkJcdTUzRDZcdTY1RjZcdTRGMUFcdThERjNcdThGQzdcdThCRTVcdTg4NENgKVxyXG4gICAgfSBjYXRjaCAoZXJyKSB7XHJcbiAgICAgIGxvZz8ud2FybihgZmVlZCBcdTUyMDZcdTcyNDdcdTg4NjVcdTYzNjJcdTg4NENcdTU5MzFcdThEMjVcdUZGMUEke25hbWV9ICR7ZXJyIGluc3RhbmNlb2YgRXJyb3IgPyBlcnIubWVzc2FnZSA6IFN0cmluZyhlcnIpfWApXHJcbiAgICB9IGZpbmFsbHkge1xyXG4gICAgICBpZiAoZmQgIT09IG51bGwpIGNsb3NlU3luYyhmZClcclxuICAgIH1cclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NTIyMFx1OTY2NFx1OEQ4NVx1OEZDN1x1NEZERFx1NzU1OVx1NjcxRlx1NzY4NFx1NjVFNVx1NTIwNlx1NzI0N1x1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIGNsZWFudXAoKTogdm9pZCB7XHJcbiAgICBjb25zdCBrZWVwID0gbmV3IFNldDxzdHJpbmc+KClcclxuICAgIGZvciAobGV0IGkgPSAwOyBpIDwgcmV0ZW50aW9uRGF5czsgaSArPSAxKSBrZWVwLmFkZChkYXlLZXkobm93KCkgLSBpICogODZfNDAwXzAwMCkpXHJcbiAgICBmb3IgKGNvbnN0IG5hbWUgb2Ygc2hhcmROYW1lcygpKSB7XHJcbiAgICAgIGlmIChrZWVwLmhhcyhuYW1lLnNsaWNlKDAsIDEwKSkpIGNvbnRpbnVlXHJcbiAgICAgIHRyeSB7XHJcbiAgICAgICAgdW5saW5rU3luYyhqb2luKGZlZWREaXIsIG5hbWUpKVxyXG4gICAgICB9IGNhdGNoIHtcclxuICAgICAgICBsb2c/Lndhcm4oYGZlZWQgXHU1MjA2XHU3MjQ3XHU1MjIwXHU5NjY0XHU1OTMxXHU4RDI1XHVGRjBDXHU0RkREXHU3NTU5XHVGRjFBJHtuYW1lfWApXHJcbiAgICAgIH1cclxuICAgIH1cclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1OTFDRFx1NjUzRVx1NjcwMFx1OEZEMVx1NEUyNFx1NTkyOVx1NzY4NFx1NTIwNlx1NzI0N1x1RkYwQ1x1OTFDRFx1NUVGQVx1NUU0Mlx1N0I0OVx1N0QyMlx1NUYxNVx1RkYwOFx1NTc0Rlx1ODg0Q1x1OERGM1x1OEZDN1x1RkYwQ1x1NEUwRFx1NTQ0QVx1OEI2Nlx1NTIzN1x1NUM0Rlx1RkYwOVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIHJlYnVpbGRJbmRleCgpOiB2b2lkIHtcclxuICAgIGNvbnN0IHJlY2VudCA9IG5ldyBTZXQ8c3RyaW5nPigpXHJcbiAgICBmb3IgKGxldCBpID0gMDsgaSA8IElOREVYX0RBWVM7IGkgKz0gMSkgcmVjZW50LmFkZChkYXlLZXkobm93KCkgLSBpICogODZfNDAwXzAwMCkpXHJcbiAgICBmb3IgKGNvbnN0IG5hbWUgb2Ygc2hhcmROYW1lcygpKSB7XHJcbiAgICAgIGlmICghcmVjZW50LmhhcyhuYW1lLnNsaWNlKDAsIDEwKSkpIGNvbnRpbnVlXHJcbiAgICAgIGZvciAoY29uc3QgbGluZSBvZiByZWFkU2hhcmQobmFtZSkpIHtcclxuICAgICAgICBjb25zdCByZWMgPSBwYXJzZUxpbmUobGluZSlcclxuICAgICAgICBpZiAocmVjKSBpbmRleC5hZGQoaWRlbXBvdGVuY3lLZXkocmVjKSlcclxuICAgICAgfVxyXG4gICAgfVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU1NzI4XHU2NUU1XHU1MjA2XHU3MjQ3XHU5MUNDXHU2MjdFXHU1MjMwXHU2N0QwXHU2NzYxXHU2RDg4XHU2MDZGXHU1RTc2XHU2MjhBIHJlY2FsbGVkIFx1NjUzOVx1NjIxMCB0cnVlXHVGRjA4XHU1MTQ4XHU1MTk5XHU0RTM0XHU2NUY2XHU2NTg3XHU0RUY2XHU1MThEXHU2NTM5XHU1NDBEXHVGRjA5XHUzMDAyXHJcbiAgICogQHBhcmFtIGNoYXRJZCBcdTRGMUFcdThCREQgaWRcdTMwMDJcclxuICAgKiBAcGFyYW0gbWlkIFx1NkQ4OFx1NjA2RiBpZFx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjI3RVx1NTIzMFx1NUU3Nlx1NTkwNFx1NzQwNlx1OEZENFx1NTZERSB0cnVlXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gcGF0Y2hTaGFyZChjaGF0SWQ6IHN0cmluZywgbWlkOiBzdHJpbmcpOiBib29sZWFuIHtcclxuICAgIGZvciAoY29uc3QgbmFtZSBvZiBzaGFyZE5hbWVzKCkucmV2ZXJzZSgpKSB7XHJcbiAgICAgIGNvbnN0IHBhdGggPSBqb2luKGZlZWREaXIsIG5hbWUpXHJcbiAgICAgIGxldCB0ZXh0OiBzdHJpbmdcclxuICAgICAgdHJ5IHtcclxuICAgICAgICB0ZXh0ID0gcmVhZEZpbGVTeW5jKHBhdGgsICd1dGY4JylcclxuICAgICAgfSBjYXRjaCB7XHJcbiAgICAgICAgY29udGludWVcclxuICAgICAgfVxyXG4gICAgICBjb25zdCBsaW5lcyA9IHRleHQuc3BsaXQoJ1xcbicpXHJcbiAgICAgIGxldCBoaXQgPSBmYWxzZVxyXG4gICAgICBmb3IgKGxldCBpID0gMDsgaSA8IGxpbmVzLmxlbmd0aDsgaSArPSAxKSB7XHJcbiAgICAgICAgY29uc3QgbGluZSA9IGxpbmVzW2ldXHJcbiAgICAgICAgaWYgKGxpbmUgPT09IHVuZGVmaW5lZCB8fCAhbGluZS5pbmNsdWRlcyhtaWQpKSBjb250aW51ZVxyXG4gICAgICAgIGNvbnN0IHJlYyA9IHBhcnNlTGluZShsaW5lKVxyXG4gICAgICAgIGlmICghcmVjIHx8IHJlYy5jaGF0SWQgIT09IGNoYXRJZCB8fCByZWMubWlkICE9PSBtaWQpIGNvbnRpbnVlXHJcbiAgICAgICAgaWYgKHJlYy5yZWNhbGxlZCkgcmV0dXJuIHRydWVcclxuICAgICAgICBsaW5lc1tpXSA9IEpTT04uc3RyaW5naWZ5KHsgLi4ucmVjLCByZWNhbGxlZDogdHJ1ZSB9KVxyXG4gICAgICAgIGhpdCA9IHRydWVcclxuICAgICAgfVxyXG4gICAgICBpZiAoIWhpdCkgY29udGludWVcclxuICAgICAgdHJ5IHtcclxuICAgICAgICBjb25zdCB0bXAgPSBgJHtwYXRofS50bXAtJHtwcm9jZXNzLnBpZH1gXHJcbiAgICAgICAgd3JpdGVGaWxlU3luYyh0bXAsIGxpbmVzLmpvaW4oJ1xcbicpLCAndXRmOCcpXHJcbiAgICAgICAgcmVuYW1lU3luYyh0bXAsIHBhdGgpXHJcbiAgICAgICAgcmV0dXJuIHRydWVcclxuICAgICAgfSBjYXRjaCAoZXJyKSB7XHJcbiAgICAgICAgbG9nPy53YXJuKGBmZWVkIFx1NjRBNFx1NTZERVx1NTg5M1x1Nzg5MVx1NTE5OVx1NTE2NVx1NTkzMVx1OEQyNVx1RkYxQSR7bmFtZX0gJHtlcnIgaW5zdGFuY2VvZiBFcnJvciA/IGVyci5tZXNzYWdlIDogU3RyaW5nKGVycil9YClcclxuICAgICAgICByZXR1cm4gZmFsc2VcclxuICAgICAgfVxyXG4gICAgfVxyXG4gICAgcmV0dXJuIGZhbHNlXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTUwNUNcdTYzODlcdTVCOUFcdTY1RjZcdTU2NjhcdUZGMDhcdTUyMzdcdTc2RDhcdTUyNERcdTUxNDhcdTUwNUNcdUZGMENcdTkwN0ZcdTUxNERcdTkxQ0RcdTU5MERcdTg5RTZcdTUzRDFcdUZGMDlcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBjbGVhclRpbWVyKCk6IHZvaWQge1xyXG4gICAgaWYgKHRpbWVyID09PSBudWxsKSByZXR1cm5cclxuICAgIGNsZWFyVGltZW91dCh0aW1lcilcclxuICAgIHRpbWVyID0gbnVsbFxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU1Qjg5XHU2MzkyXHU0RTAwXHU2QjIxXHU1QjlBXHU2NUY2XHU1MjM3XHU3NkQ4XHVGRjA4XHU1REYyXHU2NzA5XHU1QjlBXHU2NUY2XHU1NjY4XHU1QzMxXHU0RTBEXHU5MUNEXHU1OTBEXHU1Qjg5XHU2MzkyXHVGRjA5XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gc2NoZWR1bGVGbHVzaCgpOiB2b2lkIHtcclxuICAgIGlmICh0aW1lciAhPT0gbnVsbCkgcmV0dXJuXHJcbiAgICB0aW1lciA9IHNldFRpbWVvdXQoKCkgPT4ge1xyXG4gICAgICB0aW1lciA9IG51bGxcclxuICAgICAgdm9pZCBmbHVzaCgpXHJcbiAgICB9LCBmbHVzaEludGVydmFsTXMpXHJcbiAgICB0aW1lci51bnJlZj8uKClcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NUYwMFx1NEUwMFx1NEUyQVx1NTE5OVx1NjI3OVx1NkIyMVx1RkYxQVx1NTQwQ1x1NkI2NVx1NjI4QVx1N0YxM1x1NTFCMlx1NjMyQVx1NTIzMCBpbmZsaWdodFx1RkYwQ1x1NTE4RFx1NjM5Mlx1OEZEQlx1NEUzMlx1ODg0Q1x1NTE5OVx1NzY4NFx1OTYxRlx1NTIxN1x1MzAwMlxyXG4gICAqIFx1NTQwQ1x1NkI2NVx1NjMyQVx1OEQ3MFx1NzY4NFx1NTk3RFx1NTkwNFx1NjYyRiBzdGF0cygpLmJ1ZmZlcmVkIFx1N0FDQlx1NTIzQlx1NUY1Mlx1OTZGNlx1RkYwQ1x1NkQ0Qlx1OEJENVx1NEUwRVx1OTc2Mlx1Njc3Rlx1OTBGRFx1NEUwRFx1NzUyOFx1N0I0OSBJT1x1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjM5Mlx1OTYxRlx1NUMzRVx1NzY4NCBwcm9taXNlXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gc3RhcnRCYXRjaCgpOiBQcm9taXNlPHZvaWQ+IHtcclxuICAgIGNsZWFyVGltZXIoKVxyXG4gICAgaWYgKGJ1ZmZlci5sZW5ndGggPT09IDApIHJldHVybiB3cml0aW5nXHJcbiAgICBjb25zdCBiYXRjaCA9IGJ1ZmZlci5zcGxpY2UoMCwgYnVmZmVyLmxlbmd0aClcclxuICAgIGZvciAoY29uc3QgaXRlbSBvZiBiYXRjaCkgaW5mbGlnaHQucHVzaChpdGVtLnJlYylcclxuXHJcbiAgICBjb25zdCBieURheSA9IG5ldyBNYXA8c3RyaW5nLCBzdHJpbmdbXT4oKVxyXG4gICAgZm9yIChjb25zdCB7IHJlYywgZGF5IH0gb2YgYmF0Y2gpIHtcclxuICAgICAgY29uc3QgbGluZSA9IEpTT04uc3RyaW5naWZ5KHJlYylcclxuICAgICAgY29uc3QgbGluZXMgPSBieURheS5nZXQoZGF5KVxyXG4gICAgICBpZiAobGluZXMgPT09IHVuZGVmaW5lZCkgYnlEYXkuc2V0KGRheSwgW2xpbmVdKVxyXG4gICAgICBlbHNlIGxpbmVzLnB1c2gobGluZSlcclxuICAgIH1cclxuXHJcbiAgICAvKiogXHU0RTAwXHU2Mjc5XHU1MTk5XHU1QjhDXHVGRjA4XHU2MjEwXHU1MjlGXHU2MjE2XHU1OTMxXHU4RDI1XHVGRjA5XHU5MEZEXHU4OTgxXHU2MjhBXHU1QjgzXHU0RUNFIGluZmxpZ2h0IFx1NjQ1OFx1NjM4OVx1MzAwMiAqL1xyXG4gICAgY29uc3Qgc2V0dGxlID0gKCk6IHZvaWQgPT4ge1xyXG4gICAgICBmb3IgKGNvbnN0IHsgcmVjIH0gb2YgYmF0Y2gpIHtcclxuICAgICAgICBjb25zdCBhdCA9IGluZmxpZ2h0LmluZGV4T2YocmVjKVxyXG4gICAgICAgIGlmIChhdCA+PSAwKSBpbmZsaWdodC5zcGxpY2UoYXQsIDEpXHJcbiAgICAgIH1cclxuICAgIH1cclxuXHJcbiAgICAvKiogXHU3NzFGXHU2QjYzXHU1MTk5XHU3NkQ4XHVGRjFBXHU2MzA5XHU1OTI5XHU4RkZEXHU1MkEwXHVGRjFCXHU1OTMxXHU4RDI1XHU1MjE5XHU2MjhBXHU4RkQ5XHU0RTAwXHU2Mjc5XHU2NTNFXHU1NkRFXHU3RjEzXHU1MUIyXHU3QjQ5XHU0RTBCXHU2QjIxXHUzMDAyICovXHJcbiAgICBjb25zdCB3cml0ZSA9IGFzeW5jICgpOiBQcm9taXNlPHZvaWQ+ID0+IHtcclxuICAgICAgdHJ5IHtcclxuICAgICAgICBmb3IgKGNvbnN0IFtkYXksIGxpbmVzXSBvZiBieURheSkge1xyXG4gICAgICAgICAgYXdhaXQgYXBwZW5kRmlsZShqb2luKGZlZWREaXIsIGAke2RheX0uanNvbmxgKSwgbGluZXMubWFwKChsaW5lKSA9PiBgJHtsaW5lfVxcbmApLmpvaW4oJycpLCAndXRmOCcpXHJcbiAgICAgICAgfVxyXG4gICAgICAgIGlmIChwZW5kaW5nUmVjYWxsLnNpemUgPiAwKSB7XHJcbiAgICAgICAgICBmb3IgKGNvbnN0IHsgY2hhdElkLCBtaWQgfSBvZiBwZW5kaW5nUmVjYWxsLnZhbHVlcygpKSBwYXRjaFNoYXJkKGNoYXRJZCwgbWlkKVxyXG4gICAgICAgICAgcGVuZGluZ1JlY2FsbC5jbGVhcigpXHJcbiAgICAgICAgfVxyXG4gICAgICB9IGNhdGNoIChlcnIpIHtcclxuICAgICAgICBidWZmZXIudW5zaGlmdCguLi5iYXRjaClcclxuICAgICAgICBsb2c/Lndhcm4oYGZlZWQgXHU1MTk5XHU3NkQ4XHU1OTMxXHU4RDI1XHVGRjBDJHtiYXRjaC5sZW5ndGh9IFx1Njc2MVx1NjUzRVx1NTZERVx1N0YxM1x1NTFCMlx1RkYxQSR7ZXJyIGluc3RhbmNlb2YgRXJyb3IgPyBlcnIubWVzc2FnZSA6IFN0cmluZyhlcnIpfWApXHJcbiAgICAgIH0gZmluYWxseSB7XHJcbiAgICAgICAgc2V0dGxlKClcclxuICAgICAgfVxyXG4gICAgfVxyXG5cclxuICAgIHdyaXRpbmcgPSB3cml0aW5nLnRoZW4od3JpdGUsIHdyaXRlKVxyXG4gICAgcmV0dXJuIHdyaXRpbmdcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NTIzN1x1NzZEOFx1RkYxQVx1NjI4QVx1NUY1M1x1NTI0RFx1N0YxM1x1NTFCMlx1NTE2OFx1OTBFOFx1NEVBNFx1N0VEOVx1NTE5OVx1OTYxRlx1NTIxN1x1RkYwQ1x1NUU3Nlx1N0I0OVx1OTYxRlx1NTIxN1x1OEREMVx1NUI4Q1x1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1OTYxRlx1NTIxN1x1NUMzRVx1NzY4NCBwcm9taXNlXHUzMDAyXHJcbiAgICovXHJcbiAgYXN5bmMgZnVuY3Rpb24gZmx1c2goKTogUHJvbWlzZTx2b2lkPiB7XHJcbiAgICBjb25zdCB0YWlsID0gc3RhcnRCYXRjaCgpXHJcbiAgICBhd2FpdCB0YWlsXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTUxOTlcdTUxNjVcdTRFMDBcdTYyNzlcdThCQjBcdTVGNTVcdUZGMUFcdTYzMDlcdTVFNDJcdTdCNDlcdTk1MkVcdTUzQkJcdTkxQ0RcdTU0MEVcdThGREJcdTdGMTNcdTUxQjJcdUZGMENcdThGQkVcdTUyMzBcdTk2MDhcdTUwM0NcdTdBQ0JcdTUzNzNcdTVGMDBcdTYyNzlcdTZCMjFcdTMwMDJcclxuICAgKiBAcGFyYW0gcmVjcyBcdTVGODVcdTUxOTlcdThCQjBcdTVGNTVcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTc3MUZcdTZCNjNcdTY1QjBcdTU4OUVcdTc2ODRcdTY3NjFcdTY1NzBcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBwdXNoKHJlY3M6IEZlZWRSZWNvcmRbXSk6IG51bWJlciB7XHJcbiAgICBsZXQgYWRkZWQgPSAwXHJcbiAgICBmb3IgKGNvbnN0IHJlYyBvZiByZWNzKSB7XHJcbiAgICAgIGNvbnN0IGtleSA9IGlkZW1wb3RlbmN5S2V5KHJlYylcclxuICAgICAgaWYgKGluZGV4LmhhcyhrZXkpKSBjb250aW51ZVxyXG4gICAgICBpbmRleC5hZGQoa2V5KVxyXG4gICAgICBidWZmZXIucHVzaCh7IHJlYywgZGF5OiBkYXlLZXkobm93KCkpIH0pXHJcbiAgICAgIGFkZGVkICs9IDFcclxuICAgIH1cclxuICAgIGlmIChhZGRlZCA9PT0gMCkgcmV0dXJuIDBcclxuICAgIGlmIChidWZmZXIubGVuZ3RoID49IGZsdXNoVGhyZXNob2xkKSB2b2lkIHN0YXJ0QmF0Y2goKVxyXG4gICAgZWxzZSBzY2hlZHVsZUZsdXNoKClcclxuICAgIHJldHVybiBhZGRlZFxyXG4gIH1cclxuXHJcbiAgLy8gXHU1NDJGXHU1MkE4XHU5ODdBXHU1RThGXHVGRjFBXHU1MTQ4XHU2RTA1XHU4RDg1XHU2NzFGXHU1MjA2XHU3MjQ3XHVGRjBDXHU1MThEXHU3RUQ5XHU2QjhCXHU3NTU5XHU3Njg0XHU1NzRGXHU1QzNFXHU1REY0XHU4ODY1XHU2MzYyXHU4ODRDXHVGRjBDXHU2NzAwXHU1NDBFXHU5MUNEXHU1RUZBXHU3RDIyXHU1RjE1XHVGRjA4XHU5MDdGXHU1MTREXHU2MjhBXHU5QTZDXHU0RTBBXHU4OTgxXHU1MjIwXHU3Njg0XHU1MjA2XHU3MjQ3XHU4QkZCXHU4RkRCXHU1MTg1XHU1QjU4XHVGRjA5XHUzMDAyXHJcbiAgY2xlYW51cCgpXHJcbiAgZm9yIChjb25zdCBuYW1lIG9mIHNoYXJkTmFtZXMoKSkgZW5zdXJlVHJhaWxpbmdOZXdsaW5lKG5hbWUpXHJcbiAgcmVidWlsZEluZGV4KClcclxuXHJcbiAgcmV0dXJuIHtcclxuICAgIGFwcGVuZChyZWNzOiBGZWVkUmVjb3JkW10pOiBudW1iZXIge1xyXG4gICAgICByZXR1cm4gcHVzaChyZWNzKVxyXG4gICAgfSxcclxuXHJcbiAgICBhcHBlbmRJZkFic2VudChyZWNzOiBGZWVkUmVjb3JkW10pOiBudW1iZXIge1xyXG4gICAgICByZXR1cm4gcHVzaChyZWNzKVxyXG4gICAgfSxcclxuXHJcbiAgICByZWFkKGNoYXRJZDogc3RyaW5nLCBvcHRzOiBSZWFkT3B0aW9ucyA9IHt9KTogRmVlZFJlY29yZFtdIHtcclxuICAgICAgY29uc3Qgc2VlbiA9IG5ldyBTZXQ8c3RyaW5nPigpXHJcbiAgICAgIGNvbnN0IG91dDogRmVlZFJlY29yZFtdID0gW11cclxuXHJcbiAgICAgIC8qKiBcdTU0MDhcdTZENDFcdTc1MjhcdUZGMUFcdTY3NjFcdTRFRjZcdTU0N0RcdTRFMkRcdTRFMTRcdTZDQTFcdTkxQ0RcdTU5MERcdTYyNERcdTY1MzZcdThGREJcdTdFRDNcdTY3OUNcdTMwMDIgKi9cclxuICAgICAgY29uc3QgdGFrZSA9IChyZWM6IEZlZWRSZWNvcmQpOiB2b2lkID0+IHtcclxuICAgICAgICBpZiAocmVjLmNoYXRJZCAhPT0gY2hhdElkKSByZXR1cm5cclxuICAgICAgICBpZiAob3B0cy5mcm9tQXQgIT09IHVuZGVmaW5lZCAmJiByZWMuYXQgPCBvcHRzLmZyb21BdCkgcmV0dXJuXHJcbiAgICAgICAgaWYgKG9wdHMudG9BdCAhPT0gdW5kZWZpbmVkICYmIHJlYy5hdCA+IG9wdHMudG9BdCkgcmV0dXJuXHJcbiAgICAgICAgY29uc3Qga2V5ID0gaWRlbXBvdGVuY3lLZXkocmVjKVxyXG4gICAgICAgIGlmIChzZWVuLmhhcyhrZXkpKSByZXR1cm5cclxuICAgICAgICBzZWVuLmFkZChrZXkpXHJcbiAgICAgICAgb3V0LnB1c2gocmVjKVxyXG4gICAgICB9XHJcblxyXG4gICAgICBmb3IgKGNvbnN0IG5hbWUgb2Ygc2hhcmROYW1lcygpKSB7XHJcbiAgICAgICAgY29uc3QgbGluZXMgPSByZWFkU2hhcmQobmFtZSlcclxuICAgICAgICBmb3IgKGxldCBpID0gMDsgaSA8IGxpbmVzLmxlbmd0aDsgaSArPSAxKSB7XHJcbiAgICAgICAgICBjb25zdCBsaW5lID0gbGluZXNbaV1cclxuICAgICAgICAgIGlmIChsaW5lID09PSB1bmRlZmluZWQgfHwgbGluZS50cmltKCkgPT09ICcnKSBjb250aW51ZVxyXG4gICAgICAgICAgY29uc3QgcmVjID0gcGFyc2VMaW5lKGxpbmUpXHJcbiAgICAgICAgICBpZiAocmVjID09PSBudWxsKSB7XHJcbiAgICAgICAgICAgIGJhZEtleXMuYWRkKGAke25hbWV9OiR7aX1gKVxyXG4gICAgICAgICAgICBjb250aW51ZVxyXG4gICAgICAgICAgfVxyXG4gICAgICAgICAgdGFrZShyZWMpXHJcbiAgICAgICAgfVxyXG4gICAgICB9XHJcbiAgICAgIGZvciAoY29uc3QgcmVjIG9mIGluZmxpZ2h0KSB0YWtlKHJlYylcclxuICAgICAgZm9yIChjb25zdCBpdGVtIG9mIGJ1ZmZlcikgdGFrZShpdGVtLnJlYylcclxuXHJcbiAgICAgIG91dC5zb3J0KChhLCBiKSA9PiBhLmF0IC0gYi5hdClcclxuICAgICAgcmV0dXJuIG9wdHMubGltaXQgIT09IHVuZGVmaW5lZCAmJiBvdXQubGVuZ3RoID4gb3B0cy5saW1pdCA/IG91dC5zbGljZSgtb3B0cy5saW1pdCkgOiBvdXRcclxuICAgIH0sXHJcblxyXG4gICAgbWFya1JlY2FsbGVkKGNoYXRJZDogc3RyaW5nLCBtaWQ6IHN0cmluZyk6IGJvb2xlYW4ge1xyXG4gICAgICBmb3IgKGNvbnN0IHJlYyBvZiBidWZmZXIpIHtcclxuICAgICAgICBpZiAocmVjLnJlYy5jaGF0SWQgPT09IGNoYXRJZCAmJiByZWMucmVjLm1pZCA9PT0gbWlkKSB7XHJcbiAgICAgICAgICByZWMucmVjLnJlY2FsbGVkID0gdHJ1ZVxyXG4gICAgICAgICAgcmV0dXJuIHRydWVcclxuICAgICAgICB9XHJcbiAgICAgIH1cclxuICAgICAgZm9yIChjb25zdCByZWMgb2YgaW5mbGlnaHQpIHtcclxuICAgICAgICBpZiAocmVjLmNoYXRJZCA9PT0gY2hhdElkICYmIHJlYy5taWQgPT09IG1pZCkge1xyXG4gICAgICAgICAgcmVjLnJlY2FsbGVkID0gdHJ1ZVxyXG4gICAgICAgICAgcGVuZGluZ1JlY2FsbC5zZXQoYCR7Y2hhdElkfSMke21pZH1gLCB7IGNoYXRJZCwgbWlkIH0pXHJcbiAgICAgICAgICByZXR1cm4gdHJ1ZVxyXG4gICAgICAgIH1cclxuICAgICAgfVxyXG4gICAgICByZXR1cm4gcGF0Y2hTaGFyZChjaGF0SWQsIG1pZClcclxuICAgIH0sXHJcblxyXG4gICAgYXN5bmMgcmVtb3ZlQ2hhdChjaGF0SWQ6IHN0cmluZyk6IFByb21pc2U8bnVtYmVyPiB7XHJcbiAgICAgIC8vIFx1NTE0OFx1N0I0OVx1NTE5OVx1OTYxRlx1NTIxN1x1NjM5Mlx1N0E3QVx1RkYwQ1x1OTA3Rlx1NTE0RFx1OTFDRFx1NTE5OVx1NTIwNlx1NzI0N1x1NTQwRVx1OEZEOFx1NjcwOVx1NjVFN1x1NjI3OVx1NkIyMVx1NjI4QVx1ODg0Q1x1NTE5OVx1NTZERVx1Njc2NVxyXG4gICAgICBhd2FpdCBmbHVzaCgpXHJcbiAgICAgIGxldCByZW1vdmVkID0gMFxyXG5cclxuICAgICAgLyoqXHJcbiAgICAgICAqIFx1NEVDRVx1NTE4NVx1NUI1OFx1OTFDQ1x1NjQ1OFx1NjM4OVx1NEUwMFx1Njc2MVx1OEJFNVx1NEYxQVx1OEJERFx1NzY4NFx1OEJCMFx1NUY1NVx1RkYwQ1x1NUU3Nlx1NTQwQ1x1NkI2NVx1NTIyMFx1NjM4OVx1NUU0Mlx1N0I0OVx1N0QyMlx1NUYxNVx1OTFDQ1x1NzY4NCBrZXlcdTMwMDJcclxuICAgICAgICogQHBhcmFtIHJlYyBcdThCQjBcdTVGNTVcdTMwMDJcclxuICAgICAgICogQHJldHVybnMgXHU2NDU4XHU2Mzg5XHU4RkQ0XHU1NkRFIHRydWVcdTMwMDJcclxuICAgICAgICovXHJcbiAgICAgIGNvbnN0IGRyb3AgPSAocmVjOiBGZWVkUmVjb3JkKTogYm9vbGVhbiA9PiB7XHJcbiAgICAgICAgaWYgKHJlYy5jaGF0SWQgIT09IGNoYXRJZCkgcmV0dXJuIGZhbHNlXHJcbiAgICAgICAgaW5kZXguZGVsZXRlKGlkZW1wb3RlbmN5S2V5KHJlYykpXHJcbiAgICAgICAgcmVtb3ZlZCArPSAxXHJcbiAgICAgICAgcmV0dXJuIHRydWVcclxuICAgICAgfVxyXG5cclxuICAgICAgZm9yIChsZXQgaSA9IGJ1ZmZlci5sZW5ndGggLSAxOyBpID49IDA7IGkgLT0gMSkge1xyXG4gICAgICAgIGNvbnN0IGl0ZW0gPSBidWZmZXJbaV1cclxuICAgICAgICBpZiAoaXRlbSAhPT0gdW5kZWZpbmVkICYmIGRyb3AoaXRlbS5yZWMpKSBidWZmZXIuc3BsaWNlKGksIDEpXHJcbiAgICAgIH1cclxuICAgICAgZm9yIChsZXQgaSA9IGluZmxpZ2h0Lmxlbmd0aCAtIDE7IGkgPj0gMDsgaSAtPSAxKSB7XHJcbiAgICAgICAgY29uc3QgcmVjID0gaW5mbGlnaHRbaV1cclxuICAgICAgICBpZiAocmVjICE9PSB1bmRlZmluZWQgJiYgZHJvcChyZWMpKSBpbmZsaWdodC5zcGxpY2UoaSwgMSlcclxuICAgICAgfVxyXG5cclxuICAgICAgLy8gXHU5MDEwXHU1MjA2XHU3MjQ3XHU5MUNEXHU1MTk5XHVGRjFBXHU4RkM3XHU2RUU0XHU4QkU1XHU0RjFBXHU4QkREXHU3Njg0XHU4ODRDXHVGRjBDXHU1MTQ4XHU1MTk5XHU0RTM0XHU2NUY2XHU2NTg3XHU0RUY2XHU1MThEXHU2NTM5XHU1NDBEXHVGRjBDXHU0RTJEXHU2NUFEXHU0RTBEXHU0RjFBXHU3NTU5XHU0RTBCXHU1MzRBXHU1MjIwXHU3MkI2XHU2MDAxXHJcbiAgICAgIGZvciAoY29uc3QgbmFtZSBvZiBzaGFyZE5hbWVzKCkpIHtcclxuICAgICAgICBjb25zdCBwYXRoID0gam9pbihmZWVkRGlyLCBuYW1lKVxyXG4gICAgICAgIGxldCB0ZXh0OiBzdHJpbmdcclxuICAgICAgICB0cnkge1xyXG4gICAgICAgICAgdGV4dCA9IHJlYWRGaWxlU3luYyhwYXRoLCAndXRmOCcpXHJcbiAgICAgICAgfSBjYXRjaCB7XHJcbiAgICAgICAgICBjb250aW51ZVxyXG4gICAgICAgIH1cclxuICAgICAgICBjb25zdCBsaW5lcyA9IHRleHQuc3BsaXQoJ1xcbicpXHJcbiAgICAgICAgY29uc3Qga2VwdDogc3RyaW5nW10gPSBbXVxyXG4gICAgICAgIGxldCBoaXQgPSBmYWxzZVxyXG4gICAgICAgIGZvciAoY29uc3QgbGluZSBvZiBsaW5lcykge1xyXG4gICAgICAgICAgaWYgKGxpbmUudHJpbSgpID09PSAnJykgY29udGludWVcclxuICAgICAgICAgIGNvbnN0IHJlYyA9IHBhcnNlTGluZShsaW5lKVxyXG4gICAgICAgICAgaWYgKHJlYyAhPT0gbnVsbCAmJiByZWMuY2hhdElkID09PSBjaGF0SWQpIHtcclxuICAgICAgICAgICAgaGl0ID0gdHJ1ZVxyXG4gICAgICAgICAgICBpbmRleC5kZWxldGUoaWRlbXBvdGVuY3lLZXkocmVjKSlcclxuICAgICAgICAgICAgcmVtb3ZlZCArPSAxXHJcbiAgICAgICAgICAgIGNvbnRpbnVlXHJcbiAgICAgICAgICB9XHJcbiAgICAgICAgICBrZXB0LnB1c2gobGluZSlcclxuICAgICAgICB9XHJcbiAgICAgICAgaWYgKCFoaXQpIGNvbnRpbnVlXHJcbiAgICAgICAgdHJ5IHtcclxuICAgICAgICAgIGNvbnN0IHRtcCA9IGAke3BhdGh9LnRtcC0ke3Byb2Nlc3MucGlkfS1ybWBcclxuICAgICAgICAgIHdyaXRlRmlsZVN5bmModG1wLCBrZXB0Lm1hcCgobGluZSkgPT4gYCR7bGluZX1cXG5gKS5qb2luKCcnKSwgJ3V0ZjgnKVxyXG4gICAgICAgICAgcmVuYW1lU3luYyh0bXAsIHBhdGgpXHJcbiAgICAgICAgfSBjYXRjaCAoZXJyKSB7XHJcbiAgICAgICAgICBsb2c/Lndhcm4oYGZlZWQgXHU2RTA1XHU5NjY0ICR7Y2hhdElkfSBcdTU5MzFcdThEMjVcdUZGMUEke25hbWV9ICR7ZXJyIGluc3RhbmNlb2YgRXJyb3IgPyBlcnIubWVzc2FnZSA6IFN0cmluZyhlcnIpfWApXHJcbiAgICAgICAgfVxyXG4gICAgICB9XHJcbiAgICAgIHJldHVybiByZW1vdmVkXHJcbiAgICB9LFxyXG5cclxuICAgIGZsdXNoLFxyXG5cclxuICAgIHN0YXRzKCk6IHsgYmFkTGluZXM6IG51bWJlcjsgYnVmZmVyZWQ6IG51bWJlcjsgZmlsZXM6IG51bWJlciB9IHtcclxuICAgICAgcmV0dXJuIHsgYmFkTGluZXM6IGJhZEtleXMuc2l6ZSwgYnVmZmVyZWQ6IGJ1ZmZlci5sZW5ndGgsIGZpbGVzOiBzaGFyZE5hbWVzKCkubGVuZ3RoIH1cclxuICAgIH0sXHJcblxyXG4gICAgYXN5bmMgY2xvc2UoKTogUHJvbWlzZTx2b2lkPiB7XHJcbiAgICAgIGlmIChjbG9zZWQpIHJldHVyblxyXG4gICAgICBjbG9zZWQgPSB0cnVlXHJcbiAgICAgIGNsZWFyVGltZXIoKVxyXG4gICAgICBhd2FpdCBmbHVzaCgpXHJcbiAgICB9LFxyXG4gIH1cclxufVxyXG4iLCAiLy8gTHVtYSBcdTAwQjcgXHU0RThCXHU0RUY2XHU1MTY1XHU1M0UzXHVGRjFBXHU2NzQzXHU5NjUwXHU5NUY4IFx1MjE5MiBcdTc4NkNcdThGQzdcdTZFRTQgXHUyMTkyIFx1ODQzRFx1NzZEOCBcdTIxOTIgXHU1MjA2XHU1M0QxXHVGRjA4XHU3RUFGXHU5MDNCXHU4RjkxXHVGRjBDXHU0RTBEXHU3OEIwXHU4RkRFXHU2M0E1XHU1QzQyXHVGRjA5XHJcbi8vXHJcbi8vIFx1OEJCRVx1OEJBMVx1ODlDMVx1MzAwQVFRIFx1NkQ4OFx1NjA2Rlx1NjNBNVx1NjUzNlx1NEUwRVx1NUI1OFx1NTBBOFx1NjczQVx1NTIzNlx1MzAwQlx1MDBBNzMuNVx1RkYxQVxyXG4vLyAgIG9uRXZlbnQoZXYpOlxyXG4vLyAgICAgMS4gXHU4OUUzXHU2NzkwIGNoYXRJZFx1RkYwOFx1N0ZBNCAvIFx1NzlDMVx1ODA0QVx1RkYxQlx1NjRBNFx1NTZERVx1OTAxQVx1NzdFNVx1NjMwOVx1N0ZBNFx1NjIxNlx1NTk3RFx1NTNDQlx1RkYwOVxyXG4vLyAgICAgMi4gXHU2N0U1XHU2NzQzXHU5NjUwXHU3MEVEXHU4ODY4XHVGRjFBXHU2NUUwXHU4QkZCXHU2NzQzXHU5NjUwIFx1MjE5MiBcdTc2RjRcdTYzQTUgcmV0dXJuXHVGRjA4XHU0RTBEXHU4NDNEXHU3NkQ4XHUzMDAxXHU0RTBEXHU1MjA2XHU1M0QxXHVGRjA5XHJcbi8vICAgICAzLiBcdTc4NkNcdThGQzdcdTZFRTRcdUZGMUFcdTgxRUFcdTVERjFcdTUzRDFcdTc2ODRcdTMwMDFcdTdBN0FcdTZEODhcdTYwNkZcclxuLy8gICAgIDQuIGZlZWQuYXBwZW5kIFx1ODQzRFx1NzZEOFx1RkYwQ1x1NTNFQVx1NjcwOVx1NzcxRlx1NkI2M1x1NjVCMFx1NTg5RVx1RkYwOFx1OTc1RVx1NUU0Mlx1N0I0OVx1NTQ3RFx1NEUyRFx1RkYwOVx1NjI0RCBkaXNwYXRjaFxyXG4vL1xyXG4vLyByZXF1ZXN0IFx1N0M3Qlx1NEU4Qlx1NEVGNlx1NTNFQVx1NjExRlx1NzdFNVx1ODQzRFx1NzZEOFx1MzAwMVx1NEUwRFx1NTIwNlx1NTNEMVx1RkYwOFx1NTQwQ1x1NjEwRi9cdTYyRDJcdTdFRERcdTVGQzVcdTk4N0JcdTc1MzFcdTRFM0JcdTRFQkFcdTY2M0VcdTVGMEZcdTYzMDdcdTRFRTRcdTYyMTZcdTVCQTFcdTYyNzlcdTg5RTZcdTUzRDFcdUZGMDlcdUZGMUJcclxuLy8gbm90aWNlIFx1N0M3Qlx1NTNFQVx1NTkwNFx1NzQwNlx1NjRBNFx1NTZERVx1RkYwQ1x1NjUzOVx1NjIxMFx1NTg5M1x1Nzg5MVx1RkYwQ1x1NEUwRFx1NjVCMFx1NTg5RVx1ODg0Q1x1MzAwMlxyXG4vLyBcdTYxMUZcdTc3RTVcdTVDNDJcdTRFMERcdTUwNUFcdTRFMUFcdTUyQTFcdThGQzdcdTZFRTRcdUZGMDhcdTU5MzRcdTg4NTRcdTMwMDFcdThGREVcdTUzRDFcdTU0MDhcdTVFNzZcdTVDNUVcdTRFOEVcdTdGMTZcdTYzOTJcdTVDNDJcdUZGMDlcdUZGMENcdTRGNDZcdTY3NDNcdTk2NTBcdTVDNUVcdTRFOEVcdTUxQzZcdTUxNjVcdUZGMENcdTVGQzVcdTk4N0JcdTU3MjhcdThGRDlcdTRFMDBcdTVDNDJcdTMwMDJcclxuXHJcbmltcG9ydCB0eXBlIHsgQWNjZXNzU3RvcmUgfSBmcm9tICcuL2FjY2Vzcy5qcydcclxuaW1wb3J0IHR5cGUgeyBMb2dTaW5rIH0gZnJvbSAnLi4vY29yZS9sb2dnZXIuanMnXHJcbmltcG9ydCB0eXBlIHsgT25lYm90RXZlbnQgfSBmcm9tICcuLi9vbmVib3QvdHlwZXMuanMnXHJcbmltcG9ydCB7IHRvRmVlZFJlY29yZCB9IGZyb20gJy4vaGlzdG9yeS5qcydcclxuaW1wb3J0IHR5cGUgeyBGZWVkIH0gZnJvbSAnLi9mZWVkLmpzJ1xyXG5pbXBvcnQgdHlwZSB7IEZlZWRSZWNvcmQgfSBmcm9tICcuL3R5cGVzLmpzJ1xyXG5cclxuLyoqIFx1NEU4Qlx1NEVGNlx1NTE2NVx1NTNFM1x1NTFGQVx1NTNFM1x1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIEluZ3Jlc3Mge1xyXG4gIC8qKiBcdThGREVcdTYzQTVcdTVDNDJcdTZCQ0ZcdTY1MzZcdTUyMzBcdTRFMDBcdTRFMkFcdTRFOEJcdTRFRjZcdTVDMzFcdThDMDNcdTRFMDBcdTZCMjFcdUZGMUJcdTUxODVcdTkwRThcdTRFMERcdTYyOUJcdTk1MTlcdUZGMDhcdTUzRUFcdThCQjBcdTY1RTVcdTVGRDdcdUZGMDlcdTMwMDIgKi9cclxuICBvbkV2ZW50KGV2OiBPbmVib3RFdmVudCk6IHZvaWRcclxufVxyXG5cclxuLyoqIFx1NTIxQlx1NUVGQVx1NEU4Qlx1NEVGNlx1NTE2NVx1NTNFM1x1OTcwMFx1ODk4MVx1NzY4NFx1NEY5RFx1OEQ1Nlx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIEluZ3Jlc3NPcHRpb25zIHtcclxuICAvKiogXHU2NzQzXHU5NjUwXHU3MEVEXHU4ODY4XHVGRjFBXHU4QkZCXHU2NzQzXHU5NjUwXHU2NjJGXHU1MUM2XHU1MTY1XHU5NUY4XHUzMDAyICovXHJcbiAgYWNjZXNzOiBBY2Nlc3NTdG9yZVxyXG4gIC8qKiBmZWVkXHVGRjFBXHU2Mzg4XHU2NzQzXHU0RjFBXHU4QkREXHU3Njg0XHU2RDg4XHU2MDZGXHU4NDNEXHU4RkQ5XHU5MUNDXHUzMDAyICovXHJcbiAgZmVlZDogRmVlZFxyXG4gIC8qKiBcdTg0M0RcdTc2RDhcdTU0MEVcdTc2ODRcdTUyMDZcdTUzRDFcdTUxRkFcdTUzRTNcdUZGMDhTaWduYWwgXHU3NTFGXHU2MjEwIC8gXHU0RjFBXHU4QkREXHU4REVGXHU3NTMxXHU2M0E1XHU1NzI4XHU4RkQ5XHU5MUNDXHVGRjA5XHUzMDAyICovXHJcbiAgZGlzcGF0Y2g6IChyZWM6IEZlZWRSZWNvcmQpID0+IHZvaWRcclxuICAvKiogXHU2NzNBXHU1NjY4XHU0RUJBXHU4MUVBXHU1REYxXHU3Njg0IFFRIFx1NTNGN1x1RkYxQVx1NzUyOFx1Njc2NVx1Nzg2Q1x1OEZDN1x1NkVFNFx1ODFFQVx1NTNEMVx1NkQ4OFx1NjA2Rlx1MzAwMiAqL1xyXG4gIHNlbGZVaW46IHN0cmluZ1xyXG4gIC8qKiBcdTY1RTVcdTVGRDdcdTUxRkFcdTUzRTNcdUZGMUFcdTUzNTVcdTRFMkFcdTRFOEJcdTRFRjZcdTU5MDRcdTc0MDZcdTVGMDJcdTVFMzhcdTY1RjZcdTU0NEFcdThCNjZcdUZGMENcdTRFMERcdTYyNTNcdTY1QURcdThGREVcdTYzQTVcdTMwMDIgKi9cclxuICBsb2c/OiBMb2dTaW5rXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTYyOEEgT25lQm90IFx1NEU4Qlx1NEVGNlx1ODlFM1x1Njc5MFx1NjIxMFx1NEYxQVx1OEJERCBpZFx1RkYxQlx1ODlFM1x1Njc5MFx1NEUwRFx1NTFGQVx1Njc2NVx1RkYwOFx1NUZDM1x1OERGM1x1N0I0OVx1RkYwOVx1OEZENFx1NTZERSBudWxsXHUzMDAyXHJcbiAqIEBwYXJhbSBldiBcdTRFOEJcdTRFRjZcdTMwMDJcclxuICogQHJldHVybnMgJ2dyb3VwOjEyMycgLyAncHJpdmF0ZTo3ODknIC8gbnVsbFx1MzAwMlxyXG4gKi9cclxuZnVuY3Rpb24gY2hhdElkT2YoZXY6IE9uZWJvdEV2ZW50KTogc3RyaW5nIHwgbnVsbCB7XHJcbiAgY29uc3QgZ3JvdXBJZCA9IGV2Lmdyb3VwX2lkID09PSB1bmRlZmluZWQgfHwgZXYuZ3JvdXBfaWQgPT09IG51bGwgPyAnJyA6IFN0cmluZyhldi5ncm91cF9pZClcclxuICBjb25zdCB1c2VySWQgPSBldi51c2VyX2lkID09PSB1bmRlZmluZWQgfHwgZXYudXNlcl9pZCA9PT0gbnVsbCA/ICcnIDogU3RyaW5nKGV2LnVzZXJfaWQpXHJcblxyXG4gIGlmIChldi5wb3N0X3R5cGUgPT09ICdtZXNzYWdlJyB8fCBldi5wb3N0X3R5cGUgPT09ICdtZXNzYWdlX3NlbnQnKSB7XHJcbiAgICBpZiAoZXYubWVzc2FnZV90eXBlID09PSAnZ3JvdXAnICYmIGdyb3VwSWQgIT09ICcnKSByZXR1cm4gYGdyb3VwOiR7Z3JvdXBJZH1gXHJcbiAgICBpZiAoZXYubWVzc2FnZV90eXBlID09PSAncHJpdmF0ZScgJiYgdXNlcklkICE9PSAnJykgcmV0dXJuIGBwcml2YXRlOiR7dXNlcklkfWBcclxuICAgIHJldHVybiBudWxsXHJcbiAgfVxyXG4gIGlmIChldi5wb3N0X3R5cGUgPT09ICdyZXF1ZXN0Jykge1xyXG4gICAgaWYgKGdyb3VwSWQgIT09ICcnKSByZXR1cm4gYGdyb3VwOiR7Z3JvdXBJZH1gXHJcbiAgICBpZiAodXNlcklkICE9PSAnJykgcmV0dXJuIGBwcml2YXRlOiR7dXNlcklkfWBcclxuICAgIHJldHVybiBudWxsXHJcbiAgfVxyXG4gIGlmIChldi5wb3N0X3R5cGUgPT09ICdub3RpY2UnKSB7XHJcbiAgICBpZiAoZXYubm90aWNlX3R5cGUgPT09ICdncm91cF9yZWNhbGwnICYmIGdyb3VwSWQgIT09ICcnKSByZXR1cm4gYGdyb3VwOiR7Z3JvdXBJZH1gXHJcbiAgICBpZiAoZXYubm90aWNlX3R5cGUgPT09ICdmcmllbmRfcmVjYWxsJyAmJiB1c2VySWQgIT09ICcnKSByZXR1cm4gYHByaXZhdGU6JHt1c2VySWR9YFxyXG4gICAgcmV0dXJuIG51bGxcclxuICB9XHJcbiAgcmV0dXJuIG51bGxcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NTIyNFx1NjVBRFx1NjYyRlx1NEUwRFx1NjYyRlx1NjczQVx1NTY2OFx1NEVCQVx1ODFFQVx1NURGMVx1NTNEMVx1NzY4NFx1RkYwOFx1ODFFQVx1NURGMVx1NTNEMVx1NzY4NFx1NEUwRFx1NTE2NVx1NUU5M1x1RkYwQ1x1OTA3Rlx1NTE0RFx1ODFFQVx1OTVFRVx1ODFFQVx1N0I1NFx1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gZXYgXHU0RThCXHU0RUY2XHUzMDAyXHJcbiAqIEBwYXJhbSBzZWxmVWluIFx1NjczQVx1NTY2OFx1NEVCQSBRUSBcdTUzRjdcdTMwMDJcclxuICogQHJldHVybnMgXHU2NjJGXHU4MUVBXHU1M0QxXHU2RDg4XHU2MDZGXHU4RkQ0XHU1NkRFIHRydWVcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIGlzU2VsZihldjogT25lYm90RXZlbnQsIHNlbGZVaW46IHN0cmluZyk6IGJvb2xlYW4ge1xyXG4gIGlmIChldi5wb3N0X3R5cGUgPT09ICdtZXNzYWdlX3NlbnQnKSByZXR1cm4gdHJ1ZVxyXG4gIGlmIChzZWxmVWluID09PSAnJykgcmV0dXJuIGZhbHNlXHJcbiAgcmV0dXJuIFN0cmluZyhldi51c2VyX2lkID8/ICcnKSA9PT0gc2VsZlVpbiB8fCBTdHJpbmcoZXYuc2VuZGVyPy51c2VyX2lkID8/ICcnKSA9PT0gc2VsZlVpblxyXG59XHJcblxyXG4vKipcclxuICogXHU1MjI0XHU2NUFEXHU2RDg4XHU2MDZGXHU2NjJGXHU1NDI2XHU0RTNBXHU3QTdBXHVGRjA4XHU2Q0ExXHU2NzA5XHU2QkI1XHUzMDAxXHU0RTVGXHU2Q0ExXHU2NzA5XHU1MzlGXHU1OUNCXHU2NTg3XHU2NzJDXHVGRjA5XHUzMDAyXHJcbiAqIEBwYXJhbSBldiBcdTRFOEJcdTRFRjZcdTMwMDJcclxuICogQHJldHVybnMgXHU3QTdBXHU2RDg4XHU2MDZGXHU4RkQ0XHU1NkRFIHRydWVcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIGlzRW1wdHkoZXY6IE9uZWJvdEV2ZW50KTogYm9vbGVhbiB7XHJcbiAgY29uc3QgaGFzUmF3ID0gdHlwZW9mIGV2LnJhd19tZXNzYWdlID09PSAnc3RyaW5nJyAmJiBldi5yYXdfbWVzc2FnZS50cmltKCkgIT09ICcnXHJcbiAgY29uc3QgbWVzc2FnZSA9IGV2Lm1lc3NhZ2VcclxuICBpZiAoQXJyYXkuaXNBcnJheShtZXNzYWdlKSkgcmV0dXJuIG1lc3NhZ2UubGVuZ3RoID09PSAwICYmICFoYXNSYXdcclxuICBpZiAodHlwZW9mIG1lc3NhZ2UgPT09ICdzdHJpbmcnKSByZXR1cm4gbWVzc2FnZS50cmltKCkgPT09ICcnICYmICFoYXNSYXdcclxuICByZXR1cm4gbWVzc2FnZSA9PT0gdW5kZWZpbmVkIHx8IG1lc3NhZ2UgPT09IG51bGwgPyAhaGFzUmF3IDogZmFsc2VcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NTIxQlx1NUVGQVx1NEU4Qlx1NEVGNlx1NTE2NVx1NTNFM1x1MzAwMlxyXG4gKiBAcGFyYW0gb3B0aW9ucyBcdTg5QzEgSW5ncmVzc09wdGlvbnNcdTMwMDJcclxuICogQHJldHVybnMgXHU0RThCXHU0RUY2XHU1MTY1XHU1M0UzXHVGRjA4b25FdmVudFx1RkYwOVx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIGNyZWF0ZUluZ3Jlc3Mob3B0aW9uczogSW5ncmVzc09wdGlvbnMpOiBJbmdyZXNzIHtcclxuICBjb25zdCB7IGFjY2VzcywgZmVlZCwgZGlzcGF0Y2gsIHNlbGZVaW4sIGxvZyB9ID0gb3B0aW9uc1xyXG5cclxuICAvKipcclxuICAgKiBcdTU5MDRcdTc0MDZcdTRFMDBcdTY3NjEgcmVxdWVzdFx1RkYxQVx1NTNFQVx1ODQzRFx1NzZEOFx1RkYwQ1x1NEUwRFx1ODlFNlx1NTNEMVx1NEVGQlx1NEY1NVx1ODFFQVx1NTJBOFx1NTJBOFx1NEY1Q1x1MzAwMlxyXG4gICAqIEBwYXJhbSBldiBcdTRFOEJcdTRFRjZcdTMwMDJcclxuICAgKiBAcGFyYW0gY2hhdElkIFx1NEYxQVx1OEJERCBpZFx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIGhhbmRsZVJlcXVlc3QoZXY6IE9uZWJvdEV2ZW50LCBjaGF0SWQ6IHN0cmluZyk6IHZvaWQge1xyXG4gICAgY29uc3QgcmVjID0gdG9GZWVkUmVjb3JkKGV2LCBjaGF0SWQsIG51bGwsIHsgc2VsZlVpbiB9KVxyXG4gICAgcmVjLnRleHQgPSBKU09OLnN0cmluZ2lmeShldilcclxuICAgIHJlYy5zZWdzID0gWydyZXF1ZXN0J11cclxuICAgIHJlYy5taWQgPSB0eXBlb2YgZXYuZmxhZyA9PT0gJ3N0cmluZycgJiYgZXYuZmxhZyAhPT0gJycgPyBldi5mbGFnIDogcmVjLm1pZFxyXG4gICAgZmVlZC5hcHBlbmQoW3JlY10pXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTU5MDRcdTc0MDYgbm90aWNlXHVGRjFBXHU1M0VBXHU4QkE0XHU2NEE0XHU1NkRFXHVGRjBDXHU1MTc2XHU0RjU5XHU1RkZEXHU3NTY1XHUzMDAyXHJcbiAgICogQHBhcmFtIGV2IFx1NEU4Qlx1NEVGNlx1MzAwMlxyXG4gICAqIEBwYXJhbSBjaGF0SWQgXHU0RjFBXHU4QkREIGlkXHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gaGFuZGxlTm90aWNlKGV2OiBPbmVib3RFdmVudCwgY2hhdElkOiBzdHJpbmcpOiB2b2lkIHtcclxuICAgIGlmIChldi5ub3RpY2VfdHlwZSAhPT0gJ2dyb3VwX3JlY2FsbCcgJiYgZXYubm90aWNlX3R5cGUgIT09ICdmcmllbmRfcmVjYWxsJykgcmV0dXJuXHJcbiAgICBjb25zdCBtaWQgPSBldi5tZXNzYWdlX2lkID09PSB1bmRlZmluZWQgfHwgZXYubWVzc2FnZV9pZCA9PT0gbnVsbCA/ICcnIDogU3RyaW5nKGV2Lm1lc3NhZ2VfaWQpXHJcbiAgICBpZiAobWlkID09PSAnJykgcmV0dXJuXHJcbiAgICBmZWVkLm1hcmtSZWNhbGxlZChjaGF0SWQsIG1pZClcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NEU4Qlx1NEVGNlx1NEUzQlx1NkQ0MVx1N0EwQlx1RkYxQVx1ODlFM1x1Njc5MFx1NEYxQVx1OEJERCBcdTIxOTIgXHU2NzQzXHU5NjUwXHU5NUY4IFx1MjE5MiBcdTc4NkNcdThGQzdcdTZFRTQgXHUyMTkyIFx1ODQzRFx1NzZEOCBcdTIxOTIgXHU1MjA2XHU1M0QxXHUzMDAyXHJcbiAgICogQHBhcmFtIGV2IFx1NEU4Qlx1NEVGNlx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIGhhbmRsZShldjogT25lYm90RXZlbnQpOiB2b2lkIHtcclxuICAgIGNvbnN0IGNoYXRJZCA9IGNoYXRJZE9mKGV2KVxyXG4gICAgaWYgKGNoYXRJZCA9PT0gbnVsbCkgcmV0dXJuXHJcbiAgICBpZiAoIWFjY2Vzcy5jYW5SZWFkKGNoYXRJZCkpIHJldHVyblxyXG5cclxuICAgIGlmIChldi5wb3N0X3R5cGUgPT09ICdub3RpY2UnKSB7XHJcbiAgICAgIGhhbmRsZU5vdGljZShldiwgY2hhdElkKVxyXG4gICAgICByZXR1cm5cclxuICAgIH1cclxuICAgIGlmIChldi5wb3N0X3R5cGUgPT09ICdyZXF1ZXN0Jykge1xyXG4gICAgICBoYW5kbGVSZXF1ZXN0KGV2LCBjaGF0SWQpXHJcbiAgICAgIHJldHVyblxyXG4gICAgfVxyXG4gICAgaWYgKGV2LnBvc3RfdHlwZSAhPT0gJ21lc3NhZ2UnICYmIGV2LnBvc3RfdHlwZSAhPT0gJ21lc3NhZ2Vfc2VudCcpIHJldHVyblxyXG4gICAgaWYgKGlzU2VsZihldiwgc2VsZlVpbikgfHwgaXNFbXB0eShldikpIHJldHVyblxyXG5cclxuICAgIGNvbnN0IHJlYyA9IHRvRmVlZFJlY29yZChldiwgY2hhdElkLCBudWxsLCB7IHNlbGZVaW4gfSlcclxuICAgIC8vIFx1NUU0Mlx1N0I0OVx1NTQ3RFx1NEUyRFx1RkYwOFx1OTFDRFx1NTkwRFx1NjI5NVx1OTAxMlx1RkYwOVx1NEUwRFx1NTE4RFx1NTIwNlx1NTNEMVx1RkYwQ1x1OTA3Rlx1NTE0RFx1NEUwQlx1NkUzOFx1NjI4QVx1NTQwQ1x1NEUwMFx1Njc2MVx1NTkwNFx1NzQwNlx1NEUyNFx1NkIyMVxyXG4gICAgaWYgKGZlZWQuYXBwZW5kKFtyZWNdKSA+IDApIHtcclxuICAgICAgbG9nPy5kZWJ1ZyhgJHtjaGF0SWR9IFske3JlYy5zcmN9XSAke3JlYy5uaWNrfSgke3JlYy51aWR9KTogJHtyZWMudGV4dH1gKVxyXG4gICAgICBkaXNwYXRjaChyZWMpXHJcbiAgICB9XHJcbiAgfVxyXG5cclxuICByZXR1cm4ge1xyXG4gICAgb25FdmVudChldjogT25lYm90RXZlbnQpOiB2b2lkIHtcclxuICAgICAgdHJ5IHtcclxuICAgICAgICBoYW5kbGUoZXYpXHJcbiAgICAgIH0gY2F0Y2ggKGVycm9yKSB7XHJcbiAgICAgICAgbG9nPy53YXJuKGBcdTRFOEJcdTRFRjZcdTUxNjVcdTUzRTNcdTU5MDRcdTc0MDZcdTU5MzFcdThEMjVcdUZGMUEke2Vycm9yIGluc3RhbmNlb2YgRXJyb3IgPyBlcnJvci5tZXNzYWdlIDogU3RyaW5nKGVycm9yKX1gKVxyXG4gICAgICB9XHJcbiAgICB9LFxyXG4gIH1cclxufVxyXG4iLCAiLy8gTHVtYSBcdTAwQjcgXHU2MTFGXHU3N0U1XHU1QzQyXHU4RkQwXHU4ODRDXHU2NUY2XHU4OEM1XHU5MTREXHVGRjFBXHU2MjhBXHU2NzQzXHU5NjUwIC8gZmVlZCAvIFx1NkUzOFx1NjgwNyAvIFx1N0YzQVx1NTNFMyAvIFx1NTZERVx1ODg2NSAvIFx1NEU4Qlx1NEVGNlx1NTE2NVx1NTNFM1x1NEUzMlx1NjIxMFx1NEUwMFx1NEUyQVx1NTM1NVx1NEY4QlxyXG4vL1xyXG4vLyBcdThGRDlcdTY2MkZcdTZCNjVcdTlBQTQgNyBcdTc2ODRcdTY3MDBcdTVDMEZcdTg4QzVcdTkxNERcdTVDNDJcdUZGMDhcdTVCOENcdTY1NzRcdTVCQkZcdTRFM0JcdTg4QzVcdTkxNERcdTU3MjhcdTU0MEVcdTdFRURcdTZCNjVcdTlBQTRcdUZGMDlcdUZGMUFcclxuLy8gICAtIFx1OERFRlx1NzUzMVx1NUM0Mlx1NTNFQVx1NjJGRlx1OEZEOVx1NEUwMFx1NEUyQVx1NTFGQVx1NTNFM1x1RkYwQ1x1NEUwRFx1NTE3M1x1NUZDM1x1NEUwQlx1OTc2Mlx1NTQwNCBzdG9yZSBcdTYwMEVcdTRFNDhcdTVFRkFcdUZGMUJcclxuLy8gICAtIGdyYW50UmVhZCBcdThGRDRcdTU2REUgY2hhbmdlZDp0cnVlIFx1NjVGNlx1N0FDQlx1NTIzQlx1NjI4QVx1NEYxQVx1OEJERFx1NjM5Mlx1OEZEQlx1NTZERVx1ODg2NVx1OTYxRlx1NTIxN1x1RkYwOFx1OEZEOVx1NEUwMFx1NkI2NVx1NTcyOFx1OEZEOVx1OTFDQ1x1NjNBNVx1RkYwOVx1RkYxQlxyXG4vLyAgIC0gXHU1NkRFXHU4ODY1XHU4RkRCXHU1RUE2XHU2NTM2XHU2MjEwXHU0RTAwXHU0RUZEXHU1MTg1XHU1QjU4XHU1RkVCXHU3MTY3XHVGRjBDXHU5NzYyXHU2NzdGXHU4RjZFXHU4QkUyIC9iYWNrZmlsbCBcdTVDMzFcdTgwRkRcdTc3MEJcdTUyMzBcdTMwMENcdTZCNjNcdTU3MjhcdTU0MENcdTZCNjVcdUZGMUFkb25lL3RvdGFsXHUzMDBEXHVGRjFCXHJcbi8vICAgLSBcdTYzMDlcdTRGMUFcdThCRERcdTZFMDVcdTk2NjRcdTdFREZcdTRFMDBcdThENzBcdThGRDlcdTkxQ0NcdUZGMUFmZWVkIFx1ODg0QyArIFx1NkUzOFx1NjgwNyArIFx1N0YzQVx1NTNFM1x1NEUwMFx1OEQ3N1x1NTIyMFx1RkYwQ1x1NUU3Nlx1NTE5OVx1NEUwMFx1Njc2MSBhdWRpdCBcdTc1NTlcdTc1RDVcdTMwMDJcclxuXHJcbmltcG9ydCB0eXBlIHsgTG9nU2luayB9IGZyb20gJy4uL2NvcmUvbG9nZ2VyLmpzJ1xyXG5pbXBvcnQgeyByZWRhY3QgfSBmcm9tICcuLi9jb3JlL3JlZGFjdC5qcydcclxuaW1wb3J0IHsgZGF0YURpciBhcyBsdW1hRGF0YURpciB9IGZyb20gJy4uL2NvcmUvc3RvcmUuanMnXHJcbmltcG9ydCB7IGNyZWF0ZUFjY2Vzc1N0b3JlIH0gZnJvbSAnLi9hY2Nlc3MuanMnXHJcbmltcG9ydCB0eXBlIHsgQWNjZXNzU3RvcmUsIENoYXRQZXJtcyB9IGZyb20gJy4vYWNjZXNzLmpzJ1xyXG5pbXBvcnQgdHlwZSB7IEhpc3RvcnlNc2cgfSBmcm9tICcuL2hpc3RvcnkuanMnXHJcbmltcG9ydCB7IGNyZWF0ZUF1ZGl0IH0gZnJvbSAnLi9hdWRpdC5qcydcclxuaW1wb3J0IHR5cGUgeyBBdWRpdFN0b3JlIH0gZnJvbSAnLi9hdWRpdC5qcydcclxuaW1wb3J0IHsgY3JlYXRlQmFja2ZpbGxXb3JrZXIgfSBmcm9tICcuL2JhY2tmaWxsLmpzJ1xyXG5pbXBvcnQgdHlwZSB7IEJhY2tmaWxsUHJvZ3Jlc3MsIEJhY2tmaWxsUmVhc29uLCBCYWNrZmlsbFdvcmtlciB9IGZyb20gJy4vYmFja2ZpbGwuanMnXHJcbmltcG9ydCB7IG9wZW5DdXJzb3JzLCBvcGVuR2FwcyB9IGZyb20gJy4vY3Vyc29ycy5qcydcclxuaW1wb3J0IHR5cGUgeyBDdXJzb3JTdG9yZSwgR2FwU3RvcmUgfSBmcm9tICcuL2N1cnNvcnMuanMnXHJcbmltcG9ydCB7IG9wZW5GZWVkIH0gZnJvbSAnLi9mZWVkLmpzJ1xyXG5pbXBvcnQgdHlwZSB7IEZlZWQgfSBmcm9tICcuL2ZlZWQuanMnXHJcbmltcG9ydCB7IGNyZWF0ZUluZ3Jlc3MgfSBmcm9tICcuL2luZ3Jlc3MuanMnXHJcbmltcG9ydCB0eXBlIHsgSW5ncmVzcyB9IGZyb20gJy4vaW5ncmVzcy5qcydcclxuaW1wb3J0IHR5cGUgeyBGZWVkUmVjb3JkIH0gZnJvbSAnLi90eXBlcy5qcydcclxuXHJcbi8qKiBcdTk3NjJcdTY3N0ZcdTRFMEFcdTg5ODFcdTc3MEJcdTc2ODRcdTU2REVcdTg4NjVcdThGREJcdTVFQTZcdTVGRUJcdTcxNjdcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBCYWNrZmlsbFZpZXcge1xyXG4gIC8qKiBcdTZCNjNcdTU3MjhcdTU2REVcdTg4NjVcdTc2ODRcdTRGMUFcdThCRERcdTRFMEVcdThGREJcdTVFQTZcdUZGMUJcdTdBN0FcdTk1RjJcdTY1RjZcdTRFM0EgbnVsbFx1MzAwMiAqL1xyXG4gIGN1cnJlbnQ6IHsgY2hhdElkOiBzdHJpbmc7IGRvbmU6IG51bWJlcjsgdG90YWw6IG51bWJlciB9IHwgbnVsbFxyXG4gIC8qKiBcdTVERjJcdTUxNjVcdTk2MUZcdTRGNDZcdThGRDhcdTZDQTFcdThERDFcdTVCOENcdTc2ODRcdTRGNUNcdTRFMUFcdTY1NzBcdUZGMDhcdTU0MkJcdTZCNjNcdTU3MjhcdThERDFcdTc2ODRcdUZGMDlcdTMwMDIgKi9cclxuICBwZW5kaW5nOiBudW1iZXJcclxuICAvKiogXHU2NzAwXHU4RkQxXHU0RTAwXHU2QjIxXHU1NkRFXHU4ODY1XHU1QjhDXHU2MjEwXHU3Njg0XHU0RjFBXHU4QkREXHVGRjFCXHU0RTAwXHU2QjIxXHU5MEZEXHU2Q0ExXHU4REQxXHU4RkM3XHU2NUY2XHU0RTNBIG51bGxcdTMwMDIgKi9cclxuICBsYXN0OiB7IGNoYXRJZDogc3RyaW5nOyBhdDogbnVtYmVyIH0gfCBudWxsXHJcbn1cclxuXHJcbi8qKiBcdTY1MzlcdTY3NDNcdTk2NTBcdTc2ODRcdTdFRDNcdTY3OUNcdUZGMDhcdTc2RjRcdTYzQTVcdTdFRDlcdTk3NjJcdTY3N0ZcdTYzQTVcdTUzRTNcdTVGNTNcdTU0Q0RcdTVFOTRcdTRGNTNcdUZGMDlcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBBY2Nlc3NDaGFuZ2Uge1xyXG4gIC8qKiBcdTRGMUFcdThCREQgaWRcdTMwMDIgKi9cclxuICBjaGF0SWQ6IHN0cmluZ1xyXG4gIC8qKiBcdTY1MzlcdTVCOENcdTRFNEJcdTU0MEVcdTc2ODRcdThCRkJcdTY3NDNcdTk2NTBcdTMwMDIgKi9cclxuICByZWFkOiBib29sZWFuXHJcbiAgLyoqIFx1NjUzOVx1NUI4Q1x1NEU0Qlx1NTQwRVx1NzY4NFx1NTE5OVx1Njc0M1x1OTY1MFx1MzAwMiAqL1xyXG4gIHdyaXRlOiBib29sZWFuXHJcbiAgLyoqIFx1NjcyQ1x1NkIyMVx1NjYyRlx1NTQyNlx1NzcxRlx1NzY4NFx1NjUzOVx1NEU4Nlx1Njc0M1x1OTY1MFx1RkYwOFx1OTFDRFx1NTkwRFx1NjM4OFx1NEU4OFx1NEUzQSBmYWxzZVx1RkYwOVx1MzAwMiAqL1xyXG4gIGNoYW5nZWQ6IGJvb2xlYW5cclxuICAvKiogXHU2NjJGXHU1NDI2XHU1NkUwXHU2QjY0XHU1NDJGXHU1MkE4XHU0RTg2XHU1Mzg2XHU1M0YyXHU1NkRFXHU4ODY1XHUzMDAyICovXHJcbiAgYmFja2ZpbGxTdGFydGVkOiBib29sZWFuXHJcbiAgLyoqIFx1NUI4Q1x1NjU3NFx1Njc0M1x1OTY1MFx1OEJCMFx1NUY1NVx1RkYwOFx1NTQyQlx1NjM4OFx1NEU4OCAvIFx1NjRBNFx1OTUwMFx1NjVGNlx1NTIzQlx1RkYwOVx1MzAwMiAqL1xyXG4gIHBlcm1zOiBDaGF0UGVybXNcclxufVxyXG5cclxuLyoqIFx1NjMwOVx1NEYxQVx1OEJERFx1NkUwNVx1OTY2NFx1NzY4NFx1N0VEM1x1Njc5Q1x1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIFJlbW92ZVJlc3VsdCB7XHJcbiAgLyoqIFx1NEYxQVx1OEJERCBpZFx1MzAwMiAqL1xyXG4gIGNoYXRJZDogc3RyaW5nXHJcbiAgLyoqIFx1NTIyMFx1NjM4OVx1NzY4NFx1NkQ4OFx1NjA2Rlx1Njc2MVx1NjU3MFx1MzAwMiAqL1xyXG4gIHJlbW92ZWQ6IG51bWJlclxyXG4gIC8qKiBcdTZFMzhcdTY4MDdcdTY2MkZcdTU0MjZcdTRFMDBcdTVFNzZcdTUyMjBcdTk2NjRcdTMwMDIgKi9cclxuICBjdXJzb3JzOiBib29sZWFuXHJcbiAgLyoqIFx1NTIyMFx1NjM4OVx1NzY4NFx1N0YzQVx1NTNFM1x1Njc2MVx1NjU3MFx1MzAwMiAqL1xyXG4gIGdhcHM6IG51bWJlclxyXG59XHJcblxyXG4vKiogXHU1MjFCXHU1RUZBXHU4RkQwXHU4ODRDXHU2NUY2XHU5NzAwXHU4OTgxXHU3Njg0XHU0RjlEXHU4RDU2XHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgRmVlZFJ1bnRpbWVPcHRpb25zIHtcclxuICAvKiogXHU2M0QyXHU0RUY2XHU2NTcwXHU2MzZFXHU2ODM5XHU3NkVFXHU1RjU1XHVGRjFCXHU0RTBEXHU0RjIwXHU3NTI4IHN0b3JlLnRzIFx1NzY4NCBkYXRhRGlyKClcdUZGMDhcdTUzRDcgTFVNQV9EQVRBX0RJUiBcdTVGNzFcdTU0Q0RcdUZGMDlcdTMwMDIgKi9cclxuICBkYXRhRGlyPzogc3RyaW5nXHJcbiAgLyoqIFx1NEUzQlx1NEVCQSBRUSBcdTUzRjdcdUZGMUFcdTRFM0JcdTRFQkFcdTc5QzFcdTgwNEFcdTYwNTJcdThCRkJcdTUxOTlcdTMwMDFcdTRFMERcdTg0M0QgYWNjZXNzLmpzb25cdTMwMDJcclxuICAgKiAgXHU0RjIwXHU1MUZEXHU2NTcwXHU2NUY2XHU2QkNGXHU2QjIxXHU3M0IwXHU1M0Q2XHVGRjA4XHU5NzYyXHU2NzdGXHU2NTM5XHU1M0Y3XHU1NDBFXHU3QUNCXHU1MzczXHU3NTFGXHU2NTQ4XHVGRjA5XHUzMDAyICovXHJcbiAgb3duZXJVaW46IHN0cmluZyB8ICgoKSA9PiBzdHJpbmcpXHJcbiAgLyoqIFx1NjczQVx1NTY2OFx1NEVCQSBRUSBcdTUzRjdcdUZGMUFcdTc4NkNcdThGQzdcdTZFRTRcdTgxRUFcdTUzRDFcdTZEODhcdTYwNkZcdTMwMDFcdTUyMjRcdTVCOUEgYXRCb3RcdTMwMDIgKi9cclxuICBzZWxmVWluOiBzdHJpbmdcclxuICAvKiogXHU1M0Q2XHU1RjUzXHU1MjREXHU2NUY2XHU1MjNCXHVGRjBDXHU5RUQ4XHU4QkE0IERhdGUubm93XHVGRjFCXHU2RDRCXHU4QkQ1XHU2Q0U4XHU1MTY1XHU1MDQ3XHU2NUY2XHU5NDlGXHUzMDAyICovXHJcbiAgbm93PzogKCkgPT4gbnVtYmVyXHJcbiAgLyoqIFx1NjVFNVx1NUZEN1x1NTFGQVx1NTNFM1x1MzAwMiAqL1xyXG4gIGxvZz86IExvZ1NpbmtcclxuICAvKiogXHU2MkM5XHU0RTAwXHU5ODc1XHU1Mzg2XHU1M0YyXHVGRjFCXHU4RkRFXHU2M0E1XHU1QzQyXHU2M0E1XHU1OTdEXHU1NDBFXHU3NTMxXHU4OEM1XHU5MTREXHU1QzQyXHU2Q0U4XHU1MTY1XHVGRjBDXHU0RTBEXHU0RjIwXHU2NUY2XHU1NkRFXHU4ODY1XHU1M0VBXHU4QkIwXHU2NUU1XHU1RkQ3XHUzMDAyICovXHJcbiAgZmV0Y2g/OiAoY2hhdElkOiBzdHJpbmcsIHBhZ2U6IHsgc2VxPzogbnVtYmVyOyBjb3VudDogbnVtYmVyIH0pID0+IFByb21pc2U8SGlzdG9yeU1zZ1tdPlxyXG4gIC8qKiBcdTZCQ0ZcdTc5Q0RcdTU2REVcdTg4NjVcdTUzOUZcdTU2RTBcdTc2ODRcdTZCMjFcdTY1NzBcdTRFMEFcdTk2NTBcdUZGMENcdTlFRDhcdThCQTQgNTAwIC8gMjAwIC8gNTBcdTMwMDIgKi9cclxuICBsaW1pdHM/OiBSZWNvcmQ8QmFja2ZpbGxSZWFzb24sIG51bWJlcj5cclxuICAvKiogXHU1MzU1XHU5ODc1XHU2NzYxXHU2NTcwXHVGRjBDXHU5RUQ4XHU4QkE0IDUwXHUzMDAyICovXHJcbiAgcGFnZVNpemU/OiBudW1iZXJcclxuICAvKiogXHU3NkY4XHU5MEJCXHU0RTI0XHU2QjIxXHU4QkY3XHU2QzQyXHU0RTRCXHU5NUY0XHU3Njg0XHU3QjQ5XHU1Rjg1XHVGRjBDXHU5RUQ4XHU4QkE0IDUwMG1zXHUzMDAyICovXHJcbiAgcmVxdWVzdEludGVydmFsTXM/OiBudW1iZXJcclxuICAvKiogXHU3QjQ5XHU1Rjg1XHU1QjlFXHU3M0IwXHVGRjFCXHU2RDRCXHU4QkQ1XHU2Q0U4XHU1MTY1XHUzMDBDXHU1M0VBXHU2M0E4XHU4RkRCXHU1MDQ3XHU2NUY2XHU5NDlGXHUzMDBEXHU3Njg0XHU3MjQ4XHU2NzJDXHUzMDAyICovXHJcbiAgc2xlZXA/OiAobXM6IG51bWJlcikgPT4gUHJvbWlzZTx2b2lkPlxyXG4gIC8qKiBcdTg0M0RcdTc2RDhcdTU0MEVcdTc2ODRcdTUyMDZcdTUzRDFcdTUxRkFcdTUzRTNcdUZGMDhTaWduYWwgLyBcdTRGMUFcdThCRERcdThERUZcdTc1MzFcdTc2ODRcdTYzMDJcdTcwQjlcdUZGMDlcdUZGMUJcdTlFRDhcdThCQTRcdTRFQzBcdTRFNDhcdTkwRkRcdTRFMERcdTUwNUFcdTMwMDIgKi9cclxuICBkaXNwYXRjaD86IChyZWM6IEZlZWRSZWNvcmQpID0+IHZvaWRcclxufVxyXG5cclxuLyoqIFx1OEZEMFx1ODg0Q1x1NjVGNlx1NTFGQVx1NTNFM1x1RkYxQVx1OERFRlx1NzUzMVx1NEUwRVx1OTc2Mlx1Njc3Rlx1NTNFQVx1OEJBNFx1OEZEOVx1NEUwMFx1NUM0Mlx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIEZlZWRSdW50aW1lIHtcclxuICAvKiogXHU2NzQzXHU5NjUwXHU3MEVEXHU4ODY4XHUzMDAyICovXHJcbiAgYWNjZXNzOiBBY2Nlc3NTdG9yZVxyXG4gIC8qKiBcdTZEODhcdTYwNkZcdTVCNThcdTUwQThcdTMwMDIgKi9cclxuICBmZWVkOiBGZWVkXHJcbiAgLyoqIFx1NkUzOFx1NjgwN1x1MzAwMiAqL1xyXG4gIGN1cnNvcnM6IEN1cnNvclN0b3JlXHJcbiAgLyoqIFx1N0YzQVx1NTNFM1x1MzAwMiAqL1xyXG4gIGdhcHM6IEdhcFN0b3JlXHJcbiAgLyoqIFx1NjU0Rlx1NjExRlx1NTJBOFx1NEY1Q1x1NzU1OVx1NzVENVx1MzAwMiAqL1xyXG4gIGF1ZGl0OiBBdWRpdFN0b3JlXHJcbiAgLyoqIFx1NTZERVx1ODg2NVx1OTYxRlx1NTIxN1x1MzAwMiAqL1xyXG4gIGJhY2tmaWxsOiBCYWNrZmlsbFdvcmtlclxyXG4gIC8qKiBcdTRFOEJcdTRFRjZcdTUxNjVcdTUzRTNcdUZGMDhcdThGREVcdTYzQTVcdTVDNDJcdTYzQTVcdTRFMEFcdTU0MEVcdTc1MzFcdTVCODNcdTU1ODJcdTRFOEJcdTRFRjZcdUZGMDlcdTMwMDIgKi9cclxuICBpbmdyZXNzOiBJbmdyZXNzXHJcbiAgLyoqIFx1NjM5Mlx1NEUwMFx1NkIyMSByZXN0YXJ0IFx1NTZERVx1ODg2NVx1RkYwOFx1NEUzQlx1NEVCQVx1NzlDMVx1ODA0QSArIFx1NURGMlx1NjM4OFx1Njc0M1x1NEYxQVx1OEJERFx1RkYwOVx1RkYwQ1x1ODg2NVx1NEUwQSBEU0ggXHU1MTczXHU5NUVEXHU2NzFGXHU5NUY0XHU3Njg0XHU2RDg4XHU2MDZGXHVGRjFCXHU1M0VGXHU5MUNEXHU1OTBEXHU4QzAzXHU3NTI4XHVGRjBDXHU1RTQyXHU3QjQ5XHU5NzYwIGZlZWQgXHU0RTBFXHU2RTM4XHU2ODA3XHUzMDAyICovXHJcbiAgc3RhcnQoKTogdm9pZFxyXG4gIC8qKiBcdTVCOUVcdTY1RjZcdThGREVcdTYzQTVcdTY1QURcdTdFQkZcdTU0MEVcdTkxQ0RcdTY1QjBcdThGREVcdTRFMEFcdUZGMDhmcm9tXHUyMTkydG8gXHU3QTk3XHU1M0UzXHU2Q0ExXHU1NzI4XHU2NTM2XHVGRjA5XHVGRjFBXHU3RUQ5XHU2Mzg4XHU2NzQzXHU0RjFBXHU4QkREXHU4QkIwXHU3RjNBXHU1M0UzXHU1RTc2XHU2MzkyIHJlY29ubmVjdCBcdTU2REVcdTg4NjVcdTMwMDIgKi9cclxuICBub3RlRGlzY29ubmVjdChmcm9tOiBudW1iZXIsIHRvOiBudW1iZXIpOiB2b2lkXHJcbiAgLyoqIFx1NjUzOVx1OEJGQiAvIFx1NTE5OVx1Njc0M1x1OTY1MFx1RkYxQlx1NjM4OFx1NEU4OFx1OEJGQlx1Njc0M1x1OTY1MFx1NEUxNFx1NzcxRlx1NzY4NFx1NTNEOFx1NjZGNFx1NjVGNlx1ODFFQVx1NTJBOFx1NjM5Mlx1NTZERVx1ODg2NVx1MzAwMiAqL1xyXG4gIHNldEFjY2VzcyhjaGF0SWQ6IHN0cmluZywgcGF0Y2g6IHsgcmVhZD86IGJvb2xlYW47IHdyaXRlPzogYm9vbGVhbiB9KTogQWNjZXNzQ2hhbmdlXHJcbiAgLyoqIFx1NTNENlx1NTZERVx1ODg2NVx1OEZEQlx1NUVBNlx1NUZFQlx1NzE2N1x1RkYwOFx1OTc2Mlx1Njc3Rlx1OEY2RVx1OEJFMlx1RkYwOVx1MzAwMiAqL1xyXG4gIGJhY2tmaWxsU3RhdGUoKTogQmFja2ZpbGxWaWV3XHJcbiAgLyoqIFx1NjMwOVx1NEYxQVx1OEJERFx1NkUwNVx1OTY2NFx1NkQ4OFx1NjA2Rlx1MzAwMVx1NkUzOFx1NjgwN1x1MzAwMVx1N0YzQVx1NTNFM1x1NUU3Nlx1NzU1OVx1NzVENVx1MzAwMiAqL1xyXG4gIHJlbW92ZUNoYXQoY2hhdElkOiBzdHJpbmcsIHZpYT86IHN0cmluZyk6IFByb21pc2U8UmVtb3ZlUmVzdWx0PlxyXG4gIC8qKiBcdTdCNDlcdTU2REVcdTg4NjVcdTk2MUZcdTUyMTdcdThERDFcdTVCOENcdUZGMDhcdTZENEJcdThCRDVcdTRFMEVcdTUzNzhcdThGN0RcdTY1RjZcdTc1MjhcdUZGMDlcdTMwMDIgKi9cclxuICBpZGxlKCk6IFByb21pc2U8dm9pZD5cclxuICAvKiogXHU1RjNBXHU1MjM2IGZsdXNoIFx1NUU3Nlx1NTA1Q1x1NUI5QVx1NjVGNlx1NTY2OFx1RkYwOFx1NjMwMlx1NUJCRlx1NEUzQlx1NzUxRlx1NTQ3RFx1NTQ2OFx1NjcxRlx1RkYwOVx1MzAwMiAqL1xyXG4gIGNsb3NlKCk6IFByb21pc2U8dm9pZD5cclxufVxyXG5cclxuLyoqIFx1NTZERVx1ODg2NVx1NEUwQVx1OTY1MFx1OUVEOFx1OEJBNFx1NTAzQ1x1RkYxQVx1OTk5Nlx1NkIyMVx1NjM4OFx1NEU4OCAvIFx1NUYwMFx1NjczQVx1ODg2NVx1OUY1MCAvIFx1OTFDRFx1OEZERVx1ODg2NVx1OUY1MFx1MzAwMiAqL1xyXG5jb25zdCBERUZBVUxUX0xJTUlUUzogUmVjb3JkPEJhY2tmaWxsUmVhc29uLCBudW1iZXI+ID0geyBncmFudDogNTAwLCByZXN0YXJ0OiAyMDAsIHJlY29ubmVjdDogNTAgfVxyXG5cclxuLyoqXHJcbiAqIFx1Njc4NFx1OTAyMFx1OEZEMFx1ODg0Q1x1NjVGNlx1RkYxQVx1NjI0MFx1NjcwOSBzdG9yZSBcdTUxNzFcdTc1MjhcdTRFMDBcdTRFMkFcdTY1NzBcdTYzNkVcdTc2RUVcdTVGNTVcdTRFMEVcdTY1RjZcdTk0OUZcdTMwMDJcclxuICogQHBhcmFtIG9wdGlvbnMgXHU4OUMxIEZlZWRSdW50aW1lT3B0aW9uc1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdThGRDBcdTg4NENcdTY1RjZcdTUxRkFcdTUzRTNcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBjcmVhdGVGZWVkUnVudGltZShvcHRpb25zOiBGZWVkUnVudGltZU9wdGlvbnMpOiBGZWVkUnVudGltZSB7XHJcbiAgY29uc3Qgbm93ID0gb3B0aW9ucy5ub3cgPz8gRGF0ZS5ub3dcclxuICBjb25zdCBsb2cgPSBvcHRpb25zLmxvZ1xyXG4gIGNvbnN0IGRpciA9IG9wdGlvbnMuZGF0YURpciA/PyBsdW1hRGF0YURpcigpXHJcblxyXG4gIGNvbnN0IGFjY2VzcyA9IGNyZWF0ZUFjY2Vzc1N0b3JlKHsgZGF0YURpcjogZGlyLCBvd25lclVpbjogb3B0aW9ucy5vd25lclVpbiwgbm93LCBsb2cgfSlcclxuICBjb25zdCBmZWVkID0gb3BlbkZlZWQoeyBkYXRhRGlyOiBkaXIsIG5vdywgbG9nIH0pXHJcbiAgY29uc3QgY3Vyc29ycyA9IG9wZW5DdXJzb3JzKHsgZGF0YURpcjogZGlyLCBsb2cgfSlcclxuICBjb25zdCBnYXBzID0gb3BlbkdhcHMoeyBkYXRhRGlyOiBkaXIsIGxvZyB9KVxyXG4gIGNvbnN0IGF1ZGl0ID0gY3JlYXRlQXVkaXQoeyBkYXRhRGlyOiBkaXIsIG5vdywgbG9nIH0pXHJcblxyXG4gIC8qKiBcdTZCNjNcdTU3MjhcdThERDFcdTc2ODRcdTRGMUFcdThCRERcdThGREJcdTVFQTZcdUZGMUJcdTdBN0FcdTk1RjJcdTY1RjZcdTRFM0EgbnVsbFx1MzAwMiAqL1xyXG4gIGxldCBjdXJyZW50OiB7IGNoYXRJZDogc3RyaW5nOyBkb25lOiBudW1iZXI7IHRvdGFsOiBudW1iZXIgfSB8IG51bGwgPSBudWxsXHJcbiAgLyoqIFx1NURGMlx1NTE2NVx1OTYxRlx1NEY0Nlx1OEZEOFx1NkNBMVx1OEREMVx1NUI4Q1x1NzY4NFx1NEY1Q1x1NEUxQVx1NjU3MFx1MzAwMiAqL1xyXG4gIGxldCBwZW5kaW5nID0gMFxyXG4gIC8qKiBcdTY3MDBcdThGRDFcdTRFMDBcdTZCMjFcdTU2REVcdTg4NjVcdTVCOENcdTYyMTBcdTc2ODRcdTRGMUFcdThCRERcdTMwMDIgKi9cclxuICBsZXQgbGFzdDogeyBjaGF0SWQ6IHN0cmluZzsgYXQ6IG51bWJlciB9IHwgbnVsbCA9IG51bGxcclxuXHJcbiAgY29uc3QgYmFja2ZpbGwgPSBjcmVhdGVCYWNrZmlsbFdvcmtlcih7XHJcbiAgICBmZWVkLFxyXG4gICAgY3Vyc29ycyxcclxuICAgIGdhcHMsXHJcbiAgICBmZXRjaDpcclxuICAgICAgb3B0aW9ucy5mZXRjaCA/P1xyXG4gICAgICAoYXN5bmMgKCkgPT4ge1xyXG4gICAgICAgIHRocm93IG5ldyBFcnJvcignT25lQm90IFx1N0Y1MVx1NTE3M1x1OEZEOFx1NkNBMVx1NjNBNVx1NTE2NVx1RkYwQ1x1NTZERVx1ODg2NVx1NjY4Mlx1NEUwRFx1NTNFRlx1NzUyOCcpXHJcbiAgICAgIH0pLFxyXG4gICAgbGltaXRzOiBvcHRpb25zLmxpbWl0cyA/PyBERUZBVUxUX0xJTUlUUyxcclxuICAgIHBhZ2VTaXplOiBvcHRpb25zLnBhZ2VTaXplLFxyXG4gICAgcmVxdWVzdEludGVydmFsTXM6IG9wdGlvbnMucmVxdWVzdEludGVydmFsTXMsXHJcbiAgICBzbGVlcDogb3B0aW9ucy5zbGVlcCxcclxuICAgIG5vdyxcclxuICAgIHNlbGZVaW46IG9wdGlvbnMuc2VsZlVpbixcclxuICAgIGxvZyxcclxuICB9KVxyXG5cclxuICBiYWNrZmlsbC5vblByb2dyZXNzKChwcm9ncmVzczogQmFja2ZpbGxQcm9ncmVzcyk6IHZvaWQgPT4ge1xyXG4gICAgY3VycmVudCA9IHsgY2hhdElkOiBwcm9ncmVzcy5jaGF0SWQsIGRvbmU6IHByb2dyZXNzLmRvbmUsIHRvdGFsOiBwcm9ncmVzcy50b3RhbCB9XHJcbiAgfSlcclxuICBiYWNrZmlsbC5vbkRvbmUoKGRvbmUpOiB2b2lkID0+IHtcclxuICAgIHBlbmRpbmcgPSBNYXRoLm1heCgwLCBwZW5kaW5nIC0gMSlcclxuICAgIGlmIChjdXJyZW50Py5jaGF0SWQgPT09IGRvbmUuY2hhdElkKSBjdXJyZW50ID0gbnVsbFxyXG4gICAgbGFzdCA9IHsgY2hhdElkOiBkb25lLmNoYXRJZCwgYXQ6IG5vdygpIH1cclxuICB9KVxyXG5cclxuICBjb25zdCBpbmdyZXNzID0gY3JlYXRlSW5ncmVzcyh7XHJcbiAgICBhY2Nlc3MsXHJcbiAgICBmZWVkLFxyXG4gICAgZGlzcGF0Y2g6IG9wdGlvbnMuZGlzcGF0Y2ggPz8gKCgpID0+IHt9KSxcclxuICAgIHNlbGZVaW46IG9wdGlvbnMuc2VsZlVpbixcclxuICAgIGxvZyxcclxuICB9KVxyXG5cclxuICAvKipcclxuICAgKiBcdTYyOEFcdTRGMUFcdThCRERcdTYzOTJcdThGREJcdTU2REVcdTg4NjVcdTk2MUZcdTUyMTdcdUZGMENcdTVFNzZcdThCQjBcdThEMjZcdTdCNDlcdTVCODNcdTdFRDNcdTY3NUZcdTMwMDJcclxuICAgKiBAcGFyYW0gY2hhdElkIFx1NEYxQVx1OEJERCBpZFx1MzAwMlxyXG4gICAqIEBwYXJhbSByZWFzb24gXHU1NkRFXHU4ODY1XHU1MzlGXHU1NkUwXHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gZW5xdWV1ZUJhY2tmaWxsKGNoYXRJZDogc3RyaW5nLCByZWFzb246IEJhY2tmaWxsUmVhc29uKTogdm9pZCB7XHJcbiAgICBwZW5kaW5nICs9IDFcclxuICAgIGJhY2tmaWxsLmVucXVldWUoeyBjaGF0SWQsIHJlYXNvbiB9KVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU1M0Q2XHU2N0QwXHU0RjFBXHU4QkREXHU3Njg0XHU1QjhDXHU2NTc0XHU2NzQzXHU5NjUwXHVGRjFCXHU2Q0ExXHU2NzA5XHU4QkIwXHU1RjU1XHU2NUY2XHU2MzA5XHU5RUQ4XHU4QkE0XHU1MDNDICsgXHU1RjUzXHU0RTBCXHU1RjAwXHU1MTczXHU2MkZDXHU0RTAwXHU2ODNDXHUzMDAyXHJcbiAgICogQHBhcmFtIGNoYXRJZCBcdTRGMUFcdThCREQgaWRcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY3NDNcdTk2NTBcdThCQjBcdTVGNTVcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBwZXJtc09mKGNoYXRJZDogc3RyaW5nKTogQ2hhdFBlcm1zIHtcclxuICAgIGNvbnN0IGZvdW5kID0gYWNjZXNzLmxpc3QoKS5maW5kKChpdGVtKSA9PiBpdGVtLmNoYXRJZCA9PT0gY2hhdElkKVxyXG4gICAgaWYgKGZvdW5kKSB7XHJcbiAgICAgIHJldHVybiB7XHJcbiAgICAgICAgcmVhZDogZm91bmQucmVhZCxcclxuICAgICAgICB3cml0ZTogZm91bmQud3JpdGUsXHJcbiAgICAgICAgcmVhZEdyYW50ZWRBdDogZm91bmQucmVhZEdyYW50ZWRBdCxcclxuICAgICAgICB3cml0ZUdyYW50ZWRBdDogZm91bmQud3JpdGVHcmFudGVkQXQsXHJcbiAgICAgICAgcmV2b2tlZFJlYWRBdDogZm91bmQucmV2b2tlZFJlYWRBdCxcclxuICAgICAgICByZXZva2VkV3JpdGVBdDogZm91bmQucmV2b2tlZFdyaXRlQXQsXHJcbiAgICAgIH1cclxuICAgIH1cclxuICAgIHJldHVybiB7XHJcbiAgICAgIHJlYWQ6IGFjY2Vzcy5jYW5SZWFkKGNoYXRJZCksXHJcbiAgICAgIHdyaXRlOiBhY2Nlc3MuY2FuV3JpdGUoY2hhdElkKSxcclxuICAgICAgcmVhZEdyYW50ZWRBdDogbnVsbCxcclxuICAgICAgd3JpdGVHcmFudGVkQXQ6IG51bGwsXHJcbiAgICAgIHJldm9rZWRSZWFkQXQ6IG51bGwsXHJcbiAgICAgIHJldm9rZWRXcml0ZUF0OiBudWxsLFxyXG4gICAgfVxyXG4gIH1cclxuXHJcbiAgcmV0dXJuIHtcclxuICAgIGFjY2VzcyxcclxuICAgIGZlZWQsXHJcbiAgICBjdXJzb3JzLFxyXG4gICAgZ2FwcyxcclxuICAgIGF1ZGl0LFxyXG4gICAgYmFja2ZpbGwsXHJcbiAgICBpbmdyZXNzLFxyXG5cclxuICAgIHN0YXJ0KCk6IHZvaWQge1xyXG4gICAgICAvLyBcdTRFM0JcdTRFQkFcdTc5QzFcdTgwNEFcdTRFMERcdTU3MjggYWNjZXNzLmxpc3QoKSBcdTkxQ0NcdUZGMDhcdTYwNTJcdThCRkJcdTUxOTlcdTMwMDFcdTRFMERcdTg0M0RcdTc2RDhcdUZGMDlcdUZGMENcdTg5ODFcdTUzNTVcdTcyRUNcdTUyQTBcdThGREJcdTY3NjVcclxuICAgICAgY29uc3QgY2hhdHMgPSBuZXcgU2V0PHN0cmluZz4oKVxyXG4gICAgICBjb25zdCBvd25lciA9IGFjY2Vzcy5vd25lckNoYXRJZCgpXHJcbiAgICAgIGlmIChvd25lciAhPT0gJycpIGNoYXRzLmFkZChvd25lcilcclxuICAgICAgZm9yIChjb25zdCBpdGVtIG9mIGFjY2Vzcy5saXN0KCkpIGlmIChpdGVtLnJlYWQpIGNoYXRzLmFkZChpdGVtLmNoYXRJZClcclxuICAgICAgZm9yIChjb25zdCBjaGF0SWQgb2YgY2hhdHMpIGVucXVldWVCYWNrZmlsbChjaGF0SWQsICdyZXN0YXJ0JylcclxuICAgICAgaWYgKGNoYXRzLnNpemUgPiAwKSBsb2c/LmluZm8oYFx1NTQyRlx1NTJBOFx1NTZERVx1ODg2NVx1RkYxQSR7Y2hhdHMuc2l6ZX0gXHU0RTJBXHU0RjFBXHU4QkREXHVGRjA4XHU1NDJCXHU0RTNCXHU0RUJBXHU3OUMxXHU4MDRBXHVGRjA5YClcclxuICAgIH0sXHJcblxyXG4gICAgbm90ZURpc2Nvbm5lY3QoZnJvbTogbnVtYmVyLCB0bzogbnVtYmVyKTogdm9pZCB7XHJcbiAgICAgIC8vIFx1NTNFQVx1NjcwOVx1NjM4OFx1Njc0M1x1NEYxQVx1OEJERFx1NjI0RFx1NTNFRlx1ODBGRFx1NEUyMlx1NUI5RVx1NjVGNlx1NkQ4OFx1NjA2Rlx1RkYwQ1x1N0YzQVx1NTNFM1x1NEU1Rlx1NUMzMVx1NTNFQVx1NEUzQVx1NUI4M1x1NEVFQ1x1OEJCMFxyXG4gICAgICBjb25zdCBjaGF0cyA9IG5ldyBTZXQ8c3RyaW5nPigpXHJcbiAgICAgIGNvbnN0IG93bmVyID0gYWNjZXNzLm93bmVyQ2hhdElkKClcclxuICAgICAgaWYgKG93bmVyICE9PSAnJykgY2hhdHMuYWRkKG93bmVyKVxyXG4gICAgICBmb3IgKGNvbnN0IGl0ZW0gb2YgYWNjZXNzLmxpc3QoKSkgaWYgKGl0ZW0ucmVhZCkgY2hhdHMuYWRkKGl0ZW0uY2hhdElkKVxyXG4gICAgICBpZiAoY2hhdHMuc2l6ZSA9PT0gMCkgcmV0dXJuXHJcbiAgICAgIGZvciAoY29uc3QgY2hhdElkIG9mIGNoYXRzKSB7XHJcbiAgICAgICAgLy8gXHU1MTQ4XHU4QkIwXHU3RjNBXHU1M0UzXHU1MThEXHU2MzkyXHU1NkRFXHU4ODY1XHVGRjFBXHU1NkRFXHU4ODY1XHU4ODY1XHU1Rjk3XHU0RTBBXHU3Njg0XHU5MEU4XHU1MjA2XHU0RjFBXHU4OEFCXHU1RTQyXHU3QjQ5XHU3RDIyXHU1RjE1XHU2MzIxXHU0RjRGXHU5MUNEXHU1OTBEXHU1MTY1XHU1RTkzXHVGRjBDXHU4ODY1XHU0RTBEXHU0RTBBXHU3Njg0XHU3NTU5XHU3NzQwXHU3RjNBXHU1M0UzXHU1M0VGXHU4OUUzXHU5MUNBXHJcbiAgICAgICAgZ2Fwcy5yZWNvcmQoeyBjaGF0SWQsIGF0OiB0bywgcmVhc29uOiAnXHU4RkRFXHU2M0E1XHU0RTJEXHU2NUFEJywgZnJvbUF0OiBmcm9tLCB0b0F0OiB0bywgYmY6ICdyZWNvbm5lY3QnIH0pXHJcbiAgICAgICAgZW5xdWV1ZUJhY2tmaWxsKGNoYXRJZCwgJ3JlY29ubmVjdCcpXHJcbiAgICAgIH1cclxuICAgICAgbG9nPy5pbmZvKFxyXG4gICAgICAgIHJlZGFjdChgXHU1QjlFXHU2NUY2XHU4RkRFXHU2M0E1XHU2NUFEXHU3RUJGICR7TWF0aC5yb3VuZCgodG8gLSBmcm9tKSAvIDEwMDApfSBcdTc5RDJcdTU0MEVcdTYwNjJcdTU5MERcdUZGMUEke2NoYXRzLnNpemV9IFx1NEUyQVx1NEYxQVx1OEJERFx1OEJCMFx1N0YzQVx1NTNFM1x1NUU3Nlx1NjM5Mlx1OTFDRFx1OEZERVx1NTZERVx1ODg2NWApLFxyXG4gICAgICApXHJcbiAgICB9LFxyXG5cclxuICAgIHNldEFjY2VzcyhjaGF0SWQ6IHN0cmluZywgcGF0Y2g6IHsgcmVhZD86IGJvb2xlYW47IHdyaXRlPzogYm9vbGVhbiB9KTogQWNjZXNzQ2hhbmdlIHtcclxuICAgICAgbGV0IGNoYW5nZWQgPSBmYWxzZVxyXG4gICAgICBsZXQgYmFja2ZpbGxTdGFydGVkID0gZmFsc2VcclxuICAgICAgaWYgKHBhdGNoLnJlYWQgPT09IHRydWUpIHtcclxuICAgICAgICBjb25zdCByZXN1bHQgPSBhY2Nlc3MuZ3JhbnRSZWFkKGNoYXRJZClcclxuICAgICAgICBjaGFuZ2VkID0gY2hhbmdlZCB8fCByZXN1bHQuY2hhbmdlZFxyXG4gICAgICAgIGlmIChyZXN1bHQuY2hhbmdlZCkge1xyXG4gICAgICAgICAgZW5xdWV1ZUJhY2tmaWxsKGNoYXRJZCwgJ2dyYW50JylcclxuICAgICAgICAgIGJhY2tmaWxsU3RhcnRlZCA9IHRydWVcclxuICAgICAgICB9XHJcbiAgICAgIH0gZWxzZSBpZiAocGF0Y2gucmVhZCA9PT0gZmFsc2UpIHtcclxuICAgICAgICBjaGFuZ2VkID0gYWNjZXNzLnJldm9rZVJlYWQoY2hhdElkKS5jaGFuZ2VkIHx8IGNoYW5nZWRcclxuICAgICAgfVxyXG4gICAgICBpZiAocGF0Y2gud3JpdGUgPT09IHRydWUpIGNoYW5nZWQgPSBhY2Nlc3MuZ3JhbnRXcml0ZShjaGF0SWQpLmNoYW5nZWQgfHwgY2hhbmdlZFxyXG4gICAgICBlbHNlIGlmIChwYXRjaC53cml0ZSA9PT0gZmFsc2UpIGNoYW5nZWQgPSBhY2Nlc3MucmV2b2tlV3JpdGUoY2hhdElkKS5jaGFuZ2VkIHx8IGNoYW5nZWRcclxuXHJcbiAgICAgIGNvbnN0IHBlcm1zID0gcGVybXNPZihjaGF0SWQpXHJcbiAgICAgIC8vIFx1NEYxQVx1OEJERCBpZCBcdTRFMERcdTY2MkZcdTY1NEZcdTYxMUZcdTUwM0NcdUZGMENcdTRGNDZcdTRFQ0RcdTdFREZcdTRFMDBcdThGQzcgcmVkYWN0XHVGRjBDXHU5MDdGXHU1MTREXHU1QzA2XHU2NzY1XHU2NUU1XHU1RkQ3XHU5MUNDXHU2REY3XHU4RkRCXHU1MjJCXHU3Njg0XHU1QjU3XHU2QkI1XHJcbiAgICAgIGxvZz8uaW5mbyhcclxuICAgICAgICByZWRhY3QoXHJcbiAgICAgICAgICBgXHU0RjFBXHU4QkREXHU2NzQzXHU5NjUwICR7Y2hhdElkfVx1RkYxQVx1OEJGQj0ke3Blcm1zLnJlYWQgPyAnXHU1RjAwJyA6ICdcdTUxNzMnfSBcdTUxOTk9JHtwZXJtcy53cml0ZSA/ICdcdTVGMDAnIDogJ1x1NTE3Myd9JHtjaGFuZ2VkID8gJ1x1RkYwOFx1NURGMlx1NTNEOFx1NjZGNFx1RkYwOScgOiAnXHVGRjA4XHU2NUUwXHU1M0Q4XHU1MzE2XHVGRjA5J31gLFxyXG4gICAgICAgICksXHJcbiAgICAgIClcclxuICAgICAgcmV0dXJuIHsgY2hhdElkLCByZWFkOiBwZXJtcy5yZWFkLCB3cml0ZTogcGVybXMud3JpdGUsIGNoYW5nZWQsIGJhY2tmaWxsU3RhcnRlZCwgcGVybXMgfVxyXG4gICAgfSxcclxuXHJcbiAgICBiYWNrZmlsbFN0YXRlKCk6IEJhY2tmaWxsVmlldyB7XHJcbiAgICAgIHJldHVybiB7IGN1cnJlbnQsIHBlbmRpbmcsIGxhc3QgfVxyXG4gICAgfSxcclxuXHJcbiAgICBhc3luYyByZW1vdmVDaGF0KGNoYXRJZDogc3RyaW5nLCB2aWEgPSAnYXBpJyk6IFByb21pc2U8UmVtb3ZlUmVzdWx0PiB7XHJcbiAgICAgIGNvbnN0IHJlbW92ZWQgPSBhd2FpdCBmZWVkLnJlbW92ZUNoYXQoY2hhdElkKVxyXG4gICAgICBjb25zdCBjdXJzb3JzUmVtb3ZlZCA9IGN1cnNvcnMucmVtb3ZlKGNoYXRJZClcclxuICAgICAgY29uc3QgZ2Fwc1JlbW92ZWQgPSBnYXBzLmNsZWFyKGNoYXRJZClcclxuICAgICAgYXVkaXQucmVjb3JkKHsgYWN0aW9uOiAnZmVlZC5yZW1vdmUnLCBjaGF0SWQsIHJlbW92ZWQsIGN1cnNvcnM6IGN1cnNvcnNSZW1vdmVkLCBnYXBzOiBnYXBzUmVtb3ZlZCwgdmlhIH0pXHJcbiAgICAgIGxvZz8uaW5mbyhcclxuICAgICAgICByZWRhY3QoXHJcbiAgICAgICAgICBgXHU2RTA1XHU5NjY0XHU0RjFBXHU4QkREXHU2NTcwXHU2MzZFICR7Y2hhdElkfVx1RkYxQVx1NkQ4OFx1NjA2RiAke3JlbW92ZWR9IFx1Njc2MVx1RkYwQ1x1NkUzOFx1NjgwNyAke2N1cnNvcnNSZW1vdmVkID8gJ1x1NURGMlx1NTIyMCcgOiAnXHU2NUUwJ31cdUZGMENcdTdGM0FcdTUzRTMgJHtnYXBzUmVtb3ZlZH0gXHU2NzYxYCxcclxuICAgICAgICApLFxyXG4gICAgICApXHJcbiAgICAgIHJldHVybiB7IGNoYXRJZCwgcmVtb3ZlZCwgY3Vyc29yczogY3Vyc29yc1JlbW92ZWQsIGdhcHM6IGdhcHNSZW1vdmVkIH1cclxuICAgIH0sXHJcblxyXG4gICAgYXN5bmMgaWRsZSgpOiBQcm9taXNlPHZvaWQ+IHtcclxuICAgICAgYXdhaXQgYmFja2ZpbGwuaWRsZSgpXHJcbiAgICB9LFxyXG5cclxuICAgIGFzeW5jIGNsb3NlKCk6IFByb21pc2U8dm9pZD4ge1xyXG4gICAgICBhd2FpdCBmZWVkLmNsb3NlKClcclxuICAgIH0sXHJcbiAgfVxyXG59XHJcbiIsICIvLyBMdW1hIFx1MDBCNyBcdTZEODhcdThEMzlcdThGQjlcdTc1NENcdUZGMUFcdTdFRDlcdTRFMEJcdTZFMzhcdUZGMDhTaWduYWwgLyBcdTRGMUFcdThCREQgLyBcdTRFRkJcdTUyQTFcdUZGMDlcdThCRkJcdTY1NzBcdTYzNkVcdTc2ODRcdTRFMDBcdTVDNDJcdTg1ODRcdTVDMDFcdTg4QzVcclxuLy9cclxuLy8gXHU4QkJFXHU4QkExXHU4OUMxXHUzMDBBUVEgXHU2RDg4XHU2MDZGXHU2M0E1XHU2NTM2XHU0RTBFXHU1QjU4XHU1MEE4XHU2NzNBXHU1MjM2XHUzMDBCXHUwMEE3NC40IC8gXHUwMEE3XHU1MTZEXHVGRjFBXHJcbi8vICAgLSBcdTY0QTRcdTk1MDBcdThCRkJcdTU0MEVcdTZEODhcdThEMzlcdTk0RkVcdTVGQzVcdTk4N0JcdTY1NzRcdTRGNTNcdThERjNcdThGQzdcdUZGMUFyZWFkQ29udGV4dCBcdTZCQ0ZcdTZCMjFcdTczQjBcdTY3RTVcdTY3NDNcdTk2NTBcdTcwRURcdTg4NjhcdUZGMENcdTRFMERcdTdGMTNcdTVCNThcdTdFRDNcdTY3OUNcdUZGMUJcclxuLy8gICAtIFx1NTZERVx1ODg2NVx1NzlFRlx1NTM4Qlx1OTFDQ1x1NzY4NCBkaXJlY3RlZCBcdTRGRTFcdTUzRjdcdTUzRUFcdTY3MDlcdTMwMENcdTY1QjBcdTlDOUNcdTMwMERcdTc2ODRcdTYyNERcdTUxNDFcdThCQjhcdTVGMDAvXHU3RUVEXHU0RjFBXHU4QkREXHVGRjBDXHU4RDg1XHU4RkM3IDEwIFx1NTIwNlx1OTQ5Rlx1NzY4NFx1NTNFQVx1OEZEQlx1NEUwQVx1NEUwQlx1NjU4N1x1MzAwMlxyXG4vLyB2YWxpZFVudGlsIC8gXHU4QkVEXHU0RTQ5XHU4QkEyXHU0RTBEXHU4QkEyXHU5NjA1XHU0RTBEXHU1NzI4XHU4RkQ5XHU1QzQyXHVGRjBDXHU5MEEzXHU2NjJGIFNpZ25hbCBcdTc1MUZcdTYyMTBcdTc2ODRcdTRFOEJcdUZGMUJcdThGRDlcdTVDNDJcdTUzRUFcdTRGRERcdThCQzFcdTY1NzBcdTYzNkVcdTk3NjJcdTVFNzJcdTUxQzBcdTMwMDJcclxuXHJcbmltcG9ydCB0eXBlIHsgQWNjZXNzU3RvcmUgfSBmcm9tICcuL2FjY2Vzcy5qcydcclxuaW1wb3J0IHR5cGUgeyBGZWVkLCBSZWFkT3B0aW9ucyB9IGZyb20gJy4vZmVlZC5qcydcclxuaW1wb3J0IHR5cGUgeyBGZWVkUmVjb3JkIH0gZnJvbSAnLi90eXBlcy5qcydcclxuXHJcbi8qKiBcdTMwMENcdTY1QjBcdTlDOUNcdTMwMERcdTk2MDhcdTUwM0NcdUZGMUFcdTU2REVcdTg4NjVcdTY3NjVcdTc2ODQgZGlyZWN0ZWQgXHU4QkIwXHU1RjU1XHU0RTBFXHU3M0IwXHU1NzI4XHU3Njg0XHU4REREXHU3OUJCXHU4RDg1XHU4RkM3IDEwIFx1NTIwNlx1OTQ5Rlx1NUMzMVx1NTNFQVx1OEZEQlx1NEUwQVx1NEUwQlx1NjU4N1x1MzAwMVx1NEUwRFx1NjI1M1x1NjI3MFx1MzAwMiAqL1xyXG5leHBvcnQgY29uc3QgRlJFU0hfRElSRUNURURfTVMgPSAxMCAqIDYwICogMTAwMFxyXG5cclxuLyoqXHJcbiAqIFx1NjMwOVx1NEYxQVx1OEJERFx1OEJGQlx1NEUwQVx1NEUwQlx1NjU4N1x1RkYxQVx1NkNBMVx1NjcwOVx1OEJGQlx1Njc0M1x1OTY1MFx1NzZGNFx1NjNBNVx1OEZENFx1NTZERVx1N0E3QVx1NjU3MFx1N0VDNFx1RkYwOFx1NjRBNFx1OTUwMFx1OEJGQlx1NTQwRVx1NEUwQVx1NEUwQlx1NjU4Ny9cdThCQTJcdTk2MDUvXHU0RUZCXHU1MkExXHU1MTY4XHU5MEU4XHU4REYzXHU4RkM3XHVGRjA5XHUzMDAyXHJcbiAqIEBwYXJhbSBmZWVkIGZlZWQgXHU1QjlFXHU0RjhCXHUzMDAyXHJcbiAqIEBwYXJhbSBhY2Nlc3MgXHU2NzQzXHU5NjUwXHU3MEVEXHU4ODY4XHUzMDAyXHJcbiAqIEBwYXJhbSBjaGF0SWQgXHU0RjFBXHU4QkREIGlkXHUzMDAyXHJcbiAqIEBwYXJhbSBvcHRzIFx1OTAwRlx1NEYyMFx1N0VEOSBmZWVkLnJlYWQgXHU3Njg0XHU2NUY2XHU5NUY0XHU3QTk3XHU1M0UzXHU0RTBFXHU2NzYxXHU2NTcwXHU5NjUwXHU1MjM2XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NjMwOSBhdCBcdTUzNDdcdTVFOEZcdTc2ODRcdThCQjBcdTVGNTVcdUZGMUJcdTY1RTBcdTY3NDNcdTY1RjZcdTRFM0FcdTdBN0FcdTY1NzBcdTdFQzRcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiByZWFkQ29udGV4dChmZWVkOiBGZWVkLCBhY2Nlc3M6IEFjY2Vzc1N0b3JlLCBjaGF0SWQ6IHN0cmluZywgb3B0czogUmVhZE9wdGlvbnMgPSB7fSk6IEZlZWRSZWNvcmRbXSB7XHJcbiAgaWYgKCFhY2Nlc3MuY2FuUmVhZChjaGF0SWQpKSByZXR1cm4gW11cclxuICByZXR1cm4gZmVlZC5yZWFkKGNoYXRJZCwgb3B0cylcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NTIyNFx1NjVBRFx1NEUwMFx1Njc2MSBkaXJlY3RlZCBcdThCQjBcdTVGNTVcdTY2MkZcdTU0MjZcdThEQjNcdTU5MUZcdTY1QjBcdTlDOUNcdTMwMDFcdTUzRUZcdTRFRTVcdTYzNkVcdTZCNjRcdTVGMDBcdTYyMTZcdTdFRURcdTRGMUFcdThCRERcdTMwMDJcclxuICogbGl2ZSBcdTY1MzZcdTUyMzBcdTc2ODRcdTYwNTJcdTRFM0EgdHJ1ZVx1RkYxQlx1NTZERVx1ODg2NVx1Njc2NVx1NzY4NFx1NjMwOVx1MzAwQ2F0IFx1OERERFx1NzNCMFx1NTcyOCBcdTIyNjQgMTAgXHU1MjA2XHU5NDlGXHUzMDBEXHU1MjI0XHU1QjlBXHVGRjA4XHU2NzJBXHU2NzY1XHU2NUY2XHU5NUY0XHU0RTVGXHU3Qjk3XHU2NUIwXHU5QzlDXHVGRjA5XHUzMDAyXHJcbiAqIEBwYXJhbSByZWMgZmVlZCBcdThCQjBcdTVGNTVcdUZGMDhcdThDMDNcdTc1MjhcdTY1QjlcdTUzRUFcdTVCRjkgZGlyZWN0ZWQgXHU4QkIwXHU1RjU1XHU4QzAzXHU3NTI4XHVGRjA5XHUzMDAyXHJcbiAqIEBwYXJhbSBub3cgXHU1RjUzXHU1MjREXHU2NUY2XHU1MjNCXHVGRjA4bXNcdUZGMDlcdUZGMENcdTc1MzFcdThDMDNcdTc1MjhcdTY1QjlcdTZDRThcdTUxNjVcdTMwMDJcclxuICogQHJldHVybnMgXHU2NUIwXHU5QzlDXHU4RkQ0XHU1NkRFIHRydWVcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBpc0ZyZXNoRGlyZWN0ZWQocmVjOiBGZWVkUmVjb3JkLCBub3c6IG51bWJlcik6IGJvb2xlYW4ge1xyXG4gIGlmIChyZWMuc3JjID09PSAnbGl2ZScpIHJldHVybiB0cnVlXHJcbiAgcmV0dXJuIG5vdyAtIHJlYy5hdCA8PSBGUkVTSF9ESVJFQ1RFRF9NU1xyXG59XHJcbiIsICIvLyBMdW1hIFx1MDBCNyBcdTVCQkZcdTRFM0JcdTUzNEFcdThGQjlcdUZGMDhEU0ggXHU2M0QyXHU0RUY2XHU1MTY1XHU1M0UzXHVGRjA5XHJcbi8vXHJcbi8vIFx1NTNFQVx1NTA1QVx1ODhDNVx1OTE0RFx1RkYxQVx1NUVGQVx1NjVFNVx1NUZEN1x1NTY2OCBcdTIxOTIgXHU1RUZBXHU2M0E3XHU1MjM2XHU5NzYyIFx1MjE5MiBcdTYzMDJcdTk3NjJcdTY3N0ZcdThERUZcdTc1MzEgXHUyMTkyIFx1NjNBNVx1NjNEMlx1NEVGNlx1NzUxRlx1NTQ3RFx1NTQ2OFx1NjcxRlx1MzAwMlxyXG4vLyBcdTUxNzdcdTRGNTNcdTUyMDZcdTVDNDJcdUZGMUFcclxuLy8gICAtIGhvc3QvY29udHJvbC50c1x1RkYxQVx1OTE0RFx1N0Y2RVx1MzAwMVNub3dMdW1hIFx1OEZEQlx1N0EwQlx1NEUwRVx1NjNBNVx1NTE2NVx1MzAwMVx1NzJCNlx1NjAwMVx1NUZFQlx1NzE2N1x1RkYwOFx1NEUwRFx1OEJBNCBIVFRQXHVGRjA5XHJcbi8vICAgLSBob3N0L3JvdXRlcy50c1x1RkYxQS9sdW1hL2FwaS8qIFx1NzY4NCBIVFRQIFx1OEJFRFx1NEU0OVx1RkYwOFx1NEUwRFx1NTA1QVx1NEUxQVx1NTJBMVx1NTIyNFx1NjVBRFx1RkYwOVxyXG4vLyAgIC0gb25lYm90L3Nub3dsdW1hL1x1RkYxQVNub3dMdW1hIFx1NjhDMFx1NkQ0Qlx1MzAwMVx1NjNBN1x1NTIzNlx1NTNGMFx1NUJBMlx1NjIzN1x1N0FFRlx1MzAwMVx1OEZEQlx1N0EwQlx1N0JBMVx1NzQwNlxyXG4vLyAgIC0gb25lYm90L2dhdGV3YXkudHNcdUZGMUFPbmVCb3QgXHU0RThCXHU0RUY2XHU2M0E1XHU1MTY1XHVGRjA4XHU2QjYzXHU1NDExIFdTICsgXHU2NUFEXHU3RUJGXHU5MUNEXHU4RkRFXHVGRjA5XHJcbi8vICAgLSBxcS1tc2ctc3RvcmUvXHVGRjFBXHU2MTFGXHU3N0U1XHU1QzQyXHVGRjA4XHU2NzQzXHU5NjUwIC8gZmVlZCAvIFx1NTZERVx1ODg2NSAvIFx1NEU4Qlx1NEVGNlx1NTE2NVx1NTNFM1x1RkYwOVx1RkYwQ1x1NTNFQVx1NEVDRSBpbmRleC50cyBcdTVCRkNcdTUxNjVcclxuLy8gXHU4RkQ4XHU2Q0ExXHU1MDVBXHU3Njg0XHVGRjFBXHU0RjFBXHU4QkREIC8gXHU4QkEyXHU5NjA1IC8gXHU0RUZCXHU1MkExIC8gXHU1QkExXHU2Mjc5XHU1NkRFXHU4REVGXHVGRjA4XHU4OUMxIG1hcmtkb3duL1x1NTIwNlx1NkI2NVx1NUI5RVx1NzNCMFx1NjVCOVx1Njg0OC5tZCBcdTdCMkMgMyBcdTZCNjVcdThENzdcdUZGMDlcdTMwMDJcclxuLy9cclxuLy8gXHU2Q0U4XHU2MTBGXHVGRjFBXHU4RkQ5XHU0RTJBXHU2NTg3XHU0RUY2XHU2NjJGIFR5cGVTY3JpcHQgXHU2RTkwXHU3ODAxXHVGRjBDRFNIIFx1NUI5RVx1OTY0NVx1NTJBMFx1OEY3RFx1NzY4NFx1NjYyRiBzY3JpcHRzL2J1aWxkLWhvc3QubWpzIFx1NjI1M1x1NTFGQVx1Njc2NVx1NzY4NCBkaXN0L2hvc3QuanNcdTMwMDJcclxuLy8gXHU2NTM5XHU1QjhDXHU1RkM1XHU5ODdCIGBucG0gcnVuIGJ1aWxkOmhvc3RgIFx1NUU3Nlx1OTFDRFx1NTQyRiBEU0hcdTMwMDJcclxuXHJcbmltcG9ydCB7IGNyZWF0ZUxvZ2dlciB9IGZyb20gJy4vY29yZS9sb2dnZXIuanMnXHJcbmltcG9ydCB7IGNyZWF0ZUNvbnRyb2wgfSBmcm9tICcuL2hvc3QvY29udHJvbC5qcydcclxuaW1wb3J0IHsgcmVnaXN0ZXJSb3V0ZXMgfSBmcm9tICcuL2hvc3Qvcm91dGVzLmpzJ1xyXG5pbXBvcnQgeyBjcmVhdGVNb2NrUVEsIHJlZ2lzdGVyTW9ja1JvdXRlcyB9IGZyb20gJy4vbW9jay1xcS9pbmRleC5qcydcclxuaW1wb3J0IHsgY3JlYXRlRXZlbnRDbGllbnQgfSBmcm9tICcuL29uZWJvdC9nYXRld2F5LmpzJ1xyXG5pbXBvcnQge1xyXG4gIGNyZWF0ZUFnZW50TG9vcCxcclxuICBjcmVhdGVIb3N0TGxtLFxyXG4gIHJlZ2lzdGVyQWdlbnRSb3V0ZXMsXHJcbn0gZnJvbSAnLi9xcS1hZ2VudC1sb29wL2luZGV4LmpzJ1xyXG5pbXBvcnQgdHlwZSB7IEhvc3REZWZhdWx0TW9kZWwsIEhvc3RMbG1TZXJ2aWNlIH0gZnJvbSAnLi9xcS1hZ2VudC1sb29wL2luZGV4LmpzJ1xyXG5pbXBvcnQgeyBjcmVhdGVGZWVkUnVudGltZSwgZmV0Y2hGcmllbmRIaXN0b3J5LCBmZXRjaEdyb3VwSGlzdG9yeSB9IGZyb20gJy4vcXEtbXNnLXN0b3JlL2luZGV4LmpzJ1xyXG5pbXBvcnQgdHlwZSB7IEhvc3RDb250ZXh0IH0gZnJvbSAnLi90eXBlcy9ob3N0LWNvbnRleHQuanMnXHJcblxyXG4vKiogXHU2M0QyXHU0RUY2XHU1NDBEXHVGRjFBXHU0RTBFIGNvcmRpcy5wYXRjaC55bWwgXHU5MUNDXHU3Njg0IGlkIFx1NEUwMFx1ODFGNFx1RkYwQ1x1NjVFNVx1NUZEN1x1NTQ4Q1x1OTc2Mlx1Njc3Rlx1OTFDQ1x1OTBGRFx1NjMwOVx1OEZEOVx1NEUyQVx1NTQwRFx1NUI1N1x1NjI3RVx1NUI4M1x1MzAwMiAqL1xyXG5leHBvcnQgY29uc3QgbmFtZSA9ICdsdW1hJ1xyXG5cclxuLyoqIFx1OTcwMFx1ODk4MVx1NzY4NFx1NUJCRlx1NEUzQlx1NjcwRFx1NTJBMVx1RkYxQVx1OTc2Mlx1Njc3Rlx1NjNBNVx1NTNFM1x1ODk4MVx1NzUyOCB3ZWJTZXJ2ZXJcdUZGMUJcdTZDQTFcdTY3MDlcdTVCODNcdTVDMzFcdTUzRUFcdThERDFcdTU0MEVcdTUzRjBcdTc2ODQgU25vd0x1bWEgXHU3QkExXHU3NDA2XHUzMDAyICovXHJcbmV4cG9ydCBjb25zdCBpbmplY3QgPSBbJ3dlYlNlcnZlciddXHJcblxyXG4vKiogXHU5NzYyXHU2NzdGXHU2M0E1XHU1M0UzXHU1MjREXHU3RjAwXHVGRjBDXHU3RjUxXHU5ODc1XHU1MzRBXHU4RkI5XHU1MTk5XHU2QjdCXHU1NDBDXHU0RTAwXHU0RTJBXHU1MDNDXHUzMDAyICovXHJcbmNvbnN0IFBSRUZJWCA9ICcvbHVtYS9hcGknXHJcblxyXG4vKipcclxuICogXHU2M0QyXHU0RUY2XHU2MzAyXHU4RjdEXHU1MTY1XHU1M0UzXHVGRjBDXHU3NTMxIERTSCBcdTU3MjhcdTZGQzBcdTZEM0JcdThCRTVcdTYzRDJcdTRFRjZcdTY1RjZcdThDMDNcdTc1MjhcdTMwMDJcclxuICogQHBhcmFtIGN0eCBEU0ggXHU1QkJGXHU0RTNCXHU0RTBBXHU0RTBCXHU2NTg3XHVGRjA4XHU3NTI4XHU1MjMwXHU3Njg0XHU2NzBEXHU1MkExXHU4OUMxIHNyYy90eXBlcy9ob3N0LWNvbnRleHQudHNcdUZGMDlcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBhcHBseShjdHg6IEhvc3RDb250ZXh0KTogdm9pZCB7XHJcbiAgY29uc3QgbG9nZ2VyID0gY3JlYXRlTG9nZ2VyKHsgZHNoOiBjdHggfSlcclxuICBjb25zdCBsb2cgPSBsb2dnZXIuY2hpbGQoJ2NvcmUnKVxyXG4gIGNvbnN0IGNvbnRyb2wgPSBjcmVhdGVDb250cm9sKGxvZ2dlcilcclxuICAvLyBcdTY3NDNcdTk2NTAgLyBcdTVCNThcdTUwQTggLyBcdTU2REVcdTg4NjVcdTc2ODRcdThGRDBcdTg4NENcdTY1RjZcdUZGMUJcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTUzRDZcdTVGNTNcdTUyNERcdTkxNERcdTdGNkVcdTVGRUJcdTcxNjdcdUZGMDhcdTY1MzlcdTUzRjdcdTU0MEVcdTk3NjBcdTkxQ0RcdTU0MkZcdThEREZcdTk2OEZcdUZGMDlcdUZGMENcclxuICAvLyBcdTRFM0JcdTRFQkFcdTUzRjdcdTZCQ0ZcdTZCMjFcdTczQjBcdTUzRDZcdUZGMDhcdTY3NDNcdTk2NTBcdTc3RURcdThERUZcdTRFMEVcdTYyOTVcdTkwMTJcdTUyMjRcdTVCOUFcdTdBQ0JcdTUzNzNcdThEREZcdTk2OEZcdUZGMDlcdTMwMDJcclxuICBjb25zdCBzZXR0aW5ncyA9IGNvbnRyb2wuY29uZmlnKCkuY29uZmlnXHJcbiAgY29uc3QgcnVudGltZSA9IGNyZWF0ZUZlZWRSdW50aW1lKHtcclxuICAgIC8vIFx1NEUzQlx1NEVCQVx1NTNGN1x1NkJDRlx1NkIyMVx1NzNCMFx1NTNENlx1RkYxQVx1OTc2Mlx1Njc3Rlx1NjUzOVx1NTNGN1x1NTQwRVx1Njc0M1x1OTY1MFx1NzdFRFx1OERFRlx1NEUwRVx1NTZERVx1ODg2NVx1N0FDQlx1NTM3M1x1OERERlx1OTY4Rlx1RkYwOFx1NEUwRSBQb2xpY3kgXHU3MEVEXHU3NTFGXHU2NTQ4XHU1M0UzXHU1Rjg0XHU0RTAwXHU4MUY0XHVGRjA5XHJcbiAgICBvd25lclVpbjogKCkgPT4gY29udHJvbC5jb25maWcoKS5jb25maWcudXNlclFRLFxyXG4gICAgc2VsZlVpbjogc2V0dGluZ3MuYm90UVEsXHJcbiAgICBsb2c6IGxvZ2dlci5jaGlsZCgnc3RvcmUnKSxcclxuICAgIC8vIFx1NTZERVx1ODg2NVx1OTc2MFx1NUI4M1x1NjJDOVx1N0Y1MVx1NTE3M1x1NTM4Nlx1NTNGMlx1RkYxQlx1NTczMFx1NTc0MFx1NkJDRlx1NkIyMVx1NzNCMFx1OEJGQlx1RkYwQ1x1OTc2Mlx1Njc3Rlx1NjUzOVx1NEU4Nlx1OTE0RFx1N0Y2RVx1NEUwQlx1NEUwMFx1OEY2RVx1ODFFQVx1NTJBOFx1NzUxRlx1NjU0OFxyXG4gICAgZmV0Y2g6IGFzeW5jIChjaGF0SWQsIHBhZ2UpID0+IHtcclxuICAgICAgY29uc3QgZW5kcG9pbnQgPSBjb250cm9sLmVuZHBvaW50KClcclxuICAgICAgaWYgKGNoYXRJZC5zdGFydHNXaXRoKCdncm91cDonKSkge1xyXG4gICAgICAgIHJldHVybiBmZXRjaEdyb3VwSGlzdG9yeShlbmRwb2ludCwgY2hhdElkLnNsaWNlKCdncm91cDonLmxlbmd0aCksIHsgc2VxOiBwYWdlLnNlcSwgY291bnQ6IHBhZ2UuY291bnQgfSlcclxuICAgICAgfVxyXG4gICAgICBpZiAoY2hhdElkLnN0YXJ0c1dpdGgoJ3ByaXZhdGU6JykpIHtcclxuICAgICAgICByZXR1cm4gZmV0Y2hGcmllbmRIaXN0b3J5KGVuZHBvaW50LCBjaGF0SWQuc2xpY2UoJ3ByaXZhdGU6Jy5sZW5ndGgpLCB7XHJcbiAgICAgICAgICBzZXE6IHBhZ2Uuc2VxLFxyXG4gICAgICAgICAgY291bnQ6IHBhZ2UuY291bnQsXHJcbiAgICAgICAgfSlcclxuICAgICAgfVxyXG4gICAgICB0aHJvdyBuZXcgRXJyb3IoYFx1NEYxQVx1OEJERCBpZCBcdTRFMERcdTU0MDhcdTZDRDVcdUZGMUEke2NoYXRJZH1gKVxyXG4gICAgfSxcclxuICB9KVxyXG5cclxuICBjb25zdCB3ZWJTZXJ2ZXIgPSBjdHgud2ViU2VydmVyXHJcbiAgaWYgKCF3ZWJTZXJ2ZXIpIHtcclxuICAgIGxvZy53YXJuKCdcdTVCQkZcdTRFM0JcdTZDQTFcdTY3MDkgd2ViU2VydmVyIFx1NjcwRFx1NTJBMVx1RkYwQ1x1OTc2Mlx1Njc3Rlx1NjNBNVx1NTNFM1x1NEUwRFx1NkNFOFx1NTE4Q1x1RkYwOFx1NTQwRVx1NTNGMFx1NzY4NCBTbm93THVtYSBcdTdCQTFcdTc0MDZcdTcxNjdcdTVFMzhcdUZGMDknKVxyXG4gIH0gZWxzZSB7XHJcbiAgICByZWdpc3RlclJvdXRlcyh7XHJcbiAgICAgIHdlYlNlcnZlcixcclxuICAgICAgZWZmZWN0OiAoaW5zdGFsbCwgbGFiZWwpID0+IGN0eC5lZmZlY3QoaW5zdGFsbCwgbGFiZWwpLFxyXG4gICAgICBwcmVmaXg6IFBSRUZJWCxcclxuICAgICAgY29udHJvbCxcclxuICAgICAgcnVudGltZSxcclxuICAgIH0pXHJcblxyXG4gICAgLy8gbW9jay1xcVx1RkYxQWFnZW50IFx1OEMwM1x1OEJENVx1OTc2Mlx1Njc3Rlx1NzUyOFx1NzY4NFx1NkEyMVx1NjJERiBRUVx1RkYwOFx1NTE4NVx1NUI1OFx1NjAwMVx1RkYwQ1x1NEUwRFx1OEZERSBTbm93THVtYVx1MzAwMVx1NEUwRFx1NTE5OSBmZWVkXHVGRjA5XHUzMDAyXHJcbiAgICBjb25zdCBtb2NrID0gY3JlYXRlTW9ja1FRKClcclxuICAgIHJlZ2lzdGVyTW9ja1JvdXRlcyh7XHJcbiAgICAgIHdlYlNlcnZlcixcclxuICAgICAgZWZmZWN0OiAoaW5zdGFsbCwgbGFiZWwpID0+IGN0eC5lZmZlY3QoaW5zdGFsbCwgbGFiZWwpLFxyXG4gICAgICBwcmVmaXg6IFBSRUZJWCxcclxuICAgICAgbW9jayxcclxuICAgIH0pXHJcblxyXG4gICAgLy8gYWdlbnQtbG9vcFx1RkYxQVx1OTc2Mlx1Njc3Rlx1NEUwQVx1NEVFNVx1NEVCQVx1N0M3Qlx1OEVBQlx1NEVGRFx1NTNEMVx1NzY4NFx1NkJDRlx1Njc2MVx1NkQ4OFx1NjA2Rlx1OTBGRFx1NEYxQVx1NTZERVx1OEMwM1x1NTIzMCBoYW5kbGVcdUZGMUJcclxuICAgIC8vIFx1NkEyMVx1NTc4Qlx1OEQ3MFx1NUJCRlx1NEUzQiBsbG0gXHU2NzBEXHU1MkExXHVGRjA4XHU2QkNGXHU2QjIxXHU1NTI0XHU5MTkyXHU3M0IwXHU1M0Q2XHVGRjBDXHU2NzBEXHU1MkExXHU1NDBFXHU2Q0U4XHU1MThDXHU0RTVGXHU4MEZEXHU3NTI4XHU0RTBBXHVGRjA5XHUzMDAyXHJcbiAgICBjb25zdCBhZ2VudCA9IGNyZWF0ZUFnZW50TG9vcCh7XHJcbiAgICAgIHByb3ZpZGVyOiBtb2NrLnByb3ZpZGVyLFxyXG4gICAgICBsbG06ICgpID0+XHJcbiAgICAgICAgY3JlYXRlSG9zdExsbSh7XHJcbiAgICAgICAgICBnZXRMbG06ICgpID0+IGN0eC5nZXQoJ2xsbScpIGFzIEhvc3RMbG1TZXJ2aWNlIHwgdW5kZWZpbmVkLFxyXG4gICAgICAgICAgZ2V0TW9kZWw6ICgpID0+IGN0eC5nZXQoJ2FnZW50RGVmYXVsdE1vZGVsJykgYXMgSG9zdERlZmF1bHRNb2RlbCB8IHVuZGVmaW5lZCxcclxuICAgICAgICB9KSxcclxuICAgICAgbm93OiAoKSA9PiBEYXRlLm5vdygpLFxyXG4gICAgICBsb2c6IChsaW5lKSA9PiBsb2cuaW5mbyhsaW5lKSxcclxuICAgIH0pXHJcbiAgICByZWdpc3RlckFnZW50Um91dGVzKHtcclxuICAgICAgd2ViU2VydmVyLFxyXG4gICAgICBlZmZlY3Q6IChpbnN0YWxsLCBsYWJlbCkgPT4gY3R4LmVmZmVjdChpbnN0YWxsLCBsYWJlbCksXHJcbiAgICAgIHByZWZpeDogUFJFRklYLFxyXG4gICAgICBhZ2VudCxcclxuICAgIH0pXHJcbiAgICBtb2NrLnNldEFnZW50KChyZWMpID0+IGFnZW50LmhhbmRsZShyZWMpKVxyXG4gIH1cclxuXHJcbiAgLy8gT25lQm90IFx1NEU4Qlx1NEVGNlx1NjNBNVx1NTE2NVx1RkYwOFx1NTIwNlx1NkI2NVx1NUI5RVx1NzNCMFx1NjVCOVx1Njg0OFx1N0IyQyAwIFx1NkI2NVx1RkYwOVx1RkYxQVx1OEZERSBTbm93THVtYSBcdTc2ODRcdTZCNjNcdTU0MTEgV1MgXHU2NTM2XHU1MTY4XHU5MUNGXHU0RThCXHU0RUY2XHUzMDAyXHJcbiAgLy8gXHU1NzMwXHU1NzQwXHU2QkNGXHU2QjIxXHU1QzFEXHU4QkQ1XHU5MEZEXHU3M0IwXHU4QkZCXHVGRjBDXHU5NzYyXHU2NzdGXHU2NTM5XHU0RTg2IFNub3dMdW1hIFx1NzZFRVx1NUY1NSAvIFx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1NEUwQlx1NEUwMFx1OEY2RVx1ODFFQVx1NTJBOFx1NzUxRlx1NjU0OFx1MzAwMlxyXG4gIGNvbnN0IGxpdmUgPSBjcmVhdGVFdmVudENsaWVudCh7XHJcbiAgICBlbmRwb2ludDogKCkgPT4gY29udHJvbC5lbmRwb2ludCgpLFxyXG4gICAgZXhwZWN0VWluOiBzZXR0aW5ncy5ib3RRUSxcclxuICAgIG9uRXZlbnQ6IChldikgPT4ge1xyXG4gICAgICAvLyBsb2cuZGVidWcoYHJhdyBldmVudDogJHtldi5wb3N0X3R5cGV9ICR7SlNPTi5zdHJpbmdpZnkoZXYpLnNsaWNlKDAsIDMwMCl9YClcclxuICAgICAgcnVudGltZS5pbmdyZXNzLm9uRXZlbnQoZXYpXHJcbiAgICB9LFxyXG4gICAgLy8gXHU4RkRFXHU2M0E1XHU1QzMxXHU3RUVBICsgXHU3NjdCXHU1RjU1XHU1M0Y3XHU2ODM4XHU1QkY5XHU5MDFBXHU4RkM3XHVGRjA4c2VsZl9pZCBcdTRFMERcdTdCMjZcdTc2ODRcdTRGMUFcdTg4QUJcdTRFMjJcdTVGMDNcdTVFNzZcdTY1QURcdTVGMDBcdUZGMDlcdTIxOTIgXHU2MzkyXHU0RTAwXHU2QjIxIHJlc3RhcnQgXHU1NkRFXHU4ODY1XHVGRjFCXHJcbiAgICAvLyBcdTRFMEFcdTk3NjIgU25vd0x1bWEgXHU1NDJGXHU1MkE4XHU1NDBFXHU5MEEzXHU2NzYxXHU0RUNEXHU3MTM2XHU0RkREXHU3NTU5XHVGRjFBXHU2Q0ExXHU5MTREIFdTIFx1NTczMFx1NTc0MFx1NjVGNlx1OTc2MFx1NUI4M1x1NTE1Q1x1NUU5NVxyXG4gICAgb25SZWFkeTogKCkgPT4gcnVudGltZS5zdGFydCgpLFxyXG4gICAgb25SZWNvbm5lY3Q6ICh7IGZyb20sIHRvIH0pID0+IHJ1bnRpbWUubm90ZURpc2Nvbm5lY3QoZnJvbSwgdG8pLFxyXG4gICAgbG9nOiBsb2dnZXIuY2hpbGQoJ2dhdGV3YXknKSxcclxuICB9KVxyXG5cclxuICBjdHguZWZmZWN0KFxyXG4gICAgKCkgPT4gKCkgPT4ge1xyXG4gICAgICAvLyBcdTUzNzhcdThGN0RcdTUzNzMgZmx1c2hcdUZGMENcdTRFMERcdTYzMDIgcHJvY2Vzcy5vbignZXhpdCcpXHJcbiAgICAgIHZvaWQgcnVudGltZS5jbG9zZSgpXHJcbiAgICB9LFxyXG4gICAgJ2x1bWE6IFx1NjExRlx1NzdFNVx1NUM0Mlx1NUI1OFx1NTBBOCcsXHJcbiAgKVxyXG5cclxuICBjdHguZWZmZWN0KCgpID0+IHtcclxuICAgIC8vIFx1NTJGRVx1NEU4Nlx1MzAwQ1x1ODFFQVx1NTJBOFx1NTQyRlx1NTJBOFx1MzAwRFx1NUMzMVx1NjI4QSBTbm93THVtYSBcdTYyQzlcdThENzdcdTY3NjVcdUZGMUJcdThENzdcdTY3NjVcdTRFNEJcdTU0MEVcdTUxOERcdTg4NjVcdTRFMDBcdTZCMjFcdTUzODZcdTUzRjJcdUZGMUFcclxuICAgIC8vIERTSCBcdTUxNzNcdTk1RURcdTY3MUZcdTk1RjRcdTc2ODRcdTZEODhcdTYwNkZcdThGRDhcdTU3MjhcdTdGNTFcdTUxNzNcdTkxQ0NcdUZGMENcdTU5MkFcdTY1RTlcdTYyQzlcdTRGMUFcdThGREVcdTRFMERcdTRFMEFcdTMwMDJcclxuICAgIC8vIFx1NTNFQVx1NTE1Q1x1NUU5NVx1MzAwQ1x1NkNBMVx1OTE0RCBXUyBcdTU3MzBcdTU3NDBcdTMwMERcdTc2ODRcdTU3M0FcdTY2NkZcdUZGMDhcdTkwQTNcdTY1RjYgb25SZWFkeSBcdTZDMzhcdThGRENcdTRFMERcdTRGMUFcdTY3NjVcdUZGMDlcdUZGMUJcdTkxNERcdTRFODYgV1MgXHU1QzMxXHU3QjQ5XHJcbiAgICAvLyBcdTMwMENcdThGREVcdTYzQTVcdTVDMzFcdTdFRUFcdTRFMTRcdTc2N0JcdTVGNTVcdTUzRjdcdTY4MzhcdTVCRjlcdTkwMUFcdThGQzdcdTMwMERcdTc2ODQgb25SZWFkeVx1MjAxNFx1MjAxNFx1OEZERVx1NzY4NFx1NEUwRFx1NjYyRlx1NTJBOVx1NjI0Qlx1ODFFQVx1NURGMVx1NzY4NFx1NTNGN1x1NjVGNlx1N0VERFx1NEUwRFx1NjJDOVx1NTM4Nlx1NTNGMlx1RkYwOFx1ODg0Q1x1NEUzQVx1ODg2OCBTLTAxXHVGRjA5XHJcbiAgICB2b2lkIGNvbnRyb2wuc3RhcnQoKS50aGVuKCgpID0+IHtcclxuICAgICAgaWYgKGNvbnRyb2wuZW5kcG9pbnQoKS53c1VybCA9PT0gJycpIHJ1bnRpbWUuc3RhcnQoKVxyXG4gICAgfSlcclxuICAgIHJldHVybiAoKSA9PiB7XHJcbiAgICAgIGNvbnRyb2wuc3RvcCgpXHJcbiAgICB9XHJcbiAgfSwgJ2x1bWE6IFNub3dMdW1hIFx1N0JBMVx1NzQwNicpXHJcblxyXG4gIGN0eC5lZmZlY3QoKCkgPT4ge1xyXG4gICAgLy8gXHU0RThCXHU0RUY2XHU1QkEyXHU2MjM3XHU3QUVGXHVGRjFBXHU4RkRFXHU2M0E1XHU1RkFBXHU3M0FGXHU4MUVBXHU1RTI2XHU5MUNEXHU4QkQ1XHU0RTBFXHU5MDAwXHU5MDdGXHVGRjBDU25vd0x1bWEgXHU2Q0ExXHU4RDc3XHU2NzY1XHU1QzMxXHU1MTQ4XHU3QTdBXHU4RjZDXHU5MUNEXHU2M0EyXHJcbiAgICBsaXZlLnN0YXJ0KClcclxuICAgIHJldHVybiAoKSA9PiB7XHJcbiAgICAgIHZvaWQgbGl2ZS5zdG9wKClcclxuICAgIH1cclxuICB9LCAnbHVtYTogT25lQm90IFx1NEU4Qlx1NEVGNlx1NjNBNVx1NTE2NScpXHJcbn1cclxuIl0sCiAgIm1hcHBpbmdzIjogIjtBQUtBLFNBQVMsZ0JBQWdCLGFBQWEsUUFBUSxVQUFVLGtCQUFrQjtBQUMxRSxTQUFTLFFBQUFBLGFBQVk7OztBQ0RyQixTQUFTLFlBQVksV0FBVyxjQUFjLFlBQVkscUJBQXFCO0FBQy9FLFNBQVMsZUFBZTtBQUN4QixTQUFTLFNBQVMsWUFBWTtBQVF2QixTQUFTLFVBQWtCO0FBQ2hDLFNBQU8sUUFBUSxJQUFJLFlBQVksS0FBSyxRQUFRLEdBQUcsTUFBTTtBQUN2RDtBQU9PLFNBQVMsV0FBVyxPQUF5QjtBQUNsRCxRQUFNLE9BQU8sUUFBUSxJQUFJLGlCQUFpQixLQUFLLFFBQVEsR0FBRyxnQkFBZ0IsTUFBTTtBQUNoRixTQUFPLEtBQUssTUFBTSxHQUFHLEtBQUs7QUFDNUI7QUFNTyxTQUFTLGFBQXFCO0FBQ25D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YW1lcyI6IFsiam9pbiIsICJuYW1lIiwgImpvaW4iLCAicGFkIiwgInNwYXduIiwgInJtU3luYyIsICJleGlzdHNTeW5jIiwgInJlYWRGaWxlU3luYyIsICJqb2luIiwgInJlYWRGaWxlU3luYyIsICJqb2luIiwgImV4aXN0c1N5bmMiLCAiaG9zdE9mIiwgImV4aXN0c1N5bmMiLCAidW5saW5rU3luYyIsICJqb2luIiwgImpvaW4iLCAiZXhpc3RzU3luYyIsICJ1bmxpbmtTeW5jIiwgIm9rIiwgInNwYXduIiwgInJtU3luYyIsICJuYW1lIiwgImtub3duIiwgImp1ZGdlSWRzIiwgIm5hbWUiLCAib25lTGluZSIsICJleGlzdHNTeW5jIiwgImpvaW4iLCAiam9pbiIsICJleGlzdHNTeW5jIiwgImFwcGVuZEZpbGVTeW5jIiwgIm1rZGlyU3luYyIsICJyZWFkRmlsZVN5bmMiLCAiam9pbiIsICJqb2luIiwgIm1rZGlyU3luYyIsICJhcHBlbmRGaWxlU3luYyIsICJyZWFkRmlsZVN5bmMiLCAic2xlZXAiLCAiZXhpc3RzU3luYyIsICJqb2luIiwgIm51bWJlck9yTnVsbCIsICJqb2luIiwgImV4aXN0c1N5bmMiLCAibWtkaXJTeW5jIiwgInJlYWRGaWxlU3luYyIsICJyZWFkZGlyU3luYyIsICJyZW5hbWVTeW5jIiwgInN0YXRTeW5jIiwgInVubGlua1N5bmMiLCAid3JpdGVGaWxlU3luYyIsICJqb2luIiwgInBhZCIsICJuYW1lIl0KfQo=
