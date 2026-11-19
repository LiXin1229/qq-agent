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
//# sourceMappingURL=data:application/json;base64,ewogICJ2ZXJzaW9uIjogMywKICAic291cmNlcyI6IFsic3JjL2NvcmUvbG9nZ2VyLnRzIiwgInNyYy9jb3JlL3N0b3JlLnRzIiwgInNyYy9jb3JlL3JlZGFjdC50cyIsICJzcmMvaG9zdC9jb250cm9sLnRzIiwgInNyYy9jb3JlL2NvbmZpZy50cyIsICJzcmMvb25lYm90L2FjdGlvbi50cyIsICJzcmMvb25lYm90L3Nub3dsdW1hL2RldGVjdC50cyIsICJzcmMvb25lYm90L3Nub3dsdW1hL21hbmFnZXIudHMiLCAic3JjL29uZWJvdC9zbm93bHVtYS93ZWJ1aS50cyIsICJzcmMvaG9zdC9yb3V0ZXMudHMiLCAic3JjL29uZWJvdC9nYXRld2F5LnRzIiwgInNyYy9xcS1tc2ctc3RvcmUvYWNjZXNzLnRzIiwgInNyYy9xcS1tc2ctc3RvcmUvYXVkaXQudHMiLCAic3JjL3FxLW1zZy1zdG9yZS9oaXN0b3J5LnRzIiwgInNyYy9xcS1tc2ctc3RvcmUvYmFja2ZpbGwudHMiLCAic3JjL3FxLW1zZy1zdG9yZS9jdXJzb3JzLnRzIiwgInNyYy9xcS1tc2ctc3RvcmUvZmVlZC50cyIsICJzcmMvcXEtbXNnLXN0b3JlL2luZ3Jlc3MudHMiLCAic3JjL3FxLW1zZy1zdG9yZS9ydW50aW1lLnRzIiwgInNyYy9xcS1tc2ctc3RvcmUvY29udGV4dC50cyIsICJzcmMvaG9zdC50cyJdLAogICJzb3VyY2VzQ29udGVudCI6IFsiLy8gTHVtYSBcdTAwQjcgXHU2NUU1XHU1RkQ3XHVGRjFBXHU2MzA5XHU1OTI5XHU1MTk5XHU2NTg3XHU0RUY2ICsgXHU1MTg1XHU1QjU4XHU3M0FGXHU1RjYyXHU3RjEzXHU1MUIyXHU3RUQ5XHU5NzYyXHU2NzdGXHU3NzBCXHUzMDAyXHU2MjQwXHU2NzA5XHU2NTg3XHU2NzJDXHU1MTQ4XHU4MTMxXHU2NTRGXHUzMDAyXHJcbi8vXHJcbi8vIFx1NEUzQVx1NEVDMFx1NEU0OFx1NEUwRFx1NzZGNFx1NjNBNSBjb25zb2xlLmxvZ1x1RkYxQVx1NUJCRlx1NEUzQlx1OEREMVx1NTcyOCBEU0ggXHU3Njg0IE5vZGUgXHU4RkRCXHU3QTBCXHU5MUNDXHVGRjBDXHU5NzYyXHU2NzdGXHU4OTgxXHU4MEZEXHU3NzBCXHU1MjMwXHUzMDBDXHU1MjFBXHU2MjREXHU1M0QxXHU3NTFGXHU0RTg2XHU0RUMwXHU0RTQ4XHUzMDBEXHVGRjBDXHJcbi8vIFx1NjI0MFx1NEVFNVx1NUZDNVx1OTg3Qlx1NzU1OVx1NEUwMFx1NEVGRFx1NTcyOFx1NTE4NVx1NUI1OFx1OTFDQ1x1RkYwQ1x1NzUzMSAvbHVtYS9hcGkvbG9ncyBcdThCRkJcdTUxRkFcdTY3NjVcdTMwMDJcclxuXHJcbmltcG9ydCB7IGFwcGVuZEZpbGVTeW5jLCByZWFkZGlyU3luYywgcm1TeW5jLCBzdGF0U3luYywgdW5saW5rU3luYyB9IGZyb20gJ25vZGU6ZnMnXHJcbmltcG9ydCB7IGpvaW4gfSBmcm9tICdub2RlOnBhdGgnXHJcblxyXG5pbXBvcnQgeyBkYXRhRGlyLCBlbnN1cmVEaXIgfSBmcm9tICcuL3N0b3JlLmpzJ1xyXG5pbXBvcnQgeyByZWRhY3QgfSBmcm9tICcuL3JlZGFjdC5qcydcclxuXHJcbi8qKiBcdTY1RTVcdTVGRDdcdTdFQTdcdTUyMkJcdUZGMDhcdTY1NzBcdTUwM0NcdThEOEFcdTU5MjdcdThEOEFcdTRFMjVcdTkxQ0RcdUZGMENcdTk3NjJcdTY3N0ZcdTYzMDlcdTdFQTdcdTUyMkJcdThGQzdcdTZFRTRcdTY1RjZcdTc1MjhcdUZGMDlcdTMwMDIgKi9cclxuZXhwb3J0IHR5cGUgTG9nTGV2ZWwgPSAnZGVidWcnIHwgJ2luZm8nIHwgJ3dhcm4nIHwgJ2Vycm9yJ1xyXG5cclxuLyoqIFx1NEUwMFx1Njc2MVx1NjVFNVx1NUZEN1x1RkYxQVx1OTc2Mlx1Njc3Rlx1NTM5Rlx1NjgzN1x1NUM1NVx1NzkzQVx1RkYwQ1x1NEUwRFx1NTE4RFx1ODlFM1x1Njc5MFx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIExvZ0VudHJ5IHtcclxuICAvKiogXHU2QkVCXHU3OUQyXHU2NUY2XHU5NUY0XHU2MjMzXHUzMDAyICovXHJcbiAgdDogbnVtYmVyXHJcbiAgLyoqIFx1NURGMlx1NjgzQ1x1NUYwRlx1NTMxNlx1NzY4NCBISDptbTpzc1x1MzAwMiAqL1xyXG4gIHRpbWU6IHN0cmluZ1xyXG4gIGxldmVsOiBMb2dMZXZlbFxyXG4gIC8qKiBcdTY3NjVcdTZFOTBcdTY4MDdcdTdCN0VcdUZGMUFjb3JlIC8gb25lYm90IC8gc25vd2x1bWFcdTMwMDIgKi9cclxuICBhcmVhOiBzdHJpbmdcclxuICAvKiogXHU1REYyXHU4MTMxXHU2NTRGXHU3Njg0XHU2QjYzXHU2NTg3XHUzMDAyICovXHJcbiAgdGV4dDogc3RyaW5nXHJcbn1cclxuXHJcbi8qKiBcdTk3NjJcdTU0MTFcdTY3RDBcdTRFMkFcdTUzM0FcdTU3REZcdTc2ODRcdTY1RTVcdTVGRDdcdTUxRkFcdTUzRTNcdUZGMDhsb2dnZXIuY2hpbGQoLi4uKSBcdTc2ODRcdThGRDRcdTU2REVcdTUwM0NcdUZGMDlcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBMb2dTaW5rIHtcclxuICBkZWJ1ZyguLi5hcmdzOiB1bmtub3duW10pOiB2b2lkXHJcbiAgaW5mbyguLi5hcmdzOiB1bmtub3duW10pOiB2b2lkXHJcbiAgd2FybiguLi5hcmdzOiB1bmtub3duW10pOiB2b2lkXHJcbiAgZXJyb3IoLi4uYXJnczogdW5rbm93bltdKTogdm9pZFxyXG59XHJcblxyXG4vKiogXHU2NUU1XHU1RkQ3XHU1NjY4XHVGRjFBXHU4RDFGXHU4RDIzXHU1MTk5XHU2NTg3XHU0RUY2XHUzMDAxXHU3NTU5XHU3RjEzXHU1MUIyXHUzMDAxXHU4RjZDXHU1M0QxXHU3RUQ5IERTSCBcdTgxRUFcdTVERjFcdTc2ODQgbG9nZ2VyXHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgTG9nZ2VyIHtcclxuICAvKiogXHU1M0Q2XHU0RTAwXHU0RTJBXHU1RTI2XHU1MzNBXHU1N0RGXHU2ODA3XHU3QjdFXHU3Njg0XHU2NUU1XHU1RkQ3XHU1MUZBXHU1M0UzXHUzMDAyICovXHJcbiAgY2hpbGQoYXJlYTogc3RyaW5nKTogTG9nU2lua1xyXG4gIC8qKiBcdTUzRDZcdTY3MDBcdThGRDFcdTc2ODRcdTgyRTVcdTVFNzJcdTY3NjFcdUZGMDhcdTY1QjBcdTc2ODRcdTU3MjhcdTU0MEVcdUZGMDlcdTMwMDIgKi9cclxuICByZWNlbnQobGltaXQ/OiBudW1iZXIpOiBMb2dFbnRyeVtdXHJcbiAgLyoqIFx1NkUwNVx1N0E3QVx1NTE4NVx1NUI1OFx1N0YxM1x1NTFCMlx1NTQ4Q1x1NjVFNVx1NUZEN1x1NjU4N1x1NEVGNlx1RkYwOFx1OEMwM1x1OEJENVx1NzUyOFx1MzAwQ1x1NkUwNVx1N0E3QVx1NjNEMlx1NEVGNlx1NjU3MFx1NjM2RVx1MzAwRFx1RkYwOVx1MzAwMiAqL1xyXG4gIGNsZWFyKCk6IHZvaWRcclxufVxyXG5cclxuLyoqIERTSCBcdTVCQkZcdTRFM0IgbG9nZ2VyIFx1NzY4NFx1NjcwMFx1NUMwRlx1NUY2Mlx1NjAwMVx1RkYwOFx1NkNBMVx1NjcwOVx1NEU1Rlx1NEUwRFx1NUY3MVx1NTRDRFx1NjNEMlx1NEVGNlx1NjVFNVx1NUZEN1x1RkYwOVx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIERzaExvZ2dlckhvc3Qge1xyXG4gIGxvZ2dlcj86IHtcclxuICAgIGluZm8/KG1lc3NhZ2U6IHN0cmluZyk6IHZvaWRcclxuICAgIHdhcm4/KG1lc3NhZ2U6IHN0cmluZyk6IHZvaWRcclxuICAgIGVycm9yPyhtZXNzYWdlOiBzdHJpbmcpOiB2b2lkXHJcbiAgfVxyXG59XHJcblxyXG4vKiogXHU1MTg1XHU1QjU4XHU5MUNDXHU0RkREXHU3NTU5XHU1OTFBXHU1QzExXHU2NzYxXHU3RUQ5XHU5NzYyXHU2NzdGXHUzMDAyICovXHJcbmNvbnN0IFJJTkdfU0laRSA9IDUwMFxyXG5jb25zdCBMRVZFTFM6IHJlYWRvbmx5IExvZ0xldmVsW10gPSBbJ2RlYnVnJywgJ2luZm8nLCAnd2FybicsICdlcnJvciddXHJcblxyXG4vKipcclxuICogXHU2MjhBXHU0RUZCXHU2MTBGXHU1M0MyXHU2NTcwXHU2MkZDXHU2MjEwXHU0RTAwXHU4ODRDXHU2NTg3XHU2NzJDXHVGRjFBRXJyb3IgXHU1M0Q2IG1lc3NhZ2VcdUZGMENcdTVCRjlcdThDNjFcdThENzAgSlNPTlx1MzAwMlxyXG4gKiBAcGFyYW0gdmFsdWUgXHU1MzU1XHU0RTJBXHU1M0MyXHU2NTcwXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NTNFRlx1NzZGNFx1NjNBNVx1NTE5OVx1OEZEQlx1NjVFNVx1NUZEN1x1NzY4NFx1NUI1N1x1N0IyNlx1NEUzMlx1MzAwMlxyXG4gKi9cclxuZnVuY3Rpb24gZm9ybWF0KHZhbHVlOiB1bmtub3duKTogc3RyaW5nIHtcclxuICBpZiAodmFsdWUgaW5zdGFuY2VvZiBFcnJvcikgcmV0dXJuIHZhbHVlLm1lc3NhZ2VcclxuICBpZiAodHlwZW9mIHZhbHVlID09PSAnc3RyaW5nJykgcmV0dXJuIHZhbHVlXHJcbiAgdHJ5IHtcclxuICAgIHJldHVybiBKU09OLnN0cmluZ2lmeSh2YWx1ZSlcclxuICB9IGNhdGNoIHtcclxuICAgIHJldHVybiBTdHJpbmcodmFsdWUpXHJcbiAgfVxyXG59XHJcblxyXG4vKipcclxuICogXHU1MjFCXHU1RUZBXHU2NUU1XHU1RkQ3XHU1NjY4XHUzMDAyXHJcbiAqIEBwYXJhbSBvcHRpb25zLmRzaCBEU0ggXHU1QkJGXHU0RTNCXHU0RTBBXHU0RTBCXHU2NTg3XHVGRjA4XHU2NzA5IGxvZ2dlciBcdTVDMzFcdTU0MENcdTZCNjVcdThGNkNcdTRFMDBcdTRFRkRcdThGQzdcdTUzQkJcdUZGMENcdTY1QjlcdTRGQkZcdTU3MjggRFNIIFx1N0VDOFx1N0FFRlx1OTFDQ1x1NzcwQlx1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gb3B0aW9ucy5yZXRhaW5EYXlzIFx1NjVFNVx1NUZEN1x1NjU4N1x1NEVGNlx1NEZERFx1NzU1OVx1NTkyOVx1NjU3MFx1RkYwQ1x1OEQ4NVx1NjcxRlx1NTcyOFx1NEUwQlx1NkIyMVx1NTE5OVx1NjVFNVx1NUZEN1x1NjVGNlx1NkUwNVx1NzQwNlx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTY1RTVcdTVGRDdcdTU2NjhcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBjcmVhdGVMb2dnZXIob3B0aW9uczogeyBkc2g/OiBEc2hMb2dnZXJIb3N0OyByZXRhaW5EYXlzPzogbnVtYmVyIH0gPSB7fSk6IExvZ2dlciB7XHJcbiAgY29uc3QgcmV0YWluRGF5cyA9IG9wdGlvbnMucmV0YWluRGF5cyA/PyAxNFxyXG4gIGNvbnN0IHJpbmc6IExvZ0VudHJ5W10gPSBbXVxyXG4gIGxldCBsYXN0Q2xlYW51cCA9IDBcclxuXHJcbiAgLyoqXHJcbiAgICogXHU1MjIwXHU2Mzg5XHU4RDg1XHU4RkM3XHU0RkREXHU3NTU5XHU1OTI5XHU2NTcwXHU3Njg0XHU2NUU1XHU1RkQ3XHU2NTg3XHU0RUY2XHVGRjA4XHU2NzAwXHU1OTFBIDYgXHU1QzBGXHU2NUY2XHU1MDVBXHU0RTAwXHU2QjIxXHVGRjA5XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gY2xlYW51cCgpOiB2b2lkIHtcclxuICAgIGNvbnN0IG5vdyA9IERhdGUubm93KClcclxuICAgIGlmIChub3cgLSBsYXN0Q2xlYW51cCA8IDYgKiAzNjAwXzAwMCkgcmV0dXJuXHJcbiAgICBsYXN0Q2xlYW51cCA9IG5vd1xyXG4gICAgY29uc3QgZGlyID0gZW5zdXJlRGlyKGRhdGFEaXIoJ2xvZ3MnKSlcclxuICAgIHRyeSB7XHJcbiAgICAgIGZvciAoY29uc3QgbmFtZSBvZiByZWFkZGlyU3luYyhkaXIpKSB7XHJcbiAgICAgICAgY29uc3QgcGF0aCA9IGpvaW4oZGlyLCBuYW1lKVxyXG4gICAgICAgIGlmIChub3cgLSBzdGF0U3luYyhwYXRoKS5tdGltZU1zID4gcmV0YWluRGF5cyAqIDg2NDAwXzAwMCkgdW5saW5rU3luYyhwYXRoKVxyXG4gICAgICB9XHJcbiAgICB9IGNhdGNoIHtcclxuICAgICAgLy8gXHU2RTA1XHU3NDA2XHU1OTMxXHU4RDI1XHU0RTBEXHU1RjcxXHU1NENEXHU1MTk5XHU2NUU1XHU1RkQ3XHJcbiAgICB9XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTUxOTlcdTRFMDBcdTY3NjFcdTY1RTVcdTVGRDdcdUZGMUFcdTgxMzFcdTY1NEYgXHUyMTkyIFx1OEZEQlx1NzNBRlx1NUY2Mlx1N0YxM1x1NTFCMiBcdTIxOTIgXHU4RkZEXHU1MkEwXHU2NTg3XHU0RUY2IFx1MjE5MiBcdThGNkNcdTdFRDkgRFNIXHUzMDAyXHJcbiAgICogQHBhcmFtIGxldmVsIFx1N0VBN1x1NTIyQlx1MzAwMlxyXG4gICAqIEBwYXJhbSBhcmVhIFx1NTMzQVx1NTdERlx1NjgwN1x1N0I3RVx1MzAwMlxyXG4gICAqIEBwYXJhbSBtZXNzYWdlIFx1NjcyQVx1ODEzMVx1NjU0Rlx1NzY4NFx1NkI2M1x1NjU4N1x1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NTE5OVx1NTE2NVx1NzY4NFx1OTBBM1x1Njc2MVx1OEJCMFx1NUY1NVx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIHdyaXRlKGxldmVsOiBMb2dMZXZlbCwgYXJlYTogc3RyaW5nLCBtZXNzYWdlOiBzdHJpbmcpOiBMb2dFbnRyeSB7XHJcbiAgICBjb25zdCB0ZXh0ID0gcmVkYWN0KG1lc3NhZ2UpXHJcbiAgICBjb25zdCBub3cgPSBuZXcgRGF0ZSgpXHJcbiAgICBjb25zdCBwYWQgPSAobjogbnVtYmVyKTogc3RyaW5nID0+IFN0cmluZyhuKS5wYWRTdGFydCgyLCAnMCcpXHJcbiAgICBjb25zdCBkYXkgPSBgJHtub3cuZ2V0RnVsbFllYXIoKX0tJHtwYWQobm93LmdldE1vbnRoKCkgKyAxKX0tJHtwYWQobm93LmdldERhdGUoKSl9YFxyXG4gICAgY29uc3QgdGltZSA9IGAke3BhZChub3cuZ2V0SG91cnMoKSl9OiR7cGFkKG5vdy5nZXRNaW51dGVzKCkpfToke3BhZChub3cuZ2V0U2Vjb25kcygpKX1gXHJcbiAgICBjb25zdCBlbnRyeTogTG9nRW50cnkgPSB7IHQ6IG5vdy5nZXRUaW1lKCksIHRpbWUsIGxldmVsLCBhcmVhLCB0ZXh0IH1cclxuICAgIHJpbmcucHVzaChlbnRyeSlcclxuICAgIGlmIChyaW5nLmxlbmd0aCA+IFJJTkdfU0laRSkgcmluZy5zaGlmdCgpXHJcbiAgICB0cnkge1xyXG4gICAgICBhcHBlbmRGaWxlU3luYyhqb2luKGVuc3VyZURpcihkYXRhRGlyKCdsb2dzJykpLCBgbHVtYS0ke2RheX0ubG9nYCksIGAke2RheX0gJHt0aW1lfSBbJHtsZXZlbH1dIFske2FyZWF9XSAke3RleHR9XFxuYCwgJ3V0ZjgnKVxyXG4gICAgfSBjYXRjaCB7XHJcbiAgICAgIC8vIFx1NzhDMVx1NzZEOFx1NkVFMSAvIFx1Njc0M1x1OTY1MFx1NEUwRFx1OERCM1x1NjVGNlx1NTNFQVx1NzU1OVx1NTE4NVx1NUI1OFx1OTFDQ1x1NzY4NFxyXG4gICAgfVxyXG4gICAgdHJ5IHtcclxuICAgICAgY29uc3QgaG9zdCA9IG9wdGlvbnMuZHNoPy5sb2dnZXJcclxuICAgICAgY29uc3QgbGluZSA9IGBsdW1hWyR7YXJlYX1dOiAke3RleHR9YFxyXG4gICAgICBpZiAobGV2ZWwgPT09ICdlcnJvcicpIGhvc3Q/LmVycm9yPy4obGluZSlcclxuICAgICAgZWxzZSBpZiAobGV2ZWwgPT09ICd3YXJuJykgaG9zdD8ud2Fybj8uKGxpbmUpXHJcbiAgICAgIGVsc2UgaWYgKGxldmVsID09PSAnaW5mbycpIGhvc3Q/LmluZm8/LihsaW5lKVxyXG4gICAgfSBjYXRjaCB7XHJcbiAgICAgIC8vIERTSCBsb2dnZXIgXHU1RjYyXHU3MkI2XHU1M0Q4XHU0RTg2XHU0RTVGXHU0RTBEXHU1RjcxXHU1NENEXHU2NzJDXHU2M0QyXHU0RUY2XHU2NUU1XHU1RkQ3XHJcbiAgICB9XHJcbiAgICBjbGVhbnVwKClcclxuICAgIHJldHVybiBlbnRyeVxyXG4gIH1cclxuXHJcbiAgcmV0dXJuIHtcclxuICAgIGNoaWxkKGFyZWE6IHN0cmluZyk6IExvZ1Npbmsge1xyXG4gICAgICBjb25zdCBzaW5rID0ge30gYXMgTG9nU2lua1xyXG4gICAgICBmb3IgKGNvbnN0IGxldmVsIG9mIExFVkVMUykge1xyXG4gICAgICAgIHNpbmtbbGV2ZWxdID0gKC4uLmFyZ3M6IHVua25vd25bXSk6IHZvaWQgPT4ge1xyXG4gICAgICAgICAgd3JpdGUobGV2ZWwsIGFyZWEsIGFyZ3MubWFwKGZvcm1hdCkuam9pbignICcpKVxyXG4gICAgICAgIH1cclxuICAgICAgfVxyXG4gICAgICByZXR1cm4gc2lua1xyXG4gICAgfSxcclxuICAgIHJlY2VudChsaW1pdCA9IDIwMCk6IExvZ0VudHJ5W10ge1xyXG4gICAgICByZXR1cm4gcmluZy5zbGljZSgtbGltaXQpXHJcbiAgICB9LFxyXG4gICAgY2xlYXIoKTogdm9pZCB7XHJcbiAgICAgIHJpbmcubGVuZ3RoID0gMFxyXG4gICAgICB0cnkge1xyXG4gICAgICAgIHJtU3luYyhkYXRhRGlyKCdsb2dzJyksIHsgcmVjdXJzaXZlOiB0cnVlLCBmb3JjZTogdHJ1ZSB9KVxyXG4gICAgICB9IGNhdGNoIHtcclxuICAgICAgICAvLyBcdTUyMjBcdTRFMERcdTYzODlcdTVDMzFcdTc1NTlcdTc3NDBcdUZGMENcdTRFMERcdTVGNzFcdTU0Q0RcdTkxNERcdTdGNkVcdTkxQ0RcdTdGNkVcclxuICAgICAgfVxyXG4gICAgfSxcclxuICB9XHJcbn1cclxuIiwgIi8vIEx1bWEgXHUwMEI3IFx1NjU3MFx1NjM2RVx1NzZFRVx1NUY1NVx1NEUwRSBKU09OIFx1OEJGQlx1NTE5OVx1RkYwOFx1NjcyQ1x1NUM0Mlx1NEUwRFx1NEY5RFx1OEQ1Nlx1NEVGQlx1NEY1NSBEU0ggLyBPbmVCb3QgXHU0RUUzXHU3ODAxXHVGRjA5XHJcbi8vXHJcbi8vIFx1NjI0MFx1NjcwOVx1ODQzRFx1NzZEOFx1NzY4NFx1NEUxQ1x1ODk3Rlx1OTBGRFx1NjUzRSAlVVNFUlBST0ZJTEUlXFwuZHNoXFxwbHVnaW5zLWRhdGFcXGx1bWFcXCBcdTRFMEJcdUZGMENcdTkxQ0RcdTg4QzVcdTUzNDdcdTdFQTdcdTRFMERcdTRFMjJcdTMwMDJcclxuLy8gXHU1MTk5XHU2NTg3XHU0RUY2XHU0RTAwXHU1RjhCXHUzMDBDXHU1MTQ4XHU1MTk5XHU0RTM0XHU2NUY2XHU2NTg3XHU0RUY2XHU1MThEXHU2NTM5XHU1NDBEXHUzMDBEXHVGRjBDXHU5MDdGXHU1MTREXHU4RkRCXHU3QTBCXHU4OEFCXHU1RjNBXHU2NzQwXHU2NUY2XHU3NTU5XHU0RTBCXHU1MzRBXHU2MjJBIEpTT05cdTMwMDJcclxuXHJcbmltcG9ydCB7IGV4aXN0c1N5bmMsIG1rZGlyU3luYywgcmVhZEZpbGVTeW5jLCByZW5hbWVTeW5jLCB3cml0ZUZpbGVTeW5jIH0gZnJvbSAnbm9kZTpmcydcclxuaW1wb3J0IHsgaG9tZWRpciB9IGZyb20gJ25vZGU6b3MnXHJcbmltcG9ydCB7IGRpcm5hbWUsIGpvaW4gfSBmcm9tICdub2RlOnBhdGgnXHJcblxyXG5leHBvcnQgeyBleGlzdHNTeW5jIH1cclxuXHJcbi8qKlxyXG4gKiBEU0ggXHU0RTNCXHU3NkVFXHU1RjU1XHVGRjFBXHU0RjE4XHU1MTQ4XHU4QkZCXHU3M0FGXHU1ODgzXHU1M0Q4XHU5MUNGIERTSF9IT01FXHVGRjBDXHU1NDI2XHU1MjE5XHU3NTI4IH4vLmRzaFx1MzAwMlxyXG4gKiBAcmV0dXJucyBEU0ggXHU2NTcwXHU2MzZFXHU2ODM5XHU3NkVFXHU1RjU1XHU3Njg0XHU3RUREXHU1QkY5XHU4REVGXHU1Rjg0XHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gZHNoSG9tZSgpOiBzdHJpbmcge1xyXG4gIHJldHVybiBwcm9jZXNzLmVudi5EU0hfSE9NRSB8fCBqb2luKGhvbWVkaXIoKSwgJy5kc2gnKVxyXG59XHJcblxyXG4vKipcclxuICogXHU2M0QyXHU0RUY2XHU2NTcwXHU2MzZFXHU3NkVFXHU1RjU1XHVGRjFBXHU5RUQ4XHU4QkE0IH4vLmRzaC9wbHVnaW5zLWRhdGEvbHVtYS9cdUZGMENcdTUzRUZcdTc1MjggTFVNQV9EQVRBX0RJUiBcdTg5ODZcdTc2RDZcdUZGMDhcdTZENEJcdThCRDVcdTc1MjhcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIHBhcnRzIFx1NEY5RFx1NkIyMVx1NjJGQ1x1NTcyOFx1NjU3MFx1NjM2RVx1NzZFRVx1NUY1NVx1NTQwRVx1OTc2Mlx1NzY4NFx1NUI1MFx1OERFRlx1NUY4NFx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTYyRkNcdTU5N0RcdTc2ODRcdTdFRERcdTVCRjlcdThERUZcdTVGODRcdUZGMDhcdTRFMERcdTRGRERcdThCQzFcdTVCNThcdTU3MjhcdUZGMDlcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBkYXRhRGlyKC4uLnBhcnRzOiBzdHJpbmdbXSk6IHN0cmluZyB7XHJcbiAgY29uc3QgYmFzZSA9IHByb2Nlc3MuZW52LkxVTUFfREFUQV9ESVIgfHwgam9pbihkc2hIb21lKCksICdwbHVnaW5zLWRhdGEnLCAnbHVtYScpXHJcbiAgcmV0dXJuIGpvaW4oYmFzZSwgLi4ucGFydHMpXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTkxNERcdTdGNkVcdTY1ODdcdTRFRjZcdThERUZcdTVGODRcdUZGMUF+Ly5kc2gvcGx1Z2lucy1kYXRhL2x1bWEvY29uZmlnLmpzb25cdTMwMDJcclxuICogQHJldHVybnMgXHU3RUREXHU1QkY5XHU4REVGXHU1Rjg0XHVGRjA4XHU0RTBEXHU0RkREXHU4QkMxXHU1QjU4XHU1NzI4XHVGRjA5XHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gY29uZmlnRmlsZSgpOiBzdHJpbmcge1xyXG4gIHJldHVybiBkYXRhRGlyKCdjb25maWcuanNvbicpXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTc4NkVcdTRGRERcdTc2RUVcdTVGNTVcdTVCNThcdTU3MjhcdUZGMDhcdTkwMTJcdTVGNTJcdTUyMUJcdTVFRkFcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIHBhdGggXHU3NkVFXHU2ODA3XHU3NkVFXHU1RjU1XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NTQwQ1x1NEUwMFx1NEUyQVx1OERFRlx1NUY4NFx1RkYwQ1x1NjVCOVx1NEZCRlx1OTRGRVx1NUYwRlx1NEY3Rlx1NzUyOFx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIGVuc3VyZURpcihwYXRoOiBzdHJpbmcpOiBzdHJpbmcge1xyXG4gIG1rZGlyU3luYyhwYXRoLCB7IHJlY3Vyc2l2ZTogdHJ1ZSB9KVxyXG4gIHJldHVybiBwYXRoXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdThCRkIgSlNPTiBcdTY1ODdcdTRFRjZcdUZGMUJcdTY1ODdcdTRFRjZcdTRFMERcdTVCNThcdTU3MjhcdTMwMDFcdTUxODVcdTVCQjlcdTU3NEZcdTYzODlcdTMwMDFcdTVCNTdcdTZCQjVcdTdDN0JcdTU3OEJcdTRFMERcdTVCRjlcdTkwRkRcdTkwMDBcdTU2REUgZmFsbGJhY2tcdUZGMENcdTRFMERcdTYyOUJcdTVGMDJcdTVFMzhcdTMwMDJcclxuICogQHBhcmFtIGZpbGUgXHU2NTg3XHU0RUY2XHU3RUREXHU1QkY5XHU4REVGXHU1Rjg0XHUzMDAyXHJcbiAqIEBwYXJhbSBmYWxsYmFjayBcdTlFRDhcdThCQTRcdTUwM0NcdUZGMDhcdTRGMjBcdTUxRkRcdTY1NzBcdTUyMTlcdTZCQ0ZcdTZCMjFcdTczQjBcdTdCOTdcdUZGMDlcdTMwMDJcclxuICogQHJldHVybnMgXHU4OUUzXHU2NzkwXHU1MUZBXHU3Njg0XHU1MDNDXHU2MjE2IGZhbGxiYWNrXHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gcmVhZEpzb248VD4oZmlsZTogc3RyaW5nLCBmYWxsYmFjazogVCk6IFQge1xyXG4gIHRyeSB7XHJcbiAgICBsZXQgdGV4dCA9IHJlYWRGaWxlU3luYyhmaWxlLCAndXRmOCcpXHJcbiAgICBpZiAodGV4dC5jaGFyQ29kZUF0KDApID09PSAweGZlZmYpIHRleHQgPSB0ZXh0LnNsaWNlKDEpXHJcbiAgICByZXR1cm4gSlNPTi5wYXJzZSh0ZXh0KSBhcyBUXHJcbiAgfSBjYXRjaCB7XHJcbiAgICByZXR1cm4gZmFsbGJhY2tcclxuICB9XHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTUxOTkgSlNPTiBcdTY1ODdcdTRFRjZcdUZGMDhVVEYtOFx1MzAwMTIgXHU3QTdBXHU2ODNDXHU3RjI5XHU4RkRCXHUzMDAxXHU1MTQ4XHU1MTk5XHU0RTM0XHU2NUY2XHU2NTg3XHU0RUY2XHU1MThEXHU2NTM5XHU1NDBEXHVGRjA5XHUzMDAyXHJcbiAqIEBwYXJhbSBmaWxlIFx1NjU4N1x1NEVGNlx1N0VERFx1NUJGOVx1OERFRlx1NUY4NFx1RkYwQ1x1NzIzNlx1NzZFRVx1NUY1NVx1NEYxQVx1ODFFQVx1NTJBOFx1NTIxQlx1NUVGQVx1MzAwMlxyXG4gKiBAcGFyYW0gdmFsdWUgXHU0RUZCXHU2MTBGXHU1M0VGXHU1RThGXHU1MjE3XHU1MzE2XHU1MDNDXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIHdyaXRlSnNvbihmaWxlOiBzdHJpbmcsIHZhbHVlOiB1bmtub3duKTogdm9pZCB7XHJcbiAgZW5zdXJlRGlyKGRpcm5hbWUoZmlsZSkpXHJcbiAgY29uc3QgdG1wID0gYCR7ZmlsZX0udG1wLSR7cHJvY2Vzcy5waWR9YFxyXG4gIHdyaXRlRmlsZVN5bmModG1wLCBKU09OLnN0cmluZ2lmeSh2YWx1ZSwgbnVsbCwgMiksICd1dGY4JylcclxuICByZW5hbWVTeW5jKHRtcCwgZmlsZSlcclxufVxyXG4iLCAiLy8gTHVtYSBcdTAwQjcgXHU4MTMxXHU2NTRGXHVGRjFBdG9rZW5cdTMwMDFcdTVCQzZcdTc4MDFcdTMwMDFDb29raWUgXHU0RTBEXHU4QkI4XHU1MzlGXHU2ODM3XHU1MUZBXHU3M0IwXHU1NzI4XHU2NUU1XHU1RkQ3XHU1NDhDXHU5NzYyXHU2NzdGXHU2M0E1XHU1M0UzXHU5MUNDXHUzMDAyXHJcblxyXG4vKiogXHU1NkZBXHU1QjlBXHU4OUM0XHU1MjE5XHVGRjFBXHU1RTM4XHU4OUMxXHU3Njg0XHUzMDBDXHU3NzBCXHU4RDc3XHU2NzY1XHU1QzMxXHU2NjJGXHU1QkM2XHU5NEE1XHUzMDBEXHU3Njg0XHU1MTk5XHU2Q0Q1XHVGRjBDXHU0RTAwXHU1RjhCXHU2MkI5XHU2MjEwICoqKlx1MzAwMiAqL1xyXG5jb25zdCBQQVRURVJOUzogUmVhZG9ubHlBcnJheTxyZWFkb25seSBbUmVnRXhwLCBzdHJpbmddPiA9IFtcclxuICAvLyBBdXRob3JpemF0aW9uOiBCZWFyZXIgeHh4XHVGRjA4XHU4OTgxXHU1MTQ4XHU0RThFXHU0RTBCXHU5NzYyXHU3Njg0IGtleT12YWx1ZVx1RkYwQ1x1NTQyNlx1NTIxOVx1NTNFQVx1NTI2OSBcIkJlYXJlclwiIFx1ODhBQlx1NjJCOVx1NjM4OVx1RkYwOVxyXG4gIFsvKEF1dGhvcml6YXRpb25bXCInXT9cXHMqWzo9XVxccypbXCInXT8pKD86QmVhcmVyXFxzKyk/W0EtWmEtejAtOS5ffisvPS1dezgsfS9naSwgJyQxKioqJ10sXHJcbiAgLy8ga2V5PXZhbHVlIC8ga2V5OiB2YWx1ZVxyXG4gIFsvKCg/OmFjY2Vzc1tfLV0/dG9rZW58dG9rZW58cGFzc3dvcmR8cGFzc3dkfHB3ZHxzZWNyZXR8YXBpW18tXT9rZXl8Y29va2llfGF1dGhvcml6YXRpb24pW1wiJ10/XFxzKls6PV1cXHMqW1wiJ10/KShbXlxcc1wiJyw7Jl17NCx9KS9naSwgJyQxKioqJ10sXHJcbiAgLy8gQmVhcmVyIHh4eFxyXG4gIFsvKEJlYXJlclxccyspW0EtWmEtejAtOS5ffisvPS1dezgsfS9nLCAnJDEqKionXSxcclxuICAvLyBzay0gXHU1RjAwXHU1OTM0XHU3Njg0XHU1QkM2XHU5NEE1XHJcbiAgWy9cXGJzay1bQS1aYS16MC05Xy1dezE2LH1cXGIvZywgJ3NrLSoqKiddLFxyXG4gIC8vIFVSTCBcdTY3RTVcdThCRTJcdTUzQzJcdTY1NzBcdTkxQ0NcdTc2ODQgdG9rZW5cclxuICBbLyhbPyZdKD86dG9rZW58YWNjZXNzX3Rva2VufGtleSk9KVteJlxcc10rL2dpLCAnJDEqKionXSxcclxuXVxyXG5cclxuLyoqIFx1OEZEMFx1ODg0Q1x1NjVGNlx1NzY3Qlx1OEJCMFx1NzY4NFx1NjU0Rlx1NjExRlx1NTAzQ1x1RkYwOFx1NkJENFx1NTk4Mlx1NUY1M1x1NTI0RCBPbmVCb3QgdG9rZW5cdUZGMDlcdUZGMUFcdTUxRkFcdTczQjBcdTVDMzFcdTY1NzRcdTZCQjVcdTY2RkZcdTYzNjJcdTMwMDIgKi9cclxuY29uc3Qga25vd24gPSBuZXcgU2V0PHN0cmluZz4oKVxyXG5cclxuLyoqXHJcbiAqIFx1NzY3Qlx1OEJCMFx1NEUwMFx1NEUyQVx1NjU0Rlx1NjExRlx1NTAzQ1x1RkYwQ1x1NEU0Qlx1NTQwRVx1NjI0MFx1NjcwOVx1NjVFNVx1NUZENyAvIFx1NjNBNVx1NTNFM1x1NjU4N1x1NjcyQ1x1OTFDQ1x1NTFGQVx1NzNCMFx1NUI4M1x1OTBGRFx1NEYxQVx1ODhBQlx1NjJCOVx1NjM4OVx1MzAwMlxyXG4gKiBAcGFyYW0gdmFsdWUgXHU2NTRGXHU2MTFGXHU1MDNDXHVGRjFCXHU3N0VEXHU0RThFIDYgXHU1QjU3XHU3QjI2XHU3Njg0XHU0RTBEXHU3NjdCXHU4QkIwXHVGRjA4XHU1OTJBXHU1QkI5XHU2NjEzXHU4QkVGXHU0RjI0XHU2QjYzXHU1RTM4XHU2NTg3XHU2NzJDXHVGRjA5XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIHJlZ2lzdGVyU2VjcmV0KHZhbHVlOiB1bmtub3duKTogdm9pZCB7XHJcbiAgY29uc3QgdGV4dCA9IFN0cmluZyh2YWx1ZSA/PyAnJylcclxuICBpZiAodGV4dC5sZW5ndGggPj0gNikga25vd24uYWRkKHRleHQpXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTYyOEFcdTRFMDBcdTZCQjVcdTY1ODdcdTY3MkNcdTkxQ0NcdTVERjJcdTc3RTVcdTc2ODRcdTY1NEZcdTYxMUZcdTUwM0NcdTMwMDFcdTVFMzhcdTg5QzFcdTVCQzZcdTk0QTVcdTUxOTlcdTZDRDVcdTUxNjhcdTkwRThcdTY2RkZcdTYzNjJcdTYyMTAgKioqXHUzMDAyXHJcbiAqIEBwYXJhbSB0ZXh0IFx1NTM5Rlx1NTlDQlx1NjU4N1x1NjcyQ1x1RkYwOFx1NEVGQlx1NjEwRlx1N0M3Qlx1NTc4Qlx1RkYwQ1x1NTE4NVx1OTBFOFx1OEY2Q1x1NUI1N1x1N0IyNlx1NEUzMlx1RkYwOVx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTgxMzFcdTY1NEZcdTU0MEVcdTc2ODRcdTY1ODdcdTY3MkNcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiByZWRhY3QodGV4dDogdW5rbm93bik6IHN0cmluZyB7XHJcbiAgbGV0IG91dCA9IFN0cmluZyh0ZXh0ID8/ICcnKVxyXG4gIGZvciAoY29uc3QgdmFsdWUgb2Yga25vd24pIHtcclxuICAgIGlmICh2YWx1ZSAmJiBvdXQuaW5jbHVkZXModmFsdWUpKSBvdXQgPSBvdXQuc3BsaXQodmFsdWUpLmpvaW4oJyoqKicpXHJcbiAgfVxyXG4gIGZvciAoY29uc3QgW3JlLCByZXBdIG9mIFBBVFRFUk5TKSBvdXQgPSBvdXQucmVwbGFjZShyZSwgcmVwKVxyXG4gIHJldHVybiBvdXRcclxufVxyXG4iLCAiLy8gTHVtYSBcdTAwQjcgXHU2M0E3XHU1MjM2XHU5NzYyXHVGRjFBXHU5MTREXHU3RjZFXHUzMDAxU25vd0x1bWEgXHU4RkRCXHU3QTBCXHU0RTBFXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU2M0E1XHU1MTY1XHUzMDAxXHU5NzYyXHU2NzdGXHU3MkI2XHU2MDAxXHUzMDAyXHJcbi8vXHJcbi8vIFx1MjZBMCBRUSBcdTdGNTFcdTUxNzNcdUZGMDhPbmVCb3RcdUZGMDlcdTc2ODRcdThGREVcdTYzQTVcdTkwM0JcdThGOTFcdTVERjJcdTc5RkJcdTk2NjRcdUZGMENcdTdCNDlcdTc3NDBcdTkxQ0RcdTUxOTlcdUZGMUFcdThGRDlcdTkxQ0NcdTRFMERcdTYzMDFcdTY3MDlcdTRFRkJcdTRGNTVcdThGREVcdTYzQTVcdTcyQjZcdTYwMDFcdUZGMENcclxuLy8gICBcdTUzRUFcdTRGRERcdTc1NTlcdTMwMENcdThCRkIgU25vd0x1bWEgXHU5MTREXHU3RjZFXHU5MUNDXHU3Njg0XHU1NzMwXHU1NzQwXHUzMDBEXHU4RkQ5XHU0RTAwXHU0RTJBXHU4MEZEXHU1MjlCXHVGRjA4XHU3NTI4XHU2NzY1XHU1MjI0XHU2NUFEXHU1QjgzXHU2NzA5XHU2Q0ExXHU2NzA5XHU1NzI4XHU4REQxXHUzMDAxXHU3QUVGXHU1M0UzXHU1NzI4XHU1NEVBXHVGRjA5XHUzMDAyXHJcbi8vIFx1NTIwNlx1NUM0Mlx1RkYxQVx1OEZEOVx1OTFDQ1x1NTNFQVx1OEJBNFx1MzAwQ1x1OTE0RFx1N0Y2RSArIFNub3dMdW1hIFx1N0JBMVx1NzQwNlx1NTY2OCArIFx1ODQzRFx1NzZEOFx1MzAwRFx1RkYwQ1x1NEUwRFx1OEJBNCBIVFRQXHVGRjA4cmVxL3JlcyBcdTU3MjggaG9zdC9yb3V0ZXMudHNcdUZGMDlcdTMwMDFcclxuLy8gXHU0RTBEXHU4QkE0XHU5NzYyXHU2NzdGIFVJXHVGRjBDXHU2MjQwXHU0RUU1XHU4MEZEXHU4MTMxXHU3OUJCIHdlYlNlcnZlciBcdTUzNTVcdTcyRUNcdTZENEJcdThCRDVcdTMwMDJcclxuXHJcbmltcG9ydCB7IHNwYXduIH0gZnJvbSAnbm9kZTpjaGlsZF9wcm9jZXNzJ1xyXG5pbXBvcnQgeyBybVN5bmMgfSBmcm9tICdub2RlOmZzJ1xyXG5cclxuaW1wb3J0IHsgbG9hZENvbmZpZywgbWVyZ2VDb25maWcsIHNhdmVDb25maWcgfSBmcm9tICcuLi9jb3JlL2NvbmZpZy5qcydcclxuaW1wb3J0IHR5cGUgeyBMdW1hQ29uZmlnIH0gZnJvbSAnLi4vY29yZS9jb25maWcuanMnXHJcbmltcG9ydCB0eXBlIHsgTG9nZ2VyLCBMb2dFbnRyeSB9IGZyb20gJy4uL2NvcmUvbG9nZ2VyLmpzJ1xyXG5pbXBvcnQgeyByZWdpc3RlclNlY3JldCB9IGZyb20gJy4uL2NvcmUvcmVkYWN0LmpzJ1xyXG5pbXBvcnQgeyBjb25maWdGaWxlLCBkYXRhRGlyLCBlbnN1cmVEaXIgfSBmcm9tICcuLi9jb3JlL3N0b3JlLmpzJ1xyXG5pbXBvcnQgeyBjYWxsQWN0aW9uLCBmYWlsVGV4dCB9IGZyb20gJy4uL29uZWJvdC9hY3Rpb24uanMnXHJcbmltcG9ydCB7IGRldGVjdEluc3RhbGwsIERPV05MT0FEX1BBR0UsIHJlYWRPbmVCb3RFbmRwb2ludCB9IGZyb20gJy4uL29uZWJvdC9zbm93bHVtYS9kZXRlY3QuanMnXHJcbmltcG9ydCB0eXBlIHsgRGV0ZWN0ZWRFbmRwb2ludCwgSW5zdGFsbEluZm8gfSBmcm9tICcuLi9vbmVib3Qvc25vd2x1bWEvZGV0ZWN0LmpzJ1xyXG5pbXBvcnQgeyBjcmVhdGVTbm93THVtYU1hbmFnZXIsIGRlc2NyaWJlUHJvY2Vzc0xpc3RFcnJvciB9IGZyb20gJy4uL29uZWJvdC9zbm93bHVtYS9tYW5hZ2VyLmpzJ1xyXG5pbXBvcnQgdHlwZSB7IEF0dGFjaFJlc3VsdCwgU25vd0x1bWFNYW5hZ2VyIH0gZnJvbSAnLi4vb25lYm90L3Nub3dsdW1hL21hbmFnZXIuanMnXHJcbmltcG9ydCB0eXBlIHsgU25vd0x1bWFQcm9jZXNzIH0gZnJvbSAnLi4vb25lYm90L3Nub3dsdW1hL3dlYnVpLmpzJ1xyXG5cclxuLyoqIFx1OTc2Mlx1Njc3RiAvc3RhdHVzIFx1OEZENFx1NTZERVx1NzY4NFx1NUI4Q1x1NjU3NFx1NUZFQlx1NzE2N1x1RkYwOFx1NTI0RFx1N0FFRiBzcmMvY2xpZW50L2FwaS50cyBcdTc2ODQgU3RhdHVzUGF5bG9hZCBcdTRFMEVcdTZCNjRcdTVCRjlcdTVFOTRcdUZGMDlcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBQYW5lbFN0YXR1cyB7XHJcbiAgb2s6IHRydWVcclxuICBib3RRUTogc3RyaW5nXHJcbiAgLyoqIFx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1NzY4NFx1NjYzNVx1NzlGMFx1RkYwOFx1NEVDRVx1OEZEQlx1N0EwQlx1NTIxN1x1ODg2OFx1OTFDQ1x1OEJBNFx1NTIzMFx1NzY4NFx1RkYxQlx1OEZEOFx1NkNBMVx1OEJBNFx1NTIzMFx1NUMzMVx1NjYyRlx1N0E3QVx1NEUzMlx1RkYwOVx1MzAwMiAqL1xyXG4gIGJvdE5pY2tuYW1lOiBzdHJpbmdcclxuICBzbm93bHVtYToge1xyXG4gICAgZGlyOiBzdHJpbmdcclxuICAgIGluc3RhbGxlZDogYm9vbGVhblxyXG4gICAgcmVhc29uOiBzdHJpbmdcclxuICAgIHZlcnNpb246IHN0cmluZ1xyXG4gICAgLyoqIFNub3dMdW1hIFx1OTE0RFx1N0Y2RVx1OTFDQ1x1OEJGQlx1NTIzMFx1NzY4NCBPbmVCb3QgXHU1NzMwXHU1NzQwXHVGRjA4XHU4QkNBXHU2NUFEXHU3NTI4XHVGRjFBXHU3QUVGXHU1M0UzXHU5MTREXHU1NzI4XHU1NEVBXHVGRjA5XHUzMDAyICovXHJcbiAgICBlbmRwb2ludEZvdW5kOiBib29sZWFuXHJcbiAgICBodHRwVXJsOiBzdHJpbmdcclxuICAgIHdzVXJsOiBzdHJpbmdcclxuICAgIC8qKiBcdTczQjBcdTU3MjhcdTY3MDlcdTZDQTFcdTY3MDlcdTU3MjhcdThGRDBcdTg4NENcdUZGMDhcdTYzQTdcdTUyMzZcdTUzRjBcdTgwRkRcdTU2REVcdThCRERcdUZGMENcdTYyMTZcdTdBRUZcdTUzRTNcdTU3MjhcdTc2RDFcdTU0MkNcdUZGMENcdTYyMTZcdTYzRDJcdTRFRjZcdTU0MkZcdTUyQThcdTc2ODRcdThGREJcdTdBMEJcdThGRDhcdTZEM0JcdTc3NDBcdUZGMDlcdTMwMDIgKi9cclxuICAgIHJ1bm5pbmc6IGJvb2xlYW5cclxuICAgIC8qKiBcdTk3NjJcdTY3N0ZcdTUyMUFcdTcwQjlcdTRFODZcdTMwMENcdTU0MkZcdTUyQThcdTMwMERcdUZGMENcdThGRDhcdTU3MjhcdTdCNDlcdTdFRDNcdTY3OUNcdTMwMDIgKi9cclxuICAgIHN0YXJ0aW5nOiBib29sZWFuXHJcbiAgICAvKiogXHU2QkNGXHU2QjIxXHU1NDJGXHU1MkE4IERTSCBcdTY1RjZcdTgxRUFcdTUyQThcdTU0MkZcdTUyQThcdUZGMDhcdTk3NjJcdTY3N0ZcdTVGMDBcdTUxNzNcdUZGMDlcdTMwMDIgKi9cclxuICAgIGF1dG9TdGFydDogYm9vbGVhblxyXG4gICAgLyoqIFx1NjYyRlx1NEUwRFx1NjYyRlx1NjNEMlx1NEVGNlx1ODFFQVx1NURGMVx1NTQyRlx1NTJBOFx1NzY4NFx1OEZEOVx1NEUyQVx1OEZEQlx1N0EwQlx1MzAwMiAqL1xyXG4gICAgb3duczogYm9vbGVhblxyXG4gICAgLyoqIFx1NjNBN1x1NTIzNlx1NTNGMFx1RkYwOFdlYlVJXHVGRjA5XHU4RkQ5XHU0RTAwXHU0RkE3XHVGRjFBXHU5NzYyXHU2NzdGXHU4OTgxXHU3NTI4XHU1QjgzXHU1MjI0XHU2NUFEXHUzMDBDXHU4MEZEXHU0RTBEXHU4MEZEXHU2M0E1XHU1MTY1XHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHUzMDBEXHUzMDAyICovXHJcbiAgICB3ZWJ1aToge1xyXG4gICAgICAvKiogXHU2M0E3XHU1MjM2XHU1M0YwXHU1NzMwXHU1NzQwXHUzMDAyICovXHJcbiAgICAgIHVybDogc3RyaW5nXHJcbiAgICAgIC8qKiBcdTYzRDJcdTRFRjZcdTY3MDBcdThGRDFcdTRFMDBcdTZCMjFcdTVERjJcdTc3RTVcdTc2ODRcdTc2N0JcdTVGNTVcdTdFRDNcdThCQkFcdUZGMDhcdTRFMERcdTUxOERcdTc1MjhcdThGNkVcdThCRTJcdTg5RTZcdTUzRDFcdTc2N0JcdTVGNTVcdUZGMDlcdTMwMDIgKi9cclxuICAgICAgbG9nZ2VkSW46IGJvb2xlYW5cclxuICAgICAgLyoqIFx1NzY3Qlx1NUY1NVx1NEUwRFx1NEUwQVx1NjVGNlx1NzY4NFx1NEUwMFx1NTNFNVx1NEVCQVx1OEJERFx1MzAwMiAqL1xyXG4gICAgICBtZXNzYWdlOiBzdHJpbmdcclxuICAgICAgLyoqIFx1NzY3Qlx1NUY1NVx1NzJCNlx1NjAwMVx1NTIwNlx1N0M3Qlx1RkYxQXVua25vd24gLyB1bmF1dGhvcml6ZWQgLyBtdXN0LWNoYW5nZSAvIGxvY2tlZCAvIHN0YWxlIFx1N0I0OVx1MzAwMiAqL1xyXG4gICAgICBjb2RlOiBzdHJpbmdcclxuICAgICAgLyoqIFx1NUJDNlx1NzgwMVx1NjYyRlx1NjNEMlx1NEVGNlx1ODFFQVx1NTJBOFx1NzUxRlx1NjIxMFx1NzY4NFx1RkYwOFx1OTc2Mlx1Njc3Rlx1NTNFRlx1NEVFNVx1NjYzRVx1NzkzQVx1RkYwOVx1MzAwMiAqL1xyXG4gICAgICBwYXNzd29yZEF1dG86IGJvb2xlYW5cclxuICAgIH1cclxuICAgIC8qKiBcdTY3MDBcdThGRDFcdTRFMDBcdTZCMjFcdTMwMENcdTYzQTVcdTUxNjVcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTMwMERcdTc2ODRcdTdFRDNcdThCQkFcdTMwMDIgKi9cclxuICAgIGF0dGFjaDogQXR0YWNoUmVzdWx0XHJcbiAgfVxyXG4gIGNvbmZpZ0ZpbGU6IHN0cmluZ1xyXG4gIGRvd25sb2FkUGFnZTogc3RyaW5nXHJcbiAgbG9nczogTG9nRW50cnlbXVxyXG59XHJcblxyXG4vKiogXHU2M0E3XHU1MjM2XHU5NzYyXHU1QkY5XHU1OTE2XHU2NkI0XHU5NzMyXHU3Njg0XHU1MkE4XHU0RjVDXHVGRjFBXHU4REVGXHU3NTMxXHU1QzQyXHU5MDEwXHU0RTJBXHU4RjZDXHU1M0QxXHVGRjBDXHU4MUVBXHU4RUFCXHU0RTBEXHU1MDVBXHU0RTFBXHU1MkExXHU1MjI0XHU2NUFEXHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgTHVtYUNvbnRyb2wge1xyXG4gIC8qKiBcdTYzRDJcdTRFRjZcdTg4QzVcdThGN0RcdTY1RjZcdThDMDNcdTc1MjhcdUZGMUFcdTUyRkVcdTRFODZcdTMwMENcdTgxRUFcdTUyQThcdTU0MkZcdTUyQThcdTMwMERcdTVDMzFcdTYyOEEgU25vd0x1bWEgXHU2MkM5XHU4RDc3XHU2NzY1XHVGRjFCcmVzb2x2ZSBcdTY1RjZcdTgxRUFcdTUyQThcdTU0MkZcdTUyQTggLyBcdTgxRUFcdTUyQThcdTYzQTVcdTUxNjVcdTVERjJcdTVDM0RcdTUyOUJcdTUwNUFcdThGQzdcdTMwMDIgKi9cclxuICBzdGFydCgpOiBQcm9taXNlPHZvaWQ+XHJcbiAgLyoqIFx1NjNEMlx1NEVGNlx1NTM3OFx1OEY3RFx1NjVGNlx1OEMwM1x1NzUyOFx1RkYxQVx1NTA1Q1x1NjM4OVx1ODFFQVx1NURGMVx1NTQyRlx1NTJBOFx1NzY4NCBTbm93THVtYVx1MzAwMiAqL1xyXG4gIHN0b3AoKTogdm9pZFxyXG4gIC8qKiBcdTYyRkNcdTRFMDBcdTRFRkRcdTk3NjJcdTY3N0ZcdTg5ODFcdTc2ODRcdTVCOENcdTY1NzRcdTcyQjZcdTYwMDFcdTMwMDIgKi9cclxuICBzdGF0dXMoKTogUGFuZWxTdGF0dXNcclxuICAvKiogXHU4QkZCXHU1RjUzXHU1MjREXHU5MTREXHU3RjZFXHVGRjA4XHU5NzYyXHU2NzdGIEdFVCAvY29uZmlnXHVGRjA5XHUzMDAyICovXHJcbiAgY29uZmlnKCk6IHsgb2s6IHRydWU7IGNvbmZpZzogTHVtYUNvbmZpZzsgY29uZmlnRmlsZTogc3RyaW5nIH1cclxuICAvKiogXHU1NDA4XHU1RTc2XHU1RTc2XHU0RkREXHU1QjU4XHU5NzYyXHU2NzdGXHU2M0QwXHU0RUE0XHU3Njg0XHU5MTREXHU3RjZFXHVGRjA4XHU5NzYyXHU2NzdGIFBPU1QgL2NvbmZpZ1x1RkYwOVx1MzAwMiAqL1xyXG4gIHNhdmUocGF0Y2g6IHVua25vd24pOiB7IG9rOiB0cnVlOyBjb25maWc6IEx1bWFDb25maWc7IHN0YXR1czogUGFuZWxTdGF0dXMgfVxyXG4gIC8qKiBcdTUzRDZcdTY3MDBcdThGRDFcdTY1RTVcdTVGRDdcdUZGMDhcdTk3NjJcdTY3N0YgR0VUIC9sb2dzXHVGRjA5XHUzMDAyICovXHJcbiAgbG9ncyhsaW1pdD86IG51bWJlcik6IHsgb2s6IHRydWU7IGxvZ3M6IExvZ0VudHJ5W10gfVxyXG4gIC8qKiBcdTU3MjhcdTdDRkJcdTdFREZcdTY1ODdcdTRFRjZcdTdCQTFcdTc0MDZcdTU2NjhcdTkxQ0NcdTYyNTNcdTVGMDBcdTY1RTVcdTVGRDdcdTY1ODdcdTRFRjZcdTU5MzlcdUZGMDhcdTk3NjJcdTY3N0ZcdTMwMENcdTYyNTNcdTVGMDBcdTY1RTVcdTVGRDdcdTY1ODdcdTRFRjZcdTU5MzlcdTMwMERcdTYzMDlcdTk0QUVcdUZGMDlcdTMwMDIgKi9cclxuICBvcGVuTG9nc0RpcigpOiBQcm9taXNlPHsgb2s6IGJvb2xlYW47IG1lc3NhZ2U6IHN0cmluZyB9PlxyXG4gIC8qKiBcdTZFMDVcdTdBN0FcdTYzRDJcdTRFRjZcdTY1NzBcdTYzNkVcdUZGMDhcdTkxNERcdTdGNkUgKyBcdTY1RTVcdTVGRDcgKyBcdTRGMUFcdThCRERcdTdGMTNcdTVCNThcdUZGMDlcdUZGMENcdTk3NjJcdTY3N0ZcdTMwMENcdThDMDNcdThCRDVcdTMwMERcdTYzMDlcdTk0QUVcdTc1MjhcdTMwMDIgKi9cclxuICByZXNldCgpOiB7IG9rOiB0cnVlOyBjb25maWc6IEx1bWFDb25maWc7IHN0YXR1czogUGFuZWxTdGF0dXMgfVxyXG4gIC8qKiBcdTY4MjFcdTlBOENcdTY3RDBcdTRFMkFcdTc2RUVcdTVGNTVcdTY2MkZcdTRFMERcdTY2MkZcdTgwRkRcdTc1MjhcdTc2ODQgU25vd0x1bWFcdUZGMDhcdTk3NjJcdTY3N0ZcdThGOTNcdTUxNjVcdTY4NDZcdThGQjlcdTRFMEFcdTc2ODRcdTUzNzNcdTY1RjZcdTY4QzBcdTY3RTVcdUZGMENcdTRFMERcdTUyQThcdTVERjJcdTRGRERcdTVCNThcdTc2ODRcdTkxNERcdTdGNkVcdUZGMDlcdTMwMDIgKi9cclxuICBjaGVja0RpcihkaXI6IHN0cmluZyk6IHsgb2s6IHRydWU7IGluc3RhbGxlZDogYm9vbGVhbjsgcmVhc29uOiBzdHJpbmc7IHZlcnNpb246IHN0cmluZyB9XHJcbiAgLyoqIFx1NTQyRlx1NTJBOCBTbm93THVtYVx1RkYwOFx1OTc2Mlx1Njc3Rlx1MzAwQ1x1NTQyRlx1NTJBOCBTbm93THVtYVx1MzAwRFx1NjMwOVx1OTRBRVx1RkYwOVx1MzAwMiAqL1xyXG4gIHNub3dsdW1hU3RhcnQoKTogUHJvbWlzZTx7IG9rOiBib29sZWFuOyBtZXNzYWdlOiBzdHJpbmcgfT5cclxuICAvKiogXHU1M0VBXHU3RUQ5XHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU2Q0U4XHU1MTY1IGhvb2tcdUZGMDhcdTk3NjJcdTY3N0ZcdTMwMENcdTYzQTVcdTUxNjVcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTMwMERcdTYzMDlcdTk0QUVcdUZGMDlcdTMwMDJcdTRGMjAgcGlkIFx1NjVGNlx1NTNFQVx1NkNFOFx1NTE2NVx1OEZEOVx1NEUwMFx1NEUyQVx1OEZEQlx1N0EwQlx1MzAwMiAqL1xyXG4gIHNub3dsdW1hQXR0YWNoKHBpZD86IG51bWJlcik6IFByb21pc2U8eyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nIH0+XHJcbiAgLyoqIFx1NjRBNFx1OTUwMFx1NkNFOFx1NTE2NVx1MzAwMiAqL1xyXG4gIHNub3dsdW1hVW5sb2FkKHBpZD86IG51bWJlcik6IFByb21pc2U8eyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nIH0+XHJcbiAgLyoqIFx1OEJGQiBRUSBcdThGREJcdTdBMEJcdTUyMTdcdTg4NjhcdUZGMDhcdTk3NjJcdTY3N0ZcdTMwMENcdTc3MEJcdTc3MEJcdTY3MDlcdTU0RUFcdTRFOUIgUVEgXHU4RkRCXHU3QTBCXHUzMDBEXHVGRjA5XHUzMDAyICovXHJcbiAgc25vd2x1bWFQcm9jZXNzZXMoKTogUHJvbWlzZTx7IG9rOiBib29sZWFuOyBtZXNzYWdlPzogc3RyaW5nOyBsaXN0OiBTbm93THVtYVByb2Nlc3NbXSB9PlxyXG4gIC8qKiBcdThCQTlcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTdFRDlcdTdCQTFcdTc0MDZcdTU0NThcdTUzRDFcdTRFMDBcdTY3NjFcdTgxRUFcdTZENEJcdTZEODhcdTYwNkZcdUZGMDhcdTU0MTFcdTVCRkNcdTdCMkMgNSBcdTZCNjVcdUZGMDlcdTMwMDIgKi9cclxuICBzbm93bHVtYVRlc3RTZW5kKCk6IFByb21pc2U8eyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nIH0+XHJcbiAgLyoqIFx1OTFDRFx1N0Y2RSBTbm93THVtYSBcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQzZcdTc4MDFcdUZGMDhcdTRFNEJcdTUyNERcdTYyNEJcdTUyQThcdThCQkVcdThGQzdcdTVCQzZcdTc4MDFcdTMwMDFcdTYzRDJcdTRFRjZcdTc2N0JcdTRFMERcdTRFMEFcdTY1RjZcdTc1MjhcdUZGMDlcdTMwMDIgKi9cclxuICBzbm93bHVtYVJlc2V0UGFzc3dvcmQoKTogUHJvbWlzZTx7IG9rOiBib29sZWFuOyBtZXNzYWdlOiBzdHJpbmcgfT5cclxuICAvKiogXHU3M0IwXHU1NzI4XHU1QjU4XHU3Njg0XHU2M0E3XHU1MjM2XHU1M0YwXHU1QkM2XHU3ODAxXHVGRjA4XHU5NzYyXHU2NzdGXHUzMDBDXHU2NjNFXHU3OTNBXHU1QkM2XHU3ODAxXHUzMDBEXHVGRjBDXHU1M0VBXHU1NzI4XHU2NzJDXHU2NzNBXHU5NzYyXHU2NzdGXHU5MUNDXHU3NzBCXHVGRjA5XHUzMDAyICovXHJcbiAgc25vd2x1bWFQYXNzd29yZCgpOiB7IG9rOiB0cnVlOyBwYXNzd29yZDogc3RyaW5nOyBhdXRvOiBib29sZWFuIH1cclxuICAvKiogXHU3M0IwXHU4QkZCIE9uZUJvdCBcdTdGNTFcdTUxNzNcdTU3MzBcdTU3NDBcdUZGMDhcdTU2REVcdTg4NjVcdTZCQ0ZcdTZCMjFcdTkwRkRcdTUzRDZcdTY3MDBcdTY1QjBcdTkxNERcdTdGNkVcdUZGMENcdTY1MzlcdTdBRUZcdTUzRTNcdTU0MEVcdTRFMEJcdTRFMDBcdThGNkVcdTgxRUFcdTUyQThcdTc1MUZcdTY1NDhcdUZGMDlcdTMwMDIgKi9cclxuICBlbmRwb2ludCgpOiBEZXRlY3RlZEVuZHBvaW50XHJcbn1cclxuXHJcbi8qKiBcdTgxRUFcdTUyQThcdTYzQTVcdTUxNjVcdTc2ODRcdTkxQ0RcdThCRDVcdTdBOTdcdTUzRTNcdTRFMEVcdTk1RjRcdTk2OTRcdUZGMDhcdTZCRUJcdTc5RDJcdUZGMDlcdUZGMUFRUSBcdTc2N0JcdTVGNTVcdTYxNjJcdTY1RjZcdTU5MUFcdTdCNDlcdTRFMDBcdTRGMUFcdTUxM0ZcdUZGMENcdThEODVcdTY1RjZcdTVDMzFcdTY1M0VcdTVGMDNcdTMwMDIgKi9cclxuY29uc3QgQVVUT19BVFRBQ0hfV0lORE9XID0gNjAwMDBcclxuY29uc3QgQVVUT19BVFRBQ0hfSU5URVJWQUwgPSAxMDAwMFxyXG5cclxuLyoqIFx1NkJDRlx1NEUyQVx1NUI1N1x1NkJCNVx1NTcyOFx1NjVFNVx1NUZEN1x1OTFDQ1x1NzY4NFx1NUM1NVx1NzkzQVx1NTQwRFx1RkYxQVx1OTUyRVx1NjYyRlx1NjJDRFx1NUU3M1x1NTQwRVx1NzY4NFx1OERFRlx1NUY4NFx1RkYwQ1x1NTAzQ1x1NjYyRlx1N0VEOVx1NEUzQlx1NEVCQVx1NzcwQlx1NzY4NFx1NTQwRFx1NUI1N1x1MzAwMiAqL1xyXG5jb25zdCBDT05GSUdfTEFCRUxTOiBSZWNvcmQ8c3RyaW5nLCBzdHJpbmc+ID0ge1xyXG4gIGJvdFFROiAnXHU1MkE5XHU2MjRCIFFRIFx1NTNGNycsXHJcbiAgdXNlclFROiAnXHU3QkExXHU3NDA2XHU1NDU4IFFRIFx1NTNGNycsXHJcbiAgYXV0b0F0dGFjaDogJ1x1ODFFQVx1NTJBOFx1NjNBNVx1NTE2NScsXHJcbiAgJ3Nub3dsdW1hLmRpcic6ICdTbm93THVtYSBcdTc2RUVcdTVGNTUnLFxyXG4gICdzbm93bHVtYS5hdXRvU3RhcnQnOiAnXHU4MUVBXHU1MkE4XHU1NDJGXHU1MkE4JyxcclxuICAnc25vd2x1bWEud2VidWlQb3J0JzogJ1x1NjNBN1x1NTIzNlx1NTNGMFx1N0FFRlx1NTNFMycsXHJcbiAgJ3Nub3dsdW1hLndlYnVpUGFzc3dvcmQnOiAnXHU2M0E3XHU1MjM2XHU1M0YwXHU1QkM2XHU3ODAxJyxcclxuICAnc25vd2x1bWEucGFzc3dvcmRBdXRvJzogJ1x1NUJDNlx1NzgwMVx1ODFFQVx1NTJBOFx1NzUxRlx1NjIxMFx1NjgwN1x1OEJCMCcsXHJcbn1cclxuXHJcbi8qKiBcdTkxNERcdTdGNkVcdTUwM0NcdTU3MjhcdTY1RTVcdTVGRDdcdTkxQ0NcdTc2ODRcdTVGNjJcdTYwMDFcdUZGMDhcdTUzOUZcdTU5Q0JcdTdDN0JcdTU3OEJcdTUzNzNcdTUzRUZcdUZGMENcdTZCRDRcdThGODNcdTc1MjhcdTRFMjVcdTY4M0NcdTc2RjhcdTdCNDlcdUZGMDlcdTMwMDIgKi9cclxudHlwZSBDb25maWdWYWx1ZSA9IHN0cmluZyB8IG51bWJlciB8IGJvb2xlYW5cclxuXHJcbi8qKlxyXG4gKiBcdTYyOEFcdTkxNERcdTdGNkVcdTYyQ0RcdTVFNzNcdTYyMTBcdTMwMENcdTVCNTdcdTZCQjVcdThERUZcdTVGODQgXHUyMTkyIFx1NTAzQ1x1MzAwRFx1RkYwQ1x1NjVCOVx1NEZCRlx1OTAxMFx1OTg3OVx1NkJENFx1OEY4M1x1MzAwMlxyXG4gKiBAcGFyYW0gY2ZnIFx1NUI4Q1x1NjU3NFx1OTE0RFx1N0Y2RVx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTVCNTdcdTZCQjVcdThERUZcdTVGODRcdTRFMEVcdTVCRjlcdTVFOTRcdTc2ODRcdTUzOUZcdTU5Q0JcdTUwM0NcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIGZsYXR0ZW5Db25maWcoY2ZnOiBMdW1hQ29uZmlnKTogQXJyYXk8W3N0cmluZywgQ29uZmlnVmFsdWVdPiB7XHJcbiAgcmV0dXJuIFtcclxuICAgIFsnYm90UVEnLCBjZmcuYm90UVFdLFxyXG4gICAgWyd1c2VyUVEnLCBjZmcudXNlclFRXSxcclxuICAgIFsnYXV0b0F0dGFjaCcsIGNmZy5hdXRvQXR0YWNoXSxcclxuICAgIFsnc25vd2x1bWEuZGlyJywgY2ZnLnNub3dsdW1hLmRpcl0sXHJcbiAgICBbJ3Nub3dsdW1hLmF1dG9TdGFydCcsIGNmZy5zbm93bHVtYS5hdXRvU3RhcnRdLFxyXG4gICAgWydzbm93bHVtYS53ZWJ1aVBvcnQnLCBjZmcuc25vd2x1bWEud2VidWlQb3J0XSxcclxuICAgIFsnc25vd2x1bWEud2VidWlQYXNzd29yZCcsIGNmZy5zbm93bHVtYS53ZWJ1aVBhc3N3b3JkXSxcclxuICAgIFsnc25vd2x1bWEucGFzc3dvcmRBdXRvJywgY2ZnLnNub3dsdW1hLnBhc3N3b3JkQXV0b10sXHJcbiAgXVxyXG59XHJcblxyXG4vKipcclxuICogXHU2MjhBXHU5MTREXHU3RjZFXHU1MDNDXHU4RjZDXHU2MjEwXHU2NUU1XHU1RkQ3XHU5MUNDXHU1OTdEXHU4QkZCXHU3Njg0XHU2NTg3XHU2NzJDXHVGRjFBXHU3QTdBXHU0RTMyXHU2NjNFXHU3OTNBIChcdTdBN0EpXHVGRjBDXHU1QjU3XHU3QjI2XHU0RTMyXHU1RTI2XHU1RjE1XHU1M0Y3XHUzMDAyXHJcbiAqIEBwYXJhbSB2YWx1ZSBcdTkxNERcdTdGNkVcdTUwM0NcdTMwMDJcclxuICogQHJldHVybnMgXHU1QzU1XHU3OTNBXHU2NTg3XHU2NzJDXHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiBmb3JtYXRDb25maWdWYWx1ZSh2YWx1ZTogQ29uZmlnVmFsdWUgfCB1bmRlZmluZWQpOiBzdHJpbmcge1xyXG4gIGlmICh2YWx1ZSA9PT0gdW5kZWZpbmVkKSByZXR1cm4gJyhcdTY1RTApJ1xyXG4gIGlmICh0eXBlb2YgdmFsdWUgPT09ICdzdHJpbmcnKSByZXR1cm4gdmFsdWUgPyBKU09OLnN0cmluZ2lmeSh2YWx1ZSkgOiAnKFx1N0E3QSknXHJcbiAgcmV0dXJuIFN0cmluZyh2YWx1ZSlcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NzUxRlx1NjIxMFx1OTE0RFx1N0Y2RVx1NTNEOFx1NjZGNFx1OEJGNFx1NjYwRVx1RkYxQVx1NTNFQVx1NTIxN1x1NTFGQVx1NTI0RFx1NTQwRVx1NEUwRFx1NTQwQ1x1NzY4NFx1NUI1N1x1NkJCNVx1RkYwQ1x1NUU3Nlx1NUUyNlx1NEUwQVx1NjVFN1x1NTAzQ1x1NTQ4Q1x1NjVCMFx1NTAzQ1x1MzAwMlxyXG4gKiBcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQzZcdTc4MDFcdTRFMERcdTYyNTNcdTUzNzBcdTY2MEVcdTY1ODdcdUZGMDhcdTY1QjBcdTY1RTdcdTUwM0NcdTkwRkRcdTRFMERcdTUxRkFcdTczQjBcdUZGMDlcdUZGMENcdTUzRUFcdThCRjRcdTVCODNcdTY3MDlcdTZDQTFcdTY3MDlcdTg4QUJcdTY1MzlcdTUyQThcdTMwMDJcclxuICogQHBhcmFtIGJlZm9yZSBcdTRGRERcdTVCNThcdTUyNERcdTc2ODRcdTkxNERcdTdGNkVcdTMwMDJcclxuICogQHBhcmFtIGFmdGVyIFx1NEZERFx1NUI1OFx1NTQwRVx1NzY4NFx1OTE0RFx1N0Y2RVx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTVGNjJcdTU5ODIgYFx1NTJBOVx1NjI0QiBRUSBcdTUzRjc6IFwiMTExXCIgXHUyMTkyIFwiMjIyXCJcdUZGMUJcdTYzQTdcdTUyMzZcdTUzRjBcdTdBRUZcdTUzRTM6IDUwOTkgXHUyMTkyIDYwMDBgXHVGRjFCXHU2NUUwXHU1M0Q4XHU1MzE2XHU2NUY2XHU4RkQ0XHU1NkRFXHU3QTdBXHU0RTMyXHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiBkZXNjcmliZUNvbmZpZ0NoYW5nZXMoYmVmb3JlOiBMdW1hQ29uZmlnLCBhZnRlcjogTHVtYUNvbmZpZyk6IHN0cmluZyB7XHJcbiAgY29uc3QgcHJldiA9IG5ldyBNYXAoZmxhdHRlbkNvbmZpZyhiZWZvcmUpKVxyXG4gIGNvbnN0IHBhcnRzOiBzdHJpbmdbXSA9IFtdXHJcbiAgZm9yIChjb25zdCBba2V5LCB2YWx1ZV0gb2YgZmxhdHRlbkNvbmZpZyhhZnRlcikpIHtcclxuICAgIGNvbnN0IG9sZFZhbHVlID0gcHJldi5nZXQoa2V5KVxyXG4gICAgaWYgKG9sZFZhbHVlID09PSB2YWx1ZSkgY29udGludWVcclxuICAgIGNvbnN0IGxhYmVsID0gQ09ORklHX0xBQkVMU1trZXldID8/IGtleVxyXG4gICAgaWYgKGtleSA9PT0gJ3Nub3dsdW1hLndlYnVpUGFzc3dvcmQnKSB7XHJcbiAgICAgIHBhcnRzLnB1c2goYCR7bGFiZWx9OiAoXHU1REYyXHU2NTM5XHU1MkE4XHVGRjBDXHU0RTBEXHU2MjUzXHU1MzcwKWApXHJcbiAgICAgIGNvbnRpbnVlXHJcbiAgICB9XHJcbiAgICBwYXJ0cy5wdXNoKGAke2xhYmVsfTogJHtmb3JtYXRDb25maWdWYWx1ZShvbGRWYWx1ZSl9IFx1MjE5MiAke2Zvcm1hdENvbmZpZ1ZhbHVlKHZhbHVlKX1gKVxyXG4gIH1cclxuICByZXR1cm4gcGFydHMuam9pbignXHVGRjFCJylcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NTIxQlx1NUVGQVx1NjNBN1x1NTIzNlx1OTc2Mlx1MzAwMlxyXG4gKiBAcGFyYW0gbG9nZ2VyIFx1NjNEMlx1NEVGNlx1NjVFNVx1NUZEN1x1NTY2OFx1RkYwOFx1NTE4NVx1OTBFOFx1NjMwOVx1NTMzQVx1NTdERlx1NTNENiBjb3JlIC8gc25vd2x1bWEgXHU0RTI0XHU0RTJBXHU1MUZBXHU1M0UzXHVGRjA5XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NjNBN1x1NTIzNlx1OTc2Mlx1NUI5RVx1NEY4Qlx1RkYwQ1x1NzJCNlx1NjAwMVx1NTE2OFx1OTBFOFx1NUMwMVx1ODhDNVx1NTcyOFx1OTVFRFx1NTMwNVx1OTFDQ1x1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIGNyZWF0ZUNvbnRyb2wobG9nZ2VyOiBMb2dnZXIpOiBMdW1hQ29udHJvbCB7XHJcbiAgY29uc3QgbG9nID0gbG9nZ2VyLmNoaWxkKCdjb3JlJylcclxuXHJcbiAgbGV0IGNmZzogTHVtYUNvbmZpZyA9IGxvYWRDb25maWcoKVxyXG4gIC8qKiBcdTdGMTNcdTVCNThcdTRFMEFcdTRFMDBcdTZCMjFcdTYzQTJcdTZENEJcdTUyMzBcdTc2ODRcdTMwMENTbm93THVtYSBcdTU3MjhcdThGRDBcdTg4NENcdTMwMERcdUZGMDhcdTk3NjJcdTY3N0ZcdTcyQjZcdTYwMDFcdTY2MkZcdTU0MENcdTZCNjVcdTYyRkNcdTc2ODRcdUZGMENcdTYzQTJcdTZENEJcdTU3MjhcdTU0MEVcdTUzRjBcdTUyMzdcdTY1QjBcdUZGMDlcdTMwMDIgKi9cclxuICBsZXQgc25vd2x1bWFSdW5uaW5nID0gZmFsc2VcclxuICAvKiogXHU2QjYzXHU1NzI4XHU2M0EyXHU2RDRCXHU0RTJEXHVGRjFBXHU1NDBDXHU2NUY2XHU2NzY1XHU1MUUwXHU0RTJBIC9zdGF0dXMgXHU1M0VBXHU2M0EyXHU0RTAwXHU2QjIxXHUzMDAyICovXHJcbiAgbGV0IHByb2JpbmdTbm93THVtYSA9IGZhbHNlXHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NzY3Qlx1OEJCMFx1NUY1M1x1NTI0RFx1OTE0RFx1N0Y2RVx1OTFDQ1x1NzY4NFx1NjI0MFx1NjcwOVx1NjU0Rlx1NjExRlx1NTAzQ1x1RkYwOFx1NjNBN1x1NTIzNlx1NTNGMFx1NUJDNlx1NzgwMVx1RkYwOVx1RkYwQ1x1NEZERFx1OEJDMVx1NjVFNVx1NUZEN1x1OTFDQ1x1NTFGQVx1NzNCMFx1NUMzMVx1ODhBQlx1NjJCOVx1NjM4OVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIHN5bmNTZWNyZXRzKCk6IHZvaWQge1xyXG4gICAgcmVnaXN0ZXJTZWNyZXQoY2ZnLnNub3dsdW1hLndlYnVpUGFzc3dvcmQpXHJcbiAgfVxyXG5cclxuICBzeW5jU2VjcmV0cygpXHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NEVDRSBTbm93THVtYSBcdTc2ODRcdTkxNERcdTdGNkVcdTkxQ0NcdThCRkIgT25lQm90IFx1NTczMFx1NTc0MFx1RkYwOFx1NTNFQVx1N0JBMVx1OEJGQlx1RkYwQ1x1NEUwRFx1OEZERVx1NjNBNVx1RkYwOVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjhDMFx1NkQ0Qlx1N0VEM1x1Njc5Q1x1RkYxQlx1NkNBMVx1NTg2Qlx1NzZFRVx1NUY1NVx1NjVGNiBmb3VuZD1mYWxzZVx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIHNub3dsdW1hRW5kcG9pbnQoKTogRGV0ZWN0ZWRFbmRwb2ludCB7XHJcbiAgICBpZiAoIWNmZy5zbm93bHVtYS5kaXIpIHJldHVybiB7IGh0dHBVcmw6ICcnLCB3c1VybDogJycsIGh0dHBUb2tlbjogJycsIHdzVG9rZW46ICcnLCBmb3VuZDogZmFsc2UgfVxyXG4gICAgcmV0dXJuIHJlYWRPbmVCb3RFbmRwb2ludChjZmcuc25vd2x1bWEuZGlyLCBjZmcuYm90UVEpXHJcbiAgfVxyXG5cclxuICBjb25zdCBzbm93bHVtYTogU25vd0x1bWFNYW5hZ2VyID0gY3JlYXRlU25vd0x1bWFNYW5hZ2VyKHtcclxuICAgIGRpcjogKCkgPT4gY2ZnLnNub3dsdW1hLmRpcixcclxuICAgIHBvcnQ6ICgpID0+IGNmZy5zbm93bHVtYS53ZWJ1aVBvcnQsXHJcbiAgICBwYXNzd29yZDogKCkgPT4gY2ZnLnNub3dsdW1hLndlYnVpUGFzc3dvcmQsXHJcbiAgICBib3RRUTogKCkgPT4gY2ZnLmJvdFFRLFxyXG4gICAgZW5kcG9pbnQ6ICgpID0+IHNub3dsdW1hRW5kcG9pbnQoKSxcclxuICAgIC8vIFx1NjNBN1x1NTIzNlx1NTNGMFx1NUJDNlx1NzgwMVx1NzUzMVx1NjNEMlx1NEVGNlx1ODFFQVx1NTJBOFx1NzUxRlx1NjIxMFx1NUU3Nlx1NEZERFx1NUI1OFx1RkYwQ1x1NEUzQlx1NEVCQVx1NEUwRFx1NzUyOFx1N0JBMVxyXG4gICAgc2F2ZVBhc3N3b3JkOiAocHc6IHN0cmluZywgYXV0bzogYm9vbGVhbik6IHZvaWQgPT4ge1xyXG4gICAgICBjZmcgPSBzYXZlQ29uZmlnKHsgLi4uY2ZnLCBzbm93bHVtYTogeyAuLi5jZmcuc25vd2x1bWEsIHdlYnVpUGFzc3dvcmQ6IHB3LCBwYXNzd29yZEF1dG86IGF1dG8gfSB9KVxyXG4gICAgICBzeW5jU2VjcmV0cygpXHJcbiAgICB9LFxyXG4gICAgbG9nOiBsb2dnZXIuY2hpbGQoJ3Nub3dsdW1hJyksXHJcbiAgfSlcclxuXHJcbiAgLyoqXHJcbiAgICogXHU1NDBFXHU1M0YwXHU1MjM3XHU2NUIwXHUzMDBDU25vd0x1bWEgXHU1NzI4XHU4RkQwXHU4ODRDXHUzMDBEXHU3Njg0XHU3RjEzXHU1QjU4XHVGRjA4L3N0YXR1cyBcdTZCQ0YgMiBcdTc5RDJcdTRGMUFcdThDMDNcdTRFMDBcdTZCMjFcdUZGMENcdThGRDlcdTkxQ0NcdTRFMERcdTk2M0JcdTU4NUVcdTVCODNcdUZGMDlcdTMwMDJcclxuICAgKiBcdTk4N0FcdTRGQkZcdThCQTlcdTMwMENRUSBcdTVERjJcdTYzQTVcdTUxNjVcdTMwMERcdThEREZcdTRFMEFcdTc3MUZcdTVCOUVcdTcyQjZcdTYwMDFcdUZGMUFTbm93THVtYSBcdTUwNUNcdTRFODZcdTMwMDFRUSBcdTUxNzNcdTRFODZcdTkwRkRcdTdCOTdcdTY3MkFcdTYzQTVcdTUxNjVcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTUyMzdcdTY1QjBcdTU0MEVcdTc2ODRcdTdFRDNcdTY3OUNcdTMwMDJcclxuICAgKi9cclxuICBhc3luYyBmdW5jdGlvbiByZWZyZXNoU25vd0x1bWFSdW5uaW5nKCk6IFByb21pc2U8Ym9vbGVhbj4ge1xyXG4gICAgaWYgKHByb2JpbmdTbm93THVtYSkgcmV0dXJuIHNub3dsdW1hUnVubmluZ1xyXG4gICAgcHJvYmluZ1Nub3dMdW1hID0gdHJ1ZVxyXG4gICAgdHJ5IHtcclxuICAgICAgLy8gXHU2M0QyXHU0RUY2XHU2NTcwXHU2MzZFXHU4OEFCXHU2RTA1XHU4RkM3XHUzMDAxU25vd0x1bWEgXHU4RkQ4XHU3NTU5XHU3NzQwXHU2NUU3XHU1MUVEXHU2MzZFXHU2NUY2XHVGRjBDXHU1MTQ4XHU2MjhBXHU1OTMxXHU2NTQ4XHU3Njg0XHU1QkM2XHU3ODAxXHU4MUVBXHU2MTA4XHU2Mzg5XHVGRjBDXHU1NDI2XHU1MjE5XHU0RjFBXHU0RTAwXHU3NkY0XHU3NjdCXHU1RjU1XHU0RTBEXHU0RTBBXHJcbiAgICAgIGlmIChjZmcuc25vd2x1bWEuZGlyKSBhd2FpdCBzbm93bHVtYS5oZWFsTWlzc2luZ1Bhc3N3b3JkKClcclxuICAgICAgc25vd2x1bWFSdW5uaW5nID0gYXdhaXQgc25vd2x1bWEucnVubmluZygpXHJcbiAgICB9IGNhdGNoIHtcclxuICAgICAgc25vd2x1bWFSdW5uaW5nID0gZmFsc2VcclxuICAgIH0gZmluYWxseSB7XHJcbiAgICAgIHByb2JpbmdTbm93THVtYSA9IGZhbHNlXHJcbiAgICB9XHJcbiAgICB0cnkge1xyXG4gICAgICBhd2FpdCBzbm93bHVtYS5yZWNvbmNpbGVBdHRhY2goc25vd2x1bWFSdW5uaW5nKVxyXG4gICAgfSBjYXRjaCB7XHJcbiAgICAgIC8vIFx1NUJGOVx1OEQyNlx1NTkzMVx1OEQyNVx1NEUwRFx1NUY3MVx1NTRDRFx1NzJCNlx1NjAwMVx1NjcyQ1x1OEVBQlx1RkYwQ1x1NEUwQlx1NEUwMFx1OEY2RVx1NTE4RFx1NUJGOVxyXG4gICAgfVxyXG4gICAgcmV0dXJuIHNub3dsdW1hUnVubmluZ1xyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU2M0QyXHU0RUY2XHU4OEM1XHU4RjdEXHU2NUY2XHU1OTgyXHU2NzlDXHU1MkZFXHU0RTg2XHUzMDBDXHU4MUVBXHU1MkE4XHU1NDJGXHU1MkE4XHUzMDBEXHVGRjFBXHU2MjhBIFNub3dMdW1hIFx1NjJDOVx1OEQ3N1x1Njc2NVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIGF1dG9TdGFydFNub3dMdW1hKCk6IFByb21pc2U8dm9pZD4ge1xyXG4gICAgY29uc3QgaW5zdCA9IGRldGVjdEluc3RhbGwoY2ZnLnNub3dsdW1hLmRpcilcclxuICAgIGlmICghaW5zdC5pbnN0YWxsZWQpIHtcclxuICAgICAgbG9nLmluZm8oYFx1NkNBMVx1ODFFQVx1NTJBOFx1NTQyRlx1NTJBOCBTbm93THVtYVx1RkYxQSR7aW5zdC5yZWFzb259YClcclxuICAgICAgcmV0dXJuXHJcbiAgICB9XHJcbiAgICBpZiAoYXdhaXQgc25vd2x1bWEucnVubmluZygpKSB7XHJcbiAgICAgIHNub3dsdW1hUnVubmluZyA9IHRydWVcclxuICAgICAgbG9nLmluZm8oJ1Nub3dMdW1hIFx1NURGMlx1N0VDRlx1NTcyOFx1OEZEMFx1ODg0QycpXHJcbiAgICAgIHJldHVyblxyXG4gICAgfVxyXG4gICAgY29uc3QgcmVzdWx0ID0gYXdhaXQgc25vd2x1bWEuc3RhcnQoKVxyXG4gICAgc25vd2x1bWFSdW5uaW5nID0gcmVzdWx0Lm9rXHJcbiAgICBsb2cuaW5mbyhgXHU4MUVBXHU1MkE4XHU1NDJGXHU1MkE4IFNub3dMdW1hXHVGRjFBJHtyZXN1bHQubWVzc2FnZX1gKVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU2M0QyXHU0RUY2XHU4OEM1XHU4RjdEXHU2NUY2XHU1OTgyXHU2NzlDXHU1MkZFXHU0RTg2XHUzMDBDXHU4MUVBXHU1MkE4XHU2M0E1XHU1MTY1XHUzMDBEXHVGRjFBXHU2MzA5XHU1REYyXHU0RkREXHU1QjU4XHU3Njg0XHU1MkE5XHU2MjRCXHU1M0Y3XHU2Q0U4XHU1MTY1XHVGRjBDXHU5NjUwXHU2NUY2XHU5MUNEXHU4QkQ1XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICovXHJcbiAgYXN5bmMgZnVuY3Rpb24gYXV0b0F0dGFjaEJvdCgpOiBQcm9taXNlPHZvaWQ+IHtcclxuICAgIGlmICghY2ZnLmJvdFFRKSB7XHJcbiAgICAgIGxvZy5pbmZvKCdcdTZDQTFcdTgxRUFcdTUyQThcdTYzQTVcdTUxNjVcdUZGMUFcdThGRDhcdTZDQTFcdTU4NkJcdTUyQTlcdTYyNEIgUVEgXHU1M0Y3JylcclxuICAgICAgcmV0dXJuXHJcbiAgICB9XHJcbiAgICBpZiAoIShhd2FpdCBzbm93bHVtYS5ydW5uaW5nKCkpKSB7XHJcbiAgICAgIGxvZy5pbmZvKCdcdTZDQTFcdTgxRUFcdTUyQThcdTYzQTVcdTUxNjVcdUZGMUFTbm93THVtYSBcdTZDQTFcdTU3MjhcdThGRDBcdTg4NEMnKVxyXG4gICAgICByZXR1cm5cclxuICAgIH1cclxuICAgIGNvbnN0IGRlYWRsaW5lID0gRGF0ZS5ub3coKSArIEFVVE9fQVRUQUNIX1dJTkRPV1xyXG4gICAgZm9yICg7Oykge1xyXG4gICAgICBjb25zdCByZXN1bHQgPSBhd2FpdCBzbm93bHVtYS5hdHRhY2hCb3QoKVxyXG4gICAgICBpZiAocmVzdWx0Lm9rKSByZXR1cm5cclxuICAgICAgaWYgKERhdGUubm93KCkgPj0gZGVhZGxpbmUpIHJldHVyblxyXG4gICAgICBhd2FpdCBuZXcgUHJvbWlzZSgocmVzb2x2ZSkgPT4gc2V0VGltZW91dChyZXNvbHZlLCBBVVRPX0FUVEFDSF9JTlRFUlZBTCkpXHJcbiAgICB9XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTYyRkNcdTRFMDBcdTRFRkRcdTk3NjJcdTY3N0ZcdTg5ODFcdTc2ODRcdTVCOENcdTY1NzRcdTcyQjZcdTYwMDFcdUZGMDhcdTk3NjJcdTY3N0ZcdTZCQ0YgMiBcdTc5RDJcdThGNkVcdThCRTJcdTRFMDBcdTZCMjFcdUZGMDlcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTcyQjZcdTYwMDFcdTVCRjlcdThDNjFcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBzdGF0dXMoKTogUGFuZWxTdGF0dXMge1xyXG4gICAgY29uc3QgaW5zdDogSW5zdGFsbEluZm8gPSBkZXRlY3RJbnN0YWxsKGNmZy5zbm93bHVtYS5kaXIpXHJcbiAgICBjb25zdCBhdXRvID0gc25vd2x1bWFFbmRwb2ludCgpXHJcbiAgICBjb25zdCB3ZWJ1aVN0YXRlID0gc25vd2x1bWEubG9naW5TdGF0ZSgpXHJcbiAgICAvLyBcdTUzRUFcdTU3MjhcdTU0MEVcdTUzRjBcdTYzQTJcdTMwMENTbm93THVtYSBcdTU3MjhcdTRFMERcdTU3MjhcdThERDFcdTMwMERcdUZGMUJcdTc2N0JcdTVGNTVcdTY2MkZcdTYwRjBcdTYwMjdcdTc2ODRcdUZGMENcdThGNkVcdThCRTJcdTdFRERcdTRFMERcdTg5RTZcdTUzRDEgL2FwaS9sb2dpblxyXG4gICAgdm9pZCByZWZyZXNoU25vd0x1bWFSdW5uaW5nKClcclxuICAgIHJldHVybiB7XHJcbiAgICAgIG9rOiB0cnVlLFxyXG4gICAgICBib3RRUTogY2ZnLmJvdFFRLFxyXG4gICAgICBib3ROaWNrbmFtZTogc25vd2x1bWEuYm90Tmlja25hbWUsXHJcbiAgICAgIHNub3dsdW1hOiB7XHJcbiAgICAgICAgZGlyOiBjZmcuc25vd2x1bWEuZGlyLFxyXG4gICAgICAgIGluc3RhbGxlZDogaW5zdC5pbnN0YWxsZWQsXHJcbiAgICAgICAgcmVhc29uOiBpbnN0LnJlYXNvbixcclxuICAgICAgICB2ZXJzaW9uOiBpbnN0LnZlcnNpb24sXHJcbiAgICAgICAgZW5kcG9pbnRGb3VuZDogYXV0by5mb3VuZCxcclxuICAgICAgICBodHRwVXJsOiBhdXRvLmh0dHBVcmwsXHJcbiAgICAgICAgd3NVcmw6IGF1dG8ud3NVcmwsXHJcbiAgICAgICAgcnVubmluZzogc25vd2x1bWFSdW5uaW5nLFxyXG4gICAgICAgIHN0YXJ0aW5nOiBzbm93bHVtYS5pc1N0YXJ0aW5nKCksXHJcbiAgICAgICAgYXV0b1N0YXJ0OiBjZmcuc25vd2x1bWEuYXV0b1N0YXJ0LFxyXG4gICAgICAgIG93bnM6IHNub3dsdW1hLm93bnNQcm9jZXNzLFxyXG4gICAgICAgIHdlYnVpOiB7XHJcbiAgICAgICAgICB1cmw6IHNub3dsdW1hLndlYnVpVXJsLFxyXG4gICAgICAgICAgbG9nZ2VkSW46IHdlYnVpU3RhdGUub2ssXHJcbiAgICAgICAgICBtZXNzYWdlOiB3ZWJ1aVN0YXRlLm1lc3NhZ2UsXHJcbiAgICAgICAgICBjb2RlOiB3ZWJ1aVN0YXRlLmNvZGUsXHJcbiAgICAgICAgICBwYXNzd29yZEF1dG86IGNmZy5zbm93bHVtYS5wYXNzd29yZEF1dG8sXHJcbiAgICAgICAgfSxcclxuICAgICAgICBhdHRhY2g6IHNub3dsdW1hLmxhc3RBdHRhY2gsXHJcbiAgICAgIH0sXHJcbiAgICAgIGNvbmZpZ0ZpbGU6IGNvbmZpZ0ZpbGUoKSxcclxuICAgICAgZG93bmxvYWRQYWdlOiBET1dOTE9BRF9QQUdFLFxyXG4gICAgICBsb2dzOiBsb2dnZXIucmVjZW50KDIwMCksXHJcbiAgICB9XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTk3NjJcdTY3N0ZcdTcwQjlcdTMwMENcdTU0MkZcdTUyQTggU25vd0x1bWFcdTMwMERcdUZGMUFcdTYyQzlcdThENzdcdThGREJcdTdBMEJcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTU0MkZcdTUyQThcdTdFRDNcdTY3OUNcdTRFMEVcdTRFMDBcdTUzRTVcdThCRERcdThCRjRcdTY2MEVcdTMwMDJcclxuICAgKi9cclxuICBhc3luYyBmdW5jdGlvbiBzbm93bHVtYVN0YXJ0KCk6IFByb21pc2U8eyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nIH0+IHtcclxuICAgIGNvbnN0IHJlc3VsdCA9IGF3YWl0IHNub3dsdW1hLnN0YXJ0KClcclxuICAgIHNub3dsdW1hUnVubmluZyA9IHJlc3VsdC5vayB8fCAoYXdhaXQgc25vd2x1bWEucnVubmluZygpKVxyXG4gICAgcmV0dXJuIHJlc3VsdFxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU5NzYyXHU2NzdGXHU3MEI5XHUzMDBDXHU2M0E1XHU1MTY1XHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHUzMDBEXHVGRjFBXHU1M0VBXHU3RUQ5XHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU2Q0U4XHU1MTY1XHUzMDAyXHJcbiAgICogQHBhcmFtIHBpZCBcdTYzMDdcdTVCOUFcdTg5ODFcdTZDRThcdTUxNjVcdTc2ODRcdThGREJcdTdBMEJcdTUzRjdcdUZGMDhcdTU0MTFcdTVCRkNcdTkwMTBcdTg4NENcdTZDRThcdTUxNjVcdTY1RjZcdTRGMjBcdUZGMDlcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTYzQTVcdTUxNjVcdTdFRDNcdTY3OUNcdTRFMEVcdTRFMDBcdTUzRTVcdThCRERcdThCRjRcdTY2MEVcdTMwMDJcclxuICAgKi9cclxuICBhc3luYyBmdW5jdGlvbiBzbm93bHVtYUF0dGFjaChwaWQ/OiBudW1iZXIpOiBQcm9taXNlPHsgb2s6IGJvb2xlYW47IG1lc3NhZ2U6IHN0cmluZyB9PiB7XHJcbiAgICBjb25zdCByZXN1bHQgPSBhd2FpdCBzbm93bHVtYS5hdHRhY2hCb3QocGlkKVxyXG4gICAgcmV0dXJuIHsgb2s6IHJlc3VsdC5vaywgbWVzc2FnZTogcmVzdWx0Lm1lc3NhZ2UgfVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU2NEE0XHU5NTAwXHU2N0QwXHU0RTJBXHU4RkRCXHU3QTBCXHU3Njg0XHU2Q0U4XHU1MTY1XHUzMDAyXHJcbiAgICogQHBhcmFtIHBpZCBcdTYzMDdcdTVCOUFcdThGREJcdTdBMEJcdTUzRjdcdUZGMUJcdTRFMERcdTRGMjBcdTY1RjZcdTY0QTRcdTk1MDBcdTY3MDBcdThGRDFcdTRFMDBcdTZCMjFcdTZDRThcdTUxNjVcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY0QTRcdTk1MDBcdTdFRDNcdTY3OUNcdTRFMEVcdTRFMDBcdTUzRTVcdThCRERcdThCRjRcdTY2MEVcdTMwMDJcclxuICAgKi9cclxuICBhc3luYyBmdW5jdGlvbiBzbm93bHVtYVVubG9hZChwaWQ/OiBudW1iZXIpOiBQcm9taXNlPHsgb2s6IGJvb2xlYW47IG1lc3NhZ2U6IHN0cmluZyB9PiB7XHJcbiAgICByZXR1cm4gc25vd2x1bWEudW5sb2FkTGFzdChwaWQpXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdThCRkIgUVEgXHU4RkRCXHU3QTBCXHU1MjE3XHU4ODY4XHVGRjA4XHU5NzYyXHU2NzdGXHUzMDBDXHU3NzBCXHU3NzBCXHU2NzA5XHU1NEVBXHU0RTlCIFFRIFx1OEZEQlx1N0EwQlx1MzAwRFx1RkYwOVx1MzAwMlxyXG4gICAqIFx1OEJBNFx1NEUwRFx1NTFGQVx1NTNGN1x1NzY4NFx1OEZEQlx1N0EwQlx1NEYxQVx1OEJBOSBTbm93THVtYSBcdTkxQ0RcdTY1QjBcdTYzQTJcdTZENEJcdTRFMDBcdTZCMjFcdThEMjZcdTUzRjdcdUZGMUFcdTVCODNcdTc2ODRcdThEMjZcdTUzRjdcdTdGMTNcdTVCNThcdTUzRUFcdTU3MjhcdTMwMENcdTgxMEZcdTMwMERcdTY1RjZcdTUyMzdcdTY1QjBcdUZGMENcclxuICAgKiBcdTkwMDBcdTUxRkFcdTUxOERcdTc2N0JcdTVGNTVcdTU0MEVcdTUzRUZcdTgwRkRcdTRFMDBcdTc2RjRcdThGRDRcdTU2REVcdTY1RTdcdTc2ODQgbnVsbFx1RkYwQ1x1NTE0OVx1OTc2MFx1OEJGQlx1NTIxN1x1ODg2OFx1N0VBMFx1NkI2M1x1NEUwRFx1OEZDN1x1Njc2NVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1OEZEQlx1N0EwQlx1NTIxN1x1ODg2OFx1RkYxQlx1NjNBN1x1NTIzNlx1NTNGMFx1NzY3Qlx1NEUwRFx1NEUwQVx1NjVGNiBvaz1mYWxzZSArIFx1NTM5Rlx1NTZFMFx1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIHNub3dsdW1hUHJvY2Vzc2VzKCk6IFByb21pc2U8eyBvazogYm9vbGVhbjsgbWVzc2FnZT86IHN0cmluZzsgbGlzdDogU25vd0x1bWFQcm9jZXNzW10gfT4ge1xyXG4gICAgdHJ5IHtcclxuICAgICAgY29uc3QgbGlzdCA9IGF3YWl0IHNub3dsdW1hLnByb2Nlc3NlcygpXHJcbiAgICAgIGNvbnN0IHJlZnJlc2hlZCA9IGF3YWl0IFByb21pc2UuYWxsKFxyXG4gICAgICAgIGxpc3QubWFwKGFzeW5jIChpdGVtKSA9PiB7XHJcbiAgICAgICAgICBsb2cuaW5mbyhgXHU4RkRCXHU3QTBCICR7aXRlbS5waWR9IFx1NzY4NFx1OEQyNlx1NTNGNyAgdWluOiAke2l0ZW0udWlufWApXHJcbiAgICAgICAgICBpZiAoaXRlbS51aW4pIHJldHVybiBpdGVtXHJcbiAgICAgICAgICB0cnkge1xyXG4gICAgICAgICAgICByZXR1cm4gKGF3YWl0IHNub3dsdW1hLnJlZnJlc2hQcm9jZXNzKGl0ZW0ucGlkKSkgPz8gaXRlbVxyXG4gICAgICAgICAgfSBjYXRjaCB7XHJcbiAgICAgICAgICAgIC8vIFx1NTM1NVx1NEUyQVx1OEZEQlx1N0EwQlx1NTIzN1x1NjVCMFx1NTkzMVx1OEQyNVx1NEUwRFx1NUY3MVx1NTRDRFx1NjU3NFx1NUYyMFx1NTIxN1x1ODg2OFx1RkYxQVx1NEZERFx1NzU1OVx1NTM5Rlx1NjgzN1x1RkYwQ1x1NEUzQlx1NEVCQVx1OEZEOFx1ODBGRFx1NzcwQlx1NTIzMFx1NTE3Nlx1NEVENlx1OEZEQlx1N0EwQlxyXG4gICAgICAgICAgICByZXR1cm4gaXRlbVxyXG4gICAgICAgICAgfVxyXG4gICAgICAgIH0pLFxyXG4gICAgICApXHJcbiAgICAgIHJldHVybiB7XHJcbiAgICAgICAgb2s6IHRydWUsXHJcbiAgICAgICAgbGlzdDogcmVmcmVzaGVkLFxyXG4gICAgICAgIG1lc3NhZ2U6IHJlZnJlc2hlZC5sZW5ndGggPyAnJyA6ICdTbm93THVtYSBcdThGRDhcdTZDQTFcdTc3MEJcdTUyMzAgUVEgXHU4RkRCXHU3QTBCXHVGRjFBXHU1MTQ4XHU2MjhBXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU5MEEzXHU0RTJBIFFRIFx1NjI1M1x1NUYwMCcsXHJcbiAgICAgIH1cclxuICAgIH0gY2F0Y2ggKGVycm9yKSB7XHJcbiAgICAgIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogZGVzY3JpYmVQcm9jZXNzTGlzdEVycm9yKGVycm9yKSwgbGlzdDogW10gfVxyXG4gICAgfVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU4QkE5XHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU3RUQ5XHU3QkExXHU3NDA2XHU1NDU4XHU1M0QxXHU0RTAwXHU2NzYxXHU4MUVBXHU2RDRCXHU2RDg4XHU2MDZGXHVGRjFBXHU1MTQ4XHU3ODZFXHU4QkE0XHU5MTREXHU3RjZFXHU1NDhDIFNub3dMdW1hIFx1OTBGRFx1NTcyOFx1NEY0RFx1RkYwQ1x1NTE4RFx1NzZGNFx1OEZERSBPbmVCb3QgSFRUUCBcdTUzRDFcdTkwMDFcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTUzRDFcdTkwMDFcdTdFRDNcdTY3OUNcdTRFMEVcdTRFMDBcdTUzRTVcdThCRERcdThCRjRcdTY2MEVcdTMwMDJcclxuICAgKi9cclxuICBhc3luYyBmdW5jdGlvbiBzbm93bHVtYVRlc3RTZW5kKCk6IFByb21pc2U8eyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nIH0+IHtcclxuICAgIGNvbnN0IGJvdCA9IGNmZy5ib3RRUS50cmltKClcclxuICAgIGNvbnN0IG93bmVyID0gY2ZnLnVzZXJRUS50cmltKClcclxuICAgIGlmICghL15cXGR7NSwxMX0kLy50ZXN0KGJvdCkpIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogJ1x1NjczQVx1NTY2OFx1NEVCQSBRUSBcdTUzRjdcdTg5ODEgNX4xMSBcdTRGNERcdTdFQUZcdTY1NzBcdTVCNTcnIH1cclxuICAgIGlmICghL15cXGR7NSwxMX0kLy50ZXN0KG93bmVyKSkgcmV0dXJuIHsgb2s6IGZhbHNlLCBtZXNzYWdlOiAnXHU3QkExXHU3NDA2XHU1NDU4IFFRIFx1NTNGN1x1ODk4MSA1fjExIFx1NEY0RFx1N0VBRlx1NjU3MFx1NUI1NycgfVxyXG4gICAgaWYgKGJvdCA9PT0gb3duZXIpIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogJ1x1N0JBMVx1NzQwNlx1NTQ1OCBRUSBcdTUzRjdcdTU0OENcdTY3M0FcdTU2NjhcdTRFQkEgUVEgXHU1M0Y3XHU0RTBEXHU4MEZEXHU3NkY4XHU1NDBDJyB9XHJcbiAgICBjb25zdCBpbnN0OiBJbnN0YWxsSW5mbyA9IGRldGVjdEluc3RhbGwoY2ZnLnNub3dsdW1hLmRpcilcclxuICAgIGlmICghaW5zdC5pbnN0YWxsZWQpIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogaW5zdC5yZWFzb24gfVxyXG4gICAgaWYgKCEoYXdhaXQgc25vd2x1bWEucnVubmluZygpKSkgcmV0dXJuIHsgb2s6IGZhbHNlLCBtZXNzYWdlOiAnU25vd0x1bWEgXHU2Q0ExXHU1NzI4XHU4RkQwXHU4ODRDXHVGRjFBXHU1MTQ4XHU2MjhBXHU1QjgzXHU1NDJGXHU1MkE4XHU4RDc3XHU2NzY1JyB9XHJcbiAgICBjb25zdCBlbmRwb2ludCA9IHNub3dsdW1hRW5kcG9pbnQoKVxyXG4gICAgaWYgKCFlbmRwb2ludC5odHRwVXJsKSB7XHJcbiAgICAgIHJldHVybiB7XHJcbiAgICAgICAgb2s6IGZhbHNlLFxyXG4gICAgICAgIG1lc3NhZ2U6ICdTbm93THVtYSBcdTkxNERcdTdGNkVcdTkxQ0NcdTZDQTFcdThCRkJcdTUyMzAgT25lQm90IEhUVFAgXHU1NzMwXHU1NzQwXHVGRjFBXHU1NzI4IFNub3dMdW1hIFx1NjNBN1x1NTIzNlx1NTNGMFx1OTFDQ1x1N0VEOVx1NUI4M1x1NUYwMFx1NEUwMFx1NEUyQSBIVFRQIFx1NjcwRFx1NTJBMScsXHJcbiAgICAgIH1cclxuICAgIH1cclxuICAgIGxldCBqc29uOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPlxyXG4gICAgdHJ5IHtcclxuICAgICAganNvbiA9IGF3YWl0IGNhbGxBY3Rpb24oXHJcbiAgICAgICAgZW5kcG9pbnQsXHJcbiAgICAgICAgJ3NlbmRfcHJpdmF0ZV9tc2cnLFxyXG4gICAgICAgIHtcclxuICAgICAgICAgIHVzZXJfaWQ6IE51bWJlcihvd25lciksXHJcbiAgICAgICAgICBtZXNzYWdlOiAnXHUzMDEwTHVtYSBcdTgxRUFcdTZENEJcdTMwMTFcdTY1MzZcdTUyMzBcdThGRDlcdTY3NjFcdTZEODhcdTYwNkZcdThCRjRcdTY2MEVcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTVERjJcdTdFQ0ZcdTgwRkRcdTZCNjNcdTVFMzhcdTUzRDFcdTZEODhcdTYwNkZcdTRFODZcdTMwMDInLFxyXG4gICAgICAgICAgYXV0b19lc2NhcGU6IHRydWUsXHJcbiAgICAgICAgfSxcclxuICAgICAgICA1MDAwLFxyXG4gICAgICApXHJcbiAgICB9IGNhdGNoIChlcnJvcikge1xyXG4gICAgICBjb25zdCBtZXNzYWdlID0gYFx1NkNBMVx1OEZERVx1NEUwQSBRUSBcdTdGNTFcdTUxNzNcdUZGMUEke2Vycm9yIGluc3RhbmNlb2YgRXJyb3IgPyBlcnJvci5tZXNzYWdlIDogU3RyaW5nKGVycm9yKX1gXHJcbiAgICAgIGxvZy53YXJuKGBcdTgxRUFcdTZENEJcdTZEODhcdTYwNkZcdTZDQTFcdTUzRDFcdTUxRkFcdTUzQkJcdUZGMUEke21lc3NhZ2V9YClcclxuICAgICAgcmV0dXJuIHsgb2s6IGZhbHNlLCBtZXNzYWdlIH1cclxuICAgIH1cclxuICAgIGlmIChqc29uLnN0YXR1cyAhPT0gJ29rJyAmJiBqc29uLnJldGNvZGUgIT09IDApIHtcclxuICAgICAgY29uc3QgbWVzc2FnZSA9IGBcdTUzRDFcdTkwMDFcdTU5MzFcdThEMjVcdUZGMUEke2ZhaWxUZXh0KGpzb24pfWBcclxuICAgICAgbG9nLndhcm4oYFx1ODFFQVx1NkQ0Qlx1NkQ4OFx1NjA2Rlx1NkNBMVx1NTNEMVx1NTFGQVx1NTNCQlx1RkYxQSR7bWVzc2FnZX1gKVxyXG4gICAgICByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2UgfVxyXG4gICAgfVxyXG4gICAgbG9nLmluZm8oJ1x1ODFFQVx1NkQ0Qlx1NkQ4OFx1NjA2Rlx1NURGMlx1NTNEMVx1NTIzMFx1N0JBMVx1NzQwNlx1NTQ1OCBRUScpXHJcbiAgICByZXR1cm4geyBvazogdHJ1ZSwgbWVzc2FnZTogJ1x1ODFFQVx1NkQ0Qlx1NkQ4OFx1NjA2Rlx1NURGMlx1NTNEMVx1NTFGQScgfVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU5MUNEXHU3RjZFXHU2M0E3XHU1MjM2XHU1M0YwXHU1QkM2XHU3ODAxXHVGRjFBXHU1MDVDIFNub3dMdW1hIFx1MjE5MiBcdTUyMjBcdTY1RTdcdTUxRURcdTYzNkUgXHUyMTkyIFx1NzUyOFx1NjNEMlx1NEVGNlx1NzUxRlx1NjIxMFx1NzY4NFx1NjVCMFx1NUJDNlx1NzgwMVx1OTFDRFx1NTQyRlx1MzAwMlxyXG4gICAqIFx1NzUyOFx1NEU4RVx1MzAwQ1x1NEU0Qlx1NTI0RFx1NjI0Qlx1NTJBOFx1OEJCRVx1OEZDN1x1NUJDNlx1NzgwMVx1RkYwQ1x1NjNEMlx1NEVGNlx1NzY3Qlx1NEUwRFx1NEUwQVx1MzAwRFx1NzY4NFx1NjBDNVx1NTFCNVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1N0VEM1x1Njc5Q1x1NEUwRVx1NEUwMFx1NTNFNVx1OEJERFx1OEJGNFx1NjYwRVx1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIHNub3dsdW1hUmVzZXRQYXNzd29yZCgpOiBQcm9taXNlPHsgb2s6IGJvb2xlYW47IG1lc3NhZ2U6IHN0cmluZyB9PiB7XHJcbiAgICBjb25zdCByZXN1bHQgPSBhd2FpdCBzbm93bHVtYS5yZXNldFBhc3N3b3JkKClcclxuICAgIHNub3dsdW1hUnVubmluZyA9IHJlc3VsdC5vayB8fCAoYXdhaXQgc25vd2x1bWEucnVubmluZygpKVxyXG4gICAgcmV0dXJuIHJlc3VsdFxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU1NzI4XHU3Q0ZCXHU3RURGXHU2NTg3XHU0RUY2XHU3QkExXHU3NDA2XHU1NjY4XHU5MUNDXHU2MjUzXHU1RjAwXHU2NUU1XHU1RkQ3XHU2NTg3XHU0RUY2XHU1OTM5XHVGRjA4XHU0RTBEXHU1QjU4XHU1NzI4XHU1QzMxXHU1MTQ4XHU1RUZBXHU1MUZBXHU2NzY1XHVGRjA5XHUzMDAyXHJcbiAgICogXHU0RTBEXHU4MEZEXHU1RTI2IHdpbmRvd3NIaWRlXHVGRjFBTm9kZSBcdTRGMUFcdTYyOEFcdTVCODNcdTdGRkJcdThCRDFcdTYyMTAgU1RBUlRVUElORk8gXHU3Njg0IFNXX0hJREVcdUZGMENcdThENDRcdTZFOTBcdTdCQTFcdTc0MDZcdTU2NjhcdTdBOTdcdTUzRTNcdTRGMUFcdThEREZcdTc3NDBcdTg4QUJcdTk2OTBcdTg1Q0ZcdUZGMDhcdTYyNTNcdTVGMDBcdTUzNzRcdTc3MEJcdTRFMERcdTg5QzFcdUZGMDlcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTdFRDNcdTY3OUNcdTRFMEVcdTY1ODdcdTRFRjZcdTU5MzlcdThERUZcdTVGODRcdTMwMDJcclxuICAgKi9cclxuICBhc3luYyBmdW5jdGlvbiBvcGVuTG9nc0RpcigpOiBQcm9taXNlPHsgb2s6IGJvb2xlYW47IG1lc3NhZ2U6IHN0cmluZyB9PiB7XHJcbiAgICBjb25zdCBkaXIgPSBlbnN1cmVEaXIoZGF0YURpcignbG9ncycpKVxyXG4gICAgcmV0dXJuIG5ldyBQcm9taXNlKChyZXNvbHZlKSA9PiB7XHJcbiAgICAgIGNvbnN0IGNoaWxkID0gc3Bhd24oJ2V4cGxvcmVyLmV4ZScsIFtkaXJdLCB7IGRldGFjaGVkOiB0cnVlLCBzdGRpbzogJ2lnbm9yZScgfSlcclxuICAgICAgY2hpbGQub25jZSgnZXJyb3InLCAoZXJyb3I6IEVycm9yKSA9PiB7XHJcbiAgICAgICAgbG9nLndhcm4oYFx1NjI1M1x1NUYwMFx1NjVFNVx1NUZEN1x1NjU4N1x1NEVGNlx1NTkzOVx1NTkzMVx1OEQyNVx1RkYxQSR7ZXJyb3IubWVzc2FnZX1gKVxyXG4gICAgICAgIHJlc29sdmUoeyBvazogZmFsc2UsIG1lc3NhZ2U6IGBcdTYyNTNcdTRFMERcdTVGMDBcdTY1RTVcdTVGRDdcdTY1ODdcdTRFRjZcdTU5MzlcdUZGMUEke2Vycm9yLm1lc3NhZ2V9YCB9KVxyXG4gICAgICB9KVxyXG4gICAgICBjaGlsZC5vbmNlKCdzcGF3bicsICgpID0+IHtcclxuICAgICAgICBjaGlsZC51bnJlZigpXHJcbiAgICAgICAgcmVzb2x2ZSh7IG9rOiB0cnVlLCBtZXNzYWdlOiBgXHU2NUU1XHU1RkQ3XHU2NTg3XHU0RUY2XHU1OTM5XHU3NkVFXHU1RjU1XHVGRjFBJHtkaXJ9YCB9KVxyXG4gICAgICB9KVxyXG4gICAgfSlcclxuICB9XHJcblxyXG4gIHJldHVybiB7XHJcbiAgICAvKipcclxuICAgICAqIFx1NjNEMlx1NEVGNlx1ODhDNVx1OEY3RFx1NjVGNlx1OEMwM1x1NzUyOFx1RkYxQVx1NTE0OFx1NjMwOVx1OTcwMFx1NjJDOVx1OEQ3NyBTbm93THVtYVx1RkYwQ1x1NTE4RFx1NjMwOVx1OTcwMFx1ODFFQVx1NTJBOFx1NjNBNVx1NTE2NVx1NTJBOVx1NjI0Qlx1NTNGN1x1MzAwMlxyXG4gICAgICogQHJldHVybnMgXHU0RTI0XHU5ODc5XHU5MEZEXHU1QzNEXHU1MjlCXHU1MDVBXHU1QjhDXHVGRjA4XHU2MjE2XHU1OTMxXHU4RDI1XHU4QkIwXHU2NUU1XHU1RkQ3XHVGRjA5XHU1NDBFIHJlc29sdmVcdTMwMDJcclxuICAgICAqL1xyXG4gICAgc3RhcnQoKTogUHJvbWlzZTx2b2lkPiB7XHJcbiAgICAgIHJldHVybiAoYXN5bmMgKCkgPT4ge1xyXG4gICAgICAgIGlmIChjZmcuc25vd2x1bWEuYXV0b1N0YXJ0KSBhd2FpdCBhdXRvU3RhcnRTbm93THVtYSgpXHJcbiAgICAgICAgaWYgKGNmZy5hdXRvQXR0YWNoKSBhd2FpdCBhdXRvQXR0YWNoQm90KClcclxuICAgICAgfSkoKS5jYXRjaCgoZXJyb3I6IHVua25vd24pID0+IHtcclxuICAgICAgICBsb2cud2FybignXHU4MUVBXHU1MkE4XHU1NDJGXHU1MkE4IC8gXHU4MUVBXHU1MkE4XHU2M0E1XHU1MTY1XHU1MUZBXHU5NTE5XHVGRjFBJywgKGVycm9yIGFzIEVycm9yKS5tZXNzYWdlKVxyXG4gICAgICB9KVxyXG4gICAgfSxcclxuICAgIHN0b3AoKTogdm9pZCB7XHJcbiAgICAgIHNub3dsdW1hLmRpc3Bvc2UoKVxyXG4gICAgfSxcclxuICAgIHN0YXR1cyxcclxuICAgIGNvbmZpZygpOiB7IG9rOiB0cnVlOyBjb25maWc6IEx1bWFDb25maWc7IGNvbmZpZ0ZpbGU6IHN0cmluZyB9IHtcclxuICAgICAgcmV0dXJuIHsgb2s6IHRydWUsIGNvbmZpZzogY2ZnLCBjb25maWdGaWxlOiBjb25maWdGaWxlKCkgfVxyXG4gICAgfSxcclxuICAgIHNhdmUocGF0Y2g6IHVua25vd24pOiB7IG9rOiB0cnVlOyBjb25maWc6IEx1bWFDb25maWc7IHN0YXR1czogUGFuZWxTdGF0dXMgfSB7XHJcbiAgICAgIGNvbnN0IGJlZm9yZSA9IGNmZ1xyXG4gICAgICBjZmcgPSBzYXZlQ29uZmlnKG1lcmdlQ29uZmlnKGNmZywgcGF0Y2gpKVxyXG4gICAgICBzeW5jU2VjcmV0cygpXHJcbiAgICAgIGNvbnN0IGNoYW5nZXMgPSBkZXNjcmliZUNvbmZpZ0NoYW5nZXMoYmVmb3JlLCBjZmcpXHJcbiAgICAgIGxvZy5pbmZvKGNoYW5nZXMgPyBgXHU5MTREXHU3RjZFXHU1REYyXHU0RkREXHU1QjU4XHVGRjFBJHtjaGFuZ2VzfWAgOiAnXHU5MTREXHU3RjZFXHU1REYyXHU0RkREXHU1QjU4XHVGRjFBXHU2Q0ExXHU2NzA5XHU1M0Q4XHU1MzE2JylcclxuICAgICAgcmV0dXJuIHsgb2s6IHRydWUsIGNvbmZpZzogY2ZnLCBzdGF0dXM6IHN0YXR1cygpIH1cclxuICAgIH0sXHJcbiAgICBsb2dzKGxpbWl0ID0gMjAwKTogeyBvazogdHJ1ZTsgbG9nczogTG9nRW50cnlbXSB9IHtcclxuICAgICAgcmV0dXJuIHsgb2s6IHRydWUsIGxvZ3M6IGxvZ2dlci5yZWNlbnQobGltaXQpIH1cclxuICAgIH0sXHJcbiAgICByZXNldCgpOiB7IG9rOiB0cnVlOyBjb25maWc6IEx1bWFDb25maWc7IHN0YXR1czogUGFuZWxTdGF0dXMgfSB7XHJcbiAgICAgIC8vIFx1NTE0OFx1NkUwNVx1NEYxQVx1OEJERFx1N0YxM1x1NUI1OFx1RkYwQ1x1OTA3Rlx1NTE0RFx1OTFDRFx1N0Y2RVx1NTQwRVx1OEZEOFx1NjYzRVx1NzkzQVx1NjVFN1x1NzY4NFx1NjNBNVx1NTE2NVx1N0VEM1x1OEJCQSAvIFx1NjYzNVx1NzlGMCAvIFx1NzY3Qlx1NUY1NSB0b2tlblxyXG4gICAgICBzbm93bHVtYS5yZXNldCgpXHJcbiAgICAgIHNub3dsdW1hUnVubmluZyA9IGZhbHNlXHJcbiAgICAgIHRyeSB7XHJcbiAgICAgICAgcm1TeW5jKGRhdGFEaXIoKSwgeyByZWN1cnNpdmU6IHRydWUsIGZvcmNlOiB0cnVlIH0pXHJcbiAgICAgIH0gY2F0Y2ggKGVycm9yKSB7XHJcbiAgICAgICAgbG9nLndhcm4oYFx1NTIyMFx1OTY2NFx1NjNEMlx1NEVGNlx1NjU3MFx1NjM2RVx1NzZFRVx1NUY1NVx1NTkzMVx1OEQyNVx1RkYxQSR7KGVycm9yIGFzIEVycm9yKS5tZXNzYWdlfWApXHJcbiAgICAgIH1cclxuICAgICAgbG9nZ2VyLmNsZWFyKClcclxuICAgICAgY2ZnID0gbG9hZENvbmZpZygpXHJcbiAgICAgIGxvZy5pbmZvKCdcdTVERjJcdTZFMDVcdTdBN0FcdTYzRDJcdTRFRjZcdTY1NzBcdTYzNkVcdUZGMUFcdTkxNERcdTdGNkVcdTU0OENcdTY1RTVcdTVGRDdcdTU2REVcdTUyMzBcdTUyMURcdTU5Q0JcdTcyQjZcdTYwMDEnKVxyXG4gICAgICByZXR1cm4geyBvazogdHJ1ZSwgY29uZmlnOiBjZmcsIHN0YXR1czogc3RhdHVzKCkgfVxyXG4gICAgfSxcclxuICAgIG9wZW5Mb2dzRGlyLFxyXG4gICAgY2hlY2tEaXIoZGlyOiBzdHJpbmcpOiB7IG9rOiB0cnVlOyBpbnN0YWxsZWQ6IGJvb2xlYW47IHJlYXNvbjogc3RyaW5nOyB2ZXJzaW9uOiBzdHJpbmcgfSB7XHJcbiAgICAgIGNvbnN0IGluc3Q6IEluc3RhbGxJbmZvID0gZGV0ZWN0SW5zdGFsbCh0eXBlb2YgZGlyID09PSAnc3RyaW5nJyA/IGRpciA6ICcnKVxyXG4gICAgICByZXR1cm4geyBvazogdHJ1ZSwgaW5zdGFsbGVkOiBpbnN0Lmluc3RhbGxlZCwgcmVhc29uOiBpbnN0LnJlYXNvbiwgdmVyc2lvbjogaW5zdC52ZXJzaW9uIH1cclxuICAgIH0sXHJcbiAgICBzbm93bHVtYVN0YXJ0LFxyXG4gICAgc25vd2x1bWFBdHRhY2gsXHJcbiAgICBzbm93bHVtYVVubG9hZCxcclxuICAgIHNub3dsdW1hUHJvY2Vzc2VzLFxyXG4gICAgc25vd2x1bWFUZXN0U2VuZCxcclxuICAgIHNub3dsdW1hUmVzZXRQYXNzd29yZCxcclxuICAgIHNub3dsdW1hUGFzc3dvcmQoKTogeyBvazogdHJ1ZTsgcGFzc3dvcmQ6IHN0cmluZzsgYXV0bzogYm9vbGVhbiB9IHtcclxuICAgICAgcmV0dXJuIHsgb2s6IHRydWUsIHBhc3N3b3JkOiBzbm93bHVtYS5wYXNzd29yZCgpLCBhdXRvOiBjZmcuc25vd2x1bWEucGFzc3dvcmRBdXRvIH1cclxuICAgIH0sXHJcbiAgICBlbmRwb2ludCgpOiBEZXRlY3RlZEVuZHBvaW50IHtcclxuICAgICAgcmV0dXJuIHNub3dsdW1hRW5kcG9pbnQoKVxyXG4gICAgfSxcclxuICB9XHJcbn1cclxuIiwgIi8vIEx1bWEgXHUwMEI3IFx1OTE0RFx1N0Y2RVx1OEJGQlx1NTE5OVx1RkYxQVx1OUVEOFx1OEJBNFx1NTAzQ1x1MzAwMVx1N0M3Qlx1NTc4Qlx1NjUzNlx1N0E4NFx1MzAwMVx1NTQwOFx1NUU3Nlx1OTc2Mlx1Njc3Rlx1NjNEMFx1NEVBNFx1NzY4NFx1ODg2NVx1NEUwMVx1MzAwMlxyXG4vL1xyXG4vLyBcdTRFMERcdTUwNUEgem9kXHVGRjFBXHU1QjU3XHU2QkI1XHU1QzMxXHU5MEEzXHU0RTQ4XHU1MUUwXHU0RTJBXHVGRjBDXHU2MjRCXHU1MTk5XHU2NTM2XHU3QTg0XHU1MUZEXHU2NTcwXHU1REYyXHU3RUNGXHU1OTFGXHU3NTI4XHVGRjBDXHU0RTVGXHU5MDdGXHU1MTREXHU1RjE1XHU1MTY1XHU4RkQwXHU4ODRDXHU2NUY2XHU0RjlEXHU4RDU2XHUzMDAyXHJcbi8vIFx1OTE0RFx1N0Y2RVx1ODQzRFx1NTcyOCB+Ly5kc2gvcGx1Z2lucy1kYXRhL2x1bWEvY29uZmlnLmpzb25cdUZGMENcdTk3NjJcdTY3N0ZcdTUzRUZcdTRFRTVcdTkwMUFcdThGQzcgL2x1bWEvYXBpL2NvbmZpZyBcdTY1MzlcdTMwMDJcclxuXHJcbmltcG9ydCB7IGNvbmZpZ0ZpbGUsIHJlYWRKc29uLCB3cml0ZUpzb24gfSBmcm9tICcuL3N0b3JlLmpzJ1xyXG5cclxuLyoqIFNub3dMdW1hIFx1NzZGOFx1NTE3M1x1NzY4NFx1OTE0RFx1N0Y2RVx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIFNub3dMdW1hQ29uZmlnIHtcclxuICAvKiogXHU0RTNCXHU0RUJBXHU4MUVBXHU1REYxXHU4OUUzXHU1MzhCXHU1MUZBXHU2NzY1XHU3Njg0IFNub3dMdW1hIFx1NzZFRVx1NUY1NVx1RkYxQlx1N0E3QSA9IFx1OEZEOFx1NkNBMVx1NTg2Qlx1MzAwMiAqL1xyXG4gIGRpcjogc3RyaW5nXHJcbiAgLyoqIFx1NjNEMlx1NEVGNlx1ODhDNVx1OEY3RFx1RkYwOD0gXHU1NDJGXHU1MkE4IERTSFx1RkYwOVx1NjVGNlx1OTg3QVx1NjI0Qlx1NTQyRlx1NTJBOCBTbm93THVtYVx1RkYxQlx1OTc2Mlx1Njc3Rlx1NEUwQVx1NzY4NFx1NUYwMFx1NTE3M1x1RkYwQ1x1OUVEOFx1OEJBNFx1NTE3M1x1MzAwMiAqL1xyXG4gIGF1dG9TdGFydDogYm9vbGVhblxyXG4gIC8qKiBTbm93THVtYSBcdTYzQTdcdTUyMzZcdTUzRjBcdUZGMDhXZWJVSVx1RkYwOVx1N0FFRlx1NTNFM1x1RkYxQVx1OEMwM1x1NUI4M1x1NzY4NFx1N0JBMVx1NzQwNlx1NjNBNVx1NTNFM1x1ODk4MVx1NzUyOFx1RkYwQ1x1OUVEOFx1OEJBNCA1MDk5XHUzMDAyICovXHJcbiAgd2VidWlQb3J0OiBudW1iZXJcclxuICAvKiogXHU2M0E3XHU1MjM2XHU1M0YwXHU1QkM2XHU3ODAxXHVGRjFBXHU2M0QyXHU0RUY2XHU4MUVBXHU1MkE4XHU3NTFGXHU2MjEwXHU1RTc2XHU0RkREXHU1QjU4XHVGRjBDXHU3NTI4XHU2NzY1XHU3NjdCXHU1RjU1XHU1QjgzXHU3Njg0XHU3QkExXHU3NDA2XHU2M0E1XHU1M0UzXHVGRjA4XHU2M0E1XHU1MTY1XHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHUzMDAxXHU1NDBDXHU2MTBGXHU1MzRGXHU4QkFFXHVGRjA5XHUzMDAyICovXHJcbiAgd2VidWlQYXNzd29yZDogc3RyaW5nXHJcbiAgLyoqIFx1NUJDNlx1NzgwMVx1NjYyRlx1NjNEMlx1NEVGNlx1ODFFQVx1NTJBOFx1NzUxRlx1NjIxMFx1NzY4NFx1RkYwOFx1OTc2Mlx1Njc3Rlx1NTNFRlx1NEVFNVx1NjYzRVx1NzkzQVx1NTFGQVx1Njc2NVx1RkYwQ1x1NEUzQlx1NEVCQVx1ODFFQVx1NURGMVx1OEJCRVx1NzY4NFx1NTIxOVx1NjYzRVx1NzkzQVx1NEUzQVx1N0E3QVx1RkYwOVx1MzAwMiAqL1xyXG4gIHBhc3N3b3JkQXV0bzogYm9vbGVhblxyXG59XHJcblxyXG4vKiogXHU2M0QyXHU0RUY2XHU1MTY4XHU5MEU4XHU5MTREXHU3RjZFXHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgTHVtYUNvbmZpZyB7XHJcbiAgLyoqIFx1NjczQVx1NTY2OFx1NEVCQSBRUSBcdTUzRjdcdUZGMUJcdTc1MjhcdTY3NjVcdTU3MjggU25vd0x1bWEgXHU5MUNDXHU4QkE0XHU1MUZBXHU4QkU1XHU2Q0U4XHU1MTY1XHU1NEVBXHU0RTJBIFFRIFx1OEZEQlx1N0EwQlx1MzAwMiAqL1xyXG4gIGJvdFFROiBzdHJpbmdcclxuICAvKiogXHU0RTNCXHU0RUJBIFFRIFx1NTNGN1x1RkYxQlx1Njc0M1x1OTY1MFx1NTIyNFx1NjVBRFx1NzUyOFx1RkYwQ1x1NjNEMlx1NEVGNlx1NTNFQVx1NjcwRFx1NTJBMVx1OEZEOVx1NEUyQVx1NTNGN1x1MzAwMiAqL1xyXG4gIHVzZXJRUTogc3RyaW5nXHJcbiAgLyoqIFx1NjNEMlx1NEVGNlx1ODhDNVx1OEY3RFx1RkYwOD0gXHU1NDJGXHU1MkE4IERTSFx1RkYwOVx1NjVGNlx1NzUyOFx1NURGMlx1NEZERFx1NUI1OFx1NzY4NFx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1ODFFQVx1NTJBOFx1NjNBNVx1NTE2NVx1RkYxQlx1OTc2Mlx1Njc3Rlx1NUYwMFx1NTE3M1x1RkYwQ1x1OUVEOFx1OEJBNFx1NTE3M1x1MzAwMiAqL1xyXG4gIGF1dG9BdHRhY2g6IGJvb2xlYW5cclxuICBzbm93bHVtYTogU25vd0x1bWFDb25maWdcclxufVxyXG5cclxuLyoqIFx1OUVEOFx1OEJBNFx1OTE0RFx1N0Y2RVx1RkYxQVx1NTE2OFx1OTBFOFx1NEUzQVx1N0E3QVx1MzAwMlx1N0E3QVx1NzZFRVx1NUY1NSA9IFx1NkNBMVx1ODhDNSBTbm93THVtYVx1MzAwMiAqL1xyXG5leHBvcnQgY29uc3QgREVGQVVMVF9DT05GSUc6IEx1bWFDb25maWcgPSB7XHJcbiAgYm90UVE6ICcnLFxyXG4gIHVzZXJRUTogJycsXHJcbiAgYXV0b0F0dGFjaDogZmFsc2UsXHJcbiAgc25vd2x1bWE6IHsgZGlyOiAnJywgYXV0b1N0YXJ0OiBmYWxzZSwgd2VidWlQb3J0OiA1MDk5LCB3ZWJ1aVBhc3N3b3JkOiAnJywgcGFzc3dvcmRBdXRvOiBmYWxzZSB9LFxyXG59XHJcblxyXG4vKipcclxuICogXHU2MjhBXHU2NzJBXHU3N0U1XHU1MDNDXHU2NTM2XHU3QTg0XHU2MjEwXHU1QjU3XHU3QjI2XHU0RTMyXHVGRjA4XHU1M0JCXHU2Mzg5XHU5OTk2XHU1QzNFXHU3QTdBXHU3NjdEXHVGRjA5XHVGRjBDXHU5NzVFXHU1QjU3XHU3QjI2XHU0RTMyXHU0RTAwXHU1RjhCXHU1RjUzXHU3QTdBXHUzMDAyXHJcbiAqIEBwYXJhbSB2YWx1ZSBcdTU5MTZcdTkwRThcdTRGMjBcdThGREJcdTY3NjVcdTc2ODRcdTUwM0NcdTMwMDJcclxuICogQHJldHVybnMgXHU2NTM2XHU3QTg0XHU1NDBFXHU3Njg0XHU1QjU3XHU3QjI2XHU0RTMyXHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiBhc1N0cmluZyh2YWx1ZTogdW5rbm93bik6IHN0cmluZyB7XHJcbiAgcmV0dXJuIHR5cGVvZiB2YWx1ZSA9PT0gJ3N0cmluZycgPyB2YWx1ZS50cmltKCkgOiAnJ1xyXG59XHJcblxyXG4vKipcclxuICogXHU2MjhBXHU2NzJBXHU3N0U1XHU1MDNDXHU2NTM2XHU3QTg0XHU2MjEwXHU1RTAzXHU1QzE0XHVGRjA4XHU1M0VBXHU2NzA5XHU3NzFGXHU2QjYzXHU3Njg0IHRydWUgLyBmYWxzZSBcdTYyNERcdTdCOTdcdTY1NzBcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIHZhbHVlIFx1NTkxNlx1OTBFOFx1NEYyMFx1OEZEQlx1Njc2NVx1NzY4NFx1NTAzQ1x1MzAwMlxyXG4gKiBAcGFyYW0gZmFsbGJhY2sgXHU0RTBEXHU2NjJGXHU1RTAzXHU1QzE0XHU2NUY2XHU3NTI4XHU3Njg0XHU5RUQ4XHU4QkE0XHU1MDNDXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NjUzNlx1N0E4NFx1NTQwRVx1NzY4NFx1NUUwM1x1NUMxNFx1MzAwMlxyXG4gKi9cclxuZnVuY3Rpb24gYXNCb29sZWFuKHZhbHVlOiB1bmtub3duLCBmYWxsYmFjazogYm9vbGVhbik6IGJvb2xlYW4ge1xyXG4gIHJldHVybiB0eXBlb2YgdmFsdWUgPT09ICdib29sZWFuJyA/IHZhbHVlIDogZmFsbGJhY2tcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NjI4QVx1NjcyQVx1NzdFNVx1NTAzQ1x1NjUzNlx1N0E4NFx1NjIxMFx1NTQwOFx1NkNENVx1N0FFRlx1NTNFM1x1NTNGN1x1RkYwODFcdTIwMTM2NTUzNVx1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gdmFsdWUgXHU1OTE2XHU5MEU4XHU0RjIwXHU4RkRCXHU2NzY1XHU3Njg0XHU1MDNDXHVGRjA4XHU2NTcwXHU1QjU3XHU2MjE2XHU2NTcwXHU1QjU3XHU1QjU3XHU3QjI2XHU0RTMyXHVGRjA5XHUzMDAyXHJcbiAqIEBwYXJhbSBmYWxsYmFjayBcdTRFMERcdTU0MDhcdTZDRDVcdTY1RjZcdTc1MjhcdTc2ODRcdTlFRDhcdThCQTRcdTdBRUZcdTUzRTNcdTMwMDJcclxuICogQHJldHVybnMgXHU2NTM2XHU3QTg0XHU1NDBFXHU3Njg0XHU3QUVGXHU1M0UzXHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiBhc1BvcnQodmFsdWU6IHVua25vd24sIGZhbGxiYWNrOiBudW1iZXIpOiBudW1iZXIge1xyXG4gIGNvbnN0IHBhcnNlZCA9IHR5cGVvZiB2YWx1ZSA9PT0gJ251bWJlcicgPyB2YWx1ZSA6IHR5cGVvZiB2YWx1ZSA9PT0gJ3N0cmluZycgPyBOdW1iZXIodmFsdWUpIDogTnVtYmVyLk5hTlxyXG4gIHJldHVybiBOdW1iZXIuaXNJbnRlZ2VyKHBhcnNlZCkgJiYgcGFyc2VkID4gMCAmJiBwYXJzZWQgPCA2NTUzNiA/IHBhcnNlZCA6IGZhbGxiYWNrXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTYyOEFcdTU5MTZcdTkwRThcdTY1NzBcdTYzNkVcdTY1MzZcdTdBODRcdTYyMTBcdTkxNERcdTdGNkVcdTVCRjlcdThDNjFcdUZGMENcdTdGM0FcdTVCNTdcdTZCQjVcdTU4NkJcdTlFRDhcdThCQTRcdTUwM0NcdTMwMDJcclxuICogXHU3NTI4XHU0RThFXHUzMDBDXHU4QkZCXHU2NTg3XHU0RUY2XHUzMDBEXHU1NDhDXHUzMDBDXHU4QkZCXHU5NzYyXHU2NzdGXHU2M0QwXHU0RUE0XHU3Njg0IEpTT05cdTMwMERcdTRFMjRcdTU5MDRcdTMwMDJcclxuICogQHBhcmFtIHJhdyBcdTY3MkFcdTc3RTVcdTdFRDNcdTY3ODRcdTMwMDJcclxuICogQHJldHVybnMgXHU1QjhDXHU2NTc0XHU5MTREXHU3RjZFXHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gbm9ybWFsaXplQ29uZmlnKHJhdzogdW5rbm93bik6IEx1bWFDb25maWcge1xyXG4gIGNvbnN0IHNyYyA9IChyYXcgJiYgdHlwZW9mIHJhdyA9PT0gJ29iamVjdCcgPyByYXcgOiB7fSkgYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj5cclxuICBjb25zdCBzbm93bHVtYSA9IChzcmMuc25vd2x1bWEgJiYgdHlwZW9mIHNyYy5zbm93bHVtYSA9PT0gJ29iamVjdCcgPyBzcmMuc25vd2x1bWEgOiB7fSkgYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj5cclxuICBjb25zdCBhdXRvU3RhcnQgPSBhc0Jvb2xlYW4oc25vd2x1bWEuYXV0b1N0YXJ0LCBERUZBVUxUX0NPTkZJRy5zbm93bHVtYS5hdXRvU3RhcnQpXHJcbiAgcmV0dXJuIHtcclxuICAgIGJvdFFROiBhc1N0cmluZyhzcmMuYm90UVEpLFxyXG4gICAgdXNlclFROiBhc1N0cmluZyhzcmMudXNlclFRKSxcclxuICAgIC8vIFx1ODFFQVx1NTJBOFx1NjNBNVx1NTE2NVx1NEY5RFx1OEQ1NiBTbm93THVtYSBcdTU3MjhcdThGRDBcdTg4NENcdUZGMUFcdTZDQTFcdTVGMDBcdTgxRUFcdTUyQThcdTU0MkZcdTUyQThcdTY1RjZcdThGRDlcdTRFMkFcdTVGMDBcdTUxNzNcdTZDQTFcdTY3MDlcdTYxMEZcdTRFNDlcdUZGMENcdTdFREZcdTRFMDBcdTY1MzZcdTYyMTAgZmFsc2VcclxuICAgIGF1dG9BdHRhY2g6IGF1dG9TdGFydCA/IGFzQm9vbGVhbihzcmMuYXV0b0F0dGFjaCwgREVGQVVMVF9DT05GSUcuYXV0b0F0dGFjaCkgOiBmYWxzZSxcclxuICAgIHNub3dsdW1hOiB7XHJcbiAgICAgIGRpcjogYXNTdHJpbmcoc25vd2x1bWEuZGlyKSxcclxuICAgICAgYXV0b1N0YXJ0LFxyXG4gICAgICB3ZWJ1aVBvcnQ6IGFzUG9ydChzbm93bHVtYS53ZWJ1aVBvcnQsIERFRkFVTFRfQ09ORklHLnNub3dsdW1hLndlYnVpUG9ydCksXHJcbiAgICAgIHdlYnVpUGFzc3dvcmQ6IGFzU3RyaW5nKHNub3dsdW1hLndlYnVpUGFzc3dvcmQpLFxyXG4gICAgICBwYXNzd29yZEF1dG86IGFzQm9vbGVhbihzbm93bHVtYS5wYXNzd29yZEF1dG8sIERFRkFVTFRfQ09ORklHLnNub3dsdW1hLnBhc3N3b3JkQXV0byksXHJcbiAgICB9LFxyXG4gIH1cclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NzUyOFx1OTc2Mlx1Njc3Rlx1NjNEMFx1NEVBNFx1NzY4NFx1ODg2NVx1NEUwMVx1ODk4Nlx1NzZENlx1NzNCMFx1NjcwOVx1OTE0RFx1N0Y2RVx1RkYxQVx1NTNFQVx1OEJBNFx1NTFGQVx1NzNCMFx1NEUxNFx1NjYyRlx1NUI1N1x1N0IyNlx1NEUzMlx1NzY4NFx1NUI1N1x1NkJCNVx1RkYwQ1x1NTE3Nlx1NEY1OVx1NEZERFx1NjMwMVx1NTM5Rlx1NTAzQ1x1MzAwMlxyXG4gKiBAcGFyYW0gYmFzZSBcdTczQjBcdTY3MDlcdTkxNERcdTdGNkVcdTMwMDJcclxuICogQHBhcmFtIHBhdGNoIFx1OTc2Mlx1Njc3Rlx1NjNEMFx1NEVBNFx1NzY4NFx1NjcyQVx1NzdFNVx1N0VEM1x1Njc4NFx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTU0MDhcdTVFNzZcdTU0MEVcdTc2ODRcdTY1QjBcdTkxNERcdTdGNkVcdUZGMDhcdTRFMERcdTUxOTlcdTc2RDhcdUZGMDlcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBtZXJnZUNvbmZpZyhiYXNlOiBMdW1hQ29uZmlnLCBwYXRjaDogdW5rbm93bik6IEx1bWFDb25maWcge1xyXG4gIGNvbnN0IHNyYyA9IChwYXRjaCAmJiB0eXBlb2YgcGF0Y2ggPT09ICdvYmplY3QnID8gcGF0Y2ggOiB7fSkgYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj5cclxuICBjb25zdCBwaWNrID0gKG9iajogUmVjb3JkPHN0cmluZywgdW5rbm93bj4sIGtleTogc3RyaW5nLCBmYWxsYmFjazogc3RyaW5nKTogc3RyaW5nID0+IHtcclxuICAgIGNvbnN0IHZhbHVlID0gb2JqW2tleV1cclxuICAgIHJldHVybiB0eXBlb2YgdmFsdWUgPT09ICdzdHJpbmcnID8gdmFsdWUudHJpbSgpIDogZmFsbGJhY2tcclxuICB9XHJcbiAgY29uc3QgcGlja0Jvb2xlYW4gPSAob2JqOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiwga2V5OiBzdHJpbmcsIGZhbGxiYWNrOiBib29sZWFuKTogYm9vbGVhbiA9PiB7XHJcbiAgICBjb25zdCB2YWx1ZSA9IG9ialtrZXldXHJcbiAgICByZXR1cm4gdHlwZW9mIHZhbHVlID09PSAnYm9vbGVhbicgPyB2YWx1ZSA6IGZhbGxiYWNrXHJcbiAgfVxyXG4gIGNvbnN0IHBpY2tQb3J0ID0gKG9iajogUmVjb3JkPHN0cmluZywgdW5rbm93bj4sIGtleTogc3RyaW5nLCBmYWxsYmFjazogbnVtYmVyKTogbnVtYmVyID0+IHtcclxuICAgIHJldHVybiBhc1BvcnQob2JqW2tleV0sIGZhbGxiYWNrKVxyXG4gIH1cclxuICBjb25zdCBzbm93bHVtYSA9IChzcmMuc25vd2x1bWEgJiYgdHlwZW9mIHNyYy5zbm93bHVtYSA9PT0gJ29iamVjdCcgPyBzcmMuc25vd2x1bWEgOiB7fSkgYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj5cclxuICBjb25zdCBhdXRvU3RhcnQgPSBwaWNrQm9vbGVhbihzbm93bHVtYSwgJ2F1dG9TdGFydCcsIGJhc2Uuc25vd2x1bWEuYXV0b1N0YXJ0KVxyXG4gIHJldHVybiB7XHJcbiAgICBib3RRUTogcGljayhzcmMsICdib3RRUScsIGJhc2UuYm90UVEpLFxyXG4gICAgdXNlclFROiBwaWNrKHNyYywgJ3VzZXJRUScsIGJhc2UudXNlclFRKSxcclxuICAgIC8vIFx1ODFFQVx1NTJBOFx1NjNBNVx1NTE2NVx1NEY5RFx1OEQ1NiBTbm93THVtYSBcdTU3MjhcdThGRDBcdTg4NENcdUZGMUFcdTZDQTFcdTVGMDBcdTgxRUFcdTUyQThcdTU0MkZcdTUyQThcdTY1RjZcdThGRDlcdTRFMkFcdTVGMDBcdTUxNzNcdTZDQTFcdTY3MDlcdTYxMEZcdTRFNDlcdUZGMENcdTdFREZcdTRFMDBcdTY1MzZcdTYyMTAgZmFsc2VcclxuICAgIGF1dG9BdHRhY2g6IGF1dG9TdGFydCA/IHBpY2tCb29sZWFuKHNyYywgJ2F1dG9BdHRhY2gnLCBiYXNlLmF1dG9BdHRhY2gpIDogZmFsc2UsXHJcbiAgICBzbm93bHVtYToge1xyXG4gICAgICBkaXI6IHBpY2soc25vd2x1bWEsICdkaXInLCBiYXNlLnNub3dsdW1hLmRpciksXHJcbiAgICAgIGF1dG9TdGFydCxcclxuICAgICAgd2VidWlQb3J0OiBwaWNrUG9ydChzbm93bHVtYSwgJ3dlYnVpUG9ydCcsIGJhc2Uuc25vd2x1bWEud2VidWlQb3J0KSxcclxuICAgICAgd2VidWlQYXNzd29yZDogcGljayhzbm93bHVtYSwgJ3dlYnVpUGFzc3dvcmQnLCBiYXNlLnNub3dsdW1hLndlYnVpUGFzc3dvcmQpLFxyXG4gICAgICBwYXNzd29yZEF1dG86IHBpY2tCb29sZWFuKHNub3dsdW1hLCAncGFzc3dvcmRBdXRvJywgYmFzZS5zbm93bHVtYS5wYXNzd29yZEF1dG8pLFxyXG4gICAgfSxcclxuICB9XHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdThCRkJcdTkxNERcdTdGNkVcdUZGMUFcdTY1ODdcdTRFRjZcdTRFMERcdTVCNThcdTU3MjhcdTYyMTZcdTVCNTdcdTZCQjVcdTU3NEZcdTRFODZcdTkwRkRcdTkwMDBcdTU2REVcdTlFRDhcdThCQTRcdTUwM0NcdTMwMDJcclxuICogQHJldHVybnMgXHU1QjhDXHU2NTc0XHU5MTREXHU3RjZFXHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gbG9hZENvbmZpZygpOiBMdW1hQ29uZmlnIHtcclxuICByZXR1cm4gbm9ybWFsaXplQ29uZmlnKHJlYWRKc29uPHVua25vd24+KGNvbmZpZ0ZpbGUoKSwgREVGQVVMVF9DT05GSUcpKVxyXG59XHJcblxyXG4vKipcclxuICogXHU1MTk5XHU5MTREXHU3RjZFXHVGRjFBXHU1MTQ4XHU2NTM2XHU3QTg0XHU1MThEXHU4NDNEXHU3NkQ4XHVGRjBDXHU0RkREXHU4QkMxXHU3OEMxXHU3NkQ4XHU0RTBBXHU2QzM4XHU4RkRDXHU2NjJGXHU1QjhDXHU2NTc0XHU3RUQzXHU2Nzg0XHUzMDAyXHJcbiAqIEBwYXJhbSBuZXh0IFx1NUY4NVx1NEZERFx1NUI1OFx1NzY4NFx1OTE0RFx1N0Y2RVx1RkYwOFx1NTNFRlx1NEVFNVx1NjYyRlx1NEVGQlx1NjEwRlx1N0VEM1x1Njc4NFx1RkYwOVx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTVCOUVcdTk2NDVcdTUxOTlcdThGREJcdTUzQkJcdTc2ODRcdTkxNERcdTdGNkVcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBzYXZlQ29uZmlnKG5leHQ6IHVua25vd24pOiBMdW1hQ29uZmlnIHtcclxuICBjb25zdCBjb25maWcgPSBub3JtYWxpemVDb25maWcobmV4dClcclxuICB3cml0ZUpzb24oY29uZmlnRmlsZSgpLCBjb25maWcpXHJcbiAgcmV0dXJuIGNvbmZpZ1xyXG59XHJcbiIsICIvLyBMdW1hIFx1MDBCNyBPbmVCb3QgdjExIEhUVFAgXHU1MkE4XHU0RjVDXHVGRjFBXHU3NkY0XHU4RkRFIFNub3dMdW1hIFx1NzY4NCBIVFRQIFx1NjNBNVx1NTNFM1x1NTNEMVx1NkQ4OFx1NjA2Rlx1MzAwMlxyXG4vL1xyXG4vLyBcdThGRDlcdTkxQ0NcdTRFMERcdTVFRkEgV2ViU29ja2V0IFx1OEZERVx1NjNBNVx1RkYwOFx1NEU4Qlx1NEVGNlx1OEJBMlx1OTYwNVx1OEZEOFx1NkNBMVx1OTFDRFx1NTE5OVx1RkYwOVx1RkYwQ1x1NTNFQVx1NTA1QVx1MzAwQ1x1OEMwM1x1NEUwMFx1NkIyMVx1NTJBOFx1NEY1Q1x1MzAwMVx1NzcwQlx1OEZENFx1NTZERVx1NTAzQ1x1MzAwRFx1OEZEOVx1NEUwMFx1NEVGNlx1NEU4Qlx1MzAwMlxyXG4vLyBcdTU3MzBcdTU3NDBcdTRFMEUgdG9rZW4gXHU2NzY1XHU4MUVBIFNub3dMdW1hIFx1NzY4NFx1OTE0RFx1N0Y2RVx1RkYwOFx1ODlDMSBzbm93bHVtYS9kZXRlY3QudHMgXHU3Njg0IHJlYWRPbmVCb3RFbmRwb2ludFx1RkYwOVx1MzAwMlxyXG5cclxuaW1wb3J0IHR5cGUgeyBPbmVCb3RFbmRwb2ludCB9IGZyb20gJy4vdHlwZXMuanMnXHJcblxyXG4vKipcclxuICogXHU4QzAzXHU0RTAwXHU2QjIxIE9uZUJvdCBIVFRQIFx1NTJBOFx1NEY1Q1x1MzAwMlxyXG4gKiBAcGFyYW0gZW5kcG9pbnQgXHU3RjUxXHU1MTczXHU1NzMwXHU1NzQwXHVGRjA4XHU1RkM1XHU5ODdCXHU2NzA5IGh0dHBVcmxcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIGFjdGlvbiBcdTUyQThcdTRGNUNcdTU0MERcdUZGMENcdTRGOEJcdTU5ODIgc2VuZF9wcml2YXRlX21zZ1x1MzAwMlxyXG4gKiBAcGFyYW0gcGF5bG9hZCBcdTUyQThcdTRGNUNcdTUzQzJcdTY1NzBcdTMwMDJcclxuICogQHBhcmFtIHRpbWVvdXRNcyBcdThEODVcdTY1RjZcdUZGMDhcdTZCRUJcdTc5RDJcdUZGMDlcdTMwMDJcclxuICogQHJldHVybnMgXHU3RjUxXHU1MTczXHU4RkQ0XHU1NkRFXHU3Njg0IEpTT05cdUZGMUJcdThGREVcdTRFMERcdTRFMEEgLyBcdTRFMERcdTY2MkYgSlNPTiBcdTY1RjZcdTYyOUJcdTk1MTlcdTMwMDJcclxuICovXHJcbmV4cG9ydCBhc3luYyBmdW5jdGlvbiBjYWxsQWN0aW9uKFxyXG4gIGVuZHBvaW50OiBPbmVCb3RFbmRwb2ludCxcclxuICBhY3Rpb246IHN0cmluZyxcclxuICBwYXlsb2FkOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPixcclxuICB0aW1lb3V0TXM6IG51bWJlcixcclxuKTogUHJvbWlzZTxSZWNvcmQ8c3RyaW5nLCB1bmtub3duPj4ge1xyXG4gIGNvbnN0IGhlYWRlcnM6IFJlY29yZDxzdHJpbmcsIHN0cmluZz4gPSB7ICdjb250ZW50LXR5cGUnOiAnYXBwbGljYXRpb24vanNvbicgfVxyXG4gIGlmIChlbmRwb2ludC5odHRwVG9rZW4pIGhlYWRlcnMuYXV0aG9yaXphdGlvbiA9IGBCZWFyZXIgJHtlbmRwb2ludC5odHRwVG9rZW59YFxyXG4gIGNvbnN0IHJlc3BvbnNlID0gYXdhaXQgZmV0Y2goYCR7ZW5kcG9pbnQuaHR0cFVybC5yZXBsYWNlKC9cXC8rJC8sICcnKX0vJHthY3Rpb259YCwge1xyXG4gICAgbWV0aG9kOiAnUE9TVCcsXHJcbiAgICBoZWFkZXJzLFxyXG4gICAgYm9keTogSlNPTi5zdHJpbmdpZnkocGF5bG9hZCksXHJcbiAgICBzaWduYWw6IEFib3J0U2lnbmFsLnRpbWVvdXQodGltZW91dE1zKSxcclxuICB9KVxyXG4gIGNvbnN0IHRleHQgPSBhd2FpdCByZXNwb25zZS50ZXh0KClcclxuICB0cnkge1xyXG4gICAgY29uc3QganNvbiA9IEpTT04ucGFyc2UodGV4dCkgYXMgdW5rbm93blxyXG4gICAgcmV0dXJuIGpzb24gJiYgdHlwZW9mIGpzb24gPT09ICdvYmplY3QnID8gKGpzb24gYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj4pIDoge31cclxuICB9IGNhdGNoIHtcclxuICAgIHRocm93IG5ldyBFcnJvcihgSFRUUCAke3Jlc3BvbnNlLnN0YXR1c31cdUZGMUFcdTdGNTFcdTUxNzNcdThGRDRcdTU2REVcdTc2ODRcdTRFMERcdTY2MkYgSlNPTmApXHJcbiAgfVxyXG59XHJcblxyXG4vKipcclxuICogXHU1M0Q2XHU3RjUxXHU1MTczXHU1NENEXHU1RTk0XHU5MUNDXHU3Njg0XHU0RTAwXHU1M0U1XHU4QkREXHVGRjA4XHU1OTMxXHU4RDI1XHU2NUY2XHU3RUQ5XHU0RTNCXHU0RUJBXHU3NzBCXHVGRjA5XHUzMDAyXHJcbiAqIEBwYXJhbSBqc29uIFx1N0Y1MVx1NTE3M1x1NTRDRFx1NUU5NFx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdThCRjRcdTY2MEVcdTY1ODdcdTVCNTdcdUZGMUJcdTdGNTFcdTUxNzNcdTZDQTFcdTdFRDlcdTVDMzFcdTc1MjhcdTkwMUFcdTc1MjhcdTYzQUFcdThGOUVcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBmYWlsVGV4dChqc29uOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPik6IHN0cmluZyB7XHJcbiAgY29uc3QgbWVzc2FnZSA9IHR5cGVvZiBqc29uLm1lc3NhZ2UgPT09ICdzdHJpbmcnID8ganNvbi5tZXNzYWdlIDogJydcclxuICBjb25zdCB3b3JkaW5nID0gdHlwZW9mIGpzb24ud29yZGluZyA9PT0gJ3N0cmluZycgPyBqc29uLndvcmRpbmcgOiAnJ1xyXG4gIHJldHVybiBtZXNzYWdlIHx8IHdvcmRpbmcgfHwgJ1x1N0Y1MVx1NTE3M1x1NkNBMVx1NjcwOVx1OEJGNFx1NjYwRVx1NTM5Rlx1NTZFMCdcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NjI4QVx1NTM5Rlx1NTlDQlx1OTUxOVx1OEJFRlx1NjJGQ1x1NjIxMFx1NEUwMFx1ODg0Q1x1NTNFRlx1OEJGQlx1NjU4N1x1NjcyQ1x1RkYxQVx1NUUyNlx1OTUxOVx1OEJFRlx1N0M3Qlx1NTc4Qlx1MzAwMVx1NkQ4OFx1NjA2Rlx1NTQ4QyBjYXVzZVx1RkYwOGZldGNoIFx1NzY4NFx1NzcxRlx1NUI5RVx1NTM5Rlx1NTZFMFx1ODVDRlx1NTcyOCBjYXVzZSBcdTkxQ0NcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIGVycm9yIGNhdGNoIFx1NTIzMFx1NzY4NFx1NEVGQlx1NjEwRlx1NTAzQ1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTRFMDBcdTg4NENcdThCRjRcdTY2MEVcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBlcnJvckRldGFpbChlcnJvcjogdW5rbm93bik6IHN0cmluZyB7XHJcbiAgaWYgKCEoZXJyb3IgaW5zdGFuY2VvZiBFcnJvcikpIHJldHVybiBTdHJpbmcoZXJyb3IpXHJcbiAgY29uc3QgY2F1c2UgPSAoZXJyb3IgYXMgeyBjYXVzZT86IHVua25vd24gfSkuY2F1c2VcclxuICBjb25zdCBjYXVzZVRleHQgPSBjYXVzZSBpbnN0YW5jZW9mIEVycm9yID8gY2F1c2UubWVzc2FnZSA6IGNhdXNlID8gU3RyaW5nKGNhdXNlKSA6ICcnXHJcbiAgcmV0dXJuIGNhdXNlVGV4dCA/IGAke2Vycm9yLm5hbWV9OiAke2Vycm9yLm1lc3NhZ2V9XHVGRjA4XHU1MzlGXHU1NkUwXHVGRjFBJHtjYXVzZVRleHR9XHVGRjA5YCA6IGAke2Vycm9yLm5hbWV9OiAke2Vycm9yLm1lc3NhZ2V9YFxyXG59XHJcbiIsICIvLyBMdW1hIFx1MDBCNyBTbm93THVtYSBcdTY4QzBcdTZENEJcdUZGMUFcdTRFM0JcdTRFQkFcdTgxRUFcdTVERjFcdTg5RTNcdTUzOEJcdTU5N0RcdTc2ODRcdTkwQTNcdTRFRkRcdTU3MjhcdTRFMERcdTU3MjhcdTMwMDFcdTVCODNcdTc2ODQgT25lQm90IFx1N0FFRlx1NTNFM1x1NTQ4QyB0b2tlbiBcdTY2MkZcdTU5MUFcdTVDMTFcdTMwMDFcdTdGNTFcdTUxNzNcdTZEM0JcdTZDQTFcdTZEM0JcdTMwMDJcclxuLy9cclxuLy8gXHU1M0VBXHUzMDBDXHU3NzBCXHUzMDBEXHU0RTBEXHUzMDBDXHU3QkExXHUzMDBEXHVGRjFBXHU0RTBEXHU0RTBCXHU4RjdEXHUzMDAxXHU0RTBEXHU4OUUzXHU1MzhCXHUzMDAxXHU0RTBEXHU1NDJGXHU1MkE4XHUzMDAxXHU0RTBEXHU2NkZGXHU0RTNCXHU0RUJBXHU1NDBDXHU2MTBGXHU1MzRGXHU4QkFFXHVGRjA4RVVMQSA1LjQgXHU3Njg0XHU4RkI5XHU3NTRDXHVGRjA5XHUzMDAyXHJcbi8vIFx1NTQyRlx1NTA1Q1x1MzAwMVx1NkNFOFx1NTE2NVx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1NjUzRVx1NTcyOCBtYW5hZ2VyLnRzXHVGRjA4XHU0RTBCXHU0RTAwXHU5NjM2XHU2QkI1XHVGRjA5XHVGRjBDXHU4RkQ5XHU5MUNDXHU1M0VBXHU2M0QwXHU0RjlCXHU2NzAwXHU1QzBGXHU4RkRFXHU2M0E1XHU5NUVEXHU3M0FGXHU4OTgxXHU3NTI4XHU3Njg0XHU4QkZCXHU4MEZEXHU1MjlCXHUzMDAyXHJcblxyXG5pbXBvcnQgbmV0IGZyb20gJ25vZGU6bmV0J1xyXG5pbXBvcnQgeyBleGlzdHNTeW5jLCByZWFkRmlsZVN5bmMgfSBmcm9tICdub2RlOmZzJ1xyXG5pbXBvcnQgeyBqb2luIH0gZnJvbSAnbm9kZTpwYXRoJ1xyXG5cclxuaW1wb3J0IHsgcmVnaXN0ZXJTZWNyZXQgfSBmcm9tICcuLi8uLi9jb3JlL3JlZGFjdC5qcydcclxuaW1wb3J0IHR5cGUgeyBPbmVCb3RFbmRwb2ludCB9IGZyb20gJy4uL3R5cGVzLmpzJ1xyXG5cclxuLyoqIFNub3dMdW1hIFx1NzY4NFx1NEUwQlx1OEY3RFx1NTczMFx1NTc0MFx1RkYxQVx1OTc2Mlx1Njc3Rlx1NEUwQVx1N0VEOVx1NEUzQlx1NEVCQVx1NjMwN1x1OERFRlx1NzUyOFx1MzAwMiAqL1xyXG5leHBvcnQgY29uc3QgRE9XTkxPQURfUEFHRSA9ICdodHRwczovL2dpdGh1Yi5jb20vU25vd0x1bWEvU25vd0x1bWEvcmVsZWFzZXMvbGF0ZXN0J1xyXG5cclxuLyoqIFx1NUI4OVx1ODhDNVx1NjhDMFx1NkQ0Qlx1N0VEM1x1Njc5Q1x1RkYxQVx1NUI1N1x1NkJCNVx1NjA1Mlx1NUI5QVx1NUI1OFx1NTcyOFx1RkYwQ1x1ODhDNVx1NkNBMVx1ODhDNVx1NzcwQiBpbnN0YWxsZWRcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBJbnN0YWxsSW5mbyB7XHJcbiAgLyoqIFx1NzZFRVx1NUY1NVx1OTFDQ1x1NjcwOVx1NkNBMVx1NjcwOSBpbmRleC5tanNcdTMwMDIgKi9cclxuICBpbnN0YWxsZWQ6IGJvb2xlYW5cclxuICAvKiogXHU2Q0ExXHU4OEM1IC8gXHU4OEM1XHU1Rjk3XHU0RTBEXHU1QkY5XHU3Njg0XHU1MzlGXHU1NkUwXHVGRjFCXHU4OEM1XHU1OTdEXHU0RTg2XHU2NjJGXHU3QTdBXHU0RTMyXHUzMDAyICovXHJcbiAgcmVhc29uOiBzdHJpbmdcclxuICAvKiogXHU4OUM0XHU4MzAzXHU1MzE2XHU1NDBFXHU3Njg0XHU3NkVFXHU1RjU1XHU4REVGXHU1Rjg0XHUzMDAyICovXHJcbiAgZGlyOiBzdHJpbmdcclxuICAvKiogXHU1MTY1XHU1M0UzXHU2NTg3XHU0RUY2XHU3RUREXHU1QkY5XHU4REVGXHU1Rjg0XHUzMDAyICovXHJcbiAgZW50cnk6IHN0cmluZ1xyXG4gIC8qKiBcdTgxRUFcdTVFMjZcdTc2ODQgbm9kZS5leGVcdUZGMUJcdTdBN0EgPSBcdTc1MjhcdTVCQkZcdTRFM0JcdThGREJcdTdBMEJcdTc2ODQgTm9kZSBcdTU0MkZcdTUyQThcdTMwMDIgKi9cclxuICBub2RlRXhlOiBzdHJpbmdcclxuICAvKiogXHU3MjQ4XHU2NzJDXHU1M0Y3XHVGRjBDXHU4QkZCXHU0RTBEXHU1MjMwXHU1QzMxXHU2NjJGICc/J1x1MzAwMiAqL1xyXG4gIHZlcnNpb246IHN0cmluZ1xyXG59XHJcblxyXG4vKiogXHU0RUNFIFNub3dMdW1hIFx1OTE0RFx1N0Y2RVx1OTFDQ1x1OEJGQlx1NTFGQVx1Njc2NVx1NzY4NFx1N0Y1MVx1NTE3M1x1NTczMFx1NTc0MFx1RkYwOFx1NUUyNiBmb3VuZCBcdTg4NjhcdTc5M0FcdTgxRjNcdTVDMTFcdThCRkJcdTUyMzBcdTRFMDBcdTRFMkFcdUZGMDlcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBEZXRlY3RlZEVuZHBvaW50IGV4dGVuZHMgT25lQm90RW5kcG9pbnQge1xyXG4gIGZvdW5kOiBib29sZWFuXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdThCRkIgSlNPTiBcdTY1ODdcdTRFRjZcdUZGMENcdTU3NEZcdTYzODlcdTVDMzFcdThGRDRcdTU2REUgbnVsbFx1RkYwOFNub3dMdW1hIFx1NzY4NFx1OTE0RFx1N0Y2RVx1NTNFRlx1ODBGRFx1ODhBQlx1NEVCQVx1NjI0Qlx1NjUzOVx1OEZDN1x1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gZmlsZSBcdTY1ODdcdTRFRjZcdThERUZcdTVGODRcdTMwMDJcclxuICogQHJldHVybnMgXHU4OUUzXHU2NzkwXHU3RUQzXHU2NzlDXHU2MjE2IG51bGxcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIHJlYWRKc29uU2FmZShmaWxlOiBzdHJpbmcpOiB1bmtub3duIHtcclxuICB0cnkge1xyXG4gICAgbGV0IHRleHQgPSByZWFkRmlsZVN5bmMoZmlsZSwgJ3V0ZjgnKVxyXG4gICAgaWYgKHRleHQuY2hhckNvZGVBdCgwKSA9PT0gMHhmZWZmKSB0ZXh0ID0gdGV4dC5zbGljZSgxKVxyXG4gICAgcmV0dXJuIEpTT04ucGFyc2UodGV4dClcclxuICB9IGNhdGNoIHtcclxuICAgIHJldHVybiBudWxsXHJcbiAgfVxyXG59XHJcblxyXG4vKipcclxuICogXHU1M0Q2XHU1QkY5XHU4QzYxXHU0RTBBXHU3Njg0XHU2N0QwXHU0RTJBXHU1QjUwXHU1QkY5XHU4QzYxXHVGRjA4XHU0RTBEXHU2NjJGXHU1QkY5XHU4QzYxXHU1QzMxXHU3RUQ5XHU3QTdBXHU1QkY5XHU4QzYxXHVGRjA5XHUzMDAyXHJcbiAqIEBwYXJhbSB2YWx1ZSBcdTY3MkFcdTc3RTVcdTUwM0NcdTMwMDJcclxuICogQHBhcmFtIGtleSBcdTk1MkVcdTU0MERcdTMwMDJcclxuICogQHJldHVybnMgXHU1QjUwXHU1QkY5XHU4QzYxXHVGRjBDXHU0RkREXHU4QkMxXHU1M0VGXHU1Qjg5XHU1MTY4XHU4QkZCXHU1QzVFXHU2MDI3XHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiBvYmplY3RBdCh2YWx1ZTogdW5rbm93biwga2V5OiBzdHJpbmcpOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiB7XHJcbiAgaWYgKCF2YWx1ZSB8fCB0eXBlb2YgdmFsdWUgIT09ICdvYmplY3QnKSByZXR1cm4ge31cclxuICBjb25zdCBjaGlsZCA9ICh2YWx1ZSBhcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPilba2V5XVxyXG4gIHJldHVybiBjaGlsZCAmJiB0eXBlb2YgY2hpbGQgPT09ICdvYmplY3QnID8gKGNoaWxkIGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+KSA6IHt9XHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTUzRDZcdTVCRjlcdThDNjFcdTRFMEFcdTc2ODRcdTVCNTdcdTdCMjZcdTRFMzJcdTVCNTdcdTZCQjVcdTMwMDJcclxuICogQHBhcmFtIHZhbHVlIFx1NjcyQVx1NzdFNVx1NTAzQ1x1MzAwMlxyXG4gKiBAcGFyYW0ga2V5IFx1OTUyRVx1NTQwRFx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTVCNTdcdTdCMjZcdTRFMzJcdUZGMUJcdTRFMERcdTY2MkZcdTVCNTdcdTdCMjZcdTRFMzJcdTY1RjZcdTdFRDlcdTdBN0FcdTRFMzJcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIHN0cmluZ0F0KHZhbHVlOiB1bmtub3duLCBrZXk6IHN0cmluZyk6IHN0cmluZyB7XHJcbiAgaWYgKCF2YWx1ZSB8fCB0eXBlb2YgdmFsdWUgIT09ICdvYmplY3QnKSByZXR1cm4gJydcclxuICBjb25zdCBjaGlsZCA9ICh2YWx1ZSBhcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPilba2V5XVxyXG4gIHJldHVybiB0eXBlb2YgY2hpbGQgPT09ICdzdHJpbmcnID8gY2hpbGQgOiAnJ1xyXG59XHJcblxyXG4vKipcclxuICogXHU1M0Q2XHU2NTcwXHU3RUM0XHU5MUNDXHU3QjJDXHU0RTAwXHU0RTJBXHUzMDBDZW5hYmxlIFx1NEUwRFx1NEUzQSBmYWxzZVx1MzAwRFx1NzY4NFx1NTE0M1x1N0QyMFx1RkYxQlx1OTBGRFx1NkNBMVx1NjcwOVx1NUMzMVx1OTAwMFx1NTZERVx1N0IyQ1x1NEUwMFx1NEUyQVx1NTE0M1x1N0QyMFx1MzAwMlxyXG4gKiBAcGFyYW0gbGlzdCBcdTY3MkFcdTc3RTVcdTUwM0NcdUZGMDhcdTY3MUZcdTY3MUJcdTY2MkZcdTY1NzBcdTdFQzRcdUZGMDlcdTMwMDJcclxuICogQHJldHVybnMgXHU2MjdFXHU1MjMwXHU3Njg0XHU1MTQzXHU3RDIwXHVGRjFCXHU2Q0ExXHU2NzA5XHU1MjE5IG51bGxcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIHBpY2tTZXJ2ZXIobGlzdDogdW5rbm93bik6IFJlY29yZDxzdHJpbmcsIHVua25vd24+IHwgbnVsbCB7XHJcbiAgaWYgKCFBcnJheS5pc0FycmF5KGxpc3QpKSByZXR1cm4gbnVsbFxyXG4gIGNvbnN0IGl0ZW1zID0gbGlzdC5maWx0ZXIoKGl0ZW0pOiBpdGVtIGlzIFJlY29yZDxzdHJpbmcsIHVua25vd24+ID0+IEJvb2xlYW4oaXRlbSkgJiYgdHlwZW9mIGl0ZW0gPT09ICdvYmplY3QnKVxyXG4gIHJldHVybiBpdGVtcy5maW5kKChpdGVtKSA9PiBpdGVtLmVuYWJsZSAhPT0gZmFsc2UpID8/IGl0ZW1zWzBdID8/IG51bGxcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NjhDMFx1NkQ0QiBTbm93THVtYSBcdTY2MkZcdTU0MjZcdTg4QzVcdTU5N0RcdTMwMDJcclxuICogQHBhcmFtIGRpciBcdTRFM0JcdTRFQkFcdTU4NkJcdTc2ODRcdTc2RUVcdTVGNTVcdTMwMDJcclxuICogQHJldHVybnMgXHU2OEMwXHU2RDRCXHU3RUQzXHU2NzlDXHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gZGV0ZWN0SW5zdGFsbChkaXI6IHN0cmluZyk6IEluc3RhbGxJbmZvIHtcclxuICBjb25zdCB0YXJnZXQgPSBTdHJpbmcoZGlyIHx8ICcnKS50cmltKClcclxuICBpZiAoIXRhcmdldCkgcmV0dXJuIHsgaW5zdGFsbGVkOiBmYWxzZSwgcmVhc29uOiAnXHU4RkQ4XHU2Q0ExXHU1ODZCIFNub3dMdW1hIFx1NzZFRVx1NUY1NScsIGRpcjogJycsIGVudHJ5OiAnJywgbm9kZUV4ZTogJycsIHZlcnNpb246ICcnIH1cclxuICBpZiAoL1teXFx4MDAtXFx4N2ZdLy50ZXN0KHRhcmdldCkpIHtcclxuICAgIHJldHVybiB7XHJcbiAgICAgIGluc3RhbGxlZDogZmFsc2UsXHJcbiAgICAgIHJlYXNvbjogJ1x1NzZFRVx1NUY1NVx1OTFDQ1x1NjcwOVx1NEUyRFx1NjU4N1x1RkYwQ1x1OEJGN1x1NjM2Mlx1NjIxMFx1N0VBRlx1ODJGMVx1NjU4N1x1OERFRlx1NUY4NFx1RkYwOFx1NEY4Qlx1NTk4MiBEOlxcXFxTbm93THVtYVx1RkYwOScsXHJcbiAgICAgIGRpcjogdGFyZ2V0LFxyXG4gICAgICBlbnRyeTogJycsXHJcbiAgICAgIG5vZGVFeGU6ICcnLFxyXG4gICAgICB2ZXJzaW9uOiAnJyxcclxuICAgIH1cclxuICB9XHJcbiAgY29uc3QgZW50cnkgPSBqb2luKHRhcmdldCwgJ2luZGV4Lm1qcycpXHJcbiAgaWYgKCFleGlzdHNTeW5jKGVudHJ5KSkge1xyXG4gICAgcmV0dXJuIHtcclxuICAgICAgaW5zdGFsbGVkOiBmYWxzZSxcclxuICAgICAgcmVhc29uOiBgXHU1NzI4ICR7dGFyZ2V0fSBcdTkxQ0NcdTZDQTFcdTYyN0VcdTUyMzAgaW5kZXgubWpzXHVGRjBDXHU4QkY3XHU3ODZFXHU4QkE0IFNub3dMdW1hIFx1NzZFRVx1NUY1NVx1NEY0RFx1N0Y2RWAsXHJcbiAgICAgIGRpcjogdGFyZ2V0LFxyXG4gICAgICBlbnRyeTogJycsXHJcbiAgICAgIG5vZGVFeGU6ICcnLFxyXG4gICAgICB2ZXJzaW9uOiAnJyxcclxuICAgIH1cclxuICB9XHJcbiAgY29uc3Qgbm9kZUV4ZSA9IGpvaW4odGFyZ2V0LCAnbm9kZS5leGUnKVxyXG4gIGNvbnN0IHJlbGVhc2UgPSByZWFkSnNvblNhZmUoam9pbih0YXJnZXQsICdyZWxlYXNlLmpzb24nKSlcclxuICBjb25zdCBwa2cgPSByZWFkSnNvblNhZmUoam9pbih0YXJnZXQsICdwYWNrYWdlLmpzb24nKSlcclxuICBjb25zdCB2ZXJzaW9uID0gc3RyaW5nQXQocmVsZWFzZSwgJ3ZlcnNpb24nKSB8fCBzdHJpbmdBdChwa2csICd2ZXJzaW9uJykgfHwgJz8nXHJcbiAgcmV0dXJuIHsgaW5zdGFsbGVkOiB0cnVlLCByZWFzb246ICcnLCBkaXI6IHRhcmdldCwgZW50cnksIG5vZGVFeGU6IGV4aXN0c1N5bmMobm9kZUV4ZSkgPyBub2RlRXhlIDogJycsIHZlcnNpb24gfVxyXG59XHJcblxyXG4vKipcclxuICogXHU0RUNFIFNub3dMdW1hIFx1NzY4NFx1OTE0RFx1N0Y2RVx1OTFDQ1x1OEJGQlx1NTFGQVx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1NzY4NCBPbmVCb3QgSFRUUCAvIFdTIFx1NTczMFx1NTc0MFx1NEUwRSB0b2tlblx1MzAwMlxyXG4gKiBcdTUzNTVcdTUzRjdcdTg5ODZcdTc2RDZcdTY1ODdcdTRFRjYgb25lYm90Xzx1aW4+Lmpzb24gXHU5MUNDIG1vZGU9c25hcHNob3QgXHU2NUY2XHU4ODY4XHU3OTNBXHUzMDBDXHU2NTc0XHU0RUZEXHU1RkVCXHU3MTY3XHUzMDBEXHVGRjBDXHU0RTBEXHU1MThEXHU1NDhDXHU1MTY4XHU1QzQwXHU1M0UwXHU1MkEwXHUzMDAyXHJcbiAqIEBwYXJhbSBkaXIgU25vd0x1bWEgXHU3NkVFXHU1RjU1XHUzMDAyXHJcbiAqIEBwYXJhbSB1aW4gXHU2NzNBXHU1NjY4XHU0RUJBIFFRIFx1NTNGN1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTU3MzBcdTU3NDBcdUZGMUJcdTRFMDBcdTRFMkFcdTkwRkRcdTZDQTFcdThCRkJcdTUyMzBcdTY1RjYgZm91bmQ9ZmFsc2VcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiByZWFkT25lQm90RW5kcG9pbnQoZGlyOiBzdHJpbmcsIHVpbjogc3RyaW5nKTogRGV0ZWN0ZWRFbmRwb2ludCB7XHJcbiAgY29uc3QgY2ZnRGlyID0gam9pbihTdHJpbmcoZGlyIHx8ICcnKS50cmltKCksICdjb25maWcnKVxyXG4gIGNvbnN0IGdsb2JhbCA9IHJlYWRKc29uU2FmZShqb2luKGNmZ0RpciwgJ29uZWJvdC5qc29uJykpXHJcbiAgY29uc3QgcGVyID0gcmVhZEpzb25TYWZlKGpvaW4oY2ZnRGlyLCBgb25lYm90XyR7U3RyaW5nKHVpbiB8fCAnJykudHJpbSgpfS5qc29uYCkpXHJcbiAgY29uc3Qgc25hcHNob3QgPSBzdHJpbmdBdChwZXIsICdtb2RlJykgPT09ICdzbmFwc2hvdCdcclxuICBjb25zdCBzb3VyY2VzID0gc25hcHNob3QgPyBbcGVyXSA6IFtnbG9iYWwsIHBlcl0uZmlsdGVyKChpdGVtKSA9PiBpdGVtICE9PSBudWxsKVxyXG4gIGxldCBodHRwOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiB8IG51bGwgPSBudWxsXHJcbiAgbGV0IHdzOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiB8IG51bGwgPSBudWxsXHJcbiAgZm9yIChjb25zdCBzb3VyY2Ugb2Ygc291cmNlcykge1xyXG4gICAgY29uc3QgbmV0d29ya3MgPSBvYmplY3RBdChzb3VyY2UsICduZXR3b3JrcycpXHJcbiAgICBjb25zdCBmb3VuZEh0dHAgPSBwaWNrU2VydmVyKG5ldHdvcmtzLmh0dHBTZXJ2ZXJzKVxyXG4gICAgY29uc3QgZm91bmRXcyA9IHBpY2tTZXJ2ZXIobmV0d29ya3Mud3NTZXJ2ZXJzKVxyXG4gICAgaWYgKGZvdW5kSHR0cCkgaHR0cCA9IGZvdW5kSHR0cFxyXG4gICAgaWYgKGZvdW5kV3MpIHdzID0gZm91bmRXc1xyXG4gIH1cclxuICBjb25zdCBodHRwU2VydmVyOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiB8IG51bGwgPSBodHRwXHJcbiAgY29uc3Qgd3NTZXJ2ZXI6IFJlY29yZDxzdHJpbmcsIHVua25vd24+IHwgbnVsbCA9IHdzXHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NzZEMVx1NTQyQ1x1NTcyOCAwLjAuMC4wIC8gOjogXHU2NUY2XHU2MzYyXHU2MjEwXHU2NzJDXHU2NzNBXHU1NkRFXHU3M0FGXHU1NzMwXHU1NzQwXHUzMDAyXHJcbiAgICogQHBhcmFtIHNlcnZlciBcdTkxNERcdTdGNkVcdTkxQ0NcdTc2ODRcdTY3MERcdTUyQTFcdTk4NzlcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTUzRUZcdTc1MjhcdTRFOEVcdThGREVcdTYzQTVcdTc2ODQgaG9zdFx1MzAwMlxyXG4gICAqL1xyXG4gIGNvbnN0IGhvc3RPZiA9IChzZXJ2ZXI6IFJlY29yZDxzdHJpbmcsIHVua25vd24+IHwgbnVsbCk6IHN0cmluZyA9PiB7XHJcbiAgICBjb25zdCBob3N0ID0gc3RyaW5nQXQoc2VydmVyLCAnaG9zdCcpXHJcbiAgICByZXR1cm4gIWhvc3QgfHwgaG9zdCA9PT0gJzAuMC4wLjAnIHx8IGhvc3QgPT09ICc6OicgPyAnMTI3LjAuMC4xJyA6IGhvc3RcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NTNENlx1NjcwRFx1NTJBMVx1OTg3OVx1OTFDQ1x1NzY4NFx1N0FFRlx1NTNFM1x1RkYwOFx1NTNFRlx1ODBGRFx1NjYyRlx1NjU3MFx1NUI1N1x1NjIxNlx1NUI1N1x1N0IyNlx1NEUzMlx1RkYwOVx1MzAwMlxyXG4gICAqIEBwYXJhbSBzZXJ2ZXIgXHU5MTREXHU3RjZFXHU5MUNDXHU3Njg0XHU2NzBEXHU1MkExXHU5ODc5XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU3QUVGXHU1M0UzXHU1QjU3XHU3QjI2XHU0RTMyXHVGRjFCXHU4QkZCXHU0RTBEXHU1MjMwXHU3RUQ5XHU3QTdBXHU0RTMyXHUzMDAyXHJcbiAgICovXHJcbiAgY29uc3QgcG9ydE9mID0gKHNlcnZlcjogUmVjb3JkPHN0cmluZywgdW5rbm93bj4gfCBudWxsKTogc3RyaW5nID0+IHtcclxuICAgIGlmICghc2VydmVyKSByZXR1cm4gJydcclxuICAgIGNvbnN0IHBvcnQgPSBzZXJ2ZXIucG9ydFxyXG4gICAgcmV0dXJuIHR5cGVvZiBwb3J0ID09PSAnbnVtYmVyJyA/IFN0cmluZyhwb3J0KSA6IHR5cGVvZiBwb3J0ID09PSAnc3RyaW5nJyA/IHBvcnQgOiAnJ1xyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU1M0Q2XHU2NzBEXHU1MkExXHU5ODc5XHU5MUNDXHU3Njg0IHBhdGhcdUZGMDgnLycgXHU3QjQ5XHU0RThFXHU2Q0ExXHU2NzA5XHVGRjA5XHUzMDAyXHJcbiAgICogQHBhcmFtIHNlcnZlciBcdTkxNERcdTdGNkVcdTkxQ0NcdTc2ODRcdTY3MERcdTUyQTFcdTk4NzlcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTRFRTUgLyBcdTVGMDBcdTU5MzRcdTc2ODRcdThERUZcdTVGODRcdTYyMTZcdTdBN0FcdTRFMzJcdTMwMDJcclxuICAgKi9cclxuICBjb25zdCBwYXRoT2YgPSAoc2VydmVyOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiB8IG51bGwpOiBzdHJpbmcgPT4ge1xyXG4gICAgY29uc3QgcGF0aCA9IHN0cmluZ0F0KHNlcnZlciwgJ3BhdGgnKVxyXG4gICAgcmV0dXJuIHBhdGggJiYgcGF0aCAhPT0gJy8nID8gKHBhdGguc3RhcnRzV2l0aCgnLycpID8gcGF0aCA6IGAvJHtwYXRofWApIDogJydcclxuICB9XHJcblxyXG4gIGNvbnN0IGh0dHBQb3J0ID0gcG9ydE9mKGh0dHBTZXJ2ZXIpXHJcbiAgY29uc3Qgd3NQb3J0ID0gcG9ydE9mKHdzU2VydmVyKVxyXG4gIGNvbnN0IGh0dHBUb2tlbiA9IHN0cmluZ0F0KGh0dHBTZXJ2ZXIsICdhY2Nlc3NUb2tlbicpXHJcbiAgY29uc3Qgd3NUb2tlbiA9IHN0cmluZ0F0KHdzU2VydmVyLCAnYWNjZXNzVG9rZW4nKVxyXG4gIHJlZ2lzdGVyU2VjcmV0KGh0dHBUb2tlbilcclxuICByZWdpc3RlclNlY3JldCh3c1Rva2VuKVxyXG4gIHJldHVybiB7XHJcbiAgICBodHRwVXJsOiBodHRwUG9ydCA/IGBodHRwOi8vJHtob3N0T2YoaHR0cFNlcnZlcil9OiR7aHR0cFBvcnR9JHtwYXRoT2YoaHR0cFNlcnZlcil9YCA6ICcnLFxyXG4gICAgd3NVcmw6IHdzUG9ydCA/IGB3czovLyR7aG9zdE9mKHdzU2VydmVyKX06JHt3c1BvcnR9JHtwYXRoT2Yod3NTZXJ2ZXIpfWAgOiAnJyxcclxuICAgIGh0dHBUb2tlbixcclxuICAgIHdzVG9rZW4sXHJcbiAgICBmb3VuZDogQm9vbGVhbihodHRwUG9ydCB8fCB3c1BvcnQpLFxyXG4gIH1cclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NEVDRVx1NTczMFx1NTc0MFx1OTFDQ1x1NjJDNiBob3N0IC8gcG9ydFx1RkYwOFx1NjNBMlx1N0FFRlx1NTNFM1x1NzUyOFx1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gdXJsIGh0dHAocykvd3MocykgXHU1NzMwXHU1NzQwXHUzMDAyXHJcbiAqIEByZXR1cm5zIGhvc3QgXHU0RTBFIHBvcnRcdUZGMUJcdTg5RTNcdTY3OTBcdTRFMERcdTUxRkFcdTY3NjVcdTdFRDkgbnVsbFx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIGVuZHBvaW50SG9zdFBvcnQodXJsOiBzdHJpbmcpOiB7IGhvc3Q6IHN0cmluZzsgcG9ydDogbnVtYmVyIH0gfCBudWxsIHtcclxuICB0cnkge1xyXG4gICAgY29uc3QgcGFyc2VkID0gbmV3IFVSTChTdHJpbmcodXJsIHx8ICcnKSlcclxuICAgIGNvbnN0IHBvcnQgPSBOdW1iZXIocGFyc2VkLnBvcnQgfHwgKHBhcnNlZC5wcm90b2NvbCA9PT0gJ2h0dHBzOicgfHwgcGFyc2VkLnByb3RvY29sID09PSAnd3NzOicgPyA0NDMgOiA4MCkpXHJcbiAgICByZXR1cm4gcGFyc2VkLmhvc3RuYW1lICYmIHBvcnQgPyB7IGhvc3Q6IHBhcnNlZC5ob3N0bmFtZSwgcG9ydCB9IDogbnVsbFxyXG4gIH0gY2F0Y2gge1xyXG4gICAgcmV0dXJuIG51bGxcclxuICB9XHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdThGRDlcdTRFMkFcdTdBRUZcdTUzRTNcdTczQjBcdTU3MjhcdTgwRkRcdTRFMERcdTgwRkRcdThGREVcdTRFMEFcdUZGMDhcdTgwRkRcdThGREUgPSBcdTY3MDlcdTdBMEJcdTVFOEZcdTU3MjhcdTc2RDFcdTU0MkNcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIHRhcmdldCBob3N0IFx1NEUwRSBwb3J0XHUzMDAyXHJcbiAqIEBwYXJhbSBvcHRpb25zLnRpbWVvdXRNcyBcdThGREVcdTYzQTVcdThEODVcdTY1RjZcdTMwMDJcclxuICogQHJldHVybnMgXHU2NjJGXHU1NDI2XHU4RkRFXHU1Rjk3XHU0RTBBXHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gcG9ydE9wZW4oXHJcbiAgdGFyZ2V0OiB7IGhvc3Q6IHN0cmluZzsgcG9ydDogbnVtYmVyIH0sXHJcbiAgb3B0aW9uczogeyB0aW1lb3V0TXM/OiBudW1iZXIgfSA9IHt9LFxyXG4pOiBQcm9taXNlPGJvb2xlYW4+IHtcclxuICBjb25zdCB0aW1lb3V0TXMgPSBvcHRpb25zLnRpbWVvdXRNcyA/PyA4MDBcclxuICByZXR1cm4gbmV3IFByb21pc2U8Ym9vbGVhbj4oKHJlc29sdmUpID0+IHtcclxuICAgIGxldCBzZXR0bGVkID0gZmFsc2VcclxuICAgIGNvbnN0IHNvY2tldCA9IG5ldC5jb25uZWN0KHsgaG9zdDogdGFyZ2V0Lmhvc3QsIHBvcnQ6IHRhcmdldC5wb3J0IH0pXHJcbiAgICAvKipcclxuICAgICAqIFx1NjUzNlx1NUMzRVx1RkYxQVx1NEZERFx1OEJDMVx1NTNFQSByZXNvbHZlIFx1NEUwMFx1NkIyMVx1RkYwQ1x1NUU3Nlx1OTUwMFx1NkJDMVx1NjNBMlx1NkQ0Qlx1NzUyOFx1NzY4NFx1OEZERVx1NjNBNVx1MzAwMlxyXG4gICAgICogQHBhcmFtIHZhbHVlIFx1N0VEM1x1Njc5Q1x1MzAwMlxyXG4gICAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICAgKi9cclxuICAgIGNvbnN0IGZpbmlzaCA9ICh2YWx1ZTogYm9vbGVhbik6IHZvaWQgPT4ge1xyXG4gICAgICBpZiAoc2V0dGxlZCkgcmV0dXJuXHJcbiAgICAgIHNldHRsZWQgPSB0cnVlXHJcbiAgICAgIHNvY2tldC5kZXN0cm95KClcclxuICAgICAgcmVzb2x2ZSh2YWx1ZSlcclxuICAgIH1cclxuICAgIHNvY2tldC5zZXRUaW1lb3V0KHRpbWVvdXRNcywgKCkgPT4gZmluaXNoKGZhbHNlKSlcclxuICAgIHNvY2tldC5vbmNlKCdjb25uZWN0JywgKCkgPT4gZmluaXNoKHRydWUpKVxyXG4gICAgc29ja2V0Lm9uY2UoJ2Vycm9yJywgKCkgPT4gZmluaXNoKGZhbHNlKSlcclxuICB9KVxyXG59XHJcblxyXG4vKipcclxuICogXHU3RjUxXHU1MTczXHU2NjJGXHU0RTBEXHU2NjJGXHU3NzFGXHU3Njg0XHU2RDNCXHU3NzQwXHVGRjA4XHU0RTBEXHU1M0VBXHU3NzBCXHU3QUVGXHU1M0UzXHVGRjBDXHU4MDBDXHU2NjJGXHU3NzFGXHU4MEZEXHU1NkRFXHU0RTAwXHU2QjIxIE9uZUJvdCBcdThCRjdcdTZDNDJcdUZGMDlcdTMwMDJcclxuICogXHU3NTI4XHU2NzY1XHU1MjI0XHU2NUFEXHUzMDBDXHU1REYyXHU3RUNGXHU2NzA5XHU0RTAwXHU0RTJBIFNub3dMdW1hIFx1NTcyOFx1OEREMVx1RkYwQ1x1NzZGNFx1NjNBNVx1NTkwRFx1NzUyOFx1MzAwRFx1MzAwMlxyXG4gKiBAcGFyYW0gZW5kcG9pbnQgXHU3RjUxXHU1MTczXHU1NzMwXHU1NzQwXHUzMDAyXHJcbiAqIEBwYXJhbSBvcHRpb25zLnRpbWVvdXRNcyBcdThEODVcdTY1RjZcdTMwMDJcclxuICogQHJldHVybnMgXHU2NjJGXHU1NDI2XHU1M0VGXHU3NTI4XHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgYXN5bmMgZnVuY3Rpb24gZ2F0ZXdheUhlYWx0aHkoZW5kcG9pbnQ6IE9uZUJvdEVuZHBvaW50LCBvcHRpb25zOiB7IHRpbWVvdXRNcz86IG51bWJlciB9ID0ge30pOiBQcm9taXNlPGJvb2xlYW4+IHtcclxuICBpZiAoIWVuZHBvaW50Lmh0dHBVcmwpIHJldHVybiBmYWxzZVxyXG4gIHRyeSB7XHJcbiAgICBjb25zdCBoZWFkZXJzOiBSZWNvcmQ8c3RyaW5nLCBzdHJpbmc+ID0geyAnY29udGVudC10eXBlJzogJ2FwcGxpY2F0aW9uL2pzb24nIH1cclxuICAgIGlmIChlbmRwb2ludC5odHRwVG9rZW4pIGhlYWRlcnMuYXV0aG9yaXphdGlvbiA9IGBCZWFyZXIgJHtlbmRwb2ludC5odHRwVG9rZW59YFxyXG4gICAgY29uc3QgcmVzcG9uc2UgPSBhd2FpdCBmZXRjaChgJHtlbmRwb2ludC5odHRwVXJsLnJlcGxhY2UoL1xcLyskLywgJycpfS9nZXRfbG9naW5faW5mb2AsIHtcclxuICAgICAgbWV0aG9kOiAnUE9TVCcsXHJcbiAgICAgIGhlYWRlcnMsXHJcbiAgICAgIGJvZHk6ICd7fScsXHJcbiAgICAgIHNpZ25hbDogQWJvcnRTaWduYWwudGltZW91dChvcHRpb25zLnRpbWVvdXRNcyA/PyAxNTAwKSxcclxuICAgIH0pXHJcbiAgICBjb25zdCBqc29uID0gKGF3YWl0IHJlc3BvbnNlLmpzb24oKS5jYXRjaCgoKSA9PiBudWxsKSkgYXMgeyBzdGF0dXM/OiBzdHJpbmc7IHJldGNvZGU/OiBudW1iZXIgfSB8IG51bGxcclxuICAgIHJldHVybiBCb29sZWFuKGpzb24gJiYgKGpzb24uc3RhdHVzID09PSAnb2snIHx8IGpzb24ucmV0Y29kZSA9PT0gMCkpXHJcbiAgfSBjYXRjaCB7XHJcbiAgICByZXR1cm4gZmFsc2VcclxuICB9XHJcbn1cclxuIiwgIi8vIEx1bWEgXHUwMEI3IFNub3dMdW1hIFx1OEZEQlx1N0EwQlx1N0JBMVx1NzQwNiArIFx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1NjNBNVx1NTE2NVx1MzAwMlxyXG4vL1xyXG4vLyBcdTI2QTAgU25vd0x1bWEgXHU3Njg0IEVVTEEgXHU3QjJDIDUuNCBcdTY3NjFcdUZGMUFcdTYyOEFcdTVCODNcdTMwMENcdTVFNzZcdTUxNjVcdTdCMkNcdTRFMDlcdTY1QjlcdTVCODlcdTg4QzVcdTUzMDVcdTYyMTZcdTkwMUFcdThGQzdcdTgxRUFcdTUyQThcdTUzMTZcdTgxMUFcdTY3MkNcdTkwRThcdTdGNzJcdTMwMERcdTk3MDBcdTg5ODFcdTRGNUNcdTgwMDVcdTRFNjZcdTk3NjJcdTYzODhcdTY3NDNcdTMwMDJcclxuLy8gICBcdTYyNDBcdTRFRTVcdThGRDlcdTkxQ0NcdTRFMERcdTRFMEJcdThGN0RcdTMwMDFcdTRFMERcdTg5RTNcdTUzOEJcdTMwMDFcdTRFMERcdTY2RkZcdTRFM0JcdTRFQkFcdTU0MENcdTYxMEZcdTUzNEZcdThCQUVcdTIwMTRcdTIwMTRcdTUzRUFcdTdCQTFcdTc0MDZcdTRFM0JcdTRFQkFcdTgxRUFcdTVERjFcdTg4QzVcdTU5N0RcdTMwMDFcdTVFNzZcdTU3MjhcdTVCODNcdTgxRUFcdTVERjFcdTc2ODRcdTc1NENcdTk3NjJcdTkxQ0NcdTU0MENcdTYxMEZcdThGQzdcdTUzNEZcdThCQUVcdTc2ODRcdTkwQTNcdTRFRkRcdTUyNkZcdTY3MkNcdTMwMDJcclxuLy8gXHUyNkEwIFx1NkMzOFx1OEZEQ1x1NEUwRFx1NUYwMCBob29rQXV0b0xvYWRcdUZGMUFcdTUzRUFcdTdFRDlcdTMwMENcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTYyNDBcdTU3MjhcdTc2ODRcdTkwQTNcdTRFMkEgUVEgXHU4RkRCXHU3QTBCXHUzMDBEXHU2MjRCXHU1MkE4XHU2M0E1XHU1MTY1XHVGRjBDXHU0RTNCXHU0RUJBXHU3Njg0XHU0RTNCXHU1M0Y3XHU3OEIwXHU5MEZEXHU0RTBEXHU3OEIwXHUzMDAyXHJcbi8vICAgXHU4QkE0XHU0RTBEXHU1MUZBXHU4RkRCXHU3QTBCXHU3NjdCXHU1RjU1XHU3Njg0XHU2NjJGXHU1NEVBXHU0RTJBXHU1M0Y3XHU2NUY2XHU1QjgxXHU1M0VGXHU0RTBEXHU2M0E1XHU1MTY1XHVGRjFBXHU5MDAwXHU1MUZBXHU3NjdCXHU1RjU1XHU3Njg0IFFRIFx1OEZEQlx1N0EwQlx1OEJBNFx1NEUwRFx1NTFGQVx1NTNGN1x1RkYwQ1x1NjNBNVx1OEZEQlx1NTNCQlx1NTNFQVx1NEYxQVx1NUY5N1x1NTIzMFx1NEUwMFx1NEUyQVx1OEZERVx1NEUwRFx1NEUwQVx1NzY4NCBob29rXHUzMDAyXHJcblxyXG5pbXBvcnQgeyBleGVjRmlsZSwgc3Bhd24gfSBmcm9tICdub2RlOmNoaWxkX3Byb2Nlc3MnXHJcbmltcG9ydCB0eXBlIHsgQ2hpbGRQcm9jZXNzIH0gZnJvbSAnbm9kZTpjaGlsZF9wcm9jZXNzJ1xyXG5pbXBvcnQgeyByYW5kb21CeXRlcyB9IGZyb20gJ25vZGU6Y3J5cHRvJ1xyXG5pbXBvcnQgeyBleGlzdHNTeW5jLCB1bmxpbmtTeW5jIH0gZnJvbSAnbm9kZTpmcydcclxuaW1wb3J0IHsgam9pbiB9IGZyb20gJ25vZGU6cGF0aCdcclxuXHJcbmltcG9ydCB0eXBlIHsgTG9nU2luayB9IGZyb20gJy4uLy4uL2NvcmUvbG9nZ2VyLmpzJ1xyXG5pbXBvcnQgdHlwZSB7IE9uZUJvdEVuZHBvaW50IH0gZnJvbSAnLi4vdHlwZXMuanMnXHJcbmltcG9ydCB7IGRldGVjdEluc3RhbGwsIGVuZHBvaW50SG9zdFBvcnQsIGdhdGV3YXlIZWFsdGh5LCBwb3J0T3BlbiB9IGZyb20gJy4vZGV0ZWN0LmpzJ1xyXG5pbXBvcnQgeyBjcmVhdGVTbm93THVtYVdlYlVpLCBTbm93THVtYVdlYlVpRXJyb3IgfSBmcm9tICcuL3dlYnVpLmpzJ1xyXG5pbXBvcnQgdHlwZSB7IFNub3dMdW1hUHJvY2VzcywgU25vd0x1bWFXZWJVaSB9IGZyb20gJy4vd2VidWkuanMnXHJcblxyXG4vKiogXHU1NDJGXHU1MkE4IC8gXHU2M0E1XHU1MTY1XHU3Njg0XHU3RUQzXHU2NzlDXHVGRjFBXHU3RUQ5XHU5NzYyXHU2NzdGXHU3Njg0XHU0RTAwXHU1M0U1XHU4QkREXHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgU25vd0x1bWFSZXN1bHQge1xyXG4gIC8qKiBcdTUyQThcdTRGNUNcdTY2MkZcdTU0MjZcdTYyMTBcdTUyOUZcdTMwMDIgKi9cclxuICBvazogYm9vbGVhblxyXG4gIC8qKiBcdTk3NjJcdTU0MTFcdTRFM0JcdTRFQkFcdTc2ODRcdThCRjRcdTY2MEVcdTMwMDIgKi9cclxuICBtZXNzYWdlOiBzdHJpbmdcclxufVxyXG5cclxuLyoqIFx1NEUwMFx1NkIyMVx1MzAwQ1x1NjNBNVx1NTE2NVx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1MzAwRFx1NzY4NFx1N0VEM1x1OEJCQVx1RkYwOFx1OTc2Mlx1Njc3Rlx1NUM1NVx1NzkzQVx1NjVGNlx1OTVGNFx1N0VCRlx1NzUyOFx1RkYwOVx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIEF0dGFjaFJlc3VsdCBleHRlbmRzIFNub3dMdW1hUmVzdWx0IHtcclxuICAvKiogXHU2QkVCXHU3OUQyXHU2NUY2XHU5NUY0XHU2MjMzXHUzMDAyICovXHJcbiAgYXQ6IG51bWJlclxyXG59XHJcblxyXG4vKiogXHU2MzExXHU5MDA5XHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU4RkRCXHU3QTBCXHU3Njg0XHU3RUQzXHU4QkJBXHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgQm90UHJvY2Vzc1BpY2sge1xyXG4gIC8qKiBcdTkwMDlcdTRFMkRcdTc2ODRcdThGREJcdTdBMEJcdUZGMUJudWxsID0gXHU2Q0ExXHU2Q0Q1XHU1Qjg5XHU1MTY4XHU1NzMwXHU5MDA5XHUzMDAyICovXHJcbiAgcHJvYzogU25vd0x1bWFQcm9jZXNzIHwgbnVsbFxyXG4gIC8qKiBcdTZDQTFcdTkwMDlcdTRFMkRcdTY1RjZcdTc2ODRcdTUzOUZcdTU2RTBcdUZGMDhcdTdFRDlcdTRFM0JcdTRFQkFcdTc3MEJcdUZGMDlcdTMwMDIgKi9cclxuICByZWFzb246IHN0cmluZ1xyXG59XHJcblxyXG4vKiogXHU3QkExXHU3NDA2IFNub3dMdW1hIFx1OTcwMFx1ODk4MVx1NzY4NFx1NTkxNlx1OTBFOFx1OEY5M1x1NTE2NVx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIFNub3dMdW1hTWFuYWdlck9wdGlvbnMge1xyXG4gIC8qKiBcdTRFM0JcdTRFQkFcdTU4NkJcdTc2ODQgU25vd0x1bWEgXHU3NkVFXHU1RjU1XHVGRjA4XHU3M0IwXHU1M0Q2XHVGRjFBXHU5NzYyXHU2NzdGXHU2NTM5XHU5MTREXHU3RjZFXHU1NDBFXHU0RTBEXHU3NTI4XHU5MUNEXHU1RUZBXHU3QkExXHU3NDA2XHU1NjY4XHVGRjA5XHUzMDAyICovXHJcbiAgZGlyOiAoKSA9PiBzdHJpbmdcclxuICAvKiogXHU2M0E3XHU1MjM2XHU1M0YwXHU3QUVGXHU1M0UzXHUzMDAyICovXHJcbiAgcG9ydDogKCkgPT4gbnVtYmVyXHJcbiAgLyoqIFx1NjNBN1x1NTIzNlx1NTNGMFx1NUJDNlx1NzgwMVx1MzAwMiAqL1xyXG4gIHBhc3N3b3JkOiAoKSA9PiBzdHJpbmdcclxuICAvKiogXHU0RkREXHU1QjU4XHVGRjA4XHU2MjE2XHU2NTM5XHU2Mzg5XHVGRjA5XHU2M0E3XHU1MjM2XHU1M0YwXHU1QkM2XHU3ODAxXHVGRjFCYXV0bz10cnVlIFx1ODg2OFx1NzkzQVx1NjYyRlx1NjNEMlx1NEVGNlx1ODFFQVx1NTJBOFx1NzUxRlx1NjIxMFx1NzY4NFx1MzAwMiAqL1xyXG4gIHNhdmVQYXNzd29yZDogKHB3OiBzdHJpbmcsIGF1dG86IGJvb2xlYW4pID0+IHZvaWRcclxuICAvKiogXHU2NzNBXHU1NjY4XHU0RUJBIFFRIFx1NTNGN1x1RkYwOFx1NTNFQVx1N0VEOVx1NUI4M1x1NjNBNVx1NTE2NVx1RkYwOVx1MzAwMiAqL1xyXG4gIGJvdFFROiAoKSA9PiBzdHJpbmdcclxuICAvKiogXHU1RjUzXHU1MjREXHU3NTFGXHU2NTQ4XHU3Njg0IE9uZUJvdCBcdTU3MzBcdTU3NDBcdUZGMDhcdTUyMjRcdTY1QURcdTMwMENcdTVERjJcdTdFQ0ZcdTY3MDlcdTVCOUVcdTRGOEJcdTU3MjhcdThERDFcdTMwMERcdTc1MjhcdUZGMDlcdTMwMDIgKi9cclxuICBlbmRwb2ludDogKCkgPT4gT25lQm90RW5kcG9pbnRcclxuICAvKiogXHU2NUU1XHU1RkQ3XHU1MUZBXHU1M0UzXHVGRjA4c25vd2x1bWEgXHU1MzNBXHU1N0RGXHVGRjA5XHUzMDAyICovXHJcbiAgbG9nOiBMb2dTaW5rXHJcbn1cclxuXHJcbi8qKiBcdTVCRjlcdTU5MTZcdTY2QjRcdTk3MzJcdTc2ODRcdTdCQTFcdTc0MDZcdTU2NjhcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBTbm93THVtYU1hbmFnZXIge1xyXG4gIC8qKiBcdTczQjBcdTU3MjhcdTY3MDlcdTZDQTFcdTY3MDlcdTU3MjhcdThGRDBcdTg4NENcdUZGMDhcdTYzQTdcdTUyMzZcdTUzRjBcdTgwRkRcdTU2REVcdThCRERcdUZGMENcdTYyMTZcdTdBRUZcdTUzRTNcdTU3MjhcdTc2RDFcdTU0MkNcdUZGMENcdTYyMTZcdTYzRDJcdTRFRjZcdTU0MkZcdTUyQThcdTc2ODRcdThGREJcdTdBMEJcdThGRDhcdTZEM0JcdTc3NDBcdUZGMDlcdTMwMDIgKi9cclxuICBydW5uaW5nKCk6IFByb21pc2U8Ym9vbGVhbj5cclxuICAvKiogXHU1NDJGXHU1MkE4XHU4QkY3XHU2QzQyXHU4RkQ4XHU2Q0ExXHU3RUQzXHU2NzVGXHVGRjA4XHU5NzYyXHU2NzdGXHU2MjhBXHU2MzA5XHU5NEFFXHU2NjNFXHU3OTNBXHU2MjEwXHUzMDBDXHU2QjYzXHU1NzI4XHU1NDJGXHU1MkE4XHUzMDBEXHVGRjA5XHUzMDAyICovXHJcbiAgaXNTdGFydGluZygpOiBib29sZWFuXHJcbiAgLyoqIFx1NTQyRlx1NTJBOFx1RkYwOFx1OEZERVx1NzBCOVx1NEU1Rlx1NTNFQVx1NEYxQSBzcGF3biBcdTRFMDBcdTZCMjFcdUZGMDlcdTMwMDIgKi9cclxuICBzdGFydCgpOiBQcm9taXNlPFNub3dMdW1hUmVzdWx0PlxyXG4gIC8qKiBcdThCRkIgUVEgXHU4RkRCXHU3QTBCXHU1MjE3XHU4ODY4XHVGRjA4XHU5NzYyXHU2NzdGXHUzMDBDXHU3NzBCXHU3NzBCXHU2NzA5XHU1NEVBXHU0RTlCIFFRIFx1OEZEQlx1N0EwQlx1MzAwRFx1RkYwOVx1MzAwMiAqL1xyXG4gIHByb2Nlc3NlcygpOiBQcm9taXNlPFNub3dMdW1hUHJvY2Vzc1tdPlxyXG4gIC8qKlxyXG4gICAqIFx1OEJBOSBTbm93THVtYSBcdTkxQ0RcdTY1QjBcdTYzQTJcdTZENEJcdTY3RDBcdTRFMkFcdThGREJcdTdBMEJcdTc2N0JcdTVGNTVcdTc2ODRcdThEMjZcdTUzRjdcdUZGMDhcdTVGM0FcdTUyMzZcdTRGNUNcdTVFOUZcdTVCODNcdTc2ODRcdThEMjZcdTUzRjdcdTdGMTNcdTVCNThcdUZGMDlcdTMwMDJcclxuICAgKiBAcGFyYW0gcGlkIFx1OEZEQlx1N0EwQlx1NTNGN1x1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjcwMFx1NjVCMFx1OEZEQlx1N0EwQlx1NEZFMVx1NjA2Rlx1RkYxQlx1NjNBN1x1NTIzNlx1NTNGMFx1NkNBMVx1N0VEOVx1NTZERVx1Njc2NVx1NjVGNlx1NjYyRiBudWxsXHUzMDAyXHJcbiAgICovXHJcbiAgcmVmcmVzaFByb2Nlc3MocGlkOiBudW1iZXIpOiBQcm9taXNlPFNub3dMdW1hUHJvY2VzcyB8IG51bGw+XHJcbiAgLyoqIFx1NTNFQVx1N0VEOVx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1NjNBNVx1NTE2NVx1RkYxQlx1NTIyQlx1NzY4NFx1NTNGN1x1NEUwRFx1NzhCMFx1MzAwMlx1NEYyMCBwaWQgXHU2NUY2XHU1M0VBXHU2M0E1XHU1MTY1XHU4RkQ5XHU0RTAwXHU0RTJBXHU4RkRCXHU3QTBCXHVGRjA4XHU1NDExXHU1QkZDXHU5MDEwXHU4ODRDXHU2M0E1XHU1MTY1XHU3NTI4XHVGRjA5XHUzMDAyICovXHJcbiAgYXR0YWNoQm90KHBpZD86IG51bWJlcik6IFByb21pc2U8QXR0YWNoUmVzdWx0PlxyXG4gIC8qKiBcdTY0QTRcdTk1MDBcdTY3MDBcdThGRDFcdTRFMDBcdTZCMjFcdUZGMDhcdTYyMTZcdTYzMDdcdTVCOUEgcGlkXHVGRjA5XHU3Njg0XHU2M0E1XHU1MTY1XHUzMDAyICovXHJcbiAgdW5sb2FkTGFzdChwaWQ/OiBudW1iZXIpOiBQcm9taXNlPFNub3dMdW1hUmVzdWx0PlxyXG4gIC8qKlxyXG4gICAqIFx1NTQwRVx1NTNGMFx1NUJGOVx1OEQyNlx1RkYwOFx1NzUzMSAvc3RhdHVzIFx1OEY2RVx1OEJFMlx1OUE3MVx1NTJBOFx1RkYwOVx1RkYxQVx1OEJBOVx1MzAwQ1FRIFx1NURGMlx1NjNBNVx1NTE2NVx1MzAwRFx1OERERlx1NEUwQVx1NzcxRlx1NUI5RVx1NzJCNlx1NjAwMVx1MzAwMlxyXG4gICAqIFNub3dMdW1hIFx1NkNBMVx1NTcyOFx1OEREMVx1NjVGNlx1NkNFOFx1NTE2NVx1OTY4Rlx1NEU0Qlx1NkQ4OFx1NTkzMVx1RkYwQ1x1NEY1Q1x1NUU5Rlx1NjVFN1x1N0VEM1x1OEJCQVx1RkYxQlx1NTcyOFx1OEREMVx1NEUxNFx1NjI0Qlx1OTFDQ1x1NjcwOVx1NjcwOVx1NjU0OFx1NzY3Qlx1NUY1NSB0b2tlbiBcdTY1RjZcdTY4MzhcdTVCRjlcdThGREJcdTdBMEJcdTUyMTdcdTg4NjhcdUZGMUFcclxuICAgKiBcdTUzRUFcdTYyOEFcdTMwMENcdThEMjZcdTUzRjdcdTc4NkVcdThCQTRcdTY2MkZcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTMwMERcdTc2ODRcdThGREJcdTdBMEJcdTdCOTdcdTRGNUNcdTVERjJcdTYzQTVcdTUxNjVcdUZGMUJcdThCQTRcdTUxRkFcdTY3NjVcdTRFMERcdTY2MkZcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTc2ODRcdTdBQ0JcdTUyM0JcdTY0QTRcdTk1MDBcdTZDRThcdTUxNjVcdUZGMUJcclxuICAgKiBcdThCQTRcdTRFMERcdTUxRkFcdTUzRjdcdTc2ODRcdTdFRERcdTRFMERcdTUzNDdcdTdFQTdcdTYyMTBcdTVERjJcdTYzQTVcdTUxNjVcdTMwMDJcclxuICAgKiBcdTdFRERcdTRFMERcdTg5RTZcdTUzRDFcdTc2N0JcdTVGNTVcdUZGMUFcdTZDQTEgdG9rZW4gXHU2NUY2XHU1M0VBXHU2MzA5XHU4RkQwXHU4ODRDXHU3MkI2XHU2MDAxXHU1QkY5XHU4RDI2XHUzMDAyXHJcbiAgICogQHBhcmFtIHJ1bm5pbmcgXHU1RjUzXHU1MjREXHU2M0EyXHU2RDRCXHU1MjMwXHU3Njg0IFNub3dMdW1hIFx1OEZEMFx1ODg0Q1x1NzJCNlx1NjAwMVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAqL1xyXG4gIHJlY29uY2lsZUF0dGFjaChydW5uaW5nOiBib29sZWFuKTogUHJvbWlzZTx2b2lkPlxyXG4gIC8qKiBcdThGREVcdTRFMEFcdTRFNEJcdTU0MEVcdTY4MzhcdTVCRjlcdTc2N0JcdTVGNTVcdTc2ODRcdTUzRjdcdUZGMUFcdTRFMERcdTY2MkZcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTVDMzFcdTY0QTRcdTk1MDBcdTkwQTNcdTZCMjFcdTYzQTVcdTUxNjVcdTMwMDIgKi9cclxuICBjb25maXJtTG9naW4odWluOiBzdHJpbmcpOiBQcm9taXNlPGJvb2xlYW4+XHJcbiAgLyoqIFx1NjcwMFx1OEZEMVx1NEUwMFx1NkIyMVx1NURGMlx1NzdFNVx1NzY4NFx1NjNBN1x1NTIzNlx1NTNGMFx1NzY3Qlx1NUY1NVx1N0VEM1x1OEJCQVx1RkYwOFx1NTNFQVx1OEJGQlx1N0YxM1x1NUI1OFx1RkYwQ1x1NEUwRFx1NEYxQVx1ODlFNlx1NTNEMVx1NzY3Qlx1NUY1NVx1RkYwOVx1MzAwMiAqL1xyXG4gIGxvZ2luU3RhdGUoKTogeyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nOyBjb2RlOiBzdHJpbmcgfVxyXG4gIC8qKiBcdTczQjBcdTU3MjhcdTVCNThcdTc2ODRcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQzZcdTc4MDFcdUZGMDhcdTk3NjJcdTY3N0ZcdTMwMENcdTY2M0VcdTc5M0FcdTVCQzZcdTc4MDFcdTMwMERcdTc1MjhcdUZGMENcdTUzRUFcdTU3MjhcdTY3MkNcdTY3M0FcdTk3NjJcdTY3N0ZcdTkxQ0NcdTc3MEJcdTVGOTdcdTUyMzBcdUZGMDlcdTMwMDIgKi9cclxuICBwYXNzd29yZCgpOiBzdHJpbmdcclxuICAvKiogXHU5MUNEXHU3RjZFXHU2M0E3XHU1MjM2XHU1M0YwXHU1QkM2XHU3ODAxXHVGRjFBXHU1MDVDXHU2Mzg5IFNub3dMdW1hIFx1MjE5MiBcdTUyMjBcdTY1RTdcdTUxRURcdTYzNkUgXHUyMTkyIFx1NzUyOFx1NjVCMFx1NUJDNlx1NzgwMVx1OTFDRFx1NTQyRlx1MzAwMiAqL1xyXG4gIHJlc2V0UGFzc3dvcmQoKTogUHJvbWlzZTxTbm93THVtYVJlc3VsdD5cclxuICAvKipcclxuICAgKiBcdTgxRUFcdTYxMDhcdTMwMENcdTYzRDJcdTRFRjZcdTkxNERcdTdGNkVcdTkxQ0NcdTZDQTFcdTY3MDlcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQzZcdTc4MDFcdTMwMDFcdTRGNDYgU25vd0x1bWEgXHU4RkQ4XHU3NTU5XHU3NzQwXHU2NUU3XHU1MUVEXHU2MzZFXHUzMDBEXHVGRjFBXHJcbiAgICogXHU2NUU3XHU1QkM2XHU3ODAxXHU1REYyXHU2NUUwXHU0RUNFXHU1Rjk3XHU3N0U1XHVGRjBDXHU1M0VBXHU4MEZEXHU1MjIwXHU2Mzg5XHU2NUU3XHU1MUVEXHU2MzZFXHU1RTc2XHU3NTFGXHU2MjEwXHU2NUIwXHU1QkM2XHU3ODAxXHVGRjA4XHU2QjYzXHU1NzI4XHU4RkQwXHU4ODRDXHU2NUY2XHU0RjFBXHU1MTQ4XHU1MDVDXHU2Mzg5XHU1QjgzXHVGRjA5XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NjJGXHU1NDI2XHU1MDVBXHU0RTg2XHU4MUVBXHU2MTA4XHVGRjA4dHJ1ZSBcdTg4NjhcdTc5M0FcdTY1RTdcdTUxRURcdTYzNkVcdTVERjJcdTUyMjBcdTMwMDFcdTY1QjBcdTVCQzZcdTc4MDFcdTVERjJcdTRGRERcdTVCNThcdUZGMENcdTkxQ0RcdTU0MkYgU25vd0x1bWEgXHU1NDBFXHU3NTFGXHU2NTQ4XHVGRjA5XHUzMDAyXHJcbiAgICovXHJcbiAgaGVhbE1pc3NpbmdQYXNzd29yZCgpOiBQcm9taXNlPGJvb2xlYW4+XHJcbiAgLyoqIFx1NkUwNVx1N0E3QVx1NjcyQ1x1NkIyMVx1NEYxQVx1OEJERFx1NzY4NFx1N0YxM1x1NUI1OFx1RkYwOFx1NjNBNVx1NTE2NVx1N0VEM1x1OEJCQSAvIFx1NjYzNVx1NzlGMCAvIFx1NjNBN1x1NTIzNlx1NTNGMCB0b2tlblx1RkYwOVx1RkYwQ1x1NEUwRFx1NTJBOFx1NkI2M1x1NTcyOFx1OEZEMFx1ODg0Q1x1NzY4NFx1OEZEQlx1N0EwQlx1MzAwMiAqL1xyXG4gIHJlc2V0KCk6IHZvaWRcclxuICAvKiogXHU2M0QyXHU0RUY2XHU1Mzc4XHU4RjdEXHU2NUY2XHU4QzAzXHU3NTI4XHVGRjFBXHU1M0VBXHU1MTczXHU2Mzg5XHU4MUVBXHU1REYxXHU1NDJGXHU1MkE4XHU3Njg0XHU5MEEzXHU0RTJBXHU4RkRCXHU3QTBCXHUzMDAyICovXHJcbiAgZGlzcG9zZSgpOiB2b2lkXHJcbiAgLyoqIFx1NjNEMlx1NEVGNlx1NTQyRlx1NTJBOFx1NzY4NFx1OTBBM1x1NEUyQSBTbm93THVtYSBcdThGREJcdTdBMEJcdUZGMDhcdTk3NjJcdTY3N0ZcdTYzNkVcdTZCNjRcdTUxQjNcdTVCOUFcdTg5ODFcdTRFMERcdTg5ODFcdTY2M0VcdTc5M0FcdTMwMENcdTUwNUNcdTZCNjJcdTMwMERcdUZGMDlcdTMwMDIgKi9cclxuICByZWFkb25seSBvd25zUHJvY2VzczogYm9vbGVhblxyXG4gIC8qKiBcdTY3MDBcdThGRDFcdTRFMDBcdTZCMjFcdTYzQTVcdTUxNjVcdTc2ODRcdTdFRDNcdThCQkFcdTMwMDIgKi9cclxuICByZWFkb25seSBsYXN0QXR0YWNoOiBBdHRhY2hSZXN1bHRcclxuICAvKiogXHU2NzAwXHU4RkQxXHU0RTAwXHU2QjIxXHU0RUNFXHU4RkRCXHU3QTBCXHU1MjE3XHU4ODY4XHU5MUNDXHU4QkE0XHU1MjMwXHU3Njg0XHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU2NjM1XHU3OUYwXHVGRjA4XHU4RkQ4XHU2Q0ExXHU4QkE0XHU1MjMwXHU1QzMxXHU2NjJGXHU3QTdBXHU0RTMyXHVGRjA5XHUzMDAyICovXHJcbiAgcmVhZG9ubHkgYm90Tmlja25hbWU6IHN0cmluZ1xyXG4gIC8qKiBcdTYzQTdcdTUyMzZcdTUzRjBcdTU3MzBcdTU3NDBcdUZGMDhcdTk3NjJcdTY3N0ZcdTMwMENcdTYyNTNcdTVGMDBcdTYzQTdcdTUyMzZcdTUzRjBcdTMwMERcdTc1MjhcdUZGMDlcdTMwMDIgKi9cclxuICByZWFkb25seSB3ZWJ1aVVybDogc3RyaW5nXHJcbn1cclxuXHJcbi8qKiBcdTdCNDlcdTYzQTdcdTUyMzZcdTUzRjBcdThENzdcdTY3NjVcdTc2ODRcdTY3MDBcdTk1N0ZcdTY1RjZcdTk1RjRcdTRFMEVcdThGNkVcdThCRTJcdTk1RjRcdTk2OTRcdUZGMDhcdTZCRUJcdTc5RDJcdUZGMDlcdTMwMDIgKi9cclxuY29uc3QgU1RBUlRfVElNRU9VVCA9IDIwMDAwXHJcbmNvbnN0IFNUQVJUX0lOVEVSVkFMID0gNTAwXHJcblxyXG4vKiogXHU2M0E1XHU1MTY1XHU3MkI2XHU2MDAxXHU1QkY5XHU4RDI2XHVGRjFBXHU4RkRCXHU3QTBCXHU1MjE3XHU4ODY4XHU2ODM4XHU1QkY5XHU3Njg0XHU2NzAwXHU1QzBGXHU5NUY0XHU5Njk0XHVGRjA4L3N0YXR1cyBcdTRFMjRcdTc5RDJcdTRFMDBcdThGNkVcdUZGMENcdTUyMkJcdTZCQ0ZcdThGNkVcdTkwRkRcdTYyNTNcdTYyNzBcdTYzQTdcdTUyMzZcdTUzRjBcdUZGMDlcdTMwMDIgKi9cclxuY29uc3QgUkVDT05DSUxFX0lOVEVSVkFMID0gNTAwMFxyXG4vKiogXHU2M0E1XHU1MTY1XHU3MkI2XHU2MDAxXHU1QkY5XHU4RDI2XHVGRjFBXHU1MjFBXHU2M0E1XHU1MTY1XHU2MjEwXHU1MjlGXHU3Njg0XHU1QkJEXHU5NjUwXHU2NzFGXHVGRjA4XHU2QkVCXHU3OUQyXHVGRjA5XHVGRjBDaG9vayBcdThGREVcdTYzQTVcdThGRDhcdTZDQTFcdTVFRkFcdTU5N0RcdTc2ODRcdThGRDlcdTUxRTBcdTc5RDJcdTUxODVcdTUzRUFcdTg4NjVcdTRFMERcdTRGNUNcdTVFOUZcdTMwMDIgKi9cclxuY29uc3QgUkVDT05DSUxFX0dSQUNFID0gMTUwMDBcclxuXHJcbi8qKiBcdThGNkNcdTUzRDEgU25vd0x1bWEgXHU4RjkzXHU1MUZBXHU2NUY2XHU0RkREXHU3NTU5XHU3Njg0XHU4ODRDXHVGRjFBXHU1NDRBXHU4QjY2L1x1OTUxOVx1OEJFRlx1MzAwMVx1NjNBNVx1NTE2NVx1NkQ0MVx1N0EwQlx1RkYwOEhvb2tcdUZGMDlcdTMwMDFPbmVCb3QgXHU3MkI2XHU2MDAxXHU0RTBFXHU1NDJGXHU1MkE4XHU2ODA3XHU4QkIwXHUzMDAyICovXHJcbmNvbnN0IFJFTEFZX0tFRVAgPSAvXFxiKD86V0FSTnxFUlJPUnxGQVRBTClcXGJ8XFxbSG9va1xcXXxcXFtPbmVCb3RbLlxcXV18U25vd0x1bWEgc3RhcnRpbmcvXHJcbi8qKiBcdTdGQTRcdTYyMTBcdTU0NThcdTk4ODRcdTcwRURcdTUzRUFcdTU3MjhcdTU5MzFcdThEMjVcdTY1RjZcdTRGRERcdTc1NTlcdUZGMUFmYWlsZWQ9MCBcdTY2MkZcdTRGOEJcdTg4NENcdTdFREZcdThCQTFcdUZGMENcdTZDQTFcdTY3MDlcdTYzOTJcdTk2OUNcdTRFRjdcdTUwM0NcdTMwMDIgKi9cclxuY29uc3QgUkVMQVlfV0FSTVVQX0ZBSUxFRCA9IC9tZW1iZXIgd2FybXVwIGNvbXBsZXRlZC4qZmFpbGVkPVsxLTldL1xyXG5cclxuLyoqXHJcbiAqIFx1N0I0OVx1NEUwMFx1NEUwQlx1MzAwMlxyXG4gKiBAcGFyYW0gbXMgXHU2QkVCXHU3OUQyXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NTIzMFx1NzBCOVx1NTQwRSByZXNvbHZlXHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiBzbGVlcChtczogbnVtYmVyKTogUHJvbWlzZTx2b2lkPiB7XHJcbiAgcmV0dXJuIG5ldyBQcm9taXNlKChyZXNvbHZlKSA9PiB7XHJcbiAgICBzZXRUaW1lb3V0KHJlc29sdmUsIG1zKVxyXG4gIH0pXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBTbm93THVtYSBcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQzZcdTc4MDFcdTc2ODRcdTVGM0FcdTVFQTZcdTg5ODFcdTZDNDJcdUZGMDhcdTU0OENcdTVCODNcdTgxRUFcdTVERjFcdTc2ODRcdTg5QzRcdTUyMTlcdTRFMDBcdTgxRjRcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIHB3IFx1NUY4NVx1NjhDMFx1NjdFNVx1NzY4NFx1NUJDNlx1NzgwMVx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTZDQTFcdTZFRTFcdThEQjNcdTc2ODRcdTkwQTNcdTUxRTBcdTY3NjFcdUZGMUJcdTdBN0FcdTY1NzBcdTdFQzQgPSBcdTU0MDhcdTY4M0NcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBwYXNzd29yZFByb2JsZW1zKHB3OiBzdHJpbmcpOiBzdHJpbmdbXSB7XHJcbiAgY29uc3QgdGV4dCA9IFN0cmluZyhwdyB8fCAnJylcclxuICBjb25zdCBydWxlczogQXJyYXk8W2Jvb2xlYW4sIHN0cmluZ10+ID0gW1xyXG4gICAgW3RleHQubGVuZ3RoID49IDEwLCAnXHU4MUYzXHU1QzExIDEwIFx1NEY0RCddLFxyXG4gICAgWy9bYS16XS8udGVzdCh0ZXh0KSwgJ1x1ODk4MVx1NjcwOVx1NUMwRlx1NTE5OVx1NUI1N1x1NkJDRCddLFxyXG4gICAgWy9bQS1aXS8udGVzdCh0ZXh0KSwgJ1x1ODk4MVx1NjcwOVx1NTkyN1x1NTE5OVx1NUI1N1x1NkJDRCddLFxyXG4gICAgWy9bXkEtWmEtejAtOVxcc10vLnRlc3QodGV4dCksICdcdTg5ODFcdTY3MDlcdTdCMjZcdTUzRjdcdUZGMDhcdTZCRDRcdTU5ODIgISBAICNcdUZGMDknXSxcclxuICAgIFshL1xccy8udGVzdCh0ZXh0KSwgJ1x1NEUwRFx1ODBGRFx1NjcwOVx1N0E3QVx1NjgzQyddLFxyXG4gIF1cclxuICByZXR1cm4gcnVsZXMuZmlsdGVyKChbb2tdKSA9PiAhb2spLm1hcCgoWywgd2h5XSkgPT4gd2h5KVxyXG59XHJcblxyXG4vKipcclxuICogXHU3NTFGXHU2MjEwXHU2RUUxXHU4REIzIFNub3dMdW1hIFx1ODlDNFx1NTIxOVx1NzY4NFx1NUYzQVx1NUJDNlx1NzgwMVx1RkYxQVx1MjI2NTEwIFx1NEY0RFx1MzAwMVx1NjcwOVx1NTkyN1x1NUMwRlx1NTE5OVx1NTQ4Q1x1N0IyNlx1NTNGN1x1MzAwMVx1NjVFMFx1N0E3QVx1NjgzQ1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTVCQzZcdTc4MDFcdUZGMDhcdTRFMERcdTg5ODFcdTUxOTlcdThGREJcdTY1RTVcdTVGRDdcdUZGMDlcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBnZW5lcmF0ZVBhc3N3b3JkKCk6IHN0cmluZyB7XHJcbiAgY29uc3QgYm9keSA9IHJhbmRvbUJ5dGVzKDE4KS50b1N0cmluZygnYmFzZTY0dXJsJykucmVwbGFjZSgvWy1fXS9nLCAnJylcclxuICByZXR1cm4gYEFiJHtib2R5LnNsaWNlKDAsIDE2KX0jOSFgXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTUzRUFcdTYzMTFcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTYyNDBcdTU3MjhcdTc2ODRcdTkwQTNcdTRFMkEgUVEgXHU4RkRCXHU3QTBCXHUzMDAyXHU4QkM2XHU1MjJCXHU0RTBEXHU1MUZBXHU2NzY1XHU1QzMxXHU4RkQ0XHU1NkRFIG51bGxcdUZGMDhcdTVCODFcdTUzRUZcdTRFMERcdTYzQTVcdTUxNjVcdUZGMDlcdTMwMDJcclxuICpcclxuICogXHU4QkE0XHU0RTBEXHU1MUZBXHU1M0Y3XHU3Njg0XHU4RkRCXHU3QTBCXHU0RTBEXHU2M0E1XHU1MTY1XHVGRjFBUVEgXHU5MDAwXHU1MUZBXHU3NjdCXHU1RjU1XHU1NDBFXHU4RkRCXHU3QTBCXHU4RkQ4XHU1NzI4XHVGRjBDXHU0RjQ2IFNub3dMdW1hIFx1OEJBNFx1NEUwRFx1NTFGQVx1NUI4M1x1NzY3Qlx1NUY1NVx1NzY4NFx1NjYyRlx1NTRFQVx1NEUyQVx1NTNGN1x1RkYwQ1xyXG4gKiBcdTYzQTVcdThGREJcdTUzQkJcdTUzRUFcdTRGMUFcdTVGOTdcdTUyMzBcdTRFMDBcdTRFMkFcdThGREVcdTRFMERcdTRFMEFcdTc2ODQgaG9va1x1RkYwQ1x1OEZEOFx1NEYxQVx1NjI4QVx1MzAwQ1x1NkNBMVx1NjNBNVx1NEUwQVx1MzAwRFx1OTUxOVx1NjJBNVx1NjIxMFx1MzAwQ1x1NURGMlx1NjNBNVx1NTE2NVx1MzAwRFx1MzAwMlxyXG4gKiBcdTVERjJcdTdFQ0ZcdThCQTRcdTUxRkFcdTY2MkZcdTUyMkJcdTc2ODRcdTUzRjdcdTc2ODRcdThGREJcdTdBMEJcdTZDMzhcdThGRENcdTRFMERcdTc4QjBcdTMwMDJcclxuICogQHBhcmFtIGxpc3QgXHU2M0E3XHU1MjM2XHU1M0YwXHU3RUQ5XHU3Njg0XHU4RkRCXHU3QTBCXHU1MjE3XHU4ODY4XHUzMDAyXHJcbiAqIEBwYXJhbSBib3RVaW4gXHU2NzNBXHU1NjY4XHU0RUJBIFFRIFx1NTNGN1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTkwMDlcdTRFMkRcdTc2ODRcdThGREJcdTdBMEJcdTRFMEVcdThCRjRcdTY2MEVcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBwaWNrQm90UHJvY2VzcyhsaXN0OiByZWFkb25seSBTbm93THVtYVByb2Nlc3NbXSwgYm90VWluOiBzdHJpbmcpOiBCb3RQcm9jZXNzUGljayB7XHJcbiAgY29uc3QgYm90ID0gU3RyaW5nKGJvdFVpbiB8fCAnJykudHJpbSgpXHJcbiAgY29uc3QgYWxsID0gWy4uLmxpc3RdXHJcbiAgY29uc3QgbWluZSA9IGFsbC5maWx0ZXIoKGl0ZW0pID0+IGl0ZW0udWluID09PSBib3QpXHJcbiAgaWYgKG1pbmUubGVuZ3RoID4gMSkgcmV0dXJuIHsgcHJvYzogbnVsbCwgcmVhc29uOiAnXHU2NzA5XHU1OTFBXHU0RTJBXHU4RkRCXHU3QTBCXHU1OEYwXHU3OUYwXHU2NjJGXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHVGRjBDXHU0RTNBXHU1Qjg5XHU1MTY4XHU4RDc3XHU4OUMxXHU0RTBEXHU2M0E1XHU1MTY1JyB9XHJcbiAgY29uc3Qgb25seSA9IG1pbmVbMF1cclxuICBpZiAob25seSkgcmV0dXJuIHsgcHJvYzogb25seSwgcmVhc29uOiAnJyB9XHJcbiAgY29uc3QgdW5rbm93biA9IGFsbC5maWx0ZXIoKGl0ZW0pID0+ICFpdGVtLnVpbilcclxuICBpZiAodW5rbm93bi5sZW5ndGggPiAxKSB7XHJcbiAgICByZXR1cm4ge1xyXG4gICAgICBwcm9jOiBudWxsLFxyXG4gICAgICByZWFzb246XHJcbiAgICAgICAgJ1Nub3dMdW1hIFx1OEJBNFx1NEUwRFx1NTFGQVx1OEZEOVx1NTFFMFx1NEUyQSBRUSBcdThGREJcdTdBMEJcdTc2N0JcdTVGNTVcdTc2ODRcdTY2MkZcdTU0RUFcdTRFMkFcdTUzRjdcdUZGMENcdTRFM0FcdTVCODlcdTUxNjhcdThENzdcdTg5QzFcdTRFMERcdTYzQTVcdTUxNjVcdTMwMDJcdTUzRUFcdTVGMDBcdTc3NDBcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTkwQTNcdTRFMkEgUVEgXHU1MThEXHU3MEI5XHU0RTAwXHU2QjIxXHUzMDBDXHU2M0E1XHU1MTY1XHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHUzMDBEJyxcclxuICAgIH1cclxuICB9XHJcbiAgY29uc3QgbG9uZSA9IHVua25vd25bMF1cclxuICBpZiAobG9uZSkge1xyXG4gICAgcmV0dXJuIHtcclxuICAgICAgcHJvYzogbnVsbCxcclxuICAgICAgcmVhc29uOiBgJHtsb25lLnBpZH0gXHU4RkRCXHU3QTBCXHU3Njg0IFFRIFx1NjcyQVx1NzY3Qlx1NUY1NVx1RkYwQ1x1OEJGN1x1NTE0OFx1NzY3Qlx1NUY1NSAke2JvdH0gXHU3Njg0IFFRIFx1NUJBMlx1NjIzN1x1N0FFRmAsXHJcbiAgICB9XHJcbiAgfVxyXG4gIHJldHVybiB7IHByb2M6IG51bGwsIHJlYXNvbjogYFx1OEJGN1x1NjI1M1x1NUYwMCAke2JvdH0gXHU3Njg0IFFRIFx1NUJBMlx1NjIzN1x1N0FFRmAgfVxyXG59XHJcblxyXG4vKipcclxuICogXHU2MjhBXHUzMDBDXHU4QkZCIFFRIFx1OEZEQlx1N0EwQlx1NTIxN1x1ODg2OFx1NTkzMVx1OEQyNVx1MzAwRFx1NzY4NFx1OTUxOVx1OEJFRlx1N0ZGQlx1NjIxMFx1NEUzQlx1NEVCQVx1ODBGRFx1NjRDRFx1NEY1Q1x1NzY4NFx1OEJERFx1RkYxQVxyXG4gKiBcdTVCQzZcdTc4MDFcdTVCRjlcdTRFMERcdTRFMEFcdUZGMDh1bmF1dGhvcml6ZWRcdUZGMDlcdTY1RjZcdUZGMENcdTVGMTVcdTVCRkNcdTRFM0JcdTRFQkFcdTUzQkJcdTk3NjJcdTY3N0ZcdTcwQjlcdTMwMENcdTkxQ0RcdTdGNkVcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQzZcdTc4MDFcdTMwMERcdUZGMENcdTgwMENcdTRFMERcdTY2MkZcdTUzRUFcdTc1MjlcdTRFMDBcdTUzRTVcdTMwMENcdTVCQzZcdTc4MDFcdTk1MTlcdThCRUZcdTMwMERcdTMwMDJcclxuICogQHBhcmFtIGVycm9yIFx1NjM1NVx1ODNCN1x1NTIzMFx1NzY4NFx1OTUxOVx1OEJFRlx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTdFRDlcdTRFM0JcdTRFQkFcdTc3MEJcdTc2ODRcdThCRjRcdTY2MEVcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBkZXNjcmliZVByb2Nlc3NMaXN0RXJyb3IoZXJyb3I6IHVua25vd24pOiBzdHJpbmcge1xyXG4gIGNvbnN0IG1lc3NhZ2UgPSAoZXJyb3IgYXMgRXJyb3IpLm1lc3NhZ2VcclxuICBpZiAoZXJyb3IgaW5zdGFuY2VvZiBTbm93THVtYVdlYlVpRXJyb3IgJiYgZXJyb3IuY29kZSA9PT0gJ3VuYXV0aG9yaXplZCcpIHtcclxuICAgIHJldHVybiBgJHttZXNzYWdlfVx1RkYxQVx1NjNEMlx1NEVGNlx1NEZERFx1NUI1OFx1NzY4NFx1NUJDNlx1NzgwMVx1NTQ4Q1x1NUY1M1x1NTI0RFx1NTQyRlx1NTJBOFx1NzY4NCBTbm93THVtYSBcdTc2ODRcdTVCQzZcdTc4MDFcdTRFMERcdTRFMDBcdTgxRjRcdUZGMENcdThCRjdcdTcwQjlcdTUxRkJcdTMwMENcdTkxQ0RcdTdGNkVcdTVCQzZcdTc4MDFcdTMwMERgXHJcbiAgfVxyXG4gIHJldHVybiBtZXNzYWdlXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTUyMUJcdTVFRkEgU25vd0x1bWEgXHU3QkExXHU3NDA2XHU1NjY4XHUzMDAyXHJcbiAqIEBwYXJhbSBvcHRpb25zIFx1ODlDMSBTbm93THVtYU1hbmFnZXJPcHRpb25zXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1N0JBMVx1NzQwNlx1NTY2OFx1NUI5RVx1NEY4Qlx1RkYwOFx1OEZEQlx1N0EwQlx1NTNFNVx1NjdDNFx1NTQ4Q1x1NjNBN1x1NTIzNlx1NTNGMCB0b2tlbiBcdTkwRkRcdTVDMDFcdTg4QzVcdTU3MjhcdTk1RURcdTUzMDVcdTkxQ0NcdUZGMDlcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBjcmVhdGVTbm93THVtYU1hbmFnZXIob3B0aW9uczogU25vd0x1bWFNYW5hZ2VyT3B0aW9ucyk6IFNub3dMdW1hTWFuYWdlciB7XHJcbiAgY29uc3QgeyBkaXIsIHBvcnQsIGJvdFFRLCBlbmRwb2ludCwgbG9nIH0gPSBvcHRpb25zXHJcbiAgY29uc3Qgd2VidWk6IFNub3dMdW1hV2ViVWkgPSBjcmVhdGVTbm93THVtYVdlYlVpKHsgcG9ydCwgcGFzc3dvcmQ6IG9wdGlvbnMucGFzc3dvcmQgfSlcclxuICAvKiogXHU2M0QyXHU0RUY2XHU4MUVBXHU1REYxXHU1NDJGXHU1MkE4XHU3Njg0XHU4RkRCXHU3QTBCXHVGRjFCbnVsbCA9IFx1NEUwRFx1NjYyRlx1NjIxMVx1NEVFQ1x1NTQyRlx1NTJBOFx1NzY4NFx1RkYwQ1x1NjIxNlx1ODAwNVx1NURGMlx1N0VDRlx1OTAwMFx1NTFGQVx1NEU4Nlx1MzAwMiAqL1xyXG4gIGxldCBjaGlsZDogQ2hpbGRQcm9jZXNzIHwgbnVsbCA9IG51bGxcclxuICAvKiogXHU2QjYzXHU1NzI4XHU1NDJGXHU1MkE4XHU0RTJEXHU3Njg0XHU5MEEzXHU0RTAwXHU2QjIxXHU4QzAzXHU3NTI4XHVGRjA4XHU4RkRFXHU3MEI5XHU2MzA5XHU5NEFFXHU2NUY2XHU1OTBEXHU3NTI4XHU1QjgzXHVGRjBDXHU0RTBEXHU5MUNEXHU1OTBEIHNwYXduXHVGRjA5XHUzMDAyICovXHJcbiAgbGV0IHBlbmRpbmc6IFByb21pc2U8U25vd0x1bWFSZXN1bHQ+IHwgbnVsbCA9IG51bGxcclxuICAvKiogXHU2NzAwXHU4RkQxXHU0RTAwXHU2QjIxXHU2M0E1XHU1MTY1XHU3Njg0XHU3RUQzXHU4QkJBXHUzMDAyICovXHJcbiAgbGV0IGxhc3RBdHRhY2g6IEF0dGFjaFJlc3VsdCA9IHsgYXQ6IDAsIG9rOiBmYWxzZSwgbWVzc2FnZTogJycgfVxyXG4gIC8qKiBcdThCQTRcdTRFMERcdTUxRkFcdTUzRjdcdTMwMDFcdTk3NjBcdTRFOEJcdTU0MEVcdTY4MzhcdTVCRjlcdTYyNERcdTYzQTVcdTUxNjVcdTc2ODRcdThGREJcdTdBMEJcdUZGMDhcdTVGNTNcdTUyNERcdTYzQTVcdTUxNjVcdTZENDFcdTdBMEJcdTRFMERcdTRGMUFcdTRFQTdcdTc1MUZcdUZGMENcdTc1NTlcdTdFRDkgT25lQm90IFx1OEZERVx1NjNBNVx1NUM0Mlx1NjNBNVx1NEUwQVx1NTQwRVx1NzY4NFx1NjgzOFx1NUJGOVx1RkYwOVx1MzAwMiAqL1xyXG4gIGxldCBwZW5kaW5nVmVyaWZ5OiBudW1iZXIgfCBudWxsID0gbnVsbFxyXG4gIC8qKiBcdTY3MkNcdTZCMjFcdTc1MzFcdTYyMTFcdTRFRUNcdTYzQTVcdTUxNjVcdTc2ODRcdTkwQTNcdTRFMkFcdThGREJcdTdBMEJcdTUzRjdcdUZGMDhcdTUyMDdcdTYzNjJcdTUyQTlcdTc0MDZcdTUzRjdcdTMwMDFcdTY0QTRcdTk1MDBcdTYzQTVcdTUxNjVcdTY1RjZcdTc1MjhcdUZGMDlcdTMwMDIgKi9cclxuICBsZXQgbGFzdEluamVjdGVkUGlkOiBudW1iZXIgfCBudWxsID0gbnVsbFxyXG4gIC8qKiBcdTdGMTNcdTVCNThcdTkxQ0NcdTc2ODRcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTY2MzVcdTc5RjBcdUZGMDgvc3RhdHVzIFx1NjYyRlx1NTQwQ1x1NkI2NVx1NjJGQ1x1NzY4NFx1RkYwQ1x1NTNFQVx1ODBGRFx1OEJGQlx1N0YxM1x1NUI1OFx1RkYwOVx1MzAwMiAqL1xyXG4gIGxldCBib3ROaWNrbmFtZSA9ICcnXHJcbiAgLyoqIFx1OEZEOVx1NEUyQVx1NjYzNVx1NzlGMFx1NUJGOVx1NUU5NFx1NzY4NFx1NjYyRlx1NTRFQVx1NEUyQVx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1RkYxQlx1NjM2Mlx1NEU4Nlx1NTNGN1x1NUMzMVx1NEY1Q1x1NUU5Rlx1NjVFN1x1NjYzNVx1NzlGMFx1MzAwMiAqL1xyXG4gIGxldCBib3ROaWNrbmFtZUZvciA9ICcnXHJcbiAgLyoqIFx1NEUwQVx1NEUwMFx1NkIyMVx1NjgzOFx1NUJGOVx1OEZEQlx1N0EwQlx1NTIxN1x1ODg2OFx1NzY4NFx1NjVGNlx1OTVGNFx1RkYwOFx1NUJGOVx1OEQyNlx1ODI4Mlx1NkQ0MVx1NzUyOFx1RkYwOVx1MzAwMiAqL1xyXG4gIGxldCBsYXN0UmVjb25jaWxlQXQgPSAwXHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NEVDRVx1OEZEQlx1N0EwQlx1NTIxN1x1ODg2OFx1OTFDQ1x1OEJBNFx1NEUwMFx1OTA0RFx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1NzY4NFx1NjYzNVx1NzlGMFx1RkYwQ1x1NTE5OVx1OEZEQlx1N0YxM1x1NUI1OFx1MzAwMlxyXG4gICAqIEBwYXJhbSBsaXN0IFNub3dMdW1hIFx1NzcwQlx1NTIzMFx1NzY4NCBRUSBcdThGREJcdTdBMEJcdTUyMTdcdTg4NjhcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiByZW1lbWJlckJvdE5pY2tuYW1lKGxpc3Q6IFNub3dMdW1hUHJvY2Vzc1tdKTogdm9pZCB7XHJcbiAgICBjb25zdCBib3QgPSBib3RRUSgpXHJcbiAgICBpZiAoYm90Tmlja25hbWVGb3IgIT09IGJvdCkge1xyXG4gICAgICBib3ROaWNrbmFtZSA9ICcnXHJcbiAgICAgIGJvdE5pY2tuYW1lRm9yID0gYm90XHJcbiAgICB9XHJcbiAgICBjb25zdCBmb3VuZCA9IGxpc3QuZmluZCgoaXRlbSkgPT4gaXRlbS51aW4gPT09IGJvdCAmJiBpdGVtLm5pY2tuYW1lKVxyXG4gICAgaWYgKGZvdW5kKSBib3ROaWNrbmFtZSA9IGZvdW5kLm5pY2tuYW1lXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTYzRDJcdTRFRjZcdTU0MkZcdTUyQThcdTc2ODRcdTkwQTNcdTRFMkFcdThGREJcdTdBMEJcdThGRDhcdTZEM0JcdTc3NDBcdTU0MTdcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdThGREJcdTdBMEJcdTVCNThcdTU3MjhcdTRFMTRcdTZDQTFcdTkwMDBcdTUxRkFcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBhbGl2ZSgpOiBib29sZWFuIHtcclxuICAgIHJldHVybiBCb29sZWFuKGNoaWxkICYmIGNoaWxkLmV4aXRDb2RlID09PSBudWxsICYmICFjaGlsZC5raWxsZWQpXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTdGNTFcdTUxNzNcdTdBRUZcdTUzRTMvXHU2M0E1XHU1M0UzXHU2NzA5XHU2Q0ExXHU2NzA5XHU1NENEXHU1RTk0XHVGRjA4XHU4MEZEXHU1NENEXHU1RTk0ID0gXHU1REYyXHU3RUNGXHU2NzA5XHU1QjlFXHU0RjhCXHU1NzI4XHU4REQxXHVGRjBDXHU1MjJCXHU4RDc3XHU3QjJDXHU0RThDXHU0RTJBXHVGRjA5XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NjJGXHU1NDI2XHU1REYyXHU1NzI4XHU4RkQwXHU4ODRDXHUzMDAyXHJcbiAgICovXHJcbiAgYXN5bmMgZnVuY3Rpb24gcHJvYmVMaXN0ZW5pbmcoKTogUHJvbWlzZTxib29sZWFuPiB7XHJcbiAgICBpZiAoYXdhaXQgZ2F0ZXdheUhlYWx0aHkoZW5kcG9pbnQoKSkpIHJldHVybiB0cnVlXHJcbiAgICBjb25zdCB0YXJnZXQgPSBlbmRwb2ludEhvc3RQb3J0KGVuZHBvaW50KCkuaHR0cFVybCkgPz8gZW5kcG9pbnRIb3N0UG9ydChlbmRwb2ludCgpLndzVXJsKVxyXG4gICAgcmV0dXJuIHRhcmdldCA/IHBvcnRPcGVuKHRhcmdldCkgOiBmYWxzZVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU2MjdFXHU1MUZBXHU1MzYwXHU3NzQwXHU2M0E3XHU1MjM2XHU1M0YwXHU3QUVGXHU1M0UzXHUzMDAxXHU0RTE0XHU3ODZFXHU1QjlFXHU2NjJGXHU5MTREXHU3RjZFXHU3NkVFXHU1RjU1XHU5MUNDXHU5MEEzXHU0RUZEIFNub3dMdW1hIFx1NzY4NFx1OEZEQlx1N0EwQlx1RkYwOFx1OTFDRFx1N0Y2RVx1NUJDNlx1NzgwMVx1NjVGNlx1ODk4MVx1NTE0OFx1NTA1Q1x1NjM4OVx1NUI4M1x1RkYwOVx1MzAwMlxyXG4gICAqIFx1NTNFQVx1OEJBNFx1OERFRlx1NUY4NFx1NTcyOCBTbm93THVtYSBcdTc2RUVcdTVGNTVcdTRFMEJcdTc2ODRcdThGREJcdTdBMEJcdUZGMUFcdTUyMkJcdTc2ODRcdTdBMEJcdTVFOEZcdTUzNjBcdTc3NDBcdThGRDlcdTRFMkFcdTdBRUZcdTUzRTNcdTVDMzFcdTRFMERcdTUyQThcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdThGREJcdTdBMEJcdTUzRjdcdUZGMUJcdTYyN0VcdTRFMERcdTUyMzBcdTdFRDkgMFx1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIGZpbmRSdW5uaW5nUGlkKCk6IFByb21pc2U8bnVtYmVyPiB7XHJcbiAgICBjb25zdCBpbnN0ID0gZGV0ZWN0SW5zdGFsbChkaXIoKSlcclxuICAgIGlmICghaW5zdC5pbnN0YWxsZWQpIHJldHVybiAwXHJcbiAgICBjb25zdCBvdXQgPSBhd2FpdCBuZXcgUHJvbWlzZTxzdHJpbmc+KChyZXNvbHZlKSA9PiB7XHJcbiAgICAgIGV4ZWNGaWxlKCduZXRzdGF0JywgWyctYW5vJywgJy1wJywgJ1RDUCddLCB7IHdpbmRvd3NIaWRlOiB0cnVlIH0sIChlcnJvciwgc3Rkb3V0KSA9PlxyXG4gICAgICAgIHJlc29sdmUoU3RyaW5nKHN0ZG91dCB8fCAnJykpLFxyXG4gICAgICApXHJcbiAgICB9KVxyXG4gICAgY29uc3QgbGluZSA9IG91dFxyXG4gICAgICAuc3BsaXQoL1xccj9cXG4vKVxyXG4gICAgICAuZmluZCgoaXRlbSkgPT4gbmV3IFJlZ0V4cChgMTI3XFxcXC4wXFxcXC4wXFxcXC4xOiR7cG9ydCgpfVxcXFxzK1xcXFxTK1xcXFxzK0xJU1RFTklOR2ApLnRlc3QoaXRlbSkpXHJcbiAgICBjb25zdCBwaWQgPSBOdW1iZXIobGluZSA/IGxpbmUudHJpbSgpLnNwbGl0KC9cXHMrLykucG9wKCkgOiAwKVxyXG4gICAgaWYgKCFwaWQpIHJldHVybiAwXHJcbiAgICBjb25zdCBleGVQYXRoID0gYXdhaXQgbmV3IFByb21pc2U8c3RyaW5nPigocmVzb2x2ZSkgPT4ge1xyXG4gICAgICBleGVjRmlsZShcclxuICAgICAgICAncG93ZXJzaGVsbC5leGUnLFxyXG4gICAgICAgIFsnLU5vUHJvZmlsZScsICctTm9uSW50ZXJhY3RpdmUnLCAnLUNvbW1hbmQnLCBgKEdldC1Qcm9jZXNzIC1JZCAke3BpZH0pLlBhdGhgXSxcclxuICAgICAgICB7IHdpbmRvd3NIaWRlOiB0cnVlIH0sXHJcbiAgICAgICAgKGVycm9yLCBzdGRvdXQpID0+IHJlc29sdmUoU3RyaW5nKHN0ZG91dCB8fCAnJykudHJpbSgpKSxcclxuICAgICAgKVxyXG4gICAgfSlcclxuICAgIHJldHVybiBleGVQYXRoLnRvTG93ZXJDYXNlKCkuc3RhcnRzV2l0aChpbnN0LmRpci50b0xvd2VyQ2FzZSgpKSA/IHBpZCA6IDBcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1ODFFQVx1NjEwOFx1MzAwQ1x1NjNEMlx1NEVGNlx1OTE0RFx1N0Y2RVx1OTFDQ1x1NkNBMVx1NjcwOVx1NjNBN1x1NTIzNlx1NTNGMFx1NUJDNlx1NzgwMVx1MzAwMVx1NEY0NiBTbm93THVtYSBcdThGRDhcdTc1NTlcdTc3NDBcdTY1RTdcdTUxRURcdTYzNkVcdTMwMERcdTMwMDJcclxuICAgKiBcdTUxNzhcdTU3OEJcdTU3M0FcdTY2NkZcdUZGMUFcdTYzRDJcdTRFRjZcdTY1NzBcdTYzNkVcdTc2RUVcdTVGNTVcdTg4QUJcdTZFMDVcdTdBN0EgLyBcdTkxQ0RcdTg4QzVcdUZGMENcdTRGNDYgU25vd0x1bWEgXHU2Q0ExXHU5MUNEXHU4OEM1XHVGRjBDXHU1QjgzXHU3Njg0IGNvbmZpZy93ZWJ1aS5qc29uIFx1OEZEOFx1NTcyOFx1MzAwMlxyXG4gICAqIFx1NjVFN1x1NUJDNlx1NzgwMVx1NkNBMVx1NTczMFx1NjVCOVx1NjI3RVx1NTZERVx1Njc2NVx1RkYwQ1x1NTNFQVx1ODBGRFx1NTA1Q1x1NjM4OVx1NkI2M1x1NTcyOFx1OEZEMFx1ODg0Q1x1NzY4NFx1NUI5RVx1NEY4Qlx1MzAwMVx1NTIyMFx1NjM4OVx1NTFFRFx1NjM2RVx1RkYwQ1x1NTE4RFx1NzUxRlx1NjIxMFx1NEUwMFx1NEUyQVx1NjVCMFx1NUJDNlx1NzgwMVx1NUI1OFx1OEZEQlx1OTE0RFx1N0Y2RVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjYyRlx1NTQyNlx1NTA1QVx1NEU4Nlx1ODFFQVx1NjEwOFx1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIGhlYWxNaXNzaW5nUGFzc3dvcmQoKTogUHJvbWlzZTxib29sZWFuPiB7XHJcbiAgICBpZiAob3B0aW9ucy5wYXNzd29yZCgpKSByZXR1cm4gZmFsc2VcclxuICAgIGNvbnN0IGluc3QgPSBkZXRlY3RJbnN0YWxsKGRpcigpKVxyXG4gICAgaWYgKCFpbnN0Lmluc3RhbGxlZCkgcmV0dXJuIGZhbHNlXHJcbiAgICBjb25zdCBjcmVkZW50aWFsRmlsZSA9IGpvaW4oaW5zdC5kaXIsICdjb25maWcnLCAnd2VidWkuanNvbicpXHJcbiAgICBpZiAoIWV4aXN0c1N5bmMoY3JlZGVudGlhbEZpbGUpKSByZXR1cm4gZmFsc2VcclxuICAgIC8vIFx1NTFFRFx1NjM2RVx1NTNFQVx1NTcyOFx1NTQyRlx1NTJBOFx1NjVGNlx1OEJGQlx1NTNENlx1RkYxQVx1NEUwRFx1OTFDRFx1NTQyRlx1NUMzMVx1NjM2Mlx1NEUwRFx1NjM4OVx1NUJDNlx1NzgwMVx1RkYwQ1x1NjI0MFx1NEVFNVx1NTE0OFx1NjI4QVx1NkI2M1x1NTcyOFx1OEZEMFx1ODg0Q1x1NzY4NFx1NUI5RVx1NEY4Qlx1NTA1Q1x1NjM4OVxyXG4gICAgaWYgKGNoaWxkKSB7XHJcbiAgICAgIHRyeSB7XHJcbiAgICAgICAgY2hpbGQua2lsbCgpXHJcbiAgICAgIH0gY2F0Y2gge1xyXG4gICAgICAgIC8vIFx1NURGMlx1N0VDRlx1OTAwMFx1NEU4NlxyXG4gICAgICB9XHJcbiAgICB9IGVsc2UgaWYgKGF3YWl0IHdlYnVpLnJ1bm5pbmcoKSkge1xyXG4gICAgICBjb25zdCBwaWQgPSBhd2FpdCBmaW5kUnVubmluZ1BpZCgpXHJcbiAgICAgIGlmICghcGlkKSByZXR1cm4gZmFsc2UgLy8gXHU3QUVGXHU1M0UzXHU4OEFCXHU1MjJCXHU3Njg0XHU3QTBCXHU1RThGXHU1MzYwXHU3NzQwXHVGRjBDXHU1MjJCXHU0RTcxXHU1MkE4XHJcbiAgICAgIHRyeSB7XHJcbiAgICAgICAgcHJvY2Vzcy5raWxsKHBpZClcclxuICAgICAgfSBjYXRjaCAoZXJyb3IpIHtcclxuICAgICAgICBsb2cud2FybihgXHU4MUVBXHU2MTA4XHU2M0E3XHU1MjM2XHU1M0YwXHU1QkM2XHU3ODAxXHU1OTMxXHU4RDI1XHVGRjFBXHU1MDVDXHU0RTBEXHU2Mzg5IFNub3dMdW1hXHVGRjA4JHsoZXJyb3IgYXMgRXJyb3IpLm1lc3NhZ2V9XHVGRjA5YClcclxuICAgICAgICByZXR1cm4gZmFsc2VcclxuICAgICAgfVxyXG4gICAgfVxyXG4gICAgZm9yIChsZXQgaSA9IDA7IGkgPCAyMCAmJiAoYXdhaXQgd2VidWkucnVubmluZygpKTsgaSArPSAxKSBhd2FpdCBzbGVlcCg1MDApXHJcbiAgICB0cnkge1xyXG4gICAgICB1bmxpbmtTeW5jKGNyZWRlbnRpYWxGaWxlKVxyXG4gICAgfSBjYXRjaCB7XHJcbiAgICAgIC8vIFx1NTIyMFx1NEUwRFx1NjM4OVx1NUMzMVx1N0VFN1x1N0VFRFx1NzUxRlx1NjIxMFx1NUJDNlx1NzgwMVx1RkYwQ1x1NEUwQlx1NkIyMVx1NTQyRlx1NTJBOFx1NTNFRlx1ODBGRFx1NEVDRFx1NzEzNlx1NzY3Qlx1NUY1NVx1NEUwRFx1NEUwQVxyXG4gICAgfVxyXG4gICAgb3B0aW9ucy5zYXZlUGFzc3dvcmQoZ2VuZXJhdGVQYXNzd29yZCgpLCB0cnVlKVxyXG4gICAgd2VidWkucmVzZXRUb2tlbigpXHJcbiAgICBsb2cuaW5mbygnXHU5MTREXHU3RjZFXHU5MUNDXHU2Q0ExXHU2NzA5XHU2M0E3XHU1MjM2XHU1M0YwXHU1QkM2XHU3ODAxXHVGRjFBXHU1REYyXHU1MjIwXHU5NjY0IFNub3dMdW1hIFx1NjVFN1x1NTFFRFx1NjM2RVx1NUU3Nlx1NzUxRlx1NjIxMFx1NjVCMFx1NUJDNlx1NzgwMVx1RkYwQ1x1OTFDRFx1NTQyRiBTbm93THVtYSBcdTU0MEVcdTc1MUZcdTY1NDgnKVxyXG4gICAgcmV0dXJuIHRydWVcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1OEJCMFx1NEUwMFx1Njc2MVx1NjNBNVx1NTE2NVx1N0VEM1x1OEJCQVx1MzAwMlxyXG4gICAqIEBwYXJhbSBvayBcdTYyMTBcdTUyOUZcdTRFMEVcdTU0MjZcdTMwMDJcclxuICAgKiBAcGFyYW0gbWVzc2FnZSBcdThCRjRcdTY2MEVcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTdFRDNcdThCQkFcdUZGMDhcdTU0MENcdTY1RjZcdTUxOTlcdThGREIgbGFzdEF0dGFjaFx1RkYwOVx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIHJlY29yZChvazogYm9vbGVhbiwgbWVzc2FnZTogc3RyaW5nKTogQXR0YWNoUmVzdWx0IHtcclxuICAgIGxhc3RBdHRhY2ggPSB7IGF0OiBEYXRlLm5vdygpLCBvaywgbWVzc2FnZSB9XHJcbiAgICBpZiAob2spIGxvZy5pbmZvKG1lc3NhZ2UpXHJcbiAgICBlbHNlIGxvZy53YXJuKG1lc3NhZ2UpXHJcbiAgICByZXR1cm4gbGFzdEF0dGFjaFxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU3NzFGXHU2QjYzXHU2MkM5XHU4RDc3XHU4RkRCXHU3QTBCXHVGRjFBXHU2OEMwXHU2RDRCXHU3NkVFXHU1RjU1IFx1MjE5MiBcdTkwN0ZcdTVGMDBcdTVERjJcdTY3MDlcdTVCOUVcdTRGOEIgXHUyMTkyIHNwYXduIFx1MjE5MiBcdTdCNDlcdTYzQTdcdTUyMzZcdTUzRjBcdTU2REVcdThCRERcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTU0MkZcdTUyQThcdTdFRDNcdTY3OUNcdTMwMDJcclxuICAgKi9cclxuICBhc3luYyBmdW5jdGlvbiBsYXVuY2goKTogUHJvbWlzZTxTbm93THVtYVJlc3VsdD4ge1xyXG4gICAgY29uc3QgaW5zdCA9IGRldGVjdEluc3RhbGwoZGlyKCkpXHJcbiAgICBpZiAoIWluc3QuaW5zdGFsbGVkKSB7XHJcbiAgICAgIGxvZy53YXJuKGBcdTRFMERcdTgwRkRcdTU0MkZcdTUyQTggU25vd0x1bWFcdUZGMUEke2luc3QucmVhc29ufWApXHJcbiAgICAgIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogaW5zdC5yZWFzb24gfVxyXG4gICAgfVxyXG4gICAgLy8gXHU2M0QyXHU0RUY2XHU2NTcwXHU2MzZFXHU4OEFCXHU2RTA1XHU4RkM3XHUzMDAxU25vd0x1bWEgXHU4RkQ4XHU3NTU5XHU3NzQwXHU2NUU3XHU1MUVEXHU2MzZFXHVGRjFBXHU1MTQ4XHU3NTI4XHU2NUIwXHU1QkM2XHU3ODAxXHU2NkZGXHU2Mzg5XHVGRjBDXHU1NDI2XHU1MjE5XHU2MkZGXHU3QTdBXHU1QkM2XHU3ODAxXHU3NjdCXHU1RjU1XHU0RTBEXHU0RTBBXHJcbiAgICBhd2FpdCBoZWFsTWlzc2luZ1Bhc3N3b3JkKClcclxuICAgIC8vIFx1NjNBN1x1NTIzNlx1NTNGMFx1NTcyOFx1MzAwMVx1NjIxNlx1ODAwNSBPbmVCb3QgXHU3QUVGXHU1M0UzXHU1NzI4XHVGRjBDXHU5MEZEXHU4QkY0XHU2NjBFXHU1REYyXHU3RUNGXHU2NzA5XHU0RTAwXHU0RTJBXHU1QjlFXHU0RjhCXHVGRjFBXHU3RUREXHU0RTBEXHU1MThEXHU4RDc3XHU3QjJDXHU0RThDXHU0RTJBXHVGRjA4XHU0RjFBXHU2MkEyXHU3QUVGXHU1M0UzXHVGRjA5XHJcbiAgICBpZiAoKGF3YWl0IHdlYnVpLnJ1bm5pbmcoKSkgfHwgKGF3YWl0IHByb2JlTGlzdGVuaW5nKCkpKSB7XHJcbiAgICAgIGxvZy5pbmZvKCdTbm93THVtYSBcdTVERjJcdTdFQ0ZcdTU3MjhcdThGRDBcdTg4NENcdUZGMENcdTRFMERcdTUxOERcdTU0MkZcdTUyQThcdTdCMkNcdTRFOENcdTRFMkFcdTVCOUVcdTRGOEInKVxyXG4gICAgICByZXR1cm4geyBvazogdHJ1ZSwgbWVzc2FnZTogJ1Nub3dMdW1hIFx1NURGMlx1N0VDRlx1NTcyOFx1OEZEMFx1ODg0QycgfVxyXG4gICAgfVxyXG4gICAgLy8gXHU2NUIwXHU4RkRCXHU3QTBCXHU4RDc3XHU2NzY1XHU1NDBFXHU2NUU3XHU3Njg0XHU2M0E1XHU1MTY1XHU5MEZEXHU0RTBEXHU1NzI4XHU0RTg2XHVGRjBDXHU2M0E1XHU1MTY1XHU3RUQzXHU4QkJBXHU0RjVDXHU1RTlGXHVGRjFCXHU1REYyXHU3RUNGXHU1NzI4XHU4REQxXHU3Njg0XHU2MEM1XHU1MUI1XHU0RTBEXHU1MkE4XHJcbiAgICBsYXN0QXR0YWNoID0geyBhdDogMCwgb2s6IGZhbHNlLCBtZXNzYWdlOiAnJyB9XHJcbiAgICBsYXN0SW5qZWN0ZWRQaWQgPSBudWxsXHJcbiAgICBwZW5kaW5nVmVyaWZ5ID0gbnVsbFxyXG4gICAgY29uc3QgZXhlID0gaW5zdC5ub2RlRXhlIHx8IHByb2Nlc3MuZXhlY1BhdGhcclxuICAgIGNvbnN0IGVudjogTm9kZUpTLlByb2Nlc3NFbnYgPSB7IC4uLnByb2Nlc3MuZW52LCBTTk9XTFVNQV9IT09LX0FVVE9MT0FEOiAnMCcsIFNOT1dMVU1BX1VQREFURV9DSEVDSzogJzAnIH1cclxuICAgIGRlbGV0ZSBlbnYuU05PV0xVTUFfSE9PS19BVVRPTE9BRF9BTExcclxuICAgIGRlbGV0ZSBlbnYuRUxFQ1RST05fUlVOX0FTX05PREVcclxuICAgIGRlbGV0ZSBlbnYuTk9ERV9PUFRJT05TXHJcbiAgICBkZWxldGUgZW52LlNOT1dMVU1BX1dFQlVJX0JPT1RTVFJBUF9QQVNTV09SRFxyXG4gICAgLy8gXHU2Q0ExXHU1RTI2XHU4MUVBXHU1REYxXHU3Njg0IG5vZGUuZXhlXHVGRjFBXHU3NTI4XHU1QkJGXHU0RTNCXHU4RkRCXHU3QTBCXHU3Njg0IE5vZGUgXHU4RDc3XHU2NzY1XHVGRjA4RWxlY3Ryb24gXHU1QkJGXHU0RTNCXHU4OTgxXHU5NzYwXHU4RkQ5XHU0RTJBXHU1RjAwXHU1MTczXHU1RjUzXHU2NjZFXHU5MDFBIE5vZGUgXHU4REQxXHVGRjA5XHJcbiAgICBpZiAoIWluc3Qubm9kZUV4ZSkgZW52LkVMRUNUUk9OX1JVTl9BU19OT0RFID0gJzEnXHJcbiAgICAvLyBcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQzZcdTc4MDFcdTUxNjhcdTgxRUFcdTUyQThcdUZGMUFcdThGRDhcdTZDQTFcdTY3MDlcdTUxRURcdTYzNkVcdTY1ODdcdTRFRjZcdUZGMDhcdTdCMkNcdTRFMDBcdTZCMjFcdTU0MkZcdTUyQTggLyBcdTUyMUFcdTkxQ0RcdTdGNkVcdUZGMDlcdTY1RjZcdUZGMENcdTc1MzFcdTYzRDJcdTRFRjZcdTc1MUZcdTYyMTBcdTVGM0FcdTVCQzZcdTc4MDFcdTRFQTRcdTdFRDkgU25vd0x1bWEgXHU1RjUzXHU1MjFEXHU1OUNCXHU1QkM2XHU3ODAxXHJcbiAgICBpZiAoIWV4aXN0c1N5bmMoam9pbihpbnN0LmRpciwgJ2NvbmZpZycsICd3ZWJ1aS5qc29uJykpKSB7XHJcbiAgICAgIGxldCBwdyA9IG9wdGlvbnMucGFzc3dvcmQoKVxyXG4gICAgICBpZiAoIXB3KSB7XHJcbiAgICAgICAgcHcgPSBnZW5lcmF0ZVBhc3N3b3JkKClcclxuICAgICAgICBvcHRpb25zLnNhdmVQYXNzd29yZChwdywgdHJ1ZSlcclxuICAgICAgICBsb2cuaW5mbygnXHU1REYyXHU0RTNBIFNub3dMdW1hIFx1NjNBN1x1NTIzNlx1NTNGMFx1ODFFQVx1NTJBOFx1NzUxRlx1NjIxMFx1NUJDNlx1NzgwMScpXHJcbiAgICAgIH1cclxuICAgICAgZW52LlNOT1dMVU1BX1dFQlVJX0JPT1RTVFJBUF9QQVNTV09SRCA9IHB3XHJcbiAgICB9XHJcbiAgICBsZXQgcHJvYzogQ2hpbGRQcm9jZXNzXHJcbiAgICB0cnkge1xyXG4gICAgICBwcm9jID0gc3Bhd24oZXhlLCBbJy4vaW5kZXgubWpzJ10sIHtcclxuICAgICAgICBjd2Q6IGluc3QuZGlyLFxyXG4gICAgICAgIGVudixcclxuICAgICAgICB3aW5kb3dzSGlkZTogdHJ1ZSxcclxuICAgICAgICBkZXRhY2hlZDogZmFsc2UsXHJcbiAgICAgICAgc3RkaW86IFsnaWdub3JlJywgJ3BpcGUnLCAncGlwZSddLFxyXG4gICAgICB9KVxyXG4gICAgfSBjYXRjaCAoZXJyb3IpIHtcclxuICAgICAgcmV0dXJuIHsgb2s6IGZhbHNlLCBtZXNzYWdlOiBgXHU1NDJGXHU1MkE4XHU1OTMxXHU4RDI1XHVGRjFBJHsoZXJyb3IgYXMgRXJyb3IpLm1lc3NhZ2V9YCB9XHJcbiAgICB9XHJcbiAgICBjaGlsZCA9IHByb2NcclxuICAgIC8vIFx1NjM2Mlx1OEZEQlx1N0EwQlx1NEU4Nlx1RkYwQ1x1NjVFNyB0b2tlbiBcdTRFMDBcdTVGOEJcdTRGNUNcdTVFOUZcclxuICAgIHdlYnVpLnJlc2V0VG9rZW4oKVxyXG4gICAgLyoqXHJcbiAgICAgKiBcdThGNkNcdTUzRDFcdTVCNTBcdThGREJcdTdBMEJcdThGOTNcdTUxRkFcdUZGMUFcdTUzRUFcdTc1NTlcdTYzOTJcdTk2OUNcdTk3MDBcdTg5ODFcdTc2ODRcdTU0NEFcdThCNjZcdTRFMEVcdTUxNzNcdTk1MkVcdTcyQjZcdTYwMDFcdUZGMUJcdTUxRURcdTYzNkVcdTMwMDFcdTgwNEFcdTU5MjlcdTY2MEVcdTdFQzZcdTU0OENcdTRGOEJcdTg4NENcdTdFREZcdThCQTFcdTRFMERcdThGREJcdTY1RTVcdTVGRDdcdTMwMDJcclxuICAgICAqIEBwYXJhbSBjaHVuayBcdTRFMDBcdTZCQjVcdThGOTNcdTUxRkFcdTMwMDJcclxuICAgICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAgICovXHJcbiAgICBjb25zdCByZWxheSA9IChjaHVuazogQnVmZmVyKTogdm9pZCA9PiB7XHJcbiAgICAgIGZvciAoY29uc3QgbGluZSBvZiBjaHVuay50b1N0cmluZygndXRmOCcpLnNwbGl0KC9cXHI/XFxuLykpIHtcclxuICAgICAgICBjb25zdCB0ZXh0ID0gbGluZS50cmltKClcclxuICAgICAgICBpZiAoIXRleHQpIGNvbnRpbnVlXHJcbiAgICAgICAgaWYgKC9cdTVCQzZcdTc4MDF8cGFzc3dvcmR8Y3JlZGVudGlhbHxcdTUxRURcdTYzNkV8dG9rZW4vaS50ZXN0KHRleHQpKSBjb250aW51ZVxyXG4gICAgICAgIGlmICh0ZXh0LmluY2x1ZGVzKCdbRXZlbnRdJykgfHwgdGV4dC5pbmNsdWRlcygnW0JyaWRnZS5BY3Rpb25dJykpIGNvbnRpbnVlXHJcbiAgICAgICAgLy8gXHU3NjdEXHU1NDBEXHU1MzU1XHVGRjFBXHU1NDRBXHU4QjY2L1x1OTUxOVx1OEJFRlx1MzAwMVx1NjNBNVx1NTE2NVx1NkQ0MVx1N0EwQlx1MzAwMU9uZUJvdCBcdTcyQjZcdTYwMDFcdTRFMEVcdTU0MkZcdTUyQThcdTY4MDdcdThCQjBcdUZGMUJcdTgwNTRcdTdDRkJcdTRFQkFcdTdGMTNcdTVCNThcdTdCNDlcdTRGOEJcdTg4NENcdTdFREZcdThCQTFcdTc2RjRcdTYzQTVcdTRFMjJcdTYzODlcdTMwMDJcclxuICAgICAgICBpZiAodGV4dC5pbmNsdWRlcygncmtleXMgbG9hZGVkJykpIGNvbnRpbnVlXHJcbiAgICAgICAgY29uc3QgaW1wb3J0YW50ID0gUkVMQVlfS0VFUC50ZXN0KHRleHQpIHx8IFJFTEFZX1dBUk1VUF9GQUlMRUQudGVzdCh0ZXh0KVxyXG4gICAgICAgIGlmICghaW1wb3J0YW50KSBjb250aW51ZVxyXG4gICAgICAgIGNvbnN0IGN1dCA9IHRleHQuc2xpY2UoMCwgNDAwKVxyXG4gICAgICAgIC8vIFx1NjI4QSBTbm93THVtYSBcdTgxRUFcdTVFMjZcdTc2ODRcdTdFQTdcdTUyMkJcdTVFMjZcdThGQzdcdTY3NjVcdUZGMENcdTk3NjJcdTY3N0ZcdTYzMDlcdTdFQTdcdTUyMkJcdThGQzdcdTZFRTRcdTY1RjZcdTU0NEFcdThCNjZcdTRFMERcdTRGMUFcdTg4QUIgZGVidWcgXHU2REY5XHU2Q0ExXHUzMDAyXHJcbiAgICAgICAgaWYgKC9cXGIoRVJST1J8RkFUQUwpXFxiLy50ZXN0KHRleHQpKSBsb2cuZXJyb3IoY3V0KVxyXG4gICAgICAgIGVsc2UgaWYgKC9cXGJXQVJOXFxiLy50ZXN0KHRleHQpKSBsb2cud2FybihjdXQpXHJcbiAgICAgICAgZWxzZSBsb2cuZGVidWcoY3V0KVxyXG4gICAgICB9XHJcbiAgICB9XHJcbiAgICBwcm9jLnN0ZG91dD8ub24oJ2RhdGEnLCByZWxheSlcclxuICAgIHByb2Muc3RkZXJyPy5vbignZGF0YScsIHJlbGF5KVxyXG4gICAgcHJvYy5vbignZXhpdCcsIChjb2RlKSA9PiB7XHJcbiAgICAgIGxvZy53YXJuKGBTbm93THVtYSBcdTkwMDBcdTUxRkFcdTRFODZcdUZGMDhjb2RlICR7Y29kZX1cdUZGMDlgKVxyXG4gICAgICBpZiAoY2hpbGQgPT09IHByb2MpIGNoaWxkID0gbnVsbFxyXG4gICAgfSlcclxuICAgIHByb2Mub24oJ2Vycm9yJywgKGVycm9yKSA9PiB7XHJcbiAgICAgIGxvZy53YXJuKCdcdTU0MkZcdTUyQTggU25vd0x1bWEgXHU1MUZBXHU5NTE5XHVGRjFBJywgZXJyb3IubWVzc2FnZSlcclxuICAgICAgaWYgKGNoaWxkID09PSBwcm9jKSBjaGlsZCA9IG51bGxcclxuICAgIH0pXHJcbiAgICBsb2cuaW5mbyhgXHU1REYyXHU1NzI4XHU1NDBFXHU1M0YwXHU1NDJGXHU1MkE4IFNub3dMdW1hXHVGRjA4cGlkICR7cHJvYy5waWQgPz8gJz8nfVx1RkYwOWApXHJcblxyXG4gICAgZm9yIChsZXQgd2FpdGVkID0gMDsgd2FpdGVkIDwgU1RBUlRfVElNRU9VVDsgd2FpdGVkICs9IFNUQVJUX0lOVEVSVkFMKSB7XHJcbiAgICAgIGF3YWl0IHNsZWVwKFNUQVJUX0lOVEVSVkFMKVxyXG4gICAgICBpZiAoYXdhaXQgd2VidWkucnVubmluZygpKSB7XHJcbiAgICAgICAgbG9nLmluZm8oYFNub3dMdW1hIFx1NjNBN1x1NTIzNlx1NTNGMFx1NURGMlx1NTQyRlx1NTJBOFx1RkYwOCR7d2VidWkuYmFzZSgpfVx1RkYwOWApXHJcbiAgICAgICAgLy8gXHU1MjFBXHU1NDJGXHU1MkE4XHU2NUY2XHU1QkM2XHU3ODAxXHU2NjJGXHU2M0QyXHU0RUY2XHU4MUVBXHU1REYxXHU0RUE0XHU4RkM3XHU1M0JCXHU3Njg0XHVGRjBDXHU3NjdCXHU1RjU1XHU0RTAwXHU2QjIxXHU1RkM1XHU2MjEwXHVGRjFCXHU0RTRCXHU1NDBFXHU5NzYyXHU2NzdGXHU1QzMxXHU4MEZEXHU2NjNFXHU3OTNBXHU1MUM2XHU3ODZFXHU3MkI2XHU2MDAxXHJcbiAgICAgICAgdm9pZCB3ZWJ1aS5sb2dpbigpLmNhdGNoKCgpID0+IHt9KVxyXG4gICAgICAgIHJldHVybiB7IG9rOiB0cnVlLCBtZXNzYWdlOiAnXHU1REYyXHU1NDJGXHU1MkE4JyB9XHJcbiAgICAgIH1cclxuICAgICAgaWYgKCFhbGl2ZSgpKSByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6ICdTbm93THVtYSBcdTU0MkZcdTUyQThcdTU0MEVcdTlBNkNcdTRFMEFcdTkwMDBcdTUxRkFcdTRFODZcdUZGMDhcdTc3MEJcdTY1RTVcdTVGRDdcdTkxQ0NcdTc2ODQgc25vd2x1bWEgXHU2QkI1XHVGRjA5JyB9XHJcbiAgICB9XHJcbiAgICByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6ICdcdTdCNDlcdTRFODYgMjAgXHU3OUQyXHU2M0E3XHU1MjM2XHU1M0YwXHU4RkQ4XHU2Q0ExXHU4RDc3XHU2NzY1XHVGRjA4XHU3NzBCXHU2NUU1XHU1RkQ3XHU5MUNDXHU3Njg0IHNub3dsdW1hIFx1NkJCNVx1RkYwOScgfVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU1NDJGXHU1MkE4XHU0RTAwXHU2QjIxXHVGRjA4XHU4RkRFXHU3MEI5XHU1OTBEXHU3NTI4XHU1NDBDXHU0RTAwXHU0RTJBIFByb21pc2VcdUZGMDlcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTU0MkZcdTUyQThcdTdFRDNcdTY3OUNcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBzdGFydE9uY2UoKTogUHJvbWlzZTxTbm93THVtYVJlc3VsdD4ge1xyXG4gICAgaWYgKCFwZW5kaW5nKSB7XHJcbiAgICAgIHBlbmRpbmcgPSBsYXVuY2goKS5maW5hbGx5KCgpID0+IHtcclxuICAgICAgICBwZW5kaW5nID0gbnVsbFxyXG4gICAgICB9KVxyXG4gICAgfVxyXG4gICAgcmV0dXJuIHBlbmRpbmdcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1OEZEOVx1NEUyQVx1OEZEQlx1N0EwQlx1OEZEOFx1NTcyOFx1NEUwRFx1NTcyOFx1RkYwOFx1NTIyNFx1NjVBRCBRUSBcdTY2MkZcdTU0MjZcdTg4QUJcdTUxNzNcdTYzODlcdUZGMUJcdTRFMERcdTRGOURcdThENTYgU25vd0x1bWEgXHU2M0E3XHU1MjM2XHU1M0YwXHU3NjdCXHU1RjU1XHVGRjA5XHUzMDAyXHJcbiAgICogQHBhcmFtIHBpZCBcdThGREJcdTdBMEJcdTUzRjdcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdThGREJcdTdBMEJcdTVCNThcdTU3MjhcdUZGMDhcdTU0MkJcdTY1RTBcdTY3NDNcdTk2NTBcdTY3RTVcdThCRTJcdUZGMENcdTkwQTNcdTRFNUZcdThCRjRcdTY2MEVcdTVCODNcdThGRDhcdTZEM0JcdTc3NDBcdUZGMDlcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBwaWRBbGl2ZShwaWQ6IG51bWJlcik6IGJvb2xlYW4ge1xyXG4gICAgdHJ5IHtcclxuICAgICAgcHJvY2Vzcy5raWxsKHBpZCwgMClcclxuICAgICAgcmV0dXJuIHRydWVcclxuICAgIH0gY2F0Y2ggKGVycm9yKSB7XHJcbiAgICAgIC8vIEVTUkNIID0gXHU4RkRCXHU3QTBCXHU0RTBEXHU1QjU4XHU1NzI4XHVGRjFCRVBFUk0gPSBcdThGREJcdTdBMEJcdTU3MjhcdTRGNDZcdTZDQTFcdTY3NDNcdTk2NTBcdUZGMENcdTRFQ0RcdTcxMzZcdTdCOTdcdTZEM0JcdTc3NDBcclxuICAgICAgcmV0dXJuIChlcnJvciBhcyBOb2RlSlMuRXJybm9FeGNlcHRpb24pLmNvZGUgPT09ICdFUEVSTSdcclxuICAgIH1cclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NTQwRVx1NTNGMFx1NUJGOVx1OEQyNlx1RkYxQVx1OEJBOVx1MzAwQ1FRIFx1NURGMlx1NjNBNVx1NTE2NVx1MzAwRFx1OERERlx1NEUwQVx1NzcxRlx1NUI5RVx1NzJCNlx1NjAwMVx1RkYwOFx1NTNFQVx1OEJCMFx1NzJCNlx1NjAwMVx1N0ZGQlx1OEY2Q1x1RkYwQ1x1NEUwRFx1NTIzN1x1NjVGNlx1OTVGNFx1N0VCRlx1RkYwOVx1MzAwMlxyXG4gICAqIEBwYXJhbSBydW5uaW5nIFx1NUY1M1x1NTI0RFx1NjNBMlx1NkQ0Qlx1NTIzMFx1NzY4NCBTbm93THVtYSBcdThGRDBcdTg4NENcdTcyQjZcdTYwMDFcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICAgKi9cclxuICBhc3luYyBmdW5jdGlvbiByZWNvbmNpbGVBdHRhY2gocnVubmluZzogYm9vbGVhbik6IFByb21pc2U8dm9pZD4ge1xyXG4gICAgaWYgKCFydW5uaW5nKSB7XHJcbiAgICAgIC8vIFNub3dMdW1hIFx1NkNBMVx1NEU4Nlx1RkYwQ1x1NkNFOFx1NTE2NVx1OTY4Rlx1NUI4M1x1NEUwMFx1OEQ3N1x1NkNBMVx1RkYxQVx1NjVFN1x1N0VEM1x1OEJCQVx1MzAwMVx1OEZEQlx1N0EwQlx1NTNGN1x1MzAwMVx1NUY4NVx1NjgzOFx1NUJGOVx1NEUwMFx1NUY4Qlx1NEY1Q1x1NUU5RlxyXG4gICAgICBpZiAobGFzdEF0dGFjaC5vaykge1xyXG4gICAgICAgIGxhc3RBdHRhY2ggPSB7IGF0OiAwLCBvazogZmFsc2UsIG1lc3NhZ2U6ICcnIH1cclxuICAgICAgICBsb2cuaW5mbygnU25vd0x1bWEgXHU1REYyXHU1MDVDXHU2QjYyXHVGRjBDXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU3Njg0XHU2M0E1XHU1MTY1XHU0RTAwXHU1RTc2XHU1OTMxXHU2NTQ4JylcclxuICAgICAgfVxyXG4gICAgICBsYXN0SW5qZWN0ZWRQaWQgPSBudWxsXHJcbiAgICAgIHBlbmRpbmdWZXJpZnkgPSBudWxsXHJcbiAgICAgIHJldHVyblxyXG4gICAgfVxyXG4gICAgLy8gXHU3QjJDXHU0RTAwXHU5MDUzXHVGRjA4XHU0RTBEXHU5NzAwXHU4OTgxXHU2M0E3XHU1MjM2XHU1M0YwXHU3NjdCXHU1RjU1XHVGRjA5XHVGRjFBXHU2MjExXHU0RUVDXHU2Q0U4XHU1MTY1XHU4RkM3XHU3Njg0XHU5MEEzXHU0RTJBIFFRIFx1OEZEQlx1N0EwQlx1NkNBMVx1NEU4Nlx1RkYwQ1x1NkNFOFx1NTE2NVx1NEUwMFx1NUI5QVx1OERERlx1Nzc0MFx1NkNBMVx1NEU4NlxyXG4gICAgaWYgKGxhc3RJbmplY3RlZFBpZCAhPT0gbnVsbCAmJiAhcGlkQWxpdmUobGFzdEluamVjdGVkUGlkKSkge1xyXG4gICAgICBjb25zdCBwaWQgPSBsYXN0SW5qZWN0ZWRQaWRcclxuICAgICAgbGFzdEF0dGFjaCA9IHsgYXQ6IDAsIG9rOiBmYWxzZSwgbWVzc2FnZTogJycgfVxyXG4gICAgICBsYXN0SW5qZWN0ZWRQaWQgPSBudWxsXHJcbiAgICAgIGlmIChwZW5kaW5nVmVyaWZ5ID09PSBwaWQpIHBlbmRpbmdWZXJpZnkgPSBudWxsXHJcbiAgICAgIGxvZy5pbmZvKGBcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTc2ODQgUVEgXHU4RkRCXHU3QTBCXHVGRjA4cGlkICR7cGlkfVx1RkYwOVx1NURGMlx1OTAwMFx1NTFGQVx1RkYwQ1x1NjNBNVx1NTE2NVx1NzJCNlx1NjAwMVx1NURGMlx1NjZGNFx1NkI2M1x1NEUzQVx1NjcyQVx1NjNBNVx1NTE2NWApXHJcbiAgICAgIHJldHVyblxyXG4gICAgfVxyXG4gICAgLy8gXHU1Rjg1XHU2ODM4XHU1QkY5XHU3Njg0XHU4RkRCXHU3QTBCXHU0RTVGXHU2Q0ExXHU0RTg2XHVGRjFBXHU2Q0ExXHU2NzA5IGhvb2sgXHU1M0VGXHU2ODM4XHU1QkY5XHVGRjBDXHU2MjRCXHU2N0M0XHU0RTAwXHU4RDc3XHU0RjVDXHU1RTlGXHJcbiAgICBpZiAocGVuZGluZ1ZlcmlmeSAhPT0gbnVsbCAmJiAhcGlkQWxpdmUocGVuZGluZ1ZlcmlmeSkpIHBlbmRpbmdWZXJpZnkgPSBudWxsXHJcbiAgICAvLyBcdTdCMkNcdTRFOENcdTkwNTNcdTk3MDBcdTg5ODFcdTc2N0JcdTVGNTVcdUZGMUFcdTZDQTEgdG9rZW4gXHU2NUY2XHU4REYzXHU4RkM3XHU4RkRCXHU3QTBCXHU2ODM4XHU1QkY5XHVGRjBDXHU3RUREXHU0RTBEXHU0RTNBXHU0RTg2XHU1QkY5XHU4RDI2XHU1M0JCXHU2MjUzIC9hcGkvbG9naW5cclxuICAgIGlmICghd2VidWkuaGFzVG9rZW4oKSkgcmV0dXJuXHJcbiAgICBpZiAoRGF0ZS5ub3coKSAtIGxhc3RSZWNvbmNpbGVBdCA8IFJFQ09OQ0lMRV9JTlRFUlZBTCkgcmV0dXJuXHJcbiAgICBsYXN0UmVjb25jaWxlQXQgPSBEYXRlLm5vdygpXHJcbiAgICAvLyBcdTUyMUFcdTYzQTVcdTUxNjVcdTYyMTBcdTUyOUZcdTc2ODRcdTUxRTBcdTc5RDJcdTUxODUgaG9vayBcdThGREVcdTYzQTVcdTUzRUZcdTgwRkRcdThGRDhcdTZDQTFcdTVFRkFcdTU5N0RcdUZGMENcdThGRDlcdTY3MUZcdTk1RjRcdTUzRUFcdTg4NjVcdTRFMERcdTRGNUNcdTVFOUZcclxuICAgIGNvbnN0IGluR3JhY2UgPSBsYXN0QXR0YWNoLm9rICYmIERhdGUubm93KCkgLSBsYXN0QXR0YWNoLmF0IDwgUkVDT05DSUxFX0dSQUNFXHJcbiAgICBsZXQgbGlzdDogU25vd0x1bWFQcm9jZXNzW11cclxuICAgIHRyeSB7XHJcbiAgICAgIGxpc3QgPSBhd2FpdCB3ZWJ1aS5wcm9jZXNzZXMoKVxyXG4gICAgfSBjYXRjaCB7XHJcbiAgICAgIC8vIFx1NjNBN1x1NTIzNlx1NTNGMFx1OEZEOVx1OEY2RVx1NkNBMVx1NTZERVx1OEJERFx1RkYxQVx1NEZERFx1NjMwMVx1NzNCMFx1NzJCNlx1RkYwQ1x1NEUwQlx1NEUwMFx1OEY2RVx1NTE4RFx1NUJGOVxyXG4gICAgICByZXR1cm5cclxuICAgIH1cclxuICAgIHJlbWVtYmVyQm90Tmlja25hbWUobGlzdClcclxuICAgIGNvbnN0IGJvdCA9IGJvdFFRKClcclxuICAgIC8qKlxyXG4gICAgICogXHU4RkQ5XHU0RTJBXHU4RkRCXHU3QTBCXHU2NjJGXHU0RTBEXHU2NjJGXHU2MjExXHU0RUVDXHU2Q0U4XHU1MTY1XHU3Njg0XHVGRjA4XHU2NzJDXHU2QjIxXHU4QkIwXHU1RjU1XHU2MjE2XHU1Rjg1XHU2ODM4XHU1QkY5XHU3Njg0XHVGRjA5XHUzMDAyXHU1MjJCXHU0RUJBXHU2MjRCXHU1MkE4XHU2M0E1XHU1MTY1XHU3Njg0XHU4RkRCXHU3QTBCXHU0RTAwXHU1RjhCXHU0RTBEXHU3OEIwXHUzMDAyXHJcbiAgICAgKiBAcGFyYW0gaXRlbSBcdThGREJcdTdBMEJcdTMwMDJcclxuICAgICAqIEByZXR1cm5zIFx1NjYyRiA9IFx1NTNFRlx1NEVFNVx1NjMwOVx1NUJGOVx1OEQyNlx1N0VEM1x1OEJCQVx1NTkwNFx1NzQwNlx1MzAwMlxyXG4gICAgICovXHJcbiAgICBjb25zdCBvdXJzID0gKGl0ZW06IFNub3dMdW1hUHJvY2Vzcyk6IGJvb2xlYW4gPT4gaXRlbS5waWQgPT09IGxhc3RJbmplY3RlZFBpZCB8fCBpdGVtLnBpZCA9PT0gcGVuZGluZ1ZlcmlmeVxyXG4gICAgLy8gXHU4RUFCXHU0RUZEXHU1REYyXHU3ODZFXHU4QkE0XHU0RTE0XHU0RTBEXHU2NjJGXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHVGRjFBXHU3QUNCXHU1MjNCXHU2NEE0XHU5NTAwXHUzMDAyXHU0RTNCXHU0RUJBXHU3Njg0XHU0RTNCXHU1M0Y3XHU3RUREXHU0RTBEXHU4MEZEXHU3NTU5XHU1NzI4IGhvb2sgXHU0RTBBXHVGRjA4XHU4OUMxXHU2NTg3XHU0RUY2XHU1OTM0XHU3Njg0XHU3ODZDXHU3RUE2XHU2NzVGXHVGRjA5XHJcbiAgICBjb25zdCBpbXBvc3RvciA9IGxpc3QuZmluZChcclxuICAgICAgKGl0ZW0pID0+IG91cnMoaXRlbSkgJiYgaXRlbS5pbmplY3RlZCAmJiBib3QgIT09ICcnICYmIGl0ZW0udWluICE9PSAnJyAmJiBpdGVtLnVpbiAhPT0gYm90LFxyXG4gICAgKVxyXG4gICAgaWYgKGltcG9zdG9yKSB7XHJcbiAgICAgIGNvbnN0IHBpZCA9IGltcG9zdG9yLnBpZFxyXG4gICAgICBsZXQgdW5kb25lID0gZmFsc2VcclxuICAgICAgdHJ5IHtcclxuICAgICAgICB1bmRvbmUgPSAoYXdhaXQgd2VidWkudW5sb2FkKHBpZCkpLm9rXHJcbiAgICAgIH0gY2F0Y2ggKGVycm9yKSB7XHJcbiAgICAgICAgbG9nLndhcm4oYFx1NjRBNFx1OTUwMCBwaWQgJHtwaWR9IFx1NzY4NFx1NkNFOFx1NTE2NVx1NTFGQVx1OTUxOVx1RkYxQSR7KGVycm9yIGFzIEVycm9yKS5tZXNzYWdlfWApXHJcbiAgICAgIH1cclxuICAgICAgaWYgKHVuZG9uZSkge1xyXG4gICAgICAgIGxhc3RBdHRhY2ggPSB7XHJcbiAgICAgICAgICBhdDogRGF0ZS5ub3coKSxcclxuICAgICAgICAgIG9rOiBmYWxzZSxcclxuICAgICAgICAgIG1lc3NhZ2U6IGBwaWQgJHtwaWR9IFx1NzY3Qlx1NUY1NVx1NzY4NFx1NjYyRiAke2ltcG9zdG9yLnVpbn1cdUZGMENcdTRFMERcdTY2MkZcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjcgJHtib3R9XHVGRjBDXHU1REYyXHU2NEE0XHU5NTAwXHU2M0E1XHU1MTY1YCxcclxuICAgICAgICB9XHJcbiAgICAgICAgbGFzdEluamVjdGVkUGlkID0gbnVsbFxyXG4gICAgICAgIHBlbmRpbmdWZXJpZnkgPSBudWxsXHJcbiAgICAgICAgbG9nLndhcm4obGFzdEF0dGFjaC5tZXNzYWdlKVxyXG4gICAgICB9IGVsc2Uge1xyXG4gICAgICAgIC8vIFx1NjRBNFx1NEUwRFx1NjM4OVx1NUMzMVx1NjMwOVx1NjcyQVx1NjNBNVx1NTE2NVx1NTkwNFx1NzQwNlx1RkYwQ1x1NEUwQlx1NEUwMFx1OEY2RVx1NjNBNVx1Nzc0MFx1NjRBNFx1RkYxQVx1NTIyQlx1OEJBOVx1OTUxOVx1OEJFRlx1OEQyNlx1NTNGN1x1NEUwMFx1NzZGNFx1NjMwMlx1NTcyOCBob29rIFx1NEUwQVxyXG4gICAgICAgIGxhc3RBdHRhY2ggPSB7IGF0OiAwLCBvazogZmFsc2UsIG1lc3NhZ2U6ICcnIH1cclxuICAgICAgICBsb2cud2FybihgcGlkICR7cGlkfSBcdTc2N0JcdTVGNTVcdTc2ODRcdTY2MkYgJHtpbXBvc3Rvci51aW59XHVGRjBDXHU0RTBEXHU2NjJGXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3ICR7Ym90fVx1RkYwQ1x1NEY0Nlx1NjRBNFx1OTUwMFx1NkNFOFx1NTE2NVx1NTkzMVx1OEQyNVx1RkYwQ1x1NEUwQlx1NEUwMFx1OEY2RVx1OTFDRFx1OEJENWApXHJcbiAgICAgIH1cclxuICAgICAgcmV0dXJuXHJcbiAgICB9XHJcbiAgICAvLyBcdTUzRUFcdThCQTRcdTMwMENcdThEMjZcdTUzRjdcdTc4NkVcdThCQTRcdTY2MkZcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTMwMERcdTc2ODRcdThGREJcdTdBMEJcdUZGMUJcdThCQTRcdTRFMERcdTUxRkFcdTUzRjdcdTc2ODRcdTdFRERcdTRFMERcdTUzNDdcdTdFQTdcdTYyMTBcdTVERjJcdTYzQTVcdTUxNjVcclxuICAgIGNvbnN0IG1pbmUgPSBsaXN0LmZpbmQoKGl0ZW0pID0+IGl0ZW0uaW5qZWN0ZWQgJiYgaXRlbS5jb25uZWN0ZWQgJiYgYm90ICE9PSAnJyAmJiBpdGVtLnVpbiA9PT0gYm90KVxyXG4gICAgLy8gXHU2MjExXHU0RUVDXHU2Q0U4XHU1MTY1XHU3Njg0XHU4RkRCXHU3QTBCXHU4RkQ4XHU1NzI4XHUzMDAxXHU4RkRFXHU2M0E1XHU0RTVGXHU2QjYzXHU1RTM4XHVGRjBDXHU1M0VBXHU2NjJGIFNub3dMdW1hIFx1OEZEOFx1NkNBMVx1NjJBNVx1NTFGQVx1OEQyNlx1NTNGN1x1RkYxQVx1NEZERFx1NjMwMVx1NUY4NVx1NjgzOFx1NUJGOVx1RkYwQ1x1NjVFMlx1NEUwRFx1NTM0N1x1N0VBN1x1NEU1Rlx1NEUwRFx1NEY1Q1x1NUU5RlxyXG4gICAgY29uc3QgdW5yZXNvbHZlZCA9XHJcbiAgICAgIHBlbmRpbmdWZXJpZnkgIT09IG51bGwgJiZcclxuICAgICAgbGlzdC5zb21lKChpdGVtKSA9PiBpdGVtLnBpZCA9PT0gcGVuZGluZ1ZlcmlmeSAmJiBpdGVtLmluamVjdGVkICYmIGl0ZW0uY29ubmVjdGVkICYmIGl0ZW0udWluID09PSAnJylcclxuICAgIGlmIChtaW5lKSB7XHJcbiAgICAgIGxhc3RJbmplY3RlZFBpZCA9IG1pbmUucGlkXHJcbiAgICAgIGlmICghbGFzdEF0dGFjaC5vaykge1xyXG4gICAgICAgIGxhc3RBdHRhY2ggPSB7IGF0OiBEYXRlLm5vdygpLCBvazogdHJ1ZSwgbWVzc2FnZTogYFx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1RkYwOHBpZCAke21pbmUucGlkfVx1RkYwOVx1NURGMlx1NjNBNVx1NTE2NWAgfVxyXG4gICAgICAgIGxvZy5pbmZvKGBcdTUzRDFcdTczQjBcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTVERjJcdTYzQTVcdTUxNjVcdUZGMDhwaWQgJHttaW5lLnBpZH1cdUZGMDlcdUZGMENcdTYzQTVcdTUxNjVcdTcyQjZcdTYwMDFcdTVERjJcdTY2RjRcdTZCNjNgKVxyXG4gICAgICB9XHJcbiAgICB9IGVsc2UgaWYgKGxhc3RBdHRhY2gub2sgJiYgIWluR3JhY2UgJiYgIXVucmVzb2x2ZWQpIHtcclxuICAgICAgbGFzdEF0dGFjaCA9IHsgYXQ6IDAsIG9rOiBmYWxzZSwgbWVzc2FnZTogJycgfVxyXG4gICAgICAvLyBob29rIFx1OEZEOFx1NTcyOFx1NzY4NFx1NEZERFx1NzU1OVx1OEZEQlx1N0EwQlx1NTNGN1x1RkYwOFx1NjRBNFx1OTUwMFx1NjVGNlx1NzUyOFx1RkYwOVx1RkYwQ2hvb2sgXHU2Q0ExXHU0RTg2XHU3Njg0XHU0RTIyXHU2Mzg5XHVGRjFCXHU2ODM4XHU1QkY5XHU2MjRCXHU2N0M0XHU1M0VBXHU1NzI4IGhvb2sgXHU2Q0ExXHU0RTg2XHU2NUY2XHU0RjVDXHU1RTlGXHJcbiAgICAgIGNvbnN0IGhvb2tlZCA9IGxhc3RJbmplY3RlZFBpZCAhPT0gbnVsbCAmJiBsaXN0LnNvbWUoKGl0ZW0pID0+IGl0ZW0ucGlkID09PSBsYXN0SW5qZWN0ZWRQaWQgJiYgaXRlbS5pbmplY3RlZClcclxuICAgICAgaWYgKCFob29rZWQpIGxhc3RJbmplY3RlZFBpZCA9IG51bGxcclxuICAgICAgaWYgKHBlbmRpbmdWZXJpZnkgIT09IG51bGwgJiYgIWxpc3Quc29tZSgoaXRlbSkgPT4gaXRlbS5waWQgPT09IHBlbmRpbmdWZXJpZnkgJiYgaXRlbS5pbmplY3RlZCkpIHtcclxuICAgICAgICBwZW5kaW5nVmVyaWZ5ID0gbnVsbFxyXG4gICAgICB9XHJcbiAgICAgIGxvZy5pbmZvKCdcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTc2ODRcdTYzQTVcdTUxNjVcdTVERjJcdTU5MzFcdTY1NDhcdUZGMDhcdThGREJcdTdBMEJcdTRFMERcdTU3MjhcdTYyMTYgaG9vayBcdTg4QUJcdTY0QTRcdTk1MDBcdUZGMDlcdUZGMENcdTYzQTVcdTUxNjVcdTcyQjZcdTYwMDFcdTVERjJcdTY2RjRcdTZCNjNcdTRFM0FcdTY3MkFcdTYzQTVcdTUxNjUnKVxyXG4gICAgfVxyXG4gIH1cclxuXHJcbiAgcmV0dXJuIHtcclxuICAgIGFzeW5jIHJ1bm5pbmcoKTogUHJvbWlzZTxib29sZWFuPiB7XHJcbiAgICAgIHJldHVybiBhbGl2ZSgpIHx8IChhd2FpdCB3ZWJ1aS5ydW5uaW5nKCkpIHx8IChhd2FpdCBwcm9iZUxpc3RlbmluZygpKVxyXG4gICAgfSxcclxuICAgIGlzU3RhcnRpbmcoKTogYm9vbGVhbiB7XHJcbiAgICAgIHJldHVybiBwZW5kaW5nICE9PSBudWxsXHJcbiAgICB9LFxyXG4gICAgc3RhcnQ6IHN0YXJ0T25jZSxcclxuICAgIHByb2Nlc3NlcygpOiBQcm9taXNlPFNub3dMdW1hUHJvY2Vzc1tdPiB7XHJcbiAgICAgIHJldHVybiB3ZWJ1aS5wcm9jZXNzZXMoKS50aGVuKChsaXN0KSA9PiB7XHJcbiAgICAgICAgcmVtZW1iZXJCb3ROaWNrbmFtZShsaXN0KVxyXG4gICAgICAgIHJldHVybiBsaXN0XHJcbiAgICAgIH0pXHJcbiAgICB9LFxyXG4gICAgcmVmcmVzaFByb2Nlc3MocGlkOiBudW1iZXIpOiBQcm9taXNlPFNub3dMdW1hUHJvY2VzcyB8IG51bGw+IHtcclxuICAgICAgcmV0dXJuIHdlYnVpLnJlZnJlc2hQcm9jZXNzKHBpZCkudGhlbigocHJvYykgPT4ge1xyXG4gICAgICAgIGlmIChwcm9jKSByZW1lbWJlckJvdE5pY2tuYW1lKFtwcm9jXSlcclxuICAgICAgICByZXR1cm4gcHJvY1xyXG4gICAgICB9KVxyXG4gICAgfSxcclxuICAgIGFzeW5jIGF0dGFjaEJvdChwaWQ/OiBudW1iZXIpOiBQcm9taXNlPEF0dGFjaFJlc3VsdD4ge1xyXG4gICAgICBjb25zdCBib3QgPSBib3RRUSgpXHJcbiAgICAgIGlmICghYm90KSByZXR1cm4gcmVjb3JkKGZhbHNlLCAnXHU4RkQ4XHU2Q0ExXHU1ODZCXHU2NzNBXHU1NjY4XHU0RUJBIFFRIFx1NTNGNycpXHJcbiAgICAgIC8vIFx1OEJGQlx1OEZEQlx1N0EwQlx1NTIxN1x1ODg2OFx1NUZDNVx1OTg3Qlx1OTc2MFx1NjNBN1x1NTIzNlx1NTNGMFx1RkYxQVx1NUI4M1x1NkNBMVx1NTcyOFx1OEREMVx1NjVGNlx1NTE0OFx1N0VEOVx1NTFGQVx1NjYwRVx1Nzg2RVx1NTM5Rlx1NTZFMFx1RkYwQ1x1NTIyQlx1NjI4QSBmZXRjaCBcdTc2ODRcdTVFOTVcdTVDNDJcdTYyQTVcdTk1MTlcdTc2RjRcdTYzQTVcdTc1MjlcdTdFRDlcdTRFM0JcdTRFQkFcclxuICAgICAgaWYgKCEoYXdhaXQgd2VidWkucnVubmluZygpKSkge1xyXG4gICAgICAgIHJldHVybiByZWNvcmQoXHJcbiAgICAgICAgICBmYWxzZSxcclxuICAgICAgICAgIHBlbmRpbmcgPyAnU25vd0x1bWEgXHU2QjYzXHU1NzI4XHU1NDJGXHU1MkE4XHVGRjFBXHU3QjQ5XHU2M0E3XHU1MjM2XHU1M0YwXHU4RDc3XHU2NzY1XHU1MThEXHU2M0E1XHU1MTY1JyA6ICdTbm93THVtYSBcdTY3MkFcdTU0MkZcdTUyQThcdUZGMUFcdTUxNDhcdTU0MkZcdTUyQTggU25vd0x1bWEgXHU1MThEXHU2M0E1XHU1MTY1JyxcclxuICAgICAgICApXHJcbiAgICAgIH1cclxuICAgICAgbGV0IGxpc3Q6IFNub3dMdW1hUHJvY2Vzc1tdXHJcbiAgICAgIHRyeSB7XHJcbiAgICAgICAgbGlzdCA9IGF3YWl0IHdlYnVpLnByb2Nlc3NlcygpXHJcbiAgICAgIH0gY2F0Y2ggKGVycm9yKSB7XHJcbiAgICAgICAgcmV0dXJuIHJlY29yZChmYWxzZSwgYFx1OEJGQlx1NEUwRFx1NTIzMCBRUSBcdThGREJcdTdBMEJcdTUyMTdcdTg4NjhcdUZGMUEke2Rlc2NyaWJlUHJvY2Vzc0xpc3RFcnJvcihlcnJvcil9YClcclxuICAgICAgfVxyXG4gICAgICAvLyBTbm93THVtYSBcdTc2ODRcdThEMjZcdTUzRjdcdTdGMTNcdTVCNThcdTUzRUFcdTU3MjhcdTVCODNcdTgxRUFcdTVERjFcdTg5QzlcdTVGOTdcdTMwMENcdTgxMEZcdTMwMERcdTY1RjZcdTYyNERcdTUyMzdcdTY1QjBcdUZGMUFRUSBcdTkwMDBcdTUxRkFcdTUxOERcdTc2N0JcdTVGNTVcdTU0MEVcdTUzRUZcdTgwRkRcdTRFMDBcdTc2RjRcdTdFRDlcdTY1RTdcdTc2ODQgbnVsbFx1MzAwMlxyXG4gICAgICAvLyBcdTZDQTFcdThCQTRcdTUxRkFcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTMwMDFcdTUzQzhcdTY3MDlcdThCQTRcdTRFMERcdTUxRkFcdTUzRjdcdTc2ODRcdThGREJcdTdBMEJcdTY1RjZcdUZGMENcdTUxNDhcdThCQTlcdTYzQTdcdTUyMzZcdTUzRjBcdTkwMTBcdTRFMkFcdTkxQ0RcdTY1QjBcdTYzQTJcdTZENEJcdUZGMENcdTUxOERcdTYzMTFcdTMwMDJcclxuICAgICAgaWYgKCFsaXN0LnNvbWUoKGl0ZW0pID0+IGl0ZW0udWluID09PSBib3QpICYmIGxpc3Quc29tZSgoaXRlbSkgPT4gIWl0ZW0udWluKSkge1xyXG4gICAgICAgIGxpc3QgPSBhd2FpdCBQcm9taXNlLmFsbChcclxuICAgICAgICAgIGxpc3QubWFwKGFzeW5jIChpdGVtKSA9PiB7XHJcbiAgICAgICAgICAgIGlmIChpdGVtLnVpbikgcmV0dXJuIGl0ZW1cclxuICAgICAgICAgICAgdHJ5IHtcclxuICAgICAgICAgICAgICByZXR1cm4gKGF3YWl0IHdlYnVpLnJlZnJlc2hQcm9jZXNzKGl0ZW0ucGlkKSkgPz8gaXRlbVxyXG4gICAgICAgICAgICB9IGNhdGNoIHtcclxuICAgICAgICAgICAgICByZXR1cm4gaXRlbVxyXG4gICAgICAgICAgICB9XHJcbiAgICAgICAgICB9KSxcclxuICAgICAgICApXHJcbiAgICAgIH1cclxuICAgICAgbGV0IHByb2M6IFNub3dMdW1hUHJvY2VzcyB8IG51bGwgPSBudWxsXHJcbiAgICAgIGxldCByZWFzb24gPSAnJ1xyXG4gICAgICBpZiAodHlwZW9mIHBpZCA9PT0gJ251bWJlcicgJiYgcGlkID4gMCkge1xyXG4gICAgICAgIC8vIFx1NTQxMVx1NUJGQ1x1OTAxMFx1ODg0Q1x1NjNBNVx1NTE2NVx1RkYxQVx1NTNFQVx1OEJBNFx1NzUyOFx1NjIzN1x1NzBCOVx1NzY4NFx1OTBBM1x1NEUwMFx1NEUyQVx1OEZEQlx1N0EwQlx1RkYwQ1x1NEUwRFx1NTE4RFx1NjMwOVx1NTNGN1x1OTFDRFx1NjVCMFx1NjMxMVxyXG4gICAgICAgIGNvbnN0IGZvdW5kID0gbGlzdC5maW5kKChpdGVtKSA9PiBpdGVtLnBpZCA9PT0gcGlkKVxyXG4gICAgICAgIGlmICghZm91bmQpIHJldHVybiByZWNvcmQoZmFsc2UsIGBcdThGREJcdTdBMEIgJHtwaWR9IFx1NURGMlx1N0VDRlx1NEUwRFx1NTcyOFx1NEU4Nlx1RkYwQ1x1NTIzN1x1NjVCMFx1NTIxN1x1ODg2OFx1NTE4RFx1OEJENWApXHJcbiAgICAgICAgaWYgKCFmb3VuZC51aW4pIHJldHVybiByZWNvcmQoZmFsc2UsICdcdThGRDlcdTRFMkFcdThGREJcdTdBMEJcdThCQTRcdTRFMERcdTUxRkFcdTc2N0JcdTVGNTVcdTc2ODRcdTUzRjdcdUZGMUJcdTUxNDhcdTc2N0JcdTVGNTVcdTUyQTlcdTc0MDZcdTUzRjdcdUZGMENcdTdCNDkgU25vd0x1bWEgXHU4QkM2XHU1MjJCXHU1NDBFXHU1MThEXHU4QkQ1JylcclxuICAgICAgICBpZiAoZm91bmQudWluICE9PSBib3QpIHJldHVybiByZWNvcmQoZmFsc2UsIGBcdThGRDlcdTRFMkFcdThGREJcdTdBMEJcdTc2N0JcdTVGNTVcdTc2ODRcdTY2MkYgJHtmb3VuZC51aW59XHVGRjBDXHU0RTBEXHU2NjJGXHU1MkE5XHU3NDA2XHU1M0Y3ICR7Ym90fWApXHJcbiAgICAgICAgcHJvYyA9IGZvdW5kXHJcbiAgICAgIH0gZWxzZSB7XHJcbiAgICAgICAgY29uc3QgcGljayA9IHBpY2tCb3RQcm9jZXNzKGxpc3QsIGJvdClcclxuICAgICAgICBwcm9jID0gcGljay5wcm9jXHJcbiAgICAgICAgcmVhc29uID0gcGljay5yZWFzb25cclxuICAgICAgfVxyXG4gICAgICBpZiAoIXByb2MpIHJldHVybiByZWNvcmQoZmFsc2UsIHJlYXNvbilcclxuICAgICAgcmVtZW1iZXJCb3ROaWNrbmFtZShbcHJvY10pXHJcbiAgICAgIC8vIFx1NTQwQ1x1NEUwMFx1NjVGNlx1OTVGNFx1NTNFQVx1NEZERFx1NzU1OVx1NEUwMFx1NEUyQVx1NjNBNVx1NTE2NVx1RkYxQVx1NjNBNVx1NTE2NVx1NTI0RFx1NTE0OFx1NjRBNFx1OTUwMFx1OTY2NFx1NzZFRVx1NjgwN1x1OEZEQlx1N0EwQlx1NTkxNlx1NjI0MFx1NjcwOVx1NURGMlx1NjNBNVx1NTE2NVx1NzY4NFx1OEZEQlx1N0EwQlxyXG4gICAgICBjb25zdCBzdGFsZSA9IG5ldyBTZXQ8bnVtYmVyPigpXHJcbiAgICAgIGZvciAoY29uc3QgaXRlbSBvZiBsaXN0KSB7XHJcbiAgICAgICAgaWYgKChpdGVtLmluamVjdGVkIHx8IGl0ZW0uY29ubmVjdGVkKSAmJiBpdGVtLnBpZCAhPT0gcHJvYy5waWQpIHN0YWxlLmFkZChpdGVtLnBpZClcclxuICAgICAgfVxyXG4gICAgICBmb3IgKGNvbnN0IG9sZFBpZCBvZiBzdGFsZSkge1xyXG4gICAgICAgIHRyeSB7XHJcbiAgICAgICAgICBjb25zdCB1bmRvbmUgPSBhd2FpdCB3ZWJ1aS51bmxvYWQob2xkUGlkKVxyXG4gICAgICAgICAgaWYgKCF1bmRvbmUub2spIHtcclxuICAgICAgICAgICAgcmV0dXJuIHJlY29yZChcclxuICAgICAgICAgICAgICBmYWxzZSxcclxuICAgICAgICAgICAgICBgXHU1MjA3XHU2MzYyXHU1MkE5XHU3NDA2XHU1M0Y3XHU1OTMxXHU4RDI1XHVGRjFBXHU2NEE0XHU5NTAwIHBpZCAke29sZFBpZH0gXHU3Njg0XHU2M0E1XHU1MTY1XHU2Q0ExXHU2MjEwXHU1MjlGXHVGRjA4JHt1bmRvbmUubWVzc2FnZX1cdUZGMDlcdUZGMENcdTY3MkNcdTZCMjFcdTZDQTFcdTY3MDlcdTYzQTVcdTUxNjVcdTY1QjBcdTUzRjdgLFxyXG4gICAgICAgICAgICApXHJcbiAgICAgICAgICB9XHJcbiAgICAgICAgICBpZiAocGVuZGluZ1ZlcmlmeSA9PT0gb2xkUGlkKSBwZW5kaW5nVmVyaWZ5ID0gbnVsbFxyXG4gICAgICAgICAgaWYgKGxhc3RJbmplY3RlZFBpZCA9PT0gb2xkUGlkKSBsYXN0SW5qZWN0ZWRQaWQgPSBudWxsXHJcbiAgICAgICAgICBsb2cuaW5mbyhgXHU1MjA3XHU2MzYyXHU1MkE5XHU3NDA2XHU1M0Y3XHVGRjFBXHU1REYyXHU2NEE0XHU5NTAwIHBpZCAke29sZFBpZH0gXHU3Njg0XHU2M0E1XHU1MTY1YClcclxuICAgICAgICB9IGNhdGNoIChlcnJvcikge1xyXG4gICAgICAgICAgcmV0dXJuIHJlY29yZChcclxuICAgICAgICAgICAgZmFsc2UsXHJcbiAgICAgICAgICAgIGBcdTUyMDdcdTYzNjJcdTUyQTlcdTc0MDZcdTUzRjdcdTU5MzFcdThEMjVcdUZGMUFcdTY0QTRcdTk1MDAgcGlkICR7b2xkUGlkfSBcdTc2ODRcdTYzQTVcdTUxNjVcdTUxRkFcdTk1MTlcdUZGMDgkeyhlcnJvciBhcyBFcnJvcikubWVzc2FnZX1cdUZGMDlcdUZGMENcdTY3MkNcdTZCMjFcdTZDQTFcdTY3MDlcdTYzQTVcdTUxNjVcdTY1QjBcdTUzRjdgLFxyXG4gICAgICAgICAgKVxyXG4gICAgICAgIH1cclxuICAgICAgfVxyXG4gICAgICBpZiAocHJvYy5pbmplY3RlZCAmJiBwcm9jLmNvbm5lY3RlZCkge1xyXG4gICAgICAgIGxhc3RJbmplY3RlZFBpZCA9IHByb2MucGlkXHJcbiAgICAgICAgbGFzdEF0dGFjaCA9IHsgYXQ6IERhdGUubm93KCksIG9rOiB0cnVlLCBtZXNzYWdlOiBgXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHVGRjA4cGlkICR7cHJvYy5waWR9XHVGRjA5XHU1REYyXHU2M0E1XHU1MTY1YCB9XHJcbiAgICAgICAgcmV0dXJuIGxhc3RBdHRhY2hcclxuICAgICAgfVxyXG4gICAgICB0cnkge1xyXG4gICAgICAgIGNvbnN0IHJlc3VsdCA9IGF3YWl0IHdlYnVpLmxvYWQocHJvYy5waWQpXHJcbiAgICAgICAgaWYgKHJlc3VsdC5vaykgbGFzdEluamVjdGVkUGlkID0gcHJvYy5waWRcclxuICAgICAgICByZXR1cm4gcmVjb3JkKHJlc3VsdC5vaywgcmVzdWx0Lm9rID8gYFx1NURGMlx1NjNBNVx1NTE2NSBRUSBcdThGREJcdTdBMEJcdUZGMDhwaWQgJHtwcm9jLnBpZH1cdUZGMDlgIDogYFx1NjNBNVx1NTE2NVx1NTkzMVx1OEQyNVx1RkYxQSR7cmVzdWx0Lm1lc3NhZ2V9YClcclxuICAgICAgfSBjYXRjaCAoZXJyb3IpIHtcclxuICAgICAgICByZXR1cm4gcmVjb3JkKGZhbHNlLCBgXHU2M0E1XHU1MTY1XHU1OTMxXHU4RDI1XHVGRjFBJHsoZXJyb3IgYXMgRXJyb3IpLm1lc3NhZ2V9YClcclxuICAgICAgfVxyXG4gICAgfSxcclxuICAgIGFzeW5jIHVubG9hZExhc3QocGlkPzogbnVtYmVyKTogUHJvbWlzZTxTbm93THVtYVJlc3VsdD4ge1xyXG4gICAgICBsZXQgdGFyZ2V0ID0gdHlwZW9mIHBpZCA9PT0gJ251bWJlcicgJiYgcGlkID4gMCA/IHBpZCA6IGxhc3RJbmplY3RlZFBpZFxyXG4gICAgICBpZiAoIXRhcmdldCkge1xyXG4gICAgICAgIC8vIFx1NkNBMVx1NjcwOVx1NjcyQ1x1NkIyMVx1OEJCMFx1NUY1NVx1RkYwOFx1NkJENFx1NTk4Mlx1NjYyRlx1NEUwQVx1NkIyMVx1NEYxQVx1OEJERFx1NjNBNVx1NTE2NVx1NzY4NFx1RkYwOVx1RkYxQVx1NjMwOVx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1NjI3RVx1OTBBM1x1NEUyQVx1NURGMlx1NjNBNVx1NTE2NVx1NzY4NFx1OEZEQlx1N0EwQlxyXG4gICAgICAgIHRyeSB7XHJcbiAgICAgICAgICBjb25zdCBsaXN0ID0gYXdhaXQgd2VidWkucHJvY2Vzc2VzKClcclxuICAgICAgICAgIGNvbnN0IGJvdCA9IGJvdFFRKClcclxuICAgICAgICAgIGNvbnN0IGZvdW5kID0gbGlzdC5maW5kKChpdGVtKSA9PiBpdGVtLnVpbiA9PT0gYm90ICYmIChpdGVtLmluamVjdGVkIHx8IGl0ZW0uY29ubmVjdGVkKSlcclxuICAgICAgICAgIHRhcmdldCA9IGZvdW5kPy5waWQgPz8gMFxyXG4gICAgICAgIH0gY2F0Y2ggKGVycm9yKSB7XHJcbiAgICAgICAgICByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6IGBcdThCRkJcdTRFMERcdTUyMzAgUVEgXHU4RkRCXHU3QTBCXHU1MjE3XHU4ODY4XHVGRjFBJHtkZXNjcmliZVByb2Nlc3NMaXN0RXJyb3IoZXJyb3IpfWAgfVxyXG4gICAgICAgIH1cclxuICAgICAgfVxyXG4gICAgICBpZiAoIXRhcmdldCkgcmV0dXJuIHsgb2s6IGZhbHNlLCBtZXNzYWdlOiAnXHU2Q0ExXHU2NzA5XHU1M0VGXHU2NEE0XHU5NTAwXHU3Njg0XHU2M0E1XHU1MTY1XHVGRjFBXHU1MTQ4XHU1NzI4XHU3QjJDIDMgXHU2QjY1XHU2M0E1XHU1MTY1XHU1MkE5XHU3NDA2XHU1M0Y3JyB9XHJcbiAgICAgIHRyeSB7XHJcbiAgICAgICAgY29uc3QgcmVzdWx0ID0gYXdhaXQgd2VidWkudW5sb2FkKHRhcmdldClcclxuICAgICAgICBpZiAocmVzdWx0Lm9rKSB7XHJcbiAgICAgICAgICBwZW5kaW5nVmVyaWZ5ID0gbnVsbFxyXG4gICAgICAgICAgaWYgKGxhc3RJbmplY3RlZFBpZCA9PT0gdGFyZ2V0KSBsYXN0SW5qZWN0ZWRQaWQgPSBudWxsXHJcbiAgICAgICAgICBsYXN0QXR0YWNoID0geyBhdDogRGF0ZS5ub3coKSwgb2s6IGZhbHNlLCBtZXNzYWdlOiBgXHU1REYyXHU2NEE0XHU5NTAwIHBpZCAke3RhcmdldH0gXHU3Njg0XHU2M0E1XHU1MTY1YCB9XHJcbiAgICAgICAgICBsb2cuaW5mbyhsYXN0QXR0YWNoLm1lc3NhZ2UpXHJcbiAgICAgICAgfSBlbHNlIHtcclxuICAgICAgICAgIGxvZy53YXJuKGBcdTY0QTRcdTk1MDAgcGlkICR7dGFyZ2V0fSBcdTc2ODRcdTYzQTVcdTUxNjVcdTU5MzFcdThEMjVcdUZGMUEke3Jlc3VsdC5tZXNzYWdlIHx8ICdcdTY0QTRcdTk1MDBcdTU5MzFcdThEMjUnfWApXHJcbiAgICAgICAgfVxyXG4gICAgICAgIHJldHVybiByZXN1bHRcclxuICAgICAgfSBjYXRjaCAoZXJyb3IpIHtcclxuICAgICAgICByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6IGBcdTY0QTRcdTk1MDBcdTYzQTVcdTUxNjVcdTU5MzFcdThEMjVcdUZGMUEkeyhlcnJvciBhcyBFcnJvcikubWVzc2FnZX1gIH1cclxuICAgICAgfVxyXG4gICAgfSxcclxuICAgIHJlY29uY2lsZUF0dGFjaCxcclxuICAgIGFzeW5jIGNvbmZpcm1Mb2dpbih1aW46IHN0cmluZyk6IFByb21pc2U8Ym9vbGVhbj4ge1xyXG4gICAgICBjb25zdCBib3QgPSBib3RRUSgpXHJcbiAgICAgIGNvbnN0IHBlbmQgPSBwZW5kaW5nVmVyaWZ5XHJcbiAgICAgIGlmIChTdHJpbmcodWluKSA9PT0gYm90KSB7XHJcbiAgICAgICAgaWYgKHBlbmQgIT09IG51bGwpIHtcclxuICAgICAgICAgIHBlbmRpbmdWZXJpZnkgPSBudWxsXHJcbiAgICAgICAgICBsYXN0QXR0YWNoID0geyBhdDogRGF0ZS5ub3coKSwgb2s6IHRydWUsIG1lc3NhZ2U6IGBcdTVERjJcdTY4MzhcdTVCRjlcdUZGMUFwaWQgJHtwZW5kfSBcdTc2N0JcdTVGNTVcdTc2ODRcdTVDMzFcdTY2MkZcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjcgJHtib3R9YCB9XHJcbiAgICAgICAgICBsb2cuaW5mbyhsYXN0QXR0YWNoLm1lc3NhZ2UpXHJcbiAgICAgICAgfVxyXG4gICAgICAgIHJldHVybiB0cnVlXHJcbiAgICAgIH1cclxuICAgICAgcGVuZGluZ1ZlcmlmeSA9IG51bGxcclxuICAgICAgbGV0IHVuZG9uZSA9IGZhbHNlXHJcbiAgICAgIGlmIChwZW5kICE9PSBudWxsKSB7XHJcbiAgICAgICAgaWYgKGxhc3RJbmplY3RlZFBpZCA9PT0gcGVuZCkgbGFzdEluamVjdGVkUGlkID0gbnVsbFxyXG4gICAgICAgIHRyeSB7XHJcbiAgICAgICAgICB1bmRvbmUgPSAoYXdhaXQgd2VidWkudW5sb2FkKHBlbmQpKS5va1xyXG4gICAgICAgIH0gY2F0Y2ggKGVycm9yKSB7XHJcbiAgICAgICAgICBsb2cud2FybignXHU2NEE0XHU5NTAwXHU2M0E1XHU1MTY1XHU1OTMxXHU4RDI1XHVGRjFBJywgKGVycm9yIGFzIEVycm9yKS5tZXNzYWdlKVxyXG4gICAgICAgIH1cclxuICAgICAgfVxyXG4gICAgICBjb25zdCB0YWlsID0gcGVuZCA9PT0gbnVsbCA/ICcnIDogdW5kb25lID8gJ1x1RkYwQ1x1NUU3Nlx1NjRBNFx1OTUwMFx1NEU4Nlx1NjNBNVx1NTE2NScgOiBgXHVGRjFCcGlkICR7cGVuZH0gXHU3Njg0XHU2M0E1XHU1MTY1XHU2NEE0XHU0RTBEXHU2Mzg5XHVGRjBDXHU5MUNEXHU1NDJGXHU5MEEzXHU0RTJBIFFRIFx1NUMzMVx1NkNBMVx1NEU4NmBcclxuICAgICAgcmV0dXJuIHJlY29yZChmYWxzZSwgYFx1OEZERVx1NEUwQVx1NzY4NFx1NjYyRiAke3VpbiB8fCAnXHU2NzJBXHU3N0U1XHU1M0Y3J31cdUZGMENcdTRFMERcdTY2MkZcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjcgJHtib3R9XHVGRjBDXHU1REYyXHU2NUFEXHU1RjAwXHU0RTBEXHU3NTI4JHt0YWlsfWApLm9rXHJcbiAgICB9LFxyXG4gICAgbG9naW5TdGF0ZSgpOiB7IG9rOiBib29sZWFuOyBtZXNzYWdlOiBzdHJpbmc7IGNvZGU6IHN0cmluZyB9IHtcclxuICAgICAgcmV0dXJuIHdlYnVpLmxvZ2luU3RhdGUoKVxyXG4gICAgfSxcclxuICAgIHBhc3N3b3JkKCk6IHN0cmluZyB7XHJcbiAgICAgIHJldHVybiBvcHRpb25zLnBhc3N3b3JkKClcclxuICAgIH0sXHJcbiAgICBhc3luYyByZXNldFBhc3N3b3JkKCk6IFByb21pc2U8U25vd0x1bWFSZXN1bHQ+IHtcclxuICAgICAgY29uc3QgaW5zdCA9IGRldGVjdEluc3RhbGwoZGlyKCkpXHJcbiAgICAgIGlmICghaW5zdC5pbnN0YWxsZWQpIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogaW5zdC5yZWFzb24gfVxyXG4gICAgICBpZiAoY2hpbGQpIHtcclxuICAgICAgICB0cnkge1xyXG4gICAgICAgICAgY2hpbGQua2lsbCgpXHJcbiAgICAgICAgfSBjYXRjaCB7XHJcbiAgICAgICAgICAvLyBcdTVERjJcdTdFQ0ZcdTkwMDBcdTRFODZcclxuICAgICAgICB9XHJcbiAgICAgIH0gZWxzZSBpZiAoYXdhaXQgd2VidWkucnVubmluZygpKSB7XHJcbiAgICAgICAgLy8gXHU0RTBEXHU2NjJGXHU2M0QyXHU0RUY2XHU1NDJGXHU1MkE4XHU3Njg0XHVGRjFBXHU3ODZFXHU4QkE0XHU1MzYwXHU3NzQwXHU2M0E3XHU1MjM2XHU1M0YwXHU3QUVGXHU1M0UzXHU3Njg0XHU1QzMxXHU2NjJGXHU5MTREXHU3RjZFXHU3NkVFXHU1RjU1XHU5MUNDXHU5MEEzXHU0RUZEXHVGRjBDXHU2MjREXHU2NTYyXHU1MDVDXHU1QjgzXHJcbiAgICAgICAgY29uc3QgcGlkID0gYXdhaXQgZmluZFJ1bm5pbmdQaWQoKVxyXG4gICAgICAgIGlmICghcGlkKSByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6ICdcdTY3MDlcdTRFMDBcdTRFMkEgU25vd0x1bWEgXHU1NzI4XHU4RkQwXHU4ODRDXHVGRjBDXHU0RjQ2XHU0RTBEXHU2NjJGXHU5MTREXHU3RjZFXHU3NkVFXHU1RjU1XHU5MUNDXHU5MEEzXHU0RUZEXHVGRjBDXHU2Q0ExXHU2Q0Q1XHU2NkZGXHU0RjYwXHU5MUNEXHU3RjZFJyB9XHJcbiAgICAgICAgdHJ5IHtcclxuICAgICAgICAgIHByb2Nlc3Mua2lsbChwaWQpXHJcbiAgICAgICAgfSBjYXRjaCAoZXJyb3IpIHtcclxuICAgICAgICAgIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogYFx1NTA1Q1x1NEUwRFx1NjM4OVx1NkI2M1x1NTcyOFx1OEZEMFx1ODg0Q1x1NzY4NCBTbm93THVtYVx1RkYxQSR7KGVycm9yIGFzIEVycm9yKS5tZXNzYWdlfWAgfVxyXG4gICAgICAgIH1cclxuICAgICAgfVxyXG4gICAgICBmb3IgKGxldCBpID0gMDsgaSA8IDIwICYmIChhd2FpdCB3ZWJ1aS5ydW5uaW5nKCkpOyBpICs9IDEpIGF3YWl0IHNsZWVwKDUwMClcclxuICAgICAgdHJ5IHtcclxuICAgICAgICB1bmxpbmtTeW5jKGpvaW4oaW5zdC5kaXIsICdjb25maWcnLCAnd2VidWkuanNvbicpKVxyXG4gICAgICB9IGNhdGNoIHtcclxuICAgICAgICAvLyBcdTY3MkNcdTY3NjVcdTVDMzFcdTZDQTFcdTY3MDlcclxuICAgICAgfVxyXG4gICAgICB3ZWJ1aS5yZXNldFRva2VuKClcclxuICAgICAgb3B0aW9ucy5zYXZlUGFzc3dvcmQoZ2VuZXJhdGVQYXNzd29yZCgpLCB0cnVlKVxyXG4gICAgICByZXR1cm4gc3RhcnRPbmNlKClcclxuICAgIH0sXHJcbiAgICBoZWFsTWlzc2luZ1Bhc3N3b3JkLFxyXG4gICAgcmVzZXQoKTogdm9pZCB7XHJcbiAgICAgIGxhc3RBdHRhY2ggPSB7IGF0OiAwLCBvazogZmFsc2UsIG1lc3NhZ2U6ICcnIH1cclxuICAgICAgcGVuZGluZ1ZlcmlmeSA9IG51bGxcclxuICAgICAgbGFzdEluamVjdGVkUGlkID0gbnVsbFxyXG4gICAgICBib3ROaWNrbmFtZSA9ICcnXHJcbiAgICAgIGJvdE5pY2tuYW1lRm9yID0gJydcclxuICAgICAgbGFzdFJlY29uY2lsZUF0ID0gMFxyXG4gICAgICB3ZWJ1aS5yZXNldFRva2VuKClcclxuICAgICAgbG9nLmluZm8oJ1x1NURGMlx1NkUwNVx1N0E3QSBTbm93THVtYSBcdTRGMUFcdThCRERcdTdGMTNcdTVCNTgnKVxyXG4gICAgfSxcclxuICAgIGRpc3Bvc2UoKTogdm9pZCB7XHJcbiAgICAgIGNvbnN0IHByb2MgPSBjaGlsZFxyXG4gICAgICBjaGlsZCA9IG51bGxcclxuICAgICAgaWYgKCFwcm9jIHx8IHByb2MuZXhpdENvZGUgIT09IG51bGwpIHJldHVyblxyXG4gICAgICB0cnkge1xyXG4gICAgICAgIHByb2Mua2lsbCgpXHJcbiAgICAgICAgbG9nLmluZm8oJ1x1NjNEMlx1NEVGNlx1NjUzNlx1NUMzRVx1RkYxQVx1NURGMlx1NTA1Q1x1NjM4OVx1ODFFQVx1NURGMVx1NTQyRlx1NTJBOFx1NzY4NCBTbm93THVtYScpXHJcbiAgICAgIH0gY2F0Y2gge1xyXG4gICAgICAgIC8vIFx1OEZEQlx1N0EwQlx1NURGMlx1N0VDRlx1ODFFQVx1NURGMVx1OTAwMFx1NTFGQVx1NEU4NlxyXG4gICAgICB9XHJcbiAgICB9LFxyXG4gICAgZ2V0IG93bnNQcm9jZXNzKCk6IGJvb2xlYW4ge1xyXG4gICAgICByZXR1cm4gQm9vbGVhbihjaGlsZClcclxuICAgIH0sXHJcbiAgICBnZXQgbGFzdEF0dGFjaCgpOiBBdHRhY2hSZXN1bHQge1xyXG4gICAgICByZXR1cm4gbGFzdEF0dGFjaFxyXG4gICAgfSxcclxuICAgIGdldCBib3ROaWNrbmFtZSgpOiBzdHJpbmcge1xyXG4gICAgICByZXR1cm4gYm90Tmlja25hbWVcclxuICAgIH0sXHJcbiAgICBnZXQgd2VidWlVcmwoKTogc3RyaW5nIHtcclxuICAgICAgcmV0dXJuIGAke3dlYnVpLmJhc2UoKX0vYFxyXG4gICAgfSxcclxuICB9XHJcbn1cclxuIiwgIi8vIEx1bWEgXHUwMEI3IFNub3dMdW1hIFx1NjNBN1x1NTIzNlx1NTNGMFx1RkYwOFdlYlVJXHVGRjA5XHU1QkEyXHU2MjM3XHU3QUVGXHVGRjFBXHU3NjdCXHU1RjU1XHU2MzYyIHRva2VuXHUzMDAxXHU4QkZCIFFRIFx1OEZEQlx1N0EwQlx1NTIxN1x1ODg2OFx1MzAwMVx1NkNFOFx1NTE2NSAvIFx1NjRBNFx1OTUwMFx1NkNFOFx1NTE2NVx1MzAwMlxyXG4vL1xyXG4vLyBcdTUzRUFcdTU3MjggMTI3LjAuMC4xOjx3ZWJ1aVBvcnQ+IFx1NEUwQVx1NTQ4Q1x1NjcyQ1x1NjczQVx1NzY4NCBTbm93THVtYSBcdThCRjRcdThCRERcdUZGMENcdTRFMERcdTc4QjBcdTVCODNcdTc2ODRcdTc1MjhcdTYyMzdcdTUzNEZcdThCQUVcdUZGMDhcdTU0MENcdTYxMEZcdTRFMEVcdTU0MjZcdTc1MzFcdTRFM0JcdTRFQkFcdTUxQjNcdTVCOUFcdUZGMDlcdTMwMDJcclxuLy8gXHU1QkM2XHU3ODAxXHU3NTMxXHU2M0QyXHU0RUY2XHU3NTFGXHU2MjEwXHU1RTc2XHU0RkREXHU1QjU4XHVGRjA4XHU3QjJDXHU0RTAwXHU2QjIxXHU1NDJGXHU1MkE4IFNub3dMdW1hIFx1NjVGNlx1OTAxQVx1OEZDNyBTTk9XTFVNQV9XRUJVSV9CT09UU1RSQVBfUEFTU1dPUkQgXHU0RUE0XHU3RUQ5XHU1QjgzXHVGRjA5XHVGRjBDXHJcbi8vIFx1NjI0MFx1NEVFNVx1OEZEOVx1OTFDQ1x1NTNFQVx1N0JBMVx1MzAwQ1x1NjJGRlx1NUJDNlx1NzgwMVx1NjM2MiB0b2tlblx1MzAwRFx1RkYwQ3Rva2VuIFx1OEZDN1x1NjcxRlx1NjIxNlx1NUJDNlx1NzgwMVx1NTNEOFx1NEU4Nlx1NUMzMVx1OTFDRFx1NjVCMFx1NzY3Qlx1NUY1NVx1MzAwMlxyXG5cclxuaW1wb3J0IHsgcmVnaXN0ZXJTZWNyZXQgfSBmcm9tICcuLi8uLi9jb3JlL3JlZGFjdC5qcydcclxuXHJcbi8qKiBcdTYzQTdcdTUyMzZcdTUzRjBcdTkxQ0NcdTRFMDBcdTRFMkEgUVEgXHU4RkRCXHU3QTBCXHU3Njg0XHU3MkI2XHU2MDAxXHVGRjA4XHU1QjU3XHU2QkI1XHU4OEMxXHU1MjZBXHU4MUVBIC9hcGkvcHJvY2Vzc2VzXHVGRjA5XHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgU25vd0x1bWFQcm9jZXNzIHtcclxuICAvKiogXHU4RkRCXHU3QTBCXHU1M0Y3XHUzMDAyICovXHJcbiAgcGlkOiBudW1iZXJcclxuICAvKiogXHU4RkRCXHU3QTBCXHU1NDBEXHVGRjA4XHU0RTAwXHU4MjJDXHU2NjJGIFFRLmV4ZVx1RkYwOVx1MzAwMiAqL1xyXG4gIG5hbWU6IHN0cmluZ1xyXG4gIC8qKiBTbm93THVtYSBcdTVERjJcdTdFQ0ZcdTYyOEFcdThGRDlcdTRFMkFcdThGREJcdTdBMEIgaG9vayBcdTRFMEFcdTRFODZcdTMwMDIgKi9cclxuICBpbmplY3RlZDogYm9vbGVhblxyXG4gIC8qKiBob29rIFx1NEU0Qlx1NTQwRVx1NzY4NFx1OEZERVx1NjNBNVx1NjYyRlx1NTQyNlx1NkI2M1x1NUUzOFx1MzAwMiAqL1xyXG4gIGNvbm5lY3RlZDogYm9vbGVhblxyXG4gIC8qKiBcdThGRDlcdTRFMkFcdThGREJcdTdBMEJcdTkxQ0NcdTc2ODQgUVEgXHU1REYyXHU3RUNGXHU3NjdCXHU1RjU1XHUzMDAyICovXHJcbiAgbG9nZ2VkSW46IGJvb2xlYW5cclxuICAvKiogU25vd0x1bWEgXHU3RUQ5XHU3Njg0XHU1MzlGXHU1OUNCXHU3MkI2XHU2MDAxXHU2NTg3XHU1QjU3XHUzMDAyICovXHJcbiAgc3RhdHVzOiBzdHJpbmdcclxuICAvKiogU25vd0x1bWEgXHU3RUQ5XHU3Njg0XHU5NTE5XHU4QkVGXHVGRjA4XHU2Q0ExXHU2NzA5XHU1QzMxXHU2NjJGXHU3QTdBXHU0RTMyXHVGRjA5XHUzMDAyICovXHJcbiAgZXJyb3I6IHN0cmluZ1xyXG4gIC8qKiBcdTc2N0JcdTVGNTVcdTc2ODQgUVEgXHU1M0Y3XHVGRjFCXHU4QkE0XHU0RTBEXHU1MUZBXHU2NzY1XHU2NjJGXHU3QTdBXHU0RTMyXHUzMDAyICovXHJcbiAgdWluOiBzdHJpbmdcclxuICAvKiogXHU2NjM1XHU3OUYwXHUzMDAyICovXHJcbiAgbmlja25hbWU6IHN0cmluZ1xyXG59XHJcblxyXG4vKiogXHU2M0E3XHU1MjM2XHU1M0YwXHU1QkEyXHU2MjM3XHU3QUVGXHU5NzAwXHU4OTgxXHU3Njg0XHU4RjkzXHU1MTY1XHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgU25vd0x1bWFXZWJVaU9wdGlvbnMge1xyXG4gIC8qKiBcdTYzQTdcdTUyMzZcdTUzRjBcdTdBRUZcdTUzRTNcdUZGMDhcdTczQjBcdTUzRDZcdUZGMENcdTk3NjJcdTY3N0ZcdTY1MzlcdTRFODZcdTRFMERcdTc1MjhcdTkxQ0RcdTVFRkFcdUZGMDlcdTMwMDIgKi9cclxuICBwb3J0OiAoKSA9PiBudW1iZXJcclxuICAvKiogXHU2M0E3XHU1MjM2XHU1M0YwXHU1QkM2XHU3ODAxXHVGRjA4XHU3M0IwXHU1M0Q2XHVGRjA5XHUzMDAyICovXHJcbiAgcGFzc3dvcmQ6ICgpID0+IHN0cmluZ1xyXG59XHJcblxyXG4vKiogXHU2M0E3XHU1MjM2XHU1M0YwXHU1QkEyXHU2MjM3XHU3QUVGXHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgU25vd0x1bWFXZWJVaSB7XHJcbiAgLyoqIFx1NjNBN1x1NTIzNlx1NTNGMFx1NTczMFx1NTc0MFx1RkYwOFx1OTc2Mlx1Njc3Rlx1NEUwQVx1MzAwQ1x1NjI1M1x1NUYwMFx1NjNBN1x1NTIzNlx1NTNGMFx1MzAwRFx1NzUyOFx1RkYwOVx1MzAwMiAqL1xyXG4gIGJhc2UoKTogc3RyaW5nXHJcbiAgLyoqIFx1NzY3Qlx1NUY1NVx1NjM2MiB0b2tlblx1RkYxQlx1NkNBMVx1NUJDNlx1NzgwMSAvIFx1NUJDNlx1NzgwMVx1NEUwRFx1NUJGOVx1NEYxQVx1NjI5Qlx1OTUxOVx1MzAwMiAqL1xyXG4gIGxvZ2luKCk6IFByb21pc2U8c3RyaW5nPlxyXG4gIC8qKiBcdTYzQTdcdTUyMzZcdTUzRjBcdThGREJcdTdBMEJcdTY2MkZcdTU0MjZcdTU3MjhcdUZGMDhcdTgwRkRcdTU2REUgL2FwaS9zdGF0dXMgXHU1QzMxXHU3Qjk3XHVGRjA5XHUzMDAyICovXHJcbiAgcnVubmluZygpOiBQcm9taXNlPGJvb2xlYW4+XHJcbiAgLyoqIFx1NjcwMFx1OEZEMVx1NEUwMFx1NkIyMVx1NURGMlx1NzdFNVx1NzY4NFx1NzY3Qlx1NUY1NVx1N0VEM1x1OEJCQVx1RkYwOFx1NTNFQVx1OEJGQlx1N0YxM1x1NUI1OFx1RkYwQ1x1NEUwRFx1NEYxQVx1ODlFNlx1NTNEMVx1NzcxRlx1NUI5RVx1NzY3Qlx1NUY1NVx1RkYwOVx1MzAwMiAqL1xyXG4gIGxvZ2luU3RhdGUoKTogeyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nOyBjb2RlOiBzdHJpbmcgfVxyXG4gIC8qKiBcdTYyNEJcdTkxQ0NcdTY3MDlcdTZDQTFcdTY3MDlcdThGRDhcdTU3MjhcdTY3MDlcdTY1NDhcdTY3MUZcdTUxODVcdTc2ODRcdTc2N0JcdTVGNTUgdG9rZW5cdUZGMDhcdTU0MEVcdTUzRjBcdTVCRjlcdThEMjZcdTYzNkVcdTZCNjRcdTUxQjNcdTVCOUFcdTgwRkRcdTRFMERcdTgwRkRcdTY3RTVcdThGREJcdTdBMEJcdTUyMTdcdTg4NjhcdUZGMUJcdTZDQTEgdG9rZW4gXHU1QzMxXHU4REYzXHU4RkM3XHVGRjBDXHU3RUREXHU0RTBEXHU4OUU2XHU1M0QxXHU3NjdCXHU1RjU1XHVGRjA5XHUzMDAyICovXHJcbiAgaGFzVG9rZW4oKTogYm9vbGVhblxyXG4gIC8qKiBcdThCRkIgUVEgXHU4RkRCXHU3QTBCXHU1MjE3XHU4ODY4XHUzMDAyICovXHJcbiAgcHJvY2Vzc2VzKCk6IFByb21pc2U8U25vd0x1bWFQcm9jZXNzW10+XHJcbiAgLyoqXHJcbiAgICogXHU4QkE5IFNub3dMdW1hIFx1OTFDRFx1NjVCMFx1NjNBMlx1NkQ0Qlx1NjdEMFx1NEUyQVx1OEZEQlx1N0EwQlx1NzY3Qlx1NUY1NVx1NzY4NFx1OEQyNlx1NTNGN1x1RkYwOFx1NEYxQVx1NUYzQVx1NTIzNlx1NEY1Q1x1NUU5Rlx1NUI4M1x1NzY4NFx1OEQyNlx1NTNGN1x1N0YxM1x1NUI1OFx1RkYwOVx1RkYwQ1x1OEZENFx1NTZERVx1NjcwMFx1NjVCMFx1NzY4NFx1OEZEQlx1N0EwQlx1NEZFMVx1NjA2Rlx1MzAwMlxyXG4gICAqIEBwYXJhbSBwaWQgXHU4RkRCXHU3QTBCXHU1M0Y3XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NzAwXHU2NUIwXHU4RkRCXHU3QTBCXHU0RkUxXHU2MDZGXHVGRjFCXHU2M0E3XHU1MjM2XHU1M0YwXHU2Q0ExXHU3RUQ5XHU1NkRFXHU2NzY1XHU2NUY2XHU2NjJGIG51bGxcdTMwMDJcclxuICAgKi9cclxuICByZWZyZXNoUHJvY2VzcyhwaWQ6IG51bWJlcik6IFByb21pc2U8U25vd0x1bWFQcm9jZXNzIHwgbnVsbD5cclxuICAvKiogXHU3RUQ5XHU2N0QwXHU0RTJBXHU4RkRCXHU3QTBCXHU2Q0U4XHU1MTY1IGhvb2tcdTMwMDIgKi9cclxuICBsb2FkKHBpZDogbnVtYmVyKTogUHJvbWlzZTx7IG9rOiBib29sZWFuOyBtZXNzYWdlOiBzdHJpbmcgfT5cclxuICAvKiogXHU2NEE0XHU5NTAwXHU2N0QwXHU0RTJBXHU4RkRCXHU3QTBCXHU3Njg0XHU2Q0U4XHU1MTY1XHUzMDAyICovXHJcbiAgdW5sb2FkKHBpZDogbnVtYmVyKTogUHJvbWlzZTx7IG9rOiBib29sZWFuOyBtZXNzYWdlOiBzdHJpbmcgfT5cclxuICAvKiogXHU1RkQ4XHU2Mzg5XHU3RjEzXHU1QjU4XHU3Njg0IHRva2VuXHVGRjA4XHU5MUNEXHU1NDJGIFNub3dMdW1hIC8gXHU2NTM5XHU1QkM2XHU3ODAxXHU1NDBFXHU4QzAzXHU3NTI4XHVGRjA5XHUzMDAyICovXHJcbiAgcmVzZXRUb2tlbigpOiB2b2lkXHJcbn1cclxuXHJcbi8qKiB0b2tlbiBcdTY3MDlcdTY1NDhcdTY3MUZcdUZGMUEzMCBcdTUyMDZcdTk0OUZcdTVDMzFcdTkxQ0RcdTY1QjBcdTc2N0JcdTVGNTVcdTRFMDBcdTZCMjFcdUZGMENcdTkwN0ZcdTUxNERcdTYyRkZcdTc3NDBcdThGQzdcdTY3MUYgdG9rZW4gXHU0RTAwXHU3NkY0IDQwMVx1MzAwMiAqL1xyXG5jb25zdCBUT0tFTl9UVEwgPSAzMCAqIDYwXzAwMFxyXG5cclxuLyoqIFx1NzY3Qlx1NUY1NVx1NTkzMVx1OEQyNVx1NTQwRVx1NzY4NFx1NUMwMVx1OTUwMVx1RkYxQVx1NTQwQ1x1NEUwMFx1NUJDNlx1NzgwMVx1MzAwMVx1NTFCN1x1NTM3NFx1NkNBMVx1NTIzMFx1NEU0Qlx1NTI0RFx1NEUwRFx1NTE4RFx1NjI1MyAvYXBpL2xvZ2luXHVGRjA4XHU5NjMyXHU2QjYyXHU2MjhBXHU1QzFEXHU4QkQ1XHU2QjIxXHU2NTcwXHU4MDE3XHU1MTQ5XHVGRjA5XHUzMDAyICovXHJcbmludGVyZmFjZSBMb2dpbkJsb2NrIHtcclxuICAvKiogXHU4OUU2XHU1M0QxXHU1QzAxXHU5NTAxXHU2NUY2XHU3Njg0XHU1QkM2XHU3ODAxXHVGRjFBXHU1QkM2XHU3ODAxXHU2MzYyXHU0RTg2XHU1QzMxXHU4MUVBXHU1MkE4XHU4OUUzXHU5NjY0XHUzMDAyICovXHJcbiAgcGFzc3dvcmQ6IHN0cmluZ1xyXG4gIC8qKiBcdTVDMDFcdTk1MDFcdTUzOUZcdTU2RTBcdTUyMDZcdTdDN0JcdUZGMDhcdTRFMEUgU25vd0x1bWFXZWJVaUVycm9yLmNvZGUgXHU0RTAwXHU4MUY0XHVGRjA5XHUzMDAyICovXHJcbiAgY29kZTogc3RyaW5nXHJcbiAgLyoqIFx1N0VEOVx1NEUzQlx1NEVCQVx1NzcwQlx1NzY4NFx1OEJGNFx1NjYwRVx1MzAwMiAqL1xyXG4gIG1lc3NhZ2U6IHN0cmluZ1xyXG4gIC8qKiBcdTg5RTNcdTk2NjRcdTY1RjZcdTk1RjRcdUZGMDhcdTZCRUJcdTc5RDJcdUZGMDlcdUZGMUJJbmZpbml0eSA9IFx1N0I0OVx1NUJDNlx1NzgwMVx1NTNEOFx1NjZGNFx1NjIxNiByZXNldFRva2VuIFx1NjI0RFx1ODlFM1x1OTY2NFx1MzAwMiAqL1xyXG4gIHVudGlsOiBudW1iZXJcclxufVxyXG5cclxuLyoqIFx1NjNBN1x1NTIzNlx1NTNGMFx1NjNBNVx1NTNFM1x1OEMwM1x1NzUyOFx1NTkzMVx1OEQyNVx1RkYxQXN0YXR1cyBcdTY2MkYgSFRUUCBcdTcyQjZcdTYwMDFcdTc4MDFcdUZGMENjb2RlIFx1NjYyRlx1NjNEMlx1NEVGNlx1ODFFQVx1NURGMVx1NzY4NFx1NTIwNlx1N0M3Qlx1MzAwMiAqL1xyXG5leHBvcnQgY2xhc3MgU25vd0x1bWFXZWJVaUVycm9yIGV4dGVuZHMgRXJyb3Ige1xyXG4gIHJlYWRvbmx5IHN0YXR1czogbnVtYmVyXHJcbiAgcmVhZG9ubHkgY29kZTogc3RyaW5nXHJcblxyXG4gIC8qKlxyXG4gICAqIEBwYXJhbSBtZXNzYWdlIFx1N0VEOVx1NEUzQlx1NEVCQVx1NzcwQlx1NzY4NFx1OEJGNFx1NjYwRVx1MzAwMlxyXG4gICAqIEBwYXJhbSBvcHRpb25zLnN0YXR1cyBIVFRQIFx1NzJCNlx1NjAwMVx1NzgwMVx1RkYwODAgPSBcdTY4MzlcdTY3MkNcdTZDQTFcdThGREVcdTRFMEFcdUZGMDlcdTMwMDJcclxuICAgKiBAcGFyYW0gb3B0aW9ucy5jb2RlIFx1NTIwNlx1N0M3Qlx1RkYxQW5vLXBhc3N3b3JkIC8gbXVzdC1jaGFuZ2UgLyB1bmF1dGhvcml6ZWQgLyBsb2NrZWQgLyBzdGFsZSAvIG9mZmxpbmVcdTMwMDJcclxuICAgKi9cclxuICBjb25zdHJ1Y3RvcihtZXNzYWdlOiBzdHJpbmcsIG9wdGlvbnM6IHsgc3RhdHVzPzogbnVtYmVyOyBjb2RlPzogc3RyaW5nIH0gPSB7fSkge1xyXG4gICAgc3VwZXIobWVzc2FnZSlcclxuICAgIHRoaXMubmFtZSA9ICdTbm93THVtYVdlYlVpRXJyb3InXHJcbiAgICB0aGlzLnN0YXR1cyA9IG9wdGlvbnMuc3RhdHVzID8/IDBcclxuICAgIHRoaXMuY29kZSA9IG9wdGlvbnMuY29kZSA/PyAnJ1xyXG4gIH1cclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NjI4QVx1NEUwMFx1NEUyQSAvYXBpL3Byb2Nlc3NlcyBcdTY3NjFcdTc2RUVcdTg4QzFcdTUyNkFcdTYyMTBcdTk3NjJcdTY3N0ZcdTc1MjhcdTc2ODRcdTdFRDNcdTY3ODRcdTMwMDJcclxuICogQHBhcmFtIGl0ZW0gXHU2M0E3XHU1MjM2XHU1M0YwXHU4RkQ0XHU1NkRFXHU3Njg0XHU1MzlGXHU1OUNCXHU2NzYxXHU3NkVFXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1OEZEQlx1N0EwQlx1NEZFMVx1NjA2Rlx1RkYxQlx1NEUwRFx1NjYyRlx1NUJGOVx1OEM2MVx1NjIxNiBwaWQgXHU0RTBEXHU1NDA4XHU2Q0Q1XHU2NUY2XHU3RUQ5IG51bGxcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIHRvUHJvY2VzcyhpdGVtOiB1bmtub3duKTogU25vd0x1bWFQcm9jZXNzIHwgbnVsbCB7XHJcbiAgaWYgKCFpdGVtIHx8IHR5cGVvZiBpdGVtICE9PSAnb2JqZWN0JykgcmV0dXJuIG51bGxcclxuICBjb25zdCByYXcgPSBpdGVtIGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+XHJcbiAgY29uc3QgcGlkID0gTnVtYmVyKHJhdy5waWQpIHx8IDBcclxuICBpZiAocGlkIDw9IDApIHJldHVybiBudWxsXHJcbiAgY29uc3QgYWNjb3VudCA9IChyYXcuYWNjb3VudCAmJiB0eXBlb2YgcmF3LmFjY291bnQgPT09ICdvYmplY3QnID8gcmF3LmFjY291bnQgOiB7fSkgYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj5cclxuICAvLyBTbm93THVtYSBcdThCQTRcdTRFMERcdTUxRkFcdTUzRjdcdTY1RjZcdTUzRUZcdTgwRkRcdTdFRDkgbnVsbCAvICcnIC8gJzAnXHVGRjFBXHU3RURGXHU0RTAwXHU2MzA5XHU3QTdBXHU0RTMyXHU1OTA0XHU3NDA2XHVGRjBDXHU1MjJCXHU1RjUzXHU2MjEwXHU3NzFGXHU1QjlFXHU4RDI2XHU1M0Y3XHJcbiAgY29uc3QgcmF3VWluID0gU3RyaW5nKGFjY291bnQudWluID8/IHJhdy51aW4gPz8gJycpLnRyaW0oKVxyXG4gIHJldHVybiB7XHJcbiAgICBwaWQsXHJcbiAgICBuYW1lOiB0eXBlb2YgcmF3Lm5hbWUgPT09ICdzdHJpbmcnID8gcmF3Lm5hbWUgOiAnJyxcclxuICAgIGluamVjdGVkOiByYXcuaW5qZWN0ZWQgPT09IHRydWUsXHJcbiAgICBjb25uZWN0ZWQ6IHJhdy5jb25uZWN0ZWQgPT09IHRydWUsXHJcbiAgICBsb2dnZWRJbjogcmF3LmxvZ2dlZEluID09PSB0cnVlLFxyXG4gICAgc3RhdHVzOiB0eXBlb2YgcmF3LnN0YXR1cyA9PT0gJ3N0cmluZycgPyByYXcuc3RhdHVzIDogJycsXHJcbiAgICBlcnJvcjogdHlwZW9mIHJhdy5lcnJvciA9PT0gJ3N0cmluZycgPyByYXcuZXJyb3IgOiAnJyxcclxuICAgIHVpbjogcmF3VWluID09PSAnMCcgPyAnJyA6IHJhd1VpbixcclxuICAgIG5pY2tuYW1lOiB0eXBlb2YgYWNjb3VudC5uaWNrbmFtZSA9PT0gJ3N0cmluZycgPyBhY2NvdW50Lm5pY2tuYW1lIDogJycsXHJcbiAgfVxyXG59XHJcblxyXG4vKipcclxuICogXHU1MjFCXHU1RUZBXHU2M0E3XHU1MjM2XHU1M0YwXHU1QkEyXHU2MjM3XHU3QUVGXHUzMDAyXHJcbiAqIEBwYXJhbSBvcHRpb25zIFx1ODlDMSBTbm93THVtYVdlYlVpT3B0aW9uc1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTVCQTJcdTYyMzdcdTdBRUZcdTVCOUVcdTRGOEJcdUZGMDh0b2tlbiBcdTdGMTNcdTVCNThcdTU3MjhcdTk1RURcdTUzMDVcdTkxQ0NcdUZGMDlcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBjcmVhdGVTbm93THVtYVdlYlVpKG9wdGlvbnM6IFNub3dMdW1hV2ViVWlPcHRpb25zKTogU25vd0x1bWFXZWJVaSB7XHJcbiAgY29uc3QgeyBwb3J0LCBwYXNzd29yZCB9ID0gb3B0aW9uc1xyXG4gIGxldCB0b2tlbiA9ICcnXHJcbiAgbGV0IHRva2VuQXQgPSAwXHJcbiAgbGV0IHRva2VuUGFzc3dvcmQgPSAnJ1xyXG4gIC8qKiBcdTZCNjNcdTU3MjhcdThGREJcdTg4NENcdTc2ODRcdTc2N0JcdTVGNTVcdUZGMDhcdTVFNzZcdTUzRDFcdThDMDNcdTc1MjhcdTUxNzFcdTRFQUJcdTVCODNcdUZGMENcdTkwN0ZcdTUxNERcdTU0MENcdTY1RjZcdTYyNTNcdTU5N0RcdTUxRTBcdTZCMjEgL2FwaS9sb2dpblx1RkYwOVx1MzAwMiAqL1xyXG4gIGxldCBpbmZsaWdodDogUHJvbWlzZTxzdHJpbmc+IHwgbnVsbCA9IG51bGxcclxuICAvKiogXHU3NjdCXHU1RjU1XHU1OTMxXHU4RDI1XHU1NDBFXHU3Njg0XHU1QzAxXHU5NTAxXHVGRjFCXHU1QkM2XHU3ODAxXHU2MzYyXHU0RTg2XHU2MjE2IHJlc2V0VG9rZW4gXHU0RTRCXHU1MjREXHU0RTBEXHU1MThEXHU1QzFEXHU4QkQ1XHUzMDAyICovXHJcbiAgbGV0IGJsb2NrZWQ6IExvZ2luQmxvY2sgfCBudWxsID0gbnVsbFxyXG4gIC8qKiBcdTY3MDBcdThGRDFcdTRFMDBcdTZCMjFcdTVERjJcdTc3RTVcdTc2ODRcdTc2N0JcdTVGNTVcdTdFRDNcdThCQkFcdUZGMDhcdTk3NjJcdTY3N0ZcdTcyQjZcdTYwMDFcdTUzRUFcdThCRkJcdTVCODNcdUZGMENcdTRFMERcdTUxOERcdThGNkVcdThCRTJcdTg5RTZcdTUzRDFcdTc2N0JcdTVGNTVcdUZGMDlcdTMwMDIgKi9cclxuICBsZXQgbGFzdDogeyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nOyBjb2RlOiBzdHJpbmcgfSA9IHtcclxuICAgIG9rOiBmYWxzZSxcclxuICAgIG1lc3NhZ2U6ICdcdThGRDhcdTZDQTFcdTlBOENcdThCQzFcdTYzQTdcdTUyMzZcdTUzRjBcdTc2N0JcdTVGNTVcdUZGMUJcdTcwQjlcdTMwMENcdTYzQTVcdTUxNjVcdTMwMERcdTYyMTZcdTMwMENcdTc3MEJcdTc3MEJcdTY3MDlcdTU0RUFcdTRFOUIgUVEgXHU4RkRCXHU3QTBCXHUzMDBEXHU2NUY2XHU2MjREXHU0RjFBXHU3NjdCXHU1RjU1JyxcclxuICAgIGNvZGU6ICd1bmtub3duJyxcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NjNBN1x1NTIzNlx1NTNGMFx1NjgzOVx1NTczMFx1NTc0MFx1MzAwMlxyXG4gICAqIEByZXR1cm5zIGh0dHA6Ly8xMjcuMC4wLjE6PHBvcnQ+XHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gYmFzZSgpOiBzdHJpbmcge1xyXG4gICAgcmV0dXJuIGBodHRwOi8vMTI3LjAuMC4xOiR7cG9ydCgpfWBcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NEVDRSA0MjkgXHU1NENEXHU1RTk0XHU5MUNDXHU3Qjk3XHU1MUZBXHU4OTgxXHU3QjQ5XHU1OTFBXHU1QzExXHU3OUQyXHVGRjFBXHU0RjE4XHU1MTQ4IFJldHJ5LUFmdGVyXHVGRjBDXHU1MTc2XHU2QjIxXHU4QkZCXHU2M0QwXHU3OTNBXHU5MUNDXHU3Njg0XHUzMDBDTiBcdTc5RDJcdTMwMERcdTMwMDJcclxuICAgKiBAcGFyYW0gcmVzcG9uc2UgXHU1OTMxXHU4RDI1XHU1NENEXHU1RTk0XHUzMDAyXHJcbiAgICogQHBhcmFtIG1lc3NhZ2UgU25vd0x1bWEgXHU3RUQ5XHU3Njg0XHU2M0QwXHU3OTNBXHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU1MUI3XHU1Mzc0XHU3OUQyXHU2NTcwXHVGRjA4XHU4MUYzXHU1QzExIDFcdUZGMDlcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBsb2NrU2Vjb25kcyhyZXNwb25zZTogUmVzcG9uc2UsIG1lc3NhZ2U6IHN0cmluZyk6IG51bWJlciB7XHJcbiAgICBjb25zdCBoZWFkZXIgPSByZXNwb25zZS5oZWFkZXJzLmdldCgncmV0cnktYWZ0ZXInKVxyXG4gICAgaWYgKGhlYWRlcikge1xyXG4gICAgICBjb25zdCBzZWNvbmRzID0gTnVtYmVyKGhlYWRlcilcclxuICAgICAgaWYgKE51bWJlci5pc0Zpbml0ZShzZWNvbmRzKSAmJiBzZWNvbmRzID4gMCkgcmV0dXJuIHNlY29uZHNcclxuICAgICAgY29uc3QgYXQgPSBEYXRlLnBhcnNlKGhlYWRlcilcclxuICAgICAgaWYgKE51bWJlci5pc0Zpbml0ZShhdCkpIHJldHVybiBNYXRoLm1heCgxLCBNYXRoLmNlaWwoKGF0IC0gRGF0ZS5ub3coKSkgLyAxMDAwKSlcclxuICAgIH1cclxuICAgIGNvbnN0IGZvdW5kID0gLyhcXGQrKVxccypcdTc5RDIvLmV4ZWMobWVzc2FnZSlcclxuICAgIHJldHVybiBmb3VuZCA/IE51bWJlcihmb3VuZFsxXSkgOiA2MFxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU3NzBCXHU1RjUzXHU1MjREXHU1QkM2XHU3ODAxXHU2NzA5XHU2Q0ExXHU2NzA5XHU4RkQ4XHU1NzI4XHU3NTFGXHU2NTQ4XHU3Njg0XHU1QzAxXHU5NTAxXHVGRjA4XHU1QkM2XHU3ODAxXHU2MzYyXHU0RTg2XHU1QzMxXHU4MUVBXHU1MkE4XHU4OUUzXHU5NjY0XHVGRjA5XHUzMDAyXHJcbiAgICogQHBhcmFtIHB3IFx1NUY1M1x1NTI0RFx1NUJDNlx1NzgwMVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NzUxRlx1NjU0OFx1NEUyRFx1NzY4NFx1NUMwMVx1OTUwMVx1RkYxQlx1NkNBMVx1NjcwOVx1NTIxOSBudWxsXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gYWN0aXZlQmxvY2socHc6IHN0cmluZyk6IExvZ2luQmxvY2sgfCBudWxsIHtcclxuICAgIGlmICghYmxvY2tlZCkgcmV0dXJuIG51bGxcclxuICAgIGlmIChibG9ja2VkLnBhc3N3b3JkICE9PSBwdyB8fCBEYXRlLm5vdygpID49IGJsb2NrZWQudW50aWwpIHtcclxuICAgICAgLy8gXHU1MUI3XHU1Mzc0XHU3RUQzXHU2NzVGXHU1NDBFXHU2MDYyXHU1OTBEXHU2MjEwXHUzMDBDXHU2NzJBXHU3N0U1XHUzMDBEXHVGRjFBXHU0RTBCXHU2QjIxXHU2NENEXHU0RjVDXHU0RjFBXHU5MUNEXHU2NUIwXHU3NjdCXHU1RjU1XHVGRjBDXHU1MjJCXHU4QkE5XHU5NzYyXHU2NzdGXHU0RTAwXHU3NkY0XHU1MDVDXHU1NzI4XHU5MEEzXHU1M0U1XHU2NUU3XHU2M0QwXHU3OTNBXHU0RTBBXHJcbiAgICAgIGlmIChibG9ja2VkLmNvZGUgPT09ICdsb2NrZWQnKSB7XHJcbiAgICAgICAgbGFzdCA9IHsgb2s6IGZhbHNlLCBtZXNzYWdlOiAnXHU3NjdCXHU1RjU1XHU1MUI3XHU1Mzc0XHU1REYyXHU3RUQzXHU2NzVGXHVGRjFCXHU0RTBCXHU2QjIxXHU2NENEXHU0RjVDXHU0RjFBXHU5MUNEXHU2NUIwXHU3NjdCXHU1RjU1JywgY29kZTogJ3Vua25vd24nIH1cclxuICAgICAgfVxyXG4gICAgICBibG9ja2VkID0gbnVsbFxyXG4gICAgICByZXR1cm4gbnVsbFxyXG4gICAgfVxyXG4gICAgcmV0dXJuIGJsb2NrZWRcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NzcxRlx1NkI2M1x1NTNEMVx1NEUwMFx1NkIyMVx1NzY3Qlx1NUY1NVx1OEJGN1x1NkM0Mlx1RkYwOFx1NzUzMSBsb2dpbiBcdTc2ODQgc2luZ2xlLWZsaWdodCBcdTUzMDVcdTRGNEZcdUZGMDlcdTMwMDJcclxuICAgKiBAcGFyYW0gcHcgXHU1RjUzXHU1MjREXHU1QkM2XHU3ODAxXHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU4QkJGXHU5NUVFXHU0RUU0XHU3MjRDXHUzMDAyXHJcbiAgICovXHJcbiAgYXN5bmMgZnVuY3Rpb24gZG9Mb2dpbihwdzogc3RyaW5nKTogUHJvbWlzZTxzdHJpbmc+IHtcclxuICAgIHJlZ2lzdGVyU2VjcmV0KHB3KVxyXG4gICAgbGV0IHJlc3BvbnNlOiBSZXNwb25zZVxyXG4gICAgdHJ5IHtcclxuICAgICAgcmVzcG9uc2UgPSBhd2FpdCBmZXRjaChgJHtiYXNlKCl9L2FwaS9sb2dpbmAsIHtcclxuICAgICAgICBtZXRob2Q6ICdQT1NUJyxcclxuICAgICAgICBoZWFkZXJzOiB7ICdjb250ZW50LXR5cGUnOiAnYXBwbGljYXRpb24vanNvbicgfSxcclxuICAgICAgICBib2R5OiBKU09OLnN0cmluZ2lmeSh7IHBhc3N3b3JkOiBwdyB9KSxcclxuICAgICAgICBzaWduYWw6IEFib3J0U2lnbmFsLnRpbWVvdXQoMTUwMDApLFxyXG4gICAgICB9KVxyXG4gICAgfSBjYXRjaCAoZXJyb3IpIHtcclxuICAgICAgbGFzdCA9IHsgb2s6IGZhbHNlLCBtZXNzYWdlOiBgXHU4RkRFXHU0RTBEXHU0RTBBIFNub3dMdW1hIFx1NjNBN1x1NTIzNlx1NTNGMFx1RkYwOCR7YmFzZSgpfVx1RkYwOVx1RkYxQSR7KGVycm9yIGFzIEVycm9yKS5tZXNzYWdlfWAsIGNvZGU6ICdvZmZsaW5lJyB9XHJcbiAgICAgIHRocm93IG5ldyBTbm93THVtYVdlYlVpRXJyb3IobGFzdC5tZXNzYWdlLCB7IGNvZGU6ICdvZmZsaW5lJyB9KVxyXG4gICAgfVxyXG4gICAgY29uc3QgYm9keSA9IChhd2FpdCByZXNwb25zZS5qc29uKCkuY2F0Y2goKCkgPT4gKHt9KSkpIGFzIHtcclxuICAgICAgc3VjY2Vzcz86IGJvb2xlYW5cclxuICAgICAgdG9rZW4/OiBzdHJpbmdcclxuICAgICAgbWVzc2FnZT86IHN0cmluZ1xyXG4gICAgICBtdXN0Q2hhbmdlUGFzc3dvcmQ/OiBib29sZWFuXHJcbiAgICB9XHJcbiAgICBpZiAoYm9keS5tdXN0Q2hhbmdlUGFzc3dvcmQpIHtcclxuICAgICAgbGFzdCA9IHsgb2s6IGZhbHNlLCBtZXNzYWdlOiAnU25vd0x1bWEgXHU4OTgxXHU2QzQyXHU1MTQ4XHU1NzI4XHU1QjgzXHU4MUVBXHU1REYxXHU3Njg0XHU2M0E3XHU1MjM2XHU1M0YwXHU5MUNDXHU2NTM5XHU0RTAwXHU2QjIxXHU1QkM2XHU3ODAxJywgY29kZTogJ211c3QtY2hhbmdlJyB9XHJcbiAgICAgIGJsb2NrZWQgPSB7IHBhc3N3b3JkOiBwdywgY29kZTogJ211c3QtY2hhbmdlJywgbWVzc2FnZTogbGFzdC5tZXNzYWdlLCB1bnRpbDogSW5maW5pdHkgfVxyXG4gICAgICB0aHJvdyBuZXcgU25vd0x1bWFXZWJVaUVycm9yKGxhc3QubWVzc2FnZSwgeyBzdGF0dXM6IDQwMywgY29kZTogJ211c3QtY2hhbmdlJyB9KVxyXG4gICAgfVxyXG4gICAgaWYgKCFib2R5LnN1Y2Nlc3MgfHwgIWJvZHkudG9rZW4pIHtcclxuICAgICAgY29uc3QgbWVzc2FnZSA9IGJvZHkubWVzc2FnZSB8fCAnXHU3NjdCXHU1RjU1IFNub3dMdW1hIFx1NjNBN1x1NTIzNlx1NTNGMFx1NTkzMVx1OEQyNVx1RkYwOFx1NUJDNlx1NzgwMVx1NEUwRFx1NUJGOVx1RkYxRlx1RkYwOSdcclxuICAgICAgLy8gU25vd0x1bWEgXHU1M0VBXHU1QkY5XHU3NjdCXHU1RjU1XHU1QzFEXHU4QkQ1XHU5NjUwXHU2RDQxXHVGRjFBXHU2NDlFXHU0RTBBXHU5NjUwXHU1NDBFXHU1QzMxXHU2MzA5XHU1QjgzXHU3RUQ5XHU3Njg0XHU3OUQyXHU2NTcwXHU1MUI3XHU1Mzc0XHVGRjBDXHU2NzFGXHU5NUY0XHU3RUREXHU0RTBEXHU1MThEXHU2MjUzIC9hcGkvbG9naW5cclxuICAgICAgaWYgKHJlc3BvbnNlLnN0YXR1cyA9PT0gNDI5IHx8IC9cdTVDMURcdThCRDVcdThGQzdcdTU5MUF8dG9vIG1hbnkvaS50ZXN0KG1lc3NhZ2UpKSB7XHJcbiAgICAgICAgY29uc3Qgc2Vjb25kcyA9IGxvY2tTZWNvbmRzKHJlc3BvbnNlLCBtZXNzYWdlKVxyXG4gICAgICAgIGxhc3QgPSB7IG9rOiBmYWxzZSwgbWVzc2FnZTogYFx1NzY3Qlx1NUY1NVx1NUMxRFx1OEJENVx1OEZDN1x1NTkxQVx1RkYwQ1x1OEJGNyAke3NlY29uZHN9IFx1NzlEMlx1NTQwRVx1OTFDRFx1OEJENWAsIGNvZGU6ICdsb2NrZWQnIH1cclxuICAgICAgICBibG9ja2VkID0geyBwYXNzd29yZDogcHcsIGNvZGU6ICdsb2NrZWQnLCBtZXNzYWdlOiBsYXN0Lm1lc3NhZ2UsIHVudGlsOiBEYXRlLm5vdygpICsgc2Vjb25kcyAqIDEwMDAgfVxyXG4gICAgICAgIHRocm93IG5ldyBTbm93THVtYVdlYlVpRXJyb3IobGFzdC5tZXNzYWdlLCB7IHN0YXR1czogcmVzcG9uc2Uuc3RhdHVzLCBjb2RlOiAnbG9ja2VkJyB9KVxyXG4gICAgICB9XHJcbiAgICAgIC8vIFx1NUJDNlx1NzgwMVx1NEUwRFx1NUJGOSAvIFx1ODk4MVx1NkM0Mlx1NTE0OFx1NjUzOVx1NUJDNlx1NzgwMVx1OEZEOVx1N0M3Qlx1NTkzMVx1OEQyNVx1OTFDRFx1OEJENVx1NEU1Rlx1NkNBMVx1NzUyOFx1RkYxQVx1NTFCQlx1N0VEM1x1NTIzMFx1NUJDNlx1NzgwMVx1NTNEOFx1NjZGNFx1NjIxNiByZXNldFRva2VuXHJcbiAgICAgIGxhc3QgPSB7IG9rOiBmYWxzZSwgbWVzc2FnZSwgY29kZTogJ3VuYXV0aG9yaXplZCcgfVxyXG4gICAgICBibG9ja2VkID0geyBwYXNzd29yZDogcHcsIGNvZGU6ICd1bmF1dGhvcml6ZWQnLCBtZXNzYWdlLCB1bnRpbDogSW5maW5pdHkgfVxyXG4gICAgICB0aHJvdyBuZXcgU25vd0x1bWFXZWJVaUVycm9yKG1lc3NhZ2UsIHsgc3RhdHVzOiByZXNwb25zZS5zdGF0dXMsIGNvZGU6ICd1bmF1dGhvcml6ZWQnIH0pXHJcbiAgICB9XHJcbiAgICByZWdpc3RlclNlY3JldChib2R5LnRva2VuKVxyXG4gICAgdG9rZW4gPSBib2R5LnRva2VuXHJcbiAgICB0b2tlbkF0ID0gRGF0ZS5ub3coKVxyXG4gICAgdG9rZW5QYXNzd29yZCA9IHB3XHJcbiAgICBibG9ja2VkID0gbnVsbFxyXG4gICAgbGFzdCA9IHsgb2s6IHRydWUsIG1lc3NhZ2U6ICcnLCBjb2RlOiAnJyB9XHJcbiAgICByZXR1cm4gdG9rZW5cclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NzY3Qlx1NUY1NVx1NjM2MiB0b2tlblx1RkYwODMwIFx1NTIwNlx1OTQ5Rlx1NTE4NVx1NTkwRFx1NzUyOFx1RkYxQlx1NTQwQ1x1NEUwMFx1NjVGNlx1NTIzQlx1NTNFQVx1NTNEMVx1NEUwMFx1NkIyMVx1OEJGN1x1NkM0Mlx1RkYwOVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1OEJCRlx1OTVFRVx1NEVFNFx1NzI0Q1x1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIGxvZ2luKCk6IFByb21pc2U8c3RyaW5nPiB7XHJcbiAgICBjb25zdCBwdyA9IHBhc3N3b3JkKClcclxuICAgIGlmICh0b2tlbiAmJiB0b2tlblBhc3N3b3JkID09PSBwdyAmJiBEYXRlLm5vdygpIC0gdG9rZW5BdCA8IFRPS0VOX1RUTCkgcmV0dXJuIHRva2VuXHJcbiAgICBpZiAoIXB3KSB0aHJvdyBuZXcgU25vd0x1bWFXZWJVaUVycm9yKCdcdThGRDhcdTZDQTFcdTYyRkZcdTUyMzAgU25vd0x1bWEgXHU2M0E3XHU1MjM2XHU1M0YwXHU1QkM2XHU3ODAxJywgeyBjb2RlOiAnbm8tcGFzc3dvcmQnIH0pXHJcbiAgICBjb25zdCBibG9jayA9IGFjdGl2ZUJsb2NrKHB3KVxyXG4gICAgaWYgKGJsb2NrKSB7XHJcbiAgICAgIGNvbnN0IHdhaXQgPSBibG9jay51bnRpbCA9PT0gSW5maW5pdHkgPyAwIDogTWF0aC5tYXgoMSwgTWF0aC5jZWlsKChibG9jay51bnRpbCAtIERhdGUubm93KCkpIC8gMTAwMCkpXHJcbiAgICAgIGNvbnN0IG1lc3NhZ2UgPSBibG9jay5jb2RlID09PSAnbG9ja2VkJyAmJiB3YWl0ID8gYFx1NzY3Qlx1NUY1NVx1NUMxRFx1OEJENVx1OEZDN1x1NTkxQVx1RkYwQ1x1OEJGNyAke3dhaXR9IFx1NzlEMlx1NTQwRVx1OTFDRFx1OEJENWAgOiBibG9jay5tZXNzYWdlXHJcbiAgICAgIHRocm93IG5ldyBTbm93THVtYVdlYlVpRXJyb3IobWVzc2FnZSwgeyBjb2RlOiBibG9jay5jb2RlIH0pXHJcbiAgICB9XHJcbiAgICBpZiAoIWluZmxpZ2h0KSB7XHJcbiAgICAgIGluZmxpZ2h0ID0gZG9Mb2dpbihwdykuZmluYWxseSgoKSA9PiB7XHJcbiAgICAgICAgaW5mbGlnaHQgPSBudWxsXHJcbiAgICAgIH0pXHJcbiAgICB9XHJcbiAgICByZXR1cm4gaW5mbGlnaHRcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1OEMwM1x1NEUwMFx1NEUyQVx1NjNBN1x1NTIzNlx1NTNGMFx1NjNBNVx1NTNFM1x1MzAwMlxyXG4gICAqIEBwYXJhbSBwYXRoIFx1NzZGOFx1NUJGOVx1OERFRlx1NUY4NFx1RkYwQ1x1NEY4Qlx1NTk4MiAvYXBpL3Byb2Nlc3Nlc1x1MzAwMlxyXG4gICAqIEBwYXJhbSBpbml0IFx1OEJGN1x1NkM0Mlx1NTNDMlx1NjU3MFx1MzAwMlxyXG4gICAqIEBwYXJhbSBhdXRoIFx1NjYyRlx1NTQyNlx1NUUyNiB0b2tlblx1RkYwOFx1NzY3Qlx1NUY1NVx1MzAwMVx1NzJCNlx1NjAwMVx1NjNBNVx1NTNFM1x1NEUwRFx1OTcwMFx1ODk4MVx1RkYwOVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1ODlFM1x1Njc5MFx1NTQwRVx1NzY4NFx1NTRDRFx1NUU5NFx1NEY1M1x1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIGFwaTxUPihwYXRoOiBzdHJpbmcsIGluaXQ6IHsgbWV0aG9kPzogc3RyaW5nOyBib2R5PzogdW5rbm93biB9ID0ge30sIGF1dGggPSB0cnVlKTogUHJvbWlzZTxUPiB7XHJcbiAgICBjb25zdCBoZWFkZXJzOiBSZWNvcmQ8c3RyaW5nLCBzdHJpbmc+ID0geyAnY29udGVudC10eXBlJzogJ2FwcGxpY2F0aW9uL2pzb24nIH1cclxuICAgIGlmIChhdXRoKSBoZWFkZXJzWyd4LXNub3dsdW1hLXRva2VuJ10gPSBhd2FpdCBsb2dpbigpXHJcbiAgICBsZXQgcmVzcG9uc2U6IFJlc3BvbnNlXHJcbiAgICB0cnkge1xyXG4gICAgICByZXNwb25zZSA9IGF3YWl0IGZldGNoKGJhc2UoKSArIHBhdGgsIHtcclxuICAgICAgICBtZXRob2Q6IGluaXQubWV0aG9kID8/ICdHRVQnLFxyXG4gICAgICAgIGhlYWRlcnMsXHJcbiAgICAgICAgYm9keTogaW5pdC5ib2R5ID09PSB1bmRlZmluZWQgPyB1bmRlZmluZWQgOiBKU09OLnN0cmluZ2lmeShpbml0LmJvZHkpLFxyXG4gICAgICAgIHNpZ25hbDogQWJvcnRTaWduYWwudGltZW91dCgyMDAwMCksXHJcbiAgICAgIH0pXHJcbiAgICB9IGNhdGNoIChlcnJvcikge1xyXG4gICAgICB0aHJvdyBuZXcgU25vd0x1bWFXZWJVaUVycm9yKGBcdThGREVcdTRFMERcdTRFMEEgU25vd0x1bWEgXHU2M0E3XHU1MjM2XHU1M0YwXHVGRjA4JHtiYXNlKCl9XHVGRjA5XHVGRjFBJHsoZXJyb3IgYXMgRXJyb3IpLm1lc3NhZ2V9YCwge1xyXG4gICAgICAgIGNvZGU6ICdvZmZsaW5lJyxcclxuICAgICAgfSlcclxuICAgIH1cclxuICAgIGNvbnN0IGJvZHkgPSAoYXdhaXQgcmVzcG9uc2UuanNvbigpLmNhdGNoKCgpID0+ICh7fSkpKSBhcyBUICYgeyBtZXNzYWdlPzogc3RyaW5nIH1cclxuICAgIGlmIChyZXNwb25zZS5zdGF0dXMgPT09IDQwMSAmJiBhdXRoKSB7XHJcbiAgICAgIC8vIHRva2VuIFx1OEZDN1x1NjcxRiAvIFNub3dMdW1hIFx1OTFDRFx1NTQyRlx1RkYxQVx1NTNFQVx1NkUwNSB0b2tlblx1RkYwQ1x1NEUwQlx1NkIyMVx1NjRDRFx1NEY1Q1x1NEYxQVx1OTFDRFx1NjVCMFx1NzY3Qlx1NUY1NVx1NEUwMFx1NkIyMVxyXG4gICAgICB0b2tlbiA9ICcnXHJcbiAgICAgIGxhc3QgPSB7IG9rOiBmYWxzZSwgbWVzc2FnZTogJ1x1NjNBN1x1NTIzNlx1NTNGMFx1NzY3Qlx1NUY1NVx1NURGMlx1NTkzMVx1NjU0OFx1RkYwQ1x1NEUwQlx1NkIyMVx1NjRDRFx1NEY1Q1x1NEYxQVx1ODFFQVx1NTJBOFx1OTFDRFx1NjVCMFx1NzY3Qlx1NUY1NScsIGNvZGU6ICdzdGFsZScgfVxyXG4gICAgfVxyXG4gICAgaWYgKCFyZXNwb25zZS5vaykge1xyXG4gICAgICB0aHJvdyBuZXcgU25vd0x1bWFXZWJVaUVycm9yKGJvZHk/Lm1lc3NhZ2UgfHwgYFNub3dMdW1hIFx1NjNBN1x1NTIzNlx1NTNGMFx1OEZENFx1NTZERSBIVFRQICR7cmVzcG9uc2Uuc3RhdHVzfWAsIHtcclxuICAgICAgICBzdGF0dXM6IHJlc3BvbnNlLnN0YXR1cyxcclxuICAgICAgICBjb2RlOiByZXNwb25zZS5zdGF0dXMgPT09IDQwMSA/ICd1bmF1dGhvcml6ZWQnIDogJycsXHJcbiAgICAgIH0pXHJcbiAgICB9XHJcbiAgICByZXR1cm4gYm9keVxyXG4gIH1cclxuXHJcbiAgcmV0dXJuIHtcclxuICAgIGJhc2UsXHJcbiAgICBsb2dpbixcclxuICAgIGxvZ2luU3RhdGUoKTogeyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nOyBjb2RlOiBzdHJpbmcgfSB7XHJcbiAgICAgIC8vIFx1NTFCN1x1NTM3NFx1NEUyRFx1NzY4NFx1NzlEMlx1NjU3MFx1ODk4MVx1NzNCMFx1N0I5N1x1RkYwQ1x1OTc2Mlx1Njc3Rlx1NkJDRiAyIFx1NzlEMlx1OEY2RVx1OEJFMlx1NjI0RFx1ODBGRFx1NzcwQlx1NTIzMFx1NTAxMlx1OEJBMVx1NjVGNlx1NTcyOFx1OEQ3MFxyXG4gICAgICBjb25zdCBibG9jayA9IGFjdGl2ZUJsb2NrKHBhc3N3b3JkKCkpXHJcbiAgICAgIGlmIChibG9jayAmJiBibG9jay5jb2RlID09PSAnbG9ja2VkJykge1xyXG4gICAgICAgIGNvbnN0IHdhaXQgPSBNYXRoLm1heCgxLCBNYXRoLmNlaWwoKGJsb2NrLnVudGlsIC0gRGF0ZS5ub3coKSkgLyAxMDAwKSlcclxuICAgICAgICByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6IGBcdTc2N0JcdTVGNTVcdTVDMURcdThCRDVcdThGQzdcdTU5MUFcdUZGMENcdThCRjcgJHt3YWl0fSBcdTc5RDJcdTU0MEVcdTkxQ0RcdThCRDVgLCBjb2RlOiAnbG9ja2VkJyB9XHJcbiAgICAgIH1cclxuICAgICAgcmV0dXJuIHsgLi4ubGFzdCB9XHJcbiAgICB9LFxyXG4gICAgYXN5bmMgcnVubmluZygpOiBQcm9taXNlPGJvb2xlYW4+IHtcclxuICAgICAgdHJ5IHtcclxuICAgICAgICBjb25zdCByZXNwb25zZSA9IGF3YWl0IGZldGNoKGAke2Jhc2UoKX0vYXBpL3N0YXR1c2AsIHsgc2lnbmFsOiBBYm9ydFNpZ25hbC50aW1lb3V0KDMwMDApIH0pXHJcbiAgICAgICAgcmV0dXJuIHJlc3BvbnNlLnN0YXR1cyA+IDBcclxuICAgICAgfSBjYXRjaCB7XHJcbiAgICAgICAgcmV0dXJuIGZhbHNlXHJcbiAgICAgIH1cclxuICAgIH0sXHJcbiAgICBoYXNUb2tlbigpOiBib29sZWFuIHtcclxuICAgICAgcmV0dXJuIEJvb2xlYW4odG9rZW4gJiYgdG9rZW5QYXNzd29yZCA9PT0gcGFzc3dvcmQoKSAmJiBEYXRlLm5vdygpIC0gdG9rZW5BdCA8IFRPS0VOX1RUTClcclxuICAgIH0sXHJcbiAgICBhc3luYyBwcm9jZXNzZXMoKTogUHJvbWlzZTxTbm93THVtYVByb2Nlc3NbXT4ge1xyXG4gICAgICBjb25zdCBib2R5ID0gYXdhaXQgYXBpPHsgbGlzdD86IHVua25vd25bXSB9PignL2FwaS9wcm9jZXNzZXMnKVxyXG4gICAgICBjb25zdCBsaXN0ID0gQXJyYXkuaXNBcnJheShib2R5Lmxpc3QpID8gYm9keS5saXN0IDogW11cclxuICAgICAgcmV0dXJuIGxpc3QubWFwKHRvUHJvY2VzcykuZmlsdGVyKChpdGVtKTogaXRlbSBpcyBTbm93THVtYVByb2Nlc3MgPT4gaXRlbSAhPT0gbnVsbClcclxuICAgIH0sXHJcbiAgICAvKipcclxuICAgICAqIFx1OEJBOSBTbm93THVtYSBcdTkxQ0RcdTY1QjBcdTYzQTJcdTZENEJcdTY3RDBcdTRFMkFcdThGREJcdTdBMEJcdTc2N0JcdTVGNTVcdTc2ODRcdThEMjZcdTUzRjdcdUZGMDhcdTRGMUFcdTVGM0FcdTUyMzZcdTRGNUNcdTVFOUZcdTVCODNcdTc2ODRcdThEMjZcdTUzRjdcdTdGMTNcdTVCNThcdUZGMDlcdTMwMDJcclxuICAgICAqIEBwYXJhbSBwaWQgXHU4RkRCXHU3QTBCXHU1M0Y3XHUzMDAyXHJcbiAgICAgKiBAcmV0dXJucyBcdTY3MDBcdTY1QjBcdThGREJcdTdBMEJcdTRGRTFcdTYwNkZcdUZGMUJcdTYzQTdcdTUyMzZcdTUzRjBcdTZDQTFcdTdFRDlcdTU2REVcdTY3NjVcdTY1RjZcdTY2MkYgbnVsbFx1MzAwMlxyXG4gICAgICovXHJcbiAgICBhc3luYyByZWZyZXNoUHJvY2VzcyhwaWQ6IG51bWJlcik6IFByb21pc2U8U25vd0x1bWFQcm9jZXNzIHwgbnVsbD4ge1xyXG4gICAgICBjb25zdCBib2R5ID0gYXdhaXQgYXBpPHsgc3VjY2Vzcz86IGJvb2xlYW47IHByb2Nlc3M/OiB1bmtub3duIH0+KCcvYXBpL3Byb2Nlc3Nlcy8nICsgcGlkICsgJy9yZWZyZXNoJywge1xyXG4gICAgICAgIG1ldGhvZDogJ1BPU1QnLFxyXG4gICAgICB9KVxyXG4gICAgICByZXR1cm4gYm9keS5zdWNjZXNzID09PSB0cnVlID8gdG9Qcm9jZXNzKGJvZHkucHJvY2VzcykgOiBudWxsXHJcbiAgICB9LFxyXG4gICAgYXN5bmMgbG9hZChwaWQ6IG51bWJlcik6IFByb21pc2U8eyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nIH0+IHtcclxuICAgICAgY29uc3QgYm9keSA9IGF3YWl0IGFwaTx7IHN1Y2Nlc3M/OiBib29sZWFuOyBtZXNzYWdlPzogc3RyaW5nIH0+KGAvYXBpL3Byb2Nlc3Nlcy8ke3BpZH0vbG9hZGAsIHsgbWV0aG9kOiAnUE9TVCcgfSlcclxuICAgICAgcmV0dXJuIHsgb2s6IGJvZHkuc3VjY2VzcyA9PT0gdHJ1ZSwgbWVzc2FnZTogYm9keS5tZXNzYWdlIHx8IChib2R5LnN1Y2Nlc3MgPyAnJyA6ICdcdTZDRThcdTUxNjVcdTU5MzFcdThEMjUnKSB9XHJcbiAgICB9LFxyXG4gICAgYXN5bmMgdW5sb2FkKHBpZDogbnVtYmVyKTogUHJvbWlzZTx7IG9rOiBib29sZWFuOyBtZXNzYWdlOiBzdHJpbmcgfT4ge1xyXG4gICAgICBjb25zdCBib2R5ID0gYXdhaXQgYXBpPHsgc3VjY2Vzcz86IGJvb2xlYW47IG1lc3NhZ2U/OiBzdHJpbmcgfT4oYC9hcGkvcHJvY2Vzc2VzLyR7cGlkfS91bmxvYWRgLCB7XHJcbiAgICAgICAgbWV0aG9kOiAnUE9TVCcsXHJcbiAgICAgIH0pXHJcbiAgICAgIHJldHVybiB7IG9rOiBib2R5LnN1Y2Nlc3MgPT09IHRydWUsIG1lc3NhZ2U6IGJvZHkubWVzc2FnZSB8fCAoYm9keS5zdWNjZXNzID8gJycgOiAnXHU2NEE0XHU5NTAwXHU1OTMxXHU4RDI1JykgfVxyXG4gICAgfSxcclxuICAgIHJlc2V0VG9rZW4oKTogdm9pZCB7XHJcbiAgICAgIHRva2VuID0gJydcclxuICAgICAgdG9rZW5BdCA9IDBcclxuICAgICAgdG9rZW5QYXNzd29yZCA9ICcnXHJcbiAgICAgIGJsb2NrZWQgPSBudWxsXHJcbiAgICAgIGxhc3QgPSB7XHJcbiAgICAgICAgb2s6IGZhbHNlLFxyXG4gICAgICAgIG1lc3NhZ2U6ICdcdThGRDhcdTZDQTFcdTlBOENcdThCQzFcdTYzQTdcdTUyMzZcdTUzRjBcdTc2N0JcdTVGNTVcdUZGMUJcdTcwQjlcdTMwMENcdTYzQTVcdTUxNjVcdTMwMERcdTYyMTZcdTMwMENcdTc3MEJcdTc3MEJcdTY3MDlcdTU0RUFcdTRFOUIgUVEgXHU4RkRCXHU3QTBCXHUzMDBEXHU2NUY2XHU2MjREXHU0RjFBXHU3NjdCXHU1RjU1JyxcclxuICAgICAgICBjb2RlOiAndW5rbm93bicsXHJcbiAgICAgIH1cclxuICAgIH0sXHJcbiAgfVxyXG59XHJcbiIsICIvLyBMdW1hIFx1MDBCNyBcdTk3NjJcdTY3N0YgSFRUUCBcdTVDNDJcdUZGMUFcdTYyOEEgL2x1bWEvYXBpLyogXHU3Njg0XHU4REVGXHU3NTMxXHU2MzAyXHU1MjMwXHU1QkJGXHU0RTNCIHdlYlNlcnZlciBcdTRFMEFcdTMwMDJcclxuLy9cclxuLy8gXHU1MjA2XHU1QzQyXHVGRjFBXHU4RkQ5XHU5MUNDXHU1M0VBXHU1MDVBXHUzMDBDSFRUUCBcdThCRURcdTRFNDlcdTMwMERcdTIwMTRcdTIwMTRcdThCRkJcdThCRjdcdTZDNDJcdTRGNTNcdTMwMDFcdTYyRkMgSlNPTiBcdTU0Q0RcdTVFOTRcdTMwMDFcdTUzMDVcdTVGMDJcdTVFMzhcdTMwMDFcdTg5RTNcdTY3OTBcdTY3RTVcdThCRTJcdTUzQzJcdTY1NzBcdUZGMUJcclxuLy8gXHU0RTFBXHU1MkExXHU1MjI0XHU2NUFEXHU4RjZDXHU1M0QxXHU3RUQ5IGhvc3QvY29udHJvbC50c1x1RkYwOFNub3dMdW1hIFx1NjNBN1x1NTIzNlx1OTc2Mlx1RkYwOVx1NEUwRSBxcS1tc2ctc3RvcmVcdUZGMDhcdTYxMUZcdTc3RTVcdTVDNDJcdUZGMDlcdTMwMDJcclxuLy8gXHU2MjQwXHU0RUU1XHU1MkEwXHU0RTAwXHU2NzYxXHU2NUIwXHU2M0E1XHU1M0UzXHU2NUY2XHVGRjBDXHU1M0VBXHU5NzAwXHU4OTgxXHU1NzI4IGNvbnRyb2wgLyBydW50aW1lIFx1NTJBMFx1NEUwMFx1NEUyQVx1NjVCOVx1NkNENVx1MzAwMlxyXG5cclxuaW1wb3J0IHR5cGUgeyBEaXNwb3NhYmxlLCBIdHRwUmVxdWVzdCwgSHR0cFJlc3BvbnNlLCBXZWJTZXJ2ZXJTZXJ2aWNlIH0gZnJvbSAnLi4vdHlwZXMvaG9zdC1jb250ZXh0LmpzJ1xyXG5pbXBvcnQgeyByZWRhY3QgfSBmcm9tICcuLi9jb3JlL3JlZGFjdC5qcydcclxuaW1wb3J0IHR5cGUgeyBGZWVkUnVudGltZSB9IGZyb20gJy4uL3FxLW1zZy1zdG9yZS9pbmRleC5qcydcclxuaW1wb3J0IHR5cGUgeyBMdW1hQ29udHJvbCB9IGZyb20gJy4vY29udHJvbC5qcydcclxuXHJcbi8qKiBcdTRFMDBcdTY3NjFcdThERUZcdTc1MzFcdTc2ODRcdTU5MDRcdTc0MDZcdTUxRkRcdTY1NzBcdUZGMUFcdThGRDRcdTU2REVcdTc2ODRcdTVCRjlcdThDNjFcdTRGMUFcdTg4QUJcdTVFOEZcdTUyMTdcdTUzMTZcdTYyMTAgSlNPTlx1MzAwMiAqL1xyXG50eXBlIEhhbmRsZXIgPSAocmVxOiBIdHRwUmVxdWVzdCwgcmVzOiBIdHRwUmVzcG9uc2UpID0+IHVua25vd24gfCBQcm9taXNlPHVua25vd24+XHJcblxyXG4vKiogXHU2Q0U4XHU1MThDXHU4REVGXHU3NTMxXHU5NzAwXHU4OTgxXHU3Njg0XHU0RjlEXHU4RDU2XHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgUmVnaXN0ZXJSb3V0ZXNPcHRpb25zIHtcclxuICAvKiogXHU1QkJGXHU0RTNCXHU2M0QwXHU0RjlCXHU3Njg0XHU5NzYyXHU2NzdGIEhUVFAgXHU2NzBEXHU1MkExXHUzMDAyICovXHJcbiAgd2ViU2VydmVyOiBXZWJTZXJ2ZXJTZXJ2aWNlXHJcbiAgLyoqIFx1NUJCRlx1NEUzQlx1NzUxRlx1NTQ3RFx1NTQ2OFx1NjcxRlx1NkNFOFx1NTE4Q1x1NTY2OFx1RkYwOGN0eC5lZmZlY3RcdUZGMDlcdUZGMENcdTc1MjhcdTY3NjVcdTU3MjhcdTYzRDJcdTRFRjZcdTUzNzhcdThGN0RcdTY1RjZcdTY0NThcdTYzODlcdThERUZcdTc1MzFcdTMwMDIgKi9cclxuICBlZmZlY3QoaW5zdGFsbDogKCkgPT4gRGlzcG9zYWJsZSB8IHZvaWQsIGxhYmVsPzogc3RyaW5nKTogdm9pZFxyXG4gIC8qKiBcdTYzQTVcdTUzRTNcdTUyNERcdTdGMDBcdUZGMENcdTRGOEJcdTU5ODIgL2x1bWEvYXBpXHUzMDAyICovXHJcbiAgcHJlZml4OiBzdHJpbmdcclxuICAvKiogXHU4RkRFXHU2M0E1XHU2M0E3XHU1MjM2XHU5NzYyXHUzMDAyICovXHJcbiAgY29udHJvbDogTHVtYUNvbnRyb2xcclxuICAvKiogXHU2MTFGXHU3N0U1XHU1QzQyXHU4RkQwXHU4ODRDXHU2NUY2XHVGRjA4XHU2NzQzXHU5NjUwIC8gXHU1QjU4XHU1MEE4IC8gXHU1NkRFXHU4ODY1IC8gXHU2RTA1XHU5NjY0XHVGRjA5XHUzMDAyICovXHJcbiAgcnVudGltZTogRmVlZFJ1bnRpbWVcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NkNFOFx1NTE4Q1x1NTE2OFx1OTBFOFx1OTc2Mlx1Njc3Rlx1NjNBNVx1NTNFM1x1MzAwMlxyXG4gKiBAcGFyYW0gb3B0aW9ucyBcdTg5QzEgUmVnaXN0ZXJSb3V0ZXNPcHRpb25zXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NjVFMFx1RkYwOFx1OERFRlx1NzUzMVx1OTY4Rlx1NjNEMlx1NEVGNlx1NzUxRlx1NTQ3RFx1NTQ2OFx1NjcxRlx1ODFFQVx1NTJBOFx1NkNFOFx1OTUwMFx1RkYwOVx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIHJlZ2lzdGVyUm91dGVzKG9wdGlvbnM6IFJlZ2lzdGVyUm91dGVzT3B0aW9ucyk6IHZvaWQge1xyXG4gIGNvbnN0IHsgd2ViU2VydmVyLCBlZmZlY3QsIHByZWZpeCwgY29udHJvbCwgcnVudGltZSB9ID0gb3B0aW9uc1xyXG5cclxuICAvKipcclxuICAgKiBcdThGRDRcdTU2REUgSlNPTiBcdTU0Q0RcdTVFOTRcdTMwMDJcclxuICAgKiBAcGFyYW0gcmVzIFx1NTRDRFx1NUU5NFx1NUJGOVx1OEM2MVx1MzAwMlxyXG4gICAqIEBwYXJhbSBjb2RlIEhUVFAgXHU3MkI2XHU2MDAxXHU3ODAxXHUzMDAyXHJcbiAgICogQHBhcmFtIGJvZHkgXHU1NENEXHU1RTk0XHU0RjUzXHVGRjA4XHU4MUVBXHU1MkE4IEpTT04gXHU1RThGXHU1MjE3XHU1MzE2XHVGRjA5XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gc2VuZChyZXM6IEh0dHBSZXNwb25zZSwgY29kZTogbnVtYmVyLCBib2R5OiB1bmtub3duKTogdm9pZCB7XHJcbiAgICB0cnkge1xyXG4gICAgICByZXMuc3RhdHVzQ29kZSA9IGNvZGVcclxuICAgICAgcmVzLnNldEhlYWRlcj8uKCdjb250ZW50LXR5cGUnLCAnYXBwbGljYXRpb24vanNvbjsgY2hhcnNldD11dGYtOCcpXHJcbiAgICAgIHJlcy5zZXRIZWFkZXI/LignY2FjaGUtY29udHJvbCcsICduby1zdG9yZScpXHJcbiAgICAgIHJlcy5lbmQ/LihKU09OLnN0cmluZ2lmeShib2R5KSlcclxuICAgIH0gY2F0Y2gge1xyXG4gICAgICAvLyBcdThGREVcdTYzQTVcdTVERjJcdTdFQ0ZcdTY1QURcdTRFODZcdUZGMENcdTUxOTlcdTRFMERcdThGREJcdTUzQkJcdTVDMzFcdTdCOTdcdTRFODZcclxuICAgIH1cclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1OEJGQlx1NUI4Q1x1NjU3NFx1NEUyQVx1OEJGN1x1NkM0Mlx1NEY1M1x1NUU3Nlx1ODlFM1x1Njc5MFx1NjIxMCBKU09OXHVGRjFCXHU4OUUzXHU2NzkwXHU1OTMxXHU4RDI1XHU3RUQ5XHU3QTdBXHU1QkY5XHU4QzYxXHUzMDAyXHJcbiAgICogQHBhcmFtIHJlcSBcdThCRjdcdTZDNDJcdTVCRjlcdThDNjFcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTg5RTNcdTY3OTBcdTdFRDNcdTY3OUNcdTMwMDJcclxuICAgKi9cclxuICBhc3luYyBmdW5jdGlvbiByZWFkQm9keShyZXE6IEh0dHBSZXF1ZXN0KTogUHJvbWlzZTx1bmtub3duPiB7XHJcbiAgICBsZXQgdGV4dCA9ICcnXHJcbiAgICB0cnkge1xyXG4gICAgICBmb3IgYXdhaXQgKGNvbnN0IGNodW5rIG9mIHJlcSkgdGV4dCArPSB0eXBlb2YgY2h1bmsgPT09ICdzdHJpbmcnID8gY2h1bmsgOiBCdWZmZXIuZnJvbShjaHVuaykudG9TdHJpbmcoJ3V0ZjgnKVxyXG4gICAgfSBjYXRjaCB7XHJcbiAgICAgIHJldHVybiB7fVxyXG4gICAgfVxyXG4gICAgdHJ5IHtcclxuICAgICAgcmV0dXJuIEpTT04ucGFyc2UodGV4dCB8fCAne30nKSBhcyB1bmtub3duXHJcbiAgICB9IGNhdGNoIHtcclxuICAgICAgcmV0dXJuIHt9XHJcbiAgICB9XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTRFQ0VcdThCRjdcdTZDNDJcdTRGNTNcdTkxQ0NcdTUzRDZcdThGREJcdTdBMEJcdTUzRjdcdUZGMUJcdTZDQTFcdTdFRDlcdTYyMTZcdTRFMERcdTY2MkZcdTZCNjNcdTY1NzRcdTY1NzBcdTVDMzFcdThGRDRcdTU2REUgdW5kZWZpbmVkXHUzMDAyXHJcbiAgICogQHBhcmFtIGJvZHkgXHU4OUUzXHU2NzkwXHU1NDBFXHU3Njg0XHU4QkY3XHU2QzQyXHU0RjUzXHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU1NDA4XHU2Q0Q1XHU3Njg0IHBpZCBcdTYyMTYgdW5kZWZpbmVkXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gcGlkT2YoYm9keTogdW5rbm93bik6IG51bWJlciB8IHVuZGVmaW5lZCB7XHJcbiAgICBjb25zdCBzcmMgPSBib2R5ICYmIHR5cGVvZiBib2R5ID09PSAnb2JqZWN0JyA/IChib2R5IGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+KSA6IHt9XHJcbiAgICBjb25zdCB2YWx1ZSA9IHR5cGVvZiBzcmMucGlkID09PSAnbnVtYmVyJyA/IHNyYy5waWQgOiBOdW1iZXIoc3JjLnBpZClcclxuICAgIHJldHVybiBOdW1iZXIuaXNJbnRlZ2VyKHZhbHVlKSAmJiB2YWx1ZSA+IDAgPyB2YWx1ZSA6IHVuZGVmaW5lZFxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU2MjY3XHU4ODRDXHU1OTA0XHU3NDA2XHU1MUZEXHU2NTcwXHU1RTc2XHU2MjhBXHU3RUQzXHU2NzlDXHU1MTk5XHU2MjEwIEpTT05cdUZGMUJcdTVGMDJcdTVFMzhcdTRFNUZcdTUzMDVcdTYyMTAgMjAwICsgb2s6ZmFsc2VcdUZGMDhcdTk3NjJcdTY3N0ZcdTdFREZcdTRFMDBcdTU5MDRcdTc0MDZcdUZGMDlcdTMwMDJcclxuICAgKiBAcGFyYW0gcmVzIFx1NTRDRFx1NUU5NFx1NUJGOVx1OEM2MVx1MzAwMlxyXG4gICAqIEBwYXJhbSBoYW5kbGVyIFx1NTkwNFx1NzQwNlx1NTFGRFx1NjU3MFx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIGFuc3dlcihyZXM6IEh0dHBSZXNwb25zZSwgaGFuZGxlcjogKCkgPT4gdW5rbm93biB8IFByb21pc2U8dW5rbm93bj4pOiBQcm9taXNlPHZvaWQ+IHtcclxuICAgIHRyeSB7XHJcbiAgICAgIGNvbnN0IHJlc3VsdCA9IGF3YWl0IGhhbmRsZXIoKVxyXG4gICAgICBpZiAocmVzdWx0ICE9PSB1bmRlZmluZWQpIHNlbmQocmVzLCAyMDAsIHJlc3VsdClcclxuICAgIH0gY2F0Y2ggKGVycm9yKSB7XHJcbiAgICAgIHNlbmQocmVzLCAyMDAsIHsgb2s6IGZhbHNlLCBtZXNzYWdlOiByZWRhY3QoKGVycm9yIGFzIEVycm9yKT8ubWVzc2FnZSA/PyBTdHJpbmcoZXJyb3IpKSB9KVxyXG4gICAgfVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU2Q0U4XHU1MThDXHU0RTAwXHU2NzYxXHU3Q0JFXHU3ODZFXHU4REVGXHU1Rjg0XHU3Njg0XHU5NzYyXHU2NzdGXHU2M0E1XHU1M0UzXHVGRjBDXHU2M0QyXHU0RUY2XHU1Mzc4XHU4RjdEXHU2NUY2XHU4MUVBXHU1MkE4XHU2NDU4XHU2Mzg5XHUzMDAyXHJcbiAgICogQHBhcmFtIHBhdGggXHU3NkY4XHU1QkY5IHByZWZpeCBcdTc2ODRcdThERUZcdTVGODRcdTMwMDJcclxuICAgKiBAcGFyYW0gaGFuZGxlciBcdTU5MDRcdTc0MDZcdTUxRkRcdTY1NzBcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiByb3V0ZShwYXRoOiBzdHJpbmcsIGhhbmRsZXI6IEhhbmRsZXIpOiB2b2lkIHtcclxuICAgIGVmZmVjdChcclxuICAgICAgKCkgPT5cclxuICAgICAgICB3ZWJTZXJ2ZXIucmVnaXN0ZXIoe1xyXG4gICAgICAgICAga2luZDogJ2V4YWN0JyxcclxuICAgICAgICAgIHBhdGg6IHByZWZpeCArIHBhdGgsXHJcbiAgICAgICAgICBoYW5kbGVyOiAocmVxLCByZXMpID0+IHtcclxuICAgICAgICAgICAgdm9pZCBhbnN3ZXIocmVzLCAoKSA9PiBoYW5kbGVyKHJlcSwgcmVzKSlcclxuICAgICAgICAgIH0sXHJcbiAgICAgICAgfSksXHJcbiAgICAgIGBsdW1hOiBcdThERUZcdTc1MzEgJHtwYXRofWAsXHJcbiAgICApXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTRFQ0VcdTY3RTVcdThCRTJcdTRFMzJcdTkxQ0NcdTUzRDZcdTY1RTVcdTVGRDdcdTY3NjFcdTY1NzBcdUZGMDgxXHUyMDEzNTAwXHVGRjBDXHU5RUQ4XHU4QkE0IDIwMFx1RkYwOVx1MzAwMlxyXG4gICAqIEBwYXJhbSByZXEgXHU4QkY3XHU2QzQyXHU1QkY5XHU4QzYxXHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU1NDA4XHU2Q0Q1XHU2NzYxXHU2NTcwXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gbG9nTGltaXQocmVxOiBIdHRwUmVxdWVzdCk6IG51bWJlciB7XHJcbiAgICB0cnkge1xyXG4gICAgICBjb25zdCBxdWVyeSA9IG5ldyBVUkwocmVxLnVybCA/PyAnLycsICdodHRwOi8veCcpLnNlYXJjaFBhcmFtcy5nZXQoJ2xpbWl0JylcclxuICAgICAgaWYgKHF1ZXJ5KSByZXR1cm4gTWF0aC5tYXgoMSwgTWF0aC5taW4oNTAwLCBOdW1iZXIocXVlcnkpIHx8IDIwMCkpXHJcbiAgICB9IGNhdGNoIHtcclxuICAgICAgLy8gVVJMIFx1NEUwRFx1NTQwOFx1NkNENVx1NUMzMVx1NzUyOFx1OUVEOFx1OEJBNFx1Njc2MVx1NjU3MFxyXG4gICAgfVxyXG4gICAgcmV0dXJuIDIwMFxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU0RUNFXHU2N0U1XHU4QkUyXHU0RTMyXHU5MUNDXHU1M0Q2XHU2RDg4XHU2MDZGXHU2NzYxXHU2NTcwXHVGRjA4MVx1MjAxMzEwMDBcdUZGMENcdTlFRDhcdThCQTQgMjAwXHVGRjA5XHUzMDAyXHJcbiAgICogQHBhcmFtIHJlcSBcdThCRjdcdTZDNDJcdTVCRjlcdThDNjFcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTU0MDhcdTZDRDVcdTY3NjFcdTY1NzBcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBtZXNzYWdlTGltaXQocmVxOiBIdHRwUmVxdWVzdCk6IG51bWJlciB7XHJcbiAgICBjb25zdCBxdWVyeSA9IHF1ZXJ5VmFsdWUocmVxLCAnbGltaXQnKVxyXG4gICAgaWYgKHF1ZXJ5KSByZXR1cm4gTWF0aC5tYXgoMSwgTWF0aC5taW4oMTAwMCwgTnVtYmVyKHF1ZXJ5KSB8fCAyMDApKVxyXG4gICAgcmV0dXJuIDIwMFxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU2Q0U4XHU1MThDXHU0RTAwXHU2NzYxXHU1RTI2XHU0RjFBXHU4QkREIGlkIFx1NzY4NFx1OTc2Mlx1Njc3Rlx1NjNBNVx1NTNFM1x1RkYwOFx1OERFRlx1NUY4NFx1NUY2Mlx1NTk4MiAvYWNjZXNzLzpjaGF0SWRcdUZGMDlcdUZGMENcdTYzRDJcdTRFRjZcdTUzNzhcdThGN0RcdTY1RjZcdTgxRUFcdTUyQThcdTY0NThcdTYzODlcdTMwMDJcclxuICAgKiB3ZWJTZXJ2ZXIgXHU1M0VBXHU4QkE0IGV4YWN0IC8gcHJlZml4IFx1NEUyNFx1NzlDRFx1NTMzOVx1OTE0RFx1RkYwQ1x1NEUxNFx1NTI0RFx1N0YwMFx1OERFRlx1NUY4NFx1NEUwRFx1ODBGRFx1NUUyNlx1N0VEM1x1NUMzRVx1NjU5Q1x1Njc2MFx1RkYwQ1xyXG4gICAqIFx1NjI0MFx1NEVFNVx1OEZEOVx1OTFDQ1x1NjMwOVx1NjVFMFx1NjU5Q1x1Njc2MFx1NTI0RFx1N0YwMFx1NkNFOFx1NTE4Q1x1RkYwQ1x1NTE4RFx1ODFFQVx1NURGMVx1NEVDRSBVUkwgXHU1QzNFXHU2QkI1XHU1M0Q2XHU0RjFBXHU4QkREIGlkXHUzMDAyXHJcbiAgICogQHBhcmFtIGJhc2UgXHU3NkY4XHU1QkY5IHByZWZpeCBcdTc2ODRcdTUyNERcdTdGMDBcdUZGMDhcdTRFMERcdTVFMjZcdTdFRDNcdTVDM0VcdTY1OUNcdTY3NjBcdUZGMDlcdUZGMENcdTRGOEJcdTU5ODIgL2FjY2Vzc1x1MzAwMlxyXG4gICAqIEBwYXJhbSBoYW5kbGVyIFx1NTkwNFx1NzQwNlx1NTFGRFx1NjU3MFx1RkYwQ1x1N0IyQ1x1NEUwMFx1NEUyQVx1NTNDMlx1NjU3MFx1NjYyRlx1ODlFM1x1NzgwMVx1NTQwRVx1NzY4NFx1NEYxQVx1OEJERCBpZFx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIHJvdXRlUHJlZml4KGJhc2U6IHN0cmluZywgaGFuZGxlcjogKGNoYXRJZDogc3RyaW5nLCByZXE6IEh0dHBSZXF1ZXN0KSA9PiB1bmtub3duIHwgUHJvbWlzZTx1bmtub3duPik6IHZvaWQge1xyXG4gICAgY29uc3QgZnVsbCA9IHByZWZpeCArIGJhc2VcclxuICAgIGVmZmVjdChcclxuICAgICAgKCkgPT5cclxuICAgICAgICB3ZWJTZXJ2ZXIucmVnaXN0ZXIoe1xyXG4gICAgICAgICAga2luZDogJ3ByZWZpeCcsXHJcbiAgICAgICAgICBwYXRoOiBmdWxsLFxyXG4gICAgICAgICAgaGFuZGxlcjogKHJlcSwgcmVzKSA9PiB7XHJcbiAgICAgICAgICAgIHZvaWQgYW5zd2VyKHJlcywgKCkgPT4ge1xyXG4gICAgICAgICAgICAgIGNvbnN0IGNoYXRJZCA9IGNoYXRJZEZyb20ocmVxLCBgJHtmdWxsfS9gKVxyXG4gICAgICAgICAgICAgIGlmIChjaGF0SWQgPT09IG51bGwpIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogJ1x1N0YzQVx1NUMxMVx1NEYxQVx1OEJERCBpZCcgfVxyXG4gICAgICAgICAgICAgIHJldHVybiBoYW5kbGVyKGNoYXRJZCwgcmVxKVxyXG4gICAgICAgICAgICB9KVxyXG4gICAgICAgICAgfSxcclxuICAgICAgICB9KSxcclxuICAgICAgYGx1bWE6IFx1OERFRlx1NzUzMSAke2Jhc2V9LzpjaGF0SWRgLFxyXG4gICAgKVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU0RUNFIFVSTCBcdTkxQ0NcdTUzRDZcdTUxRkFcdTUyNERcdTdGMDBcdTU0MEVcdTk3NjJcdTc2ODRcdTRGMUFcdThCREQgaWQgXHU1RTc2XHU4OUUzXHU3ODAxXHUzMDAyXHJcbiAgICogQHBhcmFtIHJlcSBcdThCRjdcdTZDNDJcdTVCRjlcdThDNjFcdTMwMDJcclxuICAgKiBAcGFyYW0gYmFzZSBcdTVCOENcdTY1NzRcdTUyNERcdTdGMDBcdUZGMDhcdTU0MkJcdTdFRDNcdTVDM0VcdTY1OUNcdTY3NjBcdUZGMDlcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTRGMUFcdThCREQgaWRcdUZGMUJcdThERUZcdTVGODRcdTRFMERcdTUzMzlcdTkxNERcdTYyMTZcdTVDM0VcdTZCQjVcdTRFM0FcdTdBN0FcdTY1RjZcdThGRDRcdTU2REUgbnVsbFx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIGNoYXRJZEZyb20ocmVxOiBIdHRwUmVxdWVzdCwgYmFzZTogc3RyaW5nKTogc3RyaW5nIHwgbnVsbCB7XHJcbiAgICBjb25zdCBwYXRoID0gKHJlcS51cmwgPz8gJy8nKS5zcGxpdCgnPycpWzBdID8/ICcnXHJcbiAgICBpZiAoIXBhdGguc3RhcnRzV2l0aChiYXNlKSkgcmV0dXJuIG51bGxcclxuICAgIGNvbnN0IHJlc3QgPSBwYXRoLnNsaWNlKGJhc2UubGVuZ3RoKVxyXG4gICAgaWYgKHJlc3QgPT09ICcnKSByZXR1cm4gbnVsbFxyXG4gICAgdHJ5IHtcclxuICAgICAgcmV0dXJuIGRlY29kZVVSSUNvbXBvbmVudChyZXN0KVxyXG4gICAgfSBjYXRjaCB7XHJcbiAgICAgIHJldHVybiByZXN0XHJcbiAgICB9XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTRFQ0VcdThCRjdcdTZDNDJcdTRGNTNcdTkxQ0NcdTUzRDZcdThCRkJcdTUxOTlcdTVGMDBcdTUxNzNcdUZGMUJcdTk3NUVcdTVFMDNcdTVDMTRcdTUwM0NcdTRFMDBcdTVGOEJcdTVGRkRcdTc1NjVcdTMwMDJcclxuICAgKiBAcGFyYW0gYm9keSBcdTg5RTNcdTY3OTBcdTU0MEVcdTc2ODRcdThCRjdcdTZDNDJcdTRGNTNcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTUzRUFcdTU0MkJcdTU0MDhcdTZDRDVcdTVCNTdcdTZCQjVcdTc2ODRcdTg4NjVcdTRFMDFcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBhY2Nlc3NQYXRjaChib2R5OiB1bmtub3duKTogeyByZWFkPzogYm9vbGVhbjsgd3JpdGU/OiBib29sZWFuIH0ge1xyXG4gICAgY29uc3Qgc3JjID0gYm9keSAmJiB0eXBlb2YgYm9keSA9PT0gJ29iamVjdCcgPyAoYm9keSBhcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPikgOiB7fVxyXG4gICAgY29uc3QgcGF0Y2g6IHsgcmVhZD86IGJvb2xlYW47IHdyaXRlPzogYm9vbGVhbiB9ID0ge31cclxuICAgIGlmICh0eXBlb2Ygc3JjLnJlYWQgPT09ICdib29sZWFuJykgcGF0Y2gucmVhZCA9IHNyYy5yZWFkXHJcbiAgICBpZiAodHlwZW9mIHNyYy53cml0ZSA9PT0gJ2Jvb2xlYW4nKSBwYXRjaC53cml0ZSA9IHNyYy53cml0ZVxyXG4gICAgcmV0dXJuIHBhdGNoXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTRFQ0VcdTY3RTVcdThCRTJcdTRFMzJcdTkxQ0NcdTUzRDZcdTRFMDBcdTRFMkFcdTUzQzJcdTY1NzBcdUZGMDhcdTUzRDZcdTRFMERcdTUyMzBcdThGRDRcdTU2REVcdTdBN0FcdTRFMzJcdUZGMDlcdTMwMDJcclxuICAgKiBAcGFyYW0gcmVxIFx1OEJGN1x1NkM0Mlx1NUJGOVx1OEM2MVx1MzAwMlxyXG4gICAqIEBwYXJhbSBuYW1lIFx1NTNDMlx1NjU3MFx1NTQwRFx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NTNDMlx1NjU3MFx1NTAzQ1x1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIHF1ZXJ5VmFsdWUocmVxOiBIdHRwUmVxdWVzdCwgbmFtZTogc3RyaW5nKTogc3RyaW5nIHtcclxuICAgIHRyeSB7XHJcbiAgICAgIHJldHVybiBuZXcgVVJMKHJlcS51cmwgPz8gJy8nLCAnaHR0cDovL3gnKS5zZWFyY2hQYXJhbXMuZ2V0KG5hbWUpID8/ICcnXHJcbiAgICB9IGNhdGNoIHtcclxuICAgICAgcmV0dXJuICcnXHJcbiAgICB9XHJcbiAgfVxyXG5cclxuICByb3V0ZSgnL3N0YXR1cycsICgpID0+IGNvbnRyb2wuc3RhdHVzKCkpXHJcblxyXG4gIHJvdXRlKCcvY29uZmlnJywgYXN5bmMgKHJlcSkgPT4ge1xyXG4gICAgLy8gR0VUIFx1OEJGQlx1OTE0RFx1N0Y2RVx1RkYwQ1BPU1QgXHU1QjU4XHU5MTREXHU3RjZFXHVGRjA4XHU1NDJCIHRva2VuXHVGRjBDXHU2NzJDXHU2NzNBXHU5NzYyXHU2NzdGXHU4MUVBXHU1REYxXHU3NTI4XHVGRjA5XHJcbiAgICBpZiAocmVxLm1ldGhvZCAhPT0gJ1BPU1QnKSByZXR1cm4gY29udHJvbC5jb25maWcoKVxyXG4gICAgcmV0dXJuIGNvbnRyb2wuc2F2ZShhd2FpdCByZWFkQm9keShyZXEpKVxyXG4gIH0pXHJcblxyXG4gIHJvdXRlKCcvbG9ncycsIChyZXEpID0+IGNvbnRyb2wubG9ncyhsb2dMaW1pdChyZXEpKSlcclxuXHJcbiAgLy8gXHU4QzAzXHU4QkQ1XHU3NTI4XHVGRjFBXHU2RTA1XHU3QTdBXHU5MTREXHU3RjZFXHUzMDAxXHU2NUU1XHU1RkQ3XHU1NDhDXHU0RjFBXHU4QkREXHU3RjEzXHU1QjU4XHUzMDAyXHU1M0VBXHU2M0E1XHU1M0Q3IFBPU1RcdUZGMENcdTkwN0ZcdTUxNERcdThCRUZcdTg5RTZcclxuICByb3V0ZSgnL3Jlc2V0JywgKHJlcSkgPT4gKHJlcS5tZXRob2QgPT09ICdQT1NUJyA/IGNvbnRyb2wucmVzZXQoKSA6IHsgb2s6IGZhbHNlLCBtZXNzYWdlOiAnXHU4QkY3XHU3NTI4IFBPU1QgXHU2RTA1XHU3QTdBXHU2M0QyXHU0RUY2XHU2NTcwXHU2MzZFJyB9KSlcclxuXHJcbiAgLy8gXHU1M0VBXHU2M0E1XHU1M0Q3IFBPU1RcdUZGMUFcdTkwN0ZcdTUxNEQgR0VUIFx1OTg4NFx1NTNENiAvIFx1NjY2RVx1OTAxQVx1OTRGRVx1NjNBNVx1OEJFRlx1ODlFNlx1RkYwQ1x1OTg3QVx1NjI0Qlx1NjUzNlx1N0E4NFx1OERFOFx1N0FEOVx1ODlFNlx1NTNEMVx1OTc2MlxyXG4gIHJvdXRlKCcvbG9ncy9vcGVuJywgKHJlcSkgPT5cclxuICAgIHJlcS5tZXRob2QgPT09ICdQT1NUJyA/IGNvbnRyb2wub3BlbkxvZ3NEaXIoKSA6IHsgb2s6IGZhbHNlLCBtZXNzYWdlOiAnXHU4QkY3XHU3NTI4IFBPU1QgXHU2MjUzXHU1RjAwXHU2NUU1XHU1RkQ3XHU2NTg3XHU0RUY2XHU1OTM5JyB9LFxyXG4gIClcclxuXHJcbiAgcm91dGUoJy9zbm93bHVtYS9jaGVjaycsIChyZXEpID0+IHtcclxuICAgIGxldCBkaXIgPSAnJ1xyXG4gICAgdHJ5IHtcclxuICAgICAgZGlyID0gbmV3IFVSTChyZXEudXJsID8/ICcvJywgJ2h0dHA6Ly94Jykuc2VhcmNoUGFyYW1zLmdldCgnZGlyJykgPz8gJydcclxuICAgIH0gY2F0Y2gge1xyXG4gICAgICAvLyBVUkwgXHU0RTBEXHU1NDA4XHU2Q0Q1XHU1QzMxXHU2MzA5XHU3QTdBXHU3NkVFXHU1RjU1XHU2OEMwXHU2N0U1XHVGRjA4XHU4RkQ0XHU1NkRFXHUzMDBDXHU4RkQ4XHU2Q0ExXHU1ODZCXHUzMDBEXHVGRjA5XHJcbiAgICB9XHJcbiAgICByZXR1cm4gY29udHJvbC5jaGVja0RpcihkaXIpXHJcbiAgfSlcclxuXHJcbiAgcm91dGUoJy9zbm93bHVtYS9zdGFydCcsIGFzeW5jICgpID0+IHtcclxuICAgIGNvbnN0IHJlc3VsdCA9IGF3YWl0IGNvbnRyb2wuc25vd2x1bWFTdGFydCgpXHJcbiAgICAvLyBcdTdGNTFcdTUxNzNcdTUyMUFcdThENzdcdTY3NjVcdUZGMUFcdTYyOEEgRFNIIFx1NTE3M1x1OTVFRFx1NjcxRlx1OTVGNFx1NzY4NFx1NkQ4OFx1NjA2Rlx1ODg2NVx1NEUwMFx1NkIyMVx1RkYwOFx1NTkzMVx1OEQyNVx1NEUwRFx1ODk4MVx1N0QyN1x1RkYwQ1x1NEUwQlx1NkIyMVx1NTQyRlx1NTJBOCAvIFx1OTFDRFx1OEZERVx1NEYxQVx1NTE4RFx1OEJENVx1RkYwOVx1MzAwMlxyXG4gICAgLy8gXHU1M0VBXHU1MTVDXHU1RTk1XHUzMDBDXHU2Q0ExXHU5MTREIFdTIFx1NTczMFx1NTc0MFx1MzAwRFx1NzY4NFx1NTczQVx1NjY2Rlx1RkYxQlx1OTE0RFx1NEU4NiBXUyBcdTVDMzFcdTdCNDlcdTc2N0JcdTVGNTVcdTUzRjdcdTY4MzhcdTVCRjlcdTkwMUFcdThGQzdcdTc2ODQgb25SZWFkeVx1MjAxNFx1MjAxNFxyXG4gICAgLy8gXHU4RkRFXHU3Njg0XHU0RTBEXHU2NjJGXHU1MkE5XHU2MjRCXHU4MUVBXHU1REYxXHU3Njg0XHU1M0Y3XHU2NUY2XHU3RUREXHU0RTBEXHU2MkM5XHU1Mzg2XHU1M0YyXHVGRjA4XHU4ODRDXHU0RTNBXHU4ODY4IFMtMDFcdUZGMDlcclxuICAgIGlmIChyZXN1bHQub2sgJiYgY29udHJvbC5lbmRwb2ludCgpLndzVXJsID09PSAnJykgcnVudGltZS5zdGFydCgpXHJcbiAgICByZXR1cm4gcmVzdWx0XHJcbiAgfSlcclxuXHJcbiAgcm91dGUoJy9zbm93bHVtYS9hdHRhY2gnLCBhc3luYyAocmVxKSA9PiBjb250cm9sLnNub3dsdW1hQXR0YWNoKHBpZE9mKGF3YWl0IHJlYWRCb2R5KHJlcSkpKSlcclxuICByb3V0ZSgnL3Nub3dsdW1hL3VubG9hZCcsIGFzeW5jIChyZXEpID0+IGNvbnRyb2wuc25vd2x1bWFVbmxvYWQocGlkT2YoYXdhaXQgcmVhZEJvZHkocmVxKSkpKVxyXG5cclxuICByb3V0ZSgnL3Nub3dsdW1hL3Byb2Nlc3NlcycsICgpID0+IGNvbnRyb2wuc25vd2x1bWFQcm9jZXNzZXMoKSlcclxuXHJcbiAgcm91dGUoJy9zbm93bHVtYS90ZXN0LXNlbmQnLCAoKSA9PiBjb250cm9sLnNub3dsdW1hVGVzdFNlbmQoKSlcclxuXHJcbiAgcm91dGUoJy9zbm93bHVtYS9yZXNldC1wYXNzd29yZCcsICgpID0+IGNvbnRyb2wuc25vd2x1bWFSZXNldFBhc3N3b3JkKCkpXHJcblxyXG4gIHJvdXRlKCcvc25vd2x1bWEvcGFzc3dvcmQnLCAoKSA9PiBjb250cm9sLnNub3dsdW1hUGFzc3dvcmQoKSlcclxuXHJcbiAgLy8gLS0tLS0tLS0tLSBcdTYxMUZcdTc3RTVcdTVDNDJcdUZGMUFcdTRGMUFcdThCRERcdTY3NDNcdTk2NTAgLyBcdTU2REVcdTg4NjVcdThGREJcdTVFQTYgLyBcdTdGM0FcdTUzRTMgLyBcdTYzMDlcdTRGMUFcdThCRERcdTZFMDVcdTk2NjQgLS0tLS0tLS0tLVxyXG5cclxuICByb3V0ZSgnL2FjY2VzcycsICgpID0+ICh7IG9rOiB0cnVlLCBvd25lcjogcnVudGltZS5hY2Nlc3Mub3duZXJDaGF0SWQoKSwgY2hhdHM6IHJ1bnRpbWUuYWNjZXNzLmxpc3QoKSB9KSlcclxuXHJcbiAgcm91dGUoJy9iYWNrZmlsbCcsICgpID0+ICh7IG9rOiB0cnVlLCAuLi5ydW50aW1lLmJhY2tmaWxsU3RhdGUoKSB9KSlcclxuXHJcbiAgcm91dGUoJy9nYXBzJywgKHJlcSkgPT4ge1xyXG4gICAgY29uc3QgY2hhdElkID0gcXVlcnlWYWx1ZShyZXEsICdjaGF0SWQnKVxyXG4gICAgcmV0dXJuIHsgb2s6IHRydWUsIGdhcHM6IHJ1bnRpbWUuZ2Fwcy5saXN0KGNoYXRJZCA9PT0gJycgPyB1bmRlZmluZWQgOiBjaGF0SWQpIH1cclxuICB9KVxyXG5cclxuICByb3V0ZVByZWZpeCgnL2FjY2VzcycsIGFzeW5jIChjaGF0SWQsIHJlcSkgPT4ge1xyXG4gICAgaWYgKChyZXEubWV0aG9kID8/ICdHRVQnKS50b1VwcGVyQ2FzZSgpICE9PSAnUFVUJykgcmV0dXJuIHsgb2s6IGZhbHNlLCBtZXNzYWdlOiAnXHU4QkY3XHU3NTI4IFBVVCBcdTRGRUVcdTY1MzlcdTRGMUFcdThCRERcdTY3NDNcdTk2NTAnIH1cclxuICAgIHJldHVybiB7IG9rOiB0cnVlLCAuLi5ydW50aW1lLnNldEFjY2VzcyhjaGF0SWQsIGFjY2Vzc1BhdGNoKGF3YWl0IHJlYWRCb2R5KHJlcSkpKSB9XHJcbiAgfSlcclxuXHJcbiAgLy8gR0VUIFx1OEJGQlx1NjcwMFx1OEZEMSBOIFx1Njc2MVx1RkYwOFx1NUYwMFx1NTNEMVx1OEMwM1x1OEJENVx1NzUyOFx1RkYwOVx1RkYxQkRFTEVURSBcdTZFMDVcdTk2NjRcdUZGMDhcdTUyNERcdTdBRUZcdTRGMUFcdTUxNDhcdTUwNUFcdTRFOENcdTZCMjFcdTc4NkVcdThCQTRcdUZGMENcdTRGNDZcdTU0MEVcdTdBRUZcdTRFMERcdTRGOURcdThENTZcdTVCODNcdUZGMUFcclxuICAvLyBcdTc2RjRcdTYzQTVcdThDMDNcdTRFNUZcdTYyNjdcdTg4NENcdUZGMENhdWRpdCBcdTkxQ0NcdTcxNjdcdTY4MzdcdTc1NTlcdTc1RDVcdUZGMDlcclxuICByb3V0ZVByZWZpeCgnL2ZlZWQnLCBhc3luYyAoY2hhdElkLCByZXEpID0+IHtcclxuICAgIGNvbnN0IG1ldGhvZCA9IChyZXEubWV0aG9kID8/ICdHRVQnKS50b1VwcGVyQ2FzZSgpXHJcbiAgICBpZiAobWV0aG9kID09PSAnREVMRVRFJykgcmV0dXJuIHsgb2s6IHRydWUsIC4uLihhd2FpdCBydW50aW1lLnJlbW92ZUNoYXQoY2hhdElkLCAnYXBpJykpIH1cclxuICAgIGlmIChtZXRob2QgPT09ICdHRVQnKSByZXR1cm4geyBvazogdHJ1ZSwgY2hhdElkLCBtZXNzYWdlczogcnVudGltZS5mZWVkLnJlYWQoY2hhdElkLCB7IGxpbWl0OiBtZXNzYWdlTGltaXQocmVxKSB9KSB9XHJcbiAgICByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6ICdcdThCRjdcdTc1MjggR0VUIFx1OEJGQlx1NTNENiAvIERFTEVURSBcdTZFMDVcdTk2NjRcdTRGMUFcdThCRERcdTY1NzBcdTYzNkUnIH1cclxuICB9KVxyXG59XHJcbiIsICIvLyBMdW1hIFx1MDBCNyBPbmVCb3QgXHU0RThCXHU0RUY2XHU2M0E1XHU1MTY1XHVGRjA4XHU1MjA2XHU2QjY1XHU1QjlFXHU3M0IwXHU2NUI5XHU2ODQ4XHU3QjJDIDAgXHU2QjY1XHVGRjA5XHVGRjFBXHU4RkRFIFNub3dMdW1hIFx1NzY4NFx1NkI2M1x1NTQxMSBXU1x1RkYwQ1x1NjUzNlx1NTE2OFx1OTFDRlx1NEU4Qlx1NEVGNlx1MzAwMlxuLy9cbi8vIFx1ODA0Q1x1OEQyM1x1NTIzQlx1NjEwRlx1NjUzNlx1N0E4NFx1RkYxQVxuLy8gICAtIFx1NTNFQVx1OEQxRlx1OEQyM1x1MzAwQ1x1OEZERVx1NjNBNSBcdTIxOTIgXHU2NTM2XHU0RThCXHU0RUY2IFx1MjE5MiBcdTU2REVcdThDMDMgb25FdmVudFx1MzAwRFx1RkYwQ1x1NEUwRFx1ODlFM1x1Njc5MFx1MzAwMVx1NEUwRFx1OEZDN1x1NkVFNFx1MzAwMVx1NEUwRFx1ODQzRFx1NzZEOFx1RkYwOFx1OTBBM1x1NjYyRiBxcS1tc2ctc3RvcmUvaW5ncmVzcy50cyBcdTc2ODRcdTRFOEJcdUZGMDlcdUZGMUJcbi8vICAgLSBcdTY1QURcdTdFQkZcdTgxRUFcdTUyQThcdTkxQ0RcdThGREVcdUZGMUFcdTYzMDdcdTY1NzBcdTkwMDBcdTkwN0ZcdUZGMDhcdTlFRDhcdThCQTQgNXMgXHU4RDc3XHU2QjY1XHUzMDAxNjBzIFx1NUMwMVx1OTg3Nlx1RkYwOVx1RkYwQ1x1NkJDRlx1NkIyMVx1NUMxRFx1OEJENVx1OTBGRFx1NzNCMFx1OEJGQiBlbmRwb2ludFx1RkYwQ1xuLy8gICAgIFx1OTc2Mlx1Njc3Rlx1OTFDQ1x1NjUzOVx1NEU4NiBTbm93THVtYSBcdTc2RUVcdTVGNTUgLyBcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdUZGMENcdTRFMEJcdTRFMDBcdThGNkVcdTgxRUFcdTUyQThcdTc1MUZcdTY1NDhcdUZGMUJcbi8vICAgLSBcdTMwMENcdTY2RkVcdTdFQ0ZcdThGREVcdTRFMEFcdThGQzcgXHUyMTkyIFx1NjM4OVx1N0VCRiBcdTIxOTIgXHU1MThEXHU4RkRFXHU0RTBBXHUzMDBEXHU4OUM2XHU0RTNBXHU2NUFEXHU3RUJGXHU3QTk3XHU1M0UzXHVGRjBDXHU1NkRFXHU4QzAzIG9uUmVjb25uZWN0KHsgZnJvbSwgdG8gfSlcdUZGMENcbi8vICAgICBcdTc1MzFcdTg4QzVcdTkxNERcdTVDNDJcdThCQjBcdTdGM0FcdTUzRTNcdTVFNzZcdTYzOTIgcmVjb25uZWN0IFx1NTZERVx1ODg2NVx1RkYwOFx1OEZERVx1NjNBNVx1NUM0Mlx1ODFFQVx1NURGMVx1NEUwRFx1NzdFNVx1OTA1MyBmZWVkIFx1NEUwRVx1NTZERVx1ODg2NVx1RkYwOVx1RkYxQlxuLy8gICAtIFx1NzY3Qlx1NUY1NVx1NTNGN1x1NjgzOFx1NUJGOVx1RkYxQVx1NEU4Qlx1NEVGNiBzZWxmX2lkIFx1NEUwRVx1NjcxRlx1NjcxQlx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1NEUwRFx1N0IyNlx1NjVGNlx1NEUyMlx1NUYwM1x1OEJFNVx1NEU4Qlx1NEVGNlx1NUU3Nlx1NjVBRFx1NUYwMFx1RkYwQ1xuLy8gICAgIFx1NjMwOVx1NjcwMFx1OTU3Rlx1OTAwMFx1OTA3Rlx1OTFDRFx1OEJENVx1MjAxNFx1MjAxNFx1NEUzQlx1NEVCQVx1NjM2Mlx1NTZERVx1NkI2M1x1Nzg2RVx1NzY4NFx1NzY3Qlx1NUY1NVx1NTNGN1x1NTQwRVx1ODBGRFx1ODFFQVx1NjEwOFx1RkYxQlxuLy8gICAtIG9uUmVhZHkgLyBvblJlY29ubmVjdCBcdTkwRkRcdTRFRTVcdTMwMENcdTc2N0JcdTVGNTVcdTUzRjdcdTY4MzhcdTVCRjlcdTkwMUFcdThGQzdcdTMwMERcdTRFM0FcdTUyNERcdTYzRDBcdUZGMDhcdTkxNERcdTRFODYgZXhwZWN0VWluIFx1NjVGNlx1NEVFNVx1N0IyQ1x1NEUwMFx1Njc2MVxuLy8gICAgIHNlbGZfaWQgXHU1QkY5XHU1Rjk3XHU0RTBBXHU3Njg0XHU0RThCXHU0RUY2XHU0RTNBXHU1MUM2XHVGRjA5XHVGRjFBXHU4RkRFXHU3Njg0XHU0RTBEXHU2NjJGXHU1MkE5XHU2MjRCXHU4MUVBXHU1REYxXHU3Njg0XHU1M0Y3XHVGRjBDXHU0RTBBXHU1QzQyXHU3RUREXHU0RTBEXHU2MzZFXHU2QjY0XHU2MkM5XHU1Mzg2XHU1M0YyXHVGRjA4XHU4ODRDXHU0RTNBXHU4ODY4IFMtMDFcdUZGMDlcdUZGMUJcbi8vICAgLSB0b2tlbiBcdThENzAgVVJMIFx1NjdFNVx1OEJFMlx1NTNDMlx1NjU3MCBhY2Nlc3NfdG9rZW5cdUZGMUFOb2RlIFx1ODFFQVx1NUUyNlx1NzY4NCBXZWJTb2NrZXQgXHU0RTBEXHU2NTJGXHU2MzAxXHU4MUVBXHU1QjlBXHU0RTQ5XHU4QkY3XHU2QzQyXHU1OTM0XHVGRjBDXG4vLyAgICAgT25lQm90IHYxMSBcdTUxNDFcdThCQjhcdTY3RTVcdThCRTJcdTUzQzJcdTY1NzBcdTkyNzRcdTY3NDNcdTMwMDJcbi8vXG4vLyBcdTZDQTFcdTkxNEQgV1MgXHU1NzMwXHU1NzQwXHU2NUY2XHU0RTBEXHU2NjJGXHU5NTE5XHU4QkVGXHVGRjFBXHU4QkIwXHU0RTAwXHU2NzYxXHU1NDRBXHU4QjY2XHU1NDBFXHU1QjlBXHU2NzFGXHU5MUNEXHU2M0EyXHVGRjA4XHU3NTI4XHU2MjM3XHU2NTM5XHU1OTdEIFNub3dMdW1hIFx1OTE0RFx1N0Y2RVx1NTM3M1x1ODFFQVx1NTJBOFx1NjNBNVx1NEUwQVx1RkYwOVx1MzAwMlxuXG5pbXBvcnQgdHlwZSB7IExvZ1NpbmsgfSBmcm9tICcuLi9jb3JlL2xvZ2dlci5qcydcbmltcG9ydCB0eXBlIHsgT25lYm90RXZlbnQgfSBmcm9tICcuL3R5cGVzLmpzJ1xuXG4vKiogXHU2RDRGXHU4OUM4XHU1NjY4XHU1RjBGIFdlYlNvY2tldCBcdTc2ODRcdTY3MDBcdTVDMEZcdTVGNjJcdTYwMDFcdUZGMDhOb2RlIFx1MjI2NSAyMiBcdTgxRUFcdTVFMjZcdUZGMENcdThGRDlcdTkxQ0NcdTUzRUFcdTc1MjhcdTUyMzBcdThGRDlcdTUxRTBcdTRFMkFcdTYyMTBcdTU0NThcdUZGMDlcdTMwMDIgKi9cbmV4cG9ydCBpbnRlcmZhY2UgUmF3U29ja2V0IHtcbiAgY2xvc2UoY29kZT86IG51bWJlciwgcmVhc29uPzogc3RyaW5nKTogdm9pZFxuICBhZGRFdmVudExpc3RlbmVyKHR5cGU6IHN0cmluZywgbGlzdGVuZXI6IChldmVudDogeyBkYXRhPzogdW5rbm93biB9KSA9PiB2b2lkKTogdm9pZFxufVxuXG4vKiogXHU5MDIwXHU0RTAwXHU2NzYxXHU4RkRFXHU2M0E1XHU3Njg0XHU1REU1XHU1MzgyXHVGRjFCXHU5RUQ4XHU4QkE0XHU3NTI4XHU1MTY4XHU1QzQwIFdlYlNvY2tldFx1RkYwQ1x1NkQ0Qlx1OEJENVx1NkNFOFx1NTE2NVx1NTA0N1x1NEVGNlx1MzAwMiAqL1xuZXhwb3J0IHR5cGUgU29ja2V0RmFjdG9yeSA9ICh1cmw6IHN0cmluZykgPT4gUmF3U29ja2V0XG5cbi8qKiBcdThGREVcdTYzQTVcdTc2RUVcdTY4MDdcdUZGMUFcdTRFQ0UgU25vd0x1bWEgXHU5MTREXHU3RjZFXHU4QkZCXHU1MUZBXHU2NzY1XHU3Njg0IFdTIFx1NTczMFx1NTc0MFx1NEUwRSB0b2tlblx1MzAwMiAqL1xuZXhwb3J0IGludGVyZmFjZSBHYXRld2F5VGFyZ2V0IHtcbiAgd3NVcmw6IHN0cmluZ1xuICB3c1Rva2VuOiBzdHJpbmdcbn1cblxuLyoqIFx1NjVBRFx1N0VCRlx1N0E5N1x1NTNFM1x1RkYxQVx1NEVDRVx1NjhDMFx1NkQ0Qlx1NTIzMFx1NjM4OVx1N0VCRlx1NTIzMFx1OTFDRFx1NjVCMFx1OEZERVx1NEUwQVx1MzAwMiAqL1xuZXhwb3J0IGludGVyZmFjZSBSZWNvbm5lY3RJbmZvIHtcbiAgLyoqIFx1NjhDMFx1NkQ0Qlx1NTIzMFx1NjM4OVx1N0VCRlx1NzY4NFx1NjVGNlx1NTIzQlx1RkYwOG1zXHVGRjA5XHUzMDAyICovXG4gIGZyb206IG51bWJlclxuICAvKiogXHU5MUNEXHU2NUIwXHU4RkRFXHU0RTBBXHU3Njg0XHU2NUY2XHU1MjNCXHVGRjA4bXNcdUZGMDlcdTMwMDIgKi9cbiAgdG86IG51bWJlclxufVxuXG4vKiogXHU1MjFCXHU1RUZBXHU0RThCXHU0RUY2XHU1QkEyXHU2MjM3XHU3QUVGXHU5NzAwXHU4OTgxXHU3Njg0XHU0RjlEXHU4RDU2XHUzMDAyICovXG5leHBvcnQgaW50ZXJmYWNlIEV2ZW50Q2xpZW50T3B0aW9ucyB7XG4gIC8qKiBcdTZCQ0ZcdTZCMjFcdTVDMURcdThCRDVcdTkwRkRcdTczQjBcdThCRkJcdUZGMDhcdTkxNERcdTdGNkVcdTY1MzlcdTRFODZcdTRFMEJcdTRFMDBcdThGNkVcdTc1MUZcdTY1NDhcdUZGMDlcdTMwMDIgKi9cbiAgZW5kcG9pbnQ6ICgpID0+IEdhdGV3YXlUYXJnZXRcbiAgLyoqIFx1NjUzNlx1NTIzMFx1NEUwMFx1NEUyQVx1NEU4Qlx1NEVGNlx1NUMzMVx1NTZERVx1OEMwM1x1RkYwOFx1NEUwRFx1ODlFM1x1Njc5MFx1MzAwMVx1NEUwRFx1OEZDN1x1NkVFNFx1MjAxNFx1MjAxNFx1OTBBM1x1NjYyRiBpbmdyZXNzIFx1NzY4NFx1NEU4Qlx1RkYwOVx1MzAwMiAqL1xuICBvbkV2ZW50OiAoZXY6IE9uZWJvdEV2ZW50KSA9PiB2b2lkXG4gIC8qKiBcdTY3MUZcdTY3MUJcdTc2ODRcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdUZGMUFcdTRFOEJcdTRFRjYgc2VsZl9pZCBcdTRFMERcdTdCMjZcdTY1RjZcdTRFMjJcdTVGMDNcdTVFNzZcdTY1QURcdTVGMDBcdUZGMUJcdTdBN0FcdTRFMzJcdTg4NjhcdTc5M0FcdTRFMERcdTY4MzhcdTVCRjlcdTMwMDIgKi9cbiAgZXhwZWN0VWluPzogc3RyaW5nXG4gIC8qKiBcdTdCMkNcdTRFMDBcdTZCMjFcdTMwMENcdThGREVcdTYzQTVcdTVDMzFcdTdFRUFcdTRFMTRcdTc2N0JcdTVGNTVcdTUzRjdcdTY4MzhcdTVCRjlcdTkwMUFcdThGQzdcdTMwMERcdTY1RjZcdTU2REVcdThDMDNcdUZGMDhcdTg4QzVcdTkxNERcdTVDNDJcdTU3MjhcdThGRDlcdTkxQ0NcdTYzOTIgcmVzdGFydCBcdTU2REVcdTg4NjVcdUZGMDlcdTMwMDIgKi9cbiAgb25SZWFkeT86ICgpID0+IHZvaWRcbiAgLyoqIFx1NjZGRVx1N0VDRlx1NUMzMVx1N0VFQVx1OEZDN1x1MzAwMVx1NjM4OVx1N0VCRlx1NTQwRVx1NTE4RFx1OEZERVx1NEUwQVx1NEUxNFx1NjgzOFx1NUJGOVx1OTAxQVx1OEZDN1x1NjVGNlx1NTZERVx1OEMwM1x1RkYwOFx1ODhDNVx1OTE0RFx1NUM0Mlx1OEJCMFx1N0YzQVx1NTNFM1x1MzAwMVx1NjM5MiByZWNvbm5lY3QgXHU1NkRFXHU4ODY1XHVGRjA5XHUzMDAyICovXG4gIG9uUmVjb25uZWN0PzogKGluZm86IFJlY29ubmVjdEluZm8pID0+IHZvaWRcbiAgLyoqIFx1NTNENlx1NUY1M1x1NTI0RFx1NjVGNlx1NTIzQlx1RkYwQ1x1OUVEOFx1OEJBNCBEYXRlLm5vd1x1RkYxQlx1NkQ0Qlx1OEJENVx1NkNFOFx1NTE2NVx1NTA0N1x1NjVGNlx1OTQ5Rlx1MzAwMiAqL1xuICBub3c/OiAoKSA9PiBudW1iZXJcbiAgLyoqIFx1OTAwMFx1OTA3RiAvIFx1NjNBMlx1NkQ0Qlx1N0I0OVx1NUY4NVx1RkYwQ1x1OUVEOFx1OEJBNCBzZXRUaW1lb3V0XHVGRjFCXHU2RDRCXHU4QkQ1XHU2Q0U4XHU1MTY1XHU1MTREXHU3NzFGXHU3QjQ5XHUzMDAyICovXG4gIHdhaXQ/OiAobXM6IG51bWJlcikgPT4gUHJvbWlzZTx2b2lkPlxuICAvKiogXHU5MUNEXHU4QkQ1XHU5MDAwXHU5MDdGXHU4RDc3XHU2QjY1XHU5NUY0XHU5Njk0XHVGRjA4bXNcdUZGMDlcdUZGMENcdTlFRDhcdThCQTQgNTAwMFx1MzAwMiAqL1xuICByZXRyeUJhc2VNcz86IG51bWJlclxuICAvKiogXHU5MUNEXHU4QkQ1XHU5MDAwXHU5MDdGXHU1QzAxXHU5ODc2XHVGRjA4bXNcdUZGMDlcdUZGMENcdTlFRDhcdThCQTQgNjAwMDBcdTMwMDIgKi9cbiAgcmV0cnlNYXhNcz86IG51bWJlclxuICAvKiogXHU2Q0ExXHU5MTREIFdTIFx1NTczMFx1NTc0MFx1NjVGNlx1NzY4NFx1OTFDRFx1NjNBMlx1OTVGNFx1OTY5NFx1RkYwOG1zXHVGRjA5XHVGRjBDXHU5RUQ4XHU4QkE0IDMwMDAwXHUzMDAyICovXG4gIHByb2JlTXM/OiBudW1iZXJcbiAgLyoqIFx1NUVGQVx1OEZERVx1OEQ4NVx1NjVGNlx1RkYwOG1zXHVGRjA5XHVGRjBDXHU5RUQ4XHU4QkE0IDEwMDAwXHUzMDAyICovXG4gIGNvbm5lY3RUaW1lb3V0TXM/OiBudW1iZXJcbiAgLyoqIFx1OTAyMFx1OEZERVx1NjNBNVx1NzY4NFx1NURFNVx1NTM4Mlx1RkYxQlx1NEUwRFx1NEYyMFx1NzUyOFx1NTE2OFx1NUM0MCBXZWJTb2NrZXRcdUZGMDhcdTZDQTFcdTY3MDlcdTUxNjhcdTVDNDBcdTVCRjlcdThDNjFcdTY1RjZcdTVCQTJcdTYyMzdcdTdBRUZcdTRFMERcdTU0MkZcdTUyQThcdTVFNzZcdTU0NEFcdThCNjZcdUZGMDlcdTMwMDIgKi9cbiAgc29ja2V0PzogU29ja2V0RmFjdG9yeVxuICAvKiogXHU2NUU1XHU1RkQ3XHU1MUZBXHU1M0UzXHUzMDAyICovXG4gIGxvZz86IExvZ1Npbmtcbn1cblxuLyoqIFx1NEU4Qlx1NEVGNlx1NUJBMlx1NjIzN1x1N0FFRlx1NTFGQVx1NTNFM1x1MzAwMiAqL1xuZXhwb3J0IGludGVyZmFjZSBFdmVudENsaWVudCB7XG4gIC8qKiBcdTVGMDBcdTU5Q0JcdThGREVcdTYzQTVcdTVGQUFcdTczQUZcdUZGMDhcdTVFNDJcdTdCNDlcdUZGMUFcdTVERjJcdTU0MkZcdTUyQThcdTUxOERcdThDMDNcdTY2MkZcdTdBN0FcdTY0Q0RcdTRGNUNcdUZGMDlcdTMwMDIgKi9cbiAgc3RhcnQoKTogdm9pZFxuICAvKiogXHU1MDVDXHU2QjYyXHVGRjFBXHU2NUFEXHU1RjAwXHU1RjUzXHU1MjREXHU4RkRFXHU2M0E1XHU1RTc2XHU3QjQ5XHU1RkFBXHU3M0FGXHU3NzFGXHU2QjYzXHU5MDAwXHU1MUZBXHUzMDAyICovXG4gIHN0b3AoKTogUHJvbWlzZTx2b2lkPlxuICAvKiogXHU4RkQwXHU4ODRDXHU2NUY2XHU3MkI2XHU2MDAxXHU1RkVCXHU3MTY3XHUzMDAyICovXG4gIHN0YXRlKCk6IHsgY29ubmVjdGVkOiBib29sZWFuOyBhdHRlbXB0czogbnVtYmVyIH1cbn1cblxuLyoqXG4gKiBcdTc3MUZcdTdCNDlcdTVGODVcdUZGMUFcdTc1MUZcdTRFQTdcdTczQUZcdTU4ODNcdTc1MjhcdUZGMEN1bnJlZiBcdTRGRERcdThCQzFcdTRFMERcdTYyRDZcdTRGNEZcdTVCQkZcdTRFM0JcdTkwMDBcdTUxRkFcdTMwMDJcbiAqIEBwYXJhbSBtcyBcdTZCRUJcdTc5RDJcdTMwMDJcbiAqIEByZXR1cm5zIFx1NTIzMFx1NzBCOVx1NTQwRSByZXNvbHZlXHUzMDAyXG4gKi9cbmZ1bmN0aW9uIGRlZmF1bHRXYWl0KG1zOiBudW1iZXIpOiBQcm9taXNlPHZvaWQ+IHtcbiAgcmV0dXJuIG5ldyBQcm9taXNlPHZvaWQ+KChyZXNvbHZlKSA9PiB7XG4gICAgY29uc3QgdGltZXIgPSBzZXRUaW1lb3V0KHJlc29sdmUsIG1zKVxuICAgIHRpbWVyLnVucmVmPy4oKVxuICB9KVxufVxuXG4vKipcbiAqIFx1OUVEOFx1OEJBNFx1OEZERVx1NjNBNVx1NURFNVx1NTM4Mlx1RkYxQVx1NzUyOCBOb2RlIFx1ODFFQVx1NUUyNlx1NzY4NFx1NTE2OFx1NUM0MCBXZWJTb2NrZXRcdTMwMDJcbiAqIEByZXR1cm5zIFx1NURFNVx1NTM4Mlx1RkYxQlx1NkNBMVx1NjcwOVx1NTE2OFx1NUM0MFx1NUJGOVx1OEM2MVx1RkYwOE5vZGUgPCAyMlx1RkYwOVx1NjVGNlx1OEZENFx1NTZERSBudWxsXHUzMDAyXG4gKi9cbmZ1bmN0aW9uIGRlZmF1bHRTb2NrZXRGYWN0b3J5KCk6IFNvY2tldEZhY3RvcnkgfCBudWxsIHtcbiAgY29uc3QgY2FuZGlkYXRlID0gKGdsb2JhbFRoaXMgYXMgeyBXZWJTb2NrZXQ/OiB1bmtub3duIH0pLldlYlNvY2tldFxuICBpZiAodHlwZW9mIGNhbmRpZGF0ZSAhPT0gJ2Z1bmN0aW9uJykgcmV0dXJuIG51bGxcbiAgY29uc3QgQ3RvciA9IGNhbmRpZGF0ZSBhcyBuZXcgKHVybDogc3RyaW5nKSA9PiBSYXdTb2NrZXRcbiAgcmV0dXJuICh1cmw6IHN0cmluZyk6IFJhd1NvY2tldCA9PiBuZXcgQ3Rvcih1cmwpXG59XG5cbi8qKlxuICogXHU1M0Q2XHU1NzMwXHU1NzQwXHU5MUNDXHU3Njg0IGhvc3Q6cG9ydFx1RkYwOFx1NjVFNVx1NUZEN1x1OTFDQ1x1NTNFQVx1NTFGQVx1NzNCMFx1OEZEOVx1NEUyQVx1RkYwQ1x1NEUwRFx1NTFGQVx1NzNCMCB0b2tlblx1RkYwOVx1MzAwMlxuICogQHBhcmFtIHVybCBcdTVCOENcdTY1NzRcdTU3MzBcdTU3NDBcdTMwMDJcbiAqIEByZXR1cm5zIGhvc3Q6cG9ydFx1RkYxQlx1ODlFM1x1Njc5MFx1NEUwRFx1NTFGQVx1Njc2NVx1OEZENFx1NTZERVx1NTM5Rlx1NjU4N1x1MzAwMlxuICovXG5mdW5jdGlvbiBob3N0T2YodXJsOiBzdHJpbmcpOiBzdHJpbmcge1xuICB0cnkge1xuICAgIHJldHVybiBuZXcgVVJMKHVybCkuaG9zdFxuICB9IGNhdGNoIHtcbiAgICByZXR1cm4gdXJsXG4gIH1cbn1cblxuLyoqXG4gKiBcdTYyOEEgdG9rZW4gXHU2MkZDXHU4RkRCXHU1NzMwXHU1NzQwXHU2N0U1XHU4QkUyXHU1M0MyXHU2NTcwXHVGRjA4V2ViU29ja2V0IFx1NkNBMVx1NkNENVx1NUUyNlx1ODFFQVx1NUI5QVx1NEU0OVx1OEJGN1x1NkM0Mlx1NTkzNFx1RkYwOVx1MzAwMlxuICogQHBhcmFtIHdzVXJsIFdTIFx1NTczMFx1NTc0MFx1MzAwMlxuICogQHBhcmFtIHRva2VuIFx1OEJCRlx1OTVFRVx1NEVFNFx1NzI0Q1x1RkYxQlx1N0E3QVx1NEUzMlx1NEUwRFx1NjJGQ1x1MzAwMlxuICogQHJldHVybnMgXHU2MkZDXHU1OTdEXHU3Njg0XHU1NzMwXHU1NzQwXHUzMDAyXG4gKi9cbmZ1bmN0aW9uIHdpdGhUb2tlbih3c1VybDogc3RyaW5nLCB0b2tlbjogc3RyaW5nKTogc3RyaW5nIHtcbiAgY29uc3QgY2xlYW4gPSB3c1VybC50cmltKClcbiAgaWYgKHRva2VuID09PSAnJykgcmV0dXJuIGNsZWFuXG4gIHJldHVybiBgJHtjbGVhbn0ke2NsZWFuLmluY2x1ZGVzKCc/JykgPyAnJicgOiAnPyd9YWNjZXNzX3Rva2VuPSR7ZW5jb2RlVVJJQ29tcG9uZW50KHRva2VuKX1gXG59XG5cbi8qKlxuICogXHU1MjFCXHU1RUZBIE9uZUJvdCBcdTRFOEJcdTRFRjZcdTVCQTJcdTYyMzdcdTdBRUZcdTMwMDJcbiAqIEBwYXJhbSBvcHRpb25zIFx1ODlDMSBFdmVudENsaWVudE9wdGlvbnNcdTMwMDJcbiAqIEByZXR1cm5zIFx1NEU4Qlx1NEVGNlx1NUJBMlx1NjIzN1x1N0FFRlx1MzAwMlxuICovXG5leHBvcnQgZnVuY3Rpb24gY3JlYXRlRXZlbnRDbGllbnQob3B0aW9uczogRXZlbnRDbGllbnRPcHRpb25zKTogRXZlbnRDbGllbnQge1xuICBjb25zdCBub3cgPSBvcHRpb25zLm5vdyA/PyBEYXRlLm5vd1xuICBjb25zdCBsb2cgPSBvcHRpb25zLmxvZ1xuICBjb25zdCByZXRyeUJhc2VNcyA9IE1hdGgubWF4KDAsIG9wdGlvbnMucmV0cnlCYXNlTXMgPz8gNTAwMClcbiAgY29uc3QgcmV0cnlNYXhNcyA9IE1hdGgubWF4KHJldHJ5QmFzZU1zLCBvcHRpb25zLnJldHJ5TWF4TXMgPz8gNjBfMDAwKVxuICBjb25zdCBwcm9iZU1zID0gTWF0aC5tYXgoMSwgb3B0aW9ucy5wcm9iZU1zID8/IDMwXzAwMClcbiAgY29uc3QgY29ubmVjdFRpbWVvdXRNcyA9IE1hdGgubWF4KDEsIG9wdGlvbnMuY29ubmVjdFRpbWVvdXRNcyA/PyAxMF8wMDApXG4gIGNvbnN0IHdhaXQgPSBvcHRpb25zLndhaXQgPz8gZGVmYXVsdFdhaXRcbiAgY29uc3QgZmFjdG9yeTogU29ja2V0RmFjdG9yeSB8IG51bGwgPSBvcHRpb25zLnNvY2tldCA/PyBkZWZhdWx0U29ja2V0RmFjdG9yeSgpXG5cbiAgbGV0IHN0YXJ0ZWQgPSBmYWxzZVxuICBsZXQgc3RvcHBlZCA9IGZhbHNlXG4gIGxldCBjb25uZWN0ZWQgPSBmYWxzZVxuICBsZXQgYXR0ZW1wdHMgPSAwXG4gIC8qKiBvblJlYWR5IFx1NjYyRlx1NTQyNlx1NURGMlx1ODlFNlx1NTNEMVx1OEZDN1x1RkYxQVx1ODlFNlx1NTNEMVx1OEZDN1x1NEU0Qlx1NTQwRVx1RkYwQ1x1MzAwQ1x1NjM4OVx1N0VCRlx1MjE5Mlx1NTE4RFx1OEZERVx1NEUwQVx1MzAwRFx1NjI0RFx1N0I5NyBvblJlY29ubmVjdFx1RkYwOFx1ODAwQ1x1NEUwRFx1NjYyRlx1N0IyQ1x1NEUwMFx1NkIyMVx1NUMzMVx1N0VFQVx1RkYwOVx1MzAwMiAqL1xuICBsZXQgZXZlclJlYWR5ID0gZmFsc2VcbiAgbGV0IHdhcm5lZE5vVXJsID0gZmFsc2VcbiAgbGV0IGNvbnNlY3V0aXZlRmFpbHMgPSAwXG4gIGxldCBsb29wRG9uZTogUHJvbWlzZTx2b2lkPiA9IFByb21pc2UucmVzb2x2ZSgpXG4gIC8qKiBcdTY4QzBcdTZENEJcdTUyMzBcdTYzODlcdTdFQkZcdTc2ODRcdTY1RjZcdTUyM0JcdUZGMUJudWxsIFx1ODg2OFx1NzkzQVx1NUY1M1x1NTI0RFx1NTcyOFx1N0VCRlx1NjIxNlx1NEVDRVx1NkNBMVx1OEZERVx1NEUwQVx1OEZDN1x1MzAwMiAqL1xuICBsZXQgZGlzY29ubmVjdGVkQXQ6IG51bWJlciB8IG51bGwgPSBudWxsXG4gIC8qKiBcdTVGNTNcdTUyNERcdThGREVcdTYzQTVcdUZGMUJcdTc2N0JcdTk1MTlcdTUzRjdcdTY1RjZcdTg5ODFcdTRFQ0VcdTZEODhcdTYwNkZcdTU2REVcdThDMDNcdTkxQ0NcdTYyOEFcdTVCODNcdTUxNzNcdTYzODlcdTMwMDIgKi9cbiAgbGV0IGN1cnJlbnQ6IFJhd1NvY2tldCB8IG51bGwgPSBudWxsXG4gIC8qKiBzdG9wIFx1NjVGNlx1NjUzRVx1ODg0Q1x1NjI0MFx1NjcwOVx1NTcyOFx1N0I0OVx1NzY4NFx1OTAwMFx1OTA3RiAvIFx1NjNBMlx1NkQ0Qlx1MzAwMiAqL1xuICBsZXQgcmVsZWFzZTogKCkgPT4gdm9pZCA9ICgpID0+IHt9XG4gIGNvbnN0IHN0b3BTaWduYWwgPSBuZXcgUHJvbWlzZTx2b2lkPigocmVzb2x2ZSkgPT4ge1xuICAgIHJlbGVhc2UgPSByZXNvbHZlXG4gIH0pXG5cbiAgLyoqXG4gICAqIFx1N0I0OVx1NUY4NVx1RkYwQ1x1NEY0NiBzdG9wIFx1NEYxOFx1NTE0OFx1RkYxQVx1NTA1Q1x1NUJBMlx1NjIzN1x1N0FFRlx1NEUwRFx1NUZDNVx1N0I0OVx1NUI4Q1x1OTAwMFx1OTA3Rlx1MzAwMlxuICAgKiBAcGFyYW0gbXMgXHU2NzJDXHU2NzY1XHU4OTgxXHU3QjQ5XHU1OTFBXHU0RTQ1XHUzMDAyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxuICAgKi9cbiAgYXN5bmMgZnVuY3Rpb24gd2FpdE9yU3RvcChtczogbnVtYmVyKTogUHJvbWlzZTx2b2lkPiB7XG4gICAgYXdhaXQgUHJvbWlzZS5yYWNlKFt3YWl0KG1zKSwgc3RvcFNpZ25hbF0pXG4gIH1cblxuICAvKipcbiAgICogXHU1OTA0XHU3NDA2XHU0RTAwXHU2NzYxXHU2M0E4XHU5MDAxXHVGRjFBSlNPTiBcdTIxOTIgXHU0RThCXHU0RUY2IFx1MjE5MiBvbkV2ZW50XHUzMDAyXHU5NzVFIEpTT05cdTMwMDFcdTk3NUVcdTRFOEJcdTRFRjZcdTMwMDFcdTc2N0JcdTk1MTlcdTUzRjdcdTkwRkRcdTVDMzFcdTU3MzBcdTRFMjJcdTVGMDNcdTMwMDJcbiAgICogQHBhcmFtIGRhdGEgXHU0RTAwXHU1RTI3XHU1MzlGXHU2NTg3XHVGRjA4XHU1M0VBXHU1M0VGXHU4MEZEXHU2NjJGXHU2NTg3XHU2NzJDXHU1RTI3XHVGRjBDXHU0RThDXHU4RkRCXHU1MjM2XHU1RTI3XHU3NkY0XHU2M0E1XHU0RTIyXHVGRjA5XHUzMDAyXG4gICAqIEByZXR1cm5zIFx1OEJFNVx1NEU4Qlx1NEVGNlx1NjYyRlx1NTQyNlx1OEJDMVx1NjYwRVx1NEU4Nlx1NzY3Qlx1NUY1NVx1NTNGN1x1NkI2M1x1Nzg2RVx1RkYwOHNlbGZfaWQgXHU0RTBFXHU2NzFGXHU2NzFCXHU0RTAwXHU4MUY0XHVGRjA5XHUyMDE0XHUyMDE0b25SZWFkeSAvIG9uUmVjb25uZWN0IFx1NzY4NFx1ODlFNlx1NTNEMVx1NEY5RFx1NjM2RVx1MzAwMlxuICAgKi9cbiAgZnVuY3Rpb24gaGFuZGxlTWVzc2FnZShkYXRhOiB1bmtub3duKTogYm9vbGVhbiB7XG4gICAgaWYgKHR5cGVvZiBkYXRhICE9PSAnc3RyaW5nJykgcmV0dXJuIGZhbHNlXG4gICAgbGV0IHBhcnNlZDogdW5rbm93blxuICAgIHRyeSB7XG4gICAgICBwYXJzZWQgPSBKU09OLnBhcnNlKGRhdGEpXG4gICAgfSBjYXRjaCB7XG4gICAgICBsb2c/Lndhcm4oJ09uZUJvdCBcdTYzQThcdTY3NjVcdTc2ODRcdTRFMERcdTY2MkYgSlNPTlx1RkYwQ1x1NURGMlx1NEUyMlx1NUYwMycpXG4gICAgICByZXR1cm4gZmFsc2VcbiAgICB9XG4gICAgaWYgKHBhcnNlZCA9PT0gbnVsbCB8fCB0eXBlb2YgcGFyc2VkICE9PSAnb2JqZWN0JyB8fCBBcnJheS5pc0FycmF5KHBhcnNlZCkpIHJldHVybiBmYWxzZVxuICAgIGNvbnN0IGV2ID0gcGFyc2VkIGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+XG4gICAgLy8gZWNobyBcdTY2MkYgV1MgXHU1MkE4XHU0RjVDXHU1NENEXHU1RTk0XHVGRjA4XHU1QzA2XHU2NzY1XHU1NzI4IFdTIFx1NEUwQVx1OEMwM1x1NTJBOFx1NEY1Q1x1NjI0RFx1NjcwOVx1RkYwOVx1RkYwQ1x1NEUwRFx1NjYyRlx1NEU4Qlx1NEVGNlxuICAgIGlmICh0eXBlb2YgZXYuZWNobyA9PT0gJ3N0cmluZycgJiYgZXYuZWNobyAhPT0gJycpIHJldHVybiBmYWxzZVxuICAgIGlmICh0eXBlb2YgZXYucG9zdF90eXBlICE9PSAnc3RyaW5nJykgcmV0dXJuIGZhbHNlXG5cbiAgICBjb25zdCBleHBlY3RlZCA9IChvcHRpb25zLmV4cGVjdFVpbiA/PyAnJykudHJpbSgpXG4gICAgY29uc3Qgc2VsZiA9IGV2LnNlbGZfaWRcbiAgICBpZiAoZXhwZWN0ZWQgIT09ICcnICYmIHNlbGYgIT09IHVuZGVmaW5lZCAmJiBzZWxmICE9PSBudWxsICYmIFN0cmluZyhzZWxmKSAhPT0gZXhwZWN0ZWQpIHtcbiAgICAgIGxvZz8uZXJyb3IoYE9uZUJvdCBcdTc2N0JcdTk1MTlcdTUzRjdcdUZGMUFcdTRFOEJcdTRFRjYgc2VsZl9pZD0ke1N0cmluZyhzZWxmKX1cdUZGMENcdTY3MUZcdTY3MUIgJHtleHBlY3RlZH1cdTMwMDJcdTY1QURcdTVGMDBcdThGREVcdTYzQTVcdTVFNzZcdTRFMjJcdTVGMDNcdThCRTVcdTRFOEJcdTRFRjZgKVxuICAgICAgLy8gXHU2MzA5XHU2NzAwXHU5NTdGXHU5MDAwXHU5MDdGXHU5MUNEXHU4QkQ1XHVGRjFBXHU0RTNCXHU0RUJBXHU2MzYyXHU1NkRFXHU2QjYzXHU3ODZFXHU3NjdCXHU1RjU1XHU1M0Y3XHU1NDBFXHU4MEZEXHU4MUVBXHU2MTA4XG4gICAgICBjb25zZWN1dGl2ZUZhaWxzID0gOTlcbiAgICAgIHRyeSB7XG4gICAgICAgIGN1cnJlbnQ/LmNsb3NlKClcbiAgICAgIH0gY2F0Y2gge1xuICAgICAgICAvLyBcdTVERjJcdTY1QURcdTVGMDBcbiAgICAgIH1cbiAgICAgIHJldHVybiBmYWxzZVxuICAgIH1cbiAgICBvcHRpb25zLm9uRXZlbnQoZXYgYXMgT25lYm90RXZlbnQpXG4gICAgLy8gXHU3NjdCXHU1RjU1XHU1M0Y3XHU2ODM4XHU1QkY5XHU5MDFBXHU4RkM3XHU3Njg0XHU1MjI0XHU2MzZFXHVGRjFBXHU2Q0ExXHU5MTREIGV4cGVjdFVpbiBcdTY1RTBcdTk3MDBcdTY4MzhcdTVCRjlcdUZGMUJcdTkxNERcdTRFODZcdTVDMzFcdTg5ODFcdTY3MDlcdTRFMDBcdTY3NjEgc2VsZl9pZCBcdTVCRjlcdTVGOTdcdTRFMEFcdTc2ODRcdTRFOEJcdTRFRjZcbiAgICAvLyBcdUZGMDhcdTZDQTFcdTVFMjYgc2VsZl9pZCBcdTc2ODRcdTRFOEJcdTRFRjZcdTcxNjdcdTVFMzhcdTYyOTVcdTdFRDkgb25FdmVudFx1RkYwQ1x1NEY0Nlx1OEJDMVx1NjYwRVx1NEUwRFx1NEU4Nlx1NzY3Qlx1NUY1NVx1NTNGN1x1RkYwQ1x1NUMzMVx1N0VFQVx1N0VFN1x1N0VFRFx1N0I0OVx1RkYwOVxuICAgIHJldHVybiBleHBlY3RlZCA9PT0gJycgfHwgKHNlbGYgIT09IHVuZGVmaW5lZCAmJiBzZWxmICE9PSBudWxsKVxuICB9XG5cbiAgLyoqXG4gICAqIFx1OEZERVx1NEUwMFx1NkIyMVx1NUU3Nlx1N0I0OVx1NTIzMFx1NUI4M1x1NTE3M1x1OTVFRFx1RkYwOFx1NUVGQVx1OEZERVx1NTkzMVx1OEQyNVx1NEU1Rlx1NTcyOFx1OEZEOVx1Njc2MSBwcm9taXNlIFx1OTFDQ1x1NjUzNlx1NUMzRVx1RkYwOVx1MzAwMlxuICAgKiBAcGFyYW0gdGFyZ2V0IFx1OEZERVx1NjNBNVx1NzZFRVx1NjgwN1x1MzAwMlxuICAgKiBAcmV0dXJucyBcdThGREVcdTYzQTVcdTUxNzNcdTk1RURcdTU0MEUgcmVzb2x2ZVx1MzAwMlxuICAgKi9cbiAgZnVuY3Rpb24gY29ubmVjdE9uY2UobWFrZTogU29ja2V0RmFjdG9yeSwgdGFyZ2V0OiBHYXRld2F5VGFyZ2V0KTogUHJvbWlzZTx2b2lkPiB7XG4gICAgcmV0dXJuIG5ldyBQcm9taXNlPHZvaWQ+KChyZXNvbHZlKSA9PiB7XG4gICAgICBjb25zdCB1cmwgPSB3aXRoVG9rZW4odGFyZ2V0LndzVXJsLCB0YXJnZXQud3NUb2tlbilcbiAgICAgIGxldCBzb2NrOiBSYXdTb2NrZXRcbiAgICAgIHRyeSB7XG4gICAgICAgIHNvY2sgPSBtYWtlKHVybClcbiAgICAgIH0gY2F0Y2ggKGVycikge1xuICAgICAgICBsb2c/Lndhcm4oYE9uZUJvdCBXUyBcdTU3MzBcdTU3NDBcdTRFMERcdTU0MDhcdTZDRDVcdUZGMENcdTY1RTBcdTZDRDVcdThGREVcdTYzQTVcdUZGMUEke2VyciBpbnN0YW5jZW9mIEVycm9yID8gZXJyLm1lc3NhZ2UgOiBTdHJpbmcoZXJyKX1gKVxuICAgICAgICBjb25zZWN1dGl2ZUZhaWxzICs9IDFcbiAgICAgICAgcmVzb2x2ZSgpXG4gICAgICAgIHJldHVyblxuICAgICAgfVxuICAgICAgY3VycmVudCA9IHNvY2tcbiAgICAgIGxldCBzZXR0bGVkID0gZmFsc2VcbiAgICAgIGxldCBvcGVuZWQgPSBmYWxzZVxuICAgICAgLyoqIFx1NjcyQ1x1NkIyMVx1OEZERVx1NjNBNVx1NjYyRlx1NTQyNlx1NURGMlx1OTAxQVx1OEZDN1x1NzY3Qlx1NUY1NVx1NTNGN1x1NjgzOFx1NUJGOVx1RkYwOFx1NkNBMVx1OTE0RCBleHBlY3RVaW4gXHU2NUY2XHU1RUZBXHU4RkRFXHU1MzczXHU4OUM2XHU0RTNBXHU5MDFBXHU4RkM3XHVGRjA5XHUzMDAyICovXG4gICAgICBsZXQgdmVyaWZpZWQgPSAob3B0aW9ucy5leHBlY3RVaW4gPz8gJycpLnRyaW0oKSA9PT0gJydcblxuICAgICAgLyoqXG4gICAgICAgKiBcdThGREVcdTYzQTVcdTVDMzFcdTdFRUFcdUZGMDhcdTc2N0JcdTVGNTVcdTUzRjdcdTY4MzhcdTVCRjlcdTkwMUFcdThGQzdcdTYyNERcdTdCOTdcdUZGMDlcdUZGMUFcdTk5OTZcdTZCMjFcdTg5RTZcdTUzRDEgb25SZWFkeVx1RkYxQlx1NEU0Qlx1NTQwRVx1NkJDRlx1NkIyMVx1MzAwQ1x1NjM4OVx1N0VCRlx1MjE5Mlx1NTE4RFx1OEZERVx1NEUwQVx1MzAwRFx1ODlFNlx1NTNEMSBvblJlY29ubmVjdFx1MzAwMlxuICAgICAgICogXHU2ODM4XHU1QkY5XHU5MDFBXHU4RkM3XHU1MjREXHU3RUREXHU0RTBEXHU4OUU2XHU1M0QxXHUyMDE0XHUyMDE0XHU4RkRFXHU3Njg0XHU0RTBEXHU2NjJGXHU1MkE5XHU2MjRCXHU4MUVBXHU1REYxXHU3Njg0XHU1M0Y3XHU2NUY2XHVGRjBDXHU0RTBBXHU1QzQyXHU0RTBEXHU4QkU1XHU2MzZFXHU2QjY0XHU2MkM5XHU1Mzg2XHU1M0YyXHVGRjA4XHU4ODRDXHU0RTNBXHU4ODY4IFMtMDFcdUZGMDlcdTMwMDJcbiAgICAgICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxuICAgICAgICovXG4gICAgICBjb25zdCBtYXJrUmVhZHkgPSAoKTogdm9pZCA9PiB7XG4gICAgICAgIGNvbnN0IGF0ID0gbm93KClcbiAgICAgICAgaWYgKCFldmVyUmVhZHkpIHtcbiAgICAgICAgICBldmVyUmVhZHkgPSB0cnVlXG4gICAgICAgICAgbG9nPy5pbmZvKGBPbmVCb3QgXHU0RThCXHU0RUY2XHU4RkRFXHU2M0E1XHU1REYyXHU1RUZBXHU3QUNCXHVGRjFBJHtob3N0T2YodGFyZ2V0LndzVXJsKX1gKVxuICAgICAgICAgIG9wdGlvbnMub25SZWFkeT8uKClcbiAgICAgICAgICByZXR1cm5cbiAgICAgICAgfVxuICAgICAgICBjb25zdCBmcm9tID0gZGlzY29ubmVjdGVkQXRcbiAgICAgICAgaWYgKGZyb20gIT09IG51bGwpIHtcbiAgICAgICAgICBsb2c/LmluZm8oYE9uZUJvdCBcdTRFOEJcdTRFRjZcdThGREVcdTYzQTVcdTVERjJcdTYwNjJcdTU5MERcdUZGMDhcdTY1QURcdTdFQkYgJHtNYXRoLnJvdW5kKChhdCAtIGZyb20pIC8gMTAwMCl9IFx1NzlEMlx1RkYwOWApXG4gICAgICAgICAgb3B0aW9ucy5vblJlY29ubmVjdD8uKHsgZnJvbSwgdG86IGF0IH0pXG4gICAgICAgIH1cbiAgICAgICAgZGlzY29ubmVjdGVkQXQgPSBudWxsXG4gICAgICB9XG5cbiAgICAgIC8qKiBcdTY1MzZcdTVDM0VcdUZGMUFcdTUzRUEgcmVzb2x2ZSBcdTRFMDBcdTZCMjFcdUZGMENcdTUwNUNcdTYzODlcdTVFRkFcdThGREVcdThEODVcdTY1RjZcdTVCOUFcdTY1RjZcdTU2NjhcdTMwMDIgKi9cbiAgICAgIGNvbnN0IGZpbmlzaCA9ICgpOiB2b2lkID0+IHtcbiAgICAgICAgaWYgKHNldHRsZWQpIHJldHVyblxuICAgICAgICBzZXR0bGVkID0gdHJ1ZVxuICAgICAgICBjbGVhclRpbWVvdXQodGltZXIpXG4gICAgICAgIGlmIChjdXJyZW50ID09PSBzb2NrKSBjdXJyZW50ID0gbnVsbFxuICAgICAgICByZXNvbHZlKClcbiAgICAgIH1cblxuICAgICAgLy8gXHU1RUZBXHU4RkRFXHU4RDg1XHU2NUY2XHVGRjFBXHU2M0UxXHU2MjRCXHU0RTBEXHU1QjhDXHU1QzMxXHU2NUFEXHU2Mzg5XHVGRjBDXHU0RUE0XHU3RUQ5IGNsb3NlIFx1NjUzNlx1NUMzRVx1RkYwOFx1OTYzMlx1NkI2Mlx1NTM0QVx1OEZERVx1NjNBNVx1NjI4QVx1NUZBQVx1NzNBRlx1NjMwMlx1NkI3Qlx1RkYwOVxuICAgICAgY29uc3QgdGltZXIgPSBzZXRUaW1lb3V0KCgpID0+IHtcbiAgICAgICAgbG9nPy53YXJuKGBPbmVCb3QgV1MgXHU1RUZBXHU4RkRFXHU4RDg1XHU2NUY2XHVGRjA4JHtjb25uZWN0VGltZW91dE1zfW1zXHVGRjA5XHVGRjBDXHU2NzJDXHU4RjZFXHU2NTNFXHU1RjAzYClcbiAgICAgICAgdHJ5IHtcbiAgICAgICAgICBzb2NrLmNsb3NlKClcbiAgICAgICAgfSBjYXRjaCB7XG4gICAgICAgICAgLy8gXHU1REYyXHU3RUNGXHU2QjdCXHU0RTg2XG4gICAgICAgIH1cbiAgICAgIH0sIGNvbm5lY3RUaW1lb3V0TXMpXG4gICAgICB0aW1lci51bnJlZj8uKClcblxuICAgICAgc29jay5hZGRFdmVudExpc3RlbmVyKCdvcGVuJywgKCkgPT4ge1xuICAgICAgICBjbGVhclRpbWVvdXQodGltZXIpXG4gICAgICAgIG9wZW5lZCA9IHRydWVcbiAgICAgICAgY29ubmVjdGVkID0gdHJ1ZVxuICAgICAgICBjb25zZWN1dGl2ZUZhaWxzID0gMFxuICAgICAgICAvLyBcdTZDQTFcdTkxNEQgZXhwZWN0VWluIFx1NjVGNlx1NjVFMFx1NEVDRVx1NjgzOFx1NUJGOVx1RkYwQ1x1NUVGQVx1OEZERVx1NTM3M1x1ODlDNlx1NEUzQVx1NUMzMVx1N0VFQVx1RkYxQlx1OTE0RFx1NEU4Nlx1NUMzMVx1N0I0OVx1N0IyQ1x1NEUwMFx1Njc2MSBzZWxmX2lkIFx1NUJGOVx1NUY5N1x1NEUwQVx1NzY4NFx1NEU4Qlx1NEVGNlxuICAgICAgICBpZiAodmVyaWZpZWQpIG1hcmtSZWFkeSgpXG4gICAgICB9KVxuXG4gICAgICBzb2NrLmFkZEV2ZW50TGlzdGVuZXIoJ21lc3NhZ2UnLCAoZXZlbnQpID0+IHtcbiAgICAgICAgaWYgKCFvcGVuZWQpIHJldHVyblxuICAgICAgICAvLyBcdTc2N0JcdTVGNTVcdTUzRjdcdTY4MzhcdTVCRjlcdTkwMUFcdThGQzdcdTc2ODRcdTdCMkNcdTRFMDBcdTY3NjFcdTRFOEJcdTRFRjZcdTYyNERcdTg5RTZcdTUzRDFcdTVDMzFcdTdFRUFcdUZGMUJcdTc2N0JcdTk1MTlcdTUzRjdcdUZGMDhcdTY4MzhcdTVCRjlcdTRFMERcdTkwMUFcdThGQzdcdUZGMDlcdTU3MjggaGFuZGxlTWVzc2FnZSBcdTkxQ0NcdTY1QURcdTVGMDBcbiAgICAgICAgaWYgKGhhbmRsZU1lc3NhZ2UoZXZlbnQuZGF0YSkgJiYgIXZlcmlmaWVkKSB7XG4gICAgICAgICAgdmVyaWZpZWQgPSB0cnVlXG4gICAgICAgICAgbWFya1JlYWR5KClcbiAgICAgICAgfVxuICAgICAgfSlcblxuICAgICAgc29jay5hZGRFdmVudExpc3RlbmVyKCdlcnJvcicsICgpID0+IHtcbiAgICAgICAgaWYgKG9wZW5lZCkgcmV0dXJuXG4gICAgICAgIGxvZz8ud2FybihgT25lQm90IFdTIFx1OEZERVx1NEUwRFx1NEUwQVx1RkYxQSR7aG9zdE9mKHRhcmdldC53c1VybCl9XHVGRjA4XHU0RTBCXHU0RTAwXHU4RjZFXHU4MUVBXHU1MkE4XHU5MUNEXHU4QkQ1XHVGRjA5YClcbiAgICAgICAgLy8gXHU2M0UxXHU2MjRCXHU4OEFCXHU2MkQyXHVGRjA4dG9rZW4gXHU0RTBEXHU1QkY5XHVGRjA5XHU2NUY2XHU2NzA5XHU3Njg0XHU1QjlFXHU3M0IwXHU1M0VBXHU1M0QxIGVycm9yIFx1NEUwRFx1NTNEMSBjbG9zZVx1RkYxQVxuICAgICAgICAvLyBcdTRFM0JcdTUyQThcdTY1MzZcdTVDM0VcdUZGMENcdThCQTlcdTRFM0JcdTVGQUFcdTczQUZcdTcxNjdcdTVFMzhcdTkwMDBcdTkwN0ZcdTkxQ0RcdThCRDVcdUZGMENcdTUyMkJcdTU3MjhcdThGRDlcdTY3NjFcdTZCN0JcdThGREVcdTYzQTVcdTRFMEFcdTVFNzJcdTdCNDlcbiAgICAgICAgdHJ5IHtcbiAgICAgICAgICBzb2NrLmNsb3NlKClcbiAgICAgICAgfSBjYXRjaCB7XG4gICAgICAgICAgLy8gXHU1REYyXHU3RUNGXHU2QjdCXHU0RTg2XG4gICAgICAgIH1cbiAgICAgICAgZmluaXNoKClcbiAgICAgIH0pXG5cbiAgICAgIHNvY2suYWRkRXZlbnRMaXN0ZW5lcignY2xvc2UnLCAoKSA9PiB7XG4gICAgICAgIGlmIChvcGVuZWQpIHtcbiAgICAgICAgICBvcGVuZWQgPSBmYWxzZVxuICAgICAgICAgIGNvbm5lY3RlZCA9IGZhbHNlXG4gICAgICAgICAgZGlzY29ubmVjdGVkQXQgPSBub3coKVxuICAgICAgICB9IGVsc2Uge1xuICAgICAgICAgIGNvbnNlY3V0aXZlRmFpbHMgKz0gMVxuICAgICAgICB9XG4gICAgICAgIGZpbmlzaCgpXG4gICAgICB9KVxuXG4gICAgICAvLyBcdTUwNUNcdTY3M0FcdTUxNUNcdTVFOTVcdUZGMUFcdTY3RDBcdTRFOUJcdTU5MzFcdThEMjVcdThERUZcdTVGODRcdUZGMDhcdTYzRTFcdTYyNEJcdTg4QUJcdTYyRDJcdTU0MEVcdThGREVcdTYzQTVcdTg4QUJcdTYzOTBcdTY1QURcdUZGMDlcdTRFMERcdTRGRERcdThCQzFcdTg5RTZcdTUzRDEgY2xvc2VcdUZGMENcbiAgICAgIC8vIFx1N0I0OVx1NUI4M1x1NUMzMVx1N0I0OVx1NjIxMFx1NEU4Nlx1NjMwMlx1NkI3Qlx1MjAxNFx1MjAxNHN0b3AgXHU2NUY2XHU0RTNCXHU1MkE4XHU2NTM2XHU1QzNFXHVGRjBDXHU4QkE5XHU0RTNCXHU1RkFBXHU3M0FGXHU4MEZEXHU5MDAwXHU1MUZBXG4gICAgICB2b2lkIHN0b3BTaWduYWwudGhlbigoKSA9PiB7XG4gICAgICAgIHRyeSB7XG4gICAgICAgICAgc29jay5jbG9zZSgpXG4gICAgICAgIH0gY2F0Y2gge1xuICAgICAgICAgIC8vIFx1NURGMlx1NjVBRFx1NUYwMFxuICAgICAgICB9XG4gICAgICAgIGZpbmlzaCgpXG4gICAgICB9KVxuICAgIH0pXG4gIH1cblxuICAvKipcbiAgICogXHU0RTNCXHU1RkFBXHU3M0FGXHVGRjFBXHU4QkZCXHU1NzMwXHU1NzQwIFx1MjE5MiBcdThGREUgXHUyMTkyIFx1N0I0OVx1NUI4M1x1NjVBRCBcdTIxOTIgXHU5MDAwXHU5MDdGIFx1MjE5MiBcdTUxOERcdTY3NjVcdTMwMDJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXG4gICAqL1xuICBhc3luYyBmdW5jdGlvbiBsb29wKG1ha2U6IFNvY2tldEZhY3RvcnkpOiBQcm9taXNlPHZvaWQ+IHtcbiAgICB3aGlsZSAoIXN0b3BwZWQpIHtcbiAgICAgIGNvbnN0IHRhcmdldCA9IG9wdGlvbnMuZW5kcG9pbnQoKVxuICAgICAgaWYgKCF0YXJnZXQud3NVcmwpIHtcbiAgICAgICAgaWYgKCF3YXJuZWROb1VybCkge1xuICAgICAgICAgIHdhcm5lZE5vVXJsID0gdHJ1ZVxuICAgICAgICAgIGxvZz8ud2FybignU25vd0x1bWEgXHU5MTREXHU3RjZFXHU5MUNDXHU2Q0ExXHU4QkZCXHU1MjMwIE9uZUJvdCBXUyBcdTU3MzBcdTU3NDBcdUZGMUFcdTY2ODJcdTY1RjZcdTY1MzZcdTRFMERcdTUyMzBcdTVCOUVcdTY1RjZcdTRFOEJcdTRFRjZcdUZGMENcdTkxNERcdTdGNkVcdTY1MzlcdTU5N0RcdTU0MEVcdTRGMUFcdTgxRUFcdTUyQThcdTYzQTVcdTRFMEEnKVxuICAgICAgICB9XG4gICAgICAgIGF3YWl0IHdhaXRPclN0b3AocHJvYmVNcylcbiAgICAgICAgY29udGludWVcbiAgICAgIH1cbiAgICAgIHdhcm5lZE5vVXJsID0gZmFsc2VcbiAgICAgIGF0dGVtcHRzICs9IDFcbiAgICAgIGF3YWl0IGNvbm5lY3RPbmNlKG1ha2UsIHRhcmdldClcbiAgICAgIGlmIChzdG9wcGVkKSBicmVha1xuICAgICAgY29uc3QgYmFja29mZiA9IE1hdGgubWluKHJldHJ5TWF4TXMsIHJldHJ5QmFzZU1zICogMiAqKiBNYXRoLm1pbihjb25zZWN1dGl2ZUZhaWxzLCAzMCkpXG4gICAgICBhd2FpdCB3YWl0T3JTdG9wKGJhY2tvZmYpXG4gICAgfVxuICB9XG5cbiAgcmV0dXJuIHtcbiAgICBzdGFydCgpOiB2b2lkIHtcbiAgICAgIGlmIChzdGFydGVkKSByZXR1cm5cbiAgICAgIHN0YXJ0ZWQgPSB0cnVlXG4gICAgICBpZiAoZmFjdG9yeSA9PT0gbnVsbCkge1xuICAgICAgICBsb2c/LmVycm9yKCdcdTVGNTNcdTUyNEQgTm9kZSBcdTZDQTFcdTY3MDkgV2ViU29ja2V0IFx1NTE2OFx1NUM0MFx1NUJGOVx1OEM2MVx1RkYwQ09uZUJvdCBcdTRFOEJcdTRFRjZcdTYzQTVcdTUxNjVcdTRFMERcdTUzRUZcdTc1MjhcdUZGMDhcdTk3MDBcdTg5ODEgTm9kZSBcdTIyNjUgMjJcdUZGMDknKVxuICAgICAgICByZXR1cm5cbiAgICAgIH1cbiAgICAgIGxvb3BEb25lID0gbG9vcChmYWN0b3J5KVxuICAgIH0sXG5cbiAgICBhc3luYyBzdG9wKCk6IFByb21pc2U8dm9pZD4ge1xuICAgICAgc3RvcHBlZCA9IHRydWVcbiAgICAgIHJlbGVhc2UoKVxuICAgICAgdHJ5IHtcbiAgICAgICAgY3VycmVudD8uY2xvc2UoKVxuICAgICAgfSBjYXRjaCB7XG4gICAgICAgIC8vIFx1NURGMlx1NjVBRFx1NUYwMFxuICAgICAgfVxuICAgICAgYXdhaXQgbG9vcERvbmVcbiAgICB9LFxuXG4gICAgc3RhdGUoKTogeyBjb25uZWN0ZWQ6IGJvb2xlYW47IGF0dGVtcHRzOiBudW1iZXIgfSB7XG4gICAgICByZXR1cm4geyBjb25uZWN0ZWQsIGF0dGVtcHRzIH1cbiAgICB9LFxuICB9XG59XG4iLCAiLy8gTHVtYSBcdTAwQjcgXHU0RjFBXHU4QkREXHU4QkZCXHU1MTk5XHU2NzQzXHU5NjUwXHVGRjA4XHU2NzJDXHU1QzQyXHU0RTBEXHU0RjlEXHU4RDU2XHU0RUZCXHU0RjU1IERTSCAvIE9uZUJvdCBcdTRFRTNcdTc4MDFcdUZGMDlcbi8vXG4vLyBcdThCQkVcdThCQTFcdTg5QzFcdTMwMEFRUSBcdTZEODhcdTYwNkZcdTYzQTVcdTY1MzZcdTRFMEVcdTVCNThcdTUwQThcdTY3M0FcdTUyMzZcdTMwMEJcdTAwQTdcdTRFOENcdUZGMUFcdTZCQ0ZcdTRFMkFcdTRGMUFcdThCRERcdTRFMjRcdTRFMkFcdTcyRUNcdTdBQ0JcdTVGMDBcdTUxNzNcdUZGMENcbi8vICAgXHU4QkZCXHU2NzQzXHU5NjUwID0gXHU1MTQxXHU4QkI4XHU2M0E1XHU2NTM2XHUzMDAxXHU1QjU4XHU1MEE4XHUzMDAxXHU2RDg4XHU4RDM5XHU4QkU1XHU0RjFBXHU4QkREXHU3Njg0XHU2RDg4XHU2MDZGXHVGRjA4XHU0RThCXHU0RUY2XHU1MTY1XHU1M0UzXHU3QjJDXHU0RTAwXHU5MDUzXHU5NUY4XHVGRjBDXHU3QkExXHU1MjMwXHU4NDNEXHU3NkQ4XHVGRjA5XHVGRjFCXG4vLyAgIFx1NTE5OVx1Njc0M1x1OTY1MCA9IFx1NTE0MVx1OEJCOFx1NTQxMVx1OEJFNVx1NEYxQVx1OEJERFx1NTNEMVx1OTAwMVx1NEVGQlx1NEY1NVx1NTE4NVx1NUJCOVx1RkYwOFx1NjI5NVx1OTAxMlx1NUM0Mlx1NTUyRlx1NEUwMFx1NTFGQVx1NTNFM1x1NjhDMFx1NjdFNVx1RkYwOVx1MzAwMlxuLy9cbi8vIFx1NEUwOVx1Njc2MVx1Nzg2Q1x1ODlDNFx1NTIxOVx1RkYxQVxuLy8gICAxLiBcdTRFM0JcdTRFQkFcdTc5QzFcdTgwNEFcdTYwNTJcdTRFM0FcdThCRkIgKyBcdTUxOTlcdUZGMENcdTc1MzFcdTRFRTNcdTc4MDFcdTc3RURcdThERUZcdTRGRERcdThCQzFcdUZGMENcdTRFMERcdTUxOTlcdThGREIgYWNjZXNzLmpzb25cdUZGMDhcdTk2OTBcdTc5QzFcdTk3NjJcdTY3MDBcdTVDMEZcdUZGMDlcdUZGMUJcbi8vICAgMi4gXHU2NzQzXHU5NjUwXHU0RTAwXHU1RjhCXHU2N0U1XHU1MTg1XHU1QjU4XHU3MEVEXHU4ODY4XHVGRjBDXHU2QkNGXHU2QjIxXHU3M0IwXHU2N0U1XHU1RjUzXHU0RTBCXHU1MDNDXHVGRjBDXHU0RTBEXHU3RjEzXHU1QjU4XHU1MjI0XHU1QjlBXHU3RUQzXHU2NzlDXHVGRjA4XHU2NEE0XHU5NTAwXHU3QUNCXHU1MzczXHU3NTFGXHU2NTQ4XHVGRjA5XHVGRjFCXG4vLyAgIDMuIFx1NTNFQVx1NjcwOSBmYWxzZSBcdTIxOTIgdHJ1ZSAvIHRydWUgXHUyMTkyIGZhbHNlIFx1NjI0RFx1N0I5N1x1NTNEOFx1NjZGNFx1RkYwQ1x1OTFDRFx1NTkwRFx1NjM4OFx1NEU4OFx1NEUwRFx1OTFDRFx1NTE5OVx1NjU4N1x1NEVGNlx1MzAwMlxuXG5pbXBvcnQgeyBleGlzdHNTeW5jIH0gZnJvbSAnbm9kZTpmcydcbmltcG9ydCB7IGpvaW4gfSBmcm9tICdub2RlOnBhdGgnXG5cbmltcG9ydCB0eXBlIHsgTG9nU2luayB9IGZyb20gJy4uL2NvcmUvbG9nZ2VyLmpzJ1xuaW1wb3J0IHsgZGF0YURpciBhcyBsdW1hRGF0YURpciwgcmVhZEpzb24sIHdyaXRlSnNvbiB9IGZyb20gJy4uL2NvcmUvc3RvcmUuanMnXG5cbi8qKiBcdTRFMDBcdTRFMkFcdTRGMUFcdThCRERcdTc2ODRcdTY3NDNcdTk2NTBcdThCQjBcdTVGNTVcdUZGMDhhY2Nlc3MuanNvbiBcdTc2ODRcdTRFMDBcdTY4M0NcdUZGMDlcdTMwMDIgKi9cbmV4cG9ydCBpbnRlcmZhY2UgQ2hhdFBlcm1zIHtcbiAgLyoqIFx1OEJGQlx1Njc0M1x1OTY1MFx1RkYxQVx1NTE0MVx1OEJCOFx1NjNBNVx1NjUzNlx1MzAwMVx1NUI1OFx1NTBBOFx1MzAwMVx1NkQ4OFx1OEQzOVx1OEJFNVx1NEYxQVx1OEJERFx1NzY4NFx1NkQ4OFx1NjA2Rlx1MzAwMiAqL1xuICByZWFkOiBib29sZWFuXG4gIC8qKiBcdTUxOTlcdTY3NDNcdTk2NTBcdUZGMUFcdTUxNDFcdThCQjhcdTU0MTFcdThCRTVcdTRGMUFcdThCRERcdTUzRDFcdTkwMDFcdTRFRkJcdTRGNTVcdTUxODVcdTVCQjlcdTMwMDIgKi9cbiAgd3JpdGU6IGJvb2xlYW5cbiAgLyoqIFx1OEJGQlx1Njc0M1x1OTY1MFx1NjM4OFx1NEU4OFx1NjVGNlx1NTIzQlx1RkYwOG1zXHVGRjA5XHVGRjBDXHU1Mzg2XHU1M0YyXHU1NkRFXHU4ODY1XHU3Njg0XHU4RDc3XHU3MEI5XHU1MjI0XHU1QjlBXHU3NTI4XHVGRjFCXHU0RUNFXHU2NzJBXHU2Mzg4XHU0RTg4XHU0RTNBIG51bGxcdTMwMDIgKi9cbiAgcmVhZEdyYW50ZWRBdDogbnVtYmVyIHwgbnVsbFxuICAvKiogXHU1MTk5XHU2NzQzXHU5NjUwXHU2Mzg4XHU0RTg4XHU2NUY2XHU1MjNCXHVGRjA4bXNcdUZGMDlcdTMwMDIgKi9cbiAgd3JpdGVHcmFudGVkQXQ6IG51bWJlciB8IG51bGxcbiAgLyoqIFx1OEJGQlx1Njc0M1x1OTY1MFx1NjRBNFx1OTUwMFx1NjVGNlx1NTIzQlx1RkYwOG1zXHVGRjA5XHVGRjBDXHU3NTI4XHU2NzY1XHU4OUUzXHU5MUNBXHUzMDBDXHU4RkQ5XHU2QkI1XHU2NUY2XHU5NUY0XHU0RTNBXHU0RUMwXHU0RTQ4XHU2Q0ExXHU2NzA5XHU4QkU1XHU0RjFBXHU4QkREXHU3Njg0XHU2RDg4XHU2MDZGXHUzMDBEXHUzMDAyICovXG4gIHJldm9rZWRSZWFkQXQ6IG51bWJlciB8IG51bGxcbiAgLyoqIFx1NTE5OVx1Njc0M1x1OTY1MFx1NjRBNFx1OTUwMFx1NjVGNlx1NTIzQlx1RkYwOG1zXHVGRjA5XHUzMDAyICovXG4gIHJldm9rZWRXcml0ZUF0OiBudW1iZXIgfCBudWxsXG59XG5cbi8qKiBcdTY3NDNcdTk2NTBcdTUxRkFcdTUzRTNcdUZGMUFcdTRFOEJcdTRFRjZcdTUxNjVcdTUzRTNcdTRFMEVcdTYyOTVcdTkwMTJcdTVDNDJcdTUzRUFcdTc1MjhcdThGRDlcdTUxRTBcdTRFMkFcdTY1QjlcdTZDRDVcdUZGMENcdTRFMERcdTc4QjBcdTVCNThcdTUwQThcdTdFQzZcdTgyODJcdTMwMDIgKi9cbmV4cG9ydCBpbnRlcmZhY2UgQWNjZXNzU3RvcmUge1xuICAvKiogXHU4QkU1XHU0RjFBXHU4QkREXHU3M0IwXHU1NzI4XHU4MEZEXHU0RTBEXHU4MEZEXHU4QkZCXHVGRjA4XHU0RTNCXHU0RUJBXHU3OUMxXHU4MDRBXHU2MDUyXHU0RTNBIHRydWVcdUZGMDlcdTMwMDIgKi9cbiAgY2FuUmVhZChjaGF0SWQ6IHN0cmluZyk6IGJvb2xlYW5cbiAgLyoqIFx1OEJFNVx1NEYxQVx1OEJERFx1NzNCMFx1NTcyOFx1ODBGRFx1NEUwRFx1ODBGRFx1NTE5OVx1RkYwOFx1NEUzQlx1NEVCQVx1NzlDMVx1ODA0QVx1NjA1Mlx1NEUzQSB0cnVlXHVGRjA5XHUzMDAyICovXG4gIGNhbldyaXRlKGNoYXRJZDogc3RyaW5nKTogYm9vbGVhblxuICAvKiogXHU2Mzg4XHU0RTg4XHU4QkZCXHU2NzQzXHU5NjUwXHVGRjFCXHU4RkQ0XHU1NkRFXHU2NjJGXHU1NDI2XHU3NzFGXHU3Njg0XHU1M0QxXHU3NTFGXHU0RTg2IGZhbHNlIFx1MjE5MiB0cnVlXHVGRjA4XHU1NkRFXHU4ODY1XHU5NjFGXHU1MjE3XHU5NzYwXHU1QjgzXHU4OUU2XHU1M0QxXHVGRjA5XHUzMDAyICovXG4gIGdyYW50UmVhZChjaGF0SWQ6IHN0cmluZyk6IHsgY2hhbmdlZDogYm9vbGVhbiB9XG4gIC8qKiBcdTY0QTRcdTk1MDBcdThCRkJcdTY3NDNcdTk2NTBcdUZGMDhcdTVERjJcdTVCNThcdTY1NzBcdTYzNkVcdTRGRERcdTc1NTlcdUZGMENcdTUzRUFcdTY2MkZcdTUwNUNcdTZCNjJcdTYzQTVcdTY1MzZcdTRFMEVcdTZEODhcdThEMzlcdUZGMDlcdTMwMDIgKi9cbiAgcmV2b2tlUmVhZChjaGF0SWQ6IHN0cmluZyk6IHsgY2hhbmdlZDogYm9vbGVhbiB9XG4gIC8qKiBcdTYzODhcdTRFODhcdTUxOTlcdTY3NDNcdTk2NTBcdTMwMDIgKi9cbiAgZ3JhbnRXcml0ZShjaGF0SWQ6IHN0cmluZyk6IHsgY2hhbmdlZDogYm9vbGVhbiB9XG4gIC8qKiBcdTY0QTRcdTk1MDBcdTUxOTlcdTY3NDNcdTk2NTBcdUZGMDhcdTdBQ0JcdTUzNzNcdTc1MUZcdTY1NDhcdUZGMENcdTYyOTVcdTkwMTJcdTVDNDJcdTRFMEJcdTZCMjFcdTY4QzBcdTY3RTVcdTVDMzFcdTYyRDJcdUZGMDlcdTMwMDIgKi9cbiAgcmV2b2tlV3JpdGUoY2hhdElkOiBzdHJpbmcpOiB7IGNoYW5nZWQ6IGJvb2xlYW4gfVxuICAvKiogXHU1MjE3XHU1MUZBXHU2MjQwXHU2NzA5XHU4NDNEXHU4RkM3XHU3NkQ4XHU3Njg0XHU0RjFBXHU4QkREXHU2NzQzXHU5NjUwXHVGRjA4XHU0RTBEXHU1NDJCXHU0RTNCXHU0RUJBXHU3OUMxXHU4MDRBXHVGRjA5XHVGRjBDXHU2MzA5IGNoYXRJZCBcdTYzOTJcdTVFOEZcdTMwMDIgKi9cbiAgbGlzdCgpOiBBcnJheTx7IGNoYXRJZDogc3RyaW5nIH0gJiBDaGF0UGVybXM+XG4gIC8qKiBcdTRFM0JcdTRFQkFcdTc5QzFcdTgwNEFcdTc2ODRcdTRGMUFcdThCREQgaWRcdUZGMDhcdTVGNjJcdTU5ODIgcHJpdmF0ZToxMDAwMVx1RkYwOVx1RkYxQlx1NkNBMVx1OTE0RFx1NEUzQlx1NEVCQVx1NTNGN1x1NjVGNlx1NEUzQVx1N0E3QVx1NEUzMlx1MzAwMiAqL1xuICBvd25lckNoYXRJZCgpOiBzdHJpbmdcbn1cblxuLyoqIFx1NTIxQlx1NUVGQVx1Njc0M1x1OTY1MFx1ODg2OFx1NjI0MFx1OTcwMFx1NzY4NFx1NEY5RFx1OEQ1Nlx1MzAwMiAqL1xuZXhwb3J0IGludGVyZmFjZSBBY2Nlc3NPcHRpb25zIHtcbiAgLyoqIFx1NjU3MFx1NjM2RVx1NzZFRVx1NUY1NVx1RkYxQlx1NEUwRFx1NEYyMFx1NTIxOVx1NzUyOCBzdG9yZS50cyBcdTc2ODQgZGF0YURpcigpXHVGRjA4XHU1M0Q3IExVTUFfREFUQV9ESVIgXHU1RjcxXHU1NENEXHVGRjA5XHUzMDAyICovXG4gIGRhdGFEaXI/OiBzdHJpbmdcbiAgLyoqIFx1NEUzQlx1NEVCQSBRUSBcdTUzRjdcdUZGMDhcdTY3NjVcdTgxRUFcdTkxNERcdTdGNkVcdUZGMDlcdUZGMUJcdTRFM0FcdTdBN0FcdTY1RjZcdTRFMERcdTUwNUFcdTMwMENcdTRFM0JcdTRFQkFcdTc5QzFcdTgwNEFcdTYwNTJcdThCRkJcdTUxOTlcdTMwMERcdTc3RURcdThERUZcdTMwMDJcbiAgICogIFx1NEYyMFx1NTFGRFx1NjU3MFx1NjVGNlx1NkJDRlx1NkIyMVx1NzNCMFx1NTNENlx1RkYwOFx1OTc2Mlx1Njc3Rlx1NjUzOVx1NTNGN1x1NTQwRVx1N0FDQlx1NTM3M1x1NzUxRlx1NjU0OFx1RkYwQ1x1NEUwRSBQb2xpY3kgXHU3MEVEXHU3NTFGXHU2NTQ4XHU1M0UzXHU1Rjg0XHU0RTAwXHU4MUY0XHVGRjA5XHUzMDAyICovXG4gIG93bmVyVWluOiBzdHJpbmcgfCAoKCkgPT4gc3RyaW5nKVxuICAvKiogXHU1M0Q2XHU1RjUzXHU1MjREXHU2NUY2XHU1MjNCXHVGRjBDXHU5RUQ4XHU4QkE0IERhdGUubm93XHVGRjFCXHU2RDRCXHU4QkQ1XHU2Q0U4XHU1MTY1XHU1MDQ3XHU2NUY2XHU5NDlGXHUzMDAyICovXG4gIG5vdz86ICgpID0+IG51bWJlclxuICAvKiogXHU2NUU1XHU1RkQ3XHU1MUZBXHU1M0UzXHVGRjFCYWNjZXNzLmpzb24gXHU1NzRGXHU2Mzg5XHU2NUY2XHU1NzI4XHU4RkQ5XHU5MUNDXHU1NDRBXHU4QjY2XHUzMDAyICovXG4gIGxvZz86IExvZ1Npbmtcbn1cblxuLyoqIFx1NjU4N1x1NEVGNlx1NTQwRFx1RkYxQVx1Njc0M1x1OTY1MFx1ODQzRFx1NTcyOFx1NjU3MFx1NjM2RVx1NzZFRVx1NUY1NVx1NEUwQlx1NzY4NCBhY2Nlc3MuanNvblx1MzAwMiAqL1xuY29uc3QgQUNDRVNTX0ZJTEUgPSAnYWNjZXNzLmpzb24nXG5cbi8qKiBcdTY1ODdcdTRFRjZcdTUxODVcdTVCQjlcdTVGNjJcdTcyQjZcdUZGMUFcdTUzRUFcdTY3MDkgY2hhdHMgXHU0RTAwXHU1QzQyXHVGRjBDaWQgXHU1RjYyXHU1OTgyICdncm91cDoxMjMnIC8gJ3ByaXZhdGU6Nzg5J1x1MzAwMiAqL1xuaW50ZXJmYWNlIEFjY2Vzc0ZpbGUge1xuICBjaGF0czogUmVjb3JkPHN0cmluZywgdW5rbm93bj5cbn1cblxuLyoqXG4gKiBcdTkwMjBcdTRFMDBcdTRFRkRcdTdBN0FcdTY3NDNcdTk2NTBcdUZGMUFcdThCRkJcdTUxOTlcdTkwRkRcdTUxNzNcdTMwMDFcdTU2REJcdTRFMkFcdTY1RjZcdTUyM0JcdTkwRkRcdTdBN0FcdTMwMDJcbiAqIEByZXR1cm5zIFx1NjVCMFx1NzY4NFx1Njc0M1x1OTY1MFx1NUJGOVx1OEM2MVx1RkYwOFx1NkJDRlx1NkIyMVx1OEMwM1x1NzUyOFx1OTBGRFx1NjYyRlx1NjVCMFx1NUI5RVx1NEY4Qlx1RkYwQ1x1OTA3Rlx1NTE0RFx1NTE3MVx1NEVBQlx1NUYxNVx1NzUyOFx1RkYwOVx1MzAwMlxuICovXG5mdW5jdGlvbiBlbXB0eVBlcm1zKCk6IENoYXRQZXJtcyB7XG4gIHJldHVybiB7XG4gICAgcmVhZDogZmFsc2UsXG4gICAgd3JpdGU6IGZhbHNlLFxuICAgIHJlYWRHcmFudGVkQXQ6IG51bGwsXG4gICAgd3JpdGVHcmFudGVkQXQ6IG51bGwsXG4gICAgcmV2b2tlZFJlYWRBdDogbnVsbCxcbiAgICByZXZva2VkV3JpdGVBdDogbnVsbCxcbiAgfVxufVxuXG4vKipcbiAqIFx1NjI4QVx1NjcyQVx1NzdFNVx1NTAzQ1x1NjUzNlx1N0E4NFx1NjIxMFx1NkJFQlx1NzlEMlx1NjVGNlx1OTVGNFx1NjIzM1x1RkYwOFx1NTNFQVx1OEJBNFx1NjcwOVx1OTY1MFx1NjU3MFx1NUI1N1x1RkYwQ1x1NTE3Nlx1NEY1OVx1NUY1MyBudWxsXHVGRjA5XHUzMDAyXG4gKiBAcGFyYW0gdmFsdWUgXHU2NTg3XHU0RUY2XHU5MUNDXHU4QkZCXHU1MjMwXHU3Njg0XHU1MzlGXHU1OUNCXHU1MDNDXHUzMDAyXG4gKiBAcmV0dXJucyBcdTUzRUZcdTc1MjhcdTc2ODRcdTY1RjZcdTk1RjRcdTYyMzNcdTYyMTYgbnVsbFx1MzAwMlxuICovXG5mdW5jdGlvbiBhc1RpbWUodmFsdWU6IHVua25vd24pOiBudW1iZXIgfCBudWxsIHtcbiAgcmV0dXJuIHR5cGVvZiB2YWx1ZSA9PT0gJ251bWJlcicgJiYgTnVtYmVyLmlzRmluaXRlKHZhbHVlKSA/IHZhbHVlIDogbnVsbFxufVxuXG4vKipcbiAqIFx1NjI4QVx1NjU4N1x1NEVGNlx1OTFDQ1x1NzY4NFx1NEUwMFx1NjgzQ1x1NjUzNlx1N0E4NFx1NjIxMCBDaGF0UGVybXNcdUZGMENcdTVCNTdcdTZCQjVcdTdDN0JcdTU3OEJcdTRFMERcdTVCRjlcdTRFMDBcdTVGOEJcdTYzMDlcdTlFRDhcdThCQTRcdTUwM0NcdTMwMDJcbiAqIEBwYXJhbSByYXcgYWNjZXNzLmpzb24gXHU5MUNDXHU1MzU1XHU0RTJBXHU0RjFBXHU4QkREXHU3Njg0XHU1MzlGXHU1OUNCXHU1MDNDXHUzMDAyXG4gKiBAcmV0dXJucyBcdTY1MzZcdTdBODRcdTU0MEVcdTc2ODRcdTY3NDNcdTk2NTBcdTMwMDJcbiAqL1xuZnVuY3Rpb24gbm9ybWFsaXplUGVybXMocmF3OiB1bmtub3duKTogQ2hhdFBlcm1zIHtcbiAgY29uc3Qgc3JjID0gKHJhdyAmJiB0eXBlb2YgcmF3ID09PSAnb2JqZWN0JyA/IHJhdyA6IHt9KSBhcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPlxuICByZXR1cm4ge1xuICAgIHJlYWQ6IHNyYy5yZWFkID09PSB0cnVlLFxuICAgIHdyaXRlOiBzcmMud3JpdGUgPT09IHRydWUsXG4gICAgcmVhZEdyYW50ZWRBdDogYXNUaW1lKHNyYy5yZWFkR3JhbnRlZEF0KSxcbiAgICB3cml0ZUdyYW50ZWRBdDogYXNUaW1lKHNyYy53cml0ZUdyYW50ZWRBdCksXG4gICAgcmV2b2tlZFJlYWRBdDogYXNUaW1lKHNyYy5yZXZva2VkUmVhZEF0KSxcbiAgICByZXZva2VkV3JpdGVBdDogYXNUaW1lKHNyYy5yZXZva2VkV3JpdGVBdCksXG4gIH1cbn1cblxuLyoqXG4gKiBcdTUyMUJcdTVFRkFcdTY3NDNcdTk2NTBcdTg4NjhcdUZGMUFcdTU0MkZcdTUyQThcdTY1RjZcdThGN0RcdTUxNjUgYWNjZXNzLmpzb24gXHU1RUZBXHU1MTg1XHU1QjU4XHU3MEVEXHU4ODY4XHVGRjBDXHU0RTRCXHU1NDBFXHU2QkNGXHU2QjIxXHU1M0Q4XHU2NkY0XHU1MjM3XHU3MEVEXHU4ODY4ICsgXHU1MzlGXHU1QjUwXHU4NDNEXHU3NkQ4XHUzMDAyXG4gKiBAcGFyYW0gb3B0aW9ucyBcdTg5QzEgQWNjZXNzT3B0aW9uc1x1MzAwMlxuICogQHJldHVybnMgXHU2NzQzXHU5NjUwXHU1MUZBXHU1M0UzXHUzMDAyXG4gKi9cbmV4cG9ydCBmdW5jdGlvbiBjcmVhdGVBY2Nlc3NTdG9yZShvcHRpb25zOiBBY2Nlc3NPcHRpb25zKTogQWNjZXNzU3RvcmUge1xuICBjb25zdCBmaWxlID0gam9pbihvcHRpb25zLmRhdGFEaXIgPz8gbHVtYURhdGFEaXIoKSwgQUNDRVNTX0ZJTEUpXG4gIGNvbnN0IG5vdyA9IG9wdGlvbnMubm93ID8/IERhdGUubm93XG4gIGNvbnN0IGxvZyA9IG9wdGlvbnMubG9nXG5cbiAgLyoqXG4gICAqIFx1NzNCMFx1NTNENlx1NEUzQlx1NEVCQVx1NzlDMVx1ODA0QVx1NzY4NFx1NEYxQVx1OEJERCBpZFx1RkYwOFx1OTE0RFx1N0Y2RVx1NjUzOVx1NTNGN1x1NTQwRVx1N0FDQlx1NTM3M1x1OERERlx1OTY4Rlx1RkYwQ1x1NEUwRFx1N0YxM1x1NUI1OFx1RkYwOVx1MzAwMlxuICAgKiBAcmV0dXJucyBcdTVGNjJcdTU5ODIgcHJpdmF0ZToxMDAwMVx1RkYxQlx1NkNBMVx1OTE0RFx1NEUzQlx1NEVCQVx1NTNGN1x1NjVGNlx1NEUzQVx1N0E3QVx1NEUzMlx1MzAwMlxuICAgKi9cbiAgZnVuY3Rpb24gY3VycmVudE93bmVySWQoKTogc3RyaW5nIHtcbiAgICBjb25zdCB1aW4gPSB0eXBlb2Ygb3B0aW9ucy5vd25lclVpbiA9PT0gJ2Z1bmN0aW9uJyA/IG9wdGlvbnMub3duZXJVaW4oKSA6IG9wdGlvbnMub3duZXJVaW5cbiAgICByZXR1cm4gdWluID8gYHByaXZhdGU6JHt1aW59YCA6ICcnXG4gIH1cblxuICAvKiogXHU1MTg1XHU1QjU4XHU3MEVEXHU4ODY4XHVGRjFBXHU0RThCXHU0RUY2XHU1MTY1XHU1M0UzXHU2QkNGXHU2NzYxXHU2RDg4XHU2MDZGXHU5MEZEXHU4OTgxXHU2N0U1XHVGRjBDXHU2MjQwXHU0RUU1XHU1M0VBXHU2N0U1XHU4RkQ5XHU5MUNDXHUzMDAxXHU0RTBEXHU2N0U1XHU3OEMxXHU3NkQ4XHUzMDAyICovXG4gIGNvbnN0IHRhYmxlID0gbmV3IE1hcDxzdHJpbmcsIENoYXRQZXJtcz4oKVxuXG4gIC8qKiByZWFkSnNvbiBcdTc2ODQgZmFsbGJhY2sgXHU3NTI4XHU0RTAwXHU0RTJBXHU1NkZBXHU1QjlBXHU1QkY5XHU4QzYxXHVGRjBDXHU5NzYwXHU1RjE1XHU3NTI4XHU3NkY4XHU3QjQ5XHU1MjI0XHU2NUFEXHUzMDBDXHU2NTg3XHU0RUY2XHU1NzI4XHU0RjQ2XHU4QkZCXHU0RTBEXHU1MUZBXHU2NzY1XHUzMDBEXHUzMDAyICovXG4gIGNvbnN0IGZhbGxiYWNrOiBBY2Nlc3NGaWxlID0geyBjaGF0czoge30gfVxuICBjb25zdCByYXcgPSByZWFkSnNvbjxBY2Nlc3NGaWxlPihmaWxlLCBmYWxsYmFjaylcbiAgaWYgKHJhdyA9PT0gZmFsbGJhY2sgJiYgZXhpc3RzU3luYyhmaWxlKSkge1xuICAgIGxvZz8ud2FybihgYWNjZXNzLmpzb24gXHU4QkZCXHU1M0Q2XHU1OTMxXHU4RDI1XHVGRjBDXHU1REYyXHU2MzA5XHUzMDBDXHU1MTY4XHU5MEU4XHU2NzJBXHU2Mzg4XHU2NzQzXHUzMDBEXHU1OTA0XHU3NDA2XHVGRjFBJHtmaWxlfWApXG4gIH1cbiAgY29uc3QgY2hhdHMgPSByYXcgJiYgdHlwZW9mIHJhdy5jaGF0cyA9PT0gJ29iamVjdCcgJiYgcmF3LmNoYXRzICE9PSBudWxsID8gcmF3LmNoYXRzIDoge31cbiAgZm9yIChjb25zdCBbY2hhdElkLCB2YWx1ZV0gb2YgT2JqZWN0LmVudHJpZXMoY2hhdHMpKSB0YWJsZS5zZXQoY2hhdElkLCBub3JtYWxpemVQZXJtcyh2YWx1ZSkpXG5cbiAgLyoqXG4gICAqIFx1NTIyNFx1NjVBRFx1NjYyRlx1NEUwRFx1NjYyRlx1NEUzQlx1NEVCQVx1NzlDMVx1ODA0QVx1RkYwOFx1NjA1Mlx1OEJGQlx1NTE5OVx1MzAwMVx1NEUwRFx1NTNFRlx1NTE3M1x1NzY4NFx1OTBBM1x1NEUwMFx1NjgzQ1x1RkYwOVx1MzAwMlxuICAgKiBAcGFyYW0gY2hhdElkIFx1NEYxQVx1OEJERCBpZFx1MzAwMlxuICAgKiBAcmV0dXJucyBcdTY2MkZcdTRFM0JcdTRFQkFcdTc5QzFcdTgwNEFcdThGRDRcdTU2REUgdHJ1ZVx1MzAwMlxuICAgKi9cbiAgZnVuY3Rpb24gaXNPd25lcihjaGF0SWQ6IHN0cmluZyk6IGJvb2xlYW4ge1xuICAgIGNvbnN0IG93bmVySWQgPSBjdXJyZW50T3duZXJJZCgpXG4gICAgcmV0dXJuIG93bmVySWQgIT09ICcnICYmIGNoYXRJZCA9PT0gb3duZXJJZFxuICB9XG5cbiAgLyoqXG4gICAqIFx1NTNENlx1NEUwMFx1NjgzQ1x1Njc0M1x1OTY1MFx1RkYwQ1x1NkNBMVx1NjcwOVx1NUMzMVx1NjMwOVx1N0E3QVx1Njc0M1x1OTY1MFx1NUVGQVx1NEUwMFx1NjgzQ1x1RkYwOFx1OEMwM1x1NzUyOFx1NjVCOVx1OTY4Rlx1NTQwRVx1NjUzOVx1NUI1N1x1NkJCNVx1RkYwOVx1MzAwMlxuICAgKiBAcGFyYW0gY2hhdElkIFx1NEYxQVx1OEJERCBpZFx1MzAwMlxuICAgKiBAcmV0dXJucyBcdTcwRURcdTg4NjhcdTkxQ0NcdTc2ODRcdTY3NDNcdTk2NTBcdTVCRjlcdThDNjFcdUZGMDhcdTUzRUZcdTc2RjRcdTYzQTVcdTY1MzlcdUZGMDlcdTMwMDJcbiAgICovXG4gIGZ1bmN0aW9uIGVuc3VyZShjaGF0SWQ6IHN0cmluZyk6IENoYXRQZXJtcyB7XG4gICAgY29uc3QgZXhpc3RpbmcgPSB0YWJsZS5nZXQoY2hhdElkKVxuICAgIGlmIChleGlzdGluZyAhPT0gdW5kZWZpbmVkKSByZXR1cm4gZXhpc3RpbmdcbiAgICBjb25zdCBmcmVzaCA9IGVtcHR5UGVybXMoKVxuICAgIHRhYmxlLnNldChjaGF0SWQsIGZyZXNoKVxuICAgIHJldHVybiBmcmVzaFxuICB9XG5cbiAgLyoqXG4gICAqIFx1NjI4QVx1NzBFRFx1ODg2OFx1NjU3NFx1NEY1M1x1NTE5OVx1NjIxMCBhY2Nlc3MuanNvblx1RkYwOFx1NTM5Rlx1NUI1MFx1NTE5OVx1RkYxQVx1NTE0OFx1NEUzNFx1NjVGNlx1NjU4N1x1NEVGNlx1NTE4RFx1NjUzOVx1NTQwRFx1RkYwOVx1MzAwMlxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcbiAgICovXG4gIGZ1bmN0aW9uIHBlcnNpc3QoKTogdm9pZCB7XG4gICAgY29uc3Qgb3V0OiBSZWNvcmQ8c3RyaW5nLCBDaGF0UGVybXM+ID0ge31cbiAgICBmb3IgKGNvbnN0IFtjaGF0SWQsIHBlcm1zXSBvZiB0YWJsZSkgb3V0W2NoYXRJZF0gPSBwZXJtc1xuICAgIHdyaXRlSnNvbihmaWxlLCB7IGNoYXRzOiBvdXQgfSlcbiAgfVxuXG4gIHJldHVybiB7XG4gICAgY2FuUmVhZChjaGF0SWQ6IHN0cmluZyk6IGJvb2xlYW4ge1xuICAgICAgaWYgKGlzT3duZXIoY2hhdElkKSkgcmV0dXJuIHRydWVcbiAgICAgIHJldHVybiB0YWJsZS5nZXQoY2hhdElkKT8ucmVhZCA9PT0gdHJ1ZVxuICAgIH0sXG5cbiAgICBjYW5Xcml0ZShjaGF0SWQ6IHN0cmluZyk6IGJvb2xlYW4ge1xuICAgICAgaWYgKGlzT3duZXIoY2hhdElkKSkgcmV0dXJuIHRydWVcbiAgICAgIHJldHVybiB0YWJsZS5nZXQoY2hhdElkKT8ud3JpdGUgPT09IHRydWVcbiAgICB9LFxuXG4gICAgZ3JhbnRSZWFkKGNoYXRJZDogc3RyaW5nKTogeyBjaGFuZ2VkOiBib29sZWFuIH0ge1xuICAgICAgaWYgKGlzT3duZXIoY2hhdElkKSB8fCB0YWJsZS5nZXQoY2hhdElkKT8ucmVhZCA9PT0gdHJ1ZSkgcmV0dXJuIHsgY2hhbmdlZDogZmFsc2UgfVxuICAgICAgY29uc3QgcGVybXMgPSBlbnN1cmUoY2hhdElkKVxuICAgICAgcGVybXMucmVhZCA9IHRydWVcbiAgICAgIHBlcm1zLnJlYWRHcmFudGVkQXQgPSBub3coKVxuICAgICAgcGVybXMucmV2b2tlZFJlYWRBdCA9IG51bGxcbiAgICAgIHBlcnNpc3QoKVxuICAgICAgcmV0dXJuIHsgY2hhbmdlZDogdHJ1ZSB9XG4gICAgfSxcblxuICAgIHJldm9rZVJlYWQoY2hhdElkOiBzdHJpbmcpOiB7IGNoYW5nZWQ6IGJvb2xlYW4gfSB7XG4gICAgICBjb25zdCBwZXJtcyA9IHRhYmxlLmdldChjaGF0SWQpXG4gICAgICBpZiAoaXNPd25lcihjaGF0SWQpIHx8IHBlcm1zPy5yZWFkICE9PSB0cnVlKSByZXR1cm4geyBjaGFuZ2VkOiBmYWxzZSB9XG4gICAgICBwZXJtcy5yZWFkID0gZmFsc2VcbiAgICAgIHBlcm1zLnJldm9rZWRSZWFkQXQgPSBub3coKVxuICAgICAgcGVyc2lzdCgpXG4gICAgICByZXR1cm4geyBjaGFuZ2VkOiB0cnVlIH1cbiAgICB9LFxuXG4gICAgZ3JhbnRXcml0ZShjaGF0SWQ6IHN0cmluZyk6IHsgY2hhbmdlZDogYm9vbGVhbiB9IHtcbiAgICAgIGlmIChpc093bmVyKGNoYXRJZCkgfHwgdGFibGUuZ2V0KGNoYXRJZCk/LndyaXRlID09PSB0cnVlKSByZXR1cm4geyBjaGFuZ2VkOiBmYWxzZSB9XG4gICAgICBjb25zdCBwZXJtcyA9IGVuc3VyZShjaGF0SWQpXG4gICAgICBwZXJtcy53cml0ZSA9IHRydWVcbiAgICAgIHBlcm1zLndyaXRlR3JhbnRlZEF0ID0gbm93KClcbiAgICAgIHBlcm1zLnJldm9rZWRXcml0ZUF0ID0gbnVsbFxuICAgICAgcGVyc2lzdCgpXG4gICAgICByZXR1cm4geyBjaGFuZ2VkOiB0cnVlIH1cbiAgICB9LFxuXG4gICAgcmV2b2tlV3JpdGUoY2hhdElkOiBzdHJpbmcpOiB7IGNoYW5nZWQ6IGJvb2xlYW4gfSB7XG4gICAgICBjb25zdCBwZXJtcyA9IHRhYmxlLmdldChjaGF0SWQpXG4gICAgICBpZiAoaXNPd25lcihjaGF0SWQpIHx8IHBlcm1zPy53cml0ZSAhPT0gdHJ1ZSkgcmV0dXJuIHsgY2hhbmdlZDogZmFsc2UgfVxuICAgICAgcGVybXMud3JpdGUgPSBmYWxzZVxuICAgICAgcGVybXMucmV2b2tlZFdyaXRlQXQgPSBub3coKVxuICAgICAgcGVyc2lzdCgpXG4gICAgICByZXR1cm4geyBjaGFuZ2VkOiB0cnVlIH1cbiAgICB9LFxuXG4gICAgbGlzdCgpOiBBcnJheTx7IGNoYXRJZDogc3RyaW5nIH0gJiBDaGF0UGVybXM+IHtcbiAgICAgIGNvbnN0IG93bmVySWQgPSBjdXJyZW50T3duZXJJZCgpXG4gICAgICByZXR1cm4gWy4uLnRhYmxlLmVudHJpZXMoKV1cbiAgICAgICAgLmZpbHRlcigoW2NoYXRJZF0pID0+IGNoYXRJZCAhPT0gb3duZXJJZClcbiAgICAgICAgLm1hcCgoW2NoYXRJZCwgcGVybXNdKSA9PiAoeyBjaGF0SWQsIC4uLnBlcm1zIH0pKVxuICAgICAgICAuc29ydCgoYSwgYikgPT4gKGEuY2hhdElkIDwgYi5jaGF0SWQgPyAtMSA6IGEuY2hhdElkID4gYi5jaGF0SWQgPyAxIDogMCkpXG4gICAgfSxcblxuICAgIG93bmVyQ2hhdElkKCk6IHN0cmluZyB7XG4gICAgICByZXR1cm4gY3VycmVudE93bmVySWQoKVxuICAgIH0sXG4gIH1cbn1cbiIsICIvLyBMdW1hIFx1MDBCNyBcdTY1NEZcdTYxMUZcdTUyQThcdTRGNUNcdTc1NTlcdTc1RDVcdUZGMDhcdTY3MkNcdTVDNDJcdTRFMERcdTRGOURcdThENTYgRFNIIC8gT25lQm90XHVGRjA5XG4vL1xuLy8gXHU1M0VBXHU4QkIwXHUzMDBDXHU1MjIwXHU0RTg2XHU0RUMwXHU0RTQ4XHU0RTFDXHU4OTdGXHUzMDBEXHU4RkQ5XHU3QzdCXHU0RTBEXHU1M0VGXHU2MDYyXHU1OTBEXHU3Njg0XHU1MkE4XHU0RjVDXHVGRjBDXHU4NDNEXHU1NzI4IDxkYXRhRGlyPi9hdWRpdC5qc29ubFx1RkYxQVxuLy8gICAtIFx1NEUwMFx1NkIyMVx1NTJBOFx1NEY1Q1x1NEUwMFx1ODg0QyBKU09OXHVGRjBDYXBwZW5kLW9ubHlcdUZGMENcdTRFMERcdTUwNUFcdThGNkVcdThGNkNcdUZGMUJcbi8vICAgLSBcdTUxOTlcdTUxNjVcdTUyNERcdTdFREZcdTRFMDBcdThGQzcgcmVkYWN0XHVGRjBDXHU5MDdGXHU1MTREXHU1MkE4XHU0RjVDXHU2M0NGXHU4RkYwXHU5MUNDXHU2REY3XHU4RkRCIHRva2VuIC8gXHU1QkM2XHU3ODAxXHVGRjFCXG4vLyAgIC0gXHU1MjREXHU3QUVGXHU0RThDXHU2QjIxXHU3ODZFXHU4QkE0XHU1M0VBXHU2NjJGXHU0RjUzXHU5QThDXHVGRjBDXHU1NDBFXHU3QUVGXHU3NTU5XHU3NUQ1XHU2NjJGXHU1RTk1XHU3RUJGXHVGRjFBXHU3NkY0XHU2M0E1XHU4QzAzIEFQSSBcdTRFNUZcdTRGMUFcdTc1NTlcdTRFMDBcdTY3NjFcdTMwMDJcblxuaW1wb3J0IHsgYXBwZW5kRmlsZVN5bmMsIG1rZGlyU3luYywgcmVhZEZpbGVTeW5jIH0gZnJvbSAnbm9kZTpmcydcbmltcG9ydCB7IGpvaW4gfSBmcm9tICdub2RlOnBhdGgnXG5cbmltcG9ydCB0eXBlIHsgTG9nU2luayB9IGZyb20gJy4uL2NvcmUvbG9nZ2VyLmpzJ1xuaW1wb3J0IHsgcmVkYWN0IH0gZnJvbSAnLi4vY29yZS9yZWRhY3QuanMnXG5cbi8qKiBcdTc1NTlcdTc1RDVcdTc2ODRcdTUyQThcdTRGNUNcdTdDN0JcdTU3OEJcdUZGMDhcdTVDMDZcdTY3NjVcdTY3MDlcdTY1QjBcdTc2ODRcdTRFMERcdTUzRUZcdTYwNjJcdTU5MERcdTUyQThcdTRGNUNcdTVDMzFcdTVGODBcdThGRDlcdTkxQ0NcdTUyQTBcdUZGMDlcdTMwMDIgKi9cbmV4cG9ydCB0eXBlIEF1ZGl0QWN0aW9uID0gJ2ZlZWQucmVtb3ZlJ1xuXG4vKiogXHU0RTAwXHU2NzYxXHU3NTU5XHU3NUQ1XHU4QkIwXHU1RjU1XHUzMDAyICovXG5leHBvcnQgaW50ZXJmYWNlIEF1ZGl0RW50cnkge1xuICAvKiogXHU1MkE4XHU0RjVDXHU1M0QxXHU3NTFGXHU3Njg0XHU2NUY2XHU1MjNCXHVGRjA4bXNcdUZGMDlcdTMwMDIgKi9cbiAgYXQ6IG51bWJlclxuICAvKiogXHU1MkE4XHU0RjVDXHU3QzdCXHU1NzhCXHUzMDAyICovXG4gIGFjdGlvbjogQXVkaXRBY3Rpb25cbiAgLyoqIFx1NkQ4OVx1NTNDQVx1NzY4NFx1NEYxQVx1OEJERCBpZFx1MzAwMiAqL1xuICBjaGF0SWQ6IHN0cmluZ1xuICAvKiogXHU2NzJDXHU2QjIxXHU1MjIwXHU2Mzg5XHU3Njg0XHU2RDg4XHU2MDZGXHU2NzYxXHU2NTcwXHUzMDAyICovXG4gIHJlbW92ZWQ6IG51bWJlclxuICAvKiogXHU2RTM4XHU2ODA3XHU2NjJGXHU1NDI2XHU0RTAwXHU1RTc2XHU1MjIwXHU5NjY0XHUzMDAyICovXG4gIGN1cnNvcnM/OiBib29sZWFuXG4gIC8qKiBcdTRFMDBcdTVFNzZcdTUyMjBcdTk2NjRcdTc2ODRcdTdGM0FcdTUzRTNcdTY3NjFcdTY1NzBcdTMwMDIgKi9cbiAgZ2Fwcz86IG51bWJlclxuICAvKiogXHU4OUU2XHU1M0QxXHU2NzY1XHU2RTkwXHVGRjFBYXBpID0gXHU5NzYyXHU2NzdGXHU2M0E1XHU1M0UzXHU3NkY0XHU2M0E1XHU4QzAzXHU3NTI4XHUzMDAyICovXG4gIHZpYT86IHN0cmluZ1xufVxuXG4vKiogXHU3NTU5XHU3NUQ1XHU1MUZBXHU1M0UzXHUzMDAyICovXG5leHBvcnQgaW50ZXJmYWNlIEF1ZGl0U3RvcmUge1xuICAvKiogXHU4RkZEXHU1MkEwXHU0RTAwXHU2NzYxXHU3NTU5XHU3NUQ1XHU1RTc2XHU4NDNEXHU3NkQ4XHVGRjA4XHU1OTMxXHU4RDI1XHU1M0VBXHU1NDRBXHU4QjY2XHVGRjBDXHU0RTBEXHU1RjcxXHU1NENEXHU0RTNCXHU2RDQxXHU3QTBCXHVGRjA5XHUzMDAyICovXG4gIHJlY29yZChlbnRyeTogT21pdDxBdWRpdEVudHJ5LCAnYXQnPik6IHZvaWRcbiAgLyoqIFx1OEJGQlx1NjcwMFx1OEZEMSBsaW1pdCBcdTY3NjFcdUZGMDhcdTY1QjBcdTc2ODRcdTU3MjhcdTU0MEVcdUZGMDlcdUZGMENcdTRGOUJcdTZENEJcdThCRDVcdTRFMEVcdTYzOTJcdTk2OUNcdTMwMDIgKi9cbiAgbGlzdChsaW1pdD86IG51bWJlcik6IEF1ZGl0RW50cnlbXVxufVxuXG4vKiogXHU2MjUzXHU1RjAwXHU3NTU5XHU3NUQ1XHU1QjU4XHU1MEE4XHU5NzAwXHU4OTgxXHU3Njg0XHU0RjlEXHU4RDU2XHUzMDAyICovXG5leHBvcnQgaW50ZXJmYWNlIEF1ZGl0T3B0aW9ucyB7XG4gIC8qKiBcdTYzRDJcdTRFRjZcdTY1NzBcdTYzNkVcdTY4MzlcdTc2RUVcdTVGNTVcdUZGMUJcdTY1ODdcdTRFRjZcdTg0M0RcdTU3MjggPGRhdGFEaXI+L2F1ZGl0Lmpzb25sXHUzMDAyICovXG4gIGRhdGFEaXI6IHN0cmluZ1xuICAvKiogXHU1M0Q2XHU1RjUzXHU1MjREXHU2NUY2XHU1MjNCXHVGRjBDXHU5RUQ4XHU4QkE0IERhdGUubm93XHVGRjFCXHU2RDRCXHU4QkQ1XHU2Q0U4XHU1MTY1XHU1MDQ3XHU2NUY2XHU5NDlGXHUzMDAyICovXG4gIG5vdz86ICgpID0+IG51bWJlclxuICAvKiogXHU2NUU1XHU1RkQ3XHU1MUZBXHU1M0UzXHVGRjFBXHU1MTk5XHU1OTMxXHU4RDI1XHU2NUY2XHU1NDRBXHU4QjY2XHUzMDAyICovXG4gIGxvZz86IExvZ1Npbmtcbn1cblxuLyoqXG4gKiBcdTYyNTNcdTVGMDBcdTc1NTlcdTc1RDVcdTVCNThcdTUwQThcdTMwMDJcbiAqIEBwYXJhbSBvcHRpb25zIFx1ODlDMSBBdWRpdE9wdGlvbnNcdTMwMDJcbiAqIEByZXR1cm5zIFx1NzU1OVx1NzVENVx1NTFGQVx1NTNFM1x1MzAwMlxuICovXG5leHBvcnQgZnVuY3Rpb24gY3JlYXRlQXVkaXQob3B0aW9uczogQXVkaXRPcHRpb25zKTogQXVkaXRTdG9yZSB7XG4gIGNvbnN0IG5vdyA9IG9wdGlvbnMubm93ID8/IERhdGUubm93XG4gIGNvbnN0IGxvZyA9IG9wdGlvbnMubG9nXG4gIGNvbnN0IGZpbGUgPSBqb2luKG9wdGlvbnMuZGF0YURpciwgJ2F1ZGl0Lmpzb25sJylcblxuICAvKipcbiAgICogXHU2MjhBXHU0RTAwXHU2NzYxXHU4QkIwXHU1RjU1XHU1RThGXHU1MjE3XHU1MzE2XHU2MjEwXHU0RTAwXHU4ODRDXHVGRjA4XHU1MTQ4XHU4MTMxXHU2NTRGXHU1MThEXHU4NDNEXHU3NkQ4XHVGRjA5XHUzMDAyXG4gICAqIEBwYXJhbSBlbnRyeSBcdTVCOENcdTY1NzRcdThCQjBcdTVGNTVcdTMwMDJcbiAgICogQHJldHVybnMgXHU0RTAwXHU4ODRDIEpTT05cdUZGMDhcdTRFMERcdTU0MkJcdTYzNjJcdTg4NENcdUZGMDlcdTMwMDJcbiAgICovXG4gIGZ1bmN0aW9uIHRvTGluZShlbnRyeTogQXVkaXRFbnRyeSk6IHN0cmluZyB7XG4gICAgcmV0dXJuIHJlZGFjdChKU09OLnN0cmluZ2lmeShlbnRyeSkpXG4gIH1cblxuICByZXR1cm4ge1xuICAgIHJlY29yZChlbnRyeTogT21pdDxBdWRpdEVudHJ5LCAnYXQnPik6IHZvaWQge1xuICAgICAgdHJ5IHtcbiAgICAgICAgbWtkaXJTeW5jKG9wdGlvbnMuZGF0YURpciwgeyByZWN1cnNpdmU6IHRydWUgfSlcbiAgICAgICAgYXBwZW5kRmlsZVN5bmMoZmlsZSwgYCR7dG9MaW5lKHsgLi4uZW50cnksIGF0OiBub3coKSB9KX1cXG5gLCAndXRmOCcpXG4gICAgICB9IGNhdGNoIChlcnJvcikge1xuICAgICAgICBsb2c/Lndhcm4oYFx1NzU1OVx1NzVENVx1NTE5OVx1NTE2NVx1NTkzMVx1OEQyNVx1RkYxQSR7ZXJyb3IgaW5zdGFuY2VvZiBFcnJvciA/IGVycm9yLm1lc3NhZ2UgOiBTdHJpbmcoZXJyb3IpfWApXG4gICAgICB9XG4gICAgfSxcblxuICAgIGxpc3QobGltaXQ/OiBudW1iZXIpOiBBdWRpdEVudHJ5W10ge1xuICAgICAgbGV0IHRleHQgPSAnJ1xuICAgICAgdHJ5IHtcbiAgICAgICAgdGV4dCA9IHJlYWRGaWxlU3luYyhmaWxlLCAndXRmOCcpXG4gICAgICB9IGNhdGNoIHtcbiAgICAgICAgcmV0dXJuIFtdXG4gICAgICB9XG4gICAgICBjb25zdCBvdXQ6IEF1ZGl0RW50cnlbXSA9IFtdXG4gICAgICBmb3IgKGNvbnN0IGxpbmUgb2YgdGV4dC5zcGxpdCgnXFxuJykpIHtcbiAgICAgICAgaWYgKGxpbmUudHJpbSgpID09PSAnJykgY29udGludWVcbiAgICAgICAgdHJ5IHtcbiAgICAgICAgICBvdXQucHVzaChKU09OLnBhcnNlKGxpbmUpIGFzIEF1ZGl0RW50cnkpXG4gICAgICAgIH0gY2F0Y2gge1xuICAgICAgICAgIC8vIFx1NTM0QVx1ODg0Q1x1NTE5OVx1NTE2NVx1NEUwRFx1OTYzQlx1NTg1RVx1OEJGQlx1NTNENlx1RkYwQ1x1OERGM1x1OEZDN1x1NTM3M1x1NTNFRlxuICAgICAgICB9XG4gICAgICB9XG4gICAgICByZXR1cm4gbGltaXQgIT09IHVuZGVmaW5lZCAmJiBvdXQubGVuZ3RoID4gbGltaXQgPyBvdXQuc2xpY2UoLWxpbWl0KSA6IG91dFxuICAgIH0sXG4gIH1cbn1cbiIsICIvLyBMdW1hIFx1MDBCNyBPbmVCb3QgXHU1Mzg2XHU1M0YyXHU2RDg4XHU2MDZGXHU1MkE4XHU0RjVDXHU0RTBFXHU1RjUyXHU0RTAwXHU1MzE2XG4vL1xuLy8gXHU2NzJDXHU1QzQyXHU1M0VBXHU1MDVBXHU0RTI0XHU0RUY2XHU0RThCXHVGRjFBXHU4QzAzXHU0RTAwXHU2QjIxIGdldF9ncm91cF9tc2dfaGlzdG9yeSAvIGdldF9mcmllbmRfbXNnX2hpc3RvcnlcdUZGMENcdTYyOEFcdTUzOUZcdTU5Q0JcdTZEODhcdTYwNkZcdTVGNTJcdTRFMDBcdTUzMTZcdTYyMTAgRmVlZFJlY29yZFx1MzAwMlxuLy8gXHU0RTBEXHU1MDVBXHU5MUNEXHU4QkQ1XHUzMDAxXHU0RTBEXHU1MDVBXHU5NjUwXHU2RDQxXHUzMDAxXHU0RTBEXHU1MDVBXHU3QjU2XHU3NTY1XHUyMDE0XHUyMDE0XHU2MzkyXHU5NjFGXHU0RTBFXHU5ODg0XHU3Qjk3XHU1NzI4IGJhY2tmaWxsLnRzXHUzMDAyXG4vL1xuLy8gXHU1QjlFXHU2NUY2XHU0RThCXHU0RUY2XHU0RTBFXHU1NkRFXHU4ODY1XHU1MTcxXHU3NTI4IHRvRmVlZFJlY29yZFx1RkYwQ1x1NEZERFx1OEJDMVx1NEUyNFx1OEZCOVx1NTE5OVx1NTFGQVx1Njc2NVx1NzY4NFx1NUU0Mlx1N0I0OVx1OTUyRVx1NTNFM1x1NUY4NFx1NEUwMFx1ODFGNFx1RkYwOFx1ODlDMVx1MzAwQVFRXHU2RDg4XHU2MDZGXHU2M0E1XHU2NTM2XHU0RTBFXHU1QjU4XHU1MEE4XHU2NzNBXHU1MjM2XHUzMDBCXHUwMEE3My4zXHVGRjA5XHUzMDAyXG4vLyBcdTdGRkJcdTk4NzVcdTUzQzJcdTY1NzBcdTc1MjggbWVzc2FnZV9zZXFcdUZGMDhcdThCQkVcdThCQTFcdTY1ODdcdTY4NjNcdTY4MDdcdTRFODZcdTMwMENcdTVGQzVcdTk4N0JcdTc3MUZcdTY3M0FcdTlBOENcdThCQzFcdTMwMERcdUZGMUJcdTdGNTFcdTUxNzNcdTRFMERcdTY1MkZcdTYzMDFcdTY1RjZcdTUzRUFcdTgwRkRcdTUzRDZcdTY3MDBcdThGRDEgTiBcdTY3NjFcdTk3NjAgbWlkIFx1NTQ3RFx1NEUyRFx1RkYwOVx1MzAwMlxuXG5pbXBvcnQgdHlwZSB7IEZlZWRSZWNvcmQgfSBmcm9tICcuL3R5cGVzLmpzJ1xuaW1wb3J0IHsgY2FsbEFjdGlvbiwgZXJyb3JEZXRhaWwsIGZhaWxUZXh0IH0gZnJvbSAnLi4vb25lYm90L2FjdGlvbi5qcydcbmltcG9ydCB0eXBlIHsgT25lQm90RW5kcG9pbnQgfSBmcm9tICcuLi9vbmVib3QvdHlwZXMuanMnXG5cbi8qKiBcdTdGNTFcdTUxNzNcdThGRDRcdTU2REVcdTc2ODRcdTRFMDBcdTY3NjFcdTUzODZcdTUzRjJcdTZEODhcdTYwNkZcdUZGMUFPbmVCb3QgdjExIFx1NkQ4OFx1NjA2Rlx1NEU4Qlx1NEVGNlx1NTNCQlx1NjM4OVx1NjNBOFx1OTAwMVx1NTkxNlx1NThGM1x1NTQwRVx1NzY4NFx1NUY2Mlx1NzJCNlx1MzAwMiAqL1xuZXhwb3J0IGludGVyZmFjZSBIaXN0b3J5TXNnIHtcbiAgLyoqIFFRIFx1NkQ4OFx1NjA2RiBpZFx1RkYwQ1x1NUU0Mlx1N0I0OVx1NEUzQlx1OTUyRVx1OTk5Nlx1OTAwOVx1MzAwMiAqL1xuICBtZXNzYWdlX2lkPzogbnVtYmVyIHwgc3RyaW5nXG4gIC8qKiBTbm93THVtYSBcdTUzRTZcdTdFRDlcdTc2ODRcdTc3MUZcdTVCOUVcdTZEODhcdTYwNkYgaWRcdUZGMENtZXNzYWdlX2lkIFx1N0YzQVx1NTkzMVx1NjVGNlx1NTE1Q1x1NUU5NVx1MzAwMiAqL1xuICByZWFsX2lkPzogbnVtYmVyIHwgc3RyaW5nXG4gIC8qKiBPbmVCb3QgbWVzc2FnZV9zZXFcdUZGMENcdTdGRkJcdTk4NzVcdTk1MUFcdTcwQjlcdTMwMDIgKi9cbiAgbWVzc2FnZV9zZXE/OiBudW1iZXIgfCBzdHJpbmdcbiAgLyoqIFx1NzlEMlx1N0VBN1x1NjVGNlx1OTVGNFx1NjIzM1x1RkYwOFx1NEUyQVx1NTIyQlx1NUI5RVx1NzNCMFx1N0VEOVx1NkJFQlx1NzlEMlx1RkYwQ3RvRmVlZFJlY29yZCBcdTRGMUFcdTUyMjRcdTY1QURcdUZGMDlcdTMwMDIgKi9cbiAgdGltZT86IG51bWJlclxuICAvKiogZ3JvdXAgLyBwcml2YXRlXHVGRjBDXHU1Mzg2XHU1M0YyXHU2M0E1XHU1M0UzXHU5MUNDXHU1M0VGXHU4MEZEXHU0RTBEXHU3RUQ5XHVGRjBDXHU2MzA5XHU4QkY3XHU2QzQyXHU3Njg0XHU0RjFBXHU4QkREXHU3QzdCXHU1NzhCXHU4OTg2XHU3NkQ2XHUzMDAyICovXG4gIG1lc3NhZ2VfdHlwZT86IHN0cmluZ1xuICAvKiogXHU1M0QxXHU5MDAxXHU4MDA1IFFRIFx1NTNGN1x1RkYwOHNlbmRlciBcdTkxQ0NcdTRFNUZcdTUzRUZcdTgwRkRcdTY3MDlcdUZGMDlcdTMwMDIgKi9cbiAgdXNlcl9pZD86IG51bWJlciB8IHN0cmluZ1xuICAvKiogXHU3RkE0XHU1M0Y3XHVGRjBDXHU3OUMxXHU4MDRBXHU2Q0ExXHU2NzA5XHUzMDAyICovXG4gIGdyb3VwX2lkPzogbnVtYmVyIHwgc3RyaW5nXG4gIC8qKiBcdTZEODhcdTYwNkZcdTZCQjVcdTY1NzBcdTdFQzRcdUZGMENcdTYyMTZcdTVCNTdcdTdCMjZcdTRFMzJcdTVGNjJcdTVGMEZcdTc2ODQgQ1EgXHU3ODAxXHUzMDAyICovXG4gIG1lc3NhZ2U/OiB1bmtub3duXG4gIC8qKiBcdTUzOUZcdTU5Q0IgQ1EgXHU3ODAxXHU2NTg3XHU2NzJDXHVGRjBDbWVzc2FnZSBcdTdGM0FcdTU5MzFcdTY1RjZcdTUxNUNcdTVFOTVcdTMwMDIgKi9cbiAgcmF3X21lc3NhZ2U/OiBzdHJpbmdcbiAgLyoqIFx1NTNEMVx1OTAwMVx1ODAwNVx1NEZFMVx1NjA2Rlx1MzAwMiAqL1xuICBzZW5kZXI/OiB7XG4gICAgdXNlcl9pZD86IG51bWJlciB8IHN0cmluZ1xuICAgIG5pY2tuYW1lPzogc3RyaW5nXG4gICAgY2FyZD86IHN0cmluZ1xuICAgIHJvbGU/OiBzdHJpbmdcbiAgfVxufVxuXG4vKiogXHU2MkM5XHU1Mzg2XHU1M0YyXHU2NUY2XHU3Njg0XHU1M0VGXHU5MDA5XHU1M0MyXHU2NTcwXHUzMDAyICovXG5leHBvcnQgaW50ZXJmYWNlIEhpc3RvcnlPcHRpb25zIHtcbiAgLyoqIFx1N0ZGQlx1OTg3NVx1OTUxQVx1NzBCOVx1RkYxQVx1NEVDRVx1OEZEOVx1NEUyQSBzZXEgXHU1RjgwXHU1NkRFXHU1M0Q2XHVGRjFCXHU0RTBEXHU0RjIwID0gXHU1M0Q2XHU2NzAwXHU4RkQxXHU0RTAwXHU5ODc1XHUzMDAyICovXG4gIHNlcT86IG51bWJlclxuICAvKiogXHU1MzU1XHU5ODc1XHU2NzYxXHU2NTcwXHVGRjBDXHU5RUQ4XHU4QkE0IDUwXHUzMDAyICovXG4gIGNvdW50PzogbnVtYmVyXG4gIC8qKiBcdThEODVcdTY1RjZcdUZGMDhcdTZCRUJcdTc5RDJcdUZGMDlcdUZGMENcdTlFRDhcdThCQTQgOCBcdTc5RDJcdTMwMDIgKi9cbiAgdGltZW91dE1zPzogbnVtYmVyXG59XG5cbi8qKiBcdTVGNTJcdTRFMDBcdTUzMTZcdTRFMDBcdTY3NjFcdTZEODhcdTYwNkZcdTY1RjZcdTc1MjhcdTUyMzBcdTc2ODRcdTU5MTZcdTkwRThcdTRGRTFcdTYwNkZcdTMwMDIgKi9cbmV4cG9ydCBpbnRlcmZhY2UgTm9ybWFsaXplT3B0aW9ucyB7XG4gIC8qKiBcdTY3M0FcdTU2NjhcdTRFQkEgUVEgXHU1M0Y3XHVGRjFBXHU3NTI4XHU2NzY1XHU1MjI0XHU1QjlBIGF0Qm90XHVGRjBDXHU0RTVGXHU3NTI4XHU2NzY1XHU1M0JCXHU2Mzg5XHU1QkY5XHU2NzNBXHU1NjY4XHU0RUJBXHU4MUVBXHU1REYxXHU3Njg0IEAgXHU2NTg3XHU2NzJDXHUzMDAyICovXG4gIHNlbGZVaW4/OiBzdHJpbmdcbn1cblxuLyoqXG4gKiBcdTYyOEFcdTY3MkFcdTc3RTVcdTUwM0NcdTY1MzZcdTdBODRcdTYyMTBcdTY3MDlcdTk2NTBcdTY1NzBcdTVCNTdcdUZGMENcdTk3NUVcdTY1NzBcdTVCNTdcdThGRDRcdTU2REUgbnVsbFx1MzAwMlxuICogQHBhcmFtIHZhbHVlIFx1NTM5Rlx1NTlDQlx1NTAzQ1x1RkYwOFx1NTNFRlx1ODBGRFx1NjYyRlx1NjU3MFx1NUI1N1x1NUI1N1x1N0IyNlx1NEUzMlx1RkYwOVx1MzAwMlxuICogQHJldHVybnMgXHU2NTcwXHU1QjU3XHU2MjE2IG51bGxcdTMwMDJcbiAqL1xuZnVuY3Rpb24gbnVtYmVyT3JOdWxsKHZhbHVlOiB1bmtub3duKTogbnVtYmVyIHwgbnVsbCB7XG4gIGNvbnN0IHBhcnNlZCA9XG4gICAgdHlwZW9mIHZhbHVlID09PSAnbnVtYmVyJyA/IHZhbHVlIDogdHlwZW9mIHZhbHVlID09PSAnc3RyaW5nJyAmJiB2YWx1ZS50cmltKCkgIT09ICcnID8gTnVtYmVyKHZhbHVlKSA6IE51bWJlci5OYU5cbiAgcmV0dXJuIE51bWJlci5pc0Zpbml0ZShwYXJzZWQpID8gcGFyc2VkIDogbnVsbFxufVxuXG4vKipcbiAqIFx1NjI4QVx1NzlEMlx1N0VBNyAvIFx1NkJFQlx1NzlEMlx1N0VBN1x1NjVGNlx1OTVGNFx1NjIzM1x1N0VERlx1NEUwMFx1NjIxMFx1NkJFQlx1NzlEMlx1RkYxQlx1N0YzQVx1NjVGNlx1OTVGNFx1OEZENFx1NTZERSAwXHVGRjA4XHU4QzAzXHU3NTI4XHU2NUI5XHU2MzA5XHUzMDBDXHU2NzJBXHU3N0U1XHU2NUY2XHU5NUY0XHUzMDBEXHU1OTA0XHU3NDA2XHVGRjA5XHUzMDAyXG4gKiBAcGFyYW0gdGltZSBcdTdGNTFcdTUxNzNcdTdFRDlcdTc2ODQgdGltZSBcdTVCNTdcdTZCQjVcdTMwMDJcbiAqIEByZXR1cm5zIFx1NkJFQlx1NzlEMlx1NjVGNlx1OTVGNFx1NjIzM1x1MzAwMlxuICovXG5mdW5jdGlvbiB0b01pbGxpcyh0aW1lOiB1bmtub3duKTogbnVtYmVyIHtcbiAgY29uc3QgdmFsdWUgPSBudW1iZXJPck51bGwodGltZSlcbiAgaWYgKHZhbHVlID09PSBudWxsIHx8IHZhbHVlIDw9IDApIHJldHVybiAwXG4gIHJldHVybiBNYXRoLnJvdW5kKHZhbHVlID4gMWUxMiA/IHZhbHVlIDogdmFsdWUgKiAxMDAwKVxufVxuXG4vKipcbiAqIFx1NjI4QVx1NkQ4OFx1NjA2Rlx1NkJCNVx1NUY1Mlx1NEUwMFx1NTMxNlx1NjIxMFx1N0VBRlx1NjU4N1x1NUI1N1x1MzAwMVx1NkJCNVx1N0M3Qlx1NTc4Qlx1MzAwMUBcdTY3M0FcdTU2NjhcdTRFQkFcdTMwMDFcdTU2REVcdTU5MERcdTc2RUVcdTY4MDdcdTMwMDJcbiAqIFx1NUI1N1x1N0IyNlx1NEUzMlx1NUY2Mlx1NUYwRlx1NzY4NCBDUSBcdTc4MDFcdTUzRUFcdTUzRDZcdTUzQkJcdTYzODkgQ1EgXHU2ODA3XHU4QkIwXHU1NDBFXHU3Njg0XHU3RUFGXHU2NTg3XHU1QjU3XHVGRjA4XHU0RTBFXHU1M0MyXHU4MDAzXHU5ODc5XHU3NkVFIGluYm91bmQuanMgXHU1NDBDXHU1M0UzXHU1Rjg0XHVGRjA5XHUzMDAyXG4gKiBAcGFyYW0gcmF3IFx1NkQ4OFx1NjA2Rlx1NkJCNVx1NjU3MFx1N0VDNFx1NjIxNlx1NTM5Rlx1NTlDQlx1NUI1N1x1N0IyNlx1NEUzMlx1MzAwMlxuICogQHBhcmFtIHNlbGZVaW4gXHU2NzNBXHU1NjY4XHU0RUJBIFFRIFx1NTNGN1x1RkYwOFx1N0E3QVx1NEUzMlx1ODg2OFx1NzkzQVx1NEUwRFx1NzdFNVx1OTA1M1x1RkYwQ1x1NkI2NFx1NjVGNlx1NEVGQlx1NEY1NSBAIFx1OTBGRFx1NjMwOVx1MzAwQ0BcdTY3RDBcdTRFQkFcdTMwMERcdThCQjBcdTVGNTVcdUZGMDlcdTMwMDJcbiAqIEByZXR1cm5zIFx1NUY1Mlx1NEUwMFx1NTMxNlx1N0VEM1x1Njc5Q1x1MzAwMlxuICovXG5mdW5jdGlvbiBub3JtYWxpemVNZXNzYWdlKFxuICByYXc6IHVua25vd24sXG4gIHNlbGZVaW46IHN0cmluZyxcbik6IHsgdGV4dDogc3RyaW5nOyBzZWdzOiBzdHJpbmdbXTsgYXRCb3Q6IGJvb2xlYW47IHJlcGx5VG86IHN0cmluZyB8IG51bGwgfSB7XG4gIGNvbnN0IHNlZ3M6IHN0cmluZ1tdID0gW11cbiAgY29uc3QgdGV4dHM6IHN0cmluZ1tdID0gW11cbiAgbGV0IGF0Qm90ID0gZmFsc2VcbiAgbGV0IHJlcGx5VG86IHN0cmluZyB8IG51bGwgPSBudWxsXG5cbiAgY29uc3Qgc2VnbWVudHM6IHVua25vd25bXSA9IEFycmF5LmlzQXJyYXkocmF3KVxuICAgID8gcmF3XG4gICAgOiB0eXBlb2YgcmF3ID09PSAnc3RyaW5nJ1xuICAgICAgPyBbeyB0eXBlOiAndGV4dCcsIGRhdGE6IHsgdGV4dDogcmF3LnJlcGxhY2UoL1xcW0NROlteXFxdXSpcXF0vZywgJycpIH0gfV1cbiAgICAgIDogW11cblxuICBmb3IgKGNvbnN0IGl0ZW0gb2Ygc2VnbWVudHMpIHtcbiAgICBpZiAoIWl0ZW0gfHwgdHlwZW9mIGl0ZW0gIT09ICdvYmplY3QnKSBjb250aW51ZVxuICAgIGNvbnN0IHNlZyA9IGl0ZW0gYXMgeyB0eXBlPzogdW5rbm93bjsgZGF0YT86IHVua25vd24gfVxuICAgIGNvbnN0IHR5cGUgPSB0eXBlb2Ygc2VnLnR5cGUgPT09ICdzdHJpbmcnID8gc2VnLnR5cGUgOiAnJ1xuICAgIGNvbnN0IGRhdGEgPSAoc2VnLmRhdGEgJiYgdHlwZW9mIHNlZy5kYXRhID09PSAnb2JqZWN0JyA/IHNlZy5kYXRhIDoge30pIGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+XG4gICAgaWYgKHR5cGUpIHNlZ3MucHVzaCh0eXBlKVxuICAgIHN3aXRjaCAodHlwZSkge1xuICAgICAgY2FzZSAndGV4dCc6XG4gICAgICAgIHRleHRzLnB1c2goU3RyaW5nKGRhdGEudGV4dCA/PyAnJykpXG4gICAgICAgIGJyZWFrXG4gICAgICBjYXNlICdhdCc6IHtcbiAgICAgICAgY29uc3QgcXEgPSBTdHJpbmcoZGF0YS5xcSA/PyAnJylcbiAgICAgICAgaWYgKHNlbGZVaW4gIT09ICcnICYmIHFxID09PSBzZWxmVWluKSBhdEJvdCA9IHRydWVcbiAgICAgICAgZWxzZSB0ZXh0cy5wdXNoKGBAJHtTdHJpbmcoZGF0YS5uYW1lID8/IHFxKX0gYClcbiAgICAgICAgYnJlYWtcbiAgICAgIH1cbiAgICAgIGNhc2UgJ3JlcGx5JzpcbiAgICAgICAgcmVwbHlUbyA9IFN0cmluZyhkYXRhLmlkID8/ICcnKSB8fCBudWxsXG4gICAgICAgIGJyZWFrXG4gICAgICBjYXNlICdmYWNlJzpcbiAgICAgICAgdGV4dHMucHVzaCgnW1x1ODg2OFx1NjBDNV0nKVxuICAgICAgICBicmVha1xuICAgICAgY2FzZSAnbWZhY2UnOlxuICAgICAgICB0ZXh0cy5wdXNoKCdbXHU4ODY4XHU2MEM1XHU1MzA1XScpXG4gICAgICAgIGJyZWFrXG4gICAgICBjYXNlICdpbWFnZSc6XG4gICAgICAgIHRleHRzLnB1c2goJ1tcdTU2RkVcdTcyNDddJylcbiAgICAgICAgYnJlYWtcbiAgICAgIGNhc2UgJ3JlY29yZCc6XG4gICAgICAgIHRleHRzLnB1c2goJ1tcdThCRURcdTk3RjNdJylcbiAgICAgICAgYnJlYWtcbiAgICAgIGNhc2UgJ3ZpZGVvJzpcbiAgICAgICAgdGV4dHMucHVzaCgnW1x1ODlDNlx1OTg5MV0nKVxuICAgICAgICBicmVha1xuICAgICAgY2FzZSAnZmlsZSc6XG4gICAgICAgIHRleHRzLnB1c2goYFtcdTY1ODdcdTRFRjYgJHtTdHJpbmcoZGF0YS5uYW1lID8/IGRhdGEuZmlsZSA/PyAnJyl9XWApXG4gICAgICAgIGJyZWFrXG4gICAgICBjYXNlICdqc29uJzpcbiAgICAgIGNhc2UgJ3htbCc6XG4gICAgICAgIHRleHRzLnB1c2goJ1tcdTUzNjFcdTcyNDdcdTZEODhcdTYwNkZdJylcbiAgICAgICAgYnJlYWtcbiAgICAgIGNhc2UgJ3Bva2UnOlxuICAgICAgICB0ZXh0cy5wdXNoKCdbXHU2MjMzXHU0RTAwXHU2MjMzXScpXG4gICAgICAgIGJyZWFrXG4gICAgICBjYXNlICdmb3J3YXJkJzpcbiAgICAgICAgdGV4dHMucHVzaCgnW1x1NTQwOFx1NUU3Nlx1OEY2Q1x1NTNEMV0nKVxuICAgICAgICBicmVha1xuICAgICAgZGVmYXVsdDpcbiAgICAgICAgYnJlYWtcbiAgICB9XG4gIH1cblxuICAvLyBAIFx1NkJCNVx1ODFFQVx1NUUyNlx1NUMzRVx1OTY4Rlx1N0E3QVx1NjgzQ1x1RkYwQ1x1NzI0N1x1NkJCNVx1OTk5Nlx1NUMzRVx1NTNDOFx1NUUzOFx1NjcwOVx1N0E3QVx1NjgzQ1x1RkYxQVx1NTQwOFx1NUU3Nlx1NTQwRVx1NjI4QVx1OEZERVx1N0VFRFx1N0E3QVx1NjgzQ1x1NjUzNlx1NjIxMFx1NEUwMFx1NEUyQVx1RkYwQ1x1OTA3Rlx1NTE0RFx1MzAwQ0BcdTY3NEVcdTU2REIgIFx1NEUwMFx1OEQ3N1x1MzAwRFxuICBjb25zdCB0ZXh0ID0gdGV4dHNcbiAgICAuam9pbignJylcbiAgICAucmVwbGFjZSgvWyBcXHRdezIsfS9nLCAnICcpXG4gICAgLnJlcGxhY2UoL1xccytcXG4vZywgJ1xcbicpXG4gICAgLnRyaW0oKVxuICByZXR1cm4geyB0ZXh0LCBzZWdzLCBhdEJvdCwgcmVwbHlUbyB9XG59XG5cbi8qKlxuICogXHU2MjhBIE9uZUJvdCBcdTUzOUZcdTU5Q0JcdTZEODhcdTYwNkZcdTVGNTJcdTRFMDBcdTUzMTZcdTYyMTAgZmVlZCBcdThCQjBcdTVGNTVcdTMwMDJcbiAqIFx1NUI5RVx1NjVGNlx1NEU4Qlx1NEVGNlx1NEUwRVx1NTM4Nlx1NTNGMlx1NTZERVx1ODg2NVx1OTBGRFx1OEQ3MFx1OEZEOVx1NEUwMFx1NEVGRFx1RkYwQ1x1NEZERFx1OEJDMVx1NUU0Mlx1N0I0OVx1OTUyRVx1RkYwOG1pZCAvIHNlcSAvIFx1NTE4NVx1NUJCOVx1NTRDOFx1NUUwQ1x1RkYwOVx1NTNFM1x1NUY4NFx1NEUwMFx1ODFGNFx1MzAwMlxuICogQHBhcmFtIG1zZyBcdTUzOUZcdTU5Q0JcdTZEODhcdTYwNkZcdTMwMDJcbiAqIEBwYXJhbSBjaGF0SWQgXHU0RjFBXHU4QkREIGlkXHVGRjA4J2dyb3VwOjEyMycgfCAncHJpdmF0ZTo3ODknXHVGRjA5XHUzMDAyXG4gKiBAcGFyYW0gYmYgXHU1NkRFXHU4ODY1XHU1MzlGXHU1NkUwXHVGRjFCXHU1QjlFXHU2NUY2XHU2RDg4XHU2MDZGXHU0RjIwIG51bGxcdTMwMDJcbiAqIEBwYXJhbSBvcHRpb25zLnNlbGZVaW4gXHU2NzNBXHU1NjY4XHU0RUJBIFFRIFx1NTNGN1x1RkYwQ1x1NzUyOFx1Njc2NVx1NTIyNFx1NUI5QSBhdEJvdFx1MzAwMlxuICogQHJldHVybnMgZmVlZCBcdThCQjBcdTVGNTVcdTMwMDJcbiAqL1xuZXhwb3J0IGZ1bmN0aW9uIHRvRmVlZFJlY29yZChcbiAgbXNnOiBIaXN0b3J5TXNnLFxuICBjaGF0SWQ6IHN0cmluZyxcbiAgYmY6IEZlZWRSZWNvcmRbJ2JmJ10sXG4gIG9wdGlvbnM6IE5vcm1hbGl6ZU9wdGlvbnMgPSB7fSxcbik6IEZlZWRSZWNvcmQge1xuICBjb25zdCBzZW5kZXIgPSBtc2cuc2VuZGVyID8/IHt9XG4gIGNvbnN0IHVpZCA9IFN0cmluZyhzZW5kZXIudXNlcl9pZCA/PyBtc2cudXNlcl9pZCA/PyAnJylcbiAgY29uc3QgbWVzc2FnZUlkID0gbXNnLm1lc3NhZ2VfaWQgPz8gbXNnLnJlYWxfaWRcbiAgY29uc3Qgbm9ybWFsaXplZCA9IG5vcm1hbGl6ZU1lc3NhZ2UobXNnLm1lc3NhZ2UgPz8gbXNnLnJhd19tZXNzYWdlLCBvcHRpb25zLnNlbGZVaW4gPz8gJycpXG5cbiAgcmV0dXJuIHtcbiAgICB2OiAxLFxuICAgIGNoYXRJZCxcbiAgICBraW5kOiBjaGF0SWQuc3RhcnRzV2l0aCgnZ3JvdXA6JykgPyAnZ3JvdXAnIDogJ3ByaXZhdGUnLFxuICAgIG1pZDogbWVzc2FnZUlkID09PSB1bmRlZmluZWQgfHwgbWVzc2FnZUlkID09PSBudWxsIHx8IG1lc3NhZ2VJZCA9PT0gJycgPyBudWxsIDogU3RyaW5nKG1lc3NhZ2VJZCksXG4gICAgc2VxOiBudW1iZXJPck51bGwobXNnLm1lc3NhZ2Vfc2VxKSxcbiAgICBhdDogdG9NaWxsaXMobXNnLnRpbWUpLFxuICAgIHVpZCxcbiAgICBuaWNrOiBTdHJpbmcoc2VuZGVyLmNhcmQgfHwgc2VuZGVyLm5pY2tuYW1lIHx8IHVpZCksXG4gICAgcm9sZTogU3RyaW5nKHNlbmRlci5yb2xlID8/ICcnKSxcbiAgICB0ZXh0OiBub3JtYWxpemVkLnRleHQsXG4gICAgc2Vnczogbm9ybWFsaXplZC5zZWdzLFxuICAgIGF0Qm90OiBub3JtYWxpemVkLmF0Qm90LFxuICAgIHJlcGx5VG86IG5vcm1hbGl6ZWQucmVwbHlUbyxcbiAgICByZWNhbGxlZDogZmFsc2UsXG4gICAgc3JjOiBiZiA9PT0gbnVsbCA/ICdsaXZlJyA6ICdiYWNrZmlsbCcsXG4gICAgYmYsXG4gIH1cbn1cblxuLyoqXG4gKiBcdTRFQ0VcdTdGNTFcdTUxNzNcdTU0Q0RcdTVFOTRcdTkxQ0NcdTUzRDZcdTUxRkFcdTZEODhcdTYwNkZcdTY1NzBcdTdFQzRcdUZGMDhcdTUxN0NcdTVCQjkgZGF0YS5tZXNzYWdlcyBcdTRFMEVcdTk4NzZcdTVDNDIgbWVzc2FnZXMgXHU0RTI0XHU3OUNEXHU1MzA1XHU2Q0Q1XHVGRjA5XHUzMDAyXG4gKiBAcGFyYW0ganNvbiBcdTdGNTFcdTUxNzNcdTU0Q0RcdTVFOTRcdTMwMDJcbiAqIEByZXR1cm5zIFx1NkQ4OFx1NjA2Rlx1NjU3MFx1N0VDNFx1RkYwOFx1OTc1RVx1NUJGOVx1OEM2MVx1Njc2MVx1NzZFRVx1NzZGNFx1NjNBNVx1NEUyMlx1NUYwM1x1RkYwOVx1MzAwMlxuICovXG5mdW5jdGlvbiBtZXNzYWdlc09mKGpzb246IFJlY29yZDxzdHJpbmcsIHVua25vd24+KTogSGlzdG9yeU1zZ1tdIHtcbiAgY29uc3QgZGF0YSA9IGpzb24uZGF0YSAmJiB0eXBlb2YganNvbi5kYXRhID09PSAnb2JqZWN0JyA/IChqc29uLmRhdGEgYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj4pIDoge31cbiAgY29uc3QgbGlzdCA9IGRhdGEubWVzc2FnZXMgPz8ganNvbi5tZXNzYWdlc1xuICByZXR1cm4gQXJyYXkuaXNBcnJheShsaXN0KSA/IGxpc3QuZmlsdGVyKChpdGVtKTogaXRlbSBpcyBIaXN0b3J5TXNnID0+IEJvb2xlYW4oaXRlbSkgJiYgdHlwZW9mIGl0ZW0gPT09ICdvYmplY3QnKSA6IFtdXG59XG5cbi8qKlxuICogXHU2MkM5XHU0RTAwXHU5ODc1XHU1Mzg2XHU1M0YyXHU2RDg4XHU2MDZGXHVGRjA4XHU3RkE0IC8gXHU3OUMxXHU4MDRBXHU1MTcxXHU3NTI4XHVGRjA5XHUzMDAyXG4gKiBAcGFyYW0gZW5kcG9pbnQgXHU3RjUxXHU1MTczXHU1NzMwXHU1NzQwXHUzMDAyXG4gKiBAcGFyYW0gYWN0aW9uIFx1NTJBOFx1NEY1Q1x1NTQwRFx1MzAwMlxuICogQHBhcmFtIGlkRmllbGQgXHU0RjFBXHU4QkREIGlkIFx1NzY4NFx1NUI1N1x1NkJCNVx1NTQwRFx1RkYwOGdyb3VwX2lkIC8gdXNlcl9pZFx1RkYwOVx1MzAwMlxuICogQHBhcmFtIGlkIFx1NEYxQVx1OEJERFx1NTNGN1x1MzAwMlxuICogQHBhcmFtIG9wdHMgXHU3RkZCXHU5ODc1XHU0RTBFXHU4RDg1XHU2NUY2XHU1M0MyXHU2NTcwXHUzMDAyXG4gKiBAcmV0dXJucyBcdTUzOUZcdTU5Q0JcdTZEODhcdTYwNkZcdTY1NzBcdTdFQzRcdUZGMUJcdTU5MzFcdThEMjVcdTYyOUJcdTk1MTlcdUZGMDhcdTk1MTlcdThCRUZcdTRGRTFcdTYwNkZcdTU0MkJcdTUzOUZcdTU2RTBcdUZGMDlcdUZGMENcdTRFMERcdTkxQ0RcdThCRDVcdTMwMDJcbiAqL1xuYXN5bmMgZnVuY3Rpb24gZmV0Y2hIaXN0b3J5KFxuICBlbmRwb2ludDogT25lQm90RW5kcG9pbnQsXG4gIGFjdGlvbjogc3RyaW5nLFxuICBpZEZpZWxkOiAnZ3JvdXBfaWQnIHwgJ3VzZXJfaWQnLFxuICBpZDogc3RyaW5nLFxuICBvcHRzOiBIaXN0b3J5T3B0aW9ucyxcbik6IFByb21pc2U8SGlzdG9yeU1zZ1tdPiB7XG4gIGlmICghZW5kcG9pbnQuaHR0cFVybCkgdGhyb3cgbmV3IEVycm9yKCdcdTZDQTFcdTY3MDkgT25lQm90IEhUVFAgXHU1NzMwXHU1NzQwXHVGRjFBXHU4QkY3XHU1MTQ4XHU1NzI4IFNub3dMdW1hIFx1NjNBN1x1NTIzNlx1NTNGMFx1OTFDQ1x1NUYwMFx1NEUwMFx1NEUyQSBIVFRQIFx1NjcwRFx1NTJBMScpXG4gIGNvbnN0IG51bWVyaWMgPSBOdW1iZXIoU3RyaW5nKGlkIHx8ICcnKS50cmltKCkpXG4gIGlmICghTnVtYmVyLmlzSW50ZWdlcihudW1lcmljKSB8fCBudW1lcmljIDw9IDApIHRocm93IG5ldyBFcnJvcihgJHtpZEZpZWxkfSBcdTRFMERcdTU0MDhcdTZDRDVcdUZGMUEke2lkfWApXG5cbiAgY29uc3QgcGF5bG9hZDogUmVjb3JkPHN0cmluZywgdW5rbm93bj4gPSB7IFtpZEZpZWxkXTogbnVtZXJpYywgY291bnQ6IG9wdHMuY291bnQgPz8gNTAgfVxuICBpZiAob3B0cy5zZXEgIT09IHVuZGVmaW5lZCkgcGF5bG9hZC5tZXNzYWdlX3NlcSA9IG9wdHMuc2VxXG5cbiAgbGV0IGpzb246IFJlY29yZDxzdHJpbmcsIHVua25vd24+XG4gIHRyeSB7XG4gICAganNvbiA9IGF3YWl0IGNhbGxBY3Rpb24oZW5kcG9pbnQsIGFjdGlvbiwgcGF5bG9hZCwgb3B0cy50aW1lb3V0TXMgPz8gODAwMClcbiAgfSBjYXRjaCAoZXJyb3IpIHtcbiAgICB0aHJvdyBuZXcgRXJyb3IoYCR7YWN0aW9ufSBcdThCRjdcdTZDNDJcdTU5MzFcdThEMjVcdUZGMUEke2Vycm9yRGV0YWlsKGVycm9yKX1gKVxuICB9XG4gIGlmICghKGpzb24uc3RhdHVzID09PSAnb2snIHx8IGpzb24ucmV0Y29kZSA9PT0gMCkpIHRocm93IG5ldyBFcnJvcihgJHthY3Rpb259IFx1NTkzMVx1OEQyNVx1RkYxQSR7ZmFpbFRleHQoanNvbil9YClcbiAgcmV0dXJuIG1lc3NhZ2VzT2YoanNvbilcbn1cblxuLyoqXG4gKiBcdTYyQzlcdTdGQTRcdTgwNEFcdTUzODZcdTUzRjJcdTMwMDJcbiAqIEBwYXJhbSBlbmRwb2ludCBcdTdGNTFcdTUxNzNcdTU3MzBcdTU3NDBcdTMwMDJcbiAqIEBwYXJhbSBncm91cElkIFx1N0ZBNFx1NTNGN1x1MzAwMlxuICogQHBhcmFtIG9wdHMgXHU3RkZCXHU5ODc1XHU0RTBFXHU4RDg1XHU2NUY2XHU1M0MyXHU2NTcwXHUzMDAyXG4gKiBAcmV0dXJucyBcdTUzOUZcdTU5Q0JcdTZEODhcdTYwNkZcdTY1NzBcdTdFQzRcdUZGMDhcdTdGNTFcdTUxNzNcdTdFRDlcdTc2ODRcdTk4N0FcdTVFOEZcdUZGMENcdTkwMUFcdTVFMzhcdTYzMDlcdTY1RjZcdTk1RjRcdTUzNDdcdTVFOEZcdUZGMDlcdTMwMDJcbiAqL1xuZXhwb3J0IGFzeW5jIGZ1bmN0aW9uIGZldGNoR3JvdXBIaXN0b3J5KFxuICBlbmRwb2ludDogT25lQm90RW5kcG9pbnQsXG4gIGdyb3VwSWQ6IHN0cmluZyxcbiAgb3B0czogSGlzdG9yeU9wdGlvbnMgPSB7fSxcbik6IFByb21pc2U8SGlzdG9yeU1zZ1tdPiB7XG4gIHJldHVybiBmZXRjaEhpc3RvcnkoZW5kcG9pbnQsICdnZXRfZ3JvdXBfbXNnX2hpc3RvcnknLCAnZ3JvdXBfaWQnLCBncm91cElkLCBvcHRzKVxufVxuXG4vKipcbiAqIFx1NjJDOVx1NzlDMVx1ODA0QVx1NTM4Nlx1NTNGMlx1MzAwMlxuICogQHBhcmFtIGVuZHBvaW50IFx1N0Y1MVx1NTE3M1x1NTczMFx1NTc0MFx1MzAwMlxuICogQHBhcmFtIHVzZXJJZCBcdTVCRjlcdTY1QjkgUVEgXHU1M0Y3XHUzMDAyXG4gKiBAcGFyYW0gb3B0cyBcdTdGRkJcdTk4NzVcdTRFMEVcdThEODVcdTY1RjZcdTUzQzJcdTY1NzBcdTMwMDJcbiAqIEByZXR1cm5zIFx1NTM5Rlx1NTlDQlx1NkQ4OFx1NjA2Rlx1NjU3MFx1N0VDNFx1MzAwMlxuICovXG5leHBvcnQgYXN5bmMgZnVuY3Rpb24gZmV0Y2hGcmllbmRIaXN0b3J5KFxuICBlbmRwb2ludDogT25lQm90RW5kcG9pbnQsXG4gIHVzZXJJZDogc3RyaW5nLFxuICBvcHRzOiBIaXN0b3J5T3B0aW9ucyA9IHt9LFxuKTogUHJvbWlzZTxIaXN0b3J5TXNnW10+IHtcbiAgcmV0dXJuIGZldGNoSGlzdG9yeShlbmRwb2ludCwgJ2dldF9mcmllbmRfbXNnX2hpc3RvcnknLCAndXNlcl9pZCcsIHVzZXJJZCwgb3B0cylcbn1cbiIsICIvLyBMdW1hIFx1MDBCNyBcdTU2REVcdTg4NjUgd29ya2VyXHVGRjFBXHU2MjhBXHU3RjUxXHU1MTczXHU1Mzg2XHU1M0YyXHU4ODY1XHU4RkRCIGZlZWRcdUZGMENcdTVFNzZcdTYyOEFcdTMwMENcdTg4NjVcdTUyMzBcdTU0RUFcdTMwMERcdTMwMENcdTg4NjVcdTRFMERcdTUyMzBcdTU0RUFcdTMwMERcdThCQjBcdTRFMEJcdTY3NjVcbi8vXG4vLyBcdThCQkVcdThCQTFcdTg5QzFcdTMwMEFRUSBcdTZEODhcdTYwNkZcdTYzQTVcdTY1MzZcdTRFMEVcdTVCNThcdTUwQThcdTY3M0FcdTUyMzZcdTMwMEJcdTAwQTdcdTU2REIgLyBcdTAwQTdcdTRFOTRcdUZGMUFcbi8vICAgLSBcdTUxNjhcdTVDNDBcdTUzNTUgd29ya2VyXHVGRjBDRklGTyBcdTRFMzJcdTg4NENcdUZGMENcdTRFMDBcdTRFMkFcdTRGMUFcdThCRERcdTYyQzlcdTVCOENcdTUxOERcdTRFMEJcdTRFMDBcdTRFMkFcdUZGMDhcdTk2NTBcdTkwMUZcdTk3NjBcdTZDRThcdTUxNjVcdTc2ODQgc2xlZXBcdUZGMENcdTZENEJcdThCRDVcdTRFMERcdTc3MUZcdTdCNDlcdUZGMDlcdUZGMUJcbi8vICAgLSBcdTRFQ0VcdTY3MDBcdTY1QjBcdTVGODBcdTU2REVcdTdGRkJcdTk4NzVcdUZGMENcdTc2RjRcdTUyMzBcdTU0N0RcdTRFMkRcdTZFMzhcdTY4MDcgbGFzdE1pZCAvIFx1N0ZGQlx1NTIzMFx1NTkzNCAvIFx1OEZCRVx1NEUwQVx1OTY1MFx1RkYxQlxuLy8gICAtIFx1NTQ3RFx1NEUyRFx1NkUzOFx1NjgwNyBcdTIxOTIgXHU1MDVDXHU2QjYyXHU3RkZCXHU5ODc1XHVGRjFCXHU3RkZCXHU1MjMwXHU1OTM0XHU2NzJBXHU1NDdEXHU0RTJEIC8gXHU4RDg1XHU0RTBBXHU5NjUwIFx1MjE5MiBcdThCQjAgZ2Fwcy5qc29uXHVGRjBDXHU1NkRFXHU3QjU0XHUzMDBDXHU0RTNBXHU0RUMwXHU0RTQ4XHU2NkY0XHU2NUU5XHU3Njg0XHU2Q0ExXHU2NzA5XHU0RTg2XHUzMDBEXHVGRjFCXG4vLyAgIC0gXHU2MkM5XHU1MjMwXHU3Njg0XHU2RDg4XHU2MDZGXHU3RURGXHU0RTAwXHU4RDcwIHRvRmVlZFJlY29yZCArIGZlZWQuYXBwZW5kSWZBYnNlbnRcdUZGMENcdTRFMEUgbGl2ZSBcdTZENDFcdTk3NjBcdTVFNDJcdTdCNDlcdTk1MkVcdTgxRUFcdTcxMzZcdTkxQ0RcdTUzRTBcdTUzQkJcdTkxQ0RcdUZGMUJcbi8vICAgLSBcdTY3RDBcdTk4NzVcdTU5MzFcdThEMjVcdTUzRUFcdThCQjBcdTY1RTVcdTVGRDdcdTMwMDFcdTRFMERcdTgxRUFcdTUyQThcdTkxQ0RcdThCRDVcdUZGMENcdTdFRTdcdTdFRURcdTRFMEJcdTRFMDBcdTRFMkFcdTRGMUFcdThCRERcdUZGMDhcdTk1MTlcdThCRUZcdThCQTFcdTY1NzBcdTRFMEVcdTkxQ0RcdThCRDVcdTc1NTlcdTdFRDlcdTdCNTZcdTc1NjVcdTVDNDJcdUZGMDlcdTMwMDJcblxuaW1wb3J0IHR5cGUgeyBMb2dTaW5rIH0gZnJvbSAnLi4vY29yZS9sb2dnZXIuanMnXG5pbXBvcnQgeyB0b0ZlZWRSZWNvcmQsIHR5cGUgSGlzdG9yeU1zZyB9IGZyb20gJy4vaGlzdG9yeS5qcydcbmltcG9ydCB0eXBlIHsgRmVlZCB9IGZyb20gJy4vZmVlZC5qcydcbmltcG9ydCB0eXBlIHsgQ3Vyc29yU3RvcmUsIEdhcFN0b3JlIH0gZnJvbSAnLi9jdXJzb3JzLmpzJ1xuaW1wb3J0IHR5cGUgeyBDdXJzb3IsIEZlZWRSZWNvcmQgfSBmcm9tICcuL3R5cGVzLmpzJ1xuXG4vKiogXHU1NkRFXHU4ODY1XHU1MzlGXHU1NkUwXHVGRjFBXHU5OTk2XHU2QjIxXHU2Mzg4XHU0RTg4IC8gXHU1RjAwXHU2NzNBXHU4ODY1XHU5RjUwIC8gXHU5MUNEXHU4RkRFXHU4ODY1XHU5RjUwXHUzMDAyICovXG5leHBvcnQgdHlwZSBCYWNrZmlsbFJlYXNvbiA9ICdncmFudCcgfCAncmVzdGFydCcgfCAncmVjb25uZWN0J1xuXG4vKiogXHU1NkRFXHU4ODY1XHU4RkRCXHU1RUE2XHVGRjFBXHU5NzYyXHU2NzdGXHU0RTBBXHU3Njg0XHUzMDBDXHU2QjYzXHU1NzI4XHU1NDBDXHU2QjY1XHU1Mzg2XHU1M0YyXHVGRjFBZG9uZS90b3RhbFx1MzAwRFx1MzAwMiAqL1xuZXhwb3J0IGludGVyZmFjZSBCYWNrZmlsbFByb2dyZXNzIHtcbiAgLyoqIFx1NEYxQVx1OEJERCBpZFx1MzAwMiAqL1xuICBjaGF0SWQ6IHN0cmluZ1xuICAvKiogXHU1REYyXHU1MTY1XHU1RTkzXHU2NzYxXHU2NTcwXHUzMDAyICovXG4gIGRvbmU6IG51bWJlclxuICAvKiogXHU2NzJDXHU2QjIxXHU0RTBBXHU5NjUwXHVGRjA4XHU2MDNCXHU2NzYxXHU2NTcwXHVGRjA5XHUzMDAyICovXG4gIHRvdGFsOiBudW1iZXJcbn1cblxuLyoqIFx1NTZERVx1ODg2NVx1NEY1Q1x1NEUxQVx1N0VEM1x1Njc1Rlx1NzY4NFx1OTAxQVx1NzdFNVx1RkYxQVx1NjIxMFx1NTI5Rlx1NEUwRVx1NTQyNlx1OTBGRFx1NTNEMVx1NEUwMFx1NkIyMVx1RkYwQ1x1ODhDNVx1OTE0RFx1NUM0Mlx1NzUyOFx1NUI4M1x1NkUwNVx1OEZEQlx1NUVBNlx1MzAwMiAqL1xuZXhwb3J0IGludGVyZmFjZSBCYWNrZmlsbERvbmUge1xuICAvKiogXHU0RjFBXHU4QkREIGlkXHUzMDAyICovXG4gIGNoYXRJZDogc3RyaW5nXG4gIC8qKiBcdTU2REVcdTg4NjVcdTUzOUZcdTU2RTBcdTMwMDIgKi9cbiAgcmVhc29uOiBCYWNrZmlsbFJlYXNvblxuICAvKiogXHU2NzJDXHU2QjIxXHU0RjVDXHU0RTFBXHU2NjJGXHU1NDI2XHU1NkUwXHU1RjAyXHU1RTM4XHU2M0QwXHU1MjREXHU3RUQzXHU2NzVGXHVGRjA4XHU3RkZCXHU5ODc1XHU1OTMxXHU4RDI1XHU0RTBEXHU3Qjk3XHU1RjAyXHU1RTM4XHVGRjBDXHU1M0VBXHU2NzA5XHU2MTBGXHU1OTE2XHU2MjREXHU0RTNBIHRydWVcdUZGMDlcdTMwMDIgKi9cbiAgZXJyb3I6IGJvb2xlYW5cbn1cblxuLyoqIFx1NTZERVx1ODg2NSB3b3JrZXIgXHU1MUZBXHU1M0UzXHUzMDAyICovXG5leHBvcnQgaW50ZXJmYWNlIEJhY2tmaWxsV29ya2VyIHtcbiAgLyoqIFx1NTE2NVx1OTYxRlx1NEUwMFx1NkIyMVx1NTZERVx1ODg2NVx1RkYxQlx1NEUzMlx1ODg0Q1x1NjI2N1x1ODg0Q1x1RkYwQ1x1OEMwM1x1NzUyOFx1NTM3M1x1OEZENFx1NTZERVx1MzAwMiAqL1xuICBlbnF1ZXVlKGpvYjogeyBjaGF0SWQ6IHN0cmluZzsgcmVhc29uOiBCYWNrZmlsbFJlYXNvbiB9KTogdm9pZFxuICAvKiogXHU2Q0U4XHU1MThDXHU4RkRCXHU1RUE2XHU1NkRFXHU4QzAzXHVGRjA4XHU1M0VGXHU1OTFBXHU2QjIxXHU2Q0U4XHU1MThDXHVGRjA5XHUzMDAyICovXG4gIG9uUHJvZ3Jlc3MoY2I6IChwcm9ncmVzczogQmFja2ZpbGxQcm9ncmVzcykgPT4gdm9pZCk6IHZvaWRcbiAgLyoqIFx1NkNFOFx1NTE4Q1x1NEY1Q1x1NEUxQVx1N0VEM1x1Njc1Rlx1NTZERVx1OEMwM1x1RkYwOFx1NTNFRlx1NTkxQVx1NkIyMVx1NkNFOFx1NTE4Q1x1RkYwOVx1RkYwQ1x1NzUyOFx1Njc2NVx1NjI4QVx1MzAwQ1x1NkI2M1x1NTcyOFx1NTQwQ1x1NkI2NVx1MzAwRFx1NkUwNVx1NjM4OVx1MzAwMiAqL1xuICBvbkRvbmUoY2I6IChkb25lOiBCYWNrZmlsbERvbmUpID0+IHZvaWQpOiB2b2lkXG4gIC8qKiBcdTdCNDlcdTk2MUZcdTUyMTdcdTkxQ0NcdTYyNDBcdTY3MDlcdTRGNUNcdTRFMUFcdThERDFcdTVCOENcdUZGMDhcdTZENEJcdThCRDVcdTRFMEVcdTUzNzhcdThGN0RcdTY1RjZcdTc1MjhcdUZGMDlcdTMwMDIgKi9cbiAgaWRsZSgpOiBQcm9taXNlPHZvaWQ+XG59XG5cbi8qKiBcdTYyNTNcdTVGMDBcdTU2REVcdTg4NjUgd29ya2VyIFx1OTcwMFx1ODk4MVx1NzY4NFx1NEY5RFx1OEQ1Nlx1MzAwMiAqL1xuZXhwb3J0IGludGVyZmFjZSBCYWNrZmlsbE9wdGlvbnMge1xuICAvKiogZmVlZFx1RkYxQVx1NTZERVx1ODg2NVx1N0VEM1x1Njc5Q1x1ODQzRFx1NTIzMFx1OEZEOVx1OTFDQ1x1MzAwMiAqL1xuICBmZWVkOiBGZWVkXG4gIC8qKiBcdTZFMzhcdTY4MDdcdUZGMUFcdTUxQjNcdTVCOUFcdTRFQ0VcdTU0RUFcdTYzQTVcdTRFMEFcdTMwMDFcdTg4NjVcdTVCOENcdTUxOTlcdTU2REVcdTMwMDIgKi9cbiAgY3Vyc29yczogQ3Vyc29yU3RvcmVcbiAgLyoqIFx1N0YzQVx1NTNFM1x1RkYxQVx1ODg2NVx1NEUwRFx1NTIzMFx1NzY4NFx1OTBFOFx1NTIwNlx1NzU1OVx1NzVENVx1MzAwMiAqL1xuICBnYXBzOiBHYXBTdG9yZVxuICAvKiogXHU2MkM5XHU0RTAwXHU5ODc1XHU1Mzg2XHU1M0YyXHVGRjFCc2VxIFx1NEUzQSB1bmRlZmluZWQgXHU4ODY4XHU3OTNBXHUzMDBDXHU2NzAwXHU2NUIwXHU0RTAwXHU5ODc1XHUzMDBEXHUzMDAyICovXG4gIGZldGNoOiAoY2hhdElkOiBzdHJpbmcsIHBhZ2U6IHsgc2VxPzogbnVtYmVyOyBjb3VudDogbnVtYmVyIH0pID0+IFByb21pc2U8SGlzdG9yeU1zZ1tdPlxuICAvKiogXHU2QkNGXHU3OUNEXHU1MzlGXHU1NkUwXHU3Njg0XHU2QjIxXHU2NTcwXHU0RTBBXHU5NjUwXHVGRjBDXHU5RUQ4XHU4QkE0XHU5MTREIDUwMCAvIDIwMCAvIDUwXHUzMDAyICovXG4gIGxpbWl0czogUmVjb3JkPEJhY2tmaWxsUmVhc29uLCBudW1iZXI+XG4gIC8qKiBcdTUzNTVcdTk4NzVcdTY3NjFcdTY1NzBcdUZGMENcdTlFRDhcdThCQTQgNTBcdTMwMDIgKi9cbiAgcGFnZVNpemU/OiBudW1iZXJcbiAgLyoqIFx1NzZGOFx1OTBCQlx1NEUyNFx1NkIyMVx1OEJGN1x1NkM0Mlx1NEU0Qlx1OTVGNFx1NzY4NFx1N0I0OVx1NUY4NVx1RkYwQ1x1OUVEOFx1OEJBNCA1MDBtc1x1MzAwMiAqL1xuICByZXF1ZXN0SW50ZXJ2YWxNcz86IG51bWJlclxuICAvKiogXHU3QjQ5XHU1Rjg1XHU1QjlFXHU3M0IwXHVGRjFCXHU2RDRCXHU4QkQ1XHU2Q0U4XHU1MTY1XHUzMDBDXHU1M0VBXHU2M0E4XHU4RkRCXHU1MDQ3XHU2NUY2XHU5NDlGXHUzMDBEXHU3Njg0XHU3MjQ4XHU2NzJDXHUzMDAyICovXG4gIHNsZWVwPzogKG1zOiBudW1iZXIpID0+IFByb21pc2U8dm9pZD5cbiAgLyoqIFx1NTNENlx1NUY1M1x1NTI0RFx1NjVGNlx1NTIzQlx1RkYwQ1x1OUVEOFx1OEJBNCBEYXRlLm5vd1x1RkYxQlx1NkQ0Qlx1OEJENVx1NkNFOFx1NTE2NVx1NTA0N1x1NjVGNlx1OTQ5Rlx1MzAwMiAqL1xuICBub3c/OiAoKSA9PiBudW1iZXJcbiAgLyoqIFx1NjczQVx1NTY2OFx1NEVCQSBRUSBcdTUzRjdcdUZGMUFcdTVGNTJcdTRFMDBcdTUzMTZcdTY1RjZcdTUyMjRcdTVCOUEgYXRCb3RcdTMwMDIgKi9cbiAgc2VsZlVpbj86IHN0cmluZ1xuICAvKiogXHU2NUU1XHU1RkQ3XHU1MUZBXHU1M0UzXHVGRjFBXHU1MzU1XHU5ODc1XHU1OTMxXHU4RDI1XHUzMDAxXHU0RjVDXHU0RTFBXHU1OTMxXHU4RDI1XHU2NUY2XHU1NDRBXHU4QjY2XHUzMDAyICovXG4gIGxvZz86IExvZ1Npbmtcbn1cblxuLyoqIFx1N0YzQVx1NTNFM1x1NTM5Rlx1NTZFMFx1NjU4N1x1Njg0OFx1RkYwOFx1OTc2Mlx1Njc3Rlx1NEUwRVx1NkQ0Qlx1OEJENVx1OTBGRFx1NjMwOVx1OEZEOVx1NEUwOVx1NEUyQVx1NUI1N1x1N0IyNlx1NEUzMlx1NjVBRFx1OEEwMFx1RkYwOVx1MzAwMiAqL1xuY29uc3QgR0FQX1JFQVNPTiA9IHtcbiAgLyoqIFx1OEZCRVx1NTIzMFx1NkIyMVx1NjU3MFx1NEUwQVx1OTY1MFx1RkYwQ1x1NjZGNFx1NjVFOVx1NzY4NFx1NkNBMVx1NjJDOVx1MzAwMiAqL1xuICBsaW1pdDogJ1x1OEQ4NVx1NEUwQVx1OTY1MCcsXG4gIC8qKiBcdTY3MDlcdTZFMzhcdTY4MDdcdTRGNDZcdTdGRkJcdTUyMzBcdTU5MzRcdTRFNUZcdTZDQTFcdTU0N0RcdTRFMkRcdUZGMENcdThCRjRcdTY2MEVcdTRFMkRcdTk1RjRcdTY3MDlcdTY1QURcdTVDNDJcdTMwMDIgKi9cbiAgY3Vyc29yTWlzczogJ1x1NTZERVx1NkVBRlx1NEUwRFx1NTIzMFx1NkUzOFx1NjgwNycsXG4gIC8qKiBcdTk5OTZcdTZCMjFcdTYzODhcdTRFODhcdTZDQTFcdTY3MDlcdTZFMzhcdTY4MDdcdUZGMENcdTdGRkJcdTUyMzBcdTdGNTFcdTUxNzNcdTVDM0RcdTU5MzRcdTRFM0FcdTZCNjJcdTMwMDIgKi9cbiAgZ3JhbnRFbmQ6ICdncmFudFx1NTZERVx1ODg2NVx1NTIzMFx1NTkzNCcsXG4gIC8qKiBcdTVGMDBcdTY3M0EgLyBcdTkxQ0RcdThGREVcdTY1RjZcdTZDQTFcdTY3MDlcdTZFMzhcdTY4MDdcdUZGMENcdTdGRkJcdTUyMzBcdTdGNTFcdTUxNzNcdTVDM0RcdTU5MzRcdTRFM0FcdTZCNjJcdTMwMDIgKi9cbiAgc3RhcnRFbmQ6ICdcdTU0MkZcdTUyQThcdTU2REVcdTg4NjVcdTUyMzBcdTU5MzQnLFxufVxuXG4vKipcbiAqIFx1NzcxRlx1N0I0OVx1NUY4NVx1RkYxQVx1NzUxRlx1NEVBN1x1NzNBRlx1NTg4M1x1NzUyOFx1RkYwQ1x1NkQ0Qlx1OEJENVx1NEUwMFx1NUY4Qlx1NkNFOFx1NTE2NVx1NTA0N1x1NzY4NFx1MzAwMlxuICogQHBhcmFtIG1zIFx1NkJFQlx1NzlEMlx1MzAwMlxuICogQHJldHVybnMgXHU1MjMwXHU3MEI5XHU1NDBFIHJlc29sdmVcdTMwMDJcbiAqL1xuZnVuY3Rpb24gcmVhbFNsZWVwKG1zOiBudW1iZXIpOiBQcm9taXNlPHZvaWQ+IHtcbiAgcmV0dXJuIG5ldyBQcm9taXNlKChyZXNvbHZlKSA9PiBzZXRUaW1lb3V0KHJlc29sdmUsIG1zKSlcbn1cblxuLyoqXG4gKiBcdTRFQ0VcdTRFMDBcdTk4NzVcdTUzOUZcdTU5Q0JcdTZEODhcdTYwNkZcdTkxQ0NcdTUzRDZcdTdGRkJcdTk4NzVcdTk1MUFcdTcwQjlcdUZGMDhcdTY3MkNcdTk4NzVcdTY3MDBcdTY1RTlcdTRFMDBcdTY3NjFcdTc2ODQgbWVzc2FnZV9zZXFcdUZGMDlcdTMwMDJcbiAqIEBwYXJhbSBwYWdlIFx1NjcyQ1x1OTg3NVx1NkQ4OFx1NjA2Rlx1RkYwOFx1N0Y1MVx1NTE3M1x1NEUwMFx1ODIyQ1x1NjMwOVx1NjVGNlx1OTVGNFx1NTM0N1x1NUU4Rlx1RkYwOVx1MzAwMlxuICogQHJldHVybnMgXHU5NTFBXHU3MEI5IHNlcVx1RkYxQlx1NjJGRlx1NEUwRFx1NTIzMFx1OEZENFx1NTZERSBudWxsXHUzMDAyXG4gKi9cbmZ1bmN0aW9uIG9sZGVzdFNlcShwYWdlOiBIaXN0b3J5TXNnW10pOiBudW1iZXIgfCBudWxsIHtcbiAgY29uc3QgZmlyc3QgPSBwYWdlWzBdXG4gIGNvbnN0IHZhbHVlID0gZmlyc3Q/Lm1lc3NhZ2Vfc2VxXG4gIGNvbnN0IHBhcnNlZCA9XG4gICAgdHlwZW9mIHZhbHVlID09PSAnbnVtYmVyJyA/IHZhbHVlIDogdHlwZW9mIHZhbHVlID09PSAnc3RyaW5nJyAmJiB2YWx1ZSAhPT0gJycgPyBOdW1iZXIodmFsdWUpIDogTnVtYmVyLk5hTlxuICByZXR1cm4gTnVtYmVyLmlzRmluaXRlKHBhcnNlZCkgPyBwYXJzZWQgOiBudWxsXG59XG5cbi8qKlxuICogXHU1MjFCXHU1RUZBXHU1NkRFXHU4ODY1IHdvcmtlclx1RkYxQVx1NTNFQVx1NjcwOVx1NEUwMFx1Njc2MVx1NjI2N1x1ODg0Q1x1OTRGRVx1RkYwQ1x1NTE2NVx1OTYxRlx1NTM3M1x1NjM5Mlx1OTYxRlx1MzAwMlxuICogQHBhcmFtIG9wdGlvbnMgXHU4OUMxIEJhY2tmaWxsT3B0aW9uc1x1MzAwMlxuICogQHJldHVybnMgXHU1NkRFXHU4ODY1IHdvcmtlclx1MzAwMlxuICovXG5leHBvcnQgZnVuY3Rpb24gY3JlYXRlQmFja2ZpbGxXb3JrZXIob3B0aW9uczogQmFja2ZpbGxPcHRpb25zKTogQmFja2ZpbGxXb3JrZXIge1xuICBjb25zdCB7XG4gICAgZmVlZCxcbiAgICBjdXJzb3JzLFxuICAgIGdhcHMsXG4gICAgZmV0Y2g6IGZldGNoUGFnZSxcbiAgICBsaW1pdHMsXG4gICAgcGFnZVNpemUgPSA1MCxcbiAgICByZXF1ZXN0SW50ZXJ2YWxNcyA9IDUwMCxcbiAgICBzbGVlcCA9IHJlYWxTbGVlcCxcbiAgICBub3cgPSBEYXRlLm5vdyxcbiAgICBzZWxmVWluID0gJycsXG4gICAgbG9nLFxuICB9ID0gb3B0aW9uc1xuXG4gIC8qKiBcdTRFMzJcdTg4NENcdTYyNjdcdTg4NENcdTk0RkVcdUZGMUFcdTYyNDBcdTY3MDlcdTRGNUNcdTRFMUFcdTYzOTJcdTU3MjhcdThGRDlcdTRFMDBcdTY3NjFcdTk0RkVcdTRFMEFcdTMwMDIgKi9cbiAgbGV0IHRhaWw6IFByb21pc2U8dm9pZD4gPSBQcm9taXNlLnJlc29sdmUoKVxuICAvKiogXHU1MTY4XHU1QzQwXHU1REYyXHU1M0QxXHU1MUZBXHU3Njg0XHU4QkY3XHU2QzQyXHU2NTcwXHVGRjFBXHU1M0VBXHU2NzA5XHU1QjgzXHU0RTNBIDAgXHU2NUY2XHU3QjJDXHU0RTAwXHU5ODc1XHU3QUNCXHU1MjNCXHU1M0QxXHVGRjBDXHU0RTRCXHU1NDBFXHU2QkNGXHU5ODc1XHU1MTQ4XHU3QjQ5XHU0RTAwXHU2QjIxXHUzMDAyICovXG4gIGxldCByZXF1ZXN0cyA9IDBcbiAgLyoqIFx1OEZEQlx1NUVBNlx1NTZERVx1OEMwM1x1NTIxN1x1ODg2OFx1MzAwMiAqL1xuICBjb25zdCBwcm9ncmVzc0NiczogQXJyYXk8KHByb2dyZXNzOiBCYWNrZmlsbFByb2dyZXNzKSA9PiB2b2lkPiA9IFtdXG4gIC8qKiBcdTRGNUNcdTRFMUFcdTdFRDNcdTY3NUZcdTU2REVcdThDMDNcdTUyMTdcdTg4NjhcdTMwMDIgKi9cbiAgY29uc3QgZG9uZUNiczogQXJyYXk8KGRvbmU6IEJhY2tmaWxsRG9uZSkgPT4gdm9pZD4gPSBbXVxuXG4gIC8qKlxuICAgKiBcdTVFN0ZcdTY0QURcdThGREJcdTVFQTZcdTdFRDlcdTYyNDBcdTY3MDlcdTZDRThcdTUxOENcdTY1QjlcdUZGMUJcdTU2REVcdThDMDNcdTc1MjhcdTVCODNcdTgxRUFcdTVERjFcdTUxRkFcdTk1MTlcdTRFNUZcdTRFMERcdTgwRkRcdTVFMjZcdTVEMjkgd29ya2VyXHUzMDAyXG4gICAqIEBwYXJhbSBwcm9ncmVzcyBcdThGREJcdTVFQTZcdTMwMDJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXG4gICAqL1xuICBmdW5jdGlvbiBlbWl0KHByb2dyZXNzOiBCYWNrZmlsbFByb2dyZXNzKTogdm9pZCB7XG4gICAgZm9yIChjb25zdCBjYiBvZiBwcm9ncmVzc0Nicykge1xuICAgICAgdHJ5IHtcbiAgICAgICAgY2IocHJvZ3Jlc3MpXG4gICAgICB9IGNhdGNoIChlcnJvcikge1xuICAgICAgICBsb2c/Lndhcm4oYFx1NTZERVx1ODg2NVx1OEZEQlx1NUVBNlx1NTZERVx1OEMwM1x1NUYwMlx1NUUzOFx1RkYxQSR7ZXJyb3IgaW5zdGFuY2VvZiBFcnJvciA/IGVycm9yLm1lc3NhZ2UgOiBTdHJpbmcoZXJyb3IpfWApXG4gICAgICB9XG4gICAgfVxuICB9XG5cbiAgLyoqXG4gICAqIFx1NUU3Rlx1NjRBRFx1NEY1Q1x1NEUxQVx1N0VEM1x1Njc1Rlx1RkYxQlx1NTQwQ1x1NjgzN1x1NEUwRFx1NTE0MVx1OEJCOFx1NTZERVx1OEMwM1x1NUYwMlx1NUUzOFx1NUY3MVx1NTRDRFx1OTYxRlx1NTIxN1x1MzAwMlxuICAgKiBAcGFyYW0gZG9uZSBcdTdFRDNcdTY3NUZcdTRGRTFcdTYwNkZcdTMwMDJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXG4gICAqL1xuICBmdW5jdGlvbiBlbWl0RG9uZShkb25lOiBCYWNrZmlsbERvbmUpOiB2b2lkIHtcbiAgICBmb3IgKGNvbnN0IGNiIG9mIGRvbmVDYnMpIHtcbiAgICAgIHRyeSB7XG4gICAgICAgIGNiKGRvbmUpXG4gICAgICB9IGNhdGNoIChlcnJvcikge1xuICAgICAgICBsb2c/Lndhcm4oYFx1NTZERVx1ODg2NVx1N0VEM1x1Njc1Rlx1NTZERVx1OEMwM1x1NUYwMlx1NUUzOFx1RkYxQSR7ZXJyb3IgaW5zdGFuY2VvZiBFcnJvciA/IGVycm9yLm1lc3NhZ2UgOiBTdHJpbmcoZXJyb3IpfWApXG4gICAgICB9XG4gICAgfVxuICB9XG5cbiAgLyoqXG4gICAqIFx1OEREMVx1NEUwMFx1NEUyQVx1NEYxQVx1OEJERFx1NzY4NFx1NTZERVx1ODg2NVx1RkYxQVx1N0ZGQlx1OTg3NSBcdTIxOTIgXHU1MTY1XHU1RTkzIFx1MjE5MiBcdTU0N0RcdTRFMkQvXHU1MjMwXHU1OTM0L1x1OEQ4NVx1OTY1MCBcdTIxOTIgXHU1MTk5XHU2RTM4XHU2ODA3XHU0RTBFXHU3RjNBXHU1M0UzXHUzMDAyXG4gICAqIEBwYXJhbSBqb2IgXHU0RjFBXHU4QkREXHU0RTBFXHU1MzlGXHU1NkUwXHUzMDAyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxuICAgKi9cbiAgYXN5bmMgZnVuY3Rpb24gYmFja2ZpbGxDaGF0KGpvYjogeyBjaGF0SWQ6IHN0cmluZzsgcmVhc29uOiBCYWNrZmlsbFJlYXNvbiB9KTogUHJvbWlzZTx2b2lkPiB7XG4gICAgY29uc3QgY2FwID0gTWF0aC5tYXgoMCwgbGltaXRzW2pvYi5yZWFzb25dKVxuICAgIGNvbnN0IGN1cnNvciA9IGN1cnNvcnMuZ2V0KGpvYi5jaGF0SWQpXG4gICAgLyoqIFx1NjcwOVx1NkUzOFx1NjgwN1x1NjI0RFx1OEMwOFx1NUY5N1x1NEUwQVx1MzAwQ1x1NTQ3RFx1NEUyRFx1MzAwRFx1RkYxQlx1NkNBMVx1NjcwOVx1NkUzOFx1NjgwN1x1NUMzMVx1NjYyRlx1OTk5Nlx1NkIyMVx1NjM4OFx1NEU4OFx1MzAwMiAqL1xuICAgIGNvbnN0IGhpdE1pZCA9IGN1cnNvcj8ubGFzdE1pZCA/PyBudWxsXG4gICAgY29uc3QgY29sbGVjdGVkOiBGZWVkUmVjb3JkW10gPSBbXVxuICAgIGxldCBzZXE6IG51bWJlciB8IHVuZGVmaW5lZFxuICAgIGxldCBmZXRjaGVkID0gMFxuICAgIGxldCBoaXQgPSBmYWxzZVxuICAgIGxldCByZWFjaGVkRW5kID0gZmFsc2VcblxuICAgIHdoaWxlIChmZXRjaGVkIDwgY2FwKSB7XG4gICAgICBpZiAocmVxdWVzdHMgPiAwKSBhd2FpdCBzbGVlcChyZXF1ZXN0SW50ZXJ2YWxNcylcbiAgICAgIGNvbnN0IGNvdW50ID0gTWF0aC5taW4ocGFnZVNpemUsIGNhcCAtIGZldGNoZWQpXG4gICAgICBsZXQgcGFnZTogSGlzdG9yeU1zZ1tdXG4gICAgICB0cnkge1xuICAgICAgICBwYWdlID0gYXdhaXQgZmV0Y2hQYWdlKGpvYi5jaGF0SWQsIHsgc2VxLCBjb3VudCB9KVxuICAgICAgICByZXF1ZXN0cyArPSAxXG4gICAgICB9IGNhdGNoIChlcnJvcikge1xuICAgICAgICBsb2c/Lndhcm4oXG4gICAgICAgICAgYFx1NTZERVx1ODg2NSAke2pvYi5jaGF0SWR9IFx1N0IyQyAke3JlcXVlc3RzICsgMX0gXHU2QjIxXHU4QkY3XHU2QzQyXHU1OTMxXHU4RDI1XHVGRjFBJHtlcnJvciBpbnN0YW5jZW9mIEVycm9yID8gZXJyb3IubWVzc2FnZSA6IFN0cmluZyhlcnJvcil9YCxcbiAgICAgICAgKVxuICAgICAgICByZXR1cm5cbiAgICAgIH1cblxuICAgICAgaWYgKHBhZ2UubGVuZ3RoID09PSAwKSB7XG4gICAgICAgIHJlYWNoZWRFbmQgPSB0cnVlXG4gICAgICAgIGJyZWFrXG4gICAgICB9XG5cbiAgICAgIGNvbnN0IHJlY29yZHMgPSBwYWdlLm1hcCgobXNnKSA9PiB0b0ZlZWRSZWNvcmQobXNnLCBqb2IuY2hhdElkLCBqb2IucmVhc29uLCB7IHNlbGZVaW4gfSkpXG4gICAgICBmZWVkLmFwcGVuZElmQWJzZW50KHJlY29yZHMpXG4gICAgICBjb2xsZWN0ZWQucHVzaCguLi5yZWNvcmRzKVxuICAgICAgZmV0Y2hlZCArPSBwYWdlLmxlbmd0aFxuICAgICAgZW1pdCh7IGNoYXRJZDogam9iLmNoYXRJZCwgZG9uZTogZmV0Y2hlZCwgdG90YWw6IGNhcCB9KVxuXG4gICAgICBpZiAoaGl0TWlkICE9PSBudWxsICYmIHBhZ2Uuc29tZSgobXNnKSA9PiBTdHJpbmcobXNnLm1lc3NhZ2VfaWQgPz8gbXNnLnJlYWxfaWQgPz8gJycpID09PSBoaXRNaWQpKSB7XG4gICAgICAgIGhpdCA9IHRydWVcbiAgICAgICAgYnJlYWtcbiAgICAgIH1cblxuICAgICAgY29uc3QgbmV4dFNlcSA9IG9sZGVzdFNlcShwYWdlKVxuICAgICAgaWYgKHBhZ2UubGVuZ3RoIDwgY291bnQgfHwgbmV4dFNlcSA9PT0gbnVsbCB8fCBuZXh0U2VxID09PSBzZXEpIHtcbiAgICAgICAgcmVhY2hlZEVuZCA9IHRydWVcbiAgICAgICAgYnJlYWtcbiAgICAgIH1cbiAgICAgIHNlcSA9IG5leHRTZXFcbiAgICB9XG5cbiAgICAvLyBcdTZDQTFcdTU0N0RcdTRFMkRcdTZFMzhcdTY4MDdcdUZGMUFcdTg5ODFcdTRFNDhcdThEODVcdTRFODZcdTRFMEFcdTk2NTBcdUZGMENcdTg5ODFcdTRFNDhcdTdGNTFcdTUxNzNcdTVDMzFcdThGRDlcdTRFNDhcdTU5MUFcdUZGMENcdTRFMjRcdTc5Q0RcdTkwRkRcdTg5ODFcdTc1NTlcdTc1RDVcbiAgICBpZiAoIWhpdCkge1xuICAgICAgaWYgKGZldGNoZWQgPj0gY2FwKSB7XG4gICAgICAgIGdhcHMucmVjb3JkKHsgY2hhdElkOiBqb2IuY2hhdElkLCBhdDogbm93KCksIHJlYXNvbjogR0FQX1JFQVNPTi5saW1pdCwgYmY6IGpvYi5yZWFzb24gfSlcbiAgICAgIH0gZWxzZSBpZiAocmVhY2hlZEVuZCkge1xuICAgICAgICBnYXBzLnJlY29yZCh7XG4gICAgICAgICAgY2hhdElkOiBqb2IuY2hhdElkLFxuICAgICAgICAgIGF0OiBub3coKSxcbiAgICAgICAgICByZWFzb246XG4gICAgICAgICAgICBoaXRNaWQgPT09IG51bGxcbiAgICAgICAgICAgICAgPyBqb2IucmVhc29uID09PSAnZ3JhbnQnXG4gICAgICAgICAgICAgICAgPyBHQVBfUkVBU09OLmdyYW50RW5kXG4gICAgICAgICAgICAgICAgOiBHQVBfUkVBU09OLnN0YXJ0RW5kXG4gICAgICAgICAgICAgIDogR0FQX1JFQVNPTi5jdXJzb3JNaXNzLFxuICAgICAgICAgIGZyb21NaWQ6IGhpdE1pZCxcbiAgICAgICAgICBiZjogam9iLnJlYXNvbixcbiAgICAgICAgfSlcbiAgICAgIH1cbiAgICB9XG5cbiAgICAvLyBcdTZFMzhcdTY4MDdcdTUzRDZcdTMwMENcdTY3MkNcdTZCMjFcdTYyQzlcdTUyMzBcdTc2ODRcdTY3MDBcdTY1QjBcdTRFMDBcdTY3NjFcdTMwMERcdUZGMUFcdTRFMEJcdTZCMjFcdTVGMDBcdTY3M0EvXHU5MUNEXHU4RkRFXHU0RUNFXHU4RkQ5XHU5MUNDXHU1RjgwXHU0RTBBXHU2M0E1XG4gICAgaWYgKGNvbGxlY3RlZC5sZW5ndGggPiAwKSB7XG4gICAgICBsZXQgbmV3ZXN0ID0gY29sbGVjdGVkWzBdIGFzIEZlZWRSZWNvcmRcbiAgICAgIGZvciAoY29uc3QgcmVjIG9mIGNvbGxlY3RlZCkgaWYgKHJlYy5hdCA+PSBuZXdlc3QuYXQpIG5ld2VzdCA9IHJlY1xuICAgICAgY3Vyc29ycy5zZXQoam9iLmNoYXRJZCwgeyBsYXN0TWlkOiBuZXdlc3QubWlkLCBsYXN0U2VxOiBuZXdlc3Quc2VxLCBsYXN0QXQ6IG5ld2VzdC5hdCB9IHNhdGlzZmllcyBDdXJzb3IpXG4gICAgfVxuICB9XG5cbiAgLyoqXG4gICAqIFx1OEREMVx1NEUwMFx1NEUyQVx1NEY1Q1x1NEUxQVx1RkYxQVx1NEVGQlx1NEY1NVx1NUYwMlx1NUUzOFx1OTBGRFx1NTNFQVx1OEJCMFx1NjVFNVx1NUZEN1x1RkYwQ1x1NEZERFx1OEJDMVx1OTYxRlx1NTIxN1x1NEUwRFx1NjVBRFx1MzAwMlxuICAgKiBAcGFyYW0gam9iIFx1NEY1Q1x1NEUxQVx1MzAwMlxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcbiAgICovXG4gIGFzeW5jIGZ1bmN0aW9uIHJ1bihqb2I6IHsgY2hhdElkOiBzdHJpbmc7IHJlYXNvbjogQmFja2ZpbGxSZWFzb24gfSk6IFByb21pc2U8dm9pZD4ge1xuICAgIGxldCBlcnJvciA9IGZhbHNlXG4gICAgdHJ5IHtcbiAgICAgIGF3YWl0IGJhY2tmaWxsQ2hhdChqb2IpXG4gICAgfSBjYXRjaCAoZXJyKSB7XG4gICAgICBlcnJvciA9IHRydWVcbiAgICAgIGxvZz8ud2FybihgXHU1NkRFXHU4ODY1ICR7am9iLmNoYXRJZH0gXHU1RjAyXHU1RTM4XHVGRjFBJHtlcnIgaW5zdGFuY2VvZiBFcnJvciA/IGVyci5tZXNzYWdlIDogU3RyaW5nKGVycil9YClcbiAgICB9IGZpbmFsbHkge1xuICAgICAgZW1pdERvbmUoeyBjaGF0SWQ6IGpvYi5jaGF0SWQsIHJlYXNvbjogam9iLnJlYXNvbiwgZXJyb3IgfSlcbiAgICB9XG4gIH1cblxuICByZXR1cm4ge1xuICAgIGVucXVldWUoam9iOiB7IGNoYXRJZDogc3RyaW5nOyByZWFzb246IEJhY2tmaWxsUmVhc29uIH0pOiB2b2lkIHtcbiAgICAgIHRhaWwgPSB0YWlsLnRoZW4oKCkgPT4gcnVuKGpvYikpXG4gICAgfSxcblxuICAgIG9uUHJvZ3Jlc3MoY2I6IChwcm9ncmVzczogQmFja2ZpbGxQcm9ncmVzcykgPT4gdm9pZCk6IHZvaWQge1xuICAgICAgcHJvZ3Jlc3NDYnMucHVzaChjYilcbiAgICB9LFxuXG4gICAgb25Eb25lKGNiOiAoZG9uZTogQmFja2ZpbGxEb25lKSA9PiB2b2lkKTogdm9pZCB7XG4gICAgICBkb25lQ2JzLnB1c2goY2IpXG4gICAgfSxcblxuICAgIGFzeW5jIGlkbGUoKTogUHJvbWlzZTx2b2lkPiB7XG4gICAgICBhd2FpdCB0YWlsXG4gICAgfSxcbiAgfVxufVxuIiwgIi8vIEx1bWEgXHUwMEI3IFx1NkUzOFx1NjgwN1x1NEUwRVx1N0YzQVx1NTNFM1x1NzY4NFx1NUMwRlx1OEJGQlx1NTE5OVx1NUMwMVx1ODhDNVx1RkYwOFx1N0VBRlx1OTAzQlx1OEY5MVx1RkYwQ1x1NEUwRFx1NEY5RFx1OEQ1NiBEU0ggLyBPbmVCb3RcdUZGMDlcbi8vXG4vLyBcdTRFMjRcdTRFMkFcdTY1ODdcdTRFRjZcdUZGMUFcbi8vICAgY3Vyc29ycy5qc29uICBcdTZCQ0ZcdTRGMUFcdThCRERcdTRFMDBcdTY4M0NcdTZFMzhcdTY4MDdcdUZGMENcdTVFNzNcdTk0RkFcdTYyMTAgeyBcImdyb3VwOjEyM1wiOiB7IGxhc3RNaWQsIGxhc3RTZXEsIGxhc3RBdCB9IH1cdUZGMDhcdThCQkVcdThCQTEgXHUwMEE3NS4zXHVGRjA5XG4vLyAgIGdhcHMuanNvbiAgICAgXHU4ODY1XHU0RTBEXHU1NkRFXHU2NzY1XHU3Njg0XHU3RjNBXHU1M0UzXHU2NTcwXHU3RUM0XHVGRjBDXHU1NkRFXHU3QjU0XHUzMDBDXHU0RTNBXHU0RUMwXHU0RTQ4XHU2NkY0XHU2NUU5L1x1NjdEMFx1NkJCNVx1NjVGNlx1OTVGNFx1NkNBMVx1NjcwOVx1NEU4Nlx1MzAwRFx1RkYwOFx1OEJCRVx1OEJBMSBcdTAwQTc1LjRcdUZGMDlcbi8vXG4vLyBcdThCRkJcdTUxOTlcdTUzRTNcdTVGODRcdUZGMUFcdThGN0RcdTUxNjVcdTRFMDBcdTZCMjFcdThGREJcdTUxODVcdTVCNThcdUZGMENcdTZCQ0ZcdTZCMjFcdTUzRDhcdTY2RjRcdTY1NzRcdTRGNTNcdTUzOUZcdTVCNTBcdTg0M0RcdTc2RDhcdUZGMDhjb3JlL3N0b3JlLnRzIFx1NzY4NCB3cml0ZUpzb25cdUZGMDlcdUZGMUJcbi8vIFx1NjU4N1x1NEVGNlx1NTE5OVx1NTc0Rlx1NjVGNlx1NjMwOVx1N0E3QVx1NjU3MFx1NjM2RVx1NTkwNFx1NzQwNlx1NUU3Nlx1NTQ0QVx1OEI2Nlx1RkYwQ1x1OEZEQlx1N0EwQlx1NEUwRFx1NUQyOVx1MzAwMlxuXG5pbXBvcnQgeyBleGlzdHNTeW5jIH0gZnJvbSAnbm9kZTpmcydcbmltcG9ydCB7IGpvaW4gfSBmcm9tICdub2RlOnBhdGgnXG5cbmltcG9ydCB0eXBlIHsgTG9nU2luayB9IGZyb20gJy4uL2NvcmUvbG9nZ2VyLmpzJ1xuaW1wb3J0IHsgcmVhZEpzb24sIHdyaXRlSnNvbiB9IGZyb20gJy4uL2NvcmUvc3RvcmUuanMnXG5pbXBvcnQgdHlwZSB7IEN1cnNvciwgR2FwIH0gZnJvbSAnLi90eXBlcy5qcydcblxuLyoqIFx1NkUzOFx1NjgwN1x1NTFGQVx1NTNFM1x1RkYxQVx1NTZERVx1ODg2NSB3b3JrZXIgXHU1M0VBXHU3NTI4IGdldCAvIHNldFx1MzAwMiAqL1xuZXhwb3J0IGludGVyZmFjZSBDdXJzb3JTdG9yZSB7XG4gIC8qKiBcdThCRkJcdTY3RDBcdTRGMUFcdThCRERcdTc2ODRcdTZFMzhcdTY4MDdcdUZGMUJcdTZDQTFcdTY3MDlcdThGRDRcdTU2REUgbnVsbFx1MzAwMiAqL1xuICBnZXQoY2hhdElkOiBzdHJpbmcpOiBDdXJzb3IgfCBudWxsXG4gIC8qKiBcdTUxOTlcdTY3RDBcdTRGMUFcdThCRERcdTZFMzhcdTY4MDdcdTVFNzZcdTg0M0RcdTc2RDhcdTMwMDIgKi9cbiAgc2V0KGNoYXRJZDogc3RyaW5nLCBjdXJzb3I6IEN1cnNvcik6IHZvaWRcbiAgLyoqIFx1NTIyMFx1NjM4OVx1NjdEMFx1NEYxQVx1OEJERFx1NkUzOFx1NjgwN1x1NUU3Nlx1ODQzRFx1NzZEOFx1RkYxQlx1NjcyQ1x1Njc2NVx1NkNBMVx1NjcwOVx1NUMzMVx1OEZENFx1NTZERSBmYWxzZVx1MzAwMiAqL1xuICByZW1vdmUoY2hhdElkOiBzdHJpbmcpOiBib29sZWFuXG4gIC8qKiBcdTUyMTdcdTUxRkFcdTUxNjhcdTkwRThcdTZFMzhcdTY4MDdcdUZGMENcdTYzMDkgbGFzdEF0IFx1OTY0RFx1NUU4Rlx1RkYwOFx1NjcwMFx1OEZEMVx1NkQzQlx1OERDM1x1NTcyOFx1NTI0RFx1RkYwQ1x1NEY5Qlx1NUYwMFx1NjczQVx1NTZERVx1ODg2NVx1NjM5Mlx1NEYxOFx1NTE0OFx1N0VBN1x1RkYwOVx1MzAwMiAqL1xuICBsaXN0KCk6IEFycmF5PHsgY2hhdElkOiBzdHJpbmcgfSAmIEN1cnNvcj5cbn1cblxuLyoqIFx1N0YzQVx1NTNFM1x1NTFGQVx1NTNFM1x1MzAwMiAqL1xuZXhwb3J0IGludGVyZmFjZSBHYXBTdG9yZSB7XG4gIC8qKiBcdThGRkRcdTUyQTBcdTRFMDBcdTY3NjFcdTdGM0FcdTUzRTNcdTVFNzZcdTg0M0RcdTc2RDhcdTMwMDIgKi9cbiAgcmVjb3JkKGdhcDogR2FwKTogdm9pZFxuICAvKiogXHU2RTA1XHU3QTdBXHU2N0QwXHU0RjFBXHU4QkREXHU3Njg0XHU3RjNBXHU1M0UzXHU1RTc2XHU4NDNEXHU3NkQ4XHVGRjBDXHU4RkQ0XHU1NkRFXHU1MjIwXHU2Mzg5XHU3Njg0XHU2NzYxXHU2NTcwXHUzMDAyICovXG4gIGNsZWFyKGNoYXRJZDogc3RyaW5nKTogbnVtYmVyXG4gIC8qKiBcdTUyMTdcdTUxRkFcdTdGM0FcdTUzRTNcdUZGMDhcdTUzRUZcdTYzMDlcdTRGMUFcdThCRERcdThGQzdcdTZFRTRcdUZGMDlcdUZGMENcdTYzMDkgYXQgXHU1MzQ3XHU1RThGXHUzMDAyICovXG4gIGxpc3QoY2hhdElkPzogc3RyaW5nKTogR2FwW11cbn1cblxuLyoqIFx1NjI1M1x1NUYwMFx1NkUzOFx1NjgwNyAvIFx1N0YzQVx1NTNFM1x1NUI1OFx1NTBBOFx1OTcwMFx1ODk4MVx1NzY4NFx1NEY5RFx1OEQ1Nlx1MzAwMiAqL1xuZXhwb3J0IGludGVyZmFjZSBTdG9yZU9wdGlvbnMge1xuICAvKiogXHU2M0QyXHU0RUY2XHU2NTcwXHU2MzZFXHU2ODM5XHU3NkVFXHU1RjU1XHVGRjA4Y3Vyc29ycy5qc29uIC8gZ2Fwcy5qc29uIFx1NzZGNFx1NjNBNVx1ODQzRFx1NTcyOFx1NUI4M1x1NEUwQlx1OTc2Mlx1RkYwOVx1MzAwMiAqL1xuICBkYXRhRGlyOiBzdHJpbmdcbiAgLyoqIFx1NjVFNVx1NUZEN1x1NTFGQVx1NTNFM1x1RkYxQVx1NjU4N1x1NEVGNlx1NTE5OVx1NTc0Rlx1NjVGNlx1NTQ0QVx1OEI2Nlx1MzAwMiAqL1xuICBsb2c/OiBMb2dTaW5rXG59XG5cbi8qKiBcdTZFMzhcdTY4MDdcdTY1ODdcdTRFRjZcdTUxODVcdTVCQjlcdUZGMUFcdTVFNzNcdTk0RkFcdTc2ODQgY2hhdElkIFx1MjE5MiBDdXJzb3JcdTMwMDIgKi9cbnR5cGUgQ3Vyc29yRmlsZSA9IFJlY29yZDxzdHJpbmcsIHVua25vd24+XG5cbi8qKiBcdTdGM0FcdTUzRTNcdTY1ODdcdTRFRjZcdTUxODVcdTVCQjlcdUZGMUFcdTRFMDBcdTRFMkFcdTY1NzBcdTdFQzRcdTMwMDIgKi9cbmludGVyZmFjZSBHYXBGaWxlIHtcbiAgZ2Fwcz86IHVua25vd25cbn1cblxuLyoqXG4gKiBcdTYyOEFcdTY3MkFcdTc3RTVcdTUwM0NcdTY1MzZcdTdBODRcdTYyMTBcdTY3MDlcdTk2NTBcdTY1NzBcdTVCNTdcdUZGMENcdTk3NUVcdTY1NzBcdTVCNTdcdThGRDRcdTU2REUgbnVsbFx1MzAwMlxuICogQHBhcmFtIHZhbHVlIFx1NTM5Rlx1NTlDQlx1NTAzQ1x1MzAwMlxuICogQHJldHVybnMgXHU2NTcwXHU1QjU3XHU2MjE2IG51bGxcdTMwMDJcbiAqL1xuZnVuY3Rpb24gbnVtYmVyT3JOdWxsKHZhbHVlOiB1bmtub3duKTogbnVtYmVyIHwgbnVsbCB7XG4gIHJldHVybiB0eXBlb2YgdmFsdWUgPT09ICdudW1iZXInICYmIE51bWJlci5pc0Zpbml0ZSh2YWx1ZSkgPyB2YWx1ZSA6IG51bGxcbn1cblxuLyoqXG4gKiBcdTYyOEFcdTY1ODdcdTRFRjZcdTkxQ0NcdTc2ODRcdTRFMDBcdTY4M0NcdTY1MzZcdTdBODRcdTYyMTAgQ3Vyc29yXHVGRjBDXHU1QjU3XHU2QkI1XHU3QzdCXHU1NzhCXHU0RTBEXHU1QkY5XHU0RTAwXHU1RjhCXHU2MzA5XHU5RUQ4XHU4QkE0XHU1MDNDXHUzMDAyXG4gKiBAcGFyYW0gcmF3IFx1NTM5Rlx1NTlDQlx1NTAzQ1x1MzAwMlxuICogQHJldHVybnMgXHU2NTM2XHU3QTg0XHU1NDBFXHU3Njg0XHU2RTM4XHU2ODA3XHUzMDAyXG4gKi9cbmZ1bmN0aW9uIG5vcm1hbGl6ZUN1cnNvcihyYXc6IHVua25vd24pOiBDdXJzb3Ige1xuICBjb25zdCBzcmMgPSAocmF3ICYmIHR5cGVvZiByYXcgPT09ICdvYmplY3QnID8gcmF3IDoge30pIGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+XG4gIHJldHVybiB7XG4gICAgbGFzdE1pZDogdHlwZW9mIHNyYy5sYXN0TWlkID09PSAnc3RyaW5nJyAmJiBzcmMubGFzdE1pZCAhPT0gJycgPyBzcmMubGFzdE1pZCA6IG51bGwsXG4gICAgbGFzdFNlcTogbnVtYmVyT3JOdWxsKHNyYy5sYXN0U2VxKSxcbiAgICBsYXN0QXQ6IG51bWJlck9yTnVsbChzcmMubGFzdEF0KSA/PyAwLFxuICB9XG59XG5cbi8qKlxuICogXHU2MjhBXHU2NTg3XHU0RUY2XHU5MUNDXHU3Njg0XHU0RTAwXHU2NzYxXHU2NTM2XHU3QTg0XHU2MjEwIEdhcFx1RkYwQ1x1N0YzQVx1NTE3M1x1OTUyRVx1NUI1N1x1NkJCNVx1NzY4NFx1NzZGNFx1NjNBNVx1NEUyMlx1NUYwM1x1RkYwOFx1OEZENFx1NTZERSBudWxsXHVGRjA5XHUzMDAyXG4gKiBAcGFyYW0gcmF3IFx1NTM5Rlx1NTlDQlx1NTAzQ1x1MzAwMlxuICogQHJldHVybnMgXHU3RjNBXHU1M0UzXHU2MjE2IG51bGxcdTMwMDJcbiAqL1xuZnVuY3Rpb24gbm9ybWFsaXplR2FwKHJhdzogdW5rbm93bik6IEdhcCB8IG51bGwge1xuICBpZiAoIXJhdyB8fCB0eXBlb2YgcmF3ICE9PSAnb2JqZWN0JykgcmV0dXJuIG51bGxcbiAgY29uc3Qgc3JjID0gcmF3IGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+XG4gIGlmICh0eXBlb2Ygc3JjLmNoYXRJZCAhPT0gJ3N0cmluZycgfHwgc3JjLmNoYXRJZCA9PT0gJycpIHJldHVybiBudWxsXG4gIGlmICh0eXBlb2Ygc3JjLnJlYXNvbiAhPT0gJ3N0cmluZycpIHJldHVybiBudWxsXG4gIGlmICh0eXBlb2Ygc3JjLmF0ICE9PSAnbnVtYmVyJyB8fCAhTnVtYmVyLmlzRmluaXRlKHNyYy5hdCkpIHJldHVybiBudWxsXG4gIGNvbnN0IGJmID0gc3JjLmJmID09PSAnZ3JhbnQnIHx8IHNyYy5iZiA9PT0gJ3Jlc3RhcnQnIHx8IHNyYy5iZiA9PT0gJ3JlY29ubmVjdCcgPyBzcmMuYmYgOiAnZ3JhbnQnXG4gIHJldHVybiB7XG4gICAgY2hhdElkOiBzcmMuY2hhdElkLFxuICAgIGF0OiBzcmMuYXQsXG4gICAgcmVhc29uOiBzcmMucmVhc29uLFxuICAgIGZyb21NaWQ6IHR5cGVvZiBzcmMuZnJvbU1pZCA9PT0gJ3N0cmluZycgPyBzcmMuZnJvbU1pZCA6IG51bGwsXG4gICAgYmYsXG4gICAgZnJvbUF0OiBudW1iZXJPck51bGwoc3JjLmZyb21BdCksXG4gICAgdG9BdDogbnVtYmVyT3JOdWxsKHNyYy50b0F0KSxcbiAgfVxufVxuXG4vKipcbiAqIFx1NjI1M1x1NUYwMFx1NkUzOFx1NjgwN1x1NUI1OFx1NTBBOFx1RkYxQVx1NTQyRlx1NTJBOFx1NjVGNlx1OEY3RFx1NTE2NSBjdXJzb3JzLmpzb25cdUZGMENcdTUzRDhcdTY2RjRcdTUzNzNcdTY1NzRcdTRGNTNcdTg0M0RcdTc2RDhcdTMwMDJcbiAqIEBwYXJhbSBvcHRpb25zIFx1ODlDMSBTdG9yZU9wdGlvbnNcdTMwMDJcbiAqIEByZXR1cm5zIFx1NkUzOFx1NjgwN1x1NTFGQVx1NTNFM1x1MzAwMlxuICovXG5leHBvcnQgZnVuY3Rpb24gb3BlbkN1cnNvcnMob3B0aW9uczogU3RvcmVPcHRpb25zKTogQ3Vyc29yU3RvcmUge1xuICBjb25zdCBmaWxlID0gam9pbihvcHRpb25zLmRhdGFEaXIsICdjdXJzb3JzLmpzb24nKVxuICBjb25zdCBmYWxsYmFjazogQ3Vyc29yRmlsZSA9IHt9XG4gIGNvbnN0IHJhdyA9IHJlYWRKc29uPEN1cnNvckZpbGU+KGZpbGUsIGZhbGxiYWNrKVxuICBpZiAocmF3ID09PSBmYWxsYmFjayAmJiBleGlzdHNTeW5jKGZpbGUpKSBvcHRpb25zLmxvZz8ud2FybihgY3Vyc29ycy5qc29uIFx1OEJGQlx1NTNENlx1NTkzMVx1OEQyNVx1RkYwQ1x1NURGMlx1NjMwOVx1N0E3QVx1NkUzOFx1NjgwN1x1NTkwNFx1NzQwNlx1RkYxQSR7ZmlsZX1gKVxuXG4gIC8qKiBcdTUxODVcdTVCNThcdTcwRURcdTY1NzBcdTYzNkVcdUZGMUF3b3JrZXIgXHU2QkNGXHU5ODc1XHU5MEZEXHU4OTgxIGdldFx1RkYwQ1x1NEUwRFx1NzhCMFx1NzhDMVx1NzZEOFx1MzAwMiAqL1xuICBjb25zdCB0YWJsZSA9IG5ldyBNYXA8c3RyaW5nLCBDdXJzb3I+KClcbiAgZm9yIChjb25zdCBbY2hhdElkLCB2YWx1ZV0gb2YgT2JqZWN0LmVudHJpZXMocmF3ID8/IHt9KSkgdGFibGUuc2V0KGNoYXRJZCwgbm9ybWFsaXplQ3Vyc29yKHZhbHVlKSlcblxuICAvKipcbiAgICogXHU2MjhBXHU1MTg1XHU1QjU4XHU2NTc0XHU0RjUzXHU1MTk5XHU2MjEwIGN1cnNvcnMuanNvblx1RkYwOFx1NTM5Rlx1NUI1MFx1NTE5OVx1RkYwOVx1MzAwMlxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcbiAgICovXG4gIGZ1bmN0aW9uIHBlcnNpc3QoKTogdm9pZCB7XG4gICAgY29uc3Qgb3V0OiBSZWNvcmQ8c3RyaW5nLCBDdXJzb3I+ID0ge31cbiAgICBmb3IgKGNvbnN0IFtjaGF0SWQsIGN1cnNvcl0gb2YgdGFibGUpIG91dFtjaGF0SWRdID0gY3Vyc29yXG4gICAgd3JpdGVKc29uKGZpbGUsIG91dClcbiAgfVxuXG4gIHJldHVybiB7XG4gICAgZ2V0KGNoYXRJZDogc3RyaW5nKTogQ3Vyc29yIHwgbnVsbCB7XG4gICAgICByZXR1cm4gdGFibGUuZ2V0KGNoYXRJZCkgPz8gbnVsbFxuICAgIH0sXG5cbiAgICBzZXQoY2hhdElkOiBzdHJpbmcsIGN1cnNvcjogQ3Vyc29yKTogdm9pZCB7XG4gICAgICB0YWJsZS5zZXQoY2hhdElkLCBub3JtYWxpemVDdXJzb3IoY3Vyc29yKSlcbiAgICAgIHBlcnNpc3QoKVxuICAgIH0sXG5cbiAgICByZW1vdmUoY2hhdElkOiBzdHJpbmcpOiBib29sZWFuIHtcbiAgICAgIGlmICghdGFibGUuZGVsZXRlKGNoYXRJZCkpIHJldHVybiBmYWxzZVxuICAgICAgcGVyc2lzdCgpXG4gICAgICByZXR1cm4gdHJ1ZVxuICAgIH0sXG5cbiAgICBsaXN0KCk6IEFycmF5PHsgY2hhdElkOiBzdHJpbmcgfSAmIEN1cnNvcj4ge1xuICAgICAgcmV0dXJuIFsuLi50YWJsZS5lbnRyaWVzKCldLm1hcCgoW2NoYXRJZCwgY3Vyc29yXSkgPT4gKHsgY2hhdElkLCAuLi5jdXJzb3IgfSkpLnNvcnQoKGEsIGIpID0+IGIubGFzdEF0IC0gYS5sYXN0QXQpXG4gICAgfSxcbiAgfVxufVxuXG4vKipcbiAqIFx1NjI1M1x1NUYwMFx1N0YzQVx1NTNFM1x1NUI1OFx1NTBBOFx1RkYxQVx1NTQyRlx1NTJBOFx1NjVGNlx1OEY3RFx1NTE2NSBnYXBzLmpzb25cdUZGMENcdThGRkRcdTUyQTBcdTUzNzNcdTY1NzRcdTRGNTNcdTg0M0RcdTc2RDhcdTMwMDJcbiAqIEBwYXJhbSBvcHRpb25zIFx1ODlDMSBTdG9yZU9wdGlvbnNcdTMwMDJcbiAqIEByZXR1cm5zIFx1N0YzQVx1NTNFM1x1NTFGQVx1NTNFM1x1MzAwMlxuICovXG5leHBvcnQgZnVuY3Rpb24gb3BlbkdhcHMob3B0aW9uczogU3RvcmVPcHRpb25zKTogR2FwU3RvcmUge1xuICBjb25zdCBmaWxlID0gam9pbihvcHRpb25zLmRhdGFEaXIsICdnYXBzLmpzb24nKVxuICBjb25zdCBmYWxsYmFjazogR2FwRmlsZSA9IHsgZ2FwczogW10gfVxuICBjb25zdCByYXcgPSByZWFkSnNvbjxHYXBGaWxlPihmaWxlLCBmYWxsYmFjaylcbiAgaWYgKHJhdyA9PT0gZmFsbGJhY2sgJiYgZXhpc3RzU3luYyhmaWxlKSkgb3B0aW9ucy5sb2c/Lndhcm4oYGdhcHMuanNvbiBcdThCRkJcdTUzRDZcdTU5MzFcdThEMjVcdUZGMENcdTVERjJcdTYzMDlcdTdBN0FcdTdGM0FcdTUzRTNcdTU5MDRcdTc0MDZcdUZGMUEke2ZpbGV9YClcblxuICAvKiogXHU1MTg1XHU1QjU4XHU5MUNDXHU3Njg0XHU3RjNBXHU1M0UzXHU1MjE3XHU4ODY4XHVGRjA4XHU2MzA5XHU4RkZEXHU1MkEwXHU5ODdBXHU1RThGXHVGRjA5XHUzMDAyICovXG4gIGNvbnN0IGl0ZW1zOiBHYXBbXSA9IFtdXG4gIGlmIChBcnJheS5pc0FycmF5KHJhdz8uZ2FwcykpIHtcbiAgICBmb3IgKGNvbnN0IHZhbHVlIG9mIHJhdy5nYXBzKSB7XG4gICAgICBjb25zdCBnYXAgPSBub3JtYWxpemVHYXAodmFsdWUpXG4gICAgICBpZiAoZ2FwKSBpdGVtcy5wdXNoKGdhcClcbiAgICB9XG4gIH1cblxuICAvKipcbiAgICogXHU2MjhBXHU1MTg1XHU1QjU4XHU2NTc0XHU0RjUzXHU1MTk5XHU2MjEwIGdhcHMuanNvblx1RkYwOFx1NTM5Rlx1NUI1MFx1NTE5OVx1RkYwOVx1MzAwMlxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcbiAgICovXG4gIGZ1bmN0aW9uIHBlcnNpc3QoKTogdm9pZCB7XG4gICAgd3JpdGVKc29uKGZpbGUsIHsgZ2FwczogaXRlbXMgfSlcbiAgfVxuXG4gIHJldHVybiB7XG4gICAgcmVjb3JkKGdhcDogR2FwKTogdm9pZCB7XG4gICAgICBjb25zdCBub3JtYWxpemVkID0gbm9ybWFsaXplR2FwKGdhcClcbiAgICAgIGlmIChub3JtYWxpemVkID09PSBudWxsKSByZXR1cm5cbiAgICAgIGl0ZW1zLnB1c2gobm9ybWFsaXplZClcbiAgICAgIHBlcnNpc3QoKVxuICAgIH0sXG5cbiAgICBjbGVhcihjaGF0SWQ6IHN0cmluZyk6IG51bWJlciB7XG4gICAgICBsZXQgcmVtb3ZlZCA9IDBcbiAgICAgIGZvciAobGV0IGkgPSBpdGVtcy5sZW5ndGggLSAxOyBpID49IDA7IGkgLT0gMSkge1xuICAgICAgICBpZiAoaXRlbXNbaV0/LmNoYXRJZCAhPT0gY2hhdElkKSBjb250aW51ZVxuICAgICAgICBpdGVtcy5zcGxpY2UoaSwgMSlcbiAgICAgICAgcmVtb3ZlZCArPSAxXG4gICAgICB9XG4gICAgICBpZiAocmVtb3ZlZCA+IDApIHBlcnNpc3QoKVxuICAgICAgcmV0dXJuIHJlbW92ZWRcbiAgICB9LFxuXG4gICAgbGlzdChjaGF0SWQ/OiBzdHJpbmcpOiBHYXBbXSB7XG4gICAgICBjb25zdCBvdXQgPSBjaGF0SWQgPT09IHVuZGVmaW5lZCA/IFsuLi5pdGVtc10gOiBpdGVtcy5maWx0ZXIoKGdhcCkgPT4gZ2FwLmNoYXRJZCA9PT0gY2hhdElkKVxuICAgICAgcmV0dXJuIG91dC5zb3J0KChhLCBiKSA9PiBhLmF0IC0gYi5hdClcbiAgICB9LFxuICB9XG59XG4iLCAiLy8gTHVtYSBcdTAwQjcgZmVlZCBcdTVCNThcdTUwQThcdUZGMUFcdTYzODhcdTY3NDNcdTRGMUFcdThCRERcdTc2ODRcdTUxNjhcdTkxQ0ZcdTRFOEJcdTRFRjZcdUZGMENcdTYzMDlcdTU5MjlcdTUyMDZcdTcyNDcgYXBwZW5kLW9ubHlcdUZGMDhcdTY3MkNcdTVDNDJcdTRFMERcdTRGOURcdThENTYgRFNIIC8gT25lQm90XHVGRjA5XG4vL1xuLy8gXHU4QkJFXHU4QkExXHU4OUMxXHUzMDBBUVEgXHU2RDg4XHU2MDZGXHU2M0E1XHU2NTM2XHU0RTBFXHU1QjU4XHU1MEE4XHU2NzNBXHU1MjM2XHUzMDBCXHUwMEE3XHU0RTA5XHVGRjFBXG4vLyAgIC0gXHU0RTAwXHU4ODRDXHU0RTAwXHU2NzYxIEpTT05cdUZGMENcdTg0M0RcdTU3MjggPGRhdGFEaXI+L2ZlZWQvWVlZWS1NTS1ERC5qc29ubFx1RkYwQ1x1NjMwOVx1NTE5OVx1NTE2NVx1NjVGNlx1NTIzQlx1NTIwNlx1NzI0N1x1RkYxQlxuLy8gICAtIFx1ODQzRFx1NzZEOFx1OTg3QVx1NUU4Rlx1NjYyRlx1NTIzMFx1OEZCRVx1OTg3QVx1NUU4Rlx1RkYwQ1x1OEJGQlx1NTNENlx1N0FFRlx1NEUwMFx1NUY4Qlx1NjMwOSBhdCBcdTYzOTJcdTVFOEZcdUZGMDhcdTU2REVcdTg4NjVcdTRGMUFcdTYzRDJcdTUxNjVcdTY2RjRcdTY1RTlcdTc2ODRcdTZEODhcdTYwNkZcdUZGMDlcdUZGMUJcbi8vICAgLSBcdTVFNDJcdTdCNDkga2V5ID0gY2hhdElkICsgJyMnICsgKG1pZCB8fCBzZXEgfHwgc2hhMShhdHx1aWR8dGV4dCkpXHVGRjBDXHU1NkRFXHU4ODY1XHU0RTBFXHU1QjlFXHU2NUY2XHU2RDQxXHU1RkM1XHU3MTM2XHU5MUNEXHU1M0UwXHVGRjFCXG4vLyAgIC0gXHU1MTg1XHU1QjU4XHU3RjEzXHU1MUIyXHU2Mjc5XHU5MUNGXHU1MTk5XHVGRjA4MjAwbXMgXHU2MjE2IDUwIFx1Njc2MVx1RkYwOVx1RkYwQ2ZsdXNoIFx1OEQyM1x1NEVGQlx1NEVBNFx1N0VEOVx1NUJCRlx1NEUzQlx1NzUxRlx1NTQ3RFx1NTQ2OFx1NjcxRlx1RkYwQ1x1NEUwRFx1NjMwMiBwcm9jZXNzLm9uKCdleGl0JylcdUZGMUJcbi8vICAgLSBcdTU0MkZcdTUyQThcdTY1RjZcdTdFRDlcdTMwMENcdTZDQTFcdTY3MDlcdTYzNjJcdTg4NENcdTdFRDNcdTVDM0VcdTMwMERcdTc2ODRcdTUyMDZcdTcyNDdcdTg4NjVcdTRFMDBcdTRFMkEgJ1xcbidcdUZGMENcdTkwN0ZcdTUxNERcdTVEMjlcdTZFODNcdTc1NTlcdTRFMEJcdTc2ODRcdTUzNEFcdTg4NENcdTU0MUVcdTYzODlcdTkxQ0RcdTU0MkZcdTU0MEVcdTc2ODRcdTdCMkNcdTRFMDBcdTY3NjFcdThCQjBcdTVGNTVcdUZGMUJcbi8vICAgLSBcdTUzNTVcdThGREJcdTdBMEJcdTUxOTlcdTUwNDdcdThCQkVcdUZGMUFcdTU5MUFcdTVCOUVcdTRGOEJcdTRGMUFcdTY0OUVcdTVFNDJcdTdCNDlcdTdEMjJcdTVGMTVcdUZGMENcdTY3MkNcdTVDNDJcdTRFMERcdTUwNUFcdTUyMDZcdTVFMDNcdTVGMEZcdTMwMDJcblxuaW1wb3J0IHsgY3JlYXRlSGFzaCB9IGZyb20gJ25vZGU6Y3J5cHRvJ1xuaW1wb3J0IHtcbiAgY2xvc2VTeW5jLFxuICBta2RpclN5bmMsXG4gIG9wZW5TeW5jLFxuICByZWFkRmlsZVN5bmMsXG4gIHJlYWRkaXJTeW5jLFxuICByZWFkU3luYyxcbiAgcmVuYW1lU3luYyxcbiAgc3RhdFN5bmMsXG4gIHVubGlua1N5bmMsXG4gIHdyaXRlRmlsZVN5bmMsXG4gIHdyaXRlU3luYyxcbn0gZnJvbSAnbm9kZTpmcydcbmltcG9ydCB7IGFwcGVuZEZpbGUgfSBmcm9tICdub2RlOmZzL3Byb21pc2VzJ1xuaW1wb3J0IHsgam9pbiB9IGZyb20gJ25vZGU6cGF0aCdcblxuaW1wb3J0IHR5cGUgeyBMb2dTaW5rIH0gZnJvbSAnLi4vY29yZS9sb2dnZXIuanMnXG5pbXBvcnQgdHlwZSB7IEZlZWRSZWNvcmQgfSBmcm9tICcuL3R5cGVzLmpzJ1xuXG4vKiogXHU2NUU1XHU1MjA2XHU3MjQ3XHU2NTg3XHU0RUY2XHU1NDBEXHVGRjFBZmVlZC9ZWVlZLU1NLURELmpzb25sXHUzMDAyICovXG5jb25zdCBTSEFSRF9QQVRURVJOID0gL15cXGR7NH0tXFxkezJ9LVxcZHsyfVxcLmpzb25sJC9cblxuLyoqIFx1NTQyRlx1NTJBOFx1NjVGNlx1OTFDRFx1NUVGQVx1NUU0Mlx1N0I0OVx1N0QyMlx1NUYxNVx1NTZERVx1NjUzRVx1NzY4NFx1NjcwMFx1OEZEMVx1NTkyOVx1NjU3MFx1MzAwMiAqL1xuY29uc3QgSU5ERVhfREFZUyA9IDJcblxuLyoqIFx1OEJGQlx1NTNENlx1NjVGNlx1N0I1Qlx1OTAwOVx1NzUyOFx1NzY4NFx1NEUwMFx1N0VDNFx1Njc2MVx1NEVGNlx1RkYwOFx1NTE2OFx1OTBFOFx1NTNFRlx1OTAwOVx1RkYwQ1x1OTBGRFx1N0VEOVx1NUMzMVx1NjYyRlx1NEVBNFx1OTZDNlx1RkYwOVx1MzAwMiAqL1xuZXhwb3J0IGludGVyZmFjZSBSZWFkT3B0aW9ucyB7XG4gIC8qKiBcdThENzdcdTU5Q0JcdTRFOEJcdTRFRjZcdTY1RjZcdTk1RjRcdUZGMDhcdTU0MkJcdUZGMDlcdTMwMDIgKi9cbiAgZnJvbUF0PzogbnVtYmVyXG4gIC8qKiBcdTdFRDNcdTY3NUZcdTRFOEJcdTRFRjZcdTY1RjZcdTk1RjRcdUZGMDhcdTU0MkJcdUZGMDlcdTMwMDIgKi9cbiAgdG9BdD86IG51bWJlclxuICAvKiogXHU1M0VBXHU1M0Q2XHU2MzA5IGF0IFx1NTM0N1x1NUU4Rlx1NTQwRVx1NzY4NFx1NjcwMFx1NTQwRSBsaW1pdCBcdTY3NjFcdUZGMDhcdTUzNzNcdTMwMENcdTY3MDBcdThGRDEgTiBcdTY3NjFcdTMwMERcdUZGMDlcdTMwMDIgKi9cbiAgbGltaXQ/OiBudW1iZXJcbn1cblxuLyoqIGZlZWQgXHU1MUZBXHU1M0UzXHVGRjFBXHU1MTk5XHU1MTY1XHUzMDAxXHU4QkZCXHU1M0Q2XHUzMDAxXHU2NEE0XHU1NkRFXHU1ODkzXHU3ODkxXHUzMDAxXHU1MjM3XHU3NkQ4XHUzMDAyICovXG5leHBvcnQgaW50ZXJmYWNlIEZlZWQge1xuICAvKiogXHU1QjlFXHU2NUY2XHU4REVGXHU1Rjg0XHVGRjFBXHU1M0JCXHU5MUNEXHU1NDBFXHU4RkRCXHU3RjEzXHU1MUIyXHVGRjBDXHU4RkQ0XHU1NkRFXHU2NUIwXHU1ODlFXHU2NzYxXHU2NTcwXHVGRjA4XHU1RTQyXHU3QjQ5XHU1NDdEXHU0RTJEXHU0RTBEXHU4QkExXHVGRjA5XHUzMDAyICovXG4gIGFwcGVuZChyZWNzOiBGZWVkUmVjb3JkW10pOiBudW1iZXJcbiAgLyoqIFx1NTZERVx1ODg2NVx1OERFRlx1NUY4NFx1RkYxQVx1NTQwQ1x1NEUwQVx1RkYwQ1x1OEJFRFx1NEU0OVx1NEUwQVx1NUYzQVx1OEMwM1x1MzAwQ1x1NURGMlx1N0VDRlx1NjcwOVx1NUMzMVx1OERGM1x1OEZDN1x1MzAwRFx1MzAwMiAqL1xuICBhcHBlbmRJZkFic2VudChyZWNzOiBGZWVkUmVjb3JkW10pOiBudW1iZXJcbiAgLyoqIFx1NjMwOVx1NEYxQVx1OEJERFx1OEJGQlx1NTNENlx1RkYxQVx1NTNFQVx1NjMwOSBjaGF0SWQgXHU4RkM3XHU2RUU0XHVGRjBDXHU4RjkzXHU1MUZBXHU0RTAwXHU1RjhCXHU2MzA5IGF0IFx1NTM0N1x1NUU4Rlx1MzAwMiAqL1xuICByZWFkKGNoYXRJZDogc3RyaW5nLCBvcHRzPzogUmVhZE9wdGlvbnMpOiBGZWVkUmVjb3JkW11cbiAgLyoqIFx1NjRBNFx1NTZERVx1NTg5M1x1Nzg5MVx1RkYxQVx1NjI4QVx1OEJFNVx1NEYxQVx1OEJERFx1OEJFNSBtaWQgXHU3Njg0XHU4ODRDXHU2NTM5XHU2MjEwIHJlY2FsbGVkOnRydWVcdUZGMENcdTUzOUZcdTY1ODdcdTRGRERcdTc1NTlcdUZGMUJcdTYyN0VcdTRFMERcdTUyMzBcdThGRDRcdTU2REUgZmFsc2VcdTMwMDIgKi9cbiAgbWFya1JlY2FsbGVkKGNoYXRJZDogc3RyaW5nLCBtaWQ6IHN0cmluZyk6IGJvb2xlYW5cbiAgLyoqIFx1NjMwOVx1NEYxQVx1OEJERFx1NkUwNVx1OTY2NFx1RkYxQVx1OTFDRFx1NTE5OVx1NjVFNVx1NTIwNlx1NzI0N1x1NTI1NFx1OTY2NFx1OEJFNVx1NEYxQVx1OEJERFx1NzY4NFx1ODg0Q1x1RkYwOFx1NTE0OFx1NTE5OVx1NEUzNFx1NjVGNlx1NjU4N1x1NEVGNlx1NTE4RFx1NjUzOVx1NTQwRFx1RkYwOVx1RkYwQ1x1OEZENFx1NTZERVx1NTIyMFx1OTY2NFx1Njc2MVx1NjU3MFx1MzAwMiAqL1xuICByZW1vdmVDaGF0KGNoYXRJZDogc3RyaW5nKTogUHJvbWlzZTxudW1iZXI+XG4gIC8qKiBcdTYyOEFcdTdGMTNcdTUxQjJcdTUxNjhcdTkwRThcdTg0M0RcdTc2RDhcdUZGMDhcdTVFNzZcdTUzRDFcdThDMDNcdTc1MjhcdTgxRUFcdTUyQThcdTYzOTJcdTk2MUZcdUZGMENcdTdCNDlcdTc2ODRcdTY2MkZcdTk2MUZcdTUyMTdcdTVDM0VcdUZGMDlcdTMwMDIgKi9cbiAgZmx1c2goKTogUHJvbWlzZTx2b2lkPlxuICAvKiogXHU4RkQwXHU4ODRDXHU2NUY2XHU0RjUzXHU2OEMwXHU2NTcwXHU1QjU3XHVGRjFBXHU4QkZCXHU1M0Q2XHU5MDQ3XHU1MjMwXHU3Njg0XHU1NzRGXHU4ODRDXHU2NTcwXHUzMDAxXHU2NzJBXHU4NDNEXHU3NkQ4XHU2NzYxXHU2NTcwXHUzMDAxXHU2NUU1XHU1MjA2XHU3MjQ3XHU0RTJBXHU2NTcwXHUzMDAyICovXG4gIHN0YXRzKCk6IHsgYmFkTGluZXM6IG51bWJlcjsgYnVmZmVyZWQ6IG51bWJlcjsgZmlsZXM6IG51bWJlciB9XG4gIC8qKiBcdTUwNUNcdTVCOUFcdTY1RjZcdTU2NjhcdTVFNzZcdTVGM0FcdTUyMzYgZmx1c2hcdUZGMENcdTRFNEJcdTU0MEVcdTRFMERcdTUxOERcdTUxOTlcdTc2RDhcdTMwMDIgKi9cbiAgY2xvc2UoKTogUHJvbWlzZTx2b2lkPlxufVxuXG4vKiogXHU2MjUzXHU1RjAwIGZlZWQgXHU5NzAwXHU4OTgxXHU3Njg0XHU0RjlEXHU4RDU2XHUzMDAyICovXG5leHBvcnQgaW50ZXJmYWNlIE9wZW5GZWVkT3B0aW9ucyB7XG4gIC8qKiBcdTYzRDJcdTRFRjZcdTY1NzBcdTYzNkVcdTY4MzlcdTc2RUVcdTVGNTVcdUZGMUJcdTY1RTVcdTUyMDZcdTcyNDdcdTVCOUVcdTk2NDVcdTg0M0RcdTU3MjggPGRhdGFEaXI+L2ZlZWQvIFx1NEUwQlx1MzAwMiAqL1xuICBkYXRhRGlyOiBzdHJpbmdcbiAgLyoqIFx1NTNENlx1NUY1M1x1NTI0RFx1NjVGNlx1NTIzQlx1RkYwQ1x1OUVEOFx1OEJBNCBEYXRlLm5vd1x1RkYxQlx1NkQ0Qlx1OEJENVx1NkNFOFx1NTE2NVx1NTA0N1x1NjVGNlx1OTQ5Rlx1RkYwOFx1NTIwNlx1NzI0N1x1NjVFNVx1NjcxRlx1MzAwMVx1NEZERFx1NzU1OVx1NjcxRlx1OTBGRFx1OTc2MFx1NUI4M1x1RkYwOVx1MzAwMiAqL1xuICBub3c/OiAoKSA9PiBudW1iZXJcbiAgLyoqIFx1NUI5QVx1NjVGNlx1NTIzN1x1NzZEOFx1OTVGNFx1OTY5NFx1RkYwOG1zXHVGRjA5XHVGRjBDXHU5RUQ4XHU4QkE0IDIwMFx1MzAwMiAqL1xuICBmbHVzaEludGVydmFsTXM/OiBudW1iZXJcbiAgLyoqIFx1N0YxM1x1NTFCMlx1NTIzMFx1NTkxQVx1NUMxMVx1Njc2MVx1N0FDQlx1NTM3M1x1NTIzN1x1NzZEOFx1RkYwQ1x1OUVEOFx1OEJBNCA1MFx1MzAwMiAqL1xuICBmbHVzaFRocmVzaG9sZD86IG51bWJlclxuICAvKiogXHU2NUU1XHU1MjA2XHU3MjQ3XHU0RkREXHU3NTU5XHU1OTI5XHU2NTcwXHVGRjBDXHU5RUQ4XHU4QkE0IDMwXHVGRjFCXHU4RDg1XHU2NzFGXHU1NzI4XHU1NDJGXHU1MkE4XHU1NDhDXHU4REU4XHU1OTI5XHU2NUY2XHU1MjIwXHU5NjY0XHUzMDAyICovXG4gIHJldGVudGlvbkRheXM/OiBudW1iZXJcbiAgLyoqIFx1NjVFNVx1NUZEN1x1NTFGQVx1NTNFM1x1RkYxQVx1NTIzN1x1NzZEOFx1NTkzMVx1OEQyNVx1MzAwMVx1NkUwNVx1NzQwNlx1NTkzMVx1OEQyNVx1NjVGNlx1NTQ0QVx1OEI2Nlx1MzAwMiAqL1xuICBsb2c/OiBMb2dTaW5rXG59XG5cbi8qKiBcdTdGMTNcdTUxQjJcdTkxQ0NcdTc2ODRcdTRFMDBcdTY3NjFcdUZGMUFcdTVFMjZcdTRFMEFcdTUxOTlcdTUxNjVcdTVGNTNcdTU5MjlcdUZGMENcdTRGRERcdThCQzFcdThERThcdTU5MjkgZmx1c2ggXHU0RUNEXHU4MEZEXHU1MjA2XHU1MjMwXHU2QjYzXHU3ODZFXHU1MjA2XHU3MjQ3XHUzMDAyICovXG5pbnRlcmZhY2UgUGVuZGluZyB7XG4gIHJlYzogRmVlZFJlY29yZFxuICBkYXk6IHN0cmluZ1xufVxuXG4vKipcbiAqIFx1NUU0Mlx1N0I0OVx1OTUyRVx1RkYxQWNoYXRJZCArICcjJyArIChtaWQgfHwgc2VxIHx8IHNoYTEoYXR8dWlkfHRleHQpKVx1MzAwMlxuICogXHU0RTA5XHU3RUE3XHU1NkRFXHU5MDAwXHU0RkREXHU4QkMxXHUzMDBDbWlkIFx1N0YzQVx1NTkzMVx1OTAwMCBzZXFcdUZGMENcdTRFMjRcdTgwMDVcdTkwRkRcdTdGM0FcdTU5MzFcdTkwMDBcdTUxODVcdTVCQjlcdTU0QzhcdTVFMENcdTMwMERcdTMwMDJcbiAqIEBwYXJhbSByZWMgZmVlZCBcdThCQjBcdTVGNTVcdTMwMDJcbiAqIEByZXR1cm5zIFx1NUU0Mlx1N0I0OVx1OTUyRVx1MzAwMlxuICovXG5leHBvcnQgZnVuY3Rpb24gaWRlbXBvdGVuY3lLZXkocmVjOiBGZWVkUmVjb3JkKTogc3RyaW5nIHtcbiAgY29uc3QgaWQgPVxuICAgIHJlYy5taWQgfHxcbiAgICAocmVjLnNlcSAhPT0gbnVsbCA/IFN0cmluZyhyZWMuc2VxKSA6IGNyZWF0ZUhhc2goJ3NoYTEnKS51cGRhdGUoYCR7cmVjLmF0fXwke3JlYy51aWR9fCR7cmVjLnRleHR9YCkuZGlnZXN0KCdoZXgnKSlcbiAgcmV0dXJuIGAke3JlYy5jaGF0SWR9IyR7aWR9YFxufVxuXG4vKipcbiAqIFx1NjI4QVx1NkJFQlx1NzlEMlx1NjVGNlx1OTVGNFx1NjIzM1x1NjgzQ1x1NUYwRlx1NTMxNlx1NjIxMFx1NjcyQ1x1NTczMFx1NjVFNVx1NjcxRlx1RkYwOHl5eXktTU0tZGRcdUZGMDlcdUZGMENcdTUyMDZcdTcyNDdcdTY1ODdcdTRFRjZcdTU0MERcdTc1MjhcdTMwMDJcbiAqIEBwYXJhbSB0cyBcdTZCRUJcdTc5RDJcdTY1RjZcdTk1RjRcdTYyMzNcdTMwMDJcbiAqIEByZXR1cm5zIFx1NjcyQ1x1NTczMFx1NjVFNVx1NjcxRlx1NUI1N1x1N0IyNlx1NEUzMlx1MzAwMlxuICovXG5mdW5jdGlvbiBkYXlLZXkodHM6IG51bWJlcik6IHN0cmluZyB7XG4gIGNvbnN0IGQgPSBuZXcgRGF0ZSh0cylcbiAgY29uc3QgcGFkID0gKG46IG51bWJlcik6IHN0cmluZyA9PiBTdHJpbmcobikucGFkU3RhcnQoMiwgJzAnKVxuICByZXR1cm4gYCR7ZC5nZXRGdWxsWWVhcigpfS0ke3BhZChkLmdldE1vbnRoKCkgKyAxKX0tJHtwYWQoZC5nZXREYXRlKCkpfWBcbn1cblxuLyoqXG4gKiBcdTg5RTNcdTY3OTBcdTRFMDBcdTg4NEMgSlNPTkxcdUZGMUJcdTdBN0FcdTg4NENcdThGRDRcdTU2REUgbnVsbCBcdTRFMTRcdTRFMERcdTdCOTdcdTU3NEZcdTg4NENcdUZGMENcdTdFRDNcdTY3ODRcdTRFMERcdTVCRjlcdThGRDRcdTU2REUgbnVsbCBcdTRFMTRcdTdCOTdcdTU3NEZcdTg4NENcdTMwMDJcbiAqIEBwYXJhbSBsaW5lIFx1NEUwMFx1ODg0Q1x1NTM5Rlx1NjU4N1x1MzAwMlxuICogQHJldHVybnMgXHU4QkIwXHU1RjU1XHU2MjE2IG51bGxcdTMwMDJcbiAqL1xuZnVuY3Rpb24gcGFyc2VMaW5lKGxpbmU6IHN0cmluZyk6IEZlZWRSZWNvcmQgfCBudWxsIHtcbiAgaWYgKGxpbmUudHJpbSgpID09PSAnJykgcmV0dXJuIG51bGxcbiAgdHJ5IHtcbiAgICBjb25zdCB2YWx1ZSA9IEpTT04ucGFyc2UobGluZSkgYXMgRmVlZFJlY29yZFxuICAgIGlmICh2YWx1ZSAmJiB0eXBlb2YgdmFsdWUuY2hhdElkID09PSAnc3RyaW5nJyAmJiB0eXBlb2YgdmFsdWUuYXQgPT09ICdudW1iZXInKSByZXR1cm4gdmFsdWVcbiAgfSBjYXRjaCB7XG4gICAgLy8gXHU1MzRBXHU4ODRDXHU1MTk5XHU1MTY1XHU2NjJGXHU1RDI5XHU2RTgzXHU1NDBFXHU3Njg0XHU2QjYzXHU1RTM4XHU3M0IwXHU4QzYxXHVGRjBDXHU0RUE0XHU3RUQ5XHU4QzAzXHU3NTI4XHU2NUI5XHU4QkExXHU2NTcwXG4gIH1cbiAgcmV0dXJuIG51bGxcbn1cblxuLyoqXG4gKiBcdTYyNTNcdTVGMDAgZmVlZFx1RkYxQVx1Nzg2RVx1NEZERFx1NzZFRVx1NUY1NVx1NUI1OFx1NTcyOFx1MzAwMVx1NkUwNVx1NzQwNlx1OEQ4NVx1NjcxRlx1NTIwNlx1NzI0N1x1MzAwMVx1OTFDRFx1NjUzRVx1NjcwMFx1OEZEMVx1NEUyNFx1NTkyOVx1OTFDRFx1NUVGQVx1NUU0Mlx1N0I0OVx1N0QyMlx1NUYxNVx1MzAwMlxuICogQHBhcmFtIG9wdGlvbnMgXHU4OUMxIE9wZW5GZWVkT3B0aW9uc1x1MzAwMlxuICogQHJldHVybnMgZmVlZCBcdTUxRkFcdTUzRTNcdTMwMDJcbiAqL1xuZXhwb3J0IGZ1bmN0aW9uIG9wZW5GZWVkKG9wdGlvbnM6IE9wZW5GZWVkT3B0aW9ucyk6IEZlZWQge1xuICBjb25zdCBub3cgPSBvcHRpb25zLm5vdyA/PyBEYXRlLm5vd1xuICBjb25zdCBmbHVzaEludGVydmFsTXMgPSBvcHRpb25zLmZsdXNoSW50ZXJ2YWxNcyA/PyAyMDBcbiAgY29uc3QgZmx1c2hUaHJlc2hvbGQgPSBvcHRpb25zLmZsdXNoVGhyZXNob2xkID8/IDUwXG4gIGNvbnN0IHJldGVudGlvbkRheXMgPSBNYXRoLm1heCgxLCBvcHRpb25zLnJldGVudGlvbkRheXMgPz8gMzApXG4gIGNvbnN0IGxvZyA9IG9wdGlvbnMubG9nXG4gIGNvbnN0IGZlZWREaXIgPSBqb2luKG9wdGlvbnMuZGF0YURpciwgJ2ZlZWQnKVxuICBta2RpclN5bmMoZmVlZERpciwgeyByZWN1cnNpdmU6IHRydWUgfSlcblxuICAvKiogXHU1RTQyXHU3QjQ5XHU3RDIyXHU1RjE1XHVGRjFBXHU1M0VBXHU0RkREXHU3NTU5XHU2NzAwXHU4RkQxXHU0RTI0XHU1OTI5XHU3Njg0IGtleVx1RkYwQ1x1NTQyRlx1NTJBOFx1NjVGNlx1OTFDRFx1NjUzRVx1OTFDRFx1NUVGQVx1MzAwMiAqL1xuICBjb25zdCBpbmRleCA9IG5ldyBTZXQ8c3RyaW5nPigpXG4gIC8qKiBcdTVGODVcdTUxOTlcdTdGMTNcdTUxQjJcdTMwMDIgKi9cbiAgY29uc3QgYnVmZmVyOiBQZW5kaW5nW10gPSBbXVxuICAvKiogXHU2QjYzXHU1NzI4XHU1MTk5XHU1MTY1XHU3OEMxXHU3NkQ4XHU3Njg0XHU0RTAwXHU2Mjc5XHVGRjA4XHU4QkZCXHU1M0Q2XHU2NUY2XHU4OTgxXHU1NDA4XHU1RTc2XHVGRjBDXHU5MDdGXHU1MTREXHU1MjFBIGZsdXNoIFx1NUMzMVx1MzAwQ1x1NkQ4OFx1NTkzMVx1MzAwRFx1RkYwOVx1MzAwMiAqL1xuICBjb25zdCBpbmZsaWdodDogRmVlZFJlY29yZFtdID0gW11cbiAgLyoqIFx1OEJGQlx1NTNENlx1NjVGNlx1OTA0N1x1NTIzMFx1NzY4NFx1NTc0Rlx1ODg0Q1x1RkYwOGZpbGUjbGluZSBcdTUzQkJcdTkxQ0RcdUZGMENcdTkxQ0RcdTU5MEQgcmVhZCBcdTRFMERcdTkxQ0RcdTU5MERcdThCQTFcdTY1NzBcdUZGMDlcdTMwMDIgKi9cbiAgY29uc3QgYmFkS2V5cyA9IG5ldyBTZXQ8c3RyaW5nPigpXG4gIC8qKiBcdTUxOTlcdTUxNjVcdTkwMTRcdTRFMkRcdTg4QUJcdTY0QTRcdTU2REVcdTc2ODRcdThCQjBcdTVGNTVcdUZGMENcdTdCNDlcdThGRDlcdTYyNzlcdTUxOTlcdTVCOENcdTUxOERcdTg4NjVcdTU4OTNcdTc4OTFcdTMwMDIgKi9cbiAgY29uc3QgcGVuZGluZ1JlY2FsbCA9IG5ldyBNYXA8c3RyaW5nLCB7IGNoYXRJZDogc3RyaW5nOyBtaWQ6IHN0cmluZyB9PigpXG4gIC8qKiBcdTUxOTlcdTc2RDhcdTk2MUZcdTUyMTdcdUZGMUFcdTYyNDBcdTY3MDlcdTYyNzlcdTZCMjFcdTRFMzJcdTg4NENcdTYyNjdcdTg4NENcdUZGMENcdTRGRERcdThCQzFcdTg0M0RcdTc2RDhcdTk4N0FcdTVFOEZcdTMwMDIgKi9cbiAgbGV0IHdyaXRpbmc6IFByb21pc2U8dm9pZD4gPSBQcm9taXNlLnJlc29sdmUoKVxuICAvKiogXHU1QjlBXHU2NUY2XHU1MjM3XHU3NkQ4XHU1M0U1XHU2N0M0XHUzMDAyICovXG4gIGxldCB0aW1lcjogUmV0dXJuVHlwZTx0eXBlb2Ygc2V0VGltZW91dD4gfCBudWxsID0gbnVsbFxuICBsZXQgY2xvc2VkID0gZmFsc2VcblxuICAvKipcbiAgICogXHU1MjE3XHU1MUZBXHU1RjUzXHU1MjREXHU2MjQwXHU2NzA5XHU2NUU1XHU1MjA2XHU3MjQ3XHU2NTg3XHU0RUY2XHU1NDBEXHVGRjA4XHU1MzQ3XHU1RThGID0gXHU2NUY2XHU5NUY0XHU1MzQ3XHU1RThGXHVGRjA5XHUzMDAyXG4gICAqIEByZXR1cm5zIFx1NjU4N1x1NEVGNlx1NTQwRFx1NjU3MFx1N0VDNFx1MzAwMlxuICAgKi9cbiAgZnVuY3Rpb24gc2hhcmROYW1lcygpOiBzdHJpbmdbXSB7XG4gICAgdHJ5IHtcbiAgICAgIHJldHVybiByZWFkZGlyU3luYyhmZWVkRGlyKVxuICAgICAgICAuZmlsdGVyKChuYW1lKSA9PiBTSEFSRF9QQVRURVJOLnRlc3QobmFtZSkpXG4gICAgICAgIC5zb3J0KClcbiAgICB9IGNhdGNoIHtcbiAgICAgIHJldHVybiBbXVxuICAgIH1cbiAgfVxuXG4gIC8qKlxuICAgKiBcdThCRkJcdTRFMDBcdTRFMkFcdTY1RTVcdTUyMDZcdTcyNDdcdTc2ODRcdTUxNjhcdTkwRThcdTg4NENcdUZGMDhcdThCRkJcdTRFMERcdTUyMzBcdTVDMzFcdTVGNTNcdTdBN0FcdTY1ODdcdTRFRjZcdUZGMDlcdTMwMDJcbiAgICogQHBhcmFtIG5hbWUgXHU1MjA2XHU3MjQ3XHU2NTg3XHU0RUY2XHU1NDBEXHUzMDAyXG4gICAqIEByZXR1cm5zIFx1ODg0Q1x1NjU3MFx1N0VDNFx1MzAwMlxuICAgKi9cbiAgZnVuY3Rpb24gcmVhZFNoYXJkKG5hbWU6IHN0cmluZyk6IHN0cmluZ1tdIHtcbiAgICB0cnkge1xuICAgICAgcmV0dXJuIHJlYWRGaWxlU3luYyhqb2luKGZlZWREaXIsIG5hbWUpLCAndXRmOCcpLnNwbGl0KCdcXG4nKVxuICAgIH0gY2F0Y2gge1xuICAgICAgcmV0dXJuIFtdXG4gICAgfVxuICB9XG5cbiAgLyoqXG4gICAqIFx1NEZERFx1OEJDMVx1NTIwNlx1NzI0N1x1NEVFNVx1NjM2Mlx1ODg0Q1x1N0VEM1x1NUMzRVx1RkYxQVx1NUQyOVx1NkU4M1x1NTNFRlx1ODBGRFx1NzU1OVx1NEUwQlx1NkNBMVx1NjcwOVx1NjM2Mlx1ODg0Q1x1NzY4NFx1NTM0QVx1ODg0Q1x1RkYwQ1x1OTFDRFx1NTQyRlx1NTQwRVx1NjVCMFx1OEJCMFx1NUY1NVx1NEYxQVx1NzZGNFx1NjNBNVx1N0M5OFx1NTcyOFx1NUI4M1x1NTQwRVx1OTc2Mlx1RkYwQ1xuICAgKiBcdThGREVcdTVFMjZcdTYyOEFcdTkxQ0RcdTU0MkZcdTU0MEVcdTc2ODRcdTdCMkNcdTRFMDBcdTY3NjFcdTRFNUZcdTUzRDhcdTYyMTBcdTU3NEZcdTg4NENcdTgwMENcdTZDMzhcdTRFNDVcdTRFMjJcdTU5MzFcdTMwMDJcdThGRDlcdTkxQ0NcdTUzRUFcdTg4NjVcdTRFMDBcdTRFMkEgJ1xcbidcdUZGMENcdTRFMERcdTY1MzlcdTUyQThcdTRFRkJcdTRGNTVcdTVERjJcdTY3MDlcdTUxODVcdTVCQjlcdTMwMDJcbiAgICogQHBhcmFtIG5hbWUgXHU1MjA2XHU3MjQ3XHU2NTg3XHU0RUY2XHU1NDBEXHUzMDAyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxuICAgKi9cbiAgZnVuY3Rpb24gZW5zdXJlVHJhaWxpbmdOZXdsaW5lKG5hbWU6IHN0cmluZyk6IHZvaWQge1xuICAgIGNvbnN0IHBhdGggPSBqb2luKGZlZWREaXIsIG5hbWUpXG4gICAgbGV0IGZkOiBudW1iZXIgfCBudWxsID0gbnVsbFxuICAgIHRyeSB7XG4gICAgICBjb25zdCBzaXplID0gc3RhdFN5bmMocGF0aCkuc2l6ZVxuICAgICAgaWYgKHNpemUgPT09IDApIHJldHVyblxuICAgICAgZmQgPSBvcGVuU3luYyhwYXRoLCAncisnKVxuICAgICAgY29uc3QgbGFzdCA9IEJ1ZmZlci5hbGxvYygxKVxuICAgICAgcmVhZFN5bmMoZmQsIGxhc3QsIDAsIDEsIHNpemUgLSAxKVxuICAgICAgaWYgKGxhc3RbMF0gPT09IDB4MGEpIHJldHVyblxuICAgICAgd3JpdGVTeW5jKGZkLCAnXFxuJywgc2l6ZSlcbiAgICAgIGxvZz8ud2FybihgZmVlZCBcdTUyMDZcdTcyNDcgJHtuYW1lfSBcdTY3MkJcdTVDM0VcdTdGM0FcdTYzNjJcdTg4NENcdUZGMDhcdTc1OTFcdTRGM0NcdTVEMjlcdTZFODNcdTUzNEFcdTg4NENcdUZGMDlcdUZGMENcdTVERjJcdTg4NjVcdTYzNjJcdTg4NENcdTk2OTRcdTc5QkJcdUZGMENcdThCRkJcdTUzRDZcdTY1RjZcdTRGMUFcdThERjNcdThGQzdcdThCRTVcdTg4NENgKVxuICAgIH0gY2F0Y2ggKGVycikge1xuICAgICAgbG9nPy53YXJuKGBmZWVkIFx1NTIwNlx1NzI0N1x1ODg2NVx1NjM2Mlx1ODg0Q1x1NTkzMVx1OEQyNVx1RkYxQSR7bmFtZX0gJHtlcnIgaW5zdGFuY2VvZiBFcnJvciA/IGVyci5tZXNzYWdlIDogU3RyaW5nKGVycil9YClcbiAgICB9IGZpbmFsbHkge1xuICAgICAgaWYgKGZkICE9PSBudWxsKSBjbG9zZVN5bmMoZmQpXG4gICAgfVxuICB9XG5cbiAgLyoqXG4gICAqIFx1NTIyMFx1OTY2NFx1OEQ4NVx1OEZDN1x1NEZERFx1NzU1OVx1NjcxRlx1NzY4NFx1NjVFNVx1NTIwNlx1NzI0N1x1MzAwMlxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcbiAgICovXG4gIGZ1bmN0aW9uIGNsZWFudXAoKTogdm9pZCB7XG4gICAgY29uc3Qga2VlcCA9IG5ldyBTZXQ8c3RyaW5nPigpXG4gICAgZm9yIChsZXQgaSA9IDA7IGkgPCByZXRlbnRpb25EYXlzOyBpICs9IDEpIGtlZXAuYWRkKGRheUtleShub3coKSAtIGkgKiA4Nl80MDBfMDAwKSlcbiAgICBmb3IgKGNvbnN0IG5hbWUgb2Ygc2hhcmROYW1lcygpKSB7XG4gICAgICBpZiAoa2VlcC5oYXMobmFtZS5zbGljZSgwLCAxMCkpKSBjb250aW51ZVxuICAgICAgdHJ5IHtcbiAgICAgICAgdW5saW5rU3luYyhqb2luKGZlZWREaXIsIG5hbWUpKVxuICAgICAgfSBjYXRjaCB7XG4gICAgICAgIGxvZz8ud2FybihgZmVlZCBcdTUyMDZcdTcyNDdcdTUyMjBcdTk2NjRcdTU5MzFcdThEMjVcdUZGMENcdTRGRERcdTc1NTlcdUZGMUEke25hbWV9YClcbiAgICAgIH1cbiAgICB9XG4gIH1cblxuICAvKipcbiAgICogXHU5MUNEXHU2NTNFXHU2NzAwXHU4RkQxXHU0RTI0XHU1OTI5XHU3Njg0XHU1MjA2XHU3MjQ3XHVGRjBDXHU5MUNEXHU1RUZBXHU1RTQyXHU3QjQ5XHU3RDIyXHU1RjE1XHVGRjA4XHU1NzRGXHU4ODRDXHU4REYzXHU4RkM3XHVGRjBDXHU0RTBEXHU1NDRBXHU4QjY2XHU1MjM3XHU1QzRGXHVGRjA5XHUzMDAyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxuICAgKi9cbiAgZnVuY3Rpb24gcmVidWlsZEluZGV4KCk6IHZvaWQge1xuICAgIGNvbnN0IHJlY2VudCA9IG5ldyBTZXQ8c3RyaW5nPigpXG4gICAgZm9yIChsZXQgaSA9IDA7IGkgPCBJTkRFWF9EQVlTOyBpICs9IDEpIHJlY2VudC5hZGQoZGF5S2V5KG5vdygpIC0gaSAqIDg2XzQwMF8wMDApKVxuICAgIGZvciAoY29uc3QgbmFtZSBvZiBzaGFyZE5hbWVzKCkpIHtcbiAgICAgIGlmICghcmVjZW50LmhhcyhuYW1lLnNsaWNlKDAsIDEwKSkpIGNvbnRpbnVlXG4gICAgICBmb3IgKGNvbnN0IGxpbmUgb2YgcmVhZFNoYXJkKG5hbWUpKSB7XG4gICAgICAgIGNvbnN0IHJlYyA9IHBhcnNlTGluZShsaW5lKVxuICAgICAgICBpZiAocmVjKSBpbmRleC5hZGQoaWRlbXBvdGVuY3lLZXkocmVjKSlcbiAgICAgIH1cbiAgICB9XG4gIH1cblxuICAvKipcbiAgICogXHU1NzI4XHU2NUU1XHU1MjA2XHU3MjQ3XHU5MUNDXHU2MjdFXHU1MjMwXHU2N0QwXHU2NzYxXHU2RDg4XHU2MDZGXHU1RTc2XHU2MjhBIHJlY2FsbGVkIFx1NjUzOVx1NjIxMCB0cnVlXHVGRjA4XHU1MTQ4XHU1MTk5XHU0RTM0XHU2NUY2XHU2NTg3XHU0RUY2XHU1MThEXHU2NTM5XHU1NDBEXHVGRjA5XHUzMDAyXG4gICAqIEBwYXJhbSBjaGF0SWQgXHU0RjFBXHU4QkREIGlkXHUzMDAyXG4gICAqIEBwYXJhbSBtaWQgXHU2RDg4XHU2MDZGIGlkXHUzMDAyXG4gICAqIEByZXR1cm5zIFx1NjI3RVx1NTIzMFx1NUU3Nlx1NTkwNFx1NzQwNlx1OEZENFx1NTZERSB0cnVlXHUzMDAyXG4gICAqL1xuICBmdW5jdGlvbiBwYXRjaFNoYXJkKGNoYXRJZDogc3RyaW5nLCBtaWQ6IHN0cmluZyk6IGJvb2xlYW4ge1xuICAgIGZvciAoY29uc3QgbmFtZSBvZiBzaGFyZE5hbWVzKCkucmV2ZXJzZSgpKSB7XG4gICAgICBjb25zdCBwYXRoID0gam9pbihmZWVkRGlyLCBuYW1lKVxuICAgICAgbGV0IHRleHQ6IHN0cmluZ1xuICAgICAgdHJ5IHtcbiAgICAgICAgdGV4dCA9IHJlYWRGaWxlU3luYyhwYXRoLCAndXRmOCcpXG4gICAgICB9IGNhdGNoIHtcbiAgICAgICAgY29udGludWVcbiAgICAgIH1cbiAgICAgIGNvbnN0IGxpbmVzID0gdGV4dC5zcGxpdCgnXFxuJylcbiAgICAgIGxldCBoaXQgPSBmYWxzZVxuICAgICAgZm9yIChsZXQgaSA9IDA7IGkgPCBsaW5lcy5sZW5ndGg7IGkgKz0gMSkge1xuICAgICAgICBjb25zdCBsaW5lID0gbGluZXNbaV1cbiAgICAgICAgaWYgKGxpbmUgPT09IHVuZGVmaW5lZCB8fCAhbGluZS5pbmNsdWRlcyhtaWQpKSBjb250aW51ZVxuICAgICAgICBjb25zdCByZWMgPSBwYXJzZUxpbmUobGluZSlcbiAgICAgICAgaWYgKCFyZWMgfHwgcmVjLmNoYXRJZCAhPT0gY2hhdElkIHx8IHJlYy5taWQgIT09IG1pZCkgY29udGludWVcbiAgICAgICAgaWYgKHJlYy5yZWNhbGxlZCkgcmV0dXJuIHRydWVcbiAgICAgICAgbGluZXNbaV0gPSBKU09OLnN0cmluZ2lmeSh7IC4uLnJlYywgcmVjYWxsZWQ6IHRydWUgfSlcbiAgICAgICAgaGl0ID0gdHJ1ZVxuICAgICAgfVxuICAgICAgaWYgKCFoaXQpIGNvbnRpbnVlXG4gICAgICB0cnkge1xuICAgICAgICBjb25zdCB0bXAgPSBgJHtwYXRofS50bXAtJHtwcm9jZXNzLnBpZH1gXG4gICAgICAgIHdyaXRlRmlsZVN5bmModG1wLCBsaW5lcy5qb2luKCdcXG4nKSwgJ3V0ZjgnKVxuICAgICAgICByZW5hbWVTeW5jKHRtcCwgcGF0aClcbiAgICAgICAgcmV0dXJuIHRydWVcbiAgICAgIH0gY2F0Y2ggKGVycikge1xuICAgICAgICBsb2c/Lndhcm4oYGZlZWQgXHU2NEE0XHU1NkRFXHU1ODkzXHU3ODkxXHU1MTk5XHU1MTY1XHU1OTMxXHU4RDI1XHVGRjFBJHtuYW1lfSAke2VyciBpbnN0YW5jZW9mIEVycm9yID8gZXJyLm1lc3NhZ2UgOiBTdHJpbmcoZXJyKX1gKVxuICAgICAgICByZXR1cm4gZmFsc2VcbiAgICAgIH1cbiAgICB9XG4gICAgcmV0dXJuIGZhbHNlXG4gIH1cblxuICAvKipcbiAgICogXHU1MDVDXHU2Mzg5XHU1QjlBXHU2NUY2XHU1NjY4XHVGRjA4XHU1MjM3XHU3NkQ4XHU1MjREXHU1MTQ4XHU1MDVDXHVGRjBDXHU5MDdGXHU1MTREXHU5MUNEXHU1OTBEXHU4OUU2XHU1M0QxXHVGRjA5XHUzMDAyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxuICAgKi9cbiAgZnVuY3Rpb24gY2xlYXJUaW1lcigpOiB2b2lkIHtcbiAgICBpZiAodGltZXIgPT09IG51bGwpIHJldHVyblxuICAgIGNsZWFyVGltZW91dCh0aW1lcilcbiAgICB0aW1lciA9IG51bGxcbiAgfVxuXG4gIC8qKlxuICAgKiBcdTVCODlcdTYzOTJcdTRFMDBcdTZCMjFcdTVCOUFcdTY1RjZcdTUyMzdcdTc2RDhcdUZGMDhcdTVERjJcdTY3MDlcdTVCOUFcdTY1RjZcdTU2NjhcdTVDMzFcdTRFMERcdTkxQ0RcdTU5MERcdTVCODlcdTYzOTJcdUZGMDlcdTMwMDJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXG4gICAqL1xuICBmdW5jdGlvbiBzY2hlZHVsZUZsdXNoKCk6IHZvaWQge1xuICAgIGlmICh0aW1lciAhPT0gbnVsbCkgcmV0dXJuXG4gICAgdGltZXIgPSBzZXRUaW1lb3V0KCgpID0+IHtcbiAgICAgIHRpbWVyID0gbnVsbFxuICAgICAgdm9pZCBmbHVzaCgpXG4gICAgfSwgZmx1c2hJbnRlcnZhbE1zKVxuICAgIHRpbWVyLnVucmVmPy4oKVxuICB9XG5cbiAgLyoqXG4gICAqIFx1NUYwMFx1NEUwMFx1NEUyQVx1NTE5OVx1NjI3OVx1NkIyMVx1RkYxQVx1NTQwQ1x1NkI2NVx1NjI4QVx1N0YxM1x1NTFCMlx1NjMyQVx1NTIzMCBpbmZsaWdodFx1RkYwQ1x1NTE4RFx1NjM5Mlx1OEZEQlx1NEUzMlx1ODg0Q1x1NTE5OVx1NzY4NFx1OTYxRlx1NTIxN1x1MzAwMlxuICAgKiBcdTU0MENcdTZCNjVcdTYzMkFcdThENzBcdTc2ODRcdTU5N0RcdTU5MDRcdTY2MkYgc3RhdHMoKS5idWZmZXJlZCBcdTdBQ0JcdTUyM0JcdTVGNTJcdTk2RjZcdUZGMENcdTZENEJcdThCRDVcdTRFMEVcdTk3NjJcdTY3N0ZcdTkwRkRcdTRFMERcdTc1MjhcdTdCNDkgSU9cdTMwMDJcbiAgICogQHJldHVybnMgXHU2MzkyXHU5NjFGXHU1QzNFXHU3Njg0IHByb21pc2VcdTMwMDJcbiAgICovXG4gIGZ1bmN0aW9uIHN0YXJ0QmF0Y2goKTogUHJvbWlzZTx2b2lkPiB7XG4gICAgY2xlYXJUaW1lcigpXG4gICAgaWYgKGJ1ZmZlci5sZW5ndGggPT09IDApIHJldHVybiB3cml0aW5nXG4gICAgY29uc3QgYmF0Y2ggPSBidWZmZXIuc3BsaWNlKDAsIGJ1ZmZlci5sZW5ndGgpXG4gICAgZm9yIChjb25zdCBpdGVtIG9mIGJhdGNoKSBpbmZsaWdodC5wdXNoKGl0ZW0ucmVjKVxuXG4gICAgY29uc3QgYnlEYXkgPSBuZXcgTWFwPHN0cmluZywgc3RyaW5nW10+KClcbiAgICBmb3IgKGNvbnN0IHsgcmVjLCBkYXkgfSBvZiBiYXRjaCkge1xuICAgICAgY29uc3QgbGluZSA9IEpTT04uc3RyaW5naWZ5KHJlYylcbiAgICAgIGNvbnN0IGxpbmVzID0gYnlEYXkuZ2V0KGRheSlcbiAgICAgIGlmIChsaW5lcyA9PT0gdW5kZWZpbmVkKSBieURheS5zZXQoZGF5LCBbbGluZV0pXG4gICAgICBlbHNlIGxpbmVzLnB1c2gobGluZSlcbiAgICB9XG5cbiAgICAvKiogXHU0RTAwXHU2Mjc5XHU1MTk5XHU1QjhDXHVGRjA4XHU2MjEwXHU1MjlGXHU2MjE2XHU1OTMxXHU4RDI1XHVGRjA5XHU5MEZEXHU4OTgxXHU2MjhBXHU1QjgzXHU0RUNFIGluZmxpZ2h0IFx1NjQ1OFx1NjM4OVx1MzAwMiAqL1xuICAgIGNvbnN0IHNldHRsZSA9ICgpOiB2b2lkID0+IHtcbiAgICAgIGZvciAoY29uc3QgeyByZWMgfSBvZiBiYXRjaCkge1xuICAgICAgICBjb25zdCBhdCA9IGluZmxpZ2h0LmluZGV4T2YocmVjKVxuICAgICAgICBpZiAoYXQgPj0gMCkgaW5mbGlnaHQuc3BsaWNlKGF0LCAxKVxuICAgICAgfVxuICAgIH1cblxuICAgIC8qKiBcdTc3MUZcdTZCNjNcdTUxOTlcdTc2RDhcdUZGMUFcdTYzMDlcdTU5MjlcdThGRkRcdTUyQTBcdUZGMUJcdTU5MzFcdThEMjVcdTUyMTlcdTYyOEFcdThGRDlcdTRFMDBcdTYyNzlcdTY1M0VcdTU2REVcdTdGMTNcdTUxQjJcdTdCNDlcdTRFMEJcdTZCMjFcdTMwMDIgKi9cbiAgICBjb25zdCB3cml0ZSA9IGFzeW5jICgpOiBQcm9taXNlPHZvaWQ+ID0+IHtcbiAgICAgIHRyeSB7XG4gICAgICAgIGZvciAoY29uc3QgW2RheSwgbGluZXNdIG9mIGJ5RGF5KSB7XG4gICAgICAgICAgYXdhaXQgYXBwZW5kRmlsZShqb2luKGZlZWREaXIsIGAke2RheX0uanNvbmxgKSwgbGluZXMubWFwKChsaW5lKSA9PiBgJHtsaW5lfVxcbmApLmpvaW4oJycpLCAndXRmOCcpXG4gICAgICAgIH1cbiAgICAgICAgaWYgKHBlbmRpbmdSZWNhbGwuc2l6ZSA+IDApIHtcbiAgICAgICAgICBmb3IgKGNvbnN0IHsgY2hhdElkLCBtaWQgfSBvZiBwZW5kaW5nUmVjYWxsLnZhbHVlcygpKSBwYXRjaFNoYXJkKGNoYXRJZCwgbWlkKVxuICAgICAgICAgIHBlbmRpbmdSZWNhbGwuY2xlYXIoKVxuICAgICAgICB9XG4gICAgICB9IGNhdGNoIChlcnIpIHtcbiAgICAgICAgYnVmZmVyLnVuc2hpZnQoLi4uYmF0Y2gpXG4gICAgICAgIGxvZz8ud2FybihgZmVlZCBcdTUxOTlcdTc2RDhcdTU5MzFcdThEMjVcdUZGMEMke2JhdGNoLmxlbmd0aH0gXHU2NzYxXHU2NTNFXHU1NkRFXHU3RjEzXHU1MUIyXHVGRjFBJHtlcnIgaW5zdGFuY2VvZiBFcnJvciA/IGVyci5tZXNzYWdlIDogU3RyaW5nKGVycil9YClcbiAgICAgIH0gZmluYWxseSB7XG4gICAgICAgIHNldHRsZSgpXG4gICAgICB9XG4gICAgfVxuXG4gICAgd3JpdGluZyA9IHdyaXRpbmcudGhlbih3cml0ZSwgd3JpdGUpXG4gICAgcmV0dXJuIHdyaXRpbmdcbiAgfVxuXG4gIC8qKlxuICAgKiBcdTUyMzdcdTc2RDhcdUZGMUFcdTYyOEFcdTVGNTNcdTUyNERcdTdGMTNcdTUxQjJcdTUxNjhcdTkwRThcdTRFQTRcdTdFRDlcdTUxOTlcdTk2MUZcdTUyMTdcdUZGMENcdTVFNzZcdTdCNDlcdTk2MUZcdTUyMTdcdThERDFcdTVCOENcdTMwMDJcbiAgICogQHJldHVybnMgXHU5NjFGXHU1MjE3XHU1QzNFXHU3Njg0IHByb21pc2VcdTMwMDJcbiAgICovXG4gIGFzeW5jIGZ1bmN0aW9uIGZsdXNoKCk6IFByb21pc2U8dm9pZD4ge1xuICAgIGNvbnN0IHRhaWwgPSBzdGFydEJhdGNoKClcbiAgICBhd2FpdCB0YWlsXG4gIH1cblxuICAvKipcbiAgICogXHU1MTk5XHU1MTY1XHU0RTAwXHU2Mjc5XHU4QkIwXHU1RjU1XHVGRjFBXHU2MzA5XHU1RTQyXHU3QjQ5XHU5NTJFXHU1M0JCXHU5MUNEXHU1NDBFXHU4RkRCXHU3RjEzXHU1MUIyXHVGRjBDXHU4RkJFXHU1MjMwXHU5NjA4XHU1MDNDXHU3QUNCXHU1MzczXHU1RjAwXHU2Mjc5XHU2QjIxXHUzMDAyXG4gICAqIEBwYXJhbSByZWNzIFx1NUY4NVx1NTE5OVx1OEJCMFx1NUY1NVx1MzAwMlxuICAgKiBAcmV0dXJucyBcdTc3MUZcdTZCNjNcdTY1QjBcdTU4OUVcdTc2ODRcdTY3NjFcdTY1NzBcdTMwMDJcbiAgICovXG4gIGZ1bmN0aW9uIHB1c2gocmVjczogRmVlZFJlY29yZFtdKTogbnVtYmVyIHtcbiAgICBsZXQgYWRkZWQgPSAwXG4gICAgZm9yIChjb25zdCByZWMgb2YgcmVjcykge1xuICAgICAgY29uc3Qga2V5ID0gaWRlbXBvdGVuY3lLZXkocmVjKVxuICAgICAgaWYgKGluZGV4LmhhcyhrZXkpKSBjb250aW51ZVxuICAgICAgaW5kZXguYWRkKGtleSlcbiAgICAgIGJ1ZmZlci5wdXNoKHsgcmVjLCBkYXk6IGRheUtleShub3coKSkgfSlcbiAgICAgIGFkZGVkICs9IDFcbiAgICB9XG4gICAgaWYgKGFkZGVkID09PSAwKSByZXR1cm4gMFxuICAgIGlmIChidWZmZXIubGVuZ3RoID49IGZsdXNoVGhyZXNob2xkKSB2b2lkIHN0YXJ0QmF0Y2goKVxuICAgIGVsc2Ugc2NoZWR1bGVGbHVzaCgpXG4gICAgcmV0dXJuIGFkZGVkXG4gIH1cblxuICAvLyBcdTU0MkZcdTUyQThcdTk4N0FcdTVFOEZcdUZGMUFcdTUxNDhcdTZFMDVcdThEODVcdTY3MUZcdTUyMDZcdTcyNDdcdUZGMENcdTUxOERcdTdFRDlcdTZCOEJcdTc1NTlcdTc2ODRcdTU3NEZcdTVDM0VcdTVERjRcdTg4NjVcdTYzNjJcdTg4NENcdUZGMENcdTY3MDBcdTU0MEVcdTkxQ0RcdTVFRkFcdTdEMjJcdTVGMTVcdUZGMDhcdTkwN0ZcdTUxNERcdTYyOEFcdTlBNkNcdTRFMEFcdTg5ODFcdTUyMjBcdTc2ODRcdTUyMDZcdTcyNDdcdThCRkJcdThGREJcdTUxODVcdTVCNThcdUZGMDlcdTMwMDJcbiAgY2xlYW51cCgpXG4gIGZvciAoY29uc3QgbmFtZSBvZiBzaGFyZE5hbWVzKCkpIGVuc3VyZVRyYWlsaW5nTmV3bGluZShuYW1lKVxuICByZWJ1aWxkSW5kZXgoKVxuXG4gIHJldHVybiB7XG4gICAgYXBwZW5kKHJlY3M6IEZlZWRSZWNvcmRbXSk6IG51bWJlciB7XG4gICAgICByZXR1cm4gcHVzaChyZWNzKVxuICAgIH0sXG5cbiAgICBhcHBlbmRJZkFic2VudChyZWNzOiBGZWVkUmVjb3JkW10pOiBudW1iZXIge1xuICAgICAgcmV0dXJuIHB1c2gocmVjcylcbiAgICB9LFxuXG4gICAgcmVhZChjaGF0SWQ6IHN0cmluZywgb3B0czogUmVhZE9wdGlvbnMgPSB7fSk6IEZlZWRSZWNvcmRbXSB7XG4gICAgICBjb25zdCBzZWVuID0gbmV3IFNldDxzdHJpbmc+KClcbiAgICAgIGNvbnN0IG91dDogRmVlZFJlY29yZFtdID0gW11cblxuICAgICAgLyoqIFx1NTQwOFx1NkQ0MVx1NzUyOFx1RkYxQVx1Njc2MVx1NEVGNlx1NTQ3RFx1NEUyRFx1NEUxNFx1NkNBMVx1OTFDRFx1NTkwRFx1NjI0RFx1NjUzNlx1OEZEQlx1N0VEM1x1Njc5Q1x1MzAwMiAqL1xuICAgICAgY29uc3QgdGFrZSA9IChyZWM6IEZlZWRSZWNvcmQpOiB2b2lkID0+IHtcbiAgICAgICAgaWYgKHJlYy5jaGF0SWQgIT09IGNoYXRJZCkgcmV0dXJuXG4gICAgICAgIGlmIChvcHRzLmZyb21BdCAhPT0gdW5kZWZpbmVkICYmIHJlYy5hdCA8IG9wdHMuZnJvbUF0KSByZXR1cm5cbiAgICAgICAgaWYgKG9wdHMudG9BdCAhPT0gdW5kZWZpbmVkICYmIHJlYy5hdCA+IG9wdHMudG9BdCkgcmV0dXJuXG4gICAgICAgIGNvbnN0IGtleSA9IGlkZW1wb3RlbmN5S2V5KHJlYylcbiAgICAgICAgaWYgKHNlZW4uaGFzKGtleSkpIHJldHVyblxuICAgICAgICBzZWVuLmFkZChrZXkpXG4gICAgICAgIG91dC5wdXNoKHJlYylcbiAgICAgIH1cblxuICAgICAgZm9yIChjb25zdCBuYW1lIG9mIHNoYXJkTmFtZXMoKSkge1xuICAgICAgICBjb25zdCBsaW5lcyA9IHJlYWRTaGFyZChuYW1lKVxuICAgICAgICBmb3IgKGxldCBpID0gMDsgaSA8IGxpbmVzLmxlbmd0aDsgaSArPSAxKSB7XG4gICAgICAgICAgY29uc3QgbGluZSA9IGxpbmVzW2ldXG4gICAgICAgICAgaWYgKGxpbmUgPT09IHVuZGVmaW5lZCB8fCBsaW5lLnRyaW0oKSA9PT0gJycpIGNvbnRpbnVlXG4gICAgICAgICAgY29uc3QgcmVjID0gcGFyc2VMaW5lKGxpbmUpXG4gICAgICAgICAgaWYgKHJlYyA9PT0gbnVsbCkge1xuICAgICAgICAgICAgYmFkS2V5cy5hZGQoYCR7bmFtZX06JHtpfWApXG4gICAgICAgICAgICBjb250aW51ZVxuICAgICAgICAgIH1cbiAgICAgICAgICB0YWtlKHJlYylcbiAgICAgICAgfVxuICAgICAgfVxuICAgICAgZm9yIChjb25zdCByZWMgb2YgaW5mbGlnaHQpIHRha2UocmVjKVxuICAgICAgZm9yIChjb25zdCBpdGVtIG9mIGJ1ZmZlcikgdGFrZShpdGVtLnJlYylcblxuICAgICAgb3V0LnNvcnQoKGEsIGIpID0+IGEuYXQgLSBiLmF0KVxuICAgICAgcmV0dXJuIG9wdHMubGltaXQgIT09IHVuZGVmaW5lZCAmJiBvdXQubGVuZ3RoID4gb3B0cy5saW1pdCA/IG91dC5zbGljZSgtb3B0cy5saW1pdCkgOiBvdXRcbiAgICB9LFxuXG4gICAgbWFya1JlY2FsbGVkKGNoYXRJZDogc3RyaW5nLCBtaWQ6IHN0cmluZyk6IGJvb2xlYW4ge1xuICAgICAgZm9yIChjb25zdCByZWMgb2YgYnVmZmVyKSB7XG4gICAgICAgIGlmIChyZWMucmVjLmNoYXRJZCA9PT0gY2hhdElkICYmIHJlYy5yZWMubWlkID09PSBtaWQpIHtcbiAgICAgICAgICByZWMucmVjLnJlY2FsbGVkID0gdHJ1ZVxuICAgICAgICAgIHJldHVybiB0cnVlXG4gICAgICAgIH1cbiAgICAgIH1cbiAgICAgIGZvciAoY29uc3QgcmVjIG9mIGluZmxpZ2h0KSB7XG4gICAgICAgIGlmIChyZWMuY2hhdElkID09PSBjaGF0SWQgJiYgcmVjLm1pZCA9PT0gbWlkKSB7XG4gICAgICAgICAgcmVjLnJlY2FsbGVkID0gdHJ1ZVxuICAgICAgICAgIHBlbmRpbmdSZWNhbGwuc2V0KGAke2NoYXRJZH0jJHttaWR9YCwgeyBjaGF0SWQsIG1pZCB9KVxuICAgICAgICAgIHJldHVybiB0cnVlXG4gICAgICAgIH1cbiAgICAgIH1cbiAgICAgIHJldHVybiBwYXRjaFNoYXJkKGNoYXRJZCwgbWlkKVxuICAgIH0sXG5cbiAgICBhc3luYyByZW1vdmVDaGF0KGNoYXRJZDogc3RyaW5nKTogUHJvbWlzZTxudW1iZXI+IHtcbiAgICAgIC8vIFx1NTE0OFx1N0I0OVx1NTE5OVx1OTYxRlx1NTIxN1x1NjM5Mlx1N0E3QVx1RkYwQ1x1OTA3Rlx1NTE0RFx1OTFDRFx1NTE5OVx1NTIwNlx1NzI0N1x1NTQwRVx1OEZEOFx1NjcwOVx1NjVFN1x1NjI3OVx1NkIyMVx1NjI4QVx1ODg0Q1x1NTE5OVx1NTZERVx1Njc2NVxuICAgICAgYXdhaXQgZmx1c2goKVxuICAgICAgbGV0IHJlbW92ZWQgPSAwXG5cbiAgICAgIC8qKlxuICAgICAgICogXHU0RUNFXHU1MTg1XHU1QjU4XHU5MUNDXHU2NDU4XHU2Mzg5XHU0RTAwXHU2NzYxXHU4QkU1XHU0RjFBXHU4QkREXHU3Njg0XHU4QkIwXHU1RjU1XHVGRjBDXHU1RTc2XHU1NDBDXHU2QjY1XHU1MjIwXHU2Mzg5XHU1RTQyXHU3QjQ5XHU3RDIyXHU1RjE1XHU5MUNDXHU3Njg0IGtleVx1MzAwMlxuICAgICAgICogQHBhcmFtIHJlYyBcdThCQjBcdTVGNTVcdTMwMDJcbiAgICAgICAqIEByZXR1cm5zIFx1NjQ1OFx1NjM4OVx1OEZENFx1NTZERSB0cnVlXHUzMDAyXG4gICAgICAgKi9cbiAgICAgIGNvbnN0IGRyb3AgPSAocmVjOiBGZWVkUmVjb3JkKTogYm9vbGVhbiA9PiB7XG4gICAgICAgIGlmIChyZWMuY2hhdElkICE9PSBjaGF0SWQpIHJldHVybiBmYWxzZVxuICAgICAgICBpbmRleC5kZWxldGUoaWRlbXBvdGVuY3lLZXkocmVjKSlcbiAgICAgICAgcmVtb3ZlZCArPSAxXG4gICAgICAgIHJldHVybiB0cnVlXG4gICAgICB9XG5cbiAgICAgIGZvciAobGV0IGkgPSBidWZmZXIubGVuZ3RoIC0gMTsgaSA+PSAwOyBpIC09IDEpIHtcbiAgICAgICAgY29uc3QgaXRlbSA9IGJ1ZmZlcltpXVxuICAgICAgICBpZiAoaXRlbSAhPT0gdW5kZWZpbmVkICYmIGRyb3AoaXRlbS5yZWMpKSBidWZmZXIuc3BsaWNlKGksIDEpXG4gICAgICB9XG4gICAgICBmb3IgKGxldCBpID0gaW5mbGlnaHQubGVuZ3RoIC0gMTsgaSA+PSAwOyBpIC09IDEpIHtcbiAgICAgICAgY29uc3QgcmVjID0gaW5mbGlnaHRbaV1cbiAgICAgICAgaWYgKHJlYyAhPT0gdW5kZWZpbmVkICYmIGRyb3AocmVjKSkgaW5mbGlnaHQuc3BsaWNlKGksIDEpXG4gICAgICB9XG5cbiAgICAgIC8vIFx1OTAxMFx1NTIwNlx1NzI0N1x1OTFDRFx1NTE5OVx1RkYxQVx1OEZDN1x1NkVFNFx1OEJFNVx1NEYxQVx1OEJERFx1NzY4NFx1ODg0Q1x1RkYwQ1x1NTE0OFx1NTE5OVx1NEUzNFx1NjVGNlx1NjU4N1x1NEVGNlx1NTE4RFx1NjUzOVx1NTQwRFx1RkYwQ1x1NEUyRFx1NjVBRFx1NEUwRFx1NEYxQVx1NzU1OVx1NEUwQlx1NTM0QVx1NTIyMFx1NzJCNlx1NjAwMVxuICAgICAgZm9yIChjb25zdCBuYW1lIG9mIHNoYXJkTmFtZXMoKSkge1xuICAgICAgICBjb25zdCBwYXRoID0gam9pbihmZWVkRGlyLCBuYW1lKVxuICAgICAgICBsZXQgdGV4dDogc3RyaW5nXG4gICAgICAgIHRyeSB7XG4gICAgICAgICAgdGV4dCA9IHJlYWRGaWxlU3luYyhwYXRoLCAndXRmOCcpXG4gICAgICAgIH0gY2F0Y2gge1xuICAgICAgICAgIGNvbnRpbnVlXG4gICAgICAgIH1cbiAgICAgICAgY29uc3QgbGluZXMgPSB0ZXh0LnNwbGl0KCdcXG4nKVxuICAgICAgICBjb25zdCBrZXB0OiBzdHJpbmdbXSA9IFtdXG4gICAgICAgIGxldCBoaXQgPSBmYWxzZVxuICAgICAgICBmb3IgKGNvbnN0IGxpbmUgb2YgbGluZXMpIHtcbiAgICAgICAgICBpZiAobGluZS50cmltKCkgPT09ICcnKSBjb250aW51ZVxuICAgICAgICAgIGNvbnN0IHJlYyA9IHBhcnNlTGluZShsaW5lKVxuICAgICAgICAgIGlmIChyZWMgIT09IG51bGwgJiYgcmVjLmNoYXRJZCA9PT0gY2hhdElkKSB7XG4gICAgICAgICAgICBoaXQgPSB0cnVlXG4gICAgICAgICAgICBpbmRleC5kZWxldGUoaWRlbXBvdGVuY3lLZXkocmVjKSlcbiAgICAgICAgICAgIHJlbW92ZWQgKz0gMVxuICAgICAgICAgICAgY29udGludWVcbiAgICAgICAgICB9XG4gICAgICAgICAga2VwdC5wdXNoKGxpbmUpXG4gICAgICAgIH1cbiAgICAgICAgaWYgKCFoaXQpIGNvbnRpbnVlXG4gICAgICAgIHRyeSB7XG4gICAgICAgICAgY29uc3QgdG1wID0gYCR7cGF0aH0udG1wLSR7cHJvY2Vzcy5waWR9LXJtYFxuICAgICAgICAgIHdyaXRlRmlsZVN5bmModG1wLCBrZXB0Lm1hcCgobGluZSkgPT4gYCR7bGluZX1cXG5gKS5qb2luKCcnKSwgJ3V0ZjgnKVxuICAgICAgICAgIHJlbmFtZVN5bmModG1wLCBwYXRoKVxuICAgICAgICB9IGNhdGNoIChlcnIpIHtcbiAgICAgICAgICBsb2c/Lndhcm4oYGZlZWQgXHU2RTA1XHU5NjY0ICR7Y2hhdElkfSBcdTU5MzFcdThEMjVcdUZGMUEke25hbWV9ICR7ZXJyIGluc3RhbmNlb2YgRXJyb3IgPyBlcnIubWVzc2FnZSA6IFN0cmluZyhlcnIpfWApXG4gICAgICAgIH1cbiAgICAgIH1cbiAgICAgIHJldHVybiByZW1vdmVkXG4gICAgfSxcblxuICAgIGZsdXNoLFxuXG4gICAgc3RhdHMoKTogeyBiYWRMaW5lczogbnVtYmVyOyBidWZmZXJlZDogbnVtYmVyOyBmaWxlczogbnVtYmVyIH0ge1xuICAgICAgcmV0dXJuIHsgYmFkTGluZXM6IGJhZEtleXMuc2l6ZSwgYnVmZmVyZWQ6IGJ1ZmZlci5sZW5ndGgsIGZpbGVzOiBzaGFyZE5hbWVzKCkubGVuZ3RoIH1cbiAgICB9LFxuXG4gICAgYXN5bmMgY2xvc2UoKTogUHJvbWlzZTx2b2lkPiB7XG4gICAgICBpZiAoY2xvc2VkKSByZXR1cm5cbiAgICAgIGNsb3NlZCA9IHRydWVcbiAgICAgIGNsZWFyVGltZXIoKVxuICAgICAgYXdhaXQgZmx1c2goKVxuICAgIH0sXG4gIH1cbn1cbiIsICIvLyBMdW1hIFx1MDBCNyBcdTRFOEJcdTRFRjZcdTUxNjVcdTUzRTNcdUZGMUFcdTY3NDNcdTk2NTBcdTk1RjggXHUyMTkyIFx1Nzg2Q1x1OEZDN1x1NkVFNCBcdTIxOTIgXHU4NDNEXHU3NkQ4IFx1MjE5MiBcdTUyMDZcdTUzRDFcdUZGMDhcdTdFQUZcdTkwM0JcdThGOTFcdUZGMENcdTRFMERcdTc4QjBcdThGREVcdTYzQTVcdTVDNDJcdUZGMDlcbi8vXG4vLyBcdThCQkVcdThCQTFcdTg5QzFcdTMwMEFRUSBcdTZEODhcdTYwNkZcdTYzQTVcdTY1MzZcdTRFMEVcdTVCNThcdTUwQThcdTY3M0FcdTUyMzZcdTMwMEJcdTAwQTczLjVcdUZGMUFcbi8vICAgb25FdmVudChldik6XG4vLyAgICAgMS4gXHU4OUUzXHU2NzkwIGNoYXRJZFx1RkYwOFx1N0ZBNCAvIFx1NzlDMVx1ODA0QVx1RkYxQlx1NjRBNFx1NTZERVx1OTAxQVx1NzdFNVx1NjMwOVx1N0ZBNFx1NjIxNlx1NTk3RFx1NTNDQlx1RkYwOVxuLy8gICAgIDIuIFx1NjdFNVx1Njc0M1x1OTY1MFx1NzBFRFx1ODg2OFx1RkYxQVx1NjVFMFx1OEJGQlx1Njc0M1x1OTY1MCBcdTIxOTIgXHU3NkY0XHU2M0E1IHJldHVyblx1RkYwOFx1NEUwRFx1ODQzRFx1NzZEOFx1MzAwMVx1NEUwRFx1NTIwNlx1NTNEMVx1RkYwOVxuLy8gICAgIDMuIFx1Nzg2Q1x1OEZDN1x1NkVFNFx1RkYxQVx1ODFFQVx1NURGMVx1NTNEMVx1NzY4NFx1MzAwMVx1N0E3QVx1NkQ4OFx1NjA2RlxuLy8gICAgIDQuIGZlZWQuYXBwZW5kIFx1ODQzRFx1NzZEOFx1RkYwQ1x1NTNFQVx1NjcwOVx1NzcxRlx1NkI2M1x1NjVCMFx1NTg5RVx1RkYwOFx1OTc1RVx1NUU0Mlx1N0I0OVx1NTQ3RFx1NEUyRFx1RkYwOVx1NjI0RCBkaXNwYXRjaFxuLy9cbi8vIHJlcXVlc3QgXHU3QzdCXHU0RThCXHU0RUY2XHU1M0VBXHU2MTFGXHU3N0U1XHU4NDNEXHU3NkQ4XHUzMDAxXHU0RTBEXHU1MjA2XHU1M0QxXHVGRjA4XHU1NDBDXHU2MTBGL1x1NjJEMlx1N0VERFx1NUZDNVx1OTg3Qlx1NzUzMVx1NEUzQlx1NEVCQVx1NjYzRVx1NUYwRlx1NjMwN1x1NEVFNFx1NjIxNlx1NUJBMVx1NjI3OVx1ODlFNlx1NTNEMVx1RkYwOVx1RkYxQlxuLy8gbm90aWNlIFx1N0M3Qlx1NTNFQVx1NTkwNFx1NzQwNlx1NjRBNFx1NTZERVx1RkYwQ1x1NjUzOVx1NjIxMFx1NTg5M1x1Nzg5MVx1RkYwQ1x1NEUwRFx1NjVCMFx1NTg5RVx1ODg0Q1x1MzAwMlxuLy8gXHU2MTFGXHU3N0U1XHU1QzQyXHU0RTBEXHU1MDVBXHU0RTFBXHU1MkExXHU4RkM3XHU2RUU0XHVGRjA4XHU1OTM0XHU4ODU0XHUzMDAxXHU4RkRFXHU1M0QxXHU1NDA4XHU1RTc2XHU1QzVFXHU0RThFXHU3RjE2XHU2MzkyXHU1QzQyXHVGRjA5XHVGRjBDXHU0RjQ2XHU2NzQzXHU5NjUwXHU1QzVFXHU0RThFXHU1MUM2XHU1MTY1XHVGRjBDXHU1RkM1XHU5ODdCXHU1NzI4XHU4RkQ5XHU0RTAwXHU1QzQyXHUzMDAyXG5cbmltcG9ydCB0eXBlIHsgQWNjZXNzU3RvcmUgfSBmcm9tICcuL2FjY2Vzcy5qcydcbmltcG9ydCB0eXBlIHsgTG9nU2luayB9IGZyb20gJy4uL2NvcmUvbG9nZ2VyLmpzJ1xuaW1wb3J0IHR5cGUgeyBPbmVib3RFdmVudCB9IGZyb20gJy4uL29uZWJvdC90eXBlcy5qcydcbmltcG9ydCB7IHRvRmVlZFJlY29yZCB9IGZyb20gJy4vaGlzdG9yeS5qcydcbmltcG9ydCB0eXBlIHsgRmVlZCB9IGZyb20gJy4vZmVlZC5qcydcbmltcG9ydCB0eXBlIHsgRmVlZFJlY29yZCB9IGZyb20gJy4vdHlwZXMuanMnXG5cbi8qKiBcdTRFOEJcdTRFRjZcdTUxNjVcdTUzRTNcdTUxRkFcdTUzRTNcdTMwMDIgKi9cbmV4cG9ydCBpbnRlcmZhY2UgSW5ncmVzcyB7XG4gIC8qKiBcdThGREVcdTYzQTVcdTVDNDJcdTZCQ0ZcdTY1MzZcdTUyMzBcdTRFMDBcdTRFMkFcdTRFOEJcdTRFRjZcdTVDMzFcdThDMDNcdTRFMDBcdTZCMjFcdUZGMUJcdTUxODVcdTkwRThcdTRFMERcdTYyOUJcdTk1MTlcdUZGMDhcdTUzRUFcdThCQjBcdTY1RTVcdTVGRDdcdUZGMDlcdTMwMDIgKi9cbiAgb25FdmVudChldjogT25lYm90RXZlbnQpOiB2b2lkXG59XG5cbi8qKiBcdTUyMUJcdTVFRkFcdTRFOEJcdTRFRjZcdTUxNjVcdTUzRTNcdTk3MDBcdTg5ODFcdTc2ODRcdTRGOURcdThENTZcdTMwMDIgKi9cbmV4cG9ydCBpbnRlcmZhY2UgSW5ncmVzc09wdGlvbnMge1xuICAvKiogXHU2NzQzXHU5NjUwXHU3MEVEXHU4ODY4XHVGRjFBXHU4QkZCXHU2NzQzXHU5NjUwXHU2NjJGXHU1MUM2XHU1MTY1XHU5NUY4XHUzMDAyICovXG4gIGFjY2VzczogQWNjZXNzU3RvcmVcbiAgLyoqIGZlZWRcdUZGMUFcdTYzODhcdTY3NDNcdTRGMUFcdThCRERcdTc2ODRcdTZEODhcdTYwNkZcdTg0M0RcdThGRDlcdTkxQ0NcdTMwMDIgKi9cbiAgZmVlZDogRmVlZFxuICAvKiogXHU4NDNEXHU3NkQ4XHU1NDBFXHU3Njg0XHU1MjA2XHU1M0QxXHU1MUZBXHU1M0UzXHVGRjA4U2lnbmFsIFx1NzUxRlx1NjIxMCAvIFx1NEYxQVx1OEJERFx1OERFRlx1NzUzMVx1NjNBNVx1NTcyOFx1OEZEOVx1OTFDQ1x1RkYwOVx1MzAwMiAqL1xuICBkaXNwYXRjaDogKHJlYzogRmVlZFJlY29yZCkgPT4gdm9pZFxuICAvKiogXHU2NzNBXHU1NjY4XHU0RUJBXHU4MUVBXHU1REYxXHU3Njg0IFFRIFx1NTNGN1x1RkYxQVx1NzUyOFx1Njc2NVx1Nzg2Q1x1OEZDN1x1NkVFNFx1ODFFQVx1NTNEMVx1NkQ4OFx1NjA2Rlx1MzAwMiAqL1xuICBzZWxmVWluOiBzdHJpbmdcbiAgLyoqIFx1NjVFNVx1NUZEN1x1NTFGQVx1NTNFM1x1RkYxQVx1NTM1NVx1NEUyQVx1NEU4Qlx1NEVGNlx1NTkwNFx1NzQwNlx1NUYwMlx1NUUzOFx1NjVGNlx1NTQ0QVx1OEI2Nlx1RkYwQ1x1NEUwRFx1NjI1M1x1NjVBRFx1OEZERVx1NjNBNVx1MzAwMiAqL1xuICBsb2c/OiBMb2dTaW5rXG59XG5cbi8qKlxuICogXHU2MjhBIE9uZUJvdCBcdTRFOEJcdTRFRjZcdTg5RTNcdTY3OTBcdTYyMTBcdTRGMUFcdThCREQgaWRcdUZGMUJcdTg5RTNcdTY3OTBcdTRFMERcdTUxRkFcdTY3NjVcdUZGMDhcdTVGQzNcdThERjNcdTdCNDlcdUZGMDlcdThGRDRcdTU2REUgbnVsbFx1MzAwMlxuICogQHBhcmFtIGV2IFx1NEU4Qlx1NEVGNlx1MzAwMlxuICogQHJldHVybnMgJ2dyb3VwOjEyMycgLyAncHJpdmF0ZTo3ODknIC8gbnVsbFx1MzAwMlxuICovXG5mdW5jdGlvbiBjaGF0SWRPZihldjogT25lYm90RXZlbnQpOiBzdHJpbmcgfCBudWxsIHtcbiAgY29uc3QgZ3JvdXBJZCA9IGV2Lmdyb3VwX2lkID09PSB1bmRlZmluZWQgfHwgZXYuZ3JvdXBfaWQgPT09IG51bGwgPyAnJyA6IFN0cmluZyhldi5ncm91cF9pZClcbiAgY29uc3QgdXNlcklkID0gZXYudXNlcl9pZCA9PT0gdW5kZWZpbmVkIHx8IGV2LnVzZXJfaWQgPT09IG51bGwgPyAnJyA6IFN0cmluZyhldi51c2VyX2lkKVxuXG4gIGlmIChldi5wb3N0X3R5cGUgPT09ICdtZXNzYWdlJyB8fCBldi5wb3N0X3R5cGUgPT09ICdtZXNzYWdlX3NlbnQnKSB7XG4gICAgaWYgKGV2Lm1lc3NhZ2VfdHlwZSA9PT0gJ2dyb3VwJyAmJiBncm91cElkICE9PSAnJykgcmV0dXJuIGBncm91cDoke2dyb3VwSWR9YFxuICAgIGlmIChldi5tZXNzYWdlX3R5cGUgPT09ICdwcml2YXRlJyAmJiB1c2VySWQgIT09ICcnKSByZXR1cm4gYHByaXZhdGU6JHt1c2VySWR9YFxuICAgIHJldHVybiBudWxsXG4gIH1cbiAgaWYgKGV2LnBvc3RfdHlwZSA9PT0gJ3JlcXVlc3QnKSB7XG4gICAgaWYgKGdyb3VwSWQgIT09ICcnKSByZXR1cm4gYGdyb3VwOiR7Z3JvdXBJZH1gXG4gICAgaWYgKHVzZXJJZCAhPT0gJycpIHJldHVybiBgcHJpdmF0ZToke3VzZXJJZH1gXG4gICAgcmV0dXJuIG51bGxcbiAgfVxuICBpZiAoZXYucG9zdF90eXBlID09PSAnbm90aWNlJykge1xuICAgIGlmIChldi5ub3RpY2VfdHlwZSA9PT0gJ2dyb3VwX3JlY2FsbCcgJiYgZ3JvdXBJZCAhPT0gJycpIHJldHVybiBgZ3JvdXA6JHtncm91cElkfWBcbiAgICBpZiAoZXYubm90aWNlX3R5cGUgPT09ICdmcmllbmRfcmVjYWxsJyAmJiB1c2VySWQgIT09ICcnKSByZXR1cm4gYHByaXZhdGU6JHt1c2VySWR9YFxuICAgIHJldHVybiBudWxsXG4gIH1cbiAgcmV0dXJuIG51bGxcbn1cblxuLyoqXG4gKiBcdTUyMjRcdTY1QURcdTY2MkZcdTRFMERcdTY2MkZcdTY3M0FcdTU2NjhcdTRFQkFcdTgxRUFcdTVERjFcdTUzRDFcdTc2ODRcdUZGMDhcdTgxRUFcdTVERjFcdTUzRDFcdTc2ODRcdTRFMERcdTUxNjVcdTVFOTNcdUZGMENcdTkwN0ZcdTUxNERcdTgxRUFcdTk1RUVcdTgxRUFcdTdCNTRcdUZGMDlcdTMwMDJcbiAqIEBwYXJhbSBldiBcdTRFOEJcdTRFRjZcdTMwMDJcbiAqIEBwYXJhbSBzZWxmVWluIFx1NjczQVx1NTY2OFx1NEVCQSBRUSBcdTUzRjdcdTMwMDJcbiAqIEByZXR1cm5zIFx1NjYyRlx1ODFFQVx1NTNEMVx1NkQ4OFx1NjA2Rlx1OEZENFx1NTZERSB0cnVlXHUzMDAyXG4gKi9cbmZ1bmN0aW9uIGlzU2VsZihldjogT25lYm90RXZlbnQsIHNlbGZVaW46IHN0cmluZyk6IGJvb2xlYW4ge1xuICBpZiAoZXYucG9zdF90eXBlID09PSAnbWVzc2FnZV9zZW50JykgcmV0dXJuIHRydWVcbiAgaWYgKHNlbGZVaW4gPT09ICcnKSByZXR1cm4gZmFsc2VcbiAgcmV0dXJuIFN0cmluZyhldi51c2VyX2lkID8/ICcnKSA9PT0gc2VsZlVpbiB8fCBTdHJpbmcoZXYuc2VuZGVyPy51c2VyX2lkID8/ICcnKSA9PT0gc2VsZlVpblxufVxuXG4vKipcbiAqIFx1NTIyNFx1NjVBRFx1NkQ4OFx1NjA2Rlx1NjYyRlx1NTQyNlx1NEUzQVx1N0E3QVx1RkYwOFx1NkNBMVx1NjcwOVx1NkJCNVx1MzAwMVx1NEU1Rlx1NkNBMVx1NjcwOVx1NTM5Rlx1NTlDQlx1NjU4N1x1NjcyQ1x1RkYwOVx1MzAwMlxuICogQHBhcmFtIGV2IFx1NEU4Qlx1NEVGNlx1MzAwMlxuICogQHJldHVybnMgXHU3QTdBXHU2RDg4XHU2MDZGXHU4RkQ0XHU1NkRFIHRydWVcdTMwMDJcbiAqL1xuZnVuY3Rpb24gaXNFbXB0eShldjogT25lYm90RXZlbnQpOiBib29sZWFuIHtcbiAgY29uc3QgaGFzUmF3ID0gdHlwZW9mIGV2LnJhd19tZXNzYWdlID09PSAnc3RyaW5nJyAmJiBldi5yYXdfbWVzc2FnZS50cmltKCkgIT09ICcnXG4gIGNvbnN0IG1lc3NhZ2UgPSBldi5tZXNzYWdlXG4gIGlmIChBcnJheS5pc0FycmF5KG1lc3NhZ2UpKSByZXR1cm4gbWVzc2FnZS5sZW5ndGggPT09IDAgJiYgIWhhc1Jhd1xuICBpZiAodHlwZW9mIG1lc3NhZ2UgPT09ICdzdHJpbmcnKSByZXR1cm4gbWVzc2FnZS50cmltKCkgPT09ICcnICYmICFoYXNSYXdcbiAgcmV0dXJuIG1lc3NhZ2UgPT09IHVuZGVmaW5lZCB8fCBtZXNzYWdlID09PSBudWxsID8gIWhhc1JhdyA6IGZhbHNlXG59XG5cbi8qKlxuICogXHU1MjFCXHU1RUZBXHU0RThCXHU0RUY2XHU1MTY1XHU1M0UzXHUzMDAyXG4gKiBAcGFyYW0gb3B0aW9ucyBcdTg5QzEgSW5ncmVzc09wdGlvbnNcdTMwMDJcbiAqIEByZXR1cm5zIFx1NEU4Qlx1NEVGNlx1NTE2NVx1NTNFM1x1RkYwOG9uRXZlbnRcdUZGMDlcdTMwMDJcbiAqL1xuZXhwb3J0IGZ1bmN0aW9uIGNyZWF0ZUluZ3Jlc3Mob3B0aW9uczogSW5ncmVzc09wdGlvbnMpOiBJbmdyZXNzIHtcbiAgY29uc3QgeyBhY2Nlc3MsIGZlZWQsIGRpc3BhdGNoLCBzZWxmVWluLCBsb2cgfSA9IG9wdGlvbnNcblxuICAvKipcbiAgICogXHU1OTA0XHU3NDA2XHU0RTAwXHU2NzYxIHJlcXVlc3RcdUZGMUFcdTUzRUFcdTg0M0RcdTc2RDhcdUZGMENcdTRFMERcdTg5RTZcdTUzRDFcdTRFRkJcdTRGNTVcdTgxRUFcdTUyQThcdTUyQThcdTRGNUNcdTMwMDJcbiAgICogQHBhcmFtIGV2IFx1NEU4Qlx1NEVGNlx1MzAwMlxuICAgKiBAcGFyYW0gY2hhdElkIFx1NEYxQVx1OEJERCBpZFx1MzAwMlxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcbiAgICovXG4gIGZ1bmN0aW9uIGhhbmRsZVJlcXVlc3QoZXY6IE9uZWJvdEV2ZW50LCBjaGF0SWQ6IHN0cmluZyk6IHZvaWQge1xuICAgIGNvbnN0IHJlYyA9IHRvRmVlZFJlY29yZChldiwgY2hhdElkLCBudWxsLCB7IHNlbGZVaW4gfSlcbiAgICByZWMudGV4dCA9IEpTT04uc3RyaW5naWZ5KGV2KVxuICAgIHJlYy5zZWdzID0gWydyZXF1ZXN0J11cbiAgICByZWMubWlkID0gdHlwZW9mIGV2LmZsYWcgPT09ICdzdHJpbmcnICYmIGV2LmZsYWcgIT09ICcnID8gZXYuZmxhZyA6IHJlYy5taWRcbiAgICBmZWVkLmFwcGVuZChbcmVjXSlcbiAgfVxuXG4gIC8qKlxuICAgKiBcdTU5MDRcdTc0MDYgbm90aWNlXHVGRjFBXHU1M0VBXHU4QkE0XHU2NEE0XHU1NkRFXHVGRjBDXHU1MTc2XHU0RjU5XHU1RkZEXHU3NTY1XHUzMDAyXG4gICAqIEBwYXJhbSBldiBcdTRFOEJcdTRFRjZcdTMwMDJcbiAgICogQHBhcmFtIGNoYXRJZCBcdTRGMUFcdThCREQgaWRcdTMwMDJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXG4gICAqL1xuICBmdW5jdGlvbiBoYW5kbGVOb3RpY2UoZXY6IE9uZWJvdEV2ZW50LCBjaGF0SWQ6IHN0cmluZyk6IHZvaWQge1xuICAgIGlmIChldi5ub3RpY2VfdHlwZSAhPT0gJ2dyb3VwX3JlY2FsbCcgJiYgZXYubm90aWNlX3R5cGUgIT09ICdmcmllbmRfcmVjYWxsJykgcmV0dXJuXG4gICAgY29uc3QgbWlkID0gZXYubWVzc2FnZV9pZCA9PT0gdW5kZWZpbmVkIHx8IGV2Lm1lc3NhZ2VfaWQgPT09IG51bGwgPyAnJyA6IFN0cmluZyhldi5tZXNzYWdlX2lkKVxuICAgIGlmIChtaWQgPT09ICcnKSByZXR1cm5cbiAgICBmZWVkLm1hcmtSZWNhbGxlZChjaGF0SWQsIG1pZClcbiAgfVxuXG4gIC8qKlxuICAgKiBcdTRFOEJcdTRFRjZcdTRFM0JcdTZENDFcdTdBMEJcdUZGMUFcdTg5RTNcdTY3OTBcdTRGMUFcdThCREQgXHUyMTkyIFx1Njc0M1x1OTY1MFx1OTVGOCBcdTIxOTIgXHU3ODZDXHU4RkM3XHU2RUU0IFx1MjE5MiBcdTg0M0RcdTc2RDggXHUyMTkyIFx1NTIwNlx1NTNEMVx1MzAwMlxuICAgKiBAcGFyYW0gZXYgXHU0RThCXHU0RUY2XHUzMDAyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxuICAgKi9cbiAgZnVuY3Rpb24gaGFuZGxlKGV2OiBPbmVib3RFdmVudCk6IHZvaWQge1xuICAgIGNvbnN0IGNoYXRJZCA9IGNoYXRJZE9mKGV2KVxuICAgIGlmIChjaGF0SWQgPT09IG51bGwpIHJldHVyblxuICAgIGlmICghYWNjZXNzLmNhblJlYWQoY2hhdElkKSkgcmV0dXJuXG5cbiAgICBpZiAoZXYucG9zdF90eXBlID09PSAnbm90aWNlJykge1xuICAgICAgaGFuZGxlTm90aWNlKGV2LCBjaGF0SWQpXG4gICAgICByZXR1cm5cbiAgICB9XG4gICAgaWYgKGV2LnBvc3RfdHlwZSA9PT0gJ3JlcXVlc3QnKSB7XG4gICAgICBoYW5kbGVSZXF1ZXN0KGV2LCBjaGF0SWQpXG4gICAgICByZXR1cm5cbiAgICB9XG4gICAgaWYgKGV2LnBvc3RfdHlwZSAhPT0gJ21lc3NhZ2UnICYmIGV2LnBvc3RfdHlwZSAhPT0gJ21lc3NhZ2Vfc2VudCcpIHJldHVyblxuICAgIGlmIChpc1NlbGYoZXYsIHNlbGZVaW4pIHx8IGlzRW1wdHkoZXYpKSByZXR1cm5cblxuICAgIGNvbnN0IHJlYyA9IHRvRmVlZFJlY29yZChldiwgY2hhdElkLCBudWxsLCB7IHNlbGZVaW4gfSlcbiAgICAvLyBcdTVFNDJcdTdCNDlcdTU0N0RcdTRFMkRcdUZGMDhcdTkxQ0RcdTU5MERcdTYyOTVcdTkwMTJcdUZGMDlcdTRFMERcdTUxOERcdTUyMDZcdTUzRDFcdUZGMENcdTkwN0ZcdTUxNERcdTRFMEJcdTZFMzhcdTYyOEFcdTU0MENcdTRFMDBcdTY3NjFcdTU5MDRcdTc0MDZcdTRFMjRcdTZCMjFcbiAgICBpZiAoZmVlZC5hcHBlbmQoW3JlY10pID4gMCkge1xuICAgICAgbG9nPy5kZWJ1ZyhgJHtjaGF0SWR9IFske3JlYy5zcmN9XSAke3JlYy5uaWNrfSgke3JlYy51aWR9KTogJHtyZWMudGV4dH1gKVxuICAgICAgZGlzcGF0Y2gocmVjKVxuICAgIH1cbiAgfVxuXG4gIHJldHVybiB7XG4gICAgb25FdmVudChldjogT25lYm90RXZlbnQpOiB2b2lkIHtcbiAgICAgIHRyeSB7XG4gICAgICAgIGhhbmRsZShldilcbiAgICAgIH0gY2F0Y2ggKGVycm9yKSB7XG4gICAgICAgIGxvZz8ud2FybihgXHU0RThCXHU0RUY2XHU1MTY1XHU1M0UzXHU1OTA0XHU3NDA2XHU1OTMxXHU4RDI1XHVGRjFBJHtlcnJvciBpbnN0YW5jZW9mIEVycm9yID8gZXJyb3IubWVzc2FnZSA6IFN0cmluZyhlcnJvcil9YClcbiAgICAgIH1cbiAgICB9LFxuICB9XG59XG4iLCAiLy8gTHVtYSBcdTAwQjcgXHU2MTFGXHU3N0U1XHU1QzQyXHU4RkQwXHU4ODRDXHU2NUY2XHU4OEM1XHU5MTREXHVGRjFBXHU2MjhBXHU2NzQzXHU5NjUwIC8gZmVlZCAvIFx1NkUzOFx1NjgwNyAvIFx1N0YzQVx1NTNFMyAvIFx1NTZERVx1ODg2NSAvIFx1NEU4Qlx1NEVGNlx1NTE2NVx1NTNFM1x1NEUzMlx1NjIxMFx1NEUwMFx1NEUyQVx1NTM1NVx1NEY4QlxuLy9cbi8vIFx1OEZEOVx1NjYyRlx1NkI2NVx1OUFBNCA3IFx1NzY4NFx1NjcwMFx1NUMwRlx1ODhDNVx1OTE0RFx1NUM0Mlx1RkYwOFx1NUI4Q1x1NjU3NFx1NUJCRlx1NEUzQlx1ODhDNVx1OTE0RFx1NTcyOFx1NTQwRVx1N0VFRFx1NkI2NVx1OUFBNFx1RkYwOVx1RkYxQVxuLy8gICAtIFx1OERFRlx1NzUzMVx1NUM0Mlx1NTNFQVx1NjJGRlx1OEZEOVx1NEUwMFx1NEUyQVx1NTFGQVx1NTNFM1x1RkYwQ1x1NEUwRFx1NTE3M1x1NUZDM1x1NEUwQlx1OTc2Mlx1NTQwNCBzdG9yZSBcdTYwMEVcdTRFNDhcdTVFRkFcdUZGMUJcbi8vICAgLSBncmFudFJlYWQgXHU4RkQ0XHU1NkRFIGNoYW5nZWQ6dHJ1ZSBcdTY1RjZcdTdBQ0JcdTUyM0JcdTYyOEFcdTRGMUFcdThCRERcdTYzOTJcdThGREJcdTU2REVcdTg4NjVcdTk2MUZcdTUyMTdcdUZGMDhcdThGRDlcdTRFMDBcdTZCNjVcdTU3MjhcdThGRDlcdTkxQ0NcdTYzQTVcdUZGMDlcdUZGMUJcbi8vICAgLSBcdTU2REVcdTg4NjVcdThGREJcdTVFQTZcdTY1MzZcdTYyMTBcdTRFMDBcdTRFRkRcdTUxODVcdTVCNThcdTVGRUJcdTcxNjdcdUZGMENcdTk3NjJcdTY3N0ZcdThGNkVcdThCRTIgL2JhY2tmaWxsIFx1NUMzMVx1ODBGRFx1NzcwQlx1NTIzMFx1MzAwQ1x1NkI2M1x1NTcyOFx1NTQwQ1x1NkI2NVx1RkYxQWRvbmUvdG90YWxcdTMwMERcdUZGMUJcbi8vICAgLSBcdTYzMDlcdTRGMUFcdThCRERcdTZFMDVcdTk2NjRcdTdFREZcdTRFMDBcdThENzBcdThGRDlcdTkxQ0NcdUZGMUFmZWVkIFx1ODg0QyArIFx1NkUzOFx1NjgwNyArIFx1N0YzQVx1NTNFM1x1NEUwMFx1OEQ3N1x1NTIyMFx1RkYwQ1x1NUU3Nlx1NTE5OVx1NEUwMFx1Njc2MSBhdWRpdCBcdTc1NTlcdTc1RDVcdTMwMDJcblxuaW1wb3J0IHR5cGUgeyBMb2dTaW5rIH0gZnJvbSAnLi4vY29yZS9sb2dnZXIuanMnXG5pbXBvcnQgeyByZWRhY3QgfSBmcm9tICcuLi9jb3JlL3JlZGFjdC5qcydcbmltcG9ydCB7IGRhdGFEaXIgYXMgbHVtYURhdGFEaXIgfSBmcm9tICcuLi9jb3JlL3N0b3JlLmpzJ1xuaW1wb3J0IHsgY3JlYXRlQWNjZXNzU3RvcmUgfSBmcm9tICcuL2FjY2Vzcy5qcydcbmltcG9ydCB0eXBlIHsgQWNjZXNzU3RvcmUsIENoYXRQZXJtcyB9IGZyb20gJy4vYWNjZXNzLmpzJ1xuaW1wb3J0IHR5cGUgeyBIaXN0b3J5TXNnIH0gZnJvbSAnLi9oaXN0b3J5LmpzJ1xuaW1wb3J0IHsgY3JlYXRlQXVkaXQgfSBmcm9tICcuL2F1ZGl0LmpzJ1xuaW1wb3J0IHR5cGUgeyBBdWRpdFN0b3JlIH0gZnJvbSAnLi9hdWRpdC5qcydcbmltcG9ydCB7IGNyZWF0ZUJhY2tmaWxsV29ya2VyIH0gZnJvbSAnLi9iYWNrZmlsbC5qcydcbmltcG9ydCB0eXBlIHsgQmFja2ZpbGxQcm9ncmVzcywgQmFja2ZpbGxSZWFzb24sIEJhY2tmaWxsV29ya2VyIH0gZnJvbSAnLi9iYWNrZmlsbC5qcydcbmltcG9ydCB7IG9wZW5DdXJzb3JzLCBvcGVuR2FwcyB9IGZyb20gJy4vY3Vyc29ycy5qcydcbmltcG9ydCB0eXBlIHsgQ3Vyc29yU3RvcmUsIEdhcFN0b3JlIH0gZnJvbSAnLi9jdXJzb3JzLmpzJ1xuaW1wb3J0IHsgb3BlbkZlZWQgfSBmcm9tICcuL2ZlZWQuanMnXG5pbXBvcnQgdHlwZSB7IEZlZWQgfSBmcm9tICcuL2ZlZWQuanMnXG5pbXBvcnQgeyBjcmVhdGVJbmdyZXNzIH0gZnJvbSAnLi9pbmdyZXNzLmpzJ1xuaW1wb3J0IHR5cGUgeyBJbmdyZXNzIH0gZnJvbSAnLi9pbmdyZXNzLmpzJ1xuaW1wb3J0IHR5cGUgeyBGZWVkUmVjb3JkIH0gZnJvbSAnLi90eXBlcy5qcydcblxuLyoqIFx1OTc2Mlx1Njc3Rlx1NEUwQVx1ODk4MVx1NzcwQlx1NzY4NFx1NTZERVx1ODg2NVx1OEZEQlx1NUVBNlx1NUZFQlx1NzE2N1x1MzAwMiAqL1xuZXhwb3J0IGludGVyZmFjZSBCYWNrZmlsbFZpZXcge1xuICAvKiogXHU2QjYzXHU1NzI4XHU1NkRFXHU4ODY1XHU3Njg0XHU0RjFBXHU4QkREXHU0RTBFXHU4RkRCXHU1RUE2XHVGRjFCXHU3QTdBXHU5NUYyXHU2NUY2XHU0RTNBIG51bGxcdTMwMDIgKi9cbiAgY3VycmVudDogeyBjaGF0SWQ6IHN0cmluZzsgZG9uZTogbnVtYmVyOyB0b3RhbDogbnVtYmVyIH0gfCBudWxsXG4gIC8qKiBcdTVERjJcdTUxNjVcdTk2MUZcdTRGNDZcdThGRDhcdTZDQTFcdThERDFcdTVCOENcdTc2ODRcdTRGNUNcdTRFMUFcdTY1NzBcdUZGMDhcdTU0MkJcdTZCNjNcdTU3MjhcdThERDFcdTc2ODRcdUZGMDlcdTMwMDIgKi9cbiAgcGVuZGluZzogbnVtYmVyXG4gIC8qKiBcdTY3MDBcdThGRDFcdTRFMDBcdTZCMjFcdTU2REVcdTg4NjVcdTVCOENcdTYyMTBcdTc2ODRcdTRGMUFcdThCRERcdUZGMUJcdTRFMDBcdTZCMjFcdTkwRkRcdTZDQTFcdThERDFcdThGQzdcdTY1RjZcdTRFM0EgbnVsbFx1MzAwMiAqL1xuICBsYXN0OiB7IGNoYXRJZDogc3RyaW5nOyBhdDogbnVtYmVyIH0gfCBudWxsXG59XG5cbi8qKiBcdTY1MzlcdTY3NDNcdTk2NTBcdTc2ODRcdTdFRDNcdTY3OUNcdUZGMDhcdTc2RjRcdTYzQTVcdTdFRDlcdTk3NjJcdTY3N0ZcdTYzQTVcdTUzRTNcdTVGNTNcdTU0Q0RcdTVFOTRcdTRGNTNcdUZGMDlcdTMwMDIgKi9cbmV4cG9ydCBpbnRlcmZhY2UgQWNjZXNzQ2hhbmdlIHtcbiAgLyoqIFx1NEYxQVx1OEJERCBpZFx1MzAwMiAqL1xuICBjaGF0SWQ6IHN0cmluZ1xuICAvKiogXHU2NTM5XHU1QjhDXHU0RTRCXHU1NDBFXHU3Njg0XHU4QkZCXHU2NzQzXHU5NjUwXHUzMDAyICovXG4gIHJlYWQ6IGJvb2xlYW5cbiAgLyoqIFx1NjUzOVx1NUI4Q1x1NEU0Qlx1NTQwRVx1NzY4NFx1NTE5OVx1Njc0M1x1OTY1MFx1MzAwMiAqL1xuICB3cml0ZTogYm9vbGVhblxuICAvKiogXHU2NzJDXHU2QjIxXHU2NjJGXHU1NDI2XHU3NzFGXHU3Njg0XHU2NTM5XHU0RTg2XHU2NzQzXHU5NjUwXHVGRjA4XHU5MUNEXHU1OTBEXHU2Mzg4XHU0RTg4XHU0RTNBIGZhbHNlXHVGRjA5XHUzMDAyICovXG4gIGNoYW5nZWQ6IGJvb2xlYW5cbiAgLyoqIFx1NjYyRlx1NTQyNlx1NTZFMFx1NkI2NFx1NTQyRlx1NTJBOFx1NEU4Nlx1NTM4Nlx1NTNGMlx1NTZERVx1ODg2NVx1MzAwMiAqL1xuICBiYWNrZmlsbFN0YXJ0ZWQ6IGJvb2xlYW5cbiAgLyoqIFx1NUI4Q1x1NjU3NFx1Njc0M1x1OTY1MFx1OEJCMFx1NUY1NVx1RkYwOFx1NTQyQlx1NjM4OFx1NEU4OCAvIFx1NjRBNFx1OTUwMFx1NjVGNlx1NTIzQlx1RkYwOVx1MzAwMiAqL1xuICBwZXJtczogQ2hhdFBlcm1zXG59XG5cbi8qKiBcdTYzMDlcdTRGMUFcdThCRERcdTZFMDVcdTk2NjRcdTc2ODRcdTdFRDNcdTY3OUNcdTMwMDIgKi9cbmV4cG9ydCBpbnRlcmZhY2UgUmVtb3ZlUmVzdWx0IHtcbiAgLyoqIFx1NEYxQVx1OEJERCBpZFx1MzAwMiAqL1xuICBjaGF0SWQ6IHN0cmluZ1xuICAvKiogXHU1MjIwXHU2Mzg5XHU3Njg0XHU2RDg4XHU2MDZGXHU2NzYxXHU2NTcwXHUzMDAyICovXG4gIHJlbW92ZWQ6IG51bWJlclxuICAvKiogXHU2RTM4XHU2ODA3XHU2NjJGXHU1NDI2XHU0RTAwXHU1RTc2XHU1MjIwXHU5NjY0XHUzMDAyICovXG4gIGN1cnNvcnM6IGJvb2xlYW5cbiAgLyoqIFx1NTIyMFx1NjM4OVx1NzY4NFx1N0YzQVx1NTNFM1x1Njc2MVx1NjU3MFx1MzAwMiAqL1xuICBnYXBzOiBudW1iZXJcbn1cblxuLyoqIFx1NTIxQlx1NUVGQVx1OEZEMFx1ODg0Q1x1NjVGNlx1OTcwMFx1ODk4MVx1NzY4NFx1NEY5RFx1OEQ1Nlx1MzAwMiAqL1xuZXhwb3J0IGludGVyZmFjZSBGZWVkUnVudGltZU9wdGlvbnMge1xuICAvKiogXHU2M0QyXHU0RUY2XHU2NTcwXHU2MzZFXHU2ODM5XHU3NkVFXHU1RjU1XHVGRjFCXHU0RTBEXHU0RjIwXHU3NTI4IHN0b3JlLnRzIFx1NzY4NCBkYXRhRGlyKClcdUZGMDhcdTUzRDcgTFVNQV9EQVRBX0RJUiBcdTVGNzFcdTU0Q0RcdUZGMDlcdTMwMDIgKi9cbiAgZGF0YURpcj86IHN0cmluZ1xuICAvKiogXHU0RTNCXHU0RUJBIFFRIFx1NTNGN1x1RkYxQVx1NEUzQlx1NEVCQVx1NzlDMVx1ODA0QVx1NjA1Mlx1OEJGQlx1NTE5OVx1MzAwMVx1NEUwRFx1ODQzRCBhY2Nlc3MuanNvblx1MzAwMlxuICAgKiAgXHU0RjIwXHU1MUZEXHU2NTcwXHU2NUY2XHU2QkNGXHU2QjIxXHU3M0IwXHU1M0Q2XHVGRjA4XHU5NzYyXHU2NzdGXHU2NTM5XHU1M0Y3XHU1NDBFXHU3QUNCXHU1MzczXHU3NTFGXHU2NTQ4XHVGRjA5XHUzMDAyICovXG4gIG93bmVyVWluOiBzdHJpbmcgfCAoKCkgPT4gc3RyaW5nKVxuICAvKiogXHU2NzNBXHU1NjY4XHU0RUJBIFFRIFx1NTNGN1x1RkYxQVx1Nzg2Q1x1OEZDN1x1NkVFNFx1ODFFQVx1NTNEMVx1NkQ4OFx1NjA2Rlx1MzAwMVx1NTIyNFx1NUI5QSBhdEJvdFx1MzAwMiAqL1xuICBzZWxmVWluOiBzdHJpbmdcbiAgLyoqIFx1NTNENlx1NUY1M1x1NTI0RFx1NjVGNlx1NTIzQlx1RkYwQ1x1OUVEOFx1OEJBNCBEYXRlLm5vd1x1RkYxQlx1NkQ0Qlx1OEJENVx1NkNFOFx1NTE2NVx1NTA0N1x1NjVGNlx1OTQ5Rlx1MzAwMiAqL1xuICBub3c/OiAoKSA9PiBudW1iZXJcbiAgLyoqIFx1NjVFNVx1NUZEN1x1NTFGQVx1NTNFM1x1MzAwMiAqL1xuICBsb2c/OiBMb2dTaW5rXG4gIC8qKiBcdTYyQzlcdTRFMDBcdTk4NzVcdTUzODZcdTUzRjJcdUZGMUJcdThGREVcdTYzQTVcdTVDNDJcdTYzQTVcdTU5N0RcdTU0MEVcdTc1MzFcdTg4QzVcdTkxNERcdTVDNDJcdTZDRThcdTUxNjVcdUZGMENcdTRFMERcdTRGMjBcdTY1RjZcdTU2REVcdTg4NjVcdTUzRUFcdThCQjBcdTY1RTVcdTVGRDdcdTMwMDIgKi9cbiAgZmV0Y2g/OiAoY2hhdElkOiBzdHJpbmcsIHBhZ2U6IHsgc2VxPzogbnVtYmVyOyBjb3VudDogbnVtYmVyIH0pID0+IFByb21pc2U8SGlzdG9yeU1zZ1tdPlxuICAvKiogXHU2QkNGXHU3OUNEXHU1NkRFXHU4ODY1XHU1MzlGXHU1NkUwXHU3Njg0XHU2QjIxXHU2NTcwXHU0RTBBXHU5NjUwXHVGRjBDXHU5RUQ4XHU4QkE0IDUwMCAvIDIwMCAvIDUwXHUzMDAyICovXG4gIGxpbWl0cz86IFJlY29yZDxCYWNrZmlsbFJlYXNvbiwgbnVtYmVyPlxuICAvKiogXHU1MzU1XHU5ODc1XHU2NzYxXHU2NTcwXHVGRjBDXHU5RUQ4XHU4QkE0IDUwXHUzMDAyICovXG4gIHBhZ2VTaXplPzogbnVtYmVyXG4gIC8qKiBcdTc2RjhcdTkwQkJcdTRFMjRcdTZCMjFcdThCRjdcdTZDNDJcdTRFNEJcdTk1RjRcdTc2ODRcdTdCNDlcdTVGODVcdUZGMENcdTlFRDhcdThCQTQgNTAwbXNcdTMwMDIgKi9cbiAgcmVxdWVzdEludGVydmFsTXM/OiBudW1iZXJcbiAgLyoqIFx1N0I0OVx1NUY4NVx1NUI5RVx1NzNCMFx1RkYxQlx1NkQ0Qlx1OEJENVx1NkNFOFx1NTE2NVx1MzAwQ1x1NTNFQVx1NjNBOFx1OEZEQlx1NTA0N1x1NjVGNlx1OTQ5Rlx1MzAwRFx1NzY4NFx1NzI0OFx1NjcyQ1x1MzAwMiAqL1xuICBzbGVlcD86IChtczogbnVtYmVyKSA9PiBQcm9taXNlPHZvaWQ+XG4gIC8qKiBcdTg0M0RcdTc2RDhcdTU0MEVcdTc2ODRcdTUyMDZcdTUzRDFcdTUxRkFcdTUzRTNcdUZGMDhTaWduYWwgLyBcdTRGMUFcdThCRERcdThERUZcdTc1MzFcdTc2ODRcdTYzMDJcdTcwQjlcdUZGMDlcdUZGMUJcdTlFRDhcdThCQTRcdTRFQzBcdTRFNDhcdTkwRkRcdTRFMERcdTUwNUFcdTMwMDIgKi9cbiAgZGlzcGF0Y2g/OiAocmVjOiBGZWVkUmVjb3JkKSA9PiB2b2lkXG59XG5cbi8qKiBcdThGRDBcdTg4NENcdTY1RjZcdTUxRkFcdTUzRTNcdUZGMUFcdThERUZcdTc1MzFcdTRFMEVcdTk3NjJcdTY3N0ZcdTUzRUFcdThCQTRcdThGRDlcdTRFMDBcdTVDNDJcdTMwMDIgKi9cbmV4cG9ydCBpbnRlcmZhY2UgRmVlZFJ1bnRpbWUge1xuICAvKiogXHU2NzQzXHU5NjUwXHU3MEVEXHU4ODY4XHUzMDAyICovXG4gIGFjY2VzczogQWNjZXNzU3RvcmVcbiAgLyoqIFx1NkQ4OFx1NjA2Rlx1NUI1OFx1NTBBOFx1MzAwMiAqL1xuICBmZWVkOiBGZWVkXG4gIC8qKiBcdTZFMzhcdTY4MDdcdTMwMDIgKi9cbiAgY3Vyc29yczogQ3Vyc29yU3RvcmVcbiAgLyoqIFx1N0YzQVx1NTNFM1x1MzAwMiAqL1xuICBnYXBzOiBHYXBTdG9yZVxuICAvKiogXHU2NTRGXHU2MTFGXHU1MkE4XHU0RjVDXHU3NTU5XHU3NUQ1XHUzMDAyICovXG4gIGF1ZGl0OiBBdWRpdFN0b3JlXG4gIC8qKiBcdTU2REVcdTg4NjVcdTk2MUZcdTUyMTdcdTMwMDIgKi9cbiAgYmFja2ZpbGw6IEJhY2tmaWxsV29ya2VyXG4gIC8qKiBcdTRFOEJcdTRFRjZcdTUxNjVcdTUzRTNcdUZGMDhcdThGREVcdTYzQTVcdTVDNDJcdTYzQTVcdTRFMEFcdTU0MEVcdTc1MzFcdTVCODNcdTU1ODJcdTRFOEJcdTRFRjZcdUZGMDlcdTMwMDIgKi9cbiAgaW5ncmVzczogSW5ncmVzc1xuICAvKiogXHU2MzkyXHU0RTAwXHU2QjIxIHJlc3RhcnQgXHU1NkRFXHU4ODY1XHVGRjA4XHU0RTNCXHU0RUJBXHU3OUMxXHU4MDRBICsgXHU1REYyXHU2Mzg4XHU2NzQzXHU0RjFBXHU4QkREXHVGRjA5XHVGRjBDXHU4ODY1XHU0RTBBIERTSCBcdTUxNzNcdTk1RURcdTY3MUZcdTk1RjRcdTc2ODRcdTZEODhcdTYwNkZcdUZGMUJcdTUzRUZcdTkxQ0RcdTU5MERcdThDMDNcdTc1MjhcdUZGMENcdTVFNDJcdTdCNDlcdTk3NjAgZmVlZCBcdTRFMEVcdTZFMzhcdTY4MDdcdTMwMDIgKi9cbiAgc3RhcnQoKTogdm9pZFxuICAvKiogXHU1QjlFXHU2NUY2XHU4RkRFXHU2M0E1XHU2NUFEXHU3RUJGXHU1NDBFXHU5MUNEXHU2NUIwXHU4RkRFXHU0RTBBXHVGRjA4ZnJvbVx1MjE5MnRvIFx1N0E5N1x1NTNFM1x1NkNBMVx1NTcyOFx1NjUzNlx1RkYwOVx1RkYxQVx1N0VEOVx1NjM4OFx1Njc0M1x1NEYxQVx1OEJERFx1OEJCMFx1N0YzQVx1NTNFM1x1NUU3Nlx1NjM5MiByZWNvbm5lY3QgXHU1NkRFXHU4ODY1XHUzMDAyICovXG4gIG5vdGVEaXNjb25uZWN0KGZyb206IG51bWJlciwgdG86IG51bWJlcik6IHZvaWRcbiAgLyoqIFx1NjUzOVx1OEJGQiAvIFx1NTE5OVx1Njc0M1x1OTY1MFx1RkYxQlx1NjM4OFx1NEU4OFx1OEJGQlx1Njc0M1x1OTY1MFx1NEUxNFx1NzcxRlx1NzY4NFx1NTNEOFx1NjZGNFx1NjVGNlx1ODFFQVx1NTJBOFx1NjM5Mlx1NTZERVx1ODg2NVx1MzAwMiAqL1xuICBzZXRBY2Nlc3MoY2hhdElkOiBzdHJpbmcsIHBhdGNoOiB7IHJlYWQ/OiBib29sZWFuOyB3cml0ZT86IGJvb2xlYW4gfSk6IEFjY2Vzc0NoYW5nZVxuICAvKiogXHU1M0Q2XHU1NkRFXHU4ODY1XHU4RkRCXHU1RUE2XHU1RkVCXHU3MTY3XHVGRjA4XHU5NzYyXHU2NzdGXHU4RjZFXHU4QkUyXHVGRjA5XHUzMDAyICovXG4gIGJhY2tmaWxsU3RhdGUoKTogQmFja2ZpbGxWaWV3XG4gIC8qKiBcdTYzMDlcdTRGMUFcdThCRERcdTZFMDVcdTk2NjRcdTZEODhcdTYwNkZcdTMwMDFcdTZFMzhcdTY4MDdcdTMwMDFcdTdGM0FcdTUzRTNcdTVFNzZcdTc1NTlcdTc1RDVcdTMwMDIgKi9cbiAgcmVtb3ZlQ2hhdChjaGF0SWQ6IHN0cmluZywgdmlhPzogc3RyaW5nKTogUHJvbWlzZTxSZW1vdmVSZXN1bHQ+XG4gIC8qKiBcdTdCNDlcdTU2REVcdTg4NjVcdTk2MUZcdTUyMTdcdThERDFcdTVCOENcdUZGMDhcdTZENEJcdThCRDVcdTRFMEVcdTUzNzhcdThGN0RcdTY1RjZcdTc1MjhcdUZGMDlcdTMwMDIgKi9cbiAgaWRsZSgpOiBQcm9taXNlPHZvaWQ+XG4gIC8qKiBcdTVGM0FcdTUyMzYgZmx1c2ggXHU1RTc2XHU1MDVDXHU1QjlBXHU2NUY2XHU1NjY4XHVGRjA4XHU2MzAyXHU1QkJGXHU0RTNCXHU3NTFGXHU1NDdEXHU1NDY4XHU2NzFGXHVGRjA5XHUzMDAyICovXG4gIGNsb3NlKCk6IFByb21pc2U8dm9pZD5cbn1cblxuLyoqIFx1NTZERVx1ODg2NVx1NEUwQVx1OTY1MFx1OUVEOFx1OEJBNFx1NTAzQ1x1RkYxQVx1OTk5Nlx1NkIyMVx1NjM4OFx1NEU4OCAvIFx1NUYwMFx1NjczQVx1ODg2NVx1OUY1MCAvIFx1OTFDRFx1OEZERVx1ODg2NVx1OUY1MFx1MzAwMiAqL1xuY29uc3QgREVGQVVMVF9MSU1JVFM6IFJlY29yZDxCYWNrZmlsbFJlYXNvbiwgbnVtYmVyPiA9IHsgZ3JhbnQ6IDUwMCwgcmVzdGFydDogMjAwLCByZWNvbm5lY3Q6IDUwIH1cblxuLyoqXG4gKiBcdTY3ODRcdTkwMjBcdThGRDBcdTg4NENcdTY1RjZcdUZGMUFcdTYyNDBcdTY3MDkgc3RvcmUgXHU1MTcxXHU3NTI4XHU0RTAwXHU0RTJBXHU2NTcwXHU2MzZFXHU3NkVFXHU1RjU1XHU0RTBFXHU2NUY2XHU5NDlGXHUzMDAyXG4gKiBAcGFyYW0gb3B0aW9ucyBcdTg5QzEgRmVlZFJ1bnRpbWVPcHRpb25zXHUzMDAyXG4gKiBAcmV0dXJucyBcdThGRDBcdTg4NENcdTY1RjZcdTUxRkFcdTUzRTNcdTMwMDJcbiAqL1xuZXhwb3J0IGZ1bmN0aW9uIGNyZWF0ZUZlZWRSdW50aW1lKG9wdGlvbnM6IEZlZWRSdW50aW1lT3B0aW9ucyk6IEZlZWRSdW50aW1lIHtcbiAgY29uc3Qgbm93ID0gb3B0aW9ucy5ub3cgPz8gRGF0ZS5ub3dcbiAgY29uc3QgbG9nID0gb3B0aW9ucy5sb2dcbiAgY29uc3QgZGlyID0gb3B0aW9ucy5kYXRhRGlyID8/IGx1bWFEYXRhRGlyKClcblxuICBjb25zdCBhY2Nlc3MgPSBjcmVhdGVBY2Nlc3NTdG9yZSh7IGRhdGFEaXI6IGRpciwgb3duZXJVaW46IG9wdGlvbnMub3duZXJVaW4sIG5vdywgbG9nIH0pXG4gIGNvbnN0IGZlZWQgPSBvcGVuRmVlZCh7IGRhdGFEaXI6IGRpciwgbm93LCBsb2cgfSlcbiAgY29uc3QgY3Vyc29ycyA9IG9wZW5DdXJzb3JzKHsgZGF0YURpcjogZGlyLCBsb2cgfSlcbiAgY29uc3QgZ2FwcyA9IG9wZW5HYXBzKHsgZGF0YURpcjogZGlyLCBsb2cgfSlcbiAgY29uc3QgYXVkaXQgPSBjcmVhdGVBdWRpdCh7IGRhdGFEaXI6IGRpciwgbm93LCBsb2cgfSlcblxuICAvKiogXHU2QjYzXHU1NzI4XHU4REQxXHU3Njg0XHU0RjFBXHU4QkREXHU4RkRCXHU1RUE2XHVGRjFCXHU3QTdBXHU5NUYyXHU2NUY2XHU0RTNBIG51bGxcdTMwMDIgKi9cbiAgbGV0IGN1cnJlbnQ6IHsgY2hhdElkOiBzdHJpbmc7IGRvbmU6IG51bWJlcjsgdG90YWw6IG51bWJlciB9IHwgbnVsbCA9IG51bGxcbiAgLyoqIFx1NURGMlx1NTE2NVx1OTYxRlx1NEY0Nlx1OEZEOFx1NkNBMVx1OEREMVx1NUI4Q1x1NzY4NFx1NEY1Q1x1NEUxQVx1NjU3MFx1MzAwMiAqL1xuICBsZXQgcGVuZGluZyA9IDBcbiAgLyoqIFx1NjcwMFx1OEZEMVx1NEUwMFx1NkIyMVx1NTZERVx1ODg2NVx1NUI4Q1x1NjIxMFx1NzY4NFx1NEYxQVx1OEJERFx1MzAwMiAqL1xuICBsZXQgbGFzdDogeyBjaGF0SWQ6IHN0cmluZzsgYXQ6IG51bWJlciB9IHwgbnVsbCA9IG51bGxcblxuICBjb25zdCBiYWNrZmlsbCA9IGNyZWF0ZUJhY2tmaWxsV29ya2VyKHtcbiAgICBmZWVkLFxuICAgIGN1cnNvcnMsXG4gICAgZ2FwcyxcbiAgICBmZXRjaDpcbiAgICAgIG9wdGlvbnMuZmV0Y2ggPz9cbiAgICAgIChhc3luYyAoKSA9PiB7XG4gICAgICAgIHRocm93IG5ldyBFcnJvcignT25lQm90IFx1N0Y1MVx1NTE3M1x1OEZEOFx1NkNBMVx1NjNBNVx1NTE2NVx1RkYwQ1x1NTZERVx1ODg2NVx1NjY4Mlx1NEUwRFx1NTNFRlx1NzUyOCcpXG4gICAgICB9KSxcbiAgICBsaW1pdHM6IG9wdGlvbnMubGltaXRzID8/IERFRkFVTFRfTElNSVRTLFxuICAgIHBhZ2VTaXplOiBvcHRpb25zLnBhZ2VTaXplLFxuICAgIHJlcXVlc3RJbnRlcnZhbE1zOiBvcHRpb25zLnJlcXVlc3RJbnRlcnZhbE1zLFxuICAgIHNsZWVwOiBvcHRpb25zLnNsZWVwLFxuICAgIG5vdyxcbiAgICBzZWxmVWluOiBvcHRpb25zLnNlbGZVaW4sXG4gICAgbG9nLFxuICB9KVxuXG4gIGJhY2tmaWxsLm9uUHJvZ3Jlc3MoKHByb2dyZXNzOiBCYWNrZmlsbFByb2dyZXNzKTogdm9pZCA9PiB7XG4gICAgY3VycmVudCA9IHsgY2hhdElkOiBwcm9ncmVzcy5jaGF0SWQsIGRvbmU6IHByb2dyZXNzLmRvbmUsIHRvdGFsOiBwcm9ncmVzcy50b3RhbCB9XG4gIH0pXG4gIGJhY2tmaWxsLm9uRG9uZSgoZG9uZSk6IHZvaWQgPT4ge1xuICAgIHBlbmRpbmcgPSBNYXRoLm1heCgwLCBwZW5kaW5nIC0gMSlcbiAgICBpZiAoY3VycmVudD8uY2hhdElkID09PSBkb25lLmNoYXRJZCkgY3VycmVudCA9IG51bGxcbiAgICBsYXN0ID0geyBjaGF0SWQ6IGRvbmUuY2hhdElkLCBhdDogbm93KCkgfVxuICB9KVxuXG4gIGNvbnN0IGluZ3Jlc3MgPSBjcmVhdGVJbmdyZXNzKHtcbiAgICBhY2Nlc3MsXG4gICAgZmVlZCxcbiAgICBkaXNwYXRjaDogb3B0aW9ucy5kaXNwYXRjaCA/PyAoKCkgPT4ge30pLFxuICAgIHNlbGZVaW46IG9wdGlvbnMuc2VsZlVpbixcbiAgICBsb2csXG4gIH0pXG5cbiAgLyoqXG4gICAqIFx1NjI4QVx1NEYxQVx1OEJERFx1NjM5Mlx1OEZEQlx1NTZERVx1ODg2NVx1OTYxRlx1NTIxN1x1RkYwQ1x1NUU3Nlx1OEJCMFx1OEQyNlx1N0I0OVx1NUI4M1x1N0VEM1x1Njc1Rlx1MzAwMlxuICAgKiBAcGFyYW0gY2hhdElkIFx1NEYxQVx1OEJERCBpZFx1MzAwMlxuICAgKiBAcGFyYW0gcmVhc29uIFx1NTZERVx1ODg2NVx1NTM5Rlx1NTZFMFx1MzAwMlxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcbiAgICovXG4gIGZ1bmN0aW9uIGVucXVldWVCYWNrZmlsbChjaGF0SWQ6IHN0cmluZywgcmVhc29uOiBCYWNrZmlsbFJlYXNvbik6IHZvaWQge1xuICAgIHBlbmRpbmcgKz0gMVxuICAgIGJhY2tmaWxsLmVucXVldWUoeyBjaGF0SWQsIHJlYXNvbiB9KVxuICB9XG5cbiAgLyoqXG4gICAqIFx1NTNENlx1NjdEMFx1NEYxQVx1OEJERFx1NzY4NFx1NUI4Q1x1NjU3NFx1Njc0M1x1OTY1MFx1RkYxQlx1NkNBMVx1NjcwOVx1OEJCMFx1NUY1NVx1NjVGNlx1NjMwOVx1OUVEOFx1OEJBNFx1NTAzQyArIFx1NUY1M1x1NEUwQlx1NUYwMFx1NTE3M1x1NjJGQ1x1NEUwMFx1NjgzQ1x1MzAwMlxuICAgKiBAcGFyYW0gY2hhdElkIFx1NEYxQVx1OEJERCBpZFx1MzAwMlxuICAgKiBAcmV0dXJucyBcdTY3NDNcdTk2NTBcdThCQjBcdTVGNTVcdTMwMDJcbiAgICovXG4gIGZ1bmN0aW9uIHBlcm1zT2YoY2hhdElkOiBzdHJpbmcpOiBDaGF0UGVybXMge1xuICAgIGNvbnN0IGZvdW5kID0gYWNjZXNzLmxpc3QoKS5maW5kKChpdGVtKSA9PiBpdGVtLmNoYXRJZCA9PT0gY2hhdElkKVxuICAgIGlmIChmb3VuZCkge1xuICAgICAgcmV0dXJuIHtcbiAgICAgICAgcmVhZDogZm91bmQucmVhZCxcbiAgICAgICAgd3JpdGU6IGZvdW5kLndyaXRlLFxuICAgICAgICByZWFkR3JhbnRlZEF0OiBmb3VuZC5yZWFkR3JhbnRlZEF0LFxuICAgICAgICB3cml0ZUdyYW50ZWRBdDogZm91bmQud3JpdGVHcmFudGVkQXQsXG4gICAgICAgIHJldm9rZWRSZWFkQXQ6IGZvdW5kLnJldm9rZWRSZWFkQXQsXG4gICAgICAgIHJldm9rZWRXcml0ZUF0OiBmb3VuZC5yZXZva2VkV3JpdGVBdCxcbiAgICAgIH1cbiAgICB9XG4gICAgcmV0dXJuIHtcbiAgICAgIHJlYWQ6IGFjY2Vzcy5jYW5SZWFkKGNoYXRJZCksXG4gICAgICB3cml0ZTogYWNjZXNzLmNhbldyaXRlKGNoYXRJZCksXG4gICAgICByZWFkR3JhbnRlZEF0OiBudWxsLFxuICAgICAgd3JpdGVHcmFudGVkQXQ6IG51bGwsXG4gICAgICByZXZva2VkUmVhZEF0OiBudWxsLFxuICAgICAgcmV2b2tlZFdyaXRlQXQ6IG51bGwsXG4gICAgfVxuICB9XG5cbiAgcmV0dXJuIHtcbiAgICBhY2Nlc3MsXG4gICAgZmVlZCxcbiAgICBjdXJzb3JzLFxuICAgIGdhcHMsXG4gICAgYXVkaXQsXG4gICAgYmFja2ZpbGwsXG4gICAgaW5ncmVzcyxcblxuICAgIHN0YXJ0KCk6IHZvaWQge1xuICAgICAgLy8gXHU0RTNCXHU0RUJBXHU3OUMxXHU4MDRBXHU0RTBEXHU1NzI4IGFjY2Vzcy5saXN0KCkgXHU5MUNDXHVGRjA4XHU2MDUyXHU4QkZCXHU1MTk5XHUzMDAxXHU0RTBEXHU4NDNEXHU3NkQ4XHVGRjA5XHVGRjBDXHU4OTgxXHU1MzU1XHU3MkVDXHU1MkEwXHU4RkRCXHU2NzY1XG4gICAgICBjb25zdCBjaGF0cyA9IG5ldyBTZXQ8c3RyaW5nPigpXG4gICAgICBjb25zdCBvd25lciA9IGFjY2Vzcy5vd25lckNoYXRJZCgpXG4gICAgICBpZiAob3duZXIgIT09ICcnKSBjaGF0cy5hZGQob3duZXIpXG4gICAgICBmb3IgKGNvbnN0IGl0ZW0gb2YgYWNjZXNzLmxpc3QoKSkgaWYgKGl0ZW0ucmVhZCkgY2hhdHMuYWRkKGl0ZW0uY2hhdElkKVxuICAgICAgZm9yIChjb25zdCBjaGF0SWQgb2YgY2hhdHMpIGVucXVldWVCYWNrZmlsbChjaGF0SWQsICdyZXN0YXJ0JylcbiAgICAgIGlmIChjaGF0cy5zaXplID4gMCkgbG9nPy5pbmZvKGBcdTU0MkZcdTUyQThcdTU2REVcdTg4NjVcdUZGMUEke2NoYXRzLnNpemV9IFx1NEUyQVx1NEYxQVx1OEJERFx1RkYwOFx1NTQyQlx1NEUzQlx1NEVCQVx1NzlDMVx1ODA0QVx1RkYwOWApXG4gICAgfSxcblxuICAgIG5vdGVEaXNjb25uZWN0KGZyb206IG51bWJlciwgdG86IG51bWJlcik6IHZvaWQge1xuICAgICAgLy8gXHU1M0VBXHU2NzA5XHU2Mzg4XHU2NzQzXHU0RjFBXHU4QkREXHU2MjREXHU1M0VGXHU4MEZEXHU0RTIyXHU1QjlFXHU2NUY2XHU2RDg4XHU2MDZGXHVGRjBDXHU3RjNBXHU1M0UzXHU0RTVGXHU1QzMxXHU1M0VBXHU0RTNBXHU1QjgzXHU0RUVDXHU4QkIwXG4gICAgICBjb25zdCBjaGF0cyA9IG5ldyBTZXQ8c3RyaW5nPigpXG4gICAgICBjb25zdCBvd25lciA9IGFjY2Vzcy5vd25lckNoYXRJZCgpXG4gICAgICBpZiAob3duZXIgIT09ICcnKSBjaGF0cy5hZGQob3duZXIpXG4gICAgICBmb3IgKGNvbnN0IGl0ZW0gb2YgYWNjZXNzLmxpc3QoKSkgaWYgKGl0ZW0ucmVhZCkgY2hhdHMuYWRkKGl0ZW0uY2hhdElkKVxuICAgICAgaWYgKGNoYXRzLnNpemUgPT09IDApIHJldHVyblxuICAgICAgZm9yIChjb25zdCBjaGF0SWQgb2YgY2hhdHMpIHtcbiAgICAgICAgLy8gXHU1MTQ4XHU4QkIwXHU3RjNBXHU1M0UzXHU1MThEXHU2MzkyXHU1NkRFXHU4ODY1XHVGRjFBXHU1NkRFXHU4ODY1XHU4ODY1XHU1Rjk3XHU0RTBBXHU3Njg0XHU5MEU4XHU1MjA2XHU0RjFBXHU4OEFCXHU1RTQyXHU3QjQ5XHU3RDIyXHU1RjE1XHU2MzIxXHU0RjRGXHU5MUNEXHU1OTBEXHU1MTY1XHU1RTkzXHVGRjBDXHU4ODY1XHU0RTBEXHU0RTBBXHU3Njg0XHU3NTU5XHU3NzQwXHU3RjNBXHU1M0UzXHU1M0VGXHU4OUUzXHU5MUNBXG4gICAgICAgIGdhcHMucmVjb3JkKHsgY2hhdElkLCBhdDogdG8sIHJlYXNvbjogJ1x1OEZERVx1NjNBNVx1NEUyRFx1NjVBRCcsIGZyb21BdDogZnJvbSwgdG9BdDogdG8sIGJmOiAncmVjb25uZWN0JyB9KVxuICAgICAgICBlbnF1ZXVlQmFja2ZpbGwoY2hhdElkLCAncmVjb25uZWN0JylcbiAgICAgIH1cbiAgICAgIGxvZz8uaW5mbyhcbiAgICAgICAgcmVkYWN0KGBcdTVCOUVcdTY1RjZcdThGREVcdTYzQTVcdTY1QURcdTdFQkYgJHtNYXRoLnJvdW5kKCh0byAtIGZyb20pIC8gMTAwMCl9IFx1NzlEMlx1NTQwRVx1NjA2Mlx1NTkwRFx1RkYxQSR7Y2hhdHMuc2l6ZX0gXHU0RTJBXHU0RjFBXHU4QkREXHU4QkIwXHU3RjNBXHU1M0UzXHU1RTc2XHU2MzkyXHU5MUNEXHU4RkRFXHU1NkRFXHU4ODY1YCksXG4gICAgICApXG4gICAgfSxcblxuICAgIHNldEFjY2VzcyhjaGF0SWQ6IHN0cmluZywgcGF0Y2g6IHsgcmVhZD86IGJvb2xlYW47IHdyaXRlPzogYm9vbGVhbiB9KTogQWNjZXNzQ2hhbmdlIHtcbiAgICAgIGxldCBjaGFuZ2VkID0gZmFsc2VcbiAgICAgIGxldCBiYWNrZmlsbFN0YXJ0ZWQgPSBmYWxzZVxuICAgICAgaWYgKHBhdGNoLnJlYWQgPT09IHRydWUpIHtcbiAgICAgICAgY29uc3QgcmVzdWx0ID0gYWNjZXNzLmdyYW50UmVhZChjaGF0SWQpXG4gICAgICAgIGNoYW5nZWQgPSBjaGFuZ2VkIHx8IHJlc3VsdC5jaGFuZ2VkXG4gICAgICAgIGlmIChyZXN1bHQuY2hhbmdlZCkge1xuICAgICAgICAgIGVucXVldWVCYWNrZmlsbChjaGF0SWQsICdncmFudCcpXG4gICAgICAgICAgYmFja2ZpbGxTdGFydGVkID0gdHJ1ZVxuICAgICAgICB9XG4gICAgICB9IGVsc2UgaWYgKHBhdGNoLnJlYWQgPT09IGZhbHNlKSB7XG4gICAgICAgIGNoYW5nZWQgPSBhY2Nlc3MucmV2b2tlUmVhZChjaGF0SWQpLmNoYW5nZWQgfHwgY2hhbmdlZFxuICAgICAgfVxuICAgICAgaWYgKHBhdGNoLndyaXRlID09PSB0cnVlKSBjaGFuZ2VkID0gYWNjZXNzLmdyYW50V3JpdGUoY2hhdElkKS5jaGFuZ2VkIHx8IGNoYW5nZWRcbiAgICAgIGVsc2UgaWYgKHBhdGNoLndyaXRlID09PSBmYWxzZSkgY2hhbmdlZCA9IGFjY2Vzcy5yZXZva2VXcml0ZShjaGF0SWQpLmNoYW5nZWQgfHwgY2hhbmdlZFxuXG4gICAgICBjb25zdCBwZXJtcyA9IHBlcm1zT2YoY2hhdElkKVxuICAgICAgLy8gXHU0RjFBXHU4QkREIGlkIFx1NEUwRFx1NjYyRlx1NjU0Rlx1NjExRlx1NTAzQ1x1RkYwQ1x1NEY0Nlx1NEVDRFx1N0VERlx1NEUwMFx1OEZDNyByZWRhY3RcdUZGMENcdTkwN0ZcdTUxNERcdTVDMDZcdTY3NjVcdTY1RTVcdTVGRDdcdTkxQ0NcdTZERjdcdThGREJcdTUyMkJcdTc2ODRcdTVCNTdcdTZCQjVcbiAgICAgIGxvZz8uaW5mbyhcbiAgICAgICAgcmVkYWN0KFxuICAgICAgICAgIGBcdTRGMUFcdThCRERcdTY3NDNcdTk2NTAgJHtjaGF0SWR9XHVGRjFBXHU4QkZCPSR7cGVybXMucmVhZCA/ICdcdTVGMDAnIDogJ1x1NTE3Myd9IFx1NTE5OT0ke3Blcm1zLndyaXRlID8gJ1x1NUYwMCcgOiAnXHU1MTczJ30ke2NoYW5nZWQgPyAnXHVGRjA4XHU1REYyXHU1M0Q4XHU2NkY0XHVGRjA5JyA6ICdcdUZGMDhcdTY1RTBcdTUzRDhcdTUzMTZcdUZGMDknfWAsXG4gICAgICAgICksXG4gICAgICApXG4gICAgICByZXR1cm4geyBjaGF0SWQsIHJlYWQ6IHBlcm1zLnJlYWQsIHdyaXRlOiBwZXJtcy53cml0ZSwgY2hhbmdlZCwgYmFja2ZpbGxTdGFydGVkLCBwZXJtcyB9XG4gICAgfSxcblxuICAgIGJhY2tmaWxsU3RhdGUoKTogQmFja2ZpbGxWaWV3IHtcbiAgICAgIHJldHVybiB7IGN1cnJlbnQsIHBlbmRpbmcsIGxhc3QgfVxuICAgIH0sXG5cbiAgICBhc3luYyByZW1vdmVDaGF0KGNoYXRJZDogc3RyaW5nLCB2aWEgPSAnYXBpJyk6IFByb21pc2U8UmVtb3ZlUmVzdWx0PiB7XG4gICAgICBjb25zdCByZW1vdmVkID0gYXdhaXQgZmVlZC5yZW1vdmVDaGF0KGNoYXRJZClcbiAgICAgIGNvbnN0IGN1cnNvcnNSZW1vdmVkID0gY3Vyc29ycy5yZW1vdmUoY2hhdElkKVxuICAgICAgY29uc3QgZ2Fwc1JlbW92ZWQgPSBnYXBzLmNsZWFyKGNoYXRJZClcbiAgICAgIGF1ZGl0LnJlY29yZCh7IGFjdGlvbjogJ2ZlZWQucmVtb3ZlJywgY2hhdElkLCByZW1vdmVkLCBjdXJzb3JzOiBjdXJzb3JzUmVtb3ZlZCwgZ2FwczogZ2Fwc1JlbW92ZWQsIHZpYSB9KVxuICAgICAgbG9nPy5pbmZvKFxuICAgICAgICByZWRhY3QoXG4gICAgICAgICAgYFx1NkUwNVx1OTY2NFx1NEYxQVx1OEJERFx1NjU3MFx1NjM2RSAke2NoYXRJZH1cdUZGMUFcdTZEODhcdTYwNkYgJHtyZW1vdmVkfSBcdTY3NjFcdUZGMENcdTZFMzhcdTY4MDcgJHtjdXJzb3JzUmVtb3ZlZCA/ICdcdTVERjJcdTUyMjAnIDogJ1x1NjVFMCd9XHVGRjBDXHU3RjNBXHU1M0UzICR7Z2Fwc1JlbW92ZWR9IFx1Njc2MWAsXG4gICAgICAgICksXG4gICAgICApXG4gICAgICByZXR1cm4geyBjaGF0SWQsIHJlbW92ZWQsIGN1cnNvcnM6IGN1cnNvcnNSZW1vdmVkLCBnYXBzOiBnYXBzUmVtb3ZlZCB9XG4gICAgfSxcblxuICAgIGFzeW5jIGlkbGUoKTogUHJvbWlzZTx2b2lkPiB7XG4gICAgICBhd2FpdCBiYWNrZmlsbC5pZGxlKClcbiAgICB9LFxuXG4gICAgYXN5bmMgY2xvc2UoKTogUHJvbWlzZTx2b2lkPiB7XG4gICAgICBhd2FpdCBmZWVkLmNsb3NlKClcbiAgICB9LFxuICB9XG59XG4iLCAiLy8gTHVtYSBcdTAwQjcgXHU2RDg4XHU4RDM5XHU4RkI5XHU3NTRDXHVGRjFBXHU3RUQ5XHU0RTBCXHU2RTM4XHVGRjA4U2lnbmFsIC8gXHU0RjFBXHU4QkREIC8gXHU0RUZCXHU1MkExXHVGRjA5XHU4QkZCXHU2NTcwXHU2MzZFXHU3Njg0XHU0RTAwXHU1QzQyXHU4NTg0XHU1QzAxXHU4OEM1XG4vL1xuLy8gXHU4QkJFXHU4QkExXHU4OUMxXHUzMDBBUVEgXHU2RDg4XHU2MDZGXHU2M0E1XHU2NTM2XHU0RTBFXHU1QjU4XHU1MEE4XHU2NzNBXHU1MjM2XHUzMDBCXHUwMEE3NC40IC8gXHUwMEE3XHU1MTZEXHVGRjFBXG4vLyAgIC0gXHU2NEE0XHU5NTAwXHU4QkZCXHU1NDBFXHU2RDg4XHU4RDM5XHU5NEZFXHU1RkM1XHU5ODdCXHU2NTc0XHU0RjUzXHU4REYzXHU4RkM3XHVGRjFBcmVhZENvbnRleHQgXHU2QkNGXHU2QjIxXHU3M0IwXHU2N0U1XHU2NzQzXHU5NjUwXHU3MEVEXHU4ODY4XHVGRjBDXHU0RTBEXHU3RjEzXHU1QjU4XHU3RUQzXHU2NzlDXHVGRjFCXG4vLyAgIC0gXHU1NkRFXHU4ODY1XHU3OUVGXHU1MzhCXHU5MUNDXHU3Njg0IGRpcmVjdGVkIFx1NEZFMVx1NTNGN1x1NTNFQVx1NjcwOVx1MzAwQ1x1NjVCMFx1OUM5Q1x1MzAwRFx1NzY4NFx1NjI0RFx1NTE0MVx1OEJCOFx1NUYwMC9cdTdFRURcdTRGMUFcdThCRERcdUZGMENcdThEODVcdThGQzcgMTAgXHU1MjA2XHU5NDlGXHU3Njg0XHU1M0VBXHU4RkRCXHU0RTBBXHU0RTBCXHU2NTg3XHUzMDAyXG4vLyB2YWxpZFVudGlsIC8gXHU4QkVEXHU0RTQ5XHU4QkEyXHU0RTBEXHU4QkEyXHU5NjA1XHU0RTBEXHU1NzI4XHU4RkQ5XHU1QzQyXHVGRjBDXHU5MEEzXHU2NjJGIFNpZ25hbCBcdTc1MUZcdTYyMTBcdTc2ODRcdTRFOEJcdUZGMUJcdThGRDlcdTVDNDJcdTUzRUFcdTRGRERcdThCQzFcdTY1NzBcdTYzNkVcdTk3NjJcdTVFNzJcdTUxQzBcdTMwMDJcblxuaW1wb3J0IHR5cGUgeyBBY2Nlc3NTdG9yZSB9IGZyb20gJy4vYWNjZXNzLmpzJ1xuaW1wb3J0IHR5cGUgeyBGZWVkLCBSZWFkT3B0aW9ucyB9IGZyb20gJy4vZmVlZC5qcydcbmltcG9ydCB0eXBlIHsgRmVlZFJlY29yZCB9IGZyb20gJy4vdHlwZXMuanMnXG5cbi8qKiBcdTMwMENcdTY1QjBcdTlDOUNcdTMwMERcdTk2MDhcdTUwM0NcdUZGMUFcdTU2REVcdTg4NjVcdTY3NjVcdTc2ODQgZGlyZWN0ZWQgXHU4QkIwXHU1RjU1XHU0RTBFXHU3M0IwXHU1NzI4XHU3Njg0XHU4REREXHU3OUJCXHU4RDg1XHU4RkM3IDEwIFx1NTIwNlx1OTQ5Rlx1NUMzMVx1NTNFQVx1OEZEQlx1NEUwQVx1NEUwQlx1NjU4N1x1MzAwMVx1NEUwRFx1NjI1M1x1NjI3MFx1MzAwMiAqL1xuZXhwb3J0IGNvbnN0IEZSRVNIX0RJUkVDVEVEX01TID0gMTAgKiA2MCAqIDEwMDBcblxuLyoqXG4gKiBcdTYzMDlcdTRGMUFcdThCRERcdThCRkJcdTRFMEFcdTRFMEJcdTY1ODdcdUZGMUFcdTZDQTFcdTY3MDlcdThCRkJcdTY3NDNcdTk2NTBcdTc2RjRcdTYzQTVcdThGRDRcdTU2REVcdTdBN0FcdTY1NzBcdTdFQzRcdUZGMDhcdTY0QTRcdTk1MDBcdThCRkJcdTU0MEVcdTRFMEFcdTRFMEJcdTY1ODcvXHU4QkEyXHU5NjA1L1x1NEVGQlx1NTJBMVx1NTE2OFx1OTBFOFx1OERGM1x1OEZDN1x1RkYwOVx1MzAwMlxuICogQHBhcmFtIGZlZWQgZmVlZCBcdTVCOUVcdTRGOEJcdTMwMDJcbiAqIEBwYXJhbSBhY2Nlc3MgXHU2NzQzXHU5NjUwXHU3MEVEXHU4ODY4XHUzMDAyXG4gKiBAcGFyYW0gY2hhdElkIFx1NEYxQVx1OEJERCBpZFx1MzAwMlxuICogQHBhcmFtIG9wdHMgXHU5MDBGXHU0RjIwXHU3RUQ5IGZlZWQucmVhZCBcdTc2ODRcdTY1RjZcdTk1RjRcdTdBOTdcdTUzRTNcdTRFMEVcdTY3NjFcdTY1NzBcdTk2NTBcdTUyMzZcdTMwMDJcbiAqIEByZXR1cm5zIFx1NjMwOSBhdCBcdTUzNDdcdTVFOEZcdTc2ODRcdThCQjBcdTVGNTVcdUZGMUJcdTY1RTBcdTY3NDNcdTY1RjZcdTRFM0FcdTdBN0FcdTY1NzBcdTdFQzRcdTMwMDJcbiAqL1xuZXhwb3J0IGZ1bmN0aW9uIHJlYWRDb250ZXh0KGZlZWQ6IEZlZWQsIGFjY2VzczogQWNjZXNzU3RvcmUsIGNoYXRJZDogc3RyaW5nLCBvcHRzOiBSZWFkT3B0aW9ucyA9IHt9KTogRmVlZFJlY29yZFtdIHtcbiAgaWYgKCFhY2Nlc3MuY2FuUmVhZChjaGF0SWQpKSByZXR1cm4gW11cbiAgcmV0dXJuIGZlZWQucmVhZChjaGF0SWQsIG9wdHMpXG59XG5cbi8qKlxuICogXHU1MjI0XHU2NUFEXHU0RTAwXHU2NzYxIGRpcmVjdGVkIFx1OEJCMFx1NUY1NVx1NjYyRlx1NTQyNlx1OERCM1x1NTkxRlx1NjVCMFx1OUM5Q1x1MzAwMVx1NTNFRlx1NEVFNVx1NjM2RVx1NkI2NFx1NUYwMFx1NjIxNlx1N0VFRFx1NEYxQVx1OEJERFx1MzAwMlxuICogbGl2ZSBcdTY1MzZcdTUyMzBcdTc2ODRcdTYwNTJcdTRFM0EgdHJ1ZVx1RkYxQlx1NTZERVx1ODg2NVx1Njc2NVx1NzY4NFx1NjMwOVx1MzAwQ2F0IFx1OERERFx1NzNCMFx1NTcyOCBcdTIyNjQgMTAgXHU1MjA2XHU5NDlGXHUzMDBEXHU1MjI0XHU1QjlBXHVGRjA4XHU2NzJBXHU2NzY1XHU2NUY2XHU5NUY0XHU0RTVGXHU3Qjk3XHU2NUIwXHU5QzlDXHVGRjA5XHUzMDAyXG4gKiBAcGFyYW0gcmVjIGZlZWQgXHU4QkIwXHU1RjU1XHVGRjA4XHU4QzAzXHU3NTI4XHU2NUI5XHU1M0VBXHU1QkY5IGRpcmVjdGVkIFx1OEJCMFx1NUY1NVx1OEMwM1x1NzUyOFx1RkYwOVx1MzAwMlxuICogQHBhcmFtIG5vdyBcdTVGNTNcdTUyNERcdTY1RjZcdTUyM0JcdUZGMDhtc1x1RkYwOVx1RkYwQ1x1NzUzMVx1OEMwM1x1NzUyOFx1NjVCOVx1NkNFOFx1NTE2NVx1MzAwMlxuICogQHJldHVybnMgXHU2NUIwXHU5QzlDXHU4RkQ0XHU1NkRFIHRydWVcdTMwMDJcbiAqL1xuZXhwb3J0IGZ1bmN0aW9uIGlzRnJlc2hEaXJlY3RlZChyZWM6IEZlZWRSZWNvcmQsIG5vdzogbnVtYmVyKTogYm9vbGVhbiB7XG4gIGlmIChyZWMuc3JjID09PSAnbGl2ZScpIHJldHVybiB0cnVlXG4gIHJldHVybiBub3cgLSByZWMuYXQgPD0gRlJFU0hfRElSRUNURURfTVNcbn1cbiIsICIvLyBMdW1hIFx1MDBCNyBcdTVCQkZcdTRFM0JcdTUzNEFcdThGQjlcdUZGMDhEU0ggXHU2M0QyXHU0RUY2XHU1MTY1XHU1M0UzXHVGRjA5XG4vL1xuLy8gXHU1M0VBXHU1MDVBXHU4OEM1XHU5MTREXHVGRjFBXHU1RUZBXHU2NUU1XHU1RkQ3XHU1NjY4IFx1MjE5MiBcdTVFRkFcdTYzQTdcdTUyMzZcdTk3NjIgXHUyMTkyIFx1NjMwMlx1OTc2Mlx1Njc3Rlx1OERFRlx1NzUzMSBcdTIxOTIgXHU2M0E1XHU2M0QyXHU0RUY2XHU3NTFGXHU1NDdEXHU1NDY4XHU2NzFGXHUzMDAyXG4vLyBcdTUxNzdcdTRGNTNcdTUyMDZcdTVDNDJcdUZGMUFcbi8vICAgLSBob3N0L2NvbnRyb2wudHNcdUZGMUFcdTkxNERcdTdGNkVcdTMwMDFTbm93THVtYSBcdThGREJcdTdBMEJcdTRFMEVcdTYzQTVcdTUxNjVcdTMwMDFcdTcyQjZcdTYwMDFcdTVGRUJcdTcxNjdcdUZGMDhcdTRFMERcdThCQTQgSFRUUFx1RkYwOVxuLy8gICAtIGhvc3Qvcm91dGVzLnRzXHVGRjFBL2x1bWEvYXBpLyogXHU3Njg0IEhUVFAgXHU4QkVEXHU0RTQ5XHVGRjA4XHU0RTBEXHU1MDVBXHU0RTFBXHU1MkExXHU1MjI0XHU2NUFEXHVGRjA5XG4vLyAgIC0gb25lYm90L3Nub3dsdW1hL1x1RkYxQVNub3dMdW1hIFx1NjhDMFx1NkQ0Qlx1MzAwMVx1NjNBN1x1NTIzNlx1NTNGMFx1NUJBMlx1NjIzN1x1N0FFRlx1MzAwMVx1OEZEQlx1N0EwQlx1N0JBMVx1NzQwNlxuLy8gICAtIG9uZWJvdC9nYXRld2F5LnRzXHVGRjFBT25lQm90IFx1NEU4Qlx1NEVGNlx1NjNBNVx1NTE2NVx1RkYwOFx1NkI2M1x1NTQxMSBXUyArIFx1NjVBRFx1N0VCRlx1OTFDRFx1OEZERVx1RkYwOVxuLy8gICAtIHFxLW1zZy1zdG9yZS9cdUZGMUFcdTYxMUZcdTc3RTVcdTVDNDJcdUZGMDhcdTY3NDNcdTk2NTAgLyBmZWVkIC8gXHU1NkRFXHU4ODY1IC8gXHU0RThCXHU0RUY2XHU1MTY1XHU1M0UzXHVGRjA5XHVGRjBDXHU1M0VBXHU0RUNFIGluZGV4LnRzIFx1NUJGQ1x1NTE2NVxuLy8gXHU4RkQ4XHU2Q0ExXHU1MDVBXHU3Njg0XHVGRjFBXHU0RjFBXHU4QkREIC8gXHU4QkEyXHU5NjA1IC8gXHU0RUZCXHU1MkExIC8gXHU1QkExXHU2Mjc5XHU1NkRFXHU4REVGXHVGRjA4XHU4OUMxIG1hcmtkb3duL1x1NTIwNlx1NkI2NVx1NUI5RVx1NzNCMFx1NjVCOVx1Njg0OC5tZCBcdTdCMkMgMyBcdTZCNjVcdThENzdcdUZGMDlcdTMwMDJcbi8vXG4vLyBcdTZDRThcdTYxMEZcdUZGMUFcdThGRDlcdTRFMkFcdTY1ODdcdTRFRjZcdTY2MkYgVHlwZVNjcmlwdCBcdTZFOTBcdTc4MDFcdUZGMENEU0ggXHU1QjlFXHU5NjQ1XHU1MkEwXHU4RjdEXHU3Njg0XHU2NjJGIHNjcmlwdHMvYnVpbGQtaG9zdC5tanMgXHU2MjUzXHU1MUZBXHU2NzY1XHU3Njg0IGRpc3QvaG9zdC5qc1x1MzAwMlxuLy8gXHU2NTM5XHU1QjhDXHU1RkM1XHU5ODdCIGBucG0gcnVuIGJ1aWxkOmhvc3RgIFx1NUU3Nlx1OTFDRFx1NTQyRiBEU0hcdTMwMDJcblxuaW1wb3J0IHsgY3JlYXRlTG9nZ2VyIH0gZnJvbSAnLi9jb3JlL2xvZ2dlci5qcydcbmltcG9ydCB7IGNyZWF0ZUNvbnRyb2wgfSBmcm9tICcuL2hvc3QvY29udHJvbC5qcydcbmltcG9ydCB7IHJlZ2lzdGVyUm91dGVzIH0gZnJvbSAnLi9ob3N0L3JvdXRlcy5qcydcbmltcG9ydCB7IGNyZWF0ZUV2ZW50Q2xpZW50IH0gZnJvbSAnLi9vbmVib3QvZ2F0ZXdheS5qcydcbmltcG9ydCB7IGNyZWF0ZUZlZWRSdW50aW1lLCBmZXRjaEZyaWVuZEhpc3RvcnksIGZldGNoR3JvdXBIaXN0b3J5IH0gZnJvbSAnLi9xcS1tc2ctc3RvcmUvaW5kZXguanMnXG5pbXBvcnQgdHlwZSB7IEhvc3RDb250ZXh0IH0gZnJvbSAnLi90eXBlcy9ob3N0LWNvbnRleHQuanMnXG5cbi8qKiBcdTYzRDJcdTRFRjZcdTU0MERcdUZGMUFcdTRFMEUgY29yZGlzLnBhdGNoLnltbCBcdTkxQ0NcdTc2ODQgaWQgXHU0RTAwXHU4MUY0XHVGRjBDXHU2NUU1XHU1RkQ3XHU1NDhDXHU5NzYyXHU2NzdGXHU5MUNDXHU5MEZEXHU2MzA5XHU4RkQ5XHU0RTJBXHU1NDBEXHU1QjU3XHU2MjdFXHU1QjgzXHUzMDAyICovXG5leHBvcnQgY29uc3QgbmFtZSA9ICdsdW1hJ1xuXG4vKiogXHU5NzAwXHU4OTgxXHU3Njg0XHU1QkJGXHU0RTNCXHU2NzBEXHU1MkExXHVGRjFBXHU5NzYyXHU2NzdGXHU2M0E1XHU1M0UzXHU4OTgxXHU3NTI4IHdlYlNlcnZlclx1RkYxQlx1NkNBMVx1NjcwOVx1NUI4M1x1NUMzMVx1NTNFQVx1OEREMVx1NTQwRVx1NTNGMFx1NzY4NCBTbm93THVtYSBcdTdCQTFcdTc0MDZcdTMwMDIgKi9cbmV4cG9ydCBjb25zdCBpbmplY3QgPSBbJ3dlYlNlcnZlciddXG5cbi8qKiBcdTk3NjJcdTY3N0ZcdTYzQTVcdTUzRTNcdTUyNERcdTdGMDBcdUZGMENcdTdGNTFcdTk4NzVcdTUzNEFcdThGQjlcdTUxOTlcdTZCN0JcdTU0MENcdTRFMDBcdTRFMkFcdTUwM0NcdTMwMDIgKi9cbmNvbnN0IFBSRUZJWCA9ICcvbHVtYS9hcGknXG5cbi8qKlxuICogXHU2M0QyXHU0RUY2XHU2MzAyXHU4RjdEXHU1MTY1XHU1M0UzXHVGRjBDXHU3NTMxIERTSCBcdTU3MjhcdTZGQzBcdTZEM0JcdThCRTVcdTYzRDJcdTRFRjZcdTY1RjZcdThDMDNcdTc1MjhcdTMwMDJcbiAqIEBwYXJhbSBjdHggRFNIIFx1NUJCRlx1NEUzQlx1NEUwQVx1NEUwQlx1NjU4N1x1RkYwOFx1NzUyOFx1NTIzMFx1NzY4NFx1NjcwRFx1NTJBMVx1ODlDMSBzcmMvdHlwZXMvaG9zdC1jb250ZXh0LnRzXHVGRjA5XHUzMDAyXG4gKi9cbmV4cG9ydCBmdW5jdGlvbiBhcHBseShjdHg6IEhvc3RDb250ZXh0KTogdm9pZCB7XG4gIGNvbnN0IGxvZ2dlciA9IGNyZWF0ZUxvZ2dlcih7IGRzaDogY3R4IH0pXG4gIGNvbnN0IGxvZyA9IGxvZ2dlci5jaGlsZCgnY29yZScpXG4gIGNvbnN0IGNvbnRyb2wgPSBjcmVhdGVDb250cm9sKGxvZ2dlcilcbiAgLy8gXHU2NzQzXHU5NjUwIC8gXHU1QjU4XHU1MEE4IC8gXHU1NkRFXHU4ODY1XHU3Njg0XHU4RkQwXHU4ODRDXHU2NUY2XHVGRjFCXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU1M0Q2XHU1RjUzXHU1MjREXHU5MTREXHU3RjZFXHU1RkVCXHU3MTY3XHVGRjA4XHU2NTM5XHU1M0Y3XHU1NDBFXHU5NzYwXHU5MUNEXHU1NDJGXHU4RERGXHU5NjhGXHVGRjA5XHVGRjBDXG4gIC8vIFx1NEUzQlx1NEVCQVx1NTNGN1x1NkJDRlx1NkIyMVx1NzNCMFx1NTNENlx1RkYwOFx1Njc0M1x1OTY1MFx1NzdFRFx1OERFRlx1NEUwRVx1NjI5NVx1OTAxMlx1NTIyNFx1NUI5QVx1N0FDQlx1NTM3M1x1OERERlx1OTY4Rlx1RkYwOVx1MzAwMlxuICBjb25zdCBzZXR0aW5ncyA9IGNvbnRyb2wuY29uZmlnKCkuY29uZmlnXG4gIGNvbnN0IHJ1bnRpbWUgPSBjcmVhdGVGZWVkUnVudGltZSh7XG4gICAgLy8gXHU0RTNCXHU0RUJBXHU1M0Y3XHU2QkNGXHU2QjIxXHU3M0IwXHU1M0Q2XHVGRjFBXHU5NzYyXHU2NzdGXHU2NTM5XHU1M0Y3XHU1NDBFXHU2NzQzXHU5NjUwXHU3N0VEXHU4REVGXHU0RTBFXHU1NkRFXHU4ODY1XHU3QUNCXHU1MzczXHU4RERGXHU5NjhGXHVGRjA4XHU0RTBFIFBvbGljeSBcdTcwRURcdTc1MUZcdTY1NDhcdTUzRTNcdTVGODRcdTRFMDBcdTgxRjRcdUZGMDlcbiAgICBvd25lclVpbjogKCkgPT4gY29udHJvbC5jb25maWcoKS5jb25maWcudXNlclFRLFxuICAgIHNlbGZVaW46IHNldHRpbmdzLmJvdFFRLFxuICAgIGxvZzogbG9nZ2VyLmNoaWxkKCdzdG9yZScpLFxuICAgIC8vIFx1NTZERVx1ODg2NVx1OTc2MFx1NUI4M1x1NjJDOVx1N0Y1MVx1NTE3M1x1NTM4Nlx1NTNGMlx1RkYxQlx1NTczMFx1NTc0MFx1NkJDRlx1NkIyMVx1NzNCMFx1OEJGQlx1RkYwQ1x1OTc2Mlx1Njc3Rlx1NjUzOVx1NEU4Nlx1OTE0RFx1N0Y2RVx1NEUwQlx1NEUwMFx1OEY2RVx1ODFFQVx1NTJBOFx1NzUxRlx1NjU0OFxuICAgIGZldGNoOiBhc3luYyAoY2hhdElkLCBwYWdlKSA9PiB7XG4gICAgICBjb25zdCBlbmRwb2ludCA9IGNvbnRyb2wuZW5kcG9pbnQoKVxuICAgICAgaWYgKGNoYXRJZC5zdGFydHNXaXRoKCdncm91cDonKSkge1xuICAgICAgICByZXR1cm4gZmV0Y2hHcm91cEhpc3RvcnkoZW5kcG9pbnQsIGNoYXRJZC5zbGljZSgnZ3JvdXA6Jy5sZW5ndGgpLCB7IHNlcTogcGFnZS5zZXEsIGNvdW50OiBwYWdlLmNvdW50IH0pXG4gICAgICB9XG4gICAgICBpZiAoY2hhdElkLnN0YXJ0c1dpdGgoJ3ByaXZhdGU6JykpIHtcbiAgICAgICAgcmV0dXJuIGZldGNoRnJpZW5kSGlzdG9yeShlbmRwb2ludCwgY2hhdElkLnNsaWNlKCdwcml2YXRlOicubGVuZ3RoKSwge1xuICAgICAgICAgIHNlcTogcGFnZS5zZXEsXG4gICAgICAgICAgY291bnQ6IHBhZ2UuY291bnQsXG4gICAgICAgIH0pXG4gICAgICB9XG4gICAgICB0aHJvdyBuZXcgRXJyb3IoYFx1NEYxQVx1OEJERCBpZCBcdTRFMERcdTU0MDhcdTZDRDVcdUZGMUEke2NoYXRJZH1gKVxuICAgIH0sXG4gIH0pXG5cbiAgY29uc3Qgd2ViU2VydmVyID0gY3R4LndlYlNlcnZlclxuICBpZiAoIXdlYlNlcnZlcikge1xuICAgIGxvZy53YXJuKCdcdTVCQkZcdTRFM0JcdTZDQTFcdTY3MDkgd2ViU2VydmVyIFx1NjcwRFx1NTJBMVx1RkYwQ1x1OTc2Mlx1Njc3Rlx1NjNBNVx1NTNFM1x1NEUwRFx1NkNFOFx1NTE4Q1x1RkYwOFx1NTQwRVx1NTNGMFx1NzY4NCBTbm93THVtYSBcdTdCQTFcdTc0MDZcdTcxNjdcdTVFMzhcdUZGMDknKVxuICB9IGVsc2Uge1xuICAgIHJlZ2lzdGVyUm91dGVzKHtcbiAgICAgIHdlYlNlcnZlcixcbiAgICAgIGVmZmVjdDogKGluc3RhbGwsIGxhYmVsKSA9PiBjdHguZWZmZWN0KGluc3RhbGwsIGxhYmVsKSxcbiAgICAgIHByZWZpeDogUFJFRklYLFxuICAgICAgY29udHJvbCxcbiAgICAgIHJ1bnRpbWUsXG4gICAgfSlcbiAgfVxuXG4gIC8vIE9uZUJvdCBcdTRFOEJcdTRFRjZcdTYzQTVcdTUxNjVcdUZGMDhcdTUyMDZcdTZCNjVcdTVCOUVcdTczQjBcdTY1QjlcdTY4NDhcdTdCMkMgMCBcdTZCNjVcdUZGMDlcdUZGMUFcdThGREUgU25vd0x1bWEgXHU3Njg0XHU2QjYzXHU1NDExIFdTIFx1NjUzNlx1NTE2OFx1OTFDRlx1NEU4Qlx1NEVGNlx1MzAwMlxuICAvLyBcdTU3MzBcdTU3NDBcdTZCQ0ZcdTZCMjFcdTVDMURcdThCRDVcdTkwRkRcdTczQjBcdThCRkJcdUZGMENcdTk3NjJcdTY3N0ZcdTY1MzlcdTRFODYgU25vd0x1bWEgXHU3NkVFXHU1RjU1IC8gXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU0RTBCXHU0RTAwXHU4RjZFXHU4MUVBXHU1MkE4XHU3NTFGXHU2NTQ4XHUzMDAyXG4gIGNvbnN0IGxpdmUgPSBjcmVhdGVFdmVudENsaWVudCh7XG4gICAgZW5kcG9pbnQ6ICgpID0+IGNvbnRyb2wuZW5kcG9pbnQoKSxcbiAgICBleHBlY3RVaW46IHNldHRpbmdzLmJvdFFRLFxuICAgIG9uRXZlbnQ6IChldikgPT4ge1xuICAgICAgLy8gbG9nLmRlYnVnKGByYXcgZXZlbnQ6ICR7ZXYucG9zdF90eXBlfSAke0pTT04uc3RyaW5naWZ5KGV2KS5zbGljZSgwLCAzMDApfWApXG4gICAgICBydW50aW1lLmluZ3Jlc3Mub25FdmVudChldilcbiAgICB9LFxuICAgIC8vIFx1OEZERVx1NjNBNVx1NUMzMVx1N0VFQSArIFx1NzY3Qlx1NUY1NVx1NTNGN1x1NjgzOFx1NUJGOVx1OTAxQVx1OEZDN1x1RkYwOHNlbGZfaWQgXHU0RTBEXHU3QjI2XHU3Njg0XHU0RjFBXHU4OEFCXHU0RTIyXHU1RjAzXHU1RTc2XHU2NUFEXHU1RjAwXHVGRjA5XHUyMTkyIFx1NjM5Mlx1NEUwMFx1NkIyMSByZXN0YXJ0IFx1NTZERVx1ODg2NVx1RkYxQlxuICAgIC8vIFx1NEUwQVx1OTc2MiBTbm93THVtYSBcdTU0MkZcdTUyQThcdTU0MEVcdTkwQTNcdTY3NjFcdTRFQ0RcdTcxMzZcdTRGRERcdTc1NTlcdUZGMUFcdTZDQTFcdTkxNEQgV1MgXHU1NzMwXHU1NzQwXHU2NUY2XHU5NzYwXHU1QjgzXHU1MTVDXHU1RTk1XG4gICAgb25SZWFkeTogKCkgPT4gcnVudGltZS5zdGFydCgpLFxuICAgIG9uUmVjb25uZWN0OiAoeyBmcm9tLCB0byB9KSA9PiBydW50aW1lLm5vdGVEaXNjb25uZWN0KGZyb20sIHRvKSxcbiAgICBsb2c6IGxvZ2dlci5jaGlsZCgnZ2F0ZXdheScpLFxuICB9KVxuXG4gIGN0eC5lZmZlY3QoXG4gICAgKCkgPT4gKCkgPT4ge1xuICAgICAgLy8gXHU1Mzc4XHU4RjdEXHU1MzczIGZsdXNoXHVGRjBDXHU0RTBEXHU2MzAyIHByb2Nlc3Mub24oJ2V4aXQnKVxuICAgICAgdm9pZCBydW50aW1lLmNsb3NlKClcbiAgICB9LFxuICAgICdsdW1hOiBcdTYxMUZcdTc3RTVcdTVDNDJcdTVCNThcdTUwQTgnLFxuICApXG5cbiAgY3R4LmVmZmVjdCgoKSA9PiB7XG4gICAgLy8gXHU1MkZFXHU0RTg2XHUzMDBDXHU4MUVBXHU1MkE4XHU1NDJGXHU1MkE4XHUzMDBEXHU1QzMxXHU2MjhBIFNub3dMdW1hIFx1NjJDOVx1OEQ3N1x1Njc2NVx1RkYxQlx1OEQ3N1x1Njc2NVx1NEU0Qlx1NTQwRVx1NTE4RFx1ODg2NVx1NEUwMFx1NkIyMVx1NTM4Nlx1NTNGMlx1RkYxQVxuICAgIC8vIERTSCBcdTUxNzNcdTk1RURcdTY3MUZcdTk1RjRcdTc2ODRcdTZEODhcdTYwNkZcdThGRDhcdTU3MjhcdTdGNTFcdTUxNzNcdTkxQ0NcdUZGMENcdTU5MkFcdTY1RTlcdTYyQzlcdTRGMUFcdThGREVcdTRFMERcdTRFMEFcdTMwMDJcbiAgICAvLyBcdTUzRUFcdTUxNUNcdTVFOTVcdTMwMENcdTZDQTFcdTkxNEQgV1MgXHU1NzMwXHU1NzQwXHUzMDBEXHU3Njg0XHU1NzNBXHU2NjZGXHVGRjA4XHU5MEEzXHU2NUY2IG9uUmVhZHkgXHU2QzM4XHU4RkRDXHU0RTBEXHU0RjFBXHU2NzY1XHVGRjA5XHVGRjFCXHU5MTREXHU0RTg2IFdTIFx1NUMzMVx1N0I0OVxuICAgIC8vIFx1MzAwQ1x1OEZERVx1NjNBNVx1NUMzMVx1N0VFQVx1NEUxNFx1NzY3Qlx1NUY1NVx1NTNGN1x1NjgzOFx1NUJGOVx1OTAxQVx1OEZDN1x1MzAwRFx1NzY4NCBvblJlYWR5XHUyMDE0XHUyMDE0XHU4RkRFXHU3Njg0XHU0RTBEXHU2NjJGXHU1MkE5XHU2MjRCXHU4MUVBXHU1REYxXHU3Njg0XHU1M0Y3XHU2NUY2XHU3RUREXHU0RTBEXHU2MkM5XHU1Mzg2XHU1M0YyXHVGRjA4XHU4ODRDXHU0RTNBXHU4ODY4IFMtMDFcdUZGMDlcbiAgICB2b2lkIGNvbnRyb2wuc3RhcnQoKS50aGVuKCgpID0+IHtcbiAgICAgIGlmIChjb250cm9sLmVuZHBvaW50KCkud3NVcmwgPT09ICcnKSBydW50aW1lLnN0YXJ0KClcbiAgICB9KVxuICAgIHJldHVybiAoKSA9PiB7XG4gICAgICBjb250cm9sLnN0b3AoKVxuICAgIH1cbiAgfSwgJ2x1bWE6IFNub3dMdW1hIFx1N0JBMVx1NzQwNicpXG5cbiAgY3R4LmVmZmVjdCgoKSA9PiB7XG4gICAgLy8gXHU0RThCXHU0RUY2XHU1QkEyXHU2MjM3XHU3QUVGXHVGRjFBXHU4RkRFXHU2M0E1XHU1RkFBXHU3M0FGXHU4MUVBXHU1RTI2XHU5MUNEXHU4QkQ1XHU0RTBFXHU5MDAwXHU5MDdGXHVGRjBDU25vd0x1bWEgXHU2Q0ExXHU4RDc3XHU2NzY1XHU1QzMxXHU1MTQ4XHU3QTdBXHU4RjZDXHU5MUNEXHU2M0EyXG4gICAgbGl2ZS5zdGFydCgpXG4gICAgcmV0dXJuICgpID0+IHtcbiAgICAgIHZvaWQgbGl2ZS5zdG9wKClcbiAgICB9XG4gIH0sICdsdW1hOiBPbmVCb3QgXHU0RThCXHU0RUY2XHU2M0E1XHU1MTY1Jylcbn1cbiJdLAogICJtYXBwaW5ncyI6ICI7QUFLQSxTQUFTLGdCQUFnQixhQUFhLFFBQVEsVUFBVSxrQkFBa0I7QUFDMUUsU0FBUyxRQUFBQSxhQUFZOzs7QUNEckIsU0FBUyxZQUFZLFdBQVcsY0FBYyxZQUFZLHFCQUFxQjtBQUMvRSxTQUFTLGVBQWU7QUFDeEIsU0FBUyxTQUFTLFlBQVk7QUFRdkIsU0FBUyxVQUFrQjtBQUNoQyxTQUFPLFFBQVEsSUFBSSxZQUFZLEtBQUssUUFBUSxHQUFHLE1BQU07QUFDdkQ7QUFPTyxTQUFTLFdBQVcsT0FBeUI7QUFDbEQsUUFBTSxPQUFPLFFBQVEsSUFBSSxpQkFBaUIsS0FBSyxRQUFRLEdBQUcsZ0JBQWdCLE1BQU07QUFDaEYsU0FBTyxLQUFLLE1BQU0sR0FBRyxLQUFLO0FBQzVCO0FBTU8sU0FBUyxhQUFxQjtBQUNuQyxTQUFPLFFBQVEsYUFBYTtBQUM5QjtBQU9PLFNBQVMsVUFBVSxNQUFzQjtBQUM5QyxZQUFVLE1BQU0sRUFBRSxXQUFXLEtBQUssQ0FBQztBQUNuQyxTQUFPO0FBQ1Q7QUFRTyxTQUFTLFNBQVksTUFBYyxVQUFnQjtBQUN4RCxNQUFJO0FBQ0YsUUFBSSxPQUFPLGFBQWEsTUFBTSxNQUFNO0FBQ3BDLFFBQUksS0FBSyxXQUFXLENBQUMsTUFBTSxNQUFRLFFBQU8sS0FBSyxNQUFNLENBQUM7QUFDdEQsV0FBTyxLQUFLLE1BQU0sSUFBSTtBQUFBLEVBQ3hCLFFBQVE7QUFDTixXQUFPO0FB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QUFNLFFBQVEsZUFBZSxNQUFNLEVBQUU7QUFBQSxJQUM5RCxLQUFLLE9BQU8sTUFBTSxTQUFTO0FBQUEsRUFDN0IsQ0FBQztBQUVELE1BQUk7QUFBQSxJQUNGLE1BQU0sTUFBTTtBQUVWLFdBQUssUUFBUSxNQUFNO0FBQUEsSUFDckI7QUFBQSxJQUNBO0FBQUEsRUFDRjtBQUVBLE1BQUksT0FBTyxNQUFNO0FBS2YsU0FBSyxRQUFRLE1BQU0sRUFBRSxLQUFLLE1BQU07QUFDOUIsVUFBSSxRQUFRLFNBQVMsRUFBRSxVQUFVLEdBQUksU0FBUSxNQUFNO0FBQUEsSUFDckQsQ0FBQztBQUNELFdBQU8sTUFBTTtBQUNYLGNBQVEsS0FBSztBQUFBLElBQ2Y7QUFBQSxFQUNGLEdBQUcsNkJBQW1CO0FBRXRCLE1BQUksT0FBTyxNQUFNO0FBRWYsU0FBSyxNQUFNO0FBQ1gsV0FBTyxNQUFNO0FBQ1gsV0FBSyxLQUFLLEtBQUs7QUFBQSxJQUNqQjtBQUFBLEVBQ0YsR0FBRyx1Q0FBbUI7QUFDeEI7IiwKICAibmFtZXMiOiBbImpvaW4iLCAibmFtZSIsICJqb2luIiwgInNwYXduIiwgInJtU3luYyIsICJleGlzdHNTeW5jIiwgInJlYWRGaWxlU3luYyIsICJqb2luIiwgInJlYWRGaWxlU3luYyIsICJqb2luIiwgImV4aXN0c1N5bmMiLCAiaG9zdE9mIiwgImV4aXN0c1N5bmMiLCAidW5saW5rU3luYyIsICJqb2luIiwgImpvaW4iLCAiZXhpc3RzU3luYyIsICJ1bmxpbmtTeW5jIiwgInNwYXduIiwgInJtU3luYyIsICJuYW1lIiwgImV4aXN0c1N5bmMiLCAiam9pbiIsICJqb2luIiwgImV4aXN0c1N5bmMiLCAiYXBwZW5kRmlsZVN5bmMiLCAibWtkaXJTeW5jIiwgInJlYWRGaWxlU3luYyIsICJqb2luIiwgImpvaW4iLCAibWtkaXJTeW5jIiwgImFwcGVuZEZpbGVTeW5jIiwgInJlYWRGaWxlU3luYyIsICJzbGVlcCIsICJleGlzdHNTeW5jIiwgImpvaW4iLCAibnVtYmVyT3JOdWxsIiwgImpvaW4iLCAiZXhpc3RzU3luYyIsICJta2RpclN5bmMiLCAicmVhZEZpbGVTeW5jIiwgInJlYWRkaXJTeW5jIiwgInJlbmFtZVN5bmMiLCAic3RhdFN5bmMiLCAidW5saW5rU3luYyIsICJ3cml0ZUZpbGVTeW5jIiwgImpvaW4iLCAibmFtZSJdCn0K
