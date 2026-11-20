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
  [/((?:access[_-]?token|token|password|passwd|pwd|secret|api[_-]?key|cookie|authorization)["']?\s*[:=]\s*["']?)([^\s"',;&]{4,})/gi, "$1***"],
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
    const pad = (n) => String(n).padStart(2, "0");
    const day = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
    const time = `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
    const entry = { t: now.getTime(), time, level, area, text };
    ring.push(entry);
    if (ring.length > RING_SIZE) ring.shift();
    try {
      appendFileSync(join2(ensureDir(dataDir("logs")), `luma-${day}.log`), `${day} ${time} [${level}] [${area}] ${text}
`, "utf8");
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
  function record(ok, message) {
    lastAttach = { at: Date.now(), ok, message };
    if (ok) log.info(message);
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
        log?.warn(`OneBot WS \u8FDE\u4E0D\u4E0A\uFF1A${hostOf(target.wsUrl)}\uFF08\u4E0B\u4E00\u8F6E\u81EA\u52A8\u91CD\u8BD5\uFF09`);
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
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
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
//# sourceMappingURL=data:application/json;base64,ewogICJ2ZXJzaW9uIjogMywKICAic291cmNlcyI6IFsic3JjL2NvcmUvbG9nZ2VyLnRzIiwgInNyYy9jb3JlL3N0b3JlLnRzIiwgInNyYy9jb3JlL3JlZGFjdC50cyIsICJzcmMvaG9zdC9jb250cm9sLnRzIiwgInNyYy9jb3JlL2NvbmZpZy50cyIsICJzcmMvb25lYm90L2FjdGlvbi50cyIsICJzcmMvb25lYm90L3Nub3dsdW1hL2RldGVjdC50cyIsICJzcmMvb25lYm90L3Nub3dsdW1hL21hbmFnZXIudHMiLCAic3JjL29uZWJvdC9zbm93bHVtYS93ZWJ1aS50cyIsICJzcmMvaG9zdC9yb3V0ZXMudHMiLCAic3JjL29uZWJvdC9nYXRld2F5LnRzIiwgInNyYy9xcS1tc2ctc3RvcmUvYWNjZXNzLnRzIiwgInNyYy9xcS1tc2ctc3RvcmUvYXVkaXQudHMiLCAic3JjL3FxLW1zZy1zdG9yZS9oaXN0b3J5LnRzIiwgInNyYy9xcS1tc2ctc3RvcmUvYmFja2ZpbGwudHMiLCAic3JjL3FxLW1zZy1zdG9yZS9jdXJzb3JzLnRzIiwgInNyYy9xcS1tc2ctc3RvcmUvZmVlZC50cyIsICJzcmMvcXEtbXNnLXN0b3JlL2luZ3Jlc3MudHMiLCAic3JjL3FxLW1zZy1zdG9yZS9ydW50aW1lLnRzIiwgInNyYy9xcS1tc2ctc3RvcmUvY29udGV4dC50cyIsICJzcmMvaG9zdC50cyJdLAogICJzb3VyY2VzQ29udGVudCI6IFsiLy8gTHVtYSBcdTAwQjcgXHU2NUU1XHU1RkQ3XHVGRjFBXHU2MzA5XHU1OTI5XHU1MTk5XHU2NTg3XHU0RUY2ICsgXHU1MTg1XHU1QjU4XHU3M0FGXHU1RjYyXHU3RjEzXHU1MUIyXHU3RUQ5XHU5NzYyXHU2NzdGXHU3NzBCXHUzMDAyXHU2MjQwXHU2NzA5XHU2NTg3XHU2NzJDXHU1MTQ4XHU4MTMxXHU2NTRGXHUzMDAyXHJcbi8vXHJcbi8vIFx1NEUzQVx1NEVDMFx1NEU0OFx1NEUwRFx1NzZGNFx1NjNBNSBjb25zb2xlLmxvZ1x1RkYxQVx1NUJCRlx1NEUzQlx1OEREMVx1NTcyOCBEU0ggXHU3Njg0IE5vZGUgXHU4RkRCXHU3QTBCXHU5MUNDXHVGRjBDXHU5NzYyXHU2NzdGXHU4OTgxXHU4MEZEXHU3NzBCXHU1MjMwXHUzMDBDXHU1MjFBXHU2MjREXHU1M0QxXHU3NTFGXHU0RTg2XHU0RUMwXHU0RTQ4XHUzMDBEXHVGRjBDXHJcbi8vIFx1NjI0MFx1NEVFNVx1NUZDNVx1OTg3Qlx1NzU1OVx1NEUwMFx1NEVGRFx1NTcyOFx1NTE4NVx1NUI1OFx1OTFDQ1x1RkYwQ1x1NzUzMSAvbHVtYS9hcGkvbG9ncyBcdThCRkJcdTUxRkFcdTY3NjVcdTMwMDJcclxuXHJcbmltcG9ydCB7IGFwcGVuZEZpbGVTeW5jLCByZWFkZGlyU3luYywgcm1TeW5jLCBzdGF0U3luYywgdW5saW5rU3luYyB9IGZyb20gJ25vZGU6ZnMnXHJcbmltcG9ydCB7IGpvaW4gfSBmcm9tICdub2RlOnBhdGgnXHJcblxyXG5pbXBvcnQgeyBkYXRhRGlyLCBlbnN1cmVEaXIgfSBmcm9tICcuL3N0b3JlLmpzJ1xyXG5pbXBvcnQgeyByZWRhY3QgfSBmcm9tICcuL3JlZGFjdC5qcydcclxuXHJcbi8qKiBcdTY1RTVcdTVGRDdcdTdFQTdcdTUyMkJcdUZGMDhcdTY1NzBcdTUwM0NcdThEOEFcdTU5MjdcdThEOEFcdTRFMjVcdTkxQ0RcdUZGMENcdTk3NjJcdTY3N0ZcdTYzMDlcdTdFQTdcdTUyMkJcdThGQzdcdTZFRTRcdTY1RjZcdTc1MjhcdUZGMDlcdTMwMDIgKi9cclxuZXhwb3J0IHR5cGUgTG9nTGV2ZWwgPSAnZGVidWcnIHwgJ2luZm8nIHwgJ3dhcm4nIHwgJ2Vycm9yJ1xyXG5cclxuLyoqIFx1NEUwMFx1Njc2MVx1NjVFNVx1NUZEN1x1RkYxQVx1OTc2Mlx1Njc3Rlx1NTM5Rlx1NjgzN1x1NUM1NVx1NzkzQVx1RkYwQ1x1NEUwRFx1NTE4RFx1ODlFM1x1Njc5MFx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIExvZ0VudHJ5IHtcclxuICAvKiogXHU2QkVCXHU3OUQyXHU2NUY2XHU5NUY0XHU2MjMzXHUzMDAyICovXHJcbiAgdDogbnVtYmVyXHJcbiAgLyoqIFx1NURGMlx1NjgzQ1x1NUYwRlx1NTMxNlx1NzY4NCBISDptbTpzc1x1MzAwMiAqL1xyXG4gIHRpbWU6IHN0cmluZ1xyXG4gIGxldmVsOiBMb2dMZXZlbFxyXG4gIC8qKiBcdTY3NjVcdTZFOTBcdTY4MDdcdTdCN0VcdUZGMUFjb3JlIC8gb25lYm90IC8gc25vd2x1bWFcdTMwMDIgKi9cclxuICBhcmVhOiBzdHJpbmdcclxuICAvKiogXHU1REYyXHU4MTMxXHU2NTRGXHU3Njg0XHU2QjYzXHU2NTg3XHUzMDAyICovXHJcbiAgdGV4dDogc3RyaW5nXHJcbn1cclxuXHJcbi8qKiBcdTk3NjJcdTU0MTFcdTY3RDBcdTRFMkFcdTUzM0FcdTU3REZcdTc2ODRcdTY1RTVcdTVGRDdcdTUxRkFcdTUzRTNcdUZGMDhsb2dnZXIuY2hpbGQoLi4uKSBcdTc2ODRcdThGRDRcdTU2REVcdTUwM0NcdUZGMDlcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBMb2dTaW5rIHtcclxuICBkZWJ1ZyguLi5hcmdzOiB1bmtub3duW10pOiB2b2lkXHJcbiAgaW5mbyguLi5hcmdzOiB1bmtub3duW10pOiB2b2lkXHJcbiAgd2FybiguLi5hcmdzOiB1bmtub3duW10pOiB2b2lkXHJcbiAgZXJyb3IoLi4uYXJnczogdW5rbm93bltdKTogdm9pZFxyXG59XHJcblxyXG4vKiogXHU2NUU1XHU1RkQ3XHU1NjY4XHVGRjFBXHU4RDFGXHU4RDIzXHU1MTk5XHU2NTg3XHU0RUY2XHUzMDAxXHU3NTU5XHU3RjEzXHU1MUIyXHUzMDAxXHU4RjZDXHU1M0QxXHU3RUQ5IERTSCBcdTgxRUFcdTVERjFcdTc2ODQgbG9nZ2VyXHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgTG9nZ2VyIHtcclxuICAvKiogXHU1M0Q2XHU0RTAwXHU0RTJBXHU1RTI2XHU1MzNBXHU1N0RGXHU2ODA3XHU3QjdFXHU3Njg0XHU2NUU1XHU1RkQ3XHU1MUZBXHU1M0UzXHUzMDAyICovXHJcbiAgY2hpbGQoYXJlYTogc3RyaW5nKTogTG9nU2lua1xyXG4gIC8qKiBcdTUzRDZcdTY3MDBcdThGRDFcdTc2ODRcdTgyRTVcdTVFNzJcdTY3NjFcdUZGMDhcdTY1QjBcdTc2ODRcdTU3MjhcdTU0MEVcdUZGMDlcdTMwMDIgKi9cclxuICByZWNlbnQobGltaXQ/OiBudW1iZXIpOiBMb2dFbnRyeVtdXHJcbiAgLyoqIFx1NkUwNVx1N0E3QVx1NTE4NVx1NUI1OFx1N0YxM1x1NTFCMlx1NTQ4Q1x1NjVFNVx1NUZEN1x1NjU4N1x1NEVGNlx1RkYwOFx1OEMwM1x1OEJENVx1NzUyOFx1MzAwQ1x1NkUwNVx1N0E3QVx1NjNEMlx1NEVGNlx1NjU3MFx1NjM2RVx1MzAwRFx1RkYwOVx1MzAwMiAqL1xyXG4gIGNsZWFyKCk6IHZvaWRcclxufVxyXG5cclxuLyoqIERTSCBcdTVCQkZcdTRFM0IgbG9nZ2VyIFx1NzY4NFx1NjcwMFx1NUMwRlx1NUY2Mlx1NjAwMVx1RkYwOFx1NkNBMVx1NjcwOVx1NEU1Rlx1NEUwRFx1NUY3MVx1NTRDRFx1NjNEMlx1NEVGNlx1NjVFNVx1NUZEN1x1RkYwOVx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIERzaExvZ2dlckhvc3Qge1xyXG4gIGxvZ2dlcj86IHtcclxuICAgIGluZm8/KG1lc3NhZ2U6IHN0cmluZyk6IHZvaWRcclxuICAgIHdhcm4/KG1lc3NhZ2U6IHN0cmluZyk6IHZvaWRcclxuICAgIGVycm9yPyhtZXNzYWdlOiBzdHJpbmcpOiB2b2lkXHJcbiAgfVxyXG59XHJcblxyXG4vKiogXHU1MTg1XHU1QjU4XHU5MUNDXHU0RkREXHU3NTU5XHU1OTFBXHU1QzExXHU2NzYxXHU3RUQ5XHU5NzYyXHU2NzdGXHUzMDAyICovXHJcbmNvbnN0IFJJTkdfU0laRSA9IDUwMFxyXG5jb25zdCBMRVZFTFM6IHJlYWRvbmx5IExvZ0xldmVsW10gPSBbJ2RlYnVnJywgJ2luZm8nLCAnd2FybicsICdlcnJvciddXHJcblxyXG4vKipcclxuICogXHU2MjhBXHU0RUZCXHU2MTBGXHU1M0MyXHU2NTcwXHU2MkZDXHU2MjEwXHU0RTAwXHU4ODRDXHU2NTg3XHU2NzJDXHVGRjFBRXJyb3IgXHU1M0Q2IG1lc3NhZ2VcdUZGMENcdTVCRjlcdThDNjFcdThENzAgSlNPTlx1MzAwMlxyXG4gKiBAcGFyYW0gdmFsdWUgXHU1MzU1XHU0RTJBXHU1M0MyXHU2NTcwXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NTNFRlx1NzZGNFx1NjNBNVx1NTE5OVx1OEZEQlx1NjVFNVx1NUZEN1x1NzY4NFx1NUI1N1x1N0IyNlx1NEUzMlx1MzAwMlxyXG4gKi9cclxuZnVuY3Rpb24gZm9ybWF0KHZhbHVlOiB1bmtub3duKTogc3RyaW5nIHtcclxuICBpZiAodmFsdWUgaW5zdGFuY2VvZiBFcnJvcikgcmV0dXJuIHZhbHVlLm1lc3NhZ2VcclxuICBpZiAodHlwZW9mIHZhbHVlID09PSAnc3RyaW5nJykgcmV0dXJuIHZhbHVlXHJcbiAgdHJ5IHtcclxuICAgIHJldHVybiBKU09OLnN0cmluZ2lmeSh2YWx1ZSlcclxuICB9IGNhdGNoIHtcclxuICAgIHJldHVybiBTdHJpbmcodmFsdWUpXHJcbiAgfVxyXG59XHJcblxyXG4vKipcclxuICogXHU1MjFCXHU1RUZBXHU2NUU1XHU1RkQ3XHU1NjY4XHUzMDAyXHJcbiAqIEBwYXJhbSBvcHRpb25zLmRzaCBEU0ggXHU1QkJGXHU0RTNCXHU0RTBBXHU0RTBCXHU2NTg3XHVGRjA4XHU2NzA5IGxvZ2dlciBcdTVDMzFcdTU0MENcdTZCNjVcdThGNkNcdTRFMDBcdTRFRkRcdThGQzdcdTUzQkJcdUZGMENcdTY1QjlcdTRGQkZcdTU3MjggRFNIIFx1N0VDOFx1N0FFRlx1OTFDQ1x1NzcwQlx1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gb3B0aW9ucy5yZXRhaW5EYXlzIFx1NjVFNVx1NUZEN1x1NjU4N1x1NEVGNlx1NEZERFx1NzU1OVx1NTkyOVx1NjU3MFx1RkYwQ1x1OEQ4NVx1NjcxRlx1NTcyOFx1NEUwQlx1NkIyMVx1NTE5OVx1NjVFNVx1NUZEN1x1NjVGNlx1NkUwNVx1NzQwNlx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTY1RTVcdTVGRDdcdTU2NjhcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBjcmVhdGVMb2dnZXIob3B0aW9uczogeyBkc2g/OiBEc2hMb2dnZXJIb3N0OyByZXRhaW5EYXlzPzogbnVtYmVyIH0gPSB7fSk6IExvZ2dlciB7XHJcbiAgY29uc3QgcmV0YWluRGF5cyA9IG9wdGlvbnMucmV0YWluRGF5cyA/PyAxNFxyXG4gIGNvbnN0IHJpbmc6IExvZ0VudHJ5W10gPSBbXVxyXG4gIGxldCBsYXN0Q2xlYW51cCA9IDBcclxuXHJcbiAgLyoqXHJcbiAgICogXHU1MjIwXHU2Mzg5XHU4RDg1XHU4RkM3XHU0RkREXHU3NTU5XHU1OTI5XHU2NTcwXHU3Njg0XHU2NUU1XHU1RkQ3XHU2NTg3XHU0RUY2XHVGRjA4XHU2NzAwXHU1OTFBIDYgXHU1QzBGXHU2NUY2XHU1MDVBXHU0RTAwXHU2QjIxXHVGRjA5XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gY2xlYW51cCgpOiB2b2lkIHtcclxuICAgIGNvbnN0IG5vdyA9IERhdGUubm93KClcclxuICAgIGlmIChub3cgLSBsYXN0Q2xlYW51cCA8IDYgKiAzNjAwXzAwMCkgcmV0dXJuXHJcbiAgICBsYXN0Q2xlYW51cCA9IG5vd1xyXG4gICAgY29uc3QgZGlyID0gZW5zdXJlRGlyKGRhdGFEaXIoJ2xvZ3MnKSlcclxuICAgIHRyeSB7XHJcbiAgICAgIGZvciAoY29uc3QgbmFtZSBvZiByZWFkZGlyU3luYyhkaXIpKSB7XHJcbiAgICAgICAgY29uc3QgcGF0aCA9IGpvaW4oZGlyLCBuYW1lKVxyXG4gICAgICAgIGlmIChub3cgLSBzdGF0U3luYyhwYXRoKS5tdGltZU1zID4gcmV0YWluRGF5cyAqIDg2NDAwXzAwMCkgdW5saW5rU3luYyhwYXRoKVxyXG4gICAgICB9XHJcbiAgICB9IGNhdGNoIHtcclxuICAgICAgLy8gXHU2RTA1XHU3NDA2XHU1OTMxXHU4RDI1XHU0RTBEXHU1RjcxXHU1NENEXHU1MTk5XHU2NUU1XHU1RkQ3XHJcbiAgICB9XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTUxOTlcdTRFMDBcdTY3NjFcdTY1RTVcdTVGRDdcdUZGMUFcdTgxMzFcdTY1NEYgXHUyMTkyIFx1OEZEQlx1NzNBRlx1NUY2Mlx1N0YxM1x1NTFCMiBcdTIxOTIgXHU4RkZEXHU1MkEwXHU2NTg3XHU0RUY2IFx1MjE5MiBcdThGNkNcdTdFRDkgRFNIXHUzMDAyXHJcbiAgICogQHBhcmFtIGxldmVsIFx1N0VBN1x1NTIyQlx1MzAwMlxyXG4gICAqIEBwYXJhbSBhcmVhIFx1NTMzQVx1NTdERlx1NjgwN1x1N0I3RVx1MzAwMlxyXG4gICAqIEBwYXJhbSBtZXNzYWdlIFx1NjcyQVx1ODEzMVx1NjU0Rlx1NzY4NFx1NkI2M1x1NjU4N1x1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NTE5OVx1NTE2NVx1NzY4NFx1OTBBM1x1Njc2MVx1OEJCMFx1NUY1NVx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIHdyaXRlKGxldmVsOiBMb2dMZXZlbCwgYXJlYTogc3RyaW5nLCBtZXNzYWdlOiBzdHJpbmcpOiBMb2dFbnRyeSB7XHJcbiAgICBjb25zdCB0ZXh0ID0gcmVkYWN0KG1lc3NhZ2UpXHJcbiAgICBjb25zdCBub3cgPSBuZXcgRGF0ZSgpXHJcbiAgICBjb25zdCBwYWQgPSAobjogbnVtYmVyKTogc3RyaW5nID0+IFN0cmluZyhuKS5wYWRTdGFydCgyLCAnMCcpXHJcbiAgICBjb25zdCBkYXkgPSBgJHtub3cuZ2V0RnVsbFllYXIoKX0tJHtwYWQobm93LmdldE1vbnRoKCkgKyAxKX0tJHtwYWQobm93LmdldERhdGUoKSl9YFxyXG4gICAgY29uc3QgdGltZSA9IGAke3BhZChub3cuZ2V0SG91cnMoKSl9OiR7cGFkKG5vdy5nZXRNaW51dGVzKCkpfToke3BhZChub3cuZ2V0U2Vjb25kcygpKX1gXHJcbiAgICBjb25zdCBlbnRyeTogTG9nRW50cnkgPSB7IHQ6IG5vdy5nZXRUaW1lKCksIHRpbWUsIGxldmVsLCBhcmVhLCB0ZXh0IH1cclxuICAgIHJpbmcucHVzaChlbnRyeSlcclxuICAgIGlmIChyaW5nLmxlbmd0aCA+IFJJTkdfU0laRSkgcmluZy5zaGlmdCgpXHJcbiAgICB0cnkge1xyXG4gICAgICBhcHBlbmRGaWxlU3luYyhqb2luKGVuc3VyZURpcihkYXRhRGlyKCdsb2dzJykpLCBgbHVtYS0ke2RheX0ubG9nYCksIGAke2RheX0gJHt0aW1lfSBbJHtsZXZlbH1dIFske2FyZWF9XSAke3RleHR9XFxuYCwgJ3V0ZjgnKVxyXG4gICAgfSBjYXRjaCB7XHJcbiAgICAgIC8vIFx1NzhDMVx1NzZEOFx1NkVFMSAvIFx1Njc0M1x1OTY1MFx1NEUwRFx1OERCM1x1NjVGNlx1NTNFQVx1NzU1OVx1NTE4NVx1NUI1OFx1OTFDQ1x1NzY4NFxyXG4gICAgfVxyXG4gICAgdHJ5IHtcclxuICAgICAgY29uc3QgaG9zdCA9IG9wdGlvbnMuZHNoPy5sb2dnZXJcclxuICAgICAgY29uc3QgbGluZSA9IGBsdW1hWyR7YXJlYX1dOiAke3RleHR9YFxyXG4gICAgICBpZiAobGV2ZWwgPT09ICdlcnJvcicpIGhvc3Q/LmVycm9yPy4obGluZSlcclxuICAgICAgZWxzZSBpZiAobGV2ZWwgPT09ICd3YXJuJykgaG9zdD8ud2Fybj8uKGxpbmUpXHJcbiAgICAgIGVsc2UgaWYgKGxldmVsID09PSAnaW5mbycpIGhvc3Q/LmluZm8/LihsaW5lKVxyXG4gICAgfSBjYXRjaCB7XHJcbiAgICAgIC8vIERTSCBsb2dnZXIgXHU1RjYyXHU3MkI2XHU1M0Q4XHU0RTg2XHU0RTVGXHU0RTBEXHU1RjcxXHU1NENEXHU2NzJDXHU2M0QyXHU0RUY2XHU2NUU1XHU1RkQ3XHJcbiAgICB9XHJcbiAgICBjbGVhbnVwKClcclxuICAgIHJldHVybiBlbnRyeVxyXG4gIH1cclxuXHJcbiAgcmV0dXJuIHtcclxuICAgIGNoaWxkKGFyZWE6IHN0cmluZyk6IExvZ1Npbmsge1xyXG4gICAgICBjb25zdCBzaW5rID0ge30gYXMgTG9nU2lua1xyXG4gICAgICBmb3IgKGNvbnN0IGxldmVsIG9mIExFVkVMUykge1xyXG4gICAgICAgIHNpbmtbbGV2ZWxdID0gKC4uLmFyZ3M6IHVua25vd25bXSk6IHZvaWQgPT4ge1xyXG4gICAgICAgICAgd3JpdGUobGV2ZWwsIGFyZWEsIGFyZ3MubWFwKGZvcm1hdCkuam9pbignICcpKVxyXG4gICAgICAgIH1cclxuICAgICAgfVxyXG4gICAgICByZXR1cm4gc2lua1xyXG4gICAgfSxcclxuICAgIHJlY2VudChsaW1pdCA9IDIwMCk6IExvZ0VudHJ5W10ge1xyXG4gICAgICByZXR1cm4gcmluZy5zbGljZSgtbGltaXQpXHJcbiAgICB9LFxyXG4gICAgY2xlYXIoKTogdm9pZCB7XHJcbiAgICAgIHJpbmcubGVuZ3RoID0gMFxyXG4gICAgICB0cnkge1xyXG4gICAgICAgIHJtU3luYyhkYXRhRGlyKCdsb2dzJyksIHsgcmVjdXJzaXZlOiB0cnVlLCBmb3JjZTogdHJ1ZSB9KVxyXG4gICAgICB9IGNhdGNoIHtcclxuICAgICAgICAvLyBcdTUyMjBcdTRFMERcdTYzODlcdTVDMzFcdTc1NTlcdTc3NDBcdUZGMENcdTRFMERcdTVGNzFcdTU0Q0RcdTkxNERcdTdGNkVcdTkxQ0RcdTdGNkVcclxuICAgICAgfVxyXG4gICAgfSxcclxuICB9XHJcbn1cclxuIiwgIi8vIEx1bWEgXHUwMEI3IFx1NjU3MFx1NjM2RVx1NzZFRVx1NUY1NVx1NEUwRSBKU09OIFx1OEJGQlx1NTE5OVx1RkYwOFx1NjcyQ1x1NUM0Mlx1NEUwRFx1NEY5RFx1OEQ1Nlx1NEVGQlx1NEY1NSBEU0ggLyBPbmVCb3QgXHU0RUUzXHU3ODAxXHVGRjA5XHJcbi8vXHJcbi8vIFx1NjI0MFx1NjcwOVx1ODQzRFx1NzZEOFx1NzY4NFx1NEUxQ1x1ODk3Rlx1OTBGRFx1NjUzRSAlVVNFUlBST0ZJTEUlXFwuZHNoXFxwbHVnaW5zLWRhdGFcXGx1bWFcXCBcdTRFMEJcdUZGMENcdTkxQ0RcdTg4QzVcdTUzNDdcdTdFQTdcdTRFMERcdTRFMjJcdTMwMDJcclxuLy8gXHU1MTk5XHU2NTg3XHU0RUY2XHU0RTAwXHU1RjhCXHUzMDBDXHU1MTQ4XHU1MTk5XHU0RTM0XHU2NUY2XHU2NTg3XHU0RUY2XHU1MThEXHU2NTM5XHU1NDBEXHUzMDBEXHVGRjBDXHU5MDdGXHU1MTREXHU4RkRCXHU3QTBCXHU4OEFCXHU1RjNBXHU2NzQwXHU2NUY2XHU3NTU5XHU0RTBCXHU1MzRBXHU2MjJBIEpTT05cdTMwMDJcclxuXHJcbmltcG9ydCB7IGV4aXN0c1N5bmMsIG1rZGlyU3luYywgcmVhZEZpbGVTeW5jLCByZW5hbWVTeW5jLCB3cml0ZUZpbGVTeW5jIH0gZnJvbSAnbm9kZTpmcydcclxuaW1wb3J0IHsgaG9tZWRpciB9IGZyb20gJ25vZGU6b3MnXHJcbmltcG9ydCB7IGRpcm5hbWUsIGpvaW4gfSBmcm9tICdub2RlOnBhdGgnXHJcblxyXG5leHBvcnQgeyBleGlzdHNTeW5jIH1cclxuXHJcbi8qKlxyXG4gKiBEU0ggXHU0RTNCXHU3NkVFXHU1RjU1XHVGRjFBXHU0RjE4XHU1MTQ4XHU4QkZCXHU3M0FGXHU1ODgzXHU1M0Q4XHU5MUNGIERTSF9IT01FXHVGRjBDXHU1NDI2XHU1MjE5XHU3NTI4IH4vLmRzaFx1MzAwMlxyXG4gKiBAcmV0dXJucyBEU0ggXHU2NTcwXHU2MzZFXHU2ODM5XHU3NkVFXHU1RjU1XHU3Njg0XHU3RUREXHU1QkY5XHU4REVGXHU1Rjg0XHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gZHNoSG9tZSgpOiBzdHJpbmcge1xyXG4gIHJldHVybiBwcm9jZXNzLmVudi5EU0hfSE9NRSB8fCBqb2luKGhvbWVkaXIoKSwgJy5kc2gnKVxyXG59XHJcblxyXG4vKipcclxuICogXHU2M0QyXHU0RUY2XHU2NTcwXHU2MzZFXHU3NkVFXHU1RjU1XHVGRjFBXHU5RUQ4XHU4QkE0IH4vLmRzaC9wbHVnaW5zLWRhdGEvbHVtYS9cdUZGMENcdTUzRUZcdTc1MjggTFVNQV9EQVRBX0RJUiBcdTg5ODZcdTc2RDZcdUZGMDhcdTZENEJcdThCRDVcdTc1MjhcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIHBhcnRzIFx1NEY5RFx1NkIyMVx1NjJGQ1x1NTcyOFx1NjU3MFx1NjM2RVx1NzZFRVx1NUY1NVx1NTQwRVx1OTc2Mlx1NzY4NFx1NUI1MFx1OERFRlx1NUY4NFx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTYyRkNcdTU5N0RcdTc2ODRcdTdFRERcdTVCRjlcdThERUZcdTVGODRcdUZGMDhcdTRFMERcdTRGRERcdThCQzFcdTVCNThcdTU3MjhcdUZGMDlcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBkYXRhRGlyKC4uLnBhcnRzOiBzdHJpbmdbXSk6IHN0cmluZyB7XHJcbiAgY29uc3QgYmFzZSA9IHByb2Nlc3MuZW52LkxVTUFfREFUQV9ESVIgfHwgam9pbihkc2hIb21lKCksICdwbHVnaW5zLWRhdGEnLCAnbHVtYScpXHJcbiAgcmV0dXJuIGpvaW4oYmFzZSwgLi4ucGFydHMpXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTkxNERcdTdGNkVcdTY1ODdcdTRFRjZcdThERUZcdTVGODRcdUZGMUF+Ly5kc2gvcGx1Z2lucy1kYXRhL2x1bWEvY29uZmlnLmpzb25cdTMwMDJcclxuICogQHJldHVybnMgXHU3RUREXHU1QkY5XHU4REVGXHU1Rjg0XHVGRjA4XHU0RTBEXHU0RkREXHU4QkMxXHU1QjU4XHU1NzI4XHVGRjA5XHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gY29uZmlnRmlsZSgpOiBzdHJpbmcge1xyXG4gIHJldHVybiBkYXRhRGlyKCdjb25maWcuanNvbicpXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTc4NkVcdTRGRERcdTc2RUVcdTVGNTVcdTVCNThcdTU3MjhcdUZGMDhcdTkwMTJcdTVGNTJcdTUyMUJcdTVFRkFcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIHBhdGggXHU3NkVFXHU2ODA3XHU3NkVFXHU1RjU1XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NTQwQ1x1NEUwMFx1NEUyQVx1OERFRlx1NUY4NFx1RkYwQ1x1NjVCOVx1NEZCRlx1OTRGRVx1NUYwRlx1NEY3Rlx1NzUyOFx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIGVuc3VyZURpcihwYXRoOiBzdHJpbmcpOiBzdHJpbmcge1xyXG4gIG1rZGlyU3luYyhwYXRoLCB7IHJlY3Vyc2l2ZTogdHJ1ZSB9KVxyXG4gIHJldHVybiBwYXRoXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdThCRkIgSlNPTiBcdTY1ODdcdTRFRjZcdUZGMUJcdTY1ODdcdTRFRjZcdTRFMERcdTVCNThcdTU3MjhcdTMwMDFcdTUxODVcdTVCQjlcdTU3NEZcdTYzODlcdTMwMDFcdTVCNTdcdTZCQjVcdTdDN0JcdTU3OEJcdTRFMERcdTVCRjlcdTkwRkRcdTkwMDBcdTU2REUgZmFsbGJhY2tcdUZGMENcdTRFMERcdTYyOUJcdTVGMDJcdTVFMzhcdTMwMDJcclxuICogQHBhcmFtIGZpbGUgXHU2NTg3XHU0RUY2XHU3RUREXHU1QkY5XHU4REVGXHU1Rjg0XHUzMDAyXHJcbiAqIEBwYXJhbSBmYWxsYmFjayBcdTlFRDhcdThCQTRcdTUwM0NcdUZGMDhcdTRGMjBcdTUxRkRcdTY1NzBcdTUyMTlcdTZCQ0ZcdTZCMjFcdTczQjBcdTdCOTdcdUZGMDlcdTMwMDJcclxuICogQHJldHVybnMgXHU4OUUzXHU2NzkwXHU1MUZBXHU3Njg0XHU1MDNDXHU2MjE2IGZhbGxiYWNrXHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gcmVhZEpzb248VD4oZmlsZTogc3RyaW5nLCBmYWxsYmFjazogVCk6IFQge1xyXG4gIHRyeSB7XHJcbiAgICBsZXQgdGV4dCA9IHJlYWRGaWxlU3luYyhmaWxlLCAndXRmOCcpXHJcbiAgICBpZiAodGV4dC5jaGFyQ29kZUF0KDApID09PSAweGZlZmYpIHRleHQgPSB0ZXh0LnNsaWNlKDEpXHJcbiAgICByZXR1cm4gSlNPTi5wYXJzZSh0ZXh0KSBhcyBUXHJcbiAgfSBjYXRjaCB7XHJcbiAgICByZXR1cm4gZmFsbGJhY2tcclxuICB9XHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTUxOTkgSlNPTiBcdTY1ODdcdTRFRjZcdUZGMDhVVEYtOFx1MzAwMTIgXHU3QTdBXHU2ODNDXHU3RjI5XHU4RkRCXHUzMDAxXHU1MTQ4XHU1MTk5XHU0RTM0XHU2NUY2XHU2NTg3XHU0RUY2XHU1MThEXHU2NTM5XHU1NDBEXHVGRjA5XHUzMDAyXHJcbiAqIEBwYXJhbSBmaWxlIFx1NjU4N1x1NEVGNlx1N0VERFx1NUJGOVx1OERFRlx1NUY4NFx1RkYwQ1x1NzIzNlx1NzZFRVx1NUY1NVx1NEYxQVx1ODFFQVx1NTJBOFx1NTIxQlx1NUVGQVx1MzAwMlxyXG4gKiBAcGFyYW0gdmFsdWUgXHU0RUZCXHU2MTBGXHU1M0VGXHU1RThGXHU1MjE3XHU1MzE2XHU1MDNDXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIHdyaXRlSnNvbihmaWxlOiBzdHJpbmcsIHZhbHVlOiB1bmtub3duKTogdm9pZCB7XHJcbiAgZW5zdXJlRGlyKGRpcm5hbWUoZmlsZSkpXHJcbiAgY29uc3QgdG1wID0gYCR7ZmlsZX0udG1wLSR7cHJvY2Vzcy5waWR9YFxyXG4gIHdyaXRlRmlsZVN5bmModG1wLCBKU09OLnN0cmluZ2lmeSh2YWx1ZSwgbnVsbCwgMiksICd1dGY4JylcclxuICByZW5hbWVTeW5jKHRtcCwgZmlsZSlcclxufVxyXG4iLCAiLy8gTHVtYSBcdTAwQjcgXHU4MTMxXHU2NTRGXHVGRjFBdG9rZW5cdTMwMDFcdTVCQzZcdTc4MDFcdTMwMDFDb29raWUgXHU0RTBEXHU4QkI4XHU1MzlGXHU2ODM3XHU1MUZBXHU3M0IwXHU1NzI4XHU2NUU1XHU1RkQ3XHU1NDhDXHU5NzYyXHU2NzdGXHU2M0E1XHU1M0UzXHU5MUNDXHUzMDAyXHJcblxyXG4vKiogXHU1NkZBXHU1QjlBXHU4OUM0XHU1MjE5XHVGRjFBXHU1RTM4XHU4OUMxXHU3Njg0XHUzMDBDXHU3NzBCXHU4RDc3XHU2NzY1XHU1QzMxXHU2NjJGXHU1QkM2XHU5NEE1XHUzMDBEXHU3Njg0XHU1MTk5XHU2Q0Q1XHVGRjBDXHU0RTAwXHU1RjhCXHU2MkI5XHU2MjEwICoqKlx1MzAwMiAqL1xyXG5jb25zdCBQQVRURVJOUzogUmVhZG9ubHlBcnJheTxyZWFkb25seSBbUmVnRXhwLCBzdHJpbmddPiA9IFtcclxuICAvLyBBdXRob3JpemF0aW9uOiBCZWFyZXIgeHh4XHVGRjA4XHU4OTgxXHU1MTQ4XHU0RThFXHU0RTBCXHU5NzYyXHU3Njg0IGtleT12YWx1ZVx1RkYwQ1x1NTQyNlx1NTIxOVx1NTNFQVx1NTI2OSBcIkJlYXJlclwiIFx1ODhBQlx1NjJCOVx1NjM4OVx1RkYwOVxyXG4gIFsvKEF1dGhvcml6YXRpb25bXCInXT9cXHMqWzo9XVxccypbXCInXT8pKD86QmVhcmVyXFxzKyk/W0EtWmEtejAtOS5ffisvPS1dezgsfS9naSwgJyQxKioqJ10sXHJcbiAgLy8ga2V5PXZhbHVlIC8ga2V5OiB2YWx1ZVxyXG4gIFsvKCg/OmFjY2Vzc1tfLV0/dG9rZW58dG9rZW58cGFzc3dvcmR8cGFzc3dkfHB3ZHxzZWNyZXR8YXBpW18tXT9rZXl8Y29va2llfGF1dGhvcml6YXRpb24pW1wiJ10/XFxzKls6PV1cXHMqW1wiJ10/KShbXlxcc1wiJyw7Jl17NCx9KS9naSwgJyQxKioqJ10sXHJcbiAgLy8gQmVhcmVyIHh4eFxyXG4gIFsvKEJlYXJlclxccyspW0EtWmEtejAtOS5ffisvPS1dezgsfS9nLCAnJDEqKionXSxcclxuICAvLyBzay0gXHU1RjAwXHU1OTM0XHU3Njg0XHU1QkM2XHU5NEE1XHJcbiAgWy9cXGJzay1bQS1aYS16MC05Xy1dezE2LH1cXGIvZywgJ3NrLSoqKiddLFxyXG4gIC8vIFVSTCBcdTY3RTVcdThCRTJcdTUzQzJcdTY1NzBcdTkxQ0NcdTc2ODQgdG9rZW5cclxuICBbLyhbPyZdKD86dG9rZW58YWNjZXNzX3Rva2VufGtleSk9KVteJlxcc10rL2dpLCAnJDEqKionXSxcclxuXVxyXG5cclxuLyoqIFx1OEZEMFx1ODg0Q1x1NjVGNlx1NzY3Qlx1OEJCMFx1NzY4NFx1NjU0Rlx1NjExRlx1NTAzQ1x1RkYwOFx1NkJENFx1NTk4Mlx1NUY1M1x1NTI0RCBPbmVCb3QgdG9rZW5cdUZGMDlcdUZGMUFcdTUxRkFcdTczQjBcdTVDMzFcdTY1NzRcdTZCQjVcdTY2RkZcdTYzNjJcdTMwMDIgKi9cclxuY29uc3Qga25vd24gPSBuZXcgU2V0PHN0cmluZz4oKVxyXG5cclxuLyoqXHJcbiAqIFx1NzY3Qlx1OEJCMFx1NEUwMFx1NEUyQVx1NjU0Rlx1NjExRlx1NTAzQ1x1RkYwQ1x1NEU0Qlx1NTQwRVx1NjI0MFx1NjcwOVx1NjVFNVx1NUZENyAvIFx1NjNBNVx1NTNFM1x1NjU4N1x1NjcyQ1x1OTFDQ1x1NTFGQVx1NzNCMFx1NUI4M1x1OTBGRFx1NEYxQVx1ODhBQlx1NjJCOVx1NjM4OVx1MzAwMlxyXG4gKiBAcGFyYW0gdmFsdWUgXHU2NTRGXHU2MTFGXHU1MDNDXHVGRjFCXHU3N0VEXHU0RThFIDYgXHU1QjU3XHU3QjI2XHU3Njg0XHU0RTBEXHU3NjdCXHU4QkIwXHVGRjA4XHU1OTJBXHU1QkI5XHU2NjEzXHU4QkVGXHU0RjI0XHU2QjYzXHU1RTM4XHU2NTg3XHU2NzJDXHVGRjA5XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIHJlZ2lzdGVyU2VjcmV0KHZhbHVlOiB1bmtub3duKTogdm9pZCB7XHJcbiAgY29uc3QgdGV4dCA9IFN0cmluZyh2YWx1ZSA/PyAnJylcclxuICBpZiAodGV4dC5sZW5ndGggPj0gNikga25vd24uYWRkKHRleHQpXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTYyOEFcdTRFMDBcdTZCQjVcdTY1ODdcdTY3MkNcdTkxQ0NcdTVERjJcdTc3RTVcdTc2ODRcdTY1NEZcdTYxMUZcdTUwM0NcdTMwMDFcdTVFMzhcdTg5QzFcdTVCQzZcdTk0QTVcdTUxOTlcdTZDRDVcdTUxNjhcdTkwRThcdTY2RkZcdTYzNjJcdTYyMTAgKioqXHUzMDAyXHJcbiAqIEBwYXJhbSB0ZXh0IFx1NTM5Rlx1NTlDQlx1NjU4N1x1NjcyQ1x1RkYwOFx1NEVGQlx1NjEwRlx1N0M3Qlx1NTc4Qlx1RkYwQ1x1NTE4NVx1OTBFOFx1OEY2Q1x1NUI1N1x1N0IyNlx1NEUzMlx1RkYwOVx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTgxMzFcdTY1NEZcdTU0MEVcdTc2ODRcdTY1ODdcdTY3MkNcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiByZWRhY3QodGV4dDogdW5rbm93bik6IHN0cmluZyB7XHJcbiAgbGV0IG91dCA9IFN0cmluZyh0ZXh0ID8/ICcnKVxyXG4gIGZvciAoY29uc3QgdmFsdWUgb2Yga25vd24pIHtcclxuICAgIGlmICh2YWx1ZSAmJiBvdXQuaW5jbHVkZXModmFsdWUpKSBvdXQgPSBvdXQuc3BsaXQodmFsdWUpLmpvaW4oJyoqKicpXHJcbiAgfVxyXG4gIGZvciAoY29uc3QgW3JlLCByZXBdIG9mIFBBVFRFUk5TKSBvdXQgPSBvdXQucmVwbGFjZShyZSwgcmVwKVxyXG4gIHJldHVybiBvdXRcclxufVxyXG4iLCAiLy8gTHVtYSBcdTAwQjcgXHU2M0E3XHU1MjM2XHU5NzYyXHVGRjFBXHU5MTREXHU3RjZFXHUzMDAxU25vd0x1bWEgXHU4RkRCXHU3QTBCXHU0RTBFXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU2M0E1XHU1MTY1XHUzMDAxXHU5NzYyXHU2NzdGXHU3MkI2XHU2MDAxXHUzMDAyXHJcbi8vXHJcbi8vIFx1MjZBMCBRUSBcdTdGNTFcdTUxNzNcdUZGMDhPbmVCb3RcdUZGMDlcdTc2ODRcdThGREVcdTYzQTVcdTkwM0JcdThGOTFcdTVERjJcdTc5RkJcdTk2NjRcdUZGMENcdTdCNDlcdTc3NDBcdTkxQ0RcdTUxOTlcdUZGMUFcdThGRDlcdTkxQ0NcdTRFMERcdTYzMDFcdTY3MDlcdTRFRkJcdTRGNTVcdThGREVcdTYzQTVcdTcyQjZcdTYwMDFcdUZGMENcclxuLy8gICBcdTUzRUFcdTRGRERcdTc1NTlcdTMwMENcdThCRkIgU25vd0x1bWEgXHU5MTREXHU3RjZFXHU5MUNDXHU3Njg0XHU1NzMwXHU1NzQwXHUzMDBEXHU4RkQ5XHU0RTAwXHU0RTJBXHU4MEZEXHU1MjlCXHVGRjA4XHU3NTI4XHU2NzY1XHU1MjI0XHU2NUFEXHU1QjgzXHU2NzA5XHU2Q0ExXHU2NzA5XHU1NzI4XHU4REQxXHUzMDAxXHU3QUVGXHU1M0UzXHU1NzI4XHU1NEVBXHVGRjA5XHUzMDAyXHJcbi8vIFx1NTIwNlx1NUM0Mlx1RkYxQVx1OEZEOVx1OTFDQ1x1NTNFQVx1OEJBNFx1MzAwQ1x1OTE0RFx1N0Y2RSArIFNub3dMdW1hIFx1N0JBMVx1NzQwNlx1NTY2OCArIFx1ODQzRFx1NzZEOFx1MzAwRFx1RkYwQ1x1NEUwRFx1OEJBNCBIVFRQXHVGRjA4cmVxL3JlcyBcdTU3MjggaG9zdC9yb3V0ZXMudHNcdUZGMDlcdTMwMDFcclxuLy8gXHU0RTBEXHU4QkE0XHU5NzYyXHU2NzdGIFVJXHVGRjBDXHU2MjQwXHU0RUU1XHU4MEZEXHU4MTMxXHU3OUJCIHdlYlNlcnZlciBcdTUzNTVcdTcyRUNcdTZENEJcdThCRDVcdTMwMDJcclxuXHJcbmltcG9ydCB7IHNwYXduIH0gZnJvbSAnbm9kZTpjaGlsZF9wcm9jZXNzJ1xyXG5pbXBvcnQgeyBybVN5bmMgfSBmcm9tICdub2RlOmZzJ1xyXG5cclxuaW1wb3J0IHsgbG9hZENvbmZpZywgbWVyZ2VDb25maWcsIHNhdmVDb25maWcgfSBmcm9tICcuLi9jb3JlL2NvbmZpZy5qcydcclxuaW1wb3J0IHR5cGUgeyBMdW1hQ29uZmlnIH0gZnJvbSAnLi4vY29yZS9jb25maWcuanMnXHJcbmltcG9ydCB0eXBlIHsgTG9nZ2VyLCBMb2dFbnRyeSB9IGZyb20gJy4uL2NvcmUvbG9nZ2VyLmpzJ1xyXG5pbXBvcnQgeyByZWdpc3RlclNlY3JldCB9IGZyb20gJy4uL2NvcmUvcmVkYWN0LmpzJ1xyXG5pbXBvcnQgeyBjb25maWdGaWxlLCBkYXRhRGlyLCBlbnN1cmVEaXIgfSBmcm9tICcuLi9jb3JlL3N0b3JlLmpzJ1xyXG5pbXBvcnQgeyBjYWxsQWN0aW9uLCBmYWlsVGV4dCB9IGZyb20gJy4uL29uZWJvdC9hY3Rpb24uanMnXHJcbmltcG9ydCB7IGRldGVjdEluc3RhbGwsIERPV05MT0FEX1BBR0UsIHJlYWRPbmVCb3RFbmRwb2ludCB9IGZyb20gJy4uL29uZWJvdC9zbm93bHVtYS9kZXRlY3QuanMnXHJcbmltcG9ydCB0eXBlIHsgRGV0ZWN0ZWRFbmRwb2ludCwgSW5zdGFsbEluZm8gfSBmcm9tICcuLi9vbmVib3Qvc25vd2x1bWEvZGV0ZWN0LmpzJ1xyXG5pbXBvcnQgeyBjcmVhdGVTbm93THVtYU1hbmFnZXIsIGRlc2NyaWJlUHJvY2Vzc0xpc3RFcnJvciB9IGZyb20gJy4uL29uZWJvdC9zbm93bHVtYS9tYW5hZ2VyLmpzJ1xyXG5pbXBvcnQgdHlwZSB7IEF0dGFjaFJlc3VsdCwgU25vd0x1bWFNYW5hZ2VyIH0gZnJvbSAnLi4vb25lYm90L3Nub3dsdW1hL21hbmFnZXIuanMnXHJcbmltcG9ydCB0eXBlIHsgU25vd0x1bWFQcm9jZXNzIH0gZnJvbSAnLi4vb25lYm90L3Nub3dsdW1hL3dlYnVpLmpzJ1xyXG5cclxuLyoqIFx1OTc2Mlx1Njc3RiAvc3RhdHVzIFx1OEZENFx1NTZERVx1NzY4NFx1NUI4Q1x1NjU3NFx1NUZFQlx1NzE2N1x1RkYwOFx1NTI0RFx1N0FFRiBzcmMvY2xpZW50L2FwaS50cyBcdTc2ODQgU3RhdHVzUGF5bG9hZCBcdTRFMEVcdTZCNjRcdTVCRjlcdTVFOTRcdUZGMDlcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBQYW5lbFN0YXR1cyB7XHJcbiAgb2s6IHRydWVcclxuICBib3RRUTogc3RyaW5nXHJcbiAgLyoqIFx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1NzY4NFx1NjYzNVx1NzlGMFx1RkYwOFx1NEVDRVx1OEZEQlx1N0EwQlx1NTIxN1x1ODg2OFx1OTFDQ1x1OEJBNFx1NTIzMFx1NzY4NFx1RkYxQlx1OEZEOFx1NkNBMVx1OEJBNFx1NTIzMFx1NUMzMVx1NjYyRlx1N0E3QVx1NEUzMlx1RkYwOVx1MzAwMiAqL1xyXG4gIGJvdE5pY2tuYW1lOiBzdHJpbmdcclxuICBzbm93bHVtYToge1xyXG4gICAgZGlyOiBzdHJpbmdcclxuICAgIGluc3RhbGxlZDogYm9vbGVhblxyXG4gICAgcmVhc29uOiBzdHJpbmdcclxuICAgIHZlcnNpb246IHN0cmluZ1xyXG4gICAgLyoqIFNub3dMdW1hIFx1OTE0RFx1N0Y2RVx1OTFDQ1x1OEJGQlx1NTIzMFx1NzY4NCBPbmVCb3QgXHU1NzMwXHU1NzQwXHVGRjA4XHU4QkNBXHU2NUFEXHU3NTI4XHVGRjFBXHU3QUVGXHU1M0UzXHU5MTREXHU1NzI4XHU1NEVBXHVGRjA5XHUzMDAyICovXHJcbiAgICBlbmRwb2ludEZvdW5kOiBib29sZWFuXHJcbiAgICBodHRwVXJsOiBzdHJpbmdcclxuICAgIHdzVXJsOiBzdHJpbmdcclxuICAgIC8qKiBcdTczQjBcdTU3MjhcdTY3MDlcdTZDQTFcdTY3MDlcdTU3MjhcdThGRDBcdTg4NENcdUZGMDhcdTYzQTdcdTUyMzZcdTUzRjBcdTgwRkRcdTU2REVcdThCRERcdUZGMENcdTYyMTZcdTdBRUZcdTUzRTNcdTU3MjhcdTc2RDFcdTU0MkNcdUZGMENcdTYyMTZcdTYzRDJcdTRFRjZcdTU0MkZcdTUyQThcdTc2ODRcdThGREJcdTdBMEJcdThGRDhcdTZEM0JcdTc3NDBcdUZGMDlcdTMwMDIgKi9cclxuICAgIHJ1bm5pbmc6IGJvb2xlYW5cclxuICAgIC8qKiBcdTk3NjJcdTY3N0ZcdTUyMUFcdTcwQjlcdTRFODZcdTMwMENcdTU0MkZcdTUyQThcdTMwMERcdUZGMENcdThGRDhcdTU3MjhcdTdCNDlcdTdFRDNcdTY3OUNcdTMwMDIgKi9cclxuICAgIHN0YXJ0aW5nOiBib29sZWFuXHJcbiAgICAvKiogXHU2QkNGXHU2QjIxXHU1NDJGXHU1MkE4IERTSCBcdTY1RjZcdTgxRUFcdTUyQThcdTU0MkZcdTUyQThcdUZGMDhcdTk3NjJcdTY3N0ZcdTVGMDBcdTUxNzNcdUZGMDlcdTMwMDIgKi9cclxuICAgIGF1dG9TdGFydDogYm9vbGVhblxyXG4gICAgLyoqIFx1NjYyRlx1NEUwRFx1NjYyRlx1NjNEMlx1NEVGNlx1ODFFQVx1NURGMVx1NTQyRlx1NTJBOFx1NzY4NFx1OEZEOVx1NEUyQVx1OEZEQlx1N0EwQlx1MzAwMiAqL1xyXG4gICAgb3duczogYm9vbGVhblxyXG4gICAgLyoqIFx1NjNBN1x1NTIzNlx1NTNGMFx1RkYwOFdlYlVJXHVGRjA5XHU4RkQ5XHU0RTAwXHU0RkE3XHVGRjFBXHU5NzYyXHU2NzdGXHU4OTgxXHU3NTI4XHU1QjgzXHU1MjI0XHU2NUFEXHUzMDBDXHU4MEZEXHU0RTBEXHU4MEZEXHU2M0E1XHU1MTY1XHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHUzMDBEXHUzMDAyICovXHJcbiAgICB3ZWJ1aToge1xyXG4gICAgICAvKiogXHU2M0E3XHU1MjM2XHU1M0YwXHU1NzMwXHU1NzQwXHUzMDAyICovXHJcbiAgICAgIHVybDogc3RyaW5nXHJcbiAgICAgIC8qKiBcdTYzRDJcdTRFRjZcdTY3MDBcdThGRDFcdTRFMDBcdTZCMjFcdTVERjJcdTc3RTVcdTc2ODRcdTc2N0JcdTVGNTVcdTdFRDNcdThCQkFcdUZGMDhcdTRFMERcdTUxOERcdTc1MjhcdThGNkVcdThCRTJcdTg5RTZcdTUzRDFcdTc2N0JcdTVGNTVcdUZGMDlcdTMwMDIgKi9cclxuICAgICAgbG9nZ2VkSW46IGJvb2xlYW5cclxuICAgICAgLyoqIFx1NzY3Qlx1NUY1NVx1NEUwRFx1NEUwQVx1NjVGNlx1NzY4NFx1NEUwMFx1NTNFNVx1NEVCQVx1OEJERFx1MzAwMiAqL1xyXG4gICAgICBtZXNzYWdlOiBzdHJpbmdcclxuICAgICAgLyoqIFx1NzY3Qlx1NUY1NVx1NzJCNlx1NjAwMVx1NTIwNlx1N0M3Qlx1RkYxQXVua25vd24gLyB1bmF1dGhvcml6ZWQgLyBtdXN0LWNoYW5nZSAvIGxvY2tlZCAvIHN0YWxlIFx1N0I0OVx1MzAwMiAqL1xyXG4gICAgICBjb2RlOiBzdHJpbmdcclxuICAgICAgLyoqIFx1NUJDNlx1NzgwMVx1NjYyRlx1NjNEMlx1NEVGNlx1ODFFQVx1NTJBOFx1NzUxRlx1NjIxMFx1NzY4NFx1RkYwOFx1OTc2Mlx1Njc3Rlx1NTNFRlx1NEVFNVx1NjYzRVx1NzkzQVx1RkYwOVx1MzAwMiAqL1xyXG4gICAgICBwYXNzd29yZEF1dG86IGJvb2xlYW5cclxuICAgIH1cclxuICAgIC8qKiBcdTY3MDBcdThGRDFcdTRFMDBcdTZCMjFcdTMwMENcdTYzQTVcdTUxNjVcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTMwMERcdTc2ODRcdTdFRDNcdThCQkFcdTMwMDIgKi9cclxuICAgIGF0dGFjaDogQXR0YWNoUmVzdWx0XHJcbiAgfVxyXG4gIGNvbmZpZ0ZpbGU6IHN0cmluZ1xyXG4gIGRvd25sb2FkUGFnZTogc3RyaW5nXHJcbiAgbG9nczogTG9nRW50cnlbXVxyXG59XHJcblxyXG4vKiogXHU2M0E3XHU1MjM2XHU5NzYyXHU1QkY5XHU1OTE2XHU2NkI0XHU5NzMyXHU3Njg0XHU1MkE4XHU0RjVDXHVGRjFBXHU4REVGXHU3NTMxXHU1QzQyXHU5MDEwXHU0RTJBXHU4RjZDXHU1M0QxXHVGRjBDXHU4MUVBXHU4RUFCXHU0RTBEXHU1MDVBXHU0RTFBXHU1MkExXHU1MjI0XHU2NUFEXHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgTHVtYUNvbnRyb2wge1xyXG4gIC8qKiBcdTYzRDJcdTRFRjZcdTg4QzVcdThGN0RcdTY1RjZcdThDMDNcdTc1MjhcdUZGMUFcdTUyRkVcdTRFODZcdTMwMENcdTgxRUFcdTUyQThcdTU0MkZcdTUyQThcdTMwMERcdTVDMzFcdTYyOEEgU25vd0x1bWEgXHU2MkM5XHU4RDc3XHU2NzY1XHVGRjFCcmVzb2x2ZSBcdTY1RjZcdTgxRUFcdTUyQThcdTU0MkZcdTUyQTggLyBcdTgxRUFcdTUyQThcdTYzQTVcdTUxNjVcdTVERjJcdTVDM0RcdTUyOUJcdTUwNUFcdThGQzdcdTMwMDIgKi9cclxuICBzdGFydCgpOiBQcm9taXNlPHZvaWQ+XHJcbiAgLyoqIFx1NjNEMlx1NEVGNlx1NTM3OFx1OEY3RFx1NjVGNlx1OEMwM1x1NzUyOFx1RkYxQVx1NTA1Q1x1NjM4OVx1ODFFQVx1NURGMVx1NTQyRlx1NTJBOFx1NzY4NCBTbm93THVtYVx1MzAwMiAqL1xyXG4gIHN0b3AoKTogdm9pZFxyXG4gIC8qKiBcdTYyRkNcdTRFMDBcdTRFRkRcdTk3NjJcdTY3N0ZcdTg5ODFcdTc2ODRcdTVCOENcdTY1NzRcdTcyQjZcdTYwMDFcdTMwMDIgKi9cclxuICBzdGF0dXMoKTogUGFuZWxTdGF0dXNcclxuICAvKiogXHU4QkZCXHU1RjUzXHU1MjREXHU5MTREXHU3RjZFXHVGRjA4XHU5NzYyXHU2NzdGIEdFVCAvY29uZmlnXHVGRjA5XHUzMDAyICovXHJcbiAgY29uZmlnKCk6IHsgb2s6IHRydWU7IGNvbmZpZzogTHVtYUNvbmZpZzsgY29uZmlnRmlsZTogc3RyaW5nIH1cclxuICAvKiogXHU1NDA4XHU1RTc2XHU1RTc2XHU0RkREXHU1QjU4XHU5NzYyXHU2NzdGXHU2M0QwXHU0RUE0XHU3Njg0XHU5MTREXHU3RjZFXHVGRjA4XHU5NzYyXHU2NzdGIFBPU1QgL2NvbmZpZ1x1RkYwOVx1MzAwMiAqL1xyXG4gIHNhdmUocGF0Y2g6IHVua25vd24pOiB7IG9rOiB0cnVlOyBjb25maWc6IEx1bWFDb25maWc7IHN0YXR1czogUGFuZWxTdGF0dXMgfVxyXG4gIC8qKiBcdTUzRDZcdTY3MDBcdThGRDFcdTY1RTVcdTVGRDdcdUZGMDhcdTk3NjJcdTY3N0YgR0VUIC9sb2dzXHVGRjA5XHUzMDAyICovXHJcbiAgbG9ncyhsaW1pdD86IG51bWJlcik6IHsgb2s6IHRydWU7IGxvZ3M6IExvZ0VudHJ5W10gfVxyXG4gIC8qKiBcdTU3MjhcdTdDRkJcdTdFREZcdTY1ODdcdTRFRjZcdTdCQTFcdTc0MDZcdTU2NjhcdTkxQ0NcdTYyNTNcdTVGMDBcdTY1RTVcdTVGRDdcdTY1ODdcdTRFRjZcdTU5MzlcdUZGMDhcdTk3NjJcdTY3N0ZcdTMwMENcdTYyNTNcdTVGMDBcdTY1RTVcdTVGRDdcdTY1ODdcdTRFRjZcdTU5MzlcdTMwMERcdTYzMDlcdTk0QUVcdUZGMDlcdTMwMDIgKi9cclxuICBvcGVuTG9nc0RpcigpOiBQcm9taXNlPHsgb2s6IGJvb2xlYW47IG1lc3NhZ2U6IHN0cmluZyB9PlxyXG4gIC8qKiBcdTZFMDVcdTdBN0FcdTYzRDJcdTRFRjZcdTY1NzBcdTYzNkVcdUZGMDhcdTkxNERcdTdGNkUgKyBcdTY1RTVcdTVGRDcgKyBcdTRGMUFcdThCRERcdTdGMTNcdTVCNThcdUZGMDlcdUZGMENcdTk3NjJcdTY3N0ZcdTMwMENcdThDMDNcdThCRDVcdTMwMERcdTYzMDlcdTk0QUVcdTc1MjhcdTMwMDIgKi9cclxuICByZXNldCgpOiB7IG9rOiB0cnVlOyBjb25maWc6IEx1bWFDb25maWc7IHN0YXR1czogUGFuZWxTdGF0dXMgfVxyXG4gIC8qKiBcdTY4MjFcdTlBOENcdTY3RDBcdTRFMkFcdTc2RUVcdTVGNTVcdTY2MkZcdTRFMERcdTY2MkZcdTgwRkRcdTc1MjhcdTc2ODQgU25vd0x1bWFcdUZGMDhcdTk3NjJcdTY3N0ZcdThGOTNcdTUxNjVcdTY4NDZcdThGQjlcdTRFMEFcdTc2ODRcdTUzNzNcdTY1RjZcdTY4QzBcdTY3RTVcdUZGMENcdTRFMERcdTUyQThcdTVERjJcdTRGRERcdTVCNThcdTc2ODRcdTkxNERcdTdGNkVcdUZGMDlcdTMwMDIgKi9cclxuICBjaGVja0RpcihkaXI6IHN0cmluZyk6IHsgb2s6IHRydWU7IGluc3RhbGxlZDogYm9vbGVhbjsgcmVhc29uOiBzdHJpbmc7IHZlcnNpb246IHN0cmluZyB9XHJcbiAgLyoqIFx1NTQyRlx1NTJBOCBTbm93THVtYVx1RkYwOFx1OTc2Mlx1Njc3Rlx1MzAwQ1x1NTQyRlx1NTJBOCBTbm93THVtYVx1MzAwRFx1NjMwOVx1OTRBRVx1RkYwOVx1MzAwMiAqL1xyXG4gIHNub3dsdW1hU3RhcnQoKTogUHJvbWlzZTx7IG9rOiBib29sZWFuOyBtZXNzYWdlOiBzdHJpbmcgfT5cclxuICAvKiogXHU1M0VBXHU3RUQ5XHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU2Q0U4XHU1MTY1IGhvb2tcdUZGMDhcdTk3NjJcdTY3N0ZcdTMwMENcdTYzQTVcdTUxNjVcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTMwMERcdTYzMDlcdTk0QUVcdUZGMDlcdTMwMDJcdTRGMjAgcGlkIFx1NjVGNlx1NTNFQVx1NkNFOFx1NTE2NVx1OEZEOVx1NEUwMFx1NEUyQVx1OEZEQlx1N0EwQlx1MzAwMiAqL1xyXG4gIHNub3dsdW1hQXR0YWNoKHBpZD86IG51bWJlcik6IFByb21pc2U8eyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nIH0+XHJcbiAgLyoqIFx1NjRBNFx1OTUwMFx1NkNFOFx1NTE2NVx1MzAwMiAqL1xyXG4gIHNub3dsdW1hVW5sb2FkKHBpZD86IG51bWJlcik6IFByb21pc2U8eyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nIH0+XHJcbiAgLyoqIFx1OEJGQiBRUSBcdThGREJcdTdBMEJcdTUyMTdcdTg4NjhcdUZGMDhcdTk3NjJcdTY3N0ZcdTMwMENcdTc3MEJcdTc3MEJcdTY3MDlcdTU0RUFcdTRFOUIgUVEgXHU4RkRCXHU3QTBCXHUzMDBEXHVGRjA5XHUzMDAyICovXHJcbiAgc25vd2x1bWFQcm9jZXNzZXMoKTogUHJvbWlzZTx7IG9rOiBib29sZWFuOyBtZXNzYWdlPzogc3RyaW5nOyBsaXN0OiBTbm93THVtYVByb2Nlc3NbXSB9PlxyXG4gIC8qKiBcdThCQTlcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTdFRDlcdTdCQTFcdTc0MDZcdTU0NThcdTUzRDFcdTRFMDBcdTY3NjFcdTgxRUFcdTZENEJcdTZEODhcdTYwNkZcdUZGMDhcdTU0MTFcdTVCRkNcdTdCMkMgNSBcdTZCNjVcdUZGMDlcdTMwMDIgKi9cclxuICBzbm93bHVtYVRlc3RTZW5kKCk6IFByb21pc2U8eyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nIH0+XHJcbiAgLyoqIFx1OTFDRFx1N0Y2RSBTbm93THVtYSBcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQzZcdTc4MDFcdUZGMDhcdTRFNEJcdTUyNERcdTYyNEJcdTUyQThcdThCQkVcdThGQzdcdTVCQzZcdTc4MDFcdTMwMDFcdTYzRDJcdTRFRjZcdTc2N0JcdTRFMERcdTRFMEFcdTY1RjZcdTc1MjhcdUZGMDlcdTMwMDIgKi9cclxuICBzbm93bHVtYVJlc2V0UGFzc3dvcmQoKTogUHJvbWlzZTx7IG9rOiBib29sZWFuOyBtZXNzYWdlOiBzdHJpbmcgfT5cclxuICAvKiogXHU3M0IwXHU1NzI4XHU1QjU4XHU3Njg0XHU2M0E3XHU1MjM2XHU1M0YwXHU1QkM2XHU3ODAxXHVGRjA4XHU5NzYyXHU2NzdGXHUzMDBDXHU2NjNFXHU3OTNBXHU1QkM2XHU3ODAxXHUzMDBEXHVGRjBDXHU1M0VBXHU1NzI4XHU2NzJDXHU2NzNBXHU5NzYyXHU2NzdGXHU5MUNDXHU3NzBCXHVGRjA5XHUzMDAyICovXHJcbiAgc25vd2x1bWFQYXNzd29yZCgpOiB7IG9rOiB0cnVlOyBwYXNzd29yZDogc3RyaW5nOyBhdXRvOiBib29sZWFuIH1cclxuICAvKiogXHU3M0IwXHU4QkZCIE9uZUJvdCBcdTdGNTFcdTUxNzNcdTU3MzBcdTU3NDBcdUZGMDhcdTU2REVcdTg4NjVcdTZCQ0ZcdTZCMjFcdTkwRkRcdTUzRDZcdTY3MDBcdTY1QjBcdTkxNERcdTdGNkVcdUZGMENcdTY1MzlcdTdBRUZcdTUzRTNcdTU0MEVcdTRFMEJcdTRFMDBcdThGNkVcdTgxRUFcdTUyQThcdTc1MUZcdTY1NDhcdUZGMDlcdTMwMDIgKi9cclxuICBlbmRwb2ludCgpOiBEZXRlY3RlZEVuZHBvaW50XHJcbn1cclxuXHJcbi8qKiBcdTgxRUFcdTUyQThcdTYzQTVcdTUxNjVcdTc2ODRcdTkxQ0RcdThCRDVcdTdBOTdcdTUzRTNcdTRFMEVcdTk1RjRcdTk2OTRcdUZGMDhcdTZCRUJcdTc5RDJcdUZGMDlcdUZGMUFRUSBcdTc2N0JcdTVGNTVcdTYxNjJcdTY1RjZcdTU5MUFcdTdCNDlcdTRFMDBcdTRGMUFcdTUxM0ZcdUZGMENcdThEODVcdTY1RjZcdTVDMzFcdTY1M0VcdTVGMDNcdTMwMDIgKi9cclxuY29uc3QgQVVUT19BVFRBQ0hfV0lORE9XID0gNjAwMDBcclxuY29uc3QgQVVUT19BVFRBQ0hfSU5URVJWQUwgPSAxMDAwMFxyXG5cclxuLyoqIFx1NkJDRlx1NEUyQVx1NUI1N1x1NkJCNVx1NTcyOFx1NjVFNVx1NUZEN1x1OTFDQ1x1NzY4NFx1NUM1NVx1NzkzQVx1NTQwRFx1RkYxQVx1OTUyRVx1NjYyRlx1NjJDRFx1NUU3M1x1NTQwRVx1NzY4NFx1OERFRlx1NUY4NFx1RkYwQ1x1NTAzQ1x1NjYyRlx1N0VEOVx1NEUzQlx1NEVCQVx1NzcwQlx1NzY4NFx1NTQwRFx1NUI1N1x1MzAwMiAqL1xyXG5jb25zdCBDT05GSUdfTEFCRUxTOiBSZWNvcmQ8c3RyaW5nLCBzdHJpbmc+ID0ge1xyXG4gIGJvdFFROiAnXHU1MkE5XHU2MjRCIFFRIFx1NTNGNycsXHJcbiAgdXNlclFROiAnXHU3QkExXHU3NDA2XHU1NDU4IFFRIFx1NTNGNycsXHJcbiAgYXV0b0F0dGFjaDogJ1x1ODFFQVx1NTJBOFx1NjNBNVx1NTE2NScsXHJcbiAgJ3Nub3dsdW1hLmRpcic6ICdTbm93THVtYSBcdTc2RUVcdTVGNTUnLFxyXG4gICdzbm93bHVtYS5hdXRvU3RhcnQnOiAnXHU4MUVBXHU1MkE4XHU1NDJGXHU1MkE4JyxcclxuICAnc25vd2x1bWEud2VidWlQb3J0JzogJ1x1NjNBN1x1NTIzNlx1NTNGMFx1N0FFRlx1NTNFMycsXHJcbiAgJ3Nub3dsdW1hLndlYnVpUGFzc3dvcmQnOiAnXHU2M0E3XHU1MjM2XHU1M0YwXHU1QkM2XHU3ODAxJyxcclxuICAnc25vd2x1bWEucGFzc3dvcmRBdXRvJzogJ1x1NUJDNlx1NzgwMVx1ODFFQVx1NTJBOFx1NzUxRlx1NjIxMFx1NjgwN1x1OEJCMCcsXHJcbn1cclxuXHJcbi8qKiBcdTkxNERcdTdGNkVcdTUwM0NcdTU3MjhcdTY1RTVcdTVGRDdcdTkxQ0NcdTc2ODRcdTVGNjJcdTYwMDFcdUZGMDhcdTUzOUZcdTU5Q0JcdTdDN0JcdTU3OEJcdTUzNzNcdTUzRUZcdUZGMENcdTZCRDRcdThGODNcdTc1MjhcdTRFMjVcdTY4M0NcdTc2RjhcdTdCNDlcdUZGMDlcdTMwMDIgKi9cclxudHlwZSBDb25maWdWYWx1ZSA9IHN0cmluZyB8IG51bWJlciB8IGJvb2xlYW5cclxuXHJcbi8qKlxyXG4gKiBcdTYyOEFcdTkxNERcdTdGNkVcdTYyQ0RcdTVFNzNcdTYyMTBcdTMwMENcdTVCNTdcdTZCQjVcdThERUZcdTVGODQgXHUyMTkyIFx1NTAzQ1x1MzAwRFx1RkYwQ1x1NjVCOVx1NEZCRlx1OTAxMFx1OTg3OVx1NkJENFx1OEY4M1x1MzAwMlxyXG4gKiBAcGFyYW0gY2ZnIFx1NUI4Q1x1NjU3NFx1OTE0RFx1N0Y2RVx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTVCNTdcdTZCQjVcdThERUZcdTVGODRcdTRFMEVcdTVCRjlcdTVFOTRcdTc2ODRcdTUzOUZcdTU5Q0JcdTUwM0NcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIGZsYXR0ZW5Db25maWcoY2ZnOiBMdW1hQ29uZmlnKTogQXJyYXk8W3N0cmluZywgQ29uZmlnVmFsdWVdPiB7XHJcbiAgcmV0dXJuIFtcclxuICAgIFsnYm90UVEnLCBjZmcuYm90UVFdLFxyXG4gICAgWyd1c2VyUVEnLCBjZmcudXNlclFRXSxcclxuICAgIFsnYXV0b0F0dGFjaCcsIGNmZy5hdXRvQXR0YWNoXSxcclxuICAgIFsnc25vd2x1bWEuZGlyJywgY2ZnLnNub3dsdW1hLmRpcl0sXHJcbiAgICBbJ3Nub3dsdW1hLmF1dG9TdGFydCcsIGNmZy5zbm93bHVtYS5hdXRvU3RhcnRdLFxyXG4gICAgWydzbm93bHVtYS53ZWJ1aVBvcnQnLCBjZmcuc25vd2x1bWEud2VidWlQb3J0XSxcclxuICAgIFsnc25vd2x1bWEud2VidWlQYXNzd29yZCcsIGNmZy5zbm93bHVtYS53ZWJ1aVBhc3N3b3JkXSxcclxuICAgIFsnc25vd2x1bWEucGFzc3dvcmRBdXRvJywgY2ZnLnNub3dsdW1hLnBhc3N3b3JkQXV0b10sXHJcbiAgXVxyXG59XHJcblxyXG4vKipcclxuICogXHU2MjhBXHU5MTREXHU3RjZFXHU1MDNDXHU4RjZDXHU2MjEwXHU2NUU1XHU1RkQ3XHU5MUNDXHU1OTdEXHU4QkZCXHU3Njg0XHU2NTg3XHU2NzJDXHVGRjFBXHU3QTdBXHU0RTMyXHU2NjNFXHU3OTNBIChcdTdBN0EpXHVGRjBDXHU1QjU3XHU3QjI2XHU0RTMyXHU1RTI2XHU1RjE1XHU1M0Y3XHUzMDAyXHJcbiAqIEBwYXJhbSB2YWx1ZSBcdTkxNERcdTdGNkVcdTUwM0NcdTMwMDJcclxuICogQHJldHVybnMgXHU1QzU1XHU3OTNBXHU2NTg3XHU2NzJDXHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiBmb3JtYXRDb25maWdWYWx1ZSh2YWx1ZTogQ29uZmlnVmFsdWUgfCB1bmRlZmluZWQpOiBzdHJpbmcge1xyXG4gIGlmICh2YWx1ZSA9PT0gdW5kZWZpbmVkKSByZXR1cm4gJyhcdTY1RTApJ1xyXG4gIGlmICh0eXBlb2YgdmFsdWUgPT09ICdzdHJpbmcnKSByZXR1cm4gdmFsdWUgPyBKU09OLnN0cmluZ2lmeSh2YWx1ZSkgOiAnKFx1N0E3QSknXHJcbiAgcmV0dXJuIFN0cmluZyh2YWx1ZSlcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NzUxRlx1NjIxMFx1OTE0RFx1N0Y2RVx1NTNEOFx1NjZGNFx1OEJGNFx1NjYwRVx1RkYxQVx1NTNFQVx1NTIxN1x1NTFGQVx1NTI0RFx1NTQwRVx1NEUwRFx1NTQwQ1x1NzY4NFx1NUI1N1x1NkJCNVx1RkYwQ1x1NUU3Nlx1NUUyNlx1NEUwQVx1NjVFN1x1NTAzQ1x1NTQ4Q1x1NjVCMFx1NTAzQ1x1MzAwMlxyXG4gKiBcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQzZcdTc4MDFcdTRFMERcdTYyNTNcdTUzNzBcdTY2MEVcdTY1ODdcdUZGMDhcdTY1QjBcdTY1RTdcdTUwM0NcdTkwRkRcdTRFMERcdTUxRkFcdTczQjBcdUZGMDlcdUZGMENcdTUzRUFcdThCRjRcdTVCODNcdTY3MDlcdTZDQTFcdTY3MDlcdTg4QUJcdTY1MzlcdTUyQThcdTMwMDJcclxuICogQHBhcmFtIGJlZm9yZSBcdTRGRERcdTVCNThcdTUyNERcdTc2ODRcdTkxNERcdTdGNkVcdTMwMDJcclxuICogQHBhcmFtIGFmdGVyIFx1NEZERFx1NUI1OFx1NTQwRVx1NzY4NFx1OTE0RFx1N0Y2RVx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTVGNjJcdTU5ODIgYFx1NTJBOVx1NjI0QiBRUSBcdTUzRjc6IFwiMTExXCIgXHUyMTkyIFwiMjIyXCJcdUZGMUJcdTYzQTdcdTUyMzZcdTUzRjBcdTdBRUZcdTUzRTM6IDUwOTkgXHUyMTkyIDYwMDBgXHVGRjFCXHU2NUUwXHU1M0Q4XHU1MzE2XHU2NUY2XHU4RkQ0XHU1NkRFXHU3QTdBXHU0RTMyXHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiBkZXNjcmliZUNvbmZpZ0NoYW5nZXMoYmVmb3JlOiBMdW1hQ29uZmlnLCBhZnRlcjogTHVtYUNvbmZpZyk6IHN0cmluZyB7XHJcbiAgY29uc3QgcHJldiA9IG5ldyBNYXAoZmxhdHRlbkNvbmZpZyhiZWZvcmUpKVxyXG4gIGNvbnN0IHBhcnRzOiBzdHJpbmdbXSA9IFtdXHJcbiAgZm9yIChjb25zdCBba2V5LCB2YWx1ZV0gb2YgZmxhdHRlbkNvbmZpZyhhZnRlcikpIHtcclxuICAgIGNvbnN0IG9sZFZhbHVlID0gcHJldi5nZXQoa2V5KVxyXG4gICAgaWYgKG9sZFZhbHVlID09PSB2YWx1ZSkgY29udGludWVcclxuICAgIGNvbnN0IGxhYmVsID0gQ09ORklHX0xBQkVMU1trZXldID8/IGtleVxyXG4gICAgaWYgKGtleSA9PT0gJ3Nub3dsdW1hLndlYnVpUGFzc3dvcmQnKSB7XHJcbiAgICAgIHBhcnRzLnB1c2goYCR7bGFiZWx9OiAoXHU1REYyXHU2NTM5XHU1MkE4XHVGRjBDXHU0RTBEXHU2MjUzXHU1MzcwKWApXHJcbiAgICAgIGNvbnRpbnVlXHJcbiAgICB9XHJcbiAgICBwYXJ0cy5wdXNoKGAke2xhYmVsfTogJHtmb3JtYXRDb25maWdWYWx1ZShvbGRWYWx1ZSl9IFx1MjE5MiAke2Zvcm1hdENvbmZpZ1ZhbHVlKHZhbHVlKX1gKVxyXG4gIH1cclxuICByZXR1cm4gcGFydHMuam9pbignXHVGRjFCJylcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NTIxQlx1NUVGQVx1NjNBN1x1NTIzNlx1OTc2Mlx1MzAwMlxyXG4gKiBAcGFyYW0gbG9nZ2VyIFx1NjNEMlx1NEVGNlx1NjVFNVx1NUZEN1x1NTY2OFx1RkYwOFx1NTE4NVx1OTBFOFx1NjMwOVx1NTMzQVx1NTdERlx1NTNENiBjb3JlIC8gc25vd2x1bWEgXHU0RTI0XHU0RTJBXHU1MUZBXHU1M0UzXHVGRjA5XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NjNBN1x1NTIzNlx1OTc2Mlx1NUI5RVx1NEY4Qlx1RkYwQ1x1NzJCNlx1NjAwMVx1NTE2OFx1OTBFOFx1NUMwMVx1ODhDNVx1NTcyOFx1OTVFRFx1NTMwNVx1OTFDQ1x1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIGNyZWF0ZUNvbnRyb2wobG9nZ2VyOiBMb2dnZXIpOiBMdW1hQ29udHJvbCB7XHJcbiAgY29uc3QgbG9nID0gbG9nZ2VyLmNoaWxkKCdjb3JlJylcclxuXHJcbiAgbGV0IGNmZzogTHVtYUNvbmZpZyA9IGxvYWRDb25maWcoKVxyXG4gIC8qKiBcdTdGMTNcdTVCNThcdTRFMEFcdTRFMDBcdTZCMjFcdTYzQTJcdTZENEJcdTUyMzBcdTc2ODRcdTMwMENTbm93THVtYSBcdTU3MjhcdThGRDBcdTg4NENcdTMwMERcdUZGMDhcdTk3NjJcdTY3N0ZcdTcyQjZcdTYwMDFcdTY2MkZcdTU0MENcdTZCNjVcdTYyRkNcdTc2ODRcdUZGMENcdTYzQTJcdTZENEJcdTU3MjhcdTU0MEVcdTUzRjBcdTUyMzdcdTY1QjBcdUZGMDlcdTMwMDIgKi9cclxuICBsZXQgc25vd2x1bWFSdW5uaW5nID0gZmFsc2VcclxuICAvKiogXHU2QjYzXHU1NzI4XHU2M0EyXHU2RDRCXHU0RTJEXHVGRjFBXHU1NDBDXHU2NUY2XHU2NzY1XHU1MUUwXHU0RTJBIC9zdGF0dXMgXHU1M0VBXHU2M0EyXHU0RTAwXHU2QjIxXHUzMDAyICovXHJcbiAgbGV0IHByb2JpbmdTbm93THVtYSA9IGZhbHNlXHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NzY3Qlx1OEJCMFx1NUY1M1x1NTI0RFx1OTE0RFx1N0Y2RVx1OTFDQ1x1NzY4NFx1NjI0MFx1NjcwOVx1NjU0Rlx1NjExRlx1NTAzQ1x1RkYwOFx1NjNBN1x1NTIzNlx1NTNGMFx1NUJDNlx1NzgwMVx1RkYwOVx1RkYwQ1x1NEZERFx1OEJDMVx1NjVFNVx1NUZEN1x1OTFDQ1x1NTFGQVx1NzNCMFx1NUMzMVx1ODhBQlx1NjJCOVx1NjM4OVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIHN5bmNTZWNyZXRzKCk6IHZvaWQge1xyXG4gICAgcmVnaXN0ZXJTZWNyZXQoY2ZnLnNub3dsdW1hLndlYnVpUGFzc3dvcmQpXHJcbiAgfVxyXG5cclxuICBzeW5jU2VjcmV0cygpXHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NEVDRSBTbm93THVtYSBcdTc2ODRcdTkxNERcdTdGNkVcdTkxQ0NcdThCRkIgT25lQm90IFx1NTczMFx1NTc0MFx1RkYwOFx1NTNFQVx1N0JBMVx1OEJGQlx1RkYwQ1x1NEUwRFx1OEZERVx1NjNBNVx1RkYwOVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjhDMFx1NkQ0Qlx1N0VEM1x1Njc5Q1x1RkYxQlx1NkNBMVx1NTg2Qlx1NzZFRVx1NUY1NVx1NjVGNiBmb3VuZD1mYWxzZVx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIHNub3dsdW1hRW5kcG9pbnQoKTogRGV0ZWN0ZWRFbmRwb2ludCB7XHJcbiAgICBpZiAoIWNmZy5zbm93bHVtYS5kaXIpIHJldHVybiB7IGh0dHBVcmw6ICcnLCB3c1VybDogJycsIGh0dHBUb2tlbjogJycsIHdzVG9rZW46ICcnLCBmb3VuZDogZmFsc2UgfVxyXG4gICAgcmV0dXJuIHJlYWRPbmVCb3RFbmRwb2ludChjZmcuc25vd2x1bWEuZGlyLCBjZmcuYm90UVEpXHJcbiAgfVxyXG5cclxuICBjb25zdCBzbm93bHVtYTogU25vd0x1bWFNYW5hZ2VyID0gY3JlYXRlU25vd0x1bWFNYW5hZ2VyKHtcclxuICAgIGRpcjogKCkgPT4gY2ZnLnNub3dsdW1hLmRpcixcclxuICAgIHBvcnQ6ICgpID0+IGNmZy5zbm93bHVtYS53ZWJ1aVBvcnQsXHJcbiAgICBwYXNzd29yZDogKCkgPT4gY2ZnLnNub3dsdW1hLndlYnVpUGFzc3dvcmQsXHJcbiAgICBib3RRUTogKCkgPT4gY2ZnLmJvdFFRLFxyXG4gICAgZW5kcG9pbnQ6ICgpID0+IHNub3dsdW1hRW5kcG9pbnQoKSxcclxuICAgIC8vIFx1NjNBN1x1NTIzNlx1NTNGMFx1NUJDNlx1NzgwMVx1NzUzMVx1NjNEMlx1NEVGNlx1ODFFQVx1NTJBOFx1NzUxRlx1NjIxMFx1NUU3Nlx1NEZERFx1NUI1OFx1RkYwQ1x1NEUzQlx1NEVCQVx1NEUwRFx1NzUyOFx1N0JBMVxyXG4gICAgc2F2ZVBhc3N3b3JkOiAocHc6IHN0cmluZywgYXV0bzogYm9vbGVhbik6IHZvaWQgPT4ge1xyXG4gICAgICBjZmcgPSBzYXZlQ29uZmlnKHsgLi4uY2ZnLCBzbm93bHVtYTogeyAuLi5jZmcuc25vd2x1bWEsIHdlYnVpUGFzc3dvcmQ6IHB3LCBwYXNzd29yZEF1dG86IGF1dG8gfSB9KVxyXG4gICAgICBzeW5jU2VjcmV0cygpXHJcbiAgICB9LFxyXG4gICAgbG9nOiBsb2dnZXIuY2hpbGQoJ3Nub3dsdW1hJyksXHJcbiAgfSlcclxuXHJcbiAgLyoqXHJcbiAgICogXHU1NDBFXHU1M0YwXHU1MjM3XHU2NUIwXHUzMDBDU25vd0x1bWEgXHU1NzI4XHU4RkQwXHU4ODRDXHUzMDBEXHU3Njg0XHU3RjEzXHU1QjU4XHVGRjA4L3N0YXR1cyBcdTZCQ0YgMiBcdTc5RDJcdTRGMUFcdThDMDNcdTRFMDBcdTZCMjFcdUZGMENcdThGRDlcdTkxQ0NcdTRFMERcdTk2M0JcdTU4NUVcdTVCODNcdUZGMDlcdTMwMDJcclxuICAgKiBcdTk4N0FcdTRGQkZcdThCQTlcdTMwMENRUSBcdTVERjJcdTYzQTVcdTUxNjVcdTMwMERcdThEREZcdTRFMEFcdTc3MUZcdTVCOUVcdTcyQjZcdTYwMDFcdUZGMUFTbm93THVtYSBcdTUwNUNcdTRFODZcdTMwMDFRUSBcdTUxNzNcdTRFODZcdTkwRkRcdTdCOTdcdTY3MkFcdTYzQTVcdTUxNjVcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTUyMzdcdTY1QjBcdTU0MEVcdTc2ODRcdTdFRDNcdTY3OUNcdTMwMDJcclxuICAgKi9cclxuICBhc3luYyBmdW5jdGlvbiByZWZyZXNoU25vd0x1bWFSdW5uaW5nKCk6IFByb21pc2U8Ym9vbGVhbj4ge1xyXG4gICAgaWYgKHByb2JpbmdTbm93THVtYSkgcmV0dXJuIHNub3dsdW1hUnVubmluZ1xyXG4gICAgcHJvYmluZ1Nub3dMdW1hID0gdHJ1ZVxyXG4gICAgdHJ5IHtcclxuICAgICAgLy8gXHU2M0QyXHU0RUY2XHU2NTcwXHU2MzZFXHU4OEFCXHU2RTA1XHU4RkM3XHUzMDAxU25vd0x1bWEgXHU4RkQ4XHU3NTU5XHU3NzQwXHU2NUU3XHU1MUVEXHU2MzZFXHU2NUY2XHVGRjBDXHU1MTQ4XHU2MjhBXHU1OTMxXHU2NTQ4XHU3Njg0XHU1QkM2XHU3ODAxXHU4MUVBXHU2MTA4XHU2Mzg5XHVGRjBDXHU1NDI2XHU1MjE5XHU0RjFBXHU0RTAwXHU3NkY0XHU3NjdCXHU1RjU1XHU0RTBEXHU0RTBBXHJcbiAgICAgIGlmIChjZmcuc25vd2x1bWEuZGlyKSBhd2FpdCBzbm93bHVtYS5oZWFsTWlzc2luZ1Bhc3N3b3JkKClcclxuICAgICAgc25vd2x1bWFSdW5uaW5nID0gYXdhaXQgc25vd2x1bWEucnVubmluZygpXHJcbiAgICB9IGNhdGNoIHtcclxuICAgICAgc25vd2x1bWFSdW5uaW5nID0gZmFsc2VcclxuICAgIH0gZmluYWxseSB7XHJcbiAgICAgIHByb2JpbmdTbm93THVtYSA9IGZhbHNlXHJcbiAgICB9XHJcbiAgICB0cnkge1xyXG4gICAgICBhd2FpdCBzbm93bHVtYS5yZWNvbmNpbGVBdHRhY2goc25vd2x1bWFSdW5uaW5nKVxyXG4gICAgfSBjYXRjaCB7XHJcbiAgICAgIC8vIFx1NUJGOVx1OEQyNlx1NTkzMVx1OEQyNVx1NEUwRFx1NUY3MVx1NTRDRFx1NzJCNlx1NjAwMVx1NjcyQ1x1OEVBQlx1RkYwQ1x1NEUwQlx1NEUwMFx1OEY2RVx1NTE4RFx1NUJGOVxyXG4gICAgfVxyXG4gICAgcmV0dXJuIHNub3dsdW1hUnVubmluZ1xyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU2M0QyXHU0RUY2XHU4OEM1XHU4RjdEXHU2NUY2XHU1OTgyXHU2NzlDXHU1MkZFXHU0RTg2XHUzMDBDXHU4MUVBXHU1MkE4XHU1NDJGXHU1MkE4XHUzMDBEXHVGRjFBXHU2MjhBIFNub3dMdW1hIFx1NjJDOVx1OEQ3N1x1Njc2NVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIGF1dG9TdGFydFNub3dMdW1hKCk6IFByb21pc2U8dm9pZD4ge1xyXG4gICAgY29uc3QgaW5zdCA9IGRldGVjdEluc3RhbGwoY2ZnLnNub3dsdW1hLmRpcilcclxuICAgIGlmICghaW5zdC5pbnN0YWxsZWQpIHtcclxuICAgICAgbG9nLmluZm8oYFx1NkNBMVx1ODFFQVx1NTJBOFx1NTQyRlx1NTJBOCBTbm93THVtYVx1RkYxQSR7aW5zdC5yZWFzb259YClcclxuICAgICAgcmV0dXJuXHJcbiAgICB9XHJcbiAgICBpZiAoYXdhaXQgc25vd2x1bWEucnVubmluZygpKSB7XHJcbiAgICAgIHNub3dsdW1hUnVubmluZyA9IHRydWVcclxuICAgICAgbG9nLmluZm8oJ1Nub3dMdW1hIFx1NURGMlx1N0VDRlx1NTcyOFx1OEZEMFx1ODg0QycpXHJcbiAgICAgIHJldHVyblxyXG4gICAgfVxyXG4gICAgY29uc3QgcmVzdWx0ID0gYXdhaXQgc25vd2x1bWEuc3RhcnQoKVxyXG4gICAgc25vd2x1bWFSdW5uaW5nID0gcmVzdWx0Lm9rXHJcbiAgICBsb2cuaW5mbyhgXHU4MUVBXHU1MkE4XHU1NDJGXHU1MkE4IFNub3dMdW1hXHVGRjFBJHtyZXN1bHQubWVzc2FnZX1gKVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU2M0QyXHU0RUY2XHU4OEM1XHU4RjdEXHU2NUY2XHU1OTgyXHU2NzlDXHU1MkZFXHU0RTg2XHUzMDBDXHU4MUVBXHU1MkE4XHU2M0E1XHU1MTY1XHUzMDBEXHVGRjFBXHU2MzA5XHU1REYyXHU0RkREXHU1QjU4XHU3Njg0XHU1MkE5XHU2MjRCXHU1M0Y3XHU2Q0U4XHU1MTY1XHVGRjBDXHU5NjUwXHU2NUY2XHU5MUNEXHU4QkQ1XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICovXHJcbiAgYXN5bmMgZnVuY3Rpb24gYXV0b0F0dGFjaEJvdCgpOiBQcm9taXNlPHZvaWQ+IHtcclxuICAgIGlmICghY2ZnLmJvdFFRKSB7XHJcbiAgICAgIGxvZy5pbmZvKCdcdTZDQTFcdTgxRUFcdTUyQThcdTYzQTVcdTUxNjVcdUZGMUFcdThGRDhcdTZDQTFcdTU4NkJcdTUyQTlcdTYyNEIgUVEgXHU1M0Y3JylcclxuICAgICAgcmV0dXJuXHJcbiAgICB9XHJcbiAgICBpZiAoIShhd2FpdCBzbm93bHVtYS5ydW5uaW5nKCkpKSB7XHJcbiAgICAgIGxvZy5pbmZvKCdcdTZDQTFcdTgxRUFcdTUyQThcdTYzQTVcdTUxNjVcdUZGMUFTbm93THVtYSBcdTZDQTFcdTU3MjhcdThGRDBcdTg4NEMnKVxyXG4gICAgICByZXR1cm5cclxuICAgIH1cclxuICAgIGNvbnN0IGRlYWRsaW5lID0gRGF0ZS5ub3coKSArIEFVVE9fQVRUQUNIX1dJTkRPV1xyXG4gICAgZm9yICg7Oykge1xyXG4gICAgICBjb25zdCByZXN1bHQgPSBhd2FpdCBzbm93bHVtYS5hdHRhY2hCb3QoKVxyXG4gICAgICBpZiAocmVzdWx0Lm9rKSByZXR1cm5cclxuICAgICAgaWYgKERhdGUubm93KCkgPj0gZGVhZGxpbmUpIHJldHVyblxyXG4gICAgICBhd2FpdCBuZXcgUHJvbWlzZSgocmVzb2x2ZSkgPT4gc2V0VGltZW91dChyZXNvbHZlLCBBVVRPX0FUVEFDSF9JTlRFUlZBTCkpXHJcbiAgICB9XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTYyRkNcdTRFMDBcdTRFRkRcdTk3NjJcdTY3N0ZcdTg5ODFcdTc2ODRcdTVCOENcdTY1NzRcdTcyQjZcdTYwMDFcdUZGMDhcdTk3NjJcdTY3N0ZcdTZCQ0YgMiBcdTc5RDJcdThGNkVcdThCRTJcdTRFMDBcdTZCMjFcdUZGMDlcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTcyQjZcdTYwMDFcdTVCRjlcdThDNjFcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBzdGF0dXMoKTogUGFuZWxTdGF0dXMge1xyXG4gICAgY29uc3QgaW5zdDogSW5zdGFsbEluZm8gPSBkZXRlY3RJbnN0YWxsKGNmZy5zbm93bHVtYS5kaXIpXHJcbiAgICBjb25zdCBhdXRvID0gc25vd2x1bWFFbmRwb2ludCgpXHJcbiAgICBjb25zdCB3ZWJ1aVN0YXRlID0gc25vd2x1bWEubG9naW5TdGF0ZSgpXHJcbiAgICAvLyBcdTUzRUFcdTU3MjhcdTU0MEVcdTUzRjBcdTYzQTJcdTMwMENTbm93THVtYSBcdTU3MjhcdTRFMERcdTU3MjhcdThERDFcdTMwMERcdUZGMUJcdTc2N0JcdTVGNTVcdTY2MkZcdTYwRjBcdTYwMjdcdTc2ODRcdUZGMENcdThGNkVcdThCRTJcdTdFRERcdTRFMERcdTg5RTZcdTUzRDEgL2FwaS9sb2dpblxyXG4gICAgdm9pZCByZWZyZXNoU25vd0x1bWFSdW5uaW5nKClcclxuICAgIHJldHVybiB7XHJcbiAgICAgIG9rOiB0cnVlLFxyXG4gICAgICBib3RRUTogY2ZnLmJvdFFRLFxyXG4gICAgICBib3ROaWNrbmFtZTogc25vd2x1bWEuYm90Tmlja25hbWUsXHJcbiAgICAgIHNub3dsdW1hOiB7XHJcbiAgICAgICAgZGlyOiBjZmcuc25vd2x1bWEuZGlyLFxyXG4gICAgICAgIGluc3RhbGxlZDogaW5zdC5pbnN0YWxsZWQsXHJcbiAgICAgICAgcmVhc29uOiBpbnN0LnJlYXNvbixcclxuICAgICAgICB2ZXJzaW9uOiBpbnN0LnZlcnNpb24sXHJcbiAgICAgICAgZW5kcG9pbnRGb3VuZDogYXV0by5mb3VuZCxcclxuICAgICAgICBodHRwVXJsOiBhdXRvLmh0dHBVcmwsXHJcbiAgICAgICAgd3NVcmw6IGF1dG8ud3NVcmwsXHJcbiAgICAgICAgcnVubmluZzogc25vd2x1bWFSdW5uaW5nLFxyXG4gICAgICAgIHN0YXJ0aW5nOiBzbm93bHVtYS5pc1N0YXJ0aW5nKCksXHJcbiAgICAgICAgYXV0b1N0YXJ0OiBjZmcuc25vd2x1bWEuYXV0b1N0YXJ0LFxyXG4gICAgICAgIG93bnM6IHNub3dsdW1hLm93bnNQcm9jZXNzLFxyXG4gICAgICAgIHdlYnVpOiB7XHJcbiAgICAgICAgICB1cmw6IHNub3dsdW1hLndlYnVpVXJsLFxyXG4gICAgICAgICAgbG9nZ2VkSW46IHdlYnVpU3RhdGUub2ssXHJcbiAgICAgICAgICBtZXNzYWdlOiB3ZWJ1aVN0YXRlLm1lc3NhZ2UsXHJcbiAgICAgICAgICBjb2RlOiB3ZWJ1aVN0YXRlLmNvZGUsXHJcbiAgICAgICAgICBwYXNzd29yZEF1dG86IGNmZy5zbm93bHVtYS5wYXNzd29yZEF1dG8sXHJcbiAgICAgICAgfSxcclxuICAgICAgICBhdHRhY2g6IHNub3dsdW1hLmxhc3RBdHRhY2gsXHJcbiAgICAgIH0sXHJcbiAgICAgIGNvbmZpZ0ZpbGU6IGNvbmZpZ0ZpbGUoKSxcclxuICAgICAgZG93bmxvYWRQYWdlOiBET1dOTE9BRF9QQUdFLFxyXG4gICAgICBsb2dzOiBsb2dnZXIucmVjZW50KDIwMCksXHJcbiAgICB9XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTk3NjJcdTY3N0ZcdTcwQjlcdTMwMENcdTU0MkZcdTUyQTggU25vd0x1bWFcdTMwMERcdUZGMUFcdTYyQzlcdThENzdcdThGREJcdTdBMEJcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTU0MkZcdTUyQThcdTdFRDNcdTY3OUNcdTRFMEVcdTRFMDBcdTUzRTVcdThCRERcdThCRjRcdTY2MEVcdTMwMDJcclxuICAgKi9cclxuICBhc3luYyBmdW5jdGlvbiBzbm93bHVtYVN0YXJ0KCk6IFByb21pc2U8eyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nIH0+IHtcclxuICAgIGNvbnN0IHJlc3VsdCA9IGF3YWl0IHNub3dsdW1hLnN0YXJ0KClcclxuICAgIHNub3dsdW1hUnVubmluZyA9IHJlc3VsdC5vayB8fCAoYXdhaXQgc25vd2x1bWEucnVubmluZygpKVxyXG4gICAgcmV0dXJuIHJlc3VsdFxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU5NzYyXHU2NzdGXHU3MEI5XHUzMDBDXHU2M0E1XHU1MTY1XHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHUzMDBEXHVGRjFBXHU1M0VBXHU3RUQ5XHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU2Q0U4XHU1MTY1XHUzMDAyXHJcbiAgICogQHBhcmFtIHBpZCBcdTYzMDdcdTVCOUFcdTg5ODFcdTZDRThcdTUxNjVcdTc2ODRcdThGREJcdTdBMEJcdTUzRjdcdUZGMDhcdTU0MTFcdTVCRkNcdTkwMTBcdTg4NENcdTZDRThcdTUxNjVcdTY1RjZcdTRGMjBcdUZGMDlcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTYzQTVcdTUxNjVcdTdFRDNcdTY3OUNcdTRFMEVcdTRFMDBcdTUzRTVcdThCRERcdThCRjRcdTY2MEVcdTMwMDJcclxuICAgKi9cclxuICBhc3luYyBmdW5jdGlvbiBzbm93bHVtYUF0dGFjaChwaWQ/OiBudW1iZXIpOiBQcm9taXNlPHsgb2s6IGJvb2xlYW47IG1lc3NhZ2U6IHN0cmluZyB9PiB7XHJcbiAgICBjb25zdCByZXN1bHQgPSBhd2FpdCBzbm93bHVtYS5hdHRhY2hCb3QocGlkKVxyXG4gICAgcmV0dXJuIHsgb2s6IHJlc3VsdC5vaywgbWVzc2FnZTogcmVzdWx0Lm1lc3NhZ2UgfVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU2NEE0XHU5NTAwXHU2N0QwXHU0RTJBXHU4RkRCXHU3QTBCXHU3Njg0XHU2Q0U4XHU1MTY1XHUzMDAyXHJcbiAgICogQHBhcmFtIHBpZCBcdTYzMDdcdTVCOUFcdThGREJcdTdBMEJcdTUzRjdcdUZGMUJcdTRFMERcdTRGMjBcdTY1RjZcdTY0QTRcdTk1MDBcdTY3MDBcdThGRDFcdTRFMDBcdTZCMjFcdTZDRThcdTUxNjVcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY0QTRcdTk1MDBcdTdFRDNcdTY3OUNcdTRFMEVcdTRFMDBcdTUzRTVcdThCRERcdThCRjRcdTY2MEVcdTMwMDJcclxuICAgKi9cclxuICBhc3luYyBmdW5jdGlvbiBzbm93bHVtYVVubG9hZChwaWQ/OiBudW1iZXIpOiBQcm9taXNlPHsgb2s6IGJvb2xlYW47IG1lc3NhZ2U6IHN0cmluZyB9PiB7XHJcbiAgICByZXR1cm4gc25vd2x1bWEudW5sb2FkTGFzdChwaWQpXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdThCRkIgUVEgXHU4RkRCXHU3QTBCXHU1MjE3XHU4ODY4XHVGRjA4XHU5NzYyXHU2NzdGXHUzMDBDXHU3NzBCXHU3NzBCXHU2NzA5XHU1NEVBXHU0RTlCIFFRIFx1OEZEQlx1N0EwQlx1MzAwRFx1RkYwOVx1MzAwMlxyXG4gICAqIFx1OEJBNFx1NEUwRFx1NTFGQVx1NTNGN1x1NzY4NFx1OEZEQlx1N0EwQlx1NEYxQVx1OEJBOSBTbm93THVtYSBcdTkxQ0RcdTY1QjBcdTYzQTJcdTZENEJcdTRFMDBcdTZCMjFcdThEMjZcdTUzRjdcdUZGMUFcdTVCODNcdTc2ODRcdThEMjZcdTUzRjdcdTdGMTNcdTVCNThcdTUzRUFcdTU3MjhcdTMwMENcdTgxMEZcdTMwMERcdTY1RjZcdTUyMzdcdTY1QjBcdUZGMENcclxuICAgKiBcdTkwMDBcdTUxRkFcdTUxOERcdTc2N0JcdTVGNTVcdTU0MEVcdTUzRUZcdTgwRkRcdTRFMDBcdTc2RjRcdThGRDRcdTU2REVcdTY1RTdcdTc2ODQgbnVsbFx1RkYwQ1x1NTE0OVx1OTc2MFx1OEJGQlx1NTIxN1x1ODg2OFx1N0VBMFx1NkI2M1x1NEUwRFx1OEZDN1x1Njc2NVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1OEZEQlx1N0EwQlx1NTIxN1x1ODg2OFx1RkYxQlx1NjNBN1x1NTIzNlx1NTNGMFx1NzY3Qlx1NEUwRFx1NEUwQVx1NjVGNiBvaz1mYWxzZSArIFx1NTM5Rlx1NTZFMFx1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIHNub3dsdW1hUHJvY2Vzc2VzKCk6IFByb21pc2U8eyBvazogYm9vbGVhbjsgbWVzc2FnZT86IHN0cmluZzsgbGlzdDogU25vd0x1bWFQcm9jZXNzW10gfT4ge1xyXG4gICAgdHJ5IHtcclxuICAgICAgY29uc3QgbGlzdCA9IGF3YWl0IHNub3dsdW1hLnByb2Nlc3NlcygpXHJcbiAgICAgIGNvbnN0IHJlZnJlc2hlZCA9IGF3YWl0IFByb21pc2UuYWxsKFxyXG4gICAgICAgIGxpc3QubWFwKGFzeW5jIChpdGVtKSA9PiB7XHJcbiAgICAgICAgICBsb2cuaW5mbyhgXHU4RkRCXHU3QTBCICR7aXRlbS5waWR9IFx1NzY4NFx1OEQyNlx1NTNGNyAgdWluOiAke2l0ZW0udWlufWApXHJcbiAgICAgICAgICBpZiAoaXRlbS51aW4pIHJldHVybiBpdGVtXHJcbiAgICAgICAgICB0cnkge1xyXG4gICAgICAgICAgICByZXR1cm4gKGF3YWl0IHNub3dsdW1hLnJlZnJlc2hQcm9jZXNzKGl0ZW0ucGlkKSkgPz8gaXRlbVxyXG4gICAgICAgICAgfSBjYXRjaCB7XHJcbiAgICAgICAgICAgIC8vIFx1NTM1NVx1NEUyQVx1OEZEQlx1N0EwQlx1NTIzN1x1NjVCMFx1NTkzMVx1OEQyNVx1NEUwRFx1NUY3MVx1NTRDRFx1NjU3NFx1NUYyMFx1NTIxN1x1ODg2OFx1RkYxQVx1NEZERFx1NzU1OVx1NTM5Rlx1NjgzN1x1RkYwQ1x1NEUzQlx1NEVCQVx1OEZEOFx1ODBGRFx1NzcwQlx1NTIzMFx1NTE3Nlx1NEVENlx1OEZEQlx1N0EwQlxyXG4gICAgICAgICAgICByZXR1cm4gaXRlbVxyXG4gICAgICAgICAgfVxyXG4gICAgICAgIH0pLFxyXG4gICAgICApXHJcbiAgICAgIHJldHVybiB7XHJcbiAgICAgICAgb2s6IHRydWUsXHJcbiAgICAgICAgbGlzdDogcmVmcmVzaGVkLFxyXG4gICAgICAgIG1lc3NhZ2U6IHJlZnJlc2hlZC5sZW5ndGggPyAnJyA6ICdTbm93THVtYSBcdThGRDhcdTZDQTFcdTc3MEJcdTUyMzAgUVEgXHU4RkRCXHU3QTBCXHVGRjFBXHU1MTQ4XHU2MjhBXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU5MEEzXHU0RTJBIFFRIFx1NjI1M1x1NUYwMCcsXHJcbiAgICAgIH1cclxuICAgIH0gY2F0Y2ggKGVycm9yKSB7XHJcbiAgICAgIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogZGVzY3JpYmVQcm9jZXNzTGlzdEVycm9yKGVycm9yKSwgbGlzdDogW10gfVxyXG4gICAgfVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU4QkE5XHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU3RUQ5XHU3QkExXHU3NDA2XHU1NDU4XHU1M0QxXHU0RTAwXHU2NzYxXHU4MUVBXHU2RDRCXHU2RDg4XHU2MDZGXHVGRjFBXHU1MTQ4XHU3ODZFXHU4QkE0XHU5MTREXHU3RjZFXHU1NDhDIFNub3dMdW1hIFx1OTBGRFx1NTcyOFx1NEY0RFx1RkYwQ1x1NTE4RFx1NzZGNFx1OEZERSBPbmVCb3QgSFRUUCBcdTUzRDFcdTkwMDFcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTUzRDFcdTkwMDFcdTdFRDNcdTY3OUNcdTRFMEVcdTRFMDBcdTUzRTVcdThCRERcdThCRjRcdTY2MEVcdTMwMDJcclxuICAgKi9cclxuICBhc3luYyBmdW5jdGlvbiBzbm93bHVtYVRlc3RTZW5kKCk6IFByb21pc2U8eyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nIH0+IHtcclxuICAgIGNvbnN0IGJvdCA9IGNmZy5ib3RRUS50cmltKClcclxuICAgIGNvbnN0IG93bmVyID0gY2ZnLnVzZXJRUS50cmltKClcclxuICAgIGlmICghL15cXGR7NSwxMX0kLy50ZXN0KGJvdCkpIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogJ1x1NjczQVx1NTY2OFx1NEVCQSBRUSBcdTUzRjdcdTg5ODEgNX4xMSBcdTRGNERcdTdFQUZcdTY1NzBcdTVCNTcnIH1cclxuICAgIGlmICghL15cXGR7NSwxMX0kLy50ZXN0KG93bmVyKSkgcmV0dXJuIHsgb2s6IGZhbHNlLCBtZXNzYWdlOiAnXHU3QkExXHU3NDA2XHU1NDU4IFFRIFx1NTNGN1x1ODk4MSA1fjExIFx1NEY0RFx1N0VBRlx1NjU3MFx1NUI1NycgfVxyXG4gICAgaWYgKGJvdCA9PT0gb3duZXIpIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogJ1x1N0JBMVx1NzQwNlx1NTQ1OCBRUSBcdTUzRjdcdTU0OENcdTY3M0FcdTU2NjhcdTRFQkEgUVEgXHU1M0Y3XHU0RTBEXHU4MEZEXHU3NkY4XHU1NDBDJyB9XHJcbiAgICBjb25zdCBpbnN0OiBJbnN0YWxsSW5mbyA9IGRldGVjdEluc3RhbGwoY2ZnLnNub3dsdW1hLmRpcilcclxuICAgIGlmICghaW5zdC5pbnN0YWxsZWQpIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogaW5zdC5yZWFzb24gfVxyXG4gICAgaWYgKCEoYXdhaXQgc25vd2x1bWEucnVubmluZygpKSkgcmV0dXJuIHsgb2s6IGZhbHNlLCBtZXNzYWdlOiAnU25vd0x1bWEgXHU2Q0ExXHU1NzI4XHU4RkQwXHU4ODRDXHVGRjFBXHU1MTQ4XHU2MjhBXHU1QjgzXHU1NDJGXHU1MkE4XHU4RDc3XHU2NzY1JyB9XHJcbiAgICBjb25zdCBlbmRwb2ludCA9IHNub3dsdW1hRW5kcG9pbnQoKVxyXG4gICAgaWYgKCFlbmRwb2ludC5odHRwVXJsKSB7XHJcbiAgICAgIHJldHVybiB7XHJcbiAgICAgICAgb2s6IGZhbHNlLFxyXG4gICAgICAgIG1lc3NhZ2U6ICdTbm93THVtYSBcdTkxNERcdTdGNkVcdTkxQ0NcdTZDQTFcdThCRkJcdTUyMzAgT25lQm90IEhUVFAgXHU1NzMwXHU1NzQwXHVGRjFBXHU1NzI4IFNub3dMdW1hIFx1NjNBN1x1NTIzNlx1NTNGMFx1OTFDQ1x1N0VEOVx1NUI4M1x1NUYwMFx1NEUwMFx1NEUyQSBIVFRQIFx1NjcwRFx1NTJBMScsXHJcbiAgICAgIH1cclxuICAgIH1cclxuICAgIGxldCBqc29uOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPlxyXG4gICAgdHJ5IHtcclxuICAgICAganNvbiA9IGF3YWl0IGNhbGxBY3Rpb24oXHJcbiAgICAgICAgZW5kcG9pbnQsXHJcbiAgICAgICAgJ3NlbmRfcHJpdmF0ZV9tc2cnLFxyXG4gICAgICAgIHtcclxuICAgICAgICAgIHVzZXJfaWQ6IE51bWJlcihvd25lciksXHJcbiAgICAgICAgICBtZXNzYWdlOiAnXHUzMDEwTHVtYSBcdTgxRUFcdTZENEJcdTMwMTFcdTY1MzZcdTUyMzBcdThGRDlcdTY3NjFcdTZEODhcdTYwNkZcdThCRjRcdTY2MEVcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTVERjJcdTdFQ0ZcdTgwRkRcdTZCNjNcdTVFMzhcdTUzRDFcdTZEODhcdTYwNkZcdTRFODZcdTMwMDInLFxyXG4gICAgICAgICAgYXV0b19lc2NhcGU6IHRydWUsXHJcbiAgICAgICAgfSxcclxuICAgICAgICA1MDAwLFxyXG4gICAgICApXHJcbiAgICB9IGNhdGNoIChlcnJvcikge1xyXG4gICAgICBjb25zdCBtZXNzYWdlID0gYFx1NkNBMVx1OEZERVx1NEUwQSBRUSBcdTdGNTFcdTUxNzNcdUZGMUEke2Vycm9yIGluc3RhbmNlb2YgRXJyb3IgPyBlcnJvci5tZXNzYWdlIDogU3RyaW5nKGVycm9yKX1gXHJcbiAgICAgIGxvZy53YXJuKGBcdTgxRUFcdTZENEJcdTZEODhcdTYwNkZcdTZDQTFcdTUzRDFcdTUxRkFcdTUzQkJcdUZGMUEke21lc3NhZ2V9YClcclxuICAgICAgcmV0dXJuIHsgb2s6IGZhbHNlLCBtZXNzYWdlIH1cclxuICAgIH1cclxuICAgIGlmIChqc29uLnN0YXR1cyAhPT0gJ29rJyAmJiBqc29uLnJldGNvZGUgIT09IDApIHtcclxuICAgICAgY29uc3QgbWVzc2FnZSA9IGBcdTUzRDFcdTkwMDFcdTU5MzFcdThEMjVcdUZGMUEke2ZhaWxUZXh0KGpzb24pfWBcclxuICAgICAgbG9nLndhcm4oYFx1ODFFQVx1NkQ0Qlx1NkQ4OFx1NjA2Rlx1NkNBMVx1NTNEMVx1NTFGQVx1NTNCQlx1RkYxQSR7bWVzc2FnZX1gKVxyXG4gICAgICByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2UgfVxyXG4gICAgfVxyXG4gICAgbG9nLmluZm8oJ1x1ODFFQVx1NkQ0Qlx1NkQ4OFx1NjA2Rlx1NURGMlx1NTNEMVx1NTIzMFx1N0JBMVx1NzQwNlx1NTQ1OCBRUScpXHJcbiAgICByZXR1cm4geyBvazogdHJ1ZSwgbWVzc2FnZTogJ1x1ODFFQVx1NkQ0Qlx1NkQ4OFx1NjA2Rlx1NURGMlx1NTNEMVx1NTFGQScgfVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU5MUNEXHU3RjZFXHU2M0E3XHU1MjM2XHU1M0YwXHU1QkM2XHU3ODAxXHVGRjFBXHU1MDVDIFNub3dMdW1hIFx1MjE5MiBcdTUyMjBcdTY1RTdcdTUxRURcdTYzNkUgXHUyMTkyIFx1NzUyOFx1NjNEMlx1NEVGNlx1NzUxRlx1NjIxMFx1NzY4NFx1NjVCMFx1NUJDNlx1NzgwMVx1OTFDRFx1NTQyRlx1MzAwMlxyXG4gICAqIFx1NzUyOFx1NEU4RVx1MzAwQ1x1NEU0Qlx1NTI0RFx1NjI0Qlx1NTJBOFx1OEJCRVx1OEZDN1x1NUJDNlx1NzgwMVx1RkYwQ1x1NjNEMlx1NEVGNlx1NzY3Qlx1NEUwRFx1NEUwQVx1MzAwRFx1NzY4NFx1NjBDNVx1NTFCNVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1N0VEM1x1Njc5Q1x1NEUwRVx1NEUwMFx1NTNFNVx1OEJERFx1OEJGNFx1NjYwRVx1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIHNub3dsdW1hUmVzZXRQYXNzd29yZCgpOiBQcm9taXNlPHsgb2s6IGJvb2xlYW47IG1lc3NhZ2U6IHN0cmluZyB9PiB7XHJcbiAgICBjb25zdCByZXN1bHQgPSBhd2FpdCBzbm93bHVtYS5yZXNldFBhc3N3b3JkKClcclxuICAgIHNub3dsdW1hUnVubmluZyA9IHJlc3VsdC5vayB8fCAoYXdhaXQgc25vd2x1bWEucnVubmluZygpKVxyXG4gICAgcmV0dXJuIHJlc3VsdFxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU1NzI4XHU3Q0ZCXHU3RURGXHU2NTg3XHU0RUY2XHU3QkExXHU3NDA2XHU1NjY4XHU5MUNDXHU2MjUzXHU1RjAwXHU2NUU1XHU1RkQ3XHU2NTg3XHU0RUY2XHU1OTM5XHVGRjA4XHU0RTBEXHU1QjU4XHU1NzI4XHU1QzMxXHU1MTQ4XHU1RUZBXHU1MUZBXHU2NzY1XHVGRjA5XHUzMDAyXHJcbiAgICogXHU0RTBEXHU4MEZEXHU1RTI2IHdpbmRvd3NIaWRlXHVGRjFBTm9kZSBcdTRGMUFcdTYyOEFcdTVCODNcdTdGRkJcdThCRDFcdTYyMTAgU1RBUlRVUElORk8gXHU3Njg0IFNXX0hJREVcdUZGMENcdThENDRcdTZFOTBcdTdCQTFcdTc0MDZcdTU2NjhcdTdBOTdcdTUzRTNcdTRGMUFcdThEREZcdTc3NDBcdTg4QUJcdTk2OTBcdTg1Q0ZcdUZGMDhcdTYyNTNcdTVGMDBcdTUzNzRcdTc3MEJcdTRFMERcdTg5QzFcdUZGMDlcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTdFRDNcdTY3OUNcdTRFMEVcdTY1ODdcdTRFRjZcdTU5MzlcdThERUZcdTVGODRcdTMwMDJcclxuICAgKi9cclxuICBhc3luYyBmdW5jdGlvbiBvcGVuTG9nc0RpcigpOiBQcm9taXNlPHsgb2s6IGJvb2xlYW47IG1lc3NhZ2U6IHN0cmluZyB9PiB7XHJcbiAgICBjb25zdCBkaXIgPSBlbnN1cmVEaXIoZGF0YURpcignbG9ncycpKVxyXG4gICAgcmV0dXJuIG5ldyBQcm9taXNlKChyZXNvbHZlKSA9PiB7XHJcbiAgICAgIGNvbnN0IGNoaWxkID0gc3Bhd24oJ2V4cGxvcmVyLmV4ZScsIFtkaXJdLCB7IGRldGFjaGVkOiB0cnVlLCBzdGRpbzogJ2lnbm9yZScgfSlcclxuICAgICAgY2hpbGQub25jZSgnZXJyb3InLCAoZXJyb3I6IEVycm9yKSA9PiB7XHJcbiAgICAgICAgbG9nLndhcm4oYFx1NjI1M1x1NUYwMFx1NjVFNVx1NUZEN1x1NjU4N1x1NEVGNlx1NTkzOVx1NTkzMVx1OEQyNVx1RkYxQSR7ZXJyb3IubWVzc2FnZX1gKVxyXG4gICAgICAgIHJlc29sdmUoeyBvazogZmFsc2UsIG1lc3NhZ2U6IGBcdTYyNTNcdTRFMERcdTVGMDBcdTY1RTVcdTVGRDdcdTY1ODdcdTRFRjZcdTU5MzlcdUZGMUEke2Vycm9yLm1lc3NhZ2V9YCB9KVxyXG4gICAgICB9KVxyXG4gICAgICBjaGlsZC5vbmNlKCdzcGF3bicsICgpID0+IHtcclxuICAgICAgICBjaGlsZC51bnJlZigpXHJcbiAgICAgICAgcmVzb2x2ZSh7IG9rOiB0cnVlLCBtZXNzYWdlOiBgXHU2NUU1XHU1RkQ3XHU2NTg3XHU0RUY2XHU1OTM5XHU3NkVFXHU1RjU1XHVGRjFBJHtkaXJ9YCB9KVxyXG4gICAgICB9KVxyXG4gICAgfSlcclxuICB9XHJcblxyXG4gIHJldHVybiB7XHJcbiAgICAvKipcclxuICAgICAqIFx1NjNEMlx1NEVGNlx1ODhDNVx1OEY3RFx1NjVGNlx1OEMwM1x1NzUyOFx1RkYxQVx1NTE0OFx1NjMwOVx1OTcwMFx1NjJDOVx1OEQ3NyBTbm93THVtYVx1RkYwQ1x1NTE4RFx1NjMwOVx1OTcwMFx1ODFFQVx1NTJBOFx1NjNBNVx1NTE2NVx1NTJBOVx1NjI0Qlx1NTNGN1x1MzAwMlxyXG4gICAgICogQHJldHVybnMgXHU0RTI0XHU5ODc5XHU5MEZEXHU1QzNEXHU1MjlCXHU1MDVBXHU1QjhDXHVGRjA4XHU2MjE2XHU1OTMxXHU4RDI1XHU4QkIwXHU2NUU1XHU1RkQ3XHVGRjA5XHU1NDBFIHJlc29sdmVcdTMwMDJcclxuICAgICAqL1xyXG4gICAgc3RhcnQoKTogUHJvbWlzZTx2b2lkPiB7XHJcbiAgICAgIHJldHVybiAoYXN5bmMgKCkgPT4ge1xyXG4gICAgICAgIGlmIChjZmcuc25vd2x1bWEuYXV0b1N0YXJ0KSBhd2FpdCBhdXRvU3RhcnRTbm93THVtYSgpXHJcbiAgICAgICAgaWYgKGNmZy5hdXRvQXR0YWNoKSBhd2FpdCBhdXRvQXR0YWNoQm90KClcclxuICAgICAgfSkoKS5jYXRjaCgoZXJyb3I6IHVua25vd24pID0+IHtcclxuICAgICAgICBsb2cud2FybignXHU4MUVBXHU1MkE4XHU1NDJGXHU1MkE4IC8gXHU4MUVBXHU1MkE4XHU2M0E1XHU1MTY1XHU1MUZBXHU5NTE5XHVGRjFBJywgKGVycm9yIGFzIEVycm9yKS5tZXNzYWdlKVxyXG4gICAgICB9KVxyXG4gICAgfSxcclxuICAgIHN0b3AoKTogdm9pZCB7XHJcbiAgICAgIHNub3dsdW1hLmRpc3Bvc2UoKVxyXG4gICAgfSxcclxuICAgIHN0YXR1cyxcclxuICAgIGNvbmZpZygpOiB7IG9rOiB0cnVlOyBjb25maWc6IEx1bWFDb25maWc7IGNvbmZpZ0ZpbGU6IHN0cmluZyB9IHtcclxuICAgICAgcmV0dXJuIHsgb2s6IHRydWUsIGNvbmZpZzogY2ZnLCBjb25maWdGaWxlOiBjb25maWdGaWxlKCkgfVxyXG4gICAgfSxcclxuICAgIHNhdmUocGF0Y2g6IHVua25vd24pOiB7IG9rOiB0cnVlOyBjb25maWc6IEx1bWFDb25maWc7IHN0YXR1czogUGFuZWxTdGF0dXMgfSB7XHJcbiAgICAgIGNvbnN0IGJlZm9yZSA9IGNmZ1xyXG4gICAgICBjZmcgPSBzYXZlQ29uZmlnKG1lcmdlQ29uZmlnKGNmZywgcGF0Y2gpKVxyXG4gICAgICBzeW5jU2VjcmV0cygpXHJcbiAgICAgIGNvbnN0IGNoYW5nZXMgPSBkZXNjcmliZUNvbmZpZ0NoYW5nZXMoYmVmb3JlLCBjZmcpXHJcbiAgICAgIGxvZy5pbmZvKGNoYW5nZXMgPyBgXHU5MTREXHU3RjZFXHU1REYyXHU0RkREXHU1QjU4XHVGRjFBJHtjaGFuZ2VzfWAgOiAnXHU5MTREXHU3RjZFXHU1REYyXHU0RkREXHU1QjU4XHVGRjFBXHU2Q0ExXHU2NzA5XHU1M0Q4XHU1MzE2JylcclxuICAgICAgcmV0dXJuIHsgb2s6IHRydWUsIGNvbmZpZzogY2ZnLCBzdGF0dXM6IHN0YXR1cygpIH1cclxuICAgIH0sXHJcbiAgICBsb2dzKGxpbWl0ID0gMjAwKTogeyBvazogdHJ1ZTsgbG9nczogTG9nRW50cnlbXSB9IHtcclxuICAgICAgcmV0dXJuIHsgb2s6IHRydWUsIGxvZ3M6IGxvZ2dlci5yZWNlbnQobGltaXQpIH1cclxuICAgIH0sXHJcbiAgICByZXNldCgpOiB7IG9rOiB0cnVlOyBjb25maWc6IEx1bWFDb25maWc7IHN0YXR1czogUGFuZWxTdGF0dXMgfSB7XHJcbiAgICAgIC8vIFx1NTE0OFx1NkUwNVx1NEYxQVx1OEJERFx1N0YxM1x1NUI1OFx1RkYwQ1x1OTA3Rlx1NTE0RFx1OTFDRFx1N0Y2RVx1NTQwRVx1OEZEOFx1NjYzRVx1NzkzQVx1NjVFN1x1NzY4NFx1NjNBNVx1NTE2NVx1N0VEM1x1OEJCQSAvIFx1NjYzNVx1NzlGMCAvIFx1NzY3Qlx1NUY1NSB0b2tlblxyXG4gICAgICBzbm93bHVtYS5yZXNldCgpXHJcbiAgICAgIHNub3dsdW1hUnVubmluZyA9IGZhbHNlXHJcbiAgICAgIHRyeSB7XHJcbiAgICAgICAgcm1TeW5jKGRhdGFEaXIoKSwgeyByZWN1cnNpdmU6IHRydWUsIGZvcmNlOiB0cnVlIH0pXHJcbiAgICAgIH0gY2F0Y2ggKGVycm9yKSB7XHJcbiAgICAgICAgbG9nLndhcm4oYFx1NTIyMFx1OTY2NFx1NjNEMlx1NEVGNlx1NjU3MFx1NjM2RVx1NzZFRVx1NUY1NVx1NTkzMVx1OEQyNVx1RkYxQSR7KGVycm9yIGFzIEVycm9yKS5tZXNzYWdlfWApXHJcbiAgICAgIH1cclxuICAgICAgbG9nZ2VyLmNsZWFyKClcclxuICAgICAgY2ZnID0gbG9hZENvbmZpZygpXHJcbiAgICAgIGxvZy5pbmZvKCdcdTVERjJcdTZFMDVcdTdBN0FcdTYzRDJcdTRFRjZcdTY1NzBcdTYzNkVcdUZGMUFcdTkxNERcdTdGNkVcdTU0OENcdTY1RTVcdTVGRDdcdTU2REVcdTUyMzBcdTUyMURcdTU5Q0JcdTcyQjZcdTYwMDEnKVxyXG4gICAgICByZXR1cm4geyBvazogdHJ1ZSwgY29uZmlnOiBjZmcsIHN0YXR1czogc3RhdHVzKCkgfVxyXG4gICAgfSxcclxuICAgIG9wZW5Mb2dzRGlyLFxyXG4gICAgY2hlY2tEaXIoZGlyOiBzdHJpbmcpOiB7IG9rOiB0cnVlOyBpbnN0YWxsZWQ6IGJvb2xlYW47IHJlYXNvbjogc3RyaW5nOyB2ZXJzaW9uOiBzdHJpbmcgfSB7XHJcbiAgICAgIGNvbnN0IGluc3Q6IEluc3RhbGxJbmZvID0gZGV0ZWN0SW5zdGFsbCh0eXBlb2YgZGlyID09PSAnc3RyaW5nJyA/IGRpciA6ICcnKVxyXG4gICAgICByZXR1cm4geyBvazogdHJ1ZSwgaW5zdGFsbGVkOiBpbnN0Lmluc3RhbGxlZCwgcmVhc29uOiBpbnN0LnJlYXNvbiwgdmVyc2lvbjogaW5zdC52ZXJzaW9uIH1cclxuICAgIH0sXHJcbiAgICBzbm93bHVtYVN0YXJ0LFxyXG4gICAgc25vd2x1bWFBdHRhY2gsXHJcbiAgICBzbm93bHVtYVVubG9hZCxcclxuICAgIHNub3dsdW1hUHJvY2Vzc2VzLFxyXG4gICAgc25vd2x1bWFUZXN0U2VuZCxcclxuICAgIHNub3dsdW1hUmVzZXRQYXNzd29yZCxcclxuICAgIHNub3dsdW1hUGFzc3dvcmQoKTogeyBvazogdHJ1ZTsgcGFzc3dvcmQ6IHN0cmluZzsgYXV0bzogYm9vbGVhbiB9IHtcclxuICAgICAgcmV0dXJuIHsgb2s6IHRydWUsIHBhc3N3b3JkOiBzbm93bHVtYS5wYXNzd29yZCgpLCBhdXRvOiBjZmcuc25vd2x1bWEucGFzc3dvcmRBdXRvIH1cclxuICAgIH0sXHJcbiAgICBlbmRwb2ludCgpOiBEZXRlY3RlZEVuZHBvaW50IHtcclxuICAgICAgcmV0dXJuIHNub3dsdW1hRW5kcG9pbnQoKVxyXG4gICAgfSxcclxuICB9XHJcbn1cclxuIiwgIi8vIEx1bWEgXHUwMEI3IFx1OTE0RFx1N0Y2RVx1OEJGQlx1NTE5OVx1RkYxQVx1OUVEOFx1OEJBNFx1NTAzQ1x1MzAwMVx1N0M3Qlx1NTc4Qlx1NjUzNlx1N0E4NFx1MzAwMVx1NTQwOFx1NUU3Nlx1OTc2Mlx1Njc3Rlx1NjNEMFx1NEVBNFx1NzY4NFx1ODg2NVx1NEUwMVx1MzAwMlxyXG4vL1xyXG4vLyBcdTRFMERcdTUwNUEgem9kXHVGRjFBXHU1QjU3XHU2QkI1XHU1QzMxXHU5MEEzXHU0RTQ4XHU1MUUwXHU0RTJBXHVGRjBDXHU2MjRCXHU1MTk5XHU2NTM2XHU3QTg0XHU1MUZEXHU2NTcwXHU1REYyXHU3RUNGXHU1OTFGXHU3NTI4XHVGRjBDXHU0RTVGXHU5MDdGXHU1MTREXHU1RjE1XHU1MTY1XHU4RkQwXHU4ODRDXHU2NUY2XHU0RjlEXHU4RDU2XHUzMDAyXHJcbi8vIFx1OTE0RFx1N0Y2RVx1ODQzRFx1NTcyOCB+Ly5kc2gvcGx1Z2lucy1kYXRhL2x1bWEvY29uZmlnLmpzb25cdUZGMENcdTk3NjJcdTY3N0ZcdTUzRUZcdTRFRTVcdTkwMUFcdThGQzcgL2x1bWEvYXBpL2NvbmZpZyBcdTY1MzlcdTMwMDJcclxuXHJcbmltcG9ydCB7IGNvbmZpZ0ZpbGUsIHJlYWRKc29uLCB3cml0ZUpzb24gfSBmcm9tICcuL3N0b3JlLmpzJ1xyXG5cclxuLyoqIFNub3dMdW1hIFx1NzZGOFx1NTE3M1x1NzY4NFx1OTE0RFx1N0Y2RVx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIFNub3dMdW1hQ29uZmlnIHtcclxuICAvKiogXHU0RTNCXHU0RUJBXHU4MUVBXHU1REYxXHU4OUUzXHU1MzhCXHU1MUZBXHU2NzY1XHU3Njg0IFNub3dMdW1hIFx1NzZFRVx1NUY1NVx1RkYxQlx1N0E3QSA9IFx1OEZEOFx1NkNBMVx1NTg2Qlx1MzAwMiAqL1xyXG4gIGRpcjogc3RyaW5nXHJcbiAgLyoqIFx1NjNEMlx1NEVGNlx1ODhDNVx1OEY3RFx1RkYwOD0gXHU1NDJGXHU1MkE4IERTSFx1RkYwOVx1NjVGNlx1OTg3QVx1NjI0Qlx1NTQyRlx1NTJBOCBTbm93THVtYVx1RkYxQlx1OTc2Mlx1Njc3Rlx1NEUwQVx1NzY4NFx1NUYwMFx1NTE3M1x1RkYwQ1x1OUVEOFx1OEJBNFx1NTE3M1x1MzAwMiAqL1xyXG4gIGF1dG9TdGFydDogYm9vbGVhblxyXG4gIC8qKiBTbm93THVtYSBcdTYzQTdcdTUyMzZcdTUzRjBcdUZGMDhXZWJVSVx1RkYwOVx1N0FFRlx1NTNFM1x1RkYxQVx1OEMwM1x1NUI4M1x1NzY4NFx1N0JBMVx1NzQwNlx1NjNBNVx1NTNFM1x1ODk4MVx1NzUyOFx1RkYwQ1x1OUVEOFx1OEJBNCA1MDk5XHUzMDAyICovXHJcbiAgd2VidWlQb3J0OiBudW1iZXJcclxuICAvKiogXHU2M0E3XHU1MjM2XHU1M0YwXHU1QkM2XHU3ODAxXHVGRjFBXHU2M0QyXHU0RUY2XHU4MUVBXHU1MkE4XHU3NTFGXHU2MjEwXHU1RTc2XHU0RkREXHU1QjU4XHVGRjBDXHU3NTI4XHU2NzY1XHU3NjdCXHU1RjU1XHU1QjgzXHU3Njg0XHU3QkExXHU3NDA2XHU2M0E1XHU1M0UzXHVGRjA4XHU2M0E1XHU1MTY1XHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHUzMDAxXHU1NDBDXHU2MTBGXHU1MzRGXHU4QkFFXHVGRjA5XHUzMDAyICovXHJcbiAgd2VidWlQYXNzd29yZDogc3RyaW5nXHJcbiAgLyoqIFx1NUJDNlx1NzgwMVx1NjYyRlx1NjNEMlx1NEVGNlx1ODFFQVx1NTJBOFx1NzUxRlx1NjIxMFx1NzY4NFx1RkYwOFx1OTc2Mlx1Njc3Rlx1NTNFRlx1NEVFNVx1NjYzRVx1NzkzQVx1NTFGQVx1Njc2NVx1RkYwQ1x1NEUzQlx1NEVCQVx1ODFFQVx1NURGMVx1OEJCRVx1NzY4NFx1NTIxOVx1NjYzRVx1NzkzQVx1NEUzQVx1N0E3QVx1RkYwOVx1MzAwMiAqL1xyXG4gIHBhc3N3b3JkQXV0bzogYm9vbGVhblxyXG59XHJcblxyXG4vKiogXHU2M0QyXHU0RUY2XHU1MTY4XHU5MEU4XHU5MTREXHU3RjZFXHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgTHVtYUNvbmZpZyB7XHJcbiAgLyoqIFx1NjczQVx1NTY2OFx1NEVCQSBRUSBcdTUzRjdcdUZGMUJcdTc1MjhcdTY3NjVcdTU3MjggU25vd0x1bWEgXHU5MUNDXHU4QkE0XHU1MUZBXHU4QkU1XHU2Q0U4XHU1MTY1XHU1NEVBXHU0RTJBIFFRIFx1OEZEQlx1N0EwQlx1MzAwMiAqL1xyXG4gIGJvdFFROiBzdHJpbmdcclxuICAvKiogXHU0RTNCXHU0RUJBIFFRIFx1NTNGN1x1RkYxQlx1Njc0M1x1OTY1MFx1NTIyNFx1NjVBRFx1NzUyOFx1RkYwQ1x1NjNEMlx1NEVGNlx1NTNFQVx1NjcwRFx1NTJBMVx1OEZEOVx1NEUyQVx1NTNGN1x1MzAwMiAqL1xyXG4gIHVzZXJRUTogc3RyaW5nXHJcbiAgLyoqIFx1NjNEMlx1NEVGNlx1ODhDNVx1OEY3RFx1RkYwOD0gXHU1NDJGXHU1MkE4IERTSFx1RkYwOVx1NjVGNlx1NzUyOFx1NURGMlx1NEZERFx1NUI1OFx1NzY4NFx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1ODFFQVx1NTJBOFx1NjNBNVx1NTE2NVx1RkYxQlx1OTc2Mlx1Njc3Rlx1NUYwMFx1NTE3M1x1RkYwQ1x1OUVEOFx1OEJBNFx1NTE3M1x1MzAwMiAqL1xyXG4gIGF1dG9BdHRhY2g6IGJvb2xlYW5cclxuICBzbm93bHVtYTogU25vd0x1bWFDb25maWdcclxufVxyXG5cclxuLyoqIFx1OUVEOFx1OEJBNFx1OTE0RFx1N0Y2RVx1RkYxQVx1NTE2OFx1OTBFOFx1NEUzQVx1N0E3QVx1MzAwMlx1N0E3QVx1NzZFRVx1NUY1NSA9IFx1NkNBMVx1ODhDNSBTbm93THVtYVx1MzAwMiAqL1xyXG5leHBvcnQgY29uc3QgREVGQVVMVF9DT05GSUc6IEx1bWFDb25maWcgPSB7XHJcbiAgYm90UVE6ICcnLFxyXG4gIHVzZXJRUTogJycsXHJcbiAgYXV0b0F0dGFjaDogZmFsc2UsXHJcbiAgc25vd2x1bWE6IHsgZGlyOiAnJywgYXV0b1N0YXJ0OiBmYWxzZSwgd2VidWlQb3J0OiA1MDk5LCB3ZWJ1aVBhc3N3b3JkOiAnJywgcGFzc3dvcmRBdXRvOiBmYWxzZSB9LFxyXG59XHJcblxyXG4vKipcclxuICogXHU2MjhBXHU2NzJBXHU3N0U1XHU1MDNDXHU2NTM2XHU3QTg0XHU2MjEwXHU1QjU3XHU3QjI2XHU0RTMyXHVGRjA4XHU1M0JCXHU2Mzg5XHU5OTk2XHU1QzNFXHU3QTdBXHU3NjdEXHVGRjA5XHVGRjBDXHU5NzVFXHU1QjU3XHU3QjI2XHU0RTMyXHU0RTAwXHU1RjhCXHU1RjUzXHU3QTdBXHUzMDAyXHJcbiAqIEBwYXJhbSB2YWx1ZSBcdTU5MTZcdTkwRThcdTRGMjBcdThGREJcdTY3NjVcdTc2ODRcdTUwM0NcdTMwMDJcclxuICogQHJldHVybnMgXHU2NTM2XHU3QTg0XHU1NDBFXHU3Njg0XHU1QjU3XHU3QjI2XHU0RTMyXHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiBhc1N0cmluZyh2YWx1ZTogdW5rbm93bik6IHN0cmluZyB7XHJcbiAgcmV0dXJuIHR5cGVvZiB2YWx1ZSA9PT0gJ3N0cmluZycgPyB2YWx1ZS50cmltKCkgOiAnJ1xyXG59XHJcblxyXG4vKipcclxuICogXHU2MjhBXHU2NzJBXHU3N0U1XHU1MDNDXHU2NTM2XHU3QTg0XHU2MjEwXHU1RTAzXHU1QzE0XHVGRjA4XHU1M0VBXHU2NzA5XHU3NzFGXHU2QjYzXHU3Njg0IHRydWUgLyBmYWxzZSBcdTYyNERcdTdCOTdcdTY1NzBcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIHZhbHVlIFx1NTkxNlx1OTBFOFx1NEYyMFx1OEZEQlx1Njc2NVx1NzY4NFx1NTAzQ1x1MzAwMlxyXG4gKiBAcGFyYW0gZmFsbGJhY2sgXHU0RTBEXHU2NjJGXHU1RTAzXHU1QzE0XHU2NUY2XHU3NTI4XHU3Njg0XHU5RUQ4XHU4QkE0XHU1MDNDXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NjUzNlx1N0E4NFx1NTQwRVx1NzY4NFx1NUUwM1x1NUMxNFx1MzAwMlxyXG4gKi9cclxuZnVuY3Rpb24gYXNCb29sZWFuKHZhbHVlOiB1bmtub3duLCBmYWxsYmFjazogYm9vbGVhbik6IGJvb2xlYW4ge1xyXG4gIHJldHVybiB0eXBlb2YgdmFsdWUgPT09ICdib29sZWFuJyA/IHZhbHVlIDogZmFsbGJhY2tcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NjI4QVx1NjcyQVx1NzdFNVx1NTAzQ1x1NjUzNlx1N0E4NFx1NjIxMFx1NTQwOFx1NkNENVx1N0FFRlx1NTNFM1x1NTNGN1x1RkYwODFcdTIwMTM2NTUzNVx1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gdmFsdWUgXHU1OTE2XHU5MEU4XHU0RjIwXHU4RkRCXHU2NzY1XHU3Njg0XHU1MDNDXHVGRjA4XHU2NTcwXHU1QjU3XHU2MjE2XHU2NTcwXHU1QjU3XHU1QjU3XHU3QjI2XHU0RTMyXHVGRjA5XHUzMDAyXHJcbiAqIEBwYXJhbSBmYWxsYmFjayBcdTRFMERcdTU0MDhcdTZDRDVcdTY1RjZcdTc1MjhcdTc2ODRcdTlFRDhcdThCQTRcdTdBRUZcdTUzRTNcdTMwMDJcclxuICogQHJldHVybnMgXHU2NTM2XHU3QTg0XHU1NDBFXHU3Njg0XHU3QUVGXHU1M0UzXHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiBhc1BvcnQodmFsdWU6IHVua25vd24sIGZhbGxiYWNrOiBudW1iZXIpOiBudW1iZXIge1xyXG4gIGNvbnN0IHBhcnNlZCA9IHR5cGVvZiB2YWx1ZSA9PT0gJ251bWJlcicgPyB2YWx1ZSA6IHR5cGVvZiB2YWx1ZSA9PT0gJ3N0cmluZycgPyBOdW1iZXIodmFsdWUpIDogTnVtYmVyLk5hTlxyXG4gIHJldHVybiBOdW1iZXIuaXNJbnRlZ2VyKHBhcnNlZCkgJiYgcGFyc2VkID4gMCAmJiBwYXJzZWQgPCA2NTUzNiA/IHBhcnNlZCA6IGZhbGxiYWNrXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTYyOEFcdTU5MTZcdTkwRThcdTY1NzBcdTYzNkVcdTY1MzZcdTdBODRcdTYyMTBcdTkxNERcdTdGNkVcdTVCRjlcdThDNjFcdUZGMENcdTdGM0FcdTVCNTdcdTZCQjVcdTU4NkJcdTlFRDhcdThCQTRcdTUwM0NcdTMwMDJcclxuICogXHU3NTI4XHU0RThFXHUzMDBDXHU4QkZCXHU2NTg3XHU0RUY2XHUzMDBEXHU1NDhDXHUzMDBDXHU4QkZCXHU5NzYyXHU2NzdGXHU2M0QwXHU0RUE0XHU3Njg0IEpTT05cdTMwMERcdTRFMjRcdTU5MDRcdTMwMDJcclxuICogQHBhcmFtIHJhdyBcdTY3MkFcdTc3RTVcdTdFRDNcdTY3ODRcdTMwMDJcclxuICogQHJldHVybnMgXHU1QjhDXHU2NTc0XHU5MTREXHU3RjZFXHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gbm9ybWFsaXplQ29uZmlnKHJhdzogdW5rbm93bik6IEx1bWFDb25maWcge1xyXG4gIGNvbnN0IHNyYyA9IChyYXcgJiYgdHlwZW9mIHJhdyA9PT0gJ29iamVjdCcgPyByYXcgOiB7fSkgYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj5cclxuICBjb25zdCBzbm93bHVtYSA9IChzcmMuc25vd2x1bWEgJiYgdHlwZW9mIHNyYy5zbm93bHVtYSA9PT0gJ29iamVjdCcgPyBzcmMuc25vd2x1bWEgOiB7fSkgYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj5cclxuICBjb25zdCBhdXRvU3RhcnQgPSBhc0Jvb2xlYW4oc25vd2x1bWEuYXV0b1N0YXJ0LCBERUZBVUxUX0NPTkZJRy5zbm93bHVtYS5hdXRvU3RhcnQpXHJcbiAgcmV0dXJuIHtcclxuICAgIGJvdFFROiBhc1N0cmluZyhzcmMuYm90UVEpLFxyXG4gICAgdXNlclFROiBhc1N0cmluZyhzcmMudXNlclFRKSxcclxuICAgIC8vIFx1ODFFQVx1NTJBOFx1NjNBNVx1NTE2NVx1NEY5RFx1OEQ1NiBTbm93THVtYSBcdTU3MjhcdThGRDBcdTg4NENcdUZGMUFcdTZDQTFcdTVGMDBcdTgxRUFcdTUyQThcdTU0MkZcdTUyQThcdTY1RjZcdThGRDlcdTRFMkFcdTVGMDBcdTUxNzNcdTZDQTFcdTY3MDlcdTYxMEZcdTRFNDlcdUZGMENcdTdFREZcdTRFMDBcdTY1MzZcdTYyMTAgZmFsc2VcclxuICAgIGF1dG9BdHRhY2g6IGF1dG9TdGFydCA/IGFzQm9vbGVhbihzcmMuYXV0b0F0dGFjaCwgREVGQVVMVF9DT05GSUcuYXV0b0F0dGFjaCkgOiBmYWxzZSxcclxuICAgIHNub3dsdW1hOiB7XHJcbiAgICAgIGRpcjogYXNTdHJpbmcoc25vd2x1bWEuZGlyKSxcclxuICAgICAgYXV0b1N0YXJ0LFxyXG4gICAgICB3ZWJ1aVBvcnQ6IGFzUG9ydChzbm93bHVtYS53ZWJ1aVBvcnQsIERFRkFVTFRfQ09ORklHLnNub3dsdW1hLndlYnVpUG9ydCksXHJcbiAgICAgIHdlYnVpUGFzc3dvcmQ6IGFzU3RyaW5nKHNub3dsdW1hLndlYnVpUGFzc3dvcmQpLFxyXG4gICAgICBwYXNzd29yZEF1dG86IGFzQm9vbGVhbihzbm93bHVtYS5wYXNzd29yZEF1dG8sIERFRkFVTFRfQ09ORklHLnNub3dsdW1hLnBhc3N3b3JkQXV0byksXHJcbiAgICB9LFxyXG4gIH1cclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NzUyOFx1OTc2Mlx1Njc3Rlx1NjNEMFx1NEVBNFx1NzY4NFx1ODg2NVx1NEUwMVx1ODk4Nlx1NzZENlx1NzNCMFx1NjcwOVx1OTE0RFx1N0Y2RVx1RkYxQVx1NTNFQVx1OEJBNFx1NTFGQVx1NzNCMFx1NEUxNFx1NjYyRlx1NUI1N1x1N0IyNlx1NEUzMlx1NzY4NFx1NUI1N1x1NkJCNVx1RkYwQ1x1NTE3Nlx1NEY1OVx1NEZERFx1NjMwMVx1NTM5Rlx1NTAzQ1x1MzAwMlxyXG4gKiBAcGFyYW0gYmFzZSBcdTczQjBcdTY3MDlcdTkxNERcdTdGNkVcdTMwMDJcclxuICogQHBhcmFtIHBhdGNoIFx1OTc2Mlx1Njc3Rlx1NjNEMFx1NEVBNFx1NzY4NFx1NjcyQVx1NzdFNVx1N0VEM1x1Njc4NFx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTU0MDhcdTVFNzZcdTU0MEVcdTc2ODRcdTY1QjBcdTkxNERcdTdGNkVcdUZGMDhcdTRFMERcdTUxOTlcdTc2RDhcdUZGMDlcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBtZXJnZUNvbmZpZyhiYXNlOiBMdW1hQ29uZmlnLCBwYXRjaDogdW5rbm93bik6IEx1bWFDb25maWcge1xyXG4gIGNvbnN0IHNyYyA9IChwYXRjaCAmJiB0eXBlb2YgcGF0Y2ggPT09ICdvYmplY3QnID8gcGF0Y2ggOiB7fSkgYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj5cclxuICBjb25zdCBwaWNrID0gKG9iajogUmVjb3JkPHN0cmluZywgdW5rbm93bj4sIGtleTogc3RyaW5nLCBmYWxsYmFjazogc3RyaW5nKTogc3RyaW5nID0+IHtcclxuICAgIGNvbnN0IHZhbHVlID0gb2JqW2tleV1cclxuICAgIHJldHVybiB0eXBlb2YgdmFsdWUgPT09ICdzdHJpbmcnID8gdmFsdWUudHJpbSgpIDogZmFsbGJhY2tcclxuICB9XHJcbiAgY29uc3QgcGlja0Jvb2xlYW4gPSAob2JqOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiwga2V5OiBzdHJpbmcsIGZhbGxiYWNrOiBib29sZWFuKTogYm9vbGVhbiA9PiB7XHJcbiAgICBjb25zdCB2YWx1ZSA9IG9ialtrZXldXHJcbiAgICByZXR1cm4gdHlwZW9mIHZhbHVlID09PSAnYm9vbGVhbicgPyB2YWx1ZSA6IGZhbGxiYWNrXHJcbiAgfVxyXG4gIGNvbnN0IHBpY2tQb3J0ID0gKG9iajogUmVjb3JkPHN0cmluZywgdW5rbm93bj4sIGtleTogc3RyaW5nLCBmYWxsYmFjazogbnVtYmVyKTogbnVtYmVyID0+IHtcclxuICAgIHJldHVybiBhc1BvcnQob2JqW2tleV0sIGZhbGxiYWNrKVxyXG4gIH1cclxuICBjb25zdCBzbm93bHVtYSA9IChzcmMuc25vd2x1bWEgJiYgdHlwZW9mIHNyYy5zbm93bHVtYSA9PT0gJ29iamVjdCcgPyBzcmMuc25vd2x1bWEgOiB7fSkgYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj5cclxuICBjb25zdCBhdXRvU3RhcnQgPSBwaWNrQm9vbGVhbihzbm93bHVtYSwgJ2F1dG9TdGFydCcsIGJhc2Uuc25vd2x1bWEuYXV0b1N0YXJ0KVxyXG4gIHJldHVybiB7XHJcbiAgICBib3RRUTogcGljayhzcmMsICdib3RRUScsIGJhc2UuYm90UVEpLFxyXG4gICAgdXNlclFROiBwaWNrKHNyYywgJ3VzZXJRUScsIGJhc2UudXNlclFRKSxcclxuICAgIC8vIFx1ODFFQVx1NTJBOFx1NjNBNVx1NTE2NVx1NEY5RFx1OEQ1NiBTbm93THVtYSBcdTU3MjhcdThGRDBcdTg4NENcdUZGMUFcdTZDQTFcdTVGMDBcdTgxRUFcdTUyQThcdTU0MkZcdTUyQThcdTY1RjZcdThGRDlcdTRFMkFcdTVGMDBcdTUxNzNcdTZDQTFcdTY3MDlcdTYxMEZcdTRFNDlcdUZGMENcdTdFREZcdTRFMDBcdTY1MzZcdTYyMTAgZmFsc2VcclxuICAgIGF1dG9BdHRhY2g6IGF1dG9TdGFydCA/IHBpY2tCb29sZWFuKHNyYywgJ2F1dG9BdHRhY2gnLCBiYXNlLmF1dG9BdHRhY2gpIDogZmFsc2UsXHJcbiAgICBzbm93bHVtYToge1xyXG4gICAgICBkaXI6IHBpY2soc25vd2x1bWEsICdkaXInLCBiYXNlLnNub3dsdW1hLmRpciksXHJcbiAgICAgIGF1dG9TdGFydCxcclxuICAgICAgd2VidWlQb3J0OiBwaWNrUG9ydChzbm93bHVtYSwgJ3dlYnVpUG9ydCcsIGJhc2Uuc25vd2x1bWEud2VidWlQb3J0KSxcclxuICAgICAgd2VidWlQYXNzd29yZDogcGljayhzbm93bHVtYSwgJ3dlYnVpUGFzc3dvcmQnLCBiYXNlLnNub3dsdW1hLndlYnVpUGFzc3dvcmQpLFxyXG4gICAgICBwYXNzd29yZEF1dG86IHBpY2tCb29sZWFuKHNub3dsdW1hLCAncGFzc3dvcmRBdXRvJywgYmFzZS5zbm93bHVtYS5wYXNzd29yZEF1dG8pLFxyXG4gICAgfSxcclxuICB9XHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdThCRkJcdTkxNERcdTdGNkVcdUZGMUFcdTY1ODdcdTRFRjZcdTRFMERcdTVCNThcdTU3MjhcdTYyMTZcdTVCNTdcdTZCQjVcdTU3NEZcdTRFODZcdTkwRkRcdTkwMDBcdTU2REVcdTlFRDhcdThCQTRcdTUwM0NcdTMwMDJcclxuICogQHJldHVybnMgXHU1QjhDXHU2NTc0XHU5MTREXHU3RjZFXHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gbG9hZENvbmZpZygpOiBMdW1hQ29uZmlnIHtcclxuICByZXR1cm4gbm9ybWFsaXplQ29uZmlnKHJlYWRKc29uPHVua25vd24+KGNvbmZpZ0ZpbGUoKSwgREVGQVVMVF9DT05GSUcpKVxyXG59XHJcblxyXG4vKipcclxuICogXHU1MTk5XHU5MTREXHU3RjZFXHVGRjFBXHU1MTQ4XHU2NTM2XHU3QTg0XHU1MThEXHU4NDNEXHU3NkQ4XHVGRjBDXHU0RkREXHU4QkMxXHU3OEMxXHU3NkQ4XHU0RTBBXHU2QzM4XHU4RkRDXHU2NjJGXHU1QjhDXHU2NTc0XHU3RUQzXHU2Nzg0XHUzMDAyXHJcbiAqIEBwYXJhbSBuZXh0IFx1NUY4NVx1NEZERFx1NUI1OFx1NzY4NFx1OTE0RFx1N0Y2RVx1RkYwOFx1NTNFRlx1NEVFNVx1NjYyRlx1NEVGQlx1NjEwRlx1N0VEM1x1Njc4NFx1RkYwOVx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTVCOUVcdTk2NDVcdTUxOTlcdThGREJcdTUzQkJcdTc2ODRcdTkxNERcdTdGNkVcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBzYXZlQ29uZmlnKG5leHQ6IHVua25vd24pOiBMdW1hQ29uZmlnIHtcclxuICBjb25zdCBjb25maWcgPSBub3JtYWxpemVDb25maWcobmV4dClcclxuICB3cml0ZUpzb24oY29uZmlnRmlsZSgpLCBjb25maWcpXHJcbiAgcmV0dXJuIGNvbmZpZ1xyXG59XHJcbiIsICIvLyBMdW1hIFx1MDBCNyBPbmVCb3QgdjExIEhUVFAgXHU1MkE4XHU0RjVDXHVGRjFBXHU3NkY0XHU4RkRFIFNub3dMdW1hIFx1NzY4NCBIVFRQIFx1NjNBNVx1NTNFM1x1NTNEMVx1NkQ4OFx1NjA2Rlx1MzAwMlxyXG4vL1xyXG4vLyBcdThGRDlcdTkxQ0NcdTRFMERcdTVFRkEgV2ViU29ja2V0IFx1OEZERVx1NjNBNVx1RkYwOFx1NEU4Qlx1NEVGNlx1OEJBMlx1OTYwNVx1OEZEOFx1NkNBMVx1OTFDRFx1NTE5OVx1RkYwOVx1RkYwQ1x1NTNFQVx1NTA1QVx1MzAwQ1x1OEMwM1x1NEUwMFx1NkIyMVx1NTJBOFx1NEY1Q1x1MzAwMVx1NzcwQlx1OEZENFx1NTZERVx1NTAzQ1x1MzAwRFx1OEZEOVx1NEUwMFx1NEVGNlx1NEU4Qlx1MzAwMlxyXG4vLyBcdTU3MzBcdTU3NDBcdTRFMEUgdG9rZW4gXHU2NzY1XHU4MUVBIFNub3dMdW1hIFx1NzY4NFx1OTE0RFx1N0Y2RVx1RkYwOFx1ODlDMSBzbm93bHVtYS9kZXRlY3QudHMgXHU3Njg0IHJlYWRPbmVCb3RFbmRwb2ludFx1RkYwOVx1MzAwMlxyXG5cclxuaW1wb3J0IHR5cGUgeyBPbmVCb3RFbmRwb2ludCB9IGZyb20gJy4vdHlwZXMuanMnXHJcblxyXG4vKipcclxuICogXHU4QzAzXHU0RTAwXHU2QjIxIE9uZUJvdCBIVFRQIFx1NTJBOFx1NEY1Q1x1MzAwMlxyXG4gKiBAcGFyYW0gZW5kcG9pbnQgXHU3RjUxXHU1MTczXHU1NzMwXHU1NzQwXHVGRjA4XHU1RkM1XHU5ODdCXHU2NzA5IGh0dHBVcmxcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIGFjdGlvbiBcdTUyQThcdTRGNUNcdTU0MERcdUZGMENcdTRGOEJcdTU5ODIgc2VuZF9wcml2YXRlX21zZ1x1MzAwMlxyXG4gKiBAcGFyYW0gcGF5bG9hZCBcdTUyQThcdTRGNUNcdTUzQzJcdTY1NzBcdTMwMDJcclxuICogQHBhcmFtIHRpbWVvdXRNcyBcdThEODVcdTY1RjZcdUZGMDhcdTZCRUJcdTc5RDJcdUZGMDlcdTMwMDJcclxuICogQHJldHVybnMgXHU3RjUxXHU1MTczXHU4RkQ0XHU1NkRFXHU3Njg0IEpTT05cdUZGMUJcdThGREVcdTRFMERcdTRFMEEgLyBcdTRFMERcdTY2MkYgSlNPTiBcdTY1RjZcdTYyOUJcdTk1MTlcdTMwMDJcclxuICovXHJcbmV4cG9ydCBhc3luYyBmdW5jdGlvbiBjYWxsQWN0aW9uKFxyXG4gIGVuZHBvaW50OiBPbmVCb3RFbmRwb2ludCxcclxuICBhY3Rpb246IHN0cmluZyxcclxuICBwYXlsb2FkOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPixcclxuICB0aW1lb3V0TXM6IG51bWJlcixcclxuKTogUHJvbWlzZTxSZWNvcmQ8c3RyaW5nLCB1bmtub3duPj4ge1xyXG4gIGNvbnN0IGhlYWRlcnM6IFJlY29yZDxzdHJpbmcsIHN0cmluZz4gPSB7ICdjb250ZW50LXR5cGUnOiAnYXBwbGljYXRpb24vanNvbicgfVxyXG4gIGlmIChlbmRwb2ludC5odHRwVG9rZW4pIGhlYWRlcnMuYXV0aG9yaXphdGlvbiA9IGBCZWFyZXIgJHtlbmRwb2ludC5odHRwVG9rZW59YFxyXG4gIGNvbnN0IHJlc3BvbnNlID0gYXdhaXQgZmV0Y2goYCR7ZW5kcG9pbnQuaHR0cFVybC5yZXBsYWNlKC9cXC8rJC8sICcnKX0vJHthY3Rpb259YCwge1xyXG4gICAgbWV0aG9kOiAnUE9TVCcsXHJcbiAgICBoZWFkZXJzLFxyXG4gICAgYm9keTogSlNPTi5zdHJpbmdpZnkocGF5bG9hZCksXHJcbiAgICBzaWduYWw6IEFib3J0U2lnbmFsLnRpbWVvdXQodGltZW91dE1zKSxcclxuICB9KVxyXG4gIGNvbnN0IHRleHQgPSBhd2FpdCByZXNwb25zZS50ZXh0KClcclxuICB0cnkge1xyXG4gICAgY29uc3QganNvbiA9IEpTT04ucGFyc2UodGV4dCkgYXMgdW5rbm93blxyXG4gICAgcmV0dXJuIGpzb24gJiYgdHlwZW9mIGpzb24gPT09ICdvYmplY3QnID8gKGpzb24gYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj4pIDoge31cclxuICB9IGNhdGNoIHtcclxuICAgIHRocm93IG5ldyBFcnJvcihgSFRUUCAke3Jlc3BvbnNlLnN0YXR1c31cdUZGMUFcdTdGNTFcdTUxNzNcdThGRDRcdTU2REVcdTc2ODRcdTRFMERcdTY2MkYgSlNPTmApXHJcbiAgfVxyXG59XHJcblxyXG4vKipcclxuICogXHU1M0Q2XHU3RjUxXHU1MTczXHU1NENEXHU1RTk0XHU5MUNDXHU3Njg0XHU0RTAwXHU1M0U1XHU4QkREXHVGRjA4XHU1OTMxXHU4RDI1XHU2NUY2XHU3RUQ5XHU0RTNCXHU0RUJBXHU3NzBCXHVGRjA5XHUzMDAyXHJcbiAqIEBwYXJhbSBqc29uIFx1N0Y1MVx1NTE3M1x1NTRDRFx1NUU5NFx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdThCRjRcdTY2MEVcdTY1ODdcdTVCNTdcdUZGMUJcdTdGNTFcdTUxNzNcdTZDQTFcdTdFRDlcdTVDMzFcdTc1MjhcdTkwMUFcdTc1MjhcdTYzQUFcdThGOUVcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBmYWlsVGV4dChqc29uOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPik6IHN0cmluZyB7XHJcbiAgY29uc3QgbWVzc2FnZSA9IHR5cGVvZiBqc29uLm1lc3NhZ2UgPT09ICdzdHJpbmcnID8ganNvbi5tZXNzYWdlIDogJydcclxuICBjb25zdCB3b3JkaW5nID0gdHlwZW9mIGpzb24ud29yZGluZyA9PT0gJ3N0cmluZycgPyBqc29uLndvcmRpbmcgOiAnJ1xyXG4gIHJldHVybiBtZXNzYWdlIHx8IHdvcmRpbmcgfHwgJ1x1N0Y1MVx1NTE3M1x1NkNBMVx1NjcwOVx1OEJGNFx1NjYwRVx1NTM5Rlx1NTZFMCdcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NjI4QVx1NTM5Rlx1NTlDQlx1OTUxOVx1OEJFRlx1NjJGQ1x1NjIxMFx1NEUwMFx1ODg0Q1x1NTNFRlx1OEJGQlx1NjU4N1x1NjcyQ1x1RkYxQVx1NUUyNlx1OTUxOVx1OEJFRlx1N0M3Qlx1NTc4Qlx1MzAwMVx1NkQ4OFx1NjA2Rlx1NTQ4QyBjYXVzZVx1RkYwOGZldGNoIFx1NzY4NFx1NzcxRlx1NUI5RVx1NTM5Rlx1NTZFMFx1ODVDRlx1NTcyOCBjYXVzZSBcdTkxQ0NcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIGVycm9yIGNhdGNoIFx1NTIzMFx1NzY4NFx1NEVGQlx1NjEwRlx1NTAzQ1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTRFMDBcdTg4NENcdThCRjRcdTY2MEVcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBlcnJvckRldGFpbChlcnJvcjogdW5rbm93bik6IHN0cmluZyB7XHJcbiAgaWYgKCEoZXJyb3IgaW5zdGFuY2VvZiBFcnJvcikpIHJldHVybiBTdHJpbmcoZXJyb3IpXHJcbiAgY29uc3QgY2F1c2UgPSAoZXJyb3IgYXMgeyBjYXVzZT86IHVua25vd24gfSkuY2F1c2VcclxuICBjb25zdCBjYXVzZVRleHQgPSBjYXVzZSBpbnN0YW5jZW9mIEVycm9yID8gY2F1c2UubWVzc2FnZSA6IGNhdXNlID8gU3RyaW5nKGNhdXNlKSA6ICcnXHJcbiAgcmV0dXJuIGNhdXNlVGV4dCA/IGAke2Vycm9yLm5hbWV9OiAke2Vycm9yLm1lc3NhZ2V9XHVGRjA4XHU1MzlGXHU1NkUwXHVGRjFBJHtjYXVzZVRleHR9XHVGRjA5YCA6IGAke2Vycm9yLm5hbWV9OiAke2Vycm9yLm1lc3NhZ2V9YFxyXG59XHJcbiIsICIvLyBMdW1hIFx1MDBCNyBTbm93THVtYSBcdTY4QzBcdTZENEJcdUZGMUFcdTRFM0JcdTRFQkFcdTgxRUFcdTVERjFcdTg5RTNcdTUzOEJcdTU5N0RcdTc2ODRcdTkwQTNcdTRFRkRcdTU3MjhcdTRFMERcdTU3MjhcdTMwMDFcdTVCODNcdTc2ODQgT25lQm90IFx1N0FFRlx1NTNFM1x1NTQ4QyB0b2tlbiBcdTY2MkZcdTU5MUFcdTVDMTFcdTMwMDFcdTdGNTFcdTUxNzNcdTZEM0JcdTZDQTFcdTZEM0JcdTMwMDJcclxuLy9cclxuLy8gXHU1M0VBXHUzMDBDXHU3NzBCXHUzMDBEXHU0RTBEXHUzMDBDXHU3QkExXHUzMDBEXHVGRjFBXHU0RTBEXHU0RTBCXHU4RjdEXHUzMDAxXHU0RTBEXHU4OUUzXHU1MzhCXHUzMDAxXHU0RTBEXHU1NDJGXHU1MkE4XHUzMDAxXHU0RTBEXHU2NkZGXHU0RTNCXHU0RUJBXHU1NDBDXHU2MTBGXHU1MzRGXHU4QkFFXHVGRjA4RVVMQSA1LjQgXHU3Njg0XHU4RkI5XHU3NTRDXHVGRjA5XHUzMDAyXHJcbi8vIFx1NTQyRlx1NTA1Q1x1MzAwMVx1NkNFOFx1NTE2NVx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1NjUzRVx1NTcyOCBtYW5hZ2VyLnRzXHVGRjA4XHU0RTBCXHU0RTAwXHU5NjM2XHU2QkI1XHVGRjA5XHVGRjBDXHU4RkQ5XHU5MUNDXHU1M0VBXHU2M0QwXHU0RjlCXHU2NzAwXHU1QzBGXHU4RkRFXHU2M0E1XHU5NUVEXHU3M0FGXHU4OTgxXHU3NTI4XHU3Njg0XHU4QkZCXHU4MEZEXHU1MjlCXHUzMDAyXHJcblxyXG5pbXBvcnQgbmV0IGZyb20gJ25vZGU6bmV0J1xyXG5pbXBvcnQgeyBleGlzdHNTeW5jLCByZWFkRmlsZVN5bmMgfSBmcm9tICdub2RlOmZzJ1xyXG5pbXBvcnQgeyBqb2luIH0gZnJvbSAnbm9kZTpwYXRoJ1xyXG5cclxuaW1wb3J0IHsgcmVnaXN0ZXJTZWNyZXQgfSBmcm9tICcuLi8uLi9jb3JlL3JlZGFjdC5qcydcclxuaW1wb3J0IHR5cGUgeyBPbmVCb3RFbmRwb2ludCB9IGZyb20gJy4uL3R5cGVzLmpzJ1xyXG5cclxuLyoqIFNub3dMdW1hIFx1NzY4NFx1NEUwQlx1OEY3RFx1NTczMFx1NTc0MFx1RkYxQVx1OTc2Mlx1Njc3Rlx1NEUwQVx1N0VEOVx1NEUzQlx1NEVCQVx1NjMwN1x1OERFRlx1NzUyOFx1MzAwMiAqL1xyXG5leHBvcnQgY29uc3QgRE9XTkxPQURfUEFHRSA9ICdodHRwczovL2dpdGh1Yi5jb20vU25vd0x1bWEvU25vd0x1bWEvcmVsZWFzZXMvbGF0ZXN0J1xyXG5cclxuLyoqIFx1NUI4OVx1ODhDNVx1NjhDMFx1NkQ0Qlx1N0VEM1x1Njc5Q1x1RkYxQVx1NUI1N1x1NkJCNVx1NjA1Mlx1NUI5QVx1NUI1OFx1NTcyOFx1RkYwQ1x1ODhDNVx1NkNBMVx1ODhDNVx1NzcwQiBpbnN0YWxsZWRcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBJbnN0YWxsSW5mbyB7XHJcbiAgLyoqIFx1NzZFRVx1NUY1NVx1OTFDQ1x1NjcwOVx1NkNBMVx1NjcwOSBpbmRleC5tanNcdTMwMDIgKi9cclxuICBpbnN0YWxsZWQ6IGJvb2xlYW5cclxuICAvKiogXHU2Q0ExXHU4OEM1IC8gXHU4OEM1XHU1Rjk3XHU0RTBEXHU1QkY5XHU3Njg0XHU1MzlGXHU1NkUwXHVGRjFCXHU4OEM1XHU1OTdEXHU0RTg2XHU2NjJGXHU3QTdBXHU0RTMyXHUzMDAyICovXHJcbiAgcmVhc29uOiBzdHJpbmdcclxuICAvKiogXHU4OUM0XHU4MzAzXHU1MzE2XHU1NDBFXHU3Njg0XHU3NkVFXHU1RjU1XHU4REVGXHU1Rjg0XHUzMDAyICovXHJcbiAgZGlyOiBzdHJpbmdcclxuICAvKiogXHU1MTY1XHU1M0UzXHU2NTg3XHU0RUY2XHU3RUREXHU1QkY5XHU4REVGXHU1Rjg0XHUzMDAyICovXHJcbiAgZW50cnk6IHN0cmluZ1xyXG4gIC8qKiBcdTgxRUFcdTVFMjZcdTc2ODQgbm9kZS5leGVcdUZGMUJcdTdBN0EgPSBcdTc1MjhcdTVCQkZcdTRFM0JcdThGREJcdTdBMEJcdTc2ODQgTm9kZSBcdTU0MkZcdTUyQThcdTMwMDIgKi9cclxuICBub2RlRXhlOiBzdHJpbmdcclxuICAvKiogXHU3MjQ4XHU2NzJDXHU1M0Y3XHVGRjBDXHU4QkZCXHU0RTBEXHU1MjMwXHU1QzMxXHU2NjJGICc/J1x1MzAwMiAqL1xyXG4gIHZlcnNpb246IHN0cmluZ1xyXG59XHJcblxyXG4vKiogXHU0RUNFIFNub3dMdW1hIFx1OTE0RFx1N0Y2RVx1OTFDQ1x1OEJGQlx1NTFGQVx1Njc2NVx1NzY4NFx1N0Y1MVx1NTE3M1x1NTczMFx1NTc0MFx1RkYwOFx1NUUyNiBmb3VuZCBcdTg4NjhcdTc5M0FcdTgxRjNcdTVDMTFcdThCRkJcdTUyMzBcdTRFMDBcdTRFMkFcdUZGMDlcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBEZXRlY3RlZEVuZHBvaW50IGV4dGVuZHMgT25lQm90RW5kcG9pbnQge1xyXG4gIGZvdW5kOiBib29sZWFuXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdThCRkIgSlNPTiBcdTY1ODdcdTRFRjZcdUZGMENcdTU3NEZcdTYzODlcdTVDMzFcdThGRDRcdTU2REUgbnVsbFx1RkYwOFNub3dMdW1hIFx1NzY4NFx1OTE0RFx1N0Y2RVx1NTNFRlx1ODBGRFx1ODhBQlx1NEVCQVx1NjI0Qlx1NjUzOVx1OEZDN1x1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gZmlsZSBcdTY1ODdcdTRFRjZcdThERUZcdTVGODRcdTMwMDJcclxuICogQHJldHVybnMgXHU4OUUzXHU2NzkwXHU3RUQzXHU2NzlDXHU2MjE2IG51bGxcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIHJlYWRKc29uU2FmZShmaWxlOiBzdHJpbmcpOiB1bmtub3duIHtcclxuICB0cnkge1xyXG4gICAgbGV0IHRleHQgPSByZWFkRmlsZVN5bmMoZmlsZSwgJ3V0ZjgnKVxyXG4gICAgaWYgKHRleHQuY2hhckNvZGVBdCgwKSA9PT0gMHhmZWZmKSB0ZXh0ID0gdGV4dC5zbGljZSgxKVxyXG4gICAgcmV0dXJuIEpTT04ucGFyc2UodGV4dClcclxuICB9IGNhdGNoIHtcclxuICAgIHJldHVybiBudWxsXHJcbiAgfVxyXG59XHJcblxyXG4vKipcclxuICogXHU1M0Q2XHU1QkY5XHU4QzYxXHU0RTBBXHU3Njg0XHU2N0QwXHU0RTJBXHU1QjUwXHU1QkY5XHU4QzYxXHVGRjA4XHU0RTBEXHU2NjJGXHU1QkY5XHU4QzYxXHU1QzMxXHU3RUQ5XHU3QTdBXHU1QkY5XHU4QzYxXHVGRjA5XHUzMDAyXHJcbiAqIEBwYXJhbSB2YWx1ZSBcdTY3MkFcdTc3RTVcdTUwM0NcdTMwMDJcclxuICogQHBhcmFtIGtleSBcdTk1MkVcdTU0MERcdTMwMDJcclxuICogQHJldHVybnMgXHU1QjUwXHU1QkY5XHU4QzYxXHVGRjBDXHU0RkREXHU4QkMxXHU1M0VGXHU1Qjg5XHU1MTY4XHU4QkZCXHU1QzVFXHU2MDI3XHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiBvYmplY3RBdCh2YWx1ZTogdW5rbm93biwga2V5OiBzdHJpbmcpOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiB7XHJcbiAgaWYgKCF2YWx1ZSB8fCB0eXBlb2YgdmFsdWUgIT09ICdvYmplY3QnKSByZXR1cm4ge31cclxuICBjb25zdCBjaGlsZCA9ICh2YWx1ZSBhcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPilba2V5XVxyXG4gIHJldHVybiBjaGlsZCAmJiB0eXBlb2YgY2hpbGQgPT09ICdvYmplY3QnID8gKGNoaWxkIGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+KSA6IHt9XHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTUzRDZcdTVCRjlcdThDNjFcdTRFMEFcdTc2ODRcdTVCNTdcdTdCMjZcdTRFMzJcdTVCNTdcdTZCQjVcdTMwMDJcclxuICogQHBhcmFtIHZhbHVlIFx1NjcyQVx1NzdFNVx1NTAzQ1x1MzAwMlxyXG4gKiBAcGFyYW0ga2V5IFx1OTUyRVx1NTQwRFx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTVCNTdcdTdCMjZcdTRFMzJcdUZGMUJcdTRFMERcdTY2MkZcdTVCNTdcdTdCMjZcdTRFMzJcdTY1RjZcdTdFRDlcdTdBN0FcdTRFMzJcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIHN0cmluZ0F0KHZhbHVlOiB1bmtub3duLCBrZXk6IHN0cmluZyk6IHN0cmluZyB7XHJcbiAgaWYgKCF2YWx1ZSB8fCB0eXBlb2YgdmFsdWUgIT09ICdvYmplY3QnKSByZXR1cm4gJydcclxuICBjb25zdCBjaGlsZCA9ICh2YWx1ZSBhcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPilba2V5XVxyXG4gIHJldHVybiB0eXBlb2YgY2hpbGQgPT09ICdzdHJpbmcnID8gY2hpbGQgOiAnJ1xyXG59XHJcblxyXG4vKipcclxuICogXHU1M0Q2XHU2NTcwXHU3RUM0XHU5MUNDXHU3QjJDXHU0RTAwXHU0RTJBXHUzMDBDZW5hYmxlIFx1NEUwRFx1NEUzQSBmYWxzZVx1MzAwRFx1NzY4NFx1NTE0M1x1N0QyMFx1RkYxQlx1OTBGRFx1NkNBMVx1NjcwOVx1NUMzMVx1OTAwMFx1NTZERVx1N0IyQ1x1NEUwMFx1NEUyQVx1NTE0M1x1N0QyMFx1MzAwMlxyXG4gKiBAcGFyYW0gbGlzdCBcdTY3MkFcdTc3RTVcdTUwM0NcdUZGMDhcdTY3MUZcdTY3MUJcdTY2MkZcdTY1NzBcdTdFQzRcdUZGMDlcdTMwMDJcclxuICogQHJldHVybnMgXHU2MjdFXHU1MjMwXHU3Njg0XHU1MTQzXHU3RDIwXHVGRjFCXHU2Q0ExXHU2NzA5XHU1MjE5IG51bGxcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIHBpY2tTZXJ2ZXIobGlzdDogdW5rbm93bik6IFJlY29yZDxzdHJpbmcsIHVua25vd24+IHwgbnVsbCB7XHJcbiAgaWYgKCFBcnJheS5pc0FycmF5KGxpc3QpKSByZXR1cm4gbnVsbFxyXG4gIGNvbnN0IGl0ZW1zID0gbGlzdC5maWx0ZXIoKGl0ZW0pOiBpdGVtIGlzIFJlY29yZDxzdHJpbmcsIHVua25vd24+ID0+IEJvb2xlYW4oaXRlbSkgJiYgdHlwZW9mIGl0ZW0gPT09ICdvYmplY3QnKVxyXG4gIHJldHVybiBpdGVtcy5maW5kKChpdGVtKSA9PiBpdGVtLmVuYWJsZSAhPT0gZmFsc2UpID8/IGl0ZW1zWzBdID8/IG51bGxcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NjhDMFx1NkQ0QiBTbm93THVtYSBcdTY2MkZcdTU0MjZcdTg4QzVcdTU5N0RcdTMwMDJcclxuICogQHBhcmFtIGRpciBcdTRFM0JcdTRFQkFcdTU4NkJcdTc2ODRcdTc2RUVcdTVGNTVcdTMwMDJcclxuICogQHJldHVybnMgXHU2OEMwXHU2RDRCXHU3RUQzXHU2NzlDXHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gZGV0ZWN0SW5zdGFsbChkaXI6IHN0cmluZyk6IEluc3RhbGxJbmZvIHtcclxuICBjb25zdCB0YXJnZXQgPSBTdHJpbmcoZGlyIHx8ICcnKS50cmltKClcclxuICBpZiAoIXRhcmdldCkgcmV0dXJuIHsgaW5zdGFsbGVkOiBmYWxzZSwgcmVhc29uOiAnXHU4RkQ4XHU2Q0ExXHU1ODZCIFNub3dMdW1hIFx1NzZFRVx1NUY1NScsIGRpcjogJycsIGVudHJ5OiAnJywgbm9kZUV4ZTogJycsIHZlcnNpb246ICcnIH1cclxuICBpZiAoL1teXFx4MDAtXFx4N2ZdLy50ZXN0KHRhcmdldCkpIHtcclxuICAgIHJldHVybiB7XHJcbiAgICAgIGluc3RhbGxlZDogZmFsc2UsXHJcbiAgICAgIHJlYXNvbjogJ1x1NzZFRVx1NUY1NVx1OTFDQ1x1NjcwOVx1NEUyRFx1NjU4N1x1RkYwQ1x1OEJGN1x1NjM2Mlx1NjIxMFx1N0VBRlx1ODJGMVx1NjU4N1x1OERFRlx1NUY4NFx1RkYwOFx1NEY4Qlx1NTk4MiBEOlxcXFxTbm93THVtYVx1RkYwOScsXHJcbiAgICAgIGRpcjogdGFyZ2V0LFxyXG4gICAgICBlbnRyeTogJycsXHJcbiAgICAgIG5vZGVFeGU6ICcnLFxyXG4gICAgICB2ZXJzaW9uOiAnJyxcclxuICAgIH1cclxuICB9XHJcbiAgY29uc3QgZW50cnkgPSBqb2luKHRhcmdldCwgJ2luZGV4Lm1qcycpXHJcbiAgaWYgKCFleGlzdHNTeW5jKGVudHJ5KSkge1xyXG4gICAgcmV0dXJuIHtcclxuICAgICAgaW5zdGFsbGVkOiBmYWxzZSxcclxuICAgICAgcmVhc29uOiBgXHU1NzI4ICR7dGFyZ2V0fSBcdTkxQ0NcdTZDQTFcdTYyN0VcdTUyMzAgaW5kZXgubWpzXHVGRjBDXHU4QkY3XHU3ODZFXHU4QkE0IFNub3dMdW1hIFx1NzZFRVx1NUY1NVx1NEY0RFx1N0Y2RWAsXHJcbiAgICAgIGRpcjogdGFyZ2V0LFxyXG4gICAgICBlbnRyeTogJycsXHJcbiAgICAgIG5vZGVFeGU6ICcnLFxyXG4gICAgICB2ZXJzaW9uOiAnJyxcclxuICAgIH1cclxuICB9XHJcbiAgY29uc3Qgbm9kZUV4ZSA9IGpvaW4odGFyZ2V0LCAnbm9kZS5leGUnKVxyXG4gIGNvbnN0IHJlbGVhc2UgPSByZWFkSnNvblNhZmUoam9pbih0YXJnZXQsICdyZWxlYXNlLmpzb24nKSlcclxuICBjb25zdCBwa2cgPSByZWFkSnNvblNhZmUoam9pbih0YXJnZXQsICdwYWNrYWdlLmpzb24nKSlcclxuICBjb25zdCB2ZXJzaW9uID0gc3RyaW5nQXQocmVsZWFzZSwgJ3ZlcnNpb24nKSB8fCBzdHJpbmdBdChwa2csICd2ZXJzaW9uJykgfHwgJz8nXHJcbiAgcmV0dXJuIHsgaW5zdGFsbGVkOiB0cnVlLCByZWFzb246ICcnLCBkaXI6IHRhcmdldCwgZW50cnksIG5vZGVFeGU6IGV4aXN0c1N5bmMobm9kZUV4ZSkgPyBub2RlRXhlIDogJycsIHZlcnNpb24gfVxyXG59XHJcblxyXG4vKipcclxuICogXHU0RUNFIFNub3dMdW1hIFx1NzY4NFx1OTE0RFx1N0Y2RVx1OTFDQ1x1OEJGQlx1NTFGQVx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1NzY4NCBPbmVCb3QgSFRUUCAvIFdTIFx1NTczMFx1NTc0MFx1NEUwRSB0b2tlblx1MzAwMlxyXG4gKiBcdTUzNTVcdTUzRjdcdTg5ODZcdTc2RDZcdTY1ODdcdTRFRjYgb25lYm90Xzx1aW4+Lmpzb24gXHU5MUNDIG1vZGU9c25hcHNob3QgXHU2NUY2XHU4ODY4XHU3OTNBXHUzMDBDXHU2NTc0XHU0RUZEXHU1RkVCXHU3MTY3XHUzMDBEXHVGRjBDXHU0RTBEXHU1MThEXHU1NDhDXHU1MTY4XHU1QzQwXHU1M0UwXHU1MkEwXHUzMDAyXHJcbiAqIEBwYXJhbSBkaXIgU25vd0x1bWEgXHU3NkVFXHU1RjU1XHUzMDAyXHJcbiAqIEBwYXJhbSB1aW4gXHU2NzNBXHU1NjY4XHU0RUJBIFFRIFx1NTNGN1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTU3MzBcdTU3NDBcdUZGMUJcdTRFMDBcdTRFMkFcdTkwRkRcdTZDQTFcdThCRkJcdTUyMzBcdTY1RjYgZm91bmQ9ZmFsc2VcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiByZWFkT25lQm90RW5kcG9pbnQoZGlyOiBzdHJpbmcsIHVpbjogc3RyaW5nKTogRGV0ZWN0ZWRFbmRwb2ludCB7XHJcbiAgY29uc3QgY2ZnRGlyID0gam9pbihTdHJpbmcoZGlyIHx8ICcnKS50cmltKCksICdjb25maWcnKVxyXG4gIGNvbnN0IGdsb2JhbCA9IHJlYWRKc29uU2FmZShqb2luKGNmZ0RpciwgJ29uZWJvdC5qc29uJykpXHJcbiAgY29uc3QgcGVyID0gcmVhZEpzb25TYWZlKGpvaW4oY2ZnRGlyLCBgb25lYm90XyR7U3RyaW5nKHVpbiB8fCAnJykudHJpbSgpfS5qc29uYCkpXHJcbiAgY29uc3Qgc25hcHNob3QgPSBzdHJpbmdBdChwZXIsICdtb2RlJykgPT09ICdzbmFwc2hvdCdcclxuICBjb25zdCBzb3VyY2VzID0gc25hcHNob3QgPyBbcGVyXSA6IFtnbG9iYWwsIHBlcl0uZmlsdGVyKChpdGVtKSA9PiBpdGVtICE9PSBudWxsKVxyXG4gIGxldCBodHRwOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiB8IG51bGwgPSBudWxsXHJcbiAgbGV0IHdzOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiB8IG51bGwgPSBudWxsXHJcbiAgZm9yIChjb25zdCBzb3VyY2Ugb2Ygc291cmNlcykge1xyXG4gICAgY29uc3QgbmV0d29ya3MgPSBvYmplY3RBdChzb3VyY2UsICduZXR3b3JrcycpXHJcbiAgICBjb25zdCBmb3VuZEh0dHAgPSBwaWNrU2VydmVyKG5ldHdvcmtzLmh0dHBTZXJ2ZXJzKVxyXG4gICAgY29uc3QgZm91bmRXcyA9IHBpY2tTZXJ2ZXIobmV0d29ya3Mud3NTZXJ2ZXJzKVxyXG4gICAgaWYgKGZvdW5kSHR0cCkgaHR0cCA9IGZvdW5kSHR0cFxyXG4gICAgaWYgKGZvdW5kV3MpIHdzID0gZm91bmRXc1xyXG4gIH1cclxuICBjb25zdCBodHRwU2VydmVyOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiB8IG51bGwgPSBodHRwXHJcbiAgY29uc3Qgd3NTZXJ2ZXI6IFJlY29yZDxzdHJpbmcsIHVua25vd24+IHwgbnVsbCA9IHdzXHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NzZEMVx1NTQyQ1x1NTcyOCAwLjAuMC4wIC8gOjogXHU2NUY2XHU2MzYyXHU2MjEwXHU2NzJDXHU2NzNBXHU1NkRFXHU3M0FGXHU1NzMwXHU1NzQwXHUzMDAyXHJcbiAgICogQHBhcmFtIHNlcnZlciBcdTkxNERcdTdGNkVcdTkxQ0NcdTc2ODRcdTY3MERcdTUyQTFcdTk4NzlcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTUzRUZcdTc1MjhcdTRFOEVcdThGREVcdTYzQTVcdTc2ODQgaG9zdFx1MzAwMlxyXG4gICAqL1xyXG4gIGNvbnN0IGhvc3RPZiA9IChzZXJ2ZXI6IFJlY29yZDxzdHJpbmcsIHVua25vd24+IHwgbnVsbCk6IHN0cmluZyA9PiB7XHJcbiAgICBjb25zdCBob3N0ID0gc3RyaW5nQXQoc2VydmVyLCAnaG9zdCcpXHJcbiAgICByZXR1cm4gIWhvc3QgfHwgaG9zdCA9PT0gJzAuMC4wLjAnIHx8IGhvc3QgPT09ICc6OicgPyAnMTI3LjAuMC4xJyA6IGhvc3RcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NTNENlx1NjcwRFx1NTJBMVx1OTg3OVx1OTFDQ1x1NzY4NFx1N0FFRlx1NTNFM1x1RkYwOFx1NTNFRlx1ODBGRFx1NjYyRlx1NjU3MFx1NUI1N1x1NjIxNlx1NUI1N1x1N0IyNlx1NEUzMlx1RkYwOVx1MzAwMlxyXG4gICAqIEBwYXJhbSBzZXJ2ZXIgXHU5MTREXHU3RjZFXHU5MUNDXHU3Njg0XHU2NzBEXHU1MkExXHU5ODc5XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU3QUVGXHU1M0UzXHU1QjU3XHU3QjI2XHU0RTMyXHVGRjFCXHU4QkZCXHU0RTBEXHU1MjMwXHU3RUQ5XHU3QTdBXHU0RTMyXHUzMDAyXHJcbiAgICovXHJcbiAgY29uc3QgcG9ydE9mID0gKHNlcnZlcjogUmVjb3JkPHN0cmluZywgdW5rbm93bj4gfCBudWxsKTogc3RyaW5nID0+IHtcclxuICAgIGlmICghc2VydmVyKSByZXR1cm4gJydcclxuICAgIGNvbnN0IHBvcnQgPSBzZXJ2ZXIucG9ydFxyXG4gICAgcmV0dXJuIHR5cGVvZiBwb3J0ID09PSAnbnVtYmVyJyA/IFN0cmluZyhwb3J0KSA6IHR5cGVvZiBwb3J0ID09PSAnc3RyaW5nJyA/IHBvcnQgOiAnJ1xyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU1M0Q2XHU2NzBEXHU1MkExXHU5ODc5XHU5MUNDXHU3Njg0IHBhdGhcdUZGMDgnLycgXHU3QjQ5XHU0RThFXHU2Q0ExXHU2NzA5XHVGRjA5XHUzMDAyXHJcbiAgICogQHBhcmFtIHNlcnZlciBcdTkxNERcdTdGNkVcdTkxQ0NcdTc2ODRcdTY3MERcdTUyQTFcdTk4NzlcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTRFRTUgLyBcdTVGMDBcdTU5MzRcdTc2ODRcdThERUZcdTVGODRcdTYyMTZcdTdBN0FcdTRFMzJcdTMwMDJcclxuICAgKi9cclxuICBjb25zdCBwYXRoT2YgPSAoc2VydmVyOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiB8IG51bGwpOiBzdHJpbmcgPT4ge1xyXG4gICAgY29uc3QgcGF0aCA9IHN0cmluZ0F0KHNlcnZlciwgJ3BhdGgnKVxyXG4gICAgcmV0dXJuIHBhdGggJiYgcGF0aCAhPT0gJy8nID8gKHBhdGguc3RhcnRzV2l0aCgnLycpID8gcGF0aCA6IGAvJHtwYXRofWApIDogJydcclxuICB9XHJcblxyXG4gIGNvbnN0IGh0dHBQb3J0ID0gcG9ydE9mKGh0dHBTZXJ2ZXIpXHJcbiAgY29uc3Qgd3NQb3J0ID0gcG9ydE9mKHdzU2VydmVyKVxyXG4gIGNvbnN0IGh0dHBUb2tlbiA9IHN0cmluZ0F0KGh0dHBTZXJ2ZXIsICdhY2Nlc3NUb2tlbicpXHJcbiAgY29uc3Qgd3NUb2tlbiA9IHN0cmluZ0F0KHdzU2VydmVyLCAnYWNjZXNzVG9rZW4nKVxyXG4gIHJlZ2lzdGVyU2VjcmV0KGh0dHBUb2tlbilcclxuICByZWdpc3RlclNlY3JldCh3c1Rva2VuKVxyXG4gIHJldHVybiB7XHJcbiAgICBodHRwVXJsOiBodHRwUG9ydCA/IGBodHRwOi8vJHtob3N0T2YoaHR0cFNlcnZlcil9OiR7aHR0cFBvcnR9JHtwYXRoT2YoaHR0cFNlcnZlcil9YCA6ICcnLFxyXG4gICAgd3NVcmw6IHdzUG9ydCA/IGB3czovLyR7aG9zdE9mKHdzU2VydmVyKX06JHt3c1BvcnR9JHtwYXRoT2Yod3NTZXJ2ZXIpfWAgOiAnJyxcclxuICAgIGh0dHBUb2tlbixcclxuICAgIHdzVG9rZW4sXHJcbiAgICBmb3VuZDogQm9vbGVhbihodHRwUG9ydCB8fCB3c1BvcnQpLFxyXG4gIH1cclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NEVDRVx1NTczMFx1NTc0MFx1OTFDQ1x1NjJDNiBob3N0IC8gcG9ydFx1RkYwOFx1NjNBMlx1N0FFRlx1NTNFM1x1NzUyOFx1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gdXJsIGh0dHAocykvd3MocykgXHU1NzMwXHU1NzQwXHUzMDAyXHJcbiAqIEByZXR1cm5zIGhvc3QgXHU0RTBFIHBvcnRcdUZGMUJcdTg5RTNcdTY3OTBcdTRFMERcdTUxRkFcdTY3NjVcdTdFRDkgbnVsbFx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIGVuZHBvaW50SG9zdFBvcnQodXJsOiBzdHJpbmcpOiB7IGhvc3Q6IHN0cmluZzsgcG9ydDogbnVtYmVyIH0gfCBudWxsIHtcclxuICB0cnkge1xyXG4gICAgY29uc3QgcGFyc2VkID0gbmV3IFVSTChTdHJpbmcodXJsIHx8ICcnKSlcclxuICAgIGNvbnN0IHBvcnQgPSBOdW1iZXIocGFyc2VkLnBvcnQgfHwgKHBhcnNlZC5wcm90b2NvbCA9PT0gJ2h0dHBzOicgfHwgcGFyc2VkLnByb3RvY29sID09PSAnd3NzOicgPyA0NDMgOiA4MCkpXHJcbiAgICByZXR1cm4gcGFyc2VkLmhvc3RuYW1lICYmIHBvcnQgPyB7IGhvc3Q6IHBhcnNlZC5ob3N0bmFtZSwgcG9ydCB9IDogbnVsbFxyXG4gIH0gY2F0Y2gge1xyXG4gICAgcmV0dXJuIG51bGxcclxuICB9XHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdThGRDlcdTRFMkFcdTdBRUZcdTUzRTNcdTczQjBcdTU3MjhcdTgwRkRcdTRFMERcdTgwRkRcdThGREVcdTRFMEFcdUZGMDhcdTgwRkRcdThGREUgPSBcdTY3MDlcdTdBMEJcdTVFOEZcdTU3MjhcdTc2RDFcdTU0MkNcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIHRhcmdldCBob3N0IFx1NEUwRSBwb3J0XHUzMDAyXHJcbiAqIEBwYXJhbSBvcHRpb25zLnRpbWVvdXRNcyBcdThGREVcdTYzQTVcdThEODVcdTY1RjZcdTMwMDJcclxuICogQHJldHVybnMgXHU2NjJGXHU1NDI2XHU4RkRFXHU1Rjk3XHU0RTBBXHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gcG9ydE9wZW4oXHJcbiAgdGFyZ2V0OiB7IGhvc3Q6IHN0cmluZzsgcG9ydDogbnVtYmVyIH0sXHJcbiAgb3B0aW9uczogeyB0aW1lb3V0TXM/OiBudW1iZXIgfSA9IHt9LFxyXG4pOiBQcm9taXNlPGJvb2xlYW4+IHtcclxuICBjb25zdCB0aW1lb3V0TXMgPSBvcHRpb25zLnRpbWVvdXRNcyA/PyA4MDBcclxuICByZXR1cm4gbmV3IFByb21pc2U8Ym9vbGVhbj4oKHJlc29sdmUpID0+IHtcclxuICAgIGxldCBzZXR0bGVkID0gZmFsc2VcclxuICAgIGNvbnN0IHNvY2tldCA9IG5ldC5jb25uZWN0KHsgaG9zdDogdGFyZ2V0Lmhvc3QsIHBvcnQ6IHRhcmdldC5wb3J0IH0pXHJcbiAgICAvKipcclxuICAgICAqIFx1NjUzNlx1NUMzRVx1RkYxQVx1NEZERFx1OEJDMVx1NTNFQSByZXNvbHZlIFx1NEUwMFx1NkIyMVx1RkYwQ1x1NUU3Nlx1OTUwMFx1NkJDMVx1NjNBMlx1NkQ0Qlx1NzUyOFx1NzY4NFx1OEZERVx1NjNBNVx1MzAwMlxyXG4gICAgICogQHBhcmFtIHZhbHVlIFx1N0VEM1x1Njc5Q1x1MzAwMlxyXG4gICAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICAgKi9cclxuICAgIGNvbnN0IGZpbmlzaCA9ICh2YWx1ZTogYm9vbGVhbik6IHZvaWQgPT4ge1xyXG4gICAgICBpZiAoc2V0dGxlZCkgcmV0dXJuXHJcbiAgICAgIHNldHRsZWQgPSB0cnVlXHJcbiAgICAgIHNvY2tldC5kZXN0cm95KClcclxuICAgICAgcmVzb2x2ZSh2YWx1ZSlcclxuICAgIH1cclxuICAgIHNvY2tldC5zZXRUaW1lb3V0KHRpbWVvdXRNcywgKCkgPT4gZmluaXNoKGZhbHNlKSlcclxuICAgIHNvY2tldC5vbmNlKCdjb25uZWN0JywgKCkgPT4gZmluaXNoKHRydWUpKVxyXG4gICAgc29ja2V0Lm9uY2UoJ2Vycm9yJywgKCkgPT4gZmluaXNoKGZhbHNlKSlcclxuICB9KVxyXG59XHJcblxyXG4vKipcclxuICogXHU3RjUxXHU1MTczXHU2NjJGXHU0RTBEXHU2NjJGXHU3NzFGXHU3Njg0XHU2RDNCXHU3NzQwXHVGRjA4XHU0RTBEXHU1M0VBXHU3NzBCXHU3QUVGXHU1M0UzXHVGRjBDXHU4MDBDXHU2NjJGXHU3NzFGXHU4MEZEXHU1NkRFXHU0RTAwXHU2QjIxIE9uZUJvdCBcdThCRjdcdTZDNDJcdUZGMDlcdTMwMDJcclxuICogXHU3NTI4XHU2NzY1XHU1MjI0XHU2NUFEXHUzMDBDXHU1REYyXHU3RUNGXHU2NzA5XHU0RTAwXHU0RTJBIFNub3dMdW1hIFx1NTcyOFx1OEREMVx1RkYwQ1x1NzZGNFx1NjNBNVx1NTkwRFx1NzUyOFx1MzAwRFx1MzAwMlxyXG4gKiBAcGFyYW0gZW5kcG9pbnQgXHU3RjUxXHU1MTczXHU1NzMwXHU1NzQwXHUzMDAyXHJcbiAqIEBwYXJhbSBvcHRpb25zLnRpbWVvdXRNcyBcdThEODVcdTY1RjZcdTMwMDJcclxuICogQHJldHVybnMgXHU2NjJGXHU1NDI2XHU1M0VGXHU3NTI4XHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgYXN5bmMgZnVuY3Rpb24gZ2F0ZXdheUhlYWx0aHkoZW5kcG9pbnQ6IE9uZUJvdEVuZHBvaW50LCBvcHRpb25zOiB7IHRpbWVvdXRNcz86IG51bWJlciB9ID0ge30pOiBQcm9taXNlPGJvb2xlYW4+IHtcclxuICBpZiAoIWVuZHBvaW50Lmh0dHBVcmwpIHJldHVybiBmYWxzZVxyXG4gIHRyeSB7XHJcbiAgICBjb25zdCBoZWFkZXJzOiBSZWNvcmQ8c3RyaW5nLCBzdHJpbmc+ID0geyAnY29udGVudC10eXBlJzogJ2FwcGxpY2F0aW9uL2pzb24nIH1cclxuICAgIGlmIChlbmRwb2ludC5odHRwVG9rZW4pIGhlYWRlcnMuYXV0aG9yaXphdGlvbiA9IGBCZWFyZXIgJHtlbmRwb2ludC5odHRwVG9rZW59YFxyXG4gICAgY29uc3QgcmVzcG9uc2UgPSBhd2FpdCBmZXRjaChgJHtlbmRwb2ludC5odHRwVXJsLnJlcGxhY2UoL1xcLyskLywgJycpfS9nZXRfbG9naW5faW5mb2AsIHtcclxuICAgICAgbWV0aG9kOiAnUE9TVCcsXHJcbiAgICAgIGhlYWRlcnMsXHJcbiAgICAgIGJvZHk6ICd7fScsXHJcbiAgICAgIHNpZ25hbDogQWJvcnRTaWduYWwudGltZW91dChvcHRpb25zLnRpbWVvdXRNcyA/PyAxNTAwKSxcclxuICAgIH0pXHJcbiAgICBjb25zdCBqc29uID0gKGF3YWl0IHJlc3BvbnNlLmpzb24oKS5jYXRjaCgoKSA9PiBudWxsKSkgYXMgeyBzdGF0dXM/OiBzdHJpbmc7IHJldGNvZGU/OiBudW1iZXIgfSB8IG51bGxcclxuICAgIHJldHVybiBCb29sZWFuKGpzb24gJiYgKGpzb24uc3RhdHVzID09PSAnb2snIHx8IGpzb24ucmV0Y29kZSA9PT0gMCkpXHJcbiAgfSBjYXRjaCB7XHJcbiAgICByZXR1cm4gZmFsc2VcclxuICB9XHJcbn1cclxuIiwgIi8vIEx1bWEgXHUwMEI3IFNub3dMdW1hIFx1OEZEQlx1N0EwQlx1N0JBMVx1NzQwNiArIFx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1NjNBNVx1NTE2NVx1MzAwMlxyXG4vL1xyXG4vLyBcdTI2QTAgU25vd0x1bWEgXHU3Njg0IEVVTEEgXHU3QjJDIDUuNCBcdTY3NjFcdUZGMUFcdTYyOEFcdTVCODNcdTMwMENcdTVFNzZcdTUxNjVcdTdCMkNcdTRFMDlcdTY1QjlcdTVCODlcdTg4QzVcdTUzMDVcdTYyMTZcdTkwMUFcdThGQzdcdTgxRUFcdTUyQThcdTUzMTZcdTgxMUFcdTY3MkNcdTkwRThcdTdGNzJcdTMwMERcdTk3MDBcdTg5ODFcdTRGNUNcdTgwMDVcdTRFNjZcdTk3NjJcdTYzODhcdTY3NDNcdTMwMDJcclxuLy8gICBcdTYyNDBcdTRFRTVcdThGRDlcdTkxQ0NcdTRFMERcdTRFMEJcdThGN0RcdTMwMDFcdTRFMERcdTg5RTNcdTUzOEJcdTMwMDFcdTRFMERcdTY2RkZcdTRFM0JcdTRFQkFcdTU0MENcdTYxMEZcdTUzNEZcdThCQUVcdTIwMTRcdTIwMTRcdTUzRUFcdTdCQTFcdTc0MDZcdTRFM0JcdTRFQkFcdTgxRUFcdTVERjFcdTg4QzVcdTU5N0RcdTMwMDFcdTVFNzZcdTU3MjhcdTVCODNcdTgxRUFcdTVERjFcdTc2ODRcdTc1NENcdTk3NjJcdTkxQ0NcdTU0MENcdTYxMEZcdThGQzdcdTUzNEZcdThCQUVcdTc2ODRcdTkwQTNcdTRFRkRcdTUyNkZcdTY3MkNcdTMwMDJcclxuLy8gXHUyNkEwIFx1NkMzOFx1OEZEQ1x1NEUwRFx1NUYwMCBob29rQXV0b0xvYWRcdUZGMUFcdTUzRUFcdTdFRDlcdTMwMENcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTYyNDBcdTU3MjhcdTc2ODRcdTkwQTNcdTRFMkEgUVEgXHU4RkRCXHU3QTBCXHUzMDBEXHU2MjRCXHU1MkE4XHU2M0E1XHU1MTY1XHVGRjBDXHU0RTNCXHU0RUJBXHU3Njg0XHU0RTNCXHU1M0Y3XHU3OEIwXHU5MEZEXHU0RTBEXHU3OEIwXHUzMDAyXHJcbi8vICAgXHU4QkE0XHU0RTBEXHU1MUZBXHU4RkRCXHU3QTBCXHU3NjdCXHU1RjU1XHU3Njg0XHU2NjJGXHU1NEVBXHU0RTJBXHU1M0Y3XHU2NUY2XHU1QjgxXHU1M0VGXHU0RTBEXHU2M0E1XHU1MTY1XHVGRjFBXHU5MDAwXHU1MUZBXHU3NjdCXHU1RjU1XHU3Njg0IFFRIFx1OEZEQlx1N0EwQlx1OEJBNFx1NEUwRFx1NTFGQVx1NTNGN1x1RkYwQ1x1NjNBNVx1OEZEQlx1NTNCQlx1NTNFQVx1NEYxQVx1NUY5N1x1NTIzMFx1NEUwMFx1NEUyQVx1OEZERVx1NEUwRFx1NEUwQVx1NzY4NCBob29rXHUzMDAyXHJcblxyXG5pbXBvcnQgeyBleGVjRmlsZSwgc3Bhd24gfSBmcm9tICdub2RlOmNoaWxkX3Byb2Nlc3MnXHJcbmltcG9ydCB0eXBlIHsgQ2hpbGRQcm9jZXNzIH0gZnJvbSAnbm9kZTpjaGlsZF9wcm9jZXNzJ1xyXG5pbXBvcnQgeyByYW5kb21CeXRlcyB9IGZyb20gJ25vZGU6Y3J5cHRvJ1xyXG5pbXBvcnQgeyBleGlzdHNTeW5jLCB1bmxpbmtTeW5jIH0gZnJvbSAnbm9kZTpmcydcclxuaW1wb3J0IHsgam9pbiB9IGZyb20gJ25vZGU6cGF0aCdcclxuXHJcbmltcG9ydCB0eXBlIHsgTG9nU2luayB9IGZyb20gJy4uLy4uL2NvcmUvbG9nZ2VyLmpzJ1xyXG5pbXBvcnQgdHlwZSB7IE9uZUJvdEVuZHBvaW50IH0gZnJvbSAnLi4vdHlwZXMuanMnXHJcbmltcG9ydCB7IGRldGVjdEluc3RhbGwsIGVuZHBvaW50SG9zdFBvcnQsIGdhdGV3YXlIZWFsdGh5LCBwb3J0T3BlbiB9IGZyb20gJy4vZGV0ZWN0LmpzJ1xyXG5pbXBvcnQgeyBjcmVhdGVTbm93THVtYVdlYlVpLCBTbm93THVtYVdlYlVpRXJyb3IgfSBmcm9tICcuL3dlYnVpLmpzJ1xyXG5pbXBvcnQgdHlwZSB7IFNub3dMdW1hUHJvY2VzcywgU25vd0x1bWFXZWJVaSB9IGZyb20gJy4vd2VidWkuanMnXHJcblxyXG4vKiogXHU1NDJGXHU1MkE4IC8gXHU2M0E1XHU1MTY1XHU3Njg0XHU3RUQzXHU2NzlDXHVGRjFBXHU3RUQ5XHU5NzYyXHU2NzdGXHU3Njg0XHU0RTAwXHU1M0U1XHU4QkREXHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgU25vd0x1bWFSZXN1bHQge1xyXG4gIC8qKiBcdTUyQThcdTRGNUNcdTY2MkZcdTU0MjZcdTYyMTBcdTUyOUZcdTMwMDIgKi9cclxuICBvazogYm9vbGVhblxyXG4gIC8qKiBcdTk3NjJcdTU0MTFcdTRFM0JcdTRFQkFcdTc2ODRcdThCRjRcdTY2MEVcdTMwMDIgKi9cclxuICBtZXNzYWdlOiBzdHJpbmdcclxufVxyXG5cclxuLyoqIFx1NEUwMFx1NkIyMVx1MzAwQ1x1NjNBNVx1NTE2NVx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1MzAwRFx1NzY4NFx1N0VEM1x1OEJCQVx1RkYwOFx1OTc2Mlx1Njc3Rlx1NUM1NVx1NzkzQVx1NjVGNlx1OTVGNFx1N0VCRlx1NzUyOFx1RkYwOVx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIEF0dGFjaFJlc3VsdCBleHRlbmRzIFNub3dMdW1hUmVzdWx0IHtcclxuICAvKiogXHU2QkVCXHU3OUQyXHU2NUY2XHU5NUY0XHU2MjMzXHUzMDAyICovXHJcbiAgYXQ6IG51bWJlclxyXG59XHJcblxyXG4vKiogXHU2MzExXHU5MDA5XHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU4RkRCXHU3QTBCXHU3Njg0XHU3RUQzXHU4QkJBXHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgQm90UHJvY2Vzc1BpY2sge1xyXG4gIC8qKiBcdTkwMDlcdTRFMkRcdTc2ODRcdThGREJcdTdBMEJcdUZGMUJudWxsID0gXHU2Q0ExXHU2Q0Q1XHU1Qjg5XHU1MTY4XHU1NzMwXHU5MDA5XHUzMDAyICovXHJcbiAgcHJvYzogU25vd0x1bWFQcm9jZXNzIHwgbnVsbFxyXG4gIC8qKiBcdTZDQTFcdTkwMDlcdTRFMkRcdTY1RjZcdTc2ODRcdTUzOUZcdTU2RTBcdUZGMDhcdTdFRDlcdTRFM0JcdTRFQkFcdTc3MEJcdUZGMDlcdTMwMDIgKi9cclxuICByZWFzb246IHN0cmluZ1xyXG59XHJcblxyXG4vKiogXHU3QkExXHU3NDA2IFNub3dMdW1hIFx1OTcwMFx1ODk4MVx1NzY4NFx1NTkxNlx1OTBFOFx1OEY5M1x1NTE2NVx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIFNub3dMdW1hTWFuYWdlck9wdGlvbnMge1xyXG4gIC8qKiBcdTRFM0JcdTRFQkFcdTU4NkJcdTc2ODQgU25vd0x1bWEgXHU3NkVFXHU1RjU1XHVGRjA4XHU3M0IwXHU1M0Q2XHVGRjFBXHU5NzYyXHU2NzdGXHU2NTM5XHU5MTREXHU3RjZFXHU1NDBFXHU0RTBEXHU3NTI4XHU5MUNEXHU1RUZBXHU3QkExXHU3NDA2XHU1NjY4XHVGRjA5XHUzMDAyICovXHJcbiAgZGlyOiAoKSA9PiBzdHJpbmdcclxuICAvKiogXHU2M0E3XHU1MjM2XHU1M0YwXHU3QUVGXHU1M0UzXHUzMDAyICovXHJcbiAgcG9ydDogKCkgPT4gbnVtYmVyXHJcbiAgLyoqIFx1NjNBN1x1NTIzNlx1NTNGMFx1NUJDNlx1NzgwMVx1MzAwMiAqL1xyXG4gIHBhc3N3b3JkOiAoKSA9PiBzdHJpbmdcclxuICAvKiogXHU0RkREXHU1QjU4XHVGRjA4XHU2MjE2XHU2NTM5XHU2Mzg5XHVGRjA5XHU2M0E3XHU1MjM2XHU1M0YwXHU1QkM2XHU3ODAxXHVGRjFCYXV0bz10cnVlIFx1ODg2OFx1NzkzQVx1NjYyRlx1NjNEMlx1NEVGNlx1ODFFQVx1NTJBOFx1NzUxRlx1NjIxMFx1NzY4NFx1MzAwMiAqL1xyXG4gIHNhdmVQYXNzd29yZDogKHB3OiBzdHJpbmcsIGF1dG86IGJvb2xlYW4pID0+IHZvaWRcclxuICAvKiogXHU2NzNBXHU1NjY4XHU0RUJBIFFRIFx1NTNGN1x1RkYwOFx1NTNFQVx1N0VEOVx1NUI4M1x1NjNBNVx1NTE2NVx1RkYwOVx1MzAwMiAqL1xyXG4gIGJvdFFROiAoKSA9PiBzdHJpbmdcclxuICAvKiogXHU1RjUzXHU1MjREXHU3NTFGXHU2NTQ4XHU3Njg0IE9uZUJvdCBcdTU3MzBcdTU3NDBcdUZGMDhcdTUyMjRcdTY1QURcdTMwMENcdTVERjJcdTdFQ0ZcdTY3MDlcdTVCOUVcdTRGOEJcdTU3MjhcdThERDFcdTMwMERcdTc1MjhcdUZGMDlcdTMwMDIgKi9cclxuICBlbmRwb2ludDogKCkgPT4gT25lQm90RW5kcG9pbnRcclxuICAvKiogXHU2NUU1XHU1RkQ3XHU1MUZBXHU1M0UzXHVGRjA4c25vd2x1bWEgXHU1MzNBXHU1N0RGXHVGRjA5XHUzMDAyICovXHJcbiAgbG9nOiBMb2dTaW5rXHJcbn1cclxuXHJcbi8qKiBcdTVCRjlcdTU5MTZcdTY2QjRcdTk3MzJcdTc2ODRcdTdCQTFcdTc0MDZcdTU2NjhcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBTbm93THVtYU1hbmFnZXIge1xyXG4gIC8qKiBcdTczQjBcdTU3MjhcdTY3MDlcdTZDQTFcdTY3MDlcdTU3MjhcdThGRDBcdTg4NENcdUZGMDhcdTYzQTdcdTUyMzZcdTUzRjBcdTgwRkRcdTU2REVcdThCRERcdUZGMENcdTYyMTZcdTdBRUZcdTUzRTNcdTU3MjhcdTc2RDFcdTU0MkNcdUZGMENcdTYyMTZcdTYzRDJcdTRFRjZcdTU0MkZcdTUyQThcdTc2ODRcdThGREJcdTdBMEJcdThGRDhcdTZEM0JcdTc3NDBcdUZGMDlcdTMwMDIgKi9cclxuICBydW5uaW5nKCk6IFByb21pc2U8Ym9vbGVhbj5cclxuICAvKiogXHU1NDJGXHU1MkE4XHU4QkY3XHU2QzQyXHU4RkQ4XHU2Q0ExXHU3RUQzXHU2NzVGXHVGRjA4XHU5NzYyXHU2NzdGXHU2MjhBXHU2MzA5XHU5NEFFXHU2NjNFXHU3OTNBXHU2MjEwXHUzMDBDXHU2QjYzXHU1NzI4XHU1NDJGXHU1MkE4XHUzMDBEXHVGRjA5XHUzMDAyICovXHJcbiAgaXNTdGFydGluZygpOiBib29sZWFuXHJcbiAgLyoqIFx1NTQyRlx1NTJBOFx1RkYwOFx1OEZERVx1NzBCOVx1NEU1Rlx1NTNFQVx1NEYxQSBzcGF3biBcdTRFMDBcdTZCMjFcdUZGMDlcdTMwMDIgKi9cclxuICBzdGFydCgpOiBQcm9taXNlPFNub3dMdW1hUmVzdWx0PlxyXG4gIC8qKiBcdThCRkIgUVEgXHU4RkRCXHU3QTBCXHU1MjE3XHU4ODY4XHVGRjA4XHU5NzYyXHU2NzdGXHUzMDBDXHU3NzBCXHU3NzBCXHU2NzA5XHU1NEVBXHU0RTlCIFFRIFx1OEZEQlx1N0EwQlx1MzAwRFx1RkYwOVx1MzAwMiAqL1xyXG4gIHByb2Nlc3NlcygpOiBQcm9taXNlPFNub3dMdW1hUHJvY2Vzc1tdPlxyXG4gIC8qKlxyXG4gICAqIFx1OEJBOSBTbm93THVtYSBcdTkxQ0RcdTY1QjBcdTYzQTJcdTZENEJcdTY3RDBcdTRFMkFcdThGREJcdTdBMEJcdTc2N0JcdTVGNTVcdTc2ODRcdThEMjZcdTUzRjdcdUZGMDhcdTVGM0FcdTUyMzZcdTRGNUNcdTVFOUZcdTVCODNcdTc2ODRcdThEMjZcdTUzRjdcdTdGMTNcdTVCNThcdUZGMDlcdTMwMDJcclxuICAgKiBAcGFyYW0gcGlkIFx1OEZEQlx1N0EwQlx1NTNGN1x1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjcwMFx1NjVCMFx1OEZEQlx1N0EwQlx1NEZFMVx1NjA2Rlx1RkYxQlx1NjNBN1x1NTIzNlx1NTNGMFx1NkNBMVx1N0VEOVx1NTZERVx1Njc2NVx1NjVGNlx1NjYyRiBudWxsXHUzMDAyXHJcbiAgICovXHJcbiAgcmVmcmVzaFByb2Nlc3MocGlkOiBudW1iZXIpOiBQcm9taXNlPFNub3dMdW1hUHJvY2VzcyB8IG51bGw+XHJcbiAgLyoqIFx1NTNFQVx1N0VEOVx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1NjNBNVx1NTE2NVx1RkYxQlx1NTIyQlx1NzY4NFx1NTNGN1x1NEUwRFx1NzhCMFx1MzAwMlx1NEYyMCBwaWQgXHU2NUY2XHU1M0VBXHU2M0E1XHU1MTY1XHU4RkQ5XHU0RTAwXHU0RTJBXHU4RkRCXHU3QTBCXHVGRjA4XHU1NDExXHU1QkZDXHU5MDEwXHU4ODRDXHU2M0E1XHU1MTY1XHU3NTI4XHVGRjA5XHUzMDAyICovXHJcbiAgYXR0YWNoQm90KHBpZD86IG51bWJlcik6IFByb21pc2U8QXR0YWNoUmVzdWx0PlxyXG4gIC8qKiBcdTY0QTRcdTk1MDBcdTY3MDBcdThGRDFcdTRFMDBcdTZCMjFcdUZGMDhcdTYyMTZcdTYzMDdcdTVCOUEgcGlkXHVGRjA5XHU3Njg0XHU2M0E1XHU1MTY1XHUzMDAyICovXHJcbiAgdW5sb2FkTGFzdChwaWQ/OiBudW1iZXIpOiBQcm9taXNlPFNub3dMdW1hUmVzdWx0PlxyXG4gIC8qKlxyXG4gICAqIFx1NTQwRVx1NTNGMFx1NUJGOVx1OEQyNlx1RkYwOFx1NzUzMSAvc3RhdHVzIFx1OEY2RVx1OEJFMlx1OUE3MVx1NTJBOFx1RkYwOVx1RkYxQVx1OEJBOVx1MzAwQ1FRIFx1NURGMlx1NjNBNVx1NTE2NVx1MzAwRFx1OERERlx1NEUwQVx1NzcxRlx1NUI5RVx1NzJCNlx1NjAwMVx1MzAwMlxyXG4gICAqIFNub3dMdW1hIFx1NkNBMVx1NTcyOFx1OEREMVx1NjVGNlx1NkNFOFx1NTE2NVx1OTY4Rlx1NEU0Qlx1NkQ4OFx1NTkzMVx1RkYwQ1x1NEY1Q1x1NUU5Rlx1NjVFN1x1N0VEM1x1OEJCQVx1RkYxQlx1NTcyOFx1OEREMVx1NEUxNFx1NjI0Qlx1OTFDQ1x1NjcwOVx1NjcwOVx1NjU0OFx1NzY3Qlx1NUY1NSB0b2tlbiBcdTY1RjZcdTY4MzhcdTVCRjlcdThGREJcdTdBMEJcdTUyMTdcdTg4NjhcdUZGMUFcclxuICAgKiBcdTUzRUFcdTYyOEFcdTMwMENcdThEMjZcdTUzRjdcdTc4NkVcdThCQTRcdTY2MkZcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTMwMERcdTc2ODRcdThGREJcdTdBMEJcdTdCOTdcdTRGNUNcdTVERjJcdTYzQTVcdTUxNjVcdUZGMUJcdThCQTRcdTUxRkFcdTY3NjVcdTRFMERcdTY2MkZcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTc2ODRcdTdBQ0JcdTUyM0JcdTY0QTRcdTk1MDBcdTZDRThcdTUxNjVcdUZGMUJcclxuICAgKiBcdThCQTRcdTRFMERcdTUxRkFcdTUzRjdcdTc2ODRcdTdFRERcdTRFMERcdTUzNDdcdTdFQTdcdTYyMTBcdTVERjJcdTYzQTVcdTUxNjVcdTMwMDJcclxuICAgKiBcdTdFRERcdTRFMERcdTg5RTZcdTUzRDFcdTc2N0JcdTVGNTVcdUZGMUFcdTZDQTEgdG9rZW4gXHU2NUY2XHU1M0VBXHU2MzA5XHU4RkQwXHU4ODRDXHU3MkI2XHU2MDAxXHU1QkY5XHU4RDI2XHUzMDAyXHJcbiAgICogQHBhcmFtIHJ1bm5pbmcgXHU1RjUzXHU1MjREXHU2M0EyXHU2RDRCXHU1MjMwXHU3Njg0IFNub3dMdW1hIFx1OEZEMFx1ODg0Q1x1NzJCNlx1NjAwMVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAqL1xyXG4gIHJlY29uY2lsZUF0dGFjaChydW5uaW5nOiBib29sZWFuKTogUHJvbWlzZTx2b2lkPlxyXG4gIC8qKiBcdThGREVcdTRFMEFcdTRFNEJcdTU0MEVcdTY4MzhcdTVCRjlcdTc2N0JcdTVGNTVcdTc2ODRcdTUzRjdcdUZGMUFcdTRFMERcdTY2MkZcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTVDMzFcdTY0QTRcdTk1MDBcdTkwQTNcdTZCMjFcdTYzQTVcdTUxNjVcdTMwMDIgKi9cclxuICBjb25maXJtTG9naW4odWluOiBzdHJpbmcpOiBQcm9taXNlPGJvb2xlYW4+XHJcbiAgLyoqIFx1NjcwMFx1OEZEMVx1NEUwMFx1NkIyMVx1NURGMlx1NzdFNVx1NzY4NFx1NjNBN1x1NTIzNlx1NTNGMFx1NzY3Qlx1NUY1NVx1N0VEM1x1OEJCQVx1RkYwOFx1NTNFQVx1OEJGQlx1N0YxM1x1NUI1OFx1RkYwQ1x1NEUwRFx1NEYxQVx1ODlFNlx1NTNEMVx1NzY3Qlx1NUY1NVx1RkYwOVx1MzAwMiAqL1xyXG4gIGxvZ2luU3RhdGUoKTogeyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nOyBjb2RlOiBzdHJpbmcgfVxyXG4gIC8qKiBcdTczQjBcdTU3MjhcdTVCNThcdTc2ODRcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQzZcdTc4MDFcdUZGMDhcdTk3NjJcdTY3N0ZcdTMwMENcdTY2M0VcdTc5M0FcdTVCQzZcdTc4MDFcdTMwMERcdTc1MjhcdUZGMENcdTUzRUFcdTU3MjhcdTY3MkNcdTY3M0FcdTk3NjJcdTY3N0ZcdTkxQ0NcdTc3MEJcdTVGOTdcdTUyMzBcdUZGMDlcdTMwMDIgKi9cclxuICBwYXNzd29yZCgpOiBzdHJpbmdcclxuICAvKiogXHU5MUNEXHU3RjZFXHU2M0E3XHU1MjM2XHU1M0YwXHU1QkM2XHU3ODAxXHVGRjFBXHU1MDVDXHU2Mzg5IFNub3dMdW1hIFx1MjE5MiBcdTUyMjBcdTY1RTdcdTUxRURcdTYzNkUgXHUyMTkyIFx1NzUyOFx1NjVCMFx1NUJDNlx1NzgwMVx1OTFDRFx1NTQyRlx1MzAwMiAqL1xyXG4gIHJlc2V0UGFzc3dvcmQoKTogUHJvbWlzZTxTbm93THVtYVJlc3VsdD5cclxuICAvKipcclxuICAgKiBcdTgxRUFcdTYxMDhcdTMwMENcdTYzRDJcdTRFRjZcdTkxNERcdTdGNkVcdTkxQ0NcdTZDQTFcdTY3MDlcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQzZcdTc4MDFcdTMwMDFcdTRGNDYgU25vd0x1bWEgXHU4RkQ4XHU3NTU5XHU3NzQwXHU2NUU3XHU1MUVEXHU2MzZFXHUzMDBEXHVGRjFBXHJcbiAgICogXHU2NUU3XHU1QkM2XHU3ODAxXHU1REYyXHU2NUUwXHU0RUNFXHU1Rjk3XHU3N0U1XHVGRjBDXHU1M0VBXHU4MEZEXHU1MjIwXHU2Mzg5XHU2NUU3XHU1MUVEXHU2MzZFXHU1RTc2XHU3NTFGXHU2MjEwXHU2NUIwXHU1QkM2XHU3ODAxXHVGRjA4XHU2QjYzXHU1NzI4XHU4RkQwXHU4ODRDXHU2NUY2XHU0RjFBXHU1MTQ4XHU1MDVDXHU2Mzg5XHU1QjgzXHVGRjA5XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NjJGXHU1NDI2XHU1MDVBXHU0RTg2XHU4MUVBXHU2MTA4XHVGRjA4dHJ1ZSBcdTg4NjhcdTc5M0FcdTY1RTdcdTUxRURcdTYzNkVcdTVERjJcdTUyMjBcdTMwMDFcdTY1QjBcdTVCQzZcdTc4MDFcdTVERjJcdTRGRERcdTVCNThcdUZGMENcdTkxQ0RcdTU0MkYgU25vd0x1bWEgXHU1NDBFXHU3NTFGXHU2NTQ4XHVGRjA5XHUzMDAyXHJcbiAgICovXHJcbiAgaGVhbE1pc3NpbmdQYXNzd29yZCgpOiBQcm9taXNlPGJvb2xlYW4+XHJcbiAgLyoqIFx1NkUwNVx1N0E3QVx1NjcyQ1x1NkIyMVx1NEYxQVx1OEJERFx1NzY4NFx1N0YxM1x1NUI1OFx1RkYwOFx1NjNBNVx1NTE2NVx1N0VEM1x1OEJCQSAvIFx1NjYzNVx1NzlGMCAvIFx1NjNBN1x1NTIzNlx1NTNGMCB0b2tlblx1RkYwOVx1RkYwQ1x1NEUwRFx1NTJBOFx1NkI2M1x1NTcyOFx1OEZEMFx1ODg0Q1x1NzY4NFx1OEZEQlx1N0EwQlx1MzAwMiAqL1xyXG4gIHJlc2V0KCk6IHZvaWRcclxuICAvKiogXHU2M0QyXHU0RUY2XHU1Mzc4XHU4RjdEXHU2NUY2XHU4QzAzXHU3NTI4XHVGRjFBXHU1M0VBXHU1MTczXHU2Mzg5XHU4MUVBXHU1REYxXHU1NDJGXHU1MkE4XHU3Njg0XHU5MEEzXHU0RTJBXHU4RkRCXHU3QTBCXHUzMDAyICovXHJcbiAgZGlzcG9zZSgpOiB2b2lkXHJcbiAgLyoqIFx1NjNEMlx1NEVGNlx1NTQyRlx1NTJBOFx1NzY4NFx1OTBBM1x1NEUyQSBTbm93THVtYSBcdThGREJcdTdBMEJcdUZGMDhcdTk3NjJcdTY3N0ZcdTYzNkVcdTZCNjRcdTUxQjNcdTVCOUFcdTg5ODFcdTRFMERcdTg5ODFcdTY2M0VcdTc5M0FcdTMwMENcdTUwNUNcdTZCNjJcdTMwMERcdUZGMDlcdTMwMDIgKi9cclxuICByZWFkb25seSBvd25zUHJvY2VzczogYm9vbGVhblxyXG4gIC8qKiBcdTY3MDBcdThGRDFcdTRFMDBcdTZCMjFcdTYzQTVcdTUxNjVcdTc2ODRcdTdFRDNcdThCQkFcdTMwMDIgKi9cclxuICByZWFkb25seSBsYXN0QXR0YWNoOiBBdHRhY2hSZXN1bHRcclxuICAvKiogXHU2NzAwXHU4RkQxXHU0RTAwXHU2QjIxXHU0RUNFXHU4RkRCXHU3QTBCXHU1MjE3XHU4ODY4XHU5MUNDXHU4QkE0XHU1MjMwXHU3Njg0XHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU2NjM1XHU3OUYwXHVGRjA4XHU4RkQ4XHU2Q0ExXHU4QkE0XHU1MjMwXHU1QzMxXHU2NjJGXHU3QTdBXHU0RTMyXHVGRjA5XHUzMDAyICovXHJcbiAgcmVhZG9ubHkgYm90Tmlja25hbWU6IHN0cmluZ1xyXG4gIC8qKiBcdTYzQTdcdTUyMzZcdTUzRjBcdTU3MzBcdTU3NDBcdUZGMDhcdTk3NjJcdTY3N0ZcdTMwMENcdTYyNTNcdTVGMDBcdTYzQTdcdTUyMzZcdTUzRjBcdTMwMERcdTc1MjhcdUZGMDlcdTMwMDIgKi9cclxuICByZWFkb25seSB3ZWJ1aVVybDogc3RyaW5nXHJcbn1cclxuXHJcbi8qKiBcdTdCNDlcdTYzQTdcdTUyMzZcdTUzRjBcdThENzdcdTY3NjVcdTc2ODRcdTY3MDBcdTk1N0ZcdTY1RjZcdTk1RjRcdTRFMEVcdThGNkVcdThCRTJcdTk1RjRcdTk2OTRcdUZGMDhcdTZCRUJcdTc5RDJcdUZGMDlcdTMwMDIgKi9cclxuY29uc3QgU1RBUlRfVElNRU9VVCA9IDIwMDAwXHJcbmNvbnN0IFNUQVJUX0lOVEVSVkFMID0gNTAwXHJcblxyXG4vKiogXHU2M0E1XHU1MTY1XHU3MkI2XHU2MDAxXHU1QkY5XHU4RDI2XHVGRjFBXHU4RkRCXHU3QTBCXHU1MjE3XHU4ODY4XHU2ODM4XHU1QkY5XHU3Njg0XHU2NzAwXHU1QzBGXHU5NUY0XHU5Njk0XHVGRjA4L3N0YXR1cyBcdTRFMjRcdTc5RDJcdTRFMDBcdThGNkVcdUZGMENcdTUyMkJcdTZCQ0ZcdThGNkVcdTkwRkRcdTYyNTNcdTYyNzBcdTYzQTdcdTUyMzZcdTUzRjBcdUZGMDlcdTMwMDIgKi9cclxuY29uc3QgUkVDT05DSUxFX0lOVEVSVkFMID0gNTAwMFxyXG4vKiogXHU2M0E1XHU1MTY1XHU3MkI2XHU2MDAxXHU1QkY5XHU4RDI2XHVGRjFBXHU1MjFBXHU2M0E1XHU1MTY1XHU2MjEwXHU1MjlGXHU3Njg0XHU1QkJEXHU5NjUwXHU2NzFGXHVGRjA4XHU2QkVCXHU3OUQyXHVGRjA5XHVGRjBDaG9vayBcdThGREVcdTYzQTVcdThGRDhcdTZDQTFcdTVFRkFcdTU5N0RcdTc2ODRcdThGRDlcdTUxRTBcdTc5RDJcdTUxODVcdTUzRUFcdTg4NjVcdTRFMERcdTRGNUNcdTVFOUZcdTMwMDIgKi9cclxuY29uc3QgUkVDT05DSUxFX0dSQUNFID0gMTUwMDBcclxuXHJcbi8qKiBcdThGNkNcdTUzRDEgU25vd0x1bWEgXHU4RjkzXHU1MUZBXHU2NUY2XHU0RkREXHU3NTU5XHU3Njg0XHU4ODRDXHVGRjFBXHU1NDRBXHU4QjY2L1x1OTUxOVx1OEJFRlx1MzAwMVx1NjNBNVx1NTE2NVx1NkQ0MVx1N0EwQlx1RkYwOEhvb2tcdUZGMDlcdTMwMDFPbmVCb3QgXHU3MkI2XHU2MDAxXHU0RTBFXHU1NDJGXHU1MkE4XHU2ODA3XHU4QkIwXHUzMDAyICovXHJcbmNvbnN0IFJFTEFZX0tFRVAgPSAvXFxiKD86V0FSTnxFUlJPUnxGQVRBTClcXGJ8XFxbSG9va1xcXXxcXFtPbmVCb3RbLlxcXV18U25vd0x1bWEgc3RhcnRpbmcvXHJcbi8qKiBcdTdGQTRcdTYyMTBcdTU0NThcdTk4ODRcdTcwRURcdTUzRUFcdTU3MjhcdTU5MzFcdThEMjVcdTY1RjZcdTRGRERcdTc1NTlcdUZGMUFmYWlsZWQ9MCBcdTY2MkZcdTRGOEJcdTg4NENcdTdFREZcdThCQTFcdUZGMENcdTZDQTFcdTY3MDlcdTYzOTJcdTk2OUNcdTRFRjdcdTUwM0NcdTMwMDIgKi9cclxuY29uc3QgUkVMQVlfV0FSTVVQX0ZBSUxFRCA9IC9tZW1iZXIgd2FybXVwIGNvbXBsZXRlZC4qZmFpbGVkPVsxLTldL1xyXG5cclxuLyoqXHJcbiAqIFx1N0I0OVx1NEUwMFx1NEUwQlx1MzAwMlxyXG4gKiBAcGFyYW0gbXMgXHU2QkVCXHU3OUQyXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NTIzMFx1NzBCOVx1NTQwRSByZXNvbHZlXHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiBzbGVlcChtczogbnVtYmVyKTogUHJvbWlzZTx2b2lkPiB7XHJcbiAgcmV0dXJuIG5ldyBQcm9taXNlKChyZXNvbHZlKSA9PiB7XHJcbiAgICBzZXRUaW1lb3V0KHJlc29sdmUsIG1zKVxyXG4gIH0pXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBTbm93THVtYSBcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQzZcdTc4MDFcdTc2ODRcdTVGM0FcdTVFQTZcdTg5ODFcdTZDNDJcdUZGMDhcdTU0OENcdTVCODNcdTgxRUFcdTVERjFcdTc2ODRcdTg5QzRcdTUyMTlcdTRFMDBcdTgxRjRcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIHB3IFx1NUY4NVx1NjhDMFx1NjdFNVx1NzY4NFx1NUJDNlx1NzgwMVx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTZDQTFcdTZFRTFcdThEQjNcdTc2ODRcdTkwQTNcdTUxRTBcdTY3NjFcdUZGMUJcdTdBN0FcdTY1NzBcdTdFQzQgPSBcdTU0MDhcdTY4M0NcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBwYXNzd29yZFByb2JsZW1zKHB3OiBzdHJpbmcpOiBzdHJpbmdbXSB7XHJcbiAgY29uc3QgdGV4dCA9IFN0cmluZyhwdyB8fCAnJylcclxuICBjb25zdCBydWxlczogQXJyYXk8W2Jvb2xlYW4sIHN0cmluZ10+ID0gW1xyXG4gICAgW3RleHQubGVuZ3RoID49IDEwLCAnXHU4MUYzXHU1QzExIDEwIFx1NEY0RCddLFxyXG4gICAgWy9bYS16XS8udGVzdCh0ZXh0KSwgJ1x1ODk4MVx1NjcwOVx1NUMwRlx1NTE5OVx1NUI1N1x1NkJDRCddLFxyXG4gICAgWy9bQS1aXS8udGVzdCh0ZXh0KSwgJ1x1ODk4MVx1NjcwOVx1NTkyN1x1NTE5OVx1NUI1N1x1NkJDRCddLFxyXG4gICAgWy9bXkEtWmEtejAtOVxcc10vLnRlc3QodGV4dCksICdcdTg5ODFcdTY3MDlcdTdCMjZcdTUzRjdcdUZGMDhcdTZCRDRcdTU5ODIgISBAICNcdUZGMDknXSxcclxuICAgIFshL1xccy8udGVzdCh0ZXh0KSwgJ1x1NEUwRFx1ODBGRFx1NjcwOVx1N0E3QVx1NjgzQyddLFxyXG4gIF1cclxuICByZXR1cm4gcnVsZXMuZmlsdGVyKChbb2tdKSA9PiAhb2spLm1hcCgoWywgd2h5XSkgPT4gd2h5KVxyXG59XHJcblxyXG4vKipcclxuICogXHU3NTFGXHU2MjEwXHU2RUUxXHU4REIzIFNub3dMdW1hIFx1ODlDNFx1NTIxOVx1NzY4NFx1NUYzQVx1NUJDNlx1NzgwMVx1RkYxQVx1MjI2NTEwIFx1NEY0RFx1MzAwMVx1NjcwOVx1NTkyN1x1NUMwRlx1NTE5OVx1NTQ4Q1x1N0IyNlx1NTNGN1x1MzAwMVx1NjVFMFx1N0E3QVx1NjgzQ1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTVCQzZcdTc4MDFcdUZGMDhcdTRFMERcdTg5ODFcdTUxOTlcdThGREJcdTY1RTVcdTVGRDdcdUZGMDlcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBnZW5lcmF0ZVBhc3N3b3JkKCk6IHN0cmluZyB7XHJcbiAgY29uc3QgYm9keSA9IHJhbmRvbUJ5dGVzKDE4KS50b1N0cmluZygnYmFzZTY0dXJsJykucmVwbGFjZSgvWy1fXS9nLCAnJylcclxuICByZXR1cm4gYEFiJHtib2R5LnNsaWNlKDAsIDE2KX0jOSFgXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTUzRUFcdTYzMTFcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTYyNDBcdTU3MjhcdTc2ODRcdTkwQTNcdTRFMkEgUVEgXHU4RkRCXHU3QTBCXHUzMDAyXHU4QkM2XHU1MjJCXHU0RTBEXHU1MUZBXHU2NzY1XHU1QzMxXHU4RkQ0XHU1NkRFIG51bGxcdUZGMDhcdTVCODFcdTUzRUZcdTRFMERcdTYzQTVcdTUxNjVcdUZGMDlcdTMwMDJcclxuICpcclxuICogXHU4QkE0XHU0RTBEXHU1MUZBXHU1M0Y3XHU3Njg0XHU4RkRCXHU3QTBCXHU0RTBEXHU2M0E1XHU1MTY1XHVGRjFBUVEgXHU5MDAwXHU1MUZBXHU3NjdCXHU1RjU1XHU1NDBFXHU4RkRCXHU3QTBCXHU4RkQ4XHU1NzI4XHVGRjBDXHU0RjQ2IFNub3dMdW1hIFx1OEJBNFx1NEUwRFx1NTFGQVx1NUI4M1x1NzY3Qlx1NUY1NVx1NzY4NFx1NjYyRlx1NTRFQVx1NEUyQVx1NTNGN1x1RkYwQ1xyXG4gKiBcdTYzQTVcdThGREJcdTUzQkJcdTUzRUFcdTRGMUFcdTVGOTdcdTUyMzBcdTRFMDBcdTRFMkFcdThGREVcdTRFMERcdTRFMEFcdTc2ODQgaG9va1x1RkYwQ1x1OEZEOFx1NEYxQVx1NjI4QVx1MzAwQ1x1NkNBMVx1NjNBNVx1NEUwQVx1MzAwRFx1OTUxOVx1NjJBNVx1NjIxMFx1MzAwQ1x1NURGMlx1NjNBNVx1NTE2NVx1MzAwRFx1MzAwMlxyXG4gKiBcdTVERjJcdTdFQ0ZcdThCQTRcdTUxRkFcdTY2MkZcdTUyMkJcdTc2ODRcdTUzRjdcdTc2ODRcdThGREJcdTdBMEJcdTZDMzhcdThGRENcdTRFMERcdTc4QjBcdTMwMDJcclxuICogQHBhcmFtIGxpc3QgXHU2M0E3XHU1MjM2XHU1M0YwXHU3RUQ5XHU3Njg0XHU4RkRCXHU3QTBCXHU1MjE3XHU4ODY4XHUzMDAyXHJcbiAqIEBwYXJhbSBib3RVaW4gXHU2NzNBXHU1NjY4XHU0RUJBIFFRIFx1NTNGN1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTkwMDlcdTRFMkRcdTc2ODRcdThGREJcdTdBMEJcdTRFMEVcdThCRjRcdTY2MEVcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBwaWNrQm90UHJvY2VzcyhsaXN0OiByZWFkb25seSBTbm93THVtYVByb2Nlc3NbXSwgYm90VWluOiBzdHJpbmcpOiBCb3RQcm9jZXNzUGljayB7XHJcbiAgY29uc3QgYm90ID0gU3RyaW5nKGJvdFVpbiB8fCAnJykudHJpbSgpXHJcbiAgY29uc3QgYWxsID0gWy4uLmxpc3RdXHJcbiAgY29uc3QgbWluZSA9IGFsbC5maWx0ZXIoKGl0ZW0pID0+IGl0ZW0udWluID09PSBib3QpXHJcbiAgaWYgKG1pbmUubGVuZ3RoID4gMSkgcmV0dXJuIHsgcHJvYzogbnVsbCwgcmVhc29uOiAnXHU2NzA5XHU1OTFBXHU0RTJBXHU4RkRCXHU3QTBCXHU1OEYwXHU3OUYwXHU2NjJGXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHVGRjBDXHU0RTNBXHU1Qjg5XHU1MTY4XHU4RDc3XHU4OUMxXHU0RTBEXHU2M0E1XHU1MTY1JyB9XHJcbiAgY29uc3Qgb25seSA9IG1pbmVbMF1cclxuICBpZiAob25seSkgcmV0dXJuIHsgcHJvYzogb25seSwgcmVhc29uOiAnJyB9XHJcbiAgY29uc3QgdW5rbm93biA9IGFsbC5maWx0ZXIoKGl0ZW0pID0+ICFpdGVtLnVpbilcclxuICBpZiAodW5rbm93bi5sZW5ndGggPiAxKSB7XHJcbiAgICByZXR1cm4ge1xyXG4gICAgICBwcm9jOiBudWxsLFxyXG4gICAgICByZWFzb246XHJcbiAgICAgICAgJ1Nub3dMdW1hIFx1OEJBNFx1NEUwRFx1NTFGQVx1OEZEOVx1NTFFMFx1NEUyQSBRUSBcdThGREJcdTdBMEJcdTc2N0JcdTVGNTVcdTc2ODRcdTY2MkZcdTU0RUFcdTRFMkFcdTUzRjdcdUZGMENcdTRFM0FcdTVCODlcdTUxNjhcdThENzdcdTg5QzFcdTRFMERcdTYzQTVcdTUxNjVcdTMwMDJcdTUzRUFcdTVGMDBcdTc3NDBcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTkwQTNcdTRFMkEgUVEgXHU1MThEXHU3MEI5XHU0RTAwXHU2QjIxXHUzMDBDXHU2M0E1XHU1MTY1XHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHUzMDBEJyxcclxuICAgIH1cclxuICB9XHJcbiAgY29uc3QgbG9uZSA9IHVua25vd25bMF1cclxuICBpZiAobG9uZSkge1xyXG4gICAgcmV0dXJuIHtcclxuICAgICAgcHJvYzogbnVsbCxcclxuICAgICAgcmVhc29uOiBgJHtsb25lLnBpZH0gXHU4RkRCXHU3QTBCXHU3Njg0IFFRIFx1NjcyQVx1NzY3Qlx1NUY1NVx1RkYwQ1x1OEJGN1x1NTE0OFx1NzY3Qlx1NUY1NSAke2JvdH0gXHU3Njg0IFFRIFx1NUJBMlx1NjIzN1x1N0FFRmAsXHJcbiAgICB9XHJcbiAgfVxyXG4gIHJldHVybiB7IHByb2M6IG51bGwsIHJlYXNvbjogYFx1OEJGN1x1NjI1M1x1NUYwMCAke2JvdH0gXHU3Njg0IFFRIFx1NUJBMlx1NjIzN1x1N0FFRmAgfVxyXG59XHJcblxyXG4vKipcclxuICogXHU2MjhBXHUzMDBDXHU4QkZCIFFRIFx1OEZEQlx1N0EwQlx1NTIxN1x1ODg2OFx1NTkzMVx1OEQyNVx1MzAwRFx1NzY4NFx1OTUxOVx1OEJFRlx1N0ZGQlx1NjIxMFx1NEUzQlx1NEVCQVx1ODBGRFx1NjRDRFx1NEY1Q1x1NzY4NFx1OEJERFx1RkYxQVxyXG4gKiBcdTVCQzZcdTc4MDFcdTVCRjlcdTRFMERcdTRFMEFcdUZGMDh1bmF1dGhvcml6ZWRcdUZGMDlcdTY1RjZcdUZGMENcdTVGMTVcdTVCRkNcdTRFM0JcdTRFQkFcdTUzQkJcdTk3NjJcdTY3N0ZcdTcwQjlcdTMwMENcdTkxQ0RcdTdGNkVcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQzZcdTc4MDFcdTMwMERcdUZGMENcdTgwMENcdTRFMERcdTY2MkZcdTUzRUFcdTc1MjlcdTRFMDBcdTUzRTVcdTMwMENcdTVCQzZcdTc4MDFcdTk1MTlcdThCRUZcdTMwMERcdTMwMDJcclxuICogQHBhcmFtIGVycm9yIFx1NjM1NVx1ODNCN1x1NTIzMFx1NzY4NFx1OTUxOVx1OEJFRlx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTdFRDlcdTRFM0JcdTRFQkFcdTc3MEJcdTc2ODRcdThCRjRcdTY2MEVcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBkZXNjcmliZVByb2Nlc3NMaXN0RXJyb3IoZXJyb3I6IHVua25vd24pOiBzdHJpbmcge1xyXG4gIGNvbnN0IG1lc3NhZ2UgPSAoZXJyb3IgYXMgRXJyb3IpLm1lc3NhZ2VcclxuICBpZiAoZXJyb3IgaW5zdGFuY2VvZiBTbm93THVtYVdlYlVpRXJyb3IgJiYgZXJyb3IuY29kZSA9PT0gJ3VuYXV0aG9yaXplZCcpIHtcclxuICAgIHJldHVybiBgJHttZXNzYWdlfVx1RkYxQVx1NjNEMlx1NEVGNlx1NEZERFx1NUI1OFx1NzY4NFx1NUJDNlx1NzgwMVx1NTQ4Q1x1NUY1M1x1NTI0RFx1NTQyRlx1NTJBOFx1NzY4NCBTbm93THVtYSBcdTc2ODRcdTVCQzZcdTc4MDFcdTRFMERcdTRFMDBcdTgxRjRcdUZGMENcdThCRjdcdTcwQjlcdTUxRkJcdTMwMENcdTkxQ0RcdTdGNkVcdTVCQzZcdTc4MDFcdTMwMERgXHJcbiAgfVxyXG4gIHJldHVybiBtZXNzYWdlXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTUyMUJcdTVFRkEgU25vd0x1bWEgXHU3QkExXHU3NDA2XHU1NjY4XHUzMDAyXHJcbiAqIEBwYXJhbSBvcHRpb25zIFx1ODlDMSBTbm93THVtYU1hbmFnZXJPcHRpb25zXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1N0JBMVx1NzQwNlx1NTY2OFx1NUI5RVx1NEY4Qlx1RkYwOFx1OEZEQlx1N0EwQlx1NTNFNVx1NjdDNFx1NTQ4Q1x1NjNBN1x1NTIzNlx1NTNGMCB0b2tlbiBcdTkwRkRcdTVDMDFcdTg4QzVcdTU3MjhcdTk1RURcdTUzMDVcdTkxQ0NcdUZGMDlcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBjcmVhdGVTbm93THVtYU1hbmFnZXIob3B0aW9uczogU25vd0x1bWFNYW5hZ2VyT3B0aW9ucyk6IFNub3dMdW1hTWFuYWdlciB7XHJcbiAgY29uc3QgeyBkaXIsIHBvcnQsIGJvdFFRLCBlbmRwb2ludCwgbG9nIH0gPSBvcHRpb25zXHJcbiAgY29uc3Qgd2VidWk6IFNub3dMdW1hV2ViVWkgPSBjcmVhdGVTbm93THVtYVdlYlVpKHsgcG9ydCwgcGFzc3dvcmQ6IG9wdGlvbnMucGFzc3dvcmQgfSlcclxuICAvKiogXHU2M0QyXHU0RUY2XHU4MUVBXHU1REYxXHU1NDJGXHU1MkE4XHU3Njg0XHU4RkRCXHU3QTBCXHVGRjFCbnVsbCA9IFx1NEUwRFx1NjYyRlx1NjIxMVx1NEVFQ1x1NTQyRlx1NTJBOFx1NzY4NFx1RkYwQ1x1NjIxNlx1ODAwNVx1NURGMlx1N0VDRlx1OTAwMFx1NTFGQVx1NEU4Nlx1MzAwMiAqL1xyXG4gIGxldCBjaGlsZDogQ2hpbGRQcm9jZXNzIHwgbnVsbCA9IG51bGxcclxuICAvKiogXHU2QjYzXHU1NzI4XHU1NDJGXHU1MkE4XHU0RTJEXHU3Njg0XHU5MEEzXHU0RTAwXHU2QjIxXHU4QzAzXHU3NTI4XHVGRjA4XHU4RkRFXHU3MEI5XHU2MzA5XHU5NEFFXHU2NUY2XHU1OTBEXHU3NTI4XHU1QjgzXHVGRjBDXHU0RTBEXHU5MUNEXHU1OTBEIHNwYXduXHVGRjA5XHUzMDAyICovXHJcbiAgbGV0IHBlbmRpbmc6IFByb21pc2U8U25vd0x1bWFSZXN1bHQ+IHwgbnVsbCA9IG51bGxcclxuICAvKiogXHU2NzAwXHU4RkQxXHU0RTAwXHU2QjIxXHU2M0E1XHU1MTY1XHU3Njg0XHU3RUQzXHU4QkJBXHUzMDAyICovXHJcbiAgbGV0IGxhc3RBdHRhY2g6IEF0dGFjaFJlc3VsdCA9IHsgYXQ6IDAsIG9rOiBmYWxzZSwgbWVzc2FnZTogJycgfVxyXG4gIC8qKiBcdThCQTRcdTRFMERcdTUxRkFcdTUzRjdcdTMwMDFcdTk3NjBcdTRFOEJcdTU0MEVcdTY4MzhcdTVCRjlcdTYyNERcdTYzQTVcdTUxNjVcdTc2ODRcdThGREJcdTdBMEJcdUZGMDhcdTVGNTNcdTUyNERcdTYzQTVcdTUxNjVcdTZENDFcdTdBMEJcdTRFMERcdTRGMUFcdTRFQTdcdTc1MUZcdUZGMENcdTc1NTlcdTdFRDkgT25lQm90IFx1OEZERVx1NjNBNVx1NUM0Mlx1NjNBNVx1NEUwQVx1NTQwRVx1NzY4NFx1NjgzOFx1NUJGOVx1RkYwOVx1MzAwMiAqL1xyXG4gIGxldCBwZW5kaW5nVmVyaWZ5OiBudW1iZXIgfCBudWxsID0gbnVsbFxyXG4gIC8qKiBcdTY3MkNcdTZCMjFcdTc1MzFcdTYyMTFcdTRFRUNcdTYzQTVcdTUxNjVcdTc2ODRcdTkwQTNcdTRFMkFcdThGREJcdTdBMEJcdTUzRjdcdUZGMDhcdTUyMDdcdTYzNjJcdTUyQTlcdTc0MDZcdTUzRjdcdTMwMDFcdTY0QTRcdTk1MDBcdTYzQTVcdTUxNjVcdTY1RjZcdTc1MjhcdUZGMDlcdTMwMDIgKi9cclxuICBsZXQgbGFzdEluamVjdGVkUGlkOiBudW1iZXIgfCBudWxsID0gbnVsbFxyXG4gIC8qKiBcdTdGMTNcdTVCNThcdTkxQ0NcdTc2ODRcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTY2MzVcdTc5RjBcdUZGMDgvc3RhdHVzIFx1NjYyRlx1NTQwQ1x1NkI2NVx1NjJGQ1x1NzY4NFx1RkYwQ1x1NTNFQVx1ODBGRFx1OEJGQlx1N0YxM1x1NUI1OFx1RkYwOVx1MzAwMiAqL1xyXG4gIGxldCBib3ROaWNrbmFtZSA9ICcnXHJcbiAgLyoqIFx1OEZEOVx1NEUyQVx1NjYzNVx1NzlGMFx1NUJGOVx1NUU5NFx1NzY4NFx1NjYyRlx1NTRFQVx1NEUyQVx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1RkYxQlx1NjM2Mlx1NEU4Nlx1NTNGN1x1NUMzMVx1NEY1Q1x1NUU5Rlx1NjVFN1x1NjYzNVx1NzlGMFx1MzAwMiAqL1xyXG4gIGxldCBib3ROaWNrbmFtZUZvciA9ICcnXHJcbiAgLyoqIFx1NEUwQVx1NEUwMFx1NkIyMVx1NjgzOFx1NUJGOVx1OEZEQlx1N0EwQlx1NTIxN1x1ODg2OFx1NzY4NFx1NjVGNlx1OTVGNFx1RkYwOFx1NUJGOVx1OEQyNlx1ODI4Mlx1NkQ0MVx1NzUyOFx1RkYwOVx1MzAwMiAqL1xyXG4gIGxldCBsYXN0UmVjb25jaWxlQXQgPSAwXHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NEVDRVx1OEZEQlx1N0EwQlx1NTIxN1x1ODg2OFx1OTFDQ1x1OEJBNFx1NEUwMFx1OTA0RFx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1NzY4NFx1NjYzNVx1NzlGMFx1RkYwQ1x1NTE5OVx1OEZEQlx1N0YxM1x1NUI1OFx1MzAwMlxyXG4gICAqIEBwYXJhbSBsaXN0IFNub3dMdW1hIFx1NzcwQlx1NTIzMFx1NzY4NCBRUSBcdThGREJcdTdBMEJcdTUyMTdcdTg4NjhcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiByZW1lbWJlckJvdE5pY2tuYW1lKGxpc3Q6IFNub3dMdW1hUHJvY2Vzc1tdKTogdm9pZCB7XHJcbiAgICBjb25zdCBib3QgPSBib3RRUSgpXHJcbiAgICBpZiAoYm90Tmlja25hbWVGb3IgIT09IGJvdCkge1xyXG4gICAgICBib3ROaWNrbmFtZSA9ICcnXHJcbiAgICAgIGJvdE5pY2tuYW1lRm9yID0gYm90XHJcbiAgICB9XHJcbiAgICBjb25zdCBmb3VuZCA9IGxpc3QuZmluZCgoaXRlbSkgPT4gaXRlbS51aW4gPT09IGJvdCAmJiBpdGVtLm5pY2tuYW1lKVxyXG4gICAgaWYgKGZvdW5kKSBib3ROaWNrbmFtZSA9IGZvdW5kLm5pY2tuYW1lXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTYzRDJcdTRFRjZcdTU0MkZcdTUyQThcdTc2ODRcdTkwQTNcdTRFMkFcdThGREJcdTdBMEJcdThGRDhcdTZEM0JcdTc3NDBcdTU0MTdcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdThGREJcdTdBMEJcdTVCNThcdTU3MjhcdTRFMTRcdTZDQTFcdTkwMDBcdTUxRkFcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBhbGl2ZSgpOiBib29sZWFuIHtcclxuICAgIHJldHVybiBCb29sZWFuKGNoaWxkICYmIGNoaWxkLmV4aXRDb2RlID09PSBudWxsICYmICFjaGlsZC5raWxsZWQpXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTdGNTFcdTUxNzNcdTdBRUZcdTUzRTMvXHU2M0E1XHU1M0UzXHU2NzA5XHU2Q0ExXHU2NzA5XHU1NENEXHU1RTk0XHVGRjA4XHU4MEZEXHU1NENEXHU1RTk0ID0gXHU1REYyXHU3RUNGXHU2NzA5XHU1QjlFXHU0RjhCXHU1NzI4XHU4REQxXHVGRjBDXHU1MjJCXHU4RDc3XHU3QjJDXHU0RThDXHU0RTJBXHVGRjA5XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NjJGXHU1NDI2XHU1REYyXHU1NzI4XHU4RkQwXHU4ODRDXHUzMDAyXHJcbiAgICovXHJcbiAgYXN5bmMgZnVuY3Rpb24gcHJvYmVMaXN0ZW5pbmcoKTogUHJvbWlzZTxib29sZWFuPiB7XHJcbiAgICBpZiAoYXdhaXQgZ2F0ZXdheUhlYWx0aHkoZW5kcG9pbnQoKSkpIHJldHVybiB0cnVlXHJcbiAgICBjb25zdCB0YXJnZXQgPSBlbmRwb2ludEhvc3RQb3J0KGVuZHBvaW50KCkuaHR0cFVybCkgPz8gZW5kcG9pbnRIb3N0UG9ydChlbmRwb2ludCgpLndzVXJsKVxyXG4gICAgcmV0dXJuIHRhcmdldCA/IHBvcnRPcGVuKHRhcmdldCkgOiBmYWxzZVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU2MjdFXHU1MUZBXHU1MzYwXHU3NzQwXHU2M0E3XHU1MjM2XHU1M0YwXHU3QUVGXHU1M0UzXHUzMDAxXHU0RTE0XHU3ODZFXHU1QjlFXHU2NjJGXHU5MTREXHU3RjZFXHU3NkVFXHU1RjU1XHU5MUNDXHU5MEEzXHU0RUZEIFNub3dMdW1hIFx1NzY4NFx1OEZEQlx1N0EwQlx1RkYwOFx1OTFDRFx1N0Y2RVx1NUJDNlx1NzgwMVx1NjVGNlx1ODk4MVx1NTE0OFx1NTA1Q1x1NjM4OVx1NUI4M1x1RkYwOVx1MzAwMlxyXG4gICAqIFx1NTNFQVx1OEJBNFx1OERFRlx1NUY4NFx1NTcyOCBTbm93THVtYSBcdTc2RUVcdTVGNTVcdTRFMEJcdTc2ODRcdThGREJcdTdBMEJcdUZGMUFcdTUyMkJcdTc2ODRcdTdBMEJcdTVFOEZcdTUzNjBcdTc3NDBcdThGRDlcdTRFMkFcdTdBRUZcdTUzRTNcdTVDMzFcdTRFMERcdTUyQThcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdThGREJcdTdBMEJcdTUzRjdcdUZGMUJcdTYyN0VcdTRFMERcdTUyMzBcdTdFRDkgMFx1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIGZpbmRSdW5uaW5nUGlkKCk6IFByb21pc2U8bnVtYmVyPiB7XHJcbiAgICBjb25zdCBpbnN0ID0gZGV0ZWN0SW5zdGFsbChkaXIoKSlcclxuICAgIGlmICghaW5zdC5pbnN0YWxsZWQpIHJldHVybiAwXHJcbiAgICBjb25zdCBvdXQgPSBhd2FpdCBuZXcgUHJvbWlzZTxzdHJpbmc+KChyZXNvbHZlKSA9PiB7XHJcbiAgICAgIGV4ZWNGaWxlKCduZXRzdGF0JywgWyctYW5vJywgJy1wJywgJ1RDUCddLCB7IHdpbmRvd3NIaWRlOiB0cnVlIH0sIChlcnJvciwgc3Rkb3V0KSA9PlxyXG4gICAgICAgIHJlc29sdmUoU3RyaW5nKHN0ZG91dCB8fCAnJykpLFxyXG4gICAgICApXHJcbiAgICB9KVxyXG4gICAgY29uc3QgbGluZSA9IG91dFxyXG4gICAgICAuc3BsaXQoL1xccj9cXG4vKVxyXG4gICAgICAuZmluZCgoaXRlbSkgPT4gbmV3IFJlZ0V4cChgMTI3XFxcXC4wXFxcXC4wXFxcXC4xOiR7cG9ydCgpfVxcXFxzK1xcXFxTK1xcXFxzK0xJU1RFTklOR2ApLnRlc3QoaXRlbSkpXHJcbiAgICBjb25zdCBwaWQgPSBOdW1iZXIobGluZSA/IGxpbmUudHJpbSgpLnNwbGl0KC9cXHMrLykucG9wKCkgOiAwKVxyXG4gICAgaWYgKCFwaWQpIHJldHVybiAwXHJcbiAgICBjb25zdCBleGVQYXRoID0gYXdhaXQgbmV3IFByb21pc2U8c3RyaW5nPigocmVzb2x2ZSkgPT4ge1xyXG4gICAgICBleGVjRmlsZShcclxuICAgICAgICAncG93ZXJzaGVsbC5leGUnLFxyXG4gICAgICAgIFsnLU5vUHJvZmlsZScsICctTm9uSW50ZXJhY3RpdmUnLCAnLUNvbW1hbmQnLCBgKEdldC1Qcm9jZXNzIC1JZCAke3BpZH0pLlBhdGhgXSxcclxuICAgICAgICB7IHdpbmRvd3NIaWRlOiB0cnVlIH0sXHJcbiAgICAgICAgKGVycm9yLCBzdGRvdXQpID0+IHJlc29sdmUoU3RyaW5nKHN0ZG91dCB8fCAnJykudHJpbSgpKSxcclxuICAgICAgKVxyXG4gICAgfSlcclxuICAgIHJldHVybiBleGVQYXRoLnRvTG93ZXJDYXNlKCkuc3RhcnRzV2l0aChpbnN0LmRpci50b0xvd2VyQ2FzZSgpKSA/IHBpZCA6IDBcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1ODFFQVx1NjEwOFx1MzAwQ1x1NjNEMlx1NEVGNlx1OTE0RFx1N0Y2RVx1OTFDQ1x1NkNBMVx1NjcwOVx1NjNBN1x1NTIzNlx1NTNGMFx1NUJDNlx1NzgwMVx1MzAwMVx1NEY0NiBTbm93THVtYSBcdThGRDhcdTc1NTlcdTc3NDBcdTY1RTdcdTUxRURcdTYzNkVcdTMwMERcdTMwMDJcclxuICAgKiBcdTUxNzhcdTU3OEJcdTU3M0FcdTY2NkZcdUZGMUFcdTYzRDJcdTRFRjZcdTY1NzBcdTYzNkVcdTc2RUVcdTVGNTVcdTg4QUJcdTZFMDVcdTdBN0EgLyBcdTkxQ0RcdTg4QzVcdUZGMENcdTRGNDYgU25vd0x1bWEgXHU2Q0ExXHU5MUNEXHU4OEM1XHVGRjBDXHU1QjgzXHU3Njg0IGNvbmZpZy93ZWJ1aS5qc29uIFx1OEZEOFx1NTcyOFx1MzAwMlxyXG4gICAqIFx1NjVFN1x1NUJDNlx1NzgwMVx1NkNBMVx1NTczMFx1NjVCOVx1NjI3RVx1NTZERVx1Njc2NVx1RkYwQ1x1NTNFQVx1ODBGRFx1NTA1Q1x1NjM4OVx1NkI2M1x1NTcyOFx1OEZEMFx1ODg0Q1x1NzY4NFx1NUI5RVx1NEY4Qlx1MzAwMVx1NTIyMFx1NjM4OVx1NTFFRFx1NjM2RVx1RkYwQ1x1NTE4RFx1NzUxRlx1NjIxMFx1NEUwMFx1NEUyQVx1NjVCMFx1NUJDNlx1NzgwMVx1NUI1OFx1OEZEQlx1OTE0RFx1N0Y2RVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjYyRlx1NTQyNlx1NTA1QVx1NEU4Nlx1ODFFQVx1NjEwOFx1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIGhlYWxNaXNzaW5nUGFzc3dvcmQoKTogUHJvbWlzZTxib29sZWFuPiB7XHJcbiAgICBpZiAob3B0aW9ucy5wYXNzd29yZCgpKSByZXR1cm4gZmFsc2VcclxuICAgIGNvbnN0IGluc3QgPSBkZXRlY3RJbnN0YWxsKGRpcigpKVxyXG4gICAgaWYgKCFpbnN0Lmluc3RhbGxlZCkgcmV0dXJuIGZhbHNlXHJcbiAgICBjb25zdCBjcmVkZW50aWFsRmlsZSA9IGpvaW4oaW5zdC5kaXIsICdjb25maWcnLCAnd2VidWkuanNvbicpXHJcbiAgICBpZiAoIWV4aXN0c1N5bmMoY3JlZGVudGlhbEZpbGUpKSByZXR1cm4gZmFsc2VcclxuICAgIC8vIFx1NTFFRFx1NjM2RVx1NTNFQVx1NTcyOFx1NTQyRlx1NTJBOFx1NjVGNlx1OEJGQlx1NTNENlx1RkYxQVx1NEUwRFx1OTFDRFx1NTQyRlx1NUMzMVx1NjM2Mlx1NEUwRFx1NjM4OVx1NUJDNlx1NzgwMVx1RkYwQ1x1NjI0MFx1NEVFNVx1NTE0OFx1NjI4QVx1NkI2M1x1NTcyOFx1OEZEMFx1ODg0Q1x1NzY4NFx1NUI5RVx1NEY4Qlx1NTA1Q1x1NjM4OVxyXG4gICAgaWYgKGNoaWxkKSB7XHJcbiAgICAgIHRyeSB7XHJcbiAgICAgICAgY2hpbGQua2lsbCgpXHJcbiAgICAgIH0gY2F0Y2gge1xyXG4gICAgICAgIC8vIFx1NURGMlx1N0VDRlx1OTAwMFx1NEU4NlxyXG4gICAgICB9XHJcbiAgICB9IGVsc2UgaWYgKGF3YWl0IHdlYnVpLnJ1bm5pbmcoKSkge1xyXG4gICAgICBjb25zdCBwaWQgPSBhd2FpdCBmaW5kUnVubmluZ1BpZCgpXHJcbiAgICAgIGlmICghcGlkKSByZXR1cm4gZmFsc2UgLy8gXHU3QUVGXHU1M0UzXHU4OEFCXHU1MjJCXHU3Njg0XHU3QTBCXHU1RThGXHU1MzYwXHU3NzQwXHVGRjBDXHU1MjJCXHU0RTcxXHU1MkE4XHJcbiAgICAgIHRyeSB7XHJcbiAgICAgICAgcHJvY2Vzcy5raWxsKHBpZClcclxuICAgICAgfSBjYXRjaCAoZXJyb3IpIHtcclxuICAgICAgICBsb2cud2FybihgXHU4MUVBXHU2MTA4XHU2M0E3XHU1MjM2XHU1M0YwXHU1QkM2XHU3ODAxXHU1OTMxXHU4RDI1XHVGRjFBXHU1MDVDXHU0RTBEXHU2Mzg5IFNub3dMdW1hXHVGRjA4JHsoZXJyb3IgYXMgRXJyb3IpLm1lc3NhZ2V9XHVGRjA5YClcclxuICAgICAgICByZXR1cm4gZmFsc2VcclxuICAgICAgfVxyXG4gICAgfVxyXG4gICAgZm9yIChsZXQgaSA9IDA7IGkgPCAyMCAmJiAoYXdhaXQgd2VidWkucnVubmluZygpKTsgaSArPSAxKSBhd2FpdCBzbGVlcCg1MDApXHJcbiAgICB0cnkge1xyXG4gICAgICB1bmxpbmtTeW5jKGNyZWRlbnRpYWxGaWxlKVxyXG4gICAgfSBjYXRjaCB7XHJcbiAgICAgIC8vIFx1NTIyMFx1NEUwRFx1NjM4OVx1NUMzMVx1N0VFN1x1N0VFRFx1NzUxRlx1NjIxMFx1NUJDNlx1NzgwMVx1RkYwQ1x1NEUwQlx1NkIyMVx1NTQyRlx1NTJBOFx1NTNFRlx1ODBGRFx1NEVDRFx1NzEzNlx1NzY3Qlx1NUY1NVx1NEUwRFx1NEUwQVxyXG4gICAgfVxyXG4gICAgb3B0aW9ucy5zYXZlUGFzc3dvcmQoZ2VuZXJhdGVQYXNzd29yZCgpLCB0cnVlKVxyXG4gICAgd2VidWkucmVzZXRUb2tlbigpXHJcbiAgICBsb2cuaW5mbygnXHU5MTREXHU3RjZFXHU5MUNDXHU2Q0ExXHU2NzA5XHU2M0E3XHU1MjM2XHU1M0YwXHU1QkM2XHU3ODAxXHVGRjFBXHU1REYyXHU1MjIwXHU5NjY0IFNub3dMdW1hIFx1NjVFN1x1NTFFRFx1NjM2RVx1NUU3Nlx1NzUxRlx1NjIxMFx1NjVCMFx1NUJDNlx1NzgwMVx1RkYwQ1x1OTFDRFx1NTQyRiBTbm93THVtYSBcdTU0MEVcdTc1MUZcdTY1NDgnKVxyXG4gICAgcmV0dXJuIHRydWVcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1OEJCMFx1NEUwMFx1Njc2MVx1NjNBNVx1NTE2NVx1N0VEM1x1OEJCQVx1MzAwMlxyXG4gICAqIEBwYXJhbSBvayBcdTYyMTBcdTUyOUZcdTRFMEVcdTU0MjZcdTMwMDJcclxuICAgKiBAcGFyYW0gbWVzc2FnZSBcdThCRjRcdTY2MEVcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTdFRDNcdThCQkFcdUZGMDhcdTU0MENcdTY1RjZcdTUxOTlcdThGREIgbGFzdEF0dGFjaFx1RkYwOVx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIHJlY29yZChvazogYm9vbGVhbiwgbWVzc2FnZTogc3RyaW5nKTogQXR0YWNoUmVzdWx0IHtcclxuICAgIGxhc3RBdHRhY2ggPSB7IGF0OiBEYXRlLm5vdygpLCBvaywgbWVzc2FnZSB9XHJcbiAgICBpZiAob2spIGxvZy5pbmZvKG1lc3NhZ2UpXHJcbiAgICBlbHNlIGxvZy53YXJuKG1lc3NhZ2UpXHJcbiAgICByZXR1cm4gbGFzdEF0dGFjaFxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU3NzFGXHU2QjYzXHU2MkM5XHU4RDc3XHU4RkRCXHU3QTBCXHVGRjFBXHU2OEMwXHU2RDRCXHU3NkVFXHU1RjU1IFx1MjE5MiBcdTkwN0ZcdTVGMDBcdTVERjJcdTY3MDlcdTVCOUVcdTRGOEIgXHUyMTkyIHNwYXduIFx1MjE5MiBcdTdCNDlcdTYzQTdcdTUyMzZcdTUzRjBcdTU2REVcdThCRERcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTU0MkZcdTUyQThcdTdFRDNcdTY3OUNcdTMwMDJcclxuICAgKi9cclxuICBhc3luYyBmdW5jdGlvbiBsYXVuY2goKTogUHJvbWlzZTxTbm93THVtYVJlc3VsdD4ge1xyXG4gICAgY29uc3QgaW5zdCA9IGRldGVjdEluc3RhbGwoZGlyKCkpXHJcbiAgICBpZiAoIWluc3QuaW5zdGFsbGVkKSB7XHJcbiAgICAgIGxvZy53YXJuKGBcdTRFMERcdTgwRkRcdTU0MkZcdTUyQTggU25vd0x1bWFcdUZGMUEke2luc3QucmVhc29ufWApXHJcbiAgICAgIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogaW5zdC5yZWFzb24gfVxyXG4gICAgfVxyXG4gICAgLy8gXHU2M0QyXHU0RUY2XHU2NTcwXHU2MzZFXHU4OEFCXHU2RTA1XHU4RkM3XHUzMDAxU25vd0x1bWEgXHU4RkQ4XHU3NTU5XHU3NzQwXHU2NUU3XHU1MUVEXHU2MzZFXHVGRjFBXHU1MTQ4XHU3NTI4XHU2NUIwXHU1QkM2XHU3ODAxXHU2NkZGXHU2Mzg5XHVGRjBDXHU1NDI2XHU1MjE5XHU2MkZGXHU3QTdBXHU1QkM2XHU3ODAxXHU3NjdCXHU1RjU1XHU0RTBEXHU0RTBBXHJcbiAgICBhd2FpdCBoZWFsTWlzc2luZ1Bhc3N3b3JkKClcclxuICAgIC8vIFx1NjNBN1x1NTIzNlx1NTNGMFx1NTcyOFx1MzAwMVx1NjIxNlx1ODAwNSBPbmVCb3QgXHU3QUVGXHU1M0UzXHU1NzI4XHVGRjBDXHU5MEZEXHU4QkY0XHU2NjBFXHU1REYyXHU3RUNGXHU2NzA5XHU0RTAwXHU0RTJBXHU1QjlFXHU0RjhCXHVGRjFBXHU3RUREXHU0RTBEXHU1MThEXHU4RDc3XHU3QjJDXHU0RThDXHU0RTJBXHVGRjA4XHU0RjFBXHU2MkEyXHU3QUVGXHU1M0UzXHVGRjA5XHJcbiAgICBpZiAoKGF3YWl0IHdlYnVpLnJ1bm5pbmcoKSkgfHwgKGF3YWl0IHByb2JlTGlzdGVuaW5nKCkpKSB7XHJcbiAgICAgIGxvZy5pbmZvKCdTbm93THVtYSBcdTVERjJcdTdFQ0ZcdTU3MjhcdThGRDBcdTg4NENcdUZGMENcdTRFMERcdTUxOERcdTU0MkZcdTUyQThcdTdCMkNcdTRFOENcdTRFMkFcdTVCOUVcdTRGOEInKVxyXG4gICAgICByZXR1cm4geyBvazogdHJ1ZSwgbWVzc2FnZTogJ1Nub3dMdW1hIFx1NURGMlx1N0VDRlx1NTcyOFx1OEZEMFx1ODg0QycgfVxyXG4gICAgfVxyXG4gICAgLy8gXHU2NUIwXHU4RkRCXHU3QTBCXHU4RDc3XHU2NzY1XHU1NDBFXHU2NUU3XHU3Njg0XHU2M0E1XHU1MTY1XHU5MEZEXHU0RTBEXHU1NzI4XHU0RTg2XHVGRjBDXHU2M0E1XHU1MTY1XHU3RUQzXHU4QkJBXHU0RjVDXHU1RTlGXHVGRjFCXHU1REYyXHU3RUNGXHU1NzI4XHU4REQxXHU3Njg0XHU2MEM1XHU1MUI1XHU0RTBEXHU1MkE4XHJcbiAgICBsYXN0QXR0YWNoID0geyBhdDogMCwgb2s6IGZhbHNlLCBtZXNzYWdlOiAnJyB9XHJcbiAgICBsYXN0SW5qZWN0ZWRQaWQgPSBudWxsXHJcbiAgICBwZW5kaW5nVmVyaWZ5ID0gbnVsbFxyXG4gICAgY29uc3QgZXhlID0gaW5zdC5ub2RlRXhlIHx8IHByb2Nlc3MuZXhlY1BhdGhcclxuICAgIGNvbnN0IGVudjogTm9kZUpTLlByb2Nlc3NFbnYgPSB7IC4uLnByb2Nlc3MuZW52LCBTTk9XTFVNQV9IT09LX0FVVE9MT0FEOiAnMCcsIFNOT1dMVU1BX1VQREFURV9DSEVDSzogJzAnIH1cclxuICAgIGRlbGV0ZSBlbnYuU05PV0xVTUFfSE9PS19BVVRPTE9BRF9BTExcclxuICAgIGRlbGV0ZSBlbnYuRUxFQ1RST05fUlVOX0FTX05PREVcclxuICAgIGRlbGV0ZSBlbnYuTk9ERV9PUFRJT05TXHJcbiAgICBkZWxldGUgZW52LlNOT1dMVU1BX1dFQlVJX0JPT1RTVFJBUF9QQVNTV09SRFxyXG4gICAgLy8gXHU2Q0ExXHU1RTI2XHU4MUVBXHU1REYxXHU3Njg0IG5vZGUuZXhlXHVGRjFBXHU3NTI4XHU1QkJGXHU0RTNCXHU4RkRCXHU3QTBCXHU3Njg0IE5vZGUgXHU4RDc3XHU2NzY1XHVGRjA4RWxlY3Ryb24gXHU1QkJGXHU0RTNCXHU4OTgxXHU5NzYwXHU4RkQ5XHU0RTJBXHU1RjAwXHU1MTczXHU1RjUzXHU2NjZFXHU5MDFBIE5vZGUgXHU4REQxXHVGRjA5XHJcbiAgICBpZiAoIWluc3Qubm9kZUV4ZSkgZW52LkVMRUNUUk9OX1JVTl9BU19OT0RFID0gJzEnXHJcbiAgICAvLyBcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQzZcdTc4MDFcdTUxNjhcdTgxRUFcdTUyQThcdUZGMUFcdThGRDhcdTZDQTFcdTY3MDlcdTUxRURcdTYzNkVcdTY1ODdcdTRFRjZcdUZGMDhcdTdCMkNcdTRFMDBcdTZCMjFcdTU0MkZcdTUyQTggLyBcdTUyMUFcdTkxQ0RcdTdGNkVcdUZGMDlcdTY1RjZcdUZGMENcdTc1MzFcdTYzRDJcdTRFRjZcdTc1MUZcdTYyMTBcdTVGM0FcdTVCQzZcdTc4MDFcdTRFQTRcdTdFRDkgU25vd0x1bWEgXHU1RjUzXHU1MjFEXHU1OUNCXHU1QkM2XHU3ODAxXHJcbiAgICBpZiAoIWV4aXN0c1N5bmMoam9pbihpbnN0LmRpciwgJ2NvbmZpZycsICd3ZWJ1aS5qc29uJykpKSB7XHJcbiAgICAgIGxldCBwdyA9IG9wdGlvbnMucGFzc3dvcmQoKVxyXG4gICAgICBpZiAoIXB3KSB7XHJcbiAgICAgICAgcHcgPSBnZW5lcmF0ZVBhc3N3b3JkKClcclxuICAgICAgICBvcHRpb25zLnNhdmVQYXNzd29yZChwdywgdHJ1ZSlcclxuICAgICAgICBsb2cuaW5mbygnXHU1REYyXHU0RTNBIFNub3dMdW1hIFx1NjNBN1x1NTIzNlx1NTNGMFx1ODFFQVx1NTJBOFx1NzUxRlx1NjIxMFx1NUJDNlx1NzgwMScpXHJcbiAgICAgIH1cclxuICAgICAgZW52LlNOT1dMVU1BX1dFQlVJX0JPT1RTVFJBUF9QQVNTV09SRCA9IHB3XHJcbiAgICB9XHJcbiAgICBsZXQgcHJvYzogQ2hpbGRQcm9jZXNzXHJcbiAgICB0cnkge1xyXG4gICAgICBwcm9jID0gc3Bhd24oZXhlLCBbJy4vaW5kZXgubWpzJ10sIHtcclxuICAgICAgICBjd2Q6IGluc3QuZGlyLFxyXG4gICAgICAgIGVudixcclxuICAgICAgICB3aW5kb3dzSGlkZTogdHJ1ZSxcclxuICAgICAgICBkZXRhY2hlZDogZmFsc2UsXHJcbiAgICAgICAgc3RkaW86IFsnaWdub3JlJywgJ3BpcGUnLCAncGlwZSddLFxyXG4gICAgICB9KVxyXG4gICAgfSBjYXRjaCAoZXJyb3IpIHtcclxuICAgICAgcmV0dXJuIHsgb2s6IGZhbHNlLCBtZXNzYWdlOiBgXHU1NDJGXHU1MkE4XHU1OTMxXHU4RDI1XHVGRjFBJHsoZXJyb3IgYXMgRXJyb3IpLm1lc3NhZ2V9YCB9XHJcbiAgICB9XHJcbiAgICBjaGlsZCA9IHByb2NcclxuICAgIC8vIFx1NjM2Mlx1OEZEQlx1N0EwQlx1NEU4Nlx1RkYwQ1x1NjVFNyB0b2tlbiBcdTRFMDBcdTVGOEJcdTRGNUNcdTVFOUZcclxuICAgIHdlYnVpLnJlc2V0VG9rZW4oKVxyXG4gICAgLyoqXHJcbiAgICAgKiBcdThGNkNcdTUzRDFcdTVCNTBcdThGREJcdTdBMEJcdThGOTNcdTUxRkFcdUZGMUFcdTUzRUFcdTc1NTlcdTYzOTJcdTk2OUNcdTk3MDBcdTg5ODFcdTc2ODRcdTU0NEFcdThCNjZcdTRFMEVcdTUxNzNcdTk1MkVcdTcyQjZcdTYwMDFcdUZGMUJcdTUxRURcdTYzNkVcdTMwMDFcdTgwNEFcdTU5MjlcdTY2MEVcdTdFQzZcdTU0OENcdTRGOEJcdTg4NENcdTdFREZcdThCQTFcdTRFMERcdThGREJcdTY1RTVcdTVGRDdcdTMwMDJcclxuICAgICAqIEBwYXJhbSBjaHVuayBcdTRFMDBcdTZCQjVcdThGOTNcdTUxRkFcdTMwMDJcclxuICAgICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAgICovXHJcbiAgICBjb25zdCByZWxheSA9IChjaHVuazogQnVmZmVyKTogdm9pZCA9PiB7XHJcbiAgICAgIGZvciAoY29uc3QgbGluZSBvZiBjaHVuay50b1N0cmluZygndXRmOCcpLnNwbGl0KC9cXHI/XFxuLykpIHtcclxuICAgICAgICBjb25zdCB0ZXh0ID0gbGluZS50cmltKClcclxuICAgICAgICBpZiAoIXRleHQpIGNvbnRpbnVlXHJcbiAgICAgICAgaWYgKC9cdTVCQzZcdTc4MDF8cGFzc3dvcmR8Y3JlZGVudGlhbHxcdTUxRURcdTYzNkV8dG9rZW4vaS50ZXN0KHRleHQpKSBjb250aW51ZVxyXG4gICAgICAgIGlmICh0ZXh0LmluY2x1ZGVzKCdbRXZlbnRdJykgfHwgdGV4dC5pbmNsdWRlcygnW0JyaWRnZS5BY3Rpb25dJykpIGNvbnRpbnVlXHJcbiAgICAgICAgLy8gXHU3NjdEXHU1NDBEXHU1MzU1XHVGRjFBXHU1NDRBXHU4QjY2L1x1OTUxOVx1OEJFRlx1MzAwMVx1NjNBNVx1NTE2NVx1NkQ0MVx1N0EwQlx1MzAwMU9uZUJvdCBcdTcyQjZcdTYwMDFcdTRFMEVcdTU0MkZcdTUyQThcdTY4MDdcdThCQjBcdUZGMUJcdTgwNTRcdTdDRkJcdTRFQkFcdTdGMTNcdTVCNThcdTdCNDlcdTRGOEJcdTg4NENcdTdFREZcdThCQTFcdTc2RjRcdTYzQTVcdTRFMjJcdTYzODlcdTMwMDJcclxuICAgICAgICBpZiAodGV4dC5pbmNsdWRlcygncmtleXMgbG9hZGVkJykpIGNvbnRpbnVlXHJcbiAgICAgICAgY29uc3QgaW1wb3J0YW50ID0gUkVMQVlfS0VFUC50ZXN0KHRleHQpIHx8IFJFTEFZX1dBUk1VUF9GQUlMRUQudGVzdCh0ZXh0KVxyXG4gICAgICAgIGlmICghaW1wb3J0YW50KSBjb250aW51ZVxyXG4gICAgICAgIGNvbnN0IGN1dCA9IHRleHQuc2xpY2UoMCwgNDAwKVxyXG4gICAgICAgIC8vIFx1NjI4QSBTbm93THVtYSBcdTgxRUFcdTVFMjZcdTc2ODRcdTdFQTdcdTUyMkJcdTVFMjZcdThGQzdcdTY3NjVcdUZGMENcdTk3NjJcdTY3N0ZcdTYzMDlcdTdFQTdcdTUyMkJcdThGQzdcdTZFRTRcdTY1RjZcdTU0NEFcdThCNjZcdTRFMERcdTRGMUFcdTg4QUIgZGVidWcgXHU2REY5XHU2Q0ExXHUzMDAyXHJcbiAgICAgICAgaWYgKC9cXGIoRVJST1J8RkFUQUwpXFxiLy50ZXN0KHRleHQpKSBsb2cuZXJyb3IoY3V0KVxyXG4gICAgICAgIGVsc2UgaWYgKC9cXGJXQVJOXFxiLy50ZXN0KHRleHQpKSBsb2cud2FybihjdXQpXHJcbiAgICAgICAgZWxzZSBsb2cuZGVidWcoY3V0KVxyXG4gICAgICB9XHJcbiAgICB9XHJcbiAgICBwcm9jLnN0ZG91dD8ub24oJ2RhdGEnLCByZWxheSlcclxuICAgIHByb2Muc3RkZXJyPy5vbignZGF0YScsIHJlbGF5KVxyXG4gICAgcHJvYy5vbignZXhpdCcsIChjb2RlKSA9PiB7XHJcbiAgICAgIGxvZy53YXJuKGBTbm93THVtYSBcdTkwMDBcdTUxRkFcdTRFODZcdUZGMDhjb2RlICR7Y29kZX1cdUZGMDlgKVxyXG4gICAgICBpZiAoY2hpbGQgPT09IHByb2MpIGNoaWxkID0gbnVsbFxyXG4gICAgfSlcclxuICAgIHByb2Mub24oJ2Vycm9yJywgKGVycm9yKSA9PiB7XHJcbiAgICAgIGxvZy53YXJuKCdcdTU0MkZcdTUyQTggU25vd0x1bWEgXHU1MUZBXHU5NTE5XHVGRjFBJywgZXJyb3IubWVzc2FnZSlcclxuICAgICAgaWYgKGNoaWxkID09PSBwcm9jKSBjaGlsZCA9IG51bGxcclxuICAgIH0pXHJcbiAgICBsb2cuaW5mbyhgXHU1REYyXHU1NzI4XHU1NDBFXHU1M0YwXHU1NDJGXHU1MkE4IFNub3dMdW1hXHVGRjA4cGlkICR7cHJvYy5waWQgPz8gJz8nfVx1RkYwOWApXHJcblxyXG4gICAgZm9yIChsZXQgd2FpdGVkID0gMDsgd2FpdGVkIDwgU1RBUlRfVElNRU9VVDsgd2FpdGVkICs9IFNUQVJUX0lOVEVSVkFMKSB7XHJcbiAgICAgIGF3YWl0IHNsZWVwKFNUQVJUX0lOVEVSVkFMKVxyXG4gICAgICBpZiAoYXdhaXQgd2VidWkucnVubmluZygpKSB7XHJcbiAgICAgICAgbG9nLmluZm8oYFNub3dMdW1hIFx1NjNBN1x1NTIzNlx1NTNGMFx1NURGMlx1NTQyRlx1NTJBOFx1RkYwOCR7d2VidWkuYmFzZSgpfVx1RkYwOWApXHJcbiAgICAgICAgLy8gXHU1MjFBXHU1NDJGXHU1MkE4XHU2NUY2XHU1QkM2XHU3ODAxXHU2NjJGXHU2M0QyXHU0RUY2XHU4MUVBXHU1REYxXHU0RUE0XHU4RkM3XHU1M0JCXHU3Njg0XHVGRjBDXHU3NjdCXHU1RjU1XHU0RTAwXHU2QjIxXHU1RkM1XHU2MjEwXHVGRjFCXHU0RTRCXHU1NDBFXHU5NzYyXHU2NzdGXHU1QzMxXHU4MEZEXHU2NjNFXHU3OTNBXHU1MUM2XHU3ODZFXHU3MkI2XHU2MDAxXHJcbiAgICAgICAgdm9pZCB3ZWJ1aS5sb2dpbigpLmNhdGNoKCgpID0+IHt9KVxyXG4gICAgICAgIHJldHVybiB7IG9rOiB0cnVlLCBtZXNzYWdlOiAnXHU1REYyXHU1NDJGXHU1MkE4JyB9XHJcbiAgICAgIH1cclxuICAgICAgaWYgKCFhbGl2ZSgpKSByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6ICdTbm93THVtYSBcdTU0MkZcdTUyQThcdTU0MEVcdTlBNkNcdTRFMEFcdTkwMDBcdTUxRkFcdTRFODZcdUZGMDhcdTc3MEJcdTY1RTVcdTVGRDdcdTkxQ0NcdTc2ODQgc25vd2x1bWEgXHU2QkI1XHVGRjA5JyB9XHJcbiAgICB9XHJcbiAgICByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6ICdcdTdCNDlcdTRFODYgMjAgXHU3OUQyXHU2M0E3XHU1MjM2XHU1M0YwXHU4RkQ4XHU2Q0ExXHU4RDc3XHU2NzY1XHVGRjA4XHU3NzBCXHU2NUU1XHU1RkQ3XHU5MUNDXHU3Njg0IHNub3dsdW1hIFx1NkJCNVx1RkYwOScgfVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU1NDJGXHU1MkE4XHU0RTAwXHU2QjIxXHVGRjA4XHU4RkRFXHU3MEI5XHU1OTBEXHU3NTI4XHU1NDBDXHU0RTAwXHU0RTJBIFByb21pc2VcdUZGMDlcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTU0MkZcdTUyQThcdTdFRDNcdTY3OUNcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBzdGFydE9uY2UoKTogUHJvbWlzZTxTbm93THVtYVJlc3VsdD4ge1xyXG4gICAgaWYgKCFwZW5kaW5nKSB7XHJcbiAgICAgIHBlbmRpbmcgPSBsYXVuY2goKS5maW5hbGx5KCgpID0+IHtcclxuICAgICAgICBwZW5kaW5nID0gbnVsbFxyXG4gICAgICB9KVxyXG4gICAgfVxyXG4gICAgcmV0dXJuIHBlbmRpbmdcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1OEZEOVx1NEUyQVx1OEZEQlx1N0EwQlx1OEZEOFx1NTcyOFx1NEUwRFx1NTcyOFx1RkYwOFx1NTIyNFx1NjVBRCBRUSBcdTY2MkZcdTU0MjZcdTg4QUJcdTUxNzNcdTYzODlcdUZGMUJcdTRFMERcdTRGOURcdThENTYgU25vd0x1bWEgXHU2M0E3XHU1MjM2XHU1M0YwXHU3NjdCXHU1RjU1XHVGRjA5XHUzMDAyXHJcbiAgICogQHBhcmFtIHBpZCBcdThGREJcdTdBMEJcdTUzRjdcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdThGREJcdTdBMEJcdTVCNThcdTU3MjhcdUZGMDhcdTU0MkJcdTY1RTBcdTY3NDNcdTk2NTBcdTY3RTVcdThCRTJcdUZGMENcdTkwQTNcdTRFNUZcdThCRjRcdTY2MEVcdTVCODNcdThGRDhcdTZEM0JcdTc3NDBcdUZGMDlcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBwaWRBbGl2ZShwaWQ6IG51bWJlcik6IGJvb2xlYW4ge1xyXG4gICAgdHJ5IHtcclxuICAgICAgcHJvY2Vzcy5raWxsKHBpZCwgMClcclxuICAgICAgcmV0dXJuIHRydWVcclxuICAgIH0gY2F0Y2ggKGVycm9yKSB7XHJcbiAgICAgIC8vIEVTUkNIID0gXHU4RkRCXHU3QTBCXHU0RTBEXHU1QjU4XHU1NzI4XHVGRjFCRVBFUk0gPSBcdThGREJcdTdBMEJcdTU3MjhcdTRGNDZcdTZDQTFcdTY3NDNcdTk2NTBcdUZGMENcdTRFQ0RcdTcxMzZcdTdCOTdcdTZEM0JcdTc3NDBcclxuICAgICAgcmV0dXJuIChlcnJvciBhcyBOb2RlSlMuRXJybm9FeGNlcHRpb24pLmNvZGUgPT09ICdFUEVSTSdcclxuICAgIH1cclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NTQwRVx1NTNGMFx1NUJGOVx1OEQyNlx1RkYxQVx1OEJBOVx1MzAwQ1FRIFx1NURGMlx1NjNBNVx1NTE2NVx1MzAwRFx1OERERlx1NEUwQVx1NzcxRlx1NUI5RVx1NzJCNlx1NjAwMVx1RkYwOFx1NTNFQVx1OEJCMFx1NzJCNlx1NjAwMVx1N0ZGQlx1OEY2Q1x1RkYwQ1x1NEUwRFx1NTIzN1x1NjVGNlx1OTVGNFx1N0VCRlx1RkYwOVx1MzAwMlxyXG4gICAqIEBwYXJhbSBydW5uaW5nIFx1NUY1M1x1NTI0RFx1NjNBMlx1NkQ0Qlx1NTIzMFx1NzY4NCBTbm93THVtYSBcdThGRDBcdTg4NENcdTcyQjZcdTYwMDFcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICAgKi9cclxuICBhc3luYyBmdW5jdGlvbiByZWNvbmNpbGVBdHRhY2gocnVubmluZzogYm9vbGVhbik6IFByb21pc2U8dm9pZD4ge1xyXG4gICAgaWYgKCFydW5uaW5nKSB7XHJcbiAgICAgIC8vIFNub3dMdW1hIFx1NkNBMVx1NEU4Nlx1RkYwQ1x1NkNFOFx1NTE2NVx1OTY4Rlx1NUI4M1x1NEUwMFx1OEQ3N1x1NkNBMVx1RkYxQVx1NjVFN1x1N0VEM1x1OEJCQVx1MzAwMVx1OEZEQlx1N0EwQlx1NTNGN1x1MzAwMVx1NUY4NVx1NjgzOFx1NUJGOVx1NEUwMFx1NUY4Qlx1NEY1Q1x1NUU5RlxyXG4gICAgICBpZiAobGFzdEF0dGFjaC5vaykge1xyXG4gICAgICAgIGxhc3RBdHRhY2ggPSB7IGF0OiAwLCBvazogZmFsc2UsIG1lc3NhZ2U6ICcnIH1cclxuICAgICAgICBsb2cuaW5mbygnU25vd0x1bWEgXHU1REYyXHU1MDVDXHU2QjYyXHVGRjBDXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU3Njg0XHU2M0E1XHU1MTY1XHU0RTAwXHU1RTc2XHU1OTMxXHU2NTQ4JylcclxuICAgICAgfVxyXG4gICAgICBsYXN0SW5qZWN0ZWRQaWQgPSBudWxsXHJcbiAgICAgIHBlbmRpbmdWZXJpZnkgPSBudWxsXHJcbiAgICAgIHJldHVyblxyXG4gICAgfVxyXG4gICAgLy8gXHU3QjJDXHU0RTAwXHU5MDUzXHVGRjA4XHU0RTBEXHU5NzAwXHU4OTgxXHU2M0E3XHU1MjM2XHU1M0YwXHU3NjdCXHU1RjU1XHVGRjA5XHVGRjFBXHU2MjExXHU0RUVDXHU2Q0U4XHU1MTY1XHU4RkM3XHU3Njg0XHU5MEEzXHU0RTJBIFFRIFx1OEZEQlx1N0EwQlx1NkNBMVx1NEU4Nlx1RkYwQ1x1NkNFOFx1NTE2NVx1NEUwMFx1NUI5QVx1OERERlx1Nzc0MFx1NkNBMVx1NEU4NlxyXG4gICAgaWYgKGxhc3RJbmplY3RlZFBpZCAhPT0gbnVsbCAmJiAhcGlkQWxpdmUobGFzdEluamVjdGVkUGlkKSkge1xyXG4gICAgICBjb25zdCBwaWQgPSBsYXN0SW5qZWN0ZWRQaWRcclxuICAgICAgbGFzdEF0dGFjaCA9IHsgYXQ6IDAsIG9rOiBmYWxzZSwgbWVzc2FnZTogJycgfVxyXG4gICAgICBsYXN0SW5qZWN0ZWRQaWQgPSBudWxsXHJcbiAgICAgIGlmIChwZW5kaW5nVmVyaWZ5ID09PSBwaWQpIHBlbmRpbmdWZXJpZnkgPSBudWxsXHJcbiAgICAgIGxvZy5pbmZvKGBcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTc2ODQgUVEgXHU4RkRCXHU3QTBCXHVGRjA4cGlkICR7cGlkfVx1RkYwOVx1NURGMlx1OTAwMFx1NTFGQVx1RkYwQ1x1NjNBNVx1NTE2NVx1NzJCNlx1NjAwMVx1NURGMlx1NjZGNFx1NkI2M1x1NEUzQVx1NjcyQVx1NjNBNVx1NTE2NWApXHJcbiAgICAgIHJldHVyblxyXG4gICAgfVxyXG4gICAgLy8gXHU1Rjg1XHU2ODM4XHU1QkY5XHU3Njg0XHU4RkRCXHU3QTBCXHU0RTVGXHU2Q0ExXHU0RTg2XHVGRjFBXHU2Q0ExXHU2NzA5IGhvb2sgXHU1M0VGXHU2ODM4XHU1QkY5XHVGRjBDXHU2MjRCXHU2N0M0XHU0RTAwXHU4RDc3XHU0RjVDXHU1RTlGXHJcbiAgICBpZiAocGVuZGluZ1ZlcmlmeSAhPT0gbnVsbCAmJiAhcGlkQWxpdmUocGVuZGluZ1ZlcmlmeSkpIHBlbmRpbmdWZXJpZnkgPSBudWxsXHJcbiAgICAvLyBcdTdCMkNcdTRFOENcdTkwNTNcdTk3MDBcdTg5ODFcdTc2N0JcdTVGNTVcdUZGMUFcdTZDQTEgdG9rZW4gXHU2NUY2XHU4REYzXHU4RkM3XHU4RkRCXHU3QTBCXHU2ODM4XHU1QkY5XHVGRjBDXHU3RUREXHU0RTBEXHU0RTNBXHU0RTg2XHU1QkY5XHU4RDI2XHU1M0JCXHU2MjUzIC9hcGkvbG9naW5cclxuICAgIGlmICghd2VidWkuaGFzVG9rZW4oKSkgcmV0dXJuXHJcbiAgICBpZiAoRGF0ZS5ub3coKSAtIGxhc3RSZWNvbmNpbGVBdCA8IFJFQ09OQ0lMRV9JTlRFUlZBTCkgcmV0dXJuXHJcbiAgICBsYXN0UmVjb25jaWxlQXQgPSBEYXRlLm5vdygpXHJcbiAgICAvLyBcdTUyMUFcdTYzQTVcdTUxNjVcdTYyMTBcdTUyOUZcdTc2ODRcdTUxRTBcdTc5RDJcdTUxODUgaG9vayBcdThGREVcdTYzQTVcdTUzRUZcdTgwRkRcdThGRDhcdTZDQTFcdTVFRkFcdTU5N0RcdUZGMENcdThGRDlcdTY3MUZcdTk1RjRcdTUzRUFcdTg4NjVcdTRFMERcdTRGNUNcdTVFOUZcclxuICAgIGNvbnN0IGluR3JhY2UgPSBsYXN0QXR0YWNoLm9rICYmIERhdGUubm93KCkgLSBsYXN0QXR0YWNoLmF0IDwgUkVDT05DSUxFX0dSQUNFXHJcbiAgICBsZXQgbGlzdDogU25vd0x1bWFQcm9jZXNzW11cclxuICAgIHRyeSB7XHJcbiAgICAgIGxpc3QgPSBhd2FpdCB3ZWJ1aS5wcm9jZXNzZXMoKVxyXG4gICAgfSBjYXRjaCB7XHJcbiAgICAgIC8vIFx1NjNBN1x1NTIzNlx1NTNGMFx1OEZEOVx1OEY2RVx1NkNBMVx1NTZERVx1OEJERFx1RkYxQVx1NEZERFx1NjMwMVx1NzNCMFx1NzJCNlx1RkYwQ1x1NEUwQlx1NEUwMFx1OEY2RVx1NTE4RFx1NUJGOVxyXG4gICAgICByZXR1cm5cclxuICAgIH1cclxuICAgIHJlbWVtYmVyQm90Tmlja25hbWUobGlzdClcclxuICAgIGNvbnN0IGJvdCA9IGJvdFFRKClcclxuICAgIC8qKlxyXG4gICAgICogXHU4RkQ5XHU0RTJBXHU4RkRCXHU3QTBCXHU2NjJGXHU0RTBEXHU2NjJGXHU2MjExXHU0RUVDXHU2Q0U4XHU1MTY1XHU3Njg0XHVGRjA4XHU2NzJDXHU2QjIxXHU4QkIwXHU1RjU1XHU2MjE2XHU1Rjg1XHU2ODM4XHU1QkY5XHU3Njg0XHVGRjA5XHUzMDAyXHU1MjJCXHU0RUJBXHU2MjRCXHU1MkE4XHU2M0E1XHU1MTY1XHU3Njg0XHU4RkRCXHU3QTBCXHU0RTAwXHU1RjhCXHU0RTBEXHU3OEIwXHUzMDAyXHJcbiAgICAgKiBAcGFyYW0gaXRlbSBcdThGREJcdTdBMEJcdTMwMDJcclxuICAgICAqIEByZXR1cm5zIFx1NjYyRiA9IFx1NTNFRlx1NEVFNVx1NjMwOVx1NUJGOVx1OEQyNlx1N0VEM1x1OEJCQVx1NTkwNFx1NzQwNlx1MzAwMlxyXG4gICAgICovXHJcbiAgICBjb25zdCBvdXJzID0gKGl0ZW06IFNub3dMdW1hUHJvY2Vzcyk6IGJvb2xlYW4gPT4gaXRlbS5waWQgPT09IGxhc3RJbmplY3RlZFBpZCB8fCBpdGVtLnBpZCA9PT0gcGVuZGluZ1ZlcmlmeVxyXG4gICAgLy8gXHU4RUFCXHU0RUZEXHU1REYyXHU3ODZFXHU4QkE0XHU0RTE0XHU0RTBEXHU2NjJGXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHVGRjFBXHU3QUNCXHU1MjNCXHU2NEE0XHU5NTAwXHUzMDAyXHU0RTNCXHU0RUJBXHU3Njg0XHU0RTNCXHU1M0Y3XHU3RUREXHU0RTBEXHU4MEZEXHU3NTU5XHU1NzI4IGhvb2sgXHU0RTBBXHVGRjA4XHU4OUMxXHU2NTg3XHU0RUY2XHU1OTM0XHU3Njg0XHU3ODZDXHU3RUE2XHU2NzVGXHVGRjA5XHJcbiAgICBjb25zdCBpbXBvc3RvciA9IGxpc3QuZmluZChcclxuICAgICAgKGl0ZW0pID0+IG91cnMoaXRlbSkgJiYgaXRlbS5pbmplY3RlZCAmJiBib3QgIT09ICcnICYmIGl0ZW0udWluICE9PSAnJyAmJiBpdGVtLnVpbiAhPT0gYm90LFxyXG4gICAgKVxyXG4gICAgaWYgKGltcG9zdG9yKSB7XHJcbiAgICAgIGNvbnN0IHBpZCA9IGltcG9zdG9yLnBpZFxyXG4gICAgICBsZXQgdW5kb25lID0gZmFsc2VcclxuICAgICAgdHJ5IHtcclxuICAgICAgICB1bmRvbmUgPSAoYXdhaXQgd2VidWkudW5sb2FkKHBpZCkpLm9rXHJcbiAgICAgIH0gY2F0Y2ggKGVycm9yKSB7XHJcbiAgICAgICAgbG9nLndhcm4oYFx1NjRBNFx1OTUwMCBwaWQgJHtwaWR9IFx1NzY4NFx1NkNFOFx1NTE2NVx1NTFGQVx1OTUxOVx1RkYxQSR7KGVycm9yIGFzIEVycm9yKS5tZXNzYWdlfWApXHJcbiAgICAgIH1cclxuICAgICAgaWYgKHVuZG9uZSkge1xyXG4gICAgICAgIGxhc3RBdHRhY2ggPSB7XHJcbiAgICAgICAgICBhdDogRGF0ZS5ub3coKSxcclxuICAgICAgICAgIG9rOiBmYWxzZSxcclxuICAgICAgICAgIG1lc3NhZ2U6IGBwaWQgJHtwaWR9IFx1NzY3Qlx1NUY1NVx1NzY4NFx1NjYyRiAke2ltcG9zdG9yLnVpbn1cdUZGMENcdTRFMERcdTY2MkZcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjcgJHtib3R9XHVGRjBDXHU1REYyXHU2NEE0XHU5NTAwXHU2M0E1XHU1MTY1YCxcclxuICAgICAgICB9XHJcbiAgICAgICAgbGFzdEluamVjdGVkUGlkID0gbnVsbFxyXG4gICAgICAgIHBlbmRpbmdWZXJpZnkgPSBudWxsXHJcbiAgICAgICAgbG9nLndhcm4obGFzdEF0dGFjaC5tZXNzYWdlKVxyXG4gICAgICB9IGVsc2Uge1xyXG4gICAgICAgIC8vIFx1NjRBNFx1NEUwRFx1NjM4OVx1NUMzMVx1NjMwOVx1NjcyQVx1NjNBNVx1NTE2NVx1NTkwNFx1NzQwNlx1RkYwQ1x1NEUwQlx1NEUwMFx1OEY2RVx1NjNBNVx1Nzc0MFx1NjRBNFx1RkYxQVx1NTIyQlx1OEJBOVx1OTUxOVx1OEJFRlx1OEQyNlx1NTNGN1x1NEUwMFx1NzZGNFx1NjMwMlx1NTcyOCBob29rIFx1NEUwQVxyXG4gICAgICAgIGxhc3RBdHRhY2ggPSB7IGF0OiAwLCBvazogZmFsc2UsIG1lc3NhZ2U6ICcnIH1cclxuICAgICAgICBsb2cud2FybihgcGlkICR7cGlkfSBcdTc2N0JcdTVGNTVcdTc2ODRcdTY2MkYgJHtpbXBvc3Rvci51aW59XHVGRjBDXHU0RTBEXHU2NjJGXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3ICR7Ym90fVx1RkYwQ1x1NEY0Nlx1NjRBNFx1OTUwMFx1NkNFOFx1NTE2NVx1NTkzMVx1OEQyNVx1RkYwQ1x1NEUwQlx1NEUwMFx1OEY2RVx1OTFDRFx1OEJENWApXHJcbiAgICAgIH1cclxuICAgICAgcmV0dXJuXHJcbiAgICB9XHJcbiAgICAvLyBcdTUzRUFcdThCQTRcdTMwMENcdThEMjZcdTUzRjdcdTc4NkVcdThCQTRcdTY2MkZcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTMwMERcdTc2ODRcdThGREJcdTdBMEJcdUZGMUJcdThCQTRcdTRFMERcdTUxRkFcdTUzRjdcdTc2ODRcdTdFRERcdTRFMERcdTUzNDdcdTdFQTdcdTYyMTBcdTVERjJcdTYzQTVcdTUxNjVcclxuICAgIGNvbnN0IG1pbmUgPSBsaXN0LmZpbmQoKGl0ZW0pID0+IGl0ZW0uaW5qZWN0ZWQgJiYgaXRlbS5jb25uZWN0ZWQgJiYgYm90ICE9PSAnJyAmJiBpdGVtLnVpbiA9PT0gYm90KVxyXG4gICAgLy8gXHU2MjExXHU0RUVDXHU2Q0U4XHU1MTY1XHU3Njg0XHU4RkRCXHU3QTBCXHU4RkQ4XHU1NzI4XHUzMDAxXHU4RkRFXHU2M0E1XHU0RTVGXHU2QjYzXHU1RTM4XHVGRjBDXHU1M0VBXHU2NjJGIFNub3dMdW1hIFx1OEZEOFx1NkNBMVx1NjJBNVx1NTFGQVx1OEQyNlx1NTNGN1x1RkYxQVx1NEZERFx1NjMwMVx1NUY4NVx1NjgzOFx1NUJGOVx1RkYwQ1x1NjVFMlx1NEUwRFx1NTM0N1x1N0VBN1x1NEU1Rlx1NEUwRFx1NEY1Q1x1NUU5RlxyXG4gICAgY29uc3QgdW5yZXNvbHZlZCA9XHJcbiAgICAgIHBlbmRpbmdWZXJpZnkgIT09IG51bGwgJiZcclxuICAgICAgbGlzdC5zb21lKChpdGVtKSA9PiBpdGVtLnBpZCA9PT0gcGVuZGluZ1ZlcmlmeSAmJiBpdGVtLmluamVjdGVkICYmIGl0ZW0uY29ubmVjdGVkICYmIGl0ZW0udWluID09PSAnJylcclxuICAgIGlmIChtaW5lKSB7XHJcbiAgICAgIGxhc3RJbmplY3RlZFBpZCA9IG1pbmUucGlkXHJcbiAgICAgIGlmICghbGFzdEF0dGFjaC5vaykge1xyXG4gICAgICAgIGxhc3RBdHRhY2ggPSB7IGF0OiBEYXRlLm5vdygpLCBvazogdHJ1ZSwgbWVzc2FnZTogYFx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1RkYwOHBpZCAke21pbmUucGlkfVx1RkYwOVx1NURGMlx1NjNBNVx1NTE2NWAgfVxyXG4gICAgICAgIGxvZy5pbmZvKGBcdTUzRDFcdTczQjBcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTVERjJcdTYzQTVcdTUxNjVcdUZGMDhwaWQgJHttaW5lLnBpZH1cdUZGMDlcdUZGMENcdTYzQTVcdTUxNjVcdTcyQjZcdTYwMDFcdTVERjJcdTY2RjRcdTZCNjNgKVxyXG4gICAgICB9XHJcbiAgICB9IGVsc2UgaWYgKGxhc3RBdHRhY2gub2sgJiYgIWluR3JhY2UgJiYgIXVucmVzb2x2ZWQpIHtcclxuICAgICAgbGFzdEF0dGFjaCA9IHsgYXQ6IDAsIG9rOiBmYWxzZSwgbWVzc2FnZTogJycgfVxyXG4gICAgICAvLyBob29rIFx1OEZEOFx1NTcyOFx1NzY4NFx1NEZERFx1NzU1OVx1OEZEQlx1N0EwQlx1NTNGN1x1RkYwOFx1NjRBNFx1OTUwMFx1NjVGNlx1NzUyOFx1RkYwOVx1RkYwQ2hvb2sgXHU2Q0ExXHU0RTg2XHU3Njg0XHU0RTIyXHU2Mzg5XHVGRjFCXHU2ODM4XHU1QkY5XHU2MjRCXHU2N0M0XHU1M0VBXHU1NzI4IGhvb2sgXHU2Q0ExXHU0RTg2XHU2NUY2XHU0RjVDXHU1RTlGXHJcbiAgICAgIGNvbnN0IGhvb2tlZCA9IGxhc3RJbmplY3RlZFBpZCAhPT0gbnVsbCAmJiBsaXN0LnNvbWUoKGl0ZW0pID0+IGl0ZW0ucGlkID09PSBsYXN0SW5qZWN0ZWRQaWQgJiYgaXRlbS5pbmplY3RlZClcclxuICAgICAgaWYgKCFob29rZWQpIGxhc3RJbmplY3RlZFBpZCA9IG51bGxcclxuICAgICAgaWYgKHBlbmRpbmdWZXJpZnkgIT09IG51bGwgJiYgIWxpc3Quc29tZSgoaXRlbSkgPT4gaXRlbS5waWQgPT09IHBlbmRpbmdWZXJpZnkgJiYgaXRlbS5pbmplY3RlZCkpIHtcclxuICAgICAgICBwZW5kaW5nVmVyaWZ5ID0gbnVsbFxyXG4gICAgICB9XHJcbiAgICAgIGxvZy5pbmZvKCdcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTc2ODRcdTYzQTVcdTUxNjVcdTVERjJcdTU5MzFcdTY1NDhcdUZGMDhcdThGREJcdTdBMEJcdTRFMERcdTU3MjhcdTYyMTYgaG9vayBcdTg4QUJcdTY0QTRcdTk1MDBcdUZGMDlcdUZGMENcdTYzQTVcdTUxNjVcdTcyQjZcdTYwMDFcdTVERjJcdTY2RjRcdTZCNjNcdTRFM0FcdTY3MkFcdTYzQTVcdTUxNjUnKVxyXG4gICAgfVxyXG4gIH1cclxuXHJcbiAgcmV0dXJuIHtcclxuICAgIGFzeW5jIHJ1bm5pbmcoKTogUHJvbWlzZTxib29sZWFuPiB7XHJcbiAgICAgIHJldHVybiBhbGl2ZSgpIHx8IChhd2FpdCB3ZWJ1aS5ydW5uaW5nKCkpIHx8IChhd2FpdCBwcm9iZUxpc3RlbmluZygpKVxyXG4gICAgfSxcclxuICAgIGlzU3RhcnRpbmcoKTogYm9vbGVhbiB7XHJcbiAgICAgIHJldHVybiBwZW5kaW5nICE9PSBudWxsXHJcbiAgICB9LFxyXG4gICAgc3RhcnQ6IHN0YXJ0T25jZSxcclxuICAgIHByb2Nlc3NlcygpOiBQcm9taXNlPFNub3dMdW1hUHJvY2Vzc1tdPiB7XHJcbiAgICAgIHJldHVybiB3ZWJ1aS5wcm9jZXNzZXMoKS50aGVuKChsaXN0KSA9PiB7XHJcbiAgICAgICAgcmVtZW1iZXJCb3ROaWNrbmFtZShsaXN0KVxyXG4gICAgICAgIHJldHVybiBsaXN0XHJcbiAgICAgIH0pXHJcbiAgICB9LFxyXG4gICAgcmVmcmVzaFByb2Nlc3MocGlkOiBudW1iZXIpOiBQcm9taXNlPFNub3dMdW1hUHJvY2VzcyB8IG51bGw+IHtcclxuICAgICAgcmV0dXJuIHdlYnVpLnJlZnJlc2hQcm9jZXNzKHBpZCkudGhlbigocHJvYykgPT4ge1xyXG4gICAgICAgIGlmIChwcm9jKSByZW1lbWJlckJvdE5pY2tuYW1lKFtwcm9jXSlcclxuICAgICAgICByZXR1cm4gcHJvY1xyXG4gICAgICB9KVxyXG4gICAgfSxcclxuICAgIGFzeW5jIGF0dGFjaEJvdChwaWQ/OiBudW1iZXIpOiBQcm9taXNlPEF0dGFjaFJlc3VsdD4ge1xyXG4gICAgICBjb25zdCBib3QgPSBib3RRUSgpXHJcbiAgICAgIGlmICghYm90KSByZXR1cm4gcmVjb3JkKGZhbHNlLCAnXHU4RkQ4XHU2Q0ExXHU1ODZCXHU2NzNBXHU1NjY4XHU0RUJBIFFRIFx1NTNGNycpXHJcbiAgICAgIC8vIFx1OEJGQlx1OEZEQlx1N0EwQlx1NTIxN1x1ODg2OFx1NUZDNVx1OTg3Qlx1OTc2MFx1NjNBN1x1NTIzNlx1NTNGMFx1RkYxQVx1NUI4M1x1NkNBMVx1NTcyOFx1OEREMVx1NjVGNlx1NTE0OFx1N0VEOVx1NTFGQVx1NjYwRVx1Nzg2RVx1NTM5Rlx1NTZFMFx1RkYwQ1x1NTIyQlx1NjI4QSBmZXRjaCBcdTc2ODRcdTVFOTVcdTVDNDJcdTYyQTVcdTk1MTlcdTc2RjRcdTYzQTVcdTc1MjlcdTdFRDlcdTRFM0JcdTRFQkFcclxuICAgICAgaWYgKCEoYXdhaXQgd2VidWkucnVubmluZygpKSkge1xyXG4gICAgICAgIHJldHVybiByZWNvcmQoXHJcbiAgICAgICAgICBmYWxzZSxcclxuICAgICAgICAgIHBlbmRpbmcgPyAnU25vd0x1bWEgXHU2QjYzXHU1NzI4XHU1NDJGXHU1MkE4XHVGRjFBXHU3QjQ5XHU2M0E3XHU1MjM2XHU1M0YwXHU4RDc3XHU2NzY1XHU1MThEXHU2M0E1XHU1MTY1JyA6ICdTbm93THVtYSBcdTY3MkFcdTU0MkZcdTUyQThcdUZGMUFcdTUxNDhcdTU0MkZcdTUyQTggU25vd0x1bWEgXHU1MThEXHU2M0E1XHU1MTY1JyxcclxuICAgICAgICApXHJcbiAgICAgIH1cclxuICAgICAgbGV0IGxpc3Q6IFNub3dMdW1hUHJvY2Vzc1tdXHJcbiAgICAgIHRyeSB7XHJcbiAgICAgICAgbGlzdCA9IGF3YWl0IHdlYnVpLnByb2Nlc3NlcygpXHJcbiAgICAgIH0gY2F0Y2ggKGVycm9yKSB7XHJcbiAgICAgICAgcmV0dXJuIHJlY29yZChmYWxzZSwgYFx1OEJGQlx1NEUwRFx1NTIzMCBRUSBcdThGREJcdTdBMEJcdTUyMTdcdTg4NjhcdUZGMUEke2Rlc2NyaWJlUHJvY2Vzc0xpc3RFcnJvcihlcnJvcil9YClcclxuICAgICAgfVxyXG4gICAgICAvLyBTbm93THVtYSBcdTc2ODRcdThEMjZcdTUzRjdcdTdGMTNcdTVCNThcdTUzRUFcdTU3MjhcdTVCODNcdTgxRUFcdTVERjFcdTg5QzlcdTVGOTdcdTMwMENcdTgxMEZcdTMwMERcdTY1RjZcdTYyNERcdTUyMzdcdTY1QjBcdUZGMUFRUSBcdTkwMDBcdTUxRkFcdTUxOERcdTc2N0JcdTVGNTVcdTU0MEVcdTUzRUZcdTgwRkRcdTRFMDBcdTc2RjRcdTdFRDlcdTY1RTdcdTc2ODQgbnVsbFx1MzAwMlxyXG4gICAgICAvLyBcdTZDQTFcdThCQTRcdTUxRkFcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTMwMDFcdTUzQzhcdTY3MDlcdThCQTRcdTRFMERcdTUxRkFcdTUzRjdcdTc2ODRcdThGREJcdTdBMEJcdTY1RjZcdUZGMENcdTUxNDhcdThCQTlcdTYzQTdcdTUyMzZcdTUzRjBcdTkwMTBcdTRFMkFcdTkxQ0RcdTY1QjBcdTYzQTJcdTZENEJcdUZGMENcdTUxOERcdTYzMTFcdTMwMDJcclxuICAgICAgaWYgKCFsaXN0LnNvbWUoKGl0ZW0pID0+IGl0ZW0udWluID09PSBib3QpICYmIGxpc3Quc29tZSgoaXRlbSkgPT4gIWl0ZW0udWluKSkge1xyXG4gICAgICAgIGxpc3QgPSBhd2FpdCBQcm9taXNlLmFsbChcclxuICAgICAgICAgIGxpc3QubWFwKGFzeW5jIChpdGVtKSA9PiB7XHJcbiAgICAgICAgICAgIGlmIChpdGVtLnVpbikgcmV0dXJuIGl0ZW1cclxuICAgICAgICAgICAgdHJ5IHtcclxuICAgICAgICAgICAgICByZXR1cm4gKGF3YWl0IHdlYnVpLnJlZnJlc2hQcm9jZXNzKGl0ZW0ucGlkKSkgPz8gaXRlbVxyXG4gICAgICAgICAgICB9IGNhdGNoIHtcclxuICAgICAgICAgICAgICByZXR1cm4gaXRlbVxyXG4gICAgICAgICAgICB9XHJcbiAgICAgICAgICB9KSxcclxuICAgICAgICApXHJcbiAgICAgIH1cclxuICAgICAgbGV0IHByb2M6IFNub3dMdW1hUHJvY2VzcyB8IG51bGwgPSBudWxsXHJcbiAgICAgIGxldCByZWFzb24gPSAnJ1xyXG4gICAgICBpZiAodHlwZW9mIHBpZCA9PT0gJ251bWJlcicgJiYgcGlkID4gMCkge1xyXG4gICAgICAgIC8vIFx1NTQxMVx1NUJGQ1x1OTAxMFx1ODg0Q1x1NjNBNVx1NTE2NVx1RkYxQVx1NTNFQVx1OEJBNFx1NzUyOFx1NjIzN1x1NzBCOVx1NzY4NFx1OTBBM1x1NEUwMFx1NEUyQVx1OEZEQlx1N0EwQlx1RkYwQ1x1NEUwRFx1NTE4RFx1NjMwOVx1NTNGN1x1OTFDRFx1NjVCMFx1NjMxMVxyXG4gICAgICAgIGNvbnN0IGZvdW5kID0gbGlzdC5maW5kKChpdGVtKSA9PiBpdGVtLnBpZCA9PT0gcGlkKVxyXG4gICAgICAgIGlmICghZm91bmQpIHJldHVybiByZWNvcmQoZmFsc2UsIGBcdThGREJcdTdBMEIgJHtwaWR9IFx1NURGMlx1N0VDRlx1NEUwRFx1NTcyOFx1NEU4Nlx1RkYwQ1x1NTIzN1x1NjVCMFx1NTIxN1x1ODg2OFx1NTE4RFx1OEJENWApXHJcbiAgICAgICAgaWYgKCFmb3VuZC51aW4pIHJldHVybiByZWNvcmQoZmFsc2UsICdcdThGRDlcdTRFMkFcdThGREJcdTdBMEJcdThCQTRcdTRFMERcdTUxRkFcdTc2N0JcdTVGNTVcdTc2ODRcdTUzRjdcdUZGMUJcdTUxNDhcdTc2N0JcdTVGNTVcdTUyQTlcdTc0MDZcdTUzRjdcdUZGMENcdTdCNDkgU25vd0x1bWEgXHU4QkM2XHU1MjJCXHU1NDBFXHU1MThEXHU4QkQ1JylcclxuICAgICAgICBpZiAoZm91bmQudWluICE9PSBib3QpIHJldHVybiByZWNvcmQoZmFsc2UsIGBcdThGRDlcdTRFMkFcdThGREJcdTdBMEJcdTc2N0JcdTVGNTVcdTc2ODRcdTY2MkYgJHtmb3VuZC51aW59XHVGRjBDXHU0RTBEXHU2NjJGXHU1MkE5XHU3NDA2XHU1M0Y3ICR7Ym90fWApXHJcbiAgICAgICAgcHJvYyA9IGZvdW5kXHJcbiAgICAgIH0gZWxzZSB7XHJcbiAgICAgICAgY29uc3QgcGljayA9IHBpY2tCb3RQcm9jZXNzKGxpc3QsIGJvdClcclxuICAgICAgICBwcm9jID0gcGljay5wcm9jXHJcbiAgICAgICAgcmVhc29uID0gcGljay5yZWFzb25cclxuICAgICAgfVxyXG4gICAgICBpZiAoIXByb2MpIHJldHVybiByZWNvcmQoZmFsc2UsIHJlYXNvbilcclxuICAgICAgcmVtZW1iZXJCb3ROaWNrbmFtZShbcHJvY10pXHJcbiAgICAgIC8vIFx1NTQwQ1x1NEUwMFx1NjVGNlx1OTVGNFx1NTNFQVx1NEZERFx1NzU1OVx1NEUwMFx1NEUyQVx1NjNBNVx1NTE2NVx1RkYxQVx1NjNBNVx1NTE2NVx1NTI0RFx1NTE0OFx1NjRBNFx1OTUwMFx1OTY2NFx1NzZFRVx1NjgwN1x1OEZEQlx1N0EwQlx1NTkxNlx1NjI0MFx1NjcwOVx1NURGMlx1NjNBNVx1NTE2NVx1NzY4NFx1OEZEQlx1N0EwQlxyXG4gICAgICBjb25zdCBzdGFsZSA9IG5ldyBTZXQ8bnVtYmVyPigpXHJcbiAgICAgIGZvciAoY29uc3QgaXRlbSBvZiBsaXN0KSB7XHJcbiAgICAgICAgaWYgKChpdGVtLmluamVjdGVkIHx8IGl0ZW0uY29ubmVjdGVkKSAmJiBpdGVtLnBpZCAhPT0gcHJvYy5waWQpIHN0YWxlLmFkZChpdGVtLnBpZClcclxuICAgICAgfVxyXG4gICAgICBmb3IgKGNvbnN0IG9sZFBpZCBvZiBzdGFsZSkge1xyXG4gICAgICAgIHRyeSB7XHJcbiAgICAgICAgICBjb25zdCB1bmRvbmUgPSBhd2FpdCB3ZWJ1aS51bmxvYWQob2xkUGlkKVxyXG4gICAgICAgICAgaWYgKCF1bmRvbmUub2spIHtcclxuICAgICAgICAgICAgcmV0dXJuIHJlY29yZChcclxuICAgICAgICAgICAgICBmYWxzZSxcclxuICAgICAgICAgICAgICBgXHU1MjA3XHU2MzYyXHU1MkE5XHU3NDA2XHU1M0Y3XHU1OTMxXHU4RDI1XHVGRjFBXHU2NEE0XHU5NTAwIHBpZCAke29sZFBpZH0gXHU3Njg0XHU2M0E1XHU1MTY1XHU2Q0ExXHU2MjEwXHU1MjlGXHVGRjA4JHt1bmRvbmUubWVzc2FnZX1cdUZGMDlcdUZGMENcdTY3MkNcdTZCMjFcdTZDQTFcdTY3MDlcdTYzQTVcdTUxNjVcdTY1QjBcdTUzRjdgLFxyXG4gICAgICAgICAgICApXHJcbiAgICAgICAgICB9XHJcbiAgICAgICAgICBpZiAocGVuZGluZ1ZlcmlmeSA9PT0gb2xkUGlkKSBwZW5kaW5nVmVyaWZ5ID0gbnVsbFxyXG4gICAgICAgICAgaWYgKGxhc3RJbmplY3RlZFBpZCA9PT0gb2xkUGlkKSBsYXN0SW5qZWN0ZWRQaWQgPSBudWxsXHJcbiAgICAgICAgICBsb2cuaW5mbyhgXHU1MjA3XHU2MzYyXHU1MkE5XHU3NDA2XHU1M0Y3XHVGRjFBXHU1REYyXHU2NEE0XHU5NTAwIHBpZCAke29sZFBpZH0gXHU3Njg0XHU2M0E1XHU1MTY1YClcclxuICAgICAgICB9IGNhdGNoIChlcnJvcikge1xyXG4gICAgICAgICAgcmV0dXJuIHJlY29yZChcclxuICAgICAgICAgICAgZmFsc2UsXHJcbiAgICAgICAgICAgIGBcdTUyMDdcdTYzNjJcdTUyQTlcdTc0MDZcdTUzRjdcdTU5MzFcdThEMjVcdUZGMUFcdTY0QTRcdTk1MDAgcGlkICR7b2xkUGlkfSBcdTc2ODRcdTYzQTVcdTUxNjVcdTUxRkFcdTk1MTlcdUZGMDgkeyhlcnJvciBhcyBFcnJvcikubWVzc2FnZX1cdUZGMDlcdUZGMENcdTY3MkNcdTZCMjFcdTZDQTFcdTY3MDlcdTYzQTVcdTUxNjVcdTY1QjBcdTUzRjdgLFxyXG4gICAgICAgICAgKVxyXG4gICAgICAgIH1cclxuICAgICAgfVxyXG4gICAgICBpZiAocHJvYy5pbmplY3RlZCAmJiBwcm9jLmNvbm5lY3RlZCkge1xyXG4gICAgICAgIGxhc3RJbmplY3RlZFBpZCA9IHByb2MucGlkXHJcbiAgICAgICAgbGFzdEF0dGFjaCA9IHsgYXQ6IERhdGUubm93KCksIG9rOiB0cnVlLCBtZXNzYWdlOiBgXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHVGRjA4cGlkICR7cHJvYy5waWR9XHVGRjA5XHU1REYyXHU2M0E1XHU1MTY1YCB9XHJcbiAgICAgICAgcmV0dXJuIGxhc3RBdHRhY2hcclxuICAgICAgfVxyXG4gICAgICB0cnkge1xyXG4gICAgICAgIGNvbnN0IHJlc3VsdCA9IGF3YWl0IHdlYnVpLmxvYWQocHJvYy5waWQpXHJcbiAgICAgICAgaWYgKHJlc3VsdC5vaykgbGFzdEluamVjdGVkUGlkID0gcHJvYy5waWRcclxuICAgICAgICByZXR1cm4gcmVjb3JkKHJlc3VsdC5vaywgcmVzdWx0Lm9rID8gYFx1NURGMlx1NjNBNVx1NTE2NSBRUSBcdThGREJcdTdBMEJcdUZGMDhwaWQgJHtwcm9jLnBpZH1cdUZGMDlgIDogYFx1NjNBNVx1NTE2NVx1NTkzMVx1OEQyNVx1RkYxQSR7cmVzdWx0Lm1lc3NhZ2V9YClcclxuICAgICAgfSBjYXRjaCAoZXJyb3IpIHtcclxuICAgICAgICByZXR1cm4gcmVjb3JkKGZhbHNlLCBgXHU2M0E1XHU1MTY1XHU1OTMxXHU4RDI1XHVGRjFBJHsoZXJyb3IgYXMgRXJyb3IpLm1lc3NhZ2V9YClcclxuICAgICAgfVxyXG4gICAgfSxcclxuICAgIGFzeW5jIHVubG9hZExhc3QocGlkPzogbnVtYmVyKTogUHJvbWlzZTxTbm93THVtYVJlc3VsdD4ge1xyXG4gICAgICBsZXQgdGFyZ2V0ID0gdHlwZW9mIHBpZCA9PT0gJ251bWJlcicgJiYgcGlkID4gMCA/IHBpZCA6IGxhc3RJbmplY3RlZFBpZFxyXG4gICAgICBpZiAoIXRhcmdldCkge1xyXG4gICAgICAgIC8vIFx1NkNBMVx1NjcwOVx1NjcyQ1x1NkIyMVx1OEJCMFx1NUY1NVx1RkYwOFx1NkJENFx1NTk4Mlx1NjYyRlx1NEUwQVx1NkIyMVx1NEYxQVx1OEJERFx1NjNBNVx1NTE2NVx1NzY4NFx1RkYwOVx1RkYxQVx1NjMwOVx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1NjI3RVx1OTBBM1x1NEUyQVx1NURGMlx1NjNBNVx1NTE2NVx1NzY4NFx1OEZEQlx1N0EwQlxyXG4gICAgICAgIHRyeSB7XHJcbiAgICAgICAgICBjb25zdCBsaXN0ID0gYXdhaXQgd2VidWkucHJvY2Vzc2VzKClcclxuICAgICAgICAgIGNvbnN0IGJvdCA9IGJvdFFRKClcclxuICAgICAgICAgIGNvbnN0IGZvdW5kID0gbGlzdC5maW5kKChpdGVtKSA9PiBpdGVtLnVpbiA9PT0gYm90ICYmIChpdGVtLmluamVjdGVkIHx8IGl0ZW0uY29ubmVjdGVkKSlcclxuICAgICAgICAgIHRhcmdldCA9IGZvdW5kPy5waWQgPz8gMFxyXG4gICAgICAgIH0gY2F0Y2ggKGVycm9yKSB7XHJcbiAgICAgICAgICByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6IGBcdThCRkJcdTRFMERcdTUyMzAgUVEgXHU4RkRCXHU3QTBCXHU1MjE3XHU4ODY4XHVGRjFBJHtkZXNjcmliZVByb2Nlc3NMaXN0RXJyb3IoZXJyb3IpfWAgfVxyXG4gICAgICAgIH1cclxuICAgICAgfVxyXG4gICAgICBpZiAoIXRhcmdldCkgcmV0dXJuIHsgb2s6IGZhbHNlLCBtZXNzYWdlOiAnXHU2Q0ExXHU2NzA5XHU1M0VGXHU2NEE0XHU5NTAwXHU3Njg0XHU2M0E1XHU1MTY1XHVGRjFBXHU1MTQ4XHU1NzI4XHU3QjJDIDMgXHU2QjY1XHU2M0E1XHU1MTY1XHU1MkE5XHU3NDA2XHU1M0Y3JyB9XHJcbiAgICAgIHRyeSB7XHJcbiAgICAgICAgY29uc3QgcmVzdWx0ID0gYXdhaXQgd2VidWkudW5sb2FkKHRhcmdldClcclxuICAgICAgICBpZiAocmVzdWx0Lm9rKSB7XHJcbiAgICAgICAgICBwZW5kaW5nVmVyaWZ5ID0gbnVsbFxyXG4gICAgICAgICAgaWYgKGxhc3RJbmplY3RlZFBpZCA9PT0gdGFyZ2V0KSBsYXN0SW5qZWN0ZWRQaWQgPSBudWxsXHJcbiAgICAgICAgICBsYXN0QXR0YWNoID0geyBhdDogRGF0ZS5ub3coKSwgb2s6IGZhbHNlLCBtZXNzYWdlOiBgXHU1REYyXHU2NEE0XHU5NTAwIHBpZCAke3RhcmdldH0gXHU3Njg0XHU2M0E1XHU1MTY1YCB9XHJcbiAgICAgICAgICBsb2cuaW5mbyhsYXN0QXR0YWNoLm1lc3NhZ2UpXHJcbiAgICAgICAgfSBlbHNlIHtcclxuICAgICAgICAgIGxvZy53YXJuKGBcdTY0QTRcdTk1MDAgcGlkICR7dGFyZ2V0fSBcdTc2ODRcdTYzQTVcdTUxNjVcdTU5MzFcdThEMjVcdUZGMUEke3Jlc3VsdC5tZXNzYWdlIHx8ICdcdTY0QTRcdTk1MDBcdTU5MzFcdThEMjUnfWApXHJcbiAgICAgICAgfVxyXG4gICAgICAgIHJldHVybiByZXN1bHRcclxuICAgICAgfSBjYXRjaCAoZXJyb3IpIHtcclxuICAgICAgICByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6IGBcdTY0QTRcdTk1MDBcdTYzQTVcdTUxNjVcdTU5MzFcdThEMjVcdUZGMUEkeyhlcnJvciBhcyBFcnJvcikubWVzc2FnZX1gIH1cclxuICAgICAgfVxyXG4gICAgfSxcclxuICAgIHJlY29uY2lsZUF0dGFjaCxcclxuICAgIGFzeW5jIGNvbmZpcm1Mb2dpbih1aW46IHN0cmluZyk6IFByb21pc2U8Ym9vbGVhbj4ge1xyXG4gICAgICBjb25zdCBib3QgPSBib3RRUSgpXHJcbiAgICAgIGNvbnN0IHBlbmQgPSBwZW5kaW5nVmVyaWZ5XHJcbiAgICAgIGlmIChTdHJpbmcodWluKSA9PT0gYm90KSB7XHJcbiAgICAgICAgaWYgKHBlbmQgIT09IG51bGwpIHtcclxuICAgICAgICAgIHBlbmRpbmdWZXJpZnkgPSBudWxsXHJcbiAgICAgICAgICBsYXN0QXR0YWNoID0geyBhdDogRGF0ZS5ub3coKSwgb2s6IHRydWUsIG1lc3NhZ2U6IGBcdTVERjJcdTY4MzhcdTVCRjlcdUZGMUFwaWQgJHtwZW5kfSBcdTc2N0JcdTVGNTVcdTc2ODRcdTVDMzFcdTY2MkZcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjcgJHtib3R9YCB9XHJcbiAgICAgICAgICBsb2cuaW5mbyhsYXN0QXR0YWNoLm1lc3NhZ2UpXHJcbiAgICAgICAgfVxyXG4gICAgICAgIHJldHVybiB0cnVlXHJcbiAgICAgIH1cclxuICAgICAgcGVuZGluZ1ZlcmlmeSA9IG51bGxcclxuICAgICAgbGV0IHVuZG9uZSA9IGZhbHNlXHJcbiAgICAgIGlmIChwZW5kICE9PSBudWxsKSB7XHJcbiAgICAgICAgaWYgKGxhc3RJbmplY3RlZFBpZCA9PT0gcGVuZCkgbGFzdEluamVjdGVkUGlkID0gbnVsbFxyXG4gICAgICAgIHRyeSB7XHJcbiAgICAgICAgICB1bmRvbmUgPSAoYXdhaXQgd2VidWkudW5sb2FkKHBlbmQpKS5va1xyXG4gICAgICAgIH0gY2F0Y2ggKGVycm9yKSB7XHJcbiAgICAgICAgICBsb2cud2FybignXHU2NEE0XHU5NTAwXHU2M0E1XHU1MTY1XHU1OTMxXHU4RDI1XHVGRjFBJywgKGVycm9yIGFzIEVycm9yKS5tZXNzYWdlKVxyXG4gICAgICAgIH1cclxuICAgICAgfVxyXG4gICAgICBjb25zdCB0YWlsID0gcGVuZCA9PT0gbnVsbCA/ICcnIDogdW5kb25lID8gJ1x1RkYwQ1x1NUU3Nlx1NjRBNFx1OTUwMFx1NEU4Nlx1NjNBNVx1NTE2NScgOiBgXHVGRjFCcGlkICR7cGVuZH0gXHU3Njg0XHU2M0E1XHU1MTY1XHU2NEE0XHU0RTBEXHU2Mzg5XHVGRjBDXHU5MUNEXHU1NDJGXHU5MEEzXHU0RTJBIFFRIFx1NUMzMVx1NkNBMVx1NEU4NmBcclxuICAgICAgcmV0dXJuIHJlY29yZChmYWxzZSwgYFx1OEZERVx1NEUwQVx1NzY4NFx1NjYyRiAke3VpbiB8fCAnXHU2NzJBXHU3N0U1XHU1M0Y3J31cdUZGMENcdTRFMERcdTY2MkZcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjcgJHtib3R9XHVGRjBDXHU1REYyXHU2NUFEXHU1RjAwXHU0RTBEXHU3NTI4JHt0YWlsfWApLm9rXHJcbiAgICB9LFxyXG4gICAgbG9naW5TdGF0ZSgpOiB7IG9rOiBib29sZWFuOyBtZXNzYWdlOiBzdHJpbmc7IGNvZGU6IHN0cmluZyB9IHtcclxuICAgICAgcmV0dXJuIHdlYnVpLmxvZ2luU3RhdGUoKVxyXG4gICAgfSxcclxuICAgIHBhc3N3b3JkKCk6IHN0cmluZyB7XHJcbiAgICAgIHJldHVybiBvcHRpb25zLnBhc3N3b3JkKClcclxuICAgIH0sXHJcbiAgICBhc3luYyByZXNldFBhc3N3b3JkKCk6IFByb21pc2U8U25vd0x1bWFSZXN1bHQ+IHtcclxuICAgICAgY29uc3QgaW5zdCA9IGRldGVjdEluc3RhbGwoZGlyKCkpXHJcbiAgICAgIGlmICghaW5zdC5pbnN0YWxsZWQpIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogaW5zdC5yZWFzb24gfVxyXG4gICAgICBpZiAoY2hpbGQpIHtcclxuICAgICAgICB0cnkge1xyXG4gICAgICAgICAgY2hpbGQua2lsbCgpXHJcbiAgICAgICAgfSBjYXRjaCB7XHJcbiAgICAgICAgICAvLyBcdTVERjJcdTdFQ0ZcdTkwMDBcdTRFODZcclxuICAgICAgICB9XHJcbiAgICAgIH0gZWxzZSBpZiAoYXdhaXQgd2VidWkucnVubmluZygpKSB7XHJcbiAgICAgICAgLy8gXHU0RTBEXHU2NjJGXHU2M0QyXHU0RUY2XHU1NDJGXHU1MkE4XHU3Njg0XHVGRjFBXHU3ODZFXHU4QkE0XHU1MzYwXHU3NzQwXHU2M0E3XHU1MjM2XHU1M0YwXHU3QUVGXHU1M0UzXHU3Njg0XHU1QzMxXHU2NjJGXHU5MTREXHU3RjZFXHU3NkVFXHU1RjU1XHU5MUNDXHU5MEEzXHU0RUZEXHVGRjBDXHU2MjREXHU2NTYyXHU1MDVDXHU1QjgzXHJcbiAgICAgICAgY29uc3QgcGlkID0gYXdhaXQgZmluZFJ1bm5pbmdQaWQoKVxyXG4gICAgICAgIGlmICghcGlkKSByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6ICdcdTY3MDlcdTRFMDBcdTRFMkEgU25vd0x1bWEgXHU1NzI4XHU4RkQwXHU4ODRDXHVGRjBDXHU0RjQ2XHU0RTBEXHU2NjJGXHU5MTREXHU3RjZFXHU3NkVFXHU1RjU1XHU5MUNDXHU5MEEzXHU0RUZEXHVGRjBDXHU2Q0ExXHU2Q0Q1XHU2NkZGXHU0RjYwXHU5MUNEXHU3RjZFJyB9XHJcbiAgICAgICAgdHJ5IHtcclxuICAgICAgICAgIHByb2Nlc3Mua2lsbChwaWQpXHJcbiAgICAgICAgfSBjYXRjaCAoZXJyb3IpIHtcclxuICAgICAgICAgIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogYFx1NTA1Q1x1NEUwRFx1NjM4OVx1NkI2M1x1NTcyOFx1OEZEMFx1ODg0Q1x1NzY4NCBTbm93THVtYVx1RkYxQSR7KGVycm9yIGFzIEVycm9yKS5tZXNzYWdlfWAgfVxyXG4gICAgICAgIH1cclxuICAgICAgfVxyXG4gICAgICBmb3IgKGxldCBpID0gMDsgaSA8IDIwICYmIChhd2FpdCB3ZWJ1aS5ydW5uaW5nKCkpOyBpICs9IDEpIGF3YWl0IHNsZWVwKDUwMClcclxuICAgICAgdHJ5IHtcclxuICAgICAgICB1bmxpbmtTeW5jKGpvaW4oaW5zdC5kaXIsICdjb25maWcnLCAnd2VidWkuanNvbicpKVxyXG4gICAgICB9IGNhdGNoIHtcclxuICAgICAgICAvLyBcdTY3MkNcdTY3NjVcdTVDMzFcdTZDQTFcdTY3MDlcclxuICAgICAgfVxyXG4gICAgICB3ZWJ1aS5yZXNldFRva2VuKClcclxuICAgICAgb3B0aW9ucy5zYXZlUGFzc3dvcmQoZ2VuZXJhdGVQYXNzd29yZCgpLCB0cnVlKVxyXG4gICAgICByZXR1cm4gc3RhcnRPbmNlKClcclxuICAgIH0sXHJcbiAgICBoZWFsTWlzc2luZ1Bhc3N3b3JkLFxyXG4gICAgcmVzZXQoKTogdm9pZCB7XHJcbiAgICAgIGxhc3RBdHRhY2ggPSB7IGF0OiAwLCBvazogZmFsc2UsIG1lc3NhZ2U6ICcnIH1cclxuICAgICAgcGVuZGluZ1ZlcmlmeSA9IG51bGxcclxuICAgICAgbGFzdEluamVjdGVkUGlkID0gbnVsbFxyXG4gICAgICBib3ROaWNrbmFtZSA9ICcnXHJcbiAgICAgIGJvdE5pY2tuYW1lRm9yID0gJydcclxuICAgICAgbGFzdFJlY29uY2lsZUF0ID0gMFxyXG4gICAgICB3ZWJ1aS5yZXNldFRva2VuKClcclxuICAgICAgbG9nLmluZm8oJ1x1NURGMlx1NkUwNVx1N0E3QSBTbm93THVtYSBcdTRGMUFcdThCRERcdTdGMTNcdTVCNTgnKVxyXG4gICAgfSxcclxuICAgIGRpc3Bvc2UoKTogdm9pZCB7XHJcbiAgICAgIGNvbnN0IHByb2MgPSBjaGlsZFxyXG4gICAgICBjaGlsZCA9IG51bGxcclxuICAgICAgaWYgKCFwcm9jIHx8IHByb2MuZXhpdENvZGUgIT09IG51bGwpIHJldHVyblxyXG4gICAgICB0cnkge1xyXG4gICAgICAgIHByb2Mua2lsbCgpXHJcbiAgICAgICAgbG9nLmluZm8oJ1x1NjNEMlx1NEVGNlx1NjUzNlx1NUMzRVx1RkYxQVx1NURGMlx1NTA1Q1x1NjM4OVx1ODFFQVx1NURGMVx1NTQyRlx1NTJBOFx1NzY4NCBTbm93THVtYScpXHJcbiAgICAgIH0gY2F0Y2gge1xyXG4gICAgICAgIC8vIFx1OEZEQlx1N0EwQlx1NURGMlx1N0VDRlx1ODFFQVx1NURGMVx1OTAwMFx1NTFGQVx1NEU4NlxyXG4gICAgICB9XHJcbiAgICB9LFxyXG4gICAgZ2V0IG93bnNQcm9jZXNzKCk6IGJvb2xlYW4ge1xyXG4gICAgICByZXR1cm4gQm9vbGVhbihjaGlsZClcclxuICAgIH0sXHJcbiAgICBnZXQgbGFzdEF0dGFjaCgpOiBBdHRhY2hSZXN1bHQge1xyXG4gICAgICByZXR1cm4gbGFzdEF0dGFjaFxyXG4gICAgfSxcclxuICAgIGdldCBib3ROaWNrbmFtZSgpOiBzdHJpbmcge1xyXG4gICAgICByZXR1cm4gYm90Tmlja25hbWVcclxuICAgIH0sXHJcbiAgICBnZXQgd2VidWlVcmwoKTogc3RyaW5nIHtcclxuICAgICAgcmV0dXJuIGAke3dlYnVpLmJhc2UoKX0vYFxyXG4gICAgfSxcclxuICB9XHJcbn1cclxuIiwgIi8vIEx1bWEgXHUwMEI3IFNub3dMdW1hIFx1NjNBN1x1NTIzNlx1NTNGMFx1RkYwOFdlYlVJXHVGRjA5XHU1QkEyXHU2MjM3XHU3QUVGXHVGRjFBXHU3NjdCXHU1RjU1XHU2MzYyIHRva2VuXHUzMDAxXHU4QkZCIFFRIFx1OEZEQlx1N0EwQlx1NTIxN1x1ODg2OFx1MzAwMVx1NkNFOFx1NTE2NSAvIFx1NjRBNFx1OTUwMFx1NkNFOFx1NTE2NVx1MzAwMlxyXG4vL1xyXG4vLyBcdTUzRUFcdTU3MjggMTI3LjAuMC4xOjx3ZWJ1aVBvcnQ+IFx1NEUwQVx1NTQ4Q1x1NjcyQ1x1NjczQVx1NzY4NCBTbm93THVtYSBcdThCRjRcdThCRERcdUZGMENcdTRFMERcdTc4QjBcdTVCODNcdTc2ODRcdTc1MjhcdTYyMzdcdTUzNEZcdThCQUVcdUZGMDhcdTU0MENcdTYxMEZcdTRFMEVcdTU0MjZcdTc1MzFcdTRFM0JcdTRFQkFcdTUxQjNcdTVCOUFcdUZGMDlcdTMwMDJcclxuLy8gXHU1QkM2XHU3ODAxXHU3NTMxXHU2M0QyXHU0RUY2XHU3NTFGXHU2MjEwXHU1RTc2XHU0RkREXHU1QjU4XHVGRjA4XHU3QjJDXHU0RTAwXHU2QjIxXHU1NDJGXHU1MkE4IFNub3dMdW1hIFx1NjVGNlx1OTAxQVx1OEZDNyBTTk9XTFVNQV9XRUJVSV9CT09UU1RSQVBfUEFTU1dPUkQgXHU0RUE0XHU3RUQ5XHU1QjgzXHVGRjA5XHVGRjBDXHJcbi8vIFx1NjI0MFx1NEVFNVx1OEZEOVx1OTFDQ1x1NTNFQVx1N0JBMVx1MzAwQ1x1NjJGRlx1NUJDNlx1NzgwMVx1NjM2MiB0b2tlblx1MzAwRFx1RkYwQ3Rva2VuIFx1OEZDN1x1NjcxRlx1NjIxNlx1NUJDNlx1NzgwMVx1NTNEOFx1NEU4Nlx1NUMzMVx1OTFDRFx1NjVCMFx1NzY3Qlx1NUY1NVx1MzAwMlxyXG5cclxuaW1wb3J0IHsgcmVnaXN0ZXJTZWNyZXQgfSBmcm9tICcuLi8uLi9jb3JlL3JlZGFjdC5qcydcclxuXHJcbi8qKiBcdTYzQTdcdTUyMzZcdTUzRjBcdTkxQ0NcdTRFMDBcdTRFMkEgUVEgXHU4RkRCXHU3QTBCXHU3Njg0XHU3MkI2XHU2MDAxXHVGRjA4XHU1QjU3XHU2QkI1XHU4OEMxXHU1MjZBXHU4MUVBIC9hcGkvcHJvY2Vzc2VzXHVGRjA5XHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgU25vd0x1bWFQcm9jZXNzIHtcclxuICAvKiogXHU4RkRCXHU3QTBCXHU1M0Y3XHUzMDAyICovXHJcbiAgcGlkOiBudW1iZXJcclxuICAvKiogXHU4RkRCXHU3QTBCXHU1NDBEXHVGRjA4XHU0RTAwXHU4MjJDXHU2NjJGIFFRLmV4ZVx1RkYwOVx1MzAwMiAqL1xyXG4gIG5hbWU6IHN0cmluZ1xyXG4gIC8qKiBTbm93THVtYSBcdTVERjJcdTdFQ0ZcdTYyOEFcdThGRDlcdTRFMkFcdThGREJcdTdBMEIgaG9vayBcdTRFMEFcdTRFODZcdTMwMDIgKi9cclxuICBpbmplY3RlZDogYm9vbGVhblxyXG4gIC8qKiBob29rIFx1NEU0Qlx1NTQwRVx1NzY4NFx1OEZERVx1NjNBNVx1NjYyRlx1NTQyNlx1NkI2M1x1NUUzOFx1MzAwMiAqL1xyXG4gIGNvbm5lY3RlZDogYm9vbGVhblxyXG4gIC8qKiBcdThGRDlcdTRFMkFcdThGREJcdTdBMEJcdTkxQ0NcdTc2ODQgUVEgXHU1REYyXHU3RUNGXHU3NjdCXHU1RjU1XHUzMDAyICovXHJcbiAgbG9nZ2VkSW46IGJvb2xlYW5cclxuICAvKiogU25vd0x1bWEgXHU3RUQ5XHU3Njg0XHU1MzlGXHU1OUNCXHU3MkI2XHU2MDAxXHU2NTg3XHU1QjU3XHUzMDAyICovXHJcbiAgc3RhdHVzOiBzdHJpbmdcclxuICAvKiogU25vd0x1bWEgXHU3RUQ5XHU3Njg0XHU5NTE5XHU4QkVGXHVGRjA4XHU2Q0ExXHU2NzA5XHU1QzMxXHU2NjJGXHU3QTdBXHU0RTMyXHVGRjA5XHUzMDAyICovXHJcbiAgZXJyb3I6IHN0cmluZ1xyXG4gIC8qKiBcdTc2N0JcdTVGNTVcdTc2ODQgUVEgXHU1M0Y3XHVGRjFCXHU4QkE0XHU0RTBEXHU1MUZBXHU2NzY1XHU2NjJGXHU3QTdBXHU0RTMyXHUzMDAyICovXHJcbiAgdWluOiBzdHJpbmdcclxuICAvKiogXHU2NjM1XHU3OUYwXHUzMDAyICovXHJcbiAgbmlja25hbWU6IHN0cmluZ1xyXG59XHJcblxyXG4vKiogXHU2M0E3XHU1MjM2XHU1M0YwXHU1QkEyXHU2MjM3XHU3QUVGXHU5NzAwXHU4OTgxXHU3Njg0XHU4RjkzXHU1MTY1XHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgU25vd0x1bWFXZWJVaU9wdGlvbnMge1xyXG4gIC8qKiBcdTYzQTdcdTUyMzZcdTUzRjBcdTdBRUZcdTUzRTNcdUZGMDhcdTczQjBcdTUzRDZcdUZGMENcdTk3NjJcdTY3N0ZcdTY1MzlcdTRFODZcdTRFMERcdTc1MjhcdTkxQ0RcdTVFRkFcdUZGMDlcdTMwMDIgKi9cclxuICBwb3J0OiAoKSA9PiBudW1iZXJcclxuICAvKiogXHU2M0E3XHU1MjM2XHU1M0YwXHU1QkM2XHU3ODAxXHVGRjA4XHU3M0IwXHU1M0Q2XHVGRjA5XHUzMDAyICovXHJcbiAgcGFzc3dvcmQ6ICgpID0+IHN0cmluZ1xyXG59XHJcblxyXG4vKiogXHU2M0E3XHU1MjM2XHU1M0YwXHU1QkEyXHU2MjM3XHU3QUVGXHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgU25vd0x1bWFXZWJVaSB7XHJcbiAgLyoqIFx1NjNBN1x1NTIzNlx1NTNGMFx1NTczMFx1NTc0MFx1RkYwOFx1OTc2Mlx1Njc3Rlx1NEUwQVx1MzAwQ1x1NjI1M1x1NUYwMFx1NjNBN1x1NTIzNlx1NTNGMFx1MzAwRFx1NzUyOFx1RkYwOVx1MzAwMiAqL1xyXG4gIGJhc2UoKTogc3RyaW5nXHJcbiAgLyoqIFx1NzY3Qlx1NUY1NVx1NjM2MiB0b2tlblx1RkYxQlx1NkNBMVx1NUJDNlx1NzgwMSAvIFx1NUJDNlx1NzgwMVx1NEUwRFx1NUJGOVx1NEYxQVx1NjI5Qlx1OTUxOVx1MzAwMiAqL1xyXG4gIGxvZ2luKCk6IFByb21pc2U8c3RyaW5nPlxyXG4gIC8qKiBcdTYzQTdcdTUyMzZcdTUzRjBcdThGREJcdTdBMEJcdTY2MkZcdTU0MjZcdTU3MjhcdUZGMDhcdTgwRkRcdTU2REUgL2FwaS9zdGF0dXMgXHU1QzMxXHU3Qjk3XHVGRjA5XHUzMDAyICovXHJcbiAgcnVubmluZygpOiBQcm9taXNlPGJvb2xlYW4+XHJcbiAgLyoqIFx1NjcwMFx1OEZEMVx1NEUwMFx1NkIyMVx1NURGMlx1NzdFNVx1NzY4NFx1NzY3Qlx1NUY1NVx1N0VEM1x1OEJCQVx1RkYwOFx1NTNFQVx1OEJGQlx1N0YxM1x1NUI1OFx1RkYwQ1x1NEUwRFx1NEYxQVx1ODlFNlx1NTNEMVx1NzcxRlx1NUI5RVx1NzY3Qlx1NUY1NVx1RkYwOVx1MzAwMiAqL1xyXG4gIGxvZ2luU3RhdGUoKTogeyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nOyBjb2RlOiBzdHJpbmcgfVxyXG4gIC8qKiBcdTYyNEJcdTkxQ0NcdTY3MDlcdTZDQTFcdTY3MDlcdThGRDhcdTU3MjhcdTY3MDlcdTY1NDhcdTY3MUZcdTUxODVcdTc2ODRcdTc2N0JcdTVGNTUgdG9rZW5cdUZGMDhcdTU0MEVcdTUzRjBcdTVCRjlcdThEMjZcdTYzNkVcdTZCNjRcdTUxQjNcdTVCOUFcdTgwRkRcdTRFMERcdTgwRkRcdTY3RTVcdThGREJcdTdBMEJcdTUyMTdcdTg4NjhcdUZGMUJcdTZDQTEgdG9rZW4gXHU1QzMxXHU4REYzXHU4RkM3XHVGRjBDXHU3RUREXHU0RTBEXHU4OUU2XHU1M0QxXHU3NjdCXHU1RjU1XHVGRjA5XHUzMDAyICovXHJcbiAgaGFzVG9rZW4oKTogYm9vbGVhblxyXG4gIC8qKiBcdThCRkIgUVEgXHU4RkRCXHU3QTBCXHU1MjE3XHU4ODY4XHUzMDAyICovXHJcbiAgcHJvY2Vzc2VzKCk6IFByb21pc2U8U25vd0x1bWFQcm9jZXNzW10+XHJcbiAgLyoqXHJcbiAgICogXHU4QkE5IFNub3dMdW1hIFx1OTFDRFx1NjVCMFx1NjNBMlx1NkQ0Qlx1NjdEMFx1NEUyQVx1OEZEQlx1N0EwQlx1NzY3Qlx1NUY1NVx1NzY4NFx1OEQyNlx1NTNGN1x1RkYwOFx1NEYxQVx1NUYzQVx1NTIzNlx1NEY1Q1x1NUU5Rlx1NUI4M1x1NzY4NFx1OEQyNlx1NTNGN1x1N0YxM1x1NUI1OFx1RkYwOVx1RkYwQ1x1OEZENFx1NTZERVx1NjcwMFx1NjVCMFx1NzY4NFx1OEZEQlx1N0EwQlx1NEZFMVx1NjA2Rlx1MzAwMlxyXG4gICAqIEBwYXJhbSBwaWQgXHU4RkRCXHU3QTBCXHU1M0Y3XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NzAwXHU2NUIwXHU4RkRCXHU3QTBCXHU0RkUxXHU2MDZGXHVGRjFCXHU2M0E3XHU1MjM2XHU1M0YwXHU2Q0ExXHU3RUQ5XHU1NkRFXHU2NzY1XHU2NUY2XHU2NjJGIG51bGxcdTMwMDJcclxuICAgKi9cclxuICByZWZyZXNoUHJvY2VzcyhwaWQ6IG51bWJlcik6IFByb21pc2U8U25vd0x1bWFQcm9jZXNzIHwgbnVsbD5cclxuICAvKiogXHU3RUQ5XHU2N0QwXHU0RTJBXHU4RkRCXHU3QTBCXHU2Q0U4XHU1MTY1IGhvb2tcdTMwMDIgKi9cclxuICBsb2FkKHBpZDogbnVtYmVyKTogUHJvbWlzZTx7IG9rOiBib29sZWFuOyBtZXNzYWdlOiBzdHJpbmcgfT5cclxuICAvKiogXHU2NEE0XHU5NTAwXHU2N0QwXHU0RTJBXHU4RkRCXHU3QTBCXHU3Njg0XHU2Q0U4XHU1MTY1XHUzMDAyICovXHJcbiAgdW5sb2FkKHBpZDogbnVtYmVyKTogUHJvbWlzZTx7IG9rOiBib29sZWFuOyBtZXNzYWdlOiBzdHJpbmcgfT5cclxuICAvKiogXHU1RkQ4XHU2Mzg5XHU3RjEzXHU1QjU4XHU3Njg0IHRva2VuXHVGRjA4XHU5MUNEXHU1NDJGIFNub3dMdW1hIC8gXHU2NTM5XHU1QkM2XHU3ODAxXHU1NDBFXHU4QzAzXHU3NTI4XHVGRjA5XHUzMDAyICovXHJcbiAgcmVzZXRUb2tlbigpOiB2b2lkXHJcbn1cclxuXHJcbi8qKiB0b2tlbiBcdTY3MDlcdTY1NDhcdTY3MUZcdUZGMUEzMCBcdTUyMDZcdTk0OUZcdTVDMzFcdTkxQ0RcdTY1QjBcdTc2N0JcdTVGNTVcdTRFMDBcdTZCMjFcdUZGMENcdTkwN0ZcdTUxNERcdTYyRkZcdTc3NDBcdThGQzdcdTY3MUYgdG9rZW4gXHU0RTAwXHU3NkY0IDQwMVx1MzAwMiAqL1xyXG5jb25zdCBUT0tFTl9UVEwgPSAzMCAqIDYwXzAwMFxyXG5cclxuLyoqIFx1NzY3Qlx1NUY1NVx1NTkzMVx1OEQyNVx1NTQwRVx1NzY4NFx1NUMwMVx1OTUwMVx1RkYxQVx1NTQwQ1x1NEUwMFx1NUJDNlx1NzgwMVx1MzAwMVx1NTFCN1x1NTM3NFx1NkNBMVx1NTIzMFx1NEU0Qlx1NTI0RFx1NEUwRFx1NTE4RFx1NjI1MyAvYXBpL2xvZ2luXHVGRjA4XHU5NjMyXHU2QjYyXHU2MjhBXHU1QzFEXHU4QkQ1XHU2QjIxXHU2NTcwXHU4MDE3XHU1MTQ5XHVGRjA5XHUzMDAyICovXHJcbmludGVyZmFjZSBMb2dpbkJsb2NrIHtcclxuICAvKiogXHU4OUU2XHU1M0QxXHU1QzAxXHU5NTAxXHU2NUY2XHU3Njg0XHU1QkM2XHU3ODAxXHVGRjFBXHU1QkM2XHU3ODAxXHU2MzYyXHU0RTg2XHU1QzMxXHU4MUVBXHU1MkE4XHU4OUUzXHU5NjY0XHUzMDAyICovXHJcbiAgcGFzc3dvcmQ6IHN0cmluZ1xyXG4gIC8qKiBcdTVDMDFcdTk1MDFcdTUzOUZcdTU2RTBcdTUyMDZcdTdDN0JcdUZGMDhcdTRFMEUgU25vd0x1bWFXZWJVaUVycm9yLmNvZGUgXHU0RTAwXHU4MUY0XHVGRjA5XHUzMDAyICovXHJcbiAgY29kZTogc3RyaW5nXHJcbiAgLyoqIFx1N0VEOVx1NEUzQlx1NEVCQVx1NzcwQlx1NzY4NFx1OEJGNFx1NjYwRVx1MzAwMiAqL1xyXG4gIG1lc3NhZ2U6IHN0cmluZ1xyXG4gIC8qKiBcdTg5RTNcdTk2NjRcdTY1RjZcdTk1RjRcdUZGMDhcdTZCRUJcdTc5RDJcdUZGMDlcdUZGMUJJbmZpbml0eSA9IFx1N0I0OVx1NUJDNlx1NzgwMVx1NTNEOFx1NjZGNFx1NjIxNiByZXNldFRva2VuIFx1NjI0RFx1ODlFM1x1OTY2NFx1MzAwMiAqL1xyXG4gIHVudGlsOiBudW1iZXJcclxufVxyXG5cclxuLyoqIFx1NjNBN1x1NTIzNlx1NTNGMFx1NjNBNVx1NTNFM1x1OEMwM1x1NzUyOFx1NTkzMVx1OEQyNVx1RkYxQXN0YXR1cyBcdTY2MkYgSFRUUCBcdTcyQjZcdTYwMDFcdTc4MDFcdUZGMENjb2RlIFx1NjYyRlx1NjNEMlx1NEVGNlx1ODFFQVx1NURGMVx1NzY4NFx1NTIwNlx1N0M3Qlx1MzAwMiAqL1xyXG5leHBvcnQgY2xhc3MgU25vd0x1bWFXZWJVaUVycm9yIGV4dGVuZHMgRXJyb3Ige1xyXG4gIHJlYWRvbmx5IHN0YXR1czogbnVtYmVyXHJcbiAgcmVhZG9ubHkgY29kZTogc3RyaW5nXHJcblxyXG4gIC8qKlxyXG4gICAqIEBwYXJhbSBtZXNzYWdlIFx1N0VEOVx1NEUzQlx1NEVCQVx1NzcwQlx1NzY4NFx1OEJGNFx1NjYwRVx1MzAwMlxyXG4gICAqIEBwYXJhbSBvcHRpb25zLnN0YXR1cyBIVFRQIFx1NzJCNlx1NjAwMVx1NzgwMVx1RkYwODAgPSBcdTY4MzlcdTY3MkNcdTZDQTFcdThGREVcdTRFMEFcdUZGMDlcdTMwMDJcclxuICAgKiBAcGFyYW0gb3B0aW9ucy5jb2RlIFx1NTIwNlx1N0M3Qlx1RkYxQW5vLXBhc3N3b3JkIC8gbXVzdC1jaGFuZ2UgLyB1bmF1dGhvcml6ZWQgLyBsb2NrZWQgLyBzdGFsZSAvIG9mZmxpbmVcdTMwMDJcclxuICAgKi9cclxuICBjb25zdHJ1Y3RvcihtZXNzYWdlOiBzdHJpbmcsIG9wdGlvbnM6IHsgc3RhdHVzPzogbnVtYmVyOyBjb2RlPzogc3RyaW5nIH0gPSB7fSkge1xyXG4gICAgc3VwZXIobWVzc2FnZSlcclxuICAgIHRoaXMubmFtZSA9ICdTbm93THVtYVdlYlVpRXJyb3InXHJcbiAgICB0aGlzLnN0YXR1cyA9IG9wdGlvbnMuc3RhdHVzID8/IDBcclxuICAgIHRoaXMuY29kZSA9IG9wdGlvbnMuY29kZSA/PyAnJ1xyXG4gIH1cclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NjI4QVx1NEUwMFx1NEUyQSAvYXBpL3Byb2Nlc3NlcyBcdTY3NjFcdTc2RUVcdTg4QzFcdTUyNkFcdTYyMTBcdTk3NjJcdTY3N0ZcdTc1MjhcdTc2ODRcdTdFRDNcdTY3ODRcdTMwMDJcclxuICogQHBhcmFtIGl0ZW0gXHU2M0E3XHU1MjM2XHU1M0YwXHU4RkQ0XHU1NkRFXHU3Njg0XHU1MzlGXHU1OUNCXHU2NzYxXHU3NkVFXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1OEZEQlx1N0EwQlx1NEZFMVx1NjA2Rlx1RkYxQlx1NEUwRFx1NjYyRlx1NUJGOVx1OEM2MVx1NjIxNiBwaWQgXHU0RTBEXHU1NDA4XHU2Q0Q1XHU2NUY2XHU3RUQ5IG51bGxcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIHRvUHJvY2VzcyhpdGVtOiB1bmtub3duKTogU25vd0x1bWFQcm9jZXNzIHwgbnVsbCB7XHJcbiAgaWYgKCFpdGVtIHx8IHR5cGVvZiBpdGVtICE9PSAnb2JqZWN0JykgcmV0dXJuIG51bGxcclxuICBjb25zdCByYXcgPSBpdGVtIGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+XHJcbiAgY29uc3QgcGlkID0gTnVtYmVyKHJhdy5waWQpIHx8IDBcclxuICBpZiAocGlkIDw9IDApIHJldHVybiBudWxsXHJcbiAgY29uc3QgYWNjb3VudCA9IChyYXcuYWNjb3VudCAmJiB0eXBlb2YgcmF3LmFjY291bnQgPT09ICdvYmplY3QnID8gcmF3LmFjY291bnQgOiB7fSkgYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj5cclxuICAvLyBTbm93THVtYSBcdThCQTRcdTRFMERcdTUxRkFcdTUzRjdcdTY1RjZcdTUzRUZcdTgwRkRcdTdFRDkgbnVsbCAvICcnIC8gJzAnXHVGRjFBXHU3RURGXHU0RTAwXHU2MzA5XHU3QTdBXHU0RTMyXHU1OTA0XHU3NDA2XHVGRjBDXHU1MjJCXHU1RjUzXHU2MjEwXHU3NzFGXHU1QjlFXHU4RDI2XHU1M0Y3XHJcbiAgY29uc3QgcmF3VWluID0gU3RyaW5nKGFjY291bnQudWluID8/IHJhdy51aW4gPz8gJycpLnRyaW0oKVxyXG4gIHJldHVybiB7XHJcbiAgICBwaWQsXHJcbiAgICBuYW1lOiB0eXBlb2YgcmF3Lm5hbWUgPT09ICdzdHJpbmcnID8gcmF3Lm5hbWUgOiAnJyxcclxuICAgIGluamVjdGVkOiByYXcuaW5qZWN0ZWQgPT09IHRydWUsXHJcbiAgICBjb25uZWN0ZWQ6IHJhdy5jb25uZWN0ZWQgPT09IHRydWUsXHJcbiAgICBsb2dnZWRJbjogcmF3LmxvZ2dlZEluID09PSB0cnVlLFxyXG4gICAgc3RhdHVzOiB0eXBlb2YgcmF3LnN0YXR1cyA9PT0gJ3N0cmluZycgPyByYXcuc3RhdHVzIDogJycsXHJcbiAgICBlcnJvcjogdHlwZW9mIHJhdy5lcnJvciA9PT0gJ3N0cmluZycgPyByYXcuZXJyb3IgOiAnJyxcclxuICAgIHVpbjogcmF3VWluID09PSAnMCcgPyAnJyA6IHJhd1VpbixcclxuICAgIG5pY2tuYW1lOiB0eXBlb2YgYWNjb3VudC5uaWNrbmFtZSA9PT0gJ3N0cmluZycgPyBhY2NvdW50Lm5pY2tuYW1lIDogJycsXHJcbiAgfVxyXG59XHJcblxyXG4vKipcclxuICogXHU1MjFCXHU1RUZBXHU2M0E3XHU1MjM2XHU1M0YwXHU1QkEyXHU2MjM3XHU3QUVGXHUzMDAyXHJcbiAqIEBwYXJhbSBvcHRpb25zIFx1ODlDMSBTbm93THVtYVdlYlVpT3B0aW9uc1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTVCQTJcdTYyMzdcdTdBRUZcdTVCOUVcdTRGOEJcdUZGMDh0b2tlbiBcdTdGMTNcdTVCNThcdTU3MjhcdTk1RURcdTUzMDVcdTkxQ0NcdUZGMDlcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBjcmVhdGVTbm93THVtYVdlYlVpKG9wdGlvbnM6IFNub3dMdW1hV2ViVWlPcHRpb25zKTogU25vd0x1bWFXZWJVaSB7XHJcbiAgY29uc3QgeyBwb3J0LCBwYXNzd29yZCB9ID0gb3B0aW9uc1xyXG4gIGxldCB0b2tlbiA9ICcnXHJcbiAgbGV0IHRva2VuQXQgPSAwXHJcbiAgbGV0IHRva2VuUGFzc3dvcmQgPSAnJ1xyXG4gIC8qKiBcdTZCNjNcdTU3MjhcdThGREJcdTg4NENcdTc2ODRcdTc2N0JcdTVGNTVcdUZGMDhcdTVFNzZcdTUzRDFcdThDMDNcdTc1MjhcdTUxNzFcdTRFQUJcdTVCODNcdUZGMENcdTkwN0ZcdTUxNERcdTU0MENcdTY1RjZcdTYyNTNcdTU5N0RcdTUxRTBcdTZCMjEgL2FwaS9sb2dpblx1RkYwOVx1MzAwMiAqL1xyXG4gIGxldCBpbmZsaWdodDogUHJvbWlzZTxzdHJpbmc+IHwgbnVsbCA9IG51bGxcclxuICAvKiogXHU3NjdCXHU1RjU1XHU1OTMxXHU4RDI1XHU1NDBFXHU3Njg0XHU1QzAxXHU5NTAxXHVGRjFCXHU1QkM2XHU3ODAxXHU2MzYyXHU0RTg2XHU2MjE2IHJlc2V0VG9rZW4gXHU0RTRCXHU1MjREXHU0RTBEXHU1MThEXHU1QzFEXHU4QkQ1XHUzMDAyICovXHJcbiAgbGV0IGJsb2NrZWQ6IExvZ2luQmxvY2sgfCBudWxsID0gbnVsbFxyXG4gIC8qKiBcdTY3MDBcdThGRDFcdTRFMDBcdTZCMjFcdTVERjJcdTc3RTVcdTc2ODRcdTc2N0JcdTVGNTVcdTdFRDNcdThCQkFcdUZGMDhcdTk3NjJcdTY3N0ZcdTcyQjZcdTYwMDFcdTUzRUFcdThCRkJcdTVCODNcdUZGMENcdTRFMERcdTUxOERcdThGNkVcdThCRTJcdTg5RTZcdTUzRDFcdTc2N0JcdTVGNTVcdUZGMDlcdTMwMDIgKi9cclxuICBsZXQgbGFzdDogeyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nOyBjb2RlOiBzdHJpbmcgfSA9IHtcclxuICAgIG9rOiBmYWxzZSxcclxuICAgIG1lc3NhZ2U6ICdcdThGRDhcdTZDQTFcdTlBOENcdThCQzFcdTYzQTdcdTUyMzZcdTUzRjBcdTc2N0JcdTVGNTVcdUZGMUJcdTcwQjlcdTMwMENcdTYzQTVcdTUxNjVcdTMwMERcdTYyMTZcdTMwMENcdTc3MEJcdTc3MEJcdTY3MDlcdTU0RUFcdTRFOUIgUVEgXHU4RkRCXHU3QTBCXHUzMDBEXHU2NUY2XHU2MjREXHU0RjFBXHU3NjdCXHU1RjU1JyxcclxuICAgIGNvZGU6ICd1bmtub3duJyxcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NjNBN1x1NTIzNlx1NTNGMFx1NjgzOVx1NTczMFx1NTc0MFx1MzAwMlxyXG4gICAqIEByZXR1cm5zIGh0dHA6Ly8xMjcuMC4wLjE6PHBvcnQ+XHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gYmFzZSgpOiBzdHJpbmcge1xyXG4gICAgcmV0dXJuIGBodHRwOi8vMTI3LjAuMC4xOiR7cG9ydCgpfWBcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NEVDRSA0MjkgXHU1NENEXHU1RTk0XHU5MUNDXHU3Qjk3XHU1MUZBXHU4OTgxXHU3QjQ5XHU1OTFBXHU1QzExXHU3OUQyXHVGRjFBXHU0RjE4XHU1MTQ4IFJldHJ5LUFmdGVyXHVGRjBDXHU1MTc2XHU2QjIxXHU4QkZCXHU2M0QwXHU3OTNBXHU5MUNDXHU3Njg0XHUzMDBDTiBcdTc5RDJcdTMwMERcdTMwMDJcclxuICAgKiBAcGFyYW0gcmVzcG9uc2UgXHU1OTMxXHU4RDI1XHU1NENEXHU1RTk0XHUzMDAyXHJcbiAgICogQHBhcmFtIG1lc3NhZ2UgU25vd0x1bWEgXHU3RUQ5XHU3Njg0XHU2M0QwXHU3OTNBXHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU1MUI3XHU1Mzc0XHU3OUQyXHU2NTcwXHVGRjA4XHU4MUYzXHU1QzExIDFcdUZGMDlcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBsb2NrU2Vjb25kcyhyZXNwb25zZTogUmVzcG9uc2UsIG1lc3NhZ2U6IHN0cmluZyk6IG51bWJlciB7XHJcbiAgICBjb25zdCBoZWFkZXIgPSByZXNwb25zZS5oZWFkZXJzLmdldCgncmV0cnktYWZ0ZXInKVxyXG4gICAgaWYgKGhlYWRlcikge1xyXG4gICAgICBjb25zdCBzZWNvbmRzID0gTnVtYmVyKGhlYWRlcilcclxuICAgICAgaWYgKE51bWJlci5pc0Zpbml0ZShzZWNvbmRzKSAmJiBzZWNvbmRzID4gMCkgcmV0dXJuIHNlY29uZHNcclxuICAgICAgY29uc3QgYXQgPSBEYXRlLnBhcnNlKGhlYWRlcilcclxuICAgICAgaWYgKE51bWJlci5pc0Zpbml0ZShhdCkpIHJldHVybiBNYXRoLm1heCgxLCBNYXRoLmNlaWwoKGF0IC0gRGF0ZS5ub3coKSkgLyAxMDAwKSlcclxuICAgIH1cclxuICAgIGNvbnN0IGZvdW5kID0gLyhcXGQrKVxccypcdTc5RDIvLmV4ZWMobWVzc2FnZSlcclxuICAgIHJldHVybiBmb3VuZCA/IE51bWJlcihmb3VuZFsxXSkgOiA2MFxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU3NzBCXHU1RjUzXHU1MjREXHU1QkM2XHU3ODAxXHU2NzA5XHU2Q0ExXHU2NzA5XHU4RkQ4XHU1NzI4XHU3NTFGXHU2NTQ4XHU3Njg0XHU1QzAxXHU5NTAxXHVGRjA4XHU1QkM2XHU3ODAxXHU2MzYyXHU0RTg2XHU1QzMxXHU4MUVBXHU1MkE4XHU4OUUzXHU5NjY0XHVGRjA5XHUzMDAyXHJcbiAgICogQHBhcmFtIHB3IFx1NUY1M1x1NTI0RFx1NUJDNlx1NzgwMVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NzUxRlx1NjU0OFx1NEUyRFx1NzY4NFx1NUMwMVx1OTUwMVx1RkYxQlx1NkNBMVx1NjcwOVx1NTIxOSBudWxsXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gYWN0aXZlQmxvY2socHc6IHN0cmluZyk6IExvZ2luQmxvY2sgfCBudWxsIHtcclxuICAgIGlmICghYmxvY2tlZCkgcmV0dXJuIG51bGxcclxuICAgIGlmIChibG9ja2VkLnBhc3N3b3JkICE9PSBwdyB8fCBEYXRlLm5vdygpID49IGJsb2NrZWQudW50aWwpIHtcclxuICAgICAgLy8gXHU1MUI3XHU1Mzc0XHU3RUQzXHU2NzVGXHU1NDBFXHU2MDYyXHU1OTBEXHU2MjEwXHUzMDBDXHU2NzJBXHU3N0U1XHUzMDBEXHVGRjFBXHU0RTBCXHU2QjIxXHU2NENEXHU0RjVDXHU0RjFBXHU5MUNEXHU2NUIwXHU3NjdCXHU1RjU1XHVGRjBDXHU1MjJCXHU4QkE5XHU5NzYyXHU2NzdGXHU0RTAwXHU3NkY0XHU1MDVDXHU1NzI4XHU5MEEzXHU1M0U1XHU2NUU3XHU2M0QwXHU3OTNBXHU0RTBBXHJcbiAgICAgIGlmIChibG9ja2VkLmNvZGUgPT09ICdsb2NrZWQnKSB7XHJcbiAgICAgICAgbGFzdCA9IHsgb2s6IGZhbHNlLCBtZXNzYWdlOiAnXHU3NjdCXHU1RjU1XHU1MUI3XHU1Mzc0XHU1REYyXHU3RUQzXHU2NzVGXHVGRjFCXHU0RTBCXHU2QjIxXHU2NENEXHU0RjVDXHU0RjFBXHU5MUNEXHU2NUIwXHU3NjdCXHU1RjU1JywgY29kZTogJ3Vua25vd24nIH1cclxuICAgICAgfVxyXG4gICAgICBibG9ja2VkID0gbnVsbFxyXG4gICAgICByZXR1cm4gbnVsbFxyXG4gICAgfVxyXG4gICAgcmV0dXJuIGJsb2NrZWRcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NzcxRlx1NkI2M1x1NTNEMVx1NEUwMFx1NkIyMVx1NzY3Qlx1NUY1NVx1OEJGN1x1NkM0Mlx1RkYwOFx1NzUzMSBsb2dpbiBcdTc2ODQgc2luZ2xlLWZsaWdodCBcdTUzMDVcdTRGNEZcdUZGMDlcdTMwMDJcclxuICAgKiBAcGFyYW0gcHcgXHU1RjUzXHU1MjREXHU1QkM2XHU3ODAxXHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU4QkJGXHU5NUVFXHU0RUU0XHU3MjRDXHUzMDAyXHJcbiAgICovXHJcbiAgYXN5bmMgZnVuY3Rpb24gZG9Mb2dpbihwdzogc3RyaW5nKTogUHJvbWlzZTxzdHJpbmc+IHtcclxuICAgIHJlZ2lzdGVyU2VjcmV0KHB3KVxyXG4gICAgbGV0IHJlc3BvbnNlOiBSZXNwb25zZVxyXG4gICAgdHJ5IHtcclxuICAgICAgcmVzcG9uc2UgPSBhd2FpdCBmZXRjaChgJHtiYXNlKCl9L2FwaS9sb2dpbmAsIHtcclxuICAgICAgICBtZXRob2Q6ICdQT1NUJyxcclxuICAgICAgICBoZWFkZXJzOiB7ICdjb250ZW50LXR5cGUnOiAnYXBwbGljYXRpb24vanNvbicgfSxcclxuICAgICAgICBib2R5OiBKU09OLnN0cmluZ2lmeSh7IHBhc3N3b3JkOiBwdyB9KSxcclxuICAgICAgICBzaWduYWw6IEFib3J0U2lnbmFsLnRpbWVvdXQoMTUwMDApLFxyXG4gICAgICB9KVxyXG4gICAgfSBjYXRjaCAoZXJyb3IpIHtcclxuICAgICAgbGFzdCA9IHsgb2s6IGZhbHNlLCBtZXNzYWdlOiBgXHU4RkRFXHU0RTBEXHU0RTBBIFNub3dMdW1hIFx1NjNBN1x1NTIzNlx1NTNGMFx1RkYwOCR7YmFzZSgpfVx1RkYwOVx1RkYxQSR7KGVycm9yIGFzIEVycm9yKS5tZXNzYWdlfWAsIGNvZGU6ICdvZmZsaW5lJyB9XHJcbiAgICAgIHRocm93IG5ldyBTbm93THVtYVdlYlVpRXJyb3IobGFzdC5tZXNzYWdlLCB7IGNvZGU6ICdvZmZsaW5lJyB9KVxyXG4gICAgfVxyXG4gICAgY29uc3QgYm9keSA9IChhd2FpdCByZXNwb25zZS5qc29uKCkuY2F0Y2goKCkgPT4gKHt9KSkpIGFzIHtcclxuICAgICAgc3VjY2Vzcz86IGJvb2xlYW5cclxuICAgICAgdG9rZW4/OiBzdHJpbmdcclxuICAgICAgbWVzc2FnZT86IHN0cmluZ1xyXG4gICAgICBtdXN0Q2hhbmdlUGFzc3dvcmQ/OiBib29sZWFuXHJcbiAgICB9XHJcbiAgICBpZiAoYm9keS5tdXN0Q2hhbmdlUGFzc3dvcmQpIHtcclxuICAgICAgbGFzdCA9IHsgb2s6IGZhbHNlLCBtZXNzYWdlOiAnU25vd0x1bWEgXHU4OTgxXHU2QzQyXHU1MTQ4XHU1NzI4XHU1QjgzXHU4MUVBXHU1REYxXHU3Njg0XHU2M0E3XHU1MjM2XHU1M0YwXHU5MUNDXHU2NTM5XHU0RTAwXHU2QjIxXHU1QkM2XHU3ODAxJywgY29kZTogJ211c3QtY2hhbmdlJyB9XHJcbiAgICAgIGJsb2NrZWQgPSB7IHBhc3N3b3JkOiBwdywgY29kZTogJ211c3QtY2hhbmdlJywgbWVzc2FnZTogbGFzdC5tZXNzYWdlLCB1bnRpbDogSW5maW5pdHkgfVxyXG4gICAgICB0aHJvdyBuZXcgU25vd0x1bWFXZWJVaUVycm9yKGxhc3QubWVzc2FnZSwgeyBzdGF0dXM6IDQwMywgY29kZTogJ211c3QtY2hhbmdlJyB9KVxyXG4gICAgfVxyXG4gICAgaWYgKCFib2R5LnN1Y2Nlc3MgfHwgIWJvZHkudG9rZW4pIHtcclxuICAgICAgY29uc3QgbWVzc2FnZSA9IGJvZHkubWVzc2FnZSB8fCAnXHU3NjdCXHU1RjU1IFNub3dMdW1hIFx1NjNBN1x1NTIzNlx1NTNGMFx1NTkzMVx1OEQyNVx1RkYwOFx1NUJDNlx1NzgwMVx1NEUwRFx1NUJGOVx1RkYxRlx1RkYwOSdcclxuICAgICAgLy8gU25vd0x1bWEgXHU1M0VBXHU1QkY5XHU3NjdCXHU1RjU1XHU1QzFEXHU4QkQ1XHU5NjUwXHU2RDQxXHVGRjFBXHU2NDlFXHU0RTBBXHU5NjUwXHU1NDBFXHU1QzMxXHU2MzA5XHU1QjgzXHU3RUQ5XHU3Njg0XHU3OUQyXHU2NTcwXHU1MUI3XHU1Mzc0XHVGRjBDXHU2NzFGXHU5NUY0XHU3RUREXHU0RTBEXHU1MThEXHU2MjUzIC9hcGkvbG9naW5cclxuICAgICAgaWYgKHJlc3BvbnNlLnN0YXR1cyA9PT0gNDI5IHx8IC9cdTVDMURcdThCRDVcdThGQzdcdTU5MUF8dG9vIG1hbnkvaS50ZXN0KG1lc3NhZ2UpKSB7XHJcbiAgICAgICAgY29uc3Qgc2Vjb25kcyA9IGxvY2tTZWNvbmRzKHJlc3BvbnNlLCBtZXNzYWdlKVxyXG4gICAgICAgIGxhc3QgPSB7IG9rOiBmYWxzZSwgbWVzc2FnZTogYFx1NzY3Qlx1NUY1NVx1NUMxRFx1OEJENVx1OEZDN1x1NTkxQVx1RkYwQ1x1OEJGNyAke3NlY29uZHN9IFx1NzlEMlx1NTQwRVx1OTFDRFx1OEJENWAsIGNvZGU6ICdsb2NrZWQnIH1cclxuICAgICAgICBibG9ja2VkID0geyBwYXNzd29yZDogcHcsIGNvZGU6ICdsb2NrZWQnLCBtZXNzYWdlOiBsYXN0Lm1lc3NhZ2UsIHVudGlsOiBEYXRlLm5vdygpICsgc2Vjb25kcyAqIDEwMDAgfVxyXG4gICAgICAgIHRocm93IG5ldyBTbm93THVtYVdlYlVpRXJyb3IobGFzdC5tZXNzYWdlLCB7IHN0YXR1czogcmVzcG9uc2Uuc3RhdHVzLCBjb2RlOiAnbG9ja2VkJyB9KVxyXG4gICAgICB9XHJcbiAgICAgIC8vIFx1NUJDNlx1NzgwMVx1NEUwRFx1NUJGOSAvIFx1ODk4MVx1NkM0Mlx1NTE0OFx1NjUzOVx1NUJDNlx1NzgwMVx1OEZEOVx1N0M3Qlx1NTkzMVx1OEQyNVx1OTFDRFx1OEJENVx1NEU1Rlx1NkNBMVx1NzUyOFx1RkYxQVx1NTFCQlx1N0VEM1x1NTIzMFx1NUJDNlx1NzgwMVx1NTNEOFx1NjZGNFx1NjIxNiByZXNldFRva2VuXHJcbiAgICAgIGxhc3QgPSB7IG9rOiBmYWxzZSwgbWVzc2FnZSwgY29kZTogJ3VuYXV0aG9yaXplZCcgfVxyXG4gICAgICBibG9ja2VkID0geyBwYXNzd29yZDogcHcsIGNvZGU6ICd1bmF1dGhvcml6ZWQnLCBtZXNzYWdlLCB1bnRpbDogSW5maW5pdHkgfVxyXG4gICAgICB0aHJvdyBuZXcgU25vd0x1bWFXZWJVaUVycm9yKG1lc3NhZ2UsIHsgc3RhdHVzOiByZXNwb25zZS5zdGF0dXMsIGNvZGU6ICd1bmF1dGhvcml6ZWQnIH0pXHJcbiAgICB9XHJcbiAgICByZWdpc3RlclNlY3JldChib2R5LnRva2VuKVxyXG4gICAgdG9rZW4gPSBib2R5LnRva2VuXHJcbiAgICB0b2tlbkF0ID0gRGF0ZS5ub3coKVxyXG4gICAgdG9rZW5QYXNzd29yZCA9IHB3XHJcbiAgICBibG9ja2VkID0gbnVsbFxyXG4gICAgbGFzdCA9IHsgb2s6IHRydWUsIG1lc3NhZ2U6ICcnLCBjb2RlOiAnJyB9XHJcbiAgICByZXR1cm4gdG9rZW5cclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NzY3Qlx1NUY1NVx1NjM2MiB0b2tlblx1RkYwODMwIFx1NTIwNlx1OTQ5Rlx1NTE4NVx1NTkwRFx1NzUyOFx1RkYxQlx1NTQwQ1x1NEUwMFx1NjVGNlx1NTIzQlx1NTNFQVx1NTNEMVx1NEUwMFx1NkIyMVx1OEJGN1x1NkM0Mlx1RkYwOVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1OEJCRlx1OTVFRVx1NEVFNFx1NzI0Q1x1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIGxvZ2luKCk6IFByb21pc2U8c3RyaW5nPiB7XHJcbiAgICBjb25zdCBwdyA9IHBhc3N3b3JkKClcclxuICAgIGlmICh0b2tlbiAmJiB0b2tlblBhc3N3b3JkID09PSBwdyAmJiBEYXRlLm5vdygpIC0gdG9rZW5BdCA8IFRPS0VOX1RUTCkgcmV0dXJuIHRva2VuXHJcbiAgICBpZiAoIXB3KSB0aHJvdyBuZXcgU25vd0x1bWFXZWJVaUVycm9yKCdcdThGRDhcdTZDQTFcdTYyRkZcdTUyMzAgU25vd0x1bWEgXHU2M0E3XHU1MjM2XHU1M0YwXHU1QkM2XHU3ODAxJywgeyBjb2RlOiAnbm8tcGFzc3dvcmQnIH0pXHJcbiAgICBjb25zdCBibG9jayA9IGFjdGl2ZUJsb2NrKHB3KVxyXG4gICAgaWYgKGJsb2NrKSB7XHJcbiAgICAgIGNvbnN0IHdhaXQgPSBibG9jay51bnRpbCA9PT0gSW5maW5pdHkgPyAwIDogTWF0aC5tYXgoMSwgTWF0aC5jZWlsKChibG9jay51bnRpbCAtIERhdGUubm93KCkpIC8gMTAwMCkpXHJcbiAgICAgIGNvbnN0IG1lc3NhZ2UgPSBibG9jay5jb2RlID09PSAnbG9ja2VkJyAmJiB3YWl0ID8gYFx1NzY3Qlx1NUY1NVx1NUMxRFx1OEJENVx1OEZDN1x1NTkxQVx1RkYwQ1x1OEJGNyAke3dhaXR9IFx1NzlEMlx1NTQwRVx1OTFDRFx1OEJENWAgOiBibG9jay5tZXNzYWdlXHJcbiAgICAgIHRocm93IG5ldyBTbm93THVtYVdlYlVpRXJyb3IobWVzc2FnZSwgeyBjb2RlOiBibG9jay5jb2RlIH0pXHJcbiAgICB9XHJcbiAgICBpZiAoIWluZmxpZ2h0KSB7XHJcbiAgICAgIGluZmxpZ2h0ID0gZG9Mb2dpbihwdykuZmluYWxseSgoKSA9PiB7XHJcbiAgICAgICAgaW5mbGlnaHQgPSBudWxsXHJcbiAgICAgIH0pXHJcbiAgICB9XHJcbiAgICByZXR1cm4gaW5mbGlnaHRcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1OEMwM1x1NEUwMFx1NEUyQVx1NjNBN1x1NTIzNlx1NTNGMFx1NjNBNVx1NTNFM1x1MzAwMlxyXG4gICAqIEBwYXJhbSBwYXRoIFx1NzZGOFx1NUJGOVx1OERFRlx1NUY4NFx1RkYwQ1x1NEY4Qlx1NTk4MiAvYXBpL3Byb2Nlc3Nlc1x1MzAwMlxyXG4gICAqIEBwYXJhbSBpbml0IFx1OEJGN1x1NkM0Mlx1NTNDMlx1NjU3MFx1MzAwMlxyXG4gICAqIEBwYXJhbSBhdXRoIFx1NjYyRlx1NTQyNlx1NUUyNiB0b2tlblx1RkYwOFx1NzY3Qlx1NUY1NVx1MzAwMVx1NzJCNlx1NjAwMVx1NjNBNVx1NTNFM1x1NEUwRFx1OTcwMFx1ODk4MVx1RkYwOVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1ODlFM1x1Njc5MFx1NTQwRVx1NzY4NFx1NTRDRFx1NUU5NFx1NEY1M1x1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIGFwaTxUPihwYXRoOiBzdHJpbmcsIGluaXQ6IHsgbWV0aG9kPzogc3RyaW5nOyBib2R5PzogdW5rbm93biB9ID0ge30sIGF1dGggPSB0cnVlKTogUHJvbWlzZTxUPiB7XHJcbiAgICBjb25zdCBoZWFkZXJzOiBSZWNvcmQ8c3RyaW5nLCBzdHJpbmc+ID0geyAnY29udGVudC10eXBlJzogJ2FwcGxpY2F0aW9uL2pzb24nIH1cclxuICAgIGlmIChhdXRoKSBoZWFkZXJzWyd4LXNub3dsdW1hLXRva2VuJ10gPSBhd2FpdCBsb2dpbigpXHJcbiAgICBsZXQgcmVzcG9uc2U6IFJlc3BvbnNlXHJcbiAgICB0cnkge1xyXG4gICAgICByZXNwb25zZSA9IGF3YWl0IGZldGNoKGJhc2UoKSArIHBhdGgsIHtcclxuICAgICAgICBtZXRob2Q6IGluaXQubWV0aG9kID8/ICdHRVQnLFxyXG4gICAgICAgIGhlYWRlcnMsXHJcbiAgICAgICAgYm9keTogaW5pdC5ib2R5ID09PSB1bmRlZmluZWQgPyB1bmRlZmluZWQgOiBKU09OLnN0cmluZ2lmeShpbml0LmJvZHkpLFxyXG4gICAgICAgIHNpZ25hbDogQWJvcnRTaWduYWwudGltZW91dCgyMDAwMCksXHJcbiAgICAgIH0pXHJcbiAgICB9IGNhdGNoIChlcnJvcikge1xyXG4gICAgICB0aHJvdyBuZXcgU25vd0x1bWFXZWJVaUVycm9yKGBcdThGREVcdTRFMERcdTRFMEEgU25vd0x1bWEgXHU2M0E3XHU1MjM2XHU1M0YwXHVGRjA4JHtiYXNlKCl9XHVGRjA5XHVGRjFBJHsoZXJyb3IgYXMgRXJyb3IpLm1lc3NhZ2V9YCwge1xyXG4gICAgICAgIGNvZGU6ICdvZmZsaW5lJyxcclxuICAgICAgfSlcclxuICAgIH1cclxuICAgIGNvbnN0IGJvZHkgPSAoYXdhaXQgcmVzcG9uc2UuanNvbigpLmNhdGNoKCgpID0+ICh7fSkpKSBhcyBUICYgeyBtZXNzYWdlPzogc3RyaW5nIH1cclxuICAgIGlmIChyZXNwb25zZS5zdGF0dXMgPT09IDQwMSAmJiBhdXRoKSB7XHJcbiAgICAgIC8vIHRva2VuIFx1OEZDN1x1NjcxRiAvIFNub3dMdW1hIFx1OTFDRFx1NTQyRlx1RkYxQVx1NTNFQVx1NkUwNSB0b2tlblx1RkYwQ1x1NEUwQlx1NkIyMVx1NjRDRFx1NEY1Q1x1NEYxQVx1OTFDRFx1NjVCMFx1NzY3Qlx1NUY1NVx1NEUwMFx1NkIyMVxyXG4gICAgICB0b2tlbiA9ICcnXHJcbiAgICAgIGxhc3QgPSB7IG9rOiBmYWxzZSwgbWVzc2FnZTogJ1x1NjNBN1x1NTIzNlx1NTNGMFx1NzY3Qlx1NUY1NVx1NURGMlx1NTkzMVx1NjU0OFx1RkYwQ1x1NEUwQlx1NkIyMVx1NjRDRFx1NEY1Q1x1NEYxQVx1ODFFQVx1NTJBOFx1OTFDRFx1NjVCMFx1NzY3Qlx1NUY1NScsIGNvZGU6ICdzdGFsZScgfVxyXG4gICAgfVxyXG4gICAgaWYgKCFyZXNwb25zZS5vaykge1xyXG4gICAgICB0aHJvdyBuZXcgU25vd0x1bWFXZWJVaUVycm9yKGJvZHk/Lm1lc3NhZ2UgfHwgYFNub3dMdW1hIFx1NjNBN1x1NTIzNlx1NTNGMFx1OEZENFx1NTZERSBIVFRQICR7cmVzcG9uc2Uuc3RhdHVzfWAsIHtcclxuICAgICAgICBzdGF0dXM6IHJlc3BvbnNlLnN0YXR1cyxcclxuICAgICAgICBjb2RlOiByZXNwb25zZS5zdGF0dXMgPT09IDQwMSA/ICd1bmF1dGhvcml6ZWQnIDogJycsXHJcbiAgICAgIH0pXHJcbiAgICB9XHJcbiAgICByZXR1cm4gYm9keVxyXG4gIH1cclxuXHJcbiAgcmV0dXJuIHtcclxuICAgIGJhc2UsXHJcbiAgICBsb2dpbixcclxuICAgIGxvZ2luU3RhdGUoKTogeyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nOyBjb2RlOiBzdHJpbmcgfSB7XHJcbiAgICAgIC8vIFx1NTFCN1x1NTM3NFx1NEUyRFx1NzY4NFx1NzlEMlx1NjU3MFx1ODk4MVx1NzNCMFx1N0I5N1x1RkYwQ1x1OTc2Mlx1Njc3Rlx1NkJDRiAyIFx1NzlEMlx1OEY2RVx1OEJFMlx1NjI0RFx1ODBGRFx1NzcwQlx1NTIzMFx1NTAxMlx1OEJBMVx1NjVGNlx1NTcyOFx1OEQ3MFxyXG4gICAgICBjb25zdCBibG9jayA9IGFjdGl2ZUJsb2NrKHBhc3N3b3JkKCkpXHJcbiAgICAgIGlmIChibG9jayAmJiBibG9jay5jb2RlID09PSAnbG9ja2VkJykge1xyXG4gICAgICAgIGNvbnN0IHdhaXQgPSBNYXRoLm1heCgxLCBNYXRoLmNlaWwoKGJsb2NrLnVudGlsIC0gRGF0ZS5ub3coKSkgLyAxMDAwKSlcclxuICAgICAgICByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6IGBcdTc2N0JcdTVGNTVcdTVDMURcdThCRDVcdThGQzdcdTU5MUFcdUZGMENcdThCRjcgJHt3YWl0fSBcdTc5RDJcdTU0MEVcdTkxQ0RcdThCRDVgLCBjb2RlOiAnbG9ja2VkJyB9XHJcbiAgICAgIH1cclxuICAgICAgcmV0dXJuIHsgLi4ubGFzdCB9XHJcbiAgICB9LFxyXG4gICAgYXN5bmMgcnVubmluZygpOiBQcm9taXNlPGJvb2xlYW4+IHtcclxuICAgICAgdHJ5IHtcclxuICAgICAgICBjb25zdCByZXNwb25zZSA9IGF3YWl0IGZldGNoKGAke2Jhc2UoKX0vYXBpL3N0YXR1c2AsIHsgc2lnbmFsOiBBYm9ydFNpZ25hbC50aW1lb3V0KDMwMDApIH0pXHJcbiAgICAgICAgcmV0dXJuIHJlc3BvbnNlLnN0YXR1cyA+IDBcclxuICAgICAgfSBjYXRjaCB7XHJcbiAgICAgICAgcmV0dXJuIGZhbHNlXHJcbiAgICAgIH1cclxuICAgIH0sXHJcbiAgICBoYXNUb2tlbigpOiBib29sZWFuIHtcclxuICAgICAgcmV0dXJuIEJvb2xlYW4odG9rZW4gJiYgdG9rZW5QYXNzd29yZCA9PT0gcGFzc3dvcmQoKSAmJiBEYXRlLm5vdygpIC0gdG9rZW5BdCA8IFRPS0VOX1RUTClcclxuICAgIH0sXHJcbiAgICBhc3luYyBwcm9jZXNzZXMoKTogUHJvbWlzZTxTbm93THVtYVByb2Nlc3NbXT4ge1xyXG4gICAgICBjb25zdCBib2R5ID0gYXdhaXQgYXBpPHsgbGlzdD86IHVua25vd25bXSB9PignL2FwaS9wcm9jZXNzZXMnKVxyXG4gICAgICBjb25zdCBsaXN0ID0gQXJyYXkuaXNBcnJheShib2R5Lmxpc3QpID8gYm9keS5saXN0IDogW11cclxuICAgICAgcmV0dXJuIGxpc3QubWFwKHRvUHJvY2VzcykuZmlsdGVyKChpdGVtKTogaXRlbSBpcyBTbm93THVtYVByb2Nlc3MgPT4gaXRlbSAhPT0gbnVsbClcclxuICAgIH0sXHJcbiAgICAvKipcclxuICAgICAqIFx1OEJBOSBTbm93THVtYSBcdTkxQ0RcdTY1QjBcdTYzQTJcdTZENEJcdTY3RDBcdTRFMkFcdThGREJcdTdBMEJcdTc2N0JcdTVGNTVcdTc2ODRcdThEMjZcdTUzRjdcdUZGMDhcdTRGMUFcdTVGM0FcdTUyMzZcdTRGNUNcdTVFOUZcdTVCODNcdTc2ODRcdThEMjZcdTUzRjdcdTdGMTNcdTVCNThcdUZGMDlcdTMwMDJcclxuICAgICAqIEBwYXJhbSBwaWQgXHU4RkRCXHU3QTBCXHU1M0Y3XHUzMDAyXHJcbiAgICAgKiBAcmV0dXJucyBcdTY3MDBcdTY1QjBcdThGREJcdTdBMEJcdTRGRTFcdTYwNkZcdUZGMUJcdTYzQTdcdTUyMzZcdTUzRjBcdTZDQTFcdTdFRDlcdTU2REVcdTY3NjVcdTY1RjZcdTY2MkYgbnVsbFx1MzAwMlxyXG4gICAgICovXHJcbiAgICBhc3luYyByZWZyZXNoUHJvY2VzcyhwaWQ6IG51bWJlcik6IFByb21pc2U8U25vd0x1bWFQcm9jZXNzIHwgbnVsbD4ge1xyXG4gICAgICBjb25zdCBib2R5ID0gYXdhaXQgYXBpPHsgc3VjY2Vzcz86IGJvb2xlYW47IHByb2Nlc3M/OiB1bmtub3duIH0+KCcvYXBpL3Byb2Nlc3Nlcy8nICsgcGlkICsgJy9yZWZyZXNoJywge1xyXG4gICAgICAgIG1ldGhvZDogJ1BPU1QnLFxyXG4gICAgICB9KVxyXG4gICAgICByZXR1cm4gYm9keS5zdWNjZXNzID09PSB0cnVlID8gdG9Qcm9jZXNzKGJvZHkucHJvY2VzcykgOiBudWxsXHJcbiAgICB9LFxyXG4gICAgYXN5bmMgbG9hZChwaWQ6IG51bWJlcik6IFByb21pc2U8eyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nIH0+IHtcclxuICAgICAgY29uc3QgYm9keSA9IGF3YWl0IGFwaTx7IHN1Y2Nlc3M/OiBib29sZWFuOyBtZXNzYWdlPzogc3RyaW5nIH0+KGAvYXBpL3Byb2Nlc3Nlcy8ke3BpZH0vbG9hZGAsIHsgbWV0aG9kOiAnUE9TVCcgfSlcclxuICAgICAgcmV0dXJuIHsgb2s6IGJvZHkuc3VjY2VzcyA9PT0gdHJ1ZSwgbWVzc2FnZTogYm9keS5tZXNzYWdlIHx8IChib2R5LnN1Y2Nlc3MgPyAnJyA6ICdcdTZDRThcdTUxNjVcdTU5MzFcdThEMjUnKSB9XHJcbiAgICB9LFxyXG4gICAgYXN5bmMgdW5sb2FkKHBpZDogbnVtYmVyKTogUHJvbWlzZTx7IG9rOiBib29sZWFuOyBtZXNzYWdlOiBzdHJpbmcgfT4ge1xyXG4gICAgICBjb25zdCBib2R5ID0gYXdhaXQgYXBpPHsgc3VjY2Vzcz86IGJvb2xlYW47IG1lc3NhZ2U/OiBzdHJpbmcgfT4oYC9hcGkvcHJvY2Vzc2VzLyR7cGlkfS91bmxvYWRgLCB7XHJcbiAgICAgICAgbWV0aG9kOiAnUE9TVCcsXHJcbiAgICAgIH0pXHJcbiAgICAgIHJldHVybiB7IG9rOiBib2R5LnN1Y2Nlc3MgPT09IHRydWUsIG1lc3NhZ2U6IGJvZHkubWVzc2FnZSB8fCAoYm9keS5zdWNjZXNzID8gJycgOiAnXHU2NEE0XHU5NTAwXHU1OTMxXHU4RDI1JykgfVxyXG4gICAgfSxcclxuICAgIHJlc2V0VG9rZW4oKTogdm9pZCB7XHJcbiAgICAgIHRva2VuID0gJydcclxuICAgICAgdG9rZW5BdCA9IDBcclxuICAgICAgdG9rZW5QYXNzd29yZCA9ICcnXHJcbiAgICAgIGJsb2NrZWQgPSBudWxsXHJcbiAgICAgIGxhc3QgPSB7XHJcbiAgICAgICAgb2s6IGZhbHNlLFxyXG4gICAgICAgIG1lc3NhZ2U6ICdcdThGRDhcdTZDQTFcdTlBOENcdThCQzFcdTYzQTdcdTUyMzZcdTUzRjBcdTc2N0JcdTVGNTVcdUZGMUJcdTcwQjlcdTMwMENcdTYzQTVcdTUxNjVcdTMwMERcdTYyMTZcdTMwMENcdTc3MEJcdTc3MEJcdTY3MDlcdTU0RUFcdTRFOUIgUVEgXHU4RkRCXHU3QTBCXHUzMDBEXHU2NUY2XHU2MjREXHU0RjFBXHU3NjdCXHU1RjU1JyxcclxuICAgICAgICBjb2RlOiAndW5rbm93bicsXHJcbiAgICAgIH1cclxuICAgIH0sXHJcbiAgfVxyXG59XHJcbiIsICIvLyBMdW1hIFx1MDBCNyBcdTk3NjJcdTY3N0YgSFRUUCBcdTVDNDJcdUZGMUFcdTYyOEEgL2x1bWEvYXBpLyogXHU3Njg0XHU4REVGXHU3NTMxXHU2MzAyXHU1MjMwXHU1QkJGXHU0RTNCIHdlYlNlcnZlciBcdTRFMEFcdTMwMDJcclxuLy9cclxuLy8gXHU1MjA2XHU1QzQyXHVGRjFBXHU4RkQ5XHU5MUNDXHU1M0VBXHU1MDVBXHUzMDBDSFRUUCBcdThCRURcdTRFNDlcdTMwMERcdTIwMTRcdTIwMTRcdThCRkJcdThCRjdcdTZDNDJcdTRGNTNcdTMwMDFcdTYyRkMgSlNPTiBcdTU0Q0RcdTVFOTRcdTMwMDFcdTUzMDVcdTVGMDJcdTVFMzhcdTMwMDFcdTg5RTNcdTY3OTBcdTY3RTVcdThCRTJcdTUzQzJcdTY1NzBcdUZGMUJcclxuLy8gXHU0RTFBXHU1MkExXHU1MjI0XHU2NUFEXHU4RjZDXHU1M0QxXHU3RUQ5IGhvc3QvY29udHJvbC50c1x1RkYwOFNub3dMdW1hIFx1NjNBN1x1NTIzNlx1OTc2Mlx1RkYwOVx1NEUwRSBxcS1tc2ctc3RvcmVcdUZGMDhcdTYxMUZcdTc3RTVcdTVDNDJcdUZGMDlcdTMwMDJcclxuLy8gXHU2MjQwXHU0RUU1XHU1MkEwXHU0RTAwXHU2NzYxXHU2NUIwXHU2M0E1XHU1M0UzXHU2NUY2XHVGRjBDXHU1M0VBXHU5NzAwXHU4OTgxXHU1NzI4IGNvbnRyb2wgLyBydW50aW1lIFx1NTJBMFx1NEUwMFx1NEUyQVx1NjVCOVx1NkNENVx1MzAwMlxyXG5cclxuaW1wb3J0IHR5cGUgeyBEaXNwb3NhYmxlLCBIdHRwUmVxdWVzdCwgSHR0cFJlc3BvbnNlLCBXZWJTZXJ2ZXJTZXJ2aWNlIH0gZnJvbSAnLi4vdHlwZXMvaG9zdC1jb250ZXh0LmpzJ1xyXG5pbXBvcnQgeyByZWRhY3QgfSBmcm9tICcuLi9jb3JlL3JlZGFjdC5qcydcclxuaW1wb3J0IHR5cGUgeyBGZWVkUnVudGltZSB9IGZyb20gJy4uL3FxLW1zZy1zdG9yZS9pbmRleC5qcydcclxuaW1wb3J0IHR5cGUgeyBMdW1hQ29udHJvbCB9IGZyb20gJy4vY29udHJvbC5qcydcclxuXHJcbi8qKiBcdTRFMDBcdTY3NjFcdThERUZcdTc1MzFcdTc2ODRcdTU5MDRcdTc0MDZcdTUxRkRcdTY1NzBcdUZGMUFcdThGRDRcdTU2REVcdTc2ODRcdTVCRjlcdThDNjFcdTRGMUFcdTg4QUJcdTVFOEZcdTUyMTdcdTUzMTZcdTYyMTAgSlNPTlx1MzAwMiAqL1xyXG50eXBlIEhhbmRsZXIgPSAocmVxOiBIdHRwUmVxdWVzdCwgcmVzOiBIdHRwUmVzcG9uc2UpID0+IHVua25vd24gfCBQcm9taXNlPHVua25vd24+XHJcblxyXG4vKiogXHU2Q0U4XHU1MThDXHU4REVGXHU3NTMxXHU5NzAwXHU4OTgxXHU3Njg0XHU0RjlEXHU4RDU2XHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgUmVnaXN0ZXJSb3V0ZXNPcHRpb25zIHtcclxuICAvKiogXHU1QkJGXHU0RTNCXHU2M0QwXHU0RjlCXHU3Njg0XHU5NzYyXHU2NzdGIEhUVFAgXHU2NzBEXHU1MkExXHUzMDAyICovXHJcbiAgd2ViU2VydmVyOiBXZWJTZXJ2ZXJTZXJ2aWNlXHJcbiAgLyoqIFx1NUJCRlx1NEUzQlx1NzUxRlx1NTQ3RFx1NTQ2OFx1NjcxRlx1NkNFOFx1NTE4Q1x1NTY2OFx1RkYwOGN0eC5lZmZlY3RcdUZGMDlcdUZGMENcdTc1MjhcdTY3NjVcdTU3MjhcdTYzRDJcdTRFRjZcdTUzNzhcdThGN0RcdTY1RjZcdTY0NThcdTYzODlcdThERUZcdTc1MzFcdTMwMDIgKi9cclxuICBlZmZlY3QoaW5zdGFsbDogKCkgPT4gRGlzcG9zYWJsZSB8IHZvaWQsIGxhYmVsPzogc3RyaW5nKTogdm9pZFxyXG4gIC8qKiBcdTYzQTVcdTUzRTNcdTUyNERcdTdGMDBcdUZGMENcdTRGOEJcdTU5ODIgL2x1bWEvYXBpXHUzMDAyICovXHJcbiAgcHJlZml4OiBzdHJpbmdcclxuICAvKiogXHU4RkRFXHU2M0E1XHU2M0E3XHU1MjM2XHU5NzYyXHUzMDAyICovXHJcbiAgY29udHJvbDogTHVtYUNvbnRyb2xcclxuICAvKiogXHU2MTFGXHU3N0U1XHU1QzQyXHU4RkQwXHU4ODRDXHU2NUY2XHVGRjA4XHU2NzQzXHU5NjUwIC8gXHU1QjU4XHU1MEE4IC8gXHU1NkRFXHU4ODY1IC8gXHU2RTA1XHU5NjY0XHVGRjA5XHUzMDAyICovXHJcbiAgcnVudGltZTogRmVlZFJ1bnRpbWVcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NkNFOFx1NTE4Q1x1NTE2OFx1OTBFOFx1OTc2Mlx1Njc3Rlx1NjNBNVx1NTNFM1x1MzAwMlxyXG4gKiBAcGFyYW0gb3B0aW9ucyBcdTg5QzEgUmVnaXN0ZXJSb3V0ZXNPcHRpb25zXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NjVFMFx1RkYwOFx1OERFRlx1NzUzMVx1OTY4Rlx1NjNEMlx1NEVGNlx1NzUxRlx1NTQ3RFx1NTQ2OFx1NjcxRlx1ODFFQVx1NTJBOFx1NkNFOFx1OTUwMFx1RkYwOVx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIHJlZ2lzdGVyUm91dGVzKG9wdGlvbnM6IFJlZ2lzdGVyUm91dGVzT3B0aW9ucyk6IHZvaWQge1xyXG4gIGNvbnN0IHsgd2ViU2VydmVyLCBlZmZlY3QsIHByZWZpeCwgY29udHJvbCwgcnVudGltZSB9ID0gb3B0aW9uc1xyXG5cclxuICAvKipcclxuICAgKiBcdThGRDRcdTU2REUgSlNPTiBcdTU0Q0RcdTVFOTRcdTMwMDJcclxuICAgKiBAcGFyYW0gcmVzIFx1NTRDRFx1NUU5NFx1NUJGOVx1OEM2MVx1MzAwMlxyXG4gICAqIEBwYXJhbSBjb2RlIEhUVFAgXHU3MkI2XHU2MDAxXHU3ODAxXHUzMDAyXHJcbiAgICogQHBhcmFtIGJvZHkgXHU1NENEXHU1RTk0XHU0RjUzXHVGRjA4XHU4MUVBXHU1MkE4IEpTT04gXHU1RThGXHU1MjE3XHU1MzE2XHVGRjA5XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gc2VuZChyZXM6IEh0dHBSZXNwb25zZSwgY29kZTogbnVtYmVyLCBib2R5OiB1bmtub3duKTogdm9pZCB7XHJcbiAgICB0cnkge1xyXG4gICAgICByZXMuc3RhdHVzQ29kZSA9IGNvZGVcclxuICAgICAgcmVzLnNldEhlYWRlcj8uKCdjb250ZW50LXR5cGUnLCAnYXBwbGljYXRpb24vanNvbjsgY2hhcnNldD11dGYtOCcpXHJcbiAgICAgIHJlcy5zZXRIZWFkZXI/LignY2FjaGUtY29udHJvbCcsICduby1zdG9yZScpXHJcbiAgICAgIHJlcy5lbmQ/LihKU09OLnN0cmluZ2lmeShib2R5KSlcclxuICAgIH0gY2F0Y2gge1xyXG4gICAgICAvLyBcdThGREVcdTYzQTVcdTVERjJcdTdFQ0ZcdTY1QURcdTRFODZcdUZGMENcdTUxOTlcdTRFMERcdThGREJcdTUzQkJcdTVDMzFcdTdCOTdcdTRFODZcclxuICAgIH1cclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1OEJGQlx1NUI4Q1x1NjU3NFx1NEUyQVx1OEJGN1x1NkM0Mlx1NEY1M1x1NUU3Nlx1ODlFM1x1Njc5MFx1NjIxMCBKU09OXHVGRjFCXHU4OUUzXHU2NzkwXHU1OTMxXHU4RDI1XHU3RUQ5XHU3QTdBXHU1QkY5XHU4QzYxXHUzMDAyXHJcbiAgICogQHBhcmFtIHJlcSBcdThCRjdcdTZDNDJcdTVCRjlcdThDNjFcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTg5RTNcdTY3OTBcdTdFRDNcdTY3OUNcdTMwMDJcclxuICAgKi9cclxuICBhc3luYyBmdW5jdGlvbiByZWFkQm9keShyZXE6IEh0dHBSZXF1ZXN0KTogUHJvbWlzZTx1bmtub3duPiB7XHJcbiAgICBsZXQgdGV4dCA9ICcnXHJcbiAgICB0cnkge1xyXG4gICAgICBmb3IgYXdhaXQgKGNvbnN0IGNodW5rIG9mIHJlcSkgdGV4dCArPSB0eXBlb2YgY2h1bmsgPT09ICdzdHJpbmcnID8gY2h1bmsgOiBCdWZmZXIuZnJvbShjaHVuaykudG9TdHJpbmcoJ3V0ZjgnKVxyXG4gICAgfSBjYXRjaCB7XHJcbiAgICAgIHJldHVybiB7fVxyXG4gICAgfVxyXG4gICAgdHJ5IHtcclxuICAgICAgcmV0dXJuIEpTT04ucGFyc2UodGV4dCB8fCAne30nKSBhcyB1bmtub3duXHJcbiAgICB9IGNhdGNoIHtcclxuICAgICAgcmV0dXJuIHt9XHJcbiAgICB9XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTRFQ0VcdThCRjdcdTZDNDJcdTRGNTNcdTkxQ0NcdTUzRDZcdThGREJcdTdBMEJcdTUzRjdcdUZGMUJcdTZDQTFcdTdFRDlcdTYyMTZcdTRFMERcdTY2MkZcdTZCNjNcdTY1NzRcdTY1NzBcdTVDMzFcdThGRDRcdTU2REUgdW5kZWZpbmVkXHUzMDAyXHJcbiAgICogQHBhcmFtIGJvZHkgXHU4OUUzXHU2NzkwXHU1NDBFXHU3Njg0XHU4QkY3XHU2QzQyXHU0RjUzXHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU1NDA4XHU2Q0Q1XHU3Njg0IHBpZCBcdTYyMTYgdW5kZWZpbmVkXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gcGlkT2YoYm9keTogdW5rbm93bik6IG51bWJlciB8IHVuZGVmaW5lZCB7XHJcbiAgICBjb25zdCBzcmMgPSBib2R5ICYmIHR5cGVvZiBib2R5ID09PSAnb2JqZWN0JyA/IChib2R5IGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+KSA6IHt9XHJcbiAgICBjb25zdCB2YWx1ZSA9IHR5cGVvZiBzcmMucGlkID09PSAnbnVtYmVyJyA/IHNyYy5waWQgOiBOdW1iZXIoc3JjLnBpZClcclxuICAgIHJldHVybiBOdW1iZXIuaXNJbnRlZ2VyKHZhbHVlKSAmJiB2YWx1ZSA+IDAgPyB2YWx1ZSA6IHVuZGVmaW5lZFxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU2MjY3XHU4ODRDXHU1OTA0XHU3NDA2XHU1MUZEXHU2NTcwXHU1RTc2XHU2MjhBXHU3RUQzXHU2NzlDXHU1MTk5XHU2MjEwIEpTT05cdUZGMUJcdTVGMDJcdTVFMzhcdTRFNUZcdTUzMDVcdTYyMTAgMjAwICsgb2s6ZmFsc2VcdUZGMDhcdTk3NjJcdTY3N0ZcdTdFREZcdTRFMDBcdTU5MDRcdTc0MDZcdUZGMDlcdTMwMDJcclxuICAgKiBAcGFyYW0gcmVzIFx1NTRDRFx1NUU5NFx1NUJGOVx1OEM2MVx1MzAwMlxyXG4gICAqIEBwYXJhbSBoYW5kbGVyIFx1NTkwNFx1NzQwNlx1NTFGRFx1NjU3MFx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIGFuc3dlcihyZXM6IEh0dHBSZXNwb25zZSwgaGFuZGxlcjogKCkgPT4gdW5rbm93biB8IFByb21pc2U8dW5rbm93bj4pOiBQcm9taXNlPHZvaWQ+IHtcclxuICAgIHRyeSB7XHJcbiAgICAgIGNvbnN0IHJlc3VsdCA9IGF3YWl0IGhhbmRsZXIoKVxyXG4gICAgICBpZiAocmVzdWx0ICE9PSB1bmRlZmluZWQpIHNlbmQocmVzLCAyMDAsIHJlc3VsdClcclxuICAgIH0gY2F0Y2ggKGVycm9yKSB7XHJcbiAgICAgIHNlbmQocmVzLCAyMDAsIHsgb2s6IGZhbHNlLCBtZXNzYWdlOiByZWRhY3QoKGVycm9yIGFzIEVycm9yKT8ubWVzc2FnZSA/PyBTdHJpbmcoZXJyb3IpKSB9KVxyXG4gICAgfVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU2Q0U4XHU1MThDXHU0RTAwXHU2NzYxXHU3Q0JFXHU3ODZFXHU4REVGXHU1Rjg0XHU3Njg0XHU5NzYyXHU2NzdGXHU2M0E1XHU1M0UzXHVGRjBDXHU2M0QyXHU0RUY2XHU1Mzc4XHU4RjdEXHU2NUY2XHU4MUVBXHU1MkE4XHU2NDU4XHU2Mzg5XHUzMDAyXHJcbiAgICogQHBhcmFtIHBhdGggXHU3NkY4XHU1QkY5IHByZWZpeCBcdTc2ODRcdThERUZcdTVGODRcdTMwMDJcclxuICAgKiBAcGFyYW0gaGFuZGxlciBcdTU5MDRcdTc0MDZcdTUxRkRcdTY1NzBcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiByb3V0ZShwYXRoOiBzdHJpbmcsIGhhbmRsZXI6IEhhbmRsZXIpOiB2b2lkIHtcclxuICAgIGVmZmVjdChcclxuICAgICAgKCkgPT5cclxuICAgICAgICB3ZWJTZXJ2ZXIucmVnaXN0ZXIoe1xyXG4gICAgICAgICAga2luZDogJ2V4YWN0JyxcclxuICAgICAgICAgIHBhdGg6IHByZWZpeCArIHBhdGgsXHJcbiAgICAgICAgICBoYW5kbGVyOiAocmVxLCByZXMpID0+IHtcclxuICAgICAgICAgICAgdm9pZCBhbnN3ZXIocmVzLCAoKSA9PiBoYW5kbGVyKHJlcSwgcmVzKSlcclxuICAgICAgICAgIH0sXHJcbiAgICAgICAgfSksXHJcbiAgICAgIGBsdW1hOiBcdThERUZcdTc1MzEgJHtwYXRofWAsXHJcbiAgICApXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTRFQ0VcdTY3RTVcdThCRTJcdTRFMzJcdTkxQ0NcdTUzRDZcdTY1RTVcdTVGRDdcdTY3NjFcdTY1NzBcdUZGMDgxXHUyMDEzNTAwXHVGRjBDXHU5RUQ4XHU4QkE0IDIwMFx1RkYwOVx1MzAwMlxyXG4gICAqIEBwYXJhbSByZXEgXHU4QkY3XHU2QzQyXHU1QkY5XHU4QzYxXHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU1NDA4XHU2Q0Q1XHU2NzYxXHU2NTcwXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gbG9nTGltaXQocmVxOiBIdHRwUmVxdWVzdCk6IG51bWJlciB7XHJcbiAgICB0cnkge1xyXG4gICAgICBjb25zdCBxdWVyeSA9IG5ldyBVUkwocmVxLnVybCA/PyAnLycsICdodHRwOi8veCcpLnNlYXJjaFBhcmFtcy5nZXQoJ2xpbWl0JylcclxuICAgICAgaWYgKHF1ZXJ5KSByZXR1cm4gTWF0aC5tYXgoMSwgTWF0aC5taW4oNTAwLCBOdW1iZXIocXVlcnkpIHx8IDIwMCkpXHJcbiAgICB9IGNhdGNoIHtcclxuICAgICAgLy8gVVJMIFx1NEUwRFx1NTQwOFx1NkNENVx1NUMzMVx1NzUyOFx1OUVEOFx1OEJBNFx1Njc2MVx1NjU3MFxyXG4gICAgfVxyXG4gICAgcmV0dXJuIDIwMFxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU0RUNFXHU2N0U1XHU4QkUyXHU0RTMyXHU5MUNDXHU1M0Q2XHU2RDg4XHU2MDZGXHU2NzYxXHU2NTcwXHVGRjA4MVx1MjAxMzEwMDBcdUZGMENcdTlFRDhcdThCQTQgMjAwXHVGRjA5XHUzMDAyXHJcbiAgICogQHBhcmFtIHJlcSBcdThCRjdcdTZDNDJcdTVCRjlcdThDNjFcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTU0MDhcdTZDRDVcdTY3NjFcdTY1NzBcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBtZXNzYWdlTGltaXQocmVxOiBIdHRwUmVxdWVzdCk6IG51bWJlciB7XHJcbiAgICBjb25zdCBxdWVyeSA9IHF1ZXJ5VmFsdWUocmVxLCAnbGltaXQnKVxyXG4gICAgaWYgKHF1ZXJ5KSByZXR1cm4gTWF0aC5tYXgoMSwgTWF0aC5taW4oMTAwMCwgTnVtYmVyKHF1ZXJ5KSB8fCAyMDApKVxyXG4gICAgcmV0dXJuIDIwMFxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU2Q0U4XHU1MThDXHU0RTAwXHU2NzYxXHU1RTI2XHU0RjFBXHU4QkREIGlkIFx1NzY4NFx1OTc2Mlx1Njc3Rlx1NjNBNVx1NTNFM1x1RkYwOFx1OERFRlx1NUY4NFx1NUY2Mlx1NTk4MiAvYWNjZXNzLzpjaGF0SWRcdUZGMDlcdUZGMENcdTYzRDJcdTRFRjZcdTUzNzhcdThGN0RcdTY1RjZcdTgxRUFcdTUyQThcdTY0NThcdTYzODlcdTMwMDJcclxuICAgKiB3ZWJTZXJ2ZXIgXHU1M0VBXHU4QkE0IGV4YWN0IC8gcHJlZml4IFx1NEUyNFx1NzlDRFx1NTMzOVx1OTE0RFx1RkYwQ1x1NEUxNFx1NTI0RFx1N0YwMFx1OERFRlx1NUY4NFx1NEUwRFx1ODBGRFx1NUUyNlx1N0VEM1x1NUMzRVx1NjU5Q1x1Njc2MFx1RkYwQ1xyXG4gICAqIFx1NjI0MFx1NEVFNVx1OEZEOVx1OTFDQ1x1NjMwOVx1NjVFMFx1NjU5Q1x1Njc2MFx1NTI0RFx1N0YwMFx1NkNFOFx1NTE4Q1x1RkYwQ1x1NTE4RFx1ODFFQVx1NURGMVx1NEVDRSBVUkwgXHU1QzNFXHU2QkI1XHU1M0Q2XHU0RjFBXHU4QkREIGlkXHUzMDAyXHJcbiAgICogQHBhcmFtIGJhc2UgXHU3NkY4XHU1QkY5IHByZWZpeCBcdTc2ODRcdTUyNERcdTdGMDBcdUZGMDhcdTRFMERcdTVFMjZcdTdFRDNcdTVDM0VcdTY1OUNcdTY3NjBcdUZGMDlcdUZGMENcdTRGOEJcdTU5ODIgL2FjY2Vzc1x1MzAwMlxyXG4gICAqIEBwYXJhbSBoYW5kbGVyIFx1NTkwNFx1NzQwNlx1NTFGRFx1NjU3MFx1RkYwQ1x1N0IyQ1x1NEUwMFx1NEUyQVx1NTNDMlx1NjU3MFx1NjYyRlx1ODlFM1x1NzgwMVx1NTQwRVx1NzY4NFx1NEYxQVx1OEJERCBpZFx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIHJvdXRlUHJlZml4KGJhc2U6IHN0cmluZywgaGFuZGxlcjogKGNoYXRJZDogc3RyaW5nLCByZXE6IEh0dHBSZXF1ZXN0KSA9PiB1bmtub3duIHwgUHJvbWlzZTx1bmtub3duPik6IHZvaWQge1xyXG4gICAgY29uc3QgZnVsbCA9IHByZWZpeCArIGJhc2VcclxuICAgIGVmZmVjdChcclxuICAgICAgKCkgPT5cclxuICAgICAgICB3ZWJTZXJ2ZXIucmVnaXN0ZXIoe1xyXG4gICAgICAgICAga2luZDogJ3ByZWZpeCcsXHJcbiAgICAgICAgICBwYXRoOiBmdWxsLFxyXG4gICAgICAgICAgaGFuZGxlcjogKHJlcSwgcmVzKSA9PiB7XHJcbiAgICAgICAgICAgIHZvaWQgYW5zd2VyKHJlcywgKCkgPT4ge1xyXG4gICAgICAgICAgICAgIGNvbnN0IGNoYXRJZCA9IGNoYXRJZEZyb20ocmVxLCBgJHtmdWxsfS9gKVxyXG4gICAgICAgICAgICAgIGlmIChjaGF0SWQgPT09IG51bGwpIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogJ1x1N0YzQVx1NUMxMVx1NEYxQVx1OEJERCBpZCcgfVxyXG4gICAgICAgICAgICAgIHJldHVybiBoYW5kbGVyKGNoYXRJZCwgcmVxKVxyXG4gICAgICAgICAgICB9KVxyXG4gICAgICAgICAgfSxcclxuICAgICAgICB9KSxcclxuICAgICAgYGx1bWE6IFx1OERFRlx1NzUzMSAke2Jhc2V9LzpjaGF0SWRgLFxyXG4gICAgKVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU0RUNFIFVSTCBcdTkxQ0NcdTUzRDZcdTUxRkFcdTUyNERcdTdGMDBcdTU0MEVcdTk3NjJcdTc2ODRcdTRGMUFcdThCREQgaWQgXHU1RTc2XHU4OUUzXHU3ODAxXHUzMDAyXHJcbiAgICogQHBhcmFtIHJlcSBcdThCRjdcdTZDNDJcdTVCRjlcdThDNjFcdTMwMDJcclxuICAgKiBAcGFyYW0gYmFzZSBcdTVCOENcdTY1NzRcdTUyNERcdTdGMDBcdUZGMDhcdTU0MkJcdTdFRDNcdTVDM0VcdTY1OUNcdTY3NjBcdUZGMDlcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTRGMUFcdThCREQgaWRcdUZGMUJcdThERUZcdTVGODRcdTRFMERcdTUzMzlcdTkxNERcdTYyMTZcdTVDM0VcdTZCQjVcdTRFM0FcdTdBN0FcdTY1RjZcdThGRDRcdTU2REUgbnVsbFx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIGNoYXRJZEZyb20ocmVxOiBIdHRwUmVxdWVzdCwgYmFzZTogc3RyaW5nKTogc3RyaW5nIHwgbnVsbCB7XHJcbiAgICBjb25zdCBwYXRoID0gKHJlcS51cmwgPz8gJy8nKS5zcGxpdCgnPycpWzBdID8/ICcnXHJcbiAgICBpZiAoIXBhdGguc3RhcnRzV2l0aChiYXNlKSkgcmV0dXJuIG51bGxcclxuICAgIGNvbnN0IHJlc3QgPSBwYXRoLnNsaWNlKGJhc2UubGVuZ3RoKVxyXG4gICAgaWYgKHJlc3QgPT09ICcnKSByZXR1cm4gbnVsbFxyXG4gICAgdHJ5IHtcclxuICAgICAgcmV0dXJuIGRlY29kZVVSSUNvbXBvbmVudChyZXN0KVxyXG4gICAgfSBjYXRjaCB7XHJcbiAgICAgIHJldHVybiByZXN0XHJcbiAgICB9XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTRFQ0VcdThCRjdcdTZDNDJcdTRGNTNcdTkxQ0NcdTUzRDZcdThCRkJcdTUxOTlcdTVGMDBcdTUxNzNcdUZGMUJcdTk3NUVcdTVFMDNcdTVDMTRcdTUwM0NcdTRFMDBcdTVGOEJcdTVGRkRcdTc1NjVcdTMwMDJcclxuICAgKiBAcGFyYW0gYm9keSBcdTg5RTNcdTY3OTBcdTU0MEVcdTc2ODRcdThCRjdcdTZDNDJcdTRGNTNcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTUzRUFcdTU0MkJcdTU0MDhcdTZDRDVcdTVCNTdcdTZCQjVcdTc2ODRcdTg4NjVcdTRFMDFcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBhY2Nlc3NQYXRjaChib2R5OiB1bmtub3duKTogeyByZWFkPzogYm9vbGVhbjsgd3JpdGU/OiBib29sZWFuIH0ge1xyXG4gICAgY29uc3Qgc3JjID0gYm9keSAmJiB0eXBlb2YgYm9keSA9PT0gJ29iamVjdCcgPyAoYm9keSBhcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPikgOiB7fVxyXG4gICAgY29uc3QgcGF0Y2g6IHsgcmVhZD86IGJvb2xlYW47IHdyaXRlPzogYm9vbGVhbiB9ID0ge31cclxuICAgIGlmICh0eXBlb2Ygc3JjLnJlYWQgPT09ICdib29sZWFuJykgcGF0Y2gucmVhZCA9IHNyYy5yZWFkXHJcbiAgICBpZiAodHlwZW9mIHNyYy53cml0ZSA9PT0gJ2Jvb2xlYW4nKSBwYXRjaC53cml0ZSA9IHNyYy53cml0ZVxyXG4gICAgcmV0dXJuIHBhdGNoXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTRFQ0VcdTY3RTVcdThCRTJcdTRFMzJcdTkxQ0NcdTUzRDZcdTRFMDBcdTRFMkFcdTUzQzJcdTY1NzBcdUZGMDhcdTUzRDZcdTRFMERcdTUyMzBcdThGRDRcdTU2REVcdTdBN0FcdTRFMzJcdUZGMDlcdTMwMDJcclxuICAgKiBAcGFyYW0gcmVxIFx1OEJGN1x1NkM0Mlx1NUJGOVx1OEM2MVx1MzAwMlxyXG4gICAqIEBwYXJhbSBuYW1lIFx1NTNDMlx1NjU3MFx1NTQwRFx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NTNDMlx1NjU3MFx1NTAzQ1x1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIHF1ZXJ5VmFsdWUocmVxOiBIdHRwUmVxdWVzdCwgbmFtZTogc3RyaW5nKTogc3RyaW5nIHtcclxuICAgIHRyeSB7XHJcbiAgICAgIHJldHVybiBuZXcgVVJMKHJlcS51cmwgPz8gJy8nLCAnaHR0cDovL3gnKS5zZWFyY2hQYXJhbXMuZ2V0KG5hbWUpID8/ICcnXHJcbiAgICB9IGNhdGNoIHtcclxuICAgICAgcmV0dXJuICcnXHJcbiAgICB9XHJcbiAgfVxyXG5cclxuICByb3V0ZSgnL3N0YXR1cycsICgpID0+IGNvbnRyb2wuc3RhdHVzKCkpXHJcblxyXG4gIHJvdXRlKCcvY29uZmlnJywgYXN5bmMgKHJlcSkgPT4ge1xyXG4gICAgLy8gR0VUIFx1OEJGQlx1OTE0RFx1N0Y2RVx1RkYwQ1BPU1QgXHU1QjU4XHU5MTREXHU3RjZFXHVGRjA4XHU1NDJCIHRva2VuXHVGRjBDXHU2NzJDXHU2NzNBXHU5NzYyXHU2NzdGXHU4MUVBXHU1REYxXHU3NTI4XHVGRjA5XHJcbiAgICBpZiAocmVxLm1ldGhvZCAhPT0gJ1BPU1QnKSByZXR1cm4gY29udHJvbC5jb25maWcoKVxyXG4gICAgcmV0dXJuIGNvbnRyb2wuc2F2ZShhd2FpdCByZWFkQm9keShyZXEpKVxyXG4gIH0pXHJcblxyXG4gIHJvdXRlKCcvbG9ncycsIChyZXEpID0+IGNvbnRyb2wubG9ncyhsb2dMaW1pdChyZXEpKSlcclxuXHJcbiAgLy8gXHU4QzAzXHU4QkQ1XHU3NTI4XHVGRjFBXHU2RTA1XHU3QTdBXHU5MTREXHU3RjZFXHUzMDAxXHU2NUU1XHU1RkQ3XHU1NDhDXHU0RjFBXHU4QkREXHU3RjEzXHU1QjU4XHUzMDAyXHU1M0VBXHU2M0E1XHU1M0Q3IFBPU1RcdUZGMENcdTkwN0ZcdTUxNERcdThCRUZcdTg5RTZcclxuICByb3V0ZSgnL3Jlc2V0JywgKHJlcSkgPT4gKHJlcS5tZXRob2QgPT09ICdQT1NUJyA/IGNvbnRyb2wucmVzZXQoKSA6IHsgb2s6IGZhbHNlLCBtZXNzYWdlOiAnXHU4QkY3XHU3NTI4IFBPU1QgXHU2RTA1XHU3QTdBXHU2M0QyXHU0RUY2XHU2NTcwXHU2MzZFJyB9KSlcclxuXHJcbiAgLy8gXHU1M0VBXHU2M0E1XHU1M0Q3IFBPU1RcdUZGMUFcdTkwN0ZcdTUxNEQgR0VUIFx1OTg4NFx1NTNENiAvIFx1NjY2RVx1OTAxQVx1OTRGRVx1NjNBNVx1OEJFRlx1ODlFNlx1RkYwQ1x1OTg3QVx1NjI0Qlx1NjUzNlx1N0E4NFx1OERFOFx1N0FEOVx1ODlFNlx1NTNEMVx1OTc2MlxyXG4gIHJvdXRlKCcvbG9ncy9vcGVuJywgKHJlcSkgPT5cclxuICAgIHJlcS5tZXRob2QgPT09ICdQT1NUJyA/IGNvbnRyb2wub3BlbkxvZ3NEaXIoKSA6IHsgb2s6IGZhbHNlLCBtZXNzYWdlOiAnXHU4QkY3XHU3NTI4IFBPU1QgXHU2MjUzXHU1RjAwXHU2NUU1XHU1RkQ3XHU2NTg3XHU0RUY2XHU1OTM5JyB9LFxyXG4gIClcclxuXHJcbiAgcm91dGUoJy9zbm93bHVtYS9jaGVjaycsIChyZXEpID0+IHtcclxuICAgIGxldCBkaXIgPSAnJ1xyXG4gICAgdHJ5IHtcclxuICAgICAgZGlyID0gbmV3IFVSTChyZXEudXJsID8/ICcvJywgJ2h0dHA6Ly94Jykuc2VhcmNoUGFyYW1zLmdldCgnZGlyJykgPz8gJydcclxuICAgIH0gY2F0Y2gge1xyXG4gICAgICAvLyBVUkwgXHU0RTBEXHU1NDA4XHU2Q0Q1XHU1QzMxXHU2MzA5XHU3QTdBXHU3NkVFXHU1RjU1XHU2OEMwXHU2N0U1XHVGRjA4XHU4RkQ0XHU1NkRFXHUzMDBDXHU4RkQ4XHU2Q0ExXHU1ODZCXHUzMDBEXHVGRjA5XHJcbiAgICB9XHJcbiAgICByZXR1cm4gY29udHJvbC5jaGVja0RpcihkaXIpXHJcbiAgfSlcclxuXHJcbiAgcm91dGUoJy9zbm93bHVtYS9zdGFydCcsIGFzeW5jICgpID0+IHtcclxuICAgIGNvbnN0IHJlc3VsdCA9IGF3YWl0IGNvbnRyb2wuc25vd2x1bWFTdGFydCgpXHJcbiAgICAvLyBcdTdGNTFcdTUxNzNcdTUyMUFcdThENzdcdTY3NjVcdUZGMUFcdTYyOEEgRFNIIFx1NTE3M1x1OTVFRFx1NjcxRlx1OTVGNFx1NzY4NFx1NkQ4OFx1NjA2Rlx1ODg2NVx1NEUwMFx1NkIyMVx1RkYwOFx1NTkzMVx1OEQyNVx1NEUwRFx1ODk4MVx1N0QyN1x1RkYwQ1x1NEUwQlx1NkIyMVx1NTQyRlx1NTJBOCAvIFx1OTFDRFx1OEZERVx1NEYxQVx1NTE4RFx1OEJENVx1RkYwOVx1MzAwMlxyXG4gICAgLy8gXHU1M0VBXHU1MTVDXHU1RTk1XHUzMDBDXHU2Q0ExXHU5MTREIFdTIFx1NTczMFx1NTc0MFx1MzAwRFx1NzY4NFx1NTczQVx1NjY2Rlx1RkYxQlx1OTE0RFx1NEU4NiBXUyBcdTVDMzFcdTdCNDlcdTc2N0JcdTVGNTVcdTUzRjdcdTY4MzhcdTVCRjlcdTkwMUFcdThGQzdcdTc2ODQgb25SZWFkeVx1MjAxNFx1MjAxNFxyXG4gICAgLy8gXHU4RkRFXHU3Njg0XHU0RTBEXHU2NjJGXHU1MkE5XHU2MjRCXHU4MUVBXHU1REYxXHU3Njg0XHU1M0Y3XHU2NUY2XHU3RUREXHU0RTBEXHU2MkM5XHU1Mzg2XHU1M0YyXHVGRjA4XHU4ODRDXHU0RTNBXHU4ODY4IFMtMDFcdUZGMDlcclxuICAgIGlmIChyZXN1bHQub2sgJiYgY29udHJvbC5lbmRwb2ludCgpLndzVXJsID09PSAnJykgcnVudGltZS5zdGFydCgpXHJcbiAgICByZXR1cm4gcmVzdWx0XHJcbiAgfSlcclxuXHJcbiAgcm91dGUoJy9zbm93bHVtYS9hdHRhY2gnLCBhc3luYyAocmVxKSA9PiBjb250cm9sLnNub3dsdW1hQXR0YWNoKHBpZE9mKGF3YWl0IHJlYWRCb2R5KHJlcSkpKSlcclxuICByb3V0ZSgnL3Nub3dsdW1hL3VubG9hZCcsIGFzeW5jIChyZXEpID0+IGNvbnRyb2wuc25vd2x1bWFVbmxvYWQocGlkT2YoYXdhaXQgcmVhZEJvZHkocmVxKSkpKVxyXG5cclxuICByb3V0ZSgnL3Nub3dsdW1hL3Byb2Nlc3NlcycsICgpID0+IGNvbnRyb2wuc25vd2x1bWFQcm9jZXNzZXMoKSlcclxuXHJcbiAgcm91dGUoJy9zbm93bHVtYS90ZXN0LXNlbmQnLCAoKSA9PiBjb250cm9sLnNub3dsdW1hVGVzdFNlbmQoKSlcclxuXHJcbiAgcm91dGUoJy9zbm93bHVtYS9yZXNldC1wYXNzd29yZCcsICgpID0+IGNvbnRyb2wuc25vd2x1bWFSZXNldFBhc3N3b3JkKCkpXHJcblxyXG4gIHJvdXRlKCcvc25vd2x1bWEvcGFzc3dvcmQnLCAoKSA9PiBjb250cm9sLnNub3dsdW1hUGFzc3dvcmQoKSlcclxuXHJcbiAgLy8gLS0tLS0tLS0tLSBcdTYxMUZcdTc3RTVcdTVDNDJcdUZGMUFcdTRGMUFcdThCRERcdTY3NDNcdTk2NTAgLyBcdTU2REVcdTg4NjVcdThGREJcdTVFQTYgLyBcdTdGM0FcdTUzRTMgLyBcdTYzMDlcdTRGMUFcdThCRERcdTZFMDVcdTk2NjQgLS0tLS0tLS0tLVxyXG5cclxuICByb3V0ZSgnL2FjY2VzcycsICgpID0+ICh7IG9rOiB0cnVlLCBvd25lcjogcnVudGltZS5hY2Nlc3Mub3duZXJDaGF0SWQoKSwgY2hhdHM6IHJ1bnRpbWUuYWNjZXNzLmxpc3QoKSB9KSlcclxuXHJcbiAgcm91dGUoJy9iYWNrZmlsbCcsICgpID0+ICh7IG9rOiB0cnVlLCAuLi5ydW50aW1lLmJhY2tmaWxsU3RhdGUoKSB9KSlcclxuXHJcbiAgcm91dGUoJy9nYXBzJywgKHJlcSkgPT4ge1xyXG4gICAgY29uc3QgY2hhdElkID0gcXVlcnlWYWx1ZShyZXEsICdjaGF0SWQnKVxyXG4gICAgcmV0dXJuIHsgb2s6IHRydWUsIGdhcHM6IHJ1bnRpbWUuZ2Fwcy5saXN0KGNoYXRJZCA9PT0gJycgPyB1bmRlZmluZWQgOiBjaGF0SWQpIH1cclxuICB9KVxyXG5cclxuICByb3V0ZVByZWZpeCgnL2FjY2VzcycsIGFzeW5jIChjaGF0SWQsIHJlcSkgPT4ge1xyXG4gICAgaWYgKChyZXEubWV0aG9kID8/ICdHRVQnKS50b1VwcGVyQ2FzZSgpICE9PSAnUFVUJykgcmV0dXJuIHsgb2s6IGZhbHNlLCBtZXNzYWdlOiAnXHU4QkY3XHU3NTI4IFBVVCBcdTRGRUVcdTY1MzlcdTRGMUFcdThCRERcdTY3NDNcdTk2NTAnIH1cclxuICAgIHJldHVybiB7IG9rOiB0cnVlLCAuLi5ydW50aW1lLnNldEFjY2VzcyhjaGF0SWQsIGFjY2Vzc1BhdGNoKGF3YWl0IHJlYWRCb2R5KHJlcSkpKSB9XHJcbiAgfSlcclxuXHJcbiAgLy8gR0VUIFx1OEJGQlx1NjcwMFx1OEZEMSBOIFx1Njc2MVx1RkYwOFx1NUYwMFx1NTNEMVx1OEMwM1x1OEJENVx1NzUyOFx1RkYwOVx1RkYxQkRFTEVURSBcdTZFMDVcdTk2NjRcdUZGMDhcdTUyNERcdTdBRUZcdTRGMUFcdTUxNDhcdTUwNUFcdTRFOENcdTZCMjFcdTc4NkVcdThCQTRcdUZGMENcdTRGNDZcdTU0MEVcdTdBRUZcdTRFMERcdTRGOURcdThENTZcdTVCODNcdUZGMUFcclxuICAvLyBcdTc2RjRcdTYzQTVcdThDMDNcdTRFNUZcdTYyNjdcdTg4NENcdUZGMENhdWRpdCBcdTkxQ0NcdTcxNjdcdTY4MzdcdTc1NTlcdTc1RDVcdUZGMDlcclxuICByb3V0ZVByZWZpeCgnL2ZlZWQnLCBhc3luYyAoY2hhdElkLCByZXEpID0+IHtcclxuICAgIGNvbnN0IG1ldGhvZCA9IChyZXEubWV0aG9kID8/ICdHRVQnKS50b1VwcGVyQ2FzZSgpXHJcbiAgICBpZiAobWV0aG9kID09PSAnREVMRVRFJykgcmV0dXJuIHsgb2s6IHRydWUsIC4uLihhd2FpdCBydW50aW1lLnJlbW92ZUNoYXQoY2hhdElkLCAnYXBpJykpIH1cclxuICAgIGlmIChtZXRob2QgPT09ICdHRVQnKSByZXR1cm4geyBvazogdHJ1ZSwgY2hhdElkLCBtZXNzYWdlczogcnVudGltZS5mZWVkLnJlYWQoY2hhdElkLCB7IGxpbWl0OiBtZXNzYWdlTGltaXQocmVxKSB9KSB9XHJcbiAgICByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6ICdcdThCRjdcdTc1MjggR0VUIFx1OEJGQlx1NTNENiAvIERFTEVURSBcdTZFMDVcdTk2NjRcdTRGMUFcdThCRERcdTY1NzBcdTYzNkUnIH1cclxuICB9KVxyXG59XHJcbiIsICIvLyBMdW1hIFx1MDBCNyBPbmVCb3QgXHU0RThCXHU0RUY2XHU2M0E1XHU1MTY1XHVGRjA4XHU1MjA2XHU2QjY1XHU1QjlFXHU3M0IwXHU2NUI5XHU2ODQ4XHU3QjJDIDAgXHU2QjY1XHVGRjA5XHVGRjFBXHU4RkRFIFNub3dMdW1hIFx1NzY4NFx1NkI2M1x1NTQxMSBXU1x1RkYwQ1x1NjUzNlx1NTE2OFx1OTFDRlx1NEU4Qlx1NEVGNlx1MzAwMlxyXG4vL1xyXG4vLyBcdTgwNENcdThEMjNcdTUyM0JcdTYxMEZcdTY1MzZcdTdBODRcdUZGMUFcclxuLy8gICAtIFx1NTNFQVx1OEQxRlx1OEQyM1x1MzAwQ1x1OEZERVx1NjNBNSBcdTIxOTIgXHU2NTM2XHU0RThCXHU0RUY2IFx1MjE5MiBcdTU2REVcdThDMDMgb25FdmVudFx1MzAwRFx1RkYwQ1x1NEUwRFx1ODlFM1x1Njc5MFx1MzAwMVx1NEUwRFx1OEZDN1x1NkVFNFx1MzAwMVx1NEUwRFx1ODQzRFx1NzZEOFx1RkYwOFx1OTBBM1x1NjYyRiBxcS1tc2ctc3RvcmUvaW5ncmVzcy50cyBcdTc2ODRcdTRFOEJcdUZGMDlcdUZGMUJcclxuLy8gICAtIFx1NjVBRFx1N0VCRlx1ODFFQVx1NTJBOFx1OTFDRFx1OEZERVx1RkYxQVx1NjMwN1x1NjU3MFx1OTAwMFx1OTA3Rlx1RkYwOFx1OUVEOFx1OEJBNCA1cyBcdThENzdcdTZCNjVcdTMwMDE2MHMgXHU1QzAxXHU5ODc2XHVGRjA5XHVGRjBDXHU2QkNGXHU2QjIxXHU1QzFEXHU4QkQ1XHU5MEZEXHU3M0IwXHU4QkZCIGVuZHBvaW50XHVGRjBDXHJcbi8vICAgICBcdTk3NjJcdTY3N0ZcdTkxQ0NcdTY1MzlcdTRFODYgU25vd0x1bWEgXHU3NkVFXHU1RjU1IC8gXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHVGRjBDXHU0RTBCXHU0RTAwXHU4RjZFXHU4MUVBXHU1MkE4XHU3NTFGXHU2NTQ4XHVGRjFCXHJcbi8vICAgLSBcdTMwMENcdTY2RkVcdTdFQ0ZcdThGREVcdTRFMEFcdThGQzcgXHUyMTkyIFx1NjM4OVx1N0VCRiBcdTIxOTIgXHU1MThEXHU4RkRFXHU0RTBBXHUzMDBEXHU4OUM2XHU0RTNBXHU2NUFEXHU3RUJGXHU3QTk3XHU1M0UzXHVGRjBDXHU1NkRFXHU4QzAzIG9uUmVjb25uZWN0KHsgZnJvbSwgdG8gfSlcdUZGMENcclxuLy8gICAgIFx1NzUzMVx1ODhDNVx1OTE0RFx1NUM0Mlx1OEJCMFx1N0YzQVx1NTNFM1x1NUU3Nlx1NjM5MiByZWNvbm5lY3QgXHU1NkRFXHU4ODY1XHVGRjA4XHU4RkRFXHU2M0E1XHU1QzQyXHU4MUVBXHU1REYxXHU0RTBEXHU3N0U1XHU5MDUzIGZlZWQgXHU0RTBFXHU1NkRFXHU4ODY1XHVGRjA5XHVGRjFCXHJcbi8vICAgLSBcdTc2N0JcdTVGNTVcdTUzRjdcdTY4MzhcdTVCRjlcdUZGMUFcdTRFOEJcdTRFRjYgc2VsZl9pZCBcdTRFMEVcdTY3MUZcdTY3MUJcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTRFMERcdTdCMjZcdTY1RjZcdTRFMjJcdTVGMDNcdThCRTVcdTRFOEJcdTRFRjZcdTVFNzZcdTY1QURcdTVGMDBcdUZGMENcclxuLy8gICAgIFx1NjMwOVx1NjcwMFx1OTU3Rlx1OTAwMFx1OTA3Rlx1OTFDRFx1OEJENVx1MjAxNFx1MjAxNFx1NEUzQlx1NEVCQVx1NjM2Mlx1NTZERVx1NkI2M1x1Nzg2RVx1NzY4NFx1NzY3Qlx1NUY1NVx1NTNGN1x1NTQwRVx1ODBGRFx1ODFFQVx1NjEwOFx1RkYxQlxyXG4vLyAgIC0gb25SZWFkeSAvIG9uUmVjb25uZWN0IFx1OTBGRFx1NEVFNVx1MzAwQ1x1NzY3Qlx1NUY1NVx1NTNGN1x1NjgzOFx1NUJGOVx1OTAxQVx1OEZDN1x1MzAwRFx1NEUzQVx1NTI0RFx1NjNEMFx1RkYwOFx1OTE0RFx1NEU4NiBleHBlY3RVaW4gXHU2NUY2XHU0RUU1XHU3QjJDXHU0RTAwXHU2NzYxXHJcbi8vICAgICBzZWxmX2lkIFx1NUJGOVx1NUY5N1x1NEUwQVx1NzY4NFx1NEU4Qlx1NEVGNlx1NEUzQVx1NTFDNlx1RkYwOVx1RkYxQVx1OEZERVx1NzY4NFx1NEUwRFx1NjYyRlx1NTJBOVx1NjI0Qlx1ODFFQVx1NURGMVx1NzY4NFx1NTNGN1x1RkYwQ1x1NEUwQVx1NUM0Mlx1N0VERFx1NEUwRFx1NjM2RVx1NkI2NFx1NjJDOVx1NTM4Nlx1NTNGMlx1RkYwOFx1ODg0Q1x1NEUzQVx1ODg2OCBTLTAxXHVGRjA5XHVGRjFCXHJcbi8vICAgLSB0b2tlbiBcdThENzAgVVJMIFx1NjdFNVx1OEJFMlx1NTNDMlx1NjU3MCBhY2Nlc3NfdG9rZW5cdUZGMUFOb2RlIFx1ODFFQVx1NUUyNlx1NzY4NCBXZWJTb2NrZXQgXHU0RTBEXHU2NTJGXHU2MzAxXHU4MUVBXHU1QjlBXHU0RTQ5XHU4QkY3XHU2QzQyXHU1OTM0XHVGRjBDXHJcbi8vICAgICBPbmVCb3QgdjExIFx1NTE0MVx1OEJCOFx1NjdFNVx1OEJFMlx1NTNDMlx1NjU3MFx1OTI3NFx1Njc0M1x1MzAwMlxyXG4vL1xyXG4vLyBcdTZDQTFcdTkxNEQgV1MgXHU1NzMwXHU1NzQwXHU2NUY2XHU0RTBEXHU2NjJGXHU5NTE5XHU4QkVGXHVGRjFBXHU4QkIwXHU0RTAwXHU2NzYxXHU1NDRBXHU4QjY2XHU1NDBFXHU1QjlBXHU2NzFGXHU5MUNEXHU2M0EyXHVGRjA4XHU3NTI4XHU2MjM3XHU2NTM5XHU1OTdEIFNub3dMdW1hIFx1OTE0RFx1N0Y2RVx1NTM3M1x1ODFFQVx1NTJBOFx1NjNBNVx1NEUwQVx1RkYwOVx1MzAwMlxyXG5cclxuaW1wb3J0IHR5cGUgeyBMb2dTaW5rIH0gZnJvbSAnLi4vY29yZS9sb2dnZXIuanMnXHJcbmltcG9ydCB0eXBlIHsgT25lYm90RXZlbnQgfSBmcm9tICcuL3R5cGVzLmpzJ1xyXG5cclxuLyoqIFx1NkQ0Rlx1ODlDOFx1NTY2OFx1NUYwRiBXZWJTb2NrZXQgXHU3Njg0XHU2NzAwXHU1QzBGXHU1RjYyXHU2MDAxXHVGRjA4Tm9kZSBcdTIyNjUgMjIgXHU4MUVBXHU1RTI2XHVGRjBDXHU4RkQ5XHU5MUNDXHU1M0VBXHU3NTI4XHU1MjMwXHU4RkQ5XHU1MUUwXHU0RTJBXHU2MjEwXHU1NDU4XHVGRjA5XHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgUmF3U29ja2V0IHtcclxuICBjbG9zZShjb2RlPzogbnVtYmVyLCByZWFzb24/OiBzdHJpbmcpOiB2b2lkXHJcbiAgYWRkRXZlbnRMaXN0ZW5lcih0eXBlOiBzdHJpbmcsIGxpc3RlbmVyOiAoZXZlbnQ6IHsgZGF0YT86IHVua25vd24gfSkgPT4gdm9pZCk6IHZvaWRcclxufVxyXG5cclxuLyoqIFx1OTAyMFx1NEUwMFx1Njc2MVx1OEZERVx1NjNBNVx1NzY4NFx1NURFNVx1NTM4Mlx1RkYxQlx1OUVEOFx1OEJBNFx1NzUyOFx1NTE2OFx1NUM0MCBXZWJTb2NrZXRcdUZGMENcdTZENEJcdThCRDVcdTZDRThcdTUxNjVcdTUwNDdcdTRFRjZcdTMwMDIgKi9cclxuZXhwb3J0IHR5cGUgU29ja2V0RmFjdG9yeSA9ICh1cmw6IHN0cmluZykgPT4gUmF3U29ja2V0XHJcblxyXG4vKiogXHU4RkRFXHU2M0E1XHU3NkVFXHU2ODA3XHVGRjFBXHU0RUNFIFNub3dMdW1hIFx1OTE0RFx1N0Y2RVx1OEJGQlx1NTFGQVx1Njc2NVx1NzY4NCBXUyBcdTU3MzBcdTU3NDBcdTRFMEUgdG9rZW5cdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBHYXRld2F5VGFyZ2V0IHtcclxuICB3c1VybDogc3RyaW5nXHJcbiAgd3NUb2tlbjogc3RyaW5nXHJcbn1cclxuXHJcbi8qKiBcdTY1QURcdTdFQkZcdTdBOTdcdTUzRTNcdUZGMUFcdTRFQ0VcdTY4QzBcdTZENEJcdTUyMzBcdTYzODlcdTdFQkZcdTUyMzBcdTkxQ0RcdTY1QjBcdThGREVcdTRFMEFcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBSZWNvbm5lY3RJbmZvIHtcclxuICAvKiogXHU2OEMwXHU2RDRCXHU1MjMwXHU2Mzg5XHU3RUJGXHU3Njg0XHU2NUY2XHU1MjNCXHVGRjA4bXNcdUZGMDlcdTMwMDIgKi9cclxuICBmcm9tOiBudW1iZXJcclxuICAvKiogXHU5MUNEXHU2NUIwXHU4RkRFXHU0RTBBXHU3Njg0XHU2NUY2XHU1MjNCXHVGRjA4bXNcdUZGMDlcdTMwMDIgKi9cclxuICB0bzogbnVtYmVyXHJcbn1cclxuXHJcbi8qKiBcdTUyMUJcdTVFRkFcdTRFOEJcdTRFRjZcdTVCQTJcdTYyMzdcdTdBRUZcdTk3MDBcdTg5ODFcdTc2ODRcdTRGOURcdThENTZcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBFdmVudENsaWVudE9wdGlvbnMge1xyXG4gIC8qKiBcdTZCQ0ZcdTZCMjFcdTVDMURcdThCRDVcdTkwRkRcdTczQjBcdThCRkJcdUZGMDhcdTkxNERcdTdGNkVcdTY1MzlcdTRFODZcdTRFMEJcdTRFMDBcdThGNkVcdTc1MUZcdTY1NDhcdUZGMDlcdTMwMDIgKi9cclxuICBlbmRwb2ludDogKCkgPT4gR2F0ZXdheVRhcmdldFxyXG4gIC8qKiBcdTY1MzZcdTUyMzBcdTRFMDBcdTRFMkFcdTRFOEJcdTRFRjZcdTVDMzFcdTU2REVcdThDMDNcdUZGMDhcdTRFMERcdTg5RTNcdTY3OTBcdTMwMDFcdTRFMERcdThGQzdcdTZFRTRcdTIwMTRcdTIwMTRcdTkwQTNcdTY2MkYgaW5ncmVzcyBcdTc2ODRcdTRFOEJcdUZGMDlcdTMwMDIgKi9cclxuICBvbkV2ZW50OiAoZXY6IE9uZWJvdEV2ZW50KSA9PiB2b2lkXHJcbiAgLyoqIFx1NjcxRlx1NjcxQlx1NzY4NFx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1RkYxQVx1NEU4Qlx1NEVGNiBzZWxmX2lkIFx1NEUwRFx1N0IyNlx1NjVGNlx1NEUyMlx1NUYwM1x1NUU3Nlx1NjVBRFx1NUYwMFx1RkYxQlx1N0E3QVx1NEUzMlx1ODg2OFx1NzkzQVx1NEUwRFx1NjgzOFx1NUJGOVx1MzAwMiAqL1xyXG4gIGV4cGVjdFVpbj86IHN0cmluZ1xyXG4gIC8qKiBcdTdCMkNcdTRFMDBcdTZCMjFcdTMwMENcdThGREVcdTYzQTVcdTVDMzFcdTdFRUFcdTRFMTRcdTc2N0JcdTVGNTVcdTUzRjdcdTY4MzhcdTVCRjlcdTkwMUFcdThGQzdcdTMwMERcdTY1RjZcdTU2REVcdThDMDNcdUZGMDhcdTg4QzVcdTkxNERcdTVDNDJcdTU3MjhcdThGRDlcdTkxQ0NcdTYzOTIgcmVzdGFydCBcdTU2REVcdTg4NjVcdUZGMDlcdTMwMDIgKi9cclxuICBvblJlYWR5PzogKCkgPT4gdm9pZFxyXG4gIC8qKiBcdTY2RkVcdTdFQ0ZcdTVDMzFcdTdFRUFcdThGQzdcdTMwMDFcdTYzODlcdTdFQkZcdTU0MEVcdTUxOERcdThGREVcdTRFMEFcdTRFMTRcdTY4MzhcdTVCRjlcdTkwMUFcdThGQzdcdTY1RjZcdTU2REVcdThDMDNcdUZGMDhcdTg4QzVcdTkxNERcdTVDNDJcdThCQjBcdTdGM0FcdTUzRTNcdTMwMDFcdTYzOTIgcmVjb25uZWN0IFx1NTZERVx1ODg2NVx1RkYwOVx1MzAwMiAqL1xyXG4gIG9uUmVjb25uZWN0PzogKGluZm86IFJlY29ubmVjdEluZm8pID0+IHZvaWRcclxuICAvKiogXHU1M0Q2XHU1RjUzXHU1MjREXHU2NUY2XHU1MjNCXHVGRjBDXHU5RUQ4XHU4QkE0IERhdGUubm93XHVGRjFCXHU2RDRCXHU4QkQ1XHU2Q0U4XHU1MTY1XHU1MDQ3XHU2NUY2XHU5NDlGXHUzMDAyICovXHJcbiAgbm93PzogKCkgPT4gbnVtYmVyXHJcbiAgLyoqIFx1OTAwMFx1OTA3RiAvIFx1NjNBMlx1NkQ0Qlx1N0I0OVx1NUY4NVx1RkYwQ1x1OUVEOFx1OEJBNCBzZXRUaW1lb3V0XHVGRjFCXHU2RDRCXHU4QkQ1XHU2Q0U4XHU1MTY1XHU1MTREXHU3NzFGXHU3QjQ5XHUzMDAyICovXHJcbiAgd2FpdD86IChtczogbnVtYmVyKSA9PiBQcm9taXNlPHZvaWQ+XHJcbiAgLyoqIFx1OTFDRFx1OEJENVx1OTAwMFx1OTA3Rlx1OEQ3N1x1NkI2NVx1OTVGNFx1OTY5NFx1RkYwOG1zXHVGRjA5XHVGRjBDXHU5RUQ4XHU4QkE0IDUwMDBcdTMwMDIgKi9cclxuICByZXRyeUJhc2VNcz86IG51bWJlclxyXG4gIC8qKiBcdTkxQ0RcdThCRDVcdTkwMDBcdTkwN0ZcdTVDMDFcdTk4NzZcdUZGMDhtc1x1RkYwOVx1RkYwQ1x1OUVEOFx1OEJBNCA2MDAwMFx1MzAwMiAqL1xyXG4gIHJldHJ5TWF4TXM/OiBudW1iZXJcclxuICAvKiogXHU2Q0ExXHU5MTREIFdTIFx1NTczMFx1NTc0MFx1NjVGNlx1NzY4NFx1OTFDRFx1NjNBMlx1OTVGNFx1OTY5NFx1RkYwOG1zXHVGRjA5XHVGRjBDXHU5RUQ4XHU4QkE0IDMwMDAwXHUzMDAyICovXHJcbiAgcHJvYmVNcz86IG51bWJlclxyXG4gIC8qKiBcdTVFRkFcdThGREVcdThEODVcdTY1RjZcdUZGMDhtc1x1RkYwOVx1RkYwQ1x1OUVEOFx1OEJBNCAxMDAwMFx1MzAwMiAqL1xyXG4gIGNvbm5lY3RUaW1lb3V0TXM/OiBudW1iZXJcclxuICAvKiogXHU5MDIwXHU4RkRFXHU2M0E1XHU3Njg0XHU1REU1XHU1MzgyXHVGRjFCXHU0RTBEXHU0RjIwXHU3NTI4XHU1MTY4XHU1QzQwIFdlYlNvY2tldFx1RkYwOFx1NkNBMVx1NjcwOVx1NTE2OFx1NUM0MFx1NUJGOVx1OEM2MVx1NjVGNlx1NUJBMlx1NjIzN1x1N0FFRlx1NEUwRFx1NTQyRlx1NTJBOFx1NUU3Nlx1NTQ0QVx1OEI2Nlx1RkYwOVx1MzAwMiAqL1xyXG4gIHNvY2tldD86IFNvY2tldEZhY3RvcnlcclxuICAvKiogXHU2NUU1XHU1RkQ3XHU1MUZBXHU1M0UzXHUzMDAyICovXHJcbiAgbG9nPzogTG9nU2lua1xyXG59XHJcblxyXG4vKiogXHU0RThCXHU0RUY2XHU1QkEyXHU2MjM3XHU3QUVGXHU1MUZBXHU1M0UzXHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgRXZlbnRDbGllbnQge1xyXG4gIC8qKiBcdTVGMDBcdTU5Q0JcdThGREVcdTYzQTVcdTVGQUFcdTczQUZcdUZGMDhcdTVFNDJcdTdCNDlcdUZGMUFcdTVERjJcdTU0MkZcdTUyQThcdTUxOERcdThDMDNcdTY2MkZcdTdBN0FcdTY0Q0RcdTRGNUNcdUZGMDlcdTMwMDIgKi9cclxuICBzdGFydCgpOiB2b2lkXHJcbiAgLyoqIFx1NTA1Q1x1NkI2Mlx1RkYxQVx1NjVBRFx1NUYwMFx1NUY1M1x1NTI0RFx1OEZERVx1NjNBNVx1NUU3Nlx1N0I0OVx1NUZBQVx1NzNBRlx1NzcxRlx1NkI2M1x1OTAwMFx1NTFGQVx1MzAwMiAqL1xyXG4gIHN0b3AoKTogUHJvbWlzZTx2b2lkPlxyXG4gIC8qKiBcdThGRDBcdTg4NENcdTY1RjZcdTcyQjZcdTYwMDFcdTVGRUJcdTcxNjdcdTMwMDIgKi9cclxuICBzdGF0ZSgpOiB7IGNvbm5lY3RlZDogYm9vbGVhbjsgYXR0ZW1wdHM6IG51bWJlciB9XHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTc3MUZcdTdCNDlcdTVGODVcdUZGMUFcdTc1MUZcdTRFQTdcdTczQUZcdTU4ODNcdTc1MjhcdUZGMEN1bnJlZiBcdTRGRERcdThCQzFcdTRFMERcdTYyRDZcdTRGNEZcdTVCQkZcdTRFM0JcdTkwMDBcdTUxRkFcdTMwMDJcclxuICogQHBhcmFtIG1zIFx1NkJFQlx1NzlEMlx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTUyMzBcdTcwQjlcdTU0MEUgcmVzb2x2ZVx1MzAwMlxyXG4gKi9cclxuZnVuY3Rpb24gZGVmYXVsdFdhaXQobXM6IG51bWJlcik6IFByb21pc2U8dm9pZD4ge1xyXG4gIHJldHVybiBuZXcgUHJvbWlzZTx2b2lkPigocmVzb2x2ZSkgPT4ge1xyXG4gICAgY29uc3QgdGltZXIgPSBzZXRUaW1lb3V0KHJlc29sdmUsIG1zKVxyXG4gICAgdGltZXIudW5yZWY/LigpXHJcbiAgfSlcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1OUVEOFx1OEJBNFx1OEZERVx1NjNBNVx1NURFNVx1NTM4Mlx1RkYxQVx1NzUyOCBOb2RlIFx1ODFFQVx1NUUyNlx1NzY4NFx1NTE2OFx1NUM0MCBXZWJTb2NrZXRcdTMwMDJcclxuICogQHJldHVybnMgXHU1REU1XHU1MzgyXHVGRjFCXHU2Q0ExXHU2NzA5XHU1MTY4XHU1QzQwXHU1QkY5XHU4QzYxXHVGRjA4Tm9kZSA8IDIyXHVGRjA5XHU2NUY2XHU4RkQ0XHU1NkRFIG51bGxcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIGRlZmF1bHRTb2NrZXRGYWN0b3J5KCk6IFNvY2tldEZhY3RvcnkgfCBudWxsIHtcclxuICBjb25zdCBjYW5kaWRhdGUgPSAoZ2xvYmFsVGhpcyBhcyB7IFdlYlNvY2tldD86IHVua25vd24gfSkuV2ViU29ja2V0XHJcbiAgaWYgKHR5cGVvZiBjYW5kaWRhdGUgIT09ICdmdW5jdGlvbicpIHJldHVybiBudWxsXHJcbiAgY29uc3QgQ3RvciA9IGNhbmRpZGF0ZSBhcyBuZXcgKHVybDogc3RyaW5nKSA9PiBSYXdTb2NrZXRcclxuICByZXR1cm4gKHVybDogc3RyaW5nKTogUmF3U29ja2V0ID0+IG5ldyBDdG9yKHVybClcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NTNENlx1NTczMFx1NTc0MFx1OTFDQ1x1NzY4NCBob3N0OnBvcnRcdUZGMDhcdTY1RTVcdTVGRDdcdTkxQ0NcdTUzRUFcdTUxRkFcdTczQjBcdThGRDlcdTRFMkFcdUZGMENcdTRFMERcdTUxRkFcdTczQjAgdG9rZW5cdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIHVybCBcdTVCOENcdTY1NzRcdTU3MzBcdTU3NDBcdTMwMDJcclxuICogQHJldHVybnMgaG9zdDpwb3J0XHVGRjFCXHU4OUUzXHU2NzkwXHU0RTBEXHU1MUZBXHU2NzY1XHU4RkQ0XHU1NkRFXHU1MzlGXHU2NTg3XHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiBob3N0T2YodXJsOiBzdHJpbmcpOiBzdHJpbmcge1xyXG4gIHRyeSB7XHJcbiAgICByZXR1cm4gbmV3IFVSTCh1cmwpLmhvc3RcclxuICB9IGNhdGNoIHtcclxuICAgIHJldHVybiB1cmxcclxuICB9XHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTYyOEEgdG9rZW4gXHU2MkZDXHU4RkRCXHU1NzMwXHU1NzQwXHU2N0U1XHU4QkUyXHU1M0MyXHU2NTcwXHVGRjA4V2ViU29ja2V0IFx1NkNBMVx1NkNENVx1NUUyNlx1ODFFQVx1NUI5QVx1NEU0OVx1OEJGN1x1NkM0Mlx1NTkzNFx1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gd3NVcmwgV1MgXHU1NzMwXHU1NzQwXHUzMDAyXHJcbiAqIEBwYXJhbSB0b2tlbiBcdThCQkZcdTk1RUVcdTRFRTRcdTcyNENcdUZGMUJcdTdBN0FcdTRFMzJcdTRFMERcdTYyRkNcdTMwMDJcclxuICogQHJldHVybnMgXHU2MkZDXHU1OTdEXHU3Njg0XHU1NzMwXHU1NzQwXHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiB3aXRoVG9rZW4od3NVcmw6IHN0cmluZywgdG9rZW46IHN0cmluZyk6IHN0cmluZyB7XHJcbiAgY29uc3QgY2xlYW4gPSB3c1VybC50cmltKClcclxuICBpZiAodG9rZW4gPT09ICcnKSByZXR1cm4gY2xlYW5cclxuICByZXR1cm4gYCR7Y2xlYW59JHtjbGVhbi5pbmNsdWRlcygnPycpID8gJyYnIDogJz8nfWFjY2Vzc190b2tlbj0ke2VuY29kZVVSSUNvbXBvbmVudCh0b2tlbil9YFxyXG59XHJcblxyXG4vKipcclxuICogXHU1MjFCXHU1RUZBIE9uZUJvdCBcdTRFOEJcdTRFRjZcdTVCQTJcdTYyMzdcdTdBRUZcdTMwMDJcclxuICogQHBhcmFtIG9wdGlvbnMgXHU4OUMxIEV2ZW50Q2xpZW50T3B0aW9uc1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTRFOEJcdTRFRjZcdTVCQTJcdTYyMzdcdTdBRUZcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBjcmVhdGVFdmVudENsaWVudChvcHRpb25zOiBFdmVudENsaWVudE9wdGlvbnMpOiBFdmVudENsaWVudCB7XHJcbiAgY29uc3Qgbm93ID0gb3B0aW9ucy5ub3cgPz8gRGF0ZS5ub3dcclxuICBjb25zdCBsb2cgPSBvcHRpb25zLmxvZ1xyXG4gIGNvbnN0IHJldHJ5QmFzZU1zID0gTWF0aC5tYXgoMCwgb3B0aW9ucy5yZXRyeUJhc2VNcyA/PyA1MDAwKVxyXG4gIGNvbnN0IHJldHJ5TWF4TXMgPSBNYXRoLm1heChyZXRyeUJhc2VNcywgb3B0aW9ucy5yZXRyeU1heE1zID8/IDYwXzAwMClcclxuICBjb25zdCBwcm9iZU1zID0gTWF0aC5tYXgoMSwgb3B0aW9ucy5wcm9iZU1zID8/IDMwXzAwMClcclxuICBjb25zdCBjb25uZWN0VGltZW91dE1zID0gTWF0aC5tYXgoMSwgb3B0aW9ucy5jb25uZWN0VGltZW91dE1zID8/IDEwXzAwMClcclxuICBjb25zdCB3YWl0ID0gb3B0aW9ucy53YWl0ID8/IGRlZmF1bHRXYWl0XHJcbiAgY29uc3QgZmFjdG9yeTogU29ja2V0RmFjdG9yeSB8IG51bGwgPSBvcHRpb25zLnNvY2tldCA/PyBkZWZhdWx0U29ja2V0RmFjdG9yeSgpXHJcblxyXG4gIGxldCBzdGFydGVkID0gZmFsc2VcclxuICBsZXQgc3RvcHBlZCA9IGZhbHNlXHJcbiAgbGV0IGNvbm5lY3RlZCA9IGZhbHNlXHJcbiAgbGV0IGF0dGVtcHRzID0gMFxyXG4gIC8qKiBvblJlYWR5IFx1NjYyRlx1NTQyNlx1NURGMlx1ODlFNlx1NTNEMVx1OEZDN1x1RkYxQVx1ODlFNlx1NTNEMVx1OEZDN1x1NEU0Qlx1NTQwRVx1RkYwQ1x1MzAwQ1x1NjM4OVx1N0VCRlx1MjE5Mlx1NTE4RFx1OEZERVx1NEUwQVx1MzAwRFx1NjI0RFx1N0I5NyBvblJlY29ubmVjdFx1RkYwOFx1ODAwQ1x1NEUwRFx1NjYyRlx1N0IyQ1x1NEUwMFx1NkIyMVx1NUMzMVx1N0VFQVx1RkYwOVx1MzAwMiAqL1xyXG4gIGxldCBldmVyUmVhZHkgPSBmYWxzZVxyXG4gIGxldCB3YXJuZWROb1VybCA9IGZhbHNlXHJcbiAgbGV0IGNvbnNlY3V0aXZlRmFpbHMgPSAwXHJcbiAgbGV0IGxvb3BEb25lOiBQcm9taXNlPHZvaWQ+ID0gUHJvbWlzZS5yZXNvbHZlKClcclxuICAvKiogXHU2OEMwXHU2RDRCXHU1MjMwXHU2Mzg5XHU3RUJGXHU3Njg0XHU2NUY2XHU1MjNCXHVGRjFCbnVsbCBcdTg4NjhcdTc5M0FcdTVGNTNcdTUyNERcdTU3MjhcdTdFQkZcdTYyMTZcdTRFQ0VcdTZDQTFcdThGREVcdTRFMEFcdThGQzdcdTMwMDIgKi9cclxuICBsZXQgZGlzY29ubmVjdGVkQXQ6IG51bWJlciB8IG51bGwgPSBudWxsXHJcbiAgLyoqIFx1NUY1M1x1NTI0RFx1OEZERVx1NjNBNVx1RkYxQlx1NzY3Qlx1OTUxOVx1NTNGN1x1NjVGNlx1ODk4MVx1NEVDRVx1NkQ4OFx1NjA2Rlx1NTZERVx1OEMwM1x1OTFDQ1x1NjI4QVx1NUI4M1x1NTE3M1x1NjM4OVx1MzAwMiAqL1xyXG4gIGxldCBjdXJyZW50OiBSYXdTb2NrZXQgfCBudWxsID0gbnVsbFxyXG4gIC8qKiBzdG9wIFx1NjVGNlx1NjUzRVx1ODg0Q1x1NjI0MFx1NjcwOVx1NTcyOFx1N0I0OVx1NzY4NFx1OTAwMFx1OTA3RiAvIFx1NjNBMlx1NkQ0Qlx1MzAwMiAqL1xyXG4gIGxldCByZWxlYXNlOiAoKSA9PiB2b2lkID0gKCkgPT4ge31cclxuICBjb25zdCBzdG9wU2lnbmFsID0gbmV3IFByb21pc2U8dm9pZD4oKHJlc29sdmUpID0+IHtcclxuICAgIHJlbGVhc2UgPSByZXNvbHZlXHJcbiAgfSlcclxuXHJcbiAgLyoqXHJcbiAgICogXHU3QjQ5XHU1Rjg1XHVGRjBDXHU0RjQ2IHN0b3AgXHU0RjE4XHU1MTQ4XHVGRjFBXHU1MDVDXHU1QkEyXHU2MjM3XHU3QUVGXHU0RTBEXHU1RkM1XHU3QjQ5XHU1QjhDXHU5MDAwXHU5MDdGXHUzMDAyXHJcbiAgICogQHBhcmFtIG1zIFx1NjcyQ1x1Njc2NVx1ODk4MVx1N0I0OVx1NTkxQVx1NEU0NVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIHdhaXRPclN0b3AobXM6IG51bWJlcik6IFByb21pc2U8dm9pZD4ge1xyXG4gICAgYXdhaXQgUHJvbWlzZS5yYWNlKFt3YWl0KG1zKSwgc3RvcFNpZ25hbF0pXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTU5MDRcdTc0MDZcdTRFMDBcdTY3NjFcdTYzQThcdTkwMDFcdUZGMUFKU09OIFx1MjE5MiBcdTRFOEJcdTRFRjYgXHUyMTkyIG9uRXZlbnRcdTMwMDJcdTk3NUUgSlNPTlx1MzAwMVx1OTc1RVx1NEU4Qlx1NEVGNlx1MzAwMVx1NzY3Qlx1OTUxOVx1NTNGN1x1OTBGRFx1NUMzMVx1NTczMFx1NEUyMlx1NUYwM1x1MzAwMlxyXG4gICAqIEBwYXJhbSBkYXRhIFx1NEUwMFx1NUUyN1x1NTM5Rlx1NjU4N1x1RkYwOFx1NTNFQVx1NTNFRlx1ODBGRFx1NjYyRlx1NjU4N1x1NjcyQ1x1NUUyN1x1RkYwQ1x1NEU4Q1x1OEZEQlx1NTIzNlx1NUUyN1x1NzZGNFx1NjNBNVx1NEUyMlx1RkYwOVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1OEJFNVx1NEU4Qlx1NEVGNlx1NjYyRlx1NTQyNlx1OEJDMVx1NjYwRVx1NEU4Nlx1NzY3Qlx1NUY1NVx1NTNGN1x1NkI2M1x1Nzg2RVx1RkYwOHNlbGZfaWQgXHU0RTBFXHU2NzFGXHU2NzFCXHU0RTAwXHU4MUY0XHVGRjA5XHUyMDE0XHUyMDE0b25SZWFkeSAvIG9uUmVjb25uZWN0IFx1NzY4NFx1ODlFNlx1NTNEMVx1NEY5RFx1NjM2RVx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIGhhbmRsZU1lc3NhZ2UoZGF0YTogdW5rbm93bik6IGJvb2xlYW4ge1xyXG4gICAgaWYgKHR5cGVvZiBkYXRhICE9PSAnc3RyaW5nJykgcmV0dXJuIGZhbHNlXHJcbiAgICBsZXQgcGFyc2VkOiB1bmtub3duXHJcbiAgICB0cnkge1xyXG4gICAgICBwYXJzZWQgPSBKU09OLnBhcnNlKGRhdGEpXHJcbiAgICB9IGNhdGNoIHtcclxuICAgICAgbG9nPy53YXJuKCdPbmVCb3QgXHU2M0E4XHU2NzY1XHU3Njg0XHU0RTBEXHU2NjJGIEpTT05cdUZGMENcdTVERjJcdTRFMjJcdTVGMDMnKVxyXG4gICAgICByZXR1cm4gZmFsc2VcclxuICAgIH1cclxuICAgIGlmIChwYXJzZWQgPT09IG51bGwgfHwgdHlwZW9mIHBhcnNlZCAhPT0gJ29iamVjdCcgfHwgQXJyYXkuaXNBcnJheShwYXJzZWQpKSByZXR1cm4gZmFsc2VcclxuICAgIGNvbnN0IGV2ID0gcGFyc2VkIGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+XHJcbiAgICAvLyBlY2hvIFx1NjYyRiBXUyBcdTUyQThcdTRGNUNcdTU0Q0RcdTVFOTRcdUZGMDhcdTVDMDZcdTY3NjVcdTU3MjggV1MgXHU0RTBBXHU4QzAzXHU1MkE4XHU0RjVDXHU2MjREXHU2NzA5XHVGRjA5XHVGRjBDXHU0RTBEXHU2NjJGXHU0RThCXHU0RUY2XHJcbiAgICBpZiAodHlwZW9mIGV2LmVjaG8gPT09ICdzdHJpbmcnICYmIGV2LmVjaG8gIT09ICcnKSByZXR1cm4gZmFsc2VcclxuICAgIGlmICh0eXBlb2YgZXYucG9zdF90eXBlICE9PSAnc3RyaW5nJykgcmV0dXJuIGZhbHNlXHJcblxyXG4gICAgY29uc3QgZXhwZWN0ZWQgPSAob3B0aW9ucy5leHBlY3RVaW4gPz8gJycpLnRyaW0oKVxyXG4gICAgY29uc3Qgc2VsZiA9IGV2LnNlbGZfaWRcclxuICAgIGlmIChleHBlY3RlZCAhPT0gJycgJiYgc2VsZiAhPT0gdW5kZWZpbmVkICYmIHNlbGYgIT09IG51bGwgJiYgU3RyaW5nKHNlbGYpICE9PSBleHBlY3RlZCkge1xyXG4gICAgICBsb2c/LmVycm9yKGBPbmVCb3QgXHU3NjdCXHU5NTE5XHU1M0Y3XHVGRjFBXHU0RThCXHU0RUY2IHNlbGZfaWQ9JHtTdHJpbmcoc2VsZil9XHVGRjBDXHU2NzFGXHU2NzFCICR7ZXhwZWN0ZWR9XHUzMDAyXHU2NUFEXHU1RjAwXHU4RkRFXHU2M0E1XHU1RTc2XHU0RTIyXHU1RjAzXHU4QkU1XHU0RThCXHU0RUY2YClcclxuICAgICAgLy8gXHU2MzA5XHU2NzAwXHU5NTdGXHU5MDAwXHU5MDdGXHU5MUNEXHU4QkQ1XHVGRjFBXHU0RTNCXHU0RUJBXHU2MzYyXHU1NkRFXHU2QjYzXHU3ODZFXHU3NjdCXHU1RjU1XHU1M0Y3XHU1NDBFXHU4MEZEXHU4MUVBXHU2MTA4XHJcbiAgICAgIGNvbnNlY3V0aXZlRmFpbHMgPSA5OVxyXG4gICAgICB0cnkge1xyXG4gICAgICAgIGN1cnJlbnQ/LmNsb3NlKClcclxuICAgICAgfSBjYXRjaCB7XHJcbiAgICAgICAgLy8gXHU1REYyXHU2NUFEXHU1RjAwXHJcbiAgICAgIH1cclxuICAgICAgcmV0dXJuIGZhbHNlXHJcbiAgICB9XHJcbiAgICBvcHRpb25zLm9uRXZlbnQoZXYgYXMgT25lYm90RXZlbnQpXHJcbiAgICAvLyBcdTc2N0JcdTVGNTVcdTUzRjdcdTY4MzhcdTVCRjlcdTkwMUFcdThGQzdcdTc2ODRcdTUyMjRcdTYzNkVcdUZGMUFcdTZDQTFcdTkxNEQgZXhwZWN0VWluIFx1NjVFMFx1OTcwMFx1NjgzOFx1NUJGOVx1RkYxQlx1OTE0RFx1NEU4Nlx1NUMzMVx1ODk4MVx1NjcwOVx1NEUwMFx1Njc2MSBzZWxmX2lkIFx1NUJGOVx1NUY5N1x1NEUwQVx1NzY4NFx1NEU4Qlx1NEVGNlxyXG4gICAgLy8gXHVGRjA4XHU2Q0ExXHU1RTI2IHNlbGZfaWQgXHU3Njg0XHU0RThCXHU0RUY2XHU3MTY3XHU1RTM4XHU2Mjk1XHU3RUQ5IG9uRXZlbnRcdUZGMENcdTRGNDZcdThCQzFcdTY2MEVcdTRFMERcdTRFODZcdTc2N0JcdTVGNTVcdTUzRjdcdUZGMENcdTVDMzFcdTdFRUFcdTdFRTdcdTdFRURcdTdCNDlcdUZGMDlcclxuICAgIHJldHVybiBleHBlY3RlZCA9PT0gJycgfHwgKHNlbGYgIT09IHVuZGVmaW5lZCAmJiBzZWxmICE9PSBudWxsKVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU4RkRFXHU0RTAwXHU2QjIxXHU1RTc2XHU3QjQ5XHU1MjMwXHU1QjgzXHU1MTczXHU5NUVEXHVGRjA4XHU1RUZBXHU4RkRFXHU1OTMxXHU4RDI1XHU0RTVGXHU1NzI4XHU4RkQ5XHU2NzYxIHByb21pc2UgXHU5MUNDXHU2NTM2XHU1QzNFXHVGRjA5XHUzMDAyXHJcbiAgICogQHBhcmFtIHRhcmdldCBcdThGREVcdTYzQTVcdTc2RUVcdTY4MDdcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdThGREVcdTYzQTVcdTUxNzNcdTk1RURcdTU0MEUgcmVzb2x2ZVx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIGNvbm5lY3RPbmNlKG1ha2U6IFNvY2tldEZhY3RvcnksIHRhcmdldDogR2F0ZXdheVRhcmdldCk6IFByb21pc2U8dm9pZD4ge1xyXG4gICAgcmV0dXJuIG5ldyBQcm9taXNlPHZvaWQ+KChyZXNvbHZlKSA9PiB7XHJcbiAgICAgIGNvbnN0IHVybCA9IHdpdGhUb2tlbih0YXJnZXQud3NVcmwsIHRhcmdldC53c1Rva2VuKVxyXG4gICAgICBsZXQgc29jazogUmF3U29ja2V0XHJcbiAgICAgIHRyeSB7XHJcbiAgICAgICAgc29jayA9IG1ha2UodXJsKVxyXG4gICAgICB9IGNhdGNoIChlcnIpIHtcclxuICAgICAgICBsb2c/Lndhcm4oYE9uZUJvdCBXUyBcdTU3MzBcdTU3NDBcdTRFMERcdTU0MDhcdTZDRDVcdUZGMENcdTY1RTBcdTZDRDVcdThGREVcdTYzQTVcdUZGMUEke2VyciBpbnN0YW5jZW9mIEVycm9yID8gZXJyLm1lc3NhZ2UgOiBTdHJpbmcoZXJyKX1gKVxyXG4gICAgICAgIGNvbnNlY3V0aXZlRmFpbHMgKz0gMVxyXG4gICAgICAgIHJlc29sdmUoKVxyXG4gICAgICAgIHJldHVyblxyXG4gICAgICB9XHJcbiAgICAgIGN1cnJlbnQgPSBzb2NrXHJcbiAgICAgIGxldCBzZXR0bGVkID0gZmFsc2VcclxuICAgICAgbGV0IG9wZW5lZCA9IGZhbHNlXHJcbiAgICAgIC8qKiBcdTY3MkNcdTZCMjFcdThGREVcdTYzQTVcdTY2MkZcdTU0MjZcdTVERjJcdTkwMUFcdThGQzdcdTc2N0JcdTVGNTVcdTUzRjdcdTY4MzhcdTVCRjlcdUZGMDhcdTZDQTFcdTkxNEQgZXhwZWN0VWluIFx1NjVGNlx1NUVGQVx1OEZERVx1NTM3M1x1ODlDNlx1NEUzQVx1OTAxQVx1OEZDN1x1RkYwOVx1MzAwMiAqL1xyXG4gICAgICBsZXQgdmVyaWZpZWQgPSAob3B0aW9ucy5leHBlY3RVaW4gPz8gJycpLnRyaW0oKSA9PT0gJydcclxuXHJcbiAgICAgIC8qKlxyXG4gICAgICAgKiBcdThGREVcdTYzQTVcdTVDMzFcdTdFRUFcdUZGMDhcdTc2N0JcdTVGNTVcdTUzRjdcdTY4MzhcdTVCRjlcdTkwMUFcdThGQzdcdTYyNERcdTdCOTdcdUZGMDlcdUZGMUFcdTk5OTZcdTZCMjFcdTg5RTZcdTUzRDEgb25SZWFkeVx1RkYxQlx1NEU0Qlx1NTQwRVx1NkJDRlx1NkIyMVx1MzAwQ1x1NjM4OVx1N0VCRlx1MjE5Mlx1NTE4RFx1OEZERVx1NEUwQVx1MzAwRFx1ODlFNlx1NTNEMSBvblJlY29ubmVjdFx1MzAwMlxyXG4gICAgICAgKiBcdTY4MzhcdTVCRjlcdTkwMUFcdThGQzdcdTUyNERcdTdFRERcdTRFMERcdTg5RTZcdTUzRDFcdTIwMTRcdTIwMTRcdThGREVcdTc2ODRcdTRFMERcdTY2MkZcdTUyQTlcdTYyNEJcdTgxRUFcdTVERjFcdTc2ODRcdTUzRjdcdTY1RjZcdUZGMENcdTRFMEFcdTVDNDJcdTRFMERcdThCRTVcdTYzNkVcdTZCNjRcdTYyQzlcdTUzODZcdTUzRjJcdUZGMDhcdTg4NENcdTRFM0FcdTg4NjggUy0wMVx1RkYwOVx1MzAwMlxyXG4gICAgICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICAgICAgICovXHJcbiAgICAgIGNvbnN0IG1hcmtSZWFkeSA9ICgpOiB2b2lkID0+IHtcclxuICAgICAgICBjb25zdCBhdCA9IG5vdygpXHJcbiAgICAgICAgaWYgKCFldmVyUmVhZHkpIHtcclxuICAgICAgICAgIGV2ZXJSZWFkeSA9IHRydWVcclxuICAgICAgICAgIGxvZz8uaW5mbyhgT25lQm90IFx1NEU4Qlx1NEVGNlx1OEZERVx1NjNBNVx1NURGMlx1NUVGQVx1N0FDQlx1RkYxQSR7aG9zdE9mKHRhcmdldC53c1VybCl9YClcclxuICAgICAgICAgIG9wdGlvbnMub25SZWFkeT8uKClcclxuICAgICAgICAgIHJldHVyblxyXG4gICAgICAgIH1cclxuICAgICAgICBjb25zdCBmcm9tID0gZGlzY29ubmVjdGVkQXRcclxuICAgICAgICBpZiAoZnJvbSAhPT0gbnVsbCkge1xyXG4gICAgICAgICAgbG9nPy5pbmZvKGBPbmVCb3QgXHU0RThCXHU0RUY2XHU4RkRFXHU2M0E1XHU1REYyXHU2MDYyXHU1OTBEXHVGRjA4XHU2NUFEXHU3RUJGICR7TWF0aC5yb3VuZCgoYXQgLSBmcm9tKSAvIDEwMDApfSBcdTc5RDJcdUZGMDlgKVxyXG4gICAgICAgICAgb3B0aW9ucy5vblJlY29ubmVjdD8uKHsgZnJvbSwgdG86IGF0IH0pXHJcbiAgICAgICAgfVxyXG4gICAgICAgIGRpc2Nvbm5lY3RlZEF0ID0gbnVsbFxyXG4gICAgICB9XHJcblxyXG4gICAgICAvKiogXHU2NTM2XHU1QzNFXHVGRjFBXHU1M0VBIHJlc29sdmUgXHU0RTAwXHU2QjIxXHVGRjBDXHU1MDVDXHU2Mzg5XHU1RUZBXHU4RkRFXHU4RDg1XHU2NUY2XHU1QjlBXHU2NUY2XHU1NjY4XHUzMDAyICovXHJcbiAgICAgIGNvbnN0IGZpbmlzaCA9ICgpOiB2b2lkID0+IHtcclxuICAgICAgICBpZiAoc2V0dGxlZCkgcmV0dXJuXHJcbiAgICAgICAgc2V0dGxlZCA9IHRydWVcclxuICAgICAgICBjbGVhclRpbWVvdXQodGltZXIpXHJcbiAgICAgICAgaWYgKGN1cnJlbnQgPT09IHNvY2spIGN1cnJlbnQgPSBudWxsXHJcbiAgICAgICAgcmVzb2x2ZSgpXHJcbiAgICAgIH1cclxuXHJcbiAgICAgIC8vIFx1NUVGQVx1OEZERVx1OEQ4NVx1NjVGNlx1RkYxQVx1NjNFMVx1NjI0Qlx1NEUwRFx1NUI4Q1x1NUMzMVx1NjVBRFx1NjM4OVx1RkYwQ1x1NEVBNFx1N0VEOSBjbG9zZSBcdTY1MzZcdTVDM0VcdUZGMDhcdTk2MzJcdTZCNjJcdTUzNEFcdThGREVcdTYzQTVcdTYyOEFcdTVGQUFcdTczQUZcdTYzMDJcdTZCN0JcdUZGMDlcclxuICAgICAgY29uc3QgdGltZXIgPSBzZXRUaW1lb3V0KCgpID0+IHtcclxuICAgICAgICBsb2c/Lndhcm4oYE9uZUJvdCBXUyBcdTVFRkFcdThGREVcdThEODVcdTY1RjZcdUZGMDgke2Nvbm5lY3RUaW1lb3V0TXN9bXNcdUZGMDlcdUZGMENcdTY3MkNcdThGNkVcdTY1M0VcdTVGMDNgKVxyXG4gICAgICAgIHRyeSB7XHJcbiAgICAgICAgICBzb2NrLmNsb3NlKClcclxuICAgICAgICB9IGNhdGNoIHtcclxuICAgICAgICAgIC8vIFx1NURGMlx1N0VDRlx1NkI3Qlx1NEU4NlxyXG4gICAgICAgIH1cclxuICAgICAgfSwgY29ubmVjdFRpbWVvdXRNcylcclxuICAgICAgdGltZXIudW5yZWY/LigpXHJcblxyXG4gICAgICBzb2NrLmFkZEV2ZW50TGlzdGVuZXIoJ29wZW4nLCAoKSA9PiB7XHJcbiAgICAgICAgY2xlYXJUaW1lb3V0KHRpbWVyKVxyXG4gICAgICAgIG9wZW5lZCA9IHRydWVcclxuICAgICAgICBjb25uZWN0ZWQgPSB0cnVlXHJcbiAgICAgICAgY29uc2VjdXRpdmVGYWlscyA9IDBcclxuICAgICAgICAvLyBcdTZDQTFcdTkxNEQgZXhwZWN0VWluIFx1NjVGNlx1NjVFMFx1NEVDRVx1NjgzOFx1NUJGOVx1RkYwQ1x1NUVGQVx1OEZERVx1NTM3M1x1ODlDNlx1NEUzQVx1NUMzMVx1N0VFQVx1RkYxQlx1OTE0RFx1NEU4Nlx1NUMzMVx1N0I0OVx1N0IyQ1x1NEUwMFx1Njc2MSBzZWxmX2lkIFx1NUJGOVx1NUY5N1x1NEUwQVx1NzY4NFx1NEU4Qlx1NEVGNlxyXG4gICAgICAgIGlmICh2ZXJpZmllZCkgbWFya1JlYWR5KClcclxuICAgICAgfSlcclxuXHJcbiAgICAgIHNvY2suYWRkRXZlbnRMaXN0ZW5lcignbWVzc2FnZScsIChldmVudCkgPT4ge1xyXG4gICAgICAgIGlmICghb3BlbmVkKSByZXR1cm5cclxuICAgICAgICAvLyBcdTc2N0JcdTVGNTVcdTUzRjdcdTY4MzhcdTVCRjlcdTkwMUFcdThGQzdcdTc2ODRcdTdCMkNcdTRFMDBcdTY3NjFcdTRFOEJcdTRFRjZcdTYyNERcdTg5RTZcdTUzRDFcdTVDMzFcdTdFRUFcdUZGMUJcdTc2N0JcdTk1MTlcdTUzRjdcdUZGMDhcdTY4MzhcdTVCRjlcdTRFMERcdTkwMUFcdThGQzdcdUZGMDlcdTU3MjggaGFuZGxlTWVzc2FnZSBcdTkxQ0NcdTY1QURcdTVGMDBcclxuICAgICAgICBpZiAoaGFuZGxlTWVzc2FnZShldmVudC5kYXRhKSAmJiAhdmVyaWZpZWQpIHtcclxuICAgICAgICAgIHZlcmlmaWVkID0gdHJ1ZVxyXG4gICAgICAgICAgbWFya1JlYWR5KClcclxuICAgICAgICB9XHJcbiAgICAgIH0pXHJcblxyXG4gICAgICBzb2NrLmFkZEV2ZW50TGlzdGVuZXIoJ2Vycm9yJywgKCkgPT4ge1xyXG4gICAgICAgIGlmIChvcGVuZWQpIHJldHVyblxyXG4gICAgICAgIGxvZz8ud2FybihgT25lQm90IFdTIFx1OEZERVx1NEUwRFx1NEUwQVx1RkYxQSR7aG9zdE9mKHRhcmdldC53c1VybCl9XHVGRjA4XHU0RTBCXHU0RTAwXHU4RjZFXHU4MUVBXHU1MkE4XHU5MUNEXHU4QkQ1XHVGRjA5YClcclxuICAgICAgICAvLyBcdTYzRTFcdTYyNEJcdTg4QUJcdTYyRDJcdUZGMDh0b2tlbiBcdTRFMERcdTVCRjlcdUZGMDlcdTY1RjZcdTY3MDlcdTc2ODRcdTVCOUVcdTczQjBcdTUzRUFcdTUzRDEgZXJyb3IgXHU0RTBEXHU1M0QxIGNsb3NlXHVGRjFBXHJcbiAgICAgICAgLy8gXHU0RTNCXHU1MkE4XHU2NTM2XHU1QzNFXHVGRjBDXHU4QkE5XHU0RTNCXHU1RkFBXHU3M0FGXHU3MTY3XHU1RTM4XHU5MDAwXHU5MDdGXHU5MUNEXHU4QkQ1XHVGRjBDXHU1MjJCXHU1NzI4XHU4RkQ5XHU2NzYxXHU2QjdCXHU4RkRFXHU2M0E1XHU0RTBBXHU1RTcyXHU3QjQ5XHJcbiAgICAgICAgdHJ5IHtcclxuICAgICAgICAgIHNvY2suY2xvc2UoKVxyXG4gICAgICAgIH0gY2F0Y2gge1xyXG4gICAgICAgICAgLy8gXHU1REYyXHU3RUNGXHU2QjdCXHU0RTg2XHJcbiAgICAgICAgfVxyXG4gICAgICAgIGZpbmlzaCgpXHJcbiAgICAgIH0pXHJcblxyXG4gICAgICBzb2NrLmFkZEV2ZW50TGlzdGVuZXIoJ2Nsb3NlJywgKCkgPT4ge1xyXG4gICAgICAgIGlmIChvcGVuZWQpIHtcclxuICAgICAgICAgIG9wZW5lZCA9IGZhbHNlXHJcbiAgICAgICAgICBjb25uZWN0ZWQgPSBmYWxzZVxyXG4gICAgICAgICAgZGlzY29ubmVjdGVkQXQgPSBub3coKVxyXG4gICAgICAgIH0gZWxzZSB7XHJcbiAgICAgICAgICBjb25zZWN1dGl2ZUZhaWxzICs9IDFcclxuICAgICAgICB9XHJcbiAgICAgICAgZmluaXNoKClcclxuICAgICAgfSlcclxuXHJcbiAgICAgIC8vIFx1NTA1Q1x1NjczQVx1NTE1Q1x1NUU5NVx1RkYxQVx1NjdEMFx1NEU5Qlx1NTkzMVx1OEQyNVx1OERFRlx1NUY4NFx1RkYwOFx1NjNFMVx1NjI0Qlx1ODhBQlx1NjJEMlx1NTQwRVx1OEZERVx1NjNBNVx1ODhBQlx1NjM5MFx1NjVBRFx1RkYwOVx1NEUwRFx1NEZERFx1OEJDMVx1ODlFNlx1NTNEMSBjbG9zZVx1RkYwQ1xyXG4gICAgICAvLyBcdTdCNDlcdTVCODNcdTVDMzFcdTdCNDlcdTYyMTBcdTRFODZcdTYzMDJcdTZCN0JcdTIwMTRcdTIwMTRzdG9wIFx1NjVGNlx1NEUzQlx1NTJBOFx1NjUzNlx1NUMzRVx1RkYwQ1x1OEJBOVx1NEUzQlx1NUZBQVx1NzNBRlx1ODBGRFx1OTAwMFx1NTFGQVxyXG4gICAgICB2b2lkIHN0b3BTaWduYWwudGhlbigoKSA9PiB7XHJcbiAgICAgICAgdHJ5IHtcclxuICAgICAgICAgIHNvY2suY2xvc2UoKVxyXG4gICAgICAgIH0gY2F0Y2gge1xyXG4gICAgICAgICAgLy8gXHU1REYyXHU2NUFEXHU1RjAwXHJcbiAgICAgICAgfVxyXG4gICAgICAgIGZpbmlzaCgpXHJcbiAgICAgIH0pXHJcbiAgICB9KVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU0RTNCXHU1RkFBXHU3M0FGXHVGRjFBXHU4QkZCXHU1NzMwXHU1NzQwIFx1MjE5MiBcdThGREUgXHUyMTkyIFx1N0I0OVx1NUI4M1x1NjVBRCBcdTIxOTIgXHU5MDAwXHU5MDdGIFx1MjE5MiBcdTUxOERcdTY3NjVcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICAgKi9cclxuICBhc3luYyBmdW5jdGlvbiBsb29wKG1ha2U6IFNvY2tldEZhY3RvcnkpOiBQcm9taXNlPHZvaWQ+IHtcclxuICAgIHdoaWxlICghc3RvcHBlZCkge1xyXG4gICAgICBjb25zdCB0YXJnZXQgPSBvcHRpb25zLmVuZHBvaW50KClcclxuICAgICAgaWYgKCF0YXJnZXQud3NVcmwpIHtcclxuICAgICAgICBpZiAoIXdhcm5lZE5vVXJsKSB7XHJcbiAgICAgICAgICB3YXJuZWROb1VybCA9IHRydWVcclxuICAgICAgICAgIGxvZz8ud2FybignU25vd0x1bWEgXHU5MTREXHU3RjZFXHU5MUNDXHU2Q0ExXHU4QkZCXHU1MjMwIE9uZUJvdCBXUyBcdTU3MzBcdTU3NDBcdUZGMUFcdTY2ODJcdTY1RjZcdTY1MzZcdTRFMERcdTUyMzBcdTVCOUVcdTY1RjZcdTRFOEJcdTRFRjZcdUZGMENcdTkxNERcdTdGNkVcdTY1MzlcdTU5N0RcdTU0MEVcdTRGMUFcdTgxRUFcdTUyQThcdTYzQTVcdTRFMEEnKVxyXG4gICAgICAgIH1cclxuICAgICAgICBhd2FpdCB3YWl0T3JTdG9wKHByb2JlTXMpXHJcbiAgICAgICAgY29udGludWVcclxuICAgICAgfVxyXG4gICAgICB3YXJuZWROb1VybCA9IGZhbHNlXHJcbiAgICAgIGF0dGVtcHRzICs9IDFcclxuICAgICAgYXdhaXQgY29ubmVjdE9uY2UobWFrZSwgdGFyZ2V0KVxyXG4gICAgICBpZiAoc3RvcHBlZCkgYnJlYWtcclxuICAgICAgY29uc3QgYmFja29mZiA9IE1hdGgubWluKHJldHJ5TWF4TXMsIHJldHJ5QmFzZU1zICogMiAqKiBNYXRoLm1pbihjb25zZWN1dGl2ZUZhaWxzLCAzMCkpXHJcbiAgICAgIGF3YWl0IHdhaXRPclN0b3AoYmFja29mZilcclxuICAgIH1cclxuICB9XHJcblxyXG4gIHJldHVybiB7XHJcbiAgICBzdGFydCgpOiB2b2lkIHtcclxuICAgICAgaWYgKHN0YXJ0ZWQpIHJldHVyblxyXG4gICAgICBzdGFydGVkID0gdHJ1ZVxyXG4gICAgICBpZiAoZmFjdG9yeSA9PT0gbnVsbCkge1xyXG4gICAgICAgIGxvZz8uZXJyb3IoJ1x1NUY1M1x1NTI0RCBOb2RlIFx1NkNBMVx1NjcwOSBXZWJTb2NrZXQgXHU1MTY4XHU1QzQwXHU1QkY5XHU4QzYxXHVGRjBDT25lQm90IFx1NEU4Qlx1NEVGNlx1NjNBNVx1NTE2NVx1NEUwRFx1NTNFRlx1NzUyOFx1RkYwOFx1OTcwMFx1ODk4MSBOb2RlIFx1MjI2NSAyMlx1RkYwOScpXHJcbiAgICAgICAgcmV0dXJuXHJcbiAgICAgIH1cclxuICAgICAgbG9vcERvbmUgPSBsb29wKGZhY3RvcnkpXHJcbiAgICB9LFxyXG5cclxuICAgIGFzeW5jIHN0b3AoKTogUHJvbWlzZTx2b2lkPiB7XHJcbiAgICAgIHN0b3BwZWQgPSB0cnVlXHJcbiAgICAgIHJlbGVhc2UoKVxyXG4gICAgICB0cnkge1xyXG4gICAgICAgIGN1cnJlbnQ/LmNsb3NlKClcclxuICAgICAgfSBjYXRjaCB7XHJcbiAgICAgICAgLy8gXHU1REYyXHU2NUFEXHU1RjAwXHJcbiAgICAgIH1cclxuICAgICAgYXdhaXQgbG9vcERvbmVcclxuICAgIH0sXHJcblxyXG4gICAgc3RhdGUoKTogeyBjb25uZWN0ZWQ6IGJvb2xlYW47IGF0dGVtcHRzOiBudW1iZXIgfSB7XHJcbiAgICAgIHJldHVybiB7IGNvbm5lY3RlZCwgYXR0ZW1wdHMgfVxyXG4gICAgfSxcclxuICB9XHJcbn1cclxuIiwgIi8vIEx1bWEgXHUwMEI3IFx1NEYxQVx1OEJERFx1OEJGQlx1NTE5OVx1Njc0M1x1OTY1MFx1RkYwOFx1NjcyQ1x1NUM0Mlx1NEUwRFx1NEY5RFx1OEQ1Nlx1NEVGQlx1NEY1NSBEU0ggLyBPbmVCb3QgXHU0RUUzXHU3ODAxXHVGRjA5XHJcbi8vXHJcbi8vIFx1OEJCRVx1OEJBMVx1ODlDMVx1MzAwQVFRIFx1NkQ4OFx1NjA2Rlx1NjNBNVx1NjUzNlx1NEUwRVx1NUI1OFx1NTBBOFx1NjczQVx1NTIzNlx1MzAwQlx1MDBBN1x1NEU4Q1x1RkYxQVx1NkJDRlx1NEUyQVx1NEYxQVx1OEJERFx1NEUyNFx1NEUyQVx1NzJFQ1x1N0FDQlx1NUYwMFx1NTE3M1x1RkYwQ1xyXG4vLyAgIFx1OEJGQlx1Njc0M1x1OTY1MCA9IFx1NTE0MVx1OEJCOFx1NjNBNVx1NjUzNlx1MzAwMVx1NUI1OFx1NTBBOFx1MzAwMVx1NkQ4OFx1OEQzOVx1OEJFNVx1NEYxQVx1OEJERFx1NzY4NFx1NkQ4OFx1NjA2Rlx1RkYwOFx1NEU4Qlx1NEVGNlx1NTE2NVx1NTNFM1x1N0IyQ1x1NEUwMFx1OTA1M1x1OTVGOFx1RkYwQ1x1N0JBMVx1NTIzMFx1ODQzRFx1NzZEOFx1RkYwOVx1RkYxQlxyXG4vLyAgIFx1NTE5OVx1Njc0M1x1OTY1MCA9IFx1NTE0MVx1OEJCOFx1NTQxMVx1OEJFNVx1NEYxQVx1OEJERFx1NTNEMVx1OTAwMVx1NEVGQlx1NEY1NVx1NTE4NVx1NUJCOVx1RkYwOFx1NjI5NVx1OTAxMlx1NUM0Mlx1NTUyRlx1NEUwMFx1NTFGQVx1NTNFM1x1NjhDMFx1NjdFNVx1RkYwOVx1MzAwMlxyXG4vL1xyXG4vLyBcdTRFMDlcdTY3NjFcdTc4NkNcdTg5QzRcdTUyMTlcdUZGMUFcclxuLy8gICAxLiBcdTRFM0JcdTRFQkFcdTc5QzFcdTgwNEFcdTYwNTJcdTRFM0FcdThCRkIgKyBcdTUxOTlcdUZGMENcdTc1MzFcdTRFRTNcdTc4MDFcdTc3RURcdThERUZcdTRGRERcdThCQzFcdUZGMENcdTRFMERcdTUxOTlcdThGREIgYWNjZXNzLmpzb25cdUZGMDhcdTk2OTBcdTc5QzFcdTk3NjJcdTY3MDBcdTVDMEZcdUZGMDlcdUZGMUJcclxuLy8gICAyLiBcdTY3NDNcdTk2NTBcdTRFMDBcdTVGOEJcdTY3RTVcdTUxODVcdTVCNThcdTcwRURcdTg4NjhcdUZGMENcdTZCQ0ZcdTZCMjFcdTczQjBcdTY3RTVcdTVGNTNcdTRFMEJcdTUwM0NcdUZGMENcdTRFMERcdTdGMTNcdTVCNThcdTUyMjRcdTVCOUFcdTdFRDNcdTY3OUNcdUZGMDhcdTY0QTRcdTk1MDBcdTdBQ0JcdTUzNzNcdTc1MUZcdTY1NDhcdUZGMDlcdUZGMUJcclxuLy8gICAzLiBcdTUzRUFcdTY3MDkgZmFsc2UgXHUyMTkyIHRydWUgLyB0cnVlIFx1MjE5MiBmYWxzZSBcdTYyNERcdTdCOTdcdTUzRDhcdTY2RjRcdUZGMENcdTkxQ0RcdTU5MERcdTYzODhcdTRFODhcdTRFMERcdTkxQ0RcdTUxOTlcdTY1ODdcdTRFRjZcdTMwMDJcclxuXHJcbmltcG9ydCB7IGV4aXN0c1N5bmMgfSBmcm9tICdub2RlOmZzJ1xyXG5pbXBvcnQgeyBqb2luIH0gZnJvbSAnbm9kZTpwYXRoJ1xyXG5cclxuaW1wb3J0IHR5cGUgeyBMb2dTaW5rIH0gZnJvbSAnLi4vY29yZS9sb2dnZXIuanMnXHJcbmltcG9ydCB7IGRhdGFEaXIgYXMgbHVtYURhdGFEaXIsIHJlYWRKc29uLCB3cml0ZUpzb24gfSBmcm9tICcuLi9jb3JlL3N0b3JlLmpzJ1xyXG5cclxuLyoqIFx1NEUwMFx1NEUyQVx1NEYxQVx1OEJERFx1NzY4NFx1Njc0M1x1OTY1MFx1OEJCMFx1NUY1NVx1RkYwOGFjY2Vzcy5qc29uIFx1NzY4NFx1NEUwMFx1NjgzQ1x1RkYwOVx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIENoYXRQZXJtcyB7XHJcbiAgLyoqIFx1OEJGQlx1Njc0M1x1OTY1MFx1RkYxQVx1NTE0MVx1OEJCOFx1NjNBNVx1NjUzNlx1MzAwMVx1NUI1OFx1NTBBOFx1MzAwMVx1NkQ4OFx1OEQzOVx1OEJFNVx1NEYxQVx1OEJERFx1NzY4NFx1NkQ4OFx1NjA2Rlx1MzAwMiAqL1xyXG4gIHJlYWQ6IGJvb2xlYW5cclxuICAvKiogXHU1MTk5XHU2NzQzXHU5NjUwXHVGRjFBXHU1MTQxXHU4QkI4XHU1NDExXHU4QkU1XHU0RjFBXHU4QkREXHU1M0QxXHU5MDAxXHU0RUZCXHU0RjU1XHU1MTg1XHU1QkI5XHUzMDAyICovXHJcbiAgd3JpdGU6IGJvb2xlYW5cclxuICAvKiogXHU4QkZCXHU2NzQzXHU5NjUwXHU2Mzg4XHU0RTg4XHU2NUY2XHU1MjNCXHVGRjA4bXNcdUZGMDlcdUZGMENcdTUzODZcdTUzRjJcdTU2REVcdTg4NjVcdTc2ODRcdThENzdcdTcwQjlcdTUyMjRcdTVCOUFcdTc1MjhcdUZGMUJcdTRFQ0VcdTY3MkFcdTYzODhcdTRFODhcdTRFM0EgbnVsbFx1MzAwMiAqL1xyXG4gIHJlYWRHcmFudGVkQXQ6IG51bWJlciB8IG51bGxcclxuICAvKiogXHU1MTk5XHU2NzQzXHU5NjUwXHU2Mzg4XHU0RTg4XHU2NUY2XHU1MjNCXHVGRjA4bXNcdUZGMDlcdTMwMDIgKi9cclxuICB3cml0ZUdyYW50ZWRBdDogbnVtYmVyIHwgbnVsbFxyXG4gIC8qKiBcdThCRkJcdTY3NDNcdTk2NTBcdTY0QTRcdTk1MDBcdTY1RjZcdTUyM0JcdUZGMDhtc1x1RkYwOVx1RkYwQ1x1NzUyOFx1Njc2NVx1ODlFM1x1OTFDQVx1MzAwQ1x1OEZEOVx1NkJCNVx1NjVGNlx1OTVGNFx1NEUzQVx1NEVDMFx1NEU0OFx1NkNBMVx1NjcwOVx1OEJFNVx1NEYxQVx1OEJERFx1NzY4NFx1NkQ4OFx1NjA2Rlx1MzAwRFx1MzAwMiAqL1xyXG4gIHJldm9rZWRSZWFkQXQ6IG51bWJlciB8IG51bGxcclxuICAvKiogXHU1MTk5XHU2NzQzXHU5NjUwXHU2NEE0XHU5NTAwXHU2NUY2XHU1MjNCXHVGRjA4bXNcdUZGMDlcdTMwMDIgKi9cclxuICByZXZva2VkV3JpdGVBdDogbnVtYmVyIHwgbnVsbFxyXG59XHJcblxyXG4vKiogXHU2NzQzXHU5NjUwXHU1MUZBXHU1M0UzXHVGRjFBXHU0RThCXHU0RUY2XHU1MTY1XHU1M0UzXHU0RTBFXHU2Mjk1XHU5MDEyXHU1QzQyXHU1M0VBXHU3NTI4XHU4RkQ5XHU1MUUwXHU0RTJBXHU2NUI5XHU2Q0Q1XHVGRjBDXHU0RTBEXHU3OEIwXHU1QjU4XHU1MEE4XHU3RUM2XHU4MjgyXHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgQWNjZXNzU3RvcmUge1xyXG4gIC8qKiBcdThCRTVcdTRGMUFcdThCRERcdTczQjBcdTU3MjhcdTgwRkRcdTRFMERcdTgwRkRcdThCRkJcdUZGMDhcdTRFM0JcdTRFQkFcdTc5QzFcdTgwNEFcdTYwNTJcdTRFM0EgdHJ1ZVx1RkYwOVx1MzAwMiAqL1xyXG4gIGNhblJlYWQoY2hhdElkOiBzdHJpbmcpOiBib29sZWFuXHJcbiAgLyoqIFx1OEJFNVx1NEYxQVx1OEJERFx1NzNCMFx1NTcyOFx1ODBGRFx1NEUwRFx1ODBGRFx1NTE5OVx1RkYwOFx1NEUzQlx1NEVCQVx1NzlDMVx1ODA0QVx1NjA1Mlx1NEUzQSB0cnVlXHVGRjA5XHUzMDAyICovXHJcbiAgY2FuV3JpdGUoY2hhdElkOiBzdHJpbmcpOiBib29sZWFuXHJcbiAgLyoqIFx1NjM4OFx1NEU4OFx1OEJGQlx1Njc0M1x1OTY1MFx1RkYxQlx1OEZENFx1NTZERVx1NjYyRlx1NTQyNlx1NzcxRlx1NzY4NFx1NTNEMVx1NzUxRlx1NEU4NiBmYWxzZSBcdTIxOTIgdHJ1ZVx1RkYwOFx1NTZERVx1ODg2NVx1OTYxRlx1NTIxN1x1OTc2MFx1NUI4M1x1ODlFNlx1NTNEMVx1RkYwOVx1MzAwMiAqL1xyXG4gIGdyYW50UmVhZChjaGF0SWQ6IHN0cmluZyk6IHsgY2hhbmdlZDogYm9vbGVhbiB9XHJcbiAgLyoqIFx1NjRBNFx1OTUwMFx1OEJGQlx1Njc0M1x1OTY1MFx1RkYwOFx1NURGMlx1NUI1OFx1NjU3MFx1NjM2RVx1NEZERFx1NzU1OVx1RkYwQ1x1NTNFQVx1NjYyRlx1NTA1Q1x1NkI2Mlx1NjNBNVx1NjUzNlx1NEUwRVx1NkQ4OFx1OEQzOVx1RkYwOVx1MzAwMiAqL1xyXG4gIHJldm9rZVJlYWQoY2hhdElkOiBzdHJpbmcpOiB7IGNoYW5nZWQ6IGJvb2xlYW4gfVxyXG4gIC8qKiBcdTYzODhcdTRFODhcdTUxOTlcdTY3NDNcdTk2NTBcdTMwMDIgKi9cclxuICBncmFudFdyaXRlKGNoYXRJZDogc3RyaW5nKTogeyBjaGFuZ2VkOiBib29sZWFuIH1cclxuICAvKiogXHU2NEE0XHU5NTAwXHU1MTk5XHU2NzQzXHU5NjUwXHVGRjA4XHU3QUNCXHU1MzczXHU3NTFGXHU2NTQ4XHVGRjBDXHU2Mjk1XHU5MDEyXHU1QzQyXHU0RTBCXHU2QjIxXHU2OEMwXHU2N0U1XHU1QzMxXHU2MkQyXHVGRjA5XHUzMDAyICovXHJcbiAgcmV2b2tlV3JpdGUoY2hhdElkOiBzdHJpbmcpOiB7IGNoYW5nZWQ6IGJvb2xlYW4gfVxyXG4gIC8qKiBcdTUyMTdcdTUxRkFcdTYyNDBcdTY3MDlcdTg0M0RcdThGQzdcdTc2RDhcdTc2ODRcdTRGMUFcdThCRERcdTY3NDNcdTk2NTBcdUZGMDhcdTRFMERcdTU0MkJcdTRFM0JcdTRFQkFcdTc5QzFcdTgwNEFcdUZGMDlcdUZGMENcdTYzMDkgY2hhdElkIFx1NjM5Mlx1NUU4Rlx1MzAwMiAqL1xyXG4gIGxpc3QoKTogQXJyYXk8eyBjaGF0SWQ6IHN0cmluZyB9ICYgQ2hhdFBlcm1zPlxyXG4gIC8qKiBcdTRFM0JcdTRFQkFcdTc5QzFcdTgwNEFcdTc2ODRcdTRGMUFcdThCREQgaWRcdUZGMDhcdTVGNjJcdTU5ODIgcHJpdmF0ZToxMDAwMVx1RkYwOVx1RkYxQlx1NkNBMVx1OTE0RFx1NEUzQlx1NEVCQVx1NTNGN1x1NjVGNlx1NEUzQVx1N0E3QVx1NEUzMlx1MzAwMiAqL1xyXG4gIG93bmVyQ2hhdElkKCk6IHN0cmluZ1xyXG59XHJcblxyXG4vKiogXHU1MjFCXHU1RUZBXHU2NzQzXHU5NjUwXHU4ODY4XHU2MjQwXHU5NzAwXHU3Njg0XHU0RjlEXHU4RDU2XHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgQWNjZXNzT3B0aW9ucyB7XHJcbiAgLyoqIFx1NjU3MFx1NjM2RVx1NzZFRVx1NUY1NVx1RkYxQlx1NEUwRFx1NEYyMFx1NTIxOVx1NzUyOCBzdG9yZS50cyBcdTc2ODQgZGF0YURpcigpXHVGRjA4XHU1M0Q3IExVTUFfREFUQV9ESVIgXHU1RjcxXHU1NENEXHVGRjA5XHUzMDAyICovXHJcbiAgZGF0YURpcj86IHN0cmluZ1xyXG4gIC8qKiBcdTRFM0JcdTRFQkEgUVEgXHU1M0Y3XHVGRjA4XHU2NzY1XHU4MUVBXHU5MTREXHU3RjZFXHVGRjA5XHVGRjFCXHU0RTNBXHU3QTdBXHU2NUY2XHU0RTBEXHU1MDVBXHUzMDBDXHU0RTNCXHU0RUJBXHU3OUMxXHU4MDRBXHU2MDUyXHU4QkZCXHU1MTk5XHUzMDBEXHU3N0VEXHU4REVGXHUzMDAyXHJcbiAgICogIFx1NEYyMFx1NTFGRFx1NjU3MFx1NjVGNlx1NkJDRlx1NkIyMVx1NzNCMFx1NTNENlx1RkYwOFx1OTc2Mlx1Njc3Rlx1NjUzOVx1NTNGN1x1NTQwRVx1N0FDQlx1NTM3M1x1NzUxRlx1NjU0OFx1RkYwQ1x1NEUwRSBQb2xpY3kgXHU3MEVEXHU3NTFGXHU2NTQ4XHU1M0UzXHU1Rjg0XHU0RTAwXHU4MUY0XHVGRjA5XHUzMDAyICovXHJcbiAgb3duZXJVaW46IHN0cmluZyB8ICgoKSA9PiBzdHJpbmcpXHJcbiAgLyoqIFx1NTNENlx1NUY1M1x1NTI0RFx1NjVGNlx1NTIzQlx1RkYwQ1x1OUVEOFx1OEJBNCBEYXRlLm5vd1x1RkYxQlx1NkQ0Qlx1OEJENVx1NkNFOFx1NTE2NVx1NTA0N1x1NjVGNlx1OTQ5Rlx1MzAwMiAqL1xyXG4gIG5vdz86ICgpID0+IG51bWJlclxyXG4gIC8qKiBcdTY1RTVcdTVGRDdcdTUxRkFcdTUzRTNcdUZGMUJhY2Nlc3MuanNvbiBcdTU3NEZcdTYzODlcdTY1RjZcdTU3MjhcdThGRDlcdTkxQ0NcdTU0NEFcdThCNjZcdTMwMDIgKi9cclxuICBsb2c/OiBMb2dTaW5rXHJcbn1cclxuXHJcbi8qKiBcdTY1ODdcdTRFRjZcdTU0MERcdUZGMUFcdTY3NDNcdTk2NTBcdTg0M0RcdTU3MjhcdTY1NzBcdTYzNkVcdTc2RUVcdTVGNTVcdTRFMEJcdTc2ODQgYWNjZXNzLmpzb25cdTMwMDIgKi9cclxuY29uc3QgQUNDRVNTX0ZJTEUgPSAnYWNjZXNzLmpzb24nXHJcblxyXG4vKiogXHU2NTg3XHU0RUY2XHU1MTg1XHU1QkI5XHU1RjYyXHU3MkI2XHVGRjFBXHU1M0VBXHU2NzA5IGNoYXRzIFx1NEUwMFx1NUM0Mlx1RkYwQ2lkIFx1NUY2Mlx1NTk4MiAnZ3JvdXA6MTIzJyAvICdwcml2YXRlOjc4OSdcdTMwMDIgKi9cclxuaW50ZXJmYWNlIEFjY2Vzc0ZpbGUge1xyXG4gIGNoYXRzOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPlxyXG59XHJcblxyXG4vKipcclxuICogXHU5MDIwXHU0RTAwXHU0RUZEXHU3QTdBXHU2NzQzXHU5NjUwXHVGRjFBXHU4QkZCXHU1MTk5XHU5MEZEXHU1MTczXHUzMDAxXHU1NkRCXHU0RTJBXHU2NUY2XHU1MjNCXHU5MEZEXHU3QTdBXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NjVCMFx1NzY4NFx1Njc0M1x1OTY1MFx1NUJGOVx1OEM2MVx1RkYwOFx1NkJDRlx1NkIyMVx1OEMwM1x1NzUyOFx1OTBGRFx1NjYyRlx1NjVCMFx1NUI5RVx1NEY4Qlx1RkYwQ1x1OTA3Rlx1NTE0RFx1NTE3MVx1NEVBQlx1NUYxNVx1NzUyOFx1RkYwOVx1MzAwMlxyXG4gKi9cclxuZnVuY3Rpb24gZW1wdHlQZXJtcygpOiBDaGF0UGVybXMge1xyXG4gIHJldHVybiB7XHJcbiAgICByZWFkOiBmYWxzZSxcclxuICAgIHdyaXRlOiBmYWxzZSxcclxuICAgIHJlYWRHcmFudGVkQXQ6IG51bGwsXHJcbiAgICB3cml0ZUdyYW50ZWRBdDogbnVsbCxcclxuICAgIHJldm9rZWRSZWFkQXQ6IG51bGwsXHJcbiAgICByZXZva2VkV3JpdGVBdDogbnVsbCxcclxuICB9XHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTYyOEFcdTY3MkFcdTc3RTVcdTUwM0NcdTY1MzZcdTdBODRcdTYyMTBcdTZCRUJcdTc5RDJcdTY1RjZcdTk1RjRcdTYyMzNcdUZGMDhcdTUzRUFcdThCQTRcdTY3MDlcdTk2NTBcdTY1NzBcdTVCNTdcdUZGMENcdTUxNzZcdTRGNTlcdTVGNTMgbnVsbFx1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gdmFsdWUgXHU2NTg3XHU0RUY2XHU5MUNDXHU4QkZCXHU1MjMwXHU3Njg0XHU1MzlGXHU1OUNCXHU1MDNDXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NTNFRlx1NzUyOFx1NzY4NFx1NjVGNlx1OTVGNFx1NjIzM1x1NjIxNiBudWxsXHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiBhc1RpbWUodmFsdWU6IHVua25vd24pOiBudW1iZXIgfCBudWxsIHtcclxuICByZXR1cm4gdHlwZW9mIHZhbHVlID09PSAnbnVtYmVyJyAmJiBOdW1iZXIuaXNGaW5pdGUodmFsdWUpID8gdmFsdWUgOiBudWxsXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTYyOEFcdTY1ODdcdTRFRjZcdTkxQ0NcdTc2ODRcdTRFMDBcdTY4M0NcdTY1MzZcdTdBODRcdTYyMTAgQ2hhdFBlcm1zXHVGRjBDXHU1QjU3XHU2QkI1XHU3QzdCXHU1NzhCXHU0RTBEXHU1QkY5XHU0RTAwXHU1RjhCXHU2MzA5XHU5RUQ4XHU4QkE0XHU1MDNDXHUzMDAyXHJcbiAqIEBwYXJhbSByYXcgYWNjZXNzLmpzb24gXHU5MUNDXHU1MzU1XHU0RTJBXHU0RjFBXHU4QkREXHU3Njg0XHU1MzlGXHU1OUNCXHU1MDNDXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NjUzNlx1N0E4NFx1NTQwRVx1NzY4NFx1Njc0M1x1OTY1MFx1MzAwMlxyXG4gKi9cclxuZnVuY3Rpb24gbm9ybWFsaXplUGVybXMocmF3OiB1bmtub3duKTogQ2hhdFBlcm1zIHtcclxuICBjb25zdCBzcmMgPSAocmF3ICYmIHR5cGVvZiByYXcgPT09ICdvYmplY3QnID8gcmF3IDoge30pIGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+XHJcbiAgcmV0dXJuIHtcclxuICAgIHJlYWQ6IHNyYy5yZWFkID09PSB0cnVlLFxyXG4gICAgd3JpdGU6IHNyYy53cml0ZSA9PT0gdHJ1ZSxcclxuICAgIHJlYWRHcmFudGVkQXQ6IGFzVGltZShzcmMucmVhZEdyYW50ZWRBdCksXHJcbiAgICB3cml0ZUdyYW50ZWRBdDogYXNUaW1lKHNyYy53cml0ZUdyYW50ZWRBdCksXHJcbiAgICByZXZva2VkUmVhZEF0OiBhc1RpbWUoc3JjLnJldm9rZWRSZWFkQXQpLFxyXG4gICAgcmV2b2tlZFdyaXRlQXQ6IGFzVGltZShzcmMucmV2b2tlZFdyaXRlQXQpLFxyXG4gIH1cclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NTIxQlx1NUVGQVx1Njc0M1x1OTY1MFx1ODg2OFx1RkYxQVx1NTQyRlx1NTJBOFx1NjVGNlx1OEY3RFx1NTE2NSBhY2Nlc3MuanNvbiBcdTVFRkFcdTUxODVcdTVCNThcdTcwRURcdTg4NjhcdUZGMENcdTRFNEJcdTU0MEVcdTZCQ0ZcdTZCMjFcdTUzRDhcdTY2RjRcdTUyMzdcdTcwRURcdTg4NjggKyBcdTUzOUZcdTVCNTBcdTg0M0RcdTc2RDhcdTMwMDJcclxuICogQHBhcmFtIG9wdGlvbnMgXHU4OUMxIEFjY2Vzc09wdGlvbnNcdTMwMDJcclxuICogQHJldHVybnMgXHU2NzQzXHU5NjUwXHU1MUZBXHU1M0UzXHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gY3JlYXRlQWNjZXNzU3RvcmUob3B0aW9uczogQWNjZXNzT3B0aW9ucyk6IEFjY2Vzc1N0b3JlIHtcclxuICBjb25zdCBmaWxlID0gam9pbihvcHRpb25zLmRhdGFEaXIgPz8gbHVtYURhdGFEaXIoKSwgQUNDRVNTX0ZJTEUpXHJcbiAgY29uc3Qgbm93ID0gb3B0aW9ucy5ub3cgPz8gRGF0ZS5ub3dcclxuICBjb25zdCBsb2cgPSBvcHRpb25zLmxvZ1xyXG5cclxuICAvKipcclxuICAgKiBcdTczQjBcdTUzRDZcdTRFM0JcdTRFQkFcdTc5QzFcdTgwNEFcdTc2ODRcdTRGMUFcdThCREQgaWRcdUZGMDhcdTkxNERcdTdGNkVcdTY1MzlcdTUzRjdcdTU0MEVcdTdBQ0JcdTUzNzNcdThEREZcdTk2OEZcdUZGMENcdTRFMERcdTdGMTNcdTVCNThcdUZGMDlcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTVGNjJcdTU5ODIgcHJpdmF0ZToxMDAwMVx1RkYxQlx1NkNBMVx1OTE0RFx1NEUzQlx1NEVCQVx1NTNGN1x1NjVGNlx1NEUzQVx1N0E3QVx1NEUzMlx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIGN1cnJlbnRPd25lcklkKCk6IHN0cmluZyB7XHJcbiAgICBjb25zdCB1aW4gPSB0eXBlb2Ygb3B0aW9ucy5vd25lclVpbiA9PT0gJ2Z1bmN0aW9uJyA/IG9wdGlvbnMub3duZXJVaW4oKSA6IG9wdGlvbnMub3duZXJVaW5cclxuICAgIHJldHVybiB1aW4gPyBgcHJpdmF0ZToke3Vpbn1gIDogJydcclxuICB9XHJcblxyXG4gIC8qKiBcdTUxODVcdTVCNThcdTcwRURcdTg4NjhcdUZGMUFcdTRFOEJcdTRFRjZcdTUxNjVcdTUzRTNcdTZCQ0ZcdTY3NjFcdTZEODhcdTYwNkZcdTkwRkRcdTg5ODFcdTY3RTVcdUZGMENcdTYyNDBcdTRFRTVcdTUzRUFcdTY3RTVcdThGRDlcdTkxQ0NcdTMwMDFcdTRFMERcdTY3RTVcdTc4QzFcdTc2RDhcdTMwMDIgKi9cclxuICBjb25zdCB0YWJsZSA9IG5ldyBNYXA8c3RyaW5nLCBDaGF0UGVybXM+KClcclxuXHJcbiAgLyoqIHJlYWRKc29uIFx1NzY4NCBmYWxsYmFjayBcdTc1MjhcdTRFMDBcdTRFMkFcdTU2RkFcdTVCOUFcdTVCRjlcdThDNjFcdUZGMENcdTk3NjBcdTVGMTVcdTc1MjhcdTc2RjhcdTdCNDlcdTUyMjRcdTY1QURcdTMwMENcdTY1ODdcdTRFRjZcdTU3MjhcdTRGNDZcdThCRkJcdTRFMERcdTUxRkFcdTY3NjVcdTMwMERcdTMwMDIgKi9cclxuICBjb25zdCBmYWxsYmFjazogQWNjZXNzRmlsZSA9IHsgY2hhdHM6IHt9IH1cclxuICBjb25zdCByYXcgPSByZWFkSnNvbjxBY2Nlc3NGaWxlPihmaWxlLCBmYWxsYmFjaylcclxuICBpZiAocmF3ID09PSBmYWxsYmFjayAmJiBleGlzdHNTeW5jKGZpbGUpKSB7XHJcbiAgICBsb2c/Lndhcm4oYGFjY2Vzcy5qc29uIFx1OEJGQlx1NTNENlx1NTkzMVx1OEQyNVx1RkYwQ1x1NURGMlx1NjMwOVx1MzAwQ1x1NTE2OFx1OTBFOFx1NjcyQVx1NjM4OFx1Njc0M1x1MzAwRFx1NTkwNFx1NzQwNlx1RkYxQSR7ZmlsZX1gKVxyXG4gIH1cclxuICBjb25zdCBjaGF0cyA9IHJhdyAmJiB0eXBlb2YgcmF3LmNoYXRzID09PSAnb2JqZWN0JyAmJiByYXcuY2hhdHMgIT09IG51bGwgPyByYXcuY2hhdHMgOiB7fVxyXG4gIGZvciAoY29uc3QgW2NoYXRJZCwgdmFsdWVdIG9mIE9iamVjdC5lbnRyaWVzKGNoYXRzKSkgdGFibGUuc2V0KGNoYXRJZCwgbm9ybWFsaXplUGVybXModmFsdWUpKVxyXG5cclxuICAvKipcclxuICAgKiBcdTUyMjRcdTY1QURcdTY2MkZcdTRFMERcdTY2MkZcdTRFM0JcdTRFQkFcdTc5QzFcdTgwNEFcdUZGMDhcdTYwNTJcdThCRkJcdTUxOTlcdTMwMDFcdTRFMERcdTUzRUZcdTUxNzNcdTc2ODRcdTkwQTNcdTRFMDBcdTY4M0NcdUZGMDlcdTMwMDJcclxuICAgKiBAcGFyYW0gY2hhdElkIFx1NEYxQVx1OEJERCBpZFx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjYyRlx1NEUzQlx1NEVCQVx1NzlDMVx1ODA0QVx1OEZENFx1NTZERSB0cnVlXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gaXNPd25lcihjaGF0SWQ6IHN0cmluZyk6IGJvb2xlYW4ge1xyXG4gICAgY29uc3Qgb3duZXJJZCA9IGN1cnJlbnRPd25lcklkKClcclxuICAgIHJldHVybiBvd25lcklkICE9PSAnJyAmJiBjaGF0SWQgPT09IG93bmVySWRcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NTNENlx1NEUwMFx1NjgzQ1x1Njc0M1x1OTY1MFx1RkYwQ1x1NkNBMVx1NjcwOVx1NUMzMVx1NjMwOVx1N0E3QVx1Njc0M1x1OTY1MFx1NUVGQVx1NEUwMFx1NjgzQ1x1RkYwOFx1OEMwM1x1NzUyOFx1NjVCOVx1OTY4Rlx1NTQwRVx1NjUzOVx1NUI1N1x1NkJCNVx1RkYwOVx1MzAwMlxyXG4gICAqIEBwYXJhbSBjaGF0SWQgXHU0RjFBXHU4QkREIGlkXHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU3MEVEXHU4ODY4XHU5MUNDXHU3Njg0XHU2NzQzXHU5NjUwXHU1QkY5XHU4QzYxXHVGRjA4XHU1M0VGXHU3NkY0XHU2M0E1XHU2NTM5XHVGRjA5XHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gZW5zdXJlKGNoYXRJZDogc3RyaW5nKTogQ2hhdFBlcm1zIHtcclxuICAgIGNvbnN0IGV4aXN0aW5nID0gdGFibGUuZ2V0KGNoYXRJZClcclxuICAgIGlmIChleGlzdGluZyAhPT0gdW5kZWZpbmVkKSByZXR1cm4gZXhpc3RpbmdcclxuICAgIGNvbnN0IGZyZXNoID0gZW1wdHlQZXJtcygpXHJcbiAgICB0YWJsZS5zZXQoY2hhdElkLCBmcmVzaClcclxuICAgIHJldHVybiBmcmVzaFxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU2MjhBXHU3MEVEXHU4ODY4XHU2NTc0XHU0RjUzXHU1MTk5XHU2MjEwIGFjY2Vzcy5qc29uXHVGRjA4XHU1MzlGXHU1QjUwXHU1MTk5XHVGRjFBXHU1MTQ4XHU0RTM0XHU2NUY2XHU2NTg3XHU0RUY2XHU1MThEXHU2NTM5XHU1NDBEXHVGRjA5XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gcGVyc2lzdCgpOiB2b2lkIHtcclxuICAgIGNvbnN0IG91dDogUmVjb3JkPHN0cmluZywgQ2hhdFBlcm1zPiA9IHt9XHJcbiAgICBmb3IgKGNvbnN0IFtjaGF0SWQsIHBlcm1zXSBvZiB0YWJsZSkgb3V0W2NoYXRJZF0gPSBwZXJtc1xyXG4gICAgd3JpdGVKc29uKGZpbGUsIHsgY2hhdHM6IG91dCB9KVxyXG4gIH1cclxuXHJcbiAgcmV0dXJuIHtcclxuICAgIGNhblJlYWQoY2hhdElkOiBzdHJpbmcpOiBib29sZWFuIHtcclxuICAgICAgaWYgKGlzT3duZXIoY2hhdElkKSkgcmV0dXJuIHRydWVcclxuICAgICAgcmV0dXJuIHRhYmxlLmdldChjaGF0SWQpPy5yZWFkID09PSB0cnVlXHJcbiAgICB9LFxyXG5cclxuICAgIGNhbldyaXRlKGNoYXRJZDogc3RyaW5nKTogYm9vbGVhbiB7XHJcbiAgICAgIGlmIChpc093bmVyKGNoYXRJZCkpIHJldHVybiB0cnVlXHJcbiAgICAgIHJldHVybiB0YWJsZS5nZXQoY2hhdElkKT8ud3JpdGUgPT09IHRydWVcclxuICAgIH0sXHJcblxyXG4gICAgZ3JhbnRSZWFkKGNoYXRJZDogc3RyaW5nKTogeyBjaGFuZ2VkOiBib29sZWFuIH0ge1xyXG4gICAgICBpZiAoaXNPd25lcihjaGF0SWQpIHx8IHRhYmxlLmdldChjaGF0SWQpPy5yZWFkID09PSB0cnVlKSByZXR1cm4geyBjaGFuZ2VkOiBmYWxzZSB9XHJcbiAgICAgIGNvbnN0IHBlcm1zID0gZW5zdXJlKGNoYXRJZClcclxuICAgICAgcGVybXMucmVhZCA9IHRydWVcclxuICAgICAgcGVybXMucmVhZEdyYW50ZWRBdCA9IG5vdygpXHJcbiAgICAgIHBlcm1zLnJldm9rZWRSZWFkQXQgPSBudWxsXHJcbiAgICAgIHBlcnNpc3QoKVxyXG4gICAgICByZXR1cm4geyBjaGFuZ2VkOiB0cnVlIH1cclxuICAgIH0sXHJcblxyXG4gICAgcmV2b2tlUmVhZChjaGF0SWQ6IHN0cmluZyk6IHsgY2hhbmdlZDogYm9vbGVhbiB9IHtcclxuICAgICAgY29uc3QgcGVybXMgPSB0YWJsZS5nZXQoY2hhdElkKVxyXG4gICAgICBpZiAoaXNPd25lcihjaGF0SWQpIHx8IHBlcm1zPy5yZWFkICE9PSB0cnVlKSByZXR1cm4geyBjaGFuZ2VkOiBmYWxzZSB9XHJcbiAgICAgIHBlcm1zLnJlYWQgPSBmYWxzZVxyXG4gICAgICBwZXJtcy5yZXZva2VkUmVhZEF0ID0gbm93KClcclxuICAgICAgcGVyc2lzdCgpXHJcbiAgICAgIHJldHVybiB7IGNoYW5nZWQ6IHRydWUgfVxyXG4gICAgfSxcclxuXHJcbiAgICBncmFudFdyaXRlKGNoYXRJZDogc3RyaW5nKTogeyBjaGFuZ2VkOiBib29sZWFuIH0ge1xyXG4gICAgICBpZiAoaXNPd25lcihjaGF0SWQpIHx8IHRhYmxlLmdldChjaGF0SWQpPy53cml0ZSA9PT0gdHJ1ZSkgcmV0dXJuIHsgY2hhbmdlZDogZmFsc2UgfVxyXG4gICAgICBjb25zdCBwZXJtcyA9IGVuc3VyZShjaGF0SWQpXHJcbiAgICAgIHBlcm1zLndyaXRlID0gdHJ1ZVxyXG4gICAgICBwZXJtcy53cml0ZUdyYW50ZWRBdCA9IG5vdygpXHJcbiAgICAgIHBlcm1zLnJldm9rZWRXcml0ZUF0ID0gbnVsbFxyXG4gICAgICBwZXJzaXN0KClcclxuICAgICAgcmV0dXJuIHsgY2hhbmdlZDogdHJ1ZSB9XHJcbiAgICB9LFxyXG5cclxuICAgIHJldm9rZVdyaXRlKGNoYXRJZDogc3RyaW5nKTogeyBjaGFuZ2VkOiBib29sZWFuIH0ge1xyXG4gICAgICBjb25zdCBwZXJtcyA9IHRhYmxlLmdldChjaGF0SWQpXHJcbiAgICAgIGlmIChpc093bmVyKGNoYXRJZCkgfHwgcGVybXM/LndyaXRlICE9PSB0cnVlKSByZXR1cm4geyBjaGFuZ2VkOiBmYWxzZSB9XHJcbiAgICAgIHBlcm1zLndyaXRlID0gZmFsc2VcclxuICAgICAgcGVybXMucmV2b2tlZFdyaXRlQXQgPSBub3coKVxyXG4gICAgICBwZXJzaXN0KClcclxuICAgICAgcmV0dXJuIHsgY2hhbmdlZDogdHJ1ZSB9XHJcbiAgICB9LFxyXG5cclxuICAgIGxpc3QoKTogQXJyYXk8eyBjaGF0SWQ6IHN0cmluZyB9ICYgQ2hhdFBlcm1zPiB7XHJcbiAgICAgIGNvbnN0IG93bmVySWQgPSBjdXJyZW50T3duZXJJZCgpXHJcbiAgICAgIHJldHVybiBbLi4udGFibGUuZW50cmllcygpXVxyXG4gICAgICAgIC5maWx0ZXIoKFtjaGF0SWRdKSA9PiBjaGF0SWQgIT09IG93bmVySWQpXHJcbiAgICAgICAgLm1hcCgoW2NoYXRJZCwgcGVybXNdKSA9PiAoeyBjaGF0SWQsIC4uLnBlcm1zIH0pKVxyXG4gICAgICAgIC5zb3J0KChhLCBiKSA9PiAoYS5jaGF0SWQgPCBiLmNoYXRJZCA/IC0xIDogYS5jaGF0SWQgPiBiLmNoYXRJZCA/IDEgOiAwKSlcclxuICAgIH0sXHJcblxyXG4gICAgb3duZXJDaGF0SWQoKTogc3RyaW5nIHtcclxuICAgICAgcmV0dXJuIGN1cnJlbnRPd25lcklkKClcclxuICAgIH0sXHJcbiAgfVxyXG59XHJcbiIsICIvLyBMdW1hIFx1MDBCNyBcdTY1NEZcdTYxMUZcdTUyQThcdTRGNUNcdTc1NTlcdTc1RDVcdUZGMDhcdTY3MkNcdTVDNDJcdTRFMERcdTRGOURcdThENTYgRFNIIC8gT25lQm90XHVGRjA5XHJcbi8vXHJcbi8vIFx1NTNFQVx1OEJCMFx1MzAwQ1x1NTIyMFx1NEU4Nlx1NEVDMFx1NEU0OFx1NEUxQ1x1ODk3Rlx1MzAwRFx1OEZEOVx1N0M3Qlx1NEUwRFx1NTNFRlx1NjA2Mlx1NTkwRFx1NzY4NFx1NTJBOFx1NEY1Q1x1RkYwQ1x1ODQzRFx1NTcyOCA8ZGF0YURpcj4vYXVkaXQuanNvbmxcdUZGMUFcclxuLy8gICAtIFx1NEUwMFx1NkIyMVx1NTJBOFx1NEY1Q1x1NEUwMFx1ODg0QyBKU09OXHVGRjBDYXBwZW5kLW9ubHlcdUZGMENcdTRFMERcdTUwNUFcdThGNkVcdThGNkNcdUZGMUJcclxuLy8gICAtIFx1NTE5OVx1NTE2NVx1NTI0RFx1N0VERlx1NEUwMFx1OEZDNyByZWRhY3RcdUZGMENcdTkwN0ZcdTUxNERcdTUyQThcdTRGNUNcdTYzQ0ZcdThGRjBcdTkxQ0NcdTZERjdcdThGREIgdG9rZW4gLyBcdTVCQzZcdTc4MDFcdUZGMUJcclxuLy8gICAtIFx1NTI0RFx1N0FFRlx1NEU4Q1x1NkIyMVx1Nzg2RVx1OEJBNFx1NTNFQVx1NjYyRlx1NEY1M1x1OUE4Q1x1RkYwQ1x1NTQwRVx1N0FFRlx1NzU1OVx1NzVENVx1NjYyRlx1NUU5NVx1N0VCRlx1RkYxQVx1NzZGNFx1NjNBNVx1OEMwMyBBUEkgXHU0RTVGXHU0RjFBXHU3NTU5XHU0RTAwXHU2NzYxXHUzMDAyXHJcblxyXG5pbXBvcnQgeyBhcHBlbmRGaWxlU3luYywgbWtkaXJTeW5jLCByZWFkRmlsZVN5bmMgfSBmcm9tICdub2RlOmZzJ1xyXG5pbXBvcnQgeyBqb2luIH0gZnJvbSAnbm9kZTpwYXRoJ1xyXG5cclxuaW1wb3J0IHR5cGUgeyBMb2dTaW5rIH0gZnJvbSAnLi4vY29yZS9sb2dnZXIuanMnXHJcbmltcG9ydCB7IHJlZGFjdCB9IGZyb20gJy4uL2NvcmUvcmVkYWN0LmpzJ1xyXG5cclxuLyoqIFx1NzU1OVx1NzVENVx1NzY4NFx1NTJBOFx1NEY1Q1x1N0M3Qlx1NTc4Qlx1RkYwOFx1NUMwNlx1Njc2NVx1NjcwOVx1NjVCMFx1NzY4NFx1NEUwRFx1NTNFRlx1NjA2Mlx1NTkwRFx1NTJBOFx1NEY1Q1x1NUMzMVx1NUY4MFx1OEZEOVx1OTFDQ1x1NTJBMFx1RkYwOVx1MzAwMiAqL1xyXG5leHBvcnQgdHlwZSBBdWRpdEFjdGlvbiA9ICdmZWVkLnJlbW92ZSdcclxuXHJcbi8qKiBcdTRFMDBcdTY3NjFcdTc1NTlcdTc1RDVcdThCQjBcdTVGNTVcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBBdWRpdEVudHJ5IHtcclxuICAvKiogXHU1MkE4XHU0RjVDXHU1M0QxXHU3NTFGXHU3Njg0XHU2NUY2XHU1MjNCXHVGRjA4bXNcdUZGMDlcdTMwMDIgKi9cclxuICBhdDogbnVtYmVyXHJcbiAgLyoqIFx1NTJBOFx1NEY1Q1x1N0M3Qlx1NTc4Qlx1MzAwMiAqL1xyXG4gIGFjdGlvbjogQXVkaXRBY3Rpb25cclxuICAvKiogXHU2RDg5XHU1M0NBXHU3Njg0XHU0RjFBXHU4QkREIGlkXHUzMDAyICovXHJcbiAgY2hhdElkOiBzdHJpbmdcclxuICAvKiogXHU2NzJDXHU2QjIxXHU1MjIwXHU2Mzg5XHU3Njg0XHU2RDg4XHU2MDZGXHU2NzYxXHU2NTcwXHUzMDAyICovXHJcbiAgcmVtb3ZlZDogbnVtYmVyXHJcbiAgLyoqIFx1NkUzOFx1NjgwN1x1NjYyRlx1NTQyNlx1NEUwMFx1NUU3Nlx1NTIyMFx1OTY2NFx1MzAwMiAqL1xyXG4gIGN1cnNvcnM/OiBib29sZWFuXHJcbiAgLyoqIFx1NEUwMFx1NUU3Nlx1NTIyMFx1OTY2NFx1NzY4NFx1N0YzQVx1NTNFM1x1Njc2MVx1NjU3MFx1MzAwMiAqL1xyXG4gIGdhcHM/OiBudW1iZXJcclxuICAvKiogXHU4OUU2XHU1M0QxXHU2NzY1XHU2RTkwXHVGRjFBYXBpID0gXHU5NzYyXHU2NzdGXHU2M0E1XHU1M0UzXHU3NkY0XHU2M0E1XHU4QzAzXHU3NTI4XHUzMDAyICovXHJcbiAgdmlhPzogc3RyaW5nXHJcbn1cclxuXHJcbi8qKiBcdTc1NTlcdTc1RDVcdTUxRkFcdTUzRTNcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBBdWRpdFN0b3JlIHtcclxuICAvKiogXHU4RkZEXHU1MkEwXHU0RTAwXHU2NzYxXHU3NTU5XHU3NUQ1XHU1RTc2XHU4NDNEXHU3NkQ4XHVGRjA4XHU1OTMxXHU4RDI1XHU1M0VBXHU1NDRBXHU4QjY2XHVGRjBDXHU0RTBEXHU1RjcxXHU1NENEXHU0RTNCXHU2RDQxXHU3QTBCXHVGRjA5XHUzMDAyICovXHJcbiAgcmVjb3JkKGVudHJ5OiBPbWl0PEF1ZGl0RW50cnksICdhdCc+KTogdm9pZFxyXG4gIC8qKiBcdThCRkJcdTY3MDBcdThGRDEgbGltaXQgXHU2NzYxXHVGRjA4XHU2NUIwXHU3Njg0XHU1NzI4XHU1NDBFXHVGRjA5XHVGRjBDXHU0RjlCXHU2RDRCXHU4QkQ1XHU0RTBFXHU2MzkyXHU5NjlDXHUzMDAyICovXHJcbiAgbGlzdChsaW1pdD86IG51bWJlcik6IEF1ZGl0RW50cnlbXVxyXG59XHJcblxyXG4vKiogXHU2MjUzXHU1RjAwXHU3NTU5XHU3NUQ1XHU1QjU4XHU1MEE4XHU5NzAwXHU4OTgxXHU3Njg0XHU0RjlEXHU4RDU2XHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgQXVkaXRPcHRpb25zIHtcclxuICAvKiogXHU2M0QyXHU0RUY2XHU2NTcwXHU2MzZFXHU2ODM5XHU3NkVFXHU1RjU1XHVGRjFCXHU2NTg3XHU0RUY2XHU4NDNEXHU1NzI4IDxkYXRhRGlyPi9hdWRpdC5qc29ubFx1MzAwMiAqL1xyXG4gIGRhdGFEaXI6IHN0cmluZ1xyXG4gIC8qKiBcdTUzRDZcdTVGNTNcdTUyNERcdTY1RjZcdTUyM0JcdUZGMENcdTlFRDhcdThCQTQgRGF0ZS5ub3dcdUZGMUJcdTZENEJcdThCRDVcdTZDRThcdTUxNjVcdTUwNDdcdTY1RjZcdTk0OUZcdTMwMDIgKi9cclxuICBub3c/OiAoKSA9PiBudW1iZXJcclxuICAvKiogXHU2NUU1XHU1RkQ3XHU1MUZBXHU1M0UzXHVGRjFBXHU1MTk5XHU1OTMxXHU4RDI1XHU2NUY2XHU1NDRBXHU4QjY2XHUzMDAyICovXHJcbiAgbG9nPzogTG9nU2lua1xyXG59XHJcblxyXG4vKipcclxuICogXHU2MjUzXHU1RjAwXHU3NTU5XHU3NUQ1XHU1QjU4XHU1MEE4XHUzMDAyXHJcbiAqIEBwYXJhbSBvcHRpb25zIFx1ODlDMSBBdWRpdE9wdGlvbnNcdTMwMDJcclxuICogQHJldHVybnMgXHU3NTU5XHU3NUQ1XHU1MUZBXHU1M0UzXHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gY3JlYXRlQXVkaXQob3B0aW9uczogQXVkaXRPcHRpb25zKTogQXVkaXRTdG9yZSB7XHJcbiAgY29uc3Qgbm93ID0gb3B0aW9ucy5ub3cgPz8gRGF0ZS5ub3dcclxuICBjb25zdCBsb2cgPSBvcHRpb25zLmxvZ1xyXG4gIGNvbnN0IGZpbGUgPSBqb2luKG9wdGlvbnMuZGF0YURpciwgJ2F1ZGl0Lmpzb25sJylcclxuXHJcbiAgLyoqXHJcbiAgICogXHU2MjhBXHU0RTAwXHU2NzYxXHU4QkIwXHU1RjU1XHU1RThGXHU1MjE3XHU1MzE2XHU2MjEwXHU0RTAwXHU4ODRDXHVGRjA4XHU1MTQ4XHU4MTMxXHU2NTRGXHU1MThEXHU4NDNEXHU3NkQ4XHVGRjA5XHUzMDAyXHJcbiAgICogQHBhcmFtIGVudHJ5IFx1NUI4Q1x1NjU3NFx1OEJCMFx1NUY1NVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NEUwMFx1ODg0QyBKU09OXHVGRjA4XHU0RTBEXHU1NDJCXHU2MzYyXHU4ODRDXHVGRjA5XHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gdG9MaW5lKGVudHJ5OiBBdWRpdEVudHJ5KTogc3RyaW5nIHtcclxuICAgIHJldHVybiByZWRhY3QoSlNPTi5zdHJpbmdpZnkoZW50cnkpKVxyXG4gIH1cclxuXHJcbiAgcmV0dXJuIHtcclxuICAgIHJlY29yZChlbnRyeTogT21pdDxBdWRpdEVudHJ5LCAnYXQnPik6IHZvaWQge1xyXG4gICAgICB0cnkge1xyXG4gICAgICAgIG1rZGlyU3luYyhvcHRpb25zLmRhdGFEaXIsIHsgcmVjdXJzaXZlOiB0cnVlIH0pXHJcbiAgICAgICAgYXBwZW5kRmlsZVN5bmMoZmlsZSwgYCR7dG9MaW5lKHsgLi4uZW50cnksIGF0OiBub3coKSB9KX1cXG5gLCAndXRmOCcpXHJcbiAgICAgIH0gY2F0Y2ggKGVycm9yKSB7XHJcbiAgICAgICAgbG9nPy53YXJuKGBcdTc1NTlcdTc1RDVcdTUxOTlcdTUxNjVcdTU5MzFcdThEMjVcdUZGMUEke2Vycm9yIGluc3RhbmNlb2YgRXJyb3IgPyBlcnJvci5tZXNzYWdlIDogU3RyaW5nKGVycm9yKX1gKVxyXG4gICAgICB9XHJcbiAgICB9LFxyXG5cclxuICAgIGxpc3QobGltaXQ/OiBudW1iZXIpOiBBdWRpdEVudHJ5W10ge1xyXG4gICAgICBsZXQgdGV4dCA9ICcnXHJcbiAgICAgIHRyeSB7XHJcbiAgICAgICAgdGV4dCA9IHJlYWRGaWxlU3luYyhmaWxlLCAndXRmOCcpXHJcbiAgICAgIH0gY2F0Y2gge1xyXG4gICAgICAgIHJldHVybiBbXVxyXG4gICAgICB9XHJcbiAgICAgIGNvbnN0IG91dDogQXVkaXRFbnRyeVtdID0gW11cclxuICAgICAgZm9yIChjb25zdCBsaW5lIG9mIHRleHQuc3BsaXQoJ1xcbicpKSB7XHJcbiAgICAgICAgaWYgKGxpbmUudHJpbSgpID09PSAnJykgY29udGludWVcclxuICAgICAgICB0cnkge1xyXG4gICAgICAgICAgb3V0LnB1c2goSlNPTi5wYXJzZShsaW5lKSBhcyBBdWRpdEVudHJ5KVxyXG4gICAgICAgIH0gY2F0Y2gge1xyXG4gICAgICAgICAgLy8gXHU1MzRBXHU4ODRDXHU1MTk5XHU1MTY1XHU0RTBEXHU5NjNCXHU1ODVFXHU4QkZCXHU1M0Q2XHVGRjBDXHU4REYzXHU4RkM3XHU1MzczXHU1M0VGXHJcbiAgICAgICAgfVxyXG4gICAgICB9XHJcbiAgICAgIHJldHVybiBsaW1pdCAhPT0gdW5kZWZpbmVkICYmIG91dC5sZW5ndGggPiBsaW1pdCA/IG91dC5zbGljZSgtbGltaXQpIDogb3V0XHJcbiAgICB9LFxyXG4gIH1cclxufVxyXG4iLCAiLy8gTHVtYSBcdTAwQjcgT25lQm90IFx1NTM4Nlx1NTNGMlx1NkQ4OFx1NjA2Rlx1NTJBOFx1NEY1Q1x1NEUwRVx1NUY1Mlx1NEUwMFx1NTMxNlxyXG4vL1xyXG4vLyBcdTY3MkNcdTVDNDJcdTUzRUFcdTUwNUFcdTRFMjRcdTRFRjZcdTRFOEJcdUZGMUFcdThDMDNcdTRFMDBcdTZCMjEgZ2V0X2dyb3VwX21zZ19oaXN0b3J5IC8gZ2V0X2ZyaWVuZF9tc2dfaGlzdG9yeVx1RkYwQ1x1NjI4QVx1NTM5Rlx1NTlDQlx1NkQ4OFx1NjA2Rlx1NUY1Mlx1NEUwMFx1NTMxNlx1NjIxMCBGZWVkUmVjb3JkXHUzMDAyXHJcbi8vIFx1NEUwRFx1NTA1QVx1OTFDRFx1OEJENVx1MzAwMVx1NEUwRFx1NTA1QVx1OTY1MFx1NkQ0MVx1MzAwMVx1NEUwRFx1NTA1QVx1N0I1Nlx1NzU2NVx1MjAxNFx1MjAxNFx1NjM5Mlx1OTYxRlx1NEUwRVx1OTg4NFx1N0I5N1x1NTcyOCBiYWNrZmlsbC50c1x1MzAwMlxyXG4vL1xyXG4vLyBcdTVCOUVcdTY1RjZcdTRFOEJcdTRFRjZcdTRFMEVcdTU2REVcdTg4NjVcdTUxNzFcdTc1MjggdG9GZWVkUmVjb3JkXHVGRjBDXHU0RkREXHU4QkMxXHU0RTI0XHU4RkI5XHU1MTk5XHU1MUZBXHU2NzY1XHU3Njg0XHU1RTQyXHU3QjQ5XHU5NTJFXHU1M0UzXHU1Rjg0XHU0RTAwXHU4MUY0XHVGRjA4XHU4OUMxXHUzMDBBUVFcdTZEODhcdTYwNkZcdTYzQTVcdTY1MzZcdTRFMEVcdTVCNThcdTUwQThcdTY3M0FcdTUyMzZcdTMwMEJcdTAwQTczLjNcdUZGMDlcdTMwMDJcclxuLy8gXHU3RkZCXHU5ODc1XHU1M0MyXHU2NTcwXHU3NTI4IG1lc3NhZ2Vfc2VxXHVGRjA4XHU4QkJFXHU4QkExXHU2NTg3XHU2ODYzXHU2ODA3XHU0RTg2XHUzMDBDXHU1RkM1XHU5ODdCXHU3NzFGXHU2NzNBXHU5QThDXHU4QkMxXHUzMDBEXHVGRjFCXHU3RjUxXHU1MTczXHU0RTBEXHU2NTJGXHU2MzAxXHU2NUY2XHU1M0VBXHU4MEZEXHU1M0Q2XHU2NzAwXHU4RkQxIE4gXHU2NzYxXHU5NzYwIG1pZCBcdTU0N0RcdTRFMkRcdUZGMDlcdTMwMDJcclxuXHJcbmltcG9ydCB0eXBlIHsgRmVlZFJlY29yZCB9IGZyb20gJy4vdHlwZXMuanMnXHJcbmltcG9ydCB7IGNhbGxBY3Rpb24sIGVycm9yRGV0YWlsLCBmYWlsVGV4dCB9IGZyb20gJy4uL29uZWJvdC9hY3Rpb24uanMnXHJcbmltcG9ydCB0eXBlIHsgT25lQm90RW5kcG9pbnQgfSBmcm9tICcuLi9vbmVib3QvdHlwZXMuanMnXHJcblxyXG4vKiogXHU3RjUxXHU1MTczXHU4RkQ0XHU1NkRFXHU3Njg0XHU0RTAwXHU2NzYxXHU1Mzg2XHU1M0YyXHU2RDg4XHU2MDZGXHVGRjFBT25lQm90IHYxMSBcdTZEODhcdTYwNkZcdTRFOEJcdTRFRjZcdTUzQkJcdTYzODlcdTYzQThcdTkwMDFcdTU5MTZcdTU4RjNcdTU0MEVcdTc2ODRcdTVGNjJcdTcyQjZcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBIaXN0b3J5TXNnIHtcclxuICAvKiogUVEgXHU2RDg4XHU2MDZGIGlkXHVGRjBDXHU1RTQyXHU3QjQ5XHU0RTNCXHU5NTJFXHU5OTk2XHU5MDA5XHUzMDAyICovXHJcbiAgbWVzc2FnZV9pZD86IG51bWJlciB8IHN0cmluZ1xyXG4gIC8qKiBTbm93THVtYSBcdTUzRTZcdTdFRDlcdTc2ODRcdTc3MUZcdTVCOUVcdTZEODhcdTYwNkYgaWRcdUZGMENtZXNzYWdlX2lkIFx1N0YzQVx1NTkzMVx1NjVGNlx1NTE1Q1x1NUU5NVx1MzAwMiAqL1xyXG4gIHJlYWxfaWQ/OiBudW1iZXIgfCBzdHJpbmdcclxuICAvKiogT25lQm90IG1lc3NhZ2Vfc2VxXHVGRjBDXHU3RkZCXHU5ODc1XHU5NTFBXHU3MEI5XHUzMDAyICovXHJcbiAgbWVzc2FnZV9zZXE/OiBudW1iZXIgfCBzdHJpbmdcclxuICAvKiogXHU3OUQyXHU3RUE3XHU2NUY2XHU5NUY0XHU2MjMzXHVGRjA4XHU0RTJBXHU1MjJCXHU1QjlFXHU3M0IwXHU3RUQ5XHU2QkVCXHU3OUQyXHVGRjBDdG9GZWVkUmVjb3JkIFx1NEYxQVx1NTIyNFx1NjVBRFx1RkYwOVx1MzAwMiAqL1xyXG4gIHRpbWU/OiBudW1iZXJcclxuICAvKiogZ3JvdXAgLyBwcml2YXRlXHVGRjBDXHU1Mzg2XHU1M0YyXHU2M0E1XHU1M0UzXHU5MUNDXHU1M0VGXHU4MEZEXHU0RTBEXHU3RUQ5XHVGRjBDXHU2MzA5XHU4QkY3XHU2QzQyXHU3Njg0XHU0RjFBXHU4QkREXHU3QzdCXHU1NzhCXHU4OTg2XHU3NkQ2XHUzMDAyICovXHJcbiAgbWVzc2FnZV90eXBlPzogc3RyaW5nXHJcbiAgLyoqIFx1NTNEMVx1OTAwMVx1ODAwNSBRUSBcdTUzRjdcdUZGMDhzZW5kZXIgXHU5MUNDXHU0RTVGXHU1M0VGXHU4MEZEXHU2NzA5XHVGRjA5XHUzMDAyICovXHJcbiAgdXNlcl9pZD86IG51bWJlciB8IHN0cmluZ1xyXG4gIC8qKiBcdTdGQTRcdTUzRjdcdUZGMENcdTc5QzFcdTgwNEFcdTZDQTFcdTY3MDlcdTMwMDIgKi9cclxuICBncm91cF9pZD86IG51bWJlciB8IHN0cmluZ1xyXG4gIC8qKiBcdTZEODhcdTYwNkZcdTZCQjVcdTY1NzBcdTdFQzRcdUZGMENcdTYyMTZcdTVCNTdcdTdCMjZcdTRFMzJcdTVGNjJcdTVGMEZcdTc2ODQgQ1EgXHU3ODAxXHUzMDAyICovXHJcbiAgbWVzc2FnZT86IHVua25vd25cclxuICAvKiogXHU1MzlGXHU1OUNCIENRIFx1NzgwMVx1NjU4N1x1NjcyQ1x1RkYwQ21lc3NhZ2UgXHU3RjNBXHU1OTMxXHU2NUY2XHU1MTVDXHU1RTk1XHUzMDAyICovXHJcbiAgcmF3X21lc3NhZ2U/OiBzdHJpbmdcclxuICAvKiogXHU1M0QxXHU5MDAxXHU4MDA1XHU0RkUxXHU2MDZGXHUzMDAyICovXHJcbiAgc2VuZGVyPzoge1xyXG4gICAgdXNlcl9pZD86IG51bWJlciB8IHN0cmluZ1xyXG4gICAgbmlja25hbWU/OiBzdHJpbmdcclxuICAgIGNhcmQ/OiBzdHJpbmdcclxuICAgIHJvbGU/OiBzdHJpbmdcclxuICB9XHJcbn1cclxuXHJcbi8qKiBcdTYyQzlcdTUzODZcdTUzRjJcdTY1RjZcdTc2ODRcdTUzRUZcdTkwMDlcdTUzQzJcdTY1NzBcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBIaXN0b3J5T3B0aW9ucyB7XHJcbiAgLyoqIFx1N0ZGQlx1OTg3NVx1OTUxQVx1NzBCOVx1RkYxQVx1NEVDRVx1OEZEOVx1NEUyQSBzZXEgXHU1RjgwXHU1NkRFXHU1M0Q2XHVGRjFCXHU0RTBEXHU0RjIwID0gXHU1M0Q2XHU2NzAwXHU4RkQxXHU0RTAwXHU5ODc1XHUzMDAyICovXHJcbiAgc2VxPzogbnVtYmVyXHJcbiAgLyoqIFx1NTM1NVx1OTg3NVx1Njc2MVx1NjU3MFx1RkYwQ1x1OUVEOFx1OEJBNCA1MFx1MzAwMiAqL1xyXG4gIGNvdW50PzogbnVtYmVyXHJcbiAgLyoqIFx1OEQ4NVx1NjVGNlx1RkYwOFx1NkJFQlx1NzlEMlx1RkYwOVx1RkYwQ1x1OUVEOFx1OEJBNCA4IFx1NzlEMlx1MzAwMiAqL1xyXG4gIHRpbWVvdXRNcz86IG51bWJlclxyXG59XHJcblxyXG4vKiogXHU1RjUyXHU0RTAwXHU1MzE2XHU0RTAwXHU2NzYxXHU2RDg4XHU2MDZGXHU2NUY2XHU3NTI4XHU1MjMwXHU3Njg0XHU1OTE2XHU5MEU4XHU0RkUxXHU2MDZGXHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgTm9ybWFsaXplT3B0aW9ucyB7XHJcbiAgLyoqIFx1NjczQVx1NTY2OFx1NEVCQSBRUSBcdTUzRjdcdUZGMUFcdTc1MjhcdTY3NjVcdTUyMjRcdTVCOUEgYXRCb3RcdUZGMENcdTRFNUZcdTc1MjhcdTY3NjVcdTUzQkJcdTYzODlcdTVCRjlcdTY3M0FcdTU2NjhcdTRFQkFcdTgxRUFcdTVERjFcdTc2ODQgQCBcdTY1ODdcdTY3MkNcdTMwMDIgKi9cclxuICBzZWxmVWluPzogc3RyaW5nXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTYyOEFcdTY3MkFcdTc3RTVcdTUwM0NcdTY1MzZcdTdBODRcdTYyMTBcdTY3MDlcdTk2NTBcdTY1NzBcdTVCNTdcdUZGMENcdTk3NUVcdTY1NzBcdTVCNTdcdThGRDRcdTU2REUgbnVsbFx1MzAwMlxyXG4gKiBAcGFyYW0gdmFsdWUgXHU1MzlGXHU1OUNCXHU1MDNDXHVGRjA4XHU1M0VGXHU4MEZEXHU2NjJGXHU2NTcwXHU1QjU3XHU1QjU3XHU3QjI2XHU0RTMyXHVGRjA5XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NjU3MFx1NUI1N1x1NjIxNiBudWxsXHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiBudW1iZXJPck51bGwodmFsdWU6IHVua25vd24pOiBudW1iZXIgfCBudWxsIHtcclxuICBjb25zdCBwYXJzZWQgPVxyXG4gICAgdHlwZW9mIHZhbHVlID09PSAnbnVtYmVyJyA/IHZhbHVlIDogdHlwZW9mIHZhbHVlID09PSAnc3RyaW5nJyAmJiB2YWx1ZS50cmltKCkgIT09ICcnID8gTnVtYmVyKHZhbHVlKSA6IE51bWJlci5OYU5cclxuICByZXR1cm4gTnVtYmVyLmlzRmluaXRlKHBhcnNlZCkgPyBwYXJzZWQgOiBudWxsXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTYyOEFcdTc5RDJcdTdFQTcgLyBcdTZCRUJcdTc5RDJcdTdFQTdcdTY1RjZcdTk1RjRcdTYyMzNcdTdFREZcdTRFMDBcdTYyMTBcdTZCRUJcdTc5RDJcdUZGMUJcdTdGM0FcdTY1RjZcdTk1RjRcdThGRDRcdTU2REUgMFx1RkYwOFx1OEMwM1x1NzUyOFx1NjVCOVx1NjMwOVx1MzAwQ1x1NjcyQVx1NzdFNVx1NjVGNlx1OTVGNFx1MzAwRFx1NTkwNFx1NzQwNlx1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gdGltZSBcdTdGNTFcdTUxNzNcdTdFRDlcdTc2ODQgdGltZSBcdTVCNTdcdTZCQjVcdTMwMDJcclxuICogQHJldHVybnMgXHU2QkVCXHU3OUQyXHU2NUY2XHU5NUY0XHU2MjMzXHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiB0b01pbGxpcyh0aW1lOiB1bmtub3duKTogbnVtYmVyIHtcclxuICBjb25zdCB2YWx1ZSA9IG51bWJlck9yTnVsbCh0aW1lKVxyXG4gIGlmICh2YWx1ZSA9PT0gbnVsbCB8fCB2YWx1ZSA8PSAwKSByZXR1cm4gMFxyXG4gIHJldHVybiBNYXRoLnJvdW5kKHZhbHVlID4gMWUxMiA/IHZhbHVlIDogdmFsdWUgKiAxMDAwKVxyXG59XHJcblxyXG4vKipcclxuICogXHU2MjhBXHU2RDg4XHU2MDZGXHU2QkI1XHU1RjUyXHU0RTAwXHU1MzE2XHU2MjEwXHU3RUFGXHU2NTg3XHU1QjU3XHUzMDAxXHU2QkI1XHU3QzdCXHU1NzhCXHUzMDAxQFx1NjczQVx1NTY2OFx1NEVCQVx1MzAwMVx1NTZERVx1NTkwRFx1NzZFRVx1NjgwN1x1MzAwMlxyXG4gKiBcdTVCNTdcdTdCMjZcdTRFMzJcdTVGNjJcdTVGMEZcdTc2ODQgQ1EgXHU3ODAxXHU1M0VBXHU1M0Q2XHU1M0JCXHU2Mzg5IENRIFx1NjgwN1x1OEJCMFx1NTQwRVx1NzY4NFx1N0VBRlx1NjU4N1x1NUI1N1x1RkYwOFx1NEUwRVx1NTNDMlx1ODAwM1x1OTg3OVx1NzZFRSBpbmJvdW5kLmpzIFx1NTQwQ1x1NTNFM1x1NUY4NFx1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gcmF3IFx1NkQ4OFx1NjA2Rlx1NkJCNVx1NjU3MFx1N0VDNFx1NjIxNlx1NTM5Rlx1NTlDQlx1NUI1N1x1N0IyNlx1NEUzMlx1MzAwMlxyXG4gKiBAcGFyYW0gc2VsZlVpbiBcdTY3M0FcdTU2NjhcdTRFQkEgUVEgXHU1M0Y3XHVGRjA4XHU3QTdBXHU0RTMyXHU4ODY4XHU3OTNBXHU0RTBEXHU3N0U1XHU5MDUzXHVGRjBDXHU2QjY0XHU2NUY2XHU0RUZCXHU0RjU1IEAgXHU5MEZEXHU2MzA5XHUzMDBDQFx1NjdEMFx1NEVCQVx1MzAwRFx1OEJCMFx1NUY1NVx1RkYwOVx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTVGNTJcdTRFMDBcdTUzMTZcdTdFRDNcdTY3OUNcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIG5vcm1hbGl6ZU1lc3NhZ2UoXHJcbiAgcmF3OiB1bmtub3duLFxyXG4gIHNlbGZVaW46IHN0cmluZyxcclxuKTogeyB0ZXh0OiBzdHJpbmc7IHNlZ3M6IHN0cmluZ1tdOyBhdEJvdDogYm9vbGVhbjsgcmVwbHlUbzogc3RyaW5nIHwgbnVsbCB9IHtcclxuICBjb25zdCBzZWdzOiBzdHJpbmdbXSA9IFtdXHJcbiAgY29uc3QgdGV4dHM6IHN0cmluZ1tdID0gW11cclxuICBsZXQgYXRCb3QgPSBmYWxzZVxyXG4gIGxldCByZXBseVRvOiBzdHJpbmcgfCBudWxsID0gbnVsbFxyXG5cclxuICBjb25zdCBzZWdtZW50czogdW5rbm93bltdID0gQXJyYXkuaXNBcnJheShyYXcpXHJcbiAgICA/IHJhd1xyXG4gICAgOiB0eXBlb2YgcmF3ID09PSAnc3RyaW5nJ1xyXG4gICAgICA/IFt7IHR5cGU6ICd0ZXh0JywgZGF0YTogeyB0ZXh0OiByYXcucmVwbGFjZSgvXFxbQ1E6W15cXF1dKlxcXS9nLCAnJykgfSB9XVxyXG4gICAgICA6IFtdXHJcblxyXG4gIGZvciAoY29uc3QgaXRlbSBvZiBzZWdtZW50cykge1xyXG4gICAgaWYgKCFpdGVtIHx8IHR5cGVvZiBpdGVtICE9PSAnb2JqZWN0JykgY29udGludWVcclxuICAgIGNvbnN0IHNlZyA9IGl0ZW0gYXMgeyB0eXBlPzogdW5rbm93bjsgZGF0YT86IHVua25vd24gfVxyXG4gICAgY29uc3QgdHlwZSA9IHR5cGVvZiBzZWcudHlwZSA9PT0gJ3N0cmluZycgPyBzZWcudHlwZSA6ICcnXHJcbiAgICBjb25zdCBkYXRhID0gKHNlZy5kYXRhICYmIHR5cGVvZiBzZWcuZGF0YSA9PT0gJ29iamVjdCcgPyBzZWcuZGF0YSA6IHt9KSBhcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPlxyXG4gICAgaWYgKHR5cGUpIHNlZ3MucHVzaCh0eXBlKVxyXG4gICAgc3dpdGNoICh0eXBlKSB7XHJcbiAgICAgIGNhc2UgJ3RleHQnOlxyXG4gICAgICAgIHRleHRzLnB1c2goU3RyaW5nKGRhdGEudGV4dCA/PyAnJykpXHJcbiAgICAgICAgYnJlYWtcclxuICAgICAgY2FzZSAnYXQnOiB7XHJcbiAgICAgICAgY29uc3QgcXEgPSBTdHJpbmcoZGF0YS5xcSA/PyAnJylcclxuICAgICAgICBpZiAoc2VsZlVpbiAhPT0gJycgJiYgcXEgPT09IHNlbGZVaW4pIGF0Qm90ID0gdHJ1ZVxyXG4gICAgICAgIGVsc2UgdGV4dHMucHVzaChgQCR7U3RyaW5nKGRhdGEubmFtZSA/PyBxcSl9IGApXHJcbiAgICAgICAgYnJlYWtcclxuICAgICAgfVxyXG4gICAgICBjYXNlICdyZXBseSc6XHJcbiAgICAgICAgcmVwbHlUbyA9IFN0cmluZyhkYXRhLmlkID8/ICcnKSB8fCBudWxsXHJcbiAgICAgICAgYnJlYWtcclxuICAgICAgY2FzZSAnZmFjZSc6XHJcbiAgICAgICAgdGV4dHMucHVzaCgnW1x1ODg2OFx1NjBDNV0nKVxyXG4gICAgICAgIGJyZWFrXHJcbiAgICAgIGNhc2UgJ21mYWNlJzpcclxuICAgICAgICB0ZXh0cy5wdXNoKCdbXHU4ODY4XHU2MEM1XHU1MzA1XScpXHJcbiAgICAgICAgYnJlYWtcclxuICAgICAgY2FzZSAnaW1hZ2UnOlxyXG4gICAgICAgIHRleHRzLnB1c2goJ1tcdTU2RkVcdTcyNDddJylcclxuICAgICAgICBicmVha1xyXG4gICAgICBjYXNlICdyZWNvcmQnOlxyXG4gICAgICAgIHRleHRzLnB1c2goJ1tcdThCRURcdTk3RjNdJylcclxuICAgICAgICBicmVha1xyXG4gICAgICBjYXNlICd2aWRlbyc6XHJcbiAgICAgICAgdGV4dHMucHVzaCgnW1x1ODlDNlx1OTg5MV0nKVxyXG4gICAgICAgIGJyZWFrXHJcbiAgICAgIGNhc2UgJ2ZpbGUnOlxyXG4gICAgICAgIHRleHRzLnB1c2goYFtcdTY1ODdcdTRFRjYgJHtTdHJpbmcoZGF0YS5uYW1lID8/IGRhdGEuZmlsZSA/PyAnJyl9XWApXHJcbiAgICAgICAgYnJlYWtcclxuICAgICAgY2FzZSAnanNvbic6XHJcbiAgICAgIGNhc2UgJ3htbCc6XHJcbiAgICAgICAgdGV4dHMucHVzaCgnW1x1NTM2MVx1NzI0N1x1NkQ4OFx1NjA2Rl0nKVxyXG4gICAgICAgIGJyZWFrXHJcbiAgICAgIGNhc2UgJ3Bva2UnOlxyXG4gICAgICAgIHRleHRzLnB1c2goJ1tcdTYyMzNcdTRFMDBcdTYyMzNdJylcclxuICAgICAgICBicmVha1xyXG4gICAgICBjYXNlICdmb3J3YXJkJzpcclxuICAgICAgICB0ZXh0cy5wdXNoKCdbXHU1NDA4XHU1RTc2XHU4RjZDXHU1M0QxXScpXHJcbiAgICAgICAgYnJlYWtcclxuICAgICAgZGVmYXVsdDpcclxuICAgICAgICBicmVha1xyXG4gICAgfVxyXG4gIH1cclxuXHJcbiAgLy8gQCBcdTZCQjVcdTgxRUFcdTVFMjZcdTVDM0VcdTk2OEZcdTdBN0FcdTY4M0NcdUZGMENcdTcyNDdcdTZCQjVcdTk5OTZcdTVDM0VcdTUzQzhcdTVFMzhcdTY3MDlcdTdBN0FcdTY4M0NcdUZGMUFcdTU0MDhcdTVFNzZcdTU0MEVcdTYyOEFcdThGREVcdTdFRURcdTdBN0FcdTY4M0NcdTY1MzZcdTYyMTBcdTRFMDBcdTRFMkFcdUZGMENcdTkwN0ZcdTUxNERcdTMwMENAXHU2NzRFXHU1NkRCICBcdTRFMDBcdThENzdcdTMwMERcclxuICBjb25zdCB0ZXh0ID0gdGV4dHNcclxuICAgIC5qb2luKCcnKVxyXG4gICAgLnJlcGxhY2UoL1sgXFx0XXsyLH0vZywgJyAnKVxyXG4gICAgLnJlcGxhY2UoL1xccytcXG4vZywgJ1xcbicpXHJcbiAgICAudHJpbSgpXHJcbiAgcmV0dXJuIHsgdGV4dCwgc2VncywgYXRCb3QsIHJlcGx5VG8gfVxyXG59XHJcblxyXG4vKipcclxuICogXHU2MjhBIE9uZUJvdCBcdTUzOUZcdTU5Q0JcdTZEODhcdTYwNkZcdTVGNTJcdTRFMDBcdTUzMTZcdTYyMTAgZmVlZCBcdThCQjBcdTVGNTVcdTMwMDJcclxuICogXHU1QjlFXHU2NUY2XHU0RThCXHU0RUY2XHU0RTBFXHU1Mzg2XHU1M0YyXHU1NkRFXHU4ODY1XHU5MEZEXHU4RDcwXHU4RkQ5XHU0RTAwXHU0RUZEXHVGRjBDXHU0RkREXHU4QkMxXHU1RTQyXHU3QjQ5XHU5NTJFXHVGRjA4bWlkIC8gc2VxIC8gXHU1MTg1XHU1QkI5XHU1NEM4XHU1RTBDXHVGRjA5XHU1M0UzXHU1Rjg0XHU0RTAwXHU4MUY0XHUzMDAyXHJcbiAqIEBwYXJhbSBtc2cgXHU1MzlGXHU1OUNCXHU2RDg4XHU2MDZGXHUzMDAyXHJcbiAqIEBwYXJhbSBjaGF0SWQgXHU0RjFBXHU4QkREIGlkXHVGRjA4J2dyb3VwOjEyMycgfCAncHJpdmF0ZTo3ODknXHVGRjA5XHUzMDAyXHJcbiAqIEBwYXJhbSBiZiBcdTU2REVcdTg4NjVcdTUzOUZcdTU2RTBcdUZGMUJcdTVCOUVcdTY1RjZcdTZEODhcdTYwNkZcdTRGMjAgbnVsbFx1MzAwMlxyXG4gKiBAcGFyYW0gb3B0aW9ucy5zZWxmVWluIFx1NjczQVx1NTY2OFx1NEVCQSBRUSBcdTUzRjdcdUZGMENcdTc1MjhcdTY3NjVcdTUyMjRcdTVCOUEgYXRCb3RcdTMwMDJcclxuICogQHJldHVybnMgZmVlZCBcdThCQjBcdTVGNTVcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiB0b0ZlZWRSZWNvcmQoXHJcbiAgbXNnOiBIaXN0b3J5TXNnLFxyXG4gIGNoYXRJZDogc3RyaW5nLFxyXG4gIGJmOiBGZWVkUmVjb3JkWydiZiddLFxyXG4gIG9wdGlvbnM6IE5vcm1hbGl6ZU9wdGlvbnMgPSB7fSxcclxuKTogRmVlZFJlY29yZCB7XHJcbiAgY29uc3Qgc2VuZGVyID0gbXNnLnNlbmRlciA/PyB7fVxyXG4gIGNvbnN0IHVpZCA9IFN0cmluZyhzZW5kZXIudXNlcl9pZCA/PyBtc2cudXNlcl9pZCA/PyAnJylcclxuICBjb25zdCBtZXNzYWdlSWQgPSBtc2cubWVzc2FnZV9pZCA/PyBtc2cucmVhbF9pZFxyXG4gIGNvbnN0IG5vcm1hbGl6ZWQgPSBub3JtYWxpemVNZXNzYWdlKG1zZy5tZXNzYWdlID8/IG1zZy5yYXdfbWVzc2FnZSwgb3B0aW9ucy5zZWxmVWluID8/ICcnKVxyXG5cclxuICByZXR1cm4ge1xyXG4gICAgdjogMSxcclxuICAgIGNoYXRJZCxcclxuICAgIGtpbmQ6IGNoYXRJZC5zdGFydHNXaXRoKCdncm91cDonKSA/ICdncm91cCcgOiAncHJpdmF0ZScsXHJcbiAgICBtaWQ6IG1lc3NhZ2VJZCA9PT0gdW5kZWZpbmVkIHx8IG1lc3NhZ2VJZCA9PT0gbnVsbCB8fCBtZXNzYWdlSWQgPT09ICcnID8gbnVsbCA6IFN0cmluZyhtZXNzYWdlSWQpLFxyXG4gICAgc2VxOiBudW1iZXJPck51bGwobXNnLm1lc3NhZ2Vfc2VxKSxcclxuICAgIGF0OiB0b01pbGxpcyhtc2cudGltZSksXHJcbiAgICB1aWQsXHJcbiAgICBuaWNrOiBTdHJpbmcoc2VuZGVyLmNhcmQgfHwgc2VuZGVyLm5pY2tuYW1lIHx8IHVpZCksXHJcbiAgICByb2xlOiBTdHJpbmcoc2VuZGVyLnJvbGUgPz8gJycpLFxyXG4gICAgdGV4dDogbm9ybWFsaXplZC50ZXh0LFxyXG4gICAgc2Vnczogbm9ybWFsaXplZC5zZWdzLFxyXG4gICAgYXRCb3Q6IG5vcm1hbGl6ZWQuYXRCb3QsXHJcbiAgICByZXBseVRvOiBub3JtYWxpemVkLnJlcGx5VG8sXHJcbiAgICByZWNhbGxlZDogZmFsc2UsXHJcbiAgICBzcmM6IGJmID09PSBudWxsID8gJ2xpdmUnIDogJ2JhY2tmaWxsJyxcclxuICAgIGJmLFxyXG4gIH1cclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NEVDRVx1N0Y1MVx1NTE3M1x1NTRDRFx1NUU5NFx1OTFDQ1x1NTNENlx1NTFGQVx1NkQ4OFx1NjA2Rlx1NjU3MFx1N0VDNFx1RkYwOFx1NTE3Q1x1NUJCOSBkYXRhLm1lc3NhZ2VzIFx1NEUwRVx1OTg3Nlx1NUM0MiBtZXNzYWdlcyBcdTRFMjRcdTc5Q0RcdTUzMDVcdTZDRDVcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIGpzb24gXHU3RjUxXHU1MTczXHU1NENEXHU1RTk0XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NkQ4OFx1NjA2Rlx1NjU3MFx1N0VDNFx1RkYwOFx1OTc1RVx1NUJGOVx1OEM2MVx1Njc2MVx1NzZFRVx1NzZGNFx1NjNBNVx1NEUyMlx1NUYwM1x1RkYwOVx1MzAwMlxyXG4gKi9cclxuZnVuY3Rpb24gbWVzc2FnZXNPZihqc29uOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPik6IEhpc3RvcnlNc2dbXSB7XHJcbiAgY29uc3QgZGF0YSA9IGpzb24uZGF0YSAmJiB0eXBlb2YganNvbi5kYXRhID09PSAnb2JqZWN0JyA/IChqc29uLmRhdGEgYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj4pIDoge31cclxuICBjb25zdCBsaXN0ID0gZGF0YS5tZXNzYWdlcyA/PyBqc29uLm1lc3NhZ2VzXHJcbiAgcmV0dXJuIEFycmF5LmlzQXJyYXkobGlzdCkgPyBsaXN0LmZpbHRlcigoaXRlbSk6IGl0ZW0gaXMgSGlzdG9yeU1zZyA9PiBCb29sZWFuKGl0ZW0pICYmIHR5cGVvZiBpdGVtID09PSAnb2JqZWN0JykgOiBbXVxyXG59XHJcblxyXG4vKipcclxuICogXHU2MkM5XHU0RTAwXHU5ODc1XHU1Mzg2XHU1M0YyXHU2RDg4XHU2MDZGXHVGRjA4XHU3RkE0IC8gXHU3OUMxXHU4MDRBXHU1MTcxXHU3NTI4XHVGRjA5XHUzMDAyXHJcbiAqIEBwYXJhbSBlbmRwb2ludCBcdTdGNTFcdTUxNzNcdTU3MzBcdTU3NDBcdTMwMDJcclxuICogQHBhcmFtIGFjdGlvbiBcdTUyQThcdTRGNUNcdTU0MERcdTMwMDJcclxuICogQHBhcmFtIGlkRmllbGQgXHU0RjFBXHU4QkREIGlkIFx1NzY4NFx1NUI1N1x1NkJCNVx1NTQwRFx1RkYwOGdyb3VwX2lkIC8gdXNlcl9pZFx1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gaWQgXHU0RjFBXHU4QkREXHU1M0Y3XHUzMDAyXHJcbiAqIEBwYXJhbSBvcHRzIFx1N0ZGQlx1OTg3NVx1NEUwRVx1OEQ4NVx1NjVGNlx1NTNDMlx1NjU3MFx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTUzOUZcdTU5Q0JcdTZEODhcdTYwNkZcdTY1NzBcdTdFQzRcdUZGMUJcdTU5MzFcdThEMjVcdTYyOUJcdTk1MTlcdUZGMDhcdTk1MTlcdThCRUZcdTRGRTFcdTYwNkZcdTU0MkJcdTUzOUZcdTU2RTBcdUZGMDlcdUZGMENcdTRFMERcdTkxQ0RcdThCRDVcdTMwMDJcclxuICovXHJcbmFzeW5jIGZ1bmN0aW9uIGZldGNoSGlzdG9yeShcclxuICBlbmRwb2ludDogT25lQm90RW5kcG9pbnQsXHJcbiAgYWN0aW9uOiBzdHJpbmcsXHJcbiAgaWRGaWVsZDogJ2dyb3VwX2lkJyB8ICd1c2VyX2lkJyxcclxuICBpZDogc3RyaW5nLFxyXG4gIG9wdHM6IEhpc3RvcnlPcHRpb25zLFxyXG4pOiBQcm9taXNlPEhpc3RvcnlNc2dbXT4ge1xyXG4gIGlmICghZW5kcG9pbnQuaHR0cFVybCkgdGhyb3cgbmV3IEVycm9yKCdcdTZDQTFcdTY3MDkgT25lQm90IEhUVFAgXHU1NzMwXHU1NzQwXHVGRjFBXHU4QkY3XHU1MTQ4XHU1NzI4IFNub3dMdW1hIFx1NjNBN1x1NTIzNlx1NTNGMFx1OTFDQ1x1NUYwMFx1NEUwMFx1NEUyQSBIVFRQIFx1NjcwRFx1NTJBMScpXHJcbiAgY29uc3QgbnVtZXJpYyA9IE51bWJlcihTdHJpbmcoaWQgfHwgJycpLnRyaW0oKSlcclxuICBpZiAoIU51bWJlci5pc0ludGVnZXIobnVtZXJpYykgfHwgbnVtZXJpYyA8PSAwKSB0aHJvdyBuZXcgRXJyb3IoYCR7aWRGaWVsZH0gXHU0RTBEXHU1NDA4XHU2Q0Q1XHVGRjFBJHtpZH1gKVxyXG5cclxuICBjb25zdCBwYXlsb2FkOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiA9IHsgW2lkRmllbGRdOiBudW1lcmljLCBjb3VudDogb3B0cy5jb3VudCA/PyA1MCB9XHJcbiAgaWYgKG9wdHMuc2VxICE9PSB1bmRlZmluZWQpIHBheWxvYWQubWVzc2FnZV9zZXEgPSBvcHRzLnNlcVxyXG5cclxuICBsZXQganNvbjogUmVjb3JkPHN0cmluZywgdW5rbm93bj5cclxuICB0cnkge1xyXG4gICAganNvbiA9IGF3YWl0IGNhbGxBY3Rpb24oZW5kcG9pbnQsIGFjdGlvbiwgcGF5bG9hZCwgb3B0cy50aW1lb3V0TXMgPz8gODAwMClcclxuICB9IGNhdGNoIChlcnJvcikge1xyXG4gICAgdGhyb3cgbmV3IEVycm9yKGAke2FjdGlvbn0gXHU4QkY3XHU2QzQyXHU1OTMxXHU4RDI1XHVGRjFBJHtlcnJvckRldGFpbChlcnJvcil9YClcclxuICB9XHJcbiAgaWYgKCEoanNvbi5zdGF0dXMgPT09ICdvaycgfHwganNvbi5yZXRjb2RlID09PSAwKSkgdGhyb3cgbmV3IEVycm9yKGAke2FjdGlvbn0gXHU1OTMxXHU4RDI1XHVGRjFBJHtmYWlsVGV4dChqc29uKX1gKVxyXG4gIHJldHVybiBtZXNzYWdlc09mKGpzb24pXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTYyQzlcdTdGQTRcdTgwNEFcdTUzODZcdTUzRjJcdTMwMDJcclxuICogQHBhcmFtIGVuZHBvaW50IFx1N0Y1MVx1NTE3M1x1NTczMFx1NTc0MFx1MzAwMlxyXG4gKiBAcGFyYW0gZ3JvdXBJZCBcdTdGQTRcdTUzRjdcdTMwMDJcclxuICogQHBhcmFtIG9wdHMgXHU3RkZCXHU5ODc1XHU0RTBFXHU4RDg1XHU2NUY2XHU1M0MyXHU2NTcwXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NTM5Rlx1NTlDQlx1NkQ4OFx1NjA2Rlx1NjU3MFx1N0VDNFx1RkYwOFx1N0Y1MVx1NTE3M1x1N0VEOVx1NzY4NFx1OTg3QVx1NUU4Rlx1RkYwQ1x1OTAxQVx1NUUzOFx1NjMwOVx1NjVGNlx1OTVGNFx1NTM0N1x1NUU4Rlx1RkYwOVx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGFzeW5jIGZ1bmN0aW9uIGZldGNoR3JvdXBIaXN0b3J5KFxyXG4gIGVuZHBvaW50OiBPbmVCb3RFbmRwb2ludCxcclxuICBncm91cElkOiBzdHJpbmcsXHJcbiAgb3B0czogSGlzdG9yeU9wdGlvbnMgPSB7fSxcclxuKTogUHJvbWlzZTxIaXN0b3J5TXNnW10+IHtcclxuICByZXR1cm4gZmV0Y2hIaXN0b3J5KGVuZHBvaW50LCAnZ2V0X2dyb3VwX21zZ19oaXN0b3J5JywgJ2dyb3VwX2lkJywgZ3JvdXBJZCwgb3B0cylcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NjJDOVx1NzlDMVx1ODA0QVx1NTM4Nlx1NTNGMlx1MzAwMlxyXG4gKiBAcGFyYW0gZW5kcG9pbnQgXHU3RjUxXHU1MTczXHU1NzMwXHU1NzQwXHUzMDAyXHJcbiAqIEBwYXJhbSB1c2VySWQgXHU1QkY5XHU2NUI5IFFRIFx1NTNGN1x1MzAwMlxyXG4gKiBAcGFyYW0gb3B0cyBcdTdGRkJcdTk4NzVcdTRFMEVcdThEODVcdTY1RjZcdTUzQzJcdTY1NzBcdTMwMDJcclxuICogQHJldHVybnMgXHU1MzlGXHU1OUNCXHU2RDg4XHU2MDZGXHU2NTcwXHU3RUM0XHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgYXN5bmMgZnVuY3Rpb24gZmV0Y2hGcmllbmRIaXN0b3J5KFxyXG4gIGVuZHBvaW50OiBPbmVCb3RFbmRwb2ludCxcclxuICB1c2VySWQ6IHN0cmluZyxcclxuICBvcHRzOiBIaXN0b3J5T3B0aW9ucyA9IHt9LFxyXG4pOiBQcm9taXNlPEhpc3RvcnlNc2dbXT4ge1xyXG4gIHJldHVybiBmZXRjaEhpc3RvcnkoZW5kcG9pbnQsICdnZXRfZnJpZW5kX21zZ19oaXN0b3J5JywgJ3VzZXJfaWQnLCB1c2VySWQsIG9wdHMpXHJcbn1cclxuIiwgIi8vIEx1bWEgXHUwMEI3IFx1NTZERVx1ODg2NSB3b3JrZXJcdUZGMUFcdTYyOEFcdTdGNTFcdTUxNzNcdTUzODZcdTUzRjJcdTg4NjVcdThGREIgZmVlZFx1RkYwQ1x1NUU3Nlx1NjI4QVx1MzAwQ1x1ODg2NVx1NTIzMFx1NTRFQVx1MzAwRFx1MzAwQ1x1ODg2NVx1NEUwRFx1NTIzMFx1NTRFQVx1MzAwRFx1OEJCMFx1NEUwQlx1Njc2NVxyXG4vL1xyXG4vLyBcdThCQkVcdThCQTFcdTg5QzFcdTMwMEFRUSBcdTZEODhcdTYwNkZcdTYzQTVcdTY1MzZcdTRFMEVcdTVCNThcdTUwQThcdTY3M0FcdTUyMzZcdTMwMEJcdTAwQTdcdTU2REIgLyBcdTAwQTdcdTRFOTRcdUZGMUFcclxuLy8gICAtIFx1NTE2OFx1NUM0MFx1NTM1NSB3b3JrZXJcdUZGMENGSUZPIFx1NEUzMlx1ODg0Q1x1RkYwQ1x1NEUwMFx1NEUyQVx1NEYxQVx1OEJERFx1NjJDOVx1NUI4Q1x1NTE4RFx1NEUwQlx1NEUwMFx1NEUyQVx1RkYwOFx1OTY1MFx1OTAxRlx1OTc2MFx1NkNFOFx1NTE2NVx1NzY4NCBzbGVlcFx1RkYwQ1x1NkQ0Qlx1OEJENVx1NEUwRFx1NzcxRlx1N0I0OVx1RkYwOVx1RkYxQlxyXG4vLyAgIC0gXHU0RUNFXHU2NzAwXHU2NUIwXHU1RjgwXHU1NkRFXHU3RkZCXHU5ODc1XHVGRjBDXHU3NkY0XHU1MjMwXHU1NDdEXHU0RTJEXHU2RTM4XHU2ODA3IGxhc3RNaWQgLyBcdTdGRkJcdTUyMzBcdTU5MzQgLyBcdThGQkVcdTRFMEFcdTk2NTBcdUZGMUJcclxuLy8gICAtIFx1NTQ3RFx1NEUyRFx1NkUzOFx1NjgwNyBcdTIxOTIgXHU1MDVDXHU2QjYyXHU3RkZCXHU5ODc1XHVGRjFCXHU3RkZCXHU1MjMwXHU1OTM0XHU2NzJBXHU1NDdEXHU0RTJEIC8gXHU4RDg1XHU0RTBBXHU5NjUwIFx1MjE5MiBcdThCQjAgZ2Fwcy5qc29uXHVGRjBDXHU1NkRFXHU3QjU0XHUzMDBDXHU0RTNBXHU0RUMwXHU0RTQ4XHU2NkY0XHU2NUU5XHU3Njg0XHU2Q0ExXHU2NzA5XHU0RTg2XHUzMDBEXHVGRjFCXHJcbi8vICAgLSBcdTYyQzlcdTUyMzBcdTc2ODRcdTZEODhcdTYwNkZcdTdFREZcdTRFMDBcdThENzAgdG9GZWVkUmVjb3JkICsgZmVlZC5hcHBlbmRJZkFic2VudFx1RkYwQ1x1NEUwRSBsaXZlIFx1NkQ0MVx1OTc2MFx1NUU0Mlx1N0I0OVx1OTUyRVx1ODFFQVx1NzEzNlx1OTFDRFx1NTNFMFx1NTNCQlx1OTFDRFx1RkYxQlxyXG4vLyAgIC0gXHU2N0QwXHU5ODc1XHU1OTMxXHU4RDI1XHU1M0VBXHU4QkIwXHU2NUU1XHU1RkQ3XHUzMDAxXHU0RTBEXHU4MUVBXHU1MkE4XHU5MUNEXHU4QkQ1XHVGRjBDXHU3RUU3XHU3RUVEXHU0RTBCXHU0RTAwXHU0RTJBXHU0RjFBXHU4QkREXHVGRjA4XHU5NTE5XHU4QkVGXHU4QkExXHU2NTcwXHU0RTBFXHU5MUNEXHU4QkQ1XHU3NTU5XHU3RUQ5XHU3QjU2XHU3NTY1XHU1QzQyXHVGRjA5XHUzMDAyXHJcblxyXG5pbXBvcnQgdHlwZSB7IExvZ1NpbmsgfSBmcm9tICcuLi9jb3JlL2xvZ2dlci5qcydcclxuaW1wb3J0IHsgdG9GZWVkUmVjb3JkLCB0eXBlIEhpc3RvcnlNc2cgfSBmcm9tICcuL2hpc3RvcnkuanMnXHJcbmltcG9ydCB0eXBlIHsgRmVlZCB9IGZyb20gJy4vZmVlZC5qcydcclxuaW1wb3J0IHR5cGUgeyBDdXJzb3JTdG9yZSwgR2FwU3RvcmUgfSBmcm9tICcuL2N1cnNvcnMuanMnXHJcbmltcG9ydCB0eXBlIHsgQ3Vyc29yLCBGZWVkUmVjb3JkIH0gZnJvbSAnLi90eXBlcy5qcydcclxuXHJcbi8qKiBcdTU2REVcdTg4NjVcdTUzOUZcdTU2RTBcdUZGMUFcdTk5OTZcdTZCMjFcdTYzODhcdTRFODggLyBcdTVGMDBcdTY3M0FcdTg4NjVcdTlGNTAgLyBcdTkxQ0RcdThGREVcdTg4NjVcdTlGNTBcdTMwMDIgKi9cclxuZXhwb3J0IHR5cGUgQmFja2ZpbGxSZWFzb24gPSAnZ3JhbnQnIHwgJ3Jlc3RhcnQnIHwgJ3JlY29ubmVjdCdcclxuXHJcbi8qKiBcdTU2REVcdTg4NjVcdThGREJcdTVFQTZcdUZGMUFcdTk3NjJcdTY3N0ZcdTRFMEFcdTc2ODRcdTMwMENcdTZCNjNcdTU3MjhcdTU0MENcdTZCNjVcdTUzODZcdTUzRjJcdUZGMUFkb25lL3RvdGFsXHUzMDBEXHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgQmFja2ZpbGxQcm9ncmVzcyB7XHJcbiAgLyoqIFx1NEYxQVx1OEJERCBpZFx1MzAwMiAqL1xyXG4gIGNoYXRJZDogc3RyaW5nXHJcbiAgLyoqIFx1NURGMlx1NTE2NVx1NUU5M1x1Njc2MVx1NjU3MFx1MzAwMiAqL1xyXG4gIGRvbmU6IG51bWJlclxyXG4gIC8qKiBcdTY3MkNcdTZCMjFcdTRFMEFcdTk2NTBcdUZGMDhcdTYwM0JcdTY3NjFcdTY1NzBcdUZGMDlcdTMwMDIgKi9cclxuICB0b3RhbDogbnVtYmVyXHJcbn1cclxuXHJcbi8qKiBcdTU2REVcdTg4NjVcdTRGNUNcdTRFMUFcdTdFRDNcdTY3NUZcdTc2ODRcdTkwMUFcdTc3RTVcdUZGMUFcdTYyMTBcdTUyOUZcdTRFMEVcdTU0MjZcdTkwRkRcdTUzRDFcdTRFMDBcdTZCMjFcdUZGMENcdTg4QzVcdTkxNERcdTVDNDJcdTc1MjhcdTVCODNcdTZFMDVcdThGREJcdTVFQTZcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBCYWNrZmlsbERvbmUge1xyXG4gIC8qKiBcdTRGMUFcdThCREQgaWRcdTMwMDIgKi9cclxuICBjaGF0SWQ6IHN0cmluZ1xyXG4gIC8qKiBcdTU2REVcdTg4NjVcdTUzOUZcdTU2RTBcdTMwMDIgKi9cclxuICByZWFzb246IEJhY2tmaWxsUmVhc29uXHJcbiAgLyoqIFx1NjcyQ1x1NkIyMVx1NEY1Q1x1NEUxQVx1NjYyRlx1NTQyNlx1NTZFMFx1NUYwMlx1NUUzOFx1NjNEMFx1NTI0RFx1N0VEM1x1Njc1Rlx1RkYwOFx1N0ZGQlx1OTg3NVx1NTkzMVx1OEQyNVx1NEUwRFx1N0I5N1x1NUYwMlx1NUUzOFx1RkYwQ1x1NTNFQVx1NjcwOVx1NjEwRlx1NTkxNlx1NjI0RFx1NEUzQSB0cnVlXHVGRjA5XHUzMDAyICovXHJcbiAgZXJyb3I6IGJvb2xlYW5cclxufVxyXG5cclxuLyoqIFx1NTZERVx1ODg2NSB3b3JrZXIgXHU1MUZBXHU1M0UzXHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgQmFja2ZpbGxXb3JrZXIge1xyXG4gIC8qKiBcdTUxNjVcdTk2MUZcdTRFMDBcdTZCMjFcdTU2REVcdTg4NjVcdUZGMUJcdTRFMzJcdTg4NENcdTYyNjdcdTg4NENcdUZGMENcdThDMDNcdTc1MjhcdTUzNzNcdThGRDRcdTU2REVcdTMwMDIgKi9cclxuICBlbnF1ZXVlKGpvYjogeyBjaGF0SWQ6IHN0cmluZzsgcmVhc29uOiBCYWNrZmlsbFJlYXNvbiB9KTogdm9pZFxyXG4gIC8qKiBcdTZDRThcdTUxOENcdThGREJcdTVFQTZcdTU2REVcdThDMDNcdUZGMDhcdTUzRUZcdTU5MUFcdTZCMjFcdTZDRThcdTUxOENcdUZGMDlcdTMwMDIgKi9cclxuICBvblByb2dyZXNzKGNiOiAocHJvZ3Jlc3M6IEJhY2tmaWxsUHJvZ3Jlc3MpID0+IHZvaWQpOiB2b2lkXHJcbiAgLyoqIFx1NkNFOFx1NTE4Q1x1NEY1Q1x1NEUxQVx1N0VEM1x1Njc1Rlx1NTZERVx1OEMwM1x1RkYwOFx1NTNFRlx1NTkxQVx1NkIyMVx1NkNFOFx1NTE4Q1x1RkYwOVx1RkYwQ1x1NzUyOFx1Njc2NVx1NjI4QVx1MzAwQ1x1NkI2M1x1NTcyOFx1NTQwQ1x1NkI2NVx1MzAwRFx1NkUwNVx1NjM4OVx1MzAwMiAqL1xyXG4gIG9uRG9uZShjYjogKGRvbmU6IEJhY2tmaWxsRG9uZSkgPT4gdm9pZCk6IHZvaWRcclxuICAvKiogXHU3QjQ5XHU5NjFGXHU1MjE3XHU5MUNDXHU2MjQwXHU2NzA5XHU0RjVDXHU0RTFBXHU4REQxXHU1QjhDXHVGRjA4XHU2RDRCXHU4QkQ1XHU0RTBFXHU1Mzc4XHU4RjdEXHU2NUY2XHU3NTI4XHVGRjA5XHUzMDAyICovXHJcbiAgaWRsZSgpOiBQcm9taXNlPHZvaWQ+XHJcbn1cclxuXHJcbi8qKiBcdTYyNTNcdTVGMDBcdTU2REVcdTg4NjUgd29ya2VyIFx1OTcwMFx1ODk4MVx1NzY4NFx1NEY5RFx1OEQ1Nlx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIEJhY2tmaWxsT3B0aW9ucyB7XHJcbiAgLyoqIGZlZWRcdUZGMUFcdTU2REVcdTg4NjVcdTdFRDNcdTY3OUNcdTg0M0RcdTUyMzBcdThGRDlcdTkxQ0NcdTMwMDIgKi9cclxuICBmZWVkOiBGZWVkXHJcbiAgLyoqIFx1NkUzOFx1NjgwN1x1RkYxQVx1NTFCM1x1NUI5QVx1NEVDRVx1NTRFQVx1NjNBNVx1NEUwQVx1MzAwMVx1ODg2NVx1NUI4Q1x1NTE5OVx1NTZERVx1MzAwMiAqL1xyXG4gIGN1cnNvcnM6IEN1cnNvclN0b3JlXHJcbiAgLyoqIFx1N0YzQVx1NTNFM1x1RkYxQVx1ODg2NVx1NEUwRFx1NTIzMFx1NzY4NFx1OTBFOFx1NTIwNlx1NzU1OVx1NzVENVx1MzAwMiAqL1xyXG4gIGdhcHM6IEdhcFN0b3JlXHJcbiAgLyoqIFx1NjJDOVx1NEUwMFx1OTg3NVx1NTM4Nlx1NTNGMlx1RkYxQnNlcSBcdTRFM0EgdW5kZWZpbmVkIFx1ODg2OFx1NzkzQVx1MzAwQ1x1NjcwMFx1NjVCMFx1NEUwMFx1OTg3NVx1MzAwRFx1MzAwMiAqL1xyXG4gIGZldGNoOiAoY2hhdElkOiBzdHJpbmcsIHBhZ2U6IHsgc2VxPzogbnVtYmVyOyBjb3VudDogbnVtYmVyIH0pID0+IFByb21pc2U8SGlzdG9yeU1zZ1tdPlxyXG4gIC8qKiBcdTZCQ0ZcdTc5Q0RcdTUzOUZcdTU2RTBcdTc2ODRcdTZCMjFcdTY1NzBcdTRFMEFcdTk2NTBcdUZGMENcdTlFRDhcdThCQTRcdTkxNEQgNTAwIC8gMjAwIC8gNTBcdTMwMDIgKi9cclxuICBsaW1pdHM6IFJlY29yZDxCYWNrZmlsbFJlYXNvbiwgbnVtYmVyPlxyXG4gIC8qKiBcdTUzNTVcdTk4NzVcdTY3NjFcdTY1NzBcdUZGMENcdTlFRDhcdThCQTQgNTBcdTMwMDIgKi9cclxuICBwYWdlU2l6ZT86IG51bWJlclxyXG4gIC8qKiBcdTc2RjhcdTkwQkJcdTRFMjRcdTZCMjFcdThCRjdcdTZDNDJcdTRFNEJcdTk1RjRcdTc2ODRcdTdCNDlcdTVGODVcdUZGMENcdTlFRDhcdThCQTQgNTAwbXNcdTMwMDIgKi9cclxuICByZXF1ZXN0SW50ZXJ2YWxNcz86IG51bWJlclxyXG4gIC8qKiBcdTdCNDlcdTVGODVcdTVCOUVcdTczQjBcdUZGMUJcdTZENEJcdThCRDVcdTZDRThcdTUxNjVcdTMwMENcdTUzRUFcdTYzQThcdThGREJcdTUwNDdcdTY1RjZcdTk0OUZcdTMwMERcdTc2ODRcdTcyNDhcdTY3MkNcdTMwMDIgKi9cclxuICBzbGVlcD86IChtczogbnVtYmVyKSA9PiBQcm9taXNlPHZvaWQ+XHJcbiAgLyoqIFx1NTNENlx1NUY1M1x1NTI0RFx1NjVGNlx1NTIzQlx1RkYwQ1x1OUVEOFx1OEJBNCBEYXRlLm5vd1x1RkYxQlx1NkQ0Qlx1OEJENVx1NkNFOFx1NTE2NVx1NTA0N1x1NjVGNlx1OTQ5Rlx1MzAwMiAqL1xyXG4gIG5vdz86ICgpID0+IG51bWJlclxyXG4gIC8qKiBcdTY3M0FcdTU2NjhcdTRFQkEgUVEgXHU1M0Y3XHVGRjFBXHU1RjUyXHU0RTAwXHU1MzE2XHU2NUY2XHU1MjI0XHU1QjlBIGF0Qm90XHUzMDAyICovXHJcbiAgc2VsZlVpbj86IHN0cmluZ1xyXG4gIC8qKiBcdTY1RTVcdTVGRDdcdTUxRkFcdTUzRTNcdUZGMUFcdTUzNTVcdTk4NzVcdTU5MzFcdThEMjVcdTMwMDFcdTRGNUNcdTRFMUFcdTU5MzFcdThEMjVcdTY1RjZcdTU0NEFcdThCNjZcdTMwMDIgKi9cclxuICBsb2c/OiBMb2dTaW5rXHJcbn1cclxuXHJcbi8qKiBcdTdGM0FcdTUzRTNcdTUzOUZcdTU2RTBcdTY1ODdcdTY4NDhcdUZGMDhcdTk3NjJcdTY3N0ZcdTRFMEVcdTZENEJcdThCRDVcdTkwRkRcdTYzMDlcdThGRDlcdTRFMDlcdTRFMkFcdTVCNTdcdTdCMjZcdTRFMzJcdTY1QURcdThBMDBcdUZGMDlcdTMwMDIgKi9cclxuY29uc3QgR0FQX1JFQVNPTiA9IHtcclxuICAvKiogXHU4RkJFXHU1MjMwXHU2QjIxXHU2NTcwXHU0RTBBXHU5NjUwXHVGRjBDXHU2NkY0XHU2NUU5XHU3Njg0XHU2Q0ExXHU2MkM5XHUzMDAyICovXHJcbiAgbGltaXQ6ICdcdThEODVcdTRFMEFcdTk2NTAnLFxyXG4gIC8qKiBcdTY3MDlcdTZFMzhcdTY4MDdcdTRGNDZcdTdGRkJcdTUyMzBcdTU5MzRcdTRFNUZcdTZDQTFcdTU0N0RcdTRFMkRcdUZGMENcdThCRjRcdTY2MEVcdTRFMkRcdTk1RjRcdTY3MDlcdTY1QURcdTVDNDJcdTMwMDIgKi9cclxuICBjdXJzb3JNaXNzOiAnXHU1NkRFXHU2RUFGXHU0RTBEXHU1MjMwXHU2RTM4XHU2ODA3JyxcclxuICAvKiogXHU5OTk2XHU2QjIxXHU2Mzg4XHU0RTg4XHU2Q0ExXHU2NzA5XHU2RTM4XHU2ODA3XHVGRjBDXHU3RkZCXHU1MjMwXHU3RjUxXHU1MTczXHU1QzNEXHU1OTM0XHU0RTNBXHU2QjYyXHUzMDAyICovXHJcbiAgZ3JhbnRFbmQ6ICdncmFudFx1NTZERVx1ODg2NVx1NTIzMFx1NTkzNCcsXHJcbiAgLyoqIFx1NUYwMFx1NjczQSAvIFx1OTFDRFx1OEZERVx1NjVGNlx1NkNBMVx1NjcwOVx1NkUzOFx1NjgwN1x1RkYwQ1x1N0ZGQlx1NTIzMFx1N0Y1MVx1NTE3M1x1NUMzRFx1NTkzNFx1NEUzQVx1NkI2Mlx1MzAwMiAqL1xyXG4gIHN0YXJ0RW5kOiAnXHU1NDJGXHU1MkE4XHU1NkRFXHU4ODY1XHU1MjMwXHU1OTM0JyxcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NzcxRlx1N0I0OVx1NUY4NVx1RkYxQVx1NzUxRlx1NEVBN1x1NzNBRlx1NTg4M1x1NzUyOFx1RkYwQ1x1NkQ0Qlx1OEJENVx1NEUwMFx1NUY4Qlx1NkNFOFx1NTE2NVx1NTA0N1x1NzY4NFx1MzAwMlxyXG4gKiBAcGFyYW0gbXMgXHU2QkVCXHU3OUQyXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NTIzMFx1NzBCOVx1NTQwRSByZXNvbHZlXHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiByZWFsU2xlZXAobXM6IG51bWJlcik6IFByb21pc2U8dm9pZD4ge1xyXG4gIHJldHVybiBuZXcgUHJvbWlzZSgocmVzb2x2ZSkgPT4gc2V0VGltZW91dChyZXNvbHZlLCBtcykpXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTRFQ0VcdTRFMDBcdTk4NzVcdTUzOUZcdTU5Q0JcdTZEODhcdTYwNkZcdTkxQ0NcdTUzRDZcdTdGRkJcdTk4NzVcdTk1MUFcdTcwQjlcdUZGMDhcdTY3MkNcdTk4NzVcdTY3MDBcdTY1RTlcdTRFMDBcdTY3NjFcdTc2ODQgbWVzc2FnZV9zZXFcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIHBhZ2UgXHU2NzJDXHU5ODc1XHU2RDg4XHU2MDZGXHVGRjA4XHU3RjUxXHU1MTczXHU0RTAwXHU4MjJDXHU2MzA5XHU2NUY2XHU5NUY0XHU1MzQ3XHU1RThGXHVGRjA5XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1OTUxQVx1NzBCOSBzZXFcdUZGMUJcdTYyRkZcdTRFMERcdTUyMzBcdThGRDRcdTU2REUgbnVsbFx1MzAwMlxyXG4gKi9cclxuZnVuY3Rpb24gb2xkZXN0U2VxKHBhZ2U6IEhpc3RvcnlNc2dbXSk6IG51bWJlciB8IG51bGwge1xyXG4gIGNvbnN0IGZpcnN0ID0gcGFnZVswXVxyXG4gIGNvbnN0IHZhbHVlID0gZmlyc3Q/Lm1lc3NhZ2Vfc2VxXHJcbiAgY29uc3QgcGFyc2VkID1cclxuICAgIHR5cGVvZiB2YWx1ZSA9PT0gJ251bWJlcicgPyB2YWx1ZSA6IHR5cGVvZiB2YWx1ZSA9PT0gJ3N0cmluZycgJiYgdmFsdWUgIT09ICcnID8gTnVtYmVyKHZhbHVlKSA6IE51bWJlci5OYU5cclxuICByZXR1cm4gTnVtYmVyLmlzRmluaXRlKHBhcnNlZCkgPyBwYXJzZWQgOiBudWxsXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTUyMUJcdTVFRkFcdTU2REVcdTg4NjUgd29ya2VyXHVGRjFBXHU1M0VBXHU2NzA5XHU0RTAwXHU2NzYxXHU2MjY3XHU4ODRDXHU5NEZFXHVGRjBDXHU1MTY1XHU5NjFGXHU1MzczXHU2MzkyXHU5NjFGXHUzMDAyXHJcbiAqIEBwYXJhbSBvcHRpb25zIFx1ODlDMSBCYWNrZmlsbE9wdGlvbnNcdTMwMDJcclxuICogQHJldHVybnMgXHU1NkRFXHU4ODY1IHdvcmtlclx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIGNyZWF0ZUJhY2tmaWxsV29ya2VyKG9wdGlvbnM6IEJhY2tmaWxsT3B0aW9ucyk6IEJhY2tmaWxsV29ya2VyIHtcclxuICBjb25zdCB7XHJcbiAgICBmZWVkLFxyXG4gICAgY3Vyc29ycyxcclxuICAgIGdhcHMsXHJcbiAgICBmZXRjaDogZmV0Y2hQYWdlLFxyXG4gICAgbGltaXRzLFxyXG4gICAgcGFnZVNpemUgPSA1MCxcclxuICAgIHJlcXVlc3RJbnRlcnZhbE1zID0gNTAwLFxyXG4gICAgc2xlZXAgPSByZWFsU2xlZXAsXHJcbiAgICBub3cgPSBEYXRlLm5vdyxcclxuICAgIHNlbGZVaW4gPSAnJyxcclxuICAgIGxvZyxcclxuICB9ID0gb3B0aW9uc1xyXG5cclxuICAvKiogXHU0RTMyXHU4ODRDXHU2MjY3XHU4ODRDXHU5NEZFXHVGRjFBXHU2MjQwXHU2NzA5XHU0RjVDXHU0RTFBXHU2MzkyXHU1NzI4XHU4RkQ5XHU0RTAwXHU2NzYxXHU5NEZFXHU0RTBBXHUzMDAyICovXHJcbiAgbGV0IHRhaWw6IFByb21pc2U8dm9pZD4gPSBQcm9taXNlLnJlc29sdmUoKVxyXG4gIC8qKiBcdTUxNjhcdTVDNDBcdTVERjJcdTUzRDFcdTUxRkFcdTc2ODRcdThCRjdcdTZDNDJcdTY1NzBcdUZGMUFcdTUzRUFcdTY3MDlcdTVCODNcdTRFM0EgMCBcdTY1RjZcdTdCMkNcdTRFMDBcdTk4NzVcdTdBQ0JcdTUyM0JcdTUzRDFcdUZGMENcdTRFNEJcdTU0MEVcdTZCQ0ZcdTk4NzVcdTUxNDhcdTdCNDlcdTRFMDBcdTZCMjFcdTMwMDIgKi9cclxuICBsZXQgcmVxdWVzdHMgPSAwXHJcbiAgLyoqIFx1OEZEQlx1NUVBNlx1NTZERVx1OEMwM1x1NTIxN1x1ODg2OFx1MzAwMiAqL1xyXG4gIGNvbnN0IHByb2dyZXNzQ2JzOiBBcnJheTwocHJvZ3Jlc3M6IEJhY2tmaWxsUHJvZ3Jlc3MpID0+IHZvaWQ+ID0gW11cclxuICAvKiogXHU0RjVDXHU0RTFBXHU3RUQzXHU2NzVGXHU1NkRFXHU4QzAzXHU1MjE3XHU4ODY4XHUzMDAyICovXHJcbiAgY29uc3QgZG9uZUNiczogQXJyYXk8KGRvbmU6IEJhY2tmaWxsRG9uZSkgPT4gdm9pZD4gPSBbXVxyXG5cclxuICAvKipcclxuICAgKiBcdTVFN0ZcdTY0QURcdThGREJcdTVFQTZcdTdFRDlcdTYyNDBcdTY3MDlcdTZDRThcdTUxOENcdTY1QjlcdUZGMUJcdTU2REVcdThDMDNcdTc1MjhcdTVCODNcdTgxRUFcdTVERjFcdTUxRkFcdTk1MTlcdTRFNUZcdTRFMERcdTgwRkRcdTVFMjZcdTVEMjkgd29ya2VyXHUzMDAyXHJcbiAgICogQHBhcmFtIHByb2dyZXNzIFx1OEZEQlx1NUVBNlx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIGVtaXQocHJvZ3Jlc3M6IEJhY2tmaWxsUHJvZ3Jlc3MpOiB2b2lkIHtcclxuICAgIGZvciAoY29uc3QgY2Igb2YgcHJvZ3Jlc3NDYnMpIHtcclxuICAgICAgdHJ5IHtcclxuICAgICAgICBjYihwcm9ncmVzcylcclxuICAgICAgfSBjYXRjaCAoZXJyb3IpIHtcclxuICAgICAgICBsb2c/Lndhcm4oYFx1NTZERVx1ODg2NVx1OEZEQlx1NUVBNlx1NTZERVx1OEMwM1x1NUYwMlx1NUUzOFx1RkYxQSR7ZXJyb3IgaW5zdGFuY2VvZiBFcnJvciA/IGVycm9yLm1lc3NhZ2UgOiBTdHJpbmcoZXJyb3IpfWApXHJcbiAgICAgIH1cclxuICAgIH1cclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NUU3Rlx1NjRBRFx1NEY1Q1x1NEUxQVx1N0VEM1x1Njc1Rlx1RkYxQlx1NTQwQ1x1NjgzN1x1NEUwRFx1NTE0MVx1OEJCOFx1NTZERVx1OEMwM1x1NUYwMlx1NUUzOFx1NUY3MVx1NTRDRFx1OTYxRlx1NTIxN1x1MzAwMlxyXG4gICAqIEBwYXJhbSBkb25lIFx1N0VEM1x1Njc1Rlx1NEZFMVx1NjA2Rlx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIGVtaXREb25lKGRvbmU6IEJhY2tmaWxsRG9uZSk6IHZvaWQge1xyXG4gICAgZm9yIChjb25zdCBjYiBvZiBkb25lQ2JzKSB7XHJcbiAgICAgIHRyeSB7XHJcbiAgICAgICAgY2IoZG9uZSlcclxuICAgICAgfSBjYXRjaCAoZXJyb3IpIHtcclxuICAgICAgICBsb2c/Lndhcm4oYFx1NTZERVx1ODg2NVx1N0VEM1x1Njc1Rlx1NTZERVx1OEMwM1x1NUYwMlx1NUUzOFx1RkYxQSR7ZXJyb3IgaW5zdGFuY2VvZiBFcnJvciA/IGVycm9yLm1lc3NhZ2UgOiBTdHJpbmcoZXJyb3IpfWApXHJcbiAgICAgIH1cclxuICAgIH1cclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1OEREMVx1NEUwMFx1NEUyQVx1NEYxQVx1OEJERFx1NzY4NFx1NTZERVx1ODg2NVx1RkYxQVx1N0ZGQlx1OTg3NSBcdTIxOTIgXHU1MTY1XHU1RTkzIFx1MjE5MiBcdTU0N0RcdTRFMkQvXHU1MjMwXHU1OTM0L1x1OEQ4NVx1OTY1MCBcdTIxOTIgXHU1MTk5XHU2RTM4XHU2ODA3XHU0RTBFXHU3RjNBXHU1M0UzXHUzMDAyXHJcbiAgICogQHBhcmFtIGpvYiBcdTRGMUFcdThCRERcdTRFMEVcdTUzOUZcdTU2RTBcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICAgKi9cclxuICBhc3luYyBmdW5jdGlvbiBiYWNrZmlsbENoYXQoam9iOiB7IGNoYXRJZDogc3RyaW5nOyByZWFzb246IEJhY2tmaWxsUmVhc29uIH0pOiBQcm9taXNlPHZvaWQ+IHtcclxuICAgIGNvbnN0IGNhcCA9IE1hdGgubWF4KDAsIGxpbWl0c1tqb2IucmVhc29uXSlcclxuICAgIGNvbnN0IGN1cnNvciA9IGN1cnNvcnMuZ2V0KGpvYi5jaGF0SWQpXHJcbiAgICAvKiogXHU2NzA5XHU2RTM4XHU2ODA3XHU2MjREXHU4QzA4XHU1Rjk3XHU0RTBBXHUzMDBDXHU1NDdEXHU0RTJEXHUzMDBEXHVGRjFCXHU2Q0ExXHU2NzA5XHU2RTM4XHU2ODA3XHU1QzMxXHU2NjJGXHU5OTk2XHU2QjIxXHU2Mzg4XHU0RTg4XHUzMDAyICovXHJcbiAgICBjb25zdCBoaXRNaWQgPSBjdXJzb3I/Lmxhc3RNaWQgPz8gbnVsbFxyXG4gICAgY29uc3QgY29sbGVjdGVkOiBGZWVkUmVjb3JkW10gPSBbXVxyXG4gICAgbGV0IHNlcTogbnVtYmVyIHwgdW5kZWZpbmVkXHJcbiAgICBsZXQgZmV0Y2hlZCA9IDBcclxuICAgIGxldCBoaXQgPSBmYWxzZVxyXG4gICAgbGV0IHJlYWNoZWRFbmQgPSBmYWxzZVxyXG5cclxuICAgIHdoaWxlIChmZXRjaGVkIDwgY2FwKSB7XHJcbiAgICAgIGlmIChyZXF1ZXN0cyA+IDApIGF3YWl0IHNsZWVwKHJlcXVlc3RJbnRlcnZhbE1zKVxyXG4gICAgICBjb25zdCBjb3VudCA9IE1hdGgubWluKHBhZ2VTaXplLCBjYXAgLSBmZXRjaGVkKVxyXG4gICAgICBsZXQgcGFnZTogSGlzdG9yeU1zZ1tdXHJcbiAgICAgIHRyeSB7XHJcbiAgICAgICAgcGFnZSA9IGF3YWl0IGZldGNoUGFnZShqb2IuY2hhdElkLCB7IHNlcSwgY291bnQgfSlcclxuICAgICAgICByZXF1ZXN0cyArPSAxXHJcbiAgICAgIH0gY2F0Y2ggKGVycm9yKSB7XHJcbiAgICAgICAgbG9nPy53YXJuKFxyXG4gICAgICAgICAgYFx1NTZERVx1ODg2NSAke2pvYi5jaGF0SWR9IFx1N0IyQyAke3JlcXVlc3RzICsgMX0gXHU2QjIxXHU4QkY3XHU2QzQyXHU1OTMxXHU4RDI1XHVGRjFBJHtlcnJvciBpbnN0YW5jZW9mIEVycm9yID8gZXJyb3IubWVzc2FnZSA6IFN0cmluZyhlcnJvcil9YCxcclxuICAgICAgICApXHJcbiAgICAgICAgcmV0dXJuXHJcbiAgICAgIH1cclxuXHJcbiAgICAgIGlmIChwYWdlLmxlbmd0aCA9PT0gMCkge1xyXG4gICAgICAgIHJlYWNoZWRFbmQgPSB0cnVlXHJcbiAgICAgICAgYnJlYWtcclxuICAgICAgfVxyXG5cclxuICAgICAgY29uc3QgcmVjb3JkcyA9IHBhZ2UubWFwKChtc2cpID0+IHRvRmVlZFJlY29yZChtc2csIGpvYi5jaGF0SWQsIGpvYi5yZWFzb24sIHsgc2VsZlVpbiB9KSlcclxuICAgICAgZmVlZC5hcHBlbmRJZkFic2VudChyZWNvcmRzKVxyXG4gICAgICBjb2xsZWN0ZWQucHVzaCguLi5yZWNvcmRzKVxyXG4gICAgICBmZXRjaGVkICs9IHBhZ2UubGVuZ3RoXHJcbiAgICAgIGVtaXQoeyBjaGF0SWQ6IGpvYi5jaGF0SWQsIGRvbmU6IGZldGNoZWQsIHRvdGFsOiBjYXAgfSlcclxuXHJcbiAgICAgIGlmIChoaXRNaWQgIT09IG51bGwgJiYgcGFnZS5zb21lKChtc2cpID0+IFN0cmluZyhtc2cubWVzc2FnZV9pZCA/PyBtc2cucmVhbF9pZCA/PyAnJykgPT09IGhpdE1pZCkpIHtcclxuICAgICAgICBoaXQgPSB0cnVlXHJcbiAgICAgICAgYnJlYWtcclxuICAgICAgfVxyXG5cclxuICAgICAgY29uc3QgbmV4dFNlcSA9IG9sZGVzdFNlcShwYWdlKVxyXG4gICAgICBpZiAocGFnZS5sZW5ndGggPCBjb3VudCB8fCBuZXh0U2VxID09PSBudWxsIHx8IG5leHRTZXEgPT09IHNlcSkge1xyXG4gICAgICAgIHJlYWNoZWRFbmQgPSB0cnVlXHJcbiAgICAgICAgYnJlYWtcclxuICAgICAgfVxyXG4gICAgICBzZXEgPSBuZXh0U2VxXHJcbiAgICB9XHJcblxyXG4gICAgLy8gXHU2Q0ExXHU1NDdEXHU0RTJEXHU2RTM4XHU2ODA3XHVGRjFBXHU4OTgxXHU0RTQ4XHU4RDg1XHU0RTg2XHU0RTBBXHU5NjUwXHVGRjBDXHU4OTgxXHU0RTQ4XHU3RjUxXHU1MTczXHU1QzMxXHU4RkQ5XHU0RTQ4XHU1OTFBXHVGRjBDXHU0RTI0XHU3OUNEXHU5MEZEXHU4OTgxXHU3NTU5XHU3NUQ1XHJcbiAgICBpZiAoIWhpdCkge1xyXG4gICAgICBpZiAoZmV0Y2hlZCA+PSBjYXApIHtcclxuICAgICAgICBnYXBzLnJlY29yZCh7IGNoYXRJZDogam9iLmNoYXRJZCwgYXQ6IG5vdygpLCByZWFzb246IEdBUF9SRUFTT04ubGltaXQsIGJmOiBqb2IucmVhc29uIH0pXHJcbiAgICAgIH0gZWxzZSBpZiAocmVhY2hlZEVuZCkge1xyXG4gICAgICAgIGdhcHMucmVjb3JkKHtcclxuICAgICAgICAgIGNoYXRJZDogam9iLmNoYXRJZCxcclxuICAgICAgICAgIGF0OiBub3coKSxcclxuICAgICAgICAgIHJlYXNvbjpcclxuICAgICAgICAgICAgaGl0TWlkID09PSBudWxsXHJcbiAgICAgICAgICAgICAgPyBqb2IucmVhc29uID09PSAnZ3JhbnQnXHJcbiAgICAgICAgICAgICAgICA/IEdBUF9SRUFTT04uZ3JhbnRFbmRcclxuICAgICAgICAgICAgICAgIDogR0FQX1JFQVNPTi5zdGFydEVuZFxyXG4gICAgICAgICAgICAgIDogR0FQX1JFQVNPTi5jdXJzb3JNaXNzLFxyXG4gICAgICAgICAgZnJvbU1pZDogaGl0TWlkLFxyXG4gICAgICAgICAgYmY6IGpvYi5yZWFzb24sXHJcbiAgICAgICAgfSlcclxuICAgICAgfVxyXG4gICAgfVxyXG5cclxuICAgIC8vIFx1NkUzOFx1NjgwN1x1NTNENlx1MzAwQ1x1NjcyQ1x1NkIyMVx1NjJDOVx1NTIzMFx1NzY4NFx1NjcwMFx1NjVCMFx1NEUwMFx1Njc2MVx1MzAwRFx1RkYxQVx1NEUwQlx1NkIyMVx1NUYwMFx1NjczQS9cdTkxQ0RcdThGREVcdTRFQ0VcdThGRDlcdTkxQ0NcdTVGODBcdTRFMEFcdTYzQTVcclxuICAgIGlmIChjb2xsZWN0ZWQubGVuZ3RoID4gMCkge1xyXG4gICAgICBsZXQgbmV3ZXN0ID0gY29sbGVjdGVkWzBdIGFzIEZlZWRSZWNvcmRcclxuICAgICAgZm9yIChjb25zdCByZWMgb2YgY29sbGVjdGVkKSBpZiAocmVjLmF0ID49IG5ld2VzdC5hdCkgbmV3ZXN0ID0gcmVjXHJcbiAgICAgIGN1cnNvcnMuc2V0KGpvYi5jaGF0SWQsIHsgbGFzdE1pZDogbmV3ZXN0Lm1pZCwgbGFzdFNlcTogbmV3ZXN0LnNlcSwgbGFzdEF0OiBuZXdlc3QuYXQgfSBzYXRpc2ZpZXMgQ3Vyc29yKVxyXG4gICAgfVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU4REQxXHU0RTAwXHU0RTJBXHU0RjVDXHU0RTFBXHVGRjFBXHU0RUZCXHU0RjU1XHU1RjAyXHU1RTM4XHU5MEZEXHU1M0VBXHU4QkIwXHU2NUU1XHU1RkQ3XHVGRjBDXHU0RkREXHU4QkMxXHU5NjFGXHU1MjE3XHU0RTBEXHU2NUFEXHUzMDAyXHJcbiAgICogQHBhcmFtIGpvYiBcdTRGNUNcdTRFMUFcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICAgKi9cclxuICBhc3luYyBmdW5jdGlvbiBydW4oam9iOiB7IGNoYXRJZDogc3RyaW5nOyByZWFzb246IEJhY2tmaWxsUmVhc29uIH0pOiBQcm9taXNlPHZvaWQ+IHtcclxuICAgIGxldCBlcnJvciA9IGZhbHNlXHJcbiAgICB0cnkge1xyXG4gICAgICBhd2FpdCBiYWNrZmlsbENoYXQoam9iKVxyXG4gICAgfSBjYXRjaCAoZXJyKSB7XHJcbiAgICAgIGVycm9yID0gdHJ1ZVxyXG4gICAgICBsb2c/Lndhcm4oYFx1NTZERVx1ODg2NSAke2pvYi5jaGF0SWR9IFx1NUYwMlx1NUUzOFx1RkYxQSR7ZXJyIGluc3RhbmNlb2YgRXJyb3IgPyBlcnIubWVzc2FnZSA6IFN0cmluZyhlcnIpfWApXHJcbiAgICB9IGZpbmFsbHkge1xyXG4gICAgICBlbWl0RG9uZSh7IGNoYXRJZDogam9iLmNoYXRJZCwgcmVhc29uOiBqb2IucmVhc29uLCBlcnJvciB9KVxyXG4gICAgfVxyXG4gIH1cclxuXHJcbiAgcmV0dXJuIHtcclxuICAgIGVucXVldWUoam9iOiB7IGNoYXRJZDogc3RyaW5nOyByZWFzb246IEJhY2tmaWxsUmVhc29uIH0pOiB2b2lkIHtcclxuICAgICAgdGFpbCA9IHRhaWwudGhlbigoKSA9PiBydW4oam9iKSlcclxuICAgIH0sXHJcblxyXG4gICAgb25Qcm9ncmVzcyhjYjogKHByb2dyZXNzOiBCYWNrZmlsbFByb2dyZXNzKSA9PiB2b2lkKTogdm9pZCB7XHJcbiAgICAgIHByb2dyZXNzQ2JzLnB1c2goY2IpXHJcbiAgICB9LFxyXG5cclxuICAgIG9uRG9uZShjYjogKGRvbmU6IEJhY2tmaWxsRG9uZSkgPT4gdm9pZCk6IHZvaWQge1xyXG4gICAgICBkb25lQ2JzLnB1c2goY2IpXHJcbiAgICB9LFxyXG5cclxuICAgIGFzeW5jIGlkbGUoKTogUHJvbWlzZTx2b2lkPiB7XHJcbiAgICAgIGF3YWl0IHRhaWxcclxuICAgIH0sXHJcbiAgfVxyXG59XHJcbiIsICIvLyBMdW1hIFx1MDBCNyBcdTZFMzhcdTY4MDdcdTRFMEVcdTdGM0FcdTUzRTNcdTc2ODRcdTVDMEZcdThCRkJcdTUxOTlcdTVDMDFcdTg4QzVcdUZGMDhcdTdFQUZcdTkwM0JcdThGOTFcdUZGMENcdTRFMERcdTRGOURcdThENTYgRFNIIC8gT25lQm90XHVGRjA5XHJcbi8vXHJcbi8vIFx1NEUyNFx1NEUyQVx1NjU4N1x1NEVGNlx1RkYxQVxyXG4vLyAgIGN1cnNvcnMuanNvbiAgXHU2QkNGXHU0RjFBXHU4QkREXHU0RTAwXHU2ODNDXHU2RTM4XHU2ODA3XHVGRjBDXHU1RTczXHU5NEZBXHU2MjEwIHsgXCJncm91cDoxMjNcIjogeyBsYXN0TWlkLCBsYXN0U2VxLCBsYXN0QXQgfSB9XHVGRjA4XHU4QkJFXHU4QkExIFx1MDBBNzUuM1x1RkYwOVxyXG4vLyAgIGdhcHMuanNvbiAgICAgXHU4ODY1XHU0RTBEXHU1NkRFXHU2NzY1XHU3Njg0XHU3RjNBXHU1M0UzXHU2NTcwXHU3RUM0XHVGRjBDXHU1NkRFXHU3QjU0XHUzMDBDXHU0RTNBXHU0RUMwXHU0RTQ4XHU2NkY0XHU2NUU5L1x1NjdEMFx1NkJCNVx1NjVGNlx1OTVGNFx1NkNBMVx1NjcwOVx1NEU4Nlx1MzAwRFx1RkYwOFx1OEJCRVx1OEJBMSBcdTAwQTc1LjRcdUZGMDlcclxuLy9cclxuLy8gXHU4QkZCXHU1MTk5XHU1M0UzXHU1Rjg0XHVGRjFBXHU4RjdEXHU1MTY1XHU0RTAwXHU2QjIxXHU4RkRCXHU1MTg1XHU1QjU4XHVGRjBDXHU2QkNGXHU2QjIxXHU1M0Q4XHU2NkY0XHU2NTc0XHU0RjUzXHU1MzlGXHU1QjUwXHU4NDNEXHU3NkQ4XHVGRjA4Y29yZS9zdG9yZS50cyBcdTc2ODQgd3JpdGVKc29uXHVGRjA5XHVGRjFCXHJcbi8vIFx1NjU4N1x1NEVGNlx1NTE5OVx1NTc0Rlx1NjVGNlx1NjMwOVx1N0E3QVx1NjU3MFx1NjM2RVx1NTkwNFx1NzQwNlx1NUU3Nlx1NTQ0QVx1OEI2Nlx1RkYwQ1x1OEZEQlx1N0EwQlx1NEUwRFx1NUQyOVx1MzAwMlxyXG5cclxuaW1wb3J0IHsgZXhpc3RzU3luYyB9IGZyb20gJ25vZGU6ZnMnXHJcbmltcG9ydCB7IGpvaW4gfSBmcm9tICdub2RlOnBhdGgnXHJcblxyXG5pbXBvcnQgdHlwZSB7IExvZ1NpbmsgfSBmcm9tICcuLi9jb3JlL2xvZ2dlci5qcydcclxuaW1wb3J0IHsgcmVhZEpzb24sIHdyaXRlSnNvbiB9IGZyb20gJy4uL2NvcmUvc3RvcmUuanMnXHJcbmltcG9ydCB0eXBlIHsgQ3Vyc29yLCBHYXAgfSBmcm9tICcuL3R5cGVzLmpzJ1xyXG5cclxuLyoqIFx1NkUzOFx1NjgwN1x1NTFGQVx1NTNFM1x1RkYxQVx1NTZERVx1ODg2NSB3b3JrZXIgXHU1M0VBXHU3NTI4IGdldCAvIHNldFx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIEN1cnNvclN0b3JlIHtcclxuICAvKiogXHU4QkZCXHU2N0QwXHU0RjFBXHU4QkREXHU3Njg0XHU2RTM4XHU2ODA3XHVGRjFCXHU2Q0ExXHU2NzA5XHU4RkQ0XHU1NkRFIG51bGxcdTMwMDIgKi9cclxuICBnZXQoY2hhdElkOiBzdHJpbmcpOiBDdXJzb3IgfCBudWxsXHJcbiAgLyoqIFx1NTE5OVx1NjdEMFx1NEYxQVx1OEJERFx1NkUzOFx1NjgwN1x1NUU3Nlx1ODQzRFx1NzZEOFx1MzAwMiAqL1xyXG4gIHNldChjaGF0SWQ6IHN0cmluZywgY3Vyc29yOiBDdXJzb3IpOiB2b2lkXHJcbiAgLyoqIFx1NTIyMFx1NjM4OVx1NjdEMFx1NEYxQVx1OEJERFx1NkUzOFx1NjgwN1x1NUU3Nlx1ODQzRFx1NzZEOFx1RkYxQlx1NjcyQ1x1Njc2NVx1NkNBMVx1NjcwOVx1NUMzMVx1OEZENFx1NTZERSBmYWxzZVx1MzAwMiAqL1xyXG4gIHJlbW92ZShjaGF0SWQ6IHN0cmluZyk6IGJvb2xlYW5cclxuICAvKiogXHU1MjE3XHU1MUZBXHU1MTY4XHU5MEU4XHU2RTM4XHU2ODA3XHVGRjBDXHU2MzA5IGxhc3RBdCBcdTk2NERcdTVFOEZcdUZGMDhcdTY3MDBcdThGRDFcdTZEM0JcdThEQzNcdTU3MjhcdTUyNERcdUZGMENcdTRGOUJcdTVGMDBcdTY3M0FcdTU2REVcdTg4NjVcdTYzOTJcdTRGMThcdTUxNDhcdTdFQTdcdUZGMDlcdTMwMDIgKi9cclxuICBsaXN0KCk6IEFycmF5PHsgY2hhdElkOiBzdHJpbmcgfSAmIEN1cnNvcj5cclxufVxyXG5cclxuLyoqIFx1N0YzQVx1NTNFM1x1NTFGQVx1NTNFM1x1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIEdhcFN0b3JlIHtcclxuICAvKiogXHU4RkZEXHU1MkEwXHU0RTAwXHU2NzYxXHU3RjNBXHU1M0UzXHU1RTc2XHU4NDNEXHU3NkQ4XHUzMDAyICovXHJcbiAgcmVjb3JkKGdhcDogR2FwKTogdm9pZFxyXG4gIC8qKiBcdTZFMDVcdTdBN0FcdTY3RDBcdTRGMUFcdThCRERcdTc2ODRcdTdGM0FcdTUzRTNcdTVFNzZcdTg0M0RcdTc2RDhcdUZGMENcdThGRDRcdTU2REVcdTUyMjBcdTYzODlcdTc2ODRcdTY3NjFcdTY1NzBcdTMwMDIgKi9cclxuICBjbGVhcihjaGF0SWQ6IHN0cmluZyk6IG51bWJlclxyXG4gIC8qKiBcdTUyMTdcdTUxRkFcdTdGM0FcdTUzRTNcdUZGMDhcdTUzRUZcdTYzMDlcdTRGMUFcdThCRERcdThGQzdcdTZFRTRcdUZGMDlcdUZGMENcdTYzMDkgYXQgXHU1MzQ3XHU1RThGXHUzMDAyICovXHJcbiAgbGlzdChjaGF0SWQ/OiBzdHJpbmcpOiBHYXBbXVxyXG59XHJcblxyXG4vKiogXHU2MjUzXHU1RjAwXHU2RTM4XHU2ODA3IC8gXHU3RjNBXHU1M0UzXHU1QjU4XHU1MEE4XHU5NzAwXHU4OTgxXHU3Njg0XHU0RjlEXHU4RDU2XHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgU3RvcmVPcHRpb25zIHtcclxuICAvKiogXHU2M0QyXHU0RUY2XHU2NTcwXHU2MzZFXHU2ODM5XHU3NkVFXHU1RjU1XHVGRjA4Y3Vyc29ycy5qc29uIC8gZ2Fwcy5qc29uIFx1NzZGNFx1NjNBNVx1ODQzRFx1NTcyOFx1NUI4M1x1NEUwQlx1OTc2Mlx1RkYwOVx1MzAwMiAqL1xyXG4gIGRhdGFEaXI6IHN0cmluZ1xyXG4gIC8qKiBcdTY1RTVcdTVGRDdcdTUxRkFcdTUzRTNcdUZGMUFcdTY1ODdcdTRFRjZcdTUxOTlcdTU3NEZcdTY1RjZcdTU0NEFcdThCNjZcdTMwMDIgKi9cclxuICBsb2c/OiBMb2dTaW5rXHJcbn1cclxuXHJcbi8qKiBcdTZFMzhcdTY4MDdcdTY1ODdcdTRFRjZcdTUxODVcdTVCQjlcdUZGMUFcdTVFNzNcdTk0RkFcdTc2ODQgY2hhdElkIFx1MjE5MiBDdXJzb3JcdTMwMDIgKi9cclxudHlwZSBDdXJzb3JGaWxlID0gUmVjb3JkPHN0cmluZywgdW5rbm93bj5cclxuXHJcbi8qKiBcdTdGM0FcdTUzRTNcdTY1ODdcdTRFRjZcdTUxODVcdTVCQjlcdUZGMUFcdTRFMDBcdTRFMkFcdTY1NzBcdTdFQzRcdTMwMDIgKi9cclxuaW50ZXJmYWNlIEdhcEZpbGUge1xyXG4gIGdhcHM/OiB1bmtub3duXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTYyOEFcdTY3MkFcdTc3RTVcdTUwM0NcdTY1MzZcdTdBODRcdTYyMTBcdTY3MDlcdTk2NTBcdTY1NzBcdTVCNTdcdUZGMENcdTk3NUVcdTY1NzBcdTVCNTdcdThGRDRcdTU2REUgbnVsbFx1MzAwMlxyXG4gKiBAcGFyYW0gdmFsdWUgXHU1MzlGXHU1OUNCXHU1MDNDXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NjU3MFx1NUI1N1x1NjIxNiBudWxsXHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiBudW1iZXJPck51bGwodmFsdWU6IHVua25vd24pOiBudW1iZXIgfCBudWxsIHtcclxuICByZXR1cm4gdHlwZW9mIHZhbHVlID09PSAnbnVtYmVyJyAmJiBOdW1iZXIuaXNGaW5pdGUodmFsdWUpID8gdmFsdWUgOiBudWxsXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTYyOEFcdTY1ODdcdTRFRjZcdTkxQ0NcdTc2ODRcdTRFMDBcdTY4M0NcdTY1MzZcdTdBODRcdTYyMTAgQ3Vyc29yXHVGRjBDXHU1QjU3XHU2QkI1XHU3QzdCXHU1NzhCXHU0RTBEXHU1QkY5XHU0RTAwXHU1RjhCXHU2MzA5XHU5RUQ4XHU4QkE0XHU1MDNDXHUzMDAyXHJcbiAqIEBwYXJhbSByYXcgXHU1MzlGXHU1OUNCXHU1MDNDXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NjUzNlx1N0E4NFx1NTQwRVx1NzY4NFx1NkUzOFx1NjgwN1x1MzAwMlxyXG4gKi9cclxuZnVuY3Rpb24gbm9ybWFsaXplQ3Vyc29yKHJhdzogdW5rbm93bik6IEN1cnNvciB7XHJcbiAgY29uc3Qgc3JjID0gKHJhdyAmJiB0eXBlb2YgcmF3ID09PSAnb2JqZWN0JyA/IHJhdyA6IHt9KSBhcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPlxyXG4gIHJldHVybiB7XHJcbiAgICBsYXN0TWlkOiB0eXBlb2Ygc3JjLmxhc3RNaWQgPT09ICdzdHJpbmcnICYmIHNyYy5sYXN0TWlkICE9PSAnJyA/IHNyYy5sYXN0TWlkIDogbnVsbCxcclxuICAgIGxhc3RTZXE6IG51bWJlck9yTnVsbChzcmMubGFzdFNlcSksXHJcbiAgICBsYXN0QXQ6IG51bWJlck9yTnVsbChzcmMubGFzdEF0KSA/PyAwLFxyXG4gIH1cclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NjI4QVx1NjU4N1x1NEVGNlx1OTFDQ1x1NzY4NFx1NEUwMFx1Njc2MVx1NjUzNlx1N0E4NFx1NjIxMCBHYXBcdUZGMENcdTdGM0FcdTUxNzNcdTk1MkVcdTVCNTdcdTZCQjVcdTc2ODRcdTc2RjRcdTYzQTVcdTRFMjJcdTVGMDNcdUZGMDhcdThGRDRcdTU2REUgbnVsbFx1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gcmF3IFx1NTM5Rlx1NTlDQlx1NTAzQ1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTdGM0FcdTUzRTNcdTYyMTYgbnVsbFx1MzAwMlxyXG4gKi9cclxuZnVuY3Rpb24gbm9ybWFsaXplR2FwKHJhdzogdW5rbm93bik6IEdhcCB8IG51bGwge1xyXG4gIGlmICghcmF3IHx8IHR5cGVvZiByYXcgIT09ICdvYmplY3QnKSByZXR1cm4gbnVsbFxyXG4gIGNvbnN0IHNyYyA9IHJhdyBhcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPlxyXG4gIGlmICh0eXBlb2Ygc3JjLmNoYXRJZCAhPT0gJ3N0cmluZycgfHwgc3JjLmNoYXRJZCA9PT0gJycpIHJldHVybiBudWxsXHJcbiAgaWYgKHR5cGVvZiBzcmMucmVhc29uICE9PSAnc3RyaW5nJykgcmV0dXJuIG51bGxcclxuICBpZiAodHlwZW9mIHNyYy5hdCAhPT0gJ251bWJlcicgfHwgIU51bWJlci5pc0Zpbml0ZShzcmMuYXQpKSByZXR1cm4gbnVsbFxyXG4gIGNvbnN0IGJmID0gc3JjLmJmID09PSAnZ3JhbnQnIHx8IHNyYy5iZiA9PT0gJ3Jlc3RhcnQnIHx8IHNyYy5iZiA9PT0gJ3JlY29ubmVjdCcgPyBzcmMuYmYgOiAnZ3JhbnQnXHJcbiAgcmV0dXJuIHtcclxuICAgIGNoYXRJZDogc3JjLmNoYXRJZCxcclxuICAgIGF0OiBzcmMuYXQsXHJcbiAgICByZWFzb246IHNyYy5yZWFzb24sXHJcbiAgICBmcm9tTWlkOiB0eXBlb2Ygc3JjLmZyb21NaWQgPT09ICdzdHJpbmcnID8gc3JjLmZyb21NaWQgOiBudWxsLFxyXG4gICAgYmYsXHJcbiAgICBmcm9tQXQ6IG51bWJlck9yTnVsbChzcmMuZnJvbUF0KSxcclxuICAgIHRvQXQ6IG51bWJlck9yTnVsbChzcmMudG9BdCksXHJcbiAgfVxyXG59XHJcblxyXG4vKipcclxuICogXHU2MjUzXHU1RjAwXHU2RTM4XHU2ODA3XHU1QjU4XHU1MEE4XHVGRjFBXHU1NDJGXHU1MkE4XHU2NUY2XHU4RjdEXHU1MTY1IGN1cnNvcnMuanNvblx1RkYwQ1x1NTNEOFx1NjZGNFx1NTM3M1x1NjU3NFx1NEY1M1x1ODQzRFx1NzZEOFx1MzAwMlxyXG4gKiBAcGFyYW0gb3B0aW9ucyBcdTg5QzEgU3RvcmVPcHRpb25zXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NkUzOFx1NjgwN1x1NTFGQVx1NTNFM1x1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIG9wZW5DdXJzb3JzKG9wdGlvbnM6IFN0b3JlT3B0aW9ucyk6IEN1cnNvclN0b3JlIHtcclxuICBjb25zdCBmaWxlID0gam9pbihvcHRpb25zLmRhdGFEaXIsICdjdXJzb3JzLmpzb24nKVxyXG4gIGNvbnN0IGZhbGxiYWNrOiBDdXJzb3JGaWxlID0ge31cclxuICBjb25zdCByYXcgPSByZWFkSnNvbjxDdXJzb3JGaWxlPihmaWxlLCBmYWxsYmFjaylcclxuICBpZiAocmF3ID09PSBmYWxsYmFjayAmJiBleGlzdHNTeW5jKGZpbGUpKSBvcHRpb25zLmxvZz8ud2FybihgY3Vyc29ycy5qc29uIFx1OEJGQlx1NTNENlx1NTkzMVx1OEQyNVx1RkYwQ1x1NURGMlx1NjMwOVx1N0E3QVx1NkUzOFx1NjgwN1x1NTkwNFx1NzQwNlx1RkYxQSR7ZmlsZX1gKVxyXG5cclxuICAvKiogXHU1MTg1XHU1QjU4XHU3MEVEXHU2NTcwXHU2MzZFXHVGRjFBd29ya2VyIFx1NkJDRlx1OTg3NVx1OTBGRFx1ODk4MSBnZXRcdUZGMENcdTRFMERcdTc4QjBcdTc4QzFcdTc2RDhcdTMwMDIgKi9cclxuICBjb25zdCB0YWJsZSA9IG5ldyBNYXA8c3RyaW5nLCBDdXJzb3I+KClcclxuICBmb3IgKGNvbnN0IFtjaGF0SWQsIHZhbHVlXSBvZiBPYmplY3QuZW50cmllcyhyYXcgPz8ge30pKSB0YWJsZS5zZXQoY2hhdElkLCBub3JtYWxpemVDdXJzb3IodmFsdWUpKVxyXG5cclxuICAvKipcclxuICAgKiBcdTYyOEFcdTUxODVcdTVCNThcdTY1NzRcdTRGNTNcdTUxOTlcdTYyMTAgY3Vyc29ycy5qc29uXHVGRjA4XHU1MzlGXHU1QjUwXHU1MTk5XHVGRjA5XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gcGVyc2lzdCgpOiB2b2lkIHtcclxuICAgIGNvbnN0IG91dDogUmVjb3JkPHN0cmluZywgQ3Vyc29yPiA9IHt9XHJcbiAgICBmb3IgKGNvbnN0IFtjaGF0SWQsIGN1cnNvcl0gb2YgdGFibGUpIG91dFtjaGF0SWRdID0gY3Vyc29yXHJcbiAgICB3cml0ZUpzb24oZmlsZSwgb3V0KVxyXG4gIH1cclxuXHJcbiAgcmV0dXJuIHtcclxuICAgIGdldChjaGF0SWQ6IHN0cmluZyk6IEN1cnNvciB8IG51bGwge1xyXG4gICAgICByZXR1cm4gdGFibGUuZ2V0KGNoYXRJZCkgPz8gbnVsbFxyXG4gICAgfSxcclxuXHJcbiAgICBzZXQoY2hhdElkOiBzdHJpbmcsIGN1cnNvcjogQ3Vyc29yKTogdm9pZCB7XHJcbiAgICAgIHRhYmxlLnNldChjaGF0SWQsIG5vcm1hbGl6ZUN1cnNvcihjdXJzb3IpKVxyXG4gICAgICBwZXJzaXN0KClcclxuICAgIH0sXHJcblxyXG4gICAgcmVtb3ZlKGNoYXRJZDogc3RyaW5nKTogYm9vbGVhbiB7XHJcbiAgICAgIGlmICghdGFibGUuZGVsZXRlKGNoYXRJZCkpIHJldHVybiBmYWxzZVxyXG4gICAgICBwZXJzaXN0KClcclxuICAgICAgcmV0dXJuIHRydWVcclxuICAgIH0sXHJcblxyXG4gICAgbGlzdCgpOiBBcnJheTx7IGNoYXRJZDogc3RyaW5nIH0gJiBDdXJzb3I+IHtcclxuICAgICAgcmV0dXJuIFsuLi50YWJsZS5lbnRyaWVzKCldLm1hcCgoW2NoYXRJZCwgY3Vyc29yXSkgPT4gKHsgY2hhdElkLCAuLi5jdXJzb3IgfSkpLnNvcnQoKGEsIGIpID0+IGIubGFzdEF0IC0gYS5sYXN0QXQpXHJcbiAgICB9LFxyXG4gIH1cclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NjI1M1x1NUYwMFx1N0YzQVx1NTNFM1x1NUI1OFx1NTBBOFx1RkYxQVx1NTQyRlx1NTJBOFx1NjVGNlx1OEY3RFx1NTE2NSBnYXBzLmpzb25cdUZGMENcdThGRkRcdTUyQTBcdTUzNzNcdTY1NzRcdTRGNTNcdTg0M0RcdTc2RDhcdTMwMDJcclxuICogQHBhcmFtIG9wdGlvbnMgXHU4OUMxIFN0b3JlT3B0aW9uc1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTdGM0FcdTUzRTNcdTUxRkFcdTUzRTNcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBvcGVuR2FwcyhvcHRpb25zOiBTdG9yZU9wdGlvbnMpOiBHYXBTdG9yZSB7XHJcbiAgY29uc3QgZmlsZSA9IGpvaW4ob3B0aW9ucy5kYXRhRGlyLCAnZ2Fwcy5qc29uJylcclxuICBjb25zdCBmYWxsYmFjazogR2FwRmlsZSA9IHsgZ2FwczogW10gfVxyXG4gIGNvbnN0IHJhdyA9IHJlYWRKc29uPEdhcEZpbGU+KGZpbGUsIGZhbGxiYWNrKVxyXG4gIGlmIChyYXcgPT09IGZhbGxiYWNrICYmIGV4aXN0c1N5bmMoZmlsZSkpIG9wdGlvbnMubG9nPy53YXJuKGBnYXBzLmpzb24gXHU4QkZCXHU1M0Q2XHU1OTMxXHU4RDI1XHVGRjBDXHU1REYyXHU2MzA5XHU3QTdBXHU3RjNBXHU1M0UzXHU1OTA0XHU3NDA2XHVGRjFBJHtmaWxlfWApXHJcblxyXG4gIC8qKiBcdTUxODVcdTVCNThcdTkxQ0NcdTc2ODRcdTdGM0FcdTUzRTNcdTUyMTdcdTg4NjhcdUZGMDhcdTYzMDlcdThGRkRcdTUyQTBcdTk4N0FcdTVFOEZcdUZGMDlcdTMwMDIgKi9cclxuICBjb25zdCBpdGVtczogR2FwW10gPSBbXVxyXG4gIGlmIChBcnJheS5pc0FycmF5KHJhdz8uZ2FwcykpIHtcclxuICAgIGZvciAoY29uc3QgdmFsdWUgb2YgcmF3LmdhcHMpIHtcclxuICAgICAgY29uc3QgZ2FwID0gbm9ybWFsaXplR2FwKHZhbHVlKVxyXG4gICAgICBpZiAoZ2FwKSBpdGVtcy5wdXNoKGdhcClcclxuICAgIH1cclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NjI4QVx1NTE4NVx1NUI1OFx1NjU3NFx1NEY1M1x1NTE5OVx1NjIxMCBnYXBzLmpzb25cdUZGMDhcdTUzOUZcdTVCNTBcdTUxOTlcdUZGMDlcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBwZXJzaXN0KCk6IHZvaWQge1xyXG4gICAgd3JpdGVKc29uKGZpbGUsIHsgZ2FwczogaXRlbXMgfSlcclxuICB9XHJcblxyXG4gIHJldHVybiB7XHJcbiAgICByZWNvcmQoZ2FwOiBHYXApOiB2b2lkIHtcclxuICAgICAgY29uc3Qgbm9ybWFsaXplZCA9IG5vcm1hbGl6ZUdhcChnYXApXHJcbiAgICAgIGlmIChub3JtYWxpemVkID09PSBudWxsKSByZXR1cm5cclxuICAgICAgaXRlbXMucHVzaChub3JtYWxpemVkKVxyXG4gICAgICBwZXJzaXN0KClcclxuICAgIH0sXHJcblxyXG4gICAgY2xlYXIoY2hhdElkOiBzdHJpbmcpOiBudW1iZXIge1xyXG4gICAgICBsZXQgcmVtb3ZlZCA9IDBcclxuICAgICAgZm9yIChsZXQgaSA9IGl0ZW1zLmxlbmd0aCAtIDE7IGkgPj0gMDsgaSAtPSAxKSB7XHJcbiAgICAgICAgaWYgKGl0ZW1zW2ldPy5jaGF0SWQgIT09IGNoYXRJZCkgY29udGludWVcclxuICAgICAgICBpdGVtcy5zcGxpY2UoaSwgMSlcclxuICAgICAgICByZW1vdmVkICs9IDFcclxuICAgICAgfVxyXG4gICAgICBpZiAocmVtb3ZlZCA+IDApIHBlcnNpc3QoKVxyXG4gICAgICByZXR1cm4gcmVtb3ZlZFxyXG4gICAgfSxcclxuXHJcbiAgICBsaXN0KGNoYXRJZD86IHN0cmluZyk6IEdhcFtdIHtcclxuICAgICAgY29uc3Qgb3V0ID0gY2hhdElkID09PSB1bmRlZmluZWQgPyBbLi4uaXRlbXNdIDogaXRlbXMuZmlsdGVyKChnYXApID0+IGdhcC5jaGF0SWQgPT09IGNoYXRJZClcclxuICAgICAgcmV0dXJuIG91dC5zb3J0KChhLCBiKSA9PiBhLmF0IC0gYi5hdClcclxuICAgIH0sXHJcbiAgfVxyXG59XHJcbiIsICIvLyBMdW1hIFx1MDBCNyBmZWVkIFx1NUI1OFx1NTBBOFx1RkYxQVx1NjM4OFx1Njc0M1x1NEYxQVx1OEJERFx1NzY4NFx1NTE2OFx1OTFDRlx1NEU4Qlx1NEVGNlx1RkYwQ1x1NjMwOVx1NTkyOVx1NTIwNlx1NzI0NyBhcHBlbmQtb25seVx1RkYwOFx1NjcyQ1x1NUM0Mlx1NEUwRFx1NEY5RFx1OEQ1NiBEU0ggLyBPbmVCb3RcdUZGMDlcclxuLy9cclxuLy8gXHU4QkJFXHU4QkExXHU4OUMxXHUzMDBBUVEgXHU2RDg4XHU2MDZGXHU2M0E1XHU2NTM2XHU0RTBFXHU1QjU4XHU1MEE4XHU2NzNBXHU1MjM2XHUzMDBCXHUwMEE3XHU0RTA5XHVGRjFBXHJcbi8vICAgLSBcdTRFMDBcdTg4NENcdTRFMDBcdTY3NjEgSlNPTlx1RkYwQ1x1ODQzRFx1NTcyOCA8ZGF0YURpcj4vZmVlZC9ZWVlZLU1NLURELmpzb25sXHVGRjBDXHU2MzA5XHU1MTk5XHU1MTY1XHU2NUY2XHU1MjNCXHU1MjA2XHU3MjQ3XHVGRjFCXHJcbi8vICAgLSBcdTg0M0RcdTc2RDhcdTk4N0FcdTVFOEZcdTY2MkZcdTUyMzBcdThGQkVcdTk4N0FcdTVFOEZcdUZGMENcdThCRkJcdTUzRDZcdTdBRUZcdTRFMDBcdTVGOEJcdTYzMDkgYXQgXHU2MzkyXHU1RThGXHVGRjA4XHU1NkRFXHU4ODY1XHU0RjFBXHU2M0QyXHU1MTY1XHU2NkY0XHU2NUU5XHU3Njg0XHU2RDg4XHU2MDZGXHVGRjA5XHVGRjFCXHJcbi8vICAgLSBcdTVFNDJcdTdCNDkga2V5ID0gY2hhdElkICsgJyMnICsgKG1pZCB8fCBzZXEgfHwgc2hhMShhdHx1aWR8dGV4dCkpXHVGRjBDXHU1NkRFXHU4ODY1XHU0RTBFXHU1QjlFXHU2NUY2XHU2RDQxXHU1RkM1XHU3MTM2XHU5MUNEXHU1M0UwXHVGRjFCXHJcbi8vICAgLSBcdTUxODVcdTVCNThcdTdGMTNcdTUxQjJcdTYyNzlcdTkxQ0ZcdTUxOTlcdUZGMDgyMDBtcyBcdTYyMTYgNTAgXHU2NzYxXHVGRjA5XHVGRjBDZmx1c2ggXHU4RDIzXHU0RUZCXHU0RUE0XHU3RUQ5XHU1QkJGXHU0RTNCXHU3NTFGXHU1NDdEXHU1NDY4XHU2NzFGXHVGRjBDXHU0RTBEXHU2MzAyIHByb2Nlc3Mub24oJ2V4aXQnKVx1RkYxQlxyXG4vLyAgIC0gXHU1NDJGXHU1MkE4XHU2NUY2XHU3RUQ5XHUzMDBDXHU2Q0ExXHU2NzA5XHU2MzYyXHU4ODRDXHU3RUQzXHU1QzNFXHUzMDBEXHU3Njg0XHU1MjA2XHU3MjQ3XHU4ODY1XHU0RTAwXHU0RTJBICdcXG4nXHVGRjBDXHU5MDdGXHU1MTREXHU1RDI5XHU2RTgzXHU3NTU5XHU0RTBCXHU3Njg0XHU1MzRBXHU4ODRDXHU1NDFFXHU2Mzg5XHU5MUNEXHU1NDJGXHU1NDBFXHU3Njg0XHU3QjJDXHU0RTAwXHU2NzYxXHU4QkIwXHU1RjU1XHVGRjFCXHJcbi8vICAgLSBcdTUzNTVcdThGREJcdTdBMEJcdTUxOTlcdTUwNDdcdThCQkVcdUZGMUFcdTU5MUFcdTVCOUVcdTRGOEJcdTRGMUFcdTY0OUVcdTVFNDJcdTdCNDlcdTdEMjJcdTVGMTVcdUZGMENcdTY3MkNcdTVDNDJcdTRFMERcdTUwNUFcdTUyMDZcdTVFMDNcdTVGMEZcdTMwMDJcclxuXHJcbmltcG9ydCB7IGNyZWF0ZUhhc2ggfSBmcm9tICdub2RlOmNyeXB0bydcclxuaW1wb3J0IHtcclxuICBjbG9zZVN5bmMsXHJcbiAgbWtkaXJTeW5jLFxyXG4gIG9wZW5TeW5jLFxyXG4gIHJlYWRGaWxlU3luYyxcclxuICByZWFkZGlyU3luYyxcclxuICByZWFkU3luYyxcclxuICByZW5hbWVTeW5jLFxyXG4gIHN0YXRTeW5jLFxyXG4gIHVubGlua1N5bmMsXHJcbiAgd3JpdGVGaWxlU3luYyxcclxuICB3cml0ZVN5bmMsXHJcbn0gZnJvbSAnbm9kZTpmcydcclxuaW1wb3J0IHsgYXBwZW5kRmlsZSB9IGZyb20gJ25vZGU6ZnMvcHJvbWlzZXMnXHJcbmltcG9ydCB7IGpvaW4gfSBmcm9tICdub2RlOnBhdGgnXHJcblxyXG5pbXBvcnQgdHlwZSB7IExvZ1NpbmsgfSBmcm9tICcuLi9jb3JlL2xvZ2dlci5qcydcclxuaW1wb3J0IHR5cGUgeyBGZWVkUmVjb3JkIH0gZnJvbSAnLi90eXBlcy5qcydcclxuXHJcbi8qKiBcdTY1RTVcdTUyMDZcdTcyNDdcdTY1ODdcdTRFRjZcdTU0MERcdUZGMUFmZWVkL1lZWVktTU0tREQuanNvbmxcdTMwMDIgKi9cclxuY29uc3QgU0hBUkRfUEFUVEVSTiA9IC9eXFxkezR9LVxcZHsyfS1cXGR7Mn1cXC5qc29ubCQvXHJcblxyXG4vKiogXHU1NDJGXHU1MkE4XHU2NUY2XHU5MUNEXHU1RUZBXHU1RTQyXHU3QjQ5XHU3RDIyXHU1RjE1XHU1NkRFXHU2NTNFXHU3Njg0XHU2NzAwXHU4RkQxXHU1OTI5XHU2NTcwXHUzMDAyICovXHJcbmNvbnN0IElOREVYX0RBWVMgPSAyXHJcblxyXG4vKiogXHU4QkZCXHU1M0Q2XHU2NUY2XHU3QjVCXHU5MDA5XHU3NTI4XHU3Njg0XHU0RTAwXHU3RUM0XHU2NzYxXHU0RUY2XHVGRjA4XHU1MTY4XHU5MEU4XHU1M0VGXHU5MDA5XHVGRjBDXHU5MEZEXHU3RUQ5XHU1QzMxXHU2NjJGXHU0RUE0XHU5NkM2XHVGRjA5XHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgUmVhZE9wdGlvbnMge1xyXG4gIC8qKiBcdThENzdcdTU5Q0JcdTRFOEJcdTRFRjZcdTY1RjZcdTk1RjRcdUZGMDhcdTU0MkJcdUZGMDlcdTMwMDIgKi9cclxuICBmcm9tQXQ/OiBudW1iZXJcclxuICAvKiogXHU3RUQzXHU2NzVGXHU0RThCXHU0RUY2XHU2NUY2XHU5NUY0XHVGRjA4XHU1NDJCXHVGRjA5XHUzMDAyICovXHJcbiAgdG9BdD86IG51bWJlclxyXG4gIC8qKiBcdTUzRUFcdTUzRDZcdTYzMDkgYXQgXHU1MzQ3XHU1RThGXHU1NDBFXHU3Njg0XHU2NzAwXHU1NDBFIGxpbWl0IFx1Njc2MVx1RkYwOFx1NTM3M1x1MzAwQ1x1NjcwMFx1OEZEMSBOIFx1Njc2MVx1MzAwRFx1RkYwOVx1MzAwMiAqL1xyXG4gIGxpbWl0PzogbnVtYmVyXHJcbn1cclxuXHJcbi8qKiBmZWVkIFx1NTFGQVx1NTNFM1x1RkYxQVx1NTE5OVx1NTE2NVx1MzAwMVx1OEJGQlx1NTNENlx1MzAwMVx1NjRBNFx1NTZERVx1NTg5M1x1Nzg5MVx1MzAwMVx1NTIzN1x1NzZEOFx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIEZlZWQge1xyXG4gIC8qKiBcdTVCOUVcdTY1RjZcdThERUZcdTVGODRcdUZGMUFcdTUzQkJcdTkxQ0RcdTU0MEVcdThGREJcdTdGMTNcdTUxQjJcdUZGMENcdThGRDRcdTU2REVcdTY1QjBcdTU4OUVcdTY3NjFcdTY1NzBcdUZGMDhcdTVFNDJcdTdCNDlcdTU0N0RcdTRFMkRcdTRFMERcdThCQTFcdUZGMDlcdTMwMDIgKi9cclxuICBhcHBlbmQocmVjczogRmVlZFJlY29yZFtdKTogbnVtYmVyXHJcbiAgLyoqIFx1NTZERVx1ODg2NVx1OERFRlx1NUY4NFx1RkYxQVx1NTQwQ1x1NEUwQVx1RkYwQ1x1OEJFRFx1NEU0OVx1NEUwQVx1NUYzQVx1OEMwM1x1MzAwQ1x1NURGMlx1N0VDRlx1NjcwOVx1NUMzMVx1OERGM1x1OEZDN1x1MzAwRFx1MzAwMiAqL1xyXG4gIGFwcGVuZElmQWJzZW50KHJlY3M6IEZlZWRSZWNvcmRbXSk6IG51bWJlclxyXG4gIC8qKiBcdTYzMDlcdTRGMUFcdThCRERcdThCRkJcdTUzRDZcdUZGMUFcdTUzRUFcdTYzMDkgY2hhdElkIFx1OEZDN1x1NkVFNFx1RkYwQ1x1OEY5M1x1NTFGQVx1NEUwMFx1NUY4Qlx1NjMwOSBhdCBcdTUzNDdcdTVFOEZcdTMwMDIgKi9cclxuICByZWFkKGNoYXRJZDogc3RyaW5nLCBvcHRzPzogUmVhZE9wdGlvbnMpOiBGZWVkUmVjb3JkW11cclxuICAvKiogXHU2NEE0XHU1NkRFXHU1ODkzXHU3ODkxXHVGRjFBXHU2MjhBXHU4QkU1XHU0RjFBXHU4QkREXHU4QkU1IG1pZCBcdTc2ODRcdTg4NENcdTY1MzlcdTYyMTAgcmVjYWxsZWQ6dHJ1ZVx1RkYwQ1x1NTM5Rlx1NjU4N1x1NEZERFx1NzU1OVx1RkYxQlx1NjI3RVx1NEUwRFx1NTIzMFx1OEZENFx1NTZERSBmYWxzZVx1MzAwMiAqL1xyXG4gIG1hcmtSZWNhbGxlZChjaGF0SWQ6IHN0cmluZywgbWlkOiBzdHJpbmcpOiBib29sZWFuXHJcbiAgLyoqIFx1NjMwOVx1NEYxQVx1OEJERFx1NkUwNVx1OTY2NFx1RkYxQVx1OTFDRFx1NTE5OVx1NjVFNVx1NTIwNlx1NzI0N1x1NTI1NFx1OTY2NFx1OEJFNVx1NEYxQVx1OEJERFx1NzY4NFx1ODg0Q1x1RkYwOFx1NTE0OFx1NTE5OVx1NEUzNFx1NjVGNlx1NjU4N1x1NEVGNlx1NTE4RFx1NjUzOVx1NTQwRFx1RkYwOVx1RkYwQ1x1OEZENFx1NTZERVx1NTIyMFx1OTY2NFx1Njc2MVx1NjU3MFx1MzAwMiAqL1xyXG4gIHJlbW92ZUNoYXQoY2hhdElkOiBzdHJpbmcpOiBQcm9taXNlPG51bWJlcj5cclxuICAvKiogXHU2MjhBXHU3RjEzXHU1MUIyXHU1MTY4XHU5MEU4XHU4NDNEXHU3NkQ4XHVGRjA4XHU1RTc2XHU1M0QxXHU4QzAzXHU3NTI4XHU4MUVBXHU1MkE4XHU2MzkyXHU5NjFGXHVGRjBDXHU3QjQ5XHU3Njg0XHU2NjJGXHU5NjFGXHU1MjE3XHU1QzNFXHVGRjA5XHUzMDAyICovXHJcbiAgZmx1c2goKTogUHJvbWlzZTx2b2lkPlxyXG4gIC8qKiBcdThGRDBcdTg4NENcdTY1RjZcdTRGNTNcdTY4QzBcdTY1NzBcdTVCNTdcdUZGMUFcdThCRkJcdTUzRDZcdTkwNDdcdTUyMzBcdTc2ODRcdTU3NEZcdTg4NENcdTY1NzBcdTMwMDFcdTY3MkFcdTg0M0RcdTc2RDhcdTY3NjFcdTY1NzBcdTMwMDFcdTY1RTVcdTUyMDZcdTcyNDdcdTRFMkFcdTY1NzBcdTMwMDIgKi9cclxuICBzdGF0cygpOiB7IGJhZExpbmVzOiBudW1iZXI7IGJ1ZmZlcmVkOiBudW1iZXI7IGZpbGVzOiBudW1iZXIgfVxyXG4gIC8qKiBcdTUwNUNcdTVCOUFcdTY1RjZcdTU2NjhcdTVFNzZcdTVGM0FcdTUyMzYgZmx1c2hcdUZGMENcdTRFNEJcdTU0MEVcdTRFMERcdTUxOERcdTUxOTlcdTc2RDhcdTMwMDIgKi9cclxuICBjbG9zZSgpOiBQcm9taXNlPHZvaWQ+XHJcbn1cclxuXHJcbi8qKiBcdTYyNTNcdTVGMDAgZmVlZCBcdTk3MDBcdTg5ODFcdTc2ODRcdTRGOURcdThENTZcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBPcGVuRmVlZE9wdGlvbnMge1xyXG4gIC8qKiBcdTYzRDJcdTRFRjZcdTY1NzBcdTYzNkVcdTY4MzlcdTc2RUVcdTVGNTVcdUZGMUJcdTY1RTVcdTUyMDZcdTcyNDdcdTVCOUVcdTk2NDVcdTg0M0RcdTU3MjggPGRhdGFEaXI+L2ZlZWQvIFx1NEUwQlx1MzAwMiAqL1xyXG4gIGRhdGFEaXI6IHN0cmluZ1xyXG4gIC8qKiBcdTUzRDZcdTVGNTNcdTUyNERcdTY1RjZcdTUyM0JcdUZGMENcdTlFRDhcdThCQTQgRGF0ZS5ub3dcdUZGMUJcdTZENEJcdThCRDVcdTZDRThcdTUxNjVcdTUwNDdcdTY1RjZcdTk0OUZcdUZGMDhcdTUyMDZcdTcyNDdcdTY1RTVcdTY3MUZcdTMwMDFcdTRGRERcdTc1NTlcdTY3MUZcdTkwRkRcdTk3NjBcdTVCODNcdUZGMDlcdTMwMDIgKi9cclxuICBub3c/OiAoKSA9PiBudW1iZXJcclxuICAvKiogXHU1QjlBXHU2NUY2XHU1MjM3XHU3NkQ4XHU5NUY0XHU5Njk0XHVGRjA4bXNcdUZGMDlcdUZGMENcdTlFRDhcdThCQTQgMjAwXHUzMDAyICovXHJcbiAgZmx1c2hJbnRlcnZhbE1zPzogbnVtYmVyXHJcbiAgLyoqIFx1N0YxM1x1NTFCMlx1NTIzMFx1NTkxQVx1NUMxMVx1Njc2MVx1N0FDQlx1NTM3M1x1NTIzN1x1NzZEOFx1RkYwQ1x1OUVEOFx1OEJBNCA1MFx1MzAwMiAqL1xyXG4gIGZsdXNoVGhyZXNob2xkPzogbnVtYmVyXHJcbiAgLyoqIFx1NjVFNVx1NTIwNlx1NzI0N1x1NEZERFx1NzU1OVx1NTkyOVx1NjU3MFx1RkYwQ1x1OUVEOFx1OEJBNCAzMFx1RkYxQlx1OEQ4NVx1NjcxRlx1NTcyOFx1NTQyRlx1NTJBOFx1NTQ4Q1x1OERFOFx1NTkyOVx1NjVGNlx1NTIyMFx1OTY2NFx1MzAwMiAqL1xyXG4gIHJldGVudGlvbkRheXM/OiBudW1iZXJcclxuICAvKiogXHU2NUU1XHU1RkQ3XHU1MUZBXHU1M0UzXHVGRjFBXHU1MjM3XHU3NkQ4XHU1OTMxXHU4RDI1XHUzMDAxXHU2RTA1XHU3NDA2XHU1OTMxXHU4RDI1XHU2NUY2XHU1NDRBXHU4QjY2XHUzMDAyICovXHJcbiAgbG9nPzogTG9nU2lua1xyXG59XHJcblxyXG4vKiogXHU3RjEzXHU1MUIyXHU5MUNDXHU3Njg0XHU0RTAwXHU2NzYxXHVGRjFBXHU1RTI2XHU0RTBBXHU1MTk5XHU1MTY1XHU1RjUzXHU1OTI5XHVGRjBDXHU0RkREXHU4QkMxXHU4REU4XHU1OTI5IGZsdXNoIFx1NEVDRFx1ODBGRFx1NTIwNlx1NTIzMFx1NkI2M1x1Nzg2RVx1NTIwNlx1NzI0N1x1MzAwMiAqL1xyXG5pbnRlcmZhY2UgUGVuZGluZyB7XHJcbiAgcmVjOiBGZWVkUmVjb3JkXHJcbiAgZGF5OiBzdHJpbmdcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NUU0Mlx1N0I0OVx1OTUyRVx1RkYxQWNoYXRJZCArICcjJyArIChtaWQgfHwgc2VxIHx8IHNoYTEoYXR8dWlkfHRleHQpKVx1MzAwMlxyXG4gKiBcdTRFMDlcdTdFQTdcdTU2REVcdTkwMDBcdTRGRERcdThCQzFcdTMwMENtaWQgXHU3RjNBXHU1OTMxXHU5MDAwIHNlcVx1RkYwQ1x1NEUyNFx1ODAwNVx1OTBGRFx1N0YzQVx1NTkzMVx1OTAwMFx1NTE4NVx1NUJCOVx1NTRDOFx1NUUwQ1x1MzAwRFx1MzAwMlxyXG4gKiBAcGFyYW0gcmVjIGZlZWQgXHU4QkIwXHU1RjU1XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NUU0Mlx1N0I0OVx1OTUyRVx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIGlkZW1wb3RlbmN5S2V5KHJlYzogRmVlZFJlY29yZCk6IHN0cmluZyB7XHJcbiAgY29uc3QgaWQgPVxyXG4gICAgcmVjLm1pZCB8fFxyXG4gICAgKHJlYy5zZXEgIT09IG51bGwgPyBTdHJpbmcocmVjLnNlcSkgOiBjcmVhdGVIYXNoKCdzaGExJykudXBkYXRlKGAke3JlYy5hdH18JHtyZWMudWlkfXwke3JlYy50ZXh0fWApLmRpZ2VzdCgnaGV4JykpXHJcbiAgcmV0dXJuIGAke3JlYy5jaGF0SWR9IyR7aWR9YFxyXG59XHJcblxyXG4vKipcclxuICogXHU2MjhBXHU2QkVCXHU3OUQyXHU2NUY2XHU5NUY0XHU2MjMzXHU2ODNDXHU1RjBGXHU1MzE2XHU2MjEwXHU2NzJDXHU1NzMwXHU2NUU1XHU2NzFGXHVGRjA4eXl5eS1NTS1kZFx1RkYwOVx1RkYwQ1x1NTIwNlx1NzI0N1x1NjU4N1x1NEVGNlx1NTQwRFx1NzUyOFx1MzAwMlxyXG4gKiBAcGFyYW0gdHMgXHU2QkVCXHU3OUQyXHU2NUY2XHU5NUY0XHU2MjMzXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NjcyQ1x1NTczMFx1NjVFNVx1NjcxRlx1NUI1N1x1N0IyNlx1NEUzMlx1MzAwMlxyXG4gKi9cclxuZnVuY3Rpb24gZGF5S2V5KHRzOiBudW1iZXIpOiBzdHJpbmcge1xyXG4gIGNvbnN0IGQgPSBuZXcgRGF0ZSh0cylcclxuICBjb25zdCBwYWQgPSAobjogbnVtYmVyKTogc3RyaW5nID0+IFN0cmluZyhuKS5wYWRTdGFydCgyLCAnMCcpXHJcbiAgcmV0dXJuIGAke2QuZ2V0RnVsbFllYXIoKX0tJHtwYWQoZC5nZXRNb250aCgpICsgMSl9LSR7cGFkKGQuZ2V0RGF0ZSgpKX1gXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTg5RTNcdTY3OTBcdTRFMDBcdTg4NEMgSlNPTkxcdUZGMUJcdTdBN0FcdTg4NENcdThGRDRcdTU2REUgbnVsbCBcdTRFMTRcdTRFMERcdTdCOTdcdTU3NEZcdTg4NENcdUZGMENcdTdFRDNcdTY3ODRcdTRFMERcdTVCRjlcdThGRDRcdTU2REUgbnVsbCBcdTRFMTRcdTdCOTdcdTU3NEZcdTg4NENcdTMwMDJcclxuICogQHBhcmFtIGxpbmUgXHU0RTAwXHU4ODRDXHU1MzlGXHU2NTg3XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1OEJCMFx1NUY1NVx1NjIxNiBudWxsXHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiBwYXJzZUxpbmUobGluZTogc3RyaW5nKTogRmVlZFJlY29yZCB8IG51bGwge1xyXG4gIGlmIChsaW5lLnRyaW0oKSA9PT0gJycpIHJldHVybiBudWxsXHJcbiAgdHJ5IHtcclxuICAgIGNvbnN0IHZhbHVlID0gSlNPTi5wYXJzZShsaW5lKSBhcyBGZWVkUmVjb3JkXHJcbiAgICBpZiAodmFsdWUgJiYgdHlwZW9mIHZhbHVlLmNoYXRJZCA9PT0gJ3N0cmluZycgJiYgdHlwZW9mIHZhbHVlLmF0ID09PSAnbnVtYmVyJykgcmV0dXJuIHZhbHVlXHJcbiAgfSBjYXRjaCB7XHJcbiAgICAvLyBcdTUzNEFcdTg4NENcdTUxOTlcdTUxNjVcdTY2MkZcdTVEMjlcdTZFODNcdTU0MEVcdTc2ODRcdTZCNjNcdTVFMzhcdTczQjBcdThDNjFcdUZGMENcdTRFQTRcdTdFRDlcdThDMDNcdTc1MjhcdTY1QjlcdThCQTFcdTY1NzBcclxuICB9XHJcbiAgcmV0dXJuIG51bGxcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NjI1M1x1NUYwMCBmZWVkXHVGRjFBXHU3ODZFXHU0RkREXHU3NkVFXHU1RjU1XHU1QjU4XHU1NzI4XHUzMDAxXHU2RTA1XHU3NDA2XHU4RDg1XHU2NzFGXHU1MjA2XHU3MjQ3XHUzMDAxXHU5MUNEXHU2NTNFXHU2NzAwXHU4RkQxXHU0RTI0XHU1OTI5XHU5MUNEXHU1RUZBXHU1RTQyXHU3QjQ5XHU3RDIyXHU1RjE1XHUzMDAyXHJcbiAqIEBwYXJhbSBvcHRpb25zIFx1ODlDMSBPcGVuRmVlZE9wdGlvbnNcdTMwMDJcclxuICogQHJldHVybnMgZmVlZCBcdTUxRkFcdTUzRTNcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBvcGVuRmVlZChvcHRpb25zOiBPcGVuRmVlZE9wdGlvbnMpOiBGZWVkIHtcclxuICBjb25zdCBub3cgPSBvcHRpb25zLm5vdyA/PyBEYXRlLm5vd1xyXG4gIGNvbnN0IGZsdXNoSW50ZXJ2YWxNcyA9IG9wdGlvbnMuZmx1c2hJbnRlcnZhbE1zID8/IDIwMFxyXG4gIGNvbnN0IGZsdXNoVGhyZXNob2xkID0gb3B0aW9ucy5mbHVzaFRocmVzaG9sZCA/PyA1MFxyXG4gIGNvbnN0IHJldGVudGlvbkRheXMgPSBNYXRoLm1heCgxLCBvcHRpb25zLnJldGVudGlvbkRheXMgPz8gMzApXHJcbiAgY29uc3QgbG9nID0gb3B0aW9ucy5sb2dcclxuICBjb25zdCBmZWVkRGlyID0gam9pbihvcHRpb25zLmRhdGFEaXIsICdmZWVkJylcclxuICBta2RpclN5bmMoZmVlZERpciwgeyByZWN1cnNpdmU6IHRydWUgfSlcclxuXHJcbiAgLyoqIFx1NUU0Mlx1N0I0OVx1N0QyMlx1NUYxNVx1RkYxQVx1NTNFQVx1NEZERFx1NzU1OVx1NjcwMFx1OEZEMVx1NEUyNFx1NTkyOVx1NzY4NCBrZXlcdUZGMENcdTU0MkZcdTUyQThcdTY1RjZcdTkxQ0RcdTY1M0VcdTkxQ0RcdTVFRkFcdTMwMDIgKi9cclxuICBjb25zdCBpbmRleCA9IG5ldyBTZXQ8c3RyaW5nPigpXHJcbiAgLyoqIFx1NUY4NVx1NTE5OVx1N0YxM1x1NTFCMlx1MzAwMiAqL1xyXG4gIGNvbnN0IGJ1ZmZlcjogUGVuZGluZ1tdID0gW11cclxuICAvKiogXHU2QjYzXHU1NzI4XHU1MTk5XHU1MTY1XHU3OEMxXHU3NkQ4XHU3Njg0XHU0RTAwXHU2Mjc5XHVGRjA4XHU4QkZCXHU1M0Q2XHU2NUY2XHU4OTgxXHU1NDA4XHU1RTc2XHVGRjBDXHU5MDdGXHU1MTREXHU1MjFBIGZsdXNoIFx1NUMzMVx1MzAwQ1x1NkQ4OFx1NTkzMVx1MzAwRFx1RkYwOVx1MzAwMiAqL1xyXG4gIGNvbnN0IGluZmxpZ2h0OiBGZWVkUmVjb3JkW10gPSBbXVxyXG4gIC8qKiBcdThCRkJcdTUzRDZcdTY1RjZcdTkwNDdcdTUyMzBcdTc2ODRcdTU3NEZcdTg4NENcdUZGMDhmaWxlI2xpbmUgXHU1M0JCXHU5MUNEXHVGRjBDXHU5MUNEXHU1OTBEIHJlYWQgXHU0RTBEXHU5MUNEXHU1OTBEXHU4QkExXHU2NTcwXHVGRjA5XHUzMDAyICovXHJcbiAgY29uc3QgYmFkS2V5cyA9IG5ldyBTZXQ8c3RyaW5nPigpXHJcbiAgLyoqIFx1NTE5OVx1NTE2NVx1OTAxNFx1NEUyRFx1ODhBQlx1NjRBNFx1NTZERVx1NzY4NFx1OEJCMFx1NUY1NVx1RkYwQ1x1N0I0OVx1OEZEOVx1NjI3OVx1NTE5OVx1NUI4Q1x1NTE4RFx1ODg2NVx1NTg5M1x1Nzg5MVx1MzAwMiAqL1xyXG4gIGNvbnN0IHBlbmRpbmdSZWNhbGwgPSBuZXcgTWFwPHN0cmluZywgeyBjaGF0SWQ6IHN0cmluZzsgbWlkOiBzdHJpbmcgfT4oKVxyXG4gIC8qKiBcdTUxOTlcdTc2RDhcdTk2MUZcdTUyMTdcdUZGMUFcdTYyNDBcdTY3MDlcdTYyNzlcdTZCMjFcdTRFMzJcdTg4NENcdTYyNjdcdTg4NENcdUZGMENcdTRGRERcdThCQzFcdTg0M0RcdTc2RDhcdTk4N0FcdTVFOEZcdTMwMDIgKi9cclxuICBsZXQgd3JpdGluZzogUHJvbWlzZTx2b2lkPiA9IFByb21pc2UucmVzb2x2ZSgpXHJcbiAgLyoqIFx1NUI5QVx1NjVGNlx1NTIzN1x1NzZEOFx1NTNFNVx1NjdDNFx1MzAwMiAqL1xyXG4gIGxldCB0aW1lcjogUmV0dXJuVHlwZTx0eXBlb2Ygc2V0VGltZW91dD4gfCBudWxsID0gbnVsbFxyXG4gIGxldCBjbG9zZWQgPSBmYWxzZVxyXG5cclxuICAvKipcclxuICAgKiBcdTUyMTdcdTUxRkFcdTVGNTNcdTUyNERcdTYyNDBcdTY3MDlcdTY1RTVcdTUyMDZcdTcyNDdcdTY1ODdcdTRFRjZcdTU0MERcdUZGMDhcdTUzNDdcdTVFOEYgPSBcdTY1RjZcdTk1RjRcdTUzNDdcdTVFOEZcdUZGMDlcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY1ODdcdTRFRjZcdTU0MERcdTY1NzBcdTdFQzRcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBzaGFyZE5hbWVzKCk6IHN0cmluZ1tdIHtcclxuICAgIHRyeSB7XHJcbiAgICAgIHJldHVybiByZWFkZGlyU3luYyhmZWVkRGlyKVxyXG4gICAgICAgIC5maWx0ZXIoKG5hbWUpID0+IFNIQVJEX1BBVFRFUk4udGVzdChuYW1lKSlcclxuICAgICAgICAuc29ydCgpXHJcbiAgICB9IGNhdGNoIHtcclxuICAgICAgcmV0dXJuIFtdXHJcbiAgICB9XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdThCRkJcdTRFMDBcdTRFMkFcdTY1RTVcdTUyMDZcdTcyNDdcdTc2ODRcdTUxNjhcdTkwRThcdTg4NENcdUZGMDhcdThCRkJcdTRFMERcdTUyMzBcdTVDMzFcdTVGNTNcdTdBN0FcdTY1ODdcdTRFRjZcdUZGMDlcdTMwMDJcclxuICAgKiBAcGFyYW0gbmFtZSBcdTUyMDZcdTcyNDdcdTY1ODdcdTRFRjZcdTU0MERcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTg4NENcdTY1NzBcdTdFQzRcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiByZWFkU2hhcmQobmFtZTogc3RyaW5nKTogc3RyaW5nW10ge1xyXG4gICAgdHJ5IHtcclxuICAgICAgcmV0dXJuIHJlYWRGaWxlU3luYyhqb2luKGZlZWREaXIsIG5hbWUpLCAndXRmOCcpLnNwbGl0KCdcXG4nKVxyXG4gICAgfSBjYXRjaCB7XHJcbiAgICAgIHJldHVybiBbXVxyXG4gICAgfVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU0RkREXHU4QkMxXHU1MjA2XHU3MjQ3XHU0RUU1XHU2MzYyXHU4ODRDXHU3RUQzXHU1QzNFXHVGRjFBXHU1RDI5XHU2RTgzXHU1M0VGXHU4MEZEXHU3NTU5XHU0RTBCXHU2Q0ExXHU2NzA5XHU2MzYyXHU4ODRDXHU3Njg0XHU1MzRBXHU4ODRDXHVGRjBDXHU5MUNEXHU1NDJGXHU1NDBFXHU2NUIwXHU4QkIwXHU1RjU1XHU0RjFBXHU3NkY0XHU2M0E1XHU3Qzk4XHU1NzI4XHU1QjgzXHU1NDBFXHU5NzYyXHVGRjBDXHJcbiAgICogXHU4RkRFXHU1RTI2XHU2MjhBXHU5MUNEXHU1NDJGXHU1NDBFXHU3Njg0XHU3QjJDXHU0RTAwXHU2NzYxXHU0RTVGXHU1M0Q4XHU2MjEwXHU1NzRGXHU4ODRDXHU4MDBDXHU2QzM4XHU0RTQ1XHU0RTIyXHU1OTMxXHUzMDAyXHU4RkQ5XHU5MUNDXHU1M0VBXHU4ODY1XHU0RTAwXHU0RTJBICdcXG4nXHVGRjBDXHU0RTBEXHU2NTM5XHU1MkE4XHU0RUZCXHU0RjU1XHU1REYyXHU2NzA5XHU1MTg1XHU1QkI5XHUzMDAyXHJcbiAgICogQHBhcmFtIG5hbWUgXHU1MjA2XHU3MjQ3XHU2NTg3XHU0RUY2XHU1NDBEXHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gZW5zdXJlVHJhaWxpbmdOZXdsaW5lKG5hbWU6IHN0cmluZyk6IHZvaWQge1xyXG4gICAgY29uc3QgcGF0aCA9IGpvaW4oZmVlZERpciwgbmFtZSlcclxuICAgIGxldCBmZDogbnVtYmVyIHwgbnVsbCA9IG51bGxcclxuICAgIHRyeSB7XHJcbiAgICAgIGNvbnN0IHNpemUgPSBzdGF0U3luYyhwYXRoKS5zaXplXHJcbiAgICAgIGlmIChzaXplID09PSAwKSByZXR1cm5cclxuICAgICAgZmQgPSBvcGVuU3luYyhwYXRoLCAncisnKVxyXG4gICAgICBjb25zdCBsYXN0ID0gQnVmZmVyLmFsbG9jKDEpXHJcbiAgICAgIHJlYWRTeW5jKGZkLCBsYXN0LCAwLCAxLCBzaXplIC0gMSlcclxuICAgICAgaWYgKGxhc3RbMF0gPT09IDB4MGEpIHJldHVyblxyXG4gICAgICB3cml0ZVN5bmMoZmQsICdcXG4nLCBzaXplKVxyXG4gICAgICBsb2c/Lndhcm4oYGZlZWQgXHU1MjA2XHU3MjQ3ICR7bmFtZX0gXHU2NzJCXHU1QzNFXHU3RjNBXHU2MzYyXHU4ODRDXHVGRjA4XHU3NTkxXHU0RjNDXHU1RDI5XHU2RTgzXHU1MzRBXHU4ODRDXHVGRjA5XHVGRjBDXHU1REYyXHU4ODY1XHU2MzYyXHU4ODRDXHU5Njk0XHU3OUJCXHVGRjBDXHU4QkZCXHU1M0Q2XHU2NUY2XHU0RjFBXHU4REYzXHU4RkM3XHU4QkU1XHU4ODRDYClcclxuICAgIH0gY2F0Y2ggKGVycikge1xyXG4gICAgICBsb2c/Lndhcm4oYGZlZWQgXHU1MjA2XHU3MjQ3XHU4ODY1XHU2MzYyXHU4ODRDXHU1OTMxXHU4RDI1XHVGRjFBJHtuYW1lfSAke2VyciBpbnN0YW5jZW9mIEVycm9yID8gZXJyLm1lc3NhZ2UgOiBTdHJpbmcoZXJyKX1gKVxyXG4gICAgfSBmaW5hbGx5IHtcclxuICAgICAgaWYgKGZkICE9PSBudWxsKSBjbG9zZVN5bmMoZmQpXHJcbiAgICB9XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTUyMjBcdTk2NjRcdThEODVcdThGQzdcdTRGRERcdTc1NTlcdTY3MUZcdTc2ODRcdTY1RTVcdTUyMDZcdTcyNDdcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBjbGVhbnVwKCk6IHZvaWQge1xyXG4gICAgY29uc3Qga2VlcCA9IG5ldyBTZXQ8c3RyaW5nPigpXHJcbiAgICBmb3IgKGxldCBpID0gMDsgaSA8IHJldGVudGlvbkRheXM7IGkgKz0gMSkga2VlcC5hZGQoZGF5S2V5KG5vdygpIC0gaSAqIDg2XzQwMF8wMDApKVxyXG4gICAgZm9yIChjb25zdCBuYW1lIG9mIHNoYXJkTmFtZXMoKSkge1xyXG4gICAgICBpZiAoa2VlcC5oYXMobmFtZS5zbGljZSgwLCAxMCkpKSBjb250aW51ZVxyXG4gICAgICB0cnkge1xyXG4gICAgICAgIHVubGlua1N5bmMoam9pbihmZWVkRGlyLCBuYW1lKSlcclxuICAgICAgfSBjYXRjaCB7XHJcbiAgICAgICAgbG9nPy53YXJuKGBmZWVkIFx1NTIwNlx1NzI0N1x1NTIyMFx1OTY2NFx1NTkzMVx1OEQyNVx1RkYwQ1x1NEZERFx1NzU1OVx1RkYxQSR7bmFtZX1gKVxyXG4gICAgICB9XHJcbiAgICB9XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTkxQ0RcdTY1M0VcdTY3MDBcdThGRDFcdTRFMjRcdTU5MjlcdTc2ODRcdTUyMDZcdTcyNDdcdUZGMENcdTkxQ0RcdTVFRkFcdTVFNDJcdTdCNDlcdTdEMjJcdTVGMTVcdUZGMDhcdTU3NEZcdTg4NENcdThERjNcdThGQzdcdUZGMENcdTRFMERcdTU0NEFcdThCNjZcdTUyMzdcdTVDNEZcdUZGMDlcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiByZWJ1aWxkSW5kZXgoKTogdm9pZCB7XHJcbiAgICBjb25zdCByZWNlbnQgPSBuZXcgU2V0PHN0cmluZz4oKVxyXG4gICAgZm9yIChsZXQgaSA9IDA7IGkgPCBJTkRFWF9EQVlTOyBpICs9IDEpIHJlY2VudC5hZGQoZGF5S2V5KG5vdygpIC0gaSAqIDg2XzQwMF8wMDApKVxyXG4gICAgZm9yIChjb25zdCBuYW1lIG9mIHNoYXJkTmFtZXMoKSkge1xyXG4gICAgICBpZiAoIXJlY2VudC5oYXMobmFtZS5zbGljZSgwLCAxMCkpKSBjb250aW51ZVxyXG4gICAgICBmb3IgKGNvbnN0IGxpbmUgb2YgcmVhZFNoYXJkKG5hbWUpKSB7XHJcbiAgICAgICAgY29uc3QgcmVjID0gcGFyc2VMaW5lKGxpbmUpXHJcbiAgICAgICAgaWYgKHJlYykgaW5kZXguYWRkKGlkZW1wb3RlbmN5S2V5KHJlYykpXHJcbiAgICAgIH1cclxuICAgIH1cclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NTcyOFx1NjVFNVx1NTIwNlx1NzI0N1x1OTFDQ1x1NjI3RVx1NTIzMFx1NjdEMFx1Njc2MVx1NkQ4OFx1NjA2Rlx1NUU3Nlx1NjI4QSByZWNhbGxlZCBcdTY1MzlcdTYyMTAgdHJ1ZVx1RkYwOFx1NTE0OFx1NTE5OVx1NEUzNFx1NjVGNlx1NjU4N1x1NEVGNlx1NTE4RFx1NjUzOVx1NTQwRFx1RkYwOVx1MzAwMlxyXG4gICAqIEBwYXJhbSBjaGF0SWQgXHU0RjFBXHU4QkREIGlkXHUzMDAyXHJcbiAgICogQHBhcmFtIG1pZCBcdTZEODhcdTYwNkYgaWRcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTYyN0VcdTUyMzBcdTVFNzZcdTU5MDRcdTc0MDZcdThGRDRcdTU2REUgdHJ1ZVx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIHBhdGNoU2hhcmQoY2hhdElkOiBzdHJpbmcsIG1pZDogc3RyaW5nKTogYm9vbGVhbiB7XHJcbiAgICBmb3IgKGNvbnN0IG5hbWUgb2Ygc2hhcmROYW1lcygpLnJldmVyc2UoKSkge1xyXG4gICAgICBjb25zdCBwYXRoID0gam9pbihmZWVkRGlyLCBuYW1lKVxyXG4gICAgICBsZXQgdGV4dDogc3RyaW5nXHJcbiAgICAgIHRyeSB7XHJcbiAgICAgICAgdGV4dCA9IHJlYWRGaWxlU3luYyhwYXRoLCAndXRmOCcpXHJcbiAgICAgIH0gY2F0Y2gge1xyXG4gICAgICAgIGNvbnRpbnVlXHJcbiAgICAgIH1cclxuICAgICAgY29uc3QgbGluZXMgPSB0ZXh0LnNwbGl0KCdcXG4nKVxyXG4gICAgICBsZXQgaGl0ID0gZmFsc2VcclxuICAgICAgZm9yIChsZXQgaSA9IDA7IGkgPCBsaW5lcy5sZW5ndGg7IGkgKz0gMSkge1xyXG4gICAgICAgIGNvbnN0IGxpbmUgPSBsaW5lc1tpXVxyXG4gICAgICAgIGlmIChsaW5lID09PSB1bmRlZmluZWQgfHwgIWxpbmUuaW5jbHVkZXMobWlkKSkgY29udGludWVcclxuICAgICAgICBjb25zdCByZWMgPSBwYXJzZUxpbmUobGluZSlcclxuICAgICAgICBpZiAoIXJlYyB8fCByZWMuY2hhdElkICE9PSBjaGF0SWQgfHwgcmVjLm1pZCAhPT0gbWlkKSBjb250aW51ZVxyXG4gICAgICAgIGlmIChyZWMucmVjYWxsZWQpIHJldHVybiB0cnVlXHJcbiAgICAgICAgbGluZXNbaV0gPSBKU09OLnN0cmluZ2lmeSh7IC4uLnJlYywgcmVjYWxsZWQ6IHRydWUgfSlcclxuICAgICAgICBoaXQgPSB0cnVlXHJcbiAgICAgIH1cclxuICAgICAgaWYgKCFoaXQpIGNvbnRpbnVlXHJcbiAgICAgIHRyeSB7XHJcbiAgICAgICAgY29uc3QgdG1wID0gYCR7cGF0aH0udG1wLSR7cHJvY2Vzcy5waWR9YFxyXG4gICAgICAgIHdyaXRlRmlsZVN5bmModG1wLCBsaW5lcy5qb2luKCdcXG4nKSwgJ3V0ZjgnKVxyXG4gICAgICAgIHJlbmFtZVN5bmModG1wLCBwYXRoKVxyXG4gICAgICAgIHJldHVybiB0cnVlXHJcbiAgICAgIH0gY2F0Y2ggKGVycikge1xyXG4gICAgICAgIGxvZz8ud2FybihgZmVlZCBcdTY0QTRcdTU2REVcdTU4OTNcdTc4OTFcdTUxOTlcdTUxNjVcdTU5MzFcdThEMjVcdUZGMUEke25hbWV9ICR7ZXJyIGluc3RhbmNlb2YgRXJyb3IgPyBlcnIubWVzc2FnZSA6IFN0cmluZyhlcnIpfWApXHJcbiAgICAgICAgcmV0dXJuIGZhbHNlXHJcbiAgICAgIH1cclxuICAgIH1cclxuICAgIHJldHVybiBmYWxzZVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU1MDVDXHU2Mzg5XHU1QjlBXHU2NUY2XHU1NjY4XHVGRjA4XHU1MjM3XHU3NkQ4XHU1MjREXHU1MTQ4XHU1MDVDXHVGRjBDXHU5MDdGXHU1MTREXHU5MUNEXHU1OTBEXHU4OUU2XHU1M0QxXHVGRjA5XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gY2xlYXJUaW1lcigpOiB2b2lkIHtcclxuICAgIGlmICh0aW1lciA9PT0gbnVsbCkgcmV0dXJuXHJcbiAgICBjbGVhclRpbWVvdXQodGltZXIpXHJcbiAgICB0aW1lciA9IG51bGxcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NUI4OVx1NjM5Mlx1NEUwMFx1NkIyMVx1NUI5QVx1NjVGNlx1NTIzN1x1NzZEOFx1RkYwOFx1NURGMlx1NjcwOVx1NUI5QVx1NjVGNlx1NTY2OFx1NUMzMVx1NEUwRFx1OTFDRFx1NTkwRFx1NUI4OVx1NjM5Mlx1RkYwOVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIHNjaGVkdWxlRmx1c2goKTogdm9pZCB7XHJcbiAgICBpZiAodGltZXIgIT09IG51bGwpIHJldHVyblxyXG4gICAgdGltZXIgPSBzZXRUaW1lb3V0KCgpID0+IHtcclxuICAgICAgdGltZXIgPSBudWxsXHJcbiAgICAgIHZvaWQgZmx1c2goKVxyXG4gICAgfSwgZmx1c2hJbnRlcnZhbE1zKVxyXG4gICAgdGltZXIudW5yZWY/LigpXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTVGMDBcdTRFMDBcdTRFMkFcdTUxOTlcdTYyNzlcdTZCMjFcdUZGMUFcdTU0MENcdTZCNjVcdTYyOEFcdTdGMTNcdTUxQjJcdTYzMkFcdTUyMzAgaW5mbGlnaHRcdUZGMENcdTUxOERcdTYzOTJcdThGREJcdTRFMzJcdTg4NENcdTUxOTlcdTc2ODRcdTk2MUZcdTUyMTdcdTMwMDJcclxuICAgKiBcdTU0MENcdTZCNjVcdTYzMkFcdThENzBcdTc2ODRcdTU5N0RcdTU5MDRcdTY2MkYgc3RhdHMoKS5idWZmZXJlZCBcdTdBQ0JcdTUyM0JcdTVGNTJcdTk2RjZcdUZGMENcdTZENEJcdThCRDVcdTRFMEVcdTk3NjJcdTY3N0ZcdTkwRkRcdTRFMERcdTc1MjhcdTdCNDkgSU9cdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTYzOTJcdTk2MUZcdTVDM0VcdTc2ODQgcHJvbWlzZVx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIHN0YXJ0QmF0Y2goKTogUHJvbWlzZTx2b2lkPiB7XHJcbiAgICBjbGVhclRpbWVyKClcclxuICAgIGlmIChidWZmZXIubGVuZ3RoID09PSAwKSByZXR1cm4gd3JpdGluZ1xyXG4gICAgY29uc3QgYmF0Y2ggPSBidWZmZXIuc3BsaWNlKDAsIGJ1ZmZlci5sZW5ndGgpXHJcbiAgICBmb3IgKGNvbnN0IGl0ZW0gb2YgYmF0Y2gpIGluZmxpZ2h0LnB1c2goaXRlbS5yZWMpXHJcblxyXG4gICAgY29uc3QgYnlEYXkgPSBuZXcgTWFwPHN0cmluZywgc3RyaW5nW10+KClcclxuICAgIGZvciAoY29uc3QgeyByZWMsIGRheSB9IG9mIGJhdGNoKSB7XHJcbiAgICAgIGNvbnN0IGxpbmUgPSBKU09OLnN0cmluZ2lmeShyZWMpXHJcbiAgICAgIGNvbnN0IGxpbmVzID0gYnlEYXkuZ2V0KGRheSlcclxuICAgICAgaWYgKGxpbmVzID09PSB1bmRlZmluZWQpIGJ5RGF5LnNldChkYXksIFtsaW5lXSlcclxuICAgICAgZWxzZSBsaW5lcy5wdXNoKGxpbmUpXHJcbiAgICB9XHJcblxyXG4gICAgLyoqIFx1NEUwMFx1NjI3OVx1NTE5OVx1NUI4Q1x1RkYwOFx1NjIxMFx1NTI5Rlx1NjIxNlx1NTkzMVx1OEQyNVx1RkYwOVx1OTBGRFx1ODk4MVx1NjI4QVx1NUI4M1x1NEVDRSBpbmZsaWdodCBcdTY0NThcdTYzODlcdTMwMDIgKi9cclxuICAgIGNvbnN0IHNldHRsZSA9ICgpOiB2b2lkID0+IHtcclxuICAgICAgZm9yIChjb25zdCB7IHJlYyB9IG9mIGJhdGNoKSB7XHJcbiAgICAgICAgY29uc3QgYXQgPSBpbmZsaWdodC5pbmRleE9mKHJlYylcclxuICAgICAgICBpZiAoYXQgPj0gMCkgaW5mbGlnaHQuc3BsaWNlKGF0LCAxKVxyXG4gICAgICB9XHJcbiAgICB9XHJcblxyXG4gICAgLyoqIFx1NzcxRlx1NkI2M1x1NTE5OVx1NzZEOFx1RkYxQVx1NjMwOVx1NTkyOVx1OEZGRFx1NTJBMFx1RkYxQlx1NTkzMVx1OEQyNVx1NTIxOVx1NjI4QVx1OEZEOVx1NEUwMFx1NjI3OVx1NjUzRVx1NTZERVx1N0YxM1x1NTFCMlx1N0I0OVx1NEUwQlx1NkIyMVx1MzAwMiAqL1xyXG4gICAgY29uc3Qgd3JpdGUgPSBhc3luYyAoKTogUHJvbWlzZTx2b2lkPiA9PiB7XHJcbiAgICAgIHRyeSB7XHJcbiAgICAgICAgZm9yIChjb25zdCBbZGF5LCBsaW5lc10gb2YgYnlEYXkpIHtcclxuICAgICAgICAgIGF3YWl0IGFwcGVuZEZpbGUoam9pbihmZWVkRGlyLCBgJHtkYXl9Lmpzb25sYCksIGxpbmVzLm1hcCgobGluZSkgPT4gYCR7bGluZX1cXG5gKS5qb2luKCcnKSwgJ3V0ZjgnKVxyXG4gICAgICAgIH1cclxuICAgICAgICBpZiAocGVuZGluZ1JlY2FsbC5zaXplID4gMCkge1xyXG4gICAgICAgICAgZm9yIChjb25zdCB7IGNoYXRJZCwgbWlkIH0gb2YgcGVuZGluZ1JlY2FsbC52YWx1ZXMoKSkgcGF0Y2hTaGFyZChjaGF0SWQsIG1pZClcclxuICAgICAgICAgIHBlbmRpbmdSZWNhbGwuY2xlYXIoKVxyXG4gICAgICAgIH1cclxuICAgICAgfSBjYXRjaCAoZXJyKSB7XHJcbiAgICAgICAgYnVmZmVyLnVuc2hpZnQoLi4uYmF0Y2gpXHJcbiAgICAgICAgbG9nPy53YXJuKGBmZWVkIFx1NTE5OVx1NzZEOFx1NTkzMVx1OEQyNVx1RkYwQyR7YmF0Y2gubGVuZ3RofSBcdTY3NjFcdTY1M0VcdTU2REVcdTdGMTNcdTUxQjJcdUZGMUEke2VyciBpbnN0YW5jZW9mIEVycm9yID8gZXJyLm1lc3NhZ2UgOiBTdHJpbmcoZXJyKX1gKVxyXG4gICAgICB9IGZpbmFsbHkge1xyXG4gICAgICAgIHNldHRsZSgpXHJcbiAgICAgIH1cclxuICAgIH1cclxuXHJcbiAgICB3cml0aW5nID0gd3JpdGluZy50aGVuKHdyaXRlLCB3cml0ZSlcclxuICAgIHJldHVybiB3cml0aW5nXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTUyMzdcdTc2RDhcdUZGMUFcdTYyOEFcdTVGNTNcdTUyNERcdTdGMTNcdTUxQjJcdTUxNjhcdTkwRThcdTRFQTRcdTdFRDlcdTUxOTlcdTk2MUZcdTUyMTdcdUZGMENcdTVFNzZcdTdCNDlcdTk2MUZcdTUyMTdcdThERDFcdTVCOENcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTk2MUZcdTUyMTdcdTVDM0VcdTc2ODQgcHJvbWlzZVx1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIGZsdXNoKCk6IFByb21pc2U8dm9pZD4ge1xyXG4gICAgY29uc3QgdGFpbCA9IHN0YXJ0QmF0Y2goKVxyXG4gICAgYXdhaXQgdGFpbFxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU1MTk5XHU1MTY1XHU0RTAwXHU2Mjc5XHU4QkIwXHU1RjU1XHVGRjFBXHU2MzA5XHU1RTQyXHU3QjQ5XHU5NTJFXHU1M0JCXHU5MUNEXHU1NDBFXHU4RkRCXHU3RjEzXHU1MUIyXHVGRjBDXHU4RkJFXHU1MjMwXHU5NjA4XHU1MDNDXHU3QUNCXHU1MzczXHU1RjAwXHU2Mjc5XHU2QjIxXHUzMDAyXHJcbiAgICogQHBhcmFtIHJlY3MgXHU1Rjg1XHU1MTk5XHU4QkIwXHU1RjU1XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU3NzFGXHU2QjYzXHU2NUIwXHU1ODlFXHU3Njg0XHU2NzYxXHU2NTcwXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gcHVzaChyZWNzOiBGZWVkUmVjb3JkW10pOiBudW1iZXIge1xyXG4gICAgbGV0IGFkZGVkID0gMFxyXG4gICAgZm9yIChjb25zdCByZWMgb2YgcmVjcykge1xyXG4gICAgICBjb25zdCBrZXkgPSBpZGVtcG90ZW5jeUtleShyZWMpXHJcbiAgICAgIGlmIChpbmRleC5oYXMoa2V5KSkgY29udGludWVcclxuICAgICAgaW5kZXguYWRkKGtleSlcclxuICAgICAgYnVmZmVyLnB1c2goeyByZWMsIGRheTogZGF5S2V5KG5vdygpKSB9KVxyXG4gICAgICBhZGRlZCArPSAxXHJcbiAgICB9XHJcbiAgICBpZiAoYWRkZWQgPT09IDApIHJldHVybiAwXHJcbiAgICBpZiAoYnVmZmVyLmxlbmd0aCA+PSBmbHVzaFRocmVzaG9sZCkgdm9pZCBzdGFydEJhdGNoKClcclxuICAgIGVsc2Ugc2NoZWR1bGVGbHVzaCgpXHJcbiAgICByZXR1cm4gYWRkZWRcclxuICB9XHJcblxyXG4gIC8vIFx1NTQyRlx1NTJBOFx1OTg3QVx1NUU4Rlx1RkYxQVx1NTE0OFx1NkUwNVx1OEQ4NVx1NjcxRlx1NTIwNlx1NzI0N1x1RkYwQ1x1NTE4RFx1N0VEOVx1NkI4Qlx1NzU1OVx1NzY4NFx1NTc0Rlx1NUMzRVx1NURGNFx1ODg2NVx1NjM2Mlx1ODg0Q1x1RkYwQ1x1NjcwMFx1NTQwRVx1OTFDRFx1NUVGQVx1N0QyMlx1NUYxNVx1RkYwOFx1OTA3Rlx1NTE0RFx1NjI4QVx1OUE2Q1x1NEUwQVx1ODk4MVx1NTIyMFx1NzY4NFx1NTIwNlx1NzI0N1x1OEJGQlx1OEZEQlx1NTE4NVx1NUI1OFx1RkYwOVx1MzAwMlxyXG4gIGNsZWFudXAoKVxyXG4gIGZvciAoY29uc3QgbmFtZSBvZiBzaGFyZE5hbWVzKCkpIGVuc3VyZVRyYWlsaW5nTmV3bGluZShuYW1lKVxyXG4gIHJlYnVpbGRJbmRleCgpXHJcblxyXG4gIHJldHVybiB7XHJcbiAgICBhcHBlbmQocmVjczogRmVlZFJlY29yZFtdKTogbnVtYmVyIHtcclxuICAgICAgcmV0dXJuIHB1c2gocmVjcylcclxuICAgIH0sXHJcblxyXG4gICAgYXBwZW5kSWZBYnNlbnQocmVjczogRmVlZFJlY29yZFtdKTogbnVtYmVyIHtcclxuICAgICAgcmV0dXJuIHB1c2gocmVjcylcclxuICAgIH0sXHJcblxyXG4gICAgcmVhZChjaGF0SWQ6IHN0cmluZywgb3B0czogUmVhZE9wdGlvbnMgPSB7fSk6IEZlZWRSZWNvcmRbXSB7XHJcbiAgICAgIGNvbnN0IHNlZW4gPSBuZXcgU2V0PHN0cmluZz4oKVxyXG4gICAgICBjb25zdCBvdXQ6IEZlZWRSZWNvcmRbXSA9IFtdXHJcblxyXG4gICAgICAvKiogXHU1NDA4XHU2RDQxXHU3NTI4XHVGRjFBXHU2NzYxXHU0RUY2XHU1NDdEXHU0RTJEXHU0RTE0XHU2Q0ExXHU5MUNEXHU1OTBEXHU2MjREXHU2NTM2XHU4RkRCXHU3RUQzXHU2NzlDXHUzMDAyICovXHJcbiAgICAgIGNvbnN0IHRha2UgPSAocmVjOiBGZWVkUmVjb3JkKTogdm9pZCA9PiB7XHJcbiAgICAgICAgaWYgKHJlYy5jaGF0SWQgIT09IGNoYXRJZCkgcmV0dXJuXHJcbiAgICAgICAgaWYgKG9wdHMuZnJvbUF0ICE9PSB1bmRlZmluZWQgJiYgcmVjLmF0IDwgb3B0cy5mcm9tQXQpIHJldHVyblxyXG4gICAgICAgIGlmIChvcHRzLnRvQXQgIT09IHVuZGVmaW5lZCAmJiByZWMuYXQgPiBvcHRzLnRvQXQpIHJldHVyblxyXG4gICAgICAgIGNvbnN0IGtleSA9IGlkZW1wb3RlbmN5S2V5KHJlYylcclxuICAgICAgICBpZiAoc2Vlbi5oYXMoa2V5KSkgcmV0dXJuXHJcbiAgICAgICAgc2Vlbi5hZGQoa2V5KVxyXG4gICAgICAgIG91dC5wdXNoKHJlYylcclxuICAgICAgfVxyXG5cclxuICAgICAgZm9yIChjb25zdCBuYW1lIG9mIHNoYXJkTmFtZXMoKSkge1xyXG4gICAgICAgIGNvbnN0IGxpbmVzID0gcmVhZFNoYXJkKG5hbWUpXHJcbiAgICAgICAgZm9yIChsZXQgaSA9IDA7IGkgPCBsaW5lcy5sZW5ndGg7IGkgKz0gMSkge1xyXG4gICAgICAgICAgY29uc3QgbGluZSA9IGxpbmVzW2ldXHJcbiAgICAgICAgICBpZiAobGluZSA9PT0gdW5kZWZpbmVkIHx8IGxpbmUudHJpbSgpID09PSAnJykgY29udGludWVcclxuICAgICAgICAgIGNvbnN0IHJlYyA9IHBhcnNlTGluZShsaW5lKVxyXG4gICAgICAgICAgaWYgKHJlYyA9PT0gbnVsbCkge1xyXG4gICAgICAgICAgICBiYWRLZXlzLmFkZChgJHtuYW1lfToke2l9YClcclxuICAgICAgICAgICAgY29udGludWVcclxuICAgICAgICAgIH1cclxuICAgICAgICAgIHRha2UocmVjKVxyXG4gICAgICAgIH1cclxuICAgICAgfVxyXG4gICAgICBmb3IgKGNvbnN0IHJlYyBvZiBpbmZsaWdodCkgdGFrZShyZWMpXHJcbiAgICAgIGZvciAoY29uc3QgaXRlbSBvZiBidWZmZXIpIHRha2UoaXRlbS5yZWMpXHJcblxyXG4gICAgICBvdXQuc29ydCgoYSwgYikgPT4gYS5hdCAtIGIuYXQpXHJcbiAgICAgIHJldHVybiBvcHRzLmxpbWl0ICE9PSB1bmRlZmluZWQgJiYgb3V0Lmxlbmd0aCA+IG9wdHMubGltaXQgPyBvdXQuc2xpY2UoLW9wdHMubGltaXQpIDogb3V0XHJcbiAgICB9LFxyXG5cclxuICAgIG1hcmtSZWNhbGxlZChjaGF0SWQ6IHN0cmluZywgbWlkOiBzdHJpbmcpOiBib29sZWFuIHtcclxuICAgICAgZm9yIChjb25zdCByZWMgb2YgYnVmZmVyKSB7XHJcbiAgICAgICAgaWYgKHJlYy5yZWMuY2hhdElkID09PSBjaGF0SWQgJiYgcmVjLnJlYy5taWQgPT09IG1pZCkge1xyXG4gICAgICAgICAgcmVjLnJlYy5yZWNhbGxlZCA9IHRydWVcclxuICAgICAgICAgIHJldHVybiB0cnVlXHJcbiAgICAgICAgfVxyXG4gICAgICB9XHJcbiAgICAgIGZvciAoY29uc3QgcmVjIG9mIGluZmxpZ2h0KSB7XHJcbiAgICAgICAgaWYgKHJlYy5jaGF0SWQgPT09IGNoYXRJZCAmJiByZWMubWlkID09PSBtaWQpIHtcclxuICAgICAgICAgIHJlYy5yZWNhbGxlZCA9IHRydWVcclxuICAgICAgICAgIHBlbmRpbmdSZWNhbGwuc2V0KGAke2NoYXRJZH0jJHttaWR9YCwgeyBjaGF0SWQsIG1pZCB9KVxyXG4gICAgICAgICAgcmV0dXJuIHRydWVcclxuICAgICAgICB9XHJcbiAgICAgIH1cclxuICAgICAgcmV0dXJuIHBhdGNoU2hhcmQoY2hhdElkLCBtaWQpXHJcbiAgICB9LFxyXG5cclxuICAgIGFzeW5jIHJlbW92ZUNoYXQoY2hhdElkOiBzdHJpbmcpOiBQcm9taXNlPG51bWJlcj4ge1xyXG4gICAgICAvLyBcdTUxNDhcdTdCNDlcdTUxOTlcdTk2MUZcdTUyMTdcdTYzOTJcdTdBN0FcdUZGMENcdTkwN0ZcdTUxNERcdTkxQ0RcdTUxOTlcdTUyMDZcdTcyNDdcdTU0MEVcdThGRDhcdTY3MDlcdTY1RTdcdTYyNzlcdTZCMjFcdTYyOEFcdTg4NENcdTUxOTlcdTU2REVcdTY3NjVcclxuICAgICAgYXdhaXQgZmx1c2goKVxyXG4gICAgICBsZXQgcmVtb3ZlZCA9IDBcclxuXHJcbiAgICAgIC8qKlxyXG4gICAgICAgKiBcdTRFQ0VcdTUxODVcdTVCNThcdTkxQ0NcdTY0NThcdTYzODlcdTRFMDBcdTY3NjFcdThCRTVcdTRGMUFcdThCRERcdTc2ODRcdThCQjBcdTVGNTVcdUZGMENcdTVFNzZcdTU0MENcdTZCNjVcdTUyMjBcdTYzODlcdTVFNDJcdTdCNDlcdTdEMjJcdTVGMTVcdTkxQ0NcdTc2ODQga2V5XHUzMDAyXHJcbiAgICAgICAqIEBwYXJhbSByZWMgXHU4QkIwXHU1RjU1XHUzMDAyXHJcbiAgICAgICAqIEByZXR1cm5zIFx1NjQ1OFx1NjM4OVx1OEZENFx1NTZERSB0cnVlXHUzMDAyXHJcbiAgICAgICAqL1xyXG4gICAgICBjb25zdCBkcm9wID0gKHJlYzogRmVlZFJlY29yZCk6IGJvb2xlYW4gPT4ge1xyXG4gICAgICAgIGlmIChyZWMuY2hhdElkICE9PSBjaGF0SWQpIHJldHVybiBmYWxzZVxyXG4gICAgICAgIGluZGV4LmRlbGV0ZShpZGVtcG90ZW5jeUtleShyZWMpKVxyXG4gICAgICAgIHJlbW92ZWQgKz0gMVxyXG4gICAgICAgIHJldHVybiB0cnVlXHJcbiAgICAgIH1cclxuXHJcbiAgICAgIGZvciAobGV0IGkgPSBidWZmZXIubGVuZ3RoIC0gMTsgaSA+PSAwOyBpIC09IDEpIHtcclxuICAgICAgICBjb25zdCBpdGVtID0gYnVmZmVyW2ldXHJcbiAgICAgICAgaWYgKGl0ZW0gIT09IHVuZGVmaW5lZCAmJiBkcm9wKGl0ZW0ucmVjKSkgYnVmZmVyLnNwbGljZShpLCAxKVxyXG4gICAgICB9XHJcbiAgICAgIGZvciAobGV0IGkgPSBpbmZsaWdodC5sZW5ndGggLSAxOyBpID49IDA7IGkgLT0gMSkge1xyXG4gICAgICAgIGNvbnN0IHJlYyA9IGluZmxpZ2h0W2ldXHJcbiAgICAgICAgaWYgKHJlYyAhPT0gdW5kZWZpbmVkICYmIGRyb3AocmVjKSkgaW5mbGlnaHQuc3BsaWNlKGksIDEpXHJcbiAgICAgIH1cclxuXHJcbiAgICAgIC8vIFx1OTAxMFx1NTIwNlx1NzI0N1x1OTFDRFx1NTE5OVx1RkYxQVx1OEZDN1x1NkVFNFx1OEJFNVx1NEYxQVx1OEJERFx1NzY4NFx1ODg0Q1x1RkYwQ1x1NTE0OFx1NTE5OVx1NEUzNFx1NjVGNlx1NjU4N1x1NEVGNlx1NTE4RFx1NjUzOVx1NTQwRFx1RkYwQ1x1NEUyRFx1NjVBRFx1NEUwRFx1NEYxQVx1NzU1OVx1NEUwQlx1NTM0QVx1NTIyMFx1NzJCNlx1NjAwMVxyXG4gICAgICBmb3IgKGNvbnN0IG5hbWUgb2Ygc2hhcmROYW1lcygpKSB7XHJcbiAgICAgICAgY29uc3QgcGF0aCA9IGpvaW4oZmVlZERpciwgbmFtZSlcclxuICAgICAgICBsZXQgdGV4dDogc3RyaW5nXHJcbiAgICAgICAgdHJ5IHtcclxuICAgICAgICAgIHRleHQgPSByZWFkRmlsZVN5bmMocGF0aCwgJ3V0ZjgnKVxyXG4gICAgICAgIH0gY2F0Y2gge1xyXG4gICAgICAgICAgY29udGludWVcclxuICAgICAgICB9XHJcbiAgICAgICAgY29uc3QgbGluZXMgPSB0ZXh0LnNwbGl0KCdcXG4nKVxyXG4gICAgICAgIGNvbnN0IGtlcHQ6IHN0cmluZ1tdID0gW11cclxuICAgICAgICBsZXQgaGl0ID0gZmFsc2VcclxuICAgICAgICBmb3IgKGNvbnN0IGxpbmUgb2YgbGluZXMpIHtcclxuICAgICAgICAgIGlmIChsaW5lLnRyaW0oKSA9PT0gJycpIGNvbnRpbnVlXHJcbiAgICAgICAgICBjb25zdCByZWMgPSBwYXJzZUxpbmUobGluZSlcclxuICAgICAgICAgIGlmIChyZWMgIT09IG51bGwgJiYgcmVjLmNoYXRJZCA9PT0gY2hhdElkKSB7XHJcbiAgICAgICAgICAgIGhpdCA9IHRydWVcclxuICAgICAgICAgICAgaW5kZXguZGVsZXRlKGlkZW1wb3RlbmN5S2V5KHJlYykpXHJcbiAgICAgICAgICAgIHJlbW92ZWQgKz0gMVxyXG4gICAgICAgICAgICBjb250aW51ZVxyXG4gICAgICAgICAgfVxyXG4gICAgICAgICAga2VwdC5wdXNoKGxpbmUpXHJcbiAgICAgICAgfVxyXG4gICAgICAgIGlmICghaGl0KSBjb250aW51ZVxyXG4gICAgICAgIHRyeSB7XHJcbiAgICAgICAgICBjb25zdCB0bXAgPSBgJHtwYXRofS50bXAtJHtwcm9jZXNzLnBpZH0tcm1gXHJcbiAgICAgICAgICB3cml0ZUZpbGVTeW5jKHRtcCwga2VwdC5tYXAoKGxpbmUpID0+IGAke2xpbmV9XFxuYCkuam9pbignJyksICd1dGY4JylcclxuICAgICAgICAgIHJlbmFtZVN5bmModG1wLCBwYXRoKVxyXG4gICAgICAgIH0gY2F0Y2ggKGVycikge1xyXG4gICAgICAgICAgbG9nPy53YXJuKGBmZWVkIFx1NkUwNVx1OTY2NCAke2NoYXRJZH0gXHU1OTMxXHU4RDI1XHVGRjFBJHtuYW1lfSAke2VyciBpbnN0YW5jZW9mIEVycm9yID8gZXJyLm1lc3NhZ2UgOiBTdHJpbmcoZXJyKX1gKVxyXG4gICAgICAgIH1cclxuICAgICAgfVxyXG4gICAgICByZXR1cm4gcmVtb3ZlZFxyXG4gICAgfSxcclxuXHJcbiAgICBmbHVzaCxcclxuXHJcbiAgICBzdGF0cygpOiB7IGJhZExpbmVzOiBudW1iZXI7IGJ1ZmZlcmVkOiBudW1iZXI7IGZpbGVzOiBudW1iZXIgfSB7XHJcbiAgICAgIHJldHVybiB7IGJhZExpbmVzOiBiYWRLZXlzLnNpemUsIGJ1ZmZlcmVkOiBidWZmZXIubGVuZ3RoLCBmaWxlczogc2hhcmROYW1lcygpLmxlbmd0aCB9XHJcbiAgICB9LFxyXG5cclxuICAgIGFzeW5jIGNsb3NlKCk6IFByb21pc2U8dm9pZD4ge1xyXG4gICAgICBpZiAoY2xvc2VkKSByZXR1cm5cclxuICAgICAgY2xvc2VkID0gdHJ1ZVxyXG4gICAgICBjbGVhclRpbWVyKClcclxuICAgICAgYXdhaXQgZmx1c2goKVxyXG4gICAgfSxcclxuICB9XHJcbn1cclxuIiwgIi8vIEx1bWEgXHUwMEI3IFx1NEU4Qlx1NEVGNlx1NTE2NVx1NTNFM1x1RkYxQVx1Njc0M1x1OTY1MFx1OTVGOCBcdTIxOTIgXHU3ODZDXHU4RkM3XHU2RUU0IFx1MjE5MiBcdTg0M0RcdTc2RDggXHUyMTkyIFx1NTIwNlx1NTNEMVx1RkYwOFx1N0VBRlx1OTAzQlx1OEY5MVx1RkYwQ1x1NEUwRFx1NzhCMFx1OEZERVx1NjNBNVx1NUM0Mlx1RkYwOVxyXG4vL1xyXG4vLyBcdThCQkVcdThCQTFcdTg5QzFcdTMwMEFRUSBcdTZEODhcdTYwNkZcdTYzQTVcdTY1MzZcdTRFMEVcdTVCNThcdTUwQThcdTY3M0FcdTUyMzZcdTMwMEJcdTAwQTczLjVcdUZGMUFcclxuLy8gICBvbkV2ZW50KGV2KTpcclxuLy8gICAgIDEuIFx1ODlFM1x1Njc5MCBjaGF0SWRcdUZGMDhcdTdGQTQgLyBcdTc5QzFcdTgwNEFcdUZGMUJcdTY0QTRcdTU2REVcdTkwMUFcdTc3RTVcdTYzMDlcdTdGQTRcdTYyMTZcdTU5N0RcdTUzQ0JcdUZGMDlcclxuLy8gICAgIDIuIFx1NjdFNVx1Njc0M1x1OTY1MFx1NzBFRFx1ODg2OFx1RkYxQVx1NjVFMFx1OEJGQlx1Njc0M1x1OTY1MCBcdTIxOTIgXHU3NkY0XHU2M0E1IHJldHVyblx1RkYwOFx1NEUwRFx1ODQzRFx1NzZEOFx1MzAwMVx1NEUwRFx1NTIwNlx1NTNEMVx1RkYwOVxyXG4vLyAgICAgMy4gXHU3ODZDXHU4RkM3XHU2RUU0XHVGRjFBXHU4MUVBXHU1REYxXHU1M0QxXHU3Njg0XHUzMDAxXHU3QTdBXHU2RDg4XHU2MDZGXHJcbi8vICAgICA0LiBmZWVkLmFwcGVuZCBcdTg0M0RcdTc2RDhcdUZGMENcdTUzRUFcdTY3MDlcdTc3MUZcdTZCNjNcdTY1QjBcdTU4OUVcdUZGMDhcdTk3NUVcdTVFNDJcdTdCNDlcdTU0N0RcdTRFMkRcdUZGMDlcdTYyNEQgZGlzcGF0Y2hcclxuLy9cclxuLy8gcmVxdWVzdCBcdTdDN0JcdTRFOEJcdTRFRjZcdTUzRUFcdTYxMUZcdTc3RTVcdTg0M0RcdTc2RDhcdTMwMDFcdTRFMERcdTUyMDZcdTUzRDFcdUZGMDhcdTU0MENcdTYxMEYvXHU2MkQyXHU3RUREXHU1RkM1XHU5ODdCXHU3NTMxXHU0RTNCXHU0RUJBXHU2NjNFXHU1RjBGXHU2MzA3XHU0RUU0XHU2MjE2XHU1QkExXHU2Mjc5XHU4OUU2XHU1M0QxXHVGRjA5XHVGRjFCXHJcbi8vIG5vdGljZSBcdTdDN0JcdTUzRUFcdTU5MDRcdTc0MDZcdTY0QTRcdTU2REVcdUZGMENcdTY1MzlcdTYyMTBcdTU4OTNcdTc4OTFcdUZGMENcdTRFMERcdTY1QjBcdTU4OUVcdTg4NENcdTMwMDJcclxuLy8gXHU2MTFGXHU3N0U1XHU1QzQyXHU0RTBEXHU1MDVBXHU0RTFBXHU1MkExXHU4RkM3XHU2RUU0XHVGRjA4XHU1OTM0XHU4ODU0XHUzMDAxXHU4RkRFXHU1M0QxXHU1NDA4XHU1RTc2XHU1QzVFXHU0RThFXHU3RjE2XHU2MzkyXHU1QzQyXHVGRjA5XHVGRjBDXHU0RjQ2XHU2NzQzXHU5NjUwXHU1QzVFXHU0RThFXHU1MUM2XHU1MTY1XHVGRjBDXHU1RkM1XHU5ODdCXHU1NzI4XHU4RkQ5XHU0RTAwXHU1QzQyXHUzMDAyXHJcblxyXG5pbXBvcnQgdHlwZSB7IEFjY2Vzc1N0b3JlIH0gZnJvbSAnLi9hY2Nlc3MuanMnXHJcbmltcG9ydCB0eXBlIHsgTG9nU2luayB9IGZyb20gJy4uL2NvcmUvbG9nZ2VyLmpzJ1xyXG5pbXBvcnQgdHlwZSB7IE9uZWJvdEV2ZW50IH0gZnJvbSAnLi4vb25lYm90L3R5cGVzLmpzJ1xyXG5pbXBvcnQgeyB0b0ZlZWRSZWNvcmQgfSBmcm9tICcuL2hpc3RvcnkuanMnXHJcbmltcG9ydCB0eXBlIHsgRmVlZCB9IGZyb20gJy4vZmVlZC5qcydcclxuaW1wb3J0IHR5cGUgeyBGZWVkUmVjb3JkIH0gZnJvbSAnLi90eXBlcy5qcydcclxuXHJcbi8qKiBcdTRFOEJcdTRFRjZcdTUxNjVcdTUzRTNcdTUxRkFcdTUzRTNcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBJbmdyZXNzIHtcclxuICAvKiogXHU4RkRFXHU2M0E1XHU1QzQyXHU2QkNGXHU2NTM2XHU1MjMwXHU0RTAwXHU0RTJBXHU0RThCXHU0RUY2XHU1QzMxXHU4QzAzXHU0RTAwXHU2QjIxXHVGRjFCXHU1MTg1XHU5MEU4XHU0RTBEXHU2MjlCXHU5NTE5XHVGRjA4XHU1M0VBXHU4QkIwXHU2NUU1XHU1RkQ3XHVGRjA5XHUzMDAyICovXHJcbiAgb25FdmVudChldjogT25lYm90RXZlbnQpOiB2b2lkXHJcbn1cclxuXHJcbi8qKiBcdTUyMUJcdTVFRkFcdTRFOEJcdTRFRjZcdTUxNjVcdTUzRTNcdTk3MDBcdTg5ODFcdTc2ODRcdTRGOURcdThENTZcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBJbmdyZXNzT3B0aW9ucyB7XHJcbiAgLyoqIFx1Njc0M1x1OTY1MFx1NzBFRFx1ODg2OFx1RkYxQVx1OEJGQlx1Njc0M1x1OTY1MFx1NjYyRlx1NTFDNlx1NTE2NVx1OTVGOFx1MzAwMiAqL1xyXG4gIGFjY2VzczogQWNjZXNzU3RvcmVcclxuICAvKiogZmVlZFx1RkYxQVx1NjM4OFx1Njc0M1x1NEYxQVx1OEJERFx1NzY4NFx1NkQ4OFx1NjA2Rlx1ODQzRFx1OEZEOVx1OTFDQ1x1MzAwMiAqL1xyXG4gIGZlZWQ6IEZlZWRcclxuICAvKiogXHU4NDNEXHU3NkQ4XHU1NDBFXHU3Njg0XHU1MjA2XHU1M0QxXHU1MUZBXHU1M0UzXHVGRjA4U2lnbmFsIFx1NzUxRlx1NjIxMCAvIFx1NEYxQVx1OEJERFx1OERFRlx1NzUzMVx1NjNBNVx1NTcyOFx1OEZEOVx1OTFDQ1x1RkYwOVx1MzAwMiAqL1xyXG4gIGRpc3BhdGNoOiAocmVjOiBGZWVkUmVjb3JkKSA9PiB2b2lkXHJcbiAgLyoqIFx1NjczQVx1NTY2OFx1NEVCQVx1ODFFQVx1NURGMVx1NzY4NCBRUSBcdTUzRjdcdUZGMUFcdTc1MjhcdTY3NjVcdTc4NkNcdThGQzdcdTZFRTRcdTgxRUFcdTUzRDFcdTZEODhcdTYwNkZcdTMwMDIgKi9cclxuICBzZWxmVWluOiBzdHJpbmdcclxuICAvKiogXHU2NUU1XHU1RkQ3XHU1MUZBXHU1M0UzXHVGRjFBXHU1MzU1XHU0RTJBXHU0RThCXHU0RUY2XHU1OTA0XHU3NDA2XHU1RjAyXHU1RTM4XHU2NUY2XHU1NDRBXHU4QjY2XHVGRjBDXHU0RTBEXHU2MjUzXHU2NUFEXHU4RkRFXHU2M0E1XHUzMDAyICovXHJcbiAgbG9nPzogTG9nU2lua1xyXG59XHJcblxyXG4vKipcclxuICogXHU2MjhBIE9uZUJvdCBcdTRFOEJcdTRFRjZcdTg5RTNcdTY3OTBcdTYyMTBcdTRGMUFcdThCREQgaWRcdUZGMUJcdTg5RTNcdTY3OTBcdTRFMERcdTUxRkFcdTY3NjVcdUZGMDhcdTVGQzNcdThERjNcdTdCNDlcdUZGMDlcdThGRDRcdTU2REUgbnVsbFx1MzAwMlxyXG4gKiBAcGFyYW0gZXYgXHU0RThCXHU0RUY2XHUzMDAyXHJcbiAqIEByZXR1cm5zICdncm91cDoxMjMnIC8gJ3ByaXZhdGU6Nzg5JyAvIG51bGxcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIGNoYXRJZE9mKGV2OiBPbmVib3RFdmVudCk6IHN0cmluZyB8IG51bGwge1xyXG4gIGNvbnN0IGdyb3VwSWQgPSBldi5ncm91cF9pZCA9PT0gdW5kZWZpbmVkIHx8IGV2Lmdyb3VwX2lkID09PSBudWxsID8gJycgOiBTdHJpbmcoZXYuZ3JvdXBfaWQpXHJcbiAgY29uc3QgdXNlcklkID0gZXYudXNlcl9pZCA9PT0gdW5kZWZpbmVkIHx8IGV2LnVzZXJfaWQgPT09IG51bGwgPyAnJyA6IFN0cmluZyhldi51c2VyX2lkKVxyXG5cclxuICBpZiAoZXYucG9zdF90eXBlID09PSAnbWVzc2FnZScgfHwgZXYucG9zdF90eXBlID09PSAnbWVzc2FnZV9zZW50Jykge1xyXG4gICAgaWYgKGV2Lm1lc3NhZ2VfdHlwZSA9PT0gJ2dyb3VwJyAmJiBncm91cElkICE9PSAnJykgcmV0dXJuIGBncm91cDoke2dyb3VwSWR9YFxyXG4gICAgaWYgKGV2Lm1lc3NhZ2VfdHlwZSA9PT0gJ3ByaXZhdGUnICYmIHVzZXJJZCAhPT0gJycpIHJldHVybiBgcHJpdmF0ZToke3VzZXJJZH1gXHJcbiAgICByZXR1cm4gbnVsbFxyXG4gIH1cclxuICBpZiAoZXYucG9zdF90eXBlID09PSAncmVxdWVzdCcpIHtcclxuICAgIGlmIChncm91cElkICE9PSAnJykgcmV0dXJuIGBncm91cDoke2dyb3VwSWR9YFxyXG4gICAgaWYgKHVzZXJJZCAhPT0gJycpIHJldHVybiBgcHJpdmF0ZToke3VzZXJJZH1gXHJcbiAgICByZXR1cm4gbnVsbFxyXG4gIH1cclxuICBpZiAoZXYucG9zdF90eXBlID09PSAnbm90aWNlJykge1xyXG4gICAgaWYgKGV2Lm5vdGljZV90eXBlID09PSAnZ3JvdXBfcmVjYWxsJyAmJiBncm91cElkICE9PSAnJykgcmV0dXJuIGBncm91cDoke2dyb3VwSWR9YFxyXG4gICAgaWYgKGV2Lm5vdGljZV90eXBlID09PSAnZnJpZW5kX3JlY2FsbCcgJiYgdXNlcklkICE9PSAnJykgcmV0dXJuIGBwcml2YXRlOiR7dXNlcklkfWBcclxuICAgIHJldHVybiBudWxsXHJcbiAgfVxyXG4gIHJldHVybiBudWxsXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTUyMjRcdTY1QURcdTY2MkZcdTRFMERcdTY2MkZcdTY3M0FcdTU2NjhcdTRFQkFcdTgxRUFcdTVERjFcdTUzRDFcdTc2ODRcdUZGMDhcdTgxRUFcdTVERjFcdTUzRDFcdTc2ODRcdTRFMERcdTUxNjVcdTVFOTNcdUZGMENcdTkwN0ZcdTUxNERcdTgxRUFcdTk1RUVcdTgxRUFcdTdCNTRcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIGV2IFx1NEU4Qlx1NEVGNlx1MzAwMlxyXG4gKiBAcGFyYW0gc2VsZlVpbiBcdTY3M0FcdTU2NjhcdTRFQkEgUVEgXHU1M0Y3XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NjYyRlx1ODFFQVx1NTNEMVx1NkQ4OFx1NjA2Rlx1OEZENFx1NTZERSB0cnVlXHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiBpc1NlbGYoZXY6IE9uZWJvdEV2ZW50LCBzZWxmVWluOiBzdHJpbmcpOiBib29sZWFuIHtcclxuICBpZiAoZXYucG9zdF90eXBlID09PSAnbWVzc2FnZV9zZW50JykgcmV0dXJuIHRydWVcclxuICBpZiAoc2VsZlVpbiA9PT0gJycpIHJldHVybiBmYWxzZVxyXG4gIHJldHVybiBTdHJpbmcoZXYudXNlcl9pZCA/PyAnJykgPT09IHNlbGZVaW4gfHwgU3RyaW5nKGV2LnNlbmRlcj8udXNlcl9pZCA/PyAnJykgPT09IHNlbGZVaW5cclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NTIyNFx1NjVBRFx1NkQ4OFx1NjA2Rlx1NjYyRlx1NTQyNlx1NEUzQVx1N0E3QVx1RkYwOFx1NkNBMVx1NjcwOVx1NkJCNVx1MzAwMVx1NEU1Rlx1NkNBMVx1NjcwOVx1NTM5Rlx1NTlDQlx1NjU4N1x1NjcyQ1x1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gZXYgXHU0RThCXHU0RUY2XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1N0E3QVx1NkQ4OFx1NjA2Rlx1OEZENFx1NTZERSB0cnVlXHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiBpc0VtcHR5KGV2OiBPbmVib3RFdmVudCk6IGJvb2xlYW4ge1xyXG4gIGNvbnN0IGhhc1JhdyA9IHR5cGVvZiBldi5yYXdfbWVzc2FnZSA9PT0gJ3N0cmluZycgJiYgZXYucmF3X21lc3NhZ2UudHJpbSgpICE9PSAnJ1xyXG4gIGNvbnN0IG1lc3NhZ2UgPSBldi5tZXNzYWdlXHJcbiAgaWYgKEFycmF5LmlzQXJyYXkobWVzc2FnZSkpIHJldHVybiBtZXNzYWdlLmxlbmd0aCA9PT0gMCAmJiAhaGFzUmF3XHJcbiAgaWYgKHR5cGVvZiBtZXNzYWdlID09PSAnc3RyaW5nJykgcmV0dXJuIG1lc3NhZ2UudHJpbSgpID09PSAnJyAmJiAhaGFzUmF3XHJcbiAgcmV0dXJuIG1lc3NhZ2UgPT09IHVuZGVmaW5lZCB8fCBtZXNzYWdlID09PSBudWxsID8gIWhhc1JhdyA6IGZhbHNlXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTUyMUJcdTVFRkFcdTRFOEJcdTRFRjZcdTUxNjVcdTUzRTNcdTMwMDJcclxuICogQHBhcmFtIG9wdGlvbnMgXHU4OUMxIEluZ3Jlc3NPcHRpb25zXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NEU4Qlx1NEVGNlx1NTE2NVx1NTNFM1x1RkYwOG9uRXZlbnRcdUZGMDlcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBjcmVhdGVJbmdyZXNzKG9wdGlvbnM6IEluZ3Jlc3NPcHRpb25zKTogSW5ncmVzcyB7XHJcbiAgY29uc3QgeyBhY2Nlc3MsIGZlZWQsIGRpc3BhdGNoLCBzZWxmVWluLCBsb2cgfSA9IG9wdGlvbnNcclxuXHJcbiAgLyoqXHJcbiAgICogXHU1OTA0XHU3NDA2XHU0RTAwXHU2NzYxIHJlcXVlc3RcdUZGMUFcdTUzRUFcdTg0M0RcdTc2RDhcdUZGMENcdTRFMERcdTg5RTZcdTUzRDFcdTRFRkJcdTRGNTVcdTgxRUFcdTUyQThcdTUyQThcdTRGNUNcdTMwMDJcclxuICAgKiBAcGFyYW0gZXYgXHU0RThCXHU0RUY2XHUzMDAyXHJcbiAgICogQHBhcmFtIGNoYXRJZCBcdTRGMUFcdThCREQgaWRcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBoYW5kbGVSZXF1ZXN0KGV2OiBPbmVib3RFdmVudCwgY2hhdElkOiBzdHJpbmcpOiB2b2lkIHtcclxuICAgIGNvbnN0IHJlYyA9IHRvRmVlZFJlY29yZChldiwgY2hhdElkLCBudWxsLCB7IHNlbGZVaW4gfSlcclxuICAgIHJlYy50ZXh0ID0gSlNPTi5zdHJpbmdpZnkoZXYpXHJcbiAgICByZWMuc2VncyA9IFsncmVxdWVzdCddXHJcbiAgICByZWMubWlkID0gdHlwZW9mIGV2LmZsYWcgPT09ICdzdHJpbmcnICYmIGV2LmZsYWcgIT09ICcnID8gZXYuZmxhZyA6IHJlYy5taWRcclxuICAgIGZlZWQuYXBwZW5kKFtyZWNdKVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU1OTA0XHU3NDA2IG5vdGljZVx1RkYxQVx1NTNFQVx1OEJBNFx1NjRBNFx1NTZERVx1RkYwQ1x1NTE3Nlx1NEY1OVx1NUZGRFx1NzU2NVx1MzAwMlxyXG4gICAqIEBwYXJhbSBldiBcdTRFOEJcdTRFRjZcdTMwMDJcclxuICAgKiBAcGFyYW0gY2hhdElkIFx1NEYxQVx1OEJERCBpZFx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIGhhbmRsZU5vdGljZShldjogT25lYm90RXZlbnQsIGNoYXRJZDogc3RyaW5nKTogdm9pZCB7XHJcbiAgICBpZiAoZXYubm90aWNlX3R5cGUgIT09ICdncm91cF9yZWNhbGwnICYmIGV2Lm5vdGljZV90eXBlICE9PSAnZnJpZW5kX3JlY2FsbCcpIHJldHVyblxyXG4gICAgY29uc3QgbWlkID0gZXYubWVzc2FnZV9pZCA9PT0gdW5kZWZpbmVkIHx8IGV2Lm1lc3NhZ2VfaWQgPT09IG51bGwgPyAnJyA6IFN0cmluZyhldi5tZXNzYWdlX2lkKVxyXG4gICAgaWYgKG1pZCA9PT0gJycpIHJldHVyblxyXG4gICAgZmVlZC5tYXJrUmVjYWxsZWQoY2hhdElkLCBtaWQpXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTRFOEJcdTRFRjZcdTRFM0JcdTZENDFcdTdBMEJcdUZGMUFcdTg5RTNcdTY3OTBcdTRGMUFcdThCREQgXHUyMTkyIFx1Njc0M1x1OTY1MFx1OTVGOCBcdTIxOTIgXHU3ODZDXHU4RkM3XHU2RUU0IFx1MjE5MiBcdTg0M0RcdTc2RDggXHUyMTkyIFx1NTIwNlx1NTNEMVx1MzAwMlxyXG4gICAqIEBwYXJhbSBldiBcdTRFOEJcdTRFRjZcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBoYW5kbGUoZXY6IE9uZWJvdEV2ZW50KTogdm9pZCB7XHJcbiAgICBjb25zdCBjaGF0SWQgPSBjaGF0SWRPZihldilcclxuICAgIGlmIChjaGF0SWQgPT09IG51bGwpIHJldHVyblxyXG4gICAgaWYgKCFhY2Nlc3MuY2FuUmVhZChjaGF0SWQpKSByZXR1cm5cclxuXHJcbiAgICBpZiAoZXYucG9zdF90eXBlID09PSAnbm90aWNlJykge1xyXG4gICAgICBoYW5kbGVOb3RpY2UoZXYsIGNoYXRJZClcclxuICAgICAgcmV0dXJuXHJcbiAgICB9XHJcbiAgICBpZiAoZXYucG9zdF90eXBlID09PSAncmVxdWVzdCcpIHtcclxuICAgICAgaGFuZGxlUmVxdWVzdChldiwgY2hhdElkKVxyXG4gICAgICByZXR1cm5cclxuICAgIH1cclxuICAgIGlmIChldi5wb3N0X3R5cGUgIT09ICdtZXNzYWdlJyAmJiBldi5wb3N0X3R5cGUgIT09ICdtZXNzYWdlX3NlbnQnKSByZXR1cm5cclxuICAgIGlmIChpc1NlbGYoZXYsIHNlbGZVaW4pIHx8IGlzRW1wdHkoZXYpKSByZXR1cm5cclxuXHJcbiAgICBjb25zdCByZWMgPSB0b0ZlZWRSZWNvcmQoZXYsIGNoYXRJZCwgbnVsbCwgeyBzZWxmVWluIH0pXHJcbiAgICAvLyBcdTVFNDJcdTdCNDlcdTU0N0RcdTRFMkRcdUZGMDhcdTkxQ0RcdTU5MERcdTYyOTVcdTkwMTJcdUZGMDlcdTRFMERcdTUxOERcdTUyMDZcdTUzRDFcdUZGMENcdTkwN0ZcdTUxNERcdTRFMEJcdTZFMzhcdTYyOEFcdTU0MENcdTRFMDBcdTY3NjFcdTU5MDRcdTc0MDZcdTRFMjRcdTZCMjFcclxuICAgIGlmIChmZWVkLmFwcGVuZChbcmVjXSkgPiAwKSB7XHJcbiAgICAgIGxvZz8uZGVidWcoYCR7Y2hhdElkfSBbJHtyZWMuc3JjfV0gJHtyZWMubmlja30oJHtyZWMudWlkfSk6ICR7cmVjLnRleHR9YClcclxuICAgICAgZGlzcGF0Y2gocmVjKVxyXG4gICAgfVxyXG4gIH1cclxuXHJcbiAgcmV0dXJuIHtcclxuICAgIG9uRXZlbnQoZXY6IE9uZWJvdEV2ZW50KTogdm9pZCB7XHJcbiAgICAgIHRyeSB7XHJcbiAgICAgICAgaGFuZGxlKGV2KVxyXG4gICAgICB9IGNhdGNoIChlcnJvcikge1xyXG4gICAgICAgIGxvZz8ud2FybihgXHU0RThCXHU0RUY2XHU1MTY1XHU1M0UzXHU1OTA0XHU3NDA2XHU1OTMxXHU4RDI1XHVGRjFBJHtlcnJvciBpbnN0YW5jZW9mIEVycm9yID8gZXJyb3IubWVzc2FnZSA6IFN0cmluZyhlcnJvcil9YClcclxuICAgICAgfVxyXG4gICAgfSxcclxuICB9XHJcbn1cclxuIiwgIi8vIEx1bWEgXHUwMEI3IFx1NjExRlx1NzdFNVx1NUM0Mlx1OEZEMFx1ODg0Q1x1NjVGNlx1ODhDNVx1OTE0RFx1RkYxQVx1NjI4QVx1Njc0M1x1OTY1MCAvIGZlZWQgLyBcdTZFMzhcdTY4MDcgLyBcdTdGM0FcdTUzRTMgLyBcdTU2REVcdTg4NjUgLyBcdTRFOEJcdTRFRjZcdTUxNjVcdTUzRTNcdTRFMzJcdTYyMTBcdTRFMDBcdTRFMkFcdTUzNTVcdTRGOEJcclxuLy9cclxuLy8gXHU4RkQ5XHU2NjJGXHU2QjY1XHU5QUE0IDcgXHU3Njg0XHU2NzAwXHU1QzBGXHU4OEM1XHU5MTREXHU1QzQyXHVGRjA4XHU1QjhDXHU2NTc0XHU1QkJGXHU0RTNCXHU4OEM1XHU5MTREXHU1NzI4XHU1NDBFXHU3RUVEXHU2QjY1XHU5QUE0XHVGRjA5XHVGRjFBXHJcbi8vICAgLSBcdThERUZcdTc1MzFcdTVDNDJcdTUzRUFcdTYyRkZcdThGRDlcdTRFMDBcdTRFMkFcdTUxRkFcdTUzRTNcdUZGMENcdTRFMERcdTUxNzNcdTVGQzNcdTRFMEJcdTk3NjJcdTU0MDQgc3RvcmUgXHU2MDBFXHU0RTQ4XHU1RUZBXHVGRjFCXHJcbi8vICAgLSBncmFudFJlYWQgXHU4RkQ0XHU1NkRFIGNoYW5nZWQ6dHJ1ZSBcdTY1RjZcdTdBQ0JcdTUyM0JcdTYyOEFcdTRGMUFcdThCRERcdTYzOTJcdThGREJcdTU2REVcdTg4NjVcdTk2MUZcdTUyMTdcdUZGMDhcdThGRDlcdTRFMDBcdTZCNjVcdTU3MjhcdThGRDlcdTkxQ0NcdTYzQTVcdUZGMDlcdUZGMUJcclxuLy8gICAtIFx1NTZERVx1ODg2NVx1OEZEQlx1NUVBNlx1NjUzNlx1NjIxMFx1NEUwMFx1NEVGRFx1NTE4NVx1NUI1OFx1NUZFQlx1NzE2N1x1RkYwQ1x1OTc2Mlx1Njc3Rlx1OEY2RVx1OEJFMiAvYmFja2ZpbGwgXHU1QzMxXHU4MEZEXHU3NzBCXHU1MjMwXHUzMDBDXHU2QjYzXHU1NzI4XHU1NDBDXHU2QjY1XHVGRjFBZG9uZS90b3RhbFx1MzAwRFx1RkYxQlxyXG4vLyAgIC0gXHU2MzA5XHU0RjFBXHU4QkREXHU2RTA1XHU5NjY0XHU3RURGXHU0RTAwXHU4RDcwXHU4RkQ5XHU5MUNDXHVGRjFBZmVlZCBcdTg4NEMgKyBcdTZFMzhcdTY4MDcgKyBcdTdGM0FcdTUzRTNcdTRFMDBcdThENzdcdTUyMjBcdUZGMENcdTVFNzZcdTUxOTlcdTRFMDBcdTY3NjEgYXVkaXQgXHU3NTU5XHU3NUQ1XHUzMDAyXHJcblxyXG5pbXBvcnQgdHlwZSB7IExvZ1NpbmsgfSBmcm9tICcuLi9jb3JlL2xvZ2dlci5qcydcclxuaW1wb3J0IHsgcmVkYWN0IH0gZnJvbSAnLi4vY29yZS9yZWRhY3QuanMnXHJcbmltcG9ydCB7IGRhdGFEaXIgYXMgbHVtYURhdGFEaXIgfSBmcm9tICcuLi9jb3JlL3N0b3JlLmpzJ1xyXG5pbXBvcnQgeyBjcmVhdGVBY2Nlc3NTdG9yZSB9IGZyb20gJy4vYWNjZXNzLmpzJ1xyXG5pbXBvcnQgdHlwZSB7IEFjY2Vzc1N0b3JlLCBDaGF0UGVybXMgfSBmcm9tICcuL2FjY2Vzcy5qcydcclxuaW1wb3J0IHR5cGUgeyBIaXN0b3J5TXNnIH0gZnJvbSAnLi9oaXN0b3J5LmpzJ1xyXG5pbXBvcnQgeyBjcmVhdGVBdWRpdCB9IGZyb20gJy4vYXVkaXQuanMnXHJcbmltcG9ydCB0eXBlIHsgQXVkaXRTdG9yZSB9IGZyb20gJy4vYXVkaXQuanMnXHJcbmltcG9ydCB7IGNyZWF0ZUJhY2tmaWxsV29ya2VyIH0gZnJvbSAnLi9iYWNrZmlsbC5qcydcclxuaW1wb3J0IHR5cGUgeyBCYWNrZmlsbFByb2dyZXNzLCBCYWNrZmlsbFJlYXNvbiwgQmFja2ZpbGxXb3JrZXIgfSBmcm9tICcuL2JhY2tmaWxsLmpzJ1xyXG5pbXBvcnQgeyBvcGVuQ3Vyc29ycywgb3BlbkdhcHMgfSBmcm9tICcuL2N1cnNvcnMuanMnXHJcbmltcG9ydCB0eXBlIHsgQ3Vyc29yU3RvcmUsIEdhcFN0b3JlIH0gZnJvbSAnLi9jdXJzb3JzLmpzJ1xyXG5pbXBvcnQgeyBvcGVuRmVlZCB9IGZyb20gJy4vZmVlZC5qcydcclxuaW1wb3J0IHR5cGUgeyBGZWVkIH0gZnJvbSAnLi9mZWVkLmpzJ1xyXG5pbXBvcnQgeyBjcmVhdGVJbmdyZXNzIH0gZnJvbSAnLi9pbmdyZXNzLmpzJ1xyXG5pbXBvcnQgdHlwZSB7IEluZ3Jlc3MgfSBmcm9tICcuL2luZ3Jlc3MuanMnXHJcbmltcG9ydCB0eXBlIHsgRmVlZFJlY29yZCB9IGZyb20gJy4vdHlwZXMuanMnXHJcblxyXG4vKiogXHU5NzYyXHU2NzdGXHU0RTBBXHU4OTgxXHU3NzBCXHU3Njg0XHU1NkRFXHU4ODY1XHU4RkRCXHU1RUE2XHU1RkVCXHU3MTY3XHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgQmFja2ZpbGxWaWV3IHtcclxuICAvKiogXHU2QjYzXHU1NzI4XHU1NkRFXHU4ODY1XHU3Njg0XHU0RjFBXHU4QkREXHU0RTBFXHU4RkRCXHU1RUE2XHVGRjFCXHU3QTdBXHU5NUYyXHU2NUY2XHU0RTNBIG51bGxcdTMwMDIgKi9cclxuICBjdXJyZW50OiB7IGNoYXRJZDogc3RyaW5nOyBkb25lOiBudW1iZXI7IHRvdGFsOiBudW1iZXIgfSB8IG51bGxcclxuICAvKiogXHU1REYyXHU1MTY1XHU5NjFGXHU0RjQ2XHU4RkQ4XHU2Q0ExXHU4REQxXHU1QjhDXHU3Njg0XHU0RjVDXHU0RTFBXHU2NTcwXHVGRjA4XHU1NDJCXHU2QjYzXHU1NzI4XHU4REQxXHU3Njg0XHVGRjA5XHUzMDAyICovXHJcbiAgcGVuZGluZzogbnVtYmVyXHJcbiAgLyoqIFx1NjcwMFx1OEZEMVx1NEUwMFx1NkIyMVx1NTZERVx1ODg2NVx1NUI4Q1x1NjIxMFx1NzY4NFx1NEYxQVx1OEJERFx1RkYxQlx1NEUwMFx1NkIyMVx1OTBGRFx1NkNBMVx1OEREMVx1OEZDN1x1NjVGNlx1NEUzQSBudWxsXHUzMDAyICovXHJcbiAgbGFzdDogeyBjaGF0SWQ6IHN0cmluZzsgYXQ6IG51bWJlciB9IHwgbnVsbFxyXG59XHJcblxyXG4vKiogXHU2NTM5XHU2NzQzXHU5NjUwXHU3Njg0XHU3RUQzXHU2NzlDXHVGRjA4XHU3NkY0XHU2M0E1XHU3RUQ5XHU5NzYyXHU2NzdGXHU2M0E1XHU1M0UzXHU1RjUzXHU1NENEXHU1RTk0XHU0RjUzXHVGRjA5XHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgQWNjZXNzQ2hhbmdlIHtcclxuICAvKiogXHU0RjFBXHU4QkREIGlkXHUzMDAyICovXHJcbiAgY2hhdElkOiBzdHJpbmdcclxuICAvKiogXHU2NTM5XHU1QjhDXHU0RTRCXHU1NDBFXHU3Njg0XHU4QkZCXHU2NzQzXHU5NjUwXHUzMDAyICovXHJcbiAgcmVhZDogYm9vbGVhblxyXG4gIC8qKiBcdTY1MzlcdTVCOENcdTRFNEJcdTU0MEVcdTc2ODRcdTUxOTlcdTY3NDNcdTk2NTBcdTMwMDIgKi9cclxuICB3cml0ZTogYm9vbGVhblxyXG4gIC8qKiBcdTY3MkNcdTZCMjFcdTY2MkZcdTU0MjZcdTc3MUZcdTc2ODRcdTY1MzlcdTRFODZcdTY3NDNcdTk2NTBcdUZGMDhcdTkxQ0RcdTU5MERcdTYzODhcdTRFODhcdTRFM0EgZmFsc2VcdUZGMDlcdTMwMDIgKi9cclxuICBjaGFuZ2VkOiBib29sZWFuXHJcbiAgLyoqIFx1NjYyRlx1NTQyNlx1NTZFMFx1NkI2NFx1NTQyRlx1NTJBOFx1NEU4Nlx1NTM4Nlx1NTNGMlx1NTZERVx1ODg2NVx1MzAwMiAqL1xyXG4gIGJhY2tmaWxsU3RhcnRlZDogYm9vbGVhblxyXG4gIC8qKiBcdTVCOENcdTY1NzRcdTY3NDNcdTk2NTBcdThCQjBcdTVGNTVcdUZGMDhcdTU0MkJcdTYzODhcdTRFODggLyBcdTY0QTRcdTk1MDBcdTY1RjZcdTUyM0JcdUZGMDlcdTMwMDIgKi9cclxuICBwZXJtczogQ2hhdFBlcm1zXHJcbn1cclxuXHJcbi8qKiBcdTYzMDlcdTRGMUFcdThCRERcdTZFMDVcdTk2NjRcdTc2ODRcdTdFRDNcdTY3OUNcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBSZW1vdmVSZXN1bHQge1xyXG4gIC8qKiBcdTRGMUFcdThCREQgaWRcdTMwMDIgKi9cclxuICBjaGF0SWQ6IHN0cmluZ1xyXG4gIC8qKiBcdTUyMjBcdTYzODlcdTc2ODRcdTZEODhcdTYwNkZcdTY3NjFcdTY1NzBcdTMwMDIgKi9cclxuICByZW1vdmVkOiBudW1iZXJcclxuICAvKiogXHU2RTM4XHU2ODA3XHU2NjJGXHU1NDI2XHU0RTAwXHU1RTc2XHU1MjIwXHU5NjY0XHUzMDAyICovXHJcbiAgY3Vyc29yczogYm9vbGVhblxyXG4gIC8qKiBcdTUyMjBcdTYzODlcdTc2ODRcdTdGM0FcdTUzRTNcdTY3NjFcdTY1NzBcdTMwMDIgKi9cclxuICBnYXBzOiBudW1iZXJcclxufVxyXG5cclxuLyoqIFx1NTIxQlx1NUVGQVx1OEZEMFx1ODg0Q1x1NjVGNlx1OTcwMFx1ODk4MVx1NzY4NFx1NEY5RFx1OEQ1Nlx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIEZlZWRSdW50aW1lT3B0aW9ucyB7XHJcbiAgLyoqIFx1NjNEMlx1NEVGNlx1NjU3MFx1NjM2RVx1NjgzOVx1NzZFRVx1NUY1NVx1RkYxQlx1NEUwRFx1NEYyMFx1NzUyOCBzdG9yZS50cyBcdTc2ODQgZGF0YURpcigpXHVGRjA4XHU1M0Q3IExVTUFfREFUQV9ESVIgXHU1RjcxXHU1NENEXHVGRjA5XHUzMDAyICovXHJcbiAgZGF0YURpcj86IHN0cmluZ1xyXG4gIC8qKiBcdTRFM0JcdTRFQkEgUVEgXHU1M0Y3XHVGRjFBXHU0RTNCXHU0RUJBXHU3OUMxXHU4MDRBXHU2MDUyXHU4QkZCXHU1MTk5XHUzMDAxXHU0RTBEXHU4NDNEIGFjY2Vzcy5qc29uXHUzMDAyXHJcbiAgICogIFx1NEYyMFx1NTFGRFx1NjU3MFx1NjVGNlx1NkJDRlx1NkIyMVx1NzNCMFx1NTNENlx1RkYwOFx1OTc2Mlx1Njc3Rlx1NjUzOVx1NTNGN1x1NTQwRVx1N0FDQlx1NTM3M1x1NzUxRlx1NjU0OFx1RkYwOVx1MzAwMiAqL1xyXG4gIG93bmVyVWluOiBzdHJpbmcgfCAoKCkgPT4gc3RyaW5nKVxyXG4gIC8qKiBcdTY3M0FcdTU2NjhcdTRFQkEgUVEgXHU1M0Y3XHVGRjFBXHU3ODZDXHU4RkM3XHU2RUU0XHU4MUVBXHU1M0QxXHU2RDg4XHU2MDZGXHUzMDAxXHU1MjI0XHU1QjlBIGF0Qm90XHUzMDAyICovXHJcbiAgc2VsZlVpbjogc3RyaW5nXHJcbiAgLyoqIFx1NTNENlx1NUY1M1x1NTI0RFx1NjVGNlx1NTIzQlx1RkYwQ1x1OUVEOFx1OEJBNCBEYXRlLm5vd1x1RkYxQlx1NkQ0Qlx1OEJENVx1NkNFOFx1NTE2NVx1NTA0N1x1NjVGNlx1OTQ5Rlx1MzAwMiAqL1xyXG4gIG5vdz86ICgpID0+IG51bWJlclxyXG4gIC8qKiBcdTY1RTVcdTVGRDdcdTUxRkFcdTUzRTNcdTMwMDIgKi9cclxuICBsb2c/OiBMb2dTaW5rXHJcbiAgLyoqIFx1NjJDOVx1NEUwMFx1OTg3NVx1NTM4Nlx1NTNGMlx1RkYxQlx1OEZERVx1NjNBNVx1NUM0Mlx1NjNBNVx1NTk3RFx1NTQwRVx1NzUzMVx1ODhDNVx1OTE0RFx1NUM0Mlx1NkNFOFx1NTE2NVx1RkYwQ1x1NEUwRFx1NEYyMFx1NjVGNlx1NTZERVx1ODg2NVx1NTNFQVx1OEJCMFx1NjVFNVx1NUZEN1x1MzAwMiAqL1xyXG4gIGZldGNoPzogKGNoYXRJZDogc3RyaW5nLCBwYWdlOiB7IHNlcT86IG51bWJlcjsgY291bnQ6IG51bWJlciB9KSA9PiBQcm9taXNlPEhpc3RvcnlNc2dbXT5cclxuICAvKiogXHU2QkNGXHU3OUNEXHU1NkRFXHU4ODY1XHU1MzlGXHU1NkUwXHU3Njg0XHU2QjIxXHU2NTcwXHU0RTBBXHU5NjUwXHVGRjBDXHU5RUQ4XHU4QkE0IDUwMCAvIDIwMCAvIDUwXHUzMDAyICovXHJcbiAgbGltaXRzPzogUmVjb3JkPEJhY2tmaWxsUmVhc29uLCBudW1iZXI+XHJcbiAgLyoqIFx1NTM1NVx1OTg3NVx1Njc2MVx1NjU3MFx1RkYwQ1x1OUVEOFx1OEJBNCA1MFx1MzAwMiAqL1xyXG4gIHBhZ2VTaXplPzogbnVtYmVyXHJcbiAgLyoqIFx1NzZGOFx1OTBCQlx1NEUyNFx1NkIyMVx1OEJGN1x1NkM0Mlx1NEU0Qlx1OTVGNFx1NzY4NFx1N0I0OVx1NUY4NVx1RkYwQ1x1OUVEOFx1OEJBNCA1MDBtc1x1MzAwMiAqL1xyXG4gIHJlcXVlc3RJbnRlcnZhbE1zPzogbnVtYmVyXHJcbiAgLyoqIFx1N0I0OVx1NUY4NVx1NUI5RVx1NzNCMFx1RkYxQlx1NkQ0Qlx1OEJENVx1NkNFOFx1NTE2NVx1MzAwQ1x1NTNFQVx1NjNBOFx1OEZEQlx1NTA0N1x1NjVGNlx1OTQ5Rlx1MzAwRFx1NzY4NFx1NzI0OFx1NjcyQ1x1MzAwMiAqL1xyXG4gIHNsZWVwPzogKG1zOiBudW1iZXIpID0+IFByb21pc2U8dm9pZD5cclxuICAvKiogXHU4NDNEXHU3NkQ4XHU1NDBFXHU3Njg0XHU1MjA2XHU1M0QxXHU1MUZBXHU1M0UzXHVGRjA4U2lnbmFsIC8gXHU0RjFBXHU4QkREXHU4REVGXHU3NTMxXHU3Njg0XHU2MzAyXHU3MEI5XHVGRjA5XHVGRjFCXHU5RUQ4XHU4QkE0XHU0RUMwXHU0RTQ4XHU5MEZEXHU0RTBEXHU1MDVBXHUzMDAyICovXHJcbiAgZGlzcGF0Y2g/OiAocmVjOiBGZWVkUmVjb3JkKSA9PiB2b2lkXHJcbn1cclxuXHJcbi8qKiBcdThGRDBcdTg4NENcdTY1RjZcdTUxRkFcdTUzRTNcdUZGMUFcdThERUZcdTc1MzFcdTRFMEVcdTk3NjJcdTY3N0ZcdTUzRUFcdThCQTRcdThGRDlcdTRFMDBcdTVDNDJcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBGZWVkUnVudGltZSB7XHJcbiAgLyoqIFx1Njc0M1x1OTY1MFx1NzBFRFx1ODg2OFx1MzAwMiAqL1xyXG4gIGFjY2VzczogQWNjZXNzU3RvcmVcclxuICAvKiogXHU2RDg4XHU2MDZGXHU1QjU4XHU1MEE4XHUzMDAyICovXHJcbiAgZmVlZDogRmVlZFxyXG4gIC8qKiBcdTZFMzhcdTY4MDdcdTMwMDIgKi9cclxuICBjdXJzb3JzOiBDdXJzb3JTdG9yZVxyXG4gIC8qKiBcdTdGM0FcdTUzRTNcdTMwMDIgKi9cclxuICBnYXBzOiBHYXBTdG9yZVxyXG4gIC8qKiBcdTY1NEZcdTYxMUZcdTUyQThcdTRGNUNcdTc1NTlcdTc1RDVcdTMwMDIgKi9cclxuICBhdWRpdDogQXVkaXRTdG9yZVxyXG4gIC8qKiBcdTU2REVcdTg4NjVcdTk2MUZcdTUyMTdcdTMwMDIgKi9cclxuICBiYWNrZmlsbDogQmFja2ZpbGxXb3JrZXJcclxuICAvKiogXHU0RThCXHU0RUY2XHU1MTY1XHU1M0UzXHVGRjA4XHU4RkRFXHU2M0E1XHU1QzQyXHU2M0E1XHU0RTBBXHU1NDBFXHU3NTMxXHU1QjgzXHU1NTgyXHU0RThCXHU0RUY2XHVGRjA5XHUzMDAyICovXHJcbiAgaW5ncmVzczogSW5ncmVzc1xyXG4gIC8qKiBcdTYzOTJcdTRFMDBcdTZCMjEgcmVzdGFydCBcdTU2REVcdTg4NjVcdUZGMDhcdTRFM0JcdTRFQkFcdTc5QzFcdTgwNEEgKyBcdTVERjJcdTYzODhcdTY3NDNcdTRGMUFcdThCRERcdUZGMDlcdUZGMENcdTg4NjVcdTRFMEEgRFNIIFx1NTE3M1x1OTVFRFx1NjcxRlx1OTVGNFx1NzY4NFx1NkQ4OFx1NjA2Rlx1RkYxQlx1NTNFRlx1OTFDRFx1NTkwRFx1OEMwM1x1NzUyOFx1RkYwQ1x1NUU0Mlx1N0I0OVx1OTc2MCBmZWVkIFx1NEUwRVx1NkUzOFx1NjgwN1x1MzAwMiAqL1xyXG4gIHN0YXJ0KCk6IHZvaWRcclxuICAvKiogXHU1QjlFXHU2NUY2XHU4RkRFXHU2M0E1XHU2NUFEXHU3RUJGXHU1NDBFXHU5MUNEXHU2NUIwXHU4RkRFXHU0RTBBXHVGRjA4ZnJvbVx1MjE5MnRvIFx1N0E5N1x1NTNFM1x1NkNBMVx1NTcyOFx1NjUzNlx1RkYwOVx1RkYxQVx1N0VEOVx1NjM4OFx1Njc0M1x1NEYxQVx1OEJERFx1OEJCMFx1N0YzQVx1NTNFM1x1NUU3Nlx1NjM5MiByZWNvbm5lY3QgXHU1NkRFXHU4ODY1XHUzMDAyICovXHJcbiAgbm90ZURpc2Nvbm5lY3QoZnJvbTogbnVtYmVyLCB0bzogbnVtYmVyKTogdm9pZFxyXG4gIC8qKiBcdTY1MzlcdThCRkIgLyBcdTUxOTlcdTY3NDNcdTk2NTBcdUZGMUJcdTYzODhcdTRFODhcdThCRkJcdTY3NDNcdTk2NTBcdTRFMTRcdTc3MUZcdTc2ODRcdTUzRDhcdTY2RjRcdTY1RjZcdTgxRUFcdTUyQThcdTYzOTJcdTU2REVcdTg4NjVcdTMwMDIgKi9cclxuICBzZXRBY2Nlc3MoY2hhdElkOiBzdHJpbmcsIHBhdGNoOiB7IHJlYWQ/OiBib29sZWFuOyB3cml0ZT86IGJvb2xlYW4gfSk6IEFjY2Vzc0NoYW5nZVxyXG4gIC8qKiBcdTUzRDZcdTU2REVcdTg4NjVcdThGREJcdTVFQTZcdTVGRUJcdTcxNjdcdUZGMDhcdTk3NjJcdTY3N0ZcdThGNkVcdThCRTJcdUZGMDlcdTMwMDIgKi9cclxuICBiYWNrZmlsbFN0YXRlKCk6IEJhY2tmaWxsVmlld1xyXG4gIC8qKiBcdTYzMDlcdTRGMUFcdThCRERcdTZFMDVcdTk2NjRcdTZEODhcdTYwNkZcdTMwMDFcdTZFMzhcdTY4MDdcdTMwMDFcdTdGM0FcdTUzRTNcdTVFNzZcdTc1NTlcdTc1RDVcdTMwMDIgKi9cclxuICByZW1vdmVDaGF0KGNoYXRJZDogc3RyaW5nLCB2aWE/OiBzdHJpbmcpOiBQcm9taXNlPFJlbW92ZVJlc3VsdD5cclxuICAvKiogXHU3QjQ5XHU1NkRFXHU4ODY1XHU5NjFGXHU1MjE3XHU4REQxXHU1QjhDXHVGRjA4XHU2RDRCXHU4QkQ1XHU0RTBFXHU1Mzc4XHU4RjdEXHU2NUY2XHU3NTI4XHVGRjA5XHUzMDAyICovXHJcbiAgaWRsZSgpOiBQcm9taXNlPHZvaWQ+XHJcbiAgLyoqIFx1NUYzQVx1NTIzNiBmbHVzaCBcdTVFNzZcdTUwNUNcdTVCOUFcdTY1RjZcdTU2NjhcdUZGMDhcdTYzMDJcdTVCQkZcdTRFM0JcdTc1MUZcdTU0N0RcdTU0NjhcdTY3MUZcdUZGMDlcdTMwMDIgKi9cclxuICBjbG9zZSgpOiBQcm9taXNlPHZvaWQ+XHJcbn1cclxuXHJcbi8qKiBcdTU2REVcdTg4NjVcdTRFMEFcdTk2NTBcdTlFRDhcdThCQTRcdTUwM0NcdUZGMUFcdTk5OTZcdTZCMjFcdTYzODhcdTRFODggLyBcdTVGMDBcdTY3M0FcdTg4NjVcdTlGNTAgLyBcdTkxQ0RcdThGREVcdTg4NjVcdTlGNTBcdTMwMDIgKi9cclxuY29uc3QgREVGQVVMVF9MSU1JVFM6IFJlY29yZDxCYWNrZmlsbFJlYXNvbiwgbnVtYmVyPiA9IHsgZ3JhbnQ6IDUwMCwgcmVzdGFydDogMjAwLCByZWNvbm5lY3Q6IDUwIH1cclxuXHJcbi8qKlxyXG4gKiBcdTY3ODRcdTkwMjBcdThGRDBcdTg4NENcdTY1RjZcdUZGMUFcdTYyNDBcdTY3MDkgc3RvcmUgXHU1MTcxXHU3NTI4XHU0RTAwXHU0RTJBXHU2NTcwXHU2MzZFXHU3NkVFXHU1RjU1XHU0RTBFXHU2NUY2XHU5NDlGXHUzMDAyXHJcbiAqIEBwYXJhbSBvcHRpb25zIFx1ODlDMSBGZWVkUnVudGltZU9wdGlvbnNcdTMwMDJcclxuICogQHJldHVybnMgXHU4RkQwXHU4ODRDXHU2NUY2XHU1MUZBXHU1M0UzXHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gY3JlYXRlRmVlZFJ1bnRpbWUob3B0aW9uczogRmVlZFJ1bnRpbWVPcHRpb25zKTogRmVlZFJ1bnRpbWUge1xyXG4gIGNvbnN0IG5vdyA9IG9wdGlvbnMubm93ID8/IERhdGUubm93XHJcbiAgY29uc3QgbG9nID0gb3B0aW9ucy5sb2dcclxuICBjb25zdCBkaXIgPSBvcHRpb25zLmRhdGFEaXIgPz8gbHVtYURhdGFEaXIoKVxyXG5cclxuICBjb25zdCBhY2Nlc3MgPSBjcmVhdGVBY2Nlc3NTdG9yZSh7IGRhdGFEaXI6IGRpciwgb3duZXJVaW46IG9wdGlvbnMub3duZXJVaW4sIG5vdywgbG9nIH0pXHJcbiAgY29uc3QgZmVlZCA9IG9wZW5GZWVkKHsgZGF0YURpcjogZGlyLCBub3csIGxvZyB9KVxyXG4gIGNvbnN0IGN1cnNvcnMgPSBvcGVuQ3Vyc29ycyh7IGRhdGFEaXI6IGRpciwgbG9nIH0pXHJcbiAgY29uc3QgZ2FwcyA9IG9wZW5HYXBzKHsgZGF0YURpcjogZGlyLCBsb2cgfSlcclxuICBjb25zdCBhdWRpdCA9IGNyZWF0ZUF1ZGl0KHsgZGF0YURpcjogZGlyLCBub3csIGxvZyB9KVxyXG5cclxuICAvKiogXHU2QjYzXHU1NzI4XHU4REQxXHU3Njg0XHU0RjFBXHU4QkREXHU4RkRCXHU1RUE2XHVGRjFCXHU3QTdBXHU5NUYyXHU2NUY2XHU0RTNBIG51bGxcdTMwMDIgKi9cclxuICBsZXQgY3VycmVudDogeyBjaGF0SWQ6IHN0cmluZzsgZG9uZTogbnVtYmVyOyB0b3RhbDogbnVtYmVyIH0gfCBudWxsID0gbnVsbFxyXG4gIC8qKiBcdTVERjJcdTUxNjVcdTk2MUZcdTRGNDZcdThGRDhcdTZDQTFcdThERDFcdTVCOENcdTc2ODRcdTRGNUNcdTRFMUFcdTY1NzBcdTMwMDIgKi9cclxuICBsZXQgcGVuZGluZyA9IDBcclxuICAvKiogXHU2NzAwXHU4RkQxXHU0RTAwXHU2QjIxXHU1NkRFXHU4ODY1XHU1QjhDXHU2MjEwXHU3Njg0XHU0RjFBXHU4QkREXHUzMDAyICovXHJcbiAgbGV0IGxhc3Q6IHsgY2hhdElkOiBzdHJpbmc7IGF0OiBudW1iZXIgfSB8IG51bGwgPSBudWxsXHJcblxyXG4gIGNvbnN0IGJhY2tmaWxsID0gY3JlYXRlQmFja2ZpbGxXb3JrZXIoe1xyXG4gICAgZmVlZCxcclxuICAgIGN1cnNvcnMsXHJcbiAgICBnYXBzLFxyXG4gICAgZmV0Y2g6XHJcbiAgICAgIG9wdGlvbnMuZmV0Y2ggPz9cclxuICAgICAgKGFzeW5jICgpID0+IHtcclxuICAgICAgICB0aHJvdyBuZXcgRXJyb3IoJ09uZUJvdCBcdTdGNTFcdTUxNzNcdThGRDhcdTZDQTFcdTYzQTVcdTUxNjVcdUZGMENcdTU2REVcdTg4NjVcdTY2ODJcdTRFMERcdTUzRUZcdTc1MjgnKVxyXG4gICAgICB9KSxcclxuICAgIGxpbWl0czogb3B0aW9ucy5saW1pdHMgPz8gREVGQVVMVF9MSU1JVFMsXHJcbiAgICBwYWdlU2l6ZTogb3B0aW9ucy5wYWdlU2l6ZSxcclxuICAgIHJlcXVlc3RJbnRlcnZhbE1zOiBvcHRpb25zLnJlcXVlc3RJbnRlcnZhbE1zLFxyXG4gICAgc2xlZXA6IG9wdGlvbnMuc2xlZXAsXHJcbiAgICBub3csXHJcbiAgICBzZWxmVWluOiBvcHRpb25zLnNlbGZVaW4sXHJcbiAgICBsb2csXHJcbiAgfSlcclxuXHJcbiAgYmFja2ZpbGwub25Qcm9ncmVzcygocHJvZ3Jlc3M6IEJhY2tmaWxsUHJvZ3Jlc3MpOiB2b2lkID0+IHtcclxuICAgIGN1cnJlbnQgPSB7IGNoYXRJZDogcHJvZ3Jlc3MuY2hhdElkLCBkb25lOiBwcm9ncmVzcy5kb25lLCB0b3RhbDogcHJvZ3Jlc3MudG90YWwgfVxyXG4gIH0pXHJcbiAgYmFja2ZpbGwub25Eb25lKChkb25lKTogdm9pZCA9PiB7XHJcbiAgICBwZW5kaW5nID0gTWF0aC5tYXgoMCwgcGVuZGluZyAtIDEpXHJcbiAgICBpZiAoY3VycmVudD8uY2hhdElkID09PSBkb25lLmNoYXRJZCkgY3VycmVudCA9IG51bGxcclxuICAgIGxhc3QgPSB7IGNoYXRJZDogZG9uZS5jaGF0SWQsIGF0OiBub3coKSB9XHJcbiAgfSlcclxuXHJcbiAgY29uc3QgaW5ncmVzcyA9IGNyZWF0ZUluZ3Jlc3Moe1xyXG4gICAgYWNjZXNzLFxyXG4gICAgZmVlZCxcclxuICAgIGRpc3BhdGNoOiBvcHRpb25zLmRpc3BhdGNoID8/ICgoKSA9PiB7fSksXHJcbiAgICBzZWxmVWluOiBvcHRpb25zLnNlbGZVaW4sXHJcbiAgICBsb2csXHJcbiAgfSlcclxuXHJcbiAgLyoqXHJcbiAgICogXHU2MjhBXHU0RjFBXHU4QkREXHU2MzkyXHU4RkRCXHU1NkRFXHU4ODY1XHU5NjFGXHU1MjE3XHVGRjBDXHU1RTc2XHU4QkIwXHU4RDI2XHU3QjQ5XHU1QjgzXHU3RUQzXHU2NzVGXHUzMDAyXHJcbiAgICogQHBhcmFtIGNoYXRJZCBcdTRGMUFcdThCREQgaWRcdTMwMDJcclxuICAgKiBAcGFyYW0gcmVhc29uIFx1NTZERVx1ODg2NVx1NTM5Rlx1NTZFMFx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIGVucXVldWVCYWNrZmlsbChjaGF0SWQ6IHN0cmluZywgcmVhc29uOiBCYWNrZmlsbFJlYXNvbik6IHZvaWQge1xyXG4gICAgcGVuZGluZyArPSAxXHJcbiAgICBiYWNrZmlsbC5lbnF1ZXVlKHsgY2hhdElkLCByZWFzb24gfSlcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NTNENlx1NjdEMFx1NEYxQVx1OEJERFx1NzY4NFx1NUI4Q1x1NjU3NFx1Njc0M1x1OTY1MFx1RkYxQlx1NkNBMVx1NjcwOVx1OEJCMFx1NUY1NVx1NjVGNlx1NjMwOVx1OUVEOFx1OEJBNFx1NTAzQyArIFx1NUY1M1x1NEUwQlx1NUYwMFx1NTE3M1x1NjJGQ1x1NEUwMFx1NjgzQ1x1MzAwMlxyXG4gICAqIEBwYXJhbSBjaGF0SWQgXHU0RjFBXHU4QkREIGlkXHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NzQzXHU5NjUwXHU4QkIwXHU1RjU1XHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gcGVybXNPZihjaGF0SWQ6IHN0cmluZyk6IENoYXRQZXJtcyB7XHJcbiAgICBjb25zdCBmb3VuZCA9IGFjY2Vzcy5saXN0KCkuZmluZCgoaXRlbSkgPT4gaXRlbS5jaGF0SWQgPT09IGNoYXRJZClcclxuICAgIGlmIChmb3VuZCkge1xyXG4gICAgICByZXR1cm4ge1xyXG4gICAgICAgIHJlYWQ6IGZvdW5kLnJlYWQsXHJcbiAgICAgICAgd3JpdGU6IGZvdW5kLndyaXRlLFxyXG4gICAgICAgIHJlYWRHcmFudGVkQXQ6IGZvdW5kLnJlYWRHcmFudGVkQXQsXHJcbiAgICAgICAgd3JpdGVHcmFudGVkQXQ6IGZvdW5kLndyaXRlR3JhbnRlZEF0LFxyXG4gICAgICAgIHJldm9rZWRSZWFkQXQ6IGZvdW5kLnJldm9rZWRSZWFkQXQsXHJcbiAgICAgICAgcmV2b2tlZFdyaXRlQXQ6IGZvdW5kLnJldm9rZWRXcml0ZUF0LFxyXG4gICAgICB9XHJcbiAgICB9XHJcbiAgICByZXR1cm4ge1xyXG4gICAgICByZWFkOiBhY2Nlc3MuY2FuUmVhZChjaGF0SWQpLFxyXG4gICAgICB3cml0ZTogYWNjZXNzLmNhbldyaXRlKGNoYXRJZCksXHJcbiAgICAgIHJlYWRHcmFudGVkQXQ6IG51bGwsXHJcbiAgICAgIHdyaXRlR3JhbnRlZEF0OiBudWxsLFxyXG4gICAgICByZXZva2VkUmVhZEF0OiBudWxsLFxyXG4gICAgICByZXZva2VkV3JpdGVBdDogbnVsbCxcclxuICAgIH1cclxuICB9XHJcblxyXG4gIHJldHVybiB7XHJcbiAgICBhY2Nlc3MsXHJcbiAgICBmZWVkLFxyXG4gICAgY3Vyc29ycyxcclxuICAgIGdhcHMsXHJcbiAgICBhdWRpdCxcclxuICAgIGJhY2tmaWxsLFxyXG4gICAgaW5ncmVzcyxcclxuXHJcbiAgICBzdGFydCgpOiB2b2lkIHtcclxuICAgICAgLy8gXHU0RTNCXHU0RUJBXHU3OUMxXHU4MDRBXHU0RTBEXHU1NzI4IGFjY2Vzcy5saXN0KCkgXHU5MUNDXHVGRjA4XHU2MDUyXHU4QkZCXHU1MTk5XHUzMDAxXHU0RTBEXHU4NDNEXHU3NkQ4XHVGRjA5XHVGRjBDXHU4OTgxXHU1MzU1XHU3MkVDXHU1MkEwXHU4RkRCXHU2NzY1XHJcbiAgICAgIGNvbnN0IGNoYXRzID0gbmV3IFNldDxzdHJpbmc+KClcclxuICAgICAgY29uc3Qgb3duZXIgPSBhY2Nlc3Mub3duZXJDaGF0SWQoKVxyXG4gICAgICBpZiAob3duZXIgIT09ICcnKSBjaGF0cy5hZGQob3duZXIpXHJcbiAgICAgIGZvciAoY29uc3QgaXRlbSBvZiBhY2Nlc3MubGlzdCgpKSBpZiAoaXRlbS5yZWFkKSBjaGF0cy5hZGQoaXRlbS5jaGF0SWQpXHJcbiAgICAgIGZvciAoY29uc3QgY2hhdElkIG9mIGNoYXRzKSBlbnF1ZXVlQmFja2ZpbGwoY2hhdElkLCAncmVzdGFydCcpXHJcbiAgICAgIGlmIChjaGF0cy5zaXplID4gMCkgbG9nPy5pbmZvKGBcdTU0MkZcdTUyQThcdTU2REVcdTg4NjVcdUZGMUEke2NoYXRzLnNpemV9IFx1NEUyQVx1NEYxQVx1OEJERFx1RkYwOFx1NTQyQlx1NEUzQlx1NEVCQVx1NzlDMVx1ODA0QVx1RkYwOWApXHJcbiAgICB9LFxyXG5cclxuICAgIG5vdGVEaXNjb25uZWN0KGZyb206IG51bWJlciwgdG86IG51bWJlcik6IHZvaWQge1xyXG4gICAgICAvLyBcdTUzRUFcdTY3MDlcdTYzODhcdTY3NDNcdTRGMUFcdThCRERcdTYyNERcdTUzRUZcdTgwRkRcdTRFMjJcdTVCOUVcdTY1RjZcdTZEODhcdTYwNkZcdUZGMENcdTdGM0FcdTUzRTNcdTRFNUZcdTVDMzFcdTUzRUFcdTRFM0FcdTVCODNcdTRFRUNcdThCQjBcclxuICAgICAgY29uc3QgY2hhdHMgPSBuZXcgU2V0PHN0cmluZz4oKVxyXG4gICAgICBjb25zdCBvd25lciA9IGFjY2Vzcy5vd25lckNoYXRJZCgpXHJcbiAgICAgIGlmIChvd25lciAhPT0gJycpIGNoYXRzLmFkZChvd25lcilcclxuICAgICAgZm9yIChjb25zdCBpdGVtIG9mIGFjY2Vzcy5saXN0KCkpIGlmIChpdGVtLnJlYWQpIGNoYXRzLmFkZChpdGVtLmNoYXRJZClcclxuICAgICAgaWYgKGNoYXRzLnNpemUgPT09IDApIHJldHVyblxyXG4gICAgICBmb3IgKGNvbnN0IGNoYXRJZCBvZiBjaGF0cykge1xyXG4gICAgICAgIC8vIFx1NTE0OFx1OEJCMFx1N0YzQVx1NTNFM1x1NTE4RFx1NjM5Mlx1NTZERVx1ODg2NVx1RkYxQVx1NTZERVx1ODg2NVx1ODg2NVx1NUY5N1x1NEUwQVx1NzY4NFx1OTBFOFx1NTIwNlx1NEYxQVx1ODhBQlx1NUU0Mlx1N0I0OVx1N0QyMlx1NUYxNVx1NjMyMVx1NEY0Rlx1OTFDRFx1NTkwRFx1NTE2NVx1NUU5M1x1RkYwQ1x1ODg2NVx1NEUwRFx1NEUwQVx1NzY4NFx1NzU1OVx1Nzc0MFx1N0YzQVx1NTNFM1x1NTNFRlx1ODlFM1x1OTFDQVxyXG4gICAgICAgIGdhcHMucmVjb3JkKHsgY2hhdElkLCBhdDogdG8sIHJlYXNvbjogJ1x1OEZERVx1NjNBNVx1NEUyRFx1NjVBRCcsIGZyb21BdDogZnJvbSwgdG9BdDogdG8sIGJmOiAncmVjb25uZWN0JyB9KVxyXG4gICAgICAgIGVucXVldWVCYWNrZmlsbChjaGF0SWQsICdyZWNvbm5lY3QnKVxyXG4gICAgICB9XHJcbiAgICAgIGxvZz8uaW5mbyhcclxuICAgICAgICByZWRhY3QoYFx1NUI5RVx1NjVGNlx1OEZERVx1NjNBNVx1NjVBRFx1N0VCRiAke01hdGgucm91bmQoKHRvIC0gZnJvbSkgLyAxMDAwKX0gXHU3OUQyXHU1NDBFXHU2MDYyXHU1OTBEXHVGRjFBJHtjaGF0cy5zaXplfSBcdTRFMkFcdTRGMUFcdThCRERcdThCQjBcdTdGM0FcdTUzRTNcdTVFNzZcdTYzOTJcdTkxQ0RcdThGREVcdTU2REVcdTg4NjVgKSxcclxuICAgICAgKVxyXG4gICAgfSxcclxuXHJcbiAgICBzZXRBY2Nlc3MoY2hhdElkOiBzdHJpbmcsIHBhdGNoOiB7IHJlYWQ/OiBib29sZWFuOyB3cml0ZT86IGJvb2xlYW4gfSk6IEFjY2Vzc0NoYW5nZSB7XHJcbiAgICAgIGxldCBjaGFuZ2VkID0gZmFsc2VcclxuICAgICAgbGV0IGJhY2tmaWxsU3RhcnRlZCA9IGZhbHNlXHJcbiAgICAgIGlmIChwYXRjaC5yZWFkID09PSB0cnVlKSB7XHJcbiAgICAgICAgY29uc3QgcmVzdWx0ID0gYWNjZXNzLmdyYW50UmVhZChjaGF0SWQpXHJcbiAgICAgICAgY2hhbmdlZCA9IGNoYW5nZWQgfHwgcmVzdWx0LmNoYW5nZWRcclxuICAgICAgICBpZiAocmVzdWx0LmNoYW5nZWQpIHtcclxuICAgICAgICAgIGVucXVldWVCYWNrZmlsbChjaGF0SWQsICdncmFudCcpXHJcbiAgICAgICAgICBiYWNrZmlsbFN0YXJ0ZWQgPSB0cnVlXHJcbiAgICAgICAgfVxyXG4gICAgICB9IGVsc2UgaWYgKHBhdGNoLnJlYWQgPT09IGZhbHNlKSB7XHJcbiAgICAgICAgY2hhbmdlZCA9IGFjY2Vzcy5yZXZva2VSZWFkKGNoYXRJZCkuY2hhbmdlZCB8fCBjaGFuZ2VkXHJcbiAgICAgIH1cclxuICAgICAgaWYgKHBhdGNoLndyaXRlID09PSB0cnVlKSBjaGFuZ2VkID0gYWNjZXNzLmdyYW50V3JpdGUoY2hhdElkKS5jaGFuZ2VkIHx8IGNoYW5nZWRcclxuICAgICAgZWxzZSBpZiAocGF0Y2gud3JpdGUgPT09IGZhbHNlKSBjaGFuZ2VkID0gYWNjZXNzLnJldm9rZVdyaXRlKGNoYXRJZCkuY2hhbmdlZCB8fCBjaGFuZ2VkXHJcblxyXG4gICAgICBjb25zdCBwZXJtcyA9IHBlcm1zT2YoY2hhdElkKVxyXG4gICAgICAvLyBcdTRGMUFcdThCREQgaWQgXHU0RTBEXHU2NjJGXHU2NTRGXHU2MTFGXHU1MDNDXHVGRjBDXHU0RjQ2XHU0RUNEXHU3RURGXHU0RTAwXHU4RkM3IHJlZGFjdFx1RkYwQ1x1OTA3Rlx1NTE0RFx1NUMwNlx1Njc2NVx1NjVFNVx1NUZEN1x1OTFDQ1x1NkRGN1x1OEZEQlx1NTIyQlx1NzY4NFx1NUI1N1x1NkJCNVxyXG4gICAgICBsb2c/LmluZm8oXHJcbiAgICAgICAgcmVkYWN0KFxyXG4gICAgICAgICAgYFx1NEYxQVx1OEJERFx1Njc0M1x1OTY1MCAke2NoYXRJZH1cdUZGMUFcdThCRkI9JHtwZXJtcy5yZWFkID8gJ1x1NUYwMCcgOiAnXHU1MTczJ30gXHU1MTk5PSR7cGVybXMud3JpdGUgPyAnXHU1RjAwJyA6ICdcdTUxNzMnfSR7Y2hhbmdlZCA/ICdcdUZGMDhcdTVERjJcdTUzRDhcdTY2RjRcdUZGMDknIDogJ1x1RkYwOFx1NjVFMFx1NTNEOFx1NTMxNlx1RkYwOSd9YCxcclxuICAgICAgICApLFxyXG4gICAgICApXHJcbiAgICAgIHJldHVybiB7IGNoYXRJZCwgcmVhZDogcGVybXMucmVhZCwgd3JpdGU6IHBlcm1zLndyaXRlLCBjaGFuZ2VkLCBiYWNrZmlsbFN0YXJ0ZWQsIHBlcm1zIH1cclxuICAgIH0sXHJcblxyXG4gICAgYmFja2ZpbGxTdGF0ZSgpOiBCYWNrZmlsbFZpZXcge1xyXG4gICAgICByZXR1cm4geyBjdXJyZW50LCBwZW5kaW5nLCBsYXN0IH1cclxuICAgIH0sXHJcblxyXG4gICAgYXN5bmMgcmVtb3ZlQ2hhdChjaGF0SWQ6IHN0cmluZywgdmlhID0gJ2FwaScpOiBQcm9taXNlPFJlbW92ZVJlc3VsdD4ge1xyXG4gICAgICBjb25zdCByZW1vdmVkID0gYXdhaXQgZmVlZC5yZW1vdmVDaGF0KGNoYXRJZClcclxuICAgICAgY29uc3QgY3Vyc29yc1JlbW92ZWQgPSBjdXJzb3JzLnJlbW92ZShjaGF0SWQpXHJcbiAgICAgIGNvbnN0IGdhcHNSZW1vdmVkID0gZ2Fwcy5jbGVhcihjaGF0SWQpXHJcbiAgICAgIGF1ZGl0LnJlY29yZCh7IGFjdGlvbjogJ2ZlZWQucmVtb3ZlJywgY2hhdElkLCByZW1vdmVkLCBjdXJzb3JzOiBjdXJzb3JzUmVtb3ZlZCwgZ2FwczogZ2Fwc1JlbW92ZWQsIHZpYSB9KVxyXG4gICAgICBsb2c/LmluZm8oXHJcbiAgICAgICAgcmVkYWN0KFxyXG4gICAgICAgICAgYFx1NkUwNVx1OTY2NFx1NEYxQVx1OEJERFx1NjU3MFx1NjM2RSAke2NoYXRJZH1cdUZGMUFcdTZEODhcdTYwNkYgJHtyZW1vdmVkfSBcdTY3NjFcdUZGMENcdTZFMzhcdTY4MDcgJHtjdXJzb3JzUmVtb3ZlZCA/ICdcdTVERjJcdTUyMjAnIDogJ1x1NjVFMCd9XHVGRjBDXHU3RjNBXHU1M0UzICR7Z2Fwc1JlbW92ZWR9IFx1Njc2MWAsXHJcbiAgICAgICAgKSxcclxuICAgICAgKVxyXG4gICAgICByZXR1cm4geyBjaGF0SWQsIHJlbW92ZWQsIGN1cnNvcnM6IGN1cnNvcnNSZW1vdmVkLCBnYXBzOiBnYXBzUmVtb3ZlZCB9XHJcbiAgICB9LFxyXG5cclxuICAgIGFzeW5jIGlkbGUoKTogUHJvbWlzZTx2b2lkPiB7XHJcbiAgICAgIGF3YWl0IGJhY2tmaWxsLmlkbGUoKVxyXG4gICAgfSxcclxuXHJcbiAgICBhc3luYyBjbG9zZSgpOiBQcm9taXNlPHZvaWQ+IHtcclxuICAgICAgYXdhaXQgZmVlZC5jbG9zZSgpXHJcbiAgICB9LFxyXG4gIH1cclxufVxyXG4iLCAiLy8gTHVtYSBcdTAwQjcgXHU2RDg4XHU4RDM5XHU4RkI5XHU3NTRDXHVGRjFBXHU3RUQ5XHU0RTBCXHU2RTM4XHVGRjA4U2lnbmFsIC8gXHU0RjFBXHU4QkREIC8gXHU0RUZCXHU1MkExXHVGRjA5XHU4QkZCXHU2NTcwXHU2MzZFXHU3Njg0XHU0RTAwXHU1QzQyXHU4NTg0XHU1QzAxXHU4OEM1XHJcbi8vXHJcbi8vIFx1OEJCRVx1OEJBMVx1ODlDMVx1MzAwQVFRIFx1NkQ4OFx1NjA2Rlx1NjNBNVx1NjUzNlx1NEUwRVx1NUI1OFx1NTBBOFx1NjczQVx1NTIzNlx1MzAwQlx1MDBBNzQuNCAvIFx1MDBBN1x1NTE2RFx1RkYxQVxyXG4vLyAgIC0gXHU2NEE0XHU5NTAwXHU4QkZCXHU1NDBFXHU2RDg4XHU4RDM5XHU5NEZFXHU1RkM1XHU5ODdCXHU2NTc0XHU0RjUzXHU4REYzXHU4RkM3XHVGRjFBcmVhZENvbnRleHQgXHU2QkNGXHU2QjIxXHU3M0IwXHU2N0U1XHU2NzQzXHU5NjUwXHU3MEVEXHU4ODY4XHVGRjBDXHU0RTBEXHU3RjEzXHU1QjU4XHU3RUQzXHU2NzlDXHVGRjFCXHJcbi8vICAgLSBcdTU2REVcdTg4NjVcdTc5RUZcdTUzOEJcdTkxQ0NcdTc2ODQgZGlyZWN0ZWQgXHU0RkUxXHU1M0Y3XHU1M0VBXHU2NzA5XHUzMDBDXHU2NUIwXHU5QzlDXHUzMDBEXHU3Njg0XHU2MjREXHU1MTQxXHU4QkI4XHU1RjAwL1x1N0VFRFx1NEYxQVx1OEJERFx1RkYwQ1x1OEQ4NVx1OEZDNyAxMCBcdTUyMDZcdTk0OUZcdTc2ODRcdTUzRUFcdThGREJcdTRFMEFcdTRFMEJcdTY1ODdcdTMwMDJcclxuLy8gdmFsaWRVbnRpbCAvIFx1OEJFRFx1NEU0OVx1OEJBMlx1NEUwRFx1OEJBMlx1OTYwNVx1NEUwRFx1NTcyOFx1OEZEOVx1NUM0Mlx1RkYwQ1x1OTBBM1x1NjYyRiBTaWduYWwgXHU3NTFGXHU2MjEwXHU3Njg0XHU0RThCXHVGRjFCXHU4RkQ5XHU1QzQyXHU1M0VBXHU0RkREXHU4QkMxXHU2NTcwXHU2MzZFXHU5NzYyXHU1RTcyXHU1MUMwXHUzMDAyXHJcblxyXG5pbXBvcnQgdHlwZSB7IEFjY2Vzc1N0b3JlIH0gZnJvbSAnLi9hY2Nlc3MuanMnXHJcbmltcG9ydCB0eXBlIHsgRmVlZCwgUmVhZE9wdGlvbnMgfSBmcm9tICcuL2ZlZWQuanMnXHJcbmltcG9ydCB0eXBlIHsgRmVlZFJlY29yZCB9IGZyb20gJy4vdHlwZXMuanMnXHJcblxyXG4vKiogXHUzMDBDXHU2NUIwXHU5QzlDXHUzMDBEXHU5NjA4XHU1MDNDXHVGRjFBXHU1NkRFXHU4ODY1XHU2NzY1XHU3Njg0IGRpcmVjdGVkIFx1OEJCMFx1NUY1NVx1NEUwRVx1NzNCMFx1NTcyOFx1NzY4NFx1OERERFx1NzlCQlx1OEQ4NVx1OEZDNyAxMCBcdTUyMDZcdTk0OUZcdTVDMzFcdTUzRUFcdThGREJcdTRFMEFcdTRFMEJcdTY1ODdcdTMwMDFcdTRFMERcdTYyNTNcdTYyNzBcdTMwMDIgKi9cclxuZXhwb3J0IGNvbnN0IEZSRVNIX0RJUkVDVEVEX01TID0gMTAgKiA2MCAqIDEwMDBcclxuXHJcbi8qKlxyXG4gKiBcdTYzMDlcdTRGMUFcdThCRERcdThCRkJcdTRFMEFcdTRFMEJcdTY1ODdcdUZGMUFcdTZDQTFcdTY3MDlcdThCRkJcdTY3NDNcdTk2NTBcdTc2RjRcdTYzQTVcdThGRDRcdTU2REVcdTdBN0FcdTY1NzBcdTdFQzRcdUZGMDhcdTY0QTRcdTk1MDBcdThCRkJcdTU0MEVcdTRFMEFcdTRFMEJcdTY1ODcvXHU4QkEyXHU5NjA1L1x1NEVGQlx1NTJBMVx1NTE2OFx1OTBFOFx1OERGM1x1OEZDN1x1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gZmVlZCBmZWVkIFx1NUI5RVx1NEY4Qlx1MzAwMlxyXG4gKiBAcGFyYW0gYWNjZXNzIFx1Njc0M1x1OTY1MFx1NzBFRFx1ODg2OFx1MzAwMlxyXG4gKiBAcGFyYW0gY2hhdElkIFx1NEYxQVx1OEJERCBpZFx1MzAwMlxyXG4gKiBAcGFyYW0gb3B0cyBcdTkwMEZcdTRGMjBcdTdFRDkgZmVlZC5yZWFkIFx1NzY4NFx1NjVGNlx1OTVGNFx1N0E5N1x1NTNFM1x1NEUwRVx1Njc2MVx1NjU3MFx1OTY1MFx1NTIzNlx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTYzMDkgYXQgXHU1MzQ3XHU1RThGXHU3Njg0XHU4QkIwXHU1RjU1XHVGRjFCXHU2NUUwXHU2NzQzXHU2NUY2XHU0RTNBXHU3QTdBXHU2NTcwXHU3RUM0XHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gcmVhZENvbnRleHQoZmVlZDogRmVlZCwgYWNjZXNzOiBBY2Nlc3NTdG9yZSwgY2hhdElkOiBzdHJpbmcsIG9wdHM6IFJlYWRPcHRpb25zID0ge30pOiBGZWVkUmVjb3JkW10ge1xyXG4gIGlmICghYWNjZXNzLmNhblJlYWQoY2hhdElkKSkgcmV0dXJuIFtdXHJcbiAgcmV0dXJuIGZlZWQucmVhZChjaGF0SWQsIG9wdHMpXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTUyMjRcdTY1QURcdTRFMDBcdTY3NjEgZGlyZWN0ZWQgXHU4QkIwXHU1RjU1XHU2NjJGXHU1NDI2XHU4REIzXHU1OTFGXHU2NUIwXHU5QzlDXHUzMDAxXHU1M0VGXHU0RUU1XHU2MzZFXHU2QjY0XHU1RjAwXHU2MjE2XHU3RUVEXHU0RjFBXHU4QkREXHUzMDAyXHJcbiAqIGxpdmUgXHU2NTM2XHU1MjMwXHU3Njg0XHU2MDUyXHU0RTNBIHRydWVcdUZGMUJcdTU2REVcdTg4NjVcdTY3NjVcdTc2ODRcdTYzMDlcdTMwMENhdCBcdThERERcdTczQjBcdTU3MjggXHUyMjY0IDEwIFx1NTIwNlx1OTQ5Rlx1MzAwRFx1NTIyNFx1NUI5QVx1RkYwOFx1NjcyQVx1Njc2NVx1NjVGNlx1OTVGNFx1NEU1Rlx1N0I5N1x1NjVCMFx1OUM5Q1x1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gcmVjIGZlZWQgXHU4QkIwXHU1RjU1XHVGRjA4XHU4QzAzXHU3NTI4XHU2NUI5XHU1M0VBXHU1QkY5IGRpcmVjdGVkIFx1OEJCMFx1NUY1NVx1OEMwM1x1NzUyOFx1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gbm93IFx1NUY1M1x1NTI0RFx1NjVGNlx1NTIzQlx1RkYwOG1zXHVGRjA5XHVGRjBDXHU3NTMxXHU4QzAzXHU3NTI4XHU2NUI5XHU2Q0U4XHU1MTY1XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NjVCMFx1OUM5Q1x1OEZENFx1NTZERSB0cnVlXHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gaXNGcmVzaERpcmVjdGVkKHJlYzogRmVlZFJlY29yZCwgbm93OiBudW1iZXIpOiBib29sZWFuIHtcclxuICBpZiAocmVjLnNyYyA9PT0gJ2xpdmUnKSByZXR1cm4gdHJ1ZVxyXG4gIHJldHVybiBub3cgLSByZWMuYXQgPD0gRlJFU0hfRElSRUNURURfTVNcclxufVxyXG4iLCAiLy8gTHVtYSBcdTAwQjcgXHU1QkJGXHU0RTNCXHU1MzRBXHU4RkI5XHVGRjA4RFNIIFx1NjNEMlx1NEVGNlx1NTE2NVx1NTNFM1x1RkYwOVxyXG4vL1xyXG4vLyBcdTUzRUFcdTUwNUFcdTg4QzVcdTkxNERcdUZGMUFcdTVFRkFcdTY1RTVcdTVGRDdcdTU2NjggXHUyMTkyIFx1NUVGQVx1NjNBN1x1NTIzNlx1OTc2MiBcdTIxOTIgXHU2MzAyXHU5NzYyXHU2NzdGXHU4REVGXHU3NTMxIFx1MjE5MiBcdTYzQTVcdTYzRDJcdTRFRjZcdTc1MUZcdTU0N0RcdTU0NjhcdTY3MUZcdTMwMDJcclxuLy8gXHU1MTc3XHU0RjUzXHU1MjA2XHU1QzQyXHVGRjFBXHJcbi8vICAgLSBob3N0L2NvbnRyb2wudHNcdUZGMUFcdTkxNERcdTdGNkVcdTMwMDFTbm93THVtYSBcdThGREJcdTdBMEJcdTRFMEVcdTYzQTVcdTUxNjVcdTMwMDFcdTcyQjZcdTYwMDFcdTVGRUJcdTcxNjdcdUZGMDhcdTRFMERcdThCQTQgSFRUUFx1RkYwOVxyXG4vLyAgIC0gaG9zdC9yb3V0ZXMudHNcdUZGMUEvbHVtYS9hcGkvKiBcdTc2ODQgSFRUUCBcdThCRURcdTRFNDlcdUZGMDhcdTRFMERcdTUwNUFcdTRFMUFcdTUyQTFcdTUyMjRcdTY1QURcdUZGMDlcclxuLy8gICAtIG9uZWJvdC9zbm93bHVtYS9cdUZGMUFTbm93THVtYSBcdTY4QzBcdTZENEJcdTMwMDFcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQTJcdTYyMzdcdTdBRUZcdTMwMDFcdThGREJcdTdBMEJcdTdCQTFcdTc0MDZcclxuLy8gICAtIG9uZWJvdC9nYXRld2F5LnRzXHVGRjFBT25lQm90IFx1NEU4Qlx1NEVGNlx1NjNBNVx1NTE2NVx1RkYwOFx1NkI2M1x1NTQxMSBXUyArIFx1NjVBRFx1N0VCRlx1OTFDRFx1OEZERVx1RkYwOVxyXG4vLyAgIC0gcXEtbXNnLXN0b3JlL1x1RkYxQVx1NjExRlx1NzdFNVx1NUM0Mlx1RkYwOFx1Njc0M1x1OTY1MCAvIGZlZWQgLyBcdTU2REVcdTg4NjUgLyBcdTRFOEJcdTRFRjZcdTUxNjVcdTUzRTNcdUZGMDlcdUZGMENcdTUzRUFcdTRFQ0UgaW5kZXgudHMgXHU1QkZDXHU1MTY1XHJcbi8vIFx1OEZEOFx1NkNBMVx1NTA1QVx1NzY4NFx1RkYxQVx1NEYxQVx1OEJERCAvIFx1OEJBMlx1OTYwNSAvIFx1NEVGQlx1NTJBMSAvIFx1NUJBMVx1NjI3OVx1NTZERVx1OERFRlx1RkYwOFx1ODlDMSBtYXJrZG93bi9cdTUyMDZcdTZCNjVcdTVCOUVcdTczQjBcdTY1QjlcdTY4NDgubWQgXHU3QjJDIDMgXHU2QjY1XHU4RDc3XHVGRjA5XHUzMDAyXHJcbi8vXHJcbi8vIFx1NkNFOFx1NjEwRlx1RkYxQVx1OEZEOVx1NEUyQVx1NjU4N1x1NEVGNlx1NjYyRiBUeXBlU2NyaXB0IFx1NkU5MFx1NzgwMVx1RkYwQ0RTSCBcdTVCOUVcdTk2NDVcdTUyQTBcdThGN0RcdTc2ODRcdTY2MkYgc2NyaXB0cy9idWlsZC1ob3N0Lm1qcyBcdTYyNTNcdTUxRkFcdTY3NjVcdTc2ODQgZGlzdC9ob3N0LmpzXHUzMDAyXHJcbi8vIFx1NjUzOVx1NUI4Q1x1NUZDNVx1OTg3QiBgbnBtIHJ1biBidWlsZDpob3N0YCBcdTVFNzZcdTkxQ0RcdTU0MkYgRFNIXHUzMDAyXHJcblxyXG5pbXBvcnQgeyBjcmVhdGVMb2dnZXIgfSBmcm9tICcuL2NvcmUvbG9nZ2VyLmpzJ1xyXG5pbXBvcnQgeyBjcmVhdGVDb250cm9sIH0gZnJvbSAnLi9ob3N0L2NvbnRyb2wuanMnXHJcbmltcG9ydCB7IHJlZ2lzdGVyUm91dGVzIH0gZnJvbSAnLi9ob3N0L3JvdXRlcy5qcydcclxuaW1wb3J0IHsgY3JlYXRlRXZlbnRDbGllbnQgfSBmcm9tICcuL29uZWJvdC9nYXRld2F5LmpzJ1xyXG5pbXBvcnQgeyBjcmVhdGVGZWVkUnVudGltZSwgZmV0Y2hGcmllbmRIaXN0b3J5LCBmZXRjaEdyb3VwSGlzdG9yeSB9IGZyb20gJy4vcXEtbXNnLXN0b3JlL2luZGV4LmpzJ1xyXG5pbXBvcnQgdHlwZSB7IEhvc3RDb250ZXh0IH0gZnJvbSAnLi90eXBlcy9ob3N0LWNvbnRleHQuanMnXHJcblxyXG4vKiogXHU2M0QyXHU0RUY2XHU1NDBEXHVGRjFBXHU0RTBFIGNvcmRpcy5wYXRjaC55bWwgXHU5MUNDXHU3Njg0IGlkIFx1NEUwMFx1ODFGNFx1RkYwQ1x1NjVFNVx1NUZEN1x1NTQ4Q1x1OTc2Mlx1Njc3Rlx1OTFDQ1x1OTBGRFx1NjMwOVx1OEZEOVx1NEUyQVx1NTQwRFx1NUI1N1x1NjI3RVx1NUI4M1x1MzAwMiAqL1xyXG5leHBvcnQgY29uc3QgbmFtZSA9ICdsdW1hJ1xyXG5cclxuLyoqIFx1OTcwMFx1ODk4MVx1NzY4NFx1NUJCRlx1NEUzQlx1NjcwRFx1NTJBMVx1RkYxQVx1OTc2Mlx1Njc3Rlx1NjNBNVx1NTNFM1x1ODk4MVx1NzUyOCB3ZWJTZXJ2ZXJcdUZGMUJcdTZDQTFcdTY3MDlcdTVCODNcdTVDMzFcdTUzRUFcdThERDFcdTU0MEVcdTUzRjBcdTc2ODQgU25vd0x1bWEgXHU3QkExXHU3NDA2XHUzMDAyICovXHJcbmV4cG9ydCBjb25zdCBpbmplY3QgPSBbJ3dlYlNlcnZlciddXHJcblxyXG4vKiogXHU5NzYyXHU2NzdGXHU2M0E1XHU1M0UzXHU1MjREXHU3RjAwXHVGRjBDXHU3RjUxXHU5ODc1XHU1MzRBXHU4RkI5XHU1MTk5XHU2QjdCXHU1NDBDXHU0RTAwXHU0RTJBXHU1MDNDXHUzMDAyICovXHJcbmNvbnN0IFBSRUZJWCA9ICcvbHVtYS9hcGknXHJcblxyXG4vKipcclxuICogXHU2M0QyXHU0RUY2XHU2MzAyXHU4RjdEXHU1MTY1XHU1M0UzXHVGRjBDXHU3NTMxIERTSCBcdTU3MjhcdTZGQzBcdTZEM0JcdThCRTVcdTYzRDJcdTRFRjZcdTY1RjZcdThDMDNcdTc1MjhcdTMwMDJcclxuICogQHBhcmFtIGN0eCBEU0ggXHU1QkJGXHU0RTNCXHU0RTBBXHU0RTBCXHU2NTg3XHVGRjA4XHU3NTI4XHU1MjMwXHU3Njg0XHU2NzBEXHU1MkExXHU4OUMxIHNyYy90eXBlcy9ob3N0LWNvbnRleHQudHNcdUZGMDlcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBhcHBseShjdHg6IEhvc3RDb250ZXh0KTogdm9pZCB7XHJcbiAgY29uc3QgbG9nZ2VyID0gY3JlYXRlTG9nZ2VyKHsgZHNoOiBjdHggfSlcclxuICBjb25zdCBsb2cgPSBsb2dnZXIuY2hpbGQoJ2NvcmUnKVxyXG4gIGNvbnN0IGNvbnRyb2wgPSBjcmVhdGVDb250cm9sKGxvZ2dlcilcclxuICAvLyBcdTY3NDNcdTk2NTAgLyBcdTVCNThcdTUwQTggLyBcdTU2REVcdTg4NjVcdTc2ODRcdThGRDBcdTg4NENcdTY1RjZcdUZGMUJcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTUzRDZcdTVGNTNcdTUyNERcdTkxNERcdTdGNkVcdTVGRUJcdTcxNjdcdUZGMDhcdTY1MzlcdTUzRjdcdTU0MEVcdTk3NjBcdTkxQ0RcdTU0MkZcdThEREZcdTk2OEZcdUZGMDlcdUZGMENcclxuICAvLyBcdTRFM0JcdTRFQkFcdTUzRjdcdTZCQ0ZcdTZCMjFcdTczQjBcdTUzRDZcdUZGMDhcdTY3NDNcdTk2NTBcdTc3RURcdThERUZcdTRFMEVcdTYyOTVcdTkwMTJcdTUyMjRcdTVCOUFcdTdBQ0JcdTUzNzNcdThEREZcdTk2OEZcdUZGMDlcdTMwMDJcclxuICBjb25zdCBzZXR0aW5ncyA9IGNvbnRyb2wuY29uZmlnKCkuY29uZmlnXHJcbiAgY29uc3QgcnVudGltZSA9IGNyZWF0ZUZlZWRSdW50aW1lKHtcclxuICAgIC8vIFx1NEUzQlx1NEVCQVx1NTNGN1x1NkJDRlx1NkIyMVx1NzNCMFx1NTNENlx1RkYxQVx1OTc2Mlx1Njc3Rlx1NjUzOVx1NTNGN1x1NTQwRVx1Njc0M1x1OTY1MFx1NzdFRFx1OERFRlx1NEUwRVx1NTZERVx1ODg2NVx1N0FDQlx1NTM3M1x1OERERlx1OTY4Rlx1RkYwOFx1NEUwRSBQb2xpY3kgXHU3MEVEXHU3NTFGXHU2NTQ4XHU1M0UzXHU1Rjg0XHU0RTAwXHU4MUY0XHVGRjA5XHJcbiAgICBvd25lclVpbjogKCkgPT4gY29udHJvbC5jb25maWcoKS5jb25maWcudXNlclFRLFxyXG4gICAgc2VsZlVpbjogc2V0dGluZ3MuYm90UVEsXHJcbiAgICBsb2c6IGxvZ2dlci5jaGlsZCgnc3RvcmUnKSxcclxuICAgIC8vIFx1NTZERVx1ODg2NVx1OTc2MFx1NUI4M1x1NjJDOVx1N0Y1MVx1NTE3M1x1NTM4Nlx1NTNGMlx1RkYxQlx1NTczMFx1NTc0MFx1NkJDRlx1NkIyMVx1NzNCMFx1OEJGQlx1RkYwQ1x1OTc2Mlx1Njc3Rlx1NjUzOVx1NEU4Nlx1OTE0RFx1N0Y2RVx1NEUwQlx1NEUwMFx1OEY2RVx1ODFFQVx1NTJBOFx1NzUxRlx1NjU0OFxyXG4gICAgZmV0Y2g6IGFzeW5jIChjaGF0SWQsIHBhZ2UpID0+IHtcclxuICAgICAgY29uc3QgZW5kcG9pbnQgPSBjb250cm9sLmVuZHBvaW50KClcclxuICAgICAgaWYgKGNoYXRJZC5zdGFydHNXaXRoKCdncm91cDonKSkge1xyXG4gICAgICAgIHJldHVybiBmZXRjaEdyb3VwSGlzdG9yeShlbmRwb2ludCwgY2hhdElkLnNsaWNlKCdncm91cDonLmxlbmd0aCksIHsgc2VxOiBwYWdlLnNlcSwgY291bnQ6IHBhZ2UuY291bnQgfSlcclxuICAgICAgfVxyXG4gICAgICBpZiAoY2hhdElkLnN0YXJ0c1dpdGgoJ3ByaXZhdGU6JykpIHtcclxuICAgICAgICByZXR1cm4gZmV0Y2hGcmllbmRIaXN0b3J5KGVuZHBvaW50LCBjaGF0SWQuc2xpY2UoJ3ByaXZhdGU6Jy5sZW5ndGgpLCB7XHJcbiAgICAgICAgICBzZXE6IHBhZ2Uuc2VxLFxyXG4gICAgICAgICAgY291bnQ6IHBhZ2UuY291bnQsXHJcbiAgICAgICAgfSlcclxuICAgICAgfVxyXG4gICAgICB0aHJvdyBuZXcgRXJyb3IoYFx1NEYxQVx1OEJERCBpZCBcdTRFMERcdTU0MDhcdTZDRDVcdUZGMUEke2NoYXRJZH1gKVxyXG4gICAgfSxcclxuICB9KVxyXG5cclxuICBjb25zdCB3ZWJTZXJ2ZXIgPSBjdHgud2ViU2VydmVyXHJcbiAgaWYgKCF3ZWJTZXJ2ZXIpIHtcclxuICAgIGxvZy53YXJuKCdcdTVCQkZcdTRFM0JcdTZDQTFcdTY3MDkgd2ViU2VydmVyIFx1NjcwRFx1NTJBMVx1RkYwQ1x1OTc2Mlx1Njc3Rlx1NjNBNVx1NTNFM1x1NEUwRFx1NkNFOFx1NTE4Q1x1RkYwOFx1NTQwRVx1NTNGMFx1NzY4NCBTbm93THVtYSBcdTdCQTFcdTc0MDZcdTcxNjdcdTVFMzhcdUZGMDknKVxyXG4gIH0gZWxzZSB7XHJcbiAgICByZWdpc3RlclJvdXRlcyh7XHJcbiAgICAgIHdlYlNlcnZlcixcclxuICAgICAgZWZmZWN0OiAoaW5zdGFsbCwgbGFiZWwpID0+IGN0eC5lZmZlY3QoaW5zdGFsbCwgbGFiZWwpLFxyXG4gICAgICBwcmVmaXg6IFBSRUZJWCxcclxuICAgICAgY29udHJvbCxcclxuICAgICAgcnVudGltZSxcclxuICAgIH0pXHJcbiAgfVxyXG5cclxuICAvLyBPbmVCb3QgXHU0RThCXHU0RUY2XHU2M0E1XHU1MTY1XHVGRjA4XHU1MjA2XHU2QjY1XHU1QjlFXHU3M0IwXHU2NUI5XHU2ODQ4XHU3QjJDIDAgXHU2QjY1XHVGRjA5XHVGRjFBXHU4RkRFIFNub3dMdW1hIFx1NzY4NFx1NkI2M1x1NTQxMSBXUyBcdTY1MzZcdTUxNjhcdTkxQ0ZcdTRFOEJcdTRFRjZcdTMwMDJcclxuICAvLyBcdTU3MzBcdTU3NDBcdTZCQ0ZcdTZCMjFcdTVDMURcdThCRDVcdTkwRkRcdTczQjBcdThCRkJcdUZGMENcdTk3NjJcdTY3N0ZcdTY1MzlcdTRFODYgU25vd0x1bWEgXHU3NkVFXHU1RjU1IC8gXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU0RTBCXHU0RTAwXHU4RjZFXHU4MUVBXHU1MkE4XHU3NTFGXHU2NTQ4XHUzMDAyXHJcbiAgY29uc3QgbGl2ZSA9IGNyZWF0ZUV2ZW50Q2xpZW50KHtcclxuICAgIGVuZHBvaW50OiAoKSA9PiBjb250cm9sLmVuZHBvaW50KCksXHJcbiAgICBleHBlY3RVaW46IHNldHRpbmdzLmJvdFFRLFxyXG4gICAgb25FdmVudDogKGV2KSA9PiB7XHJcbiAgICAgIC8vIGxvZy5kZWJ1ZyhgcmF3IGV2ZW50OiAke2V2LnBvc3RfdHlwZX0gJHtKU09OLnN0cmluZ2lmeShldikuc2xpY2UoMCwgMzAwKX1gKVxyXG4gICAgICBydW50aW1lLmluZ3Jlc3Mub25FdmVudChldilcclxuICAgIH0sXHJcbiAgICAvLyBcdThGREVcdTYzQTVcdTVDMzFcdTdFRUEgKyBcdTc2N0JcdTVGNTVcdTUzRjdcdTY4MzhcdTVCRjlcdTkwMUFcdThGQzdcdUZGMDhzZWxmX2lkIFx1NEUwRFx1N0IyNlx1NzY4NFx1NEYxQVx1ODhBQlx1NEUyMlx1NUYwM1x1NUU3Nlx1NjVBRFx1NUYwMFx1RkYwOVx1MjE5MiBcdTYzOTJcdTRFMDBcdTZCMjEgcmVzdGFydCBcdTU2REVcdTg4NjVcdUZGMUJcclxuICAgIC8vIFx1NEUwQVx1OTc2MiBTbm93THVtYSBcdTU0MkZcdTUyQThcdTU0MEVcdTkwQTNcdTY3NjFcdTRFQ0RcdTcxMzZcdTRGRERcdTc1NTlcdUZGMUFcdTZDQTFcdTkxNEQgV1MgXHU1NzMwXHU1NzQwXHU2NUY2XHU5NzYwXHU1QjgzXHU1MTVDXHU1RTk1XHJcbiAgICBvblJlYWR5OiAoKSA9PiBydW50aW1lLnN0YXJ0KCksXHJcbiAgICBvblJlY29ubmVjdDogKHsgZnJvbSwgdG8gfSkgPT4gcnVudGltZS5ub3RlRGlzY29ubmVjdChmcm9tLCB0byksXHJcbiAgICBsb2c6IGxvZ2dlci5jaGlsZCgnZ2F0ZXdheScpLFxyXG4gIH0pXHJcblxyXG4gIGN0eC5lZmZlY3QoXHJcbiAgICAoKSA9PiAoKSA9PiB7XHJcbiAgICAgIC8vIFx1NTM3OFx1OEY3RFx1NTM3MyBmbHVzaFx1RkYwQ1x1NEUwRFx1NjMwMiBwcm9jZXNzLm9uKCdleGl0JylcclxuICAgICAgdm9pZCBydW50aW1lLmNsb3NlKClcclxuICAgIH0sXHJcbiAgICAnbHVtYTogXHU2MTFGXHU3N0U1XHU1QzQyXHU1QjU4XHU1MEE4JyxcclxuICApXHJcblxyXG4gIGN0eC5lZmZlY3QoKCkgPT4ge1xyXG4gICAgLy8gXHU1MkZFXHU0RTg2XHUzMDBDXHU4MUVBXHU1MkE4XHU1NDJGXHU1MkE4XHUzMDBEXHU1QzMxXHU2MjhBIFNub3dMdW1hIFx1NjJDOVx1OEQ3N1x1Njc2NVx1RkYxQlx1OEQ3N1x1Njc2NVx1NEU0Qlx1NTQwRVx1NTE4RFx1ODg2NVx1NEUwMFx1NkIyMVx1NTM4Nlx1NTNGMlx1RkYxQVxyXG4gICAgLy8gRFNIIFx1NTE3M1x1OTVFRFx1NjcxRlx1OTVGNFx1NzY4NFx1NkQ4OFx1NjA2Rlx1OEZEOFx1NTcyOFx1N0Y1MVx1NTE3M1x1OTFDQ1x1RkYwQ1x1NTkyQVx1NjVFOVx1NjJDOVx1NEYxQVx1OEZERVx1NEUwRFx1NEUwQVx1MzAwMlxyXG4gICAgLy8gXHU1M0VBXHU1MTVDXHU1RTk1XHUzMDBDXHU2Q0ExXHU5MTREIFdTIFx1NTczMFx1NTc0MFx1MzAwRFx1NzY4NFx1NTczQVx1NjY2Rlx1RkYwOFx1OTBBM1x1NjVGNiBvblJlYWR5IFx1NkMzOFx1OEZEQ1x1NEUwRFx1NEYxQVx1Njc2NVx1RkYwOVx1RkYxQlx1OTE0RFx1NEU4NiBXUyBcdTVDMzFcdTdCNDlcclxuICAgIC8vIFx1MzAwQ1x1OEZERVx1NjNBNVx1NUMzMVx1N0VFQVx1NEUxNFx1NzY3Qlx1NUY1NVx1NTNGN1x1NjgzOFx1NUJGOVx1OTAxQVx1OEZDN1x1MzAwRFx1NzY4NCBvblJlYWR5XHUyMDE0XHUyMDE0XHU4RkRFXHU3Njg0XHU0RTBEXHU2NjJGXHU1MkE5XHU2MjRCXHU4MUVBXHU1REYxXHU3Njg0XHU1M0Y3XHU2NUY2XHU3RUREXHU0RTBEXHU2MkM5XHU1Mzg2XHU1M0YyXHVGRjA4XHU4ODRDXHU0RTNBXHU4ODY4IFMtMDFcdUZGMDlcclxuICAgIHZvaWQgY29udHJvbC5zdGFydCgpLnRoZW4oKCkgPT4ge1xyXG4gICAgICBpZiAoY29udHJvbC5lbmRwb2ludCgpLndzVXJsID09PSAnJykgcnVudGltZS5zdGFydCgpXHJcbiAgICB9KVxyXG4gICAgcmV0dXJuICgpID0+IHtcclxuICAgICAgY29udHJvbC5zdG9wKClcclxuICAgIH1cclxuICB9LCAnbHVtYTogU25vd0x1bWEgXHU3QkExXHU3NDA2JylcclxuXHJcbiAgY3R4LmVmZmVjdCgoKSA9PiB7XHJcbiAgICAvLyBcdTRFOEJcdTRFRjZcdTVCQTJcdTYyMzdcdTdBRUZcdUZGMUFcdThGREVcdTYzQTVcdTVGQUFcdTczQUZcdTgxRUFcdTVFMjZcdTkxQ0RcdThCRDVcdTRFMEVcdTkwMDBcdTkwN0ZcdUZGMENTbm93THVtYSBcdTZDQTFcdThENzdcdTY3NjVcdTVDMzFcdTUxNDhcdTdBN0FcdThGNkNcdTkxQ0RcdTYzQTJcclxuICAgIGxpdmUuc3RhcnQoKVxyXG4gICAgcmV0dXJuICgpID0+IHtcclxuICAgICAgdm9pZCBsaXZlLnN0b3AoKVxyXG4gICAgfVxyXG4gIH0sICdsdW1hOiBPbmVCb3QgXHU0RThCXHU0RUY2XHU2M0E1XHU1MTY1JylcclxufVxyXG4iXSwKICAibWFwcGluZ3MiOiAiO0FBS0EsU0FBUyxnQkFBZ0IsYUFBYSxRQUFRLFVBQVUsa0JBQWtCO0FBQzFFLFNBQVMsUUFBQUEsYUFBWTs7O0FDRHJCLFNBQVMsWUFBWSxXQUFXLGNBQWMsWUFBWSxxQkFBcUI7QUFDL0UsU0FBUyxlQUFlO0FBQ3hCLFNBQVMsU0FBUyxZQUFZO0FBUXZCLFNBQVMsVUFBa0I7QUFDaEMsU0FBTyxRQUFRLElBQUksWUFBWSxLQUFLLFFBQVEsR0FBRyxNQUFNO0FBQ3ZEO0FBT08sU0FBUyxXQUFXLE9BQXlCO0FBQ2xELFFBQU0sT0FBTyxRQUFRLElBQUksaUJBQWlCLEtBQUssUUFBUSxHQUFHLGdCQUFnQixNQUFNO0FBQ2hGLFNBQU8sS0FBSyxNQUFNLEdBQUcsS0FBSztBQUM1QjtBQU1PLFNBQVMsYUFBcUI7QUFDbkMsU0FBTyxRQUFRLGFBQWE7QUFDOUI7QUFPTyxTQUFTLFVBQVUsTUFBc0I7QUFDOUMsWUFBVSxNQUFNLEVBQUUsV0FBVyxLQUFLLENBQUM7QUFDbkMsU0FBTztBQUNUO0FBUU8sU0FBUyxTQUFZLE1BQWMsVUFBZ0I7QUFDeEQsTUFBSTtBQUNGLFFBQUksT0FBTyxhQUFhLE1BQU0sTUFBTTtBQUNwQyxRQUFJLEtBQUssV0FBVyxDQUFDLE1BQU0sTUFBUSxRQUFPLEtBQUssTUFBTSxDQUFDO0FBQ3RELFdBQU8sS0FBSyxNQUFNLElBQUk7QUFBQSxFQUN4QixRQUFRO0FBQ04sV0FBTztBQUFBLEVBQ1Q7QUFDRjtBQVFPLFNBQVMsVUFBVSxNQUFjLE9BQXNCO0FBQzVELFlBQVUsUUFBUSxJQUFJLENBQUM7QUFDdkIsUUFBTSxNQUFNLEdBQUcsSUFBSSxRQUFRLFFBQVEsR0FBRztBQUN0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LFFBQVEsTUFBTTtBQUFBLElBQ3JCO0FBQUEsSUFDQTtBQUFBLEVBQ0Y7QUFFQSxNQUFJLE9BQU8sTUFBTTtBQUtmLFNBQUssUUFBUSxNQUFNLEVBQUUsS0FBSyxNQUFNO0FBQzlCLFVBQUksUUFBUSxTQUFTLEVBQUUsVUFBVSxHQUFJLFNBQVEsTUFBTTtBQUFBLElBQ3JELENBQUM7QUFDRCxXQUFPLE1BQU07QUFDWCxjQUFRLEtBQUs7QUFBQSxJQUNmO0FBQUEsRUFDRixHQUFHLDZCQUFtQjtBQUV0QixNQUFJLE9BQU8sTUFBTTtBQUVmLFNBQUssTUFBTTtBQUNYLFdBQU8sTUFBTTtBQUNYLFdBQUssS0FBSyxLQUFLO0FBQUEsSUFDakI7QUFBQSxFQUNGLEdBQUcsdUNBQW1CO0FBQ3hCOyIsCiAgIm5hbWVzIjogWyJqb2luIiwgIm5hbWUiLCAiam9pbiIsICJzcGF3biIsICJybVN5bmMiLCAiZXhpc3RzU3luYyIsICJyZWFkRmlsZVN5bmMiLCAiam9pbiIsICJyZWFkRmlsZVN5bmMiLCAiam9pbiIsICJleGlzdHNTeW5jIiwgImhvc3RPZiIsICJleGlzdHNTeW5jIiwgInVubGlua1N5bmMiLCAiam9pbiIsICJqb2luIiwgImV4aXN0c1N5bmMiLCAidW5saW5rU3luYyIsICJzcGF3biIsICJybVN5bmMiLCAibmFtZSIsICJleGlzdHNTeW5jIiwgImpvaW4iLCAiam9pbiIsICJleGlzdHNTeW5jIiwgImFwcGVuZEZpbGVTeW5jIiwgIm1rZGlyU3luYyIsICJyZWFkRmlsZVN5bmMiLCAiam9pbiIsICJqb2luIiwgIm1rZGlyU3luYyIsICJhcHBlbmRGaWxlU3luYyIsICJyZWFkRmlsZVN5bmMiLCAic2xlZXAiLCAiZXhpc3RzU3luYyIsICJqb2luIiwgIm51bWJlck9yTnVsbCIsICJqb2luIiwgImV4aXN0c1N5bmMiLCAibWtkaXJTeW5jIiwgInJlYWRGaWxlU3luYyIsICJyZWFkZGlyU3luYyIsICJyZW5hbWVTeW5jIiwgInN0YXRTeW5jIiwgInVubGlua1N5bmMiLCAid3JpdGVGaWxlU3luYyIsICJqb2luIiwgIm5hbWUiXQp9Cg==
