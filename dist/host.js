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
    const pad3 = (n) => String(n).padStart(2, "0");
    const day = `${now.getFullYear()}-${pad3(now.getMonth() + 1)}-${pad3(now.getDate())}`;
    const time = `${pad3(now.getHours())}:${pad3(now.getMinutes())}:${pad3(now.getSeconds())}`;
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
      const liveWatches = [];
      for (const subscription of watches) {
        if (!store.jobEnded(subscription.jobId)) {
          liveWatches.push(subscription);
          continue;
        }
        store.updateSubscription(subscription.id, { status: "ended" });
        log("skip", `\u8BA2\u9605 ${subscription.id} \u7684\u5173\u8054\u4EFB\u52A1 ${subscription.jobId} \u5DF2\u7ED3\u675F\uFF0C\u5173\u95ED\u8BA2\u9605`);
      }
      if (isMasterPrivate(provider, rec)) {
        const judgeIds2 = liveWatches.filter((item) => item.trigger.type !== "keyword").map((item) => item.id);
        log("wake", judgeIds2.length > 0 ? `\u4E3B\u4EBA\u79C1\u804A\uFF0C\u5524\u9192 agent\uFF08\u5F85\u5224\u5B9A\u8BA2\u9605 ${judgeIds2.join("\u3001")}\uFF09` : "\u4E3B\u4EBA\u79C1\u804A\uFF0C\u5524\u9192 agent");
        dispatch({ kind: "master", rec, subscriptionIds: judgeIds2 });
        return;
      }
      for (const subscription of liveWatches) {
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
      const judgeIds = liveWatches.filter((item) => item.trigger.type !== "keyword").map((item) => item.id);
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

// src/qq-agent-loop/cron.ts
var DEFAULT_TIMEZONE = "Asia/Shanghai";
var MINUTE = 6e4;
var MAX_LOOKAHEAD_DAYS = 366 * 5;
function parseCron(expression) {
  const fields = expression.trim().split(/\s+/);
  if (fields.length !== 5) return null;
  const [minuteText, hourText, dayText, monthText, weekdayText] = fields;
  if (!minuteText || !hourText || !dayText || !monthText || !weekdayText) return null;
  const minutes = parseField(minuteText, 0, 59);
  const hours = parseField(hourText, 0, 23);
  const days = parseField(dayText, 1, 31);
  const months = parseField(monthText, 1, 12);
  const rawWeekdays = parseField(weekdayText, 0, 7);
  if (!minutes || !hours || !days || !months || !rawWeekdays) return null;
  const weekdays = /* @__PURE__ */ new Set();
  for (const value of rawWeekdays) weekdays.add(value === 7 ? 0 : value);
  return {
    minutes,
    hours,
    days,
    months,
    weekdays,
    dayRestricted: dayText !== "*",
    weekdayRestricted: weekdayText !== "*"
  };
}
function parseField(text, min, max) {
  const values = /* @__PURE__ */ new Set();
  for (const part of text.split(",")) {
    if (part === "") return null;
    const segments = part.split("/");
    if (segments.length > 2) return null;
    const rangeText = segments[0] ?? "";
    const stepText = segments[1];
    if (stepText !== void 0 && !/^\d+$/.test(stepText)) return null;
    const step = stepText === void 0 ? 1 : Number(stepText);
    if (step <= 0) return null;
    let start;
    let end;
    if (rangeText === "*") {
      start = min;
      end = max;
    } else if (rangeText.includes("-")) {
      const bounds = rangeText.split("-");
      if (bounds.length !== 2) return null;
      const left = bounds[0] ?? "";
      const right = bounds[1] ?? "";
      if (!isDigits(left) || !isDigits(right)) return null;
      start = Number(left);
      end = Number(right);
    } else if (isDigits(rangeText)) {
      start = Number(rangeText);
      end = stepText === void 0 ? start : max;
    } else {
      return null;
    }
    if (start < min || end > max || end < start) return null;
    for (let value = start; value <= end; value += step) values.add(value);
  }
  return values.size > 0 ? values : null;
}
function isDigits(text) {
  return text !== "" && /^\d+$/.test(text);
}
function nextCronRun(expression, from, timezone = DEFAULT_TIMEZONE) {
  const spec = parseCron(expression);
  if (!spec) return null;
  const offset = zoneOffsetMs(timezone, from);
  let cursor = Math.floor((from + offset) / MINUTE) * MINUTE + MINUTE;
  const deadline = cursor + MAX_LOOKAHEAD_DAYS * 24 * 60 * MINUTE;
  while (cursor <= deadline) {
    const date = new Date(cursor);
    const month = date.getUTCMonth() + 1;
    if (!spec.months.has(month)) {
      cursor = Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1, 0, 0);
      continue;
    }
    const day = date.getUTCDate();
    const dayMatch = spec.days.has(day);
    const weekdayMatch = spec.weekdays.has(date.getUTCDay());
    const dayOk = spec.dayRestricted && spec.weekdayRestricted ? dayMatch || weekdayMatch : dayMatch && weekdayMatch;
    if (!dayOk) {
      cursor = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), day + 1, 0, 0);
      continue;
    }
    if (!spec.hours.has(date.getUTCHours())) {
      cursor = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), day, date.getUTCHours() + 1, 0);
      continue;
    }
    if (!spec.minutes.has(date.getUTCMinutes())) {
      cursor += MINUTE;
      continue;
    }
    const candidate = cursor - zoneOffsetMs(timezone, cursor - offset);
    if (candidate > from) return candidate;
    cursor += MINUTE;
  }
  return null;
}
var offsetFormatters = /* @__PURE__ */ new Map();
function isValidTimeZone(timezone) {
  try {
    formatterFor(timezone);
    return true;
  } catch {
    return false;
  }
}
function zoneOffsetMs(timezone, at) {
  const parts = formatterFor(timezone).formatToParts(at);
  let year = 1970;
  let month = 1;
  let day = 1;
  let hour = 0;
  let minute = 0;
  let second = 0;
  for (const part of parts) {
    const value = Number(part.value);
    if (part.type === "year") year = value;
    else if (part.type === "month") month = value;
    else if (part.type === "day") day = value;
    else if (part.type === "hour") hour = value;
    else if (part.type === "minute") minute = value;
    else if (part.type === "second") second = value;
  }
  const wall = Date.UTC(year, month - 1, day, hour, minute, second);
  return wall - Math.floor(at / 1e3) * 1e3;
}
function formatterFor(timezone) {
  let formatter = offsetFormatters.get(timezone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone: timezone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit"
    });
    offsetFormatters.set(timezone, formatter);
  }
  return formatter;
}
function formatZoned(ts, timezone = DEFAULT_TIMEZONE) {
  const date = new Date(ts + zoneOffsetMs(timezone, ts));
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())} ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}`;
}
function pad(value) {
  return String(value).padStart(2, "0");
}

// src/qq-agent-loop/scheduler.ts
var MAX_WAIT_MS = 6e4;
function createSchedulerRunner(options) {
  const { store, now, dispatch, log } = options;
  let timer = null;
  let running = false;
  function arm() {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    if (!running) return;
    const at = now();
    let next = null;
    for (const scheduler of store.schedulers()) {
      if (scheduler.status !== "active" || scheduler.nextRunAt === null) continue;
      if (next === null || scheduler.nextRunAt < next) next = scheduler.nextRunAt;
    }
    if (next === null) return;
    const delay = Math.min(Math.max(next - at, 0), MAX_WAIT_MS);
    timer = setTimeout(() => {
      timer = null;
      tick();
    }, delay);
    timer.unref?.();
  }
  function tick() {
    const at = now();
    const due = store.schedulers().filter(
      (scheduler) => scheduler.status === "active" && scheduler.nextRunAt !== null && scheduler.nextRunAt <= at
    );
    for (const scheduler of due) {
      if (store.jobEnded(scheduler.jobId)) {
        store.updateScheduler(scheduler.id, { status: "ended", nextRunAt: null });
        log("skip", `\u5B9A\u65F6 ${scheduler.id} \u7684\u5173\u8054\u4EFB\u52A1 ${scheduler.jobId} \u5DF2\u7ED3\u675F\uFF0C\u8DF3\u8FC7\u5E76\u5173\u95ED`);
        continue;
      }
      const jobId = scheduler.jobId;
      const isOnce = scheduler.trigger.type === "once";
      const nextRunAt = scheduler.trigger.type === "cron" ? nextCronRun(scheduler.trigger.expression, at, scheduler.trigger.timezone) : null;
      store.updateScheduler(scheduler.id, {
        lastRunAt: at,
        runCount: scheduler.runCount + 1,
        nextRunAt,
        // 一次性定时触发后自动结束
        ...isOnce ? { status: "ended" } : {}
      });
      if (jobId) {
        store.addToolResult(jobId, {
          name: "scheduler",
          params: { id: scheduler.id },
          returns: { ok: true, triggerAction: scheduler.triggerAction, nextRunAt },
          at
        });
      }
      log("wake", `\u5B9A\u65F6 ${scheduler.id} \u5230\u70B9\uFF1A${scheduler.title}\uFF08\u52A8\u4F5C\uFF1A${scheduler.triggerAction}\uFF09`);
      dispatch({ kind: "scheduler", schedulerId: scheduler.id, jobId, triggerAction: scheduler.triggerAction });
    }
    arm();
  }
  return {
    start() {
      running = true;
      arm();
    },
    stop() {
      running = false;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    },
    tick,
    refresh() {
      arm();
    }
  };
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
    description: "\u521B\u5EFA / \u67E5\u8BE2 / \u53D6\u6D88\u8BA2\u9605\u3002\u4E0D\u4F20 id \u8868\u793A\u65B0\u5EFA\uFF1B\u4F20 id \u8868\u793A\u67E5\u8BE2\uFF0C\u4F20 id + status=ended \u8868\u793A\u53D6\u6D88\u3002\u8BA2\u9605\u7528\u4E8E\u76EF\u4F4F\u67D0\u4E2A\u4F1A\u8BDD\u7684\u540E\u7EED\u6D88\u606F\uFF1Akeyword \u7531\u7A0B\u5E8F\u673A\u68B0\u5339\u914D\uFF08keywords \u4E3A\u7A7A\u8868\u793A\u4EFB\u610F\u6D88\u606F\uFF09\uFF1Bsemantic / reply \u7531\u4F60\u5728\u6536\u5230\u6D88\u606F\u65F6\u5224\u65AD\u662F\u5426\u547D\u4E2D\u3002",
    parameters: {
      type: "object",
      properties: {
        id: { type: "string", description: "\u8981\u67E5\u8BE2 / \u53D6\u6D88\u7684\u8BA2\u9605 id\uFF1B\u65B0\u5EFA\u65F6\u4E0D\u8981\u4F20" },
        status: { type: "string", enum: ["ended"], description: "\u4F20 ended \u8868\u793A\u53D6\u6D88\u8BE5\u8BA2\u9605" },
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
  },
  {
    name: "scheduler",
    description: "\u521B\u5EFA / \u67E5\u8BE2 / \u53D6\u6D88\u5B9A\u65F6\u5524\u9192\u3002\u4E0D\u4F20 id \u8868\u793A\u65B0\u5EFA\uFF1B\u4F20 id \u8868\u793A\u67E5\u8BE2\uFF0C\u4F20 id + status=ended \u8868\u793A\u53D6\u6D88\u3002once \u7528\u7EDD\u5BF9\u6BEB\u79D2\u65F6\u95F4\u6233\uFF1Bcron \u7528 5 \u6BB5\u8868\u8FBE\u5F0F\uFF08\u5206 \u65F6 \u65E5 \u6708 \u5468\uFF09\uFF0C\u6309 Asia/Shanghai\u3002\u8FD4\u56DE\u503C\u91CC\u7684 nextRunAt / nextRunAtLocal \u7528\u4E8E\u6838\u5BF9\u65F6\u95F4\u662F\u5426\u6362\u7B97\u6B63\u786E\u3002",
    parameters: {
      type: "object",
      properties: {
        id: { type: "string", description: "\u8981\u67E5\u8BE2 / \u53D6\u6D88\u7684\u5B9A\u65F6 id\uFF1B\u65B0\u5EFA\u65F6\u4E0D\u8981\u4F20" },
        status: { type: "string", enum: ["ended"], description: "\u4F20 ended \u8868\u793A\u53D6\u6D88\u8BE5\u5B9A\u65F6" },
        title: { type: "string", description: "\u4E00\u53E5\u8BDD\u6807\u9898\uFF0C\u8BF4\u660E\u8FD9\u4E2A\u5B9A\u65F6\u5728\u7B49\u4EC0\u4E48" },
        jobId: { type: "string", description: "\u5173\u8054\u4EFB\u52A1 id\uFF1B\u7F3A\u7701\u7528\u5F53\u524D\u4EFB\u52A1" },
        trigger: {
          type: "object",
          description: "\u89E6\u53D1\u6761\u4EF6",
          properties: {
            type: { type: "string", enum: ["once", "cron"] },
            at: { type: "number", description: "type=once\uFF1A\u89E6\u53D1\u65F6\u95F4\uFF08\u6BEB\u79D2\u65F6\u95F4\u6233\uFF0C\u5FC5\u987B\u5728\u672A\u6765\uFF09" },
            expression: { type: "string", description: 'type=cron\uFF1A5 \u6BB5\u8868\u8FBE\u5F0F\uFF0C\u4F8B\u5982 "0 9 * * 1-5"' },
            timezone: { type: "string", description: "type=cron\uFF1AIANA \u65F6\u533A\uFF0C\u7F3A\u7701 Asia/Shanghai" }
          },
          required: ["type"],
          additionalProperties: false
        },
        triggerAction: { type: "string", description: "\u5230\u70B9\u540E\u4EA4\u7ED9 agent \u7684\u4E0B\u4E00\u6B65\u6307\u4EE4\uFF0C\u4F8B\u5982\u300C\u63D0\u9192 master\u300D" }
      },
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
    case "job":
      return upsertJob(args, runtime);
    case "sendMessage":
      return sendMessage(args, runtime);
    case "ask":
      return ask(args, runtime);
    case "subscription":
      return upsertSubscription(args, runtime);
    case "triggerSubscription":
      return triggerSubscription(args, runtime);
    case "scheduler":
      return upsertScheduler(args, runtime);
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
    const closedCount = updated.closed.subscriptions.length + updated.closed.schedulers.length;
    return {
      returns: {
        ok: true,
        id,
        ...closedCount > 0 ? { closed: updated.closed } : {}
      },
      jobId: id
    };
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
  if (runtime.store.jobEnded(jobId)) return fail(`\u4EFB\u52A1 ${jobId} \u5DF2\u7ED3\u675F\uFF0C\u5148\u628A\u5B83\u6539\u56DE running \u518D\u63D0\u95EE`);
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
function upsertSubscription(args, runtime) {
  const id = asText(args.id);
  if (id) {
    const subscription2 = runtime.store.subscription(id);
    if (!subscription2) return fail(`\u8BA2\u9605\u4E0D\u5B58\u5728\uFF1A${id}`);
    if (args.status !== void 0) {
      if (args.status !== "ended") return fail("status \u76EE\u524D\u53EA\u652F\u6301 ended");
      runtime.store.updateSubscription(id, { status: "ended" });
      return { returns: { ok: true, id, status: "ended" }, jobId: subscription2.jobId ?? runtime.jobId };
    }
    return { returns: { ok: true, subscription: subscription2 }, jobId: subscription2.jobId ?? runtime.jobId };
  }
  const title = asText(args.title);
  const scope = asScopes(args.scope);
  const trigger = asTrigger(args.trigger);
  const triggerAction = asText(args.triggerAction);
  if (!title) return fail("title \u4E0D\u80FD\u4E3A\u7A7A");
  if (!scope.length) return fail("scope \u81F3\u5C11\u9700\u8981\u4E00\u4E2A\u4F1A\u8BDD");
  if (!trigger) return fail("trigger.type \u53EA\u80FD\u662F keyword / semantic / reply\uFF0C\u4E14\u53C2\u6570\u5B8C\u6574");
  if (!triggerAction) return fail("triggerAction \u4E0D\u80FD\u4E3A\u7A7A");
  const jobId = asText(args.jobId) || runtime.jobId;
  if (jobId && runtime.store.jobEnded(jobId)) {
    return fail(`\u4EFB\u52A1 ${jobId} \u5DF2\u7ED3\u675F\uFF0C\u5148\u628A\u5B83\u6539\u56DE running \u518D\u521B\u5EFA\u8BA2\u9605`);
  }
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
function upsertScheduler(args, runtime) {
  const id = asText(args.id);
  if (id) {
    const existing = runtime.store.scheduler(id);
    if (!existing) return fail(`\u5B9A\u65F6\u4E0D\u5B58\u5728\uFF1A${id}`);
    if (args.status === "ended") {
      runtime.store.updateScheduler(id, { status: "ended", nextRunAt: null });
      return { returns: { ok: true, id, status: "ended" }, jobId: existing.jobId ?? runtime.jobId };
    }
    return { returns: { ok: true, scheduler: schedulerView(existing) }, jobId: existing.jobId ?? runtime.jobId };
  }
  const title = asText(args.title);
  const triggerAction = asText(args.triggerAction);
  if (!title) return fail("title \u4E0D\u80FD\u4E3A\u7A7A");
  if (!triggerAction) return fail("triggerAction \u4E0D\u80FD\u4E3A\u7A7A");
  const trigger = asSchedulerTrigger(args.trigger, runtime.now());
  if (!trigger) {
    return fail("trigger \u9700\u8981 type=once\uFF08at \u4E3A\u672A\u6765\u6BEB\u79D2\u65F6\u95F4\u6233\uFF09\u6216 type=cron\uFF08\u5408\u6CD5 5 \u6BB5\u8868\u8FBE\u5F0F + \u6709\u6548\u65F6\u533A\uFF09");
  }
  const nextRunAt = trigger.type === "once" ? trigger.at : nextCronRun(trigger.expression, runtime.now(), trigger.timezone);
  if (nextRunAt === null) return fail("cron \u8868\u8FBE\u5F0F\u5728 5 \u5E74\u5185\u6CA1\u6709\u4E0B\u4E00\u6B21\u89E6\u53D1\u65F6\u95F4");
  const jobId = asText(args.jobId) || runtime.jobId;
  if (jobId && runtime.store.jobEnded(jobId)) {
    return fail(`\u4EFB\u52A1 ${jobId} \u5DF2\u7ED3\u675F\uFF0C\u5148\u628A\u5B83\u6539\u56DE running \u518D\u521B\u5EFA\u5B9A\u65F6`);
  }
  const scheduler = runtime.store.createScheduler({ title, jobId, trigger, triggerAction, nextRunAt });
  return {
    returns: {
      ok: true,
      id: scheduler.id,
      nextRunAt,
      nextRunAtLocal: formatZoned(nextRunAt, trigger.type === "cron" ? trigger.timezone : DEFAULT_TIMEZONE)
    },
    jobId
  };
}
function schedulerView(scheduler) {
  const timezone = scheduler.trigger.type === "cron" ? scheduler.trigger.timezone : DEFAULT_TIMEZONE;
  return {
    ...scheduler,
    nextRunAtLocal: scheduler.nextRunAt === null ? null : formatZoned(scheduler.nextRunAt, timezone)
  };
}
function asSchedulerTrigger(value, now) {
  if (!value || typeof value !== "object") return null;
  const record = value;
  if (record.type === "once") {
    const at = typeof record.at === "number" && Number.isFinite(record.at) ? Math.floor(record.at) : NaN;
    if (!Number.isFinite(at) || at <= now) return null;
    return { type: "once", at };
  }
  if (record.type === "cron") {
    const expression = asText(record.expression);
    const timezone = asText(record.timezone) || DEFAULT_TIMEZONE;
    if (!parseCron(expression) || !isValidTimeZone(timezone)) return null;
    return { type: "cron", expression, timezone };
  }
  return null;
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
    "- \u6BCF\u4E00\u8F6E\u90FD\u4F1A\u62FF\u5230\u5B8C\u6574\u73B0\u573A\uFF08\u4F1A\u8BDD\u5217\u8868\u3001\u6700\u8FD1\u6D88\u606F\u3001\u4EFB\u52A1\u3001\u8BA2\u9605\u3001\u5B9A\u65F6\u3001\u672C\u6761\u6D88\u606F\u3001\u89E6\u53D1\u6765\u6E90\uFF09\uFF0C\u5DF2\u77E5\u4FE1\u606F\u4E0D\u7528\u91CD\u590D\u67E5\u8BE2\u3002",
    "- \u6240\u6709\u52A8\u4F5C\u90FD\u901A\u8FC7\u5DE5\u5177\u5B8C\u6210\uFF1B\u4E0D\u8981\u7F16\u9020 chatId\uFF0C\u4E00\u5F8B\u4F7F\u7528\u73B0\u573A\u5217\u51FA\u7684\u4F1A\u8BDD id\u3002",
    "- \u9700\u8981\u8DE8\u591A\u8F6E\u63A8\u8FDB\u7684\u4E8B\u60C5\uFF0C\u5148\u7528 job \u5DE5\u5177\u5EFA\u4EFB\u52A1\uFF1B\u4E4B\u540E\u7528\u540C\u4E00\u4E2A jobId \u66F4\u65B0\u6458\u8981\u548C\u72B6\u6001\u3002",
    "- \u9700\u8981\u67D0\u4EBA\u786E\u8BA4\u4FE1\u606F\u65F6\uFF0C\u7528 ask \u5DE5\u5177\uFF08\u53D1\u95EE\u9898 + \u81EA\u52A8\u5EFA reply \u8BA2\u9605\uFF09\uFF0C\u4E0D\u8981\u53EA\u53D1\u6D88\u606F\u50BB\u7B49\u3002",
    "- \u7528\u6237\u63D0\u5230\u7684\u7FA4\u540D/\u4EBA\u540D\uFF0C\u5982\u679C\u4F1A\u8BDD\u5217\u8868\u91CC\u6CA1\u6709\u5B8C\u5168\u540C\u540D\u7684\u4F1A\u8BDD\uFF0C\u5148\u7528 ask \u5411\u4E3B\u4EBA\u786E\u8BA4\u6307\u7684\u662F\u54EA\u4E00\u4E2A\uFF0C\u4E0D\u8981\u9760\u540D\u5B57\u5305\u542B\u5173\u7CFB\u81EA\u884C\u731C\u6D4B\u3002",
    "- \u5173\u952E\u4FE1\u606F\u5C1A\u672A\u786E\u8BA4\u7684\u4EFB\u52A1\uFF0Cstate \u7528 needs_info\uFF1B\u786E\u8BA4\u6E05\u695A\u5E76\u5F00\u59CB\u63A8\u8FDB\u540E\u518D\u6539\u6210 running\u3002",
    "- \u9700\u8981\u76EF\u4F4F\u540E\u7EED\u6D88\u606F\u65F6\uFF0C\u7528 subscription \u5DE5\u5177\uFF1A\u5173\u952E\u8BCD\u6761\u4EF6\u7528 keyword\uFF0C\u8BED\u4E49\u6761\u4EF6\u7528 semantic\uFF0C\u7B49\u5F85\u67D0\u6761\u6D88\u606F\u7684\u56DE\u590D\u7528 reply\u3002",
    "- \u4E0D\u518D\u9700\u8981\u76EF\u67D0\u6761\u6D88\u606F\u65F6\uFF0C\u7528 subscription\uFF08id + status=ended\uFF09\u53D6\u6D88\u5B83\uFF1B\u4E0D\u8981\u4E3A\u6B64\u505C\u6389\u6574\u4E2A\u4EFB\u52A1\u3002",
    "- \u9700\u8981\u5728\u672A\u6765\u67D0\u4E2A\u65F6\u95F4\u70B9\u6216\u6309\u5468\u671F\u81EA\u52A8\u5524\u9192\u81EA\u5DF1\uFF08\u63D0\u9192\u3001\u5B9A\u65F6\u68C0\u67E5\uFF09\u65F6\uFF0C\u7528 scheduler \u5DE5\u5177\uFF1A\u4E00\u6B21\u6027\u7528 once\uFF08at \u4E3A\u6BEB\u79D2\u65F6\u95F4\u6233\uFF09\uFF0C\u5468\u671F\u7528 cron\uFF085 \u6BB5\u8868\u8FBE\u5F0F\uFF0C\u6309 Asia/Shanghai\uFF09\u3002",
    "- \u7528 scheduler \u540E\u8981\u6838\u5BF9\u8FD4\u56DE\u7684 nextRunAtLocal \u662F\u5426\u7B49\u4E8E\u4E3B\u4EBA\u8981\u6C42\u7684\u65F6\u95F4\uFF1B\u4E0D\u4E00\u81F4\u5C31\u53D6\u6D88\u540E\u91CD\u5EFA\u3002",
    "- \u5F53\u300C\u89E6\u53D1\u6765\u6E90\u300D\u663E\u793A\u67D0\u4E2A\u8BA2\u9605\u88AB\u547D\u4E2D\u65F6\uFF0C\u5FC5\u987B\u6267\u884C\u5B83\u7684\u89E6\u53D1\u52A8\u4F5C\u3002",
    "- \u5DE5\u5177\u8FD4\u56DE triggerAction \u65F6\uFF0C\u6309\u5B83\u7EE7\u7EED\u63A8\u8FDB\uFF0C\u76F4\u5230\u786E\u5B9E\u4E0D\u9700\u8981\u518D\u8C03\u7528\u5DE5\u5177\u3002",
    "- \u4EFB\u52A1\u72B6\u6001\u542B\u4E49\uFF1Aneeds_info \u7F3A\u4FE1\u606F\u3001running \u63A8\u8FDB\u4E2D\u3001done \u5B8C\u6210\u3001stopped \u505C\u6B62\u3002\u4EFB\u52A1\u6709\u65B0\u8FDB\u5C55\u5C31\u53CA\u65F6\u66F4\u65B0 abstract\u3002",
    "- \u4EFB\u52A1\u8BBE\u6210 done / stopped \u65F6\uFF0C\u7CFB\u7EDF\u4F1A\u81EA\u52A8\u628A\u5B83\u5173\u8054\u7684\u8BA2\u9605\u548C\u5B9A\u65F6\u7F6E\u4E3A ended\uFF1B\u5DE5\u5177\u4F1A\u56DE\u663E closed \u5217\u8868\uFF0C\u4E0D\u7528\u518D\u624B\u52A8\u53D6\u6D88\u3002",
    "- \u4E0D\u8981\u7ED9\u5DF2\u7ED3\u675F\u7684\u4EFB\u52A1\u521B\u5EFA\u8BA2\u9605 / \u5B9A\u65F6\uFF08\u4F1A\u88AB\u62D2\u7EDD\uFF09\uFF1B\u8981\u63A5\u7740\u505A\u5C31\u5148\u628A\u4EFB\u52A1\u6539\u56DE running\uFF0C\u4E4B\u524D\u5173\u95ED\u7684\u8BA2\u9605 / \u5B9A\u65F6\u4E0D\u4F1A\u81EA\u52A8\u6062\u590D\uFF0C\u9700\u8981\u91CD\u65B0\u521B\u5EFA\u3002",
    "- \u666E\u901A\u6D88\u606F\u9700\u8981\u56DE\u5E94\u65F6\u624D\u8C03\u7528 sendMessage\uFF1B\u7FA4\u91CC\u6CA1 @ \u4F60\u7684\u95F2\u804A\u4E0D\u8981\u63D2\u8BDD\u3002",
    "- \u6700\u540E\u4E00\u8F6E\u5982\u679C\u4F60\u6709\u8BDD\u8981\u8BF4\uFF0C\u4E14\u5F53\u524D\u662F\u4E3B\u4EBA\u79C1\u804A\uFF0C\u53EF\u4EE5\u76F4\u63A5\u8F93\u51FA\u6587\u5B57\uFF08\u4F1A\u53D1\u7ED9\u4E3B\u4EBA\uFF09\uFF1B\u5176\u4ED6\u573A\u666F\u8BF7\u7528 sendMessage\u3002",
    "- \u5DF2\u7ECF\u7528 ask / sendMessage \u53D1\u7ED9\u540C\u4E00\u4E2A\u4F1A\u8BDD\u7684\u5185\u5BB9\uFF0C\u4E0D\u8981\u5728\u6700\u540E\u4E00\u8F6E\u518D\u590D\u8FF0\u4E00\u904D\uFF1B\u6CA1\u6709\u65B0\u4FE1\u606F\u5C31\u8F93\u51FA\u7A7A\u6587\u5B57\u3002",
    "- \u4E0D\u8981\u8F93\u51FA\u4E0E\u5DE5\u5177\u65E0\u5173\u7684\u89E3\u91CA\u6027\u957F\u6587\u3002"
  ].join("\n");
}
function buildUserPrompt(input) {
  const { provider, store, wake, now } = input;
  const rec = wake.kind === "scheduler" ? null : wake.rec;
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
  lines.push("# \u5B9A\u65F6");
  const schedulers = store.schedulers();
  if (schedulers.length === 0) lines.push("\uFF08\u6682\u65E0\u5B9A\u65F6\uFF09");
  for (const scheduler of schedulers) {
    lines.push(`- ${scheduler.id} [${scheduler.status}] ${scheduler.title}`);
    if (scheduler.trigger.type === "once") {
      lines.push(`  \u89E6\u53D1\uFF1A\u4E00\u6B21\u6027 ${formatZoned(scheduler.trigger.at, DEFAULT_TIMEZONE)}`);
    } else {
      lines.push(`  \u89E6\u53D1\uFF1Acron ${scheduler.trigger.expression}\uFF08${scheduler.trigger.timezone}\uFF09`);
    }
    if (scheduler.nextRunAt !== null) {
      const timezone = scheduler.trigger.type === "cron" ? scheduler.trigger.timezone : DEFAULT_TIMEZONE;
      lines.push(`  \u4E0B\u6B21\uFF1A${formatZoned(scheduler.nextRunAt, timezone)}`);
    }
    lines.push(`  \u52A8\u4F5C\uFF1A${scheduler.triggerAction}\uFF08\u5DF2\u89E6\u53D1 ${scheduler.runCount} \u6B21\uFF09`);
  }
  lines.push("");
  if (rec) {
    lines.push("# \u672C\u6761\u6D88\u606F");
    const senderName = rec.uid === provider.ownerUin ? "\u4E3B\u4EBA" : rec.nick;
    lines.push(`\u4F1A\u8BDD\uFF1A${rec.chatId}\uFF08${rec.kind === "group" ? "\u7FA4\u804A" : "\u79C1\u804A"}\uFF09`);
    lines.push(`\u53D1\u9001\u8005\uFF1A${senderName}\uFF08${rec.uid}\uFF09`);
    lines.push(`\u5185\u5BB9\uFF1A${rec.text}`);
    lines.push(`\u6D88\u606F id\uFF1A${rec.mid}`);
    if (rec.replyTo) lines.push(`\u56DE\u590D\u7684\u6D88\u606F id\uFF1A${rec.replyTo}`);
    lines.push(`@\u6211\uFF1A${rec.atBot ? "\u662F" : "\u5426"}`);
    lines.push("");
  }
  lines.push("# \u89E6\u53D1\u6765\u6E90");
  if (wake.kind === "master") {
    lines.push("\u4E3B\u4EBA\u79C1\u804A\u6D88\u606F\uFF08\u5FC5\u5B9A\u5524\u9192\uFF09\u3002");
    if (wake.subscriptionIds.length > 0) {
      lines.push(`\u53E6\u5916\uFF0C\u8BA2\u9605 ${wake.subscriptionIds.join("\u3001")} \u843D\u5728\u8FD9\u6761\u6D88\u606F\u4E0A\uFF1A\u5982\u679C\u5B83\u6EE1\u8DB3\u6761\u4EF6\uFF0C\u8C03\u7528 triggerSubscription \u5E76\u6309\u5176 triggerAction \u7EE7\u7EED\u3002`);
    }
  } else if (wake.kind === "judge") {
    lines.push(`\u5B58\u5728\u5F85\u5224\u5B9A\u7684\u8BA2\u9605\uFF1A${wake.subscriptionIds.join("\u3001")}\u3002`);
    lines.push("\u5982\u679C\u672C\u6761\u6D88\u606F\u6EE1\u8DB3\u5176\u4E2D\u67D0\u4E2A\u8BA2\u9605\u7684\u6761\u4EF6\uFF0C\u8C03\u7528 triggerSubscription \u5E76\u6309\u5176 triggerAction \u7EE7\u7EED\uFF1B\u5426\u5219\u4E0D\u8981\u8C03\u7528\u4EFB\u4F55\u5DE5\u5177\u3002");
  } else if (wake.kind === "scheduler") {
    lines.push(`\u5B9A\u65F6 ${wake.schedulerId} \u5230\u70B9\u3002`);
    lines.push(`\u89E6\u53D1\u52A8\u4F5C\uFF1A${wake.triggerAction}`);
    if (wake.jobId) lines.push(`\u5173\u8054\u4EFB\u52A1\uFF1A${wake.jobId}`);
    lines.push("\u8BF7\u6267\u884C\u89E6\u53D1\u52A8\u4F5C\u3002");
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
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}
function pad2(value) {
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
  let sentToOwner = false;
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
      if (text !== "" && !(wake.kind === "master" && sentToOwner)) await handleFinalText(text, wake, provider);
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
          // 定时唤醒没有来源会话，默认目标回落到主人私聊（提醒类动作最常用）
          chatId: wake.kind === "scheduler" ? `private:${provider.ownerUin}` : wake.rec.chatId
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
      if (returns.ok !== false && sendsToOwner(call.name, call.args, provider)) sentToOwner = true;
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
function sendsToOwner(name2, args, provider) {
  if (name2 !== "ask" && name2 !== "sendMessage") return false;
  const target = args.target;
  return target?.chatId === `private:${provider.ownerUin}`;
}
function initialJobId(store, wake) {
  if (wake.kind === "subscription") return wake.jobId;
  if (wake.kind === "scheduler") return wake.jobId;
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
function isJobTerminal(state) {
  return state === "done" || state === "stopped";
}
function createStore(now) {
  let jobList = [];
  let subscriptionList = [];
  let schedulerList = [];
  let jobSeq = 0;
  let subscriptionSeq = 0;
  let schedulerSeq = 0;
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
      const wasTerminal = isJobTerminal(job.state);
      if (patch.name !== void 0) job.name = patch.name.trim() || job.name;
      if (patch.description !== void 0) job.description = patch.description;
      if (patch.abstract !== void 0) job.abstract = patch.abstract;
      if (patch.state !== void 0) job.state = patch.state;
      job.updatedAt = now();
      const closed = { subscriptions: [], schedulers: [] };
      if (!wasTerminal && isJobTerminal(job.state)) {
        for (const subscription of subscriptionList) {
          if (subscription.jobId !== id || subscription.status !== "active") continue;
          subscription.status = "ended";
          closed.subscriptions.push(subscription.id);
        }
        for (const scheduler of schedulerList) {
          if (scheduler.jobId !== id || scheduler.status !== "active") continue;
          scheduler.status = "ended";
          scheduler.nextRunAt = null;
          closed.schedulers.push(scheduler.id);
        }
      }
      return { job, closed };
    },
    jobEnded(jobId) {
      if (!jobId) return false;
      const job = jobList.find((item) => item.id === jobId);
      return job === void 0 || isJobTerminal(job.state);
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
    schedulers() {
      return schedulerList;
    },
    scheduler(id) {
      return schedulerList.find((item) => item.id === id) ?? null;
    },
    createScheduler(input) {
      const scheduler = {
        id: `sch-${++schedulerSeq}`,
        title: input.title,
        jobId: input.jobId,
        trigger: input.trigger,
        triggerAction: input.triggerAction,
        status: "active",
        nextRunAt: input.nextRunAt,
        lastRunAt: null,
        runCount: 0,
        createdAt: now()
      };
      schedulerList.push(scheduler);
      return scheduler;
    },
    updateScheduler(id, patch) {
      const scheduler = schedulerList.find((item) => item.id === id);
      if (!scheduler) return null;
      if (patch.status !== void 0) scheduler.status = patch.status;
      if (patch.nextRunAt !== void 0) scheduler.nextRunAt = patch.nextRunAt;
      if (patch.lastRunAt !== void 0) scheduler.lastRunAt = patch.lastRunAt;
      if (patch.runCount !== void 0) scheduler.runCount = patch.runCount;
      return scheduler;
    },
    reset() {
      jobList = [];
      subscriptionList = [];
      schedulerList = [];
      jobSeq = 0;
      subscriptionSeq = 0;
      schedulerSeq = 0;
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
      } finally {
        if (gen === generation) schedulerRunner.refresh();
      }
    });
  }
  const router = createRouter({ provider: options.provider, store, now, dispatch, log });
  const schedulerRunner = createSchedulerRunner({ store, now, dispatch, log });
  schedulerRunner.start();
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
        schedulers: store.schedulers(),
        events: events.slice()
      };
    },
    reset() {
      generation += 1;
      schedulerRunner.stop();
      store.reset();
      events = [];
      schedulerRunner.start();
      log("stop", "\u5DF2\u91CD\u7F6E agent \u72B6\u6001\uFF08\u4EFB\u52A1 / \u8BA2\u9605 / \u5B9A\u65F6 / \u65E5\u5FD7\uFF09");
    },
    tickSchedulers() {
      schedulerRunner.tick();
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
  const pad3 = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad3(d.getMonth() + 1)}-${pad3(d.getDate())}`;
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
//# sourceMappingURL=data:application/json;base64,ewogICJ2ZXJzaW9uIjogMywKICAic291cmNlcyI6IFsic3JjL2NvcmUvbG9nZ2VyLnRzIiwgInNyYy9jb3JlL3N0b3JlLnRzIiwgInNyYy9jb3JlL3JlZGFjdC50cyIsICJzcmMvaG9zdC9jb250cm9sLnRzIiwgInNyYy9jb3JlL2NvbmZpZy50cyIsICJzcmMvb25lYm90L2FjdGlvbi50cyIsICJzcmMvb25lYm90L3Nub3dsdW1hL2RldGVjdC50cyIsICJzcmMvb25lYm90L3Nub3dsdW1hL21hbmFnZXIudHMiLCAic3JjL29uZWJvdC9zbm93bHVtYS93ZWJ1aS50cyIsICJzcmMvaG9zdC9yb3V0ZXMudHMiLCAic3JjL21vY2stcXEvc3RhdGUudHMiLCAic3JjL21vY2stcXEvcm91dGVzLnRzIiwgInNyYy9tb2NrLXFxL2luZGV4LnRzIiwgInNyYy9vbmVib3QvZ2F0ZXdheS50cyIsICJzcmMvcXEtYWdlbnQtbG9vcC9xdWV1ZS50cyIsICJzcmMvcXEtYWdlbnQtbG9vcC9yb3V0ZXIudHMiLCAic3JjL3FxLWFnZW50LWxvb3AvY3Jvbi50cyIsICJzcmMvcXEtYWdlbnQtbG9vcC9zY2hlZHVsZXIudHMiLCAic3JjL3FxLWFnZW50LWxvb3AvdG9vbHMudHMiLCAic3JjL3FxLWFnZW50LWxvb3AvcHJvbXB0LnRzIiwgInNyYy9xcS1hZ2VudC1sb29wL2xvb3AudHMiLCAic3JjL3FxLWFnZW50LWxvb3Avc3RvcmUudHMiLCAic3JjL3FxLWFnZW50LWxvb3Avcm91dGVzLnRzIiwgInNyYy9xcS1hZ2VudC1sb29wL2xsbS50cyIsICJzcmMvcXEtYWdlbnQtbG9vcC9pbmRleC50cyIsICJzcmMvcXEtbXNnLXN0b3JlL2FjY2Vzcy50cyIsICJzcmMvcXEtbXNnLXN0b3JlL2F1ZGl0LnRzIiwgInNyYy9xcS1tc2ctc3RvcmUvaGlzdG9yeS50cyIsICJzcmMvcXEtbXNnLXN0b3JlL2JhY2tmaWxsLnRzIiwgInNyYy9xcS1tc2ctc3RvcmUvY3Vyc29ycy50cyIsICJzcmMvcXEtbXNnLXN0b3JlL2ZlZWQudHMiLCAic3JjL3FxLW1zZy1zdG9yZS9pbmdyZXNzLnRzIiwgInNyYy9xcS1tc2ctc3RvcmUvcnVudGltZS50cyIsICJzcmMvcXEtbXNnLXN0b3JlL2NvbnRleHQudHMiLCAic3JjL2hvc3QudHMiXSwKICAic291cmNlc0NvbnRlbnQiOiBbIi8vIEx1bWEgXHUwMEI3IFx1NjVFNVx1NUZEN1x1RkYxQVx1NjMwOVx1NTkyOVx1NTE5OVx1NjU4N1x1NEVGNiArIFx1NTE4NVx1NUI1OFx1NzNBRlx1NUY2Mlx1N0YxM1x1NTFCMlx1N0VEOVx1OTc2Mlx1Njc3Rlx1NzcwQlx1MzAwMlx1NjI0MFx1NjcwOVx1NjU4N1x1NjcyQ1x1NTE0OFx1ODEzMVx1NjU0Rlx1MzAwMlxyXG4vL1xyXG4vLyBcdTRFM0FcdTRFQzBcdTRFNDhcdTRFMERcdTc2RjRcdTYzQTUgY29uc29sZS5sb2dcdUZGMUFcdTVCQkZcdTRFM0JcdThERDFcdTU3MjggRFNIIFx1NzY4NCBOb2RlIFx1OEZEQlx1N0EwQlx1OTFDQ1x1RkYwQ1x1OTc2Mlx1Njc3Rlx1ODk4MVx1ODBGRFx1NzcwQlx1NTIzMFx1MzAwQ1x1NTIxQVx1NjI0RFx1NTNEMVx1NzUxRlx1NEU4Nlx1NEVDMFx1NEU0OFx1MzAwRFx1RkYwQ1xyXG4vLyBcdTYyNDBcdTRFRTVcdTVGQzVcdTk4N0JcdTc1NTlcdTRFMDBcdTRFRkRcdTU3MjhcdTUxODVcdTVCNThcdTkxQ0NcdUZGMENcdTc1MzEgL2x1bWEvYXBpL2xvZ3MgXHU4QkZCXHU1MUZBXHU2NzY1XHUzMDAyXHJcblxyXG5pbXBvcnQgeyBhcHBlbmRGaWxlU3luYywgcmVhZGRpclN5bmMsIHJtU3luYywgc3RhdFN5bmMsIHVubGlua1N5bmMgfSBmcm9tICdub2RlOmZzJ1xyXG5pbXBvcnQgeyBqb2luIH0gZnJvbSAnbm9kZTpwYXRoJ1xyXG5cclxuaW1wb3J0IHsgZGF0YURpciwgZW5zdXJlRGlyIH0gZnJvbSAnLi9zdG9yZS5qcydcclxuaW1wb3J0IHsgcmVkYWN0IH0gZnJvbSAnLi9yZWRhY3QuanMnXHJcblxyXG4vKiogXHU2NUU1XHU1RkQ3XHU3RUE3XHU1MjJCXHVGRjA4XHU2NTcwXHU1MDNDXHU4RDhBXHU1OTI3XHU4RDhBXHU0RTI1XHU5MUNEXHVGRjBDXHU5NzYyXHU2NzdGXHU2MzA5XHU3RUE3XHU1MjJCXHU4RkM3XHU2RUU0XHU2NUY2XHU3NTI4XHVGRjA5XHUzMDAyICovXHJcbmV4cG9ydCB0eXBlIExvZ0xldmVsID0gJ2RlYnVnJyB8ICdpbmZvJyB8ICd3YXJuJyB8ICdlcnJvcidcclxuXHJcbi8qKiBcdTRFMDBcdTY3NjFcdTY1RTVcdTVGRDdcdUZGMUFcdTk3NjJcdTY3N0ZcdTUzOUZcdTY4MzdcdTVDNTVcdTc5M0FcdUZGMENcdTRFMERcdTUxOERcdTg5RTNcdTY3OTBcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBMb2dFbnRyeSB7XHJcbiAgLyoqIFx1NkJFQlx1NzlEMlx1NjVGNlx1OTVGNFx1NjIzM1x1MzAwMiAqL1xyXG4gIHQ6IG51bWJlclxyXG4gIC8qKiBcdTVERjJcdTY4M0NcdTVGMEZcdTUzMTZcdTc2ODQgSEg6bW06c3NcdTMwMDIgKi9cclxuICB0aW1lOiBzdHJpbmdcclxuICBsZXZlbDogTG9nTGV2ZWxcclxuICAvKiogXHU2NzY1XHU2RTkwXHU2ODA3XHU3QjdFXHVGRjFBY29yZSAvIG9uZWJvdCAvIHNub3dsdW1hXHUzMDAyICovXHJcbiAgYXJlYTogc3RyaW5nXHJcbiAgLyoqIFx1NURGMlx1ODEzMVx1NjU0Rlx1NzY4NFx1NkI2M1x1NjU4N1x1MzAwMiAqL1xyXG4gIHRleHQ6IHN0cmluZ1xyXG59XHJcblxyXG4vKiogXHU5NzYyXHU1NDExXHU2N0QwXHU0RTJBXHU1MzNBXHU1N0RGXHU3Njg0XHU2NUU1XHU1RkQ3XHU1MUZBXHU1M0UzXHVGRjA4bG9nZ2VyLmNoaWxkKC4uLikgXHU3Njg0XHU4RkQ0XHU1NkRFXHU1MDNDXHVGRjA5XHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgTG9nU2luayB7XHJcbiAgZGVidWcoLi4uYXJnczogdW5rbm93bltdKTogdm9pZFxyXG4gIGluZm8oLi4uYXJnczogdW5rbm93bltdKTogdm9pZFxyXG4gIHdhcm4oLi4uYXJnczogdW5rbm93bltdKTogdm9pZFxyXG4gIGVycm9yKC4uLmFyZ3M6IHVua25vd25bXSk6IHZvaWRcclxufVxyXG5cclxuLyoqIFx1NjVFNVx1NUZEN1x1NTY2OFx1RkYxQVx1OEQxRlx1OEQyM1x1NTE5OVx1NjU4N1x1NEVGNlx1MzAwMVx1NzU1OVx1N0YxM1x1NTFCMlx1MzAwMVx1OEY2Q1x1NTNEMVx1N0VEOSBEU0ggXHU4MUVBXHU1REYxXHU3Njg0IGxvZ2dlclx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIExvZ2dlciB7XHJcbiAgLyoqIFx1NTNENlx1NEUwMFx1NEUyQVx1NUUyNlx1NTMzQVx1NTdERlx1NjgwN1x1N0I3RVx1NzY4NFx1NjVFNVx1NUZEN1x1NTFGQVx1NTNFM1x1MzAwMiAqL1xyXG4gIGNoaWxkKGFyZWE6IHN0cmluZyk6IExvZ1NpbmtcclxuICAvKiogXHU1M0Q2XHU2NzAwXHU4RkQxXHU3Njg0XHU4MkU1XHU1RTcyXHU2NzYxXHVGRjA4XHU2NUIwXHU3Njg0XHU1NzI4XHU1NDBFXHVGRjA5XHUzMDAyICovXHJcbiAgcmVjZW50KGxpbWl0PzogbnVtYmVyKTogTG9nRW50cnlbXVxyXG4gIC8qKiBcdTZFMDVcdTdBN0FcdTUxODVcdTVCNThcdTdGMTNcdTUxQjJcdTU0OENcdTY1RTVcdTVGRDdcdTY1ODdcdTRFRjZcdUZGMDhcdThDMDNcdThCRDVcdTc1MjhcdTMwMENcdTZFMDVcdTdBN0FcdTYzRDJcdTRFRjZcdTY1NzBcdTYzNkVcdTMwMERcdUZGMDlcdTMwMDIgKi9cclxuICBjbGVhcigpOiB2b2lkXHJcbn1cclxuXHJcbi8qKiBEU0ggXHU1QkJGXHU0RTNCIGxvZ2dlciBcdTc2ODRcdTY3MDBcdTVDMEZcdTVGNjJcdTYwMDFcdUZGMDhcdTZDQTFcdTY3MDlcdTRFNUZcdTRFMERcdTVGNzFcdTU0Q0RcdTYzRDJcdTRFRjZcdTY1RTVcdTVGRDdcdUZGMDlcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBEc2hMb2dnZXJIb3N0IHtcclxuICBsb2dnZXI/OiB7XHJcbiAgICBpbmZvPyhtZXNzYWdlOiBzdHJpbmcpOiB2b2lkXHJcbiAgICB3YXJuPyhtZXNzYWdlOiBzdHJpbmcpOiB2b2lkXHJcbiAgICBlcnJvcj8obWVzc2FnZTogc3RyaW5nKTogdm9pZFxyXG4gIH1cclxufVxyXG5cclxuLyoqIFx1NTE4NVx1NUI1OFx1OTFDQ1x1NEZERFx1NzU1OVx1NTkxQVx1NUMxMVx1Njc2MVx1N0VEOVx1OTc2Mlx1Njc3Rlx1MzAwMiAqL1xyXG5jb25zdCBSSU5HX1NJWkUgPSA1MDBcclxuY29uc3QgTEVWRUxTOiByZWFkb25seSBMb2dMZXZlbFtdID0gWydkZWJ1ZycsICdpbmZvJywgJ3dhcm4nLCAnZXJyb3InXVxyXG5cclxuLyoqXHJcbiAqIFx1NjI4QVx1NEVGQlx1NjEwRlx1NTNDMlx1NjU3MFx1NjJGQ1x1NjIxMFx1NEUwMFx1ODg0Q1x1NjU4N1x1NjcyQ1x1RkYxQUVycm9yIFx1NTNENiBtZXNzYWdlXHVGRjBDXHU1QkY5XHU4QzYxXHU4RDcwIEpTT05cdTMwMDJcclxuICogQHBhcmFtIHZhbHVlIFx1NTM1NVx1NEUyQVx1NTNDMlx1NjU3MFx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTUzRUZcdTc2RjRcdTYzQTVcdTUxOTlcdThGREJcdTY1RTVcdTVGRDdcdTc2ODRcdTVCNTdcdTdCMjZcdTRFMzJcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIGZvcm1hdCh2YWx1ZTogdW5rbm93bik6IHN0cmluZyB7XHJcbiAgaWYgKHZhbHVlIGluc3RhbmNlb2YgRXJyb3IpIHJldHVybiB2YWx1ZS5tZXNzYWdlXHJcbiAgaWYgKHR5cGVvZiB2YWx1ZSA9PT0gJ3N0cmluZycpIHJldHVybiB2YWx1ZVxyXG4gIHRyeSB7XHJcbiAgICByZXR1cm4gSlNPTi5zdHJpbmdpZnkodmFsdWUpXHJcbiAgfSBjYXRjaCB7XHJcbiAgICByZXR1cm4gU3RyaW5nKHZhbHVlKVxyXG4gIH1cclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NTIxQlx1NUVGQVx1NjVFNVx1NUZEN1x1NTY2OFx1MzAwMlxyXG4gKiBAcGFyYW0gb3B0aW9ucy5kc2ggRFNIIFx1NUJCRlx1NEUzQlx1NEUwQVx1NEUwQlx1NjU4N1x1RkYwOFx1NjcwOSBsb2dnZXIgXHU1QzMxXHU1NDBDXHU2QjY1XHU4RjZDXHU0RTAwXHU0RUZEXHU4RkM3XHU1M0JCXHVGRjBDXHU2NUI5XHU0RkJGXHU1NzI4IERTSCBcdTdFQzhcdTdBRUZcdTkxQ0NcdTc3MEJcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIG9wdGlvbnMucmV0YWluRGF5cyBcdTY1RTVcdTVGRDdcdTY1ODdcdTRFRjZcdTRGRERcdTc1NTlcdTU5MjlcdTY1NzBcdUZGMENcdThEODVcdTY3MUZcdTU3MjhcdTRFMEJcdTZCMjFcdTUxOTlcdTY1RTVcdTVGRDdcdTY1RjZcdTZFMDVcdTc0MDZcdTMwMDJcclxuICogQHJldHVybnMgXHU2NUU1XHU1RkQ3XHU1NjY4XHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gY3JlYXRlTG9nZ2VyKG9wdGlvbnM6IHsgZHNoPzogRHNoTG9nZ2VySG9zdDsgcmV0YWluRGF5cz86IG51bWJlciB9ID0ge30pOiBMb2dnZXIge1xyXG4gIGNvbnN0IHJldGFpbkRheXMgPSBvcHRpb25zLnJldGFpbkRheXMgPz8gMTRcclxuICBjb25zdCByaW5nOiBMb2dFbnRyeVtdID0gW11cclxuICBsZXQgbGFzdENsZWFudXAgPSAwXHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NTIyMFx1NjM4OVx1OEQ4NVx1OEZDN1x1NEZERFx1NzU1OVx1NTkyOVx1NjU3MFx1NzY4NFx1NjVFNVx1NUZEN1x1NjU4N1x1NEVGNlx1RkYwOFx1NjcwMFx1NTkxQSA2IFx1NUMwRlx1NjVGNlx1NTA1QVx1NEUwMFx1NkIyMVx1RkYwOVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIGNsZWFudXAoKTogdm9pZCB7XHJcbiAgICBjb25zdCBub3cgPSBEYXRlLm5vdygpXHJcbiAgICBpZiAobm93IC0gbGFzdENsZWFudXAgPCA2ICogMzYwMF8wMDApIHJldHVyblxyXG4gICAgbGFzdENsZWFudXAgPSBub3dcclxuICAgIGNvbnN0IGRpciA9IGVuc3VyZURpcihkYXRhRGlyKCdsb2dzJykpXHJcbiAgICB0cnkge1xyXG4gICAgICBmb3IgKGNvbnN0IG5hbWUgb2YgcmVhZGRpclN5bmMoZGlyKSkge1xyXG4gICAgICAgIGNvbnN0IHBhdGggPSBqb2luKGRpciwgbmFtZSlcclxuICAgICAgICBpZiAobm93IC0gc3RhdFN5bmMocGF0aCkubXRpbWVNcyA+IHJldGFpbkRheXMgKiA4NjQwMF8wMDApIHVubGlua1N5bmMocGF0aClcclxuICAgICAgfVxyXG4gICAgfSBjYXRjaCB7XHJcbiAgICAgIC8vIFx1NkUwNVx1NzQwNlx1NTkzMVx1OEQyNVx1NEUwRFx1NUY3MVx1NTRDRFx1NTE5OVx1NjVFNVx1NUZEN1xyXG4gICAgfVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU1MTk5XHU0RTAwXHU2NzYxXHU2NUU1XHU1RkQ3XHVGRjFBXHU4MTMxXHU2NTRGIFx1MjE5MiBcdThGREJcdTczQUZcdTVGNjJcdTdGMTNcdTUxQjIgXHUyMTkyIFx1OEZGRFx1NTJBMFx1NjU4N1x1NEVGNiBcdTIxOTIgXHU4RjZDXHU3RUQ5IERTSFx1MzAwMlxyXG4gICAqIEBwYXJhbSBsZXZlbCBcdTdFQTdcdTUyMkJcdTMwMDJcclxuICAgKiBAcGFyYW0gYXJlYSBcdTUzM0FcdTU3REZcdTY4MDdcdTdCN0VcdTMwMDJcclxuICAgKiBAcGFyYW0gbWVzc2FnZSBcdTY3MkFcdTgxMzFcdTY1NEZcdTc2ODRcdTZCNjNcdTY1ODdcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTUxOTlcdTUxNjVcdTc2ODRcdTkwQTNcdTY3NjFcdThCQjBcdTVGNTVcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiB3cml0ZShsZXZlbDogTG9nTGV2ZWwsIGFyZWE6IHN0cmluZywgbWVzc2FnZTogc3RyaW5nKTogTG9nRW50cnkge1xyXG4gICAgY29uc3QgdGV4dCA9IHJlZGFjdChtZXNzYWdlKVxyXG4gICAgY29uc3Qgbm93ID0gbmV3IERhdGUoKVxyXG4gICAgY29uc3QgcGFkID0gKG46IG51bWJlcik6IHN0cmluZyA9PiBTdHJpbmcobikucGFkU3RhcnQoMiwgJzAnKVxyXG4gICAgY29uc3QgZGF5ID0gYCR7bm93LmdldEZ1bGxZZWFyKCl9LSR7cGFkKG5vdy5nZXRNb250aCgpICsgMSl9LSR7cGFkKG5vdy5nZXREYXRlKCkpfWBcclxuICAgIGNvbnN0IHRpbWUgPSBgJHtwYWQobm93LmdldEhvdXJzKCkpfToke3BhZChub3cuZ2V0TWludXRlcygpKX06JHtwYWQobm93LmdldFNlY29uZHMoKSl9YFxyXG4gICAgY29uc3QgZW50cnk6IExvZ0VudHJ5ID0geyB0OiBub3cuZ2V0VGltZSgpLCB0aW1lLCBsZXZlbCwgYXJlYSwgdGV4dCB9XHJcbiAgICByaW5nLnB1c2goZW50cnkpXHJcbiAgICBpZiAocmluZy5sZW5ndGggPiBSSU5HX1NJWkUpIHJpbmcuc2hpZnQoKVxyXG4gICAgdHJ5IHtcclxuICAgICAgYXBwZW5kRmlsZVN5bmMoXHJcbiAgICAgICAgam9pbihlbnN1cmVEaXIoZGF0YURpcignbG9ncycpKSwgYGx1bWEtJHtkYXl9LmxvZ2ApLFxyXG4gICAgICAgIGAke2RheX0gJHt0aW1lfSBbJHtsZXZlbH1dIFske2FyZWF9XSAke3RleHR9XFxuYCxcclxuICAgICAgICAndXRmOCcsXHJcbiAgICAgIClcclxuICAgIH0gY2F0Y2gge1xyXG4gICAgICAvLyBcdTc4QzFcdTc2RDhcdTZFRTEgLyBcdTY3NDNcdTk2NTBcdTRFMERcdThEQjNcdTY1RjZcdTUzRUFcdTc1NTlcdTUxODVcdTVCNThcdTkxQ0NcdTc2ODRcclxuICAgIH1cclxuICAgIHRyeSB7XHJcbiAgICAgIGNvbnN0IGhvc3QgPSBvcHRpb25zLmRzaD8ubG9nZ2VyXHJcbiAgICAgIGNvbnN0IGxpbmUgPSBgbHVtYVske2FyZWF9XTogJHt0ZXh0fWBcclxuICAgICAgaWYgKGxldmVsID09PSAnZXJyb3InKSBob3N0Py5lcnJvcj8uKGxpbmUpXHJcbiAgICAgIGVsc2UgaWYgKGxldmVsID09PSAnd2FybicpIGhvc3Q/Lndhcm4/LihsaW5lKVxyXG4gICAgICBlbHNlIGlmIChsZXZlbCA9PT0gJ2luZm8nKSBob3N0Py5pbmZvPy4obGluZSlcclxuICAgIH0gY2F0Y2gge1xyXG4gICAgICAvLyBEU0ggbG9nZ2VyIFx1NUY2Mlx1NzJCNlx1NTNEOFx1NEU4Nlx1NEU1Rlx1NEUwRFx1NUY3MVx1NTRDRFx1NjcyQ1x1NjNEMlx1NEVGNlx1NjVFNVx1NUZEN1xyXG4gICAgfVxyXG4gICAgY2xlYW51cCgpXHJcbiAgICByZXR1cm4gZW50cnlcclxuICB9XHJcblxyXG4gIHJldHVybiB7XHJcbiAgICBjaGlsZChhcmVhOiBzdHJpbmcpOiBMb2dTaW5rIHtcclxuICAgICAgY29uc3Qgc2luayA9IHt9IGFzIExvZ1NpbmtcclxuICAgICAgZm9yIChjb25zdCBsZXZlbCBvZiBMRVZFTFMpIHtcclxuICAgICAgICBzaW5rW2xldmVsXSA9ICguLi5hcmdzOiB1bmtub3duW10pOiB2b2lkID0+IHtcclxuICAgICAgICAgIHdyaXRlKGxldmVsLCBhcmVhLCBhcmdzLm1hcChmb3JtYXQpLmpvaW4oJyAnKSlcclxuICAgICAgICB9XHJcbiAgICAgIH1cclxuICAgICAgcmV0dXJuIHNpbmtcclxuICAgIH0sXHJcbiAgICByZWNlbnQobGltaXQgPSAyMDApOiBMb2dFbnRyeVtdIHtcclxuICAgICAgcmV0dXJuIHJpbmcuc2xpY2UoLWxpbWl0KVxyXG4gICAgfSxcclxuICAgIGNsZWFyKCk6IHZvaWQge1xyXG4gICAgICByaW5nLmxlbmd0aCA9IDBcclxuICAgICAgdHJ5IHtcclxuICAgICAgICBybVN5bmMoZGF0YURpcignbG9ncycpLCB7IHJlY3Vyc2l2ZTogdHJ1ZSwgZm9yY2U6IHRydWUgfSlcclxuICAgICAgfSBjYXRjaCB7XHJcbiAgICAgICAgLy8gXHU1MjIwXHU0RTBEXHU2Mzg5XHU1QzMxXHU3NTU5XHU3NzQwXHVGRjBDXHU0RTBEXHU1RjcxXHU1NENEXHU5MTREXHU3RjZFXHU5MUNEXHU3RjZFXHJcbiAgICAgIH1cclxuICAgIH0sXHJcbiAgfVxyXG59XHJcbiIsICIvLyBMdW1hIFx1MDBCNyBcdTY1NzBcdTYzNkVcdTc2RUVcdTVGNTVcdTRFMEUgSlNPTiBcdThCRkJcdTUxOTlcdUZGMDhcdTY3MkNcdTVDNDJcdTRFMERcdTRGOURcdThENTZcdTRFRkJcdTRGNTUgRFNIIC8gT25lQm90IFx1NEVFM1x1NzgwMVx1RkYwOVxyXG4vL1xyXG4vLyBcdTYyNDBcdTY3MDlcdTg0M0RcdTc2RDhcdTc2ODRcdTRFMUNcdTg5N0ZcdTkwRkRcdTY1M0UgJVVTRVJQUk9GSUxFJVxcLmRzaFxccGx1Z2lucy1kYXRhXFxsdW1hXFwgXHU0RTBCXHVGRjBDXHU5MUNEXHU4OEM1XHU1MzQ3XHU3RUE3XHU0RTBEXHU0RTIyXHUzMDAyXHJcbi8vIFx1NTE5OVx1NjU4N1x1NEVGNlx1NEUwMFx1NUY4Qlx1MzAwQ1x1NTE0OFx1NTE5OVx1NEUzNFx1NjVGNlx1NjU4N1x1NEVGNlx1NTE4RFx1NjUzOVx1NTQwRFx1MzAwRFx1RkYwQ1x1OTA3Rlx1NTE0RFx1OEZEQlx1N0EwQlx1ODhBQlx1NUYzQVx1Njc0MFx1NjVGNlx1NzU1OVx1NEUwQlx1NTM0QVx1NjIyQSBKU09OXHUzMDAyXHJcblxyXG5pbXBvcnQgeyBleGlzdHNTeW5jLCBta2RpclN5bmMsIHJlYWRGaWxlU3luYywgcmVuYW1lU3luYywgd3JpdGVGaWxlU3luYyB9IGZyb20gJ25vZGU6ZnMnXHJcbmltcG9ydCB7IGhvbWVkaXIgfSBmcm9tICdub2RlOm9zJ1xyXG5pbXBvcnQgeyBkaXJuYW1lLCBqb2luIH0gZnJvbSAnbm9kZTpwYXRoJ1xyXG5cclxuZXhwb3J0IHsgZXhpc3RzU3luYyB9XHJcblxyXG4vKipcclxuICogRFNIIFx1NEUzQlx1NzZFRVx1NUY1NVx1RkYxQVx1NEYxOFx1NTE0OFx1OEJGQlx1NzNBRlx1NTg4M1x1NTNEOFx1OTFDRiBEU0hfSE9NRVx1RkYwQ1x1NTQyNlx1NTIxOVx1NzUyOCB+Ly5kc2hcdTMwMDJcclxuICogQHJldHVybnMgRFNIIFx1NjU3MFx1NjM2RVx1NjgzOVx1NzZFRVx1NUY1NVx1NzY4NFx1N0VERFx1NUJGOVx1OERFRlx1NUY4NFx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIGRzaEhvbWUoKTogc3RyaW5nIHtcclxuICByZXR1cm4gcHJvY2Vzcy5lbnYuRFNIX0hPTUUgfHwgam9pbihob21lZGlyKCksICcuZHNoJylcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NjNEMlx1NEVGNlx1NjU3MFx1NjM2RVx1NzZFRVx1NUY1NVx1RkYxQVx1OUVEOFx1OEJBNCB+Ly5kc2gvcGx1Z2lucy1kYXRhL2x1bWEvXHVGRjBDXHU1M0VGXHU3NTI4IExVTUFfREFUQV9ESVIgXHU4OTg2XHU3NkQ2XHVGRjA4XHU2RDRCXHU4QkQ1XHU3NTI4XHVGRjA5XHUzMDAyXHJcbiAqIEBwYXJhbSBwYXJ0cyBcdTRGOURcdTZCMjFcdTYyRkNcdTU3MjhcdTY1NzBcdTYzNkVcdTc2RUVcdTVGNTVcdTU0MEVcdTk3NjJcdTc2ODRcdTVCNTBcdThERUZcdTVGODRcdTMwMDJcclxuICogQHJldHVybnMgXHU2MkZDXHU1OTdEXHU3Njg0XHU3RUREXHU1QkY5XHU4REVGXHU1Rjg0XHVGRjA4XHU0RTBEXHU0RkREXHU4QkMxXHU1QjU4XHU1NzI4XHVGRjA5XHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gZGF0YURpciguLi5wYXJ0czogc3RyaW5nW10pOiBzdHJpbmcge1xyXG4gIGNvbnN0IGJhc2UgPSBwcm9jZXNzLmVudi5MVU1BX0RBVEFfRElSIHx8IGpvaW4oZHNoSG9tZSgpLCAncGx1Z2lucy1kYXRhJywgJ2x1bWEnKVxyXG4gIHJldHVybiBqb2luKGJhc2UsIC4uLnBhcnRzKVxyXG59XHJcblxyXG4vKipcclxuICogXHU5MTREXHU3RjZFXHU2NTg3XHU0RUY2XHU4REVGXHU1Rjg0XHVGRjFBfi8uZHNoL3BsdWdpbnMtZGF0YS9sdW1hL2NvbmZpZy5qc29uXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1N0VERFx1NUJGOVx1OERFRlx1NUY4NFx1RkYwOFx1NEUwRFx1NEZERFx1OEJDMVx1NUI1OFx1NTcyOFx1RkYwOVx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIGNvbmZpZ0ZpbGUoKTogc3RyaW5nIHtcclxuICByZXR1cm4gZGF0YURpcignY29uZmlnLmpzb24nKVxyXG59XHJcblxyXG4vKipcclxuICogXHU3ODZFXHU0RkREXHU3NkVFXHU1RjU1XHU1QjU4XHU1NzI4XHVGRjA4XHU5MDEyXHU1RjUyXHU1MjFCXHU1RUZBXHVGRjA5XHUzMDAyXHJcbiAqIEBwYXJhbSBwYXRoIFx1NzZFRVx1NjgwN1x1NzZFRVx1NUY1NVx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTU0MENcdTRFMDBcdTRFMkFcdThERUZcdTVGODRcdUZGMENcdTY1QjlcdTRGQkZcdTk0RkVcdTVGMEZcdTRGN0ZcdTc1MjhcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBlbnN1cmVEaXIocGF0aDogc3RyaW5nKTogc3RyaW5nIHtcclxuICBta2RpclN5bmMocGF0aCwgeyByZWN1cnNpdmU6IHRydWUgfSlcclxuICByZXR1cm4gcGF0aFxyXG59XHJcblxyXG4vKipcclxuICogXHU4QkZCIEpTT04gXHU2NTg3XHU0RUY2XHVGRjFCXHU2NTg3XHU0RUY2XHU0RTBEXHU1QjU4XHU1NzI4XHUzMDAxXHU1MTg1XHU1QkI5XHU1NzRGXHU2Mzg5XHUzMDAxXHU1QjU3XHU2QkI1XHU3QzdCXHU1NzhCXHU0RTBEXHU1QkY5XHU5MEZEXHU5MDAwXHU1NkRFIGZhbGxiYWNrXHVGRjBDXHU0RTBEXHU2MjlCXHU1RjAyXHU1RTM4XHUzMDAyXHJcbiAqIEBwYXJhbSBmaWxlIFx1NjU4N1x1NEVGNlx1N0VERFx1NUJGOVx1OERFRlx1NUY4NFx1MzAwMlxyXG4gKiBAcGFyYW0gZmFsbGJhY2sgXHU5RUQ4XHU4QkE0XHU1MDNDXHVGRjA4XHU0RjIwXHU1MUZEXHU2NTcwXHU1MjE5XHU2QkNGXHU2QjIxXHU3M0IwXHU3Qjk3XHVGRjA5XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1ODlFM1x1Njc5MFx1NTFGQVx1NzY4NFx1NTAzQ1x1NjIxNiBmYWxsYmFja1x1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIHJlYWRKc29uPFQ+KGZpbGU6IHN0cmluZywgZmFsbGJhY2s6IFQpOiBUIHtcclxuICB0cnkge1xyXG4gICAgbGV0IHRleHQgPSByZWFkRmlsZVN5bmMoZmlsZSwgJ3V0ZjgnKVxyXG4gICAgaWYgKHRleHQuY2hhckNvZGVBdCgwKSA9PT0gMHhmZWZmKSB0ZXh0ID0gdGV4dC5zbGljZSgxKVxyXG4gICAgcmV0dXJuIEpTT04ucGFyc2UodGV4dCkgYXMgVFxyXG4gIH0gY2F0Y2gge1xyXG4gICAgcmV0dXJuIGZhbGxiYWNrXHJcbiAgfVxyXG59XHJcblxyXG4vKipcclxuICogXHU1MTk5IEpTT04gXHU2NTg3XHU0RUY2XHVGRjA4VVRGLThcdTMwMDEyIFx1N0E3QVx1NjgzQ1x1N0YyOVx1OEZEQlx1MzAwMVx1NTE0OFx1NTE5OVx1NEUzNFx1NjVGNlx1NjU4N1x1NEVGNlx1NTE4RFx1NjUzOVx1NTQwRFx1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gZmlsZSBcdTY1ODdcdTRFRjZcdTdFRERcdTVCRjlcdThERUZcdTVGODRcdUZGMENcdTcyMzZcdTc2RUVcdTVGNTVcdTRGMUFcdTgxRUFcdTUyQThcdTUyMUJcdTVFRkFcdTMwMDJcclxuICogQHBhcmFtIHZhbHVlIFx1NEVGQlx1NjEwRlx1NTNFRlx1NUU4Rlx1NTIxN1x1NTMxNlx1NTAzQ1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiB3cml0ZUpzb24oZmlsZTogc3RyaW5nLCB2YWx1ZTogdW5rbm93bik6IHZvaWQge1xyXG4gIGVuc3VyZURpcihkaXJuYW1lKGZpbGUpKVxyXG4gIGNvbnN0IHRtcCA9IGAke2ZpbGV9LnRtcC0ke3Byb2Nlc3MucGlkfWBcclxuICB3cml0ZUZpbGVTeW5jKHRtcCwgSlNPTi5zdHJpbmdpZnkodmFsdWUsIG51bGwsIDIpLCAndXRmOCcpXHJcbiAgcmVuYW1lU3luYyh0bXAsIGZpbGUpXHJcbn1cclxuIiwgIi8vIEx1bWEgXHUwMEI3IFx1ODEzMVx1NjU0Rlx1RkYxQXRva2VuXHUzMDAxXHU1QkM2XHU3ODAxXHUzMDAxQ29va2llIFx1NEUwRFx1OEJCOFx1NTM5Rlx1NjgzN1x1NTFGQVx1NzNCMFx1NTcyOFx1NjVFNVx1NUZEN1x1NTQ4Q1x1OTc2Mlx1Njc3Rlx1NjNBNVx1NTNFM1x1OTFDQ1x1MzAwMlxyXG5cclxuLyoqIFx1NTZGQVx1NUI5QVx1ODlDNFx1NTIxOVx1RkYxQVx1NUUzOFx1ODlDMVx1NzY4NFx1MzAwQ1x1NzcwQlx1OEQ3N1x1Njc2NVx1NUMzMVx1NjYyRlx1NUJDNlx1OTRBNVx1MzAwRFx1NzY4NFx1NTE5OVx1NkNENVx1RkYwQ1x1NEUwMFx1NUY4Qlx1NjJCOVx1NjIxMCAqKipcdTMwMDIgKi9cclxuY29uc3QgUEFUVEVSTlM6IFJlYWRvbmx5QXJyYXk8cmVhZG9ubHkgW1JlZ0V4cCwgc3RyaW5nXT4gPSBbXHJcbiAgLy8gQXV0aG9yaXphdGlvbjogQmVhcmVyIHh4eFx1RkYwOFx1ODk4MVx1NTE0OFx1NEU4RVx1NEUwQlx1OTc2Mlx1NzY4NCBrZXk9dmFsdWVcdUZGMENcdTU0MjZcdTUyMTlcdTUzRUFcdTUyNjkgXCJCZWFyZXJcIiBcdTg4QUJcdTYyQjlcdTYzODlcdUZGMDlcclxuICBbLyhBdXRob3JpemF0aW9uW1wiJ10/XFxzKls6PV1cXHMqW1wiJ10/KSg/OkJlYXJlclxccyspP1tBLVphLXowLTkuX34rLz0tXXs4LH0vZ2ksICckMSoqKiddLFxyXG4gIC8vIGtleT12YWx1ZSAvIGtleTogdmFsdWVcclxuICBbXHJcbiAgICAvKCg/OmFjY2Vzc1tfLV0/dG9rZW58dG9rZW58cGFzc3dvcmR8cGFzc3dkfHB3ZHxzZWNyZXR8YXBpW18tXT9rZXl8Y29va2llfGF1dGhvcml6YXRpb24pW1wiJ10/XFxzKls6PV1cXHMqW1wiJ10/KShbXlxcc1wiJyw7Jl17NCx9KS9naSxcclxuICAgICckMSoqKicsXHJcbiAgXSxcclxuICAvLyBCZWFyZXIgeHh4XHJcbiAgWy8oQmVhcmVyXFxzKylbQS1aYS16MC05Ll9+Ky89LV17OCx9L2csICckMSoqKiddLFxyXG4gIC8vIHNrLSBcdTVGMDBcdTU5MzRcdTc2ODRcdTVCQzZcdTk0QTVcclxuICBbL1xcYnNrLVtBLVphLXowLTlfLV17MTYsfVxcYi9nLCAnc2stKioqJ10sXHJcbiAgLy8gVVJMIFx1NjdFNVx1OEJFMlx1NTNDMlx1NjU3MFx1OTFDQ1x1NzY4NCB0b2tlblxyXG4gIFsvKFs/Jl0oPzp0b2tlbnxhY2Nlc3NfdG9rZW58a2V5KT0pW14mXFxzXSsvZ2ksICckMSoqKiddLFxyXG5dXHJcblxyXG4vKiogXHU4RkQwXHU4ODRDXHU2NUY2XHU3NjdCXHU4QkIwXHU3Njg0XHU2NTRGXHU2MTFGXHU1MDNDXHVGRjA4XHU2QkQ0XHU1OTgyXHU1RjUzXHU1MjREIE9uZUJvdCB0b2tlblx1RkYwOVx1RkYxQVx1NTFGQVx1NzNCMFx1NUMzMVx1NjU3NFx1NkJCNVx1NjZGRlx1NjM2Mlx1MzAwMiAqL1xyXG5jb25zdCBrbm93biA9IG5ldyBTZXQ8c3RyaW5nPigpXHJcblxyXG4vKipcclxuICogXHU3NjdCXHU4QkIwXHU0RTAwXHU0RTJBXHU2NTRGXHU2MTFGXHU1MDNDXHVGRjBDXHU0RTRCXHU1NDBFXHU2MjQwXHU2NzA5XHU2NUU1XHU1RkQ3IC8gXHU2M0E1XHU1M0UzXHU2NTg3XHU2NzJDXHU5MUNDXHU1MUZBXHU3M0IwXHU1QjgzXHU5MEZEXHU0RjFBXHU4OEFCXHU2MkI5XHU2Mzg5XHUzMDAyXHJcbiAqIEBwYXJhbSB2YWx1ZSBcdTY1NEZcdTYxMUZcdTUwM0NcdUZGMUJcdTc3RURcdTRFOEUgNiBcdTVCNTdcdTdCMjZcdTc2ODRcdTRFMERcdTc2N0JcdThCQjBcdUZGMDhcdTU5MkFcdTVCQjlcdTY2MTNcdThCRUZcdTRGMjRcdTZCNjNcdTVFMzhcdTY1ODdcdTY3MkNcdUZGMDlcdTMwMDJcclxuICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gcmVnaXN0ZXJTZWNyZXQodmFsdWU6IHVua25vd24pOiB2b2lkIHtcclxuICBjb25zdCB0ZXh0ID0gU3RyaW5nKHZhbHVlID8/ICcnKVxyXG4gIGlmICh0ZXh0Lmxlbmd0aCA+PSA2KSBrbm93bi5hZGQodGV4dClcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NjI4QVx1NEUwMFx1NkJCNVx1NjU4N1x1NjcyQ1x1OTFDQ1x1NURGMlx1NzdFNVx1NzY4NFx1NjU0Rlx1NjExRlx1NTAzQ1x1MzAwMVx1NUUzOFx1ODlDMVx1NUJDNlx1OTRBNVx1NTE5OVx1NkNENVx1NTE2OFx1OTBFOFx1NjZGRlx1NjM2Mlx1NjIxMCAqKipcdTMwMDJcclxuICogQHBhcmFtIHRleHQgXHU1MzlGXHU1OUNCXHU2NTg3XHU2NzJDXHVGRjA4XHU0RUZCXHU2MTBGXHU3QzdCXHU1NzhCXHVGRjBDXHU1MTg1XHU5MEU4XHU4RjZDXHU1QjU3XHU3QjI2XHU0RTMyXHVGRjA5XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1ODEzMVx1NjU0Rlx1NTQwRVx1NzY4NFx1NjU4N1x1NjcyQ1x1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIHJlZGFjdCh0ZXh0OiB1bmtub3duKTogc3RyaW5nIHtcclxuICBsZXQgb3V0ID0gU3RyaW5nKHRleHQgPz8gJycpXHJcbiAgZm9yIChjb25zdCB2YWx1ZSBvZiBrbm93bikge1xyXG4gICAgaWYgKHZhbHVlICYmIG91dC5pbmNsdWRlcyh2YWx1ZSkpIG91dCA9IG91dC5zcGxpdCh2YWx1ZSkuam9pbignKioqJylcclxuICB9XHJcbiAgZm9yIChjb25zdCBbcmUsIHJlcF0gb2YgUEFUVEVSTlMpIG91dCA9IG91dC5yZXBsYWNlKHJlLCByZXApXHJcbiAgcmV0dXJuIG91dFxyXG59XHJcbiIsICIvLyBMdW1hIFx1MDBCNyBcdTYzQTdcdTUyMzZcdTk3NjJcdUZGMUFcdTkxNERcdTdGNkVcdTMwMDFTbm93THVtYSBcdThGREJcdTdBMEJcdTRFMEVcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTYzQTVcdTUxNjVcdTMwMDFcdTk3NjJcdTY3N0ZcdTcyQjZcdTYwMDFcdTMwMDJcclxuLy9cclxuLy8gXHUyNkEwIFFRIFx1N0Y1MVx1NTE3M1x1RkYwOE9uZUJvdFx1RkYwOVx1NzY4NFx1OEZERVx1NjNBNVx1OTAzQlx1OEY5MVx1NURGMlx1NzlGQlx1OTY2NFx1RkYwQ1x1N0I0OVx1Nzc0MFx1OTFDRFx1NTE5OVx1RkYxQVx1OEZEOVx1OTFDQ1x1NEUwRFx1NjMwMVx1NjcwOVx1NEVGQlx1NEY1NVx1OEZERVx1NjNBNVx1NzJCNlx1NjAwMVx1RkYwQ1xyXG4vLyAgIFx1NTNFQVx1NEZERFx1NzU1OVx1MzAwQ1x1OEJGQiBTbm93THVtYSBcdTkxNERcdTdGNkVcdTkxQ0NcdTc2ODRcdTU3MzBcdTU3NDBcdTMwMERcdThGRDlcdTRFMDBcdTRFMkFcdTgwRkRcdTUyOUJcdUZGMDhcdTc1MjhcdTY3NjVcdTUyMjRcdTY1QURcdTVCODNcdTY3MDlcdTZDQTFcdTY3MDlcdTU3MjhcdThERDFcdTMwMDFcdTdBRUZcdTUzRTNcdTU3MjhcdTU0RUFcdUZGMDlcdTMwMDJcclxuLy8gXHU1MjA2XHU1QzQyXHVGRjFBXHU4RkQ5XHU5MUNDXHU1M0VBXHU4QkE0XHUzMDBDXHU5MTREXHU3RjZFICsgU25vd0x1bWEgXHU3QkExXHU3NDA2XHU1NjY4ICsgXHU4NDNEXHU3NkQ4XHUzMDBEXHVGRjBDXHU0RTBEXHU4QkE0IEhUVFBcdUZGMDhyZXEvcmVzIFx1NTcyOCBob3N0L3JvdXRlcy50c1x1RkYwOVx1MzAwMVxyXG4vLyBcdTRFMERcdThCQTRcdTk3NjJcdTY3N0YgVUlcdUZGMENcdTYyNDBcdTRFRTVcdTgwRkRcdTgxMzFcdTc5QkIgd2ViU2VydmVyIFx1NTM1NVx1NzJFQ1x1NkQ0Qlx1OEJENVx1MzAwMlxyXG5cclxuaW1wb3J0IHsgc3Bhd24gfSBmcm9tICdub2RlOmNoaWxkX3Byb2Nlc3MnXHJcbmltcG9ydCB7IHJtU3luYyB9IGZyb20gJ25vZGU6ZnMnXHJcblxyXG5pbXBvcnQgeyBsb2FkQ29uZmlnLCBtZXJnZUNvbmZpZywgc2F2ZUNvbmZpZyB9IGZyb20gJy4uL2NvcmUvY29uZmlnLmpzJ1xyXG5pbXBvcnQgdHlwZSB7IEx1bWFDb25maWcgfSBmcm9tICcuLi9jb3JlL2NvbmZpZy5qcydcclxuaW1wb3J0IHR5cGUgeyBMb2dnZXIsIExvZ0VudHJ5IH0gZnJvbSAnLi4vY29yZS9sb2dnZXIuanMnXHJcbmltcG9ydCB7IHJlZ2lzdGVyU2VjcmV0IH0gZnJvbSAnLi4vY29yZS9yZWRhY3QuanMnXHJcbmltcG9ydCB7IGNvbmZpZ0ZpbGUsIGRhdGFEaXIsIGVuc3VyZURpciB9IGZyb20gJy4uL2NvcmUvc3RvcmUuanMnXHJcbmltcG9ydCB7IGNhbGxBY3Rpb24sIGZhaWxUZXh0IH0gZnJvbSAnLi4vb25lYm90L2FjdGlvbi5qcydcclxuaW1wb3J0IHsgZGV0ZWN0SW5zdGFsbCwgRE9XTkxPQURfUEFHRSwgcmVhZE9uZUJvdEVuZHBvaW50IH0gZnJvbSAnLi4vb25lYm90L3Nub3dsdW1hL2RldGVjdC5qcydcclxuaW1wb3J0IHR5cGUgeyBEZXRlY3RlZEVuZHBvaW50LCBJbnN0YWxsSW5mbyB9IGZyb20gJy4uL29uZWJvdC9zbm93bHVtYS9kZXRlY3QuanMnXHJcbmltcG9ydCB7IGNyZWF0ZVNub3dMdW1hTWFuYWdlciwgZGVzY3JpYmVQcm9jZXNzTGlzdEVycm9yIH0gZnJvbSAnLi4vb25lYm90L3Nub3dsdW1hL21hbmFnZXIuanMnXHJcbmltcG9ydCB0eXBlIHsgQXR0YWNoUmVzdWx0LCBTbm93THVtYU1hbmFnZXIgfSBmcm9tICcuLi9vbmVib3Qvc25vd2x1bWEvbWFuYWdlci5qcydcclxuaW1wb3J0IHR5cGUgeyBTbm93THVtYVByb2Nlc3MgfSBmcm9tICcuLi9vbmVib3Qvc25vd2x1bWEvd2VidWkuanMnXHJcblxyXG4vKiogXHU5NzYyXHU2NzdGIC9zdGF0dXMgXHU4RkQ0XHU1NkRFXHU3Njg0XHU1QjhDXHU2NTc0XHU1RkVCXHU3MTY3XHVGRjA4XHU1MjREXHU3QUVGIHNyYy9jbGllbnQvYXBpLnRzIFx1NzY4NCBTdGF0dXNQYXlsb2FkIFx1NEUwRVx1NkI2NFx1NUJGOVx1NUU5NFx1RkYwOVx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIFBhbmVsU3RhdHVzIHtcclxuICBvazogdHJ1ZVxyXG4gIGJvdFFROiBzdHJpbmdcclxuICAvKiogXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU3Njg0XHU2NjM1XHU3OUYwXHVGRjA4XHU0RUNFXHU4RkRCXHU3QTBCXHU1MjE3XHU4ODY4XHU5MUNDXHU4QkE0XHU1MjMwXHU3Njg0XHVGRjFCXHU4RkQ4XHU2Q0ExXHU4QkE0XHU1MjMwXHU1QzMxXHU2NjJGXHU3QTdBXHU0RTMyXHVGRjA5XHUzMDAyICovXHJcbiAgYm90Tmlja25hbWU6IHN0cmluZ1xyXG4gIHNub3dsdW1hOiB7XHJcbiAgICBkaXI6IHN0cmluZ1xyXG4gICAgaW5zdGFsbGVkOiBib29sZWFuXHJcbiAgICByZWFzb246IHN0cmluZ1xyXG4gICAgdmVyc2lvbjogc3RyaW5nXHJcbiAgICAvKiogU25vd0x1bWEgXHU5MTREXHU3RjZFXHU5MUNDXHU4QkZCXHU1MjMwXHU3Njg0IE9uZUJvdCBcdTU3MzBcdTU3NDBcdUZGMDhcdThCQ0FcdTY1QURcdTc1MjhcdUZGMUFcdTdBRUZcdTUzRTNcdTkxNERcdTU3MjhcdTU0RUFcdUZGMDlcdTMwMDIgKi9cclxuICAgIGVuZHBvaW50Rm91bmQ6IGJvb2xlYW5cclxuICAgIGh0dHBVcmw6IHN0cmluZ1xyXG4gICAgd3NVcmw6IHN0cmluZ1xyXG4gICAgLyoqIFx1NzNCMFx1NTcyOFx1NjcwOVx1NkNBMVx1NjcwOVx1NTcyOFx1OEZEMFx1ODg0Q1x1RkYwOFx1NjNBN1x1NTIzNlx1NTNGMFx1ODBGRFx1NTZERVx1OEJERFx1RkYwQ1x1NjIxNlx1N0FFRlx1NTNFM1x1NTcyOFx1NzZEMVx1NTQyQ1x1RkYwQ1x1NjIxNlx1NjNEMlx1NEVGNlx1NTQyRlx1NTJBOFx1NzY4NFx1OEZEQlx1N0EwQlx1OEZEOFx1NkQzQlx1Nzc0MFx1RkYwOVx1MzAwMiAqL1xyXG4gICAgcnVubmluZzogYm9vbGVhblxyXG4gICAgLyoqIFx1OTc2Mlx1Njc3Rlx1NTIxQVx1NzBCOVx1NEU4Nlx1MzAwQ1x1NTQyRlx1NTJBOFx1MzAwRFx1RkYwQ1x1OEZEOFx1NTcyOFx1N0I0OVx1N0VEM1x1Njc5Q1x1MzAwMiAqL1xyXG4gICAgc3RhcnRpbmc6IGJvb2xlYW5cclxuICAgIC8qKiBcdTZCQ0ZcdTZCMjFcdTU0MkZcdTUyQTggRFNIIFx1NjVGNlx1ODFFQVx1NTJBOFx1NTQyRlx1NTJBOFx1RkYwOFx1OTc2Mlx1Njc3Rlx1NUYwMFx1NTE3M1x1RkYwOVx1MzAwMiAqL1xyXG4gICAgYXV0b1N0YXJ0OiBib29sZWFuXHJcbiAgICAvKiogXHU2NjJGXHU0RTBEXHU2NjJGXHU2M0QyXHU0RUY2XHU4MUVBXHU1REYxXHU1NDJGXHU1MkE4XHU3Njg0XHU4RkQ5XHU0RTJBXHU4RkRCXHU3QTBCXHUzMDAyICovXHJcbiAgICBvd25zOiBib29sZWFuXHJcbiAgICAvKiogXHU2M0E3XHU1MjM2XHU1M0YwXHVGRjA4V2ViVUlcdUZGMDlcdThGRDlcdTRFMDBcdTRGQTdcdUZGMUFcdTk3NjJcdTY3N0ZcdTg5ODFcdTc1MjhcdTVCODNcdTUyMjRcdTY1QURcdTMwMENcdTgwRkRcdTRFMERcdTgwRkRcdTYzQTVcdTUxNjVcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTMwMERcdTMwMDIgKi9cclxuICAgIHdlYnVpOiB7XHJcbiAgICAgIC8qKiBcdTYzQTdcdTUyMzZcdTUzRjBcdTU3MzBcdTU3NDBcdTMwMDIgKi9cclxuICAgICAgdXJsOiBzdHJpbmdcclxuICAgICAgLyoqIFx1NjNEMlx1NEVGNlx1NjcwMFx1OEZEMVx1NEUwMFx1NkIyMVx1NURGMlx1NzdFNVx1NzY4NFx1NzY3Qlx1NUY1NVx1N0VEM1x1OEJCQVx1RkYwOFx1NEUwRFx1NTE4RFx1NzUyOFx1OEY2RVx1OEJFMlx1ODlFNlx1NTNEMVx1NzY3Qlx1NUY1NVx1RkYwOVx1MzAwMiAqL1xyXG4gICAgICBsb2dnZWRJbjogYm9vbGVhblxyXG4gICAgICAvKiogXHU3NjdCXHU1RjU1XHU0RTBEXHU0RTBBXHU2NUY2XHU3Njg0XHU0RTAwXHU1M0U1XHU0RUJBXHU4QkREXHUzMDAyICovXHJcbiAgICAgIG1lc3NhZ2U6IHN0cmluZ1xyXG4gICAgICAvKiogXHU3NjdCXHU1RjU1XHU3MkI2XHU2MDAxXHU1MjA2XHU3QzdCXHVGRjFBdW5rbm93biAvIHVuYXV0aG9yaXplZCAvIG11c3QtY2hhbmdlIC8gbG9ja2VkIC8gc3RhbGUgXHU3QjQ5XHUzMDAyICovXHJcbiAgICAgIGNvZGU6IHN0cmluZ1xyXG4gICAgICAvKiogXHU1QkM2XHU3ODAxXHU2NjJGXHU2M0QyXHU0RUY2XHU4MUVBXHU1MkE4XHU3NTFGXHU2MjEwXHU3Njg0XHVGRjA4XHU5NzYyXHU2NzdGXHU1M0VGXHU0RUU1XHU2NjNFXHU3OTNBXHVGRjA5XHUzMDAyICovXHJcbiAgICAgIHBhc3N3b3JkQXV0bzogYm9vbGVhblxyXG4gICAgfVxyXG4gICAgLyoqIFx1NjcwMFx1OEZEMVx1NEUwMFx1NkIyMVx1MzAwQ1x1NjNBNVx1NTE2NVx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1MzAwRFx1NzY4NFx1N0VEM1x1OEJCQVx1MzAwMiAqL1xyXG4gICAgYXR0YWNoOiBBdHRhY2hSZXN1bHRcclxuICB9XHJcbiAgY29uZmlnRmlsZTogc3RyaW5nXHJcbiAgZG93bmxvYWRQYWdlOiBzdHJpbmdcclxuICBsb2dzOiBMb2dFbnRyeVtdXHJcbn1cclxuXHJcbi8qKiBcdTYzQTdcdTUyMzZcdTk3NjJcdTVCRjlcdTU5MTZcdTY2QjRcdTk3MzJcdTc2ODRcdTUyQThcdTRGNUNcdUZGMUFcdThERUZcdTc1MzFcdTVDNDJcdTkwMTBcdTRFMkFcdThGNkNcdTUzRDFcdUZGMENcdTgxRUFcdThFQUJcdTRFMERcdTUwNUFcdTRFMUFcdTUyQTFcdTUyMjRcdTY1QURcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBMdW1hQ29udHJvbCB7XHJcbiAgLyoqIFx1NjNEMlx1NEVGNlx1ODhDNVx1OEY3RFx1NjVGNlx1OEMwM1x1NzUyOFx1RkYxQVx1NTJGRVx1NEU4Nlx1MzAwQ1x1ODFFQVx1NTJBOFx1NTQyRlx1NTJBOFx1MzAwRFx1NUMzMVx1NjI4QSBTbm93THVtYSBcdTYyQzlcdThENzdcdTY3NjVcdUZGMUJyZXNvbHZlIFx1NjVGNlx1ODFFQVx1NTJBOFx1NTQyRlx1NTJBOCAvIFx1ODFFQVx1NTJBOFx1NjNBNVx1NTE2NVx1NURGMlx1NUMzRFx1NTI5Qlx1NTA1QVx1OEZDN1x1MzAwMiAqL1xyXG4gIHN0YXJ0KCk6IFByb21pc2U8dm9pZD5cclxuICAvKiogXHU2M0QyXHU0RUY2XHU1Mzc4XHU4RjdEXHU2NUY2XHU4QzAzXHU3NTI4XHVGRjFBXHU1MDVDXHU2Mzg5XHU4MUVBXHU1REYxXHU1NDJGXHU1MkE4XHU3Njg0IFNub3dMdW1hXHUzMDAyICovXHJcbiAgc3RvcCgpOiB2b2lkXHJcbiAgLyoqIFx1NjJGQ1x1NEUwMFx1NEVGRFx1OTc2Mlx1Njc3Rlx1ODk4MVx1NzY4NFx1NUI4Q1x1NjU3NFx1NzJCNlx1NjAwMVx1MzAwMiAqL1xyXG4gIHN0YXR1cygpOiBQYW5lbFN0YXR1c1xyXG4gIC8qKiBcdThCRkJcdTVGNTNcdTUyNERcdTkxNERcdTdGNkVcdUZGMDhcdTk3NjJcdTY3N0YgR0VUIC9jb25maWdcdUZGMDlcdTMwMDIgKi9cclxuICBjb25maWcoKTogeyBvazogdHJ1ZTsgY29uZmlnOiBMdW1hQ29uZmlnOyBjb25maWdGaWxlOiBzdHJpbmcgfVxyXG4gIC8qKiBcdTU0MDhcdTVFNzZcdTVFNzZcdTRGRERcdTVCNThcdTk3NjJcdTY3N0ZcdTYzRDBcdTRFQTRcdTc2ODRcdTkxNERcdTdGNkVcdUZGMDhcdTk3NjJcdTY3N0YgUE9TVCAvY29uZmlnXHVGRjA5XHUzMDAyICovXHJcbiAgc2F2ZShwYXRjaDogdW5rbm93bik6IHsgb2s6IHRydWU7IGNvbmZpZzogTHVtYUNvbmZpZzsgc3RhdHVzOiBQYW5lbFN0YXR1cyB9XHJcbiAgLyoqIFx1NTNENlx1NjcwMFx1OEZEMVx1NjVFNVx1NUZEN1x1RkYwOFx1OTc2Mlx1Njc3RiBHRVQgL2xvZ3NcdUZGMDlcdTMwMDIgKi9cclxuICBsb2dzKGxpbWl0PzogbnVtYmVyKTogeyBvazogdHJ1ZTsgbG9nczogTG9nRW50cnlbXSB9XHJcbiAgLyoqIFx1NTcyOFx1N0NGQlx1N0VERlx1NjU4N1x1NEVGNlx1N0JBMVx1NzQwNlx1NTY2OFx1OTFDQ1x1NjI1M1x1NUYwMFx1NjVFNVx1NUZEN1x1NjU4N1x1NEVGNlx1NTkzOVx1RkYwOFx1OTc2Mlx1Njc3Rlx1MzAwQ1x1NjI1M1x1NUYwMFx1NjVFNVx1NUZEN1x1NjU4N1x1NEVGNlx1NTkzOVx1MzAwRFx1NjMwOVx1OTRBRVx1RkYwOVx1MzAwMiAqL1xyXG4gIG9wZW5Mb2dzRGlyKCk6IFByb21pc2U8eyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nIH0+XHJcbiAgLyoqIFx1NkUwNVx1N0E3QVx1NjNEMlx1NEVGNlx1NjU3MFx1NjM2RVx1RkYwOFx1OTE0RFx1N0Y2RSArIFx1NjVFNVx1NUZENyArIFx1NEYxQVx1OEJERFx1N0YxM1x1NUI1OFx1RkYwOVx1RkYwQ1x1OTc2Mlx1Njc3Rlx1MzAwQ1x1OEMwM1x1OEJENVx1MzAwRFx1NjMwOVx1OTRBRVx1NzUyOFx1MzAwMiAqL1xyXG4gIHJlc2V0KCk6IHsgb2s6IHRydWU7IGNvbmZpZzogTHVtYUNvbmZpZzsgc3RhdHVzOiBQYW5lbFN0YXR1cyB9XHJcbiAgLyoqIFx1NjgyMVx1OUE4Q1x1NjdEMFx1NEUyQVx1NzZFRVx1NUY1NVx1NjYyRlx1NEUwRFx1NjYyRlx1ODBGRFx1NzUyOFx1NzY4NCBTbm93THVtYVx1RkYwOFx1OTc2Mlx1Njc3Rlx1OEY5M1x1NTE2NVx1Njg0Nlx1OEZCOVx1NEUwQVx1NzY4NFx1NTM3M1x1NjVGNlx1NjhDMFx1NjdFNVx1RkYwQ1x1NEUwRFx1NTJBOFx1NURGMlx1NEZERFx1NUI1OFx1NzY4NFx1OTE0RFx1N0Y2RVx1RkYwOVx1MzAwMiAqL1xyXG4gIGNoZWNrRGlyKGRpcjogc3RyaW5nKTogeyBvazogdHJ1ZTsgaW5zdGFsbGVkOiBib29sZWFuOyByZWFzb246IHN0cmluZzsgdmVyc2lvbjogc3RyaW5nIH1cclxuICAvKiogXHU1NDJGXHU1MkE4IFNub3dMdW1hXHVGRjA4XHU5NzYyXHU2NzdGXHUzMDBDXHU1NDJGXHU1MkE4IFNub3dMdW1hXHUzMDBEXHU2MzA5XHU5NEFFXHVGRjA5XHUzMDAyICovXHJcbiAgc25vd2x1bWFTdGFydCgpOiBQcm9taXNlPHsgb2s6IGJvb2xlYW47IG1lc3NhZ2U6IHN0cmluZyB9PlxyXG4gIC8qKiBcdTUzRUFcdTdFRDlcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTZDRThcdTUxNjUgaG9va1x1RkYwOFx1OTc2Mlx1Njc3Rlx1MzAwQ1x1NjNBNVx1NTE2NVx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1MzAwRFx1NjMwOVx1OTRBRVx1RkYwOVx1MzAwMlx1NEYyMCBwaWQgXHU2NUY2XHU1M0VBXHU2Q0U4XHU1MTY1XHU4RkQ5XHU0RTAwXHU0RTJBXHU4RkRCXHU3QTBCXHUzMDAyICovXHJcbiAgc25vd2x1bWFBdHRhY2gocGlkPzogbnVtYmVyKTogUHJvbWlzZTx7IG9rOiBib29sZWFuOyBtZXNzYWdlOiBzdHJpbmcgfT5cclxuICAvKiogXHU2NEE0XHU5NTAwXHU2Q0U4XHU1MTY1XHUzMDAyICovXHJcbiAgc25vd2x1bWFVbmxvYWQocGlkPzogbnVtYmVyKTogUHJvbWlzZTx7IG9rOiBib29sZWFuOyBtZXNzYWdlOiBzdHJpbmcgfT5cclxuICAvKiogXHU4QkZCIFFRIFx1OEZEQlx1N0EwQlx1NTIxN1x1ODg2OFx1RkYwOFx1OTc2Mlx1Njc3Rlx1MzAwQ1x1NzcwQlx1NzcwQlx1NjcwOVx1NTRFQVx1NEU5QiBRUSBcdThGREJcdTdBMEJcdTMwMERcdUZGMDlcdTMwMDIgKi9cclxuICBzbm93bHVtYVByb2Nlc3NlcygpOiBQcm9taXNlPHsgb2s6IGJvb2xlYW47IG1lc3NhZ2U/OiBzdHJpbmc7IGxpc3Q6IFNub3dMdW1hUHJvY2Vzc1tdIH0+XHJcbiAgLyoqIFx1OEJBOVx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1N0VEOVx1N0JBMVx1NzQwNlx1NTQ1OFx1NTNEMVx1NEUwMFx1Njc2MVx1ODFFQVx1NkQ0Qlx1NkQ4OFx1NjA2Rlx1RkYwOFx1NTQxMVx1NUJGQ1x1N0IyQyA1IFx1NkI2NVx1RkYwOVx1MzAwMiAqL1xyXG4gIHNub3dsdW1hVGVzdFNlbmQoKTogUHJvbWlzZTx7IG9rOiBib29sZWFuOyBtZXNzYWdlOiBzdHJpbmcgfT5cclxuICAvKiogXHU5MUNEXHU3RjZFIFNub3dMdW1hIFx1NjNBN1x1NTIzNlx1NTNGMFx1NUJDNlx1NzgwMVx1RkYwOFx1NEU0Qlx1NTI0RFx1NjI0Qlx1NTJBOFx1OEJCRVx1OEZDN1x1NUJDNlx1NzgwMVx1MzAwMVx1NjNEMlx1NEVGNlx1NzY3Qlx1NEUwRFx1NEUwQVx1NjVGNlx1NzUyOFx1RkYwOVx1MzAwMiAqL1xyXG4gIHNub3dsdW1hUmVzZXRQYXNzd29yZCgpOiBQcm9taXNlPHsgb2s6IGJvb2xlYW47IG1lc3NhZ2U6IHN0cmluZyB9PlxyXG4gIC8qKiBcdTczQjBcdTU3MjhcdTVCNThcdTc2ODRcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQzZcdTc4MDFcdUZGMDhcdTk3NjJcdTY3N0ZcdTMwMENcdTY2M0VcdTc5M0FcdTVCQzZcdTc4MDFcdTMwMERcdUZGMENcdTUzRUFcdTU3MjhcdTY3MkNcdTY3M0FcdTk3NjJcdTY3N0ZcdTkxQ0NcdTc3MEJcdUZGMDlcdTMwMDIgKi9cclxuICBzbm93bHVtYVBhc3N3b3JkKCk6IHsgb2s6IHRydWU7IHBhc3N3b3JkOiBzdHJpbmc7IGF1dG86IGJvb2xlYW4gfVxyXG4gIC8qKiBcdTczQjBcdThCRkIgT25lQm90IFx1N0Y1MVx1NTE3M1x1NTczMFx1NTc0MFx1RkYwOFx1NTZERVx1ODg2NVx1NkJDRlx1NkIyMVx1OTBGRFx1NTNENlx1NjcwMFx1NjVCMFx1OTE0RFx1N0Y2RVx1RkYwQ1x1NjUzOVx1N0FFRlx1NTNFM1x1NTQwRVx1NEUwQlx1NEUwMFx1OEY2RVx1ODFFQVx1NTJBOFx1NzUxRlx1NjU0OFx1RkYwOVx1MzAwMiAqL1xyXG4gIGVuZHBvaW50KCk6IERldGVjdGVkRW5kcG9pbnRcclxufVxyXG5cclxuLyoqIFx1ODFFQVx1NTJBOFx1NjNBNVx1NTE2NVx1NzY4NFx1OTFDRFx1OEJENVx1N0E5N1x1NTNFM1x1NEUwRVx1OTVGNFx1OTY5NFx1RkYwOFx1NkJFQlx1NzlEMlx1RkYwOVx1RkYxQVFRIFx1NzY3Qlx1NUY1NVx1NjE2Mlx1NjVGNlx1NTkxQVx1N0I0OVx1NEUwMFx1NEYxQVx1NTEzRlx1RkYwQ1x1OEQ4NVx1NjVGNlx1NUMzMVx1NjUzRVx1NUYwM1x1MzAwMiAqL1xyXG5jb25zdCBBVVRPX0FUVEFDSF9XSU5ET1cgPSA2MDAwMFxyXG5jb25zdCBBVVRPX0FUVEFDSF9JTlRFUlZBTCA9IDEwMDAwXHJcblxyXG4vKiogXHU2QkNGXHU0RTJBXHU1QjU3XHU2QkI1XHU1NzI4XHU2NUU1XHU1RkQ3XHU5MUNDXHU3Njg0XHU1QzU1XHU3OTNBXHU1NDBEXHVGRjFBXHU5NTJFXHU2NjJGXHU2MkNEXHU1RTczXHU1NDBFXHU3Njg0XHU4REVGXHU1Rjg0XHVGRjBDXHU1MDNDXHU2NjJGXHU3RUQ5XHU0RTNCXHU0RUJBXHU3NzBCXHU3Njg0XHU1NDBEXHU1QjU3XHUzMDAyICovXHJcbmNvbnN0IENPTkZJR19MQUJFTFM6IFJlY29yZDxzdHJpbmcsIHN0cmluZz4gPSB7XHJcbiAgYm90UVE6ICdcdTUyQTlcdTYyNEIgUVEgXHU1M0Y3JyxcclxuICB1c2VyUVE6ICdcdTdCQTFcdTc0MDZcdTU0NTggUVEgXHU1M0Y3JyxcclxuICBhdXRvQXR0YWNoOiAnXHU4MUVBXHU1MkE4XHU2M0E1XHU1MTY1JyxcclxuICAnc25vd2x1bWEuZGlyJzogJ1Nub3dMdW1hIFx1NzZFRVx1NUY1NScsXHJcbiAgJ3Nub3dsdW1hLmF1dG9TdGFydCc6ICdcdTgxRUFcdTUyQThcdTU0MkZcdTUyQTgnLFxyXG4gICdzbm93bHVtYS53ZWJ1aVBvcnQnOiAnXHU2M0E3XHU1MjM2XHU1M0YwXHU3QUVGXHU1M0UzJyxcclxuICAnc25vd2x1bWEud2VidWlQYXNzd29yZCc6ICdcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQzZcdTc4MDEnLFxyXG4gICdzbm93bHVtYS5wYXNzd29yZEF1dG8nOiAnXHU1QkM2XHU3ODAxXHU4MUVBXHU1MkE4XHU3NTFGXHU2MjEwXHU2ODA3XHU4QkIwJyxcclxufVxyXG5cclxuLyoqIFx1OTE0RFx1N0Y2RVx1NTAzQ1x1NTcyOFx1NjVFNVx1NUZEN1x1OTFDQ1x1NzY4NFx1NUY2Mlx1NjAwMVx1RkYwOFx1NTM5Rlx1NTlDQlx1N0M3Qlx1NTc4Qlx1NTM3M1x1NTNFRlx1RkYwQ1x1NkJENFx1OEY4M1x1NzUyOFx1NEUyNVx1NjgzQ1x1NzZGOFx1N0I0OVx1RkYwOVx1MzAwMiAqL1xyXG50eXBlIENvbmZpZ1ZhbHVlID0gc3RyaW5nIHwgbnVtYmVyIHwgYm9vbGVhblxyXG5cclxuLyoqXHJcbiAqIFx1NjI4QVx1OTE0RFx1N0Y2RVx1NjJDRFx1NUU3M1x1NjIxMFx1MzAwQ1x1NUI1N1x1NkJCNVx1OERFRlx1NUY4NCBcdTIxOTIgXHU1MDNDXHUzMDBEXHVGRjBDXHU2NUI5XHU0RkJGXHU5MDEwXHU5ODc5XHU2QkQ0XHU4RjgzXHUzMDAyXHJcbiAqIEBwYXJhbSBjZmcgXHU1QjhDXHU2NTc0XHU5MTREXHU3RjZFXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NUI1N1x1NkJCNVx1OERFRlx1NUY4NFx1NEUwRVx1NUJGOVx1NUU5NFx1NzY4NFx1NTM5Rlx1NTlDQlx1NTAzQ1x1MzAwMlxyXG4gKi9cclxuZnVuY3Rpb24gZmxhdHRlbkNvbmZpZyhjZmc6IEx1bWFDb25maWcpOiBBcnJheTxbc3RyaW5nLCBDb25maWdWYWx1ZV0+IHtcclxuICByZXR1cm4gW1xyXG4gICAgWydib3RRUScsIGNmZy5ib3RRUV0sXHJcbiAgICBbJ3VzZXJRUScsIGNmZy51c2VyUVFdLFxyXG4gICAgWydhdXRvQXR0YWNoJywgY2ZnLmF1dG9BdHRhY2hdLFxyXG4gICAgWydzbm93bHVtYS5kaXInLCBjZmcuc25vd2x1bWEuZGlyXSxcclxuICAgIFsnc25vd2x1bWEuYXV0b1N0YXJ0JywgY2ZnLnNub3dsdW1hLmF1dG9TdGFydF0sXHJcbiAgICBbJ3Nub3dsdW1hLndlYnVpUG9ydCcsIGNmZy5zbm93bHVtYS53ZWJ1aVBvcnRdLFxyXG4gICAgWydzbm93bHVtYS53ZWJ1aVBhc3N3b3JkJywgY2ZnLnNub3dsdW1hLndlYnVpUGFzc3dvcmRdLFxyXG4gICAgWydzbm93bHVtYS5wYXNzd29yZEF1dG8nLCBjZmcuc25vd2x1bWEucGFzc3dvcmRBdXRvXSxcclxuICBdXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTYyOEFcdTkxNERcdTdGNkVcdTUwM0NcdThGNkNcdTYyMTBcdTY1RTVcdTVGRDdcdTkxQ0NcdTU5N0RcdThCRkJcdTc2ODRcdTY1ODdcdTY3MkNcdUZGMUFcdTdBN0FcdTRFMzJcdTY2M0VcdTc5M0EgKFx1N0E3QSlcdUZGMENcdTVCNTdcdTdCMjZcdTRFMzJcdTVFMjZcdTVGMTVcdTUzRjdcdTMwMDJcclxuICogQHBhcmFtIHZhbHVlIFx1OTE0RFx1N0Y2RVx1NTAzQ1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTVDNTVcdTc5M0FcdTY1ODdcdTY3MkNcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIGZvcm1hdENvbmZpZ1ZhbHVlKHZhbHVlOiBDb25maWdWYWx1ZSB8IHVuZGVmaW5lZCk6IHN0cmluZyB7XHJcbiAgaWYgKHZhbHVlID09PSB1bmRlZmluZWQpIHJldHVybiAnKFx1NjVFMCknXHJcbiAgaWYgKHR5cGVvZiB2YWx1ZSA9PT0gJ3N0cmluZycpIHJldHVybiB2YWx1ZSA/IEpTT04uc3RyaW5naWZ5KHZhbHVlKSA6ICcoXHU3QTdBKSdcclxuICByZXR1cm4gU3RyaW5nKHZhbHVlKVxyXG59XHJcblxyXG4vKipcclxuICogXHU3NTFGXHU2MjEwXHU5MTREXHU3RjZFXHU1M0Q4XHU2NkY0XHU4QkY0XHU2NjBFXHVGRjFBXHU1M0VBXHU1MjE3XHU1MUZBXHU1MjREXHU1NDBFXHU0RTBEXHU1NDBDXHU3Njg0XHU1QjU3XHU2QkI1XHVGRjBDXHU1RTc2XHU1RTI2XHU0RTBBXHU2NUU3XHU1MDNDXHU1NDhDXHU2NUIwXHU1MDNDXHUzMDAyXHJcbiAqIFx1NjNBN1x1NTIzNlx1NTNGMFx1NUJDNlx1NzgwMVx1NEUwRFx1NjI1M1x1NTM3MFx1NjYwRVx1NjU4N1x1RkYwOFx1NjVCMFx1NjVFN1x1NTAzQ1x1OTBGRFx1NEUwRFx1NTFGQVx1NzNCMFx1RkYwOVx1RkYwQ1x1NTNFQVx1OEJGNFx1NUI4M1x1NjcwOVx1NkNBMVx1NjcwOVx1ODhBQlx1NjUzOVx1NTJBOFx1MzAwMlxyXG4gKiBAcGFyYW0gYmVmb3JlIFx1NEZERFx1NUI1OFx1NTI0RFx1NzY4NFx1OTE0RFx1N0Y2RVx1MzAwMlxyXG4gKiBAcGFyYW0gYWZ0ZXIgXHU0RkREXHU1QjU4XHU1NDBFXHU3Njg0XHU5MTREXHU3RjZFXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NUY2Mlx1NTk4MiBgXHU1MkE5XHU2MjRCIFFRIFx1NTNGNzogXCIxMTFcIiBcdTIxOTIgXCIyMjJcIlx1RkYxQlx1NjNBN1x1NTIzNlx1NTNGMFx1N0FFRlx1NTNFMzogNTA5OSBcdTIxOTIgNjAwMGBcdUZGMUJcdTY1RTBcdTUzRDhcdTUzMTZcdTY1RjZcdThGRDRcdTU2REVcdTdBN0FcdTRFMzJcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIGRlc2NyaWJlQ29uZmlnQ2hhbmdlcyhiZWZvcmU6IEx1bWFDb25maWcsIGFmdGVyOiBMdW1hQ29uZmlnKTogc3RyaW5nIHtcclxuICBjb25zdCBwcmV2ID0gbmV3IE1hcChmbGF0dGVuQ29uZmlnKGJlZm9yZSkpXHJcbiAgY29uc3QgcGFydHM6IHN0cmluZ1tdID0gW11cclxuICBmb3IgKGNvbnN0IFtrZXksIHZhbHVlXSBvZiBmbGF0dGVuQ29uZmlnKGFmdGVyKSkge1xyXG4gICAgY29uc3Qgb2xkVmFsdWUgPSBwcmV2LmdldChrZXkpXHJcbiAgICBpZiAob2xkVmFsdWUgPT09IHZhbHVlKSBjb250aW51ZVxyXG4gICAgY29uc3QgbGFiZWwgPSBDT05GSUdfTEFCRUxTW2tleV0gPz8ga2V5XHJcbiAgICBpZiAoa2V5ID09PSAnc25vd2x1bWEud2VidWlQYXNzd29yZCcpIHtcclxuICAgICAgcGFydHMucHVzaChgJHtsYWJlbH06IChcdTVERjJcdTY1MzlcdTUyQThcdUZGMENcdTRFMERcdTYyNTNcdTUzNzApYClcclxuICAgICAgY29udGludWVcclxuICAgIH1cclxuICAgIHBhcnRzLnB1c2goYCR7bGFiZWx9OiAke2Zvcm1hdENvbmZpZ1ZhbHVlKG9sZFZhbHVlKX0gXHUyMTkyICR7Zm9ybWF0Q29uZmlnVmFsdWUodmFsdWUpfWApXHJcbiAgfVxyXG4gIHJldHVybiBwYXJ0cy5qb2luKCdcdUZGMUInKVxyXG59XHJcblxyXG4vKipcclxuICogXHU1MjFCXHU1RUZBXHU2M0E3XHU1MjM2XHU5NzYyXHUzMDAyXHJcbiAqIEBwYXJhbSBsb2dnZXIgXHU2M0QyXHU0RUY2XHU2NUU1XHU1RkQ3XHU1NjY4XHVGRjA4XHU1MTg1XHU5MEU4XHU2MzA5XHU1MzNBXHU1N0RGXHU1M0Q2IGNvcmUgLyBzbm93bHVtYSBcdTRFMjRcdTRFMkFcdTUxRkFcdTUzRTNcdUZGMDlcdTMwMDJcclxuICogQHJldHVybnMgXHU2M0E3XHU1MjM2XHU5NzYyXHU1QjlFXHU0RjhCXHVGRjBDXHU3MkI2XHU2MDAxXHU1MTY4XHU5MEU4XHU1QzAxXHU4OEM1XHU1NzI4XHU5NUVEXHU1MzA1XHU5MUNDXHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gY3JlYXRlQ29udHJvbChsb2dnZXI6IExvZ2dlcik6IEx1bWFDb250cm9sIHtcclxuICBjb25zdCBsb2cgPSBsb2dnZXIuY2hpbGQoJ2NvcmUnKVxyXG5cclxuICBsZXQgY2ZnOiBMdW1hQ29uZmlnID0gbG9hZENvbmZpZygpXHJcbiAgLyoqIFx1N0YxM1x1NUI1OFx1NEUwQVx1NEUwMFx1NkIyMVx1NjNBMlx1NkQ0Qlx1NTIzMFx1NzY4NFx1MzAwQ1Nub3dMdW1hIFx1NTcyOFx1OEZEMFx1ODg0Q1x1MzAwRFx1RkYwOFx1OTc2Mlx1Njc3Rlx1NzJCNlx1NjAwMVx1NjYyRlx1NTQwQ1x1NkI2NVx1NjJGQ1x1NzY4NFx1RkYwQ1x1NjNBMlx1NkQ0Qlx1NTcyOFx1NTQwRVx1NTNGMFx1NTIzN1x1NjVCMFx1RkYwOVx1MzAwMiAqL1xyXG4gIGxldCBzbm93bHVtYVJ1bm5pbmcgPSBmYWxzZVxyXG4gIC8qKiBcdTZCNjNcdTU3MjhcdTYzQTJcdTZENEJcdTRFMkRcdUZGMUFcdTU0MENcdTY1RjZcdTY3NjVcdTUxRTBcdTRFMkEgL3N0YXR1cyBcdTUzRUFcdTYzQTJcdTRFMDBcdTZCMjFcdTMwMDIgKi9cclxuICBsZXQgcHJvYmluZ1Nub3dMdW1hID0gZmFsc2VcclxuXHJcbiAgLyoqXHJcbiAgICogXHU3NjdCXHU4QkIwXHU1RjUzXHU1MjREXHU5MTREXHU3RjZFXHU5MUNDXHU3Njg0XHU2MjQwXHU2NzA5XHU2NTRGXHU2MTFGXHU1MDNDXHVGRjA4XHU2M0E3XHU1MjM2XHU1M0YwXHU1QkM2XHU3ODAxXHVGRjA5XHVGRjBDXHU0RkREXHU4QkMxXHU2NUU1XHU1RkQ3XHU5MUNDXHU1MUZBXHU3M0IwXHU1QzMxXHU4OEFCXHU2MkI5XHU2Mzg5XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gc3luY1NlY3JldHMoKTogdm9pZCB7XHJcbiAgICByZWdpc3RlclNlY3JldChjZmcuc25vd2x1bWEud2VidWlQYXNzd29yZClcclxuICB9XHJcblxyXG4gIHN5bmNTZWNyZXRzKClcclxuXHJcbiAgLyoqXHJcbiAgICogXHU0RUNFIFNub3dMdW1hIFx1NzY4NFx1OTE0RFx1N0Y2RVx1OTFDQ1x1OEJGQiBPbmVCb3QgXHU1NzMwXHU1NzQwXHVGRjA4XHU1M0VBXHU3QkExXHU4QkZCXHVGRjBDXHU0RTBEXHU4RkRFXHU2M0E1XHVGRjA5XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2OEMwXHU2RDRCXHU3RUQzXHU2NzlDXHVGRjFCXHU2Q0ExXHU1ODZCXHU3NkVFXHU1RjU1XHU2NUY2IGZvdW5kPWZhbHNlXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gc25vd2x1bWFFbmRwb2ludCgpOiBEZXRlY3RlZEVuZHBvaW50IHtcclxuICAgIGlmICghY2ZnLnNub3dsdW1hLmRpcikgcmV0dXJuIHsgaHR0cFVybDogJycsIHdzVXJsOiAnJywgaHR0cFRva2VuOiAnJywgd3NUb2tlbjogJycsIGZvdW5kOiBmYWxzZSB9XHJcbiAgICByZXR1cm4gcmVhZE9uZUJvdEVuZHBvaW50KGNmZy5zbm93bHVtYS5kaXIsIGNmZy5ib3RRUSlcclxuICB9XHJcblxyXG4gIGNvbnN0IHNub3dsdW1hOiBTbm93THVtYU1hbmFnZXIgPSBjcmVhdGVTbm93THVtYU1hbmFnZXIoe1xyXG4gICAgZGlyOiAoKSA9PiBjZmcuc25vd2x1bWEuZGlyLFxyXG4gICAgcG9ydDogKCkgPT4gY2ZnLnNub3dsdW1hLndlYnVpUG9ydCxcclxuICAgIHBhc3N3b3JkOiAoKSA9PiBjZmcuc25vd2x1bWEud2VidWlQYXNzd29yZCxcclxuICAgIGJvdFFROiAoKSA9PiBjZmcuYm90UVEsXHJcbiAgICBlbmRwb2ludDogKCkgPT4gc25vd2x1bWFFbmRwb2ludCgpLFxyXG4gICAgLy8gXHU2M0E3XHU1MjM2XHU1M0YwXHU1QkM2XHU3ODAxXHU3NTMxXHU2M0QyXHU0RUY2XHU4MUVBXHU1MkE4XHU3NTFGXHU2MjEwXHU1RTc2XHU0RkREXHU1QjU4XHVGRjBDXHU0RTNCXHU0RUJBXHU0RTBEXHU3NTI4XHU3QkExXHJcbiAgICBzYXZlUGFzc3dvcmQ6IChwdzogc3RyaW5nLCBhdXRvOiBib29sZWFuKTogdm9pZCA9PiB7XHJcbiAgICAgIGNmZyA9IHNhdmVDb25maWcoeyAuLi5jZmcsIHNub3dsdW1hOiB7IC4uLmNmZy5zbm93bHVtYSwgd2VidWlQYXNzd29yZDogcHcsIHBhc3N3b3JkQXV0bzogYXV0byB9IH0pXHJcbiAgICAgIHN5bmNTZWNyZXRzKClcclxuICAgIH0sXHJcbiAgICBsb2c6IGxvZ2dlci5jaGlsZCgnc25vd2x1bWEnKSxcclxuICB9KVxyXG5cclxuICAvKipcclxuICAgKiBcdTU0MEVcdTUzRjBcdTUyMzdcdTY1QjBcdTMwMENTbm93THVtYSBcdTU3MjhcdThGRDBcdTg4NENcdTMwMERcdTc2ODRcdTdGMTNcdTVCNThcdUZGMDgvc3RhdHVzIFx1NkJDRiAyIFx1NzlEMlx1NEYxQVx1OEMwM1x1NEUwMFx1NkIyMVx1RkYwQ1x1OEZEOVx1OTFDQ1x1NEUwRFx1OTYzQlx1NTg1RVx1NUI4M1x1RkYwOVx1MzAwMlxyXG4gICAqIFx1OTg3QVx1NEZCRlx1OEJBOVx1MzAwQ1FRIFx1NURGMlx1NjNBNVx1NTE2NVx1MzAwRFx1OERERlx1NEUwQVx1NzcxRlx1NUI5RVx1NzJCNlx1NjAwMVx1RkYxQVNub3dMdW1hIFx1NTA1Q1x1NEU4Nlx1MzAwMVFRIFx1NTE3M1x1NEU4Nlx1OTBGRFx1N0I5N1x1NjcyQVx1NjNBNVx1NTE2NVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NTIzN1x1NjVCMFx1NTQwRVx1NzY4NFx1N0VEM1x1Njc5Q1x1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIHJlZnJlc2hTbm93THVtYVJ1bm5pbmcoKTogUHJvbWlzZTxib29sZWFuPiB7XHJcbiAgICBpZiAocHJvYmluZ1Nub3dMdW1hKSByZXR1cm4gc25vd2x1bWFSdW5uaW5nXHJcbiAgICBwcm9iaW5nU25vd0x1bWEgPSB0cnVlXHJcbiAgICB0cnkge1xyXG4gICAgICAvLyBcdTYzRDJcdTRFRjZcdTY1NzBcdTYzNkVcdTg4QUJcdTZFMDVcdThGQzdcdTMwMDFTbm93THVtYSBcdThGRDhcdTc1NTlcdTc3NDBcdTY1RTdcdTUxRURcdTYzNkVcdTY1RjZcdUZGMENcdTUxNDhcdTYyOEFcdTU5MzFcdTY1NDhcdTc2ODRcdTVCQzZcdTc4MDFcdTgxRUFcdTYxMDhcdTYzODlcdUZGMENcdTU0MjZcdTUyMTlcdTRGMUFcdTRFMDBcdTc2RjRcdTc2N0JcdTVGNTVcdTRFMERcdTRFMEFcclxuICAgICAgaWYgKGNmZy5zbm93bHVtYS5kaXIpIGF3YWl0IHNub3dsdW1hLmhlYWxNaXNzaW5nUGFzc3dvcmQoKVxyXG4gICAgICBzbm93bHVtYVJ1bm5pbmcgPSBhd2FpdCBzbm93bHVtYS5ydW5uaW5nKClcclxuICAgIH0gY2F0Y2gge1xyXG4gICAgICBzbm93bHVtYVJ1bm5pbmcgPSBmYWxzZVxyXG4gICAgfSBmaW5hbGx5IHtcclxuICAgICAgcHJvYmluZ1Nub3dMdW1hID0gZmFsc2VcclxuICAgIH1cclxuICAgIHRyeSB7XHJcbiAgICAgIGF3YWl0IHNub3dsdW1hLnJlY29uY2lsZUF0dGFjaChzbm93bHVtYVJ1bm5pbmcpXHJcbiAgICB9IGNhdGNoIHtcclxuICAgICAgLy8gXHU1QkY5XHU4RDI2XHU1OTMxXHU4RDI1XHU0RTBEXHU1RjcxXHU1NENEXHU3MkI2XHU2MDAxXHU2NzJDXHU4RUFCXHVGRjBDXHU0RTBCXHU0RTAwXHU4RjZFXHU1MThEXHU1QkY5XHJcbiAgICB9XHJcbiAgICByZXR1cm4gc25vd2x1bWFSdW5uaW5nXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTYzRDJcdTRFRjZcdTg4QzVcdThGN0RcdTY1RjZcdTU5ODJcdTY3OUNcdTUyRkVcdTRFODZcdTMwMENcdTgxRUFcdTUyQThcdTU0MkZcdTUyQThcdTMwMERcdUZGMUFcdTYyOEEgU25vd0x1bWEgXHU2MkM5XHU4RDc3XHU2NzY1XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICovXHJcbiAgYXN5bmMgZnVuY3Rpb24gYXV0b1N0YXJ0U25vd0x1bWEoKTogUHJvbWlzZTx2b2lkPiB7XHJcbiAgICBjb25zdCBpbnN0ID0gZGV0ZWN0SW5zdGFsbChjZmcuc25vd2x1bWEuZGlyKVxyXG4gICAgaWYgKCFpbnN0Lmluc3RhbGxlZCkge1xyXG4gICAgICBsb2cuaW5mbyhgXHU2Q0ExXHU4MUVBXHU1MkE4XHU1NDJGXHU1MkE4IFNub3dMdW1hXHVGRjFBJHtpbnN0LnJlYXNvbn1gKVxyXG4gICAgICByZXR1cm5cclxuICAgIH1cclxuICAgIGlmIChhd2FpdCBzbm93bHVtYS5ydW5uaW5nKCkpIHtcclxuICAgICAgc25vd2x1bWFSdW5uaW5nID0gdHJ1ZVxyXG4gICAgICBsb2cuaW5mbygnU25vd0x1bWEgXHU1REYyXHU3RUNGXHU1NzI4XHU4RkQwXHU4ODRDJylcclxuICAgICAgcmV0dXJuXHJcbiAgICB9XHJcbiAgICBjb25zdCByZXN1bHQgPSBhd2FpdCBzbm93bHVtYS5zdGFydCgpXHJcbiAgICBzbm93bHVtYVJ1bm5pbmcgPSByZXN1bHQub2tcclxuICAgIGxvZy5pbmZvKGBcdTgxRUFcdTUyQThcdTU0MkZcdTUyQTggU25vd0x1bWFcdUZGMUEke3Jlc3VsdC5tZXNzYWdlfWApXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTYzRDJcdTRFRjZcdTg4QzVcdThGN0RcdTY1RjZcdTU5ODJcdTY3OUNcdTUyRkVcdTRFODZcdTMwMENcdTgxRUFcdTUyQThcdTYzQTVcdTUxNjVcdTMwMERcdUZGMUFcdTYzMDlcdTVERjJcdTRGRERcdTVCNThcdTc2ODRcdTUyQTlcdTYyNEJcdTUzRjdcdTZDRThcdTUxNjVcdUZGMENcdTk2NTBcdTY1RjZcdTkxQ0RcdThCRDVcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICAgKi9cclxuICBhc3luYyBmdW5jdGlvbiBhdXRvQXR0YWNoQm90KCk6IFByb21pc2U8dm9pZD4ge1xyXG4gICAgaWYgKCFjZmcuYm90UVEpIHtcclxuICAgICAgbG9nLmluZm8oJ1x1NkNBMVx1ODFFQVx1NTJBOFx1NjNBNVx1NTE2NVx1RkYxQVx1OEZEOFx1NkNBMVx1NTg2Qlx1NTJBOVx1NjI0QiBRUSBcdTUzRjcnKVxyXG4gICAgICByZXR1cm5cclxuICAgIH1cclxuICAgIGlmICghKGF3YWl0IHNub3dsdW1hLnJ1bm5pbmcoKSkpIHtcclxuICAgICAgbG9nLmluZm8oJ1x1NkNBMVx1ODFFQVx1NTJBOFx1NjNBNVx1NTE2NVx1RkYxQVNub3dMdW1hIFx1NkNBMVx1NTcyOFx1OEZEMFx1ODg0QycpXHJcbiAgICAgIHJldHVyblxyXG4gICAgfVxyXG4gICAgY29uc3QgZGVhZGxpbmUgPSBEYXRlLm5vdygpICsgQVVUT19BVFRBQ0hfV0lORE9XXHJcbiAgICBmb3IgKDs7KSB7XHJcbiAgICAgIGNvbnN0IHJlc3VsdCA9IGF3YWl0IHNub3dsdW1hLmF0dGFjaEJvdCgpXHJcbiAgICAgIGlmIChyZXN1bHQub2spIHJldHVyblxyXG4gICAgICBpZiAoRGF0ZS5ub3coKSA+PSBkZWFkbGluZSkgcmV0dXJuXHJcbiAgICAgIGF3YWl0IG5ldyBQcm9taXNlKChyZXNvbHZlKSA9PiBzZXRUaW1lb3V0KHJlc29sdmUsIEFVVE9fQVRUQUNIX0lOVEVSVkFMKSlcclxuICAgIH1cclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NjJGQ1x1NEUwMFx1NEVGRFx1OTc2Mlx1Njc3Rlx1ODk4MVx1NzY4NFx1NUI4Q1x1NjU3NFx1NzJCNlx1NjAwMVx1RkYwOFx1OTc2Mlx1Njc3Rlx1NkJDRiAyIFx1NzlEMlx1OEY2RVx1OEJFMlx1NEUwMFx1NkIyMVx1RkYwOVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NzJCNlx1NjAwMVx1NUJGOVx1OEM2MVx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIHN0YXR1cygpOiBQYW5lbFN0YXR1cyB7XHJcbiAgICBjb25zdCBpbnN0OiBJbnN0YWxsSW5mbyA9IGRldGVjdEluc3RhbGwoY2ZnLnNub3dsdW1hLmRpcilcclxuICAgIGNvbnN0IGF1dG8gPSBzbm93bHVtYUVuZHBvaW50KClcclxuICAgIGNvbnN0IHdlYnVpU3RhdGUgPSBzbm93bHVtYS5sb2dpblN0YXRlKClcclxuICAgIC8vIFx1NTNFQVx1NTcyOFx1NTQwRVx1NTNGMFx1NjNBMlx1MzAwQ1Nub3dMdW1hIFx1NTcyOFx1NEUwRFx1NTcyOFx1OEREMVx1MzAwRFx1RkYxQlx1NzY3Qlx1NUY1NVx1NjYyRlx1NjBGMFx1NjAyN1x1NzY4NFx1RkYwQ1x1OEY2RVx1OEJFMlx1N0VERFx1NEUwRFx1ODlFNlx1NTNEMSAvYXBpL2xvZ2luXHJcbiAgICB2b2lkIHJlZnJlc2hTbm93THVtYVJ1bm5pbmcoKVxyXG4gICAgcmV0dXJuIHtcclxuICAgICAgb2s6IHRydWUsXHJcbiAgICAgIGJvdFFROiBjZmcuYm90UVEsXHJcbiAgICAgIGJvdE5pY2tuYW1lOiBzbm93bHVtYS5ib3ROaWNrbmFtZSxcclxuICAgICAgc25vd2x1bWE6IHtcclxuICAgICAgICBkaXI6IGNmZy5zbm93bHVtYS5kaXIsXHJcbiAgICAgICAgaW5zdGFsbGVkOiBpbnN0Lmluc3RhbGxlZCxcclxuICAgICAgICByZWFzb246IGluc3QucmVhc29uLFxyXG4gICAgICAgIHZlcnNpb246IGluc3QudmVyc2lvbixcclxuICAgICAgICBlbmRwb2ludEZvdW5kOiBhdXRvLmZvdW5kLFxyXG4gICAgICAgIGh0dHBVcmw6IGF1dG8uaHR0cFVybCxcclxuICAgICAgICB3c1VybDogYXV0by53c1VybCxcclxuICAgICAgICBydW5uaW5nOiBzbm93bHVtYVJ1bm5pbmcsXHJcbiAgICAgICAgc3RhcnRpbmc6IHNub3dsdW1hLmlzU3RhcnRpbmcoKSxcclxuICAgICAgICBhdXRvU3RhcnQ6IGNmZy5zbm93bHVtYS5hdXRvU3RhcnQsXHJcbiAgICAgICAgb3duczogc25vd2x1bWEub3duc1Byb2Nlc3MsXHJcbiAgICAgICAgd2VidWk6IHtcclxuICAgICAgICAgIHVybDogc25vd2x1bWEud2VidWlVcmwsXHJcbiAgICAgICAgICBsb2dnZWRJbjogd2VidWlTdGF0ZS5vayxcclxuICAgICAgICAgIG1lc3NhZ2U6IHdlYnVpU3RhdGUubWVzc2FnZSxcclxuICAgICAgICAgIGNvZGU6IHdlYnVpU3RhdGUuY29kZSxcclxuICAgICAgICAgIHBhc3N3b3JkQXV0bzogY2ZnLnNub3dsdW1hLnBhc3N3b3JkQXV0byxcclxuICAgICAgICB9LFxyXG4gICAgICAgIGF0dGFjaDogc25vd2x1bWEubGFzdEF0dGFjaCxcclxuICAgICAgfSxcclxuICAgICAgY29uZmlnRmlsZTogY29uZmlnRmlsZSgpLFxyXG4gICAgICBkb3dubG9hZFBhZ2U6IERPV05MT0FEX1BBR0UsXHJcbiAgICAgIGxvZ3M6IGxvZ2dlci5yZWNlbnQoMjAwKSxcclxuICAgIH1cclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1OTc2Mlx1Njc3Rlx1NzBCOVx1MzAwQ1x1NTQyRlx1NTJBOCBTbm93THVtYVx1MzAwRFx1RkYxQVx1NjJDOVx1OEQ3N1x1OEZEQlx1N0EwQlx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NTQyRlx1NTJBOFx1N0VEM1x1Njc5Q1x1NEUwRVx1NEUwMFx1NTNFNVx1OEJERFx1OEJGNFx1NjYwRVx1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIHNub3dsdW1hU3RhcnQoKTogUHJvbWlzZTx7IG9rOiBib29sZWFuOyBtZXNzYWdlOiBzdHJpbmcgfT4ge1xyXG4gICAgY29uc3QgcmVzdWx0ID0gYXdhaXQgc25vd2x1bWEuc3RhcnQoKVxyXG4gICAgc25vd2x1bWFSdW5uaW5nID0gcmVzdWx0Lm9rIHx8IChhd2FpdCBzbm93bHVtYS5ydW5uaW5nKCkpXHJcbiAgICByZXR1cm4gcmVzdWx0XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTk3NjJcdTY3N0ZcdTcwQjlcdTMwMENcdTYzQTVcdTUxNjVcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTMwMERcdUZGMUFcdTUzRUFcdTdFRDlcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTZDRThcdTUxNjVcdTMwMDJcclxuICAgKiBAcGFyYW0gcGlkIFx1NjMwN1x1NUI5QVx1ODk4MVx1NkNFOFx1NTE2NVx1NzY4NFx1OEZEQlx1N0EwQlx1NTNGN1x1RkYwOFx1NTQxMVx1NUJGQ1x1OTAxMFx1ODg0Q1x1NkNFOFx1NTE2NVx1NjVGNlx1NEYyMFx1RkYwOVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjNBNVx1NTE2NVx1N0VEM1x1Njc5Q1x1NEUwRVx1NEUwMFx1NTNFNVx1OEJERFx1OEJGNFx1NjYwRVx1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIHNub3dsdW1hQXR0YWNoKHBpZD86IG51bWJlcik6IFByb21pc2U8eyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nIH0+IHtcclxuICAgIGNvbnN0IHJlc3VsdCA9IGF3YWl0IHNub3dsdW1hLmF0dGFjaEJvdChwaWQpXHJcbiAgICByZXR1cm4geyBvazogcmVzdWx0Lm9rLCBtZXNzYWdlOiByZXN1bHQubWVzc2FnZSB9XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTY0QTRcdTk1MDBcdTY3RDBcdTRFMkFcdThGREJcdTdBMEJcdTc2ODRcdTZDRThcdTUxNjVcdTMwMDJcclxuICAgKiBAcGFyYW0gcGlkIFx1NjMwN1x1NUI5QVx1OEZEQlx1N0EwQlx1NTNGN1x1RkYxQlx1NEUwRFx1NEYyMFx1NjVGNlx1NjRBNFx1OTUwMFx1NjcwMFx1OEZEMVx1NEUwMFx1NkIyMVx1NkNFOFx1NTE2NVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjRBNFx1OTUwMFx1N0VEM1x1Njc5Q1x1NEUwRVx1NEUwMFx1NTNFNVx1OEJERFx1OEJGNFx1NjYwRVx1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIHNub3dsdW1hVW5sb2FkKHBpZD86IG51bWJlcik6IFByb21pc2U8eyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nIH0+IHtcclxuICAgIHJldHVybiBzbm93bHVtYS51bmxvYWRMYXN0KHBpZClcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1OEJGQiBRUSBcdThGREJcdTdBMEJcdTUyMTdcdTg4NjhcdUZGMDhcdTk3NjJcdTY3N0ZcdTMwMENcdTc3MEJcdTc3MEJcdTY3MDlcdTU0RUFcdTRFOUIgUVEgXHU4RkRCXHU3QTBCXHUzMDBEXHVGRjA5XHUzMDAyXHJcbiAgICogXHU4QkE0XHU0RTBEXHU1MUZBXHU1M0Y3XHU3Njg0XHU4RkRCXHU3QTBCXHU0RjFBXHU4QkE5IFNub3dMdW1hIFx1OTFDRFx1NjVCMFx1NjNBMlx1NkQ0Qlx1NEUwMFx1NkIyMVx1OEQyNlx1NTNGN1x1RkYxQVx1NUI4M1x1NzY4NFx1OEQyNlx1NTNGN1x1N0YxM1x1NUI1OFx1NTNFQVx1NTcyOFx1MzAwQ1x1ODEwRlx1MzAwRFx1NjVGNlx1NTIzN1x1NjVCMFx1RkYwQ1xyXG4gICAqIFx1OTAwMFx1NTFGQVx1NTE4RFx1NzY3Qlx1NUY1NVx1NTQwRVx1NTNFRlx1ODBGRFx1NEUwMFx1NzZGNFx1OEZENFx1NTZERVx1NjVFN1x1NzY4NCBudWxsXHVGRjBDXHU1MTQ5XHU5NzYwXHU4QkZCXHU1MjE3XHU4ODY4XHU3RUEwXHU2QjYzXHU0RTBEXHU4RkM3XHU2NzY1XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU4RkRCXHU3QTBCXHU1MjE3XHU4ODY4XHVGRjFCXHU2M0E3XHU1MjM2XHU1M0YwXHU3NjdCXHU0RTBEXHU0RTBBXHU2NUY2IG9rPWZhbHNlICsgXHU1MzlGXHU1NkUwXHUzMDAyXHJcbiAgICovXHJcbiAgYXN5bmMgZnVuY3Rpb24gc25vd2x1bWFQcm9jZXNzZXMoKTogUHJvbWlzZTx7IG9rOiBib29sZWFuOyBtZXNzYWdlPzogc3RyaW5nOyBsaXN0OiBTbm93THVtYVByb2Nlc3NbXSB9PiB7XHJcbiAgICB0cnkge1xyXG4gICAgICBjb25zdCBsaXN0ID0gYXdhaXQgc25vd2x1bWEucHJvY2Vzc2VzKClcclxuICAgICAgY29uc3QgcmVmcmVzaGVkID0gYXdhaXQgUHJvbWlzZS5hbGwoXHJcbiAgICAgICAgbGlzdC5tYXAoYXN5bmMgKGl0ZW0pID0+IHtcclxuICAgICAgICAgIGxvZy5pbmZvKGBcdThGREJcdTdBMEIgJHtpdGVtLnBpZH0gXHU3Njg0XHU4RDI2XHU1M0Y3ICB1aW46ICR7aXRlbS51aW59YClcclxuICAgICAgICAgIGlmIChpdGVtLnVpbikgcmV0dXJuIGl0ZW1cclxuICAgICAgICAgIHRyeSB7XHJcbiAgICAgICAgICAgIHJldHVybiAoYXdhaXQgc25vd2x1bWEucmVmcmVzaFByb2Nlc3MoaXRlbS5waWQpKSA/PyBpdGVtXHJcbiAgICAgICAgICB9IGNhdGNoIHtcclxuICAgICAgICAgICAgLy8gXHU1MzU1XHU0RTJBXHU4RkRCXHU3QTBCXHU1MjM3XHU2NUIwXHU1OTMxXHU4RDI1XHU0RTBEXHU1RjcxXHU1NENEXHU2NTc0XHU1RjIwXHU1MjE3XHU4ODY4XHVGRjFBXHU0RkREXHU3NTU5XHU1MzlGXHU2ODM3XHVGRjBDXHU0RTNCXHU0RUJBXHU4RkQ4XHU4MEZEXHU3NzBCXHU1MjMwXHU1MTc2XHU0RUQ2XHU4RkRCXHU3QTBCXHJcbiAgICAgICAgICAgIHJldHVybiBpdGVtXHJcbiAgICAgICAgICB9XHJcbiAgICAgICAgfSksXHJcbiAgICAgIClcclxuICAgICAgcmV0dXJuIHtcclxuICAgICAgICBvazogdHJ1ZSxcclxuICAgICAgICBsaXN0OiByZWZyZXNoZWQsXHJcbiAgICAgICAgbWVzc2FnZTogcmVmcmVzaGVkLmxlbmd0aCA/ICcnIDogJ1Nub3dMdW1hIFx1OEZEOFx1NkNBMVx1NzcwQlx1NTIzMCBRUSBcdThGREJcdTdBMEJcdUZGMUFcdTUxNDhcdTYyOEFcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTkwQTNcdTRFMkEgUVEgXHU2MjUzXHU1RjAwJyxcclxuICAgICAgfVxyXG4gICAgfSBjYXRjaCAoZXJyb3IpIHtcclxuICAgICAgcmV0dXJuIHsgb2s6IGZhbHNlLCBtZXNzYWdlOiBkZXNjcmliZVByb2Nlc3NMaXN0RXJyb3IoZXJyb3IpLCBsaXN0OiBbXSB9XHJcbiAgICB9XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdThCQTlcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTdFRDlcdTdCQTFcdTc0MDZcdTU0NThcdTUzRDFcdTRFMDBcdTY3NjFcdTgxRUFcdTZENEJcdTZEODhcdTYwNkZcdUZGMUFcdTUxNDhcdTc4NkVcdThCQTRcdTkxNERcdTdGNkVcdTU0OEMgU25vd0x1bWEgXHU5MEZEXHU1NzI4XHU0RjREXHVGRjBDXHU1MThEXHU3NkY0XHU4RkRFIE9uZUJvdCBIVFRQIFx1NTNEMVx1OTAwMVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NTNEMVx1OTAwMVx1N0VEM1x1Njc5Q1x1NEUwRVx1NEUwMFx1NTNFNVx1OEJERFx1OEJGNFx1NjYwRVx1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIHNub3dsdW1hVGVzdFNlbmQoKTogUHJvbWlzZTx7IG9rOiBib29sZWFuOyBtZXNzYWdlOiBzdHJpbmcgfT4ge1xyXG4gICAgY29uc3QgYm90ID0gY2ZnLmJvdFFRLnRyaW0oKVxyXG4gICAgY29uc3Qgb3duZXIgPSBjZmcudXNlclFRLnRyaW0oKVxyXG4gICAgaWYgKCEvXlxcZHs1LDExfSQvLnRlc3QoYm90KSkgcmV0dXJuIHsgb2s6IGZhbHNlLCBtZXNzYWdlOiAnXHU2NzNBXHU1NjY4XHU0RUJBIFFRIFx1NTNGN1x1ODk4MSA1fjExIFx1NEY0RFx1N0VBRlx1NjU3MFx1NUI1NycgfVxyXG4gICAgaWYgKCEvXlxcZHs1LDExfSQvLnRlc3Qob3duZXIpKSByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6ICdcdTdCQTFcdTc0MDZcdTU0NTggUVEgXHU1M0Y3XHU4OTgxIDV+MTEgXHU0RjREXHU3RUFGXHU2NTcwXHU1QjU3JyB9XHJcbiAgICBpZiAoYm90ID09PSBvd25lcikgcmV0dXJuIHsgb2s6IGZhbHNlLCBtZXNzYWdlOiAnXHU3QkExXHU3NDA2XHU1NDU4IFFRIFx1NTNGN1x1NTQ4Q1x1NjczQVx1NTY2OFx1NEVCQSBRUSBcdTUzRjdcdTRFMERcdTgwRkRcdTc2RjhcdTU0MEMnIH1cclxuICAgIGNvbnN0IGluc3Q6IEluc3RhbGxJbmZvID0gZGV0ZWN0SW5zdGFsbChjZmcuc25vd2x1bWEuZGlyKVxyXG4gICAgaWYgKCFpbnN0Lmluc3RhbGxlZCkgcmV0dXJuIHsgb2s6IGZhbHNlLCBtZXNzYWdlOiBpbnN0LnJlYXNvbiB9XHJcbiAgICBpZiAoIShhd2FpdCBzbm93bHVtYS5ydW5uaW5nKCkpKSByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6ICdTbm93THVtYSBcdTZDQTFcdTU3MjhcdThGRDBcdTg4NENcdUZGMUFcdTUxNDhcdTYyOEFcdTVCODNcdTU0MkZcdTUyQThcdThENzdcdTY3NjUnIH1cclxuICAgIGNvbnN0IGVuZHBvaW50ID0gc25vd2x1bWFFbmRwb2ludCgpXHJcbiAgICBpZiAoIWVuZHBvaW50Lmh0dHBVcmwpIHtcclxuICAgICAgcmV0dXJuIHtcclxuICAgICAgICBvazogZmFsc2UsXHJcbiAgICAgICAgbWVzc2FnZTogJ1Nub3dMdW1hIFx1OTE0RFx1N0Y2RVx1OTFDQ1x1NkNBMVx1OEJGQlx1NTIzMCBPbmVCb3QgSFRUUCBcdTU3MzBcdTU3NDBcdUZGMUFcdTU3MjggU25vd0x1bWEgXHU2M0E3XHU1MjM2XHU1M0YwXHU5MUNDXHU3RUQ5XHU1QjgzXHU1RjAwXHU0RTAwXHU0RTJBIEhUVFAgXHU2NzBEXHU1MkExJyxcclxuICAgICAgfVxyXG4gICAgfVxyXG4gICAgbGV0IGpzb246IFJlY29yZDxzdHJpbmcsIHVua25vd24+XHJcbiAgICB0cnkge1xyXG4gICAgICBqc29uID0gYXdhaXQgY2FsbEFjdGlvbihcclxuICAgICAgICBlbmRwb2ludCxcclxuICAgICAgICAnc2VuZF9wcml2YXRlX21zZycsXHJcbiAgICAgICAge1xyXG4gICAgICAgICAgdXNlcl9pZDogTnVtYmVyKG93bmVyKSxcclxuICAgICAgICAgIG1lc3NhZ2U6ICdcdTMwMTBMdW1hIFx1ODFFQVx1NkQ0Qlx1MzAxMVx1NjUzNlx1NTIzMFx1OEZEOVx1Njc2MVx1NkQ4OFx1NjA2Rlx1OEJGNFx1NjYwRVx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1NURGMlx1N0VDRlx1ODBGRFx1NkI2M1x1NUUzOFx1NTNEMVx1NkQ4OFx1NjA2Rlx1NEU4Nlx1MzAwMicsXHJcbiAgICAgICAgICBhdXRvX2VzY2FwZTogdHJ1ZSxcclxuICAgICAgICB9LFxyXG4gICAgICAgIDUwMDAsXHJcbiAgICAgIClcclxuICAgIH0gY2F0Y2ggKGVycm9yKSB7XHJcbiAgICAgIGNvbnN0IG1lc3NhZ2UgPSBgXHU2Q0ExXHU4RkRFXHU0RTBBIFFRIFx1N0Y1MVx1NTE3M1x1RkYxQSR7ZXJyb3IgaW5zdGFuY2VvZiBFcnJvciA/IGVycm9yLm1lc3NhZ2UgOiBTdHJpbmcoZXJyb3IpfWBcclxuICAgICAgbG9nLndhcm4oYFx1ODFFQVx1NkQ0Qlx1NkQ4OFx1NjA2Rlx1NkNBMVx1NTNEMVx1NTFGQVx1NTNCQlx1RkYxQSR7bWVzc2FnZX1gKVxyXG4gICAgICByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2UgfVxyXG4gICAgfVxyXG4gICAgaWYgKGpzb24uc3RhdHVzICE9PSAnb2snICYmIGpzb24ucmV0Y29kZSAhPT0gMCkge1xyXG4gICAgICBjb25zdCBtZXNzYWdlID0gYFx1NTNEMVx1OTAwMVx1NTkzMVx1OEQyNVx1RkYxQSR7ZmFpbFRleHQoanNvbil9YFxyXG4gICAgICBsb2cud2FybihgXHU4MUVBXHU2RDRCXHU2RDg4XHU2MDZGXHU2Q0ExXHU1M0QxXHU1MUZBXHU1M0JCXHVGRjFBJHttZXNzYWdlfWApXHJcbiAgICAgIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZSB9XHJcbiAgICB9XHJcbiAgICBsb2cuaW5mbygnXHU4MUVBXHU2RDRCXHU2RDg4XHU2MDZGXHU1REYyXHU1M0QxXHU1MjMwXHU3QkExXHU3NDA2XHU1NDU4IFFRJylcclxuICAgIHJldHVybiB7IG9rOiB0cnVlLCBtZXNzYWdlOiAnXHU4MUVBXHU2RDRCXHU2RDg4XHU2MDZGXHU1REYyXHU1M0QxXHU1MUZBJyB9XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTkxQ0RcdTdGNkVcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQzZcdTc4MDFcdUZGMUFcdTUwNUMgU25vd0x1bWEgXHUyMTkyIFx1NTIyMFx1NjVFN1x1NTFFRFx1NjM2RSBcdTIxOTIgXHU3NTI4XHU2M0QyXHU0RUY2XHU3NTFGXHU2MjEwXHU3Njg0XHU2NUIwXHU1QkM2XHU3ODAxXHU5MUNEXHU1NDJGXHUzMDAyXHJcbiAgICogXHU3NTI4XHU0RThFXHUzMDBDXHU0RTRCXHU1MjREXHU2MjRCXHU1MkE4XHU4QkJFXHU4RkM3XHU1QkM2XHU3ODAxXHVGRjBDXHU2M0QyXHU0RUY2XHU3NjdCXHU0RTBEXHU0RTBBXHUzMDBEXHU3Njg0XHU2MEM1XHU1MUI1XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU3RUQzXHU2NzlDXHU0RTBFXHU0RTAwXHU1M0U1XHU4QkREXHU4QkY0XHU2NjBFXHUzMDAyXHJcbiAgICovXHJcbiAgYXN5bmMgZnVuY3Rpb24gc25vd2x1bWFSZXNldFBhc3N3b3JkKCk6IFByb21pc2U8eyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nIH0+IHtcclxuICAgIGNvbnN0IHJlc3VsdCA9IGF3YWl0IHNub3dsdW1hLnJlc2V0UGFzc3dvcmQoKVxyXG4gICAgc25vd2x1bWFSdW5uaW5nID0gcmVzdWx0Lm9rIHx8IChhd2FpdCBzbm93bHVtYS5ydW5uaW5nKCkpXHJcbiAgICByZXR1cm4gcmVzdWx0XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTU3MjhcdTdDRkJcdTdFREZcdTY1ODdcdTRFRjZcdTdCQTFcdTc0MDZcdTU2NjhcdTkxQ0NcdTYyNTNcdTVGMDBcdTY1RTVcdTVGRDdcdTY1ODdcdTRFRjZcdTU5MzlcdUZGMDhcdTRFMERcdTVCNThcdTU3MjhcdTVDMzFcdTUxNDhcdTVFRkFcdTUxRkFcdTY3NjVcdUZGMDlcdTMwMDJcclxuICAgKiBcdTRFMERcdTgwRkRcdTVFMjYgd2luZG93c0hpZGVcdUZGMUFOb2RlIFx1NEYxQVx1NjI4QVx1NUI4M1x1N0ZGQlx1OEJEMVx1NjIxMCBTVEFSVFVQSU5GTyBcdTc2ODQgU1dfSElERVx1RkYwQ1x1OEQ0NFx1NkU5MFx1N0JBMVx1NzQwNlx1NTY2OFx1N0E5N1x1NTNFM1x1NEYxQVx1OERERlx1Nzc0MFx1ODhBQlx1OTY5MFx1ODVDRlx1RkYwOFx1NjI1M1x1NUYwMFx1NTM3NFx1NzcwQlx1NEUwRFx1ODlDMVx1RkYwOVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1N0VEM1x1Njc5Q1x1NEUwRVx1NjU4N1x1NEVGNlx1NTkzOVx1OERFRlx1NUY4NFx1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIG9wZW5Mb2dzRGlyKCk6IFByb21pc2U8eyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nIH0+IHtcclxuICAgIGNvbnN0IGRpciA9IGVuc3VyZURpcihkYXRhRGlyKCdsb2dzJykpXHJcbiAgICByZXR1cm4gbmV3IFByb21pc2UoKHJlc29sdmUpID0+IHtcclxuICAgICAgY29uc3QgY2hpbGQgPSBzcGF3bignZXhwbG9yZXIuZXhlJywgW2Rpcl0sIHsgZGV0YWNoZWQ6IHRydWUsIHN0ZGlvOiAnaWdub3JlJyB9KVxyXG4gICAgICBjaGlsZC5vbmNlKCdlcnJvcicsIChlcnJvcjogRXJyb3IpID0+IHtcclxuICAgICAgICBsb2cud2FybihgXHU2MjUzXHU1RjAwXHU2NUU1XHU1RkQ3XHU2NTg3XHU0RUY2XHU1OTM5XHU1OTMxXHU4RDI1XHVGRjFBJHtlcnJvci5tZXNzYWdlfWApXHJcbiAgICAgICAgcmVzb2x2ZSh7IG9rOiBmYWxzZSwgbWVzc2FnZTogYFx1NjI1M1x1NEUwRFx1NUYwMFx1NjVFNVx1NUZEN1x1NjU4N1x1NEVGNlx1NTkzOVx1RkYxQSR7ZXJyb3IubWVzc2FnZX1gIH0pXHJcbiAgICAgIH0pXHJcbiAgICAgIGNoaWxkLm9uY2UoJ3NwYXduJywgKCkgPT4ge1xyXG4gICAgICAgIGNoaWxkLnVucmVmKClcclxuICAgICAgICByZXNvbHZlKHsgb2s6IHRydWUsIG1lc3NhZ2U6IGBcdTY1RTVcdTVGRDdcdTY1ODdcdTRFRjZcdTU5MzlcdTc2RUVcdTVGNTVcdUZGMUEke2Rpcn1gIH0pXHJcbiAgICAgIH0pXHJcbiAgICB9KVxyXG4gIH1cclxuXHJcbiAgcmV0dXJuIHtcclxuICAgIC8qKlxyXG4gICAgICogXHU2M0QyXHU0RUY2XHU4OEM1XHU4RjdEXHU2NUY2XHU4QzAzXHU3NTI4XHVGRjFBXHU1MTQ4XHU2MzA5XHU5NzAwXHU2MkM5XHU4RDc3IFNub3dMdW1hXHVGRjBDXHU1MThEXHU2MzA5XHU5NzAwXHU4MUVBXHU1MkE4XHU2M0E1XHU1MTY1XHU1MkE5XHU2MjRCXHU1M0Y3XHUzMDAyXHJcbiAgICAgKiBAcmV0dXJucyBcdTRFMjRcdTk4NzlcdTkwRkRcdTVDM0RcdTUyOUJcdTUwNUFcdTVCOENcdUZGMDhcdTYyMTZcdTU5MzFcdThEMjVcdThCQjBcdTY1RTVcdTVGRDdcdUZGMDlcdTU0MEUgcmVzb2x2ZVx1MzAwMlxyXG4gICAgICovXHJcbiAgICBzdGFydCgpOiBQcm9taXNlPHZvaWQ+IHtcclxuICAgICAgcmV0dXJuIChhc3luYyAoKSA9PiB7XHJcbiAgICAgICAgaWYgKGNmZy5zbm93bHVtYS5hdXRvU3RhcnQpIGF3YWl0IGF1dG9TdGFydFNub3dMdW1hKClcclxuICAgICAgICBpZiAoY2ZnLmF1dG9BdHRhY2gpIGF3YWl0IGF1dG9BdHRhY2hCb3QoKVxyXG4gICAgICB9KSgpLmNhdGNoKChlcnJvcjogdW5rbm93bikgPT4ge1xyXG4gICAgICAgIGxvZy53YXJuKCdcdTgxRUFcdTUyQThcdTU0MkZcdTUyQTggLyBcdTgxRUFcdTUyQThcdTYzQTVcdTUxNjVcdTUxRkFcdTk1MTlcdUZGMUEnLCAoZXJyb3IgYXMgRXJyb3IpLm1lc3NhZ2UpXHJcbiAgICAgIH0pXHJcbiAgICB9LFxyXG4gICAgc3RvcCgpOiB2b2lkIHtcclxuICAgICAgc25vd2x1bWEuZGlzcG9zZSgpXHJcbiAgICB9LFxyXG4gICAgc3RhdHVzLFxyXG4gICAgY29uZmlnKCk6IHsgb2s6IHRydWU7IGNvbmZpZzogTHVtYUNvbmZpZzsgY29uZmlnRmlsZTogc3RyaW5nIH0ge1xyXG4gICAgICByZXR1cm4geyBvazogdHJ1ZSwgY29uZmlnOiBjZmcsIGNvbmZpZ0ZpbGU6IGNvbmZpZ0ZpbGUoKSB9XHJcbiAgICB9LFxyXG4gICAgc2F2ZShwYXRjaDogdW5rbm93bik6IHsgb2s6IHRydWU7IGNvbmZpZzogTHVtYUNvbmZpZzsgc3RhdHVzOiBQYW5lbFN0YXR1cyB9IHtcclxuICAgICAgY29uc3QgYmVmb3JlID0gY2ZnXHJcbiAgICAgIGNmZyA9IHNhdmVDb25maWcobWVyZ2VDb25maWcoY2ZnLCBwYXRjaCkpXHJcbiAgICAgIHN5bmNTZWNyZXRzKClcclxuICAgICAgY29uc3QgY2hhbmdlcyA9IGRlc2NyaWJlQ29uZmlnQ2hhbmdlcyhiZWZvcmUsIGNmZylcclxuICAgICAgbG9nLmluZm8oY2hhbmdlcyA/IGBcdTkxNERcdTdGNkVcdTVERjJcdTRGRERcdTVCNThcdUZGMUEke2NoYW5nZXN9YCA6ICdcdTkxNERcdTdGNkVcdTVERjJcdTRGRERcdTVCNThcdUZGMUFcdTZDQTFcdTY3MDlcdTUzRDhcdTUzMTYnKVxyXG4gICAgICByZXR1cm4geyBvazogdHJ1ZSwgY29uZmlnOiBjZmcsIHN0YXR1czogc3RhdHVzKCkgfVxyXG4gICAgfSxcclxuICAgIGxvZ3MobGltaXQgPSAyMDApOiB7IG9rOiB0cnVlOyBsb2dzOiBMb2dFbnRyeVtdIH0ge1xyXG4gICAgICByZXR1cm4geyBvazogdHJ1ZSwgbG9nczogbG9nZ2VyLnJlY2VudChsaW1pdCkgfVxyXG4gICAgfSxcclxuICAgIHJlc2V0KCk6IHsgb2s6IHRydWU7IGNvbmZpZzogTHVtYUNvbmZpZzsgc3RhdHVzOiBQYW5lbFN0YXR1cyB9IHtcclxuICAgICAgLy8gXHU1MTQ4XHU2RTA1XHU0RjFBXHU4QkREXHU3RjEzXHU1QjU4XHVGRjBDXHU5MDdGXHU1MTREXHU5MUNEXHU3RjZFXHU1NDBFXHU4RkQ4XHU2NjNFXHU3OTNBXHU2NUU3XHU3Njg0XHU2M0E1XHU1MTY1XHU3RUQzXHU4QkJBIC8gXHU2NjM1XHU3OUYwIC8gXHU3NjdCXHU1RjU1IHRva2VuXHJcbiAgICAgIHNub3dsdW1hLnJlc2V0KClcclxuICAgICAgc25vd2x1bWFSdW5uaW5nID0gZmFsc2VcclxuICAgICAgdHJ5IHtcclxuICAgICAgICBybVN5bmMoZGF0YURpcigpLCB7IHJlY3Vyc2l2ZTogdHJ1ZSwgZm9yY2U6IHRydWUgfSlcclxuICAgICAgfSBjYXRjaCAoZXJyb3IpIHtcclxuICAgICAgICBsb2cud2FybihgXHU1MjIwXHU5NjY0XHU2M0QyXHU0RUY2XHU2NTcwXHU2MzZFXHU3NkVFXHU1RjU1XHU1OTMxXHU4RDI1XHVGRjFBJHsoZXJyb3IgYXMgRXJyb3IpLm1lc3NhZ2V9YClcclxuICAgICAgfVxyXG4gICAgICBsb2dnZXIuY2xlYXIoKVxyXG4gICAgICBjZmcgPSBsb2FkQ29uZmlnKClcclxuICAgICAgbG9nLmluZm8oJ1x1NURGMlx1NkUwNVx1N0E3QVx1NjNEMlx1NEVGNlx1NjU3MFx1NjM2RVx1RkYxQVx1OTE0RFx1N0Y2RVx1NTQ4Q1x1NjVFNVx1NUZEN1x1NTZERVx1NTIzMFx1NTIxRFx1NTlDQlx1NzJCNlx1NjAwMScpXHJcbiAgICAgIHJldHVybiB7IG9rOiB0cnVlLCBjb25maWc6IGNmZywgc3RhdHVzOiBzdGF0dXMoKSB9XHJcbiAgICB9LFxyXG4gICAgb3BlbkxvZ3NEaXIsXHJcbiAgICBjaGVja0RpcihkaXI6IHN0cmluZyk6IHsgb2s6IHRydWU7IGluc3RhbGxlZDogYm9vbGVhbjsgcmVhc29uOiBzdHJpbmc7IHZlcnNpb246IHN0cmluZyB9IHtcclxuICAgICAgY29uc3QgaW5zdDogSW5zdGFsbEluZm8gPSBkZXRlY3RJbnN0YWxsKHR5cGVvZiBkaXIgPT09ICdzdHJpbmcnID8gZGlyIDogJycpXHJcbiAgICAgIHJldHVybiB7IG9rOiB0cnVlLCBpbnN0YWxsZWQ6IGluc3QuaW5zdGFsbGVkLCByZWFzb246IGluc3QucmVhc29uLCB2ZXJzaW9uOiBpbnN0LnZlcnNpb24gfVxyXG4gICAgfSxcclxuICAgIHNub3dsdW1hU3RhcnQsXHJcbiAgICBzbm93bHVtYUF0dGFjaCxcclxuICAgIHNub3dsdW1hVW5sb2FkLFxyXG4gICAgc25vd2x1bWFQcm9jZXNzZXMsXHJcbiAgICBzbm93bHVtYVRlc3RTZW5kLFxyXG4gICAgc25vd2x1bWFSZXNldFBhc3N3b3JkLFxyXG4gICAgc25vd2x1bWFQYXNzd29yZCgpOiB7IG9rOiB0cnVlOyBwYXNzd29yZDogc3RyaW5nOyBhdXRvOiBib29sZWFuIH0ge1xyXG4gICAgICByZXR1cm4geyBvazogdHJ1ZSwgcGFzc3dvcmQ6IHNub3dsdW1hLnBhc3N3b3JkKCksIGF1dG86IGNmZy5zbm93bHVtYS5wYXNzd29yZEF1dG8gfVxyXG4gICAgfSxcclxuICAgIGVuZHBvaW50KCk6IERldGVjdGVkRW5kcG9pbnQge1xyXG4gICAgICByZXR1cm4gc25vd2x1bWFFbmRwb2ludCgpXHJcbiAgICB9LFxyXG4gIH1cclxufVxyXG4iLCAiLy8gTHVtYSBcdTAwQjcgXHU5MTREXHU3RjZFXHU4QkZCXHU1MTk5XHVGRjFBXHU5RUQ4XHU4QkE0XHU1MDNDXHUzMDAxXHU3QzdCXHU1NzhCXHU2NTM2XHU3QTg0XHUzMDAxXHU1NDA4XHU1RTc2XHU5NzYyXHU2NzdGXHU2M0QwXHU0RUE0XHU3Njg0XHU4ODY1XHU0RTAxXHUzMDAyXHJcbi8vXHJcbi8vIFx1NEUwRFx1NTA1QSB6b2RcdUZGMUFcdTVCNTdcdTZCQjVcdTVDMzFcdTkwQTNcdTRFNDhcdTUxRTBcdTRFMkFcdUZGMENcdTYyNEJcdTUxOTlcdTY1MzZcdTdBODRcdTUxRkRcdTY1NzBcdTVERjJcdTdFQ0ZcdTU5MUZcdTc1MjhcdUZGMENcdTRFNUZcdTkwN0ZcdTUxNERcdTVGMTVcdTUxNjVcdThGRDBcdTg4NENcdTY1RjZcdTRGOURcdThENTZcdTMwMDJcclxuLy8gXHU5MTREXHU3RjZFXHU4NDNEXHU1NzI4IH4vLmRzaC9wbHVnaW5zLWRhdGEvbHVtYS9jb25maWcuanNvblx1RkYwQ1x1OTc2Mlx1Njc3Rlx1NTNFRlx1NEVFNVx1OTAxQVx1OEZDNyAvbHVtYS9hcGkvY29uZmlnIFx1NjUzOVx1MzAwMlxyXG5cclxuaW1wb3J0IHsgY29uZmlnRmlsZSwgcmVhZEpzb24sIHdyaXRlSnNvbiB9IGZyb20gJy4vc3RvcmUuanMnXHJcblxyXG4vKiogU25vd0x1bWEgXHU3NkY4XHU1MTczXHU3Njg0XHU5MTREXHU3RjZFXHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgU25vd0x1bWFDb25maWcge1xyXG4gIC8qKiBcdTRFM0JcdTRFQkFcdTgxRUFcdTVERjFcdTg5RTNcdTUzOEJcdTUxRkFcdTY3NjVcdTc2ODQgU25vd0x1bWEgXHU3NkVFXHU1RjU1XHVGRjFCXHU3QTdBID0gXHU4RkQ4XHU2Q0ExXHU1ODZCXHUzMDAyICovXHJcbiAgZGlyOiBzdHJpbmdcclxuICAvKiogXHU2M0QyXHU0RUY2XHU4OEM1XHU4RjdEXHVGRjA4PSBcdTU0MkZcdTUyQTggRFNIXHVGRjA5XHU2NUY2XHU5ODdBXHU2MjRCXHU1NDJGXHU1MkE4IFNub3dMdW1hXHVGRjFCXHU5NzYyXHU2NzdGXHU0RTBBXHU3Njg0XHU1RjAwXHU1MTczXHVGRjBDXHU5RUQ4XHU4QkE0XHU1MTczXHUzMDAyICovXHJcbiAgYXV0b1N0YXJ0OiBib29sZWFuXHJcbiAgLyoqIFNub3dMdW1hIFx1NjNBN1x1NTIzNlx1NTNGMFx1RkYwOFdlYlVJXHVGRjA5XHU3QUVGXHU1M0UzXHVGRjFBXHU4QzAzXHU1QjgzXHU3Njg0XHU3QkExXHU3NDA2XHU2M0E1XHU1M0UzXHU4OTgxXHU3NTI4XHVGRjBDXHU5RUQ4XHU4QkE0IDUwOTlcdTMwMDIgKi9cclxuICB3ZWJ1aVBvcnQ6IG51bWJlclxyXG4gIC8qKiBcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQzZcdTc4MDFcdUZGMUFcdTYzRDJcdTRFRjZcdTgxRUFcdTUyQThcdTc1MUZcdTYyMTBcdTVFNzZcdTRGRERcdTVCNThcdUZGMENcdTc1MjhcdTY3NjVcdTc2N0JcdTVGNTVcdTVCODNcdTc2ODRcdTdCQTFcdTc0MDZcdTYzQTVcdTUzRTNcdUZGMDhcdTYzQTVcdTUxNjVcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTMwMDFcdTU0MENcdTYxMEZcdTUzNEZcdThCQUVcdUZGMDlcdTMwMDIgKi9cclxuICB3ZWJ1aVBhc3N3b3JkOiBzdHJpbmdcclxuICAvKiogXHU1QkM2XHU3ODAxXHU2NjJGXHU2M0QyXHU0RUY2XHU4MUVBXHU1MkE4XHU3NTFGXHU2MjEwXHU3Njg0XHVGRjA4XHU5NzYyXHU2NzdGXHU1M0VGXHU0RUU1XHU2NjNFXHU3OTNBXHU1MUZBXHU2NzY1XHVGRjBDXHU0RTNCXHU0RUJBXHU4MUVBXHU1REYxXHU4QkJFXHU3Njg0XHU1MjE5XHU2NjNFXHU3OTNBXHU0RTNBXHU3QTdBXHVGRjA5XHUzMDAyICovXHJcbiAgcGFzc3dvcmRBdXRvOiBib29sZWFuXHJcbn1cclxuXHJcbi8qKiBcdTYzRDJcdTRFRjZcdTUxNjhcdTkwRThcdTkxNERcdTdGNkVcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBMdW1hQ29uZmlnIHtcclxuICAvKiogXHU2NzNBXHU1NjY4XHU0RUJBIFFRIFx1NTNGN1x1RkYxQlx1NzUyOFx1Njc2NVx1NTcyOCBTbm93THVtYSBcdTkxQ0NcdThCQTRcdTUxRkFcdThCRTVcdTZDRThcdTUxNjVcdTU0RUFcdTRFMkEgUVEgXHU4RkRCXHU3QTBCXHUzMDAyICovXHJcbiAgYm90UVE6IHN0cmluZ1xyXG4gIC8qKiBcdTRFM0JcdTRFQkEgUVEgXHU1M0Y3XHVGRjFCXHU2NzQzXHU5NjUwXHU1MjI0XHU2NUFEXHU3NTI4XHVGRjBDXHU2M0QyXHU0RUY2XHU1M0VBXHU2NzBEXHU1MkExXHU4RkQ5XHU0RTJBXHU1M0Y3XHUzMDAyICovXHJcbiAgdXNlclFROiBzdHJpbmdcclxuICAvKiogXHU2M0QyXHU0RUY2XHU4OEM1XHU4RjdEXHVGRjA4PSBcdTU0MkZcdTUyQTggRFNIXHVGRjA5XHU2NUY2XHU3NTI4XHU1REYyXHU0RkREXHU1QjU4XHU3Njg0XHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU4MUVBXHU1MkE4XHU2M0E1XHU1MTY1XHVGRjFCXHU5NzYyXHU2NzdGXHU1RjAwXHU1MTczXHVGRjBDXHU5RUQ4XHU4QkE0XHU1MTczXHUzMDAyICovXHJcbiAgYXV0b0F0dGFjaDogYm9vbGVhblxyXG4gIHNub3dsdW1hOiBTbm93THVtYUNvbmZpZ1xyXG59XHJcblxyXG4vKiogXHU5RUQ4XHU4QkE0XHU5MTREXHU3RjZFXHVGRjFBXHU1MTY4XHU5MEU4XHU0RTNBXHU3QTdBXHUzMDAyXHU3QTdBXHU3NkVFXHU1RjU1ID0gXHU2Q0ExXHU4OEM1IFNub3dMdW1hXHUzMDAyICovXHJcbmV4cG9ydCBjb25zdCBERUZBVUxUX0NPTkZJRzogTHVtYUNvbmZpZyA9IHtcclxuICBib3RRUTogJycsXHJcbiAgdXNlclFROiAnJyxcclxuICBhdXRvQXR0YWNoOiBmYWxzZSxcclxuICBzbm93bHVtYTogeyBkaXI6ICcnLCBhdXRvU3RhcnQ6IGZhbHNlLCB3ZWJ1aVBvcnQ6IDUwOTksIHdlYnVpUGFzc3dvcmQ6ICcnLCBwYXNzd29yZEF1dG86IGZhbHNlIH0sXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTYyOEFcdTY3MkFcdTc3RTVcdTUwM0NcdTY1MzZcdTdBODRcdTYyMTBcdTVCNTdcdTdCMjZcdTRFMzJcdUZGMDhcdTUzQkJcdTYzODlcdTk5OTZcdTVDM0VcdTdBN0FcdTc2N0RcdUZGMDlcdUZGMENcdTk3NUVcdTVCNTdcdTdCMjZcdTRFMzJcdTRFMDBcdTVGOEJcdTVGNTNcdTdBN0FcdTMwMDJcclxuICogQHBhcmFtIHZhbHVlIFx1NTkxNlx1OTBFOFx1NEYyMFx1OEZEQlx1Njc2NVx1NzY4NFx1NTAzQ1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTY1MzZcdTdBODRcdTU0MEVcdTc2ODRcdTVCNTdcdTdCMjZcdTRFMzJcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIGFzU3RyaW5nKHZhbHVlOiB1bmtub3duKTogc3RyaW5nIHtcclxuICByZXR1cm4gdHlwZW9mIHZhbHVlID09PSAnc3RyaW5nJyA/IHZhbHVlLnRyaW0oKSA6ICcnXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTYyOEFcdTY3MkFcdTc3RTVcdTUwM0NcdTY1MzZcdTdBODRcdTYyMTBcdTVFMDNcdTVDMTRcdUZGMDhcdTUzRUFcdTY3MDlcdTc3MUZcdTZCNjNcdTc2ODQgdHJ1ZSAvIGZhbHNlIFx1NjI0RFx1N0I5N1x1NjU3MFx1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gdmFsdWUgXHU1OTE2XHU5MEU4XHU0RjIwXHU4RkRCXHU2NzY1XHU3Njg0XHU1MDNDXHUzMDAyXHJcbiAqIEBwYXJhbSBmYWxsYmFjayBcdTRFMERcdTY2MkZcdTVFMDNcdTVDMTRcdTY1RjZcdTc1MjhcdTc2ODRcdTlFRDhcdThCQTRcdTUwM0NcdTMwMDJcclxuICogQHJldHVybnMgXHU2NTM2XHU3QTg0XHU1NDBFXHU3Njg0XHU1RTAzXHU1QzE0XHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiBhc0Jvb2xlYW4odmFsdWU6IHVua25vd24sIGZhbGxiYWNrOiBib29sZWFuKTogYm9vbGVhbiB7XHJcbiAgcmV0dXJuIHR5cGVvZiB2YWx1ZSA9PT0gJ2Jvb2xlYW4nID8gdmFsdWUgOiBmYWxsYmFja1xyXG59XHJcblxyXG4vKipcclxuICogXHU2MjhBXHU2NzJBXHU3N0U1XHU1MDNDXHU2NTM2XHU3QTg0XHU2MjEwXHU1NDA4XHU2Q0Q1XHU3QUVGXHU1M0UzXHU1M0Y3XHVGRjA4MVx1MjAxMzY1NTM1XHVGRjA5XHUzMDAyXHJcbiAqIEBwYXJhbSB2YWx1ZSBcdTU5MTZcdTkwRThcdTRGMjBcdThGREJcdTY3NjVcdTc2ODRcdTUwM0NcdUZGMDhcdTY1NzBcdTVCNTdcdTYyMTZcdTY1NzBcdTVCNTdcdTVCNTdcdTdCMjZcdTRFMzJcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIGZhbGxiYWNrIFx1NEUwRFx1NTQwOFx1NkNENVx1NjVGNlx1NzUyOFx1NzY4NFx1OUVEOFx1OEJBNFx1N0FFRlx1NTNFM1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTY1MzZcdTdBODRcdTU0MEVcdTc2ODRcdTdBRUZcdTUzRTNcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIGFzUG9ydCh2YWx1ZTogdW5rbm93biwgZmFsbGJhY2s6IG51bWJlcik6IG51bWJlciB7XHJcbiAgY29uc3QgcGFyc2VkID0gdHlwZW9mIHZhbHVlID09PSAnbnVtYmVyJyA/IHZhbHVlIDogdHlwZW9mIHZhbHVlID09PSAnc3RyaW5nJyA/IE51bWJlcih2YWx1ZSkgOiBOdW1iZXIuTmFOXHJcbiAgcmV0dXJuIE51bWJlci5pc0ludGVnZXIocGFyc2VkKSAmJiBwYXJzZWQgPiAwICYmIHBhcnNlZCA8IDY1NTM2ID8gcGFyc2VkIDogZmFsbGJhY2tcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NjI4QVx1NTkxNlx1OTBFOFx1NjU3MFx1NjM2RVx1NjUzNlx1N0E4NFx1NjIxMFx1OTE0RFx1N0Y2RVx1NUJGOVx1OEM2MVx1RkYwQ1x1N0YzQVx1NUI1N1x1NkJCNVx1NTg2Qlx1OUVEOFx1OEJBNFx1NTAzQ1x1MzAwMlxyXG4gKiBcdTc1MjhcdTRFOEVcdTMwMENcdThCRkJcdTY1ODdcdTRFRjZcdTMwMERcdTU0OENcdTMwMENcdThCRkJcdTk3NjJcdTY3N0ZcdTYzRDBcdTRFQTRcdTc2ODQgSlNPTlx1MzAwRFx1NEUyNFx1NTkwNFx1MzAwMlxyXG4gKiBAcGFyYW0gcmF3IFx1NjcyQVx1NzdFNVx1N0VEM1x1Njc4NFx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTVCOENcdTY1NzRcdTkxNERcdTdGNkVcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBub3JtYWxpemVDb25maWcocmF3OiB1bmtub3duKTogTHVtYUNvbmZpZyB7XHJcbiAgY29uc3Qgc3JjID0gKHJhdyAmJiB0eXBlb2YgcmF3ID09PSAnb2JqZWN0JyA/IHJhdyA6IHt9KSBhcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPlxyXG4gIGNvbnN0IHNub3dsdW1hID0gKHNyYy5zbm93bHVtYSAmJiB0eXBlb2Ygc3JjLnNub3dsdW1hID09PSAnb2JqZWN0JyA/IHNyYy5zbm93bHVtYSA6IHt9KSBhcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPlxyXG4gIGNvbnN0IGF1dG9TdGFydCA9IGFzQm9vbGVhbihzbm93bHVtYS5hdXRvU3RhcnQsIERFRkFVTFRfQ09ORklHLnNub3dsdW1hLmF1dG9TdGFydClcclxuICByZXR1cm4ge1xyXG4gICAgYm90UVE6IGFzU3RyaW5nKHNyYy5ib3RRUSksXHJcbiAgICB1c2VyUVE6IGFzU3RyaW5nKHNyYy51c2VyUVEpLFxyXG4gICAgLy8gXHU4MUVBXHU1MkE4XHU2M0E1XHU1MTY1XHU0RjlEXHU4RDU2IFNub3dMdW1hIFx1NTcyOFx1OEZEMFx1ODg0Q1x1RkYxQVx1NkNBMVx1NUYwMFx1ODFFQVx1NTJBOFx1NTQyRlx1NTJBOFx1NjVGNlx1OEZEOVx1NEUyQVx1NUYwMFx1NTE3M1x1NkNBMVx1NjcwOVx1NjEwRlx1NEU0OVx1RkYwQ1x1N0VERlx1NEUwMFx1NjUzNlx1NjIxMCBmYWxzZVxyXG4gICAgYXV0b0F0dGFjaDogYXV0b1N0YXJ0ID8gYXNCb29sZWFuKHNyYy5hdXRvQXR0YWNoLCBERUZBVUxUX0NPTkZJRy5hdXRvQXR0YWNoKSA6IGZhbHNlLFxyXG4gICAgc25vd2x1bWE6IHtcclxuICAgICAgZGlyOiBhc1N0cmluZyhzbm93bHVtYS5kaXIpLFxyXG4gICAgICBhdXRvU3RhcnQsXHJcbiAgICAgIHdlYnVpUG9ydDogYXNQb3J0KHNub3dsdW1hLndlYnVpUG9ydCwgREVGQVVMVF9DT05GSUcuc25vd2x1bWEud2VidWlQb3J0KSxcclxuICAgICAgd2VidWlQYXNzd29yZDogYXNTdHJpbmcoc25vd2x1bWEud2VidWlQYXNzd29yZCksXHJcbiAgICAgIHBhc3N3b3JkQXV0bzogYXNCb29sZWFuKHNub3dsdW1hLnBhc3N3b3JkQXV0bywgREVGQVVMVF9DT05GSUcuc25vd2x1bWEucGFzc3dvcmRBdXRvKSxcclxuICAgIH0sXHJcbiAgfVxyXG59XHJcblxyXG4vKipcclxuICogXHU3NTI4XHU5NzYyXHU2NzdGXHU2M0QwXHU0RUE0XHU3Njg0XHU4ODY1XHU0RTAxXHU4OTg2XHU3NkQ2XHU3M0IwXHU2NzA5XHU5MTREXHU3RjZFXHVGRjFBXHU1M0VBXHU4QkE0XHU1MUZBXHU3M0IwXHU0RTE0XHU2NjJGXHU1QjU3XHU3QjI2XHU0RTMyXHU3Njg0XHU1QjU3XHU2QkI1XHVGRjBDXHU1MTc2XHU0RjU5XHU0RkREXHU2MzAxXHU1MzlGXHU1MDNDXHUzMDAyXHJcbiAqIEBwYXJhbSBiYXNlIFx1NzNCMFx1NjcwOVx1OTE0RFx1N0Y2RVx1MzAwMlxyXG4gKiBAcGFyYW0gcGF0Y2ggXHU5NzYyXHU2NzdGXHU2M0QwXHU0RUE0XHU3Njg0XHU2NzJBXHU3N0U1XHU3RUQzXHU2Nzg0XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NTQwOFx1NUU3Nlx1NTQwRVx1NzY4NFx1NjVCMFx1OTE0RFx1N0Y2RVx1RkYwOFx1NEUwRFx1NTE5OVx1NzZEOFx1RkYwOVx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIG1lcmdlQ29uZmlnKGJhc2U6IEx1bWFDb25maWcsIHBhdGNoOiB1bmtub3duKTogTHVtYUNvbmZpZyB7XHJcbiAgY29uc3Qgc3JjID0gKHBhdGNoICYmIHR5cGVvZiBwYXRjaCA9PT0gJ29iamVjdCcgPyBwYXRjaCA6IHt9KSBhcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPlxyXG4gIGNvbnN0IHBpY2sgPSAob2JqOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiwga2V5OiBzdHJpbmcsIGZhbGxiYWNrOiBzdHJpbmcpOiBzdHJpbmcgPT4ge1xyXG4gICAgY29uc3QgdmFsdWUgPSBvYmpba2V5XVxyXG4gICAgcmV0dXJuIHR5cGVvZiB2YWx1ZSA9PT0gJ3N0cmluZycgPyB2YWx1ZS50cmltKCkgOiBmYWxsYmFja1xyXG4gIH1cclxuICBjb25zdCBwaWNrQm9vbGVhbiA9IChvYmo6IFJlY29yZDxzdHJpbmcsIHVua25vd24+LCBrZXk6IHN0cmluZywgZmFsbGJhY2s6IGJvb2xlYW4pOiBib29sZWFuID0+IHtcclxuICAgIGNvbnN0IHZhbHVlID0gb2JqW2tleV1cclxuICAgIHJldHVybiB0eXBlb2YgdmFsdWUgPT09ICdib29sZWFuJyA/IHZhbHVlIDogZmFsbGJhY2tcclxuICB9XHJcbiAgY29uc3QgcGlja1BvcnQgPSAob2JqOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiwga2V5OiBzdHJpbmcsIGZhbGxiYWNrOiBudW1iZXIpOiBudW1iZXIgPT4ge1xyXG4gICAgcmV0dXJuIGFzUG9ydChvYmpba2V5XSwgZmFsbGJhY2spXHJcbiAgfVxyXG4gIGNvbnN0IHNub3dsdW1hID0gKHNyYy5zbm93bHVtYSAmJiB0eXBlb2Ygc3JjLnNub3dsdW1hID09PSAnb2JqZWN0JyA/IHNyYy5zbm93bHVtYSA6IHt9KSBhcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPlxyXG4gIGNvbnN0IGF1dG9TdGFydCA9IHBpY2tCb29sZWFuKHNub3dsdW1hLCAnYXV0b1N0YXJ0JywgYmFzZS5zbm93bHVtYS5hdXRvU3RhcnQpXHJcbiAgcmV0dXJuIHtcclxuICAgIGJvdFFROiBwaWNrKHNyYywgJ2JvdFFRJywgYmFzZS5ib3RRUSksXHJcbiAgICB1c2VyUVE6IHBpY2soc3JjLCAndXNlclFRJywgYmFzZS51c2VyUVEpLFxyXG4gICAgLy8gXHU4MUVBXHU1MkE4XHU2M0E1XHU1MTY1XHU0RjlEXHU4RDU2IFNub3dMdW1hIFx1NTcyOFx1OEZEMFx1ODg0Q1x1RkYxQVx1NkNBMVx1NUYwMFx1ODFFQVx1NTJBOFx1NTQyRlx1NTJBOFx1NjVGNlx1OEZEOVx1NEUyQVx1NUYwMFx1NTE3M1x1NkNBMVx1NjcwOVx1NjEwRlx1NEU0OVx1RkYwQ1x1N0VERlx1NEUwMFx1NjUzNlx1NjIxMCBmYWxzZVxyXG4gICAgYXV0b0F0dGFjaDogYXV0b1N0YXJ0ID8gcGlja0Jvb2xlYW4oc3JjLCAnYXV0b0F0dGFjaCcsIGJhc2UuYXV0b0F0dGFjaCkgOiBmYWxzZSxcclxuICAgIHNub3dsdW1hOiB7XHJcbiAgICAgIGRpcjogcGljayhzbm93bHVtYSwgJ2RpcicsIGJhc2Uuc25vd2x1bWEuZGlyKSxcclxuICAgICAgYXV0b1N0YXJ0LFxyXG4gICAgICB3ZWJ1aVBvcnQ6IHBpY2tQb3J0KHNub3dsdW1hLCAnd2VidWlQb3J0JywgYmFzZS5zbm93bHVtYS53ZWJ1aVBvcnQpLFxyXG4gICAgICB3ZWJ1aVBhc3N3b3JkOiBwaWNrKHNub3dsdW1hLCAnd2VidWlQYXNzd29yZCcsIGJhc2Uuc25vd2x1bWEud2VidWlQYXNzd29yZCksXHJcbiAgICAgIHBhc3N3b3JkQXV0bzogcGlja0Jvb2xlYW4oc25vd2x1bWEsICdwYXNzd29yZEF1dG8nLCBiYXNlLnNub3dsdW1hLnBhc3N3b3JkQXV0byksXHJcbiAgICB9LFxyXG4gIH1cclxufVxyXG5cclxuLyoqXHJcbiAqIFx1OEJGQlx1OTE0RFx1N0Y2RVx1RkYxQVx1NjU4N1x1NEVGNlx1NEUwRFx1NUI1OFx1NTcyOFx1NjIxNlx1NUI1N1x1NkJCNVx1NTc0Rlx1NEU4Nlx1OTBGRFx1OTAwMFx1NTZERVx1OUVEOFx1OEJBNFx1NTAzQ1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTVCOENcdTY1NzRcdTkxNERcdTdGNkVcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBsb2FkQ29uZmlnKCk6IEx1bWFDb25maWcge1xyXG4gIHJldHVybiBub3JtYWxpemVDb25maWcocmVhZEpzb248dW5rbm93bj4oY29uZmlnRmlsZSgpLCBERUZBVUxUX0NPTkZJRykpXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTUxOTlcdTkxNERcdTdGNkVcdUZGMUFcdTUxNDhcdTY1MzZcdTdBODRcdTUxOERcdTg0M0RcdTc2RDhcdUZGMENcdTRGRERcdThCQzFcdTc4QzFcdTc2RDhcdTRFMEFcdTZDMzhcdThGRENcdTY2MkZcdTVCOENcdTY1NzRcdTdFRDNcdTY3ODRcdTMwMDJcclxuICogQHBhcmFtIG5leHQgXHU1Rjg1XHU0RkREXHU1QjU4XHU3Njg0XHU5MTREXHU3RjZFXHVGRjA4XHU1M0VGXHU0RUU1XHU2NjJGXHU0RUZCXHU2MTBGXHU3RUQzXHU2Nzg0XHVGRjA5XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NUI5RVx1OTY0NVx1NTE5OVx1OEZEQlx1NTNCQlx1NzY4NFx1OTE0RFx1N0Y2RVx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIHNhdmVDb25maWcobmV4dDogdW5rbm93bik6IEx1bWFDb25maWcge1xyXG4gIGNvbnN0IGNvbmZpZyA9IG5vcm1hbGl6ZUNvbmZpZyhuZXh0KVxyXG4gIHdyaXRlSnNvbihjb25maWdGaWxlKCksIGNvbmZpZylcclxuICByZXR1cm4gY29uZmlnXHJcbn1cclxuIiwgIi8vIEx1bWEgXHUwMEI3IE9uZUJvdCB2MTEgSFRUUCBcdTUyQThcdTRGNUNcdUZGMUFcdTc2RjRcdThGREUgU25vd0x1bWEgXHU3Njg0IEhUVFAgXHU2M0E1XHU1M0UzXHU1M0QxXHU2RDg4XHU2MDZGXHUzMDAyXHJcbi8vXHJcbi8vIFx1OEZEOVx1OTFDQ1x1NEUwRFx1NUVGQSBXZWJTb2NrZXQgXHU4RkRFXHU2M0E1XHVGRjA4XHU0RThCXHU0RUY2XHU4QkEyXHU5NjA1XHU4RkQ4XHU2Q0ExXHU5MUNEXHU1MTk5XHVGRjA5XHVGRjBDXHU1M0VBXHU1MDVBXHUzMDBDXHU4QzAzXHU0RTAwXHU2QjIxXHU1MkE4XHU0RjVDXHUzMDAxXHU3NzBCXHU4RkQ0XHU1NkRFXHU1MDNDXHUzMDBEXHU4RkQ5XHU0RTAwXHU0RUY2XHU0RThCXHUzMDAyXHJcbi8vIFx1NTczMFx1NTc0MFx1NEUwRSB0b2tlbiBcdTY3NjVcdTgxRUEgU25vd0x1bWEgXHU3Njg0XHU5MTREXHU3RjZFXHVGRjA4XHU4OUMxIHNub3dsdW1hL2RldGVjdC50cyBcdTc2ODQgcmVhZE9uZUJvdEVuZHBvaW50XHVGRjA5XHUzMDAyXHJcblxyXG5pbXBvcnQgdHlwZSB7IE9uZUJvdEVuZHBvaW50IH0gZnJvbSAnLi90eXBlcy5qcydcclxuXHJcbi8qKlxyXG4gKiBcdThDMDNcdTRFMDBcdTZCMjEgT25lQm90IEhUVFAgXHU1MkE4XHU0RjVDXHUzMDAyXHJcbiAqIEBwYXJhbSBlbmRwb2ludCBcdTdGNTFcdTUxNzNcdTU3MzBcdTU3NDBcdUZGMDhcdTVGQzVcdTk4N0JcdTY3MDkgaHR0cFVybFx1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gYWN0aW9uIFx1NTJBOFx1NEY1Q1x1NTQwRFx1RkYwQ1x1NEY4Qlx1NTk4MiBzZW5kX3ByaXZhdGVfbXNnXHUzMDAyXHJcbiAqIEBwYXJhbSBwYXlsb2FkIFx1NTJBOFx1NEY1Q1x1NTNDMlx1NjU3MFx1MzAwMlxyXG4gKiBAcGFyYW0gdGltZW91dE1zIFx1OEQ4NVx1NjVGNlx1RkYwOFx1NkJFQlx1NzlEMlx1RkYwOVx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTdGNTFcdTUxNzNcdThGRDRcdTU2REVcdTc2ODQgSlNPTlx1RkYxQlx1OEZERVx1NEUwRFx1NEUwQSAvIFx1NEUwRFx1NjYyRiBKU09OIFx1NjVGNlx1NjI5Qlx1OTUxOVx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGFzeW5jIGZ1bmN0aW9uIGNhbGxBY3Rpb24oXHJcbiAgZW5kcG9pbnQ6IE9uZUJvdEVuZHBvaW50LFxyXG4gIGFjdGlvbjogc3RyaW5nLFxyXG4gIHBheWxvYWQ6IFJlY29yZDxzdHJpbmcsIHVua25vd24+LFxyXG4gIHRpbWVvdXRNczogbnVtYmVyLFxyXG4pOiBQcm9taXNlPFJlY29yZDxzdHJpbmcsIHVua25vd24+PiB7XHJcbiAgY29uc3QgaGVhZGVyczogUmVjb3JkPHN0cmluZywgc3RyaW5nPiA9IHsgJ2NvbnRlbnQtdHlwZSc6ICdhcHBsaWNhdGlvbi9qc29uJyB9XHJcbiAgaWYgKGVuZHBvaW50Lmh0dHBUb2tlbikgaGVhZGVycy5hdXRob3JpemF0aW9uID0gYEJlYXJlciAke2VuZHBvaW50Lmh0dHBUb2tlbn1gXHJcbiAgY29uc3QgcmVzcG9uc2UgPSBhd2FpdCBmZXRjaChgJHtlbmRwb2ludC5odHRwVXJsLnJlcGxhY2UoL1xcLyskLywgJycpfS8ke2FjdGlvbn1gLCB7XHJcbiAgICBtZXRob2Q6ICdQT1NUJyxcclxuICAgIGhlYWRlcnMsXHJcbiAgICBib2R5OiBKU09OLnN0cmluZ2lmeShwYXlsb2FkKSxcclxuICAgIHNpZ25hbDogQWJvcnRTaWduYWwudGltZW91dCh0aW1lb3V0TXMpLFxyXG4gIH0pXHJcbiAgY29uc3QgdGV4dCA9IGF3YWl0IHJlc3BvbnNlLnRleHQoKVxyXG4gIHRyeSB7XHJcbiAgICBjb25zdCBqc29uID0gSlNPTi5wYXJzZSh0ZXh0KSBhcyB1bmtub3duXHJcbiAgICByZXR1cm4ganNvbiAmJiB0eXBlb2YganNvbiA9PT0gJ29iamVjdCcgPyAoanNvbiBhcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPikgOiB7fVxyXG4gIH0gY2F0Y2gge1xyXG4gICAgdGhyb3cgbmV3IEVycm9yKGBIVFRQICR7cmVzcG9uc2Uuc3RhdHVzfVx1RkYxQVx1N0Y1MVx1NTE3M1x1OEZENFx1NTZERVx1NzY4NFx1NEUwRFx1NjYyRiBKU09OYClcclxuICB9XHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTUzRDZcdTdGNTFcdTUxNzNcdTU0Q0RcdTVFOTRcdTkxQ0NcdTc2ODRcdTRFMDBcdTUzRTVcdThCRERcdUZGMDhcdTU5MzFcdThEMjVcdTY1RjZcdTdFRDlcdTRFM0JcdTRFQkFcdTc3MEJcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIGpzb24gXHU3RjUxXHU1MTczXHU1NENEXHU1RTk0XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1OEJGNFx1NjYwRVx1NjU4N1x1NUI1N1x1RkYxQlx1N0Y1MVx1NTE3M1x1NkNBMVx1N0VEOVx1NUMzMVx1NzUyOFx1OTAxQVx1NzUyOFx1NjNBQVx1OEY5RVx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIGZhaWxUZXh0KGpzb246IFJlY29yZDxzdHJpbmcsIHVua25vd24+KTogc3RyaW5nIHtcclxuICBjb25zdCBtZXNzYWdlID0gdHlwZW9mIGpzb24ubWVzc2FnZSA9PT0gJ3N0cmluZycgPyBqc29uLm1lc3NhZ2UgOiAnJ1xyXG4gIGNvbnN0IHdvcmRpbmcgPSB0eXBlb2YganNvbi53b3JkaW5nID09PSAnc3RyaW5nJyA/IGpzb24ud29yZGluZyA6ICcnXHJcbiAgcmV0dXJuIG1lc3NhZ2UgfHwgd29yZGluZyB8fCAnXHU3RjUxXHU1MTczXHU2Q0ExXHU2NzA5XHU4QkY0XHU2NjBFXHU1MzlGXHU1NkUwJ1xyXG59XHJcblxyXG4vKipcclxuICogXHU2MjhBXHU1MzlGXHU1OUNCXHU5NTE5XHU4QkVGXHU2MkZDXHU2MjEwXHU0RTAwXHU4ODRDXHU1M0VGXHU4QkZCXHU2NTg3XHU2NzJDXHVGRjFBXHU1RTI2XHU5NTE5XHU4QkVGXHU3QzdCXHU1NzhCXHUzMDAxXHU2RDg4XHU2MDZGXHU1NDhDIGNhdXNlXHVGRjA4ZmV0Y2ggXHU3Njg0XHU3NzFGXHU1QjlFXHU1MzlGXHU1NkUwXHU4NUNGXHU1NzI4IGNhdXNlIFx1OTFDQ1x1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gZXJyb3IgY2F0Y2ggXHU1MjMwXHU3Njg0XHU0RUZCXHU2MTBGXHU1MDNDXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NEUwMFx1ODg0Q1x1OEJGNFx1NjYwRVx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIGVycm9yRGV0YWlsKGVycm9yOiB1bmtub3duKTogc3RyaW5nIHtcclxuICBpZiAoIShlcnJvciBpbnN0YW5jZW9mIEVycm9yKSkgcmV0dXJuIFN0cmluZyhlcnJvcilcclxuICBjb25zdCBjYXVzZSA9IChlcnJvciBhcyB7IGNhdXNlPzogdW5rbm93biB9KS5jYXVzZVxyXG4gIGNvbnN0IGNhdXNlVGV4dCA9IGNhdXNlIGluc3RhbmNlb2YgRXJyb3IgPyBjYXVzZS5tZXNzYWdlIDogY2F1c2UgPyBTdHJpbmcoY2F1c2UpIDogJydcclxuICByZXR1cm4gY2F1c2VUZXh0ID8gYCR7ZXJyb3IubmFtZX06ICR7ZXJyb3IubWVzc2FnZX1cdUZGMDhcdTUzOUZcdTU2RTBcdUZGMUEke2NhdXNlVGV4dH1cdUZGMDlgIDogYCR7ZXJyb3IubmFtZX06ICR7ZXJyb3IubWVzc2FnZX1gXHJcbn1cclxuIiwgIi8vIEx1bWEgXHUwMEI3IFNub3dMdW1hIFx1NjhDMFx1NkQ0Qlx1RkYxQVx1NEUzQlx1NEVCQVx1ODFFQVx1NURGMVx1ODlFM1x1NTM4Qlx1NTk3RFx1NzY4NFx1OTBBM1x1NEVGRFx1NTcyOFx1NEUwRFx1NTcyOFx1MzAwMVx1NUI4M1x1NzY4NCBPbmVCb3QgXHU3QUVGXHU1M0UzXHU1NDhDIHRva2VuIFx1NjYyRlx1NTkxQVx1NUMxMVx1MzAwMVx1N0Y1MVx1NTE3M1x1NkQzQlx1NkNBMVx1NkQzQlx1MzAwMlxyXG4vL1xyXG4vLyBcdTUzRUFcdTMwMENcdTc3MEJcdTMwMERcdTRFMERcdTMwMENcdTdCQTFcdTMwMERcdUZGMUFcdTRFMERcdTRFMEJcdThGN0RcdTMwMDFcdTRFMERcdTg5RTNcdTUzOEJcdTMwMDFcdTRFMERcdTU0MkZcdTUyQThcdTMwMDFcdTRFMERcdTY2RkZcdTRFM0JcdTRFQkFcdTU0MENcdTYxMEZcdTUzNEZcdThCQUVcdUZGMDhFVUxBIDUuNCBcdTc2ODRcdThGQjlcdTc1NENcdUZGMDlcdTMwMDJcclxuLy8gXHU1NDJGXHU1MDVDXHUzMDAxXHU2Q0U4XHU1MTY1XHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU2NTNFXHU1NzI4IG1hbmFnZXIudHNcdUZGMDhcdTRFMEJcdTRFMDBcdTk2MzZcdTZCQjVcdUZGMDlcdUZGMENcdThGRDlcdTkxQ0NcdTUzRUFcdTYzRDBcdTRGOUJcdTY3MDBcdTVDMEZcdThGREVcdTYzQTVcdTk1RURcdTczQUZcdTg5ODFcdTc1MjhcdTc2ODRcdThCRkJcdTgwRkRcdTUyOUJcdTMwMDJcclxuXHJcbmltcG9ydCBuZXQgZnJvbSAnbm9kZTpuZXQnXHJcbmltcG9ydCB7IGV4aXN0c1N5bmMsIHJlYWRGaWxlU3luYyB9IGZyb20gJ25vZGU6ZnMnXHJcbmltcG9ydCB7IGpvaW4gfSBmcm9tICdub2RlOnBhdGgnXHJcblxyXG5pbXBvcnQgeyByZWdpc3RlclNlY3JldCB9IGZyb20gJy4uLy4uL2NvcmUvcmVkYWN0LmpzJ1xyXG5pbXBvcnQgdHlwZSB7IE9uZUJvdEVuZHBvaW50IH0gZnJvbSAnLi4vdHlwZXMuanMnXHJcblxyXG4vKiogU25vd0x1bWEgXHU3Njg0XHU0RTBCXHU4RjdEXHU1NzMwXHU1NzQwXHVGRjFBXHU5NzYyXHU2NzdGXHU0RTBBXHU3RUQ5XHU0RTNCXHU0RUJBXHU2MzA3XHU4REVGXHU3NTI4XHUzMDAyICovXHJcbmV4cG9ydCBjb25zdCBET1dOTE9BRF9QQUdFID0gJ2h0dHBzOi8vZ2l0aHViLmNvbS9Tbm93THVtYS9Tbm93THVtYS9yZWxlYXNlcy9sYXRlc3QnXHJcblxyXG4vKiogXHU1Qjg5XHU4OEM1XHU2OEMwXHU2RDRCXHU3RUQzXHU2NzlDXHVGRjFBXHU1QjU3XHU2QkI1XHU2MDUyXHU1QjlBXHU1QjU4XHU1NzI4XHVGRjBDXHU4OEM1XHU2Q0ExXHU4OEM1XHU3NzBCIGluc3RhbGxlZFx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIEluc3RhbGxJbmZvIHtcclxuICAvKiogXHU3NkVFXHU1RjU1XHU5MUNDXHU2NzA5XHU2Q0ExXHU2NzA5IGluZGV4Lm1qc1x1MzAwMiAqL1xyXG4gIGluc3RhbGxlZDogYm9vbGVhblxyXG4gIC8qKiBcdTZDQTFcdTg4QzUgLyBcdTg4QzVcdTVGOTdcdTRFMERcdTVCRjlcdTc2ODRcdTUzOUZcdTU2RTBcdUZGMUJcdTg4QzVcdTU5N0RcdTRFODZcdTY2MkZcdTdBN0FcdTRFMzJcdTMwMDIgKi9cclxuICByZWFzb246IHN0cmluZ1xyXG4gIC8qKiBcdTg5QzRcdTgzMDNcdTUzMTZcdTU0MEVcdTc2ODRcdTc2RUVcdTVGNTVcdThERUZcdTVGODRcdTMwMDIgKi9cclxuICBkaXI6IHN0cmluZ1xyXG4gIC8qKiBcdTUxNjVcdTUzRTNcdTY1ODdcdTRFRjZcdTdFRERcdTVCRjlcdThERUZcdTVGODRcdTMwMDIgKi9cclxuICBlbnRyeTogc3RyaW5nXHJcbiAgLyoqIFx1ODFFQVx1NUUyNlx1NzY4NCBub2RlLmV4ZVx1RkYxQlx1N0E3QSA9IFx1NzUyOFx1NUJCRlx1NEUzQlx1OEZEQlx1N0EwQlx1NzY4NCBOb2RlIFx1NTQyRlx1NTJBOFx1MzAwMiAqL1xyXG4gIG5vZGVFeGU6IHN0cmluZ1xyXG4gIC8qKiBcdTcyNDhcdTY3MkNcdTUzRjdcdUZGMENcdThCRkJcdTRFMERcdTUyMzBcdTVDMzFcdTY2MkYgJz8nXHUzMDAyICovXHJcbiAgdmVyc2lvbjogc3RyaW5nXHJcbn1cclxuXHJcbi8qKiBcdTRFQ0UgU25vd0x1bWEgXHU5MTREXHU3RjZFXHU5MUNDXHU4QkZCXHU1MUZBXHU2NzY1XHU3Njg0XHU3RjUxXHU1MTczXHU1NzMwXHU1NzQwXHVGRjA4XHU1RTI2IGZvdW5kIFx1ODg2OFx1NzkzQVx1ODFGM1x1NUMxMVx1OEJGQlx1NTIzMFx1NEUwMFx1NEUyQVx1RkYwOVx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIERldGVjdGVkRW5kcG9pbnQgZXh0ZW5kcyBPbmVCb3RFbmRwb2ludCB7XHJcbiAgZm91bmQ6IGJvb2xlYW5cclxufVxyXG5cclxuLyoqXHJcbiAqIFx1OEJGQiBKU09OIFx1NjU4N1x1NEVGNlx1RkYwQ1x1NTc0Rlx1NjM4OVx1NUMzMVx1OEZENFx1NTZERSBudWxsXHVGRjA4U25vd0x1bWEgXHU3Njg0XHU5MTREXHU3RjZFXHU1M0VGXHU4MEZEXHU4OEFCXHU0RUJBXHU2MjRCXHU2NTM5XHU4RkM3XHVGRjA5XHUzMDAyXHJcbiAqIEBwYXJhbSBmaWxlIFx1NjU4N1x1NEVGNlx1OERFRlx1NUY4NFx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTg5RTNcdTY3OTBcdTdFRDNcdTY3OUNcdTYyMTYgbnVsbFx1MzAwMlxyXG4gKi9cclxuZnVuY3Rpb24gcmVhZEpzb25TYWZlKGZpbGU6IHN0cmluZyk6IHVua25vd24ge1xyXG4gIHRyeSB7XHJcbiAgICBsZXQgdGV4dCA9IHJlYWRGaWxlU3luYyhmaWxlLCAndXRmOCcpXHJcbiAgICBpZiAodGV4dC5jaGFyQ29kZUF0KDApID09PSAweGZlZmYpIHRleHQgPSB0ZXh0LnNsaWNlKDEpXHJcbiAgICByZXR1cm4gSlNPTi5wYXJzZSh0ZXh0KVxyXG4gIH0gY2F0Y2gge1xyXG4gICAgcmV0dXJuIG51bGxcclxuICB9XHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTUzRDZcdTVCRjlcdThDNjFcdTRFMEFcdTc2ODRcdTY3RDBcdTRFMkFcdTVCNTBcdTVCRjlcdThDNjFcdUZGMDhcdTRFMERcdTY2MkZcdTVCRjlcdThDNjFcdTVDMzFcdTdFRDlcdTdBN0FcdTVCRjlcdThDNjFcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIHZhbHVlIFx1NjcyQVx1NzdFNVx1NTAzQ1x1MzAwMlxyXG4gKiBAcGFyYW0ga2V5IFx1OTUyRVx1NTQwRFx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTVCNTBcdTVCRjlcdThDNjFcdUZGMENcdTRGRERcdThCQzFcdTUzRUZcdTVCODlcdTUxNjhcdThCRkJcdTVDNUVcdTYwMjdcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIG9iamVjdEF0KHZhbHVlOiB1bmtub3duLCBrZXk6IHN0cmluZyk6IFJlY29yZDxzdHJpbmcsIHVua25vd24+IHtcclxuICBpZiAoIXZhbHVlIHx8IHR5cGVvZiB2YWx1ZSAhPT0gJ29iamVjdCcpIHJldHVybiB7fVxyXG4gIGNvbnN0IGNoaWxkID0gKHZhbHVlIGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+KVtrZXldXHJcbiAgcmV0dXJuIGNoaWxkICYmIHR5cGVvZiBjaGlsZCA9PT0gJ29iamVjdCcgPyAoY2hpbGQgYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj4pIDoge31cclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NTNENlx1NUJGOVx1OEM2MVx1NEUwQVx1NzY4NFx1NUI1N1x1N0IyNlx1NEUzMlx1NUI1N1x1NkJCNVx1MzAwMlxyXG4gKiBAcGFyYW0gdmFsdWUgXHU2NzJBXHU3N0U1XHU1MDNDXHUzMDAyXHJcbiAqIEBwYXJhbSBrZXkgXHU5NTJFXHU1NDBEXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NUI1N1x1N0IyNlx1NEUzMlx1RkYxQlx1NEUwRFx1NjYyRlx1NUI1N1x1N0IyNlx1NEUzMlx1NjVGNlx1N0VEOVx1N0E3QVx1NEUzMlx1MzAwMlxyXG4gKi9cclxuZnVuY3Rpb24gc3RyaW5nQXQodmFsdWU6IHVua25vd24sIGtleTogc3RyaW5nKTogc3RyaW5nIHtcclxuICBpZiAoIXZhbHVlIHx8IHR5cGVvZiB2YWx1ZSAhPT0gJ29iamVjdCcpIHJldHVybiAnJ1xyXG4gIGNvbnN0IGNoaWxkID0gKHZhbHVlIGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+KVtrZXldXHJcbiAgcmV0dXJuIHR5cGVvZiBjaGlsZCA9PT0gJ3N0cmluZycgPyBjaGlsZCA6ICcnXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTUzRDZcdTY1NzBcdTdFQzRcdTkxQ0NcdTdCMkNcdTRFMDBcdTRFMkFcdTMwMENlbmFibGUgXHU0RTBEXHU0RTNBIGZhbHNlXHUzMDBEXHU3Njg0XHU1MTQzXHU3RDIwXHVGRjFCXHU5MEZEXHU2Q0ExXHU2NzA5XHU1QzMxXHU5MDAwXHU1NkRFXHU3QjJDXHU0RTAwXHU0RTJBXHU1MTQzXHU3RDIwXHUzMDAyXHJcbiAqIEBwYXJhbSBsaXN0IFx1NjcyQVx1NzdFNVx1NTAzQ1x1RkYwOFx1NjcxRlx1NjcxQlx1NjYyRlx1NjU3MFx1N0VDNFx1RkYwOVx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTYyN0VcdTUyMzBcdTc2ODRcdTUxNDNcdTdEMjBcdUZGMUJcdTZDQTFcdTY3MDlcdTUyMTkgbnVsbFx1MzAwMlxyXG4gKi9cclxuZnVuY3Rpb24gcGlja1NlcnZlcihsaXN0OiB1bmtub3duKTogUmVjb3JkPHN0cmluZywgdW5rbm93bj4gfCBudWxsIHtcclxuICBpZiAoIUFycmF5LmlzQXJyYXkobGlzdCkpIHJldHVybiBudWxsXHJcbiAgY29uc3QgaXRlbXMgPSBsaXN0LmZpbHRlcigoaXRlbSk6IGl0ZW0gaXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj4gPT4gQm9vbGVhbihpdGVtKSAmJiB0eXBlb2YgaXRlbSA9PT0gJ29iamVjdCcpXHJcbiAgcmV0dXJuIGl0ZW1zLmZpbmQoKGl0ZW0pID0+IGl0ZW0uZW5hYmxlICE9PSBmYWxzZSkgPz8gaXRlbXNbMF0gPz8gbnVsbFxyXG59XHJcblxyXG4vKipcclxuICogXHU2OEMwXHU2RDRCIFNub3dMdW1hIFx1NjYyRlx1NTQyNlx1ODhDNVx1NTk3RFx1MzAwMlxyXG4gKiBAcGFyYW0gZGlyIFx1NEUzQlx1NEVCQVx1NTg2Qlx1NzY4NFx1NzZFRVx1NUY1NVx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTY4QzBcdTZENEJcdTdFRDNcdTY3OUNcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBkZXRlY3RJbnN0YWxsKGRpcjogc3RyaW5nKTogSW5zdGFsbEluZm8ge1xyXG4gIGNvbnN0IHRhcmdldCA9IFN0cmluZyhkaXIgfHwgJycpLnRyaW0oKVxyXG4gIGlmICghdGFyZ2V0KSByZXR1cm4geyBpbnN0YWxsZWQ6IGZhbHNlLCByZWFzb246ICdcdThGRDhcdTZDQTFcdTU4NkIgU25vd0x1bWEgXHU3NkVFXHU1RjU1JywgZGlyOiAnJywgZW50cnk6ICcnLCBub2RlRXhlOiAnJywgdmVyc2lvbjogJycgfVxyXG4gIGlmICgvW15cXHgwMC1cXHg3Zl0vLnRlc3QodGFyZ2V0KSkge1xyXG4gICAgcmV0dXJuIHtcclxuICAgICAgaW5zdGFsbGVkOiBmYWxzZSxcclxuICAgICAgcmVhc29uOiAnXHU3NkVFXHU1RjU1XHU5MUNDXHU2NzA5XHU0RTJEXHU2NTg3XHVGRjBDXHU4QkY3XHU2MzYyXHU2MjEwXHU3RUFGXHU4MkYxXHU2NTg3XHU4REVGXHU1Rjg0XHVGRjA4XHU0RjhCXHU1OTgyIEQ6XFxcXFNub3dMdW1hXHVGRjA5JyxcclxuICAgICAgZGlyOiB0YXJnZXQsXHJcbiAgICAgIGVudHJ5OiAnJyxcclxuICAgICAgbm9kZUV4ZTogJycsXHJcbiAgICAgIHZlcnNpb246ICcnLFxyXG4gICAgfVxyXG4gIH1cclxuICBjb25zdCBlbnRyeSA9IGpvaW4odGFyZ2V0LCAnaW5kZXgubWpzJylcclxuICBpZiAoIWV4aXN0c1N5bmMoZW50cnkpKSB7XHJcbiAgICByZXR1cm4ge1xyXG4gICAgICBpbnN0YWxsZWQ6IGZhbHNlLFxyXG4gICAgICByZWFzb246IGBcdTU3MjggJHt0YXJnZXR9IFx1OTFDQ1x1NkNBMVx1NjI3RVx1NTIzMCBpbmRleC5tanNcdUZGMENcdThCRjdcdTc4NkVcdThCQTQgU25vd0x1bWEgXHU3NkVFXHU1RjU1XHU0RjREXHU3RjZFYCxcclxuICAgICAgZGlyOiB0YXJnZXQsXHJcbiAgICAgIGVudHJ5OiAnJyxcclxuICAgICAgbm9kZUV4ZTogJycsXHJcbiAgICAgIHZlcnNpb246ICcnLFxyXG4gICAgfVxyXG4gIH1cclxuICBjb25zdCBub2RlRXhlID0gam9pbih0YXJnZXQsICdub2RlLmV4ZScpXHJcbiAgY29uc3QgcmVsZWFzZSA9IHJlYWRKc29uU2FmZShqb2luKHRhcmdldCwgJ3JlbGVhc2UuanNvbicpKVxyXG4gIGNvbnN0IHBrZyA9IHJlYWRKc29uU2FmZShqb2luKHRhcmdldCwgJ3BhY2thZ2UuanNvbicpKVxyXG4gIGNvbnN0IHZlcnNpb24gPSBzdHJpbmdBdChyZWxlYXNlLCAndmVyc2lvbicpIHx8IHN0cmluZ0F0KHBrZywgJ3ZlcnNpb24nKSB8fCAnPydcclxuICByZXR1cm4geyBpbnN0YWxsZWQ6IHRydWUsIHJlYXNvbjogJycsIGRpcjogdGFyZ2V0LCBlbnRyeSwgbm9kZUV4ZTogZXhpc3RzU3luYyhub2RlRXhlKSA/IG5vZGVFeGUgOiAnJywgdmVyc2lvbiB9XHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTRFQ0UgU25vd0x1bWEgXHU3Njg0XHU5MTREXHU3RjZFXHU5MUNDXHU4QkZCXHU1MUZBXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU3Njg0IE9uZUJvdCBIVFRQIC8gV1MgXHU1NzMwXHU1NzQwXHU0RTBFIHRva2VuXHUzMDAyXHJcbiAqIFx1NTM1NVx1NTNGN1x1ODk4Nlx1NzZENlx1NjU4N1x1NEVGNiBvbmVib3RfPHVpbj4uanNvbiBcdTkxQ0MgbW9kZT1zbmFwc2hvdCBcdTY1RjZcdTg4NjhcdTc5M0FcdTMwMENcdTY1NzRcdTRFRkRcdTVGRUJcdTcxNjdcdTMwMERcdUZGMENcdTRFMERcdTUxOERcdTU0OENcdTUxNjhcdTVDNDBcdTUzRTBcdTUyQTBcdTMwMDJcclxuICogQHBhcmFtIGRpciBTbm93THVtYSBcdTc2RUVcdTVGNTVcdTMwMDJcclxuICogQHBhcmFtIHVpbiBcdTY3M0FcdTU2NjhcdTRFQkEgUVEgXHU1M0Y3XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NTczMFx1NTc0MFx1RkYxQlx1NEUwMFx1NEUyQVx1OTBGRFx1NkNBMVx1OEJGQlx1NTIzMFx1NjVGNiBmb3VuZD1mYWxzZVx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIHJlYWRPbmVCb3RFbmRwb2ludChkaXI6IHN0cmluZywgdWluOiBzdHJpbmcpOiBEZXRlY3RlZEVuZHBvaW50IHtcclxuICBjb25zdCBjZmdEaXIgPSBqb2luKFN0cmluZyhkaXIgfHwgJycpLnRyaW0oKSwgJ2NvbmZpZycpXHJcbiAgY29uc3QgZ2xvYmFsID0gcmVhZEpzb25TYWZlKGpvaW4oY2ZnRGlyLCAnb25lYm90Lmpzb24nKSlcclxuICBjb25zdCBwZXIgPSByZWFkSnNvblNhZmUoam9pbihjZmdEaXIsIGBvbmVib3RfJHtTdHJpbmcodWluIHx8ICcnKS50cmltKCl9Lmpzb25gKSlcclxuICBjb25zdCBzbmFwc2hvdCA9IHN0cmluZ0F0KHBlciwgJ21vZGUnKSA9PT0gJ3NuYXBzaG90J1xyXG4gIGNvbnN0IHNvdXJjZXMgPSBzbmFwc2hvdCA/IFtwZXJdIDogW2dsb2JhbCwgcGVyXS5maWx0ZXIoKGl0ZW0pID0+IGl0ZW0gIT09IG51bGwpXHJcbiAgbGV0IGh0dHA6IFJlY29yZDxzdHJpbmcsIHVua25vd24+IHwgbnVsbCA9IG51bGxcclxuICBsZXQgd3M6IFJlY29yZDxzdHJpbmcsIHVua25vd24+IHwgbnVsbCA9IG51bGxcclxuICBmb3IgKGNvbnN0IHNvdXJjZSBvZiBzb3VyY2VzKSB7XHJcbiAgICBjb25zdCBuZXR3b3JrcyA9IG9iamVjdEF0KHNvdXJjZSwgJ25ldHdvcmtzJylcclxuICAgIGNvbnN0IGZvdW5kSHR0cCA9IHBpY2tTZXJ2ZXIobmV0d29ya3MuaHR0cFNlcnZlcnMpXHJcbiAgICBjb25zdCBmb3VuZFdzID0gcGlja1NlcnZlcihuZXR3b3Jrcy53c1NlcnZlcnMpXHJcbiAgICBpZiAoZm91bmRIdHRwKSBodHRwID0gZm91bmRIdHRwXHJcbiAgICBpZiAoZm91bmRXcykgd3MgPSBmb3VuZFdzXHJcbiAgfVxyXG4gIGNvbnN0IGh0dHBTZXJ2ZXI6IFJlY29yZDxzdHJpbmcsIHVua25vd24+IHwgbnVsbCA9IGh0dHBcclxuICBjb25zdCB3c1NlcnZlcjogUmVjb3JkPHN0cmluZywgdW5rbm93bj4gfCBudWxsID0gd3NcclxuXHJcbiAgLyoqXHJcbiAgICogXHU3NkQxXHU1NDJDXHU1NzI4IDAuMC4wLjAgLyA6OiBcdTY1RjZcdTYzNjJcdTYyMTBcdTY3MkNcdTY3M0FcdTU2REVcdTczQUZcdTU3MzBcdTU3NDBcdTMwMDJcclxuICAgKiBAcGFyYW0gc2VydmVyIFx1OTE0RFx1N0Y2RVx1OTFDQ1x1NzY4NFx1NjcwRFx1NTJBMVx1OTg3OVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NTNFRlx1NzUyOFx1NEU4RVx1OEZERVx1NjNBNVx1NzY4NCBob3N0XHUzMDAyXHJcbiAgICovXHJcbiAgY29uc3QgaG9zdE9mID0gKHNlcnZlcjogUmVjb3JkPHN0cmluZywgdW5rbm93bj4gfCBudWxsKTogc3RyaW5nID0+IHtcclxuICAgIGNvbnN0IGhvc3QgPSBzdHJpbmdBdChzZXJ2ZXIsICdob3N0JylcclxuICAgIHJldHVybiAhaG9zdCB8fCBob3N0ID09PSAnMC4wLjAuMCcgfHwgaG9zdCA9PT0gJzo6JyA/ICcxMjcuMC4wLjEnIDogaG9zdFxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU1M0Q2XHU2NzBEXHU1MkExXHU5ODc5XHU5MUNDXHU3Njg0XHU3QUVGXHU1M0UzXHVGRjA4XHU1M0VGXHU4MEZEXHU2NjJGXHU2NTcwXHU1QjU3XHU2MjE2XHU1QjU3XHU3QjI2XHU0RTMyXHVGRjA5XHUzMDAyXHJcbiAgICogQHBhcmFtIHNlcnZlciBcdTkxNERcdTdGNkVcdTkxQ0NcdTc2ODRcdTY3MERcdTUyQTFcdTk4NzlcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTdBRUZcdTUzRTNcdTVCNTdcdTdCMjZcdTRFMzJcdUZGMUJcdThCRkJcdTRFMERcdTUyMzBcdTdFRDlcdTdBN0FcdTRFMzJcdTMwMDJcclxuICAgKi9cclxuICBjb25zdCBwb3J0T2YgPSAoc2VydmVyOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiB8IG51bGwpOiBzdHJpbmcgPT4ge1xyXG4gICAgaWYgKCFzZXJ2ZXIpIHJldHVybiAnJ1xyXG4gICAgY29uc3QgcG9ydCA9IHNlcnZlci5wb3J0XHJcbiAgICByZXR1cm4gdHlwZW9mIHBvcnQgPT09ICdudW1iZXInID8gU3RyaW5nKHBvcnQpIDogdHlwZW9mIHBvcnQgPT09ICdzdHJpbmcnID8gcG9ydCA6ICcnXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTUzRDZcdTY3MERcdTUyQTFcdTk4NzlcdTkxQ0NcdTc2ODQgcGF0aFx1RkYwOCcvJyBcdTdCNDlcdTRFOEVcdTZDQTFcdTY3MDlcdUZGMDlcdTMwMDJcclxuICAgKiBAcGFyYW0gc2VydmVyIFx1OTE0RFx1N0Y2RVx1OTFDQ1x1NzY4NFx1NjcwRFx1NTJBMVx1OTg3OVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NEVFNSAvIFx1NUYwMFx1NTkzNFx1NzY4NFx1OERFRlx1NUY4NFx1NjIxNlx1N0E3QVx1NEUzMlx1MzAwMlxyXG4gICAqL1xyXG4gIGNvbnN0IHBhdGhPZiA9IChzZXJ2ZXI6IFJlY29yZDxzdHJpbmcsIHVua25vd24+IHwgbnVsbCk6IHN0cmluZyA9PiB7XHJcbiAgICBjb25zdCBwYXRoID0gc3RyaW5nQXQoc2VydmVyLCAncGF0aCcpXHJcbiAgICByZXR1cm4gcGF0aCAmJiBwYXRoICE9PSAnLycgPyAocGF0aC5zdGFydHNXaXRoKCcvJykgPyBwYXRoIDogYC8ke3BhdGh9YCkgOiAnJ1xyXG4gIH1cclxuXHJcbiAgY29uc3QgaHR0cFBvcnQgPSBwb3J0T2YoaHR0cFNlcnZlcilcclxuICBjb25zdCB3c1BvcnQgPSBwb3J0T2Yod3NTZXJ2ZXIpXHJcbiAgY29uc3QgaHR0cFRva2VuID0gc3RyaW5nQXQoaHR0cFNlcnZlciwgJ2FjY2Vzc1Rva2VuJylcclxuICBjb25zdCB3c1Rva2VuID0gc3RyaW5nQXQod3NTZXJ2ZXIsICdhY2Nlc3NUb2tlbicpXHJcbiAgcmVnaXN0ZXJTZWNyZXQoaHR0cFRva2VuKVxyXG4gIHJlZ2lzdGVyU2VjcmV0KHdzVG9rZW4pXHJcbiAgcmV0dXJuIHtcclxuICAgIGh0dHBVcmw6IGh0dHBQb3J0ID8gYGh0dHA6Ly8ke2hvc3RPZihodHRwU2VydmVyKX06JHtodHRwUG9ydH0ke3BhdGhPZihodHRwU2VydmVyKX1gIDogJycsXHJcbiAgICB3c1VybDogd3NQb3J0ID8gYHdzOi8vJHtob3N0T2Yod3NTZXJ2ZXIpfToke3dzUG9ydH0ke3BhdGhPZih3c1NlcnZlcil9YCA6ICcnLFxyXG4gICAgaHR0cFRva2VuLFxyXG4gICAgd3NUb2tlbixcclxuICAgIGZvdW5kOiBCb29sZWFuKGh0dHBQb3J0IHx8IHdzUG9ydCksXHJcbiAgfVxyXG59XHJcblxyXG4vKipcclxuICogXHU0RUNFXHU1NzMwXHU1NzQwXHU5MUNDXHU2MkM2IGhvc3QgLyBwb3J0XHVGRjA4XHU2M0EyXHU3QUVGXHU1M0UzXHU3NTI4XHVGRjA5XHUzMDAyXHJcbiAqIEBwYXJhbSB1cmwgaHR0cChzKS93cyhzKSBcdTU3MzBcdTU3NDBcdTMwMDJcclxuICogQHJldHVybnMgaG9zdCBcdTRFMEUgcG9ydFx1RkYxQlx1ODlFM1x1Njc5MFx1NEUwRFx1NTFGQVx1Njc2NVx1N0VEOSBudWxsXHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gZW5kcG9pbnRIb3N0UG9ydCh1cmw6IHN0cmluZyk6IHsgaG9zdDogc3RyaW5nOyBwb3J0OiBudW1iZXIgfSB8IG51bGwge1xyXG4gIHRyeSB7XHJcbiAgICBjb25zdCBwYXJzZWQgPSBuZXcgVVJMKFN0cmluZyh1cmwgfHwgJycpKVxyXG4gICAgY29uc3QgcG9ydCA9IE51bWJlcihwYXJzZWQucG9ydCB8fCAocGFyc2VkLnByb3RvY29sID09PSAnaHR0cHM6JyB8fCBwYXJzZWQucHJvdG9jb2wgPT09ICd3c3M6JyA/IDQ0MyA6IDgwKSlcclxuICAgIHJldHVybiBwYXJzZWQuaG9zdG5hbWUgJiYgcG9ydCA/IHsgaG9zdDogcGFyc2VkLmhvc3RuYW1lLCBwb3J0IH0gOiBudWxsXHJcbiAgfSBjYXRjaCB7XHJcbiAgICByZXR1cm4gbnVsbFxyXG4gIH1cclxufVxyXG5cclxuLyoqXHJcbiAqIFx1OEZEOVx1NEUyQVx1N0FFRlx1NTNFM1x1NzNCMFx1NTcyOFx1ODBGRFx1NEUwRFx1ODBGRFx1OEZERVx1NEUwQVx1RkYwOFx1ODBGRFx1OEZERSA9IFx1NjcwOVx1N0EwQlx1NUU4Rlx1NTcyOFx1NzZEMVx1NTQyQ1x1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gdGFyZ2V0IGhvc3QgXHU0RTBFIHBvcnRcdTMwMDJcclxuICogQHBhcmFtIG9wdGlvbnMudGltZW91dE1zIFx1OEZERVx1NjNBNVx1OEQ4NVx1NjVGNlx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTY2MkZcdTU0MjZcdThGREVcdTVGOTdcdTRFMEFcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBwb3J0T3BlbihcclxuICB0YXJnZXQ6IHsgaG9zdDogc3RyaW5nOyBwb3J0OiBudW1iZXIgfSxcclxuICBvcHRpb25zOiB7IHRpbWVvdXRNcz86IG51bWJlciB9ID0ge30sXHJcbik6IFByb21pc2U8Ym9vbGVhbj4ge1xyXG4gIGNvbnN0IHRpbWVvdXRNcyA9IG9wdGlvbnMudGltZW91dE1zID8/IDgwMFxyXG4gIHJldHVybiBuZXcgUHJvbWlzZTxib29sZWFuPigocmVzb2x2ZSkgPT4ge1xyXG4gICAgbGV0IHNldHRsZWQgPSBmYWxzZVxyXG4gICAgY29uc3Qgc29ja2V0ID0gbmV0LmNvbm5lY3QoeyBob3N0OiB0YXJnZXQuaG9zdCwgcG9ydDogdGFyZ2V0LnBvcnQgfSlcclxuICAgIC8qKlxyXG4gICAgICogXHU2NTM2XHU1QzNFXHVGRjFBXHU0RkREXHU4QkMxXHU1M0VBIHJlc29sdmUgXHU0RTAwXHU2QjIxXHVGRjBDXHU1RTc2XHU5NTAwXHU2QkMxXHU2M0EyXHU2RDRCXHU3NTI4XHU3Njg0XHU4RkRFXHU2M0E1XHUzMDAyXHJcbiAgICAgKiBAcGFyYW0gdmFsdWUgXHU3RUQzXHU2NzlDXHUzMDAyXHJcbiAgICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICAgICAqL1xyXG4gICAgY29uc3QgZmluaXNoID0gKHZhbHVlOiBib29sZWFuKTogdm9pZCA9PiB7XHJcbiAgICAgIGlmIChzZXR0bGVkKSByZXR1cm5cclxuICAgICAgc2V0dGxlZCA9IHRydWVcclxuICAgICAgc29ja2V0LmRlc3Ryb3koKVxyXG4gICAgICByZXNvbHZlKHZhbHVlKVxyXG4gICAgfVxyXG4gICAgc29ja2V0LnNldFRpbWVvdXQodGltZW91dE1zLCAoKSA9PiBmaW5pc2goZmFsc2UpKVxyXG4gICAgc29ja2V0Lm9uY2UoJ2Nvbm5lY3QnLCAoKSA9PiBmaW5pc2godHJ1ZSkpXHJcbiAgICBzb2NrZXQub25jZSgnZXJyb3InLCAoKSA9PiBmaW5pc2goZmFsc2UpKVxyXG4gIH0pXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTdGNTFcdTUxNzNcdTY2MkZcdTRFMERcdTY2MkZcdTc3MUZcdTc2ODRcdTZEM0JcdTc3NDBcdUZGMDhcdTRFMERcdTUzRUFcdTc3MEJcdTdBRUZcdTUzRTNcdUZGMENcdTgwMENcdTY2MkZcdTc3MUZcdTgwRkRcdTU2REVcdTRFMDBcdTZCMjEgT25lQm90IFx1OEJGN1x1NkM0Mlx1RkYwOVx1MzAwMlxyXG4gKiBcdTc1MjhcdTY3NjVcdTUyMjRcdTY1QURcdTMwMENcdTVERjJcdTdFQ0ZcdTY3MDlcdTRFMDBcdTRFMkEgU25vd0x1bWEgXHU1NzI4XHU4REQxXHVGRjBDXHU3NkY0XHU2M0E1XHU1OTBEXHU3NTI4XHUzMDBEXHUzMDAyXHJcbiAqIEBwYXJhbSBlbmRwb2ludCBcdTdGNTFcdTUxNzNcdTU3MzBcdTU3NDBcdTMwMDJcclxuICogQHBhcmFtIG9wdGlvbnMudGltZW91dE1zIFx1OEQ4NVx1NjVGNlx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTY2MkZcdTU0MjZcdTUzRUZcdTc1MjhcdTMwMDJcclxuICovXHJcbmV4cG9ydCBhc3luYyBmdW5jdGlvbiBnYXRld2F5SGVhbHRoeShlbmRwb2ludDogT25lQm90RW5kcG9pbnQsIG9wdGlvbnM6IHsgdGltZW91dE1zPzogbnVtYmVyIH0gPSB7fSk6IFByb21pc2U8Ym9vbGVhbj4ge1xyXG4gIGlmICghZW5kcG9pbnQuaHR0cFVybCkgcmV0dXJuIGZhbHNlXHJcbiAgdHJ5IHtcclxuICAgIGNvbnN0IGhlYWRlcnM6IFJlY29yZDxzdHJpbmcsIHN0cmluZz4gPSB7ICdjb250ZW50LXR5cGUnOiAnYXBwbGljYXRpb24vanNvbicgfVxyXG4gICAgaWYgKGVuZHBvaW50Lmh0dHBUb2tlbikgaGVhZGVycy5hdXRob3JpemF0aW9uID0gYEJlYXJlciAke2VuZHBvaW50Lmh0dHBUb2tlbn1gXHJcbiAgICBjb25zdCByZXNwb25zZSA9IGF3YWl0IGZldGNoKGAke2VuZHBvaW50Lmh0dHBVcmwucmVwbGFjZSgvXFwvKyQvLCAnJyl9L2dldF9sb2dpbl9pbmZvYCwge1xyXG4gICAgICBtZXRob2Q6ICdQT1NUJyxcclxuICAgICAgaGVhZGVycyxcclxuICAgICAgYm9keTogJ3t9JyxcclxuICAgICAgc2lnbmFsOiBBYm9ydFNpZ25hbC50aW1lb3V0KG9wdGlvbnMudGltZW91dE1zID8/IDE1MDApLFxyXG4gICAgfSlcclxuICAgIGNvbnN0IGpzb24gPSAoYXdhaXQgcmVzcG9uc2UuanNvbigpLmNhdGNoKCgpID0+IG51bGwpKSBhcyB7IHN0YXR1cz86IHN0cmluZzsgcmV0Y29kZT86IG51bWJlciB9IHwgbnVsbFxyXG4gICAgcmV0dXJuIEJvb2xlYW4oanNvbiAmJiAoanNvbi5zdGF0dXMgPT09ICdvaycgfHwganNvbi5yZXRjb2RlID09PSAwKSlcclxuICB9IGNhdGNoIHtcclxuICAgIHJldHVybiBmYWxzZVxyXG4gIH1cclxufVxyXG4iLCAiLy8gTHVtYSBcdTAwQjcgU25vd0x1bWEgXHU4RkRCXHU3QTBCXHU3QkExXHU3NDA2ICsgXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU2M0E1XHU1MTY1XHUzMDAyXHJcbi8vXHJcbi8vIFx1MjZBMCBTbm93THVtYSBcdTc2ODQgRVVMQSBcdTdCMkMgNS40IFx1Njc2MVx1RkYxQVx1NjI4QVx1NUI4M1x1MzAwQ1x1NUU3Nlx1NTE2NVx1N0IyQ1x1NEUwOVx1NjVCOVx1NUI4OVx1ODhDNVx1NTMwNVx1NjIxNlx1OTAxQVx1OEZDN1x1ODFFQVx1NTJBOFx1NTMxNlx1ODExQVx1NjcyQ1x1OTBFOFx1N0Y3Mlx1MzAwRFx1OTcwMFx1ODk4MVx1NEY1Q1x1ODAwNVx1NEU2Nlx1OTc2Mlx1NjM4OFx1Njc0M1x1MzAwMlxyXG4vLyAgIFx1NjI0MFx1NEVFNVx1OEZEOVx1OTFDQ1x1NEUwRFx1NEUwQlx1OEY3RFx1MzAwMVx1NEUwRFx1ODlFM1x1NTM4Qlx1MzAwMVx1NEUwRFx1NjZGRlx1NEUzQlx1NEVCQVx1NTQwQ1x1NjEwRlx1NTM0Rlx1OEJBRVx1MjAxNFx1MjAxNFx1NTNFQVx1N0JBMVx1NzQwNlx1NEUzQlx1NEVCQVx1ODFFQVx1NURGMVx1ODhDNVx1NTk3RFx1MzAwMVx1NUU3Nlx1NTcyOFx1NUI4M1x1ODFFQVx1NURGMVx1NzY4NFx1NzU0Q1x1OTc2Mlx1OTFDQ1x1NTQwQ1x1NjEwRlx1OEZDN1x1NTM0Rlx1OEJBRVx1NzY4NFx1OTBBM1x1NEVGRFx1NTI2Rlx1NjcyQ1x1MzAwMlxyXG4vLyBcdTI2QTAgXHU2QzM4XHU4RkRDXHU0RTBEXHU1RjAwIGhvb2tBdXRvTG9hZFx1RkYxQVx1NTNFQVx1N0VEOVx1MzAwQ1x1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1NjI0MFx1NTcyOFx1NzY4NFx1OTBBM1x1NEUyQSBRUSBcdThGREJcdTdBMEJcdTMwMERcdTYyNEJcdTUyQThcdTYzQTVcdTUxNjVcdUZGMENcdTRFM0JcdTRFQkFcdTc2ODRcdTRFM0JcdTUzRjdcdTc4QjBcdTkwRkRcdTRFMERcdTc4QjBcdTMwMDJcclxuLy8gICBcdThCQTRcdTRFMERcdTUxRkFcdThGREJcdTdBMEJcdTc2N0JcdTVGNTVcdTc2ODRcdTY2MkZcdTU0RUFcdTRFMkFcdTUzRjdcdTY1RjZcdTVCODFcdTUzRUZcdTRFMERcdTYzQTVcdTUxNjVcdUZGMUFcdTkwMDBcdTUxRkFcdTc2N0JcdTVGNTVcdTc2ODQgUVEgXHU4RkRCXHU3QTBCXHU4QkE0XHU0RTBEXHU1MUZBXHU1M0Y3XHVGRjBDXHU2M0E1XHU4RkRCXHU1M0JCXHU1M0VBXHU0RjFBXHU1Rjk3XHU1MjMwXHU0RTAwXHU0RTJBXHU4RkRFXHU0RTBEXHU0RTBBXHU3Njg0IGhvb2tcdTMwMDJcclxuXHJcbmltcG9ydCB7IGV4ZWNGaWxlLCBzcGF3biB9IGZyb20gJ25vZGU6Y2hpbGRfcHJvY2VzcydcclxuaW1wb3J0IHR5cGUgeyBDaGlsZFByb2Nlc3MgfSBmcm9tICdub2RlOmNoaWxkX3Byb2Nlc3MnXHJcbmltcG9ydCB7IHJhbmRvbUJ5dGVzIH0gZnJvbSAnbm9kZTpjcnlwdG8nXHJcbmltcG9ydCB7IGV4aXN0c1N5bmMsIHVubGlua1N5bmMgfSBmcm9tICdub2RlOmZzJ1xyXG5pbXBvcnQgeyBqb2luIH0gZnJvbSAnbm9kZTpwYXRoJ1xyXG5cclxuaW1wb3J0IHR5cGUgeyBMb2dTaW5rIH0gZnJvbSAnLi4vLi4vY29yZS9sb2dnZXIuanMnXHJcbmltcG9ydCB0eXBlIHsgT25lQm90RW5kcG9pbnQgfSBmcm9tICcuLi90eXBlcy5qcydcclxuaW1wb3J0IHsgZGV0ZWN0SW5zdGFsbCwgZW5kcG9pbnRIb3N0UG9ydCwgZ2F0ZXdheUhlYWx0aHksIHBvcnRPcGVuIH0gZnJvbSAnLi9kZXRlY3QuanMnXHJcbmltcG9ydCB7IGNyZWF0ZVNub3dMdW1hV2ViVWksIFNub3dMdW1hV2ViVWlFcnJvciB9IGZyb20gJy4vd2VidWkuanMnXHJcbmltcG9ydCB0eXBlIHsgU25vd0x1bWFQcm9jZXNzLCBTbm93THVtYVdlYlVpIH0gZnJvbSAnLi93ZWJ1aS5qcydcclxuXHJcbi8qKiBcdTU0MkZcdTUyQTggLyBcdTYzQTVcdTUxNjVcdTc2ODRcdTdFRDNcdTY3OUNcdUZGMUFcdTdFRDlcdTk3NjJcdTY3N0ZcdTc2ODRcdTRFMDBcdTUzRTVcdThCRERcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBTbm93THVtYVJlc3VsdCB7XHJcbiAgLyoqIFx1NTJBOFx1NEY1Q1x1NjYyRlx1NTQyNlx1NjIxMFx1NTI5Rlx1MzAwMiAqL1xyXG4gIG9rOiBib29sZWFuXHJcbiAgLyoqIFx1OTc2Mlx1NTQxMVx1NEUzQlx1NEVCQVx1NzY4NFx1OEJGNFx1NjYwRVx1MzAwMiAqL1xyXG4gIG1lc3NhZ2U6IHN0cmluZ1xyXG59XHJcblxyXG4vKiogXHU0RTAwXHU2QjIxXHUzMDBDXHU2M0E1XHU1MTY1XHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHUzMDBEXHU3Njg0XHU3RUQzXHU4QkJBXHVGRjA4XHU5NzYyXHU2NzdGXHU1QzU1XHU3OTNBXHU2NUY2XHU5NUY0XHU3RUJGXHU3NTI4XHVGRjA5XHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgQXR0YWNoUmVzdWx0IGV4dGVuZHMgU25vd0x1bWFSZXN1bHQge1xyXG4gIC8qKiBcdTZCRUJcdTc5RDJcdTY1RjZcdTk1RjRcdTYyMzNcdTMwMDIgKi9cclxuICBhdDogbnVtYmVyXHJcbn1cclxuXHJcbi8qKiBcdTYzMTFcdTkwMDlcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdThGREJcdTdBMEJcdTc2ODRcdTdFRDNcdThCQkFcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBCb3RQcm9jZXNzUGljayB7XHJcbiAgLyoqIFx1OTAwOVx1NEUyRFx1NzY4NFx1OEZEQlx1N0EwQlx1RkYxQm51bGwgPSBcdTZDQTFcdTZDRDVcdTVCODlcdTUxNjhcdTU3MzBcdTkwMDlcdTMwMDIgKi9cclxuICBwcm9jOiBTbm93THVtYVByb2Nlc3MgfCBudWxsXHJcbiAgLyoqIFx1NkNBMVx1OTAwOVx1NEUyRFx1NjVGNlx1NzY4NFx1NTM5Rlx1NTZFMFx1RkYwOFx1N0VEOVx1NEUzQlx1NEVCQVx1NzcwQlx1RkYwOVx1MzAwMiAqL1xyXG4gIHJlYXNvbjogc3RyaW5nXHJcbn1cclxuXHJcbi8qKiBcdTdCQTFcdTc0MDYgU25vd0x1bWEgXHU5NzAwXHU4OTgxXHU3Njg0XHU1OTE2XHU5MEU4XHU4RjkzXHU1MTY1XHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgU25vd0x1bWFNYW5hZ2VyT3B0aW9ucyB7XHJcbiAgLyoqIFx1NEUzQlx1NEVCQVx1NTg2Qlx1NzY4NCBTbm93THVtYSBcdTc2RUVcdTVGNTVcdUZGMDhcdTczQjBcdTUzRDZcdUZGMUFcdTk3NjJcdTY3N0ZcdTY1MzlcdTkxNERcdTdGNkVcdTU0MEVcdTRFMERcdTc1MjhcdTkxQ0RcdTVFRkFcdTdCQTFcdTc0MDZcdTU2NjhcdUZGMDlcdTMwMDIgKi9cclxuICBkaXI6ICgpID0+IHN0cmluZ1xyXG4gIC8qKiBcdTYzQTdcdTUyMzZcdTUzRjBcdTdBRUZcdTUzRTNcdTMwMDIgKi9cclxuICBwb3J0OiAoKSA9PiBudW1iZXJcclxuICAvKiogXHU2M0E3XHU1MjM2XHU1M0YwXHU1QkM2XHU3ODAxXHUzMDAyICovXHJcbiAgcGFzc3dvcmQ6ICgpID0+IHN0cmluZ1xyXG4gIC8qKiBcdTRGRERcdTVCNThcdUZGMDhcdTYyMTZcdTY1MzlcdTYzODlcdUZGMDlcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQzZcdTc4MDFcdUZGMUJhdXRvPXRydWUgXHU4ODY4XHU3OTNBXHU2NjJGXHU2M0QyXHU0RUY2XHU4MUVBXHU1MkE4XHU3NTFGXHU2MjEwXHU3Njg0XHUzMDAyICovXHJcbiAgc2F2ZVBhc3N3b3JkOiAocHc6IHN0cmluZywgYXV0bzogYm9vbGVhbikgPT4gdm9pZFxyXG4gIC8qKiBcdTY3M0FcdTU2NjhcdTRFQkEgUVEgXHU1M0Y3XHVGRjA4XHU1M0VBXHU3RUQ5XHU1QjgzXHU2M0E1XHU1MTY1XHVGRjA5XHUzMDAyICovXHJcbiAgYm90UVE6ICgpID0+IHN0cmluZ1xyXG4gIC8qKiBcdTVGNTNcdTUyNERcdTc1MUZcdTY1NDhcdTc2ODQgT25lQm90IFx1NTczMFx1NTc0MFx1RkYwOFx1NTIyNFx1NjVBRFx1MzAwQ1x1NURGMlx1N0VDRlx1NjcwOVx1NUI5RVx1NEY4Qlx1NTcyOFx1OEREMVx1MzAwRFx1NzUyOFx1RkYwOVx1MzAwMiAqL1xyXG4gIGVuZHBvaW50OiAoKSA9PiBPbmVCb3RFbmRwb2ludFxyXG4gIC8qKiBcdTY1RTVcdTVGRDdcdTUxRkFcdTUzRTNcdUZGMDhzbm93bHVtYSBcdTUzM0FcdTU3REZcdUZGMDlcdTMwMDIgKi9cclxuICBsb2c6IExvZ1NpbmtcclxufVxyXG5cclxuLyoqIFx1NUJGOVx1NTkxNlx1NjZCNFx1OTczMlx1NzY4NFx1N0JBMVx1NzQwNlx1NTY2OFx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIFNub3dMdW1hTWFuYWdlciB7XHJcbiAgLyoqIFx1NzNCMFx1NTcyOFx1NjcwOVx1NkNBMVx1NjcwOVx1NTcyOFx1OEZEMFx1ODg0Q1x1RkYwOFx1NjNBN1x1NTIzNlx1NTNGMFx1ODBGRFx1NTZERVx1OEJERFx1RkYwQ1x1NjIxNlx1N0FFRlx1NTNFM1x1NTcyOFx1NzZEMVx1NTQyQ1x1RkYwQ1x1NjIxNlx1NjNEMlx1NEVGNlx1NTQyRlx1NTJBOFx1NzY4NFx1OEZEQlx1N0EwQlx1OEZEOFx1NkQzQlx1Nzc0MFx1RkYwOVx1MzAwMiAqL1xyXG4gIHJ1bm5pbmcoKTogUHJvbWlzZTxib29sZWFuPlxyXG4gIC8qKiBcdTU0MkZcdTUyQThcdThCRjdcdTZDNDJcdThGRDhcdTZDQTFcdTdFRDNcdTY3NUZcdUZGMDhcdTk3NjJcdTY3N0ZcdTYyOEFcdTYzMDlcdTk0QUVcdTY2M0VcdTc5M0FcdTYyMTBcdTMwMENcdTZCNjNcdTU3MjhcdTU0MkZcdTUyQThcdTMwMERcdUZGMDlcdTMwMDIgKi9cclxuICBpc1N0YXJ0aW5nKCk6IGJvb2xlYW5cclxuICAvKiogXHU1NDJGXHU1MkE4XHVGRjA4XHU4RkRFXHU3MEI5XHU0RTVGXHU1M0VBXHU0RjFBIHNwYXduIFx1NEUwMFx1NkIyMVx1RkYwOVx1MzAwMiAqL1xyXG4gIHN0YXJ0KCk6IFByb21pc2U8U25vd0x1bWFSZXN1bHQ+XHJcbiAgLyoqIFx1OEJGQiBRUSBcdThGREJcdTdBMEJcdTUyMTdcdTg4NjhcdUZGMDhcdTk3NjJcdTY3N0ZcdTMwMENcdTc3MEJcdTc3MEJcdTY3MDlcdTU0RUFcdTRFOUIgUVEgXHU4RkRCXHU3QTBCXHUzMDBEXHVGRjA5XHUzMDAyICovXHJcbiAgcHJvY2Vzc2VzKCk6IFByb21pc2U8U25vd0x1bWFQcm9jZXNzW10+XHJcbiAgLyoqXHJcbiAgICogXHU4QkE5IFNub3dMdW1hIFx1OTFDRFx1NjVCMFx1NjNBMlx1NkQ0Qlx1NjdEMFx1NEUyQVx1OEZEQlx1N0EwQlx1NzY3Qlx1NUY1NVx1NzY4NFx1OEQyNlx1NTNGN1x1RkYwOFx1NUYzQVx1NTIzNlx1NEY1Q1x1NUU5Rlx1NUI4M1x1NzY4NFx1OEQyNlx1NTNGN1x1N0YxM1x1NUI1OFx1RkYwOVx1MzAwMlxyXG4gICAqIEBwYXJhbSBwaWQgXHU4RkRCXHU3QTBCXHU1M0Y3XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NzAwXHU2NUIwXHU4RkRCXHU3QTBCXHU0RkUxXHU2MDZGXHVGRjFCXHU2M0E3XHU1MjM2XHU1M0YwXHU2Q0ExXHU3RUQ5XHU1NkRFXHU2NzY1XHU2NUY2XHU2NjJGIG51bGxcdTMwMDJcclxuICAgKi9cclxuICByZWZyZXNoUHJvY2VzcyhwaWQ6IG51bWJlcik6IFByb21pc2U8U25vd0x1bWFQcm9jZXNzIHwgbnVsbD5cclxuICAvKiogXHU1M0VBXHU3RUQ5XHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU2M0E1XHU1MTY1XHVGRjFCXHU1MjJCXHU3Njg0XHU1M0Y3XHU0RTBEXHU3OEIwXHUzMDAyXHU0RjIwIHBpZCBcdTY1RjZcdTUzRUFcdTYzQTVcdTUxNjVcdThGRDlcdTRFMDBcdTRFMkFcdThGREJcdTdBMEJcdUZGMDhcdTU0MTFcdTVCRkNcdTkwMTBcdTg4NENcdTYzQTVcdTUxNjVcdTc1MjhcdUZGMDlcdTMwMDIgKi9cclxuICBhdHRhY2hCb3QocGlkPzogbnVtYmVyKTogUHJvbWlzZTxBdHRhY2hSZXN1bHQ+XHJcbiAgLyoqIFx1NjRBNFx1OTUwMFx1NjcwMFx1OEZEMVx1NEUwMFx1NkIyMVx1RkYwOFx1NjIxNlx1NjMwN1x1NUI5QSBwaWRcdUZGMDlcdTc2ODRcdTYzQTVcdTUxNjVcdTMwMDIgKi9cclxuICB1bmxvYWRMYXN0KHBpZD86IG51bWJlcik6IFByb21pc2U8U25vd0x1bWFSZXN1bHQ+XHJcbiAgLyoqXHJcbiAgICogXHU1NDBFXHU1M0YwXHU1QkY5XHU4RDI2XHVGRjA4XHU3NTMxIC9zdGF0dXMgXHU4RjZFXHU4QkUyXHU5QTcxXHU1MkE4XHVGRjA5XHVGRjFBXHU4QkE5XHUzMDBDUVEgXHU1REYyXHU2M0E1XHU1MTY1XHUzMDBEXHU4RERGXHU0RTBBXHU3NzFGXHU1QjlFXHU3MkI2XHU2MDAxXHUzMDAyXHJcbiAgICogU25vd0x1bWEgXHU2Q0ExXHU1NzI4XHU4REQxXHU2NUY2XHU2Q0U4XHU1MTY1XHU5NjhGXHU0RTRCXHU2RDg4XHU1OTMxXHVGRjBDXHU0RjVDXHU1RTlGXHU2NUU3XHU3RUQzXHU4QkJBXHVGRjFCXHU1NzI4XHU4REQxXHU0RTE0XHU2MjRCXHU5MUNDXHU2NzA5XHU2NzA5XHU2NTQ4XHU3NjdCXHU1RjU1IHRva2VuIFx1NjVGNlx1NjgzOFx1NUJGOVx1OEZEQlx1N0EwQlx1NTIxN1x1ODg2OFx1RkYxQVxyXG4gICAqIFx1NTNFQVx1NjI4QVx1MzAwQ1x1OEQyNlx1NTNGN1x1Nzg2RVx1OEJBNFx1NjYyRlx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1MzAwRFx1NzY4NFx1OEZEQlx1N0EwQlx1N0I5N1x1NEY1Q1x1NURGMlx1NjNBNVx1NTE2NVx1RkYxQlx1OEJBNFx1NTFGQVx1Njc2NVx1NEUwRFx1NjYyRlx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1NzY4NFx1N0FDQlx1NTIzQlx1NjRBNFx1OTUwMFx1NkNFOFx1NTE2NVx1RkYxQlxyXG4gICAqIFx1OEJBNFx1NEUwRFx1NTFGQVx1NTNGN1x1NzY4NFx1N0VERFx1NEUwRFx1NTM0N1x1N0VBN1x1NjIxMFx1NURGMlx1NjNBNVx1NTE2NVx1MzAwMlxyXG4gICAqIFx1N0VERFx1NEUwRFx1ODlFNlx1NTNEMVx1NzY3Qlx1NUY1NVx1RkYxQVx1NkNBMSB0b2tlbiBcdTY1RjZcdTUzRUFcdTYzMDlcdThGRDBcdTg4NENcdTcyQjZcdTYwMDFcdTVCRjlcdThEMjZcdTMwMDJcclxuICAgKiBAcGFyYW0gcnVubmluZyBcdTVGNTNcdTUyNERcdTYzQTJcdTZENEJcdTUyMzBcdTc2ODQgU25vd0x1bWEgXHU4RkQwXHU4ODRDXHU3MkI2XHU2MDAxXHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICovXHJcbiAgcmVjb25jaWxlQXR0YWNoKHJ1bm5pbmc6IGJvb2xlYW4pOiBQcm9taXNlPHZvaWQ+XHJcbiAgLyoqIFx1OEZERVx1NEUwQVx1NEU0Qlx1NTQwRVx1NjgzOFx1NUJGOVx1NzY3Qlx1NUY1NVx1NzY4NFx1NTNGN1x1RkYxQVx1NEUwRFx1NjYyRlx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1NUMzMVx1NjRBNFx1OTUwMFx1OTBBM1x1NkIyMVx1NjNBNVx1NTE2NVx1MzAwMiAqL1xyXG4gIGNvbmZpcm1Mb2dpbih1aW46IHN0cmluZyk6IFByb21pc2U8Ym9vbGVhbj5cclxuICAvKiogXHU2NzAwXHU4RkQxXHU0RTAwXHU2QjIxXHU1REYyXHU3N0U1XHU3Njg0XHU2M0E3XHU1MjM2XHU1M0YwXHU3NjdCXHU1RjU1XHU3RUQzXHU4QkJBXHVGRjA4XHU1M0VBXHU4QkZCXHU3RjEzXHU1QjU4XHVGRjBDXHU0RTBEXHU0RjFBXHU4OUU2XHU1M0QxXHU3NjdCXHU1RjU1XHVGRjA5XHUzMDAyICovXHJcbiAgbG9naW5TdGF0ZSgpOiB7IG9rOiBib29sZWFuOyBtZXNzYWdlOiBzdHJpbmc7IGNvZGU6IHN0cmluZyB9XHJcbiAgLyoqIFx1NzNCMFx1NTcyOFx1NUI1OFx1NzY4NFx1NjNBN1x1NTIzNlx1NTNGMFx1NUJDNlx1NzgwMVx1RkYwOFx1OTc2Mlx1Njc3Rlx1MzAwQ1x1NjYzRVx1NzkzQVx1NUJDNlx1NzgwMVx1MzAwRFx1NzUyOFx1RkYwQ1x1NTNFQVx1NTcyOFx1NjcyQ1x1NjczQVx1OTc2Mlx1Njc3Rlx1OTFDQ1x1NzcwQlx1NUY5N1x1NTIzMFx1RkYwOVx1MzAwMiAqL1xyXG4gIHBhc3N3b3JkKCk6IHN0cmluZ1xyXG4gIC8qKiBcdTkxQ0RcdTdGNkVcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQzZcdTc4MDFcdUZGMUFcdTUwNUNcdTYzODkgU25vd0x1bWEgXHUyMTkyIFx1NTIyMFx1NjVFN1x1NTFFRFx1NjM2RSBcdTIxOTIgXHU3NTI4XHU2NUIwXHU1QkM2XHU3ODAxXHU5MUNEXHU1NDJGXHUzMDAyICovXHJcbiAgcmVzZXRQYXNzd29yZCgpOiBQcm9taXNlPFNub3dMdW1hUmVzdWx0PlxyXG4gIC8qKlxyXG4gICAqIFx1ODFFQVx1NjEwOFx1MzAwQ1x1NjNEMlx1NEVGNlx1OTE0RFx1N0Y2RVx1OTFDQ1x1NkNBMVx1NjcwOVx1NjNBN1x1NTIzNlx1NTNGMFx1NUJDNlx1NzgwMVx1MzAwMVx1NEY0NiBTbm93THVtYSBcdThGRDhcdTc1NTlcdTc3NDBcdTY1RTdcdTUxRURcdTYzNkVcdTMwMERcdUZGMUFcclxuICAgKiBcdTY1RTdcdTVCQzZcdTc4MDFcdTVERjJcdTY1RTBcdTRFQ0VcdTVGOTdcdTc3RTVcdUZGMENcdTUzRUFcdTgwRkRcdTUyMjBcdTYzODlcdTY1RTdcdTUxRURcdTYzNkVcdTVFNzZcdTc1MUZcdTYyMTBcdTY1QjBcdTVCQzZcdTc4MDFcdUZGMDhcdTZCNjNcdTU3MjhcdThGRDBcdTg4NENcdTY1RjZcdTRGMUFcdTUxNDhcdTUwNUNcdTYzODlcdTVCODNcdUZGMDlcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY2MkZcdTU0MjZcdTUwNUFcdTRFODZcdTgxRUFcdTYxMDhcdUZGMDh0cnVlIFx1ODg2OFx1NzkzQVx1NjVFN1x1NTFFRFx1NjM2RVx1NURGMlx1NTIyMFx1MzAwMVx1NjVCMFx1NUJDNlx1NzgwMVx1NURGMlx1NEZERFx1NUI1OFx1RkYwQ1x1OTFDRFx1NTQyRiBTbm93THVtYSBcdTU0MEVcdTc1MUZcdTY1NDhcdUZGMDlcdTMwMDJcclxuICAgKi9cclxuICBoZWFsTWlzc2luZ1Bhc3N3b3JkKCk6IFByb21pc2U8Ym9vbGVhbj5cclxuICAvKiogXHU2RTA1XHU3QTdBXHU2NzJDXHU2QjIxXHU0RjFBXHU4QkREXHU3Njg0XHU3RjEzXHU1QjU4XHVGRjA4XHU2M0E1XHU1MTY1XHU3RUQzXHU4QkJBIC8gXHU2NjM1XHU3OUYwIC8gXHU2M0E3XHU1MjM2XHU1M0YwIHRva2VuXHVGRjA5XHVGRjBDXHU0RTBEXHU1MkE4XHU2QjYzXHU1NzI4XHU4RkQwXHU4ODRDXHU3Njg0XHU4RkRCXHU3QTBCXHUzMDAyICovXHJcbiAgcmVzZXQoKTogdm9pZFxyXG4gIC8qKiBcdTYzRDJcdTRFRjZcdTUzNzhcdThGN0RcdTY1RjZcdThDMDNcdTc1MjhcdUZGMUFcdTUzRUFcdTUxNzNcdTYzODlcdTgxRUFcdTVERjFcdTU0MkZcdTUyQThcdTc2ODRcdTkwQTNcdTRFMkFcdThGREJcdTdBMEJcdTMwMDIgKi9cclxuICBkaXNwb3NlKCk6IHZvaWRcclxuICAvKiogXHU2M0QyXHU0RUY2XHU1NDJGXHU1MkE4XHU3Njg0XHU5MEEzXHU0RTJBIFNub3dMdW1hIFx1OEZEQlx1N0EwQlx1RkYwOFx1OTc2Mlx1Njc3Rlx1NjM2RVx1NkI2NFx1NTFCM1x1NUI5QVx1ODk4MVx1NEUwRFx1ODk4MVx1NjYzRVx1NzkzQVx1MzAwQ1x1NTA1Q1x1NkI2Mlx1MzAwRFx1RkYwOVx1MzAwMiAqL1xyXG4gIHJlYWRvbmx5IG93bnNQcm9jZXNzOiBib29sZWFuXHJcbiAgLyoqIFx1NjcwMFx1OEZEMVx1NEUwMFx1NkIyMVx1NjNBNVx1NTE2NVx1NzY4NFx1N0VEM1x1OEJCQVx1MzAwMiAqL1xyXG4gIHJlYWRvbmx5IGxhc3RBdHRhY2g6IEF0dGFjaFJlc3VsdFxyXG4gIC8qKiBcdTY3MDBcdThGRDFcdTRFMDBcdTZCMjFcdTRFQ0VcdThGREJcdTdBMEJcdTUyMTdcdTg4NjhcdTkxQ0NcdThCQTRcdTUyMzBcdTc2ODRcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTY2MzVcdTc5RjBcdUZGMDhcdThGRDhcdTZDQTFcdThCQTRcdTUyMzBcdTVDMzFcdTY2MkZcdTdBN0FcdTRFMzJcdUZGMDlcdTMwMDIgKi9cclxuICByZWFkb25seSBib3ROaWNrbmFtZTogc3RyaW5nXHJcbiAgLyoqIFx1NjNBN1x1NTIzNlx1NTNGMFx1NTczMFx1NTc0MFx1RkYwOFx1OTc2Mlx1Njc3Rlx1MzAwQ1x1NjI1M1x1NUYwMFx1NjNBN1x1NTIzNlx1NTNGMFx1MzAwRFx1NzUyOFx1RkYwOVx1MzAwMiAqL1xyXG4gIHJlYWRvbmx5IHdlYnVpVXJsOiBzdHJpbmdcclxufVxyXG5cclxuLyoqIFx1N0I0OVx1NjNBN1x1NTIzNlx1NTNGMFx1OEQ3N1x1Njc2NVx1NzY4NFx1NjcwMFx1OTU3Rlx1NjVGNlx1OTVGNFx1NEUwRVx1OEY2RVx1OEJFMlx1OTVGNFx1OTY5NFx1RkYwOFx1NkJFQlx1NzlEMlx1RkYwOVx1MzAwMiAqL1xyXG5jb25zdCBTVEFSVF9USU1FT1VUID0gMjAwMDBcclxuY29uc3QgU1RBUlRfSU5URVJWQUwgPSA1MDBcclxuXHJcbi8qKiBcdTYzQTVcdTUxNjVcdTcyQjZcdTYwMDFcdTVCRjlcdThEMjZcdUZGMUFcdThGREJcdTdBMEJcdTUyMTdcdTg4NjhcdTY4MzhcdTVCRjlcdTc2ODRcdTY3MDBcdTVDMEZcdTk1RjRcdTk2OTRcdUZGMDgvc3RhdHVzIFx1NEUyNFx1NzlEMlx1NEUwMFx1OEY2RVx1RkYwQ1x1NTIyQlx1NkJDRlx1OEY2RVx1OTBGRFx1NjI1M1x1NjI3MFx1NjNBN1x1NTIzNlx1NTNGMFx1RkYwOVx1MzAwMiAqL1xyXG5jb25zdCBSRUNPTkNJTEVfSU5URVJWQUwgPSA1MDAwXHJcbi8qKiBcdTYzQTVcdTUxNjVcdTcyQjZcdTYwMDFcdTVCRjlcdThEMjZcdUZGMUFcdTUyMUFcdTYzQTVcdTUxNjVcdTYyMTBcdTUyOUZcdTc2ODRcdTVCQkRcdTk2NTBcdTY3MUZcdUZGMDhcdTZCRUJcdTc5RDJcdUZGMDlcdUZGMENob29rIFx1OEZERVx1NjNBNVx1OEZEOFx1NkNBMVx1NUVGQVx1NTk3RFx1NzY4NFx1OEZEOVx1NTFFMFx1NzlEMlx1NTE4NVx1NTNFQVx1ODg2NVx1NEUwRFx1NEY1Q1x1NUU5Rlx1MzAwMiAqL1xyXG5jb25zdCBSRUNPTkNJTEVfR1JBQ0UgPSAxNTAwMFxyXG5cclxuLyoqIFx1OEY2Q1x1NTNEMSBTbm93THVtYSBcdThGOTNcdTUxRkFcdTY1RjZcdTRGRERcdTc1NTlcdTc2ODRcdTg4NENcdUZGMUFcdTU0NEFcdThCNjYvXHU5NTE5XHU4QkVGXHUzMDAxXHU2M0E1XHU1MTY1XHU2RDQxXHU3QTBCXHVGRjA4SG9va1x1RkYwOVx1MzAwMU9uZUJvdCBcdTcyQjZcdTYwMDFcdTRFMEVcdTU0MkZcdTUyQThcdTY4MDdcdThCQjBcdTMwMDIgKi9cclxuY29uc3QgUkVMQVlfS0VFUCA9IC9cXGIoPzpXQVJOfEVSUk9SfEZBVEFMKVxcYnxcXFtIb29rXFxdfFxcW09uZUJvdFsuXFxdXXxTbm93THVtYSBzdGFydGluZy9cclxuLyoqIFx1N0ZBNFx1NjIxMFx1NTQ1OFx1OTg4NFx1NzBFRFx1NTNFQVx1NTcyOFx1NTkzMVx1OEQyNVx1NjVGNlx1NEZERFx1NzU1OVx1RkYxQWZhaWxlZD0wIFx1NjYyRlx1NEY4Qlx1ODg0Q1x1N0VERlx1OEJBMVx1RkYwQ1x1NkNBMVx1NjcwOVx1NjM5Mlx1OTY5Q1x1NEVGN1x1NTAzQ1x1MzAwMiAqL1xyXG5jb25zdCBSRUxBWV9XQVJNVVBfRkFJTEVEID0gL21lbWJlciB3YXJtdXAgY29tcGxldGVkLipmYWlsZWQ9WzEtOV0vXHJcblxyXG4vKipcclxuICogXHU3QjQ5XHU0RTAwXHU0RTBCXHUzMDAyXHJcbiAqIEBwYXJhbSBtcyBcdTZCRUJcdTc5RDJcdTMwMDJcclxuICogQHJldHVybnMgXHU1MjMwXHU3MEI5XHU1NDBFIHJlc29sdmVcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIHNsZWVwKG1zOiBudW1iZXIpOiBQcm9taXNlPHZvaWQ+IHtcclxuICByZXR1cm4gbmV3IFByb21pc2UoKHJlc29sdmUpID0+IHtcclxuICAgIHNldFRpbWVvdXQocmVzb2x2ZSwgbXMpXHJcbiAgfSlcclxufVxyXG5cclxuLyoqXHJcbiAqIFNub3dMdW1hIFx1NjNBN1x1NTIzNlx1NTNGMFx1NUJDNlx1NzgwMVx1NzY4NFx1NUYzQVx1NUVBNlx1ODk4MVx1NkM0Mlx1RkYwOFx1NTQ4Q1x1NUI4M1x1ODFFQVx1NURGMVx1NzY4NFx1ODlDNFx1NTIxOVx1NEUwMFx1ODFGNFx1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gcHcgXHU1Rjg1XHU2OEMwXHU2N0U1XHU3Njg0XHU1QkM2XHU3ODAxXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NkNBMVx1NkVFMVx1OERCM1x1NzY4NFx1OTBBM1x1NTFFMFx1Njc2MVx1RkYxQlx1N0E3QVx1NjU3MFx1N0VDNCA9IFx1NTQwOFx1NjgzQ1x1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIHBhc3N3b3JkUHJvYmxlbXMocHc6IHN0cmluZyk6IHN0cmluZ1tdIHtcclxuICBjb25zdCB0ZXh0ID0gU3RyaW5nKHB3IHx8ICcnKVxyXG4gIGNvbnN0IHJ1bGVzOiBBcnJheTxbYm9vbGVhbiwgc3RyaW5nXT4gPSBbXHJcbiAgICBbdGV4dC5sZW5ndGggPj0gMTAsICdcdTgxRjNcdTVDMTEgMTAgXHU0RjREJ10sXHJcbiAgICBbL1thLXpdLy50ZXN0KHRleHQpLCAnXHU4OTgxXHU2NzA5XHU1QzBGXHU1MTk5XHU1QjU3XHU2QkNEJ10sXHJcbiAgICBbL1tBLVpdLy50ZXN0KHRleHQpLCAnXHU4OTgxXHU2NzA5XHU1OTI3XHU1MTk5XHU1QjU3XHU2QkNEJ10sXHJcbiAgICBbL1teQS1aYS16MC05XFxzXS8udGVzdCh0ZXh0KSwgJ1x1ODk4MVx1NjcwOVx1N0IyNlx1NTNGN1x1RkYwOFx1NkJENFx1NTk4MiAhIEAgI1x1RkYwOSddLFxyXG4gICAgWyEvXFxzLy50ZXN0KHRleHQpLCAnXHU0RTBEXHU4MEZEXHU2NzA5XHU3QTdBXHU2ODNDJ10sXHJcbiAgXVxyXG4gIHJldHVybiBydWxlcy5maWx0ZXIoKFtva10pID0+ICFvaykubWFwKChbLCB3aHldKSA9PiB3aHkpXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTc1MUZcdTYyMTBcdTZFRTFcdThEQjMgU25vd0x1bWEgXHU4OUM0XHU1MjE5XHU3Njg0XHU1RjNBXHU1QkM2XHU3ODAxXHVGRjFBXHUyMjY1MTAgXHU0RjREXHUzMDAxXHU2NzA5XHU1OTI3XHU1QzBGXHU1MTk5XHU1NDhDXHU3QjI2XHU1M0Y3XHUzMDAxXHU2NUUwXHU3QTdBXHU2ODNDXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NUJDNlx1NzgwMVx1RkYwOFx1NEUwRFx1ODk4MVx1NTE5OVx1OEZEQlx1NjVFNVx1NUZEN1x1RkYwOVx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIGdlbmVyYXRlUGFzc3dvcmQoKTogc3RyaW5nIHtcclxuICBjb25zdCBib2R5ID0gcmFuZG9tQnl0ZXMoMTgpLnRvU3RyaW5nKCdiYXNlNjR1cmwnKS5yZXBsYWNlKC9bLV9dL2csICcnKVxyXG4gIHJldHVybiBgQWIke2JvZHkuc2xpY2UoMCwgMTYpfSM5IWBcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NTNFQVx1NjMxMVx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1NjI0MFx1NTcyOFx1NzY4NFx1OTBBM1x1NEUyQSBRUSBcdThGREJcdTdBMEJcdTMwMDJcdThCQzZcdTUyMkJcdTRFMERcdTUxRkFcdTY3NjVcdTVDMzFcdThGRDRcdTU2REUgbnVsbFx1RkYwOFx1NUI4MVx1NTNFRlx1NEUwRFx1NjNBNVx1NTE2NVx1RkYwOVx1MzAwMlxyXG4gKlxyXG4gKiBcdThCQTRcdTRFMERcdTUxRkFcdTUzRjdcdTc2ODRcdThGREJcdTdBMEJcdTRFMERcdTYzQTVcdTUxNjVcdUZGMUFRUSBcdTkwMDBcdTUxRkFcdTc2N0JcdTVGNTVcdTU0MEVcdThGREJcdTdBMEJcdThGRDhcdTU3MjhcdUZGMENcdTRGNDYgU25vd0x1bWEgXHU4QkE0XHU0RTBEXHU1MUZBXHU1QjgzXHU3NjdCXHU1RjU1XHU3Njg0XHU2NjJGXHU1NEVBXHU0RTJBXHU1M0Y3XHVGRjBDXHJcbiAqIFx1NjNBNVx1OEZEQlx1NTNCQlx1NTNFQVx1NEYxQVx1NUY5N1x1NTIzMFx1NEUwMFx1NEUyQVx1OEZERVx1NEUwRFx1NEUwQVx1NzY4NCBob29rXHVGRjBDXHU4RkQ4XHU0RjFBXHU2MjhBXHUzMDBDXHU2Q0ExXHU2M0E1XHU0RTBBXHUzMDBEXHU5NTE5XHU2MkE1XHU2MjEwXHUzMDBDXHU1REYyXHU2M0E1XHU1MTY1XHUzMDBEXHUzMDAyXHJcbiAqIFx1NURGMlx1N0VDRlx1OEJBNFx1NTFGQVx1NjYyRlx1NTIyQlx1NzY4NFx1NTNGN1x1NzY4NFx1OEZEQlx1N0EwQlx1NkMzOFx1OEZEQ1x1NEUwRFx1NzhCMFx1MzAwMlxyXG4gKiBAcGFyYW0gbGlzdCBcdTYzQTdcdTUyMzZcdTUzRjBcdTdFRDlcdTc2ODRcdThGREJcdTdBMEJcdTUyMTdcdTg4NjhcdTMwMDJcclxuICogQHBhcmFtIGJvdFVpbiBcdTY3M0FcdTU2NjhcdTRFQkEgUVEgXHU1M0Y3XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1OTAwOVx1NEUyRFx1NzY4NFx1OEZEQlx1N0EwQlx1NEUwRVx1OEJGNFx1NjYwRVx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIHBpY2tCb3RQcm9jZXNzKGxpc3Q6IHJlYWRvbmx5IFNub3dMdW1hUHJvY2Vzc1tdLCBib3RVaW46IHN0cmluZyk6IEJvdFByb2Nlc3NQaWNrIHtcclxuICBjb25zdCBib3QgPSBTdHJpbmcoYm90VWluIHx8ICcnKS50cmltKClcclxuICBjb25zdCBhbGwgPSBbLi4ubGlzdF1cclxuICBjb25zdCBtaW5lID0gYWxsLmZpbHRlcigoaXRlbSkgPT4gaXRlbS51aW4gPT09IGJvdClcclxuICBpZiAobWluZS5sZW5ndGggPiAxKSByZXR1cm4geyBwcm9jOiBudWxsLCByZWFzb246ICdcdTY3MDlcdTU5MUFcdTRFMkFcdThGREJcdTdBMEJcdTU4RjBcdTc5RjBcdTY2MkZcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdUZGMENcdTRFM0FcdTVCODlcdTUxNjhcdThENzdcdTg5QzFcdTRFMERcdTYzQTVcdTUxNjUnIH1cclxuICBjb25zdCBvbmx5ID0gbWluZVswXVxyXG4gIGlmIChvbmx5KSByZXR1cm4geyBwcm9jOiBvbmx5LCByZWFzb246ICcnIH1cclxuICBjb25zdCB1bmtub3duID0gYWxsLmZpbHRlcigoaXRlbSkgPT4gIWl0ZW0udWluKVxyXG4gIGlmICh1bmtub3duLmxlbmd0aCA+IDEpIHtcclxuICAgIHJldHVybiB7XHJcbiAgICAgIHByb2M6IG51bGwsXHJcbiAgICAgIHJlYXNvbjpcclxuICAgICAgICAnU25vd0x1bWEgXHU4QkE0XHU0RTBEXHU1MUZBXHU4RkQ5XHU1MUUwXHU0RTJBIFFRIFx1OEZEQlx1N0EwQlx1NzY3Qlx1NUY1NVx1NzY4NFx1NjYyRlx1NTRFQVx1NEUyQVx1NTNGN1x1RkYwQ1x1NEUzQVx1NUI4OVx1NTE2OFx1OEQ3N1x1ODlDMVx1NEUwRFx1NjNBNVx1NTE2NVx1MzAwMlx1NTNFQVx1NUYwMFx1Nzc0MFx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1OTBBM1x1NEUyQSBRUSBcdTUxOERcdTcwQjlcdTRFMDBcdTZCMjFcdTMwMENcdTYzQTVcdTUxNjVcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTMwMEQnLFxyXG4gICAgfVxyXG4gIH1cclxuICBjb25zdCBsb25lID0gdW5rbm93blswXVxyXG4gIGlmIChsb25lKSB7XHJcbiAgICByZXR1cm4ge1xyXG4gICAgICBwcm9jOiBudWxsLFxyXG4gICAgICByZWFzb246IGAke2xvbmUucGlkfSBcdThGREJcdTdBMEJcdTc2ODQgUVEgXHU2NzJBXHU3NjdCXHU1RjU1XHVGRjBDXHU4QkY3XHU1MTQ4XHU3NjdCXHU1RjU1ICR7Ym90fSBcdTc2ODQgUVEgXHU1QkEyXHU2MjM3XHU3QUVGYCxcclxuICAgIH1cclxuICB9XHJcbiAgcmV0dXJuIHsgcHJvYzogbnVsbCwgcmVhc29uOiBgXHU4QkY3XHU2MjUzXHU1RjAwICR7Ym90fSBcdTc2ODQgUVEgXHU1QkEyXHU2MjM3XHU3QUVGYCB9XHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTYyOEFcdTMwMENcdThCRkIgUVEgXHU4RkRCXHU3QTBCXHU1MjE3XHU4ODY4XHU1OTMxXHU4RDI1XHUzMDBEXHU3Njg0XHU5NTE5XHU4QkVGXHU3RkZCXHU2MjEwXHU0RTNCXHU0RUJBXHU4MEZEXHU2NENEXHU0RjVDXHU3Njg0XHU4QkREXHVGRjFBXHJcbiAqIFx1NUJDNlx1NzgwMVx1NUJGOVx1NEUwRFx1NEUwQVx1RkYwOHVuYXV0aG9yaXplZFx1RkYwOVx1NjVGNlx1RkYwQ1x1NUYxNVx1NUJGQ1x1NEUzQlx1NEVCQVx1NTNCQlx1OTc2Mlx1Njc3Rlx1NzBCOVx1MzAwQ1x1OTFDRFx1N0Y2RVx1NjNBN1x1NTIzNlx1NTNGMFx1NUJDNlx1NzgwMVx1MzAwRFx1RkYwQ1x1ODAwQ1x1NEUwRFx1NjYyRlx1NTNFQVx1NzUyOVx1NEUwMFx1NTNFNVx1MzAwQ1x1NUJDNlx1NzgwMVx1OTUxOVx1OEJFRlx1MzAwRFx1MzAwMlxyXG4gKiBAcGFyYW0gZXJyb3IgXHU2MzU1XHU4M0I3XHU1MjMwXHU3Njg0XHU5NTE5XHU4QkVGXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1N0VEOVx1NEUzQlx1NEVCQVx1NzcwQlx1NzY4NFx1OEJGNFx1NjYwRVx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIGRlc2NyaWJlUHJvY2Vzc0xpc3RFcnJvcihlcnJvcjogdW5rbm93bik6IHN0cmluZyB7XHJcbiAgY29uc3QgbWVzc2FnZSA9IChlcnJvciBhcyBFcnJvcikubWVzc2FnZVxyXG4gIGlmIChlcnJvciBpbnN0YW5jZW9mIFNub3dMdW1hV2ViVWlFcnJvciAmJiBlcnJvci5jb2RlID09PSAndW5hdXRob3JpemVkJykge1xyXG4gICAgcmV0dXJuIGAke21lc3NhZ2V9XHVGRjFBXHU2M0QyXHU0RUY2XHU0RkREXHU1QjU4XHU3Njg0XHU1QkM2XHU3ODAxXHU1NDhDXHU1RjUzXHU1MjREXHU1NDJGXHU1MkE4XHU3Njg0IFNub3dMdW1hIFx1NzY4NFx1NUJDNlx1NzgwMVx1NEUwRFx1NEUwMFx1ODFGNFx1RkYwQ1x1OEJGN1x1NzBCOVx1NTFGQlx1MzAwQ1x1OTFDRFx1N0Y2RVx1NUJDNlx1NzgwMVx1MzAwRGBcclxuICB9XHJcbiAgcmV0dXJuIG1lc3NhZ2VcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NTIxQlx1NUVGQSBTbm93THVtYSBcdTdCQTFcdTc0MDZcdTU2NjhcdTMwMDJcclxuICogQHBhcmFtIG9wdGlvbnMgXHU4OUMxIFNub3dMdW1hTWFuYWdlck9wdGlvbnNcdTMwMDJcclxuICogQHJldHVybnMgXHU3QkExXHU3NDA2XHU1NjY4XHU1QjlFXHU0RjhCXHVGRjA4XHU4RkRCXHU3QTBCXHU1M0U1XHU2N0M0XHU1NDhDXHU2M0E3XHU1MjM2XHU1M0YwIHRva2VuIFx1OTBGRFx1NUMwMVx1ODhDNVx1NTcyOFx1OTVFRFx1NTMwNVx1OTFDQ1x1RkYwOVx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIGNyZWF0ZVNub3dMdW1hTWFuYWdlcihvcHRpb25zOiBTbm93THVtYU1hbmFnZXJPcHRpb25zKTogU25vd0x1bWFNYW5hZ2VyIHtcclxuICBjb25zdCB7IGRpciwgcG9ydCwgYm90UVEsIGVuZHBvaW50LCBsb2cgfSA9IG9wdGlvbnNcclxuICBjb25zdCB3ZWJ1aTogU25vd0x1bWFXZWJVaSA9IGNyZWF0ZVNub3dMdW1hV2ViVWkoeyBwb3J0LCBwYXNzd29yZDogb3B0aW9ucy5wYXNzd29yZCB9KVxyXG4gIC8qKiBcdTYzRDJcdTRFRjZcdTgxRUFcdTVERjFcdTU0MkZcdTUyQThcdTc2ODRcdThGREJcdTdBMEJcdUZGMUJudWxsID0gXHU0RTBEXHU2NjJGXHU2MjExXHU0RUVDXHU1NDJGXHU1MkE4XHU3Njg0XHVGRjBDXHU2MjE2XHU4MDA1XHU1REYyXHU3RUNGXHU5MDAwXHU1MUZBXHU0RTg2XHUzMDAyICovXHJcbiAgbGV0IGNoaWxkOiBDaGlsZFByb2Nlc3MgfCBudWxsID0gbnVsbFxyXG4gIC8qKiBcdTZCNjNcdTU3MjhcdTU0MkZcdTUyQThcdTRFMkRcdTc2ODRcdTkwQTNcdTRFMDBcdTZCMjFcdThDMDNcdTc1MjhcdUZGMDhcdThGREVcdTcwQjlcdTYzMDlcdTk0QUVcdTY1RjZcdTU5MERcdTc1MjhcdTVCODNcdUZGMENcdTRFMERcdTkxQ0RcdTU5MEQgc3Bhd25cdUZGMDlcdTMwMDIgKi9cclxuICBsZXQgcGVuZGluZzogUHJvbWlzZTxTbm93THVtYVJlc3VsdD4gfCBudWxsID0gbnVsbFxyXG4gIC8qKiBcdTY3MDBcdThGRDFcdTRFMDBcdTZCMjFcdTYzQTVcdTUxNjVcdTc2ODRcdTdFRDNcdThCQkFcdTMwMDIgKi9cclxuICBsZXQgbGFzdEF0dGFjaDogQXR0YWNoUmVzdWx0ID0geyBhdDogMCwgb2s6IGZhbHNlLCBtZXNzYWdlOiAnJyB9XHJcbiAgLyoqIFx1OEJBNFx1NEUwRFx1NTFGQVx1NTNGN1x1MzAwMVx1OTc2MFx1NEU4Qlx1NTQwRVx1NjgzOFx1NUJGOVx1NjI0RFx1NjNBNVx1NTE2NVx1NzY4NFx1OEZEQlx1N0EwQlx1RkYwOFx1NUY1M1x1NTI0RFx1NjNBNVx1NTE2NVx1NkQ0MVx1N0EwQlx1NEUwRFx1NEYxQVx1NEVBN1x1NzUxRlx1RkYwQ1x1NzU1OVx1N0VEOSBPbmVCb3QgXHU4RkRFXHU2M0E1XHU1QzQyXHU2M0E1XHU0RTBBXHU1NDBFXHU3Njg0XHU2ODM4XHU1QkY5XHVGRjA5XHUzMDAyICovXHJcbiAgbGV0IHBlbmRpbmdWZXJpZnk6IG51bWJlciB8IG51bGwgPSBudWxsXHJcbiAgLyoqIFx1NjcyQ1x1NkIyMVx1NzUzMVx1NjIxMVx1NEVFQ1x1NjNBNVx1NTE2NVx1NzY4NFx1OTBBM1x1NEUyQVx1OEZEQlx1N0EwQlx1NTNGN1x1RkYwOFx1NTIwN1x1NjM2Mlx1NTJBOVx1NzQwNlx1NTNGN1x1MzAwMVx1NjRBNFx1OTUwMFx1NjNBNVx1NTE2NVx1NjVGNlx1NzUyOFx1RkYwOVx1MzAwMiAqL1xyXG4gIGxldCBsYXN0SW5qZWN0ZWRQaWQ6IG51bWJlciB8IG51bGwgPSBudWxsXHJcbiAgLyoqIFx1N0YxM1x1NUI1OFx1OTFDQ1x1NzY4NFx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1NjYzNVx1NzlGMFx1RkYwOC9zdGF0dXMgXHU2NjJGXHU1NDBDXHU2QjY1XHU2MkZDXHU3Njg0XHVGRjBDXHU1M0VBXHU4MEZEXHU4QkZCXHU3RjEzXHU1QjU4XHVGRjA5XHUzMDAyICovXHJcbiAgbGV0IGJvdE5pY2tuYW1lID0gJydcclxuICAvKiogXHU4RkQ5XHU0RTJBXHU2NjM1XHU3OUYwXHU1QkY5XHU1RTk0XHU3Njg0XHU2NjJGXHU1NEVBXHU0RTJBXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHVGRjFCXHU2MzYyXHU0RTg2XHU1M0Y3XHU1QzMxXHU0RjVDXHU1RTlGXHU2NUU3XHU2NjM1XHU3OUYwXHUzMDAyICovXHJcbiAgbGV0IGJvdE5pY2tuYW1lRm9yID0gJydcclxuICAvKiogXHU0RTBBXHU0RTAwXHU2QjIxXHU2ODM4XHU1QkY5XHU4RkRCXHU3QTBCXHU1MjE3XHU4ODY4XHU3Njg0XHU2NUY2XHU5NUY0XHVGRjA4XHU1QkY5XHU4RDI2XHU4MjgyXHU2RDQxXHU3NTI4XHVGRjA5XHUzMDAyICovXHJcbiAgbGV0IGxhc3RSZWNvbmNpbGVBdCA9IDBcclxuXHJcbiAgLyoqXHJcbiAgICogXHU0RUNFXHU4RkRCXHU3QTBCXHU1MjE3XHU4ODY4XHU5MUNDXHU4QkE0XHU0RTAwXHU5MDREXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU3Njg0XHU2NjM1XHU3OUYwXHVGRjBDXHU1MTk5XHU4RkRCXHU3RjEzXHU1QjU4XHUzMDAyXHJcbiAgICogQHBhcmFtIGxpc3QgU25vd0x1bWEgXHU3NzBCXHU1MjMwXHU3Njg0IFFRIFx1OEZEQlx1N0EwQlx1NTIxN1x1ODg2OFx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIHJlbWVtYmVyQm90Tmlja25hbWUobGlzdDogU25vd0x1bWFQcm9jZXNzW10pOiB2b2lkIHtcclxuICAgIGNvbnN0IGJvdCA9IGJvdFFRKClcclxuICAgIGlmIChib3ROaWNrbmFtZUZvciAhPT0gYm90KSB7XHJcbiAgICAgIGJvdE5pY2tuYW1lID0gJydcclxuICAgICAgYm90Tmlja25hbWVGb3IgPSBib3RcclxuICAgIH1cclxuICAgIGNvbnN0IGZvdW5kID0gbGlzdC5maW5kKChpdGVtKSA9PiBpdGVtLnVpbiA9PT0gYm90ICYmIGl0ZW0ubmlja25hbWUpXHJcbiAgICBpZiAoZm91bmQpIGJvdE5pY2tuYW1lID0gZm91bmQubmlja25hbWVcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NjNEMlx1NEVGNlx1NTQyRlx1NTJBOFx1NzY4NFx1OTBBM1x1NEUyQVx1OEZEQlx1N0EwQlx1OEZEOFx1NkQzQlx1Nzc0MFx1NTQxN1x1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1OEZEQlx1N0EwQlx1NUI1OFx1NTcyOFx1NEUxNFx1NkNBMVx1OTAwMFx1NTFGQVx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIGFsaXZlKCk6IGJvb2xlYW4ge1xyXG4gICAgcmV0dXJuIEJvb2xlYW4oY2hpbGQgJiYgY2hpbGQuZXhpdENvZGUgPT09IG51bGwgJiYgIWNoaWxkLmtpbGxlZClcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1N0Y1MVx1NTE3M1x1N0FFRlx1NTNFMy9cdTYzQTVcdTUzRTNcdTY3MDlcdTZDQTFcdTY3MDlcdTU0Q0RcdTVFOTRcdUZGMDhcdTgwRkRcdTU0Q0RcdTVFOTQgPSBcdTVERjJcdTdFQ0ZcdTY3MDlcdTVCOUVcdTRGOEJcdTU3MjhcdThERDFcdUZGMENcdTUyMkJcdThENzdcdTdCMkNcdTRFOENcdTRFMkFcdUZGMDlcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY2MkZcdTU0MjZcdTVERjJcdTU3MjhcdThGRDBcdTg4NENcdTMwMDJcclxuICAgKi9cclxuICBhc3luYyBmdW5jdGlvbiBwcm9iZUxpc3RlbmluZygpOiBQcm9taXNlPGJvb2xlYW4+IHtcclxuICAgIGlmIChhd2FpdCBnYXRld2F5SGVhbHRoeShlbmRwb2ludCgpKSkgcmV0dXJuIHRydWVcclxuICAgIGNvbnN0IHRhcmdldCA9IGVuZHBvaW50SG9zdFBvcnQoZW5kcG9pbnQoKS5odHRwVXJsKSA/PyBlbmRwb2ludEhvc3RQb3J0KGVuZHBvaW50KCkud3NVcmwpXHJcbiAgICByZXR1cm4gdGFyZ2V0ID8gcG9ydE9wZW4odGFyZ2V0KSA6IGZhbHNlXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTYyN0VcdTUxRkFcdTUzNjBcdTc3NDBcdTYzQTdcdTUyMzZcdTUzRjBcdTdBRUZcdTUzRTNcdTMwMDFcdTRFMTRcdTc4NkVcdTVCOUVcdTY2MkZcdTkxNERcdTdGNkVcdTc2RUVcdTVGNTVcdTkxQ0NcdTkwQTNcdTRFRkQgU25vd0x1bWEgXHU3Njg0XHU4RkRCXHU3QTBCXHVGRjA4XHU5MUNEXHU3RjZFXHU1QkM2XHU3ODAxXHU2NUY2XHU4OTgxXHU1MTQ4XHU1MDVDXHU2Mzg5XHU1QjgzXHVGRjA5XHUzMDAyXHJcbiAgICogXHU1M0VBXHU4QkE0XHU4REVGXHU1Rjg0XHU1NzI4IFNub3dMdW1hIFx1NzZFRVx1NUY1NVx1NEUwQlx1NzY4NFx1OEZEQlx1N0EwQlx1RkYxQVx1NTIyQlx1NzY4NFx1N0EwQlx1NUU4Rlx1NTM2MFx1Nzc0MFx1OEZEOVx1NEUyQVx1N0FFRlx1NTNFM1x1NUMzMVx1NEUwRFx1NTJBOFx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1OEZEQlx1N0EwQlx1NTNGN1x1RkYxQlx1NjI3RVx1NEUwRFx1NTIzMFx1N0VEOSAwXHUzMDAyXHJcbiAgICovXHJcbiAgYXN5bmMgZnVuY3Rpb24gZmluZFJ1bm5pbmdQaWQoKTogUHJvbWlzZTxudW1iZXI+IHtcclxuICAgIGNvbnN0IGluc3QgPSBkZXRlY3RJbnN0YWxsKGRpcigpKVxyXG4gICAgaWYgKCFpbnN0Lmluc3RhbGxlZCkgcmV0dXJuIDBcclxuICAgIGNvbnN0IG91dCA9IGF3YWl0IG5ldyBQcm9taXNlPHN0cmluZz4oKHJlc29sdmUpID0+IHtcclxuICAgICAgZXhlY0ZpbGUoJ25ldHN0YXQnLCBbJy1hbm8nLCAnLXAnLCAnVENQJ10sIHsgd2luZG93c0hpZGU6IHRydWUgfSwgKGVycm9yLCBzdGRvdXQpID0+XHJcbiAgICAgICAgcmVzb2x2ZShTdHJpbmcoc3Rkb3V0IHx8ICcnKSksXHJcbiAgICAgIClcclxuICAgIH0pXHJcbiAgICBjb25zdCBsaW5lID0gb3V0XHJcbiAgICAgIC5zcGxpdCgvXFxyP1xcbi8pXHJcbiAgICAgIC5maW5kKChpdGVtKSA9PiBuZXcgUmVnRXhwKGAxMjdcXFxcLjBcXFxcLjBcXFxcLjE6JHtwb3J0KCl9XFxcXHMrXFxcXFMrXFxcXHMrTElTVEVOSU5HYCkudGVzdChpdGVtKSlcclxuICAgIGNvbnN0IHBpZCA9IE51bWJlcihsaW5lID8gbGluZS50cmltKCkuc3BsaXQoL1xccysvKS5wb3AoKSA6IDApXHJcbiAgICBpZiAoIXBpZCkgcmV0dXJuIDBcclxuICAgIGNvbnN0IGV4ZVBhdGggPSBhd2FpdCBuZXcgUHJvbWlzZTxzdHJpbmc+KChyZXNvbHZlKSA9PiB7XHJcbiAgICAgIGV4ZWNGaWxlKFxyXG4gICAgICAgICdwb3dlcnNoZWxsLmV4ZScsXHJcbiAgICAgICAgWyctTm9Qcm9maWxlJywgJy1Ob25JbnRlcmFjdGl2ZScsICctQ29tbWFuZCcsIGAoR2V0LVByb2Nlc3MgLUlkICR7cGlkfSkuUGF0aGBdLFxyXG4gICAgICAgIHsgd2luZG93c0hpZGU6IHRydWUgfSxcclxuICAgICAgICAoZXJyb3IsIHN0ZG91dCkgPT4gcmVzb2x2ZShTdHJpbmcoc3Rkb3V0IHx8ICcnKS50cmltKCkpLFxyXG4gICAgICApXHJcbiAgICB9KVxyXG4gICAgcmV0dXJuIGV4ZVBhdGgudG9Mb3dlckNhc2UoKS5zdGFydHNXaXRoKGluc3QuZGlyLnRvTG93ZXJDYXNlKCkpID8gcGlkIDogMFxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU4MUVBXHU2MTA4XHUzMDBDXHU2M0QyXHU0RUY2XHU5MTREXHU3RjZFXHU5MUNDXHU2Q0ExXHU2NzA5XHU2M0E3XHU1MjM2XHU1M0YwXHU1QkM2XHU3ODAxXHUzMDAxXHU0RjQ2IFNub3dMdW1hIFx1OEZEOFx1NzU1OVx1Nzc0MFx1NjVFN1x1NTFFRFx1NjM2RVx1MzAwRFx1MzAwMlxyXG4gICAqIFx1NTE3OFx1NTc4Qlx1NTczQVx1NjY2Rlx1RkYxQVx1NjNEMlx1NEVGNlx1NjU3MFx1NjM2RVx1NzZFRVx1NUY1NVx1ODhBQlx1NkUwNVx1N0E3QSAvIFx1OTFDRFx1ODhDNVx1RkYwQ1x1NEY0NiBTbm93THVtYSBcdTZDQTFcdTkxQ0RcdTg4QzVcdUZGMENcdTVCODNcdTc2ODQgY29uZmlnL3dlYnVpLmpzb24gXHU4RkQ4XHU1NzI4XHUzMDAyXHJcbiAgICogXHU2NUU3XHU1QkM2XHU3ODAxXHU2Q0ExXHU1NzMwXHU2NUI5XHU2MjdFXHU1NkRFXHU2NzY1XHVGRjBDXHU1M0VBXHU4MEZEXHU1MDVDXHU2Mzg5XHU2QjYzXHU1NzI4XHU4RkQwXHU4ODRDXHU3Njg0XHU1QjlFXHU0RjhCXHUzMDAxXHU1MjIwXHU2Mzg5XHU1MUVEXHU2MzZFXHVGRjBDXHU1MThEXHU3NTFGXHU2MjEwXHU0RTAwXHU0RTJBXHU2NUIwXHU1QkM2XHU3ODAxXHU1QjU4XHU4RkRCXHU5MTREXHU3RjZFXHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NjJGXHU1NDI2XHU1MDVBXHU0RTg2XHU4MUVBXHU2MTA4XHUzMDAyXHJcbiAgICovXHJcbiAgYXN5bmMgZnVuY3Rpb24gaGVhbE1pc3NpbmdQYXNzd29yZCgpOiBQcm9taXNlPGJvb2xlYW4+IHtcclxuICAgIGlmIChvcHRpb25zLnBhc3N3b3JkKCkpIHJldHVybiBmYWxzZVxyXG4gICAgY29uc3QgaW5zdCA9IGRldGVjdEluc3RhbGwoZGlyKCkpXHJcbiAgICBpZiAoIWluc3QuaW5zdGFsbGVkKSByZXR1cm4gZmFsc2VcclxuICAgIGNvbnN0IGNyZWRlbnRpYWxGaWxlID0gam9pbihpbnN0LmRpciwgJ2NvbmZpZycsICd3ZWJ1aS5qc29uJylcclxuICAgIGlmICghZXhpc3RzU3luYyhjcmVkZW50aWFsRmlsZSkpIHJldHVybiBmYWxzZVxyXG4gICAgLy8gXHU1MUVEXHU2MzZFXHU1M0VBXHU1NzI4XHU1NDJGXHU1MkE4XHU2NUY2XHU4QkZCXHU1M0Q2XHVGRjFBXHU0RTBEXHU5MUNEXHU1NDJGXHU1QzMxXHU2MzYyXHU0RTBEXHU2Mzg5XHU1QkM2XHU3ODAxXHVGRjBDXHU2MjQwXHU0RUU1XHU1MTQ4XHU2MjhBXHU2QjYzXHU1NzI4XHU4RkQwXHU4ODRDXHU3Njg0XHU1QjlFXHU0RjhCXHU1MDVDXHU2Mzg5XHJcbiAgICBpZiAoY2hpbGQpIHtcclxuICAgICAgdHJ5IHtcclxuICAgICAgICBjaGlsZC5raWxsKClcclxuICAgICAgfSBjYXRjaCB7XHJcbiAgICAgICAgLy8gXHU1REYyXHU3RUNGXHU5MDAwXHU0RTg2XHJcbiAgICAgIH1cclxuICAgIH0gZWxzZSBpZiAoYXdhaXQgd2VidWkucnVubmluZygpKSB7XHJcbiAgICAgIGNvbnN0IHBpZCA9IGF3YWl0IGZpbmRSdW5uaW5nUGlkKClcclxuICAgICAgaWYgKCFwaWQpIHJldHVybiBmYWxzZSAvLyBcdTdBRUZcdTUzRTNcdTg4QUJcdTUyMkJcdTc2ODRcdTdBMEJcdTVFOEZcdTUzNjBcdTc3NDBcdUZGMENcdTUyMkJcdTRFNzFcdTUyQThcclxuICAgICAgdHJ5IHtcclxuICAgICAgICBwcm9jZXNzLmtpbGwocGlkKVxyXG4gICAgICB9IGNhdGNoIChlcnJvcikge1xyXG4gICAgICAgIGxvZy53YXJuKGBcdTgxRUFcdTYxMDhcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQzZcdTc4MDFcdTU5MzFcdThEMjVcdUZGMUFcdTUwNUNcdTRFMERcdTYzODkgU25vd0x1bWFcdUZGMDgkeyhlcnJvciBhcyBFcnJvcikubWVzc2FnZX1cdUZGMDlgKVxyXG4gICAgICAgIHJldHVybiBmYWxzZVxyXG4gICAgICB9XHJcbiAgICB9XHJcbiAgICBmb3IgKGxldCBpID0gMDsgaSA8IDIwICYmIChhd2FpdCB3ZWJ1aS5ydW5uaW5nKCkpOyBpICs9IDEpIGF3YWl0IHNsZWVwKDUwMClcclxuICAgIHRyeSB7XHJcbiAgICAgIHVubGlua1N5bmMoY3JlZGVudGlhbEZpbGUpXHJcbiAgICB9IGNhdGNoIHtcclxuICAgICAgLy8gXHU1MjIwXHU0RTBEXHU2Mzg5XHU1QzMxXHU3RUU3XHU3RUVEXHU3NTFGXHU2MjEwXHU1QkM2XHU3ODAxXHVGRjBDXHU0RTBCXHU2QjIxXHU1NDJGXHU1MkE4XHU1M0VGXHU4MEZEXHU0RUNEXHU3MTM2XHU3NjdCXHU1RjU1XHU0RTBEXHU0RTBBXHJcbiAgICB9XHJcbiAgICBvcHRpb25zLnNhdmVQYXNzd29yZChnZW5lcmF0ZVBhc3N3b3JkKCksIHRydWUpXHJcbiAgICB3ZWJ1aS5yZXNldFRva2VuKClcclxuICAgIGxvZy5pbmZvKCdcdTkxNERcdTdGNkVcdTkxQ0NcdTZDQTFcdTY3MDlcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQzZcdTc4MDFcdUZGMUFcdTVERjJcdTUyMjBcdTk2NjQgU25vd0x1bWEgXHU2NUU3XHU1MUVEXHU2MzZFXHU1RTc2XHU3NTFGXHU2MjEwXHU2NUIwXHU1QkM2XHU3ODAxXHVGRjBDXHU5MUNEXHU1NDJGIFNub3dMdW1hIFx1NTQwRVx1NzUxRlx1NjU0OCcpXHJcbiAgICByZXR1cm4gdHJ1ZVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU4QkIwXHU0RTAwXHU2NzYxXHU2M0E1XHU1MTY1XHU3RUQzXHU4QkJBXHUzMDAyXHJcbiAgICogQHBhcmFtIG9rIFx1NjIxMFx1NTI5Rlx1NEUwRVx1NTQyNlx1MzAwMlxyXG4gICAqIEBwYXJhbSBtZXNzYWdlIFx1OEJGNFx1NjYwRVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1N0VEM1x1OEJCQVx1RkYwOFx1NTQwQ1x1NjVGNlx1NTE5OVx1OEZEQiBsYXN0QXR0YWNoXHVGRjA5XHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gcmVjb3JkKG9rOiBib29sZWFuLCBtZXNzYWdlOiBzdHJpbmcpOiBBdHRhY2hSZXN1bHQge1xyXG4gICAgbGFzdEF0dGFjaCA9IHsgYXQ6IERhdGUubm93KCksIG9rLCBtZXNzYWdlIH1cclxuICAgIGlmIChvaykgbG9nLmluZm8obWVzc2FnZSlcclxuICAgIGVsc2UgbG9nLndhcm4obWVzc2FnZSlcclxuICAgIHJldHVybiBsYXN0QXR0YWNoXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTc3MUZcdTZCNjNcdTYyQzlcdThENzdcdThGREJcdTdBMEJcdUZGMUFcdTY4QzBcdTZENEJcdTc2RUVcdTVGNTUgXHUyMTkyIFx1OTA3Rlx1NUYwMFx1NURGMlx1NjcwOVx1NUI5RVx1NEY4QiBcdTIxOTIgc3Bhd24gXHUyMTkyIFx1N0I0OVx1NjNBN1x1NTIzNlx1NTNGMFx1NTZERVx1OEJERFx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NTQyRlx1NTJBOFx1N0VEM1x1Njc5Q1x1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIGxhdW5jaCgpOiBQcm9taXNlPFNub3dMdW1hUmVzdWx0PiB7XHJcbiAgICBjb25zdCBpbnN0ID0gZGV0ZWN0SW5zdGFsbChkaXIoKSlcclxuICAgIGlmICghaW5zdC5pbnN0YWxsZWQpIHtcclxuICAgICAgbG9nLndhcm4oYFx1NEUwRFx1ODBGRFx1NTQyRlx1NTJBOCBTbm93THVtYVx1RkYxQSR7aW5zdC5yZWFzb259YClcclxuICAgICAgcmV0dXJuIHsgb2s6IGZhbHNlLCBtZXNzYWdlOiBpbnN0LnJlYXNvbiB9XHJcbiAgICB9XHJcbiAgICAvLyBcdTYzRDJcdTRFRjZcdTY1NzBcdTYzNkVcdTg4QUJcdTZFMDVcdThGQzdcdTMwMDFTbm93THVtYSBcdThGRDhcdTc1NTlcdTc3NDBcdTY1RTdcdTUxRURcdTYzNkVcdUZGMUFcdTUxNDhcdTc1MjhcdTY1QjBcdTVCQzZcdTc4MDFcdTY2RkZcdTYzODlcdUZGMENcdTU0MjZcdTUyMTlcdTYyRkZcdTdBN0FcdTVCQzZcdTc4MDFcdTc2N0JcdTVGNTVcdTRFMERcdTRFMEFcclxuICAgIGF3YWl0IGhlYWxNaXNzaW5nUGFzc3dvcmQoKVxyXG4gICAgLy8gXHU2M0E3XHU1MjM2XHU1M0YwXHU1NzI4XHUzMDAxXHU2MjE2XHU4MDA1IE9uZUJvdCBcdTdBRUZcdTUzRTNcdTU3MjhcdUZGMENcdTkwRkRcdThCRjRcdTY2MEVcdTVERjJcdTdFQ0ZcdTY3MDlcdTRFMDBcdTRFMkFcdTVCOUVcdTRGOEJcdUZGMUFcdTdFRERcdTRFMERcdTUxOERcdThENzdcdTdCMkNcdTRFOENcdTRFMkFcdUZGMDhcdTRGMUFcdTYyQTJcdTdBRUZcdTUzRTNcdUZGMDlcclxuICAgIGlmICgoYXdhaXQgd2VidWkucnVubmluZygpKSB8fCAoYXdhaXQgcHJvYmVMaXN0ZW5pbmcoKSkpIHtcclxuICAgICAgbG9nLmluZm8oJ1Nub3dMdW1hIFx1NURGMlx1N0VDRlx1NTcyOFx1OEZEMFx1ODg0Q1x1RkYwQ1x1NEUwRFx1NTE4RFx1NTQyRlx1NTJBOFx1N0IyQ1x1NEU4Q1x1NEUyQVx1NUI5RVx1NEY4QicpXHJcbiAgICAgIHJldHVybiB7IG9rOiB0cnVlLCBtZXNzYWdlOiAnU25vd0x1bWEgXHU1REYyXHU3RUNGXHU1NzI4XHU4RkQwXHU4ODRDJyB9XHJcbiAgICB9XHJcbiAgICAvLyBcdTY1QjBcdThGREJcdTdBMEJcdThENzdcdTY3NjVcdTU0MEVcdTY1RTdcdTc2ODRcdTYzQTVcdTUxNjVcdTkwRkRcdTRFMERcdTU3MjhcdTRFODZcdUZGMENcdTYzQTVcdTUxNjVcdTdFRDNcdThCQkFcdTRGNUNcdTVFOUZcdUZGMUJcdTVERjJcdTdFQ0ZcdTU3MjhcdThERDFcdTc2ODRcdTYwQzVcdTUxQjVcdTRFMERcdTUyQThcclxuICAgIGxhc3RBdHRhY2ggPSB7IGF0OiAwLCBvazogZmFsc2UsIG1lc3NhZ2U6ICcnIH1cclxuICAgIGxhc3RJbmplY3RlZFBpZCA9IG51bGxcclxuICAgIHBlbmRpbmdWZXJpZnkgPSBudWxsXHJcbiAgICBjb25zdCBleGUgPSBpbnN0Lm5vZGVFeGUgfHwgcHJvY2Vzcy5leGVjUGF0aFxyXG4gICAgY29uc3QgZW52OiBOb2RlSlMuUHJvY2Vzc0VudiA9IHsgLi4ucHJvY2Vzcy5lbnYsIFNOT1dMVU1BX0hPT0tfQVVUT0xPQUQ6ICcwJywgU05PV0xVTUFfVVBEQVRFX0NIRUNLOiAnMCcgfVxyXG4gICAgZGVsZXRlIGVudi5TTk9XTFVNQV9IT09LX0FVVE9MT0FEX0FMTFxyXG4gICAgZGVsZXRlIGVudi5FTEVDVFJPTl9SVU5fQVNfTk9ERVxyXG4gICAgZGVsZXRlIGVudi5OT0RFX09QVElPTlNcclxuICAgIGRlbGV0ZSBlbnYuU05PV0xVTUFfV0VCVUlfQk9PVFNUUkFQX1BBU1NXT1JEXHJcbiAgICAvLyBcdTZDQTFcdTVFMjZcdTgxRUFcdTVERjFcdTc2ODQgbm9kZS5leGVcdUZGMUFcdTc1MjhcdTVCQkZcdTRFM0JcdThGREJcdTdBMEJcdTc2ODQgTm9kZSBcdThENzdcdTY3NjVcdUZGMDhFbGVjdHJvbiBcdTVCQkZcdTRFM0JcdTg5ODFcdTk3NjBcdThGRDlcdTRFMkFcdTVGMDBcdTUxNzNcdTVGNTNcdTY2NkVcdTkwMUEgTm9kZSBcdThERDFcdUZGMDlcclxuICAgIGlmICghaW5zdC5ub2RlRXhlKSBlbnYuRUxFQ1RST05fUlVOX0FTX05PREUgPSAnMSdcclxuICAgIC8vIFx1NjNBN1x1NTIzNlx1NTNGMFx1NUJDNlx1NzgwMVx1NTE2OFx1ODFFQVx1NTJBOFx1RkYxQVx1OEZEOFx1NkNBMVx1NjcwOVx1NTFFRFx1NjM2RVx1NjU4N1x1NEVGNlx1RkYwOFx1N0IyQ1x1NEUwMFx1NkIyMVx1NTQyRlx1NTJBOCAvIFx1NTIxQVx1OTFDRFx1N0Y2RVx1RkYwOVx1NjVGNlx1RkYwQ1x1NzUzMVx1NjNEMlx1NEVGNlx1NzUxRlx1NjIxMFx1NUYzQVx1NUJDNlx1NzgwMVx1NEVBNFx1N0VEOSBTbm93THVtYSBcdTVGNTNcdTUyMURcdTU5Q0JcdTVCQzZcdTc4MDFcclxuICAgIGlmICghZXhpc3RzU3luYyhqb2luKGluc3QuZGlyLCAnY29uZmlnJywgJ3dlYnVpLmpzb24nKSkpIHtcclxuICAgICAgbGV0IHB3ID0gb3B0aW9ucy5wYXNzd29yZCgpXHJcbiAgICAgIGlmICghcHcpIHtcclxuICAgICAgICBwdyA9IGdlbmVyYXRlUGFzc3dvcmQoKVxyXG4gICAgICAgIG9wdGlvbnMuc2F2ZVBhc3N3b3JkKHB3LCB0cnVlKVxyXG4gICAgICAgIGxvZy5pbmZvKCdcdTVERjJcdTRFM0EgU25vd0x1bWEgXHU2M0E3XHU1MjM2XHU1M0YwXHU4MUVBXHU1MkE4XHU3NTFGXHU2MjEwXHU1QkM2XHU3ODAxJylcclxuICAgICAgfVxyXG4gICAgICBlbnYuU05PV0xVTUFfV0VCVUlfQk9PVFNUUkFQX1BBU1NXT1JEID0gcHdcclxuICAgIH1cclxuICAgIGxldCBwcm9jOiBDaGlsZFByb2Nlc3NcclxuICAgIHRyeSB7XHJcbiAgICAgIHByb2MgPSBzcGF3bihleGUsIFsnLi9pbmRleC5tanMnXSwge1xyXG4gICAgICAgIGN3ZDogaW5zdC5kaXIsXHJcbiAgICAgICAgZW52LFxyXG4gICAgICAgIHdpbmRvd3NIaWRlOiB0cnVlLFxyXG4gICAgICAgIGRldGFjaGVkOiBmYWxzZSxcclxuICAgICAgICBzdGRpbzogWydpZ25vcmUnLCAncGlwZScsICdwaXBlJ10sXHJcbiAgICAgIH0pXHJcbiAgICB9IGNhdGNoIChlcnJvcikge1xyXG4gICAgICByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6IGBcdTU0MkZcdTUyQThcdTU5MzFcdThEMjVcdUZGMUEkeyhlcnJvciBhcyBFcnJvcikubWVzc2FnZX1gIH1cclxuICAgIH1cclxuICAgIGNoaWxkID0gcHJvY1xyXG4gICAgLy8gXHU2MzYyXHU4RkRCXHU3QTBCXHU0RTg2XHVGRjBDXHU2NUU3IHRva2VuIFx1NEUwMFx1NUY4Qlx1NEY1Q1x1NUU5RlxyXG4gICAgd2VidWkucmVzZXRUb2tlbigpXHJcbiAgICAvKipcclxuICAgICAqIFx1OEY2Q1x1NTNEMVx1NUI1MFx1OEZEQlx1N0EwQlx1OEY5M1x1NTFGQVx1RkYxQVx1NTNFQVx1NzU1OVx1NjM5Mlx1OTY5Q1x1OTcwMFx1ODk4MVx1NzY4NFx1NTQ0QVx1OEI2Nlx1NEUwRVx1NTE3M1x1OTUyRVx1NzJCNlx1NjAwMVx1RkYxQlx1NTFFRFx1NjM2RVx1MzAwMVx1ODA0QVx1NTkyOVx1NjYwRVx1N0VDNlx1NTQ4Q1x1NEY4Qlx1ODg0Q1x1N0VERlx1OEJBMVx1NEUwRFx1OEZEQlx1NjVFNVx1NUZEN1x1MzAwMlxyXG4gICAgICogQHBhcmFtIGNodW5rIFx1NEUwMFx1NkJCNVx1OEY5M1x1NTFGQVx1MzAwMlxyXG4gICAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICAgKi9cclxuICAgIGNvbnN0IHJlbGF5ID0gKGNodW5rOiBCdWZmZXIpOiB2b2lkID0+IHtcclxuICAgICAgZm9yIChjb25zdCBsaW5lIG9mIGNodW5rLnRvU3RyaW5nKCd1dGY4Jykuc3BsaXQoL1xccj9cXG4vKSkge1xyXG4gICAgICAgIGNvbnN0IHRleHQgPSBsaW5lLnRyaW0oKVxyXG4gICAgICAgIGlmICghdGV4dCkgY29udGludWVcclxuICAgICAgICBpZiAoL1x1NUJDNlx1NzgwMXxwYXNzd29yZHxjcmVkZW50aWFsfFx1NTFFRFx1NjM2RXx0b2tlbi9pLnRlc3QodGV4dCkpIGNvbnRpbnVlXHJcbiAgICAgICAgaWYgKHRleHQuaW5jbHVkZXMoJ1tFdmVudF0nKSB8fCB0ZXh0LmluY2x1ZGVzKCdbQnJpZGdlLkFjdGlvbl0nKSkgY29udGludWVcclxuICAgICAgICAvLyBcdTc2N0RcdTU0MERcdTUzNTVcdUZGMUFcdTU0NEFcdThCNjYvXHU5NTE5XHU4QkVGXHUzMDAxXHU2M0E1XHU1MTY1XHU2RDQxXHU3QTBCXHUzMDAxT25lQm90IFx1NzJCNlx1NjAwMVx1NEUwRVx1NTQyRlx1NTJBOFx1NjgwN1x1OEJCMFx1RkYxQlx1ODA1NFx1N0NGQlx1NEVCQVx1N0YxM1x1NUI1OFx1N0I0OVx1NEY4Qlx1ODg0Q1x1N0VERlx1OEJBMVx1NzZGNFx1NjNBNVx1NEUyMlx1NjM4OVx1MzAwMlxyXG4gICAgICAgIGlmICh0ZXh0LmluY2x1ZGVzKCdya2V5cyBsb2FkZWQnKSkgY29udGludWVcclxuICAgICAgICBjb25zdCBpbXBvcnRhbnQgPSBSRUxBWV9LRUVQLnRlc3QodGV4dCkgfHwgUkVMQVlfV0FSTVVQX0ZBSUxFRC50ZXN0KHRleHQpXHJcbiAgICAgICAgaWYgKCFpbXBvcnRhbnQpIGNvbnRpbnVlXHJcbiAgICAgICAgY29uc3QgY3V0ID0gdGV4dC5zbGljZSgwLCA0MDApXHJcbiAgICAgICAgLy8gXHU2MjhBIFNub3dMdW1hIFx1ODFFQVx1NUUyNlx1NzY4NFx1N0VBN1x1NTIyQlx1NUUyNlx1OEZDN1x1Njc2NVx1RkYwQ1x1OTc2Mlx1Njc3Rlx1NjMwOVx1N0VBN1x1NTIyQlx1OEZDN1x1NkVFNFx1NjVGNlx1NTQ0QVx1OEI2Nlx1NEUwRFx1NEYxQVx1ODhBQiBkZWJ1ZyBcdTZERjlcdTZDQTFcdTMwMDJcclxuICAgICAgICBpZiAoL1xcYihFUlJPUnxGQVRBTClcXGIvLnRlc3QodGV4dCkpIGxvZy5lcnJvcihjdXQpXHJcbiAgICAgICAgZWxzZSBpZiAoL1xcYldBUk5cXGIvLnRlc3QodGV4dCkpIGxvZy53YXJuKGN1dClcclxuICAgICAgICBlbHNlIGxvZy5kZWJ1ZyhjdXQpXHJcbiAgICAgIH1cclxuICAgIH1cclxuICAgIHByb2Muc3Rkb3V0Py5vbignZGF0YScsIHJlbGF5KVxyXG4gICAgcHJvYy5zdGRlcnI/Lm9uKCdkYXRhJywgcmVsYXkpXHJcbiAgICBwcm9jLm9uKCdleGl0JywgKGNvZGUpID0+IHtcclxuICAgICAgbG9nLndhcm4oYFNub3dMdW1hIFx1OTAwMFx1NTFGQVx1NEU4Nlx1RkYwOGNvZGUgJHtjb2RlfVx1RkYwOWApXHJcbiAgICAgIGlmIChjaGlsZCA9PT0gcHJvYykgY2hpbGQgPSBudWxsXHJcbiAgICB9KVxyXG4gICAgcHJvYy5vbignZXJyb3InLCAoZXJyb3IpID0+IHtcclxuICAgICAgbG9nLndhcm4oJ1x1NTQyRlx1NTJBOCBTbm93THVtYSBcdTUxRkFcdTk1MTlcdUZGMUEnLCBlcnJvci5tZXNzYWdlKVxyXG4gICAgICBpZiAoY2hpbGQgPT09IHByb2MpIGNoaWxkID0gbnVsbFxyXG4gICAgfSlcclxuICAgIGxvZy5pbmZvKGBcdTVERjJcdTU3MjhcdTU0MEVcdTUzRjBcdTU0MkZcdTUyQTggU25vd0x1bWFcdUZGMDhwaWQgJHtwcm9jLnBpZCA/PyAnPyd9XHVGRjA5YClcclxuXHJcbiAgICBmb3IgKGxldCB3YWl0ZWQgPSAwOyB3YWl0ZWQgPCBTVEFSVF9USU1FT1VUOyB3YWl0ZWQgKz0gU1RBUlRfSU5URVJWQUwpIHtcclxuICAgICAgYXdhaXQgc2xlZXAoU1RBUlRfSU5URVJWQUwpXHJcbiAgICAgIGlmIChhd2FpdCB3ZWJ1aS5ydW5uaW5nKCkpIHtcclxuICAgICAgICBsb2cuaW5mbyhgU25vd0x1bWEgXHU2M0E3XHU1MjM2XHU1M0YwXHU1REYyXHU1NDJGXHU1MkE4XHVGRjA4JHt3ZWJ1aS5iYXNlKCl9XHVGRjA5YClcclxuICAgICAgICAvLyBcdTUyMUFcdTU0MkZcdTUyQThcdTY1RjZcdTVCQzZcdTc4MDFcdTY2MkZcdTYzRDJcdTRFRjZcdTgxRUFcdTVERjFcdTRFQTRcdThGQzdcdTUzQkJcdTc2ODRcdUZGMENcdTc2N0JcdTVGNTVcdTRFMDBcdTZCMjFcdTVGQzVcdTYyMTBcdUZGMUJcdTRFNEJcdTU0MEVcdTk3NjJcdTY3N0ZcdTVDMzFcdTgwRkRcdTY2M0VcdTc5M0FcdTUxQzZcdTc4NkVcdTcyQjZcdTYwMDFcclxuICAgICAgICB2b2lkIHdlYnVpLmxvZ2luKCkuY2F0Y2goKCkgPT4ge30pXHJcbiAgICAgICAgcmV0dXJuIHsgb2s6IHRydWUsIG1lc3NhZ2U6ICdcdTVERjJcdTU0MkZcdTUyQTgnIH1cclxuICAgICAgfVxyXG4gICAgICBpZiAoIWFsaXZlKCkpIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogJ1Nub3dMdW1hIFx1NTQyRlx1NTJBOFx1NTQwRVx1OUE2Q1x1NEUwQVx1OTAwMFx1NTFGQVx1NEU4Nlx1RkYwOFx1NzcwQlx1NjVFNVx1NUZEN1x1OTFDQ1x1NzY4NCBzbm93bHVtYSBcdTZCQjVcdUZGMDknIH1cclxuICAgIH1cclxuICAgIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogJ1x1N0I0OVx1NEU4NiAyMCBcdTc5RDJcdTYzQTdcdTUyMzZcdTUzRjBcdThGRDhcdTZDQTFcdThENzdcdTY3NjVcdUZGMDhcdTc3MEJcdTY1RTVcdTVGRDdcdTkxQ0NcdTc2ODQgc25vd2x1bWEgXHU2QkI1XHVGRjA5JyB9XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTU0MkZcdTUyQThcdTRFMDBcdTZCMjFcdUZGMDhcdThGREVcdTcwQjlcdTU5MERcdTc1MjhcdTU0MENcdTRFMDBcdTRFMkEgUHJvbWlzZVx1RkYwOVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NTQyRlx1NTJBOFx1N0VEM1x1Njc5Q1x1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIHN0YXJ0T25jZSgpOiBQcm9taXNlPFNub3dMdW1hUmVzdWx0PiB7XHJcbiAgICBpZiAoIXBlbmRpbmcpIHtcclxuICAgICAgcGVuZGluZyA9IGxhdW5jaCgpLmZpbmFsbHkoKCkgPT4ge1xyXG4gICAgICAgIHBlbmRpbmcgPSBudWxsXHJcbiAgICAgIH0pXHJcbiAgICB9XHJcbiAgICByZXR1cm4gcGVuZGluZ1xyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU4RkQ5XHU0RTJBXHU4RkRCXHU3QTBCXHU4RkQ4XHU1NzI4XHU0RTBEXHU1NzI4XHVGRjA4XHU1MjI0XHU2NUFEIFFRIFx1NjYyRlx1NTQyNlx1ODhBQlx1NTE3M1x1NjM4OVx1RkYxQlx1NEUwRFx1NEY5RFx1OEQ1NiBTbm93THVtYSBcdTYzQTdcdTUyMzZcdTUzRjBcdTc2N0JcdTVGNTVcdUZGMDlcdTMwMDJcclxuICAgKiBAcGFyYW0gcGlkIFx1OEZEQlx1N0EwQlx1NTNGN1x1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1OEZEQlx1N0EwQlx1NUI1OFx1NTcyOFx1RkYwOFx1NTQyQlx1NjVFMFx1Njc0M1x1OTY1MFx1NjdFNVx1OEJFMlx1RkYwQ1x1OTBBM1x1NEU1Rlx1OEJGNFx1NjYwRVx1NUI4M1x1OEZEOFx1NkQzQlx1Nzc0MFx1RkYwOVx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIHBpZEFsaXZlKHBpZDogbnVtYmVyKTogYm9vbGVhbiB7XHJcbiAgICB0cnkge1xyXG4gICAgICBwcm9jZXNzLmtpbGwocGlkLCAwKVxyXG4gICAgICByZXR1cm4gdHJ1ZVxyXG4gICAgfSBjYXRjaCAoZXJyb3IpIHtcclxuICAgICAgLy8gRVNSQ0ggPSBcdThGREJcdTdBMEJcdTRFMERcdTVCNThcdTU3MjhcdUZGMUJFUEVSTSA9IFx1OEZEQlx1N0EwQlx1NTcyOFx1NEY0Nlx1NkNBMVx1Njc0M1x1OTY1MFx1RkYwQ1x1NEVDRFx1NzEzNlx1N0I5N1x1NkQzQlx1Nzc0MFxyXG4gICAgICByZXR1cm4gKGVycm9yIGFzIE5vZGVKUy5FcnJub0V4Y2VwdGlvbikuY29kZSA9PT0gJ0VQRVJNJ1xyXG4gICAgfVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU1NDBFXHU1M0YwXHU1QkY5XHU4RDI2XHVGRjFBXHU4QkE5XHUzMDBDUVEgXHU1REYyXHU2M0E1XHU1MTY1XHUzMDBEXHU4RERGXHU0RTBBXHU3NzFGXHU1QjlFXHU3MkI2XHU2MDAxXHVGRjA4XHU1M0VBXHU4QkIwXHU3MkI2XHU2MDAxXHU3RkZCXHU4RjZDXHVGRjBDXHU0RTBEXHU1MjM3XHU2NUY2XHU5NUY0XHU3RUJGXHVGRjA5XHUzMDAyXHJcbiAgICogQHBhcmFtIHJ1bm5pbmcgXHU1RjUzXHU1MjREXHU2M0EyXHU2RDRCXHU1MjMwXHU3Njg0IFNub3dMdW1hIFx1OEZEMFx1ODg0Q1x1NzJCNlx1NjAwMVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIHJlY29uY2lsZUF0dGFjaChydW5uaW5nOiBib29sZWFuKTogUHJvbWlzZTx2b2lkPiB7XHJcbiAgICBpZiAoIXJ1bm5pbmcpIHtcclxuICAgICAgLy8gU25vd0x1bWEgXHU2Q0ExXHU0RTg2XHVGRjBDXHU2Q0U4XHU1MTY1XHU5NjhGXHU1QjgzXHU0RTAwXHU4RDc3XHU2Q0ExXHVGRjFBXHU2NUU3XHU3RUQzXHU4QkJBXHUzMDAxXHU4RkRCXHU3QTBCXHU1M0Y3XHUzMDAxXHU1Rjg1XHU2ODM4XHU1QkY5XHU0RTAwXHU1RjhCXHU0RjVDXHU1RTlGXHJcbiAgICAgIGlmIChsYXN0QXR0YWNoLm9rKSB7XHJcbiAgICAgICAgbGFzdEF0dGFjaCA9IHsgYXQ6IDAsIG9rOiBmYWxzZSwgbWVzc2FnZTogJycgfVxyXG4gICAgICAgIGxvZy5pbmZvKCdTbm93THVtYSBcdTVERjJcdTUwNUNcdTZCNjJcdUZGMENcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTc2ODRcdTYzQTVcdTUxNjVcdTRFMDBcdTVFNzZcdTU5MzFcdTY1NDgnKVxyXG4gICAgICB9XHJcbiAgICAgIGxhc3RJbmplY3RlZFBpZCA9IG51bGxcclxuICAgICAgcGVuZGluZ1ZlcmlmeSA9IG51bGxcclxuICAgICAgcmV0dXJuXHJcbiAgICB9XHJcbiAgICAvLyBcdTdCMkNcdTRFMDBcdTkwNTNcdUZGMDhcdTRFMERcdTk3MDBcdTg5ODFcdTYzQTdcdTUyMzZcdTUzRjBcdTc2N0JcdTVGNTVcdUZGMDlcdUZGMUFcdTYyMTFcdTRFRUNcdTZDRThcdTUxNjVcdThGQzdcdTc2ODRcdTkwQTNcdTRFMkEgUVEgXHU4RkRCXHU3QTBCXHU2Q0ExXHU0RTg2XHVGRjBDXHU2Q0U4XHU1MTY1XHU0RTAwXHU1QjlBXHU4RERGXHU3NzQwXHU2Q0ExXHU0RTg2XHJcbiAgICBpZiAobGFzdEluamVjdGVkUGlkICE9PSBudWxsICYmICFwaWRBbGl2ZShsYXN0SW5qZWN0ZWRQaWQpKSB7XHJcbiAgICAgIGNvbnN0IHBpZCA9IGxhc3RJbmplY3RlZFBpZFxyXG4gICAgICBsYXN0QXR0YWNoID0geyBhdDogMCwgb2s6IGZhbHNlLCBtZXNzYWdlOiAnJyB9XHJcbiAgICAgIGxhc3RJbmplY3RlZFBpZCA9IG51bGxcclxuICAgICAgaWYgKHBlbmRpbmdWZXJpZnkgPT09IHBpZCkgcGVuZGluZ1ZlcmlmeSA9IG51bGxcclxuICAgICAgbG9nLmluZm8oYFx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1NzY4NCBRUSBcdThGREJcdTdBMEJcdUZGMDhwaWQgJHtwaWR9XHVGRjA5XHU1REYyXHU5MDAwXHU1MUZBXHVGRjBDXHU2M0E1XHU1MTY1XHU3MkI2XHU2MDAxXHU1REYyXHU2NkY0XHU2QjYzXHU0RTNBXHU2NzJBXHU2M0E1XHU1MTY1YClcclxuICAgICAgcmV0dXJuXHJcbiAgICB9XHJcbiAgICAvLyBcdTVGODVcdTY4MzhcdTVCRjlcdTc2ODRcdThGREJcdTdBMEJcdTRFNUZcdTZDQTFcdTRFODZcdUZGMUFcdTZDQTFcdTY3MDkgaG9vayBcdTUzRUZcdTY4MzhcdTVCRjlcdUZGMENcdTYyNEJcdTY3QzRcdTRFMDBcdThENzdcdTRGNUNcdTVFOUZcclxuICAgIGlmIChwZW5kaW5nVmVyaWZ5ICE9PSBudWxsICYmICFwaWRBbGl2ZShwZW5kaW5nVmVyaWZ5KSkgcGVuZGluZ1ZlcmlmeSA9IG51bGxcclxuICAgIC8vIFx1N0IyQ1x1NEU4Q1x1OTA1M1x1OTcwMFx1ODk4MVx1NzY3Qlx1NUY1NVx1RkYxQVx1NkNBMSB0b2tlbiBcdTY1RjZcdThERjNcdThGQzdcdThGREJcdTdBMEJcdTY4MzhcdTVCRjlcdUZGMENcdTdFRERcdTRFMERcdTRFM0FcdTRFODZcdTVCRjlcdThEMjZcdTUzQkJcdTYyNTMgL2FwaS9sb2dpblxyXG4gICAgaWYgKCF3ZWJ1aS5oYXNUb2tlbigpKSByZXR1cm5cclxuICAgIGlmIChEYXRlLm5vdygpIC0gbGFzdFJlY29uY2lsZUF0IDwgUkVDT05DSUxFX0lOVEVSVkFMKSByZXR1cm5cclxuICAgIGxhc3RSZWNvbmNpbGVBdCA9IERhdGUubm93KClcclxuICAgIC8vIFx1NTIxQVx1NjNBNVx1NTE2NVx1NjIxMFx1NTI5Rlx1NzY4NFx1NTFFMFx1NzlEMlx1NTE4NSBob29rIFx1OEZERVx1NjNBNVx1NTNFRlx1ODBGRFx1OEZEOFx1NkNBMVx1NUVGQVx1NTk3RFx1RkYwQ1x1OEZEOVx1NjcxRlx1OTVGNFx1NTNFQVx1ODg2NVx1NEUwRFx1NEY1Q1x1NUU5RlxyXG4gICAgY29uc3QgaW5HcmFjZSA9IGxhc3RBdHRhY2gub2sgJiYgRGF0ZS5ub3coKSAtIGxhc3RBdHRhY2guYXQgPCBSRUNPTkNJTEVfR1JBQ0VcclxuICAgIGxldCBsaXN0OiBTbm93THVtYVByb2Nlc3NbXVxyXG4gICAgdHJ5IHtcclxuICAgICAgbGlzdCA9IGF3YWl0IHdlYnVpLnByb2Nlc3NlcygpXHJcbiAgICB9IGNhdGNoIHtcclxuICAgICAgLy8gXHU2M0E3XHU1MjM2XHU1M0YwXHU4RkQ5XHU4RjZFXHU2Q0ExXHU1NkRFXHU4QkREXHVGRjFBXHU0RkREXHU2MzAxXHU3M0IwXHU3MkI2XHVGRjBDXHU0RTBCXHU0RTAwXHU4RjZFXHU1MThEXHU1QkY5XHJcbiAgICAgIHJldHVyblxyXG4gICAgfVxyXG4gICAgcmVtZW1iZXJCb3ROaWNrbmFtZShsaXN0KVxyXG4gICAgY29uc3QgYm90ID0gYm90UVEoKVxyXG4gICAgLyoqXHJcbiAgICAgKiBcdThGRDlcdTRFMkFcdThGREJcdTdBMEJcdTY2MkZcdTRFMERcdTY2MkZcdTYyMTFcdTRFRUNcdTZDRThcdTUxNjVcdTc2ODRcdUZGMDhcdTY3MkNcdTZCMjFcdThCQjBcdTVGNTVcdTYyMTZcdTVGODVcdTY4MzhcdTVCRjlcdTc2ODRcdUZGMDlcdTMwMDJcdTUyMkJcdTRFQkFcdTYyNEJcdTUyQThcdTYzQTVcdTUxNjVcdTc2ODRcdThGREJcdTdBMEJcdTRFMDBcdTVGOEJcdTRFMERcdTc4QjBcdTMwMDJcclxuICAgICAqIEBwYXJhbSBpdGVtIFx1OEZEQlx1N0EwQlx1MzAwMlxyXG4gICAgICogQHJldHVybnMgXHU2NjJGID0gXHU1M0VGXHU0RUU1XHU2MzA5XHU1QkY5XHU4RDI2XHU3RUQzXHU4QkJBXHU1OTA0XHU3NDA2XHUzMDAyXHJcbiAgICAgKi9cclxuICAgIGNvbnN0IG91cnMgPSAoaXRlbTogU25vd0x1bWFQcm9jZXNzKTogYm9vbGVhbiA9PiBpdGVtLnBpZCA9PT0gbGFzdEluamVjdGVkUGlkIHx8IGl0ZW0ucGlkID09PSBwZW5kaW5nVmVyaWZ5XHJcbiAgICAvLyBcdThFQUJcdTRFRkRcdTVERjJcdTc4NkVcdThCQTRcdTRFMTRcdTRFMERcdTY2MkZcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdUZGMUFcdTdBQ0JcdTUyM0JcdTY0QTRcdTk1MDBcdTMwMDJcdTRFM0JcdTRFQkFcdTc2ODRcdTRFM0JcdTUzRjdcdTdFRERcdTRFMERcdTgwRkRcdTc1NTlcdTU3MjggaG9vayBcdTRFMEFcdUZGMDhcdTg5QzFcdTY1ODdcdTRFRjZcdTU5MzRcdTc2ODRcdTc4NkNcdTdFQTZcdTY3NUZcdUZGMDlcclxuICAgIGNvbnN0IGltcG9zdG9yID0gbGlzdC5maW5kKFxyXG4gICAgICAoaXRlbSkgPT4gb3VycyhpdGVtKSAmJiBpdGVtLmluamVjdGVkICYmIGJvdCAhPT0gJycgJiYgaXRlbS51aW4gIT09ICcnICYmIGl0ZW0udWluICE9PSBib3QsXHJcbiAgICApXHJcbiAgICBpZiAoaW1wb3N0b3IpIHtcclxuICAgICAgY29uc3QgcGlkID0gaW1wb3N0b3IucGlkXHJcbiAgICAgIGxldCB1bmRvbmUgPSBmYWxzZVxyXG4gICAgICB0cnkge1xyXG4gICAgICAgIHVuZG9uZSA9IChhd2FpdCB3ZWJ1aS51bmxvYWQocGlkKSkub2tcclxuICAgICAgfSBjYXRjaCAoZXJyb3IpIHtcclxuICAgICAgICBsb2cud2FybihgXHU2NEE0XHU5NTAwIHBpZCAke3BpZH0gXHU3Njg0XHU2Q0U4XHU1MTY1XHU1MUZBXHU5NTE5XHVGRjFBJHsoZXJyb3IgYXMgRXJyb3IpLm1lc3NhZ2V9YClcclxuICAgICAgfVxyXG4gICAgICBpZiAodW5kb25lKSB7XHJcbiAgICAgICAgbGFzdEF0dGFjaCA9IHtcclxuICAgICAgICAgIGF0OiBEYXRlLm5vdygpLFxyXG4gICAgICAgICAgb2s6IGZhbHNlLFxyXG4gICAgICAgICAgbWVzc2FnZTogYHBpZCAke3BpZH0gXHU3NjdCXHU1RjU1XHU3Njg0XHU2NjJGICR7aW1wb3N0b3IudWlufVx1RkYwQ1x1NEUwRFx1NjYyRlx1NjczQVx1NTY2OFx1NEVCQVx1NTNGNyAke2JvdH1cdUZGMENcdTVERjJcdTY0QTRcdTk1MDBcdTYzQTVcdTUxNjVgLFxyXG4gICAgICAgIH1cclxuICAgICAgICBsYXN0SW5qZWN0ZWRQaWQgPSBudWxsXHJcbiAgICAgICAgcGVuZGluZ1ZlcmlmeSA9IG51bGxcclxuICAgICAgICBsb2cud2FybihsYXN0QXR0YWNoLm1lc3NhZ2UpXHJcbiAgICAgIH0gZWxzZSB7XHJcbiAgICAgICAgLy8gXHU2NEE0XHU0RTBEXHU2Mzg5XHU1QzMxXHU2MzA5XHU2NzJBXHU2M0E1XHU1MTY1XHU1OTA0XHU3NDA2XHVGRjBDXHU0RTBCXHU0RTAwXHU4RjZFXHU2M0E1XHU3NzQwXHU2NEE0XHVGRjFBXHU1MjJCXHU4QkE5XHU5NTE5XHU4QkVGXHU4RDI2XHU1M0Y3XHU0RTAwXHU3NkY0XHU2MzAyXHU1NzI4IGhvb2sgXHU0RTBBXHJcbiAgICAgICAgbGFzdEF0dGFjaCA9IHsgYXQ6IDAsIG9rOiBmYWxzZSwgbWVzc2FnZTogJycgfVxyXG4gICAgICAgIGxvZy53YXJuKGBwaWQgJHtwaWR9IFx1NzY3Qlx1NUY1NVx1NzY4NFx1NjYyRiAke2ltcG9zdG9yLnVpbn1cdUZGMENcdTRFMERcdTY2MkZcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjcgJHtib3R9XHVGRjBDXHU0RjQ2XHU2NEE0XHU5NTAwXHU2Q0U4XHU1MTY1XHU1OTMxXHU4RDI1XHVGRjBDXHU0RTBCXHU0RTAwXHU4RjZFXHU5MUNEXHU4QkQ1YClcclxuICAgICAgfVxyXG4gICAgICByZXR1cm5cclxuICAgIH1cclxuICAgIC8vIFx1NTNFQVx1OEJBNFx1MzAwQ1x1OEQyNlx1NTNGN1x1Nzg2RVx1OEJBNFx1NjYyRlx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1MzAwRFx1NzY4NFx1OEZEQlx1N0EwQlx1RkYxQlx1OEJBNFx1NEUwRFx1NTFGQVx1NTNGN1x1NzY4NFx1N0VERFx1NEUwRFx1NTM0N1x1N0VBN1x1NjIxMFx1NURGMlx1NjNBNVx1NTE2NVxyXG4gICAgY29uc3QgbWluZSA9IGxpc3QuZmluZCgoaXRlbSkgPT4gaXRlbS5pbmplY3RlZCAmJiBpdGVtLmNvbm5lY3RlZCAmJiBib3QgIT09ICcnICYmIGl0ZW0udWluID09PSBib3QpXHJcbiAgICAvLyBcdTYyMTFcdTRFRUNcdTZDRThcdTUxNjVcdTc2ODRcdThGREJcdTdBMEJcdThGRDhcdTU3MjhcdTMwMDFcdThGREVcdTYzQTVcdTRFNUZcdTZCNjNcdTVFMzhcdUZGMENcdTUzRUFcdTY2MkYgU25vd0x1bWEgXHU4RkQ4XHU2Q0ExXHU2MkE1XHU1MUZBXHU4RDI2XHU1M0Y3XHVGRjFBXHU0RkREXHU2MzAxXHU1Rjg1XHU2ODM4XHU1QkY5XHVGRjBDXHU2NUUyXHU0RTBEXHU1MzQ3XHU3RUE3XHU0RTVGXHU0RTBEXHU0RjVDXHU1RTlGXHJcbiAgICBjb25zdCB1bnJlc29sdmVkID1cclxuICAgICAgcGVuZGluZ1ZlcmlmeSAhPT0gbnVsbCAmJlxyXG4gICAgICBsaXN0LnNvbWUoKGl0ZW0pID0+IGl0ZW0ucGlkID09PSBwZW5kaW5nVmVyaWZ5ICYmIGl0ZW0uaW5qZWN0ZWQgJiYgaXRlbS5jb25uZWN0ZWQgJiYgaXRlbS51aW4gPT09ICcnKVxyXG4gICAgaWYgKG1pbmUpIHtcclxuICAgICAgbGFzdEluamVjdGVkUGlkID0gbWluZS5waWRcclxuICAgICAgaWYgKCFsYXN0QXR0YWNoLm9rKSB7XHJcbiAgICAgICAgbGFzdEF0dGFjaCA9IHsgYXQ6IERhdGUubm93KCksIG9rOiB0cnVlLCBtZXNzYWdlOiBgXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHVGRjA4cGlkICR7bWluZS5waWR9XHVGRjA5XHU1REYyXHU2M0E1XHU1MTY1YCB9XHJcbiAgICAgICAgbG9nLmluZm8oYFx1NTNEMVx1NzNCMFx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1NURGMlx1NjNBNVx1NTE2NVx1RkYwOHBpZCAke21pbmUucGlkfVx1RkYwOVx1RkYwQ1x1NjNBNVx1NTE2NVx1NzJCNlx1NjAwMVx1NURGMlx1NjZGNFx1NkI2M2ApXHJcbiAgICAgIH1cclxuICAgIH0gZWxzZSBpZiAobGFzdEF0dGFjaC5vayAmJiAhaW5HcmFjZSAmJiAhdW5yZXNvbHZlZCkge1xyXG4gICAgICBsYXN0QXR0YWNoID0geyBhdDogMCwgb2s6IGZhbHNlLCBtZXNzYWdlOiAnJyB9XHJcbiAgICAgIC8vIGhvb2sgXHU4RkQ4XHU1NzI4XHU3Njg0XHU0RkREXHU3NTU5XHU4RkRCXHU3QTBCXHU1M0Y3XHVGRjA4XHU2NEE0XHU5NTAwXHU2NUY2XHU3NTI4XHVGRjA5XHVGRjBDaG9vayBcdTZDQTFcdTRFODZcdTc2ODRcdTRFMjJcdTYzODlcdUZGMUJcdTY4MzhcdTVCRjlcdTYyNEJcdTY3QzRcdTUzRUFcdTU3MjggaG9vayBcdTZDQTFcdTRFODZcdTY1RjZcdTRGNUNcdTVFOUZcclxuICAgICAgY29uc3QgaG9va2VkID0gbGFzdEluamVjdGVkUGlkICE9PSBudWxsICYmIGxpc3Quc29tZSgoaXRlbSkgPT4gaXRlbS5waWQgPT09IGxhc3RJbmplY3RlZFBpZCAmJiBpdGVtLmluamVjdGVkKVxyXG4gICAgICBpZiAoIWhvb2tlZCkgbGFzdEluamVjdGVkUGlkID0gbnVsbFxyXG4gICAgICBpZiAocGVuZGluZ1ZlcmlmeSAhPT0gbnVsbCAmJiAhbGlzdC5zb21lKChpdGVtKSA9PiBpdGVtLnBpZCA9PT0gcGVuZGluZ1ZlcmlmeSAmJiBpdGVtLmluamVjdGVkKSkge1xyXG4gICAgICAgIHBlbmRpbmdWZXJpZnkgPSBudWxsXHJcbiAgICAgIH1cclxuICAgICAgbG9nLmluZm8oJ1x1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1NzY4NFx1NjNBNVx1NTE2NVx1NURGMlx1NTkzMVx1NjU0OFx1RkYwOFx1OEZEQlx1N0EwQlx1NEUwRFx1NTcyOFx1NjIxNiBob29rIFx1ODhBQlx1NjRBNFx1OTUwMFx1RkYwOVx1RkYwQ1x1NjNBNVx1NTE2NVx1NzJCNlx1NjAwMVx1NURGMlx1NjZGNFx1NkI2M1x1NEUzQVx1NjcyQVx1NjNBNVx1NTE2NScpXHJcbiAgICB9XHJcbiAgfVxyXG5cclxuICByZXR1cm4ge1xyXG4gICAgYXN5bmMgcnVubmluZygpOiBQcm9taXNlPGJvb2xlYW4+IHtcclxuICAgICAgcmV0dXJuIGFsaXZlKCkgfHwgKGF3YWl0IHdlYnVpLnJ1bm5pbmcoKSkgfHwgKGF3YWl0IHByb2JlTGlzdGVuaW5nKCkpXHJcbiAgICB9LFxyXG4gICAgaXNTdGFydGluZygpOiBib29sZWFuIHtcclxuICAgICAgcmV0dXJuIHBlbmRpbmcgIT09IG51bGxcclxuICAgIH0sXHJcbiAgICBzdGFydDogc3RhcnRPbmNlLFxyXG4gICAgcHJvY2Vzc2VzKCk6IFByb21pc2U8U25vd0x1bWFQcm9jZXNzW10+IHtcclxuICAgICAgcmV0dXJuIHdlYnVpLnByb2Nlc3NlcygpLnRoZW4oKGxpc3QpID0+IHtcclxuICAgICAgICByZW1lbWJlckJvdE5pY2tuYW1lKGxpc3QpXHJcbiAgICAgICAgcmV0dXJuIGxpc3RcclxuICAgICAgfSlcclxuICAgIH0sXHJcbiAgICByZWZyZXNoUHJvY2VzcyhwaWQ6IG51bWJlcik6IFByb21pc2U8U25vd0x1bWFQcm9jZXNzIHwgbnVsbD4ge1xyXG4gICAgICByZXR1cm4gd2VidWkucmVmcmVzaFByb2Nlc3MocGlkKS50aGVuKChwcm9jKSA9PiB7XHJcbiAgICAgICAgaWYgKHByb2MpIHJlbWVtYmVyQm90Tmlja25hbWUoW3Byb2NdKVxyXG4gICAgICAgIHJldHVybiBwcm9jXHJcbiAgICAgIH0pXHJcbiAgICB9LFxyXG4gICAgYXN5bmMgYXR0YWNoQm90KHBpZD86IG51bWJlcik6IFByb21pc2U8QXR0YWNoUmVzdWx0PiB7XHJcbiAgICAgIGNvbnN0IGJvdCA9IGJvdFFRKClcclxuICAgICAgaWYgKCFib3QpIHJldHVybiByZWNvcmQoZmFsc2UsICdcdThGRDhcdTZDQTFcdTU4NkJcdTY3M0FcdTU2NjhcdTRFQkEgUVEgXHU1M0Y3JylcclxuICAgICAgLy8gXHU4QkZCXHU4RkRCXHU3QTBCXHU1MjE3XHU4ODY4XHU1RkM1XHU5ODdCXHU5NzYwXHU2M0E3XHU1MjM2XHU1M0YwXHVGRjFBXHU1QjgzXHU2Q0ExXHU1NzI4XHU4REQxXHU2NUY2XHU1MTQ4XHU3RUQ5XHU1MUZBXHU2NjBFXHU3ODZFXHU1MzlGXHU1NkUwXHVGRjBDXHU1MjJCXHU2MjhBIGZldGNoIFx1NzY4NFx1NUU5NVx1NUM0Mlx1NjJBNVx1OTUxOVx1NzZGNFx1NjNBNVx1NzUyOVx1N0VEOVx1NEUzQlx1NEVCQVxyXG4gICAgICBpZiAoIShhd2FpdCB3ZWJ1aS5ydW5uaW5nKCkpKSB7XHJcbiAgICAgICAgcmV0dXJuIHJlY29yZChcclxuICAgICAgICAgIGZhbHNlLFxyXG4gICAgICAgICAgcGVuZGluZyA/ICdTbm93THVtYSBcdTZCNjNcdTU3MjhcdTU0MkZcdTUyQThcdUZGMUFcdTdCNDlcdTYzQTdcdTUyMzZcdTUzRjBcdThENzdcdTY3NjVcdTUxOERcdTYzQTVcdTUxNjUnIDogJ1Nub3dMdW1hIFx1NjcyQVx1NTQyRlx1NTJBOFx1RkYxQVx1NTE0OFx1NTQyRlx1NTJBOCBTbm93THVtYSBcdTUxOERcdTYzQTVcdTUxNjUnLFxyXG4gICAgICAgIClcclxuICAgICAgfVxyXG4gICAgICBsZXQgbGlzdDogU25vd0x1bWFQcm9jZXNzW11cclxuICAgICAgdHJ5IHtcclxuICAgICAgICBsaXN0ID0gYXdhaXQgd2VidWkucHJvY2Vzc2VzKClcclxuICAgICAgfSBjYXRjaCAoZXJyb3IpIHtcclxuICAgICAgICByZXR1cm4gcmVjb3JkKGZhbHNlLCBgXHU4QkZCXHU0RTBEXHU1MjMwIFFRIFx1OEZEQlx1N0EwQlx1NTIxN1x1ODg2OFx1RkYxQSR7ZGVzY3JpYmVQcm9jZXNzTGlzdEVycm9yKGVycm9yKX1gKVxyXG4gICAgICB9XHJcbiAgICAgIC8vIFNub3dMdW1hIFx1NzY4NFx1OEQyNlx1NTNGN1x1N0YxM1x1NUI1OFx1NTNFQVx1NTcyOFx1NUI4M1x1ODFFQVx1NURGMVx1ODlDOVx1NUY5N1x1MzAwQ1x1ODEwRlx1MzAwRFx1NjVGNlx1NjI0RFx1NTIzN1x1NjVCMFx1RkYxQVFRIFx1OTAwMFx1NTFGQVx1NTE4RFx1NzY3Qlx1NUY1NVx1NTQwRVx1NTNFRlx1ODBGRFx1NEUwMFx1NzZGNFx1N0VEOVx1NjVFN1x1NzY4NCBudWxsXHUzMDAyXHJcbiAgICAgIC8vIFx1NkNBMVx1OEJBNFx1NTFGQVx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1MzAwMVx1NTNDOFx1NjcwOVx1OEJBNFx1NEUwRFx1NTFGQVx1NTNGN1x1NzY4NFx1OEZEQlx1N0EwQlx1NjVGNlx1RkYwQ1x1NTE0OFx1OEJBOVx1NjNBN1x1NTIzNlx1NTNGMFx1OTAxMFx1NEUyQVx1OTFDRFx1NjVCMFx1NjNBMlx1NkQ0Qlx1RkYwQ1x1NTE4RFx1NjMxMVx1MzAwMlxyXG4gICAgICBpZiAoIWxpc3Quc29tZSgoaXRlbSkgPT4gaXRlbS51aW4gPT09IGJvdCkgJiYgbGlzdC5zb21lKChpdGVtKSA9PiAhaXRlbS51aW4pKSB7XHJcbiAgICAgICAgbGlzdCA9IGF3YWl0IFByb21pc2UuYWxsKFxyXG4gICAgICAgICAgbGlzdC5tYXAoYXN5bmMgKGl0ZW0pID0+IHtcclxuICAgICAgICAgICAgaWYgKGl0ZW0udWluKSByZXR1cm4gaXRlbVxyXG4gICAgICAgICAgICB0cnkge1xyXG4gICAgICAgICAgICAgIHJldHVybiAoYXdhaXQgd2VidWkucmVmcmVzaFByb2Nlc3MoaXRlbS5waWQpKSA/PyBpdGVtXHJcbiAgICAgICAgICAgIH0gY2F0Y2gge1xyXG4gICAgICAgICAgICAgIHJldHVybiBpdGVtXHJcbiAgICAgICAgICAgIH1cclxuICAgICAgICAgIH0pLFxyXG4gICAgICAgIClcclxuICAgICAgfVxyXG4gICAgICBsZXQgcHJvYzogU25vd0x1bWFQcm9jZXNzIHwgbnVsbCA9IG51bGxcclxuICAgICAgbGV0IHJlYXNvbiA9ICcnXHJcbiAgICAgIGlmICh0eXBlb2YgcGlkID09PSAnbnVtYmVyJyAmJiBwaWQgPiAwKSB7XHJcbiAgICAgICAgLy8gXHU1NDExXHU1QkZDXHU5MDEwXHU4ODRDXHU2M0E1XHU1MTY1XHVGRjFBXHU1M0VBXHU4QkE0XHU3NTI4XHU2MjM3XHU3MEI5XHU3Njg0XHU5MEEzXHU0RTAwXHU0RTJBXHU4RkRCXHU3QTBCXHVGRjBDXHU0RTBEXHU1MThEXHU2MzA5XHU1M0Y3XHU5MUNEXHU2NUIwXHU2MzExXHJcbiAgICAgICAgY29uc3QgZm91bmQgPSBsaXN0LmZpbmQoKGl0ZW0pID0+IGl0ZW0ucGlkID09PSBwaWQpXHJcbiAgICAgICAgaWYgKCFmb3VuZCkgcmV0dXJuIHJlY29yZChmYWxzZSwgYFx1OEZEQlx1N0EwQiAke3BpZH0gXHU1REYyXHU3RUNGXHU0RTBEXHU1NzI4XHU0RTg2XHVGRjBDXHU1MjM3XHU2NUIwXHU1MjE3XHU4ODY4XHU1MThEXHU4QkQ1YClcclxuICAgICAgICBpZiAoIWZvdW5kLnVpbikgcmV0dXJuIHJlY29yZChmYWxzZSwgJ1x1OEZEOVx1NEUyQVx1OEZEQlx1N0EwQlx1OEJBNFx1NEUwRFx1NTFGQVx1NzY3Qlx1NUY1NVx1NzY4NFx1NTNGN1x1RkYxQlx1NTE0OFx1NzY3Qlx1NUY1NVx1NTJBOVx1NzQwNlx1NTNGN1x1RkYwQ1x1N0I0OSBTbm93THVtYSBcdThCQzZcdTUyMkJcdTU0MEVcdTUxOERcdThCRDUnKVxyXG4gICAgICAgIGlmIChmb3VuZC51aW4gIT09IGJvdCkgcmV0dXJuIHJlY29yZChmYWxzZSwgYFx1OEZEOVx1NEUyQVx1OEZEQlx1N0EwQlx1NzY3Qlx1NUY1NVx1NzY4NFx1NjYyRiAke2ZvdW5kLnVpbn1cdUZGMENcdTRFMERcdTY2MkZcdTUyQTlcdTc0MDZcdTUzRjcgJHtib3R9YClcclxuICAgICAgICBwcm9jID0gZm91bmRcclxuICAgICAgfSBlbHNlIHtcclxuICAgICAgICBjb25zdCBwaWNrID0gcGlja0JvdFByb2Nlc3MobGlzdCwgYm90KVxyXG4gICAgICAgIHByb2MgPSBwaWNrLnByb2NcclxuICAgICAgICByZWFzb24gPSBwaWNrLnJlYXNvblxyXG4gICAgICB9XHJcbiAgICAgIGlmICghcHJvYykgcmV0dXJuIHJlY29yZChmYWxzZSwgcmVhc29uKVxyXG4gICAgICByZW1lbWJlckJvdE5pY2tuYW1lKFtwcm9jXSlcclxuICAgICAgLy8gXHU1NDBDXHU0RTAwXHU2NUY2XHU5NUY0XHU1M0VBXHU0RkREXHU3NTU5XHU0RTAwXHU0RTJBXHU2M0E1XHU1MTY1XHVGRjFBXHU2M0E1XHU1MTY1XHU1MjREXHU1MTQ4XHU2NEE0XHU5NTAwXHU5NjY0XHU3NkVFXHU2ODA3XHU4RkRCXHU3QTBCXHU1OTE2XHU2MjQwXHU2NzA5XHU1REYyXHU2M0E1XHU1MTY1XHU3Njg0XHU4RkRCXHU3QTBCXHJcbiAgICAgIGNvbnN0IHN0YWxlID0gbmV3IFNldDxudW1iZXI+KClcclxuICAgICAgZm9yIChjb25zdCBpdGVtIG9mIGxpc3QpIHtcclxuICAgICAgICBpZiAoKGl0ZW0uaW5qZWN0ZWQgfHwgaXRlbS5jb25uZWN0ZWQpICYmIGl0ZW0ucGlkICE9PSBwcm9jLnBpZCkgc3RhbGUuYWRkKGl0ZW0ucGlkKVxyXG4gICAgICB9XHJcbiAgICAgIGZvciAoY29uc3Qgb2xkUGlkIG9mIHN0YWxlKSB7XHJcbiAgICAgICAgdHJ5IHtcclxuICAgICAgICAgIGNvbnN0IHVuZG9uZSA9IGF3YWl0IHdlYnVpLnVubG9hZChvbGRQaWQpXHJcbiAgICAgICAgICBpZiAoIXVuZG9uZS5vaykge1xyXG4gICAgICAgICAgICByZXR1cm4gcmVjb3JkKFxyXG4gICAgICAgICAgICAgIGZhbHNlLFxyXG4gICAgICAgICAgICAgIGBcdTUyMDdcdTYzNjJcdTUyQTlcdTc0MDZcdTUzRjdcdTU5MzFcdThEMjVcdUZGMUFcdTY0QTRcdTk1MDAgcGlkICR7b2xkUGlkfSBcdTc2ODRcdTYzQTVcdTUxNjVcdTZDQTFcdTYyMTBcdTUyOUZcdUZGMDgke3VuZG9uZS5tZXNzYWdlfVx1RkYwOVx1RkYwQ1x1NjcyQ1x1NkIyMVx1NkNBMVx1NjcwOVx1NjNBNVx1NTE2NVx1NjVCMFx1NTNGN2AsXHJcbiAgICAgICAgICAgIClcclxuICAgICAgICAgIH1cclxuICAgICAgICAgIGlmIChwZW5kaW5nVmVyaWZ5ID09PSBvbGRQaWQpIHBlbmRpbmdWZXJpZnkgPSBudWxsXHJcbiAgICAgICAgICBpZiAobGFzdEluamVjdGVkUGlkID09PSBvbGRQaWQpIGxhc3RJbmplY3RlZFBpZCA9IG51bGxcclxuICAgICAgICAgIGxvZy5pbmZvKGBcdTUyMDdcdTYzNjJcdTUyQTlcdTc0MDZcdTUzRjdcdUZGMUFcdTVERjJcdTY0QTRcdTk1MDAgcGlkICR7b2xkUGlkfSBcdTc2ODRcdTYzQTVcdTUxNjVgKVxyXG4gICAgICAgIH0gY2F0Y2ggKGVycm9yKSB7XHJcbiAgICAgICAgICByZXR1cm4gcmVjb3JkKFxyXG4gICAgICAgICAgICBmYWxzZSxcclxuICAgICAgICAgICAgYFx1NTIwN1x1NjM2Mlx1NTJBOVx1NzQwNlx1NTNGN1x1NTkzMVx1OEQyNVx1RkYxQVx1NjRBNFx1OTUwMCBwaWQgJHtvbGRQaWR9IFx1NzY4NFx1NjNBNVx1NTE2NVx1NTFGQVx1OTUxOVx1RkYwOCR7KGVycm9yIGFzIEVycm9yKS5tZXNzYWdlfVx1RkYwOVx1RkYwQ1x1NjcyQ1x1NkIyMVx1NkNBMVx1NjcwOVx1NjNBNVx1NTE2NVx1NjVCMFx1NTNGN2AsXHJcbiAgICAgICAgICApXHJcbiAgICAgICAgfVxyXG4gICAgICB9XHJcbiAgICAgIGlmIChwcm9jLmluamVjdGVkICYmIHByb2MuY29ubmVjdGVkKSB7XHJcbiAgICAgICAgbGFzdEluamVjdGVkUGlkID0gcHJvYy5waWRcclxuICAgICAgICBsYXN0QXR0YWNoID0geyBhdDogRGF0ZS5ub3coKSwgb2s6IHRydWUsIG1lc3NhZ2U6IGBcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdUZGMDhwaWQgJHtwcm9jLnBpZH1cdUZGMDlcdTVERjJcdTYzQTVcdTUxNjVgIH1cclxuICAgICAgICByZXR1cm4gbGFzdEF0dGFjaFxyXG4gICAgICB9XHJcbiAgICAgIHRyeSB7XHJcbiAgICAgICAgY29uc3QgcmVzdWx0ID0gYXdhaXQgd2VidWkubG9hZChwcm9jLnBpZClcclxuICAgICAgICBpZiAocmVzdWx0Lm9rKSBsYXN0SW5qZWN0ZWRQaWQgPSBwcm9jLnBpZFxyXG4gICAgICAgIHJldHVybiByZWNvcmQocmVzdWx0Lm9rLCByZXN1bHQub2sgPyBgXHU1REYyXHU2M0E1XHU1MTY1IFFRIFx1OEZEQlx1N0EwQlx1RkYwOHBpZCAke3Byb2MucGlkfVx1RkYwOWAgOiBgXHU2M0E1XHU1MTY1XHU1OTMxXHU4RDI1XHVGRjFBJHtyZXN1bHQubWVzc2FnZX1gKVxyXG4gICAgICB9IGNhdGNoIChlcnJvcikge1xyXG4gICAgICAgIHJldHVybiByZWNvcmQoZmFsc2UsIGBcdTYzQTVcdTUxNjVcdTU5MzFcdThEMjVcdUZGMUEkeyhlcnJvciBhcyBFcnJvcikubWVzc2FnZX1gKVxyXG4gICAgICB9XHJcbiAgICB9LFxyXG4gICAgYXN5bmMgdW5sb2FkTGFzdChwaWQ/OiBudW1iZXIpOiBQcm9taXNlPFNub3dMdW1hUmVzdWx0PiB7XHJcbiAgICAgIGxldCB0YXJnZXQgPSB0eXBlb2YgcGlkID09PSAnbnVtYmVyJyAmJiBwaWQgPiAwID8gcGlkIDogbGFzdEluamVjdGVkUGlkXHJcbiAgICAgIGlmICghdGFyZ2V0KSB7XHJcbiAgICAgICAgLy8gXHU2Q0ExXHU2NzA5XHU2NzJDXHU2QjIxXHU4QkIwXHU1RjU1XHVGRjA4XHU2QkQ0XHU1OTgyXHU2NjJGXHU0RTBBXHU2QjIxXHU0RjFBXHU4QkREXHU2M0E1XHU1MTY1XHU3Njg0XHVGRjA5XHVGRjFBXHU2MzA5XHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU2MjdFXHU5MEEzXHU0RTJBXHU1REYyXHU2M0E1XHU1MTY1XHU3Njg0XHU4RkRCXHU3QTBCXHJcbiAgICAgICAgdHJ5IHtcclxuICAgICAgICAgIGNvbnN0IGxpc3QgPSBhd2FpdCB3ZWJ1aS5wcm9jZXNzZXMoKVxyXG4gICAgICAgICAgY29uc3QgYm90ID0gYm90UVEoKVxyXG4gICAgICAgICAgY29uc3QgZm91bmQgPSBsaXN0LmZpbmQoKGl0ZW0pID0+IGl0ZW0udWluID09PSBib3QgJiYgKGl0ZW0uaW5qZWN0ZWQgfHwgaXRlbS5jb25uZWN0ZWQpKVxyXG4gICAgICAgICAgdGFyZ2V0ID0gZm91bmQ/LnBpZCA/PyAwXHJcbiAgICAgICAgfSBjYXRjaCAoZXJyb3IpIHtcclxuICAgICAgICAgIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogYFx1OEJGQlx1NEUwRFx1NTIzMCBRUSBcdThGREJcdTdBMEJcdTUyMTdcdTg4NjhcdUZGMUEke2Rlc2NyaWJlUHJvY2Vzc0xpc3RFcnJvcihlcnJvcil9YCB9XHJcbiAgICAgICAgfVxyXG4gICAgICB9XHJcbiAgICAgIGlmICghdGFyZ2V0KSByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6ICdcdTZDQTFcdTY3MDlcdTUzRUZcdTY0QTRcdTk1MDBcdTc2ODRcdTYzQTVcdTUxNjVcdUZGMUFcdTUxNDhcdTU3MjhcdTdCMkMgMyBcdTZCNjVcdTYzQTVcdTUxNjVcdTUyQTlcdTc0MDZcdTUzRjcnIH1cclxuICAgICAgdHJ5IHtcclxuICAgICAgICBjb25zdCByZXN1bHQgPSBhd2FpdCB3ZWJ1aS51bmxvYWQodGFyZ2V0KVxyXG4gICAgICAgIGlmIChyZXN1bHQub2spIHtcclxuICAgICAgICAgIHBlbmRpbmdWZXJpZnkgPSBudWxsXHJcbiAgICAgICAgICBpZiAobGFzdEluamVjdGVkUGlkID09PSB0YXJnZXQpIGxhc3RJbmplY3RlZFBpZCA9IG51bGxcclxuICAgICAgICAgIGxhc3RBdHRhY2ggPSB7IGF0OiBEYXRlLm5vdygpLCBvazogZmFsc2UsIG1lc3NhZ2U6IGBcdTVERjJcdTY0QTRcdTk1MDAgcGlkICR7dGFyZ2V0fSBcdTc2ODRcdTYzQTVcdTUxNjVgIH1cclxuICAgICAgICAgIGxvZy5pbmZvKGxhc3RBdHRhY2gubWVzc2FnZSlcclxuICAgICAgICB9IGVsc2Uge1xyXG4gICAgICAgICAgbG9nLndhcm4oYFx1NjRBNFx1OTUwMCBwaWQgJHt0YXJnZXR9IFx1NzY4NFx1NjNBNVx1NTE2NVx1NTkzMVx1OEQyNVx1RkYxQSR7cmVzdWx0Lm1lc3NhZ2UgfHwgJ1x1NjRBNFx1OTUwMFx1NTkzMVx1OEQyNSd9YClcclxuICAgICAgICB9XHJcbiAgICAgICAgcmV0dXJuIHJlc3VsdFxyXG4gICAgICB9IGNhdGNoIChlcnJvcikge1xyXG4gICAgICAgIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogYFx1NjRBNFx1OTUwMFx1NjNBNVx1NTE2NVx1NTkzMVx1OEQyNVx1RkYxQSR7KGVycm9yIGFzIEVycm9yKS5tZXNzYWdlfWAgfVxyXG4gICAgICB9XHJcbiAgICB9LFxyXG4gICAgcmVjb25jaWxlQXR0YWNoLFxyXG4gICAgYXN5bmMgY29uZmlybUxvZ2luKHVpbjogc3RyaW5nKTogUHJvbWlzZTxib29sZWFuPiB7XHJcbiAgICAgIGNvbnN0IGJvdCA9IGJvdFFRKClcclxuICAgICAgY29uc3QgcGVuZCA9IHBlbmRpbmdWZXJpZnlcclxuICAgICAgaWYgKFN0cmluZyh1aW4pID09PSBib3QpIHtcclxuICAgICAgICBpZiAocGVuZCAhPT0gbnVsbCkge1xyXG4gICAgICAgICAgcGVuZGluZ1ZlcmlmeSA9IG51bGxcclxuICAgICAgICAgIGxhc3RBdHRhY2ggPSB7IGF0OiBEYXRlLm5vdygpLCBvazogdHJ1ZSwgbWVzc2FnZTogYFx1NURGMlx1NjgzOFx1NUJGOVx1RkYxQXBpZCAke3BlbmR9IFx1NzY3Qlx1NUY1NVx1NzY4NFx1NUMzMVx1NjYyRlx1NjczQVx1NTY2OFx1NEVCQVx1NTNGNyAke2JvdH1gIH1cclxuICAgICAgICAgIGxvZy5pbmZvKGxhc3RBdHRhY2gubWVzc2FnZSlcclxuICAgICAgICB9XHJcbiAgICAgICAgcmV0dXJuIHRydWVcclxuICAgICAgfVxyXG4gICAgICBwZW5kaW5nVmVyaWZ5ID0gbnVsbFxyXG4gICAgICBsZXQgdW5kb25lID0gZmFsc2VcclxuICAgICAgaWYgKHBlbmQgIT09IG51bGwpIHtcclxuICAgICAgICBpZiAobGFzdEluamVjdGVkUGlkID09PSBwZW5kKSBsYXN0SW5qZWN0ZWRQaWQgPSBudWxsXHJcbiAgICAgICAgdHJ5IHtcclxuICAgICAgICAgIHVuZG9uZSA9IChhd2FpdCB3ZWJ1aS51bmxvYWQocGVuZCkpLm9rXHJcbiAgICAgICAgfSBjYXRjaCAoZXJyb3IpIHtcclxuICAgICAgICAgIGxvZy53YXJuKCdcdTY0QTRcdTk1MDBcdTYzQTVcdTUxNjVcdTU5MzFcdThEMjVcdUZGMUEnLCAoZXJyb3IgYXMgRXJyb3IpLm1lc3NhZ2UpXHJcbiAgICAgICAgfVxyXG4gICAgICB9XHJcbiAgICAgIGNvbnN0IHRhaWwgPSBwZW5kID09PSBudWxsID8gJycgOiB1bmRvbmUgPyAnXHVGRjBDXHU1RTc2XHU2NEE0XHU5NTAwXHU0RTg2XHU2M0E1XHU1MTY1JyA6IGBcdUZGMUJwaWQgJHtwZW5kfSBcdTc2ODRcdTYzQTVcdTUxNjVcdTY0QTRcdTRFMERcdTYzODlcdUZGMENcdTkxQ0RcdTU0MkZcdTkwQTNcdTRFMkEgUVEgXHU1QzMxXHU2Q0ExXHU0RTg2YFxyXG4gICAgICByZXR1cm4gcmVjb3JkKGZhbHNlLCBgXHU4RkRFXHU0RTBBXHU3Njg0XHU2NjJGICR7dWluIHx8ICdcdTY3MkFcdTc3RTVcdTUzRjcnfVx1RkYwQ1x1NEUwRFx1NjYyRlx1NjczQVx1NTY2OFx1NEVCQVx1NTNGNyAke2JvdH1cdUZGMENcdTVERjJcdTY1QURcdTVGMDBcdTRFMERcdTc1Mjgke3RhaWx9YCkub2tcclxuICAgIH0sXHJcbiAgICBsb2dpblN0YXRlKCk6IHsgb2s6IGJvb2xlYW47IG1lc3NhZ2U6IHN0cmluZzsgY29kZTogc3RyaW5nIH0ge1xyXG4gICAgICByZXR1cm4gd2VidWkubG9naW5TdGF0ZSgpXHJcbiAgICB9LFxyXG4gICAgcGFzc3dvcmQoKTogc3RyaW5nIHtcclxuICAgICAgcmV0dXJuIG9wdGlvbnMucGFzc3dvcmQoKVxyXG4gICAgfSxcclxuICAgIGFzeW5jIHJlc2V0UGFzc3dvcmQoKTogUHJvbWlzZTxTbm93THVtYVJlc3VsdD4ge1xyXG4gICAgICBjb25zdCBpbnN0ID0gZGV0ZWN0SW5zdGFsbChkaXIoKSlcclxuICAgICAgaWYgKCFpbnN0Lmluc3RhbGxlZCkgcmV0dXJuIHsgb2s6IGZhbHNlLCBtZXNzYWdlOiBpbnN0LnJlYXNvbiB9XHJcbiAgICAgIGlmIChjaGlsZCkge1xyXG4gICAgICAgIHRyeSB7XHJcbiAgICAgICAgICBjaGlsZC5raWxsKClcclxuICAgICAgICB9IGNhdGNoIHtcclxuICAgICAgICAgIC8vIFx1NURGMlx1N0VDRlx1OTAwMFx1NEU4NlxyXG4gICAgICAgIH1cclxuICAgICAgfSBlbHNlIGlmIChhd2FpdCB3ZWJ1aS5ydW5uaW5nKCkpIHtcclxuICAgICAgICAvLyBcdTRFMERcdTY2MkZcdTYzRDJcdTRFRjZcdTU0MkZcdTUyQThcdTc2ODRcdUZGMUFcdTc4NkVcdThCQTRcdTUzNjBcdTc3NDBcdTYzQTdcdTUyMzZcdTUzRjBcdTdBRUZcdTUzRTNcdTc2ODRcdTVDMzFcdTY2MkZcdTkxNERcdTdGNkVcdTc2RUVcdTVGNTVcdTkxQ0NcdTkwQTNcdTRFRkRcdUZGMENcdTYyNERcdTY1NjJcdTUwNUNcdTVCODNcclxuICAgICAgICBjb25zdCBwaWQgPSBhd2FpdCBmaW5kUnVubmluZ1BpZCgpXHJcbiAgICAgICAgaWYgKCFwaWQpIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogJ1x1NjcwOVx1NEUwMFx1NEUyQSBTbm93THVtYSBcdTU3MjhcdThGRDBcdTg4NENcdUZGMENcdTRGNDZcdTRFMERcdTY2MkZcdTkxNERcdTdGNkVcdTc2RUVcdTVGNTVcdTkxQ0NcdTkwQTNcdTRFRkRcdUZGMENcdTZDQTFcdTZDRDVcdTY2RkZcdTRGNjBcdTkxQ0RcdTdGNkUnIH1cclxuICAgICAgICB0cnkge1xyXG4gICAgICAgICAgcHJvY2Vzcy5raWxsKHBpZClcclxuICAgICAgICB9IGNhdGNoIChlcnJvcikge1xyXG4gICAgICAgICAgcmV0dXJuIHsgb2s6IGZhbHNlLCBtZXNzYWdlOiBgXHU1MDVDXHU0RTBEXHU2Mzg5XHU2QjYzXHU1NzI4XHU4RkQwXHU4ODRDXHU3Njg0IFNub3dMdW1hXHVGRjFBJHsoZXJyb3IgYXMgRXJyb3IpLm1lc3NhZ2V9YCB9XHJcbiAgICAgICAgfVxyXG4gICAgICB9XHJcbiAgICAgIGZvciAobGV0IGkgPSAwOyBpIDwgMjAgJiYgKGF3YWl0IHdlYnVpLnJ1bm5pbmcoKSk7IGkgKz0gMSkgYXdhaXQgc2xlZXAoNTAwKVxyXG4gICAgICB0cnkge1xyXG4gICAgICAgIHVubGlua1N5bmMoam9pbihpbnN0LmRpciwgJ2NvbmZpZycsICd3ZWJ1aS5qc29uJykpXHJcbiAgICAgIH0gY2F0Y2gge1xyXG4gICAgICAgIC8vIFx1NjcyQ1x1Njc2NVx1NUMzMVx1NkNBMVx1NjcwOVxyXG4gICAgICB9XHJcbiAgICAgIHdlYnVpLnJlc2V0VG9rZW4oKVxyXG4gICAgICBvcHRpb25zLnNhdmVQYXNzd29yZChnZW5lcmF0ZVBhc3N3b3JkKCksIHRydWUpXHJcbiAgICAgIHJldHVybiBzdGFydE9uY2UoKVxyXG4gICAgfSxcclxuICAgIGhlYWxNaXNzaW5nUGFzc3dvcmQsXHJcbiAgICByZXNldCgpOiB2b2lkIHtcclxuICAgICAgbGFzdEF0dGFjaCA9IHsgYXQ6IDAsIG9rOiBmYWxzZSwgbWVzc2FnZTogJycgfVxyXG4gICAgICBwZW5kaW5nVmVyaWZ5ID0gbnVsbFxyXG4gICAgICBsYXN0SW5qZWN0ZWRQaWQgPSBudWxsXHJcbiAgICAgIGJvdE5pY2tuYW1lID0gJydcclxuICAgICAgYm90Tmlja25hbWVGb3IgPSAnJ1xyXG4gICAgICBsYXN0UmVjb25jaWxlQXQgPSAwXHJcbiAgICAgIHdlYnVpLnJlc2V0VG9rZW4oKVxyXG4gICAgICBsb2cuaW5mbygnXHU1REYyXHU2RTA1XHU3QTdBIFNub3dMdW1hIFx1NEYxQVx1OEJERFx1N0YxM1x1NUI1OCcpXHJcbiAgICB9LFxyXG4gICAgZGlzcG9zZSgpOiB2b2lkIHtcclxuICAgICAgY29uc3QgcHJvYyA9IGNoaWxkXHJcbiAgICAgIGNoaWxkID0gbnVsbFxyXG4gICAgICBpZiAoIXByb2MgfHwgcHJvYy5leGl0Q29kZSAhPT0gbnVsbCkgcmV0dXJuXHJcbiAgICAgIHRyeSB7XHJcbiAgICAgICAgcHJvYy5raWxsKClcclxuICAgICAgICBsb2cuaW5mbygnXHU2M0QyXHU0RUY2XHU2NTM2XHU1QzNFXHVGRjFBXHU1REYyXHU1MDVDXHU2Mzg5XHU4MUVBXHU1REYxXHU1NDJGXHU1MkE4XHU3Njg0IFNub3dMdW1hJylcclxuICAgICAgfSBjYXRjaCB7XHJcbiAgICAgICAgLy8gXHU4RkRCXHU3QTBCXHU1REYyXHU3RUNGXHU4MUVBXHU1REYxXHU5MDAwXHU1MUZBXHU0RTg2XHJcbiAgICAgIH1cclxuICAgIH0sXHJcbiAgICBnZXQgb3duc1Byb2Nlc3MoKTogYm9vbGVhbiB7XHJcbiAgICAgIHJldHVybiBCb29sZWFuKGNoaWxkKVxyXG4gICAgfSxcclxuICAgIGdldCBsYXN0QXR0YWNoKCk6IEF0dGFjaFJlc3VsdCB7XHJcbiAgICAgIHJldHVybiBsYXN0QXR0YWNoXHJcbiAgICB9LFxyXG4gICAgZ2V0IGJvdE5pY2tuYW1lKCk6IHN0cmluZyB7XHJcbiAgICAgIHJldHVybiBib3ROaWNrbmFtZVxyXG4gICAgfSxcclxuICAgIGdldCB3ZWJ1aVVybCgpOiBzdHJpbmcge1xyXG4gICAgICByZXR1cm4gYCR7d2VidWkuYmFzZSgpfS9gXHJcbiAgICB9LFxyXG4gIH1cclxufVxyXG4iLCAiLy8gTHVtYSBcdTAwQjcgU25vd0x1bWEgXHU2M0E3XHU1MjM2XHU1M0YwXHVGRjA4V2ViVUlcdUZGMDlcdTVCQTJcdTYyMzdcdTdBRUZcdUZGMUFcdTc2N0JcdTVGNTVcdTYzNjIgdG9rZW5cdTMwMDFcdThCRkIgUVEgXHU4RkRCXHU3QTBCXHU1MjE3XHU4ODY4XHUzMDAxXHU2Q0U4XHU1MTY1IC8gXHU2NEE0XHU5NTAwXHU2Q0U4XHU1MTY1XHUzMDAyXHJcbi8vXHJcbi8vIFx1NTNFQVx1NTcyOCAxMjcuMC4wLjE6PHdlYnVpUG9ydD4gXHU0RTBBXHU1NDhDXHU2NzJDXHU2NzNBXHU3Njg0IFNub3dMdW1hIFx1OEJGNFx1OEJERFx1RkYwQ1x1NEUwRFx1NzhCMFx1NUI4M1x1NzY4NFx1NzUyOFx1NjIzN1x1NTM0Rlx1OEJBRVx1RkYwOFx1NTQwQ1x1NjEwRlx1NEUwRVx1NTQyNlx1NzUzMVx1NEUzQlx1NEVCQVx1NTFCM1x1NUI5QVx1RkYwOVx1MzAwMlxyXG4vLyBcdTVCQzZcdTc4MDFcdTc1MzFcdTYzRDJcdTRFRjZcdTc1MUZcdTYyMTBcdTVFNzZcdTRGRERcdTVCNThcdUZGMDhcdTdCMkNcdTRFMDBcdTZCMjFcdTU0MkZcdTUyQTggU25vd0x1bWEgXHU2NUY2XHU5MDFBXHU4RkM3IFNOT1dMVU1BX1dFQlVJX0JPT1RTVFJBUF9QQVNTV09SRCBcdTRFQTRcdTdFRDlcdTVCODNcdUZGMDlcdUZGMENcclxuLy8gXHU2MjQwXHU0RUU1XHU4RkQ5XHU5MUNDXHU1M0VBXHU3QkExXHUzMDBDXHU2MkZGXHU1QkM2XHU3ODAxXHU2MzYyIHRva2VuXHUzMDBEXHVGRjBDdG9rZW4gXHU4RkM3XHU2NzFGXHU2MjE2XHU1QkM2XHU3ODAxXHU1M0Q4XHU0RTg2XHU1QzMxXHU5MUNEXHU2NUIwXHU3NjdCXHU1RjU1XHUzMDAyXHJcblxyXG5pbXBvcnQgeyByZWdpc3RlclNlY3JldCB9IGZyb20gJy4uLy4uL2NvcmUvcmVkYWN0LmpzJ1xyXG5cclxuLyoqIFx1NjNBN1x1NTIzNlx1NTNGMFx1OTFDQ1x1NEUwMFx1NEUyQSBRUSBcdThGREJcdTdBMEJcdTc2ODRcdTcyQjZcdTYwMDFcdUZGMDhcdTVCNTdcdTZCQjVcdTg4QzFcdTUyNkFcdTgxRUEgL2FwaS9wcm9jZXNzZXNcdUZGMDlcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBTbm93THVtYVByb2Nlc3Mge1xyXG4gIC8qKiBcdThGREJcdTdBMEJcdTUzRjdcdTMwMDIgKi9cclxuICBwaWQ6IG51bWJlclxyXG4gIC8qKiBcdThGREJcdTdBMEJcdTU0MERcdUZGMDhcdTRFMDBcdTgyMkNcdTY2MkYgUVEuZXhlXHVGRjA5XHUzMDAyICovXHJcbiAgbmFtZTogc3RyaW5nXHJcbiAgLyoqIFNub3dMdW1hIFx1NURGMlx1N0VDRlx1NjI4QVx1OEZEOVx1NEUyQVx1OEZEQlx1N0EwQiBob29rIFx1NEUwQVx1NEU4Nlx1MzAwMiAqL1xyXG4gIGluamVjdGVkOiBib29sZWFuXHJcbiAgLyoqIGhvb2sgXHU0RTRCXHU1NDBFXHU3Njg0XHU4RkRFXHU2M0E1XHU2NjJGXHU1NDI2XHU2QjYzXHU1RTM4XHUzMDAyICovXHJcbiAgY29ubmVjdGVkOiBib29sZWFuXHJcbiAgLyoqIFx1OEZEOVx1NEUyQVx1OEZEQlx1N0EwQlx1OTFDQ1x1NzY4NCBRUSBcdTVERjJcdTdFQ0ZcdTc2N0JcdTVGNTVcdTMwMDIgKi9cclxuICBsb2dnZWRJbjogYm9vbGVhblxyXG4gIC8qKiBTbm93THVtYSBcdTdFRDlcdTc2ODRcdTUzOUZcdTU5Q0JcdTcyQjZcdTYwMDFcdTY1ODdcdTVCNTdcdTMwMDIgKi9cclxuICBzdGF0dXM6IHN0cmluZ1xyXG4gIC8qKiBTbm93THVtYSBcdTdFRDlcdTc2ODRcdTk1MTlcdThCRUZcdUZGMDhcdTZDQTFcdTY3MDlcdTVDMzFcdTY2MkZcdTdBN0FcdTRFMzJcdUZGMDlcdTMwMDIgKi9cclxuICBlcnJvcjogc3RyaW5nXHJcbiAgLyoqIFx1NzY3Qlx1NUY1NVx1NzY4NCBRUSBcdTUzRjdcdUZGMUJcdThCQTRcdTRFMERcdTUxRkFcdTY3NjVcdTY2MkZcdTdBN0FcdTRFMzJcdTMwMDIgKi9cclxuICB1aW46IHN0cmluZ1xyXG4gIC8qKiBcdTY2MzVcdTc5RjBcdTMwMDIgKi9cclxuICBuaWNrbmFtZTogc3RyaW5nXHJcbn1cclxuXHJcbi8qKiBcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQTJcdTYyMzdcdTdBRUZcdTk3MDBcdTg5ODFcdTc2ODRcdThGOTNcdTUxNjVcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBTbm93THVtYVdlYlVpT3B0aW9ucyB7XHJcbiAgLyoqIFx1NjNBN1x1NTIzNlx1NTNGMFx1N0FFRlx1NTNFM1x1RkYwOFx1NzNCMFx1NTNENlx1RkYwQ1x1OTc2Mlx1Njc3Rlx1NjUzOVx1NEU4Nlx1NEUwRFx1NzUyOFx1OTFDRFx1NUVGQVx1RkYwOVx1MzAwMiAqL1xyXG4gIHBvcnQ6ICgpID0+IG51bWJlclxyXG4gIC8qKiBcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQzZcdTc4MDFcdUZGMDhcdTczQjBcdTUzRDZcdUZGMDlcdTMwMDIgKi9cclxuICBwYXNzd29yZDogKCkgPT4gc3RyaW5nXHJcbn1cclxuXHJcbi8qKiBcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQTJcdTYyMzdcdTdBRUZcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBTbm93THVtYVdlYlVpIHtcclxuICAvKiogXHU2M0E3XHU1MjM2XHU1M0YwXHU1NzMwXHU1NzQwXHVGRjA4XHU5NzYyXHU2NzdGXHU0RTBBXHUzMDBDXHU2MjUzXHU1RjAwXHU2M0E3XHU1MjM2XHU1M0YwXHUzMDBEXHU3NTI4XHVGRjA5XHUzMDAyICovXHJcbiAgYmFzZSgpOiBzdHJpbmdcclxuICAvKiogXHU3NjdCXHU1RjU1XHU2MzYyIHRva2VuXHVGRjFCXHU2Q0ExXHU1QkM2XHU3ODAxIC8gXHU1QkM2XHU3ODAxXHU0RTBEXHU1QkY5XHU0RjFBXHU2MjlCXHU5NTE5XHUzMDAyICovXHJcbiAgbG9naW4oKTogUHJvbWlzZTxzdHJpbmc+XHJcbiAgLyoqIFx1NjNBN1x1NTIzNlx1NTNGMFx1OEZEQlx1N0EwQlx1NjYyRlx1NTQyNlx1NTcyOFx1RkYwOFx1ODBGRFx1NTZERSAvYXBpL3N0YXR1cyBcdTVDMzFcdTdCOTdcdUZGMDlcdTMwMDIgKi9cclxuICBydW5uaW5nKCk6IFByb21pc2U8Ym9vbGVhbj5cclxuICAvKiogXHU2NzAwXHU4RkQxXHU0RTAwXHU2QjIxXHU1REYyXHU3N0U1XHU3Njg0XHU3NjdCXHU1RjU1XHU3RUQzXHU4QkJBXHVGRjA4XHU1M0VBXHU4QkZCXHU3RjEzXHU1QjU4XHVGRjBDXHU0RTBEXHU0RjFBXHU4OUU2XHU1M0QxXHU3NzFGXHU1QjlFXHU3NjdCXHU1RjU1XHVGRjA5XHUzMDAyICovXHJcbiAgbG9naW5TdGF0ZSgpOiB7IG9rOiBib29sZWFuOyBtZXNzYWdlOiBzdHJpbmc7IGNvZGU6IHN0cmluZyB9XHJcbiAgLyoqIFx1NjI0Qlx1OTFDQ1x1NjcwOVx1NkNBMVx1NjcwOVx1OEZEOFx1NTcyOFx1NjcwOVx1NjU0OFx1NjcxRlx1NTE4NVx1NzY4NFx1NzY3Qlx1NUY1NSB0b2tlblx1RkYwOFx1NTQwRVx1NTNGMFx1NUJGOVx1OEQyNlx1NjM2RVx1NkI2NFx1NTFCM1x1NUI5QVx1ODBGRFx1NEUwRFx1ODBGRFx1NjdFNVx1OEZEQlx1N0EwQlx1NTIxN1x1ODg2OFx1RkYxQlx1NkNBMSB0b2tlbiBcdTVDMzFcdThERjNcdThGQzdcdUZGMENcdTdFRERcdTRFMERcdTg5RTZcdTUzRDFcdTc2N0JcdTVGNTVcdUZGMDlcdTMwMDIgKi9cclxuICBoYXNUb2tlbigpOiBib29sZWFuXHJcbiAgLyoqIFx1OEJGQiBRUSBcdThGREJcdTdBMEJcdTUyMTdcdTg4NjhcdTMwMDIgKi9cclxuICBwcm9jZXNzZXMoKTogUHJvbWlzZTxTbm93THVtYVByb2Nlc3NbXT5cclxuICAvKipcclxuICAgKiBcdThCQTkgU25vd0x1bWEgXHU5MUNEXHU2NUIwXHU2M0EyXHU2RDRCXHU2N0QwXHU0RTJBXHU4RkRCXHU3QTBCXHU3NjdCXHU1RjU1XHU3Njg0XHU4RDI2XHU1M0Y3XHVGRjA4XHU0RjFBXHU1RjNBXHU1MjM2XHU0RjVDXHU1RTlGXHU1QjgzXHU3Njg0XHU4RDI2XHU1M0Y3XHU3RjEzXHU1QjU4XHVGRjA5XHVGRjBDXHU4RkQ0XHU1NkRFXHU2NzAwXHU2NUIwXHU3Njg0XHU4RkRCXHU3QTBCXHU0RkUxXHU2MDZGXHUzMDAyXHJcbiAgICogQHBhcmFtIHBpZCBcdThGREJcdTdBMEJcdTUzRjdcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY3MDBcdTY1QjBcdThGREJcdTdBMEJcdTRGRTFcdTYwNkZcdUZGMUJcdTYzQTdcdTUyMzZcdTUzRjBcdTZDQTFcdTdFRDlcdTU2REVcdTY3NjVcdTY1RjZcdTY2MkYgbnVsbFx1MzAwMlxyXG4gICAqL1xyXG4gIHJlZnJlc2hQcm9jZXNzKHBpZDogbnVtYmVyKTogUHJvbWlzZTxTbm93THVtYVByb2Nlc3MgfCBudWxsPlxyXG4gIC8qKiBcdTdFRDlcdTY3RDBcdTRFMkFcdThGREJcdTdBMEJcdTZDRThcdTUxNjUgaG9va1x1MzAwMiAqL1xyXG4gIGxvYWQocGlkOiBudW1iZXIpOiBQcm9taXNlPHsgb2s6IGJvb2xlYW47IG1lc3NhZ2U6IHN0cmluZyB9PlxyXG4gIC8qKiBcdTY0QTRcdTk1MDBcdTY3RDBcdTRFMkFcdThGREJcdTdBMEJcdTc2ODRcdTZDRThcdTUxNjVcdTMwMDIgKi9cclxuICB1bmxvYWQocGlkOiBudW1iZXIpOiBQcm9taXNlPHsgb2s6IGJvb2xlYW47IG1lc3NhZ2U6IHN0cmluZyB9PlxyXG4gIC8qKiBcdTVGRDhcdTYzODlcdTdGMTNcdTVCNThcdTc2ODQgdG9rZW5cdUZGMDhcdTkxQ0RcdTU0MkYgU25vd0x1bWEgLyBcdTY1MzlcdTVCQzZcdTc4MDFcdTU0MEVcdThDMDNcdTc1MjhcdUZGMDlcdTMwMDIgKi9cclxuICByZXNldFRva2VuKCk6IHZvaWRcclxufVxyXG5cclxuLyoqIHRva2VuIFx1NjcwOVx1NjU0OFx1NjcxRlx1RkYxQTMwIFx1NTIwNlx1OTQ5Rlx1NUMzMVx1OTFDRFx1NjVCMFx1NzY3Qlx1NUY1NVx1NEUwMFx1NkIyMVx1RkYwQ1x1OTA3Rlx1NTE0RFx1NjJGRlx1Nzc0MFx1OEZDN1x1NjcxRiB0b2tlbiBcdTRFMDBcdTc2RjQgNDAxXHUzMDAyICovXHJcbmNvbnN0IFRPS0VOX1RUTCA9IDMwICogNjBfMDAwXHJcblxyXG4vKiogXHU3NjdCXHU1RjU1XHU1OTMxXHU4RDI1XHU1NDBFXHU3Njg0XHU1QzAxXHU5NTAxXHVGRjFBXHU1NDBDXHU0RTAwXHU1QkM2XHU3ODAxXHUzMDAxXHU1MUI3XHU1Mzc0XHU2Q0ExXHU1MjMwXHU0RTRCXHU1MjREXHU0RTBEXHU1MThEXHU2MjUzIC9hcGkvbG9naW5cdUZGMDhcdTk2MzJcdTZCNjJcdTYyOEFcdTVDMURcdThCRDVcdTZCMjFcdTY1NzBcdTgwMTdcdTUxNDlcdUZGMDlcdTMwMDIgKi9cclxuaW50ZXJmYWNlIExvZ2luQmxvY2sge1xyXG4gIC8qKiBcdTg5RTZcdTUzRDFcdTVDMDFcdTk1MDFcdTY1RjZcdTc2ODRcdTVCQzZcdTc4MDFcdUZGMUFcdTVCQzZcdTc4MDFcdTYzNjJcdTRFODZcdTVDMzFcdTgxRUFcdTUyQThcdTg5RTNcdTk2NjRcdTMwMDIgKi9cclxuICBwYXNzd29yZDogc3RyaW5nXHJcbiAgLyoqIFx1NUMwMVx1OTUwMVx1NTM5Rlx1NTZFMFx1NTIwNlx1N0M3Qlx1RkYwOFx1NEUwRSBTbm93THVtYVdlYlVpRXJyb3IuY29kZSBcdTRFMDBcdTgxRjRcdUZGMDlcdTMwMDIgKi9cclxuICBjb2RlOiBzdHJpbmdcclxuICAvKiogXHU3RUQ5XHU0RTNCXHU0RUJBXHU3NzBCXHU3Njg0XHU4QkY0XHU2NjBFXHUzMDAyICovXHJcbiAgbWVzc2FnZTogc3RyaW5nXHJcbiAgLyoqIFx1ODlFM1x1OTY2NFx1NjVGNlx1OTVGNFx1RkYwOFx1NkJFQlx1NzlEMlx1RkYwOVx1RkYxQkluZmluaXR5ID0gXHU3QjQ5XHU1QkM2XHU3ODAxXHU1M0Q4XHU2NkY0XHU2MjE2IHJlc2V0VG9rZW4gXHU2MjREXHU4OUUzXHU5NjY0XHUzMDAyICovXHJcbiAgdW50aWw6IG51bWJlclxyXG59XHJcblxyXG4vKiogXHU2M0E3XHU1MjM2XHU1M0YwXHU2M0E1XHU1M0UzXHU4QzAzXHU3NTI4XHU1OTMxXHU4RDI1XHVGRjFBc3RhdHVzIFx1NjYyRiBIVFRQIFx1NzJCNlx1NjAwMVx1NzgwMVx1RkYwQ2NvZGUgXHU2NjJGXHU2M0QyXHU0RUY2XHU4MUVBXHU1REYxXHU3Njg0XHU1MjA2XHU3QzdCXHUzMDAyICovXHJcbmV4cG9ydCBjbGFzcyBTbm93THVtYVdlYlVpRXJyb3IgZXh0ZW5kcyBFcnJvciB7XHJcbiAgcmVhZG9ubHkgc3RhdHVzOiBudW1iZXJcclxuICByZWFkb25seSBjb2RlOiBzdHJpbmdcclxuXHJcbiAgLyoqXHJcbiAgICogQHBhcmFtIG1lc3NhZ2UgXHU3RUQ5XHU0RTNCXHU0RUJBXHU3NzBCXHU3Njg0XHU4QkY0XHU2NjBFXHUzMDAyXHJcbiAgICogQHBhcmFtIG9wdGlvbnMuc3RhdHVzIEhUVFAgXHU3MkI2XHU2MDAxXHU3ODAxXHVGRjA4MCA9IFx1NjgzOVx1NjcyQ1x1NkNBMVx1OEZERVx1NEUwQVx1RkYwOVx1MzAwMlxyXG4gICAqIEBwYXJhbSBvcHRpb25zLmNvZGUgXHU1MjA2XHU3QzdCXHVGRjFBbm8tcGFzc3dvcmQgLyBtdXN0LWNoYW5nZSAvIHVuYXV0aG9yaXplZCAvIGxvY2tlZCAvIHN0YWxlIC8gb2ZmbGluZVx1MzAwMlxyXG4gICAqL1xyXG4gIGNvbnN0cnVjdG9yKG1lc3NhZ2U6IHN0cmluZywgb3B0aW9uczogeyBzdGF0dXM/OiBudW1iZXI7IGNvZGU/OiBzdHJpbmcgfSA9IHt9KSB7XHJcbiAgICBzdXBlcihtZXNzYWdlKVxyXG4gICAgdGhpcy5uYW1lID0gJ1Nub3dMdW1hV2ViVWlFcnJvcidcclxuICAgIHRoaXMuc3RhdHVzID0gb3B0aW9ucy5zdGF0dXMgPz8gMFxyXG4gICAgdGhpcy5jb2RlID0gb3B0aW9ucy5jb2RlID8/ICcnXHJcbiAgfVxyXG59XHJcblxyXG4vKipcclxuICogXHU2MjhBXHU0RTAwXHU0RTJBIC9hcGkvcHJvY2Vzc2VzIFx1Njc2MVx1NzZFRVx1ODhDMVx1NTI2QVx1NjIxMFx1OTc2Mlx1Njc3Rlx1NzUyOFx1NzY4NFx1N0VEM1x1Njc4NFx1MzAwMlxyXG4gKiBAcGFyYW0gaXRlbSBcdTYzQTdcdTUyMzZcdTUzRjBcdThGRDRcdTU2REVcdTc2ODRcdTUzOUZcdTU5Q0JcdTY3NjFcdTc2RUVcdTMwMDJcclxuICogQHJldHVybnMgXHU4RkRCXHU3QTBCXHU0RkUxXHU2MDZGXHVGRjFCXHU0RTBEXHU2NjJGXHU1QkY5XHU4QzYxXHU2MjE2IHBpZCBcdTRFMERcdTU0MDhcdTZDRDVcdTY1RjZcdTdFRDkgbnVsbFx1MzAwMlxyXG4gKi9cclxuZnVuY3Rpb24gdG9Qcm9jZXNzKGl0ZW06IHVua25vd24pOiBTbm93THVtYVByb2Nlc3MgfCBudWxsIHtcclxuICBpZiAoIWl0ZW0gfHwgdHlwZW9mIGl0ZW0gIT09ICdvYmplY3QnKSByZXR1cm4gbnVsbFxyXG4gIGNvbnN0IHJhdyA9IGl0ZW0gYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj5cclxuICBjb25zdCBwaWQgPSBOdW1iZXIocmF3LnBpZCkgfHwgMFxyXG4gIGlmIChwaWQgPD0gMCkgcmV0dXJuIG51bGxcclxuICBjb25zdCBhY2NvdW50ID0gKHJhdy5hY2NvdW50ICYmIHR5cGVvZiByYXcuYWNjb3VudCA9PT0gJ29iamVjdCcgPyByYXcuYWNjb3VudCA6IHt9KSBhcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPlxyXG4gIC8vIFNub3dMdW1hIFx1OEJBNFx1NEUwRFx1NTFGQVx1NTNGN1x1NjVGNlx1NTNFRlx1ODBGRFx1N0VEOSBudWxsIC8gJycgLyAnMCdcdUZGMUFcdTdFREZcdTRFMDBcdTYzMDlcdTdBN0FcdTRFMzJcdTU5MDRcdTc0MDZcdUZGMENcdTUyMkJcdTVGNTNcdTYyMTBcdTc3MUZcdTVCOUVcdThEMjZcdTUzRjdcclxuICBjb25zdCByYXdVaW4gPSBTdHJpbmcoYWNjb3VudC51aW4gPz8gcmF3LnVpbiA/PyAnJykudHJpbSgpXHJcbiAgcmV0dXJuIHtcclxuICAgIHBpZCxcclxuICAgIG5hbWU6IHR5cGVvZiByYXcubmFtZSA9PT0gJ3N0cmluZycgPyByYXcubmFtZSA6ICcnLFxyXG4gICAgaW5qZWN0ZWQ6IHJhdy5pbmplY3RlZCA9PT0gdHJ1ZSxcclxuICAgIGNvbm5lY3RlZDogcmF3LmNvbm5lY3RlZCA9PT0gdHJ1ZSxcclxuICAgIGxvZ2dlZEluOiByYXcubG9nZ2VkSW4gPT09IHRydWUsXHJcbiAgICBzdGF0dXM6IHR5cGVvZiByYXcuc3RhdHVzID09PSAnc3RyaW5nJyA/IHJhdy5zdGF0dXMgOiAnJyxcclxuICAgIGVycm9yOiB0eXBlb2YgcmF3LmVycm9yID09PSAnc3RyaW5nJyA/IHJhdy5lcnJvciA6ICcnLFxyXG4gICAgdWluOiByYXdVaW4gPT09ICcwJyA/ICcnIDogcmF3VWluLFxyXG4gICAgbmlja25hbWU6IHR5cGVvZiBhY2NvdW50Lm5pY2tuYW1lID09PSAnc3RyaW5nJyA/IGFjY291bnQubmlja25hbWUgOiAnJyxcclxuICB9XHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTUyMUJcdTVFRkFcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQTJcdTYyMzdcdTdBRUZcdTMwMDJcclxuICogQHBhcmFtIG9wdGlvbnMgXHU4OUMxIFNub3dMdW1hV2ViVWlPcHRpb25zXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NUJBMlx1NjIzN1x1N0FFRlx1NUI5RVx1NEY4Qlx1RkYwOHRva2VuIFx1N0YxM1x1NUI1OFx1NTcyOFx1OTVFRFx1NTMwNVx1OTFDQ1x1RkYwOVx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIGNyZWF0ZVNub3dMdW1hV2ViVWkob3B0aW9uczogU25vd0x1bWFXZWJVaU9wdGlvbnMpOiBTbm93THVtYVdlYlVpIHtcclxuICBjb25zdCB7IHBvcnQsIHBhc3N3b3JkIH0gPSBvcHRpb25zXHJcbiAgbGV0IHRva2VuID0gJydcclxuICBsZXQgdG9rZW5BdCA9IDBcclxuICBsZXQgdG9rZW5QYXNzd29yZCA9ICcnXHJcbiAgLyoqIFx1NkI2M1x1NTcyOFx1OEZEQlx1ODg0Q1x1NzY4NFx1NzY3Qlx1NUY1NVx1RkYwOFx1NUU3Nlx1NTNEMVx1OEMwM1x1NzUyOFx1NTE3MVx1NEVBQlx1NUI4M1x1RkYwQ1x1OTA3Rlx1NTE0RFx1NTQwQ1x1NjVGNlx1NjI1M1x1NTk3RFx1NTFFMFx1NkIyMSAvYXBpL2xvZ2luXHVGRjA5XHUzMDAyICovXHJcbiAgbGV0IGluZmxpZ2h0OiBQcm9taXNlPHN0cmluZz4gfCBudWxsID0gbnVsbFxyXG4gIC8qKiBcdTc2N0JcdTVGNTVcdTU5MzFcdThEMjVcdTU0MEVcdTc2ODRcdTVDMDFcdTk1MDFcdUZGMUJcdTVCQzZcdTc4MDFcdTYzNjJcdTRFODZcdTYyMTYgcmVzZXRUb2tlbiBcdTRFNEJcdTUyNERcdTRFMERcdTUxOERcdTVDMURcdThCRDVcdTMwMDIgKi9cclxuICBsZXQgYmxvY2tlZDogTG9naW5CbG9jayB8IG51bGwgPSBudWxsXHJcbiAgLyoqIFx1NjcwMFx1OEZEMVx1NEUwMFx1NkIyMVx1NURGMlx1NzdFNVx1NzY4NFx1NzY3Qlx1NUY1NVx1N0VEM1x1OEJCQVx1RkYwOFx1OTc2Mlx1Njc3Rlx1NzJCNlx1NjAwMVx1NTNFQVx1OEJGQlx1NUI4M1x1RkYwQ1x1NEUwRFx1NTE4RFx1OEY2RVx1OEJFMlx1ODlFNlx1NTNEMVx1NzY3Qlx1NUY1NVx1RkYwOVx1MzAwMiAqL1xyXG4gIGxldCBsYXN0OiB7IG9rOiBib29sZWFuOyBtZXNzYWdlOiBzdHJpbmc7IGNvZGU6IHN0cmluZyB9ID0ge1xyXG4gICAgb2s6IGZhbHNlLFxyXG4gICAgbWVzc2FnZTogJ1x1OEZEOFx1NkNBMVx1OUE4Q1x1OEJDMVx1NjNBN1x1NTIzNlx1NTNGMFx1NzY3Qlx1NUY1NVx1RkYxQlx1NzBCOVx1MzAwQ1x1NjNBNVx1NTE2NVx1MzAwRFx1NjIxNlx1MzAwQ1x1NzcwQlx1NzcwQlx1NjcwOVx1NTRFQVx1NEU5QiBRUSBcdThGREJcdTdBMEJcdTMwMERcdTY1RjZcdTYyNERcdTRGMUFcdTc2N0JcdTVGNTUnLFxyXG4gICAgY29kZTogJ3Vua25vd24nLFxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU2M0E3XHU1MjM2XHU1M0YwXHU2ODM5XHU1NzMwXHU1NzQwXHUzMDAyXHJcbiAgICogQHJldHVybnMgaHR0cDovLzEyNy4wLjAuMTo8cG9ydD5cdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBiYXNlKCk6IHN0cmluZyB7XHJcbiAgICByZXR1cm4gYGh0dHA6Ly8xMjcuMC4wLjE6JHtwb3J0KCl9YFxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU0RUNFIDQyOSBcdTU0Q0RcdTVFOTRcdTkxQ0NcdTdCOTdcdTUxRkFcdTg5ODFcdTdCNDlcdTU5MUFcdTVDMTFcdTc5RDJcdUZGMUFcdTRGMThcdTUxNDggUmV0cnktQWZ0ZXJcdUZGMENcdTUxNzZcdTZCMjFcdThCRkJcdTYzRDBcdTc5M0FcdTkxQ0NcdTc2ODRcdTMwMENOIFx1NzlEMlx1MzAwRFx1MzAwMlxyXG4gICAqIEBwYXJhbSByZXNwb25zZSBcdTU5MzFcdThEMjVcdTU0Q0RcdTVFOTRcdTMwMDJcclxuICAgKiBAcGFyYW0gbWVzc2FnZSBTbm93THVtYSBcdTdFRDlcdTc2ODRcdTYzRDBcdTc5M0FcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTUxQjdcdTUzNzRcdTc5RDJcdTY1NzBcdUZGMDhcdTgxRjNcdTVDMTEgMVx1RkYwOVx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIGxvY2tTZWNvbmRzKHJlc3BvbnNlOiBSZXNwb25zZSwgbWVzc2FnZTogc3RyaW5nKTogbnVtYmVyIHtcclxuICAgIGNvbnN0IGhlYWRlciA9IHJlc3BvbnNlLmhlYWRlcnMuZ2V0KCdyZXRyeS1hZnRlcicpXHJcbiAgICBpZiAoaGVhZGVyKSB7XHJcbiAgICAgIGNvbnN0IHNlY29uZHMgPSBOdW1iZXIoaGVhZGVyKVxyXG4gICAgICBpZiAoTnVtYmVyLmlzRmluaXRlKHNlY29uZHMpICYmIHNlY29uZHMgPiAwKSByZXR1cm4gc2Vjb25kc1xyXG4gICAgICBjb25zdCBhdCA9IERhdGUucGFyc2UoaGVhZGVyKVxyXG4gICAgICBpZiAoTnVtYmVyLmlzRmluaXRlKGF0KSkgcmV0dXJuIE1hdGgubWF4KDEsIE1hdGguY2VpbCgoYXQgLSBEYXRlLm5vdygpKSAvIDEwMDApKVxyXG4gICAgfVxyXG4gICAgY29uc3QgZm91bmQgPSAvKFxcZCspXFxzKlx1NzlEMi8uZXhlYyhtZXNzYWdlKVxyXG4gICAgcmV0dXJuIGZvdW5kID8gTnVtYmVyKGZvdW5kWzFdKSA6IDYwXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTc3MEJcdTVGNTNcdTUyNERcdTVCQzZcdTc4MDFcdTY3MDlcdTZDQTFcdTY3MDlcdThGRDhcdTU3MjhcdTc1MUZcdTY1NDhcdTc2ODRcdTVDMDFcdTk1MDFcdUZGMDhcdTVCQzZcdTc4MDFcdTYzNjJcdTRFODZcdTVDMzFcdTgxRUFcdTUyQThcdTg5RTNcdTk2NjRcdUZGMDlcdTMwMDJcclxuICAgKiBAcGFyYW0gcHcgXHU1RjUzXHU1MjREXHU1QkM2XHU3ODAxXHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU3NTFGXHU2NTQ4XHU0RTJEXHU3Njg0XHU1QzAxXHU5NTAxXHVGRjFCXHU2Q0ExXHU2NzA5XHU1MjE5IG51bGxcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBhY3RpdmVCbG9jayhwdzogc3RyaW5nKTogTG9naW5CbG9jayB8IG51bGwge1xyXG4gICAgaWYgKCFibG9ja2VkKSByZXR1cm4gbnVsbFxyXG4gICAgaWYgKGJsb2NrZWQucGFzc3dvcmQgIT09IHB3IHx8IERhdGUubm93KCkgPj0gYmxvY2tlZC51bnRpbCkge1xyXG4gICAgICAvLyBcdTUxQjdcdTUzNzRcdTdFRDNcdTY3NUZcdTU0MEVcdTYwNjJcdTU5MERcdTYyMTBcdTMwMENcdTY3MkFcdTc3RTVcdTMwMERcdUZGMUFcdTRFMEJcdTZCMjFcdTY0Q0RcdTRGNUNcdTRGMUFcdTkxQ0RcdTY1QjBcdTc2N0JcdTVGNTVcdUZGMENcdTUyMkJcdThCQTlcdTk3NjJcdTY3N0ZcdTRFMDBcdTc2RjRcdTUwNUNcdTU3MjhcdTkwQTNcdTUzRTVcdTY1RTdcdTYzRDBcdTc5M0FcdTRFMEFcclxuICAgICAgaWYgKGJsb2NrZWQuY29kZSA9PT0gJ2xvY2tlZCcpIHtcclxuICAgICAgICBsYXN0ID0geyBvazogZmFsc2UsIG1lc3NhZ2U6ICdcdTc2N0JcdTVGNTVcdTUxQjdcdTUzNzRcdTVERjJcdTdFRDNcdTY3NUZcdUZGMUJcdTRFMEJcdTZCMjFcdTY0Q0RcdTRGNUNcdTRGMUFcdTkxQ0RcdTY1QjBcdTc2N0JcdTVGNTUnLCBjb2RlOiAndW5rbm93bicgfVxyXG4gICAgICB9XHJcbiAgICAgIGJsb2NrZWQgPSBudWxsXHJcbiAgICAgIHJldHVybiBudWxsXHJcbiAgICB9XHJcbiAgICByZXR1cm4gYmxvY2tlZFxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU3NzFGXHU2QjYzXHU1M0QxXHU0RTAwXHU2QjIxXHU3NjdCXHU1RjU1XHU4QkY3XHU2QzQyXHVGRjA4XHU3NTMxIGxvZ2luIFx1NzY4NCBzaW5nbGUtZmxpZ2h0IFx1NTMwNVx1NEY0Rlx1RkYwOVx1MzAwMlxyXG4gICAqIEBwYXJhbSBwdyBcdTVGNTNcdTUyNERcdTVCQzZcdTc4MDFcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdThCQkZcdTk1RUVcdTRFRTRcdTcyNENcdTMwMDJcclxuICAgKi9cclxuICBhc3luYyBmdW5jdGlvbiBkb0xvZ2luKHB3OiBzdHJpbmcpOiBQcm9taXNlPHN0cmluZz4ge1xyXG4gICAgcmVnaXN0ZXJTZWNyZXQocHcpXHJcbiAgICBsZXQgcmVzcG9uc2U6IFJlc3BvbnNlXHJcbiAgICB0cnkge1xyXG4gICAgICByZXNwb25zZSA9IGF3YWl0IGZldGNoKGAke2Jhc2UoKX0vYXBpL2xvZ2luYCwge1xyXG4gICAgICAgIG1ldGhvZDogJ1BPU1QnLFxyXG4gICAgICAgIGhlYWRlcnM6IHsgJ2NvbnRlbnQtdHlwZSc6ICdhcHBsaWNhdGlvbi9qc29uJyB9LFxyXG4gICAgICAgIGJvZHk6IEpTT04uc3RyaW5naWZ5KHsgcGFzc3dvcmQ6IHB3IH0pLFxyXG4gICAgICAgIHNpZ25hbDogQWJvcnRTaWduYWwudGltZW91dCgxNTAwMCksXHJcbiAgICAgIH0pXHJcbiAgICB9IGNhdGNoIChlcnJvcikge1xyXG4gICAgICBsYXN0ID0geyBvazogZmFsc2UsIG1lc3NhZ2U6IGBcdThGREVcdTRFMERcdTRFMEEgU25vd0x1bWEgXHU2M0E3XHU1MjM2XHU1M0YwXHVGRjA4JHtiYXNlKCl9XHVGRjA5XHVGRjFBJHsoZXJyb3IgYXMgRXJyb3IpLm1lc3NhZ2V9YCwgY29kZTogJ29mZmxpbmUnIH1cclxuICAgICAgdGhyb3cgbmV3IFNub3dMdW1hV2ViVWlFcnJvcihsYXN0Lm1lc3NhZ2UsIHsgY29kZTogJ29mZmxpbmUnIH0pXHJcbiAgICB9XHJcbiAgICBjb25zdCBib2R5ID0gKGF3YWl0IHJlc3BvbnNlLmpzb24oKS5jYXRjaCgoKSA9PiAoe30pKSkgYXMge1xyXG4gICAgICBzdWNjZXNzPzogYm9vbGVhblxyXG4gICAgICB0b2tlbj86IHN0cmluZ1xyXG4gICAgICBtZXNzYWdlPzogc3RyaW5nXHJcbiAgICAgIG11c3RDaGFuZ2VQYXNzd29yZD86IGJvb2xlYW5cclxuICAgIH1cclxuICAgIGlmIChib2R5Lm11c3RDaGFuZ2VQYXNzd29yZCkge1xyXG4gICAgICBsYXN0ID0geyBvazogZmFsc2UsIG1lc3NhZ2U6ICdTbm93THVtYSBcdTg5ODFcdTZDNDJcdTUxNDhcdTU3MjhcdTVCODNcdTgxRUFcdTVERjFcdTc2ODRcdTYzQTdcdTUyMzZcdTUzRjBcdTkxQ0NcdTY1MzlcdTRFMDBcdTZCMjFcdTVCQzZcdTc4MDEnLCBjb2RlOiAnbXVzdC1jaGFuZ2UnIH1cclxuICAgICAgYmxvY2tlZCA9IHsgcGFzc3dvcmQ6IHB3LCBjb2RlOiAnbXVzdC1jaGFuZ2UnLCBtZXNzYWdlOiBsYXN0Lm1lc3NhZ2UsIHVudGlsOiBJbmZpbml0eSB9XHJcbiAgICAgIHRocm93IG5ldyBTbm93THVtYVdlYlVpRXJyb3IobGFzdC5tZXNzYWdlLCB7IHN0YXR1czogNDAzLCBjb2RlOiAnbXVzdC1jaGFuZ2UnIH0pXHJcbiAgICB9XHJcbiAgICBpZiAoIWJvZHkuc3VjY2VzcyB8fCAhYm9keS50b2tlbikge1xyXG4gICAgICBjb25zdCBtZXNzYWdlID0gYm9keS5tZXNzYWdlIHx8ICdcdTc2N0JcdTVGNTUgU25vd0x1bWEgXHU2M0E3XHU1MjM2XHU1M0YwXHU1OTMxXHU4RDI1XHVGRjA4XHU1QkM2XHU3ODAxXHU0RTBEXHU1QkY5XHVGRjFGXHVGRjA5J1xyXG4gICAgICAvLyBTbm93THVtYSBcdTUzRUFcdTVCRjlcdTc2N0JcdTVGNTVcdTVDMURcdThCRDVcdTk2NTBcdTZENDFcdUZGMUFcdTY0OUVcdTRFMEFcdTk2NTBcdTU0MEVcdTVDMzFcdTYzMDlcdTVCODNcdTdFRDlcdTc2ODRcdTc5RDJcdTY1NzBcdTUxQjdcdTUzNzRcdUZGMENcdTY3MUZcdTk1RjRcdTdFRERcdTRFMERcdTUxOERcdTYyNTMgL2FwaS9sb2dpblxyXG4gICAgICBpZiAocmVzcG9uc2Uuc3RhdHVzID09PSA0MjkgfHwgL1x1NUMxRFx1OEJENVx1OEZDN1x1NTkxQXx0b28gbWFueS9pLnRlc3QobWVzc2FnZSkpIHtcclxuICAgICAgICBjb25zdCBzZWNvbmRzID0gbG9ja1NlY29uZHMocmVzcG9uc2UsIG1lc3NhZ2UpXHJcbiAgICAgICAgbGFzdCA9IHsgb2s6IGZhbHNlLCBtZXNzYWdlOiBgXHU3NjdCXHU1RjU1XHU1QzFEXHU4QkQ1XHU4RkM3XHU1OTFBXHVGRjBDXHU4QkY3ICR7c2Vjb25kc30gXHU3OUQyXHU1NDBFXHU5MUNEXHU4QkQ1YCwgY29kZTogJ2xvY2tlZCcgfVxyXG4gICAgICAgIGJsb2NrZWQgPSB7IHBhc3N3b3JkOiBwdywgY29kZTogJ2xvY2tlZCcsIG1lc3NhZ2U6IGxhc3QubWVzc2FnZSwgdW50aWw6IERhdGUubm93KCkgKyBzZWNvbmRzICogMTAwMCB9XHJcbiAgICAgICAgdGhyb3cgbmV3IFNub3dMdW1hV2ViVWlFcnJvcihsYXN0Lm1lc3NhZ2UsIHsgc3RhdHVzOiByZXNwb25zZS5zdGF0dXMsIGNvZGU6ICdsb2NrZWQnIH0pXHJcbiAgICAgIH1cclxuICAgICAgLy8gXHU1QkM2XHU3ODAxXHU0RTBEXHU1QkY5IC8gXHU4OTgxXHU2QzQyXHU1MTQ4XHU2NTM5XHU1QkM2XHU3ODAxXHU4RkQ5XHU3QzdCXHU1OTMxXHU4RDI1XHU5MUNEXHU4QkQ1XHU0RTVGXHU2Q0ExXHU3NTI4XHVGRjFBXHU1MUJCXHU3RUQzXHU1MjMwXHU1QkM2XHU3ODAxXHU1M0Q4XHU2NkY0XHU2MjE2IHJlc2V0VG9rZW5cclxuICAgICAgbGFzdCA9IHsgb2s6IGZhbHNlLCBtZXNzYWdlLCBjb2RlOiAndW5hdXRob3JpemVkJyB9XHJcbiAgICAgIGJsb2NrZWQgPSB7IHBhc3N3b3JkOiBwdywgY29kZTogJ3VuYXV0aG9yaXplZCcsIG1lc3NhZ2UsIHVudGlsOiBJbmZpbml0eSB9XHJcbiAgICAgIHRocm93IG5ldyBTbm93THVtYVdlYlVpRXJyb3IobWVzc2FnZSwgeyBzdGF0dXM6IHJlc3BvbnNlLnN0YXR1cywgY29kZTogJ3VuYXV0aG9yaXplZCcgfSlcclxuICAgIH1cclxuICAgIHJlZ2lzdGVyU2VjcmV0KGJvZHkudG9rZW4pXHJcbiAgICB0b2tlbiA9IGJvZHkudG9rZW5cclxuICAgIHRva2VuQXQgPSBEYXRlLm5vdygpXHJcbiAgICB0b2tlblBhc3N3b3JkID0gcHdcclxuICAgIGJsb2NrZWQgPSBudWxsXHJcbiAgICBsYXN0ID0geyBvazogdHJ1ZSwgbWVzc2FnZTogJycsIGNvZGU6ICcnIH1cclxuICAgIHJldHVybiB0b2tlblxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU3NjdCXHU1RjU1XHU2MzYyIHRva2VuXHVGRjA4MzAgXHU1MjA2XHU5NDlGXHU1MTg1XHU1OTBEXHU3NTI4XHVGRjFCXHU1NDBDXHU0RTAwXHU2NUY2XHU1MjNCXHU1M0VBXHU1M0QxXHU0RTAwXHU2QjIxXHU4QkY3XHU2QzQyXHVGRjA5XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU4QkJGXHU5NUVFXHU0RUU0XHU3MjRDXHUzMDAyXHJcbiAgICovXHJcbiAgYXN5bmMgZnVuY3Rpb24gbG9naW4oKTogUHJvbWlzZTxzdHJpbmc+IHtcclxuICAgIGNvbnN0IHB3ID0gcGFzc3dvcmQoKVxyXG4gICAgaWYgKHRva2VuICYmIHRva2VuUGFzc3dvcmQgPT09IHB3ICYmIERhdGUubm93KCkgLSB0b2tlbkF0IDwgVE9LRU5fVFRMKSByZXR1cm4gdG9rZW5cclxuICAgIGlmICghcHcpIHRocm93IG5ldyBTbm93THVtYVdlYlVpRXJyb3IoJ1x1OEZEOFx1NkNBMVx1NjJGRlx1NTIzMCBTbm93THVtYSBcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQzZcdTc4MDEnLCB7IGNvZGU6ICduby1wYXNzd29yZCcgfSlcclxuICAgIGNvbnN0IGJsb2NrID0gYWN0aXZlQmxvY2socHcpXHJcbiAgICBpZiAoYmxvY2spIHtcclxuICAgICAgY29uc3Qgd2FpdCA9IGJsb2NrLnVudGlsID09PSBJbmZpbml0eSA/IDAgOiBNYXRoLm1heCgxLCBNYXRoLmNlaWwoKGJsb2NrLnVudGlsIC0gRGF0ZS5ub3coKSkgLyAxMDAwKSlcclxuICAgICAgY29uc3QgbWVzc2FnZSA9IGJsb2NrLmNvZGUgPT09ICdsb2NrZWQnICYmIHdhaXQgPyBgXHU3NjdCXHU1RjU1XHU1QzFEXHU4QkQ1XHU4RkM3XHU1OTFBXHVGRjBDXHU4QkY3ICR7d2FpdH0gXHU3OUQyXHU1NDBFXHU5MUNEXHU4QkQ1YCA6IGJsb2NrLm1lc3NhZ2VcclxuICAgICAgdGhyb3cgbmV3IFNub3dMdW1hV2ViVWlFcnJvcihtZXNzYWdlLCB7IGNvZGU6IGJsb2NrLmNvZGUgfSlcclxuICAgIH1cclxuICAgIGlmICghaW5mbGlnaHQpIHtcclxuICAgICAgaW5mbGlnaHQgPSBkb0xvZ2luKHB3KS5maW5hbGx5KCgpID0+IHtcclxuICAgICAgICBpbmZsaWdodCA9IG51bGxcclxuICAgICAgfSlcclxuICAgIH1cclxuICAgIHJldHVybiBpbmZsaWdodFxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU4QzAzXHU0RTAwXHU0RTJBXHU2M0E3XHU1MjM2XHU1M0YwXHU2M0E1XHU1M0UzXHUzMDAyXHJcbiAgICogQHBhcmFtIHBhdGggXHU3NkY4XHU1QkY5XHU4REVGXHU1Rjg0XHVGRjBDXHU0RjhCXHU1OTgyIC9hcGkvcHJvY2Vzc2VzXHUzMDAyXHJcbiAgICogQHBhcmFtIGluaXQgXHU4QkY3XHU2QzQyXHU1M0MyXHU2NTcwXHUzMDAyXHJcbiAgICogQHBhcmFtIGF1dGggXHU2NjJGXHU1NDI2XHU1RTI2IHRva2VuXHVGRjA4XHU3NjdCXHU1RjU1XHUzMDAxXHU3MkI2XHU2MDAxXHU2M0E1XHU1M0UzXHU0RTBEXHU5NzAwXHU4OTgxXHVGRjA5XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU4OUUzXHU2NzkwXHU1NDBFXHU3Njg0XHU1NENEXHU1RTk0XHU0RjUzXHUzMDAyXHJcbiAgICovXHJcbiAgYXN5bmMgZnVuY3Rpb24gYXBpPFQ+KHBhdGg6IHN0cmluZywgaW5pdDogeyBtZXRob2Q/OiBzdHJpbmc7IGJvZHk/OiB1bmtub3duIH0gPSB7fSwgYXV0aCA9IHRydWUpOiBQcm9taXNlPFQ+IHtcclxuICAgIGNvbnN0IGhlYWRlcnM6IFJlY29yZDxzdHJpbmcsIHN0cmluZz4gPSB7ICdjb250ZW50LXR5cGUnOiAnYXBwbGljYXRpb24vanNvbicgfVxyXG4gICAgaWYgKGF1dGgpIGhlYWRlcnNbJ3gtc25vd2x1bWEtdG9rZW4nXSA9IGF3YWl0IGxvZ2luKClcclxuICAgIGxldCByZXNwb25zZTogUmVzcG9uc2VcclxuICAgIHRyeSB7XHJcbiAgICAgIHJlc3BvbnNlID0gYXdhaXQgZmV0Y2goYmFzZSgpICsgcGF0aCwge1xyXG4gICAgICAgIG1ldGhvZDogaW5pdC5tZXRob2QgPz8gJ0dFVCcsXHJcbiAgICAgICAgaGVhZGVycyxcclxuICAgICAgICBib2R5OiBpbml0LmJvZHkgPT09IHVuZGVmaW5lZCA/IHVuZGVmaW5lZCA6IEpTT04uc3RyaW5naWZ5KGluaXQuYm9keSksXHJcbiAgICAgICAgc2lnbmFsOiBBYm9ydFNpZ25hbC50aW1lb3V0KDIwMDAwKSxcclxuICAgICAgfSlcclxuICAgIH0gY2F0Y2ggKGVycm9yKSB7XHJcbiAgICAgIHRocm93IG5ldyBTbm93THVtYVdlYlVpRXJyb3IoYFx1OEZERVx1NEUwRFx1NEUwQSBTbm93THVtYSBcdTYzQTdcdTUyMzZcdTUzRjBcdUZGMDgke2Jhc2UoKX1cdUZGMDlcdUZGMUEkeyhlcnJvciBhcyBFcnJvcikubWVzc2FnZX1gLCB7XHJcbiAgICAgICAgY29kZTogJ29mZmxpbmUnLFxyXG4gICAgICB9KVxyXG4gICAgfVxyXG4gICAgY29uc3QgYm9keSA9IChhd2FpdCByZXNwb25zZS5qc29uKCkuY2F0Y2goKCkgPT4gKHt9KSkpIGFzIFQgJiB7IG1lc3NhZ2U/OiBzdHJpbmcgfVxyXG4gICAgaWYgKHJlc3BvbnNlLnN0YXR1cyA9PT0gNDAxICYmIGF1dGgpIHtcclxuICAgICAgLy8gdG9rZW4gXHU4RkM3XHU2NzFGIC8gU25vd0x1bWEgXHU5MUNEXHU1NDJGXHVGRjFBXHU1M0VBXHU2RTA1IHRva2VuXHVGRjBDXHU0RTBCXHU2QjIxXHU2NENEXHU0RjVDXHU0RjFBXHU5MUNEXHU2NUIwXHU3NjdCXHU1RjU1XHU0RTAwXHU2QjIxXHJcbiAgICAgIHRva2VuID0gJydcclxuICAgICAgbGFzdCA9IHsgb2s6IGZhbHNlLCBtZXNzYWdlOiAnXHU2M0E3XHU1MjM2XHU1M0YwXHU3NjdCXHU1RjU1XHU1REYyXHU1OTMxXHU2NTQ4XHVGRjBDXHU0RTBCXHU2QjIxXHU2NENEXHU0RjVDXHU0RjFBXHU4MUVBXHU1MkE4XHU5MUNEXHU2NUIwXHU3NjdCXHU1RjU1JywgY29kZTogJ3N0YWxlJyB9XHJcbiAgICB9XHJcbiAgICBpZiAoIXJlc3BvbnNlLm9rKSB7XHJcbiAgICAgIHRocm93IG5ldyBTbm93THVtYVdlYlVpRXJyb3IoYm9keT8ubWVzc2FnZSB8fCBgU25vd0x1bWEgXHU2M0E3XHU1MjM2XHU1M0YwXHU4RkQ0XHU1NkRFIEhUVFAgJHtyZXNwb25zZS5zdGF0dXN9YCwge1xyXG4gICAgICAgIHN0YXR1czogcmVzcG9uc2Uuc3RhdHVzLFxyXG4gICAgICAgIGNvZGU6IHJlc3BvbnNlLnN0YXR1cyA9PT0gNDAxID8gJ3VuYXV0aG9yaXplZCcgOiAnJyxcclxuICAgICAgfSlcclxuICAgIH1cclxuICAgIHJldHVybiBib2R5XHJcbiAgfVxyXG5cclxuICByZXR1cm4ge1xyXG4gICAgYmFzZSxcclxuICAgIGxvZ2luLFxyXG4gICAgbG9naW5TdGF0ZSgpOiB7IG9rOiBib29sZWFuOyBtZXNzYWdlOiBzdHJpbmc7IGNvZGU6IHN0cmluZyB9IHtcclxuICAgICAgLy8gXHU1MUI3XHU1Mzc0XHU0RTJEXHU3Njg0XHU3OUQyXHU2NTcwXHU4OTgxXHU3M0IwXHU3Qjk3XHVGRjBDXHU5NzYyXHU2NzdGXHU2QkNGIDIgXHU3OUQyXHU4RjZFXHU4QkUyXHU2MjREXHU4MEZEXHU3NzBCXHU1MjMwXHU1MDEyXHU4QkExXHU2NUY2XHU1NzI4XHU4RDcwXHJcbiAgICAgIGNvbnN0IGJsb2NrID0gYWN0aXZlQmxvY2socGFzc3dvcmQoKSlcclxuICAgICAgaWYgKGJsb2NrICYmIGJsb2NrLmNvZGUgPT09ICdsb2NrZWQnKSB7XHJcbiAgICAgICAgY29uc3Qgd2FpdCA9IE1hdGgubWF4KDEsIE1hdGguY2VpbCgoYmxvY2sudW50aWwgLSBEYXRlLm5vdygpKSAvIDEwMDApKVxyXG4gICAgICAgIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogYFx1NzY3Qlx1NUY1NVx1NUMxRFx1OEJENVx1OEZDN1x1NTkxQVx1RkYwQ1x1OEJGNyAke3dhaXR9IFx1NzlEMlx1NTQwRVx1OTFDRFx1OEJENWAsIGNvZGU6ICdsb2NrZWQnIH1cclxuICAgICAgfVxyXG4gICAgICByZXR1cm4geyAuLi5sYXN0IH1cclxuICAgIH0sXHJcbiAgICBhc3luYyBydW5uaW5nKCk6IFByb21pc2U8Ym9vbGVhbj4ge1xyXG4gICAgICB0cnkge1xyXG4gICAgICAgIGNvbnN0IHJlc3BvbnNlID0gYXdhaXQgZmV0Y2goYCR7YmFzZSgpfS9hcGkvc3RhdHVzYCwgeyBzaWduYWw6IEFib3J0U2lnbmFsLnRpbWVvdXQoMzAwMCkgfSlcclxuICAgICAgICByZXR1cm4gcmVzcG9uc2Uuc3RhdHVzID4gMFxyXG4gICAgICB9IGNhdGNoIHtcclxuICAgICAgICByZXR1cm4gZmFsc2VcclxuICAgICAgfVxyXG4gICAgfSxcclxuICAgIGhhc1Rva2VuKCk6IGJvb2xlYW4ge1xyXG4gICAgICByZXR1cm4gQm9vbGVhbih0b2tlbiAmJiB0b2tlblBhc3N3b3JkID09PSBwYXNzd29yZCgpICYmIERhdGUubm93KCkgLSB0b2tlbkF0IDwgVE9LRU5fVFRMKVxyXG4gICAgfSxcclxuICAgIGFzeW5jIHByb2Nlc3NlcygpOiBQcm9taXNlPFNub3dMdW1hUHJvY2Vzc1tdPiB7XHJcbiAgICAgIGNvbnN0IGJvZHkgPSBhd2FpdCBhcGk8eyBsaXN0PzogdW5rbm93bltdIH0+KCcvYXBpL3Byb2Nlc3NlcycpXHJcbiAgICAgIGNvbnN0IGxpc3QgPSBBcnJheS5pc0FycmF5KGJvZHkubGlzdCkgPyBib2R5Lmxpc3QgOiBbXVxyXG4gICAgICByZXR1cm4gbGlzdC5tYXAodG9Qcm9jZXNzKS5maWx0ZXIoKGl0ZW0pOiBpdGVtIGlzIFNub3dMdW1hUHJvY2VzcyA9PiBpdGVtICE9PSBudWxsKVxyXG4gICAgfSxcclxuICAgIC8qKlxyXG4gICAgICogXHU4QkE5IFNub3dMdW1hIFx1OTFDRFx1NjVCMFx1NjNBMlx1NkQ0Qlx1NjdEMFx1NEUyQVx1OEZEQlx1N0EwQlx1NzY3Qlx1NUY1NVx1NzY4NFx1OEQyNlx1NTNGN1x1RkYwOFx1NEYxQVx1NUYzQVx1NTIzNlx1NEY1Q1x1NUU5Rlx1NUI4M1x1NzY4NFx1OEQyNlx1NTNGN1x1N0YxM1x1NUI1OFx1RkYwOVx1MzAwMlxyXG4gICAgICogQHBhcmFtIHBpZCBcdThGREJcdTdBMEJcdTUzRjdcdTMwMDJcclxuICAgICAqIEByZXR1cm5zIFx1NjcwMFx1NjVCMFx1OEZEQlx1N0EwQlx1NEZFMVx1NjA2Rlx1RkYxQlx1NjNBN1x1NTIzNlx1NTNGMFx1NkNBMVx1N0VEOVx1NTZERVx1Njc2NVx1NjVGNlx1NjYyRiBudWxsXHUzMDAyXHJcbiAgICAgKi9cclxuICAgIGFzeW5jIHJlZnJlc2hQcm9jZXNzKHBpZDogbnVtYmVyKTogUHJvbWlzZTxTbm93THVtYVByb2Nlc3MgfCBudWxsPiB7XHJcbiAgICAgIGNvbnN0IGJvZHkgPSBhd2FpdCBhcGk8eyBzdWNjZXNzPzogYm9vbGVhbjsgcHJvY2Vzcz86IHVua25vd24gfT4oJy9hcGkvcHJvY2Vzc2VzLycgKyBwaWQgKyAnL3JlZnJlc2gnLCB7XHJcbiAgICAgICAgbWV0aG9kOiAnUE9TVCcsXHJcbiAgICAgIH0pXHJcbiAgICAgIHJldHVybiBib2R5LnN1Y2Nlc3MgPT09IHRydWUgPyB0b1Byb2Nlc3MoYm9keS5wcm9jZXNzKSA6IG51bGxcclxuICAgIH0sXHJcbiAgICBhc3luYyBsb2FkKHBpZDogbnVtYmVyKTogUHJvbWlzZTx7IG9rOiBib29sZWFuOyBtZXNzYWdlOiBzdHJpbmcgfT4ge1xyXG4gICAgICBjb25zdCBib2R5ID0gYXdhaXQgYXBpPHsgc3VjY2Vzcz86IGJvb2xlYW47IG1lc3NhZ2U/OiBzdHJpbmcgfT4oYC9hcGkvcHJvY2Vzc2VzLyR7cGlkfS9sb2FkYCwgeyBtZXRob2Q6ICdQT1NUJyB9KVxyXG4gICAgICByZXR1cm4geyBvazogYm9keS5zdWNjZXNzID09PSB0cnVlLCBtZXNzYWdlOiBib2R5Lm1lc3NhZ2UgfHwgKGJvZHkuc3VjY2VzcyA/ICcnIDogJ1x1NkNFOFx1NTE2NVx1NTkzMVx1OEQyNScpIH1cclxuICAgIH0sXHJcbiAgICBhc3luYyB1bmxvYWQocGlkOiBudW1iZXIpOiBQcm9taXNlPHsgb2s6IGJvb2xlYW47IG1lc3NhZ2U6IHN0cmluZyB9PiB7XHJcbiAgICAgIGNvbnN0IGJvZHkgPSBhd2FpdCBhcGk8eyBzdWNjZXNzPzogYm9vbGVhbjsgbWVzc2FnZT86IHN0cmluZyB9PihgL2FwaS9wcm9jZXNzZXMvJHtwaWR9L3VubG9hZGAsIHtcclxuICAgICAgICBtZXRob2Q6ICdQT1NUJyxcclxuICAgICAgfSlcclxuICAgICAgcmV0dXJuIHsgb2s6IGJvZHkuc3VjY2VzcyA9PT0gdHJ1ZSwgbWVzc2FnZTogYm9keS5tZXNzYWdlIHx8IChib2R5LnN1Y2Nlc3MgPyAnJyA6ICdcdTY0QTRcdTk1MDBcdTU5MzFcdThEMjUnKSB9XHJcbiAgICB9LFxyXG4gICAgcmVzZXRUb2tlbigpOiB2b2lkIHtcclxuICAgICAgdG9rZW4gPSAnJ1xyXG4gICAgICB0b2tlbkF0ID0gMFxyXG4gICAgICB0b2tlblBhc3N3b3JkID0gJydcclxuICAgICAgYmxvY2tlZCA9IG51bGxcclxuICAgICAgbGFzdCA9IHtcclxuICAgICAgICBvazogZmFsc2UsXHJcbiAgICAgICAgbWVzc2FnZTogJ1x1OEZEOFx1NkNBMVx1OUE4Q1x1OEJDMVx1NjNBN1x1NTIzNlx1NTNGMFx1NzY3Qlx1NUY1NVx1RkYxQlx1NzBCOVx1MzAwQ1x1NjNBNVx1NTE2NVx1MzAwRFx1NjIxNlx1MzAwQ1x1NzcwQlx1NzcwQlx1NjcwOVx1NTRFQVx1NEU5QiBRUSBcdThGREJcdTdBMEJcdTMwMERcdTY1RjZcdTYyNERcdTRGMUFcdTc2N0JcdTVGNTUnLFxyXG4gICAgICAgIGNvZGU6ICd1bmtub3duJyxcclxuICAgICAgfVxyXG4gICAgfSxcclxuICB9XHJcbn1cclxuIiwgIi8vIEx1bWEgXHUwMEI3IFx1OTc2Mlx1Njc3RiBIVFRQIFx1NUM0Mlx1RkYxQVx1NjI4QSAvbHVtYS9hcGkvKiBcdTc2ODRcdThERUZcdTc1MzFcdTYzMDJcdTUyMzBcdTVCQkZcdTRFM0Igd2ViU2VydmVyIFx1NEUwQVx1MzAwMlxyXG4vL1xyXG4vLyBcdTUyMDZcdTVDNDJcdUZGMUFcdThGRDlcdTkxQ0NcdTUzRUFcdTUwNUFcdTMwMENIVFRQIFx1OEJFRFx1NEU0OVx1MzAwRFx1MjAxNFx1MjAxNFx1OEJGQlx1OEJGN1x1NkM0Mlx1NEY1M1x1MzAwMVx1NjJGQyBKU09OIFx1NTRDRFx1NUU5NFx1MzAwMVx1NTMwNVx1NUYwMlx1NUUzOFx1MzAwMVx1ODlFM1x1Njc5MFx1NjdFNVx1OEJFMlx1NTNDMlx1NjU3MFx1RkYxQlxyXG4vLyBcdTRFMUFcdTUyQTFcdTUyMjRcdTY1QURcdThGNkNcdTUzRDFcdTdFRDkgaG9zdC9jb250cm9sLnRzXHVGRjA4U25vd0x1bWEgXHU2M0E3XHU1MjM2XHU5NzYyXHVGRjA5XHU0RTBFIHFxLW1zZy1zdG9yZVx1RkYwOFx1NjExRlx1NzdFNVx1NUM0Mlx1RkYwOVx1MzAwMlxyXG4vLyBcdTYyNDBcdTRFRTVcdTUyQTBcdTRFMDBcdTY3NjFcdTY1QjBcdTYzQTVcdTUzRTNcdTY1RjZcdUZGMENcdTUzRUFcdTk3MDBcdTg5ODFcdTU3MjggY29udHJvbCAvIHJ1bnRpbWUgXHU1MkEwXHU0RTAwXHU0RTJBXHU2NUI5XHU2Q0Q1XHUzMDAyXHJcblxyXG5pbXBvcnQgdHlwZSB7IERpc3Bvc2FibGUsIEh0dHBSZXF1ZXN0LCBIdHRwUmVzcG9uc2UsIFdlYlNlcnZlclNlcnZpY2UgfSBmcm9tICcuLi90eXBlcy9ob3N0LWNvbnRleHQuanMnXHJcbmltcG9ydCB7IHJlZGFjdCB9IGZyb20gJy4uL2NvcmUvcmVkYWN0LmpzJ1xyXG5pbXBvcnQgdHlwZSB7IEZlZWRSdW50aW1lIH0gZnJvbSAnLi4vcXEtbXNnLXN0b3JlL2luZGV4LmpzJ1xyXG5pbXBvcnQgdHlwZSB7IEx1bWFDb250cm9sIH0gZnJvbSAnLi9jb250cm9sLmpzJ1xyXG5cclxuLyoqIFx1NEUwMFx1Njc2MVx1OERFRlx1NzUzMVx1NzY4NFx1NTkwNFx1NzQwNlx1NTFGRFx1NjU3MFx1RkYxQVx1OEZENFx1NTZERVx1NzY4NFx1NUJGOVx1OEM2MVx1NEYxQVx1ODhBQlx1NUU4Rlx1NTIxN1x1NTMxNlx1NjIxMCBKU09OXHUzMDAyICovXHJcbnR5cGUgSGFuZGxlciA9IChyZXE6IEh0dHBSZXF1ZXN0LCByZXM6IEh0dHBSZXNwb25zZSkgPT4gdW5rbm93biB8IFByb21pc2U8dW5rbm93bj5cclxuXHJcbi8qKiBcdTZDRThcdTUxOENcdThERUZcdTc1MzFcdTk3MDBcdTg5ODFcdTc2ODRcdTRGOURcdThENTZcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBSZWdpc3RlclJvdXRlc09wdGlvbnMge1xyXG4gIC8qKiBcdTVCQkZcdTRFM0JcdTYzRDBcdTRGOUJcdTc2ODRcdTk3NjJcdTY3N0YgSFRUUCBcdTY3MERcdTUyQTFcdTMwMDIgKi9cclxuICB3ZWJTZXJ2ZXI6IFdlYlNlcnZlclNlcnZpY2VcclxuICAvKiogXHU1QkJGXHU0RTNCXHU3NTFGXHU1NDdEXHU1NDY4XHU2NzFGXHU2Q0U4XHU1MThDXHU1NjY4XHVGRjA4Y3R4LmVmZmVjdFx1RkYwOVx1RkYwQ1x1NzUyOFx1Njc2NVx1NTcyOFx1NjNEMlx1NEVGNlx1NTM3OFx1OEY3RFx1NjVGNlx1NjQ1OFx1NjM4OVx1OERFRlx1NzUzMVx1MzAwMiAqL1xyXG4gIGVmZmVjdChpbnN0YWxsOiAoKSA9PiBEaXNwb3NhYmxlIHwgdm9pZCwgbGFiZWw/OiBzdHJpbmcpOiB2b2lkXHJcbiAgLyoqIFx1NjNBNVx1NTNFM1x1NTI0RFx1N0YwMFx1RkYwQ1x1NEY4Qlx1NTk4MiAvbHVtYS9hcGlcdTMwMDIgKi9cclxuICBwcmVmaXg6IHN0cmluZ1xyXG4gIC8qKiBcdThGREVcdTYzQTVcdTYzQTdcdTUyMzZcdTk3NjJcdTMwMDIgKi9cclxuICBjb250cm9sOiBMdW1hQ29udHJvbFxyXG4gIC8qKiBcdTYxMUZcdTc3RTVcdTVDNDJcdThGRDBcdTg4NENcdTY1RjZcdUZGMDhcdTY3NDNcdTk2NTAgLyBcdTVCNThcdTUwQTggLyBcdTU2REVcdTg4NjUgLyBcdTZFMDVcdTk2NjRcdUZGMDlcdTMwMDIgKi9cclxuICBydW50aW1lOiBGZWVkUnVudGltZVxyXG59XHJcblxyXG4vKipcclxuICogXHU2Q0U4XHU1MThDXHU1MTY4XHU5MEU4XHU5NzYyXHU2NzdGXHU2M0E1XHU1M0UzXHUzMDAyXHJcbiAqIEBwYXJhbSBvcHRpb25zIFx1ODlDMSBSZWdpc3RlclJvdXRlc09wdGlvbnNcdTMwMDJcclxuICogQHJldHVybnMgXHU2NUUwXHVGRjA4XHU4REVGXHU3NTMxXHU5NjhGXHU2M0QyXHU0RUY2XHU3NTFGXHU1NDdEXHU1NDY4XHU2NzFGXHU4MUVBXHU1MkE4XHU2Q0U4XHU5NTAwXHVGRjA5XHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gcmVnaXN0ZXJSb3V0ZXMob3B0aW9uczogUmVnaXN0ZXJSb3V0ZXNPcHRpb25zKTogdm9pZCB7XHJcbiAgY29uc3QgeyB3ZWJTZXJ2ZXIsIGVmZmVjdCwgcHJlZml4LCBjb250cm9sLCBydW50aW1lIH0gPSBvcHRpb25zXHJcblxyXG4gIC8qKlxyXG4gICAqIFx1OEZENFx1NTZERSBKU09OIFx1NTRDRFx1NUU5NFx1MzAwMlxyXG4gICAqIEBwYXJhbSByZXMgXHU1NENEXHU1RTk0XHU1QkY5XHU4QzYxXHUzMDAyXHJcbiAgICogQHBhcmFtIGNvZGUgSFRUUCBcdTcyQjZcdTYwMDFcdTc4MDFcdTMwMDJcclxuICAgKiBAcGFyYW0gYm9keSBcdTU0Q0RcdTVFOTRcdTRGNTNcdUZGMDhcdTgxRUFcdTUyQTggSlNPTiBcdTVFOEZcdTUyMTdcdTUzMTZcdUZGMDlcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBzZW5kKHJlczogSHR0cFJlc3BvbnNlLCBjb2RlOiBudW1iZXIsIGJvZHk6IHVua25vd24pOiB2b2lkIHtcclxuICAgIHRyeSB7XHJcbiAgICAgIHJlcy5zdGF0dXNDb2RlID0gY29kZVxyXG4gICAgICByZXMuc2V0SGVhZGVyPy4oJ2NvbnRlbnQtdHlwZScsICdhcHBsaWNhdGlvbi9qc29uOyBjaGFyc2V0PXV0Zi04JylcclxuICAgICAgcmVzLnNldEhlYWRlcj8uKCdjYWNoZS1jb250cm9sJywgJ25vLXN0b3JlJylcclxuICAgICAgcmVzLmVuZD8uKEpTT04uc3RyaW5naWZ5KGJvZHkpKVxyXG4gICAgfSBjYXRjaCB7XHJcbiAgICAgIC8vIFx1OEZERVx1NjNBNVx1NURGMlx1N0VDRlx1NjVBRFx1NEU4Nlx1RkYwQ1x1NTE5OVx1NEUwRFx1OEZEQlx1NTNCQlx1NUMzMVx1N0I5N1x1NEU4NlxyXG4gICAgfVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU4QkZCXHU1QjhDXHU2NTc0XHU0RTJBXHU4QkY3XHU2QzQyXHU0RjUzXHU1RTc2XHU4OUUzXHU2NzkwXHU2MjEwIEpTT05cdUZGMUJcdTg5RTNcdTY3OTBcdTU5MzFcdThEMjVcdTdFRDlcdTdBN0FcdTVCRjlcdThDNjFcdTMwMDJcclxuICAgKiBAcGFyYW0gcmVxIFx1OEJGN1x1NkM0Mlx1NUJGOVx1OEM2MVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1ODlFM1x1Njc5MFx1N0VEM1x1Njc5Q1x1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIHJlYWRCb2R5KHJlcTogSHR0cFJlcXVlc3QpOiBQcm9taXNlPHVua25vd24+IHtcclxuICAgIGxldCB0ZXh0ID0gJydcclxuICAgIHRyeSB7XHJcbiAgICAgIGZvciBhd2FpdCAoY29uc3QgY2h1bmsgb2YgcmVxKSB0ZXh0ICs9IHR5cGVvZiBjaHVuayA9PT0gJ3N0cmluZycgPyBjaHVuayA6IEJ1ZmZlci5mcm9tKGNodW5rKS50b1N0cmluZygndXRmOCcpXHJcbiAgICB9IGNhdGNoIHtcclxuICAgICAgcmV0dXJuIHt9XHJcbiAgICB9XHJcbiAgICB0cnkge1xyXG4gICAgICByZXR1cm4gSlNPTi5wYXJzZSh0ZXh0IHx8ICd7fScpIGFzIHVua25vd25cclxuICAgIH0gY2F0Y2gge1xyXG4gICAgICByZXR1cm4ge31cclxuICAgIH1cclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NEVDRVx1OEJGN1x1NkM0Mlx1NEY1M1x1OTFDQ1x1NTNENlx1OEZEQlx1N0EwQlx1NTNGN1x1RkYxQlx1NkNBMVx1N0VEOVx1NjIxNlx1NEUwRFx1NjYyRlx1NkI2M1x1NjU3NFx1NjU3MFx1NUMzMVx1OEZENFx1NTZERSB1bmRlZmluZWRcdTMwMDJcclxuICAgKiBAcGFyYW0gYm9keSBcdTg5RTNcdTY3OTBcdTU0MEVcdTc2ODRcdThCRjdcdTZDNDJcdTRGNTNcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTU0MDhcdTZDRDVcdTc2ODQgcGlkIFx1NjIxNiB1bmRlZmluZWRcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBwaWRPZihib2R5OiB1bmtub3duKTogbnVtYmVyIHwgdW5kZWZpbmVkIHtcclxuICAgIGNvbnN0IHNyYyA9IGJvZHkgJiYgdHlwZW9mIGJvZHkgPT09ICdvYmplY3QnID8gKGJvZHkgYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj4pIDoge31cclxuICAgIGNvbnN0IHZhbHVlID0gdHlwZW9mIHNyYy5waWQgPT09ICdudW1iZXInID8gc3JjLnBpZCA6IE51bWJlcihzcmMucGlkKVxyXG4gICAgcmV0dXJuIE51bWJlci5pc0ludGVnZXIodmFsdWUpICYmIHZhbHVlID4gMCA/IHZhbHVlIDogdW5kZWZpbmVkXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTYyNjdcdTg4NENcdTU5MDRcdTc0MDZcdTUxRkRcdTY1NzBcdTVFNzZcdTYyOEFcdTdFRDNcdTY3OUNcdTUxOTlcdTYyMTAgSlNPTlx1RkYxQlx1NUYwMlx1NUUzOFx1NEU1Rlx1NTMwNVx1NjIxMCAyMDAgKyBvazpmYWxzZVx1RkYwOFx1OTc2Mlx1Njc3Rlx1N0VERlx1NEUwMFx1NTkwNFx1NzQwNlx1RkYwOVx1MzAwMlxyXG4gICAqIEBwYXJhbSByZXMgXHU1NENEXHU1RTk0XHU1QkY5XHU4QzYxXHUzMDAyXHJcbiAgICogQHBhcmFtIGhhbmRsZXIgXHU1OTA0XHU3NDA2XHU1MUZEXHU2NTcwXHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICovXHJcbiAgYXN5bmMgZnVuY3Rpb24gYW5zd2VyKHJlczogSHR0cFJlc3BvbnNlLCBoYW5kbGVyOiAoKSA9PiB1bmtub3duIHwgUHJvbWlzZTx1bmtub3duPik6IFByb21pc2U8dm9pZD4ge1xyXG4gICAgdHJ5IHtcclxuICAgICAgY29uc3QgcmVzdWx0ID0gYXdhaXQgaGFuZGxlcigpXHJcbiAgICAgIGlmIChyZXN1bHQgIT09IHVuZGVmaW5lZCkgc2VuZChyZXMsIDIwMCwgcmVzdWx0KVxyXG4gICAgfSBjYXRjaCAoZXJyb3IpIHtcclxuICAgICAgc2VuZChyZXMsIDIwMCwgeyBvazogZmFsc2UsIG1lc3NhZ2U6IHJlZGFjdCgoZXJyb3IgYXMgRXJyb3IpPy5tZXNzYWdlID8/IFN0cmluZyhlcnJvcikpIH0pXHJcbiAgICB9XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTZDRThcdTUxOENcdTRFMDBcdTY3NjFcdTdDQkVcdTc4NkVcdThERUZcdTVGODRcdTc2ODRcdTk3NjJcdTY3N0ZcdTYzQTVcdTUzRTNcdUZGMENcdTYzRDJcdTRFRjZcdTUzNzhcdThGN0RcdTY1RjZcdTgxRUFcdTUyQThcdTY0NThcdTYzODlcdTMwMDJcclxuICAgKiBAcGFyYW0gcGF0aCBcdTc2RjhcdTVCRjkgcHJlZml4IFx1NzY4NFx1OERFRlx1NUY4NFx1MzAwMlxyXG4gICAqIEBwYXJhbSBoYW5kbGVyIFx1NTkwNFx1NzQwNlx1NTFGRFx1NjU3MFx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIHJvdXRlKHBhdGg6IHN0cmluZywgaGFuZGxlcjogSGFuZGxlcik6IHZvaWQge1xyXG4gICAgZWZmZWN0KFxyXG4gICAgICAoKSA9PlxyXG4gICAgICAgIHdlYlNlcnZlci5yZWdpc3Rlcih7XHJcbiAgICAgICAgICBraW5kOiAnZXhhY3QnLFxyXG4gICAgICAgICAgcGF0aDogcHJlZml4ICsgcGF0aCxcclxuICAgICAgICAgIGhhbmRsZXI6IChyZXEsIHJlcykgPT4ge1xyXG4gICAgICAgICAgICB2b2lkIGFuc3dlcihyZXMsICgpID0+IGhhbmRsZXIocmVxLCByZXMpKVxyXG4gICAgICAgICAgfSxcclxuICAgICAgICB9KSxcclxuICAgICAgYGx1bWE6IFx1OERFRlx1NzUzMSAke3BhdGh9YCxcclxuICAgIClcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NEVDRVx1NjdFNVx1OEJFMlx1NEUzMlx1OTFDQ1x1NTNENlx1NjVFNVx1NUZEN1x1Njc2MVx1NjU3MFx1RkYwODFcdTIwMTM1MDBcdUZGMENcdTlFRDhcdThCQTQgMjAwXHVGRjA5XHUzMDAyXHJcbiAgICogQHBhcmFtIHJlcSBcdThCRjdcdTZDNDJcdTVCRjlcdThDNjFcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTU0MDhcdTZDRDVcdTY3NjFcdTY1NzBcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBsb2dMaW1pdChyZXE6IEh0dHBSZXF1ZXN0KTogbnVtYmVyIHtcclxuICAgIHRyeSB7XHJcbiAgICAgIGNvbnN0IHF1ZXJ5ID0gbmV3IFVSTChyZXEudXJsID8/ICcvJywgJ2h0dHA6Ly94Jykuc2VhcmNoUGFyYW1zLmdldCgnbGltaXQnKVxyXG4gICAgICBpZiAocXVlcnkpIHJldHVybiBNYXRoLm1heCgxLCBNYXRoLm1pbig1MDAsIE51bWJlcihxdWVyeSkgfHwgMjAwKSlcclxuICAgIH0gY2F0Y2gge1xyXG4gICAgICAvLyBVUkwgXHU0RTBEXHU1NDA4XHU2Q0Q1XHU1QzMxXHU3NTI4XHU5RUQ4XHU4QkE0XHU2NzYxXHU2NTcwXHJcbiAgICB9XHJcbiAgICByZXR1cm4gMjAwXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTRFQ0VcdTY3RTVcdThCRTJcdTRFMzJcdTkxQ0NcdTUzRDZcdTZEODhcdTYwNkZcdTY3NjFcdTY1NzBcdUZGMDgxXHUyMDEzMTAwMFx1RkYwQ1x1OUVEOFx1OEJBNCAyMDBcdUZGMDlcdTMwMDJcclxuICAgKiBAcGFyYW0gcmVxIFx1OEJGN1x1NkM0Mlx1NUJGOVx1OEM2MVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NTQwOFx1NkNENVx1Njc2MVx1NjU3MFx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIG1lc3NhZ2VMaW1pdChyZXE6IEh0dHBSZXF1ZXN0KTogbnVtYmVyIHtcclxuICAgIGNvbnN0IHF1ZXJ5ID0gcXVlcnlWYWx1ZShyZXEsICdsaW1pdCcpXHJcbiAgICBpZiAocXVlcnkpIHJldHVybiBNYXRoLm1heCgxLCBNYXRoLm1pbigxMDAwLCBOdW1iZXIocXVlcnkpIHx8IDIwMCkpXHJcbiAgICByZXR1cm4gMjAwXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTZDRThcdTUxOENcdTRFMDBcdTY3NjFcdTVFMjZcdTRGMUFcdThCREQgaWQgXHU3Njg0XHU5NzYyXHU2NzdGXHU2M0E1XHU1M0UzXHVGRjA4XHU4REVGXHU1Rjg0XHU1RjYyXHU1OTgyIC9hY2Nlc3MvOmNoYXRJZFx1RkYwOVx1RkYwQ1x1NjNEMlx1NEVGNlx1NTM3OFx1OEY3RFx1NjVGNlx1ODFFQVx1NTJBOFx1NjQ1OFx1NjM4OVx1MzAwMlxyXG4gICAqIHdlYlNlcnZlciBcdTUzRUFcdThCQTQgZXhhY3QgLyBwcmVmaXggXHU0RTI0XHU3OUNEXHU1MzM5XHU5MTREXHVGRjBDXHU0RTE0XHU1MjREXHU3RjAwXHU4REVGXHU1Rjg0XHU0RTBEXHU4MEZEXHU1RTI2XHU3RUQzXHU1QzNFXHU2NTlDXHU2NzYwXHVGRjBDXHJcbiAgICogXHU2MjQwXHU0RUU1XHU4RkQ5XHU5MUNDXHU2MzA5XHU2NUUwXHU2NTlDXHU2NzYwXHU1MjREXHU3RjAwXHU2Q0U4XHU1MThDXHVGRjBDXHU1MThEXHU4MUVBXHU1REYxXHU0RUNFIFVSTCBcdTVDM0VcdTZCQjVcdTUzRDZcdTRGMUFcdThCREQgaWRcdTMwMDJcclxuICAgKiBAcGFyYW0gYmFzZSBcdTc2RjhcdTVCRjkgcHJlZml4IFx1NzY4NFx1NTI0RFx1N0YwMFx1RkYwOFx1NEUwRFx1NUUyNlx1N0VEM1x1NUMzRVx1NjU5Q1x1Njc2MFx1RkYwOVx1RkYwQ1x1NEY4Qlx1NTk4MiAvYWNjZXNzXHUzMDAyXHJcbiAgICogQHBhcmFtIGhhbmRsZXIgXHU1OTA0XHU3NDA2XHU1MUZEXHU2NTcwXHVGRjBDXHU3QjJDXHU0RTAwXHU0RTJBXHU1M0MyXHU2NTcwXHU2NjJGXHU4OUUzXHU3ODAxXHU1NDBFXHU3Njg0XHU0RjFBXHU4QkREIGlkXHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gcm91dGVQcmVmaXgoYmFzZTogc3RyaW5nLCBoYW5kbGVyOiAoY2hhdElkOiBzdHJpbmcsIHJlcTogSHR0cFJlcXVlc3QpID0+IHVua25vd24gfCBQcm9taXNlPHVua25vd24+KTogdm9pZCB7XHJcbiAgICBjb25zdCBmdWxsID0gcHJlZml4ICsgYmFzZVxyXG4gICAgZWZmZWN0KFxyXG4gICAgICAoKSA9PlxyXG4gICAgICAgIHdlYlNlcnZlci5yZWdpc3Rlcih7XHJcbiAgICAgICAgICBraW5kOiAncHJlZml4JyxcclxuICAgICAgICAgIHBhdGg6IGZ1bGwsXHJcbiAgICAgICAgICBoYW5kbGVyOiAocmVxLCByZXMpID0+IHtcclxuICAgICAgICAgICAgdm9pZCBhbnN3ZXIocmVzLCAoKSA9PiB7XHJcbiAgICAgICAgICAgICAgY29uc3QgY2hhdElkID0gY2hhdElkRnJvbShyZXEsIGAke2Z1bGx9L2ApXHJcbiAgICAgICAgICAgICAgaWYgKGNoYXRJZCA9PT0gbnVsbCkgcmV0dXJuIHsgb2s6IGZhbHNlLCBtZXNzYWdlOiAnXHU3RjNBXHU1QzExXHU0RjFBXHU4QkREIGlkJyB9XHJcbiAgICAgICAgICAgICAgcmV0dXJuIGhhbmRsZXIoY2hhdElkLCByZXEpXHJcbiAgICAgICAgICAgIH0pXHJcbiAgICAgICAgICB9LFxyXG4gICAgICAgIH0pLFxyXG4gICAgICBgbHVtYTogXHU4REVGXHU3NTMxICR7YmFzZX0vOmNoYXRJZGAsXHJcbiAgICApXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTRFQ0UgVVJMIFx1OTFDQ1x1NTNENlx1NTFGQVx1NTI0RFx1N0YwMFx1NTQwRVx1OTc2Mlx1NzY4NFx1NEYxQVx1OEJERCBpZCBcdTVFNzZcdTg5RTNcdTc4MDFcdTMwMDJcclxuICAgKiBAcGFyYW0gcmVxIFx1OEJGN1x1NkM0Mlx1NUJGOVx1OEM2MVx1MzAwMlxyXG4gICAqIEBwYXJhbSBiYXNlIFx1NUI4Q1x1NjU3NFx1NTI0RFx1N0YwMFx1RkYwOFx1NTQyQlx1N0VEM1x1NUMzRVx1NjU5Q1x1Njc2MFx1RkYwOVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NEYxQVx1OEJERCBpZFx1RkYxQlx1OERFRlx1NUY4NFx1NEUwRFx1NTMzOVx1OTE0RFx1NjIxNlx1NUMzRVx1NkJCNVx1NEUzQVx1N0E3QVx1NjVGNlx1OEZENFx1NTZERSBudWxsXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gY2hhdElkRnJvbShyZXE6IEh0dHBSZXF1ZXN0LCBiYXNlOiBzdHJpbmcpOiBzdHJpbmcgfCBudWxsIHtcclxuICAgIGNvbnN0IHBhdGggPSAocmVxLnVybCA/PyAnLycpLnNwbGl0KCc/JylbMF0gPz8gJydcclxuICAgIGlmICghcGF0aC5zdGFydHNXaXRoKGJhc2UpKSByZXR1cm4gbnVsbFxyXG4gICAgY29uc3QgcmVzdCA9IHBhdGguc2xpY2UoYmFzZS5sZW5ndGgpXHJcbiAgICBpZiAocmVzdCA9PT0gJycpIHJldHVybiBudWxsXHJcbiAgICB0cnkge1xyXG4gICAgICByZXR1cm4gZGVjb2RlVVJJQ29tcG9uZW50KHJlc3QpXHJcbiAgICB9IGNhdGNoIHtcclxuICAgICAgcmV0dXJuIHJlc3RcclxuICAgIH1cclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NEVDRVx1OEJGN1x1NkM0Mlx1NEY1M1x1OTFDQ1x1NTNENlx1OEJGQlx1NTE5OVx1NUYwMFx1NTE3M1x1RkYxQlx1OTc1RVx1NUUwM1x1NUMxNFx1NTAzQ1x1NEUwMFx1NUY4Qlx1NUZGRFx1NzU2NVx1MzAwMlxyXG4gICAqIEBwYXJhbSBib2R5IFx1ODlFM1x1Njc5MFx1NTQwRVx1NzY4NFx1OEJGN1x1NkM0Mlx1NEY1M1x1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NTNFQVx1NTQyQlx1NTQwOFx1NkNENVx1NUI1N1x1NkJCNVx1NzY4NFx1ODg2NVx1NEUwMVx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIGFjY2Vzc1BhdGNoKGJvZHk6IHVua25vd24pOiB7IHJlYWQ/OiBib29sZWFuOyB3cml0ZT86IGJvb2xlYW4gfSB7XHJcbiAgICBjb25zdCBzcmMgPSBib2R5ICYmIHR5cGVvZiBib2R5ID09PSAnb2JqZWN0JyA/IChib2R5IGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+KSA6IHt9XHJcbiAgICBjb25zdCBwYXRjaDogeyByZWFkPzogYm9vbGVhbjsgd3JpdGU/OiBib29sZWFuIH0gPSB7fVxyXG4gICAgaWYgKHR5cGVvZiBzcmMucmVhZCA9PT0gJ2Jvb2xlYW4nKSBwYXRjaC5yZWFkID0gc3JjLnJlYWRcclxuICAgIGlmICh0eXBlb2Ygc3JjLndyaXRlID09PSAnYm9vbGVhbicpIHBhdGNoLndyaXRlID0gc3JjLndyaXRlXHJcbiAgICByZXR1cm4gcGF0Y2hcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NEVDRVx1NjdFNVx1OEJFMlx1NEUzMlx1OTFDQ1x1NTNENlx1NEUwMFx1NEUyQVx1NTNDMlx1NjU3MFx1RkYwOFx1NTNENlx1NEUwRFx1NTIzMFx1OEZENFx1NTZERVx1N0E3QVx1NEUzMlx1RkYwOVx1MzAwMlxyXG4gICAqIEBwYXJhbSByZXEgXHU4QkY3XHU2QzQyXHU1QkY5XHU4QzYxXHUzMDAyXHJcbiAgICogQHBhcmFtIG5hbWUgXHU1M0MyXHU2NTcwXHU1NDBEXHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU1M0MyXHU2NTcwXHU1MDNDXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gcXVlcnlWYWx1ZShyZXE6IEh0dHBSZXF1ZXN0LCBuYW1lOiBzdHJpbmcpOiBzdHJpbmcge1xyXG4gICAgdHJ5IHtcclxuICAgICAgcmV0dXJuIG5ldyBVUkwocmVxLnVybCA/PyAnLycsICdodHRwOi8veCcpLnNlYXJjaFBhcmFtcy5nZXQobmFtZSkgPz8gJydcclxuICAgIH0gY2F0Y2gge1xyXG4gICAgICByZXR1cm4gJydcclxuICAgIH1cclxuICB9XHJcblxyXG4gIHJvdXRlKCcvc3RhdHVzJywgKCkgPT4gY29udHJvbC5zdGF0dXMoKSlcclxuXHJcbiAgcm91dGUoJy9jb25maWcnLCBhc3luYyAocmVxKSA9PiB7XHJcbiAgICAvLyBHRVQgXHU4QkZCXHU5MTREXHU3RjZFXHVGRjBDUE9TVCBcdTVCNThcdTkxNERcdTdGNkVcdUZGMDhcdTU0MkIgdG9rZW5cdUZGMENcdTY3MkNcdTY3M0FcdTk3NjJcdTY3N0ZcdTgxRUFcdTVERjFcdTc1MjhcdUZGMDlcclxuICAgIGlmIChyZXEubWV0aG9kICE9PSAnUE9TVCcpIHJldHVybiBjb250cm9sLmNvbmZpZygpXHJcbiAgICByZXR1cm4gY29udHJvbC5zYXZlKGF3YWl0IHJlYWRCb2R5KHJlcSkpXHJcbiAgfSlcclxuXHJcbiAgcm91dGUoJy9sb2dzJywgKHJlcSkgPT4gY29udHJvbC5sb2dzKGxvZ0xpbWl0KHJlcSkpKVxyXG5cclxuICAvLyBcdThDMDNcdThCRDVcdTc1MjhcdUZGMUFcdTZFMDVcdTdBN0FcdTkxNERcdTdGNkVcdTMwMDFcdTY1RTVcdTVGRDdcdTU0OENcdTRGMUFcdThCRERcdTdGMTNcdTVCNThcdTMwMDJcdTUzRUFcdTYzQTVcdTUzRDcgUE9TVFx1RkYwQ1x1OTA3Rlx1NTE0RFx1OEJFRlx1ODlFNlxyXG4gIHJvdXRlKCcvcmVzZXQnLCAocmVxKSA9PiAocmVxLm1ldGhvZCA9PT0gJ1BPU1QnID8gY29udHJvbC5yZXNldCgpIDogeyBvazogZmFsc2UsIG1lc3NhZ2U6ICdcdThCRjdcdTc1MjggUE9TVCBcdTZFMDVcdTdBN0FcdTYzRDJcdTRFRjZcdTY1NzBcdTYzNkUnIH0pKVxyXG5cclxuICAvLyBcdTUzRUFcdTYzQTVcdTUzRDcgUE9TVFx1RkYxQVx1OTA3Rlx1NTE0RCBHRVQgXHU5ODg0XHU1M0Q2IC8gXHU2NjZFXHU5MDFBXHU5NEZFXHU2M0E1XHU4QkVGXHU4OUU2XHVGRjBDXHU5ODdBXHU2MjRCXHU2NTM2XHU3QTg0XHU4REU4XHU3QUQ5XHU4OUU2XHU1M0QxXHU5NzYyXHJcbiAgcm91dGUoJy9sb2dzL29wZW4nLCAocmVxKSA9PlxyXG4gICAgcmVxLm1ldGhvZCA9PT0gJ1BPU1QnID8gY29udHJvbC5vcGVuTG9nc0RpcigpIDogeyBvazogZmFsc2UsIG1lc3NhZ2U6ICdcdThCRjdcdTc1MjggUE9TVCBcdTYyNTNcdTVGMDBcdTY1RTVcdTVGRDdcdTY1ODdcdTRFRjZcdTU5MzknIH0sXHJcbiAgKVxyXG5cclxuICByb3V0ZSgnL3Nub3dsdW1hL2NoZWNrJywgKHJlcSkgPT4ge1xyXG4gICAgbGV0IGRpciA9ICcnXHJcbiAgICB0cnkge1xyXG4gICAgICBkaXIgPSBuZXcgVVJMKHJlcS51cmwgPz8gJy8nLCAnaHR0cDovL3gnKS5zZWFyY2hQYXJhbXMuZ2V0KCdkaXInKSA/PyAnJ1xyXG4gICAgfSBjYXRjaCB7XHJcbiAgICAgIC8vIFVSTCBcdTRFMERcdTU0MDhcdTZDRDVcdTVDMzFcdTYzMDlcdTdBN0FcdTc2RUVcdTVGNTVcdTY4QzBcdTY3RTVcdUZGMDhcdThGRDRcdTU2REVcdTMwMENcdThGRDhcdTZDQTFcdTU4NkJcdTMwMERcdUZGMDlcclxuICAgIH1cclxuICAgIHJldHVybiBjb250cm9sLmNoZWNrRGlyKGRpcilcclxuICB9KVxyXG5cclxuICByb3V0ZSgnL3Nub3dsdW1hL3N0YXJ0JywgYXN5bmMgKCkgPT4ge1xyXG4gICAgY29uc3QgcmVzdWx0ID0gYXdhaXQgY29udHJvbC5zbm93bHVtYVN0YXJ0KClcclxuICAgIC8vIFx1N0Y1MVx1NTE3M1x1NTIxQVx1OEQ3N1x1Njc2NVx1RkYxQVx1NjI4QSBEU0ggXHU1MTczXHU5NUVEXHU2NzFGXHU5NUY0XHU3Njg0XHU2RDg4XHU2MDZGXHU4ODY1XHU0RTAwXHU2QjIxXHVGRjA4XHU1OTMxXHU4RDI1XHU0RTBEXHU4OTgxXHU3RDI3XHVGRjBDXHU0RTBCXHU2QjIxXHU1NDJGXHU1MkE4IC8gXHU5MUNEXHU4RkRFXHU0RjFBXHU1MThEXHU4QkQ1XHVGRjA5XHUzMDAyXHJcbiAgICAvLyBcdTUzRUFcdTUxNUNcdTVFOTVcdTMwMENcdTZDQTFcdTkxNEQgV1MgXHU1NzMwXHU1NzQwXHUzMDBEXHU3Njg0XHU1NzNBXHU2NjZGXHVGRjFCXHU5MTREXHU0RTg2IFdTIFx1NUMzMVx1N0I0OVx1NzY3Qlx1NUY1NVx1NTNGN1x1NjgzOFx1NUJGOVx1OTAxQVx1OEZDN1x1NzY4NCBvblJlYWR5XHUyMDE0XHUyMDE0XHJcbiAgICAvLyBcdThGREVcdTc2ODRcdTRFMERcdTY2MkZcdTUyQTlcdTYyNEJcdTgxRUFcdTVERjFcdTc2ODRcdTUzRjdcdTY1RjZcdTdFRERcdTRFMERcdTYyQzlcdTUzODZcdTUzRjJcdUZGMDhcdTg4NENcdTRFM0FcdTg4NjggUy0wMVx1RkYwOVxyXG4gICAgaWYgKHJlc3VsdC5vayAmJiBjb250cm9sLmVuZHBvaW50KCkud3NVcmwgPT09ICcnKSBydW50aW1lLnN0YXJ0KClcclxuICAgIHJldHVybiByZXN1bHRcclxuICB9KVxyXG5cclxuICByb3V0ZSgnL3Nub3dsdW1hL2F0dGFjaCcsIGFzeW5jIChyZXEpID0+IGNvbnRyb2wuc25vd2x1bWFBdHRhY2gocGlkT2YoYXdhaXQgcmVhZEJvZHkocmVxKSkpKVxyXG4gIHJvdXRlKCcvc25vd2x1bWEvdW5sb2FkJywgYXN5bmMgKHJlcSkgPT4gY29udHJvbC5zbm93bHVtYVVubG9hZChwaWRPZihhd2FpdCByZWFkQm9keShyZXEpKSkpXHJcblxyXG4gIHJvdXRlKCcvc25vd2x1bWEvcHJvY2Vzc2VzJywgKCkgPT4gY29udHJvbC5zbm93bHVtYVByb2Nlc3NlcygpKVxyXG5cclxuICByb3V0ZSgnL3Nub3dsdW1hL3Rlc3Qtc2VuZCcsICgpID0+IGNvbnRyb2wuc25vd2x1bWFUZXN0U2VuZCgpKVxyXG5cclxuICByb3V0ZSgnL3Nub3dsdW1hL3Jlc2V0LXBhc3N3b3JkJywgKCkgPT4gY29udHJvbC5zbm93bHVtYVJlc2V0UGFzc3dvcmQoKSlcclxuXHJcbiAgcm91dGUoJy9zbm93bHVtYS9wYXNzd29yZCcsICgpID0+IGNvbnRyb2wuc25vd2x1bWFQYXNzd29yZCgpKVxyXG5cclxuICAvLyAtLS0tLS0tLS0tIFx1NjExRlx1NzdFNVx1NUM0Mlx1RkYxQVx1NEYxQVx1OEJERFx1Njc0M1x1OTY1MCAvIFx1NTZERVx1ODg2NVx1OEZEQlx1NUVBNiAvIFx1N0YzQVx1NTNFMyAvIFx1NjMwOVx1NEYxQVx1OEJERFx1NkUwNVx1OTY2NCAtLS0tLS0tLS0tXHJcblxyXG4gIHJvdXRlKCcvYWNjZXNzJywgKCkgPT4gKHsgb2s6IHRydWUsIG93bmVyOiBydW50aW1lLmFjY2Vzcy5vd25lckNoYXRJZCgpLCBjaGF0czogcnVudGltZS5hY2Nlc3MubGlzdCgpIH0pKVxyXG5cclxuICByb3V0ZSgnL2JhY2tmaWxsJywgKCkgPT4gKHsgb2s6IHRydWUsIC4uLnJ1bnRpbWUuYmFja2ZpbGxTdGF0ZSgpIH0pKVxyXG5cclxuICByb3V0ZSgnL2dhcHMnLCAocmVxKSA9PiB7XHJcbiAgICBjb25zdCBjaGF0SWQgPSBxdWVyeVZhbHVlKHJlcSwgJ2NoYXRJZCcpXHJcbiAgICByZXR1cm4geyBvazogdHJ1ZSwgZ2FwczogcnVudGltZS5nYXBzLmxpc3QoY2hhdElkID09PSAnJyA/IHVuZGVmaW5lZCA6IGNoYXRJZCkgfVxyXG4gIH0pXHJcblxyXG4gIHJvdXRlUHJlZml4KCcvYWNjZXNzJywgYXN5bmMgKGNoYXRJZCwgcmVxKSA9PiB7XHJcbiAgICBpZiAoKHJlcS5tZXRob2QgPz8gJ0dFVCcpLnRvVXBwZXJDYXNlKCkgIT09ICdQVVQnKSByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6ICdcdThCRjdcdTc1MjggUFVUIFx1NEZFRVx1NjUzOVx1NEYxQVx1OEJERFx1Njc0M1x1OTY1MCcgfVxyXG4gICAgcmV0dXJuIHsgb2s6IHRydWUsIC4uLnJ1bnRpbWUuc2V0QWNjZXNzKGNoYXRJZCwgYWNjZXNzUGF0Y2goYXdhaXQgcmVhZEJvZHkocmVxKSkpIH1cclxuICB9KVxyXG5cclxuICAvLyBHRVQgXHU4QkZCXHU2NzAwXHU4RkQxIE4gXHU2NzYxXHVGRjA4XHU1RjAwXHU1M0QxXHU4QzAzXHU4QkQ1XHU3NTI4XHVGRjA5XHVGRjFCREVMRVRFIFx1NkUwNVx1OTY2NFx1RkYwOFx1NTI0RFx1N0FFRlx1NEYxQVx1NTE0OFx1NTA1QVx1NEU4Q1x1NkIyMVx1Nzg2RVx1OEJBNFx1RkYwQ1x1NEY0Nlx1NTQwRVx1N0FFRlx1NEUwRFx1NEY5RFx1OEQ1Nlx1NUI4M1x1RkYxQVxyXG4gIC8vIFx1NzZGNFx1NjNBNVx1OEMwM1x1NEU1Rlx1NjI2N1x1ODg0Q1x1RkYwQ2F1ZGl0IFx1OTFDQ1x1NzE2N1x1NjgzN1x1NzU1OVx1NzVENVx1RkYwOVxyXG4gIHJvdXRlUHJlZml4KCcvZmVlZCcsIGFzeW5jIChjaGF0SWQsIHJlcSkgPT4ge1xyXG4gICAgY29uc3QgbWV0aG9kID0gKHJlcS5tZXRob2QgPz8gJ0dFVCcpLnRvVXBwZXJDYXNlKClcclxuICAgIGlmIChtZXRob2QgPT09ICdERUxFVEUnKSByZXR1cm4geyBvazogdHJ1ZSwgLi4uKGF3YWl0IHJ1bnRpbWUucmVtb3ZlQ2hhdChjaGF0SWQsICdhcGknKSkgfVxyXG4gICAgaWYgKG1ldGhvZCA9PT0gJ0dFVCcpIHJldHVybiB7IG9rOiB0cnVlLCBjaGF0SWQsIG1lc3NhZ2VzOiBydW50aW1lLmZlZWQucmVhZChjaGF0SWQsIHsgbGltaXQ6IG1lc3NhZ2VMaW1pdChyZXEpIH0pIH1cclxuICAgIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogJ1x1OEJGN1x1NzUyOCBHRVQgXHU4QkZCXHU1M0Q2IC8gREVMRVRFIFx1NkUwNVx1OTY2NFx1NEYxQVx1OEJERFx1NjU3MFx1NjM2RScgfVxyXG4gIH0pXHJcbn1cclxuIiwgIi8vIEx1bWEgXHUwMEI3IG1vY2stcXEgXHU3Njg0XHU0RTE2XHU3NTRDXHU1QjlBXHU0RTQ5XHU0RTBFXHU2RDg4XHU2MDZGXHU1MTg1XHU1QjU4XHU2MDAxXHVGRjA4aG9zdCBcdTRGQTdcdUZGMENcdTRFMERcdTg0M0RcdTc2RDhcdTMwMDFcdTkxQ0RcdTU0MkZcdTUzNzNcdTkxQ0RcdTdGNkVcdUZGMDlcdTMwMDJcbi8vXG4vLyBcdTc2RUVcdTc2ODRcdUZGMUFcdTU3MjhcdTk3NjJcdTY3N0ZcdTRFMEFcdTYzRDBcdTRGOUJcdTRFMDBcdTRFMkFcdTMwMENhZ2VudCBcdThDMDNcdThCRDVcdTMwMERcdTc1MjhcdTc2ODRcdTZBMjFcdTYyREYgUVFcdTIwMTRcdTIwMTRcdTRFMERcdThGREUgU25vd0x1bWFcdTMwMDFcdTRFMERcdTUxOTkgcXEtbXNnLXN0b3JlXHVGRjBDXG4vLyBcdTRGNDZcdTRFQTdcdTUxRkFcdTc2ODRcdTZEODhcdTYwNkZcdTVGNjJcdTcyQjZcdTRFMEVcdTc3MUZcdTVCOUUgZmVlZCBcdTVCOENcdTUxNjhcdTRFMDBcdTgxRjRcdUZGMDhGZWVkUmVjb3JkXHVGRjA5XHVGRjBDYWdlbnQtbG9vcCBcdTVDMDZcdTY3NjVcdTc2RjRcdTYzQTVcdTZEODhcdThEMzlcdTMwMDJcbi8vXG4vLyBcdTRFMTZcdTc1NENcdThCQkVcdTVCOUFcdUZGMDg1IFx1NEUyQVx1NEYxQVx1OEJERFx1RkYwQ1x1ODk4Nlx1NzZENlx1OERFRlx1NzUzMVx1NzdFOVx1OTYzNVx1NzY4NFx1NTE2OFx1OTBFOFx1OERFRlx1NUY4NFx1RkYwOVx1RkYxQVxuLy8gICAxLiBwcml2YXRlOjEwMDAwIFx1NEUzQlx1NEVCQVx1NzlDMVx1ODA0QSAgICAgICAgICAgIFx1MjAxNFx1MjAxNCBtYXN0ZXIgXHU1RkM1XHU1QjlBXHU1NTI0XHU5MTkyXHU4REVGXHU1Rjg0XG4vLyAgIDIuIHByaXZhdGU6MjAwMDEgXHU1NDBDXHU1QjY2QSBcdTc5QzFcdTgwNEEgICAgICAgICAgXHUyMDE0XHUyMDE0IFx1NEVENlx1NEVCQVx1NzlDMVx1ODA0QVxuLy8gICAzLiBwcml2YXRlOjIwMDAyIFx1NTQwQ1x1NEU4QkIgXHU3OUMxXHU4MDRBICAgICAgICAgIFx1MjAxNFx1MjAxNCBcdTRFRDZcdTRFQkFcdTc5QzFcdTgwNEFcbi8vICAgNC4gZ3JvdXA6MzAwMDEgXHU1OTI3XHU4MEE1XHU5QzdDXHU2RDRCXHU4QkQ1XHU3RkE0XHVGRjA4XHU0RTNCXHU0RUJBXHU1NzI4XHVGRjA5IFx1MjAxNFx1MjAxNCBcdTdGQTRcdTgwNEEgKyBtYXN0ZXIgXHU1NzI4XHU1NzNBXHVGRjA4XHU1NDBEXHU1QjU3XHU0RTBFIFMxIFx1NEY4Qlx1NUI1MFx1NEUwMFx1ODFGNFx1RkYwQ1x1NEUwRFx1NTQyQlx1MzAwQ1x1NkQ0Qlx1OEJENVx1N0ZBNFx1MzAwRFx1NTE2OFx1NTQwRFx1RkYwOVxuLy8gICA1LiBncm91cDozMDAwMiBcdTY0NzhcdTlDN0NcdTdGQTRcdUZGMDhcdTRFM0JcdTRFQkFcdTRFMERcdTU3MjhcdUZGMDkgICAgXHUyMDE0XHUyMDE0IFx1N0ZBNFx1ODA0QSArIG1hc3RlciBcdTRFMERcdTU3MjhcdTU3M0FcblxuaW1wb3J0IHR5cGUgeyBGZWVkUmVjb3JkIH0gZnJvbSAnLi4vcXEtbXNnLXN0b3JlL2luZGV4LmpzJ1xuXG4vKiogXHU0RTAwXHU0RTJBXHU1M0MyXHU0RTBFXHU4MDA1XHU3Njg0XHU4RDQ0XHU2NTk5XHUzMDAyICovXG5leHBvcnQgaW50ZXJmYWNlIEFjdG9yIHtcbiAgLyoqIFFRIFx1NTNGN1x1MzAwMiAqL1xuICB1aW46IHN0cmluZ1xuICAvKiogXHU2NjM1XHU3OUYwXHUzMDAyICovXG4gIG5pY2s6IHN0cmluZ1xufVxuXG4vKiogXHU0RTAwXHU0RTJBXHU0RjFBXHU4QkREXHU3Njg0XHU5NzU5XHU2MDAxXHU1QjlBXHU0RTQ5XHUzMDAyICovXG5leHBvcnQgaW50ZXJmYWNlIENoYXREZWYge1xuICAvKiogXHU0RjFBXHU4QkREIGlkXHVGRjFBJ2dyb3VwOjEyMycgfCAncHJpdmF0ZTo3ODknXHUzMDAyICovXG4gIGNoYXRJZDogc3RyaW5nXG4gIC8qKiBcdTRGMUFcdThCRERcdTdDN0JcdTU3OEJcdTMwMDIgKi9cbiAga2luZDogJ2dyb3VwJyB8ICdwcml2YXRlJ1xuICAvKiogXHU2NjNFXHU3OTNBXHU1NDBEXHVGRjFBXHU3RkE0XHU1NDBEIC8gXHU3OUMxXHU4MDRBXHU1QkY5XHU2NUI5XHU3Njg0XHU2NjM1XHU3OUYwXHUzMDAyICovXG4gIG5hbWU6IHN0cmluZ1xuICAvKiogXHU0RjFBXHU4QkREXHU5MUNDXHU3Njg0XHU0RUJBXHU3QzdCXHU1M0MyXHU0RTBFXHU4MDA1XHVGRjA4dWluIFx1NTIxN1x1ODg2OFx1RkYwOVx1RkYxQlx1NjczQVx1NTY2OFx1NEVCQVx1NEUwRFx1N0I5N1x1NTcyOFx1NTE4NVx1MzAwMlx1NzlDMVx1ODA0QSA9IFx1NUJGOVx1NjVCOVx1NEUwMFx1NEVCQVx1RkYwQ1x1N0ZBNFx1ODA0QSA9IFx1N0ZBNFx1NjIxMFx1NTQ1OFx1MzAwMiAqL1xuICBhY3RvcnM6IHN0cmluZ1tdXG59XG5cbi8qKiBcdTY3M0FcdTU2NjhcdTRFQkFcdTgxRUFcdTVERjFcdTMwMDIgKi9cbmV4cG9ydCBjb25zdCBCT1Q6IEFjdG9yID0geyB1aW46ICc4ODg4OCcsIG5pY2s6ICdMdW1hJyB9XG4vKiogbWFzdGVyXHVGRjFBXHU0RTNCXHU0RUJBXHU3OUMxXHU4MDRBXHU2MDUyXHU1M0VGXHU1M0QxXHVGRjBDXHU3RkE0XHU4MDRBXHU5MUNDXHU1M0VBXHU1NzI4IGFjdG9ycyBcdTU0MkJcdTRFRDZcdTY1RjZcdTU3MjhcdTU3M0FcdTMwMDIgKi9cbmV4cG9ydCBjb25zdCBNQVNURVI6IEFjdG9yID0geyB1aW46ICcxMDAwMCcsIG5pY2s6ICdcdTRFM0JcdTRFQkEnIH1cblxuLyoqIFx1NTE2OFx1OTBFOFx1NEVCQVx1N0M3Qlx1NTNDMlx1NEUwRVx1ODAwNVx1RkYxQVx1OTc2Mlx1Njc3Rlx1NEUwQVx1NTNFRlx1NjI2RVx1NkYxNFx1NzY4NFx1NTNEMVx1OTAwMVx1ODAwNVx1NUMzMVx1NEVDRVx1OEZEOVx1NEUyQVx1ODg2OFx1OTFDQ1x1Njc2NVx1MzAwMiAqL1xuZXhwb3J0IGNvbnN0IEFDVE9SUzogUmVjb3JkPHN0cmluZywgQWN0b3I+ID0ge1xuICBtYXN0ZXI6IE1BU1RFUixcbiAgdG9uZ3h1ZUE6IHsgdWluOiAnMjAwMDEnLCBuaWNrOiAnXHU1NDBDXHU1QjY2QScgfSxcbiAgdG9uZ3NoaUI6IHsgdWluOiAnMjAwMDInLCBuaWNrOiAnXHU1NDBDXHU0RThCQicgfSxcbiAgbHVyZW5DOiB7IHVpbjogJzMwMDAzJywgbmljazogJ1x1OERFRlx1NEVCQUMnIH0sXG59XG5cbi8qKiBcdTUxNjhcdTkwRThcdTRGMUFcdThCRERcdTVCOUFcdTRFNDlcdUZGMUFcdTk4N0FcdTVFOEZcdTVDMzFcdTY2MkZcdTk3NjJcdTY3N0ZcdTRFMEFcdTc2ODRcdTVDNTVcdTc5M0FcdTk4N0FcdTVFOEZcdTMwMDIgKi9cbmV4cG9ydCBjb25zdCBDSEFUUzogQ2hhdERlZltdID0gW1xuICB7IGNoYXRJZDogJ3ByaXZhdGU6MTAwMDAnLCBraW5kOiAncHJpdmF0ZScsIG5hbWU6ICdcdTRFM0JcdTRFQkFcdTc5QzFcdTgwNEEnLCBhY3RvcnM6IFsnMTAwMDAnXSB9LFxuICB7IGNoYXRJZDogJ3ByaXZhdGU6MjAwMDEnLCBraW5kOiAncHJpdmF0ZScsIG5hbWU6ICdcdTU0MENcdTVCNjZBXHU3OUMxXHU4MDRBJywgYWN0b3JzOiBbJzIwMDAxJ10gfSxcbiAgeyBjaGF0SWQ6ICdwcml2YXRlOjIwMDAyJywga2luZDogJ3ByaXZhdGUnLCBuYW1lOiAnXHU1NDBDXHU0RThCQlx1NzlDMVx1ODA0QScsIGFjdG9yczogWycyMDAwMiddIH0sXG4gIHsgY2hhdElkOiAnZ3JvdXA6MzAwMDEnLCBraW5kOiAnZ3JvdXAnLCBuYW1lOiAnXHU1OTI3XHU4MEE1XHU5QzdDXHU2RDRCXHU4QkQ1XHU3RkE0JywgYWN0b3JzOiBbJzEwMDAwJywgJzIwMDAxJywgJzIwMDAyJ10gfSxcbiAgeyBjaGF0SWQ6ICdncm91cDozMDAwMicsIGtpbmQ6ICdncm91cCcsIG5hbWU6ICdcdTY0NzhcdTlDN0NcdTdGQTRcdUZGMDhcdTRFM0JcdTRFQkFcdTRFMERcdTU3MjhcdUZGMDknLCBhY3RvcnM6IFsnMjAwMDEnLCAnMzAwMDMnXSB9LFxuXVxuXG4vKipcbiAqIFx1NjMwOSB1aW4gXHU2MjdFXHU1M0MyXHU0RTBFXHU4MDA1XHU4RDQ0XHU2NTk5XHUzMDAyXG4gKiBAcGFyYW0gdWluIFFRIFx1NTNGN1x1MzAwMlxuICogQHJldHVybnMgXHU1M0MyXHU0RTBFXHU4MDA1XHVGRjFCXHU0RTBEXHU1NzI4XHU0RTE2XHU3NTRDXHU5MUNDXHVGRjA4XHU1NDJCXHU2NzNBXHU1NjY4XHU0RUJBXHVGRjA5XHU4RkQ0XHU1NkRFIG51bGxcdTMwMDJcbiAqL1xuZXhwb3J0IGZ1bmN0aW9uIGFjdG9yQnlVaW4odWluOiBzdHJpbmcpOiBBY3RvciB8IG51bGwge1xuICBpZiAodWluID09PSBCT1QudWluKSByZXR1cm4gQk9UXG4gIGZvciAoY29uc3QgYWN0b3Igb2YgT2JqZWN0LnZhbHVlcyhBQ1RPUlMpKSB7XG4gICAgaWYgKGFjdG9yLnVpbiA9PT0gdWluKSByZXR1cm4gYWN0b3JcbiAgfVxuICByZXR1cm4gbnVsbFxufVxuXG4vKipcbiAqIFx1NjMwOVx1NEYxQVx1OEJERCBpZCBcdTYyN0VcdTRGMUFcdThCRERcdTVCOUFcdTRFNDlcdTMwMDJcbiAqIEBwYXJhbSBjaGF0SWQgXHU0RjFBXHU4QkREIGlkXHUzMDAyXG4gKiBAcmV0dXJucyBcdTRGMUFcdThCRERcdTVCOUFcdTRFNDlcdUZGMUJcdTRFMERcdTVCNThcdTU3MjhcdThGRDRcdTU2REUgbnVsbFx1MzAwMlxuICovXG5leHBvcnQgZnVuY3Rpb24gY2hhdEJ5SWQoY2hhdElkOiBzdHJpbmcpOiBDaGF0RGVmIHwgbnVsbCB7XG4gIHJldHVybiBDSEFUUy5maW5kKChjaGF0KSA9PiBjaGF0LmNoYXRJZCA9PT0gY2hhdElkKSA/PyBudWxsXG59XG5cbi8qKlxuICogXHU2N0QwXHU0RTJBIHVpbiBcdTY2MkZcdTRFMERcdTY2MkZcdThGRDlcdTRFMkFcdTRGMUFcdThCRERcdTc2ODRcdTU0MDhcdTZDRDVcdTUzRDFcdTkwMDFcdTgwMDVcdUZGMDhcdTdGQTRcdTYyMTBcdTU0NTggLyBcdTc5QzFcdTgwNEFcdTVCRjlcdTY1QjkgLyBcdTY3M0FcdTU2NjhcdTRFQkFcdUZGMDlcdTMwMDJcbiAqIEBwYXJhbSBjaGF0IFx1NEYxQVx1OEJERFx1NUI5QVx1NEU0OVx1MzAwMlxuICogQHBhcmFtIHVpbiBcdTUzRDFcdTkwMDFcdTgwMDUgUVEgXHU1M0Y3XHUzMDAyXG4gKiBAcmV0dXJucyBcdTY2MkZcdTU0MjZcdTU0MDhcdTZDRDVcdTMwMDJcbiAqL1xuZXhwb3J0IGZ1bmN0aW9uIGNhblNlbmQoY2hhdDogQ2hhdERlZiwgdWluOiBzdHJpbmcpOiBib29sZWFuIHtcbiAgcmV0dXJuIHVpbiA9PT0gQk9ULnVpbiB8fCBjaGF0LmFjdG9ycy5pbmNsdWRlcyh1aW4pXG59XG5cbi8qKiBcdTZEODhcdTYwNkZcdTUxODVcdTVCNThcdTYwMDFcdUZGMUFhcHBlbmQgLyByZWFkIC8gcmVzZXRcdUZGMENcdTUxNjhcdTkwRThcdTU0MENcdTZCNjVcdTMwMDFcdTY1RTAgSU9cdTMwMDIgKi9cbmV4cG9ydCBpbnRlcmZhY2UgTW9ja1N0YXRlIHtcbiAgLyoqIFx1NUY4MFx1NjdEMFx1NEYxQVx1OEJERFx1OEZGRFx1NTJBMFx1NEUwMFx1Njc2MVx1NkQ4OFx1NjA2Rlx1RkYxQlx1NEYxQVx1OEJERFx1NjIxNlx1NTNEMVx1OTAwMVx1ODAwNVx1NEUwRFx1NTQwOFx1NkNENVx1NjVGNlx1OEZENFx1NTZERSBudWxsXHUzMDAyICovXG4gIGFwcGVuZChjaGF0SWQ6IHN0cmluZywgdWluOiBzdHJpbmcsIHRleHQ6IHN0cmluZyk6IEZlZWRSZWNvcmQgfCBudWxsXG4gIC8qKiBcdThCRkJcdTY3RDBcdTRGMUFcdThCRERcdTY3MDBcdThGRDFcdTc2ODRcdTZEODhcdTYwNkZcdUZGMDhcdTYzMDlcdTY1RjZcdTk1RjRcdTUzNDdcdTVFOEZcdThGRDRcdTU2REVcdTY3MDBcdTU0MEUgbGltaXQgXHU2NzYxXHVGRjA5XHVGRjFCXHU0RjFBXHU4QkREXHU0RTBEXHU1QjU4XHU1NzI4XHU4RkQ0XHU1NkRFIG51bGxcdTMwMDIgKi9cbiAgcmVhZChjaGF0SWQ6IHN0cmluZywgbGltaXQ/OiBudW1iZXIpOiBGZWVkUmVjb3JkW10gfCBudWxsXG4gIC8qKiBcdTZFMDVcdTdBN0FcdTUxNjhcdTkwRThcdTZEODhcdTYwNkZcdUZGMDhcdTkxQ0RcdTdGNkVcdTRFMTZcdTc1NENcdTc1MjhcdUZGMDlcdTMwMDIgKi9cbiAgcmVzZXQoKTogdm9pZFxufVxuXG4vKipcbiAqIFx1NUVGQVx1NEUwMFx1NEUyQVx1NkQ4OFx1NjA2Rlx1NTE4NVx1NUI1OFx1NjAwMVx1MzAwMlxuICogQHBhcmFtIG5vdyBcdTUzRDZcdTVGNTNcdTUyNERcdTY1RjZcdTUyM0JcdUZGMDhtc1x1RkYwOVx1RkYxQlx1NkQ0Qlx1OEJENVx1NkNFOFx1NTE2NVx1NTA0N1x1NjVGNlx1OTQ5Rlx1NzUyOFx1RkYwQ1x1OUVEOFx1OEJBNCBEYXRlLm5vd1x1MzAwMlxuICogQHJldHVybnMgXHU1MTg1XHU1QjU4XHU2MDAxXHU1QkY5XHU4QzYxXHUzMDAyXG4gKi9cbmV4cG9ydCBmdW5jdGlvbiBjcmVhdGVNb2NrU3RhdGUobm93OiAoKSA9PiBudW1iZXIgPSBEYXRlLm5vdyk6IE1vY2tTdGF0ZSB7XG4gIC8qKiBcdTZCQ0ZcdTRGMUFcdThCRERcdTc2ODRcdTZEODhcdTYwNkZcdTUyMTdcdTg4NjhcdUZGMUJrZXkgXHU2NjJGIGNoYXRJZFx1MzAwMiAqL1xuICBjb25zdCBtZXNzYWdlcyA9IG5ldyBNYXA8c3RyaW5nLCBGZWVkUmVjb3JkW10+KClcbiAgLyoqIFx1NTE2OFx1NUM0MFx1OTAxMlx1NTg5RVx1NzY4NFx1NkQ4OFx1NjA2Rlx1NUU4Rlx1NTNGN1x1RkYwQ21pZCBcdTRFMEUgc2VxIFx1OTBGRFx1NEVDRVx1NUI4M1x1Njc2NVx1MzAwMiAqL1xuICBsZXQgY291bnRlciA9IDBcblxuICAvKipcbiAgICogXHU3ODZFXHU0RkREXHU2N0QwXHU0RjFBXHU4QkREXHU3Njg0XHU2RDg4XHU2MDZGXHU1MjE3XHU4ODY4XHU1QjU4XHU1NzI4XHUzMDAyXG4gICAqIEBwYXJhbSBjaGF0SWQgXHU0RjFBXHU4QkREIGlkXHUzMDAyXG4gICAqIEByZXR1cm5zIFx1NkQ4OFx1NjA2Rlx1NTIxN1x1ODg2OFx1RkYxQlx1NEYxQVx1OEJERFx1NEUwRFx1NUI1OFx1NTcyOFx1OEZENFx1NTZERSBudWxsXHUzMDAyXG4gICAqL1xuICBmdW5jdGlvbiBidWNrZXRPZihjaGF0SWQ6IHN0cmluZyk6IEZlZWRSZWNvcmRbXSB8IG51bGwge1xuICAgIGNvbnN0IGNoYXQgPSBjaGF0QnlJZChjaGF0SWQpXG4gICAgaWYgKCFjaGF0KSByZXR1cm4gbnVsbFxuICAgIGxldCBidWNrZXQgPSBtZXNzYWdlcy5nZXQoY2hhdElkKVxuICAgIGlmICghYnVja2V0KSB7XG4gICAgICBidWNrZXQgPSBbXVxuICAgICAgbWVzc2FnZXMuc2V0KGNoYXRJZCwgYnVja2V0KVxuICAgIH1cbiAgICByZXR1cm4gYnVja2V0XG4gIH1cblxuICByZXR1cm4ge1xuICAgIGFwcGVuZChjaGF0SWQsIHVpbiwgdGV4dCkge1xuICAgICAgY29uc3QgY2hhdCA9IGNoYXRCeUlkKGNoYXRJZClcbiAgICAgIGlmICghY2hhdCB8fCAhY2FuU2VuZChjaGF0LCB1aW4pKSByZXR1cm4gbnVsbFxuICAgICAgY29uc3QgYWN0b3IgPSBhY3RvckJ5VWluKHVpbilcbiAgICAgIGlmICghYWN0b3IpIHJldHVybiBudWxsXG4gICAgICBjb3VudGVyICs9IDFcbiAgICAgIGNvbnN0IHJlYzogRmVlZFJlY29yZCA9IHtcbiAgICAgICAgdjogMSxcbiAgICAgICAgY2hhdElkLFxuICAgICAgICBraW5kOiBjaGF0LmtpbmQsXG4gICAgICAgIG1pZDogYG1vY2stJHtjb3VudGVyfWAsXG4gICAgICAgIHNlcTogY291bnRlcixcbiAgICAgICAgYXQ6IG5vdygpLFxuICAgICAgICB1aWQ6IGFjdG9yLnVpbixcbiAgICAgICAgbmljazogYWN0b3IubmljayxcbiAgICAgICAgcm9sZTogY2hhdC5raW5kID09PSAnZ3JvdXAnID8gJ21lbWJlcicgOiAnJyxcbiAgICAgICAgdGV4dCxcbiAgICAgICAgc2VnczogdGV4dCA9PT0gJycgPyBbXSA6IFsndGV4dCddLFxuICAgICAgICAvLyBcdTRFMEVcdTc3MUZcdTVCOUVcdTdGNTFcdTUxNzNcdTc2ODRcdTVGNTJcdTRFMDBcdTUzMTZcdTUzRTNcdTVGODRcdTVCRjlcdTlGNTBcdUZGMUFcdTZEODhcdTYwNkZcdTRFRTUgQFx1NjczQVx1NTY2OFx1NEVCQSBcdTVGMDBcdTU5MzRcdTYyNERcdTdCOTcgQCBcdTRFODZcdTY3M0FcdTU2NjhcdTRFQkFcbiAgICAgICAgYXRCb3Q6IC9eXFxzKkBMdW1hXFxiLy50ZXN0KHRleHQpLFxuICAgICAgICByZXBseVRvOiBudWxsLFxuICAgICAgICByZWNhbGxlZDogZmFsc2UsXG4gICAgICAgIHNyYzogJ2xpdmUnLFxuICAgICAgICBiZjogbnVsbCxcbiAgICAgIH1cbiAgICAgIGNvbnN0IGJ1Y2tldCA9IGJ1Y2tldE9mKGNoYXRJZClcbiAgICAgIGlmICghYnVja2V0KSByZXR1cm4gbnVsbFxuICAgICAgYnVja2V0LnB1c2gocmVjKVxuICAgICAgcmV0dXJuIHJlY1xuICAgIH0sXG4gICAgcmVhZChjaGF0SWQsIGxpbWl0ID0gMjAwKSB7XG4gICAgICBjb25zdCBidWNrZXQgPSBtZXNzYWdlcy5nZXQoY2hhdElkKVxuICAgICAgaWYgKGJ1Y2tldCA9PT0gdW5kZWZpbmVkKSByZXR1cm4gY2hhdEJ5SWQoY2hhdElkKSA/IFtdIDogbnVsbFxuICAgICAgcmV0dXJuIGxpbWl0ID49IGJ1Y2tldC5sZW5ndGggPyBbLi4uYnVja2V0XSA6IGJ1Y2tldC5zbGljZShidWNrZXQubGVuZ3RoIC0gbGltaXQpXG4gICAgfSxcbiAgICByZXNldCgpIHtcbiAgICAgIG1lc3NhZ2VzLmNsZWFyKClcbiAgICB9LFxuICB9XG59XG4iLCAiLy8gTHVtYSBcdTAwQjcgbW9jay1xcSBcdTc2ODQgSFRUUCBcdTVDNDJcdUZGMUFcdTYyOEEgL2x1bWEvYXBpL21vY2svKiBcdTYzMDJcdTUyMzBcdTVCQkZcdTRFM0Igd2ViU2VydmVyIFx1NEUwQVx1MzAwMlxuLy9cbi8vIFx1NTNFQVx1NTA1QVx1MzAwQ0hUVFAgXHU4QkVEXHU0RTQ5XHUzMDBEXHUyMDE0XHUyMDE0XHU4QkZCXHU4QkY3XHU2QzQyXHU0RjUzXHUzMDAxXHU2MkZDIEpTT04gXHU1NENEXHU1RTk0XHUzMDAxXHU1MzA1XHU1RjAyXHU1RTM4XHVGRjFCXHU0RTFBXHU1MkExXHU5MEZEXHU1NzI4IE1vY2tRUSBcdTRFMEFcdTMwMDJcbi8vIFx1OTc2Mlx1Njc3Rlx1MzAwQ2FnZW50IFx1OEMwM1x1OEJENVx1MzAwRFx1OTg3NVx1NTNFQVx1OEJBNFx1OEZEOVx1OTFDQ1x1NzY4NFx1NTZEQlx1NEUyQVx1NjNBNVx1NTNFM1x1RkYxQVxuLy8gICBHRVQgIC9tb2NrL2NoYXRzICAgICAgICBcdTRGMUFcdThCRERcdTUyMTdcdTg4NjhcdUZGMDhcdTU0MkJcdTUzRUZcdTYyNkVcdTZGMTRcdTc2ODRcdTUzRDFcdTkwMDFcdTgwMDVcdTRFMEVcdTY3MDBcdThGRDFcdTRFMDBcdTY3NjFcdTZEODhcdTYwNkZcdUZGMDlcbi8vICAgR0VUICAvbW9jay9mZWVkLzpjaGF0SWQgXHU2N0QwXHU0RTJBXHU0RjFBXHU4QkREXHU2NzAwXHU4RkQxXHU3Njg0XHU2RDg4XHU2MDZGXG4vLyAgIFBPU1QgL21vY2svc2VuZCAgICAgICAgIFx1NEVFNVx1NjdEMFx1NEUyQVx1NEVCQVx1N0M3Qlx1OEVBQlx1NEVGRFx1NTNEMVx1NkQ4OFx1NjA2Rlx1RkYwOGFnZW50IFx1NjNBNVx1NTE2NVx1NzBCOVx1RkYxQVx1ODQzRFx1NUU5M1x1NTQwRVx1NEYxQVx1NTZERVx1OEMwMyBhZ2VudFx1RkYwOVxuLy8gICBQT1NUIC9tb2NrL3Jlc2V0ICAgICAgICBcdTZFMDVcdTdBN0FcdTUxNjhcdTkwRThcdTZEODhcdTYwNkZcblxuaW1wb3J0IHR5cGUgeyBEaXNwb3NhYmxlLCBIdHRwUmVxdWVzdCwgSHR0cFJlc3BvbnNlLCBXZWJTZXJ2ZXJTZXJ2aWNlIH0gZnJvbSAnLi4vdHlwZXMvaG9zdC1jb250ZXh0LmpzJ1xuaW1wb3J0IHsgcmVkYWN0IH0gZnJvbSAnLi4vY29yZS9yZWRhY3QuanMnXG5pbXBvcnQgdHlwZSB7IE1vY2tRUSB9IGZyb20gJy4vaW5kZXguanMnXG5cbi8qKiBcdTZDRThcdTUxOEMgbW9jayBcdThERUZcdTc1MzFcdTk3MDBcdTg5ODFcdTc2ODRcdTRGOURcdThENTZcdTMwMDIgKi9cbmV4cG9ydCBpbnRlcmZhY2UgUmVnaXN0ZXJNb2NrUm91dGVzT3B0aW9ucyB7XG4gIC8qKiBcdTVCQkZcdTRFM0JcdTYzRDBcdTRGOUJcdTc2ODRcdTk3NjJcdTY3N0YgSFRUUCBcdTY3MERcdTUyQTFcdTMwMDIgKi9cbiAgd2ViU2VydmVyOiBXZWJTZXJ2ZXJTZXJ2aWNlXG4gIC8qKiBcdTVCQkZcdTRFM0JcdTc1MUZcdTU0N0RcdTU0NjhcdTY3MUZcdTZDRThcdTUxOENcdTU2NjhcdUZGMDhjdHguZWZmZWN0XHVGRjA5XHVGRjBDXHU3NTI4XHU2NzY1XHU1NzI4XHU2M0QyXHU0RUY2XHU1Mzc4XHU4RjdEXHU2NUY2XHU2NDU4XHU2Mzg5XHU4REVGXHU3NTMxXHUzMDAyICovXG4gIGVmZmVjdChpbnN0YWxsOiAoKSA9PiBEaXNwb3NhYmxlIHwgdm9pZCwgbGFiZWw/OiBzdHJpbmcpOiB2b2lkXG4gIC8qKiBcdTYzQTVcdTUzRTNcdTUyNERcdTdGMDBcdUZGMENcdTRGOEJcdTU5ODIgL2x1bWEvYXBpXHUzMDAyICovXG4gIHByZWZpeDogc3RyaW5nXG4gIC8qKiBtb2NrLXFxIFx1OEZEMFx1ODg0Q1x1NjVGNlx1MzAwMiAqL1xuICBtb2NrOiBNb2NrUVFcbn1cblxuLyoqXG4gKiBcdTZDRThcdTUxOENcdTUxNjhcdTkwRTggbW9jayBcdThDMDNcdThCRDVcdTYzQTVcdTUzRTNcdTMwMDJcbiAqIEBwYXJhbSBvcHRpb25zIFx1ODlDMSBSZWdpc3Rlck1vY2tSb3V0ZXNPcHRpb25zXHUzMDAyXG4gKiBAcmV0dXJucyBcdTY1RTBcdUZGMDhcdThERUZcdTc1MzFcdTk2OEZcdTYzRDJcdTRFRjZcdTc1MUZcdTU0N0RcdTU0NjhcdTY3MUZcdTgxRUFcdTUyQThcdTZDRThcdTk1MDBcdUZGMDlcdTMwMDJcbiAqL1xuZXhwb3J0IGZ1bmN0aW9uIHJlZ2lzdGVyTW9ja1JvdXRlcyhvcHRpb25zOiBSZWdpc3Rlck1vY2tSb3V0ZXNPcHRpb25zKTogdm9pZCB7XG4gIGNvbnN0IHsgd2ViU2VydmVyLCBlZmZlY3QsIHByZWZpeCwgbW9jayB9ID0gb3B0aW9uc1xuXG4gIC8qKlxuICAgKiBcdThGRDRcdTU2REUgSlNPTiBcdTU0Q0RcdTVFOTRcdTMwMDJcbiAgICogQHBhcmFtIHJlcyBcdTU0Q0RcdTVFOTRcdTVCRjlcdThDNjFcdTMwMDJcbiAgICogQHBhcmFtIGNvZGUgSFRUUCBcdTcyQjZcdTYwMDFcdTc4MDFcdTMwMDJcbiAgICogQHBhcmFtIGJvZHkgXHU1NENEXHU1RTk0XHU0RjUzXHVGRjA4XHU4MUVBXHU1MkE4IEpTT04gXHU1RThGXHU1MjE3XHU1MzE2XHVGRjA5XHUzMDAyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxuICAgKi9cbiAgZnVuY3Rpb24gc2VuZChyZXM6IEh0dHBSZXNwb25zZSwgY29kZTogbnVtYmVyLCBib2R5OiB1bmtub3duKTogdm9pZCB7XG4gICAgdHJ5IHtcbiAgICAgIHJlcy5zdGF0dXNDb2RlID0gY29kZVxuICAgICAgcmVzLnNldEhlYWRlcj8uKCdjb250ZW50LXR5cGUnLCAnYXBwbGljYXRpb24vanNvbjsgY2hhcnNldD11dGYtOCcpXG4gICAgICByZXMuc2V0SGVhZGVyPy4oJ2NhY2hlLWNvbnRyb2wnLCAnbm8tc3RvcmUnKVxuICAgICAgcmVzLmVuZD8uKEpTT04uc3RyaW5naWZ5KGJvZHkpKVxuICAgIH0gY2F0Y2gge1xuICAgICAgLy8gXHU4RkRFXHU2M0E1XHU1REYyXHU3RUNGXHU2NUFEXHU0RTg2XHVGRjBDXHU1MTk5XHU0RTBEXHU4RkRCXHU1M0JCXHU1QzMxXHU3Qjk3XHU0RTg2XG4gICAgfVxuICB9XG5cbiAgLyoqXG4gICAqIFx1OEJGQlx1NUI4Q1x1NjU3NFx1NEUyQVx1OEJGN1x1NkM0Mlx1NEY1M1x1NUU3Nlx1ODlFM1x1Njc5MFx1NjIxMCBKU09OXHVGRjFCXHU4OUUzXHU2NzkwXHU1OTMxXHU4RDI1XHU3RUQ5XHU3QTdBXHU1QkY5XHU4QzYxXHUzMDAyXG4gICAqIEBwYXJhbSByZXEgXHU4QkY3XHU2QzQyXHU1QkY5XHU4QzYxXHUzMDAyXG4gICAqIEByZXR1cm5zIFx1ODlFM1x1Njc5MFx1N0VEM1x1Njc5Q1x1MzAwMlxuICAgKi9cbiAgYXN5bmMgZnVuY3Rpb24gcmVhZEJvZHkocmVxOiBIdHRwUmVxdWVzdCk6IFByb21pc2U8UmVjb3JkPHN0cmluZywgdW5rbm93bj4+IHtcbiAgICBsZXQgdGV4dCA9ICcnXG4gICAgdHJ5IHtcbiAgICAgIGZvciBhd2FpdCAoY29uc3QgY2h1bmsgb2YgcmVxKSB0ZXh0ICs9IHR5cGVvZiBjaHVuayA9PT0gJ3N0cmluZycgPyBjaHVuayA6IEJ1ZmZlci5mcm9tKGNodW5rKS50b1N0cmluZygndXRmOCcpXG4gICAgfSBjYXRjaCB7XG4gICAgICByZXR1cm4ge31cbiAgICB9XG4gICAgdHJ5IHtcbiAgICAgIGNvbnN0IHBhcnNlZCA9IEpTT04ucGFyc2UodGV4dCB8fCAne30nKSBhcyB1bmtub3duXG4gICAgICByZXR1cm4gcGFyc2VkICYmIHR5cGVvZiBwYXJzZWQgPT09ICdvYmplY3QnID8gKHBhcnNlZCBhcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPikgOiB7fVxuICAgIH0gY2F0Y2gge1xuICAgICAgcmV0dXJuIHt9XG4gICAgfVxuICB9XG5cbiAgLyoqXG4gICAqIFx1NjI2N1x1ODg0Q1x1NTkwNFx1NzQwNlx1NTFGRFx1NjU3MFx1NUU3Nlx1NjI4QVx1N0VEM1x1Njc5Q1x1NTE5OVx1NjIxMCBKU09OXHVGRjFCXHU1RjAyXHU1RTM4XHU0RTVGXHU1MzA1XHU2MjEwIDIwMCArIG9rOmZhbHNlXHVGRjA4XHU5NzYyXHU2NzdGXHU3RURGXHU0RTAwXHU1OTA0XHU3NDA2XHVGRjA5XHUzMDAyXG4gICAqIEBwYXJhbSByZXMgXHU1NENEXHU1RTk0XHU1QkY5XHU4QzYxXHUzMDAyXG4gICAqIEBwYXJhbSBoYW5kbGVyIFx1NTkwNFx1NzQwNlx1NTFGRFx1NjU3MFx1MzAwMlxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcbiAgICovXG4gIGFzeW5jIGZ1bmN0aW9uIGFuc3dlcihyZXM6IEh0dHBSZXNwb25zZSwgaGFuZGxlcjogKCkgPT4gdW5rbm93biB8IFByb21pc2U8dW5rbm93bj4pOiBQcm9taXNlPHZvaWQ+IHtcbiAgICB0cnkge1xuICAgICAgY29uc3QgcmVzdWx0ID0gYXdhaXQgaGFuZGxlcigpXG4gICAgICBpZiAocmVzdWx0ICE9PSB1bmRlZmluZWQpIHNlbmQocmVzLCAyMDAsIHJlc3VsdClcbiAgICB9IGNhdGNoIChlcnJvcikge1xuICAgICAgc2VuZChyZXMsIDIwMCwgeyBvazogZmFsc2UsIG1lc3NhZ2U6IHJlZGFjdCgoZXJyb3IgYXMgRXJyb3IpPy5tZXNzYWdlID8/IFN0cmluZyhlcnJvcikpIH0pXG4gICAgfVxuICB9XG5cbiAgLyoqXG4gICAqIFx1NkNFOFx1NTE4Q1x1NEUwMFx1Njc2MVx1N0NCRVx1Nzg2RVx1OERFRlx1NUY4NFx1NzY4NFx1NjNBNVx1NTNFM1x1RkYwQ1x1NjNEMlx1NEVGNlx1NTM3OFx1OEY3RFx1NjVGNlx1ODFFQVx1NTJBOFx1NjQ1OFx1NjM4OVx1MzAwMlxuICAgKiBAcGFyYW0gcGF0aCBcdTc2RjhcdTVCRjkgcHJlZml4IFx1NzY4NFx1OERFRlx1NUY4NFx1MzAwMlxuICAgKiBAcGFyYW0gaGFuZGxlciBcdTU5MDRcdTc0MDZcdTUxRkRcdTY1NzBcdTMwMDJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXG4gICAqL1xuICBmdW5jdGlvbiByb3V0ZShwYXRoOiBzdHJpbmcsIGhhbmRsZXI6IChyZXE6IEh0dHBSZXF1ZXN0KSA9PiB1bmtub3duIHwgUHJvbWlzZTx1bmtub3duPik6IHZvaWQge1xuICAgIGVmZmVjdChcbiAgICAgICgpID0+XG4gICAgICAgIHdlYlNlcnZlci5yZWdpc3Rlcih7XG4gICAgICAgICAga2luZDogJ2V4YWN0JyxcbiAgICAgICAgICBwYXRoOiBwcmVmaXggKyBwYXRoLFxuICAgICAgICAgIGhhbmRsZXI6IChyZXEsIHJlcykgPT4ge1xuICAgICAgICAgICAgdm9pZCBhbnN3ZXIocmVzLCAoKSA9PiBoYW5kbGVyKHJlcSkpXG4gICAgICAgICAgfSxcbiAgICAgICAgfSksXG4gICAgICBgbHVtYTogbW9jayBcdThERUZcdTc1MzEgJHtwYXRofWAsXG4gICAgKVxuICB9XG5cbiAgLy8gLS0tLS0tLS0tLSBcdTRGMUFcdThCRERcdTUyMTdcdTg4NjggLS0tLS0tLS0tLVxuXG4gIHJvdXRlKCcvbW9jay9jaGF0cycsICgpID0+ICh7IG9rOiB0cnVlLCBjaGF0czogbW9jay52aWV3cygpIH0pKVxuXG4gIC8vIC0tLS0tLS0tLS0gXHU2N0QwXHU0RTJBXHU0RjFBXHU4QkREXHU3Njg0XHU2RDg4XHU2MDZGIC0tLS0tLS0tLS1cbiAgLy8gd2ViU2VydmVyIFx1NTNFQVx1OEJBNCBleGFjdCAvIHByZWZpeCBcdTRFMjRcdTc5Q0RcdTUzMzlcdTkxNERcdUZGMENcdTYzMDlcdTUyNERcdTdGMDBcdTZDRThcdTUxOENcdTU0MEVcdTgxRUFcdTVERjFcdTRFQ0UgVVJMIFx1NUMzRVx1NkJCNVx1NTNENlx1NEYxQVx1OEJERCBpZFx1MzAwMlxuICBjb25zdCBmZWVkQmFzZSA9IHByZWZpeCArICcvbW9jay9mZWVkJ1xuICBlZmZlY3QoXG4gICAgKCkgPT5cbiAgICAgIHdlYlNlcnZlci5yZWdpc3Rlcih7XG4gICAgICAgIGtpbmQ6ICdwcmVmaXgnLFxuICAgICAgICBwYXRoOiBmZWVkQmFzZSxcbiAgICAgICAgaGFuZGxlcjogKHJlcSwgcmVzKSA9PiB7XG4gICAgICAgICAgdm9pZCBhbnN3ZXIocmVzLCAoKSA9PiB7XG4gICAgICAgICAgICBjb25zdCBwYXRoID0gKHJlcS51cmwgPz8gJy8nKS5zcGxpdCgnPycpWzBdID8/ICcnXG4gICAgICAgICAgICBpZiAoIXBhdGguc3RhcnRzV2l0aChgJHtmZWVkQmFzZX0vYCkpIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogJ1x1N0YzQVx1NUMxMVx1NEYxQVx1OEJERCBpZCcgfVxuICAgICAgICAgICAgY29uc3QgY2hhdElkID0gZGVjb2RlVVJJQ29tcG9uZW50KHBhdGguc2xpY2UoYCR7ZmVlZEJhc2V9L2AubGVuZ3RoKSlcbiAgICAgICAgICAgIGlmIChjaGF0SWQgPT09ICcnKSByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6ICdcdTdGM0FcdTVDMTFcdTRGMUFcdThCREQgaWQnIH1cbiAgICAgICAgICAgIGNvbnN0IG1lc3NhZ2VzID0gbW9jay5wcm92aWRlci5yZWFkTWVzc2FnZXMoY2hhdElkKVxuICAgICAgICAgICAgLy8gcmVhZE1lc3NhZ2VzIFx1NUJGOVx1NEUwRFx1NUI1OFx1NTcyOFx1NzY4NFx1NEYxQVx1OEJERFx1N0VEOVx1N0E3QVx1NjU3MFx1N0VDNFx1RkYxQlx1NzUyOCB2aWV3cyBcdTUzM0FcdTUyMDZcdTRFMDBcdTRFMEJcdTY2RjRcdTUzQ0JcdTU5N0RcbiAgICAgICAgICAgIGNvbnN0IGtub3duID0gbW9jay52aWV3cygpLnNvbWUoKHZpZXcpID0+IHZpZXcuY2hhdElkID09PSBjaGF0SWQpXG4gICAgICAgICAgICBpZiAoIWtub3duKSByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6IGBcdTRGMUFcdThCRERcdTRFMERcdTVCNThcdTU3MjhcdUZGMUEke2NoYXRJZH1gIH1cbiAgICAgICAgICAgIHJldHVybiB7IG9rOiB0cnVlLCBjaGF0SWQsIG1lc3NhZ2VzIH1cbiAgICAgICAgICB9KVxuICAgICAgICB9LFxuICAgICAgfSksXG4gICAgJ2x1bWE6IG1vY2sgXHU4REVGXHU3NTMxIC9tb2NrL2ZlZWQvOmNoYXRJZCcsXG4gIClcblxuICAvLyAtLS0tLS0tLS0tIFx1NEVFNVx1NjdEMFx1NEUyQVx1NEVCQVx1N0M3Qlx1OEVBQlx1NEVGRFx1NTNEMVx1NkQ4OFx1NjA2RiAtLS0tLS0tLS0tXG5cbiAgcm91dGUoJy9tb2NrL3NlbmQnLCBhc3luYyAocmVxKSA9PiB7XG4gICAgaWYgKChyZXEubWV0aG9kID8/ICdQT1NUJykudG9VcHBlckNhc2UoKSAhPT0gJ1BPU1QnKSByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6ICdcdThCRjdcdTc1MjggUE9TVCBcdTUzRDFcdTkwMDFcdTZEODhcdTYwNkYnIH1cbiAgICBjb25zdCBib2R5ID0gYXdhaXQgcmVhZEJvZHkocmVxKVxuICAgIGNvbnN0IGNoYXRJZCA9IHR5cGVvZiBib2R5LmNoYXRJZCA9PT0gJ3N0cmluZycgPyBib2R5LmNoYXRJZCA6ICcnXG4gICAgY29uc3Qgc2VuZGVyVWluID0gdHlwZW9mIGJvZHkuc2VuZGVyVWluID09PSAnc3RyaW5nJyA/IGJvZHkuc2VuZGVyVWluIDogJydcbiAgICBjb25zdCB0ZXh0ID0gdHlwZW9mIGJvZHkudGV4dCA9PT0gJ3N0cmluZycgPyBib2R5LnRleHQgOiAnJ1xuICAgIGlmIChjaGF0SWQgPT09ICcnIHx8IHNlbmRlclVpbiA9PT0gJycpIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogJ1x1N0YzQVx1NUMxMVx1NEYxQVx1OEJERFx1NjIxNlx1NTNEMVx1OTAwMVx1ODAwNScgfVxuICAgIGNvbnN0IHJlYyA9IG1vY2suc2VuZChjaGF0SWQsIHNlbmRlclVpbiwgdGV4dClcbiAgICBpZiAoIXJlYykgcmV0dXJuIHsgb2s6IGZhbHNlLCBtZXNzYWdlOiAnXHU0RjFBXHU4QkREXHU0RTBEXHU1QjU4XHU1NzI4XHVGRjBDXHU2MjE2XHU4QkU1XHU4RUFCXHU0RUZEXHU0RTBEXHU1NzI4XHU4RkQ5XHU0RTJBXHU0RjFBXHU4QkREXHU5MUNDJyB9XG4gICAgcmV0dXJuIHsgb2s6IHRydWUsIG1pZDogcmVjLm1pZCB9XG4gIH0pXG5cbiAgLy8gLS0tLS0tLS0tLSBcdTkxQ0RcdTdGNkVcdTZBMjFcdTYyREYgLS0tLS0tLS0tLVxuXG4gIHJvdXRlKCcvbW9jay9yZXNldCcsIChyZXEpID0+IHtcbiAgICBpZiAoKHJlcS5tZXRob2QgPz8gJ1BPU1QnKS50b1VwcGVyQ2FzZSgpICE9PSAnUE9TVCcpIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogJ1x1OEJGN1x1NzUyOCBQT1NUIFx1OTFDRFx1N0Y2RVx1NkEyMVx1NjJERicgfVxuICAgIG1vY2sucmVzZXQoKVxuICAgIHJldHVybiB7IG9rOiB0cnVlIH1cbiAgfSlcbn1cbiIsICIvLyBMdW1hIFx1MDBCNyBtb2NrLXFxIFx1NTUyRlx1NEUwMFx1NUJGOVx1NTkxNlx1NTE2NVx1NTNFM1x1RkYxQVx1NTE4NVx1NUI1OFx1NjAwMVx1NkEyMVx1NjJERiBRUVx1RkYwQ1x1NEY5Qlx1MzAwQ2FnZW50IFx1OEMwM1x1OEJENVx1MzAwRFx1OTc2Mlx1Njc3Rlx1NzJFQ1x1N0FDQlx1OEREMVx1OTAxQSBhZ2VudFx1MzAwMlxuLy9cbi8vIFx1NEUwRFx1OEZERSBTbm93THVtYVx1MzAwMVx1NEUwRFx1NTE5OSBxcS1tc2ctc3RvcmUgXHU3Njg0IGZlZWRcdUZGMENcdTkxQ0RcdTU0MkZcdTUzNzNcdTkxQ0RcdTdGNkVcdUZGMUJcbi8vIFx1NEVBN1x1NTFGQVx1NzY4NFx1NkQ4OFx1NjA2Rlx1NUY2Mlx1NzJCNlx1NEUwRVx1NzcxRlx1NUI5RSBmZWVkIFx1OEJCMFx1NUY1NVx1RkYwOEZlZWRSZWNvcmRcdUZGMDlcdTVCOENcdTUxNjhcdTRFMDBcdTgxRjRcdTMwMDJcbi8vIGFnZW50LWxvb3AgXHU3Njg0XHU2M0E1XHU1MTY1XHU3MEI5XHU2NjJGIHNldEFnZW50XHVGRjFBXHU5NzYyXHU2NzdGXHU0RTBBXHU2NzA5XHU0RUJBXHU1M0QxXHU2RDg4XHU2MDZGIFx1MjE5MiBcdThGRDlcdTkxQ0NcdTU2REVcdThDMDMgXHUyMTkyIFx1NUMwNlx1Njc2NVx1NEVBNFx1N0VEOSByb3V0ZXJcdTMwMDJcbi8vIFx1NzZFRVx1NUY1NVx1NTkxNlx1OTBFOFx1RkYwOGhvc3QudHNcdUZGMDlcdTUzRUFcdTUxNDFcdThCQjhcdTRFQ0VcdTY3MkNcdTY1ODdcdTRFRjZcdTVCRkNcdTUxNjVcdUZGMENcdTUxODVcdTkwRThcdTVCOUVcdTczQjBcdTUzRUZcdTgxRUFcdTc1MzFcdTkxQ0RcdTY3ODRcdTMwMDJcblxuaW1wb3J0IHR5cGUgeyBGZWVkUmVjb3JkIH0gZnJvbSAnLi4vcXEtbXNnLXN0b3JlL2luZGV4LmpzJ1xuaW1wb3J0IHR5cGUgeyBDaGF0UHJvdmlkZXIsIENvbnRhY3QsIFNlbmRUYXJnZXQgfSBmcm9tICcuLi9xcS1hZ2VudC1sb29wL3BvcnRzLmpzJ1xuaW1wb3J0IHsgQk9ULCBDSEFUUywgTUFTVEVSLCBhY3RvckJ5VWluLCBjaGF0QnlJZCwgY3JlYXRlTW9ja1N0YXRlIH0gZnJvbSAnLi9zdGF0ZS5qcydcbmltcG9ydCB0eXBlIHsgQWN0b3IsIE1vY2tTdGF0ZSB9IGZyb20gJy4vc3RhdGUuanMnXG5cbi8vIFx1NzZFRVx1NUY1NVx1NTkxNlx1OTBFOFx1RkYwOGhvc3QudHNcdUZGMDlcdTUzRUFcdTRFQ0VcdThGRDlcdTkxQ0NcdTVCRkNcdTUxNjVcdUZGMUFcdThGRDBcdTg4NENcdTY1RjZcdTVERTVcdTUzODIgKyBIVFRQIFx1OERFRlx1NzUzMVx1NkNFOFx1NTE4Q1x1MzAwMlxuZXhwb3J0IHsgcmVnaXN0ZXJNb2NrUm91dGVzIH0gZnJvbSAnLi9yb3V0ZXMuanMnXG5leHBvcnQgdHlwZSB7IFJlZ2lzdGVyTW9ja1JvdXRlc09wdGlvbnMgfSBmcm9tICcuL3JvdXRlcy5qcydcblxuLyoqIFx1OTc2Mlx1Njc3Rlx1NEUwQVx1NEUwMFx1NEUyQVx1NEYxQVx1OEJERFx1NzY4NFx1ODlDNlx1NTZGRVx1RkYxQVx1NEYxQVx1OEJERFx1OEQ0NFx1NjU5OSArIFx1NTNFRlx1NjI2RVx1NkYxNFx1NzY4NFx1NTNEMVx1OTAwMVx1ODAwNSArIFx1NkQ4OFx1NjA2Rlx1Njk4Mlx1NTFCNVx1MzAwMiAqL1xuZXhwb3J0IGludGVyZmFjZSBNb2NrQ2hhdFZpZXcge1xuICBjaGF0SWQ6IHN0cmluZ1xuICBraW5kOiAnZ3JvdXAnIHwgJ3ByaXZhdGUnXG4gIG5hbWU6IHN0cmluZ1xuICAvKiogbWFzdGVyIFx1NjYyRlx1NTQyNlx1NTcyOFx1OEZEOVx1NEUyQVx1NEYxQVx1OEJERFx1OTFDQ1x1MzAwMiAqL1xuICBvd25lckluOiBib29sZWFuXG4gIC8qKiBcdTdGQTRcdTYyMTBcdTU0NThcdTY1NzBcdUZGMDhcdTU0MkJcdTY3M0FcdTU2NjhcdTRFQkFcdUZGMDlcdUZGMUJcdTc5QzFcdTgwNEFcdTRFM0EgMlx1RkYwOFx1NUJGOVx1NjVCOSArIFx1NjczQVx1NTY2OFx1NEVCQVx1RkYwOVx1MzAwMiAqL1xuICBtZW1iZXJDb3VudDogbnVtYmVyXG4gIC8qKiBcdTk3NjJcdTY3N0ZcdTRFMEFcdTUzRUZcdTYyNkVcdTZGMTRcdTc2ODRcdTUzRDFcdTkwMDFcdTgwMDVcdUZGMDhcdTRFQkFcdTdDN0JcdTYyMTBcdTU0NThcdUZGMUJcdTRFM0JcdTRFQkFcdTc5QzFcdTgwNEFcdTVDMzFcdTY2MkZcdTRFM0JcdTRFQkFcdTgxRUFcdTVERjFcdUZGMDlcdTMwMDIgKi9cbiAgc2VuZGVyczogeyB1aW46IHN0cmluZzsgbmljazogc3RyaW5nIH1bXVxuICAvKiogXHU1REYyXHU3RDJGXHU3OUVGXHU3Njg0XHU2RDg4XHU2MDZGXHU2NzYxXHU2NTcwXHUzMDAyICovXG4gIGNvdW50OiBudW1iZXJcbiAgLyoqIFx1NjcwMFx1OEZEMVx1NEUwMFx1Njc2MVx1NkQ4OFx1NjA2Rlx1RkYxQlx1NEYxQVx1OEJERFx1OEZEOFx1NkNBMVx1NkQ4OFx1NjA2Rlx1NjVGNlx1NEUzQSBudWxsXHUzMDAyICovXG4gIGxhc3Q6IHsgbmljazogc3RyaW5nOyB0ZXh0OiBzdHJpbmc7IGF0OiBudW1iZXIgfSB8IG51bGxcbn1cblxuLyoqIG1vY2stcXEgXHU4RkQwXHU4ODRDXHU2NUY2XHVGRjFBXHU4REVGXHU3NTMxXHU1QzQyXHVGRjA4bW9jay9yb3V0ZXMudHNcdUZGMDlcdTRFMEVcdTVDMDZcdTY3NjVcdTc2ODQgYWdlbnQtbG9vcCBcdTkwRkRcdTUzRUFcdThCQTRcdThGRDlcdTRFMDBcdTRFMkFcdTVCRjlcdThDNjFcdTMwMDIgKi9cbmV4cG9ydCBpbnRlcmZhY2UgTW9ja1FRIHtcbiAgLyoqIENoYXRQcm92aWRlciBcdTVCOUVcdTczQjBcdUZGMUFhZ2VudC1sb29wIFx1NjJGRlx1NTIzMFx1NUI4M1x1NUMzMVx1ODBGRFx1NjI4QSBtb2NrIFx1NEUxNlx1NzU0Q1x1NUY1M1x1NzcxRiBRUSBcdTc1MjhcdTMwMDIgKi9cbiAgcHJvdmlkZXI6IENoYXRQcm92aWRlclxuICAvKiogXHU1MTY4XHU5MEU4XHU0RjFBXHU4QkREXHU3Njg0XHU4OUM2XHU1NkZFXHVGRjA4XHU5NzYyXHU2NzdGXHU1REU2XHU0RkE3XHU1MjE3XHU4ODY4XHVGRjA5XHUzMDAyICovXG4gIHZpZXdzKCk6IE1vY2tDaGF0Vmlld1tdXG4gIC8qKiBcdTRFRTVcdTY3RDBcdTRFMkFcdTRFQkFcdTdDN0JcdThFQUJcdTRFRkRcdTUzRDFcdTZEODhcdTYwNkZcdUZGMDhcdTk3NjJcdTY3N0ZcdTUzRDFcdTkwMDFcdTY4NDZcdTUxNjVcdTUzRTNcdUZGMDlcdUZGMUJcdThGRDRcdTU2REVcdTg0M0RcdTVFOTNcdTc2ODRcdTZEODhcdTYwNkZcdUZGMENcdTk3NUVcdTZDRDVcdThGRDRcdTU2REUgbnVsbFx1MzAwMiAqL1xuICBzZW5kKGNoYXRJZDogc3RyaW5nLCBzZW5kZXJVaW46IHN0cmluZywgdGV4dDogc3RyaW5nKTogRmVlZFJlY29yZCB8IG51bGxcbiAgLyoqIFx1NkUwNVx1N0E3QVx1NTE2OFx1OTBFOFx1NkQ4OFx1NjA2Rlx1RkYwOFx1OTc2Mlx1Njc3Rlx1MzAwQ1x1OTFDRFx1N0Y2RVx1NkEyMVx1NjJERlx1MzAwRFx1NjMwOVx1OTRBRVx1RkYwOVx1MzAwMiAqL1xuICByZXNldCgpOiB2b2lkXG4gIC8qKlxuICAgKiBcdThCQkVcdTdGNkUgYWdlbnQgXHU2RDg4XHU2MDZGXHU1OTA0XHU3NDA2XHU1NjY4XHVGRjFBXHU0RUJBXHU3QzdCXHU2RDg4XHU2MDZGXHU4NDNEXHU1RTkzXHU1NDBFXHU1NkRFXHU4QzAzXHUzMDAyXG4gICAqIFx1NzcxRlx1NUI5RVx1N0Y1MVx1NTE3M1x1NEYxQVx1Nzg2Q1x1OEZDN1x1NkVFNFx1NjczQVx1NTY2OFx1NEVCQVx1ODFFQVx1NTNEMVx1NkQ4OFx1NjA2Rlx1RkYwQ1x1OEZEOVx1OTFDQ1x1NEZERFx1NjMwMVx1NTQwQ1x1NTNFM1x1NUY4NFx1RkYxQWJvdCBcdTc2ODQgc2VuZE1lc3NhZ2UgXHU0RTBEXHU4OUU2XHU1M0QxXHUzMDAyXG4gICAqL1xuICBzZXRBZ2VudChoYW5kbGVyOiAoKHJlYzogRmVlZFJlY29yZCkgPT4gdm9pZCkgfCBudWxsKTogdm9pZFxufVxuXG4vKipcbiAqIFx1NUVGQVx1NEUwMFx1NEUyQVx1NkEyMVx1NjJERiBRUSBcdThGRDBcdTg4NENcdTY1RjZcdTMwMDJcbiAqIEBwYXJhbSBub3cgXHU1M0Q2XHU1RjUzXHU1MjREXHU2NUY2XHU1MjNCXHVGRjA4bXNcdUZGMDlcdUZGMUJcdTZENEJcdThCRDVcdTZDRThcdTUxNjVcdTUwNDdcdTY1RjZcdTk0OUZcdTc1MjhcdUZGMENcdTlFRDhcdThCQTQgRGF0ZS5ub3dcdTMwMDJcbiAqIEByZXR1cm5zIFx1OEZEMFx1ODg0Q1x1NjVGNlx1NUJGOVx1OEM2MVx1MzAwMlxuICovXG5leHBvcnQgZnVuY3Rpb24gY3JlYXRlTW9ja1FRKG5vdzogKCkgPT4gbnVtYmVyID0gRGF0ZS5ub3cpOiBNb2NrUVEge1xuICBjb25zdCBzdGF0ZTogTW9ja1N0YXRlID0gY3JlYXRlTW9ja1N0YXRlKG5vdylcbiAgLyoqIGFnZW50IFx1NkQ4OFx1NjA2Rlx1NTkwNFx1NzQwNlx1NTY2OFx1RkYwOHNldEFnZW50IFx1OEJCRVx1N0Y2RVx1RkYwOVx1RkYxQlx1OTc2Mlx1Njc3Rlx1NkQ4OFx1NjA2Rlx1ODQzRFx1NUU5M1x1NTQwRVx1NTZERVx1OEMwM1x1MzAwMiAqL1xuICBsZXQgYWdlbnQ6ICgocmVjOiBGZWVkUmVjb3JkKSA9PiB2b2lkKSB8IG51bGwgPSBudWxsXG4gIC8qKiBwcm92aWRlci5vbk1lc3NhZ2UgXHU3Njg0XHU4QkEyXHU5NjA1XHU4MDA1XHVGRjFCXHU0RTBFIGFnZW50IFx1NEUwMFx1NUU3Nlx1NTcyOFx1NEVCQVx1N0M3Qlx1NkQ4OFx1NjA2Rlx1ODQzRFx1NUU5M1x1NTQwRVx1NjUzNlx1NTIzMFx1NTZERVx1OEMwM1x1MzAwMiAqL1xuICBjb25zdCBzdWJzY3JpYmVycyA9IG5ldyBTZXQ8KHJlYzogRmVlZFJlY29yZCkgPT4gdm9pZD4oKVxuXG4gIC8qKlxuICAgKiBcdTkwMUFcdTc3RTVcdTUxNjhcdTkwRThcdThCQTJcdTk2MDVcdTgwMDVcdUZGMDhhZ2VudCArIG9uTWVzc2FnZSBcdTc2ODRcdThCQTJcdTk2MDVcdTgwMDVcdUZGMDlcdUZGMUJcdTUzRUFcdTVCRjlcdTRFQkFcdTdDN0JcdTZEODhcdTYwNkZcdThDMDNcdTc1MjhcdTMwMDJcbiAgICogQHBhcmFtIHJlYyBcdTUyMUFcdTg0M0RcdTVFOTNcdTc2ODRcdTZEODhcdTYwNkZcdTMwMDJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXG4gICAqL1xuICBmdW5jdGlvbiBlbWl0KHJlYzogRmVlZFJlY29yZCk6IHZvaWQge1xuICAgIGFnZW50Py4ocmVjKVxuICAgIGZvciAoY29uc3QgaGFuZGxlciBvZiBzdWJzY3JpYmVycykgaGFuZGxlcihyZWMpXG4gIH1cblxuICAvKipcbiAgICogXHU1RUZBXHU0RTAwXHU0RTJBXHU0RjFBXHU4QkREXHU3Njg0XHU4OUM2XHU1NkZFXHUzMDAyXG4gICAqIEBwYXJhbSBjaGF0SWQgXHU0RjFBXHU4QkREIGlkXHUzMDAyXG4gICAqIEBwYXJhbSBtZXNzYWdlcyBcdThCRTVcdTRGMUFcdThCRERcdTVGNTNcdTUyNERcdTZEODhcdTYwNkZcdTMwMDJcbiAgICogQHJldHVybnMgXHU4OUM2XHU1NkZFXHU1QkY5XHU4QzYxXHUzMDAyXG4gICAqL1xuICBmdW5jdGlvbiB2aWV3T2YoY2hhdElkOiBzdHJpbmcsIG1lc3NhZ2VzOiBGZWVkUmVjb3JkW10pOiBNb2NrQ2hhdFZpZXcge1xuICAgIGNvbnN0IGNoYXQgPSBjaGF0QnlJZChjaGF0SWQpXG4gICAgaWYgKCFjaGF0KSB0aHJvdyBuZXcgRXJyb3IoYFx1NEYxQVx1OEJERCBpZCBcdTRFMERcdTU0MDhcdTZDRDVcdUZGMUEke2NoYXRJZH1gKVxuICAgIGNvbnN0IHNlbmRlcnM6IHsgdWluOiBzdHJpbmc7IG5pY2s6IHN0cmluZyB9W10gPSBbXVxuICAgIGZvciAoY29uc3QgdWluIG9mIGNoYXQuYWN0b3JzKSB7XG4gICAgICBjb25zdCBhY3RvciA9IGFjdG9yQnlVaW4odWluKVxuICAgICAgaWYgKGFjdG9yKSBzZW5kZXJzLnB1c2goeyB1aW46IGFjdG9yLnVpbiwgbmljazogYWN0b3IubmljayB9KVxuICAgIH1cbiAgICBjb25zdCBsYXN0UmVjID0gbWVzc2FnZXMubGVuZ3RoID4gMCA/IG1lc3NhZ2VzW21lc3NhZ2VzLmxlbmd0aCAtIDFdIDogdW5kZWZpbmVkXG4gICAgcmV0dXJuIHtcbiAgICAgIGNoYXRJZCxcbiAgICAgIGtpbmQ6IGNoYXQua2luZCxcbiAgICAgIG5hbWU6IGNoYXQubmFtZSxcbiAgICAgIG93bmVySW46IGNoYXQuYWN0b3JzLmluY2x1ZGVzKE1BU1RFUi51aW4pLFxuICAgICAgbWVtYmVyQ291bnQ6IGNoYXQuYWN0b3JzLmxlbmd0aCArIDEsXG4gICAgICBzZW5kZXJzLFxuICAgICAgY291bnQ6IG1lc3NhZ2VzLmxlbmd0aCxcbiAgICAgIGxhc3Q6IGxhc3RSZWMgPyB7IG5pY2s6IGxhc3RSZWMubmljaywgdGV4dDogbGFzdFJlYy50ZXh0LCBhdDogbGFzdFJlYy5hdCB9IDogbnVsbCxcbiAgICB9XG4gIH1cblxuICAvKipcbiAgICogXHU1RUZBXHU0RTAwXHU0RTJBXHU0RjFBXHU4QkREXHU3Njg0IENvbnRhY3RcdUZGMDhwcm92aWRlciBcdTc2ODQgbGlzdENvbnRhY3RzIC8gbGlzdE1lbWJlcnMgXHU3NTI4XHVGRjA5XHUzMDAyXG4gICAqIEBwYXJhbSBjaGF0IFx1NEYxQVx1OEJERFx1NUI5QVx1NEU0OVx1MzAwMlxuICAgKiBAcmV0dXJucyBcdTgwNTRcdTdDRkJcdTRFQkFcdTYzQ0ZcdThGRjBcdTMwMDJcbiAgICovXG4gIGZ1bmN0aW9uIGNvbnRhY3RPZihjaGF0OiB7IGNoYXRJZDogc3RyaW5nOyBraW5kOiAnZ3JvdXAnIHwgJ3ByaXZhdGUnOyBuYW1lOiBzdHJpbmc7IGFjdG9yczogc3RyaW5nW10gfSk6IENvbnRhY3Qge1xuICAgIHJldHVybiB7XG4gICAgICBraW5kOiBjaGF0LmtpbmQsXG4gICAgICBjaGF0SWQ6IGNoYXQuY2hhdElkLFxuICAgICAgbmFtZTogY2hhdC5uYW1lLFxuICAgICAgdWluOiBjaGF0LmtpbmQgPT09ICdwcml2YXRlJyA/IChjaGF0LmFjdG9yc1swXSA/PyAnJykgOiBudWxsLFxuICAgICAgbWVtYmVyQ291bnQ6IGNoYXQua2luZCA9PT0gJ2dyb3VwJyA/IGNoYXQuYWN0b3JzLmxlbmd0aCArIDEgOiBudWxsLFxuICAgICAgb3duZXJJbjogY2hhdC5hY3RvcnMuaW5jbHVkZXMoTUFTVEVSLnVpbiksXG4gICAgfVxuICB9XG5cbiAgY29uc3QgcHJvdmlkZXI6IENoYXRQcm92aWRlciA9IHtcbiAgICBzZWxmVWluOiBCT1QudWluLFxuICAgIG93bmVyVWluOiBNQVNURVIudWluLFxuICAgIGFzeW5jIHNlbmRNZXNzYWdlKHRhcmdldDogU2VuZFRhcmdldCwgdGV4dDogc3RyaW5nKSB7XG4gICAgICAvLyBcdTY3M0FcdTU2NjhcdTRFQkFcdTg5QzZcdTg5RDJcdTUzRDFcdTZEODhcdTYwNkZcdUZGMUFcdTg0M0RcdTVFOTNcdTRGNDZcdTRFMERcdTg5RTZcdTUzRDEgYWdlbnRcdUZGMDhcdTRFMEVcdTc3MUZcdTVCOUVcdTdGNTFcdTUxNzNcdThGQzdcdTZFRTRcdTgxRUFcdTUzRDFcdTZEODhcdTYwNkZcdTU0MENcdTUzRTNcdTVGODRcdUZGMDlcbiAgICAgIGNvbnN0IHJlYyA9IHN0YXRlLmFwcGVuZCh0YXJnZXQuY2hhdElkLCBCT1QudWluLCB0ZXh0KVxuICAgICAgcmV0dXJuIHJlYyA/IHsgb2s6IHRydWUsIG1pZDogcmVjLm1pZCB9IDogeyBvazogZmFsc2UsIG1pZDogbnVsbCB9XG4gICAgfSxcbiAgICBvbk1lc3NhZ2UoaGFuZGxlcjogKHJlYzogRmVlZFJlY29yZCkgPT4gdm9pZCkge1xuICAgICAgc3Vic2NyaWJlcnMuYWRkKGhhbmRsZXIpXG4gICAgICByZXR1cm4gKCkgPT4ge1xuICAgICAgICBzdWJzY3JpYmVycy5kZWxldGUoaGFuZGxlcilcbiAgICAgIH1cbiAgICB9LFxuICAgIGxpc3RDb250YWN0cygpIHtcbiAgICAgIHJldHVybiBDSEFUUy5tYXAoKGNoYXQpID0+IGNvbnRhY3RPZihjaGF0KSlcbiAgICB9LFxuICAgIGxpc3RNZW1iZXJzKGNoYXRJZDogc3RyaW5nKSB7XG4gICAgICBjb25zdCBjaGF0ID0gY2hhdEJ5SWQoY2hhdElkKVxuICAgICAgaWYgKCFjaGF0IHx8IGNoYXQua2luZCAhPT0gJ2dyb3VwJykgcmV0dXJuIG51bGxcbiAgICAgIHJldHVybiBjaGF0LmFjdG9yc1xuICAgICAgICAubWFwKCh1aW4pID0+IGFjdG9yQnlVaW4odWluKSlcbiAgICAgICAgLmZpbHRlcigoYWN0b3IpOiBhY3RvciBpcyBBY3RvciA9PiBhY3RvciAhPT0gbnVsbClcbiAgICAgICAgLm1hcCgoYWN0b3IpID0+ICh7XG4gICAgICAgICAga2luZDogJ3ByaXZhdGUnIGFzIGNvbnN0LFxuICAgICAgICAgIGNoYXRJZDogYHByaXZhdGU6JHthY3Rvci51aW59YCxcbiAgICAgICAgICBuYW1lOiBhY3Rvci5uaWNrLFxuICAgICAgICAgIHVpbjogYWN0b3IudWluLFxuICAgICAgICAgIG1lbWJlckNvdW50OiBudWxsLFxuICAgICAgICAgIG93bmVySW46IGFjdG9yLnVpbiA9PT0gJzEwMDAwJyxcbiAgICAgICAgfSkpXG4gICAgfSxcbiAgICByZWFkTWVzc2FnZXMoY2hhdElkOiBzdHJpbmcsIGxpbWl0PzogbnVtYmVyKSB7XG4gICAgICByZXR1cm4gc3RhdGUucmVhZChjaGF0SWQsIGxpbWl0KSA/PyBbXVxuICAgIH0sXG4gIH1cblxuICByZXR1cm4ge1xuICAgIHByb3ZpZGVyLFxuICAgIHZpZXdzKCkge1xuICAgICAgcmV0dXJuIENIQVRTLm1hcCgoY2hhdCkgPT4gdmlld09mKGNoYXQuY2hhdElkLCBzdGF0ZS5yZWFkKGNoYXQuY2hhdElkKSA/PyBbXSkpXG4gICAgfSxcbiAgICBzZW5kKGNoYXRJZCwgc2VuZGVyVWluLCB0ZXh0KSB7XG4gICAgICBjb25zdCByZWMgPSBzdGF0ZS5hcHBlbmQoY2hhdElkLCBzZW5kZXJVaW4sIHRleHQpXG4gICAgICBpZiAocmVjKSBlbWl0KHJlYylcbiAgICAgIHJldHVybiByZWNcbiAgICB9LFxuICAgIHJlc2V0KCkge1xuICAgICAgc3RhdGUucmVzZXQoKVxuICAgIH0sXG4gICAgc2V0QWdlbnQoaGFuZGxlcikge1xuICAgICAgYWdlbnQgPSBoYW5kbGVyXG4gICAgfSxcbiAgfVxufVxuIiwgIi8vIEx1bWEgXHUwMEI3IE9uZUJvdCBcdTRFOEJcdTRFRjZcdTYzQTVcdTUxNjVcdUZGMDhcdTUyMDZcdTZCNjVcdTVCOUVcdTczQjBcdTY1QjlcdTY4NDhcdTdCMkMgMCBcdTZCNjVcdUZGMDlcdUZGMUFcdThGREUgU25vd0x1bWEgXHU3Njg0XHU2QjYzXHU1NDExIFdTXHVGRjBDXHU2NTM2XHU1MTY4XHU5MUNGXHU0RThCXHU0RUY2XHUzMDAyXHJcbi8vXHJcbi8vIFx1ODA0Q1x1OEQyM1x1NTIzQlx1NjEwRlx1NjUzNlx1N0E4NFx1RkYxQVxyXG4vLyAgIC0gXHU1M0VBXHU4RDFGXHU4RDIzXHUzMDBDXHU4RkRFXHU2M0E1IFx1MjE5MiBcdTY1MzZcdTRFOEJcdTRFRjYgXHUyMTkyIFx1NTZERVx1OEMwMyBvbkV2ZW50XHUzMDBEXHVGRjBDXHU0RTBEXHU4OUUzXHU2NzkwXHUzMDAxXHU0RTBEXHU4RkM3XHU2RUU0XHUzMDAxXHU0RTBEXHU4NDNEXHU3NkQ4XHVGRjA4XHU5MEEzXHU2NjJGIHFxLW1zZy1zdG9yZS9pbmdyZXNzLnRzIFx1NzY4NFx1NEU4Qlx1RkYwOVx1RkYxQlxyXG4vLyAgIC0gXHU2NUFEXHU3RUJGXHU4MUVBXHU1MkE4XHU5MUNEXHU4RkRFXHVGRjFBXHU2MzA3XHU2NTcwXHU5MDAwXHU5MDdGXHVGRjA4XHU5RUQ4XHU4QkE0IDVzIFx1OEQ3N1x1NkI2NVx1MzAwMTYwcyBcdTVDMDFcdTk4NzZcdUZGMDlcdUZGMENcdTZCQ0ZcdTZCMjFcdTVDMURcdThCRDVcdTkwRkRcdTczQjBcdThCRkIgZW5kcG9pbnRcdUZGMENcclxuLy8gICAgIFx1OTc2Mlx1Njc3Rlx1OTFDQ1x1NjUzOVx1NEU4NiBTbm93THVtYSBcdTc2RUVcdTVGNTUgLyBcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdUZGMENcdTRFMEJcdTRFMDBcdThGNkVcdTgxRUFcdTUyQThcdTc1MUZcdTY1NDhcdUZGMUJcclxuLy8gICAtIFx1MzAwQ1x1NjZGRVx1N0VDRlx1OEZERVx1NEUwQVx1OEZDNyBcdTIxOTIgXHU2Mzg5XHU3RUJGIFx1MjE5MiBcdTUxOERcdThGREVcdTRFMEFcdTMwMERcdTg5QzZcdTRFM0FcdTY1QURcdTdFQkZcdTdBOTdcdTUzRTNcdUZGMENcdTU2REVcdThDMDMgb25SZWNvbm5lY3QoeyBmcm9tLCB0byB9KVx1RkYwQ1xyXG4vLyAgICAgXHU3NTMxXHU4OEM1XHU5MTREXHU1QzQyXHU4QkIwXHU3RjNBXHU1M0UzXHU1RTc2XHU2MzkyIHJlY29ubmVjdCBcdTU2REVcdTg4NjVcdUZGMDhcdThGREVcdTYzQTVcdTVDNDJcdTgxRUFcdTVERjFcdTRFMERcdTc3RTVcdTkwNTMgZmVlZCBcdTRFMEVcdTU2REVcdTg4NjVcdUZGMDlcdUZGMUJcclxuLy8gICAtIFx1NzY3Qlx1NUY1NVx1NTNGN1x1NjgzOFx1NUJGOVx1RkYxQVx1NEU4Qlx1NEVGNiBzZWxmX2lkIFx1NEUwRVx1NjcxRlx1NjcxQlx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1NEUwRFx1N0IyNlx1NjVGNlx1NEUyMlx1NUYwM1x1OEJFNVx1NEU4Qlx1NEVGNlx1NUU3Nlx1NjVBRFx1NUYwMFx1RkYwQ1xyXG4vLyAgICAgXHU2MzA5XHU2NzAwXHU5NTdGXHU5MDAwXHU5MDdGXHU5MUNEXHU4QkQ1XHUyMDE0XHUyMDE0XHU0RTNCXHU0RUJBXHU2MzYyXHU1NkRFXHU2QjYzXHU3ODZFXHU3Njg0XHU3NjdCXHU1RjU1XHU1M0Y3XHU1NDBFXHU4MEZEXHU4MUVBXHU2MTA4XHVGRjFCXHJcbi8vICAgLSBvblJlYWR5IC8gb25SZWNvbm5lY3QgXHU5MEZEXHU0RUU1XHUzMDBDXHU3NjdCXHU1RjU1XHU1M0Y3XHU2ODM4XHU1QkY5XHU5MDFBXHU4RkM3XHUzMDBEXHU0RTNBXHU1MjREXHU2M0QwXHVGRjA4XHU5MTREXHU0RTg2IGV4cGVjdFVpbiBcdTY1RjZcdTRFRTVcdTdCMkNcdTRFMDBcdTY3NjFcclxuLy8gICAgIHNlbGZfaWQgXHU1QkY5XHU1Rjk3XHU0RTBBXHU3Njg0XHU0RThCXHU0RUY2XHU0RTNBXHU1MUM2XHVGRjA5XHVGRjFBXHU4RkRFXHU3Njg0XHU0RTBEXHU2NjJGXHU1MkE5XHU2MjRCXHU4MUVBXHU1REYxXHU3Njg0XHU1M0Y3XHVGRjBDXHU0RTBBXHU1QzQyXHU3RUREXHU0RTBEXHU2MzZFXHU2QjY0XHU2MkM5XHU1Mzg2XHU1M0YyXHVGRjA4XHU4ODRDXHU0RTNBXHU4ODY4IFMtMDFcdUZGMDlcdUZGMUJcclxuLy8gICAtIHRva2VuIFx1OEQ3MCBVUkwgXHU2N0U1XHU4QkUyXHU1M0MyXHU2NTcwIGFjY2Vzc190b2tlblx1RkYxQU5vZGUgXHU4MUVBXHU1RTI2XHU3Njg0IFdlYlNvY2tldCBcdTRFMERcdTY1MkZcdTYzMDFcdTgxRUFcdTVCOUFcdTRFNDlcdThCRjdcdTZDNDJcdTU5MzRcdUZGMENcclxuLy8gICAgIE9uZUJvdCB2MTEgXHU1MTQxXHU4QkI4XHU2N0U1XHU4QkUyXHU1M0MyXHU2NTcwXHU5Mjc0XHU2NzQzXHUzMDAyXHJcbi8vXHJcbi8vIFx1NkNBMVx1OTE0RCBXUyBcdTU3MzBcdTU3NDBcdTY1RjZcdTRFMERcdTY2MkZcdTk1MTlcdThCRUZcdUZGMUFcdThCQjBcdTRFMDBcdTY3NjFcdTU0NEFcdThCNjZcdTU0MEVcdTVCOUFcdTY3MUZcdTkxQ0RcdTYzQTJcdUZGMDhcdTc1MjhcdTYyMzdcdTY1MzlcdTU5N0QgU25vd0x1bWEgXHU5MTREXHU3RjZFXHU1MzczXHU4MUVBXHU1MkE4XHU2M0E1XHU0RTBBXHVGRjA5XHUzMDAyXHJcblxyXG5pbXBvcnQgdHlwZSB7IExvZ1NpbmsgfSBmcm9tICcuLi9jb3JlL2xvZ2dlci5qcydcclxuaW1wb3J0IHR5cGUgeyBPbmVib3RFdmVudCB9IGZyb20gJy4vdHlwZXMuanMnXHJcblxyXG4vKiogXHU2RDRGXHU4OUM4XHU1NjY4XHU1RjBGIFdlYlNvY2tldCBcdTc2ODRcdTY3MDBcdTVDMEZcdTVGNjJcdTYwMDFcdUZGMDhOb2RlIFx1MjI2NSAyMiBcdTgxRUFcdTVFMjZcdUZGMENcdThGRDlcdTkxQ0NcdTUzRUFcdTc1MjhcdTUyMzBcdThGRDlcdTUxRTBcdTRFMkFcdTYyMTBcdTU0NThcdUZGMDlcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBSYXdTb2NrZXQge1xyXG4gIGNsb3NlKGNvZGU/OiBudW1iZXIsIHJlYXNvbj86IHN0cmluZyk6IHZvaWRcclxuICBhZGRFdmVudExpc3RlbmVyKHR5cGU6IHN0cmluZywgbGlzdGVuZXI6IChldmVudDogeyBkYXRhPzogdW5rbm93biB9KSA9PiB2b2lkKTogdm9pZFxyXG59XHJcblxyXG4vKiogXHU5MDIwXHU0RTAwXHU2NzYxXHU4RkRFXHU2M0E1XHU3Njg0XHU1REU1XHU1MzgyXHVGRjFCXHU5RUQ4XHU4QkE0XHU3NTI4XHU1MTY4XHU1QzQwIFdlYlNvY2tldFx1RkYwQ1x1NkQ0Qlx1OEJENVx1NkNFOFx1NTE2NVx1NTA0N1x1NEVGNlx1MzAwMiAqL1xyXG5leHBvcnQgdHlwZSBTb2NrZXRGYWN0b3J5ID0gKHVybDogc3RyaW5nKSA9PiBSYXdTb2NrZXRcclxuXHJcbi8qKiBcdThGREVcdTYzQTVcdTc2RUVcdTY4MDdcdUZGMUFcdTRFQ0UgU25vd0x1bWEgXHU5MTREXHU3RjZFXHU4QkZCXHU1MUZBXHU2NzY1XHU3Njg0IFdTIFx1NTczMFx1NTc0MFx1NEUwRSB0b2tlblx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIEdhdGV3YXlUYXJnZXQge1xyXG4gIHdzVXJsOiBzdHJpbmdcclxuICB3c1Rva2VuOiBzdHJpbmdcclxufVxyXG5cclxuLyoqIFx1NjVBRFx1N0VCRlx1N0E5N1x1NTNFM1x1RkYxQVx1NEVDRVx1NjhDMFx1NkQ0Qlx1NTIzMFx1NjM4OVx1N0VCRlx1NTIzMFx1OTFDRFx1NjVCMFx1OEZERVx1NEUwQVx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIFJlY29ubmVjdEluZm8ge1xyXG4gIC8qKiBcdTY4QzBcdTZENEJcdTUyMzBcdTYzODlcdTdFQkZcdTc2ODRcdTY1RjZcdTUyM0JcdUZGMDhtc1x1RkYwOVx1MzAwMiAqL1xyXG4gIGZyb206IG51bWJlclxyXG4gIC8qKiBcdTkxQ0RcdTY1QjBcdThGREVcdTRFMEFcdTc2ODRcdTY1RjZcdTUyM0JcdUZGMDhtc1x1RkYwOVx1MzAwMiAqL1xyXG4gIHRvOiBudW1iZXJcclxufVxyXG5cclxuLyoqIFx1NTIxQlx1NUVGQVx1NEU4Qlx1NEVGNlx1NUJBMlx1NjIzN1x1N0FFRlx1OTcwMFx1ODk4MVx1NzY4NFx1NEY5RFx1OEQ1Nlx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIEV2ZW50Q2xpZW50T3B0aW9ucyB7XHJcbiAgLyoqIFx1NkJDRlx1NkIyMVx1NUMxRFx1OEJENVx1OTBGRFx1NzNCMFx1OEJGQlx1RkYwOFx1OTE0RFx1N0Y2RVx1NjUzOVx1NEU4Nlx1NEUwQlx1NEUwMFx1OEY2RVx1NzUxRlx1NjU0OFx1RkYwOVx1MzAwMiAqL1xyXG4gIGVuZHBvaW50OiAoKSA9PiBHYXRld2F5VGFyZ2V0XHJcbiAgLyoqIFx1NjUzNlx1NTIzMFx1NEUwMFx1NEUyQVx1NEU4Qlx1NEVGNlx1NUMzMVx1NTZERVx1OEMwM1x1RkYwOFx1NEUwRFx1ODlFM1x1Njc5MFx1MzAwMVx1NEUwRFx1OEZDN1x1NkVFNFx1MjAxNFx1MjAxNFx1OTBBM1x1NjYyRiBpbmdyZXNzIFx1NzY4NFx1NEU4Qlx1RkYwOVx1MzAwMiAqL1xyXG4gIG9uRXZlbnQ6IChldjogT25lYm90RXZlbnQpID0+IHZvaWRcclxuICAvKiogXHU2NzFGXHU2NzFCXHU3Njg0XHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHVGRjFBXHU0RThCXHU0RUY2IHNlbGZfaWQgXHU0RTBEXHU3QjI2XHU2NUY2XHU0RTIyXHU1RjAzXHU1RTc2XHU2NUFEXHU1RjAwXHVGRjFCXHU3QTdBXHU0RTMyXHU4ODY4XHU3OTNBXHU0RTBEXHU2ODM4XHU1QkY5XHUzMDAyICovXHJcbiAgZXhwZWN0VWluPzogc3RyaW5nXHJcbiAgLyoqIFx1N0IyQ1x1NEUwMFx1NkIyMVx1MzAwQ1x1OEZERVx1NjNBNVx1NUMzMVx1N0VFQVx1NEUxNFx1NzY3Qlx1NUY1NVx1NTNGN1x1NjgzOFx1NUJGOVx1OTAxQVx1OEZDN1x1MzAwRFx1NjVGNlx1NTZERVx1OEMwM1x1RkYwOFx1ODhDNVx1OTE0RFx1NUM0Mlx1NTcyOFx1OEZEOVx1OTFDQ1x1NjM5MiByZXN0YXJ0IFx1NTZERVx1ODg2NVx1RkYwOVx1MzAwMiAqL1xyXG4gIG9uUmVhZHk/OiAoKSA9PiB2b2lkXHJcbiAgLyoqIFx1NjZGRVx1N0VDRlx1NUMzMVx1N0VFQVx1OEZDN1x1MzAwMVx1NjM4OVx1N0VCRlx1NTQwRVx1NTE4RFx1OEZERVx1NEUwQVx1NEUxNFx1NjgzOFx1NUJGOVx1OTAxQVx1OEZDN1x1NjVGNlx1NTZERVx1OEMwM1x1RkYwOFx1ODhDNVx1OTE0RFx1NUM0Mlx1OEJCMFx1N0YzQVx1NTNFM1x1MzAwMVx1NjM5MiByZWNvbm5lY3QgXHU1NkRFXHU4ODY1XHVGRjA5XHUzMDAyICovXHJcbiAgb25SZWNvbm5lY3Q/OiAoaW5mbzogUmVjb25uZWN0SW5mbykgPT4gdm9pZFxyXG4gIC8qKiBcdTUzRDZcdTVGNTNcdTUyNERcdTY1RjZcdTUyM0JcdUZGMENcdTlFRDhcdThCQTQgRGF0ZS5ub3dcdUZGMUJcdTZENEJcdThCRDVcdTZDRThcdTUxNjVcdTUwNDdcdTY1RjZcdTk0OUZcdTMwMDIgKi9cclxuICBub3c/OiAoKSA9PiBudW1iZXJcclxuICAvKiogXHU5MDAwXHU5MDdGIC8gXHU2M0EyXHU2RDRCXHU3QjQ5XHU1Rjg1XHVGRjBDXHU5RUQ4XHU4QkE0IHNldFRpbWVvdXRcdUZGMUJcdTZENEJcdThCRDVcdTZDRThcdTUxNjVcdTUxNERcdTc3MUZcdTdCNDlcdTMwMDIgKi9cclxuICB3YWl0PzogKG1zOiBudW1iZXIpID0+IFByb21pc2U8dm9pZD5cclxuICAvKiogXHU5MUNEXHU4QkQ1XHU5MDAwXHU5MDdGXHU4RDc3XHU2QjY1XHU5NUY0XHU5Njk0XHVGRjA4bXNcdUZGMDlcdUZGMENcdTlFRDhcdThCQTQgNTAwMFx1MzAwMiAqL1xyXG4gIHJldHJ5QmFzZU1zPzogbnVtYmVyXHJcbiAgLyoqIFx1OTFDRFx1OEJENVx1OTAwMFx1OTA3Rlx1NUMwMVx1OTg3Nlx1RkYwOG1zXHVGRjA5XHVGRjBDXHU5RUQ4XHU4QkE0IDYwMDAwXHUzMDAyICovXHJcbiAgcmV0cnlNYXhNcz86IG51bWJlclxyXG4gIC8qKiBcdTZDQTFcdTkxNEQgV1MgXHU1NzMwXHU1NzQwXHU2NUY2XHU3Njg0XHU5MUNEXHU2M0EyXHU5NUY0XHU5Njk0XHVGRjA4bXNcdUZGMDlcdUZGMENcdTlFRDhcdThCQTQgMzAwMDBcdTMwMDIgKi9cclxuICBwcm9iZU1zPzogbnVtYmVyXHJcbiAgLyoqIFx1NUVGQVx1OEZERVx1OEQ4NVx1NjVGNlx1RkYwOG1zXHVGRjA5XHVGRjBDXHU5RUQ4XHU4QkE0IDEwMDAwXHUzMDAyICovXHJcbiAgY29ubmVjdFRpbWVvdXRNcz86IG51bWJlclxyXG4gIC8qKiBcdTkwMjBcdThGREVcdTYzQTVcdTc2ODRcdTVERTVcdTUzODJcdUZGMUJcdTRFMERcdTRGMjBcdTc1MjhcdTUxNjhcdTVDNDAgV2ViU29ja2V0XHVGRjA4XHU2Q0ExXHU2NzA5XHU1MTY4XHU1QzQwXHU1QkY5XHU4QzYxXHU2NUY2XHU1QkEyXHU2MjM3XHU3QUVGXHU0RTBEXHU1NDJGXHU1MkE4XHU1RTc2XHU1NDRBXHU4QjY2XHVGRjA5XHUzMDAyICovXHJcbiAgc29ja2V0PzogU29ja2V0RmFjdG9yeVxyXG4gIC8qKiBcdTY1RTVcdTVGRDdcdTUxRkFcdTUzRTNcdTMwMDIgKi9cclxuICBsb2c/OiBMb2dTaW5rXHJcbn1cclxuXHJcbi8qKiBcdTRFOEJcdTRFRjZcdTVCQTJcdTYyMzdcdTdBRUZcdTUxRkFcdTUzRTNcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBFdmVudENsaWVudCB7XHJcbiAgLyoqIFx1NUYwMFx1NTlDQlx1OEZERVx1NjNBNVx1NUZBQVx1NzNBRlx1RkYwOFx1NUU0Mlx1N0I0OVx1RkYxQVx1NURGMlx1NTQyRlx1NTJBOFx1NTE4RFx1OEMwM1x1NjYyRlx1N0E3QVx1NjRDRFx1NEY1Q1x1RkYwOVx1MzAwMiAqL1xyXG4gIHN0YXJ0KCk6IHZvaWRcclxuICAvKiogXHU1MDVDXHU2QjYyXHVGRjFBXHU2NUFEXHU1RjAwXHU1RjUzXHU1MjREXHU4RkRFXHU2M0E1XHU1RTc2XHU3QjQ5XHU1RkFBXHU3M0FGXHU3NzFGXHU2QjYzXHU5MDAwXHU1MUZBXHUzMDAyICovXHJcbiAgc3RvcCgpOiBQcm9taXNlPHZvaWQ+XHJcbiAgLyoqIFx1OEZEMFx1ODg0Q1x1NjVGNlx1NzJCNlx1NjAwMVx1NUZFQlx1NzE2N1x1MzAwMiAqL1xyXG4gIHN0YXRlKCk6IHsgY29ubmVjdGVkOiBib29sZWFuOyBhdHRlbXB0czogbnVtYmVyIH1cclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NzcxRlx1N0I0OVx1NUY4NVx1RkYxQVx1NzUxRlx1NEVBN1x1NzNBRlx1NTg4M1x1NzUyOFx1RkYwQ3VucmVmIFx1NEZERFx1OEJDMVx1NEUwRFx1NjJENlx1NEY0Rlx1NUJCRlx1NEUzQlx1OTAwMFx1NTFGQVx1MzAwMlxyXG4gKiBAcGFyYW0gbXMgXHU2QkVCXHU3OUQyXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NTIzMFx1NzBCOVx1NTQwRSByZXNvbHZlXHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiBkZWZhdWx0V2FpdChtczogbnVtYmVyKTogUHJvbWlzZTx2b2lkPiB7XHJcbiAgcmV0dXJuIG5ldyBQcm9taXNlPHZvaWQ+KChyZXNvbHZlKSA9PiB7XHJcbiAgICBjb25zdCB0aW1lciA9IHNldFRpbWVvdXQocmVzb2x2ZSwgbXMpXHJcbiAgICB0aW1lci51bnJlZj8uKClcclxuICB9KVxyXG59XHJcblxyXG4vKipcclxuICogXHU5RUQ4XHU4QkE0XHU4RkRFXHU2M0E1XHU1REU1XHU1MzgyXHVGRjFBXHU3NTI4IE5vZGUgXHU4MUVBXHU1RTI2XHU3Njg0XHU1MTY4XHU1QzQwIFdlYlNvY2tldFx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTVERTVcdTUzODJcdUZGMUJcdTZDQTFcdTY3MDlcdTUxNjhcdTVDNDBcdTVCRjlcdThDNjFcdUZGMDhOb2RlIDwgMjJcdUZGMDlcdTY1RjZcdThGRDRcdTU2REUgbnVsbFx1MzAwMlxyXG4gKi9cclxuZnVuY3Rpb24gZGVmYXVsdFNvY2tldEZhY3RvcnkoKTogU29ja2V0RmFjdG9yeSB8IG51bGwge1xyXG4gIGNvbnN0IGNhbmRpZGF0ZSA9IChnbG9iYWxUaGlzIGFzIHsgV2ViU29ja2V0PzogdW5rbm93biB9KS5XZWJTb2NrZXRcclxuICBpZiAodHlwZW9mIGNhbmRpZGF0ZSAhPT0gJ2Z1bmN0aW9uJykgcmV0dXJuIG51bGxcclxuICBjb25zdCBDdG9yID0gY2FuZGlkYXRlIGFzIG5ldyAodXJsOiBzdHJpbmcpID0+IFJhd1NvY2tldFxyXG4gIHJldHVybiAodXJsOiBzdHJpbmcpOiBSYXdTb2NrZXQgPT4gbmV3IEN0b3IodXJsKVxyXG59XHJcblxyXG4vKipcclxuICogXHU1M0Q2XHU1NzMwXHU1NzQwXHU5MUNDXHU3Njg0IGhvc3Q6cG9ydFx1RkYwOFx1NjVFNVx1NUZEN1x1OTFDQ1x1NTNFQVx1NTFGQVx1NzNCMFx1OEZEOVx1NEUyQVx1RkYwQ1x1NEUwRFx1NTFGQVx1NzNCMCB0b2tlblx1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gdXJsIFx1NUI4Q1x1NjU3NFx1NTczMFx1NTc0MFx1MzAwMlxyXG4gKiBAcmV0dXJucyBob3N0OnBvcnRcdUZGMUJcdTg5RTNcdTY3OTBcdTRFMERcdTUxRkFcdTY3NjVcdThGRDRcdTU2REVcdTUzOUZcdTY1ODdcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIGhvc3RPZih1cmw6IHN0cmluZyk6IHN0cmluZyB7XHJcbiAgdHJ5IHtcclxuICAgIHJldHVybiBuZXcgVVJMKHVybCkuaG9zdFxyXG4gIH0gY2F0Y2gge1xyXG4gICAgcmV0dXJuIHVybFxyXG4gIH1cclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NjI4QSB0b2tlbiBcdTYyRkNcdThGREJcdTU3MzBcdTU3NDBcdTY3RTVcdThCRTJcdTUzQzJcdTY1NzBcdUZGMDhXZWJTb2NrZXQgXHU2Q0ExXHU2Q0Q1XHU1RTI2XHU4MUVBXHU1QjlBXHU0RTQ5XHU4QkY3XHU2QzQyXHU1OTM0XHVGRjA5XHUzMDAyXHJcbiAqIEBwYXJhbSB3c1VybCBXUyBcdTU3MzBcdTU3NDBcdTMwMDJcclxuICogQHBhcmFtIHRva2VuIFx1OEJCRlx1OTVFRVx1NEVFNFx1NzI0Q1x1RkYxQlx1N0E3QVx1NEUzMlx1NEUwRFx1NjJGQ1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTYyRkNcdTU5N0RcdTc2ODRcdTU3MzBcdTU3NDBcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIHdpdGhUb2tlbih3c1VybDogc3RyaW5nLCB0b2tlbjogc3RyaW5nKTogc3RyaW5nIHtcclxuICBjb25zdCBjbGVhbiA9IHdzVXJsLnRyaW0oKVxyXG4gIGlmICh0b2tlbiA9PT0gJycpIHJldHVybiBjbGVhblxyXG4gIHJldHVybiBgJHtjbGVhbn0ke2NsZWFuLmluY2x1ZGVzKCc/JykgPyAnJicgOiAnPyd9YWNjZXNzX3Rva2VuPSR7ZW5jb2RlVVJJQ29tcG9uZW50KHRva2VuKX1gXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTUyMUJcdTVFRkEgT25lQm90IFx1NEU4Qlx1NEVGNlx1NUJBMlx1NjIzN1x1N0FFRlx1MzAwMlxyXG4gKiBAcGFyYW0gb3B0aW9ucyBcdTg5QzEgRXZlbnRDbGllbnRPcHRpb25zXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NEU4Qlx1NEVGNlx1NUJBMlx1NjIzN1x1N0FFRlx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIGNyZWF0ZUV2ZW50Q2xpZW50KG9wdGlvbnM6IEV2ZW50Q2xpZW50T3B0aW9ucyk6IEV2ZW50Q2xpZW50IHtcclxuICBjb25zdCBub3cgPSBvcHRpb25zLm5vdyA/PyBEYXRlLm5vd1xyXG4gIGNvbnN0IGxvZyA9IG9wdGlvbnMubG9nXHJcbiAgY29uc3QgcmV0cnlCYXNlTXMgPSBNYXRoLm1heCgwLCBvcHRpb25zLnJldHJ5QmFzZU1zID8/IDUwMDApXHJcbiAgY29uc3QgcmV0cnlNYXhNcyA9IE1hdGgubWF4KHJldHJ5QmFzZU1zLCBvcHRpb25zLnJldHJ5TWF4TXMgPz8gNjBfMDAwKVxyXG4gIGNvbnN0IHByb2JlTXMgPSBNYXRoLm1heCgxLCBvcHRpb25zLnByb2JlTXMgPz8gMzBfMDAwKVxyXG4gIGNvbnN0IGNvbm5lY3RUaW1lb3V0TXMgPSBNYXRoLm1heCgxLCBvcHRpb25zLmNvbm5lY3RUaW1lb3V0TXMgPz8gMTBfMDAwKVxyXG4gIGNvbnN0IHdhaXQgPSBvcHRpb25zLndhaXQgPz8gZGVmYXVsdFdhaXRcclxuICBjb25zdCBmYWN0b3J5OiBTb2NrZXRGYWN0b3J5IHwgbnVsbCA9IG9wdGlvbnMuc29ja2V0ID8/IGRlZmF1bHRTb2NrZXRGYWN0b3J5KClcclxuXHJcbiAgbGV0IHN0YXJ0ZWQgPSBmYWxzZVxyXG4gIGxldCBzdG9wcGVkID0gZmFsc2VcclxuICBsZXQgY29ubmVjdGVkID0gZmFsc2VcclxuICBsZXQgYXR0ZW1wdHMgPSAwXHJcbiAgLyoqIG9uUmVhZHkgXHU2NjJGXHU1NDI2XHU1REYyXHU4OUU2XHU1M0QxXHU4RkM3XHVGRjFBXHU4OUU2XHU1M0QxXHU4RkM3XHU0RTRCXHU1NDBFXHVGRjBDXHUzMDBDXHU2Mzg5XHU3RUJGXHUyMTkyXHU1MThEXHU4RkRFXHU0RTBBXHUzMDBEXHU2MjREXHU3Qjk3IG9uUmVjb25uZWN0XHVGRjA4XHU4MDBDXHU0RTBEXHU2NjJGXHU3QjJDXHU0RTAwXHU2QjIxXHU1QzMxXHU3RUVBXHVGRjA5XHUzMDAyICovXHJcbiAgbGV0IGV2ZXJSZWFkeSA9IGZhbHNlXHJcbiAgbGV0IHdhcm5lZE5vVXJsID0gZmFsc2VcclxuICAvKiogXHU1REYyXHU3RUNGXHU0RTNBXHU1NEVBXHU0RTJBXHU1NzMwXHU1NzQwXHU1NDRBXHU4RkM3XHUzMDBDXHU4RkRFXHU0RTBEXHU0RTBBXHUzMDBEXHVGRjFBXHU1NDBDXHU0RTAwXHU1NzMwXHU1NzQwXHU3Njg0XHU4RkRFXHU3RUVEXHU1OTMxXHU4RDI1XHU1M0VBXHU1NDRBXHU4QjY2XHU0RTAwXHU2QjIxXHVGRjBDXHU5MDdGXHU1MTREXHU5MDAwXHU5MDdGXHU1QzAxXHU5ODc2XHU1NDBFXHU2QkNGXHU1MjA2XHU5NDlGXHU1MjM3XHU0RTAwXHU2NzYxXHUzMDAyICovXHJcbiAgbGV0IHdhcm5lZEZhaWxIb3N0ID0gJydcclxuICBsZXQgY29uc2VjdXRpdmVGYWlscyA9IDBcclxuICBsZXQgbG9vcERvbmU6IFByb21pc2U8dm9pZD4gPSBQcm9taXNlLnJlc29sdmUoKVxyXG4gIC8qKiBcdTY4QzBcdTZENEJcdTUyMzBcdTYzODlcdTdFQkZcdTc2ODRcdTY1RjZcdTUyM0JcdUZGMUJudWxsIFx1ODg2OFx1NzkzQVx1NUY1M1x1NTI0RFx1NTcyOFx1N0VCRlx1NjIxNlx1NEVDRVx1NkNBMVx1OEZERVx1NEUwQVx1OEZDN1x1MzAwMiAqL1xyXG4gIGxldCBkaXNjb25uZWN0ZWRBdDogbnVtYmVyIHwgbnVsbCA9IG51bGxcclxuICAvKiogXHU1RjUzXHU1MjREXHU4RkRFXHU2M0E1XHVGRjFCXHU3NjdCXHU5NTE5XHU1M0Y3XHU2NUY2XHU4OTgxXHU0RUNFXHU2RDg4XHU2MDZGXHU1NkRFXHU4QzAzXHU5MUNDXHU2MjhBXHU1QjgzXHU1MTczXHU2Mzg5XHUzMDAyICovXHJcbiAgbGV0IGN1cnJlbnQ6IFJhd1NvY2tldCB8IG51bGwgPSBudWxsXHJcbiAgLyoqIHN0b3AgXHU2NUY2XHU2NTNFXHU4ODRDXHU2MjQwXHU2NzA5XHU1NzI4XHU3QjQ5XHU3Njg0XHU5MDAwXHU5MDdGIC8gXHU2M0EyXHU2RDRCXHUzMDAyICovXHJcbiAgbGV0IHJlbGVhc2U6ICgpID0+IHZvaWQgPSAoKSA9PiB7fVxyXG4gIGNvbnN0IHN0b3BTaWduYWwgPSBuZXcgUHJvbWlzZTx2b2lkPigocmVzb2x2ZSkgPT4ge1xyXG4gICAgcmVsZWFzZSA9IHJlc29sdmVcclxuICB9KVxyXG5cclxuICAvKipcclxuICAgKiBcdTdCNDlcdTVGODVcdUZGMENcdTRGNDYgc3RvcCBcdTRGMThcdTUxNDhcdUZGMUFcdTUwNUNcdTVCQTJcdTYyMzdcdTdBRUZcdTRFMERcdTVGQzVcdTdCNDlcdTVCOENcdTkwMDBcdTkwN0ZcdTMwMDJcclxuICAgKiBAcGFyYW0gbXMgXHU2NzJDXHU2NzY1XHU4OTgxXHU3QjQ5XHU1OTFBXHU0RTQ1XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICovXHJcbiAgYXN5bmMgZnVuY3Rpb24gd2FpdE9yU3RvcChtczogbnVtYmVyKTogUHJvbWlzZTx2b2lkPiB7XHJcbiAgICBhd2FpdCBQcm9taXNlLnJhY2UoW3dhaXQobXMpLCBzdG9wU2lnbmFsXSlcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NTkwNFx1NzQwNlx1NEUwMFx1Njc2MVx1NjNBOFx1OTAwMVx1RkYxQUpTT04gXHUyMTkyIFx1NEU4Qlx1NEVGNiBcdTIxOTIgb25FdmVudFx1MzAwMlx1OTc1RSBKU09OXHUzMDAxXHU5NzVFXHU0RThCXHU0RUY2XHUzMDAxXHU3NjdCXHU5NTE5XHU1M0Y3XHU5MEZEXHU1QzMxXHU1NzMwXHU0RTIyXHU1RjAzXHUzMDAyXHJcbiAgICogQHBhcmFtIGRhdGEgXHU0RTAwXHU1RTI3XHU1MzlGXHU2NTg3XHVGRjA4XHU1M0VBXHU1M0VGXHU4MEZEXHU2NjJGXHU2NTg3XHU2NzJDXHU1RTI3XHVGRjBDXHU0RThDXHU4RkRCXHU1MjM2XHU1RTI3XHU3NkY0XHU2M0E1XHU0RTIyXHVGRjA5XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU4QkU1XHU0RThCXHU0RUY2XHU2NjJGXHU1NDI2XHU4QkMxXHU2NjBFXHU0RTg2XHU3NjdCXHU1RjU1XHU1M0Y3XHU2QjYzXHU3ODZFXHVGRjA4c2VsZl9pZCBcdTRFMEVcdTY3MUZcdTY3MUJcdTRFMDBcdTgxRjRcdUZGMDlcdTIwMTRcdTIwMTRvblJlYWR5IC8gb25SZWNvbm5lY3QgXHU3Njg0XHU4OUU2XHU1M0QxXHU0RjlEXHU2MzZFXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gaGFuZGxlTWVzc2FnZShkYXRhOiB1bmtub3duKTogYm9vbGVhbiB7XHJcbiAgICBpZiAodHlwZW9mIGRhdGEgIT09ICdzdHJpbmcnKSByZXR1cm4gZmFsc2VcclxuICAgIGxldCBwYXJzZWQ6IHVua25vd25cclxuICAgIHRyeSB7XHJcbiAgICAgIHBhcnNlZCA9IEpTT04ucGFyc2UoZGF0YSlcclxuICAgIH0gY2F0Y2gge1xyXG4gICAgICBsb2c/Lndhcm4oJ09uZUJvdCBcdTYzQThcdTY3NjVcdTc2ODRcdTRFMERcdTY2MkYgSlNPTlx1RkYwQ1x1NURGMlx1NEUyMlx1NUYwMycpXHJcbiAgICAgIHJldHVybiBmYWxzZVxyXG4gICAgfVxyXG4gICAgaWYgKHBhcnNlZCA9PT0gbnVsbCB8fCB0eXBlb2YgcGFyc2VkICE9PSAnb2JqZWN0JyB8fCBBcnJheS5pc0FycmF5KHBhcnNlZCkpIHJldHVybiBmYWxzZVxyXG4gICAgY29uc3QgZXYgPSBwYXJzZWQgYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj5cclxuICAgIC8vIGVjaG8gXHU2NjJGIFdTIFx1NTJBOFx1NEY1Q1x1NTRDRFx1NUU5NFx1RkYwOFx1NUMwNlx1Njc2NVx1NTcyOCBXUyBcdTRFMEFcdThDMDNcdTUyQThcdTRGNUNcdTYyNERcdTY3MDlcdUZGMDlcdUZGMENcdTRFMERcdTY2MkZcdTRFOEJcdTRFRjZcclxuICAgIGlmICh0eXBlb2YgZXYuZWNobyA9PT0gJ3N0cmluZycgJiYgZXYuZWNobyAhPT0gJycpIHJldHVybiBmYWxzZVxyXG4gICAgaWYgKHR5cGVvZiBldi5wb3N0X3R5cGUgIT09ICdzdHJpbmcnKSByZXR1cm4gZmFsc2VcclxuXHJcbiAgICBjb25zdCBleHBlY3RlZCA9IChvcHRpb25zLmV4cGVjdFVpbiA/PyAnJykudHJpbSgpXHJcbiAgICBjb25zdCBzZWxmID0gZXYuc2VsZl9pZFxyXG4gICAgaWYgKGV4cGVjdGVkICE9PSAnJyAmJiBzZWxmICE9PSB1bmRlZmluZWQgJiYgc2VsZiAhPT0gbnVsbCAmJiBTdHJpbmcoc2VsZikgIT09IGV4cGVjdGVkKSB7XHJcbiAgICAgIGxvZz8uZXJyb3IoYE9uZUJvdCBcdTc2N0JcdTk1MTlcdTUzRjdcdUZGMUFcdTRFOEJcdTRFRjYgc2VsZl9pZD0ke1N0cmluZyhzZWxmKX1cdUZGMENcdTY3MUZcdTY3MUIgJHtleHBlY3RlZH1cdTMwMDJcdTY1QURcdTVGMDBcdThGREVcdTYzQTVcdTVFNzZcdTRFMjJcdTVGMDNcdThCRTVcdTRFOEJcdTRFRjZgKVxyXG4gICAgICAvLyBcdTYzMDlcdTY3MDBcdTk1N0ZcdTkwMDBcdTkwN0ZcdTkxQ0RcdThCRDVcdUZGMUFcdTRFM0JcdTRFQkFcdTYzNjJcdTU2REVcdTZCNjNcdTc4NkVcdTc2N0JcdTVGNTVcdTUzRjdcdTU0MEVcdTgwRkRcdTgxRUFcdTYxMDhcclxuICAgICAgY29uc2VjdXRpdmVGYWlscyA9IDk5XHJcbiAgICAgIHRyeSB7XHJcbiAgICAgICAgY3VycmVudD8uY2xvc2UoKVxyXG4gICAgICB9IGNhdGNoIHtcclxuICAgICAgICAvLyBcdTVERjJcdTY1QURcdTVGMDBcclxuICAgICAgfVxyXG4gICAgICByZXR1cm4gZmFsc2VcclxuICAgIH1cclxuICAgIG9wdGlvbnMub25FdmVudChldiBhcyBPbmVib3RFdmVudClcclxuICAgIC8vIFx1NzY3Qlx1NUY1NVx1NTNGN1x1NjgzOFx1NUJGOVx1OTAxQVx1OEZDN1x1NzY4NFx1NTIyNFx1NjM2RVx1RkYxQVx1NkNBMVx1OTE0RCBleHBlY3RVaW4gXHU2NUUwXHU5NzAwXHU2ODM4XHU1QkY5XHVGRjFCXHU5MTREXHU0RTg2XHU1QzMxXHU4OTgxXHU2NzA5XHU0RTAwXHU2NzYxIHNlbGZfaWQgXHU1QkY5XHU1Rjk3XHU0RTBBXHU3Njg0XHU0RThCXHU0RUY2XHJcbiAgICAvLyBcdUZGMDhcdTZDQTFcdTVFMjYgc2VsZl9pZCBcdTc2ODRcdTRFOEJcdTRFRjZcdTcxNjdcdTVFMzhcdTYyOTVcdTdFRDkgb25FdmVudFx1RkYwQ1x1NEY0Nlx1OEJDMVx1NjYwRVx1NEUwRFx1NEU4Nlx1NzY3Qlx1NUY1NVx1NTNGN1x1RkYwQ1x1NUMzMVx1N0VFQVx1N0VFN1x1N0VFRFx1N0I0OVx1RkYwOVxyXG4gICAgcmV0dXJuIGV4cGVjdGVkID09PSAnJyB8fCAoc2VsZiAhPT0gdW5kZWZpbmVkICYmIHNlbGYgIT09IG51bGwpXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdThGREVcdTRFMDBcdTZCMjFcdTVFNzZcdTdCNDlcdTUyMzBcdTVCODNcdTUxNzNcdTk1RURcdUZGMDhcdTVFRkFcdThGREVcdTU5MzFcdThEMjVcdTRFNUZcdTU3MjhcdThGRDlcdTY3NjEgcHJvbWlzZSBcdTkxQ0NcdTY1MzZcdTVDM0VcdUZGMDlcdTMwMDJcclxuICAgKiBAcGFyYW0gdGFyZ2V0IFx1OEZERVx1NjNBNVx1NzZFRVx1NjgwN1x1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1OEZERVx1NjNBNVx1NTE3M1x1OTVFRFx1NTQwRSByZXNvbHZlXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gY29ubmVjdE9uY2UobWFrZTogU29ja2V0RmFjdG9yeSwgdGFyZ2V0OiBHYXRld2F5VGFyZ2V0KTogUHJvbWlzZTx2b2lkPiB7XHJcbiAgICByZXR1cm4gbmV3IFByb21pc2U8dm9pZD4oKHJlc29sdmUpID0+IHtcclxuICAgICAgY29uc3QgdXJsID0gd2l0aFRva2VuKHRhcmdldC53c1VybCwgdGFyZ2V0LndzVG9rZW4pXHJcbiAgICAgIGxldCBzb2NrOiBSYXdTb2NrZXRcclxuICAgICAgdHJ5IHtcclxuICAgICAgICBzb2NrID0gbWFrZSh1cmwpXHJcbiAgICAgIH0gY2F0Y2ggKGVycikge1xyXG4gICAgICAgIGxvZz8ud2FybihgT25lQm90IFdTIFx1NTczMFx1NTc0MFx1NEUwRFx1NTQwOFx1NkNENVx1RkYwQ1x1NjVFMFx1NkNENVx1OEZERVx1NjNBNVx1RkYxQSR7ZXJyIGluc3RhbmNlb2YgRXJyb3IgPyBlcnIubWVzc2FnZSA6IFN0cmluZyhlcnIpfWApXHJcbiAgICAgICAgY29uc2VjdXRpdmVGYWlscyArPSAxXHJcbiAgICAgICAgcmVzb2x2ZSgpXHJcbiAgICAgICAgcmV0dXJuXHJcbiAgICAgIH1cclxuICAgICAgY3VycmVudCA9IHNvY2tcclxuICAgICAgbGV0IHNldHRsZWQgPSBmYWxzZVxyXG4gICAgICBsZXQgb3BlbmVkID0gZmFsc2VcclxuICAgICAgLyoqIFx1NjcyQ1x1NkIyMVx1OEZERVx1NjNBNVx1NjYyRlx1NTQyNlx1NURGMlx1OTAxQVx1OEZDN1x1NzY3Qlx1NUY1NVx1NTNGN1x1NjgzOFx1NUJGOVx1RkYwOFx1NkNBMVx1OTE0RCBleHBlY3RVaW4gXHU2NUY2XHU1RUZBXHU4RkRFXHU1MzczXHU4OUM2XHU0RTNBXHU5MDFBXHU4RkM3XHVGRjA5XHUzMDAyICovXHJcbiAgICAgIGxldCB2ZXJpZmllZCA9IChvcHRpb25zLmV4cGVjdFVpbiA/PyAnJykudHJpbSgpID09PSAnJ1xyXG5cclxuICAgICAgLyoqXHJcbiAgICAgICAqIFx1OEZERVx1NjNBNVx1NUMzMVx1N0VFQVx1RkYwOFx1NzY3Qlx1NUY1NVx1NTNGN1x1NjgzOFx1NUJGOVx1OTAxQVx1OEZDN1x1NjI0RFx1N0I5N1x1RkYwOVx1RkYxQVx1OTk5Nlx1NkIyMVx1ODlFNlx1NTNEMSBvblJlYWR5XHVGRjFCXHU0RTRCXHU1NDBFXHU2QkNGXHU2QjIxXHUzMDBDXHU2Mzg5XHU3RUJGXHUyMTkyXHU1MThEXHU4RkRFXHU0RTBBXHUzMDBEXHU4OUU2XHU1M0QxIG9uUmVjb25uZWN0XHUzMDAyXHJcbiAgICAgICAqIFx1NjgzOFx1NUJGOVx1OTAxQVx1OEZDN1x1NTI0RFx1N0VERFx1NEUwRFx1ODlFNlx1NTNEMVx1MjAxNFx1MjAxNFx1OEZERVx1NzY4NFx1NEUwRFx1NjYyRlx1NTJBOVx1NjI0Qlx1ODFFQVx1NURGMVx1NzY4NFx1NTNGN1x1NjVGNlx1RkYwQ1x1NEUwQVx1NUM0Mlx1NEUwRFx1OEJFNVx1NjM2RVx1NkI2NFx1NjJDOVx1NTM4Nlx1NTNGMlx1RkYwOFx1ODg0Q1x1NEUzQVx1ODg2OCBTLTAxXHVGRjA5XHUzMDAyXHJcbiAgICAgICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAgICAgKi9cclxuICAgICAgY29uc3QgbWFya1JlYWR5ID0gKCk6IHZvaWQgPT4ge1xyXG4gICAgICAgIGNvbnN0IGF0ID0gbm93KClcclxuICAgICAgICBpZiAoIWV2ZXJSZWFkeSkge1xyXG4gICAgICAgICAgZXZlclJlYWR5ID0gdHJ1ZVxyXG4gICAgICAgICAgbG9nPy5pbmZvKGBPbmVCb3QgXHU0RThCXHU0RUY2XHU4RkRFXHU2M0E1XHU1REYyXHU1RUZBXHU3QUNCXHVGRjFBJHtob3N0T2YodGFyZ2V0LndzVXJsKX1gKVxyXG4gICAgICAgICAgb3B0aW9ucy5vblJlYWR5Py4oKVxyXG4gICAgICAgICAgcmV0dXJuXHJcbiAgICAgICAgfVxyXG4gICAgICAgIGNvbnN0IGZyb20gPSBkaXNjb25uZWN0ZWRBdFxyXG4gICAgICAgIGlmIChmcm9tICE9PSBudWxsKSB7XHJcbiAgICAgICAgICBsb2c/LmluZm8oYE9uZUJvdCBcdTRFOEJcdTRFRjZcdThGREVcdTYzQTVcdTVERjJcdTYwNjJcdTU5MERcdUZGMDhcdTY1QURcdTdFQkYgJHtNYXRoLnJvdW5kKChhdCAtIGZyb20pIC8gMTAwMCl9IFx1NzlEMlx1RkYwOWApXHJcbiAgICAgICAgICBvcHRpb25zLm9uUmVjb25uZWN0Py4oeyBmcm9tLCB0bzogYXQgfSlcclxuICAgICAgICB9XHJcbiAgICAgICAgZGlzY29ubmVjdGVkQXQgPSBudWxsXHJcbiAgICAgIH1cclxuXHJcbiAgICAgIC8qKiBcdTY1MzZcdTVDM0VcdUZGMUFcdTUzRUEgcmVzb2x2ZSBcdTRFMDBcdTZCMjFcdUZGMENcdTUwNUNcdTYzODlcdTVFRkFcdThGREVcdThEODVcdTY1RjZcdTVCOUFcdTY1RjZcdTU2NjhcdTMwMDIgKi9cclxuICAgICAgY29uc3QgZmluaXNoID0gKCk6IHZvaWQgPT4ge1xyXG4gICAgICAgIGlmIChzZXR0bGVkKSByZXR1cm5cclxuICAgICAgICBzZXR0bGVkID0gdHJ1ZVxyXG4gICAgICAgIGNsZWFyVGltZW91dCh0aW1lcilcclxuICAgICAgICBpZiAoY3VycmVudCA9PT0gc29jaykgY3VycmVudCA9IG51bGxcclxuICAgICAgICByZXNvbHZlKClcclxuICAgICAgfVxyXG5cclxuICAgICAgLy8gXHU1RUZBXHU4RkRFXHU4RDg1XHU2NUY2XHVGRjFBXHU2M0UxXHU2MjRCXHU0RTBEXHU1QjhDXHU1QzMxXHU2NUFEXHU2Mzg5XHVGRjBDXHU0RUE0XHU3RUQ5IGNsb3NlIFx1NjUzNlx1NUMzRVx1RkYwOFx1OTYzMlx1NkI2Mlx1NTM0QVx1OEZERVx1NjNBNVx1NjI4QVx1NUZBQVx1NzNBRlx1NjMwMlx1NkI3Qlx1RkYwOVxyXG4gICAgICBjb25zdCB0aW1lciA9IHNldFRpbWVvdXQoKCkgPT4ge1xyXG4gICAgICAgIGxvZz8ud2FybihgT25lQm90IFdTIFx1NUVGQVx1OEZERVx1OEQ4NVx1NjVGNlx1RkYwOCR7Y29ubmVjdFRpbWVvdXRNc31tc1x1RkYwOVx1RkYwQ1x1NjcyQ1x1OEY2RVx1NjUzRVx1NUYwM2ApXHJcbiAgICAgICAgdHJ5IHtcclxuICAgICAgICAgIHNvY2suY2xvc2UoKVxyXG4gICAgICAgIH0gY2F0Y2gge1xyXG4gICAgICAgICAgLy8gXHU1REYyXHU3RUNGXHU2QjdCXHU0RTg2XHJcbiAgICAgICAgfVxyXG4gICAgICB9LCBjb25uZWN0VGltZW91dE1zKVxyXG4gICAgICB0aW1lci51bnJlZj8uKClcclxuXHJcbiAgICAgIHNvY2suYWRkRXZlbnRMaXN0ZW5lcignb3BlbicsICgpID0+IHtcclxuICAgICAgICBjbGVhclRpbWVvdXQodGltZXIpXHJcbiAgICAgICAgb3BlbmVkID0gdHJ1ZVxyXG4gICAgICAgIGNvbm5lY3RlZCA9IHRydWVcclxuICAgICAgICBjb25zZWN1dGl2ZUZhaWxzID0gMFxyXG4gICAgICAgIC8vIFx1OEZERVx1NEUwQVx1OEZDN1x1NUMzMVx1NkUwNVx1NjM4OVx1NTQ0QVx1OEI2Nlx1OEJCMFx1NUZDNlx1RkYxQVx1NEVFNVx1NTQwRVx1NTE4RFx1NjM4OVx1N0VCRlx1NjYyRlx1NjVCMFx1NEUwMFx1OEY2RVx1NjU0NVx1OTY5Q1x1RkYwQ1x1NTAzQ1x1NUY5N1x1NTE4RFx1NTQ0QVx1OEI2Nlx1NEUwMFx1NkIyMVxyXG4gICAgICAgIHdhcm5lZEZhaWxIb3N0ID0gJydcclxuICAgICAgICAvLyBcdTZDQTFcdTkxNEQgZXhwZWN0VWluIFx1NjVGNlx1NjVFMFx1NEVDRVx1NjgzOFx1NUJGOVx1RkYwQ1x1NUVGQVx1OEZERVx1NTM3M1x1ODlDNlx1NEUzQVx1NUMzMVx1N0VFQVx1RkYxQlx1OTE0RFx1NEU4Nlx1NUMzMVx1N0I0OVx1N0IyQ1x1NEUwMFx1Njc2MSBzZWxmX2lkIFx1NUJGOVx1NUY5N1x1NEUwQVx1NzY4NFx1NEU4Qlx1NEVGNlxyXG4gICAgICAgIGlmICh2ZXJpZmllZCkgbWFya1JlYWR5KClcclxuICAgICAgfSlcclxuXHJcbiAgICAgIHNvY2suYWRkRXZlbnRMaXN0ZW5lcignbWVzc2FnZScsIChldmVudCkgPT4ge1xyXG4gICAgICAgIGlmICghb3BlbmVkKSByZXR1cm5cclxuICAgICAgICAvLyBcdTc2N0JcdTVGNTVcdTUzRjdcdTY4MzhcdTVCRjlcdTkwMUFcdThGQzdcdTc2ODRcdTdCMkNcdTRFMDBcdTY3NjFcdTRFOEJcdTRFRjZcdTYyNERcdTg5RTZcdTUzRDFcdTVDMzFcdTdFRUFcdUZGMUJcdTc2N0JcdTk1MTlcdTUzRjdcdUZGMDhcdTY4MzhcdTVCRjlcdTRFMERcdTkwMUFcdThGQzdcdUZGMDlcdTU3MjggaGFuZGxlTWVzc2FnZSBcdTkxQ0NcdTY1QURcdTVGMDBcclxuICAgICAgICBpZiAoaGFuZGxlTWVzc2FnZShldmVudC5kYXRhKSAmJiAhdmVyaWZpZWQpIHtcclxuICAgICAgICAgIHZlcmlmaWVkID0gdHJ1ZVxyXG4gICAgICAgICAgbWFya1JlYWR5KClcclxuICAgICAgICB9XHJcbiAgICAgIH0pXHJcblxyXG4gICAgICBzb2NrLmFkZEV2ZW50TGlzdGVuZXIoJ2Vycm9yJywgKCkgPT4ge1xyXG4gICAgICAgIGlmIChvcGVuZWQpIHJldHVyblxyXG4gICAgICAgIC8vIFx1NTQwQ1x1NEUwMFx1NkIyMVx1NjU0NVx1OTY5Q1x1NTNFQVx1NTQ0QVx1OEI2Nlx1NEUwMFx1Njc2MVx1RkYxQVx1OTAwMFx1OTA3Rlx1NUMwMVx1OTg3Nlx1NTQwRVx1NkJDRlx1OEY2RVx1OTBGRFx1NTIzNyB3YXJuIFx1NEYxQVx1NjI4QVx1OTc2Mlx1Njc3Rlx1NTQ4Q1x1N0VDOFx1N0FFRlx1NTIzN1x1NkVFMVx1RkYwQ1xyXG4gICAgICAgIC8vIFx1NjM5Mlx1OTY5Q1x1ODk4MVx1NzY4NFx1OTFDRFx1NTkwRFx1NEZFMVx1NjA2Rlx1OTY0RFx1N0VBN1x1NTIzMCBkZWJ1Z1x1RkYwOFx1OTc2Mlx1Njc3Rlx1NjMwOVx1N0VBN1x1NTIyQlx1OEZDN1x1NkVFNFx1NEVDRFx1NzcwQlx1NUY5N1x1NTIzMFx1RkYwOVxyXG4gICAgICAgIGNvbnN0IGhvc3QgPSBob3N0T2YodGFyZ2V0LndzVXJsKVxyXG4gICAgICAgIGlmICh3YXJuZWRGYWlsSG9zdCAhPT0gaG9zdCkge1xyXG4gICAgICAgICAgd2FybmVkRmFpbEhvc3QgPSBob3N0XHJcbiAgICAgICAgICBsb2c/Lndhcm4oYE9uZUJvdCBXUyBcdThGREVcdTRFMERcdTRFMEFcdUZGMUEke2hvc3R9XHVGRjA4XHU4MUVBXHU1MkE4XHU5MUNEXHU4QkQ1XHU0RTJEXHVGRjBDXHU1NDBDXHU0RTAwXHU1NzMwXHU1NzQwXHU4RkRFXHU3RUVEXHU1OTMxXHU4RDI1XHU0RTBEXHU1MThEXHU5MUNEXHU1OTBEXHU1NDRBXHU4QjY2XHVGRjA5YClcclxuICAgICAgICB9IGVsc2Uge1xyXG4gICAgICAgICAgbG9nPy5kZWJ1ZyhgT25lQm90IFdTIFx1NEVDRFx1OEZERVx1NEUwRFx1NEUwQVx1RkYxQSR7aG9zdH1cdUZGMDhcdTdCMkMgJHtjb25zZWN1dGl2ZUZhaWxzICsgMX0gXHU2QjIxXHU1OTMxXHU4RDI1XHVGRjA5YClcclxuICAgICAgICB9XHJcbiAgICAgICAgLy8gXHU2M0UxXHU2MjRCXHU4OEFCXHU2MkQyXHVGRjA4dG9rZW4gXHU0RTBEXHU1QkY5XHVGRjA5XHU2NUY2XHU2NzA5XHU3Njg0XHU1QjlFXHU3M0IwXHU1M0VBXHU1M0QxIGVycm9yIFx1NEUwRFx1NTNEMSBjbG9zZVx1RkYxQVxyXG4gICAgICAgIC8vIFx1NEUzQlx1NTJBOFx1NjUzNlx1NUMzRVx1RkYwQ1x1OEJBOVx1NEUzQlx1NUZBQVx1NzNBRlx1NzE2N1x1NUUzOFx1OTAwMFx1OTA3Rlx1OTFDRFx1OEJENVx1RkYwQ1x1NTIyQlx1NTcyOFx1OEZEOVx1Njc2MVx1NkI3Qlx1OEZERVx1NjNBNVx1NEUwQVx1NUU3Mlx1N0I0OVxyXG4gICAgICAgIHRyeSB7XHJcbiAgICAgICAgICBzb2NrLmNsb3NlKClcclxuICAgICAgICB9IGNhdGNoIHtcclxuICAgICAgICAgIC8vIFx1NURGMlx1N0VDRlx1NkI3Qlx1NEU4NlxyXG4gICAgICAgIH1cclxuICAgICAgICBmaW5pc2goKVxyXG4gICAgICB9KVxyXG5cclxuICAgICAgc29jay5hZGRFdmVudExpc3RlbmVyKCdjbG9zZScsICgpID0+IHtcclxuICAgICAgICBpZiAob3BlbmVkKSB7XHJcbiAgICAgICAgICBvcGVuZWQgPSBmYWxzZVxyXG4gICAgICAgICAgY29ubmVjdGVkID0gZmFsc2VcclxuICAgICAgICAgIGRpc2Nvbm5lY3RlZEF0ID0gbm93KClcclxuICAgICAgICB9IGVsc2Uge1xyXG4gICAgICAgICAgY29uc2VjdXRpdmVGYWlscyArPSAxXHJcbiAgICAgICAgfVxyXG4gICAgICAgIGZpbmlzaCgpXHJcbiAgICAgIH0pXHJcblxyXG4gICAgICAvLyBcdTUwNUNcdTY3M0FcdTUxNUNcdTVFOTVcdUZGMUFcdTY3RDBcdTRFOUJcdTU5MzFcdThEMjVcdThERUZcdTVGODRcdUZGMDhcdTYzRTFcdTYyNEJcdTg4QUJcdTYyRDJcdTU0MEVcdThGREVcdTYzQTVcdTg4QUJcdTYzOTBcdTY1QURcdUZGMDlcdTRFMERcdTRGRERcdThCQzFcdTg5RTZcdTUzRDEgY2xvc2VcdUZGMENcclxuICAgICAgLy8gXHU3QjQ5XHU1QjgzXHU1QzMxXHU3QjQ5XHU2MjEwXHU0RTg2XHU2MzAyXHU2QjdCXHUyMDE0XHUyMDE0c3RvcCBcdTY1RjZcdTRFM0JcdTUyQThcdTY1MzZcdTVDM0VcdUZGMENcdThCQTlcdTRFM0JcdTVGQUFcdTczQUZcdTgwRkRcdTkwMDBcdTUxRkFcclxuICAgICAgdm9pZCBzdG9wU2lnbmFsLnRoZW4oKCkgPT4ge1xyXG4gICAgICAgIHRyeSB7XHJcbiAgICAgICAgICBzb2NrLmNsb3NlKClcclxuICAgICAgICB9IGNhdGNoIHtcclxuICAgICAgICAgIC8vIFx1NURGMlx1NjVBRFx1NUYwMFxyXG4gICAgICAgIH1cclxuICAgICAgICBmaW5pc2goKVxyXG4gICAgICB9KVxyXG4gICAgfSlcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NEUzQlx1NUZBQVx1NzNBRlx1RkYxQVx1OEJGQlx1NTczMFx1NTc0MCBcdTIxOTIgXHU4RkRFIFx1MjE5MiBcdTdCNDlcdTVCODNcdTY1QUQgXHUyMTkyIFx1OTAwMFx1OTA3RiBcdTIxOTIgXHU1MThEXHU2NzY1XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICovXHJcbiAgYXN5bmMgZnVuY3Rpb24gbG9vcChtYWtlOiBTb2NrZXRGYWN0b3J5KTogUHJvbWlzZTx2b2lkPiB7XHJcbiAgICB3aGlsZSAoIXN0b3BwZWQpIHtcclxuICAgICAgY29uc3QgdGFyZ2V0ID0gb3B0aW9ucy5lbmRwb2ludCgpXHJcbiAgICAgIGlmICghdGFyZ2V0LndzVXJsKSB7XHJcbiAgICAgICAgaWYgKCF3YXJuZWROb1VybCkge1xyXG4gICAgICAgICAgd2FybmVkTm9VcmwgPSB0cnVlXHJcbiAgICAgICAgICBsb2c/Lndhcm4oJ1Nub3dMdW1hIFx1OTE0RFx1N0Y2RVx1OTFDQ1x1NkNBMVx1OEJGQlx1NTIzMCBPbmVCb3QgV1MgXHU1NzMwXHU1NzQwXHVGRjFBXHU2NjgyXHU2NUY2XHU2NTM2XHU0RTBEXHU1MjMwXHU1QjlFXHU2NUY2XHU0RThCXHU0RUY2XHVGRjBDXHU5MTREXHU3RjZFXHU2NTM5XHU1OTdEXHU1NDBFXHU0RjFBXHU4MUVBXHU1MkE4XHU2M0E1XHU0RTBBJylcclxuICAgICAgICB9XHJcbiAgICAgICAgYXdhaXQgd2FpdE9yU3RvcChwcm9iZU1zKVxyXG4gICAgICAgIGNvbnRpbnVlXHJcbiAgICAgIH1cclxuICAgICAgd2FybmVkTm9VcmwgPSBmYWxzZVxyXG4gICAgICBhdHRlbXB0cyArPSAxXHJcbiAgICAgIGF3YWl0IGNvbm5lY3RPbmNlKG1ha2UsIHRhcmdldClcclxuICAgICAgaWYgKHN0b3BwZWQpIGJyZWFrXHJcbiAgICAgIGNvbnN0IGJhY2tvZmYgPSBNYXRoLm1pbihyZXRyeU1heE1zLCByZXRyeUJhc2VNcyAqIDIgKiogTWF0aC5taW4oY29uc2VjdXRpdmVGYWlscywgMzApKVxyXG4gICAgICBhd2FpdCB3YWl0T3JTdG9wKGJhY2tvZmYpXHJcbiAgICB9XHJcbiAgfVxyXG5cclxuICByZXR1cm4ge1xyXG4gICAgc3RhcnQoKTogdm9pZCB7XHJcbiAgICAgIGlmIChzdGFydGVkKSByZXR1cm5cclxuICAgICAgc3RhcnRlZCA9IHRydWVcclxuICAgICAgaWYgKGZhY3RvcnkgPT09IG51bGwpIHtcclxuICAgICAgICBsb2c/LmVycm9yKCdcdTVGNTNcdTUyNEQgTm9kZSBcdTZDQTFcdTY3MDkgV2ViU29ja2V0IFx1NTE2OFx1NUM0MFx1NUJGOVx1OEM2MVx1RkYwQ09uZUJvdCBcdTRFOEJcdTRFRjZcdTYzQTVcdTUxNjVcdTRFMERcdTUzRUZcdTc1MjhcdUZGMDhcdTk3MDBcdTg5ODEgTm9kZSBcdTIyNjUgMjJcdUZGMDknKVxyXG4gICAgICAgIHJldHVyblxyXG4gICAgICB9XHJcbiAgICAgIGxvb3BEb25lID0gbG9vcChmYWN0b3J5KVxyXG4gICAgfSxcclxuXHJcbiAgICBhc3luYyBzdG9wKCk6IFByb21pc2U8dm9pZD4ge1xyXG4gICAgICBzdG9wcGVkID0gdHJ1ZVxyXG4gICAgICByZWxlYXNlKClcclxuICAgICAgdHJ5IHtcclxuICAgICAgICBjdXJyZW50Py5jbG9zZSgpXHJcbiAgICAgIH0gY2F0Y2gge1xyXG4gICAgICAgIC8vIFx1NURGMlx1NjVBRFx1NUYwMFxyXG4gICAgICB9XHJcbiAgICAgIGF3YWl0IGxvb3BEb25lXHJcbiAgICB9LFxyXG5cclxuICAgIHN0YXRlKCk6IHsgY29ubmVjdGVkOiBib29sZWFuOyBhdHRlbXB0czogbnVtYmVyIH0ge1xyXG4gICAgICByZXR1cm4geyBjb25uZWN0ZWQsIGF0dGVtcHRzIH1cclxuICAgIH0sXHJcbiAgfVxyXG59XHJcbiIsICIvLyBMdW1hIFx1MDBCNyBhZ2VudC1sb29wIFx1NzY4NFx1NEUzMlx1ODg0Q1x1OTYxRlx1NTIxN1x1MzAwMlxuLy9cbi8vIFx1NkJDRlx1NkIyMVx1NTUyNFx1OTE5Mlx1OTBGRFx1NEYxQVx1OEREMVx1NTkxQVx1OEY2RVx1NkEyMVx1NTc4QiArIFx1NURFNVx1NTE3N1x1RkYwQ1x1NTQwQ1x1NEUwMFx1NjVGNlx1NTIzQlx1NTNFQVx1NTE0MVx1OEJCOFx1NEUwMFx1NEUyQVx1NTUyNFx1OTE5Mlx1NTcyOFx1OEREMVx1RkYxQVxuLy8gXHU4RkQ5XHU2ODM3XHU0RTI0XHU2QjY1XHU0RTRCXHU5NUY0XHVGRjA4XHU2QkQ0XHU1OTgyXHUzMDBDXHU5NUVFXHU0RTg2XHU0RTNCXHU0RUJBXHUzMDBEXHU1NDhDXHUzMDBDXHU1RUZBXHU0RTg2XHU4QkEyXHU5NjA1XHUzMDBEXHVGRjA5XHU0RTBEXHU0RjFBXHU0RUE0XHU5NTE5XHVGRjBDXHU1QjlFXHU0RjUzXHU3MkI2XHU2MDAxXHU1OUNCXHU3RUM4XHU0RTAwXHU4MUY0XHUzMDAyXG4vLyBcdTU0MEVcdTY3NjVcdTc2ODRcdTU1MjRcdTkxOTJcdTYzOTJcdTk2MUZcdTdCNDlcdTVGODVcdUZGMENcdTk3NjJcdTY3N0ZcdTRFMEFcdTgwRkRcdTc3MEJcdTUyMzBcdTk2MUZcdTUyMTdcdTk1N0ZcdTVFQTZcdTMwMDJcblxuLyoqIFx1NEUzMlx1ODg0Q1x1OTYxRlx1NTIxN1x1RkYxQXB1c2ggXHU3QUNCXHU1MzczXHU4RkQ0XHU1NkRFXHVGRjBDXHU0RUZCXHU1MkExXHU2MzA5XHU1MTY1XHU5NjFGXHU5ODdBXHU1RThGXHU5MDEwXHU0RTJBXHU4REQxXHU1QjhDXHUzMDAyICovXG5leHBvcnQgaW50ZXJmYWNlIFNlcmlhbFF1ZXVlIHtcbiAgLyoqIFx1NjM5Mlx1NEUwMFx1NEUyQVx1NEVGQlx1NTJBMVx1RkYxQlx1NTE4NVx1OTBFOFx1ODFFQVx1NTJBOFx1NUYwMFx1NTlDQiBkcmFpblx1MzAwMiAqL1xuICBwdXNoKHRhc2s6ICgpID0+IFByb21pc2U8dm9pZD4pOiB2b2lkXG4gIC8qKiBcdTYzOTJcdTk2MUZcdTRFMkQgKyBcdTZCNjNcdTU3MjhcdThERDFcdTc2ODRcdTRFRkJcdTUyQTFcdTY1NzBcdUZGMDhcdTdBN0FcdTk1RjJcdTRFM0EgMFx1RkYwOVx1MzAwMiAqL1xuICBzaXplKCk6IG51bWJlclxuICAvKiogXHU3QjQ5XHU5NjFGXHU1MjE3XHU1RjdCXHU1RTk1XHU3QTdBXHU5NUYyXHUzMDAyICovXG4gIGlkbGUoKTogUHJvbWlzZTx2b2lkPlxufVxuXG4vKipcbiAqIFx1NUVGQVx1NEUwMFx1NEUyQVx1NEUzMlx1ODg0Q1x1OTYxRlx1NTIxN1x1MzAwMlxuICogQHJldHVybnMgXHU5NjFGXHU1MjE3XHU1QjlFXHU0RjhCXHUzMDAyXG4gKi9cbmV4cG9ydCBmdW5jdGlvbiBjcmVhdGVTZXJpYWxRdWV1ZSgpOiBTZXJpYWxRdWV1ZSB7XG4gIC8qKiBcdTVGODVcdThERDFcdTRFRkJcdTUyQTFcdUZGMENcdTUxNDhcdThGREJcdTUxNDhcdTUxRkFcdTMwMDIgKi9cbiAgY29uc3QgcGVuZGluZzogKCgpID0+IFByb21pc2U8dm9pZD4pW10gPSBbXVxuICAvKiogXHU2NjJGXHU1NDI2XHU1REYyXHU3RUNGXHU2NzA5XHU0RTAwXHU0RTJBIGRyYWluIFx1NTcyOFx1OEREMVx1MzAwMiAqL1xuICBsZXQgcnVubmluZyA9IGZhbHNlXG4gIC8qKiBpZGxlKCkgXHU3Njg0XHU3QjQ5XHU1Rjg1XHU4MDA1XHVGRjBDXHU5NjFGXHU1MjE3XHU3QTdBXHU5NUYyXHU2NUY2XHU3RURGXHU0RTAwXHU1NTI0XHU5MTkyXHUzMDAyICovXG4gIGxldCB3YWl0ZXJzOiAoKCkgPT4gdm9pZClbXSA9IFtdXG5cbiAgLyoqXG4gICAqIFx1OTAxMFx1NEUyQVx1OEREMVx1NUI4Q1x1OTYxRlx1NTIxN1x1OTFDQ1x1NzY4NFx1NEVGQlx1NTJBMVx1RkYxQlx1NTkzMVx1OEQyNVx1NzUzMVx1NEVGQlx1NTJBMVx1ODFFQVx1NURGMVx1NTkwNFx1NzQwNlx1RkYwQ1x1OTYxRlx1NTIxN1x1NTNFQVx1NEZERFx1OEJDMVx1N0VFN1x1N0VFRFx1NUY4MFx1NTQwRVx1OEREMVx1MzAwMlxuICAgKiBAcmV0dXJucyBcdTk2MUZcdTUyMTdcdThERDFcdTdBN0FcdTY1RjYgcmVzb2x2ZVx1MzAwMlxuICAgKi9cbiAgYXN5bmMgZnVuY3Rpb24gZHJhaW4oKTogUHJvbWlzZTx2b2lkPiB7XG4gICAgaWYgKHJ1bm5pbmcpIHJldHVyblxuICAgIHJ1bm5pbmcgPSB0cnVlXG4gICAgd2hpbGUgKHBlbmRpbmcubGVuZ3RoID4gMCkge1xuICAgICAgY29uc3QgdGFzayA9IHBlbmRpbmcuc2hpZnQoKVxuICAgICAgaWYgKCF0YXNrKSBicmVha1xuICAgICAgdHJ5IHtcbiAgICAgICAgYXdhaXQgdGFzaygpXG4gICAgICB9IGNhdGNoIHtcbiAgICAgICAgLy8gXHU0RUZCXHU1MkExXHU1MTg1XHU5MEU4XHU1REYyXHU3RUNGXHU4QkIwXHU4RkM3XHU5NTE5XHU4QkVGXHU2NUU1XHU1RkQ3XHVGRjFCXHU4RkQ5XHU5MUNDXHU1M0VBXHU0RkREXHU4QkMxXHU5NjFGXHU1MjE3XHU0RTBEXHU0RTJEXHU2NUFEXG4gICAgICB9XG4gICAgfVxuICAgIHJ1bm5pbmcgPSBmYWxzZVxuICAgIGNvbnN0IHdhaXRpbmcgPSB3YWl0ZXJzXG4gICAgd2FpdGVycyA9IFtdXG4gICAgZm9yIChjb25zdCByZXNvbHZlIG9mIHdhaXRpbmcpIHJlc29sdmUoKVxuICB9XG5cbiAgcmV0dXJuIHtcbiAgICBwdXNoKHRhc2spIHtcbiAgICAgIHBlbmRpbmcucHVzaCh0YXNrKVxuICAgICAgdm9pZCBkcmFpbigpXG4gICAgfSxcblxuICAgIHNpemUoKSB7XG4gICAgICByZXR1cm4gcGVuZGluZy5sZW5ndGggKyAocnVubmluZyA/IDEgOiAwKVxuICAgIH0sXG5cbiAgICBpZGxlKCkge1xuICAgICAgaWYgKCFydW5uaW5nICYmIHBlbmRpbmcubGVuZ3RoID09PSAwKSByZXR1cm4gUHJvbWlzZS5yZXNvbHZlKClcbiAgICAgIHJldHVybiBuZXcgUHJvbWlzZTx2b2lkPigocmVzb2x2ZSkgPT4ge1xuICAgICAgICB3YWl0ZXJzLnB1c2gocmVzb2x2ZSlcbiAgICAgIH0pXG4gICAgfSxcbiAgfVxufVxuIiwgIi8vIEx1bWEgXHUwMEI3IGFnZW50LWxvb3AgXHU3Njg0XHU2RDg4XHU2MDZGXHU4REVGXHU3NTMxXHVGRjA4XHU1NTI0XHU5MTkyXHU1MjI0XHU1QjlBXHVGRjA5XHUzMDAyXG4vL1xuLy8gXHU0RTAwXHU2NzYxXHU2RDg4XHU2MDZGXHU4RkRCXHU2NzY1XHVGRjBDXHU2MzA5IG1hcmtkb3duL3FxLWFnZW50LWxvb3AvXHU2NUI5XHU2ODQ4Lm1kIFx1NzY4NFx1OTg3QVx1NUU4Rlx1NTIyNFx1NUI5QVx1RkYxQVxuLy8gICBcdTI0NjAgXHU0RTNCXHU0RUJBXHU3OUMxXHU4MDRBXHVGRjFBXHU1RkM1XHU1QjlBXHU1NTI0XHU5MTkyXHVGRjA4XHU5ODdBXHU1RTI2XHU2MjhBXHU4NDNEXHU1NzI4XHU4MzAzXHU1NkY0XHU5MUNDXHU3Njg0IHJlcGx5IC8gc2VtYW50aWMgXHU4QkEyXHU5NjA1XHU0RUE0XHU3RUQ5IEFJIFx1NTIyNFx1NUI5QVx1RkYwOVx1RkYxQlxuLy8gICBcdTI0NjEga2V5d29yZCBcdThCQTJcdTk2MDVcdUZGMUFcdTdBMEJcdTVFOEZcdTY3M0FcdTY4QjBcdTU0N0RcdTRFMkRcdUZGMENcdTc2RjRcdTYzQTVcdTg5RTZcdTUzRDFcdUZGMDhcdTY1MzlcdThCQTJcdTk2MDVcdTcyQjZcdTYwMDEgKyBcdThCQjAgam9iIFx1OEQyNlx1NjcyQ1x1RkYwOVx1NTQwRVx1NTUyNFx1OTE5Mlx1RkYxQlxuLy8gICBcdTI0NjIgc2VtYW50aWMgLyByZXBseSBcdThCQTJcdTk2MDVcdUZGMUFcdTU1MjRcdTkxOTIgQUlcdUZGMENcdTc1MzEgQUkgXHU1MUIzXHU1QjlBXHU2NjJGXHU1NDI2XHU4QzAzXHU3NTI4IHRyaWdnZXJTdWJzY3JpcHRpb25cdTMwMDJcbi8vIFx1OERFRlx1NzUzMVx1NjcyQ1x1OEVBQlx1NEUwRFx1NTA1QVx1NkEyMVx1NTc4Qlx1OEMwM1x1NzUyOFx1RkYwQ1x1NTNFQVx1NjI4QSBXYWtlQ2F1c2UgXHU0RUE0XHU3RUQ5IGRpc3BhdGNoXHVGRjA4XHU0RTMyXHU4ODRDXHU5NjFGXHU1MjE3XHVGRjA5XHUzMDAyXG5cbmltcG9ydCB0eXBlIHsgRmVlZFJlY29yZCB9IGZyb20gJy4uL3FxLW1zZy1zdG9yZS9pbmRleC5qcydcbmltcG9ydCB0eXBlIHsgQ2hhdFByb3ZpZGVyIH0gZnJvbSAnLi9wb3J0cy5qcydcbmltcG9ydCB0eXBlIHsgRW50aXR5U3RvcmUgfSBmcm9tICcuL3N0b3JlLmpzJ1xuaW1wb3J0IHR5cGUgeyBBZ2VudEV2ZW50S2luZCwgU3Vic2NyaXB0aW9uLCBXYWtlQ2F1c2UgfSBmcm9tICcuL3R5cGVzLmpzJ1xuXG4vKiogXHU4REVGXHU3NTMxXHU0RjlEXHU4RDU2XHUzMDAyICovXG5leHBvcnQgaW50ZXJmYWNlIFJvdXRlck9wdGlvbnMge1xuICAvKiogUVEgXHU2MkJEXHU4QzYxXHVGRjA4XHU1M0VBXHU3NzBCIG93bmVyVWluIC8gc2VsZlVpblx1RkYwOVx1MzAwMiAqL1xuICBwcm92aWRlcjogQ2hhdFByb3ZpZGVyXG4gIC8qKiBcdTVCOUVcdTRGNTNcdTRFRDNcdTVFOTNcdUZGMDhcdTY3RTVcdThCQTJcdTk2MDVcdTMwMDFcdTY1MzlcdTg5RTZcdTUzRDFcdTcyQjZcdTYwMDFcdTMwMDFcdThCQjBcdThEMjZcdTY3MkNcdUZGMDlcdTMwMDIgKi9cbiAgc3RvcmU6IEVudGl0eVN0b3JlXG4gIC8qKiBcdTY1RjZcdTk0OUZcdTMwMDIgKi9cbiAgbm93OiAoKSA9PiBudW1iZXJcbiAgLyoqIFx1NjI4QVx1NEUwMFx1NkIyMVx1NTUyNFx1OTE5Mlx1NjM5Mlx1OEZEQlx1OTYxRlx1NTIxN1x1RkYwOFx1NzUzMSBpbmRleCBcdTZDRThcdTUxNjVcdUZGMENcdThERUZcdTc1MzFcdTRFMERcdTUxNzNcdTVGQzNcdTVFNzZcdTUzRDFcdTVCOUVcdTczQjBcdUZGMDlcdTMwMDIgKi9cbiAgZGlzcGF0Y2god2FrZTogV2FrZUNhdXNlKTogdm9pZFxuICAvKiogXHU4QkIwXHU1RjU1XHU0RTAwXHU2NzYxXHU2RDNCXHU1MkE4XHU2NUU1XHU1RkQ3XHUzMDAyICovXG4gIGxvZyhraW5kOiBBZ2VudEV2ZW50S2luZCwgdGV4dDogc3RyaW5nKTogdm9pZFxufVxuXG4vKiogXHU2RDg4XHU2MDZGXHU4REVGXHU3NTMxXHU1NjY4XHUzMDAyICovXG5leHBvcnQgaW50ZXJmYWNlIFJvdXRlciB7XG4gIC8qKiBcdTU5MDRcdTc0MDZcdTRFMDBcdTY3NjFcdTUyMUFcdTg0M0RcdTVFOTNcdTc2ODRcdTZEODhcdTYwNkZcdTMwMDIgKi9cbiAgaGFuZGxlKHJlYzogRmVlZFJlY29yZCk6IHZvaWRcbn1cblxuLyoqXG4gKiBcdTVFRkFcdTRFMDBcdTRFMkFcdTZEODhcdTYwNkZcdThERUZcdTc1MzFcdTU2NjhcdTMwMDJcbiAqIEBwYXJhbSBvcHRpb25zIFx1ODlDMSBSb3V0ZXJPcHRpb25zXHUzMDAyXG4gKiBAcmV0dXJucyBcdThERUZcdTc1MzFcdTU2NjhcdTVCOUVcdTRGOEJcdTMwMDJcbiAqL1xuZXhwb3J0IGZ1bmN0aW9uIGNyZWF0ZVJvdXRlcihvcHRpb25zOiBSb3V0ZXJPcHRpb25zKTogUm91dGVyIHtcbiAgY29uc3QgeyBwcm92aWRlciwgc3RvcmUsIG5vdywgZGlzcGF0Y2gsIGxvZyB9ID0gb3B0aW9uc1xuXG4gIHJldHVybiB7XG4gICAgaGFuZGxlKHJlYykge1xuICAgICAgaWYgKCFzaG91bGRIYW5kbGUocHJvdmlkZXIsIHJlYykpIHtcbiAgICAgICAgbG9nKCdza2lwJywgYFx1OERGM1x1OEZDNyAke3JlYy5jaGF0SWR9IFx1NzY4NFx1NkQ4OFx1NjA2Rlx1RkYwOCR7cmVjLm5pY2t9XHVGRjA5XHVGRjFBXHU5NzVFXHU1QjlFXHU2NUY2IC8gXHU1REYyXHU2NEE0XHU1NkRFIC8gXHU2NzNBXHU1NjY4XHU0RUJBXHU4MUVBXHU1REYxIC8gXHU3QTdBXHU1MTg1XHU1QkI5YClcbiAgICAgICAgcmV0dXJuXG4gICAgICB9XG4gICAgICBsb2coJ21lc3NhZ2UnLCBgJHtyZWMubmlja30oJHtyZWMudWlkfSkgQCAke3JlYy5jaGF0SWR9XHVGRjFBJHtvbmVMaW5lKHJlYy50ZXh0KX1gKVxuXG4gICAgICAvKiogXHU4NDNEXHU1NzI4XHU2NzJDXHU2NzYxXHU2RDg4XHU2MDZGXHU0RTBBXHU3Njg0XHU2RDNCXHU4REMzXHU4QkEyXHU5NjA1XHVGRjA4XHU4MzAzXHU1NkY0XHU1MzM5XHU5MTREXHVGRjA5XHUzMDAyICovXG4gICAgICBjb25zdCB3YXRjaGVzID0gc3RvcmUuc3Vic2NyaXB0aW9ucygpLmZpbHRlcigoaXRlbSkgPT4gaXRlbS5zdGF0dXMgPT09ICdhY3RpdmUnICYmIGluU2NvcGUoaXRlbSwgcmVjKSlcbiAgICAgIC8vIFx1NTE1Q1x1NUU5NVx1NUI4OFx1NTM2Qlx1NzUxRlx1NjU0OFx1NTQwRVx1NzY4NFx1OEJBMlx1OTYwNVx1RkYwOFx1NTE3M1x1ODA1NFx1NEVGQlx1NTJBMVx1NURGMlx1N0VEM1x1Njc1Rlx1NjVGNlx1NzZGNFx1NjNBNVx1NTE3M1x1NjM4OVx1RkYwQ1x1NEUwRFx1NTE4RFx1NTNDMlx1NEUwRVx1NTIyNFx1NUI5QVx1RkYwOVxuICAgICAgY29uc3QgbGl2ZVdhdGNoZXM6IFN1YnNjcmlwdGlvbltdID0gW11cbiAgICAgIGZvciAoY29uc3Qgc3Vic2NyaXB0aW9uIG9mIHdhdGNoZXMpIHtcbiAgICAgICAgaWYgKCFzdG9yZS5qb2JFbmRlZChzdWJzY3JpcHRpb24uam9iSWQpKSB7XG4gICAgICAgICAgbGl2ZVdhdGNoZXMucHVzaChzdWJzY3JpcHRpb24pXG4gICAgICAgICAgY29udGludWVcbiAgICAgICAgfVxuICAgICAgICBzdG9yZS51cGRhdGVTdWJzY3JpcHRpb24oc3Vic2NyaXB0aW9uLmlkLCB7IHN0YXR1czogJ2VuZGVkJyB9KVxuICAgICAgICBsb2coJ3NraXAnLCBgXHU4QkEyXHU5NjA1ICR7c3Vic2NyaXB0aW9uLmlkfSBcdTc2ODRcdTUxNzNcdTgwNTRcdTRFRkJcdTUyQTEgJHtzdWJzY3JpcHRpb24uam9iSWR9IFx1NURGMlx1N0VEM1x1Njc1Rlx1RkYwQ1x1NTE3M1x1OTVFRFx1OEJBMlx1OTYwNWApXG4gICAgICB9XG5cbiAgICAgIC8vIFx1MjQ2MCBcdTRFM0JcdTRFQkFcdTc5QzFcdTgwNEFcdTVGQzVcdTVCOUFcdTU1MjRcdTkxOTJcdUZGMUJcdTk4N0FcdTYyNEJcdTVFMjZcdTRFMEFcdTk3MDBcdTg5ODEgQUkgXHU1MjI0XHU1QjlBXHU3Njg0XHU4QkEyXHU5NjA1XG4gICAgICBpZiAoaXNNYXN0ZXJQcml2YXRlKHByb3ZpZGVyLCByZWMpKSB7XG4gICAgICAgIGNvbnN0IGp1ZGdlSWRzID0gbGl2ZVdhdGNoZXMuZmlsdGVyKChpdGVtKSA9PiBpdGVtLnRyaWdnZXIudHlwZSAhPT0gJ2tleXdvcmQnKS5tYXAoKGl0ZW0pID0+IGl0ZW0uaWQpXG4gICAgICAgIGxvZygnd2FrZScsIGp1ZGdlSWRzLmxlbmd0aCA+IDAgPyBgXHU0RTNCXHU0RUJBXHU3OUMxXHU4MDRBXHVGRjBDXHU1NTI0XHU5MTkyIGFnZW50XHVGRjA4XHU1Rjg1XHU1MjI0XHU1QjlBXHU4QkEyXHU5NjA1ICR7anVkZ2VJZHMuam9pbignXHUzMDAxJyl9XHVGRjA5YCA6ICdcdTRFM0JcdTRFQkFcdTc5QzFcdTgwNEFcdUZGMENcdTU1MjRcdTkxOTIgYWdlbnQnKVxuICAgICAgICBkaXNwYXRjaCh7IGtpbmQ6ICdtYXN0ZXInLCByZWMsIHN1YnNjcmlwdGlvbklkczoganVkZ2VJZHMgfSlcbiAgICAgICAgcmV0dXJuXG4gICAgICB9XG5cbiAgICAgIC8vIFx1MjQ2MSBrZXl3b3JkIFx1OEJBMlx1OTYwNVx1RkYxQVx1N0EwQlx1NUU4Rlx1NjczQVx1NjhCMFx1NTQ3RFx1NEUyRFx1RkYwQ1x1NzZGNFx1NjNBNVx1ODlFNlx1NTNEMVxuICAgICAgZm9yIChjb25zdCBzdWJzY3JpcHRpb24gb2YgbGl2ZVdhdGNoZXMpIHtcbiAgICAgICAgaWYgKHN1YnNjcmlwdGlvbi50cmlnZ2VyLnR5cGUgIT09ICdrZXl3b3JkJykgY29udGludWVcbiAgICAgICAgaWYgKCFrZXl3b3JkTWF0Y2hlcyhzdWJzY3JpcHRpb24sIHJlYy50ZXh0KSkgY29udGludWVcbiAgICAgICAgZmlyZShzdWJzY3JpcHRpb24pXG4gICAgICAgIGxvZygnd2FrZScsIGBcdThCQTJcdTk2MDUgJHtzdWJzY3JpcHRpb24uaWR9IFx1NjczQVx1NjhCMFx1NTQ3RFx1NEUyRFx1RkYwQ1x1NTUyNFx1OTE5MiBhZ2VudCBcdTYyNjdcdTg4NENcdUZGMUEke3N1YnNjcmlwdGlvbi50cmlnZ2VyQWN0aW9ufWApXG4gICAgICAgIGRpc3BhdGNoKHtcbiAgICAgICAgICBraW5kOiAnc3Vic2NyaXB0aW9uJyxcbiAgICAgICAgICByZWMsXG4gICAgICAgICAgc3Vic2NyaXB0aW9uSWQ6IHN1YnNjcmlwdGlvbi5pZCxcbiAgICAgICAgICBqb2JJZDogc3Vic2NyaXB0aW9uLmpvYklkLFxuICAgICAgICAgIHRyaWdnZXJBY3Rpb246IHN1YnNjcmlwdGlvbi50cmlnZ2VyQWN0aW9uLFxuICAgICAgICB9KVxuICAgICAgfVxuXG4gICAgICAvLyBcdTI0NjIgc2VtYW50aWMgLyByZXBseVx1RkYxQVx1NTNFQiBBSSBcdTY3NjVcdTUyMjRcdTY1QURcdTY2MkZcdTU0MjZcdTU0N0RcdTRFMkRcbiAgICAgIGNvbnN0IGp1ZGdlSWRzID0gbGl2ZVdhdGNoZXMuZmlsdGVyKChpdGVtKSA9PiBpdGVtLnRyaWdnZXIudHlwZSAhPT0gJ2tleXdvcmQnKS5tYXAoKGl0ZW0pID0+IGl0ZW0uaWQpXG4gICAgICBpZiAoanVkZ2VJZHMubGVuZ3RoID4gMCkge1xuICAgICAgICBsb2coJ3dha2UnLCBgXHU1NTI0XHU5MTkyIGFnZW50IFx1NTIyNFx1NUI5QVx1OEJBMlx1OTYwNSAke2p1ZGdlSWRzLmpvaW4oJ1x1MzAwMScpfSBcdTY2MkZcdTU0MjZcdTU0N0RcdTRFMkRgKVxuICAgICAgICBkaXNwYXRjaCh7IGtpbmQ6ICdqdWRnZScsIHJlYywgc3Vic2NyaXB0aW9uSWRzOiBqdWRnZUlkcyB9KVxuICAgICAgfVxuICAgIH0sXG4gIH1cblxuICAvKipcbiAgICogXHU2MjhBXHU4QkEyXHU5NjA1XHU2ODA3XHU4QkIwXHU0RTNBXHU1REYyXHU4OUU2XHU1M0QxXHVGRjBDXHU1RTc2XHU2MjhBXHU4RkQ5XHU2QjIxXHU4OUU2XHU1M0QxXHU4QkIwXHU4RkRCXHU1MTczXHU4MDU0IGpvYiBcdTc2ODRcdThEMjZcdTY3MkNcdTMwMDJcbiAgICogQHBhcmFtIHN1YnNjcmlwdGlvbiBcdTU0N0RcdTRFMkRcdTc2ODRcdThCQTJcdTk2MDVcdTMwMDJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXG4gICAqL1xuICBmdW5jdGlvbiBmaXJlKHN1YnNjcmlwdGlvbjogU3Vic2NyaXB0aW9uKTogdm9pZCB7XG4gICAgY29uc3QgYXQgPSBub3coKVxuICAgIHN0b3JlLnVwZGF0ZVN1YnNjcmlwdGlvbihzdWJzY3JpcHRpb24uaWQsIHtcbiAgICAgIHRyaWdnZXJlZENvdW50OiBzdWJzY3JpcHRpb24udHJpZ2dlcmVkQ291bnQgKyAxLFxuICAgICAgbGFzdFRyaWdnZXJlZEF0OiBhdCxcbiAgICAgIC4uLihzdWJzY3JpcHRpb24ub25jZSA/IHsgc3RhdHVzOiAnZW5kZWQnIGFzIGNvbnN0IH0gOiB7fSksXG4gICAgfSlcbiAgICBpZiAoc3Vic2NyaXB0aW9uLmpvYklkKSB7XG4gICAgICBzdG9yZS5hZGRUb29sUmVzdWx0KHN1YnNjcmlwdGlvbi5qb2JJZCwge1xuICAgICAgICBuYW1lOiAndHJpZ2dlclN1YnNjcmlwdGlvbicsXG4gICAgICAgIHBhcmFtczogeyBpZDogc3Vic2NyaXB0aW9uLmlkIH0sXG4gICAgICAgIHJldHVybnM6IHsgb2s6IHRydWUsIHRyaWdnZXJBY3Rpb246IHN1YnNjcmlwdGlvbi50cmlnZ2VyQWN0aW9uLCBqb2JJZDogc3Vic2NyaXB0aW9uLmpvYklkIH0sXG4gICAgICAgIGF0LFxuICAgICAgfSlcbiAgICB9XG4gIH1cbn1cblxuLyoqXG4gKiBcdTUyMjRcdTY1QURcdThGRDlcdTY3NjFcdTZEODhcdTYwNkZcdTY2MkZcdTU0MjZcdTUwM0NcdTVGOTdcdTU1MjRcdTkxOTIgYWdlbnRcdTMwMDJcbiAqIEBwYXJhbSBwcm92aWRlciBRUSBcdTYyQkRcdThDNjFcdTMwMDJcbiAqIEBwYXJhbSByZWMgXHU1MjFBXHU4NDNEXHU1RTkzXHU3Njg0XHU2RDg4XHU2MDZGXHUzMDAyXG4gKiBAcmV0dXJucyBcdTk3MDBcdTg5ODFcdTU5MDRcdTc0MDZcdThGRDRcdTU2REUgdHJ1ZVx1MzAwMlxuICovXG5mdW5jdGlvbiBzaG91bGRIYW5kbGUocHJvdmlkZXI6IENoYXRQcm92aWRlciwgcmVjOiBGZWVkUmVjb3JkKTogYm9vbGVhbiB7XG4gIGlmIChyZWMuc3JjICE9PSAnbGl2ZScpIHJldHVybiBmYWxzZVxuICBpZiAocmVjLnJlY2FsbGVkKSByZXR1cm4gZmFsc2VcbiAgaWYgKHJlYy51aWQgPT09IHByb3ZpZGVyLnNlbGZVaW4pIHJldHVybiBmYWxzZVxuICByZXR1cm4gcmVjLnRleHQudHJpbSgpICE9PSAnJ1xufVxuXG4vKipcbiAqIFx1NTIyNFx1NjVBRFx1NjYyRlx1NEUwRFx1NjYyRlx1NEUzQlx1NEVCQVx1NzlDMVx1ODA0QVx1MzAwMlxuICogQHBhcmFtIHByb3ZpZGVyIFFRIFx1NjJCRFx1OEM2MVx1MzAwMlxuICogQHBhcmFtIHJlYyBcdTZEODhcdTYwNkZcdTMwMDJcbiAqIEByZXR1cm5zIFx1NjYyRlx1NEUzQlx1NEVCQVx1NzlDMVx1ODA0QVx1OEZENFx1NTZERSB0cnVlXHUzMDAyXG4gKi9cbmZ1bmN0aW9uIGlzTWFzdGVyUHJpdmF0ZShwcm92aWRlcjogQ2hhdFByb3ZpZGVyLCByZWM6IEZlZWRSZWNvcmQpOiBib29sZWFuIHtcbiAgcmV0dXJuIHJlYy5raW5kID09PSAncHJpdmF0ZScgJiYgcmVjLmNoYXRJZCA9PT0gYHByaXZhdGU6JHtwcm92aWRlci5vd25lclVpbn1gXG59XG5cbi8qKlxuICogXHU1MjI0XHU2NUFEXHU2RDg4XHU2MDZGXHU2NjJGXHU1NDI2XHU4NDNEXHU1NzI4XHU4QkEyXHU5NjA1XHU3Njg0XHU3NkQxXHU1NDJDXHU4MzAzXHU1NkY0XHU5MUNDXHVGRjA4XHU1OTFBXHU0RTJBXHU0RjFBXHU4QkREXHU1M0Q2XHU1RTc2XHU5NkM2XHVGRjA5XHUzMDAyXG4gKiBAcGFyYW0gc3Vic2NyaXB0aW9uIFx1OEJBMlx1OTYwNVx1MzAwMlxuICogQHBhcmFtIHJlYyBcdTZEODhcdTYwNkZcdTMwMDJcbiAqIEByZXR1cm5zIFx1ODQzRFx1NTcyOFx1ODMwM1x1NTZGNFx1OTFDQ1x1OEZENFx1NTZERSB0cnVlXHUzMDAyXG4gKi9cbmZ1bmN0aW9uIGluU2NvcGUoc3Vic2NyaXB0aW9uOiBTdWJzY3JpcHRpb24sIHJlYzogRmVlZFJlY29yZCk6IGJvb2xlYW4ge1xuICByZXR1cm4gc3Vic2NyaXB0aW9uLnNjb3BlLnNvbWUoKHNjb3BlKSA9PiB7XG4gICAgaWYgKHNjb3BlLmNoYXRJZCAhPT0gcmVjLmNoYXRJZCkgcmV0dXJuIGZhbHNlXG4gICAgLy8gc2VuZGVycyBcdTRFM0EgbnVsbCAvIFx1N0E3QVx1NjU3MFx1N0VDNFx1OTBGRFx1ODg2OFx1NzkzQVx1NEUwRFx1OTY1MFx1NTIzNlx1NTNEMVx1OTAwMVx1ODAwNVxuICAgIGlmIChzY29wZS5zZW5kZXJzID09PSBudWxsIHx8IHNjb3BlLnNlbmRlcnMubGVuZ3RoID09PSAwKSByZXR1cm4gdHJ1ZVxuICAgIHJldHVybiBzY29wZS5zZW5kZXJzLmluY2x1ZGVzKHJlYy51aWQpXG4gIH0pXG59XG5cbi8qKlxuICoga2V5d29yZCBcdTg5RTZcdTUzRDFcdTY3NjFcdTRFRjZcdTY2MkZcdTU0MjZcdTU0N0RcdTRFMkRcdUZGMDhrZXl3b3JkcyBcdTRFM0FcdTdBN0FcdTg4NjhcdTc5M0FcdTRFRkJcdTYxMEZcdTZEODhcdTYwNkZcdUZGMDlcdTMwMDJcbiAqIEBwYXJhbSBzdWJzY3JpcHRpb24gXHU4QkEyXHU5NjA1XHUzMDAyXG4gKiBAcGFyYW0gdGV4dCBcdTZEODhcdTYwNkZcdTY1ODdcdTY3MkNcdTMwMDJcbiAqIEByZXR1cm5zIFx1NTQ3RFx1NEUyRFx1OEZENFx1NTZERSB0cnVlXHUzMDAyXG4gKi9cbmZ1bmN0aW9uIGtleXdvcmRNYXRjaGVzKHN1YnNjcmlwdGlvbjogU3Vic2NyaXB0aW9uLCB0ZXh0OiBzdHJpbmcpOiBib29sZWFuIHtcbiAgaWYgKHN1YnNjcmlwdGlvbi50cmlnZ2VyLnR5cGUgIT09ICdrZXl3b3JkJykgcmV0dXJuIGZhbHNlXG4gIGNvbnN0IGtleXdvcmRzID0gc3Vic2NyaXB0aW9uLnRyaWdnZXIua2V5d29yZHNcbiAgaWYgKGtleXdvcmRzLmxlbmd0aCA9PT0gMCkgcmV0dXJuIHRydWVcbiAgY29uc3QgbG93ZXIgPSB0ZXh0LnRvTG93ZXJDYXNlKClcbiAgcmV0dXJuIGtleXdvcmRzLnNvbWUoKHdvcmQpID0+IGxvd2VyLmluY2x1ZGVzKHdvcmQudG9Mb3dlckNhc2UoKSkpXG59XG5cbi8qKlxuICogXHU2MjhBXHU1OTFBXHU4ODRDXHU2NTg3XHU2NzJDXHU1MzhCXHU2MjEwXHU0RTAwXHU4ODRDXHVGRjA4XHU2NUU1XHU1RkQ3XHU5MUNDXHU3NTI4XHVGRjA5XHUzMDAyXG4gKiBAcGFyYW0gdGV4dCBcdTUzOUZcdTU5Q0JcdTY1ODdcdTY3MkNcdTMwMDJcbiAqIEByZXR1cm5zIFx1NTM1NVx1ODg0Q1x1NjU4N1x1NjcyQ1x1MzAwMlxuICovXG5mdW5jdGlvbiBvbmVMaW5lKHRleHQ6IHN0cmluZyk6IHN0cmluZyB7XG4gIHJldHVybiB0ZXh0LnJlcGxhY2UoL1xccysvZywgJyAnKS50cmltKClcbn1cbiIsICIvLyBMdW1hIFx1MDBCNyBcdTY3MDBcdTVDMEYgY3JvbiBcdTg5RTNcdTY3OTBcdTU2NjhcdUZGMDhcdTUyMDZcdTk0OUZcdTdFQTdcdUZGMEM1IFx1NkJCNVx1RkYxQVx1NTIwNiBcdTY1RjYgXHU2NUU1IFx1NjcwOCBcdTU0NjhcdUZGMDlcdTMwMDJcbi8vXG4vLyBcdTUzRUFcdTY1MkZcdTYzMDFcdThDMDNcdThCRDVcdTk3MDBcdTg5ODFcdTc2ODRcdThCRURcdTZDRDVcdUZGMUEqXHUzMDAxXHU2NTcwXHU1QjU3XHUzMDAxYS1iXHUzMDAxKi9uXHUzMDAxYS1iL25cdTMwMDFcdTkwMTdcdTUzRjdcdTUyMTdcdTg4NjhcdUZGMUJcdTU0NjggMC02XHVGRjA4XHU1NDY4XHU2NUU1PTBcdUZGMENcdTRFNUZcdTYzQTVcdTUzRDcgN1x1RkYwOVx1MzAwMlxuLy8gXHU2NUY2XHU1MzNBXHU2MzA5XHU1NkZBXHU1QjlBXHU1MDRGXHU3OUZCXHU2MzYyXHU3Qjk3XHVGRjFBXHU0RTJEXHU1NkZEXHU2NUUwXHU1OTBGXHU0RUU0XHU2NUY2XHVGRjBDXHU1M0Q2XHU0RTAwXHU2QjIxXHU1MDRGXHU3OUZCXHU1MzczXHU1M0VGXHVGRjFCXHU1QkY5IERTVCBcdTY1RjZcdTUzM0FcdTRGMUFcdTU3MjhcdTYyN0VcdTUyMzBcdTUwMTlcdTkwMDlcdTU0MEVcdTUxOERcdTY4MjFcdTZCNjNcdTRFMDBcdTZCMjFcdTMwMDJcblxuLyoqIFx1OUVEOFx1OEJBNFx1NjVGNlx1NTMzQVx1RkYwOFx1NEUwRVx1NUJCRlx1NEUzQlx1OEZEMFx1ODg0Q1x1NzNBRlx1NTg4M1x1NEUwMFx1ODFGNFx1RkYwOVx1MzAwMiAqL1xuZXhwb3J0IGNvbnN0IERFRkFVTFRfVElNRVpPTkUgPSAnQXNpYS9TaGFuZ2hhaSdcblxuLyoqIFx1NEUwMFx1NTIwNlx1OTQ5Rlx1NzY4NFx1NkJFQlx1NzlEMlx1NjU3MFx1MzAwMiAqL1xuY29uc3QgTUlOVVRFID0gNjBfMDAwXG5cbi8qKiBcdTY3MDBcdTU5MUFcdTU0MTFcdTU0MEVcdTYyN0VcdTU5MUFcdTVDMTFcdTU5MjlcdUZGMDhcdTg5ODZcdTc2RDZcdTk1RjBcdTVFNzQgMiBcdTY3MDggMjkgXHU2NUU1XHU3QjQ5XHU3QTAwXHU3NThGXHU2NzYxXHU0RUY2XHVGRjA5XHUzMDAyICovXG5jb25zdCBNQVhfTE9PS0FIRUFEX0RBWVMgPSAzNjYgKiA1XG5cbi8qKiBcdTg5RTNcdTY3OTBcdTU0MEVcdTc2ODQgY3JvbiBcdTg4NjhcdThGQkVcdTVGMEZcdUZGMDhcdTU0MDRcdTVCNTdcdTZCQjVcdTkwRkRcdTY2MkZcdTUzRDZcdTUwM0NcdTk2QzZcdTU0MDhcdUZGMDlcdTMwMDIgKi9cbmV4cG9ydCBpbnRlcmZhY2UgQ3JvblNwZWMge1xuICAvKiogXHU1MjA2XHU5NDlGXHVGRjA4MC01OVx1RkYwOVx1MzAwMiAqL1xuICBtaW51dGVzOiBTZXQ8bnVtYmVyPlxuICAvKiogXHU1QzBGXHU2NUY2XHVGRjA4MC0yM1x1RkYwOVx1MzAwMiAqL1xuICBob3VyczogU2V0PG51bWJlcj5cbiAgLyoqIFx1NjVFNVx1RkYwODEtMzFcdUZGMDlcdTMwMDIgKi9cbiAgZGF5czogU2V0PG51bWJlcj5cbiAgLyoqIFx1NjcwOFx1RkYwODEtMTJcdUZGMDlcdTMwMDIgKi9cbiAgbW9udGhzOiBTZXQ8bnVtYmVyPlxuICAvKiogXHU1NDY4XHVGRjA4MC02XHVGRjBDXHU1NDY4XHU2NUU1PTBcdUZGMDlcdTMwMDIgKi9cbiAgd2Vla2RheXM6IFNldDxudW1iZXI+XG4gIC8qKiBcdTY1RTVcdTVCNTdcdTZCQjVcdTY2MkZcdTU0MjZcdTg4QUJcdTk2NTBcdTUyMzZcdUZGMDhcdTRFMERcdTY2MkYgKlx1RkYwOVx1MzAwMiAqL1xuICBkYXlSZXN0cmljdGVkOiBib29sZWFuXG4gIC8qKiBcdTU0NjhcdTVCNTdcdTZCQjVcdTY2MkZcdTU0MjZcdTg4QUJcdTk2NTBcdTUyMzZcdUZGMDhcdTRFMERcdTY2MkYgKlx1RkYwOVx1MzAwMiAqL1xuICB3ZWVrZGF5UmVzdHJpY3RlZDogYm9vbGVhblxufVxuXG4vKipcbiAqIFx1ODlFM1x1Njc5MCA1IFx1NkJCNSBjcm9uIFx1ODg2OFx1OEZCRVx1NUYwRlx1MzAwMlxuICogQHBhcmFtIGV4cHJlc3Npb24gXHU1RjYyXHU1OTgyIFwiKlxcLzUgOS0xOCAqICogMS01XCJcdTMwMDJcbiAqIEByZXR1cm5zIFx1ODlFM1x1Njc5MFx1N0VEM1x1Njc5Q1x1RkYxQlx1OEJFRFx1NkNENVx1NEUwRFx1NTQwOFx1NkNENVx1OEZENFx1NTZERSBudWxsXHUzMDAyXG4gKi9cbmV4cG9ydCBmdW5jdGlvbiBwYXJzZUNyb24oZXhwcmVzc2lvbjogc3RyaW5nKTogQ3JvblNwZWMgfCBudWxsIHtcbiAgY29uc3QgZmllbGRzID0gZXhwcmVzc2lvbi50cmltKCkuc3BsaXQoL1xccysvKVxuICBpZiAoZmllbGRzLmxlbmd0aCAhPT0gNSkgcmV0dXJuIG51bGxcbiAgY29uc3QgW21pbnV0ZVRleHQsIGhvdXJUZXh0LCBkYXlUZXh0LCBtb250aFRleHQsIHdlZWtkYXlUZXh0XSA9IGZpZWxkc1xuICBpZiAoIW1pbnV0ZVRleHQgfHwgIWhvdXJUZXh0IHx8ICFkYXlUZXh0IHx8ICFtb250aFRleHQgfHwgIXdlZWtkYXlUZXh0KSByZXR1cm4gbnVsbFxuXG4gIGNvbnN0IG1pbnV0ZXMgPSBwYXJzZUZpZWxkKG1pbnV0ZVRleHQsIDAsIDU5KVxuICBjb25zdCBob3VycyA9IHBhcnNlRmllbGQoaG91clRleHQsIDAsIDIzKVxuICBjb25zdCBkYXlzID0gcGFyc2VGaWVsZChkYXlUZXh0LCAxLCAzMSlcbiAgY29uc3QgbW9udGhzID0gcGFyc2VGaWVsZChtb250aFRleHQsIDEsIDEyKVxuICBjb25zdCByYXdXZWVrZGF5cyA9IHBhcnNlRmllbGQod2Vla2RheVRleHQsIDAsIDcpXG4gIGlmICghbWludXRlcyB8fCAhaG91cnMgfHwgIWRheXMgfHwgIW1vbnRocyB8fCAhcmF3V2Vla2RheXMpIHJldHVybiBudWxsXG5cbiAgY29uc3Qgd2Vla2RheXMgPSBuZXcgU2V0PG51bWJlcj4oKVxuICBmb3IgKGNvbnN0IHZhbHVlIG9mIHJhd1dlZWtkYXlzKSB3ZWVrZGF5cy5hZGQodmFsdWUgPT09IDcgPyAwIDogdmFsdWUpXG5cbiAgcmV0dXJuIHtcbiAgICBtaW51dGVzLFxuICAgIGhvdXJzLFxuICAgIGRheXMsXG4gICAgbW9udGhzLFxuICAgIHdlZWtkYXlzLFxuICAgIGRheVJlc3RyaWN0ZWQ6IGRheVRleHQgIT09ICcqJyxcbiAgICB3ZWVrZGF5UmVzdHJpY3RlZDogd2Vla2RheVRleHQgIT09ICcqJyxcbiAgfVxufVxuXG4vKipcbiAqIFx1ODlFM1x1Njc5MFx1NTM1NVx1NEUyQVx1NUI1N1x1NkJCNVx1NEUzQVx1NTNENlx1NTAzQ1x1OTZDNlx1NTQwOFx1MzAwMlxuICogQHBhcmFtIHRleHQgXHU1QjU3XHU2QkI1XHU1MzlGXHU2NTg3XHVGRjBDXHU0RjhCXHU1OTgyIFwiMS01LzIsOVwiXHUzMDAyXG4gKiBAcGFyYW0gbWluIFx1NTE0MVx1OEJCOFx1NzY4NFx1NjcwMFx1NUMwRlx1NTAzQ1x1MzAwMlxuICogQHBhcmFtIG1heCBcdTUxNDFcdThCQjhcdTc2ODRcdTY3MDBcdTU5MjdcdTUwM0NcdTMwMDJcbiAqIEByZXR1cm5zIFx1NTNENlx1NTAzQ1x1OTZDNlx1NTQwOFx1RkYxQlx1OEQ4QVx1NzU0Q1x1NjIxNlx1OEJFRFx1NkNENVx1OTUxOVx1OEJFRlx1OEZENFx1NTZERSBudWxsXHUzMDAyXG4gKi9cbmZ1bmN0aW9uIHBhcnNlRmllbGQodGV4dDogc3RyaW5nLCBtaW46IG51bWJlciwgbWF4OiBudW1iZXIpOiBTZXQ8bnVtYmVyPiB8IG51bGwge1xuICBjb25zdCB2YWx1ZXMgPSBuZXcgU2V0PG51bWJlcj4oKVxuICBmb3IgKGNvbnN0IHBhcnQgb2YgdGV4dC5zcGxpdCgnLCcpKSB7XG4gICAgaWYgKHBhcnQgPT09ICcnKSByZXR1cm4gbnVsbFxuICAgIGNvbnN0IHNlZ21lbnRzID0gcGFydC5zcGxpdCgnLycpXG4gICAgaWYgKHNlZ21lbnRzLmxlbmd0aCA+IDIpIHJldHVybiBudWxsXG4gICAgY29uc3QgcmFuZ2VUZXh0ID0gc2VnbWVudHNbMF0gPz8gJydcbiAgICBjb25zdCBzdGVwVGV4dCA9IHNlZ21lbnRzWzFdXG4gICAgaWYgKHN0ZXBUZXh0ICE9PSB1bmRlZmluZWQgJiYgIS9eXFxkKyQvLnRlc3Qoc3RlcFRleHQpKSByZXR1cm4gbnVsbFxuICAgIGNvbnN0IHN0ZXAgPSBzdGVwVGV4dCA9PT0gdW5kZWZpbmVkID8gMSA6IE51bWJlcihzdGVwVGV4dClcbiAgICBpZiAoc3RlcCA8PSAwKSByZXR1cm4gbnVsbFxuXG4gICAgbGV0IHN0YXJ0OiBudW1iZXJcbiAgICBsZXQgZW5kOiBudW1iZXJcbiAgICBpZiAocmFuZ2VUZXh0ID09PSAnKicpIHtcbiAgICAgIHN0YXJ0ID0gbWluXG4gICAgICBlbmQgPSBtYXhcbiAgICB9IGVsc2UgaWYgKHJhbmdlVGV4dC5pbmNsdWRlcygnLScpKSB7XG4gICAgICBjb25zdCBib3VuZHMgPSByYW5nZVRleHQuc3BsaXQoJy0nKVxuICAgICAgaWYgKGJvdW5kcy5sZW5ndGggIT09IDIpIHJldHVybiBudWxsXG4gICAgICBjb25zdCBsZWZ0ID0gYm91bmRzWzBdID8/ICcnXG4gICAgICBjb25zdCByaWdodCA9IGJvdW5kc1sxXSA/PyAnJ1xuICAgICAgaWYgKCFpc0RpZ2l0cyhsZWZ0KSB8fCAhaXNEaWdpdHMocmlnaHQpKSByZXR1cm4gbnVsbFxuICAgICAgc3RhcnQgPSBOdW1iZXIobGVmdClcbiAgICAgIGVuZCA9IE51bWJlcihyaWdodClcbiAgICB9IGVsc2UgaWYgKGlzRGlnaXRzKHJhbmdlVGV4dCkpIHtcbiAgICAgIHN0YXJ0ID0gTnVtYmVyKHJhbmdlVGV4dClcbiAgICAgIC8vIFwiNS8yXCIgXHU4ODY4XHU3OTNBXHU0RUNFIDUgXHU1RjAwXHU1OUNCXHU2MzA5XHU2QjY1XHU5NTdGXHU4RDcwXHU1MjMwXHU0RTBBXHU3NTRDXG4gICAgICBlbmQgPSBzdGVwVGV4dCA9PT0gdW5kZWZpbmVkID8gc3RhcnQgOiBtYXhcbiAgICB9IGVsc2Uge1xuICAgICAgcmV0dXJuIG51bGxcbiAgICB9XG5cbiAgICBpZiAoc3RhcnQgPCBtaW4gfHwgZW5kID4gbWF4IHx8IGVuZCA8IHN0YXJ0KSByZXR1cm4gbnVsbFxuICAgIGZvciAobGV0IHZhbHVlID0gc3RhcnQ7IHZhbHVlIDw9IGVuZDsgdmFsdWUgKz0gc3RlcCkgdmFsdWVzLmFkZCh2YWx1ZSlcbiAgfVxuICByZXR1cm4gdmFsdWVzLnNpemUgPiAwID8gdmFsdWVzIDogbnVsbFxufVxuXG4vKipcbiAqIFx1NTIyNFx1NjVBRFx1NEUwMFx1NkJCNVx1NjU4N1x1NjcyQ1x1NjYyRlx1NTQyNlx1NTE2OFx1NEUzQVx1NjU3MFx1NUI1N1x1MzAwMlxuICogQHBhcmFtIHRleHQgXHU1Rjg1XHU1MjI0XHU2NUFEXHU2NTg3XHU2NzJDXHUzMDAyXG4gKiBAcmV0dXJucyBcdTk3NUVcdTdBN0FcdTRFMTRcdTUxNjhcdTRFM0FcdTY1NzBcdTVCNTdcdTY1RjZcdTRFM0EgdHJ1ZVx1MzAwMlxuICovXG5mdW5jdGlvbiBpc0RpZ2l0cyh0ZXh0OiBzdHJpbmcpOiBib29sZWFuIHtcbiAgcmV0dXJuIHRleHQgIT09ICcnICYmIC9eXFxkKyQvLnRlc3QodGV4dClcbn1cblxuLyoqXG4gKiBcdThCQTFcdTdCOTcgY3JvbiBcdTg4NjhcdThGQkVcdTVGMEZcdTU3MjggZnJvbSBcdTRFNEJcdTU0MEVcdTc2ODRcdTRFMEJcdTRFMDBcdTZCMjFcdTg5RTZcdTUzRDFcdTY1RjZcdTk1RjRcdTMwMDJcbiAqIEBwYXJhbSBleHByZXNzaW9uIDUgXHU2QkI1IGNyb24gXHU4ODY4XHU4RkJFXHU1RjBGXHUzMDAyXG4gKiBAcGFyYW0gZnJvbSBcdThENzdcdTU5Q0JcdTY1RjZcdTk1RjRcdTYyMzNcdUZGMDhtc1x1RkYwOVx1RkYwQ1x1OEZENFx1NTZERVx1NTAzQ1x1NEUyNVx1NjgzQ1x1NTkyN1x1NEU4RVx1NUI4M1x1MzAwMlxuICogQHBhcmFtIHRpbWV6b25lIElBTkEgXHU2NUY2XHU1MzNBXHVGRjBDXHU5RUQ4XHU4QkE0IEFzaWEvU2hhbmdoYWlcdTMwMDJcbiAqIEByZXR1cm5zIFx1NEUwQlx1NEUwMFx1NkIyMVx1ODlFNlx1NTNEMVx1NjVGNlx1OTVGNFx1RkYwOG1zXHVGRjA5XHVGRjFCXHU4ODY4XHU4RkJFXHU1RjBGXHU5NzVFXHU2Q0Q1XHU2MjE2IDUgXHU1RTc0XHU1MTg1XHU2NUUwXHU4OUUzXHU2NUY2XHU4RkQ0XHU1NkRFIG51bGxcdTMwMDJcbiAqL1xuZXhwb3J0IGZ1bmN0aW9uIG5leHRDcm9uUnVuKGV4cHJlc3Npb246IHN0cmluZywgZnJvbTogbnVtYmVyLCB0aW1lem9uZSA9IERFRkFVTFRfVElNRVpPTkUpOiBudW1iZXIgfCBudWxsIHtcbiAgY29uc3Qgc3BlYyA9IHBhcnNlQ3JvbihleHByZXNzaW9uKVxuICBpZiAoIXNwZWMpIHJldHVybiBudWxsXG5cbiAgY29uc3Qgb2Zmc2V0ID0gem9uZU9mZnNldE1zKHRpbWV6b25lLCBmcm9tKVxuICAvLyBjdXJzb3IgXHU2NjJGXHUzMDBDXHU1ODk5XHU0RTBBXHU2NUY2XHU5NUY0XHUzMDBEXHU3Njg0XHU2QkVCXHU3OUQyXHU1MDNDXHVGRjFBXHU3NTI4IFVUQyBcdTVCNThcdTUzRDZcdTU2NjhcdThCRkJcdTUxRkFcdTY3NjVcdTVDMzFcdTY2MkZcdTc2RUVcdTY4MDdcdTY1RjZcdTUzM0FcdTc2ODRcdTVFNzRcdTY3MDhcdTY1RTVcdTY1RjZcdTUyMDZcdTMwMDJcbiAgbGV0IGN1cnNvciA9IE1hdGguZmxvb3IoKGZyb20gKyBvZmZzZXQpIC8gTUlOVVRFKSAqIE1JTlVURSArIE1JTlVURVxuICBjb25zdCBkZWFkbGluZSA9IGN1cnNvciArIE1BWF9MT09LQUhFQURfREFZUyAqIDI0ICogNjAgKiBNSU5VVEVcblxuICB3aGlsZSAoY3Vyc29yIDw9IGRlYWRsaW5lKSB7XG4gICAgY29uc3QgZGF0ZSA9IG5ldyBEYXRlKGN1cnNvcilcbiAgICBjb25zdCBtb250aCA9IGRhdGUuZ2V0VVRDTW9udGgoKSArIDFcbiAgICBpZiAoIXNwZWMubW9udGhzLmhhcyhtb250aCkpIHtcbiAgICAgIC8vIFx1NjU3NFx1NjcwOFx1NEUwRFx1NTMzOVx1OTE0RFx1RkYxQVx1NzZGNFx1NjNBNVx1OERGM1x1NTIzMFx1NEUwQlx1NEUyQVx1NjcwOCAxIFx1NTNGNyAwIFx1NzBCOVxuICAgICAgY3Vyc29yID0gRGF0ZS5VVEMoZGF0ZS5nZXRVVENGdWxsWWVhcigpLCBkYXRlLmdldFVUQ01vbnRoKCkgKyAxLCAxLCAwLCAwKVxuICAgICAgY29udGludWVcbiAgICB9XG5cbiAgICBjb25zdCBkYXkgPSBkYXRlLmdldFVUQ0RhdGUoKVxuICAgIGNvbnN0IGRheU1hdGNoID0gc3BlYy5kYXlzLmhhcyhkYXkpXG4gICAgY29uc3Qgd2Vla2RheU1hdGNoID0gc3BlYy53ZWVrZGF5cy5oYXMoZGF0ZS5nZXRVVENEYXkoKSlcbiAgICBjb25zdCBkYXlPayA9IHNwZWMuZGF5UmVzdHJpY3RlZCAmJiBzcGVjLndlZWtkYXlSZXN0cmljdGVkID8gZGF5TWF0Y2ggfHwgd2Vla2RheU1hdGNoIDogZGF5TWF0Y2ggJiYgd2Vla2RheU1hdGNoXG4gICAgaWYgKCFkYXlPaykge1xuICAgICAgLy8gXHU2NTc0XHU1OTI5XHU0RTBEXHU1MzM5XHU5MTREXHVGRjFBXHU3NkY0XHU2M0E1XHU4REYzXHU1MjMwXHU3QjJDXHU0RThDXHU1OTI5IDAgXHU3MEI5XG4gICAgICBjdXJzb3IgPSBEYXRlLlVUQyhkYXRlLmdldFVUQ0Z1bGxZZWFyKCksIGRhdGUuZ2V0VVRDTW9udGgoKSwgZGF5ICsgMSwgMCwgMClcbiAgICAgIGNvbnRpbnVlXG4gICAgfVxuXG4gICAgaWYgKCFzcGVjLmhvdXJzLmhhcyhkYXRlLmdldFVUQ0hvdXJzKCkpKSB7XG4gICAgICBjdXJzb3IgPSBEYXRlLlVUQyhkYXRlLmdldFVUQ0Z1bGxZZWFyKCksIGRhdGUuZ2V0VVRDTW9udGgoKSwgZGF5LCBkYXRlLmdldFVUQ0hvdXJzKCkgKyAxLCAwKVxuICAgICAgY29udGludWVcbiAgICB9XG5cbiAgICBpZiAoIXNwZWMubWludXRlcy5oYXMoZGF0ZS5nZXRVVENNaW51dGVzKCkpKSB7XG4gICAgICBjdXJzb3IgKz0gTUlOVVRFXG4gICAgICBjb250aW51ZVxuICAgIH1cblxuICAgIC8vIFx1NjI3RVx1NTIzMFx1NTAxOVx1OTAwOVx1RkYxQVx1NEVDRVx1NTg5OVx1NEUwQVx1NjVGNlx1OTVGNFx1NjM2Mlx1NTZERVx1NzcxRlx1NUI5RVx1NjVGNlx1OTVGNFx1NjIzM1x1RkYwOERTVCBcdTY1RjZcdTUzM0FcdTYzMDlcdTUwMTlcdTkwMDlcdTY1RjZcdTUyM0JcdTUxOERcdTY4MjFcdTZCNjNcdTRFMDBcdTZCMjFcdTUwNEZcdTc5RkJcdUZGMDlcbiAgICBjb25zdCBjYW5kaWRhdGUgPSBjdXJzb3IgLSB6b25lT2Zmc2V0TXModGltZXpvbmUsIGN1cnNvciAtIG9mZnNldClcbiAgICBpZiAoY2FuZGlkYXRlID4gZnJvbSkgcmV0dXJuIGNhbmRpZGF0ZVxuICAgIGN1cnNvciArPSBNSU5VVEVcbiAgfVxuXG4gIHJldHVybiBudWxsXG59XG5cbi8qKiBcdTY1RjZcdTUzM0FcdTY4M0NcdTVGMEZcdTUzMTZcdTU2NjhcdTdGMTNcdTVCNThcdUZGMDhJbnRsIFx1Njc4NFx1OTAyMFx1OEY4M1x1OEQzNVx1RkYwOVx1MzAwMiAqL1xuY29uc3Qgb2Zmc2V0Rm9ybWF0dGVycyA9IG5ldyBNYXA8c3RyaW5nLCBJbnRsLkRhdGVUaW1lRm9ybWF0PigpXG5cbi8qKlxuICogXHU1MjI0XHU2NUFEXHU2NUY2XHU1MzNBXHU1NDBEXHU2NjJGXHU1NDI2XHU1M0VGXHU3NTI4XHUzMDAyXG4gKiBAcGFyYW0gdGltZXpvbmUgSUFOQSBcdTY1RjZcdTUzM0FcdTU0MERcdTMwMDJcbiAqIEByZXR1cm5zIFx1NTNFRlx1NzUyOFx1OEZENFx1NTZERSB0cnVlXHUzMDAyXG4gKi9cbmV4cG9ydCBmdW5jdGlvbiBpc1ZhbGlkVGltZVpvbmUodGltZXpvbmU6IHN0cmluZyk6IGJvb2xlYW4ge1xuICB0cnkge1xuICAgIGZvcm1hdHRlckZvcih0aW1lem9uZSlcbiAgICByZXR1cm4gdHJ1ZVxuICB9IGNhdGNoIHtcbiAgICByZXR1cm4gZmFsc2VcbiAgfVxufVxuXG4vKipcbiAqIFx1NTNENlx1NjdEMFx1NjVGNlx1NTMzQVx1NTcyOFx1NjdEMFx1NEUwMFx1NjVGNlx1NTIzQlx1NzZGOFx1NUJGOSBVVEMgXHU3Njg0XHU1MDRGXHU3OUZCXHVGRjA4XHU2QkVCXHU3OUQyXHVGRjA5XHUzMDAyXG4gKiBAcGFyYW0gdGltZXpvbmUgSUFOQSBcdTY1RjZcdTUzM0FcdTU0MERcdTMwMDJcbiAqIEBwYXJhbSBhdCBcdTY1RjZcdTk1RjRcdTYyMzNcdUZGMDhtc1x1RkYwOVx1MzAwMlxuICogQHJldHVybnMgXHU1MDRGXHU3OUZCXHU2QkVCXHU3OUQyXHU2NTcwXHVGRjA4XHU0RTFDXHU1MTZCXHU1MzNBXHU0RTNBICs4aFx1RkYwOVx1MzAwMlxuICovXG5leHBvcnQgZnVuY3Rpb24gem9uZU9mZnNldE1zKHRpbWV6b25lOiBzdHJpbmcsIGF0OiBudW1iZXIpOiBudW1iZXIge1xuICBjb25zdCBwYXJ0cyA9IGZvcm1hdHRlckZvcih0aW1lem9uZSkuZm9ybWF0VG9QYXJ0cyhhdClcbiAgbGV0IHllYXIgPSAxOTcwXG4gIGxldCBtb250aCA9IDFcbiAgbGV0IGRheSA9IDFcbiAgbGV0IGhvdXIgPSAwXG4gIGxldCBtaW51dGUgPSAwXG4gIGxldCBzZWNvbmQgPSAwXG4gIGZvciAoY29uc3QgcGFydCBvZiBwYXJ0cykge1xuICAgIGNvbnN0IHZhbHVlID0gTnVtYmVyKHBhcnQudmFsdWUpXG4gICAgaWYgKHBhcnQudHlwZSA9PT0gJ3llYXInKSB5ZWFyID0gdmFsdWVcbiAgICBlbHNlIGlmIChwYXJ0LnR5cGUgPT09ICdtb250aCcpIG1vbnRoID0gdmFsdWVcbiAgICBlbHNlIGlmIChwYXJ0LnR5cGUgPT09ICdkYXknKSBkYXkgPSB2YWx1ZVxuICAgIGVsc2UgaWYgKHBhcnQudHlwZSA9PT0gJ2hvdXInKSBob3VyID0gdmFsdWVcbiAgICBlbHNlIGlmIChwYXJ0LnR5cGUgPT09ICdtaW51dGUnKSBtaW51dGUgPSB2YWx1ZVxuICAgIGVsc2UgaWYgKHBhcnQudHlwZSA9PT0gJ3NlY29uZCcpIHNlY29uZCA9IHZhbHVlXG4gIH1cbiAgY29uc3Qgd2FsbCA9IERhdGUuVVRDKHllYXIsIG1vbnRoIC0gMSwgZGF5LCBob3VyLCBtaW51dGUsIHNlY29uZClcbiAgcmV0dXJuIHdhbGwgLSBNYXRoLmZsb29yKGF0IC8gMTAwMCkgKiAxMDAwXG59XG5cbi8qKlxuICogXHU1M0Q2XHVGRjA4XHU2MjE2XHU1MjFCXHU1RUZBXHVGRjA5XHU2N0QwXHU2NUY2XHU1MzNBXHU3Njg0XHU2ODNDXHU1RjBGXHU1MzE2XHU1NjY4XHUzMDAyXG4gKiBAcGFyYW0gdGltZXpvbmUgSUFOQSBcdTY1RjZcdTUzM0FcdTU0MERcdTMwMDJcbiAqIEByZXR1cm5zIEludGwgXHU2ODNDXHU1RjBGXHU1MzE2XHU1NjY4XHVGRjFCXHU5NzVFXHU2Q0Q1XHU2NUY2XHU1MzNBXHU0RjFBXHU2MjlCIFJhbmdlRXJyb3JcdTMwMDJcbiAqL1xuZnVuY3Rpb24gZm9ybWF0dGVyRm9yKHRpbWV6b25lOiBzdHJpbmcpOiBJbnRsLkRhdGVUaW1lRm9ybWF0IHtcbiAgbGV0IGZvcm1hdHRlciA9IG9mZnNldEZvcm1hdHRlcnMuZ2V0KHRpbWV6b25lKVxuICBpZiAoIWZvcm1hdHRlcikge1xuICAgIGZvcm1hdHRlciA9IG5ldyBJbnRsLkRhdGVUaW1lRm9ybWF0KCdlbi1VUycsIHtcbiAgICAgIHRpbWVab25lOiB0aW1lem9uZSxcbiAgICAgIGhvdXJDeWNsZTogJ2gyMycsXG4gICAgICB5ZWFyOiAnbnVtZXJpYycsXG4gICAgICBtb250aDogJzItZGlnaXQnLFxuICAgICAgZGF5OiAnMi1kaWdpdCcsXG4gICAgICBob3VyOiAnMi1kaWdpdCcsXG4gICAgICBtaW51dGU6ICcyLWRpZ2l0JyxcbiAgICAgIHNlY29uZDogJzItZGlnaXQnLFxuICAgIH0pXG4gICAgb2Zmc2V0Rm9ybWF0dGVycy5zZXQodGltZXpvbmUsIGZvcm1hdHRlcilcbiAgfVxuICByZXR1cm4gZm9ybWF0dGVyXG59XG5cbi8qKlxuICogXHU2MjhBXHU2NUY2XHU5NUY0XHU2MjMzXHU2ODNDXHU1RjBGXHU1MzE2XHU2MjEwXHU3NkVFXHU2ODA3XHU2NUY2XHU1MzNBXHU3Njg0IHl5eXktTU0tZGQgSEg6bW1cdUZGMDhcdTdFRDlcdTYzRDBcdTc5M0FcdThCQ0RcdTRFMEVcdTVERTVcdTUxNzdcdTU2REVcdTY2M0VcdTc1MjhcdUZGMDlcdTMwMDJcbiAqIEBwYXJhbSB0cyBcdTY1RjZcdTk1RjRcdTYyMzNcdUZGMDhtc1x1RkYwOVx1MzAwMlxuICogQHBhcmFtIHRpbWV6b25lIElBTkEgXHU2NUY2XHU1MzNBXHVGRjBDXHU5RUQ4XHU4QkE0IEFzaWEvU2hhbmdoYWlcdTMwMDJcbiAqIEByZXR1cm5zIFx1NTNFRlx1OEJGQlx1NzY4NFx1NjcyQ1x1NTczMFx1NjVGNlx1OTVGNFx1MzAwMlxuICovXG5leHBvcnQgZnVuY3Rpb24gZm9ybWF0Wm9uZWQodHM6IG51bWJlciwgdGltZXpvbmUgPSBERUZBVUxUX1RJTUVaT05FKTogc3RyaW5nIHtcbiAgY29uc3QgZGF0ZSA9IG5ldyBEYXRlKHRzICsgem9uZU9mZnNldE1zKHRpbWV6b25lLCB0cykpXG4gIHJldHVybiBgJHtkYXRlLmdldFVUQ0Z1bGxZZWFyKCl9LSR7cGFkKGRhdGUuZ2V0VVRDTW9udGgoKSArIDEpfS0ke3BhZChkYXRlLmdldFVUQ0RhdGUoKSl9ICR7cGFkKGRhdGUuZ2V0VVRDSG91cnMoKSl9OiR7cGFkKGRhdGUuZ2V0VVRDTWludXRlcygpKX1gXG59XG5cbi8qKlxuICogXHU4ODY1XHU0RTI0XHU0RjREXHUzMDAyXG4gKiBAcGFyYW0gdmFsdWUgXHU2NTcwXHU1QjU3XHUzMDAyXG4gKiBAcmV0dXJucyBcdTRFMjRcdTRGNERcdTVCNTdcdTdCMjZcdTRFMzJcdTMwMDJcbiAqL1xuZnVuY3Rpb24gcGFkKHZhbHVlOiBudW1iZXIpOiBzdHJpbmcge1xuICByZXR1cm4gU3RyaW5nKHZhbHVlKS5wYWRTdGFydCgyLCAnMCcpXG59XG4iLCAiLy8gTHVtYSBcdTAwQjcgXHU1QjlBXHU2NUY2XHU1NTI0XHU5MTkyXHU1NjY4XHVGRjFBXHU3NkVGXHU3NzQwIFNjaGVkdWxlciBcdTc2ODQgbmV4dFJ1bkF0XHVGRjBDXHU1MjMwXHU3MEI5XHU2MjhBIHRyaWdnZXJBY3Rpb24gXHU0RUE0XHU3RUQ5IGFnZW50XHUzMDAyXG4vL1xuLy8gXHU4QkJFXHU4QkExXHU4OTgxXHU3MEI5XHVGRjFBXG4vLyAgIC0gXHU1MTY4XHU1QzQwXHU1M0VBXHU2NzA5XHU0RTAwXHU0RTJBIHNldFRpbWVvdXRcdUZGMENcdTZCQ0ZcdTZCMjEgdGljayBcdTU0MEVcdTYzMDlcdTMwMENcdTY3MDBcdThGRDFcdTc2ODQgbmV4dFJ1bkF0XHUzMDBEXHU5MUNEXHU2NUIwXHU0RTBBXHU1RjI2XHVGRjFCXG4vLyAgIC0gXHU2NzAwXHU5NTdGXHU3QjQ5XHU1Rjg1XHU2NzA5XHU0RTBBXHU5NjUwXHVGRjA4XHU5RUQ4XHU4QkE0IDYwc1x1RkYwOVx1RkYwQ1x1N0NGQlx1N0VERlx1NEYxMVx1NzcyMCAvIFx1NjUzOVx1NjVGNlx1OTQ5Rlx1NTQwRVx1NjcwMFx1NTkxQVx1NEUwMFx1NEUyQSB0aWNrIFx1NTE4NVx1N0VBMFx1NkI2M1x1RkYxQlxuLy8gICAtIFx1NTNFQVx1ODg2NVx1ODlFNlx1NTNEMVx1NEUwMFx1NkIyMVx1RkYxQVx1NEYxMVx1NzcyMFx1NjcxRlx1OTVGNFx1OERFOFx1OEZDN1x1NTkxQVx1NEUyQSBjcm9uIFx1NTQ2OFx1NjcxRlx1RkYwQ1x1NEU1Rlx1NEUwRFx1OEZERVx1N0VFRFx1ODg2NVx1OEREMVx1RkYwQ1x1OTA3Rlx1NTE0RFx1OTZFQVx1NUQyOVx1RkYxQlxuLy8gICAtIFx1NUI5QVx1NjVGNlx1NTY2OCB1bnJlZlx1RkYwQ1x1NEUwRFx1OTYzQlx1NTg1RVx1NUJCRlx1NEUzQlx1OEZEQlx1N0EwQlx1OTAwMFx1NTFGQVx1MzAwMlxuXG5pbXBvcnQgdHlwZSB7IEVudGl0eVN0b3JlIH0gZnJvbSAnLi9zdG9yZS5qcydcbmltcG9ydCB0eXBlIHsgQWdlbnRFdmVudEtpbmQsIFdha2VDYXVzZSB9IGZyb20gJy4vdHlwZXMuanMnXG5pbXBvcnQgeyBuZXh0Q3JvblJ1biB9IGZyb20gJy4vY3Jvbi5qcydcblxuLyoqIFx1NTM1NVx1NkIyMVx1N0I0OVx1NUY4NVx1NEUwQVx1OTY1MFx1RkYxQVx1NTE1Q1x1NUU5NVx1N0NGQlx1N0VERlx1NEYxMVx1NzcyMCAvIFx1NjVGNlx1OTQ5Rlx1OEMwM1x1NjU3NFx1MzAwMiAqL1xuY29uc3QgTUFYX1dBSVRfTVMgPSA2MF8wMDBcblxuLyoqIFx1NUI5QVx1NjVGNlx1NTUyNFx1OTE5Mlx1NTY2OFx1NzY4NFx1NTIxQlx1NUVGQVx1NTNDMlx1NjU3MFx1MzAwMiAqL1xuZXhwb3J0IGludGVyZmFjZSBTY2hlZHVsZXJSdW5uZXJPcHRpb25zIHtcbiAgLyoqIFx1NUI5RVx1NEY1M1x1NEVEM1x1NUU5M1x1RkYwOFx1OEJGQlx1NUI5QVx1NjVGNlx1MzAwMVx1NjUzOSBuZXh0UnVuQXRcdUZGMDlcdTMwMDIgKi9cbiAgc3RvcmU6IEVudGl0eVN0b3JlXG4gIC8qKiBcdTY1RjZcdTk0OUZcdTMwMDIgKi9cbiAgbm93OiAoKSA9PiBudW1iZXJcbiAgLyoqIFx1NjI4QVx1NEUwMFx1NkIyMVx1NTUyNFx1OTE5Mlx1NjM5Mlx1OEZEQiBhZ2VudCBcdTk2MUZcdTUyMTdcdTMwMDIgKi9cbiAgZGlzcGF0Y2g6ICh3YWtlOiBXYWtlQ2F1c2UpID0+IHZvaWRcbiAgLyoqIFx1NkQzQlx1NTJBOFx1NjVFNVx1NUZEN1x1MzAwMiAqL1xuICBsb2c6IChraW5kOiBBZ2VudEV2ZW50S2luZCwgdGV4dDogc3RyaW5nKSA9PiB2b2lkXG59XG5cbi8qKiBcdTVCOUFcdTY1RjZcdTU1MjRcdTkxOTJcdTU2NjhcdTMwMDIgKi9cbmV4cG9ydCBpbnRlcmZhY2UgU2NoZWR1bGVyUnVubmVyIHtcbiAgLyoqIFx1NUYwMFx1NTlDQlx1NzZFRlx1NjVGNlx1OTQ5Rlx1RkYwOFx1OTFDRFx1NTkwRFx1OEMwM1x1NzUyOFx1NjVFMFx1NTI2Rlx1NEY1Q1x1NzUyOFx1RkYwOVx1MzAwMiAqL1xuICBzdGFydCgpOiB2b2lkXG4gIC8qKiBcdTUwNUNcdTZCNjJcdTc2RUZcdTY1RjZcdTk0OUZcdUZGMDhyZXNldCBcdTY1RjZcdTc1MjhcdUZGMDlcdTMwMDIgKi9cbiAgc3RvcCgpOiB2b2lkXG4gIC8qKiBcdTdBQ0JcdTUzNzNcdTY4QzBcdTY3RTVcdTRFMDBcdTZCMjFcdTUyMzBcdTY3MUZcdTVCOUFcdTY1RjZcdUZGMDhcdTZENEJcdThCRDVcdTc2RjRcdTYzQTVcdThDMDNcdTc1MjhcdUZGMENcdTRFMERcdTdCNDlcdTc3MUZcdTVCOUVcdThCQTFcdTY1RjZcdTU2NjhcdUZGMDlcdTMwMDIgKi9cbiAgdGljaygpOiB2b2lkXG4gIC8qKlxuICAgKiBcdTVCOUFcdTY1RjZcdTk2QzZcdTU0MDhcdTg4QUJcdTY1MzlcdTUyQThcdTU0MEVcdTkxQ0RcdTY1QjBcdTRFMEFcdTVGMjZcdTMwMDJcbiAgICogXHU1NTI0XHU5MTkyXHU4RkM3XHU3QTBCXHU0RTJEXHU3Njg0XHU1REU1XHU1MTc3XHVGRjA4c2NoZWR1bGVyIFx1NTIxQlx1NUVGQSAvIFx1NTNENlx1NkQ4OFx1MzAwMWpvYiBcdTY2RjRcdTY1QjBcdUZGMDlcdTY1MzlcdTRFODZcdTVCOUVcdTRGNTNcdUZGMENcbiAgICogXHU0RjQ2IHRpbWVyIFx1NTNFQVx1NTcyOCBzdGFydCAvIHRpY2sgXHU2NUY2XHU0RTBBXHU1RjI2XHVGRjBDXHU1RkM1XHU5ODdCXHU1NzI4XHU4RkQ5XHU5MUNDXHU4ODY1XHU0RTAwXHU2QjIxXHVGRjBDXHU1NDI2XHU1MjE5XHU2NUIwXHU1QjlBXHU2NUY2XHU2QzM4XHU4RkRDXHU0RTBEXHU4OUU2XHU1M0QxXHUzMDAyXG4gICAqL1xuICByZWZyZXNoKCk6IHZvaWRcbn1cblxuLyoqXG4gKiBcdTVFRkFcdTRFMDBcdTRFMkFcdTVCOUFcdTY1RjZcdTU1MjRcdTkxOTJcdTU2NjhcdTMwMDJcbiAqIEBwYXJhbSBvcHRpb25zIFx1ODlDMSBTY2hlZHVsZXJSdW5uZXJPcHRpb25zXHUzMDAyXG4gKiBAcmV0dXJucyBcdTU1MjRcdTkxOTJcdTU2NjhcdTVCOUVcdTRGOEJcdTMwMDJcbiAqL1xuZXhwb3J0IGZ1bmN0aW9uIGNyZWF0ZVNjaGVkdWxlclJ1bm5lcihvcHRpb25zOiBTY2hlZHVsZXJSdW5uZXJPcHRpb25zKTogU2NoZWR1bGVyUnVubmVyIHtcbiAgY29uc3QgeyBzdG9yZSwgbm93LCBkaXNwYXRjaCwgbG9nIH0gPSBvcHRpb25zXG4gIC8qKiBcdTVGNTNcdTUyNERcdTYzMDJcdTU3MjhcdTY1RjZcdTk0OUZcdTRFMEFcdTc2ODQgdGltZXJcdUZGMUJcdTZDQTFcdTY3MDlcdTVGODVcdTg5RTZcdTUzRDFcdTVCOUFcdTY1RjZcdTY1RjZcdTRFM0EgbnVsbFx1MzAwMiAqL1xuICBsZXQgdGltZXI6IFJldHVyblR5cGU8dHlwZW9mIHNldFRpbWVvdXQ+IHwgbnVsbCA9IG51bGxcbiAgLyoqIFx1NjYyRlx1NTQyNlx1NTkwNFx1NEU4RVx1OEZEMFx1ODg0Q1x1NzJCNlx1NjAwMVx1MzAwMiAqL1xuICBsZXQgcnVubmluZyA9IGZhbHNlXG5cbiAgLyoqXG4gICAqIFx1NjMwOVx1NjcwMFx1OEZEMVx1NzY4NCBuZXh0UnVuQXQgXHU5MUNEXHU2NUIwXHU0RTBBXHU1RjI2XHVGRjA4XHU2NzAwXHU1OTFBXHU3QjQ5IE1BWF9XQUlUX01TXHVGRjA5XHUzMDAyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxuICAgKi9cbiAgZnVuY3Rpb24gYXJtKCk6IHZvaWQge1xuICAgIGlmICh0aW1lciAhPT0gbnVsbCkge1xuICAgICAgY2xlYXJUaW1lb3V0KHRpbWVyKVxuICAgICAgdGltZXIgPSBudWxsXG4gICAgfVxuICAgIGlmICghcnVubmluZykgcmV0dXJuXG5cbiAgICBjb25zdCBhdCA9IG5vdygpXG4gICAgbGV0IG5leHQ6IG51bWJlciB8IG51bGwgPSBudWxsXG4gICAgZm9yIChjb25zdCBzY2hlZHVsZXIgb2Ygc3RvcmUuc2NoZWR1bGVycygpKSB7XG4gICAgICBpZiAoc2NoZWR1bGVyLnN0YXR1cyAhPT0gJ2FjdGl2ZScgfHwgc2NoZWR1bGVyLm5leHRSdW5BdCA9PT0gbnVsbCkgY29udGludWVcbiAgICAgIGlmIChuZXh0ID09PSBudWxsIHx8IHNjaGVkdWxlci5uZXh0UnVuQXQgPCBuZXh0KSBuZXh0ID0gc2NoZWR1bGVyLm5leHRSdW5BdFxuICAgIH1cbiAgICBpZiAobmV4dCA9PT0gbnVsbCkgcmV0dXJuXG5cbiAgICBjb25zdCBkZWxheSA9IE1hdGgubWluKE1hdGgubWF4KG5leHQgLSBhdCwgMCksIE1BWF9XQUlUX01TKVxuICAgIHRpbWVyID0gc2V0VGltZW91dCgoKSA9PiB7XG4gICAgICB0aW1lciA9IG51bGxcbiAgICAgIHRpY2soKVxuICAgIH0sIGRlbGF5KVxuICAgIC8vIE5vZGUgXHU3M0FGXHU1ODgzXHU5MUNDIHVucmVmIFx1NjM4OVx1RkYwQ1x1OTA3Rlx1NTE0RFx1NUI5QVx1NjVGNlx1NTY2OFx1NjI4QVx1NUJCRlx1NEUzQlx1OEZEQlx1N0EwQlx1NTQwQVx1NEY0Rlx1RkYwOFx1NkQ0Rlx1ODlDOFx1NTY2OFx1NzNBRlx1NTg4M1x1NkNBMVx1NjcwOVx1NkI2NFx1NjVCOVx1NkNENVx1RkYwOVxuICAgIDsodGltZXIgYXMgdW5rbm93biBhcyB7IHVucmVmPzogKCkgPT4gdm9pZCB9KS51bnJlZj8uKClcbiAgfVxuXG4gIC8qKlxuICAgKiBcdTY4QzBcdTY3RTVcdTVFNzZcdTg5RTZcdTUzRDFcdTYyNDBcdTY3MDlcdTUyMzBcdTY3MUZcdTVCOUFcdTY1RjZcdUZGMENcdTcxMzZcdTU0MEVcdTkxQ0RcdTY1QjBcdTRFMEFcdTVGMjZcdTMwMDJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXG4gICAqL1xuICBmdW5jdGlvbiB0aWNrKCk6IHZvaWQge1xuICAgIGNvbnN0IGF0ID0gbm93KClcbiAgICBjb25zdCBkdWUgPSBzdG9yZS5zY2hlZHVsZXJzKCkuZmlsdGVyKFxuICAgICAgKHNjaGVkdWxlcikgPT5cbiAgICAgICAgc2NoZWR1bGVyLnN0YXR1cyA9PT0gJ2FjdGl2ZScgJiYgc2NoZWR1bGVyLm5leHRSdW5BdCAhPT0gbnVsbCAmJiBzY2hlZHVsZXIubmV4dFJ1bkF0IDw9IGF0LFxuICAgIClcblxuICAgIGZvciAoY29uc3Qgc2NoZWR1bGVyIG9mIGR1ZSkge1xuICAgICAgLy8gXHU1MTVDXHU1RTk1XHU1Qjg4XHU1MzZCXHVGRjFBXHU1MTczXHU4MDU0XHU0RUZCXHU1MkExXHU1REYyXHU3RUQzXHU2NzVGXHVGRjA4XHU2MjE2XHU1REYyXHU0RTBEXHU1QjU4XHU1NzI4XHVGRjA5XHU2NUY2XHU0RTBEXHU1MThEXHU1NTI0XHU5MTkyXHVGRjBDXHU3NkY0XHU2M0E1XHU2MjhBXHU1QjlBXHU2NUY2XHU2NTM2XHU2Mzg5XG4gICAgICBpZiAoc3RvcmUuam9iRW5kZWQoc2NoZWR1bGVyLmpvYklkKSkge1xuICAgICAgICBzdG9yZS51cGRhdGVTY2hlZHVsZXIoc2NoZWR1bGVyLmlkLCB7IHN0YXR1czogJ2VuZGVkJywgbmV4dFJ1bkF0OiBudWxsIH0pXG4gICAgICAgIGxvZygnc2tpcCcsIGBcdTVCOUFcdTY1RjYgJHtzY2hlZHVsZXIuaWR9IFx1NzY4NFx1NTE3M1x1ODA1NFx1NEVGQlx1NTJBMSAke3NjaGVkdWxlci5qb2JJZH0gXHU1REYyXHU3RUQzXHU2NzVGXHVGRjBDXHU4REYzXHU4RkM3XHU1RTc2XHU1MTczXHU5NUVEYClcbiAgICAgICAgY29udGludWVcbiAgICAgIH1cblxuICAgICAgY29uc3Qgam9iSWQgPSBzY2hlZHVsZXIuam9iSWRcbiAgICAgIGNvbnN0IGlzT25jZSA9IHNjaGVkdWxlci50cmlnZ2VyLnR5cGUgPT09ICdvbmNlJ1xuICAgICAgY29uc3QgbmV4dFJ1bkF0ID1cbiAgICAgICAgc2NoZWR1bGVyLnRyaWdnZXIudHlwZSA9PT0gJ2Nyb24nXG4gICAgICAgICAgPyBuZXh0Q3JvblJ1bihzY2hlZHVsZXIudHJpZ2dlci5leHByZXNzaW9uLCBhdCwgc2NoZWR1bGVyLnRyaWdnZXIudGltZXpvbmUpXG4gICAgICAgICAgOiBudWxsXG5cbiAgICAgIHN0b3JlLnVwZGF0ZVNjaGVkdWxlcihzY2hlZHVsZXIuaWQsIHtcbiAgICAgICAgbGFzdFJ1bkF0OiBhdCxcbiAgICAgICAgcnVuQ291bnQ6IHNjaGVkdWxlci5ydW5Db3VudCArIDEsXG4gICAgICAgIG5leHRSdW5BdCxcbiAgICAgICAgLy8gXHU0RTAwXHU2QjIxXHU2MDI3XHU1QjlBXHU2NUY2XHU4OUU2XHU1M0QxXHU1NDBFXHU4MUVBXHU1MkE4XHU3RUQzXHU2NzVGXG4gICAgICAgIC4uLihpc09uY2UgPyB7IHN0YXR1czogJ2VuZGVkJyBhcyBjb25zdCB9IDoge30pLFxuICAgICAgfSlcblxuICAgICAgaWYgKGpvYklkKSB7XG4gICAgICAgIHN0b3JlLmFkZFRvb2xSZXN1bHQoam9iSWQsIHtcbiAgICAgICAgICBuYW1lOiAnc2NoZWR1bGVyJyxcbiAgICAgICAgICBwYXJhbXM6IHsgaWQ6IHNjaGVkdWxlci5pZCB9LFxuICAgICAgICAgIHJldHVybnM6IHsgb2s6IHRydWUsIHRyaWdnZXJBY3Rpb246IHNjaGVkdWxlci50cmlnZ2VyQWN0aW9uLCBuZXh0UnVuQXQgfSxcbiAgICAgICAgICBhdCxcbiAgICAgICAgfSlcbiAgICAgIH1cblxuICAgICAgbG9nKCd3YWtlJywgYFx1NUI5QVx1NjVGNiAke3NjaGVkdWxlci5pZH0gXHU1MjMwXHU3MEI5XHVGRjFBJHtzY2hlZHVsZXIudGl0bGV9XHVGRjA4XHU1MkE4XHU0RjVDXHVGRjFBJHtzY2hlZHVsZXIudHJpZ2dlckFjdGlvbn1cdUZGMDlgKVxuICAgICAgZGlzcGF0Y2goeyBraW5kOiAnc2NoZWR1bGVyJywgc2NoZWR1bGVySWQ6IHNjaGVkdWxlci5pZCwgam9iSWQsIHRyaWdnZXJBY3Rpb246IHNjaGVkdWxlci50cmlnZ2VyQWN0aW9uIH0pXG4gICAgfVxuXG4gICAgYXJtKClcbiAgfVxuXG4gIHJldHVybiB7XG4gICAgc3RhcnQoKSB7XG4gICAgICBydW5uaW5nID0gdHJ1ZVxuICAgICAgYXJtKClcbiAgICB9LFxuXG4gICAgc3RvcCgpIHtcbiAgICAgIHJ1bm5pbmcgPSBmYWxzZVxuICAgICAgaWYgKHRpbWVyICE9PSBudWxsKSB7XG4gICAgICAgIGNsZWFyVGltZW91dCh0aW1lcilcbiAgICAgICAgdGltZXIgPSBudWxsXG4gICAgICB9XG4gICAgfSxcblxuICAgIHRpY2ssXG5cbiAgICByZWZyZXNoKCkge1xuICAgICAgYXJtKClcbiAgICB9LFxuICB9XG59XG4iLCAiLy8gTHVtYSBcdTAwQjcgYWdlbnQtbG9vcCBcdTc2ODRcdTVERTVcdTUxNzdcdTk2QzZcdTMwMDJcbi8vXG4vLyBcdTZBMjFcdTU3OEJcdTUzRUFcdTgwRkRcdTkwMUFcdThGQzdcdThGRDlcdTkxQ0NcdTc2ODRcdTVERTVcdTUxNzdcdTY1MzlcdTUzRDhcdTRFMTZcdTc1NENcdUZGMUFcdTY3RTVcdTRGMUFcdThCREQgLyBcdTY3RTVcdTZEODhcdTYwNkYgLyBcdTVFRkFcdTRFRkJcdTUyQTEgLyBcdTUzRDFcdTZEODhcdTYwNkYgLyBcdTk1RUVcdTRFM0JcdTRFQkEgL1xuLy8gXHU1RUZBXHU4QkEyXHU5NjA1IC8gXHU4OUU2XHU1M0QxXHU4QkEyXHU5NjA1IC8gXHU1RUZBXHU1QjlBXHU2NUY2XHUzMDAyXHU2QkNGXHU0RTJBXHU1REU1XHU1MTc3XHU5MEZEXHU4RkQ0XHU1NkRFXHU3RUFGIEpTT05cdUZGMENsb29wIFx1NEYxQVx1NjI4QVx1NUI4M1x1OEJCMFx1OEZEQlx1NUY1M1x1NTI0RCBKb2IgXHU3Njg0XHU4RDI2XHU2NzJDXHUzMDAyXG4vLyBcdTUzQzJcdTY1NzBcdTY4MjFcdTlBOENcdTU5MzFcdThEMjVcdTRFMERcdTYyOUJcdTVGMDJcdTVFMzhcdUZGMENcdTdFREZcdTRFMDBcdThGRDRcdTU2REUgeyBvazpmYWxzZSwgZXJyb3IgfVx1RkYwQ1x1OEJBOVx1NkEyMVx1NTc4Qlx1ODFFQVx1NURGMVx1NjUzOVx1NkI2M1x1MzAwMlxuXG5pbXBvcnQgdHlwZSB7IENoYXRQcm92aWRlciwgQ29udGFjdCwgU2VuZFRhcmdldCB9IGZyb20gJy4vcG9ydHMuanMnXG5pbXBvcnQgdHlwZSB7IEVudGl0eVN0b3JlIH0gZnJvbSAnLi9zdG9yZS5qcydcbmltcG9ydCB0eXBlIHsgVG9vbFNjaGVtYSB9IGZyb20gJy4vbGxtLmpzJ1xuaW1wb3J0IHR5cGUgeyBKb2JTdGF0ZSwgU2NoZWR1bGVyLCBTY2hlZHVsZXJUcmlnZ2VyLCBTdWJzY3JpcHRpb24sIFN1YnNjcmlwdGlvblRyaWdnZXIsIFdhdGNoU2NvcGUgfSBmcm9tICcuL3R5cGVzLmpzJ1xuaW1wb3J0IHsgREVGQVVMVF9USU1FWk9ORSwgZm9ybWF0Wm9uZWQsIGlzVmFsaWRUaW1lWm9uZSwgbmV4dENyb25SdW4sIHBhcnNlQ3JvbiB9IGZyb20gJy4vY3Jvbi5qcydcblxuLyoqIFx1NEUwMFx1NkIyMVx1NURFNVx1NTE3N1x1NjI2N1x1ODg0Q1x1NzY4NFx1NzNBRlx1NTg4M1x1MzAwMiAqL1xuZXhwb3J0IGludGVyZmFjZSBUb29sUnVudGltZSB7XG4gIC8qKiBRUSBcdTYyQkRcdThDNjFcdUZGMDhcdTUzRDFcdTZEODhcdTYwNkYgLyBcdTY3RTVcdTRGMUFcdThCREQgLyBcdThCRkJcdTUzODZcdTUzRjJcdUZGMDlcdTMwMDIgKi9cbiAgcHJvdmlkZXI6IENoYXRQcm92aWRlclxuICAvKiogXHU1QjlFXHU0RjUzXHU0RUQzXHU1RTkzXHVGRjA4XHU0RUZCXHU1MkExIC8gXHU4QkEyXHU5NjA1XHVGRjA5XHUzMDAyICovXG4gIHN0b3JlOiBFbnRpdHlTdG9yZVxuICAvKiogXHU2NUY2XHU5NDlGXHUzMDAyICovXG4gIG5vdzogKCkgPT4gbnVtYmVyXG4gIC8qKiBcdTVGNTNcdTUyNERcdTU1MjRcdTkxOTJcdTUxNzNcdTgwNTRcdTc2ODRcdTRFRkJcdTUyQTFcdUZGMUJcdTVERTVcdTUxNzdcdTZDQTFcdTYzMDdcdTVCOUEgam9iSWQgXHU2NUY2XHU3NTI4XHU1QjgzXHU1RjUyXHU4RDI2XHUzMDAyICovXG4gIGpvYklkOiBzdHJpbmcgfCBudWxsXG4gIC8qKiBcdTVGNTNcdTUyNERcdTU1MjRcdTkxOTJcdTYyNDBcdTU3MjhcdTRGMUFcdThCRERcdUZGMUJcdTVERTVcdTUxNzdcdTUzQzJcdTY1NzBcdTdGM0FcdTc3MDFcdTY1RjZcdTUxNUNcdTVFOTVcdTMwMDIgKi9cbiAgY2hhdElkOiBzdHJpbmdcbn1cblxuLyoqIFx1NEUwMFx1NkIyMVx1NURFNVx1NTE3N1x1NjI2N1x1ODg0Q1x1NzY4NFx1N0VEM1x1Njc5Q1x1MzAwMiAqL1xuZXhwb3J0IGludGVyZmFjZSBUb29sT3V0Y29tZSB7XG4gIC8qKiBcdThGRDRcdTU2REVcdTdFRDlcdTZBMjFcdTU3OEJcdTc2ODQgSlNPTlx1MzAwMiAqL1xuICByZXR1cm5zOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPlxuICAvKiogXHU4RkQ5XHU2QjIxXHU4QzAzXHU3NTI4XHU1RjUyXHU1QzVFXHU3Njg0IGpvYlx1RkYwOG51bGwgXHU4ODY4XHU3OTNBXHU0RTBEXHU1MTY1XHU4RDI2XHVGRjA5XHUzMDAyICovXG4gIGpvYklkOiBzdHJpbmcgfCBudWxsXG59XG5cbi8qKiBcdTdFRDlcdTZBMjFcdTU3OEJcdTc3MEJcdTc2ODRcdTVERTVcdTUxNzdcdTU4RjBcdTY2MEVcdTUyMTdcdTg4NjhcdTMwMDIgKi9cbmV4cG9ydCBjb25zdCBUT09MX1NDSEVNQVM6IFRvb2xTY2hlbWFbXSA9IFtcbiAge1xuICAgIG5hbWU6ICdxdWVyeUNvbnRhY3RzJyxcbiAgICBkZXNjcmlwdGlvbjpcbiAgICAgICdcdTY3RTVcdThCRTJcdTY3M0FcdTU2NjhcdTRFQkFcdTYyNDBcdTU3MjhcdTc2ODRcdTRGMUFcdThCRERcdUZGMDhcdTdGQTRcdTgwNEEgLyBcdTc5QzFcdTgwNEFcdUZGMDlcdTMwMDJcdTRGMjAgY2hhdElkIFx1NjVGNlx1NUM1NVx1NUYwMFx1OEJFNVx1N0ZBNFx1NjIxMFx1NTQ1OFx1RkYxQlx1NEYyMCBrZXl3b3JkIFx1NjVGNlx1NjMwOVx1NTQwRFx1NUI1N1x1NjIxNiBjaGF0SWQgXHU4RkM3XHU2RUU0XHUzMDAyXHU0RTBEXHU3N0U1XHU5MDUzIGNoYXRJZCBcdTY1RjZcdTUxNDhcdTc1MjhcdTVCODNcdTMwMDInLFxuICAgIHBhcmFtZXRlcnM6IHtcbiAgICAgIHR5cGU6ICdvYmplY3QnLFxuICAgICAgcHJvcGVydGllczoge1xuICAgICAgICBjaGF0SWQ6IHsgdHlwZTogJ3N0cmluZycsIGRlc2NyaXB0aW9uOiAnXHU4OTgxXHU1QzU1XHU1RjAwXHU2MjEwXHU1NDU4XHU3Njg0XHU3RkE0XHU0RjFBXHU4QkREIGlkXHVGRjBDXHU0RjhCXHU1OTgyIGdyb3VwOjMwMDAxJyB9LFxuICAgICAgICBrZXl3b3JkOiB7IHR5cGU6ICdzdHJpbmcnLCBkZXNjcmlwdGlvbjogJ1x1NjMwOVx1N0ZBNFx1NTQwRCAvIFx1NjYzNVx1NzlGMCAvIGNoYXRJZCBcdThGQzdcdTZFRTQnIH0sXG4gICAgICB9LFxuICAgICAgYWRkaXRpb25hbFByb3BlcnRpZXM6IGZhbHNlLFxuICAgIH0sXG4gIH0sXG4gIHtcbiAgICBuYW1lOiAncXVlcnlNZXNzYWdlcycsXG4gICAgZGVzY3JpcHRpb246ICdcdThCRkJcdTUzRDZcdTY3RDBcdTRFMkFcdTRGMUFcdThCRERcdTY3MDBcdThGRDFcdTc2ODRcdTZEODhcdTYwNkZcdTMwMDJcdTUzRUZcdTc1MjhcdTRFOEVcdTc4NkVcdThCQTRcdTRFMEFcdTRFMEJcdTY1ODdcdTYyMTZcdTY4MzhcdTVCRjlcdThCQTJcdTk2MDVcdTY3NjFcdTRFRjZcdTMwMDInLFxuICAgIHBhcmFtZXRlcnM6IHtcbiAgICAgIHR5cGU6ICdvYmplY3QnLFxuICAgICAgcHJvcGVydGllczoge1xuICAgICAgICBjaGF0SWQ6IHsgdHlwZTogJ3N0cmluZycsIGRlc2NyaXB0aW9uOiAnXHU0RjFBXHU4QkREIGlkXHVGRjBDXHU0RjhCXHU1OTgyIGdyb3VwOjMwMDAxIFx1NjIxNiBwcml2YXRlOjEwMDAwJyB9LFxuICAgICAgICBsaW1pdDogeyB0eXBlOiAnbnVtYmVyJywgZGVzY3JpcHRpb246ICdcdTUzRDZcdTY3MDBcdThGRDFcdTU5MUFcdTVDMTFcdTY3NjFcdUZGMENcdTlFRDhcdThCQTQgMjBcdUZGMENcdTY3MDBcdTU5MUEgNTAnIH0sXG4gICAgICAgIGtleXdvcmQ6IHsgdHlwZTogJ3N0cmluZycsIGRlc2NyaXB0aW9uOiAnXHU1M0VBXHU0RkREXHU3NTU5XHU1MzA1XHU1NDJCXHU4QkU1XHU1MTczXHU5NTJFXHU4QkNEXHU3Njg0XHU2RDg4XHU2MDZGJyB9LFxuICAgICAgfSxcbiAgICAgIHJlcXVpcmVkOiBbJ2NoYXRJZCddLFxuICAgICAgYWRkaXRpb25hbFByb3BlcnRpZXM6IGZhbHNlLFxuICAgIH0sXG4gIH0sXG4gIHtcbiAgICBuYW1lOiAncXVlcnlKb2JzJyxcbiAgICBkZXNjcmlwdGlvbjogJ1x1NjdFNVx1OEJFMlx1NEVGQlx1NTJBMVx1NTIxN1x1ODg2OFx1RkYxQlx1NEYyMCBpZCBcdTY1RjZcdTY3RTVcdTUzNTVcdTRFMkFcdTRFRkJcdTUyQTFcdUZGMDhcdTU0MkJcdTVCOENcdTY1NzRcdTVERTVcdTUxNzdcdTYyNjdcdTg4NENcdThEMjZcdTY3MkNcdUZGMDlcdTMwMDInLFxuICAgIHBhcmFtZXRlcnM6IHtcbiAgICAgIHR5cGU6ICdvYmplY3QnLFxuICAgICAgcHJvcGVydGllczogeyBpZDogeyB0eXBlOiAnc3RyaW5nJywgZGVzY3JpcHRpb246ICdcdTRFRkJcdTUyQTEgaWRcdUZGMENcdTRGOEJcdTU5ODIgam9iLTEnIH0gfSxcbiAgICAgIGFkZGl0aW9uYWxQcm9wZXJ0aWVzOiBmYWxzZSxcbiAgICB9LFxuICB9LFxuICB7XG4gICAgbmFtZTogJ2pvYicsXG4gICAgZGVzY3JpcHRpb246XG4gICAgICAnXHU1MjFCXHU1RUZBXHU2MjE2XHU2NkY0XHU2NUIwXHU0RTAwXHU0RTJBXHU5NTdGXHU2NzFGXHU0RUZCXHU1MkExXHUzMDAyXHU0RTBEXHU0RjIwIGlkIFx1ODg2OFx1NzkzQVx1NjVCMFx1NUVGQVx1RkYwOFx1OEZENFx1NTZERVx1NjVCMCBpZFx1RkYwOVx1RkYxQlx1NEYyMCBpZCBcdTg4NjhcdTc5M0FcdTY2RjRcdTY1QjBcdTY0NThcdTg5ODEgLyBcdTcyQjZcdTYwMDFcdTdCNDlcdTVCNTdcdTZCQjVcdTMwMDJcdTUxRTFcdTY2MkZcdTk3MDBcdTg5ODFcdThERThcdTU5MUFcdThGNkVcdTYzQThcdThGREJcdTc2ODRcdTRFOEJcdUZGMENcdTkwRkRcdTVFOTRcdThCRTVcdTVFRkFcdTRFRkJcdTUyQTFcdTMwMDInLFxuICAgIHBhcmFtZXRlcnM6IHtcbiAgICAgIHR5cGU6ICdvYmplY3QnLFxuICAgICAgcHJvcGVydGllczoge1xuICAgICAgICBpZDogeyB0eXBlOiAnc3RyaW5nJywgZGVzY3JpcHRpb246ICdcdTg5ODFcdTY2RjRcdTY1QjBcdTc2ODRcdTRFRkJcdTUyQTEgaWRcdUZGMUJcdTY1QjBcdTVFRkFcdTY1RjZcdTRFMERcdTg5ODFcdTRGMjAnIH0sXG4gICAgICAgIG5hbWU6IHsgdHlwZTogJ3N0cmluZycsIGRlc2NyaXB0aW9uOiAnXHU0RUZCXHU1MkExXHU1NDBEJyB9LFxuICAgICAgICBkZXNjcmlwdGlvbjogeyB0eXBlOiAnc3RyaW5nJywgZGVzY3JpcHRpb246ICdcdTVCOENcdTY1NzRcdTk3MDBcdTZDNDJcdTYzQ0ZcdThGRjAnIH0sXG4gICAgICAgIGFic3RyYWN0OiB7IHR5cGU6ICdzdHJpbmcnLCBkZXNjcmlwdGlvbjogJ1x1NUY1M1x1NTI0RFx1OEZEQlx1NUM1NVx1NjQ1OFx1ODk4MVx1RkYwQ1x1NEY5Qlx1NEUwQlx1NEUwMFx1OEY2RVx1NUZFQlx1OTAxRlx1NjNBNVx1NEUwQScgfSxcbiAgICAgICAgc3RhdGU6IHsgdHlwZTogJ3N0cmluZycsIGVudW06IFsnbmVlZHNfaW5mbycsICdydW5uaW5nJywgJ2RvbmUnLCAnc3RvcHBlZCddLCBkZXNjcmlwdGlvbjogJ1x1NEVGQlx1NTJBMVx1NzJCNlx1NjAwMScgfSxcbiAgICAgIH0sXG4gICAgICBhZGRpdGlvbmFsUHJvcGVydGllczogZmFsc2UsXG4gICAgfSxcbiAgfSxcbiAge1xuICAgIG5hbWU6ICdzZW5kTWVzc2FnZScsXG4gICAgZGVzY3JpcHRpb246ICdcdTVGODBcdTYzMDdcdTVCOUFcdTRGMUFcdThCRERcdTUzRDFcdTRFMDBcdTY3NjFcdTY1ODdcdTVCNTdcdTZEODhcdTYwNkZcdTMwMDJcdTRFMERcdTk3MDBcdTg5ODFcdTU2REVcdTU5MERcdTY1RjZcdTRFMERcdTg5ODFcdThDMDNcdTc1MjhcdTMwMDInLFxuICAgIHBhcmFtZXRlcnM6IHtcbiAgICAgIHR5cGU6ICdvYmplY3QnLFxuICAgICAgcHJvcGVydGllczoge1xuICAgICAgICB0YXJnZXQ6IHtcbiAgICAgICAgICB0eXBlOiAnb2JqZWN0JyxcbiAgICAgICAgICBkZXNjcmlwdGlvbjogJ1x1NTNEMVx1NTIzMFx1NTRFQScsXG4gICAgICAgICAgcHJvcGVydGllczoge1xuICAgICAgICAgICAga2luZDogeyB0eXBlOiAnc3RyaW5nJywgZW51bTogWydncm91cCcsICdwcml2YXRlJ10gfSxcbiAgICAgICAgICAgIGNoYXRJZDogeyB0eXBlOiAnc3RyaW5nJywgZGVzY3JpcHRpb246ICdcdTRGMUFcdThCREQgaWRcdUZGMENcdTRGOEJcdTU5ODIgcHJpdmF0ZToxMDAwMCcgfSxcbiAgICAgICAgICB9LFxuICAgICAgICAgIHJlcXVpcmVkOiBbJ2tpbmQnLCAnY2hhdElkJ10sXG4gICAgICAgICAgYWRkaXRpb25hbFByb3BlcnRpZXM6IGZhbHNlLFxuICAgICAgICB9LFxuICAgICAgICB0ZXh0OiB7IHR5cGU6ICdzdHJpbmcnLCBkZXNjcmlwdGlvbjogJ1x1NkQ4OFx1NjA2Rlx1NTE4NVx1NUJCOScgfSxcbiAgICAgIH0sXG4gICAgICByZXF1aXJlZDogWyd0YXJnZXQnLCAndGV4dCddLFxuICAgICAgYWRkaXRpb25hbFByb3BlcnRpZXM6IGZhbHNlLFxuICAgIH0sXG4gIH0sXG4gIHtcbiAgICBuYW1lOiAnYXNrJyxcbiAgICBkZXNjcmlwdGlvbjpcbiAgICAgICdcdTU0MTFcdTY3RDBcdTRFQkFcdTYzRDBcdTk1RUVcdTVFNzZcdTdCNDlcdTVGODVcdTU2REVcdTU5MERcdUZGMUFcdTUzRDFcdTUxRkFcdTk1RUVcdTk4OThcdUZGMENcdTU0MENcdTY1RjZcdTUyMUJcdTVFRkFcdTRFMDBcdTRFMkEgcmVwbHkgXHU4QkEyXHU5NjA1XHVGRjBDXHU1QkY5XHU2NUI5XHU1NkRFXHU1OTBEXHU1NDBFXHU4MUVBXHU1MkE4XHU1NTI0XHU5MTkyXHU1RTc2XHU3RUU3XHU3RUVEXHU2M0E4XHU4RkRCIGpvYlx1MzAwMlx1OTcwMFx1ODk4MVx1NEUzQlx1NEVCQVx1Nzg2RVx1OEJBNFx1NEZFMVx1NjA2Rlx1NjVGNlx1NEYxOFx1NTE0OFx1NzUyOFx1NUI4M1x1MzAwMicsXG4gICAgcGFyYW1ldGVyczoge1xuICAgICAgdHlwZTogJ29iamVjdCcsXG4gICAgICBwcm9wZXJ0aWVzOiB7XG4gICAgICAgIGpvYklkOiB7IHR5cGU6ICdzdHJpbmcnLCBkZXNjcmlwdGlvbjogJ1x1NTE3M1x1ODA1NFx1NEVGQlx1NTJBMSBpZCcgfSxcbiAgICAgICAgdGFyZ2V0OiB7XG4gICAgICAgICAgdHlwZTogJ29iamVjdCcsXG4gICAgICAgICAgZGVzY3JpcHRpb246ICdcdTk1RUVcdThDMDEnLFxuICAgICAgICAgIHByb3BlcnRpZXM6IHtcbiAgICAgICAgICAgIGtpbmQ6IHsgdHlwZTogJ3N0cmluZycsIGVudW06IFsnZ3JvdXAnLCAncHJpdmF0ZSddIH0sXG4gICAgICAgICAgICBjaGF0SWQ6IHsgdHlwZTogJ3N0cmluZycgfSxcbiAgICAgICAgICB9LFxuICAgICAgICAgIHJlcXVpcmVkOiBbJ2tpbmQnLCAnY2hhdElkJ10sXG4gICAgICAgICAgYWRkaXRpb25hbFByb3BlcnRpZXM6IGZhbHNlLFxuICAgICAgICB9LFxuICAgICAgICB0ZXh0OiB7IHR5cGU6ICdzdHJpbmcnLCBkZXNjcmlwdGlvbjogJ1x1OTVFRVx1OTg5OFx1NTE4NVx1NUJCOScgfSxcbiAgICAgICAgcmVwbHlTY29wZToge1xuICAgICAgICAgIHR5cGU6ICdvYmplY3QnLFxuICAgICAgICAgIGRlc2NyaXB0aW9uOiAnXHU3NkQxXHU1NDJDXHU1NEVBXHU5MUNDXHU3Njg0XHU1NkRFXHU1OTBEXHVGRjFCXHU3RjNBXHU3NzAxXHU3QjQ5XHU0RThFIHRhcmdldCcsXG4gICAgICAgICAgcHJvcGVydGllczoge1xuICAgICAgICAgICAga2luZDogeyB0eXBlOiAnc3RyaW5nJywgZW51bTogWydncm91cCcsICdwcml2YXRlJ10gfSxcbiAgICAgICAgICAgIGNoYXRJZDogeyB0eXBlOiAnc3RyaW5nJyB9LFxuICAgICAgICAgICAgc2VuZGVyczoge1xuICAgICAgICAgICAgICB0eXBlOiAnYXJyYXknLFxuICAgICAgICAgICAgICBpdGVtczogeyB0eXBlOiAnc3RyaW5nJyB9LFxuICAgICAgICAgICAgICBkZXNjcmlwdGlvbjogJ1x1NTNFQVx1NzZEMVx1NTQyQ1x1OEZEOVx1NEU5QiBRUSBcdTUzRjdcdUZGMUJcdTRFMERcdTRGMjBcdTg4NjhcdTc5M0FcdTRFMERcdTk2NTBcdTUyMzZcdUZGMENcdTdBN0FcdTY1NzBcdTdFQzRcdTg4NjhcdTc5M0FcdTRFRkJcdTYxMEZcdTRFQkEnLFxuICAgICAgICAgICAgfSxcbiAgICAgICAgICB9LFxuICAgICAgICAgIHJlcXVpcmVkOiBbJ2tpbmQnLCAnY2hhdElkJ10sXG4gICAgICAgICAgYWRkaXRpb25hbFByb3BlcnRpZXM6IGZhbHNlLFxuICAgICAgICB9LFxuICAgICAgfSxcbiAgICAgIHJlcXVpcmVkOiBbJ2pvYklkJywgJ3RhcmdldCcsICd0ZXh0J10sXG4gICAgICBhZGRpdGlvbmFsUHJvcGVydGllczogZmFsc2UsXG4gICAgfSxcbiAgfSxcbiAge1xuICAgIG5hbWU6ICdzdWJzY3JpcHRpb24nLFxuICAgIGRlc2NyaXB0aW9uOlxuICAgICAgJ1x1NTIxQlx1NUVGQSAvIFx1NjdFNVx1OEJFMiAvIFx1NTNENlx1NkQ4OFx1OEJBMlx1OTYwNVx1MzAwMlx1NEUwRFx1NEYyMCBpZCBcdTg4NjhcdTc5M0FcdTY1QjBcdTVFRkFcdUZGMUJcdTRGMjAgaWQgXHU4ODY4XHU3OTNBXHU2N0U1XHU4QkUyXHVGRjBDXHU0RjIwIGlkICsgc3RhdHVzPWVuZGVkIFx1ODg2OFx1NzkzQVx1NTNENlx1NkQ4OFx1MzAwMlx1OEJBMlx1OTYwNVx1NzUyOFx1NEU4RVx1NzZFRlx1NEY0Rlx1NjdEMFx1NEUyQVx1NEYxQVx1OEJERFx1NzY4NFx1NTQwRVx1N0VFRFx1NkQ4OFx1NjA2Rlx1RkYxQWtleXdvcmQgXHU3NTMxXHU3QTBCXHU1RThGXHU2NzNBXHU2OEIwXHU1MzM5XHU5MTREXHVGRjA4a2V5d29yZHMgXHU0RTNBXHU3QTdBXHU4ODY4XHU3OTNBXHU0RUZCXHU2MTBGXHU2RDg4XHU2MDZGXHVGRjA5XHVGRjFCc2VtYW50aWMgLyByZXBseSBcdTc1MzFcdTRGNjBcdTU3MjhcdTY1MzZcdTUyMzBcdTZEODhcdTYwNkZcdTY1RjZcdTUyMjRcdTY1QURcdTY2MkZcdTU0MjZcdTU0N0RcdTRFMkRcdTMwMDInLFxuICAgIHBhcmFtZXRlcnM6IHtcbiAgICAgIHR5cGU6ICdvYmplY3QnLFxuICAgICAgcHJvcGVydGllczoge1xuICAgICAgICBpZDogeyB0eXBlOiAnc3RyaW5nJywgZGVzY3JpcHRpb246ICdcdTg5ODFcdTY3RTVcdThCRTIgLyBcdTUzRDZcdTZEODhcdTc2ODRcdThCQTJcdTk2MDUgaWRcdUZGMUJcdTY1QjBcdTVFRkFcdTY1RjZcdTRFMERcdTg5ODFcdTRGMjAnIH0sXG4gICAgICAgIHN0YXR1czogeyB0eXBlOiAnc3RyaW5nJywgZW51bTogWydlbmRlZCddLCBkZXNjcmlwdGlvbjogJ1x1NEYyMCBlbmRlZCBcdTg4NjhcdTc5M0FcdTUzRDZcdTZEODhcdThCRTVcdThCQTJcdTk2MDUnIH0sXG4gICAgICAgIHRpdGxlOiB7IHR5cGU6ICdzdHJpbmcnLCBkZXNjcmlwdGlvbjogJ1x1NEUwMFx1NTNFNVx1OEJERFx1NjgwN1x1OTg5OFx1RkYwQ1x1OEJGNFx1NjYwRVx1NTcyOFx1N0I0OVx1NEVDMFx1NEU0OCcgfSxcbiAgICAgICAgam9iSWQ6IHsgdHlwZTogJ3N0cmluZycsIGRlc2NyaXB0aW9uOiAnXHU1MTczXHU4MDU0XHU0RUZCXHU1MkExIGlkXHVGRjFCXHU3RjNBXHU3NzAxXHU3NTI4XHU1RjUzXHU1MjREXHU0RUZCXHU1MkExJyB9LFxuICAgICAgICBzY29wZToge1xuICAgICAgICAgIHR5cGU6ICdhcnJheScsXG4gICAgICAgICAgZGVzY3JpcHRpb246ICdcdTc2RDFcdTU0MkNcdTgzMDNcdTU2RjRcdUZGMDhcdTU5MUFcdTRFMkFcdTRGMUFcdThCRERcdTUzRDZcdTVFNzZcdTk2QzZcdUZGMDknLFxuICAgICAgICAgIGl0ZW1zOiB7XG4gICAgICAgICAgICB0eXBlOiAnb2JqZWN0JyxcbiAgICAgICAgICAgIHByb3BlcnRpZXM6IHtcbiAgICAgICAgICAgICAga2luZDogeyB0eXBlOiAnc3RyaW5nJywgZW51bTogWydncm91cCcsICdwcml2YXRlJ10gfSxcbiAgICAgICAgICAgICAgY2hhdElkOiB7IHR5cGU6ICdzdHJpbmcnIH0sXG4gICAgICAgICAgICAgIHNlbmRlcnM6IHtcbiAgICAgICAgICAgICAgICB0eXBlOiAnYXJyYXknLFxuICAgICAgICAgICAgICAgIGl0ZW1zOiB7IHR5cGU6ICdzdHJpbmcnIH0sXG4gICAgICAgICAgICAgICAgZGVzY3JpcHRpb246ICdcdTUzRUFcdTc2RDFcdTU0MkNcdThGRDlcdTRFOUIgUVEgXHU1M0Y3XHVGRjFCXHU0RTBEXHU0RjIwXHU4ODY4XHU3OTNBXHU0RTBEXHU5NjUwXHU1MjM2XHVGRjBDXHU3QTdBXHU2NTcwXHU3RUM0XHU4ODY4XHU3OTNBXHU0RUZCXHU2MTBGXHU0RUJBJyxcbiAgICAgICAgICAgICAgfSxcbiAgICAgICAgICAgIH0sXG4gICAgICAgICAgICByZXF1aXJlZDogWydraW5kJywgJ2NoYXRJZCddLFxuICAgICAgICAgICAgYWRkaXRpb25hbFByb3BlcnRpZXM6IGZhbHNlLFxuICAgICAgICAgIH0sXG4gICAgICAgIH0sXG4gICAgICAgIHRyaWdnZXI6IHtcbiAgICAgICAgICB0eXBlOiAnb2JqZWN0JyxcbiAgICAgICAgICBkZXNjcmlwdGlvbjogJ1x1ODlFNlx1NTNEMVx1Njc2MVx1NEVGNicsXG4gICAgICAgICAgcHJvcGVydGllczoge1xuICAgICAgICAgICAgdHlwZTogeyB0eXBlOiAnc3RyaW5nJywgZW51bTogWydrZXl3b3JkJywgJ3NlbWFudGljJywgJ3JlcGx5J10gfSxcbiAgICAgICAgICAgIGtleXdvcmRzOiB7IHR5cGU6ICdhcnJheScsIGl0ZW1zOiB7IHR5cGU6ICdzdHJpbmcnIH0sIGRlc2NyaXB0aW9uOiAndHlwZT1rZXl3b3JkIFx1NjVGNlx1NEY3Rlx1NzUyOCcgfSxcbiAgICAgICAgICAgIGluc3RydWN0aW9uOiB7IHR5cGU6ICdzdHJpbmcnLCBkZXNjcmlwdGlvbjogJ3R5cGU9c2VtYW50aWMvcmVwbHkgXHU2NUY2XHU0RjdGXHU3NTI4XHVGRjFBXHU4RkQ5XHU2NzYxXHU2RDg4XHU2MDZGXHU2NjJGXHU1NDI2XHU2RUUxXHU4REIzXHU4QkU1XHU2NzYxXHU0RUY2JyB9LFxuICAgICAgICAgICAgbWlkOiB7IHR5cGU6ICdzdHJpbmcnLCBkZXNjcmlwdGlvbjogJ3R5cGU9cmVwbHkgXHU2NUY2XHU0RjdGXHU3NTI4XHVGRjFBXHU1NkRFXHU1OTBEXHU1NEVBXHU2NzYxXHU2RDg4XHU2MDZGJyB9LFxuICAgICAgICAgIH0sXG4gICAgICAgICAgcmVxdWlyZWQ6IFsndHlwZSddLFxuICAgICAgICAgIGFkZGl0aW9uYWxQcm9wZXJ0aWVzOiBmYWxzZSxcbiAgICAgICAgfSxcbiAgICAgICAgb25jZTogeyB0eXBlOiAnYm9vbGVhbicsIGRlc2NyaXB0aW9uOiAnXHU1M0VBXHU4OUU2XHU1M0QxXHU0RTAwXHU2QjIxXHVGRjFGXHU5RUQ4XHU4QkE0IGZhbHNlJyB9LFxuICAgICAgICB0cmlnZ2VyQWN0aW9uOiB7IHR5cGU6ICdzdHJpbmcnLCBkZXNjcmlwdGlvbjogJ1x1NTQ3RFx1NEUyRFx1NTQwRVx1NEVBNFx1N0VEOSBhZ2VudCBcdTc2ODRcdTRFMEJcdTRFMDBcdTZCNjVcdTYzMDdcdTRFRTRcdUZGMENcdTRGOEJcdTU5ODJcdTMwMENcdTkwMUFcdTc3RTUgbWFzdGVyXHUzMDBEJyB9LFxuICAgICAgfSxcbiAgICAgIGFkZGl0aW9uYWxQcm9wZXJ0aWVzOiBmYWxzZSxcbiAgICB9LFxuICB9LFxuICB7XG4gICAgbmFtZTogJ3RyaWdnZXJTdWJzY3JpcHRpb24nLFxuICAgIGRlc2NyaXB0aW9uOiAnXHU2MjhBXHU0RTAwXHU0RTJBXHU4QkEyXHU5NjA1XHU2ODA3XHU4QkIwXHU0RTNBXHU1REYyXHU4OUU2XHU1M0QxXHVGRjBDXHU1RTc2XHU1M0Q2XHU1NkRFXHU1QjgzXHU3Njg0IHRyaWdnZXJBY3Rpb25cdTMwMDJcdTRFQzVcdTVGNTNcdTVGNTNcdTUyNERcdTZEODhcdTYwNkZcdTc4NkVcdTVCOUVcdTZFRTFcdThEQjNcdThCQTJcdTk2MDVcdTY3NjFcdTRFRjZcdTY1RjZcdThDMDNcdTc1MjhcdTMwMDInLFxuICAgIHBhcmFtZXRlcnM6IHtcbiAgICAgIHR5cGU6ICdvYmplY3QnLFxuICAgICAgcHJvcGVydGllczogeyBpZDogeyB0eXBlOiAnc3RyaW5nJywgZGVzY3JpcHRpb246ICdcdThCQTJcdTk2MDUgaWQnIH0gfSxcbiAgICAgIHJlcXVpcmVkOiBbJ2lkJ10sXG4gICAgICBhZGRpdGlvbmFsUHJvcGVydGllczogZmFsc2UsXG4gICAgfSxcbiAgfSxcbiAge1xuICAgIG5hbWU6ICdzY2hlZHVsZXInLFxuICAgIGRlc2NyaXB0aW9uOlxuICAgICAgJ1x1NTIxQlx1NUVGQSAvIFx1NjdFNVx1OEJFMiAvIFx1NTNENlx1NkQ4OFx1NUI5QVx1NjVGNlx1NTUyNFx1OTE5Mlx1MzAwMlx1NEUwRFx1NEYyMCBpZCBcdTg4NjhcdTc5M0FcdTY1QjBcdTVFRkFcdUZGMUJcdTRGMjAgaWQgXHU4ODY4XHU3OTNBXHU2N0U1XHU4QkUyXHVGRjBDXHU0RjIwIGlkICsgc3RhdHVzPWVuZGVkIFx1ODg2OFx1NzkzQVx1NTNENlx1NkQ4OFx1MzAwMm9uY2UgXHU3NTI4XHU3RUREXHU1QkY5XHU2QkVCXHU3OUQyXHU2NUY2XHU5NUY0XHU2MjMzXHVGRjFCY3JvbiBcdTc1MjggNSBcdTZCQjVcdTg4NjhcdThGQkVcdTVGMEZcdUZGMDhcdTUyMDYgXHU2NUY2IFx1NjVFNSBcdTY3MDggXHU1NDY4XHVGRjA5XHVGRjBDXHU2MzA5IEFzaWEvU2hhbmdoYWlcdTMwMDJcdThGRDRcdTU2REVcdTUwM0NcdTkxQ0NcdTc2ODQgbmV4dFJ1bkF0IC8gbmV4dFJ1bkF0TG9jYWwgXHU3NTI4XHU0RThFXHU2ODM4XHU1QkY5XHU2NUY2XHU5NUY0XHU2NjJGXHU1NDI2XHU2MzYyXHU3Qjk3XHU2QjYzXHU3ODZFXHUzMDAyJyxcbiAgICBwYXJhbWV0ZXJzOiB7XG4gICAgICB0eXBlOiAnb2JqZWN0JyxcbiAgICAgIHByb3BlcnRpZXM6IHtcbiAgICAgICAgaWQ6IHsgdHlwZTogJ3N0cmluZycsIGRlc2NyaXB0aW9uOiAnXHU4OTgxXHU2N0U1XHU4QkUyIC8gXHU1M0Q2XHU2RDg4XHU3Njg0XHU1QjlBXHU2NUY2IGlkXHVGRjFCXHU2NUIwXHU1RUZBXHU2NUY2XHU0RTBEXHU4OTgxXHU0RjIwJyB9LFxuICAgICAgICBzdGF0dXM6IHsgdHlwZTogJ3N0cmluZycsIGVudW06IFsnZW5kZWQnXSwgZGVzY3JpcHRpb246ICdcdTRGMjAgZW5kZWQgXHU4ODY4XHU3OTNBXHU1M0Q2XHU2RDg4XHU4QkU1XHU1QjlBXHU2NUY2JyB9LFxuICAgICAgICB0aXRsZTogeyB0eXBlOiAnc3RyaW5nJywgZGVzY3JpcHRpb246ICdcdTRFMDBcdTUzRTVcdThCRERcdTY4MDdcdTk4OThcdUZGMENcdThCRjRcdTY2MEVcdThGRDlcdTRFMkFcdTVCOUFcdTY1RjZcdTU3MjhcdTdCNDlcdTRFQzBcdTRFNDgnIH0sXG4gICAgICAgIGpvYklkOiB7IHR5cGU6ICdzdHJpbmcnLCBkZXNjcmlwdGlvbjogJ1x1NTE3M1x1ODA1NFx1NEVGQlx1NTJBMSBpZFx1RkYxQlx1N0YzQVx1NzcwMVx1NzUyOFx1NUY1M1x1NTI0RFx1NEVGQlx1NTJBMScgfSxcbiAgICAgICAgdHJpZ2dlcjoge1xuICAgICAgICAgIHR5cGU6ICdvYmplY3QnLFxuICAgICAgICAgIGRlc2NyaXB0aW9uOiAnXHU4OUU2XHU1M0QxXHU2NzYxXHU0RUY2JyxcbiAgICAgICAgICBwcm9wZXJ0aWVzOiB7XG4gICAgICAgICAgICB0eXBlOiB7IHR5cGU6ICdzdHJpbmcnLCBlbnVtOiBbJ29uY2UnLCAnY3JvbiddIH0sXG4gICAgICAgICAgICBhdDogeyB0eXBlOiAnbnVtYmVyJywgZGVzY3JpcHRpb246ICd0eXBlPW9uY2VcdUZGMUFcdTg5RTZcdTUzRDFcdTY1RjZcdTk1RjRcdUZGMDhcdTZCRUJcdTc5RDJcdTY1RjZcdTk1RjRcdTYyMzNcdUZGMENcdTVGQzVcdTk4N0JcdTU3MjhcdTY3MkFcdTY3NjVcdUZGMDknIH0sXG4gICAgICAgICAgICBleHByZXNzaW9uOiB7IHR5cGU6ICdzdHJpbmcnLCBkZXNjcmlwdGlvbjogJ3R5cGU9Y3Jvblx1RkYxQTUgXHU2QkI1XHU4ODY4XHU4RkJFXHU1RjBGXHVGRjBDXHU0RjhCXHU1OTgyIFwiMCA5ICogKiAxLTVcIicgfSxcbiAgICAgICAgICAgIHRpbWV6b25lOiB7IHR5cGU6ICdzdHJpbmcnLCBkZXNjcmlwdGlvbjogJ3R5cGU9Y3Jvblx1RkYxQUlBTkEgXHU2NUY2XHU1MzNBXHVGRjBDXHU3RjNBXHU3NzAxIEFzaWEvU2hhbmdoYWknIH0sXG4gICAgICAgICAgfSxcbiAgICAgICAgICByZXF1aXJlZDogWyd0eXBlJ10sXG4gICAgICAgICAgYWRkaXRpb25hbFByb3BlcnRpZXM6IGZhbHNlLFxuICAgICAgICB9LFxuICAgICAgICB0cmlnZ2VyQWN0aW9uOiB7IHR5cGU6ICdzdHJpbmcnLCBkZXNjcmlwdGlvbjogJ1x1NTIzMFx1NzBCOVx1NTQwRVx1NEVBNFx1N0VEOSBhZ2VudCBcdTc2ODRcdTRFMEJcdTRFMDBcdTZCNjVcdTYzMDdcdTRFRTRcdUZGMENcdTRGOEJcdTU5ODJcdTMwMENcdTYzRDBcdTkxOTIgbWFzdGVyXHUzMDBEJyB9LFxuICAgICAgfSxcbiAgICAgIGFkZGl0aW9uYWxQcm9wZXJ0aWVzOiBmYWxzZSxcbiAgICB9LFxuICB9LFxuXVxuXG4vKipcbiAqIFx1NjI2N1x1ODg0Q1x1NEUwMFx1NEUyQVx1NURFNVx1NTE3N1x1MzAwMlxuICogQHBhcmFtIG5hbWUgXHU1REU1XHU1MTc3XHU1NDBEXHVGRjA4XHU0RTBFIFRPT0xfU0NIRU1BUyBcdTVCRjlcdTVFOTRcdUZGMDlcdTMwMDJcbiAqIEBwYXJhbSBhcmdzIFx1NkEyMVx1NTc4Qlx1N0VEOVx1NzY4NFx1NTNDMlx1NjU3MFx1MzAwMlxuICogQHBhcmFtIHJ1bnRpbWUgXHU2MjY3XHU4ODRDXHU3M0FGXHU1ODgzXHUzMDAyXG4gKiBAcmV0dXJucyBcdThGRDRcdTU2REVcdTdFRDlcdTZBMjFcdTU3OEJcdTc2ODQgSlNPTiArIFx1NUY1Mlx1NUM1RVx1NEVGQlx1NTJBMVx1MzAwMlxuICovXG5leHBvcnQgYXN5bmMgZnVuY3Rpb24gcnVuVG9vbChuYW1lOiBzdHJpbmcsIGFyZ3M6IFJlY29yZDxzdHJpbmcsIHVua25vd24+LCBydW50aW1lOiBUb29sUnVudGltZSk6IFByb21pc2U8VG9vbE91dGNvbWU+IHtcbiAgc3dpdGNoIChuYW1lKSB7XG4gICAgY2FzZSAncXVlcnlDb250YWN0cyc6XG4gICAgICByZXR1cm4gcXVlcnlDb250YWN0cyhhcmdzLCBydW50aW1lKVxuICAgIGNhc2UgJ3F1ZXJ5TWVzc2FnZXMnOlxuICAgICAgcmV0dXJuIHF1ZXJ5TWVzc2FnZXMoYXJncywgcnVudGltZSlcbiAgICBjYXNlICdxdWVyeUpvYnMnOlxuICAgICAgcmV0dXJuIHF1ZXJ5Sm9icyhhcmdzLCBydW50aW1lKVxuICAgIGNhc2UgJ2pvYic6XG4gICAgICByZXR1cm4gdXBzZXJ0Sm9iKGFyZ3MsIHJ1bnRpbWUpXG4gICAgY2FzZSAnc2VuZE1lc3NhZ2UnOlxuICAgICAgcmV0dXJuIHNlbmRNZXNzYWdlKGFyZ3MsIHJ1bnRpbWUpXG4gICAgY2FzZSAnYXNrJzpcbiAgICAgIHJldHVybiBhc2soYXJncywgcnVudGltZSlcbiAgICBjYXNlICdzdWJzY3JpcHRpb24nOlxuICAgICAgcmV0dXJuIHVwc2VydFN1YnNjcmlwdGlvbihhcmdzLCBydW50aW1lKVxuICAgIGNhc2UgJ3RyaWdnZXJTdWJzY3JpcHRpb24nOlxuICAgICAgcmV0dXJuIHRyaWdnZXJTdWJzY3JpcHRpb24oYXJncywgcnVudGltZSlcbiAgICBjYXNlICdzY2hlZHVsZXInOlxuICAgICAgcmV0dXJuIHVwc2VydFNjaGVkdWxlcihhcmdzLCBydW50aW1lKVxuICAgIGRlZmF1bHQ6XG4gICAgICByZXR1cm4gZmFpbChgXHU2NzJBXHU3N0U1XHU1REU1XHU1MTc3XHVGRjFBJHtuYW1lfWApXG4gIH1cbn1cblxuLyoqXG4gKiBcdTY3RTVcdTRGMUFcdThCREQgLyBcdTdGQTRcdTYyMTBcdTU0NThcdTMwMDJcbiAqIEBwYXJhbSBhcmdzIFx1ODlDMSBUT09MX1NDSEVNQVNcdTMwMDJcbiAqIEBwYXJhbSBydW50aW1lIFx1NjI2N1x1ODg0Q1x1NzNBRlx1NTg4M1x1MzAwMlxuICogQHJldHVybnMgXHU0RjFBXHU4QkREXHU2MjE2XHU2MjEwXHU1NDU4XHU1MjE3XHU4ODY4XHUzMDAyXG4gKi9cbmZ1bmN0aW9uIHF1ZXJ5Q29udGFjdHMoYXJnczogUmVjb3JkPHN0cmluZywgdW5rbm93bj4sIHJ1bnRpbWU6IFRvb2xSdW50aW1lKTogVG9vbE91dGNvbWUge1xuICBjb25zdCBjaGF0SWQgPSBhc1RleHQoYXJncy5jaGF0SWQpXG4gIGlmIChjaGF0SWQpIHtcbiAgICBjb25zdCBtZW1iZXJzID0gcnVudGltZS5wcm92aWRlci5saXN0TWVtYmVycyhjaGF0SWQpXG4gICAgaWYgKCFtZW1iZXJzKSByZXR1cm4gZmFpbChgXHU0RTBEXHU2NjJGXHU3RkE0XHU0RjFBXHU4QkREXHU2MjE2XHU0RTBEXHU1QjU4XHU1NzI4XHVGRjFBJHtjaGF0SWR9YClcbiAgICByZXR1cm4gb2soeyBjaGF0SWQsIG1lbWJlcnM6IG1lbWJlcnMubWFwKGNvbnRhY3RWaWV3KSB9KVxuICB9XG4gIGNvbnN0IGtleXdvcmQgPSBhc1RleHQoYXJncy5rZXl3b3JkKS50b0xvd2VyQ2FzZSgpXG4gIGNvbnN0IGNoYXRzID0gcnVudGltZS5wcm92aWRlclxuICAgIC5saXN0Q29udGFjdHMoKVxuICAgIC5maWx0ZXIoKGNvbnRhY3QpID0+ICFrZXl3b3JkIHx8IGNvbnRhY3QubmFtZS50b0xvd2VyQ2FzZSgpLmluY2x1ZGVzKGtleXdvcmQpIHx8IGNvbnRhY3QuY2hhdElkLnRvTG93ZXJDYXNlKCkuaW5jbHVkZXMoa2V5d29yZCkpXG4gIHJldHVybiBvayh7IGNoYXRzOiBjaGF0cy5tYXAoY29udGFjdFZpZXcpIH0pXG59XG5cbi8qKlxuICogXHU4QkZCXHU0RjFBXHU4QkREXHU1Mzg2XHU1M0YyXHUzMDAyXG4gKiBAcGFyYW0gYXJncyBcdTg5QzEgVE9PTF9TQ0hFTUFTXHUzMDAyXG4gKiBAcGFyYW0gcnVudGltZSBcdTYyNjdcdTg4NENcdTczQUZcdTU4ODNcdTMwMDJcbiAqIEByZXR1cm5zIFx1NkQ4OFx1NjA2Rlx1NTIxN1x1ODg2OFx1RkYwOFx1NURGMlx1ODEzMVx1NTNCQlx1NTE4NVx1OTBFOFx1NUI1N1x1NkJCNVx1RkYwOVx1MzAwMlxuICovXG5mdW5jdGlvbiBxdWVyeU1lc3NhZ2VzKGFyZ3M6IFJlY29yZDxzdHJpbmcsIHVua25vd24+LCBydW50aW1lOiBUb29sUnVudGltZSk6IFRvb2xPdXRjb21lIHtcbiAgY29uc3QgY2hhdElkID0gYXNUZXh0KGFyZ3MuY2hhdElkKVxuICBpZiAoIWNoYXRJZCkgcmV0dXJuIGZhaWwoJ2NoYXRJZCBcdTRFMERcdTgwRkRcdTRFM0FcdTdBN0EnKVxuICBjb25zdCBsaW1pdCA9IGNsYW1wTnVtYmVyKGFyZ3MubGltaXQsIDIwLCAxLCA1MClcbiAgY29uc3Qga2V5d29yZCA9IGFzVGV4dChhcmdzLmtleXdvcmQpXG4gIGNvbnN0IHJlY29yZHMgPSBydW50aW1lLnByb3ZpZGVyXG4gICAgLnJlYWRNZXNzYWdlcyhjaGF0SWQsIGxpbWl0KVxuICAgIC5maWx0ZXIoKHJlY29yZCkgPT4gIWtleXdvcmQgfHwgcmVjb3JkLnRleHQuaW5jbHVkZXMoa2V5d29yZCkpXG4gIHJldHVybiBvayh7XG4gICAgY2hhdElkLFxuICAgIG1lc3NhZ2VzOiByZWNvcmRzLm1hcCgocmVjb3JkKSA9PiAoe1xuICAgICAgYXQ6IHJlY29yZC5hdCxcbiAgICAgIHVpZDogcmVjb3JkLnVpZCxcbiAgICAgIG5pY2s6IHJlY29yZC5uaWNrLFxuICAgICAgcm9sZTogcmVjb3JkLnJvbGUsXG4gICAgICB0ZXh0OiByZWNvcmQucmVjYWxsZWQgPyAnXHVGRjA4XHU1REYyXHU2NEE0XHU1NkRFXHVGRjA5JyA6IHJlY29yZC50ZXh0LFxuICAgICAgYXRCb3Q6IHJlY29yZC5hdEJvdCxcbiAgICB9KSksXG4gIH0pXG59XG5cbi8qKlxuICogXHU2N0U1XHU0RUZCXHU1MkExXHUzMDAyXG4gKiBAcGFyYW0gYXJncyBcdTg5QzEgVE9PTF9TQ0hFTUFTXHUzMDAyXG4gKiBAcGFyYW0gcnVudGltZSBcdTYyNjdcdTg4NENcdTczQUZcdTU4ODNcdTMwMDJcbiAqIEByZXR1cm5zIFx1NEVGQlx1NTJBMVx1NTIxN1x1ODg2OFx1NjIxNlx1NTM1NVx1NEUyQVx1NEVGQlx1NTJBMVx1MzAwMlxuICovXG5mdW5jdGlvbiBxdWVyeUpvYnMoYXJnczogUmVjb3JkPHN0cmluZywgdW5rbm93bj4sIHJ1bnRpbWU6IFRvb2xSdW50aW1lKTogVG9vbE91dGNvbWUge1xuICBjb25zdCBpZCA9IGFzVGV4dChhcmdzLmlkKVxuICBpZiAoaWQpIHtcbiAgICBjb25zdCBqb2IgPSBydW50aW1lLnN0b3JlLmpvYihpZClcbiAgICByZXR1cm4gam9iID8gb2soeyBqb2IgfSkgOiBmYWlsKGBcdTRFRkJcdTUyQTFcdTRFMERcdTVCNThcdTU3MjhcdUZGMUEke2lkfWApXG4gIH1cbiAgcmV0dXJuIG9rKHsgam9iczogcnVudGltZS5zdG9yZS5qb2JzKCkgfSlcbn1cblxuLyoqXG4gKiBcdTY1QjBcdTVFRkFcdTYyMTZcdTY2RjRcdTY1QjBcdTRFRkJcdTUyQTFcdTMwMDJcbiAqIEBwYXJhbSBhcmdzIFx1ODlDMSBUT09MX1NDSEVNQVNcdTMwMDJcbiAqIEBwYXJhbSBydW50aW1lIFx1NjI2N1x1ODg0Q1x1NzNBRlx1NTg4M1x1MzAwMlxuICogQHJldHVybnMgXHU0RUZCXHU1MkExIGlkXHUzMDAyXG4gKi9cbmZ1bmN0aW9uIHVwc2VydEpvYihhcmdzOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiwgcnVudGltZTogVG9vbFJ1bnRpbWUpOiBUb29sT3V0Y29tZSB7XG4gIGNvbnN0IGlkID0gYXNUZXh0KGFyZ3MuaWQpXG4gIGNvbnN0IHN0YXRlID0gYXNKb2JTdGF0ZShhcmdzLnN0YXRlKVxuICBpZiAoYXJncy5zdGF0ZSAhPT0gdW5kZWZpbmVkICYmICFzdGF0ZSkgcmV0dXJuIGZhaWwoYHN0YXRlIFx1NTNFQVx1ODBGRFx1NjYyRiBuZWVkc19pbmZvIC8gcnVubmluZyAvIGRvbmUgLyBzdG9wcGVkYClcblxuICBpZiAoaWQpIHtcbiAgICBjb25zdCB1cGRhdGVkID0gcnVudGltZS5zdG9yZS51cGRhdGVKb2IoaWQsIHtcbiAgICAgIG5hbWU6IGFzVGV4dChhcmdzLm5hbWUpIHx8IHVuZGVmaW5lZCxcbiAgICAgIGRlc2NyaXB0aW9uOiBhcmdzLmRlc2NyaXB0aW9uID09PSB1bmRlZmluZWQgPyB1bmRlZmluZWQgOiBhc1RleHQoYXJncy5kZXNjcmlwdGlvbiksXG4gICAgICBhYnN0cmFjdDogYXJncy5hYnN0cmFjdCA9PT0gdW5kZWZpbmVkID8gdW5kZWZpbmVkIDogYXNUZXh0KGFyZ3MuYWJzdHJhY3QpLFxuICAgICAgc3RhdGU6IHN0YXRlID8/IHVuZGVmaW5lZCxcbiAgICB9KVxuICAgIGlmICghdXBkYXRlZCkgcmV0dXJuIGZhaWwoYFx1NEVGQlx1NTJBMVx1NEUwRFx1NUI1OFx1NTcyOFx1RkYxQSR7aWR9YClcbiAgICAvLyBcdTRFRkJcdTUyQTFcdTdFRDNcdTY3NUZcdTY1RjZcdTRFRDNcdTVFOTNcdTRGMUFcdTdFQTdcdTgwNTRcdTUxNzNcdTk1RURcdTUxNzNcdTgwNTRcdThCQTJcdTk2MDUgLyBcdTVCOUFcdTY1RjZcdUZGMENcdTYyOEFcdTdFRDNcdTY3OUNcdTU2REVcdTY2M0VcdTdFRDlcdTZBMjFcdTU3OEJcdUZGMENcdTkwN0ZcdTUxNERcdTVCODNcdTUxOERcdTYyNEJcdTUyQThcdTUzRDZcdTZEODhcdTRFMDBcdTkwNERcbiAgICBjb25zdCBjbG9zZWRDb3VudCA9IHVwZGF0ZWQuY2xvc2VkLnN1YnNjcmlwdGlvbnMubGVuZ3RoICsgdXBkYXRlZC5jbG9zZWQuc2NoZWR1bGVycy5sZW5ndGhcbiAgICByZXR1cm4ge1xuICAgICAgcmV0dXJuczoge1xuICAgICAgICBvazogdHJ1ZSxcbiAgICAgICAgaWQsXG4gICAgICAgIC4uLihjbG9zZWRDb3VudCA+IDAgPyB7IGNsb3NlZDogdXBkYXRlZC5jbG9zZWQgfSA6IHt9KSxcbiAgICAgIH0sXG4gICAgICBqb2JJZDogaWQsXG4gICAgfVxuICB9XG5cbiAgY29uc3Qgam9iID0gcnVudGltZS5zdG9yZS5jcmVhdGVKb2Ioe1xuICAgIG5hbWU6IGFzVGV4dChhcmdzLm5hbWUpIHx8IHVuZGVmaW5lZCxcbiAgICBkZXNjcmlwdGlvbjogYXJncy5kZXNjcmlwdGlvbiA9PT0gdW5kZWZpbmVkID8gdW5kZWZpbmVkIDogYXNUZXh0KGFyZ3MuZGVzY3JpcHRpb24pLFxuICAgIGFic3RyYWN0OiBhcmdzLmFic3RyYWN0ID09PSB1bmRlZmluZWQgPyB1bmRlZmluZWQgOiBhc1RleHQoYXJncy5hYnN0cmFjdCksXG4gICAgc3RhdGU6IHN0YXRlID8/IHVuZGVmaW5lZCxcbiAgfSlcbiAgcmV0dXJuIHsgcmV0dXJuczogeyBvazogdHJ1ZSwgaWQ6IGpvYi5pZCB9LCBqb2JJZDogam9iLmlkIH1cbn1cblxuLyoqXG4gKiBcdTUzRDFcdTRFMDBcdTY3NjFcdTZEODhcdTYwNkZcdTMwMDJcbiAqIEBwYXJhbSBhcmdzIFx1ODlDMSBUT09MX1NDSEVNQVNcdTMwMDJcbiAqIEBwYXJhbSBydW50aW1lIFx1NjI2N1x1ODg0Q1x1NzNBRlx1NTg4M1x1MzAwMlxuICogQHJldHVybnMgb2sgKyBtaWRcdTMwMDJcbiAqL1xuYXN5bmMgZnVuY3Rpb24gc2VuZE1lc3NhZ2UoYXJnczogUmVjb3JkPHN0cmluZywgdW5rbm93bj4sIHJ1bnRpbWU6IFRvb2xSdW50aW1lKTogUHJvbWlzZTxUb29sT3V0Y29tZT4ge1xuICBjb25zdCB0YXJnZXQgPSBhc1RhcmdldChhcmdzLnRhcmdldCkgPz8geyBraW5kOiAncHJpdmF0ZScgYXMgY29uc3QsIGNoYXRJZDogcnVudGltZS5jaGF0SWQgfVxuICBjb25zdCB0ZXh0ID0gYXNUZXh0KGFyZ3MudGV4dClcbiAgaWYgKCF0ZXh0KSByZXR1cm4gZmFpbCgndGV4dCBcdTRFMERcdTgwRkRcdTRFM0FcdTdBN0EnKVxuICBjb25zdCBzZW50ID0gYXdhaXQgcnVudGltZS5wcm92aWRlci5zZW5kTWVzc2FnZSh0YXJnZXQsIHRleHQpXG4gIGlmICghc2VudC5vaykgcmV0dXJuIGZhaWwoYFx1NTNEMVx1OTAwMVx1NTkzMVx1OEQyNVx1RkYxQSR7dGFyZ2V0LmNoYXRJZH0gXHU0RTBEXHU1QjU4XHU1NzI4XHU2MjE2XHU0RTBEXHU1M0VGXHU1M0QxYClcbiAgcmV0dXJuIHsgcmV0dXJuczogeyBvazogdHJ1ZSwgbWlkOiBzZW50Lm1pZCB9LCBqb2JJZDogcnVudGltZS5qb2JJZCB9XG59XG5cbi8qKlxuICogXHU2M0QwXHU5NUVFICsgXHU1RUZBIHJlcGx5IFx1OEJBMlx1OTYwNVx1RkYwOFx1NEUwMFx1NkI2NVx1NUI4Q1x1NjIxMFx1MzAwQ1x1OTVFRSBtYXN0ZXIgXHU1RTc2XHU3QjQ5XHU1NkRFXHU1OTBEXHUzMDBEXHVGRjA5XHUzMDAyXG4gKiBAcGFyYW0gYXJncyBcdTg5QzEgVE9PTF9TQ0hFTUFTXHUzMDAyXG4gKiBAcGFyYW0gcnVudGltZSBcdTYyNjdcdTg4NENcdTczQUZcdTU4ODNcdTMwMDJcbiAqIEByZXR1cm5zIFx1OEJBMlx1OTYwNSBpZCBcdTRFMEUgbWlkXHUzMDAyXG4gKi9cbmFzeW5jIGZ1bmN0aW9uIGFzayhhcmdzOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiwgcnVudGltZTogVG9vbFJ1bnRpbWUpOiBQcm9taXNlPFRvb2xPdXRjb21lPiB7XG4gIGNvbnN0IGpvYklkID0gYXNUZXh0KGFyZ3Muam9iSWQpIHx8IHJ1bnRpbWUuam9iSWRcbiAgY29uc3QgdGFyZ2V0ID0gYXNUYXJnZXQoYXJncy50YXJnZXQpXG4gIGNvbnN0IHF1ZXN0aW9uID0gYXNUZXh0KGFyZ3MudGV4dClcbiAgaWYgKCFqb2JJZCkgcmV0dXJuIGZhaWwoJ2FzayBcdTk3MDBcdTg5ODEgam9iSWRcdUZGMDhcdTUxNDhcdTVFRkFcdTRFRkJcdTUyQTFcdTUxOERcdTYzRDBcdTk1RUVcdUZGMDknKVxuICBpZiAocnVudGltZS5zdG9yZS5qb2JFbmRlZChqb2JJZCkpIHJldHVybiBmYWlsKGBcdTRFRkJcdTUyQTEgJHtqb2JJZH0gXHU1REYyXHU3RUQzXHU2NzVGXHVGRjBDXHU1MTQ4XHU2MjhBXHU1QjgzXHU2NTM5XHU1NkRFIHJ1bm5pbmcgXHU1MThEXHU2M0QwXHU5NUVFYClcbiAgaWYgKCF0YXJnZXQpIHJldHVybiBmYWlsKCd0YXJnZXQgXHU5NzAwXHU4OTgxIGtpbmQgKyBjaGF0SWQnKVxuICBpZiAoIXF1ZXN0aW9uKSByZXR1cm4gZmFpbCgndGV4dCBcdTRFMERcdTgwRkRcdTRFM0FcdTdBN0EnKVxuXG4gIGNvbnN0IHNlbnQgPSBhd2FpdCBydW50aW1lLnByb3ZpZGVyLnNlbmRNZXNzYWdlKHRhcmdldCwgcXVlc3Rpb24pXG4gIGlmICghc2VudC5vayB8fCAhc2VudC5taWQpIHJldHVybiBmYWlsKGBcdTYzRDBcdTk1RUVcdTUzRDFcdTkwMDFcdTU5MzFcdThEMjVcdUZGMUEke3RhcmdldC5jaGF0SWR9YClcblxuICBjb25zdCByZXBseVNjb3BlID0gYXNTY29wZShhcmdzLnJlcGx5U2NvcGUpID8/IHsga2luZDogdGFyZ2V0LmtpbmQsIGNoYXRJZDogdGFyZ2V0LmNoYXRJZCwgc2VuZGVyczogbnVsbCB9XG4gIGNvbnN0IHN1YnNjcmlwdGlvbiA9IHJ1bnRpbWUuc3RvcmUuY3JlYXRlU3Vic2NyaXB0aW9uKHtcbiAgICB0aXRsZTogYFx1N0I0OVx1NUY4NSAke3JlcGx5U2NvcGUuY2hhdElkfSBcdTU2REVcdTU5MERcdUZGMUEke3F1ZXN0aW9ufWAsXG4gICAgam9iSWQsXG4gICAgc2NvcGU6IFtyZXBseVNjb3BlXSxcbiAgICB0cmlnZ2VyOiB7XG4gICAgICB0eXBlOiAncmVwbHknLFxuICAgICAgbWlkOiBzZW50Lm1pZCxcbiAgICAgIGluc3RydWN0aW9uOiBgXHU2NzJDXHU2RDg4XHU2MDZGXHU4MEZEXHU1NDI2XHU1NkRFXHU3QjU0IFx1MjAxQyR7cXVlc3Rpb259XHUyMDFEIFx1OEZEOVx1NEUyQVx1OTVFRVx1OTg5OGAsXG4gICAgfSxcbiAgICBvbmNlOiB0cnVlLFxuICAgIHRyaWdnZXJBY3Rpb246IGBcdTdFRTdcdTdFRURcdTYzQThcdThGREIgam9iOiR7am9iSWR9YCxcbiAgfSlcbiAgcmV0dXJuIHtcbiAgICByZXR1cm5zOiB7IG9rOiB0cnVlLCBqb2JJZCwgc3Vic2NyaXB0aW9uSWQ6IHN1YnNjcmlwdGlvbi5pZCwgbWlkOiBzZW50Lm1pZCB9LFxuICAgIGpvYklkLFxuICB9XG59XG5cbi8qKlxuICogXHU2NUIwXHU1RUZBIC8gXHU2N0U1XHU4QkUyIC8gXHU1M0Q2XHU2RDg4XHU4QkEyXHU5NjA1XHUzMDAyXG4gKiBAcGFyYW0gYXJncyBcdTg5QzEgVE9PTF9TQ0hFTUFTXHVGRjFBXHU0RTBEXHU0RjIwIGlkIFx1NjVCMFx1NUVGQVx1RkYxQlx1NEYyMCBpZCBcdTY3RTVcdThCRTJcdUZGMUJcdTRGMjAgaWQgKyBzdGF0dXM9ZW5kZWQgXHU1M0Q2XHU2RDg4XHUzMDAyXG4gKiBAcGFyYW0gcnVudGltZSBcdTYyNjdcdTg4NENcdTczQUZcdTU4ODNcdTMwMDJcbiAqIEByZXR1cm5zIFx1NjVCMFx1NUVGQVx1OEZENFx1NTZERSBpZFx1RkYxQlx1NjdFNVx1OEJFMlx1OEZENFx1NTZERVx1OEJBMlx1OTYwNVx1RkYxQlx1NTNENlx1NkQ4OFx1OEZENFx1NTZERVx1NzJCNlx1NjAwMVx1MzAwMlxuICovXG5mdW5jdGlvbiB1cHNlcnRTdWJzY3JpcHRpb24oYXJnczogUmVjb3JkPHN0cmluZywgdW5rbm93bj4sIHJ1bnRpbWU6IFRvb2xSdW50aW1lKTogVG9vbE91dGNvbWUge1xuICBjb25zdCBpZCA9IGFzVGV4dChhcmdzLmlkKVxuICBpZiAoaWQpIHtcbiAgICBjb25zdCBzdWJzY3JpcHRpb24gPSBydW50aW1lLnN0b3JlLnN1YnNjcmlwdGlvbihpZClcbiAgICBpZiAoIXN1YnNjcmlwdGlvbikgcmV0dXJuIGZhaWwoYFx1OEJBMlx1OTYwNVx1NEUwRFx1NUI1OFx1NTcyOFx1RkYxQSR7aWR9YClcbiAgICAvLyBcdTUzRDZcdTZEODhcdUZGMUFcdTUzRUFcdTUxNDFcdThCQjhcdThGNkNcdTU0MTEgZW5kZWRcdUZGMDhcdTRFMEVcdTVCOUFcdTY1RjZcdTRFMDBcdTgxRjRcdUZGMDlcbiAgICBpZiAoYXJncy5zdGF0dXMgIT09IHVuZGVmaW5lZCkge1xuICAgICAgaWYgKGFyZ3Muc3RhdHVzICE9PSAnZW5kZWQnKSByZXR1cm4gZmFpbCgnc3RhdHVzIFx1NzZFRVx1NTI0RFx1NTNFQVx1NjUyRlx1NjMwMSBlbmRlZCcpXG4gICAgICBydW50aW1lLnN0b3JlLnVwZGF0ZVN1YnNjcmlwdGlvbihpZCwgeyBzdGF0dXM6ICdlbmRlZCcgfSlcbiAgICAgIHJldHVybiB7IHJldHVybnM6IHsgb2s6IHRydWUsIGlkLCBzdGF0dXM6ICdlbmRlZCcgfSwgam9iSWQ6IHN1YnNjcmlwdGlvbi5qb2JJZCA/PyBydW50aW1lLmpvYklkIH1cbiAgICB9XG4gICAgcmV0dXJuIHsgcmV0dXJuczogeyBvazogdHJ1ZSwgc3Vic2NyaXB0aW9uIH0sIGpvYklkOiBzdWJzY3JpcHRpb24uam9iSWQgPz8gcnVudGltZS5qb2JJZCB9XG4gIH1cblxuICBjb25zdCB0aXRsZSA9IGFzVGV4dChhcmdzLnRpdGxlKVxuICBjb25zdCBzY29wZSA9IGFzU2NvcGVzKGFyZ3Muc2NvcGUpXG4gIGNvbnN0IHRyaWdnZXIgPSBhc1RyaWdnZXIoYXJncy50cmlnZ2VyKVxuICBjb25zdCB0cmlnZ2VyQWN0aW9uID0gYXNUZXh0KGFyZ3MudHJpZ2dlckFjdGlvbilcbiAgaWYgKCF0aXRsZSkgcmV0dXJuIGZhaWwoJ3RpdGxlIFx1NEUwRFx1ODBGRFx1NEUzQVx1N0E3QScpXG4gIGlmICghc2NvcGUubGVuZ3RoKSByZXR1cm4gZmFpbCgnc2NvcGUgXHU4MUYzXHU1QzExXHU5NzAwXHU4OTgxXHU0RTAwXHU0RTJBXHU0RjFBXHU4QkREJylcbiAgaWYgKCF0cmlnZ2VyKSByZXR1cm4gZmFpbCgndHJpZ2dlci50eXBlIFx1NTNFQVx1ODBGRFx1NjYyRiBrZXl3b3JkIC8gc2VtYW50aWMgLyByZXBseVx1RkYwQ1x1NEUxNFx1NTNDMlx1NjU3MFx1NUI4Q1x1NjU3NCcpXG4gIGlmICghdHJpZ2dlckFjdGlvbikgcmV0dXJuIGZhaWwoJ3RyaWdnZXJBY3Rpb24gXHU0RTBEXHU4MEZEXHU0RTNBXHU3QTdBJylcblxuICBjb25zdCBqb2JJZCA9IGFzVGV4dChhcmdzLmpvYklkKSB8fCBydW50aW1lLmpvYklkXG4gIGlmIChqb2JJZCAmJiBydW50aW1lLnN0b3JlLmpvYkVuZGVkKGpvYklkKSkge1xuICAgIHJldHVybiBmYWlsKGBcdTRFRkJcdTUyQTEgJHtqb2JJZH0gXHU1REYyXHU3RUQzXHU2NzVGXHVGRjBDXHU1MTQ4XHU2MjhBXHU1QjgzXHU2NTM5XHU1NkRFIHJ1bm5pbmcgXHU1MThEXHU1MjFCXHU1RUZBXHU4QkEyXHU5NjA1YClcbiAgfVxuICBjb25zdCBzdWJzY3JpcHRpb24gPSBydW50aW1lLnN0b3JlLmNyZWF0ZVN1YnNjcmlwdGlvbih7XG4gICAgdGl0bGUsXG4gICAgam9iSWQsXG4gICAgc2NvcGUsXG4gICAgdHJpZ2dlcixcbiAgICBvbmNlOiBhcmdzLm9uY2UgPT09IHRydWUsXG4gICAgdHJpZ2dlckFjdGlvbixcbiAgfSlcbiAgcmV0dXJuIHsgcmV0dXJuczogeyBvazogdHJ1ZSwgaWQ6IHN1YnNjcmlwdGlvbi5pZCB9LCBqb2JJZCB9XG59XG5cbi8qKlxuICogXHU2ODA3XHU4QkIwXHU4QkEyXHU5NjA1XHU1REYyXHU4OUU2XHU1M0QxXHUzMDAyXG4gKiBAcGFyYW0gYXJncyBcdTg5QzEgVE9PTF9TQ0hFTUFTXHUzMDAyXG4gKiBAcGFyYW0gcnVudGltZSBcdTYyNjdcdTg4NENcdTczQUZcdTU4ODNcdTMwMDJcbiAqIEByZXR1cm5zIHRyaWdnZXJBY3Rpb24gXHU0RTBFXHU1MTczXHU4MDU0XHU0RUZCXHU1MkExXHUzMDAyXG4gKi9cbmZ1bmN0aW9uIHRyaWdnZXJTdWJzY3JpcHRpb24oYXJnczogUmVjb3JkPHN0cmluZywgdW5rbm93bj4sIHJ1bnRpbWU6IFRvb2xSdW50aW1lKTogVG9vbE91dGNvbWUge1xuICBjb25zdCBpZCA9IGFzVGV4dChhcmdzLmlkKVxuICBpZiAoIWlkKSByZXR1cm4gZmFpbCgnaWQgXHU0RTBEXHU4MEZEXHU0RTNBXHU3QTdBJylcbiAgY29uc3Qgc3Vic2NyaXB0aW9uID0gcnVudGltZS5zdG9yZS5zdWJzY3JpcHRpb24oaWQpXG4gIGlmICghc3Vic2NyaXB0aW9uKSByZXR1cm4gZmFpbChgXHU4QkEyXHU5NjA1XHU0RTBEXHU1QjU4XHU1NzI4XHVGRjFBJHtpZH1gKVxuICBpZiAoc3Vic2NyaXB0aW9uLnN0YXR1cyAhPT0gJ2FjdGl2ZScpIHJldHVybiBmYWlsKGBcdThCQTJcdTk2MDVcdTVERjJcdTdFRDNcdTY3NUZcdUZGMUEke2lkfWApXG5cbiAgcnVudGltZS5zdG9yZS51cGRhdGVTdWJzY3JpcHRpb24oaWQsIHtcbiAgICB0cmlnZ2VyZWRDb3VudDogc3Vic2NyaXB0aW9uLnRyaWdnZXJlZENvdW50ICsgMSxcbiAgICBsYXN0VHJpZ2dlcmVkQXQ6IHJ1bnRpbWUubm93KCksXG4gICAgLi4uKHN1YnNjcmlwdGlvbi5vbmNlID8geyBzdGF0dXM6ICdlbmRlZCcgYXMgY29uc3QgfSA6IHt9KSxcbiAgfSlcbiAgcmV0dXJuIHtcbiAgICByZXR1cm5zOiB7IG9rOiB0cnVlLCB0cmlnZ2VyQWN0aW9uOiBzdWJzY3JpcHRpb24udHJpZ2dlckFjdGlvbiwgam9iSWQ6IHN1YnNjcmlwdGlvbi5qb2JJZCB9LFxuICAgIGpvYklkOiBzdWJzY3JpcHRpb24uam9iSWQgPz8gcnVudGltZS5qb2JJZCxcbiAgfVxufVxuXG4vKipcbiAqIFx1NjVCMFx1NUVGQSAvIFx1NjdFNVx1OEJFMiAvIFx1NTNENlx1NkQ4OFx1NUI5QVx1NjVGNlx1MzAwMlxuICogQHBhcmFtIGFyZ3MgXHU4OUMxIFRPT0xfU0NIRU1BU1x1MzAwMlxuICogQHBhcmFtIHJ1bnRpbWUgXHU2MjY3XHU4ODRDXHU3M0FGXHU1ODgzXHUzMDAyXG4gKiBAcmV0dXJucyBcdTVCOUFcdTY1RjYgaWRcdTMwMDFcdTRFMEJcdTRFMDBcdTZCMjFcdTg5RTZcdTUzRDFcdTY1RjZcdTk1RjRcdUZGMENcdTYyMTZcdTVCOUFcdTY1RjZcdThCRTZcdTYwQzVcdTMwMDJcbiAqL1xuZnVuY3Rpb24gdXBzZXJ0U2NoZWR1bGVyKGFyZ3M6IFJlY29yZDxzdHJpbmcsIHVua25vd24+LCBydW50aW1lOiBUb29sUnVudGltZSk6IFRvb2xPdXRjb21lIHtcbiAgY29uc3QgaWQgPSBhc1RleHQoYXJncy5pZClcbiAgaWYgKGlkKSB7XG4gICAgY29uc3QgZXhpc3RpbmcgPSBydW50aW1lLnN0b3JlLnNjaGVkdWxlcihpZClcbiAgICBpZiAoIWV4aXN0aW5nKSByZXR1cm4gZmFpbChgXHU1QjlBXHU2NUY2XHU0RTBEXHU1QjU4XHU1NzI4XHVGRjFBJHtpZH1gKVxuICAgIGlmIChhcmdzLnN0YXR1cyA9PT0gJ2VuZGVkJykge1xuICAgICAgcnVudGltZS5zdG9yZS51cGRhdGVTY2hlZHVsZXIoaWQsIHsgc3RhdHVzOiAnZW5kZWQnLCBuZXh0UnVuQXQ6IG51bGwgfSlcbiAgICAgIHJldHVybiB7IHJldHVybnM6IHsgb2s6IHRydWUsIGlkLCBzdGF0dXM6ICdlbmRlZCcgfSwgam9iSWQ6IGV4aXN0aW5nLmpvYklkID8/IHJ1bnRpbWUuam9iSWQgfVxuICAgIH1cbiAgICByZXR1cm4geyByZXR1cm5zOiB7IG9rOiB0cnVlLCBzY2hlZHVsZXI6IHNjaGVkdWxlclZpZXcoZXhpc3RpbmcpIH0sIGpvYklkOiBleGlzdGluZy5qb2JJZCA/PyBydW50aW1lLmpvYklkIH1cbiAgfVxuXG4gIGNvbnN0IHRpdGxlID0gYXNUZXh0KGFyZ3MudGl0bGUpXG4gIGNvbnN0IHRyaWdnZXJBY3Rpb24gPSBhc1RleHQoYXJncy50cmlnZ2VyQWN0aW9uKVxuICBpZiAoIXRpdGxlKSByZXR1cm4gZmFpbCgndGl0bGUgXHU0RTBEXHU4MEZEXHU0RTNBXHU3QTdBJylcbiAgaWYgKCF0cmlnZ2VyQWN0aW9uKSByZXR1cm4gZmFpbCgndHJpZ2dlckFjdGlvbiBcdTRFMERcdTgwRkRcdTRFM0FcdTdBN0EnKVxuICBjb25zdCB0cmlnZ2VyID0gYXNTY2hlZHVsZXJUcmlnZ2VyKGFyZ3MudHJpZ2dlciwgcnVudGltZS5ub3coKSlcbiAgaWYgKCF0cmlnZ2VyKSB7XG4gICAgcmV0dXJuIGZhaWwoJ3RyaWdnZXIgXHU5NzAwXHU4OTgxIHR5cGU9b25jZVx1RkYwOGF0IFx1NEUzQVx1NjcyQVx1Njc2NVx1NkJFQlx1NzlEMlx1NjVGNlx1OTVGNFx1NjIzM1x1RkYwOVx1NjIxNiB0eXBlPWNyb25cdUZGMDhcdTU0MDhcdTZDRDUgNSBcdTZCQjVcdTg4NjhcdThGQkVcdTVGMEYgKyBcdTY3MDlcdTY1NDhcdTY1RjZcdTUzM0FcdUZGMDknKVxuICB9XG5cbiAgY29uc3QgbmV4dFJ1bkF0ID0gdHJpZ2dlci50eXBlID09PSAnb25jZScgPyB0cmlnZ2VyLmF0IDogbmV4dENyb25SdW4odHJpZ2dlci5leHByZXNzaW9uLCBydW50aW1lLm5vdygpLCB0cmlnZ2VyLnRpbWV6b25lKVxuICBpZiAobmV4dFJ1bkF0ID09PSBudWxsKSByZXR1cm4gZmFpbCgnY3JvbiBcdTg4NjhcdThGQkVcdTVGMEZcdTU3MjggNSBcdTVFNzRcdTUxODVcdTZDQTFcdTY3MDlcdTRFMEJcdTRFMDBcdTZCMjFcdTg5RTZcdTUzRDFcdTY1RjZcdTk1RjQnKVxuXG4gIGNvbnN0IGpvYklkID0gYXNUZXh0KGFyZ3Muam9iSWQpIHx8IHJ1bnRpbWUuam9iSWRcbiAgaWYgKGpvYklkICYmIHJ1bnRpbWUuc3RvcmUuam9iRW5kZWQoam9iSWQpKSB7XG4gICAgcmV0dXJuIGZhaWwoYFx1NEVGQlx1NTJBMSAke2pvYklkfSBcdTVERjJcdTdFRDNcdTY3NUZcdUZGMENcdTUxNDhcdTYyOEFcdTVCODNcdTY1MzlcdTU2REUgcnVubmluZyBcdTUxOERcdTUyMUJcdTVFRkFcdTVCOUFcdTY1RjZgKVxuICB9XG4gIGNvbnN0IHNjaGVkdWxlciA9IHJ1bnRpbWUuc3RvcmUuY3JlYXRlU2NoZWR1bGVyKHsgdGl0bGUsIGpvYklkLCB0cmlnZ2VyLCB0cmlnZ2VyQWN0aW9uLCBuZXh0UnVuQXQgfSlcbiAgcmV0dXJuIHtcbiAgICByZXR1cm5zOiB7XG4gICAgICBvazogdHJ1ZSxcbiAgICAgIGlkOiBzY2hlZHVsZXIuaWQsXG4gICAgICBuZXh0UnVuQXQsXG4gICAgICBuZXh0UnVuQXRMb2NhbDogZm9ybWF0Wm9uZWQobmV4dFJ1bkF0LCB0cmlnZ2VyLnR5cGUgPT09ICdjcm9uJyA/IHRyaWdnZXIudGltZXpvbmUgOiBERUZBVUxUX1RJTUVaT05FKSxcbiAgICB9LFxuICAgIGpvYklkLFxuICB9XG59XG5cbi8qKlxuICogXHU2MjhBXHU1QjlBXHU2NUY2XHU1MzhCXHU2MjEwXHU3RUQ5XHU2QTIxXHU1NzhCXHU3NzBCXHU3Njg0XHU3RUFGIEpTT05cdTMwMDJcbiAqIEBwYXJhbSBzY2hlZHVsZXIgXHU1QjlBXHU2NUY2XHU1QjlFXHU0RjUzXHUzMDAyXG4gKiBAcmV0dXJucyBcdTU0MkJcdTUzRUZcdThCRkJcdTY1RjZcdTk1RjRcdTVCNTdcdTZCQjVcdTc2ODRcdTg5QzZcdTU2RkVcdTMwMDJcbiAqL1xuZnVuY3Rpb24gc2NoZWR1bGVyVmlldyhzY2hlZHVsZXI6IFNjaGVkdWxlcik6IFJlY29yZDxzdHJpbmcsIHVua25vd24+IHtcbiAgY29uc3QgdGltZXpvbmUgPSBzY2hlZHVsZXIudHJpZ2dlci50eXBlID09PSAnY3JvbicgPyBzY2hlZHVsZXIudHJpZ2dlci50aW1lem9uZSA6IERFRkFVTFRfVElNRVpPTkVcbiAgcmV0dXJuIHtcbiAgICAuLi5zY2hlZHVsZXIsXG4gICAgbmV4dFJ1bkF0TG9jYWw6IHNjaGVkdWxlci5uZXh0UnVuQXQgPT09IG51bGwgPyBudWxsIDogZm9ybWF0Wm9uZWQoc2NoZWR1bGVyLm5leHRSdW5BdCwgdGltZXpvbmUpLFxuICB9XG59XG5cbi8qKlxuICogXHU4QkZCXHU1M0Q2XHU1QjlBXHU2NUY2XHU4OUU2XHU1M0QxXHU2NzYxXHU0RUY2XHUzMDAyXG4gKiBAcGFyYW0gdmFsdWUgXHU1MzlGXHU1OUNCXHU1MDNDXHUzMDAyXG4gKiBAcGFyYW0gbm93IFx1NUY1M1x1NTI0RFx1NjVGNlx1OTVGNFx1NjIzM1x1RkYwOG9uY2UgXHU1RkM1XHU5ODdCXHU0RTI1XHU2ODNDXHU2NjVBXHU0RThFXHU1QjgzXHVGRjA5XHUzMDAyXG4gKiBAcmV0dXJucyBcdTU0MDhcdTZDRDVcdTg5RTZcdTUzRDFcdTY3NjFcdTRFRjZcdUZGMUJcdTRFMERcdTU0MDhcdTZDRDVcdTdFRDkgbnVsbFx1MzAwMlxuICovXG5mdW5jdGlvbiBhc1NjaGVkdWxlclRyaWdnZXIodmFsdWU6IHVua25vd24sIG5vdzogbnVtYmVyKTogU2NoZWR1bGVyVHJpZ2dlciB8IG51bGwge1xuICBpZiAoIXZhbHVlIHx8IHR5cGVvZiB2YWx1ZSAhPT0gJ29iamVjdCcpIHJldHVybiBudWxsXG4gIGNvbnN0IHJlY29yZCA9IHZhbHVlIGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+XG4gIGlmIChyZWNvcmQudHlwZSA9PT0gJ29uY2UnKSB7XG4gICAgY29uc3QgYXQgPSB0eXBlb2YgcmVjb3JkLmF0ID09PSAnbnVtYmVyJyAmJiBOdW1iZXIuaXNGaW5pdGUocmVjb3JkLmF0KSA/IE1hdGguZmxvb3IocmVjb3JkLmF0KSA6IE5hTlxuICAgIGlmICghTnVtYmVyLmlzRmluaXRlKGF0KSB8fCBhdCA8PSBub3cpIHJldHVybiBudWxsXG4gICAgcmV0dXJuIHsgdHlwZTogJ29uY2UnLCBhdCB9XG4gIH1cbiAgaWYgKHJlY29yZC50eXBlID09PSAnY3JvbicpIHtcbiAgICBjb25zdCBleHByZXNzaW9uID0gYXNUZXh0KHJlY29yZC5leHByZXNzaW9uKVxuICAgIGNvbnN0IHRpbWV6b25lID0gYXNUZXh0KHJlY29yZC50aW1lem9uZSkgfHwgREVGQVVMVF9USU1FWk9ORVxuICAgIGlmICghcGFyc2VDcm9uKGV4cHJlc3Npb24pIHx8ICFpc1ZhbGlkVGltZVpvbmUodGltZXpvbmUpKSByZXR1cm4gbnVsbFxuICAgIHJldHVybiB7IHR5cGU6ICdjcm9uJywgZXhwcmVzc2lvbiwgdGltZXpvbmUgfVxuICB9XG4gIHJldHVybiBudWxsXG59XG5cbi8qKlxuICogXHU2MjhBXHU0RjFBXHU4QkREXHU2M0NGXHU4RkYwXHU1MzhCXHU2MjEwXHU3RUQ5XHU2QTIxXHU1NzhCXHU3NzBCXHU3Njg0XHU3RUFGIEpTT05cdTMwMDJcbiAqIEBwYXJhbSBjb250YWN0IFx1NEYxQVx1OEJERFx1NjNDRlx1OEZGMFx1MzAwMlxuICogQHJldHVybnMgXHU1M0VBXHU0RkREXHU3NTU5XHU1MUIzXHU3QjU2XHU5NzAwXHU4OTgxXHU3Njg0XHU1QjU3XHU2QkI1XHUzMDAyXG4gKi9cbmZ1bmN0aW9uIGNvbnRhY3RWaWV3KGNvbnRhY3Q6IENvbnRhY3QpOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiB7XG4gIHJldHVybiB7XG4gICAga2luZDogY29udGFjdC5raW5kLFxuICAgIGNoYXRJZDogY29udGFjdC5jaGF0SWQsXG4gICAgbmFtZTogY29udGFjdC5uYW1lLFxuICAgIHVpbjogY29udGFjdC51aW4sXG4gICAgbWVtYmVyQ291bnQ6IGNvbnRhY3QubWVtYmVyQ291bnQsXG4gICAgb3duZXJJbjogY29udGFjdC5vd25lckluLFxuICB9XG59XG5cbi8qKlxuICogXHU1OTMxXHU4RDI1XHU3RUQzXHU2NzlDXHUzMDAyXG4gKiBAcGFyYW0gZXJyb3IgXHU0RTAwXHU1M0U1XHU4QkREXHU1MzlGXHU1NkUwXHUzMDAyXG4gKiBAcmV0dXJucyB7IG9rOmZhbHNlLCBlcnJvciB9XHUzMDAyXG4gKi9cbmZ1bmN0aW9uIGZhaWwoZXJyb3I6IHN0cmluZyk6IFRvb2xPdXRjb21lIHtcbiAgcmV0dXJuIHsgcmV0dXJuczogeyBvazogZmFsc2UsIGVycm9yIH0sIGpvYklkOiBudWxsIH1cbn1cblxuLyoqXG4gKiBcdTYyMTBcdTUyOUZcdTdFRDNcdTY3OUNcdTMwMDJcbiAqIEBwYXJhbSByZXR1cm5zIFx1OEZENFx1NTZERVx1NUI1N1x1NkJCNVx1MzAwMlxuICogQHJldHVybnMgeyBvazp0cnVlLCAuLi5yZXR1cm5zIH1cdTMwMDJcbiAqL1xuZnVuY3Rpb24gb2socmV0dXJuczogUmVjb3JkPHN0cmluZywgdW5rbm93bj4pOiBUb29sT3V0Y29tZSB7XG4gIHJldHVybiB7IHJldHVybnM6IHsgb2s6IHRydWUsIC4uLnJldHVybnMgfSwgam9iSWQ6IG51bGwgfVxufVxuXG4vKipcbiAqIFx1OEJGQlx1NUI1N1x1N0IyNlx1NEUzMlx1NTNDMlx1NjU3MFx1MzAwMlxuICogQHBhcmFtIHZhbHVlIFx1NTM5Rlx1NTlDQlx1NTAzQ1x1MzAwMlxuICogQHJldHVybnMgXHU1M0JCXHU3QTdBXHU3NjdEXHU1NDBFXHU3Njg0XHU1QjU3XHU3QjI2XHU0RTMyXHVGRjFCXHU5NzVFXHU1QjU3XHU3QjI2XHU0RTMyXHU3RUQ5XHU3QTdBXHU0RTMyXHUzMDAyXG4gKi9cbmZ1bmN0aW9uIGFzVGV4dCh2YWx1ZTogdW5rbm93bik6IHN0cmluZyB7XG4gIHJldHVybiB0eXBlb2YgdmFsdWUgPT09ICdzdHJpbmcnID8gdmFsdWUudHJpbSgpIDogJydcbn1cblxuLyoqXG4gKiBcdThCRkJcdTY1NzBcdTVCNTdcdTUzQzJcdTY1NzBcdTVFNzZcdTU5MzlcdTUyMzBcdTUzM0FcdTk1RjRcdTkxQ0NcdTMwMDJcbiAqIEBwYXJhbSB2YWx1ZSBcdTUzOUZcdTU5Q0JcdTUwM0NcdTMwMDJcbiAqIEBwYXJhbSBmYWxsYmFjayBcdTdGM0FcdTc3MDFcdTUwM0NcdTMwMDJcbiAqIEBwYXJhbSBtaW4gXHU0RTBCXHU5NjUwXHUzMDAyXG4gKiBAcGFyYW0gbWF4IFx1NEUwQVx1OTY1MFx1MzAwMlxuICogQHJldHVybnMgXHU1OTM5XHU1OTdEXHU3Njg0XHU2NTc0XHU2NTcwXHUzMDAyXG4gKi9cbmZ1bmN0aW9uIGNsYW1wTnVtYmVyKHZhbHVlOiB1bmtub3duLCBmYWxsYmFjazogbnVtYmVyLCBtaW46IG51bWJlciwgbWF4OiBudW1iZXIpOiBudW1iZXIge1xuICBjb25zdCBudW1iZXIgPSB0eXBlb2YgdmFsdWUgPT09ICdudW1iZXInICYmIE51bWJlci5pc0Zpbml0ZSh2YWx1ZSkgPyBNYXRoLmZsb29yKHZhbHVlKSA6IGZhbGxiYWNrXG4gIHJldHVybiBNYXRoLm1pbihtYXgsIE1hdGgubWF4KG1pbiwgbnVtYmVyKSlcbn1cblxuLyoqXG4gKiBcdThCRkJcdTRFRkJcdTUyQTFcdTcyQjZcdTYwMDFcdTMwMDJcbiAqIEBwYXJhbSB2YWx1ZSBcdTUzOUZcdTU5Q0JcdTUwM0NcdTMwMDJcbiAqIEByZXR1cm5zIFx1NTQwOFx1NkNENVx1NzJCNlx1NjAwMVx1RkYxQlx1NEUwRFx1NTQwOFx1NkNENVx1N0VEOSBudWxsXHUzMDAyXG4gKi9cbmZ1bmN0aW9uIGFzSm9iU3RhdGUodmFsdWU6IHVua25vd24pOiBKb2JTdGF0ZSB8IG51bGwge1xuICByZXR1cm4gdmFsdWUgPT09ICduZWVkc19pbmZvJyB8fCB2YWx1ZSA9PT0gJ3J1bm5pbmcnIHx8IHZhbHVlID09PSAnZG9uZScgfHwgdmFsdWUgPT09ICdzdG9wcGVkJyA/IHZhbHVlIDogbnVsbFxufVxuXG4vKipcbiAqIFx1OEJGQlx1NTNEMVx1OTAwMVx1NzZFRVx1NjgwN1x1MzAwMlxuICogQHBhcmFtIHZhbHVlIFx1NTM5Rlx1NTlDQlx1NTAzQ1x1MzAwMlxuICogQHJldHVybnMgXHU1NDA4XHU2Q0Q1XHU3NkVFXHU2ODA3XHVGRjFCXHU0RTBEXHU1NDA4XHU2Q0Q1XHU3RUQ5IG51bGxcdTMwMDJcbiAqL1xuZnVuY3Rpb24gYXNUYXJnZXQodmFsdWU6IHVua25vd24pOiBTZW5kVGFyZ2V0IHwgbnVsbCB7XG4gIGlmICghdmFsdWUgfHwgdHlwZW9mIHZhbHVlICE9PSAnb2JqZWN0JykgcmV0dXJuIG51bGxcbiAgY29uc3QgcmVjb3JkID0gdmFsdWUgYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj5cbiAgY29uc3Qga2luZCA9IHJlY29yZC5raW5kXG4gIGNvbnN0IGNoYXRJZCA9IGFzVGV4dChyZWNvcmQuY2hhdElkKVxuICBpZiAoKGtpbmQgIT09ICdncm91cCcgJiYga2luZCAhPT0gJ3ByaXZhdGUnKSB8fCAhY2hhdElkKSByZXR1cm4gbnVsbFxuICByZXR1cm4geyBraW5kLCBjaGF0SWQgfVxufVxuXG4vKipcbiAqIFx1OEJGQlx1NzZEMVx1NTQyQ1x1ODMwM1x1NTZGNFx1MzAwMlxuICogQHBhcmFtIHZhbHVlIFx1NTM5Rlx1NTlDQlx1NTAzQ1x1MzAwMlxuICogQHJldHVybnMgXHU1NDA4XHU2Q0Q1XHU4MzAzXHU1NkY0XHVGRjFCXHU0RTBEXHU1NDA4XHU2Q0Q1XHU3RUQ5IG51bGxcdTMwMDJcbiAqL1xuZnVuY3Rpb24gYXNTY29wZSh2YWx1ZTogdW5rbm93bik6IFdhdGNoU2NvcGUgfCBudWxsIHtcbiAgY29uc3QgdGFyZ2V0ID0gYXNUYXJnZXQodmFsdWUpXG4gIGlmICghdGFyZ2V0KSByZXR1cm4gbnVsbFxuICBjb25zdCByZWNvcmQgPSB2YWx1ZSBhcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPlxuICBjb25zdCBzZW5kZXJzID0gcmVjb3JkLnNlbmRlcnNcbiAgcmV0dXJuIHtcbiAgICBraW5kOiB0YXJnZXQua2luZCxcbiAgICBjaGF0SWQ6IHRhcmdldC5jaGF0SWQsXG4gICAgc2VuZGVyczogQXJyYXkuaXNBcnJheShzZW5kZXJzKSA/IHNlbmRlcnMuZmlsdGVyKChpdGVtKTogaXRlbSBpcyBzdHJpbmcgPT4gdHlwZW9mIGl0ZW0gPT09ICdzdHJpbmcnKSA6IG51bGwsXG4gIH1cbn1cblxuLyoqXG4gKiBcdThCRkJcdTc2RDFcdTU0MkNcdTgzMDNcdTU2RjRcdTY1NzBcdTdFQzRcdTMwMDJcbiAqIEBwYXJhbSB2YWx1ZSBcdTUzOUZcdTU5Q0JcdTUwM0NcdTMwMDJcbiAqIEByZXR1cm5zIFx1NTQwOFx1NkNENVx1ODMwM1x1NTZGNFx1NTIxN1x1ODg2OFx1RkYwOFx1OERGM1x1OEZDN1x1NEUwRFx1NTQwOFx1NkNENVx1OTg3OVx1RkYwOVx1MzAwMlxuICovXG5mdW5jdGlvbiBhc1Njb3Blcyh2YWx1ZTogdW5rbm93bik6IFdhdGNoU2NvcGVbXSB7XG4gIGlmICghQXJyYXkuaXNBcnJheSh2YWx1ZSkpIHJldHVybiBbXVxuICByZXR1cm4gdmFsdWUubWFwKGFzU2NvcGUpLmZpbHRlcigoc2NvcGUpOiBzY29wZSBpcyBXYXRjaFNjb3BlID0+IHNjb3BlICE9PSBudWxsKVxufVxuXG4vKipcbiAqIFx1OEJGQlx1OEJBMlx1OTYwNVx1ODlFNlx1NTNEMVx1Njc2MVx1NEVGNlx1MzAwMlxuICogQHBhcmFtIHZhbHVlIFx1NTM5Rlx1NTlDQlx1NTAzQ1x1MzAwMlxuICogQHJldHVybnMgXHU1NDA4XHU2Q0Q1XHU2NzYxXHU0RUY2XHVGRjFCXHU0RTBEXHU1NDA4XHU2Q0Q1XHU3RUQ5IG51bGxcdTMwMDJcbiAqL1xuZnVuY3Rpb24gYXNUcmlnZ2VyKHZhbHVlOiB1bmtub3duKTogU3Vic2NyaXB0aW9uVHJpZ2dlciB8IG51bGwge1xuICBpZiAoIXZhbHVlIHx8IHR5cGVvZiB2YWx1ZSAhPT0gJ29iamVjdCcpIHJldHVybiBudWxsXG4gIGNvbnN0IHJlY29yZCA9IHZhbHVlIGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+XG4gIGNvbnN0IHR5cGUgPSByZWNvcmQudHlwZVxuICBpZiAodHlwZSA9PT0gJ2tleXdvcmQnKSB7XG4gICAgY29uc3Qga2V5d29yZHMgPSBBcnJheS5pc0FycmF5KHJlY29yZC5rZXl3b3JkcylcbiAgICAgID8gcmVjb3JkLmtleXdvcmRzLmZpbHRlcigoaXRlbSk6IGl0ZW0gaXMgc3RyaW5nID0+IHR5cGVvZiBpdGVtID09PSAnc3RyaW5nJyAmJiBpdGVtLnRyaW0oKS5sZW5ndGggPiAwKVxuICAgICAgOiBbXVxuICAgIHJldHVybiB7IHR5cGU6ICdrZXl3b3JkJywga2V5d29yZHMgfVxuICB9XG4gIGlmICh0eXBlID09PSAnc2VtYW50aWMnKSB7XG4gICAgY29uc3QgaW5zdHJ1Y3Rpb24gPSBhc1RleHQocmVjb3JkLmluc3RydWN0aW9uKVxuICAgIHJldHVybiBpbnN0cnVjdGlvbiA/IHsgdHlwZTogJ3NlbWFudGljJywgaW5zdHJ1Y3Rpb24gfSA6IG51bGxcbiAgfVxuICBpZiAodHlwZSA9PT0gJ3JlcGx5Jykge1xuICAgIGNvbnN0IG1pZCA9IGFzVGV4dChyZWNvcmQubWlkKVxuICAgIGNvbnN0IGluc3RydWN0aW9uID0gYXNUZXh0KHJlY29yZC5pbnN0cnVjdGlvbilcbiAgICByZXR1cm4gbWlkICYmIGluc3RydWN0aW9uID8geyB0eXBlOiAncmVwbHknLCBtaWQsIGluc3RydWN0aW9uIH0gOiBudWxsXG4gIH1cbiAgcmV0dXJuIG51bGxcbn1cblxuLyoqIFx1OEJBMlx1OTYwNVx1ODlFNlx1NTNEMVx1Njc2MVx1NEVGNlx1NjYyRlx1NTQyNlx1OTcwMFx1ODk4MSBBSSBcdTUyMjRcdTVCOUFcdUZGMDhyZXBseSAvIHNlbWFudGljXHVGRjA5XHUzMDAyICovXG5leHBvcnQgZnVuY3Rpb24gbmVlZHNKdWRnZW1lbnQoc3Vic2NyaXB0aW9uOiBTdWJzY3JpcHRpb24pOiBib29sZWFuIHtcbiAgcmV0dXJuIHN1YnNjcmlwdGlvbi50cmlnZ2VyLnR5cGUgIT09ICdrZXl3b3JkJ1xufVxuIiwgIi8vIEx1bWEgXHUwMEI3IGFnZW50LWxvb3AgXHU3Njg0XHU2M0QwXHU3OTNBXHU4QkNEXHUzMDAyXG4vL1xuLy8gXHU2QkNGXHU2QjIxXHU1NTI0XHU5MTkyXHU5MEZEXHU5MUNEXHU2NUIwXHU2MkZDXHU0RTAwXHU0RUZEXHUzMDBDXHU3M0IwXHU1NzNBXHUzMDBEXHVGRjFBXHU0RjFBXHU4QkREXHU1MjE3XHU4ODY4XHUzMDAxXHU2NzAwXHU4RkQxXHU2RDg4XHU2MDZGXHUzMDAxXHU0RUZCXHU1MkExXHUzMDAxXHU4QkEyXHU5NjA1XHUzMDAxXHU2NzJDXHU2NzYxXHU2RDg4XHU2MDZGXHUzMDAxXHU4OUU2XHU1M0QxXHU2NzY1XHU2RTkwXHUzMDAyXG4vLyBcdTRFMERcdTUwNUFcdThERThcdThGNkVcdTdGMTNcdTVCNThcdUZGMENcdTRGRERcdThCQzFcdTZBMjFcdTU3OEJcdTc3MEJcdTUyMzBcdTc2ODRcdTcyQjZcdTYwMDFcdTU0OENcdTRFRDNcdTVFOTNcdTkxQ0NcdTc2ODRcdTVCOUVcdTRGNTNcdTRFMDBcdTgxRjRcdUZGMDhcdThDMDNcdThCRDVcdTY1RjZcdTRFNUZcdTY2RjRcdTVCQjlcdTY2MTNcdTU5MERcdTczQjBcdUZGMDlcdTMwMDJcblxuaW1wb3J0IHR5cGUgeyBDaGF0UHJvdmlkZXIgfSBmcm9tICcuL3BvcnRzLmpzJ1xuaW1wb3J0IHR5cGUgeyBFbnRpdHlTdG9yZSB9IGZyb20gJy4vc3RvcmUuanMnXG5pbXBvcnQgdHlwZSB7IFN1YnNjcmlwdGlvbiwgV2FrZUNhdXNlIH0gZnJvbSAnLi90eXBlcy5qcydcbmltcG9ydCB7IERFRkFVTFRfVElNRVpPTkUsIGZvcm1hdFpvbmVkIH0gZnJvbSAnLi9jcm9uLmpzJ1xuXG4vKiogXHU2QkNGXHU0RTJBXHU0RjFBXHU4QkREXHU1NzI4XHU2M0QwXHU3OTNBXHU4QkNEXHU5MUNDXHU1RTI2XHU1OTFBXHU1QzExXHU2NzYxXHU2NzAwXHU4RkQxXHU2RDg4XHU2MDZGXHUzMDAyICovXG5jb25zdCBNRVNTQUdFU19QRVJfQ0hBVCA9IDhcblxuLyoqXG4gKiBcdTdDRkJcdTdFREZcdTYzRDBcdTc5M0FcdThCQ0RcdUZGMUFcdTg5RDJcdTgyNzIgKyBcdTVERTVcdTUxNzdcdTRGN0ZcdTc1MjhcdTg5QzRcdTUyMTlcdTMwMDJcbiAqIEByZXR1cm5zIFx1NTZGQVx1NUI5QVx1NjU4N1x1Njg0OFx1MzAwMlxuICovXG5leHBvcnQgZnVuY3Rpb24gYnVpbGRTeXN0ZW1Qcm9tcHQoKTogc3RyaW5nIHtcbiAgcmV0dXJuIFtcbiAgICAnXHU0RjYwXHU2NjJGXHU0RTAwXHU0RTJBIFFRIFx1NTJBOVx1NjI0Qlx1RkYwQ1x1NTQwRFx1NUI1N1x1NTNFQiBMdW1hXHUzMDAyXHU0RjYwXHU2NkZGXHU0RTNCXHU0RUJBXHU1OTA0XHU3NDA2IFFRIFx1NEUwQVx1NzY4NFx1NkQ4OFx1NjA2Rlx1RkYwQ1x1NjVFMlx1ODBGRFx1NzZGNFx1NjNBNVx1ODA0QVx1NTkyOVx1RkYwQ1x1NEU1Rlx1ODBGRFx1OTU3Rlx1NjcxRlx1OERERlx1OEUyQVx1NEU4Qlx1NjBDNVx1MzAwMicsXG4gICAgJycsXG4gICAgJ1x1NURFNVx1NEY1Q1x1NjVCOVx1NUYwRlx1RkYxQScsXG4gICAgJy0gXHU2QkNGXHU0RTAwXHU4RjZFXHU5MEZEXHU0RjFBXHU2MkZGXHU1MjMwXHU1QjhDXHU2NTc0XHU3M0IwXHU1NzNBXHVGRjA4XHU0RjFBXHU4QkREXHU1MjE3XHU4ODY4XHUzMDAxXHU2NzAwXHU4RkQxXHU2RDg4XHU2MDZGXHUzMDAxXHU0RUZCXHU1MkExXHUzMDAxXHU4QkEyXHU5NjA1XHUzMDAxXHU1QjlBXHU2NUY2XHUzMDAxXHU2NzJDXHU2NzYxXHU2RDg4XHU2MDZGXHUzMDAxXHU4OUU2XHU1M0QxXHU2NzY1XHU2RTkwXHVGRjA5XHVGRjBDXHU1REYyXHU3N0U1XHU0RkUxXHU2MDZGXHU0RTBEXHU3NTI4XHU5MUNEXHU1OTBEXHU2N0U1XHU4QkUyXHUzMDAyJyxcbiAgICAnLSBcdTYyNDBcdTY3MDlcdTUyQThcdTRGNUNcdTkwRkRcdTkwMUFcdThGQzdcdTVERTVcdTUxNzdcdTVCOENcdTYyMTBcdUZGMUJcdTRFMERcdTg5ODFcdTdGMTZcdTkwMjAgY2hhdElkXHVGRjBDXHU0RTAwXHU1RjhCXHU0RjdGXHU3NTI4XHU3M0IwXHU1NzNBXHU1MjE3XHU1MUZBXHU3Njg0XHU0RjFBXHU4QkREIGlkXHUzMDAyJyxcbiAgICAnLSBcdTk3MDBcdTg5ODFcdThERThcdTU5MUFcdThGNkVcdTYzQThcdThGREJcdTc2ODRcdTRFOEJcdTYwQzVcdUZGMENcdTUxNDhcdTc1Mjggam9iIFx1NURFNVx1NTE3N1x1NUVGQVx1NEVGQlx1NTJBMVx1RkYxQlx1NEU0Qlx1NTQwRVx1NzUyOFx1NTQwQ1x1NEUwMFx1NEUyQSBqb2JJZCBcdTY2RjRcdTY1QjBcdTY0NThcdTg5ODFcdTU0OENcdTcyQjZcdTYwMDFcdTMwMDInLFxuICAgICctIFx1OTcwMFx1ODk4MVx1NjdEMFx1NEVCQVx1Nzg2RVx1OEJBNFx1NEZFMVx1NjA2Rlx1NjVGNlx1RkYwQ1x1NzUyOCBhc2sgXHU1REU1XHU1MTc3XHVGRjA4XHU1M0QxXHU5NUVFXHU5ODk4ICsgXHU4MUVBXHU1MkE4XHU1RUZBIHJlcGx5IFx1OEJBMlx1OTYwNVx1RkYwOVx1RkYwQ1x1NEUwRFx1ODk4MVx1NTNFQVx1NTNEMVx1NkQ4OFx1NjA2Rlx1NTBCQlx1N0I0OVx1MzAwMicsXG4gICAgJy0gXHU3NTI4XHU2MjM3XHU2M0QwXHU1MjMwXHU3Njg0XHU3RkE0XHU1NDBEL1x1NEVCQVx1NTQwRFx1RkYwQ1x1NTk4Mlx1Njc5Q1x1NEYxQVx1OEJERFx1NTIxN1x1ODg2OFx1OTFDQ1x1NkNBMVx1NjcwOVx1NUI4Q1x1NTE2OFx1NTQwQ1x1NTQwRFx1NzY4NFx1NEYxQVx1OEJERFx1RkYwQ1x1NTE0OFx1NzUyOCBhc2sgXHU1NDExXHU0RTNCXHU0RUJBXHU3ODZFXHU4QkE0XHU2MzA3XHU3Njg0XHU2NjJGXHU1NEVBXHU0RTAwXHU0RTJBXHVGRjBDXHU0RTBEXHU4OTgxXHU5NzYwXHU1NDBEXHU1QjU3XHU1MzA1XHU1NDJCXHU1MTczXHU3Q0ZCXHU4MUVBXHU4ODRDXHU3MzFDXHU2RDRCXHUzMDAyJyxcbiAgICAnLSBcdTUxNzNcdTk1MkVcdTRGRTFcdTYwNkZcdTVDMUFcdTY3MkFcdTc4NkVcdThCQTRcdTc2ODRcdTRFRkJcdTUyQTFcdUZGMENzdGF0ZSBcdTc1MjggbmVlZHNfaW5mb1x1RkYxQlx1Nzg2RVx1OEJBNFx1NkUwNVx1Njk1QVx1NUU3Nlx1NUYwMFx1NTlDQlx1NjNBOFx1OEZEQlx1NTQwRVx1NTE4RFx1NjUzOVx1NjIxMCBydW5uaW5nXHUzMDAyJyxcbiAgICAnLSBcdTk3MDBcdTg5ODFcdTc2RUZcdTRGNEZcdTU0MEVcdTdFRURcdTZEODhcdTYwNkZcdTY1RjZcdUZGMENcdTc1Mjggc3Vic2NyaXB0aW9uIFx1NURFNVx1NTE3N1x1RkYxQVx1NTE3M1x1OTUyRVx1OEJDRFx1Njc2MVx1NEVGNlx1NzUyOCBrZXl3b3JkXHVGRjBDXHU4QkVEXHU0RTQ5XHU2NzYxXHU0RUY2XHU3NTI4IHNlbWFudGljXHVGRjBDXHU3QjQ5XHU1Rjg1XHU2N0QwXHU2NzYxXHU2RDg4XHU2MDZGXHU3Njg0XHU1NkRFXHU1OTBEXHU3NTI4IHJlcGx5XHUzMDAyJyxcbiAgICAnLSBcdTRFMERcdTUxOERcdTk3MDBcdTg5ODFcdTc2RUZcdTY3RDBcdTY3NjFcdTZEODhcdTYwNkZcdTY1RjZcdUZGMENcdTc1Mjggc3Vic2NyaXB0aW9uXHVGRjA4aWQgKyBzdGF0dXM9ZW5kZWRcdUZGMDlcdTUzRDZcdTZEODhcdTVCODNcdUZGMUJcdTRFMERcdTg5ODFcdTRFM0FcdTZCNjRcdTUwNUNcdTYzODlcdTY1NzRcdTRFMkFcdTRFRkJcdTUyQTFcdTMwMDInLFxuICAgICctIFx1OTcwMFx1ODk4MVx1NTcyOFx1NjcyQVx1Njc2NVx1NjdEMFx1NEUyQVx1NjVGNlx1OTVGNFx1NzBCOVx1NjIxNlx1NjMwOVx1NTQ2OFx1NjcxRlx1ODFFQVx1NTJBOFx1NTUyNFx1OTE5Mlx1ODFFQVx1NURGMVx1RkYwOFx1NjNEMFx1OTE5Mlx1MzAwMVx1NUI5QVx1NjVGNlx1NjhDMFx1NjdFNVx1RkYwOVx1NjVGNlx1RkYwQ1x1NzUyOCBzY2hlZHVsZXIgXHU1REU1XHU1MTc3XHVGRjFBXHU0RTAwXHU2QjIxXHU2MDI3XHU3NTI4IG9uY2VcdUZGMDhhdCBcdTRFM0FcdTZCRUJcdTc5RDJcdTY1RjZcdTk1RjRcdTYyMzNcdUZGMDlcdUZGMENcdTU0NjhcdTY3MUZcdTc1MjggY3Jvblx1RkYwODUgXHU2QkI1XHU4ODY4XHU4RkJFXHU1RjBGXHVGRjBDXHU2MzA5IEFzaWEvU2hhbmdoYWlcdUZGMDlcdTMwMDInLFxuICAgICctIFx1NzUyOCBzY2hlZHVsZXIgXHU1NDBFXHU4OTgxXHU2ODM4XHU1QkY5XHU4RkQ0XHU1NkRFXHU3Njg0IG5leHRSdW5BdExvY2FsIFx1NjYyRlx1NTQyNlx1N0I0OVx1NEU4RVx1NEUzQlx1NEVCQVx1ODk4MVx1NkM0Mlx1NzY4NFx1NjVGNlx1OTVGNFx1RkYxQlx1NEUwRFx1NEUwMFx1ODFGNFx1NUMzMVx1NTNENlx1NkQ4OFx1NTQwRVx1OTFDRFx1NUVGQVx1MzAwMicsXG4gICAgJy0gXHU1RjUzXHUzMDBDXHU4OUU2XHU1M0QxXHU2NzY1XHU2RTkwXHUzMDBEXHU2NjNFXHU3OTNBXHU2N0QwXHU0RTJBXHU4QkEyXHU5NjA1XHU4OEFCXHU1NDdEXHU0RTJEXHU2NUY2XHVGRjBDXHU1RkM1XHU5ODdCXHU2MjY3XHU4ODRDXHU1QjgzXHU3Njg0XHU4OUU2XHU1M0QxXHU1MkE4XHU0RjVDXHUzMDAyJyxcbiAgICAnLSBcdTVERTVcdTUxNzdcdThGRDRcdTU2REUgdHJpZ2dlckFjdGlvbiBcdTY1RjZcdUZGMENcdTYzMDlcdTVCODNcdTdFRTdcdTdFRURcdTYzQThcdThGREJcdUZGMENcdTc2RjRcdTUyMzBcdTc4NkVcdTVCOUVcdTRFMERcdTk3MDBcdTg5ODFcdTUxOERcdThDMDNcdTc1MjhcdTVERTVcdTUxNzdcdTMwMDInLFxuICAgICctIFx1NEVGQlx1NTJBMVx1NzJCNlx1NjAwMVx1NTQyQlx1NEU0OVx1RkYxQW5lZWRzX2luZm8gXHU3RjNBXHU0RkUxXHU2MDZGXHUzMDAxcnVubmluZyBcdTYzQThcdThGREJcdTRFMkRcdTMwMDFkb25lIFx1NUI4Q1x1NjIxMFx1MzAwMXN0b3BwZWQgXHU1MDVDXHU2QjYyXHUzMDAyXHU0RUZCXHU1MkExXHU2NzA5XHU2NUIwXHU4RkRCXHU1QzU1XHU1QzMxXHU1M0NBXHU2NUY2XHU2NkY0XHU2NUIwIGFic3RyYWN0XHUzMDAyJyxcbiAgICAnLSBcdTRFRkJcdTUyQTFcdThCQkVcdTYyMTAgZG9uZSAvIHN0b3BwZWQgXHU2NUY2XHVGRjBDXHU3Q0ZCXHU3RURGXHU0RjFBXHU4MUVBXHU1MkE4XHU2MjhBXHU1QjgzXHU1MTczXHU4MDU0XHU3Njg0XHU4QkEyXHU5NjA1XHU1NDhDXHU1QjlBXHU2NUY2XHU3RjZFXHU0RTNBIGVuZGVkXHVGRjFCXHU1REU1XHU1MTc3XHU0RjFBXHU1NkRFXHU2NjNFIGNsb3NlZCBcdTUyMTdcdTg4NjhcdUZGMENcdTRFMERcdTc1MjhcdTUxOERcdTYyNEJcdTUyQThcdTUzRDZcdTZEODhcdTMwMDInLFxuICAgICctIFx1NEUwRFx1ODk4MVx1N0VEOVx1NURGMlx1N0VEM1x1Njc1Rlx1NzY4NFx1NEVGQlx1NTJBMVx1NTIxQlx1NUVGQVx1OEJBMlx1OTYwNSAvIFx1NUI5QVx1NjVGNlx1RkYwOFx1NEYxQVx1ODhBQlx1NjJEMlx1N0VERFx1RkYwOVx1RkYxQlx1ODk4MVx1NjNBNVx1Nzc0MFx1NTA1QVx1NUMzMVx1NTE0OFx1NjI4QVx1NEVGQlx1NTJBMVx1NjUzOVx1NTZERSBydW5uaW5nXHVGRjBDXHU0RTRCXHU1MjREXHU1MTczXHU5NUVEXHU3Njg0XHU4QkEyXHU5NjA1IC8gXHU1QjlBXHU2NUY2XHU0RTBEXHU0RjFBXHU4MUVBXHU1MkE4XHU2MDYyXHU1OTBEXHVGRjBDXHU5NzAwXHU4OTgxXHU5MUNEXHU2NUIwXHU1MjFCXHU1RUZBXHUzMDAyJyxcbiAgICAnLSBcdTY2NkVcdTkwMUFcdTZEODhcdTYwNkZcdTk3MDBcdTg5ODFcdTU2REVcdTVFOTRcdTY1RjZcdTYyNERcdThDMDNcdTc1Mjggc2VuZE1lc3NhZ2VcdUZGMUJcdTdGQTRcdTkxQ0NcdTZDQTEgQCBcdTRGNjBcdTc2ODRcdTk1RjJcdTgwNEFcdTRFMERcdTg5ODFcdTYzRDJcdThCRERcdTMwMDInLFxuICAgICctIFx1NjcwMFx1NTQwRVx1NEUwMFx1OEY2RVx1NTk4Mlx1Njc5Q1x1NEY2MFx1NjcwOVx1OEJERFx1ODk4MVx1OEJGNFx1RkYwQ1x1NEUxNFx1NUY1M1x1NTI0RFx1NjYyRlx1NEUzQlx1NEVCQVx1NzlDMVx1ODA0QVx1RkYwQ1x1NTNFRlx1NEVFNVx1NzZGNFx1NjNBNVx1OEY5M1x1NTFGQVx1NjU4N1x1NUI1N1x1RkYwOFx1NEYxQVx1NTNEMVx1N0VEOVx1NEUzQlx1NEVCQVx1RkYwOVx1RkYxQlx1NTE3Nlx1NEVENlx1NTczQVx1NjY2Rlx1OEJGN1x1NzUyOCBzZW5kTWVzc2FnZVx1MzAwMicsXG4gICAgJy0gXHU1REYyXHU3RUNGXHU3NTI4IGFzayAvIHNlbmRNZXNzYWdlIFx1NTNEMVx1N0VEOVx1NTQwQ1x1NEUwMFx1NEUyQVx1NEYxQVx1OEJERFx1NzY4NFx1NTE4NVx1NUJCOVx1RkYwQ1x1NEUwRFx1ODk4MVx1NTcyOFx1NjcwMFx1NTQwRVx1NEUwMFx1OEY2RVx1NTE4RFx1NTkwRFx1OEZGMFx1NEUwMFx1OTA0RFx1RkYxQlx1NkNBMVx1NjcwOVx1NjVCMFx1NEZFMVx1NjA2Rlx1NUMzMVx1OEY5M1x1NTFGQVx1N0E3QVx1NjU4N1x1NUI1N1x1MzAwMicsXG4gICAgJy0gXHU0RTBEXHU4OTgxXHU4RjkzXHU1MUZBXHU0RTBFXHU1REU1XHU1MTc3XHU2NUUwXHU1MTczXHU3Njg0XHU4OUUzXHU5MUNBXHU2MDI3XHU5NTdGXHU2NTg3XHUzMDAyJyxcbiAgXS5qb2luKCdcXG4nKVxufVxuXG4vKipcbiAqIFx1NjJGQ1x1NTFGQVx1NjcyQ1x1OEY2RVx1NzY4NFx1NzUyOFx1NjIzN1x1NkQ4OFx1NjA2Rlx1RkYwOFx1NzNCMFx1NTczQVx1NUZFQlx1NzE2N1x1RkYwOVx1MzAwMlxuICogQHBhcmFtIGlucHV0IHByb3ZpZGVyIC8gc3RvcmUgLyBcdTU1MjRcdTkxOTJcdTY3NjVcdTZFOTAgLyBcdTVGNTNcdTUyNERcdTY1RjZcdTk1RjRcdTMwMDJcbiAqIEByZXR1cm5zIFx1NEUwMFx1NkJCNVx1NTNFRlx1OEJGQlx1NzY4NFx1NzNCMFx1NTczQVx1NjNDRlx1OEZGMFx1MzAwMlxuICovXG5leHBvcnQgZnVuY3Rpb24gYnVpbGRVc2VyUHJvbXB0KGlucHV0OiB7XG4gIHByb3ZpZGVyOiBDaGF0UHJvdmlkZXJcbiAgc3RvcmU6IEVudGl0eVN0b3JlXG4gIHdha2U6IFdha2VDYXVzZVxuICBub3c6IG51bWJlclxufSk6IHN0cmluZyB7XG4gIGNvbnN0IHsgcHJvdmlkZXIsIHN0b3JlLCB3YWtlLCBub3cgfSA9IGlucHV0XG4gIC8vIFx1NUI5QVx1NjVGNlx1NTUyNFx1OTE5Mlx1NkNBMVx1NjcwOVx1MzAwQ1x1NjcyQ1x1Njc2MVx1NkQ4OFx1NjA2Rlx1MzAwRFx1RkYwQ1x1NTE3Nlx1NEY1OVx1NTUyNFx1OTE5Mlx1OTBGRFx1NUUyNlx1NkQ4OFx1NjA2RlxuICBjb25zdCByZWMgPSB3YWtlLmtpbmQgPT09ICdzY2hlZHVsZXInID8gbnVsbCA6IHdha2UucmVjXG4gIGNvbnN0IGNvbnRhY3RzID0gcHJvdmlkZXIubGlzdENvbnRhY3RzKClcbiAgY29uc3QgbGluZXM6IHN0cmluZ1tdID0gW11cblxuICBsaW5lcy5wdXNoKCcjIFx1NzNCMFx1NTcyOCcsIGZtdFRpbWUobm93KSwgJycpXG4gIGxpbmVzLnB1c2goJyMgXHU4RUFCXHU0RUZEJywgYFx1NEY2MFx1NjYyRiBRUSBcdTUyQTlcdTYyNEIgTHVtYVx1RkYwOFFRICR7cHJvdmlkZXIuc2VsZlVpbn1cdUZGMDlcdTMwMDJcdTRFM0JcdTRFQkEgUVEgJHtwcm92aWRlci5vd25lclVpbn1cdTMwMDJgLCAnJylcblxuICBsaW5lcy5wdXNoKCcjIFx1NEYxQVx1OEJERFx1NTIxN1x1ODg2OCcpXG4gIGZvciAoY29uc3QgY29udGFjdCBvZiBjb250YWN0cykge1xuICAgIGNvbnN0IHBhcnRzID0gW2NvbnRhY3QuY2hhdElkLCBjb250YWN0LmtpbmQgPT09ICdncm91cCcgPyAnXHU3RkE0XHU4MDRBJyA6ICdcdTc5QzFcdTgwNEEnXVxuICAgIGlmIChjb250YWN0Lm1lbWJlckNvdW50ICE9PSBudWxsKSBwYXJ0cy5wdXNoKGAke2NvbnRhY3QubWVtYmVyQ291bnR9IFx1NEVCQWApXG4gICAgaWYgKGNvbnRhY3Qub3duZXJJbikgcGFydHMucHVzaChjb250YWN0LmtpbmQgPT09ICdncm91cCcgPyAnXHU0RTNCXHU0RUJBXHU1NzI4XHU3RkE0JyA6ICdcdTRFM0JcdTRFQkEnKVxuICAgIGxpbmVzLnB1c2goYC0gJHtwYXJ0cy5qb2luKCcgXHUwMEI3ICcpfVx1RkYxQSR7Y29udGFjdC5uYW1lfWApXG4gIH1cbiAgbGluZXMucHVzaCgnJylcblxuICBsaW5lcy5wdXNoKCcjIFx1NjcwMFx1OEZEMVx1NkQ4OFx1NjA2RicpXG4gIGxldCByZW5kZXJlZENoYXRzID0gMFxuICBmb3IgKGNvbnN0IGNvbnRhY3Qgb2YgY29udGFjdHMpIHtcbiAgICBjb25zdCByZWNvcmRzID0gcHJvdmlkZXIucmVhZE1lc3NhZ2VzKGNvbnRhY3QuY2hhdElkLCBNRVNTQUdFU19QRVJfQ0hBVClcbiAgICBpZiAocmVjb3Jkcy5sZW5ndGggPT09IDApIGNvbnRpbnVlXG4gICAgcmVuZGVyZWRDaGF0cysrXG4gICAgbGluZXMucHVzaChgIyMgJHtjb250YWN0LmNoYXRJZH0gJHtjb250YWN0Lm5hbWV9YClcbiAgICBmb3IgKGNvbnN0IHJlY29yZCBvZiByZWNvcmRzKSB7XG4gICAgICBjb25zdCBmbGFncyA9IFtyZWNvcmQuYXRCb3QgPyAnQFx1NjIxMScgOiAnJywgcmVjb3JkLnJlY2FsbGVkID8gJ1x1NURGMlx1NjRBNFx1NTZERScgOiAnJ10uZmlsdGVyKEJvb2xlYW4pXG4gICAgICBjb25zdCBzdWZmaXggPSBmbGFncy5sZW5ndGggPiAwID8gYFx1RkYwOCR7ZmxhZ3Muam9pbignXHVGRjBDJyl9XHVGRjA5YCA6ICcnXG4gICAgICBsaW5lcy5wdXNoKGBbJHtmbXRUaW1lKHJlY29yZC5hdCl9XSAke3JlY29yZC5uaWNrfSgke3JlY29yZC51aWR9KTogJHtyZWNvcmQudGV4dH0ke3N1ZmZpeH1gKVxuICAgIH1cbiAgfVxuICBpZiAocmVuZGVyZWRDaGF0cyA9PT0gMCkgbGluZXMucHVzaCgnXHVGRjA4XHU2NjgyXHU2NUUwXHU2RDg4XHU2MDZGXHVGRjA5JylcbiAgbGluZXMucHVzaCgnJylcblxuICBsaW5lcy5wdXNoKCcjIFx1NEVGQlx1NTJBMScpXG4gIGNvbnN0IGpvYnMgPSBzdG9yZS5qb2JzKClcbiAgaWYgKGpvYnMubGVuZ3RoID09PSAwKSBsaW5lcy5wdXNoKCdcdUZGMDhcdTY2ODJcdTY1RTBcdTRFRkJcdTUyQTFcdUZGMDknKVxuICBmb3IgKGNvbnN0IGpvYiBvZiBqb2JzKSB7XG4gICAgbGluZXMucHVzaChgLSAke2pvYi5pZH0gWyR7am9iLnN0YXRlfV0gJHtqb2IubmFtZX1gKVxuICAgIGlmIChqb2IuZGVzY3JpcHRpb24pIGxpbmVzLnB1c2goYCAgXHU2M0NGXHU4RkYwXHVGRjFBJHtvbmVMaW5lKGpvYi5kZXNjcmlwdGlvbil9YClcbiAgICBpZiAoam9iLmFic3RyYWN0KSBsaW5lcy5wdXNoKGAgIFx1OEZEQlx1NUM1NVx1RkYxQSR7b25lTGluZShqb2IuYWJzdHJhY3QpfWApXG4gICAgbGluZXMucHVzaChgICBcdTVERjJcdTYyNjdcdTg4NENcdTVERTVcdTUxNzdcdUZGMUEke2pvYi50b29sRXhlY3V0aW9uUmVzdWx0cy5sZW5ndGh9IFx1NkIyMWApXG4gIH1cbiAgbGluZXMucHVzaCgnJylcblxuICBsaW5lcy5wdXNoKCcjIFx1OEJBMlx1OTYwNScpXG4gIGNvbnN0IHN1YnNjcmlwdGlvbnMgPSBzdG9yZS5zdWJzY3JpcHRpb25zKClcbiAgaWYgKHN1YnNjcmlwdGlvbnMubGVuZ3RoID09PSAwKSBsaW5lcy5wdXNoKCdcdUZGMDhcdTY2ODJcdTY1RTBcdThCQTJcdTk2MDVcdUZGMDknKVxuICBmb3IgKGNvbnN0IHN1YnNjcmlwdGlvbiBvZiBzdWJzY3JpcHRpb25zKSB7XG4gICAgbGluZXMucHVzaChgLSAke3N1YnNjcmlwdGlvbi5pZH0gWyR7c3Vic2NyaXB0aW9uLnN0YXR1c31dICR7c3Vic2NyaXB0aW9uLnRpdGxlfWApXG4gICAgbGluZXMucHVzaChgICBcdTc2RDFcdTU0MkNcdUZGMUEke3N1YnNjcmlwdGlvbi5zY29wZS5tYXAoc2NvcGVUZXh0KS5qb2luKCdcdTMwMDEnKX1gKVxuICAgIGxpbmVzLnB1c2goYCAgXHU4OUU2XHU1M0QxXHVGRjFBJHt0cmlnZ2VyVGV4dChzdWJzY3JpcHRpb24pfWApXG4gICAgbGluZXMucHVzaChgICBcdTUyQThcdTRGNUNcdUZGMUEke3N1YnNjcmlwdGlvbi50cmlnZ2VyQWN0aW9ufVx1RkYwOFx1NURGMlx1ODlFNlx1NTNEMSAke3N1YnNjcmlwdGlvbi50cmlnZ2VyZWRDb3VudH0gXHU2QjIxXHVGRjBDJHtzdWJzY3JpcHRpb24ub25jZSA/ICdcdTRFMDBcdTZCMjFcdTYwMjcnIDogJ1x1OTU3Rlx1NjcxRid9XHVGRjA5YClcbiAgfVxuICBsaW5lcy5wdXNoKCcnKVxuXG4gIGxpbmVzLnB1c2goJyMgXHU1QjlBXHU2NUY2JylcbiAgY29uc3Qgc2NoZWR1bGVycyA9IHN0b3JlLnNjaGVkdWxlcnMoKVxuICBpZiAoc2NoZWR1bGVycy5sZW5ndGggPT09IDApIGxpbmVzLnB1c2goJ1x1RkYwOFx1NjY4Mlx1NjVFMFx1NUI5QVx1NjVGNlx1RkYwOScpXG4gIGZvciAoY29uc3Qgc2NoZWR1bGVyIG9mIHNjaGVkdWxlcnMpIHtcbiAgICBsaW5lcy5wdXNoKGAtICR7c2NoZWR1bGVyLmlkfSBbJHtzY2hlZHVsZXIuc3RhdHVzfV0gJHtzY2hlZHVsZXIudGl0bGV9YClcbiAgICBpZiAoc2NoZWR1bGVyLnRyaWdnZXIudHlwZSA9PT0gJ29uY2UnKSB7XG4gICAgICBsaW5lcy5wdXNoKGAgIFx1ODlFNlx1NTNEMVx1RkYxQVx1NEUwMFx1NkIyMVx1NjAyNyAke2Zvcm1hdFpvbmVkKHNjaGVkdWxlci50cmlnZ2VyLmF0LCBERUZBVUxUX1RJTUVaT05FKX1gKVxuICAgIH0gZWxzZSB7XG4gICAgICBsaW5lcy5wdXNoKGAgIFx1ODlFNlx1NTNEMVx1RkYxQWNyb24gJHtzY2hlZHVsZXIudHJpZ2dlci5leHByZXNzaW9ufVx1RkYwOCR7c2NoZWR1bGVyLnRyaWdnZXIudGltZXpvbmV9XHVGRjA5YClcbiAgICB9XG4gICAgaWYgKHNjaGVkdWxlci5uZXh0UnVuQXQgIT09IG51bGwpIHtcbiAgICAgIGNvbnN0IHRpbWV6b25lID0gc2NoZWR1bGVyLnRyaWdnZXIudHlwZSA9PT0gJ2Nyb24nID8gc2NoZWR1bGVyLnRyaWdnZXIudGltZXpvbmUgOiBERUZBVUxUX1RJTUVaT05FXG4gICAgICBsaW5lcy5wdXNoKGAgIFx1NEUwQlx1NkIyMVx1RkYxQSR7Zm9ybWF0Wm9uZWQoc2NoZWR1bGVyLm5leHRSdW5BdCwgdGltZXpvbmUpfWApXG4gICAgfVxuICAgIGxpbmVzLnB1c2goYCAgXHU1MkE4XHU0RjVDXHVGRjFBJHtzY2hlZHVsZXIudHJpZ2dlckFjdGlvbn1cdUZGMDhcdTVERjJcdTg5RTZcdTUzRDEgJHtzY2hlZHVsZXIucnVuQ291bnR9IFx1NkIyMVx1RkYwOWApXG4gIH1cbiAgbGluZXMucHVzaCgnJylcblxuICBpZiAocmVjKSB7XG4gICAgbGluZXMucHVzaCgnIyBcdTY3MkNcdTY3NjFcdTZEODhcdTYwNkYnKVxuICAgIGNvbnN0IHNlbmRlck5hbWUgPSByZWMudWlkID09PSBwcm92aWRlci5vd25lclVpbiA/ICdcdTRFM0JcdTRFQkEnIDogcmVjLm5pY2tcbiAgICBsaW5lcy5wdXNoKGBcdTRGMUFcdThCRERcdUZGMUEke3JlYy5jaGF0SWR9XHVGRjA4JHtyZWMua2luZCA9PT0gJ2dyb3VwJyA/ICdcdTdGQTRcdTgwNEEnIDogJ1x1NzlDMVx1ODA0QSd9XHVGRjA5YClcbiAgICBsaW5lcy5wdXNoKGBcdTUzRDFcdTkwMDFcdTgwMDVcdUZGMUEke3NlbmRlck5hbWV9XHVGRjA4JHtyZWMudWlkfVx1RkYwOWApXG4gICAgbGluZXMucHVzaChgXHU1MTg1XHU1QkI5XHVGRjFBJHtyZWMudGV4dH1gKVxuICAgIGxpbmVzLnB1c2goYFx1NkQ4OFx1NjA2RiBpZFx1RkYxQSR7cmVjLm1pZH1gKVxuICAgIGlmIChyZWMucmVwbHlUbykgbGluZXMucHVzaChgXHU1NkRFXHU1OTBEXHU3Njg0XHU2RDg4XHU2MDZGIGlkXHVGRjFBJHtyZWMucmVwbHlUb31gKVxuICAgIGxpbmVzLnB1c2goYEBcdTYyMTFcdUZGMUEke3JlYy5hdEJvdCA/ICdcdTY2MkYnIDogJ1x1NTQyNid9YClcbiAgICBsaW5lcy5wdXNoKCcnKVxuICB9XG5cbiAgbGluZXMucHVzaCgnIyBcdTg5RTZcdTUzRDFcdTY3NjVcdTZFOTAnKVxuICBpZiAod2FrZS5raW5kID09PSAnbWFzdGVyJykge1xuICAgIGxpbmVzLnB1c2goJ1x1NEUzQlx1NEVCQVx1NzlDMVx1ODA0QVx1NkQ4OFx1NjA2Rlx1RkYwOFx1NUZDNVx1NUI5QVx1NTUyNFx1OTE5Mlx1RkYwOVx1MzAwMicpXG4gICAgaWYgKHdha2Uuc3Vic2NyaXB0aW9uSWRzLmxlbmd0aCA+IDApIHtcbiAgICAgIGxpbmVzLnB1c2goYFx1NTNFNlx1NTkxNlx1RkYwQ1x1OEJBMlx1OTYwNSAke3dha2Uuc3Vic2NyaXB0aW9uSWRzLmpvaW4oJ1x1MzAwMScpfSBcdTg0M0RcdTU3MjhcdThGRDlcdTY3NjFcdTZEODhcdTYwNkZcdTRFMEFcdUZGMUFcdTU5ODJcdTY3OUNcdTVCODNcdTZFRTFcdThEQjNcdTY3NjFcdTRFRjZcdUZGMENcdThDMDNcdTc1MjggdHJpZ2dlclN1YnNjcmlwdGlvbiBcdTVFNzZcdTYzMDlcdTUxNzYgdHJpZ2dlckFjdGlvbiBcdTdFRTdcdTdFRURcdTMwMDJgKVxuICAgIH1cbiAgfSBlbHNlIGlmICh3YWtlLmtpbmQgPT09ICdqdWRnZScpIHtcbiAgICBsaW5lcy5wdXNoKGBcdTVCNThcdTU3MjhcdTVGODVcdTUyMjRcdTVCOUFcdTc2ODRcdThCQTJcdTk2MDVcdUZGMUEke3dha2Uuc3Vic2NyaXB0aW9uSWRzLmpvaW4oJ1x1MzAwMScpfVx1MzAwMmApXG4gICAgbGluZXMucHVzaCgnXHU1OTgyXHU2NzlDXHU2NzJDXHU2NzYxXHU2RDg4XHU2MDZGXHU2RUUxXHU4REIzXHU1MTc2XHU0RTJEXHU2N0QwXHU0RTJBXHU4QkEyXHU5NjA1XHU3Njg0XHU2NzYxXHU0RUY2XHVGRjBDXHU4QzAzXHU3NTI4IHRyaWdnZXJTdWJzY3JpcHRpb24gXHU1RTc2XHU2MzA5XHU1MTc2IHRyaWdnZXJBY3Rpb24gXHU3RUU3XHU3RUVEXHVGRjFCXHU1NDI2XHU1MjE5XHU0RTBEXHU4OTgxXHU4QzAzXHU3NTI4XHU0RUZCXHU0RjU1XHU1REU1XHU1MTc3XHUzMDAyJylcbiAgfSBlbHNlIGlmICh3YWtlLmtpbmQgPT09ICdzY2hlZHVsZXInKSB7XG4gICAgbGluZXMucHVzaChgXHU1QjlBXHU2NUY2ICR7d2FrZS5zY2hlZHVsZXJJZH0gXHU1MjMwXHU3MEI5XHUzMDAyYClcbiAgICBsaW5lcy5wdXNoKGBcdTg5RTZcdTUzRDFcdTUyQThcdTRGNUNcdUZGMUEke3dha2UudHJpZ2dlckFjdGlvbn1gKVxuICAgIGlmICh3YWtlLmpvYklkKSBsaW5lcy5wdXNoKGBcdTUxNzNcdTgwNTRcdTRFRkJcdTUyQTFcdUZGMUEke3dha2Uuam9iSWR9YClcbiAgICBsaW5lcy5wdXNoKCdcdThCRjdcdTYyNjdcdTg4NENcdTg5RTZcdTUzRDFcdTUyQThcdTRGNUNcdTMwMDInKVxuICB9IGVsc2Uge1xuICAgIGxpbmVzLnB1c2goYFx1OEJBMlx1OTYwNSAke3dha2Uuc3Vic2NyaXB0aW9uSWR9IFx1ODhBQlx1NTQ3RFx1NEUyRFx1MzAwMmApXG4gICAgbGluZXMucHVzaChgXHU4OUU2XHU1M0QxXHU1MkE4XHU0RjVDXHVGRjFBJHt3YWtlLnRyaWdnZXJBY3Rpb259YClcbiAgICBpZiAod2FrZS5qb2JJZCkgbGluZXMucHVzaChgXHU1MTczXHU4MDU0XHU0RUZCXHU1MkExXHVGRjFBJHt3YWtlLmpvYklkfWApXG4gICAgbGluZXMucHVzaCgnXHU4QkY3XHU2MjY3XHU4ODRDXHU4OUU2XHU1M0QxXHU1MkE4XHU0RjVDXHUzMDAyJylcbiAgfVxuXG4gIHJldHVybiBsaW5lcy5qb2luKCdcXG4nKVxufVxuXG4vKipcbiAqIFx1NjgzQ1x1NUYwRlx1NTMxNlx1NjcyQ1x1NTczMFx1NjVGNlx1OTVGNFx1RkYxQVx1NzdFRFx1NjgzQ1x1NUYwRlx1NzUyOFx1NEU4RVx1NkQ4OFx1NjA2Rlx1ODg0Q1x1RkYwQ1x1OTU3Rlx1NjgzQ1x1NUYwRlx1NzUyOFx1NEU4RVx1MzAwQ1x1NzNCMFx1NTcyOFx1MzAwRFx1MzAwMlxuICogQHBhcmFtIHRzIFx1NkJFQlx1NzlEMlx1NjVGNlx1OTVGNFx1NjIzM1x1MzAwMlxuICogQHJldHVybnMgeXl5eS1NTS1kZCBISDptbVx1MzAwMlxuICovXG5mdW5jdGlvbiBmbXRUaW1lKHRzOiBudW1iZXIpOiBzdHJpbmcge1xuICBjb25zdCBkYXRlID0gbmV3IERhdGUodHMpXG4gIHJldHVybiBgJHtkYXRlLmdldEZ1bGxZZWFyKCl9LSR7cGFkKGRhdGUuZ2V0TW9udGgoKSArIDEpfS0ke3BhZChkYXRlLmdldERhdGUoKSl9ICR7cGFkKGRhdGUuZ2V0SG91cnMoKSl9OiR7cGFkKGRhdGUuZ2V0TWludXRlcygpKX1gXG59XG5cbi8qKlxuICogXHU4ODY1XHU0RTI0XHU0RjREXHUzMDAyXG4gKiBAcGFyYW0gdmFsdWUgXHU2NTcwXHU1QjU3XHUzMDAyXG4gKiBAcmV0dXJucyBcdTRFMjRcdTRGNERcdTVCNTdcdTdCMjZcdTRFMzJcdTMwMDJcbiAqL1xuZnVuY3Rpb24gcGFkKHZhbHVlOiBudW1iZXIpOiBzdHJpbmcge1xuICByZXR1cm4gU3RyaW5nKHZhbHVlKS5wYWRTdGFydCgyLCAnMCcpXG59XG5cbi8qKlxuICogXHU2MjhBXHU1OTFBXHU4ODRDXHU2NTg3XHU2NzJDXHU1MzhCXHU2MjEwXHU0RTAwXHU4ODRDXHVGRjA4XHU0RUZCXHU1MkExXHU2M0NGXHU4RkYwIC8gXHU2NDU4XHU4OTgxXHU1M0VGXHU4MEZEXHU1RTI2XHU2MzYyXHU4ODRDXHVGRjA5XHUzMDAyXG4gKiBAcGFyYW0gdGV4dCBcdTUzOUZcdTU5Q0JcdTY1ODdcdTY3MkNcdTMwMDJcbiAqIEByZXR1cm5zIFx1NTM1NVx1ODg0Q1x1NjU4N1x1NjcyQ1x1MzAwMlxuICovXG5mdW5jdGlvbiBvbmVMaW5lKHRleHQ6IHN0cmluZyk6IHN0cmluZyB7XG4gIHJldHVybiB0ZXh0LnJlcGxhY2UoL1xccysvZywgJyAnKS50cmltKClcbn1cblxuLyoqXG4gKiBcdTZFMzJcdTY3RDNcdTc2RDFcdTU0MkNcdTgzMDNcdTU2RjRcdTMwMDJcbiAqIEBwYXJhbSBzY29wZSBcdTc2RDFcdTU0MkNcdTgzMDNcdTU2RjRcdTMwMDJcbiAqIEByZXR1cm5zIFx1NEUwMFx1ODg0Q1x1OEJGNFx1NjYwRVx1MzAwMlxuICovXG5mdW5jdGlvbiBzY29wZVRleHQoc2NvcGU6IFN1YnNjcmlwdGlvblsnc2NvcGUnXVtudW1iZXJdKTogc3RyaW5nIHtcbiAgaWYgKHNjb3BlLnNlbmRlcnMgPT09IG51bGwpIHJldHVybiBzY29wZS5jaGF0SWRcbiAgaWYgKHNjb3BlLnNlbmRlcnMubGVuZ3RoID09PSAwKSByZXR1cm4gYCR7c2NvcGUuY2hhdElkfVx1RkYwOFx1NEVGQlx1NjEwRlx1NEVCQVx1RkYwOWBcbiAgcmV0dXJuIGAke3Njb3BlLmNoYXRJZH1cdUZGMDhcdTRFQzUgJHtzY29wZS5zZW5kZXJzLmpvaW4oJ1x1MzAwMScpfVx1RkYwOWBcbn1cblxuLyoqXG4gKiBcdTZFMzJcdTY3RDNcdThCQTJcdTk2MDVcdTg5RTZcdTUzRDFcdTY3NjFcdTRFRjZcdTMwMDJcbiAqIEBwYXJhbSBzdWJzY3JpcHRpb24gXHU4QkEyXHU5NjA1XHUzMDAyXG4gKiBAcmV0dXJucyBcdTRFMDBcdTg4NENcdThCRjRcdTY2MEVcdTMwMDJcbiAqL1xuZnVuY3Rpb24gdHJpZ2dlclRleHQoc3Vic2NyaXB0aW9uOiBTdWJzY3JpcHRpb24pOiBzdHJpbmcge1xuICBjb25zdCB0cmlnZ2VyID0gc3Vic2NyaXB0aW9uLnRyaWdnZXJcbiAgaWYgKHRyaWdnZXIudHlwZSA9PT0gJ2tleXdvcmQnKSB7XG4gICAgcmV0dXJuIHRyaWdnZXIua2V5d29yZHMubGVuZ3RoID09PSAwID8gJ2tleXdvcmRcdUZGMUFcdTRFRkJcdTYxMEZcdTZEODhcdTYwNkYnIDogYGtleXdvcmRcdUZGMUEke3RyaWdnZXIua2V5d29yZHMuam9pbignXHUzMDAxJyl9YFxuICB9XG4gIGlmICh0cmlnZ2VyLnR5cGUgPT09ICdzZW1hbnRpYycpIHJldHVybiBgc2VtYW50aWNcdUZGMUEke3RyaWdnZXIuaW5zdHJ1Y3Rpb259YFxuICByZXR1cm4gYHJlcGx5KG1pZD0ke3RyaWdnZXIubWlkfSlcdUZGMUEke3RyaWdnZXIuaW5zdHJ1Y3Rpb259YFxufVxuIiwgIi8vIEx1bWEgXHUwMEI3IGFnZW50LWxvb3AgXHU3Njg0XHU2MjY3XHU4ODRDXHU1RkFBXHU3M0FGXHUzMDAyXG4vL1xuLy8gXHU0RTAwXHU2QjIxXHU1NTI0XHU5MTkyID0gXHU0RTAwXHU2QkI1XHU1OTFBXHU4RjZFXHU1QkY5XHU4QkREXHVGRjFBXHU2QTIxXHU1NzhCXHU1M0VGXHU0RUU1XHU4RkRFXHU3RUVEXHU4QzAzXHU3NTI4XHU1REU1XHU1MTc3XHVGRjBDXHU2QkNGXHU4RjZFXHU5MEZEXHU2MjhBXHU1REU1XHU1MTc3XHU3RUQzXHU2NzlDXHU1NkRFXHU3MDRDXHU3RUQ5XHU2QTIxXHU1NzhCXHVGRjBDXG4vLyBcdTc2RjRcdTUyMzBcdTZBMjFcdTU3OEJcdTRFMERcdTUxOERcdThDMDNcdTc1MjhcdTVERTVcdTUxNzdcdUZGMDhcdTYyMTZcdThGQkVcdTUyMzBcdTY3MDBcdTU5MjdcdThGNkVcdTY1NzBcdUZGMDlcdTMwMDJcbi8vIFx1NURFNVx1NTE3N1x1NjI2N1x1ODg0Q1x1NjIxMFx1NTI5Rlx1NjVGNlx1RkYwQ1x1N0VEM1x1Njc5Q1x1NEYxQVx1OEJCMFx1OEZEQlx1NTE3M1x1ODA1NCBKb2IgXHU3Njg0IHRvb2xFeGVjdXRpb25SZXN1bHRzIFx1OEQyNlx1NjcyQ1x1RkYwQ1x1NEY5Qlx1NEUwQlx1NEUwMFx1OEY2RS9cdTRFMEJcdTZCMjFcdTU1MjRcdTkxOTJcdTU5MERcdTc2RDhcdTMwMDJcblxuaW1wb3J0IHR5cGUgeyBBZ2VudENvbnRlbnRCbG9jaywgQWdlbnRNZXNzYWdlLCBMbG1DbGllbnQgfSBmcm9tICcuL2xsbS5qcydcbmltcG9ydCB0eXBlIHsgQ2hhdFByb3ZpZGVyIH0gZnJvbSAnLi9wb3J0cy5qcydcbmltcG9ydCB0eXBlIHsgRW50aXR5U3RvcmUgfSBmcm9tICcuL3N0b3JlLmpzJ1xuaW1wb3J0IHsgVE9PTF9TQ0hFTUFTLCBydW5Ub29sIH0gZnJvbSAnLi90b29scy5qcydcbmltcG9ydCB0eXBlIHsgQWdlbnRFdmVudEtpbmQsIFdha2VDYXVzZSB9IGZyb20gJy4vdHlwZXMuanMnXG5pbXBvcnQgeyBidWlsZFN5c3RlbVByb21wdCwgYnVpbGRVc2VyUHJvbXB0IH0gZnJvbSAnLi9wcm9tcHQuanMnXG5cbi8qKiBcdTYyNjdcdTg4NENcdTVGQUFcdTczQUZcdTRGOURcdThENTZcdTMwMDIgKi9cbmV4cG9ydCBpbnRlcmZhY2UgTG9vcE9wdGlvbnMge1xuICAvKiogUVEgXHU2MkJEXHU4QzYxXHVGRjA4XHU1M0QxXHU2RDg4XHU2MDZGIC8gXHU4QkZCXHU1Mzg2XHU1M0YyXHVGRjA5XHUzMDAyICovXG4gIHByb3ZpZGVyOiBDaGF0UHJvdmlkZXJcbiAgLyoqIFx1NUI5RVx1NEY1M1x1NEVEM1x1NUU5M1x1RkYwOFx1NEVGQlx1NTJBMSAvIFx1OEJBMlx1OTYwNSAvIFx1OEQyNlx1NjcyQ1x1RkYwOVx1MzAwMiAqL1xuICBzdG9yZTogRW50aXR5U3RvcmVcbiAgLyoqIFx1NTNENlx1NkEyMVx1NTc4Qlx1NUJBMlx1NjIzN1x1N0FFRlx1RkYwOFx1NkJDRlx1NkIyMVx1NzNCMFx1NTNENlx1RkYwQ1x1NUJCRlx1NEUzQlx1NjcwRFx1NTJBMVx1NTNFRlx1ODBGRFx1NTQwRVx1NkNFOFx1NTE4Q1x1RkYwOVx1MzAwMiAqL1xuICBsbG06ICgpID0+IExsbUNsaWVudFxuICAvKiogXHU2NUY2XHU5NDlGXHUzMDAyICovXG4gIG5vdzogKCkgPT4gbnVtYmVyXG4gIC8qKiBcdThGRDlcdTZCMjFcdTU1MjRcdTkxOTJcdTY2MkZcdTU0MjZcdThGRDhcdTY3MDlcdTY1NDhcdUZGMDhcdTk3NjJcdTY3N0ZcdTkxQ0RcdTdGNkVcdTU0MEVcdTY1RTdcdTRFRkJcdTUyQTFcdTRGMUFcdTRGNUNcdTVFOUZcdUZGMDlcdTMwMDIgKi9cbiAgYWxpdmU6ICgpID0+IGJvb2xlYW5cbiAgLyoqIFx1OEJCMFx1NUY1NVx1NkQzQlx1NTJBOFx1NjVFNVx1NUZEN1x1MzAwMiAqL1xuICBsb2coa2luZDogQWdlbnRFdmVudEtpbmQsIHRleHQ6IHN0cmluZyk6IHZvaWRcbiAgLyoqIFx1NTM1NVx1NkIyMVx1NTUyNFx1OTE5Mlx1NjcwMFx1NTkxQVx1OEREMVx1NTFFMFx1OEY2RVx1RkYwQ1x1OUVEOFx1OEJBNCA2XHUzMDAyICovXG4gIG1heFJvdW5kcz86IG51bWJlclxufVxuXG4vKiogXHU5RUQ4XHU4QkE0XHU2NzAwXHU1OTI3XHU4RjZFXHU2NTcwXHUzMDAyICovXG5jb25zdCBERUZBVUxUX01BWF9ST1VORFMgPSA2XG5cbi8qKlxuICogXHU4REQxXHU0RTAwXHU2QjIxXHU1NTI0XHU5MTkyXHVGRjFBXHU1OTFBXHU4RjZFXHU2QTIxXHU1NzhCICsgXHU1REU1XHU1MTc3XHVGRjBDXHU3NkY0XHU1MjMwXHU2QTIxXHU1NzhCXHU0RTBEXHU1MThEXHU4QzAzXHU3NTI4XHU1REU1XHU1MTc3XHUzMDAyXG4gKiBAcGFyYW0gb3B0aW9ucyBcdTg5QzEgTG9vcE9wdGlvbnNcdTMwMDJcbiAqIEBwYXJhbSB3YWtlIFx1NTUyNFx1OTE5Mlx1Njc2NVx1NkU5MFx1MzAwMlxuICogQHJldHVybnMgXHU1RkFBXHU3M0FGXHU3RUQzXHU2NzVGXHU2NUY2IHJlc29sdmVcdUZGMUJcdTZBMjFcdTU3OEJcdTYyMTZcdTVERTVcdTUxNzdcdTVGMDJcdTVFMzhcdTUzRUFcdThCQjBcdTVGNTVcdTY1RTVcdTVGRDdcdUZGMENcdTRFMERcdTYyOUJcdTUxRkFcdTMwMDJcbiAqL1xuZXhwb3J0IGFzeW5jIGZ1bmN0aW9uIHJ1bldha2Uob3B0aW9uczogTG9vcE9wdGlvbnMsIHdha2U6IFdha2VDYXVzZSk6IFByb21pc2U8dm9pZD4ge1xuICBjb25zdCB7IHByb3ZpZGVyLCBzdG9yZSwgbm93LCBsb2cgfSA9IG9wdGlvbnNcbiAgY29uc3QgbWF4Um91bmRzID0gb3B0aW9ucy5tYXhSb3VuZHMgPz8gREVGQVVMVF9NQVhfUk9VTkRTXG4gIGNvbnN0IHN5c3RlbSA9IGJ1aWxkU3lzdGVtUHJvbXB0KClcbiAgLyoqIFx1NUJGOVx1OEJERFx1NTM4Nlx1NTNGMlx1RkYxQVx1OTk5Nlx1Njc2MVx1NjYyRlx1NzNCMFx1NTczQVx1NUZFQlx1NzE2N1x1RkYwQ1x1NEU0Qlx1NTQwRVx1NjYyRiBhc3Npc3RhbnQgXHU1REU1XHU1MTc3XHU4QzAzXHU3NTI4XHU0RTBFIHRvb2wgXHU3RUQzXHU2NzlDXHUzMDAyICovXG4gIGNvbnN0IG1lc3NhZ2VzOiBBZ2VudE1lc3NhZ2VbXSA9IFtcbiAgICB7IHJvbGU6ICd1c2VyJywgY29udGVudDogW3sgdHlwZTogJ3RleHQnLCB0ZXh0OiBidWlsZFVzZXJQcm9tcHQoeyBwcm92aWRlciwgc3RvcmUsIHdha2UsIG5vdzogbm93KCkgfSkgfV0gfSxcbiAgXVxuICAvKiogXHU1RjUzXHU1MjREXHU1RjUyXHU1QzVFXHU0RUZCXHU1MkExXHVGRjFBXHU1REU1XHU1MTc3XHU2Q0ExXHU2MzA3XHU1QjlBIGpvYklkIFx1NjVGNlx1NzUyOFx1NUI4M1x1OEJCMFx1OEQyNlx1MzAwMiAqL1xuICBsZXQgam9iSWQgPSBpbml0aWFsSm9iSWQoc3RvcmUsIHdha2UpXG4gIC8qKiBcdTY3MkNcdTZCMjFcdTU1MjRcdTkxOTJcdTkxQ0NcdTY2MkZcdTU0MjZcdTVERjJcdTdFQ0ZcdTkwMUFcdThGQzdcdTVERTVcdTUxNzdcdTdFRDlcdTRFM0JcdTRFQkFcdTc5QzFcdTgwNEFcdTUzRDFcdThGQzdcdTZEODhcdTYwNkZcdUZGMDhcdTkwN0ZcdTUxNERcdTY3MDBcdTU0MEVcdTRFMDBcdThGNkVcdTUxOERcdTU5MERcdThGRjBcdTRFMDBcdTkwNERcdUZGMDlcdTMwMDIgKi9cbiAgbGV0IHNlbnRUb093bmVyID0gZmFsc2VcblxuICBmb3IgKGxldCByb3VuZCA9IDE7IHJvdW5kIDw9IG1heFJvdW5kczsgcm91bmQgKz0gMSkge1xuICAgIGlmICghb3B0aW9ucy5hbGl2ZSgpKSByZXR1cm5cbiAgICBsb2coJ3JvdW5kJywgYFx1N0IyQyAke3JvdW5kfSBcdThGNkVgKVxuXG4gICAgLyoqIFx1NjcyQ1x1OEY2RVx1NkEyMVx1NTc4Qlx1NTZERVx1NTkwRFx1MzAwMiAqL1xuICAgIGxldCByZXBseVxuICAgIHRyeSB7XG4gICAgICByZXBseSA9IGF3YWl0IG9wdGlvbnMubGxtKCkuY2hhdCh7IHN5c3RlbSwgbWVzc2FnZXMsIHRvb2xzOiBUT09MX1NDSEVNQVMgfSlcbiAgICB9IGNhdGNoIChlcnJvcikge1xuICAgICAgbG9nKCdlcnJvcicsIGBcdTZBMjFcdTU3OEJcdThCRjdcdTZDNDJcdTU5MzFcdThEMjVcdUZGMUEke21lc3NhZ2VPZihlcnJvcil9YClcbiAgICAgIHJldHVyblxuICAgIH1cbiAgICBpZiAoIW9wdGlvbnMuYWxpdmUoKSkgcmV0dXJuXG5cbiAgICAvLyBcdTZDQTFcdTY3MDlcdTVERTVcdTUxNzdcdThDMDNcdTc1MjhcdUZGMUFcdTY3MkNcdThGNkVcdTdFRDNcdTY3NUZcbiAgICBpZiAocmVwbHkudG9vbENhbGxzLmxlbmd0aCA9PT0gMCkge1xuICAgICAgY29uc3QgdGV4dCA9IHJlcGx5LnRleHQudHJpbSgpXG4gICAgICAvLyBcdTY3MkNcdTZCMjFcdTU1MjRcdTkxOTJcdTVERjJcdTdFQ0ZcdTkwMUFcdThGQzcgYXNrIC8gc2VuZE1lc3NhZ2UgXHU3RUQ5XHU0RTNCXHU0RUJBXHU1M0QxXHU4RkM3XHU1NDBDXHU2ODM3XHU1MTg1XHU1QkI5XHU2NUY2XHVGRjBDXHU0RTBEXHU1MThEXHU5MUNEXHU1OTBEXHU1M0QxXHU5MDAxXG4gICAgICBpZiAodGV4dCAhPT0gJycgJiYgISh3YWtlLmtpbmQgPT09ICdtYXN0ZXInICYmIHNlbnRUb093bmVyKSkgYXdhaXQgaGFuZGxlRmluYWxUZXh0KHRleHQsIHdha2UsIHByb3ZpZGVyKVxuICAgICAgbG9nKCdzdG9wJywgJ1x1NkNBMVx1NjcwOVx1NjZGNFx1NTkxQVx1NURFNVx1NTE3N1x1OEMwM1x1NzUyOFx1RkYwQ1x1NjcyQ1x1OEY2RVx1N0VEM1x1Njc1RicpXG4gICAgICByZXR1cm5cbiAgICB9XG5cbiAgICAvLyBcdTYyOEEgYXNzaXN0YW50IFx1NzY4NFx1NjU4N1x1NjcyQyArIFx1NURFNVx1NTE3N1x1OEMwM1x1NzUyOFx1NTM5Rlx1NjgzN1x1OEJCMFx1OEZEQlx1NTM4Nlx1NTNGMlx1RkYwQ1x1NEZERFx1OEJDMSB0b29sIFx1N0VEM1x1Njc5Q1x1NjcwOVx1NUJGOVx1NUU5NFx1OEMwM1x1NzUyOFxuICAgIC8qKiBhc3Npc3RhbnQgXHU1MTg1XHU1QkI5XHU1NzU3XHUzMDAyICovXG4gICAgY29uc3QgYmxvY2tzOiBBZ2VudENvbnRlbnRCbG9ja1tdID0gW11cbiAgICBpZiAocmVwbHkudGV4dCAhPT0gJycpIGJsb2Nrcy5wdXNoKHsgdHlwZTogJ3RleHQnLCB0ZXh0OiByZXBseS50ZXh0IH0pXG4gICAgZm9yIChjb25zdCBjYWxsIG9mIHJlcGx5LnRvb2xDYWxscykge1xuICAgICAgYmxvY2tzLnB1c2goeyB0eXBlOiAndG9vbC1jYWxsJywgaWQ6IGNhbGwuaWQsIG5hbWU6IGNhbGwubmFtZSwgYXJndW1lbnRzOiBKU09OLnN0cmluZ2lmeShjYWxsLmFyZ3MpIH0pXG4gICAgfVxuICAgIG1lc3NhZ2VzLnB1c2goeyByb2xlOiAnYXNzaXN0YW50JywgY29udGVudDogYmxvY2tzIH0pXG5cbiAgICAvLyBcdTkwMTBcdTRFMkFcdTYyNjdcdTg4NENcdTVERTVcdTUxNzdcbiAgICBmb3IgKGNvbnN0IGNhbGwgb2YgcmVwbHkudG9vbENhbGxzKSB7XG4gICAgICBpZiAoIW9wdGlvbnMuYWxpdmUoKSkgcmV0dXJuXG4gICAgICAvKiogXHU1REU1XHU1MTc3XHU4RkQ0XHU1NkRFXHUzMDAyICovXG4gICAgICBsZXQgcmV0dXJuczogUmVjb3JkPHN0cmluZywgdW5rbm93bj5cbiAgICAgIC8qKiBcdTVERTVcdTUxNzdcdTVGNTJcdTVDNUVcdTc2ODRcdTRFRkJcdTUyQTFcdTMwMDIgKi9cbiAgICAgIGxldCBvd25lcjogc3RyaW5nIHwgbnVsbCA9IG51bGxcbiAgICAgIHRyeSB7XG4gICAgICAgIGNvbnN0IG91dGNvbWUgPSBhd2FpdCBydW5Ub29sKGNhbGwubmFtZSwgY2FsbC5hcmdzLCB7XG4gICAgICAgICAgcHJvdmlkZXIsXG4gICAgICAgICAgc3RvcmUsXG4gICAgICAgICAgbm93LFxuICAgICAgICAgIGpvYklkLFxuICAgICAgICAgIC8vIFx1NUI5QVx1NjVGNlx1NTUyNFx1OTE5Mlx1NkNBMVx1NjcwOVx1Njc2NVx1NkU5MFx1NEYxQVx1OEJERFx1RkYwQ1x1OUVEOFx1OEJBNFx1NzZFRVx1NjgwN1x1NTZERVx1ODQzRFx1NTIzMFx1NEUzQlx1NEVCQVx1NzlDMVx1ODA0QVx1RkYwOFx1NjNEMFx1OTE5Mlx1N0M3Qlx1NTJBOFx1NEY1Q1x1NjcwMFx1NUUzOFx1NzUyOFx1RkYwOVxuICAgICAgICAgIGNoYXRJZDogd2FrZS5raW5kID09PSAnc2NoZWR1bGVyJyA/IGBwcml2YXRlOiR7cHJvdmlkZXIub3duZXJVaW59YCA6IHdha2UucmVjLmNoYXRJZCxcbiAgICAgICAgfSlcbiAgICAgICAgcmV0dXJucyA9IG91dGNvbWUucmV0dXJuc1xuICAgICAgICBvd25lciA9IG91dGNvbWUuam9iSWRcbiAgICAgIH0gY2F0Y2ggKGVycm9yKSB7XG4gICAgICAgIHJldHVybnMgPSB7IG9rOiBmYWxzZSwgZXJyb3I6IG1lc3NhZ2VPZihlcnJvcikgfVxuICAgICAgfVxuXG4gICAgICBpZiAob3duZXIpIHtcbiAgICAgICAgam9iSWQgPSBvd25lclxuICAgICAgICBzdG9yZS5hZGRUb29sUmVzdWx0KG93bmVyLCB7IG5hbWU6IGNhbGwubmFtZSwgcGFyYW1zOiBjYWxsLmFyZ3MsIHJldHVybnMsIGF0OiBub3coKSB9KVxuICAgICAgfVxuICAgICAgbG9nKCd0b29sJywgYCR7Y2FsbC5uYW1lfSR7cmV0dXJucy5vayA9PT0gZmFsc2UgPyAnIFx1NTkzMVx1OEQyNScgOiAnJ31cdUZGMUEke3N1bW1hcml6ZShjYWxsLmFyZ3MsIHJldHVybnMpfWApXG4gICAgICAvLyBcdThCQjBcdTRFMEJcdTMwMENcdTY3MkNcdTZCMjFcdTU1MjRcdTkxOTJcdTVERjJcdTdFRDlcdTRFM0JcdTRFQkFcdTc5QzFcdTgwNEFcdTUzRDFcdThGQzdcdTZEODhcdTYwNkZcdTMwMERcdUZGMENcdTY3MDBcdTU0MEVcdTRFMDBcdThGNkVcdTVDMzFcdTRFMERcdTUxOERcdTkxQ0RcdTU5MERcdTU0MENcdTRFMDBcdTZCQjVcdThCRERcbiAgICAgIGlmIChyZXR1cm5zLm9rICE9PSBmYWxzZSAmJiBzZW5kc1RvT3duZXIoY2FsbC5uYW1lLCBjYWxsLmFyZ3MsIHByb3ZpZGVyKSkgc2VudFRvT3duZXIgPSB0cnVlXG4gICAgICBtZXNzYWdlcy5wdXNoKHtcbiAgICAgICAgcm9sZTogJ3Rvb2wnLFxuICAgICAgICB0b29sQ2FsbElkOiBjYWxsLmlkLFxuICAgICAgICBjb250ZW50OiBbeyB0eXBlOiAndGV4dCcsIHRleHQ6IEpTT04uc3RyaW5naWZ5KHJldHVybnMpIH1dLFxuICAgICAgfSlcbiAgICB9XG4gIH1cblxuICBsb2coJ3N0b3AnLCBgXHU4RkJFXHU1MjMwXHU2NzAwXHU1OTI3XHU4RjZFXHU2NTcwICR7bWF4Um91bmRzfVx1RkYwQ1x1NTA1Q1x1NkI2MmApXG59XG5cbi8qKlxuICogXHU1OTA0XHU3NDA2XHU2QTIxXHU1NzhCXHU2NzAwXHU1NDBFXHU0RTAwXHU4RjZFXHU3Njg0XHU2NTg3XHU1QjU3XHVGRjFBXHU0RTNCXHU0RUJBXHU3OUMxXHU4MDRBXHU5MUNDXHU3NkY0XHU2M0E1XHU1NkRFXHU3RUQ5XHU0RTNCXHU0RUJBXHVGRjBDXHU1MTc2XHU0RUQ2XHU1NzNBXHU2NjZGXHU0RTBEXHU2NEM1XHU4MUVBXHU1M0QxXHU4QTAwXHUzMDAyXG4gKiBAcGFyYW0gdGV4dCBcdTZBMjFcdTU3OEJcdThGOTNcdTUxRkFcdTc2ODRcdTY1ODdcdTVCNTdcdTMwMDJcbiAqIEBwYXJhbSB3YWtlIFx1NTUyNFx1OTE5Mlx1Njc2NVx1NkU5MFx1MzAwMlxuICogQHBhcmFtIHByb3ZpZGVyIFFRIFx1NjJCRFx1OEM2MVx1RkYwOFx1NTNEMVx1NkQ4OFx1NjA2Rlx1NzUyOFx1RkYwOVx1MzAwMlxuICogQHJldHVybnMgXHU2NUUwXHUzMDAyXG4gKi9cbmFzeW5jIGZ1bmN0aW9uIGhhbmRsZUZpbmFsVGV4dCh0ZXh0OiBzdHJpbmcsIHdha2U6IFdha2VDYXVzZSwgcHJvdmlkZXI6IENoYXRQcm92aWRlcik6IFByb21pc2U8dm9pZD4ge1xuICAvLyBcdTY3MkNcdThGNkVcdTZDQTFcdTY3MDlcdTU0MEVcdTdFRURcdTVERTVcdTUxNzdcdTY1RjZcdUZGMENcdTUzRUFcdTY3MDlcdTRFM0JcdTRFQkFcdTc5QzFcdTgwNEFcdTc2ODRcdTdFQUZcdTY1ODdcdTVCNTdcdTYyNERcdTVGNTNcdTRGNUNcdTU2REVcdTU5MERcdTUzRDFcdTUxRkFcdTUzQkJcbiAgaWYgKHdha2Uua2luZCAhPT0gJ21hc3RlcicpIHJldHVyblxuICBhd2FpdCBwcm92aWRlci5zZW5kTWVzc2FnZSh7IGtpbmQ6ICdwcml2YXRlJywgY2hhdElkOiBgcHJpdmF0ZToke3Byb3ZpZGVyLm93bmVyVWlufWAgfSwgdGV4dClcbn1cblxuLyoqXG4gKiBcdTUyMjRcdTY1QURcdTRFMDBcdTZCMjFcdTVERTVcdTUxNzdcdThDMDNcdTc1MjhcdTY2MkZcdTRFMERcdTY2MkZcdTU3MjhcdTdFRDlcdTRFM0JcdTRFQkFcdTc5QzFcdTgwNEFcdTUzRDFcdTZEODhcdTYwNkZcdTMwMDJcbiAqIEBwYXJhbSBuYW1lIFx1NURFNVx1NTE3N1x1NTQwRFx1MzAwMlxuICogQHBhcmFtIGFyZ3MgXHU4QzAzXHU3NTI4XHU1M0MyXHU2NTcwXHUzMDAyXG4gKiBAcGFyYW0gcHJvdmlkZXIgUVEgXHU2MkJEXHU4QzYxXHVGRjA4XHU1M0Q2XHU0RTNCXHU0RUJBXHU1M0Y3XHVGRjA5XHUzMDAyXG4gKiBAcmV0dXJucyBcdTY2MkYgYXNrIC8gc2VuZE1lc3NhZ2UgXHU0RTE0IHRhcmdldCBcdTRFM0FcdTRFM0JcdTRFQkFcdTc5QzFcdTgwNEFcdTY1RjZcdTRFM0EgdHJ1ZVx1MzAwMlxuICovXG5mdW5jdGlvbiBzZW5kc1RvT3duZXIobmFtZTogc3RyaW5nLCBhcmdzOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiwgcHJvdmlkZXI6IENoYXRQcm92aWRlcik6IGJvb2xlYW4ge1xuICBpZiAobmFtZSAhPT0gJ2FzaycgJiYgbmFtZSAhPT0gJ3NlbmRNZXNzYWdlJykgcmV0dXJuIGZhbHNlXG4gIGNvbnN0IHRhcmdldCA9IGFyZ3MudGFyZ2V0IGFzIHsgY2hhdElkPzogdW5rbm93biB9IHwgdW5kZWZpbmVkXG4gIHJldHVybiB0YXJnZXQ/LmNoYXRJZCA9PT0gYHByaXZhdGU6JHtwcm92aWRlci5vd25lclVpbn1gXG59XG5cbi8qKlxuICogXHU1M0Q2XHU4RkQ5XHU2QjIxXHU1NTI0XHU5MTkyXHU3Njg0XHU1MjFEXHU1OUNCXHU1RjUyXHU1QzVFXHU0RUZCXHU1MkExXHUzMDAyXG4gKiBAcGFyYW0gc3RvcmUgXHU1QjlFXHU0RjUzXHU0RUQzXHU1RTkzXHUzMDAyXG4gKiBAcGFyYW0gd2FrZSBcdTU1MjRcdTkxOTJcdTY3NjVcdTZFOTBcdTMwMDJcbiAqIEByZXR1cm5zIFx1NEVGQlx1NTJBMSBpZFx1RkYxQlx1NkNBMVx1NjcwOVx1OEZENFx1NTZERSBudWxsXHUzMDAyXG4gKi9cbmZ1bmN0aW9uIGluaXRpYWxKb2JJZChzdG9yZTogRW50aXR5U3RvcmUsIHdha2U6IFdha2VDYXVzZSk6IHN0cmluZyB8IG51bGwge1xuICBpZiAod2FrZS5raW5kID09PSAnc3Vic2NyaXB0aW9uJykgcmV0dXJuIHdha2Uuam9iSWRcbiAgaWYgKHdha2Uua2luZCA9PT0gJ3NjaGVkdWxlcicpIHJldHVybiB3YWtlLmpvYklkXG4gIGlmICh3YWtlLmtpbmQgPT09ICdqdWRnZScpIHtcbiAgICBmb3IgKGNvbnN0IGlkIG9mIHdha2Uuc3Vic2NyaXB0aW9uSWRzKSB7XG4gICAgICBjb25zdCBqb2IgPSBzdG9yZS5zdWJzY3JpcHRpb24oaWQpPy5qb2JJZCA/PyBudWxsXG4gICAgICBpZiAoam9iKSByZXR1cm4gam9iXG4gICAgfVxuICB9XG4gIHJldHVybiBudWxsXG59XG5cbi8qKlxuICogXHU2MjhBXHU5NTE5XHU4QkVGXHU1MzhCXHU2MjEwXHU0RTAwXHU1M0U1XHU4QkREXHUzMDAyXG4gKiBAcGFyYW0gZXJyb3IgXHU2MzU1XHU4M0I3XHU1MjMwXHU3Njg0XHU1RjAyXHU1RTM4XHUzMDAyXG4gKiBAcmV0dXJucyBcdTk1MTlcdThCRUZcdTYzQ0ZcdThGRjBcdTMwMDJcbiAqL1xuZnVuY3Rpb24gbWVzc2FnZU9mKGVycm9yOiB1bmtub3duKTogc3RyaW5nIHtcbiAgcmV0dXJuIGVycm9yIGluc3RhbmNlb2YgRXJyb3IgPyBlcnJvci5tZXNzYWdlIDogU3RyaW5nKGVycm9yKVxufVxuXG4vKipcbiAqIFx1NjI4QVx1NEUwMFx1NkIyMVx1NURFNVx1NTE3N1x1OEMwM1x1NzUyOFx1NTM4Qlx1NjIxMFx1NEUwMFx1ODg0Q1x1NjVFNVx1NUZEN1x1MzAwMlxuICogQHBhcmFtIGFyZ3MgXHU4QzAzXHU3NTI4XHU1M0MyXHU2NTcwXHUzMDAyXG4gKiBAcGFyYW0gcmV0dXJucyBcdThGRDRcdTU2REVcdTdFRDNcdTY3OUNcdTMwMDJcbiAqIEByZXR1cm5zIFx1NEUwMFx1ODg0Q1x1OEJGNFx1NjYwRVx1RkYwOFx1NjIyQVx1NjVBRFx1NTIzMCAyMDAgXHU1QjU3XHVGRjA5XHUzMDAyXG4gKi9cbmZ1bmN0aW9uIHN1bW1hcml6ZShhcmdzOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiwgcmV0dXJuczogUmVjb3JkPHN0cmluZywgdW5rbm93bj4pOiBzdHJpbmcge1xuICBjb25zdCB0ZXh0ID0gYCR7SlNPTi5zdHJpbmdpZnkoYXJncyl9IFx1MjE5MiAke0pTT04uc3RyaW5naWZ5KHJldHVybnMpfWBcbiAgcmV0dXJuIHRleHQubGVuZ3RoID4gMjAwID8gYCR7dGV4dC5zbGljZSgwLCAyMDApfVx1MjAyNmAgOiB0ZXh0XG59XG4iLCAiLy8gTHVtYSBcdTAwQjcgYWdlbnQtbG9vcCBcdTc2ODRcdTVCOUVcdTRGNTNcdTRFRDNcdTVFOTNcdUZGMUFKb2IgLyBTdWJzY3JpcHRpb24gLyBTY2hlZHVsZXIgXHU3Njg0XHU1ODlFXHU1MjIwXHU2NTM5XHU2N0U1XHUzMDAyXG4vL1xuLy8gXHU1M0VBXHU1MDVBXHU1MTg1XHU1QjU4XHU2MDAxXHUzMDAybW9jay1xcSBcdTRFMTZcdTc1NENcdTkxQ0NcdTc2ODRcdTRFMDBcdTUyMDdcdUZGMDhcdTU0MkJcdTZEODhcdTYwNkZcdUZGMDlcdTkwRkRcdTY2MkZcdTUxODVcdTVCNThcdTYwMDFcdUZGMENcdTkxQ0RcdTU0MkZcdTUzNzNcdTZFMDVcdTdBN0FcdUZGMENcbi8vIFx1OEZEOVx1NjgzN1x1OEMwM1x1OEJENVx1OTc2Mlx1Njc3Rlx1NzY4NFx1ODg0Q1x1NEUzQVx1NTNFRlx1OTg4NFx1NkQ0Qlx1RkYxQlx1NjNBNVx1NzcxRlx1NUI5RVx1N0Y1MVx1NTE3M1x1NjVGNlx1NTE4RFx1NjMwOVx1NTQwQ1x1NEUwMFx1NjNBNVx1NTNFM1x1NjM2Mlx1NjMwMVx1NEU0NVx1NTMxNlx1NUI5RVx1NzNCMFx1MzAwMlxuXG5pbXBvcnQgdHlwZSB7IEpvYiwgSm9iU3RhdGUsIFNjaGVkdWxlciwgU3Vic2NyaXB0aW9uLCBUb29sRXhlY3V0aW9uUmVzdWx0IH0gZnJvbSAnLi90eXBlcy5qcydcblxuLyoqIFx1NjVCMFx1NUVGQSBKb2IgXHU3Njg0XHU1MTY1XHU1M0MyXHUzMDAyICovXG5leHBvcnQgaW50ZXJmYWNlIENyZWF0ZUpvYklucHV0IHtcbiAgLyoqIFx1NTQwRFx1NUI1N1x1RkYxQlx1NEUwRFx1NEYyMFx1NjVGNlx1NzUyOFx1MzAwQ1x1NjcyQVx1NTQ3RFx1NTQwRFx1NEVGQlx1NTJBMVx1MzAwRFx1MzAwMiAqL1xuICBuYW1lPzogc3RyaW5nXG4gIC8qKiBcdTVCOENcdTY1NzRcdTk3MDBcdTZDNDJcdTYzQ0ZcdThGRjBcdTMwMDIgKi9cbiAgZGVzY3JpcHRpb24/OiBzdHJpbmdcbiAgLyoqIFx1NUY1M1x1NTI0RFx1OEZEQlx1NUM1NVx1NjQ1OFx1ODk4MVx1MzAwMiAqL1xuICBhYnN0cmFjdD86IHN0cmluZ1xuICAvKiogXHU1MjFEXHU1OUNCXHU3MkI2XHU2MDAxXHVGRjFCXHU5RUQ4XHU4QkE0IG5lZWRzX2luZm9cdTMwMDIgKi9cbiAgc3RhdGU/OiBKb2JTdGF0ZVxufVxuXG4vKiogXHU2NkY0XHU2NUIwIEpvYiBcdTc2ODRcdTUxNjVcdTUzQzJcdUZGMUFcdTUzRUFcdTY1MzlcdTRGMjBcdThGREJcdTY3NjVcdTc2ODRcdTVCNTdcdTZCQjVcdTMwMDIgKi9cbmV4cG9ydCBpbnRlcmZhY2UgVXBkYXRlSm9iSW5wdXQge1xuICBuYW1lPzogc3RyaW5nXG4gIGRlc2NyaXB0aW9uPzogc3RyaW5nXG4gIGFic3RyYWN0Pzogc3RyaW5nXG4gIHN0YXRlPzogSm9iU3RhdGVcbn1cblxuLyoqIFx1NEVGQlx1NTJBMVx1N0VEM1x1Njc1Rlx1NjVGNlx1ODhBQlx1N0VBN1x1ODA1NFx1NTE3M1x1OTVFRFx1NzY4NFx1NUI1MFx1NUI5RVx1NEY1MyBpZFx1MzAwMiAqL1xuZXhwb3J0IGludGVyZmFjZSBDbG9zZWRFbnRpdGllcyB7XG4gIC8qKiBcdTg4QUJcdTUxNzNcdTk1RURcdTc2ODRcdThCQTJcdTk2MDUgaWRcdTMwMDIgKi9cbiAgc3Vic2NyaXB0aW9uczogc3RyaW5nW11cbiAgLyoqIFx1ODhBQlx1NTE3M1x1OTVFRFx1NzY4NFx1NUI5QVx1NjVGNiBpZFx1MzAwMiAqL1xuICBzY2hlZHVsZXJzOiBzdHJpbmdbXVxufVxuXG4vKiogXHU2NkY0XHU2NUIwXHU0RUZCXHU1MkExXHU3Njg0XHU3RUQzXHU2NzlDXHVGRjFBXHU0RUZCXHU1MkExXHU2NzJDXHU4RUFCICsgXHU2NzJDXHU2QjIxXHU3RUE3XHU4MDU0XHU1MTczXHU5NUVEXHU3Njg0XHU1QjUwXHU1QjlFXHU0RjUzXHUzMDAyICovXG5leHBvcnQgaW50ZXJmYWNlIFVwZGF0ZUpvYlJlc3VsdCB7XG4gIC8qKiBcdTY2RjRcdTY1QjBcdTU0MEVcdTc2ODRcdTRFRkJcdTUyQTFcdTMwMDIgKi9cbiAgam9iOiBKb2JcbiAgLyoqIFx1NjcyQ1x1NkIyMVx1ODhBQlx1N0VBN1x1ODA1NFx1NTE3M1x1OTVFRFx1NzY4NFx1NUI1MFx1NUI5RVx1NEY1M1x1RkYwOFx1NEVDNVx1MzAwQ1x1NkQzQlx1OERDMyBcdTIxOTIgXHU3RUM4XHU2MDAxXHUzMDBEXHU5MEEzXHU0RTAwXHU2QjIxXHU5NzVFXHU3QTdBXHVGRjA5XHUzMDAyICovXG4gIGNsb3NlZDogQ2xvc2VkRW50aXRpZXNcbn1cblxuLyoqXG4gKiBcdTRFRkJcdTUyQTFcdTcyQjZcdTYwMDFcdTY2MkZcdTU0MjZcdTVERjJcdTdFRDNcdTY3NUZcdUZGMDhkb25lIC8gc3RvcHBlZFx1RkYwOVx1MzAwMlxuICogQHBhcmFtIHN0YXRlIFx1NEVGQlx1NTJBMVx1NzJCNlx1NjAwMVx1MzAwMlxuICogQHJldHVybnMgXHU1REYyXHU3RUQzXHU2NzVGXHU4RkQ0XHU1NkRFIHRydWVcdTMwMDJcbiAqL1xuZXhwb3J0IGZ1bmN0aW9uIGlzSm9iVGVybWluYWwoc3RhdGU6IEpvYlN0YXRlKTogYm9vbGVhbiB7XG4gIHJldHVybiBzdGF0ZSA9PT0gJ2RvbmUnIHx8IHN0YXRlID09PSAnc3RvcHBlZCdcbn1cblxuLyoqIFx1NjVCMFx1NUVGQSBTdWJzY3JpcHRpb24gXHU3Njg0XHU1MTY1XHU1M0MyXHUzMDAyICovXG5leHBvcnQgaW50ZXJmYWNlIENyZWF0ZVN1YnNjcmlwdGlvbklucHV0IHtcbiAgdGl0bGU6IHN0cmluZ1xuICBqb2JJZDogc3RyaW5nIHwgbnVsbFxuICBzY29wZTogU3Vic2NyaXB0aW9uWydzY29wZSddXG4gIHRyaWdnZXI6IFN1YnNjcmlwdGlvblsndHJpZ2dlciddXG4gIG9uY2U6IGJvb2xlYW5cbiAgdHJpZ2dlckFjdGlvbjogc3RyaW5nXG59XG5cbi8qKiBcdTY1QjBcdTVFRkEgU2NoZWR1bGVyIFx1NzY4NFx1NTE2NVx1NTNDMlx1RkYwOG5leHRSdW5BdCBcdTc1MzFcdThDMDNcdTc1MjhcdTY1QjlcdTdCOTdcdTU5N0RcdUZGMDlcdTMwMDIgKi9cbmV4cG9ydCBpbnRlcmZhY2UgQ3JlYXRlU2NoZWR1bGVySW5wdXQge1xuICB0aXRsZTogc3RyaW5nXG4gIGpvYklkOiBzdHJpbmcgfCBudWxsXG4gIHRyaWdnZXI6IFNjaGVkdWxlclsndHJpZ2dlciddXG4gIHRyaWdnZXJBY3Rpb246IHN0cmluZ1xuICBuZXh0UnVuQXQ6IG51bWJlciB8IG51bGxcbn1cblxuLyoqIFx1NjZGNFx1NjVCMCBTY2hlZHVsZXIgXHU3Njg0XHU1MTY1XHU1M0MyXHVGRjFBXHU1M0VBXHU2NTM5XHU0RjIwXHU4RkRCXHU2NzY1XHU3Njg0XHU1QjU3XHU2QkI1XHUzMDAyICovXG5leHBvcnQgaW50ZXJmYWNlIFVwZGF0ZVNjaGVkdWxlcklucHV0IHtcbiAgc3RhdHVzPzogU2NoZWR1bGVyWydzdGF0dXMnXVxuICBuZXh0UnVuQXQ/OiBudW1iZXIgfCBudWxsXG4gIGxhc3RSdW5BdD86IG51bWJlciB8IG51bGxcbiAgcnVuQ291bnQ/OiBudW1iZXJcbn1cblxuLyoqIFx1NUI5RVx1NEY1M1x1NEVEM1x1NUU5M1x1RkYxQWFnZW50LWxvb3AgXHU1MTg1XHU1NTJGXHU0RTAwXHU4MEZEXHU2NTM5IEpvYiAvIFN1YnNjcmlwdGlvbiAvIFNjaGVkdWxlciBcdTc2ODRcdTU3MzBcdTY1QjlcdTMwMDIgKi9cbmV4cG9ydCBpbnRlcmZhY2UgRW50aXR5U3RvcmUge1xuICAvKiogXHU1MTY4XHU5MEU4XHU0RUZCXHU1MkExXHVGRjA4XHU2MzA5XHU1MjFCXHU1RUZBXHU5ODdBXHU1RThGXHVGRjA5XHUzMDAyICovXG4gIGpvYnMoKTogSm9iW11cbiAgLyoqIFx1NjMwOSBpZCBcdTUzRDZcdTRFRkJcdTUyQTFcdUZGMUJcdTRFMERcdTVCNThcdTU3MjhcdThGRDRcdTU2REUgbnVsbFx1MzAwMiAqL1xuICBqb2IoaWQ6IHN0cmluZyk6IEpvYiB8IG51bGxcbiAgLyoqIFx1NjVCMFx1NUVGQVx1NEVGQlx1NTJBMVx1MzAwMiAqL1xuICBjcmVhdGVKb2IoaW5wdXQ6IENyZWF0ZUpvYklucHV0KTogSm9iXG4gIC8qKiBcdTY2RjRcdTY1QjBcdTRFRkJcdTUyQTFcdUZGMUJcdTRFMERcdTVCNThcdTU3MjhcdThGRDRcdTU2REUgbnVsbFx1MzAwMlx1NEVGQlx1NTJBMVx1OEY2Q1x1NTE2NSBkb25lL3N0b3BwZWQgXHU2NUY2XHU0RjFBXHU3RUE3XHU4MDU0XHU1MTczXHU5NUVEXHU1MTc2XHU4QkEyXHU5NjA1XHU0RTBFXHU1QjlBXHU2NUY2XHUzMDAyICovXG4gIHVwZGF0ZUpvYihpZDogc3RyaW5nLCBwYXRjaDogVXBkYXRlSm9iSW5wdXQpOiBVcGRhdGVKb2JSZXN1bHQgfCBudWxsXG4gIC8qKiBcdTUxNzNcdTgwNTRcdTRFRkJcdTUyQTFcdTY2MkZcdTU0MjZcdTVERjJcdTdFRDNcdTY3NUZcdUZGMDhkb25lIC8gc3RvcHBlZCBcdTYyMTZcdTRFRkJcdTUyQTFcdTRFMERcdTVCNThcdTU3MjhcdUZGMDlcdUZGMUJqb2JJZCBcdTRFM0EgbnVsbCBcdTY1RjZcdThGRDRcdTU2REUgZmFsc2VcdTMwMDIgKi9cbiAgam9iRW5kZWQoam9iSWQ6IHN0cmluZyB8IG51bGwpOiBib29sZWFuXG4gIC8qKiBcdTVGODBcdTRFRkJcdTUyQTFcdTc2ODRcdThEMjZcdTY3MkNcdTkxQ0NcdThGRkRcdTUyQTBcdTRFMDBcdTY3NjFcdTVERTVcdTUxNzdcdTYyNjdcdTg4NENcdThCQjBcdTVGNTVcdUZGMUJcdTRFRkJcdTUyQTFcdTRFMERcdTVCNThcdTU3MjhcdTY1RjZcdTk3NTlcdTlFRDhcdTVGRkRcdTc1NjVcdTMwMDIgKi9cbiAgYWRkVG9vbFJlc3VsdChqb2JJZDogc3RyaW5nLCByZXN1bHQ6IFRvb2xFeGVjdXRpb25SZXN1bHQpOiB2b2lkXG4gIC8qKiBcdTUxNjhcdTkwRThcdThCQTJcdTk2MDVcdUZGMDhcdTYzMDlcdTUyMUJcdTVFRkFcdTk4N0FcdTVFOEZcdUZGMDlcdTMwMDIgKi9cbiAgc3Vic2NyaXB0aW9ucygpOiBTdWJzY3JpcHRpb25bXVxuICAvKiogXHU2MzA5IGlkIFx1NTNENlx1OEJBMlx1OTYwNVx1RkYxQlx1NEUwRFx1NUI1OFx1NTcyOFx1OEZENFx1NTZERSBudWxsXHUzMDAyICovXG4gIHN1YnNjcmlwdGlvbihpZDogc3RyaW5nKTogU3Vic2NyaXB0aW9uIHwgbnVsbFxuICAvKiogXHU2NUIwXHU1RUZBXHU4QkEyXHU5NjA1XHUzMDAyICovXG4gIGNyZWF0ZVN1YnNjcmlwdGlvbihpbnB1dDogQ3JlYXRlU3Vic2NyaXB0aW9uSW5wdXQpOiBTdWJzY3JpcHRpb25cbiAgLyoqIFx1NjZGNFx1NjVCMFx1OEJBMlx1OTYwNVx1RkYxQlx1NEUwRFx1NUI1OFx1NTcyOFx1OEZENFx1NTZERSBudWxsXHUzMDAyICovXG4gIHVwZGF0ZVN1YnNjcmlwdGlvbihpZDogc3RyaW5nLCBwYXRjaDogUGFydGlhbDxQaWNrPFN1YnNjcmlwdGlvbiwgJ3N0YXR1cycgfCAndHJpZ2dlcmVkQ291bnQnIHwgJ2xhc3RUcmlnZ2VyZWRBdCc+Pik6IFN1YnNjcmlwdGlvbiB8IG51bGxcbiAgLyoqIFx1NTE2OFx1OTBFOFx1NUI5QVx1NjVGNlx1RkYwOFx1NjMwOVx1NTIxQlx1NUVGQVx1OTg3QVx1NUU4Rlx1RkYwOVx1MzAwMiAqL1xuICBzY2hlZHVsZXJzKCk6IFNjaGVkdWxlcltdXG4gIC8qKiBcdTYzMDkgaWQgXHU1M0Q2XHU1QjlBXHU2NUY2XHVGRjFCXHU0RTBEXHU1QjU4XHU1NzI4XHU4RkQ0XHU1NkRFIG51bGxcdTMwMDIgKi9cbiAgc2NoZWR1bGVyKGlkOiBzdHJpbmcpOiBTY2hlZHVsZXIgfCBudWxsXG4gIC8qKiBcdTY1QjBcdTVFRkFcdTVCOUFcdTY1RjZcdTMwMDIgKi9cbiAgY3JlYXRlU2NoZWR1bGVyKGlucHV0OiBDcmVhdGVTY2hlZHVsZXJJbnB1dCk6IFNjaGVkdWxlclxuICAvKiogXHU2NkY0XHU2NUIwXHU1QjlBXHU2NUY2XHVGRjFCXHU0RTBEXHU1QjU4XHU1NzI4XHU4RkQ0XHU1NkRFIG51bGxcdTMwMDIgKi9cbiAgdXBkYXRlU2NoZWR1bGVyKGlkOiBzdHJpbmcsIHBhdGNoOiBVcGRhdGVTY2hlZHVsZXJJbnB1dCk6IFNjaGVkdWxlciB8IG51bGxcbiAgLyoqIFx1NkUwNVx1N0E3QVx1NTE2OFx1OTBFOFx1NUI5RVx1NEY1M1x1RkYwOFx1OTc2Mlx1Njc3Rlx1MzAwQ1x1OTFDRFx1N0Y2RVx1NkEyMVx1NjJERlx1MzAwRFx1NzUyOFx1RkYwOVx1MzAwMiAqL1xuICByZXNldCgpOiB2b2lkXG59XG5cbi8qKlxuICogXHU1RUZBXHU0RTAwXHU0RTJBXHU1MTg1XHU1QjU4XHU2MDAxXHU1QjlFXHU0RjUzXHU0RUQzXHU1RTkzXHUzMDAyXG4gKiBAcGFyYW0gbm93IFx1NjVGNlx1OTQ5Rlx1RkYwOFx1NkQ0Qlx1OEJENVx1NTNFRlx1NkNFOFx1NTE2NVx1NTA0N1x1NjVGNlx1OTQ5Rlx1RkYwOVx1MzAwMlxuICogQHJldHVybnMgXHU0RUQzXHU1RTkzXHU1QjlFXHU0RjhCXHUzMDAyXG4gKi9cbmV4cG9ydCBmdW5jdGlvbiBjcmVhdGVTdG9yZShub3c6ICgpID0+IG51bWJlcik6IEVudGl0eVN0b3JlIHtcbiAgLyoqIFx1NTE2OFx1OTBFOFx1NEVGQlx1NTJBMVx1RkYwQ1x1NEZERFx1NjMwMVx1NTIxQlx1NUVGQVx1OTg3QVx1NUU4Rlx1MzAwMiAqL1xuICBsZXQgam9iTGlzdDogSm9iW10gPSBbXVxuICAvKiogXHU1MTY4XHU5MEU4XHU4QkEyXHU5NjA1XHVGRjBDXHU0RkREXHU2MzAxXHU1MjFCXHU1RUZBXHU5ODdBXHU1RThGXHUzMDAyICovXG4gIGxldCBzdWJzY3JpcHRpb25MaXN0OiBTdWJzY3JpcHRpb25bXSA9IFtdXG4gIC8qKiBcdTUxNjhcdTkwRThcdTVCOUFcdTY1RjZcdUZGMENcdTRGRERcdTYzMDFcdTUyMUJcdTVFRkFcdTk4N0FcdTVFOEZcdTMwMDIgKi9cbiAgbGV0IHNjaGVkdWxlckxpc3Q6IFNjaGVkdWxlcltdID0gW11cbiAgLyoqIGpvYiBcdTc2ODRcdTgxRUFcdTU4OUVcdTVFOEZcdTUzRjdcdTMwMDIgKi9cbiAgbGV0IGpvYlNlcSA9IDBcbiAgLyoqIHN1YnNjcmlwdGlvbiBcdTc2ODRcdTgxRUFcdTU4OUVcdTVFOEZcdTUzRjdcdTMwMDIgKi9cbiAgbGV0IHN1YnNjcmlwdGlvblNlcSA9IDBcbiAgLyoqIHNjaGVkdWxlciBcdTc2ODRcdTgxRUFcdTU4OUVcdTVFOEZcdTUzRjdcdTMwMDIgKi9cbiAgbGV0IHNjaGVkdWxlclNlcSA9IDBcblxuICByZXR1cm4ge1xuICAgIGpvYnMoKSB7XG4gICAgICByZXR1cm4gam9iTGlzdFxuICAgIH0sXG5cbiAgICBqb2IoaWQpIHtcbiAgICAgIHJldHVybiBqb2JMaXN0LmZpbmQoKGpvYikgPT4gam9iLmlkID09PSBpZCkgPz8gbnVsbFxuICAgIH0sXG5cbiAgICBjcmVhdGVKb2IoaW5wdXQpIHtcbiAgICAgIGNvbnN0IGF0ID0gbm93KClcbiAgICAgIGNvbnN0IGpvYjogSm9iID0ge1xuICAgICAgICBpZDogYGpvYi0keysram9iU2VxfWAsXG4gICAgICAgIG5hbWU6IGlucHV0Lm5hbWU/LnRyaW0oKSB8fCAnXHU2NzJBXHU1NDdEXHU1NDBEXHU0RUZCXHU1MkExJyxcbiAgICAgICAgZGVzY3JpcHRpb246IGlucHV0LmRlc2NyaXB0aW9uID8/ICcnLFxuICAgICAgICBhYnN0cmFjdDogaW5wdXQuYWJzdHJhY3QgPz8gJycsXG4gICAgICAgIHN0YXRlOiBpbnB1dC5zdGF0ZSA/PyAnbmVlZHNfaW5mbycsXG4gICAgICAgIHRvb2xFeGVjdXRpb25SZXN1bHRzOiBbXSxcbiAgICAgICAgY3JlYXRlZEF0OiBhdCxcbiAgICAgICAgdXBkYXRlZEF0OiBhdCxcbiAgICAgIH1cbiAgICAgIGpvYkxpc3QucHVzaChqb2IpXG4gICAgICByZXR1cm4gam9iXG4gICAgfSxcblxuICAgIHVwZGF0ZUpvYihpZCwgcGF0Y2gpIHtcbiAgICAgIGNvbnN0IGpvYiA9IGpvYkxpc3QuZmluZCgoaXRlbSkgPT4gaXRlbS5pZCA9PT0gaWQpXG4gICAgICBpZiAoIWpvYikgcmV0dXJuIG51bGxcbiAgICAgIC8vIFx1OEJCMFx1NUY1NVx1OEZDMVx1NzlGQlx1NTI0RFx1NzY4NFx1NzJCNlx1NjAwMVx1RkYxQVx1NTNFQVx1NjcwOVx1MzAwQ1x1NkQzQlx1OERDMyBcdTIxOTIgXHU3RUM4XHU2MDAxXHUzMDBEXHU5MEEzXHU0RTAwXHU2QjIxXHU2MjREXHU3RUE3XHU4MDU0XHVGRjBDXHU5MUNEXHU1OTBEXHU3RjZFXHU3RUM4XHU2MDAxXHU0RTBEXHU0RjFBXHU5MUNEXHU1OTBEXHU1MTczXHU1QjUwXHU1QjlFXHU0RjUzXG4gICAgICBjb25zdCB3YXNUZXJtaW5hbCA9IGlzSm9iVGVybWluYWwoam9iLnN0YXRlKVxuICAgICAgaWYgKHBhdGNoLm5hbWUgIT09IHVuZGVmaW5lZCkgam9iLm5hbWUgPSBwYXRjaC5uYW1lLnRyaW0oKSB8fCBqb2IubmFtZVxuICAgICAgaWYgKHBhdGNoLmRlc2NyaXB0aW9uICE9PSB1bmRlZmluZWQpIGpvYi5kZXNjcmlwdGlvbiA9IHBhdGNoLmRlc2NyaXB0aW9uXG4gICAgICBpZiAocGF0Y2guYWJzdHJhY3QgIT09IHVuZGVmaW5lZCkgam9iLmFic3RyYWN0ID0gcGF0Y2guYWJzdHJhY3RcbiAgICAgIGlmIChwYXRjaC5zdGF0ZSAhPT0gdW5kZWZpbmVkKSBqb2Iuc3RhdGUgPSBwYXRjaC5zdGF0ZVxuICAgICAgam9iLnVwZGF0ZWRBdCA9IG5vdygpXG5cbiAgICAgIGNvbnN0IGNsb3NlZDogQ2xvc2VkRW50aXRpZXMgPSB7IHN1YnNjcmlwdGlvbnM6IFtdLCBzY2hlZHVsZXJzOiBbXSB9XG4gICAgICBpZiAoIXdhc1Rlcm1pbmFsICYmIGlzSm9iVGVybWluYWwoam9iLnN0YXRlKSkge1xuICAgICAgICAvLyBcdTRFRkJcdTUyQTFcdTdFRDNcdTY3NUZcdUZGMUFcdThCRTVcdTRFRkJcdTUyQTFcdTU0MERcdTRFMEJcdTc2ODRcdTZEM0JcdThEQzNcdThCQTJcdTk2MDVcdTRFMEVcdTVCOUFcdTY1RjZcdTRFMDBcdTVFNzZcdTUxNzNcdTk1RURcdUZGMDhcdTVCOUFcdTY1RjZcdThGRDhcdTg5ODFcdTZFMDVcdTYzODkgbmV4dFJ1bkF0XHVGRjBDXHU5MDdGXHU1MTREXHU3RUU3XHU3RUVEXHU0RTBBXHU1RjI2XHVGRjA5XG4gICAgICAgIGZvciAoY29uc3Qgc3Vic2NyaXB0aW9uIG9mIHN1YnNjcmlwdGlvbkxpc3QpIHtcbiAgICAgICAgICBpZiAoc3Vic2NyaXB0aW9uLmpvYklkICE9PSBpZCB8fCBzdWJzY3JpcHRpb24uc3RhdHVzICE9PSAnYWN0aXZlJykgY29udGludWVcbiAgICAgICAgICBzdWJzY3JpcHRpb24uc3RhdHVzID0gJ2VuZGVkJ1xuICAgICAgICAgIGNsb3NlZC5zdWJzY3JpcHRpb25zLnB1c2goc3Vic2NyaXB0aW9uLmlkKVxuICAgICAgICB9XG4gICAgICAgIGZvciAoY29uc3Qgc2NoZWR1bGVyIG9mIHNjaGVkdWxlckxpc3QpIHtcbiAgICAgICAgICBpZiAoc2NoZWR1bGVyLmpvYklkICE9PSBpZCB8fCBzY2hlZHVsZXIuc3RhdHVzICE9PSAnYWN0aXZlJykgY29udGludWVcbiAgICAgICAgICBzY2hlZHVsZXIuc3RhdHVzID0gJ2VuZGVkJ1xuICAgICAgICAgIHNjaGVkdWxlci5uZXh0UnVuQXQgPSBudWxsXG4gICAgICAgICAgY2xvc2VkLnNjaGVkdWxlcnMucHVzaChzY2hlZHVsZXIuaWQpXG4gICAgICAgIH1cbiAgICAgIH1cbiAgICAgIHJldHVybiB7IGpvYiwgY2xvc2VkIH1cbiAgICB9LFxuXG4gICAgam9iRW5kZWQoam9iSWQpIHtcbiAgICAgIGlmICgham9iSWQpIHJldHVybiBmYWxzZVxuICAgICAgY29uc3Qgam9iID0gam9iTGlzdC5maW5kKChpdGVtKSA9PiBpdGVtLmlkID09PSBqb2JJZClcbiAgICAgIC8vIFx1NEVGQlx1NTJBMVx1NURGMlx1ODhBQlx1NTZERVx1NjUzNlx1RkYwOFx1NEUwRFx1NUI1OFx1NTcyOFx1RkYwOVx1NEU1Rlx1NjMwOVx1NURGMlx1N0VEM1x1Njc1Rlx1NTkwNFx1NzQwNlx1RkYwQ1x1OTYzMlx1NkI2Mlx1NUI2NFx1NTEzRlx1NUI5RVx1NEY1M1x1NEUwMFx1NzZGNFx1ODlFNlx1NTNEMVxuICAgICAgcmV0dXJuIGpvYiA9PT0gdW5kZWZpbmVkIHx8IGlzSm9iVGVybWluYWwoam9iLnN0YXRlKVxuICAgIH0sXG5cbiAgICBhZGRUb29sUmVzdWx0KGpvYklkLCByZXN1bHQpIHtcbiAgICAgIGNvbnN0IGpvYiA9IGpvYkxpc3QuZmluZCgoaXRlbSkgPT4gaXRlbS5pZCA9PT0gam9iSWQpXG4gICAgICBpZiAoIWpvYikgcmV0dXJuXG4gICAgICBqb2IudG9vbEV4ZWN1dGlvblJlc3VsdHMucHVzaChyZXN1bHQpXG4gICAgICBqb2IudXBkYXRlZEF0ID0gbm93KClcbiAgICB9LFxuXG4gICAgc3Vic2NyaXB0aW9ucygpIHtcbiAgICAgIHJldHVybiBzdWJzY3JpcHRpb25MaXN0XG4gICAgfSxcblxuICAgIHN1YnNjcmlwdGlvbihpZCkge1xuICAgICAgcmV0dXJuIHN1YnNjcmlwdGlvbkxpc3QuZmluZCgoaXRlbSkgPT4gaXRlbS5pZCA9PT0gaWQpID8/IG51bGxcbiAgICB9LFxuXG4gICAgY3JlYXRlU3Vic2NyaXB0aW9uKGlucHV0KSB7XG4gICAgICBjb25zdCBzdWJzY3JpcHRpb246IFN1YnNjcmlwdGlvbiA9IHtcbiAgICAgICAgaWQ6IGBzdWItJHsrK3N1YnNjcmlwdGlvblNlcX1gLFxuICAgICAgICB0aXRsZTogaW5wdXQudGl0bGUsXG4gICAgICAgIGpvYklkOiBpbnB1dC5qb2JJZCxcbiAgICAgICAgc2NvcGU6IGlucHV0LnNjb3BlLFxuICAgICAgICB0cmlnZ2VyOiBpbnB1dC50cmlnZ2VyLFxuICAgICAgICBvbmNlOiBpbnB1dC5vbmNlLFxuICAgICAgICB0cmlnZ2VyQWN0aW9uOiBpbnB1dC50cmlnZ2VyQWN0aW9uLFxuICAgICAgICBzdGF0dXM6ICdhY3RpdmUnLFxuICAgICAgICB0cmlnZ2VyZWRDb3VudDogMCxcbiAgICAgICAgbGFzdFRyaWdnZXJlZEF0OiBudWxsLFxuICAgICAgICBjcmVhdGVkQXQ6IG5vdygpLFxuICAgICAgfVxuICAgICAgc3Vic2NyaXB0aW9uTGlzdC5wdXNoKHN1YnNjcmlwdGlvbilcbiAgICAgIHJldHVybiBzdWJzY3JpcHRpb25cbiAgICB9LFxuXG4gICAgdXBkYXRlU3Vic2NyaXB0aW9uKGlkLCBwYXRjaCkge1xuICAgICAgY29uc3Qgc3Vic2NyaXB0aW9uID0gc3Vic2NyaXB0aW9uTGlzdC5maW5kKChpdGVtKSA9PiBpdGVtLmlkID09PSBpZClcbiAgICAgIGlmICghc3Vic2NyaXB0aW9uKSByZXR1cm4gbnVsbFxuICAgICAgaWYgKHBhdGNoLnN0YXR1cyAhPT0gdW5kZWZpbmVkKSBzdWJzY3JpcHRpb24uc3RhdHVzID0gcGF0Y2guc3RhdHVzXG4gICAgICBpZiAocGF0Y2gudHJpZ2dlcmVkQ291bnQgIT09IHVuZGVmaW5lZCkgc3Vic2NyaXB0aW9uLnRyaWdnZXJlZENvdW50ID0gcGF0Y2gudHJpZ2dlcmVkQ291bnRcbiAgICAgIGlmIChwYXRjaC5sYXN0VHJpZ2dlcmVkQXQgIT09IHVuZGVmaW5lZCkgc3Vic2NyaXB0aW9uLmxhc3RUcmlnZ2VyZWRBdCA9IHBhdGNoLmxhc3RUcmlnZ2VyZWRBdFxuICAgICAgcmV0dXJuIHN1YnNjcmlwdGlvblxuICAgIH0sXG5cbiAgICBzY2hlZHVsZXJzKCkge1xuICAgICAgcmV0dXJuIHNjaGVkdWxlckxpc3RcbiAgICB9LFxuXG4gICAgc2NoZWR1bGVyKGlkKSB7XG4gICAgICByZXR1cm4gc2NoZWR1bGVyTGlzdC5maW5kKChpdGVtKSA9PiBpdGVtLmlkID09PSBpZCkgPz8gbnVsbFxuICAgIH0sXG5cbiAgICBjcmVhdGVTY2hlZHVsZXIoaW5wdXQpIHtcbiAgICAgIGNvbnN0IHNjaGVkdWxlcjogU2NoZWR1bGVyID0ge1xuICAgICAgICBpZDogYHNjaC0keysrc2NoZWR1bGVyU2VxfWAsXG4gICAgICAgIHRpdGxlOiBpbnB1dC50aXRsZSxcbiAgICAgICAgam9iSWQ6IGlucHV0LmpvYklkLFxuICAgICAgICB0cmlnZ2VyOiBpbnB1dC50cmlnZ2VyLFxuICAgICAgICB0cmlnZ2VyQWN0aW9uOiBpbnB1dC50cmlnZ2VyQWN0aW9uLFxuICAgICAgICBzdGF0dXM6ICdhY3RpdmUnLFxuICAgICAgICBuZXh0UnVuQXQ6IGlucHV0Lm5leHRSdW5BdCxcbiAgICAgICAgbGFzdFJ1bkF0OiBudWxsLFxuICAgICAgICBydW5Db3VudDogMCxcbiAgICAgICAgY3JlYXRlZEF0OiBub3coKSxcbiAgICAgIH1cbiAgICAgIHNjaGVkdWxlckxpc3QucHVzaChzY2hlZHVsZXIpXG4gICAgICByZXR1cm4gc2NoZWR1bGVyXG4gICAgfSxcblxuICAgIHVwZGF0ZVNjaGVkdWxlcihpZCwgcGF0Y2gpIHtcbiAgICAgIGNvbnN0IHNjaGVkdWxlciA9IHNjaGVkdWxlckxpc3QuZmluZCgoaXRlbSkgPT4gaXRlbS5pZCA9PT0gaWQpXG4gICAgICBpZiAoIXNjaGVkdWxlcikgcmV0dXJuIG51bGxcbiAgICAgIGlmIChwYXRjaC5zdGF0dXMgIT09IHVuZGVmaW5lZCkgc2NoZWR1bGVyLnN0YXR1cyA9IHBhdGNoLnN0YXR1c1xuICAgICAgaWYgKHBhdGNoLm5leHRSdW5BdCAhPT0gdW5kZWZpbmVkKSBzY2hlZHVsZXIubmV4dFJ1bkF0ID0gcGF0Y2gubmV4dFJ1bkF0XG4gICAgICBpZiAocGF0Y2gubGFzdFJ1bkF0ICE9PSB1bmRlZmluZWQpIHNjaGVkdWxlci5sYXN0UnVuQXQgPSBwYXRjaC5sYXN0UnVuQXRcbiAgICAgIGlmIChwYXRjaC5ydW5Db3VudCAhPT0gdW5kZWZpbmVkKSBzY2hlZHVsZXIucnVuQ291bnQgPSBwYXRjaC5ydW5Db3VudFxuICAgICAgcmV0dXJuIHNjaGVkdWxlclxuICAgIH0sXG5cbiAgICByZXNldCgpIHtcbiAgICAgIGpvYkxpc3QgPSBbXVxuICAgICAgc3Vic2NyaXB0aW9uTGlzdCA9IFtdXG4gICAgICBzY2hlZHVsZXJMaXN0ID0gW11cbiAgICAgIGpvYlNlcSA9IDBcbiAgICAgIHN1YnNjcmlwdGlvblNlcSA9IDBcbiAgICAgIHNjaGVkdWxlclNlcSA9IDBcbiAgICB9LFxuICB9XG59XG4iLCAiLy8gTHVtYSBcdTAwQjcgYWdlbnQtbG9vcCBcdTc2ODQgSFRUUCBcdTVDNDJcdUZGMUFcdTYyOEEgL2FnZW50LyogXHU2MzAyXHU1MjMwXHU1QkJGXHU0RTNCIHdlYlNlcnZlciBcdTRFMEFcdTMwMDJcbi8vXG4vLyBcdTk3NjJcdTY3N0ZcdTMwMENhZ2VudCBcdThDMDNcdThCRDVcdTMwMERcdTk4NzVcdTc1MjhcdTVCODNcdTg5QzJcdTVCREYgYWdlbnQgXHU3M0IwXHU1NzNBXHVGRjFBXG4vLyAgIEdFVCAgL2FnZW50L3N0YXRlICBcdTk2MUZcdTUyMTcgLyBcdTRFRkJcdTUyQTEgLyBcdThCQTJcdTk2MDUgLyBcdTY3MDBcdThGRDFcdTZEM0JcdTUyQThcdTY1RTVcdTVGRDdcbi8vICAgUE9TVCAvYWdlbnQvcmVzZXQgIFx1NkUwNVx1N0E3QVx1NEVGQlx1NTJBMVx1NEUwRVx1OEJBMlx1OTYwNVx1RkYwOFx1OTE0RFx1NTQwOCBtb2NrIFx1NzY4NFx1MzAwQ1x1OTFDRFx1N0Y2RVx1NkEyMVx1NjJERlx1MzAwRFx1NEUwMFx1OEQ3N1x1NzUyOFx1RkYwOVxuLy8gXHU1M0VBXHU1MDVBIEhUVFAgXHU4QkVEXHU0RTQ5XHVGRjBDXHU0RTFBXHU1MkExXHU5MEZEXHU1NzI4IEFnZW50TG9vcCBcdTRFMEFcdTMwMDJcblxuaW1wb3J0IHR5cGUgeyBEaXNwb3NhYmxlLCBIdHRwUmVxdWVzdCwgSHR0cFJlc3BvbnNlLCBXZWJTZXJ2ZXJTZXJ2aWNlIH0gZnJvbSAnLi4vdHlwZXMvaG9zdC1jb250ZXh0LmpzJ1xuaW1wb3J0IHsgcmVkYWN0IH0gZnJvbSAnLi4vY29yZS9yZWRhY3QuanMnXG5pbXBvcnQgdHlwZSB7IEFnZW50TG9vcCB9IGZyb20gJy4vaW5kZXguanMnXG5cbi8qKiBcdTZDRThcdTUxOEMgYWdlbnQgXHU4REVGXHU3NTMxXHU5NzAwXHU4OTgxXHU3Njg0XHU0RjlEXHU4RDU2XHUzMDAyICovXG5leHBvcnQgaW50ZXJmYWNlIFJlZ2lzdGVyQWdlbnRSb3V0ZXNPcHRpb25zIHtcbiAgLyoqIFx1NUJCRlx1NEUzQlx1NjNEMFx1NEY5Qlx1NzY4NFx1OTc2Mlx1Njc3RiBIVFRQIFx1NjcwRFx1NTJBMVx1MzAwMiAqL1xuICB3ZWJTZXJ2ZXI6IFdlYlNlcnZlclNlcnZpY2VcbiAgLyoqIFx1NUJCRlx1NEUzQlx1NzUxRlx1NTQ3RFx1NTQ2OFx1NjcxRlx1NkNFOFx1NTE4Q1x1NTY2OFx1RkYwOGN0eC5lZmZlY3RcdUZGMDlcdUZGMENcdTc1MjhcdTY3NjVcdTU3MjhcdTYzRDJcdTRFRjZcdTUzNzhcdThGN0RcdTY1RjZcdTY0NThcdTYzODlcdThERUZcdTc1MzFcdTMwMDIgKi9cbiAgZWZmZWN0KGluc3RhbGw6ICgpID0+IERpc3Bvc2FibGUgfCB2b2lkLCBsYWJlbD86IHN0cmluZyk6IHZvaWRcbiAgLyoqIFx1NjNBNVx1NTNFM1x1NTI0RFx1N0YwMFx1RkYwQ1x1NEY4Qlx1NTk4MiAvbHVtYS9hcGlcdTMwMDIgKi9cbiAgcHJlZml4OiBzdHJpbmdcbiAgLyoqIGFnZW50IFx1OEZEMFx1ODg0Q1x1NjVGNlx1MzAwMiAqL1xuICBhZ2VudDogQWdlbnRMb29wXG59XG5cbi8qKlxuICogXHU2Q0U4XHU1MThDIGFnZW50IFx1OEMwM1x1OEJENVx1NjNBNVx1NTNFM1x1MzAwMlxuICogQHBhcmFtIG9wdGlvbnMgXHU4OUMxIFJlZ2lzdGVyQWdlbnRSb3V0ZXNPcHRpb25zXHUzMDAyXG4gKiBAcmV0dXJucyBcdTY1RTBcdUZGMDhcdThERUZcdTc1MzFcdTk2OEZcdTYzRDJcdTRFRjZcdTc1MUZcdTU0N0RcdTU0NjhcdTY3MUZcdTgxRUFcdTUyQThcdTZDRThcdTk1MDBcdUZGMDlcdTMwMDJcbiAqL1xuZXhwb3J0IGZ1bmN0aW9uIHJlZ2lzdGVyQWdlbnRSb3V0ZXMob3B0aW9uczogUmVnaXN0ZXJBZ2VudFJvdXRlc09wdGlvbnMpOiB2b2lkIHtcbiAgY29uc3QgeyB3ZWJTZXJ2ZXIsIGVmZmVjdCwgcHJlZml4LCBhZ2VudCB9ID0gb3B0aW9uc1xuXG4gIC8qKlxuICAgKiBcdThGRDRcdTU2REUgSlNPTiBcdTU0Q0RcdTVFOTRcdTMwMDJcbiAgICogQHBhcmFtIHJlcyBcdTU0Q0RcdTVFOTRcdTVCRjlcdThDNjFcdTMwMDJcbiAgICogQHBhcmFtIGNvZGUgSFRUUCBcdTcyQjZcdTYwMDFcdTc4MDFcdTMwMDJcbiAgICogQHBhcmFtIGJvZHkgXHU1NENEXHU1RTk0XHU0RjUzXHVGRjA4XHU4MUVBXHU1MkE4IEpTT04gXHU1RThGXHU1MjE3XHU1MzE2XHVGRjA5XHUzMDAyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxuICAgKi9cbiAgZnVuY3Rpb24gc2VuZChyZXM6IEh0dHBSZXNwb25zZSwgY29kZTogbnVtYmVyLCBib2R5OiB1bmtub3duKTogdm9pZCB7XG4gICAgdHJ5IHtcbiAgICAgIHJlcy5zdGF0dXNDb2RlID0gY29kZVxuICAgICAgcmVzLnNldEhlYWRlcj8uKCdjb250ZW50LXR5cGUnLCAnYXBwbGljYXRpb24vanNvbjsgY2hhcnNldD11dGYtOCcpXG4gICAgICByZXMuc2V0SGVhZGVyPy4oJ2NhY2hlLWNvbnRyb2wnLCAnbm8tc3RvcmUnKVxuICAgICAgcmVzLmVuZD8uKEpTT04uc3RyaW5naWZ5KGJvZHkpKVxuICAgIH0gY2F0Y2gge1xuICAgICAgLy8gXHU4RkRFXHU2M0E1XHU1REYyXHU3RUNGXHU2NUFEXHU0RTg2XHVGRjBDXHU1MTk5XHU0RTBEXHU4RkRCXHU1M0JCXHU1QzMxXHU3Qjk3XHU0RTg2XG4gICAgfVxuICB9XG5cbiAgLyoqXG4gICAqIFx1NjI2N1x1ODg0Q1x1NTkwNFx1NzQwNlx1NTFGRFx1NjU3MFx1NUU3Nlx1NjI4QVx1N0VEM1x1Njc5Q1x1NTE5OVx1NjIxMCBKU09OXHVGRjFCXHU1RjAyXHU1RTM4XHU0RTVGXHU1MzA1XHU2MjEwIDIwMCArIG9rOmZhbHNlXHVGRjA4XHU5NzYyXHU2NzdGXHU3RURGXHU0RTAwXHU1OTA0XHU3NDA2XHVGRjA5XHUzMDAyXG4gICAqIEBwYXJhbSByZXMgXHU1NENEXHU1RTk0XHU1QkY5XHU4QzYxXHUzMDAyXG4gICAqIEBwYXJhbSBoYW5kbGVyIFx1NTkwNFx1NzQwNlx1NTFGRFx1NjU3MFx1MzAwMlxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcbiAgICovXG4gIGFzeW5jIGZ1bmN0aW9uIGFuc3dlcihyZXM6IEh0dHBSZXNwb25zZSwgaGFuZGxlcjogKCkgPT4gdW5rbm93biB8IFByb21pc2U8dW5rbm93bj4pOiBQcm9taXNlPHZvaWQ+IHtcbiAgICB0cnkge1xuICAgICAgc2VuZChyZXMsIDIwMCwgYXdhaXQgaGFuZGxlcigpKVxuICAgIH0gY2F0Y2ggKGVycm9yKSB7XG4gICAgICBzZW5kKHJlcywgMjAwLCB7IG9rOiBmYWxzZSwgbWVzc2FnZTogcmVkYWN0KChlcnJvciBhcyBFcnJvcik/Lm1lc3NhZ2UgPz8gU3RyaW5nKGVycm9yKSkgfSlcbiAgICB9XG4gIH1cblxuICAvKipcbiAgICogXHU2Q0U4XHU1MThDXHU0RTAwXHU2NzYxXHU3Q0JFXHU3ODZFXHU4REVGXHU1Rjg0XHU3Njg0XHU2M0E1XHU1M0UzXHVGRjBDXHU2M0QyXHU0RUY2XHU1Mzc4XHU4RjdEXHU2NUY2XHU4MUVBXHU1MkE4XHU2NDU4XHU2Mzg5XHUzMDAyXG4gICAqIEBwYXJhbSBwYXRoIFx1NzZGOFx1NUJGOSBwcmVmaXggXHU3Njg0XHU4REVGXHU1Rjg0XHUzMDAyXG4gICAqIEBwYXJhbSBoYW5kbGVyIFx1NTkwNFx1NzQwNlx1NTFGRFx1NjU3MFx1MzAwMlxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcbiAgICovXG4gIGZ1bmN0aW9uIHJvdXRlKHBhdGg6IHN0cmluZywgaGFuZGxlcjogKHJlcTogSHR0cFJlcXVlc3QpID0+IHVua25vd24gfCBQcm9taXNlPHVua25vd24+KTogdm9pZCB7XG4gICAgZWZmZWN0KFxuICAgICAgKCkgPT5cbiAgICAgICAgd2ViU2VydmVyLnJlZ2lzdGVyKHtcbiAgICAgICAgICBraW5kOiAnZXhhY3QnLFxuICAgICAgICAgIHBhdGg6IHByZWZpeCArIHBhdGgsXG4gICAgICAgICAgaGFuZGxlcjogKHJlcSwgcmVzKSA9PiB7XG4gICAgICAgICAgICB2b2lkIGFuc3dlcihyZXMsICgpID0+IGhhbmRsZXIocmVxKSlcbiAgICAgICAgICB9LFxuICAgICAgICB9KSxcbiAgICAgIGBsdW1hOiBhZ2VudCBcdThERUZcdTc1MzEgJHtwYXRofWAsXG4gICAgKVxuICB9XG5cbiAgLy8gLS0tLS0tLS0tLSBhZ2VudCBcdTczQjBcdTU3M0EgLS0tLS0tLS0tLVxuICByb3V0ZSgnL2FnZW50L3N0YXRlJywgKCkgPT4gKHsgb2s6IHRydWUsIC4uLmFnZW50LnNuYXBzaG90KCkgfSkpXG5cbiAgLy8gLS0tLS0tLS0tLSBcdTkxQ0RcdTdGNkUgYWdlbnQgXHU3MkI2XHU2MDAxIC0tLS0tLS0tLS1cbiAgcm91dGUoJy9hZ2VudC9yZXNldCcsIChyZXEpID0+IHtcbiAgICBpZiAoKHJlcS5tZXRob2QgPz8gJ1BPU1QnKS50b1VwcGVyQ2FzZSgpICE9PSAnUE9TVCcpIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogJ1x1OEJGN1x1NzUyOCBQT1NUIFx1OTFDRFx1N0Y2RSBhZ2VudCcgfVxuICAgIGFnZW50LnJlc2V0KClcbiAgICByZXR1cm4geyBvazogdHJ1ZSB9XG4gIH0pXG59XG4iLCAiLy8gTHVtYSBcdTAwQjcgYWdlbnQtbG9vcCBcdTRFMEVcdTZBMjFcdTU3OEJcdTRFNEJcdTk1RjRcdTc2ODRcdTY3MDBcdTVDMEZcdTU5NTFcdTdFQTZcdTMwMDJcbi8vXG4vLyBcdThGRDlcdTkxQ0NcdTUyM0JcdTYxMEZcdTRFMERcdTRGOURcdThENTYgZHNoIFx1NzY4NCBsbG0gXHU1MzA1XHU3QzdCXHU1NzhCXHVGRjFBYWdlbnQtbG9vcCBcdTUzRUFcdTk3MDBcdTg5ODFcdTMwMENcdTUzRDFcdTRFMDBcdTZCQjVcdTVCRjlcdThCRERcdTMwMDFcdTYyRkZcdTU2REVcdTY1ODdcdTVCNTdcdTU0OENcdTVERTVcdTUxNzdcdThDMDNcdTc1MjhcdTMwMERcdTMwMDJcbi8vICAgLSBcdTc1MUZcdTRFQTdcdUZGMUFjcmVhdGVIb3N0TGxtIFx1NjI4QVx1NUJCRlx1NEUzQiBjdHguZ2V0KCdsbG0nKS5zdHJlYW0gXHU5MDAyXHU5MTREXHU2MjEwIExsbUNsaWVudFx1RkYxQlxuLy8gICAtIFx1NkQ0Qlx1OEJENVx1RkYxQVx1NzZGNFx1NjNBNVx1N0VEOVx1NEUwMFx1NEUyQVx1ODExQVx1NjcyQ1x1NTMxNlx1NzY4NFx1NTA0NyBMbG1DbGllbnRcdUZGMENcdTVDMzFcdTgwRkRcdTU2REVcdTY1M0UgUzEubWQgXHU3Njg0XHU1MTY4XHU2RDQxXHU3QTBCXHUzMDAyXG5cbi8qKiBcdTRFMDBcdTZCQjVcdTY1ODdcdTVCNTdcdTU3NTdcdTMwMDIgKi9cbmV4cG9ydCBpbnRlcmZhY2UgQWdlbnRUZXh0QmxvY2sge1xuICB0eXBlOiAndGV4dCdcbiAgdGV4dDogc3RyaW5nXG59XG5cbi8qKiBcdTRFMDBcdTZCQjVcdTVERTVcdTUxNzdcdThDMDNcdTc1MjhcdTU3NTdcdUZGMDhhc3Npc3RhbnQgXHU2RDg4XHU2MDZGXHU5MUNDXHU1MzlGXHU2ODM3XHU1NkRFXHU0RjIwXHVGRjBDYXJndW1lbnRzIFx1NjYyRiBKU09OIFx1NUI1N1x1N0IyNlx1NEUzMlx1RkYwOVx1MzAwMiAqL1xuZXhwb3J0IGludGVyZmFjZSBBZ2VudFRvb2xDYWxsQmxvY2sge1xuICB0eXBlOiAndG9vbC1jYWxsJ1xuICBpZDogc3RyaW5nXG4gIG5hbWU6IHN0cmluZ1xuICBhcmd1bWVudHM6IHN0cmluZ1xufVxuXG4vKiogXHU2RDg4XHU2MDZGXHU5MUNDXHU1M0VGXHU4MEZEXHU1MUZBXHU3M0IwXHU3Njg0XHU1NzU3XHUzMDAyICovXG5leHBvcnQgdHlwZSBBZ2VudENvbnRlbnRCbG9jayA9IEFnZW50VGV4dEJsb2NrIHwgQWdlbnRUb29sQ2FsbEJsb2NrXG5cbi8qKiBcdTUzRDFcdTdFRDlcdTZBMjFcdTU3OEJcdTc2ODRcdTRFMDBcdTY3NjFcdTZEODhcdTYwNkZcdUZGMDhcdTUzRUFcdTc1MjhcdTUyMzAgcm9sZSAvIGNvbnRlbnQgLyB0b29sQ2FsbElkXHVGRjA5XHUzMDAyICovXG5leHBvcnQgdHlwZSBBZ2VudE1lc3NhZ2UgPVxuICB8IHsgcm9sZTogJ3VzZXInOyBjb250ZW50OiBBZ2VudENvbnRlbnRCbG9ja1tdIH1cbiAgfCB7IHJvbGU6ICdhc3Npc3RhbnQnOyBjb250ZW50OiBBZ2VudENvbnRlbnRCbG9ja1tdIH1cbiAgfCB7IHJvbGU6ICd0b29sJzsgdG9vbENhbGxJZDogc3RyaW5nOyBjb250ZW50OiBBZ2VudENvbnRlbnRCbG9ja1tdIH1cblxuLyoqIFx1N0VEOVx1NkEyMVx1NTc4Qlx1NzcwQlx1NzY4NFx1NURFNVx1NTE3N1x1NThGMFx1NjYwRVx1RkYwOEpTT04gU2NoZW1hXHVGRjA5XHUzMDAyICovXG5leHBvcnQgaW50ZXJmYWNlIFRvb2xTY2hlbWEge1xuICBuYW1lOiBzdHJpbmdcbiAgZGVzY3JpcHRpb246IHN0cmluZ1xuICBwYXJhbWV0ZXJzOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPlxufVxuXG4vKiogXHU2QTIxXHU1NzhCXHU0RTAwXHU2QjIxXHU1NkRFXHU1OTBEXHU4OUUzXHU2NzkwXHU1NDBFXHU3Njg0XHU3RUQzXHU2NzlDXHUzMDAyICovXG5leHBvcnQgaW50ZXJmYWNlIExsbVJlcGx5IHtcbiAgLyoqIFx1NjU4N1x1NUI1N1x1OTBFOFx1NTIwNlx1RkYwOFx1NkNBMVx1NjcwOVx1NUMzMVx1NEUzQVx1N0E3QVx1NEUzMlx1RkYwOVx1MzAwMiAqL1xuICB0ZXh0OiBzdHJpbmdcbiAgLyoqIFx1NURFNVx1NTE3N1x1OEMwM1x1NzUyOFx1RkYwOFx1NkNBMVx1NjcwOVx1NUMzMVx1NEUzQVx1N0E3QVx1NjU3MFx1N0VDNFx1RkYwOVx1MzAwMiAqL1xuICB0b29sQ2FsbHM6IHsgaWQ6IHN0cmluZzsgbmFtZTogc3RyaW5nOyBhcmdzOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiB9W11cbn1cblxuLyoqIGFnZW50LWxvb3AgXHU0RjlEXHU4RDU2XHU3Njg0XHU2QTIxXHU1NzhCXHU1QkEyXHU2MjM3XHU3QUVGXHUzMDAyICovXG5leHBvcnQgaW50ZXJmYWNlIExsbUNsaWVudCB7XG4gIC8qKlxuICAgKiBcdThERDFcdTRFMDBcdTZCMjFcdTZBMjFcdTU3OEJcdThCRjdcdTZDNDJcdTMwMDJcbiAgICogQHBhcmFtIGlucHV0IHN5c3RlbSAvIFx1NUJGOVx1OEJERFx1NTM4Nlx1NTNGMiAvIFx1NURFNVx1NTE3N1x1NThGMFx1NjYwRSAvIFx1NEUyRFx1NkI2Mlx1NEZFMVx1NTNGN1x1MzAwMlxuICAgKiBAcmV0dXJucyBcdTY1ODdcdTVCNTcgKyBcdTVERTVcdTUxNzdcdThDMDNcdTc1MjhcdTMwMDJcbiAgICovXG4gIGNoYXQoaW5wdXQ6IHsgc3lzdGVtOiBzdHJpbmc7IG1lc3NhZ2VzOiBBZ2VudE1lc3NhZ2VbXTsgdG9vbHM6IFRvb2xTY2hlbWFbXTsgc2lnbmFsPzogQWJvcnRTaWduYWwgfSk6IFByb21pc2U8TGxtUmVwbHk+XG59XG5cbi8qKiBcdTVCQkZcdTRFM0IgbGxtIFx1NjcwRFx1NTJBMVx1NzY4NFx1NjcwMFx1NUMwRlx1NUY2Mlx1NjAwMVx1RkYwOFx1NTNFQVx1NThGMFx1NjYwRVx1NzUyOFx1NTIzMFx1NzY4NCBzdHJlYW1cdUZGMDlcdTMwMDIgKi9cbmV4cG9ydCBpbnRlcmZhY2UgSG9zdExsbVNlcnZpY2Uge1xuICBzdHJlYW0ob3B0aW9uczogUmVjb3JkPHN0cmluZywgdW5rbm93bj4pOiBBc3luY0l0ZXJhYmxlPEhvc3RMbG1DaHVuaz5cbn1cblxuLyoqIFx1NUJCRlx1NEUzQiBzdHJlYW0gXHU1NDEwXHU1MUZBXHU3Njg0IGNodW5rXHVGRjA4XHU1QjU3XHU2QkI1XHU0RTBFXHU2MjExXHU0RUVDXHU3NTI4XHU1MjMwXHU3Njg0XHU5MEU4XHU1MjA2XHU0RTAwXHU4MUY0XHVGRjA5XHUzMDAyICovXG5leHBvcnQgaW50ZXJmYWNlIEhvc3RMbG1DaHVuayB7XG4gIHR5cGU6IHN0cmluZ1xuICBpbmRleD86IG51bWJlclxuICB0ZXh0Pzogc3RyaW5nXG4gIGlkPzogc3RyaW5nXG4gIG5hbWU/OiBzdHJpbmdcbiAgYXJndW1lbnRzRGVsdGE/OiBzdHJpbmdcbiAgLyoqIGZpbmlzaCBcdTUzOUZcdTU2RTBcdUZGMUFcdTVCQkZcdTRFM0JcdTdFRDlcdTc2ODRcdTY2MkYgeyBraW5kLCBmYWlsdXJlIH0gXHU1QkY5XHU4QzYxXHUzMDAyICovXG4gIHJlYXNvbj86IHN0cmluZyB8IHsga2luZD86IHN0cmluZzsgZmFpbHVyZT86IHsgY29kZT86IHN0cmluZzsgbWVzc2FnZT86IHN0cmluZyB9IH1cbiAgLyoqIGZpbmlzaCBcdTc2ODRcdTg4NjVcdTUxNDVcdThCRjRcdTY2MEVcdUZGMDhcdTkwRThcdTUyMDZcdTkwMDJcdTkxNERcdTU2NjhcdTY1M0VcdTU3MjhcdThGRDlcdTkxQ0NcdUZGMDlcdTMwMDIgKi9cbiAgbWVzc2FnZT86IHN0cmluZ1xufVxuXG4vKiogXHU1QkJGXHU0RTNCXHUzMDBDXHU5RUQ4XHU4QkE0XHU2QTIxXHU1NzhCXHUzMDBEXHU2NzBEXHU1MkExXHU3Njg0XHU2NzAwXHU1QzBGXHU1RjYyXHU2MDAxXHUzMDAyICovXG5leHBvcnQgaW50ZXJmYWNlIEhvc3REZWZhdWx0TW9kZWwge1xuICBjdXJyZW50U2VsZWN0aW9uKCk6IHsgcHJvdmlkZXI6IHN0cmluZzsgbW9kZWw6IHN0cmluZzsgcmVhc29uaW5nRWZmb3J0Pzogc3RyaW5nIH1cbn1cblxuLyoqIFx1NzUxRlx1NEVBN1x1NzNBRlx1NTg4M1x1NzY4NCBMbG1DbGllbnQgXHU5MTREXHU3RjZFXHUzMDAyICovXG5leHBvcnQgaW50ZXJmYWNlIEhvc3RMbG1PcHRpb25zIHtcbiAgLyoqIFx1NTNENiBsbG0gXHU2NzBEXHU1MkExXHVGRjFCXHU2M0QyXHU0RUY2XHU1NDJGXHU1MkE4XHU2NUY2XHU1M0VGXHU4MEZEXHU4RkQ4XHU2Q0ExXHU2Q0U4XHU1MThDXHVGRjBDXHU2MjQwXHU0RUU1XHU2QkNGXHU2QjIxXHU4QzAzXHU3NTI4XHU1MThEXHU1M0Q2XHUzMDAyICovXG4gIGdldExsbTogKCkgPT4gSG9zdExsbVNlcnZpY2UgfCB1bmRlZmluZWRcbiAgLyoqIFx1NTNENlx1OUVEOFx1OEJBNFx1NkEyMVx1NTc4Qlx1OTAwOVx1NjJFOVx1RkYwOHByb3ZpZGVyIC8gbW9kZWwgLyByZWFzb25pbmdFZmZvcnRcdUZGMDlcdTMwMDIgKi9cbiAgZ2V0TW9kZWw6ICgpID0+IEhvc3REZWZhdWx0TW9kZWwgfCB1bmRlZmluZWRcbiAgLyoqIFx1NTM1NVx1NkIyMVx1NTZERVx1NTkwRFx1NzY4NFx1OEY5M1x1NTFGQVx1NEUwQVx1OTY1MFx1RkYwQ1x1OUVEOFx1OEJBNCAyMDQ4XHUzMDAyICovXG4gIG1heFRva2Vucz86IG51bWJlclxufVxuXG4vKipcbiAqIFx1NjI4QVx1NUJCRlx1NEUzQlx1NzY4NCBsbG0uc3RyZWFtIFx1OTAwMlx1OTE0RFx1NjIxMCBMbG1DbGllbnRcdTMwMDJcbiAqIEBwYXJhbSBvcHRpb25zIFx1ODlDMSBIb3N0TGxtT3B0aW9uc1x1MzAwMlxuICogQHJldHVybnMgXHU1M0VGXHU3NkY0XHU2M0E1XHU0RUE0XHU3RUQ5IGFnZW50LWxvb3AgXHU3Njg0XHU1QkEyXHU2MjM3XHU3QUVGXHUzMDAyXG4gKi9cbmV4cG9ydCBmdW5jdGlvbiBjcmVhdGVIb3N0TGxtKG9wdGlvbnM6IEhvc3RMbG1PcHRpb25zKTogTGxtQ2xpZW50IHtcbiAgLyoqIFx1NkNBMVx1NjcwOSBpZCBcdTc2ODRcdTVERTVcdTUxNzdcdThDMDNcdTc1MjhcdTg4NjVcdTRFMDBcdTRFMkFcdTdBMzNcdTVCOUFcdTU1MkZcdTRFMDAgaWRcdUZGMENcdTkwN0ZcdTUxNERcdTU5MUFcdThGNkVcdTRFNEJcdTk1RjRcdTY0OUVcdThGNjZcdTMwMDIgKi9cbiAgbGV0IGZhbGxiYWNrQ2FsbFNlcSA9IDBcbiAgLyoqIFx1NkQ4OFx1NjA2RiBpZCBcdTVFOEZcdTUzRjdcdUZGMUFcdTVCQkZcdTRFM0JcdTRGMUFcdTYyOEFcdTZEODhcdTYwNkZcdTVGNTNcdTYzMDFcdTRFNDVcdTVCOUVcdTRGNTNcdTc3MEJcdTVGODVcdUZGMENpZCAvIHNvdXJjZSBcdTVGQzVcdTk4N0JcdTlGNTBcdTUxNjhcdTMwMDIgKi9cbiAgbGV0IG1lc3NhZ2VTZXEgPSAwXG5cbiAgcmV0dXJuIHtcbiAgICBhc3luYyBjaGF0KHsgc3lzdGVtLCBtZXNzYWdlcywgdG9vbHMsIHNpZ25hbCB9KSB7XG4gICAgICBjb25zdCBzZXJ2aWNlID0gb3B0aW9ucy5nZXRMbG0oKVxuICAgICAgaWYgKCFzZXJ2aWNlKSB0aHJvdyBuZXcgRXJyb3IoJ1x1NUJCRlx1NEUzQlx1NkNBMVx1NjcwOSBsbG0gXHU2NzBEXHU1MkExXHVGRjBDXHU2NUUwXHU2Q0Q1XHU1NTI0XHU5MTkyIGFnZW50JylcbiAgICAgIGNvbnN0IHNlbGVjdGlvbiA9IG9wdGlvbnMuZ2V0TW9kZWwoKT8uY3VycmVudFNlbGVjdGlvbigpXG4gICAgICBpZiAoIXNlbGVjdGlvbikgdGhyb3cgbmV3IEVycm9yKCdcdTVCQkZcdTRFM0JcdTZDQTFcdTY3MDlcdTlFRDhcdThCQTRcdTZBMjFcdTU3OEJcdUZGMENcdTY1RTBcdTZDRDVcdTU1MjRcdTkxOTIgYWdlbnQnKVxuICAgICAgLyoqIFx1NjcyQ1x1OEY2RVx1NzY4NFx1NTZGQVx1NUI5QVx1OERFRlx1NzUzMVx1RkYwOFx1OTVFRFx1NTMwNVx1NTE4NVx1NEY3Rlx1NzUyOFx1RkYwQ1x1OTA3Rlx1NTE0RFx1NEU4Q1x1NkIyMVx1NjUzNlx1N0E4NFx1RkYwOVx1MzAwMiAqL1xuICAgICAgY29uc3Qgcm91dGUgPSB7IHByb3ZpZGVyOiBzZWxlY3Rpb24ucHJvdmlkZXIsIG1vZGVsOiBzZWxlY3Rpb24ubW9kZWwgfVxuXG4gICAgICAvKipcbiAgICAgICAqIFx1N0VEOVx1NkQ4OFx1NjA2Rlx1ODg2NVx1NEUwQVx1NUJCRlx1NEUzQlx1ODk4MVx1NkM0Mlx1NzY4NCBpZCBcdTRFMEUgc291cmNlXHUzMDAyXG4gICAgICAgKiBMbG1SdW50aW1lIFx1NEYxQVx1OEJGQiBhc3Npc3RhbnQgXHU2RDg4XHU2MDZGXHU3Njg0IHNvdXJjZS5yZXBsYXlTdGF0ZVx1RkYwQ1x1N0YzQSBzb3VyY2UgXHU0RjFBXHU3NkY0XHU2M0E1XHU2MjlCXHU5NTE5XHUzMDAyXG4gICAgICAgKiBAcGFyYW0gbWVzc2FnZSBhZ2VudCBcdTRGQTdcdTc2ODRcdTdDQkVcdTdCODBcdTZEODhcdTYwNkZcdTMwMDJcbiAgICAgICAqIEByZXR1cm5zIFx1NUJCRlx1NEUzQlx1NTNFRlx1NjNBNVx1NTNEN1x1NzY4NFx1NUI4Q1x1NjU3NFx1NkQ4OFx1NjA2Rlx1MzAwMlxuICAgICAgICovXG4gICAgICBmdW5jdGlvbiBzdGFtcChtZXNzYWdlOiBBZ2VudE1lc3NhZ2UpOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiB7XG4gICAgICAgIG1lc3NhZ2VTZXEgKz0gMVxuICAgICAgICBjb25zdCBiYXNlID0geyAuLi5tZXNzYWdlLCBpZDogYGFnZW50LW1zZy0ke21lc3NhZ2VTZXF9YCB9XG4gICAgICAgIGlmIChtZXNzYWdlLnJvbGUgPT09ICdhc3Npc3RhbnQnKSB7XG4gICAgICAgICAgcmV0dXJuIHsgLi4uYmFzZSwgc291cmNlOiB7IGtpbmQ6ICdtb2RlbCcsIHByb3ZpZGVyOiByb3V0ZS5wcm92aWRlciwgbW9kZWw6IHJvdXRlLm1vZGVsIH0gfVxuICAgICAgICB9XG4gICAgICAgIGlmIChtZXNzYWdlLnJvbGUgPT09ICd0b29sJykge1xuICAgICAgICAgIHJldHVybiB7IC4uLmJhc2UsIHNvdXJjZTogeyBraW5kOiAndG9vbCcsIGNhbGxJZDogbWVzc2FnZS50b29sQ2FsbElkIH0gfVxuICAgICAgICB9XG4gICAgICAgIHJldHVybiB7IC4uLmJhc2UsIHNvdXJjZTogeyBraW5kOiAndXNlcicgfSB9XG4gICAgICB9XG5cbiAgICAgIGxldCB0ZXh0ID0gJydcbiAgICAgIC8qKiBcdTYzMDkgaW5kZXggXHU4MDVBXHU1NDA4XHU2RDQxXHU1RjBGXHU1REU1XHU1MTc3XHU4QzAzXHU3NTI4XHUzMDAyICovXG4gICAgICBjb25zdCBjYWxscyA9IG5ldyBNYXA8bnVtYmVyLCB7IGlkOiBzdHJpbmc7IG5hbWU6IHN0cmluZzsgYXJnczogc3RyaW5nIH0+KClcbiAgICAgIGNvbnN0IGNodW5rcyA9IHNlcnZpY2Uuc3RyZWFtKHtcbiAgICAgICAgcHJvdmlkZXI6IHJvdXRlLnByb3ZpZGVyLFxuICAgICAgICBtb2RlbDogcm91dGUubW9kZWwsXG4gICAgICAgIHJlYXNvbmluZ0VmZm9ydDogc2VsZWN0aW9uLnJlYXNvbmluZ0VmZm9ydCxcbiAgICAgICAgc3lzdGVtLFxuICAgICAgICBtZXNzYWdlczogbWVzc2FnZXMubWFwKHN0YW1wKSxcbiAgICAgICAgdG9vbHMsXG4gICAgICAgIG1heFRva2Vuczogb3B0aW9ucy5tYXhUb2tlbnMgPz8gMjA0OCxcbiAgICAgICAgc2lnbmFsLFxuICAgICAgfSlcbiAgICAgIGZvciBhd2FpdCAoY29uc3QgY2h1bmsgb2YgY2h1bmtzKSB7XG4gICAgICAgIGlmIChjaHVuay50eXBlID09PSAndGV4dC1kZWx0YScpIHtcbiAgICAgICAgICB0ZXh0ICs9IGNodW5rLnRleHQgPz8gJydcbiAgICAgICAgfSBlbHNlIGlmIChjaHVuay50eXBlID09PSAndG9vbC1jYWxsLWRlbHRhJykge1xuICAgICAgICAgIGNvbnN0IGluZGV4ID0gY2h1bmsuaW5kZXggPz8gMFxuICAgICAgICAgIGNvbnN0IGVudHJ5ID0gY2FsbHMuZ2V0KGluZGV4KSA/PyB7IGlkOiAnJywgbmFtZTogJycsIGFyZ3M6ICcnIH1cbiAgICAgICAgICBpZiAoY2h1bmsuaWQpIGVudHJ5LmlkID0gY2h1bmsuaWRcbiAgICAgICAgICBpZiAoY2h1bmsubmFtZSkgZW50cnkubmFtZSA9IGNodW5rLm5hbWVcbiAgICAgICAgICBpZiAoY2h1bmsuYXJndW1lbnRzRGVsdGEpIGVudHJ5LmFyZ3MgKz0gY2h1bmsuYXJndW1lbnRzRGVsdGFcbiAgICAgICAgICBjYWxscy5zZXQoaW5kZXgsIGVudHJ5KVxuICAgICAgICB9IGVsc2UgaWYgKGNodW5rLnR5cGUgPT09ICdmaW5pc2gnKSB7XG4gICAgICAgICAgY29uc3Qga2luZCA9IHR5cGVvZiBjaHVuay5yZWFzb24gPT09ICdzdHJpbmcnID8gY2h1bmsucmVhc29uIDogY2h1bmsucmVhc29uPy5raW5kXG4gICAgICAgICAgaWYgKGtpbmQgPT09ICdlcnJvcicgfHwga2luZCA9PT0gJ2Fib3J0ZWQnKSB7XG4gICAgICAgICAgICBjb25zdCBmYWlsdXJlID0gdHlwZW9mIGNodW5rLnJlYXNvbiA9PT0gJ29iamVjdCcgPyBjaHVuay5yZWFzb24/LmZhaWx1cmU/Lm1lc3NhZ2UgOiB1bmRlZmluZWRcbiAgICAgICAgICAgIHRocm93IG5ldyBFcnJvcihmYWlsdXJlIHx8IGNodW5rLm1lc3NhZ2UgfHwgYFx1NkEyMVx1NTc4Qlx1OEJGN1x1NkM0Mlx1NjcyQVx1NUI4Q1x1NjIxMFx1RkYwOCR7a2luZH1cdUZGMDlgKVxuICAgICAgICAgIH1cbiAgICAgICAgfVxuICAgICAgfVxuXG4gICAgICBjb25zdCB0b29sQ2FsbHMgPSBbLi4uY2FsbHMudmFsdWVzKCldXG4gICAgICAgIC5maWx0ZXIoKGNhbGwpID0+IGNhbGwubmFtZSlcbiAgICAgICAgLm1hcCgoY2FsbCkgPT4gKHtcbiAgICAgICAgICBpZDogY2FsbC5pZCB8fCBgY2FsbC0keysrZmFsbGJhY2tDYWxsU2VxfWAsXG4gICAgICAgICAgbmFtZTogY2FsbC5uYW1lLFxuICAgICAgICAgIGFyZ3M6IHBhcnNlQXJncyhjYWxsLmFyZ3MpLFxuICAgICAgICB9KSlcbiAgICAgIHJldHVybiB7IHRleHQsIHRvb2xDYWxscyB9XG4gICAgfSxcbiAgfVxufVxuXG4vKipcbiAqIFx1NjI4QVx1NURFNVx1NTE3N1x1NTNDMlx1NjU3MCBKU09OIFx1NUI1N1x1N0IyNlx1NEUzMlx1ODlFM1x1Njc5MFx1NjIxMFx1NUJGOVx1OEM2MVx1RkYxQlx1ODlFM1x1Njc5MFx1NTkzMVx1OEQyNVx1NjVGNlx1OEZENFx1NTZERVx1N0E3QVx1NUJGOVx1OEM2MVx1RkYwOFx1NzUzMVx1NURFNVx1NTE3N1x1ODFFQVx1NURGMVx1NjJBNVx1NTNDMlx1NjU3MFx1OTUxOVx1RkYwOVx1MzAwMlxuICogQHBhcmFtIHJhdyBcdTUzOUZcdTU5Q0IgSlNPTiBcdTVCNTdcdTdCMjZcdTRFMzJcdTMwMDJcbiAqIEByZXR1cm5zIFx1NTNDMlx1NjU3MFx1NUJGOVx1OEM2MVx1MzAwMlxuICovXG5mdW5jdGlvbiBwYXJzZUFyZ3MocmF3OiBzdHJpbmcpOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiB7XG4gIHRyeSB7XG4gICAgY29uc3QgdmFsdWUgPSBKU09OLnBhcnNlKHJhdykgYXMgdW5rbm93blxuICAgIHJldHVybiB2YWx1ZSAmJiB0eXBlb2YgdmFsdWUgPT09ICdvYmplY3QnICYmICFBcnJheS5pc0FycmF5KHZhbHVlKSA/ICh2YWx1ZSBhcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPikgOiB7fVxuICB9IGNhdGNoIHtcbiAgICByZXR1cm4ge31cbiAgfVxufVxuIiwgIi8vIEx1bWEgXHUwMEI3IHFxLWFnZW50LWxvb3AgXHU1NTJGXHU0RTAwXHU1QkY5XHU1OTE2XHU1MTY1XHU1M0UzXHUzMDAyXG4vL1xuLy8gXHU2MjhBXHUzMDBDXHU2RDg4XHU2MDZGXHU4REVGXHU3NTMxIFx1MjE5MiBcdTRFMzJcdTg4NENcdTk2MUZcdTUyMTcgXHUyMTkyIFx1NTkxQVx1OEY2RVx1NkEyMVx1NTc4QiArIFx1NURFNVx1NTE3N1x1MzAwRFx1ODhDNVx1NjIxMFx1NEUwMFx1NEUyQVx1OEZEMFx1ODg0Q1x1NjVGNlx1RkYxQVxuLy8gICBjb25zdCBhZ2VudCA9IGNyZWF0ZUFnZW50TG9vcCh7IHByb3ZpZGVyLCBsbG06ICgpID0+IGNyZWF0ZUhvc3RMbG0oLi4uKSB9KVxuLy8gICBtb2NrLnNldEFnZW50KChyZWMpID0+IGFnZW50LmhhbmRsZShyZWMpKVxuLy8gXHU5NzYyXHU2NzdGXHU5MDFBXHU4RkM3IHJlZ2lzdGVyQWdlbnRSb3V0ZXMgXHU4QkZCXHU1M0Q2IHNuYXBzaG90KCkgXHU4OUMyXHU1QkRGXHU3M0IwXHU1NzNBXHUzMDAyXG4vLyBcdTc2RUVcdTVGNTVcdTU5MTZcdTkwRThcdUZGMDhob3N0LnRzIC8gXHU5NzYyXHU2NzdGXHVGRjA5XHU1M0VBXHU1MTQxXHU4QkI4XHU0RUNFXHU2NzJDXHU2NTg3XHU0RUY2XHU1QkZDXHU1MTY1XHUzMDAyXG5cbmltcG9ydCB0eXBlIHsgRmVlZFJlY29yZCB9IGZyb20gJy4uL3FxLW1zZy1zdG9yZS9pbmRleC5qcydcbmltcG9ydCB0eXBlIHsgTGxtQ2xpZW50IH0gZnJvbSAnLi9sbG0uanMnXG5pbXBvcnQgdHlwZSB7IENoYXRQcm92aWRlciB9IGZyb20gJy4vcG9ydHMuanMnXG5pbXBvcnQgeyBjcmVhdGVTZXJpYWxRdWV1ZSB9IGZyb20gJy4vcXVldWUuanMnXG5pbXBvcnQgeyBjcmVhdGVSb3V0ZXIgfSBmcm9tICcuL3JvdXRlci5qcydcbmltcG9ydCB7IGNyZWF0ZVNjaGVkdWxlclJ1bm5lciB9IGZyb20gJy4vc2NoZWR1bGVyLmpzJ1xuaW1wb3J0IHsgcnVuV2FrZSB9IGZyb20gJy4vbG9vcC5qcydcbmltcG9ydCB7IGNyZWF0ZVN0b3JlIH0gZnJvbSAnLi9zdG9yZS5qcydcbmltcG9ydCB0eXBlIHsgQWdlbnRFdmVudCwgQWdlbnRFdmVudEtpbmQsIEFnZW50U25hcHNob3QsIFdha2VDYXVzZSB9IGZyb20gJy4vdHlwZXMuanMnXG5cbi8vIFx1NzZFRVx1NUY1NVx1NTkxNlx1OTBFOFx1NTNFQVx1NEVDRVx1OEZEOVx1OTFDQ1x1NUJGQ1x1NTE2NVx1RkYxQVx1OEZEMFx1ODg0Q1x1NjVGNlx1NURFNVx1NTM4MiArIEhUVFAgXHU4REVGXHU3NTMxICsgXHU1MTczXHU5NTJFXHU3QzdCXHU1NzhCXHUzMDAyXG5leHBvcnQgeyByZWdpc3RlckFnZW50Um91dGVzIH0gZnJvbSAnLi9yb3V0ZXMuanMnXG5leHBvcnQgdHlwZSB7IFJlZ2lzdGVyQWdlbnRSb3V0ZXNPcHRpb25zIH0gZnJvbSAnLi9yb3V0ZXMuanMnXG5leHBvcnQgeyBjcmVhdGVIb3N0TGxtIH0gZnJvbSAnLi9sbG0uanMnXG5leHBvcnQgdHlwZSB7IEhvc3RMbG1TZXJ2aWNlLCBIb3N0RGVmYXVsdE1vZGVsLCBMbG1DbGllbnQgfSBmcm9tICcuL2xsbS5qcydcbmV4cG9ydCB0eXBlIHsgQ2hhdFByb3ZpZGVyIH0gZnJvbSAnLi9wb3J0cy5qcydcbmV4cG9ydCB0eXBlIHtcbiAgQWdlbnRFdmVudCxcbiAgQWdlbnRFdmVudEtpbmQsXG4gIEFnZW50U25hcHNob3QsXG4gIEpvYixcbiAgSm9iU3RhdGUsXG4gIFNjaGVkdWxlcixcbiAgU2NoZWR1bGVyVHJpZ2dlcixcbiAgU3Vic2NyaXB0aW9uLFxuICBTdWJzY3JpcHRpb25UcmlnZ2VyLFxuICBUb29sRXhlY3V0aW9uUmVzdWx0LFxuICBXYXRjaFNjb3BlLFxufSBmcm9tICcuL3R5cGVzLmpzJ1xuXG4vKiogXHU0RThCXHU0RUY2XHU2NUU1XHU1RkQ3XHU2NzAwXHU1OTFBXHU0RkREXHU3NTU5XHU1OTFBXHU1QzExXHU2NzYxXHVGRjA4XHU5NzYyXHU2NzdGXHU1M0VBXHU1QzU1XHU3OTNBXHU2NzAwXHU4RkQxXHU0RTAwXHU2QkI1XHVGRjA5XHUzMDAyICovXG5jb25zdCBNQVhfRVZFTlRTID0gMjAwXG5cbi8qKiBhZ2VudCBcdThGRDBcdTg4NENcdTY1RjZcdTUyMUJcdTVFRkFcdTUzQzJcdTY1NzBcdTMwMDIgKi9cbmV4cG9ydCBpbnRlcmZhY2UgQWdlbnRMb29wT3B0aW9ucyB7XG4gIC8qKiBRUSBcdTYyQkRcdThDNjFcdUZGMDhtb2NrIFx1NjIxNlx1NzcxRlx1NUI5RVx1N0Y1MVx1NTE3M1x1RkYwOVx1MzAwMiAqL1xuICBwcm92aWRlcjogQ2hhdFByb3ZpZGVyXG4gIC8qKiBcdTUzRDZcdTZBMjFcdTU3OEJcdTVCQTJcdTYyMzdcdTdBRUZcdUZGMUJcdTZCQ0ZcdTZCMjFcdTU1MjRcdTkxOTJcdTczQjBcdTUzRDZcdUZGMENcdTVCQkZcdTRFM0JcdTY3MERcdTUyQTFcdTUzRUZcdTgwRkRcdTU0MEVcdTZDRThcdTUxOENcdTMwMDIgKi9cbiAgbGxtOiAoKSA9PiBMbG1DbGllbnRcbiAgLyoqIFx1NjVGNlx1OTQ5Rlx1RkYwQ1x1OUVEOFx1OEJBNCBEYXRlLm5vd1x1MzAwMiAqL1xuICBub3c/OiAoKSA9PiBudW1iZXJcbiAgLyoqIFx1OTg5RFx1NTkxNlx1NjVFNVx1NUZEN1x1NTFGQVx1NTNFM1x1RkYwOFx1NUJCRlx1NEUzQiBsb2dnZXJcdUZGMDlcdTMwMDIgKi9cbiAgbG9nPzogKGxpbmU6IHN0cmluZykgPT4gdm9pZFxuICAvKiogXHU1MzU1XHU2QjIxXHU1NTI0XHU5MTkyXHU2NzAwXHU1OTFBXHU4REQxXHU1MUUwXHU4RjZFXHVGRjBDXHU5RUQ4XHU4QkE0IDZcdTMwMDIgKi9cbiAgbWF4Um91bmRzPzogbnVtYmVyXG59XG5cbi8qKiBhZ2VudCBcdThGRDBcdTg4NENcdTY1RjZcdTMwMDIgKi9cbmV4cG9ydCBpbnRlcmZhY2UgQWdlbnRMb29wIHtcbiAgLyoqIFx1NTkwNFx1NzQwNlx1NEUwMFx1Njc2MVx1NTIxQVx1ODQzRFx1NUU5M1x1NzY4NFx1NkQ4OFx1NjA2Rlx1RkYwOFx1NzUzMSBtb2NrIC8gXHU3RjUxXHU1MTczXHU1NkRFXHU4QzAzXHVGRjA5XHUzMDAyICovXG4gIGhhbmRsZShyZWM6IEZlZWRSZWNvcmQpOiB2b2lkXG4gIC8qKiBcdTVGNTNcdTUyNERcdTczQjBcdTU3M0FcdTVGRUJcdTcxNjdcdUZGMDhcdTk3NjJcdTY3N0ZcdThGNkVcdThCRTJcdTc1MjhcdUZGMDlcdTMwMDIgKi9cbiAgc25hcHNob3QoKTogQWdlbnRTbmFwc2hvdFxuICAvKiogXHU2RTA1XHU3QTdBXHU0RUZCXHU1MkExXHUzMDAxXHU4QkEyXHU5NjA1XHU0RTBFXHU0RThCXHU0RUY2XHVGRjA4XHU2NUU3XHU1NTI0XHU5MTkyXHU4MUVBXHU1MkE4XHU0RjVDXHU1RTlGXHVGRjA5XHUzMDAyICovXG4gIHJlc2V0KCk6IHZvaWRcbiAgLyoqIFx1N0FDQlx1NTM3M1x1NjhDMFx1NjdFNVx1NEUwMFx1NkIyMVx1NTIzMFx1NjcxRlx1NUI5QVx1NjVGNlx1RkYwOFx1NkQ0Qlx1OEJENVx1NzUyOFx1RkYxQlx1NkI2M1x1NUUzOFx1NzUzMVx1NTE4NVx1OTBFOFx1OEJBMVx1NjVGNlx1NTY2OFx1OUE3MVx1NTJBOFx1RkYwOVx1MzAwMiAqL1xuICB0aWNrU2NoZWR1bGVycygpOiB2b2lkXG4gIC8qKiBcdTdCNDlcdTVGNTNcdTUyNERcdTk2MUZcdTUyMTdcdThERDFcdTdBN0FcdUZGMDhcdTZENEJcdThCRDVcdTc1MjhcdUZGMDlcdTMwMDIgKi9cbiAgaWRsZSgpOiBQcm9taXNlPHZvaWQ+XG59XG5cbi8qKlxuICogXHU1RUZBXHU0RTAwXHU0RTJBIGFnZW50IFx1OEZEMFx1ODg0Q1x1NjVGNlx1MzAwMlxuICogQHBhcmFtIG9wdGlvbnMgXHU4OUMxIEFnZW50TG9vcE9wdGlvbnNcdTMwMDJcbiAqIEByZXR1cm5zIFx1OEZEMFx1ODg0Q1x1NjVGNlx1NUI5RVx1NEY4Qlx1MzAwMlxuICovXG5leHBvcnQgZnVuY3Rpb24gY3JlYXRlQWdlbnRMb29wKG9wdGlvbnM6IEFnZW50TG9vcE9wdGlvbnMpOiBBZ2VudExvb3Age1xuICBjb25zdCBub3cgPSBvcHRpb25zLm5vdyA/PyBEYXRlLm5vd1xuICBjb25zdCBzdG9yZSA9IGNyZWF0ZVN0b3JlKG5vdylcbiAgY29uc3QgcXVldWUgPSBjcmVhdGVTZXJpYWxRdWV1ZSgpXG4gIC8qKiBcdTY3MDBcdThGRDFcdTZEM0JcdTUyQThcdTY1RTVcdTVGRDdcdTMwMDIgKi9cbiAgbGV0IGV2ZW50czogQWdlbnRFdmVudFtdID0gW11cbiAgLyoqIFx1NjVFNVx1NUZEN1x1NUU4Rlx1NTNGN1x1MzAwMiAqL1xuICBsZXQgc2VxID0gMFxuICAvKiogXHU0RUUzXHU2QjIxXHVGRjFBcmVzZXQgXHU2NUY2ICsxXHVGRjBDXHU2NUU3XHU1NTI0XHU5MTkyXHU2MzZFXHU2QjY0XHU4MUVBXHU1MkE4XHU0RjVDXHU1RTlGXHUzMDAyICovXG4gIGxldCBnZW5lcmF0aW9uID0gMFxuXG4gIC8qKlxuICAgKiBcdThCQjBcdTRFMDBcdTY3NjFcdTZEM0JcdTUyQThcdTY1RTVcdTVGRDdcdUZGMDhcdTU0MENcdTY1RjZcdThGNkNcdTdFRDlcdTVCQkZcdTRFM0IgbG9nZ2VyXHVGRjA5XHUzMDAyXG4gICAqIEBwYXJhbSBraW5kIFx1NEU4Qlx1NEVGNlx1N0M3Qlx1NTc4Qlx1MzAwMlxuICAgKiBAcGFyYW0gdGV4dCBcdTYzQ0ZcdThGRjBcdTMwMDJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXG4gICAqL1xuICBmdW5jdGlvbiBsb2coa2luZDogQWdlbnRFdmVudEtpbmQsIHRleHQ6IHN0cmluZyk6IHZvaWQge1xuICAgIHNlcSArPSAxXG4gICAgZXZlbnRzLnB1c2goeyBzZXEsIGF0OiBub3coKSwga2luZCwgdGV4dCB9KVxuICAgIGlmIChldmVudHMubGVuZ3RoID4gTUFYX0VWRU5UUykgZXZlbnRzID0gZXZlbnRzLnNsaWNlKGV2ZW50cy5sZW5ndGggLSBNQVhfRVZFTlRTKVxuICAgIG9wdGlvbnMubG9nPy4oYFske2tpbmR9XSAke3RleHR9YClcbiAgfVxuXG4gIC8qKlxuICAgKiBcdTYyOEFcdTRFMDBcdTZCMjFcdTU1MjRcdTkxOTJcdTYzOTJcdThGREJcdTRFMzJcdTg4NENcdTk2MUZcdTUyMTdcdUZGMUJyZXNldCBcdTRFNEJcdTU0MEVcdTYzOTJcdTk2MUZcdTc2ODRcdTY1RTdcdTU1MjRcdTkxOTJcdTc2RjRcdTYzQTVcdTRFMjJcdTVGMDNcdTMwMDJcbiAgICogQHBhcmFtIHdha2UgXHU1NTI0XHU5MTkyXHU2NzY1XHU2RTkwXHUzMDAyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxuICAgKi9cbiAgZnVuY3Rpb24gZGlzcGF0Y2god2FrZTogV2FrZUNhdXNlKTogdm9pZCB7XG4gICAgY29uc3QgZ2VuID0gZ2VuZXJhdGlvblxuICAgIHF1ZXVlLnB1c2goYXN5bmMgKCkgPT4ge1xuICAgICAgaWYgKGdlbiAhPT0gZ2VuZXJhdGlvbikgcmV0dXJuXG4gICAgICB0cnkge1xuICAgICAgICBhd2FpdCBydW5XYWtlKFxuICAgICAgICAgIHtcbiAgICAgICAgICAgIHByb3ZpZGVyOiBvcHRpb25zLnByb3ZpZGVyLFxuICAgICAgICAgICAgc3RvcmUsXG4gICAgICAgICAgICBsbG06IG9wdGlvbnMubGxtLFxuICAgICAgICAgICAgbm93LFxuICAgICAgICAgICAgbWF4Um91bmRzOiBvcHRpb25zLm1heFJvdW5kcyxcbiAgICAgICAgICAgIGFsaXZlOiAoKSA9PiBnZW4gPT09IGdlbmVyYXRpb24sXG4gICAgICAgICAgICBsb2csXG4gICAgICAgICAgfSxcbiAgICAgICAgICB3YWtlLFxuICAgICAgICApXG4gICAgICB9IGNhdGNoIChlcnJvcikge1xuICAgICAgICBsb2coJ2Vycm9yJywgYGFnZW50IFx1OEZEMFx1ODg0Q1x1NTkzMVx1OEQyNVx1RkYxQSR7ZXJyb3IgaW5zdGFuY2VvZiBFcnJvciA/IGVycm9yLm1lc3NhZ2UgOiBTdHJpbmcoZXJyb3IpfWApXG4gICAgICB9IGZpbmFsbHkge1xuICAgICAgICAvLyBcdTU1MjRcdTkxOTJcdTkxQ0NcdTc2ODRcdTVERTVcdTUxNzdcdTUzRUZcdTgwRkRcdTY1QjBcdTVFRkEgLyBcdTUzRDZcdTZEODggLyBcdTY1MzlcdTRFODZcdTVCOUFcdTY1RjZcdUZGMENcdTU1MjRcdTkxOTJcdTdFRDNcdTY3NUZcdTU0MEVcdTkxQ0RcdTY1QjBcdTRFMEFcdTVGMjZcdUZGMDhcdTU0MjZcdTUyMTlcdTY1QjBcdTVCOUFcdTY1RjZcdTZDMzhcdThGRENcdTdCNDlcdTRFMERcdTUyMzAgdGlja1x1RkYwOVxuICAgICAgICBpZiAoZ2VuID09PSBnZW5lcmF0aW9uKSBzY2hlZHVsZXJSdW5uZXIucmVmcmVzaCgpXG4gICAgICB9XG4gICAgfSlcbiAgfVxuXG4gIGNvbnN0IHJvdXRlciA9IGNyZWF0ZVJvdXRlcih7IHByb3ZpZGVyOiBvcHRpb25zLnByb3ZpZGVyLCBzdG9yZSwgbm93LCBkaXNwYXRjaCwgbG9nIH0pXG4gIGNvbnN0IHNjaGVkdWxlclJ1bm5lciA9IGNyZWF0ZVNjaGVkdWxlclJ1bm5lcih7IHN0b3JlLCBub3csIGRpc3BhdGNoLCBsb2cgfSlcbiAgc2NoZWR1bGVyUnVubmVyLnN0YXJ0KClcblxuICByZXR1cm4ge1xuICAgIGhhbmRsZShyZWMpIHtcbiAgICAgIHJvdXRlci5oYW5kbGUocmVjKVxuICAgIH0sXG5cbiAgICBzbmFwc2hvdCgpIHtcbiAgICAgIHJldHVybiB7XG4gICAgICAgIGJ1c3k6IHF1ZXVlLnNpemUoKSA+IDAsXG4gICAgICAgIHF1ZXVlOiBxdWV1ZS5zaXplKCksXG4gICAgICAgIGpvYnM6IHN0b3JlLmpvYnMoKSxcbiAgICAgICAgc3Vic2NyaXB0aW9uczogc3RvcmUuc3Vic2NyaXB0aW9ucygpLFxuICAgICAgICBzY2hlZHVsZXJzOiBzdG9yZS5zY2hlZHVsZXJzKCksXG4gICAgICAgIGV2ZW50czogZXZlbnRzLnNsaWNlKCksXG4gICAgICB9XG4gICAgfSxcblxuICAgIHJlc2V0KCkge1xuICAgICAgZ2VuZXJhdGlvbiArPSAxXG4gICAgICBzY2hlZHVsZXJSdW5uZXIuc3RvcCgpXG4gICAgICBzdG9yZS5yZXNldCgpXG4gICAgICBldmVudHMgPSBbXVxuICAgICAgc2NoZWR1bGVyUnVubmVyLnN0YXJ0KClcbiAgICAgIGxvZygnc3RvcCcsICdcdTVERjJcdTkxQ0RcdTdGNkUgYWdlbnQgXHU3MkI2XHU2MDAxXHVGRjA4XHU0RUZCXHU1MkExIC8gXHU4QkEyXHU5NjA1IC8gXHU1QjlBXHU2NUY2IC8gXHU2NUU1XHU1RkQ3XHVGRjA5JylcbiAgICB9LFxuXG4gICAgdGlja1NjaGVkdWxlcnMoKSB7XG4gICAgICBzY2hlZHVsZXJSdW5uZXIudGljaygpXG4gICAgfSxcblxuICAgIGlkbGUoKSB7XG4gICAgICByZXR1cm4gcXVldWUuaWRsZSgpXG4gICAgfSxcbiAgfVxufVxuIiwgIi8vIEx1bWEgXHUwMEI3IFx1NEYxQVx1OEJERFx1OEJGQlx1NTE5OVx1Njc0M1x1OTY1MFx1RkYwOFx1NjcyQ1x1NUM0Mlx1NEUwRFx1NEY5RFx1OEQ1Nlx1NEVGQlx1NEY1NSBEU0ggLyBPbmVCb3QgXHU0RUUzXHU3ODAxXHVGRjA5XHJcbi8vXHJcbi8vIFx1OEJCRVx1OEJBMVx1ODlDMVx1MzAwQVFRIFx1NkQ4OFx1NjA2Rlx1NjNBNVx1NjUzNlx1NEUwRVx1NUI1OFx1NTBBOFx1NjczQVx1NTIzNlx1MzAwQlx1MDBBN1x1NEU4Q1x1RkYxQVx1NkJDRlx1NEUyQVx1NEYxQVx1OEJERFx1NEUyNFx1NEUyQVx1NzJFQ1x1N0FDQlx1NUYwMFx1NTE3M1x1RkYwQ1xyXG4vLyAgIFx1OEJGQlx1Njc0M1x1OTY1MCA9IFx1NTE0MVx1OEJCOFx1NjNBNVx1NjUzNlx1MzAwMVx1NUI1OFx1NTBBOFx1MzAwMVx1NkQ4OFx1OEQzOVx1OEJFNVx1NEYxQVx1OEJERFx1NzY4NFx1NkQ4OFx1NjA2Rlx1RkYwOFx1NEU4Qlx1NEVGNlx1NTE2NVx1NTNFM1x1N0IyQ1x1NEUwMFx1OTA1M1x1OTVGOFx1RkYwQ1x1N0JBMVx1NTIzMFx1ODQzRFx1NzZEOFx1RkYwOVx1RkYxQlxyXG4vLyAgIFx1NTE5OVx1Njc0M1x1OTY1MCA9IFx1NTE0MVx1OEJCOFx1NTQxMVx1OEJFNVx1NEYxQVx1OEJERFx1NTNEMVx1OTAwMVx1NEVGQlx1NEY1NVx1NTE4NVx1NUJCOVx1RkYwOFx1NjI5NVx1OTAxMlx1NUM0Mlx1NTUyRlx1NEUwMFx1NTFGQVx1NTNFM1x1NjhDMFx1NjdFNVx1RkYwOVx1MzAwMlxyXG4vL1xyXG4vLyBcdTRFMDlcdTY3NjFcdTc4NkNcdTg5QzRcdTUyMTlcdUZGMUFcclxuLy8gICAxLiBcdTRFM0JcdTRFQkFcdTc5QzFcdTgwNEFcdTYwNTJcdTRFM0FcdThCRkIgKyBcdTUxOTlcdUZGMENcdTc1MzFcdTRFRTNcdTc4MDFcdTc3RURcdThERUZcdTRGRERcdThCQzFcdUZGMENcdTRFMERcdTUxOTlcdThGREIgYWNjZXNzLmpzb25cdUZGMDhcdTk2OTBcdTc5QzFcdTk3NjJcdTY3MDBcdTVDMEZcdUZGMDlcdUZGMUJcclxuLy8gICAyLiBcdTY3NDNcdTk2NTBcdTRFMDBcdTVGOEJcdTY3RTVcdTUxODVcdTVCNThcdTcwRURcdTg4NjhcdUZGMENcdTZCQ0ZcdTZCMjFcdTczQjBcdTY3RTVcdTVGNTNcdTRFMEJcdTUwM0NcdUZGMENcdTRFMERcdTdGMTNcdTVCNThcdTUyMjRcdTVCOUFcdTdFRDNcdTY3OUNcdUZGMDhcdTY0QTRcdTk1MDBcdTdBQ0JcdTUzNzNcdTc1MUZcdTY1NDhcdUZGMDlcdUZGMUJcclxuLy8gICAzLiBcdTUzRUFcdTY3MDkgZmFsc2UgXHUyMTkyIHRydWUgLyB0cnVlIFx1MjE5MiBmYWxzZSBcdTYyNERcdTdCOTdcdTUzRDhcdTY2RjRcdUZGMENcdTkxQ0RcdTU5MERcdTYzODhcdTRFODhcdTRFMERcdTkxQ0RcdTUxOTlcdTY1ODdcdTRFRjZcdTMwMDJcclxuXHJcbmltcG9ydCB7IGV4aXN0c1N5bmMgfSBmcm9tICdub2RlOmZzJ1xyXG5pbXBvcnQgeyBqb2luIH0gZnJvbSAnbm9kZTpwYXRoJ1xyXG5cclxuaW1wb3J0IHR5cGUgeyBMb2dTaW5rIH0gZnJvbSAnLi4vY29yZS9sb2dnZXIuanMnXHJcbmltcG9ydCB7IGRhdGFEaXIgYXMgbHVtYURhdGFEaXIsIHJlYWRKc29uLCB3cml0ZUpzb24gfSBmcm9tICcuLi9jb3JlL3N0b3JlLmpzJ1xyXG5cclxuLyoqIFx1NEUwMFx1NEUyQVx1NEYxQVx1OEJERFx1NzY4NFx1Njc0M1x1OTY1MFx1OEJCMFx1NUY1NVx1RkYwOGFjY2Vzcy5qc29uIFx1NzY4NFx1NEUwMFx1NjgzQ1x1RkYwOVx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIENoYXRQZXJtcyB7XHJcbiAgLyoqIFx1OEJGQlx1Njc0M1x1OTY1MFx1RkYxQVx1NTE0MVx1OEJCOFx1NjNBNVx1NjUzNlx1MzAwMVx1NUI1OFx1NTBBOFx1MzAwMVx1NkQ4OFx1OEQzOVx1OEJFNVx1NEYxQVx1OEJERFx1NzY4NFx1NkQ4OFx1NjA2Rlx1MzAwMiAqL1xyXG4gIHJlYWQ6IGJvb2xlYW5cclxuICAvKiogXHU1MTk5XHU2NzQzXHU5NjUwXHVGRjFBXHU1MTQxXHU4QkI4XHU1NDExXHU4QkU1XHU0RjFBXHU4QkREXHU1M0QxXHU5MDAxXHU0RUZCXHU0RjU1XHU1MTg1XHU1QkI5XHUzMDAyICovXHJcbiAgd3JpdGU6IGJvb2xlYW5cclxuICAvKiogXHU4QkZCXHU2NzQzXHU5NjUwXHU2Mzg4XHU0RTg4XHU2NUY2XHU1MjNCXHVGRjA4bXNcdUZGMDlcdUZGMENcdTUzODZcdTUzRjJcdTU2REVcdTg4NjVcdTc2ODRcdThENzdcdTcwQjlcdTUyMjRcdTVCOUFcdTc1MjhcdUZGMUJcdTRFQ0VcdTY3MkFcdTYzODhcdTRFODhcdTRFM0EgbnVsbFx1MzAwMiAqL1xyXG4gIHJlYWRHcmFudGVkQXQ6IG51bWJlciB8IG51bGxcclxuICAvKiogXHU1MTk5XHU2NzQzXHU5NjUwXHU2Mzg4XHU0RTg4XHU2NUY2XHU1MjNCXHVGRjA4bXNcdUZGMDlcdTMwMDIgKi9cclxuICB3cml0ZUdyYW50ZWRBdDogbnVtYmVyIHwgbnVsbFxyXG4gIC8qKiBcdThCRkJcdTY3NDNcdTk2NTBcdTY0QTRcdTk1MDBcdTY1RjZcdTUyM0JcdUZGMDhtc1x1RkYwOVx1RkYwQ1x1NzUyOFx1Njc2NVx1ODlFM1x1OTFDQVx1MzAwQ1x1OEZEOVx1NkJCNVx1NjVGNlx1OTVGNFx1NEUzQVx1NEVDMFx1NEU0OFx1NkNBMVx1NjcwOVx1OEJFNVx1NEYxQVx1OEJERFx1NzY4NFx1NkQ4OFx1NjA2Rlx1MzAwRFx1MzAwMiAqL1xyXG4gIHJldm9rZWRSZWFkQXQ6IG51bWJlciB8IG51bGxcclxuICAvKiogXHU1MTk5XHU2NzQzXHU5NjUwXHU2NEE0XHU5NTAwXHU2NUY2XHU1MjNCXHVGRjA4bXNcdUZGMDlcdTMwMDIgKi9cclxuICByZXZva2VkV3JpdGVBdDogbnVtYmVyIHwgbnVsbFxyXG59XHJcblxyXG4vKiogXHU2NzQzXHU5NjUwXHU1MUZBXHU1M0UzXHVGRjFBXHU0RThCXHU0RUY2XHU1MTY1XHU1M0UzXHU0RTBFXHU2Mjk1XHU5MDEyXHU1QzQyXHU1M0VBXHU3NTI4XHU4RkQ5XHU1MUUwXHU0RTJBXHU2NUI5XHU2Q0Q1XHVGRjBDXHU0RTBEXHU3OEIwXHU1QjU4XHU1MEE4XHU3RUM2XHU4MjgyXHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgQWNjZXNzU3RvcmUge1xyXG4gIC8qKiBcdThCRTVcdTRGMUFcdThCRERcdTczQjBcdTU3MjhcdTgwRkRcdTRFMERcdTgwRkRcdThCRkJcdUZGMDhcdTRFM0JcdTRFQkFcdTc5QzFcdTgwNEFcdTYwNTJcdTRFM0EgdHJ1ZVx1RkYwOVx1MzAwMiAqL1xyXG4gIGNhblJlYWQoY2hhdElkOiBzdHJpbmcpOiBib29sZWFuXHJcbiAgLyoqIFx1OEJFNVx1NEYxQVx1OEJERFx1NzNCMFx1NTcyOFx1ODBGRFx1NEUwRFx1ODBGRFx1NTE5OVx1RkYwOFx1NEUzQlx1NEVCQVx1NzlDMVx1ODA0QVx1NjA1Mlx1NEUzQSB0cnVlXHVGRjA5XHUzMDAyICovXHJcbiAgY2FuV3JpdGUoY2hhdElkOiBzdHJpbmcpOiBib29sZWFuXHJcbiAgLyoqIFx1NjM4OFx1NEU4OFx1OEJGQlx1Njc0M1x1OTY1MFx1RkYxQlx1OEZENFx1NTZERVx1NjYyRlx1NTQyNlx1NzcxRlx1NzY4NFx1NTNEMVx1NzUxRlx1NEU4NiBmYWxzZSBcdTIxOTIgdHJ1ZVx1RkYwOFx1NTZERVx1ODg2NVx1OTYxRlx1NTIxN1x1OTc2MFx1NUI4M1x1ODlFNlx1NTNEMVx1RkYwOVx1MzAwMiAqL1xyXG4gIGdyYW50UmVhZChjaGF0SWQ6IHN0cmluZyk6IHsgY2hhbmdlZDogYm9vbGVhbiB9XHJcbiAgLyoqIFx1NjRBNFx1OTUwMFx1OEJGQlx1Njc0M1x1OTY1MFx1RkYwOFx1NURGMlx1NUI1OFx1NjU3MFx1NjM2RVx1NEZERFx1NzU1OVx1RkYwQ1x1NTNFQVx1NjYyRlx1NTA1Q1x1NkI2Mlx1NjNBNVx1NjUzNlx1NEUwRVx1NkQ4OFx1OEQzOVx1RkYwOVx1MzAwMiAqL1xyXG4gIHJldm9rZVJlYWQoY2hhdElkOiBzdHJpbmcpOiB7IGNoYW5nZWQ6IGJvb2xlYW4gfVxyXG4gIC8qKiBcdTYzODhcdTRFODhcdTUxOTlcdTY3NDNcdTk2NTBcdTMwMDIgKi9cclxuICBncmFudFdyaXRlKGNoYXRJZDogc3RyaW5nKTogeyBjaGFuZ2VkOiBib29sZWFuIH1cclxuICAvKiogXHU2NEE0XHU5NTAwXHU1MTk5XHU2NzQzXHU5NjUwXHVGRjA4XHU3QUNCXHU1MzczXHU3NTFGXHU2NTQ4XHVGRjBDXHU2Mjk1XHU5MDEyXHU1QzQyXHU0RTBCXHU2QjIxXHU2OEMwXHU2N0U1XHU1QzMxXHU2MkQyXHVGRjA5XHUzMDAyICovXHJcbiAgcmV2b2tlV3JpdGUoY2hhdElkOiBzdHJpbmcpOiB7IGNoYW5nZWQ6IGJvb2xlYW4gfVxyXG4gIC8qKiBcdTUyMTdcdTUxRkFcdTYyNDBcdTY3MDlcdTg0M0RcdThGQzdcdTc2RDhcdTc2ODRcdTRGMUFcdThCRERcdTY3NDNcdTk2NTBcdUZGMDhcdTRFMERcdTU0MkJcdTRFM0JcdTRFQkFcdTc5QzFcdTgwNEFcdUZGMDlcdUZGMENcdTYzMDkgY2hhdElkIFx1NjM5Mlx1NUU4Rlx1MzAwMiAqL1xyXG4gIGxpc3QoKTogQXJyYXk8eyBjaGF0SWQ6IHN0cmluZyB9ICYgQ2hhdFBlcm1zPlxyXG4gIC8qKiBcdTRFM0JcdTRFQkFcdTc5QzFcdTgwNEFcdTc2ODRcdTRGMUFcdThCREQgaWRcdUZGMDhcdTVGNjJcdTU5ODIgcHJpdmF0ZToxMDAwMVx1RkYwOVx1RkYxQlx1NkNBMVx1OTE0RFx1NEUzQlx1NEVCQVx1NTNGN1x1NjVGNlx1NEUzQVx1N0E3QVx1NEUzMlx1MzAwMiAqL1xyXG4gIG93bmVyQ2hhdElkKCk6IHN0cmluZ1xyXG59XHJcblxyXG4vKiogXHU1MjFCXHU1RUZBXHU2NzQzXHU5NjUwXHU4ODY4XHU2MjQwXHU5NzAwXHU3Njg0XHU0RjlEXHU4RDU2XHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgQWNjZXNzT3B0aW9ucyB7XHJcbiAgLyoqIFx1NjU3MFx1NjM2RVx1NzZFRVx1NUY1NVx1RkYxQlx1NEUwRFx1NEYyMFx1NTIxOVx1NzUyOCBzdG9yZS50cyBcdTc2ODQgZGF0YURpcigpXHVGRjA4XHU1M0Q3IExVTUFfREFUQV9ESVIgXHU1RjcxXHU1NENEXHVGRjA5XHUzMDAyICovXHJcbiAgZGF0YURpcj86IHN0cmluZ1xyXG4gIC8qKiBcdTRFM0JcdTRFQkEgUVEgXHU1M0Y3XHVGRjA4XHU2NzY1XHU4MUVBXHU5MTREXHU3RjZFXHVGRjA5XHVGRjFCXHU0RTNBXHU3QTdBXHU2NUY2XHU0RTBEXHU1MDVBXHUzMDBDXHU0RTNCXHU0RUJBXHU3OUMxXHU4MDRBXHU2MDUyXHU4QkZCXHU1MTk5XHUzMDBEXHU3N0VEXHU4REVGXHUzMDAyXHJcbiAgICogIFx1NEYyMFx1NTFGRFx1NjU3MFx1NjVGNlx1NkJDRlx1NkIyMVx1NzNCMFx1NTNENlx1RkYwOFx1OTc2Mlx1Njc3Rlx1NjUzOVx1NTNGN1x1NTQwRVx1N0FDQlx1NTM3M1x1NzUxRlx1NjU0OFx1RkYwQ1x1NEUwRSBQb2xpY3kgXHU3MEVEXHU3NTFGXHU2NTQ4XHU1M0UzXHU1Rjg0XHU0RTAwXHU4MUY0XHVGRjA5XHUzMDAyICovXHJcbiAgb3duZXJVaW46IHN0cmluZyB8ICgoKSA9PiBzdHJpbmcpXHJcbiAgLyoqIFx1NTNENlx1NUY1M1x1NTI0RFx1NjVGNlx1NTIzQlx1RkYwQ1x1OUVEOFx1OEJBNCBEYXRlLm5vd1x1RkYxQlx1NkQ0Qlx1OEJENVx1NkNFOFx1NTE2NVx1NTA0N1x1NjVGNlx1OTQ5Rlx1MzAwMiAqL1xyXG4gIG5vdz86ICgpID0+IG51bWJlclxyXG4gIC8qKiBcdTY1RTVcdTVGRDdcdTUxRkFcdTUzRTNcdUZGMUJhY2Nlc3MuanNvbiBcdTU3NEZcdTYzODlcdTY1RjZcdTU3MjhcdThGRDlcdTkxQ0NcdTU0NEFcdThCNjZcdTMwMDIgKi9cclxuICBsb2c/OiBMb2dTaW5rXHJcbn1cclxuXHJcbi8qKiBcdTY1ODdcdTRFRjZcdTU0MERcdUZGMUFcdTY3NDNcdTk2NTBcdTg0M0RcdTU3MjhcdTY1NzBcdTYzNkVcdTc2RUVcdTVGNTVcdTRFMEJcdTc2ODQgYWNjZXNzLmpzb25cdTMwMDIgKi9cclxuY29uc3QgQUNDRVNTX0ZJTEUgPSAnYWNjZXNzLmpzb24nXHJcblxyXG4vKiogXHU2NTg3XHU0RUY2XHU1MTg1XHU1QkI5XHU1RjYyXHU3MkI2XHVGRjFBXHU1M0VBXHU2NzA5IGNoYXRzIFx1NEUwMFx1NUM0Mlx1RkYwQ2lkIFx1NUY2Mlx1NTk4MiAnZ3JvdXA6MTIzJyAvICdwcml2YXRlOjc4OSdcdTMwMDIgKi9cclxuaW50ZXJmYWNlIEFjY2Vzc0ZpbGUge1xyXG4gIGNoYXRzOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPlxyXG59XHJcblxyXG4vKipcclxuICogXHU5MDIwXHU0RTAwXHU0RUZEXHU3QTdBXHU2NzQzXHU5NjUwXHVGRjFBXHU4QkZCXHU1MTk5XHU5MEZEXHU1MTczXHUzMDAxXHU1NkRCXHU0RTJBXHU2NUY2XHU1MjNCXHU5MEZEXHU3QTdBXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NjVCMFx1NzY4NFx1Njc0M1x1OTY1MFx1NUJGOVx1OEM2MVx1RkYwOFx1NkJDRlx1NkIyMVx1OEMwM1x1NzUyOFx1OTBGRFx1NjYyRlx1NjVCMFx1NUI5RVx1NEY4Qlx1RkYwQ1x1OTA3Rlx1NTE0RFx1NTE3MVx1NEVBQlx1NUYxNVx1NzUyOFx1RkYwOVx1MzAwMlxyXG4gKi9cclxuZnVuY3Rpb24gZW1wdHlQZXJtcygpOiBDaGF0UGVybXMge1xyXG4gIHJldHVybiB7XHJcbiAgICByZWFkOiBmYWxzZSxcclxuICAgIHdyaXRlOiBmYWxzZSxcclxuICAgIHJlYWRHcmFudGVkQXQ6IG51bGwsXHJcbiAgICB3cml0ZUdyYW50ZWRBdDogbnVsbCxcclxuICAgIHJldm9rZWRSZWFkQXQ6IG51bGwsXHJcbiAgICByZXZva2VkV3JpdGVBdDogbnVsbCxcclxuICB9XHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTYyOEFcdTY3MkFcdTc3RTVcdTUwM0NcdTY1MzZcdTdBODRcdTYyMTBcdTZCRUJcdTc5RDJcdTY1RjZcdTk1RjRcdTYyMzNcdUZGMDhcdTUzRUFcdThCQTRcdTY3MDlcdTk2NTBcdTY1NzBcdTVCNTdcdUZGMENcdTUxNzZcdTRGNTlcdTVGNTMgbnVsbFx1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gdmFsdWUgXHU2NTg3XHU0RUY2XHU5MUNDXHU4QkZCXHU1MjMwXHU3Njg0XHU1MzlGXHU1OUNCXHU1MDNDXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NTNFRlx1NzUyOFx1NzY4NFx1NjVGNlx1OTVGNFx1NjIzM1x1NjIxNiBudWxsXHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiBhc1RpbWUodmFsdWU6IHVua25vd24pOiBudW1iZXIgfCBudWxsIHtcclxuICByZXR1cm4gdHlwZW9mIHZhbHVlID09PSAnbnVtYmVyJyAmJiBOdW1iZXIuaXNGaW5pdGUodmFsdWUpID8gdmFsdWUgOiBudWxsXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTYyOEFcdTY1ODdcdTRFRjZcdTkxQ0NcdTc2ODRcdTRFMDBcdTY4M0NcdTY1MzZcdTdBODRcdTYyMTAgQ2hhdFBlcm1zXHVGRjBDXHU1QjU3XHU2QkI1XHU3QzdCXHU1NzhCXHU0RTBEXHU1QkY5XHU0RTAwXHU1RjhCXHU2MzA5XHU5RUQ4XHU4QkE0XHU1MDNDXHUzMDAyXHJcbiAqIEBwYXJhbSByYXcgYWNjZXNzLmpzb24gXHU5MUNDXHU1MzU1XHU0RTJBXHU0RjFBXHU4QkREXHU3Njg0XHU1MzlGXHU1OUNCXHU1MDNDXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NjUzNlx1N0E4NFx1NTQwRVx1NzY4NFx1Njc0M1x1OTY1MFx1MzAwMlxyXG4gKi9cclxuZnVuY3Rpb24gbm9ybWFsaXplUGVybXMocmF3OiB1bmtub3duKTogQ2hhdFBlcm1zIHtcclxuICBjb25zdCBzcmMgPSAocmF3ICYmIHR5cGVvZiByYXcgPT09ICdvYmplY3QnID8gcmF3IDoge30pIGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+XHJcbiAgcmV0dXJuIHtcclxuICAgIHJlYWQ6IHNyYy5yZWFkID09PSB0cnVlLFxyXG4gICAgd3JpdGU6IHNyYy53cml0ZSA9PT0gdHJ1ZSxcclxuICAgIHJlYWRHcmFudGVkQXQ6IGFzVGltZShzcmMucmVhZEdyYW50ZWRBdCksXHJcbiAgICB3cml0ZUdyYW50ZWRBdDogYXNUaW1lKHNyYy53cml0ZUdyYW50ZWRBdCksXHJcbiAgICByZXZva2VkUmVhZEF0OiBhc1RpbWUoc3JjLnJldm9rZWRSZWFkQXQpLFxyXG4gICAgcmV2b2tlZFdyaXRlQXQ6IGFzVGltZShzcmMucmV2b2tlZFdyaXRlQXQpLFxyXG4gIH1cclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NTIxQlx1NUVGQVx1Njc0M1x1OTY1MFx1ODg2OFx1RkYxQVx1NTQyRlx1NTJBOFx1NjVGNlx1OEY3RFx1NTE2NSBhY2Nlc3MuanNvbiBcdTVFRkFcdTUxODVcdTVCNThcdTcwRURcdTg4NjhcdUZGMENcdTRFNEJcdTU0MEVcdTZCQ0ZcdTZCMjFcdTUzRDhcdTY2RjRcdTUyMzdcdTcwRURcdTg4NjggKyBcdTUzOUZcdTVCNTBcdTg0M0RcdTc2RDhcdTMwMDJcclxuICogQHBhcmFtIG9wdGlvbnMgXHU4OUMxIEFjY2Vzc09wdGlvbnNcdTMwMDJcclxuICogQHJldHVybnMgXHU2NzQzXHU5NjUwXHU1MUZBXHU1M0UzXHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gY3JlYXRlQWNjZXNzU3RvcmUob3B0aW9uczogQWNjZXNzT3B0aW9ucyk6IEFjY2Vzc1N0b3JlIHtcclxuICBjb25zdCBmaWxlID0gam9pbihvcHRpb25zLmRhdGFEaXIgPz8gbHVtYURhdGFEaXIoKSwgQUNDRVNTX0ZJTEUpXHJcbiAgY29uc3Qgbm93ID0gb3B0aW9ucy5ub3cgPz8gRGF0ZS5ub3dcclxuICBjb25zdCBsb2cgPSBvcHRpb25zLmxvZ1xyXG5cclxuICAvKipcclxuICAgKiBcdTczQjBcdTUzRDZcdTRFM0JcdTRFQkFcdTc5QzFcdTgwNEFcdTc2ODRcdTRGMUFcdThCREQgaWRcdUZGMDhcdTkxNERcdTdGNkVcdTY1MzlcdTUzRjdcdTU0MEVcdTdBQ0JcdTUzNzNcdThEREZcdTk2OEZcdUZGMENcdTRFMERcdTdGMTNcdTVCNThcdUZGMDlcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTVGNjJcdTU5ODIgcHJpdmF0ZToxMDAwMVx1RkYxQlx1NkNBMVx1OTE0RFx1NEUzQlx1NEVCQVx1NTNGN1x1NjVGNlx1NEUzQVx1N0E3QVx1NEUzMlx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIGN1cnJlbnRPd25lcklkKCk6IHN0cmluZyB7XHJcbiAgICBjb25zdCB1aW4gPSB0eXBlb2Ygb3B0aW9ucy5vd25lclVpbiA9PT0gJ2Z1bmN0aW9uJyA/IG9wdGlvbnMub3duZXJVaW4oKSA6IG9wdGlvbnMub3duZXJVaW5cclxuICAgIHJldHVybiB1aW4gPyBgcHJpdmF0ZToke3Vpbn1gIDogJydcclxuICB9XHJcblxyXG4gIC8qKiBcdTUxODVcdTVCNThcdTcwRURcdTg4NjhcdUZGMUFcdTRFOEJcdTRFRjZcdTUxNjVcdTUzRTNcdTZCQ0ZcdTY3NjFcdTZEODhcdTYwNkZcdTkwRkRcdTg5ODFcdTY3RTVcdUZGMENcdTYyNDBcdTRFRTVcdTUzRUFcdTY3RTVcdThGRDlcdTkxQ0NcdTMwMDFcdTRFMERcdTY3RTVcdTc4QzFcdTc2RDhcdTMwMDIgKi9cclxuICBjb25zdCB0YWJsZSA9IG5ldyBNYXA8c3RyaW5nLCBDaGF0UGVybXM+KClcclxuXHJcbiAgLyoqIHJlYWRKc29uIFx1NzY4NCBmYWxsYmFjayBcdTc1MjhcdTRFMDBcdTRFMkFcdTU2RkFcdTVCOUFcdTVCRjlcdThDNjFcdUZGMENcdTk3NjBcdTVGMTVcdTc1MjhcdTc2RjhcdTdCNDlcdTUyMjRcdTY1QURcdTMwMENcdTY1ODdcdTRFRjZcdTU3MjhcdTRGNDZcdThCRkJcdTRFMERcdTUxRkFcdTY3NjVcdTMwMERcdTMwMDIgKi9cclxuICBjb25zdCBmYWxsYmFjazogQWNjZXNzRmlsZSA9IHsgY2hhdHM6IHt9IH1cclxuICBjb25zdCByYXcgPSByZWFkSnNvbjxBY2Nlc3NGaWxlPihmaWxlLCBmYWxsYmFjaylcclxuICBpZiAocmF3ID09PSBmYWxsYmFjayAmJiBleGlzdHNTeW5jKGZpbGUpKSB7XHJcbiAgICBsb2c/Lndhcm4oYGFjY2Vzcy5qc29uIFx1OEJGQlx1NTNENlx1NTkzMVx1OEQyNVx1RkYwQ1x1NURGMlx1NjMwOVx1MzAwQ1x1NTE2OFx1OTBFOFx1NjcyQVx1NjM4OFx1Njc0M1x1MzAwRFx1NTkwNFx1NzQwNlx1RkYxQSR7ZmlsZX1gKVxyXG4gIH1cclxuICBjb25zdCBjaGF0cyA9IHJhdyAmJiB0eXBlb2YgcmF3LmNoYXRzID09PSAnb2JqZWN0JyAmJiByYXcuY2hhdHMgIT09IG51bGwgPyByYXcuY2hhdHMgOiB7fVxyXG4gIGZvciAoY29uc3QgW2NoYXRJZCwgdmFsdWVdIG9mIE9iamVjdC5lbnRyaWVzKGNoYXRzKSkgdGFibGUuc2V0KGNoYXRJZCwgbm9ybWFsaXplUGVybXModmFsdWUpKVxyXG5cclxuICAvKipcclxuICAgKiBcdTUyMjRcdTY1QURcdTY2MkZcdTRFMERcdTY2MkZcdTRFM0JcdTRFQkFcdTc5QzFcdTgwNEFcdUZGMDhcdTYwNTJcdThCRkJcdTUxOTlcdTMwMDFcdTRFMERcdTUzRUZcdTUxNzNcdTc2ODRcdTkwQTNcdTRFMDBcdTY4M0NcdUZGMDlcdTMwMDJcclxuICAgKiBAcGFyYW0gY2hhdElkIFx1NEYxQVx1OEJERCBpZFx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjYyRlx1NEUzQlx1NEVCQVx1NzlDMVx1ODA0QVx1OEZENFx1NTZERSB0cnVlXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gaXNPd25lcihjaGF0SWQ6IHN0cmluZyk6IGJvb2xlYW4ge1xyXG4gICAgY29uc3Qgb3duZXJJZCA9IGN1cnJlbnRPd25lcklkKClcclxuICAgIHJldHVybiBvd25lcklkICE9PSAnJyAmJiBjaGF0SWQgPT09IG93bmVySWRcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NTNENlx1NEUwMFx1NjgzQ1x1Njc0M1x1OTY1MFx1RkYwQ1x1NkNBMVx1NjcwOVx1NUMzMVx1NjMwOVx1N0E3QVx1Njc0M1x1OTY1MFx1NUVGQVx1NEUwMFx1NjgzQ1x1RkYwOFx1OEMwM1x1NzUyOFx1NjVCOVx1OTY4Rlx1NTQwRVx1NjUzOVx1NUI1N1x1NkJCNVx1RkYwOVx1MzAwMlxyXG4gICAqIEBwYXJhbSBjaGF0SWQgXHU0RjFBXHU4QkREIGlkXHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU3MEVEXHU4ODY4XHU5MUNDXHU3Njg0XHU2NzQzXHU5NjUwXHU1QkY5XHU4QzYxXHVGRjA4XHU1M0VGXHU3NkY0XHU2M0E1XHU2NTM5XHVGRjA5XHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gZW5zdXJlKGNoYXRJZDogc3RyaW5nKTogQ2hhdFBlcm1zIHtcclxuICAgIGNvbnN0IGV4aXN0aW5nID0gdGFibGUuZ2V0KGNoYXRJZClcclxuICAgIGlmIChleGlzdGluZyAhPT0gdW5kZWZpbmVkKSByZXR1cm4gZXhpc3RpbmdcclxuICAgIGNvbnN0IGZyZXNoID0gZW1wdHlQZXJtcygpXHJcbiAgICB0YWJsZS5zZXQoY2hhdElkLCBmcmVzaClcclxuICAgIHJldHVybiBmcmVzaFxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU2MjhBXHU3MEVEXHU4ODY4XHU2NTc0XHU0RjUzXHU1MTk5XHU2MjEwIGFjY2Vzcy5qc29uXHVGRjA4XHU1MzlGXHU1QjUwXHU1MTk5XHVGRjFBXHU1MTQ4XHU0RTM0XHU2NUY2XHU2NTg3XHU0RUY2XHU1MThEXHU2NTM5XHU1NDBEXHVGRjA5XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gcGVyc2lzdCgpOiB2b2lkIHtcclxuICAgIGNvbnN0IG91dDogUmVjb3JkPHN0cmluZywgQ2hhdFBlcm1zPiA9IHt9XHJcbiAgICBmb3IgKGNvbnN0IFtjaGF0SWQsIHBlcm1zXSBvZiB0YWJsZSkgb3V0W2NoYXRJZF0gPSBwZXJtc1xyXG4gICAgd3JpdGVKc29uKGZpbGUsIHsgY2hhdHM6IG91dCB9KVxyXG4gIH1cclxuXHJcbiAgcmV0dXJuIHtcclxuICAgIGNhblJlYWQoY2hhdElkOiBzdHJpbmcpOiBib29sZWFuIHtcclxuICAgICAgaWYgKGlzT3duZXIoY2hhdElkKSkgcmV0dXJuIHRydWVcclxuICAgICAgcmV0dXJuIHRhYmxlLmdldChjaGF0SWQpPy5yZWFkID09PSB0cnVlXHJcbiAgICB9LFxyXG5cclxuICAgIGNhbldyaXRlKGNoYXRJZDogc3RyaW5nKTogYm9vbGVhbiB7XHJcbiAgICAgIGlmIChpc093bmVyKGNoYXRJZCkpIHJldHVybiB0cnVlXHJcbiAgICAgIHJldHVybiB0YWJsZS5nZXQoY2hhdElkKT8ud3JpdGUgPT09IHRydWVcclxuICAgIH0sXHJcblxyXG4gICAgZ3JhbnRSZWFkKGNoYXRJZDogc3RyaW5nKTogeyBjaGFuZ2VkOiBib29sZWFuIH0ge1xyXG4gICAgICBpZiAoaXNPd25lcihjaGF0SWQpIHx8IHRhYmxlLmdldChjaGF0SWQpPy5yZWFkID09PSB0cnVlKSByZXR1cm4geyBjaGFuZ2VkOiBmYWxzZSB9XHJcbiAgICAgIGNvbnN0IHBlcm1zID0gZW5zdXJlKGNoYXRJZClcclxuICAgICAgcGVybXMucmVhZCA9IHRydWVcclxuICAgICAgcGVybXMucmVhZEdyYW50ZWRBdCA9IG5vdygpXHJcbiAgICAgIHBlcm1zLnJldm9rZWRSZWFkQXQgPSBudWxsXHJcbiAgICAgIHBlcnNpc3QoKVxyXG4gICAgICByZXR1cm4geyBjaGFuZ2VkOiB0cnVlIH1cclxuICAgIH0sXHJcblxyXG4gICAgcmV2b2tlUmVhZChjaGF0SWQ6IHN0cmluZyk6IHsgY2hhbmdlZDogYm9vbGVhbiB9IHtcclxuICAgICAgY29uc3QgcGVybXMgPSB0YWJsZS5nZXQoY2hhdElkKVxyXG4gICAgICBpZiAoaXNPd25lcihjaGF0SWQpIHx8IHBlcm1zPy5yZWFkICE9PSB0cnVlKSByZXR1cm4geyBjaGFuZ2VkOiBmYWxzZSB9XHJcbiAgICAgIHBlcm1zLnJlYWQgPSBmYWxzZVxyXG4gICAgICBwZXJtcy5yZXZva2VkUmVhZEF0ID0gbm93KClcclxuICAgICAgcGVyc2lzdCgpXHJcbiAgICAgIHJldHVybiB7IGNoYW5nZWQ6IHRydWUgfVxyXG4gICAgfSxcclxuXHJcbiAgICBncmFudFdyaXRlKGNoYXRJZDogc3RyaW5nKTogeyBjaGFuZ2VkOiBib29sZWFuIH0ge1xyXG4gICAgICBpZiAoaXNPd25lcihjaGF0SWQpIHx8IHRhYmxlLmdldChjaGF0SWQpPy53cml0ZSA9PT0gdHJ1ZSkgcmV0dXJuIHsgY2hhbmdlZDogZmFsc2UgfVxyXG4gICAgICBjb25zdCBwZXJtcyA9IGVuc3VyZShjaGF0SWQpXHJcbiAgICAgIHBlcm1zLndyaXRlID0gdHJ1ZVxyXG4gICAgICBwZXJtcy53cml0ZUdyYW50ZWRBdCA9IG5vdygpXHJcbiAgICAgIHBlcm1zLnJldm9rZWRXcml0ZUF0ID0gbnVsbFxyXG4gICAgICBwZXJzaXN0KClcclxuICAgICAgcmV0dXJuIHsgY2hhbmdlZDogdHJ1ZSB9XHJcbiAgICB9LFxyXG5cclxuICAgIHJldm9rZVdyaXRlKGNoYXRJZDogc3RyaW5nKTogeyBjaGFuZ2VkOiBib29sZWFuIH0ge1xyXG4gICAgICBjb25zdCBwZXJtcyA9IHRhYmxlLmdldChjaGF0SWQpXHJcbiAgICAgIGlmIChpc093bmVyKGNoYXRJZCkgfHwgcGVybXM/LndyaXRlICE9PSB0cnVlKSByZXR1cm4geyBjaGFuZ2VkOiBmYWxzZSB9XHJcbiAgICAgIHBlcm1zLndyaXRlID0gZmFsc2VcclxuICAgICAgcGVybXMucmV2b2tlZFdyaXRlQXQgPSBub3coKVxyXG4gICAgICBwZXJzaXN0KClcclxuICAgICAgcmV0dXJuIHsgY2hhbmdlZDogdHJ1ZSB9XHJcbiAgICB9LFxyXG5cclxuICAgIGxpc3QoKTogQXJyYXk8eyBjaGF0SWQ6IHN0cmluZyB9ICYgQ2hhdFBlcm1zPiB7XHJcbiAgICAgIGNvbnN0IG93bmVySWQgPSBjdXJyZW50T3duZXJJZCgpXHJcbiAgICAgIHJldHVybiBbLi4udGFibGUuZW50cmllcygpXVxyXG4gICAgICAgIC5maWx0ZXIoKFtjaGF0SWRdKSA9PiBjaGF0SWQgIT09IG93bmVySWQpXHJcbiAgICAgICAgLm1hcCgoW2NoYXRJZCwgcGVybXNdKSA9PiAoeyBjaGF0SWQsIC4uLnBlcm1zIH0pKVxyXG4gICAgICAgIC5zb3J0KChhLCBiKSA9PiAoYS5jaGF0SWQgPCBiLmNoYXRJZCA/IC0xIDogYS5jaGF0SWQgPiBiLmNoYXRJZCA/IDEgOiAwKSlcclxuICAgIH0sXHJcblxyXG4gICAgb3duZXJDaGF0SWQoKTogc3RyaW5nIHtcclxuICAgICAgcmV0dXJuIGN1cnJlbnRPd25lcklkKClcclxuICAgIH0sXHJcbiAgfVxyXG59XHJcbiIsICIvLyBMdW1hIFx1MDBCNyBcdTY1NEZcdTYxMUZcdTUyQThcdTRGNUNcdTc1NTlcdTc1RDVcdUZGMDhcdTY3MkNcdTVDNDJcdTRFMERcdTRGOURcdThENTYgRFNIIC8gT25lQm90XHVGRjA5XHJcbi8vXHJcbi8vIFx1NTNFQVx1OEJCMFx1MzAwQ1x1NTIyMFx1NEU4Nlx1NEVDMFx1NEU0OFx1NEUxQ1x1ODk3Rlx1MzAwRFx1OEZEOVx1N0M3Qlx1NEUwRFx1NTNFRlx1NjA2Mlx1NTkwRFx1NzY4NFx1NTJBOFx1NEY1Q1x1RkYwQ1x1ODQzRFx1NTcyOCA8ZGF0YURpcj4vYXVkaXQuanNvbmxcdUZGMUFcclxuLy8gICAtIFx1NEUwMFx1NkIyMVx1NTJBOFx1NEY1Q1x1NEUwMFx1ODg0QyBKU09OXHVGRjBDYXBwZW5kLW9ubHlcdUZGMENcdTRFMERcdTUwNUFcdThGNkVcdThGNkNcdUZGMUJcclxuLy8gICAtIFx1NTE5OVx1NTE2NVx1NTI0RFx1N0VERlx1NEUwMFx1OEZDNyByZWRhY3RcdUZGMENcdTkwN0ZcdTUxNERcdTUyQThcdTRGNUNcdTYzQ0ZcdThGRjBcdTkxQ0NcdTZERjdcdThGREIgdG9rZW4gLyBcdTVCQzZcdTc4MDFcdUZGMUJcclxuLy8gICAtIFx1NTI0RFx1N0FFRlx1NEU4Q1x1NkIyMVx1Nzg2RVx1OEJBNFx1NTNFQVx1NjYyRlx1NEY1M1x1OUE4Q1x1RkYwQ1x1NTQwRVx1N0FFRlx1NzU1OVx1NzVENVx1NjYyRlx1NUU5NVx1N0VCRlx1RkYxQVx1NzZGNFx1NjNBNVx1OEMwMyBBUEkgXHU0RTVGXHU0RjFBXHU3NTU5XHU0RTAwXHU2NzYxXHUzMDAyXHJcblxyXG5pbXBvcnQgeyBhcHBlbmRGaWxlU3luYywgbWtkaXJTeW5jLCByZWFkRmlsZVN5bmMgfSBmcm9tICdub2RlOmZzJ1xyXG5pbXBvcnQgeyBqb2luIH0gZnJvbSAnbm9kZTpwYXRoJ1xyXG5cclxuaW1wb3J0IHR5cGUgeyBMb2dTaW5rIH0gZnJvbSAnLi4vY29yZS9sb2dnZXIuanMnXHJcbmltcG9ydCB7IHJlZGFjdCB9IGZyb20gJy4uL2NvcmUvcmVkYWN0LmpzJ1xyXG5cclxuLyoqIFx1NzU1OVx1NzVENVx1NzY4NFx1NTJBOFx1NEY1Q1x1N0M3Qlx1NTc4Qlx1RkYwOFx1NUMwNlx1Njc2NVx1NjcwOVx1NjVCMFx1NzY4NFx1NEUwRFx1NTNFRlx1NjA2Mlx1NTkwRFx1NTJBOFx1NEY1Q1x1NUMzMVx1NUY4MFx1OEZEOVx1OTFDQ1x1NTJBMFx1RkYwOVx1MzAwMiAqL1xyXG5leHBvcnQgdHlwZSBBdWRpdEFjdGlvbiA9ICdmZWVkLnJlbW92ZSdcclxuXHJcbi8qKiBcdTRFMDBcdTY3NjFcdTc1NTlcdTc1RDVcdThCQjBcdTVGNTVcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBBdWRpdEVudHJ5IHtcclxuICAvKiogXHU1MkE4XHU0RjVDXHU1M0QxXHU3NTFGXHU3Njg0XHU2NUY2XHU1MjNCXHVGRjA4bXNcdUZGMDlcdTMwMDIgKi9cclxuICBhdDogbnVtYmVyXHJcbiAgLyoqIFx1NTJBOFx1NEY1Q1x1N0M3Qlx1NTc4Qlx1MzAwMiAqL1xyXG4gIGFjdGlvbjogQXVkaXRBY3Rpb25cclxuICAvKiogXHU2RDg5XHU1M0NBXHU3Njg0XHU0RjFBXHU4QkREIGlkXHUzMDAyICovXHJcbiAgY2hhdElkOiBzdHJpbmdcclxuICAvKiogXHU2NzJDXHU2QjIxXHU1MjIwXHU2Mzg5XHU3Njg0XHU2RDg4XHU2MDZGXHU2NzYxXHU2NTcwXHUzMDAyICovXHJcbiAgcmVtb3ZlZDogbnVtYmVyXHJcbiAgLyoqIFx1NkUzOFx1NjgwN1x1NjYyRlx1NTQyNlx1NEUwMFx1NUU3Nlx1NTIyMFx1OTY2NFx1MzAwMiAqL1xyXG4gIGN1cnNvcnM/OiBib29sZWFuXHJcbiAgLyoqIFx1NEUwMFx1NUU3Nlx1NTIyMFx1OTY2NFx1NzY4NFx1N0YzQVx1NTNFM1x1Njc2MVx1NjU3MFx1MzAwMiAqL1xyXG4gIGdhcHM/OiBudW1iZXJcclxuICAvKiogXHU4OUU2XHU1M0QxXHU2NzY1XHU2RTkwXHVGRjFBYXBpID0gXHU5NzYyXHU2NzdGXHU2M0E1XHU1M0UzXHU3NkY0XHU2M0E1XHU4QzAzXHU3NTI4XHUzMDAyICovXHJcbiAgdmlhPzogc3RyaW5nXHJcbn1cclxuXHJcbi8qKiBcdTc1NTlcdTc1RDVcdTUxRkFcdTUzRTNcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBBdWRpdFN0b3JlIHtcclxuICAvKiogXHU4RkZEXHU1MkEwXHU0RTAwXHU2NzYxXHU3NTU5XHU3NUQ1XHU1RTc2XHU4NDNEXHU3NkQ4XHVGRjA4XHU1OTMxXHU4RDI1XHU1M0VBXHU1NDRBXHU4QjY2XHVGRjBDXHU0RTBEXHU1RjcxXHU1NENEXHU0RTNCXHU2RDQxXHU3QTBCXHVGRjA5XHUzMDAyICovXHJcbiAgcmVjb3JkKGVudHJ5OiBPbWl0PEF1ZGl0RW50cnksICdhdCc+KTogdm9pZFxyXG4gIC8qKiBcdThCRkJcdTY3MDBcdThGRDEgbGltaXQgXHU2NzYxXHVGRjA4XHU2NUIwXHU3Njg0XHU1NzI4XHU1NDBFXHVGRjA5XHVGRjBDXHU0RjlCXHU2RDRCXHU4QkQ1XHU0RTBFXHU2MzkyXHU5NjlDXHUzMDAyICovXHJcbiAgbGlzdChsaW1pdD86IG51bWJlcik6IEF1ZGl0RW50cnlbXVxyXG59XHJcblxyXG4vKiogXHU2MjUzXHU1RjAwXHU3NTU5XHU3NUQ1XHU1QjU4XHU1MEE4XHU5NzAwXHU4OTgxXHU3Njg0XHU0RjlEXHU4RDU2XHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgQXVkaXRPcHRpb25zIHtcclxuICAvKiogXHU2M0QyXHU0RUY2XHU2NTcwXHU2MzZFXHU2ODM5XHU3NkVFXHU1RjU1XHVGRjFCXHU2NTg3XHU0RUY2XHU4NDNEXHU1NzI4IDxkYXRhRGlyPi9hdWRpdC5qc29ubFx1MzAwMiAqL1xyXG4gIGRhdGFEaXI6IHN0cmluZ1xyXG4gIC8qKiBcdTUzRDZcdTVGNTNcdTUyNERcdTY1RjZcdTUyM0JcdUZGMENcdTlFRDhcdThCQTQgRGF0ZS5ub3dcdUZGMUJcdTZENEJcdThCRDVcdTZDRThcdTUxNjVcdTUwNDdcdTY1RjZcdTk0OUZcdTMwMDIgKi9cclxuICBub3c/OiAoKSA9PiBudW1iZXJcclxuICAvKiogXHU2NUU1XHU1RkQ3XHU1MUZBXHU1M0UzXHVGRjFBXHU1MTk5XHU1OTMxXHU4RDI1XHU2NUY2XHU1NDRBXHU4QjY2XHUzMDAyICovXHJcbiAgbG9nPzogTG9nU2lua1xyXG59XHJcblxyXG4vKipcclxuICogXHU2MjUzXHU1RjAwXHU3NTU5XHU3NUQ1XHU1QjU4XHU1MEE4XHUzMDAyXHJcbiAqIEBwYXJhbSBvcHRpb25zIFx1ODlDMSBBdWRpdE9wdGlvbnNcdTMwMDJcclxuICogQHJldHVybnMgXHU3NTU5XHU3NUQ1XHU1MUZBXHU1M0UzXHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gY3JlYXRlQXVkaXQob3B0aW9uczogQXVkaXRPcHRpb25zKTogQXVkaXRTdG9yZSB7XHJcbiAgY29uc3Qgbm93ID0gb3B0aW9ucy5ub3cgPz8gRGF0ZS5ub3dcclxuICBjb25zdCBsb2cgPSBvcHRpb25zLmxvZ1xyXG4gIGNvbnN0IGZpbGUgPSBqb2luKG9wdGlvbnMuZGF0YURpciwgJ2F1ZGl0Lmpzb25sJylcclxuXHJcbiAgLyoqXHJcbiAgICogXHU2MjhBXHU0RTAwXHU2NzYxXHU4QkIwXHU1RjU1XHU1RThGXHU1MjE3XHU1MzE2XHU2MjEwXHU0RTAwXHU4ODRDXHVGRjA4XHU1MTQ4XHU4MTMxXHU2NTRGXHU1MThEXHU4NDNEXHU3NkQ4XHVGRjA5XHUzMDAyXHJcbiAgICogQHBhcmFtIGVudHJ5IFx1NUI4Q1x1NjU3NFx1OEJCMFx1NUY1NVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NEUwMFx1ODg0QyBKU09OXHVGRjA4XHU0RTBEXHU1NDJCXHU2MzYyXHU4ODRDXHVGRjA5XHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gdG9MaW5lKGVudHJ5OiBBdWRpdEVudHJ5KTogc3RyaW5nIHtcclxuICAgIHJldHVybiByZWRhY3QoSlNPTi5zdHJpbmdpZnkoZW50cnkpKVxyXG4gIH1cclxuXHJcbiAgcmV0dXJuIHtcclxuICAgIHJlY29yZChlbnRyeTogT21pdDxBdWRpdEVudHJ5LCAnYXQnPik6IHZvaWQge1xyXG4gICAgICB0cnkge1xyXG4gICAgICAgIG1rZGlyU3luYyhvcHRpb25zLmRhdGFEaXIsIHsgcmVjdXJzaXZlOiB0cnVlIH0pXHJcbiAgICAgICAgYXBwZW5kRmlsZVN5bmMoZmlsZSwgYCR7dG9MaW5lKHsgLi4uZW50cnksIGF0OiBub3coKSB9KX1cXG5gLCAndXRmOCcpXHJcbiAgICAgIH0gY2F0Y2ggKGVycm9yKSB7XHJcbiAgICAgICAgbG9nPy53YXJuKGBcdTc1NTlcdTc1RDVcdTUxOTlcdTUxNjVcdTU5MzFcdThEMjVcdUZGMUEke2Vycm9yIGluc3RhbmNlb2YgRXJyb3IgPyBlcnJvci5tZXNzYWdlIDogU3RyaW5nKGVycm9yKX1gKVxyXG4gICAgICB9XHJcbiAgICB9LFxyXG5cclxuICAgIGxpc3QobGltaXQ/OiBudW1iZXIpOiBBdWRpdEVudHJ5W10ge1xyXG4gICAgICBsZXQgdGV4dCA9ICcnXHJcbiAgICAgIHRyeSB7XHJcbiAgICAgICAgdGV4dCA9IHJlYWRGaWxlU3luYyhmaWxlLCAndXRmOCcpXHJcbiAgICAgIH0gY2F0Y2gge1xyXG4gICAgICAgIHJldHVybiBbXVxyXG4gICAgICB9XHJcbiAgICAgIGNvbnN0IG91dDogQXVkaXRFbnRyeVtdID0gW11cclxuICAgICAgZm9yIChjb25zdCBsaW5lIG9mIHRleHQuc3BsaXQoJ1xcbicpKSB7XHJcbiAgICAgICAgaWYgKGxpbmUudHJpbSgpID09PSAnJykgY29udGludWVcclxuICAgICAgICB0cnkge1xyXG4gICAgICAgICAgb3V0LnB1c2goSlNPTi5wYXJzZShsaW5lKSBhcyBBdWRpdEVudHJ5KVxyXG4gICAgICAgIH0gY2F0Y2gge1xyXG4gICAgICAgICAgLy8gXHU1MzRBXHU4ODRDXHU1MTk5XHU1MTY1XHU0RTBEXHU5NjNCXHU1ODVFXHU4QkZCXHU1M0Q2XHVGRjBDXHU4REYzXHU4RkM3XHU1MzczXHU1M0VGXHJcbiAgICAgICAgfVxyXG4gICAgICB9XHJcbiAgICAgIHJldHVybiBsaW1pdCAhPT0gdW5kZWZpbmVkICYmIG91dC5sZW5ndGggPiBsaW1pdCA/IG91dC5zbGljZSgtbGltaXQpIDogb3V0XHJcbiAgICB9LFxyXG4gIH1cclxufVxyXG4iLCAiLy8gTHVtYSBcdTAwQjcgT25lQm90IFx1NTM4Nlx1NTNGMlx1NkQ4OFx1NjA2Rlx1NTJBOFx1NEY1Q1x1NEUwRVx1NUY1Mlx1NEUwMFx1NTMxNlxyXG4vL1xyXG4vLyBcdTY3MkNcdTVDNDJcdTUzRUFcdTUwNUFcdTRFMjRcdTRFRjZcdTRFOEJcdUZGMUFcdThDMDNcdTRFMDBcdTZCMjEgZ2V0X2dyb3VwX21zZ19oaXN0b3J5IC8gZ2V0X2ZyaWVuZF9tc2dfaGlzdG9yeVx1RkYwQ1x1NjI4QVx1NTM5Rlx1NTlDQlx1NkQ4OFx1NjA2Rlx1NUY1Mlx1NEUwMFx1NTMxNlx1NjIxMCBGZWVkUmVjb3JkXHUzMDAyXHJcbi8vIFx1NEUwRFx1NTA1QVx1OTFDRFx1OEJENVx1MzAwMVx1NEUwRFx1NTA1QVx1OTY1MFx1NkQ0MVx1MzAwMVx1NEUwRFx1NTA1QVx1N0I1Nlx1NzU2NVx1MjAxNFx1MjAxNFx1NjM5Mlx1OTYxRlx1NEUwRVx1OTg4NFx1N0I5N1x1NTcyOCBiYWNrZmlsbC50c1x1MzAwMlxyXG4vL1xyXG4vLyBcdTVCOUVcdTY1RjZcdTRFOEJcdTRFRjZcdTRFMEVcdTU2REVcdTg4NjVcdTUxNzFcdTc1MjggdG9GZWVkUmVjb3JkXHVGRjBDXHU0RkREXHU4QkMxXHU0RTI0XHU4RkI5XHU1MTk5XHU1MUZBXHU2NzY1XHU3Njg0XHU1RTQyXHU3QjQ5XHU5NTJFXHU1M0UzXHU1Rjg0XHU0RTAwXHU4MUY0XHVGRjA4XHU4OUMxXHUzMDBBUVFcdTZEODhcdTYwNkZcdTYzQTVcdTY1MzZcdTRFMEVcdTVCNThcdTUwQThcdTY3M0FcdTUyMzZcdTMwMEJcdTAwQTczLjNcdUZGMDlcdTMwMDJcclxuLy8gXHU3RkZCXHU5ODc1XHU1M0MyXHU2NTcwXHU3NTI4IG1lc3NhZ2Vfc2VxXHVGRjA4XHU4QkJFXHU4QkExXHU2NTg3XHU2ODYzXHU2ODA3XHU0RTg2XHUzMDBDXHU1RkM1XHU5ODdCXHU3NzFGXHU2NzNBXHU5QThDXHU4QkMxXHUzMDBEXHVGRjFCXHU3RjUxXHU1MTczXHU0RTBEXHU2NTJGXHU2MzAxXHU2NUY2XHU1M0VBXHU4MEZEXHU1M0Q2XHU2NzAwXHU4RkQxIE4gXHU2NzYxXHU5NzYwIG1pZCBcdTU0N0RcdTRFMkRcdUZGMDlcdTMwMDJcclxuXHJcbmltcG9ydCB0eXBlIHsgRmVlZFJlY29yZCB9IGZyb20gJy4vdHlwZXMuanMnXHJcbmltcG9ydCB7IGNhbGxBY3Rpb24sIGVycm9yRGV0YWlsLCBmYWlsVGV4dCB9IGZyb20gJy4uL29uZWJvdC9hY3Rpb24uanMnXHJcbmltcG9ydCB0eXBlIHsgT25lQm90RW5kcG9pbnQgfSBmcm9tICcuLi9vbmVib3QvdHlwZXMuanMnXHJcblxyXG4vKiogXHU3RjUxXHU1MTczXHU4RkQ0XHU1NkRFXHU3Njg0XHU0RTAwXHU2NzYxXHU1Mzg2XHU1M0YyXHU2RDg4XHU2MDZGXHVGRjFBT25lQm90IHYxMSBcdTZEODhcdTYwNkZcdTRFOEJcdTRFRjZcdTUzQkJcdTYzODlcdTYzQThcdTkwMDFcdTU5MTZcdTU4RjNcdTU0MEVcdTc2ODRcdTVGNjJcdTcyQjZcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBIaXN0b3J5TXNnIHtcclxuICAvKiogUVEgXHU2RDg4XHU2MDZGIGlkXHVGRjBDXHU1RTQyXHU3QjQ5XHU0RTNCXHU5NTJFXHU5OTk2XHU5MDA5XHUzMDAyICovXHJcbiAgbWVzc2FnZV9pZD86IG51bWJlciB8IHN0cmluZ1xyXG4gIC8qKiBTbm93THVtYSBcdTUzRTZcdTdFRDlcdTc2ODRcdTc3MUZcdTVCOUVcdTZEODhcdTYwNkYgaWRcdUZGMENtZXNzYWdlX2lkIFx1N0YzQVx1NTkzMVx1NjVGNlx1NTE1Q1x1NUU5NVx1MzAwMiAqL1xyXG4gIHJlYWxfaWQ/OiBudW1iZXIgfCBzdHJpbmdcclxuICAvKiogT25lQm90IG1lc3NhZ2Vfc2VxXHVGRjBDXHU3RkZCXHU5ODc1XHU5NTFBXHU3MEI5XHUzMDAyICovXHJcbiAgbWVzc2FnZV9zZXE/OiBudW1iZXIgfCBzdHJpbmdcclxuICAvKiogXHU3OUQyXHU3RUE3XHU2NUY2XHU5NUY0XHU2MjMzXHVGRjA4XHU0RTJBXHU1MjJCXHU1QjlFXHU3M0IwXHU3RUQ5XHU2QkVCXHU3OUQyXHVGRjBDdG9GZWVkUmVjb3JkIFx1NEYxQVx1NTIyNFx1NjVBRFx1RkYwOVx1MzAwMiAqL1xyXG4gIHRpbWU/OiBudW1iZXJcclxuICAvKiogZ3JvdXAgLyBwcml2YXRlXHVGRjBDXHU1Mzg2XHU1M0YyXHU2M0E1XHU1M0UzXHU5MUNDXHU1M0VGXHU4MEZEXHU0RTBEXHU3RUQ5XHVGRjBDXHU2MzA5XHU4QkY3XHU2QzQyXHU3Njg0XHU0RjFBXHU4QkREXHU3QzdCXHU1NzhCXHU4OTg2XHU3NkQ2XHUzMDAyICovXHJcbiAgbWVzc2FnZV90eXBlPzogc3RyaW5nXHJcbiAgLyoqIFx1NTNEMVx1OTAwMVx1ODAwNSBRUSBcdTUzRjdcdUZGMDhzZW5kZXIgXHU5MUNDXHU0RTVGXHU1M0VGXHU4MEZEXHU2NzA5XHVGRjA5XHUzMDAyICovXHJcbiAgdXNlcl9pZD86IG51bWJlciB8IHN0cmluZ1xyXG4gIC8qKiBcdTdGQTRcdTUzRjdcdUZGMENcdTc5QzFcdTgwNEFcdTZDQTFcdTY3MDlcdTMwMDIgKi9cclxuICBncm91cF9pZD86IG51bWJlciB8IHN0cmluZ1xyXG4gIC8qKiBcdTZEODhcdTYwNkZcdTZCQjVcdTY1NzBcdTdFQzRcdUZGMENcdTYyMTZcdTVCNTdcdTdCMjZcdTRFMzJcdTVGNjJcdTVGMEZcdTc2ODQgQ1EgXHU3ODAxXHUzMDAyICovXHJcbiAgbWVzc2FnZT86IHVua25vd25cclxuICAvKiogXHU1MzlGXHU1OUNCIENRIFx1NzgwMVx1NjU4N1x1NjcyQ1x1RkYwQ21lc3NhZ2UgXHU3RjNBXHU1OTMxXHU2NUY2XHU1MTVDXHU1RTk1XHUzMDAyICovXHJcbiAgcmF3X21lc3NhZ2U/OiBzdHJpbmdcclxuICAvKiogXHU1M0QxXHU5MDAxXHU4MDA1XHU0RkUxXHU2MDZGXHUzMDAyICovXHJcbiAgc2VuZGVyPzoge1xyXG4gICAgdXNlcl9pZD86IG51bWJlciB8IHN0cmluZ1xyXG4gICAgbmlja25hbWU/OiBzdHJpbmdcclxuICAgIGNhcmQ/OiBzdHJpbmdcclxuICAgIHJvbGU/OiBzdHJpbmdcclxuICB9XHJcbn1cclxuXHJcbi8qKiBcdTYyQzlcdTUzODZcdTUzRjJcdTY1RjZcdTc2ODRcdTUzRUZcdTkwMDlcdTUzQzJcdTY1NzBcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBIaXN0b3J5T3B0aW9ucyB7XHJcbiAgLyoqIFx1N0ZGQlx1OTg3NVx1OTUxQVx1NzBCOVx1RkYxQVx1NEVDRVx1OEZEOVx1NEUyQSBzZXEgXHU1RjgwXHU1NkRFXHU1M0Q2XHVGRjFCXHU0RTBEXHU0RjIwID0gXHU1M0Q2XHU2NzAwXHU4RkQxXHU0RTAwXHU5ODc1XHUzMDAyICovXHJcbiAgc2VxPzogbnVtYmVyXHJcbiAgLyoqIFx1NTM1NVx1OTg3NVx1Njc2MVx1NjU3MFx1RkYwQ1x1OUVEOFx1OEJBNCA1MFx1MzAwMiAqL1xyXG4gIGNvdW50PzogbnVtYmVyXHJcbiAgLyoqIFx1OEQ4NVx1NjVGNlx1RkYwOFx1NkJFQlx1NzlEMlx1RkYwOVx1RkYwQ1x1OUVEOFx1OEJBNCA4IFx1NzlEMlx1MzAwMiAqL1xyXG4gIHRpbWVvdXRNcz86IG51bWJlclxyXG59XHJcblxyXG4vKiogXHU1RjUyXHU0RTAwXHU1MzE2XHU0RTAwXHU2NzYxXHU2RDg4XHU2MDZGXHU2NUY2XHU3NTI4XHU1MjMwXHU3Njg0XHU1OTE2XHU5MEU4XHU0RkUxXHU2MDZGXHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgTm9ybWFsaXplT3B0aW9ucyB7XHJcbiAgLyoqIFx1NjczQVx1NTY2OFx1NEVCQSBRUSBcdTUzRjdcdUZGMUFcdTc1MjhcdTY3NjVcdTUyMjRcdTVCOUEgYXRCb3RcdUZGMENcdTRFNUZcdTc1MjhcdTY3NjVcdTUzQkJcdTYzODlcdTVCRjlcdTY3M0FcdTU2NjhcdTRFQkFcdTgxRUFcdTVERjFcdTc2ODQgQCBcdTY1ODdcdTY3MkNcdTMwMDIgKi9cclxuICBzZWxmVWluPzogc3RyaW5nXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTYyOEFcdTY3MkFcdTc3RTVcdTUwM0NcdTY1MzZcdTdBODRcdTYyMTBcdTY3MDlcdTk2NTBcdTY1NzBcdTVCNTdcdUZGMENcdTk3NUVcdTY1NzBcdTVCNTdcdThGRDRcdTU2REUgbnVsbFx1MzAwMlxyXG4gKiBAcGFyYW0gdmFsdWUgXHU1MzlGXHU1OUNCXHU1MDNDXHVGRjA4XHU1M0VGXHU4MEZEXHU2NjJGXHU2NTcwXHU1QjU3XHU1QjU3XHU3QjI2XHU0RTMyXHVGRjA5XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NjU3MFx1NUI1N1x1NjIxNiBudWxsXHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiBudW1iZXJPck51bGwodmFsdWU6IHVua25vd24pOiBudW1iZXIgfCBudWxsIHtcclxuICBjb25zdCBwYXJzZWQgPVxyXG4gICAgdHlwZW9mIHZhbHVlID09PSAnbnVtYmVyJyA/IHZhbHVlIDogdHlwZW9mIHZhbHVlID09PSAnc3RyaW5nJyAmJiB2YWx1ZS50cmltKCkgIT09ICcnID8gTnVtYmVyKHZhbHVlKSA6IE51bWJlci5OYU5cclxuICByZXR1cm4gTnVtYmVyLmlzRmluaXRlKHBhcnNlZCkgPyBwYXJzZWQgOiBudWxsXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTYyOEFcdTc5RDJcdTdFQTcgLyBcdTZCRUJcdTc5RDJcdTdFQTdcdTY1RjZcdTk1RjRcdTYyMzNcdTdFREZcdTRFMDBcdTYyMTBcdTZCRUJcdTc5RDJcdUZGMUJcdTdGM0FcdTY1RjZcdTk1RjRcdThGRDRcdTU2REUgMFx1RkYwOFx1OEMwM1x1NzUyOFx1NjVCOVx1NjMwOVx1MzAwQ1x1NjcyQVx1NzdFNVx1NjVGNlx1OTVGNFx1MzAwRFx1NTkwNFx1NzQwNlx1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gdGltZSBcdTdGNTFcdTUxNzNcdTdFRDlcdTc2ODQgdGltZSBcdTVCNTdcdTZCQjVcdTMwMDJcclxuICogQHJldHVybnMgXHU2QkVCXHU3OUQyXHU2NUY2XHU5NUY0XHU2MjMzXHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiB0b01pbGxpcyh0aW1lOiB1bmtub3duKTogbnVtYmVyIHtcclxuICBjb25zdCB2YWx1ZSA9IG51bWJlck9yTnVsbCh0aW1lKVxyXG4gIGlmICh2YWx1ZSA9PT0gbnVsbCB8fCB2YWx1ZSA8PSAwKSByZXR1cm4gMFxyXG4gIHJldHVybiBNYXRoLnJvdW5kKHZhbHVlID4gMWUxMiA/IHZhbHVlIDogdmFsdWUgKiAxMDAwKVxyXG59XHJcblxyXG4vKipcclxuICogXHU2MjhBXHU2RDg4XHU2MDZGXHU2QkI1XHU1RjUyXHU0RTAwXHU1MzE2XHU2MjEwXHU3RUFGXHU2NTg3XHU1QjU3XHUzMDAxXHU2QkI1XHU3QzdCXHU1NzhCXHUzMDAxQFx1NjczQVx1NTY2OFx1NEVCQVx1MzAwMVx1NTZERVx1NTkwRFx1NzZFRVx1NjgwN1x1MzAwMlxyXG4gKiBcdTVCNTdcdTdCMjZcdTRFMzJcdTVGNjJcdTVGMEZcdTc2ODQgQ1EgXHU3ODAxXHU1M0VBXHU1M0Q2XHU1M0JCXHU2Mzg5IENRIFx1NjgwN1x1OEJCMFx1NTQwRVx1NzY4NFx1N0VBRlx1NjU4N1x1NUI1N1x1RkYwOFx1NEUwRVx1NTNDMlx1ODAwM1x1OTg3OVx1NzZFRSBpbmJvdW5kLmpzIFx1NTQwQ1x1NTNFM1x1NUY4NFx1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gcmF3IFx1NkQ4OFx1NjA2Rlx1NkJCNVx1NjU3MFx1N0VDNFx1NjIxNlx1NTM5Rlx1NTlDQlx1NUI1N1x1N0IyNlx1NEUzMlx1MzAwMlxyXG4gKiBAcGFyYW0gc2VsZlVpbiBcdTY3M0FcdTU2NjhcdTRFQkEgUVEgXHU1M0Y3XHVGRjA4XHU3QTdBXHU0RTMyXHU4ODY4XHU3OTNBXHU0RTBEXHU3N0U1XHU5MDUzXHVGRjBDXHU2QjY0XHU2NUY2XHU0RUZCXHU0RjU1IEAgXHU5MEZEXHU2MzA5XHUzMDBDQFx1NjdEMFx1NEVCQVx1MzAwRFx1OEJCMFx1NUY1NVx1RkYwOVx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTVGNTJcdTRFMDBcdTUzMTZcdTdFRDNcdTY3OUNcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIG5vcm1hbGl6ZU1lc3NhZ2UoXHJcbiAgcmF3OiB1bmtub3duLFxyXG4gIHNlbGZVaW46IHN0cmluZyxcclxuKTogeyB0ZXh0OiBzdHJpbmc7IHNlZ3M6IHN0cmluZ1tdOyBhdEJvdDogYm9vbGVhbjsgcmVwbHlUbzogc3RyaW5nIHwgbnVsbCB9IHtcclxuICBjb25zdCBzZWdzOiBzdHJpbmdbXSA9IFtdXHJcbiAgY29uc3QgdGV4dHM6IHN0cmluZ1tdID0gW11cclxuICBsZXQgYXRCb3QgPSBmYWxzZVxyXG4gIGxldCByZXBseVRvOiBzdHJpbmcgfCBudWxsID0gbnVsbFxyXG5cclxuICBjb25zdCBzZWdtZW50czogdW5rbm93bltdID0gQXJyYXkuaXNBcnJheShyYXcpXHJcbiAgICA/IHJhd1xyXG4gICAgOiB0eXBlb2YgcmF3ID09PSAnc3RyaW5nJ1xyXG4gICAgICA/IFt7IHR5cGU6ICd0ZXh0JywgZGF0YTogeyB0ZXh0OiByYXcucmVwbGFjZSgvXFxbQ1E6W15cXF1dKlxcXS9nLCAnJykgfSB9XVxyXG4gICAgICA6IFtdXHJcblxyXG4gIGZvciAoY29uc3QgaXRlbSBvZiBzZWdtZW50cykge1xyXG4gICAgaWYgKCFpdGVtIHx8IHR5cGVvZiBpdGVtICE9PSAnb2JqZWN0JykgY29udGludWVcclxuICAgIGNvbnN0IHNlZyA9IGl0ZW0gYXMgeyB0eXBlPzogdW5rbm93bjsgZGF0YT86IHVua25vd24gfVxyXG4gICAgY29uc3QgdHlwZSA9IHR5cGVvZiBzZWcudHlwZSA9PT0gJ3N0cmluZycgPyBzZWcudHlwZSA6ICcnXHJcbiAgICBjb25zdCBkYXRhID0gKHNlZy5kYXRhICYmIHR5cGVvZiBzZWcuZGF0YSA9PT0gJ29iamVjdCcgPyBzZWcuZGF0YSA6IHt9KSBhcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPlxyXG4gICAgaWYgKHR5cGUpIHNlZ3MucHVzaCh0eXBlKVxyXG4gICAgc3dpdGNoICh0eXBlKSB7XHJcbiAgICAgIGNhc2UgJ3RleHQnOlxyXG4gICAgICAgIHRleHRzLnB1c2goU3RyaW5nKGRhdGEudGV4dCA/PyAnJykpXHJcbiAgICAgICAgYnJlYWtcclxuICAgICAgY2FzZSAnYXQnOiB7XHJcbiAgICAgICAgY29uc3QgcXEgPSBTdHJpbmcoZGF0YS5xcSA/PyAnJylcclxuICAgICAgICBpZiAoc2VsZlVpbiAhPT0gJycgJiYgcXEgPT09IHNlbGZVaW4pIGF0Qm90ID0gdHJ1ZVxyXG4gICAgICAgIGVsc2UgdGV4dHMucHVzaChgQCR7U3RyaW5nKGRhdGEubmFtZSA/PyBxcSl9IGApXHJcbiAgICAgICAgYnJlYWtcclxuICAgICAgfVxyXG4gICAgICBjYXNlICdyZXBseSc6XHJcbiAgICAgICAgcmVwbHlUbyA9IFN0cmluZyhkYXRhLmlkID8/ICcnKSB8fCBudWxsXHJcbiAgICAgICAgYnJlYWtcclxuICAgICAgY2FzZSAnZmFjZSc6XHJcbiAgICAgICAgdGV4dHMucHVzaCgnW1x1ODg2OFx1NjBDNV0nKVxyXG4gICAgICAgIGJyZWFrXHJcbiAgICAgIGNhc2UgJ21mYWNlJzpcclxuICAgICAgICB0ZXh0cy5wdXNoKCdbXHU4ODY4XHU2MEM1XHU1MzA1XScpXHJcbiAgICAgICAgYnJlYWtcclxuICAgICAgY2FzZSAnaW1hZ2UnOlxyXG4gICAgICAgIHRleHRzLnB1c2goJ1tcdTU2RkVcdTcyNDddJylcclxuICAgICAgICBicmVha1xyXG4gICAgICBjYXNlICdyZWNvcmQnOlxyXG4gICAgICAgIHRleHRzLnB1c2goJ1tcdThCRURcdTk3RjNdJylcclxuICAgICAgICBicmVha1xyXG4gICAgICBjYXNlICd2aWRlbyc6XHJcbiAgICAgICAgdGV4dHMucHVzaCgnW1x1ODlDNlx1OTg5MV0nKVxyXG4gICAgICAgIGJyZWFrXHJcbiAgICAgIGNhc2UgJ2ZpbGUnOlxyXG4gICAgICAgIHRleHRzLnB1c2goYFtcdTY1ODdcdTRFRjYgJHtTdHJpbmcoZGF0YS5uYW1lID8/IGRhdGEuZmlsZSA/PyAnJyl9XWApXHJcbiAgICAgICAgYnJlYWtcclxuICAgICAgY2FzZSAnanNvbic6XHJcbiAgICAgIGNhc2UgJ3htbCc6XHJcbiAgICAgICAgdGV4dHMucHVzaCgnW1x1NTM2MVx1NzI0N1x1NkQ4OFx1NjA2Rl0nKVxyXG4gICAgICAgIGJyZWFrXHJcbiAgICAgIGNhc2UgJ3Bva2UnOlxyXG4gICAgICAgIHRleHRzLnB1c2goJ1tcdTYyMzNcdTRFMDBcdTYyMzNdJylcclxuICAgICAgICBicmVha1xyXG4gICAgICBjYXNlICdmb3J3YXJkJzpcclxuICAgICAgICB0ZXh0cy5wdXNoKCdbXHU1NDA4XHU1RTc2XHU4RjZDXHU1M0QxXScpXHJcbiAgICAgICAgYnJlYWtcclxuICAgICAgZGVmYXVsdDpcclxuICAgICAgICBicmVha1xyXG4gICAgfVxyXG4gIH1cclxuXHJcbiAgLy8gQCBcdTZCQjVcdTgxRUFcdTVFMjZcdTVDM0VcdTk2OEZcdTdBN0FcdTY4M0NcdUZGMENcdTcyNDdcdTZCQjVcdTk5OTZcdTVDM0VcdTUzQzhcdTVFMzhcdTY3MDlcdTdBN0FcdTY4M0NcdUZGMUFcdTU0MDhcdTVFNzZcdTU0MEVcdTYyOEFcdThGREVcdTdFRURcdTdBN0FcdTY4M0NcdTY1MzZcdTYyMTBcdTRFMDBcdTRFMkFcdUZGMENcdTkwN0ZcdTUxNERcdTMwMENAXHU2NzRFXHU1NkRCICBcdTRFMDBcdThENzdcdTMwMERcclxuICBjb25zdCB0ZXh0ID0gdGV4dHNcclxuICAgIC5qb2luKCcnKVxyXG4gICAgLnJlcGxhY2UoL1sgXFx0XXsyLH0vZywgJyAnKVxyXG4gICAgLnJlcGxhY2UoL1xccytcXG4vZywgJ1xcbicpXHJcbiAgICAudHJpbSgpXHJcbiAgcmV0dXJuIHsgdGV4dCwgc2VncywgYXRCb3QsIHJlcGx5VG8gfVxyXG59XHJcblxyXG4vKipcclxuICogXHU2MjhBIE9uZUJvdCBcdTUzOUZcdTU5Q0JcdTZEODhcdTYwNkZcdTVGNTJcdTRFMDBcdTUzMTZcdTYyMTAgZmVlZCBcdThCQjBcdTVGNTVcdTMwMDJcclxuICogXHU1QjlFXHU2NUY2XHU0RThCXHU0RUY2XHU0RTBFXHU1Mzg2XHU1M0YyXHU1NkRFXHU4ODY1XHU5MEZEXHU4RDcwXHU4RkQ5XHU0RTAwXHU0RUZEXHVGRjBDXHU0RkREXHU4QkMxXHU1RTQyXHU3QjQ5XHU5NTJFXHVGRjA4bWlkIC8gc2VxIC8gXHU1MTg1XHU1QkI5XHU1NEM4XHU1RTBDXHVGRjA5XHU1M0UzXHU1Rjg0XHU0RTAwXHU4MUY0XHUzMDAyXHJcbiAqIEBwYXJhbSBtc2cgXHU1MzlGXHU1OUNCXHU2RDg4XHU2MDZGXHUzMDAyXHJcbiAqIEBwYXJhbSBjaGF0SWQgXHU0RjFBXHU4QkREIGlkXHVGRjA4J2dyb3VwOjEyMycgfCAncHJpdmF0ZTo3ODknXHVGRjA5XHUzMDAyXHJcbiAqIEBwYXJhbSBiZiBcdTU2REVcdTg4NjVcdTUzOUZcdTU2RTBcdUZGMUJcdTVCOUVcdTY1RjZcdTZEODhcdTYwNkZcdTRGMjAgbnVsbFx1MzAwMlxyXG4gKiBAcGFyYW0gb3B0aW9ucy5zZWxmVWluIFx1NjczQVx1NTY2OFx1NEVCQSBRUSBcdTUzRjdcdUZGMENcdTc1MjhcdTY3NjVcdTUyMjRcdTVCOUEgYXRCb3RcdTMwMDJcclxuICogQHJldHVybnMgZmVlZCBcdThCQjBcdTVGNTVcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiB0b0ZlZWRSZWNvcmQoXHJcbiAgbXNnOiBIaXN0b3J5TXNnLFxyXG4gIGNoYXRJZDogc3RyaW5nLFxyXG4gIGJmOiBGZWVkUmVjb3JkWydiZiddLFxyXG4gIG9wdGlvbnM6IE5vcm1hbGl6ZU9wdGlvbnMgPSB7fSxcclxuKTogRmVlZFJlY29yZCB7XHJcbiAgY29uc3Qgc2VuZGVyID0gbXNnLnNlbmRlciA/PyB7fVxyXG4gIGNvbnN0IHVpZCA9IFN0cmluZyhzZW5kZXIudXNlcl9pZCA/PyBtc2cudXNlcl9pZCA/PyAnJylcclxuICBjb25zdCBtZXNzYWdlSWQgPSBtc2cubWVzc2FnZV9pZCA/PyBtc2cucmVhbF9pZFxyXG4gIGNvbnN0IG5vcm1hbGl6ZWQgPSBub3JtYWxpemVNZXNzYWdlKG1zZy5tZXNzYWdlID8/IG1zZy5yYXdfbWVzc2FnZSwgb3B0aW9ucy5zZWxmVWluID8/ICcnKVxyXG5cclxuICByZXR1cm4ge1xyXG4gICAgdjogMSxcclxuICAgIGNoYXRJZCxcclxuICAgIGtpbmQ6IGNoYXRJZC5zdGFydHNXaXRoKCdncm91cDonKSA/ICdncm91cCcgOiAncHJpdmF0ZScsXHJcbiAgICBtaWQ6IG1lc3NhZ2VJZCA9PT0gdW5kZWZpbmVkIHx8IG1lc3NhZ2VJZCA9PT0gbnVsbCB8fCBtZXNzYWdlSWQgPT09ICcnID8gbnVsbCA6IFN0cmluZyhtZXNzYWdlSWQpLFxyXG4gICAgc2VxOiBudW1iZXJPck51bGwobXNnLm1lc3NhZ2Vfc2VxKSxcclxuICAgIGF0OiB0b01pbGxpcyhtc2cudGltZSksXHJcbiAgICB1aWQsXHJcbiAgICBuaWNrOiBTdHJpbmcoc2VuZGVyLmNhcmQgfHwgc2VuZGVyLm5pY2tuYW1lIHx8IHVpZCksXHJcbiAgICByb2xlOiBTdHJpbmcoc2VuZGVyLnJvbGUgPz8gJycpLFxyXG4gICAgdGV4dDogbm9ybWFsaXplZC50ZXh0LFxyXG4gICAgc2Vnczogbm9ybWFsaXplZC5zZWdzLFxyXG4gICAgYXRCb3Q6IG5vcm1hbGl6ZWQuYXRCb3QsXHJcbiAgICByZXBseVRvOiBub3JtYWxpemVkLnJlcGx5VG8sXHJcbiAgICByZWNhbGxlZDogZmFsc2UsXHJcbiAgICBzcmM6IGJmID09PSBudWxsID8gJ2xpdmUnIDogJ2JhY2tmaWxsJyxcclxuICAgIGJmLFxyXG4gIH1cclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NEVDRVx1N0Y1MVx1NTE3M1x1NTRDRFx1NUU5NFx1OTFDQ1x1NTNENlx1NTFGQVx1NkQ4OFx1NjA2Rlx1NjU3MFx1N0VDNFx1RkYwOFx1NTE3Q1x1NUJCOSBkYXRhLm1lc3NhZ2VzIFx1NEUwRVx1OTg3Nlx1NUM0MiBtZXNzYWdlcyBcdTRFMjRcdTc5Q0RcdTUzMDVcdTZDRDVcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIGpzb24gXHU3RjUxXHU1MTczXHU1NENEXHU1RTk0XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NkQ4OFx1NjA2Rlx1NjU3MFx1N0VDNFx1RkYwOFx1OTc1RVx1NUJGOVx1OEM2MVx1Njc2MVx1NzZFRVx1NzZGNFx1NjNBNVx1NEUyMlx1NUYwM1x1RkYwOVx1MzAwMlxyXG4gKi9cclxuZnVuY3Rpb24gbWVzc2FnZXNPZihqc29uOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPik6IEhpc3RvcnlNc2dbXSB7XHJcbiAgY29uc3QgZGF0YSA9IGpzb24uZGF0YSAmJiB0eXBlb2YganNvbi5kYXRhID09PSAnb2JqZWN0JyA/IChqc29uLmRhdGEgYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj4pIDoge31cclxuICBjb25zdCBsaXN0ID0gZGF0YS5tZXNzYWdlcyA/PyBqc29uLm1lc3NhZ2VzXHJcbiAgcmV0dXJuIEFycmF5LmlzQXJyYXkobGlzdCkgPyBsaXN0LmZpbHRlcigoaXRlbSk6IGl0ZW0gaXMgSGlzdG9yeU1zZyA9PiBCb29sZWFuKGl0ZW0pICYmIHR5cGVvZiBpdGVtID09PSAnb2JqZWN0JykgOiBbXVxyXG59XHJcblxyXG4vKipcclxuICogXHU2MkM5XHU0RTAwXHU5ODc1XHU1Mzg2XHU1M0YyXHU2RDg4XHU2MDZGXHVGRjA4XHU3RkE0IC8gXHU3OUMxXHU4MDRBXHU1MTcxXHU3NTI4XHVGRjA5XHUzMDAyXHJcbiAqIEBwYXJhbSBlbmRwb2ludCBcdTdGNTFcdTUxNzNcdTU3MzBcdTU3NDBcdTMwMDJcclxuICogQHBhcmFtIGFjdGlvbiBcdTUyQThcdTRGNUNcdTU0MERcdTMwMDJcclxuICogQHBhcmFtIGlkRmllbGQgXHU0RjFBXHU4QkREIGlkIFx1NzY4NFx1NUI1N1x1NkJCNVx1NTQwRFx1RkYwOGdyb3VwX2lkIC8gdXNlcl9pZFx1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gaWQgXHU0RjFBXHU4QkREXHU1M0Y3XHUzMDAyXHJcbiAqIEBwYXJhbSBvcHRzIFx1N0ZGQlx1OTg3NVx1NEUwRVx1OEQ4NVx1NjVGNlx1NTNDMlx1NjU3MFx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTUzOUZcdTU5Q0JcdTZEODhcdTYwNkZcdTY1NzBcdTdFQzRcdUZGMUJcdTU5MzFcdThEMjVcdTYyOUJcdTk1MTlcdUZGMDhcdTk1MTlcdThCRUZcdTRGRTFcdTYwNkZcdTU0MkJcdTUzOUZcdTU2RTBcdUZGMDlcdUZGMENcdTRFMERcdTkxQ0RcdThCRDVcdTMwMDJcclxuICovXHJcbmFzeW5jIGZ1bmN0aW9uIGZldGNoSGlzdG9yeShcclxuICBlbmRwb2ludDogT25lQm90RW5kcG9pbnQsXHJcbiAgYWN0aW9uOiBzdHJpbmcsXHJcbiAgaWRGaWVsZDogJ2dyb3VwX2lkJyB8ICd1c2VyX2lkJyxcclxuICBpZDogc3RyaW5nLFxyXG4gIG9wdHM6IEhpc3RvcnlPcHRpb25zLFxyXG4pOiBQcm9taXNlPEhpc3RvcnlNc2dbXT4ge1xyXG4gIGlmICghZW5kcG9pbnQuaHR0cFVybCkgdGhyb3cgbmV3IEVycm9yKCdcdTZDQTFcdTY3MDkgT25lQm90IEhUVFAgXHU1NzMwXHU1NzQwXHVGRjFBXHU4QkY3XHU1MTQ4XHU1NzI4IFNub3dMdW1hIFx1NjNBN1x1NTIzNlx1NTNGMFx1OTFDQ1x1NUYwMFx1NEUwMFx1NEUyQSBIVFRQIFx1NjcwRFx1NTJBMScpXHJcbiAgY29uc3QgbnVtZXJpYyA9IE51bWJlcihTdHJpbmcoaWQgfHwgJycpLnRyaW0oKSlcclxuICBpZiAoIU51bWJlci5pc0ludGVnZXIobnVtZXJpYykgfHwgbnVtZXJpYyA8PSAwKSB0aHJvdyBuZXcgRXJyb3IoYCR7aWRGaWVsZH0gXHU0RTBEXHU1NDA4XHU2Q0Q1XHVGRjFBJHtpZH1gKVxyXG5cclxuICBjb25zdCBwYXlsb2FkOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiA9IHsgW2lkRmllbGRdOiBudW1lcmljLCBjb3VudDogb3B0cy5jb3VudCA/PyA1MCB9XHJcbiAgaWYgKG9wdHMuc2VxICE9PSB1bmRlZmluZWQpIHBheWxvYWQubWVzc2FnZV9zZXEgPSBvcHRzLnNlcVxyXG5cclxuICBsZXQganNvbjogUmVjb3JkPHN0cmluZywgdW5rbm93bj5cclxuICB0cnkge1xyXG4gICAganNvbiA9IGF3YWl0IGNhbGxBY3Rpb24oZW5kcG9pbnQsIGFjdGlvbiwgcGF5bG9hZCwgb3B0cy50aW1lb3V0TXMgPz8gODAwMClcclxuICB9IGNhdGNoIChlcnJvcikge1xyXG4gICAgdGhyb3cgbmV3IEVycm9yKGAke2FjdGlvbn0gXHU4QkY3XHU2QzQyXHU1OTMxXHU4RDI1XHVGRjFBJHtlcnJvckRldGFpbChlcnJvcil9YClcclxuICB9XHJcbiAgaWYgKCEoanNvbi5zdGF0dXMgPT09ICdvaycgfHwganNvbi5yZXRjb2RlID09PSAwKSkgdGhyb3cgbmV3IEVycm9yKGAke2FjdGlvbn0gXHU1OTMxXHU4RDI1XHVGRjFBJHtmYWlsVGV4dChqc29uKX1gKVxyXG4gIHJldHVybiBtZXNzYWdlc09mKGpzb24pXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTYyQzlcdTdGQTRcdTgwNEFcdTUzODZcdTUzRjJcdTMwMDJcclxuICogQHBhcmFtIGVuZHBvaW50IFx1N0Y1MVx1NTE3M1x1NTczMFx1NTc0MFx1MzAwMlxyXG4gKiBAcGFyYW0gZ3JvdXBJZCBcdTdGQTRcdTUzRjdcdTMwMDJcclxuICogQHBhcmFtIG9wdHMgXHU3RkZCXHU5ODc1XHU0RTBFXHU4RDg1XHU2NUY2XHU1M0MyXHU2NTcwXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NTM5Rlx1NTlDQlx1NkQ4OFx1NjA2Rlx1NjU3MFx1N0VDNFx1RkYwOFx1N0Y1MVx1NTE3M1x1N0VEOVx1NzY4NFx1OTg3QVx1NUU4Rlx1RkYwQ1x1OTAxQVx1NUUzOFx1NjMwOVx1NjVGNlx1OTVGNFx1NTM0N1x1NUU4Rlx1RkYwOVx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGFzeW5jIGZ1bmN0aW9uIGZldGNoR3JvdXBIaXN0b3J5KFxyXG4gIGVuZHBvaW50OiBPbmVCb3RFbmRwb2ludCxcclxuICBncm91cElkOiBzdHJpbmcsXHJcbiAgb3B0czogSGlzdG9yeU9wdGlvbnMgPSB7fSxcclxuKTogUHJvbWlzZTxIaXN0b3J5TXNnW10+IHtcclxuICByZXR1cm4gZmV0Y2hIaXN0b3J5KGVuZHBvaW50LCAnZ2V0X2dyb3VwX21zZ19oaXN0b3J5JywgJ2dyb3VwX2lkJywgZ3JvdXBJZCwgb3B0cylcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NjJDOVx1NzlDMVx1ODA0QVx1NTM4Nlx1NTNGMlx1MzAwMlxyXG4gKiBAcGFyYW0gZW5kcG9pbnQgXHU3RjUxXHU1MTczXHU1NzMwXHU1NzQwXHUzMDAyXHJcbiAqIEBwYXJhbSB1c2VySWQgXHU1QkY5XHU2NUI5IFFRIFx1NTNGN1x1MzAwMlxyXG4gKiBAcGFyYW0gb3B0cyBcdTdGRkJcdTk4NzVcdTRFMEVcdThEODVcdTY1RjZcdTUzQzJcdTY1NzBcdTMwMDJcclxuICogQHJldHVybnMgXHU1MzlGXHU1OUNCXHU2RDg4XHU2MDZGXHU2NTcwXHU3RUM0XHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgYXN5bmMgZnVuY3Rpb24gZmV0Y2hGcmllbmRIaXN0b3J5KFxyXG4gIGVuZHBvaW50OiBPbmVCb3RFbmRwb2ludCxcclxuICB1c2VySWQ6IHN0cmluZyxcclxuICBvcHRzOiBIaXN0b3J5T3B0aW9ucyA9IHt9LFxyXG4pOiBQcm9taXNlPEhpc3RvcnlNc2dbXT4ge1xyXG4gIHJldHVybiBmZXRjaEhpc3RvcnkoZW5kcG9pbnQsICdnZXRfZnJpZW5kX21zZ19oaXN0b3J5JywgJ3VzZXJfaWQnLCB1c2VySWQsIG9wdHMpXHJcbn1cclxuIiwgIi8vIEx1bWEgXHUwMEI3IFx1NTZERVx1ODg2NSB3b3JrZXJcdUZGMUFcdTYyOEFcdTdGNTFcdTUxNzNcdTUzODZcdTUzRjJcdTg4NjVcdThGREIgZmVlZFx1RkYwQ1x1NUU3Nlx1NjI4QVx1MzAwQ1x1ODg2NVx1NTIzMFx1NTRFQVx1MzAwRFx1MzAwQ1x1ODg2NVx1NEUwRFx1NTIzMFx1NTRFQVx1MzAwRFx1OEJCMFx1NEUwQlx1Njc2NVxyXG4vL1xyXG4vLyBcdThCQkVcdThCQTFcdTg5QzFcdTMwMEFRUSBcdTZEODhcdTYwNkZcdTYzQTVcdTY1MzZcdTRFMEVcdTVCNThcdTUwQThcdTY3M0FcdTUyMzZcdTMwMEJcdTAwQTdcdTU2REIgLyBcdTAwQTdcdTRFOTRcdUZGMUFcclxuLy8gICAtIFx1NTE2OFx1NUM0MFx1NTM1NSB3b3JrZXJcdUZGMENGSUZPIFx1NEUzMlx1ODg0Q1x1RkYwQ1x1NEUwMFx1NEUyQVx1NEYxQVx1OEJERFx1NjJDOVx1NUI4Q1x1NTE4RFx1NEUwQlx1NEUwMFx1NEUyQVx1RkYwOFx1OTY1MFx1OTAxRlx1OTc2MFx1NkNFOFx1NTE2NVx1NzY4NCBzbGVlcFx1RkYwQ1x1NkQ0Qlx1OEJENVx1NEUwRFx1NzcxRlx1N0I0OVx1RkYwOVx1RkYxQlxyXG4vLyAgIC0gXHU0RUNFXHU2NzAwXHU2NUIwXHU1RjgwXHU1NkRFXHU3RkZCXHU5ODc1XHVGRjBDXHU3NkY0XHU1MjMwXHU1NDdEXHU0RTJEXHU2RTM4XHU2ODA3IGxhc3RNaWQgLyBcdTdGRkJcdTUyMzBcdTU5MzQgLyBcdThGQkVcdTRFMEFcdTk2NTBcdUZGMUJcclxuLy8gICAtIFx1NTQ3RFx1NEUyRFx1NkUzOFx1NjgwNyBcdTIxOTIgXHU1MDVDXHU2QjYyXHU3RkZCXHU5ODc1XHVGRjFCXHU3RkZCXHU1MjMwXHU1OTM0XHU2NzJBXHU1NDdEXHU0RTJEIC8gXHU4RDg1XHU0RTBBXHU5NjUwIFx1MjE5MiBcdThCQjAgZ2Fwcy5qc29uXHVGRjBDXHU1NkRFXHU3QjU0XHUzMDBDXHU0RTNBXHU0RUMwXHU0RTQ4XHU2NkY0XHU2NUU5XHU3Njg0XHU2Q0ExXHU2NzA5XHU0RTg2XHUzMDBEXHVGRjFCXHJcbi8vICAgLSBcdTYyQzlcdTUyMzBcdTc2ODRcdTZEODhcdTYwNkZcdTdFREZcdTRFMDBcdThENzAgdG9GZWVkUmVjb3JkICsgZmVlZC5hcHBlbmRJZkFic2VudFx1RkYwQ1x1NEUwRSBsaXZlIFx1NkQ0MVx1OTc2MFx1NUU0Mlx1N0I0OVx1OTUyRVx1ODFFQVx1NzEzNlx1OTFDRFx1NTNFMFx1NTNCQlx1OTFDRFx1RkYxQlxyXG4vLyAgIC0gXHU2N0QwXHU5ODc1XHU1OTMxXHU4RDI1XHU1M0VBXHU4QkIwXHU2NUU1XHU1RkQ3XHUzMDAxXHU0RTBEXHU4MUVBXHU1MkE4XHU5MUNEXHU4QkQ1XHVGRjBDXHU3RUU3XHU3RUVEXHU0RTBCXHU0RTAwXHU0RTJBXHU0RjFBXHU4QkREXHVGRjA4XHU5NTE5XHU4QkVGXHU4QkExXHU2NTcwXHU0RTBFXHU5MUNEXHU4QkQ1XHU3NTU5XHU3RUQ5XHU3QjU2XHU3NTY1XHU1QzQyXHVGRjA5XHUzMDAyXHJcblxyXG5pbXBvcnQgdHlwZSB7IExvZ1NpbmsgfSBmcm9tICcuLi9jb3JlL2xvZ2dlci5qcydcclxuaW1wb3J0IHsgdG9GZWVkUmVjb3JkLCB0eXBlIEhpc3RvcnlNc2cgfSBmcm9tICcuL2hpc3RvcnkuanMnXHJcbmltcG9ydCB0eXBlIHsgRmVlZCB9IGZyb20gJy4vZmVlZC5qcydcclxuaW1wb3J0IHR5cGUgeyBDdXJzb3JTdG9yZSwgR2FwU3RvcmUgfSBmcm9tICcuL2N1cnNvcnMuanMnXHJcbmltcG9ydCB0eXBlIHsgQ3Vyc29yLCBGZWVkUmVjb3JkIH0gZnJvbSAnLi90eXBlcy5qcydcclxuXHJcbi8qKiBcdTU2REVcdTg4NjVcdTUzOUZcdTU2RTBcdUZGMUFcdTk5OTZcdTZCMjFcdTYzODhcdTRFODggLyBcdTVGMDBcdTY3M0FcdTg4NjVcdTlGNTAgLyBcdTkxQ0RcdThGREVcdTg4NjVcdTlGNTBcdTMwMDIgKi9cclxuZXhwb3J0IHR5cGUgQmFja2ZpbGxSZWFzb24gPSAnZ3JhbnQnIHwgJ3Jlc3RhcnQnIHwgJ3JlY29ubmVjdCdcclxuXHJcbi8qKiBcdTU2REVcdTg4NjVcdThGREJcdTVFQTZcdUZGMUFcdTk3NjJcdTY3N0ZcdTRFMEFcdTc2ODRcdTMwMENcdTZCNjNcdTU3MjhcdTU0MENcdTZCNjVcdTUzODZcdTUzRjJcdUZGMUFkb25lL3RvdGFsXHUzMDBEXHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgQmFja2ZpbGxQcm9ncmVzcyB7XHJcbiAgLyoqIFx1NEYxQVx1OEJERCBpZFx1MzAwMiAqL1xyXG4gIGNoYXRJZDogc3RyaW5nXHJcbiAgLyoqIFx1NURGMlx1NTE2NVx1NUU5M1x1Njc2MVx1NjU3MFx1MzAwMiAqL1xyXG4gIGRvbmU6IG51bWJlclxyXG4gIC8qKiBcdTY3MkNcdTZCMjFcdTRFMEFcdTk2NTBcdUZGMDhcdTYwM0JcdTY3NjFcdTY1NzBcdUZGMDlcdTMwMDIgKi9cclxuICB0b3RhbDogbnVtYmVyXHJcbn1cclxuXHJcbi8qKiBcdTU2REVcdTg4NjVcdTRGNUNcdTRFMUFcdTdFRDNcdTY3NUZcdTc2ODRcdTkwMUFcdTc3RTVcdUZGMUFcdTYyMTBcdTUyOUZcdTRFMEVcdTU0MjZcdTkwRkRcdTUzRDFcdTRFMDBcdTZCMjFcdUZGMENcdTg4QzVcdTkxNERcdTVDNDJcdTc1MjhcdTVCODNcdTZFMDVcdThGREJcdTVFQTZcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBCYWNrZmlsbERvbmUge1xyXG4gIC8qKiBcdTRGMUFcdThCREQgaWRcdTMwMDIgKi9cclxuICBjaGF0SWQ6IHN0cmluZ1xyXG4gIC8qKiBcdTU2REVcdTg4NjVcdTUzOUZcdTU2RTBcdTMwMDIgKi9cclxuICByZWFzb246IEJhY2tmaWxsUmVhc29uXHJcbiAgLyoqIFx1NjcyQ1x1NkIyMVx1NEY1Q1x1NEUxQVx1NjYyRlx1NTQyNlx1NTZFMFx1NUYwMlx1NUUzOFx1NjNEMFx1NTI0RFx1N0VEM1x1Njc1Rlx1RkYwOFx1N0ZGQlx1OTg3NVx1NTkzMVx1OEQyNVx1NEUwRFx1N0I5N1x1NUYwMlx1NUUzOFx1RkYwQ1x1NTNFQVx1NjcwOVx1NjEwRlx1NTkxNlx1NjI0RFx1NEUzQSB0cnVlXHVGRjA5XHUzMDAyICovXHJcbiAgZXJyb3I6IGJvb2xlYW5cclxufVxyXG5cclxuLyoqIFx1NTZERVx1ODg2NSB3b3JrZXIgXHU1MUZBXHU1M0UzXHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgQmFja2ZpbGxXb3JrZXIge1xyXG4gIC8qKiBcdTUxNjVcdTk2MUZcdTRFMDBcdTZCMjFcdTU2REVcdTg4NjVcdUZGMUJcdTRFMzJcdTg4NENcdTYyNjdcdTg4NENcdUZGMENcdThDMDNcdTc1MjhcdTUzNzNcdThGRDRcdTU2REVcdTMwMDIgKi9cclxuICBlbnF1ZXVlKGpvYjogeyBjaGF0SWQ6IHN0cmluZzsgcmVhc29uOiBCYWNrZmlsbFJlYXNvbiB9KTogdm9pZFxyXG4gIC8qKiBcdTZDRThcdTUxOENcdThGREJcdTVFQTZcdTU2REVcdThDMDNcdUZGMDhcdTUzRUZcdTU5MUFcdTZCMjFcdTZDRThcdTUxOENcdUZGMDlcdTMwMDIgKi9cclxuICBvblByb2dyZXNzKGNiOiAocHJvZ3Jlc3M6IEJhY2tmaWxsUHJvZ3Jlc3MpID0+IHZvaWQpOiB2b2lkXHJcbiAgLyoqIFx1NkNFOFx1NTE4Q1x1NEY1Q1x1NEUxQVx1N0VEM1x1Njc1Rlx1NTZERVx1OEMwM1x1RkYwOFx1NTNFRlx1NTkxQVx1NkIyMVx1NkNFOFx1NTE4Q1x1RkYwOVx1RkYwQ1x1NzUyOFx1Njc2NVx1NjI4QVx1MzAwQ1x1NkI2M1x1NTcyOFx1NTQwQ1x1NkI2NVx1MzAwRFx1NkUwNVx1NjM4OVx1MzAwMiAqL1xyXG4gIG9uRG9uZShjYjogKGRvbmU6IEJhY2tmaWxsRG9uZSkgPT4gdm9pZCk6IHZvaWRcclxuICAvKiogXHU3QjQ5XHU5NjFGXHU1MjE3XHU5MUNDXHU2MjQwXHU2NzA5XHU0RjVDXHU0RTFBXHU4REQxXHU1QjhDXHVGRjA4XHU2RDRCXHU4QkQ1XHU0RTBFXHU1Mzc4XHU4RjdEXHU2NUY2XHU3NTI4XHVGRjA5XHUzMDAyICovXHJcbiAgaWRsZSgpOiBQcm9taXNlPHZvaWQ+XHJcbn1cclxuXHJcbi8qKiBcdTYyNTNcdTVGMDBcdTU2REVcdTg4NjUgd29ya2VyIFx1OTcwMFx1ODk4MVx1NzY4NFx1NEY5RFx1OEQ1Nlx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIEJhY2tmaWxsT3B0aW9ucyB7XHJcbiAgLyoqIGZlZWRcdUZGMUFcdTU2REVcdTg4NjVcdTdFRDNcdTY3OUNcdTg0M0RcdTUyMzBcdThGRDlcdTkxQ0NcdTMwMDIgKi9cclxuICBmZWVkOiBGZWVkXHJcbiAgLyoqIFx1NkUzOFx1NjgwN1x1RkYxQVx1NTFCM1x1NUI5QVx1NEVDRVx1NTRFQVx1NjNBNVx1NEUwQVx1MzAwMVx1ODg2NVx1NUI4Q1x1NTE5OVx1NTZERVx1MzAwMiAqL1xyXG4gIGN1cnNvcnM6IEN1cnNvclN0b3JlXHJcbiAgLyoqIFx1N0YzQVx1NTNFM1x1RkYxQVx1ODg2NVx1NEUwRFx1NTIzMFx1NzY4NFx1OTBFOFx1NTIwNlx1NzU1OVx1NzVENVx1MzAwMiAqL1xyXG4gIGdhcHM6IEdhcFN0b3JlXHJcbiAgLyoqIFx1NjJDOVx1NEUwMFx1OTg3NVx1NTM4Nlx1NTNGMlx1RkYxQnNlcSBcdTRFM0EgdW5kZWZpbmVkIFx1ODg2OFx1NzkzQVx1MzAwQ1x1NjcwMFx1NjVCMFx1NEUwMFx1OTg3NVx1MzAwRFx1MzAwMiAqL1xyXG4gIGZldGNoOiAoY2hhdElkOiBzdHJpbmcsIHBhZ2U6IHsgc2VxPzogbnVtYmVyOyBjb3VudDogbnVtYmVyIH0pID0+IFByb21pc2U8SGlzdG9yeU1zZ1tdPlxyXG4gIC8qKiBcdTZCQ0ZcdTc5Q0RcdTUzOUZcdTU2RTBcdTc2ODRcdTZCMjFcdTY1NzBcdTRFMEFcdTk2NTBcdUZGMENcdTlFRDhcdThCQTRcdTkxNEQgNTAwIC8gMjAwIC8gNTBcdTMwMDIgKi9cclxuICBsaW1pdHM6IFJlY29yZDxCYWNrZmlsbFJlYXNvbiwgbnVtYmVyPlxyXG4gIC8qKiBcdTUzNTVcdTk4NzVcdTY3NjFcdTY1NzBcdUZGMENcdTlFRDhcdThCQTQgNTBcdTMwMDIgKi9cclxuICBwYWdlU2l6ZT86IG51bWJlclxyXG4gIC8qKiBcdTc2RjhcdTkwQkJcdTRFMjRcdTZCMjFcdThCRjdcdTZDNDJcdTRFNEJcdTk1RjRcdTc2ODRcdTdCNDlcdTVGODVcdUZGMENcdTlFRDhcdThCQTQgNTAwbXNcdTMwMDIgKi9cclxuICByZXF1ZXN0SW50ZXJ2YWxNcz86IG51bWJlclxyXG4gIC8qKiBcdTdCNDlcdTVGODVcdTVCOUVcdTczQjBcdUZGMUJcdTZENEJcdThCRDVcdTZDRThcdTUxNjVcdTMwMENcdTUzRUFcdTYzQThcdThGREJcdTUwNDdcdTY1RjZcdTk0OUZcdTMwMERcdTc2ODRcdTcyNDhcdTY3MkNcdTMwMDIgKi9cclxuICBzbGVlcD86IChtczogbnVtYmVyKSA9PiBQcm9taXNlPHZvaWQ+XHJcbiAgLyoqIFx1NTNENlx1NUY1M1x1NTI0RFx1NjVGNlx1NTIzQlx1RkYwQ1x1OUVEOFx1OEJBNCBEYXRlLm5vd1x1RkYxQlx1NkQ0Qlx1OEJENVx1NkNFOFx1NTE2NVx1NTA0N1x1NjVGNlx1OTQ5Rlx1MzAwMiAqL1xyXG4gIG5vdz86ICgpID0+IG51bWJlclxyXG4gIC8qKiBcdTY3M0FcdTU2NjhcdTRFQkEgUVEgXHU1M0Y3XHVGRjFBXHU1RjUyXHU0RTAwXHU1MzE2XHU2NUY2XHU1MjI0XHU1QjlBIGF0Qm90XHUzMDAyICovXHJcbiAgc2VsZlVpbj86IHN0cmluZ1xyXG4gIC8qKiBcdTY1RTVcdTVGRDdcdTUxRkFcdTUzRTNcdUZGMUFcdTUzNTVcdTk4NzVcdTU5MzFcdThEMjVcdTMwMDFcdTRGNUNcdTRFMUFcdTU5MzFcdThEMjVcdTY1RjZcdTU0NEFcdThCNjZcdTMwMDIgKi9cclxuICBsb2c/OiBMb2dTaW5rXHJcbn1cclxuXHJcbi8qKiBcdTdGM0FcdTUzRTNcdTUzOUZcdTU2RTBcdTY1ODdcdTY4NDhcdUZGMDhcdTk3NjJcdTY3N0ZcdTRFMEVcdTZENEJcdThCRDVcdTkwRkRcdTYzMDlcdThGRDlcdTRFMDlcdTRFMkFcdTVCNTdcdTdCMjZcdTRFMzJcdTY1QURcdThBMDBcdUZGMDlcdTMwMDIgKi9cclxuY29uc3QgR0FQX1JFQVNPTiA9IHtcclxuICAvKiogXHU4RkJFXHU1MjMwXHU2QjIxXHU2NTcwXHU0RTBBXHU5NjUwXHVGRjBDXHU2NkY0XHU2NUU5XHU3Njg0XHU2Q0ExXHU2MkM5XHUzMDAyICovXHJcbiAgbGltaXQ6ICdcdThEODVcdTRFMEFcdTk2NTAnLFxyXG4gIC8qKiBcdTY3MDlcdTZFMzhcdTY4MDdcdTRGNDZcdTdGRkJcdTUyMzBcdTU5MzRcdTRFNUZcdTZDQTFcdTU0N0RcdTRFMkRcdUZGMENcdThCRjRcdTY2MEVcdTRFMkRcdTk1RjRcdTY3MDlcdTY1QURcdTVDNDJcdTMwMDIgKi9cclxuICBjdXJzb3JNaXNzOiAnXHU1NkRFXHU2RUFGXHU0RTBEXHU1MjMwXHU2RTM4XHU2ODA3JyxcclxuICAvKiogXHU5OTk2XHU2QjIxXHU2Mzg4XHU0RTg4XHU2Q0ExXHU2NzA5XHU2RTM4XHU2ODA3XHVGRjBDXHU3RkZCXHU1MjMwXHU3RjUxXHU1MTczXHU1QzNEXHU1OTM0XHU0RTNBXHU2QjYyXHUzMDAyICovXHJcbiAgZ3JhbnRFbmQ6ICdncmFudFx1NTZERVx1ODg2NVx1NTIzMFx1NTkzNCcsXHJcbiAgLyoqIFx1NUYwMFx1NjczQSAvIFx1OTFDRFx1OEZERVx1NjVGNlx1NkNBMVx1NjcwOVx1NkUzOFx1NjgwN1x1RkYwQ1x1N0ZGQlx1NTIzMFx1N0Y1MVx1NTE3M1x1NUMzRFx1NTkzNFx1NEUzQVx1NkI2Mlx1MzAwMiAqL1xyXG4gIHN0YXJ0RW5kOiAnXHU1NDJGXHU1MkE4XHU1NkRFXHU4ODY1XHU1MjMwXHU1OTM0JyxcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NzcxRlx1N0I0OVx1NUY4NVx1RkYxQVx1NzUxRlx1NEVBN1x1NzNBRlx1NTg4M1x1NzUyOFx1RkYwQ1x1NkQ0Qlx1OEJENVx1NEUwMFx1NUY4Qlx1NkNFOFx1NTE2NVx1NTA0N1x1NzY4NFx1MzAwMlxyXG4gKiBAcGFyYW0gbXMgXHU2QkVCXHU3OUQyXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NTIzMFx1NzBCOVx1NTQwRSByZXNvbHZlXHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiByZWFsU2xlZXAobXM6IG51bWJlcik6IFByb21pc2U8dm9pZD4ge1xyXG4gIHJldHVybiBuZXcgUHJvbWlzZSgocmVzb2x2ZSkgPT4gc2V0VGltZW91dChyZXNvbHZlLCBtcykpXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTRFQ0VcdTRFMDBcdTk4NzVcdTUzOUZcdTU5Q0JcdTZEODhcdTYwNkZcdTkxQ0NcdTUzRDZcdTdGRkJcdTk4NzVcdTk1MUFcdTcwQjlcdUZGMDhcdTY3MkNcdTk4NzVcdTY3MDBcdTY1RTlcdTRFMDBcdTY3NjFcdTc2ODQgbWVzc2FnZV9zZXFcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIHBhZ2UgXHU2NzJDXHU5ODc1XHU2RDg4XHU2MDZGXHVGRjA4XHU3RjUxXHU1MTczXHU0RTAwXHU4MjJDXHU2MzA5XHU2NUY2XHU5NUY0XHU1MzQ3XHU1RThGXHVGRjA5XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1OTUxQVx1NzBCOSBzZXFcdUZGMUJcdTYyRkZcdTRFMERcdTUyMzBcdThGRDRcdTU2REUgbnVsbFx1MzAwMlxyXG4gKi9cclxuZnVuY3Rpb24gb2xkZXN0U2VxKHBhZ2U6IEhpc3RvcnlNc2dbXSk6IG51bWJlciB8IG51bGwge1xyXG4gIGNvbnN0IGZpcnN0ID0gcGFnZVswXVxyXG4gIGNvbnN0IHZhbHVlID0gZmlyc3Q/Lm1lc3NhZ2Vfc2VxXHJcbiAgY29uc3QgcGFyc2VkID1cclxuICAgIHR5cGVvZiB2YWx1ZSA9PT0gJ251bWJlcicgPyB2YWx1ZSA6IHR5cGVvZiB2YWx1ZSA9PT0gJ3N0cmluZycgJiYgdmFsdWUgIT09ICcnID8gTnVtYmVyKHZhbHVlKSA6IE51bWJlci5OYU5cclxuICByZXR1cm4gTnVtYmVyLmlzRmluaXRlKHBhcnNlZCkgPyBwYXJzZWQgOiBudWxsXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTUyMUJcdTVFRkFcdTU2REVcdTg4NjUgd29ya2VyXHVGRjFBXHU1M0VBXHU2NzA5XHU0RTAwXHU2NzYxXHU2MjY3XHU4ODRDXHU5NEZFXHVGRjBDXHU1MTY1XHU5NjFGXHU1MzczXHU2MzkyXHU5NjFGXHUzMDAyXHJcbiAqIEBwYXJhbSBvcHRpb25zIFx1ODlDMSBCYWNrZmlsbE9wdGlvbnNcdTMwMDJcclxuICogQHJldHVybnMgXHU1NkRFXHU4ODY1IHdvcmtlclx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIGNyZWF0ZUJhY2tmaWxsV29ya2VyKG9wdGlvbnM6IEJhY2tmaWxsT3B0aW9ucyk6IEJhY2tmaWxsV29ya2VyIHtcclxuICBjb25zdCB7XHJcbiAgICBmZWVkLFxyXG4gICAgY3Vyc29ycyxcclxuICAgIGdhcHMsXHJcbiAgICBmZXRjaDogZmV0Y2hQYWdlLFxyXG4gICAgbGltaXRzLFxyXG4gICAgcGFnZVNpemUgPSA1MCxcclxuICAgIHJlcXVlc3RJbnRlcnZhbE1zID0gNTAwLFxyXG4gICAgc2xlZXAgPSByZWFsU2xlZXAsXHJcbiAgICBub3cgPSBEYXRlLm5vdyxcclxuICAgIHNlbGZVaW4gPSAnJyxcclxuICAgIGxvZyxcclxuICB9ID0gb3B0aW9uc1xyXG5cclxuICAvKiogXHU0RTMyXHU4ODRDXHU2MjY3XHU4ODRDXHU5NEZFXHVGRjFBXHU2MjQwXHU2NzA5XHU0RjVDXHU0RTFBXHU2MzkyXHU1NzI4XHU4RkQ5XHU0RTAwXHU2NzYxXHU5NEZFXHU0RTBBXHUzMDAyICovXHJcbiAgbGV0IHRhaWw6IFByb21pc2U8dm9pZD4gPSBQcm9taXNlLnJlc29sdmUoKVxyXG4gIC8qKiBcdTUxNjhcdTVDNDBcdTVERjJcdTUzRDFcdTUxRkFcdTc2ODRcdThCRjdcdTZDNDJcdTY1NzBcdUZGMUFcdTUzRUFcdTY3MDlcdTVCODNcdTRFM0EgMCBcdTY1RjZcdTdCMkNcdTRFMDBcdTk4NzVcdTdBQ0JcdTUyM0JcdTUzRDFcdUZGMENcdTRFNEJcdTU0MEVcdTZCQ0ZcdTk4NzVcdTUxNDhcdTdCNDlcdTRFMDBcdTZCMjFcdTMwMDIgKi9cclxuICBsZXQgcmVxdWVzdHMgPSAwXHJcbiAgLyoqIFx1OEZEQlx1NUVBNlx1NTZERVx1OEMwM1x1NTIxN1x1ODg2OFx1MzAwMiAqL1xyXG4gIGNvbnN0IHByb2dyZXNzQ2JzOiBBcnJheTwocHJvZ3Jlc3M6IEJhY2tmaWxsUHJvZ3Jlc3MpID0+IHZvaWQ+ID0gW11cclxuICAvKiogXHU0RjVDXHU0RTFBXHU3RUQzXHU2NzVGXHU1NkRFXHU4QzAzXHU1MjE3XHU4ODY4XHUzMDAyICovXHJcbiAgY29uc3QgZG9uZUNiczogQXJyYXk8KGRvbmU6IEJhY2tmaWxsRG9uZSkgPT4gdm9pZD4gPSBbXVxyXG5cclxuICAvKipcclxuICAgKiBcdTVFN0ZcdTY0QURcdThGREJcdTVFQTZcdTdFRDlcdTYyNDBcdTY3MDlcdTZDRThcdTUxOENcdTY1QjlcdUZGMUJcdTU2REVcdThDMDNcdTc1MjhcdTVCODNcdTgxRUFcdTVERjFcdTUxRkFcdTk1MTlcdTRFNUZcdTRFMERcdTgwRkRcdTVFMjZcdTVEMjkgd29ya2VyXHUzMDAyXHJcbiAgICogQHBhcmFtIHByb2dyZXNzIFx1OEZEQlx1NUVBNlx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIGVtaXQocHJvZ3Jlc3M6IEJhY2tmaWxsUHJvZ3Jlc3MpOiB2b2lkIHtcclxuICAgIGZvciAoY29uc3QgY2Igb2YgcHJvZ3Jlc3NDYnMpIHtcclxuICAgICAgdHJ5IHtcclxuICAgICAgICBjYihwcm9ncmVzcylcclxuICAgICAgfSBjYXRjaCAoZXJyb3IpIHtcclxuICAgICAgICBsb2c/Lndhcm4oYFx1NTZERVx1ODg2NVx1OEZEQlx1NUVBNlx1NTZERVx1OEMwM1x1NUYwMlx1NUUzOFx1RkYxQSR7ZXJyb3IgaW5zdGFuY2VvZiBFcnJvciA/IGVycm9yLm1lc3NhZ2UgOiBTdHJpbmcoZXJyb3IpfWApXHJcbiAgICAgIH1cclxuICAgIH1cclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NUU3Rlx1NjRBRFx1NEY1Q1x1NEUxQVx1N0VEM1x1Njc1Rlx1RkYxQlx1NTQwQ1x1NjgzN1x1NEUwRFx1NTE0MVx1OEJCOFx1NTZERVx1OEMwM1x1NUYwMlx1NUUzOFx1NUY3MVx1NTRDRFx1OTYxRlx1NTIxN1x1MzAwMlxyXG4gICAqIEBwYXJhbSBkb25lIFx1N0VEM1x1Njc1Rlx1NEZFMVx1NjA2Rlx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIGVtaXREb25lKGRvbmU6IEJhY2tmaWxsRG9uZSk6IHZvaWQge1xyXG4gICAgZm9yIChjb25zdCBjYiBvZiBkb25lQ2JzKSB7XHJcbiAgICAgIHRyeSB7XHJcbiAgICAgICAgY2IoZG9uZSlcclxuICAgICAgfSBjYXRjaCAoZXJyb3IpIHtcclxuICAgICAgICBsb2c/Lndhcm4oYFx1NTZERVx1ODg2NVx1N0VEM1x1Njc1Rlx1NTZERVx1OEMwM1x1NUYwMlx1NUUzOFx1RkYxQSR7ZXJyb3IgaW5zdGFuY2VvZiBFcnJvciA/IGVycm9yLm1lc3NhZ2UgOiBTdHJpbmcoZXJyb3IpfWApXHJcbiAgICAgIH1cclxuICAgIH1cclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1OEREMVx1NEUwMFx1NEUyQVx1NEYxQVx1OEJERFx1NzY4NFx1NTZERVx1ODg2NVx1RkYxQVx1N0ZGQlx1OTg3NSBcdTIxOTIgXHU1MTY1XHU1RTkzIFx1MjE5MiBcdTU0N0RcdTRFMkQvXHU1MjMwXHU1OTM0L1x1OEQ4NVx1OTY1MCBcdTIxOTIgXHU1MTk5XHU2RTM4XHU2ODA3XHU0RTBFXHU3RjNBXHU1M0UzXHUzMDAyXHJcbiAgICogQHBhcmFtIGpvYiBcdTRGMUFcdThCRERcdTRFMEVcdTUzOUZcdTU2RTBcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICAgKi9cclxuICBhc3luYyBmdW5jdGlvbiBiYWNrZmlsbENoYXQoam9iOiB7IGNoYXRJZDogc3RyaW5nOyByZWFzb246IEJhY2tmaWxsUmVhc29uIH0pOiBQcm9taXNlPHZvaWQ+IHtcclxuICAgIGNvbnN0IGNhcCA9IE1hdGgubWF4KDAsIGxpbWl0c1tqb2IucmVhc29uXSlcclxuICAgIGNvbnN0IGN1cnNvciA9IGN1cnNvcnMuZ2V0KGpvYi5jaGF0SWQpXHJcbiAgICAvKiogXHU2NzA5XHU2RTM4XHU2ODA3XHU2MjREXHU4QzA4XHU1Rjk3XHU0RTBBXHUzMDBDXHU1NDdEXHU0RTJEXHUzMDBEXHVGRjFCXHU2Q0ExXHU2NzA5XHU2RTM4XHU2ODA3XHU1QzMxXHU2NjJGXHU5OTk2XHU2QjIxXHU2Mzg4XHU0RTg4XHUzMDAyICovXHJcbiAgICBjb25zdCBoaXRNaWQgPSBjdXJzb3I/Lmxhc3RNaWQgPz8gbnVsbFxyXG4gICAgY29uc3QgY29sbGVjdGVkOiBGZWVkUmVjb3JkW10gPSBbXVxyXG4gICAgbGV0IHNlcTogbnVtYmVyIHwgdW5kZWZpbmVkXHJcbiAgICBsZXQgZmV0Y2hlZCA9IDBcclxuICAgIGxldCBoaXQgPSBmYWxzZVxyXG4gICAgbGV0IHJlYWNoZWRFbmQgPSBmYWxzZVxyXG5cclxuICAgIHdoaWxlIChmZXRjaGVkIDwgY2FwKSB7XHJcbiAgICAgIGlmIChyZXF1ZXN0cyA+IDApIGF3YWl0IHNsZWVwKHJlcXVlc3RJbnRlcnZhbE1zKVxyXG4gICAgICBjb25zdCBjb3VudCA9IE1hdGgubWluKHBhZ2VTaXplLCBjYXAgLSBmZXRjaGVkKVxyXG4gICAgICBsZXQgcGFnZTogSGlzdG9yeU1zZ1tdXHJcbiAgICAgIHRyeSB7XHJcbiAgICAgICAgcGFnZSA9IGF3YWl0IGZldGNoUGFnZShqb2IuY2hhdElkLCB7IHNlcSwgY291bnQgfSlcclxuICAgICAgICByZXF1ZXN0cyArPSAxXHJcbiAgICAgIH0gY2F0Y2ggKGVycm9yKSB7XHJcbiAgICAgICAgbG9nPy53YXJuKFxyXG4gICAgICAgICAgYFx1NTZERVx1ODg2NSAke2pvYi5jaGF0SWR9IFx1N0IyQyAke3JlcXVlc3RzICsgMX0gXHU2QjIxXHU4QkY3XHU2QzQyXHU1OTMxXHU4RDI1XHVGRjFBJHtlcnJvciBpbnN0YW5jZW9mIEVycm9yID8gZXJyb3IubWVzc2FnZSA6IFN0cmluZyhlcnJvcil9YCxcclxuICAgICAgICApXHJcbiAgICAgICAgcmV0dXJuXHJcbiAgICAgIH1cclxuXHJcbiAgICAgIGlmIChwYWdlLmxlbmd0aCA9PT0gMCkge1xyXG4gICAgICAgIHJlYWNoZWRFbmQgPSB0cnVlXHJcbiAgICAgICAgYnJlYWtcclxuICAgICAgfVxyXG5cclxuICAgICAgY29uc3QgcmVjb3JkcyA9IHBhZ2UubWFwKChtc2cpID0+IHRvRmVlZFJlY29yZChtc2csIGpvYi5jaGF0SWQsIGpvYi5yZWFzb24sIHsgc2VsZlVpbiB9KSlcclxuICAgICAgZmVlZC5hcHBlbmRJZkFic2VudChyZWNvcmRzKVxyXG4gICAgICBjb2xsZWN0ZWQucHVzaCguLi5yZWNvcmRzKVxyXG4gICAgICBmZXRjaGVkICs9IHBhZ2UubGVuZ3RoXHJcbiAgICAgIGVtaXQoeyBjaGF0SWQ6IGpvYi5jaGF0SWQsIGRvbmU6IGZldGNoZWQsIHRvdGFsOiBjYXAgfSlcclxuXHJcbiAgICAgIGlmIChoaXRNaWQgIT09IG51bGwgJiYgcGFnZS5zb21lKChtc2cpID0+IFN0cmluZyhtc2cubWVzc2FnZV9pZCA/PyBtc2cucmVhbF9pZCA/PyAnJykgPT09IGhpdE1pZCkpIHtcclxuICAgICAgICBoaXQgPSB0cnVlXHJcbiAgICAgICAgYnJlYWtcclxuICAgICAgfVxyXG5cclxuICAgICAgY29uc3QgbmV4dFNlcSA9IG9sZGVzdFNlcShwYWdlKVxyXG4gICAgICBpZiAocGFnZS5sZW5ndGggPCBjb3VudCB8fCBuZXh0U2VxID09PSBudWxsIHx8IG5leHRTZXEgPT09IHNlcSkge1xyXG4gICAgICAgIHJlYWNoZWRFbmQgPSB0cnVlXHJcbiAgICAgICAgYnJlYWtcclxuICAgICAgfVxyXG4gICAgICBzZXEgPSBuZXh0U2VxXHJcbiAgICB9XHJcblxyXG4gICAgLy8gXHU2Q0ExXHU1NDdEXHU0RTJEXHU2RTM4XHU2ODA3XHVGRjFBXHU4OTgxXHU0RTQ4XHU4RDg1XHU0RTg2XHU0RTBBXHU5NjUwXHVGRjBDXHU4OTgxXHU0RTQ4XHU3RjUxXHU1MTczXHU1QzMxXHU4RkQ5XHU0RTQ4XHU1OTFBXHVGRjBDXHU0RTI0XHU3OUNEXHU5MEZEXHU4OTgxXHU3NTU5XHU3NUQ1XHJcbiAgICBpZiAoIWhpdCkge1xyXG4gICAgICBpZiAoZmV0Y2hlZCA+PSBjYXApIHtcclxuICAgICAgICBnYXBzLnJlY29yZCh7IGNoYXRJZDogam9iLmNoYXRJZCwgYXQ6IG5vdygpLCByZWFzb246IEdBUF9SRUFTT04ubGltaXQsIGJmOiBqb2IucmVhc29uIH0pXHJcbiAgICAgIH0gZWxzZSBpZiAocmVhY2hlZEVuZCkge1xyXG4gICAgICAgIGdhcHMucmVjb3JkKHtcclxuICAgICAgICAgIGNoYXRJZDogam9iLmNoYXRJZCxcclxuICAgICAgICAgIGF0OiBub3coKSxcclxuICAgICAgICAgIHJlYXNvbjpcclxuICAgICAgICAgICAgaGl0TWlkID09PSBudWxsXHJcbiAgICAgICAgICAgICAgPyBqb2IucmVhc29uID09PSAnZ3JhbnQnXHJcbiAgICAgICAgICAgICAgICA/IEdBUF9SRUFTT04uZ3JhbnRFbmRcclxuICAgICAgICAgICAgICAgIDogR0FQX1JFQVNPTi5zdGFydEVuZFxyXG4gICAgICAgICAgICAgIDogR0FQX1JFQVNPTi5jdXJzb3JNaXNzLFxyXG4gICAgICAgICAgZnJvbU1pZDogaGl0TWlkLFxyXG4gICAgICAgICAgYmY6IGpvYi5yZWFzb24sXHJcbiAgICAgICAgfSlcclxuICAgICAgfVxyXG4gICAgfVxyXG5cclxuICAgIC8vIFx1NkUzOFx1NjgwN1x1NTNENlx1MzAwQ1x1NjcyQ1x1NkIyMVx1NjJDOVx1NTIzMFx1NzY4NFx1NjcwMFx1NjVCMFx1NEUwMFx1Njc2MVx1MzAwRFx1RkYxQVx1NEUwQlx1NkIyMVx1NUYwMFx1NjczQS9cdTkxQ0RcdThGREVcdTRFQ0VcdThGRDlcdTkxQ0NcdTVGODBcdTRFMEFcdTYzQTVcclxuICAgIGlmIChjb2xsZWN0ZWQubGVuZ3RoID4gMCkge1xyXG4gICAgICBsZXQgbmV3ZXN0ID0gY29sbGVjdGVkWzBdIGFzIEZlZWRSZWNvcmRcclxuICAgICAgZm9yIChjb25zdCByZWMgb2YgY29sbGVjdGVkKSBpZiAocmVjLmF0ID49IG5ld2VzdC5hdCkgbmV3ZXN0ID0gcmVjXHJcbiAgICAgIGN1cnNvcnMuc2V0KGpvYi5jaGF0SWQsIHsgbGFzdE1pZDogbmV3ZXN0Lm1pZCwgbGFzdFNlcTogbmV3ZXN0LnNlcSwgbGFzdEF0OiBuZXdlc3QuYXQgfSBzYXRpc2ZpZXMgQ3Vyc29yKVxyXG4gICAgfVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU4REQxXHU0RTAwXHU0RTJBXHU0RjVDXHU0RTFBXHVGRjFBXHU0RUZCXHU0RjU1XHU1RjAyXHU1RTM4XHU5MEZEXHU1M0VBXHU4QkIwXHU2NUU1XHU1RkQ3XHVGRjBDXHU0RkREXHU4QkMxXHU5NjFGXHU1MjE3XHU0RTBEXHU2NUFEXHUzMDAyXHJcbiAgICogQHBhcmFtIGpvYiBcdTRGNUNcdTRFMUFcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICAgKi9cclxuICBhc3luYyBmdW5jdGlvbiBydW4oam9iOiB7IGNoYXRJZDogc3RyaW5nOyByZWFzb246IEJhY2tmaWxsUmVhc29uIH0pOiBQcm9taXNlPHZvaWQ+IHtcclxuICAgIGxldCBlcnJvciA9IGZhbHNlXHJcbiAgICB0cnkge1xyXG4gICAgICBhd2FpdCBiYWNrZmlsbENoYXQoam9iKVxyXG4gICAgfSBjYXRjaCAoZXJyKSB7XHJcbiAgICAgIGVycm9yID0gdHJ1ZVxyXG4gICAgICBsb2c/Lndhcm4oYFx1NTZERVx1ODg2NSAke2pvYi5jaGF0SWR9IFx1NUYwMlx1NUUzOFx1RkYxQSR7ZXJyIGluc3RhbmNlb2YgRXJyb3IgPyBlcnIubWVzc2FnZSA6IFN0cmluZyhlcnIpfWApXHJcbiAgICB9IGZpbmFsbHkge1xyXG4gICAgICBlbWl0RG9uZSh7IGNoYXRJZDogam9iLmNoYXRJZCwgcmVhc29uOiBqb2IucmVhc29uLCBlcnJvciB9KVxyXG4gICAgfVxyXG4gIH1cclxuXHJcbiAgcmV0dXJuIHtcclxuICAgIGVucXVldWUoam9iOiB7IGNoYXRJZDogc3RyaW5nOyByZWFzb246IEJhY2tmaWxsUmVhc29uIH0pOiB2b2lkIHtcclxuICAgICAgdGFpbCA9IHRhaWwudGhlbigoKSA9PiBydW4oam9iKSlcclxuICAgIH0sXHJcblxyXG4gICAgb25Qcm9ncmVzcyhjYjogKHByb2dyZXNzOiBCYWNrZmlsbFByb2dyZXNzKSA9PiB2b2lkKTogdm9pZCB7XHJcbiAgICAgIHByb2dyZXNzQ2JzLnB1c2goY2IpXHJcbiAgICB9LFxyXG5cclxuICAgIG9uRG9uZShjYjogKGRvbmU6IEJhY2tmaWxsRG9uZSkgPT4gdm9pZCk6IHZvaWQge1xyXG4gICAgICBkb25lQ2JzLnB1c2goY2IpXHJcbiAgICB9LFxyXG5cclxuICAgIGFzeW5jIGlkbGUoKTogUHJvbWlzZTx2b2lkPiB7XHJcbiAgICAgIGF3YWl0IHRhaWxcclxuICAgIH0sXHJcbiAgfVxyXG59XHJcbiIsICIvLyBMdW1hIFx1MDBCNyBcdTZFMzhcdTY4MDdcdTRFMEVcdTdGM0FcdTUzRTNcdTc2ODRcdTVDMEZcdThCRkJcdTUxOTlcdTVDMDFcdTg4QzVcdUZGMDhcdTdFQUZcdTkwM0JcdThGOTFcdUZGMENcdTRFMERcdTRGOURcdThENTYgRFNIIC8gT25lQm90XHVGRjA5XHJcbi8vXHJcbi8vIFx1NEUyNFx1NEUyQVx1NjU4N1x1NEVGNlx1RkYxQVxyXG4vLyAgIGN1cnNvcnMuanNvbiAgXHU2QkNGXHU0RjFBXHU4QkREXHU0RTAwXHU2ODNDXHU2RTM4XHU2ODA3XHVGRjBDXHU1RTczXHU5NEZBXHU2MjEwIHsgXCJncm91cDoxMjNcIjogeyBsYXN0TWlkLCBsYXN0U2VxLCBsYXN0QXQgfSB9XHVGRjA4XHU4QkJFXHU4QkExIFx1MDBBNzUuM1x1RkYwOVxyXG4vLyAgIGdhcHMuanNvbiAgICAgXHU4ODY1XHU0RTBEXHU1NkRFXHU2NzY1XHU3Njg0XHU3RjNBXHU1M0UzXHU2NTcwXHU3RUM0XHVGRjBDXHU1NkRFXHU3QjU0XHUzMDBDXHU0RTNBXHU0RUMwXHU0RTQ4XHU2NkY0XHU2NUU5L1x1NjdEMFx1NkJCNVx1NjVGNlx1OTVGNFx1NkNBMVx1NjcwOVx1NEU4Nlx1MzAwRFx1RkYwOFx1OEJCRVx1OEJBMSBcdTAwQTc1LjRcdUZGMDlcclxuLy9cclxuLy8gXHU4QkZCXHU1MTk5XHU1M0UzXHU1Rjg0XHVGRjFBXHU4RjdEXHU1MTY1XHU0RTAwXHU2QjIxXHU4RkRCXHU1MTg1XHU1QjU4XHVGRjBDXHU2QkNGXHU2QjIxXHU1M0Q4XHU2NkY0XHU2NTc0XHU0RjUzXHU1MzlGXHU1QjUwXHU4NDNEXHU3NkQ4XHVGRjA4Y29yZS9zdG9yZS50cyBcdTc2ODQgd3JpdGVKc29uXHVGRjA5XHVGRjFCXHJcbi8vIFx1NjU4N1x1NEVGNlx1NTE5OVx1NTc0Rlx1NjVGNlx1NjMwOVx1N0E3QVx1NjU3MFx1NjM2RVx1NTkwNFx1NzQwNlx1NUU3Nlx1NTQ0QVx1OEI2Nlx1RkYwQ1x1OEZEQlx1N0EwQlx1NEUwRFx1NUQyOVx1MzAwMlxyXG5cclxuaW1wb3J0IHsgZXhpc3RzU3luYyB9IGZyb20gJ25vZGU6ZnMnXHJcbmltcG9ydCB7IGpvaW4gfSBmcm9tICdub2RlOnBhdGgnXHJcblxyXG5pbXBvcnQgdHlwZSB7IExvZ1NpbmsgfSBmcm9tICcuLi9jb3JlL2xvZ2dlci5qcydcclxuaW1wb3J0IHsgcmVhZEpzb24sIHdyaXRlSnNvbiB9IGZyb20gJy4uL2NvcmUvc3RvcmUuanMnXHJcbmltcG9ydCB0eXBlIHsgQ3Vyc29yLCBHYXAgfSBmcm9tICcuL3R5cGVzLmpzJ1xyXG5cclxuLyoqIFx1NkUzOFx1NjgwN1x1NTFGQVx1NTNFM1x1RkYxQVx1NTZERVx1ODg2NSB3b3JrZXIgXHU1M0VBXHU3NTI4IGdldCAvIHNldFx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIEN1cnNvclN0b3JlIHtcclxuICAvKiogXHU4QkZCXHU2N0QwXHU0RjFBXHU4QkREXHU3Njg0XHU2RTM4XHU2ODA3XHVGRjFCXHU2Q0ExXHU2NzA5XHU4RkQ0XHU1NkRFIG51bGxcdTMwMDIgKi9cclxuICBnZXQoY2hhdElkOiBzdHJpbmcpOiBDdXJzb3IgfCBudWxsXHJcbiAgLyoqIFx1NTE5OVx1NjdEMFx1NEYxQVx1OEJERFx1NkUzOFx1NjgwN1x1NUU3Nlx1ODQzRFx1NzZEOFx1MzAwMiAqL1xyXG4gIHNldChjaGF0SWQ6IHN0cmluZywgY3Vyc29yOiBDdXJzb3IpOiB2b2lkXHJcbiAgLyoqIFx1NTIyMFx1NjM4OVx1NjdEMFx1NEYxQVx1OEJERFx1NkUzOFx1NjgwN1x1NUU3Nlx1ODQzRFx1NzZEOFx1RkYxQlx1NjcyQ1x1Njc2NVx1NkNBMVx1NjcwOVx1NUMzMVx1OEZENFx1NTZERSBmYWxzZVx1MzAwMiAqL1xyXG4gIHJlbW92ZShjaGF0SWQ6IHN0cmluZyk6IGJvb2xlYW5cclxuICAvKiogXHU1MjE3XHU1MUZBXHU1MTY4XHU5MEU4XHU2RTM4XHU2ODA3XHVGRjBDXHU2MzA5IGxhc3RBdCBcdTk2NERcdTVFOEZcdUZGMDhcdTY3MDBcdThGRDFcdTZEM0JcdThEQzNcdTU3MjhcdTUyNERcdUZGMENcdTRGOUJcdTVGMDBcdTY3M0FcdTU2REVcdTg4NjVcdTYzOTJcdTRGMThcdTUxNDhcdTdFQTdcdUZGMDlcdTMwMDIgKi9cclxuICBsaXN0KCk6IEFycmF5PHsgY2hhdElkOiBzdHJpbmcgfSAmIEN1cnNvcj5cclxufVxyXG5cclxuLyoqIFx1N0YzQVx1NTNFM1x1NTFGQVx1NTNFM1x1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIEdhcFN0b3JlIHtcclxuICAvKiogXHU4RkZEXHU1MkEwXHU0RTAwXHU2NzYxXHU3RjNBXHU1M0UzXHU1RTc2XHU4NDNEXHU3NkQ4XHUzMDAyICovXHJcbiAgcmVjb3JkKGdhcDogR2FwKTogdm9pZFxyXG4gIC8qKiBcdTZFMDVcdTdBN0FcdTY3RDBcdTRGMUFcdThCRERcdTc2ODRcdTdGM0FcdTUzRTNcdTVFNzZcdTg0M0RcdTc2RDhcdUZGMENcdThGRDRcdTU2REVcdTUyMjBcdTYzODlcdTc2ODRcdTY3NjFcdTY1NzBcdTMwMDIgKi9cclxuICBjbGVhcihjaGF0SWQ6IHN0cmluZyk6IG51bWJlclxyXG4gIC8qKiBcdTUyMTdcdTUxRkFcdTdGM0FcdTUzRTNcdUZGMDhcdTUzRUZcdTYzMDlcdTRGMUFcdThCRERcdThGQzdcdTZFRTRcdUZGMDlcdUZGMENcdTYzMDkgYXQgXHU1MzQ3XHU1RThGXHUzMDAyICovXHJcbiAgbGlzdChjaGF0SWQ/OiBzdHJpbmcpOiBHYXBbXVxyXG59XHJcblxyXG4vKiogXHU2MjUzXHU1RjAwXHU2RTM4XHU2ODA3IC8gXHU3RjNBXHU1M0UzXHU1QjU4XHU1MEE4XHU5NzAwXHU4OTgxXHU3Njg0XHU0RjlEXHU4RDU2XHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgU3RvcmVPcHRpb25zIHtcclxuICAvKiogXHU2M0QyXHU0RUY2XHU2NTcwXHU2MzZFXHU2ODM5XHU3NkVFXHU1RjU1XHVGRjA4Y3Vyc29ycy5qc29uIC8gZ2Fwcy5qc29uIFx1NzZGNFx1NjNBNVx1ODQzRFx1NTcyOFx1NUI4M1x1NEUwQlx1OTc2Mlx1RkYwOVx1MzAwMiAqL1xyXG4gIGRhdGFEaXI6IHN0cmluZ1xyXG4gIC8qKiBcdTY1RTVcdTVGRDdcdTUxRkFcdTUzRTNcdUZGMUFcdTY1ODdcdTRFRjZcdTUxOTlcdTU3NEZcdTY1RjZcdTU0NEFcdThCNjZcdTMwMDIgKi9cclxuICBsb2c/OiBMb2dTaW5rXHJcbn1cclxuXHJcbi8qKiBcdTZFMzhcdTY4MDdcdTY1ODdcdTRFRjZcdTUxODVcdTVCQjlcdUZGMUFcdTVFNzNcdTk0RkFcdTc2ODQgY2hhdElkIFx1MjE5MiBDdXJzb3JcdTMwMDIgKi9cclxudHlwZSBDdXJzb3JGaWxlID0gUmVjb3JkPHN0cmluZywgdW5rbm93bj5cclxuXHJcbi8qKiBcdTdGM0FcdTUzRTNcdTY1ODdcdTRFRjZcdTUxODVcdTVCQjlcdUZGMUFcdTRFMDBcdTRFMkFcdTY1NzBcdTdFQzRcdTMwMDIgKi9cclxuaW50ZXJmYWNlIEdhcEZpbGUge1xyXG4gIGdhcHM/OiB1bmtub3duXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTYyOEFcdTY3MkFcdTc3RTVcdTUwM0NcdTY1MzZcdTdBODRcdTYyMTBcdTY3MDlcdTk2NTBcdTY1NzBcdTVCNTdcdUZGMENcdTk3NUVcdTY1NzBcdTVCNTdcdThGRDRcdTU2REUgbnVsbFx1MzAwMlxyXG4gKiBAcGFyYW0gdmFsdWUgXHU1MzlGXHU1OUNCXHU1MDNDXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NjU3MFx1NUI1N1x1NjIxNiBudWxsXHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiBudW1iZXJPck51bGwodmFsdWU6IHVua25vd24pOiBudW1iZXIgfCBudWxsIHtcclxuICByZXR1cm4gdHlwZW9mIHZhbHVlID09PSAnbnVtYmVyJyAmJiBOdW1iZXIuaXNGaW5pdGUodmFsdWUpID8gdmFsdWUgOiBudWxsXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTYyOEFcdTY1ODdcdTRFRjZcdTkxQ0NcdTc2ODRcdTRFMDBcdTY4M0NcdTY1MzZcdTdBODRcdTYyMTAgQ3Vyc29yXHVGRjBDXHU1QjU3XHU2QkI1XHU3QzdCXHU1NzhCXHU0RTBEXHU1QkY5XHU0RTAwXHU1RjhCXHU2MzA5XHU5RUQ4XHU4QkE0XHU1MDNDXHUzMDAyXHJcbiAqIEBwYXJhbSByYXcgXHU1MzlGXHU1OUNCXHU1MDNDXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NjUzNlx1N0E4NFx1NTQwRVx1NzY4NFx1NkUzOFx1NjgwN1x1MzAwMlxyXG4gKi9cclxuZnVuY3Rpb24gbm9ybWFsaXplQ3Vyc29yKHJhdzogdW5rbm93bik6IEN1cnNvciB7XHJcbiAgY29uc3Qgc3JjID0gKHJhdyAmJiB0eXBlb2YgcmF3ID09PSAnb2JqZWN0JyA/IHJhdyA6IHt9KSBhcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPlxyXG4gIHJldHVybiB7XHJcbiAgICBsYXN0TWlkOiB0eXBlb2Ygc3JjLmxhc3RNaWQgPT09ICdzdHJpbmcnICYmIHNyYy5sYXN0TWlkICE9PSAnJyA/IHNyYy5sYXN0TWlkIDogbnVsbCxcclxuICAgIGxhc3RTZXE6IG51bWJlck9yTnVsbChzcmMubGFzdFNlcSksXHJcbiAgICBsYXN0QXQ6IG51bWJlck9yTnVsbChzcmMubGFzdEF0KSA/PyAwLFxyXG4gIH1cclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NjI4QVx1NjU4N1x1NEVGNlx1OTFDQ1x1NzY4NFx1NEUwMFx1Njc2MVx1NjUzNlx1N0E4NFx1NjIxMCBHYXBcdUZGMENcdTdGM0FcdTUxNzNcdTk1MkVcdTVCNTdcdTZCQjVcdTc2ODRcdTc2RjRcdTYzQTVcdTRFMjJcdTVGMDNcdUZGMDhcdThGRDRcdTU2REUgbnVsbFx1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gcmF3IFx1NTM5Rlx1NTlDQlx1NTAzQ1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTdGM0FcdTUzRTNcdTYyMTYgbnVsbFx1MzAwMlxyXG4gKi9cclxuZnVuY3Rpb24gbm9ybWFsaXplR2FwKHJhdzogdW5rbm93bik6IEdhcCB8IG51bGwge1xyXG4gIGlmICghcmF3IHx8IHR5cGVvZiByYXcgIT09ICdvYmplY3QnKSByZXR1cm4gbnVsbFxyXG4gIGNvbnN0IHNyYyA9IHJhdyBhcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPlxyXG4gIGlmICh0eXBlb2Ygc3JjLmNoYXRJZCAhPT0gJ3N0cmluZycgfHwgc3JjLmNoYXRJZCA9PT0gJycpIHJldHVybiBudWxsXHJcbiAgaWYgKHR5cGVvZiBzcmMucmVhc29uICE9PSAnc3RyaW5nJykgcmV0dXJuIG51bGxcclxuICBpZiAodHlwZW9mIHNyYy5hdCAhPT0gJ251bWJlcicgfHwgIU51bWJlci5pc0Zpbml0ZShzcmMuYXQpKSByZXR1cm4gbnVsbFxyXG4gIGNvbnN0IGJmID0gc3JjLmJmID09PSAnZ3JhbnQnIHx8IHNyYy5iZiA9PT0gJ3Jlc3RhcnQnIHx8IHNyYy5iZiA9PT0gJ3JlY29ubmVjdCcgPyBzcmMuYmYgOiAnZ3JhbnQnXHJcbiAgcmV0dXJuIHtcclxuICAgIGNoYXRJZDogc3JjLmNoYXRJZCxcclxuICAgIGF0OiBzcmMuYXQsXHJcbiAgICByZWFzb246IHNyYy5yZWFzb24sXHJcbiAgICBmcm9tTWlkOiB0eXBlb2Ygc3JjLmZyb21NaWQgPT09ICdzdHJpbmcnID8gc3JjLmZyb21NaWQgOiBudWxsLFxyXG4gICAgYmYsXHJcbiAgICBmcm9tQXQ6IG51bWJlck9yTnVsbChzcmMuZnJvbUF0KSxcclxuICAgIHRvQXQ6IG51bWJlck9yTnVsbChzcmMudG9BdCksXHJcbiAgfVxyXG59XHJcblxyXG4vKipcclxuICogXHU2MjUzXHU1RjAwXHU2RTM4XHU2ODA3XHU1QjU4XHU1MEE4XHVGRjFBXHU1NDJGXHU1MkE4XHU2NUY2XHU4RjdEXHU1MTY1IGN1cnNvcnMuanNvblx1RkYwQ1x1NTNEOFx1NjZGNFx1NTM3M1x1NjU3NFx1NEY1M1x1ODQzRFx1NzZEOFx1MzAwMlxyXG4gKiBAcGFyYW0gb3B0aW9ucyBcdTg5QzEgU3RvcmVPcHRpb25zXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NkUzOFx1NjgwN1x1NTFGQVx1NTNFM1x1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIG9wZW5DdXJzb3JzKG9wdGlvbnM6IFN0b3JlT3B0aW9ucyk6IEN1cnNvclN0b3JlIHtcclxuICBjb25zdCBmaWxlID0gam9pbihvcHRpb25zLmRhdGFEaXIsICdjdXJzb3JzLmpzb24nKVxyXG4gIGNvbnN0IGZhbGxiYWNrOiBDdXJzb3JGaWxlID0ge31cclxuICBjb25zdCByYXcgPSByZWFkSnNvbjxDdXJzb3JGaWxlPihmaWxlLCBmYWxsYmFjaylcclxuICBpZiAocmF3ID09PSBmYWxsYmFjayAmJiBleGlzdHNTeW5jKGZpbGUpKSBvcHRpb25zLmxvZz8ud2FybihgY3Vyc29ycy5qc29uIFx1OEJGQlx1NTNENlx1NTkzMVx1OEQyNVx1RkYwQ1x1NURGMlx1NjMwOVx1N0E3QVx1NkUzOFx1NjgwN1x1NTkwNFx1NzQwNlx1RkYxQSR7ZmlsZX1gKVxyXG5cclxuICAvKiogXHU1MTg1XHU1QjU4XHU3MEVEXHU2NTcwXHU2MzZFXHVGRjFBd29ya2VyIFx1NkJDRlx1OTg3NVx1OTBGRFx1ODk4MSBnZXRcdUZGMENcdTRFMERcdTc4QjBcdTc4QzFcdTc2RDhcdTMwMDIgKi9cclxuICBjb25zdCB0YWJsZSA9IG5ldyBNYXA8c3RyaW5nLCBDdXJzb3I+KClcclxuICBmb3IgKGNvbnN0IFtjaGF0SWQsIHZhbHVlXSBvZiBPYmplY3QuZW50cmllcyhyYXcgPz8ge30pKSB0YWJsZS5zZXQoY2hhdElkLCBub3JtYWxpemVDdXJzb3IodmFsdWUpKVxyXG5cclxuICAvKipcclxuICAgKiBcdTYyOEFcdTUxODVcdTVCNThcdTY1NzRcdTRGNTNcdTUxOTlcdTYyMTAgY3Vyc29ycy5qc29uXHVGRjA4XHU1MzlGXHU1QjUwXHU1MTk5XHVGRjA5XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gcGVyc2lzdCgpOiB2b2lkIHtcclxuICAgIGNvbnN0IG91dDogUmVjb3JkPHN0cmluZywgQ3Vyc29yPiA9IHt9XHJcbiAgICBmb3IgKGNvbnN0IFtjaGF0SWQsIGN1cnNvcl0gb2YgdGFibGUpIG91dFtjaGF0SWRdID0gY3Vyc29yXHJcbiAgICB3cml0ZUpzb24oZmlsZSwgb3V0KVxyXG4gIH1cclxuXHJcbiAgcmV0dXJuIHtcclxuICAgIGdldChjaGF0SWQ6IHN0cmluZyk6IEN1cnNvciB8IG51bGwge1xyXG4gICAgICByZXR1cm4gdGFibGUuZ2V0KGNoYXRJZCkgPz8gbnVsbFxyXG4gICAgfSxcclxuXHJcbiAgICBzZXQoY2hhdElkOiBzdHJpbmcsIGN1cnNvcjogQ3Vyc29yKTogdm9pZCB7XHJcbiAgICAgIHRhYmxlLnNldChjaGF0SWQsIG5vcm1hbGl6ZUN1cnNvcihjdXJzb3IpKVxyXG4gICAgICBwZXJzaXN0KClcclxuICAgIH0sXHJcblxyXG4gICAgcmVtb3ZlKGNoYXRJZDogc3RyaW5nKTogYm9vbGVhbiB7XHJcbiAgICAgIGlmICghdGFibGUuZGVsZXRlKGNoYXRJZCkpIHJldHVybiBmYWxzZVxyXG4gICAgICBwZXJzaXN0KClcclxuICAgICAgcmV0dXJuIHRydWVcclxuICAgIH0sXHJcblxyXG4gICAgbGlzdCgpOiBBcnJheTx7IGNoYXRJZDogc3RyaW5nIH0gJiBDdXJzb3I+IHtcclxuICAgICAgcmV0dXJuIFsuLi50YWJsZS5lbnRyaWVzKCldLm1hcCgoW2NoYXRJZCwgY3Vyc29yXSkgPT4gKHsgY2hhdElkLCAuLi5jdXJzb3IgfSkpLnNvcnQoKGEsIGIpID0+IGIubGFzdEF0IC0gYS5sYXN0QXQpXHJcbiAgICB9LFxyXG4gIH1cclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NjI1M1x1NUYwMFx1N0YzQVx1NTNFM1x1NUI1OFx1NTBBOFx1RkYxQVx1NTQyRlx1NTJBOFx1NjVGNlx1OEY3RFx1NTE2NSBnYXBzLmpzb25cdUZGMENcdThGRkRcdTUyQTBcdTUzNzNcdTY1NzRcdTRGNTNcdTg0M0RcdTc2RDhcdTMwMDJcclxuICogQHBhcmFtIG9wdGlvbnMgXHU4OUMxIFN0b3JlT3B0aW9uc1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTdGM0FcdTUzRTNcdTUxRkFcdTUzRTNcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBvcGVuR2FwcyhvcHRpb25zOiBTdG9yZU9wdGlvbnMpOiBHYXBTdG9yZSB7XHJcbiAgY29uc3QgZmlsZSA9IGpvaW4ob3B0aW9ucy5kYXRhRGlyLCAnZ2Fwcy5qc29uJylcclxuICBjb25zdCBmYWxsYmFjazogR2FwRmlsZSA9IHsgZ2FwczogW10gfVxyXG4gIGNvbnN0IHJhdyA9IHJlYWRKc29uPEdhcEZpbGU+KGZpbGUsIGZhbGxiYWNrKVxyXG4gIGlmIChyYXcgPT09IGZhbGxiYWNrICYmIGV4aXN0c1N5bmMoZmlsZSkpIG9wdGlvbnMubG9nPy53YXJuKGBnYXBzLmpzb24gXHU4QkZCXHU1M0Q2XHU1OTMxXHU4RDI1XHVGRjBDXHU1REYyXHU2MzA5XHU3QTdBXHU3RjNBXHU1M0UzXHU1OTA0XHU3NDA2XHVGRjFBJHtmaWxlfWApXHJcblxyXG4gIC8qKiBcdTUxODVcdTVCNThcdTkxQ0NcdTc2ODRcdTdGM0FcdTUzRTNcdTUyMTdcdTg4NjhcdUZGMDhcdTYzMDlcdThGRkRcdTUyQTBcdTk4N0FcdTVFOEZcdUZGMDlcdTMwMDIgKi9cclxuICBjb25zdCBpdGVtczogR2FwW10gPSBbXVxyXG4gIGlmIChBcnJheS5pc0FycmF5KHJhdz8uZ2FwcykpIHtcclxuICAgIGZvciAoY29uc3QgdmFsdWUgb2YgcmF3LmdhcHMpIHtcclxuICAgICAgY29uc3QgZ2FwID0gbm9ybWFsaXplR2FwKHZhbHVlKVxyXG4gICAgICBpZiAoZ2FwKSBpdGVtcy5wdXNoKGdhcClcclxuICAgIH1cclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NjI4QVx1NTE4NVx1NUI1OFx1NjU3NFx1NEY1M1x1NTE5OVx1NjIxMCBnYXBzLmpzb25cdUZGMDhcdTUzOUZcdTVCNTBcdTUxOTlcdUZGMDlcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBwZXJzaXN0KCk6IHZvaWQge1xyXG4gICAgd3JpdGVKc29uKGZpbGUsIHsgZ2FwczogaXRlbXMgfSlcclxuICB9XHJcblxyXG4gIHJldHVybiB7XHJcbiAgICByZWNvcmQoZ2FwOiBHYXApOiB2b2lkIHtcclxuICAgICAgY29uc3Qgbm9ybWFsaXplZCA9IG5vcm1hbGl6ZUdhcChnYXApXHJcbiAgICAgIGlmIChub3JtYWxpemVkID09PSBudWxsKSByZXR1cm5cclxuICAgICAgaXRlbXMucHVzaChub3JtYWxpemVkKVxyXG4gICAgICBwZXJzaXN0KClcclxuICAgIH0sXHJcblxyXG4gICAgY2xlYXIoY2hhdElkOiBzdHJpbmcpOiBudW1iZXIge1xyXG4gICAgICBsZXQgcmVtb3ZlZCA9IDBcclxuICAgICAgZm9yIChsZXQgaSA9IGl0ZW1zLmxlbmd0aCAtIDE7IGkgPj0gMDsgaSAtPSAxKSB7XHJcbiAgICAgICAgaWYgKGl0ZW1zW2ldPy5jaGF0SWQgIT09IGNoYXRJZCkgY29udGludWVcclxuICAgICAgICBpdGVtcy5zcGxpY2UoaSwgMSlcclxuICAgICAgICByZW1vdmVkICs9IDFcclxuICAgICAgfVxyXG4gICAgICBpZiAocmVtb3ZlZCA+IDApIHBlcnNpc3QoKVxyXG4gICAgICByZXR1cm4gcmVtb3ZlZFxyXG4gICAgfSxcclxuXHJcbiAgICBsaXN0KGNoYXRJZD86IHN0cmluZyk6IEdhcFtdIHtcclxuICAgICAgY29uc3Qgb3V0ID0gY2hhdElkID09PSB1bmRlZmluZWQgPyBbLi4uaXRlbXNdIDogaXRlbXMuZmlsdGVyKChnYXApID0+IGdhcC5jaGF0SWQgPT09IGNoYXRJZClcclxuICAgICAgcmV0dXJuIG91dC5zb3J0KChhLCBiKSA9PiBhLmF0IC0gYi5hdClcclxuICAgIH0sXHJcbiAgfVxyXG59XHJcbiIsICIvLyBMdW1hIFx1MDBCNyBmZWVkIFx1NUI1OFx1NTBBOFx1RkYxQVx1NjM4OFx1Njc0M1x1NEYxQVx1OEJERFx1NzY4NFx1NTE2OFx1OTFDRlx1NEU4Qlx1NEVGNlx1RkYwQ1x1NjMwOVx1NTkyOVx1NTIwNlx1NzI0NyBhcHBlbmQtb25seVx1RkYwOFx1NjcyQ1x1NUM0Mlx1NEUwRFx1NEY5RFx1OEQ1NiBEU0ggLyBPbmVCb3RcdUZGMDlcclxuLy9cclxuLy8gXHU4QkJFXHU4QkExXHU4OUMxXHUzMDBBUVEgXHU2RDg4XHU2MDZGXHU2M0E1XHU2NTM2XHU0RTBFXHU1QjU4XHU1MEE4XHU2NzNBXHU1MjM2XHUzMDBCXHUwMEE3XHU0RTA5XHVGRjFBXHJcbi8vICAgLSBcdTRFMDBcdTg4NENcdTRFMDBcdTY3NjEgSlNPTlx1RkYwQ1x1ODQzRFx1NTcyOCA8ZGF0YURpcj4vZmVlZC9ZWVlZLU1NLURELmpzb25sXHVGRjBDXHU2MzA5XHU1MTk5XHU1MTY1XHU2NUY2XHU1MjNCXHU1MjA2XHU3MjQ3XHVGRjFCXHJcbi8vICAgLSBcdTg0M0RcdTc2RDhcdTk4N0FcdTVFOEZcdTY2MkZcdTUyMzBcdThGQkVcdTk4N0FcdTVFOEZcdUZGMENcdThCRkJcdTUzRDZcdTdBRUZcdTRFMDBcdTVGOEJcdTYzMDkgYXQgXHU2MzkyXHU1RThGXHVGRjA4XHU1NkRFXHU4ODY1XHU0RjFBXHU2M0QyXHU1MTY1XHU2NkY0XHU2NUU5XHU3Njg0XHU2RDg4XHU2MDZGXHVGRjA5XHVGRjFCXHJcbi8vICAgLSBcdTVFNDJcdTdCNDkga2V5ID0gY2hhdElkICsgJyMnICsgKG1pZCB8fCBzZXEgfHwgc2hhMShhdHx1aWR8dGV4dCkpXHVGRjBDXHU1NkRFXHU4ODY1XHU0RTBFXHU1QjlFXHU2NUY2XHU2RDQxXHU1RkM1XHU3MTM2XHU5MUNEXHU1M0UwXHVGRjFCXHJcbi8vICAgLSBcdTUxODVcdTVCNThcdTdGMTNcdTUxQjJcdTYyNzlcdTkxQ0ZcdTUxOTlcdUZGMDgyMDBtcyBcdTYyMTYgNTAgXHU2NzYxXHVGRjA5XHVGRjBDZmx1c2ggXHU4RDIzXHU0RUZCXHU0RUE0XHU3RUQ5XHU1QkJGXHU0RTNCXHU3NTFGXHU1NDdEXHU1NDY4XHU2NzFGXHVGRjBDXHU0RTBEXHU2MzAyIHByb2Nlc3Mub24oJ2V4aXQnKVx1RkYxQlxyXG4vLyAgIC0gXHU1NDJGXHU1MkE4XHU2NUY2XHU3RUQ5XHUzMDBDXHU2Q0ExXHU2NzA5XHU2MzYyXHU4ODRDXHU3RUQzXHU1QzNFXHUzMDBEXHU3Njg0XHU1MjA2XHU3MjQ3XHU4ODY1XHU0RTAwXHU0RTJBICdcXG4nXHVGRjBDXHU5MDdGXHU1MTREXHU1RDI5XHU2RTgzXHU3NTU5XHU0RTBCXHU3Njg0XHU1MzRBXHU4ODRDXHU1NDFFXHU2Mzg5XHU5MUNEXHU1NDJGXHU1NDBFXHU3Njg0XHU3QjJDXHU0RTAwXHU2NzYxXHU4QkIwXHU1RjU1XHVGRjFCXHJcbi8vICAgLSBcdTUzNTVcdThGREJcdTdBMEJcdTUxOTlcdTUwNDdcdThCQkVcdUZGMUFcdTU5MUFcdTVCOUVcdTRGOEJcdTRGMUFcdTY0OUVcdTVFNDJcdTdCNDlcdTdEMjJcdTVGMTVcdUZGMENcdTY3MkNcdTVDNDJcdTRFMERcdTUwNUFcdTUyMDZcdTVFMDNcdTVGMEZcdTMwMDJcclxuXHJcbmltcG9ydCB7IGNyZWF0ZUhhc2ggfSBmcm9tICdub2RlOmNyeXB0bydcclxuaW1wb3J0IHtcclxuICBjbG9zZVN5bmMsXHJcbiAgbWtkaXJTeW5jLFxyXG4gIG9wZW5TeW5jLFxyXG4gIHJlYWRGaWxlU3luYyxcclxuICByZWFkZGlyU3luYyxcclxuICByZWFkU3luYyxcclxuICByZW5hbWVTeW5jLFxyXG4gIHN0YXRTeW5jLFxyXG4gIHVubGlua1N5bmMsXHJcbiAgd3JpdGVGaWxlU3luYyxcclxuICB3cml0ZVN5bmMsXHJcbn0gZnJvbSAnbm9kZTpmcydcclxuaW1wb3J0IHsgYXBwZW5kRmlsZSB9IGZyb20gJ25vZGU6ZnMvcHJvbWlzZXMnXHJcbmltcG9ydCB7IGpvaW4gfSBmcm9tICdub2RlOnBhdGgnXHJcblxyXG5pbXBvcnQgdHlwZSB7IExvZ1NpbmsgfSBmcm9tICcuLi9jb3JlL2xvZ2dlci5qcydcclxuaW1wb3J0IHR5cGUgeyBGZWVkUmVjb3JkIH0gZnJvbSAnLi90eXBlcy5qcydcclxuXHJcbi8qKiBcdTY1RTVcdTUyMDZcdTcyNDdcdTY1ODdcdTRFRjZcdTU0MERcdUZGMUFmZWVkL1lZWVktTU0tREQuanNvbmxcdTMwMDIgKi9cclxuY29uc3QgU0hBUkRfUEFUVEVSTiA9IC9eXFxkezR9LVxcZHsyfS1cXGR7Mn1cXC5qc29ubCQvXHJcblxyXG4vKiogXHU1NDJGXHU1MkE4XHU2NUY2XHU5MUNEXHU1RUZBXHU1RTQyXHU3QjQ5XHU3RDIyXHU1RjE1XHU1NkRFXHU2NTNFXHU3Njg0XHU2NzAwXHU4RkQxXHU1OTI5XHU2NTcwXHUzMDAyICovXHJcbmNvbnN0IElOREVYX0RBWVMgPSAyXHJcblxyXG4vKiogXHU4QkZCXHU1M0Q2XHU2NUY2XHU3QjVCXHU5MDA5XHU3NTI4XHU3Njg0XHU0RTAwXHU3RUM0XHU2NzYxXHU0RUY2XHVGRjA4XHU1MTY4XHU5MEU4XHU1M0VGXHU5MDA5XHVGRjBDXHU5MEZEXHU3RUQ5XHU1QzMxXHU2NjJGXHU0RUE0XHU5NkM2XHVGRjA5XHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgUmVhZE9wdGlvbnMge1xyXG4gIC8qKiBcdThENzdcdTU5Q0JcdTRFOEJcdTRFRjZcdTY1RjZcdTk1RjRcdUZGMDhcdTU0MkJcdUZGMDlcdTMwMDIgKi9cclxuICBmcm9tQXQ/OiBudW1iZXJcclxuICAvKiogXHU3RUQzXHU2NzVGXHU0RThCXHU0RUY2XHU2NUY2XHU5NUY0XHVGRjA4XHU1NDJCXHVGRjA5XHUzMDAyICovXHJcbiAgdG9BdD86IG51bWJlclxyXG4gIC8qKiBcdTUzRUFcdTUzRDZcdTYzMDkgYXQgXHU1MzQ3XHU1RThGXHU1NDBFXHU3Njg0XHU2NzAwXHU1NDBFIGxpbWl0IFx1Njc2MVx1RkYwOFx1NTM3M1x1MzAwQ1x1NjcwMFx1OEZEMSBOIFx1Njc2MVx1MzAwRFx1RkYwOVx1MzAwMiAqL1xyXG4gIGxpbWl0PzogbnVtYmVyXHJcbn1cclxuXHJcbi8qKiBmZWVkIFx1NTFGQVx1NTNFM1x1RkYxQVx1NTE5OVx1NTE2NVx1MzAwMVx1OEJGQlx1NTNENlx1MzAwMVx1NjRBNFx1NTZERVx1NTg5M1x1Nzg5MVx1MzAwMVx1NTIzN1x1NzZEOFx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIEZlZWQge1xyXG4gIC8qKiBcdTVCOUVcdTY1RjZcdThERUZcdTVGODRcdUZGMUFcdTUzQkJcdTkxQ0RcdTU0MEVcdThGREJcdTdGMTNcdTUxQjJcdUZGMENcdThGRDRcdTU2REVcdTY1QjBcdTU4OUVcdTY3NjFcdTY1NzBcdUZGMDhcdTVFNDJcdTdCNDlcdTU0N0RcdTRFMkRcdTRFMERcdThCQTFcdUZGMDlcdTMwMDIgKi9cclxuICBhcHBlbmQocmVjczogRmVlZFJlY29yZFtdKTogbnVtYmVyXHJcbiAgLyoqIFx1NTZERVx1ODg2NVx1OERFRlx1NUY4NFx1RkYxQVx1NTQwQ1x1NEUwQVx1RkYwQ1x1OEJFRFx1NEU0OVx1NEUwQVx1NUYzQVx1OEMwM1x1MzAwQ1x1NURGMlx1N0VDRlx1NjcwOVx1NUMzMVx1OERGM1x1OEZDN1x1MzAwRFx1MzAwMiAqL1xyXG4gIGFwcGVuZElmQWJzZW50KHJlY3M6IEZlZWRSZWNvcmRbXSk6IG51bWJlclxyXG4gIC8qKiBcdTYzMDlcdTRGMUFcdThCRERcdThCRkJcdTUzRDZcdUZGMUFcdTUzRUFcdTYzMDkgY2hhdElkIFx1OEZDN1x1NkVFNFx1RkYwQ1x1OEY5M1x1NTFGQVx1NEUwMFx1NUY4Qlx1NjMwOSBhdCBcdTUzNDdcdTVFOEZcdTMwMDIgKi9cclxuICByZWFkKGNoYXRJZDogc3RyaW5nLCBvcHRzPzogUmVhZE9wdGlvbnMpOiBGZWVkUmVjb3JkW11cclxuICAvKiogXHU2NEE0XHU1NkRFXHU1ODkzXHU3ODkxXHVGRjFBXHU2MjhBXHU4QkU1XHU0RjFBXHU4QkREXHU4QkU1IG1pZCBcdTc2ODRcdTg4NENcdTY1MzlcdTYyMTAgcmVjYWxsZWQ6dHJ1ZVx1RkYwQ1x1NTM5Rlx1NjU4N1x1NEZERFx1NzU1OVx1RkYxQlx1NjI3RVx1NEUwRFx1NTIzMFx1OEZENFx1NTZERSBmYWxzZVx1MzAwMiAqL1xyXG4gIG1hcmtSZWNhbGxlZChjaGF0SWQ6IHN0cmluZywgbWlkOiBzdHJpbmcpOiBib29sZWFuXHJcbiAgLyoqIFx1NjMwOVx1NEYxQVx1OEJERFx1NkUwNVx1OTY2NFx1RkYxQVx1OTFDRFx1NTE5OVx1NjVFNVx1NTIwNlx1NzI0N1x1NTI1NFx1OTY2NFx1OEJFNVx1NEYxQVx1OEJERFx1NzY4NFx1ODg0Q1x1RkYwOFx1NTE0OFx1NTE5OVx1NEUzNFx1NjVGNlx1NjU4N1x1NEVGNlx1NTE4RFx1NjUzOVx1NTQwRFx1RkYwOVx1RkYwQ1x1OEZENFx1NTZERVx1NTIyMFx1OTY2NFx1Njc2MVx1NjU3MFx1MzAwMiAqL1xyXG4gIHJlbW92ZUNoYXQoY2hhdElkOiBzdHJpbmcpOiBQcm9taXNlPG51bWJlcj5cclxuICAvKiogXHU2MjhBXHU3RjEzXHU1MUIyXHU1MTY4XHU5MEU4XHU4NDNEXHU3NkQ4XHVGRjA4XHU1RTc2XHU1M0QxXHU4QzAzXHU3NTI4XHU4MUVBXHU1MkE4XHU2MzkyXHU5NjFGXHVGRjBDXHU3QjQ5XHU3Njg0XHU2NjJGXHU5NjFGXHU1MjE3XHU1QzNFXHVGRjA5XHUzMDAyICovXHJcbiAgZmx1c2goKTogUHJvbWlzZTx2b2lkPlxyXG4gIC8qKiBcdThGRDBcdTg4NENcdTY1RjZcdTRGNTNcdTY4QzBcdTY1NzBcdTVCNTdcdUZGMUFcdThCRkJcdTUzRDZcdTkwNDdcdTUyMzBcdTc2ODRcdTU3NEZcdTg4NENcdTY1NzBcdTMwMDFcdTY3MkFcdTg0M0RcdTc2RDhcdTY3NjFcdTY1NzBcdTMwMDFcdTY1RTVcdTUyMDZcdTcyNDdcdTRFMkFcdTY1NzBcdTMwMDIgKi9cclxuICBzdGF0cygpOiB7IGJhZExpbmVzOiBudW1iZXI7IGJ1ZmZlcmVkOiBudW1iZXI7IGZpbGVzOiBudW1iZXIgfVxyXG4gIC8qKiBcdTUwNUNcdTVCOUFcdTY1RjZcdTU2NjhcdTVFNzZcdTVGM0FcdTUyMzYgZmx1c2hcdUZGMENcdTRFNEJcdTU0MEVcdTRFMERcdTUxOERcdTUxOTlcdTc2RDhcdTMwMDIgKi9cclxuICBjbG9zZSgpOiBQcm9taXNlPHZvaWQ+XHJcbn1cclxuXHJcbi8qKiBcdTYyNTNcdTVGMDAgZmVlZCBcdTk3MDBcdTg5ODFcdTc2ODRcdTRGOURcdThENTZcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBPcGVuRmVlZE9wdGlvbnMge1xyXG4gIC8qKiBcdTYzRDJcdTRFRjZcdTY1NzBcdTYzNkVcdTY4MzlcdTc2RUVcdTVGNTVcdUZGMUJcdTY1RTVcdTUyMDZcdTcyNDdcdTVCOUVcdTk2NDVcdTg0M0RcdTU3MjggPGRhdGFEaXI+L2ZlZWQvIFx1NEUwQlx1MzAwMiAqL1xyXG4gIGRhdGFEaXI6IHN0cmluZ1xyXG4gIC8qKiBcdTUzRDZcdTVGNTNcdTUyNERcdTY1RjZcdTUyM0JcdUZGMENcdTlFRDhcdThCQTQgRGF0ZS5ub3dcdUZGMUJcdTZENEJcdThCRDVcdTZDRThcdTUxNjVcdTUwNDdcdTY1RjZcdTk0OUZcdUZGMDhcdTUyMDZcdTcyNDdcdTY1RTVcdTY3MUZcdTMwMDFcdTRGRERcdTc1NTlcdTY3MUZcdTkwRkRcdTk3NjBcdTVCODNcdUZGMDlcdTMwMDIgKi9cclxuICBub3c/OiAoKSA9PiBudW1iZXJcclxuICAvKiogXHU1QjlBXHU2NUY2XHU1MjM3XHU3NkQ4XHU5NUY0XHU5Njk0XHVGRjA4bXNcdUZGMDlcdUZGMENcdTlFRDhcdThCQTQgMjAwXHUzMDAyICovXHJcbiAgZmx1c2hJbnRlcnZhbE1zPzogbnVtYmVyXHJcbiAgLyoqIFx1N0YxM1x1NTFCMlx1NTIzMFx1NTkxQVx1NUMxMVx1Njc2MVx1N0FDQlx1NTM3M1x1NTIzN1x1NzZEOFx1RkYwQ1x1OUVEOFx1OEJBNCA1MFx1MzAwMiAqL1xyXG4gIGZsdXNoVGhyZXNob2xkPzogbnVtYmVyXHJcbiAgLyoqIFx1NjVFNVx1NTIwNlx1NzI0N1x1NEZERFx1NzU1OVx1NTkyOVx1NjU3MFx1RkYwQ1x1OUVEOFx1OEJBNCAzMFx1RkYxQlx1OEQ4NVx1NjcxRlx1NTcyOFx1NTQyRlx1NTJBOFx1NTQ4Q1x1OERFOFx1NTkyOVx1NjVGNlx1NTIyMFx1OTY2NFx1MzAwMiAqL1xyXG4gIHJldGVudGlvbkRheXM/OiBudW1iZXJcclxuICAvKiogXHU2NUU1XHU1RkQ3XHU1MUZBXHU1M0UzXHVGRjFBXHU1MjM3XHU3NkQ4XHU1OTMxXHU4RDI1XHUzMDAxXHU2RTA1XHU3NDA2XHU1OTMxXHU4RDI1XHU2NUY2XHU1NDRBXHU4QjY2XHUzMDAyICovXHJcbiAgbG9nPzogTG9nU2lua1xyXG59XHJcblxyXG4vKiogXHU3RjEzXHU1MUIyXHU5MUNDXHU3Njg0XHU0RTAwXHU2NzYxXHVGRjFBXHU1RTI2XHU0RTBBXHU1MTk5XHU1MTY1XHU1RjUzXHU1OTI5XHVGRjBDXHU0RkREXHU4QkMxXHU4REU4XHU1OTI5IGZsdXNoIFx1NEVDRFx1ODBGRFx1NTIwNlx1NTIzMFx1NkI2M1x1Nzg2RVx1NTIwNlx1NzI0N1x1MzAwMiAqL1xyXG5pbnRlcmZhY2UgUGVuZGluZyB7XHJcbiAgcmVjOiBGZWVkUmVjb3JkXHJcbiAgZGF5OiBzdHJpbmdcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NUU0Mlx1N0I0OVx1OTUyRVx1RkYxQWNoYXRJZCArICcjJyArIChtaWQgfHwgc2VxIHx8IHNoYTEoYXR8dWlkfHRleHQpKVx1MzAwMlxyXG4gKiBcdTRFMDlcdTdFQTdcdTU2REVcdTkwMDBcdTRGRERcdThCQzFcdTMwMENtaWQgXHU3RjNBXHU1OTMxXHU5MDAwIHNlcVx1RkYwQ1x1NEUyNFx1ODAwNVx1OTBGRFx1N0YzQVx1NTkzMVx1OTAwMFx1NTE4NVx1NUJCOVx1NTRDOFx1NUUwQ1x1MzAwRFx1MzAwMlxyXG4gKiBAcGFyYW0gcmVjIGZlZWQgXHU4QkIwXHU1RjU1XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NUU0Mlx1N0I0OVx1OTUyRVx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIGlkZW1wb3RlbmN5S2V5KHJlYzogRmVlZFJlY29yZCk6IHN0cmluZyB7XHJcbiAgY29uc3QgaWQgPVxyXG4gICAgcmVjLm1pZCB8fFxyXG4gICAgKHJlYy5zZXEgIT09IG51bGwgPyBTdHJpbmcocmVjLnNlcSkgOiBjcmVhdGVIYXNoKCdzaGExJykudXBkYXRlKGAke3JlYy5hdH18JHtyZWMudWlkfXwke3JlYy50ZXh0fWApLmRpZ2VzdCgnaGV4JykpXHJcbiAgcmV0dXJuIGAke3JlYy5jaGF0SWR9IyR7aWR9YFxyXG59XHJcblxyXG4vKipcclxuICogXHU2MjhBXHU2QkVCXHU3OUQyXHU2NUY2XHU5NUY0XHU2MjMzXHU2ODNDXHU1RjBGXHU1MzE2XHU2MjEwXHU2NzJDXHU1NzMwXHU2NUU1XHU2NzFGXHVGRjA4eXl5eS1NTS1kZFx1RkYwOVx1RkYwQ1x1NTIwNlx1NzI0N1x1NjU4N1x1NEVGNlx1NTQwRFx1NzUyOFx1MzAwMlxyXG4gKiBAcGFyYW0gdHMgXHU2QkVCXHU3OUQyXHU2NUY2XHU5NUY0XHU2MjMzXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NjcyQ1x1NTczMFx1NjVFNVx1NjcxRlx1NUI1N1x1N0IyNlx1NEUzMlx1MzAwMlxyXG4gKi9cclxuZnVuY3Rpb24gZGF5S2V5KHRzOiBudW1iZXIpOiBzdHJpbmcge1xyXG4gIGNvbnN0IGQgPSBuZXcgRGF0ZSh0cylcclxuICBjb25zdCBwYWQgPSAobjogbnVtYmVyKTogc3RyaW5nID0+IFN0cmluZyhuKS5wYWRTdGFydCgyLCAnMCcpXHJcbiAgcmV0dXJuIGAke2QuZ2V0RnVsbFllYXIoKX0tJHtwYWQoZC5nZXRNb250aCgpICsgMSl9LSR7cGFkKGQuZ2V0RGF0ZSgpKX1gXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTg5RTNcdTY3OTBcdTRFMDBcdTg4NEMgSlNPTkxcdUZGMUJcdTdBN0FcdTg4NENcdThGRDRcdTU2REUgbnVsbCBcdTRFMTRcdTRFMERcdTdCOTdcdTU3NEZcdTg4NENcdUZGMENcdTdFRDNcdTY3ODRcdTRFMERcdTVCRjlcdThGRDRcdTU2REUgbnVsbCBcdTRFMTRcdTdCOTdcdTU3NEZcdTg4NENcdTMwMDJcclxuICogQHBhcmFtIGxpbmUgXHU0RTAwXHU4ODRDXHU1MzlGXHU2NTg3XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1OEJCMFx1NUY1NVx1NjIxNiBudWxsXHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiBwYXJzZUxpbmUobGluZTogc3RyaW5nKTogRmVlZFJlY29yZCB8IG51bGwge1xyXG4gIGlmIChsaW5lLnRyaW0oKSA9PT0gJycpIHJldHVybiBudWxsXHJcbiAgdHJ5IHtcclxuICAgIGNvbnN0IHZhbHVlID0gSlNPTi5wYXJzZShsaW5lKSBhcyBGZWVkUmVjb3JkXHJcbiAgICBpZiAodmFsdWUgJiYgdHlwZW9mIHZhbHVlLmNoYXRJZCA9PT0gJ3N0cmluZycgJiYgdHlwZW9mIHZhbHVlLmF0ID09PSAnbnVtYmVyJykgcmV0dXJuIHZhbHVlXHJcbiAgfSBjYXRjaCB7XHJcbiAgICAvLyBcdTUzNEFcdTg4NENcdTUxOTlcdTUxNjVcdTY2MkZcdTVEMjlcdTZFODNcdTU0MEVcdTc2ODRcdTZCNjNcdTVFMzhcdTczQjBcdThDNjFcdUZGMENcdTRFQTRcdTdFRDlcdThDMDNcdTc1MjhcdTY1QjlcdThCQTFcdTY1NzBcclxuICB9XHJcbiAgcmV0dXJuIG51bGxcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NjI1M1x1NUYwMCBmZWVkXHVGRjFBXHU3ODZFXHU0RkREXHU3NkVFXHU1RjU1XHU1QjU4XHU1NzI4XHUzMDAxXHU2RTA1XHU3NDA2XHU4RDg1XHU2NzFGXHU1MjA2XHU3MjQ3XHUzMDAxXHU5MUNEXHU2NTNFXHU2NzAwXHU4RkQxXHU0RTI0XHU1OTI5XHU5MUNEXHU1RUZBXHU1RTQyXHU3QjQ5XHU3RDIyXHU1RjE1XHUzMDAyXHJcbiAqIEBwYXJhbSBvcHRpb25zIFx1ODlDMSBPcGVuRmVlZE9wdGlvbnNcdTMwMDJcclxuICogQHJldHVybnMgZmVlZCBcdTUxRkFcdTUzRTNcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBvcGVuRmVlZChvcHRpb25zOiBPcGVuRmVlZE9wdGlvbnMpOiBGZWVkIHtcclxuICBjb25zdCBub3cgPSBvcHRpb25zLm5vdyA/PyBEYXRlLm5vd1xyXG4gIGNvbnN0IGZsdXNoSW50ZXJ2YWxNcyA9IG9wdGlvbnMuZmx1c2hJbnRlcnZhbE1zID8/IDIwMFxyXG4gIGNvbnN0IGZsdXNoVGhyZXNob2xkID0gb3B0aW9ucy5mbHVzaFRocmVzaG9sZCA/PyA1MFxyXG4gIGNvbnN0IHJldGVudGlvbkRheXMgPSBNYXRoLm1heCgxLCBvcHRpb25zLnJldGVudGlvbkRheXMgPz8gMzApXHJcbiAgY29uc3QgbG9nID0gb3B0aW9ucy5sb2dcclxuICBjb25zdCBmZWVkRGlyID0gam9pbihvcHRpb25zLmRhdGFEaXIsICdmZWVkJylcclxuICBta2RpclN5bmMoZmVlZERpciwgeyByZWN1cnNpdmU6IHRydWUgfSlcclxuXHJcbiAgLyoqIFx1NUU0Mlx1N0I0OVx1N0QyMlx1NUYxNVx1RkYxQVx1NTNFQVx1NEZERFx1NzU1OVx1NjcwMFx1OEZEMVx1NEUyNFx1NTkyOVx1NzY4NCBrZXlcdUZGMENcdTU0MkZcdTUyQThcdTY1RjZcdTkxQ0RcdTY1M0VcdTkxQ0RcdTVFRkFcdTMwMDIgKi9cclxuICBjb25zdCBpbmRleCA9IG5ldyBTZXQ8c3RyaW5nPigpXHJcbiAgLyoqIFx1NUY4NVx1NTE5OVx1N0YxM1x1NTFCMlx1MzAwMiAqL1xyXG4gIGNvbnN0IGJ1ZmZlcjogUGVuZGluZ1tdID0gW11cclxuICAvKiogXHU2QjYzXHU1NzI4XHU1MTk5XHU1MTY1XHU3OEMxXHU3NkQ4XHU3Njg0XHU0RTAwXHU2Mjc5XHVGRjA4XHU4QkZCXHU1M0Q2XHU2NUY2XHU4OTgxXHU1NDA4XHU1RTc2XHVGRjBDXHU5MDdGXHU1MTREXHU1MjFBIGZsdXNoIFx1NUMzMVx1MzAwQ1x1NkQ4OFx1NTkzMVx1MzAwRFx1RkYwOVx1MzAwMiAqL1xyXG4gIGNvbnN0IGluZmxpZ2h0OiBGZWVkUmVjb3JkW10gPSBbXVxyXG4gIC8qKiBcdThCRkJcdTUzRDZcdTY1RjZcdTkwNDdcdTUyMzBcdTc2ODRcdTU3NEZcdTg4NENcdUZGMDhmaWxlI2xpbmUgXHU1M0JCXHU5MUNEXHVGRjBDXHU5MUNEXHU1OTBEIHJlYWQgXHU0RTBEXHU5MUNEXHU1OTBEXHU4QkExXHU2NTcwXHVGRjA5XHUzMDAyICovXHJcbiAgY29uc3QgYmFkS2V5cyA9IG5ldyBTZXQ8c3RyaW5nPigpXHJcbiAgLyoqIFx1NTE5OVx1NTE2NVx1OTAxNFx1NEUyRFx1ODhBQlx1NjRBNFx1NTZERVx1NzY4NFx1OEJCMFx1NUY1NVx1RkYwQ1x1N0I0OVx1OEZEOVx1NjI3OVx1NTE5OVx1NUI4Q1x1NTE4RFx1ODg2NVx1NTg5M1x1Nzg5MVx1MzAwMiAqL1xyXG4gIGNvbnN0IHBlbmRpbmdSZWNhbGwgPSBuZXcgTWFwPHN0cmluZywgeyBjaGF0SWQ6IHN0cmluZzsgbWlkOiBzdHJpbmcgfT4oKVxyXG4gIC8qKiBcdTUxOTlcdTc2RDhcdTk2MUZcdTUyMTdcdUZGMUFcdTYyNDBcdTY3MDlcdTYyNzlcdTZCMjFcdTRFMzJcdTg4NENcdTYyNjdcdTg4NENcdUZGMENcdTRGRERcdThCQzFcdTg0M0RcdTc2RDhcdTk4N0FcdTVFOEZcdTMwMDIgKi9cclxuICBsZXQgd3JpdGluZzogUHJvbWlzZTx2b2lkPiA9IFByb21pc2UucmVzb2x2ZSgpXHJcbiAgLyoqIFx1NUI5QVx1NjVGNlx1NTIzN1x1NzZEOFx1NTNFNVx1NjdDNFx1MzAwMiAqL1xyXG4gIGxldCB0aW1lcjogUmV0dXJuVHlwZTx0eXBlb2Ygc2V0VGltZW91dD4gfCBudWxsID0gbnVsbFxyXG4gIGxldCBjbG9zZWQgPSBmYWxzZVxyXG5cclxuICAvKipcclxuICAgKiBcdTUyMTdcdTUxRkFcdTVGNTNcdTUyNERcdTYyNDBcdTY3MDlcdTY1RTVcdTUyMDZcdTcyNDdcdTY1ODdcdTRFRjZcdTU0MERcdUZGMDhcdTUzNDdcdTVFOEYgPSBcdTY1RjZcdTk1RjRcdTUzNDdcdTVFOEZcdUZGMDlcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY1ODdcdTRFRjZcdTU0MERcdTY1NzBcdTdFQzRcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBzaGFyZE5hbWVzKCk6IHN0cmluZ1tdIHtcclxuICAgIHRyeSB7XHJcbiAgICAgIHJldHVybiByZWFkZGlyU3luYyhmZWVkRGlyKVxyXG4gICAgICAgIC5maWx0ZXIoKG5hbWUpID0+IFNIQVJEX1BBVFRFUk4udGVzdChuYW1lKSlcclxuICAgICAgICAuc29ydCgpXHJcbiAgICB9IGNhdGNoIHtcclxuICAgICAgcmV0dXJuIFtdXHJcbiAgICB9XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdThCRkJcdTRFMDBcdTRFMkFcdTY1RTVcdTUyMDZcdTcyNDdcdTc2ODRcdTUxNjhcdTkwRThcdTg4NENcdUZGMDhcdThCRkJcdTRFMERcdTUyMzBcdTVDMzFcdTVGNTNcdTdBN0FcdTY1ODdcdTRFRjZcdUZGMDlcdTMwMDJcclxuICAgKiBAcGFyYW0gbmFtZSBcdTUyMDZcdTcyNDdcdTY1ODdcdTRFRjZcdTU0MERcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTg4NENcdTY1NzBcdTdFQzRcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiByZWFkU2hhcmQobmFtZTogc3RyaW5nKTogc3RyaW5nW10ge1xyXG4gICAgdHJ5IHtcclxuICAgICAgcmV0dXJuIHJlYWRGaWxlU3luYyhqb2luKGZlZWREaXIsIG5hbWUpLCAndXRmOCcpLnNwbGl0KCdcXG4nKVxyXG4gICAgfSBjYXRjaCB7XHJcbiAgICAgIHJldHVybiBbXVxyXG4gICAgfVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU0RkREXHU4QkMxXHU1MjA2XHU3MjQ3XHU0RUU1XHU2MzYyXHU4ODRDXHU3RUQzXHU1QzNFXHVGRjFBXHU1RDI5XHU2RTgzXHU1M0VGXHU4MEZEXHU3NTU5XHU0RTBCXHU2Q0ExXHU2NzA5XHU2MzYyXHU4ODRDXHU3Njg0XHU1MzRBXHU4ODRDXHVGRjBDXHU5MUNEXHU1NDJGXHU1NDBFXHU2NUIwXHU4QkIwXHU1RjU1XHU0RjFBXHU3NkY0XHU2M0E1XHU3Qzk4XHU1NzI4XHU1QjgzXHU1NDBFXHU5NzYyXHVGRjBDXHJcbiAgICogXHU4RkRFXHU1RTI2XHU2MjhBXHU5MUNEXHU1NDJGXHU1NDBFXHU3Njg0XHU3QjJDXHU0RTAwXHU2NzYxXHU0RTVGXHU1M0Q4XHU2MjEwXHU1NzRGXHU4ODRDXHU4MDBDXHU2QzM4XHU0RTQ1XHU0RTIyXHU1OTMxXHUzMDAyXHU4RkQ5XHU5MUNDXHU1M0VBXHU4ODY1XHU0RTAwXHU0RTJBICdcXG4nXHVGRjBDXHU0RTBEXHU2NTM5XHU1MkE4XHU0RUZCXHU0RjU1XHU1REYyXHU2NzA5XHU1MTg1XHU1QkI5XHUzMDAyXHJcbiAgICogQHBhcmFtIG5hbWUgXHU1MjA2XHU3MjQ3XHU2NTg3XHU0RUY2XHU1NDBEXHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gZW5zdXJlVHJhaWxpbmdOZXdsaW5lKG5hbWU6IHN0cmluZyk6IHZvaWQge1xyXG4gICAgY29uc3QgcGF0aCA9IGpvaW4oZmVlZERpciwgbmFtZSlcclxuICAgIGxldCBmZDogbnVtYmVyIHwgbnVsbCA9IG51bGxcclxuICAgIHRyeSB7XHJcbiAgICAgIGNvbnN0IHNpemUgPSBzdGF0U3luYyhwYXRoKS5zaXplXHJcbiAgICAgIGlmIChzaXplID09PSAwKSByZXR1cm5cclxuICAgICAgZmQgPSBvcGVuU3luYyhwYXRoLCAncisnKVxyXG4gICAgICBjb25zdCBsYXN0ID0gQnVmZmVyLmFsbG9jKDEpXHJcbiAgICAgIHJlYWRTeW5jKGZkLCBsYXN0LCAwLCAxLCBzaXplIC0gMSlcclxuICAgICAgaWYgKGxhc3RbMF0gPT09IDB4MGEpIHJldHVyblxyXG4gICAgICB3cml0ZVN5bmMoZmQsICdcXG4nLCBzaXplKVxyXG4gICAgICBsb2c/Lndhcm4oYGZlZWQgXHU1MjA2XHU3MjQ3ICR7bmFtZX0gXHU2NzJCXHU1QzNFXHU3RjNBXHU2MzYyXHU4ODRDXHVGRjA4XHU3NTkxXHU0RjNDXHU1RDI5XHU2RTgzXHU1MzRBXHU4ODRDXHVGRjA5XHVGRjBDXHU1REYyXHU4ODY1XHU2MzYyXHU4ODRDXHU5Njk0XHU3OUJCXHVGRjBDXHU4QkZCXHU1M0Q2XHU2NUY2XHU0RjFBXHU4REYzXHU4RkM3XHU4QkU1XHU4ODRDYClcclxuICAgIH0gY2F0Y2ggKGVycikge1xyXG4gICAgICBsb2c/Lndhcm4oYGZlZWQgXHU1MjA2XHU3MjQ3XHU4ODY1XHU2MzYyXHU4ODRDXHU1OTMxXHU4RDI1XHVGRjFBJHtuYW1lfSAke2VyciBpbnN0YW5jZW9mIEVycm9yID8gZXJyLm1lc3NhZ2UgOiBTdHJpbmcoZXJyKX1gKVxyXG4gICAgfSBmaW5hbGx5IHtcclxuICAgICAgaWYgKGZkICE9PSBudWxsKSBjbG9zZVN5bmMoZmQpXHJcbiAgICB9XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTUyMjBcdTk2NjRcdThEODVcdThGQzdcdTRGRERcdTc1NTlcdTY3MUZcdTc2ODRcdTY1RTVcdTUyMDZcdTcyNDdcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBjbGVhbnVwKCk6IHZvaWQge1xyXG4gICAgY29uc3Qga2VlcCA9IG5ldyBTZXQ8c3RyaW5nPigpXHJcbiAgICBmb3IgKGxldCBpID0gMDsgaSA8IHJldGVudGlvbkRheXM7IGkgKz0gMSkga2VlcC5hZGQoZGF5S2V5KG5vdygpIC0gaSAqIDg2XzQwMF8wMDApKVxyXG4gICAgZm9yIChjb25zdCBuYW1lIG9mIHNoYXJkTmFtZXMoKSkge1xyXG4gICAgICBpZiAoa2VlcC5oYXMobmFtZS5zbGljZSgwLCAxMCkpKSBjb250aW51ZVxyXG4gICAgICB0cnkge1xyXG4gICAgICAgIHVubGlua1N5bmMoam9pbihmZWVkRGlyLCBuYW1lKSlcclxuICAgICAgfSBjYXRjaCB7XHJcbiAgICAgICAgbG9nPy53YXJuKGBmZWVkIFx1NTIwNlx1NzI0N1x1NTIyMFx1OTY2NFx1NTkzMVx1OEQyNVx1RkYwQ1x1NEZERFx1NzU1OVx1RkYxQSR7bmFtZX1gKVxyXG4gICAgICB9XHJcbiAgICB9XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTkxQ0RcdTY1M0VcdTY3MDBcdThGRDFcdTRFMjRcdTU5MjlcdTc2ODRcdTUyMDZcdTcyNDdcdUZGMENcdTkxQ0RcdTVFRkFcdTVFNDJcdTdCNDlcdTdEMjJcdTVGMTVcdUZGMDhcdTU3NEZcdTg4NENcdThERjNcdThGQzdcdUZGMENcdTRFMERcdTU0NEFcdThCNjZcdTUyMzdcdTVDNEZcdUZGMDlcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiByZWJ1aWxkSW5kZXgoKTogdm9pZCB7XHJcbiAgICBjb25zdCByZWNlbnQgPSBuZXcgU2V0PHN0cmluZz4oKVxyXG4gICAgZm9yIChsZXQgaSA9IDA7IGkgPCBJTkRFWF9EQVlTOyBpICs9IDEpIHJlY2VudC5hZGQoZGF5S2V5KG5vdygpIC0gaSAqIDg2XzQwMF8wMDApKVxyXG4gICAgZm9yIChjb25zdCBuYW1lIG9mIHNoYXJkTmFtZXMoKSkge1xyXG4gICAgICBpZiAoIXJlY2VudC5oYXMobmFtZS5zbGljZSgwLCAxMCkpKSBjb250aW51ZVxyXG4gICAgICBmb3IgKGNvbnN0IGxpbmUgb2YgcmVhZFNoYXJkKG5hbWUpKSB7XHJcbiAgICAgICAgY29uc3QgcmVjID0gcGFyc2VMaW5lKGxpbmUpXHJcbiAgICAgICAgaWYgKHJlYykgaW5kZXguYWRkKGlkZW1wb3RlbmN5S2V5KHJlYykpXHJcbiAgICAgIH1cclxuICAgIH1cclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NTcyOFx1NjVFNVx1NTIwNlx1NzI0N1x1OTFDQ1x1NjI3RVx1NTIzMFx1NjdEMFx1Njc2MVx1NkQ4OFx1NjA2Rlx1NUU3Nlx1NjI4QSByZWNhbGxlZCBcdTY1MzlcdTYyMTAgdHJ1ZVx1RkYwOFx1NTE0OFx1NTE5OVx1NEUzNFx1NjVGNlx1NjU4N1x1NEVGNlx1NTE4RFx1NjUzOVx1NTQwRFx1RkYwOVx1MzAwMlxyXG4gICAqIEBwYXJhbSBjaGF0SWQgXHU0RjFBXHU4QkREIGlkXHUzMDAyXHJcbiAgICogQHBhcmFtIG1pZCBcdTZEODhcdTYwNkYgaWRcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTYyN0VcdTUyMzBcdTVFNzZcdTU5MDRcdTc0MDZcdThGRDRcdTU2REUgdHJ1ZVx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIHBhdGNoU2hhcmQoY2hhdElkOiBzdHJpbmcsIG1pZDogc3RyaW5nKTogYm9vbGVhbiB7XHJcbiAgICBmb3IgKGNvbnN0IG5hbWUgb2Ygc2hhcmROYW1lcygpLnJldmVyc2UoKSkge1xyXG4gICAgICBjb25zdCBwYXRoID0gam9pbihmZWVkRGlyLCBuYW1lKVxyXG4gICAgICBsZXQgdGV4dDogc3RyaW5nXHJcbiAgICAgIHRyeSB7XHJcbiAgICAgICAgdGV4dCA9IHJlYWRGaWxlU3luYyhwYXRoLCAndXRmOCcpXHJcbiAgICAgIH0gY2F0Y2gge1xyXG4gICAgICAgIGNvbnRpbnVlXHJcbiAgICAgIH1cclxuICAgICAgY29uc3QgbGluZXMgPSB0ZXh0LnNwbGl0KCdcXG4nKVxyXG4gICAgICBsZXQgaGl0ID0gZmFsc2VcclxuICAgICAgZm9yIChsZXQgaSA9IDA7IGkgPCBsaW5lcy5sZW5ndGg7IGkgKz0gMSkge1xyXG4gICAgICAgIGNvbnN0IGxpbmUgPSBsaW5lc1tpXVxyXG4gICAgICAgIGlmIChsaW5lID09PSB1bmRlZmluZWQgfHwgIWxpbmUuaW5jbHVkZXMobWlkKSkgY29udGludWVcclxuICAgICAgICBjb25zdCByZWMgPSBwYXJzZUxpbmUobGluZSlcclxuICAgICAgICBpZiAoIXJlYyB8fCByZWMuY2hhdElkICE9PSBjaGF0SWQgfHwgcmVjLm1pZCAhPT0gbWlkKSBjb250aW51ZVxyXG4gICAgICAgIGlmIChyZWMucmVjYWxsZWQpIHJldHVybiB0cnVlXHJcbiAgICAgICAgbGluZXNbaV0gPSBKU09OLnN0cmluZ2lmeSh7IC4uLnJlYywgcmVjYWxsZWQ6IHRydWUgfSlcclxuICAgICAgICBoaXQgPSB0cnVlXHJcbiAgICAgIH1cclxuICAgICAgaWYgKCFoaXQpIGNvbnRpbnVlXHJcbiAgICAgIHRyeSB7XHJcbiAgICAgICAgY29uc3QgdG1wID0gYCR7cGF0aH0udG1wLSR7cHJvY2Vzcy5waWR9YFxyXG4gICAgICAgIHdyaXRlRmlsZVN5bmModG1wLCBsaW5lcy5qb2luKCdcXG4nKSwgJ3V0ZjgnKVxyXG4gICAgICAgIHJlbmFtZVN5bmModG1wLCBwYXRoKVxyXG4gICAgICAgIHJldHVybiB0cnVlXHJcbiAgICAgIH0gY2F0Y2ggKGVycikge1xyXG4gICAgICAgIGxvZz8ud2FybihgZmVlZCBcdTY0QTRcdTU2REVcdTU4OTNcdTc4OTFcdTUxOTlcdTUxNjVcdTU5MzFcdThEMjVcdUZGMUEke25hbWV9ICR7ZXJyIGluc3RhbmNlb2YgRXJyb3IgPyBlcnIubWVzc2FnZSA6IFN0cmluZyhlcnIpfWApXHJcbiAgICAgICAgcmV0dXJuIGZhbHNlXHJcbiAgICAgIH1cclxuICAgIH1cclxuICAgIHJldHVybiBmYWxzZVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU1MDVDXHU2Mzg5XHU1QjlBXHU2NUY2XHU1NjY4XHVGRjA4XHU1MjM3XHU3NkQ4XHU1MjREXHU1MTQ4XHU1MDVDXHVGRjBDXHU5MDdGXHU1MTREXHU5MUNEXHU1OTBEXHU4OUU2XHU1M0QxXHVGRjA5XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gY2xlYXJUaW1lcigpOiB2b2lkIHtcclxuICAgIGlmICh0aW1lciA9PT0gbnVsbCkgcmV0dXJuXHJcbiAgICBjbGVhclRpbWVvdXQodGltZXIpXHJcbiAgICB0aW1lciA9IG51bGxcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NUI4OVx1NjM5Mlx1NEUwMFx1NkIyMVx1NUI5QVx1NjVGNlx1NTIzN1x1NzZEOFx1RkYwOFx1NURGMlx1NjcwOVx1NUI5QVx1NjVGNlx1NTY2OFx1NUMzMVx1NEUwRFx1OTFDRFx1NTkwRFx1NUI4OVx1NjM5Mlx1RkYwOVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIHNjaGVkdWxlRmx1c2goKTogdm9pZCB7XHJcbiAgICBpZiAodGltZXIgIT09IG51bGwpIHJldHVyblxyXG4gICAgdGltZXIgPSBzZXRUaW1lb3V0KCgpID0+IHtcclxuICAgICAgdGltZXIgPSBudWxsXHJcbiAgICAgIHZvaWQgZmx1c2goKVxyXG4gICAgfSwgZmx1c2hJbnRlcnZhbE1zKVxyXG4gICAgdGltZXIudW5yZWY/LigpXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTVGMDBcdTRFMDBcdTRFMkFcdTUxOTlcdTYyNzlcdTZCMjFcdUZGMUFcdTU0MENcdTZCNjVcdTYyOEFcdTdGMTNcdTUxQjJcdTYzMkFcdTUyMzAgaW5mbGlnaHRcdUZGMENcdTUxOERcdTYzOTJcdThGREJcdTRFMzJcdTg4NENcdTUxOTlcdTc2ODRcdTk2MUZcdTUyMTdcdTMwMDJcclxuICAgKiBcdTU0MENcdTZCNjVcdTYzMkFcdThENzBcdTc2ODRcdTU5N0RcdTU5MDRcdTY2MkYgc3RhdHMoKS5idWZmZXJlZCBcdTdBQ0JcdTUyM0JcdTVGNTJcdTk2RjZcdUZGMENcdTZENEJcdThCRDVcdTRFMEVcdTk3NjJcdTY3N0ZcdTkwRkRcdTRFMERcdTc1MjhcdTdCNDkgSU9cdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTYzOTJcdTk2MUZcdTVDM0VcdTc2ODQgcHJvbWlzZVx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIHN0YXJ0QmF0Y2goKTogUHJvbWlzZTx2b2lkPiB7XHJcbiAgICBjbGVhclRpbWVyKClcclxuICAgIGlmIChidWZmZXIubGVuZ3RoID09PSAwKSByZXR1cm4gd3JpdGluZ1xyXG4gICAgY29uc3QgYmF0Y2ggPSBidWZmZXIuc3BsaWNlKDAsIGJ1ZmZlci5sZW5ndGgpXHJcbiAgICBmb3IgKGNvbnN0IGl0ZW0gb2YgYmF0Y2gpIGluZmxpZ2h0LnB1c2goaXRlbS5yZWMpXHJcblxyXG4gICAgY29uc3QgYnlEYXkgPSBuZXcgTWFwPHN0cmluZywgc3RyaW5nW10+KClcclxuICAgIGZvciAoY29uc3QgeyByZWMsIGRheSB9IG9mIGJhdGNoKSB7XHJcbiAgICAgIGNvbnN0IGxpbmUgPSBKU09OLnN0cmluZ2lmeShyZWMpXHJcbiAgICAgIGNvbnN0IGxpbmVzID0gYnlEYXkuZ2V0KGRheSlcclxuICAgICAgaWYgKGxpbmVzID09PSB1bmRlZmluZWQpIGJ5RGF5LnNldChkYXksIFtsaW5lXSlcclxuICAgICAgZWxzZSBsaW5lcy5wdXNoKGxpbmUpXHJcbiAgICB9XHJcblxyXG4gICAgLyoqIFx1NEUwMFx1NjI3OVx1NTE5OVx1NUI4Q1x1RkYwOFx1NjIxMFx1NTI5Rlx1NjIxNlx1NTkzMVx1OEQyNVx1RkYwOVx1OTBGRFx1ODk4MVx1NjI4QVx1NUI4M1x1NEVDRSBpbmZsaWdodCBcdTY0NThcdTYzODlcdTMwMDIgKi9cclxuICAgIGNvbnN0IHNldHRsZSA9ICgpOiB2b2lkID0+IHtcclxuICAgICAgZm9yIChjb25zdCB7IHJlYyB9IG9mIGJhdGNoKSB7XHJcbiAgICAgICAgY29uc3QgYXQgPSBpbmZsaWdodC5pbmRleE9mKHJlYylcclxuICAgICAgICBpZiAoYXQgPj0gMCkgaW5mbGlnaHQuc3BsaWNlKGF0LCAxKVxyXG4gICAgICB9XHJcbiAgICB9XHJcblxyXG4gICAgLyoqIFx1NzcxRlx1NkI2M1x1NTE5OVx1NzZEOFx1RkYxQVx1NjMwOVx1NTkyOVx1OEZGRFx1NTJBMFx1RkYxQlx1NTkzMVx1OEQyNVx1NTIxOVx1NjI4QVx1OEZEOVx1NEUwMFx1NjI3OVx1NjUzRVx1NTZERVx1N0YxM1x1NTFCMlx1N0I0OVx1NEUwQlx1NkIyMVx1MzAwMiAqL1xyXG4gICAgY29uc3Qgd3JpdGUgPSBhc3luYyAoKTogUHJvbWlzZTx2b2lkPiA9PiB7XHJcbiAgICAgIHRyeSB7XHJcbiAgICAgICAgZm9yIChjb25zdCBbZGF5LCBsaW5lc10gb2YgYnlEYXkpIHtcclxuICAgICAgICAgIGF3YWl0IGFwcGVuZEZpbGUoam9pbihmZWVkRGlyLCBgJHtkYXl9Lmpzb25sYCksIGxpbmVzLm1hcCgobGluZSkgPT4gYCR7bGluZX1cXG5gKS5qb2luKCcnKSwgJ3V0ZjgnKVxyXG4gICAgICAgIH1cclxuICAgICAgICBpZiAocGVuZGluZ1JlY2FsbC5zaXplID4gMCkge1xyXG4gICAgICAgICAgZm9yIChjb25zdCB7IGNoYXRJZCwgbWlkIH0gb2YgcGVuZGluZ1JlY2FsbC52YWx1ZXMoKSkgcGF0Y2hTaGFyZChjaGF0SWQsIG1pZClcclxuICAgICAgICAgIHBlbmRpbmdSZWNhbGwuY2xlYXIoKVxyXG4gICAgICAgIH1cclxuICAgICAgfSBjYXRjaCAoZXJyKSB7XHJcbiAgICAgICAgYnVmZmVyLnVuc2hpZnQoLi4uYmF0Y2gpXHJcbiAgICAgICAgbG9nPy53YXJuKGBmZWVkIFx1NTE5OVx1NzZEOFx1NTkzMVx1OEQyNVx1RkYwQyR7YmF0Y2gubGVuZ3RofSBcdTY3NjFcdTY1M0VcdTU2REVcdTdGMTNcdTUxQjJcdUZGMUEke2VyciBpbnN0YW5jZW9mIEVycm9yID8gZXJyLm1lc3NhZ2UgOiBTdHJpbmcoZXJyKX1gKVxyXG4gICAgICB9IGZpbmFsbHkge1xyXG4gICAgICAgIHNldHRsZSgpXHJcbiAgICAgIH1cclxuICAgIH1cclxuXHJcbiAgICB3cml0aW5nID0gd3JpdGluZy50aGVuKHdyaXRlLCB3cml0ZSlcclxuICAgIHJldHVybiB3cml0aW5nXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTUyMzdcdTc2RDhcdUZGMUFcdTYyOEFcdTVGNTNcdTUyNERcdTdGMTNcdTUxQjJcdTUxNjhcdTkwRThcdTRFQTRcdTdFRDlcdTUxOTlcdTk2MUZcdTUyMTdcdUZGMENcdTVFNzZcdTdCNDlcdTk2MUZcdTUyMTdcdThERDFcdTVCOENcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTk2MUZcdTUyMTdcdTVDM0VcdTc2ODQgcHJvbWlzZVx1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIGZsdXNoKCk6IFByb21pc2U8dm9pZD4ge1xyXG4gICAgY29uc3QgdGFpbCA9IHN0YXJ0QmF0Y2goKVxyXG4gICAgYXdhaXQgdGFpbFxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU1MTk5XHU1MTY1XHU0RTAwXHU2Mjc5XHU4QkIwXHU1RjU1XHVGRjFBXHU2MzA5XHU1RTQyXHU3QjQ5XHU5NTJFXHU1M0JCXHU5MUNEXHU1NDBFXHU4RkRCXHU3RjEzXHU1MUIyXHVGRjBDXHU4RkJFXHU1MjMwXHU5NjA4XHU1MDNDXHU3QUNCXHU1MzczXHU1RjAwXHU2Mjc5XHU2QjIxXHUzMDAyXHJcbiAgICogQHBhcmFtIHJlY3MgXHU1Rjg1XHU1MTk5XHU4QkIwXHU1RjU1XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU3NzFGXHU2QjYzXHU2NUIwXHU1ODlFXHU3Njg0XHU2NzYxXHU2NTcwXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gcHVzaChyZWNzOiBGZWVkUmVjb3JkW10pOiBudW1iZXIge1xyXG4gICAgbGV0IGFkZGVkID0gMFxyXG4gICAgZm9yIChjb25zdCByZWMgb2YgcmVjcykge1xyXG4gICAgICBjb25zdCBrZXkgPSBpZGVtcG90ZW5jeUtleShyZWMpXHJcbiAgICAgIGlmIChpbmRleC5oYXMoa2V5KSkgY29udGludWVcclxuICAgICAgaW5kZXguYWRkKGtleSlcclxuICAgICAgYnVmZmVyLnB1c2goeyByZWMsIGRheTogZGF5S2V5KG5vdygpKSB9KVxyXG4gICAgICBhZGRlZCArPSAxXHJcbiAgICB9XHJcbiAgICBpZiAoYWRkZWQgPT09IDApIHJldHVybiAwXHJcbiAgICBpZiAoYnVmZmVyLmxlbmd0aCA+PSBmbHVzaFRocmVzaG9sZCkgdm9pZCBzdGFydEJhdGNoKClcclxuICAgIGVsc2Ugc2NoZWR1bGVGbHVzaCgpXHJcbiAgICByZXR1cm4gYWRkZWRcclxuICB9XHJcblxyXG4gIC8vIFx1NTQyRlx1NTJBOFx1OTg3QVx1NUU4Rlx1RkYxQVx1NTE0OFx1NkUwNVx1OEQ4NVx1NjcxRlx1NTIwNlx1NzI0N1x1RkYwQ1x1NTE4RFx1N0VEOVx1NkI4Qlx1NzU1OVx1NzY4NFx1NTc0Rlx1NUMzRVx1NURGNFx1ODg2NVx1NjM2Mlx1ODg0Q1x1RkYwQ1x1NjcwMFx1NTQwRVx1OTFDRFx1NUVGQVx1N0QyMlx1NUYxNVx1RkYwOFx1OTA3Rlx1NTE0RFx1NjI4QVx1OUE2Q1x1NEUwQVx1ODk4MVx1NTIyMFx1NzY4NFx1NTIwNlx1NzI0N1x1OEJGQlx1OEZEQlx1NTE4NVx1NUI1OFx1RkYwOVx1MzAwMlxyXG4gIGNsZWFudXAoKVxyXG4gIGZvciAoY29uc3QgbmFtZSBvZiBzaGFyZE5hbWVzKCkpIGVuc3VyZVRyYWlsaW5nTmV3bGluZShuYW1lKVxyXG4gIHJlYnVpbGRJbmRleCgpXHJcblxyXG4gIHJldHVybiB7XHJcbiAgICBhcHBlbmQocmVjczogRmVlZFJlY29yZFtdKTogbnVtYmVyIHtcclxuICAgICAgcmV0dXJuIHB1c2gocmVjcylcclxuICAgIH0sXHJcblxyXG4gICAgYXBwZW5kSWZBYnNlbnQocmVjczogRmVlZFJlY29yZFtdKTogbnVtYmVyIHtcclxuICAgICAgcmV0dXJuIHB1c2gocmVjcylcclxuICAgIH0sXHJcblxyXG4gICAgcmVhZChjaGF0SWQ6IHN0cmluZywgb3B0czogUmVhZE9wdGlvbnMgPSB7fSk6IEZlZWRSZWNvcmRbXSB7XHJcbiAgICAgIGNvbnN0IHNlZW4gPSBuZXcgU2V0PHN0cmluZz4oKVxyXG4gICAgICBjb25zdCBvdXQ6IEZlZWRSZWNvcmRbXSA9IFtdXHJcblxyXG4gICAgICAvKiogXHU1NDA4XHU2RDQxXHU3NTI4XHVGRjFBXHU2NzYxXHU0RUY2XHU1NDdEXHU0RTJEXHU0RTE0XHU2Q0ExXHU5MUNEXHU1OTBEXHU2MjREXHU2NTM2XHU4RkRCXHU3RUQzXHU2NzlDXHUzMDAyICovXHJcbiAgICAgIGNvbnN0IHRha2UgPSAocmVjOiBGZWVkUmVjb3JkKTogdm9pZCA9PiB7XHJcbiAgICAgICAgaWYgKHJlYy5jaGF0SWQgIT09IGNoYXRJZCkgcmV0dXJuXHJcbiAgICAgICAgaWYgKG9wdHMuZnJvbUF0ICE9PSB1bmRlZmluZWQgJiYgcmVjLmF0IDwgb3B0cy5mcm9tQXQpIHJldHVyblxyXG4gICAgICAgIGlmIChvcHRzLnRvQXQgIT09IHVuZGVmaW5lZCAmJiByZWMuYXQgPiBvcHRzLnRvQXQpIHJldHVyblxyXG4gICAgICAgIGNvbnN0IGtleSA9IGlkZW1wb3RlbmN5S2V5KHJlYylcclxuICAgICAgICBpZiAoc2Vlbi5oYXMoa2V5KSkgcmV0dXJuXHJcbiAgICAgICAgc2Vlbi5hZGQoa2V5KVxyXG4gICAgICAgIG91dC5wdXNoKHJlYylcclxuICAgICAgfVxyXG5cclxuICAgICAgZm9yIChjb25zdCBuYW1lIG9mIHNoYXJkTmFtZXMoKSkge1xyXG4gICAgICAgIGNvbnN0IGxpbmVzID0gcmVhZFNoYXJkKG5hbWUpXHJcbiAgICAgICAgZm9yIChsZXQgaSA9IDA7IGkgPCBsaW5lcy5sZW5ndGg7IGkgKz0gMSkge1xyXG4gICAgICAgICAgY29uc3QgbGluZSA9IGxpbmVzW2ldXHJcbiAgICAgICAgICBpZiAobGluZSA9PT0gdW5kZWZpbmVkIHx8IGxpbmUudHJpbSgpID09PSAnJykgY29udGludWVcclxuICAgICAgICAgIGNvbnN0IHJlYyA9IHBhcnNlTGluZShsaW5lKVxyXG4gICAgICAgICAgaWYgKHJlYyA9PT0gbnVsbCkge1xyXG4gICAgICAgICAgICBiYWRLZXlzLmFkZChgJHtuYW1lfToke2l9YClcclxuICAgICAgICAgICAgY29udGludWVcclxuICAgICAgICAgIH1cclxuICAgICAgICAgIHRha2UocmVjKVxyXG4gICAgICAgIH1cclxuICAgICAgfVxyXG4gICAgICBmb3IgKGNvbnN0IHJlYyBvZiBpbmZsaWdodCkgdGFrZShyZWMpXHJcbiAgICAgIGZvciAoY29uc3QgaXRlbSBvZiBidWZmZXIpIHRha2UoaXRlbS5yZWMpXHJcblxyXG4gICAgICBvdXQuc29ydCgoYSwgYikgPT4gYS5hdCAtIGIuYXQpXHJcbiAgICAgIHJldHVybiBvcHRzLmxpbWl0ICE9PSB1bmRlZmluZWQgJiYgb3V0Lmxlbmd0aCA+IG9wdHMubGltaXQgPyBvdXQuc2xpY2UoLW9wdHMubGltaXQpIDogb3V0XHJcbiAgICB9LFxyXG5cclxuICAgIG1hcmtSZWNhbGxlZChjaGF0SWQ6IHN0cmluZywgbWlkOiBzdHJpbmcpOiBib29sZWFuIHtcclxuICAgICAgZm9yIChjb25zdCByZWMgb2YgYnVmZmVyKSB7XHJcbiAgICAgICAgaWYgKHJlYy5yZWMuY2hhdElkID09PSBjaGF0SWQgJiYgcmVjLnJlYy5taWQgPT09IG1pZCkge1xyXG4gICAgICAgICAgcmVjLnJlYy5yZWNhbGxlZCA9IHRydWVcclxuICAgICAgICAgIHJldHVybiB0cnVlXHJcbiAgICAgICAgfVxyXG4gICAgICB9XHJcbiAgICAgIGZvciAoY29uc3QgcmVjIG9mIGluZmxpZ2h0KSB7XHJcbiAgICAgICAgaWYgKHJlYy5jaGF0SWQgPT09IGNoYXRJZCAmJiByZWMubWlkID09PSBtaWQpIHtcclxuICAgICAgICAgIHJlYy5yZWNhbGxlZCA9IHRydWVcclxuICAgICAgICAgIHBlbmRpbmdSZWNhbGwuc2V0KGAke2NoYXRJZH0jJHttaWR9YCwgeyBjaGF0SWQsIG1pZCB9KVxyXG4gICAgICAgICAgcmV0dXJuIHRydWVcclxuICAgICAgICB9XHJcbiAgICAgIH1cclxuICAgICAgcmV0dXJuIHBhdGNoU2hhcmQoY2hhdElkLCBtaWQpXHJcbiAgICB9LFxyXG5cclxuICAgIGFzeW5jIHJlbW92ZUNoYXQoY2hhdElkOiBzdHJpbmcpOiBQcm9taXNlPG51bWJlcj4ge1xyXG4gICAgICAvLyBcdTUxNDhcdTdCNDlcdTUxOTlcdTk2MUZcdTUyMTdcdTYzOTJcdTdBN0FcdUZGMENcdTkwN0ZcdTUxNERcdTkxQ0RcdTUxOTlcdTUyMDZcdTcyNDdcdTU0MEVcdThGRDhcdTY3MDlcdTY1RTdcdTYyNzlcdTZCMjFcdTYyOEFcdTg4NENcdTUxOTlcdTU2REVcdTY3NjVcclxuICAgICAgYXdhaXQgZmx1c2goKVxyXG4gICAgICBsZXQgcmVtb3ZlZCA9IDBcclxuXHJcbiAgICAgIC8qKlxyXG4gICAgICAgKiBcdTRFQ0VcdTUxODVcdTVCNThcdTkxQ0NcdTY0NThcdTYzODlcdTRFMDBcdTY3NjFcdThCRTVcdTRGMUFcdThCRERcdTc2ODRcdThCQjBcdTVGNTVcdUZGMENcdTVFNzZcdTU0MENcdTZCNjVcdTUyMjBcdTYzODlcdTVFNDJcdTdCNDlcdTdEMjJcdTVGMTVcdTkxQ0NcdTc2ODQga2V5XHUzMDAyXHJcbiAgICAgICAqIEBwYXJhbSByZWMgXHU4QkIwXHU1RjU1XHUzMDAyXHJcbiAgICAgICAqIEByZXR1cm5zIFx1NjQ1OFx1NjM4OVx1OEZENFx1NTZERSB0cnVlXHUzMDAyXHJcbiAgICAgICAqL1xyXG4gICAgICBjb25zdCBkcm9wID0gKHJlYzogRmVlZFJlY29yZCk6IGJvb2xlYW4gPT4ge1xyXG4gICAgICAgIGlmIChyZWMuY2hhdElkICE9PSBjaGF0SWQpIHJldHVybiBmYWxzZVxyXG4gICAgICAgIGluZGV4LmRlbGV0ZShpZGVtcG90ZW5jeUtleShyZWMpKVxyXG4gICAgICAgIHJlbW92ZWQgKz0gMVxyXG4gICAgICAgIHJldHVybiB0cnVlXHJcbiAgICAgIH1cclxuXHJcbiAgICAgIGZvciAobGV0IGkgPSBidWZmZXIubGVuZ3RoIC0gMTsgaSA+PSAwOyBpIC09IDEpIHtcclxuICAgICAgICBjb25zdCBpdGVtID0gYnVmZmVyW2ldXHJcbiAgICAgICAgaWYgKGl0ZW0gIT09IHVuZGVmaW5lZCAmJiBkcm9wKGl0ZW0ucmVjKSkgYnVmZmVyLnNwbGljZShpLCAxKVxyXG4gICAgICB9XHJcbiAgICAgIGZvciAobGV0IGkgPSBpbmZsaWdodC5sZW5ndGggLSAxOyBpID49IDA7IGkgLT0gMSkge1xyXG4gICAgICAgIGNvbnN0IHJlYyA9IGluZmxpZ2h0W2ldXHJcbiAgICAgICAgaWYgKHJlYyAhPT0gdW5kZWZpbmVkICYmIGRyb3AocmVjKSkgaW5mbGlnaHQuc3BsaWNlKGksIDEpXHJcbiAgICAgIH1cclxuXHJcbiAgICAgIC8vIFx1OTAxMFx1NTIwNlx1NzI0N1x1OTFDRFx1NTE5OVx1RkYxQVx1OEZDN1x1NkVFNFx1OEJFNVx1NEYxQVx1OEJERFx1NzY4NFx1ODg0Q1x1RkYwQ1x1NTE0OFx1NTE5OVx1NEUzNFx1NjVGNlx1NjU4N1x1NEVGNlx1NTE4RFx1NjUzOVx1NTQwRFx1RkYwQ1x1NEUyRFx1NjVBRFx1NEUwRFx1NEYxQVx1NzU1OVx1NEUwQlx1NTM0QVx1NTIyMFx1NzJCNlx1NjAwMVxyXG4gICAgICBmb3IgKGNvbnN0IG5hbWUgb2Ygc2hhcmROYW1lcygpKSB7XHJcbiAgICAgICAgY29uc3QgcGF0aCA9IGpvaW4oZmVlZERpciwgbmFtZSlcclxuICAgICAgICBsZXQgdGV4dDogc3RyaW5nXHJcbiAgICAgICAgdHJ5IHtcclxuICAgICAgICAgIHRleHQgPSByZWFkRmlsZVN5bmMocGF0aCwgJ3V0ZjgnKVxyXG4gICAgICAgIH0gY2F0Y2gge1xyXG4gICAgICAgICAgY29udGludWVcclxuICAgICAgICB9XHJcbiAgICAgICAgY29uc3QgbGluZXMgPSB0ZXh0LnNwbGl0KCdcXG4nKVxyXG4gICAgICAgIGNvbnN0IGtlcHQ6IHN0cmluZ1tdID0gW11cclxuICAgICAgICBsZXQgaGl0ID0gZmFsc2VcclxuICAgICAgICBmb3IgKGNvbnN0IGxpbmUgb2YgbGluZXMpIHtcclxuICAgICAgICAgIGlmIChsaW5lLnRyaW0oKSA9PT0gJycpIGNvbnRpbnVlXHJcbiAgICAgICAgICBjb25zdCByZWMgPSBwYXJzZUxpbmUobGluZSlcclxuICAgICAgICAgIGlmIChyZWMgIT09IG51bGwgJiYgcmVjLmNoYXRJZCA9PT0gY2hhdElkKSB7XHJcbiAgICAgICAgICAgIGhpdCA9IHRydWVcclxuICAgICAgICAgICAgaW5kZXguZGVsZXRlKGlkZW1wb3RlbmN5S2V5KHJlYykpXHJcbiAgICAgICAgICAgIHJlbW92ZWQgKz0gMVxyXG4gICAgICAgICAgICBjb250aW51ZVxyXG4gICAgICAgICAgfVxyXG4gICAgICAgICAga2VwdC5wdXNoKGxpbmUpXHJcbiAgICAgICAgfVxyXG4gICAgICAgIGlmICghaGl0KSBjb250aW51ZVxyXG4gICAgICAgIHRyeSB7XHJcbiAgICAgICAgICBjb25zdCB0bXAgPSBgJHtwYXRofS50bXAtJHtwcm9jZXNzLnBpZH0tcm1gXHJcbiAgICAgICAgICB3cml0ZUZpbGVTeW5jKHRtcCwga2VwdC5tYXAoKGxpbmUpID0+IGAke2xpbmV9XFxuYCkuam9pbignJyksICd1dGY4JylcclxuICAgICAgICAgIHJlbmFtZVN5bmModG1wLCBwYXRoKVxyXG4gICAgICAgIH0gY2F0Y2ggKGVycikge1xyXG4gICAgICAgICAgbG9nPy53YXJuKGBmZWVkIFx1NkUwNVx1OTY2NCAke2NoYXRJZH0gXHU1OTMxXHU4RDI1XHVGRjFBJHtuYW1lfSAke2VyciBpbnN0YW5jZW9mIEVycm9yID8gZXJyLm1lc3NhZ2UgOiBTdHJpbmcoZXJyKX1gKVxyXG4gICAgICAgIH1cclxuICAgICAgfVxyXG4gICAgICByZXR1cm4gcmVtb3ZlZFxyXG4gICAgfSxcclxuXHJcbiAgICBmbHVzaCxcclxuXHJcbiAgICBzdGF0cygpOiB7IGJhZExpbmVzOiBudW1iZXI7IGJ1ZmZlcmVkOiBudW1iZXI7IGZpbGVzOiBudW1iZXIgfSB7XHJcbiAgICAgIHJldHVybiB7IGJhZExpbmVzOiBiYWRLZXlzLnNpemUsIGJ1ZmZlcmVkOiBidWZmZXIubGVuZ3RoLCBmaWxlczogc2hhcmROYW1lcygpLmxlbmd0aCB9XHJcbiAgICB9LFxyXG5cclxuICAgIGFzeW5jIGNsb3NlKCk6IFByb21pc2U8dm9pZD4ge1xyXG4gICAgICBpZiAoY2xvc2VkKSByZXR1cm5cclxuICAgICAgY2xvc2VkID0gdHJ1ZVxyXG4gICAgICBjbGVhclRpbWVyKClcclxuICAgICAgYXdhaXQgZmx1c2goKVxyXG4gICAgfSxcclxuICB9XHJcbn1cclxuIiwgIi8vIEx1bWEgXHUwMEI3IFx1NEU4Qlx1NEVGNlx1NTE2NVx1NTNFM1x1RkYxQVx1Njc0M1x1OTY1MFx1OTVGOCBcdTIxOTIgXHU3ODZDXHU4RkM3XHU2RUU0IFx1MjE5MiBcdTg0M0RcdTc2RDggXHUyMTkyIFx1NTIwNlx1NTNEMVx1RkYwOFx1N0VBRlx1OTAzQlx1OEY5MVx1RkYwQ1x1NEUwRFx1NzhCMFx1OEZERVx1NjNBNVx1NUM0Mlx1RkYwOVxyXG4vL1xyXG4vLyBcdThCQkVcdThCQTFcdTg5QzFcdTMwMEFRUSBcdTZEODhcdTYwNkZcdTYzQTVcdTY1MzZcdTRFMEVcdTVCNThcdTUwQThcdTY3M0FcdTUyMzZcdTMwMEJcdTAwQTczLjVcdUZGMUFcclxuLy8gICBvbkV2ZW50KGV2KTpcclxuLy8gICAgIDEuIFx1ODlFM1x1Njc5MCBjaGF0SWRcdUZGMDhcdTdGQTQgLyBcdTc5QzFcdTgwNEFcdUZGMUJcdTY0QTRcdTU2REVcdTkwMUFcdTc3RTVcdTYzMDlcdTdGQTRcdTYyMTZcdTU5N0RcdTUzQ0JcdUZGMDlcclxuLy8gICAgIDIuIFx1NjdFNVx1Njc0M1x1OTY1MFx1NzBFRFx1ODg2OFx1RkYxQVx1NjVFMFx1OEJGQlx1Njc0M1x1OTY1MCBcdTIxOTIgXHU3NkY0XHU2M0E1IHJldHVyblx1RkYwOFx1NEUwRFx1ODQzRFx1NzZEOFx1MzAwMVx1NEUwRFx1NTIwNlx1NTNEMVx1RkYwOVxyXG4vLyAgICAgMy4gXHU3ODZDXHU4RkM3XHU2RUU0XHVGRjFBXHU4MUVBXHU1REYxXHU1M0QxXHU3Njg0XHUzMDAxXHU3QTdBXHU2RDg4XHU2MDZGXHJcbi8vICAgICA0LiBmZWVkLmFwcGVuZCBcdTg0M0RcdTc2RDhcdUZGMENcdTUzRUFcdTY3MDlcdTc3MUZcdTZCNjNcdTY1QjBcdTU4OUVcdUZGMDhcdTk3NUVcdTVFNDJcdTdCNDlcdTU0N0RcdTRFMkRcdUZGMDlcdTYyNEQgZGlzcGF0Y2hcclxuLy9cclxuLy8gcmVxdWVzdCBcdTdDN0JcdTRFOEJcdTRFRjZcdTUzRUFcdTYxMUZcdTc3RTVcdTg0M0RcdTc2RDhcdTMwMDFcdTRFMERcdTUyMDZcdTUzRDFcdUZGMDhcdTU0MENcdTYxMEYvXHU2MkQyXHU3RUREXHU1RkM1XHU5ODdCXHU3NTMxXHU0RTNCXHU0RUJBXHU2NjNFXHU1RjBGXHU2MzA3XHU0RUU0XHU2MjE2XHU1QkExXHU2Mjc5XHU4OUU2XHU1M0QxXHVGRjA5XHVGRjFCXHJcbi8vIG5vdGljZSBcdTdDN0JcdTUzRUFcdTU5MDRcdTc0MDZcdTY0QTRcdTU2REVcdUZGMENcdTY1MzlcdTYyMTBcdTU4OTNcdTc4OTFcdUZGMENcdTRFMERcdTY1QjBcdTU4OUVcdTg4NENcdTMwMDJcclxuLy8gXHU2MTFGXHU3N0U1XHU1QzQyXHU0RTBEXHU1MDVBXHU0RTFBXHU1MkExXHU4RkM3XHU2RUU0XHVGRjA4XHU1OTM0XHU4ODU0XHUzMDAxXHU4RkRFXHU1M0QxXHU1NDA4XHU1RTc2XHU1QzVFXHU0RThFXHU3RjE2XHU2MzkyXHU1QzQyXHVGRjA5XHVGRjBDXHU0RjQ2XHU2NzQzXHU5NjUwXHU1QzVFXHU0RThFXHU1MUM2XHU1MTY1XHVGRjBDXHU1RkM1XHU5ODdCXHU1NzI4XHU4RkQ5XHU0RTAwXHU1QzQyXHUzMDAyXHJcblxyXG5pbXBvcnQgdHlwZSB7IEFjY2Vzc1N0b3JlIH0gZnJvbSAnLi9hY2Nlc3MuanMnXHJcbmltcG9ydCB0eXBlIHsgTG9nU2luayB9IGZyb20gJy4uL2NvcmUvbG9nZ2VyLmpzJ1xyXG5pbXBvcnQgdHlwZSB7IE9uZWJvdEV2ZW50IH0gZnJvbSAnLi4vb25lYm90L3R5cGVzLmpzJ1xyXG5pbXBvcnQgeyB0b0ZlZWRSZWNvcmQgfSBmcm9tICcuL2hpc3RvcnkuanMnXHJcbmltcG9ydCB0eXBlIHsgRmVlZCB9IGZyb20gJy4vZmVlZC5qcydcclxuaW1wb3J0IHR5cGUgeyBGZWVkUmVjb3JkIH0gZnJvbSAnLi90eXBlcy5qcydcclxuXHJcbi8qKiBcdTRFOEJcdTRFRjZcdTUxNjVcdTUzRTNcdTUxRkFcdTUzRTNcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBJbmdyZXNzIHtcclxuICAvKiogXHU4RkRFXHU2M0E1XHU1QzQyXHU2QkNGXHU2NTM2XHU1MjMwXHU0RTAwXHU0RTJBXHU0RThCXHU0RUY2XHU1QzMxXHU4QzAzXHU0RTAwXHU2QjIxXHVGRjFCXHU1MTg1XHU5MEU4XHU0RTBEXHU2MjlCXHU5NTE5XHVGRjA4XHU1M0VBXHU4QkIwXHU2NUU1XHU1RkQ3XHVGRjA5XHUzMDAyICovXHJcbiAgb25FdmVudChldjogT25lYm90RXZlbnQpOiB2b2lkXHJcbn1cclxuXHJcbi8qKiBcdTUyMUJcdTVFRkFcdTRFOEJcdTRFRjZcdTUxNjVcdTUzRTNcdTk3MDBcdTg5ODFcdTc2ODRcdTRGOURcdThENTZcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBJbmdyZXNzT3B0aW9ucyB7XHJcbiAgLyoqIFx1Njc0M1x1OTY1MFx1NzBFRFx1ODg2OFx1RkYxQVx1OEJGQlx1Njc0M1x1OTY1MFx1NjYyRlx1NTFDNlx1NTE2NVx1OTVGOFx1MzAwMiAqL1xyXG4gIGFjY2VzczogQWNjZXNzU3RvcmVcclxuICAvKiogZmVlZFx1RkYxQVx1NjM4OFx1Njc0M1x1NEYxQVx1OEJERFx1NzY4NFx1NkQ4OFx1NjA2Rlx1ODQzRFx1OEZEOVx1OTFDQ1x1MzAwMiAqL1xyXG4gIGZlZWQ6IEZlZWRcclxuICAvKiogXHU4NDNEXHU3NkQ4XHU1NDBFXHU3Njg0XHU1MjA2XHU1M0QxXHU1MUZBXHU1M0UzXHVGRjA4U2lnbmFsIFx1NzUxRlx1NjIxMCAvIFx1NEYxQVx1OEJERFx1OERFRlx1NzUzMVx1NjNBNVx1NTcyOFx1OEZEOVx1OTFDQ1x1RkYwOVx1MzAwMiAqL1xyXG4gIGRpc3BhdGNoOiAocmVjOiBGZWVkUmVjb3JkKSA9PiB2b2lkXHJcbiAgLyoqIFx1NjczQVx1NTY2OFx1NEVCQVx1ODFFQVx1NURGMVx1NzY4NCBRUSBcdTUzRjdcdUZGMUFcdTc1MjhcdTY3NjVcdTc4NkNcdThGQzdcdTZFRTRcdTgxRUFcdTUzRDFcdTZEODhcdTYwNkZcdTMwMDIgKi9cclxuICBzZWxmVWluOiBzdHJpbmdcclxuICAvKiogXHU2NUU1XHU1RkQ3XHU1MUZBXHU1M0UzXHVGRjFBXHU1MzU1XHU0RTJBXHU0RThCXHU0RUY2XHU1OTA0XHU3NDA2XHU1RjAyXHU1RTM4XHU2NUY2XHU1NDRBXHU4QjY2XHVGRjBDXHU0RTBEXHU2MjUzXHU2NUFEXHU4RkRFXHU2M0E1XHUzMDAyICovXHJcbiAgbG9nPzogTG9nU2lua1xyXG59XHJcblxyXG4vKipcclxuICogXHU2MjhBIE9uZUJvdCBcdTRFOEJcdTRFRjZcdTg5RTNcdTY3OTBcdTYyMTBcdTRGMUFcdThCREQgaWRcdUZGMUJcdTg5RTNcdTY3OTBcdTRFMERcdTUxRkFcdTY3NjVcdUZGMDhcdTVGQzNcdThERjNcdTdCNDlcdUZGMDlcdThGRDRcdTU2REUgbnVsbFx1MzAwMlxyXG4gKiBAcGFyYW0gZXYgXHU0RThCXHU0RUY2XHUzMDAyXHJcbiAqIEByZXR1cm5zICdncm91cDoxMjMnIC8gJ3ByaXZhdGU6Nzg5JyAvIG51bGxcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIGNoYXRJZE9mKGV2OiBPbmVib3RFdmVudCk6IHN0cmluZyB8IG51bGwge1xyXG4gIGNvbnN0IGdyb3VwSWQgPSBldi5ncm91cF9pZCA9PT0gdW5kZWZpbmVkIHx8IGV2Lmdyb3VwX2lkID09PSBudWxsID8gJycgOiBTdHJpbmcoZXYuZ3JvdXBfaWQpXHJcbiAgY29uc3QgdXNlcklkID0gZXYudXNlcl9pZCA9PT0gdW5kZWZpbmVkIHx8IGV2LnVzZXJfaWQgPT09IG51bGwgPyAnJyA6IFN0cmluZyhldi51c2VyX2lkKVxyXG5cclxuICBpZiAoZXYucG9zdF90eXBlID09PSAnbWVzc2FnZScgfHwgZXYucG9zdF90eXBlID09PSAnbWVzc2FnZV9zZW50Jykge1xyXG4gICAgaWYgKGV2Lm1lc3NhZ2VfdHlwZSA9PT0gJ2dyb3VwJyAmJiBncm91cElkICE9PSAnJykgcmV0dXJuIGBncm91cDoke2dyb3VwSWR9YFxyXG4gICAgaWYgKGV2Lm1lc3NhZ2VfdHlwZSA9PT0gJ3ByaXZhdGUnICYmIHVzZXJJZCAhPT0gJycpIHJldHVybiBgcHJpdmF0ZToke3VzZXJJZH1gXHJcbiAgICByZXR1cm4gbnVsbFxyXG4gIH1cclxuICBpZiAoZXYucG9zdF90eXBlID09PSAncmVxdWVzdCcpIHtcclxuICAgIGlmIChncm91cElkICE9PSAnJykgcmV0dXJuIGBncm91cDoke2dyb3VwSWR9YFxyXG4gICAgaWYgKHVzZXJJZCAhPT0gJycpIHJldHVybiBgcHJpdmF0ZToke3VzZXJJZH1gXHJcbiAgICByZXR1cm4gbnVsbFxyXG4gIH1cclxuICBpZiAoZXYucG9zdF90eXBlID09PSAnbm90aWNlJykge1xyXG4gICAgaWYgKGV2Lm5vdGljZV90eXBlID09PSAnZ3JvdXBfcmVjYWxsJyAmJiBncm91cElkICE9PSAnJykgcmV0dXJuIGBncm91cDoke2dyb3VwSWR9YFxyXG4gICAgaWYgKGV2Lm5vdGljZV90eXBlID09PSAnZnJpZW5kX3JlY2FsbCcgJiYgdXNlcklkICE9PSAnJykgcmV0dXJuIGBwcml2YXRlOiR7dXNlcklkfWBcclxuICAgIHJldHVybiBudWxsXHJcbiAgfVxyXG4gIHJldHVybiBudWxsXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTUyMjRcdTY1QURcdTY2MkZcdTRFMERcdTY2MkZcdTY3M0FcdTU2NjhcdTRFQkFcdTgxRUFcdTVERjFcdTUzRDFcdTc2ODRcdUZGMDhcdTgxRUFcdTVERjFcdTUzRDFcdTc2ODRcdTRFMERcdTUxNjVcdTVFOTNcdUZGMENcdTkwN0ZcdTUxNERcdTgxRUFcdTk1RUVcdTgxRUFcdTdCNTRcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIGV2IFx1NEU4Qlx1NEVGNlx1MzAwMlxyXG4gKiBAcGFyYW0gc2VsZlVpbiBcdTY3M0FcdTU2NjhcdTRFQkEgUVEgXHU1M0Y3XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NjYyRlx1ODFFQVx1NTNEMVx1NkQ4OFx1NjA2Rlx1OEZENFx1NTZERSB0cnVlXHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiBpc1NlbGYoZXY6IE9uZWJvdEV2ZW50LCBzZWxmVWluOiBzdHJpbmcpOiBib29sZWFuIHtcclxuICBpZiAoZXYucG9zdF90eXBlID09PSAnbWVzc2FnZV9zZW50JykgcmV0dXJuIHRydWVcclxuICBpZiAoc2VsZlVpbiA9PT0gJycpIHJldHVybiBmYWxzZVxyXG4gIHJldHVybiBTdHJpbmcoZXYudXNlcl9pZCA/PyAnJykgPT09IHNlbGZVaW4gfHwgU3RyaW5nKGV2LnNlbmRlcj8udXNlcl9pZCA/PyAnJykgPT09IHNlbGZVaW5cclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NTIyNFx1NjVBRFx1NkQ4OFx1NjA2Rlx1NjYyRlx1NTQyNlx1NEUzQVx1N0E3QVx1RkYwOFx1NkNBMVx1NjcwOVx1NkJCNVx1MzAwMVx1NEU1Rlx1NkNBMVx1NjcwOVx1NTM5Rlx1NTlDQlx1NjU4N1x1NjcyQ1x1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gZXYgXHU0RThCXHU0RUY2XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1N0E3QVx1NkQ4OFx1NjA2Rlx1OEZENFx1NTZERSB0cnVlXHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiBpc0VtcHR5KGV2OiBPbmVib3RFdmVudCk6IGJvb2xlYW4ge1xyXG4gIGNvbnN0IGhhc1JhdyA9IHR5cGVvZiBldi5yYXdfbWVzc2FnZSA9PT0gJ3N0cmluZycgJiYgZXYucmF3X21lc3NhZ2UudHJpbSgpICE9PSAnJ1xyXG4gIGNvbnN0IG1lc3NhZ2UgPSBldi5tZXNzYWdlXHJcbiAgaWYgKEFycmF5LmlzQXJyYXkobWVzc2FnZSkpIHJldHVybiBtZXNzYWdlLmxlbmd0aCA9PT0gMCAmJiAhaGFzUmF3XHJcbiAgaWYgKHR5cGVvZiBtZXNzYWdlID09PSAnc3RyaW5nJykgcmV0dXJuIG1lc3NhZ2UudHJpbSgpID09PSAnJyAmJiAhaGFzUmF3XHJcbiAgcmV0dXJuIG1lc3NhZ2UgPT09IHVuZGVmaW5lZCB8fCBtZXNzYWdlID09PSBudWxsID8gIWhhc1JhdyA6IGZhbHNlXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTUyMUJcdTVFRkFcdTRFOEJcdTRFRjZcdTUxNjVcdTUzRTNcdTMwMDJcclxuICogQHBhcmFtIG9wdGlvbnMgXHU4OUMxIEluZ3Jlc3NPcHRpb25zXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NEU4Qlx1NEVGNlx1NTE2NVx1NTNFM1x1RkYwOG9uRXZlbnRcdUZGMDlcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBjcmVhdGVJbmdyZXNzKG9wdGlvbnM6IEluZ3Jlc3NPcHRpb25zKTogSW5ncmVzcyB7XHJcbiAgY29uc3QgeyBhY2Nlc3MsIGZlZWQsIGRpc3BhdGNoLCBzZWxmVWluLCBsb2cgfSA9IG9wdGlvbnNcclxuXHJcbiAgLyoqXHJcbiAgICogXHU1OTA0XHU3NDA2XHU0RTAwXHU2NzYxIHJlcXVlc3RcdUZGMUFcdTUzRUFcdTg0M0RcdTc2RDhcdUZGMENcdTRFMERcdTg5RTZcdTUzRDFcdTRFRkJcdTRGNTVcdTgxRUFcdTUyQThcdTUyQThcdTRGNUNcdTMwMDJcclxuICAgKiBAcGFyYW0gZXYgXHU0RThCXHU0RUY2XHUzMDAyXHJcbiAgICogQHBhcmFtIGNoYXRJZCBcdTRGMUFcdThCREQgaWRcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBoYW5kbGVSZXF1ZXN0KGV2OiBPbmVib3RFdmVudCwgY2hhdElkOiBzdHJpbmcpOiB2b2lkIHtcclxuICAgIGNvbnN0IHJlYyA9IHRvRmVlZFJlY29yZChldiwgY2hhdElkLCBudWxsLCB7IHNlbGZVaW4gfSlcclxuICAgIHJlYy50ZXh0ID0gSlNPTi5zdHJpbmdpZnkoZXYpXHJcbiAgICByZWMuc2VncyA9IFsncmVxdWVzdCddXHJcbiAgICByZWMubWlkID0gdHlwZW9mIGV2LmZsYWcgPT09ICdzdHJpbmcnICYmIGV2LmZsYWcgIT09ICcnID8gZXYuZmxhZyA6IHJlYy5taWRcclxuICAgIGZlZWQuYXBwZW5kKFtyZWNdKVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU1OTA0XHU3NDA2IG5vdGljZVx1RkYxQVx1NTNFQVx1OEJBNFx1NjRBNFx1NTZERVx1RkYwQ1x1NTE3Nlx1NEY1OVx1NUZGRFx1NzU2NVx1MzAwMlxyXG4gICAqIEBwYXJhbSBldiBcdTRFOEJcdTRFRjZcdTMwMDJcclxuICAgKiBAcGFyYW0gY2hhdElkIFx1NEYxQVx1OEJERCBpZFx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIGhhbmRsZU5vdGljZShldjogT25lYm90RXZlbnQsIGNoYXRJZDogc3RyaW5nKTogdm9pZCB7XHJcbiAgICBpZiAoZXYubm90aWNlX3R5cGUgIT09ICdncm91cF9yZWNhbGwnICYmIGV2Lm5vdGljZV90eXBlICE9PSAnZnJpZW5kX3JlY2FsbCcpIHJldHVyblxyXG4gICAgY29uc3QgbWlkID0gZXYubWVzc2FnZV9pZCA9PT0gdW5kZWZpbmVkIHx8IGV2Lm1lc3NhZ2VfaWQgPT09IG51bGwgPyAnJyA6IFN0cmluZyhldi5tZXNzYWdlX2lkKVxyXG4gICAgaWYgKG1pZCA9PT0gJycpIHJldHVyblxyXG4gICAgZmVlZC5tYXJrUmVjYWxsZWQoY2hhdElkLCBtaWQpXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTRFOEJcdTRFRjZcdTRFM0JcdTZENDFcdTdBMEJcdUZGMUFcdTg5RTNcdTY3OTBcdTRGMUFcdThCREQgXHUyMTkyIFx1Njc0M1x1OTY1MFx1OTVGOCBcdTIxOTIgXHU3ODZDXHU4RkM3XHU2RUU0IFx1MjE5MiBcdTg0M0RcdTc2RDggXHUyMTkyIFx1NTIwNlx1NTNEMVx1MzAwMlxyXG4gICAqIEBwYXJhbSBldiBcdTRFOEJcdTRFRjZcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBoYW5kbGUoZXY6IE9uZWJvdEV2ZW50KTogdm9pZCB7XHJcbiAgICBjb25zdCBjaGF0SWQgPSBjaGF0SWRPZihldilcclxuICAgIGlmIChjaGF0SWQgPT09IG51bGwpIHJldHVyblxyXG4gICAgaWYgKCFhY2Nlc3MuY2FuUmVhZChjaGF0SWQpKSByZXR1cm5cclxuXHJcbiAgICBpZiAoZXYucG9zdF90eXBlID09PSAnbm90aWNlJykge1xyXG4gICAgICBoYW5kbGVOb3RpY2UoZXYsIGNoYXRJZClcclxuICAgICAgcmV0dXJuXHJcbiAgICB9XHJcbiAgICBpZiAoZXYucG9zdF90eXBlID09PSAncmVxdWVzdCcpIHtcclxuICAgICAgaGFuZGxlUmVxdWVzdChldiwgY2hhdElkKVxyXG4gICAgICByZXR1cm5cclxuICAgIH1cclxuICAgIGlmIChldi5wb3N0X3R5cGUgIT09ICdtZXNzYWdlJyAmJiBldi5wb3N0X3R5cGUgIT09ICdtZXNzYWdlX3NlbnQnKSByZXR1cm5cclxuICAgIGlmIChpc1NlbGYoZXYsIHNlbGZVaW4pIHx8IGlzRW1wdHkoZXYpKSByZXR1cm5cclxuXHJcbiAgICBjb25zdCByZWMgPSB0b0ZlZWRSZWNvcmQoZXYsIGNoYXRJZCwgbnVsbCwgeyBzZWxmVWluIH0pXHJcbiAgICAvLyBcdTVFNDJcdTdCNDlcdTU0N0RcdTRFMkRcdUZGMDhcdTkxQ0RcdTU5MERcdTYyOTVcdTkwMTJcdUZGMDlcdTRFMERcdTUxOERcdTUyMDZcdTUzRDFcdUZGMENcdTkwN0ZcdTUxNERcdTRFMEJcdTZFMzhcdTYyOEFcdTU0MENcdTRFMDBcdTY3NjFcdTU5MDRcdTc0MDZcdTRFMjRcdTZCMjFcclxuICAgIGlmIChmZWVkLmFwcGVuZChbcmVjXSkgPiAwKSB7XHJcbiAgICAgIGxvZz8uZGVidWcoYCR7Y2hhdElkfSBbJHtyZWMuc3JjfV0gJHtyZWMubmlja30oJHtyZWMudWlkfSk6ICR7cmVjLnRleHR9YClcclxuICAgICAgZGlzcGF0Y2gocmVjKVxyXG4gICAgfVxyXG4gIH1cclxuXHJcbiAgcmV0dXJuIHtcclxuICAgIG9uRXZlbnQoZXY6IE9uZWJvdEV2ZW50KTogdm9pZCB7XHJcbiAgICAgIHRyeSB7XHJcbiAgICAgICAgaGFuZGxlKGV2KVxyXG4gICAgICB9IGNhdGNoIChlcnJvcikge1xyXG4gICAgICAgIGxvZz8ud2FybihgXHU0RThCXHU0RUY2XHU1MTY1XHU1M0UzXHU1OTA0XHU3NDA2XHU1OTMxXHU4RDI1XHVGRjFBJHtlcnJvciBpbnN0YW5jZW9mIEVycm9yID8gZXJyb3IubWVzc2FnZSA6IFN0cmluZyhlcnJvcil9YClcclxuICAgICAgfVxyXG4gICAgfSxcclxuICB9XHJcbn1cclxuIiwgIi8vIEx1bWEgXHUwMEI3IFx1NjExRlx1NzdFNVx1NUM0Mlx1OEZEMFx1ODg0Q1x1NjVGNlx1ODhDNVx1OTE0RFx1RkYxQVx1NjI4QVx1Njc0M1x1OTY1MCAvIGZlZWQgLyBcdTZFMzhcdTY4MDcgLyBcdTdGM0FcdTUzRTMgLyBcdTU2REVcdTg4NjUgLyBcdTRFOEJcdTRFRjZcdTUxNjVcdTUzRTNcdTRFMzJcdTYyMTBcdTRFMDBcdTRFMkFcdTUzNTVcdTRGOEJcclxuLy9cclxuLy8gXHU4RkQ5XHU2NjJGXHU2QjY1XHU5QUE0IDcgXHU3Njg0XHU2NzAwXHU1QzBGXHU4OEM1XHU5MTREXHU1QzQyXHVGRjA4XHU1QjhDXHU2NTc0XHU1QkJGXHU0RTNCXHU4OEM1XHU5MTREXHU1NzI4XHU1NDBFXHU3RUVEXHU2QjY1XHU5QUE0XHVGRjA5XHVGRjFBXHJcbi8vICAgLSBcdThERUZcdTc1MzFcdTVDNDJcdTUzRUFcdTYyRkZcdThGRDlcdTRFMDBcdTRFMkFcdTUxRkFcdTUzRTNcdUZGMENcdTRFMERcdTUxNzNcdTVGQzNcdTRFMEJcdTk3NjJcdTU0MDQgc3RvcmUgXHU2MDBFXHU0RTQ4XHU1RUZBXHVGRjFCXHJcbi8vICAgLSBncmFudFJlYWQgXHU4RkQ0XHU1NkRFIGNoYW5nZWQ6dHJ1ZSBcdTY1RjZcdTdBQ0JcdTUyM0JcdTYyOEFcdTRGMUFcdThCRERcdTYzOTJcdThGREJcdTU2REVcdTg4NjVcdTk2MUZcdTUyMTdcdUZGMDhcdThGRDlcdTRFMDBcdTZCNjVcdTU3MjhcdThGRDlcdTkxQ0NcdTYzQTVcdUZGMDlcdUZGMUJcclxuLy8gICAtIFx1NTZERVx1ODg2NVx1OEZEQlx1NUVBNlx1NjUzNlx1NjIxMFx1NEUwMFx1NEVGRFx1NTE4NVx1NUI1OFx1NUZFQlx1NzE2N1x1RkYwQ1x1OTc2Mlx1Njc3Rlx1OEY2RVx1OEJFMiAvYmFja2ZpbGwgXHU1QzMxXHU4MEZEXHU3NzBCXHU1MjMwXHUzMDBDXHU2QjYzXHU1NzI4XHU1NDBDXHU2QjY1XHVGRjFBZG9uZS90b3RhbFx1MzAwRFx1RkYxQlxyXG4vLyAgIC0gXHU2MzA5XHU0RjFBXHU4QkREXHU2RTA1XHU5NjY0XHU3RURGXHU0RTAwXHU4RDcwXHU4RkQ5XHU5MUNDXHVGRjFBZmVlZCBcdTg4NEMgKyBcdTZFMzhcdTY4MDcgKyBcdTdGM0FcdTUzRTNcdTRFMDBcdThENzdcdTUyMjBcdUZGMENcdTVFNzZcdTUxOTlcdTRFMDBcdTY3NjEgYXVkaXQgXHU3NTU5XHU3NUQ1XHUzMDAyXHJcblxyXG5pbXBvcnQgdHlwZSB7IExvZ1NpbmsgfSBmcm9tICcuLi9jb3JlL2xvZ2dlci5qcydcclxuaW1wb3J0IHsgcmVkYWN0IH0gZnJvbSAnLi4vY29yZS9yZWRhY3QuanMnXHJcbmltcG9ydCB7IGRhdGFEaXIgYXMgbHVtYURhdGFEaXIgfSBmcm9tICcuLi9jb3JlL3N0b3JlLmpzJ1xyXG5pbXBvcnQgeyBjcmVhdGVBY2Nlc3NTdG9yZSB9IGZyb20gJy4vYWNjZXNzLmpzJ1xyXG5pbXBvcnQgdHlwZSB7IEFjY2Vzc1N0b3JlLCBDaGF0UGVybXMgfSBmcm9tICcuL2FjY2Vzcy5qcydcclxuaW1wb3J0IHR5cGUgeyBIaXN0b3J5TXNnIH0gZnJvbSAnLi9oaXN0b3J5LmpzJ1xyXG5pbXBvcnQgeyBjcmVhdGVBdWRpdCB9IGZyb20gJy4vYXVkaXQuanMnXHJcbmltcG9ydCB0eXBlIHsgQXVkaXRTdG9yZSB9IGZyb20gJy4vYXVkaXQuanMnXHJcbmltcG9ydCB7IGNyZWF0ZUJhY2tmaWxsV29ya2VyIH0gZnJvbSAnLi9iYWNrZmlsbC5qcydcclxuaW1wb3J0IHR5cGUgeyBCYWNrZmlsbFByb2dyZXNzLCBCYWNrZmlsbFJlYXNvbiwgQmFja2ZpbGxXb3JrZXIgfSBmcm9tICcuL2JhY2tmaWxsLmpzJ1xyXG5pbXBvcnQgeyBvcGVuQ3Vyc29ycywgb3BlbkdhcHMgfSBmcm9tICcuL2N1cnNvcnMuanMnXHJcbmltcG9ydCB0eXBlIHsgQ3Vyc29yU3RvcmUsIEdhcFN0b3JlIH0gZnJvbSAnLi9jdXJzb3JzLmpzJ1xyXG5pbXBvcnQgeyBvcGVuRmVlZCB9IGZyb20gJy4vZmVlZC5qcydcclxuaW1wb3J0IHR5cGUgeyBGZWVkIH0gZnJvbSAnLi9mZWVkLmpzJ1xyXG5pbXBvcnQgeyBjcmVhdGVJbmdyZXNzIH0gZnJvbSAnLi9pbmdyZXNzLmpzJ1xyXG5pbXBvcnQgdHlwZSB7IEluZ3Jlc3MgfSBmcm9tICcuL2luZ3Jlc3MuanMnXHJcbmltcG9ydCB0eXBlIHsgRmVlZFJlY29yZCB9IGZyb20gJy4vdHlwZXMuanMnXHJcblxyXG4vKiogXHU5NzYyXHU2NzdGXHU0RTBBXHU4OTgxXHU3NzBCXHU3Njg0XHU1NkRFXHU4ODY1XHU4RkRCXHU1RUE2XHU1RkVCXHU3MTY3XHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgQmFja2ZpbGxWaWV3IHtcclxuICAvKiogXHU2QjYzXHU1NzI4XHU1NkRFXHU4ODY1XHU3Njg0XHU0RjFBXHU4QkREXHU0RTBFXHU4RkRCXHU1RUE2XHVGRjFCXHU3QTdBXHU5NUYyXHU2NUY2XHU0RTNBIG51bGxcdTMwMDIgKi9cclxuICBjdXJyZW50OiB7IGNoYXRJZDogc3RyaW5nOyBkb25lOiBudW1iZXI7IHRvdGFsOiBudW1iZXIgfSB8IG51bGxcclxuICAvKiogXHU1REYyXHU1MTY1XHU5NjFGXHU0RjQ2XHU4RkQ4XHU2Q0ExXHU4REQxXHU1QjhDXHU3Njg0XHU0RjVDXHU0RTFBXHU2NTcwXHVGRjA4XHU1NDJCXHU2QjYzXHU1NzI4XHU4REQxXHU3Njg0XHVGRjA5XHUzMDAyICovXHJcbiAgcGVuZGluZzogbnVtYmVyXHJcbiAgLyoqIFx1NjcwMFx1OEZEMVx1NEUwMFx1NkIyMVx1NTZERVx1ODg2NVx1NUI4Q1x1NjIxMFx1NzY4NFx1NEYxQVx1OEJERFx1RkYxQlx1NEUwMFx1NkIyMVx1OTBGRFx1NkNBMVx1OEREMVx1OEZDN1x1NjVGNlx1NEUzQSBudWxsXHUzMDAyICovXHJcbiAgbGFzdDogeyBjaGF0SWQ6IHN0cmluZzsgYXQ6IG51bWJlciB9IHwgbnVsbFxyXG59XHJcblxyXG4vKiogXHU2NTM5XHU2NzQzXHU5NjUwXHU3Njg0XHU3RUQzXHU2NzlDXHVGRjA4XHU3NkY0XHU2M0E1XHU3RUQ5XHU5NzYyXHU2NzdGXHU2M0E1XHU1M0UzXHU1RjUzXHU1NENEXHU1RTk0XHU0RjUzXHVGRjA5XHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgQWNjZXNzQ2hhbmdlIHtcclxuICAvKiogXHU0RjFBXHU4QkREIGlkXHUzMDAyICovXHJcbiAgY2hhdElkOiBzdHJpbmdcclxuICAvKiogXHU2NTM5XHU1QjhDXHU0RTRCXHU1NDBFXHU3Njg0XHU4QkZCXHU2NzQzXHU5NjUwXHUzMDAyICovXHJcbiAgcmVhZDogYm9vbGVhblxyXG4gIC8qKiBcdTY1MzlcdTVCOENcdTRFNEJcdTU0MEVcdTc2ODRcdTUxOTlcdTY3NDNcdTk2NTBcdTMwMDIgKi9cclxuICB3cml0ZTogYm9vbGVhblxyXG4gIC8qKiBcdTY3MkNcdTZCMjFcdTY2MkZcdTU0MjZcdTc3MUZcdTc2ODRcdTY1MzlcdTRFODZcdTY3NDNcdTk2NTBcdUZGMDhcdTkxQ0RcdTU5MERcdTYzODhcdTRFODhcdTRFM0EgZmFsc2VcdUZGMDlcdTMwMDIgKi9cclxuICBjaGFuZ2VkOiBib29sZWFuXHJcbiAgLyoqIFx1NjYyRlx1NTQyNlx1NTZFMFx1NkI2NFx1NTQyRlx1NTJBOFx1NEU4Nlx1NTM4Nlx1NTNGMlx1NTZERVx1ODg2NVx1MzAwMiAqL1xyXG4gIGJhY2tmaWxsU3RhcnRlZDogYm9vbGVhblxyXG4gIC8qKiBcdTVCOENcdTY1NzRcdTY3NDNcdTk2NTBcdThCQjBcdTVGNTVcdUZGMDhcdTU0MkJcdTYzODhcdTRFODggLyBcdTY0QTRcdTk1MDBcdTY1RjZcdTUyM0JcdUZGMDlcdTMwMDIgKi9cclxuICBwZXJtczogQ2hhdFBlcm1zXHJcbn1cclxuXHJcbi8qKiBcdTYzMDlcdTRGMUFcdThCRERcdTZFMDVcdTk2NjRcdTc2ODRcdTdFRDNcdTY3OUNcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBSZW1vdmVSZXN1bHQge1xyXG4gIC8qKiBcdTRGMUFcdThCREQgaWRcdTMwMDIgKi9cclxuICBjaGF0SWQ6IHN0cmluZ1xyXG4gIC8qKiBcdTUyMjBcdTYzODlcdTc2ODRcdTZEODhcdTYwNkZcdTY3NjFcdTY1NzBcdTMwMDIgKi9cclxuICByZW1vdmVkOiBudW1iZXJcclxuICAvKiogXHU2RTM4XHU2ODA3XHU2NjJGXHU1NDI2XHU0RTAwXHU1RTc2XHU1MjIwXHU5NjY0XHUzMDAyICovXHJcbiAgY3Vyc29yczogYm9vbGVhblxyXG4gIC8qKiBcdTUyMjBcdTYzODlcdTc2ODRcdTdGM0FcdTUzRTNcdTY3NjFcdTY1NzBcdTMwMDIgKi9cclxuICBnYXBzOiBudW1iZXJcclxufVxyXG5cclxuLyoqIFx1NTIxQlx1NUVGQVx1OEZEMFx1ODg0Q1x1NjVGNlx1OTcwMFx1ODk4MVx1NzY4NFx1NEY5RFx1OEQ1Nlx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIEZlZWRSdW50aW1lT3B0aW9ucyB7XHJcbiAgLyoqIFx1NjNEMlx1NEVGNlx1NjU3MFx1NjM2RVx1NjgzOVx1NzZFRVx1NUY1NVx1RkYxQlx1NEUwRFx1NEYyMFx1NzUyOCBzdG9yZS50cyBcdTc2ODQgZGF0YURpcigpXHVGRjA4XHU1M0Q3IExVTUFfREFUQV9ESVIgXHU1RjcxXHU1NENEXHVGRjA5XHUzMDAyICovXHJcbiAgZGF0YURpcj86IHN0cmluZ1xyXG4gIC8qKiBcdTRFM0JcdTRFQkEgUVEgXHU1M0Y3XHVGRjFBXHU0RTNCXHU0RUJBXHU3OUMxXHU4MDRBXHU2MDUyXHU4QkZCXHU1MTk5XHUzMDAxXHU0RTBEXHU4NDNEIGFjY2Vzcy5qc29uXHUzMDAyXHJcbiAgICogIFx1NEYyMFx1NTFGRFx1NjU3MFx1NjVGNlx1NkJDRlx1NkIyMVx1NzNCMFx1NTNENlx1RkYwOFx1OTc2Mlx1Njc3Rlx1NjUzOVx1NTNGN1x1NTQwRVx1N0FDQlx1NTM3M1x1NzUxRlx1NjU0OFx1RkYwOVx1MzAwMiAqL1xyXG4gIG93bmVyVWluOiBzdHJpbmcgfCAoKCkgPT4gc3RyaW5nKVxyXG4gIC8qKiBcdTY3M0FcdTU2NjhcdTRFQkEgUVEgXHU1M0Y3XHVGRjFBXHU3ODZDXHU4RkM3XHU2RUU0XHU4MUVBXHU1M0QxXHU2RDg4XHU2MDZGXHUzMDAxXHU1MjI0XHU1QjlBIGF0Qm90XHUzMDAyICovXHJcbiAgc2VsZlVpbjogc3RyaW5nXHJcbiAgLyoqIFx1NTNENlx1NUY1M1x1NTI0RFx1NjVGNlx1NTIzQlx1RkYwQ1x1OUVEOFx1OEJBNCBEYXRlLm5vd1x1RkYxQlx1NkQ0Qlx1OEJENVx1NkNFOFx1NTE2NVx1NTA0N1x1NjVGNlx1OTQ5Rlx1MzAwMiAqL1xyXG4gIG5vdz86ICgpID0+IG51bWJlclxyXG4gIC8qKiBcdTY1RTVcdTVGRDdcdTUxRkFcdTUzRTNcdTMwMDIgKi9cclxuICBsb2c/OiBMb2dTaW5rXHJcbiAgLyoqIFx1NjJDOVx1NEUwMFx1OTg3NVx1NTM4Nlx1NTNGMlx1RkYxQlx1OEZERVx1NjNBNVx1NUM0Mlx1NjNBNVx1NTk3RFx1NTQwRVx1NzUzMVx1ODhDNVx1OTE0RFx1NUM0Mlx1NkNFOFx1NTE2NVx1RkYwQ1x1NEUwRFx1NEYyMFx1NjVGNlx1NTZERVx1ODg2NVx1NTNFQVx1OEJCMFx1NjVFNVx1NUZEN1x1MzAwMiAqL1xyXG4gIGZldGNoPzogKGNoYXRJZDogc3RyaW5nLCBwYWdlOiB7IHNlcT86IG51bWJlcjsgY291bnQ6IG51bWJlciB9KSA9PiBQcm9taXNlPEhpc3RvcnlNc2dbXT5cclxuICAvKiogXHU2QkNGXHU3OUNEXHU1NkRFXHU4ODY1XHU1MzlGXHU1NkUwXHU3Njg0XHU2QjIxXHU2NTcwXHU0RTBBXHU5NjUwXHVGRjBDXHU5RUQ4XHU4QkE0IDUwMCAvIDIwMCAvIDUwXHUzMDAyICovXHJcbiAgbGltaXRzPzogUmVjb3JkPEJhY2tmaWxsUmVhc29uLCBudW1iZXI+XHJcbiAgLyoqIFx1NTM1NVx1OTg3NVx1Njc2MVx1NjU3MFx1RkYwQ1x1OUVEOFx1OEJBNCA1MFx1MzAwMiAqL1xyXG4gIHBhZ2VTaXplPzogbnVtYmVyXHJcbiAgLyoqIFx1NzZGOFx1OTBCQlx1NEUyNFx1NkIyMVx1OEJGN1x1NkM0Mlx1NEU0Qlx1OTVGNFx1NzY4NFx1N0I0OVx1NUY4NVx1RkYwQ1x1OUVEOFx1OEJBNCA1MDBtc1x1MzAwMiAqL1xyXG4gIHJlcXVlc3RJbnRlcnZhbE1zPzogbnVtYmVyXHJcbiAgLyoqIFx1N0I0OVx1NUY4NVx1NUI5RVx1NzNCMFx1RkYxQlx1NkQ0Qlx1OEJENVx1NkNFOFx1NTE2NVx1MzAwQ1x1NTNFQVx1NjNBOFx1OEZEQlx1NTA0N1x1NjVGNlx1OTQ5Rlx1MzAwRFx1NzY4NFx1NzI0OFx1NjcyQ1x1MzAwMiAqL1xyXG4gIHNsZWVwPzogKG1zOiBudW1iZXIpID0+IFByb21pc2U8dm9pZD5cclxuICAvKiogXHU4NDNEXHU3NkQ4XHU1NDBFXHU3Njg0XHU1MjA2XHU1M0QxXHU1MUZBXHU1M0UzXHVGRjA4U2lnbmFsIC8gXHU0RjFBXHU4QkREXHU4REVGXHU3NTMxXHU3Njg0XHU2MzAyXHU3MEI5XHVGRjA5XHVGRjFCXHU5RUQ4XHU4QkE0XHU0RUMwXHU0RTQ4XHU5MEZEXHU0RTBEXHU1MDVBXHUzMDAyICovXHJcbiAgZGlzcGF0Y2g/OiAocmVjOiBGZWVkUmVjb3JkKSA9PiB2b2lkXHJcbn1cclxuXHJcbi8qKiBcdThGRDBcdTg4NENcdTY1RjZcdTUxRkFcdTUzRTNcdUZGMUFcdThERUZcdTc1MzFcdTRFMEVcdTk3NjJcdTY3N0ZcdTUzRUFcdThCQTRcdThGRDlcdTRFMDBcdTVDNDJcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBGZWVkUnVudGltZSB7XHJcbiAgLyoqIFx1Njc0M1x1OTY1MFx1NzBFRFx1ODg2OFx1MzAwMiAqL1xyXG4gIGFjY2VzczogQWNjZXNzU3RvcmVcclxuICAvKiogXHU2RDg4XHU2MDZGXHU1QjU4XHU1MEE4XHUzMDAyICovXHJcbiAgZmVlZDogRmVlZFxyXG4gIC8qKiBcdTZFMzhcdTY4MDdcdTMwMDIgKi9cclxuICBjdXJzb3JzOiBDdXJzb3JTdG9yZVxyXG4gIC8qKiBcdTdGM0FcdTUzRTNcdTMwMDIgKi9cclxuICBnYXBzOiBHYXBTdG9yZVxyXG4gIC8qKiBcdTY1NEZcdTYxMUZcdTUyQThcdTRGNUNcdTc1NTlcdTc1RDVcdTMwMDIgKi9cclxuICBhdWRpdDogQXVkaXRTdG9yZVxyXG4gIC8qKiBcdTU2REVcdTg4NjVcdTk2MUZcdTUyMTdcdTMwMDIgKi9cclxuICBiYWNrZmlsbDogQmFja2ZpbGxXb3JrZXJcclxuICAvKiogXHU0RThCXHU0RUY2XHU1MTY1XHU1M0UzXHVGRjA4XHU4RkRFXHU2M0E1XHU1QzQyXHU2M0E1XHU0RTBBXHU1NDBFXHU3NTMxXHU1QjgzXHU1NTgyXHU0RThCXHU0RUY2XHVGRjA5XHUzMDAyICovXHJcbiAgaW5ncmVzczogSW5ncmVzc1xyXG4gIC8qKiBcdTYzOTJcdTRFMDBcdTZCMjEgcmVzdGFydCBcdTU2REVcdTg4NjVcdUZGMDhcdTRFM0JcdTRFQkFcdTc5QzFcdTgwNEEgKyBcdTVERjJcdTYzODhcdTY3NDNcdTRGMUFcdThCRERcdUZGMDlcdUZGMENcdTg4NjVcdTRFMEEgRFNIIFx1NTE3M1x1OTVFRFx1NjcxRlx1OTVGNFx1NzY4NFx1NkQ4OFx1NjA2Rlx1RkYxQlx1NTNFRlx1OTFDRFx1NTkwRFx1OEMwM1x1NzUyOFx1RkYwQ1x1NUU0Mlx1N0I0OVx1OTc2MCBmZWVkIFx1NEUwRVx1NkUzOFx1NjgwN1x1MzAwMiAqL1xyXG4gIHN0YXJ0KCk6IHZvaWRcclxuICAvKiogXHU1QjlFXHU2NUY2XHU4RkRFXHU2M0E1XHU2NUFEXHU3RUJGXHU1NDBFXHU5MUNEXHU2NUIwXHU4RkRFXHU0RTBBXHVGRjA4ZnJvbVx1MjE5MnRvIFx1N0E5N1x1NTNFM1x1NkNBMVx1NTcyOFx1NjUzNlx1RkYwOVx1RkYxQVx1N0VEOVx1NjM4OFx1Njc0M1x1NEYxQVx1OEJERFx1OEJCMFx1N0YzQVx1NTNFM1x1NUU3Nlx1NjM5MiByZWNvbm5lY3QgXHU1NkRFXHU4ODY1XHUzMDAyICovXHJcbiAgbm90ZURpc2Nvbm5lY3QoZnJvbTogbnVtYmVyLCB0bzogbnVtYmVyKTogdm9pZFxyXG4gIC8qKiBcdTY1MzlcdThCRkIgLyBcdTUxOTlcdTY3NDNcdTk2NTBcdUZGMUJcdTYzODhcdTRFODhcdThCRkJcdTY3NDNcdTk2NTBcdTRFMTRcdTc3MUZcdTc2ODRcdTUzRDhcdTY2RjRcdTY1RjZcdTgxRUFcdTUyQThcdTYzOTJcdTU2REVcdTg4NjVcdTMwMDIgKi9cclxuICBzZXRBY2Nlc3MoY2hhdElkOiBzdHJpbmcsIHBhdGNoOiB7IHJlYWQ/OiBib29sZWFuOyB3cml0ZT86IGJvb2xlYW4gfSk6IEFjY2Vzc0NoYW5nZVxyXG4gIC8qKiBcdTUzRDZcdTU2REVcdTg4NjVcdThGREJcdTVFQTZcdTVGRUJcdTcxNjdcdUZGMDhcdTk3NjJcdTY3N0ZcdThGNkVcdThCRTJcdUZGMDlcdTMwMDIgKi9cclxuICBiYWNrZmlsbFN0YXRlKCk6IEJhY2tmaWxsVmlld1xyXG4gIC8qKiBcdTYzMDlcdTRGMUFcdThCRERcdTZFMDVcdTk2NjRcdTZEODhcdTYwNkZcdTMwMDFcdTZFMzhcdTY4MDdcdTMwMDFcdTdGM0FcdTUzRTNcdTVFNzZcdTc1NTlcdTc1RDVcdTMwMDIgKi9cclxuICByZW1vdmVDaGF0KGNoYXRJZDogc3RyaW5nLCB2aWE/OiBzdHJpbmcpOiBQcm9taXNlPFJlbW92ZVJlc3VsdD5cclxuICAvKiogXHU3QjQ5XHU1NkRFXHU4ODY1XHU5NjFGXHU1MjE3XHU4REQxXHU1QjhDXHVGRjA4XHU2RDRCXHU4QkQ1XHU0RTBFXHU1Mzc4XHU4RjdEXHU2NUY2XHU3NTI4XHVGRjA5XHUzMDAyICovXHJcbiAgaWRsZSgpOiBQcm9taXNlPHZvaWQ+XHJcbiAgLyoqIFx1NUYzQVx1NTIzNiBmbHVzaCBcdTVFNzZcdTUwNUNcdTVCOUFcdTY1RjZcdTU2NjhcdUZGMDhcdTYzMDJcdTVCQkZcdTRFM0JcdTc1MUZcdTU0N0RcdTU0NjhcdTY3MUZcdUZGMDlcdTMwMDIgKi9cclxuICBjbG9zZSgpOiBQcm9taXNlPHZvaWQ+XHJcbn1cclxuXHJcbi8qKiBcdTU2REVcdTg4NjVcdTRFMEFcdTk2NTBcdTlFRDhcdThCQTRcdTUwM0NcdUZGMUFcdTk5OTZcdTZCMjFcdTYzODhcdTRFODggLyBcdTVGMDBcdTY3M0FcdTg4NjVcdTlGNTAgLyBcdTkxQ0RcdThGREVcdTg4NjVcdTlGNTBcdTMwMDIgKi9cclxuY29uc3QgREVGQVVMVF9MSU1JVFM6IFJlY29yZDxCYWNrZmlsbFJlYXNvbiwgbnVtYmVyPiA9IHsgZ3JhbnQ6IDUwMCwgcmVzdGFydDogMjAwLCByZWNvbm5lY3Q6IDUwIH1cclxuXHJcbi8qKlxyXG4gKiBcdTY3ODRcdTkwMjBcdThGRDBcdTg4NENcdTY1RjZcdUZGMUFcdTYyNDBcdTY3MDkgc3RvcmUgXHU1MTcxXHU3NTI4XHU0RTAwXHU0RTJBXHU2NTcwXHU2MzZFXHU3NkVFXHU1RjU1XHU0RTBFXHU2NUY2XHU5NDlGXHUzMDAyXHJcbiAqIEBwYXJhbSBvcHRpb25zIFx1ODlDMSBGZWVkUnVudGltZU9wdGlvbnNcdTMwMDJcclxuICogQHJldHVybnMgXHU4RkQwXHU4ODRDXHU2NUY2XHU1MUZBXHU1M0UzXHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gY3JlYXRlRmVlZFJ1bnRpbWUob3B0aW9uczogRmVlZFJ1bnRpbWVPcHRpb25zKTogRmVlZFJ1bnRpbWUge1xyXG4gIGNvbnN0IG5vdyA9IG9wdGlvbnMubm93ID8/IERhdGUubm93XHJcbiAgY29uc3QgbG9nID0gb3B0aW9ucy5sb2dcclxuICBjb25zdCBkaXIgPSBvcHRpb25zLmRhdGFEaXIgPz8gbHVtYURhdGFEaXIoKVxyXG5cclxuICBjb25zdCBhY2Nlc3MgPSBjcmVhdGVBY2Nlc3NTdG9yZSh7IGRhdGFEaXI6IGRpciwgb3duZXJVaW46IG9wdGlvbnMub3duZXJVaW4sIG5vdywgbG9nIH0pXHJcbiAgY29uc3QgZmVlZCA9IG9wZW5GZWVkKHsgZGF0YURpcjogZGlyLCBub3csIGxvZyB9KVxyXG4gIGNvbnN0IGN1cnNvcnMgPSBvcGVuQ3Vyc29ycyh7IGRhdGFEaXI6IGRpciwgbG9nIH0pXHJcbiAgY29uc3QgZ2FwcyA9IG9wZW5HYXBzKHsgZGF0YURpcjogZGlyLCBsb2cgfSlcclxuICBjb25zdCBhdWRpdCA9IGNyZWF0ZUF1ZGl0KHsgZGF0YURpcjogZGlyLCBub3csIGxvZyB9KVxyXG5cclxuICAvKiogXHU2QjYzXHU1NzI4XHU4REQxXHU3Njg0XHU0RjFBXHU4QkREXHU4RkRCXHU1RUE2XHVGRjFCXHU3QTdBXHU5NUYyXHU2NUY2XHU0RTNBIG51bGxcdTMwMDIgKi9cclxuICBsZXQgY3VycmVudDogeyBjaGF0SWQ6IHN0cmluZzsgZG9uZTogbnVtYmVyOyB0b3RhbDogbnVtYmVyIH0gfCBudWxsID0gbnVsbFxyXG4gIC8qKiBcdTVERjJcdTUxNjVcdTk2MUZcdTRGNDZcdThGRDhcdTZDQTFcdThERDFcdTVCOENcdTc2ODRcdTRGNUNcdTRFMUFcdTY1NzBcdTMwMDIgKi9cclxuICBsZXQgcGVuZGluZyA9IDBcclxuICAvKiogXHU2NzAwXHU4RkQxXHU0RTAwXHU2QjIxXHU1NkRFXHU4ODY1XHU1QjhDXHU2MjEwXHU3Njg0XHU0RjFBXHU4QkREXHUzMDAyICovXHJcbiAgbGV0IGxhc3Q6IHsgY2hhdElkOiBzdHJpbmc7IGF0OiBudW1iZXIgfSB8IG51bGwgPSBudWxsXHJcblxyXG4gIGNvbnN0IGJhY2tmaWxsID0gY3JlYXRlQmFja2ZpbGxXb3JrZXIoe1xyXG4gICAgZmVlZCxcclxuICAgIGN1cnNvcnMsXHJcbiAgICBnYXBzLFxyXG4gICAgZmV0Y2g6XHJcbiAgICAgIG9wdGlvbnMuZmV0Y2ggPz9cclxuICAgICAgKGFzeW5jICgpID0+IHtcclxuICAgICAgICB0aHJvdyBuZXcgRXJyb3IoJ09uZUJvdCBcdTdGNTFcdTUxNzNcdThGRDhcdTZDQTFcdTYzQTVcdTUxNjVcdUZGMENcdTU2REVcdTg4NjVcdTY2ODJcdTRFMERcdTUzRUZcdTc1MjgnKVxyXG4gICAgICB9KSxcclxuICAgIGxpbWl0czogb3B0aW9ucy5saW1pdHMgPz8gREVGQVVMVF9MSU1JVFMsXHJcbiAgICBwYWdlU2l6ZTogb3B0aW9ucy5wYWdlU2l6ZSxcclxuICAgIHJlcXVlc3RJbnRlcnZhbE1zOiBvcHRpb25zLnJlcXVlc3RJbnRlcnZhbE1zLFxyXG4gICAgc2xlZXA6IG9wdGlvbnMuc2xlZXAsXHJcbiAgICBub3csXHJcbiAgICBzZWxmVWluOiBvcHRpb25zLnNlbGZVaW4sXHJcbiAgICBsb2csXHJcbiAgfSlcclxuXHJcbiAgYmFja2ZpbGwub25Qcm9ncmVzcygocHJvZ3Jlc3M6IEJhY2tmaWxsUHJvZ3Jlc3MpOiB2b2lkID0+IHtcclxuICAgIGN1cnJlbnQgPSB7IGNoYXRJZDogcHJvZ3Jlc3MuY2hhdElkLCBkb25lOiBwcm9ncmVzcy5kb25lLCB0b3RhbDogcHJvZ3Jlc3MudG90YWwgfVxyXG4gIH0pXHJcbiAgYmFja2ZpbGwub25Eb25lKChkb25lKTogdm9pZCA9PiB7XHJcbiAgICBwZW5kaW5nID0gTWF0aC5tYXgoMCwgcGVuZGluZyAtIDEpXHJcbiAgICBpZiAoY3VycmVudD8uY2hhdElkID09PSBkb25lLmNoYXRJZCkgY3VycmVudCA9IG51bGxcclxuICAgIGxhc3QgPSB7IGNoYXRJZDogZG9uZS5jaGF0SWQsIGF0OiBub3coKSB9XHJcbiAgfSlcclxuXHJcbiAgY29uc3QgaW5ncmVzcyA9IGNyZWF0ZUluZ3Jlc3Moe1xyXG4gICAgYWNjZXNzLFxyXG4gICAgZmVlZCxcclxuICAgIGRpc3BhdGNoOiBvcHRpb25zLmRpc3BhdGNoID8/ICgoKSA9PiB7fSksXHJcbiAgICBzZWxmVWluOiBvcHRpb25zLnNlbGZVaW4sXHJcbiAgICBsb2csXHJcbiAgfSlcclxuXHJcbiAgLyoqXHJcbiAgICogXHU2MjhBXHU0RjFBXHU4QkREXHU2MzkyXHU4RkRCXHU1NkRFXHU4ODY1XHU5NjFGXHU1MjE3XHVGRjBDXHU1RTc2XHU4QkIwXHU4RDI2XHU3QjQ5XHU1QjgzXHU3RUQzXHU2NzVGXHUzMDAyXHJcbiAgICogQHBhcmFtIGNoYXRJZCBcdTRGMUFcdThCREQgaWRcdTMwMDJcclxuICAgKiBAcGFyYW0gcmVhc29uIFx1NTZERVx1ODg2NVx1NTM5Rlx1NTZFMFx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIGVucXVldWVCYWNrZmlsbChjaGF0SWQ6IHN0cmluZywgcmVhc29uOiBCYWNrZmlsbFJlYXNvbik6IHZvaWQge1xyXG4gICAgcGVuZGluZyArPSAxXHJcbiAgICBiYWNrZmlsbC5lbnF1ZXVlKHsgY2hhdElkLCByZWFzb24gfSlcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NTNENlx1NjdEMFx1NEYxQVx1OEJERFx1NzY4NFx1NUI4Q1x1NjU3NFx1Njc0M1x1OTY1MFx1RkYxQlx1NkNBMVx1NjcwOVx1OEJCMFx1NUY1NVx1NjVGNlx1NjMwOVx1OUVEOFx1OEJBNFx1NTAzQyArIFx1NUY1M1x1NEUwQlx1NUYwMFx1NTE3M1x1NjJGQ1x1NEUwMFx1NjgzQ1x1MzAwMlxyXG4gICAqIEBwYXJhbSBjaGF0SWQgXHU0RjFBXHU4QkREIGlkXHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NzQzXHU5NjUwXHU4QkIwXHU1RjU1XHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gcGVybXNPZihjaGF0SWQ6IHN0cmluZyk6IENoYXRQZXJtcyB7XHJcbiAgICBjb25zdCBmb3VuZCA9IGFjY2Vzcy5saXN0KCkuZmluZCgoaXRlbSkgPT4gaXRlbS5jaGF0SWQgPT09IGNoYXRJZClcclxuICAgIGlmIChmb3VuZCkge1xyXG4gICAgICByZXR1cm4ge1xyXG4gICAgICAgIHJlYWQ6IGZvdW5kLnJlYWQsXHJcbiAgICAgICAgd3JpdGU6IGZvdW5kLndyaXRlLFxyXG4gICAgICAgIHJlYWRHcmFudGVkQXQ6IGZvdW5kLnJlYWRHcmFudGVkQXQsXHJcbiAgICAgICAgd3JpdGVHcmFudGVkQXQ6IGZvdW5kLndyaXRlR3JhbnRlZEF0LFxyXG4gICAgICAgIHJldm9rZWRSZWFkQXQ6IGZvdW5kLnJldm9rZWRSZWFkQXQsXHJcbiAgICAgICAgcmV2b2tlZFdyaXRlQXQ6IGZvdW5kLnJldm9rZWRXcml0ZUF0LFxyXG4gICAgICB9XHJcbiAgICB9XHJcbiAgICByZXR1cm4ge1xyXG4gICAgICByZWFkOiBhY2Nlc3MuY2FuUmVhZChjaGF0SWQpLFxyXG4gICAgICB3cml0ZTogYWNjZXNzLmNhbldyaXRlKGNoYXRJZCksXHJcbiAgICAgIHJlYWRHcmFudGVkQXQ6IG51bGwsXHJcbiAgICAgIHdyaXRlR3JhbnRlZEF0OiBudWxsLFxyXG4gICAgICByZXZva2VkUmVhZEF0OiBudWxsLFxyXG4gICAgICByZXZva2VkV3JpdGVBdDogbnVsbCxcclxuICAgIH1cclxuICB9XHJcblxyXG4gIHJldHVybiB7XHJcbiAgICBhY2Nlc3MsXHJcbiAgICBmZWVkLFxyXG4gICAgY3Vyc29ycyxcclxuICAgIGdhcHMsXHJcbiAgICBhdWRpdCxcclxuICAgIGJhY2tmaWxsLFxyXG4gICAgaW5ncmVzcyxcclxuXHJcbiAgICBzdGFydCgpOiB2b2lkIHtcclxuICAgICAgLy8gXHU0RTNCXHU0RUJBXHU3OUMxXHU4MDRBXHU0RTBEXHU1NzI4IGFjY2Vzcy5saXN0KCkgXHU5MUNDXHVGRjA4XHU2MDUyXHU4QkZCXHU1MTk5XHUzMDAxXHU0RTBEXHU4NDNEXHU3NkQ4XHVGRjA5XHVGRjBDXHU4OTgxXHU1MzU1XHU3MkVDXHU1MkEwXHU4RkRCXHU2NzY1XHJcbiAgICAgIGNvbnN0IGNoYXRzID0gbmV3IFNldDxzdHJpbmc+KClcclxuICAgICAgY29uc3Qgb3duZXIgPSBhY2Nlc3Mub3duZXJDaGF0SWQoKVxyXG4gICAgICBpZiAob3duZXIgIT09ICcnKSBjaGF0cy5hZGQob3duZXIpXHJcbiAgICAgIGZvciAoY29uc3QgaXRlbSBvZiBhY2Nlc3MubGlzdCgpKSBpZiAoaXRlbS5yZWFkKSBjaGF0cy5hZGQoaXRlbS5jaGF0SWQpXHJcbiAgICAgIGZvciAoY29uc3QgY2hhdElkIG9mIGNoYXRzKSBlbnF1ZXVlQmFja2ZpbGwoY2hhdElkLCAncmVzdGFydCcpXHJcbiAgICAgIGlmIChjaGF0cy5zaXplID4gMCkgbG9nPy5pbmZvKGBcdTU0MkZcdTUyQThcdTU2REVcdTg4NjVcdUZGMUEke2NoYXRzLnNpemV9IFx1NEUyQVx1NEYxQVx1OEJERFx1RkYwOFx1NTQyQlx1NEUzQlx1NEVCQVx1NzlDMVx1ODA0QVx1RkYwOWApXHJcbiAgICB9LFxyXG5cclxuICAgIG5vdGVEaXNjb25uZWN0KGZyb206IG51bWJlciwgdG86IG51bWJlcik6IHZvaWQge1xyXG4gICAgICAvLyBcdTUzRUFcdTY3MDlcdTYzODhcdTY3NDNcdTRGMUFcdThCRERcdTYyNERcdTUzRUZcdTgwRkRcdTRFMjJcdTVCOUVcdTY1RjZcdTZEODhcdTYwNkZcdUZGMENcdTdGM0FcdTUzRTNcdTRFNUZcdTVDMzFcdTUzRUFcdTRFM0FcdTVCODNcdTRFRUNcdThCQjBcclxuICAgICAgY29uc3QgY2hhdHMgPSBuZXcgU2V0PHN0cmluZz4oKVxyXG4gICAgICBjb25zdCBvd25lciA9IGFjY2Vzcy5vd25lckNoYXRJZCgpXHJcbiAgICAgIGlmIChvd25lciAhPT0gJycpIGNoYXRzLmFkZChvd25lcilcclxuICAgICAgZm9yIChjb25zdCBpdGVtIG9mIGFjY2Vzcy5saXN0KCkpIGlmIChpdGVtLnJlYWQpIGNoYXRzLmFkZChpdGVtLmNoYXRJZClcclxuICAgICAgaWYgKGNoYXRzLnNpemUgPT09IDApIHJldHVyblxyXG4gICAgICBmb3IgKGNvbnN0IGNoYXRJZCBvZiBjaGF0cykge1xyXG4gICAgICAgIC8vIFx1NTE0OFx1OEJCMFx1N0YzQVx1NTNFM1x1NTE4RFx1NjM5Mlx1NTZERVx1ODg2NVx1RkYxQVx1NTZERVx1ODg2NVx1ODg2NVx1NUY5N1x1NEUwQVx1NzY4NFx1OTBFOFx1NTIwNlx1NEYxQVx1ODhBQlx1NUU0Mlx1N0I0OVx1N0QyMlx1NUYxNVx1NjMyMVx1NEY0Rlx1OTFDRFx1NTkwRFx1NTE2NVx1NUU5M1x1RkYwQ1x1ODg2NVx1NEUwRFx1NEUwQVx1NzY4NFx1NzU1OVx1Nzc0MFx1N0YzQVx1NTNFM1x1NTNFRlx1ODlFM1x1OTFDQVxyXG4gICAgICAgIGdhcHMucmVjb3JkKHsgY2hhdElkLCBhdDogdG8sIHJlYXNvbjogJ1x1OEZERVx1NjNBNVx1NEUyRFx1NjVBRCcsIGZyb21BdDogZnJvbSwgdG9BdDogdG8sIGJmOiAncmVjb25uZWN0JyB9KVxyXG4gICAgICAgIGVucXVldWVCYWNrZmlsbChjaGF0SWQsICdyZWNvbm5lY3QnKVxyXG4gICAgICB9XHJcbiAgICAgIGxvZz8uaW5mbyhcclxuICAgICAgICByZWRhY3QoYFx1NUI5RVx1NjVGNlx1OEZERVx1NjNBNVx1NjVBRFx1N0VCRiAke01hdGgucm91bmQoKHRvIC0gZnJvbSkgLyAxMDAwKX0gXHU3OUQyXHU1NDBFXHU2MDYyXHU1OTBEXHVGRjFBJHtjaGF0cy5zaXplfSBcdTRFMkFcdTRGMUFcdThCRERcdThCQjBcdTdGM0FcdTUzRTNcdTVFNzZcdTYzOTJcdTkxQ0RcdThGREVcdTU2REVcdTg4NjVgKSxcclxuICAgICAgKVxyXG4gICAgfSxcclxuXHJcbiAgICBzZXRBY2Nlc3MoY2hhdElkOiBzdHJpbmcsIHBhdGNoOiB7IHJlYWQ/OiBib29sZWFuOyB3cml0ZT86IGJvb2xlYW4gfSk6IEFjY2Vzc0NoYW5nZSB7XHJcbiAgICAgIGxldCBjaGFuZ2VkID0gZmFsc2VcclxuICAgICAgbGV0IGJhY2tmaWxsU3RhcnRlZCA9IGZhbHNlXHJcbiAgICAgIGlmIChwYXRjaC5yZWFkID09PSB0cnVlKSB7XHJcbiAgICAgICAgY29uc3QgcmVzdWx0ID0gYWNjZXNzLmdyYW50UmVhZChjaGF0SWQpXHJcbiAgICAgICAgY2hhbmdlZCA9IGNoYW5nZWQgfHwgcmVzdWx0LmNoYW5nZWRcclxuICAgICAgICBpZiAocmVzdWx0LmNoYW5nZWQpIHtcclxuICAgICAgICAgIGVucXVldWVCYWNrZmlsbChjaGF0SWQsICdncmFudCcpXHJcbiAgICAgICAgICBiYWNrZmlsbFN0YXJ0ZWQgPSB0cnVlXHJcbiAgICAgICAgfVxyXG4gICAgICB9IGVsc2UgaWYgKHBhdGNoLnJlYWQgPT09IGZhbHNlKSB7XHJcbiAgICAgICAgY2hhbmdlZCA9IGFjY2Vzcy5yZXZva2VSZWFkKGNoYXRJZCkuY2hhbmdlZCB8fCBjaGFuZ2VkXHJcbiAgICAgIH1cclxuICAgICAgaWYgKHBhdGNoLndyaXRlID09PSB0cnVlKSBjaGFuZ2VkID0gYWNjZXNzLmdyYW50V3JpdGUoY2hhdElkKS5jaGFuZ2VkIHx8IGNoYW5nZWRcclxuICAgICAgZWxzZSBpZiAocGF0Y2gud3JpdGUgPT09IGZhbHNlKSBjaGFuZ2VkID0gYWNjZXNzLnJldm9rZVdyaXRlKGNoYXRJZCkuY2hhbmdlZCB8fCBjaGFuZ2VkXHJcblxyXG4gICAgICBjb25zdCBwZXJtcyA9IHBlcm1zT2YoY2hhdElkKVxyXG4gICAgICAvLyBcdTRGMUFcdThCREQgaWQgXHU0RTBEXHU2NjJGXHU2NTRGXHU2MTFGXHU1MDNDXHVGRjBDXHU0RjQ2XHU0RUNEXHU3RURGXHU0RTAwXHU4RkM3IHJlZGFjdFx1RkYwQ1x1OTA3Rlx1NTE0RFx1NUMwNlx1Njc2NVx1NjVFNVx1NUZEN1x1OTFDQ1x1NkRGN1x1OEZEQlx1NTIyQlx1NzY4NFx1NUI1N1x1NkJCNVxyXG4gICAgICBsb2c/LmluZm8oXHJcbiAgICAgICAgcmVkYWN0KFxyXG4gICAgICAgICAgYFx1NEYxQVx1OEJERFx1Njc0M1x1OTY1MCAke2NoYXRJZH1cdUZGMUFcdThCRkI9JHtwZXJtcy5yZWFkID8gJ1x1NUYwMCcgOiAnXHU1MTczJ30gXHU1MTk5PSR7cGVybXMud3JpdGUgPyAnXHU1RjAwJyA6ICdcdTUxNzMnfSR7Y2hhbmdlZCA/ICdcdUZGMDhcdTVERjJcdTUzRDhcdTY2RjRcdUZGMDknIDogJ1x1RkYwOFx1NjVFMFx1NTNEOFx1NTMxNlx1RkYwOSd9YCxcclxuICAgICAgICApLFxyXG4gICAgICApXHJcbiAgICAgIHJldHVybiB7IGNoYXRJZCwgcmVhZDogcGVybXMucmVhZCwgd3JpdGU6IHBlcm1zLndyaXRlLCBjaGFuZ2VkLCBiYWNrZmlsbFN0YXJ0ZWQsIHBlcm1zIH1cclxuICAgIH0sXHJcblxyXG4gICAgYmFja2ZpbGxTdGF0ZSgpOiBCYWNrZmlsbFZpZXcge1xyXG4gICAgICByZXR1cm4geyBjdXJyZW50LCBwZW5kaW5nLCBsYXN0IH1cclxuICAgIH0sXHJcblxyXG4gICAgYXN5bmMgcmVtb3ZlQ2hhdChjaGF0SWQ6IHN0cmluZywgdmlhID0gJ2FwaScpOiBQcm9taXNlPFJlbW92ZVJlc3VsdD4ge1xyXG4gICAgICBjb25zdCByZW1vdmVkID0gYXdhaXQgZmVlZC5yZW1vdmVDaGF0KGNoYXRJZClcclxuICAgICAgY29uc3QgY3Vyc29yc1JlbW92ZWQgPSBjdXJzb3JzLnJlbW92ZShjaGF0SWQpXHJcbiAgICAgIGNvbnN0IGdhcHNSZW1vdmVkID0gZ2Fwcy5jbGVhcihjaGF0SWQpXHJcbiAgICAgIGF1ZGl0LnJlY29yZCh7IGFjdGlvbjogJ2ZlZWQucmVtb3ZlJywgY2hhdElkLCByZW1vdmVkLCBjdXJzb3JzOiBjdXJzb3JzUmVtb3ZlZCwgZ2FwczogZ2Fwc1JlbW92ZWQsIHZpYSB9KVxyXG4gICAgICBsb2c/LmluZm8oXHJcbiAgICAgICAgcmVkYWN0KFxyXG4gICAgICAgICAgYFx1NkUwNVx1OTY2NFx1NEYxQVx1OEJERFx1NjU3MFx1NjM2RSAke2NoYXRJZH1cdUZGMUFcdTZEODhcdTYwNkYgJHtyZW1vdmVkfSBcdTY3NjFcdUZGMENcdTZFMzhcdTY4MDcgJHtjdXJzb3JzUmVtb3ZlZCA/ICdcdTVERjJcdTUyMjAnIDogJ1x1NjVFMCd9XHVGRjBDXHU3RjNBXHU1M0UzICR7Z2Fwc1JlbW92ZWR9IFx1Njc2MWAsXHJcbiAgICAgICAgKSxcclxuICAgICAgKVxyXG4gICAgICByZXR1cm4geyBjaGF0SWQsIHJlbW92ZWQsIGN1cnNvcnM6IGN1cnNvcnNSZW1vdmVkLCBnYXBzOiBnYXBzUmVtb3ZlZCB9XHJcbiAgICB9LFxyXG5cclxuICAgIGFzeW5jIGlkbGUoKTogUHJvbWlzZTx2b2lkPiB7XHJcbiAgICAgIGF3YWl0IGJhY2tmaWxsLmlkbGUoKVxyXG4gICAgfSxcclxuXHJcbiAgICBhc3luYyBjbG9zZSgpOiBQcm9taXNlPHZvaWQ+IHtcclxuICAgICAgYXdhaXQgZmVlZC5jbG9zZSgpXHJcbiAgICB9LFxyXG4gIH1cclxufVxyXG4iLCAiLy8gTHVtYSBcdTAwQjcgXHU2RDg4XHU4RDM5XHU4RkI5XHU3NTRDXHVGRjFBXHU3RUQ5XHU0RTBCXHU2RTM4XHVGRjA4U2lnbmFsIC8gXHU0RjFBXHU4QkREIC8gXHU0RUZCXHU1MkExXHVGRjA5XHU4QkZCXHU2NTcwXHU2MzZFXHU3Njg0XHU0RTAwXHU1QzQyXHU4NTg0XHU1QzAxXHU4OEM1XHJcbi8vXHJcbi8vIFx1OEJCRVx1OEJBMVx1ODlDMVx1MzAwQVFRIFx1NkQ4OFx1NjA2Rlx1NjNBNVx1NjUzNlx1NEUwRVx1NUI1OFx1NTBBOFx1NjczQVx1NTIzNlx1MzAwQlx1MDBBNzQuNCAvIFx1MDBBN1x1NTE2RFx1RkYxQVxyXG4vLyAgIC0gXHU2NEE0XHU5NTAwXHU4QkZCXHU1NDBFXHU2RDg4XHU4RDM5XHU5NEZFXHU1RkM1XHU5ODdCXHU2NTc0XHU0RjUzXHU4REYzXHU4RkM3XHVGRjFBcmVhZENvbnRleHQgXHU2QkNGXHU2QjIxXHU3M0IwXHU2N0U1XHU2NzQzXHU5NjUwXHU3MEVEXHU4ODY4XHVGRjBDXHU0RTBEXHU3RjEzXHU1QjU4XHU3RUQzXHU2NzlDXHVGRjFCXHJcbi8vICAgLSBcdTU2REVcdTg4NjVcdTc5RUZcdTUzOEJcdTkxQ0NcdTc2ODQgZGlyZWN0ZWQgXHU0RkUxXHU1M0Y3XHU1M0VBXHU2NzA5XHUzMDBDXHU2NUIwXHU5QzlDXHUzMDBEXHU3Njg0XHU2MjREXHU1MTQxXHU4QkI4XHU1RjAwL1x1N0VFRFx1NEYxQVx1OEJERFx1RkYwQ1x1OEQ4NVx1OEZDNyAxMCBcdTUyMDZcdTk0OUZcdTc2ODRcdTUzRUFcdThGREJcdTRFMEFcdTRFMEJcdTY1ODdcdTMwMDJcclxuLy8gdmFsaWRVbnRpbCAvIFx1OEJFRFx1NEU0OVx1OEJBMlx1NEUwRFx1OEJBMlx1OTYwNVx1NEUwRFx1NTcyOFx1OEZEOVx1NUM0Mlx1RkYwQ1x1OTBBM1x1NjYyRiBTaWduYWwgXHU3NTFGXHU2MjEwXHU3Njg0XHU0RThCXHVGRjFCXHU4RkQ5XHU1QzQyXHU1M0VBXHU0RkREXHU4QkMxXHU2NTcwXHU2MzZFXHU5NzYyXHU1RTcyXHU1MUMwXHUzMDAyXHJcblxyXG5pbXBvcnQgdHlwZSB7IEFjY2Vzc1N0b3JlIH0gZnJvbSAnLi9hY2Nlc3MuanMnXHJcbmltcG9ydCB0eXBlIHsgRmVlZCwgUmVhZE9wdGlvbnMgfSBmcm9tICcuL2ZlZWQuanMnXHJcbmltcG9ydCB0eXBlIHsgRmVlZFJlY29yZCB9IGZyb20gJy4vdHlwZXMuanMnXHJcblxyXG4vKiogXHUzMDBDXHU2NUIwXHU5QzlDXHUzMDBEXHU5NjA4XHU1MDNDXHVGRjFBXHU1NkRFXHU4ODY1XHU2NzY1XHU3Njg0IGRpcmVjdGVkIFx1OEJCMFx1NUY1NVx1NEUwRVx1NzNCMFx1NTcyOFx1NzY4NFx1OERERFx1NzlCQlx1OEQ4NVx1OEZDNyAxMCBcdTUyMDZcdTk0OUZcdTVDMzFcdTUzRUFcdThGREJcdTRFMEFcdTRFMEJcdTY1ODdcdTMwMDFcdTRFMERcdTYyNTNcdTYyNzBcdTMwMDIgKi9cclxuZXhwb3J0IGNvbnN0IEZSRVNIX0RJUkVDVEVEX01TID0gMTAgKiA2MCAqIDEwMDBcclxuXHJcbi8qKlxyXG4gKiBcdTYzMDlcdTRGMUFcdThCRERcdThCRkJcdTRFMEFcdTRFMEJcdTY1ODdcdUZGMUFcdTZDQTFcdTY3MDlcdThCRkJcdTY3NDNcdTk2NTBcdTc2RjRcdTYzQTVcdThGRDRcdTU2REVcdTdBN0FcdTY1NzBcdTdFQzRcdUZGMDhcdTY0QTRcdTk1MDBcdThCRkJcdTU0MEVcdTRFMEFcdTRFMEJcdTY1ODcvXHU4QkEyXHU5NjA1L1x1NEVGQlx1NTJBMVx1NTE2OFx1OTBFOFx1OERGM1x1OEZDN1x1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gZmVlZCBmZWVkIFx1NUI5RVx1NEY4Qlx1MzAwMlxyXG4gKiBAcGFyYW0gYWNjZXNzIFx1Njc0M1x1OTY1MFx1NzBFRFx1ODg2OFx1MzAwMlxyXG4gKiBAcGFyYW0gY2hhdElkIFx1NEYxQVx1OEJERCBpZFx1MzAwMlxyXG4gKiBAcGFyYW0gb3B0cyBcdTkwMEZcdTRGMjBcdTdFRDkgZmVlZC5yZWFkIFx1NzY4NFx1NjVGNlx1OTVGNFx1N0E5N1x1NTNFM1x1NEUwRVx1Njc2MVx1NjU3MFx1OTY1MFx1NTIzNlx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTYzMDkgYXQgXHU1MzQ3XHU1RThGXHU3Njg0XHU4QkIwXHU1RjU1XHVGRjFCXHU2NUUwXHU2NzQzXHU2NUY2XHU0RTNBXHU3QTdBXHU2NTcwXHU3RUM0XHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gcmVhZENvbnRleHQoZmVlZDogRmVlZCwgYWNjZXNzOiBBY2Nlc3NTdG9yZSwgY2hhdElkOiBzdHJpbmcsIG9wdHM6IFJlYWRPcHRpb25zID0ge30pOiBGZWVkUmVjb3JkW10ge1xyXG4gIGlmICghYWNjZXNzLmNhblJlYWQoY2hhdElkKSkgcmV0dXJuIFtdXHJcbiAgcmV0dXJuIGZlZWQucmVhZChjaGF0SWQsIG9wdHMpXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTUyMjRcdTY1QURcdTRFMDBcdTY3NjEgZGlyZWN0ZWQgXHU4QkIwXHU1RjU1XHU2NjJGXHU1NDI2XHU4REIzXHU1OTFGXHU2NUIwXHU5QzlDXHUzMDAxXHU1M0VGXHU0RUU1XHU2MzZFXHU2QjY0XHU1RjAwXHU2MjE2XHU3RUVEXHU0RjFBXHU4QkREXHUzMDAyXHJcbiAqIGxpdmUgXHU2NTM2XHU1MjMwXHU3Njg0XHU2MDUyXHU0RTNBIHRydWVcdUZGMUJcdTU2REVcdTg4NjVcdTY3NjVcdTc2ODRcdTYzMDlcdTMwMENhdCBcdThERERcdTczQjBcdTU3MjggXHUyMjY0IDEwIFx1NTIwNlx1OTQ5Rlx1MzAwRFx1NTIyNFx1NUI5QVx1RkYwOFx1NjcyQVx1Njc2NVx1NjVGNlx1OTVGNFx1NEU1Rlx1N0I5N1x1NjVCMFx1OUM5Q1x1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gcmVjIGZlZWQgXHU4QkIwXHU1RjU1XHVGRjA4XHU4QzAzXHU3NTI4XHU2NUI5XHU1M0VBXHU1QkY5IGRpcmVjdGVkIFx1OEJCMFx1NUY1NVx1OEMwM1x1NzUyOFx1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gbm93IFx1NUY1M1x1NTI0RFx1NjVGNlx1NTIzQlx1RkYwOG1zXHVGRjA5XHVGRjBDXHU3NTMxXHU4QzAzXHU3NTI4XHU2NUI5XHU2Q0U4XHU1MTY1XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NjVCMFx1OUM5Q1x1OEZENFx1NTZERSB0cnVlXHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gaXNGcmVzaERpcmVjdGVkKHJlYzogRmVlZFJlY29yZCwgbm93OiBudW1iZXIpOiBib29sZWFuIHtcclxuICBpZiAocmVjLnNyYyA9PT0gJ2xpdmUnKSByZXR1cm4gdHJ1ZVxyXG4gIHJldHVybiBub3cgLSByZWMuYXQgPD0gRlJFU0hfRElSRUNURURfTVNcclxufVxyXG4iLCAiLy8gTHVtYSBcdTAwQjcgXHU1QkJGXHU0RTNCXHU1MzRBXHU4RkI5XHVGRjA4RFNIIFx1NjNEMlx1NEVGNlx1NTE2NVx1NTNFM1x1RkYwOVxyXG4vL1xyXG4vLyBcdTUzRUFcdTUwNUFcdTg4QzVcdTkxNERcdUZGMUFcdTVFRkFcdTY1RTVcdTVGRDdcdTU2NjggXHUyMTkyIFx1NUVGQVx1NjNBN1x1NTIzNlx1OTc2MiBcdTIxOTIgXHU2MzAyXHU5NzYyXHU2NzdGXHU4REVGXHU3NTMxIFx1MjE5MiBcdTYzQTVcdTYzRDJcdTRFRjZcdTc1MUZcdTU0N0RcdTU0NjhcdTY3MUZcdTMwMDJcclxuLy8gXHU1MTc3XHU0RjUzXHU1MjA2XHU1QzQyXHVGRjFBXHJcbi8vICAgLSBob3N0L2NvbnRyb2wudHNcdUZGMUFcdTkxNERcdTdGNkVcdTMwMDFTbm93THVtYSBcdThGREJcdTdBMEJcdTRFMEVcdTYzQTVcdTUxNjVcdTMwMDFcdTcyQjZcdTYwMDFcdTVGRUJcdTcxNjdcdUZGMDhcdTRFMERcdThCQTQgSFRUUFx1RkYwOVxyXG4vLyAgIC0gaG9zdC9yb3V0ZXMudHNcdUZGMUEvbHVtYS9hcGkvKiBcdTc2ODQgSFRUUCBcdThCRURcdTRFNDlcdUZGMDhcdTRFMERcdTUwNUFcdTRFMUFcdTUyQTFcdTUyMjRcdTY1QURcdUZGMDlcclxuLy8gICAtIG9uZWJvdC9zbm93bHVtYS9cdUZGMUFTbm93THVtYSBcdTY4QzBcdTZENEJcdTMwMDFcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQTJcdTYyMzdcdTdBRUZcdTMwMDFcdThGREJcdTdBMEJcdTdCQTFcdTc0MDZcclxuLy8gICAtIG9uZWJvdC9nYXRld2F5LnRzXHVGRjFBT25lQm90IFx1NEU4Qlx1NEVGNlx1NjNBNVx1NTE2NVx1RkYwOFx1NkI2M1x1NTQxMSBXUyArIFx1NjVBRFx1N0VCRlx1OTFDRFx1OEZERVx1RkYwOVxyXG4vLyAgIC0gcXEtbXNnLXN0b3JlL1x1RkYxQVx1NjExRlx1NzdFNVx1NUM0Mlx1RkYwOFx1Njc0M1x1OTY1MCAvIGZlZWQgLyBcdTU2REVcdTg4NjUgLyBcdTRFOEJcdTRFRjZcdTUxNjVcdTUzRTNcdUZGMDlcdUZGMENcdTUzRUFcdTRFQ0UgaW5kZXgudHMgXHU1QkZDXHU1MTY1XHJcbi8vIFx1OEZEOFx1NkNBMVx1NTA1QVx1NzY4NFx1RkYxQVx1NEYxQVx1OEJERCAvIFx1OEJBMlx1OTYwNSAvIFx1NEVGQlx1NTJBMSAvIFx1NUJBMVx1NjI3OVx1NTZERVx1OERFRlx1RkYwOFx1ODlDMSBtYXJrZG93bi9cdTUyMDZcdTZCNjVcdTVCOUVcdTczQjBcdTY1QjlcdTY4NDgubWQgXHU3QjJDIDMgXHU2QjY1XHU4RDc3XHVGRjA5XHUzMDAyXHJcbi8vXHJcbi8vIFx1NkNFOFx1NjEwRlx1RkYxQVx1OEZEOVx1NEUyQVx1NjU4N1x1NEVGNlx1NjYyRiBUeXBlU2NyaXB0IFx1NkU5MFx1NzgwMVx1RkYwQ0RTSCBcdTVCOUVcdTk2NDVcdTUyQTBcdThGN0RcdTc2ODRcdTY2MkYgc2NyaXB0cy9idWlsZC1ob3N0Lm1qcyBcdTYyNTNcdTUxRkFcdTY3NjVcdTc2ODQgZGlzdC9ob3N0LmpzXHUzMDAyXHJcbi8vIFx1NjUzOVx1NUI4Q1x1NUZDNVx1OTg3QiBgbnBtIHJ1biBidWlsZDpob3N0YCBcdTVFNzZcdTkxQ0RcdTU0MkYgRFNIXHUzMDAyXHJcblxyXG5pbXBvcnQgeyBjcmVhdGVMb2dnZXIgfSBmcm9tICcuL2NvcmUvbG9nZ2VyLmpzJ1xyXG5pbXBvcnQgeyBjcmVhdGVDb250cm9sIH0gZnJvbSAnLi9ob3N0L2NvbnRyb2wuanMnXHJcbmltcG9ydCB7IHJlZ2lzdGVyUm91dGVzIH0gZnJvbSAnLi9ob3N0L3JvdXRlcy5qcydcclxuaW1wb3J0IHsgY3JlYXRlTW9ja1FRLCByZWdpc3Rlck1vY2tSb3V0ZXMgfSBmcm9tICcuL21vY2stcXEvaW5kZXguanMnXHJcbmltcG9ydCB7IGNyZWF0ZUV2ZW50Q2xpZW50IH0gZnJvbSAnLi9vbmVib3QvZ2F0ZXdheS5qcydcclxuaW1wb3J0IHtcclxuICBjcmVhdGVBZ2VudExvb3AsXHJcbiAgY3JlYXRlSG9zdExsbSxcclxuICByZWdpc3RlckFnZW50Um91dGVzLFxyXG59IGZyb20gJy4vcXEtYWdlbnQtbG9vcC9pbmRleC5qcydcclxuaW1wb3J0IHR5cGUgeyBIb3N0RGVmYXVsdE1vZGVsLCBIb3N0TGxtU2VydmljZSB9IGZyb20gJy4vcXEtYWdlbnQtbG9vcC9pbmRleC5qcydcclxuaW1wb3J0IHsgY3JlYXRlRmVlZFJ1bnRpbWUsIGZldGNoRnJpZW5kSGlzdG9yeSwgZmV0Y2hHcm91cEhpc3RvcnkgfSBmcm9tICcuL3FxLW1zZy1zdG9yZS9pbmRleC5qcydcclxuaW1wb3J0IHR5cGUgeyBIb3N0Q29udGV4dCB9IGZyb20gJy4vdHlwZXMvaG9zdC1jb250ZXh0LmpzJ1xyXG5cclxuLyoqIFx1NjNEMlx1NEVGNlx1NTQwRFx1RkYxQVx1NEUwRSBjb3JkaXMucGF0Y2gueW1sIFx1OTFDQ1x1NzY4NCBpZCBcdTRFMDBcdTgxRjRcdUZGMENcdTY1RTVcdTVGRDdcdTU0OENcdTk3NjJcdTY3N0ZcdTkxQ0NcdTkwRkRcdTYzMDlcdThGRDlcdTRFMkFcdTU0MERcdTVCNTdcdTYyN0VcdTVCODNcdTMwMDIgKi9cclxuZXhwb3J0IGNvbnN0IG5hbWUgPSAnbHVtYSdcclxuXHJcbi8qKiBcdTk3MDBcdTg5ODFcdTc2ODRcdTVCQkZcdTRFM0JcdTY3MERcdTUyQTFcdUZGMUFcdTk3NjJcdTY3N0ZcdTYzQTVcdTUzRTNcdTg5ODFcdTc1Mjggd2ViU2VydmVyXHVGRjFCXHU2Q0ExXHU2NzA5XHU1QjgzXHU1QzMxXHU1M0VBXHU4REQxXHU1NDBFXHU1M0YwXHU3Njg0IFNub3dMdW1hIFx1N0JBMVx1NzQwNlx1MzAwMiAqL1xyXG5leHBvcnQgY29uc3QgaW5qZWN0ID0gWyd3ZWJTZXJ2ZXInXVxyXG5cclxuLyoqIFx1OTc2Mlx1Njc3Rlx1NjNBNVx1NTNFM1x1NTI0RFx1N0YwMFx1RkYwQ1x1N0Y1MVx1OTg3NVx1NTM0QVx1OEZCOVx1NTE5OVx1NkI3Qlx1NTQwQ1x1NEUwMFx1NEUyQVx1NTAzQ1x1MzAwMiAqL1xyXG5jb25zdCBQUkVGSVggPSAnL2x1bWEvYXBpJ1xyXG5cclxuLyoqXHJcbiAqIFx1NjNEMlx1NEVGNlx1NjMwMlx1OEY3RFx1NTE2NVx1NTNFM1x1RkYwQ1x1NzUzMSBEU0ggXHU1NzI4XHU2RkMwXHU2RDNCXHU4QkU1XHU2M0QyXHU0RUY2XHU2NUY2XHU4QzAzXHU3NTI4XHUzMDAyXHJcbiAqIEBwYXJhbSBjdHggRFNIIFx1NUJCRlx1NEUzQlx1NEUwQVx1NEUwQlx1NjU4N1x1RkYwOFx1NzUyOFx1NTIzMFx1NzY4NFx1NjcwRFx1NTJBMVx1ODlDMSBzcmMvdHlwZXMvaG9zdC1jb250ZXh0LnRzXHVGRjA5XHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gYXBwbHkoY3R4OiBIb3N0Q29udGV4dCk6IHZvaWQge1xyXG4gIGNvbnN0IGxvZ2dlciA9IGNyZWF0ZUxvZ2dlcih7IGRzaDogY3R4IH0pXHJcbiAgY29uc3QgbG9nID0gbG9nZ2VyLmNoaWxkKCdjb3JlJylcclxuICBjb25zdCBjb250cm9sID0gY3JlYXRlQ29udHJvbChsb2dnZXIpXHJcbiAgLy8gXHU2NzQzXHU5NjUwIC8gXHU1QjU4XHU1MEE4IC8gXHU1NkRFXHU4ODY1XHU3Njg0XHU4RkQwXHU4ODRDXHU2NUY2XHVGRjFCXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU1M0Q2XHU1RjUzXHU1MjREXHU5MTREXHU3RjZFXHU1RkVCXHU3MTY3XHVGRjA4XHU2NTM5XHU1M0Y3XHU1NDBFXHU5NzYwXHU5MUNEXHU1NDJGXHU4RERGXHU5NjhGXHVGRjA5XHVGRjBDXHJcbiAgLy8gXHU0RTNCXHU0RUJBXHU1M0Y3XHU2QkNGXHU2QjIxXHU3M0IwXHU1M0Q2XHVGRjA4XHU2NzQzXHU5NjUwXHU3N0VEXHU4REVGXHU0RTBFXHU2Mjk1XHU5MDEyXHU1MjI0XHU1QjlBXHU3QUNCXHU1MzczXHU4RERGXHU5NjhGXHVGRjA5XHUzMDAyXHJcbiAgY29uc3Qgc2V0dGluZ3MgPSBjb250cm9sLmNvbmZpZygpLmNvbmZpZ1xyXG4gIGNvbnN0IHJ1bnRpbWUgPSBjcmVhdGVGZWVkUnVudGltZSh7XHJcbiAgICAvLyBcdTRFM0JcdTRFQkFcdTUzRjdcdTZCQ0ZcdTZCMjFcdTczQjBcdTUzRDZcdUZGMUFcdTk3NjJcdTY3N0ZcdTY1MzlcdTUzRjdcdTU0MEVcdTY3NDNcdTk2NTBcdTc3RURcdThERUZcdTRFMEVcdTU2REVcdTg4NjVcdTdBQ0JcdTUzNzNcdThEREZcdTk2OEZcdUZGMDhcdTRFMEUgUG9saWN5IFx1NzBFRFx1NzUxRlx1NjU0OFx1NTNFM1x1NUY4NFx1NEUwMFx1ODFGNFx1RkYwOVxyXG4gICAgb3duZXJVaW46ICgpID0+IGNvbnRyb2wuY29uZmlnKCkuY29uZmlnLnVzZXJRUSxcclxuICAgIHNlbGZVaW46IHNldHRpbmdzLmJvdFFRLFxyXG4gICAgbG9nOiBsb2dnZXIuY2hpbGQoJ3N0b3JlJyksXHJcbiAgICAvLyBcdTU2REVcdTg4NjVcdTk3NjBcdTVCODNcdTYyQzlcdTdGNTFcdTUxNzNcdTUzODZcdTUzRjJcdUZGMUJcdTU3MzBcdTU3NDBcdTZCQ0ZcdTZCMjFcdTczQjBcdThCRkJcdUZGMENcdTk3NjJcdTY3N0ZcdTY1MzlcdTRFODZcdTkxNERcdTdGNkVcdTRFMEJcdTRFMDBcdThGNkVcdTgxRUFcdTUyQThcdTc1MUZcdTY1NDhcclxuICAgIGZldGNoOiBhc3luYyAoY2hhdElkLCBwYWdlKSA9PiB7XHJcbiAgICAgIGNvbnN0IGVuZHBvaW50ID0gY29udHJvbC5lbmRwb2ludCgpXHJcbiAgICAgIGlmIChjaGF0SWQuc3RhcnRzV2l0aCgnZ3JvdXA6JykpIHtcclxuICAgICAgICByZXR1cm4gZmV0Y2hHcm91cEhpc3RvcnkoZW5kcG9pbnQsIGNoYXRJZC5zbGljZSgnZ3JvdXA6Jy5sZW5ndGgpLCB7IHNlcTogcGFnZS5zZXEsIGNvdW50OiBwYWdlLmNvdW50IH0pXHJcbiAgICAgIH1cclxuICAgICAgaWYgKGNoYXRJZC5zdGFydHNXaXRoKCdwcml2YXRlOicpKSB7XHJcbiAgICAgICAgcmV0dXJuIGZldGNoRnJpZW5kSGlzdG9yeShlbmRwb2ludCwgY2hhdElkLnNsaWNlKCdwcml2YXRlOicubGVuZ3RoKSwge1xyXG4gICAgICAgICAgc2VxOiBwYWdlLnNlcSxcclxuICAgICAgICAgIGNvdW50OiBwYWdlLmNvdW50LFxyXG4gICAgICAgIH0pXHJcbiAgICAgIH1cclxuICAgICAgdGhyb3cgbmV3IEVycm9yKGBcdTRGMUFcdThCREQgaWQgXHU0RTBEXHU1NDA4XHU2Q0Q1XHVGRjFBJHtjaGF0SWR9YClcclxuICAgIH0sXHJcbiAgfSlcclxuXHJcbiAgY29uc3Qgd2ViU2VydmVyID0gY3R4LndlYlNlcnZlclxyXG4gIGlmICghd2ViU2VydmVyKSB7XHJcbiAgICBsb2cud2FybignXHU1QkJGXHU0RTNCXHU2Q0ExXHU2NzA5IHdlYlNlcnZlciBcdTY3MERcdTUyQTFcdUZGMENcdTk3NjJcdTY3N0ZcdTYzQTVcdTUzRTNcdTRFMERcdTZDRThcdTUxOENcdUZGMDhcdTU0MEVcdTUzRjBcdTc2ODQgU25vd0x1bWEgXHU3QkExXHU3NDA2XHU3MTY3XHU1RTM4XHVGRjA5JylcclxuICB9IGVsc2Uge1xyXG4gICAgcmVnaXN0ZXJSb3V0ZXMoe1xyXG4gICAgICB3ZWJTZXJ2ZXIsXHJcbiAgICAgIGVmZmVjdDogKGluc3RhbGwsIGxhYmVsKSA9PiBjdHguZWZmZWN0KGluc3RhbGwsIGxhYmVsKSxcclxuICAgICAgcHJlZml4OiBQUkVGSVgsXHJcbiAgICAgIGNvbnRyb2wsXHJcbiAgICAgIHJ1bnRpbWUsXHJcbiAgICB9KVxyXG5cclxuICAgIC8vIG1vY2stcXFcdUZGMUFhZ2VudCBcdThDMDNcdThCRDVcdTk3NjJcdTY3N0ZcdTc1MjhcdTc2ODRcdTZBMjFcdTYyREYgUVFcdUZGMDhcdTUxODVcdTVCNThcdTYwMDFcdUZGMENcdTRFMERcdThGREUgU25vd0x1bWFcdTMwMDFcdTRFMERcdTUxOTkgZmVlZFx1RkYwOVx1MzAwMlxyXG4gICAgY29uc3QgbW9jayA9IGNyZWF0ZU1vY2tRUSgpXHJcbiAgICByZWdpc3Rlck1vY2tSb3V0ZXMoe1xyXG4gICAgICB3ZWJTZXJ2ZXIsXHJcbiAgICAgIGVmZmVjdDogKGluc3RhbGwsIGxhYmVsKSA9PiBjdHguZWZmZWN0KGluc3RhbGwsIGxhYmVsKSxcclxuICAgICAgcHJlZml4OiBQUkVGSVgsXHJcbiAgICAgIG1vY2ssXHJcbiAgICB9KVxyXG5cclxuICAgIC8vIGFnZW50LWxvb3BcdUZGMUFcdTk3NjJcdTY3N0ZcdTRFMEFcdTRFRTVcdTRFQkFcdTdDN0JcdThFQUJcdTRFRkRcdTUzRDFcdTc2ODRcdTZCQ0ZcdTY3NjFcdTZEODhcdTYwNkZcdTkwRkRcdTRGMUFcdTU2REVcdThDMDNcdTUyMzAgaGFuZGxlXHVGRjFCXHJcbiAgICAvLyBcdTZBMjFcdTU3OEJcdThENzBcdTVCQkZcdTRFM0IgbGxtIFx1NjcwRFx1NTJBMVx1RkYwOFx1NkJDRlx1NkIyMVx1NTUyNFx1OTE5Mlx1NzNCMFx1NTNENlx1RkYwQ1x1NjcwRFx1NTJBMVx1NTQwRVx1NkNFOFx1NTE4Q1x1NEU1Rlx1ODBGRFx1NzUyOFx1NEUwQVx1RkYwOVx1MzAwMlxyXG4gICAgY29uc3QgYWdlbnQgPSBjcmVhdGVBZ2VudExvb3Aoe1xyXG4gICAgICBwcm92aWRlcjogbW9jay5wcm92aWRlcixcclxuICAgICAgbGxtOiAoKSA9PlxyXG4gICAgICAgIGNyZWF0ZUhvc3RMbG0oe1xyXG4gICAgICAgICAgZ2V0TGxtOiAoKSA9PiBjdHguZ2V0KCdsbG0nKSBhcyBIb3N0TGxtU2VydmljZSB8IHVuZGVmaW5lZCxcclxuICAgICAgICAgIGdldE1vZGVsOiAoKSA9PiBjdHguZ2V0KCdhZ2VudERlZmF1bHRNb2RlbCcpIGFzIEhvc3REZWZhdWx0TW9kZWwgfCB1bmRlZmluZWQsXHJcbiAgICAgICAgfSksXHJcbiAgICAgIG5vdzogKCkgPT4gRGF0ZS5ub3coKSxcclxuICAgICAgbG9nOiAobGluZSkgPT4gbG9nLmluZm8obGluZSksXHJcbiAgICB9KVxyXG4gICAgcmVnaXN0ZXJBZ2VudFJvdXRlcyh7XHJcbiAgICAgIHdlYlNlcnZlcixcclxuICAgICAgZWZmZWN0OiAoaW5zdGFsbCwgbGFiZWwpID0+IGN0eC5lZmZlY3QoaW5zdGFsbCwgbGFiZWwpLFxyXG4gICAgICBwcmVmaXg6IFBSRUZJWCxcclxuICAgICAgYWdlbnQsXHJcbiAgICB9KVxyXG4gICAgbW9jay5zZXRBZ2VudCgocmVjKSA9PiBhZ2VudC5oYW5kbGUocmVjKSlcclxuICB9XHJcblxyXG4gIC8vIE9uZUJvdCBcdTRFOEJcdTRFRjZcdTYzQTVcdTUxNjVcdUZGMDhcdTUyMDZcdTZCNjVcdTVCOUVcdTczQjBcdTY1QjlcdTY4NDhcdTdCMkMgMCBcdTZCNjVcdUZGMDlcdUZGMUFcdThGREUgU25vd0x1bWEgXHU3Njg0XHU2QjYzXHU1NDExIFdTIFx1NjUzNlx1NTE2OFx1OTFDRlx1NEU4Qlx1NEVGNlx1MzAwMlxyXG4gIC8vIFx1NTczMFx1NTc0MFx1NkJDRlx1NkIyMVx1NUMxRFx1OEJENVx1OTBGRFx1NzNCMFx1OEJGQlx1RkYwQ1x1OTc2Mlx1Njc3Rlx1NjUzOVx1NEU4NiBTbm93THVtYSBcdTc2RUVcdTVGNTUgLyBcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTRFMEJcdTRFMDBcdThGNkVcdTgxRUFcdTUyQThcdTc1MUZcdTY1NDhcdTMwMDJcclxuICBjb25zdCBsaXZlID0gY3JlYXRlRXZlbnRDbGllbnQoe1xyXG4gICAgZW5kcG9pbnQ6ICgpID0+IGNvbnRyb2wuZW5kcG9pbnQoKSxcclxuICAgIGV4cGVjdFVpbjogc2V0dGluZ3MuYm90UVEsXHJcbiAgICBvbkV2ZW50OiAoZXYpID0+IHtcclxuICAgICAgLy8gbG9nLmRlYnVnKGByYXcgZXZlbnQ6ICR7ZXYucG9zdF90eXBlfSAke0pTT04uc3RyaW5naWZ5KGV2KS5zbGljZSgwLCAzMDApfWApXHJcbiAgICAgIHJ1bnRpbWUuaW5ncmVzcy5vbkV2ZW50KGV2KVxyXG4gICAgfSxcclxuICAgIC8vIFx1OEZERVx1NjNBNVx1NUMzMVx1N0VFQSArIFx1NzY3Qlx1NUY1NVx1NTNGN1x1NjgzOFx1NUJGOVx1OTAxQVx1OEZDN1x1RkYwOHNlbGZfaWQgXHU0RTBEXHU3QjI2XHU3Njg0XHU0RjFBXHU4OEFCXHU0RTIyXHU1RjAzXHU1RTc2XHU2NUFEXHU1RjAwXHVGRjA5XHUyMTkyIFx1NjM5Mlx1NEUwMFx1NkIyMSByZXN0YXJ0IFx1NTZERVx1ODg2NVx1RkYxQlxyXG4gICAgLy8gXHU0RTBBXHU5NzYyIFNub3dMdW1hIFx1NTQyRlx1NTJBOFx1NTQwRVx1OTBBM1x1Njc2MVx1NEVDRFx1NzEzNlx1NEZERFx1NzU1OVx1RkYxQVx1NkNBMVx1OTE0RCBXUyBcdTU3MzBcdTU3NDBcdTY1RjZcdTk3NjBcdTVCODNcdTUxNUNcdTVFOTVcclxuICAgIG9uUmVhZHk6ICgpID0+IHJ1bnRpbWUuc3RhcnQoKSxcclxuICAgIG9uUmVjb25uZWN0OiAoeyBmcm9tLCB0byB9KSA9PiBydW50aW1lLm5vdGVEaXNjb25uZWN0KGZyb20sIHRvKSxcclxuICAgIGxvZzogbG9nZ2VyLmNoaWxkKCdnYXRld2F5JyksXHJcbiAgfSlcclxuXHJcbiAgY3R4LmVmZmVjdChcclxuICAgICgpID0+ICgpID0+IHtcclxuICAgICAgLy8gXHU1Mzc4XHU4RjdEXHU1MzczIGZsdXNoXHVGRjBDXHU0RTBEXHU2MzAyIHByb2Nlc3Mub24oJ2V4aXQnKVxyXG4gICAgICB2b2lkIHJ1bnRpbWUuY2xvc2UoKVxyXG4gICAgfSxcclxuICAgICdsdW1hOiBcdTYxMUZcdTc3RTVcdTVDNDJcdTVCNThcdTUwQTgnLFxyXG4gIClcclxuXHJcbiAgY3R4LmVmZmVjdCgoKSA9PiB7XHJcbiAgICAvLyBcdTUyRkVcdTRFODZcdTMwMENcdTgxRUFcdTUyQThcdTU0MkZcdTUyQThcdTMwMERcdTVDMzFcdTYyOEEgU25vd0x1bWEgXHU2MkM5XHU4RDc3XHU2NzY1XHVGRjFCXHU4RDc3XHU2NzY1XHU0RTRCXHU1NDBFXHU1MThEXHU4ODY1XHU0RTAwXHU2QjIxXHU1Mzg2XHU1M0YyXHVGRjFBXHJcbiAgICAvLyBEU0ggXHU1MTczXHU5NUVEXHU2NzFGXHU5NUY0XHU3Njg0XHU2RDg4XHU2MDZGXHU4RkQ4XHU1NzI4XHU3RjUxXHU1MTczXHU5MUNDXHVGRjBDXHU1OTJBXHU2NUU5XHU2MkM5XHU0RjFBXHU4RkRFXHU0RTBEXHU0RTBBXHUzMDAyXHJcbiAgICAvLyBcdTUzRUFcdTUxNUNcdTVFOTVcdTMwMENcdTZDQTFcdTkxNEQgV1MgXHU1NzMwXHU1NzQwXHUzMDBEXHU3Njg0XHU1NzNBXHU2NjZGXHVGRjA4XHU5MEEzXHU2NUY2IG9uUmVhZHkgXHU2QzM4XHU4RkRDXHU0RTBEXHU0RjFBXHU2NzY1XHVGRjA5XHVGRjFCXHU5MTREXHU0RTg2IFdTIFx1NUMzMVx1N0I0OVxyXG4gICAgLy8gXHUzMDBDXHU4RkRFXHU2M0E1XHU1QzMxXHU3RUVBXHU0RTE0XHU3NjdCXHU1RjU1XHU1M0Y3XHU2ODM4XHU1QkY5XHU5MDFBXHU4RkM3XHUzMDBEXHU3Njg0IG9uUmVhZHlcdTIwMTRcdTIwMTRcdThGREVcdTc2ODRcdTRFMERcdTY2MkZcdTUyQTlcdTYyNEJcdTgxRUFcdTVERjFcdTc2ODRcdTUzRjdcdTY1RjZcdTdFRERcdTRFMERcdTYyQzlcdTUzODZcdTUzRjJcdUZGMDhcdTg4NENcdTRFM0FcdTg4NjggUy0wMVx1RkYwOVxyXG4gICAgdm9pZCBjb250cm9sLnN0YXJ0KCkudGhlbigoKSA9PiB7XHJcbiAgICAgIGlmIChjb250cm9sLmVuZHBvaW50KCkud3NVcmwgPT09ICcnKSBydW50aW1lLnN0YXJ0KClcclxuICAgIH0pXHJcbiAgICByZXR1cm4gKCkgPT4ge1xyXG4gICAgICBjb250cm9sLnN0b3AoKVxyXG4gICAgfVxyXG4gIH0sICdsdW1hOiBTbm93THVtYSBcdTdCQTFcdTc0MDYnKVxyXG5cclxuICBjdHguZWZmZWN0KCgpID0+IHtcclxuICAgIC8vIFx1NEU4Qlx1NEVGNlx1NUJBMlx1NjIzN1x1N0FFRlx1RkYxQVx1OEZERVx1NjNBNVx1NUZBQVx1NzNBRlx1ODFFQVx1NUUyNlx1OTFDRFx1OEJENVx1NEUwRVx1OTAwMFx1OTA3Rlx1RkYwQ1Nub3dMdW1hIFx1NkNBMVx1OEQ3N1x1Njc2NVx1NUMzMVx1NTE0OFx1N0E3QVx1OEY2Q1x1OTFDRFx1NjNBMlxyXG4gICAgbGl2ZS5zdGFydCgpXHJcbiAgICByZXR1cm4gKCkgPT4ge1xyXG4gICAgICB2b2lkIGxpdmUuc3RvcCgpXHJcbiAgICB9XHJcbiAgfSwgJ2x1bWE6IE9uZUJvdCBcdTRFOEJcdTRFRjZcdTYzQTVcdTUxNjUnKVxyXG59XHJcbiJdLAogICJtYXBwaW5ncyI6ICI7QUFLQSxTQUFTLGdCQUFnQixhQUFhLFFBQVEsVUFBVSxrQkFBa0I7QUFDMUUsU0FBUyxRQUFBQSxhQUFZOzs7QUNEckIsU0FBUyxZQUFZLFdBQVcsY0FBYyxZQUFZLHFCQUFxQjtBQUMvRSxTQUFTLGVBQWU7QUFDeEIsU0FBUyxTQUFTLFlBQVk7QUFRdkIsU0FBUyxVQUFrQjtBQUNoQyxTQUFPLFFBQVEsSUFBSSxZQUFZLEtBQUssUUFBUSxHQUFHLE1BQU07QUFDdkQ7QUFPTyxTQUFTLFdBQVcsT0FBeUI7QUFDbEQsUUFBTSxPQUFPLFFBQVEsSUFBSSxpQkFBaUIsS0FBSyxRQUFRLEdBQUcsZ0JBQWdCLE1BQU07QUFDaEYsU0FBTyxLQUFLLE1BQU0sR0FBRyxLQUFLO0FBQzVCO0FBTU8sU0FBUyxhQUFxQjtBQUNuQyxTQUFPLFFBQVEsYUFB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S0FBSztBQUFBLE1BQ3JELFFBQVE7QUFBQSxNQUNSO0FBQUEsSUFDRixDQUFDO0FBQ0QsU0FBSyxTQUFTLENBQUMsUUFBUSxNQUFNLE9BQU8sR0FBRyxDQUFDO0FBQUEsRUFDMUM7QUFJQSxRQUFNLE9BQU8sa0JBQWtCO0FBQUEsSUFDN0IsVUFBVSxNQUFNLFFBQVEsU0FBUztBQUFBLElBQ2pDLFdBQVcsU0FBUztBQUFBLElBQ3BCLFNBQVMsQ0FBQyxPQUFPO0FBRWYsY0FBUSxRQUFRLFFBQVEsRUFBRTtBQUFBLElBQzVCO0FBQUE7QUFBQTtBQUFBLElBR0EsU0FBUyxNQUFNLFFBQVEsTUFBTTtBQUFBLElBQzdCLGFBQWEsQ0FBQyxFQUFFLE1BQU0sR0FBRyxNQUFNLFFBQVEsZUFBZSxNQUFNLEVBQUU7QUFBQSxJQUM5RCxLQUFLLE9BQU8sTUFBTSxTQUFTO0FBQUEsRUFDN0IsQ0FBQztBQUVELE1BQUk7QUFBQSxJQUNGLE1BQU0sTUFBTTtBQUVWLFdBQUssUUFBUSxNQUFNO0FBQUEsSUFDckI7QUFBQSxJQUNBO0FBQUEsRUFDRjtBQUVBLE1BQUksT0FBTyxNQUFNO0FBS2YsU0FBSyxRQUFRLE1BQU0sRUFBRSxLQUFLLE1BQU07QUFDOUIsVUFBSSxRQUFRLFNBQVMsRUFBRSxVQUFVLEdBQUksU0FBUSxNQUFNO0FBQUEsSUFDckQsQ0FBQztBQUNELFdBQU8sTUFBTTtBQUNYLGNBQVEsS0FBSztBQUFBLElBQ2Y7QUFBQSxFQUNGLEdBQUcsNkJBQW1CO0FBRXRCLE1BQUksT0FBTyxNQUFNO0FBRWYsU0FBSyxNQUFNO0FBQ1gsV0FBTyxNQUFNO0FBQ1gsV0FBSyxLQUFLLEtBQUs7QUFBQSxJQUNqQjtBQUFBLEVBQ0YsR0FBRyx1Q0FBbUI7QUFDeEI7IiwKICAibmFtZXMiOiBbImpvaW4iLCAibmFtZSIsICJqb2luIiwgInBhZCIsICJzcGF3biIsICJybVN5bmMiLCAiZXhpc3RzU3luYyIsICJyZWFkRmlsZVN5bmMiLCAiam9pbiIsICJyZWFkRmlsZVN5bmMiLCAiam9pbiIsICJleGlzdHNTeW5jIiwgImhvc3RPZiIsICJleGlzdHNTeW5jIiwgInVubGlua1N5bmMiLCAiam9pbiIsICJqb2luIiwgImV4aXN0c1N5bmMiLCAidW5saW5rU3luYyIsICJvayIsICJzcGF3biIsICJybVN5bmMiLCAibmFtZSIsICJrbm93biIsICJqdWRnZUlkcyIsICJuYW1lIiwgInN1YnNjcmlwdGlvbiIsICJvbmVMaW5lIiwgInBhZCIsICJuYW1lIiwgImV4aXN0c1N5bmMiLCAiam9pbiIsICJqb2luIiwgImV4aXN0c1N5bmMiLCAiYXBwZW5kRmlsZVN5bmMiLCAibWtkaXJTeW5jIiwgInJlYWRGaWxlU3luYyIsICJqb2luIiwgImpvaW4iLCAibWtkaXJTeW5jIiwgImFwcGVuZEZpbGVTeW5jIiwgInJlYWRGaWxlU3luYyIsICJzbGVlcCIsICJleGlzdHNTeW5jIiwgImpvaW4iLCAibnVtYmVyT3JOdWxsIiwgImpvaW4iLCAiZXhpc3RzU3luYyIsICJta2RpclN5bmMiLCAicmVhZEZpbGVTeW5jIiwgInJlYWRkaXJTeW5jIiwgInJlbmFtZVN5bmMiLCAic3RhdFN5bmMiLCAidW5saW5rU3luYyIsICJ3cml0ZUZpbGVTeW5jIiwgImpvaW4iLCAicGFkIiwgIm5hbWUiXQp9Cg==
