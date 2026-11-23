// 生成文件，不要手改。源码在 src/host.ts，改完运行 npm run build:host。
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

// src/core/logger.ts
import { appendFileSync, readdirSync, rmSync, statSync, unlinkSync } from "node:fs";
import { join as join2 } from "node:path";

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
function createControl(logger, onAccountChange) {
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
      if (before.userQQ !== cfg.userQQ || before.botQQ !== cfg.botQQ) onAccountChange?.();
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
import { readFileSync as readFileSync3 } from "node:fs";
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
function createMockState(now = Date.now, file) {
  const messages = /* @__PURE__ */ new Map();
  let counter = 0;
  if (file && existsSync(file)) {
    const saved = JSON.parse(readFileSync3(file, "utf8"));
    counter = saved.counter;
    for (const [chatId, records] of saved.messages) messages.set(chatId, records);
  }
  function save() {
    if (file) writeJson(file, { counter, messages: [...messages] });
  }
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
      save();
      return rec;
    },
    read(chatId, limit = 200) {
      const bucket = messages.get(chatId);
      if (bucket === void 0) return chatById(chatId) ? [] : null;
      return limit >= bucket.length ? [...bucket] : bucket.slice(bucket.length - limit);
    },
    reset() {
      messages.clear();
      save();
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
function createMockQQ(now = Date.now, stateFile) {
  const state = createMockState(now, stateFile);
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

// src/qq-agent-loop/persistence.ts
import { readFileSync as readFileSync4 } from "node:fs";

// src/qq-agent-loop/store.ts
function isJobTerminal(state) {
  return state === "done" || state === "stopped";
}
function createStore(now, initial) {
  let jobList = initial?.jobs ?? [];
  let subscriptionList = initial?.subscriptions ?? [];
  let schedulerList = initial?.schedulers ?? [];
  let jobSeq = jobList.reduce((max, item) => Math.max(max, Number(item.id.split("-")[1])), 0);
  let subscriptionSeq = subscriptionList.reduce((max, item) => Math.max(max, Number(item.id.split("-")[1])), 0);
  let schedulerSeq = schedulerList.reduce((max, item) => Math.max(max, Number(item.id.split("-")[1])), 0);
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

// src/qq-agent-loop/persistence.ts
function openAgentState(file, now) {
  const saved = file && existsSync(file) ? JSON.parse(readFileSync4(file, "utf8")) : void 0;
  const store = createStore(now, saved);
  const pending = saved?.pending ?? [];
  const seen = new Set(saved?.seen);
  function save() {
    if (file) writeJson(file, {
      jobs: store.jobs(),
      subscriptions: store.subscriptions(),
      schedulers: store.schedulers(),
      pending,
      seen: [...seen]
    });
  }
  function accept(rec) {
    const key = JSON.stringify([rec.chatId, rec.mid ?? [rec.seq, rec.uid, rec.at, rec.text]]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }
  return { store, pending, save, accept, restored: Boolean(saved) };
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

// src/qq-agent-loop/recovery.ts
async function recoverAgent(options) {
  const { pending, arriving, store, now, alive, idle, enqueue, handle, historySinceShutdown, log, save, resume } = options;
  const due = [];
  for (const entry of [...pending]) {
    if (entry.started) {
      log("error", `\u4E0A\u6B21\u6267\u884C\u88AB\u4E2D\u65AD\uFF0C\u7ED3\u679C\u5F85\u786E\u8BA4\uFF08${entry.wake.kind}\uFF09`);
    } else if (entry.wake.kind === "scheduler") {
      due.push(entry);
    } else {
      enqueue(entry);
    }
  }
  await idle();
  const history = await historySinceShutdown?.() ?? [];
  if (!alive()) return;
  for (const rec of history) arriving.push(rec);
  while (arriving.length && alive()) {
    const batch = arriving.splice(0).sort((a, b) => a.at - b.at);
    for (const rec of batch) {
      if (!alive()) break;
      handle(rec);
      await idle();
    }
  }
  if (alive()) {
    for (const entry of due) {
      if (entry.wake.kind === "scheduler" && store.jobEnded(entry.wake.jobId)) {
        pending.splice(pending.indexOf(entry), 1);
      } else {
        enqueue(entry);
      }
    }
    for (const scheduler of store.schedulers()) {
      if (scheduler.trigger.type === "cron" && scheduler.nextRunAt !== null && scheduler.nextRunAt < now()) {
        store.updateScheduler(scheduler.id, {
          nextRunAt: nextCronRun(scheduler.trigger.expression, now(), scheduler.trigger.timezone)
        });
      }
    }
    save();
    resume();
  }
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
  if (rec.src === "backfill" && rec.bf !== "restart" && rec.bf !== "reconnect") return false;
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
  if (runtime.store.jobEnded(jobId)) return fail("\u4EFB\u52A1\u5DF2\u7ED3\u675F");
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
      if (!options.alive()) return;
      options.checkpoint?.();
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
  const { store, pending, save, accept, restored } = openAgentState(options.stateFile, now);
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
  let routing = null;
  function dispatch(wake) {
    const entry = { wake, started: false };
    pending.push(entry);
    if (routing) {
      routing.push(entry);
      return;
    }
    save();
    enqueue(entry);
  }
  function enqueue(entry) {
    const wake = entry.wake;
    const gen = generation;
    queue.push(async () => {
      if (gen !== generation) return;
      entry.started = true;
      save();
      try {
        await runWake(
          {
            provider: options.provider,
            store,
            llm: options.llm,
            now,
            maxRounds: options.maxRounds,
            checkpoint: save,
            alive: () => gen === generation,
            log
          },
          wake
        );
      } catch (error) {
        log("error", `agent \u8FD0\u884C\u5931\u8D25\uFF1A${error instanceof Error ? error.message : String(error)}`);
      } finally {
        if (gen === generation) {
          pending.splice(pending.indexOf(entry), 1);
          save();
          schedulerRunner.refresh();
        }
      }
    });
  }
  const router = createRouter({ provider: options.provider, store, now, dispatch, log });
  const schedulerRunner = createSchedulerRunner({ store, now, dispatch, log });
  function handle(rec) {
    if (!accept(rec)) return;
    const entries = [];
    routing = entries;
    try {
      router.handle(rec);
      save();
    } finally {
      routing = null;
    }
    for (const entry of entries) enqueue(entry);
  }
  let closed = false;
  let recovering = restored;
  const arriving = [];
  const recoveryGeneration = generation;
  const recovery = restored ? recoverAgent({
    pending,
    arriving,
    store,
    now,
    enqueue,
    handle,
    log,
    save,
    idle: queue.idle,
    alive: () => !closed && generation === recoveryGeneration,
    historySinceShutdown: options.recoveryMessages,
    resume() {
      recovering = false;
      schedulerRunner.start();
    }
  }).catch((error) => {
    log("error", `\u6062\u590D\u672A\u5B8C\u6210\uFF0C\u5B9A\u65F6\u4FDD\u6301\u6682\u505C\uFF1A${String(error)}`);
  }) : Promise.resolve(schedulerRunner.start());
  return {
    handle(rec) {
      if (closed) return;
      if (recovering) arriving.push(rec);
      else handle(rec);
    },
    close() {
      closed = true;
      generation += 1;
      schedulerRunner.stop();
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
    cancelForAccountChange() {
      generation += 1;
      recovering = false;
      arriving.length = 0;
      pending.length = 0;
      for (const job of store.jobs()) {
        if (!isJobTerminal(job.state)) store.updateJob(job.id, { state: "stopped" });
      }
      save();
      schedulerRunner.start();
      log("stop", "QQ \u8D26\u53F7\u5DF2\u53D8\u66F4\uFF0C\u65E7\u4EFB\u52A1\u5DF2\u53D6\u6D88");
    },
    reset() {
      generation += 1;
      schedulerRunner.stop();
      recovering = false;
      arriving.length = 0;
      store.reset();
      pending.length = 0;
      save();
      events = [];
      schedulerRunner.start();
      log("stop", "\u5DF2\u91CD\u7F6E agent \u72B6\u6001\uFF08\u4EFB\u52A1 / \u8BA2\u9605 / \u5B9A\u65F6 / \u65E5\u5FD7\uFF09");
    },
    tickSchedulers() {
      if (!recovering && !closed) schedulerRunner.tick();
    },
    idle() {
      return recovery.then(() => queue.idle());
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
import { appendFileSync as appendFileSync2, mkdirSync as mkdirSync2, readFileSync as readFileSync5 } from "node:fs";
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
        text = readFileSync5(file, "utf8");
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
  readFileSync as readFileSync6,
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
      return readFileSync6(join8(feedDir, name2), "utf8").split("\n");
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
        text = readFileSync6(path, "utf8");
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
          text = readFileSync6(path, "utf8");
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
  let cancelAgentTasks;
  const control = createControl(logger, () => cancelAgentTasks?.());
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
    const mock = createMockQQ(Date.now, dataDir("mock-qq.json"));
    registerMockRoutes({
      webServer,
      effect: (install, label) => ctx.effect(install, label),
      prefix: PREFIX,
      mock
    });
    const agent = createAgentLoop({
      provider: mock.provider,
      stateFile: dataDir("mock-agent.json"),
      recoveryMessages: () => mock.provider.listContacts().flatMap(
        (chat) => mock.provider.readMessages(chat.chatId, Infinity)
      ),
      llm: () => createHostLlm({
        getLlm: () => ctx.get("llm"),
        getModel: () => ctx.get("agentDefaultModel")
      }),
      now: () => Date.now(),
      log: (line) => log.info(line)
    });
    ctx.effect(() => () => agent.close(), "luma: agent \u4EFB\u52A1\u6062\u590D");
    cancelAgentTasks = agent.cancelForAccountChange;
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
//# sourceMappingURL=data:application/json;base64,ewogICJ2ZXJzaW9uIjogMywKICAic291cmNlcyI6IFsic3JjL2NvcmUvc3RvcmUudHMiLCAic3JjL2NvcmUvbG9nZ2VyLnRzIiwgInNyYy9jb3JlL3JlZGFjdC50cyIsICJzcmMvaG9zdC9jb250cm9sLnRzIiwgInNyYy9jb3JlL2NvbmZpZy50cyIsICJzcmMvb25lYm90L2FjdGlvbi50cyIsICJzcmMvb25lYm90L3Nub3dsdW1hL2RldGVjdC50cyIsICJzcmMvb25lYm90L3Nub3dsdW1hL21hbmFnZXIudHMiLCAic3JjL29uZWJvdC9zbm93bHVtYS93ZWJ1aS50cyIsICJzcmMvaG9zdC9yb3V0ZXMudHMiLCAic3JjL21vY2stcXEvc3RhdGUudHMiLCAic3JjL21vY2stcXEvcm91dGVzLnRzIiwgInNyYy9tb2NrLXFxL2luZGV4LnRzIiwgInNyYy9vbmVib3QvZ2F0ZXdheS50cyIsICJzcmMvcXEtYWdlbnQtbG9vcC9wZXJzaXN0ZW5jZS50cyIsICJzcmMvcXEtYWdlbnQtbG9vcC9zdG9yZS50cyIsICJzcmMvcXEtYWdlbnQtbG9vcC9jcm9uLnRzIiwgInNyYy9xcS1hZ2VudC1sb29wL3JlY292ZXJ5LnRzIiwgInNyYy9xcS1hZ2VudC1sb29wL3F1ZXVlLnRzIiwgInNyYy9xcS1hZ2VudC1sb29wL3JvdXRlci50cyIsICJzcmMvcXEtYWdlbnQtbG9vcC9zY2hlZHVsZXIudHMiLCAic3JjL3FxLWFnZW50LWxvb3AvdG9vbHMudHMiLCAic3JjL3FxLWFnZW50LWxvb3AvcHJvbXB0LnRzIiwgInNyYy9xcS1hZ2VudC1sb29wL2xvb3AudHMiLCAic3JjL3FxLWFnZW50LWxvb3Avcm91dGVzLnRzIiwgInNyYy9xcS1hZ2VudC1sb29wL2xsbS50cyIsICJzcmMvcXEtYWdlbnQtbG9vcC9pbmRleC50cyIsICJzcmMvcXEtbXNnLXN0b3JlL2FjY2Vzcy50cyIsICJzcmMvcXEtbXNnLXN0b3JlL2F1ZGl0LnRzIiwgInNyYy9xcS1tc2ctc3RvcmUvaGlzdG9yeS50cyIsICJzcmMvcXEtbXNnLXN0b3JlL2JhY2tmaWxsLnRzIiwgInNyYy9xcS1tc2ctc3RvcmUvY3Vyc29ycy50cyIsICJzcmMvcXEtbXNnLXN0b3JlL2ZlZWQudHMiLCAic3JjL3FxLW1zZy1zdG9yZS9pbmdyZXNzLnRzIiwgInNyYy9xcS1tc2ctc3RvcmUvcnVudGltZS50cyIsICJzcmMvcXEtbXNnLXN0b3JlL2NvbnRleHQudHMiLCAic3JjL2hvc3QudHMiXSwKICAic291cmNlc0NvbnRlbnQiOiBbIi8vIEx1bWEgXHUwMEI3IFx1NjU3MFx1NjM2RVx1NzZFRVx1NUY1NVx1NEUwRSBKU09OIFx1OEJGQlx1NTE5OVx1RkYwOFx1NjcyQ1x1NUM0Mlx1NEUwRFx1NEY5RFx1OEQ1Nlx1NEVGQlx1NEY1NSBEU0ggLyBPbmVCb3QgXHU0RUUzXHU3ODAxXHVGRjA5XHJcbi8vXHJcbi8vIFx1NjI0MFx1NjcwOVx1ODQzRFx1NzZEOFx1NzY4NFx1NEUxQ1x1ODk3Rlx1OTBGRFx1NjUzRSAlVVNFUlBST0ZJTEUlXFwuZHNoXFxwbHVnaW5zLWRhdGFcXGx1bWFcXCBcdTRFMEJcdUZGMENcdTkxQ0RcdTg4QzVcdTUzNDdcdTdFQTdcdTRFMERcdTRFMjJcdTMwMDJcclxuLy8gXHU1MTk5XHU2NTg3XHU0RUY2XHU0RTAwXHU1RjhCXHUzMDBDXHU1MTQ4XHU1MTk5XHU0RTM0XHU2NUY2XHU2NTg3XHU0RUY2XHU1MThEXHU2NTM5XHU1NDBEXHUzMDBEXHVGRjBDXHU5MDdGXHU1MTREXHU4RkRCXHU3QTBCXHU4OEFCXHU1RjNBXHU2NzQwXHU2NUY2XHU3NTU5XHU0RTBCXHU1MzRBXHU2MjJBIEpTT05cdTMwMDJcclxuXHJcbmltcG9ydCB7IGV4aXN0c1N5bmMsIG1rZGlyU3luYywgcmVhZEZpbGVTeW5jLCByZW5hbWVTeW5jLCB3cml0ZUZpbGVTeW5jIH0gZnJvbSAnbm9kZTpmcydcclxuaW1wb3J0IHsgaG9tZWRpciB9IGZyb20gJ25vZGU6b3MnXHJcbmltcG9ydCB7IGRpcm5hbWUsIGpvaW4gfSBmcm9tICdub2RlOnBhdGgnXHJcblxyXG5leHBvcnQgeyBleGlzdHNTeW5jIH1cclxuXHJcbi8qKlxyXG4gKiBEU0ggXHU0RTNCXHU3NkVFXHU1RjU1XHVGRjFBXHU0RjE4XHU1MTQ4XHU4QkZCXHU3M0FGXHU1ODgzXHU1M0Q4XHU5MUNGIERTSF9IT01FXHVGRjBDXHU1NDI2XHU1MjE5XHU3NTI4IH4vLmRzaFx1MzAwMlxyXG4gKiBAcmV0dXJucyBEU0ggXHU2NTcwXHU2MzZFXHU2ODM5XHU3NkVFXHU1RjU1XHU3Njg0XHU3RUREXHU1QkY5XHU4REVGXHU1Rjg0XHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gZHNoSG9tZSgpOiBzdHJpbmcge1xyXG4gIHJldHVybiBwcm9jZXNzLmVudi5EU0hfSE9NRSB8fCBqb2luKGhvbWVkaXIoKSwgJy5kc2gnKVxyXG59XHJcblxyXG4vKipcclxuICogXHU2M0QyXHU0RUY2XHU2NTcwXHU2MzZFXHU3NkVFXHU1RjU1XHVGRjFBXHU5RUQ4XHU4QkE0IH4vLmRzaC9wbHVnaW5zLWRhdGEvbHVtYS9cdUZGMENcdTUzRUZcdTc1MjggTFVNQV9EQVRBX0RJUiBcdTg5ODZcdTc2RDZcdUZGMDhcdTZENEJcdThCRDVcdTc1MjhcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIHBhcnRzIFx1NEY5RFx1NkIyMVx1NjJGQ1x1NTcyOFx1NjU3MFx1NjM2RVx1NzZFRVx1NUY1NVx1NTQwRVx1OTc2Mlx1NzY4NFx1NUI1MFx1OERFRlx1NUY4NFx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTYyRkNcdTU5N0RcdTc2ODRcdTdFRERcdTVCRjlcdThERUZcdTVGODRcdUZGMDhcdTRFMERcdTRGRERcdThCQzFcdTVCNThcdTU3MjhcdUZGMDlcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBkYXRhRGlyKC4uLnBhcnRzOiBzdHJpbmdbXSk6IHN0cmluZyB7XHJcbiAgY29uc3QgYmFzZSA9IHByb2Nlc3MuZW52LkxVTUFfREFUQV9ESVIgfHwgam9pbihkc2hIb21lKCksICdwbHVnaW5zLWRhdGEnLCAnbHVtYScpXHJcbiAgcmV0dXJuIGpvaW4oYmFzZSwgLi4ucGFydHMpXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTkxNERcdTdGNkVcdTY1ODdcdTRFRjZcdThERUZcdTVGODRcdUZGMUF+Ly5kc2gvcGx1Z2lucy1kYXRhL2x1bWEvY29uZmlnLmpzb25cdTMwMDJcclxuICogQHJldHVybnMgXHU3RUREXHU1QkY5XHU4REVGXHU1Rjg0XHVGRjA4XHU0RTBEXHU0RkREXHU4QkMxXHU1QjU4XHU1NzI4XHVGRjA5XHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gY29uZmlnRmlsZSgpOiBzdHJpbmcge1xyXG4gIHJldHVybiBkYXRhRGlyKCdjb25maWcuanNvbicpXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTc4NkVcdTRGRERcdTc2RUVcdTVGNTVcdTVCNThcdTU3MjhcdUZGMDhcdTkwMTJcdTVGNTJcdTUyMUJcdTVFRkFcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIHBhdGggXHU3NkVFXHU2ODA3XHU3NkVFXHU1RjU1XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NTQwQ1x1NEUwMFx1NEUyQVx1OERFRlx1NUY4NFx1RkYwQ1x1NjVCOVx1NEZCRlx1OTRGRVx1NUYwRlx1NEY3Rlx1NzUyOFx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIGVuc3VyZURpcihwYXRoOiBzdHJpbmcpOiBzdHJpbmcge1xyXG4gIG1rZGlyU3luYyhwYXRoLCB7IHJlY3Vyc2l2ZTogdHJ1ZSB9KVxyXG4gIHJldHVybiBwYXRoXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdThCRkIgSlNPTiBcdTY1ODdcdTRFRjZcdUZGMUJcdTY1ODdcdTRFRjZcdTRFMERcdTVCNThcdTU3MjhcdTMwMDFcdTUxODVcdTVCQjlcdTU3NEZcdTYzODlcdTMwMDFcdTVCNTdcdTZCQjVcdTdDN0JcdTU3OEJcdTRFMERcdTVCRjlcdTkwRkRcdTkwMDBcdTU2REUgZmFsbGJhY2tcdUZGMENcdTRFMERcdTYyOUJcdTVGMDJcdTVFMzhcdTMwMDJcclxuICogQHBhcmFtIGZpbGUgXHU2NTg3XHU0RUY2XHU3RUREXHU1QkY5XHU4REVGXHU1Rjg0XHUzMDAyXHJcbiAqIEBwYXJhbSBmYWxsYmFjayBcdTlFRDhcdThCQTRcdTUwM0NcdUZGMDhcdTRGMjBcdTUxRkRcdTY1NzBcdTUyMTlcdTZCQ0ZcdTZCMjFcdTczQjBcdTdCOTdcdUZGMDlcdTMwMDJcclxuICogQHJldHVybnMgXHU4OUUzXHU2NzkwXHU1MUZBXHU3Njg0XHU1MDNDXHU2MjE2IGZhbGxiYWNrXHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gcmVhZEpzb248VD4oZmlsZTogc3RyaW5nLCBmYWxsYmFjazogVCk6IFQge1xyXG4gIHRyeSB7XHJcbiAgICBsZXQgdGV4dCA9IHJlYWRGaWxlU3luYyhmaWxlLCAndXRmOCcpXHJcbiAgICBpZiAodGV4dC5jaGFyQ29kZUF0KDApID09PSAweGZlZmYpIHRleHQgPSB0ZXh0LnNsaWNlKDEpXHJcbiAgICByZXR1cm4gSlNPTi5wYXJzZSh0ZXh0KSBhcyBUXHJcbiAgfSBjYXRjaCB7XHJcbiAgICByZXR1cm4gZmFsbGJhY2tcclxuICB9XHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTUxOTkgSlNPTiBcdTY1ODdcdTRFRjZcdUZGMDhVVEYtOFx1MzAwMTIgXHU3QTdBXHU2ODNDXHU3RjI5XHU4RkRCXHUzMDAxXHU1MTQ4XHU1MTk5XHU0RTM0XHU2NUY2XHU2NTg3XHU0RUY2XHU1MThEXHU2NTM5XHU1NDBEXHVGRjA5XHUzMDAyXHJcbiAqIEBwYXJhbSBmaWxlIFx1NjU4N1x1NEVGNlx1N0VERFx1NUJGOVx1OERFRlx1NUY4NFx1RkYwQ1x1NzIzNlx1NzZFRVx1NUY1NVx1NEYxQVx1ODFFQVx1NTJBOFx1NTIxQlx1NUVGQVx1MzAwMlxyXG4gKiBAcGFyYW0gdmFsdWUgXHU0RUZCXHU2MTBGXHU1M0VGXHU1RThGXHU1MjE3XHU1MzE2XHU1MDNDXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIHdyaXRlSnNvbihmaWxlOiBzdHJpbmcsIHZhbHVlOiB1bmtub3duKTogdm9pZCB7XHJcbiAgZW5zdXJlRGlyKGRpcm5hbWUoZmlsZSkpXHJcbiAgY29uc3QgdG1wID0gYCR7ZmlsZX0udG1wLSR7cHJvY2Vzcy5waWR9YFxyXG4gIHdyaXRlRmlsZVN5bmModG1wLCBKU09OLnN0cmluZ2lmeSh2YWx1ZSwgbnVsbCwgMiksICd1dGY4JylcclxuICByZW5hbWVTeW5jKHRtcCwgZmlsZSlcclxufVxyXG4iLCAiLy8gTHVtYSBcdTAwQjcgXHU2NUU1XHU1RkQ3XHVGRjFBXHU2MzA5XHU1OTI5XHU1MTk5XHU2NTg3XHU0RUY2ICsgXHU1MTg1XHU1QjU4XHU3M0FGXHU1RjYyXHU3RjEzXHU1MUIyXHU3RUQ5XHU5NzYyXHU2NzdGXHU3NzBCXHUzMDAyXHU2MjQwXHU2NzA5XHU2NTg3XHU2NzJDXHU1MTQ4XHU4MTMxXHU2NTRGXHUzMDAyXHJcbi8vXHJcbi8vIFx1NEUzQVx1NEVDMFx1NEU0OFx1NEUwRFx1NzZGNFx1NjNBNSBjb25zb2xlLmxvZ1x1RkYxQVx1NUJCRlx1NEUzQlx1OEREMVx1NTcyOCBEU0ggXHU3Njg0IE5vZGUgXHU4RkRCXHU3QTBCXHU5MUNDXHVGRjBDXHU5NzYyXHU2NzdGXHU4OTgxXHU4MEZEXHU3NzBCXHU1MjMwXHUzMDBDXHU1MjFBXHU2MjREXHU1M0QxXHU3NTFGXHU0RTg2XHU0RUMwXHU0RTQ4XHUzMDBEXHVGRjBDXHJcbi8vIFx1NjI0MFx1NEVFNVx1NUZDNVx1OTg3Qlx1NzU1OVx1NEUwMFx1NEVGRFx1NTcyOFx1NTE4NVx1NUI1OFx1OTFDQ1x1RkYwQ1x1NzUzMSAvbHVtYS9hcGkvbG9ncyBcdThCRkJcdTUxRkFcdTY3NjVcdTMwMDJcclxuXHJcbmltcG9ydCB7IGFwcGVuZEZpbGVTeW5jLCByZWFkZGlyU3luYywgcm1TeW5jLCBzdGF0U3luYywgdW5saW5rU3luYyB9IGZyb20gJ25vZGU6ZnMnXHJcbmltcG9ydCB7IGpvaW4gfSBmcm9tICdub2RlOnBhdGgnXHJcblxyXG5pbXBvcnQgeyBkYXRhRGlyLCBlbnN1cmVEaXIgfSBmcm9tICcuL3N0b3JlLmpzJ1xyXG5pbXBvcnQgeyByZWRhY3QgfSBmcm9tICcuL3JlZGFjdC5qcydcclxuXHJcbi8qKiBcdTY1RTVcdTVGRDdcdTdFQTdcdTUyMkJcdUZGMDhcdTY1NzBcdTUwM0NcdThEOEFcdTU5MjdcdThEOEFcdTRFMjVcdTkxQ0RcdUZGMENcdTk3NjJcdTY3N0ZcdTYzMDlcdTdFQTdcdTUyMkJcdThGQzdcdTZFRTRcdTY1RjZcdTc1MjhcdUZGMDlcdTMwMDIgKi9cclxuZXhwb3J0IHR5cGUgTG9nTGV2ZWwgPSAnZGVidWcnIHwgJ2luZm8nIHwgJ3dhcm4nIHwgJ2Vycm9yJ1xyXG5cclxuLyoqIFx1NEUwMFx1Njc2MVx1NjVFNVx1NUZEN1x1RkYxQVx1OTc2Mlx1Njc3Rlx1NTM5Rlx1NjgzN1x1NUM1NVx1NzkzQVx1RkYwQ1x1NEUwRFx1NTE4RFx1ODlFM1x1Njc5MFx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIExvZ0VudHJ5IHtcclxuICAvKiogXHU2QkVCXHU3OUQyXHU2NUY2XHU5NUY0XHU2MjMzXHUzMDAyICovXHJcbiAgdDogbnVtYmVyXHJcbiAgLyoqIFx1NURGMlx1NjgzQ1x1NUYwRlx1NTMxNlx1NzY4NCBISDptbTpzc1x1MzAwMiAqL1xyXG4gIHRpbWU6IHN0cmluZ1xyXG4gIGxldmVsOiBMb2dMZXZlbFxyXG4gIC8qKiBcdTY3NjVcdTZFOTBcdTY4MDdcdTdCN0VcdUZGMUFjb3JlIC8gb25lYm90IC8gc25vd2x1bWFcdTMwMDIgKi9cclxuICBhcmVhOiBzdHJpbmdcclxuICAvKiogXHU1REYyXHU4MTMxXHU2NTRGXHU3Njg0XHU2QjYzXHU2NTg3XHUzMDAyICovXHJcbiAgdGV4dDogc3RyaW5nXHJcbn1cclxuXHJcbi8qKiBcdTk3NjJcdTU0MTFcdTY3RDBcdTRFMkFcdTUzM0FcdTU3REZcdTc2ODRcdTY1RTVcdTVGRDdcdTUxRkFcdTUzRTNcdUZGMDhsb2dnZXIuY2hpbGQoLi4uKSBcdTc2ODRcdThGRDRcdTU2REVcdTUwM0NcdUZGMDlcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBMb2dTaW5rIHtcclxuICBkZWJ1ZyguLi5hcmdzOiB1bmtub3duW10pOiB2b2lkXHJcbiAgaW5mbyguLi5hcmdzOiB1bmtub3duW10pOiB2b2lkXHJcbiAgd2FybiguLi5hcmdzOiB1bmtub3duW10pOiB2b2lkXHJcbiAgZXJyb3IoLi4uYXJnczogdW5rbm93bltdKTogdm9pZFxyXG59XHJcblxyXG4vKiogXHU2NUU1XHU1RkQ3XHU1NjY4XHVGRjFBXHU4RDFGXHU4RDIzXHU1MTk5XHU2NTg3XHU0RUY2XHUzMDAxXHU3NTU5XHU3RjEzXHU1MUIyXHUzMDAxXHU4RjZDXHU1M0QxXHU3RUQ5IERTSCBcdTgxRUFcdTVERjFcdTc2ODQgbG9nZ2VyXHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgTG9nZ2VyIHtcclxuICAvKiogXHU1M0Q2XHU0RTAwXHU0RTJBXHU1RTI2XHU1MzNBXHU1N0RGXHU2ODA3XHU3QjdFXHU3Njg0XHU2NUU1XHU1RkQ3XHU1MUZBXHU1M0UzXHUzMDAyICovXHJcbiAgY2hpbGQoYXJlYTogc3RyaW5nKTogTG9nU2lua1xyXG4gIC8qKiBcdTUzRDZcdTY3MDBcdThGRDFcdTc2ODRcdTgyRTVcdTVFNzJcdTY3NjFcdUZGMDhcdTY1QjBcdTc2ODRcdTU3MjhcdTU0MEVcdUZGMDlcdTMwMDIgKi9cclxuICByZWNlbnQobGltaXQ/OiBudW1iZXIpOiBMb2dFbnRyeVtdXHJcbiAgLyoqIFx1NkUwNVx1N0E3QVx1NTE4NVx1NUI1OFx1N0YxM1x1NTFCMlx1NTQ4Q1x1NjVFNVx1NUZEN1x1NjU4N1x1NEVGNlx1RkYwOFx1OEMwM1x1OEJENVx1NzUyOFx1MzAwQ1x1NkUwNVx1N0E3QVx1NjNEMlx1NEVGNlx1NjU3MFx1NjM2RVx1MzAwRFx1RkYwOVx1MzAwMiAqL1xyXG4gIGNsZWFyKCk6IHZvaWRcclxufVxyXG5cclxuLyoqIERTSCBcdTVCQkZcdTRFM0IgbG9nZ2VyIFx1NzY4NFx1NjcwMFx1NUMwRlx1NUY2Mlx1NjAwMVx1RkYwOFx1NkNBMVx1NjcwOVx1NEU1Rlx1NEUwRFx1NUY3MVx1NTRDRFx1NjNEMlx1NEVGNlx1NjVFNVx1NUZEN1x1RkYwOVx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIERzaExvZ2dlckhvc3Qge1xyXG4gIGxvZ2dlcj86IHtcclxuICAgIGluZm8/KG1lc3NhZ2U6IHN0cmluZyk6IHZvaWRcclxuICAgIHdhcm4/KG1lc3NhZ2U6IHN0cmluZyk6IHZvaWRcclxuICAgIGVycm9yPyhtZXNzYWdlOiBzdHJpbmcpOiB2b2lkXHJcbiAgfVxyXG59XHJcblxyXG4vKiogXHU1MTg1XHU1QjU4XHU5MUNDXHU0RkREXHU3NTU5XHU1OTFBXHU1QzExXHU2NzYxXHU3RUQ5XHU5NzYyXHU2NzdGXHUzMDAyICovXHJcbmNvbnN0IFJJTkdfU0laRSA9IDUwMFxyXG5jb25zdCBMRVZFTFM6IHJlYWRvbmx5IExvZ0xldmVsW10gPSBbJ2RlYnVnJywgJ2luZm8nLCAnd2FybicsICdlcnJvciddXHJcblxyXG4vKipcclxuICogXHU2MjhBXHU0RUZCXHU2MTBGXHU1M0MyXHU2NTcwXHU2MkZDXHU2MjEwXHU0RTAwXHU4ODRDXHU2NTg3XHU2NzJDXHVGRjFBRXJyb3IgXHU1M0Q2IG1lc3NhZ2VcdUZGMENcdTVCRjlcdThDNjFcdThENzAgSlNPTlx1MzAwMlxyXG4gKiBAcGFyYW0gdmFsdWUgXHU1MzU1XHU0RTJBXHU1M0MyXHU2NTcwXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NTNFRlx1NzZGNFx1NjNBNVx1NTE5OVx1OEZEQlx1NjVFNVx1NUZEN1x1NzY4NFx1NUI1N1x1N0IyNlx1NEUzMlx1MzAwMlxyXG4gKi9cclxuZnVuY3Rpb24gZm9ybWF0KHZhbHVlOiB1bmtub3duKTogc3RyaW5nIHtcclxuICBpZiAodmFsdWUgaW5zdGFuY2VvZiBFcnJvcikgcmV0dXJuIHZhbHVlLm1lc3NhZ2VcclxuICBpZiAodHlwZW9mIHZhbHVlID09PSAnc3RyaW5nJykgcmV0dXJuIHZhbHVlXHJcbiAgdHJ5IHtcclxuICAgIHJldHVybiBKU09OLnN0cmluZ2lmeSh2YWx1ZSlcclxuICB9IGNhdGNoIHtcclxuICAgIHJldHVybiBTdHJpbmcodmFsdWUpXHJcbiAgfVxyXG59XHJcblxyXG4vKipcclxuICogXHU1MjFCXHU1RUZBXHU2NUU1XHU1RkQ3XHU1NjY4XHUzMDAyXHJcbiAqIEBwYXJhbSBvcHRpb25zLmRzaCBEU0ggXHU1QkJGXHU0RTNCXHU0RTBBXHU0RTBCXHU2NTg3XHVGRjA4XHU2NzA5IGxvZ2dlciBcdTVDMzFcdTU0MENcdTZCNjVcdThGNkNcdTRFMDBcdTRFRkRcdThGQzdcdTUzQkJcdUZGMENcdTY1QjlcdTRGQkZcdTU3MjggRFNIIFx1N0VDOFx1N0FFRlx1OTFDQ1x1NzcwQlx1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gb3B0aW9ucy5yZXRhaW5EYXlzIFx1NjVFNVx1NUZEN1x1NjU4N1x1NEVGNlx1NEZERFx1NzU1OVx1NTkyOVx1NjU3MFx1RkYwQ1x1OEQ4NVx1NjcxRlx1NTcyOFx1NEUwQlx1NkIyMVx1NTE5OVx1NjVFNVx1NUZEN1x1NjVGNlx1NkUwNVx1NzQwNlx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTY1RTVcdTVGRDdcdTU2NjhcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBjcmVhdGVMb2dnZXIob3B0aW9uczogeyBkc2g/OiBEc2hMb2dnZXJIb3N0OyByZXRhaW5EYXlzPzogbnVtYmVyIH0gPSB7fSk6IExvZ2dlciB7XHJcbiAgY29uc3QgcmV0YWluRGF5cyA9IG9wdGlvbnMucmV0YWluRGF5cyA/PyAxNFxyXG4gIGNvbnN0IHJpbmc6IExvZ0VudHJ5W10gPSBbXVxyXG4gIGxldCBsYXN0Q2xlYW51cCA9IDBcclxuXHJcbiAgLyoqXHJcbiAgICogXHU1MjIwXHU2Mzg5XHU4RDg1XHU4RkM3XHU0RkREXHU3NTU5XHU1OTI5XHU2NTcwXHU3Njg0XHU2NUU1XHU1RkQ3XHU2NTg3XHU0RUY2XHVGRjA4XHU2NzAwXHU1OTFBIDYgXHU1QzBGXHU2NUY2XHU1MDVBXHU0RTAwXHU2QjIxXHVGRjA5XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gY2xlYW51cCgpOiB2b2lkIHtcclxuICAgIGNvbnN0IG5vdyA9IERhdGUubm93KClcclxuICAgIGlmIChub3cgLSBsYXN0Q2xlYW51cCA8IDYgKiAzNjAwXzAwMCkgcmV0dXJuXHJcbiAgICBsYXN0Q2xlYW51cCA9IG5vd1xyXG4gICAgY29uc3QgZGlyID0gZW5zdXJlRGlyKGRhdGFEaXIoJ2xvZ3MnKSlcclxuICAgIHRyeSB7XHJcbiAgICAgIGZvciAoY29uc3QgbmFtZSBvZiByZWFkZGlyU3luYyhkaXIpKSB7XHJcbiAgICAgICAgY29uc3QgcGF0aCA9IGpvaW4oZGlyLCBuYW1lKVxyXG4gICAgICAgIGlmIChub3cgLSBzdGF0U3luYyhwYXRoKS5tdGltZU1zID4gcmV0YWluRGF5cyAqIDg2NDAwXzAwMCkgdW5saW5rU3luYyhwYXRoKVxyXG4gICAgICB9XHJcbiAgICB9IGNhdGNoIHtcclxuICAgICAgLy8gXHU2RTA1XHU3NDA2XHU1OTMxXHU4RDI1XHU0RTBEXHU1RjcxXHU1NENEXHU1MTk5XHU2NUU1XHU1RkQ3XHJcbiAgICB9XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTUxOTlcdTRFMDBcdTY3NjFcdTY1RTVcdTVGRDdcdUZGMUFcdTgxMzFcdTY1NEYgXHUyMTkyIFx1OEZEQlx1NzNBRlx1NUY2Mlx1N0YxM1x1NTFCMiBcdTIxOTIgXHU4RkZEXHU1MkEwXHU2NTg3XHU0RUY2IFx1MjE5MiBcdThGNkNcdTdFRDkgRFNIXHUzMDAyXHJcbiAgICogQHBhcmFtIGxldmVsIFx1N0VBN1x1NTIyQlx1MzAwMlxyXG4gICAqIEBwYXJhbSBhcmVhIFx1NTMzQVx1NTdERlx1NjgwN1x1N0I3RVx1MzAwMlxyXG4gICAqIEBwYXJhbSBtZXNzYWdlIFx1NjcyQVx1ODEzMVx1NjU0Rlx1NzY4NFx1NkI2M1x1NjU4N1x1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NTE5OVx1NTE2NVx1NzY4NFx1OTBBM1x1Njc2MVx1OEJCMFx1NUY1NVx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIHdyaXRlKGxldmVsOiBMb2dMZXZlbCwgYXJlYTogc3RyaW5nLCBtZXNzYWdlOiBzdHJpbmcpOiBMb2dFbnRyeSB7XHJcbiAgICBjb25zdCB0ZXh0ID0gcmVkYWN0KG1lc3NhZ2UpXHJcbiAgICBjb25zdCBub3cgPSBuZXcgRGF0ZSgpXHJcbiAgICBjb25zdCBwYWQgPSAobjogbnVtYmVyKTogc3RyaW5nID0+IFN0cmluZyhuKS5wYWRTdGFydCgyLCAnMCcpXHJcbiAgICBjb25zdCBkYXkgPSBgJHtub3cuZ2V0RnVsbFllYXIoKX0tJHtwYWQobm93LmdldE1vbnRoKCkgKyAxKX0tJHtwYWQobm93LmdldERhdGUoKSl9YFxyXG4gICAgY29uc3QgdGltZSA9IGAke3BhZChub3cuZ2V0SG91cnMoKSl9OiR7cGFkKG5vdy5nZXRNaW51dGVzKCkpfToke3BhZChub3cuZ2V0U2Vjb25kcygpKX1gXHJcbiAgICBjb25zdCBlbnRyeTogTG9nRW50cnkgPSB7IHQ6IG5vdy5nZXRUaW1lKCksIHRpbWUsIGxldmVsLCBhcmVhLCB0ZXh0IH1cclxuICAgIHJpbmcucHVzaChlbnRyeSlcclxuICAgIGlmIChyaW5nLmxlbmd0aCA+IFJJTkdfU0laRSkgcmluZy5zaGlmdCgpXHJcbiAgICB0cnkge1xyXG4gICAgICBhcHBlbmRGaWxlU3luYyhcclxuICAgICAgICBqb2luKGVuc3VyZURpcihkYXRhRGlyKCdsb2dzJykpLCBgbHVtYS0ke2RheX0ubG9nYCksXHJcbiAgICAgICAgYCR7ZGF5fSAke3RpbWV9IFske2xldmVsfV0gWyR7YXJlYX1dICR7dGV4dH1cXG5gLFxyXG4gICAgICAgICd1dGY4JyxcclxuICAgICAgKVxyXG4gICAgfSBjYXRjaCB7XHJcbiAgICAgIC8vIFx1NzhDMVx1NzZEOFx1NkVFMSAvIFx1Njc0M1x1OTY1MFx1NEUwRFx1OERCM1x1NjVGNlx1NTNFQVx1NzU1OVx1NTE4NVx1NUI1OFx1OTFDQ1x1NzY4NFxyXG4gICAgfVxyXG4gICAgdHJ5IHtcclxuICAgICAgY29uc3QgaG9zdCA9IG9wdGlvbnMuZHNoPy5sb2dnZXJcclxuICAgICAgY29uc3QgbGluZSA9IGBsdW1hWyR7YXJlYX1dOiAke3RleHR9YFxyXG4gICAgICBpZiAobGV2ZWwgPT09ICdlcnJvcicpIGhvc3Q/LmVycm9yPy4obGluZSlcclxuICAgICAgZWxzZSBpZiAobGV2ZWwgPT09ICd3YXJuJykgaG9zdD8ud2Fybj8uKGxpbmUpXHJcbiAgICAgIGVsc2UgaWYgKGxldmVsID09PSAnaW5mbycpIGhvc3Q/LmluZm8/LihsaW5lKVxyXG4gICAgfSBjYXRjaCB7XHJcbiAgICAgIC8vIERTSCBsb2dnZXIgXHU1RjYyXHU3MkI2XHU1M0Q4XHU0RTg2XHU0RTVGXHU0RTBEXHU1RjcxXHU1NENEXHU2NzJDXHU2M0QyXHU0RUY2XHU2NUU1XHU1RkQ3XHJcbiAgICB9XHJcbiAgICBjbGVhbnVwKClcclxuICAgIHJldHVybiBlbnRyeVxyXG4gIH1cclxuXHJcbiAgcmV0dXJuIHtcclxuICAgIGNoaWxkKGFyZWE6IHN0cmluZyk6IExvZ1Npbmsge1xyXG4gICAgICBjb25zdCBzaW5rID0ge30gYXMgTG9nU2lua1xyXG4gICAgICBmb3IgKGNvbnN0IGxldmVsIG9mIExFVkVMUykge1xyXG4gICAgICAgIHNpbmtbbGV2ZWxdID0gKC4uLmFyZ3M6IHVua25vd25bXSk6IHZvaWQgPT4ge1xyXG4gICAgICAgICAgd3JpdGUobGV2ZWwsIGFyZWEsIGFyZ3MubWFwKGZvcm1hdCkuam9pbignICcpKVxyXG4gICAgICAgIH1cclxuICAgICAgfVxyXG4gICAgICByZXR1cm4gc2lua1xyXG4gICAgfSxcclxuICAgIHJlY2VudChsaW1pdCA9IDIwMCk6IExvZ0VudHJ5W10ge1xyXG4gICAgICByZXR1cm4gcmluZy5zbGljZSgtbGltaXQpXHJcbiAgICB9LFxyXG4gICAgY2xlYXIoKTogdm9pZCB7XHJcbiAgICAgIHJpbmcubGVuZ3RoID0gMFxyXG4gICAgICB0cnkge1xyXG4gICAgICAgIHJtU3luYyhkYXRhRGlyKCdsb2dzJyksIHsgcmVjdXJzaXZlOiB0cnVlLCBmb3JjZTogdHJ1ZSB9KVxyXG4gICAgICB9IGNhdGNoIHtcclxuICAgICAgICAvLyBcdTUyMjBcdTRFMERcdTYzODlcdTVDMzFcdTc1NTlcdTc3NDBcdUZGMENcdTRFMERcdTVGNzFcdTU0Q0RcdTkxNERcdTdGNkVcdTkxQ0RcdTdGNkVcclxuICAgICAgfVxyXG4gICAgfSxcclxuICB9XHJcbn1cclxuIiwgIi8vIEx1bWEgXHUwMEI3IFx1ODEzMVx1NjU0Rlx1RkYxQXRva2VuXHUzMDAxXHU1QkM2XHU3ODAxXHUzMDAxQ29va2llIFx1NEUwRFx1OEJCOFx1NTM5Rlx1NjgzN1x1NTFGQVx1NzNCMFx1NTcyOFx1NjVFNVx1NUZEN1x1NTQ4Q1x1OTc2Mlx1Njc3Rlx1NjNBNVx1NTNFM1x1OTFDQ1x1MzAwMlxyXG5cclxuLyoqIFx1NTZGQVx1NUI5QVx1ODlDNFx1NTIxOVx1RkYxQVx1NUUzOFx1ODlDMVx1NzY4NFx1MzAwQ1x1NzcwQlx1OEQ3N1x1Njc2NVx1NUMzMVx1NjYyRlx1NUJDNlx1OTRBNVx1MzAwRFx1NzY4NFx1NTE5OVx1NkNENVx1RkYwQ1x1NEUwMFx1NUY4Qlx1NjJCOVx1NjIxMCAqKipcdTMwMDIgKi9cclxuY29uc3QgUEFUVEVSTlM6IFJlYWRvbmx5QXJyYXk8cmVhZG9ubHkgW1JlZ0V4cCwgc3RyaW5nXT4gPSBbXHJcbiAgLy8gQXV0aG9yaXphdGlvbjogQmVhcmVyIHh4eFx1RkYwOFx1ODk4MVx1NTE0OFx1NEU4RVx1NEUwQlx1OTc2Mlx1NzY4NCBrZXk9dmFsdWVcdUZGMENcdTU0MjZcdTUyMTlcdTUzRUFcdTUyNjkgXCJCZWFyZXJcIiBcdTg4QUJcdTYyQjlcdTYzODlcdUZGMDlcclxuICBbLyhBdXRob3JpemF0aW9uW1wiJ10/XFxzKls6PV1cXHMqW1wiJ10/KSg/OkJlYXJlclxccyspP1tBLVphLXowLTkuX34rLz0tXXs4LH0vZ2ksICckMSoqKiddLFxyXG4gIC8vIGtleT12YWx1ZSAvIGtleTogdmFsdWVcclxuICBbXHJcbiAgICAvKCg/OmFjY2Vzc1tfLV0/dG9rZW58dG9rZW58cGFzc3dvcmR8cGFzc3dkfHB3ZHxzZWNyZXR8YXBpW18tXT9rZXl8Y29va2llfGF1dGhvcml6YXRpb24pW1wiJ10/XFxzKls6PV1cXHMqW1wiJ10/KShbXlxcc1wiJyw7Jl17NCx9KS9naSxcclxuICAgICckMSoqKicsXHJcbiAgXSxcclxuICAvLyBCZWFyZXIgeHh4XHJcbiAgWy8oQmVhcmVyXFxzKylbQS1aYS16MC05Ll9+Ky89LV17OCx9L2csICckMSoqKiddLFxyXG4gIC8vIHNrLSBcdTVGMDBcdTU5MzRcdTc2ODRcdTVCQzZcdTk0QTVcclxuICBbL1xcYnNrLVtBLVphLXowLTlfLV17MTYsfVxcYi9nLCAnc2stKioqJ10sXHJcbiAgLy8gVVJMIFx1NjdFNVx1OEJFMlx1NTNDMlx1NjU3MFx1OTFDQ1x1NzY4NCB0b2tlblxyXG4gIFsvKFs/Jl0oPzp0b2tlbnxhY2Nlc3NfdG9rZW58a2V5KT0pW14mXFxzXSsvZ2ksICckMSoqKiddLFxyXG5dXHJcblxyXG4vKiogXHU4RkQwXHU4ODRDXHU2NUY2XHU3NjdCXHU4QkIwXHU3Njg0XHU2NTRGXHU2MTFGXHU1MDNDXHVGRjA4XHU2QkQ0XHU1OTgyXHU1RjUzXHU1MjREIE9uZUJvdCB0b2tlblx1RkYwOVx1RkYxQVx1NTFGQVx1NzNCMFx1NUMzMVx1NjU3NFx1NkJCNVx1NjZGRlx1NjM2Mlx1MzAwMiAqL1xyXG5jb25zdCBrbm93biA9IG5ldyBTZXQ8c3RyaW5nPigpXHJcblxyXG4vKipcclxuICogXHU3NjdCXHU4QkIwXHU0RTAwXHU0RTJBXHU2NTRGXHU2MTFGXHU1MDNDXHVGRjBDXHU0RTRCXHU1NDBFXHU2MjQwXHU2NzA5XHU2NUU1XHU1RkQ3IC8gXHU2M0E1XHU1M0UzXHU2NTg3XHU2NzJDXHU5MUNDXHU1MUZBXHU3M0IwXHU1QjgzXHU5MEZEXHU0RjFBXHU4OEFCXHU2MkI5XHU2Mzg5XHUzMDAyXHJcbiAqIEBwYXJhbSB2YWx1ZSBcdTY1NEZcdTYxMUZcdTUwM0NcdUZGMUJcdTc3RURcdTRFOEUgNiBcdTVCNTdcdTdCMjZcdTc2ODRcdTRFMERcdTc2N0JcdThCQjBcdUZGMDhcdTU5MkFcdTVCQjlcdTY2MTNcdThCRUZcdTRGMjRcdTZCNjNcdTVFMzhcdTY1ODdcdTY3MkNcdUZGMDlcdTMwMDJcclxuICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gcmVnaXN0ZXJTZWNyZXQodmFsdWU6IHVua25vd24pOiB2b2lkIHtcclxuICBjb25zdCB0ZXh0ID0gU3RyaW5nKHZhbHVlID8/ICcnKVxyXG4gIGlmICh0ZXh0Lmxlbmd0aCA+PSA2KSBrbm93bi5hZGQodGV4dClcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NjI4QVx1NEUwMFx1NkJCNVx1NjU4N1x1NjcyQ1x1OTFDQ1x1NURGMlx1NzdFNVx1NzY4NFx1NjU0Rlx1NjExRlx1NTAzQ1x1MzAwMVx1NUUzOFx1ODlDMVx1NUJDNlx1OTRBNVx1NTE5OVx1NkNENVx1NTE2OFx1OTBFOFx1NjZGRlx1NjM2Mlx1NjIxMCAqKipcdTMwMDJcclxuICogQHBhcmFtIHRleHQgXHU1MzlGXHU1OUNCXHU2NTg3XHU2NzJDXHVGRjA4XHU0RUZCXHU2MTBGXHU3QzdCXHU1NzhCXHVGRjBDXHU1MTg1XHU5MEU4XHU4RjZDXHU1QjU3XHU3QjI2XHU0RTMyXHVGRjA5XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1ODEzMVx1NjU0Rlx1NTQwRVx1NzY4NFx1NjU4N1x1NjcyQ1x1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIHJlZGFjdCh0ZXh0OiB1bmtub3duKTogc3RyaW5nIHtcclxuICBsZXQgb3V0ID0gU3RyaW5nKHRleHQgPz8gJycpXHJcbiAgZm9yIChjb25zdCB2YWx1ZSBvZiBrbm93bikge1xyXG4gICAgaWYgKHZhbHVlICYmIG91dC5pbmNsdWRlcyh2YWx1ZSkpIG91dCA9IG91dC5zcGxpdCh2YWx1ZSkuam9pbignKioqJylcclxuICB9XHJcbiAgZm9yIChjb25zdCBbcmUsIHJlcF0gb2YgUEFUVEVSTlMpIG91dCA9IG91dC5yZXBsYWNlKHJlLCByZXApXHJcbiAgcmV0dXJuIG91dFxyXG59XHJcbiIsICIvLyBMdW1hIFx1MDBCNyBcdTYzQTdcdTUyMzZcdTk3NjJcdUZGMUFcdTkxNERcdTdGNkVcdTMwMDFTbm93THVtYSBcdThGREJcdTdBMEJcdTRFMEVcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTYzQTVcdTUxNjVcdTMwMDFcdTk3NjJcdTY3N0ZcdTcyQjZcdTYwMDFcdTMwMDJcbi8vXG4vLyBcdTI2QTAgUVEgXHU3RjUxXHU1MTczXHVGRjA4T25lQm90XHVGRjA5XHU3Njg0XHU4RkRFXHU2M0E1XHU5MDNCXHU4RjkxXHU1REYyXHU3OUZCXHU5NjY0XHVGRjBDXHU3QjQ5XHU3NzQwXHU5MUNEXHU1MTk5XHVGRjFBXHU4RkQ5XHU5MUNDXHU0RTBEXHU2MzAxXHU2NzA5XHU0RUZCXHU0RjU1XHU4RkRFXHU2M0E1XHU3MkI2XHU2MDAxXHVGRjBDXG4vLyAgIFx1NTNFQVx1NEZERFx1NzU1OVx1MzAwQ1x1OEJGQiBTbm93THVtYSBcdTkxNERcdTdGNkVcdTkxQ0NcdTc2ODRcdTU3MzBcdTU3NDBcdTMwMERcdThGRDlcdTRFMDBcdTRFMkFcdTgwRkRcdTUyOUJcdUZGMDhcdTc1MjhcdTY3NjVcdTUyMjRcdTY1QURcdTVCODNcdTY3MDlcdTZDQTFcdTY3MDlcdTU3MjhcdThERDFcdTMwMDFcdTdBRUZcdTUzRTNcdTU3MjhcdTU0RUFcdUZGMDlcdTMwMDJcbi8vIFx1NTIwNlx1NUM0Mlx1RkYxQVx1OEZEOVx1OTFDQ1x1NTNFQVx1OEJBNFx1MzAwQ1x1OTE0RFx1N0Y2RSArIFNub3dMdW1hIFx1N0JBMVx1NzQwNlx1NTY2OCArIFx1ODQzRFx1NzZEOFx1MzAwRFx1RkYwQ1x1NEUwRFx1OEJBNCBIVFRQXHVGRjA4cmVxL3JlcyBcdTU3MjggaG9zdC9yb3V0ZXMudHNcdUZGMDlcdTMwMDFcbi8vIFx1NEUwRFx1OEJBNFx1OTc2Mlx1Njc3RiBVSVx1RkYwQ1x1NjI0MFx1NEVFNVx1ODBGRFx1ODEzMVx1NzlCQiB3ZWJTZXJ2ZXIgXHU1MzU1XHU3MkVDXHU2RDRCXHU4QkQ1XHUzMDAyXG5cbmltcG9ydCB7IHNwYXduIH0gZnJvbSAnbm9kZTpjaGlsZF9wcm9jZXNzJ1xuaW1wb3J0IHsgcm1TeW5jIH0gZnJvbSAnbm9kZTpmcydcblxuaW1wb3J0IHsgbG9hZENvbmZpZywgbWVyZ2VDb25maWcsIHNhdmVDb25maWcgfSBmcm9tICcuLi9jb3JlL2NvbmZpZy5qcydcbmltcG9ydCB0eXBlIHsgTHVtYUNvbmZpZyB9IGZyb20gJy4uL2NvcmUvY29uZmlnLmpzJ1xuaW1wb3J0IHR5cGUgeyBMb2dnZXIsIExvZ0VudHJ5IH0gZnJvbSAnLi4vY29yZS9sb2dnZXIuanMnXG5pbXBvcnQgeyByZWdpc3RlclNlY3JldCB9IGZyb20gJy4uL2NvcmUvcmVkYWN0LmpzJ1xuaW1wb3J0IHsgY29uZmlnRmlsZSwgZGF0YURpciwgZW5zdXJlRGlyIH0gZnJvbSAnLi4vY29yZS9zdG9yZS5qcydcbmltcG9ydCB7IGNhbGxBY3Rpb24sIGZhaWxUZXh0IH0gZnJvbSAnLi4vb25lYm90L2FjdGlvbi5qcydcbmltcG9ydCB7IGRldGVjdEluc3RhbGwsIERPV05MT0FEX1BBR0UsIHJlYWRPbmVCb3RFbmRwb2ludCB9IGZyb20gJy4uL29uZWJvdC9zbm93bHVtYS9kZXRlY3QuanMnXG5pbXBvcnQgdHlwZSB7IERldGVjdGVkRW5kcG9pbnQsIEluc3RhbGxJbmZvIH0gZnJvbSAnLi4vb25lYm90L3Nub3dsdW1hL2RldGVjdC5qcydcbmltcG9ydCB7IGNyZWF0ZVNub3dMdW1hTWFuYWdlciwgZGVzY3JpYmVQcm9jZXNzTGlzdEVycm9yIH0gZnJvbSAnLi4vb25lYm90L3Nub3dsdW1hL21hbmFnZXIuanMnXG5pbXBvcnQgdHlwZSB7IEF0dGFjaFJlc3VsdCwgU25vd0x1bWFNYW5hZ2VyIH0gZnJvbSAnLi4vb25lYm90L3Nub3dsdW1hL21hbmFnZXIuanMnXG5pbXBvcnQgdHlwZSB7IFNub3dMdW1hUHJvY2VzcyB9IGZyb20gJy4uL29uZWJvdC9zbm93bHVtYS93ZWJ1aS5qcydcblxuLyoqIFx1OTc2Mlx1Njc3RiAvc3RhdHVzIFx1OEZENFx1NTZERVx1NzY4NFx1NUI4Q1x1NjU3NFx1NUZFQlx1NzE2N1x1RkYwOFx1NTI0RFx1N0FFRiBzcmMvY2xpZW50L2FwaS50cyBcdTc2ODQgU3RhdHVzUGF5bG9hZCBcdTRFMEVcdTZCNjRcdTVCRjlcdTVFOTRcdUZGMDlcdTMwMDIgKi9cbmV4cG9ydCBpbnRlcmZhY2UgUGFuZWxTdGF0dXMge1xuICBvazogdHJ1ZVxuICBib3RRUTogc3RyaW5nXG4gIC8qKiBcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTc2ODRcdTY2MzVcdTc5RjBcdUZGMDhcdTRFQ0VcdThGREJcdTdBMEJcdTUyMTdcdTg4NjhcdTkxQ0NcdThCQTRcdTUyMzBcdTc2ODRcdUZGMUJcdThGRDhcdTZDQTFcdThCQTRcdTUyMzBcdTVDMzFcdTY2MkZcdTdBN0FcdTRFMzJcdUZGMDlcdTMwMDIgKi9cbiAgYm90Tmlja25hbWU6IHN0cmluZ1xuICBzbm93bHVtYToge1xuICAgIGRpcjogc3RyaW5nXG4gICAgaW5zdGFsbGVkOiBib29sZWFuXG4gICAgcmVhc29uOiBzdHJpbmdcbiAgICB2ZXJzaW9uOiBzdHJpbmdcbiAgICAvKiogU25vd0x1bWEgXHU5MTREXHU3RjZFXHU5MUNDXHU4QkZCXHU1MjMwXHU3Njg0IE9uZUJvdCBcdTU3MzBcdTU3NDBcdUZGMDhcdThCQ0FcdTY1QURcdTc1MjhcdUZGMUFcdTdBRUZcdTUzRTNcdTkxNERcdTU3MjhcdTU0RUFcdUZGMDlcdTMwMDIgKi9cbiAgICBlbmRwb2ludEZvdW5kOiBib29sZWFuXG4gICAgaHR0cFVybDogc3RyaW5nXG4gICAgd3NVcmw6IHN0cmluZ1xuICAgIC8qKiBcdTczQjBcdTU3MjhcdTY3MDlcdTZDQTFcdTY3MDlcdTU3MjhcdThGRDBcdTg4NENcdUZGMDhcdTYzQTdcdTUyMzZcdTUzRjBcdTgwRkRcdTU2REVcdThCRERcdUZGMENcdTYyMTZcdTdBRUZcdTUzRTNcdTU3MjhcdTc2RDFcdTU0MkNcdUZGMENcdTYyMTZcdTYzRDJcdTRFRjZcdTU0MkZcdTUyQThcdTc2ODRcdThGREJcdTdBMEJcdThGRDhcdTZEM0JcdTc3NDBcdUZGMDlcdTMwMDIgKi9cbiAgICBydW5uaW5nOiBib29sZWFuXG4gICAgLyoqIFx1OTc2Mlx1Njc3Rlx1NTIxQVx1NzBCOVx1NEU4Nlx1MzAwQ1x1NTQyRlx1NTJBOFx1MzAwRFx1RkYwQ1x1OEZEOFx1NTcyOFx1N0I0OVx1N0VEM1x1Njc5Q1x1MzAwMiAqL1xuICAgIHN0YXJ0aW5nOiBib29sZWFuXG4gICAgLyoqIFx1NkJDRlx1NkIyMVx1NTQyRlx1NTJBOCBEU0ggXHU2NUY2XHU4MUVBXHU1MkE4XHU1NDJGXHU1MkE4XHVGRjA4XHU5NzYyXHU2NzdGXHU1RjAwXHU1MTczXHVGRjA5XHUzMDAyICovXG4gICAgYXV0b1N0YXJ0OiBib29sZWFuXG4gICAgLyoqIFx1NjYyRlx1NEUwRFx1NjYyRlx1NjNEMlx1NEVGNlx1ODFFQVx1NURGMVx1NTQyRlx1NTJBOFx1NzY4NFx1OEZEOVx1NEUyQVx1OEZEQlx1N0EwQlx1MzAwMiAqL1xuICAgIG93bnM6IGJvb2xlYW5cbiAgICAvKiogXHU2M0E3XHU1MjM2XHU1M0YwXHVGRjA4V2ViVUlcdUZGMDlcdThGRDlcdTRFMDBcdTRGQTdcdUZGMUFcdTk3NjJcdTY3N0ZcdTg5ODFcdTc1MjhcdTVCODNcdTUyMjRcdTY1QURcdTMwMENcdTgwRkRcdTRFMERcdTgwRkRcdTYzQTVcdTUxNjVcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTMwMERcdTMwMDIgKi9cbiAgICB3ZWJ1aToge1xuICAgICAgLyoqIFx1NjNBN1x1NTIzNlx1NTNGMFx1NTczMFx1NTc0MFx1MzAwMiAqL1xuICAgICAgdXJsOiBzdHJpbmdcbiAgICAgIC8qKiBcdTYzRDJcdTRFRjZcdTY3MDBcdThGRDFcdTRFMDBcdTZCMjFcdTVERjJcdTc3RTVcdTc2ODRcdTc2N0JcdTVGNTVcdTdFRDNcdThCQkFcdUZGMDhcdTRFMERcdTUxOERcdTc1MjhcdThGNkVcdThCRTJcdTg5RTZcdTUzRDFcdTc2N0JcdTVGNTVcdUZGMDlcdTMwMDIgKi9cbiAgICAgIGxvZ2dlZEluOiBib29sZWFuXG4gICAgICAvKiogXHU3NjdCXHU1RjU1XHU0RTBEXHU0RTBBXHU2NUY2XHU3Njg0XHU0RTAwXHU1M0U1XHU0RUJBXHU4QkREXHUzMDAyICovXG4gICAgICBtZXNzYWdlOiBzdHJpbmdcbiAgICAgIC8qKiBcdTc2N0JcdTVGNTVcdTcyQjZcdTYwMDFcdTUyMDZcdTdDN0JcdUZGMUF1bmtub3duIC8gdW5hdXRob3JpemVkIC8gbXVzdC1jaGFuZ2UgLyBsb2NrZWQgLyBzdGFsZSBcdTdCNDlcdTMwMDIgKi9cbiAgICAgIGNvZGU6IHN0cmluZ1xuICAgICAgLyoqIFx1NUJDNlx1NzgwMVx1NjYyRlx1NjNEMlx1NEVGNlx1ODFFQVx1NTJBOFx1NzUxRlx1NjIxMFx1NzY4NFx1RkYwOFx1OTc2Mlx1Njc3Rlx1NTNFRlx1NEVFNVx1NjYzRVx1NzkzQVx1RkYwOVx1MzAwMiAqL1xuICAgICAgcGFzc3dvcmRBdXRvOiBib29sZWFuXG4gICAgfVxuICAgIC8qKiBcdTY3MDBcdThGRDFcdTRFMDBcdTZCMjFcdTMwMENcdTYzQTVcdTUxNjVcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTMwMERcdTc2ODRcdTdFRDNcdThCQkFcdTMwMDIgKi9cbiAgICBhdHRhY2g6IEF0dGFjaFJlc3VsdFxuICB9XG4gIGNvbmZpZ0ZpbGU6IHN0cmluZ1xuICBkb3dubG9hZFBhZ2U6IHN0cmluZ1xuICBsb2dzOiBMb2dFbnRyeVtdXG59XG5cbi8qKiBcdTYzQTdcdTUyMzZcdTk3NjJcdTVCRjlcdTU5MTZcdTY2QjRcdTk3MzJcdTc2ODRcdTUyQThcdTRGNUNcdUZGMUFcdThERUZcdTc1MzFcdTVDNDJcdTkwMTBcdTRFMkFcdThGNkNcdTUzRDFcdUZGMENcdTgxRUFcdThFQUJcdTRFMERcdTUwNUFcdTRFMUFcdTUyQTFcdTUyMjRcdTY1QURcdTMwMDIgKi9cbmV4cG9ydCBpbnRlcmZhY2UgTHVtYUNvbnRyb2wge1xuICAvKiogXHU2M0QyXHU0RUY2XHU4OEM1XHU4RjdEXHU2NUY2XHU4QzAzXHU3NTI4XHVGRjFBXHU1MkZFXHU0RTg2XHUzMDBDXHU4MUVBXHU1MkE4XHU1NDJGXHU1MkE4XHUzMDBEXHU1QzMxXHU2MjhBIFNub3dMdW1hIFx1NjJDOVx1OEQ3N1x1Njc2NVx1RkYxQnJlc29sdmUgXHU2NUY2XHU4MUVBXHU1MkE4XHU1NDJGXHU1MkE4IC8gXHU4MUVBXHU1MkE4XHU2M0E1XHU1MTY1XHU1REYyXHU1QzNEXHU1MjlCXHU1MDVBXHU4RkM3XHUzMDAyICovXG4gIHN0YXJ0KCk6IFByb21pc2U8dm9pZD5cbiAgLyoqIFx1NjNEMlx1NEVGNlx1NTM3OFx1OEY3RFx1NjVGNlx1OEMwM1x1NzUyOFx1RkYxQVx1NTA1Q1x1NjM4OVx1ODFFQVx1NURGMVx1NTQyRlx1NTJBOFx1NzY4NCBTbm93THVtYVx1MzAwMiAqL1xuICBzdG9wKCk6IHZvaWRcbiAgLyoqIFx1NjJGQ1x1NEUwMFx1NEVGRFx1OTc2Mlx1Njc3Rlx1ODk4MVx1NzY4NFx1NUI4Q1x1NjU3NFx1NzJCNlx1NjAwMVx1MzAwMiAqL1xuICBzdGF0dXMoKTogUGFuZWxTdGF0dXNcbiAgLyoqIFx1OEJGQlx1NUY1M1x1NTI0RFx1OTE0RFx1N0Y2RVx1RkYwOFx1OTc2Mlx1Njc3RiBHRVQgL2NvbmZpZ1x1RkYwOVx1MzAwMiAqL1xuICBjb25maWcoKTogeyBvazogdHJ1ZTsgY29uZmlnOiBMdW1hQ29uZmlnOyBjb25maWdGaWxlOiBzdHJpbmcgfVxuICAvKiogXHU1NDA4XHU1RTc2XHU1RTc2XHU0RkREXHU1QjU4XHU5NzYyXHU2NzdGXHU2M0QwXHU0RUE0XHU3Njg0XHU5MTREXHU3RjZFXHVGRjA4XHU5NzYyXHU2NzdGIFBPU1QgL2NvbmZpZ1x1RkYwOVx1MzAwMiAqL1xuICBzYXZlKHBhdGNoOiB1bmtub3duKTogeyBvazogdHJ1ZTsgY29uZmlnOiBMdW1hQ29uZmlnOyBzdGF0dXM6IFBhbmVsU3RhdHVzIH1cbiAgLyoqIFx1NTNENlx1NjcwMFx1OEZEMVx1NjVFNVx1NUZEN1x1RkYwOFx1OTc2Mlx1Njc3RiBHRVQgL2xvZ3NcdUZGMDlcdTMwMDIgKi9cbiAgbG9ncyhsaW1pdD86IG51bWJlcik6IHsgb2s6IHRydWU7IGxvZ3M6IExvZ0VudHJ5W10gfVxuICAvKiogXHU1NzI4XHU3Q0ZCXHU3RURGXHU2NTg3XHU0RUY2XHU3QkExXHU3NDA2XHU1NjY4XHU5MUNDXHU2MjUzXHU1RjAwXHU2NUU1XHU1RkQ3XHU2NTg3XHU0RUY2XHU1OTM5XHVGRjA4XHU5NzYyXHU2NzdGXHUzMDBDXHU2MjUzXHU1RjAwXHU2NUU1XHU1RkQ3XHU2NTg3XHU0RUY2XHU1OTM5XHUzMDBEXHU2MzA5XHU5NEFFXHVGRjA5XHUzMDAyICovXG4gIG9wZW5Mb2dzRGlyKCk6IFByb21pc2U8eyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nIH0+XG4gIC8qKiBcdTZFMDVcdTdBN0FcdTYzRDJcdTRFRjZcdTY1NzBcdTYzNkVcdUZGMDhcdTkxNERcdTdGNkUgKyBcdTY1RTVcdTVGRDcgKyBcdTRGMUFcdThCRERcdTdGMTNcdTVCNThcdUZGMDlcdUZGMENcdTk3NjJcdTY3N0ZcdTMwMENcdThDMDNcdThCRDVcdTMwMERcdTYzMDlcdTk0QUVcdTc1MjhcdTMwMDIgKi9cbiAgcmVzZXQoKTogeyBvazogdHJ1ZTsgY29uZmlnOiBMdW1hQ29uZmlnOyBzdGF0dXM6IFBhbmVsU3RhdHVzIH1cbiAgLyoqIFx1NjgyMVx1OUE4Q1x1NjdEMFx1NEUyQVx1NzZFRVx1NUY1NVx1NjYyRlx1NEUwRFx1NjYyRlx1ODBGRFx1NzUyOFx1NzY4NCBTbm93THVtYVx1RkYwOFx1OTc2Mlx1Njc3Rlx1OEY5M1x1NTE2NVx1Njg0Nlx1OEZCOVx1NEUwQVx1NzY4NFx1NTM3M1x1NjVGNlx1NjhDMFx1NjdFNVx1RkYwQ1x1NEUwRFx1NTJBOFx1NURGMlx1NEZERFx1NUI1OFx1NzY4NFx1OTE0RFx1N0Y2RVx1RkYwOVx1MzAwMiAqL1xuICBjaGVja0RpcihkaXI6IHN0cmluZyk6IHsgb2s6IHRydWU7IGluc3RhbGxlZDogYm9vbGVhbjsgcmVhc29uOiBzdHJpbmc7IHZlcnNpb246IHN0cmluZyB9XG4gIC8qKiBcdTU0MkZcdTUyQTggU25vd0x1bWFcdUZGMDhcdTk3NjJcdTY3N0ZcdTMwMENcdTU0MkZcdTUyQTggU25vd0x1bWFcdTMwMERcdTYzMDlcdTk0QUVcdUZGMDlcdTMwMDIgKi9cbiAgc25vd2x1bWFTdGFydCgpOiBQcm9taXNlPHsgb2s6IGJvb2xlYW47IG1lc3NhZ2U6IHN0cmluZyB9PlxuICAvKiogXHU1M0VBXHU3RUQ5XHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU2Q0U4XHU1MTY1IGhvb2tcdUZGMDhcdTk3NjJcdTY3N0ZcdTMwMENcdTYzQTVcdTUxNjVcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTMwMERcdTYzMDlcdTk0QUVcdUZGMDlcdTMwMDJcdTRGMjAgcGlkIFx1NjVGNlx1NTNFQVx1NkNFOFx1NTE2NVx1OEZEOVx1NEUwMFx1NEUyQVx1OEZEQlx1N0EwQlx1MzAwMiAqL1xuICBzbm93bHVtYUF0dGFjaChwaWQ/OiBudW1iZXIpOiBQcm9taXNlPHsgb2s6IGJvb2xlYW47IG1lc3NhZ2U6IHN0cmluZyB9PlxuICAvKiogXHU2NEE0XHU5NTAwXHU2Q0U4XHU1MTY1XHUzMDAyICovXG4gIHNub3dsdW1hVW5sb2FkKHBpZD86IG51bWJlcik6IFByb21pc2U8eyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nIH0+XG4gIC8qKiBcdThCRkIgUVEgXHU4RkRCXHU3QTBCXHU1MjE3XHU4ODY4XHVGRjA4XHU5NzYyXHU2NzdGXHUzMDBDXHU3NzBCXHU3NzBCXHU2NzA5XHU1NEVBXHU0RTlCIFFRIFx1OEZEQlx1N0EwQlx1MzAwRFx1RkYwOVx1MzAwMiAqL1xuICBzbm93bHVtYVByb2Nlc3NlcygpOiBQcm9taXNlPHsgb2s6IGJvb2xlYW47IG1lc3NhZ2U/OiBzdHJpbmc7IGxpc3Q6IFNub3dMdW1hUHJvY2Vzc1tdIH0+XG4gIC8qKiBcdThCQTlcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTdFRDlcdTdCQTFcdTc0MDZcdTU0NThcdTUzRDFcdTRFMDBcdTY3NjFcdTgxRUFcdTZENEJcdTZEODhcdTYwNkZcdUZGMDhcdTU0MTFcdTVCRkNcdTdCMkMgNSBcdTZCNjVcdUZGMDlcdTMwMDIgKi9cbiAgc25vd2x1bWFUZXN0U2VuZCgpOiBQcm9taXNlPHsgb2s6IGJvb2xlYW47IG1lc3NhZ2U6IHN0cmluZyB9PlxuICAvKiogXHU5MUNEXHU3RjZFIFNub3dMdW1hIFx1NjNBN1x1NTIzNlx1NTNGMFx1NUJDNlx1NzgwMVx1RkYwOFx1NEU0Qlx1NTI0RFx1NjI0Qlx1NTJBOFx1OEJCRVx1OEZDN1x1NUJDNlx1NzgwMVx1MzAwMVx1NjNEMlx1NEVGNlx1NzY3Qlx1NEUwRFx1NEUwQVx1NjVGNlx1NzUyOFx1RkYwOVx1MzAwMiAqL1xuICBzbm93bHVtYVJlc2V0UGFzc3dvcmQoKTogUHJvbWlzZTx7IG9rOiBib29sZWFuOyBtZXNzYWdlOiBzdHJpbmcgfT5cbiAgLyoqIFx1NzNCMFx1NTcyOFx1NUI1OFx1NzY4NFx1NjNBN1x1NTIzNlx1NTNGMFx1NUJDNlx1NzgwMVx1RkYwOFx1OTc2Mlx1Njc3Rlx1MzAwQ1x1NjYzRVx1NzkzQVx1NUJDNlx1NzgwMVx1MzAwRFx1RkYwQ1x1NTNFQVx1NTcyOFx1NjcyQ1x1NjczQVx1OTc2Mlx1Njc3Rlx1OTFDQ1x1NzcwQlx1RkYwOVx1MzAwMiAqL1xuICBzbm93bHVtYVBhc3N3b3JkKCk6IHsgb2s6IHRydWU7IHBhc3N3b3JkOiBzdHJpbmc7IGF1dG86IGJvb2xlYW4gfVxuICAvKiogXHU3M0IwXHU4QkZCIE9uZUJvdCBcdTdGNTFcdTUxNzNcdTU3MzBcdTU3NDBcdUZGMDhcdTU2REVcdTg4NjVcdTZCQ0ZcdTZCMjFcdTkwRkRcdTUzRDZcdTY3MDBcdTY1QjBcdTkxNERcdTdGNkVcdUZGMENcdTY1MzlcdTdBRUZcdTUzRTNcdTU0MEVcdTRFMEJcdTRFMDBcdThGNkVcdTgxRUFcdTUyQThcdTc1MUZcdTY1NDhcdUZGMDlcdTMwMDIgKi9cbiAgZW5kcG9pbnQoKTogRGV0ZWN0ZWRFbmRwb2ludFxufVxuXG4vKiogXHU4MUVBXHU1MkE4XHU2M0E1XHU1MTY1XHU3Njg0XHU5MUNEXHU4QkQ1XHU3QTk3XHU1M0UzXHU0RTBFXHU5NUY0XHU5Njk0XHVGRjA4XHU2QkVCXHU3OUQyXHVGRjA5XHVGRjFBUVEgXHU3NjdCXHU1RjU1XHU2MTYyXHU2NUY2XHU1OTFBXHU3QjQ5XHU0RTAwXHU0RjFBXHU1MTNGXHVGRjBDXHU4RDg1XHU2NUY2XHU1QzMxXHU2NTNFXHU1RjAzXHUzMDAyICovXG5jb25zdCBBVVRPX0FUVEFDSF9XSU5ET1cgPSA2MDAwMFxuY29uc3QgQVVUT19BVFRBQ0hfSU5URVJWQUwgPSAxMDAwMFxuXG4vKiogXHU2QkNGXHU0RTJBXHU1QjU3XHU2QkI1XHU1NzI4XHU2NUU1XHU1RkQ3XHU5MUNDXHU3Njg0XHU1QzU1XHU3OTNBXHU1NDBEXHVGRjFBXHU5NTJFXHU2NjJGXHU2MkNEXHU1RTczXHU1NDBFXHU3Njg0XHU4REVGXHU1Rjg0XHVGRjBDXHU1MDNDXHU2NjJGXHU3RUQ5XHU0RTNCXHU0RUJBXHU3NzBCXHU3Njg0XHU1NDBEXHU1QjU3XHUzMDAyICovXG5jb25zdCBDT05GSUdfTEFCRUxTOiBSZWNvcmQ8c3RyaW5nLCBzdHJpbmc+ID0ge1xuICBib3RRUTogJ1x1NTJBOVx1NjI0QiBRUSBcdTUzRjcnLFxuICB1c2VyUVE6ICdcdTdCQTFcdTc0MDZcdTU0NTggUVEgXHU1M0Y3JyxcbiAgYXV0b0F0dGFjaDogJ1x1ODFFQVx1NTJBOFx1NjNBNVx1NTE2NScsXG4gICdzbm93bHVtYS5kaXInOiAnU25vd0x1bWEgXHU3NkVFXHU1RjU1JyxcbiAgJ3Nub3dsdW1hLmF1dG9TdGFydCc6ICdcdTgxRUFcdTUyQThcdTU0MkZcdTUyQTgnLFxuICAnc25vd2x1bWEud2VidWlQb3J0JzogJ1x1NjNBN1x1NTIzNlx1NTNGMFx1N0FFRlx1NTNFMycsXG4gICdzbm93bHVtYS53ZWJ1aVBhc3N3b3JkJzogJ1x1NjNBN1x1NTIzNlx1NTNGMFx1NUJDNlx1NzgwMScsXG4gICdzbm93bHVtYS5wYXNzd29yZEF1dG8nOiAnXHU1QkM2XHU3ODAxXHU4MUVBXHU1MkE4XHU3NTFGXHU2MjEwXHU2ODA3XHU4QkIwJyxcbn1cblxuLyoqIFx1OTE0RFx1N0Y2RVx1NTAzQ1x1NTcyOFx1NjVFNVx1NUZEN1x1OTFDQ1x1NzY4NFx1NUY2Mlx1NjAwMVx1RkYwOFx1NTM5Rlx1NTlDQlx1N0M3Qlx1NTc4Qlx1NTM3M1x1NTNFRlx1RkYwQ1x1NkJENFx1OEY4M1x1NzUyOFx1NEUyNVx1NjgzQ1x1NzZGOFx1N0I0OVx1RkYwOVx1MzAwMiAqL1xudHlwZSBDb25maWdWYWx1ZSA9IHN0cmluZyB8IG51bWJlciB8IGJvb2xlYW5cblxuLyoqXG4gKiBcdTYyOEFcdTkxNERcdTdGNkVcdTYyQ0RcdTVFNzNcdTYyMTBcdTMwMENcdTVCNTdcdTZCQjVcdThERUZcdTVGODQgXHUyMTkyIFx1NTAzQ1x1MzAwRFx1RkYwQ1x1NjVCOVx1NEZCRlx1OTAxMFx1OTg3OVx1NkJENFx1OEY4M1x1MzAwMlxuICogQHBhcmFtIGNmZyBcdTVCOENcdTY1NzRcdTkxNERcdTdGNkVcdTMwMDJcbiAqIEByZXR1cm5zIFx1NUI1N1x1NkJCNVx1OERFRlx1NUY4NFx1NEUwRVx1NUJGOVx1NUU5NFx1NzY4NFx1NTM5Rlx1NTlDQlx1NTAzQ1x1MzAwMlxuICovXG5mdW5jdGlvbiBmbGF0dGVuQ29uZmlnKGNmZzogTHVtYUNvbmZpZyk6IEFycmF5PFtzdHJpbmcsIENvbmZpZ1ZhbHVlXT4ge1xuICByZXR1cm4gW1xuICAgIFsnYm90UVEnLCBjZmcuYm90UVFdLFxuICAgIFsndXNlclFRJywgY2ZnLnVzZXJRUV0sXG4gICAgWydhdXRvQXR0YWNoJywgY2ZnLmF1dG9BdHRhY2hdLFxuICAgIFsnc25vd2x1bWEuZGlyJywgY2ZnLnNub3dsdW1hLmRpcl0sXG4gICAgWydzbm93bHVtYS5hdXRvU3RhcnQnLCBjZmcuc25vd2x1bWEuYXV0b1N0YXJ0XSxcbiAgICBbJ3Nub3dsdW1hLndlYnVpUG9ydCcsIGNmZy5zbm93bHVtYS53ZWJ1aVBvcnRdLFxuICAgIFsnc25vd2x1bWEud2VidWlQYXNzd29yZCcsIGNmZy5zbm93bHVtYS53ZWJ1aVBhc3N3b3JkXSxcbiAgICBbJ3Nub3dsdW1hLnBhc3N3b3JkQXV0bycsIGNmZy5zbm93bHVtYS5wYXNzd29yZEF1dG9dLFxuICBdXG59XG5cbi8qKlxuICogXHU2MjhBXHU5MTREXHU3RjZFXHU1MDNDXHU4RjZDXHU2MjEwXHU2NUU1XHU1RkQ3XHU5MUNDXHU1OTdEXHU4QkZCXHU3Njg0XHU2NTg3XHU2NzJDXHVGRjFBXHU3QTdBXHU0RTMyXHU2NjNFXHU3OTNBIChcdTdBN0EpXHVGRjBDXHU1QjU3XHU3QjI2XHU0RTMyXHU1RTI2XHU1RjE1XHU1M0Y3XHUzMDAyXG4gKiBAcGFyYW0gdmFsdWUgXHU5MTREXHU3RjZFXHU1MDNDXHUzMDAyXG4gKiBAcmV0dXJucyBcdTVDNTVcdTc5M0FcdTY1ODdcdTY3MkNcdTMwMDJcbiAqL1xuZnVuY3Rpb24gZm9ybWF0Q29uZmlnVmFsdWUodmFsdWU6IENvbmZpZ1ZhbHVlIHwgdW5kZWZpbmVkKTogc3RyaW5nIHtcbiAgaWYgKHZhbHVlID09PSB1bmRlZmluZWQpIHJldHVybiAnKFx1NjVFMCknXG4gIGlmICh0eXBlb2YgdmFsdWUgPT09ICdzdHJpbmcnKSByZXR1cm4gdmFsdWUgPyBKU09OLnN0cmluZ2lmeSh2YWx1ZSkgOiAnKFx1N0E3QSknXG4gIHJldHVybiBTdHJpbmcodmFsdWUpXG59XG5cbi8qKlxuICogXHU3NTFGXHU2MjEwXHU5MTREXHU3RjZFXHU1M0Q4XHU2NkY0XHU4QkY0XHU2NjBFXHVGRjFBXHU1M0VBXHU1MjE3XHU1MUZBXHU1MjREXHU1NDBFXHU0RTBEXHU1NDBDXHU3Njg0XHU1QjU3XHU2QkI1XHVGRjBDXHU1RTc2XHU1RTI2XHU0RTBBXHU2NUU3XHU1MDNDXHU1NDhDXHU2NUIwXHU1MDNDXHUzMDAyXG4gKiBcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQzZcdTc4MDFcdTRFMERcdTYyNTNcdTUzNzBcdTY2MEVcdTY1ODdcdUZGMDhcdTY1QjBcdTY1RTdcdTUwM0NcdTkwRkRcdTRFMERcdTUxRkFcdTczQjBcdUZGMDlcdUZGMENcdTUzRUFcdThCRjRcdTVCODNcdTY3MDlcdTZDQTFcdTY3MDlcdTg4QUJcdTY1MzlcdTUyQThcdTMwMDJcbiAqIEBwYXJhbSBiZWZvcmUgXHU0RkREXHU1QjU4XHU1MjREXHU3Njg0XHU5MTREXHU3RjZFXHUzMDAyXG4gKiBAcGFyYW0gYWZ0ZXIgXHU0RkREXHU1QjU4XHU1NDBFXHU3Njg0XHU5MTREXHU3RjZFXHUzMDAyXG4gKiBAcmV0dXJucyBcdTVGNjJcdTU5ODIgYFx1NTJBOVx1NjI0QiBRUSBcdTUzRjc6IFwiMTExXCIgXHUyMTkyIFwiMjIyXCJcdUZGMUJcdTYzQTdcdTUyMzZcdTUzRjBcdTdBRUZcdTUzRTM6IDUwOTkgXHUyMTkyIDYwMDBgXHVGRjFCXHU2NUUwXHU1M0Q4XHU1MzE2XHU2NUY2XHU4RkQ0XHU1NkRFXHU3QTdBXHU0RTMyXHUzMDAyXG4gKi9cbmZ1bmN0aW9uIGRlc2NyaWJlQ29uZmlnQ2hhbmdlcyhiZWZvcmU6IEx1bWFDb25maWcsIGFmdGVyOiBMdW1hQ29uZmlnKTogc3RyaW5nIHtcbiAgY29uc3QgcHJldiA9IG5ldyBNYXAoZmxhdHRlbkNvbmZpZyhiZWZvcmUpKVxuICBjb25zdCBwYXJ0czogc3RyaW5nW10gPSBbXVxuICBmb3IgKGNvbnN0IFtrZXksIHZhbHVlXSBvZiBmbGF0dGVuQ29uZmlnKGFmdGVyKSkge1xuICAgIGNvbnN0IG9sZFZhbHVlID0gcHJldi5nZXQoa2V5KVxuICAgIGlmIChvbGRWYWx1ZSA9PT0gdmFsdWUpIGNvbnRpbnVlXG4gICAgY29uc3QgbGFiZWwgPSBDT05GSUdfTEFCRUxTW2tleV0gPz8ga2V5XG4gICAgaWYgKGtleSA9PT0gJ3Nub3dsdW1hLndlYnVpUGFzc3dvcmQnKSB7XG4gICAgICBwYXJ0cy5wdXNoKGAke2xhYmVsfTogKFx1NURGMlx1NjUzOVx1NTJBOFx1RkYwQ1x1NEUwRFx1NjI1M1x1NTM3MClgKVxuICAgICAgY29udGludWVcbiAgICB9XG4gICAgcGFydHMucHVzaChgJHtsYWJlbH06ICR7Zm9ybWF0Q29uZmlnVmFsdWUob2xkVmFsdWUpfSBcdTIxOTIgJHtmb3JtYXRDb25maWdWYWx1ZSh2YWx1ZSl9YClcbiAgfVxuICByZXR1cm4gcGFydHMuam9pbignXHVGRjFCJylcbn1cblxuLyoqXG4gKiBcdTUyMUJcdTVFRkFcdTYzQTdcdTUyMzZcdTk3NjJcdTMwMDJcbiAqIEBwYXJhbSBsb2dnZXIgXHU2M0QyXHU0RUY2XHU2NUU1XHU1RkQ3XHU1NjY4XHVGRjA4XHU1MTg1XHU5MEU4XHU2MzA5XHU1MzNBXHU1N0RGXHU1M0Q2IGNvcmUgLyBzbm93bHVtYSBcdTRFMjRcdTRFMkFcdTUxRkFcdTUzRTNcdUZGMDlcdTMwMDJcbiAqIEByZXR1cm5zIFx1NjNBN1x1NTIzNlx1OTc2Mlx1NUI5RVx1NEY4Qlx1RkYwQ1x1NzJCNlx1NjAwMVx1NTE2OFx1OTBFOFx1NUMwMVx1ODhDNVx1NTcyOFx1OTVFRFx1NTMwNVx1OTFDQ1x1MzAwMlxuICovXG5leHBvcnQgZnVuY3Rpb24gY3JlYXRlQ29udHJvbChsb2dnZXI6IExvZ2dlciwgb25BY2NvdW50Q2hhbmdlPzogKCkgPT4gdm9pZCk6IEx1bWFDb250cm9sIHtcbiAgY29uc3QgbG9nID0gbG9nZ2VyLmNoaWxkKCdjb3JlJylcblxuICBsZXQgY2ZnOiBMdW1hQ29uZmlnID0gbG9hZENvbmZpZygpXG4gIC8qKiBcdTdGMTNcdTVCNThcdTRFMEFcdTRFMDBcdTZCMjFcdTYzQTJcdTZENEJcdTUyMzBcdTc2ODRcdTMwMENTbm93THVtYSBcdTU3MjhcdThGRDBcdTg4NENcdTMwMERcdUZGMDhcdTk3NjJcdTY3N0ZcdTcyQjZcdTYwMDFcdTY2MkZcdTU0MENcdTZCNjVcdTYyRkNcdTc2ODRcdUZGMENcdTYzQTJcdTZENEJcdTU3MjhcdTU0MEVcdTUzRjBcdTUyMzdcdTY1QjBcdUZGMDlcdTMwMDIgKi9cbiAgbGV0IHNub3dsdW1hUnVubmluZyA9IGZhbHNlXG4gIC8qKiBcdTZCNjNcdTU3MjhcdTYzQTJcdTZENEJcdTRFMkRcdUZGMUFcdTU0MENcdTY1RjZcdTY3NjVcdTUxRTBcdTRFMkEgL3N0YXR1cyBcdTUzRUFcdTYzQTJcdTRFMDBcdTZCMjFcdTMwMDIgKi9cbiAgbGV0IHByb2JpbmdTbm93THVtYSA9IGZhbHNlXG5cbiAgLyoqXG4gICAqIFx1NzY3Qlx1OEJCMFx1NUY1M1x1NTI0RFx1OTE0RFx1N0Y2RVx1OTFDQ1x1NzY4NFx1NjI0MFx1NjcwOVx1NjU0Rlx1NjExRlx1NTAzQ1x1RkYwOFx1NjNBN1x1NTIzNlx1NTNGMFx1NUJDNlx1NzgwMVx1RkYwOVx1RkYwQ1x1NEZERFx1OEJDMVx1NjVFNVx1NUZEN1x1OTFDQ1x1NTFGQVx1NzNCMFx1NUMzMVx1ODhBQlx1NjJCOVx1NjM4OVx1MzAwMlxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcbiAgICovXG4gIGZ1bmN0aW9uIHN5bmNTZWNyZXRzKCk6IHZvaWQge1xuICAgIHJlZ2lzdGVyU2VjcmV0KGNmZy5zbm93bHVtYS53ZWJ1aVBhc3N3b3JkKVxuICB9XG5cbiAgc3luY1NlY3JldHMoKVxuXG4gIC8qKlxuICAgKiBcdTRFQ0UgU25vd0x1bWEgXHU3Njg0XHU5MTREXHU3RjZFXHU5MUNDXHU4QkZCIE9uZUJvdCBcdTU3MzBcdTU3NDBcdUZGMDhcdTUzRUFcdTdCQTFcdThCRkJcdUZGMENcdTRFMERcdThGREVcdTYzQTVcdUZGMDlcdTMwMDJcbiAgICogQHJldHVybnMgXHU2OEMwXHU2RDRCXHU3RUQzXHU2NzlDXHVGRjFCXHU2Q0ExXHU1ODZCXHU3NkVFXHU1RjU1XHU2NUY2IGZvdW5kPWZhbHNlXHUzMDAyXG4gICAqL1xuICBmdW5jdGlvbiBzbm93bHVtYUVuZHBvaW50KCk6IERldGVjdGVkRW5kcG9pbnQge1xuICAgIGlmICghY2ZnLnNub3dsdW1hLmRpcikgcmV0dXJuIHsgaHR0cFVybDogJycsIHdzVXJsOiAnJywgaHR0cFRva2VuOiAnJywgd3NUb2tlbjogJycsIGZvdW5kOiBmYWxzZSB9XG4gICAgcmV0dXJuIHJlYWRPbmVCb3RFbmRwb2ludChjZmcuc25vd2x1bWEuZGlyLCBjZmcuYm90UVEpXG4gIH1cblxuICBjb25zdCBzbm93bHVtYTogU25vd0x1bWFNYW5hZ2VyID0gY3JlYXRlU25vd0x1bWFNYW5hZ2VyKHtcbiAgICBkaXI6ICgpID0+IGNmZy5zbm93bHVtYS5kaXIsXG4gICAgcG9ydDogKCkgPT4gY2ZnLnNub3dsdW1hLndlYnVpUG9ydCxcbiAgICBwYXNzd29yZDogKCkgPT4gY2ZnLnNub3dsdW1hLndlYnVpUGFzc3dvcmQsXG4gICAgYm90UVE6ICgpID0+IGNmZy5ib3RRUSxcbiAgICBlbmRwb2ludDogKCkgPT4gc25vd2x1bWFFbmRwb2ludCgpLFxuICAgIC8vIFx1NjNBN1x1NTIzNlx1NTNGMFx1NUJDNlx1NzgwMVx1NzUzMVx1NjNEMlx1NEVGNlx1ODFFQVx1NTJBOFx1NzUxRlx1NjIxMFx1NUU3Nlx1NEZERFx1NUI1OFx1RkYwQ1x1NEUzQlx1NEVCQVx1NEUwRFx1NzUyOFx1N0JBMVxuICAgIHNhdmVQYXNzd29yZDogKHB3OiBzdHJpbmcsIGF1dG86IGJvb2xlYW4pOiB2b2lkID0+IHtcbiAgICAgIGNmZyA9IHNhdmVDb25maWcoeyAuLi5jZmcsIHNub3dsdW1hOiB7IC4uLmNmZy5zbm93bHVtYSwgd2VidWlQYXNzd29yZDogcHcsIHBhc3N3b3JkQXV0bzogYXV0byB9IH0pXG4gICAgICBzeW5jU2VjcmV0cygpXG4gICAgfSxcbiAgICBsb2c6IGxvZ2dlci5jaGlsZCgnc25vd2x1bWEnKSxcbiAgfSlcblxuICAvKipcbiAgICogXHU1NDBFXHU1M0YwXHU1MjM3XHU2NUIwXHUzMDBDU25vd0x1bWEgXHU1NzI4XHU4RkQwXHU4ODRDXHUzMDBEXHU3Njg0XHU3RjEzXHU1QjU4XHVGRjA4L3N0YXR1cyBcdTZCQ0YgMiBcdTc5RDJcdTRGMUFcdThDMDNcdTRFMDBcdTZCMjFcdUZGMENcdThGRDlcdTkxQ0NcdTRFMERcdTk2M0JcdTU4NUVcdTVCODNcdUZGMDlcdTMwMDJcbiAgICogXHU5ODdBXHU0RkJGXHU4QkE5XHUzMDBDUVEgXHU1REYyXHU2M0E1XHU1MTY1XHUzMDBEXHU4RERGXHU0RTBBXHU3NzFGXHU1QjlFXHU3MkI2XHU2MDAxXHVGRjFBU25vd0x1bWEgXHU1MDVDXHU0RTg2XHUzMDAxUVEgXHU1MTczXHU0RTg2XHU5MEZEXHU3Qjk3XHU2NzJBXHU2M0E1XHU1MTY1XHUzMDAyXG4gICAqIEByZXR1cm5zIFx1NTIzN1x1NjVCMFx1NTQwRVx1NzY4NFx1N0VEM1x1Njc5Q1x1MzAwMlxuICAgKi9cbiAgYXN5bmMgZnVuY3Rpb24gcmVmcmVzaFNub3dMdW1hUnVubmluZygpOiBQcm9taXNlPGJvb2xlYW4+IHtcbiAgICBpZiAocHJvYmluZ1Nub3dMdW1hKSByZXR1cm4gc25vd2x1bWFSdW5uaW5nXG4gICAgcHJvYmluZ1Nub3dMdW1hID0gdHJ1ZVxuICAgIHRyeSB7XG4gICAgICAvLyBcdTYzRDJcdTRFRjZcdTY1NzBcdTYzNkVcdTg4QUJcdTZFMDVcdThGQzdcdTMwMDFTbm93THVtYSBcdThGRDhcdTc1NTlcdTc3NDBcdTY1RTdcdTUxRURcdTYzNkVcdTY1RjZcdUZGMENcdTUxNDhcdTYyOEFcdTU5MzFcdTY1NDhcdTc2ODRcdTVCQzZcdTc4MDFcdTgxRUFcdTYxMDhcdTYzODlcdUZGMENcdTU0MjZcdTUyMTlcdTRGMUFcdTRFMDBcdTc2RjRcdTc2N0JcdTVGNTVcdTRFMERcdTRFMEFcbiAgICAgIGlmIChjZmcuc25vd2x1bWEuZGlyKSBhd2FpdCBzbm93bHVtYS5oZWFsTWlzc2luZ1Bhc3N3b3JkKClcbiAgICAgIHNub3dsdW1hUnVubmluZyA9IGF3YWl0IHNub3dsdW1hLnJ1bm5pbmcoKVxuICAgIH0gY2F0Y2gge1xuICAgICAgc25vd2x1bWFSdW5uaW5nID0gZmFsc2VcbiAgICB9IGZpbmFsbHkge1xuICAgICAgcHJvYmluZ1Nub3dMdW1hID0gZmFsc2VcbiAgICB9XG4gICAgdHJ5IHtcbiAgICAgIGF3YWl0IHNub3dsdW1hLnJlY29uY2lsZUF0dGFjaChzbm93bHVtYVJ1bm5pbmcpXG4gICAgfSBjYXRjaCB7XG4gICAgICAvLyBcdTVCRjlcdThEMjZcdTU5MzFcdThEMjVcdTRFMERcdTVGNzFcdTU0Q0RcdTcyQjZcdTYwMDFcdTY3MkNcdThFQUJcdUZGMENcdTRFMEJcdTRFMDBcdThGNkVcdTUxOERcdTVCRjlcbiAgICB9XG4gICAgcmV0dXJuIHNub3dsdW1hUnVubmluZ1xuICB9XG5cbiAgLyoqXG4gICAqIFx1NjNEMlx1NEVGNlx1ODhDNVx1OEY3RFx1NjVGNlx1NTk4Mlx1Njc5Q1x1NTJGRVx1NEU4Nlx1MzAwQ1x1ODFFQVx1NTJBOFx1NTQyRlx1NTJBOFx1MzAwRFx1RkYxQVx1NjI4QSBTbm93THVtYSBcdTYyQzlcdThENzdcdTY3NjVcdTMwMDJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXG4gICAqL1xuICBhc3luYyBmdW5jdGlvbiBhdXRvU3RhcnRTbm93THVtYSgpOiBQcm9taXNlPHZvaWQ+IHtcbiAgICBjb25zdCBpbnN0ID0gZGV0ZWN0SW5zdGFsbChjZmcuc25vd2x1bWEuZGlyKVxuICAgIGlmICghaW5zdC5pbnN0YWxsZWQpIHtcbiAgICAgIGxvZy5pbmZvKGBcdTZDQTFcdTgxRUFcdTUyQThcdTU0MkZcdTUyQTggU25vd0x1bWFcdUZGMUEke2luc3QucmVhc29ufWApXG4gICAgICByZXR1cm5cbiAgICB9XG4gICAgaWYgKGF3YWl0IHNub3dsdW1hLnJ1bm5pbmcoKSkge1xuICAgICAgc25vd2x1bWFSdW5uaW5nID0gdHJ1ZVxuICAgICAgbG9nLmluZm8oJ1Nub3dMdW1hIFx1NURGMlx1N0VDRlx1NTcyOFx1OEZEMFx1ODg0QycpXG4gICAgICByZXR1cm5cbiAgICB9XG4gICAgY29uc3QgcmVzdWx0ID0gYXdhaXQgc25vd2x1bWEuc3RhcnQoKVxuICAgIHNub3dsdW1hUnVubmluZyA9IHJlc3VsdC5va1xuICAgIGxvZy5pbmZvKGBcdTgxRUFcdTUyQThcdTU0MkZcdTUyQTggU25vd0x1bWFcdUZGMUEke3Jlc3VsdC5tZXNzYWdlfWApXG4gIH1cblxuICAvKipcbiAgICogXHU2M0QyXHU0RUY2XHU4OEM1XHU4RjdEXHU2NUY2XHU1OTgyXHU2NzlDXHU1MkZFXHU0RTg2XHUzMDBDXHU4MUVBXHU1MkE4XHU2M0E1XHU1MTY1XHUzMDBEXHVGRjFBXHU2MzA5XHU1REYyXHU0RkREXHU1QjU4XHU3Njg0XHU1MkE5XHU2MjRCXHU1M0Y3XHU2Q0U4XHU1MTY1XHVGRjBDXHU5NjUwXHU2NUY2XHU5MUNEXHU4QkQ1XHUzMDAyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxuICAgKi9cbiAgYXN5bmMgZnVuY3Rpb24gYXV0b0F0dGFjaEJvdCgpOiBQcm9taXNlPHZvaWQ+IHtcbiAgICBpZiAoIWNmZy5ib3RRUSkge1xuICAgICAgbG9nLmluZm8oJ1x1NkNBMVx1ODFFQVx1NTJBOFx1NjNBNVx1NTE2NVx1RkYxQVx1OEZEOFx1NkNBMVx1NTg2Qlx1NTJBOVx1NjI0QiBRUSBcdTUzRjcnKVxuICAgICAgcmV0dXJuXG4gICAgfVxuICAgIGlmICghKGF3YWl0IHNub3dsdW1hLnJ1bm5pbmcoKSkpIHtcbiAgICAgIGxvZy5pbmZvKCdcdTZDQTFcdTgxRUFcdTUyQThcdTYzQTVcdTUxNjVcdUZGMUFTbm93THVtYSBcdTZDQTFcdTU3MjhcdThGRDBcdTg4NEMnKVxuICAgICAgcmV0dXJuXG4gICAgfVxuICAgIGNvbnN0IGRlYWRsaW5lID0gRGF0ZS5ub3coKSArIEFVVE9fQVRUQUNIX1dJTkRPV1xuICAgIGZvciAoOzspIHtcbiAgICAgIGNvbnN0IHJlc3VsdCA9IGF3YWl0IHNub3dsdW1hLmF0dGFjaEJvdCgpXG4gICAgICBpZiAocmVzdWx0Lm9rKSByZXR1cm5cbiAgICAgIGlmIChEYXRlLm5vdygpID49IGRlYWRsaW5lKSByZXR1cm5cbiAgICAgIGF3YWl0IG5ldyBQcm9taXNlKChyZXNvbHZlKSA9PiBzZXRUaW1lb3V0KHJlc29sdmUsIEFVVE9fQVRUQUNIX0lOVEVSVkFMKSlcbiAgICB9XG4gIH1cblxuICAvKipcbiAgICogXHU2MkZDXHU0RTAwXHU0RUZEXHU5NzYyXHU2NzdGXHU4OTgxXHU3Njg0XHU1QjhDXHU2NTc0XHU3MkI2XHU2MDAxXHVGRjA4XHU5NzYyXHU2NzdGXHU2QkNGIDIgXHU3OUQyXHU4RjZFXHU4QkUyXHU0RTAwXHU2QjIxXHVGRjA5XHUzMDAyXG4gICAqIEByZXR1cm5zIFx1NzJCNlx1NjAwMVx1NUJGOVx1OEM2MVx1MzAwMlxuICAgKi9cbiAgZnVuY3Rpb24gc3RhdHVzKCk6IFBhbmVsU3RhdHVzIHtcbiAgICBjb25zdCBpbnN0OiBJbnN0YWxsSW5mbyA9IGRldGVjdEluc3RhbGwoY2ZnLnNub3dsdW1hLmRpcilcbiAgICBjb25zdCBhdXRvID0gc25vd2x1bWFFbmRwb2ludCgpXG4gICAgY29uc3Qgd2VidWlTdGF0ZSA9IHNub3dsdW1hLmxvZ2luU3RhdGUoKVxuICAgIC8vIFx1NTNFQVx1NTcyOFx1NTQwRVx1NTNGMFx1NjNBMlx1MzAwQ1Nub3dMdW1hIFx1NTcyOFx1NEUwRFx1NTcyOFx1OEREMVx1MzAwRFx1RkYxQlx1NzY3Qlx1NUY1NVx1NjYyRlx1NjBGMFx1NjAyN1x1NzY4NFx1RkYwQ1x1OEY2RVx1OEJFMlx1N0VERFx1NEUwRFx1ODlFNlx1NTNEMSAvYXBpL2xvZ2luXG4gICAgdm9pZCByZWZyZXNoU25vd0x1bWFSdW5uaW5nKClcbiAgICByZXR1cm4ge1xuICAgICAgb2s6IHRydWUsXG4gICAgICBib3RRUTogY2ZnLmJvdFFRLFxuICAgICAgYm90Tmlja25hbWU6IHNub3dsdW1hLmJvdE5pY2tuYW1lLFxuICAgICAgc25vd2x1bWE6IHtcbiAgICAgICAgZGlyOiBjZmcuc25vd2x1bWEuZGlyLFxuICAgICAgICBpbnN0YWxsZWQ6IGluc3QuaW5zdGFsbGVkLFxuICAgICAgICByZWFzb246IGluc3QucmVhc29uLFxuICAgICAgICB2ZXJzaW9uOiBpbnN0LnZlcnNpb24sXG4gICAgICAgIGVuZHBvaW50Rm91bmQ6IGF1dG8uZm91bmQsXG4gICAgICAgIGh0dHBVcmw6IGF1dG8uaHR0cFVybCxcbiAgICAgICAgd3NVcmw6IGF1dG8ud3NVcmwsXG4gICAgICAgIHJ1bm5pbmc6IHNub3dsdW1hUnVubmluZyxcbiAgICAgICAgc3RhcnRpbmc6IHNub3dsdW1hLmlzU3RhcnRpbmcoKSxcbiAgICAgICAgYXV0b1N0YXJ0OiBjZmcuc25vd2x1bWEuYXV0b1N0YXJ0LFxuICAgICAgICBvd25zOiBzbm93bHVtYS5vd25zUHJvY2VzcyxcbiAgICAgICAgd2VidWk6IHtcbiAgICAgICAgICB1cmw6IHNub3dsdW1hLndlYnVpVXJsLFxuICAgICAgICAgIGxvZ2dlZEluOiB3ZWJ1aVN0YXRlLm9rLFxuICAgICAgICAgIG1lc3NhZ2U6IHdlYnVpU3RhdGUubWVzc2FnZSxcbiAgICAgICAgICBjb2RlOiB3ZWJ1aVN0YXRlLmNvZGUsXG4gICAgICAgICAgcGFzc3dvcmRBdXRvOiBjZmcuc25vd2x1bWEucGFzc3dvcmRBdXRvLFxuICAgICAgICB9LFxuICAgICAgICBhdHRhY2g6IHNub3dsdW1hLmxhc3RBdHRhY2gsXG4gICAgICB9LFxuICAgICAgY29uZmlnRmlsZTogY29uZmlnRmlsZSgpLFxuICAgICAgZG93bmxvYWRQYWdlOiBET1dOTE9BRF9QQUdFLFxuICAgICAgbG9nczogbG9nZ2VyLnJlY2VudCgyMDApLFxuICAgIH1cbiAgfVxuXG4gIC8qKlxuICAgKiBcdTk3NjJcdTY3N0ZcdTcwQjlcdTMwMENcdTU0MkZcdTUyQTggU25vd0x1bWFcdTMwMERcdUZGMUFcdTYyQzlcdThENzdcdThGREJcdTdBMEJcdTMwMDJcbiAgICogQHJldHVybnMgXHU1NDJGXHU1MkE4XHU3RUQzXHU2NzlDXHU0RTBFXHU0RTAwXHU1M0U1XHU4QkREXHU4QkY0XHU2NjBFXHUzMDAyXG4gICAqL1xuICBhc3luYyBmdW5jdGlvbiBzbm93bHVtYVN0YXJ0KCk6IFByb21pc2U8eyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nIH0+IHtcbiAgICBjb25zdCByZXN1bHQgPSBhd2FpdCBzbm93bHVtYS5zdGFydCgpXG4gICAgc25vd2x1bWFSdW5uaW5nID0gcmVzdWx0Lm9rIHx8IChhd2FpdCBzbm93bHVtYS5ydW5uaW5nKCkpXG4gICAgcmV0dXJuIHJlc3VsdFxuICB9XG5cbiAgLyoqXG4gICAqIFx1OTc2Mlx1Njc3Rlx1NzBCOVx1MzAwQ1x1NjNBNVx1NTE2NVx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1MzAwRFx1RkYxQVx1NTNFQVx1N0VEOVx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1NkNFOFx1NTE2NVx1MzAwMlxuICAgKiBAcGFyYW0gcGlkIFx1NjMwN1x1NUI5QVx1ODk4MVx1NkNFOFx1NTE2NVx1NzY4NFx1OEZEQlx1N0EwQlx1NTNGN1x1RkYwOFx1NTQxMVx1NUJGQ1x1OTAxMFx1ODg0Q1x1NkNFOFx1NTE2NVx1NjVGNlx1NEYyMFx1RkYwOVx1MzAwMlxuICAgKiBAcmV0dXJucyBcdTYzQTVcdTUxNjVcdTdFRDNcdTY3OUNcdTRFMEVcdTRFMDBcdTUzRTVcdThCRERcdThCRjRcdTY2MEVcdTMwMDJcbiAgICovXG4gIGFzeW5jIGZ1bmN0aW9uIHNub3dsdW1hQXR0YWNoKHBpZD86IG51bWJlcik6IFByb21pc2U8eyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nIH0+IHtcbiAgICBjb25zdCByZXN1bHQgPSBhd2FpdCBzbm93bHVtYS5hdHRhY2hCb3QocGlkKVxuICAgIHJldHVybiB7IG9rOiByZXN1bHQub2ssIG1lc3NhZ2U6IHJlc3VsdC5tZXNzYWdlIH1cbiAgfVxuXG4gIC8qKlxuICAgKiBcdTY0QTRcdTk1MDBcdTY3RDBcdTRFMkFcdThGREJcdTdBMEJcdTc2ODRcdTZDRThcdTUxNjVcdTMwMDJcbiAgICogQHBhcmFtIHBpZCBcdTYzMDdcdTVCOUFcdThGREJcdTdBMEJcdTUzRjdcdUZGMUJcdTRFMERcdTRGMjBcdTY1RjZcdTY0QTRcdTk1MDBcdTY3MDBcdThGRDFcdTRFMDBcdTZCMjFcdTZDRThcdTUxNjVcdTMwMDJcbiAgICogQHJldHVybnMgXHU2NEE0XHU5NTAwXHU3RUQzXHU2NzlDXHU0RTBFXHU0RTAwXHU1M0U1XHU4QkREXHU4QkY0XHU2NjBFXHUzMDAyXG4gICAqL1xuICBhc3luYyBmdW5jdGlvbiBzbm93bHVtYVVubG9hZChwaWQ/OiBudW1iZXIpOiBQcm9taXNlPHsgb2s6IGJvb2xlYW47IG1lc3NhZ2U6IHN0cmluZyB9PiB7XG4gICAgcmV0dXJuIHNub3dsdW1hLnVubG9hZExhc3QocGlkKVxuICB9XG5cbiAgLyoqXG4gICAqIFx1OEJGQiBRUSBcdThGREJcdTdBMEJcdTUyMTdcdTg4NjhcdUZGMDhcdTk3NjJcdTY3N0ZcdTMwMENcdTc3MEJcdTc3MEJcdTY3MDlcdTU0RUFcdTRFOUIgUVEgXHU4RkRCXHU3QTBCXHUzMDBEXHVGRjA5XHUzMDAyXG4gICAqIFx1OEJBNFx1NEUwRFx1NTFGQVx1NTNGN1x1NzY4NFx1OEZEQlx1N0EwQlx1NEYxQVx1OEJBOSBTbm93THVtYSBcdTkxQ0RcdTY1QjBcdTYzQTJcdTZENEJcdTRFMDBcdTZCMjFcdThEMjZcdTUzRjdcdUZGMUFcdTVCODNcdTc2ODRcdThEMjZcdTUzRjdcdTdGMTNcdTVCNThcdTUzRUFcdTU3MjhcdTMwMENcdTgxMEZcdTMwMERcdTY1RjZcdTUyMzdcdTY1QjBcdUZGMENcbiAgICogXHU5MDAwXHU1MUZBXHU1MThEXHU3NjdCXHU1RjU1XHU1NDBFXHU1M0VGXHU4MEZEXHU0RTAwXHU3NkY0XHU4RkQ0XHU1NkRFXHU2NUU3XHU3Njg0IG51bGxcdUZGMENcdTUxNDlcdTk3NjBcdThCRkJcdTUyMTdcdTg4NjhcdTdFQTBcdTZCNjNcdTRFMERcdThGQzdcdTY3NjVcdTMwMDJcbiAgICogQHJldHVybnMgXHU4RkRCXHU3QTBCXHU1MjE3XHU4ODY4XHVGRjFCXHU2M0E3XHU1MjM2XHU1M0YwXHU3NjdCXHU0RTBEXHU0RTBBXHU2NUY2IG9rPWZhbHNlICsgXHU1MzlGXHU1NkUwXHUzMDAyXG4gICAqL1xuICBhc3luYyBmdW5jdGlvbiBzbm93bHVtYVByb2Nlc3NlcygpOiBQcm9taXNlPHsgb2s6IGJvb2xlYW47IG1lc3NhZ2U/OiBzdHJpbmc7IGxpc3Q6IFNub3dMdW1hUHJvY2Vzc1tdIH0+IHtcbiAgICB0cnkge1xuICAgICAgY29uc3QgbGlzdCA9IGF3YWl0IHNub3dsdW1hLnByb2Nlc3NlcygpXG4gICAgICBjb25zdCByZWZyZXNoZWQgPSBhd2FpdCBQcm9taXNlLmFsbChcbiAgICAgICAgbGlzdC5tYXAoYXN5bmMgKGl0ZW0pID0+IHtcbiAgICAgICAgICBsb2cuaW5mbyhgXHU4RkRCXHU3QTBCICR7aXRlbS5waWR9IFx1NzY4NFx1OEQyNlx1NTNGNyAgdWluOiAke2l0ZW0udWlufWApXG4gICAgICAgICAgaWYgKGl0ZW0udWluKSByZXR1cm4gaXRlbVxuICAgICAgICAgIHRyeSB7XG4gICAgICAgICAgICByZXR1cm4gKGF3YWl0IHNub3dsdW1hLnJlZnJlc2hQcm9jZXNzKGl0ZW0ucGlkKSkgPz8gaXRlbVxuICAgICAgICAgIH0gY2F0Y2gge1xuICAgICAgICAgICAgLy8gXHU1MzU1XHU0RTJBXHU4RkRCXHU3QTBCXHU1MjM3XHU2NUIwXHU1OTMxXHU4RDI1XHU0RTBEXHU1RjcxXHU1NENEXHU2NTc0XHU1RjIwXHU1MjE3XHU4ODY4XHVGRjFBXHU0RkREXHU3NTU5XHU1MzlGXHU2ODM3XHVGRjBDXHU0RTNCXHU0RUJBXHU4RkQ4XHU4MEZEXHU3NzBCXHU1MjMwXHU1MTc2XHU0RUQ2XHU4RkRCXHU3QTBCXG4gICAgICAgICAgICByZXR1cm4gaXRlbVxuICAgICAgICAgIH1cbiAgICAgICAgfSksXG4gICAgICApXG4gICAgICByZXR1cm4ge1xuICAgICAgICBvazogdHJ1ZSxcbiAgICAgICAgbGlzdDogcmVmcmVzaGVkLFxuICAgICAgICBtZXNzYWdlOiByZWZyZXNoZWQubGVuZ3RoID8gJycgOiAnU25vd0x1bWEgXHU4RkQ4XHU2Q0ExXHU3NzBCXHU1MjMwIFFRIFx1OEZEQlx1N0EwQlx1RkYxQVx1NTE0OFx1NjI4QVx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1OTBBM1x1NEUyQSBRUSBcdTYyNTNcdTVGMDAnLFxuICAgICAgfVxuICAgIH0gY2F0Y2ggKGVycm9yKSB7XG4gICAgICByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6IGRlc2NyaWJlUHJvY2Vzc0xpc3RFcnJvcihlcnJvciksIGxpc3Q6IFtdIH1cbiAgICB9XG4gIH1cblxuICAvKipcbiAgICogXHU4QkE5XHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU3RUQ5XHU3QkExXHU3NDA2XHU1NDU4XHU1M0QxXHU0RTAwXHU2NzYxXHU4MUVBXHU2RDRCXHU2RDg4XHU2MDZGXHVGRjFBXHU1MTQ4XHU3ODZFXHU4QkE0XHU5MTREXHU3RjZFXHU1NDhDIFNub3dMdW1hIFx1OTBGRFx1NTcyOFx1NEY0RFx1RkYwQ1x1NTE4RFx1NzZGNFx1OEZERSBPbmVCb3QgSFRUUCBcdTUzRDFcdTkwMDFcdTMwMDJcbiAgICogQHJldHVybnMgXHU1M0QxXHU5MDAxXHU3RUQzXHU2NzlDXHU0RTBFXHU0RTAwXHU1M0U1XHU4QkREXHU4QkY0XHU2NjBFXHUzMDAyXG4gICAqL1xuICBhc3luYyBmdW5jdGlvbiBzbm93bHVtYVRlc3RTZW5kKCk6IFByb21pc2U8eyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nIH0+IHtcbiAgICBjb25zdCBib3QgPSBjZmcuYm90UVEudHJpbSgpXG4gICAgY29uc3Qgb3duZXIgPSBjZmcudXNlclFRLnRyaW0oKVxuICAgIGlmICghL15cXGR7NSwxMX0kLy50ZXN0KGJvdCkpIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogJ1x1NjczQVx1NTY2OFx1NEVCQSBRUSBcdTUzRjdcdTg5ODEgNX4xMSBcdTRGNERcdTdFQUZcdTY1NzBcdTVCNTcnIH1cbiAgICBpZiAoIS9eXFxkezUsMTF9JC8udGVzdChvd25lcikpIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogJ1x1N0JBMVx1NzQwNlx1NTQ1OCBRUSBcdTUzRjdcdTg5ODEgNX4xMSBcdTRGNERcdTdFQUZcdTY1NzBcdTVCNTcnIH1cbiAgICBpZiAoYm90ID09PSBvd25lcikgcmV0dXJuIHsgb2s6IGZhbHNlLCBtZXNzYWdlOiAnXHU3QkExXHU3NDA2XHU1NDU4IFFRIFx1NTNGN1x1NTQ4Q1x1NjczQVx1NTY2OFx1NEVCQSBRUSBcdTUzRjdcdTRFMERcdTgwRkRcdTc2RjhcdTU0MEMnIH1cbiAgICBjb25zdCBpbnN0OiBJbnN0YWxsSW5mbyA9IGRldGVjdEluc3RhbGwoY2ZnLnNub3dsdW1hLmRpcilcbiAgICBpZiAoIWluc3QuaW5zdGFsbGVkKSByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6IGluc3QucmVhc29uIH1cbiAgICBpZiAoIShhd2FpdCBzbm93bHVtYS5ydW5uaW5nKCkpKSByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6ICdTbm93THVtYSBcdTZDQTFcdTU3MjhcdThGRDBcdTg4NENcdUZGMUFcdTUxNDhcdTYyOEFcdTVCODNcdTU0MkZcdTUyQThcdThENzdcdTY3NjUnIH1cbiAgICBjb25zdCBlbmRwb2ludCA9IHNub3dsdW1hRW5kcG9pbnQoKVxuICAgIGlmICghZW5kcG9pbnQuaHR0cFVybCkge1xuICAgICAgcmV0dXJuIHtcbiAgICAgICAgb2s6IGZhbHNlLFxuICAgICAgICBtZXNzYWdlOiAnU25vd0x1bWEgXHU5MTREXHU3RjZFXHU5MUNDXHU2Q0ExXHU4QkZCXHU1MjMwIE9uZUJvdCBIVFRQIFx1NTczMFx1NTc0MFx1RkYxQVx1NTcyOCBTbm93THVtYSBcdTYzQTdcdTUyMzZcdTUzRjBcdTkxQ0NcdTdFRDlcdTVCODNcdTVGMDBcdTRFMDBcdTRFMkEgSFRUUCBcdTY3MERcdTUyQTEnLFxuICAgICAgfVxuICAgIH1cbiAgICBsZXQganNvbjogUmVjb3JkPHN0cmluZywgdW5rbm93bj5cbiAgICB0cnkge1xuICAgICAganNvbiA9IGF3YWl0IGNhbGxBY3Rpb24oXG4gICAgICAgIGVuZHBvaW50LFxuICAgICAgICAnc2VuZF9wcml2YXRlX21zZycsXG4gICAgICAgIHtcbiAgICAgICAgICB1c2VyX2lkOiBOdW1iZXIob3duZXIpLFxuICAgICAgICAgIG1lc3NhZ2U6ICdcdTMwMTBMdW1hIFx1ODFFQVx1NkQ0Qlx1MzAxMVx1NjUzNlx1NTIzMFx1OEZEOVx1Njc2MVx1NkQ4OFx1NjA2Rlx1OEJGNFx1NjYwRVx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1NURGMlx1N0VDRlx1ODBGRFx1NkI2M1x1NUUzOFx1NTNEMVx1NkQ4OFx1NjA2Rlx1NEU4Nlx1MzAwMicsXG4gICAgICAgICAgYXV0b19lc2NhcGU6IHRydWUsXG4gICAgICAgIH0sXG4gICAgICAgIDUwMDAsXG4gICAgICApXG4gICAgfSBjYXRjaCAoZXJyb3IpIHtcbiAgICAgIGNvbnN0IG1lc3NhZ2UgPSBgXHU2Q0ExXHU4RkRFXHU0RTBBIFFRIFx1N0Y1MVx1NTE3M1x1RkYxQSR7ZXJyb3IgaW5zdGFuY2VvZiBFcnJvciA/IGVycm9yLm1lc3NhZ2UgOiBTdHJpbmcoZXJyb3IpfWBcbiAgICAgIGxvZy53YXJuKGBcdTgxRUFcdTZENEJcdTZEODhcdTYwNkZcdTZDQTFcdTUzRDFcdTUxRkFcdTUzQkJcdUZGMUEke21lc3NhZ2V9YClcbiAgICAgIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZSB9XG4gICAgfVxuICAgIGlmIChqc29uLnN0YXR1cyAhPT0gJ29rJyAmJiBqc29uLnJldGNvZGUgIT09IDApIHtcbiAgICAgIGNvbnN0IG1lc3NhZ2UgPSBgXHU1M0QxXHU5MDAxXHU1OTMxXHU4RDI1XHVGRjFBJHtmYWlsVGV4dChqc29uKX1gXG4gICAgICBsb2cud2FybihgXHU4MUVBXHU2RDRCXHU2RDg4XHU2MDZGXHU2Q0ExXHU1M0QxXHU1MUZBXHU1M0JCXHVGRjFBJHttZXNzYWdlfWApXG4gICAgICByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2UgfVxuICAgIH1cbiAgICBsb2cuaW5mbygnXHU4MUVBXHU2RDRCXHU2RDg4XHU2MDZGXHU1REYyXHU1M0QxXHU1MjMwXHU3QkExXHU3NDA2XHU1NDU4IFFRJylcbiAgICByZXR1cm4geyBvazogdHJ1ZSwgbWVzc2FnZTogJ1x1ODFFQVx1NkQ0Qlx1NkQ4OFx1NjA2Rlx1NURGMlx1NTNEMVx1NTFGQScgfVxuICB9XG5cbiAgLyoqXG4gICAqIFx1OTFDRFx1N0Y2RVx1NjNBN1x1NTIzNlx1NTNGMFx1NUJDNlx1NzgwMVx1RkYxQVx1NTA1QyBTbm93THVtYSBcdTIxOTIgXHU1MjIwXHU2NUU3XHU1MUVEXHU2MzZFIFx1MjE5MiBcdTc1MjhcdTYzRDJcdTRFRjZcdTc1MUZcdTYyMTBcdTc2ODRcdTY1QjBcdTVCQzZcdTc4MDFcdTkxQ0RcdTU0MkZcdTMwMDJcbiAgICogXHU3NTI4XHU0RThFXHUzMDBDXHU0RTRCXHU1MjREXHU2MjRCXHU1MkE4XHU4QkJFXHU4RkM3XHU1QkM2XHU3ODAxXHVGRjBDXHU2M0QyXHU0RUY2XHU3NjdCXHU0RTBEXHU0RTBBXHUzMDBEXHU3Njg0XHU2MEM1XHU1MUI1XHUzMDAyXG4gICAqIEByZXR1cm5zIFx1N0VEM1x1Njc5Q1x1NEUwRVx1NEUwMFx1NTNFNVx1OEJERFx1OEJGNFx1NjYwRVx1MzAwMlxuICAgKi9cbiAgYXN5bmMgZnVuY3Rpb24gc25vd2x1bWFSZXNldFBhc3N3b3JkKCk6IFByb21pc2U8eyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nIH0+IHtcbiAgICBjb25zdCByZXN1bHQgPSBhd2FpdCBzbm93bHVtYS5yZXNldFBhc3N3b3JkKClcbiAgICBzbm93bHVtYVJ1bm5pbmcgPSByZXN1bHQub2sgfHwgKGF3YWl0IHNub3dsdW1hLnJ1bm5pbmcoKSlcbiAgICByZXR1cm4gcmVzdWx0XG4gIH1cblxuICAvKipcbiAgICogXHU1NzI4XHU3Q0ZCXHU3RURGXHU2NTg3XHU0RUY2XHU3QkExXHU3NDA2XHU1NjY4XHU5MUNDXHU2MjUzXHU1RjAwXHU2NUU1XHU1RkQ3XHU2NTg3XHU0RUY2XHU1OTM5XHVGRjA4XHU0RTBEXHU1QjU4XHU1NzI4XHU1QzMxXHU1MTQ4XHU1RUZBXHU1MUZBXHU2NzY1XHVGRjA5XHUzMDAyXG4gICAqIFx1NEUwRFx1ODBGRFx1NUUyNiB3aW5kb3dzSGlkZVx1RkYxQU5vZGUgXHU0RjFBXHU2MjhBXHU1QjgzXHU3RkZCXHU4QkQxXHU2MjEwIFNUQVJUVVBJTkZPIFx1NzY4NCBTV19ISURFXHVGRjBDXHU4RDQ0XHU2RTkwXHU3QkExXHU3NDA2XHU1NjY4XHU3QTk3XHU1M0UzXHU0RjFBXHU4RERGXHU3NzQwXHU4OEFCXHU5NjkwXHU4NUNGXHVGRjA4XHU2MjUzXHU1RjAwXHU1Mzc0XHU3NzBCXHU0RTBEXHU4OUMxXHVGRjA5XHUzMDAyXG4gICAqIEByZXR1cm5zIFx1N0VEM1x1Njc5Q1x1NEUwRVx1NjU4N1x1NEVGNlx1NTkzOVx1OERFRlx1NUY4NFx1MzAwMlxuICAgKi9cbiAgYXN5bmMgZnVuY3Rpb24gb3BlbkxvZ3NEaXIoKTogUHJvbWlzZTx7IG9rOiBib29sZWFuOyBtZXNzYWdlOiBzdHJpbmcgfT4ge1xuICAgIGNvbnN0IGRpciA9IGVuc3VyZURpcihkYXRhRGlyKCdsb2dzJykpXG4gICAgcmV0dXJuIG5ldyBQcm9taXNlKChyZXNvbHZlKSA9PiB7XG4gICAgICBjb25zdCBjaGlsZCA9IHNwYXduKCdleHBsb3Jlci5leGUnLCBbZGlyXSwgeyBkZXRhY2hlZDogdHJ1ZSwgc3RkaW86ICdpZ25vcmUnIH0pXG4gICAgICBjaGlsZC5vbmNlKCdlcnJvcicsIChlcnJvcjogRXJyb3IpID0+IHtcbiAgICAgICAgbG9nLndhcm4oYFx1NjI1M1x1NUYwMFx1NjVFNVx1NUZEN1x1NjU4N1x1NEVGNlx1NTkzOVx1NTkzMVx1OEQyNVx1RkYxQSR7ZXJyb3IubWVzc2FnZX1gKVxuICAgICAgICByZXNvbHZlKHsgb2s6IGZhbHNlLCBtZXNzYWdlOiBgXHU2MjUzXHU0RTBEXHU1RjAwXHU2NUU1XHU1RkQ3XHU2NTg3XHU0RUY2XHU1OTM5XHVGRjFBJHtlcnJvci5tZXNzYWdlfWAgfSlcbiAgICAgIH0pXG4gICAgICBjaGlsZC5vbmNlKCdzcGF3bicsICgpID0+IHtcbiAgICAgICAgY2hpbGQudW5yZWYoKVxuICAgICAgICByZXNvbHZlKHsgb2s6IHRydWUsIG1lc3NhZ2U6IGBcdTY1RTVcdTVGRDdcdTY1ODdcdTRFRjZcdTU5MzlcdTc2RUVcdTVGNTVcdUZGMUEke2Rpcn1gIH0pXG4gICAgICB9KVxuICAgIH0pXG4gIH1cblxuICByZXR1cm4ge1xuICAgIC8qKlxuICAgICAqIFx1NjNEMlx1NEVGNlx1ODhDNVx1OEY3RFx1NjVGNlx1OEMwM1x1NzUyOFx1RkYxQVx1NTE0OFx1NjMwOVx1OTcwMFx1NjJDOVx1OEQ3NyBTbm93THVtYVx1RkYwQ1x1NTE4RFx1NjMwOVx1OTcwMFx1ODFFQVx1NTJBOFx1NjNBNVx1NTE2NVx1NTJBOVx1NjI0Qlx1NTNGN1x1MzAwMlxuICAgICAqIEByZXR1cm5zIFx1NEUyNFx1OTg3OVx1OTBGRFx1NUMzRFx1NTI5Qlx1NTA1QVx1NUI4Q1x1RkYwOFx1NjIxNlx1NTkzMVx1OEQyNVx1OEJCMFx1NjVFNVx1NUZEN1x1RkYwOVx1NTQwRSByZXNvbHZlXHUzMDAyXG4gICAgICovXG4gICAgc3RhcnQoKTogUHJvbWlzZTx2b2lkPiB7XG4gICAgICByZXR1cm4gKGFzeW5jICgpID0+IHtcbiAgICAgICAgaWYgKGNmZy5zbm93bHVtYS5hdXRvU3RhcnQpIGF3YWl0IGF1dG9TdGFydFNub3dMdW1hKClcbiAgICAgICAgaWYgKGNmZy5hdXRvQXR0YWNoKSBhd2FpdCBhdXRvQXR0YWNoQm90KClcbiAgICAgIH0pKCkuY2F0Y2goKGVycm9yOiB1bmtub3duKSA9PiB7XG4gICAgICAgIGxvZy53YXJuKCdcdTgxRUFcdTUyQThcdTU0MkZcdTUyQTggLyBcdTgxRUFcdTUyQThcdTYzQTVcdTUxNjVcdTUxRkFcdTk1MTlcdUZGMUEnLCAoZXJyb3IgYXMgRXJyb3IpLm1lc3NhZ2UpXG4gICAgICB9KVxuICAgIH0sXG4gICAgc3RvcCgpOiB2b2lkIHtcbiAgICAgIHNub3dsdW1hLmRpc3Bvc2UoKVxuICAgIH0sXG4gICAgc3RhdHVzLFxuICAgIGNvbmZpZygpOiB7IG9rOiB0cnVlOyBjb25maWc6IEx1bWFDb25maWc7IGNvbmZpZ0ZpbGU6IHN0cmluZyB9IHtcbiAgICAgIHJldHVybiB7IG9rOiB0cnVlLCBjb25maWc6IGNmZywgY29uZmlnRmlsZTogY29uZmlnRmlsZSgpIH1cbiAgICB9LFxuICAgIHNhdmUocGF0Y2g6IHVua25vd24pOiB7IG9rOiB0cnVlOyBjb25maWc6IEx1bWFDb25maWc7IHN0YXR1czogUGFuZWxTdGF0dXMgfSB7XG4gICAgICBjb25zdCBiZWZvcmUgPSBjZmdcbiAgICAgIGNmZyA9IHNhdmVDb25maWcobWVyZ2VDb25maWcoY2ZnLCBwYXRjaCkpXG4gICAgICBpZiAoYmVmb3JlLnVzZXJRUSAhPT0gY2ZnLnVzZXJRUSB8fCBiZWZvcmUuYm90UVEgIT09IGNmZy5ib3RRUSkgb25BY2NvdW50Q2hhbmdlPy4oKVxuICAgICAgc3luY1NlY3JldHMoKVxuICAgICAgY29uc3QgY2hhbmdlcyA9IGRlc2NyaWJlQ29uZmlnQ2hhbmdlcyhiZWZvcmUsIGNmZylcbiAgICAgIGxvZy5pbmZvKGNoYW5nZXMgPyBgXHU5MTREXHU3RjZFXHU1REYyXHU0RkREXHU1QjU4XHVGRjFBJHtjaGFuZ2VzfWAgOiAnXHU5MTREXHU3RjZFXHU1REYyXHU0RkREXHU1QjU4XHVGRjFBXHU2Q0ExXHU2NzA5XHU1M0Q4XHU1MzE2JylcbiAgICAgIHJldHVybiB7IG9rOiB0cnVlLCBjb25maWc6IGNmZywgc3RhdHVzOiBzdGF0dXMoKSB9XG4gICAgfSxcbiAgICBsb2dzKGxpbWl0ID0gMjAwKTogeyBvazogdHJ1ZTsgbG9nczogTG9nRW50cnlbXSB9IHtcbiAgICAgIHJldHVybiB7IG9rOiB0cnVlLCBsb2dzOiBsb2dnZXIucmVjZW50KGxpbWl0KSB9XG4gICAgfSxcbiAgICByZXNldCgpOiB7IG9rOiB0cnVlOyBjb25maWc6IEx1bWFDb25maWc7IHN0YXR1czogUGFuZWxTdGF0dXMgfSB7XG4gICAgICAvLyBcdTUxNDhcdTZFMDVcdTRGMUFcdThCRERcdTdGMTNcdTVCNThcdUZGMENcdTkwN0ZcdTUxNERcdTkxQ0RcdTdGNkVcdTU0MEVcdThGRDhcdTY2M0VcdTc5M0FcdTY1RTdcdTc2ODRcdTYzQTVcdTUxNjVcdTdFRDNcdThCQkEgLyBcdTY2MzVcdTc5RjAgLyBcdTc2N0JcdTVGNTUgdG9rZW5cbiAgICAgIHNub3dsdW1hLnJlc2V0KClcbiAgICAgIHNub3dsdW1hUnVubmluZyA9IGZhbHNlXG4gICAgICB0cnkge1xuICAgICAgICBybVN5bmMoZGF0YURpcigpLCB7IHJlY3Vyc2l2ZTogdHJ1ZSwgZm9yY2U6IHRydWUgfSlcbiAgICAgIH0gY2F0Y2ggKGVycm9yKSB7XG4gICAgICAgIGxvZy53YXJuKGBcdTUyMjBcdTk2NjRcdTYzRDJcdTRFRjZcdTY1NzBcdTYzNkVcdTc2RUVcdTVGNTVcdTU5MzFcdThEMjVcdUZGMUEkeyhlcnJvciBhcyBFcnJvcikubWVzc2FnZX1gKVxuICAgICAgfVxuICAgICAgbG9nZ2VyLmNsZWFyKClcbiAgICAgIGNmZyA9IGxvYWRDb25maWcoKVxuICAgICAgbG9nLmluZm8oJ1x1NURGMlx1NkUwNVx1N0E3QVx1NjNEMlx1NEVGNlx1NjU3MFx1NjM2RVx1RkYxQVx1OTE0RFx1N0Y2RVx1NTQ4Q1x1NjVFNVx1NUZEN1x1NTZERVx1NTIzMFx1NTIxRFx1NTlDQlx1NzJCNlx1NjAwMScpXG4gICAgICByZXR1cm4geyBvazogdHJ1ZSwgY29uZmlnOiBjZmcsIHN0YXR1czogc3RhdHVzKCkgfVxuICAgIH0sXG4gICAgb3BlbkxvZ3NEaXIsXG4gICAgY2hlY2tEaXIoZGlyOiBzdHJpbmcpOiB7IG9rOiB0cnVlOyBpbnN0YWxsZWQ6IGJvb2xlYW47IHJlYXNvbjogc3RyaW5nOyB2ZXJzaW9uOiBzdHJpbmcgfSB7XG4gICAgICBjb25zdCBpbnN0OiBJbnN0YWxsSW5mbyA9IGRldGVjdEluc3RhbGwodHlwZW9mIGRpciA9PT0gJ3N0cmluZycgPyBkaXIgOiAnJylcbiAgICAgIHJldHVybiB7IG9rOiB0cnVlLCBpbnN0YWxsZWQ6IGluc3QuaW5zdGFsbGVkLCByZWFzb246IGluc3QucmVhc29uLCB2ZXJzaW9uOiBpbnN0LnZlcnNpb24gfVxuICAgIH0sXG4gICAgc25vd2x1bWFTdGFydCxcbiAgICBzbm93bHVtYUF0dGFjaCxcbiAgICBzbm93bHVtYVVubG9hZCxcbiAgICBzbm93bHVtYVByb2Nlc3NlcyxcbiAgICBzbm93bHVtYVRlc3RTZW5kLFxuICAgIHNub3dsdW1hUmVzZXRQYXNzd29yZCxcbiAgICBzbm93bHVtYVBhc3N3b3JkKCk6IHsgb2s6IHRydWU7IHBhc3N3b3JkOiBzdHJpbmc7IGF1dG86IGJvb2xlYW4gfSB7XG4gICAgICByZXR1cm4geyBvazogdHJ1ZSwgcGFzc3dvcmQ6IHNub3dsdW1hLnBhc3N3b3JkKCksIGF1dG86IGNmZy5zbm93bHVtYS5wYXNzd29yZEF1dG8gfVxuICAgIH0sXG4gICAgZW5kcG9pbnQoKTogRGV0ZWN0ZWRFbmRwb2ludCB7XG4gICAgICByZXR1cm4gc25vd2x1bWFFbmRwb2ludCgpXG4gICAgfSxcbiAgfVxufVxuIiwgIi8vIEx1bWEgXHUwMEI3IFx1OTE0RFx1N0Y2RVx1OEJGQlx1NTE5OVx1RkYxQVx1OUVEOFx1OEJBNFx1NTAzQ1x1MzAwMVx1N0M3Qlx1NTc4Qlx1NjUzNlx1N0E4NFx1MzAwMVx1NTQwOFx1NUU3Nlx1OTc2Mlx1Njc3Rlx1NjNEMFx1NEVBNFx1NzY4NFx1ODg2NVx1NEUwMVx1MzAwMlxyXG4vL1xyXG4vLyBcdTRFMERcdTUwNUEgem9kXHVGRjFBXHU1QjU3XHU2QkI1XHU1QzMxXHU5MEEzXHU0RTQ4XHU1MUUwXHU0RTJBXHVGRjBDXHU2MjRCXHU1MTk5XHU2NTM2XHU3QTg0XHU1MUZEXHU2NTcwXHU1REYyXHU3RUNGXHU1OTFGXHU3NTI4XHVGRjBDXHU0RTVGXHU5MDdGXHU1MTREXHU1RjE1XHU1MTY1XHU4RkQwXHU4ODRDXHU2NUY2XHU0RjlEXHU4RDU2XHUzMDAyXHJcbi8vIFx1OTE0RFx1N0Y2RVx1ODQzRFx1NTcyOCB+Ly5kc2gvcGx1Z2lucy1kYXRhL2x1bWEvY29uZmlnLmpzb25cdUZGMENcdTk3NjJcdTY3N0ZcdTUzRUZcdTRFRTVcdTkwMUFcdThGQzcgL2x1bWEvYXBpL2NvbmZpZyBcdTY1MzlcdTMwMDJcclxuXHJcbmltcG9ydCB7IGNvbmZpZ0ZpbGUsIHJlYWRKc29uLCB3cml0ZUpzb24gfSBmcm9tICcuL3N0b3JlLmpzJ1xyXG5cclxuLyoqIFNub3dMdW1hIFx1NzZGOFx1NTE3M1x1NzY4NFx1OTE0RFx1N0Y2RVx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIFNub3dMdW1hQ29uZmlnIHtcclxuICAvKiogXHU0RTNCXHU0RUJBXHU4MUVBXHU1REYxXHU4OUUzXHU1MzhCXHU1MUZBXHU2NzY1XHU3Njg0IFNub3dMdW1hIFx1NzZFRVx1NUY1NVx1RkYxQlx1N0E3QSA9IFx1OEZEOFx1NkNBMVx1NTg2Qlx1MzAwMiAqL1xyXG4gIGRpcjogc3RyaW5nXHJcbiAgLyoqIFx1NjNEMlx1NEVGNlx1ODhDNVx1OEY3RFx1RkYwOD0gXHU1NDJGXHU1MkE4IERTSFx1RkYwOVx1NjVGNlx1OTg3QVx1NjI0Qlx1NTQyRlx1NTJBOCBTbm93THVtYVx1RkYxQlx1OTc2Mlx1Njc3Rlx1NEUwQVx1NzY4NFx1NUYwMFx1NTE3M1x1RkYwQ1x1OUVEOFx1OEJBNFx1NTE3M1x1MzAwMiAqL1xyXG4gIGF1dG9TdGFydDogYm9vbGVhblxyXG4gIC8qKiBTbm93THVtYSBcdTYzQTdcdTUyMzZcdTUzRjBcdUZGMDhXZWJVSVx1RkYwOVx1N0FFRlx1NTNFM1x1RkYxQVx1OEMwM1x1NUI4M1x1NzY4NFx1N0JBMVx1NzQwNlx1NjNBNVx1NTNFM1x1ODk4MVx1NzUyOFx1RkYwQ1x1OUVEOFx1OEJBNCA1MDk5XHUzMDAyICovXHJcbiAgd2VidWlQb3J0OiBudW1iZXJcclxuICAvKiogXHU2M0E3XHU1MjM2XHU1M0YwXHU1QkM2XHU3ODAxXHVGRjFBXHU2M0QyXHU0RUY2XHU4MUVBXHU1MkE4XHU3NTFGXHU2MjEwXHU1RTc2XHU0RkREXHU1QjU4XHVGRjBDXHU3NTI4XHU2NzY1XHU3NjdCXHU1RjU1XHU1QjgzXHU3Njg0XHU3QkExXHU3NDA2XHU2M0E1XHU1M0UzXHVGRjA4XHU2M0E1XHU1MTY1XHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHUzMDAxXHU1NDBDXHU2MTBGXHU1MzRGXHU4QkFFXHVGRjA5XHUzMDAyICovXHJcbiAgd2VidWlQYXNzd29yZDogc3RyaW5nXHJcbiAgLyoqIFx1NUJDNlx1NzgwMVx1NjYyRlx1NjNEMlx1NEVGNlx1ODFFQVx1NTJBOFx1NzUxRlx1NjIxMFx1NzY4NFx1RkYwOFx1OTc2Mlx1Njc3Rlx1NTNFRlx1NEVFNVx1NjYzRVx1NzkzQVx1NTFGQVx1Njc2NVx1RkYwQ1x1NEUzQlx1NEVCQVx1ODFFQVx1NURGMVx1OEJCRVx1NzY4NFx1NTIxOVx1NjYzRVx1NzkzQVx1NEUzQVx1N0E3QVx1RkYwOVx1MzAwMiAqL1xyXG4gIHBhc3N3b3JkQXV0bzogYm9vbGVhblxyXG59XHJcblxyXG4vKiogXHU2M0QyXHU0RUY2XHU1MTY4XHU5MEU4XHU5MTREXHU3RjZFXHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgTHVtYUNvbmZpZyB7XHJcbiAgLyoqIFx1NjczQVx1NTY2OFx1NEVCQSBRUSBcdTUzRjdcdUZGMUJcdTc1MjhcdTY3NjVcdTU3MjggU25vd0x1bWEgXHU5MUNDXHU4QkE0XHU1MUZBXHU4QkU1XHU2Q0U4XHU1MTY1XHU1NEVBXHU0RTJBIFFRIFx1OEZEQlx1N0EwQlx1MzAwMiAqL1xyXG4gIGJvdFFROiBzdHJpbmdcclxuICAvKiogXHU0RTNCXHU0RUJBIFFRIFx1NTNGN1x1RkYxQlx1Njc0M1x1OTY1MFx1NTIyNFx1NjVBRFx1NzUyOFx1RkYwQ1x1NjNEMlx1NEVGNlx1NTNFQVx1NjcwRFx1NTJBMVx1OEZEOVx1NEUyQVx1NTNGN1x1MzAwMiAqL1xyXG4gIHVzZXJRUTogc3RyaW5nXHJcbiAgLyoqIFx1NjNEMlx1NEVGNlx1ODhDNVx1OEY3RFx1RkYwOD0gXHU1NDJGXHU1MkE4IERTSFx1RkYwOVx1NjVGNlx1NzUyOFx1NURGMlx1NEZERFx1NUI1OFx1NzY4NFx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1ODFFQVx1NTJBOFx1NjNBNVx1NTE2NVx1RkYxQlx1OTc2Mlx1Njc3Rlx1NUYwMFx1NTE3M1x1RkYwQ1x1OUVEOFx1OEJBNFx1NTE3M1x1MzAwMiAqL1xyXG4gIGF1dG9BdHRhY2g6IGJvb2xlYW5cclxuICBzbm93bHVtYTogU25vd0x1bWFDb25maWdcclxufVxyXG5cclxuLyoqIFx1OUVEOFx1OEJBNFx1OTE0RFx1N0Y2RVx1RkYxQVx1NTE2OFx1OTBFOFx1NEUzQVx1N0E3QVx1MzAwMlx1N0E3QVx1NzZFRVx1NUY1NSA9IFx1NkNBMVx1ODhDNSBTbm93THVtYVx1MzAwMiAqL1xyXG5leHBvcnQgY29uc3QgREVGQVVMVF9DT05GSUc6IEx1bWFDb25maWcgPSB7XHJcbiAgYm90UVE6ICcnLFxyXG4gIHVzZXJRUTogJycsXHJcbiAgYXV0b0F0dGFjaDogZmFsc2UsXHJcbiAgc25vd2x1bWE6IHsgZGlyOiAnJywgYXV0b1N0YXJ0OiBmYWxzZSwgd2VidWlQb3J0OiA1MDk5LCB3ZWJ1aVBhc3N3b3JkOiAnJywgcGFzc3dvcmRBdXRvOiBmYWxzZSB9LFxyXG59XHJcblxyXG4vKipcclxuICogXHU2MjhBXHU2NzJBXHU3N0U1XHU1MDNDXHU2NTM2XHU3QTg0XHU2MjEwXHU1QjU3XHU3QjI2XHU0RTMyXHVGRjA4XHU1M0JCXHU2Mzg5XHU5OTk2XHU1QzNFXHU3QTdBXHU3NjdEXHVGRjA5XHVGRjBDXHU5NzVFXHU1QjU3XHU3QjI2XHU0RTMyXHU0RTAwXHU1RjhCXHU1RjUzXHU3QTdBXHUzMDAyXHJcbiAqIEBwYXJhbSB2YWx1ZSBcdTU5MTZcdTkwRThcdTRGMjBcdThGREJcdTY3NjVcdTc2ODRcdTUwM0NcdTMwMDJcclxuICogQHJldHVybnMgXHU2NTM2XHU3QTg0XHU1NDBFXHU3Njg0XHU1QjU3XHU3QjI2XHU0RTMyXHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiBhc1N0cmluZyh2YWx1ZTogdW5rbm93bik6IHN0cmluZyB7XHJcbiAgcmV0dXJuIHR5cGVvZiB2YWx1ZSA9PT0gJ3N0cmluZycgPyB2YWx1ZS50cmltKCkgOiAnJ1xyXG59XHJcblxyXG4vKipcclxuICogXHU2MjhBXHU2NzJBXHU3N0U1XHU1MDNDXHU2NTM2XHU3QTg0XHU2MjEwXHU1RTAzXHU1QzE0XHVGRjA4XHU1M0VBXHU2NzA5XHU3NzFGXHU2QjYzXHU3Njg0IHRydWUgLyBmYWxzZSBcdTYyNERcdTdCOTdcdTY1NzBcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIHZhbHVlIFx1NTkxNlx1OTBFOFx1NEYyMFx1OEZEQlx1Njc2NVx1NzY4NFx1NTAzQ1x1MzAwMlxyXG4gKiBAcGFyYW0gZmFsbGJhY2sgXHU0RTBEXHU2NjJGXHU1RTAzXHU1QzE0XHU2NUY2XHU3NTI4XHU3Njg0XHU5RUQ4XHU4QkE0XHU1MDNDXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NjUzNlx1N0E4NFx1NTQwRVx1NzY4NFx1NUUwM1x1NUMxNFx1MzAwMlxyXG4gKi9cclxuZnVuY3Rpb24gYXNCb29sZWFuKHZhbHVlOiB1bmtub3duLCBmYWxsYmFjazogYm9vbGVhbik6IGJvb2xlYW4ge1xyXG4gIHJldHVybiB0eXBlb2YgdmFsdWUgPT09ICdib29sZWFuJyA/IHZhbHVlIDogZmFsbGJhY2tcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NjI4QVx1NjcyQVx1NzdFNVx1NTAzQ1x1NjUzNlx1N0E4NFx1NjIxMFx1NTQwOFx1NkNENVx1N0FFRlx1NTNFM1x1NTNGN1x1RkYwODFcdTIwMTM2NTUzNVx1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gdmFsdWUgXHU1OTE2XHU5MEU4XHU0RjIwXHU4RkRCXHU2NzY1XHU3Njg0XHU1MDNDXHVGRjA4XHU2NTcwXHU1QjU3XHU2MjE2XHU2NTcwXHU1QjU3XHU1QjU3XHU3QjI2XHU0RTMyXHVGRjA5XHUzMDAyXHJcbiAqIEBwYXJhbSBmYWxsYmFjayBcdTRFMERcdTU0MDhcdTZDRDVcdTY1RjZcdTc1MjhcdTc2ODRcdTlFRDhcdThCQTRcdTdBRUZcdTUzRTNcdTMwMDJcclxuICogQHJldHVybnMgXHU2NTM2XHU3QTg0XHU1NDBFXHU3Njg0XHU3QUVGXHU1M0UzXHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiBhc1BvcnQodmFsdWU6IHVua25vd24sIGZhbGxiYWNrOiBudW1iZXIpOiBudW1iZXIge1xyXG4gIGNvbnN0IHBhcnNlZCA9IHR5cGVvZiB2YWx1ZSA9PT0gJ251bWJlcicgPyB2YWx1ZSA6IHR5cGVvZiB2YWx1ZSA9PT0gJ3N0cmluZycgPyBOdW1iZXIodmFsdWUpIDogTnVtYmVyLk5hTlxyXG4gIHJldHVybiBOdW1iZXIuaXNJbnRlZ2VyKHBhcnNlZCkgJiYgcGFyc2VkID4gMCAmJiBwYXJzZWQgPCA2NTUzNiA/IHBhcnNlZCA6IGZhbGxiYWNrXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTYyOEFcdTU5MTZcdTkwRThcdTY1NzBcdTYzNkVcdTY1MzZcdTdBODRcdTYyMTBcdTkxNERcdTdGNkVcdTVCRjlcdThDNjFcdUZGMENcdTdGM0FcdTVCNTdcdTZCQjVcdTU4NkJcdTlFRDhcdThCQTRcdTUwM0NcdTMwMDJcclxuICogXHU3NTI4XHU0RThFXHUzMDBDXHU4QkZCXHU2NTg3XHU0RUY2XHUzMDBEXHU1NDhDXHUzMDBDXHU4QkZCXHU5NzYyXHU2NzdGXHU2M0QwXHU0RUE0XHU3Njg0IEpTT05cdTMwMERcdTRFMjRcdTU5MDRcdTMwMDJcclxuICogQHBhcmFtIHJhdyBcdTY3MkFcdTc3RTVcdTdFRDNcdTY3ODRcdTMwMDJcclxuICogQHJldHVybnMgXHU1QjhDXHU2NTc0XHU5MTREXHU3RjZFXHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gbm9ybWFsaXplQ29uZmlnKHJhdzogdW5rbm93bik6IEx1bWFDb25maWcge1xyXG4gIGNvbnN0IHNyYyA9IChyYXcgJiYgdHlwZW9mIHJhdyA9PT0gJ29iamVjdCcgPyByYXcgOiB7fSkgYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj5cclxuICBjb25zdCBzbm93bHVtYSA9IChzcmMuc25vd2x1bWEgJiYgdHlwZW9mIHNyYy5zbm93bHVtYSA9PT0gJ29iamVjdCcgPyBzcmMuc25vd2x1bWEgOiB7fSkgYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj5cclxuICBjb25zdCBhdXRvU3RhcnQgPSBhc0Jvb2xlYW4oc25vd2x1bWEuYXV0b1N0YXJ0LCBERUZBVUxUX0NPTkZJRy5zbm93bHVtYS5hdXRvU3RhcnQpXHJcbiAgcmV0dXJuIHtcclxuICAgIGJvdFFROiBhc1N0cmluZyhzcmMuYm90UVEpLFxyXG4gICAgdXNlclFROiBhc1N0cmluZyhzcmMudXNlclFRKSxcclxuICAgIC8vIFx1ODFFQVx1NTJBOFx1NjNBNVx1NTE2NVx1NEY5RFx1OEQ1NiBTbm93THVtYSBcdTU3MjhcdThGRDBcdTg4NENcdUZGMUFcdTZDQTFcdTVGMDBcdTgxRUFcdTUyQThcdTU0MkZcdTUyQThcdTY1RjZcdThGRDlcdTRFMkFcdTVGMDBcdTUxNzNcdTZDQTFcdTY3MDlcdTYxMEZcdTRFNDlcdUZGMENcdTdFREZcdTRFMDBcdTY1MzZcdTYyMTAgZmFsc2VcclxuICAgIGF1dG9BdHRhY2g6IGF1dG9TdGFydCA/IGFzQm9vbGVhbihzcmMuYXV0b0F0dGFjaCwgREVGQVVMVF9DT05GSUcuYXV0b0F0dGFjaCkgOiBmYWxzZSxcclxuICAgIHNub3dsdW1hOiB7XHJcbiAgICAgIGRpcjogYXNTdHJpbmcoc25vd2x1bWEuZGlyKSxcclxuICAgICAgYXV0b1N0YXJ0LFxyXG4gICAgICB3ZWJ1aVBvcnQ6IGFzUG9ydChzbm93bHVtYS53ZWJ1aVBvcnQsIERFRkFVTFRfQ09ORklHLnNub3dsdW1hLndlYnVpUG9ydCksXHJcbiAgICAgIHdlYnVpUGFzc3dvcmQ6IGFzU3RyaW5nKHNub3dsdW1hLndlYnVpUGFzc3dvcmQpLFxyXG4gICAgICBwYXNzd29yZEF1dG86IGFzQm9vbGVhbihzbm93bHVtYS5wYXNzd29yZEF1dG8sIERFRkFVTFRfQ09ORklHLnNub3dsdW1hLnBhc3N3b3JkQXV0byksXHJcbiAgICB9LFxyXG4gIH1cclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NzUyOFx1OTc2Mlx1Njc3Rlx1NjNEMFx1NEVBNFx1NzY4NFx1ODg2NVx1NEUwMVx1ODk4Nlx1NzZENlx1NzNCMFx1NjcwOVx1OTE0RFx1N0Y2RVx1RkYxQVx1NTNFQVx1OEJBNFx1NTFGQVx1NzNCMFx1NEUxNFx1NjYyRlx1NUI1N1x1N0IyNlx1NEUzMlx1NzY4NFx1NUI1N1x1NkJCNVx1RkYwQ1x1NTE3Nlx1NEY1OVx1NEZERFx1NjMwMVx1NTM5Rlx1NTAzQ1x1MzAwMlxyXG4gKiBAcGFyYW0gYmFzZSBcdTczQjBcdTY3MDlcdTkxNERcdTdGNkVcdTMwMDJcclxuICogQHBhcmFtIHBhdGNoIFx1OTc2Mlx1Njc3Rlx1NjNEMFx1NEVBNFx1NzY4NFx1NjcyQVx1NzdFNVx1N0VEM1x1Njc4NFx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTU0MDhcdTVFNzZcdTU0MEVcdTc2ODRcdTY1QjBcdTkxNERcdTdGNkVcdUZGMDhcdTRFMERcdTUxOTlcdTc2RDhcdUZGMDlcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBtZXJnZUNvbmZpZyhiYXNlOiBMdW1hQ29uZmlnLCBwYXRjaDogdW5rbm93bik6IEx1bWFDb25maWcge1xyXG4gIGNvbnN0IHNyYyA9IChwYXRjaCAmJiB0eXBlb2YgcGF0Y2ggPT09ICdvYmplY3QnID8gcGF0Y2ggOiB7fSkgYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj5cclxuICBjb25zdCBwaWNrID0gKG9iajogUmVjb3JkPHN0cmluZywgdW5rbm93bj4sIGtleTogc3RyaW5nLCBmYWxsYmFjazogc3RyaW5nKTogc3RyaW5nID0+IHtcclxuICAgIGNvbnN0IHZhbHVlID0gb2JqW2tleV1cclxuICAgIHJldHVybiB0eXBlb2YgdmFsdWUgPT09ICdzdHJpbmcnID8gdmFsdWUudHJpbSgpIDogZmFsbGJhY2tcclxuICB9XHJcbiAgY29uc3QgcGlja0Jvb2xlYW4gPSAob2JqOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiwga2V5OiBzdHJpbmcsIGZhbGxiYWNrOiBib29sZWFuKTogYm9vbGVhbiA9PiB7XHJcbiAgICBjb25zdCB2YWx1ZSA9IG9ialtrZXldXHJcbiAgICByZXR1cm4gdHlwZW9mIHZhbHVlID09PSAnYm9vbGVhbicgPyB2YWx1ZSA6IGZhbGxiYWNrXHJcbiAgfVxyXG4gIGNvbnN0IHBpY2tQb3J0ID0gKG9iajogUmVjb3JkPHN0cmluZywgdW5rbm93bj4sIGtleTogc3RyaW5nLCBmYWxsYmFjazogbnVtYmVyKTogbnVtYmVyID0+IHtcclxuICAgIHJldHVybiBhc1BvcnQob2JqW2tleV0sIGZhbGxiYWNrKVxyXG4gIH1cclxuICBjb25zdCBzbm93bHVtYSA9IChzcmMuc25vd2x1bWEgJiYgdHlwZW9mIHNyYy5zbm93bHVtYSA9PT0gJ29iamVjdCcgPyBzcmMuc25vd2x1bWEgOiB7fSkgYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj5cclxuICBjb25zdCBhdXRvU3RhcnQgPSBwaWNrQm9vbGVhbihzbm93bHVtYSwgJ2F1dG9TdGFydCcsIGJhc2Uuc25vd2x1bWEuYXV0b1N0YXJ0KVxyXG4gIHJldHVybiB7XHJcbiAgICBib3RRUTogcGljayhzcmMsICdib3RRUScsIGJhc2UuYm90UVEpLFxyXG4gICAgdXNlclFROiBwaWNrKHNyYywgJ3VzZXJRUScsIGJhc2UudXNlclFRKSxcclxuICAgIC8vIFx1ODFFQVx1NTJBOFx1NjNBNVx1NTE2NVx1NEY5RFx1OEQ1NiBTbm93THVtYSBcdTU3MjhcdThGRDBcdTg4NENcdUZGMUFcdTZDQTFcdTVGMDBcdTgxRUFcdTUyQThcdTU0MkZcdTUyQThcdTY1RjZcdThGRDlcdTRFMkFcdTVGMDBcdTUxNzNcdTZDQTFcdTY3MDlcdTYxMEZcdTRFNDlcdUZGMENcdTdFREZcdTRFMDBcdTY1MzZcdTYyMTAgZmFsc2VcclxuICAgIGF1dG9BdHRhY2g6IGF1dG9TdGFydCA/IHBpY2tCb29sZWFuKHNyYywgJ2F1dG9BdHRhY2gnLCBiYXNlLmF1dG9BdHRhY2gpIDogZmFsc2UsXHJcbiAgICBzbm93bHVtYToge1xyXG4gICAgICBkaXI6IHBpY2soc25vd2x1bWEsICdkaXInLCBiYXNlLnNub3dsdW1hLmRpciksXHJcbiAgICAgIGF1dG9TdGFydCxcclxuICAgICAgd2VidWlQb3J0OiBwaWNrUG9ydChzbm93bHVtYSwgJ3dlYnVpUG9ydCcsIGJhc2Uuc25vd2x1bWEud2VidWlQb3J0KSxcclxuICAgICAgd2VidWlQYXNzd29yZDogcGljayhzbm93bHVtYSwgJ3dlYnVpUGFzc3dvcmQnLCBiYXNlLnNub3dsdW1hLndlYnVpUGFzc3dvcmQpLFxyXG4gICAgICBwYXNzd29yZEF1dG86IHBpY2tCb29sZWFuKHNub3dsdW1hLCAncGFzc3dvcmRBdXRvJywgYmFzZS5zbm93bHVtYS5wYXNzd29yZEF1dG8pLFxyXG4gICAgfSxcclxuICB9XHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdThCRkJcdTkxNERcdTdGNkVcdUZGMUFcdTY1ODdcdTRFRjZcdTRFMERcdTVCNThcdTU3MjhcdTYyMTZcdTVCNTdcdTZCQjVcdTU3NEZcdTRFODZcdTkwRkRcdTkwMDBcdTU2REVcdTlFRDhcdThCQTRcdTUwM0NcdTMwMDJcclxuICogQHJldHVybnMgXHU1QjhDXHU2NTc0XHU5MTREXHU3RjZFXHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gbG9hZENvbmZpZygpOiBMdW1hQ29uZmlnIHtcclxuICByZXR1cm4gbm9ybWFsaXplQ29uZmlnKHJlYWRKc29uPHVua25vd24+KGNvbmZpZ0ZpbGUoKSwgREVGQVVMVF9DT05GSUcpKVxyXG59XHJcblxyXG4vKipcclxuICogXHU1MTk5XHU5MTREXHU3RjZFXHVGRjFBXHU1MTQ4XHU2NTM2XHU3QTg0XHU1MThEXHU4NDNEXHU3NkQ4XHVGRjBDXHU0RkREXHU4QkMxXHU3OEMxXHU3NkQ4XHU0RTBBXHU2QzM4XHU4RkRDXHU2NjJGXHU1QjhDXHU2NTc0XHU3RUQzXHU2Nzg0XHUzMDAyXHJcbiAqIEBwYXJhbSBuZXh0IFx1NUY4NVx1NEZERFx1NUI1OFx1NzY4NFx1OTE0RFx1N0Y2RVx1RkYwOFx1NTNFRlx1NEVFNVx1NjYyRlx1NEVGQlx1NjEwRlx1N0VEM1x1Njc4NFx1RkYwOVx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTVCOUVcdTk2NDVcdTUxOTlcdThGREJcdTUzQkJcdTc2ODRcdTkxNERcdTdGNkVcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBzYXZlQ29uZmlnKG5leHQ6IHVua25vd24pOiBMdW1hQ29uZmlnIHtcclxuICBjb25zdCBjb25maWcgPSBub3JtYWxpemVDb25maWcobmV4dClcclxuICB3cml0ZUpzb24oY29uZmlnRmlsZSgpLCBjb25maWcpXHJcbiAgcmV0dXJuIGNvbmZpZ1xyXG59XHJcbiIsICIvLyBMdW1hIFx1MDBCNyBPbmVCb3QgdjExIEhUVFAgXHU1MkE4XHU0RjVDXHVGRjFBXHU3NkY0XHU4RkRFIFNub3dMdW1hIFx1NzY4NCBIVFRQIFx1NjNBNVx1NTNFM1x1NTNEMVx1NkQ4OFx1NjA2Rlx1MzAwMlxyXG4vL1xyXG4vLyBcdThGRDlcdTkxQ0NcdTRFMERcdTVFRkEgV2ViU29ja2V0IFx1OEZERVx1NjNBNVx1RkYwOFx1NEU4Qlx1NEVGNlx1OEJBMlx1OTYwNVx1OEZEOFx1NkNBMVx1OTFDRFx1NTE5OVx1RkYwOVx1RkYwQ1x1NTNFQVx1NTA1QVx1MzAwQ1x1OEMwM1x1NEUwMFx1NkIyMVx1NTJBOFx1NEY1Q1x1MzAwMVx1NzcwQlx1OEZENFx1NTZERVx1NTAzQ1x1MzAwRFx1OEZEOVx1NEUwMFx1NEVGNlx1NEU4Qlx1MzAwMlxyXG4vLyBcdTU3MzBcdTU3NDBcdTRFMEUgdG9rZW4gXHU2NzY1XHU4MUVBIFNub3dMdW1hIFx1NzY4NFx1OTE0RFx1N0Y2RVx1RkYwOFx1ODlDMSBzbm93bHVtYS9kZXRlY3QudHMgXHU3Njg0IHJlYWRPbmVCb3RFbmRwb2ludFx1RkYwOVx1MzAwMlxyXG5cclxuaW1wb3J0IHR5cGUgeyBPbmVCb3RFbmRwb2ludCB9IGZyb20gJy4vdHlwZXMuanMnXHJcblxyXG4vKipcclxuICogXHU4QzAzXHU0RTAwXHU2QjIxIE9uZUJvdCBIVFRQIFx1NTJBOFx1NEY1Q1x1MzAwMlxyXG4gKiBAcGFyYW0gZW5kcG9pbnQgXHU3RjUxXHU1MTczXHU1NzMwXHU1NzQwXHVGRjA4XHU1RkM1XHU5ODdCXHU2NzA5IGh0dHBVcmxcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIGFjdGlvbiBcdTUyQThcdTRGNUNcdTU0MERcdUZGMENcdTRGOEJcdTU5ODIgc2VuZF9wcml2YXRlX21zZ1x1MzAwMlxyXG4gKiBAcGFyYW0gcGF5bG9hZCBcdTUyQThcdTRGNUNcdTUzQzJcdTY1NzBcdTMwMDJcclxuICogQHBhcmFtIHRpbWVvdXRNcyBcdThEODVcdTY1RjZcdUZGMDhcdTZCRUJcdTc5RDJcdUZGMDlcdTMwMDJcclxuICogQHJldHVybnMgXHU3RjUxXHU1MTczXHU4RkQ0XHU1NkRFXHU3Njg0IEpTT05cdUZGMUJcdThGREVcdTRFMERcdTRFMEEgLyBcdTRFMERcdTY2MkYgSlNPTiBcdTY1RjZcdTYyOUJcdTk1MTlcdTMwMDJcclxuICovXHJcbmV4cG9ydCBhc3luYyBmdW5jdGlvbiBjYWxsQWN0aW9uKFxyXG4gIGVuZHBvaW50OiBPbmVCb3RFbmRwb2ludCxcclxuICBhY3Rpb246IHN0cmluZyxcclxuICBwYXlsb2FkOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPixcclxuICB0aW1lb3V0TXM6IG51bWJlcixcclxuKTogUHJvbWlzZTxSZWNvcmQ8c3RyaW5nLCB1bmtub3duPj4ge1xyXG4gIGNvbnN0IGhlYWRlcnM6IFJlY29yZDxzdHJpbmcsIHN0cmluZz4gPSB7ICdjb250ZW50LXR5cGUnOiAnYXBwbGljYXRpb24vanNvbicgfVxyXG4gIGlmIChlbmRwb2ludC5odHRwVG9rZW4pIGhlYWRlcnMuYXV0aG9yaXphdGlvbiA9IGBCZWFyZXIgJHtlbmRwb2ludC5odHRwVG9rZW59YFxyXG4gIGNvbnN0IHJlc3BvbnNlID0gYXdhaXQgZmV0Y2goYCR7ZW5kcG9pbnQuaHR0cFVybC5yZXBsYWNlKC9cXC8rJC8sICcnKX0vJHthY3Rpb259YCwge1xyXG4gICAgbWV0aG9kOiAnUE9TVCcsXHJcbiAgICBoZWFkZXJzLFxyXG4gICAgYm9keTogSlNPTi5zdHJpbmdpZnkocGF5bG9hZCksXHJcbiAgICBzaWduYWw6IEFib3J0U2lnbmFsLnRpbWVvdXQodGltZW91dE1zKSxcclxuICB9KVxyXG4gIGNvbnN0IHRleHQgPSBhd2FpdCByZXNwb25zZS50ZXh0KClcclxuICB0cnkge1xyXG4gICAgY29uc3QganNvbiA9IEpTT04ucGFyc2UodGV4dCkgYXMgdW5rbm93blxyXG4gICAgcmV0dXJuIGpzb24gJiYgdHlwZW9mIGpzb24gPT09ICdvYmplY3QnID8gKGpzb24gYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj4pIDoge31cclxuICB9IGNhdGNoIHtcclxuICAgIHRocm93IG5ldyBFcnJvcihgSFRUUCAke3Jlc3BvbnNlLnN0YXR1c31cdUZGMUFcdTdGNTFcdTUxNzNcdThGRDRcdTU2REVcdTc2ODRcdTRFMERcdTY2MkYgSlNPTmApXHJcbiAgfVxyXG59XHJcblxyXG4vKipcclxuICogXHU1M0Q2XHU3RjUxXHU1MTczXHU1NENEXHU1RTk0XHU5MUNDXHU3Njg0XHU0RTAwXHU1M0U1XHU4QkREXHVGRjA4XHU1OTMxXHU4RDI1XHU2NUY2XHU3RUQ5XHU0RTNCXHU0RUJBXHU3NzBCXHVGRjA5XHUzMDAyXHJcbiAqIEBwYXJhbSBqc29uIFx1N0Y1MVx1NTE3M1x1NTRDRFx1NUU5NFx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdThCRjRcdTY2MEVcdTY1ODdcdTVCNTdcdUZGMUJcdTdGNTFcdTUxNzNcdTZDQTFcdTdFRDlcdTVDMzFcdTc1MjhcdTkwMUFcdTc1MjhcdTYzQUFcdThGOUVcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBmYWlsVGV4dChqc29uOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPik6IHN0cmluZyB7XHJcbiAgY29uc3QgbWVzc2FnZSA9IHR5cGVvZiBqc29uLm1lc3NhZ2UgPT09ICdzdHJpbmcnID8ganNvbi5tZXNzYWdlIDogJydcclxuICBjb25zdCB3b3JkaW5nID0gdHlwZW9mIGpzb24ud29yZGluZyA9PT0gJ3N0cmluZycgPyBqc29uLndvcmRpbmcgOiAnJ1xyXG4gIHJldHVybiBtZXNzYWdlIHx8IHdvcmRpbmcgfHwgJ1x1N0Y1MVx1NTE3M1x1NkNBMVx1NjcwOVx1OEJGNFx1NjYwRVx1NTM5Rlx1NTZFMCdcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NjI4QVx1NTM5Rlx1NTlDQlx1OTUxOVx1OEJFRlx1NjJGQ1x1NjIxMFx1NEUwMFx1ODg0Q1x1NTNFRlx1OEJGQlx1NjU4N1x1NjcyQ1x1RkYxQVx1NUUyNlx1OTUxOVx1OEJFRlx1N0M3Qlx1NTc4Qlx1MzAwMVx1NkQ4OFx1NjA2Rlx1NTQ4QyBjYXVzZVx1RkYwOGZldGNoIFx1NzY4NFx1NzcxRlx1NUI5RVx1NTM5Rlx1NTZFMFx1ODVDRlx1NTcyOCBjYXVzZSBcdTkxQ0NcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIGVycm9yIGNhdGNoIFx1NTIzMFx1NzY4NFx1NEVGQlx1NjEwRlx1NTAzQ1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTRFMDBcdTg4NENcdThCRjRcdTY2MEVcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBlcnJvckRldGFpbChlcnJvcjogdW5rbm93bik6IHN0cmluZyB7XHJcbiAgaWYgKCEoZXJyb3IgaW5zdGFuY2VvZiBFcnJvcikpIHJldHVybiBTdHJpbmcoZXJyb3IpXHJcbiAgY29uc3QgY2F1c2UgPSAoZXJyb3IgYXMgeyBjYXVzZT86IHVua25vd24gfSkuY2F1c2VcclxuICBjb25zdCBjYXVzZVRleHQgPSBjYXVzZSBpbnN0YW5jZW9mIEVycm9yID8gY2F1c2UubWVzc2FnZSA6IGNhdXNlID8gU3RyaW5nKGNhdXNlKSA6ICcnXHJcbiAgcmV0dXJuIGNhdXNlVGV4dCA/IGAke2Vycm9yLm5hbWV9OiAke2Vycm9yLm1lc3NhZ2V9XHVGRjA4XHU1MzlGXHU1NkUwXHVGRjFBJHtjYXVzZVRleHR9XHVGRjA5YCA6IGAke2Vycm9yLm5hbWV9OiAke2Vycm9yLm1lc3NhZ2V9YFxyXG59XHJcbiIsICIvLyBMdW1hIFx1MDBCNyBTbm93THVtYSBcdTY4QzBcdTZENEJcdUZGMUFcdTRFM0JcdTRFQkFcdTgxRUFcdTVERjFcdTg5RTNcdTUzOEJcdTU5N0RcdTc2ODRcdTkwQTNcdTRFRkRcdTU3MjhcdTRFMERcdTU3MjhcdTMwMDFcdTVCODNcdTc2ODQgT25lQm90IFx1N0FFRlx1NTNFM1x1NTQ4QyB0b2tlbiBcdTY2MkZcdTU5MUFcdTVDMTFcdTMwMDFcdTdGNTFcdTUxNzNcdTZEM0JcdTZDQTFcdTZEM0JcdTMwMDJcclxuLy9cclxuLy8gXHU1M0VBXHUzMDBDXHU3NzBCXHUzMDBEXHU0RTBEXHUzMDBDXHU3QkExXHUzMDBEXHVGRjFBXHU0RTBEXHU0RTBCXHU4RjdEXHUzMDAxXHU0RTBEXHU4OUUzXHU1MzhCXHUzMDAxXHU0RTBEXHU1NDJGXHU1MkE4XHUzMDAxXHU0RTBEXHU2NkZGXHU0RTNCXHU0RUJBXHU1NDBDXHU2MTBGXHU1MzRGXHU4QkFFXHVGRjA4RVVMQSA1LjQgXHU3Njg0XHU4RkI5XHU3NTRDXHVGRjA5XHUzMDAyXHJcbi8vIFx1NTQyRlx1NTA1Q1x1MzAwMVx1NkNFOFx1NTE2NVx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1NjUzRVx1NTcyOCBtYW5hZ2VyLnRzXHVGRjA4XHU0RTBCXHU0RTAwXHU5NjM2XHU2QkI1XHVGRjA5XHVGRjBDXHU4RkQ5XHU5MUNDXHU1M0VBXHU2M0QwXHU0RjlCXHU2NzAwXHU1QzBGXHU4RkRFXHU2M0E1XHU5NUVEXHU3M0FGXHU4OTgxXHU3NTI4XHU3Njg0XHU4QkZCXHU4MEZEXHU1MjlCXHUzMDAyXHJcblxyXG5pbXBvcnQgbmV0IGZyb20gJ25vZGU6bmV0J1xyXG5pbXBvcnQgeyBleGlzdHNTeW5jLCByZWFkRmlsZVN5bmMgfSBmcm9tICdub2RlOmZzJ1xyXG5pbXBvcnQgeyBqb2luIH0gZnJvbSAnbm9kZTpwYXRoJ1xyXG5cclxuaW1wb3J0IHsgcmVnaXN0ZXJTZWNyZXQgfSBmcm9tICcuLi8uLi9jb3JlL3JlZGFjdC5qcydcclxuaW1wb3J0IHR5cGUgeyBPbmVCb3RFbmRwb2ludCB9IGZyb20gJy4uL3R5cGVzLmpzJ1xyXG5cclxuLyoqIFNub3dMdW1hIFx1NzY4NFx1NEUwQlx1OEY3RFx1NTczMFx1NTc0MFx1RkYxQVx1OTc2Mlx1Njc3Rlx1NEUwQVx1N0VEOVx1NEUzQlx1NEVCQVx1NjMwN1x1OERFRlx1NzUyOFx1MzAwMiAqL1xyXG5leHBvcnQgY29uc3QgRE9XTkxPQURfUEFHRSA9ICdodHRwczovL2dpdGh1Yi5jb20vU25vd0x1bWEvU25vd0x1bWEvcmVsZWFzZXMvbGF0ZXN0J1xyXG5cclxuLyoqIFx1NUI4OVx1ODhDNVx1NjhDMFx1NkQ0Qlx1N0VEM1x1Njc5Q1x1RkYxQVx1NUI1N1x1NkJCNVx1NjA1Mlx1NUI5QVx1NUI1OFx1NTcyOFx1RkYwQ1x1ODhDNVx1NkNBMVx1ODhDNVx1NzcwQiBpbnN0YWxsZWRcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBJbnN0YWxsSW5mbyB7XHJcbiAgLyoqIFx1NzZFRVx1NUY1NVx1OTFDQ1x1NjcwOVx1NkNBMVx1NjcwOSBpbmRleC5tanNcdTMwMDIgKi9cclxuICBpbnN0YWxsZWQ6IGJvb2xlYW5cclxuICAvKiogXHU2Q0ExXHU4OEM1IC8gXHU4OEM1XHU1Rjk3XHU0RTBEXHU1QkY5XHU3Njg0XHU1MzlGXHU1NkUwXHVGRjFCXHU4OEM1XHU1OTdEXHU0RTg2XHU2NjJGXHU3QTdBXHU0RTMyXHUzMDAyICovXHJcbiAgcmVhc29uOiBzdHJpbmdcclxuICAvKiogXHU4OUM0XHU4MzAzXHU1MzE2XHU1NDBFXHU3Njg0XHU3NkVFXHU1RjU1XHU4REVGXHU1Rjg0XHUzMDAyICovXHJcbiAgZGlyOiBzdHJpbmdcclxuICAvKiogXHU1MTY1XHU1M0UzXHU2NTg3XHU0RUY2XHU3RUREXHU1QkY5XHU4REVGXHU1Rjg0XHUzMDAyICovXHJcbiAgZW50cnk6IHN0cmluZ1xyXG4gIC8qKiBcdTgxRUFcdTVFMjZcdTc2ODQgbm9kZS5leGVcdUZGMUJcdTdBN0EgPSBcdTc1MjhcdTVCQkZcdTRFM0JcdThGREJcdTdBMEJcdTc2ODQgTm9kZSBcdTU0MkZcdTUyQThcdTMwMDIgKi9cclxuICBub2RlRXhlOiBzdHJpbmdcclxuICAvKiogXHU3MjQ4XHU2NzJDXHU1M0Y3XHVGRjBDXHU4QkZCXHU0RTBEXHU1MjMwXHU1QzMxXHU2NjJGICc/J1x1MzAwMiAqL1xyXG4gIHZlcnNpb246IHN0cmluZ1xyXG59XHJcblxyXG4vKiogXHU0RUNFIFNub3dMdW1hIFx1OTE0RFx1N0Y2RVx1OTFDQ1x1OEJGQlx1NTFGQVx1Njc2NVx1NzY4NFx1N0Y1MVx1NTE3M1x1NTczMFx1NTc0MFx1RkYwOFx1NUUyNiBmb3VuZCBcdTg4NjhcdTc5M0FcdTgxRjNcdTVDMTFcdThCRkJcdTUyMzBcdTRFMDBcdTRFMkFcdUZGMDlcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBEZXRlY3RlZEVuZHBvaW50IGV4dGVuZHMgT25lQm90RW5kcG9pbnQge1xyXG4gIGZvdW5kOiBib29sZWFuXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdThCRkIgSlNPTiBcdTY1ODdcdTRFRjZcdUZGMENcdTU3NEZcdTYzODlcdTVDMzFcdThGRDRcdTU2REUgbnVsbFx1RkYwOFNub3dMdW1hIFx1NzY4NFx1OTE0RFx1N0Y2RVx1NTNFRlx1ODBGRFx1ODhBQlx1NEVCQVx1NjI0Qlx1NjUzOVx1OEZDN1x1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gZmlsZSBcdTY1ODdcdTRFRjZcdThERUZcdTVGODRcdTMwMDJcclxuICogQHJldHVybnMgXHU4OUUzXHU2NzkwXHU3RUQzXHU2NzlDXHU2MjE2IG51bGxcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIHJlYWRKc29uU2FmZShmaWxlOiBzdHJpbmcpOiB1bmtub3duIHtcclxuICB0cnkge1xyXG4gICAgbGV0IHRleHQgPSByZWFkRmlsZVN5bmMoZmlsZSwgJ3V0ZjgnKVxyXG4gICAgaWYgKHRleHQuY2hhckNvZGVBdCgwKSA9PT0gMHhmZWZmKSB0ZXh0ID0gdGV4dC5zbGljZSgxKVxyXG4gICAgcmV0dXJuIEpTT04ucGFyc2UodGV4dClcclxuICB9IGNhdGNoIHtcclxuICAgIHJldHVybiBudWxsXHJcbiAgfVxyXG59XHJcblxyXG4vKipcclxuICogXHU1M0Q2XHU1QkY5XHU4QzYxXHU0RTBBXHU3Njg0XHU2N0QwXHU0RTJBXHU1QjUwXHU1QkY5XHU4QzYxXHVGRjA4XHU0RTBEXHU2NjJGXHU1QkY5XHU4QzYxXHU1QzMxXHU3RUQ5XHU3QTdBXHU1QkY5XHU4QzYxXHVGRjA5XHUzMDAyXHJcbiAqIEBwYXJhbSB2YWx1ZSBcdTY3MkFcdTc3RTVcdTUwM0NcdTMwMDJcclxuICogQHBhcmFtIGtleSBcdTk1MkVcdTU0MERcdTMwMDJcclxuICogQHJldHVybnMgXHU1QjUwXHU1QkY5XHU4QzYxXHVGRjBDXHU0RkREXHU4QkMxXHU1M0VGXHU1Qjg5XHU1MTY4XHU4QkZCXHU1QzVFXHU2MDI3XHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiBvYmplY3RBdCh2YWx1ZTogdW5rbm93biwga2V5OiBzdHJpbmcpOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiB7XHJcbiAgaWYgKCF2YWx1ZSB8fCB0eXBlb2YgdmFsdWUgIT09ICdvYmplY3QnKSByZXR1cm4ge31cclxuICBjb25zdCBjaGlsZCA9ICh2YWx1ZSBhcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPilba2V5XVxyXG4gIHJldHVybiBjaGlsZCAmJiB0eXBlb2YgY2hpbGQgPT09ICdvYmplY3QnID8gKGNoaWxkIGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+KSA6IHt9XHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTUzRDZcdTVCRjlcdThDNjFcdTRFMEFcdTc2ODRcdTVCNTdcdTdCMjZcdTRFMzJcdTVCNTdcdTZCQjVcdTMwMDJcclxuICogQHBhcmFtIHZhbHVlIFx1NjcyQVx1NzdFNVx1NTAzQ1x1MzAwMlxyXG4gKiBAcGFyYW0ga2V5IFx1OTUyRVx1NTQwRFx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTVCNTdcdTdCMjZcdTRFMzJcdUZGMUJcdTRFMERcdTY2MkZcdTVCNTdcdTdCMjZcdTRFMzJcdTY1RjZcdTdFRDlcdTdBN0FcdTRFMzJcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIHN0cmluZ0F0KHZhbHVlOiB1bmtub3duLCBrZXk6IHN0cmluZyk6IHN0cmluZyB7XHJcbiAgaWYgKCF2YWx1ZSB8fCB0eXBlb2YgdmFsdWUgIT09ICdvYmplY3QnKSByZXR1cm4gJydcclxuICBjb25zdCBjaGlsZCA9ICh2YWx1ZSBhcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPilba2V5XVxyXG4gIHJldHVybiB0eXBlb2YgY2hpbGQgPT09ICdzdHJpbmcnID8gY2hpbGQgOiAnJ1xyXG59XHJcblxyXG4vKipcclxuICogXHU1M0Q2XHU2NTcwXHU3RUM0XHU5MUNDXHU3QjJDXHU0RTAwXHU0RTJBXHUzMDBDZW5hYmxlIFx1NEUwRFx1NEUzQSBmYWxzZVx1MzAwRFx1NzY4NFx1NTE0M1x1N0QyMFx1RkYxQlx1OTBGRFx1NkNBMVx1NjcwOVx1NUMzMVx1OTAwMFx1NTZERVx1N0IyQ1x1NEUwMFx1NEUyQVx1NTE0M1x1N0QyMFx1MzAwMlxyXG4gKiBAcGFyYW0gbGlzdCBcdTY3MkFcdTc3RTVcdTUwM0NcdUZGMDhcdTY3MUZcdTY3MUJcdTY2MkZcdTY1NzBcdTdFQzRcdUZGMDlcdTMwMDJcclxuICogQHJldHVybnMgXHU2MjdFXHU1MjMwXHU3Njg0XHU1MTQzXHU3RDIwXHVGRjFCXHU2Q0ExXHU2NzA5XHU1MjE5IG51bGxcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIHBpY2tTZXJ2ZXIobGlzdDogdW5rbm93bik6IFJlY29yZDxzdHJpbmcsIHVua25vd24+IHwgbnVsbCB7XHJcbiAgaWYgKCFBcnJheS5pc0FycmF5KGxpc3QpKSByZXR1cm4gbnVsbFxyXG4gIGNvbnN0IGl0ZW1zID0gbGlzdC5maWx0ZXIoKGl0ZW0pOiBpdGVtIGlzIFJlY29yZDxzdHJpbmcsIHVua25vd24+ID0+IEJvb2xlYW4oaXRlbSkgJiYgdHlwZW9mIGl0ZW0gPT09ICdvYmplY3QnKVxyXG4gIHJldHVybiBpdGVtcy5maW5kKChpdGVtKSA9PiBpdGVtLmVuYWJsZSAhPT0gZmFsc2UpID8/IGl0ZW1zWzBdID8/IG51bGxcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NjhDMFx1NkQ0QiBTbm93THVtYSBcdTY2MkZcdTU0MjZcdTg4QzVcdTU5N0RcdTMwMDJcclxuICogQHBhcmFtIGRpciBcdTRFM0JcdTRFQkFcdTU4NkJcdTc2ODRcdTc2RUVcdTVGNTVcdTMwMDJcclxuICogQHJldHVybnMgXHU2OEMwXHU2RDRCXHU3RUQzXHU2NzlDXHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gZGV0ZWN0SW5zdGFsbChkaXI6IHN0cmluZyk6IEluc3RhbGxJbmZvIHtcclxuICBjb25zdCB0YXJnZXQgPSBTdHJpbmcoZGlyIHx8ICcnKS50cmltKClcclxuICBpZiAoIXRhcmdldCkgcmV0dXJuIHsgaW5zdGFsbGVkOiBmYWxzZSwgcmVhc29uOiAnXHU4RkQ4XHU2Q0ExXHU1ODZCIFNub3dMdW1hIFx1NzZFRVx1NUY1NScsIGRpcjogJycsIGVudHJ5OiAnJywgbm9kZUV4ZTogJycsIHZlcnNpb246ICcnIH1cclxuICBpZiAoL1teXFx4MDAtXFx4N2ZdLy50ZXN0KHRhcmdldCkpIHtcclxuICAgIHJldHVybiB7XHJcbiAgICAgIGluc3RhbGxlZDogZmFsc2UsXHJcbiAgICAgIHJlYXNvbjogJ1x1NzZFRVx1NUY1NVx1OTFDQ1x1NjcwOVx1NEUyRFx1NjU4N1x1RkYwQ1x1OEJGN1x1NjM2Mlx1NjIxMFx1N0VBRlx1ODJGMVx1NjU4N1x1OERFRlx1NUY4NFx1RkYwOFx1NEY4Qlx1NTk4MiBEOlxcXFxTbm93THVtYVx1RkYwOScsXHJcbiAgICAgIGRpcjogdGFyZ2V0LFxyXG4gICAgICBlbnRyeTogJycsXHJcbiAgICAgIG5vZGVFeGU6ICcnLFxyXG4gICAgICB2ZXJzaW9uOiAnJyxcclxuICAgIH1cclxuICB9XHJcbiAgY29uc3QgZW50cnkgPSBqb2luKHRhcmdldCwgJ2luZGV4Lm1qcycpXHJcbiAgaWYgKCFleGlzdHNTeW5jKGVudHJ5KSkge1xyXG4gICAgcmV0dXJuIHtcclxuICAgICAgaW5zdGFsbGVkOiBmYWxzZSxcclxuICAgICAgcmVhc29uOiBgXHU1NzI4ICR7dGFyZ2V0fSBcdTkxQ0NcdTZDQTFcdTYyN0VcdTUyMzAgaW5kZXgubWpzXHVGRjBDXHU4QkY3XHU3ODZFXHU4QkE0IFNub3dMdW1hIFx1NzZFRVx1NUY1NVx1NEY0RFx1N0Y2RWAsXHJcbiAgICAgIGRpcjogdGFyZ2V0LFxyXG4gICAgICBlbnRyeTogJycsXHJcbiAgICAgIG5vZGVFeGU6ICcnLFxyXG4gICAgICB2ZXJzaW9uOiAnJyxcclxuICAgIH1cclxuICB9XHJcbiAgY29uc3Qgbm9kZUV4ZSA9IGpvaW4odGFyZ2V0LCAnbm9kZS5leGUnKVxyXG4gIGNvbnN0IHJlbGVhc2UgPSByZWFkSnNvblNhZmUoam9pbih0YXJnZXQsICdyZWxlYXNlLmpzb24nKSlcclxuICBjb25zdCBwa2cgPSByZWFkSnNvblNhZmUoam9pbih0YXJnZXQsICdwYWNrYWdlLmpzb24nKSlcclxuICBjb25zdCB2ZXJzaW9uID0gc3RyaW5nQXQocmVsZWFzZSwgJ3ZlcnNpb24nKSB8fCBzdHJpbmdBdChwa2csICd2ZXJzaW9uJykgfHwgJz8nXHJcbiAgcmV0dXJuIHsgaW5zdGFsbGVkOiB0cnVlLCByZWFzb246ICcnLCBkaXI6IHRhcmdldCwgZW50cnksIG5vZGVFeGU6IGV4aXN0c1N5bmMobm9kZUV4ZSkgPyBub2RlRXhlIDogJycsIHZlcnNpb24gfVxyXG59XHJcblxyXG4vKipcclxuICogXHU0RUNFIFNub3dMdW1hIFx1NzY4NFx1OTE0RFx1N0Y2RVx1OTFDQ1x1OEJGQlx1NTFGQVx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1NzY4NCBPbmVCb3QgSFRUUCAvIFdTIFx1NTczMFx1NTc0MFx1NEUwRSB0b2tlblx1MzAwMlxyXG4gKiBcdTUzNTVcdTUzRjdcdTg5ODZcdTc2RDZcdTY1ODdcdTRFRjYgb25lYm90Xzx1aW4+Lmpzb24gXHU5MUNDIG1vZGU9c25hcHNob3QgXHU2NUY2XHU4ODY4XHU3OTNBXHUzMDBDXHU2NTc0XHU0RUZEXHU1RkVCXHU3MTY3XHUzMDBEXHVGRjBDXHU0RTBEXHU1MThEXHU1NDhDXHU1MTY4XHU1QzQwXHU1M0UwXHU1MkEwXHUzMDAyXHJcbiAqIEBwYXJhbSBkaXIgU25vd0x1bWEgXHU3NkVFXHU1RjU1XHUzMDAyXHJcbiAqIEBwYXJhbSB1aW4gXHU2NzNBXHU1NjY4XHU0RUJBIFFRIFx1NTNGN1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTU3MzBcdTU3NDBcdUZGMUJcdTRFMDBcdTRFMkFcdTkwRkRcdTZDQTFcdThCRkJcdTUyMzBcdTY1RjYgZm91bmQ9ZmFsc2VcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiByZWFkT25lQm90RW5kcG9pbnQoZGlyOiBzdHJpbmcsIHVpbjogc3RyaW5nKTogRGV0ZWN0ZWRFbmRwb2ludCB7XHJcbiAgY29uc3QgY2ZnRGlyID0gam9pbihTdHJpbmcoZGlyIHx8ICcnKS50cmltKCksICdjb25maWcnKVxyXG4gIGNvbnN0IGdsb2JhbCA9IHJlYWRKc29uU2FmZShqb2luKGNmZ0RpciwgJ29uZWJvdC5qc29uJykpXHJcbiAgY29uc3QgcGVyID0gcmVhZEpzb25TYWZlKGpvaW4oY2ZnRGlyLCBgb25lYm90XyR7U3RyaW5nKHVpbiB8fCAnJykudHJpbSgpfS5qc29uYCkpXHJcbiAgY29uc3Qgc25hcHNob3QgPSBzdHJpbmdBdChwZXIsICdtb2RlJykgPT09ICdzbmFwc2hvdCdcclxuICBjb25zdCBzb3VyY2VzID0gc25hcHNob3QgPyBbcGVyXSA6IFtnbG9iYWwsIHBlcl0uZmlsdGVyKChpdGVtKSA9PiBpdGVtICE9PSBudWxsKVxyXG4gIGxldCBodHRwOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiB8IG51bGwgPSBudWxsXHJcbiAgbGV0IHdzOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiB8IG51bGwgPSBudWxsXHJcbiAgZm9yIChjb25zdCBzb3VyY2Ugb2Ygc291cmNlcykge1xyXG4gICAgY29uc3QgbmV0d29ya3MgPSBvYmplY3RBdChzb3VyY2UsICduZXR3b3JrcycpXHJcbiAgICBjb25zdCBmb3VuZEh0dHAgPSBwaWNrU2VydmVyKG5ldHdvcmtzLmh0dHBTZXJ2ZXJzKVxyXG4gICAgY29uc3QgZm91bmRXcyA9IHBpY2tTZXJ2ZXIobmV0d29ya3Mud3NTZXJ2ZXJzKVxyXG4gICAgaWYgKGZvdW5kSHR0cCkgaHR0cCA9IGZvdW5kSHR0cFxyXG4gICAgaWYgKGZvdW5kV3MpIHdzID0gZm91bmRXc1xyXG4gIH1cclxuICBjb25zdCBodHRwU2VydmVyOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiB8IG51bGwgPSBodHRwXHJcbiAgY29uc3Qgd3NTZXJ2ZXI6IFJlY29yZDxzdHJpbmcsIHVua25vd24+IHwgbnVsbCA9IHdzXHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NzZEMVx1NTQyQ1x1NTcyOCAwLjAuMC4wIC8gOjogXHU2NUY2XHU2MzYyXHU2MjEwXHU2NzJDXHU2NzNBXHU1NkRFXHU3M0FGXHU1NzMwXHU1NzQwXHUzMDAyXHJcbiAgICogQHBhcmFtIHNlcnZlciBcdTkxNERcdTdGNkVcdTkxQ0NcdTc2ODRcdTY3MERcdTUyQTFcdTk4NzlcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTUzRUZcdTc1MjhcdTRFOEVcdThGREVcdTYzQTVcdTc2ODQgaG9zdFx1MzAwMlxyXG4gICAqL1xyXG4gIGNvbnN0IGhvc3RPZiA9IChzZXJ2ZXI6IFJlY29yZDxzdHJpbmcsIHVua25vd24+IHwgbnVsbCk6IHN0cmluZyA9PiB7XHJcbiAgICBjb25zdCBob3N0ID0gc3RyaW5nQXQoc2VydmVyLCAnaG9zdCcpXHJcbiAgICByZXR1cm4gIWhvc3QgfHwgaG9zdCA9PT0gJzAuMC4wLjAnIHx8IGhvc3QgPT09ICc6OicgPyAnMTI3LjAuMC4xJyA6IGhvc3RcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NTNENlx1NjcwRFx1NTJBMVx1OTg3OVx1OTFDQ1x1NzY4NFx1N0FFRlx1NTNFM1x1RkYwOFx1NTNFRlx1ODBGRFx1NjYyRlx1NjU3MFx1NUI1N1x1NjIxNlx1NUI1N1x1N0IyNlx1NEUzMlx1RkYwOVx1MzAwMlxyXG4gICAqIEBwYXJhbSBzZXJ2ZXIgXHU5MTREXHU3RjZFXHU5MUNDXHU3Njg0XHU2NzBEXHU1MkExXHU5ODc5XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU3QUVGXHU1M0UzXHU1QjU3XHU3QjI2XHU0RTMyXHVGRjFCXHU4QkZCXHU0RTBEXHU1MjMwXHU3RUQ5XHU3QTdBXHU0RTMyXHUzMDAyXHJcbiAgICovXHJcbiAgY29uc3QgcG9ydE9mID0gKHNlcnZlcjogUmVjb3JkPHN0cmluZywgdW5rbm93bj4gfCBudWxsKTogc3RyaW5nID0+IHtcclxuICAgIGlmICghc2VydmVyKSByZXR1cm4gJydcclxuICAgIGNvbnN0IHBvcnQgPSBzZXJ2ZXIucG9ydFxyXG4gICAgcmV0dXJuIHR5cGVvZiBwb3J0ID09PSAnbnVtYmVyJyA/IFN0cmluZyhwb3J0KSA6IHR5cGVvZiBwb3J0ID09PSAnc3RyaW5nJyA/IHBvcnQgOiAnJ1xyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU1M0Q2XHU2NzBEXHU1MkExXHU5ODc5XHU5MUNDXHU3Njg0IHBhdGhcdUZGMDgnLycgXHU3QjQ5XHU0RThFXHU2Q0ExXHU2NzA5XHVGRjA5XHUzMDAyXHJcbiAgICogQHBhcmFtIHNlcnZlciBcdTkxNERcdTdGNkVcdTkxQ0NcdTc2ODRcdTY3MERcdTUyQTFcdTk4NzlcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTRFRTUgLyBcdTVGMDBcdTU5MzRcdTc2ODRcdThERUZcdTVGODRcdTYyMTZcdTdBN0FcdTRFMzJcdTMwMDJcclxuICAgKi9cclxuICBjb25zdCBwYXRoT2YgPSAoc2VydmVyOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiB8IG51bGwpOiBzdHJpbmcgPT4ge1xyXG4gICAgY29uc3QgcGF0aCA9IHN0cmluZ0F0KHNlcnZlciwgJ3BhdGgnKVxyXG4gICAgcmV0dXJuIHBhdGggJiYgcGF0aCAhPT0gJy8nID8gKHBhdGguc3RhcnRzV2l0aCgnLycpID8gcGF0aCA6IGAvJHtwYXRofWApIDogJydcclxuICB9XHJcblxyXG4gIGNvbnN0IGh0dHBQb3J0ID0gcG9ydE9mKGh0dHBTZXJ2ZXIpXHJcbiAgY29uc3Qgd3NQb3J0ID0gcG9ydE9mKHdzU2VydmVyKVxyXG4gIGNvbnN0IGh0dHBUb2tlbiA9IHN0cmluZ0F0KGh0dHBTZXJ2ZXIsICdhY2Nlc3NUb2tlbicpXHJcbiAgY29uc3Qgd3NUb2tlbiA9IHN0cmluZ0F0KHdzU2VydmVyLCAnYWNjZXNzVG9rZW4nKVxyXG4gIHJlZ2lzdGVyU2VjcmV0KGh0dHBUb2tlbilcclxuICByZWdpc3RlclNlY3JldCh3c1Rva2VuKVxyXG4gIHJldHVybiB7XHJcbiAgICBodHRwVXJsOiBodHRwUG9ydCA/IGBodHRwOi8vJHtob3N0T2YoaHR0cFNlcnZlcil9OiR7aHR0cFBvcnR9JHtwYXRoT2YoaHR0cFNlcnZlcil9YCA6ICcnLFxyXG4gICAgd3NVcmw6IHdzUG9ydCA/IGB3czovLyR7aG9zdE9mKHdzU2VydmVyKX06JHt3c1BvcnR9JHtwYXRoT2Yod3NTZXJ2ZXIpfWAgOiAnJyxcclxuICAgIGh0dHBUb2tlbixcclxuICAgIHdzVG9rZW4sXHJcbiAgICBmb3VuZDogQm9vbGVhbihodHRwUG9ydCB8fCB3c1BvcnQpLFxyXG4gIH1cclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NEVDRVx1NTczMFx1NTc0MFx1OTFDQ1x1NjJDNiBob3N0IC8gcG9ydFx1RkYwOFx1NjNBMlx1N0FFRlx1NTNFM1x1NzUyOFx1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gdXJsIGh0dHAocykvd3MocykgXHU1NzMwXHU1NzQwXHUzMDAyXHJcbiAqIEByZXR1cm5zIGhvc3QgXHU0RTBFIHBvcnRcdUZGMUJcdTg5RTNcdTY3OTBcdTRFMERcdTUxRkFcdTY3NjVcdTdFRDkgbnVsbFx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIGVuZHBvaW50SG9zdFBvcnQodXJsOiBzdHJpbmcpOiB7IGhvc3Q6IHN0cmluZzsgcG9ydDogbnVtYmVyIH0gfCBudWxsIHtcclxuICB0cnkge1xyXG4gICAgY29uc3QgcGFyc2VkID0gbmV3IFVSTChTdHJpbmcodXJsIHx8ICcnKSlcclxuICAgIGNvbnN0IHBvcnQgPSBOdW1iZXIocGFyc2VkLnBvcnQgfHwgKHBhcnNlZC5wcm90b2NvbCA9PT0gJ2h0dHBzOicgfHwgcGFyc2VkLnByb3RvY29sID09PSAnd3NzOicgPyA0NDMgOiA4MCkpXHJcbiAgICByZXR1cm4gcGFyc2VkLmhvc3RuYW1lICYmIHBvcnQgPyB7IGhvc3Q6IHBhcnNlZC5ob3N0bmFtZSwgcG9ydCB9IDogbnVsbFxyXG4gIH0gY2F0Y2gge1xyXG4gICAgcmV0dXJuIG51bGxcclxuICB9XHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdThGRDlcdTRFMkFcdTdBRUZcdTUzRTNcdTczQjBcdTU3MjhcdTgwRkRcdTRFMERcdTgwRkRcdThGREVcdTRFMEFcdUZGMDhcdTgwRkRcdThGREUgPSBcdTY3MDlcdTdBMEJcdTVFOEZcdTU3MjhcdTc2RDFcdTU0MkNcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIHRhcmdldCBob3N0IFx1NEUwRSBwb3J0XHUzMDAyXHJcbiAqIEBwYXJhbSBvcHRpb25zLnRpbWVvdXRNcyBcdThGREVcdTYzQTVcdThEODVcdTY1RjZcdTMwMDJcclxuICogQHJldHVybnMgXHU2NjJGXHU1NDI2XHU4RkRFXHU1Rjk3XHU0RTBBXHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gcG9ydE9wZW4oXHJcbiAgdGFyZ2V0OiB7IGhvc3Q6IHN0cmluZzsgcG9ydDogbnVtYmVyIH0sXHJcbiAgb3B0aW9uczogeyB0aW1lb3V0TXM/OiBudW1iZXIgfSA9IHt9LFxyXG4pOiBQcm9taXNlPGJvb2xlYW4+IHtcclxuICBjb25zdCB0aW1lb3V0TXMgPSBvcHRpb25zLnRpbWVvdXRNcyA/PyA4MDBcclxuICByZXR1cm4gbmV3IFByb21pc2U8Ym9vbGVhbj4oKHJlc29sdmUpID0+IHtcclxuICAgIGxldCBzZXR0bGVkID0gZmFsc2VcclxuICAgIGNvbnN0IHNvY2tldCA9IG5ldC5jb25uZWN0KHsgaG9zdDogdGFyZ2V0Lmhvc3QsIHBvcnQ6IHRhcmdldC5wb3J0IH0pXHJcbiAgICAvKipcclxuICAgICAqIFx1NjUzNlx1NUMzRVx1RkYxQVx1NEZERFx1OEJDMVx1NTNFQSByZXNvbHZlIFx1NEUwMFx1NkIyMVx1RkYwQ1x1NUU3Nlx1OTUwMFx1NkJDMVx1NjNBMlx1NkQ0Qlx1NzUyOFx1NzY4NFx1OEZERVx1NjNBNVx1MzAwMlxyXG4gICAgICogQHBhcmFtIHZhbHVlIFx1N0VEM1x1Njc5Q1x1MzAwMlxyXG4gICAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICAgKi9cclxuICAgIGNvbnN0IGZpbmlzaCA9ICh2YWx1ZTogYm9vbGVhbik6IHZvaWQgPT4ge1xyXG4gICAgICBpZiAoc2V0dGxlZCkgcmV0dXJuXHJcbiAgICAgIHNldHRsZWQgPSB0cnVlXHJcbiAgICAgIHNvY2tldC5kZXN0cm95KClcclxuICAgICAgcmVzb2x2ZSh2YWx1ZSlcclxuICAgIH1cclxuICAgIHNvY2tldC5zZXRUaW1lb3V0KHRpbWVvdXRNcywgKCkgPT4gZmluaXNoKGZhbHNlKSlcclxuICAgIHNvY2tldC5vbmNlKCdjb25uZWN0JywgKCkgPT4gZmluaXNoKHRydWUpKVxyXG4gICAgc29ja2V0Lm9uY2UoJ2Vycm9yJywgKCkgPT4gZmluaXNoKGZhbHNlKSlcclxuICB9KVxyXG59XHJcblxyXG4vKipcclxuICogXHU3RjUxXHU1MTczXHU2NjJGXHU0RTBEXHU2NjJGXHU3NzFGXHU3Njg0XHU2RDNCXHU3NzQwXHVGRjA4XHU0RTBEXHU1M0VBXHU3NzBCXHU3QUVGXHU1M0UzXHVGRjBDXHU4MDBDXHU2NjJGXHU3NzFGXHU4MEZEXHU1NkRFXHU0RTAwXHU2QjIxIE9uZUJvdCBcdThCRjdcdTZDNDJcdUZGMDlcdTMwMDJcclxuICogXHU3NTI4XHU2NzY1XHU1MjI0XHU2NUFEXHUzMDBDXHU1REYyXHU3RUNGXHU2NzA5XHU0RTAwXHU0RTJBIFNub3dMdW1hIFx1NTcyOFx1OEREMVx1RkYwQ1x1NzZGNFx1NjNBNVx1NTkwRFx1NzUyOFx1MzAwRFx1MzAwMlxyXG4gKiBAcGFyYW0gZW5kcG9pbnQgXHU3RjUxXHU1MTczXHU1NzMwXHU1NzQwXHUzMDAyXHJcbiAqIEBwYXJhbSBvcHRpb25zLnRpbWVvdXRNcyBcdThEODVcdTY1RjZcdTMwMDJcclxuICogQHJldHVybnMgXHU2NjJGXHU1NDI2XHU1M0VGXHU3NTI4XHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgYXN5bmMgZnVuY3Rpb24gZ2F0ZXdheUhlYWx0aHkoZW5kcG9pbnQ6IE9uZUJvdEVuZHBvaW50LCBvcHRpb25zOiB7IHRpbWVvdXRNcz86IG51bWJlciB9ID0ge30pOiBQcm9taXNlPGJvb2xlYW4+IHtcclxuICBpZiAoIWVuZHBvaW50Lmh0dHBVcmwpIHJldHVybiBmYWxzZVxyXG4gIHRyeSB7XHJcbiAgICBjb25zdCBoZWFkZXJzOiBSZWNvcmQ8c3RyaW5nLCBzdHJpbmc+ID0geyAnY29udGVudC10eXBlJzogJ2FwcGxpY2F0aW9uL2pzb24nIH1cclxuICAgIGlmIChlbmRwb2ludC5odHRwVG9rZW4pIGhlYWRlcnMuYXV0aG9yaXphdGlvbiA9IGBCZWFyZXIgJHtlbmRwb2ludC5odHRwVG9rZW59YFxyXG4gICAgY29uc3QgcmVzcG9uc2UgPSBhd2FpdCBmZXRjaChgJHtlbmRwb2ludC5odHRwVXJsLnJlcGxhY2UoL1xcLyskLywgJycpfS9nZXRfbG9naW5faW5mb2AsIHtcclxuICAgICAgbWV0aG9kOiAnUE9TVCcsXHJcbiAgICAgIGhlYWRlcnMsXHJcbiAgICAgIGJvZHk6ICd7fScsXHJcbiAgICAgIHNpZ25hbDogQWJvcnRTaWduYWwudGltZW91dChvcHRpb25zLnRpbWVvdXRNcyA/PyAxNTAwKSxcclxuICAgIH0pXHJcbiAgICBjb25zdCBqc29uID0gKGF3YWl0IHJlc3BvbnNlLmpzb24oKS5jYXRjaCgoKSA9PiBudWxsKSkgYXMgeyBzdGF0dXM/OiBzdHJpbmc7IHJldGNvZGU/OiBudW1iZXIgfSB8IG51bGxcclxuICAgIHJldHVybiBCb29sZWFuKGpzb24gJiYgKGpzb24uc3RhdHVzID09PSAnb2snIHx8IGpzb24ucmV0Y29kZSA9PT0gMCkpXHJcbiAgfSBjYXRjaCB7XHJcbiAgICByZXR1cm4gZmFsc2VcclxuICB9XHJcbn1cclxuIiwgIi8vIEx1bWEgXHUwMEI3IFNub3dMdW1hIFx1OEZEQlx1N0EwQlx1N0JBMVx1NzQwNiArIFx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1NjNBNVx1NTE2NVx1MzAwMlxyXG4vL1xyXG4vLyBcdTI2QTAgU25vd0x1bWEgXHU3Njg0IEVVTEEgXHU3QjJDIDUuNCBcdTY3NjFcdUZGMUFcdTYyOEFcdTVCODNcdTMwMENcdTVFNzZcdTUxNjVcdTdCMkNcdTRFMDlcdTY1QjlcdTVCODlcdTg4QzVcdTUzMDVcdTYyMTZcdTkwMUFcdThGQzdcdTgxRUFcdTUyQThcdTUzMTZcdTgxMUFcdTY3MkNcdTkwRThcdTdGNzJcdTMwMERcdTk3MDBcdTg5ODFcdTRGNUNcdTgwMDVcdTRFNjZcdTk3NjJcdTYzODhcdTY3NDNcdTMwMDJcclxuLy8gICBcdTYyNDBcdTRFRTVcdThGRDlcdTkxQ0NcdTRFMERcdTRFMEJcdThGN0RcdTMwMDFcdTRFMERcdTg5RTNcdTUzOEJcdTMwMDFcdTRFMERcdTY2RkZcdTRFM0JcdTRFQkFcdTU0MENcdTYxMEZcdTUzNEZcdThCQUVcdTIwMTRcdTIwMTRcdTUzRUFcdTdCQTFcdTc0MDZcdTRFM0JcdTRFQkFcdTgxRUFcdTVERjFcdTg4QzVcdTU5N0RcdTMwMDFcdTVFNzZcdTU3MjhcdTVCODNcdTgxRUFcdTVERjFcdTc2ODRcdTc1NENcdTk3NjJcdTkxQ0NcdTU0MENcdTYxMEZcdThGQzdcdTUzNEZcdThCQUVcdTc2ODRcdTkwQTNcdTRFRkRcdTUyNkZcdTY3MkNcdTMwMDJcclxuLy8gXHUyNkEwIFx1NkMzOFx1OEZEQ1x1NEUwRFx1NUYwMCBob29rQXV0b0xvYWRcdUZGMUFcdTUzRUFcdTdFRDlcdTMwMENcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTYyNDBcdTU3MjhcdTc2ODRcdTkwQTNcdTRFMkEgUVEgXHU4RkRCXHU3QTBCXHUzMDBEXHU2MjRCXHU1MkE4XHU2M0E1XHU1MTY1XHVGRjBDXHU0RTNCXHU0RUJBXHU3Njg0XHU0RTNCXHU1M0Y3XHU3OEIwXHU5MEZEXHU0RTBEXHU3OEIwXHUzMDAyXHJcbi8vICAgXHU4QkE0XHU0RTBEXHU1MUZBXHU4RkRCXHU3QTBCXHU3NjdCXHU1RjU1XHU3Njg0XHU2NjJGXHU1NEVBXHU0RTJBXHU1M0Y3XHU2NUY2XHU1QjgxXHU1M0VGXHU0RTBEXHU2M0E1XHU1MTY1XHVGRjFBXHU5MDAwXHU1MUZBXHU3NjdCXHU1RjU1XHU3Njg0IFFRIFx1OEZEQlx1N0EwQlx1OEJBNFx1NEUwRFx1NTFGQVx1NTNGN1x1RkYwQ1x1NjNBNVx1OEZEQlx1NTNCQlx1NTNFQVx1NEYxQVx1NUY5N1x1NTIzMFx1NEUwMFx1NEUyQVx1OEZERVx1NEUwRFx1NEUwQVx1NzY4NCBob29rXHUzMDAyXHJcblxyXG5pbXBvcnQgeyBleGVjRmlsZSwgc3Bhd24gfSBmcm9tICdub2RlOmNoaWxkX3Byb2Nlc3MnXHJcbmltcG9ydCB0eXBlIHsgQ2hpbGRQcm9jZXNzIH0gZnJvbSAnbm9kZTpjaGlsZF9wcm9jZXNzJ1xyXG5pbXBvcnQgeyByYW5kb21CeXRlcyB9IGZyb20gJ25vZGU6Y3J5cHRvJ1xyXG5pbXBvcnQgeyBleGlzdHNTeW5jLCB1bmxpbmtTeW5jIH0gZnJvbSAnbm9kZTpmcydcclxuaW1wb3J0IHsgam9pbiB9IGZyb20gJ25vZGU6cGF0aCdcclxuXHJcbmltcG9ydCB0eXBlIHsgTG9nU2luayB9IGZyb20gJy4uLy4uL2NvcmUvbG9nZ2VyLmpzJ1xyXG5pbXBvcnQgdHlwZSB7IE9uZUJvdEVuZHBvaW50IH0gZnJvbSAnLi4vdHlwZXMuanMnXHJcbmltcG9ydCB7IGRldGVjdEluc3RhbGwsIGVuZHBvaW50SG9zdFBvcnQsIGdhdGV3YXlIZWFsdGh5LCBwb3J0T3BlbiB9IGZyb20gJy4vZGV0ZWN0LmpzJ1xyXG5pbXBvcnQgeyBjcmVhdGVTbm93THVtYVdlYlVpLCBTbm93THVtYVdlYlVpRXJyb3IgfSBmcm9tICcuL3dlYnVpLmpzJ1xyXG5pbXBvcnQgdHlwZSB7IFNub3dMdW1hUHJvY2VzcywgU25vd0x1bWFXZWJVaSB9IGZyb20gJy4vd2VidWkuanMnXHJcblxyXG4vKiogXHU1NDJGXHU1MkE4IC8gXHU2M0E1XHU1MTY1XHU3Njg0XHU3RUQzXHU2NzlDXHVGRjFBXHU3RUQ5XHU5NzYyXHU2NzdGXHU3Njg0XHU0RTAwXHU1M0U1XHU4QkREXHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgU25vd0x1bWFSZXN1bHQge1xyXG4gIC8qKiBcdTUyQThcdTRGNUNcdTY2MkZcdTU0MjZcdTYyMTBcdTUyOUZcdTMwMDIgKi9cclxuICBvazogYm9vbGVhblxyXG4gIC8qKiBcdTk3NjJcdTU0MTFcdTRFM0JcdTRFQkFcdTc2ODRcdThCRjRcdTY2MEVcdTMwMDIgKi9cclxuICBtZXNzYWdlOiBzdHJpbmdcclxufVxyXG5cclxuLyoqIFx1NEUwMFx1NkIyMVx1MzAwQ1x1NjNBNVx1NTE2NVx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1MzAwRFx1NzY4NFx1N0VEM1x1OEJCQVx1RkYwOFx1OTc2Mlx1Njc3Rlx1NUM1NVx1NzkzQVx1NjVGNlx1OTVGNFx1N0VCRlx1NzUyOFx1RkYwOVx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIEF0dGFjaFJlc3VsdCBleHRlbmRzIFNub3dMdW1hUmVzdWx0IHtcclxuICAvKiogXHU2QkVCXHU3OUQyXHU2NUY2XHU5NUY0XHU2MjMzXHUzMDAyICovXHJcbiAgYXQ6IG51bWJlclxyXG59XHJcblxyXG4vKiogXHU2MzExXHU5MDA5XHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU4RkRCXHU3QTBCXHU3Njg0XHU3RUQzXHU4QkJBXHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgQm90UHJvY2Vzc1BpY2sge1xyXG4gIC8qKiBcdTkwMDlcdTRFMkRcdTc2ODRcdThGREJcdTdBMEJcdUZGMUJudWxsID0gXHU2Q0ExXHU2Q0Q1XHU1Qjg5XHU1MTY4XHU1NzMwXHU5MDA5XHUzMDAyICovXHJcbiAgcHJvYzogU25vd0x1bWFQcm9jZXNzIHwgbnVsbFxyXG4gIC8qKiBcdTZDQTFcdTkwMDlcdTRFMkRcdTY1RjZcdTc2ODRcdTUzOUZcdTU2RTBcdUZGMDhcdTdFRDlcdTRFM0JcdTRFQkFcdTc3MEJcdUZGMDlcdTMwMDIgKi9cclxuICByZWFzb246IHN0cmluZ1xyXG59XHJcblxyXG4vKiogXHU3QkExXHU3NDA2IFNub3dMdW1hIFx1OTcwMFx1ODk4MVx1NzY4NFx1NTkxNlx1OTBFOFx1OEY5M1x1NTE2NVx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIFNub3dMdW1hTWFuYWdlck9wdGlvbnMge1xyXG4gIC8qKiBcdTRFM0JcdTRFQkFcdTU4NkJcdTc2ODQgU25vd0x1bWEgXHU3NkVFXHU1RjU1XHVGRjA4XHU3M0IwXHU1M0Q2XHVGRjFBXHU5NzYyXHU2NzdGXHU2NTM5XHU5MTREXHU3RjZFXHU1NDBFXHU0RTBEXHU3NTI4XHU5MUNEXHU1RUZBXHU3QkExXHU3NDA2XHU1NjY4XHVGRjA5XHUzMDAyICovXHJcbiAgZGlyOiAoKSA9PiBzdHJpbmdcclxuICAvKiogXHU2M0E3XHU1MjM2XHU1M0YwXHU3QUVGXHU1M0UzXHUzMDAyICovXHJcbiAgcG9ydDogKCkgPT4gbnVtYmVyXHJcbiAgLyoqIFx1NjNBN1x1NTIzNlx1NTNGMFx1NUJDNlx1NzgwMVx1MzAwMiAqL1xyXG4gIHBhc3N3b3JkOiAoKSA9PiBzdHJpbmdcclxuICAvKiogXHU0RkREXHU1QjU4XHVGRjA4XHU2MjE2XHU2NTM5XHU2Mzg5XHVGRjA5XHU2M0E3XHU1MjM2XHU1M0YwXHU1QkM2XHU3ODAxXHVGRjFCYXV0bz10cnVlIFx1ODg2OFx1NzkzQVx1NjYyRlx1NjNEMlx1NEVGNlx1ODFFQVx1NTJBOFx1NzUxRlx1NjIxMFx1NzY4NFx1MzAwMiAqL1xyXG4gIHNhdmVQYXNzd29yZDogKHB3OiBzdHJpbmcsIGF1dG86IGJvb2xlYW4pID0+IHZvaWRcclxuICAvKiogXHU2NzNBXHU1NjY4XHU0RUJBIFFRIFx1NTNGN1x1RkYwOFx1NTNFQVx1N0VEOVx1NUI4M1x1NjNBNVx1NTE2NVx1RkYwOVx1MzAwMiAqL1xyXG4gIGJvdFFROiAoKSA9PiBzdHJpbmdcclxuICAvKiogXHU1RjUzXHU1MjREXHU3NTFGXHU2NTQ4XHU3Njg0IE9uZUJvdCBcdTU3MzBcdTU3NDBcdUZGMDhcdTUyMjRcdTY1QURcdTMwMENcdTVERjJcdTdFQ0ZcdTY3MDlcdTVCOUVcdTRGOEJcdTU3MjhcdThERDFcdTMwMERcdTc1MjhcdUZGMDlcdTMwMDIgKi9cclxuICBlbmRwb2ludDogKCkgPT4gT25lQm90RW5kcG9pbnRcclxuICAvKiogXHU2NUU1XHU1RkQ3XHU1MUZBXHU1M0UzXHVGRjA4c25vd2x1bWEgXHU1MzNBXHU1N0RGXHVGRjA5XHUzMDAyICovXHJcbiAgbG9nOiBMb2dTaW5rXHJcbn1cclxuXHJcbi8qKiBcdTVCRjlcdTU5MTZcdTY2QjRcdTk3MzJcdTc2ODRcdTdCQTFcdTc0MDZcdTU2NjhcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBTbm93THVtYU1hbmFnZXIge1xyXG4gIC8qKiBcdTczQjBcdTU3MjhcdTY3MDlcdTZDQTFcdTY3MDlcdTU3MjhcdThGRDBcdTg4NENcdUZGMDhcdTYzQTdcdTUyMzZcdTUzRjBcdTgwRkRcdTU2REVcdThCRERcdUZGMENcdTYyMTZcdTdBRUZcdTUzRTNcdTU3MjhcdTc2RDFcdTU0MkNcdUZGMENcdTYyMTZcdTYzRDJcdTRFRjZcdTU0MkZcdTUyQThcdTc2ODRcdThGREJcdTdBMEJcdThGRDhcdTZEM0JcdTc3NDBcdUZGMDlcdTMwMDIgKi9cclxuICBydW5uaW5nKCk6IFByb21pc2U8Ym9vbGVhbj5cclxuICAvKiogXHU1NDJGXHU1MkE4XHU4QkY3XHU2QzQyXHU4RkQ4XHU2Q0ExXHU3RUQzXHU2NzVGXHVGRjA4XHU5NzYyXHU2NzdGXHU2MjhBXHU2MzA5XHU5NEFFXHU2NjNFXHU3OTNBXHU2MjEwXHUzMDBDXHU2QjYzXHU1NzI4XHU1NDJGXHU1MkE4XHUzMDBEXHVGRjA5XHUzMDAyICovXHJcbiAgaXNTdGFydGluZygpOiBib29sZWFuXHJcbiAgLyoqIFx1NTQyRlx1NTJBOFx1RkYwOFx1OEZERVx1NzBCOVx1NEU1Rlx1NTNFQVx1NEYxQSBzcGF3biBcdTRFMDBcdTZCMjFcdUZGMDlcdTMwMDIgKi9cclxuICBzdGFydCgpOiBQcm9taXNlPFNub3dMdW1hUmVzdWx0PlxyXG4gIC8qKiBcdThCRkIgUVEgXHU4RkRCXHU3QTBCXHU1MjE3XHU4ODY4XHVGRjA4XHU5NzYyXHU2NzdGXHUzMDBDXHU3NzBCXHU3NzBCXHU2NzA5XHU1NEVBXHU0RTlCIFFRIFx1OEZEQlx1N0EwQlx1MzAwRFx1RkYwOVx1MzAwMiAqL1xyXG4gIHByb2Nlc3NlcygpOiBQcm9taXNlPFNub3dMdW1hUHJvY2Vzc1tdPlxyXG4gIC8qKlxyXG4gICAqIFx1OEJBOSBTbm93THVtYSBcdTkxQ0RcdTY1QjBcdTYzQTJcdTZENEJcdTY3RDBcdTRFMkFcdThGREJcdTdBMEJcdTc2N0JcdTVGNTVcdTc2ODRcdThEMjZcdTUzRjdcdUZGMDhcdTVGM0FcdTUyMzZcdTRGNUNcdTVFOUZcdTVCODNcdTc2ODRcdThEMjZcdTUzRjdcdTdGMTNcdTVCNThcdUZGMDlcdTMwMDJcclxuICAgKiBAcGFyYW0gcGlkIFx1OEZEQlx1N0EwQlx1NTNGN1x1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjcwMFx1NjVCMFx1OEZEQlx1N0EwQlx1NEZFMVx1NjA2Rlx1RkYxQlx1NjNBN1x1NTIzNlx1NTNGMFx1NkNBMVx1N0VEOVx1NTZERVx1Njc2NVx1NjVGNlx1NjYyRiBudWxsXHUzMDAyXHJcbiAgICovXHJcbiAgcmVmcmVzaFByb2Nlc3MocGlkOiBudW1iZXIpOiBQcm9taXNlPFNub3dMdW1hUHJvY2VzcyB8IG51bGw+XHJcbiAgLyoqIFx1NTNFQVx1N0VEOVx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1NjNBNVx1NTE2NVx1RkYxQlx1NTIyQlx1NzY4NFx1NTNGN1x1NEUwRFx1NzhCMFx1MzAwMlx1NEYyMCBwaWQgXHU2NUY2XHU1M0VBXHU2M0E1XHU1MTY1XHU4RkQ5XHU0RTAwXHU0RTJBXHU4RkRCXHU3QTBCXHVGRjA4XHU1NDExXHU1QkZDXHU5MDEwXHU4ODRDXHU2M0E1XHU1MTY1XHU3NTI4XHVGRjA5XHUzMDAyICovXHJcbiAgYXR0YWNoQm90KHBpZD86IG51bWJlcik6IFByb21pc2U8QXR0YWNoUmVzdWx0PlxyXG4gIC8qKiBcdTY0QTRcdTk1MDBcdTY3MDBcdThGRDFcdTRFMDBcdTZCMjFcdUZGMDhcdTYyMTZcdTYzMDdcdTVCOUEgcGlkXHVGRjA5XHU3Njg0XHU2M0E1XHU1MTY1XHUzMDAyICovXHJcbiAgdW5sb2FkTGFzdChwaWQ/OiBudW1iZXIpOiBQcm9taXNlPFNub3dMdW1hUmVzdWx0PlxyXG4gIC8qKlxyXG4gICAqIFx1NTQwRVx1NTNGMFx1NUJGOVx1OEQyNlx1RkYwOFx1NzUzMSAvc3RhdHVzIFx1OEY2RVx1OEJFMlx1OUE3MVx1NTJBOFx1RkYwOVx1RkYxQVx1OEJBOVx1MzAwQ1FRIFx1NURGMlx1NjNBNVx1NTE2NVx1MzAwRFx1OERERlx1NEUwQVx1NzcxRlx1NUI5RVx1NzJCNlx1NjAwMVx1MzAwMlxyXG4gICAqIFNub3dMdW1hIFx1NkNBMVx1NTcyOFx1OEREMVx1NjVGNlx1NkNFOFx1NTE2NVx1OTY4Rlx1NEU0Qlx1NkQ4OFx1NTkzMVx1RkYwQ1x1NEY1Q1x1NUU5Rlx1NjVFN1x1N0VEM1x1OEJCQVx1RkYxQlx1NTcyOFx1OEREMVx1NEUxNFx1NjI0Qlx1OTFDQ1x1NjcwOVx1NjcwOVx1NjU0OFx1NzY3Qlx1NUY1NSB0b2tlbiBcdTY1RjZcdTY4MzhcdTVCRjlcdThGREJcdTdBMEJcdTUyMTdcdTg4NjhcdUZGMUFcclxuICAgKiBcdTUzRUFcdTYyOEFcdTMwMENcdThEMjZcdTUzRjdcdTc4NkVcdThCQTRcdTY2MkZcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTMwMERcdTc2ODRcdThGREJcdTdBMEJcdTdCOTdcdTRGNUNcdTVERjJcdTYzQTVcdTUxNjVcdUZGMUJcdThCQTRcdTUxRkFcdTY3NjVcdTRFMERcdTY2MkZcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTc2ODRcdTdBQ0JcdTUyM0JcdTY0QTRcdTk1MDBcdTZDRThcdTUxNjVcdUZGMUJcclxuICAgKiBcdThCQTRcdTRFMERcdTUxRkFcdTUzRjdcdTc2ODRcdTdFRERcdTRFMERcdTUzNDdcdTdFQTdcdTYyMTBcdTVERjJcdTYzQTVcdTUxNjVcdTMwMDJcclxuICAgKiBcdTdFRERcdTRFMERcdTg5RTZcdTUzRDFcdTc2N0JcdTVGNTVcdUZGMUFcdTZDQTEgdG9rZW4gXHU2NUY2XHU1M0VBXHU2MzA5XHU4RkQwXHU4ODRDXHU3MkI2XHU2MDAxXHU1QkY5XHU4RDI2XHUzMDAyXHJcbiAgICogQHBhcmFtIHJ1bm5pbmcgXHU1RjUzXHU1MjREXHU2M0EyXHU2RDRCXHU1MjMwXHU3Njg0IFNub3dMdW1hIFx1OEZEMFx1ODg0Q1x1NzJCNlx1NjAwMVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAqL1xyXG4gIHJlY29uY2lsZUF0dGFjaChydW5uaW5nOiBib29sZWFuKTogUHJvbWlzZTx2b2lkPlxyXG4gIC8qKiBcdThGREVcdTRFMEFcdTRFNEJcdTU0MEVcdTY4MzhcdTVCRjlcdTc2N0JcdTVGNTVcdTc2ODRcdTUzRjdcdUZGMUFcdTRFMERcdTY2MkZcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTVDMzFcdTY0QTRcdTk1MDBcdTkwQTNcdTZCMjFcdTYzQTVcdTUxNjVcdTMwMDIgKi9cclxuICBjb25maXJtTG9naW4odWluOiBzdHJpbmcpOiBQcm9taXNlPGJvb2xlYW4+XHJcbiAgLyoqIFx1NjcwMFx1OEZEMVx1NEUwMFx1NkIyMVx1NURGMlx1NzdFNVx1NzY4NFx1NjNBN1x1NTIzNlx1NTNGMFx1NzY3Qlx1NUY1NVx1N0VEM1x1OEJCQVx1RkYwOFx1NTNFQVx1OEJGQlx1N0YxM1x1NUI1OFx1RkYwQ1x1NEUwRFx1NEYxQVx1ODlFNlx1NTNEMVx1NzY3Qlx1NUY1NVx1RkYwOVx1MzAwMiAqL1xyXG4gIGxvZ2luU3RhdGUoKTogeyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nOyBjb2RlOiBzdHJpbmcgfVxyXG4gIC8qKiBcdTczQjBcdTU3MjhcdTVCNThcdTc2ODRcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQzZcdTc4MDFcdUZGMDhcdTk3NjJcdTY3N0ZcdTMwMENcdTY2M0VcdTc5M0FcdTVCQzZcdTc4MDFcdTMwMERcdTc1MjhcdUZGMENcdTUzRUFcdTU3MjhcdTY3MkNcdTY3M0FcdTk3NjJcdTY3N0ZcdTkxQ0NcdTc3MEJcdTVGOTdcdTUyMzBcdUZGMDlcdTMwMDIgKi9cclxuICBwYXNzd29yZCgpOiBzdHJpbmdcclxuICAvKiogXHU5MUNEXHU3RjZFXHU2M0E3XHU1MjM2XHU1M0YwXHU1QkM2XHU3ODAxXHVGRjFBXHU1MDVDXHU2Mzg5IFNub3dMdW1hIFx1MjE5MiBcdTUyMjBcdTY1RTdcdTUxRURcdTYzNkUgXHUyMTkyIFx1NzUyOFx1NjVCMFx1NUJDNlx1NzgwMVx1OTFDRFx1NTQyRlx1MzAwMiAqL1xyXG4gIHJlc2V0UGFzc3dvcmQoKTogUHJvbWlzZTxTbm93THVtYVJlc3VsdD5cclxuICAvKipcclxuICAgKiBcdTgxRUFcdTYxMDhcdTMwMENcdTYzRDJcdTRFRjZcdTkxNERcdTdGNkVcdTkxQ0NcdTZDQTFcdTY3MDlcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQzZcdTc4MDFcdTMwMDFcdTRGNDYgU25vd0x1bWEgXHU4RkQ4XHU3NTU5XHU3NzQwXHU2NUU3XHU1MUVEXHU2MzZFXHUzMDBEXHVGRjFBXHJcbiAgICogXHU2NUU3XHU1QkM2XHU3ODAxXHU1REYyXHU2NUUwXHU0RUNFXHU1Rjk3XHU3N0U1XHVGRjBDXHU1M0VBXHU4MEZEXHU1MjIwXHU2Mzg5XHU2NUU3XHU1MUVEXHU2MzZFXHU1RTc2XHU3NTFGXHU2MjEwXHU2NUIwXHU1QkM2XHU3ODAxXHVGRjA4XHU2QjYzXHU1NzI4XHU4RkQwXHU4ODRDXHU2NUY2XHU0RjFBXHU1MTQ4XHU1MDVDXHU2Mzg5XHU1QjgzXHVGRjA5XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NjJGXHU1NDI2XHU1MDVBXHU0RTg2XHU4MUVBXHU2MTA4XHVGRjA4dHJ1ZSBcdTg4NjhcdTc5M0FcdTY1RTdcdTUxRURcdTYzNkVcdTVERjJcdTUyMjBcdTMwMDFcdTY1QjBcdTVCQzZcdTc4MDFcdTVERjJcdTRGRERcdTVCNThcdUZGMENcdTkxQ0RcdTU0MkYgU25vd0x1bWEgXHU1NDBFXHU3NTFGXHU2NTQ4XHVGRjA5XHUzMDAyXHJcbiAgICovXHJcbiAgaGVhbE1pc3NpbmdQYXNzd29yZCgpOiBQcm9taXNlPGJvb2xlYW4+XHJcbiAgLyoqIFx1NkUwNVx1N0E3QVx1NjcyQ1x1NkIyMVx1NEYxQVx1OEJERFx1NzY4NFx1N0YxM1x1NUI1OFx1RkYwOFx1NjNBNVx1NTE2NVx1N0VEM1x1OEJCQSAvIFx1NjYzNVx1NzlGMCAvIFx1NjNBN1x1NTIzNlx1NTNGMCB0b2tlblx1RkYwOVx1RkYwQ1x1NEUwRFx1NTJBOFx1NkI2M1x1NTcyOFx1OEZEMFx1ODg0Q1x1NzY4NFx1OEZEQlx1N0EwQlx1MzAwMiAqL1xyXG4gIHJlc2V0KCk6IHZvaWRcclxuICAvKiogXHU2M0QyXHU0RUY2XHU1Mzc4XHU4RjdEXHU2NUY2XHU4QzAzXHU3NTI4XHVGRjFBXHU1M0VBXHU1MTczXHU2Mzg5XHU4MUVBXHU1REYxXHU1NDJGXHU1MkE4XHU3Njg0XHU5MEEzXHU0RTJBXHU4RkRCXHU3QTBCXHUzMDAyICovXHJcbiAgZGlzcG9zZSgpOiB2b2lkXHJcbiAgLyoqIFx1NjNEMlx1NEVGNlx1NTQyRlx1NTJBOFx1NzY4NFx1OTBBM1x1NEUyQSBTbm93THVtYSBcdThGREJcdTdBMEJcdUZGMDhcdTk3NjJcdTY3N0ZcdTYzNkVcdTZCNjRcdTUxQjNcdTVCOUFcdTg5ODFcdTRFMERcdTg5ODFcdTY2M0VcdTc5M0FcdTMwMENcdTUwNUNcdTZCNjJcdTMwMERcdUZGMDlcdTMwMDIgKi9cclxuICByZWFkb25seSBvd25zUHJvY2VzczogYm9vbGVhblxyXG4gIC8qKiBcdTY3MDBcdThGRDFcdTRFMDBcdTZCMjFcdTYzQTVcdTUxNjVcdTc2ODRcdTdFRDNcdThCQkFcdTMwMDIgKi9cclxuICByZWFkb25seSBsYXN0QXR0YWNoOiBBdHRhY2hSZXN1bHRcclxuICAvKiogXHU2NzAwXHU4RkQxXHU0RTAwXHU2QjIxXHU0RUNFXHU4RkRCXHU3QTBCXHU1MjE3XHU4ODY4XHU5MUNDXHU4QkE0XHU1MjMwXHU3Njg0XHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU2NjM1XHU3OUYwXHVGRjA4XHU4RkQ4XHU2Q0ExXHU4QkE0XHU1MjMwXHU1QzMxXHU2NjJGXHU3QTdBXHU0RTMyXHVGRjA5XHUzMDAyICovXHJcbiAgcmVhZG9ubHkgYm90Tmlja25hbWU6IHN0cmluZ1xyXG4gIC8qKiBcdTYzQTdcdTUyMzZcdTUzRjBcdTU3MzBcdTU3NDBcdUZGMDhcdTk3NjJcdTY3N0ZcdTMwMENcdTYyNTNcdTVGMDBcdTYzQTdcdTUyMzZcdTUzRjBcdTMwMERcdTc1MjhcdUZGMDlcdTMwMDIgKi9cclxuICByZWFkb25seSB3ZWJ1aVVybDogc3RyaW5nXHJcbn1cclxuXHJcbi8qKiBcdTdCNDlcdTYzQTdcdTUyMzZcdTUzRjBcdThENzdcdTY3NjVcdTc2ODRcdTY3MDBcdTk1N0ZcdTY1RjZcdTk1RjRcdTRFMEVcdThGNkVcdThCRTJcdTk1RjRcdTk2OTRcdUZGMDhcdTZCRUJcdTc5RDJcdUZGMDlcdTMwMDIgKi9cclxuY29uc3QgU1RBUlRfVElNRU9VVCA9IDIwMDAwXHJcbmNvbnN0IFNUQVJUX0lOVEVSVkFMID0gNTAwXHJcblxyXG4vKiogXHU2M0E1XHU1MTY1XHU3MkI2XHU2MDAxXHU1QkY5XHU4RDI2XHVGRjFBXHU4RkRCXHU3QTBCXHU1MjE3XHU4ODY4XHU2ODM4XHU1QkY5XHU3Njg0XHU2NzAwXHU1QzBGXHU5NUY0XHU5Njk0XHVGRjA4L3N0YXR1cyBcdTRFMjRcdTc5RDJcdTRFMDBcdThGNkVcdUZGMENcdTUyMkJcdTZCQ0ZcdThGNkVcdTkwRkRcdTYyNTNcdTYyNzBcdTYzQTdcdTUyMzZcdTUzRjBcdUZGMDlcdTMwMDIgKi9cclxuY29uc3QgUkVDT05DSUxFX0lOVEVSVkFMID0gNTAwMFxyXG4vKiogXHU2M0E1XHU1MTY1XHU3MkI2XHU2MDAxXHU1QkY5XHU4RDI2XHVGRjFBXHU1MjFBXHU2M0E1XHU1MTY1XHU2MjEwXHU1MjlGXHU3Njg0XHU1QkJEXHU5NjUwXHU2NzFGXHVGRjA4XHU2QkVCXHU3OUQyXHVGRjA5XHVGRjBDaG9vayBcdThGREVcdTYzQTVcdThGRDhcdTZDQTFcdTVFRkFcdTU5N0RcdTc2ODRcdThGRDlcdTUxRTBcdTc5RDJcdTUxODVcdTUzRUFcdTg4NjVcdTRFMERcdTRGNUNcdTVFOUZcdTMwMDIgKi9cclxuY29uc3QgUkVDT05DSUxFX0dSQUNFID0gMTUwMDBcclxuXHJcbi8qKiBcdThGNkNcdTUzRDEgU25vd0x1bWEgXHU4RjkzXHU1MUZBXHU2NUY2XHU0RkREXHU3NTU5XHU3Njg0XHU4ODRDXHVGRjFBXHU1NDRBXHU4QjY2L1x1OTUxOVx1OEJFRlx1MzAwMVx1NjNBNVx1NTE2NVx1NkQ0MVx1N0EwQlx1RkYwOEhvb2tcdUZGMDlcdTMwMDFPbmVCb3QgXHU3MkI2XHU2MDAxXHU0RTBFXHU1NDJGXHU1MkE4XHU2ODA3XHU4QkIwXHUzMDAyICovXHJcbmNvbnN0IFJFTEFZX0tFRVAgPSAvXFxiKD86V0FSTnxFUlJPUnxGQVRBTClcXGJ8XFxbSG9va1xcXXxcXFtPbmVCb3RbLlxcXV18U25vd0x1bWEgc3RhcnRpbmcvXHJcbi8qKiBcdTdGQTRcdTYyMTBcdTU0NThcdTk4ODRcdTcwRURcdTUzRUFcdTU3MjhcdTU5MzFcdThEMjVcdTY1RjZcdTRGRERcdTc1NTlcdUZGMUFmYWlsZWQ9MCBcdTY2MkZcdTRGOEJcdTg4NENcdTdFREZcdThCQTFcdUZGMENcdTZDQTFcdTY3MDlcdTYzOTJcdTk2OUNcdTRFRjdcdTUwM0NcdTMwMDIgKi9cclxuY29uc3QgUkVMQVlfV0FSTVVQX0ZBSUxFRCA9IC9tZW1iZXIgd2FybXVwIGNvbXBsZXRlZC4qZmFpbGVkPVsxLTldL1xyXG5cclxuLyoqXHJcbiAqIFx1N0I0OVx1NEUwMFx1NEUwQlx1MzAwMlxyXG4gKiBAcGFyYW0gbXMgXHU2QkVCXHU3OUQyXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NTIzMFx1NzBCOVx1NTQwRSByZXNvbHZlXHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiBzbGVlcChtczogbnVtYmVyKTogUHJvbWlzZTx2b2lkPiB7XHJcbiAgcmV0dXJuIG5ldyBQcm9taXNlKChyZXNvbHZlKSA9PiB7XHJcbiAgICBzZXRUaW1lb3V0KHJlc29sdmUsIG1zKVxyXG4gIH0pXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBTbm93THVtYSBcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQzZcdTc4MDFcdTc2ODRcdTVGM0FcdTVFQTZcdTg5ODFcdTZDNDJcdUZGMDhcdTU0OENcdTVCODNcdTgxRUFcdTVERjFcdTc2ODRcdTg5QzRcdTUyMTlcdTRFMDBcdTgxRjRcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIHB3IFx1NUY4NVx1NjhDMFx1NjdFNVx1NzY4NFx1NUJDNlx1NzgwMVx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTZDQTFcdTZFRTFcdThEQjNcdTc2ODRcdTkwQTNcdTUxRTBcdTY3NjFcdUZGMUJcdTdBN0FcdTY1NzBcdTdFQzQgPSBcdTU0MDhcdTY4M0NcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBwYXNzd29yZFByb2JsZW1zKHB3OiBzdHJpbmcpOiBzdHJpbmdbXSB7XHJcbiAgY29uc3QgdGV4dCA9IFN0cmluZyhwdyB8fCAnJylcclxuICBjb25zdCBydWxlczogQXJyYXk8W2Jvb2xlYW4sIHN0cmluZ10+ID0gW1xyXG4gICAgW3RleHQubGVuZ3RoID49IDEwLCAnXHU4MUYzXHU1QzExIDEwIFx1NEY0RCddLFxyXG4gICAgWy9bYS16XS8udGVzdCh0ZXh0KSwgJ1x1ODk4MVx1NjcwOVx1NUMwRlx1NTE5OVx1NUI1N1x1NkJDRCddLFxyXG4gICAgWy9bQS1aXS8udGVzdCh0ZXh0KSwgJ1x1ODk4MVx1NjcwOVx1NTkyN1x1NTE5OVx1NUI1N1x1NkJDRCddLFxyXG4gICAgWy9bXkEtWmEtejAtOVxcc10vLnRlc3QodGV4dCksICdcdTg5ODFcdTY3MDlcdTdCMjZcdTUzRjdcdUZGMDhcdTZCRDRcdTU5ODIgISBAICNcdUZGMDknXSxcclxuICAgIFshL1xccy8udGVzdCh0ZXh0KSwgJ1x1NEUwRFx1ODBGRFx1NjcwOVx1N0E3QVx1NjgzQyddLFxyXG4gIF1cclxuICByZXR1cm4gcnVsZXMuZmlsdGVyKChbb2tdKSA9PiAhb2spLm1hcCgoWywgd2h5XSkgPT4gd2h5KVxyXG59XHJcblxyXG4vKipcclxuICogXHU3NTFGXHU2MjEwXHU2RUUxXHU4REIzIFNub3dMdW1hIFx1ODlDNFx1NTIxOVx1NzY4NFx1NUYzQVx1NUJDNlx1NzgwMVx1RkYxQVx1MjI2NTEwIFx1NEY0RFx1MzAwMVx1NjcwOVx1NTkyN1x1NUMwRlx1NTE5OVx1NTQ4Q1x1N0IyNlx1NTNGN1x1MzAwMVx1NjVFMFx1N0E3QVx1NjgzQ1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTVCQzZcdTc4MDFcdUZGMDhcdTRFMERcdTg5ODFcdTUxOTlcdThGREJcdTY1RTVcdTVGRDdcdUZGMDlcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBnZW5lcmF0ZVBhc3N3b3JkKCk6IHN0cmluZyB7XHJcbiAgY29uc3QgYm9keSA9IHJhbmRvbUJ5dGVzKDE4KS50b1N0cmluZygnYmFzZTY0dXJsJykucmVwbGFjZSgvWy1fXS9nLCAnJylcclxuICByZXR1cm4gYEFiJHtib2R5LnNsaWNlKDAsIDE2KX0jOSFgXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTUzRUFcdTYzMTFcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTYyNDBcdTU3MjhcdTc2ODRcdTkwQTNcdTRFMkEgUVEgXHU4RkRCXHU3QTBCXHUzMDAyXHU4QkM2XHU1MjJCXHU0RTBEXHU1MUZBXHU2NzY1XHU1QzMxXHU4RkQ0XHU1NkRFIG51bGxcdUZGMDhcdTVCODFcdTUzRUZcdTRFMERcdTYzQTVcdTUxNjVcdUZGMDlcdTMwMDJcclxuICpcclxuICogXHU4QkE0XHU0RTBEXHU1MUZBXHU1M0Y3XHU3Njg0XHU4RkRCXHU3QTBCXHU0RTBEXHU2M0E1XHU1MTY1XHVGRjFBUVEgXHU5MDAwXHU1MUZBXHU3NjdCXHU1RjU1XHU1NDBFXHU4RkRCXHU3QTBCXHU4RkQ4XHU1NzI4XHVGRjBDXHU0RjQ2IFNub3dMdW1hIFx1OEJBNFx1NEUwRFx1NTFGQVx1NUI4M1x1NzY3Qlx1NUY1NVx1NzY4NFx1NjYyRlx1NTRFQVx1NEUyQVx1NTNGN1x1RkYwQ1xyXG4gKiBcdTYzQTVcdThGREJcdTUzQkJcdTUzRUFcdTRGMUFcdTVGOTdcdTUyMzBcdTRFMDBcdTRFMkFcdThGREVcdTRFMERcdTRFMEFcdTc2ODQgaG9va1x1RkYwQ1x1OEZEOFx1NEYxQVx1NjI4QVx1MzAwQ1x1NkNBMVx1NjNBNVx1NEUwQVx1MzAwRFx1OTUxOVx1NjJBNVx1NjIxMFx1MzAwQ1x1NURGMlx1NjNBNVx1NTE2NVx1MzAwRFx1MzAwMlxyXG4gKiBcdTVERjJcdTdFQ0ZcdThCQTRcdTUxRkFcdTY2MkZcdTUyMkJcdTc2ODRcdTUzRjdcdTc2ODRcdThGREJcdTdBMEJcdTZDMzhcdThGRENcdTRFMERcdTc4QjBcdTMwMDJcclxuICogQHBhcmFtIGxpc3QgXHU2M0E3XHU1MjM2XHU1M0YwXHU3RUQ5XHU3Njg0XHU4RkRCXHU3QTBCXHU1MjE3XHU4ODY4XHUzMDAyXHJcbiAqIEBwYXJhbSBib3RVaW4gXHU2NzNBXHU1NjY4XHU0RUJBIFFRIFx1NTNGN1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTkwMDlcdTRFMkRcdTc2ODRcdThGREJcdTdBMEJcdTRFMEVcdThCRjRcdTY2MEVcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBwaWNrQm90UHJvY2VzcyhsaXN0OiByZWFkb25seSBTbm93THVtYVByb2Nlc3NbXSwgYm90VWluOiBzdHJpbmcpOiBCb3RQcm9jZXNzUGljayB7XHJcbiAgY29uc3QgYm90ID0gU3RyaW5nKGJvdFVpbiB8fCAnJykudHJpbSgpXHJcbiAgY29uc3QgYWxsID0gWy4uLmxpc3RdXHJcbiAgY29uc3QgbWluZSA9IGFsbC5maWx0ZXIoKGl0ZW0pID0+IGl0ZW0udWluID09PSBib3QpXHJcbiAgaWYgKG1pbmUubGVuZ3RoID4gMSkgcmV0dXJuIHsgcHJvYzogbnVsbCwgcmVhc29uOiAnXHU2NzA5XHU1OTFBXHU0RTJBXHU4RkRCXHU3QTBCXHU1OEYwXHU3OUYwXHU2NjJGXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHVGRjBDXHU0RTNBXHU1Qjg5XHU1MTY4XHU4RDc3XHU4OUMxXHU0RTBEXHU2M0E1XHU1MTY1JyB9XHJcbiAgY29uc3Qgb25seSA9IG1pbmVbMF1cclxuICBpZiAob25seSkgcmV0dXJuIHsgcHJvYzogb25seSwgcmVhc29uOiAnJyB9XHJcbiAgY29uc3QgdW5rbm93biA9IGFsbC5maWx0ZXIoKGl0ZW0pID0+ICFpdGVtLnVpbilcclxuICBpZiAodW5rbm93bi5sZW5ndGggPiAxKSB7XHJcbiAgICByZXR1cm4ge1xyXG4gICAgICBwcm9jOiBudWxsLFxyXG4gICAgICByZWFzb246XHJcbiAgICAgICAgJ1Nub3dMdW1hIFx1OEJBNFx1NEUwRFx1NTFGQVx1OEZEOVx1NTFFMFx1NEUyQSBRUSBcdThGREJcdTdBMEJcdTc2N0JcdTVGNTVcdTc2ODRcdTY2MkZcdTU0RUFcdTRFMkFcdTUzRjdcdUZGMENcdTRFM0FcdTVCODlcdTUxNjhcdThENzdcdTg5QzFcdTRFMERcdTYzQTVcdTUxNjVcdTMwMDJcdTUzRUFcdTVGMDBcdTc3NDBcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTkwQTNcdTRFMkEgUVEgXHU1MThEXHU3MEI5XHU0RTAwXHU2QjIxXHUzMDBDXHU2M0E1XHU1MTY1XHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHUzMDBEJyxcclxuICAgIH1cclxuICB9XHJcbiAgY29uc3QgbG9uZSA9IHVua25vd25bMF1cclxuICBpZiAobG9uZSkge1xyXG4gICAgcmV0dXJuIHtcclxuICAgICAgcHJvYzogbnVsbCxcclxuICAgICAgcmVhc29uOiBgJHtsb25lLnBpZH0gXHU4RkRCXHU3QTBCXHU3Njg0IFFRIFx1NjcyQVx1NzY3Qlx1NUY1NVx1RkYwQ1x1OEJGN1x1NTE0OFx1NzY3Qlx1NUY1NSAke2JvdH0gXHU3Njg0IFFRIFx1NUJBMlx1NjIzN1x1N0FFRmAsXHJcbiAgICB9XHJcbiAgfVxyXG4gIHJldHVybiB7IHByb2M6IG51bGwsIHJlYXNvbjogYFx1OEJGN1x1NjI1M1x1NUYwMCAke2JvdH0gXHU3Njg0IFFRIFx1NUJBMlx1NjIzN1x1N0FFRmAgfVxyXG59XHJcblxyXG4vKipcclxuICogXHU2MjhBXHUzMDBDXHU4QkZCIFFRIFx1OEZEQlx1N0EwQlx1NTIxN1x1ODg2OFx1NTkzMVx1OEQyNVx1MzAwRFx1NzY4NFx1OTUxOVx1OEJFRlx1N0ZGQlx1NjIxMFx1NEUzQlx1NEVCQVx1ODBGRFx1NjRDRFx1NEY1Q1x1NzY4NFx1OEJERFx1RkYxQVxyXG4gKiBcdTVCQzZcdTc4MDFcdTVCRjlcdTRFMERcdTRFMEFcdUZGMDh1bmF1dGhvcml6ZWRcdUZGMDlcdTY1RjZcdUZGMENcdTVGMTVcdTVCRkNcdTRFM0JcdTRFQkFcdTUzQkJcdTk3NjJcdTY3N0ZcdTcwQjlcdTMwMENcdTkxQ0RcdTdGNkVcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQzZcdTc4MDFcdTMwMERcdUZGMENcdTgwMENcdTRFMERcdTY2MkZcdTUzRUFcdTc1MjlcdTRFMDBcdTUzRTVcdTMwMENcdTVCQzZcdTc4MDFcdTk1MTlcdThCRUZcdTMwMERcdTMwMDJcclxuICogQHBhcmFtIGVycm9yIFx1NjM1NVx1ODNCN1x1NTIzMFx1NzY4NFx1OTUxOVx1OEJFRlx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTdFRDlcdTRFM0JcdTRFQkFcdTc3MEJcdTc2ODRcdThCRjRcdTY2MEVcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBkZXNjcmliZVByb2Nlc3NMaXN0RXJyb3IoZXJyb3I6IHVua25vd24pOiBzdHJpbmcge1xyXG4gIGNvbnN0IG1lc3NhZ2UgPSAoZXJyb3IgYXMgRXJyb3IpLm1lc3NhZ2VcclxuICBpZiAoZXJyb3IgaW5zdGFuY2VvZiBTbm93THVtYVdlYlVpRXJyb3IgJiYgZXJyb3IuY29kZSA9PT0gJ3VuYXV0aG9yaXplZCcpIHtcclxuICAgIHJldHVybiBgJHttZXNzYWdlfVx1RkYxQVx1NjNEMlx1NEVGNlx1NEZERFx1NUI1OFx1NzY4NFx1NUJDNlx1NzgwMVx1NTQ4Q1x1NUY1M1x1NTI0RFx1NTQyRlx1NTJBOFx1NzY4NCBTbm93THVtYSBcdTc2ODRcdTVCQzZcdTc4MDFcdTRFMERcdTRFMDBcdTgxRjRcdUZGMENcdThCRjdcdTcwQjlcdTUxRkJcdTMwMENcdTkxQ0RcdTdGNkVcdTVCQzZcdTc4MDFcdTMwMERgXHJcbiAgfVxyXG4gIHJldHVybiBtZXNzYWdlXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTUyMUJcdTVFRkEgU25vd0x1bWEgXHU3QkExXHU3NDA2XHU1NjY4XHUzMDAyXHJcbiAqIEBwYXJhbSBvcHRpb25zIFx1ODlDMSBTbm93THVtYU1hbmFnZXJPcHRpb25zXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1N0JBMVx1NzQwNlx1NTY2OFx1NUI5RVx1NEY4Qlx1RkYwOFx1OEZEQlx1N0EwQlx1NTNFNVx1NjdDNFx1NTQ4Q1x1NjNBN1x1NTIzNlx1NTNGMCB0b2tlbiBcdTkwRkRcdTVDMDFcdTg4QzVcdTU3MjhcdTk1RURcdTUzMDVcdTkxQ0NcdUZGMDlcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBjcmVhdGVTbm93THVtYU1hbmFnZXIob3B0aW9uczogU25vd0x1bWFNYW5hZ2VyT3B0aW9ucyk6IFNub3dMdW1hTWFuYWdlciB7XHJcbiAgY29uc3QgeyBkaXIsIHBvcnQsIGJvdFFRLCBlbmRwb2ludCwgbG9nIH0gPSBvcHRpb25zXHJcbiAgY29uc3Qgd2VidWk6IFNub3dMdW1hV2ViVWkgPSBjcmVhdGVTbm93THVtYVdlYlVpKHsgcG9ydCwgcGFzc3dvcmQ6IG9wdGlvbnMucGFzc3dvcmQgfSlcclxuICAvKiogXHU2M0QyXHU0RUY2XHU4MUVBXHU1REYxXHU1NDJGXHU1MkE4XHU3Njg0XHU4RkRCXHU3QTBCXHVGRjFCbnVsbCA9IFx1NEUwRFx1NjYyRlx1NjIxMVx1NEVFQ1x1NTQyRlx1NTJBOFx1NzY4NFx1RkYwQ1x1NjIxNlx1ODAwNVx1NURGMlx1N0VDRlx1OTAwMFx1NTFGQVx1NEU4Nlx1MzAwMiAqL1xyXG4gIGxldCBjaGlsZDogQ2hpbGRQcm9jZXNzIHwgbnVsbCA9IG51bGxcclxuICAvKiogXHU2QjYzXHU1NzI4XHU1NDJGXHU1MkE4XHU0RTJEXHU3Njg0XHU5MEEzXHU0RTAwXHU2QjIxXHU4QzAzXHU3NTI4XHVGRjA4XHU4RkRFXHU3MEI5XHU2MzA5XHU5NEFFXHU2NUY2XHU1OTBEXHU3NTI4XHU1QjgzXHVGRjBDXHU0RTBEXHU5MUNEXHU1OTBEIHNwYXduXHVGRjA5XHUzMDAyICovXHJcbiAgbGV0IHBlbmRpbmc6IFByb21pc2U8U25vd0x1bWFSZXN1bHQ+IHwgbnVsbCA9IG51bGxcclxuICAvKiogXHU2NzAwXHU4RkQxXHU0RTAwXHU2QjIxXHU2M0E1XHU1MTY1XHU3Njg0XHU3RUQzXHU4QkJBXHUzMDAyICovXHJcbiAgbGV0IGxhc3RBdHRhY2g6IEF0dGFjaFJlc3VsdCA9IHsgYXQ6IDAsIG9rOiBmYWxzZSwgbWVzc2FnZTogJycgfVxyXG4gIC8qKiBcdThCQTRcdTRFMERcdTUxRkFcdTUzRjdcdTMwMDFcdTk3NjBcdTRFOEJcdTU0MEVcdTY4MzhcdTVCRjlcdTYyNERcdTYzQTVcdTUxNjVcdTc2ODRcdThGREJcdTdBMEJcdUZGMDhcdTVGNTNcdTUyNERcdTYzQTVcdTUxNjVcdTZENDFcdTdBMEJcdTRFMERcdTRGMUFcdTRFQTdcdTc1MUZcdUZGMENcdTc1NTlcdTdFRDkgT25lQm90IFx1OEZERVx1NjNBNVx1NUM0Mlx1NjNBNVx1NEUwQVx1NTQwRVx1NzY4NFx1NjgzOFx1NUJGOVx1RkYwOVx1MzAwMiAqL1xyXG4gIGxldCBwZW5kaW5nVmVyaWZ5OiBudW1iZXIgfCBudWxsID0gbnVsbFxyXG4gIC8qKiBcdTY3MkNcdTZCMjFcdTc1MzFcdTYyMTFcdTRFRUNcdTYzQTVcdTUxNjVcdTc2ODRcdTkwQTNcdTRFMkFcdThGREJcdTdBMEJcdTUzRjdcdUZGMDhcdTUyMDdcdTYzNjJcdTUyQTlcdTc0MDZcdTUzRjdcdTMwMDFcdTY0QTRcdTk1MDBcdTYzQTVcdTUxNjVcdTY1RjZcdTc1MjhcdUZGMDlcdTMwMDIgKi9cclxuICBsZXQgbGFzdEluamVjdGVkUGlkOiBudW1iZXIgfCBudWxsID0gbnVsbFxyXG4gIC8qKiBcdTdGMTNcdTVCNThcdTkxQ0NcdTc2ODRcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTY2MzVcdTc5RjBcdUZGMDgvc3RhdHVzIFx1NjYyRlx1NTQwQ1x1NkI2NVx1NjJGQ1x1NzY4NFx1RkYwQ1x1NTNFQVx1ODBGRFx1OEJGQlx1N0YxM1x1NUI1OFx1RkYwOVx1MzAwMiAqL1xyXG4gIGxldCBib3ROaWNrbmFtZSA9ICcnXHJcbiAgLyoqIFx1OEZEOVx1NEUyQVx1NjYzNVx1NzlGMFx1NUJGOVx1NUU5NFx1NzY4NFx1NjYyRlx1NTRFQVx1NEUyQVx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1RkYxQlx1NjM2Mlx1NEU4Nlx1NTNGN1x1NUMzMVx1NEY1Q1x1NUU5Rlx1NjVFN1x1NjYzNVx1NzlGMFx1MzAwMiAqL1xyXG4gIGxldCBib3ROaWNrbmFtZUZvciA9ICcnXHJcbiAgLyoqIFx1NEUwQVx1NEUwMFx1NkIyMVx1NjgzOFx1NUJGOVx1OEZEQlx1N0EwQlx1NTIxN1x1ODg2OFx1NzY4NFx1NjVGNlx1OTVGNFx1RkYwOFx1NUJGOVx1OEQyNlx1ODI4Mlx1NkQ0MVx1NzUyOFx1RkYwOVx1MzAwMiAqL1xyXG4gIGxldCBsYXN0UmVjb25jaWxlQXQgPSAwXHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NEVDRVx1OEZEQlx1N0EwQlx1NTIxN1x1ODg2OFx1OTFDQ1x1OEJBNFx1NEUwMFx1OTA0RFx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1NzY4NFx1NjYzNVx1NzlGMFx1RkYwQ1x1NTE5OVx1OEZEQlx1N0YxM1x1NUI1OFx1MzAwMlxyXG4gICAqIEBwYXJhbSBsaXN0IFNub3dMdW1hIFx1NzcwQlx1NTIzMFx1NzY4NCBRUSBcdThGREJcdTdBMEJcdTUyMTdcdTg4NjhcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiByZW1lbWJlckJvdE5pY2tuYW1lKGxpc3Q6IFNub3dMdW1hUHJvY2Vzc1tdKTogdm9pZCB7XHJcbiAgICBjb25zdCBib3QgPSBib3RRUSgpXHJcbiAgICBpZiAoYm90Tmlja25hbWVGb3IgIT09IGJvdCkge1xyXG4gICAgICBib3ROaWNrbmFtZSA9ICcnXHJcbiAgICAgIGJvdE5pY2tuYW1lRm9yID0gYm90XHJcbiAgICB9XHJcbiAgICBjb25zdCBmb3VuZCA9IGxpc3QuZmluZCgoaXRlbSkgPT4gaXRlbS51aW4gPT09IGJvdCAmJiBpdGVtLm5pY2tuYW1lKVxyXG4gICAgaWYgKGZvdW5kKSBib3ROaWNrbmFtZSA9IGZvdW5kLm5pY2tuYW1lXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTYzRDJcdTRFRjZcdTU0MkZcdTUyQThcdTc2ODRcdTkwQTNcdTRFMkFcdThGREJcdTdBMEJcdThGRDhcdTZEM0JcdTc3NDBcdTU0MTdcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdThGREJcdTdBMEJcdTVCNThcdTU3MjhcdTRFMTRcdTZDQTFcdTkwMDBcdTUxRkFcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBhbGl2ZSgpOiBib29sZWFuIHtcclxuICAgIHJldHVybiBCb29sZWFuKGNoaWxkICYmIGNoaWxkLmV4aXRDb2RlID09PSBudWxsICYmICFjaGlsZC5raWxsZWQpXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTdGNTFcdTUxNzNcdTdBRUZcdTUzRTMvXHU2M0E1XHU1M0UzXHU2NzA5XHU2Q0ExXHU2NzA5XHU1NENEXHU1RTk0XHVGRjA4XHU4MEZEXHU1NENEXHU1RTk0ID0gXHU1REYyXHU3RUNGXHU2NzA5XHU1QjlFXHU0RjhCXHU1NzI4XHU4REQxXHVGRjBDXHU1MjJCXHU4RDc3XHU3QjJDXHU0RThDXHU0RTJBXHVGRjA5XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NjJGXHU1NDI2XHU1REYyXHU1NzI4XHU4RkQwXHU4ODRDXHUzMDAyXHJcbiAgICovXHJcbiAgYXN5bmMgZnVuY3Rpb24gcHJvYmVMaXN0ZW5pbmcoKTogUHJvbWlzZTxib29sZWFuPiB7XHJcbiAgICBpZiAoYXdhaXQgZ2F0ZXdheUhlYWx0aHkoZW5kcG9pbnQoKSkpIHJldHVybiB0cnVlXHJcbiAgICBjb25zdCB0YXJnZXQgPSBlbmRwb2ludEhvc3RQb3J0KGVuZHBvaW50KCkuaHR0cFVybCkgPz8gZW5kcG9pbnRIb3N0UG9ydChlbmRwb2ludCgpLndzVXJsKVxyXG4gICAgcmV0dXJuIHRhcmdldCA/IHBvcnRPcGVuKHRhcmdldCkgOiBmYWxzZVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU2MjdFXHU1MUZBXHU1MzYwXHU3NzQwXHU2M0E3XHU1MjM2XHU1M0YwXHU3QUVGXHU1M0UzXHUzMDAxXHU0RTE0XHU3ODZFXHU1QjlFXHU2NjJGXHU5MTREXHU3RjZFXHU3NkVFXHU1RjU1XHU5MUNDXHU5MEEzXHU0RUZEIFNub3dMdW1hIFx1NzY4NFx1OEZEQlx1N0EwQlx1RkYwOFx1OTFDRFx1N0Y2RVx1NUJDNlx1NzgwMVx1NjVGNlx1ODk4MVx1NTE0OFx1NTA1Q1x1NjM4OVx1NUI4M1x1RkYwOVx1MzAwMlxyXG4gICAqIFx1NTNFQVx1OEJBNFx1OERFRlx1NUY4NFx1NTcyOCBTbm93THVtYSBcdTc2RUVcdTVGNTVcdTRFMEJcdTc2ODRcdThGREJcdTdBMEJcdUZGMUFcdTUyMkJcdTc2ODRcdTdBMEJcdTVFOEZcdTUzNjBcdTc3NDBcdThGRDlcdTRFMkFcdTdBRUZcdTUzRTNcdTVDMzFcdTRFMERcdTUyQThcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdThGREJcdTdBMEJcdTUzRjdcdUZGMUJcdTYyN0VcdTRFMERcdTUyMzBcdTdFRDkgMFx1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIGZpbmRSdW5uaW5nUGlkKCk6IFByb21pc2U8bnVtYmVyPiB7XHJcbiAgICBjb25zdCBpbnN0ID0gZGV0ZWN0SW5zdGFsbChkaXIoKSlcclxuICAgIGlmICghaW5zdC5pbnN0YWxsZWQpIHJldHVybiAwXHJcbiAgICBjb25zdCBvdXQgPSBhd2FpdCBuZXcgUHJvbWlzZTxzdHJpbmc+KChyZXNvbHZlKSA9PiB7XHJcbiAgICAgIGV4ZWNGaWxlKCduZXRzdGF0JywgWyctYW5vJywgJy1wJywgJ1RDUCddLCB7IHdpbmRvd3NIaWRlOiB0cnVlIH0sIChlcnJvciwgc3Rkb3V0KSA9PlxyXG4gICAgICAgIHJlc29sdmUoU3RyaW5nKHN0ZG91dCB8fCAnJykpLFxyXG4gICAgICApXHJcbiAgICB9KVxyXG4gICAgY29uc3QgbGluZSA9IG91dFxyXG4gICAgICAuc3BsaXQoL1xccj9cXG4vKVxyXG4gICAgICAuZmluZCgoaXRlbSkgPT4gbmV3IFJlZ0V4cChgMTI3XFxcXC4wXFxcXC4wXFxcXC4xOiR7cG9ydCgpfVxcXFxzK1xcXFxTK1xcXFxzK0xJU1RFTklOR2ApLnRlc3QoaXRlbSkpXHJcbiAgICBjb25zdCBwaWQgPSBOdW1iZXIobGluZSA/IGxpbmUudHJpbSgpLnNwbGl0KC9cXHMrLykucG9wKCkgOiAwKVxyXG4gICAgaWYgKCFwaWQpIHJldHVybiAwXHJcbiAgICBjb25zdCBleGVQYXRoID0gYXdhaXQgbmV3IFByb21pc2U8c3RyaW5nPigocmVzb2x2ZSkgPT4ge1xyXG4gICAgICBleGVjRmlsZShcclxuICAgICAgICAncG93ZXJzaGVsbC5leGUnLFxyXG4gICAgICAgIFsnLU5vUHJvZmlsZScsICctTm9uSW50ZXJhY3RpdmUnLCAnLUNvbW1hbmQnLCBgKEdldC1Qcm9jZXNzIC1JZCAke3BpZH0pLlBhdGhgXSxcclxuICAgICAgICB7IHdpbmRvd3NIaWRlOiB0cnVlIH0sXHJcbiAgICAgICAgKGVycm9yLCBzdGRvdXQpID0+IHJlc29sdmUoU3RyaW5nKHN0ZG91dCB8fCAnJykudHJpbSgpKSxcclxuICAgICAgKVxyXG4gICAgfSlcclxuICAgIHJldHVybiBleGVQYXRoLnRvTG93ZXJDYXNlKCkuc3RhcnRzV2l0aChpbnN0LmRpci50b0xvd2VyQ2FzZSgpKSA/IHBpZCA6IDBcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1ODFFQVx1NjEwOFx1MzAwQ1x1NjNEMlx1NEVGNlx1OTE0RFx1N0Y2RVx1OTFDQ1x1NkNBMVx1NjcwOVx1NjNBN1x1NTIzNlx1NTNGMFx1NUJDNlx1NzgwMVx1MzAwMVx1NEY0NiBTbm93THVtYSBcdThGRDhcdTc1NTlcdTc3NDBcdTY1RTdcdTUxRURcdTYzNkVcdTMwMERcdTMwMDJcclxuICAgKiBcdTUxNzhcdTU3OEJcdTU3M0FcdTY2NkZcdUZGMUFcdTYzRDJcdTRFRjZcdTY1NzBcdTYzNkVcdTc2RUVcdTVGNTVcdTg4QUJcdTZFMDVcdTdBN0EgLyBcdTkxQ0RcdTg4QzVcdUZGMENcdTRGNDYgU25vd0x1bWEgXHU2Q0ExXHU5MUNEXHU4OEM1XHVGRjBDXHU1QjgzXHU3Njg0IGNvbmZpZy93ZWJ1aS5qc29uIFx1OEZEOFx1NTcyOFx1MzAwMlxyXG4gICAqIFx1NjVFN1x1NUJDNlx1NzgwMVx1NkNBMVx1NTczMFx1NjVCOVx1NjI3RVx1NTZERVx1Njc2NVx1RkYwQ1x1NTNFQVx1ODBGRFx1NTA1Q1x1NjM4OVx1NkI2M1x1NTcyOFx1OEZEMFx1ODg0Q1x1NzY4NFx1NUI5RVx1NEY4Qlx1MzAwMVx1NTIyMFx1NjM4OVx1NTFFRFx1NjM2RVx1RkYwQ1x1NTE4RFx1NzUxRlx1NjIxMFx1NEUwMFx1NEUyQVx1NjVCMFx1NUJDNlx1NzgwMVx1NUI1OFx1OEZEQlx1OTE0RFx1N0Y2RVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjYyRlx1NTQyNlx1NTA1QVx1NEU4Nlx1ODFFQVx1NjEwOFx1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIGhlYWxNaXNzaW5nUGFzc3dvcmQoKTogUHJvbWlzZTxib29sZWFuPiB7XHJcbiAgICBpZiAob3B0aW9ucy5wYXNzd29yZCgpKSByZXR1cm4gZmFsc2VcclxuICAgIGNvbnN0IGluc3QgPSBkZXRlY3RJbnN0YWxsKGRpcigpKVxyXG4gICAgaWYgKCFpbnN0Lmluc3RhbGxlZCkgcmV0dXJuIGZhbHNlXHJcbiAgICBjb25zdCBjcmVkZW50aWFsRmlsZSA9IGpvaW4oaW5zdC5kaXIsICdjb25maWcnLCAnd2VidWkuanNvbicpXHJcbiAgICBpZiAoIWV4aXN0c1N5bmMoY3JlZGVudGlhbEZpbGUpKSByZXR1cm4gZmFsc2VcclxuICAgIC8vIFx1NTFFRFx1NjM2RVx1NTNFQVx1NTcyOFx1NTQyRlx1NTJBOFx1NjVGNlx1OEJGQlx1NTNENlx1RkYxQVx1NEUwRFx1OTFDRFx1NTQyRlx1NUMzMVx1NjM2Mlx1NEUwRFx1NjM4OVx1NUJDNlx1NzgwMVx1RkYwQ1x1NjI0MFx1NEVFNVx1NTE0OFx1NjI4QVx1NkI2M1x1NTcyOFx1OEZEMFx1ODg0Q1x1NzY4NFx1NUI5RVx1NEY4Qlx1NTA1Q1x1NjM4OVxyXG4gICAgaWYgKGNoaWxkKSB7XHJcbiAgICAgIHRyeSB7XHJcbiAgICAgICAgY2hpbGQua2lsbCgpXHJcbiAgICAgIH0gY2F0Y2gge1xyXG4gICAgICAgIC8vIFx1NURGMlx1N0VDRlx1OTAwMFx1NEU4NlxyXG4gICAgICB9XHJcbiAgICB9IGVsc2UgaWYgKGF3YWl0IHdlYnVpLnJ1bm5pbmcoKSkge1xyXG4gICAgICBjb25zdCBwaWQgPSBhd2FpdCBmaW5kUnVubmluZ1BpZCgpXHJcbiAgICAgIGlmICghcGlkKSByZXR1cm4gZmFsc2UgLy8gXHU3QUVGXHU1M0UzXHU4OEFCXHU1MjJCXHU3Njg0XHU3QTBCXHU1RThGXHU1MzYwXHU3NzQwXHVGRjBDXHU1MjJCXHU0RTcxXHU1MkE4XHJcbiAgICAgIHRyeSB7XHJcbiAgICAgICAgcHJvY2Vzcy5raWxsKHBpZClcclxuICAgICAgfSBjYXRjaCAoZXJyb3IpIHtcclxuICAgICAgICBsb2cud2FybihgXHU4MUVBXHU2MTA4XHU2M0E3XHU1MjM2XHU1M0YwXHU1QkM2XHU3ODAxXHU1OTMxXHU4RDI1XHVGRjFBXHU1MDVDXHU0RTBEXHU2Mzg5IFNub3dMdW1hXHVGRjA4JHsoZXJyb3IgYXMgRXJyb3IpLm1lc3NhZ2V9XHVGRjA5YClcclxuICAgICAgICByZXR1cm4gZmFsc2VcclxuICAgICAgfVxyXG4gICAgfVxyXG4gICAgZm9yIChsZXQgaSA9IDA7IGkgPCAyMCAmJiAoYXdhaXQgd2VidWkucnVubmluZygpKTsgaSArPSAxKSBhd2FpdCBzbGVlcCg1MDApXHJcbiAgICB0cnkge1xyXG4gICAgICB1bmxpbmtTeW5jKGNyZWRlbnRpYWxGaWxlKVxyXG4gICAgfSBjYXRjaCB7XHJcbiAgICAgIC8vIFx1NTIyMFx1NEUwRFx1NjM4OVx1NUMzMVx1N0VFN1x1N0VFRFx1NzUxRlx1NjIxMFx1NUJDNlx1NzgwMVx1RkYwQ1x1NEUwQlx1NkIyMVx1NTQyRlx1NTJBOFx1NTNFRlx1ODBGRFx1NEVDRFx1NzEzNlx1NzY3Qlx1NUY1NVx1NEUwRFx1NEUwQVxyXG4gICAgfVxyXG4gICAgb3B0aW9ucy5zYXZlUGFzc3dvcmQoZ2VuZXJhdGVQYXNzd29yZCgpLCB0cnVlKVxyXG4gICAgd2VidWkucmVzZXRUb2tlbigpXHJcbiAgICBsb2cuaW5mbygnXHU5MTREXHU3RjZFXHU5MUNDXHU2Q0ExXHU2NzA5XHU2M0E3XHU1MjM2XHU1M0YwXHU1QkM2XHU3ODAxXHVGRjFBXHU1REYyXHU1MjIwXHU5NjY0IFNub3dMdW1hIFx1NjVFN1x1NTFFRFx1NjM2RVx1NUU3Nlx1NzUxRlx1NjIxMFx1NjVCMFx1NUJDNlx1NzgwMVx1RkYwQ1x1OTFDRFx1NTQyRiBTbm93THVtYSBcdTU0MEVcdTc1MUZcdTY1NDgnKVxyXG4gICAgcmV0dXJuIHRydWVcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1OEJCMFx1NEUwMFx1Njc2MVx1NjNBNVx1NTE2NVx1N0VEM1x1OEJCQVx1MzAwMlxyXG4gICAqIEBwYXJhbSBvayBcdTYyMTBcdTUyOUZcdTRFMEVcdTU0MjZcdTMwMDJcclxuICAgKiBAcGFyYW0gbWVzc2FnZSBcdThCRjRcdTY2MEVcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTdFRDNcdThCQkFcdUZGMDhcdTU0MENcdTY1RjZcdTUxOTlcdThGREIgbGFzdEF0dGFjaFx1RkYwOVx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIHJlY29yZChvazogYm9vbGVhbiwgbWVzc2FnZTogc3RyaW5nKTogQXR0YWNoUmVzdWx0IHtcclxuICAgIGxhc3RBdHRhY2ggPSB7IGF0OiBEYXRlLm5vdygpLCBvaywgbWVzc2FnZSB9XHJcbiAgICBpZiAob2spIGxvZy5pbmZvKG1lc3NhZ2UpXHJcbiAgICBlbHNlIGxvZy53YXJuKG1lc3NhZ2UpXHJcbiAgICByZXR1cm4gbGFzdEF0dGFjaFxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU3NzFGXHU2QjYzXHU2MkM5XHU4RDc3XHU4RkRCXHU3QTBCXHVGRjFBXHU2OEMwXHU2RDRCXHU3NkVFXHU1RjU1IFx1MjE5MiBcdTkwN0ZcdTVGMDBcdTVERjJcdTY3MDlcdTVCOUVcdTRGOEIgXHUyMTkyIHNwYXduIFx1MjE5MiBcdTdCNDlcdTYzQTdcdTUyMzZcdTUzRjBcdTU2REVcdThCRERcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTU0MkZcdTUyQThcdTdFRDNcdTY3OUNcdTMwMDJcclxuICAgKi9cclxuICBhc3luYyBmdW5jdGlvbiBsYXVuY2goKTogUHJvbWlzZTxTbm93THVtYVJlc3VsdD4ge1xyXG4gICAgY29uc3QgaW5zdCA9IGRldGVjdEluc3RhbGwoZGlyKCkpXHJcbiAgICBpZiAoIWluc3QuaW5zdGFsbGVkKSB7XHJcbiAgICAgIGxvZy53YXJuKGBcdTRFMERcdTgwRkRcdTU0MkZcdTUyQTggU25vd0x1bWFcdUZGMUEke2luc3QucmVhc29ufWApXHJcbiAgICAgIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogaW5zdC5yZWFzb24gfVxyXG4gICAgfVxyXG4gICAgLy8gXHU2M0QyXHU0RUY2XHU2NTcwXHU2MzZFXHU4OEFCXHU2RTA1XHU4RkM3XHUzMDAxU25vd0x1bWEgXHU4RkQ4XHU3NTU5XHU3NzQwXHU2NUU3XHU1MUVEXHU2MzZFXHVGRjFBXHU1MTQ4XHU3NTI4XHU2NUIwXHU1QkM2XHU3ODAxXHU2NkZGXHU2Mzg5XHVGRjBDXHU1NDI2XHU1MjE5XHU2MkZGXHU3QTdBXHU1QkM2XHU3ODAxXHU3NjdCXHU1RjU1XHU0RTBEXHU0RTBBXHJcbiAgICBhd2FpdCBoZWFsTWlzc2luZ1Bhc3N3b3JkKClcclxuICAgIC8vIFx1NjNBN1x1NTIzNlx1NTNGMFx1NTcyOFx1MzAwMVx1NjIxNlx1ODAwNSBPbmVCb3QgXHU3QUVGXHU1M0UzXHU1NzI4XHVGRjBDXHU5MEZEXHU4QkY0XHU2NjBFXHU1REYyXHU3RUNGXHU2NzA5XHU0RTAwXHU0RTJBXHU1QjlFXHU0RjhCXHVGRjFBXHU3RUREXHU0RTBEXHU1MThEXHU4RDc3XHU3QjJDXHU0RThDXHU0RTJBXHVGRjA4XHU0RjFBXHU2MkEyXHU3QUVGXHU1M0UzXHVGRjA5XHJcbiAgICBpZiAoKGF3YWl0IHdlYnVpLnJ1bm5pbmcoKSkgfHwgKGF3YWl0IHByb2JlTGlzdGVuaW5nKCkpKSB7XHJcbiAgICAgIGxvZy5pbmZvKCdTbm93THVtYSBcdTVERjJcdTdFQ0ZcdTU3MjhcdThGRDBcdTg4NENcdUZGMENcdTRFMERcdTUxOERcdTU0MkZcdTUyQThcdTdCMkNcdTRFOENcdTRFMkFcdTVCOUVcdTRGOEInKVxyXG4gICAgICByZXR1cm4geyBvazogdHJ1ZSwgbWVzc2FnZTogJ1Nub3dMdW1hIFx1NURGMlx1N0VDRlx1NTcyOFx1OEZEMFx1ODg0QycgfVxyXG4gICAgfVxyXG4gICAgLy8gXHU2NUIwXHU4RkRCXHU3QTBCXHU4RDc3XHU2NzY1XHU1NDBFXHU2NUU3XHU3Njg0XHU2M0E1XHU1MTY1XHU5MEZEXHU0RTBEXHU1NzI4XHU0RTg2XHVGRjBDXHU2M0E1XHU1MTY1XHU3RUQzXHU4QkJBXHU0RjVDXHU1RTlGXHVGRjFCXHU1REYyXHU3RUNGXHU1NzI4XHU4REQxXHU3Njg0XHU2MEM1XHU1MUI1XHU0RTBEXHU1MkE4XHJcbiAgICBsYXN0QXR0YWNoID0geyBhdDogMCwgb2s6IGZhbHNlLCBtZXNzYWdlOiAnJyB9XHJcbiAgICBsYXN0SW5qZWN0ZWRQaWQgPSBudWxsXHJcbiAgICBwZW5kaW5nVmVyaWZ5ID0gbnVsbFxyXG4gICAgY29uc3QgZXhlID0gaW5zdC5ub2RlRXhlIHx8IHByb2Nlc3MuZXhlY1BhdGhcclxuICAgIGNvbnN0IGVudjogTm9kZUpTLlByb2Nlc3NFbnYgPSB7IC4uLnByb2Nlc3MuZW52LCBTTk9XTFVNQV9IT09LX0FVVE9MT0FEOiAnMCcsIFNOT1dMVU1BX1VQREFURV9DSEVDSzogJzAnIH1cclxuICAgIGRlbGV0ZSBlbnYuU05PV0xVTUFfSE9PS19BVVRPTE9BRF9BTExcclxuICAgIGRlbGV0ZSBlbnYuRUxFQ1RST05fUlVOX0FTX05PREVcclxuICAgIGRlbGV0ZSBlbnYuTk9ERV9PUFRJT05TXHJcbiAgICBkZWxldGUgZW52LlNOT1dMVU1BX1dFQlVJX0JPT1RTVFJBUF9QQVNTV09SRFxyXG4gICAgLy8gXHU2Q0ExXHU1RTI2XHU4MUVBXHU1REYxXHU3Njg0IG5vZGUuZXhlXHVGRjFBXHU3NTI4XHU1QkJGXHU0RTNCXHU4RkRCXHU3QTBCXHU3Njg0IE5vZGUgXHU4RDc3XHU2NzY1XHVGRjA4RWxlY3Ryb24gXHU1QkJGXHU0RTNCXHU4OTgxXHU5NzYwXHU4RkQ5XHU0RTJBXHU1RjAwXHU1MTczXHU1RjUzXHU2NjZFXHU5MDFBIE5vZGUgXHU4REQxXHVGRjA5XHJcbiAgICBpZiAoIWluc3Qubm9kZUV4ZSkgZW52LkVMRUNUUk9OX1JVTl9BU19OT0RFID0gJzEnXHJcbiAgICAvLyBcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQzZcdTc4MDFcdTUxNjhcdTgxRUFcdTUyQThcdUZGMUFcdThGRDhcdTZDQTFcdTY3MDlcdTUxRURcdTYzNkVcdTY1ODdcdTRFRjZcdUZGMDhcdTdCMkNcdTRFMDBcdTZCMjFcdTU0MkZcdTUyQTggLyBcdTUyMUFcdTkxQ0RcdTdGNkVcdUZGMDlcdTY1RjZcdUZGMENcdTc1MzFcdTYzRDJcdTRFRjZcdTc1MUZcdTYyMTBcdTVGM0FcdTVCQzZcdTc4MDFcdTRFQTRcdTdFRDkgU25vd0x1bWEgXHU1RjUzXHU1MjFEXHU1OUNCXHU1QkM2XHU3ODAxXHJcbiAgICBpZiAoIWV4aXN0c1N5bmMoam9pbihpbnN0LmRpciwgJ2NvbmZpZycsICd3ZWJ1aS5qc29uJykpKSB7XHJcbiAgICAgIGxldCBwdyA9IG9wdGlvbnMucGFzc3dvcmQoKVxyXG4gICAgICBpZiAoIXB3KSB7XHJcbiAgICAgICAgcHcgPSBnZW5lcmF0ZVBhc3N3b3JkKClcclxuICAgICAgICBvcHRpb25zLnNhdmVQYXNzd29yZChwdywgdHJ1ZSlcclxuICAgICAgICBsb2cuaW5mbygnXHU1REYyXHU0RTNBIFNub3dMdW1hIFx1NjNBN1x1NTIzNlx1NTNGMFx1ODFFQVx1NTJBOFx1NzUxRlx1NjIxMFx1NUJDNlx1NzgwMScpXHJcbiAgICAgIH1cclxuICAgICAgZW52LlNOT1dMVU1BX1dFQlVJX0JPT1RTVFJBUF9QQVNTV09SRCA9IHB3XHJcbiAgICB9XHJcbiAgICBsZXQgcHJvYzogQ2hpbGRQcm9jZXNzXHJcbiAgICB0cnkge1xyXG4gICAgICBwcm9jID0gc3Bhd24oZXhlLCBbJy4vaW5kZXgubWpzJ10sIHtcclxuICAgICAgICBjd2Q6IGluc3QuZGlyLFxyXG4gICAgICAgIGVudixcclxuICAgICAgICB3aW5kb3dzSGlkZTogdHJ1ZSxcclxuICAgICAgICBkZXRhY2hlZDogZmFsc2UsXHJcbiAgICAgICAgc3RkaW86IFsnaWdub3JlJywgJ3BpcGUnLCAncGlwZSddLFxyXG4gICAgICB9KVxyXG4gICAgfSBjYXRjaCAoZXJyb3IpIHtcclxuICAgICAgcmV0dXJuIHsgb2s6IGZhbHNlLCBtZXNzYWdlOiBgXHU1NDJGXHU1MkE4XHU1OTMxXHU4RDI1XHVGRjFBJHsoZXJyb3IgYXMgRXJyb3IpLm1lc3NhZ2V9YCB9XHJcbiAgICB9XHJcbiAgICBjaGlsZCA9IHByb2NcclxuICAgIC8vIFx1NjM2Mlx1OEZEQlx1N0EwQlx1NEU4Nlx1RkYwQ1x1NjVFNyB0b2tlbiBcdTRFMDBcdTVGOEJcdTRGNUNcdTVFOUZcclxuICAgIHdlYnVpLnJlc2V0VG9rZW4oKVxyXG4gICAgLyoqXHJcbiAgICAgKiBcdThGNkNcdTUzRDFcdTVCNTBcdThGREJcdTdBMEJcdThGOTNcdTUxRkFcdUZGMUFcdTUzRUFcdTc1NTlcdTYzOTJcdTk2OUNcdTk3MDBcdTg5ODFcdTc2ODRcdTU0NEFcdThCNjZcdTRFMEVcdTUxNzNcdTk1MkVcdTcyQjZcdTYwMDFcdUZGMUJcdTUxRURcdTYzNkVcdTMwMDFcdTgwNEFcdTU5MjlcdTY2MEVcdTdFQzZcdTU0OENcdTRGOEJcdTg4NENcdTdFREZcdThCQTFcdTRFMERcdThGREJcdTY1RTVcdTVGRDdcdTMwMDJcclxuICAgICAqIEBwYXJhbSBjaHVuayBcdTRFMDBcdTZCQjVcdThGOTNcdTUxRkFcdTMwMDJcclxuICAgICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAgICovXHJcbiAgICBjb25zdCByZWxheSA9IChjaHVuazogQnVmZmVyKTogdm9pZCA9PiB7XHJcbiAgICAgIGZvciAoY29uc3QgbGluZSBvZiBjaHVuay50b1N0cmluZygndXRmOCcpLnNwbGl0KC9cXHI/XFxuLykpIHtcclxuICAgICAgICBjb25zdCB0ZXh0ID0gbGluZS50cmltKClcclxuICAgICAgICBpZiAoIXRleHQpIGNvbnRpbnVlXHJcbiAgICAgICAgaWYgKC9cdTVCQzZcdTc4MDF8cGFzc3dvcmR8Y3JlZGVudGlhbHxcdTUxRURcdTYzNkV8dG9rZW4vaS50ZXN0KHRleHQpKSBjb250aW51ZVxyXG4gICAgICAgIGlmICh0ZXh0LmluY2x1ZGVzKCdbRXZlbnRdJykgfHwgdGV4dC5pbmNsdWRlcygnW0JyaWRnZS5BY3Rpb25dJykpIGNvbnRpbnVlXHJcbiAgICAgICAgLy8gXHU3NjdEXHU1NDBEXHU1MzU1XHVGRjFBXHU1NDRBXHU4QjY2L1x1OTUxOVx1OEJFRlx1MzAwMVx1NjNBNVx1NTE2NVx1NkQ0MVx1N0EwQlx1MzAwMU9uZUJvdCBcdTcyQjZcdTYwMDFcdTRFMEVcdTU0MkZcdTUyQThcdTY4MDdcdThCQjBcdUZGMUJcdTgwNTRcdTdDRkJcdTRFQkFcdTdGMTNcdTVCNThcdTdCNDlcdTRGOEJcdTg4NENcdTdFREZcdThCQTFcdTc2RjRcdTYzQTVcdTRFMjJcdTYzODlcdTMwMDJcclxuICAgICAgICBpZiAodGV4dC5pbmNsdWRlcygncmtleXMgbG9hZGVkJykpIGNvbnRpbnVlXHJcbiAgICAgICAgY29uc3QgaW1wb3J0YW50ID0gUkVMQVlfS0VFUC50ZXN0KHRleHQpIHx8IFJFTEFZX1dBUk1VUF9GQUlMRUQudGVzdCh0ZXh0KVxyXG4gICAgICAgIGlmICghaW1wb3J0YW50KSBjb250aW51ZVxyXG4gICAgICAgIGNvbnN0IGN1dCA9IHRleHQuc2xpY2UoMCwgNDAwKVxyXG4gICAgICAgIC8vIFx1NjI4QSBTbm93THVtYSBcdTgxRUFcdTVFMjZcdTc2ODRcdTdFQTdcdTUyMkJcdTVFMjZcdThGQzdcdTY3NjVcdUZGMENcdTk3NjJcdTY3N0ZcdTYzMDlcdTdFQTdcdTUyMkJcdThGQzdcdTZFRTRcdTY1RjZcdTU0NEFcdThCNjZcdTRFMERcdTRGMUFcdTg4QUIgZGVidWcgXHU2REY5XHU2Q0ExXHUzMDAyXHJcbiAgICAgICAgaWYgKC9cXGIoRVJST1J8RkFUQUwpXFxiLy50ZXN0KHRleHQpKSBsb2cuZXJyb3IoY3V0KVxyXG4gICAgICAgIGVsc2UgaWYgKC9cXGJXQVJOXFxiLy50ZXN0KHRleHQpKSBsb2cud2FybihjdXQpXHJcbiAgICAgICAgZWxzZSBsb2cuZGVidWcoY3V0KVxyXG4gICAgICB9XHJcbiAgICB9XHJcbiAgICBwcm9jLnN0ZG91dD8ub24oJ2RhdGEnLCByZWxheSlcclxuICAgIHByb2Muc3RkZXJyPy5vbignZGF0YScsIHJlbGF5KVxyXG4gICAgcHJvYy5vbignZXhpdCcsIChjb2RlKSA9PiB7XHJcbiAgICAgIGxvZy53YXJuKGBTbm93THVtYSBcdTkwMDBcdTUxRkFcdTRFODZcdUZGMDhjb2RlICR7Y29kZX1cdUZGMDlgKVxyXG4gICAgICBpZiAoY2hpbGQgPT09IHByb2MpIGNoaWxkID0gbnVsbFxyXG4gICAgfSlcclxuICAgIHByb2Mub24oJ2Vycm9yJywgKGVycm9yKSA9PiB7XHJcbiAgICAgIGxvZy53YXJuKCdcdTU0MkZcdTUyQTggU25vd0x1bWEgXHU1MUZBXHU5NTE5XHVGRjFBJywgZXJyb3IubWVzc2FnZSlcclxuICAgICAgaWYgKGNoaWxkID09PSBwcm9jKSBjaGlsZCA9IG51bGxcclxuICAgIH0pXHJcbiAgICBsb2cuaW5mbyhgXHU1REYyXHU1NzI4XHU1NDBFXHU1M0YwXHU1NDJGXHU1MkE4IFNub3dMdW1hXHVGRjA4cGlkICR7cHJvYy5waWQgPz8gJz8nfVx1RkYwOWApXHJcblxyXG4gICAgZm9yIChsZXQgd2FpdGVkID0gMDsgd2FpdGVkIDwgU1RBUlRfVElNRU9VVDsgd2FpdGVkICs9IFNUQVJUX0lOVEVSVkFMKSB7XHJcbiAgICAgIGF3YWl0IHNsZWVwKFNUQVJUX0lOVEVSVkFMKVxyXG4gICAgICBpZiAoYXdhaXQgd2VidWkucnVubmluZygpKSB7XHJcbiAgICAgICAgbG9nLmluZm8oYFNub3dMdW1hIFx1NjNBN1x1NTIzNlx1NTNGMFx1NURGMlx1NTQyRlx1NTJBOFx1RkYwOCR7d2VidWkuYmFzZSgpfVx1RkYwOWApXHJcbiAgICAgICAgLy8gXHU1MjFBXHU1NDJGXHU1MkE4XHU2NUY2XHU1QkM2XHU3ODAxXHU2NjJGXHU2M0QyXHU0RUY2XHU4MUVBXHU1REYxXHU0RUE0XHU4RkM3XHU1M0JCXHU3Njg0XHVGRjBDXHU3NjdCXHU1RjU1XHU0RTAwXHU2QjIxXHU1RkM1XHU2MjEwXHVGRjFCXHU0RTRCXHU1NDBFXHU5NzYyXHU2NzdGXHU1QzMxXHU4MEZEXHU2NjNFXHU3OTNBXHU1MUM2XHU3ODZFXHU3MkI2XHU2MDAxXHJcbiAgICAgICAgdm9pZCB3ZWJ1aS5sb2dpbigpLmNhdGNoKCgpID0+IHt9KVxyXG4gICAgICAgIHJldHVybiB7IG9rOiB0cnVlLCBtZXNzYWdlOiAnXHU1REYyXHU1NDJGXHU1MkE4JyB9XHJcbiAgICAgIH1cclxuICAgICAgaWYgKCFhbGl2ZSgpKSByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6ICdTbm93THVtYSBcdTU0MkZcdTUyQThcdTU0MEVcdTlBNkNcdTRFMEFcdTkwMDBcdTUxRkFcdTRFODZcdUZGMDhcdTc3MEJcdTY1RTVcdTVGRDdcdTkxQ0NcdTc2ODQgc25vd2x1bWEgXHU2QkI1XHVGRjA5JyB9XHJcbiAgICB9XHJcbiAgICByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6ICdcdTdCNDlcdTRFODYgMjAgXHU3OUQyXHU2M0E3XHU1MjM2XHU1M0YwXHU4RkQ4XHU2Q0ExXHU4RDc3XHU2NzY1XHVGRjA4XHU3NzBCXHU2NUU1XHU1RkQ3XHU5MUNDXHU3Njg0IHNub3dsdW1hIFx1NkJCNVx1RkYwOScgfVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU1NDJGXHU1MkE4XHU0RTAwXHU2QjIxXHVGRjA4XHU4RkRFXHU3MEI5XHU1OTBEXHU3NTI4XHU1NDBDXHU0RTAwXHU0RTJBIFByb21pc2VcdUZGMDlcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTU0MkZcdTUyQThcdTdFRDNcdTY3OUNcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBzdGFydE9uY2UoKTogUHJvbWlzZTxTbm93THVtYVJlc3VsdD4ge1xyXG4gICAgaWYgKCFwZW5kaW5nKSB7XHJcbiAgICAgIHBlbmRpbmcgPSBsYXVuY2goKS5maW5hbGx5KCgpID0+IHtcclxuICAgICAgICBwZW5kaW5nID0gbnVsbFxyXG4gICAgICB9KVxyXG4gICAgfVxyXG4gICAgcmV0dXJuIHBlbmRpbmdcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1OEZEOVx1NEUyQVx1OEZEQlx1N0EwQlx1OEZEOFx1NTcyOFx1NEUwRFx1NTcyOFx1RkYwOFx1NTIyNFx1NjVBRCBRUSBcdTY2MkZcdTU0MjZcdTg4QUJcdTUxNzNcdTYzODlcdUZGMUJcdTRFMERcdTRGOURcdThENTYgU25vd0x1bWEgXHU2M0E3XHU1MjM2XHU1M0YwXHU3NjdCXHU1RjU1XHVGRjA5XHUzMDAyXHJcbiAgICogQHBhcmFtIHBpZCBcdThGREJcdTdBMEJcdTUzRjdcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdThGREJcdTdBMEJcdTVCNThcdTU3MjhcdUZGMDhcdTU0MkJcdTY1RTBcdTY3NDNcdTk2NTBcdTY3RTVcdThCRTJcdUZGMENcdTkwQTNcdTRFNUZcdThCRjRcdTY2MEVcdTVCODNcdThGRDhcdTZEM0JcdTc3NDBcdUZGMDlcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBwaWRBbGl2ZShwaWQ6IG51bWJlcik6IGJvb2xlYW4ge1xyXG4gICAgdHJ5IHtcclxuICAgICAgcHJvY2Vzcy5raWxsKHBpZCwgMClcclxuICAgICAgcmV0dXJuIHRydWVcclxuICAgIH0gY2F0Y2ggKGVycm9yKSB7XHJcbiAgICAgIC8vIEVTUkNIID0gXHU4RkRCXHU3QTBCXHU0RTBEXHU1QjU4XHU1NzI4XHVGRjFCRVBFUk0gPSBcdThGREJcdTdBMEJcdTU3MjhcdTRGNDZcdTZDQTFcdTY3NDNcdTk2NTBcdUZGMENcdTRFQ0RcdTcxMzZcdTdCOTdcdTZEM0JcdTc3NDBcclxuICAgICAgcmV0dXJuIChlcnJvciBhcyBOb2RlSlMuRXJybm9FeGNlcHRpb24pLmNvZGUgPT09ICdFUEVSTSdcclxuICAgIH1cclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NTQwRVx1NTNGMFx1NUJGOVx1OEQyNlx1RkYxQVx1OEJBOVx1MzAwQ1FRIFx1NURGMlx1NjNBNVx1NTE2NVx1MzAwRFx1OERERlx1NEUwQVx1NzcxRlx1NUI5RVx1NzJCNlx1NjAwMVx1RkYwOFx1NTNFQVx1OEJCMFx1NzJCNlx1NjAwMVx1N0ZGQlx1OEY2Q1x1RkYwQ1x1NEUwRFx1NTIzN1x1NjVGNlx1OTVGNFx1N0VCRlx1RkYwOVx1MzAwMlxyXG4gICAqIEBwYXJhbSBydW5uaW5nIFx1NUY1M1x1NTI0RFx1NjNBMlx1NkQ0Qlx1NTIzMFx1NzY4NCBTbm93THVtYSBcdThGRDBcdTg4NENcdTcyQjZcdTYwMDFcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICAgKi9cclxuICBhc3luYyBmdW5jdGlvbiByZWNvbmNpbGVBdHRhY2gocnVubmluZzogYm9vbGVhbik6IFByb21pc2U8dm9pZD4ge1xyXG4gICAgaWYgKCFydW5uaW5nKSB7XHJcbiAgICAgIC8vIFNub3dMdW1hIFx1NkNBMVx1NEU4Nlx1RkYwQ1x1NkNFOFx1NTE2NVx1OTY4Rlx1NUI4M1x1NEUwMFx1OEQ3N1x1NkNBMVx1RkYxQVx1NjVFN1x1N0VEM1x1OEJCQVx1MzAwMVx1OEZEQlx1N0EwQlx1NTNGN1x1MzAwMVx1NUY4NVx1NjgzOFx1NUJGOVx1NEUwMFx1NUY4Qlx1NEY1Q1x1NUU5RlxyXG4gICAgICBpZiAobGFzdEF0dGFjaC5vaykge1xyXG4gICAgICAgIGxhc3RBdHRhY2ggPSB7IGF0OiAwLCBvazogZmFsc2UsIG1lc3NhZ2U6ICcnIH1cclxuICAgICAgICBsb2cuaW5mbygnU25vd0x1bWEgXHU1REYyXHU1MDVDXHU2QjYyXHVGRjBDXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU3Njg0XHU2M0E1XHU1MTY1XHU0RTAwXHU1RTc2XHU1OTMxXHU2NTQ4JylcclxuICAgICAgfVxyXG4gICAgICBsYXN0SW5qZWN0ZWRQaWQgPSBudWxsXHJcbiAgICAgIHBlbmRpbmdWZXJpZnkgPSBudWxsXHJcbiAgICAgIHJldHVyblxyXG4gICAgfVxyXG4gICAgLy8gXHU3QjJDXHU0RTAwXHU5MDUzXHVGRjA4XHU0RTBEXHU5NzAwXHU4OTgxXHU2M0E3XHU1MjM2XHU1M0YwXHU3NjdCXHU1RjU1XHVGRjA5XHVGRjFBXHU2MjExXHU0RUVDXHU2Q0U4XHU1MTY1XHU4RkM3XHU3Njg0XHU5MEEzXHU0RTJBIFFRIFx1OEZEQlx1N0EwQlx1NkNBMVx1NEU4Nlx1RkYwQ1x1NkNFOFx1NTE2NVx1NEUwMFx1NUI5QVx1OERERlx1Nzc0MFx1NkNBMVx1NEU4NlxyXG4gICAgaWYgKGxhc3RJbmplY3RlZFBpZCAhPT0gbnVsbCAmJiAhcGlkQWxpdmUobGFzdEluamVjdGVkUGlkKSkge1xyXG4gICAgICBjb25zdCBwaWQgPSBsYXN0SW5qZWN0ZWRQaWRcclxuICAgICAgbGFzdEF0dGFjaCA9IHsgYXQ6IDAsIG9rOiBmYWxzZSwgbWVzc2FnZTogJycgfVxyXG4gICAgICBsYXN0SW5qZWN0ZWRQaWQgPSBudWxsXHJcbiAgICAgIGlmIChwZW5kaW5nVmVyaWZ5ID09PSBwaWQpIHBlbmRpbmdWZXJpZnkgPSBudWxsXHJcbiAgICAgIGxvZy5pbmZvKGBcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTc2ODQgUVEgXHU4RkRCXHU3QTBCXHVGRjA4cGlkICR7cGlkfVx1RkYwOVx1NURGMlx1OTAwMFx1NTFGQVx1RkYwQ1x1NjNBNVx1NTE2NVx1NzJCNlx1NjAwMVx1NURGMlx1NjZGNFx1NkI2M1x1NEUzQVx1NjcyQVx1NjNBNVx1NTE2NWApXHJcbiAgICAgIHJldHVyblxyXG4gICAgfVxyXG4gICAgLy8gXHU1Rjg1XHU2ODM4XHU1QkY5XHU3Njg0XHU4RkRCXHU3QTBCXHU0RTVGXHU2Q0ExXHU0RTg2XHVGRjFBXHU2Q0ExXHU2NzA5IGhvb2sgXHU1M0VGXHU2ODM4XHU1QkY5XHVGRjBDXHU2MjRCXHU2N0M0XHU0RTAwXHU4RDc3XHU0RjVDXHU1RTlGXHJcbiAgICBpZiAocGVuZGluZ1ZlcmlmeSAhPT0gbnVsbCAmJiAhcGlkQWxpdmUocGVuZGluZ1ZlcmlmeSkpIHBlbmRpbmdWZXJpZnkgPSBudWxsXHJcbiAgICAvLyBcdTdCMkNcdTRFOENcdTkwNTNcdTk3MDBcdTg5ODFcdTc2N0JcdTVGNTVcdUZGMUFcdTZDQTEgdG9rZW4gXHU2NUY2XHU4REYzXHU4RkM3XHU4RkRCXHU3QTBCXHU2ODM4XHU1QkY5XHVGRjBDXHU3RUREXHU0RTBEXHU0RTNBXHU0RTg2XHU1QkY5XHU4RDI2XHU1M0JCXHU2MjUzIC9hcGkvbG9naW5cclxuICAgIGlmICghd2VidWkuaGFzVG9rZW4oKSkgcmV0dXJuXHJcbiAgICBpZiAoRGF0ZS5ub3coKSAtIGxhc3RSZWNvbmNpbGVBdCA8IFJFQ09OQ0lMRV9JTlRFUlZBTCkgcmV0dXJuXHJcbiAgICBsYXN0UmVjb25jaWxlQXQgPSBEYXRlLm5vdygpXHJcbiAgICAvLyBcdTUyMUFcdTYzQTVcdTUxNjVcdTYyMTBcdTUyOUZcdTc2ODRcdTUxRTBcdTc5RDJcdTUxODUgaG9vayBcdThGREVcdTYzQTVcdTUzRUZcdTgwRkRcdThGRDhcdTZDQTFcdTVFRkFcdTU5N0RcdUZGMENcdThGRDlcdTY3MUZcdTk1RjRcdTUzRUFcdTg4NjVcdTRFMERcdTRGNUNcdTVFOUZcclxuICAgIGNvbnN0IGluR3JhY2UgPSBsYXN0QXR0YWNoLm9rICYmIERhdGUubm93KCkgLSBsYXN0QXR0YWNoLmF0IDwgUkVDT05DSUxFX0dSQUNFXHJcbiAgICBsZXQgbGlzdDogU25vd0x1bWFQcm9jZXNzW11cclxuICAgIHRyeSB7XHJcbiAgICAgIGxpc3QgPSBhd2FpdCB3ZWJ1aS5wcm9jZXNzZXMoKVxyXG4gICAgfSBjYXRjaCB7XHJcbiAgICAgIC8vIFx1NjNBN1x1NTIzNlx1NTNGMFx1OEZEOVx1OEY2RVx1NkNBMVx1NTZERVx1OEJERFx1RkYxQVx1NEZERFx1NjMwMVx1NzNCMFx1NzJCNlx1RkYwQ1x1NEUwQlx1NEUwMFx1OEY2RVx1NTE4RFx1NUJGOVxyXG4gICAgICByZXR1cm5cclxuICAgIH1cclxuICAgIHJlbWVtYmVyQm90Tmlja25hbWUobGlzdClcclxuICAgIGNvbnN0IGJvdCA9IGJvdFFRKClcclxuICAgIC8qKlxyXG4gICAgICogXHU4RkQ5XHU0RTJBXHU4RkRCXHU3QTBCXHU2NjJGXHU0RTBEXHU2NjJGXHU2MjExXHU0RUVDXHU2Q0U4XHU1MTY1XHU3Njg0XHVGRjA4XHU2NzJDXHU2QjIxXHU4QkIwXHU1RjU1XHU2MjE2XHU1Rjg1XHU2ODM4XHU1QkY5XHU3Njg0XHVGRjA5XHUzMDAyXHU1MjJCXHU0RUJBXHU2MjRCXHU1MkE4XHU2M0E1XHU1MTY1XHU3Njg0XHU4RkRCXHU3QTBCXHU0RTAwXHU1RjhCXHU0RTBEXHU3OEIwXHUzMDAyXHJcbiAgICAgKiBAcGFyYW0gaXRlbSBcdThGREJcdTdBMEJcdTMwMDJcclxuICAgICAqIEByZXR1cm5zIFx1NjYyRiA9IFx1NTNFRlx1NEVFNVx1NjMwOVx1NUJGOVx1OEQyNlx1N0VEM1x1OEJCQVx1NTkwNFx1NzQwNlx1MzAwMlxyXG4gICAgICovXHJcbiAgICBjb25zdCBvdXJzID0gKGl0ZW06IFNub3dMdW1hUHJvY2Vzcyk6IGJvb2xlYW4gPT4gaXRlbS5waWQgPT09IGxhc3RJbmplY3RlZFBpZCB8fCBpdGVtLnBpZCA9PT0gcGVuZGluZ1ZlcmlmeVxyXG4gICAgLy8gXHU4RUFCXHU0RUZEXHU1REYyXHU3ODZFXHU4QkE0XHU0RTE0XHU0RTBEXHU2NjJGXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHVGRjFBXHU3QUNCXHU1MjNCXHU2NEE0XHU5NTAwXHUzMDAyXHU0RTNCXHU0RUJBXHU3Njg0XHU0RTNCXHU1M0Y3XHU3RUREXHU0RTBEXHU4MEZEXHU3NTU5XHU1NzI4IGhvb2sgXHU0RTBBXHVGRjA4XHU4OUMxXHU2NTg3XHU0RUY2XHU1OTM0XHU3Njg0XHU3ODZDXHU3RUE2XHU2NzVGXHVGRjA5XHJcbiAgICBjb25zdCBpbXBvc3RvciA9IGxpc3QuZmluZChcclxuICAgICAgKGl0ZW0pID0+IG91cnMoaXRlbSkgJiYgaXRlbS5pbmplY3RlZCAmJiBib3QgIT09ICcnICYmIGl0ZW0udWluICE9PSAnJyAmJiBpdGVtLnVpbiAhPT0gYm90LFxyXG4gICAgKVxyXG4gICAgaWYgKGltcG9zdG9yKSB7XHJcbiAgICAgIGNvbnN0IHBpZCA9IGltcG9zdG9yLnBpZFxyXG4gICAgICBsZXQgdW5kb25lID0gZmFsc2VcclxuICAgICAgdHJ5IHtcclxuICAgICAgICB1bmRvbmUgPSAoYXdhaXQgd2VidWkudW5sb2FkKHBpZCkpLm9rXHJcbiAgICAgIH0gY2F0Y2ggKGVycm9yKSB7XHJcbiAgICAgICAgbG9nLndhcm4oYFx1NjRBNFx1OTUwMCBwaWQgJHtwaWR9IFx1NzY4NFx1NkNFOFx1NTE2NVx1NTFGQVx1OTUxOVx1RkYxQSR7KGVycm9yIGFzIEVycm9yKS5tZXNzYWdlfWApXHJcbiAgICAgIH1cclxuICAgICAgaWYgKHVuZG9uZSkge1xyXG4gICAgICAgIGxhc3RBdHRhY2ggPSB7XHJcbiAgICAgICAgICBhdDogRGF0ZS5ub3coKSxcclxuICAgICAgICAgIG9rOiBmYWxzZSxcclxuICAgICAgICAgIG1lc3NhZ2U6IGBwaWQgJHtwaWR9IFx1NzY3Qlx1NUY1NVx1NzY4NFx1NjYyRiAke2ltcG9zdG9yLnVpbn1cdUZGMENcdTRFMERcdTY2MkZcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjcgJHtib3R9XHVGRjBDXHU1REYyXHU2NEE0XHU5NTAwXHU2M0E1XHU1MTY1YCxcclxuICAgICAgICB9XHJcbiAgICAgICAgbGFzdEluamVjdGVkUGlkID0gbnVsbFxyXG4gICAgICAgIHBlbmRpbmdWZXJpZnkgPSBudWxsXHJcbiAgICAgICAgbG9nLndhcm4obGFzdEF0dGFjaC5tZXNzYWdlKVxyXG4gICAgICB9IGVsc2Uge1xyXG4gICAgICAgIC8vIFx1NjRBNFx1NEUwRFx1NjM4OVx1NUMzMVx1NjMwOVx1NjcyQVx1NjNBNVx1NTE2NVx1NTkwNFx1NzQwNlx1RkYwQ1x1NEUwQlx1NEUwMFx1OEY2RVx1NjNBNVx1Nzc0MFx1NjRBNFx1RkYxQVx1NTIyQlx1OEJBOVx1OTUxOVx1OEJFRlx1OEQyNlx1NTNGN1x1NEUwMFx1NzZGNFx1NjMwMlx1NTcyOCBob29rIFx1NEUwQVxyXG4gICAgICAgIGxhc3RBdHRhY2ggPSB7IGF0OiAwLCBvazogZmFsc2UsIG1lc3NhZ2U6ICcnIH1cclxuICAgICAgICBsb2cud2FybihgcGlkICR7cGlkfSBcdTc2N0JcdTVGNTVcdTc2ODRcdTY2MkYgJHtpbXBvc3Rvci51aW59XHVGRjBDXHU0RTBEXHU2NjJGXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3ICR7Ym90fVx1RkYwQ1x1NEY0Nlx1NjRBNFx1OTUwMFx1NkNFOFx1NTE2NVx1NTkzMVx1OEQyNVx1RkYwQ1x1NEUwQlx1NEUwMFx1OEY2RVx1OTFDRFx1OEJENWApXHJcbiAgICAgIH1cclxuICAgICAgcmV0dXJuXHJcbiAgICB9XHJcbiAgICAvLyBcdTUzRUFcdThCQTRcdTMwMENcdThEMjZcdTUzRjdcdTc4NkVcdThCQTRcdTY2MkZcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTMwMERcdTc2ODRcdThGREJcdTdBMEJcdUZGMUJcdThCQTRcdTRFMERcdTUxRkFcdTUzRjdcdTc2ODRcdTdFRERcdTRFMERcdTUzNDdcdTdFQTdcdTYyMTBcdTVERjJcdTYzQTVcdTUxNjVcclxuICAgIGNvbnN0IG1pbmUgPSBsaXN0LmZpbmQoKGl0ZW0pID0+IGl0ZW0uaW5qZWN0ZWQgJiYgaXRlbS5jb25uZWN0ZWQgJiYgYm90ICE9PSAnJyAmJiBpdGVtLnVpbiA9PT0gYm90KVxyXG4gICAgLy8gXHU2MjExXHU0RUVDXHU2Q0U4XHU1MTY1XHU3Njg0XHU4RkRCXHU3QTBCXHU4RkQ4XHU1NzI4XHUzMDAxXHU4RkRFXHU2M0E1XHU0RTVGXHU2QjYzXHU1RTM4XHVGRjBDXHU1M0VBXHU2NjJGIFNub3dMdW1hIFx1OEZEOFx1NkNBMVx1NjJBNVx1NTFGQVx1OEQyNlx1NTNGN1x1RkYxQVx1NEZERFx1NjMwMVx1NUY4NVx1NjgzOFx1NUJGOVx1RkYwQ1x1NjVFMlx1NEUwRFx1NTM0N1x1N0VBN1x1NEU1Rlx1NEUwRFx1NEY1Q1x1NUU5RlxyXG4gICAgY29uc3QgdW5yZXNvbHZlZCA9XHJcbiAgICAgIHBlbmRpbmdWZXJpZnkgIT09IG51bGwgJiZcclxuICAgICAgbGlzdC5zb21lKChpdGVtKSA9PiBpdGVtLnBpZCA9PT0gcGVuZGluZ1ZlcmlmeSAmJiBpdGVtLmluamVjdGVkICYmIGl0ZW0uY29ubmVjdGVkICYmIGl0ZW0udWluID09PSAnJylcclxuICAgIGlmIChtaW5lKSB7XHJcbiAgICAgIGxhc3RJbmplY3RlZFBpZCA9IG1pbmUucGlkXHJcbiAgICAgIGlmICghbGFzdEF0dGFjaC5vaykge1xyXG4gICAgICAgIGxhc3RBdHRhY2ggPSB7IGF0OiBEYXRlLm5vdygpLCBvazogdHJ1ZSwgbWVzc2FnZTogYFx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1RkYwOHBpZCAke21pbmUucGlkfVx1RkYwOVx1NURGMlx1NjNBNVx1NTE2NWAgfVxyXG4gICAgICAgIGxvZy5pbmZvKGBcdTUzRDFcdTczQjBcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTVERjJcdTYzQTVcdTUxNjVcdUZGMDhwaWQgJHttaW5lLnBpZH1cdUZGMDlcdUZGMENcdTYzQTVcdTUxNjVcdTcyQjZcdTYwMDFcdTVERjJcdTY2RjRcdTZCNjNgKVxyXG4gICAgICB9XHJcbiAgICB9IGVsc2UgaWYgKGxhc3RBdHRhY2gub2sgJiYgIWluR3JhY2UgJiYgIXVucmVzb2x2ZWQpIHtcclxuICAgICAgbGFzdEF0dGFjaCA9IHsgYXQ6IDAsIG9rOiBmYWxzZSwgbWVzc2FnZTogJycgfVxyXG4gICAgICAvLyBob29rIFx1OEZEOFx1NTcyOFx1NzY4NFx1NEZERFx1NzU1OVx1OEZEQlx1N0EwQlx1NTNGN1x1RkYwOFx1NjRBNFx1OTUwMFx1NjVGNlx1NzUyOFx1RkYwOVx1RkYwQ2hvb2sgXHU2Q0ExXHU0RTg2XHU3Njg0XHU0RTIyXHU2Mzg5XHVGRjFCXHU2ODM4XHU1QkY5XHU2MjRCXHU2N0M0XHU1M0VBXHU1NzI4IGhvb2sgXHU2Q0ExXHU0RTg2XHU2NUY2XHU0RjVDXHU1RTlGXHJcbiAgICAgIGNvbnN0IGhvb2tlZCA9IGxhc3RJbmplY3RlZFBpZCAhPT0gbnVsbCAmJiBsaXN0LnNvbWUoKGl0ZW0pID0+IGl0ZW0ucGlkID09PSBsYXN0SW5qZWN0ZWRQaWQgJiYgaXRlbS5pbmplY3RlZClcclxuICAgICAgaWYgKCFob29rZWQpIGxhc3RJbmplY3RlZFBpZCA9IG51bGxcclxuICAgICAgaWYgKHBlbmRpbmdWZXJpZnkgIT09IG51bGwgJiYgIWxpc3Quc29tZSgoaXRlbSkgPT4gaXRlbS5waWQgPT09IHBlbmRpbmdWZXJpZnkgJiYgaXRlbS5pbmplY3RlZCkpIHtcclxuICAgICAgICBwZW5kaW5nVmVyaWZ5ID0gbnVsbFxyXG4gICAgICB9XHJcbiAgICAgIGxvZy5pbmZvKCdcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTc2ODRcdTYzQTVcdTUxNjVcdTVERjJcdTU5MzFcdTY1NDhcdUZGMDhcdThGREJcdTdBMEJcdTRFMERcdTU3MjhcdTYyMTYgaG9vayBcdTg4QUJcdTY0QTRcdTk1MDBcdUZGMDlcdUZGMENcdTYzQTVcdTUxNjVcdTcyQjZcdTYwMDFcdTVERjJcdTY2RjRcdTZCNjNcdTRFM0FcdTY3MkFcdTYzQTVcdTUxNjUnKVxyXG4gICAgfVxyXG4gIH1cclxuXHJcbiAgcmV0dXJuIHtcclxuICAgIGFzeW5jIHJ1bm5pbmcoKTogUHJvbWlzZTxib29sZWFuPiB7XHJcbiAgICAgIHJldHVybiBhbGl2ZSgpIHx8IChhd2FpdCB3ZWJ1aS5ydW5uaW5nKCkpIHx8IChhd2FpdCBwcm9iZUxpc3RlbmluZygpKVxyXG4gICAgfSxcclxuICAgIGlzU3RhcnRpbmcoKTogYm9vbGVhbiB7XHJcbiAgICAgIHJldHVybiBwZW5kaW5nICE9PSBudWxsXHJcbiAgICB9LFxyXG4gICAgc3RhcnQ6IHN0YXJ0T25jZSxcclxuICAgIHByb2Nlc3NlcygpOiBQcm9taXNlPFNub3dMdW1hUHJvY2Vzc1tdPiB7XHJcbiAgICAgIHJldHVybiB3ZWJ1aS5wcm9jZXNzZXMoKS50aGVuKChsaXN0KSA9PiB7XHJcbiAgICAgICAgcmVtZW1iZXJCb3ROaWNrbmFtZShsaXN0KVxyXG4gICAgICAgIHJldHVybiBsaXN0XHJcbiAgICAgIH0pXHJcbiAgICB9LFxyXG4gICAgcmVmcmVzaFByb2Nlc3MocGlkOiBudW1iZXIpOiBQcm9taXNlPFNub3dMdW1hUHJvY2VzcyB8IG51bGw+IHtcclxuICAgICAgcmV0dXJuIHdlYnVpLnJlZnJlc2hQcm9jZXNzKHBpZCkudGhlbigocHJvYykgPT4ge1xyXG4gICAgICAgIGlmIChwcm9jKSByZW1lbWJlckJvdE5pY2tuYW1lKFtwcm9jXSlcclxuICAgICAgICByZXR1cm4gcHJvY1xyXG4gICAgICB9KVxyXG4gICAgfSxcclxuICAgIGFzeW5jIGF0dGFjaEJvdChwaWQ/OiBudW1iZXIpOiBQcm9taXNlPEF0dGFjaFJlc3VsdD4ge1xyXG4gICAgICBjb25zdCBib3QgPSBib3RRUSgpXHJcbiAgICAgIGlmICghYm90KSByZXR1cm4gcmVjb3JkKGZhbHNlLCAnXHU4RkQ4XHU2Q0ExXHU1ODZCXHU2NzNBXHU1NjY4XHU0RUJBIFFRIFx1NTNGNycpXHJcbiAgICAgIC8vIFx1OEJGQlx1OEZEQlx1N0EwQlx1NTIxN1x1ODg2OFx1NUZDNVx1OTg3Qlx1OTc2MFx1NjNBN1x1NTIzNlx1NTNGMFx1RkYxQVx1NUI4M1x1NkNBMVx1NTcyOFx1OEREMVx1NjVGNlx1NTE0OFx1N0VEOVx1NTFGQVx1NjYwRVx1Nzg2RVx1NTM5Rlx1NTZFMFx1RkYwQ1x1NTIyQlx1NjI4QSBmZXRjaCBcdTc2ODRcdTVFOTVcdTVDNDJcdTYyQTVcdTk1MTlcdTc2RjRcdTYzQTVcdTc1MjlcdTdFRDlcdTRFM0JcdTRFQkFcclxuICAgICAgaWYgKCEoYXdhaXQgd2VidWkucnVubmluZygpKSkge1xyXG4gICAgICAgIHJldHVybiByZWNvcmQoXHJcbiAgICAgICAgICBmYWxzZSxcclxuICAgICAgICAgIHBlbmRpbmcgPyAnU25vd0x1bWEgXHU2QjYzXHU1NzI4XHU1NDJGXHU1MkE4XHVGRjFBXHU3QjQ5XHU2M0E3XHU1MjM2XHU1M0YwXHU4RDc3XHU2NzY1XHU1MThEXHU2M0E1XHU1MTY1JyA6ICdTbm93THVtYSBcdTY3MkFcdTU0MkZcdTUyQThcdUZGMUFcdTUxNDhcdTU0MkZcdTUyQTggU25vd0x1bWEgXHU1MThEXHU2M0E1XHU1MTY1JyxcclxuICAgICAgICApXHJcbiAgICAgIH1cclxuICAgICAgbGV0IGxpc3Q6IFNub3dMdW1hUHJvY2Vzc1tdXHJcbiAgICAgIHRyeSB7XHJcbiAgICAgICAgbGlzdCA9IGF3YWl0IHdlYnVpLnByb2Nlc3NlcygpXHJcbiAgICAgIH0gY2F0Y2ggKGVycm9yKSB7XHJcbiAgICAgICAgcmV0dXJuIHJlY29yZChmYWxzZSwgYFx1OEJGQlx1NEUwRFx1NTIzMCBRUSBcdThGREJcdTdBMEJcdTUyMTdcdTg4NjhcdUZGMUEke2Rlc2NyaWJlUHJvY2Vzc0xpc3RFcnJvcihlcnJvcil9YClcclxuICAgICAgfVxyXG4gICAgICAvLyBTbm93THVtYSBcdTc2ODRcdThEMjZcdTUzRjdcdTdGMTNcdTVCNThcdTUzRUFcdTU3MjhcdTVCODNcdTgxRUFcdTVERjFcdTg5QzlcdTVGOTdcdTMwMENcdTgxMEZcdTMwMERcdTY1RjZcdTYyNERcdTUyMzdcdTY1QjBcdUZGMUFRUSBcdTkwMDBcdTUxRkFcdTUxOERcdTc2N0JcdTVGNTVcdTU0MEVcdTUzRUZcdTgwRkRcdTRFMDBcdTc2RjRcdTdFRDlcdTY1RTdcdTc2ODQgbnVsbFx1MzAwMlxyXG4gICAgICAvLyBcdTZDQTFcdThCQTRcdTUxRkFcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTMwMDFcdTUzQzhcdTY3MDlcdThCQTRcdTRFMERcdTUxRkFcdTUzRjdcdTc2ODRcdThGREJcdTdBMEJcdTY1RjZcdUZGMENcdTUxNDhcdThCQTlcdTYzQTdcdTUyMzZcdTUzRjBcdTkwMTBcdTRFMkFcdTkxQ0RcdTY1QjBcdTYzQTJcdTZENEJcdUZGMENcdTUxOERcdTYzMTFcdTMwMDJcclxuICAgICAgaWYgKCFsaXN0LnNvbWUoKGl0ZW0pID0+IGl0ZW0udWluID09PSBib3QpICYmIGxpc3Quc29tZSgoaXRlbSkgPT4gIWl0ZW0udWluKSkge1xyXG4gICAgICAgIGxpc3QgPSBhd2FpdCBQcm9taXNlLmFsbChcclxuICAgICAgICAgIGxpc3QubWFwKGFzeW5jIChpdGVtKSA9PiB7XHJcbiAgICAgICAgICAgIGlmIChpdGVtLnVpbikgcmV0dXJuIGl0ZW1cclxuICAgICAgICAgICAgdHJ5IHtcclxuICAgICAgICAgICAgICByZXR1cm4gKGF3YWl0IHdlYnVpLnJlZnJlc2hQcm9jZXNzKGl0ZW0ucGlkKSkgPz8gaXRlbVxyXG4gICAgICAgICAgICB9IGNhdGNoIHtcclxuICAgICAgICAgICAgICByZXR1cm4gaXRlbVxyXG4gICAgICAgICAgICB9XHJcbiAgICAgICAgICB9KSxcclxuICAgICAgICApXHJcbiAgICAgIH1cclxuICAgICAgbGV0IHByb2M6IFNub3dMdW1hUHJvY2VzcyB8IG51bGwgPSBudWxsXHJcbiAgICAgIGxldCByZWFzb24gPSAnJ1xyXG4gICAgICBpZiAodHlwZW9mIHBpZCA9PT0gJ251bWJlcicgJiYgcGlkID4gMCkge1xyXG4gICAgICAgIC8vIFx1NTQxMVx1NUJGQ1x1OTAxMFx1ODg0Q1x1NjNBNVx1NTE2NVx1RkYxQVx1NTNFQVx1OEJBNFx1NzUyOFx1NjIzN1x1NzBCOVx1NzY4NFx1OTBBM1x1NEUwMFx1NEUyQVx1OEZEQlx1N0EwQlx1RkYwQ1x1NEUwRFx1NTE4RFx1NjMwOVx1NTNGN1x1OTFDRFx1NjVCMFx1NjMxMVxyXG4gICAgICAgIGNvbnN0IGZvdW5kID0gbGlzdC5maW5kKChpdGVtKSA9PiBpdGVtLnBpZCA9PT0gcGlkKVxyXG4gICAgICAgIGlmICghZm91bmQpIHJldHVybiByZWNvcmQoZmFsc2UsIGBcdThGREJcdTdBMEIgJHtwaWR9IFx1NURGMlx1N0VDRlx1NEUwRFx1NTcyOFx1NEU4Nlx1RkYwQ1x1NTIzN1x1NjVCMFx1NTIxN1x1ODg2OFx1NTE4RFx1OEJENWApXHJcbiAgICAgICAgaWYgKCFmb3VuZC51aW4pIHJldHVybiByZWNvcmQoZmFsc2UsICdcdThGRDlcdTRFMkFcdThGREJcdTdBMEJcdThCQTRcdTRFMERcdTUxRkFcdTc2N0JcdTVGNTVcdTc2ODRcdTUzRjdcdUZGMUJcdTUxNDhcdTc2N0JcdTVGNTVcdTUyQTlcdTc0MDZcdTUzRjdcdUZGMENcdTdCNDkgU25vd0x1bWEgXHU4QkM2XHU1MjJCXHU1NDBFXHU1MThEXHU4QkQ1JylcclxuICAgICAgICBpZiAoZm91bmQudWluICE9PSBib3QpIHJldHVybiByZWNvcmQoZmFsc2UsIGBcdThGRDlcdTRFMkFcdThGREJcdTdBMEJcdTc2N0JcdTVGNTVcdTc2ODRcdTY2MkYgJHtmb3VuZC51aW59XHVGRjBDXHU0RTBEXHU2NjJGXHU1MkE5XHU3NDA2XHU1M0Y3ICR7Ym90fWApXHJcbiAgICAgICAgcHJvYyA9IGZvdW5kXHJcbiAgICAgIH0gZWxzZSB7XHJcbiAgICAgICAgY29uc3QgcGljayA9IHBpY2tCb3RQcm9jZXNzKGxpc3QsIGJvdClcclxuICAgICAgICBwcm9jID0gcGljay5wcm9jXHJcbiAgICAgICAgcmVhc29uID0gcGljay5yZWFzb25cclxuICAgICAgfVxyXG4gICAgICBpZiAoIXByb2MpIHJldHVybiByZWNvcmQoZmFsc2UsIHJlYXNvbilcclxuICAgICAgcmVtZW1iZXJCb3ROaWNrbmFtZShbcHJvY10pXHJcbiAgICAgIC8vIFx1NTQwQ1x1NEUwMFx1NjVGNlx1OTVGNFx1NTNFQVx1NEZERFx1NzU1OVx1NEUwMFx1NEUyQVx1NjNBNVx1NTE2NVx1RkYxQVx1NjNBNVx1NTE2NVx1NTI0RFx1NTE0OFx1NjRBNFx1OTUwMFx1OTY2NFx1NzZFRVx1NjgwN1x1OEZEQlx1N0EwQlx1NTkxNlx1NjI0MFx1NjcwOVx1NURGMlx1NjNBNVx1NTE2NVx1NzY4NFx1OEZEQlx1N0EwQlxyXG4gICAgICBjb25zdCBzdGFsZSA9IG5ldyBTZXQ8bnVtYmVyPigpXHJcbiAgICAgIGZvciAoY29uc3QgaXRlbSBvZiBsaXN0KSB7XHJcbiAgICAgICAgaWYgKChpdGVtLmluamVjdGVkIHx8IGl0ZW0uY29ubmVjdGVkKSAmJiBpdGVtLnBpZCAhPT0gcHJvYy5waWQpIHN0YWxlLmFkZChpdGVtLnBpZClcclxuICAgICAgfVxyXG4gICAgICBmb3IgKGNvbnN0IG9sZFBpZCBvZiBzdGFsZSkge1xyXG4gICAgICAgIHRyeSB7XHJcbiAgICAgICAgICBjb25zdCB1bmRvbmUgPSBhd2FpdCB3ZWJ1aS51bmxvYWQob2xkUGlkKVxyXG4gICAgICAgICAgaWYgKCF1bmRvbmUub2spIHtcclxuICAgICAgICAgICAgcmV0dXJuIHJlY29yZChcclxuICAgICAgICAgICAgICBmYWxzZSxcclxuICAgICAgICAgICAgICBgXHU1MjA3XHU2MzYyXHU1MkE5XHU3NDA2XHU1M0Y3XHU1OTMxXHU4RDI1XHVGRjFBXHU2NEE0XHU5NTAwIHBpZCAke29sZFBpZH0gXHU3Njg0XHU2M0E1XHU1MTY1XHU2Q0ExXHU2MjEwXHU1MjlGXHVGRjA4JHt1bmRvbmUubWVzc2FnZX1cdUZGMDlcdUZGMENcdTY3MkNcdTZCMjFcdTZDQTFcdTY3MDlcdTYzQTVcdTUxNjVcdTY1QjBcdTUzRjdgLFxyXG4gICAgICAgICAgICApXHJcbiAgICAgICAgICB9XHJcbiAgICAgICAgICBpZiAocGVuZGluZ1ZlcmlmeSA9PT0gb2xkUGlkKSBwZW5kaW5nVmVyaWZ5ID0gbnVsbFxyXG4gICAgICAgICAgaWYgKGxhc3RJbmplY3RlZFBpZCA9PT0gb2xkUGlkKSBsYXN0SW5qZWN0ZWRQaWQgPSBudWxsXHJcbiAgICAgICAgICBsb2cuaW5mbyhgXHU1MjA3XHU2MzYyXHU1MkE5XHU3NDA2XHU1M0Y3XHVGRjFBXHU1REYyXHU2NEE0XHU5NTAwIHBpZCAke29sZFBpZH0gXHU3Njg0XHU2M0E1XHU1MTY1YClcclxuICAgICAgICB9IGNhdGNoIChlcnJvcikge1xyXG4gICAgICAgICAgcmV0dXJuIHJlY29yZChcclxuICAgICAgICAgICAgZmFsc2UsXHJcbiAgICAgICAgICAgIGBcdTUyMDdcdTYzNjJcdTUyQTlcdTc0MDZcdTUzRjdcdTU5MzFcdThEMjVcdUZGMUFcdTY0QTRcdTk1MDAgcGlkICR7b2xkUGlkfSBcdTc2ODRcdTYzQTVcdTUxNjVcdTUxRkFcdTk1MTlcdUZGMDgkeyhlcnJvciBhcyBFcnJvcikubWVzc2FnZX1cdUZGMDlcdUZGMENcdTY3MkNcdTZCMjFcdTZDQTFcdTY3MDlcdTYzQTVcdTUxNjVcdTY1QjBcdTUzRjdgLFxyXG4gICAgICAgICAgKVxyXG4gICAgICAgIH1cclxuICAgICAgfVxyXG4gICAgICBpZiAocHJvYy5pbmplY3RlZCAmJiBwcm9jLmNvbm5lY3RlZCkge1xyXG4gICAgICAgIGxhc3RJbmplY3RlZFBpZCA9IHByb2MucGlkXHJcbiAgICAgICAgbGFzdEF0dGFjaCA9IHsgYXQ6IERhdGUubm93KCksIG9rOiB0cnVlLCBtZXNzYWdlOiBgXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHVGRjA4cGlkICR7cHJvYy5waWR9XHVGRjA5XHU1REYyXHU2M0E1XHU1MTY1YCB9XHJcbiAgICAgICAgcmV0dXJuIGxhc3RBdHRhY2hcclxuICAgICAgfVxyXG4gICAgICB0cnkge1xyXG4gICAgICAgIGNvbnN0IHJlc3VsdCA9IGF3YWl0IHdlYnVpLmxvYWQocHJvYy5waWQpXHJcbiAgICAgICAgaWYgKHJlc3VsdC5vaykgbGFzdEluamVjdGVkUGlkID0gcHJvYy5waWRcclxuICAgICAgICByZXR1cm4gcmVjb3JkKHJlc3VsdC5vaywgcmVzdWx0Lm9rID8gYFx1NURGMlx1NjNBNVx1NTE2NSBRUSBcdThGREJcdTdBMEJcdUZGMDhwaWQgJHtwcm9jLnBpZH1cdUZGMDlgIDogYFx1NjNBNVx1NTE2NVx1NTkzMVx1OEQyNVx1RkYxQSR7cmVzdWx0Lm1lc3NhZ2V9YClcclxuICAgICAgfSBjYXRjaCAoZXJyb3IpIHtcclxuICAgICAgICByZXR1cm4gcmVjb3JkKGZhbHNlLCBgXHU2M0E1XHU1MTY1XHU1OTMxXHU4RDI1XHVGRjFBJHsoZXJyb3IgYXMgRXJyb3IpLm1lc3NhZ2V9YClcclxuICAgICAgfVxyXG4gICAgfSxcclxuICAgIGFzeW5jIHVubG9hZExhc3QocGlkPzogbnVtYmVyKTogUHJvbWlzZTxTbm93THVtYVJlc3VsdD4ge1xyXG4gICAgICBsZXQgdGFyZ2V0ID0gdHlwZW9mIHBpZCA9PT0gJ251bWJlcicgJiYgcGlkID4gMCA/IHBpZCA6IGxhc3RJbmplY3RlZFBpZFxyXG4gICAgICBpZiAoIXRhcmdldCkge1xyXG4gICAgICAgIC8vIFx1NkNBMVx1NjcwOVx1NjcyQ1x1NkIyMVx1OEJCMFx1NUY1NVx1RkYwOFx1NkJENFx1NTk4Mlx1NjYyRlx1NEUwQVx1NkIyMVx1NEYxQVx1OEJERFx1NjNBNVx1NTE2NVx1NzY4NFx1RkYwOVx1RkYxQVx1NjMwOVx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1NjI3RVx1OTBBM1x1NEUyQVx1NURGMlx1NjNBNVx1NTE2NVx1NzY4NFx1OEZEQlx1N0EwQlxyXG4gICAgICAgIHRyeSB7XHJcbiAgICAgICAgICBjb25zdCBsaXN0ID0gYXdhaXQgd2VidWkucHJvY2Vzc2VzKClcclxuICAgICAgICAgIGNvbnN0IGJvdCA9IGJvdFFRKClcclxuICAgICAgICAgIGNvbnN0IGZvdW5kID0gbGlzdC5maW5kKChpdGVtKSA9PiBpdGVtLnVpbiA9PT0gYm90ICYmIChpdGVtLmluamVjdGVkIHx8IGl0ZW0uY29ubmVjdGVkKSlcclxuICAgICAgICAgIHRhcmdldCA9IGZvdW5kPy5waWQgPz8gMFxyXG4gICAgICAgIH0gY2F0Y2ggKGVycm9yKSB7XHJcbiAgICAgICAgICByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6IGBcdThCRkJcdTRFMERcdTUyMzAgUVEgXHU4RkRCXHU3QTBCXHU1MjE3XHU4ODY4XHVGRjFBJHtkZXNjcmliZVByb2Nlc3NMaXN0RXJyb3IoZXJyb3IpfWAgfVxyXG4gICAgICAgIH1cclxuICAgICAgfVxyXG4gICAgICBpZiAoIXRhcmdldCkgcmV0dXJuIHsgb2s6IGZhbHNlLCBtZXNzYWdlOiAnXHU2Q0ExXHU2NzA5XHU1M0VGXHU2NEE0XHU5NTAwXHU3Njg0XHU2M0E1XHU1MTY1XHVGRjFBXHU1MTQ4XHU1NzI4XHU3QjJDIDMgXHU2QjY1XHU2M0E1XHU1MTY1XHU1MkE5XHU3NDA2XHU1M0Y3JyB9XHJcbiAgICAgIHRyeSB7XHJcbiAgICAgICAgY29uc3QgcmVzdWx0ID0gYXdhaXQgd2VidWkudW5sb2FkKHRhcmdldClcclxuICAgICAgICBpZiAocmVzdWx0Lm9rKSB7XHJcbiAgICAgICAgICBwZW5kaW5nVmVyaWZ5ID0gbnVsbFxyXG4gICAgICAgICAgaWYgKGxhc3RJbmplY3RlZFBpZCA9PT0gdGFyZ2V0KSBsYXN0SW5qZWN0ZWRQaWQgPSBudWxsXHJcbiAgICAgICAgICBsYXN0QXR0YWNoID0geyBhdDogRGF0ZS5ub3coKSwgb2s6IGZhbHNlLCBtZXNzYWdlOiBgXHU1REYyXHU2NEE0XHU5NTAwIHBpZCAke3RhcmdldH0gXHU3Njg0XHU2M0E1XHU1MTY1YCB9XHJcbiAgICAgICAgICBsb2cuaW5mbyhsYXN0QXR0YWNoLm1lc3NhZ2UpXHJcbiAgICAgICAgfSBlbHNlIHtcclxuICAgICAgICAgIGxvZy53YXJuKGBcdTY0QTRcdTk1MDAgcGlkICR7dGFyZ2V0fSBcdTc2ODRcdTYzQTVcdTUxNjVcdTU5MzFcdThEMjVcdUZGMUEke3Jlc3VsdC5tZXNzYWdlIHx8ICdcdTY0QTRcdTk1MDBcdTU5MzFcdThEMjUnfWApXHJcbiAgICAgICAgfVxyXG4gICAgICAgIHJldHVybiByZXN1bHRcclxuICAgICAgfSBjYXRjaCAoZXJyb3IpIHtcclxuICAgICAgICByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6IGBcdTY0QTRcdTk1MDBcdTYzQTVcdTUxNjVcdTU5MzFcdThEMjVcdUZGMUEkeyhlcnJvciBhcyBFcnJvcikubWVzc2FnZX1gIH1cclxuICAgICAgfVxyXG4gICAgfSxcclxuICAgIHJlY29uY2lsZUF0dGFjaCxcclxuICAgIGFzeW5jIGNvbmZpcm1Mb2dpbih1aW46IHN0cmluZyk6IFByb21pc2U8Ym9vbGVhbj4ge1xyXG4gICAgICBjb25zdCBib3QgPSBib3RRUSgpXHJcbiAgICAgIGNvbnN0IHBlbmQgPSBwZW5kaW5nVmVyaWZ5XHJcbiAgICAgIGlmIChTdHJpbmcodWluKSA9PT0gYm90KSB7XHJcbiAgICAgICAgaWYgKHBlbmQgIT09IG51bGwpIHtcclxuICAgICAgICAgIHBlbmRpbmdWZXJpZnkgPSBudWxsXHJcbiAgICAgICAgICBsYXN0QXR0YWNoID0geyBhdDogRGF0ZS5ub3coKSwgb2s6IHRydWUsIG1lc3NhZ2U6IGBcdTVERjJcdTY4MzhcdTVCRjlcdUZGMUFwaWQgJHtwZW5kfSBcdTc2N0JcdTVGNTVcdTc2ODRcdTVDMzFcdTY2MkZcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjcgJHtib3R9YCB9XHJcbiAgICAgICAgICBsb2cuaW5mbyhsYXN0QXR0YWNoLm1lc3NhZ2UpXHJcbiAgICAgICAgfVxyXG4gICAgICAgIHJldHVybiB0cnVlXHJcbiAgICAgIH1cclxuICAgICAgcGVuZGluZ1ZlcmlmeSA9IG51bGxcclxuICAgICAgbGV0IHVuZG9uZSA9IGZhbHNlXHJcbiAgICAgIGlmIChwZW5kICE9PSBudWxsKSB7XHJcbiAgICAgICAgaWYgKGxhc3RJbmplY3RlZFBpZCA9PT0gcGVuZCkgbGFzdEluamVjdGVkUGlkID0gbnVsbFxyXG4gICAgICAgIHRyeSB7XHJcbiAgICAgICAgICB1bmRvbmUgPSAoYXdhaXQgd2VidWkudW5sb2FkKHBlbmQpKS5va1xyXG4gICAgICAgIH0gY2F0Y2ggKGVycm9yKSB7XHJcbiAgICAgICAgICBsb2cud2FybignXHU2NEE0XHU5NTAwXHU2M0E1XHU1MTY1XHU1OTMxXHU4RDI1XHVGRjFBJywgKGVycm9yIGFzIEVycm9yKS5tZXNzYWdlKVxyXG4gICAgICAgIH1cclxuICAgICAgfVxyXG4gICAgICBjb25zdCB0YWlsID0gcGVuZCA9PT0gbnVsbCA/ICcnIDogdW5kb25lID8gJ1x1RkYwQ1x1NUU3Nlx1NjRBNFx1OTUwMFx1NEU4Nlx1NjNBNVx1NTE2NScgOiBgXHVGRjFCcGlkICR7cGVuZH0gXHU3Njg0XHU2M0E1XHU1MTY1XHU2NEE0XHU0RTBEXHU2Mzg5XHVGRjBDXHU5MUNEXHU1NDJGXHU5MEEzXHU0RTJBIFFRIFx1NUMzMVx1NkNBMVx1NEU4NmBcclxuICAgICAgcmV0dXJuIHJlY29yZChmYWxzZSwgYFx1OEZERVx1NEUwQVx1NzY4NFx1NjYyRiAke3VpbiB8fCAnXHU2NzJBXHU3N0U1XHU1M0Y3J31cdUZGMENcdTRFMERcdTY2MkZcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjcgJHtib3R9XHVGRjBDXHU1REYyXHU2NUFEXHU1RjAwXHU0RTBEXHU3NTI4JHt0YWlsfWApLm9rXHJcbiAgICB9LFxyXG4gICAgbG9naW5TdGF0ZSgpOiB7IG9rOiBib29sZWFuOyBtZXNzYWdlOiBzdHJpbmc7IGNvZGU6IHN0cmluZyB9IHtcclxuICAgICAgcmV0dXJuIHdlYnVpLmxvZ2luU3RhdGUoKVxyXG4gICAgfSxcclxuICAgIHBhc3N3b3JkKCk6IHN0cmluZyB7XHJcbiAgICAgIHJldHVybiBvcHRpb25zLnBhc3N3b3JkKClcclxuICAgIH0sXHJcbiAgICBhc3luYyByZXNldFBhc3N3b3JkKCk6IFByb21pc2U8U25vd0x1bWFSZXN1bHQ+IHtcclxuICAgICAgY29uc3QgaW5zdCA9IGRldGVjdEluc3RhbGwoZGlyKCkpXHJcbiAgICAgIGlmICghaW5zdC5pbnN0YWxsZWQpIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogaW5zdC5yZWFzb24gfVxyXG4gICAgICBpZiAoY2hpbGQpIHtcclxuICAgICAgICB0cnkge1xyXG4gICAgICAgICAgY2hpbGQua2lsbCgpXHJcbiAgICAgICAgfSBjYXRjaCB7XHJcbiAgICAgICAgICAvLyBcdTVERjJcdTdFQ0ZcdTkwMDBcdTRFODZcclxuICAgICAgICB9XHJcbiAgICAgIH0gZWxzZSBpZiAoYXdhaXQgd2VidWkucnVubmluZygpKSB7XHJcbiAgICAgICAgLy8gXHU0RTBEXHU2NjJGXHU2M0QyXHU0RUY2XHU1NDJGXHU1MkE4XHU3Njg0XHVGRjFBXHU3ODZFXHU4QkE0XHU1MzYwXHU3NzQwXHU2M0E3XHU1MjM2XHU1M0YwXHU3QUVGXHU1M0UzXHU3Njg0XHU1QzMxXHU2NjJGXHU5MTREXHU3RjZFXHU3NkVFXHU1RjU1XHU5MUNDXHU5MEEzXHU0RUZEXHVGRjBDXHU2MjREXHU2NTYyXHU1MDVDXHU1QjgzXHJcbiAgICAgICAgY29uc3QgcGlkID0gYXdhaXQgZmluZFJ1bm5pbmdQaWQoKVxyXG4gICAgICAgIGlmICghcGlkKSByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6ICdcdTY3MDlcdTRFMDBcdTRFMkEgU25vd0x1bWEgXHU1NzI4XHU4RkQwXHU4ODRDXHVGRjBDXHU0RjQ2XHU0RTBEXHU2NjJGXHU5MTREXHU3RjZFXHU3NkVFXHU1RjU1XHU5MUNDXHU5MEEzXHU0RUZEXHVGRjBDXHU2Q0ExXHU2Q0Q1XHU2NkZGXHU0RjYwXHU5MUNEXHU3RjZFJyB9XHJcbiAgICAgICAgdHJ5IHtcclxuICAgICAgICAgIHByb2Nlc3Mua2lsbChwaWQpXHJcbiAgICAgICAgfSBjYXRjaCAoZXJyb3IpIHtcclxuICAgICAgICAgIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogYFx1NTA1Q1x1NEUwRFx1NjM4OVx1NkI2M1x1NTcyOFx1OEZEMFx1ODg0Q1x1NzY4NCBTbm93THVtYVx1RkYxQSR7KGVycm9yIGFzIEVycm9yKS5tZXNzYWdlfWAgfVxyXG4gICAgICAgIH1cclxuICAgICAgfVxyXG4gICAgICBmb3IgKGxldCBpID0gMDsgaSA8IDIwICYmIChhd2FpdCB3ZWJ1aS5ydW5uaW5nKCkpOyBpICs9IDEpIGF3YWl0IHNsZWVwKDUwMClcclxuICAgICAgdHJ5IHtcclxuICAgICAgICB1bmxpbmtTeW5jKGpvaW4oaW5zdC5kaXIsICdjb25maWcnLCAnd2VidWkuanNvbicpKVxyXG4gICAgICB9IGNhdGNoIHtcclxuICAgICAgICAvLyBcdTY3MkNcdTY3NjVcdTVDMzFcdTZDQTFcdTY3MDlcclxuICAgICAgfVxyXG4gICAgICB3ZWJ1aS5yZXNldFRva2VuKClcclxuICAgICAgb3B0aW9ucy5zYXZlUGFzc3dvcmQoZ2VuZXJhdGVQYXNzd29yZCgpLCB0cnVlKVxyXG4gICAgICByZXR1cm4gc3RhcnRPbmNlKClcclxuICAgIH0sXHJcbiAgICBoZWFsTWlzc2luZ1Bhc3N3b3JkLFxyXG4gICAgcmVzZXQoKTogdm9pZCB7XHJcbiAgICAgIGxhc3RBdHRhY2ggPSB7IGF0OiAwLCBvazogZmFsc2UsIG1lc3NhZ2U6ICcnIH1cclxuICAgICAgcGVuZGluZ1ZlcmlmeSA9IG51bGxcclxuICAgICAgbGFzdEluamVjdGVkUGlkID0gbnVsbFxyXG4gICAgICBib3ROaWNrbmFtZSA9ICcnXHJcbiAgICAgIGJvdE5pY2tuYW1lRm9yID0gJydcclxuICAgICAgbGFzdFJlY29uY2lsZUF0ID0gMFxyXG4gICAgICB3ZWJ1aS5yZXNldFRva2VuKClcclxuICAgICAgbG9nLmluZm8oJ1x1NURGMlx1NkUwNVx1N0E3QSBTbm93THVtYSBcdTRGMUFcdThCRERcdTdGMTNcdTVCNTgnKVxyXG4gICAgfSxcclxuICAgIGRpc3Bvc2UoKTogdm9pZCB7XHJcbiAgICAgIGNvbnN0IHByb2MgPSBjaGlsZFxyXG4gICAgICBjaGlsZCA9IG51bGxcclxuICAgICAgaWYgKCFwcm9jIHx8IHByb2MuZXhpdENvZGUgIT09IG51bGwpIHJldHVyblxyXG4gICAgICB0cnkge1xyXG4gICAgICAgIHByb2Mua2lsbCgpXHJcbiAgICAgICAgbG9nLmluZm8oJ1x1NjNEMlx1NEVGNlx1NjUzNlx1NUMzRVx1RkYxQVx1NURGMlx1NTA1Q1x1NjM4OVx1ODFFQVx1NURGMVx1NTQyRlx1NTJBOFx1NzY4NCBTbm93THVtYScpXHJcbiAgICAgIH0gY2F0Y2gge1xyXG4gICAgICAgIC8vIFx1OEZEQlx1N0EwQlx1NURGMlx1N0VDRlx1ODFFQVx1NURGMVx1OTAwMFx1NTFGQVx1NEU4NlxyXG4gICAgICB9XHJcbiAgICB9LFxyXG4gICAgZ2V0IG93bnNQcm9jZXNzKCk6IGJvb2xlYW4ge1xyXG4gICAgICByZXR1cm4gQm9vbGVhbihjaGlsZClcclxuICAgIH0sXHJcbiAgICBnZXQgbGFzdEF0dGFjaCgpOiBBdHRhY2hSZXN1bHQge1xyXG4gICAgICByZXR1cm4gbGFzdEF0dGFjaFxyXG4gICAgfSxcclxuICAgIGdldCBib3ROaWNrbmFtZSgpOiBzdHJpbmcge1xyXG4gICAgICByZXR1cm4gYm90Tmlja25hbWVcclxuICAgIH0sXHJcbiAgICBnZXQgd2VidWlVcmwoKTogc3RyaW5nIHtcclxuICAgICAgcmV0dXJuIGAke3dlYnVpLmJhc2UoKX0vYFxyXG4gICAgfSxcclxuICB9XHJcbn1cclxuIiwgIi8vIEx1bWEgXHUwMEI3IFNub3dMdW1hIFx1NjNBN1x1NTIzNlx1NTNGMFx1RkYwOFdlYlVJXHVGRjA5XHU1QkEyXHU2MjM3XHU3QUVGXHVGRjFBXHU3NjdCXHU1RjU1XHU2MzYyIHRva2VuXHUzMDAxXHU4QkZCIFFRIFx1OEZEQlx1N0EwQlx1NTIxN1x1ODg2OFx1MzAwMVx1NkNFOFx1NTE2NSAvIFx1NjRBNFx1OTUwMFx1NkNFOFx1NTE2NVx1MzAwMlxyXG4vL1xyXG4vLyBcdTUzRUFcdTU3MjggMTI3LjAuMC4xOjx3ZWJ1aVBvcnQ+IFx1NEUwQVx1NTQ4Q1x1NjcyQ1x1NjczQVx1NzY4NCBTbm93THVtYSBcdThCRjRcdThCRERcdUZGMENcdTRFMERcdTc4QjBcdTVCODNcdTc2ODRcdTc1MjhcdTYyMzdcdTUzNEZcdThCQUVcdUZGMDhcdTU0MENcdTYxMEZcdTRFMEVcdTU0MjZcdTc1MzFcdTRFM0JcdTRFQkFcdTUxQjNcdTVCOUFcdUZGMDlcdTMwMDJcclxuLy8gXHU1QkM2XHU3ODAxXHU3NTMxXHU2M0QyXHU0RUY2XHU3NTFGXHU2MjEwXHU1RTc2XHU0RkREXHU1QjU4XHVGRjA4XHU3QjJDXHU0RTAwXHU2QjIxXHU1NDJGXHU1MkE4IFNub3dMdW1hIFx1NjVGNlx1OTAxQVx1OEZDNyBTTk9XTFVNQV9XRUJVSV9CT09UU1RSQVBfUEFTU1dPUkQgXHU0RUE0XHU3RUQ5XHU1QjgzXHVGRjA5XHVGRjBDXHJcbi8vIFx1NjI0MFx1NEVFNVx1OEZEOVx1OTFDQ1x1NTNFQVx1N0JBMVx1MzAwQ1x1NjJGRlx1NUJDNlx1NzgwMVx1NjM2MiB0b2tlblx1MzAwRFx1RkYwQ3Rva2VuIFx1OEZDN1x1NjcxRlx1NjIxNlx1NUJDNlx1NzgwMVx1NTNEOFx1NEU4Nlx1NUMzMVx1OTFDRFx1NjVCMFx1NzY3Qlx1NUY1NVx1MzAwMlxyXG5cclxuaW1wb3J0IHsgcmVnaXN0ZXJTZWNyZXQgfSBmcm9tICcuLi8uLi9jb3JlL3JlZGFjdC5qcydcclxuXHJcbi8qKiBcdTYzQTdcdTUyMzZcdTUzRjBcdTkxQ0NcdTRFMDBcdTRFMkEgUVEgXHU4RkRCXHU3QTBCXHU3Njg0XHU3MkI2XHU2MDAxXHVGRjA4XHU1QjU3XHU2QkI1XHU4OEMxXHU1MjZBXHU4MUVBIC9hcGkvcHJvY2Vzc2VzXHVGRjA5XHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgU25vd0x1bWFQcm9jZXNzIHtcclxuICAvKiogXHU4RkRCXHU3QTBCXHU1M0Y3XHUzMDAyICovXHJcbiAgcGlkOiBudW1iZXJcclxuICAvKiogXHU4RkRCXHU3QTBCXHU1NDBEXHVGRjA4XHU0RTAwXHU4MjJDXHU2NjJGIFFRLmV4ZVx1RkYwOVx1MzAwMiAqL1xyXG4gIG5hbWU6IHN0cmluZ1xyXG4gIC8qKiBTbm93THVtYSBcdTVERjJcdTdFQ0ZcdTYyOEFcdThGRDlcdTRFMkFcdThGREJcdTdBMEIgaG9vayBcdTRFMEFcdTRFODZcdTMwMDIgKi9cclxuICBpbmplY3RlZDogYm9vbGVhblxyXG4gIC8qKiBob29rIFx1NEU0Qlx1NTQwRVx1NzY4NFx1OEZERVx1NjNBNVx1NjYyRlx1NTQyNlx1NkI2M1x1NUUzOFx1MzAwMiAqL1xyXG4gIGNvbm5lY3RlZDogYm9vbGVhblxyXG4gIC8qKiBcdThGRDlcdTRFMkFcdThGREJcdTdBMEJcdTkxQ0NcdTc2ODQgUVEgXHU1REYyXHU3RUNGXHU3NjdCXHU1RjU1XHUzMDAyICovXHJcbiAgbG9nZ2VkSW46IGJvb2xlYW5cclxuICAvKiogU25vd0x1bWEgXHU3RUQ5XHU3Njg0XHU1MzlGXHU1OUNCXHU3MkI2XHU2MDAxXHU2NTg3XHU1QjU3XHUzMDAyICovXHJcbiAgc3RhdHVzOiBzdHJpbmdcclxuICAvKiogU25vd0x1bWEgXHU3RUQ5XHU3Njg0XHU5NTE5XHU4QkVGXHVGRjA4XHU2Q0ExXHU2NzA5XHU1QzMxXHU2NjJGXHU3QTdBXHU0RTMyXHVGRjA5XHUzMDAyICovXHJcbiAgZXJyb3I6IHN0cmluZ1xyXG4gIC8qKiBcdTc2N0JcdTVGNTVcdTc2ODQgUVEgXHU1M0Y3XHVGRjFCXHU4QkE0XHU0RTBEXHU1MUZBXHU2NzY1XHU2NjJGXHU3QTdBXHU0RTMyXHUzMDAyICovXHJcbiAgdWluOiBzdHJpbmdcclxuICAvKiogXHU2NjM1XHU3OUYwXHUzMDAyICovXHJcbiAgbmlja25hbWU6IHN0cmluZ1xyXG59XHJcblxyXG4vKiogXHU2M0E3XHU1MjM2XHU1M0YwXHU1QkEyXHU2MjM3XHU3QUVGXHU5NzAwXHU4OTgxXHU3Njg0XHU4RjkzXHU1MTY1XHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgU25vd0x1bWFXZWJVaU9wdGlvbnMge1xyXG4gIC8qKiBcdTYzQTdcdTUyMzZcdTUzRjBcdTdBRUZcdTUzRTNcdUZGMDhcdTczQjBcdTUzRDZcdUZGMENcdTk3NjJcdTY3N0ZcdTY1MzlcdTRFODZcdTRFMERcdTc1MjhcdTkxQ0RcdTVFRkFcdUZGMDlcdTMwMDIgKi9cclxuICBwb3J0OiAoKSA9PiBudW1iZXJcclxuICAvKiogXHU2M0E3XHU1MjM2XHU1M0YwXHU1QkM2XHU3ODAxXHVGRjA4XHU3M0IwXHU1M0Q2XHVGRjA5XHUzMDAyICovXHJcbiAgcGFzc3dvcmQ6ICgpID0+IHN0cmluZ1xyXG59XHJcblxyXG4vKiogXHU2M0E3XHU1MjM2XHU1M0YwXHU1QkEyXHU2MjM3XHU3QUVGXHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgU25vd0x1bWFXZWJVaSB7XHJcbiAgLyoqIFx1NjNBN1x1NTIzNlx1NTNGMFx1NTczMFx1NTc0MFx1RkYwOFx1OTc2Mlx1Njc3Rlx1NEUwQVx1MzAwQ1x1NjI1M1x1NUYwMFx1NjNBN1x1NTIzNlx1NTNGMFx1MzAwRFx1NzUyOFx1RkYwOVx1MzAwMiAqL1xyXG4gIGJhc2UoKTogc3RyaW5nXHJcbiAgLyoqIFx1NzY3Qlx1NUY1NVx1NjM2MiB0b2tlblx1RkYxQlx1NkNBMVx1NUJDNlx1NzgwMSAvIFx1NUJDNlx1NzgwMVx1NEUwRFx1NUJGOVx1NEYxQVx1NjI5Qlx1OTUxOVx1MzAwMiAqL1xyXG4gIGxvZ2luKCk6IFByb21pc2U8c3RyaW5nPlxyXG4gIC8qKiBcdTYzQTdcdTUyMzZcdTUzRjBcdThGREJcdTdBMEJcdTY2MkZcdTU0MjZcdTU3MjhcdUZGMDhcdTgwRkRcdTU2REUgL2FwaS9zdGF0dXMgXHU1QzMxXHU3Qjk3XHVGRjA5XHUzMDAyICovXHJcbiAgcnVubmluZygpOiBQcm9taXNlPGJvb2xlYW4+XHJcbiAgLyoqIFx1NjcwMFx1OEZEMVx1NEUwMFx1NkIyMVx1NURGMlx1NzdFNVx1NzY4NFx1NzY3Qlx1NUY1NVx1N0VEM1x1OEJCQVx1RkYwOFx1NTNFQVx1OEJGQlx1N0YxM1x1NUI1OFx1RkYwQ1x1NEUwRFx1NEYxQVx1ODlFNlx1NTNEMVx1NzcxRlx1NUI5RVx1NzY3Qlx1NUY1NVx1RkYwOVx1MzAwMiAqL1xyXG4gIGxvZ2luU3RhdGUoKTogeyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nOyBjb2RlOiBzdHJpbmcgfVxyXG4gIC8qKiBcdTYyNEJcdTkxQ0NcdTY3MDlcdTZDQTFcdTY3MDlcdThGRDhcdTU3MjhcdTY3MDlcdTY1NDhcdTY3MUZcdTUxODVcdTc2ODRcdTc2N0JcdTVGNTUgdG9rZW5cdUZGMDhcdTU0MEVcdTUzRjBcdTVCRjlcdThEMjZcdTYzNkVcdTZCNjRcdTUxQjNcdTVCOUFcdTgwRkRcdTRFMERcdTgwRkRcdTY3RTVcdThGREJcdTdBMEJcdTUyMTdcdTg4NjhcdUZGMUJcdTZDQTEgdG9rZW4gXHU1QzMxXHU4REYzXHU4RkM3XHVGRjBDXHU3RUREXHU0RTBEXHU4OUU2XHU1M0QxXHU3NjdCXHU1RjU1XHVGRjA5XHUzMDAyICovXHJcbiAgaGFzVG9rZW4oKTogYm9vbGVhblxyXG4gIC8qKiBcdThCRkIgUVEgXHU4RkRCXHU3QTBCXHU1MjE3XHU4ODY4XHUzMDAyICovXHJcbiAgcHJvY2Vzc2VzKCk6IFByb21pc2U8U25vd0x1bWFQcm9jZXNzW10+XHJcbiAgLyoqXHJcbiAgICogXHU4QkE5IFNub3dMdW1hIFx1OTFDRFx1NjVCMFx1NjNBMlx1NkQ0Qlx1NjdEMFx1NEUyQVx1OEZEQlx1N0EwQlx1NzY3Qlx1NUY1NVx1NzY4NFx1OEQyNlx1NTNGN1x1RkYwOFx1NEYxQVx1NUYzQVx1NTIzNlx1NEY1Q1x1NUU5Rlx1NUI4M1x1NzY4NFx1OEQyNlx1NTNGN1x1N0YxM1x1NUI1OFx1RkYwOVx1RkYwQ1x1OEZENFx1NTZERVx1NjcwMFx1NjVCMFx1NzY4NFx1OEZEQlx1N0EwQlx1NEZFMVx1NjA2Rlx1MzAwMlxyXG4gICAqIEBwYXJhbSBwaWQgXHU4RkRCXHU3QTBCXHU1M0Y3XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NzAwXHU2NUIwXHU4RkRCXHU3QTBCXHU0RkUxXHU2MDZGXHVGRjFCXHU2M0E3XHU1MjM2XHU1M0YwXHU2Q0ExXHU3RUQ5XHU1NkRFXHU2NzY1XHU2NUY2XHU2NjJGIG51bGxcdTMwMDJcclxuICAgKi9cclxuICByZWZyZXNoUHJvY2VzcyhwaWQ6IG51bWJlcik6IFByb21pc2U8U25vd0x1bWFQcm9jZXNzIHwgbnVsbD5cclxuICAvKiogXHU3RUQ5XHU2N0QwXHU0RTJBXHU4RkRCXHU3QTBCXHU2Q0U4XHU1MTY1IGhvb2tcdTMwMDIgKi9cclxuICBsb2FkKHBpZDogbnVtYmVyKTogUHJvbWlzZTx7IG9rOiBib29sZWFuOyBtZXNzYWdlOiBzdHJpbmcgfT5cclxuICAvKiogXHU2NEE0XHU5NTAwXHU2N0QwXHU0RTJBXHU4RkRCXHU3QTBCXHU3Njg0XHU2Q0U4XHU1MTY1XHUzMDAyICovXHJcbiAgdW5sb2FkKHBpZDogbnVtYmVyKTogUHJvbWlzZTx7IG9rOiBib29sZWFuOyBtZXNzYWdlOiBzdHJpbmcgfT5cclxuICAvKiogXHU1RkQ4XHU2Mzg5XHU3RjEzXHU1QjU4XHU3Njg0IHRva2VuXHVGRjA4XHU5MUNEXHU1NDJGIFNub3dMdW1hIC8gXHU2NTM5XHU1QkM2XHU3ODAxXHU1NDBFXHU4QzAzXHU3NTI4XHVGRjA5XHUzMDAyICovXHJcbiAgcmVzZXRUb2tlbigpOiB2b2lkXHJcbn1cclxuXHJcbi8qKiB0b2tlbiBcdTY3MDlcdTY1NDhcdTY3MUZcdUZGMUEzMCBcdTUyMDZcdTk0OUZcdTVDMzFcdTkxQ0RcdTY1QjBcdTc2N0JcdTVGNTVcdTRFMDBcdTZCMjFcdUZGMENcdTkwN0ZcdTUxNERcdTYyRkZcdTc3NDBcdThGQzdcdTY3MUYgdG9rZW4gXHU0RTAwXHU3NkY0IDQwMVx1MzAwMiAqL1xyXG5jb25zdCBUT0tFTl9UVEwgPSAzMCAqIDYwXzAwMFxyXG5cclxuLyoqIFx1NzY3Qlx1NUY1NVx1NTkzMVx1OEQyNVx1NTQwRVx1NzY4NFx1NUMwMVx1OTUwMVx1RkYxQVx1NTQwQ1x1NEUwMFx1NUJDNlx1NzgwMVx1MzAwMVx1NTFCN1x1NTM3NFx1NkNBMVx1NTIzMFx1NEU0Qlx1NTI0RFx1NEUwRFx1NTE4RFx1NjI1MyAvYXBpL2xvZ2luXHVGRjA4XHU5NjMyXHU2QjYyXHU2MjhBXHU1QzFEXHU4QkQ1XHU2QjIxXHU2NTcwXHU4MDE3XHU1MTQ5XHVGRjA5XHUzMDAyICovXHJcbmludGVyZmFjZSBMb2dpbkJsb2NrIHtcclxuICAvKiogXHU4OUU2XHU1M0QxXHU1QzAxXHU5NTAxXHU2NUY2XHU3Njg0XHU1QkM2XHU3ODAxXHVGRjFBXHU1QkM2XHU3ODAxXHU2MzYyXHU0RTg2XHU1QzMxXHU4MUVBXHU1MkE4XHU4OUUzXHU5NjY0XHUzMDAyICovXHJcbiAgcGFzc3dvcmQ6IHN0cmluZ1xyXG4gIC8qKiBcdTVDMDFcdTk1MDFcdTUzOUZcdTU2RTBcdTUyMDZcdTdDN0JcdUZGMDhcdTRFMEUgU25vd0x1bWFXZWJVaUVycm9yLmNvZGUgXHU0RTAwXHU4MUY0XHVGRjA5XHUzMDAyICovXHJcbiAgY29kZTogc3RyaW5nXHJcbiAgLyoqIFx1N0VEOVx1NEUzQlx1NEVCQVx1NzcwQlx1NzY4NFx1OEJGNFx1NjYwRVx1MzAwMiAqL1xyXG4gIG1lc3NhZ2U6IHN0cmluZ1xyXG4gIC8qKiBcdTg5RTNcdTk2NjRcdTY1RjZcdTk1RjRcdUZGMDhcdTZCRUJcdTc5RDJcdUZGMDlcdUZGMUJJbmZpbml0eSA9IFx1N0I0OVx1NUJDNlx1NzgwMVx1NTNEOFx1NjZGNFx1NjIxNiByZXNldFRva2VuIFx1NjI0RFx1ODlFM1x1OTY2NFx1MzAwMiAqL1xyXG4gIHVudGlsOiBudW1iZXJcclxufVxyXG5cclxuLyoqIFx1NjNBN1x1NTIzNlx1NTNGMFx1NjNBNVx1NTNFM1x1OEMwM1x1NzUyOFx1NTkzMVx1OEQyNVx1RkYxQXN0YXR1cyBcdTY2MkYgSFRUUCBcdTcyQjZcdTYwMDFcdTc4MDFcdUZGMENjb2RlIFx1NjYyRlx1NjNEMlx1NEVGNlx1ODFFQVx1NURGMVx1NzY4NFx1NTIwNlx1N0M3Qlx1MzAwMiAqL1xyXG5leHBvcnQgY2xhc3MgU25vd0x1bWFXZWJVaUVycm9yIGV4dGVuZHMgRXJyb3Ige1xyXG4gIHJlYWRvbmx5IHN0YXR1czogbnVtYmVyXHJcbiAgcmVhZG9ubHkgY29kZTogc3RyaW5nXHJcblxyXG4gIC8qKlxyXG4gICAqIEBwYXJhbSBtZXNzYWdlIFx1N0VEOVx1NEUzQlx1NEVCQVx1NzcwQlx1NzY4NFx1OEJGNFx1NjYwRVx1MzAwMlxyXG4gICAqIEBwYXJhbSBvcHRpb25zLnN0YXR1cyBIVFRQIFx1NzJCNlx1NjAwMVx1NzgwMVx1RkYwODAgPSBcdTY4MzlcdTY3MkNcdTZDQTFcdThGREVcdTRFMEFcdUZGMDlcdTMwMDJcclxuICAgKiBAcGFyYW0gb3B0aW9ucy5jb2RlIFx1NTIwNlx1N0M3Qlx1RkYxQW5vLXBhc3N3b3JkIC8gbXVzdC1jaGFuZ2UgLyB1bmF1dGhvcml6ZWQgLyBsb2NrZWQgLyBzdGFsZSAvIG9mZmxpbmVcdTMwMDJcclxuICAgKi9cclxuICBjb25zdHJ1Y3RvcihtZXNzYWdlOiBzdHJpbmcsIG9wdGlvbnM6IHsgc3RhdHVzPzogbnVtYmVyOyBjb2RlPzogc3RyaW5nIH0gPSB7fSkge1xyXG4gICAgc3VwZXIobWVzc2FnZSlcclxuICAgIHRoaXMubmFtZSA9ICdTbm93THVtYVdlYlVpRXJyb3InXHJcbiAgICB0aGlzLnN0YXR1cyA9IG9wdGlvbnMuc3RhdHVzID8/IDBcclxuICAgIHRoaXMuY29kZSA9IG9wdGlvbnMuY29kZSA/PyAnJ1xyXG4gIH1cclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NjI4QVx1NEUwMFx1NEUyQSAvYXBpL3Byb2Nlc3NlcyBcdTY3NjFcdTc2RUVcdTg4QzFcdTUyNkFcdTYyMTBcdTk3NjJcdTY3N0ZcdTc1MjhcdTc2ODRcdTdFRDNcdTY3ODRcdTMwMDJcclxuICogQHBhcmFtIGl0ZW0gXHU2M0E3XHU1MjM2XHU1M0YwXHU4RkQ0XHU1NkRFXHU3Njg0XHU1MzlGXHU1OUNCXHU2NzYxXHU3NkVFXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1OEZEQlx1N0EwQlx1NEZFMVx1NjA2Rlx1RkYxQlx1NEUwRFx1NjYyRlx1NUJGOVx1OEM2MVx1NjIxNiBwaWQgXHU0RTBEXHU1NDA4XHU2Q0Q1XHU2NUY2XHU3RUQ5IG51bGxcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIHRvUHJvY2VzcyhpdGVtOiB1bmtub3duKTogU25vd0x1bWFQcm9jZXNzIHwgbnVsbCB7XHJcbiAgaWYgKCFpdGVtIHx8IHR5cGVvZiBpdGVtICE9PSAnb2JqZWN0JykgcmV0dXJuIG51bGxcclxuICBjb25zdCByYXcgPSBpdGVtIGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+XHJcbiAgY29uc3QgcGlkID0gTnVtYmVyKHJhdy5waWQpIHx8IDBcclxuICBpZiAocGlkIDw9IDApIHJldHVybiBudWxsXHJcbiAgY29uc3QgYWNjb3VudCA9IChyYXcuYWNjb3VudCAmJiB0eXBlb2YgcmF3LmFjY291bnQgPT09ICdvYmplY3QnID8gcmF3LmFjY291bnQgOiB7fSkgYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj5cclxuICAvLyBTbm93THVtYSBcdThCQTRcdTRFMERcdTUxRkFcdTUzRjdcdTY1RjZcdTUzRUZcdTgwRkRcdTdFRDkgbnVsbCAvICcnIC8gJzAnXHVGRjFBXHU3RURGXHU0RTAwXHU2MzA5XHU3QTdBXHU0RTMyXHU1OTA0XHU3NDA2XHVGRjBDXHU1MjJCXHU1RjUzXHU2MjEwXHU3NzFGXHU1QjlFXHU4RDI2XHU1M0Y3XHJcbiAgY29uc3QgcmF3VWluID0gU3RyaW5nKGFjY291bnQudWluID8/IHJhdy51aW4gPz8gJycpLnRyaW0oKVxyXG4gIHJldHVybiB7XHJcbiAgICBwaWQsXHJcbiAgICBuYW1lOiB0eXBlb2YgcmF3Lm5hbWUgPT09ICdzdHJpbmcnID8gcmF3Lm5hbWUgOiAnJyxcclxuICAgIGluamVjdGVkOiByYXcuaW5qZWN0ZWQgPT09IHRydWUsXHJcbiAgICBjb25uZWN0ZWQ6IHJhdy5jb25uZWN0ZWQgPT09IHRydWUsXHJcbiAgICBsb2dnZWRJbjogcmF3LmxvZ2dlZEluID09PSB0cnVlLFxyXG4gICAgc3RhdHVzOiB0eXBlb2YgcmF3LnN0YXR1cyA9PT0gJ3N0cmluZycgPyByYXcuc3RhdHVzIDogJycsXHJcbiAgICBlcnJvcjogdHlwZW9mIHJhdy5lcnJvciA9PT0gJ3N0cmluZycgPyByYXcuZXJyb3IgOiAnJyxcclxuICAgIHVpbjogcmF3VWluID09PSAnMCcgPyAnJyA6IHJhd1VpbixcclxuICAgIG5pY2tuYW1lOiB0eXBlb2YgYWNjb3VudC5uaWNrbmFtZSA9PT0gJ3N0cmluZycgPyBhY2NvdW50Lm5pY2tuYW1lIDogJycsXHJcbiAgfVxyXG59XHJcblxyXG4vKipcclxuICogXHU1MjFCXHU1RUZBXHU2M0E3XHU1MjM2XHU1M0YwXHU1QkEyXHU2MjM3XHU3QUVGXHUzMDAyXHJcbiAqIEBwYXJhbSBvcHRpb25zIFx1ODlDMSBTbm93THVtYVdlYlVpT3B0aW9uc1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTVCQTJcdTYyMzdcdTdBRUZcdTVCOUVcdTRGOEJcdUZGMDh0b2tlbiBcdTdGMTNcdTVCNThcdTU3MjhcdTk1RURcdTUzMDVcdTkxQ0NcdUZGMDlcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBjcmVhdGVTbm93THVtYVdlYlVpKG9wdGlvbnM6IFNub3dMdW1hV2ViVWlPcHRpb25zKTogU25vd0x1bWFXZWJVaSB7XHJcbiAgY29uc3QgeyBwb3J0LCBwYXNzd29yZCB9ID0gb3B0aW9uc1xyXG4gIGxldCB0b2tlbiA9ICcnXHJcbiAgbGV0IHRva2VuQXQgPSAwXHJcbiAgbGV0IHRva2VuUGFzc3dvcmQgPSAnJ1xyXG4gIC8qKiBcdTZCNjNcdTU3MjhcdThGREJcdTg4NENcdTc2ODRcdTc2N0JcdTVGNTVcdUZGMDhcdTVFNzZcdTUzRDFcdThDMDNcdTc1MjhcdTUxNzFcdTRFQUJcdTVCODNcdUZGMENcdTkwN0ZcdTUxNERcdTU0MENcdTY1RjZcdTYyNTNcdTU5N0RcdTUxRTBcdTZCMjEgL2FwaS9sb2dpblx1RkYwOVx1MzAwMiAqL1xyXG4gIGxldCBpbmZsaWdodDogUHJvbWlzZTxzdHJpbmc+IHwgbnVsbCA9IG51bGxcclxuICAvKiogXHU3NjdCXHU1RjU1XHU1OTMxXHU4RDI1XHU1NDBFXHU3Njg0XHU1QzAxXHU5NTAxXHVGRjFCXHU1QkM2XHU3ODAxXHU2MzYyXHU0RTg2XHU2MjE2IHJlc2V0VG9rZW4gXHU0RTRCXHU1MjREXHU0RTBEXHU1MThEXHU1QzFEXHU4QkQ1XHUzMDAyICovXHJcbiAgbGV0IGJsb2NrZWQ6IExvZ2luQmxvY2sgfCBudWxsID0gbnVsbFxyXG4gIC8qKiBcdTY3MDBcdThGRDFcdTRFMDBcdTZCMjFcdTVERjJcdTc3RTVcdTc2ODRcdTc2N0JcdTVGNTVcdTdFRDNcdThCQkFcdUZGMDhcdTk3NjJcdTY3N0ZcdTcyQjZcdTYwMDFcdTUzRUFcdThCRkJcdTVCODNcdUZGMENcdTRFMERcdTUxOERcdThGNkVcdThCRTJcdTg5RTZcdTUzRDFcdTc2N0JcdTVGNTVcdUZGMDlcdTMwMDIgKi9cclxuICBsZXQgbGFzdDogeyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nOyBjb2RlOiBzdHJpbmcgfSA9IHtcclxuICAgIG9rOiBmYWxzZSxcclxuICAgIG1lc3NhZ2U6ICdcdThGRDhcdTZDQTFcdTlBOENcdThCQzFcdTYzQTdcdTUyMzZcdTUzRjBcdTc2N0JcdTVGNTVcdUZGMUJcdTcwQjlcdTMwMENcdTYzQTVcdTUxNjVcdTMwMERcdTYyMTZcdTMwMENcdTc3MEJcdTc3MEJcdTY3MDlcdTU0RUFcdTRFOUIgUVEgXHU4RkRCXHU3QTBCXHUzMDBEXHU2NUY2XHU2MjREXHU0RjFBXHU3NjdCXHU1RjU1JyxcclxuICAgIGNvZGU6ICd1bmtub3duJyxcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NjNBN1x1NTIzNlx1NTNGMFx1NjgzOVx1NTczMFx1NTc0MFx1MzAwMlxyXG4gICAqIEByZXR1cm5zIGh0dHA6Ly8xMjcuMC4wLjE6PHBvcnQ+XHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gYmFzZSgpOiBzdHJpbmcge1xyXG4gICAgcmV0dXJuIGBodHRwOi8vMTI3LjAuMC4xOiR7cG9ydCgpfWBcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NEVDRSA0MjkgXHU1NENEXHU1RTk0XHU5MUNDXHU3Qjk3XHU1MUZBXHU4OTgxXHU3QjQ5XHU1OTFBXHU1QzExXHU3OUQyXHVGRjFBXHU0RjE4XHU1MTQ4IFJldHJ5LUFmdGVyXHVGRjBDXHU1MTc2XHU2QjIxXHU4QkZCXHU2M0QwXHU3OTNBXHU5MUNDXHU3Njg0XHUzMDBDTiBcdTc5RDJcdTMwMERcdTMwMDJcclxuICAgKiBAcGFyYW0gcmVzcG9uc2UgXHU1OTMxXHU4RDI1XHU1NENEXHU1RTk0XHUzMDAyXHJcbiAgICogQHBhcmFtIG1lc3NhZ2UgU25vd0x1bWEgXHU3RUQ5XHU3Njg0XHU2M0QwXHU3OTNBXHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU1MUI3XHU1Mzc0XHU3OUQyXHU2NTcwXHVGRjA4XHU4MUYzXHU1QzExIDFcdUZGMDlcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBsb2NrU2Vjb25kcyhyZXNwb25zZTogUmVzcG9uc2UsIG1lc3NhZ2U6IHN0cmluZyk6IG51bWJlciB7XHJcbiAgICBjb25zdCBoZWFkZXIgPSByZXNwb25zZS5oZWFkZXJzLmdldCgncmV0cnktYWZ0ZXInKVxyXG4gICAgaWYgKGhlYWRlcikge1xyXG4gICAgICBjb25zdCBzZWNvbmRzID0gTnVtYmVyKGhlYWRlcilcclxuICAgICAgaWYgKE51bWJlci5pc0Zpbml0ZShzZWNvbmRzKSAmJiBzZWNvbmRzID4gMCkgcmV0dXJuIHNlY29uZHNcclxuICAgICAgY29uc3QgYXQgPSBEYXRlLnBhcnNlKGhlYWRlcilcclxuICAgICAgaWYgKE51bWJlci5pc0Zpbml0ZShhdCkpIHJldHVybiBNYXRoLm1heCgxLCBNYXRoLmNlaWwoKGF0IC0gRGF0ZS5ub3coKSkgLyAxMDAwKSlcclxuICAgIH1cclxuICAgIGNvbnN0IGZvdW5kID0gLyhcXGQrKVxccypcdTc5RDIvLmV4ZWMobWVzc2FnZSlcclxuICAgIHJldHVybiBmb3VuZCA/IE51bWJlcihmb3VuZFsxXSkgOiA2MFxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU3NzBCXHU1RjUzXHU1MjREXHU1QkM2XHU3ODAxXHU2NzA5XHU2Q0ExXHU2NzA5XHU4RkQ4XHU1NzI4XHU3NTFGXHU2NTQ4XHU3Njg0XHU1QzAxXHU5NTAxXHVGRjA4XHU1QkM2XHU3ODAxXHU2MzYyXHU0RTg2XHU1QzMxXHU4MUVBXHU1MkE4XHU4OUUzXHU5NjY0XHVGRjA5XHUzMDAyXHJcbiAgICogQHBhcmFtIHB3IFx1NUY1M1x1NTI0RFx1NUJDNlx1NzgwMVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NzUxRlx1NjU0OFx1NEUyRFx1NzY4NFx1NUMwMVx1OTUwMVx1RkYxQlx1NkNBMVx1NjcwOVx1NTIxOSBudWxsXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gYWN0aXZlQmxvY2socHc6IHN0cmluZyk6IExvZ2luQmxvY2sgfCBudWxsIHtcclxuICAgIGlmICghYmxvY2tlZCkgcmV0dXJuIG51bGxcclxuICAgIGlmIChibG9ja2VkLnBhc3N3b3JkICE9PSBwdyB8fCBEYXRlLm5vdygpID49IGJsb2NrZWQudW50aWwpIHtcclxuICAgICAgLy8gXHU1MUI3XHU1Mzc0XHU3RUQzXHU2NzVGXHU1NDBFXHU2MDYyXHU1OTBEXHU2MjEwXHUzMDBDXHU2NzJBXHU3N0U1XHUzMDBEXHVGRjFBXHU0RTBCXHU2QjIxXHU2NENEXHU0RjVDXHU0RjFBXHU5MUNEXHU2NUIwXHU3NjdCXHU1RjU1XHVGRjBDXHU1MjJCXHU4QkE5XHU5NzYyXHU2NzdGXHU0RTAwXHU3NkY0XHU1MDVDXHU1NzI4XHU5MEEzXHU1M0U1XHU2NUU3XHU2M0QwXHU3OTNBXHU0RTBBXHJcbiAgICAgIGlmIChibG9ja2VkLmNvZGUgPT09ICdsb2NrZWQnKSB7XHJcbiAgICAgICAgbGFzdCA9IHsgb2s6IGZhbHNlLCBtZXNzYWdlOiAnXHU3NjdCXHU1RjU1XHU1MUI3XHU1Mzc0XHU1REYyXHU3RUQzXHU2NzVGXHVGRjFCXHU0RTBCXHU2QjIxXHU2NENEXHU0RjVDXHU0RjFBXHU5MUNEXHU2NUIwXHU3NjdCXHU1RjU1JywgY29kZTogJ3Vua25vd24nIH1cclxuICAgICAgfVxyXG4gICAgICBibG9ja2VkID0gbnVsbFxyXG4gICAgICByZXR1cm4gbnVsbFxyXG4gICAgfVxyXG4gICAgcmV0dXJuIGJsb2NrZWRcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NzcxRlx1NkI2M1x1NTNEMVx1NEUwMFx1NkIyMVx1NzY3Qlx1NUY1NVx1OEJGN1x1NkM0Mlx1RkYwOFx1NzUzMSBsb2dpbiBcdTc2ODQgc2luZ2xlLWZsaWdodCBcdTUzMDVcdTRGNEZcdUZGMDlcdTMwMDJcclxuICAgKiBAcGFyYW0gcHcgXHU1RjUzXHU1MjREXHU1QkM2XHU3ODAxXHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU4QkJGXHU5NUVFXHU0RUU0XHU3MjRDXHUzMDAyXHJcbiAgICovXHJcbiAgYXN5bmMgZnVuY3Rpb24gZG9Mb2dpbihwdzogc3RyaW5nKTogUHJvbWlzZTxzdHJpbmc+IHtcclxuICAgIHJlZ2lzdGVyU2VjcmV0KHB3KVxyXG4gICAgbGV0IHJlc3BvbnNlOiBSZXNwb25zZVxyXG4gICAgdHJ5IHtcclxuICAgICAgcmVzcG9uc2UgPSBhd2FpdCBmZXRjaChgJHtiYXNlKCl9L2FwaS9sb2dpbmAsIHtcclxuICAgICAgICBtZXRob2Q6ICdQT1NUJyxcclxuICAgICAgICBoZWFkZXJzOiB7ICdjb250ZW50LXR5cGUnOiAnYXBwbGljYXRpb24vanNvbicgfSxcclxuICAgICAgICBib2R5OiBKU09OLnN0cmluZ2lmeSh7IHBhc3N3b3JkOiBwdyB9KSxcclxuICAgICAgICBzaWduYWw6IEFib3J0U2lnbmFsLnRpbWVvdXQoMTUwMDApLFxyXG4gICAgICB9KVxyXG4gICAgfSBjYXRjaCAoZXJyb3IpIHtcclxuICAgICAgbGFzdCA9IHsgb2s6IGZhbHNlLCBtZXNzYWdlOiBgXHU4RkRFXHU0RTBEXHU0RTBBIFNub3dMdW1hIFx1NjNBN1x1NTIzNlx1NTNGMFx1RkYwOCR7YmFzZSgpfVx1RkYwOVx1RkYxQSR7KGVycm9yIGFzIEVycm9yKS5tZXNzYWdlfWAsIGNvZGU6ICdvZmZsaW5lJyB9XHJcbiAgICAgIHRocm93IG5ldyBTbm93THVtYVdlYlVpRXJyb3IobGFzdC5tZXNzYWdlLCB7IGNvZGU6ICdvZmZsaW5lJyB9KVxyXG4gICAgfVxyXG4gICAgY29uc3QgYm9keSA9IChhd2FpdCByZXNwb25zZS5qc29uKCkuY2F0Y2goKCkgPT4gKHt9KSkpIGFzIHtcclxuICAgICAgc3VjY2Vzcz86IGJvb2xlYW5cclxuICAgICAgdG9rZW4/OiBzdHJpbmdcclxuICAgICAgbWVzc2FnZT86IHN0cmluZ1xyXG4gICAgICBtdXN0Q2hhbmdlUGFzc3dvcmQ/OiBib29sZWFuXHJcbiAgICB9XHJcbiAgICBpZiAoYm9keS5tdXN0Q2hhbmdlUGFzc3dvcmQpIHtcclxuICAgICAgbGFzdCA9IHsgb2s6IGZhbHNlLCBtZXNzYWdlOiAnU25vd0x1bWEgXHU4OTgxXHU2QzQyXHU1MTQ4XHU1NzI4XHU1QjgzXHU4MUVBXHU1REYxXHU3Njg0XHU2M0E3XHU1MjM2XHU1M0YwXHU5MUNDXHU2NTM5XHU0RTAwXHU2QjIxXHU1QkM2XHU3ODAxJywgY29kZTogJ211c3QtY2hhbmdlJyB9XHJcbiAgICAgIGJsb2NrZWQgPSB7IHBhc3N3b3JkOiBwdywgY29kZTogJ211c3QtY2hhbmdlJywgbWVzc2FnZTogbGFzdC5tZXNzYWdlLCB1bnRpbDogSW5maW5pdHkgfVxyXG4gICAgICB0aHJvdyBuZXcgU25vd0x1bWFXZWJVaUVycm9yKGxhc3QubWVzc2FnZSwgeyBzdGF0dXM6IDQwMywgY29kZTogJ211c3QtY2hhbmdlJyB9KVxyXG4gICAgfVxyXG4gICAgaWYgKCFib2R5LnN1Y2Nlc3MgfHwgIWJvZHkudG9rZW4pIHtcclxuICAgICAgY29uc3QgbWVzc2FnZSA9IGJvZHkubWVzc2FnZSB8fCAnXHU3NjdCXHU1RjU1IFNub3dMdW1hIFx1NjNBN1x1NTIzNlx1NTNGMFx1NTkzMVx1OEQyNVx1RkYwOFx1NUJDNlx1NzgwMVx1NEUwRFx1NUJGOVx1RkYxRlx1RkYwOSdcclxuICAgICAgLy8gU25vd0x1bWEgXHU1M0VBXHU1QkY5XHU3NjdCXHU1RjU1XHU1QzFEXHU4QkQ1XHU5NjUwXHU2RDQxXHVGRjFBXHU2NDlFXHU0RTBBXHU5NjUwXHU1NDBFXHU1QzMxXHU2MzA5XHU1QjgzXHU3RUQ5XHU3Njg0XHU3OUQyXHU2NTcwXHU1MUI3XHU1Mzc0XHVGRjBDXHU2NzFGXHU5NUY0XHU3RUREXHU0RTBEXHU1MThEXHU2MjUzIC9hcGkvbG9naW5cclxuICAgICAgaWYgKHJlc3BvbnNlLnN0YXR1cyA9PT0gNDI5IHx8IC9cdTVDMURcdThCRDVcdThGQzdcdTU5MUF8dG9vIG1hbnkvaS50ZXN0KG1lc3NhZ2UpKSB7XHJcbiAgICAgICAgY29uc3Qgc2Vjb25kcyA9IGxvY2tTZWNvbmRzKHJlc3BvbnNlLCBtZXNzYWdlKVxyXG4gICAgICAgIGxhc3QgPSB7IG9rOiBmYWxzZSwgbWVzc2FnZTogYFx1NzY3Qlx1NUY1NVx1NUMxRFx1OEJENVx1OEZDN1x1NTkxQVx1RkYwQ1x1OEJGNyAke3NlY29uZHN9IFx1NzlEMlx1NTQwRVx1OTFDRFx1OEJENWAsIGNvZGU6ICdsb2NrZWQnIH1cclxuICAgICAgICBibG9ja2VkID0geyBwYXNzd29yZDogcHcsIGNvZGU6ICdsb2NrZWQnLCBtZXNzYWdlOiBsYXN0Lm1lc3NhZ2UsIHVudGlsOiBEYXRlLm5vdygpICsgc2Vjb25kcyAqIDEwMDAgfVxyXG4gICAgICAgIHRocm93IG5ldyBTbm93THVtYVdlYlVpRXJyb3IobGFzdC5tZXNzYWdlLCB7IHN0YXR1czogcmVzcG9uc2Uuc3RhdHVzLCBjb2RlOiAnbG9ja2VkJyB9KVxyXG4gICAgICB9XHJcbiAgICAgIC8vIFx1NUJDNlx1NzgwMVx1NEUwRFx1NUJGOSAvIFx1ODk4MVx1NkM0Mlx1NTE0OFx1NjUzOVx1NUJDNlx1NzgwMVx1OEZEOVx1N0M3Qlx1NTkzMVx1OEQyNVx1OTFDRFx1OEJENVx1NEU1Rlx1NkNBMVx1NzUyOFx1RkYxQVx1NTFCQlx1N0VEM1x1NTIzMFx1NUJDNlx1NzgwMVx1NTNEOFx1NjZGNFx1NjIxNiByZXNldFRva2VuXHJcbiAgICAgIGxhc3QgPSB7IG9rOiBmYWxzZSwgbWVzc2FnZSwgY29kZTogJ3VuYXV0aG9yaXplZCcgfVxyXG4gICAgICBibG9ja2VkID0geyBwYXNzd29yZDogcHcsIGNvZGU6ICd1bmF1dGhvcml6ZWQnLCBtZXNzYWdlLCB1bnRpbDogSW5maW5pdHkgfVxyXG4gICAgICB0aHJvdyBuZXcgU25vd0x1bWFXZWJVaUVycm9yKG1lc3NhZ2UsIHsgc3RhdHVzOiByZXNwb25zZS5zdGF0dXMsIGNvZGU6ICd1bmF1dGhvcml6ZWQnIH0pXHJcbiAgICB9XHJcbiAgICByZWdpc3RlclNlY3JldChib2R5LnRva2VuKVxyXG4gICAgdG9rZW4gPSBib2R5LnRva2VuXHJcbiAgICB0b2tlbkF0ID0gRGF0ZS5ub3coKVxyXG4gICAgdG9rZW5QYXNzd29yZCA9IHB3XHJcbiAgICBibG9ja2VkID0gbnVsbFxyXG4gICAgbGFzdCA9IHsgb2s6IHRydWUsIG1lc3NhZ2U6ICcnLCBjb2RlOiAnJyB9XHJcbiAgICByZXR1cm4gdG9rZW5cclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NzY3Qlx1NUY1NVx1NjM2MiB0b2tlblx1RkYwODMwIFx1NTIwNlx1OTQ5Rlx1NTE4NVx1NTkwRFx1NzUyOFx1RkYxQlx1NTQwQ1x1NEUwMFx1NjVGNlx1NTIzQlx1NTNFQVx1NTNEMVx1NEUwMFx1NkIyMVx1OEJGN1x1NkM0Mlx1RkYwOVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1OEJCRlx1OTVFRVx1NEVFNFx1NzI0Q1x1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIGxvZ2luKCk6IFByb21pc2U8c3RyaW5nPiB7XHJcbiAgICBjb25zdCBwdyA9IHBhc3N3b3JkKClcclxuICAgIGlmICh0b2tlbiAmJiB0b2tlblBhc3N3b3JkID09PSBwdyAmJiBEYXRlLm5vdygpIC0gdG9rZW5BdCA8IFRPS0VOX1RUTCkgcmV0dXJuIHRva2VuXHJcbiAgICBpZiAoIXB3KSB0aHJvdyBuZXcgU25vd0x1bWFXZWJVaUVycm9yKCdcdThGRDhcdTZDQTFcdTYyRkZcdTUyMzAgU25vd0x1bWEgXHU2M0E3XHU1MjM2XHU1M0YwXHU1QkM2XHU3ODAxJywgeyBjb2RlOiAnbm8tcGFzc3dvcmQnIH0pXHJcbiAgICBjb25zdCBibG9jayA9IGFjdGl2ZUJsb2NrKHB3KVxyXG4gICAgaWYgKGJsb2NrKSB7XHJcbiAgICAgIGNvbnN0IHdhaXQgPSBibG9jay51bnRpbCA9PT0gSW5maW5pdHkgPyAwIDogTWF0aC5tYXgoMSwgTWF0aC5jZWlsKChibG9jay51bnRpbCAtIERhdGUubm93KCkpIC8gMTAwMCkpXHJcbiAgICAgIGNvbnN0IG1lc3NhZ2UgPSBibG9jay5jb2RlID09PSAnbG9ja2VkJyAmJiB3YWl0ID8gYFx1NzY3Qlx1NUY1NVx1NUMxRFx1OEJENVx1OEZDN1x1NTkxQVx1RkYwQ1x1OEJGNyAke3dhaXR9IFx1NzlEMlx1NTQwRVx1OTFDRFx1OEJENWAgOiBibG9jay5tZXNzYWdlXHJcbiAgICAgIHRocm93IG5ldyBTbm93THVtYVdlYlVpRXJyb3IobWVzc2FnZSwgeyBjb2RlOiBibG9jay5jb2RlIH0pXHJcbiAgICB9XHJcbiAgICBpZiAoIWluZmxpZ2h0KSB7XHJcbiAgICAgIGluZmxpZ2h0ID0gZG9Mb2dpbihwdykuZmluYWxseSgoKSA9PiB7XHJcbiAgICAgICAgaW5mbGlnaHQgPSBudWxsXHJcbiAgICAgIH0pXHJcbiAgICB9XHJcbiAgICByZXR1cm4gaW5mbGlnaHRcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1OEMwM1x1NEUwMFx1NEUyQVx1NjNBN1x1NTIzNlx1NTNGMFx1NjNBNVx1NTNFM1x1MzAwMlxyXG4gICAqIEBwYXJhbSBwYXRoIFx1NzZGOFx1NUJGOVx1OERFRlx1NUY4NFx1RkYwQ1x1NEY4Qlx1NTk4MiAvYXBpL3Byb2Nlc3Nlc1x1MzAwMlxyXG4gICAqIEBwYXJhbSBpbml0IFx1OEJGN1x1NkM0Mlx1NTNDMlx1NjU3MFx1MzAwMlxyXG4gICAqIEBwYXJhbSBhdXRoIFx1NjYyRlx1NTQyNlx1NUUyNiB0b2tlblx1RkYwOFx1NzY3Qlx1NUY1NVx1MzAwMVx1NzJCNlx1NjAwMVx1NjNBNVx1NTNFM1x1NEUwRFx1OTcwMFx1ODk4MVx1RkYwOVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1ODlFM1x1Njc5MFx1NTQwRVx1NzY4NFx1NTRDRFx1NUU5NFx1NEY1M1x1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIGFwaTxUPihwYXRoOiBzdHJpbmcsIGluaXQ6IHsgbWV0aG9kPzogc3RyaW5nOyBib2R5PzogdW5rbm93biB9ID0ge30sIGF1dGggPSB0cnVlKTogUHJvbWlzZTxUPiB7XHJcbiAgICBjb25zdCBoZWFkZXJzOiBSZWNvcmQ8c3RyaW5nLCBzdHJpbmc+ID0geyAnY29udGVudC10eXBlJzogJ2FwcGxpY2F0aW9uL2pzb24nIH1cclxuICAgIGlmIChhdXRoKSBoZWFkZXJzWyd4LXNub3dsdW1hLXRva2VuJ10gPSBhd2FpdCBsb2dpbigpXHJcbiAgICBsZXQgcmVzcG9uc2U6IFJlc3BvbnNlXHJcbiAgICB0cnkge1xyXG4gICAgICByZXNwb25zZSA9IGF3YWl0IGZldGNoKGJhc2UoKSArIHBhdGgsIHtcclxuICAgICAgICBtZXRob2Q6IGluaXQubWV0aG9kID8/ICdHRVQnLFxyXG4gICAgICAgIGhlYWRlcnMsXHJcbiAgICAgICAgYm9keTogaW5pdC5ib2R5ID09PSB1bmRlZmluZWQgPyB1bmRlZmluZWQgOiBKU09OLnN0cmluZ2lmeShpbml0LmJvZHkpLFxyXG4gICAgICAgIHNpZ25hbDogQWJvcnRTaWduYWwudGltZW91dCgyMDAwMCksXHJcbiAgICAgIH0pXHJcbiAgICB9IGNhdGNoIChlcnJvcikge1xyXG4gICAgICB0aHJvdyBuZXcgU25vd0x1bWFXZWJVaUVycm9yKGBcdThGREVcdTRFMERcdTRFMEEgU25vd0x1bWEgXHU2M0E3XHU1MjM2XHU1M0YwXHVGRjA4JHtiYXNlKCl9XHVGRjA5XHVGRjFBJHsoZXJyb3IgYXMgRXJyb3IpLm1lc3NhZ2V9YCwge1xyXG4gICAgICAgIGNvZGU6ICdvZmZsaW5lJyxcclxuICAgICAgfSlcclxuICAgIH1cclxuICAgIGNvbnN0IGJvZHkgPSAoYXdhaXQgcmVzcG9uc2UuanNvbigpLmNhdGNoKCgpID0+ICh7fSkpKSBhcyBUICYgeyBtZXNzYWdlPzogc3RyaW5nIH1cclxuICAgIGlmIChyZXNwb25zZS5zdGF0dXMgPT09IDQwMSAmJiBhdXRoKSB7XHJcbiAgICAgIC8vIHRva2VuIFx1OEZDN1x1NjcxRiAvIFNub3dMdW1hIFx1OTFDRFx1NTQyRlx1RkYxQVx1NTNFQVx1NkUwNSB0b2tlblx1RkYwQ1x1NEUwQlx1NkIyMVx1NjRDRFx1NEY1Q1x1NEYxQVx1OTFDRFx1NjVCMFx1NzY3Qlx1NUY1NVx1NEUwMFx1NkIyMVxyXG4gICAgICB0b2tlbiA9ICcnXHJcbiAgICAgIGxhc3QgPSB7IG9rOiBmYWxzZSwgbWVzc2FnZTogJ1x1NjNBN1x1NTIzNlx1NTNGMFx1NzY3Qlx1NUY1NVx1NURGMlx1NTkzMVx1NjU0OFx1RkYwQ1x1NEUwQlx1NkIyMVx1NjRDRFx1NEY1Q1x1NEYxQVx1ODFFQVx1NTJBOFx1OTFDRFx1NjVCMFx1NzY3Qlx1NUY1NScsIGNvZGU6ICdzdGFsZScgfVxyXG4gICAgfVxyXG4gICAgaWYgKCFyZXNwb25zZS5vaykge1xyXG4gICAgICB0aHJvdyBuZXcgU25vd0x1bWFXZWJVaUVycm9yKGJvZHk/Lm1lc3NhZ2UgfHwgYFNub3dMdW1hIFx1NjNBN1x1NTIzNlx1NTNGMFx1OEZENFx1NTZERSBIVFRQICR7cmVzcG9uc2Uuc3RhdHVzfWAsIHtcclxuICAgICAgICBzdGF0dXM6IHJlc3BvbnNlLnN0YXR1cyxcclxuICAgICAgICBjb2RlOiByZXNwb25zZS5zdGF0dXMgPT09IDQwMSA/ICd1bmF1dGhvcml6ZWQnIDogJycsXHJcbiAgICAgIH0pXHJcbiAgICB9XHJcbiAgICByZXR1cm4gYm9keVxyXG4gIH1cclxuXHJcbiAgcmV0dXJuIHtcclxuICAgIGJhc2UsXHJcbiAgICBsb2dpbixcclxuICAgIGxvZ2luU3RhdGUoKTogeyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nOyBjb2RlOiBzdHJpbmcgfSB7XHJcbiAgICAgIC8vIFx1NTFCN1x1NTM3NFx1NEUyRFx1NzY4NFx1NzlEMlx1NjU3MFx1ODk4MVx1NzNCMFx1N0I5N1x1RkYwQ1x1OTc2Mlx1Njc3Rlx1NkJDRiAyIFx1NzlEMlx1OEY2RVx1OEJFMlx1NjI0RFx1ODBGRFx1NzcwQlx1NTIzMFx1NTAxMlx1OEJBMVx1NjVGNlx1NTcyOFx1OEQ3MFxyXG4gICAgICBjb25zdCBibG9jayA9IGFjdGl2ZUJsb2NrKHBhc3N3b3JkKCkpXHJcbiAgICAgIGlmIChibG9jayAmJiBibG9jay5jb2RlID09PSAnbG9ja2VkJykge1xyXG4gICAgICAgIGNvbnN0IHdhaXQgPSBNYXRoLm1heCgxLCBNYXRoLmNlaWwoKGJsb2NrLnVudGlsIC0gRGF0ZS5ub3coKSkgLyAxMDAwKSlcclxuICAgICAgICByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6IGBcdTc2N0JcdTVGNTVcdTVDMURcdThCRDVcdThGQzdcdTU5MUFcdUZGMENcdThCRjcgJHt3YWl0fSBcdTc5RDJcdTU0MEVcdTkxQ0RcdThCRDVgLCBjb2RlOiAnbG9ja2VkJyB9XHJcbiAgICAgIH1cclxuICAgICAgcmV0dXJuIHsgLi4ubGFzdCB9XHJcbiAgICB9LFxyXG4gICAgYXN5bmMgcnVubmluZygpOiBQcm9taXNlPGJvb2xlYW4+IHtcclxuICAgICAgdHJ5IHtcclxuICAgICAgICBjb25zdCByZXNwb25zZSA9IGF3YWl0IGZldGNoKGAke2Jhc2UoKX0vYXBpL3N0YXR1c2AsIHsgc2lnbmFsOiBBYm9ydFNpZ25hbC50aW1lb3V0KDMwMDApIH0pXHJcbiAgICAgICAgcmV0dXJuIHJlc3BvbnNlLnN0YXR1cyA+IDBcclxuICAgICAgfSBjYXRjaCB7XHJcbiAgICAgICAgcmV0dXJuIGZhbHNlXHJcbiAgICAgIH1cclxuICAgIH0sXHJcbiAgICBoYXNUb2tlbigpOiBib29sZWFuIHtcclxuICAgICAgcmV0dXJuIEJvb2xlYW4odG9rZW4gJiYgdG9rZW5QYXNzd29yZCA9PT0gcGFzc3dvcmQoKSAmJiBEYXRlLm5vdygpIC0gdG9rZW5BdCA8IFRPS0VOX1RUTClcclxuICAgIH0sXHJcbiAgICBhc3luYyBwcm9jZXNzZXMoKTogUHJvbWlzZTxTbm93THVtYVByb2Nlc3NbXT4ge1xyXG4gICAgICBjb25zdCBib2R5ID0gYXdhaXQgYXBpPHsgbGlzdD86IHVua25vd25bXSB9PignL2FwaS9wcm9jZXNzZXMnKVxyXG4gICAgICBjb25zdCBsaXN0ID0gQXJyYXkuaXNBcnJheShib2R5Lmxpc3QpID8gYm9keS5saXN0IDogW11cclxuICAgICAgcmV0dXJuIGxpc3QubWFwKHRvUHJvY2VzcykuZmlsdGVyKChpdGVtKTogaXRlbSBpcyBTbm93THVtYVByb2Nlc3MgPT4gaXRlbSAhPT0gbnVsbClcclxuICAgIH0sXHJcbiAgICAvKipcclxuICAgICAqIFx1OEJBOSBTbm93THVtYSBcdTkxQ0RcdTY1QjBcdTYzQTJcdTZENEJcdTY3RDBcdTRFMkFcdThGREJcdTdBMEJcdTc2N0JcdTVGNTVcdTc2ODRcdThEMjZcdTUzRjdcdUZGMDhcdTRGMUFcdTVGM0FcdTUyMzZcdTRGNUNcdTVFOUZcdTVCODNcdTc2ODRcdThEMjZcdTUzRjdcdTdGMTNcdTVCNThcdUZGMDlcdTMwMDJcclxuICAgICAqIEBwYXJhbSBwaWQgXHU4RkRCXHU3QTBCXHU1M0Y3XHUzMDAyXHJcbiAgICAgKiBAcmV0dXJucyBcdTY3MDBcdTY1QjBcdThGREJcdTdBMEJcdTRGRTFcdTYwNkZcdUZGMUJcdTYzQTdcdTUyMzZcdTUzRjBcdTZDQTFcdTdFRDlcdTU2REVcdTY3NjVcdTY1RjZcdTY2MkYgbnVsbFx1MzAwMlxyXG4gICAgICovXHJcbiAgICBhc3luYyByZWZyZXNoUHJvY2VzcyhwaWQ6IG51bWJlcik6IFByb21pc2U8U25vd0x1bWFQcm9jZXNzIHwgbnVsbD4ge1xyXG4gICAgICBjb25zdCBib2R5ID0gYXdhaXQgYXBpPHsgc3VjY2Vzcz86IGJvb2xlYW47IHByb2Nlc3M/OiB1bmtub3duIH0+KCcvYXBpL3Byb2Nlc3Nlcy8nICsgcGlkICsgJy9yZWZyZXNoJywge1xyXG4gICAgICAgIG1ldGhvZDogJ1BPU1QnLFxyXG4gICAgICB9KVxyXG4gICAgICByZXR1cm4gYm9keS5zdWNjZXNzID09PSB0cnVlID8gdG9Qcm9jZXNzKGJvZHkucHJvY2VzcykgOiBudWxsXHJcbiAgICB9LFxyXG4gICAgYXN5bmMgbG9hZChwaWQ6IG51bWJlcik6IFByb21pc2U8eyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nIH0+IHtcclxuICAgICAgY29uc3QgYm9keSA9IGF3YWl0IGFwaTx7IHN1Y2Nlc3M/OiBib29sZWFuOyBtZXNzYWdlPzogc3RyaW5nIH0+KGAvYXBpL3Byb2Nlc3Nlcy8ke3BpZH0vbG9hZGAsIHsgbWV0aG9kOiAnUE9TVCcgfSlcclxuICAgICAgcmV0dXJuIHsgb2s6IGJvZHkuc3VjY2VzcyA9PT0gdHJ1ZSwgbWVzc2FnZTogYm9keS5tZXNzYWdlIHx8IChib2R5LnN1Y2Nlc3MgPyAnJyA6ICdcdTZDRThcdTUxNjVcdTU5MzFcdThEMjUnKSB9XHJcbiAgICB9LFxyXG4gICAgYXN5bmMgdW5sb2FkKHBpZDogbnVtYmVyKTogUHJvbWlzZTx7IG9rOiBib29sZWFuOyBtZXNzYWdlOiBzdHJpbmcgfT4ge1xyXG4gICAgICBjb25zdCBib2R5ID0gYXdhaXQgYXBpPHsgc3VjY2Vzcz86IGJvb2xlYW47IG1lc3NhZ2U/OiBzdHJpbmcgfT4oYC9hcGkvcHJvY2Vzc2VzLyR7cGlkfS91bmxvYWRgLCB7XHJcbiAgICAgICAgbWV0aG9kOiAnUE9TVCcsXHJcbiAgICAgIH0pXHJcbiAgICAgIHJldHVybiB7IG9rOiBib2R5LnN1Y2Nlc3MgPT09IHRydWUsIG1lc3NhZ2U6IGJvZHkubWVzc2FnZSB8fCAoYm9keS5zdWNjZXNzID8gJycgOiAnXHU2NEE0XHU5NTAwXHU1OTMxXHU4RDI1JykgfVxyXG4gICAgfSxcclxuICAgIHJlc2V0VG9rZW4oKTogdm9pZCB7XHJcbiAgICAgIHRva2VuID0gJydcclxuICAgICAgdG9rZW5BdCA9IDBcclxuICAgICAgdG9rZW5QYXNzd29yZCA9ICcnXHJcbiAgICAgIGJsb2NrZWQgPSBudWxsXHJcbiAgICAgIGxhc3QgPSB7XHJcbiAgICAgICAgb2s6IGZhbHNlLFxyXG4gICAgICAgIG1lc3NhZ2U6ICdcdThGRDhcdTZDQTFcdTlBOENcdThCQzFcdTYzQTdcdTUyMzZcdTUzRjBcdTc2N0JcdTVGNTVcdUZGMUJcdTcwQjlcdTMwMENcdTYzQTVcdTUxNjVcdTMwMERcdTYyMTZcdTMwMENcdTc3MEJcdTc3MEJcdTY3MDlcdTU0RUFcdTRFOUIgUVEgXHU4RkRCXHU3QTBCXHUzMDBEXHU2NUY2XHU2MjREXHU0RjFBXHU3NjdCXHU1RjU1JyxcclxuICAgICAgICBjb2RlOiAndW5rbm93bicsXHJcbiAgICAgIH1cclxuICAgIH0sXHJcbiAgfVxyXG59XHJcbiIsICIvLyBMdW1hIFx1MDBCNyBcdTk3NjJcdTY3N0YgSFRUUCBcdTVDNDJcdUZGMUFcdTYyOEEgL2x1bWEvYXBpLyogXHU3Njg0XHU4REVGXHU3NTMxXHU2MzAyXHU1MjMwXHU1QkJGXHU0RTNCIHdlYlNlcnZlciBcdTRFMEFcdTMwMDJcclxuLy9cclxuLy8gXHU1MjA2XHU1QzQyXHVGRjFBXHU4RkQ5XHU5MUNDXHU1M0VBXHU1MDVBXHUzMDBDSFRUUCBcdThCRURcdTRFNDlcdTMwMERcdTIwMTRcdTIwMTRcdThCRkJcdThCRjdcdTZDNDJcdTRGNTNcdTMwMDFcdTYyRkMgSlNPTiBcdTU0Q0RcdTVFOTRcdTMwMDFcdTUzMDVcdTVGMDJcdTVFMzhcdTMwMDFcdTg5RTNcdTY3OTBcdTY3RTVcdThCRTJcdTUzQzJcdTY1NzBcdUZGMUJcclxuLy8gXHU0RTFBXHU1MkExXHU1MjI0XHU2NUFEXHU4RjZDXHU1M0QxXHU3RUQ5IGhvc3QvY29udHJvbC50c1x1RkYwOFNub3dMdW1hIFx1NjNBN1x1NTIzNlx1OTc2Mlx1RkYwOVx1NEUwRSBxcS1tc2ctc3RvcmVcdUZGMDhcdTYxMUZcdTc3RTVcdTVDNDJcdUZGMDlcdTMwMDJcclxuLy8gXHU2MjQwXHU0RUU1XHU1MkEwXHU0RTAwXHU2NzYxXHU2NUIwXHU2M0E1XHU1M0UzXHU2NUY2XHVGRjBDXHU1M0VBXHU5NzAwXHU4OTgxXHU1NzI4IGNvbnRyb2wgLyBydW50aW1lIFx1NTJBMFx1NEUwMFx1NEUyQVx1NjVCOVx1NkNENVx1MzAwMlxyXG5cclxuaW1wb3J0IHR5cGUgeyBEaXNwb3NhYmxlLCBIdHRwUmVxdWVzdCwgSHR0cFJlc3BvbnNlLCBXZWJTZXJ2ZXJTZXJ2aWNlIH0gZnJvbSAnLi4vdHlwZXMvaG9zdC1jb250ZXh0LmpzJ1xyXG5pbXBvcnQgeyByZWRhY3QgfSBmcm9tICcuLi9jb3JlL3JlZGFjdC5qcydcclxuaW1wb3J0IHR5cGUgeyBGZWVkUnVudGltZSB9IGZyb20gJy4uL3FxLW1zZy1zdG9yZS9pbmRleC5qcydcclxuaW1wb3J0IHR5cGUgeyBMdW1hQ29udHJvbCB9IGZyb20gJy4vY29udHJvbC5qcydcclxuXHJcbi8qKiBcdTRFMDBcdTY3NjFcdThERUZcdTc1MzFcdTc2ODRcdTU5MDRcdTc0MDZcdTUxRkRcdTY1NzBcdUZGMUFcdThGRDRcdTU2REVcdTc2ODRcdTVCRjlcdThDNjFcdTRGMUFcdTg4QUJcdTVFOEZcdTUyMTdcdTUzMTZcdTYyMTAgSlNPTlx1MzAwMiAqL1xyXG50eXBlIEhhbmRsZXIgPSAocmVxOiBIdHRwUmVxdWVzdCwgcmVzOiBIdHRwUmVzcG9uc2UpID0+IHVua25vd24gfCBQcm9taXNlPHVua25vd24+XHJcblxyXG4vKiogXHU2Q0U4XHU1MThDXHU4REVGXHU3NTMxXHU5NzAwXHU4OTgxXHU3Njg0XHU0RjlEXHU4RDU2XHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgUmVnaXN0ZXJSb3V0ZXNPcHRpb25zIHtcclxuICAvKiogXHU1QkJGXHU0RTNCXHU2M0QwXHU0RjlCXHU3Njg0XHU5NzYyXHU2NzdGIEhUVFAgXHU2NzBEXHU1MkExXHUzMDAyICovXHJcbiAgd2ViU2VydmVyOiBXZWJTZXJ2ZXJTZXJ2aWNlXHJcbiAgLyoqIFx1NUJCRlx1NEUzQlx1NzUxRlx1NTQ3RFx1NTQ2OFx1NjcxRlx1NkNFOFx1NTE4Q1x1NTY2OFx1RkYwOGN0eC5lZmZlY3RcdUZGMDlcdUZGMENcdTc1MjhcdTY3NjVcdTU3MjhcdTYzRDJcdTRFRjZcdTUzNzhcdThGN0RcdTY1RjZcdTY0NThcdTYzODlcdThERUZcdTc1MzFcdTMwMDIgKi9cclxuICBlZmZlY3QoaW5zdGFsbDogKCkgPT4gRGlzcG9zYWJsZSB8IHZvaWQsIGxhYmVsPzogc3RyaW5nKTogdm9pZFxyXG4gIC8qKiBcdTYzQTVcdTUzRTNcdTUyNERcdTdGMDBcdUZGMENcdTRGOEJcdTU5ODIgL2x1bWEvYXBpXHUzMDAyICovXHJcbiAgcHJlZml4OiBzdHJpbmdcclxuICAvKiogXHU4RkRFXHU2M0E1XHU2M0E3XHU1MjM2XHU5NzYyXHUzMDAyICovXHJcbiAgY29udHJvbDogTHVtYUNvbnRyb2xcclxuICAvKiogXHU2MTFGXHU3N0U1XHU1QzQyXHU4RkQwXHU4ODRDXHU2NUY2XHVGRjA4XHU2NzQzXHU5NjUwIC8gXHU1QjU4XHU1MEE4IC8gXHU1NkRFXHU4ODY1IC8gXHU2RTA1XHU5NjY0XHVGRjA5XHUzMDAyICovXHJcbiAgcnVudGltZTogRmVlZFJ1bnRpbWVcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NkNFOFx1NTE4Q1x1NTE2OFx1OTBFOFx1OTc2Mlx1Njc3Rlx1NjNBNVx1NTNFM1x1MzAwMlxyXG4gKiBAcGFyYW0gb3B0aW9ucyBcdTg5QzEgUmVnaXN0ZXJSb3V0ZXNPcHRpb25zXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NjVFMFx1RkYwOFx1OERFRlx1NzUzMVx1OTY4Rlx1NjNEMlx1NEVGNlx1NzUxRlx1NTQ3RFx1NTQ2OFx1NjcxRlx1ODFFQVx1NTJBOFx1NkNFOFx1OTUwMFx1RkYwOVx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIHJlZ2lzdGVyUm91dGVzKG9wdGlvbnM6IFJlZ2lzdGVyUm91dGVzT3B0aW9ucyk6IHZvaWQge1xyXG4gIGNvbnN0IHsgd2ViU2VydmVyLCBlZmZlY3QsIHByZWZpeCwgY29udHJvbCwgcnVudGltZSB9ID0gb3B0aW9uc1xyXG5cclxuICAvKipcclxuICAgKiBcdThGRDRcdTU2REUgSlNPTiBcdTU0Q0RcdTVFOTRcdTMwMDJcclxuICAgKiBAcGFyYW0gcmVzIFx1NTRDRFx1NUU5NFx1NUJGOVx1OEM2MVx1MzAwMlxyXG4gICAqIEBwYXJhbSBjb2RlIEhUVFAgXHU3MkI2XHU2MDAxXHU3ODAxXHUzMDAyXHJcbiAgICogQHBhcmFtIGJvZHkgXHU1NENEXHU1RTk0XHU0RjUzXHVGRjA4XHU4MUVBXHU1MkE4IEpTT04gXHU1RThGXHU1MjE3XHU1MzE2XHVGRjA5XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gc2VuZChyZXM6IEh0dHBSZXNwb25zZSwgY29kZTogbnVtYmVyLCBib2R5OiB1bmtub3duKTogdm9pZCB7XHJcbiAgICB0cnkge1xyXG4gICAgICByZXMuc3RhdHVzQ29kZSA9IGNvZGVcclxuICAgICAgcmVzLnNldEhlYWRlcj8uKCdjb250ZW50LXR5cGUnLCAnYXBwbGljYXRpb24vanNvbjsgY2hhcnNldD11dGYtOCcpXHJcbiAgICAgIHJlcy5zZXRIZWFkZXI/LignY2FjaGUtY29udHJvbCcsICduby1zdG9yZScpXHJcbiAgICAgIHJlcy5lbmQ/LihKU09OLnN0cmluZ2lmeShib2R5KSlcclxuICAgIH0gY2F0Y2gge1xyXG4gICAgICAvLyBcdThGREVcdTYzQTVcdTVERjJcdTdFQ0ZcdTY1QURcdTRFODZcdUZGMENcdTUxOTlcdTRFMERcdThGREJcdTUzQkJcdTVDMzFcdTdCOTdcdTRFODZcclxuICAgIH1cclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1OEJGQlx1NUI4Q1x1NjU3NFx1NEUyQVx1OEJGN1x1NkM0Mlx1NEY1M1x1NUU3Nlx1ODlFM1x1Njc5MFx1NjIxMCBKU09OXHVGRjFCXHU4OUUzXHU2NzkwXHU1OTMxXHU4RDI1XHU3RUQ5XHU3QTdBXHU1QkY5XHU4QzYxXHUzMDAyXHJcbiAgICogQHBhcmFtIHJlcSBcdThCRjdcdTZDNDJcdTVCRjlcdThDNjFcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTg5RTNcdTY3OTBcdTdFRDNcdTY3OUNcdTMwMDJcclxuICAgKi9cclxuICBhc3luYyBmdW5jdGlvbiByZWFkQm9keShyZXE6IEh0dHBSZXF1ZXN0KTogUHJvbWlzZTx1bmtub3duPiB7XHJcbiAgICBsZXQgdGV4dCA9ICcnXHJcbiAgICB0cnkge1xyXG4gICAgICBmb3IgYXdhaXQgKGNvbnN0IGNodW5rIG9mIHJlcSkgdGV4dCArPSB0eXBlb2YgY2h1bmsgPT09ICdzdHJpbmcnID8gY2h1bmsgOiBCdWZmZXIuZnJvbShjaHVuaykudG9TdHJpbmcoJ3V0ZjgnKVxyXG4gICAgfSBjYXRjaCB7XHJcbiAgICAgIHJldHVybiB7fVxyXG4gICAgfVxyXG4gICAgdHJ5IHtcclxuICAgICAgcmV0dXJuIEpTT04ucGFyc2UodGV4dCB8fCAne30nKSBhcyB1bmtub3duXHJcbiAgICB9IGNhdGNoIHtcclxuICAgICAgcmV0dXJuIHt9XHJcbiAgICB9XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTRFQ0VcdThCRjdcdTZDNDJcdTRGNTNcdTkxQ0NcdTUzRDZcdThGREJcdTdBMEJcdTUzRjdcdUZGMUJcdTZDQTFcdTdFRDlcdTYyMTZcdTRFMERcdTY2MkZcdTZCNjNcdTY1NzRcdTY1NzBcdTVDMzFcdThGRDRcdTU2REUgdW5kZWZpbmVkXHUzMDAyXHJcbiAgICogQHBhcmFtIGJvZHkgXHU4OUUzXHU2NzkwXHU1NDBFXHU3Njg0XHU4QkY3XHU2QzQyXHU0RjUzXHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU1NDA4XHU2Q0Q1XHU3Njg0IHBpZCBcdTYyMTYgdW5kZWZpbmVkXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gcGlkT2YoYm9keTogdW5rbm93bik6IG51bWJlciB8IHVuZGVmaW5lZCB7XHJcbiAgICBjb25zdCBzcmMgPSBib2R5ICYmIHR5cGVvZiBib2R5ID09PSAnb2JqZWN0JyA/IChib2R5IGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+KSA6IHt9XHJcbiAgICBjb25zdCB2YWx1ZSA9IHR5cGVvZiBzcmMucGlkID09PSAnbnVtYmVyJyA/IHNyYy5waWQgOiBOdW1iZXIoc3JjLnBpZClcclxuICAgIHJldHVybiBOdW1iZXIuaXNJbnRlZ2VyKHZhbHVlKSAmJiB2YWx1ZSA+IDAgPyB2YWx1ZSA6IHVuZGVmaW5lZFxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU2MjY3XHU4ODRDXHU1OTA0XHU3NDA2XHU1MUZEXHU2NTcwXHU1RTc2XHU2MjhBXHU3RUQzXHU2NzlDXHU1MTk5XHU2MjEwIEpTT05cdUZGMUJcdTVGMDJcdTVFMzhcdTRFNUZcdTUzMDVcdTYyMTAgMjAwICsgb2s6ZmFsc2VcdUZGMDhcdTk3NjJcdTY3N0ZcdTdFREZcdTRFMDBcdTU5MDRcdTc0MDZcdUZGMDlcdTMwMDJcclxuICAgKiBAcGFyYW0gcmVzIFx1NTRDRFx1NUU5NFx1NUJGOVx1OEM2MVx1MzAwMlxyXG4gICAqIEBwYXJhbSBoYW5kbGVyIFx1NTkwNFx1NzQwNlx1NTFGRFx1NjU3MFx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIGFuc3dlcihyZXM6IEh0dHBSZXNwb25zZSwgaGFuZGxlcjogKCkgPT4gdW5rbm93biB8IFByb21pc2U8dW5rbm93bj4pOiBQcm9taXNlPHZvaWQ+IHtcclxuICAgIHRyeSB7XHJcbiAgICAgIGNvbnN0IHJlc3VsdCA9IGF3YWl0IGhhbmRsZXIoKVxyXG4gICAgICBpZiAocmVzdWx0ICE9PSB1bmRlZmluZWQpIHNlbmQocmVzLCAyMDAsIHJlc3VsdClcclxuICAgIH0gY2F0Y2ggKGVycm9yKSB7XHJcbiAgICAgIHNlbmQocmVzLCAyMDAsIHsgb2s6IGZhbHNlLCBtZXNzYWdlOiByZWRhY3QoKGVycm9yIGFzIEVycm9yKT8ubWVzc2FnZSA/PyBTdHJpbmcoZXJyb3IpKSB9KVxyXG4gICAgfVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU2Q0U4XHU1MThDXHU0RTAwXHU2NzYxXHU3Q0JFXHU3ODZFXHU4REVGXHU1Rjg0XHU3Njg0XHU5NzYyXHU2NzdGXHU2M0E1XHU1M0UzXHVGRjBDXHU2M0QyXHU0RUY2XHU1Mzc4XHU4RjdEXHU2NUY2XHU4MUVBXHU1MkE4XHU2NDU4XHU2Mzg5XHUzMDAyXHJcbiAgICogQHBhcmFtIHBhdGggXHU3NkY4XHU1QkY5IHByZWZpeCBcdTc2ODRcdThERUZcdTVGODRcdTMwMDJcclxuICAgKiBAcGFyYW0gaGFuZGxlciBcdTU5MDRcdTc0MDZcdTUxRkRcdTY1NzBcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiByb3V0ZShwYXRoOiBzdHJpbmcsIGhhbmRsZXI6IEhhbmRsZXIpOiB2b2lkIHtcclxuICAgIGVmZmVjdChcclxuICAgICAgKCkgPT5cclxuICAgICAgICB3ZWJTZXJ2ZXIucmVnaXN0ZXIoe1xyXG4gICAgICAgICAga2luZDogJ2V4YWN0JyxcclxuICAgICAgICAgIHBhdGg6IHByZWZpeCArIHBhdGgsXHJcbiAgICAgICAgICBoYW5kbGVyOiAocmVxLCByZXMpID0+IHtcclxuICAgICAgICAgICAgdm9pZCBhbnN3ZXIocmVzLCAoKSA9PiBoYW5kbGVyKHJlcSwgcmVzKSlcclxuICAgICAgICAgIH0sXHJcbiAgICAgICAgfSksXHJcbiAgICAgIGBsdW1hOiBcdThERUZcdTc1MzEgJHtwYXRofWAsXHJcbiAgICApXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTRFQ0VcdTY3RTVcdThCRTJcdTRFMzJcdTkxQ0NcdTUzRDZcdTY1RTVcdTVGRDdcdTY3NjFcdTY1NzBcdUZGMDgxXHUyMDEzNTAwXHVGRjBDXHU5RUQ4XHU4QkE0IDIwMFx1RkYwOVx1MzAwMlxyXG4gICAqIEBwYXJhbSByZXEgXHU4QkY3XHU2QzQyXHU1QkY5XHU4QzYxXHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU1NDA4XHU2Q0Q1XHU2NzYxXHU2NTcwXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gbG9nTGltaXQocmVxOiBIdHRwUmVxdWVzdCk6IG51bWJlciB7XHJcbiAgICB0cnkge1xyXG4gICAgICBjb25zdCBxdWVyeSA9IG5ldyBVUkwocmVxLnVybCA/PyAnLycsICdodHRwOi8veCcpLnNlYXJjaFBhcmFtcy5nZXQoJ2xpbWl0JylcclxuICAgICAgaWYgKHF1ZXJ5KSByZXR1cm4gTWF0aC5tYXgoMSwgTWF0aC5taW4oNTAwLCBOdW1iZXIocXVlcnkpIHx8IDIwMCkpXHJcbiAgICB9IGNhdGNoIHtcclxuICAgICAgLy8gVVJMIFx1NEUwRFx1NTQwOFx1NkNENVx1NUMzMVx1NzUyOFx1OUVEOFx1OEJBNFx1Njc2MVx1NjU3MFxyXG4gICAgfVxyXG4gICAgcmV0dXJuIDIwMFxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU0RUNFXHU2N0U1XHU4QkUyXHU0RTMyXHU5MUNDXHU1M0Q2XHU2RDg4XHU2MDZGXHU2NzYxXHU2NTcwXHVGRjA4MVx1MjAxMzEwMDBcdUZGMENcdTlFRDhcdThCQTQgMjAwXHVGRjA5XHUzMDAyXHJcbiAgICogQHBhcmFtIHJlcSBcdThCRjdcdTZDNDJcdTVCRjlcdThDNjFcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTU0MDhcdTZDRDVcdTY3NjFcdTY1NzBcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBtZXNzYWdlTGltaXQocmVxOiBIdHRwUmVxdWVzdCk6IG51bWJlciB7XHJcbiAgICBjb25zdCBxdWVyeSA9IHF1ZXJ5VmFsdWUocmVxLCAnbGltaXQnKVxyXG4gICAgaWYgKHF1ZXJ5KSByZXR1cm4gTWF0aC5tYXgoMSwgTWF0aC5taW4oMTAwMCwgTnVtYmVyKHF1ZXJ5KSB8fCAyMDApKVxyXG4gICAgcmV0dXJuIDIwMFxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU2Q0U4XHU1MThDXHU0RTAwXHU2NzYxXHU1RTI2XHU0RjFBXHU4QkREIGlkIFx1NzY4NFx1OTc2Mlx1Njc3Rlx1NjNBNVx1NTNFM1x1RkYwOFx1OERFRlx1NUY4NFx1NUY2Mlx1NTk4MiAvYWNjZXNzLzpjaGF0SWRcdUZGMDlcdUZGMENcdTYzRDJcdTRFRjZcdTUzNzhcdThGN0RcdTY1RjZcdTgxRUFcdTUyQThcdTY0NThcdTYzODlcdTMwMDJcclxuICAgKiB3ZWJTZXJ2ZXIgXHU1M0VBXHU4QkE0IGV4YWN0IC8gcHJlZml4IFx1NEUyNFx1NzlDRFx1NTMzOVx1OTE0RFx1RkYwQ1x1NEUxNFx1NTI0RFx1N0YwMFx1OERFRlx1NUY4NFx1NEUwRFx1ODBGRFx1NUUyNlx1N0VEM1x1NUMzRVx1NjU5Q1x1Njc2MFx1RkYwQ1xyXG4gICAqIFx1NjI0MFx1NEVFNVx1OEZEOVx1OTFDQ1x1NjMwOVx1NjVFMFx1NjU5Q1x1Njc2MFx1NTI0RFx1N0YwMFx1NkNFOFx1NTE4Q1x1RkYwQ1x1NTE4RFx1ODFFQVx1NURGMVx1NEVDRSBVUkwgXHU1QzNFXHU2QkI1XHU1M0Q2XHU0RjFBXHU4QkREIGlkXHUzMDAyXHJcbiAgICogQHBhcmFtIGJhc2UgXHU3NkY4XHU1QkY5IHByZWZpeCBcdTc2ODRcdTUyNERcdTdGMDBcdUZGMDhcdTRFMERcdTVFMjZcdTdFRDNcdTVDM0VcdTY1OUNcdTY3NjBcdUZGMDlcdUZGMENcdTRGOEJcdTU5ODIgL2FjY2Vzc1x1MzAwMlxyXG4gICAqIEBwYXJhbSBoYW5kbGVyIFx1NTkwNFx1NzQwNlx1NTFGRFx1NjU3MFx1RkYwQ1x1N0IyQ1x1NEUwMFx1NEUyQVx1NTNDMlx1NjU3MFx1NjYyRlx1ODlFM1x1NzgwMVx1NTQwRVx1NzY4NFx1NEYxQVx1OEJERCBpZFx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIHJvdXRlUHJlZml4KGJhc2U6IHN0cmluZywgaGFuZGxlcjogKGNoYXRJZDogc3RyaW5nLCByZXE6IEh0dHBSZXF1ZXN0KSA9PiB1bmtub3duIHwgUHJvbWlzZTx1bmtub3duPik6IHZvaWQge1xyXG4gICAgY29uc3QgZnVsbCA9IHByZWZpeCArIGJhc2VcclxuICAgIGVmZmVjdChcclxuICAgICAgKCkgPT5cclxuICAgICAgICB3ZWJTZXJ2ZXIucmVnaXN0ZXIoe1xyXG4gICAgICAgICAga2luZDogJ3ByZWZpeCcsXHJcbiAgICAgICAgICBwYXRoOiBmdWxsLFxyXG4gICAgICAgICAgaGFuZGxlcjogKHJlcSwgcmVzKSA9PiB7XHJcbiAgICAgICAgICAgIHZvaWQgYW5zd2VyKHJlcywgKCkgPT4ge1xyXG4gICAgICAgICAgICAgIGNvbnN0IGNoYXRJZCA9IGNoYXRJZEZyb20ocmVxLCBgJHtmdWxsfS9gKVxyXG4gICAgICAgICAgICAgIGlmIChjaGF0SWQgPT09IG51bGwpIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogJ1x1N0YzQVx1NUMxMVx1NEYxQVx1OEJERCBpZCcgfVxyXG4gICAgICAgICAgICAgIHJldHVybiBoYW5kbGVyKGNoYXRJZCwgcmVxKVxyXG4gICAgICAgICAgICB9KVxyXG4gICAgICAgICAgfSxcclxuICAgICAgICB9KSxcclxuICAgICAgYGx1bWE6IFx1OERFRlx1NzUzMSAke2Jhc2V9LzpjaGF0SWRgLFxyXG4gICAgKVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU0RUNFIFVSTCBcdTkxQ0NcdTUzRDZcdTUxRkFcdTUyNERcdTdGMDBcdTU0MEVcdTk3NjJcdTc2ODRcdTRGMUFcdThCREQgaWQgXHU1RTc2XHU4OUUzXHU3ODAxXHUzMDAyXHJcbiAgICogQHBhcmFtIHJlcSBcdThCRjdcdTZDNDJcdTVCRjlcdThDNjFcdTMwMDJcclxuICAgKiBAcGFyYW0gYmFzZSBcdTVCOENcdTY1NzRcdTUyNERcdTdGMDBcdUZGMDhcdTU0MkJcdTdFRDNcdTVDM0VcdTY1OUNcdTY3NjBcdUZGMDlcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTRGMUFcdThCREQgaWRcdUZGMUJcdThERUZcdTVGODRcdTRFMERcdTUzMzlcdTkxNERcdTYyMTZcdTVDM0VcdTZCQjVcdTRFM0FcdTdBN0FcdTY1RjZcdThGRDRcdTU2REUgbnVsbFx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIGNoYXRJZEZyb20ocmVxOiBIdHRwUmVxdWVzdCwgYmFzZTogc3RyaW5nKTogc3RyaW5nIHwgbnVsbCB7XHJcbiAgICBjb25zdCBwYXRoID0gKHJlcS51cmwgPz8gJy8nKS5zcGxpdCgnPycpWzBdID8/ICcnXHJcbiAgICBpZiAoIXBhdGguc3RhcnRzV2l0aChiYXNlKSkgcmV0dXJuIG51bGxcclxuICAgIGNvbnN0IHJlc3QgPSBwYXRoLnNsaWNlKGJhc2UubGVuZ3RoKVxyXG4gICAgaWYgKHJlc3QgPT09ICcnKSByZXR1cm4gbnVsbFxyXG4gICAgdHJ5IHtcclxuICAgICAgcmV0dXJuIGRlY29kZVVSSUNvbXBvbmVudChyZXN0KVxyXG4gICAgfSBjYXRjaCB7XHJcbiAgICAgIHJldHVybiByZXN0XHJcbiAgICB9XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTRFQ0VcdThCRjdcdTZDNDJcdTRGNTNcdTkxQ0NcdTUzRDZcdThCRkJcdTUxOTlcdTVGMDBcdTUxNzNcdUZGMUJcdTk3NUVcdTVFMDNcdTVDMTRcdTUwM0NcdTRFMDBcdTVGOEJcdTVGRkRcdTc1NjVcdTMwMDJcclxuICAgKiBAcGFyYW0gYm9keSBcdTg5RTNcdTY3OTBcdTU0MEVcdTc2ODRcdThCRjdcdTZDNDJcdTRGNTNcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTUzRUFcdTU0MkJcdTU0MDhcdTZDRDVcdTVCNTdcdTZCQjVcdTc2ODRcdTg4NjVcdTRFMDFcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBhY2Nlc3NQYXRjaChib2R5OiB1bmtub3duKTogeyByZWFkPzogYm9vbGVhbjsgd3JpdGU/OiBib29sZWFuIH0ge1xyXG4gICAgY29uc3Qgc3JjID0gYm9keSAmJiB0eXBlb2YgYm9keSA9PT0gJ29iamVjdCcgPyAoYm9keSBhcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPikgOiB7fVxyXG4gICAgY29uc3QgcGF0Y2g6IHsgcmVhZD86IGJvb2xlYW47IHdyaXRlPzogYm9vbGVhbiB9ID0ge31cclxuICAgIGlmICh0eXBlb2Ygc3JjLnJlYWQgPT09ICdib29sZWFuJykgcGF0Y2gucmVhZCA9IHNyYy5yZWFkXHJcbiAgICBpZiAodHlwZW9mIHNyYy53cml0ZSA9PT0gJ2Jvb2xlYW4nKSBwYXRjaC53cml0ZSA9IHNyYy53cml0ZVxyXG4gICAgcmV0dXJuIHBhdGNoXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTRFQ0VcdTY3RTVcdThCRTJcdTRFMzJcdTkxQ0NcdTUzRDZcdTRFMDBcdTRFMkFcdTUzQzJcdTY1NzBcdUZGMDhcdTUzRDZcdTRFMERcdTUyMzBcdThGRDRcdTU2REVcdTdBN0FcdTRFMzJcdUZGMDlcdTMwMDJcclxuICAgKiBAcGFyYW0gcmVxIFx1OEJGN1x1NkM0Mlx1NUJGOVx1OEM2MVx1MzAwMlxyXG4gICAqIEBwYXJhbSBuYW1lIFx1NTNDMlx1NjU3MFx1NTQwRFx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NTNDMlx1NjU3MFx1NTAzQ1x1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIHF1ZXJ5VmFsdWUocmVxOiBIdHRwUmVxdWVzdCwgbmFtZTogc3RyaW5nKTogc3RyaW5nIHtcclxuICAgIHRyeSB7XHJcbiAgICAgIHJldHVybiBuZXcgVVJMKHJlcS51cmwgPz8gJy8nLCAnaHR0cDovL3gnKS5zZWFyY2hQYXJhbXMuZ2V0KG5hbWUpID8/ICcnXHJcbiAgICB9IGNhdGNoIHtcclxuICAgICAgcmV0dXJuICcnXHJcbiAgICB9XHJcbiAgfVxyXG5cclxuICByb3V0ZSgnL3N0YXR1cycsICgpID0+IGNvbnRyb2wuc3RhdHVzKCkpXHJcblxyXG4gIHJvdXRlKCcvY29uZmlnJywgYXN5bmMgKHJlcSkgPT4ge1xyXG4gICAgLy8gR0VUIFx1OEJGQlx1OTE0RFx1N0Y2RVx1RkYwQ1BPU1QgXHU1QjU4XHU5MTREXHU3RjZFXHVGRjA4XHU1NDJCIHRva2VuXHVGRjBDXHU2NzJDXHU2NzNBXHU5NzYyXHU2NzdGXHU4MUVBXHU1REYxXHU3NTI4XHVGRjA5XHJcbiAgICBpZiAocmVxLm1ldGhvZCAhPT0gJ1BPU1QnKSByZXR1cm4gY29udHJvbC5jb25maWcoKVxyXG4gICAgcmV0dXJuIGNvbnRyb2wuc2F2ZShhd2FpdCByZWFkQm9keShyZXEpKVxyXG4gIH0pXHJcblxyXG4gIHJvdXRlKCcvbG9ncycsIChyZXEpID0+IGNvbnRyb2wubG9ncyhsb2dMaW1pdChyZXEpKSlcclxuXHJcbiAgLy8gXHU4QzAzXHU4QkQ1XHU3NTI4XHVGRjFBXHU2RTA1XHU3QTdBXHU5MTREXHU3RjZFXHUzMDAxXHU2NUU1XHU1RkQ3XHU1NDhDXHU0RjFBXHU4QkREXHU3RjEzXHU1QjU4XHUzMDAyXHU1M0VBXHU2M0E1XHU1M0Q3IFBPU1RcdUZGMENcdTkwN0ZcdTUxNERcdThCRUZcdTg5RTZcclxuICByb3V0ZSgnL3Jlc2V0JywgKHJlcSkgPT4gKHJlcS5tZXRob2QgPT09ICdQT1NUJyA/IGNvbnRyb2wucmVzZXQoKSA6IHsgb2s6IGZhbHNlLCBtZXNzYWdlOiAnXHU4QkY3XHU3NTI4IFBPU1QgXHU2RTA1XHU3QTdBXHU2M0QyXHU0RUY2XHU2NTcwXHU2MzZFJyB9KSlcclxuXHJcbiAgLy8gXHU1M0VBXHU2M0E1XHU1M0Q3IFBPU1RcdUZGMUFcdTkwN0ZcdTUxNEQgR0VUIFx1OTg4NFx1NTNENiAvIFx1NjY2RVx1OTAxQVx1OTRGRVx1NjNBNVx1OEJFRlx1ODlFNlx1RkYwQ1x1OTg3QVx1NjI0Qlx1NjUzNlx1N0E4NFx1OERFOFx1N0FEOVx1ODlFNlx1NTNEMVx1OTc2MlxyXG4gIHJvdXRlKCcvbG9ncy9vcGVuJywgKHJlcSkgPT5cclxuICAgIHJlcS5tZXRob2QgPT09ICdQT1NUJyA/IGNvbnRyb2wub3BlbkxvZ3NEaXIoKSA6IHsgb2s6IGZhbHNlLCBtZXNzYWdlOiAnXHU4QkY3XHU3NTI4IFBPU1QgXHU2MjUzXHU1RjAwXHU2NUU1XHU1RkQ3XHU2NTg3XHU0RUY2XHU1OTM5JyB9LFxyXG4gIClcclxuXHJcbiAgcm91dGUoJy9zbm93bHVtYS9jaGVjaycsIChyZXEpID0+IHtcclxuICAgIGxldCBkaXIgPSAnJ1xyXG4gICAgdHJ5IHtcclxuICAgICAgZGlyID0gbmV3IFVSTChyZXEudXJsID8/ICcvJywgJ2h0dHA6Ly94Jykuc2VhcmNoUGFyYW1zLmdldCgnZGlyJykgPz8gJydcclxuICAgIH0gY2F0Y2gge1xyXG4gICAgICAvLyBVUkwgXHU0RTBEXHU1NDA4XHU2Q0Q1XHU1QzMxXHU2MzA5XHU3QTdBXHU3NkVFXHU1RjU1XHU2OEMwXHU2N0U1XHVGRjA4XHU4RkQ0XHU1NkRFXHUzMDBDXHU4RkQ4XHU2Q0ExXHU1ODZCXHUzMDBEXHVGRjA5XHJcbiAgICB9XHJcbiAgICByZXR1cm4gY29udHJvbC5jaGVja0RpcihkaXIpXHJcbiAgfSlcclxuXHJcbiAgcm91dGUoJy9zbm93bHVtYS9zdGFydCcsIGFzeW5jICgpID0+IHtcclxuICAgIGNvbnN0IHJlc3VsdCA9IGF3YWl0IGNvbnRyb2wuc25vd2x1bWFTdGFydCgpXHJcbiAgICAvLyBcdTdGNTFcdTUxNzNcdTUyMUFcdThENzdcdTY3NjVcdUZGMUFcdTYyOEEgRFNIIFx1NTE3M1x1OTVFRFx1NjcxRlx1OTVGNFx1NzY4NFx1NkQ4OFx1NjA2Rlx1ODg2NVx1NEUwMFx1NkIyMVx1RkYwOFx1NTkzMVx1OEQyNVx1NEUwRFx1ODk4MVx1N0QyN1x1RkYwQ1x1NEUwQlx1NkIyMVx1NTQyRlx1NTJBOCAvIFx1OTFDRFx1OEZERVx1NEYxQVx1NTE4RFx1OEJENVx1RkYwOVx1MzAwMlxyXG4gICAgLy8gXHU1M0VBXHU1MTVDXHU1RTk1XHUzMDBDXHU2Q0ExXHU5MTREIFdTIFx1NTczMFx1NTc0MFx1MzAwRFx1NzY4NFx1NTczQVx1NjY2Rlx1RkYxQlx1OTE0RFx1NEU4NiBXUyBcdTVDMzFcdTdCNDlcdTc2N0JcdTVGNTVcdTUzRjdcdTY4MzhcdTVCRjlcdTkwMUFcdThGQzdcdTc2ODQgb25SZWFkeVx1MjAxNFx1MjAxNFxyXG4gICAgLy8gXHU4RkRFXHU3Njg0XHU0RTBEXHU2NjJGXHU1MkE5XHU2MjRCXHU4MUVBXHU1REYxXHU3Njg0XHU1M0Y3XHU2NUY2XHU3RUREXHU0RTBEXHU2MkM5XHU1Mzg2XHU1M0YyXHVGRjA4XHU4ODRDXHU0RTNBXHU4ODY4IFMtMDFcdUZGMDlcclxuICAgIGlmIChyZXN1bHQub2sgJiYgY29udHJvbC5lbmRwb2ludCgpLndzVXJsID09PSAnJykgcnVudGltZS5zdGFydCgpXHJcbiAgICByZXR1cm4gcmVzdWx0XHJcbiAgfSlcclxuXHJcbiAgcm91dGUoJy9zbm93bHVtYS9hdHRhY2gnLCBhc3luYyAocmVxKSA9PiBjb250cm9sLnNub3dsdW1hQXR0YWNoKHBpZE9mKGF3YWl0IHJlYWRCb2R5KHJlcSkpKSlcclxuICByb3V0ZSgnL3Nub3dsdW1hL3VubG9hZCcsIGFzeW5jIChyZXEpID0+IGNvbnRyb2wuc25vd2x1bWFVbmxvYWQocGlkT2YoYXdhaXQgcmVhZEJvZHkocmVxKSkpKVxyXG5cclxuICByb3V0ZSgnL3Nub3dsdW1hL3Byb2Nlc3NlcycsICgpID0+IGNvbnRyb2wuc25vd2x1bWFQcm9jZXNzZXMoKSlcclxuXHJcbiAgcm91dGUoJy9zbm93bHVtYS90ZXN0LXNlbmQnLCAoKSA9PiBjb250cm9sLnNub3dsdW1hVGVzdFNlbmQoKSlcclxuXHJcbiAgcm91dGUoJy9zbm93bHVtYS9yZXNldC1wYXNzd29yZCcsICgpID0+IGNvbnRyb2wuc25vd2x1bWFSZXNldFBhc3N3b3JkKCkpXHJcblxyXG4gIHJvdXRlKCcvc25vd2x1bWEvcGFzc3dvcmQnLCAoKSA9PiBjb250cm9sLnNub3dsdW1hUGFzc3dvcmQoKSlcclxuXHJcbiAgLy8gLS0tLS0tLS0tLSBcdTYxMUZcdTc3RTVcdTVDNDJcdUZGMUFcdTRGMUFcdThCRERcdTY3NDNcdTk2NTAgLyBcdTU2REVcdTg4NjVcdThGREJcdTVFQTYgLyBcdTdGM0FcdTUzRTMgLyBcdTYzMDlcdTRGMUFcdThCRERcdTZFMDVcdTk2NjQgLS0tLS0tLS0tLVxyXG5cclxuICByb3V0ZSgnL2FjY2VzcycsICgpID0+ICh7IG9rOiB0cnVlLCBvd25lcjogcnVudGltZS5hY2Nlc3Mub3duZXJDaGF0SWQoKSwgY2hhdHM6IHJ1bnRpbWUuYWNjZXNzLmxpc3QoKSB9KSlcclxuXHJcbiAgcm91dGUoJy9iYWNrZmlsbCcsICgpID0+ICh7IG9rOiB0cnVlLCAuLi5ydW50aW1lLmJhY2tmaWxsU3RhdGUoKSB9KSlcclxuXHJcbiAgcm91dGUoJy9nYXBzJywgKHJlcSkgPT4ge1xyXG4gICAgY29uc3QgY2hhdElkID0gcXVlcnlWYWx1ZShyZXEsICdjaGF0SWQnKVxyXG4gICAgcmV0dXJuIHsgb2s6IHRydWUsIGdhcHM6IHJ1bnRpbWUuZ2Fwcy5saXN0KGNoYXRJZCA9PT0gJycgPyB1bmRlZmluZWQgOiBjaGF0SWQpIH1cclxuICB9KVxyXG5cclxuICByb3V0ZVByZWZpeCgnL2FjY2VzcycsIGFzeW5jIChjaGF0SWQsIHJlcSkgPT4ge1xyXG4gICAgaWYgKChyZXEubWV0aG9kID8/ICdHRVQnKS50b1VwcGVyQ2FzZSgpICE9PSAnUFVUJykgcmV0dXJuIHsgb2s6IGZhbHNlLCBtZXNzYWdlOiAnXHU4QkY3XHU3NTI4IFBVVCBcdTRGRUVcdTY1MzlcdTRGMUFcdThCRERcdTY3NDNcdTk2NTAnIH1cclxuICAgIHJldHVybiB7IG9rOiB0cnVlLCAuLi5ydW50aW1lLnNldEFjY2VzcyhjaGF0SWQsIGFjY2Vzc1BhdGNoKGF3YWl0IHJlYWRCb2R5KHJlcSkpKSB9XHJcbiAgfSlcclxuXHJcbiAgLy8gR0VUIFx1OEJGQlx1NjcwMFx1OEZEMSBOIFx1Njc2MVx1RkYwOFx1NUYwMFx1NTNEMVx1OEMwM1x1OEJENVx1NzUyOFx1RkYwOVx1RkYxQkRFTEVURSBcdTZFMDVcdTk2NjRcdUZGMDhcdTUyNERcdTdBRUZcdTRGMUFcdTUxNDhcdTUwNUFcdTRFOENcdTZCMjFcdTc4NkVcdThCQTRcdUZGMENcdTRGNDZcdTU0MEVcdTdBRUZcdTRFMERcdTRGOURcdThENTZcdTVCODNcdUZGMUFcclxuICAvLyBcdTc2RjRcdTYzQTVcdThDMDNcdTRFNUZcdTYyNjdcdTg4NENcdUZGMENhdWRpdCBcdTkxQ0NcdTcxNjdcdTY4MzdcdTc1NTlcdTc1RDVcdUZGMDlcclxuICByb3V0ZVByZWZpeCgnL2ZlZWQnLCBhc3luYyAoY2hhdElkLCByZXEpID0+IHtcclxuICAgIGNvbnN0IG1ldGhvZCA9IChyZXEubWV0aG9kID8/ICdHRVQnKS50b1VwcGVyQ2FzZSgpXHJcbiAgICBpZiAobWV0aG9kID09PSAnREVMRVRFJykgcmV0dXJuIHsgb2s6IHRydWUsIC4uLihhd2FpdCBydW50aW1lLnJlbW92ZUNoYXQoY2hhdElkLCAnYXBpJykpIH1cclxuICAgIGlmIChtZXRob2QgPT09ICdHRVQnKSByZXR1cm4geyBvazogdHJ1ZSwgY2hhdElkLCBtZXNzYWdlczogcnVudGltZS5mZWVkLnJlYWQoY2hhdElkLCB7IGxpbWl0OiBtZXNzYWdlTGltaXQocmVxKSB9KSB9XHJcbiAgICByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6ICdcdThCRjdcdTc1MjggR0VUIFx1OEJGQlx1NTNENiAvIERFTEVURSBcdTZFMDVcdTk2NjRcdTRGMUFcdThCRERcdTY1NzBcdTYzNkUnIH1cclxuICB9KVxyXG59XHJcbiIsICIvLyBMdW1hIFx1MDBCNyBtb2NrLXFxIFx1NzY4NFx1NEUxNlx1NzU0Q1x1NUI5QVx1NEU0OVx1NEUwRVx1NkQ4OFx1NjA2Rlx1NTE4NVx1NUI1OFx1NjAwMVx1RkYwOGhvc3QgXHU0RkE3XHVGRjBDXHU0RTBEXHU4NDNEXHU3NkQ4XHUzMDAxXHU5MUNEXHU1NDJGXHU1MzczXHU5MUNEXHU3RjZFXHVGRjA5XHUzMDAyXG4vL1xuLy8gXHU3NkVFXHU3Njg0XHVGRjFBXHU1NzI4XHU5NzYyXHU2NzdGXHU0RTBBXHU2M0QwXHU0RjlCXHU0RTAwXHU0RTJBXHUzMDBDYWdlbnQgXHU4QzAzXHU4QkQ1XHUzMDBEXHU3NTI4XHU3Njg0XHU2QTIxXHU2MkRGIFFRXHUyMDE0XHUyMDE0XHU0RTBEXHU4RkRFIFNub3dMdW1hXHUzMDAxXHU0RTBEXHU1MTk5IHFxLW1zZy1zdG9yZVx1RkYwQ1xuLy8gXHU0RjQ2XHU0RUE3XHU1MUZBXHU3Njg0XHU2RDg4XHU2MDZGXHU1RjYyXHU3MkI2XHU0RTBFXHU3NzFGXHU1QjlFIGZlZWQgXHU1QjhDXHU1MTY4XHU0RTAwXHU4MUY0XHVGRjA4RmVlZFJlY29yZFx1RkYwOVx1RkYwQ2FnZW50LWxvb3AgXHU1QzA2XHU2NzY1XHU3NkY0XHU2M0E1XHU2RDg4XHU4RDM5XHUzMDAyXG4vL1xuLy8gXHU0RTE2XHU3NTRDXHU4QkJFXHU1QjlBXHVGRjA4NSBcdTRFMkFcdTRGMUFcdThCRERcdUZGMENcdTg5ODZcdTc2RDZcdThERUZcdTc1MzFcdTc3RTlcdTk2MzVcdTc2ODRcdTUxNjhcdTkwRThcdThERUZcdTVGODRcdUZGMDlcdUZGMUFcbi8vICAgMS4gcHJpdmF0ZToxMDAwMCBcdTRFM0JcdTRFQkFcdTc5QzFcdTgwNEEgICAgICAgICAgICBcdTIwMTRcdTIwMTQgbWFzdGVyIFx1NUZDNVx1NUI5QVx1NTUyNFx1OTE5Mlx1OERFRlx1NUY4NFxuLy8gICAyLiBwcml2YXRlOjIwMDAxIFx1NTQwQ1x1NUI2NkEgXHU3OUMxXHU4MDRBICAgICAgICAgIFx1MjAxNFx1MjAxNCBcdTRFRDZcdTRFQkFcdTc5QzFcdTgwNEFcbi8vICAgMy4gcHJpdmF0ZToyMDAwMiBcdTU0MENcdTRFOEJCIFx1NzlDMVx1ODA0QSAgICAgICAgICBcdTIwMTRcdTIwMTQgXHU0RUQ2XHU0RUJBXHU3OUMxXHU4MDRBXG4vLyAgIDQuIGdyb3VwOjMwMDAxIFx1NTkyN1x1ODBBNVx1OUM3Q1x1NkQ0Qlx1OEJENVx1N0ZBNFx1RkYwOFx1NEUzQlx1NEVCQVx1NTcyOFx1RkYwOSBcdTIwMTRcdTIwMTQgXHU3RkE0XHU4MDRBICsgbWFzdGVyIFx1NTcyOFx1NTczQVx1RkYwOFx1NTQwRFx1NUI1N1x1NEUwRSBTMSBcdTRGOEJcdTVCNTBcdTRFMDBcdTgxRjRcdUZGMENcdTRFMERcdTU0MkJcdTMwMENcdTZENEJcdThCRDVcdTdGQTRcdTMwMERcdTUxNjhcdTU0MERcdUZGMDlcbi8vICAgNS4gZ3JvdXA6MzAwMDIgXHU2NDc4XHU5QzdDXHU3RkE0XHVGRjA4XHU0RTNCXHU0RUJBXHU0RTBEXHU1NzI4XHVGRjA5ICAgIFx1MjAxNFx1MjAxNCBcdTdGQTRcdTgwNEEgKyBtYXN0ZXIgXHU0RTBEXHU1NzI4XHU1NzNBXG5cbmltcG9ydCB7IHJlYWRGaWxlU3luYyB9IGZyb20gJ25vZGU6ZnMnXG5pbXBvcnQgeyBleGlzdHNTeW5jLCB3cml0ZUpzb24gfSBmcm9tICcuLi9jb3JlL3N0b3JlLmpzJ1xuaW1wb3J0IHR5cGUgeyBGZWVkUmVjb3JkIH0gZnJvbSAnLi4vcXEtbXNnLXN0b3JlL2luZGV4LmpzJ1xuXG4vKiogXHU0RTAwXHU0RTJBXHU1M0MyXHU0RTBFXHU4MDA1XHU3Njg0XHU4RDQ0XHU2NTk5XHUzMDAyICovXG5leHBvcnQgaW50ZXJmYWNlIEFjdG9yIHtcbiAgLyoqIFFRIFx1NTNGN1x1MzAwMiAqL1xuICB1aW46IHN0cmluZ1xuICAvKiogXHU2NjM1XHU3OUYwXHUzMDAyICovXG4gIG5pY2s6IHN0cmluZ1xufVxuXG4vKiogXHU0RTAwXHU0RTJBXHU0RjFBXHU4QkREXHU3Njg0XHU5NzU5XHU2MDAxXHU1QjlBXHU0RTQ5XHUzMDAyICovXG5leHBvcnQgaW50ZXJmYWNlIENoYXREZWYge1xuICAvKiogXHU0RjFBXHU4QkREIGlkXHVGRjFBJ2dyb3VwOjEyMycgfCAncHJpdmF0ZTo3ODknXHUzMDAyICovXG4gIGNoYXRJZDogc3RyaW5nXG4gIC8qKiBcdTRGMUFcdThCRERcdTdDN0JcdTU3OEJcdTMwMDIgKi9cbiAga2luZDogJ2dyb3VwJyB8ICdwcml2YXRlJ1xuICAvKiogXHU2NjNFXHU3OTNBXHU1NDBEXHVGRjFBXHU3RkE0XHU1NDBEIC8gXHU3OUMxXHU4MDRBXHU1QkY5XHU2NUI5XHU3Njg0XHU2NjM1XHU3OUYwXHUzMDAyICovXG4gIG5hbWU6IHN0cmluZ1xuICAvKiogXHU0RjFBXHU4QkREXHU5MUNDXHU3Njg0XHU0RUJBXHU3QzdCXHU1M0MyXHU0RTBFXHU4MDA1XHVGRjA4dWluIFx1NTIxN1x1ODg2OFx1RkYwOVx1RkYxQlx1NjczQVx1NTY2OFx1NEVCQVx1NEUwRFx1N0I5N1x1NTcyOFx1NTE4NVx1MzAwMlx1NzlDMVx1ODA0QSA9IFx1NUJGOVx1NjVCOVx1NEUwMFx1NEVCQVx1RkYwQ1x1N0ZBNFx1ODA0QSA9IFx1N0ZBNFx1NjIxMFx1NTQ1OFx1MzAwMiAqL1xuICBhY3RvcnM6IHN0cmluZ1tdXG59XG5cbi8qKiBcdTY3M0FcdTU2NjhcdTRFQkFcdTgxRUFcdTVERjFcdTMwMDIgKi9cbmV4cG9ydCBjb25zdCBCT1Q6IEFjdG9yID0geyB1aW46ICc4ODg4OCcsIG5pY2s6ICdMdW1hJyB9XG4vKiogbWFzdGVyXHVGRjFBXHU0RTNCXHU0RUJBXHU3OUMxXHU4MDRBXHU2MDUyXHU1M0VGXHU1M0QxXHVGRjBDXHU3RkE0XHU4MDRBXHU5MUNDXHU1M0VBXHU1NzI4IGFjdG9ycyBcdTU0MkJcdTRFRDZcdTY1RjZcdTU3MjhcdTU3M0FcdTMwMDIgKi9cbmV4cG9ydCBjb25zdCBNQVNURVI6IEFjdG9yID0geyB1aW46ICcxMDAwMCcsIG5pY2s6ICdcdTRFM0JcdTRFQkEnIH1cblxuLyoqIFx1NTE2OFx1OTBFOFx1NEVCQVx1N0M3Qlx1NTNDMlx1NEUwRVx1ODAwNVx1RkYxQVx1OTc2Mlx1Njc3Rlx1NEUwQVx1NTNFRlx1NjI2RVx1NkYxNFx1NzY4NFx1NTNEMVx1OTAwMVx1ODAwNVx1NUMzMVx1NEVDRVx1OEZEOVx1NEUyQVx1ODg2OFx1OTFDQ1x1Njc2NVx1MzAwMiAqL1xuZXhwb3J0IGNvbnN0IEFDVE9SUzogUmVjb3JkPHN0cmluZywgQWN0b3I+ID0ge1xuICBtYXN0ZXI6IE1BU1RFUixcbiAgdG9uZ3h1ZUE6IHsgdWluOiAnMjAwMDEnLCBuaWNrOiAnXHU1NDBDXHU1QjY2QScgfSxcbiAgdG9uZ3NoaUI6IHsgdWluOiAnMjAwMDInLCBuaWNrOiAnXHU1NDBDXHU0RThCQicgfSxcbiAgbHVyZW5DOiB7IHVpbjogJzMwMDAzJywgbmljazogJ1x1OERFRlx1NEVCQUMnIH0sXG59XG5cbi8qKiBcdTUxNjhcdTkwRThcdTRGMUFcdThCRERcdTVCOUFcdTRFNDlcdUZGMUFcdTk4N0FcdTVFOEZcdTVDMzFcdTY2MkZcdTk3NjJcdTY3N0ZcdTRFMEFcdTc2ODRcdTVDNTVcdTc5M0FcdTk4N0FcdTVFOEZcdTMwMDIgKi9cbmV4cG9ydCBjb25zdCBDSEFUUzogQ2hhdERlZltdID0gW1xuICB7IGNoYXRJZDogJ3ByaXZhdGU6MTAwMDAnLCBraW5kOiAncHJpdmF0ZScsIG5hbWU6ICdcdTRFM0JcdTRFQkFcdTc5QzFcdTgwNEEnLCBhY3RvcnM6IFsnMTAwMDAnXSB9LFxuICB7IGNoYXRJZDogJ3ByaXZhdGU6MjAwMDEnLCBraW5kOiAncHJpdmF0ZScsIG5hbWU6ICdcdTU0MENcdTVCNjZBXHU3OUMxXHU4MDRBJywgYWN0b3JzOiBbJzIwMDAxJ10gfSxcbiAgeyBjaGF0SWQ6ICdwcml2YXRlOjIwMDAyJywga2luZDogJ3ByaXZhdGUnLCBuYW1lOiAnXHU1NDBDXHU0RThCQlx1NzlDMVx1ODA0QScsIGFjdG9yczogWycyMDAwMiddIH0sXG4gIHsgY2hhdElkOiAnZ3JvdXA6MzAwMDEnLCBraW5kOiAnZ3JvdXAnLCBuYW1lOiAnXHU1OTI3XHU4MEE1XHU5QzdDXHU2RDRCXHU4QkQ1XHU3RkE0JywgYWN0b3JzOiBbJzEwMDAwJywgJzIwMDAxJywgJzIwMDAyJ10gfSxcbiAgeyBjaGF0SWQ6ICdncm91cDozMDAwMicsIGtpbmQ6ICdncm91cCcsIG5hbWU6ICdcdTY0NzhcdTlDN0NcdTdGQTRcdUZGMDhcdTRFM0JcdTRFQkFcdTRFMERcdTU3MjhcdUZGMDknLCBhY3RvcnM6IFsnMjAwMDEnLCAnMzAwMDMnXSB9LFxuXVxuXG4vKipcbiAqIFx1NjMwOSB1aW4gXHU2MjdFXHU1M0MyXHU0RTBFXHU4MDA1XHU4RDQ0XHU2NTk5XHUzMDAyXG4gKiBAcGFyYW0gdWluIFFRIFx1NTNGN1x1MzAwMlxuICogQHJldHVybnMgXHU1M0MyXHU0RTBFXHU4MDA1XHVGRjFCXHU0RTBEXHU1NzI4XHU0RTE2XHU3NTRDXHU5MUNDXHVGRjA4XHU1NDJCXHU2NzNBXHU1NjY4XHU0RUJBXHVGRjA5XHU4RkQ0XHU1NkRFIG51bGxcdTMwMDJcbiAqL1xuZXhwb3J0IGZ1bmN0aW9uIGFjdG9yQnlVaW4odWluOiBzdHJpbmcpOiBBY3RvciB8IG51bGwge1xuICBpZiAodWluID09PSBCT1QudWluKSByZXR1cm4gQk9UXG4gIGZvciAoY29uc3QgYWN0b3Igb2YgT2JqZWN0LnZhbHVlcyhBQ1RPUlMpKSB7XG4gICAgaWYgKGFjdG9yLnVpbiA9PT0gdWluKSByZXR1cm4gYWN0b3JcbiAgfVxuICByZXR1cm4gbnVsbFxufVxuXG4vKipcbiAqIFx1NjMwOVx1NEYxQVx1OEJERCBpZCBcdTYyN0VcdTRGMUFcdThCRERcdTVCOUFcdTRFNDlcdTMwMDJcbiAqIEBwYXJhbSBjaGF0SWQgXHU0RjFBXHU4QkREIGlkXHUzMDAyXG4gKiBAcmV0dXJucyBcdTRGMUFcdThCRERcdTVCOUFcdTRFNDlcdUZGMUJcdTRFMERcdTVCNThcdTU3MjhcdThGRDRcdTU2REUgbnVsbFx1MzAwMlxuICovXG5leHBvcnQgZnVuY3Rpb24gY2hhdEJ5SWQoY2hhdElkOiBzdHJpbmcpOiBDaGF0RGVmIHwgbnVsbCB7XG4gIHJldHVybiBDSEFUUy5maW5kKChjaGF0KSA9PiBjaGF0LmNoYXRJZCA9PT0gY2hhdElkKSA/PyBudWxsXG59XG5cbi8qKlxuICogXHU2N0QwXHU0RTJBIHVpbiBcdTY2MkZcdTRFMERcdTY2MkZcdThGRDlcdTRFMkFcdTRGMUFcdThCRERcdTc2ODRcdTU0MDhcdTZDRDVcdTUzRDFcdTkwMDFcdTgwMDVcdUZGMDhcdTdGQTRcdTYyMTBcdTU0NTggLyBcdTc5QzFcdTgwNEFcdTVCRjlcdTY1QjkgLyBcdTY3M0FcdTU2NjhcdTRFQkFcdUZGMDlcdTMwMDJcbiAqIEBwYXJhbSBjaGF0IFx1NEYxQVx1OEJERFx1NUI5QVx1NEU0OVx1MzAwMlxuICogQHBhcmFtIHVpbiBcdTUzRDFcdTkwMDFcdTgwMDUgUVEgXHU1M0Y3XHUzMDAyXG4gKiBAcmV0dXJucyBcdTY2MkZcdTU0MjZcdTU0MDhcdTZDRDVcdTMwMDJcbiAqL1xuZXhwb3J0IGZ1bmN0aW9uIGNhblNlbmQoY2hhdDogQ2hhdERlZiwgdWluOiBzdHJpbmcpOiBib29sZWFuIHtcbiAgcmV0dXJuIHVpbiA9PT0gQk9ULnVpbiB8fCBjaGF0LmFjdG9ycy5pbmNsdWRlcyh1aW4pXG59XG5cbi8qKiBcdTZEODhcdTYwNkZcdTUxODVcdTVCNThcdTYwMDFcdUZGMUFhcHBlbmQgLyByZWFkIC8gcmVzZXRcdUZGMENcdTUxNjhcdTkwRThcdTU0MENcdTZCNjVcdTMwMDFcdTY1RTAgSU9cdTMwMDIgKi9cbmV4cG9ydCBpbnRlcmZhY2UgTW9ja1N0YXRlIHtcbiAgLyoqIFx1NUY4MFx1NjdEMFx1NEYxQVx1OEJERFx1OEZGRFx1NTJBMFx1NEUwMFx1Njc2MVx1NkQ4OFx1NjA2Rlx1RkYxQlx1NEYxQVx1OEJERFx1NjIxNlx1NTNEMVx1OTAwMVx1ODAwNVx1NEUwRFx1NTQwOFx1NkNENVx1NjVGNlx1OEZENFx1NTZERSBudWxsXHUzMDAyICovXG4gIGFwcGVuZChjaGF0SWQ6IHN0cmluZywgdWluOiBzdHJpbmcsIHRleHQ6IHN0cmluZyk6IEZlZWRSZWNvcmQgfCBudWxsXG4gIC8qKiBcdThCRkJcdTY3RDBcdTRGMUFcdThCRERcdTY3MDBcdThGRDFcdTc2ODRcdTZEODhcdTYwNkZcdUZGMDhcdTYzMDlcdTY1RjZcdTk1RjRcdTUzNDdcdTVFOEZcdThGRDRcdTU2REVcdTY3MDBcdTU0MEUgbGltaXQgXHU2NzYxXHVGRjA5XHVGRjFCXHU0RjFBXHU4QkREXHU0RTBEXHU1QjU4XHU1NzI4XHU4RkQ0XHU1NkRFIG51bGxcdTMwMDIgKi9cbiAgcmVhZChjaGF0SWQ6IHN0cmluZywgbGltaXQ/OiBudW1iZXIpOiBGZWVkUmVjb3JkW10gfCBudWxsXG4gIC8qKiBcdTZFMDVcdTdBN0FcdTUxNjhcdTkwRThcdTZEODhcdTYwNkZcdUZGMDhcdTkxQ0RcdTdGNkVcdTRFMTZcdTc1NENcdTc1MjhcdUZGMDlcdTMwMDIgKi9cbiAgcmVzZXQoKTogdm9pZFxufVxuXG4vKipcbiAqIFx1NUVGQVx1NEUwMFx1NEUyQVx1NkQ4OFx1NjA2Rlx1NTE4NVx1NUI1OFx1NjAwMVx1MzAwMlxuICogQHBhcmFtIG5vdyBcdTUzRDZcdTVGNTNcdTUyNERcdTY1RjZcdTUyM0JcdUZGMDhtc1x1RkYwOVx1RkYxQlx1NkQ0Qlx1OEJENVx1NkNFOFx1NTE2NVx1NTA0N1x1NjVGNlx1OTQ5Rlx1NzUyOFx1RkYwQ1x1OUVEOFx1OEJBNCBEYXRlLm5vd1x1MzAwMlxuICogQHJldHVybnMgXHU1MTg1XHU1QjU4XHU2MDAxXHU1QkY5XHU4QzYxXHUzMDAyXG4gKi9cbmV4cG9ydCBmdW5jdGlvbiBjcmVhdGVNb2NrU3RhdGUobm93OiAoKSA9PiBudW1iZXIgPSBEYXRlLm5vdywgZmlsZT86IHN0cmluZyk6IE1vY2tTdGF0ZSB7XG4gIC8qKiBcdTZCQ0ZcdTRGMUFcdThCRERcdTc2ODRcdTZEODhcdTYwNkZcdTUyMTdcdTg4NjhcdUZGMUJrZXkgXHU2NjJGIGNoYXRJZFx1MzAwMiAqL1xuICBjb25zdCBtZXNzYWdlcyA9IG5ldyBNYXA8c3RyaW5nLCBGZWVkUmVjb3JkW10+KClcbiAgLyoqIFx1NTE2OFx1NUM0MFx1OTAxMlx1NTg5RVx1NzY4NFx1NkQ4OFx1NjA2Rlx1NUU4Rlx1NTNGN1x1RkYwQ21pZCBcdTRFMEUgc2VxIFx1OTBGRFx1NEVDRVx1NUI4M1x1Njc2NVx1MzAwMiAqL1xuICBsZXQgY291bnRlciA9IDBcbiAgaWYgKGZpbGUgJiYgZXhpc3RzU3luYyhmaWxlKSkge1xuICAgIGNvbnN0IHNhdmVkID0gSlNPTi5wYXJzZShyZWFkRmlsZVN5bmMoZmlsZSwgJ3V0ZjgnKSlcbiAgICBjb3VudGVyID0gc2F2ZWQuY291bnRlclxuICAgIGZvciAoY29uc3QgW2NoYXRJZCwgcmVjb3Jkc10gb2Ygc2F2ZWQubWVzc2FnZXMpIG1lc3NhZ2VzLnNldChjaGF0SWQsIHJlY29yZHMpXG4gIH1cbiAgZnVuY3Rpb24gc2F2ZSgpOiB2b2lkIHtcbiAgICBpZiAoZmlsZSkgd3JpdGVKc29uKGZpbGUsIHsgY291bnRlciwgbWVzc2FnZXM6IFsuLi5tZXNzYWdlc10gfSlcbiAgfVxuXG4gIC8qKlxuICAgKiBcdTc4NkVcdTRGRERcdTY3RDBcdTRGMUFcdThCRERcdTc2ODRcdTZEODhcdTYwNkZcdTUyMTdcdTg4NjhcdTVCNThcdTU3MjhcdTMwMDJcbiAgICogQHBhcmFtIGNoYXRJZCBcdTRGMUFcdThCREQgaWRcdTMwMDJcbiAgICogQHJldHVybnMgXHU2RDg4XHU2MDZGXHU1MjE3XHU4ODY4XHVGRjFCXHU0RjFBXHU4QkREXHU0RTBEXHU1QjU4XHU1NzI4XHU4RkQ0XHU1NkRFIG51bGxcdTMwMDJcbiAgICovXG4gIGZ1bmN0aW9uIGJ1Y2tldE9mKGNoYXRJZDogc3RyaW5nKTogRmVlZFJlY29yZFtdIHwgbnVsbCB7XG4gICAgY29uc3QgY2hhdCA9IGNoYXRCeUlkKGNoYXRJZClcbiAgICBpZiAoIWNoYXQpIHJldHVybiBudWxsXG4gICAgbGV0IGJ1Y2tldCA9IG1lc3NhZ2VzLmdldChjaGF0SWQpXG4gICAgaWYgKCFidWNrZXQpIHtcbiAgICAgIGJ1Y2tldCA9IFtdXG4gICAgICBtZXNzYWdlcy5zZXQoY2hhdElkLCBidWNrZXQpXG4gICAgfVxuICAgIHJldHVybiBidWNrZXRcbiAgfVxuXG4gIHJldHVybiB7XG4gICAgYXBwZW5kKGNoYXRJZCwgdWluLCB0ZXh0KSB7XG4gICAgICBjb25zdCBjaGF0ID0gY2hhdEJ5SWQoY2hhdElkKVxuICAgICAgaWYgKCFjaGF0IHx8ICFjYW5TZW5kKGNoYXQsIHVpbikpIHJldHVybiBudWxsXG4gICAgICBjb25zdCBhY3RvciA9IGFjdG9yQnlVaW4odWluKVxuICAgICAgaWYgKCFhY3RvcikgcmV0dXJuIG51bGxcbiAgICAgIGNvdW50ZXIgKz0gMVxuICAgICAgY29uc3QgcmVjOiBGZWVkUmVjb3JkID0ge1xuICAgICAgICB2OiAxLFxuICAgICAgICBjaGF0SWQsXG4gICAgICAgIGtpbmQ6IGNoYXQua2luZCxcbiAgICAgICAgbWlkOiBgbW9jay0ke2NvdW50ZXJ9YCxcbiAgICAgICAgc2VxOiBjb3VudGVyLFxuICAgICAgICBhdDogbm93KCksXG4gICAgICAgIHVpZDogYWN0b3IudWluLFxuICAgICAgICBuaWNrOiBhY3Rvci5uaWNrLFxuICAgICAgICByb2xlOiBjaGF0LmtpbmQgPT09ICdncm91cCcgPyAnbWVtYmVyJyA6ICcnLFxuICAgICAgICB0ZXh0LFxuICAgICAgICBzZWdzOiB0ZXh0ID09PSAnJyA/IFtdIDogWyd0ZXh0J10sXG4gICAgICAgIC8vIFx1NEUwRVx1NzcxRlx1NUI5RVx1N0Y1MVx1NTE3M1x1NzY4NFx1NUY1Mlx1NEUwMFx1NTMxNlx1NTNFM1x1NUY4NFx1NUJGOVx1OUY1MFx1RkYxQVx1NkQ4OFx1NjA2Rlx1NEVFNSBAXHU2NzNBXHU1NjY4XHU0RUJBIFx1NUYwMFx1NTkzNFx1NjI0RFx1N0I5NyBAIFx1NEU4Nlx1NjczQVx1NTY2OFx1NEVCQVxuICAgICAgICBhdEJvdDogL15cXHMqQEx1bWFcXGIvLnRlc3QodGV4dCksXG4gICAgICAgIHJlcGx5VG86IG51bGwsXG4gICAgICAgIHJlY2FsbGVkOiBmYWxzZSxcbiAgICAgICAgc3JjOiAnbGl2ZScsXG4gICAgICAgIGJmOiBudWxsLFxuICAgICAgfVxuICAgICAgY29uc3QgYnVja2V0ID0gYnVja2V0T2YoY2hhdElkKVxuICAgICAgaWYgKCFidWNrZXQpIHJldHVybiBudWxsXG4gICAgICBidWNrZXQucHVzaChyZWMpXG4gICAgICBzYXZlKClcbiAgICAgIHJldHVybiByZWNcbiAgICB9LFxuICAgIHJlYWQoY2hhdElkLCBsaW1pdCA9IDIwMCkge1xuICAgICAgY29uc3QgYnVja2V0ID0gbWVzc2FnZXMuZ2V0KGNoYXRJZClcbiAgICAgIGlmIChidWNrZXQgPT09IHVuZGVmaW5lZCkgcmV0dXJuIGNoYXRCeUlkKGNoYXRJZCkgPyBbXSA6IG51bGxcbiAgICAgIHJldHVybiBsaW1pdCA+PSBidWNrZXQubGVuZ3RoID8gWy4uLmJ1Y2tldF0gOiBidWNrZXQuc2xpY2UoYnVja2V0Lmxlbmd0aCAtIGxpbWl0KVxuICAgIH0sXG4gICAgcmVzZXQoKSB7XG4gICAgICBtZXNzYWdlcy5jbGVhcigpXG4gICAgICBzYXZlKClcbiAgICB9LFxuICB9XG59XG4iLCAiLy8gTHVtYSBcdTAwQjcgbW9jay1xcSBcdTc2ODQgSFRUUCBcdTVDNDJcdUZGMUFcdTYyOEEgL2x1bWEvYXBpL21vY2svKiBcdTYzMDJcdTUyMzBcdTVCQkZcdTRFM0Igd2ViU2VydmVyIFx1NEUwQVx1MzAwMlxyXG4vL1xyXG4vLyBcdTUzRUFcdTUwNUFcdTMwMENIVFRQIFx1OEJFRFx1NEU0OVx1MzAwRFx1MjAxNFx1MjAxNFx1OEJGQlx1OEJGN1x1NkM0Mlx1NEY1M1x1MzAwMVx1NjJGQyBKU09OIFx1NTRDRFx1NUU5NFx1MzAwMVx1NTMwNVx1NUYwMlx1NUUzOFx1RkYxQlx1NEUxQVx1NTJBMVx1OTBGRFx1NTcyOCBNb2NrUVEgXHU0RTBBXHUzMDAyXHJcbi8vIFx1OTc2Mlx1Njc3Rlx1MzAwQ2FnZW50IFx1OEMwM1x1OEJENVx1MzAwRFx1OTg3NVx1NTNFQVx1OEJBNFx1OEZEOVx1OTFDQ1x1NzY4NFx1NTZEQlx1NEUyQVx1NjNBNVx1NTNFM1x1RkYxQVxyXG4vLyAgIEdFVCAgL21vY2svY2hhdHMgICAgICAgIFx1NEYxQVx1OEJERFx1NTIxN1x1ODg2OFx1RkYwOFx1NTQyQlx1NTNFRlx1NjI2RVx1NkYxNFx1NzY4NFx1NTNEMVx1OTAwMVx1ODAwNVx1NEUwRVx1NjcwMFx1OEZEMVx1NEUwMFx1Njc2MVx1NkQ4OFx1NjA2Rlx1RkYwOVxyXG4vLyAgIEdFVCAgL21vY2svZmVlZC86Y2hhdElkIFx1NjdEMFx1NEUyQVx1NEYxQVx1OEJERFx1NjcwMFx1OEZEMVx1NzY4NFx1NkQ4OFx1NjA2RlxyXG4vLyAgIFBPU1QgL21vY2svc2VuZCAgICAgICAgIFx1NEVFNVx1NjdEMFx1NEUyQVx1NEVCQVx1N0M3Qlx1OEVBQlx1NEVGRFx1NTNEMVx1NkQ4OFx1NjA2Rlx1RkYwOGFnZW50IFx1NjNBNVx1NTE2NVx1NzBCOVx1RkYxQVx1ODQzRFx1NUU5M1x1NTQwRVx1NEYxQVx1NTZERVx1OEMwMyBhZ2VudFx1RkYwOVxyXG4vLyAgIFBPU1QgL21vY2svcmVzZXQgICAgICAgIFx1NkUwNVx1N0E3QVx1NTE2OFx1OTBFOFx1NkQ4OFx1NjA2RlxyXG5cclxuaW1wb3J0IHR5cGUgeyBEaXNwb3NhYmxlLCBIdHRwUmVxdWVzdCwgSHR0cFJlc3BvbnNlLCBXZWJTZXJ2ZXJTZXJ2aWNlIH0gZnJvbSAnLi4vdHlwZXMvaG9zdC1jb250ZXh0LmpzJ1xyXG5pbXBvcnQgeyByZWRhY3QgfSBmcm9tICcuLi9jb3JlL3JlZGFjdC5qcydcclxuaW1wb3J0IHR5cGUgeyBNb2NrUVEgfSBmcm9tICcuL2luZGV4LmpzJ1xyXG5cclxuLyoqIFx1NkNFOFx1NTE4QyBtb2NrIFx1OERFRlx1NzUzMVx1OTcwMFx1ODk4MVx1NzY4NFx1NEY5RFx1OEQ1Nlx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIFJlZ2lzdGVyTW9ja1JvdXRlc09wdGlvbnMge1xyXG4gIC8qKiBcdTVCQkZcdTRFM0JcdTYzRDBcdTRGOUJcdTc2ODRcdTk3NjJcdTY3N0YgSFRUUCBcdTY3MERcdTUyQTFcdTMwMDIgKi9cclxuICB3ZWJTZXJ2ZXI6IFdlYlNlcnZlclNlcnZpY2VcclxuICAvKiogXHU1QkJGXHU0RTNCXHU3NTFGXHU1NDdEXHU1NDY4XHU2NzFGXHU2Q0U4XHU1MThDXHU1NjY4XHVGRjA4Y3R4LmVmZmVjdFx1RkYwOVx1RkYwQ1x1NzUyOFx1Njc2NVx1NTcyOFx1NjNEMlx1NEVGNlx1NTM3OFx1OEY3RFx1NjVGNlx1NjQ1OFx1NjM4OVx1OERFRlx1NzUzMVx1MzAwMiAqL1xyXG4gIGVmZmVjdChpbnN0YWxsOiAoKSA9PiBEaXNwb3NhYmxlIHwgdm9pZCwgbGFiZWw/OiBzdHJpbmcpOiB2b2lkXHJcbiAgLyoqIFx1NjNBNVx1NTNFM1x1NTI0RFx1N0YwMFx1RkYwQ1x1NEY4Qlx1NTk4MiAvbHVtYS9hcGlcdTMwMDIgKi9cclxuICBwcmVmaXg6IHN0cmluZ1xyXG4gIC8qKiBtb2NrLXFxIFx1OEZEMFx1ODg0Q1x1NjVGNlx1MzAwMiAqL1xyXG4gIG1vY2s6IE1vY2tRUVxyXG59XHJcblxyXG4vKipcclxuICogXHU2Q0U4XHU1MThDXHU1MTY4XHU5MEU4IG1vY2sgXHU4QzAzXHU4QkQ1XHU2M0E1XHU1M0UzXHUzMDAyXHJcbiAqIEBwYXJhbSBvcHRpb25zIFx1ODlDMSBSZWdpc3Rlck1vY2tSb3V0ZXNPcHRpb25zXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NjVFMFx1RkYwOFx1OERFRlx1NzUzMVx1OTY4Rlx1NjNEMlx1NEVGNlx1NzUxRlx1NTQ3RFx1NTQ2OFx1NjcxRlx1ODFFQVx1NTJBOFx1NkNFOFx1OTUwMFx1RkYwOVx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIHJlZ2lzdGVyTW9ja1JvdXRlcyhvcHRpb25zOiBSZWdpc3Rlck1vY2tSb3V0ZXNPcHRpb25zKTogdm9pZCB7XHJcbiAgY29uc3QgeyB3ZWJTZXJ2ZXIsIGVmZmVjdCwgcHJlZml4LCBtb2NrIH0gPSBvcHRpb25zXHJcblxyXG4gIC8qKlxyXG4gICAqIFx1OEZENFx1NTZERSBKU09OIFx1NTRDRFx1NUU5NFx1MzAwMlxyXG4gICAqIEBwYXJhbSByZXMgXHU1NENEXHU1RTk0XHU1QkY5XHU4QzYxXHUzMDAyXHJcbiAgICogQHBhcmFtIGNvZGUgSFRUUCBcdTcyQjZcdTYwMDFcdTc4MDFcdTMwMDJcclxuICAgKiBAcGFyYW0gYm9keSBcdTU0Q0RcdTVFOTRcdTRGNTNcdUZGMDhcdTgxRUFcdTUyQTggSlNPTiBcdTVFOEZcdTUyMTdcdTUzMTZcdUZGMDlcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBzZW5kKHJlczogSHR0cFJlc3BvbnNlLCBjb2RlOiBudW1iZXIsIGJvZHk6IHVua25vd24pOiB2b2lkIHtcclxuICAgIHRyeSB7XHJcbiAgICAgIHJlcy5zdGF0dXNDb2RlID0gY29kZVxyXG4gICAgICByZXMuc2V0SGVhZGVyPy4oJ2NvbnRlbnQtdHlwZScsICdhcHBsaWNhdGlvbi9qc29uOyBjaGFyc2V0PXV0Zi04JylcclxuICAgICAgcmVzLnNldEhlYWRlcj8uKCdjYWNoZS1jb250cm9sJywgJ25vLXN0b3JlJylcclxuICAgICAgcmVzLmVuZD8uKEpTT04uc3RyaW5naWZ5KGJvZHkpKVxyXG4gICAgfSBjYXRjaCB7XHJcbiAgICAgIC8vIFx1OEZERVx1NjNBNVx1NURGMlx1N0VDRlx1NjVBRFx1NEU4Nlx1RkYwQ1x1NTE5OVx1NEUwRFx1OEZEQlx1NTNCQlx1NUMzMVx1N0I5N1x1NEU4NlxyXG4gICAgfVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU4QkZCXHU1QjhDXHU2NTc0XHU0RTJBXHU4QkY3XHU2QzQyXHU0RjUzXHU1RTc2XHU4OUUzXHU2NzkwXHU2MjEwIEpTT05cdUZGMUJcdTg5RTNcdTY3OTBcdTU5MzFcdThEMjVcdTdFRDlcdTdBN0FcdTVCRjlcdThDNjFcdTMwMDJcclxuICAgKiBAcGFyYW0gcmVxIFx1OEJGN1x1NkM0Mlx1NUJGOVx1OEM2MVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1ODlFM1x1Njc5MFx1N0VEM1x1Njc5Q1x1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIHJlYWRCb2R5KHJlcTogSHR0cFJlcXVlc3QpOiBQcm9taXNlPFJlY29yZDxzdHJpbmcsIHVua25vd24+PiB7XHJcbiAgICBsZXQgdGV4dCA9ICcnXHJcbiAgICB0cnkge1xyXG4gICAgICBmb3IgYXdhaXQgKGNvbnN0IGNodW5rIG9mIHJlcSkgdGV4dCArPSB0eXBlb2YgY2h1bmsgPT09ICdzdHJpbmcnID8gY2h1bmsgOiBCdWZmZXIuZnJvbShjaHVuaykudG9TdHJpbmcoJ3V0ZjgnKVxyXG4gICAgfSBjYXRjaCB7XHJcbiAgICAgIHJldHVybiB7fVxyXG4gICAgfVxyXG4gICAgdHJ5IHtcclxuICAgICAgY29uc3QgcGFyc2VkID0gSlNPTi5wYXJzZSh0ZXh0IHx8ICd7fScpIGFzIHVua25vd25cclxuICAgICAgcmV0dXJuIHBhcnNlZCAmJiB0eXBlb2YgcGFyc2VkID09PSAnb2JqZWN0JyA/IChwYXJzZWQgYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj4pIDoge31cclxuICAgIH0gY2F0Y2gge1xyXG4gICAgICByZXR1cm4ge31cclxuICAgIH1cclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NjI2N1x1ODg0Q1x1NTkwNFx1NzQwNlx1NTFGRFx1NjU3MFx1NUU3Nlx1NjI4QVx1N0VEM1x1Njc5Q1x1NTE5OVx1NjIxMCBKU09OXHVGRjFCXHU1RjAyXHU1RTM4XHU0RTVGXHU1MzA1XHU2MjEwIDIwMCArIG9rOmZhbHNlXHVGRjA4XHU5NzYyXHU2NzdGXHU3RURGXHU0RTAwXHU1OTA0XHU3NDA2XHVGRjA5XHUzMDAyXHJcbiAgICogQHBhcmFtIHJlcyBcdTU0Q0RcdTVFOTRcdTVCRjlcdThDNjFcdTMwMDJcclxuICAgKiBAcGFyYW0gaGFuZGxlciBcdTU5MDRcdTc0MDZcdTUxRkRcdTY1NzBcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICAgKi9cclxuICBhc3luYyBmdW5jdGlvbiBhbnN3ZXIocmVzOiBIdHRwUmVzcG9uc2UsIGhhbmRsZXI6ICgpID0+IHVua25vd24gfCBQcm9taXNlPHVua25vd24+KTogUHJvbWlzZTx2b2lkPiB7XHJcbiAgICB0cnkge1xyXG4gICAgICBjb25zdCByZXN1bHQgPSBhd2FpdCBoYW5kbGVyKClcclxuICAgICAgaWYgKHJlc3VsdCAhPT0gdW5kZWZpbmVkKSBzZW5kKHJlcywgMjAwLCByZXN1bHQpXHJcbiAgICB9IGNhdGNoIChlcnJvcikge1xyXG4gICAgICBzZW5kKHJlcywgMjAwLCB7IG9rOiBmYWxzZSwgbWVzc2FnZTogcmVkYWN0KChlcnJvciBhcyBFcnJvcik/Lm1lc3NhZ2UgPz8gU3RyaW5nKGVycm9yKSkgfSlcclxuICAgIH1cclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NkNFOFx1NTE4Q1x1NEUwMFx1Njc2MVx1N0NCRVx1Nzg2RVx1OERFRlx1NUY4NFx1NzY4NFx1NjNBNVx1NTNFM1x1RkYwQ1x1NjNEMlx1NEVGNlx1NTM3OFx1OEY3RFx1NjVGNlx1ODFFQVx1NTJBOFx1NjQ1OFx1NjM4OVx1MzAwMlxyXG4gICAqIEBwYXJhbSBwYXRoIFx1NzZGOFx1NUJGOSBwcmVmaXggXHU3Njg0XHU4REVGXHU1Rjg0XHUzMDAyXHJcbiAgICogQHBhcmFtIGhhbmRsZXIgXHU1OTA0XHU3NDA2XHU1MUZEXHU2NTcwXHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gcm91dGUocGF0aDogc3RyaW5nLCBoYW5kbGVyOiAocmVxOiBIdHRwUmVxdWVzdCkgPT4gdW5rbm93biB8IFByb21pc2U8dW5rbm93bj4pOiB2b2lkIHtcclxuICAgIGVmZmVjdChcclxuICAgICAgKCkgPT5cclxuICAgICAgICB3ZWJTZXJ2ZXIucmVnaXN0ZXIoe1xyXG4gICAgICAgICAga2luZDogJ2V4YWN0JyxcclxuICAgICAgICAgIHBhdGg6IHByZWZpeCArIHBhdGgsXHJcbiAgICAgICAgICBoYW5kbGVyOiAocmVxLCByZXMpID0+IHtcclxuICAgICAgICAgICAgdm9pZCBhbnN3ZXIocmVzLCAoKSA9PiBoYW5kbGVyKHJlcSkpXHJcbiAgICAgICAgICB9LFxyXG4gICAgICAgIH0pLFxyXG4gICAgICBgbHVtYTogbW9jayBcdThERUZcdTc1MzEgJHtwYXRofWAsXHJcbiAgICApXHJcbiAgfVxyXG5cclxuICAvLyAtLS0tLS0tLS0tIFx1NEYxQVx1OEJERFx1NTIxN1x1ODg2OCAtLS0tLS0tLS0tXHJcblxyXG4gIHJvdXRlKCcvbW9jay9jaGF0cycsICgpID0+ICh7IG9rOiB0cnVlLCBjaGF0czogbW9jay52aWV3cygpIH0pKVxyXG5cclxuICAvLyAtLS0tLS0tLS0tIFx1NjdEMFx1NEUyQVx1NEYxQVx1OEJERFx1NzY4NFx1NkQ4OFx1NjA2RiAtLS0tLS0tLS0tXHJcbiAgLy8gd2ViU2VydmVyIFx1NTNFQVx1OEJBNCBleGFjdCAvIHByZWZpeCBcdTRFMjRcdTc5Q0RcdTUzMzlcdTkxNERcdUZGMENcdTYzMDlcdTUyNERcdTdGMDBcdTZDRThcdTUxOENcdTU0MEVcdTgxRUFcdTVERjFcdTRFQ0UgVVJMIFx1NUMzRVx1NkJCNVx1NTNENlx1NEYxQVx1OEJERCBpZFx1MzAwMlxyXG4gIGNvbnN0IGZlZWRCYXNlID0gcHJlZml4ICsgJy9tb2NrL2ZlZWQnXHJcbiAgZWZmZWN0KFxyXG4gICAgKCkgPT5cclxuICAgICAgd2ViU2VydmVyLnJlZ2lzdGVyKHtcclxuICAgICAgICBraW5kOiAncHJlZml4JyxcclxuICAgICAgICBwYXRoOiBmZWVkQmFzZSxcclxuICAgICAgICBoYW5kbGVyOiAocmVxLCByZXMpID0+IHtcclxuICAgICAgICAgIHZvaWQgYW5zd2VyKHJlcywgKCkgPT4ge1xyXG4gICAgICAgICAgICBjb25zdCBwYXRoID0gKHJlcS51cmwgPz8gJy8nKS5zcGxpdCgnPycpWzBdID8/ICcnXHJcbiAgICAgICAgICAgIGlmICghcGF0aC5zdGFydHNXaXRoKGAke2ZlZWRCYXNlfS9gKSkgcmV0dXJuIHsgb2s6IGZhbHNlLCBtZXNzYWdlOiAnXHU3RjNBXHU1QzExXHU0RjFBXHU4QkREIGlkJyB9XHJcbiAgICAgICAgICAgIGNvbnN0IGNoYXRJZCA9IGRlY29kZVVSSUNvbXBvbmVudChwYXRoLnNsaWNlKGAke2ZlZWRCYXNlfS9gLmxlbmd0aCkpXHJcbiAgICAgICAgICAgIGlmIChjaGF0SWQgPT09ICcnKSByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6ICdcdTdGM0FcdTVDMTFcdTRGMUFcdThCREQgaWQnIH1cclxuICAgICAgICAgICAgY29uc3QgbWVzc2FnZXMgPSBtb2NrLnByb3ZpZGVyLnJlYWRNZXNzYWdlcyhjaGF0SWQpXHJcbiAgICAgICAgICAgIC8vIHJlYWRNZXNzYWdlcyBcdTVCRjlcdTRFMERcdTVCNThcdTU3MjhcdTc2ODRcdTRGMUFcdThCRERcdTdFRDlcdTdBN0FcdTY1NzBcdTdFQzRcdUZGMUJcdTc1Mjggdmlld3MgXHU1MzNBXHU1MjA2XHU0RTAwXHU0RTBCXHU2NkY0XHU1M0NCXHU1OTdEXHJcbiAgICAgICAgICAgIGNvbnN0IGtub3duID0gbW9jay52aWV3cygpLnNvbWUoKHZpZXcpID0+IHZpZXcuY2hhdElkID09PSBjaGF0SWQpXHJcbiAgICAgICAgICAgIGlmICgha25vd24pIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogYFx1NEYxQVx1OEJERFx1NEUwRFx1NUI1OFx1NTcyOFx1RkYxQSR7Y2hhdElkfWAgfVxyXG4gICAgICAgICAgICByZXR1cm4geyBvazogdHJ1ZSwgY2hhdElkLCBtZXNzYWdlcyB9XHJcbiAgICAgICAgICB9KVxyXG4gICAgICAgIH0sXHJcbiAgICAgIH0pLFxyXG4gICAgJ2x1bWE6IG1vY2sgXHU4REVGXHU3NTMxIC9tb2NrL2ZlZWQvOmNoYXRJZCcsXHJcbiAgKVxyXG5cclxuICAvLyAtLS0tLS0tLS0tIFx1NEVFNVx1NjdEMFx1NEUyQVx1NEVCQVx1N0M3Qlx1OEVBQlx1NEVGRFx1NTNEMVx1NkQ4OFx1NjA2RiAtLS0tLS0tLS0tXHJcblxyXG4gIHJvdXRlKCcvbW9jay9zZW5kJywgYXN5bmMgKHJlcSkgPT4ge1xyXG4gICAgaWYgKChyZXEubWV0aG9kID8/ICdQT1NUJykudG9VcHBlckNhc2UoKSAhPT0gJ1BPU1QnKSByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6ICdcdThCRjdcdTc1MjggUE9TVCBcdTUzRDFcdTkwMDFcdTZEODhcdTYwNkYnIH1cclxuICAgIGNvbnN0IGJvZHkgPSBhd2FpdCByZWFkQm9keShyZXEpXHJcbiAgICBjb25zdCBjaGF0SWQgPSB0eXBlb2YgYm9keS5jaGF0SWQgPT09ICdzdHJpbmcnID8gYm9keS5jaGF0SWQgOiAnJ1xyXG4gICAgY29uc3Qgc2VuZGVyVWluID0gdHlwZW9mIGJvZHkuc2VuZGVyVWluID09PSAnc3RyaW5nJyA/IGJvZHkuc2VuZGVyVWluIDogJydcclxuICAgIGNvbnN0IHRleHQgPSB0eXBlb2YgYm9keS50ZXh0ID09PSAnc3RyaW5nJyA/IGJvZHkudGV4dCA6ICcnXHJcbiAgICBpZiAoY2hhdElkID09PSAnJyB8fCBzZW5kZXJVaW4gPT09ICcnKSByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6ICdcdTdGM0FcdTVDMTFcdTRGMUFcdThCRERcdTYyMTZcdTUzRDFcdTkwMDFcdTgwMDUnIH1cclxuICAgIGNvbnN0IHJlYyA9IG1vY2suc2VuZChjaGF0SWQsIHNlbmRlclVpbiwgdGV4dClcclxuICAgIGlmICghcmVjKSByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6ICdcdTRGMUFcdThCRERcdTRFMERcdTVCNThcdTU3MjhcdUZGMENcdTYyMTZcdThCRTVcdThFQUJcdTRFRkRcdTRFMERcdTU3MjhcdThGRDlcdTRFMkFcdTRGMUFcdThCRERcdTkxQ0MnIH1cclxuICAgIHJldHVybiB7IG9rOiB0cnVlLCBtaWQ6IHJlYy5taWQgfVxyXG4gIH0pXHJcblxyXG4gIC8vIC0tLS0tLS0tLS0gXHU5MUNEXHU3RjZFXHU2QTIxXHU2MkRGIC0tLS0tLS0tLS1cclxuXHJcbiAgcm91dGUoJy9tb2NrL3Jlc2V0JywgKHJlcSkgPT4ge1xyXG4gICAgaWYgKChyZXEubWV0aG9kID8/ICdQT1NUJykudG9VcHBlckNhc2UoKSAhPT0gJ1BPU1QnKSByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6ICdcdThCRjdcdTc1MjggUE9TVCBcdTkxQ0RcdTdGNkVcdTZBMjFcdTYyREYnIH1cclxuICAgIG1vY2sucmVzZXQoKVxyXG4gICAgcmV0dXJuIHsgb2s6IHRydWUgfVxyXG4gIH0pXHJcbn1cclxuIiwgIi8vIEx1bWEgXHUwMEI3IG1vY2stcXEgXHU1NTJGXHU0RTAwXHU1QkY5XHU1OTE2XHU1MTY1XHU1M0UzXHVGRjFBXHU1MTg1XHU1QjU4XHU2MDAxXHU2QTIxXHU2MkRGIFFRXHVGRjBDXHU0RjlCXHUzMDBDYWdlbnQgXHU4QzAzXHU4QkQ1XHUzMDBEXHU5NzYyXHU2NzdGXHU3MkVDXHU3QUNCXHU4REQxXHU5MDFBIGFnZW50XHUzMDAyXG4vL1xuLy8gXHU0RTBEXHU4RkRFIFNub3dMdW1hXHUzMDAxXHU0RTBEXHU1MTk5IHFxLW1zZy1zdG9yZSBcdTc2ODQgZmVlZFx1RkYwQ1x1OTFDRFx1NTQyRlx1NTM3M1x1OTFDRFx1N0Y2RVx1RkYxQlxuLy8gXHU0RUE3XHU1MUZBXHU3Njg0XHU2RDg4XHU2MDZGXHU1RjYyXHU3MkI2XHU0RTBFXHU3NzFGXHU1QjlFIGZlZWQgXHU4QkIwXHU1RjU1XHVGRjA4RmVlZFJlY29yZFx1RkYwOVx1NUI4Q1x1NTE2OFx1NEUwMFx1ODFGNFx1MzAwMlxuLy8gYWdlbnQtbG9vcCBcdTc2ODRcdTYzQTVcdTUxNjVcdTcwQjlcdTY2MkYgc2V0QWdlbnRcdUZGMUFcdTk3NjJcdTY3N0ZcdTRFMEFcdTY3MDlcdTRFQkFcdTUzRDFcdTZEODhcdTYwNkYgXHUyMTkyIFx1OEZEOVx1OTFDQ1x1NTZERVx1OEMwMyBcdTIxOTIgXHU1QzA2XHU2NzY1XHU0RUE0XHU3RUQ5IHJvdXRlclx1MzAwMlxuLy8gXHU3NkVFXHU1RjU1XHU1OTE2XHU5MEU4XHVGRjA4aG9zdC50c1x1RkYwOVx1NTNFQVx1NTE0MVx1OEJCOFx1NEVDRVx1NjcyQ1x1NjU4N1x1NEVGNlx1NUJGQ1x1NTE2NVx1RkYwQ1x1NTE4NVx1OTBFOFx1NUI5RVx1NzNCMFx1NTNFRlx1ODFFQVx1NzUzMVx1OTFDRFx1Njc4NFx1MzAwMlxuXG5pbXBvcnQgdHlwZSB7IEZlZWRSZWNvcmQgfSBmcm9tICcuLi9xcS1tc2ctc3RvcmUvaW5kZXguanMnXG5pbXBvcnQgdHlwZSB7IENoYXRQcm92aWRlciwgQ29udGFjdCwgU2VuZFRhcmdldCB9IGZyb20gJy4uL3FxLWFnZW50LWxvb3AvcG9ydHMuanMnXG5pbXBvcnQgeyBCT1QsIENIQVRTLCBNQVNURVIsIGFjdG9yQnlVaW4sIGNoYXRCeUlkLCBjcmVhdGVNb2NrU3RhdGUgfSBmcm9tICcuL3N0YXRlLmpzJ1xuaW1wb3J0IHR5cGUgeyBBY3RvciwgTW9ja1N0YXRlIH0gZnJvbSAnLi9zdGF0ZS5qcydcblxuLy8gXHU3NkVFXHU1RjU1XHU1OTE2XHU5MEU4XHVGRjA4aG9zdC50c1x1RkYwOVx1NTNFQVx1NEVDRVx1OEZEOVx1OTFDQ1x1NUJGQ1x1NTE2NVx1RkYxQVx1OEZEMFx1ODg0Q1x1NjVGNlx1NURFNVx1NTM4MiArIEhUVFAgXHU4REVGXHU3NTMxXHU2Q0U4XHU1MThDXHUzMDAyXG5leHBvcnQgeyByZWdpc3Rlck1vY2tSb3V0ZXMgfSBmcm9tICcuL3JvdXRlcy5qcydcbmV4cG9ydCB0eXBlIHsgUmVnaXN0ZXJNb2NrUm91dGVzT3B0aW9ucyB9IGZyb20gJy4vcm91dGVzLmpzJ1xuXG4vKiogXHU5NzYyXHU2NzdGXHU0RTBBXHU0RTAwXHU0RTJBXHU0RjFBXHU4QkREXHU3Njg0XHU4OUM2XHU1NkZFXHVGRjFBXHU0RjFBXHU4QkREXHU4RDQ0XHU2NTk5ICsgXHU1M0VGXHU2MjZFXHU2RjE0XHU3Njg0XHU1M0QxXHU5MDAxXHU4MDA1ICsgXHU2RDg4XHU2MDZGXHU2OTgyXHU1MUI1XHUzMDAyICovXG5leHBvcnQgaW50ZXJmYWNlIE1vY2tDaGF0VmlldyB7XG4gIGNoYXRJZDogc3RyaW5nXG4gIGtpbmQ6ICdncm91cCcgfCAncHJpdmF0ZSdcbiAgbmFtZTogc3RyaW5nXG4gIC8qKiBtYXN0ZXIgXHU2NjJGXHU1NDI2XHU1NzI4XHU4RkQ5XHU0RTJBXHU0RjFBXHU4QkREXHU5MUNDXHUzMDAyICovXG4gIG93bmVySW46IGJvb2xlYW5cbiAgLyoqIFx1N0ZBNFx1NjIxMFx1NTQ1OFx1NjU3MFx1RkYwOFx1NTQyQlx1NjczQVx1NTY2OFx1NEVCQVx1RkYwOVx1RkYxQlx1NzlDMVx1ODA0QVx1NEUzQSAyXHVGRjA4XHU1QkY5XHU2NUI5ICsgXHU2NzNBXHU1NjY4XHU0RUJBXHVGRjA5XHUzMDAyICovXG4gIG1lbWJlckNvdW50OiBudW1iZXJcbiAgLyoqIFx1OTc2Mlx1Njc3Rlx1NEUwQVx1NTNFRlx1NjI2RVx1NkYxNFx1NzY4NFx1NTNEMVx1OTAwMVx1ODAwNVx1RkYwOFx1NEVCQVx1N0M3Qlx1NjIxMFx1NTQ1OFx1RkYxQlx1NEUzQlx1NEVCQVx1NzlDMVx1ODA0QVx1NUMzMVx1NjYyRlx1NEUzQlx1NEVCQVx1ODFFQVx1NURGMVx1RkYwOVx1MzAwMiAqL1xuICBzZW5kZXJzOiB7IHVpbjogc3RyaW5nOyBuaWNrOiBzdHJpbmcgfVtdXG4gIC8qKiBcdTVERjJcdTdEMkZcdTc5RUZcdTc2ODRcdTZEODhcdTYwNkZcdTY3NjFcdTY1NzBcdTMwMDIgKi9cbiAgY291bnQ6IG51bWJlclxuICAvKiogXHU2NzAwXHU4RkQxXHU0RTAwXHU2NzYxXHU2RDg4XHU2MDZGXHVGRjFCXHU0RjFBXHU4QkREXHU4RkQ4XHU2Q0ExXHU2RDg4XHU2MDZGXHU2NUY2XHU0RTNBIG51bGxcdTMwMDIgKi9cbiAgbGFzdDogeyBuaWNrOiBzdHJpbmc7IHRleHQ6IHN0cmluZzsgYXQ6IG51bWJlciB9IHwgbnVsbFxufVxuXG4vKiogbW9jay1xcSBcdThGRDBcdTg4NENcdTY1RjZcdUZGMUFcdThERUZcdTc1MzFcdTVDNDJcdUZGMDhtb2NrL3JvdXRlcy50c1x1RkYwOVx1NEUwRVx1NUMwNlx1Njc2NVx1NzY4NCBhZ2VudC1sb29wIFx1OTBGRFx1NTNFQVx1OEJBNFx1OEZEOVx1NEUwMFx1NEUyQVx1NUJGOVx1OEM2MVx1MzAwMiAqL1xuZXhwb3J0IGludGVyZmFjZSBNb2NrUVEge1xuICAvKiogQ2hhdFByb3ZpZGVyIFx1NUI5RVx1NzNCMFx1RkYxQWFnZW50LWxvb3AgXHU2MkZGXHU1MjMwXHU1QjgzXHU1QzMxXHU4MEZEXHU2MjhBIG1vY2sgXHU0RTE2XHU3NTRDXHU1RjUzXHU3NzFGIFFRIFx1NzUyOFx1MzAwMiAqL1xuICBwcm92aWRlcjogQ2hhdFByb3ZpZGVyXG4gIC8qKiBcdTUxNjhcdTkwRThcdTRGMUFcdThCRERcdTc2ODRcdTg5QzZcdTU2RkVcdUZGMDhcdTk3NjJcdTY3N0ZcdTVERTZcdTRGQTdcdTUyMTdcdTg4NjhcdUZGMDlcdTMwMDIgKi9cbiAgdmlld3MoKTogTW9ja0NoYXRWaWV3W11cbiAgLyoqIFx1NEVFNVx1NjdEMFx1NEUyQVx1NEVCQVx1N0M3Qlx1OEVBQlx1NEVGRFx1NTNEMVx1NkQ4OFx1NjA2Rlx1RkYwOFx1OTc2Mlx1Njc3Rlx1NTNEMVx1OTAwMVx1Njg0Nlx1NTE2NVx1NTNFM1x1RkYwOVx1RkYxQlx1OEZENFx1NTZERVx1ODQzRFx1NUU5M1x1NzY4NFx1NkQ4OFx1NjA2Rlx1RkYwQ1x1OTc1RVx1NkNENVx1OEZENFx1NTZERSBudWxsXHUzMDAyICovXG4gIHNlbmQoY2hhdElkOiBzdHJpbmcsIHNlbmRlclVpbjogc3RyaW5nLCB0ZXh0OiBzdHJpbmcpOiBGZWVkUmVjb3JkIHwgbnVsbFxuICAvKiogXHU2RTA1XHU3QTdBXHU1MTY4XHU5MEU4XHU2RDg4XHU2MDZGXHVGRjA4XHU5NzYyXHU2NzdGXHUzMDBDXHU5MUNEXHU3RjZFXHU2QTIxXHU2MkRGXHUzMDBEXHU2MzA5XHU5NEFFXHVGRjA5XHUzMDAyICovXG4gIHJlc2V0KCk6IHZvaWRcbiAgLyoqXG4gICAqIFx1OEJCRVx1N0Y2RSBhZ2VudCBcdTZEODhcdTYwNkZcdTU5MDRcdTc0MDZcdTU2NjhcdUZGMUFcdTRFQkFcdTdDN0JcdTZEODhcdTYwNkZcdTg0M0RcdTVFOTNcdTU0MEVcdTU2REVcdThDMDNcdTMwMDJcbiAgICogXHU3NzFGXHU1QjlFXHU3RjUxXHU1MTczXHU0RjFBXHU3ODZDXHU4RkM3XHU2RUU0XHU2NzNBXHU1NjY4XHU0RUJBXHU4MUVBXHU1M0QxXHU2RDg4XHU2MDZGXHVGRjBDXHU4RkQ5XHU5MUNDXHU0RkREXHU2MzAxXHU1NDBDXHU1M0UzXHU1Rjg0XHVGRjFBYm90IFx1NzY4NCBzZW5kTWVzc2FnZSBcdTRFMERcdTg5RTZcdTUzRDFcdTMwMDJcbiAgICovXG4gIHNldEFnZW50KGhhbmRsZXI6ICgocmVjOiBGZWVkUmVjb3JkKSA9PiB2b2lkKSB8IG51bGwpOiB2b2lkXG59XG5cbi8qKlxuICogXHU1RUZBXHU0RTAwXHU0RTJBXHU2QTIxXHU2MkRGIFFRIFx1OEZEMFx1ODg0Q1x1NjVGNlx1MzAwMlxuICogQHBhcmFtIG5vdyBcdTUzRDZcdTVGNTNcdTUyNERcdTY1RjZcdTUyM0JcdUZGMDhtc1x1RkYwOVx1RkYxQlx1NkQ0Qlx1OEJENVx1NkNFOFx1NTE2NVx1NTA0N1x1NjVGNlx1OTQ5Rlx1NzUyOFx1RkYwQ1x1OUVEOFx1OEJBNCBEYXRlLm5vd1x1MzAwMlxuICogQHJldHVybnMgXHU4RkQwXHU4ODRDXHU2NUY2XHU1QkY5XHU4QzYxXHUzMDAyXG4gKi9cbmV4cG9ydCBmdW5jdGlvbiBjcmVhdGVNb2NrUVEobm93OiAoKSA9PiBudW1iZXIgPSBEYXRlLm5vdywgc3RhdGVGaWxlPzogc3RyaW5nKTogTW9ja1FRIHtcbiAgY29uc3Qgc3RhdGU6IE1vY2tTdGF0ZSA9IGNyZWF0ZU1vY2tTdGF0ZShub3csIHN0YXRlRmlsZSlcbiAgLyoqIGFnZW50IFx1NkQ4OFx1NjA2Rlx1NTkwNFx1NzQwNlx1NTY2OFx1RkYwOHNldEFnZW50IFx1OEJCRVx1N0Y2RVx1RkYwOVx1RkYxQlx1OTc2Mlx1Njc3Rlx1NkQ4OFx1NjA2Rlx1ODQzRFx1NUU5M1x1NTQwRVx1NTZERVx1OEMwM1x1MzAwMiAqL1xuICBsZXQgYWdlbnQ6ICgocmVjOiBGZWVkUmVjb3JkKSA9PiB2b2lkKSB8IG51bGwgPSBudWxsXG4gIC8qKiBwcm92aWRlci5vbk1lc3NhZ2UgXHU3Njg0XHU4QkEyXHU5NjA1XHU4MDA1XHVGRjFCXHU0RTBFIGFnZW50IFx1NEUwMFx1NUU3Nlx1NTcyOFx1NEVCQVx1N0M3Qlx1NkQ4OFx1NjA2Rlx1ODQzRFx1NUU5M1x1NTQwRVx1NjUzNlx1NTIzMFx1NTZERVx1OEMwM1x1MzAwMiAqL1xuICBjb25zdCBzdWJzY3JpYmVycyA9IG5ldyBTZXQ8KHJlYzogRmVlZFJlY29yZCkgPT4gdm9pZD4oKVxuXG4gIC8qKlxuICAgKiBcdTkwMUFcdTc3RTVcdTUxNjhcdTkwRThcdThCQTJcdTk2MDVcdTgwMDVcdUZGMDhhZ2VudCArIG9uTWVzc2FnZSBcdTc2ODRcdThCQTJcdTk2MDVcdTgwMDVcdUZGMDlcdUZGMUJcdTUzRUFcdTVCRjlcdTRFQkFcdTdDN0JcdTZEODhcdTYwNkZcdThDMDNcdTc1MjhcdTMwMDJcbiAgICogQHBhcmFtIHJlYyBcdTUyMUFcdTg0M0RcdTVFOTNcdTc2ODRcdTZEODhcdTYwNkZcdTMwMDJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXG4gICAqL1xuICBmdW5jdGlvbiBlbWl0KHJlYzogRmVlZFJlY29yZCk6IHZvaWQge1xuICAgIGFnZW50Py4ocmVjKVxuICAgIGZvciAoY29uc3QgaGFuZGxlciBvZiBzdWJzY3JpYmVycykgaGFuZGxlcihyZWMpXG4gIH1cblxuICAvKipcbiAgICogXHU1RUZBXHU0RTAwXHU0RTJBXHU0RjFBXHU4QkREXHU3Njg0XHU4OUM2XHU1NkZFXHUzMDAyXG4gICAqIEBwYXJhbSBjaGF0SWQgXHU0RjFBXHU4QkREIGlkXHUzMDAyXG4gICAqIEBwYXJhbSBtZXNzYWdlcyBcdThCRTVcdTRGMUFcdThCRERcdTVGNTNcdTUyNERcdTZEODhcdTYwNkZcdTMwMDJcbiAgICogQHJldHVybnMgXHU4OUM2XHU1NkZFXHU1QkY5XHU4QzYxXHUzMDAyXG4gICAqL1xuICBmdW5jdGlvbiB2aWV3T2YoY2hhdElkOiBzdHJpbmcsIG1lc3NhZ2VzOiBGZWVkUmVjb3JkW10pOiBNb2NrQ2hhdFZpZXcge1xuICAgIGNvbnN0IGNoYXQgPSBjaGF0QnlJZChjaGF0SWQpXG4gICAgaWYgKCFjaGF0KSB0aHJvdyBuZXcgRXJyb3IoYFx1NEYxQVx1OEJERCBpZCBcdTRFMERcdTU0MDhcdTZDRDVcdUZGMUEke2NoYXRJZH1gKVxuICAgIGNvbnN0IHNlbmRlcnM6IHsgdWluOiBzdHJpbmc7IG5pY2s6IHN0cmluZyB9W10gPSBbXVxuICAgIGZvciAoY29uc3QgdWluIG9mIGNoYXQuYWN0b3JzKSB7XG4gICAgICBjb25zdCBhY3RvciA9IGFjdG9yQnlVaW4odWluKVxuICAgICAgaWYgKGFjdG9yKSBzZW5kZXJzLnB1c2goeyB1aW46IGFjdG9yLnVpbiwgbmljazogYWN0b3IubmljayB9KVxuICAgIH1cbiAgICBjb25zdCBsYXN0UmVjID0gbWVzc2FnZXMubGVuZ3RoID4gMCA/IG1lc3NhZ2VzW21lc3NhZ2VzLmxlbmd0aCAtIDFdIDogdW5kZWZpbmVkXG4gICAgcmV0dXJuIHtcbiAgICAgIGNoYXRJZCxcbiAgICAgIGtpbmQ6IGNoYXQua2luZCxcbiAgICAgIG5hbWU6IGNoYXQubmFtZSxcbiAgICAgIG93bmVySW46IGNoYXQuYWN0b3JzLmluY2x1ZGVzKE1BU1RFUi51aW4pLFxuICAgICAgbWVtYmVyQ291bnQ6IGNoYXQuYWN0b3JzLmxlbmd0aCArIDEsXG4gICAgICBzZW5kZXJzLFxuICAgICAgY291bnQ6IG1lc3NhZ2VzLmxlbmd0aCxcbiAgICAgIGxhc3Q6IGxhc3RSZWMgPyB7IG5pY2s6IGxhc3RSZWMubmljaywgdGV4dDogbGFzdFJlYy50ZXh0LCBhdDogbGFzdFJlYy5hdCB9IDogbnVsbCxcbiAgICB9XG4gIH1cblxuICAvKipcbiAgICogXHU1RUZBXHU0RTAwXHU0RTJBXHU0RjFBXHU4QkREXHU3Njg0IENvbnRhY3RcdUZGMDhwcm92aWRlciBcdTc2ODQgbGlzdENvbnRhY3RzIC8gbGlzdE1lbWJlcnMgXHU3NTI4XHVGRjA5XHUzMDAyXG4gICAqIEBwYXJhbSBjaGF0IFx1NEYxQVx1OEJERFx1NUI5QVx1NEU0OVx1MzAwMlxuICAgKiBAcmV0dXJucyBcdTgwNTRcdTdDRkJcdTRFQkFcdTYzQ0ZcdThGRjBcdTMwMDJcbiAgICovXG4gIGZ1bmN0aW9uIGNvbnRhY3RPZihjaGF0OiB7IGNoYXRJZDogc3RyaW5nOyBraW5kOiAnZ3JvdXAnIHwgJ3ByaXZhdGUnOyBuYW1lOiBzdHJpbmc7IGFjdG9yczogc3RyaW5nW10gfSk6IENvbnRhY3Qge1xuICAgIHJldHVybiB7XG4gICAgICBraW5kOiBjaGF0LmtpbmQsXG4gICAgICBjaGF0SWQ6IGNoYXQuY2hhdElkLFxuICAgICAgbmFtZTogY2hhdC5uYW1lLFxuICAgICAgdWluOiBjaGF0LmtpbmQgPT09ICdwcml2YXRlJyA/IChjaGF0LmFjdG9yc1swXSA/PyAnJykgOiBudWxsLFxuICAgICAgbWVtYmVyQ291bnQ6IGNoYXQua2luZCA9PT0gJ2dyb3VwJyA/IGNoYXQuYWN0b3JzLmxlbmd0aCArIDEgOiBudWxsLFxuICAgICAgb3duZXJJbjogY2hhdC5hY3RvcnMuaW5jbHVkZXMoTUFTVEVSLnVpbiksXG4gICAgfVxuICB9XG5cbiAgY29uc3QgcHJvdmlkZXI6IENoYXRQcm92aWRlciA9IHtcbiAgICBzZWxmVWluOiBCT1QudWluLFxuICAgIG93bmVyVWluOiBNQVNURVIudWluLFxuICAgIGFzeW5jIHNlbmRNZXNzYWdlKHRhcmdldDogU2VuZFRhcmdldCwgdGV4dDogc3RyaW5nKSB7XG4gICAgICAvLyBcdTY3M0FcdTU2NjhcdTRFQkFcdTg5QzZcdTg5RDJcdTUzRDFcdTZEODhcdTYwNkZcdUZGMUFcdTg0M0RcdTVFOTNcdTRGNDZcdTRFMERcdTg5RTZcdTUzRDEgYWdlbnRcdUZGMDhcdTRFMEVcdTc3MUZcdTVCOUVcdTdGNTFcdTUxNzNcdThGQzdcdTZFRTRcdTgxRUFcdTUzRDFcdTZEODhcdTYwNkZcdTU0MENcdTUzRTNcdTVGODRcdUZGMDlcbiAgICAgIGNvbnN0IHJlYyA9IHN0YXRlLmFwcGVuZCh0YXJnZXQuY2hhdElkLCBCT1QudWluLCB0ZXh0KVxuICAgICAgcmV0dXJuIHJlYyA/IHsgb2s6IHRydWUsIG1pZDogcmVjLm1pZCB9IDogeyBvazogZmFsc2UsIG1pZDogbnVsbCB9XG4gICAgfSxcbiAgICBvbk1lc3NhZ2UoaGFuZGxlcjogKHJlYzogRmVlZFJlY29yZCkgPT4gdm9pZCkge1xuICAgICAgc3Vic2NyaWJlcnMuYWRkKGhhbmRsZXIpXG4gICAgICByZXR1cm4gKCkgPT4ge1xuICAgICAgICBzdWJzY3JpYmVycy5kZWxldGUoaGFuZGxlcilcbiAgICAgIH1cbiAgICB9LFxuICAgIGxpc3RDb250YWN0cygpIHtcbiAgICAgIHJldHVybiBDSEFUUy5tYXAoKGNoYXQpID0+IGNvbnRhY3RPZihjaGF0KSlcbiAgICB9LFxuICAgIGxpc3RNZW1iZXJzKGNoYXRJZDogc3RyaW5nKSB7XG4gICAgICBjb25zdCBjaGF0ID0gY2hhdEJ5SWQoY2hhdElkKVxuICAgICAgaWYgKCFjaGF0IHx8IGNoYXQua2luZCAhPT0gJ2dyb3VwJykgcmV0dXJuIG51bGxcbiAgICAgIHJldHVybiBjaGF0LmFjdG9yc1xuICAgICAgICAubWFwKCh1aW4pID0+IGFjdG9yQnlVaW4odWluKSlcbiAgICAgICAgLmZpbHRlcigoYWN0b3IpOiBhY3RvciBpcyBBY3RvciA9PiBhY3RvciAhPT0gbnVsbClcbiAgICAgICAgLm1hcCgoYWN0b3IpID0+ICh7XG4gICAgICAgICAga2luZDogJ3ByaXZhdGUnIGFzIGNvbnN0LFxuICAgICAgICAgIGNoYXRJZDogYHByaXZhdGU6JHthY3Rvci51aW59YCxcbiAgICAgICAgICBuYW1lOiBhY3Rvci5uaWNrLFxuICAgICAgICAgIHVpbjogYWN0b3IudWluLFxuICAgICAgICAgIG1lbWJlckNvdW50OiBudWxsLFxuICAgICAgICAgIG93bmVySW46IGFjdG9yLnVpbiA9PT0gJzEwMDAwJyxcbiAgICAgICAgfSkpXG4gICAgfSxcbiAgICByZWFkTWVzc2FnZXMoY2hhdElkOiBzdHJpbmcsIGxpbWl0PzogbnVtYmVyKSB7XG4gICAgICByZXR1cm4gc3RhdGUucmVhZChjaGF0SWQsIGxpbWl0KSA/PyBbXVxuICAgIH0sXG4gIH1cblxuICByZXR1cm4ge1xuICAgIHByb3ZpZGVyLFxuICAgIHZpZXdzKCkge1xuICAgICAgcmV0dXJuIENIQVRTLm1hcCgoY2hhdCkgPT4gdmlld09mKGNoYXQuY2hhdElkLCBzdGF0ZS5yZWFkKGNoYXQuY2hhdElkKSA/PyBbXSkpXG4gICAgfSxcbiAgICBzZW5kKGNoYXRJZCwgc2VuZGVyVWluLCB0ZXh0KSB7XG4gICAgICBjb25zdCByZWMgPSBzdGF0ZS5hcHBlbmQoY2hhdElkLCBzZW5kZXJVaW4sIHRleHQpXG4gICAgICBpZiAocmVjKSBlbWl0KHJlYylcbiAgICAgIHJldHVybiByZWNcbiAgICB9LFxuICAgIHJlc2V0KCkge1xuICAgICAgc3RhdGUucmVzZXQoKVxuICAgIH0sXG4gICAgc2V0QWdlbnQoaGFuZGxlcikge1xuICAgICAgYWdlbnQgPSBoYW5kbGVyXG4gICAgfSxcbiAgfVxufVxuIiwgIi8vIEx1bWEgXHUwMEI3IE9uZUJvdCBcdTRFOEJcdTRFRjZcdTYzQTVcdTUxNjVcdUZGMDhcdTUyMDZcdTZCNjVcdTVCOUVcdTczQjBcdTY1QjlcdTY4NDhcdTdCMkMgMCBcdTZCNjVcdUZGMDlcdUZGMUFcdThGREUgU25vd0x1bWEgXHU3Njg0XHU2QjYzXHU1NDExIFdTXHVGRjBDXHU2NTM2XHU1MTY4XHU5MUNGXHU0RThCXHU0RUY2XHUzMDAyXHJcbi8vXHJcbi8vIFx1ODA0Q1x1OEQyM1x1NTIzQlx1NjEwRlx1NjUzNlx1N0E4NFx1RkYxQVxyXG4vLyAgIC0gXHU1M0VBXHU4RDFGXHU4RDIzXHUzMDBDXHU4RkRFXHU2M0E1IFx1MjE5MiBcdTY1MzZcdTRFOEJcdTRFRjYgXHUyMTkyIFx1NTZERVx1OEMwMyBvbkV2ZW50XHUzMDBEXHVGRjBDXHU0RTBEXHU4OUUzXHU2NzkwXHUzMDAxXHU0RTBEXHU4RkM3XHU2RUU0XHUzMDAxXHU0RTBEXHU4NDNEXHU3NkQ4XHVGRjA4XHU5MEEzXHU2NjJGIHFxLW1zZy1zdG9yZS9pbmdyZXNzLnRzIFx1NzY4NFx1NEU4Qlx1RkYwOVx1RkYxQlxyXG4vLyAgIC0gXHU2NUFEXHU3RUJGXHU4MUVBXHU1MkE4XHU5MUNEXHU4RkRFXHVGRjFBXHU2MzA3XHU2NTcwXHU5MDAwXHU5MDdGXHVGRjA4XHU5RUQ4XHU4QkE0IDVzIFx1OEQ3N1x1NkI2NVx1MzAwMTYwcyBcdTVDMDFcdTk4NzZcdUZGMDlcdUZGMENcdTZCQ0ZcdTZCMjFcdTVDMURcdThCRDVcdTkwRkRcdTczQjBcdThCRkIgZW5kcG9pbnRcdUZGMENcclxuLy8gICAgIFx1OTc2Mlx1Njc3Rlx1OTFDQ1x1NjUzOVx1NEU4NiBTbm93THVtYSBcdTc2RUVcdTVGNTUgLyBcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdUZGMENcdTRFMEJcdTRFMDBcdThGNkVcdTgxRUFcdTUyQThcdTc1MUZcdTY1NDhcdUZGMUJcclxuLy8gICAtIFx1MzAwQ1x1NjZGRVx1N0VDRlx1OEZERVx1NEUwQVx1OEZDNyBcdTIxOTIgXHU2Mzg5XHU3RUJGIFx1MjE5MiBcdTUxOERcdThGREVcdTRFMEFcdTMwMERcdTg5QzZcdTRFM0FcdTY1QURcdTdFQkZcdTdBOTdcdTUzRTNcdUZGMENcdTU2REVcdThDMDMgb25SZWNvbm5lY3QoeyBmcm9tLCB0byB9KVx1RkYwQ1xyXG4vLyAgICAgXHU3NTMxXHU4OEM1XHU5MTREXHU1QzQyXHU4QkIwXHU3RjNBXHU1M0UzXHU1RTc2XHU2MzkyIHJlY29ubmVjdCBcdTU2REVcdTg4NjVcdUZGMDhcdThGREVcdTYzQTVcdTVDNDJcdTgxRUFcdTVERjFcdTRFMERcdTc3RTVcdTkwNTMgZmVlZCBcdTRFMEVcdTU2REVcdTg4NjVcdUZGMDlcdUZGMUJcclxuLy8gICAtIFx1NzY3Qlx1NUY1NVx1NTNGN1x1NjgzOFx1NUJGOVx1RkYxQVx1NEU4Qlx1NEVGNiBzZWxmX2lkIFx1NEUwRVx1NjcxRlx1NjcxQlx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1NEUwRFx1N0IyNlx1NjVGNlx1NEUyMlx1NUYwM1x1OEJFNVx1NEU4Qlx1NEVGNlx1NUU3Nlx1NjVBRFx1NUYwMFx1RkYwQ1xyXG4vLyAgICAgXHU2MzA5XHU2NzAwXHU5NTdGXHU5MDAwXHU5MDdGXHU5MUNEXHU4QkQ1XHUyMDE0XHUyMDE0XHU0RTNCXHU0RUJBXHU2MzYyXHU1NkRFXHU2QjYzXHU3ODZFXHU3Njg0XHU3NjdCXHU1RjU1XHU1M0Y3XHU1NDBFXHU4MEZEXHU4MUVBXHU2MTA4XHVGRjFCXHJcbi8vICAgLSBvblJlYWR5IC8gb25SZWNvbm5lY3QgXHU5MEZEXHU0RUU1XHUzMDBDXHU3NjdCXHU1RjU1XHU1M0Y3XHU2ODM4XHU1QkY5XHU5MDFBXHU4RkM3XHUzMDBEXHU0RTNBXHU1MjREXHU2M0QwXHVGRjA4XHU5MTREXHU0RTg2IGV4cGVjdFVpbiBcdTY1RjZcdTRFRTVcdTdCMkNcdTRFMDBcdTY3NjFcclxuLy8gICAgIHNlbGZfaWQgXHU1QkY5XHU1Rjk3XHU0RTBBXHU3Njg0XHU0RThCXHU0RUY2XHU0RTNBXHU1MUM2XHVGRjA5XHVGRjFBXHU4RkRFXHU3Njg0XHU0RTBEXHU2NjJGXHU1MkE5XHU2MjRCXHU4MUVBXHU1REYxXHU3Njg0XHU1M0Y3XHVGRjBDXHU0RTBBXHU1QzQyXHU3RUREXHU0RTBEXHU2MzZFXHU2QjY0XHU2MkM5XHU1Mzg2XHU1M0YyXHVGRjA4XHU4ODRDXHU0RTNBXHU4ODY4IFMtMDFcdUZGMDlcdUZGMUJcclxuLy8gICAtIHRva2VuIFx1OEQ3MCBVUkwgXHU2N0U1XHU4QkUyXHU1M0MyXHU2NTcwIGFjY2Vzc190b2tlblx1RkYxQU5vZGUgXHU4MUVBXHU1RTI2XHU3Njg0IFdlYlNvY2tldCBcdTRFMERcdTY1MkZcdTYzMDFcdTgxRUFcdTVCOUFcdTRFNDlcdThCRjdcdTZDNDJcdTU5MzRcdUZGMENcclxuLy8gICAgIE9uZUJvdCB2MTEgXHU1MTQxXHU4QkI4XHU2N0U1XHU4QkUyXHU1M0MyXHU2NTcwXHU5Mjc0XHU2NzQzXHUzMDAyXHJcbi8vXHJcbi8vIFx1NkNBMVx1OTE0RCBXUyBcdTU3MzBcdTU3NDBcdTY1RjZcdTRFMERcdTY2MkZcdTk1MTlcdThCRUZcdUZGMUFcdThCQjBcdTRFMDBcdTY3NjFcdTU0NEFcdThCNjZcdTU0MEVcdTVCOUFcdTY3MUZcdTkxQ0RcdTYzQTJcdUZGMDhcdTc1MjhcdTYyMzdcdTY1MzlcdTU5N0QgU25vd0x1bWEgXHU5MTREXHU3RjZFXHU1MzczXHU4MUVBXHU1MkE4XHU2M0E1XHU0RTBBXHVGRjA5XHUzMDAyXHJcblxyXG5pbXBvcnQgdHlwZSB7IExvZ1NpbmsgfSBmcm9tICcuLi9jb3JlL2xvZ2dlci5qcydcclxuaW1wb3J0IHR5cGUgeyBPbmVib3RFdmVudCB9IGZyb20gJy4vdHlwZXMuanMnXHJcblxyXG4vKiogXHU2RDRGXHU4OUM4XHU1NjY4XHU1RjBGIFdlYlNvY2tldCBcdTc2ODRcdTY3MDBcdTVDMEZcdTVGNjJcdTYwMDFcdUZGMDhOb2RlIFx1MjI2NSAyMiBcdTgxRUFcdTVFMjZcdUZGMENcdThGRDlcdTkxQ0NcdTUzRUFcdTc1MjhcdTUyMzBcdThGRDlcdTUxRTBcdTRFMkFcdTYyMTBcdTU0NThcdUZGMDlcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBSYXdTb2NrZXQge1xyXG4gIGNsb3NlKGNvZGU/OiBudW1iZXIsIHJlYXNvbj86IHN0cmluZyk6IHZvaWRcclxuICBhZGRFdmVudExpc3RlbmVyKHR5cGU6IHN0cmluZywgbGlzdGVuZXI6IChldmVudDogeyBkYXRhPzogdW5rbm93biB9KSA9PiB2b2lkKTogdm9pZFxyXG59XHJcblxyXG4vKiogXHU5MDIwXHU0RTAwXHU2NzYxXHU4RkRFXHU2M0E1XHU3Njg0XHU1REU1XHU1MzgyXHVGRjFCXHU5RUQ4XHU4QkE0XHU3NTI4XHU1MTY4XHU1QzQwIFdlYlNvY2tldFx1RkYwQ1x1NkQ0Qlx1OEJENVx1NkNFOFx1NTE2NVx1NTA0N1x1NEVGNlx1MzAwMiAqL1xyXG5leHBvcnQgdHlwZSBTb2NrZXRGYWN0b3J5ID0gKHVybDogc3RyaW5nKSA9PiBSYXdTb2NrZXRcclxuXHJcbi8qKiBcdThGREVcdTYzQTVcdTc2RUVcdTY4MDdcdUZGMUFcdTRFQ0UgU25vd0x1bWEgXHU5MTREXHU3RjZFXHU4QkZCXHU1MUZBXHU2NzY1XHU3Njg0IFdTIFx1NTczMFx1NTc0MFx1NEUwRSB0b2tlblx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIEdhdGV3YXlUYXJnZXQge1xyXG4gIHdzVXJsOiBzdHJpbmdcclxuICB3c1Rva2VuOiBzdHJpbmdcclxufVxyXG5cclxuLyoqIFx1NjVBRFx1N0VCRlx1N0E5N1x1NTNFM1x1RkYxQVx1NEVDRVx1NjhDMFx1NkQ0Qlx1NTIzMFx1NjM4OVx1N0VCRlx1NTIzMFx1OTFDRFx1NjVCMFx1OEZERVx1NEUwQVx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIFJlY29ubmVjdEluZm8ge1xyXG4gIC8qKiBcdTY4QzBcdTZENEJcdTUyMzBcdTYzODlcdTdFQkZcdTc2ODRcdTY1RjZcdTUyM0JcdUZGMDhtc1x1RkYwOVx1MzAwMiAqL1xyXG4gIGZyb206IG51bWJlclxyXG4gIC8qKiBcdTkxQ0RcdTY1QjBcdThGREVcdTRFMEFcdTc2ODRcdTY1RjZcdTUyM0JcdUZGMDhtc1x1RkYwOVx1MzAwMiAqL1xyXG4gIHRvOiBudW1iZXJcclxufVxyXG5cclxuLyoqIFx1NTIxQlx1NUVGQVx1NEU4Qlx1NEVGNlx1NUJBMlx1NjIzN1x1N0FFRlx1OTcwMFx1ODk4MVx1NzY4NFx1NEY5RFx1OEQ1Nlx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIEV2ZW50Q2xpZW50T3B0aW9ucyB7XHJcbiAgLyoqIFx1NkJDRlx1NkIyMVx1NUMxRFx1OEJENVx1OTBGRFx1NzNCMFx1OEJGQlx1RkYwOFx1OTE0RFx1N0Y2RVx1NjUzOVx1NEU4Nlx1NEUwQlx1NEUwMFx1OEY2RVx1NzUxRlx1NjU0OFx1RkYwOVx1MzAwMiAqL1xyXG4gIGVuZHBvaW50OiAoKSA9PiBHYXRld2F5VGFyZ2V0XHJcbiAgLyoqIFx1NjUzNlx1NTIzMFx1NEUwMFx1NEUyQVx1NEU4Qlx1NEVGNlx1NUMzMVx1NTZERVx1OEMwM1x1RkYwOFx1NEUwRFx1ODlFM1x1Njc5MFx1MzAwMVx1NEUwRFx1OEZDN1x1NkVFNFx1MjAxNFx1MjAxNFx1OTBBM1x1NjYyRiBpbmdyZXNzIFx1NzY4NFx1NEU4Qlx1RkYwOVx1MzAwMiAqL1xyXG4gIG9uRXZlbnQ6IChldjogT25lYm90RXZlbnQpID0+IHZvaWRcclxuICAvKiogXHU2NzFGXHU2NzFCXHU3Njg0XHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHVGRjFBXHU0RThCXHU0RUY2IHNlbGZfaWQgXHU0RTBEXHU3QjI2XHU2NUY2XHU0RTIyXHU1RjAzXHU1RTc2XHU2NUFEXHU1RjAwXHVGRjFCXHU3QTdBXHU0RTMyXHU4ODY4XHU3OTNBXHU0RTBEXHU2ODM4XHU1QkY5XHUzMDAyICovXHJcbiAgZXhwZWN0VWluPzogc3RyaW5nXHJcbiAgLyoqIFx1N0IyQ1x1NEUwMFx1NkIyMVx1MzAwQ1x1OEZERVx1NjNBNVx1NUMzMVx1N0VFQVx1NEUxNFx1NzY3Qlx1NUY1NVx1NTNGN1x1NjgzOFx1NUJGOVx1OTAxQVx1OEZDN1x1MzAwRFx1NjVGNlx1NTZERVx1OEMwM1x1RkYwOFx1ODhDNVx1OTE0RFx1NUM0Mlx1NTcyOFx1OEZEOVx1OTFDQ1x1NjM5MiByZXN0YXJ0IFx1NTZERVx1ODg2NVx1RkYwOVx1MzAwMiAqL1xyXG4gIG9uUmVhZHk/OiAoKSA9PiB2b2lkXHJcbiAgLyoqIFx1NjZGRVx1N0VDRlx1NUMzMVx1N0VFQVx1OEZDN1x1MzAwMVx1NjM4OVx1N0VCRlx1NTQwRVx1NTE4RFx1OEZERVx1NEUwQVx1NEUxNFx1NjgzOFx1NUJGOVx1OTAxQVx1OEZDN1x1NjVGNlx1NTZERVx1OEMwM1x1RkYwOFx1ODhDNVx1OTE0RFx1NUM0Mlx1OEJCMFx1N0YzQVx1NTNFM1x1MzAwMVx1NjM5MiByZWNvbm5lY3QgXHU1NkRFXHU4ODY1XHVGRjA5XHUzMDAyICovXHJcbiAgb25SZWNvbm5lY3Q/OiAoaW5mbzogUmVjb25uZWN0SW5mbykgPT4gdm9pZFxyXG4gIC8qKiBcdTUzRDZcdTVGNTNcdTUyNERcdTY1RjZcdTUyM0JcdUZGMENcdTlFRDhcdThCQTQgRGF0ZS5ub3dcdUZGMUJcdTZENEJcdThCRDVcdTZDRThcdTUxNjVcdTUwNDdcdTY1RjZcdTk0OUZcdTMwMDIgKi9cclxuICBub3c/OiAoKSA9PiBudW1iZXJcclxuICAvKiogXHU5MDAwXHU5MDdGIC8gXHU2M0EyXHU2RDRCXHU3QjQ5XHU1Rjg1XHVGRjBDXHU5RUQ4XHU4QkE0IHNldFRpbWVvdXRcdUZGMUJcdTZENEJcdThCRDVcdTZDRThcdTUxNjVcdTUxNERcdTc3MUZcdTdCNDlcdTMwMDIgKi9cclxuICB3YWl0PzogKG1zOiBudW1iZXIpID0+IFByb21pc2U8dm9pZD5cclxuICAvKiogXHU5MUNEXHU4QkQ1XHU5MDAwXHU5MDdGXHU4RDc3XHU2QjY1XHU5NUY0XHU5Njk0XHVGRjA4bXNcdUZGMDlcdUZGMENcdTlFRDhcdThCQTQgNTAwMFx1MzAwMiAqL1xyXG4gIHJldHJ5QmFzZU1zPzogbnVtYmVyXHJcbiAgLyoqIFx1OTFDRFx1OEJENVx1OTAwMFx1OTA3Rlx1NUMwMVx1OTg3Nlx1RkYwOG1zXHVGRjA5XHVGRjBDXHU5RUQ4XHU4QkE0IDYwMDAwXHUzMDAyICovXHJcbiAgcmV0cnlNYXhNcz86IG51bWJlclxyXG4gIC8qKiBcdTZDQTFcdTkxNEQgV1MgXHU1NzMwXHU1NzQwXHU2NUY2XHU3Njg0XHU5MUNEXHU2M0EyXHU5NUY0XHU5Njk0XHVGRjA4bXNcdUZGMDlcdUZGMENcdTlFRDhcdThCQTQgMzAwMDBcdTMwMDIgKi9cclxuICBwcm9iZU1zPzogbnVtYmVyXHJcbiAgLyoqIFx1NUVGQVx1OEZERVx1OEQ4NVx1NjVGNlx1RkYwOG1zXHVGRjA5XHVGRjBDXHU5RUQ4XHU4QkE0IDEwMDAwXHUzMDAyICovXHJcbiAgY29ubmVjdFRpbWVvdXRNcz86IG51bWJlclxyXG4gIC8qKiBcdTkwMjBcdThGREVcdTYzQTVcdTc2ODRcdTVERTVcdTUzODJcdUZGMUJcdTRFMERcdTRGMjBcdTc1MjhcdTUxNjhcdTVDNDAgV2ViU29ja2V0XHVGRjA4XHU2Q0ExXHU2NzA5XHU1MTY4XHU1QzQwXHU1QkY5XHU4QzYxXHU2NUY2XHU1QkEyXHU2MjM3XHU3QUVGXHU0RTBEXHU1NDJGXHU1MkE4XHU1RTc2XHU1NDRBXHU4QjY2XHVGRjA5XHUzMDAyICovXHJcbiAgc29ja2V0PzogU29ja2V0RmFjdG9yeVxyXG4gIC8qKiBcdTY1RTVcdTVGRDdcdTUxRkFcdTUzRTNcdTMwMDIgKi9cclxuICBsb2c/OiBMb2dTaW5rXHJcbn1cclxuXHJcbi8qKiBcdTRFOEJcdTRFRjZcdTVCQTJcdTYyMzdcdTdBRUZcdTUxRkFcdTUzRTNcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBFdmVudENsaWVudCB7XHJcbiAgLyoqIFx1NUYwMFx1NTlDQlx1OEZERVx1NjNBNVx1NUZBQVx1NzNBRlx1RkYwOFx1NUU0Mlx1N0I0OVx1RkYxQVx1NURGMlx1NTQyRlx1NTJBOFx1NTE4RFx1OEMwM1x1NjYyRlx1N0E3QVx1NjRDRFx1NEY1Q1x1RkYwOVx1MzAwMiAqL1xyXG4gIHN0YXJ0KCk6IHZvaWRcclxuICAvKiogXHU1MDVDXHU2QjYyXHVGRjFBXHU2NUFEXHU1RjAwXHU1RjUzXHU1MjREXHU4RkRFXHU2M0E1XHU1RTc2XHU3QjQ5XHU1RkFBXHU3M0FGXHU3NzFGXHU2QjYzXHU5MDAwXHU1MUZBXHUzMDAyICovXHJcbiAgc3RvcCgpOiBQcm9taXNlPHZvaWQ+XHJcbiAgLyoqIFx1OEZEMFx1ODg0Q1x1NjVGNlx1NzJCNlx1NjAwMVx1NUZFQlx1NzE2N1x1MzAwMiAqL1xyXG4gIHN0YXRlKCk6IHsgY29ubmVjdGVkOiBib29sZWFuOyBhdHRlbXB0czogbnVtYmVyIH1cclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NzcxRlx1N0I0OVx1NUY4NVx1RkYxQVx1NzUxRlx1NEVBN1x1NzNBRlx1NTg4M1x1NzUyOFx1RkYwQ3VucmVmIFx1NEZERFx1OEJDMVx1NEUwRFx1NjJENlx1NEY0Rlx1NUJCRlx1NEUzQlx1OTAwMFx1NTFGQVx1MzAwMlxyXG4gKiBAcGFyYW0gbXMgXHU2QkVCXHU3OUQyXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NTIzMFx1NzBCOVx1NTQwRSByZXNvbHZlXHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiBkZWZhdWx0V2FpdChtczogbnVtYmVyKTogUHJvbWlzZTx2b2lkPiB7XHJcbiAgcmV0dXJuIG5ldyBQcm9taXNlPHZvaWQ+KChyZXNvbHZlKSA9PiB7XHJcbiAgICBjb25zdCB0aW1lciA9IHNldFRpbWVvdXQocmVzb2x2ZSwgbXMpXHJcbiAgICB0aW1lci51bnJlZj8uKClcclxuICB9KVxyXG59XHJcblxyXG4vKipcclxuICogXHU5RUQ4XHU4QkE0XHU4RkRFXHU2M0E1XHU1REU1XHU1MzgyXHVGRjFBXHU3NTI4IE5vZGUgXHU4MUVBXHU1RTI2XHU3Njg0XHU1MTY4XHU1QzQwIFdlYlNvY2tldFx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTVERTVcdTUzODJcdUZGMUJcdTZDQTFcdTY3MDlcdTUxNjhcdTVDNDBcdTVCRjlcdThDNjFcdUZGMDhOb2RlIDwgMjJcdUZGMDlcdTY1RjZcdThGRDRcdTU2REUgbnVsbFx1MzAwMlxyXG4gKi9cclxuZnVuY3Rpb24gZGVmYXVsdFNvY2tldEZhY3RvcnkoKTogU29ja2V0RmFjdG9yeSB8IG51bGwge1xyXG4gIGNvbnN0IGNhbmRpZGF0ZSA9IChnbG9iYWxUaGlzIGFzIHsgV2ViU29ja2V0PzogdW5rbm93biB9KS5XZWJTb2NrZXRcclxuICBpZiAodHlwZW9mIGNhbmRpZGF0ZSAhPT0gJ2Z1bmN0aW9uJykgcmV0dXJuIG51bGxcclxuICBjb25zdCBDdG9yID0gY2FuZGlkYXRlIGFzIG5ldyAodXJsOiBzdHJpbmcpID0+IFJhd1NvY2tldFxyXG4gIHJldHVybiAodXJsOiBzdHJpbmcpOiBSYXdTb2NrZXQgPT4gbmV3IEN0b3IodXJsKVxyXG59XHJcblxyXG4vKipcclxuICogXHU1M0Q2XHU1NzMwXHU1NzQwXHU5MUNDXHU3Njg0IGhvc3Q6cG9ydFx1RkYwOFx1NjVFNVx1NUZEN1x1OTFDQ1x1NTNFQVx1NTFGQVx1NzNCMFx1OEZEOVx1NEUyQVx1RkYwQ1x1NEUwRFx1NTFGQVx1NzNCMCB0b2tlblx1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gdXJsIFx1NUI4Q1x1NjU3NFx1NTczMFx1NTc0MFx1MzAwMlxyXG4gKiBAcmV0dXJucyBob3N0OnBvcnRcdUZGMUJcdTg5RTNcdTY3OTBcdTRFMERcdTUxRkFcdTY3NjVcdThGRDRcdTU2REVcdTUzOUZcdTY1ODdcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIGhvc3RPZih1cmw6IHN0cmluZyk6IHN0cmluZyB7XHJcbiAgdHJ5IHtcclxuICAgIHJldHVybiBuZXcgVVJMKHVybCkuaG9zdFxyXG4gIH0gY2F0Y2gge1xyXG4gICAgcmV0dXJuIHVybFxyXG4gIH1cclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NjI4QSB0b2tlbiBcdTYyRkNcdThGREJcdTU3MzBcdTU3NDBcdTY3RTVcdThCRTJcdTUzQzJcdTY1NzBcdUZGMDhXZWJTb2NrZXQgXHU2Q0ExXHU2Q0Q1XHU1RTI2XHU4MUVBXHU1QjlBXHU0RTQ5XHU4QkY3XHU2QzQyXHU1OTM0XHVGRjA5XHUzMDAyXHJcbiAqIEBwYXJhbSB3c1VybCBXUyBcdTU3MzBcdTU3NDBcdTMwMDJcclxuICogQHBhcmFtIHRva2VuIFx1OEJCRlx1OTVFRVx1NEVFNFx1NzI0Q1x1RkYxQlx1N0E3QVx1NEUzMlx1NEUwRFx1NjJGQ1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTYyRkNcdTU5N0RcdTc2ODRcdTU3MzBcdTU3NDBcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIHdpdGhUb2tlbih3c1VybDogc3RyaW5nLCB0b2tlbjogc3RyaW5nKTogc3RyaW5nIHtcclxuICBjb25zdCBjbGVhbiA9IHdzVXJsLnRyaW0oKVxyXG4gIGlmICh0b2tlbiA9PT0gJycpIHJldHVybiBjbGVhblxyXG4gIHJldHVybiBgJHtjbGVhbn0ke2NsZWFuLmluY2x1ZGVzKCc/JykgPyAnJicgOiAnPyd9YWNjZXNzX3Rva2VuPSR7ZW5jb2RlVVJJQ29tcG9uZW50KHRva2VuKX1gXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTUyMUJcdTVFRkEgT25lQm90IFx1NEU4Qlx1NEVGNlx1NUJBMlx1NjIzN1x1N0FFRlx1MzAwMlxyXG4gKiBAcGFyYW0gb3B0aW9ucyBcdTg5QzEgRXZlbnRDbGllbnRPcHRpb25zXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NEU4Qlx1NEVGNlx1NUJBMlx1NjIzN1x1N0FFRlx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIGNyZWF0ZUV2ZW50Q2xpZW50KG9wdGlvbnM6IEV2ZW50Q2xpZW50T3B0aW9ucyk6IEV2ZW50Q2xpZW50IHtcclxuICBjb25zdCBub3cgPSBvcHRpb25zLm5vdyA/PyBEYXRlLm5vd1xyXG4gIGNvbnN0IGxvZyA9IG9wdGlvbnMubG9nXHJcbiAgY29uc3QgcmV0cnlCYXNlTXMgPSBNYXRoLm1heCgwLCBvcHRpb25zLnJldHJ5QmFzZU1zID8/IDUwMDApXHJcbiAgY29uc3QgcmV0cnlNYXhNcyA9IE1hdGgubWF4KHJldHJ5QmFzZU1zLCBvcHRpb25zLnJldHJ5TWF4TXMgPz8gNjBfMDAwKVxyXG4gIGNvbnN0IHByb2JlTXMgPSBNYXRoLm1heCgxLCBvcHRpb25zLnByb2JlTXMgPz8gMzBfMDAwKVxyXG4gIGNvbnN0IGNvbm5lY3RUaW1lb3V0TXMgPSBNYXRoLm1heCgxLCBvcHRpb25zLmNvbm5lY3RUaW1lb3V0TXMgPz8gMTBfMDAwKVxyXG4gIGNvbnN0IHdhaXQgPSBvcHRpb25zLndhaXQgPz8gZGVmYXVsdFdhaXRcclxuICBjb25zdCBmYWN0b3J5OiBTb2NrZXRGYWN0b3J5IHwgbnVsbCA9IG9wdGlvbnMuc29ja2V0ID8/IGRlZmF1bHRTb2NrZXRGYWN0b3J5KClcclxuXHJcbiAgbGV0IHN0YXJ0ZWQgPSBmYWxzZVxyXG4gIGxldCBzdG9wcGVkID0gZmFsc2VcclxuICBsZXQgY29ubmVjdGVkID0gZmFsc2VcclxuICBsZXQgYXR0ZW1wdHMgPSAwXHJcbiAgLyoqIG9uUmVhZHkgXHU2NjJGXHU1NDI2XHU1REYyXHU4OUU2XHU1M0QxXHU4RkM3XHVGRjFBXHU4OUU2XHU1M0QxXHU4RkM3XHU0RTRCXHU1NDBFXHVGRjBDXHUzMDBDXHU2Mzg5XHU3RUJGXHUyMTkyXHU1MThEXHU4RkRFXHU0RTBBXHUzMDBEXHU2MjREXHU3Qjk3IG9uUmVjb25uZWN0XHVGRjA4XHU4MDBDXHU0RTBEXHU2NjJGXHU3QjJDXHU0RTAwXHU2QjIxXHU1QzMxXHU3RUVBXHVGRjA5XHUzMDAyICovXHJcbiAgbGV0IGV2ZXJSZWFkeSA9IGZhbHNlXHJcbiAgbGV0IHdhcm5lZE5vVXJsID0gZmFsc2VcclxuICAvKiogXHU1REYyXHU3RUNGXHU0RTNBXHU1NEVBXHU0RTJBXHU1NzMwXHU1NzQwXHU1NDRBXHU4RkM3XHUzMDBDXHU4RkRFXHU0RTBEXHU0RTBBXHUzMDBEXHVGRjFBXHU1NDBDXHU0RTAwXHU1NzMwXHU1NzQwXHU3Njg0XHU4RkRFXHU3RUVEXHU1OTMxXHU4RDI1XHU1M0VBXHU1NDRBXHU4QjY2XHU0RTAwXHU2QjIxXHVGRjBDXHU5MDdGXHU1MTREXHU5MDAwXHU5MDdGXHU1QzAxXHU5ODc2XHU1NDBFXHU2QkNGXHU1MjA2XHU5NDlGXHU1MjM3XHU0RTAwXHU2NzYxXHUzMDAyICovXHJcbiAgbGV0IHdhcm5lZEZhaWxIb3N0ID0gJydcclxuICBsZXQgY29uc2VjdXRpdmVGYWlscyA9IDBcclxuICBsZXQgbG9vcERvbmU6IFByb21pc2U8dm9pZD4gPSBQcm9taXNlLnJlc29sdmUoKVxyXG4gIC8qKiBcdTY4QzBcdTZENEJcdTUyMzBcdTYzODlcdTdFQkZcdTc2ODRcdTY1RjZcdTUyM0JcdUZGMUJudWxsIFx1ODg2OFx1NzkzQVx1NUY1M1x1NTI0RFx1NTcyOFx1N0VCRlx1NjIxNlx1NEVDRVx1NkNBMVx1OEZERVx1NEUwQVx1OEZDN1x1MzAwMiAqL1xyXG4gIGxldCBkaXNjb25uZWN0ZWRBdDogbnVtYmVyIHwgbnVsbCA9IG51bGxcclxuICAvKiogXHU1RjUzXHU1MjREXHU4RkRFXHU2M0E1XHVGRjFCXHU3NjdCXHU5NTE5XHU1M0Y3XHU2NUY2XHU4OTgxXHU0RUNFXHU2RDg4XHU2MDZGXHU1NkRFXHU4QzAzXHU5MUNDXHU2MjhBXHU1QjgzXHU1MTczXHU2Mzg5XHUzMDAyICovXHJcbiAgbGV0IGN1cnJlbnQ6IFJhd1NvY2tldCB8IG51bGwgPSBudWxsXHJcbiAgLyoqIHN0b3AgXHU2NUY2XHU2NTNFXHU4ODRDXHU2MjQwXHU2NzA5XHU1NzI4XHU3QjQ5XHU3Njg0XHU5MDAwXHU5MDdGIC8gXHU2M0EyXHU2RDRCXHUzMDAyICovXHJcbiAgbGV0IHJlbGVhc2U6ICgpID0+IHZvaWQgPSAoKSA9PiB7fVxyXG4gIGNvbnN0IHN0b3BTaWduYWwgPSBuZXcgUHJvbWlzZTx2b2lkPigocmVzb2x2ZSkgPT4ge1xyXG4gICAgcmVsZWFzZSA9IHJlc29sdmVcclxuICB9KVxyXG5cclxuICAvKipcclxuICAgKiBcdTdCNDlcdTVGODVcdUZGMENcdTRGNDYgc3RvcCBcdTRGMThcdTUxNDhcdUZGMUFcdTUwNUNcdTVCQTJcdTYyMzdcdTdBRUZcdTRFMERcdTVGQzVcdTdCNDlcdTVCOENcdTkwMDBcdTkwN0ZcdTMwMDJcclxuICAgKiBAcGFyYW0gbXMgXHU2NzJDXHU2NzY1XHU4OTgxXHU3QjQ5XHU1OTFBXHU0RTQ1XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICovXHJcbiAgYXN5bmMgZnVuY3Rpb24gd2FpdE9yU3RvcChtczogbnVtYmVyKTogUHJvbWlzZTx2b2lkPiB7XHJcbiAgICBhd2FpdCBQcm9taXNlLnJhY2UoW3dhaXQobXMpLCBzdG9wU2lnbmFsXSlcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NTkwNFx1NzQwNlx1NEUwMFx1Njc2MVx1NjNBOFx1OTAwMVx1RkYxQUpTT04gXHUyMTkyIFx1NEU4Qlx1NEVGNiBcdTIxOTIgb25FdmVudFx1MzAwMlx1OTc1RSBKU09OXHUzMDAxXHU5NzVFXHU0RThCXHU0RUY2XHUzMDAxXHU3NjdCXHU5NTE5XHU1M0Y3XHU5MEZEXHU1QzMxXHU1NzMwXHU0RTIyXHU1RjAzXHUzMDAyXHJcbiAgICogQHBhcmFtIGRhdGEgXHU0RTAwXHU1RTI3XHU1MzlGXHU2NTg3XHVGRjA4XHU1M0VBXHU1M0VGXHU4MEZEXHU2NjJGXHU2NTg3XHU2NzJDXHU1RTI3XHVGRjBDXHU0RThDXHU4RkRCXHU1MjM2XHU1RTI3XHU3NkY0XHU2M0E1XHU0RTIyXHVGRjA5XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU4QkU1XHU0RThCXHU0RUY2XHU2NjJGXHU1NDI2XHU4QkMxXHU2NjBFXHU0RTg2XHU3NjdCXHU1RjU1XHU1M0Y3XHU2QjYzXHU3ODZFXHVGRjA4c2VsZl9pZCBcdTRFMEVcdTY3MUZcdTY3MUJcdTRFMDBcdTgxRjRcdUZGMDlcdTIwMTRcdTIwMTRvblJlYWR5IC8gb25SZWNvbm5lY3QgXHU3Njg0XHU4OUU2XHU1M0QxXHU0RjlEXHU2MzZFXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gaGFuZGxlTWVzc2FnZShkYXRhOiB1bmtub3duKTogYm9vbGVhbiB7XHJcbiAgICBpZiAodHlwZW9mIGRhdGEgIT09ICdzdHJpbmcnKSByZXR1cm4gZmFsc2VcclxuICAgIGxldCBwYXJzZWQ6IHVua25vd25cclxuICAgIHRyeSB7XHJcbiAgICAgIHBhcnNlZCA9IEpTT04ucGFyc2UoZGF0YSlcclxuICAgIH0gY2F0Y2gge1xyXG4gICAgICBsb2c/Lndhcm4oJ09uZUJvdCBcdTYzQThcdTY3NjVcdTc2ODRcdTRFMERcdTY2MkYgSlNPTlx1RkYwQ1x1NURGMlx1NEUyMlx1NUYwMycpXHJcbiAgICAgIHJldHVybiBmYWxzZVxyXG4gICAgfVxyXG4gICAgaWYgKHBhcnNlZCA9PT0gbnVsbCB8fCB0eXBlb2YgcGFyc2VkICE9PSAnb2JqZWN0JyB8fCBBcnJheS5pc0FycmF5KHBhcnNlZCkpIHJldHVybiBmYWxzZVxyXG4gICAgY29uc3QgZXYgPSBwYXJzZWQgYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj5cclxuICAgIC8vIGVjaG8gXHU2NjJGIFdTIFx1NTJBOFx1NEY1Q1x1NTRDRFx1NUU5NFx1RkYwOFx1NUMwNlx1Njc2NVx1NTcyOCBXUyBcdTRFMEFcdThDMDNcdTUyQThcdTRGNUNcdTYyNERcdTY3MDlcdUZGMDlcdUZGMENcdTRFMERcdTY2MkZcdTRFOEJcdTRFRjZcclxuICAgIGlmICh0eXBlb2YgZXYuZWNobyA9PT0gJ3N0cmluZycgJiYgZXYuZWNobyAhPT0gJycpIHJldHVybiBmYWxzZVxyXG4gICAgaWYgKHR5cGVvZiBldi5wb3N0X3R5cGUgIT09ICdzdHJpbmcnKSByZXR1cm4gZmFsc2VcclxuXHJcbiAgICBjb25zdCBleHBlY3RlZCA9IChvcHRpb25zLmV4cGVjdFVpbiA/PyAnJykudHJpbSgpXHJcbiAgICBjb25zdCBzZWxmID0gZXYuc2VsZl9pZFxyXG4gICAgaWYgKGV4cGVjdGVkICE9PSAnJyAmJiBzZWxmICE9PSB1bmRlZmluZWQgJiYgc2VsZiAhPT0gbnVsbCAmJiBTdHJpbmcoc2VsZikgIT09IGV4cGVjdGVkKSB7XHJcbiAgICAgIGxvZz8uZXJyb3IoYE9uZUJvdCBcdTc2N0JcdTk1MTlcdTUzRjdcdUZGMUFcdTRFOEJcdTRFRjYgc2VsZl9pZD0ke1N0cmluZyhzZWxmKX1cdUZGMENcdTY3MUZcdTY3MUIgJHtleHBlY3RlZH1cdTMwMDJcdTY1QURcdTVGMDBcdThGREVcdTYzQTVcdTVFNzZcdTRFMjJcdTVGMDNcdThCRTVcdTRFOEJcdTRFRjZgKVxyXG4gICAgICAvLyBcdTYzMDlcdTY3MDBcdTk1N0ZcdTkwMDBcdTkwN0ZcdTkxQ0RcdThCRDVcdUZGMUFcdTRFM0JcdTRFQkFcdTYzNjJcdTU2REVcdTZCNjNcdTc4NkVcdTc2N0JcdTVGNTVcdTUzRjdcdTU0MEVcdTgwRkRcdTgxRUFcdTYxMDhcclxuICAgICAgY29uc2VjdXRpdmVGYWlscyA9IDk5XHJcbiAgICAgIHRyeSB7XHJcbiAgICAgICAgY3VycmVudD8uY2xvc2UoKVxyXG4gICAgICB9IGNhdGNoIHtcclxuICAgICAgICAvLyBcdTVERjJcdTY1QURcdTVGMDBcclxuICAgICAgfVxyXG4gICAgICByZXR1cm4gZmFsc2VcclxuICAgIH1cclxuICAgIG9wdGlvbnMub25FdmVudChldiBhcyBPbmVib3RFdmVudClcclxuICAgIC8vIFx1NzY3Qlx1NUY1NVx1NTNGN1x1NjgzOFx1NUJGOVx1OTAxQVx1OEZDN1x1NzY4NFx1NTIyNFx1NjM2RVx1RkYxQVx1NkNBMVx1OTE0RCBleHBlY3RVaW4gXHU2NUUwXHU5NzAwXHU2ODM4XHU1QkY5XHVGRjFCXHU5MTREXHU0RTg2XHU1QzMxXHU4OTgxXHU2NzA5XHU0RTAwXHU2NzYxIHNlbGZfaWQgXHU1QkY5XHU1Rjk3XHU0RTBBXHU3Njg0XHU0RThCXHU0RUY2XHJcbiAgICAvLyBcdUZGMDhcdTZDQTFcdTVFMjYgc2VsZl9pZCBcdTc2ODRcdTRFOEJcdTRFRjZcdTcxNjdcdTVFMzhcdTYyOTVcdTdFRDkgb25FdmVudFx1RkYwQ1x1NEY0Nlx1OEJDMVx1NjYwRVx1NEUwRFx1NEU4Nlx1NzY3Qlx1NUY1NVx1NTNGN1x1RkYwQ1x1NUMzMVx1N0VFQVx1N0VFN1x1N0VFRFx1N0I0OVx1RkYwOVxyXG4gICAgcmV0dXJuIGV4cGVjdGVkID09PSAnJyB8fCAoc2VsZiAhPT0gdW5kZWZpbmVkICYmIHNlbGYgIT09IG51bGwpXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdThGREVcdTRFMDBcdTZCMjFcdTVFNzZcdTdCNDlcdTUyMzBcdTVCODNcdTUxNzNcdTk1RURcdUZGMDhcdTVFRkFcdThGREVcdTU5MzFcdThEMjVcdTRFNUZcdTU3MjhcdThGRDlcdTY3NjEgcHJvbWlzZSBcdTkxQ0NcdTY1MzZcdTVDM0VcdUZGMDlcdTMwMDJcclxuICAgKiBAcGFyYW0gdGFyZ2V0IFx1OEZERVx1NjNBNVx1NzZFRVx1NjgwN1x1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1OEZERVx1NjNBNVx1NTE3M1x1OTVFRFx1NTQwRSByZXNvbHZlXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gY29ubmVjdE9uY2UobWFrZTogU29ja2V0RmFjdG9yeSwgdGFyZ2V0OiBHYXRld2F5VGFyZ2V0KTogUHJvbWlzZTx2b2lkPiB7XHJcbiAgICByZXR1cm4gbmV3IFByb21pc2U8dm9pZD4oKHJlc29sdmUpID0+IHtcclxuICAgICAgY29uc3QgdXJsID0gd2l0aFRva2VuKHRhcmdldC53c1VybCwgdGFyZ2V0LndzVG9rZW4pXHJcbiAgICAgIGxldCBzb2NrOiBSYXdTb2NrZXRcclxuICAgICAgdHJ5IHtcclxuICAgICAgICBzb2NrID0gbWFrZSh1cmwpXHJcbiAgICAgIH0gY2F0Y2ggKGVycikge1xyXG4gICAgICAgIGxvZz8ud2FybihgT25lQm90IFdTIFx1NTczMFx1NTc0MFx1NEUwRFx1NTQwOFx1NkNENVx1RkYwQ1x1NjVFMFx1NkNENVx1OEZERVx1NjNBNVx1RkYxQSR7ZXJyIGluc3RhbmNlb2YgRXJyb3IgPyBlcnIubWVzc2FnZSA6IFN0cmluZyhlcnIpfWApXHJcbiAgICAgICAgY29uc2VjdXRpdmVGYWlscyArPSAxXHJcbiAgICAgICAgcmVzb2x2ZSgpXHJcbiAgICAgICAgcmV0dXJuXHJcbiAgICAgIH1cclxuICAgICAgY3VycmVudCA9IHNvY2tcclxuICAgICAgbGV0IHNldHRsZWQgPSBmYWxzZVxyXG4gICAgICBsZXQgb3BlbmVkID0gZmFsc2VcclxuICAgICAgLyoqIFx1NjcyQ1x1NkIyMVx1OEZERVx1NjNBNVx1NjYyRlx1NTQyNlx1NURGMlx1OTAxQVx1OEZDN1x1NzY3Qlx1NUY1NVx1NTNGN1x1NjgzOFx1NUJGOVx1RkYwOFx1NkNBMVx1OTE0RCBleHBlY3RVaW4gXHU2NUY2XHU1RUZBXHU4RkRFXHU1MzczXHU4OUM2XHU0RTNBXHU5MDFBXHU4RkM3XHVGRjA5XHUzMDAyICovXHJcbiAgICAgIGxldCB2ZXJpZmllZCA9IChvcHRpb25zLmV4cGVjdFVpbiA/PyAnJykudHJpbSgpID09PSAnJ1xyXG5cclxuICAgICAgLyoqXHJcbiAgICAgICAqIFx1OEZERVx1NjNBNVx1NUMzMVx1N0VFQVx1RkYwOFx1NzY3Qlx1NUY1NVx1NTNGN1x1NjgzOFx1NUJGOVx1OTAxQVx1OEZDN1x1NjI0RFx1N0I5N1x1RkYwOVx1RkYxQVx1OTk5Nlx1NkIyMVx1ODlFNlx1NTNEMSBvblJlYWR5XHVGRjFCXHU0RTRCXHU1NDBFXHU2QkNGXHU2QjIxXHUzMDBDXHU2Mzg5XHU3RUJGXHUyMTkyXHU1MThEXHU4RkRFXHU0RTBBXHUzMDBEXHU4OUU2XHU1M0QxIG9uUmVjb25uZWN0XHUzMDAyXHJcbiAgICAgICAqIFx1NjgzOFx1NUJGOVx1OTAxQVx1OEZDN1x1NTI0RFx1N0VERFx1NEUwRFx1ODlFNlx1NTNEMVx1MjAxNFx1MjAxNFx1OEZERVx1NzY4NFx1NEUwRFx1NjYyRlx1NTJBOVx1NjI0Qlx1ODFFQVx1NURGMVx1NzY4NFx1NTNGN1x1NjVGNlx1RkYwQ1x1NEUwQVx1NUM0Mlx1NEUwRFx1OEJFNVx1NjM2RVx1NkI2NFx1NjJDOVx1NTM4Nlx1NTNGMlx1RkYwOFx1ODg0Q1x1NEUzQVx1ODg2OCBTLTAxXHVGRjA5XHUzMDAyXHJcbiAgICAgICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAgICAgKi9cclxuICAgICAgY29uc3QgbWFya1JlYWR5ID0gKCk6IHZvaWQgPT4ge1xyXG4gICAgICAgIGNvbnN0IGF0ID0gbm93KClcclxuICAgICAgICBpZiAoIWV2ZXJSZWFkeSkge1xyXG4gICAgICAgICAgZXZlclJlYWR5ID0gdHJ1ZVxyXG4gICAgICAgICAgbG9nPy5pbmZvKGBPbmVCb3QgXHU0RThCXHU0RUY2XHU4RkRFXHU2M0E1XHU1REYyXHU1RUZBXHU3QUNCXHVGRjFBJHtob3N0T2YodGFyZ2V0LndzVXJsKX1gKVxyXG4gICAgICAgICAgb3B0aW9ucy5vblJlYWR5Py4oKVxyXG4gICAgICAgICAgcmV0dXJuXHJcbiAgICAgICAgfVxyXG4gICAgICAgIGNvbnN0IGZyb20gPSBkaXNjb25uZWN0ZWRBdFxyXG4gICAgICAgIGlmIChmcm9tICE9PSBudWxsKSB7XHJcbiAgICAgICAgICBsb2c/LmluZm8oYE9uZUJvdCBcdTRFOEJcdTRFRjZcdThGREVcdTYzQTVcdTVERjJcdTYwNjJcdTU5MERcdUZGMDhcdTY1QURcdTdFQkYgJHtNYXRoLnJvdW5kKChhdCAtIGZyb20pIC8gMTAwMCl9IFx1NzlEMlx1RkYwOWApXHJcbiAgICAgICAgICBvcHRpb25zLm9uUmVjb25uZWN0Py4oeyBmcm9tLCB0bzogYXQgfSlcclxuICAgICAgICB9XHJcbiAgICAgICAgZGlzY29ubmVjdGVkQXQgPSBudWxsXHJcbiAgICAgIH1cclxuXHJcbiAgICAgIC8qKiBcdTY1MzZcdTVDM0VcdUZGMUFcdTUzRUEgcmVzb2x2ZSBcdTRFMDBcdTZCMjFcdUZGMENcdTUwNUNcdTYzODlcdTVFRkFcdThGREVcdThEODVcdTY1RjZcdTVCOUFcdTY1RjZcdTU2NjhcdTMwMDIgKi9cclxuICAgICAgY29uc3QgZmluaXNoID0gKCk6IHZvaWQgPT4ge1xyXG4gICAgICAgIGlmIChzZXR0bGVkKSByZXR1cm5cclxuICAgICAgICBzZXR0bGVkID0gdHJ1ZVxyXG4gICAgICAgIGNsZWFyVGltZW91dCh0aW1lcilcclxuICAgICAgICBpZiAoY3VycmVudCA9PT0gc29jaykgY3VycmVudCA9IG51bGxcclxuICAgICAgICByZXNvbHZlKClcclxuICAgICAgfVxyXG5cclxuICAgICAgLy8gXHU1RUZBXHU4RkRFXHU4RDg1XHU2NUY2XHVGRjFBXHU2M0UxXHU2MjRCXHU0RTBEXHU1QjhDXHU1QzMxXHU2NUFEXHU2Mzg5XHVGRjBDXHU0RUE0XHU3RUQ5IGNsb3NlIFx1NjUzNlx1NUMzRVx1RkYwOFx1OTYzMlx1NkI2Mlx1NTM0QVx1OEZERVx1NjNBNVx1NjI4QVx1NUZBQVx1NzNBRlx1NjMwMlx1NkI3Qlx1RkYwOVxyXG4gICAgICBjb25zdCB0aW1lciA9IHNldFRpbWVvdXQoKCkgPT4ge1xyXG4gICAgICAgIGxvZz8ud2FybihgT25lQm90IFdTIFx1NUVGQVx1OEZERVx1OEQ4NVx1NjVGNlx1RkYwOCR7Y29ubmVjdFRpbWVvdXRNc31tc1x1RkYwOVx1RkYwQ1x1NjcyQ1x1OEY2RVx1NjUzRVx1NUYwM2ApXHJcbiAgICAgICAgdHJ5IHtcclxuICAgICAgICAgIHNvY2suY2xvc2UoKVxyXG4gICAgICAgIH0gY2F0Y2gge1xyXG4gICAgICAgICAgLy8gXHU1REYyXHU3RUNGXHU2QjdCXHU0RTg2XHJcbiAgICAgICAgfVxyXG4gICAgICB9LCBjb25uZWN0VGltZW91dE1zKVxyXG4gICAgICB0aW1lci51bnJlZj8uKClcclxuXHJcbiAgICAgIHNvY2suYWRkRXZlbnRMaXN0ZW5lcignb3BlbicsICgpID0+IHtcclxuICAgICAgICBjbGVhclRpbWVvdXQodGltZXIpXHJcbiAgICAgICAgb3BlbmVkID0gdHJ1ZVxyXG4gICAgICAgIGNvbm5lY3RlZCA9IHRydWVcclxuICAgICAgICBjb25zZWN1dGl2ZUZhaWxzID0gMFxyXG4gICAgICAgIC8vIFx1OEZERVx1NEUwQVx1OEZDN1x1NUMzMVx1NkUwNVx1NjM4OVx1NTQ0QVx1OEI2Nlx1OEJCMFx1NUZDNlx1RkYxQVx1NEVFNVx1NTQwRVx1NTE4RFx1NjM4OVx1N0VCRlx1NjYyRlx1NjVCMFx1NEUwMFx1OEY2RVx1NjU0NVx1OTY5Q1x1RkYwQ1x1NTAzQ1x1NUY5N1x1NTE4RFx1NTQ0QVx1OEI2Nlx1NEUwMFx1NkIyMVxyXG4gICAgICAgIHdhcm5lZEZhaWxIb3N0ID0gJydcclxuICAgICAgICAvLyBcdTZDQTFcdTkxNEQgZXhwZWN0VWluIFx1NjVGNlx1NjVFMFx1NEVDRVx1NjgzOFx1NUJGOVx1RkYwQ1x1NUVGQVx1OEZERVx1NTM3M1x1ODlDNlx1NEUzQVx1NUMzMVx1N0VFQVx1RkYxQlx1OTE0RFx1NEU4Nlx1NUMzMVx1N0I0OVx1N0IyQ1x1NEUwMFx1Njc2MSBzZWxmX2lkIFx1NUJGOVx1NUY5N1x1NEUwQVx1NzY4NFx1NEU4Qlx1NEVGNlxyXG4gICAgICAgIGlmICh2ZXJpZmllZCkgbWFya1JlYWR5KClcclxuICAgICAgfSlcclxuXHJcbiAgICAgIHNvY2suYWRkRXZlbnRMaXN0ZW5lcignbWVzc2FnZScsIChldmVudCkgPT4ge1xyXG4gICAgICAgIGlmICghb3BlbmVkKSByZXR1cm5cclxuICAgICAgICAvLyBcdTc2N0JcdTVGNTVcdTUzRjdcdTY4MzhcdTVCRjlcdTkwMUFcdThGQzdcdTc2ODRcdTdCMkNcdTRFMDBcdTY3NjFcdTRFOEJcdTRFRjZcdTYyNERcdTg5RTZcdTUzRDFcdTVDMzFcdTdFRUFcdUZGMUJcdTc2N0JcdTk1MTlcdTUzRjdcdUZGMDhcdTY4MzhcdTVCRjlcdTRFMERcdTkwMUFcdThGQzdcdUZGMDlcdTU3MjggaGFuZGxlTWVzc2FnZSBcdTkxQ0NcdTY1QURcdTVGMDBcclxuICAgICAgICBpZiAoaGFuZGxlTWVzc2FnZShldmVudC5kYXRhKSAmJiAhdmVyaWZpZWQpIHtcclxuICAgICAgICAgIHZlcmlmaWVkID0gdHJ1ZVxyXG4gICAgICAgICAgbWFya1JlYWR5KClcclxuICAgICAgICB9XHJcbiAgICAgIH0pXHJcblxyXG4gICAgICBzb2NrLmFkZEV2ZW50TGlzdGVuZXIoJ2Vycm9yJywgKCkgPT4ge1xyXG4gICAgICAgIGlmIChvcGVuZWQpIHJldHVyblxyXG4gICAgICAgIC8vIFx1NTQwQ1x1NEUwMFx1NkIyMVx1NjU0NVx1OTY5Q1x1NTNFQVx1NTQ0QVx1OEI2Nlx1NEUwMFx1Njc2MVx1RkYxQVx1OTAwMFx1OTA3Rlx1NUMwMVx1OTg3Nlx1NTQwRVx1NkJDRlx1OEY2RVx1OTBGRFx1NTIzNyB3YXJuIFx1NEYxQVx1NjI4QVx1OTc2Mlx1Njc3Rlx1NTQ4Q1x1N0VDOFx1N0FFRlx1NTIzN1x1NkVFMVx1RkYwQ1xyXG4gICAgICAgIC8vIFx1NjM5Mlx1OTY5Q1x1ODk4MVx1NzY4NFx1OTFDRFx1NTkwRFx1NEZFMVx1NjA2Rlx1OTY0RFx1N0VBN1x1NTIzMCBkZWJ1Z1x1RkYwOFx1OTc2Mlx1Njc3Rlx1NjMwOVx1N0VBN1x1NTIyQlx1OEZDN1x1NkVFNFx1NEVDRFx1NzcwQlx1NUY5N1x1NTIzMFx1RkYwOVxyXG4gICAgICAgIGNvbnN0IGhvc3QgPSBob3N0T2YodGFyZ2V0LndzVXJsKVxyXG4gICAgICAgIGlmICh3YXJuZWRGYWlsSG9zdCAhPT0gaG9zdCkge1xyXG4gICAgICAgICAgd2FybmVkRmFpbEhvc3QgPSBob3N0XHJcbiAgICAgICAgICBsb2c/Lndhcm4oYE9uZUJvdCBXUyBcdThGREVcdTRFMERcdTRFMEFcdUZGMUEke2hvc3R9XHVGRjA4XHU4MUVBXHU1MkE4XHU5MUNEXHU4QkQ1XHU0RTJEXHVGRjBDXHU1NDBDXHU0RTAwXHU1NzMwXHU1NzQwXHU4RkRFXHU3RUVEXHU1OTMxXHU4RDI1XHU0RTBEXHU1MThEXHU5MUNEXHU1OTBEXHU1NDRBXHU4QjY2XHVGRjA5YClcclxuICAgICAgICB9IGVsc2Uge1xyXG4gICAgICAgICAgbG9nPy5kZWJ1ZyhgT25lQm90IFdTIFx1NEVDRFx1OEZERVx1NEUwRFx1NEUwQVx1RkYxQSR7aG9zdH1cdUZGMDhcdTdCMkMgJHtjb25zZWN1dGl2ZUZhaWxzICsgMX0gXHU2QjIxXHU1OTMxXHU4RDI1XHVGRjA5YClcclxuICAgICAgICB9XHJcbiAgICAgICAgLy8gXHU2M0UxXHU2MjRCXHU4OEFCXHU2MkQyXHVGRjA4dG9rZW4gXHU0RTBEXHU1QkY5XHVGRjA5XHU2NUY2XHU2NzA5XHU3Njg0XHU1QjlFXHU3M0IwXHU1M0VBXHU1M0QxIGVycm9yIFx1NEUwRFx1NTNEMSBjbG9zZVx1RkYxQVxyXG4gICAgICAgIC8vIFx1NEUzQlx1NTJBOFx1NjUzNlx1NUMzRVx1RkYwQ1x1OEJBOVx1NEUzQlx1NUZBQVx1NzNBRlx1NzE2N1x1NUUzOFx1OTAwMFx1OTA3Rlx1OTFDRFx1OEJENVx1RkYwQ1x1NTIyQlx1NTcyOFx1OEZEOVx1Njc2MVx1NkI3Qlx1OEZERVx1NjNBNVx1NEUwQVx1NUU3Mlx1N0I0OVxyXG4gICAgICAgIHRyeSB7XHJcbiAgICAgICAgICBzb2NrLmNsb3NlKClcclxuICAgICAgICB9IGNhdGNoIHtcclxuICAgICAgICAgIC8vIFx1NURGMlx1N0VDRlx1NkI3Qlx1NEU4NlxyXG4gICAgICAgIH1cclxuICAgICAgICBmaW5pc2goKVxyXG4gICAgICB9KVxyXG5cclxuICAgICAgc29jay5hZGRFdmVudExpc3RlbmVyKCdjbG9zZScsICgpID0+IHtcclxuICAgICAgICBpZiAob3BlbmVkKSB7XHJcbiAgICAgICAgICBvcGVuZWQgPSBmYWxzZVxyXG4gICAgICAgICAgY29ubmVjdGVkID0gZmFsc2VcclxuICAgICAgICAgIGRpc2Nvbm5lY3RlZEF0ID0gbm93KClcclxuICAgICAgICB9IGVsc2Uge1xyXG4gICAgICAgICAgY29uc2VjdXRpdmVGYWlscyArPSAxXHJcbiAgICAgICAgfVxyXG4gICAgICAgIGZpbmlzaCgpXHJcbiAgICAgIH0pXHJcblxyXG4gICAgICAvLyBcdTUwNUNcdTY3M0FcdTUxNUNcdTVFOTVcdUZGMUFcdTY3RDBcdTRFOUJcdTU5MzFcdThEMjVcdThERUZcdTVGODRcdUZGMDhcdTYzRTFcdTYyNEJcdTg4QUJcdTYyRDJcdTU0MEVcdThGREVcdTYzQTVcdTg4QUJcdTYzOTBcdTY1QURcdUZGMDlcdTRFMERcdTRGRERcdThCQzFcdTg5RTZcdTUzRDEgY2xvc2VcdUZGMENcclxuICAgICAgLy8gXHU3QjQ5XHU1QjgzXHU1QzMxXHU3QjQ5XHU2MjEwXHU0RTg2XHU2MzAyXHU2QjdCXHUyMDE0XHUyMDE0c3RvcCBcdTY1RjZcdTRFM0JcdTUyQThcdTY1MzZcdTVDM0VcdUZGMENcdThCQTlcdTRFM0JcdTVGQUFcdTczQUZcdTgwRkRcdTkwMDBcdTUxRkFcclxuICAgICAgdm9pZCBzdG9wU2lnbmFsLnRoZW4oKCkgPT4ge1xyXG4gICAgICAgIHRyeSB7XHJcbiAgICAgICAgICBzb2NrLmNsb3NlKClcclxuICAgICAgICB9IGNhdGNoIHtcclxuICAgICAgICAgIC8vIFx1NURGMlx1NjVBRFx1NUYwMFxyXG4gICAgICAgIH1cclxuICAgICAgICBmaW5pc2goKVxyXG4gICAgICB9KVxyXG4gICAgfSlcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NEUzQlx1NUZBQVx1NzNBRlx1RkYxQVx1OEJGQlx1NTczMFx1NTc0MCBcdTIxOTIgXHU4RkRFIFx1MjE5MiBcdTdCNDlcdTVCODNcdTY1QUQgXHUyMTkyIFx1OTAwMFx1OTA3RiBcdTIxOTIgXHU1MThEXHU2NzY1XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICovXHJcbiAgYXN5bmMgZnVuY3Rpb24gbG9vcChtYWtlOiBTb2NrZXRGYWN0b3J5KTogUHJvbWlzZTx2b2lkPiB7XHJcbiAgICB3aGlsZSAoIXN0b3BwZWQpIHtcclxuICAgICAgY29uc3QgdGFyZ2V0ID0gb3B0aW9ucy5lbmRwb2ludCgpXHJcbiAgICAgIGlmICghdGFyZ2V0LndzVXJsKSB7XHJcbiAgICAgICAgaWYgKCF3YXJuZWROb1VybCkge1xyXG4gICAgICAgICAgd2FybmVkTm9VcmwgPSB0cnVlXHJcbiAgICAgICAgICBsb2c/Lndhcm4oJ1Nub3dMdW1hIFx1OTE0RFx1N0Y2RVx1OTFDQ1x1NkNBMVx1OEJGQlx1NTIzMCBPbmVCb3QgV1MgXHU1NzMwXHU1NzQwXHVGRjFBXHU2NjgyXHU2NUY2XHU2NTM2XHU0RTBEXHU1MjMwXHU1QjlFXHU2NUY2XHU0RThCXHU0RUY2XHVGRjBDXHU5MTREXHU3RjZFXHU2NTM5XHU1OTdEXHU1NDBFXHU0RjFBXHU4MUVBXHU1MkE4XHU2M0E1XHU0RTBBJylcclxuICAgICAgICB9XHJcbiAgICAgICAgYXdhaXQgd2FpdE9yU3RvcChwcm9iZU1zKVxyXG4gICAgICAgIGNvbnRpbnVlXHJcbiAgICAgIH1cclxuICAgICAgd2FybmVkTm9VcmwgPSBmYWxzZVxyXG4gICAgICBhdHRlbXB0cyArPSAxXHJcbiAgICAgIGF3YWl0IGNvbm5lY3RPbmNlKG1ha2UsIHRhcmdldClcclxuICAgICAgaWYgKHN0b3BwZWQpIGJyZWFrXHJcbiAgICAgIGNvbnN0IGJhY2tvZmYgPSBNYXRoLm1pbihyZXRyeU1heE1zLCByZXRyeUJhc2VNcyAqIDIgKiogTWF0aC5taW4oY29uc2VjdXRpdmVGYWlscywgMzApKVxyXG4gICAgICBhd2FpdCB3YWl0T3JTdG9wKGJhY2tvZmYpXHJcbiAgICB9XHJcbiAgfVxyXG5cclxuICByZXR1cm4ge1xyXG4gICAgc3RhcnQoKTogdm9pZCB7XHJcbiAgICAgIGlmIChzdGFydGVkKSByZXR1cm5cclxuICAgICAgc3RhcnRlZCA9IHRydWVcclxuICAgICAgaWYgKGZhY3RvcnkgPT09IG51bGwpIHtcclxuICAgICAgICBsb2c/LmVycm9yKCdcdTVGNTNcdTUyNEQgTm9kZSBcdTZDQTFcdTY3MDkgV2ViU29ja2V0IFx1NTE2OFx1NUM0MFx1NUJGOVx1OEM2MVx1RkYwQ09uZUJvdCBcdTRFOEJcdTRFRjZcdTYzQTVcdTUxNjVcdTRFMERcdTUzRUZcdTc1MjhcdUZGMDhcdTk3MDBcdTg5ODEgTm9kZSBcdTIyNjUgMjJcdUZGMDknKVxyXG4gICAgICAgIHJldHVyblxyXG4gICAgICB9XHJcbiAgICAgIGxvb3BEb25lID0gbG9vcChmYWN0b3J5KVxyXG4gICAgfSxcclxuXHJcbiAgICBhc3luYyBzdG9wKCk6IFByb21pc2U8dm9pZD4ge1xyXG4gICAgICBzdG9wcGVkID0gdHJ1ZVxyXG4gICAgICByZWxlYXNlKClcclxuICAgICAgdHJ5IHtcclxuICAgICAgICBjdXJyZW50Py5jbG9zZSgpXHJcbiAgICAgIH0gY2F0Y2gge1xyXG4gICAgICAgIC8vIFx1NURGMlx1NjVBRFx1NUYwMFxyXG4gICAgICB9XHJcbiAgICAgIGF3YWl0IGxvb3BEb25lXHJcbiAgICB9LFxyXG5cclxuICAgIHN0YXRlKCk6IHsgY29ubmVjdGVkOiBib29sZWFuOyBhdHRlbXB0czogbnVtYmVyIH0ge1xyXG4gICAgICByZXR1cm4geyBjb25uZWN0ZWQsIGF0dGVtcHRzIH1cclxuICAgIH0sXHJcbiAgfVxyXG59XHJcbiIsICJpbXBvcnQgeyByZWFkRmlsZVN5bmMgfSBmcm9tICdub2RlOmZzJ1xuaW1wb3J0IHsgZXhpc3RzU3luYywgd3JpdGVKc29uIH0gZnJvbSAnLi4vY29yZS9zdG9yZS5qcydcbmltcG9ydCB0eXBlIHsgRmVlZFJlY29yZCB9IGZyb20gJy4uL3FxLW1zZy1zdG9yZS9pbmRleC5qcydcbmltcG9ydCB7IGNyZWF0ZVN0b3JlLCB0eXBlIFN0b3JlZEVudGl0aWVzIH0gZnJvbSAnLi9zdG9yZS5qcydcbmltcG9ydCB0eXBlIHsgV2FrZUNhdXNlIH0gZnJvbSAnLi90eXBlcy5qcydcblxuZXhwb3J0IGludGVyZmFjZSBQZW5kaW5nV2FrZSB7XG4gIHdha2U6IFdha2VDYXVzZVxuICBzdGFydGVkOiBib29sZWFuXG59XG5cbmV4cG9ydCBmdW5jdGlvbiBvcGVuQWdlbnRTdGF0ZShmaWxlOiBzdHJpbmcgfCB1bmRlZmluZWQsIG5vdzogKCkgPT4gbnVtYmVyKSB7XG4gIHR5cGUgU2F2ZWQgPSBTdG9yZWRFbnRpdGllcyAmIHsgcGVuZGluZzogUGVuZGluZ1dha2VbXTsgc2Vlbjogc3RyaW5nW10gfVxuICBjb25zdCBzYXZlZDogU2F2ZWQgfCB1bmRlZmluZWQgPSBmaWxlICYmIGV4aXN0c1N5bmMoZmlsZSlcbiAgICA/IEpTT04ucGFyc2UocmVhZEZpbGVTeW5jKGZpbGUsICd1dGY4JykpIDogdW5kZWZpbmVkXG4gIGNvbnN0IHN0b3JlID0gY3JlYXRlU3RvcmUobm93LCBzYXZlZClcbiAgY29uc3QgcGVuZGluZyA9IHNhdmVkPy5wZW5kaW5nID8/IFtdXG4gIGNvbnN0IHNlZW4gPSBuZXcgU2V0KHNhdmVkPy5zZWVuKVxuICBmdW5jdGlvbiBzYXZlKCk6IHZvaWQge1xuICAgIGlmIChmaWxlKSB3cml0ZUpzb24oZmlsZSwge1xuICAgICAgam9iczogc3RvcmUuam9icygpLCBzdWJzY3JpcHRpb25zOiBzdG9yZS5zdWJzY3JpcHRpb25zKCksIHNjaGVkdWxlcnM6IHN0b3JlLnNjaGVkdWxlcnMoKSxcbiAgICAgIHBlbmRpbmcsIHNlZW46IFsuLi5zZWVuXSxcbiAgICB9KVxuICB9XG5cbiAgZnVuY3Rpb24gYWNjZXB0KHJlYzogRmVlZFJlY29yZCk6IGJvb2xlYW4ge1xuICAgIGNvbnN0IGtleSA9IEpTT04uc3RyaW5naWZ5KFtyZWMuY2hhdElkLCByZWMubWlkID8/IFtyZWMuc2VxLCByZWMudWlkLCByZWMuYXQsIHJlYy50ZXh0XV0pXG4gICAgaWYgKHNlZW4uaGFzKGtleSkpIHJldHVybiBmYWxzZVxuICAgIHNlZW4uYWRkKGtleSlcbiAgICByZXR1cm4gdHJ1ZVxuICB9XG5cbiAgcmV0dXJuIHsgc3RvcmUsIHBlbmRpbmcsIHNhdmUsIGFjY2VwdCwgcmVzdG9yZWQ6IEJvb2xlYW4oc2F2ZWQpIH1cbn1cbiIsICIvLyBMdW1hIFx1MDBCNyBhZ2VudC1sb29wIFx1NzY4NFx1NUI5RVx1NEY1M1x1NEVEM1x1NUU5M1x1RkYxQUpvYiAvIFN1YnNjcmlwdGlvbiAvIFNjaGVkdWxlciBcdTc2ODRcdTU4OUVcdTUyMjBcdTY1MzlcdTY3RTVcdTMwMDJcbi8vXG4vLyBcdTUzRUFcdTUwNUFcdTUxODVcdTVCNThcdTYwMDFcdTMwMDJtb2NrLXFxIFx1NEUxNlx1NzU0Q1x1OTFDQ1x1NzY4NFx1NEUwMFx1NTIwN1x1RkYwOFx1NTQyQlx1NkQ4OFx1NjA2Rlx1RkYwOVx1OTBGRFx1NjYyRlx1NTE4NVx1NUI1OFx1NjAwMVx1RkYwQ1x1OTFDRFx1NTQyRlx1NTM3M1x1NkUwNVx1N0E3QVx1RkYwQ1xuLy8gXHU4RkQ5XHU2ODM3XHU4QzAzXHU4QkQ1XHU5NzYyXHU2NzdGXHU3Njg0XHU4ODRDXHU0RTNBXHU1M0VGXHU5ODg0XHU2RDRCXHVGRjFCXHU2M0E1XHU3NzFGXHU1QjlFXHU3RjUxXHU1MTczXHU2NUY2XHU1MThEXHU2MzA5XHU1NDBDXHU0RTAwXHU2M0E1XHU1M0UzXHU2MzYyXHU2MzAxXHU0RTQ1XHU1MzE2XHU1QjlFXHU3M0IwXHUzMDAyXG5cbmltcG9ydCB0eXBlIHsgSm9iLCBKb2JTdGF0ZSwgU2NoZWR1bGVyLCBTdWJzY3JpcHRpb24sIFRvb2xFeGVjdXRpb25SZXN1bHQgfSBmcm9tICcuL3R5cGVzLmpzJ1xuXG4vKiogXHU2NUIwXHU1RUZBIEpvYiBcdTc2ODRcdTUxNjVcdTUzQzJcdTMwMDIgKi9cbmV4cG9ydCBpbnRlcmZhY2UgQ3JlYXRlSm9iSW5wdXQge1xuICAvKiogXHU1NDBEXHU1QjU3XHVGRjFCXHU0RTBEXHU0RjIwXHU2NUY2XHU3NTI4XHUzMDBDXHU2NzJBXHU1NDdEXHU1NDBEXHU0RUZCXHU1MkExXHUzMDBEXHUzMDAyICovXG4gIG5hbWU/OiBzdHJpbmdcbiAgLyoqIFx1NUI4Q1x1NjU3NFx1OTcwMFx1NkM0Mlx1NjNDRlx1OEZGMFx1MzAwMiAqL1xuICBkZXNjcmlwdGlvbj86IHN0cmluZ1xuICAvKiogXHU1RjUzXHU1MjREXHU4RkRCXHU1QzU1XHU2NDU4XHU4OTgxXHUzMDAyICovXG4gIGFic3RyYWN0Pzogc3RyaW5nXG4gIC8qKiBcdTUyMURcdTU5Q0JcdTcyQjZcdTYwMDFcdUZGMUJcdTlFRDhcdThCQTQgbmVlZHNfaW5mb1x1MzAwMiAqL1xuICBzdGF0ZT86IEpvYlN0YXRlXG59XG5cbi8qKiBcdTY2RjRcdTY1QjAgSm9iIFx1NzY4NFx1NTE2NVx1NTNDMlx1RkYxQVx1NTNFQVx1NjUzOVx1NEYyMFx1OEZEQlx1Njc2NVx1NzY4NFx1NUI1N1x1NkJCNVx1MzAwMiAqL1xuZXhwb3J0IGludGVyZmFjZSBVcGRhdGVKb2JJbnB1dCB7XG4gIG5hbWU/OiBzdHJpbmdcbiAgZGVzY3JpcHRpb24/OiBzdHJpbmdcbiAgYWJzdHJhY3Q/OiBzdHJpbmdcbiAgc3RhdGU/OiBKb2JTdGF0ZVxufVxuXG4vKiogXHU0RUZCXHU1MkExXHU3RUQzXHU2NzVGXHU2NUY2XHU4OEFCXHU3RUE3XHU4MDU0XHU1MTczXHU5NUVEXHU3Njg0XHU1QjUwXHU1QjlFXHU0RjUzIGlkXHUzMDAyICovXG5leHBvcnQgaW50ZXJmYWNlIENsb3NlZEVudGl0aWVzIHtcbiAgLyoqIFx1ODhBQlx1NTE3M1x1OTVFRFx1NzY4NFx1OEJBMlx1OTYwNSBpZFx1MzAwMiAqL1xuICBzdWJzY3JpcHRpb25zOiBzdHJpbmdbXVxuICAvKiogXHU4OEFCXHU1MTczXHU5NUVEXHU3Njg0XHU1QjlBXHU2NUY2IGlkXHUzMDAyICovXG4gIHNjaGVkdWxlcnM6IHN0cmluZ1tdXG59XG5cbi8qKiBcdTY2RjRcdTY1QjBcdTRFRkJcdTUyQTFcdTc2ODRcdTdFRDNcdTY3OUNcdUZGMUFcdTRFRkJcdTUyQTFcdTY3MkNcdThFQUIgKyBcdTY3MkNcdTZCMjFcdTdFQTdcdTgwNTRcdTUxNzNcdTk1RURcdTc2ODRcdTVCNTBcdTVCOUVcdTRGNTNcdTMwMDIgKi9cbmV4cG9ydCBpbnRlcmZhY2UgVXBkYXRlSm9iUmVzdWx0IHtcbiAgLyoqIFx1NjZGNFx1NjVCMFx1NTQwRVx1NzY4NFx1NEVGQlx1NTJBMVx1MzAwMiAqL1xuICBqb2I6IEpvYlxuICAvKiogXHU2NzJDXHU2QjIxXHU4OEFCXHU3RUE3XHU4MDU0XHU1MTczXHU5NUVEXHU3Njg0XHU1QjUwXHU1QjlFXHU0RjUzXHVGRjA4XHU0RUM1XHUzMDBDXHU2RDNCXHU4REMzIFx1MjE5MiBcdTdFQzhcdTYwMDFcdTMwMERcdTkwQTNcdTRFMDBcdTZCMjFcdTk3NUVcdTdBN0FcdUZGMDlcdTMwMDIgKi9cbiAgY2xvc2VkOiBDbG9zZWRFbnRpdGllc1xufVxuXG4vKipcbiAqIFx1NEVGQlx1NTJBMVx1NzJCNlx1NjAwMVx1NjYyRlx1NTQyNlx1NURGMlx1N0VEM1x1Njc1Rlx1RkYwOGRvbmUgLyBzdG9wcGVkXHVGRjA5XHUzMDAyXG4gKiBAcGFyYW0gc3RhdGUgXHU0RUZCXHU1MkExXHU3MkI2XHU2MDAxXHUzMDAyXG4gKiBAcmV0dXJucyBcdTVERjJcdTdFRDNcdTY3NUZcdThGRDRcdTU2REUgdHJ1ZVx1MzAwMlxuICovXG5leHBvcnQgZnVuY3Rpb24gaXNKb2JUZXJtaW5hbChzdGF0ZTogSm9iU3RhdGUpOiBib29sZWFuIHtcbiAgcmV0dXJuIHN0YXRlID09PSAnZG9uZScgfHwgc3RhdGUgPT09ICdzdG9wcGVkJ1xufVxuXG4vKiogXHU2NUIwXHU1RUZBIFN1YnNjcmlwdGlvbiBcdTc2ODRcdTUxNjVcdTUzQzJcdTMwMDIgKi9cbmV4cG9ydCBpbnRlcmZhY2UgQ3JlYXRlU3Vic2NyaXB0aW9uSW5wdXQge1xuICB0aXRsZTogc3RyaW5nXG4gIGpvYklkOiBzdHJpbmcgfCBudWxsXG4gIHNjb3BlOiBTdWJzY3JpcHRpb25bJ3Njb3BlJ11cbiAgdHJpZ2dlcjogU3Vic2NyaXB0aW9uWyd0cmlnZ2VyJ11cbiAgb25jZTogYm9vbGVhblxuICB0cmlnZ2VyQWN0aW9uOiBzdHJpbmdcbn1cblxuLyoqIFx1NjVCMFx1NUVGQSBTY2hlZHVsZXIgXHU3Njg0XHU1MTY1XHU1M0MyXHVGRjA4bmV4dFJ1bkF0IFx1NzUzMVx1OEMwM1x1NzUyOFx1NjVCOVx1N0I5N1x1NTk3RFx1RkYwOVx1MzAwMiAqL1xuZXhwb3J0IGludGVyZmFjZSBDcmVhdGVTY2hlZHVsZXJJbnB1dCB7XG4gIHRpdGxlOiBzdHJpbmdcbiAgam9iSWQ6IHN0cmluZyB8IG51bGxcbiAgdHJpZ2dlcjogU2NoZWR1bGVyWyd0cmlnZ2VyJ11cbiAgdHJpZ2dlckFjdGlvbjogc3RyaW5nXG4gIG5leHRSdW5BdDogbnVtYmVyIHwgbnVsbFxufVxuXG4vKiogXHU2NkY0XHU2NUIwIFNjaGVkdWxlciBcdTc2ODRcdTUxNjVcdTUzQzJcdUZGMUFcdTUzRUFcdTY1MzlcdTRGMjBcdThGREJcdTY3NjVcdTc2ODRcdTVCNTdcdTZCQjVcdTMwMDIgKi9cbmV4cG9ydCBpbnRlcmZhY2UgVXBkYXRlU2NoZWR1bGVySW5wdXQge1xuICBzdGF0dXM/OiBTY2hlZHVsZXJbJ3N0YXR1cyddXG4gIG5leHRSdW5BdD86IG51bWJlciB8IG51bGxcbiAgbGFzdFJ1bkF0PzogbnVtYmVyIHwgbnVsbFxuICBydW5Db3VudD86IG51bWJlclxufVxuXG4vKiogXHU1QjlFXHU0RjUzXHU0RUQzXHU1RTkzXHVGRjFBYWdlbnQtbG9vcCBcdTUxODVcdTU1MkZcdTRFMDBcdTgwRkRcdTY1MzkgSm9iIC8gU3Vic2NyaXB0aW9uIC8gU2NoZWR1bGVyIFx1NzY4NFx1NTczMFx1NjVCOVx1MzAwMiAqL1xuZXhwb3J0IGludGVyZmFjZSBFbnRpdHlTdG9yZSB7XG4gIC8qKiBcdTUxNjhcdTkwRThcdTRFRkJcdTUyQTFcdUZGMDhcdTYzMDlcdTUyMUJcdTVFRkFcdTk4N0FcdTVFOEZcdUZGMDlcdTMwMDIgKi9cbiAgam9icygpOiBKb2JbXVxuICAvKiogXHU2MzA5IGlkIFx1NTNENlx1NEVGQlx1NTJBMVx1RkYxQlx1NEUwRFx1NUI1OFx1NTcyOFx1OEZENFx1NTZERSBudWxsXHUzMDAyICovXG4gIGpvYihpZDogc3RyaW5nKTogSm9iIHwgbnVsbFxuICAvKiogXHU2NUIwXHU1RUZBXHU0RUZCXHU1MkExXHUzMDAyICovXG4gIGNyZWF0ZUpvYihpbnB1dDogQ3JlYXRlSm9iSW5wdXQpOiBKb2JcbiAgLyoqIFx1NjZGNFx1NjVCMFx1NEVGQlx1NTJBMVx1RkYxQlx1NEUwRFx1NUI1OFx1NTcyOFx1OEZENFx1NTZERSBudWxsXHUzMDAyXHU0RUZCXHU1MkExXHU4RjZDXHU1MTY1IGRvbmUvc3RvcHBlZCBcdTY1RjZcdTRGMUFcdTdFQTdcdTgwNTRcdTUxNzNcdTk1RURcdTUxNzZcdThCQTJcdTk2MDVcdTRFMEVcdTVCOUFcdTY1RjZcdTMwMDIgKi9cbiAgdXBkYXRlSm9iKGlkOiBzdHJpbmcsIHBhdGNoOiBVcGRhdGVKb2JJbnB1dCk6IFVwZGF0ZUpvYlJlc3VsdCB8IG51bGxcbiAgLyoqIFx1NTE3M1x1ODA1NFx1NEVGQlx1NTJBMVx1NjYyRlx1NTQyNlx1NURGMlx1N0VEM1x1Njc1Rlx1RkYwOGRvbmUgLyBzdG9wcGVkIFx1NjIxNlx1NEVGQlx1NTJBMVx1NEUwRFx1NUI1OFx1NTcyOFx1RkYwOVx1RkYxQmpvYklkIFx1NEUzQSBudWxsIFx1NjVGNlx1OEZENFx1NTZERSBmYWxzZVx1MzAwMiAqL1xuICBqb2JFbmRlZChqb2JJZDogc3RyaW5nIHwgbnVsbCk6IGJvb2xlYW5cbiAgLyoqIFx1NUY4MFx1NEVGQlx1NTJBMVx1NzY4NFx1OEQyNlx1NjcyQ1x1OTFDQ1x1OEZGRFx1NTJBMFx1NEUwMFx1Njc2MVx1NURFNVx1NTE3N1x1NjI2N1x1ODg0Q1x1OEJCMFx1NUY1NVx1RkYxQlx1NEVGQlx1NTJBMVx1NEUwRFx1NUI1OFx1NTcyOFx1NjVGNlx1OTc1OVx1OUVEOFx1NUZGRFx1NzU2NVx1MzAwMiAqL1xuICBhZGRUb29sUmVzdWx0KGpvYklkOiBzdHJpbmcsIHJlc3VsdDogVG9vbEV4ZWN1dGlvblJlc3VsdCk6IHZvaWRcbiAgLyoqIFx1NTE2OFx1OTBFOFx1OEJBMlx1OTYwNVx1RkYwOFx1NjMwOVx1NTIxQlx1NUVGQVx1OTg3QVx1NUU4Rlx1RkYwOVx1MzAwMiAqL1xuICBzdWJzY3JpcHRpb25zKCk6IFN1YnNjcmlwdGlvbltdXG4gIC8qKiBcdTYzMDkgaWQgXHU1M0Q2XHU4QkEyXHU5NjA1XHVGRjFCXHU0RTBEXHU1QjU4XHU1NzI4XHU4RkQ0XHU1NkRFIG51bGxcdTMwMDIgKi9cbiAgc3Vic2NyaXB0aW9uKGlkOiBzdHJpbmcpOiBTdWJzY3JpcHRpb24gfCBudWxsXG4gIC8qKiBcdTY1QjBcdTVFRkFcdThCQTJcdTk2MDVcdTMwMDIgKi9cbiAgY3JlYXRlU3Vic2NyaXB0aW9uKGlucHV0OiBDcmVhdGVTdWJzY3JpcHRpb25JbnB1dCk6IFN1YnNjcmlwdGlvblxuICAvKiogXHU2NkY0XHU2NUIwXHU4QkEyXHU5NjA1XHVGRjFCXHU0RTBEXHU1QjU4XHU1NzI4XHU4RkQ0XHU1NkRFIG51bGxcdTMwMDIgKi9cbiAgdXBkYXRlU3Vic2NyaXB0aW9uKGlkOiBzdHJpbmcsIHBhdGNoOiBQYXJ0aWFsPFBpY2s8U3Vic2NyaXB0aW9uLCAnc3RhdHVzJyB8ICd0cmlnZ2VyZWRDb3VudCcgfCAnbGFzdFRyaWdnZXJlZEF0Jz4+KTogU3Vic2NyaXB0aW9uIHwgbnVsbFxuICAvKiogXHU1MTY4XHU5MEU4XHU1QjlBXHU2NUY2XHVGRjA4XHU2MzA5XHU1MjFCXHU1RUZBXHU5ODdBXHU1RThGXHVGRjA5XHUzMDAyICovXG4gIHNjaGVkdWxlcnMoKTogU2NoZWR1bGVyW11cbiAgLyoqIFx1NjMwOSBpZCBcdTUzRDZcdTVCOUFcdTY1RjZcdUZGMUJcdTRFMERcdTVCNThcdTU3MjhcdThGRDRcdTU2REUgbnVsbFx1MzAwMiAqL1xuICBzY2hlZHVsZXIoaWQ6IHN0cmluZyk6IFNjaGVkdWxlciB8IG51bGxcbiAgLyoqIFx1NjVCMFx1NUVGQVx1NUI5QVx1NjVGNlx1MzAwMiAqL1xuICBjcmVhdGVTY2hlZHVsZXIoaW5wdXQ6IENyZWF0ZVNjaGVkdWxlcklucHV0KTogU2NoZWR1bGVyXG4gIC8qKiBcdTY2RjRcdTY1QjBcdTVCOUFcdTY1RjZcdUZGMUJcdTRFMERcdTVCNThcdTU3MjhcdThGRDRcdTU2REUgbnVsbFx1MzAwMiAqL1xuICB1cGRhdGVTY2hlZHVsZXIoaWQ6IHN0cmluZywgcGF0Y2g6IFVwZGF0ZVNjaGVkdWxlcklucHV0KTogU2NoZWR1bGVyIHwgbnVsbFxuICAvKiogXHU2RTA1XHU3QTdBXHU1MTY4XHU5MEU4XHU1QjlFXHU0RjUzXHVGRjA4XHU5NzYyXHU2NzdGXHUzMDBDXHU5MUNEXHU3RjZFXHU2QTIxXHU2MkRGXHUzMDBEXHU3NTI4XHVGRjA5XHUzMDAyICovXG4gIHJlc2V0KCk6IHZvaWRcbn1cblxuLyoqXG4gKiBcdTVFRkFcdTRFMDBcdTRFMkFcdTUxODVcdTVCNThcdTYwMDFcdTVCOUVcdTRGNTNcdTRFRDNcdTVFOTNcdTMwMDJcbiAqIEBwYXJhbSBub3cgXHU2NUY2XHU5NDlGXHVGRjA4XHU2RDRCXHU4QkQ1XHU1M0VGXHU2Q0U4XHU1MTY1XHU1MDQ3XHU2NUY2XHU5NDlGXHVGRjA5XHUzMDAyXG4gKiBAcmV0dXJucyBcdTRFRDNcdTVFOTNcdTVCOUVcdTRGOEJcdTMwMDJcbiAqL1xuZXhwb3J0IGludGVyZmFjZSBTdG9yZWRFbnRpdGllcyB7XG4gIGpvYnM6IEpvYltdXG4gIHN1YnNjcmlwdGlvbnM6IFN1YnNjcmlwdGlvbltdXG4gIHNjaGVkdWxlcnM6IFNjaGVkdWxlcltdXG59XG5cbmV4cG9ydCBmdW5jdGlvbiBjcmVhdGVTdG9yZShub3c6ICgpID0+IG51bWJlciwgaW5pdGlhbD86IFN0b3JlZEVudGl0aWVzKTogRW50aXR5U3RvcmUge1xuICAvKiogXHU1MTY4XHU5MEU4XHU0RUZCXHU1MkExXHVGRjBDXHU0RkREXHU2MzAxXHU1MjFCXHU1RUZBXHU5ODdBXHU1RThGXHUzMDAyICovXG4gIGxldCBqb2JMaXN0OiBKb2JbXSA9IGluaXRpYWw/LmpvYnMgPz8gW11cbiAgLyoqIFx1NTE2OFx1OTBFOFx1OEJBMlx1OTYwNVx1RkYwQ1x1NEZERFx1NjMwMVx1NTIxQlx1NUVGQVx1OTg3QVx1NUU4Rlx1MzAwMiAqL1xuICBsZXQgc3Vic2NyaXB0aW9uTGlzdDogU3Vic2NyaXB0aW9uW10gPSBpbml0aWFsPy5zdWJzY3JpcHRpb25zID8/IFtdXG4gIC8qKiBcdTUxNjhcdTkwRThcdTVCOUFcdTY1RjZcdUZGMENcdTRGRERcdTYzMDFcdTUyMUJcdTVFRkFcdTk4N0FcdTVFOEZcdTMwMDIgKi9cbiAgbGV0IHNjaGVkdWxlckxpc3Q6IFNjaGVkdWxlcltdID0gaW5pdGlhbD8uc2NoZWR1bGVycyA/PyBbXVxuICAvKiogam9iIFx1NzY4NFx1ODFFQVx1NTg5RVx1NUU4Rlx1NTNGN1x1MzAwMiAqL1xuICBsZXQgam9iU2VxID0gam9iTGlzdC5yZWR1Y2UoKG1heCwgaXRlbSkgPT4gTWF0aC5tYXgobWF4LCBOdW1iZXIoaXRlbS5pZC5zcGxpdCgnLScpWzFdKSksIDApXG4gIC8qKiBzdWJzY3JpcHRpb24gXHU3Njg0XHU4MUVBXHU1ODlFXHU1RThGXHU1M0Y3XHUzMDAyICovXG4gIGxldCBzdWJzY3JpcHRpb25TZXEgPSBzdWJzY3JpcHRpb25MaXN0LnJlZHVjZSgobWF4LCBpdGVtKSA9PiBNYXRoLm1heChtYXgsIE51bWJlcihpdGVtLmlkLnNwbGl0KCctJylbMV0pKSwgMClcbiAgLyoqIHNjaGVkdWxlciBcdTc2ODRcdTgxRUFcdTU4OUVcdTVFOEZcdTUzRjdcdTMwMDIgKi9cbiAgbGV0IHNjaGVkdWxlclNlcSA9IHNjaGVkdWxlckxpc3QucmVkdWNlKChtYXgsIGl0ZW0pID0+IE1hdGgubWF4KG1heCwgTnVtYmVyKGl0ZW0uaWQuc3BsaXQoJy0nKVsxXSkpLCAwKVxuXG4gIHJldHVybiB7XG4gICAgam9icygpIHtcbiAgICAgIHJldHVybiBqb2JMaXN0XG4gICAgfSxcblxuICAgIGpvYihpZCkge1xuICAgICAgcmV0dXJuIGpvYkxpc3QuZmluZCgoam9iKSA9PiBqb2IuaWQgPT09IGlkKSA/PyBudWxsXG4gICAgfSxcblxuICAgIGNyZWF0ZUpvYihpbnB1dCkge1xuICAgICAgY29uc3QgYXQgPSBub3coKVxuICAgICAgY29uc3Qgam9iOiBKb2IgPSB7XG4gICAgICAgIGlkOiBgam9iLSR7Kytqb2JTZXF9YCxcbiAgICAgICAgbmFtZTogaW5wdXQubmFtZT8udHJpbSgpIHx8ICdcdTY3MkFcdTU0N0RcdTU0MERcdTRFRkJcdTUyQTEnLFxuICAgICAgICBkZXNjcmlwdGlvbjogaW5wdXQuZGVzY3JpcHRpb24gPz8gJycsXG4gICAgICAgIGFic3RyYWN0OiBpbnB1dC5hYnN0cmFjdCA/PyAnJyxcbiAgICAgICAgc3RhdGU6IGlucHV0LnN0YXRlID8/ICduZWVkc19pbmZvJyxcbiAgICAgICAgdG9vbEV4ZWN1dGlvblJlc3VsdHM6IFtdLFxuICAgICAgICBjcmVhdGVkQXQ6IGF0LFxuICAgICAgICB1cGRhdGVkQXQ6IGF0LFxuICAgICAgfVxuICAgICAgam9iTGlzdC5wdXNoKGpvYilcbiAgICAgIHJldHVybiBqb2JcbiAgICB9LFxuXG4gICAgdXBkYXRlSm9iKGlkLCBwYXRjaCkge1xuICAgICAgY29uc3Qgam9iID0gam9iTGlzdC5maW5kKChpdGVtKSA9PiBpdGVtLmlkID09PSBpZClcbiAgICAgIGlmICgham9iKSByZXR1cm4gbnVsbFxuICAgICAgLy8gXHU4QkIwXHU1RjU1XHU4RkMxXHU3OUZCXHU1MjREXHU3Njg0XHU3MkI2XHU2MDAxXHVGRjFBXHU1M0VBXHU2NzA5XHUzMDBDXHU2RDNCXHU4REMzIFx1MjE5MiBcdTdFQzhcdTYwMDFcdTMwMERcdTkwQTNcdTRFMDBcdTZCMjFcdTYyNERcdTdFQTdcdTgwNTRcdUZGMENcdTkxQ0RcdTU5MERcdTdGNkVcdTdFQzhcdTYwMDFcdTRFMERcdTRGMUFcdTkxQ0RcdTU5MERcdTUxNzNcdTVCNTBcdTVCOUVcdTRGNTNcbiAgICAgIGNvbnN0IHdhc1Rlcm1pbmFsID0gaXNKb2JUZXJtaW5hbChqb2Iuc3RhdGUpXG4gICAgICBpZiAocGF0Y2gubmFtZSAhPT0gdW5kZWZpbmVkKSBqb2IubmFtZSA9IHBhdGNoLm5hbWUudHJpbSgpIHx8IGpvYi5uYW1lXG4gICAgICBpZiAocGF0Y2guZGVzY3JpcHRpb24gIT09IHVuZGVmaW5lZCkgam9iLmRlc2NyaXB0aW9uID0gcGF0Y2guZGVzY3JpcHRpb25cbiAgICAgIGlmIChwYXRjaC5hYnN0cmFjdCAhPT0gdW5kZWZpbmVkKSBqb2IuYWJzdHJhY3QgPSBwYXRjaC5hYnN0cmFjdFxuICAgICAgaWYgKHBhdGNoLnN0YXRlICE9PSB1bmRlZmluZWQpIGpvYi5zdGF0ZSA9IHBhdGNoLnN0YXRlXG4gICAgICBqb2IudXBkYXRlZEF0ID0gbm93KClcblxuICAgICAgY29uc3QgY2xvc2VkOiBDbG9zZWRFbnRpdGllcyA9IHsgc3Vic2NyaXB0aW9uczogW10sIHNjaGVkdWxlcnM6IFtdIH1cbiAgICAgIGlmICghd2FzVGVybWluYWwgJiYgaXNKb2JUZXJtaW5hbChqb2Iuc3RhdGUpKSB7XG4gICAgICAgIC8vIFx1NEVGQlx1NTJBMVx1N0VEM1x1Njc1Rlx1RkYxQVx1OEJFNVx1NEVGQlx1NTJBMVx1NTQwRFx1NEUwQlx1NzY4NFx1NkQzQlx1OERDM1x1OEJBMlx1OTYwNVx1NEUwRVx1NUI5QVx1NjVGNlx1NEUwMFx1NUU3Nlx1NTE3M1x1OTVFRFx1RkYwOFx1NUI5QVx1NjVGNlx1OEZEOFx1ODk4MVx1NkUwNVx1NjM4OSBuZXh0UnVuQXRcdUZGMENcdTkwN0ZcdTUxNERcdTdFRTdcdTdFRURcdTRFMEFcdTVGMjZcdUZGMDlcbiAgICAgICAgZm9yIChjb25zdCBzdWJzY3JpcHRpb24gb2Ygc3Vic2NyaXB0aW9uTGlzdCkge1xuICAgICAgICAgIGlmIChzdWJzY3JpcHRpb24uam9iSWQgIT09IGlkIHx8IHN1YnNjcmlwdGlvbi5zdGF0dXMgIT09ICdhY3RpdmUnKSBjb250aW51ZVxuICAgICAgICAgIHN1YnNjcmlwdGlvbi5zdGF0dXMgPSAnZW5kZWQnXG4gICAgICAgICAgY2xvc2VkLnN1YnNjcmlwdGlvbnMucHVzaChzdWJzY3JpcHRpb24uaWQpXG4gICAgICAgIH1cbiAgICAgICAgZm9yIChjb25zdCBzY2hlZHVsZXIgb2Ygc2NoZWR1bGVyTGlzdCkge1xuICAgICAgICAgIGlmIChzY2hlZHVsZXIuam9iSWQgIT09IGlkIHx8IHNjaGVkdWxlci5zdGF0dXMgIT09ICdhY3RpdmUnKSBjb250aW51ZVxuICAgICAgICAgIHNjaGVkdWxlci5zdGF0dXMgPSAnZW5kZWQnXG4gICAgICAgICAgc2NoZWR1bGVyLm5leHRSdW5BdCA9IG51bGxcbiAgICAgICAgICBjbG9zZWQuc2NoZWR1bGVycy5wdXNoKHNjaGVkdWxlci5pZClcbiAgICAgICAgfVxuICAgICAgfVxuICAgICAgcmV0dXJuIHsgam9iLCBjbG9zZWQgfVxuICAgIH0sXG5cbiAgICBqb2JFbmRlZChqb2JJZCkge1xuICAgICAgaWYgKCFqb2JJZCkgcmV0dXJuIGZhbHNlXG4gICAgICBjb25zdCBqb2IgPSBqb2JMaXN0LmZpbmQoKGl0ZW0pID0+IGl0ZW0uaWQgPT09IGpvYklkKVxuICAgICAgLy8gXHU0RUZCXHU1MkExXHU1REYyXHU4OEFCXHU1NkRFXHU2NTM2XHVGRjA4XHU0RTBEXHU1QjU4XHU1NzI4XHVGRjA5XHU0RTVGXHU2MzA5XHU1REYyXHU3RUQzXHU2NzVGXHU1OTA0XHU3NDA2XHVGRjBDXHU5NjMyXHU2QjYyXHU1QjY0XHU1MTNGXHU1QjlFXHU0RjUzXHU0RTAwXHU3NkY0XHU4OUU2XHU1M0QxXG4gICAgICByZXR1cm4gam9iID09PSB1bmRlZmluZWQgfHwgaXNKb2JUZXJtaW5hbChqb2Iuc3RhdGUpXG4gICAgfSxcblxuICAgIGFkZFRvb2xSZXN1bHQoam9iSWQsIHJlc3VsdCkge1xuICAgICAgY29uc3Qgam9iID0gam9iTGlzdC5maW5kKChpdGVtKSA9PiBpdGVtLmlkID09PSBqb2JJZClcbiAgICAgIGlmICgham9iKSByZXR1cm5cbiAgICAgIGpvYi50b29sRXhlY3V0aW9uUmVzdWx0cy5wdXNoKHJlc3VsdClcbiAgICAgIGpvYi51cGRhdGVkQXQgPSBub3coKVxuICAgIH0sXG5cbiAgICBzdWJzY3JpcHRpb25zKCkge1xuICAgICAgcmV0dXJuIHN1YnNjcmlwdGlvbkxpc3RcbiAgICB9LFxuXG4gICAgc3Vic2NyaXB0aW9uKGlkKSB7XG4gICAgICByZXR1cm4gc3Vic2NyaXB0aW9uTGlzdC5maW5kKChpdGVtKSA9PiBpdGVtLmlkID09PSBpZCkgPz8gbnVsbFxuICAgIH0sXG5cbiAgICBjcmVhdGVTdWJzY3JpcHRpb24oaW5wdXQpIHtcbiAgICAgIGNvbnN0IHN1YnNjcmlwdGlvbjogU3Vic2NyaXB0aW9uID0ge1xuICAgICAgICBpZDogYHN1Yi0keysrc3Vic2NyaXB0aW9uU2VxfWAsXG4gICAgICAgIHRpdGxlOiBpbnB1dC50aXRsZSxcbiAgICAgICAgam9iSWQ6IGlucHV0LmpvYklkLFxuICAgICAgICBzY29wZTogaW5wdXQuc2NvcGUsXG4gICAgICAgIHRyaWdnZXI6IGlucHV0LnRyaWdnZXIsXG4gICAgICAgIG9uY2U6IGlucHV0Lm9uY2UsXG4gICAgICAgIHRyaWdnZXJBY3Rpb246IGlucHV0LnRyaWdnZXJBY3Rpb24sXG4gICAgICAgIHN0YXR1czogJ2FjdGl2ZScsXG4gICAgICAgIHRyaWdnZXJlZENvdW50OiAwLFxuICAgICAgICBsYXN0VHJpZ2dlcmVkQXQ6IG51bGwsXG4gICAgICAgIGNyZWF0ZWRBdDogbm93KCksXG4gICAgICB9XG4gICAgICBzdWJzY3JpcHRpb25MaXN0LnB1c2goc3Vic2NyaXB0aW9uKVxuICAgICAgcmV0dXJuIHN1YnNjcmlwdGlvblxuICAgIH0sXG5cbiAgICB1cGRhdGVTdWJzY3JpcHRpb24oaWQsIHBhdGNoKSB7XG4gICAgICBjb25zdCBzdWJzY3JpcHRpb24gPSBzdWJzY3JpcHRpb25MaXN0LmZpbmQoKGl0ZW0pID0+IGl0ZW0uaWQgPT09IGlkKVxuICAgICAgaWYgKCFzdWJzY3JpcHRpb24pIHJldHVybiBudWxsXG4gICAgICBpZiAocGF0Y2guc3RhdHVzICE9PSB1bmRlZmluZWQpIHN1YnNjcmlwdGlvbi5zdGF0dXMgPSBwYXRjaC5zdGF0dXNcbiAgICAgIGlmIChwYXRjaC50cmlnZ2VyZWRDb3VudCAhPT0gdW5kZWZpbmVkKSBzdWJzY3JpcHRpb24udHJpZ2dlcmVkQ291bnQgPSBwYXRjaC50cmlnZ2VyZWRDb3VudFxuICAgICAgaWYgKHBhdGNoLmxhc3RUcmlnZ2VyZWRBdCAhPT0gdW5kZWZpbmVkKSBzdWJzY3JpcHRpb24ubGFzdFRyaWdnZXJlZEF0ID0gcGF0Y2gubGFzdFRyaWdnZXJlZEF0XG4gICAgICByZXR1cm4gc3Vic2NyaXB0aW9uXG4gICAgfSxcblxuICAgIHNjaGVkdWxlcnMoKSB7XG4gICAgICByZXR1cm4gc2NoZWR1bGVyTGlzdFxuICAgIH0sXG5cbiAgICBzY2hlZHVsZXIoaWQpIHtcbiAgICAgIHJldHVybiBzY2hlZHVsZXJMaXN0LmZpbmQoKGl0ZW0pID0+IGl0ZW0uaWQgPT09IGlkKSA/PyBudWxsXG4gICAgfSxcblxuICAgIGNyZWF0ZVNjaGVkdWxlcihpbnB1dCkge1xuICAgICAgY29uc3Qgc2NoZWR1bGVyOiBTY2hlZHVsZXIgPSB7XG4gICAgICAgIGlkOiBgc2NoLSR7KytzY2hlZHVsZXJTZXF9YCxcbiAgICAgICAgdGl0bGU6IGlucHV0LnRpdGxlLFxuICAgICAgICBqb2JJZDogaW5wdXQuam9iSWQsXG4gICAgICAgIHRyaWdnZXI6IGlucHV0LnRyaWdnZXIsXG4gICAgICAgIHRyaWdnZXJBY3Rpb246IGlucHV0LnRyaWdnZXJBY3Rpb24sXG4gICAgICAgIHN0YXR1czogJ2FjdGl2ZScsXG4gICAgICAgIG5leHRSdW5BdDogaW5wdXQubmV4dFJ1bkF0LFxuICAgICAgICBsYXN0UnVuQXQ6IG51bGwsXG4gICAgICAgIHJ1bkNvdW50OiAwLFxuICAgICAgICBjcmVhdGVkQXQ6IG5vdygpLFxuICAgICAgfVxuICAgICAgc2NoZWR1bGVyTGlzdC5wdXNoKHNjaGVkdWxlcilcbiAgICAgIHJldHVybiBzY2hlZHVsZXJcbiAgICB9LFxuXG4gICAgdXBkYXRlU2NoZWR1bGVyKGlkLCBwYXRjaCkge1xuICAgICAgY29uc3Qgc2NoZWR1bGVyID0gc2NoZWR1bGVyTGlzdC5maW5kKChpdGVtKSA9PiBpdGVtLmlkID09PSBpZClcbiAgICAgIGlmICghc2NoZWR1bGVyKSByZXR1cm4gbnVsbFxuICAgICAgaWYgKHBhdGNoLnN0YXR1cyAhPT0gdW5kZWZpbmVkKSBzY2hlZHVsZXIuc3RhdHVzID0gcGF0Y2guc3RhdHVzXG4gICAgICBpZiAocGF0Y2gubmV4dFJ1bkF0ICE9PSB1bmRlZmluZWQpIHNjaGVkdWxlci5uZXh0UnVuQXQgPSBwYXRjaC5uZXh0UnVuQXRcbiAgICAgIGlmIChwYXRjaC5sYXN0UnVuQXQgIT09IHVuZGVmaW5lZCkgc2NoZWR1bGVyLmxhc3RSdW5BdCA9IHBhdGNoLmxhc3RSdW5BdFxuICAgICAgaWYgKHBhdGNoLnJ1bkNvdW50ICE9PSB1bmRlZmluZWQpIHNjaGVkdWxlci5ydW5Db3VudCA9IHBhdGNoLnJ1bkNvdW50XG4gICAgICByZXR1cm4gc2NoZWR1bGVyXG4gICAgfSxcblxuICAgIHJlc2V0KCkge1xuICAgICAgam9iTGlzdCA9IFtdXG4gICAgICBzdWJzY3JpcHRpb25MaXN0ID0gW11cbiAgICAgIHNjaGVkdWxlckxpc3QgPSBbXVxuICAgICAgam9iU2VxID0gMFxuICAgICAgc3Vic2NyaXB0aW9uU2VxID0gMFxuICAgICAgc2NoZWR1bGVyU2VxID0gMFxuICAgIH0sXG4gIH1cbn1cbiIsICIvLyBMdW1hIFx1MDBCNyBcdTY3MDBcdTVDMEYgY3JvbiBcdTg5RTNcdTY3OTBcdTU2NjhcdUZGMDhcdTUyMDZcdTk0OUZcdTdFQTdcdUZGMEM1IFx1NkJCNVx1RkYxQVx1NTIwNiBcdTY1RjYgXHU2NUU1IFx1NjcwOCBcdTU0NjhcdUZGMDlcdTMwMDJcclxuLy9cclxuLy8gXHU1M0VBXHU2NTJGXHU2MzAxXHU4QzAzXHU4QkQ1XHU5NzAwXHU4OTgxXHU3Njg0XHU4QkVEXHU2Q0Q1XHVGRjFBKlx1MzAwMVx1NjU3MFx1NUI1N1x1MzAwMWEtYlx1MzAwMSovblx1MzAwMWEtYi9uXHUzMDAxXHU5MDE3XHU1M0Y3XHU1MjE3XHU4ODY4XHVGRjFCXHU1NDY4IDAtNlx1RkYwOFx1NTQ2OFx1NjVFNT0wXHVGRjBDXHU0RTVGXHU2M0E1XHU1M0Q3IDdcdUZGMDlcdTMwMDJcclxuLy8gXHU2NUY2XHU1MzNBXHU2MzA5XHU1NkZBXHU1QjlBXHU1MDRGXHU3OUZCXHU2MzYyXHU3Qjk3XHVGRjFBXHU0RTJEXHU1NkZEXHU2NUUwXHU1OTBGXHU0RUU0XHU2NUY2XHVGRjBDXHU1M0Q2XHU0RTAwXHU2QjIxXHU1MDRGXHU3OUZCXHU1MzczXHU1M0VGXHVGRjFCXHU1QkY5IERTVCBcdTY1RjZcdTUzM0FcdTRGMUFcdTU3MjhcdTYyN0VcdTUyMzBcdTUwMTlcdTkwMDlcdTU0MEVcdTUxOERcdTY4MjFcdTZCNjNcdTRFMDBcdTZCMjFcdTMwMDJcclxuXHJcbi8qKiBcdTlFRDhcdThCQTRcdTY1RjZcdTUzM0FcdUZGMDhcdTRFMEVcdTVCQkZcdTRFM0JcdThGRDBcdTg4NENcdTczQUZcdTU4ODNcdTRFMDBcdTgxRjRcdUZGMDlcdTMwMDIgKi9cclxuZXhwb3J0IGNvbnN0IERFRkFVTFRfVElNRVpPTkUgPSAnQXNpYS9TaGFuZ2hhaSdcclxuXHJcbi8qKiBcdTRFMDBcdTUyMDZcdTk0OUZcdTc2ODRcdTZCRUJcdTc5RDJcdTY1NzBcdTMwMDIgKi9cclxuY29uc3QgTUlOVVRFID0gNjBfMDAwXHJcblxyXG4vKiogXHU2NzAwXHU1OTFBXHU1NDExXHU1NDBFXHU2MjdFXHU1OTFBXHU1QzExXHU1OTI5XHVGRjA4XHU4OTg2XHU3NkQ2XHU5NUYwXHU1RTc0IDIgXHU2NzA4IDI5IFx1NjVFNVx1N0I0OVx1N0EwMFx1NzU4Rlx1Njc2MVx1NEVGNlx1RkYwOVx1MzAwMiAqL1xyXG5jb25zdCBNQVhfTE9PS0FIRUFEX0RBWVMgPSAzNjYgKiA1XHJcblxyXG4vKiogXHU4OUUzXHU2NzkwXHU1NDBFXHU3Njg0IGNyb24gXHU4ODY4XHU4RkJFXHU1RjBGXHVGRjA4XHU1NDA0XHU1QjU3XHU2QkI1XHU5MEZEXHU2NjJGXHU1M0Q2XHU1MDNDXHU5NkM2XHU1NDA4XHVGRjA5XHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgQ3JvblNwZWMge1xyXG4gIC8qKiBcdTUyMDZcdTk0OUZcdUZGMDgwLTU5XHVGRjA5XHUzMDAyICovXHJcbiAgbWludXRlczogU2V0PG51bWJlcj5cclxuICAvKiogXHU1QzBGXHU2NUY2XHVGRjA4MC0yM1x1RkYwOVx1MzAwMiAqL1xyXG4gIGhvdXJzOiBTZXQ8bnVtYmVyPlxyXG4gIC8qKiBcdTY1RTVcdUZGMDgxLTMxXHVGRjA5XHUzMDAyICovXHJcbiAgZGF5czogU2V0PG51bWJlcj5cclxuICAvKiogXHU2NzA4XHVGRjA4MS0xMlx1RkYwOVx1MzAwMiAqL1xyXG4gIG1vbnRoczogU2V0PG51bWJlcj5cclxuICAvKiogXHU1NDY4XHVGRjA4MC02XHVGRjBDXHU1NDY4XHU2NUU1PTBcdUZGMDlcdTMwMDIgKi9cclxuICB3ZWVrZGF5czogU2V0PG51bWJlcj5cclxuICAvKiogXHU2NUU1XHU1QjU3XHU2QkI1XHU2NjJGXHU1NDI2XHU4OEFCXHU5NjUwXHU1MjM2XHVGRjA4XHU0RTBEXHU2NjJGICpcdUZGMDlcdTMwMDIgKi9cclxuICBkYXlSZXN0cmljdGVkOiBib29sZWFuXHJcbiAgLyoqIFx1NTQ2OFx1NUI1N1x1NkJCNVx1NjYyRlx1NTQyNlx1ODhBQlx1OTY1MFx1NTIzNlx1RkYwOFx1NEUwRFx1NjYyRiAqXHVGRjA5XHUzMDAyICovXHJcbiAgd2Vla2RheVJlc3RyaWN0ZWQ6IGJvb2xlYW5cclxufVxyXG5cclxuLyoqXHJcbiAqIFx1ODlFM1x1Njc5MCA1IFx1NkJCNSBjcm9uIFx1ODg2OFx1OEZCRVx1NUYwRlx1MzAwMlxyXG4gKiBAcGFyYW0gZXhwcmVzc2lvbiBcdTVGNjJcdTU5ODIgXCIqXFwvNSA5LTE4ICogKiAxLTVcIlx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTg5RTNcdTY3OTBcdTdFRDNcdTY3OUNcdUZGMUJcdThCRURcdTZDRDVcdTRFMERcdTU0MDhcdTZDRDVcdThGRDRcdTU2REUgbnVsbFx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIHBhcnNlQ3JvbihleHByZXNzaW9uOiBzdHJpbmcpOiBDcm9uU3BlYyB8IG51bGwge1xyXG4gIGNvbnN0IGZpZWxkcyA9IGV4cHJlc3Npb24udHJpbSgpLnNwbGl0KC9cXHMrLylcclxuICBpZiAoZmllbGRzLmxlbmd0aCAhPT0gNSkgcmV0dXJuIG51bGxcclxuICBjb25zdCBbbWludXRlVGV4dCwgaG91clRleHQsIGRheVRleHQsIG1vbnRoVGV4dCwgd2Vla2RheVRleHRdID0gZmllbGRzXHJcbiAgaWYgKCFtaW51dGVUZXh0IHx8ICFob3VyVGV4dCB8fCAhZGF5VGV4dCB8fCAhbW9udGhUZXh0IHx8ICF3ZWVrZGF5VGV4dCkgcmV0dXJuIG51bGxcclxuXHJcbiAgY29uc3QgbWludXRlcyA9IHBhcnNlRmllbGQobWludXRlVGV4dCwgMCwgNTkpXHJcbiAgY29uc3QgaG91cnMgPSBwYXJzZUZpZWxkKGhvdXJUZXh0LCAwLCAyMylcclxuICBjb25zdCBkYXlzID0gcGFyc2VGaWVsZChkYXlUZXh0LCAxLCAzMSlcclxuICBjb25zdCBtb250aHMgPSBwYXJzZUZpZWxkKG1vbnRoVGV4dCwgMSwgMTIpXHJcbiAgY29uc3QgcmF3V2Vla2RheXMgPSBwYXJzZUZpZWxkKHdlZWtkYXlUZXh0LCAwLCA3KVxyXG4gIGlmICghbWludXRlcyB8fCAhaG91cnMgfHwgIWRheXMgfHwgIW1vbnRocyB8fCAhcmF3V2Vla2RheXMpIHJldHVybiBudWxsXHJcblxyXG4gIGNvbnN0IHdlZWtkYXlzID0gbmV3IFNldDxudW1iZXI+KClcclxuICBmb3IgKGNvbnN0IHZhbHVlIG9mIHJhd1dlZWtkYXlzKSB3ZWVrZGF5cy5hZGQodmFsdWUgPT09IDcgPyAwIDogdmFsdWUpXHJcblxyXG4gIHJldHVybiB7XHJcbiAgICBtaW51dGVzLFxyXG4gICAgaG91cnMsXHJcbiAgICBkYXlzLFxyXG4gICAgbW9udGhzLFxyXG4gICAgd2Vla2RheXMsXHJcbiAgICBkYXlSZXN0cmljdGVkOiBkYXlUZXh0ICE9PSAnKicsXHJcbiAgICB3ZWVrZGF5UmVzdHJpY3RlZDogd2Vla2RheVRleHQgIT09ICcqJyxcclxuICB9XHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTg5RTNcdTY3OTBcdTUzNTVcdTRFMkFcdTVCNTdcdTZCQjVcdTRFM0FcdTUzRDZcdTUwM0NcdTk2QzZcdTU0MDhcdTMwMDJcclxuICogQHBhcmFtIHRleHQgXHU1QjU3XHU2QkI1XHU1MzlGXHU2NTg3XHVGRjBDXHU0RjhCXHU1OTgyIFwiMS01LzIsOVwiXHUzMDAyXHJcbiAqIEBwYXJhbSBtaW4gXHU1MTQxXHU4QkI4XHU3Njg0XHU2NzAwXHU1QzBGXHU1MDNDXHUzMDAyXHJcbiAqIEBwYXJhbSBtYXggXHU1MTQxXHU4QkI4XHU3Njg0XHU2NzAwXHU1OTI3XHU1MDNDXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NTNENlx1NTAzQ1x1OTZDNlx1NTQwOFx1RkYxQlx1OEQ4QVx1NzU0Q1x1NjIxNlx1OEJFRFx1NkNENVx1OTUxOVx1OEJFRlx1OEZENFx1NTZERSBudWxsXHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiBwYXJzZUZpZWxkKHRleHQ6IHN0cmluZywgbWluOiBudW1iZXIsIG1heDogbnVtYmVyKTogU2V0PG51bWJlcj4gfCBudWxsIHtcclxuICBjb25zdCB2YWx1ZXMgPSBuZXcgU2V0PG51bWJlcj4oKVxyXG4gIGZvciAoY29uc3QgcGFydCBvZiB0ZXh0LnNwbGl0KCcsJykpIHtcclxuICAgIGlmIChwYXJ0ID09PSAnJykgcmV0dXJuIG51bGxcclxuICAgIGNvbnN0IHNlZ21lbnRzID0gcGFydC5zcGxpdCgnLycpXHJcbiAgICBpZiAoc2VnbWVudHMubGVuZ3RoID4gMikgcmV0dXJuIG51bGxcclxuICAgIGNvbnN0IHJhbmdlVGV4dCA9IHNlZ21lbnRzWzBdID8/ICcnXHJcbiAgICBjb25zdCBzdGVwVGV4dCA9IHNlZ21lbnRzWzFdXHJcbiAgICBpZiAoc3RlcFRleHQgIT09IHVuZGVmaW5lZCAmJiAhL15cXGQrJC8udGVzdChzdGVwVGV4dCkpIHJldHVybiBudWxsXHJcbiAgICBjb25zdCBzdGVwID0gc3RlcFRleHQgPT09IHVuZGVmaW5lZCA/IDEgOiBOdW1iZXIoc3RlcFRleHQpXHJcbiAgICBpZiAoc3RlcCA8PSAwKSByZXR1cm4gbnVsbFxyXG5cclxuICAgIGxldCBzdGFydDogbnVtYmVyXHJcbiAgICBsZXQgZW5kOiBudW1iZXJcclxuICAgIGlmIChyYW5nZVRleHQgPT09ICcqJykge1xyXG4gICAgICBzdGFydCA9IG1pblxyXG4gICAgICBlbmQgPSBtYXhcclxuICAgIH0gZWxzZSBpZiAocmFuZ2VUZXh0LmluY2x1ZGVzKCctJykpIHtcclxuICAgICAgY29uc3QgYm91bmRzID0gcmFuZ2VUZXh0LnNwbGl0KCctJylcclxuICAgICAgaWYgKGJvdW5kcy5sZW5ndGggIT09IDIpIHJldHVybiBudWxsXHJcbiAgICAgIGNvbnN0IGxlZnQgPSBib3VuZHNbMF0gPz8gJydcclxuICAgICAgY29uc3QgcmlnaHQgPSBib3VuZHNbMV0gPz8gJydcclxuICAgICAgaWYgKCFpc0RpZ2l0cyhsZWZ0KSB8fCAhaXNEaWdpdHMocmlnaHQpKSByZXR1cm4gbnVsbFxyXG4gICAgICBzdGFydCA9IE51bWJlcihsZWZ0KVxyXG4gICAgICBlbmQgPSBOdW1iZXIocmlnaHQpXHJcbiAgICB9IGVsc2UgaWYgKGlzRGlnaXRzKHJhbmdlVGV4dCkpIHtcclxuICAgICAgc3RhcnQgPSBOdW1iZXIocmFuZ2VUZXh0KVxyXG4gICAgICAvLyBcIjUvMlwiIFx1ODg2OFx1NzkzQVx1NEVDRSA1IFx1NUYwMFx1NTlDQlx1NjMwOVx1NkI2NVx1OTU3Rlx1OEQ3MFx1NTIzMFx1NEUwQVx1NzU0Q1xyXG4gICAgICBlbmQgPSBzdGVwVGV4dCA9PT0gdW5kZWZpbmVkID8gc3RhcnQgOiBtYXhcclxuICAgIH0gZWxzZSB7XHJcbiAgICAgIHJldHVybiBudWxsXHJcbiAgICB9XHJcblxyXG4gICAgaWYgKHN0YXJ0IDwgbWluIHx8IGVuZCA+IG1heCB8fCBlbmQgPCBzdGFydCkgcmV0dXJuIG51bGxcclxuICAgIGZvciAobGV0IHZhbHVlID0gc3RhcnQ7IHZhbHVlIDw9IGVuZDsgdmFsdWUgKz0gc3RlcCkgdmFsdWVzLmFkZCh2YWx1ZSlcclxuICB9XHJcbiAgcmV0dXJuIHZhbHVlcy5zaXplID4gMCA/IHZhbHVlcyA6IG51bGxcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NTIyNFx1NjVBRFx1NEUwMFx1NkJCNVx1NjU4N1x1NjcyQ1x1NjYyRlx1NTQyNlx1NTE2OFx1NEUzQVx1NjU3MFx1NUI1N1x1MzAwMlxyXG4gKiBAcGFyYW0gdGV4dCBcdTVGODVcdTUyMjRcdTY1QURcdTY1ODdcdTY3MkNcdTMwMDJcclxuICogQHJldHVybnMgXHU5NzVFXHU3QTdBXHU0RTE0XHU1MTY4XHU0RTNBXHU2NTcwXHU1QjU3XHU2NUY2XHU0RTNBIHRydWVcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIGlzRGlnaXRzKHRleHQ6IHN0cmluZyk6IGJvb2xlYW4ge1xyXG4gIHJldHVybiB0ZXh0ICE9PSAnJyAmJiAvXlxcZCskLy50ZXN0KHRleHQpXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdThCQTFcdTdCOTcgY3JvbiBcdTg4NjhcdThGQkVcdTVGMEZcdTU3MjggZnJvbSBcdTRFNEJcdTU0MEVcdTc2ODRcdTRFMEJcdTRFMDBcdTZCMjFcdTg5RTZcdTUzRDFcdTY1RjZcdTk1RjRcdTMwMDJcclxuICogQHBhcmFtIGV4cHJlc3Npb24gNSBcdTZCQjUgY3JvbiBcdTg4NjhcdThGQkVcdTVGMEZcdTMwMDJcclxuICogQHBhcmFtIGZyb20gXHU4RDc3XHU1OUNCXHU2NUY2XHU5NUY0XHU2MjMzXHVGRjA4bXNcdUZGMDlcdUZGMENcdThGRDRcdTU2REVcdTUwM0NcdTRFMjVcdTY4M0NcdTU5MjdcdTRFOEVcdTVCODNcdTMwMDJcclxuICogQHBhcmFtIHRpbWV6b25lIElBTkEgXHU2NUY2XHU1MzNBXHVGRjBDXHU5RUQ4XHU4QkE0IEFzaWEvU2hhbmdoYWlcdTMwMDJcclxuICogQHJldHVybnMgXHU0RTBCXHU0RTAwXHU2QjIxXHU4OUU2XHU1M0QxXHU2NUY2XHU5NUY0XHVGRjA4bXNcdUZGMDlcdUZGMUJcdTg4NjhcdThGQkVcdTVGMEZcdTk3NUVcdTZDRDVcdTYyMTYgNSBcdTVFNzRcdTUxODVcdTY1RTBcdTg5RTNcdTY1RjZcdThGRDRcdTU2REUgbnVsbFx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIG5leHRDcm9uUnVuKGV4cHJlc3Npb246IHN0cmluZywgZnJvbTogbnVtYmVyLCB0aW1lem9uZSA9IERFRkFVTFRfVElNRVpPTkUpOiBudW1iZXIgfCBudWxsIHtcclxuICBjb25zdCBzcGVjID0gcGFyc2VDcm9uKGV4cHJlc3Npb24pXHJcbiAgaWYgKCFzcGVjKSByZXR1cm4gbnVsbFxyXG5cclxuICBjb25zdCBvZmZzZXQgPSB6b25lT2Zmc2V0TXModGltZXpvbmUsIGZyb20pXHJcbiAgLy8gY3Vyc29yIFx1NjYyRlx1MzAwQ1x1NTg5OVx1NEUwQVx1NjVGNlx1OTVGNFx1MzAwRFx1NzY4NFx1NkJFQlx1NzlEMlx1NTAzQ1x1RkYxQVx1NzUyOCBVVEMgXHU1QjU4XHU1M0Q2XHU1NjY4XHU4QkZCXHU1MUZBXHU2NzY1XHU1QzMxXHU2NjJGXHU3NkVFXHU2ODA3XHU2NUY2XHU1MzNBXHU3Njg0XHU1RTc0XHU2NzA4XHU2NUU1XHU2NUY2XHU1MjA2XHUzMDAyXHJcbiAgbGV0IGN1cnNvciA9IE1hdGguZmxvb3IoKGZyb20gKyBvZmZzZXQpIC8gTUlOVVRFKSAqIE1JTlVURSArIE1JTlVURVxyXG4gIGNvbnN0IGRlYWRsaW5lID0gY3Vyc29yICsgTUFYX0xPT0tBSEVBRF9EQVlTICogMjQgKiA2MCAqIE1JTlVURVxyXG5cclxuICB3aGlsZSAoY3Vyc29yIDw9IGRlYWRsaW5lKSB7XHJcbiAgICBjb25zdCBkYXRlID0gbmV3IERhdGUoY3Vyc29yKVxyXG4gICAgY29uc3QgbW9udGggPSBkYXRlLmdldFVUQ01vbnRoKCkgKyAxXHJcbiAgICBpZiAoIXNwZWMubW9udGhzLmhhcyhtb250aCkpIHtcclxuICAgICAgLy8gXHU2NTc0XHU2NzA4XHU0RTBEXHU1MzM5XHU5MTREXHVGRjFBXHU3NkY0XHU2M0E1XHU4REYzXHU1MjMwXHU0RTBCXHU0RTJBXHU2NzA4IDEgXHU1M0Y3IDAgXHU3MEI5XHJcbiAgICAgIGN1cnNvciA9IERhdGUuVVRDKGRhdGUuZ2V0VVRDRnVsbFllYXIoKSwgZGF0ZS5nZXRVVENNb250aCgpICsgMSwgMSwgMCwgMClcclxuICAgICAgY29udGludWVcclxuICAgIH1cclxuXHJcbiAgICBjb25zdCBkYXkgPSBkYXRlLmdldFVUQ0RhdGUoKVxyXG4gICAgY29uc3QgZGF5TWF0Y2ggPSBzcGVjLmRheXMuaGFzKGRheSlcclxuICAgIGNvbnN0IHdlZWtkYXlNYXRjaCA9IHNwZWMud2Vla2RheXMuaGFzKGRhdGUuZ2V0VVRDRGF5KCkpXHJcbiAgICBjb25zdCBkYXlPayA9IHNwZWMuZGF5UmVzdHJpY3RlZCAmJiBzcGVjLndlZWtkYXlSZXN0cmljdGVkID8gZGF5TWF0Y2ggfHwgd2Vla2RheU1hdGNoIDogZGF5TWF0Y2ggJiYgd2Vla2RheU1hdGNoXHJcbiAgICBpZiAoIWRheU9rKSB7XHJcbiAgICAgIC8vIFx1NjU3NFx1NTkyOVx1NEUwRFx1NTMzOVx1OTE0RFx1RkYxQVx1NzZGNFx1NjNBNVx1OERGM1x1NTIzMFx1N0IyQ1x1NEU4Q1x1NTkyOSAwIFx1NzBCOVxyXG4gICAgICBjdXJzb3IgPSBEYXRlLlVUQyhkYXRlLmdldFVUQ0Z1bGxZZWFyKCksIGRhdGUuZ2V0VVRDTW9udGgoKSwgZGF5ICsgMSwgMCwgMClcclxuICAgICAgY29udGludWVcclxuICAgIH1cclxuXHJcbiAgICBpZiAoIXNwZWMuaG91cnMuaGFzKGRhdGUuZ2V0VVRDSG91cnMoKSkpIHtcclxuICAgICAgY3Vyc29yID0gRGF0ZS5VVEMoZGF0ZS5nZXRVVENGdWxsWWVhcigpLCBkYXRlLmdldFVUQ01vbnRoKCksIGRheSwgZGF0ZS5nZXRVVENIb3VycygpICsgMSwgMClcclxuICAgICAgY29udGludWVcclxuICAgIH1cclxuXHJcbiAgICBpZiAoIXNwZWMubWludXRlcy5oYXMoZGF0ZS5nZXRVVENNaW51dGVzKCkpKSB7XHJcbiAgICAgIGN1cnNvciArPSBNSU5VVEVcclxuICAgICAgY29udGludWVcclxuICAgIH1cclxuXHJcbiAgICAvLyBcdTYyN0VcdTUyMzBcdTUwMTlcdTkwMDlcdUZGMUFcdTRFQ0VcdTU4OTlcdTRFMEFcdTY1RjZcdTk1RjRcdTYzNjJcdTU2REVcdTc3MUZcdTVCOUVcdTY1RjZcdTk1RjRcdTYyMzNcdUZGMDhEU1QgXHU2NUY2XHU1MzNBXHU2MzA5XHU1MDE5XHU5MDA5XHU2NUY2XHU1MjNCXHU1MThEXHU2ODIxXHU2QjYzXHU0RTAwXHU2QjIxXHU1MDRGXHU3OUZCXHVGRjA5XHJcbiAgICBjb25zdCBjYW5kaWRhdGUgPSBjdXJzb3IgLSB6b25lT2Zmc2V0TXModGltZXpvbmUsIGN1cnNvciAtIG9mZnNldClcclxuICAgIGlmIChjYW5kaWRhdGUgPiBmcm9tKSByZXR1cm4gY2FuZGlkYXRlXHJcbiAgICBjdXJzb3IgKz0gTUlOVVRFXHJcbiAgfVxyXG5cclxuICByZXR1cm4gbnVsbFxyXG59XHJcblxyXG4vKiogXHU2NUY2XHU1MzNBXHU2ODNDXHU1RjBGXHU1MzE2XHU1NjY4XHU3RjEzXHU1QjU4XHVGRjA4SW50bCBcdTY3ODRcdTkwMjBcdThGODNcdThEMzVcdUZGMDlcdTMwMDIgKi9cclxuY29uc3Qgb2Zmc2V0Rm9ybWF0dGVycyA9IG5ldyBNYXA8c3RyaW5nLCBJbnRsLkRhdGVUaW1lRm9ybWF0PigpXHJcblxyXG4vKipcclxuICogXHU1MjI0XHU2NUFEXHU2NUY2XHU1MzNBXHU1NDBEXHU2NjJGXHU1NDI2XHU1M0VGXHU3NTI4XHUzMDAyXHJcbiAqIEBwYXJhbSB0aW1lem9uZSBJQU5BIFx1NjVGNlx1NTMzQVx1NTQwRFx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTUzRUZcdTc1MjhcdThGRDRcdTU2REUgdHJ1ZVx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIGlzVmFsaWRUaW1lWm9uZSh0aW1lem9uZTogc3RyaW5nKTogYm9vbGVhbiB7XHJcbiAgdHJ5IHtcclxuICAgIGZvcm1hdHRlckZvcih0aW1lem9uZSlcclxuICAgIHJldHVybiB0cnVlXHJcbiAgfSBjYXRjaCB7XHJcbiAgICByZXR1cm4gZmFsc2VcclxuICB9XHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTUzRDZcdTY3RDBcdTY1RjZcdTUzM0FcdTU3MjhcdTY3RDBcdTRFMDBcdTY1RjZcdTUyM0JcdTc2RjhcdTVCRjkgVVRDIFx1NzY4NFx1NTA0Rlx1NzlGQlx1RkYwOFx1NkJFQlx1NzlEMlx1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gdGltZXpvbmUgSUFOQSBcdTY1RjZcdTUzM0FcdTU0MERcdTMwMDJcclxuICogQHBhcmFtIGF0IFx1NjVGNlx1OTVGNFx1NjIzM1x1RkYwOG1zXHVGRjA5XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NTA0Rlx1NzlGQlx1NkJFQlx1NzlEMlx1NjU3MFx1RkYwOFx1NEUxQ1x1NTE2Qlx1NTMzQVx1NEUzQSArOGhcdUZGMDlcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiB6b25lT2Zmc2V0TXModGltZXpvbmU6IHN0cmluZywgYXQ6IG51bWJlcik6IG51bWJlciB7XHJcbiAgY29uc3QgcGFydHMgPSBmb3JtYXR0ZXJGb3IodGltZXpvbmUpLmZvcm1hdFRvUGFydHMoYXQpXHJcbiAgbGV0IHllYXIgPSAxOTcwXHJcbiAgbGV0IG1vbnRoID0gMVxyXG4gIGxldCBkYXkgPSAxXHJcbiAgbGV0IGhvdXIgPSAwXHJcbiAgbGV0IG1pbnV0ZSA9IDBcclxuICBsZXQgc2Vjb25kID0gMFxyXG4gIGZvciAoY29uc3QgcGFydCBvZiBwYXJ0cykge1xyXG4gICAgY29uc3QgdmFsdWUgPSBOdW1iZXIocGFydC52YWx1ZSlcclxuICAgIGlmIChwYXJ0LnR5cGUgPT09ICd5ZWFyJykgeWVhciA9IHZhbHVlXHJcbiAgICBlbHNlIGlmIChwYXJ0LnR5cGUgPT09ICdtb250aCcpIG1vbnRoID0gdmFsdWVcclxuICAgIGVsc2UgaWYgKHBhcnQudHlwZSA9PT0gJ2RheScpIGRheSA9IHZhbHVlXHJcbiAgICBlbHNlIGlmIChwYXJ0LnR5cGUgPT09ICdob3VyJykgaG91ciA9IHZhbHVlXHJcbiAgICBlbHNlIGlmIChwYXJ0LnR5cGUgPT09ICdtaW51dGUnKSBtaW51dGUgPSB2YWx1ZVxyXG4gICAgZWxzZSBpZiAocGFydC50eXBlID09PSAnc2Vjb25kJykgc2Vjb25kID0gdmFsdWVcclxuICB9XHJcbiAgY29uc3Qgd2FsbCA9IERhdGUuVVRDKHllYXIsIG1vbnRoIC0gMSwgZGF5LCBob3VyLCBtaW51dGUsIHNlY29uZClcclxuICByZXR1cm4gd2FsbCAtIE1hdGguZmxvb3IoYXQgLyAxMDAwKSAqIDEwMDBcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NTNENlx1RkYwOFx1NjIxNlx1NTIxQlx1NUVGQVx1RkYwOVx1NjdEMFx1NjVGNlx1NTMzQVx1NzY4NFx1NjgzQ1x1NUYwRlx1NTMxNlx1NTY2OFx1MzAwMlxyXG4gKiBAcGFyYW0gdGltZXpvbmUgSUFOQSBcdTY1RjZcdTUzM0FcdTU0MERcdTMwMDJcclxuICogQHJldHVybnMgSW50bCBcdTY4M0NcdTVGMEZcdTUzMTZcdTU2NjhcdUZGMUJcdTk3NUVcdTZDRDVcdTY1RjZcdTUzM0FcdTRGMUFcdTYyOUIgUmFuZ2VFcnJvclx1MzAwMlxyXG4gKi9cclxuZnVuY3Rpb24gZm9ybWF0dGVyRm9yKHRpbWV6b25lOiBzdHJpbmcpOiBJbnRsLkRhdGVUaW1lRm9ybWF0IHtcclxuICBsZXQgZm9ybWF0dGVyID0gb2Zmc2V0Rm9ybWF0dGVycy5nZXQodGltZXpvbmUpXHJcbiAgaWYgKCFmb3JtYXR0ZXIpIHtcclxuICAgIGZvcm1hdHRlciA9IG5ldyBJbnRsLkRhdGVUaW1lRm9ybWF0KCdlbi1VUycsIHtcclxuICAgICAgdGltZVpvbmU6IHRpbWV6b25lLFxyXG4gICAgICBob3VyQ3ljbGU6ICdoMjMnLFxyXG4gICAgICB5ZWFyOiAnbnVtZXJpYycsXHJcbiAgICAgIG1vbnRoOiAnMi1kaWdpdCcsXHJcbiAgICAgIGRheTogJzItZGlnaXQnLFxyXG4gICAgICBob3VyOiAnMi1kaWdpdCcsXHJcbiAgICAgIG1pbnV0ZTogJzItZGlnaXQnLFxyXG4gICAgICBzZWNvbmQ6ICcyLWRpZ2l0JyxcclxuICAgIH0pXHJcbiAgICBvZmZzZXRGb3JtYXR0ZXJzLnNldCh0aW1lem9uZSwgZm9ybWF0dGVyKVxyXG4gIH1cclxuICByZXR1cm4gZm9ybWF0dGVyXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTYyOEFcdTY1RjZcdTk1RjRcdTYyMzNcdTY4M0NcdTVGMEZcdTUzMTZcdTYyMTBcdTc2RUVcdTY4MDdcdTY1RjZcdTUzM0FcdTc2ODQgeXl5eS1NTS1kZCBISDptbVx1RkYwOFx1N0VEOVx1NjNEMFx1NzkzQVx1OEJDRFx1NEUwRVx1NURFNVx1NTE3N1x1NTZERVx1NjYzRVx1NzUyOFx1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gdHMgXHU2NUY2XHU5NUY0XHU2MjMzXHVGRjA4bXNcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIHRpbWV6b25lIElBTkEgXHU2NUY2XHU1MzNBXHVGRjBDXHU5RUQ4XHU4QkE0IEFzaWEvU2hhbmdoYWlcdTMwMDJcclxuICogQHJldHVybnMgXHU1M0VGXHU4QkZCXHU3Njg0XHU2NzJDXHU1NzMwXHU2NUY2XHU5NUY0XHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gZm9ybWF0Wm9uZWQodHM6IG51bWJlciwgdGltZXpvbmUgPSBERUZBVUxUX1RJTUVaT05FKTogc3RyaW5nIHtcclxuICBjb25zdCBkYXRlID0gbmV3IERhdGUodHMgKyB6b25lT2Zmc2V0TXModGltZXpvbmUsIHRzKSlcclxuICByZXR1cm4gYCR7ZGF0ZS5nZXRVVENGdWxsWWVhcigpfS0ke3BhZChkYXRlLmdldFVUQ01vbnRoKCkgKyAxKX0tJHtwYWQoZGF0ZS5nZXRVVENEYXRlKCkpfSAke3BhZChkYXRlLmdldFVUQ0hvdXJzKCkpfToke3BhZChkYXRlLmdldFVUQ01pbnV0ZXMoKSl9YFxyXG59XHJcblxyXG4vKipcclxuICogXHU4ODY1XHU0RTI0XHU0RjREXHUzMDAyXHJcbiAqIEBwYXJhbSB2YWx1ZSBcdTY1NzBcdTVCNTdcdTMwMDJcclxuICogQHJldHVybnMgXHU0RTI0XHU0RjREXHU1QjU3XHU3QjI2XHU0RTMyXHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiBwYWQodmFsdWU6IG51bWJlcik6IHN0cmluZyB7XHJcbiAgcmV0dXJuIFN0cmluZyh2YWx1ZSkucGFkU3RhcnQoMiwgJzAnKVxyXG59XHJcbiIsICJpbXBvcnQgdHlwZSB7IEZlZWRSZWNvcmQgfSBmcm9tICcuLi9xcS1tc2ctc3RvcmUvaW5kZXguanMnXG5pbXBvcnQgdHlwZSB7IFBlbmRpbmdXYWtlIH0gZnJvbSAnLi9wZXJzaXN0ZW5jZS5qcydcbmltcG9ydCB0eXBlIHsgRW50aXR5U3RvcmUgfSBmcm9tICcuL3N0b3JlLmpzJ1xuaW1wb3J0IHsgbmV4dENyb25SdW4gfSBmcm9tICcuL2Nyb24uanMnXG5cbmludGVyZmFjZSBSZWNvdmVyeU9wdGlvbnMge1xuICBwZW5kaW5nOiBQZW5kaW5nV2FrZVtdXG4gIGFycml2aW5nOiBGZWVkUmVjb3JkW11cbiAgc3RvcmU6IEVudGl0eVN0b3JlXG4gIG5vdygpOiBudW1iZXJcbiAgYWxpdmUoKTogYm9vbGVhblxuICBpZGxlKCk6IFByb21pc2U8dm9pZD5cbiAgZW5xdWV1ZShlbnRyeTogUGVuZGluZ1dha2UpOiB2b2lkXG4gIGhhbmRsZShyZWM6IEZlZWRSZWNvcmQpOiB2b2lkXG4gIGhpc3RvcnlTaW5jZVNodXRkb3duPzogKCkgPT4gRmVlZFJlY29yZFtdIHwgUHJvbWlzZTxGZWVkUmVjb3JkW10+XG4gIGxvZyhraW5kOiAnZXJyb3InLCB0ZXh0OiBzdHJpbmcpOiB2b2lkXG4gIHNhdmUoKTogdm9pZFxuICByZXN1bWUoKTogdm9pZFxufVxuXG5leHBvcnQgYXN5bmMgZnVuY3Rpb24gcmVjb3ZlckFnZW50KG9wdGlvbnM6IFJlY292ZXJ5T3B0aW9ucyk6IFByb21pc2U8dm9pZD4ge1xuICBjb25zdCB7IHBlbmRpbmcsIGFycml2aW5nLCBzdG9yZSwgbm93LCBhbGl2ZSwgaWRsZSwgZW5xdWV1ZSwgaGFuZGxlLCBoaXN0b3J5U2luY2VTaHV0ZG93biwgbG9nLCBzYXZlLCByZXN1bWUgfSA9IG9wdGlvbnNcbiAgY29uc3QgZHVlOiBQZW5kaW5nV2FrZVtdID0gW11cbiAgZm9yIChjb25zdCBlbnRyeSBvZiBbLi4ucGVuZGluZ10pIHtcbiAgICBpZiAoZW50cnkuc3RhcnRlZCkge1xuICAgICAgbG9nKCdlcnJvcicsIGBcdTRFMEFcdTZCMjFcdTYyNjdcdTg4NENcdTg4QUJcdTRFMkRcdTY1QURcdUZGMENcdTdFRDNcdTY3OUNcdTVGODVcdTc4NkVcdThCQTRcdUZGMDgke2VudHJ5Lndha2Uua2luZH1cdUZGMDlgKVxuICAgIH0gZWxzZSBpZiAoZW50cnkud2FrZS5raW5kID09PSAnc2NoZWR1bGVyJykge1xuICAgICAgZHVlLnB1c2goZW50cnkpXG4gICAgfSBlbHNlIHtcbiAgICAgIGVucXVldWUoZW50cnkpXG4gICAgfVxuICB9XG4gIGF3YWl0IGlkbGUoKVxuICBjb25zdCBoaXN0b3J5ID0gYXdhaXQgaGlzdG9yeVNpbmNlU2h1dGRvd24/LigpID8/IFtdXG4gIGlmICghYWxpdmUoKSkgcmV0dXJuXG4gIGZvciAoY29uc3QgcmVjIG9mIGhpc3RvcnkpIGFycml2aW5nLnB1c2gocmVjKVxuICB3aGlsZSAoYXJyaXZpbmcubGVuZ3RoICYmIGFsaXZlKCkpIHtcbiAgICBjb25zdCBiYXRjaCA9IGFycml2aW5nLnNwbGljZSgwKS5zb3J0KChhLCBiKSA9PiBhLmF0IC0gYi5hdClcbiAgICBmb3IgKGNvbnN0IHJlYyBvZiBiYXRjaCkge1xuICAgICAgaWYgKCFhbGl2ZSgpKSBicmVha1xuICAgICAgaGFuZGxlKHJlYylcbiAgICAgIGF3YWl0IGlkbGUoKVxuICAgIH1cbiAgfVxuICBpZiAoYWxpdmUoKSkge1xuICAgIGZvciAoY29uc3QgZW50cnkgb2YgZHVlKSB7XG4gICAgICBpZiAoZW50cnkud2FrZS5raW5kID09PSAnc2NoZWR1bGVyJyAmJiBzdG9yZS5qb2JFbmRlZChlbnRyeS53YWtlLmpvYklkKSkge1xuICAgICAgICBwZW5kaW5nLnNwbGljZShwZW5kaW5nLmluZGV4T2YoZW50cnkpLCAxKVxuICAgICAgfSBlbHNlIHtcbiAgICAgICAgZW5xdWV1ZShlbnRyeSlcbiAgICAgIH1cbiAgICB9XG4gICAgZm9yIChjb25zdCBzY2hlZHVsZXIgb2Ygc3RvcmUuc2NoZWR1bGVycygpKSB7XG4gICAgICBpZiAoc2NoZWR1bGVyLnRyaWdnZXIudHlwZSA9PT0gJ2Nyb24nICYmIHNjaGVkdWxlci5uZXh0UnVuQXQgIT09IG51bGwgJiYgc2NoZWR1bGVyLm5leHRSdW5BdCA8IG5vdygpKSB7XG4gICAgICAgIHN0b3JlLnVwZGF0ZVNjaGVkdWxlcihzY2hlZHVsZXIuaWQsIHtcbiAgICAgICAgICBuZXh0UnVuQXQ6IG5leHRDcm9uUnVuKHNjaGVkdWxlci50cmlnZ2VyLmV4cHJlc3Npb24sIG5vdygpLCBzY2hlZHVsZXIudHJpZ2dlci50aW1lem9uZSksXG4gICAgICAgIH0pXG4gICAgICB9XG4gICAgfVxuICAgIHNhdmUoKVxuICAgIHJlc3VtZSgpXG4gIH1cbn1cbiIsICIvLyBMdW1hIFx1MDBCNyBhZ2VudC1sb29wIFx1NzY4NFx1NEUzMlx1ODg0Q1x1OTYxRlx1NTIxN1x1MzAwMlxyXG4vL1xyXG4vLyBcdTZCQ0ZcdTZCMjFcdTU1MjRcdTkxOTJcdTkwRkRcdTRGMUFcdThERDFcdTU5MUFcdThGNkVcdTZBMjFcdTU3OEIgKyBcdTVERTVcdTUxNzdcdUZGMENcdTU0MENcdTRFMDBcdTY1RjZcdTUyM0JcdTUzRUFcdTUxNDFcdThCQjhcdTRFMDBcdTRFMkFcdTU1MjRcdTkxOTJcdTU3MjhcdThERDFcdUZGMUFcclxuLy8gXHU4RkQ5XHU2ODM3XHU0RTI0XHU2QjY1XHU0RTRCXHU5NUY0XHVGRjA4XHU2QkQ0XHU1OTgyXHUzMDBDXHU5NUVFXHU0RTg2XHU0RTNCXHU0RUJBXHUzMDBEXHU1NDhDXHUzMDBDXHU1RUZBXHU0RTg2XHU4QkEyXHU5NjA1XHUzMDBEXHVGRjA5XHU0RTBEXHU0RjFBXHU0RUE0XHU5NTE5XHVGRjBDXHU1QjlFXHU0RjUzXHU3MkI2XHU2MDAxXHU1OUNCXHU3RUM4XHU0RTAwXHU4MUY0XHUzMDAyXHJcbi8vIFx1NTQwRVx1Njc2NVx1NzY4NFx1NTUyNFx1OTE5Mlx1NjM5Mlx1OTYxRlx1N0I0OVx1NUY4NVx1RkYwQ1x1OTc2Mlx1Njc3Rlx1NEUwQVx1ODBGRFx1NzcwQlx1NTIzMFx1OTYxRlx1NTIxN1x1OTU3Rlx1NUVBNlx1MzAwMlxyXG5cclxuLyoqIFx1NEUzMlx1ODg0Q1x1OTYxRlx1NTIxN1x1RkYxQXB1c2ggXHU3QUNCXHU1MzczXHU4RkQ0XHU1NkRFXHVGRjBDXHU0RUZCXHU1MkExXHU2MzA5XHU1MTY1XHU5NjFGXHU5ODdBXHU1RThGXHU5MDEwXHU0RTJBXHU4REQxXHU1QjhDXHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgU2VyaWFsUXVldWUge1xyXG4gIC8qKiBcdTYzOTJcdTRFMDBcdTRFMkFcdTRFRkJcdTUyQTFcdUZGMUJcdTUxODVcdTkwRThcdTgxRUFcdTUyQThcdTVGMDBcdTU5Q0IgZHJhaW5cdTMwMDIgKi9cclxuICBwdXNoKHRhc2s6ICgpID0+IFByb21pc2U8dm9pZD4pOiB2b2lkXHJcbiAgLyoqIFx1NjM5Mlx1OTYxRlx1NEUyRCArIFx1NkI2M1x1NTcyOFx1OEREMVx1NzY4NFx1NEVGQlx1NTJBMVx1NjU3MFx1RkYwOFx1N0E3QVx1OTVGMlx1NEUzQSAwXHVGRjA5XHUzMDAyICovXHJcbiAgc2l6ZSgpOiBudW1iZXJcclxuICAvKiogXHU3QjQ5XHU5NjFGXHU1MjE3XHU1RjdCXHU1RTk1XHU3QTdBXHU5NUYyXHUzMDAyICovXHJcbiAgaWRsZSgpOiBQcm9taXNlPHZvaWQ+XHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTVFRkFcdTRFMDBcdTRFMkFcdTRFMzJcdTg4NENcdTk2MUZcdTUyMTdcdTMwMDJcclxuICogQHJldHVybnMgXHU5NjFGXHU1MjE3XHU1QjlFXHU0RjhCXHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gY3JlYXRlU2VyaWFsUXVldWUoKTogU2VyaWFsUXVldWUge1xyXG4gIC8qKiBcdTVGODVcdThERDFcdTRFRkJcdTUyQTFcdUZGMENcdTUxNDhcdThGREJcdTUxNDhcdTUxRkFcdTMwMDIgKi9cclxuICBjb25zdCBwZW5kaW5nOiAoKCkgPT4gUHJvbWlzZTx2b2lkPilbXSA9IFtdXHJcbiAgLyoqIFx1NjYyRlx1NTQyNlx1NURGMlx1N0VDRlx1NjcwOVx1NEUwMFx1NEUyQSBkcmFpbiBcdTU3MjhcdThERDFcdTMwMDIgKi9cclxuICBsZXQgcnVubmluZyA9IGZhbHNlXHJcbiAgLyoqIGlkbGUoKSBcdTc2ODRcdTdCNDlcdTVGODVcdTgwMDVcdUZGMENcdTk2MUZcdTUyMTdcdTdBN0FcdTk1RjJcdTY1RjZcdTdFREZcdTRFMDBcdTU1MjRcdTkxOTJcdTMwMDIgKi9cclxuICBsZXQgd2FpdGVyczogKCgpID0+IHZvaWQpW10gPSBbXVxyXG5cclxuICAvKipcclxuICAgKiBcdTkwMTBcdTRFMkFcdThERDFcdTVCOENcdTk2MUZcdTUyMTdcdTkxQ0NcdTc2ODRcdTRFRkJcdTUyQTFcdUZGMUJcdTU5MzFcdThEMjVcdTc1MzFcdTRFRkJcdTUyQTFcdTgxRUFcdTVERjFcdTU5MDRcdTc0MDZcdUZGMENcdTk2MUZcdTUyMTdcdTUzRUFcdTRGRERcdThCQzFcdTdFRTdcdTdFRURcdTVGODBcdTU0MEVcdThERDFcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTk2MUZcdTUyMTdcdThERDFcdTdBN0FcdTY1RjYgcmVzb2x2ZVx1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIGRyYWluKCk6IFByb21pc2U8dm9pZD4ge1xyXG4gICAgaWYgKHJ1bm5pbmcpIHJldHVyblxyXG4gICAgcnVubmluZyA9IHRydWVcclxuICAgIHdoaWxlIChwZW5kaW5nLmxlbmd0aCA+IDApIHtcclxuICAgICAgY29uc3QgdGFzayA9IHBlbmRpbmcuc2hpZnQoKVxyXG4gICAgICBpZiAoIXRhc2spIGJyZWFrXHJcbiAgICAgIHRyeSB7XHJcbiAgICAgICAgYXdhaXQgdGFzaygpXHJcbiAgICAgIH0gY2F0Y2gge1xyXG4gICAgICAgIC8vIFx1NEVGQlx1NTJBMVx1NTE4NVx1OTBFOFx1NURGMlx1N0VDRlx1OEJCMFx1OEZDN1x1OTUxOVx1OEJFRlx1NjVFNVx1NUZEN1x1RkYxQlx1OEZEOVx1OTFDQ1x1NTNFQVx1NEZERFx1OEJDMVx1OTYxRlx1NTIxN1x1NEUwRFx1NEUyRFx1NjVBRFxyXG4gICAgICB9XHJcbiAgICB9XHJcbiAgICBydW5uaW5nID0gZmFsc2VcclxuICAgIGNvbnN0IHdhaXRpbmcgPSB3YWl0ZXJzXHJcbiAgICB3YWl0ZXJzID0gW11cclxuICAgIGZvciAoY29uc3QgcmVzb2x2ZSBvZiB3YWl0aW5nKSByZXNvbHZlKClcclxuICB9XHJcblxyXG4gIHJldHVybiB7XHJcbiAgICBwdXNoKHRhc2spIHtcclxuICAgICAgcGVuZGluZy5wdXNoKHRhc2spXHJcbiAgICAgIHZvaWQgZHJhaW4oKVxyXG4gICAgfSxcclxuXHJcbiAgICBzaXplKCkge1xyXG4gICAgICByZXR1cm4gcGVuZGluZy5sZW5ndGggKyAocnVubmluZyA/IDEgOiAwKVxyXG4gICAgfSxcclxuXHJcbiAgICBpZGxlKCkge1xyXG4gICAgICBpZiAoIXJ1bm5pbmcgJiYgcGVuZGluZy5sZW5ndGggPT09IDApIHJldHVybiBQcm9taXNlLnJlc29sdmUoKVxyXG4gICAgICByZXR1cm4gbmV3IFByb21pc2U8dm9pZD4oKHJlc29sdmUpID0+IHtcclxuICAgICAgICB3YWl0ZXJzLnB1c2gocmVzb2x2ZSlcclxuICAgICAgfSlcclxuICAgIH0sXHJcbiAgfVxyXG59XHJcbiIsICIvLyBMdW1hIFx1MDBCNyBhZ2VudC1sb29wIFx1NzY4NFx1NkQ4OFx1NjA2Rlx1OERFRlx1NzUzMVx1RkYwOFx1NTUyNFx1OTE5Mlx1NTIyNFx1NUI5QVx1RkYwOVx1MzAwMlxuLy9cbi8vIFx1NEUwMFx1Njc2MVx1NkQ4OFx1NjA2Rlx1OEZEQlx1Njc2NVx1RkYwQ1x1NjMwOSBtYXJrZG93bi9xcS1hZ2VudC1sb29wL1x1NjVCOVx1Njg0OC5tZCBcdTc2ODRcdTk4N0FcdTVFOEZcdTUyMjRcdTVCOUFcdUZGMUFcbi8vICAgXHUyNDYwIFx1NEUzQlx1NEVCQVx1NzlDMVx1ODA0QVx1RkYxQVx1NUZDNVx1NUI5QVx1NTUyNFx1OTE5Mlx1RkYwOFx1OTg3QVx1NUUyNlx1NjI4QVx1ODQzRFx1NTcyOFx1ODMwM1x1NTZGNFx1OTFDQ1x1NzY4NCByZXBseSAvIHNlbWFudGljIFx1OEJBMlx1OTYwNVx1NEVBNFx1N0VEOSBBSSBcdTUyMjRcdTVCOUFcdUZGMDlcdUZGMUJcbi8vICAgXHUyNDYxIGtleXdvcmQgXHU4QkEyXHU5NjA1XHVGRjFBXHU3QTBCXHU1RThGXHU2NzNBXHU2OEIwXHU1NDdEXHU0RTJEXHVGRjBDXHU3NkY0XHU2M0E1XHU4OUU2XHU1M0QxXHVGRjA4XHU2NTM5XHU4QkEyXHU5NjA1XHU3MkI2XHU2MDAxICsgXHU4QkIwIGpvYiBcdThEMjZcdTY3MkNcdUZGMDlcdTU0MEVcdTU1MjRcdTkxOTJcdUZGMUJcbi8vICAgXHUyNDYyIHNlbWFudGljIC8gcmVwbHkgXHU4QkEyXHU5NjA1XHVGRjFBXHU1NTI0XHU5MTkyIEFJXHVGRjBDXHU3NTMxIEFJIFx1NTFCM1x1NUI5QVx1NjYyRlx1NTQyNlx1OEMwM1x1NzUyOCB0cmlnZ2VyU3Vic2NyaXB0aW9uXHUzMDAyXG4vLyBcdThERUZcdTc1MzFcdTY3MkNcdThFQUJcdTRFMERcdTUwNUFcdTZBMjFcdTU3OEJcdThDMDNcdTc1MjhcdUZGMENcdTUzRUFcdTYyOEEgV2FrZUNhdXNlIFx1NEVBNFx1N0VEOSBkaXNwYXRjaFx1RkYwOFx1NEUzMlx1ODg0Q1x1OTYxRlx1NTIxN1x1RkYwOVx1MzAwMlxuXG5pbXBvcnQgdHlwZSB7IEZlZWRSZWNvcmQgfSBmcm9tICcuLi9xcS1tc2ctc3RvcmUvaW5kZXguanMnXG5pbXBvcnQgdHlwZSB7IENoYXRQcm92aWRlciB9IGZyb20gJy4vcG9ydHMuanMnXG5pbXBvcnQgdHlwZSB7IEVudGl0eVN0b3JlIH0gZnJvbSAnLi9zdG9yZS5qcydcbmltcG9ydCB0eXBlIHsgQWdlbnRFdmVudEtpbmQsIFN1YnNjcmlwdGlvbiwgV2FrZUNhdXNlIH0gZnJvbSAnLi90eXBlcy5qcydcblxuLyoqIFx1OERFRlx1NzUzMVx1NEY5RFx1OEQ1Nlx1MzAwMiAqL1xuZXhwb3J0IGludGVyZmFjZSBSb3V0ZXJPcHRpb25zIHtcbiAgLyoqIFFRIFx1NjJCRFx1OEM2MVx1RkYwOFx1NTNFQVx1NzcwQiBvd25lclVpbiAvIHNlbGZVaW5cdUZGMDlcdTMwMDIgKi9cbiAgcHJvdmlkZXI6IENoYXRQcm92aWRlclxuICAvKiogXHU1QjlFXHU0RjUzXHU0RUQzXHU1RTkzXHVGRjA4XHU2N0U1XHU4QkEyXHU5NjA1XHUzMDAxXHU2NTM5XHU4OUU2XHU1M0QxXHU3MkI2XHU2MDAxXHUzMDAxXHU4QkIwXHU4RDI2XHU2NzJDXHVGRjA5XHUzMDAyICovXG4gIHN0b3JlOiBFbnRpdHlTdG9yZVxuICAvKiogXHU2NUY2XHU5NDlGXHUzMDAyICovXG4gIG5vdzogKCkgPT4gbnVtYmVyXG4gIC8qKiBcdTYyOEFcdTRFMDBcdTZCMjFcdTU1MjRcdTkxOTJcdTYzOTJcdThGREJcdTk2MUZcdTUyMTdcdUZGMDhcdTc1MzEgaW5kZXggXHU2Q0U4XHU1MTY1XHVGRjBDXHU4REVGXHU3NTMxXHU0RTBEXHU1MTczXHU1RkMzXHU1RTc2XHU1M0QxXHU1QjlFXHU3M0IwXHVGRjA5XHUzMDAyICovXG4gIGRpc3BhdGNoKHdha2U6IFdha2VDYXVzZSk6IHZvaWRcbiAgLyoqIFx1OEJCMFx1NUY1NVx1NEUwMFx1Njc2MVx1NkQzQlx1NTJBOFx1NjVFNVx1NUZEN1x1MzAwMiAqL1xuICBsb2coa2luZDogQWdlbnRFdmVudEtpbmQsIHRleHQ6IHN0cmluZyk6IHZvaWRcbn1cblxuLyoqIFx1NkQ4OFx1NjA2Rlx1OERFRlx1NzUzMVx1NTY2OFx1MzAwMiAqL1xuZXhwb3J0IGludGVyZmFjZSBSb3V0ZXIge1xuICAvKiogXHU1OTA0XHU3NDA2XHU0RTAwXHU2NzYxXHU1MjFBXHU4NDNEXHU1RTkzXHU3Njg0XHU2RDg4XHU2MDZGXHUzMDAyICovXG4gIGhhbmRsZShyZWM6IEZlZWRSZWNvcmQpOiB2b2lkXG59XG5cbi8qKlxuICogXHU1RUZBXHU0RTAwXHU0RTJBXHU2RDg4XHU2MDZGXHU4REVGXHU3NTMxXHU1NjY4XHUzMDAyXG4gKiBAcGFyYW0gb3B0aW9ucyBcdTg5QzEgUm91dGVyT3B0aW9uc1x1MzAwMlxuICogQHJldHVybnMgXHU4REVGXHU3NTMxXHU1NjY4XHU1QjlFXHU0RjhCXHUzMDAyXG4gKi9cbmV4cG9ydCBmdW5jdGlvbiBjcmVhdGVSb3V0ZXIob3B0aW9uczogUm91dGVyT3B0aW9ucyk6IFJvdXRlciB7XG4gIGNvbnN0IHsgcHJvdmlkZXIsIHN0b3JlLCBub3csIGRpc3BhdGNoLCBsb2cgfSA9IG9wdGlvbnNcblxuICByZXR1cm4ge1xuICAgIGhhbmRsZShyZWMpIHtcbiAgICAgIGlmICghc2hvdWxkSGFuZGxlKHByb3ZpZGVyLCByZWMpKSB7XG4gICAgICAgIGxvZygnc2tpcCcsIGBcdThERjNcdThGQzcgJHtyZWMuY2hhdElkfSBcdTc2ODRcdTZEODhcdTYwNkZcdUZGMDgke3JlYy5uaWNrfVx1RkYwOVx1RkYxQVx1OTc1RVx1NUI5RVx1NjVGNiAvIFx1NURGMlx1NjRBNFx1NTZERSAvIFx1NjczQVx1NTY2OFx1NEVCQVx1ODFFQVx1NURGMSAvIFx1N0E3QVx1NTE4NVx1NUJCOWApXG4gICAgICAgIHJldHVyblxuICAgICAgfVxuICAgICAgbG9nKCdtZXNzYWdlJywgYCR7cmVjLm5pY2t9KCR7cmVjLnVpZH0pIEAgJHtyZWMuY2hhdElkfVx1RkYxQSR7b25lTGluZShyZWMudGV4dCl9YClcblxuICAgICAgLyoqIFx1ODQzRFx1NTcyOFx1NjcyQ1x1Njc2MVx1NkQ4OFx1NjA2Rlx1NEUwQVx1NzY4NFx1NkQzQlx1OERDM1x1OEJBMlx1OTYwNVx1RkYwOFx1ODMwM1x1NTZGNFx1NTMzOVx1OTE0RFx1RkYwOVx1MzAwMiAqL1xuICAgICAgY29uc3Qgd2F0Y2hlcyA9IHN0b3JlLnN1YnNjcmlwdGlvbnMoKS5maWx0ZXIoKGl0ZW0pID0+IGl0ZW0uc3RhdHVzID09PSAnYWN0aXZlJyAmJiBpblNjb3BlKGl0ZW0sIHJlYykpXG4gICAgICAvLyBcdTUxNUNcdTVFOTVcdTVCODhcdTUzNkJcdTc1MUZcdTY1NDhcdTU0MEVcdTc2ODRcdThCQTJcdTk2MDVcdUZGMDhcdTUxNzNcdTgwNTRcdTRFRkJcdTUyQTFcdTVERjJcdTdFRDNcdTY3NUZcdTY1RjZcdTc2RjRcdTYzQTVcdTUxNzNcdTYzODlcdUZGMENcdTRFMERcdTUxOERcdTUzQzJcdTRFMEVcdTUyMjRcdTVCOUFcdUZGMDlcbiAgICAgIGNvbnN0IGxpdmVXYXRjaGVzOiBTdWJzY3JpcHRpb25bXSA9IFtdXG4gICAgICBmb3IgKGNvbnN0IHN1YnNjcmlwdGlvbiBvZiB3YXRjaGVzKSB7XG4gICAgICAgIGlmICghc3RvcmUuam9iRW5kZWQoc3Vic2NyaXB0aW9uLmpvYklkKSkge1xuICAgICAgICAgIGxpdmVXYXRjaGVzLnB1c2goc3Vic2NyaXB0aW9uKVxuICAgICAgICAgIGNvbnRpbnVlXG4gICAgICAgIH1cbiAgICAgICAgc3RvcmUudXBkYXRlU3Vic2NyaXB0aW9uKHN1YnNjcmlwdGlvbi5pZCwgeyBzdGF0dXM6ICdlbmRlZCcgfSlcbiAgICAgICAgbG9nKCdza2lwJywgYFx1OEJBMlx1OTYwNSAke3N1YnNjcmlwdGlvbi5pZH0gXHU3Njg0XHU1MTczXHU4MDU0XHU0RUZCXHU1MkExICR7c3Vic2NyaXB0aW9uLmpvYklkfSBcdTVERjJcdTdFRDNcdTY3NUZcdUZGMENcdTUxNzNcdTk1RURcdThCQTJcdTk2MDVgKVxuICAgICAgfVxuXG4gICAgICAvLyBcdTI0NjAgXHU0RTNCXHU0RUJBXHU3OUMxXHU4MDRBXHU1RkM1XHU1QjlBXHU1NTI0XHU5MTkyXHVGRjFCXHU5ODdBXHU2MjRCXHU1RTI2XHU0RTBBXHU5NzAwXHU4OTgxIEFJIFx1NTIyNFx1NUI5QVx1NzY4NFx1OEJBMlx1OTYwNVxuICAgICAgaWYgKGlzTWFzdGVyUHJpdmF0ZShwcm92aWRlciwgcmVjKSkge1xuICAgICAgICBjb25zdCBqdWRnZUlkcyA9IGxpdmVXYXRjaGVzLmZpbHRlcigoaXRlbSkgPT4gaXRlbS50cmlnZ2VyLnR5cGUgIT09ICdrZXl3b3JkJykubWFwKChpdGVtKSA9PiBpdGVtLmlkKVxuICAgICAgICBsb2coJ3dha2UnLCBqdWRnZUlkcy5sZW5ndGggPiAwID8gYFx1NEUzQlx1NEVCQVx1NzlDMVx1ODA0QVx1RkYwQ1x1NTUyNFx1OTE5MiBhZ2VudFx1RkYwOFx1NUY4NVx1NTIyNFx1NUI5QVx1OEJBMlx1OTYwNSAke2p1ZGdlSWRzLmpvaW4oJ1x1MzAwMScpfVx1RkYwOWAgOiAnXHU0RTNCXHU0RUJBXHU3OUMxXHU4MDRBXHVGRjBDXHU1NTI0XHU5MTkyIGFnZW50JylcbiAgICAgICAgZGlzcGF0Y2goeyBraW5kOiAnbWFzdGVyJywgcmVjLCBzdWJzY3JpcHRpb25JZHM6IGp1ZGdlSWRzIH0pXG4gICAgICAgIHJldHVyblxuICAgICAgfVxuXG4gICAgICAvLyBcdTI0NjEga2V5d29yZCBcdThCQTJcdTk2MDVcdUZGMUFcdTdBMEJcdTVFOEZcdTY3M0FcdTY4QjBcdTU0N0RcdTRFMkRcdUZGMENcdTc2RjRcdTYzQTVcdTg5RTZcdTUzRDFcbiAgICAgIGZvciAoY29uc3Qgc3Vic2NyaXB0aW9uIG9mIGxpdmVXYXRjaGVzKSB7XG4gICAgICAgIGlmIChzdWJzY3JpcHRpb24udHJpZ2dlci50eXBlICE9PSAna2V5d29yZCcpIGNvbnRpbnVlXG4gICAgICAgIGlmICgha2V5d29yZE1hdGNoZXMoc3Vic2NyaXB0aW9uLCByZWMudGV4dCkpIGNvbnRpbnVlXG4gICAgICAgIGZpcmUoc3Vic2NyaXB0aW9uKVxuICAgICAgICBsb2coJ3dha2UnLCBgXHU4QkEyXHU5NjA1ICR7c3Vic2NyaXB0aW9uLmlkfSBcdTY3M0FcdTY4QjBcdTU0N0RcdTRFMkRcdUZGMENcdTU1MjRcdTkxOTIgYWdlbnQgXHU2MjY3XHU4ODRDXHVGRjFBJHtzdWJzY3JpcHRpb24udHJpZ2dlckFjdGlvbn1gKVxuICAgICAgICBkaXNwYXRjaCh7XG4gICAgICAgICAga2luZDogJ3N1YnNjcmlwdGlvbicsXG4gICAgICAgICAgcmVjLFxuICAgICAgICAgIHN1YnNjcmlwdGlvbklkOiBzdWJzY3JpcHRpb24uaWQsXG4gICAgICAgICAgam9iSWQ6IHN1YnNjcmlwdGlvbi5qb2JJZCxcbiAgICAgICAgICB0cmlnZ2VyQWN0aW9uOiBzdWJzY3JpcHRpb24udHJpZ2dlckFjdGlvbixcbiAgICAgICAgfSlcbiAgICAgIH1cblxuICAgICAgLy8gXHUyNDYyIHNlbWFudGljIC8gcmVwbHlcdUZGMUFcdTUzRUIgQUkgXHU2NzY1XHU1MjI0XHU2NUFEXHU2NjJGXHU1NDI2XHU1NDdEXHU0RTJEXG4gICAgICBjb25zdCBqdWRnZUlkcyA9IGxpdmVXYXRjaGVzLmZpbHRlcigoaXRlbSkgPT4gaXRlbS50cmlnZ2VyLnR5cGUgIT09ICdrZXl3b3JkJykubWFwKChpdGVtKSA9PiBpdGVtLmlkKVxuICAgICAgaWYgKGp1ZGdlSWRzLmxlbmd0aCA+IDApIHtcbiAgICAgICAgbG9nKCd3YWtlJywgYFx1NTUyNFx1OTE5MiBhZ2VudCBcdTUyMjRcdTVCOUFcdThCQTJcdTk2MDUgJHtqdWRnZUlkcy5qb2luKCdcdTMwMDEnKX0gXHU2NjJGXHU1NDI2XHU1NDdEXHU0RTJEYClcbiAgICAgICAgZGlzcGF0Y2goeyBraW5kOiAnanVkZ2UnLCByZWMsIHN1YnNjcmlwdGlvbklkczoganVkZ2VJZHMgfSlcbiAgICAgIH1cbiAgICB9LFxuICB9XG5cbiAgLyoqXG4gICAqIFx1NjI4QVx1OEJBMlx1OTYwNVx1NjgwN1x1OEJCMFx1NEUzQVx1NURGMlx1ODlFNlx1NTNEMVx1RkYwQ1x1NUU3Nlx1NjI4QVx1OEZEOVx1NkIyMVx1ODlFNlx1NTNEMVx1OEJCMFx1OEZEQlx1NTE3M1x1ODA1NCBqb2IgXHU3Njg0XHU4RDI2XHU2NzJDXHUzMDAyXG4gICAqIEBwYXJhbSBzdWJzY3JpcHRpb24gXHU1NDdEXHU0RTJEXHU3Njg0XHU4QkEyXHU5NjA1XHUzMDAyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxuICAgKi9cbiAgZnVuY3Rpb24gZmlyZShzdWJzY3JpcHRpb246IFN1YnNjcmlwdGlvbik6IHZvaWQge1xuICAgIGNvbnN0IGF0ID0gbm93KClcbiAgICBzdG9yZS51cGRhdGVTdWJzY3JpcHRpb24oc3Vic2NyaXB0aW9uLmlkLCB7XG4gICAgICB0cmlnZ2VyZWRDb3VudDogc3Vic2NyaXB0aW9uLnRyaWdnZXJlZENvdW50ICsgMSxcbiAgICAgIGxhc3RUcmlnZ2VyZWRBdDogYXQsXG4gICAgICAuLi4oc3Vic2NyaXB0aW9uLm9uY2UgPyB7IHN0YXR1czogJ2VuZGVkJyBhcyBjb25zdCB9IDoge30pLFxuICAgIH0pXG4gICAgaWYgKHN1YnNjcmlwdGlvbi5qb2JJZCkge1xuICAgICAgc3RvcmUuYWRkVG9vbFJlc3VsdChzdWJzY3JpcHRpb24uam9iSWQsIHtcbiAgICAgICAgbmFtZTogJ3RyaWdnZXJTdWJzY3JpcHRpb24nLFxuICAgICAgICBwYXJhbXM6IHsgaWQ6IHN1YnNjcmlwdGlvbi5pZCB9LFxuICAgICAgICByZXR1cm5zOiB7IG9rOiB0cnVlLCB0cmlnZ2VyQWN0aW9uOiBzdWJzY3JpcHRpb24udHJpZ2dlckFjdGlvbiwgam9iSWQ6IHN1YnNjcmlwdGlvbi5qb2JJZCB9LFxuICAgICAgICBhdCxcbiAgICAgIH0pXG4gICAgfVxuICB9XG59XG5cbi8qKlxuICogXHU1MjI0XHU2NUFEXHU4RkQ5XHU2NzYxXHU2RDg4XHU2MDZGXHU2NjJGXHU1NDI2XHU1MDNDXHU1Rjk3XHU1NTI0XHU5MTkyIGFnZW50XHUzMDAyXG4gKiBAcGFyYW0gcHJvdmlkZXIgUVEgXHU2MkJEXHU4QzYxXHUzMDAyXG4gKiBAcGFyYW0gcmVjIFx1NTIxQVx1ODQzRFx1NUU5M1x1NzY4NFx1NkQ4OFx1NjA2Rlx1MzAwMlxuICogQHJldHVybnMgXHU5NzAwXHU4OTgxXHU1OTA0XHU3NDA2XHU4RkQ0XHU1NkRFIHRydWVcdTMwMDJcbiAqL1xuZnVuY3Rpb24gc2hvdWxkSGFuZGxlKHByb3ZpZGVyOiBDaGF0UHJvdmlkZXIsIHJlYzogRmVlZFJlY29yZCk6IGJvb2xlYW4ge1xuICBpZiAocmVjLnNyYyA9PT0gJ2JhY2tmaWxsJyAmJiByZWMuYmYgIT09ICdyZXN0YXJ0JyAmJiByZWMuYmYgIT09ICdyZWNvbm5lY3QnKSByZXR1cm4gZmFsc2VcbiAgaWYgKHJlYy5yZWNhbGxlZCkgcmV0dXJuIGZhbHNlXG4gIGlmIChyZWMudWlkID09PSBwcm92aWRlci5zZWxmVWluKSByZXR1cm4gZmFsc2VcbiAgcmV0dXJuIHJlYy50ZXh0LnRyaW0oKSAhPT0gJydcbn1cblxuLyoqXG4gKiBcdTUyMjRcdTY1QURcdTY2MkZcdTRFMERcdTY2MkZcdTRFM0JcdTRFQkFcdTc5QzFcdTgwNEFcdTMwMDJcbiAqIEBwYXJhbSBwcm92aWRlciBRUSBcdTYyQkRcdThDNjFcdTMwMDJcbiAqIEBwYXJhbSByZWMgXHU2RDg4XHU2MDZGXHUzMDAyXG4gKiBAcmV0dXJucyBcdTY2MkZcdTRFM0JcdTRFQkFcdTc5QzFcdTgwNEFcdThGRDRcdTU2REUgdHJ1ZVx1MzAwMlxuICovXG5mdW5jdGlvbiBpc01hc3RlclByaXZhdGUocHJvdmlkZXI6IENoYXRQcm92aWRlciwgcmVjOiBGZWVkUmVjb3JkKTogYm9vbGVhbiB7XG4gIHJldHVybiByZWMua2luZCA9PT0gJ3ByaXZhdGUnICYmIHJlYy5jaGF0SWQgPT09IGBwcml2YXRlOiR7cHJvdmlkZXIub3duZXJVaW59YFxufVxuXG4vKipcbiAqIFx1NTIyNFx1NjVBRFx1NkQ4OFx1NjA2Rlx1NjYyRlx1NTQyNlx1ODQzRFx1NTcyOFx1OEJBMlx1OTYwNVx1NzY4NFx1NzZEMVx1NTQyQ1x1ODMwM1x1NTZGNFx1OTFDQ1x1RkYwOFx1NTkxQVx1NEUyQVx1NEYxQVx1OEJERFx1NTNENlx1NUU3Nlx1OTZDNlx1RkYwOVx1MzAwMlxuICogQHBhcmFtIHN1YnNjcmlwdGlvbiBcdThCQTJcdTk2MDVcdTMwMDJcbiAqIEBwYXJhbSByZWMgXHU2RDg4XHU2MDZGXHUzMDAyXG4gKiBAcmV0dXJucyBcdTg0M0RcdTU3MjhcdTgzMDNcdTU2RjRcdTkxQ0NcdThGRDRcdTU2REUgdHJ1ZVx1MzAwMlxuICovXG5mdW5jdGlvbiBpblNjb3BlKHN1YnNjcmlwdGlvbjogU3Vic2NyaXB0aW9uLCByZWM6IEZlZWRSZWNvcmQpOiBib29sZWFuIHtcbiAgcmV0dXJuIHN1YnNjcmlwdGlvbi5zY29wZS5zb21lKChzY29wZSkgPT4ge1xuICAgIGlmIChzY29wZS5jaGF0SWQgIT09IHJlYy5jaGF0SWQpIHJldHVybiBmYWxzZVxuICAgIC8vIHNlbmRlcnMgXHU0RTNBIG51bGwgLyBcdTdBN0FcdTY1NzBcdTdFQzRcdTkwRkRcdTg4NjhcdTc5M0FcdTRFMERcdTk2NTBcdTUyMzZcdTUzRDFcdTkwMDFcdTgwMDVcbiAgICBpZiAoc2NvcGUuc2VuZGVycyA9PT0gbnVsbCB8fCBzY29wZS5zZW5kZXJzLmxlbmd0aCA9PT0gMCkgcmV0dXJuIHRydWVcbiAgICByZXR1cm4gc2NvcGUuc2VuZGVycy5pbmNsdWRlcyhyZWMudWlkKVxuICB9KVxufVxuXG4vKipcbiAqIGtleXdvcmQgXHU4OUU2XHU1M0QxXHU2NzYxXHU0RUY2XHU2NjJGXHU1NDI2XHU1NDdEXHU0RTJEXHVGRjA4a2V5d29yZHMgXHU0RTNBXHU3QTdBXHU4ODY4XHU3OTNBXHU0RUZCXHU2MTBGXHU2RDg4XHU2MDZGXHVGRjA5XHUzMDAyXG4gKiBAcGFyYW0gc3Vic2NyaXB0aW9uIFx1OEJBMlx1OTYwNVx1MzAwMlxuICogQHBhcmFtIHRleHQgXHU2RDg4XHU2MDZGXHU2NTg3XHU2NzJDXHUzMDAyXG4gKiBAcmV0dXJucyBcdTU0N0RcdTRFMkRcdThGRDRcdTU2REUgdHJ1ZVx1MzAwMlxuICovXG5mdW5jdGlvbiBrZXl3b3JkTWF0Y2hlcyhzdWJzY3JpcHRpb246IFN1YnNjcmlwdGlvbiwgdGV4dDogc3RyaW5nKTogYm9vbGVhbiB7XG4gIGlmIChzdWJzY3JpcHRpb24udHJpZ2dlci50eXBlICE9PSAna2V5d29yZCcpIHJldHVybiBmYWxzZVxuICBjb25zdCBrZXl3b3JkcyA9IHN1YnNjcmlwdGlvbi50cmlnZ2VyLmtleXdvcmRzXG4gIGlmIChrZXl3b3Jkcy5sZW5ndGggPT09IDApIHJldHVybiB0cnVlXG4gIGNvbnN0IGxvd2VyID0gdGV4dC50b0xvd2VyQ2FzZSgpXG4gIHJldHVybiBrZXl3b3Jkcy5zb21lKCh3b3JkKSA9PiBsb3dlci5pbmNsdWRlcyh3b3JkLnRvTG93ZXJDYXNlKCkpKVxufVxuXG4vKipcbiAqIFx1NjI4QVx1NTkxQVx1ODg0Q1x1NjU4N1x1NjcyQ1x1NTM4Qlx1NjIxMFx1NEUwMFx1ODg0Q1x1RkYwOFx1NjVFNVx1NUZEN1x1OTFDQ1x1NzUyOFx1RkYwOVx1MzAwMlxuICogQHBhcmFtIHRleHQgXHU1MzlGXHU1OUNCXHU2NTg3XHU2NzJDXHUzMDAyXG4gKiBAcmV0dXJucyBcdTUzNTVcdTg4NENcdTY1ODdcdTY3MkNcdTMwMDJcbiAqL1xuZnVuY3Rpb24gb25lTGluZSh0ZXh0OiBzdHJpbmcpOiBzdHJpbmcge1xuICByZXR1cm4gdGV4dC5yZXBsYWNlKC9cXHMrL2csICcgJykudHJpbSgpXG59XG4iLCAiLy8gTHVtYSBcdTAwQjcgXHU1QjlBXHU2NUY2XHU1NTI0XHU5MTkyXHU1NjY4XHVGRjFBXHU3NkVGXHU3NzQwIFNjaGVkdWxlciBcdTc2ODQgbmV4dFJ1bkF0XHVGRjBDXHU1MjMwXHU3MEI5XHU2MjhBIHRyaWdnZXJBY3Rpb24gXHU0RUE0XHU3RUQ5IGFnZW50XHUzMDAyXHJcbi8vXHJcbi8vIFx1OEJCRVx1OEJBMVx1ODk4MVx1NzBCOVx1RkYxQVxyXG4vLyAgIC0gXHU1MTY4XHU1QzQwXHU1M0VBXHU2NzA5XHU0RTAwXHU0RTJBIHNldFRpbWVvdXRcdUZGMENcdTZCQ0ZcdTZCMjEgdGljayBcdTU0MEVcdTYzMDlcdTMwMENcdTY3MDBcdThGRDFcdTc2ODQgbmV4dFJ1bkF0XHUzMDBEXHU5MUNEXHU2NUIwXHU0RTBBXHU1RjI2XHVGRjFCXHJcbi8vICAgLSBcdTY3MDBcdTk1N0ZcdTdCNDlcdTVGODVcdTY3MDlcdTRFMEFcdTk2NTBcdUZGMDhcdTlFRDhcdThCQTQgNjBzXHVGRjA5XHVGRjBDXHU3Q0ZCXHU3RURGXHU0RjExXHU3NzIwIC8gXHU2NTM5XHU2NUY2XHU5NDlGXHU1NDBFXHU2NzAwXHU1OTFBXHU0RTAwXHU0RTJBIHRpY2sgXHU1MTg1XHU3RUEwXHU2QjYzXHVGRjFCXHJcbi8vICAgLSBcdTUzRUFcdTg4NjVcdTg5RTZcdTUzRDFcdTRFMDBcdTZCMjFcdUZGMUFcdTRGMTFcdTc3MjBcdTY3MUZcdTk1RjRcdThERThcdThGQzdcdTU5MUFcdTRFMkEgY3JvbiBcdTU0NjhcdTY3MUZcdUZGMENcdTRFNUZcdTRFMERcdThGREVcdTdFRURcdTg4NjVcdThERDFcdUZGMENcdTkwN0ZcdTUxNERcdTk2RUFcdTVEMjlcdUZGMUJcclxuLy8gICAtIFx1NUI5QVx1NjVGNlx1NTY2OCB1bnJlZlx1RkYwQ1x1NEUwRFx1OTYzQlx1NTg1RVx1NUJCRlx1NEUzQlx1OEZEQlx1N0EwQlx1OTAwMFx1NTFGQVx1MzAwMlxyXG5cclxuaW1wb3J0IHR5cGUgeyBFbnRpdHlTdG9yZSB9IGZyb20gJy4vc3RvcmUuanMnXHJcbmltcG9ydCB0eXBlIHsgQWdlbnRFdmVudEtpbmQsIFdha2VDYXVzZSB9IGZyb20gJy4vdHlwZXMuanMnXHJcbmltcG9ydCB7IG5leHRDcm9uUnVuIH0gZnJvbSAnLi9jcm9uLmpzJ1xyXG5cclxuLyoqIFx1NTM1NVx1NkIyMVx1N0I0OVx1NUY4NVx1NEUwQVx1OTY1MFx1RkYxQVx1NTE1Q1x1NUU5NVx1N0NGQlx1N0VERlx1NEYxMVx1NzcyMCAvIFx1NjVGNlx1OTQ5Rlx1OEMwM1x1NjU3NFx1MzAwMiAqL1xyXG5jb25zdCBNQVhfV0FJVF9NUyA9IDYwXzAwMFxyXG5cclxuLyoqIFx1NUI5QVx1NjVGNlx1NTUyNFx1OTE5Mlx1NTY2OFx1NzY4NFx1NTIxQlx1NUVGQVx1NTNDMlx1NjU3MFx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIFNjaGVkdWxlclJ1bm5lck9wdGlvbnMge1xyXG4gIC8qKiBcdTVCOUVcdTRGNTNcdTRFRDNcdTVFOTNcdUZGMDhcdThCRkJcdTVCOUFcdTY1RjZcdTMwMDFcdTY1MzkgbmV4dFJ1bkF0XHVGRjA5XHUzMDAyICovXHJcbiAgc3RvcmU6IEVudGl0eVN0b3JlXHJcbiAgLyoqIFx1NjVGNlx1OTQ5Rlx1MzAwMiAqL1xyXG4gIG5vdzogKCkgPT4gbnVtYmVyXHJcbiAgLyoqIFx1NjI4QVx1NEUwMFx1NkIyMVx1NTUyNFx1OTE5Mlx1NjM5Mlx1OEZEQiBhZ2VudCBcdTk2MUZcdTUyMTdcdTMwMDIgKi9cclxuICBkaXNwYXRjaDogKHdha2U6IFdha2VDYXVzZSkgPT4gdm9pZFxyXG4gIC8qKiBcdTZEM0JcdTUyQThcdTY1RTVcdTVGRDdcdTMwMDIgKi9cclxuICBsb2c6IChraW5kOiBBZ2VudEV2ZW50S2luZCwgdGV4dDogc3RyaW5nKSA9PiB2b2lkXHJcbn1cclxuXHJcbi8qKiBcdTVCOUFcdTY1RjZcdTU1MjRcdTkxOTJcdTU2NjhcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBTY2hlZHVsZXJSdW5uZXIge1xyXG4gIC8qKiBcdTVGMDBcdTU5Q0JcdTc2RUZcdTY1RjZcdTk0OUZcdUZGMDhcdTkxQ0RcdTU5MERcdThDMDNcdTc1MjhcdTY1RTBcdTUyNkZcdTRGNUNcdTc1MjhcdUZGMDlcdTMwMDIgKi9cclxuICBzdGFydCgpOiB2b2lkXHJcbiAgLyoqIFx1NTA1Q1x1NkI2Mlx1NzZFRlx1NjVGNlx1OTQ5Rlx1RkYwOHJlc2V0IFx1NjVGNlx1NzUyOFx1RkYwOVx1MzAwMiAqL1xyXG4gIHN0b3AoKTogdm9pZFxyXG4gIC8qKiBcdTdBQ0JcdTUzNzNcdTY4QzBcdTY3RTVcdTRFMDBcdTZCMjFcdTUyMzBcdTY3MUZcdTVCOUFcdTY1RjZcdUZGMDhcdTZENEJcdThCRDVcdTc2RjRcdTYzQTVcdThDMDNcdTc1MjhcdUZGMENcdTRFMERcdTdCNDlcdTc3MUZcdTVCOUVcdThCQTFcdTY1RjZcdTU2NjhcdUZGMDlcdTMwMDIgKi9cclxuICB0aWNrKCk6IHZvaWRcclxuICAvKipcclxuICAgKiBcdTVCOUFcdTY1RjZcdTk2QzZcdTU0MDhcdTg4QUJcdTY1MzlcdTUyQThcdTU0MEVcdTkxQ0RcdTY1QjBcdTRFMEFcdTVGMjZcdTMwMDJcclxuICAgKiBcdTU1MjRcdTkxOTJcdThGQzdcdTdBMEJcdTRFMkRcdTc2ODRcdTVERTVcdTUxNzdcdUZGMDhzY2hlZHVsZXIgXHU1MjFCXHU1RUZBIC8gXHU1M0Q2XHU2RDg4XHUzMDAxam9iIFx1NjZGNFx1NjVCMFx1RkYwOVx1NjUzOVx1NEU4Nlx1NUI5RVx1NEY1M1x1RkYwQ1xyXG4gICAqIFx1NEY0NiB0aW1lciBcdTUzRUFcdTU3Mjggc3RhcnQgLyB0aWNrIFx1NjVGNlx1NEUwQVx1NUYyNlx1RkYwQ1x1NUZDNVx1OTg3Qlx1NTcyOFx1OEZEOVx1OTFDQ1x1ODg2NVx1NEUwMFx1NkIyMVx1RkYwQ1x1NTQyNlx1NTIxOVx1NjVCMFx1NUI5QVx1NjVGNlx1NkMzOFx1OEZEQ1x1NEUwRFx1ODlFNlx1NTNEMVx1MzAwMlxyXG4gICAqL1xyXG4gIHJlZnJlc2goKTogdm9pZFxyXG59XHJcblxyXG4vKipcclxuICogXHU1RUZBXHU0RTAwXHU0RTJBXHU1QjlBXHU2NUY2XHU1NTI0XHU5MTkyXHU1NjY4XHUzMDAyXHJcbiAqIEBwYXJhbSBvcHRpb25zIFx1ODlDMSBTY2hlZHVsZXJSdW5uZXJPcHRpb25zXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NTUyNFx1OTE5Mlx1NTY2OFx1NUI5RVx1NEY4Qlx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIGNyZWF0ZVNjaGVkdWxlclJ1bm5lcihvcHRpb25zOiBTY2hlZHVsZXJSdW5uZXJPcHRpb25zKTogU2NoZWR1bGVyUnVubmVyIHtcclxuICBjb25zdCB7IHN0b3JlLCBub3csIGRpc3BhdGNoLCBsb2cgfSA9IG9wdGlvbnNcclxuICAvKiogXHU1RjUzXHU1MjREXHU2MzAyXHU1NzI4XHU2NUY2XHU5NDlGXHU0RTBBXHU3Njg0IHRpbWVyXHVGRjFCXHU2Q0ExXHU2NzA5XHU1Rjg1XHU4OUU2XHU1M0QxXHU1QjlBXHU2NUY2XHU2NUY2XHU0RTNBIG51bGxcdTMwMDIgKi9cclxuICBsZXQgdGltZXI6IFJldHVyblR5cGU8dHlwZW9mIHNldFRpbWVvdXQ+IHwgbnVsbCA9IG51bGxcclxuICAvKiogXHU2NjJGXHU1NDI2XHU1OTA0XHU0RThFXHU4RkQwXHU4ODRDXHU3MkI2XHU2MDAxXHUzMDAyICovXHJcbiAgbGV0IHJ1bm5pbmcgPSBmYWxzZVxyXG5cclxuICAvKipcclxuICAgKiBcdTYzMDlcdTY3MDBcdThGRDFcdTc2ODQgbmV4dFJ1bkF0IFx1OTFDRFx1NjVCMFx1NEUwQVx1NUYyNlx1RkYwOFx1NjcwMFx1NTkxQVx1N0I0OSBNQVhfV0FJVF9NU1x1RkYwOVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIGFybSgpOiB2b2lkIHtcclxuICAgIGlmICh0aW1lciAhPT0gbnVsbCkge1xyXG4gICAgICBjbGVhclRpbWVvdXQodGltZXIpXHJcbiAgICAgIHRpbWVyID0gbnVsbFxyXG4gICAgfVxyXG4gICAgaWYgKCFydW5uaW5nKSByZXR1cm5cclxuXHJcbiAgICBjb25zdCBhdCA9IG5vdygpXHJcbiAgICBsZXQgbmV4dDogbnVtYmVyIHwgbnVsbCA9IG51bGxcclxuICAgIGZvciAoY29uc3Qgc2NoZWR1bGVyIG9mIHN0b3JlLnNjaGVkdWxlcnMoKSkge1xyXG4gICAgICBpZiAoc2NoZWR1bGVyLnN0YXR1cyAhPT0gJ2FjdGl2ZScgfHwgc2NoZWR1bGVyLm5leHRSdW5BdCA9PT0gbnVsbCkgY29udGludWVcclxuICAgICAgaWYgKG5leHQgPT09IG51bGwgfHwgc2NoZWR1bGVyLm5leHRSdW5BdCA8IG5leHQpIG5leHQgPSBzY2hlZHVsZXIubmV4dFJ1bkF0XHJcbiAgICB9XHJcbiAgICBpZiAobmV4dCA9PT0gbnVsbCkgcmV0dXJuXHJcblxyXG4gICAgY29uc3QgZGVsYXkgPSBNYXRoLm1pbihNYXRoLm1heChuZXh0IC0gYXQsIDApLCBNQVhfV0FJVF9NUylcclxuICAgIHRpbWVyID0gc2V0VGltZW91dCgoKSA9PiB7XHJcbiAgICAgIHRpbWVyID0gbnVsbFxyXG4gICAgICB0aWNrKClcclxuICAgIH0sIGRlbGF5KVxyXG4gICAgLy8gTm9kZSBcdTczQUZcdTU4ODNcdTkxQ0MgdW5yZWYgXHU2Mzg5XHVGRjBDXHU5MDdGXHU1MTREXHU1QjlBXHU2NUY2XHU1NjY4XHU2MjhBXHU1QkJGXHU0RTNCXHU4RkRCXHU3QTBCXHU1NDBBXHU0RjRGXHVGRjA4XHU2RDRGXHU4OUM4XHU1NjY4XHU3M0FGXHU1ODgzXHU2Q0ExXHU2NzA5XHU2QjY0XHU2NUI5XHU2Q0Q1XHVGRjA5XHJcbiAgICA7KHRpbWVyIGFzIHVua25vd24gYXMgeyB1bnJlZj86ICgpID0+IHZvaWQgfSkudW5yZWY/LigpXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTY4QzBcdTY3RTVcdTVFNzZcdTg5RTZcdTUzRDFcdTYyNDBcdTY3MDlcdTUyMzBcdTY3MUZcdTVCOUFcdTY1RjZcdUZGMENcdTcxMzZcdTU0MEVcdTkxQ0RcdTY1QjBcdTRFMEFcdTVGMjZcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiB0aWNrKCk6IHZvaWQge1xyXG4gICAgY29uc3QgYXQgPSBub3coKVxyXG4gICAgY29uc3QgZHVlID0gc3RvcmUuc2NoZWR1bGVycygpLmZpbHRlcihcclxuICAgICAgKHNjaGVkdWxlcikgPT5cclxuICAgICAgICBzY2hlZHVsZXIuc3RhdHVzID09PSAnYWN0aXZlJyAmJiBzY2hlZHVsZXIubmV4dFJ1bkF0ICE9PSBudWxsICYmIHNjaGVkdWxlci5uZXh0UnVuQXQgPD0gYXQsXHJcbiAgICApXHJcblxyXG4gICAgZm9yIChjb25zdCBzY2hlZHVsZXIgb2YgZHVlKSB7XHJcbiAgICAgIC8vIFx1NTE1Q1x1NUU5NVx1NUI4OFx1NTM2Qlx1RkYxQVx1NTE3M1x1ODA1NFx1NEVGQlx1NTJBMVx1NURGMlx1N0VEM1x1Njc1Rlx1RkYwOFx1NjIxNlx1NURGMlx1NEUwRFx1NUI1OFx1NTcyOFx1RkYwOVx1NjVGNlx1NEUwRFx1NTE4RFx1NTUyNFx1OTE5Mlx1RkYwQ1x1NzZGNFx1NjNBNVx1NjI4QVx1NUI5QVx1NjVGNlx1NjUzNlx1NjM4OVxyXG4gICAgICBpZiAoc3RvcmUuam9iRW5kZWQoc2NoZWR1bGVyLmpvYklkKSkge1xyXG4gICAgICAgIHN0b3JlLnVwZGF0ZVNjaGVkdWxlcihzY2hlZHVsZXIuaWQsIHsgc3RhdHVzOiAnZW5kZWQnLCBuZXh0UnVuQXQ6IG51bGwgfSlcclxuICAgICAgICBsb2coJ3NraXAnLCBgXHU1QjlBXHU2NUY2ICR7c2NoZWR1bGVyLmlkfSBcdTc2ODRcdTUxNzNcdTgwNTRcdTRFRkJcdTUyQTEgJHtzY2hlZHVsZXIuam9iSWR9IFx1NURGMlx1N0VEM1x1Njc1Rlx1RkYwQ1x1OERGM1x1OEZDN1x1NUU3Nlx1NTE3M1x1OTVFRGApXHJcbiAgICAgICAgY29udGludWVcclxuICAgICAgfVxyXG5cclxuICAgICAgY29uc3Qgam9iSWQgPSBzY2hlZHVsZXIuam9iSWRcclxuICAgICAgY29uc3QgaXNPbmNlID0gc2NoZWR1bGVyLnRyaWdnZXIudHlwZSA9PT0gJ29uY2UnXHJcbiAgICAgIGNvbnN0IG5leHRSdW5BdCA9XHJcbiAgICAgICAgc2NoZWR1bGVyLnRyaWdnZXIudHlwZSA9PT0gJ2Nyb24nXHJcbiAgICAgICAgICA/IG5leHRDcm9uUnVuKHNjaGVkdWxlci50cmlnZ2VyLmV4cHJlc3Npb24sIGF0LCBzY2hlZHVsZXIudHJpZ2dlci50aW1lem9uZSlcclxuICAgICAgICAgIDogbnVsbFxyXG5cclxuICAgICAgc3RvcmUudXBkYXRlU2NoZWR1bGVyKHNjaGVkdWxlci5pZCwge1xyXG4gICAgICAgIGxhc3RSdW5BdDogYXQsXHJcbiAgICAgICAgcnVuQ291bnQ6IHNjaGVkdWxlci5ydW5Db3VudCArIDEsXHJcbiAgICAgICAgbmV4dFJ1bkF0LFxyXG4gICAgICAgIC8vIFx1NEUwMFx1NkIyMVx1NjAyN1x1NUI5QVx1NjVGNlx1ODlFNlx1NTNEMVx1NTQwRVx1ODFFQVx1NTJBOFx1N0VEM1x1Njc1RlxyXG4gICAgICAgIC4uLihpc09uY2UgPyB7IHN0YXR1czogJ2VuZGVkJyBhcyBjb25zdCB9IDoge30pLFxyXG4gICAgICB9KVxyXG5cclxuICAgICAgaWYgKGpvYklkKSB7XHJcbiAgICAgICAgc3RvcmUuYWRkVG9vbFJlc3VsdChqb2JJZCwge1xyXG4gICAgICAgICAgbmFtZTogJ3NjaGVkdWxlcicsXHJcbiAgICAgICAgICBwYXJhbXM6IHsgaWQ6IHNjaGVkdWxlci5pZCB9LFxyXG4gICAgICAgICAgcmV0dXJuczogeyBvazogdHJ1ZSwgdHJpZ2dlckFjdGlvbjogc2NoZWR1bGVyLnRyaWdnZXJBY3Rpb24sIG5leHRSdW5BdCB9LFxyXG4gICAgICAgICAgYXQsXHJcbiAgICAgICAgfSlcclxuICAgICAgfVxyXG5cclxuICAgICAgbG9nKCd3YWtlJywgYFx1NUI5QVx1NjVGNiAke3NjaGVkdWxlci5pZH0gXHU1MjMwXHU3MEI5XHVGRjFBJHtzY2hlZHVsZXIudGl0bGV9XHVGRjA4XHU1MkE4XHU0RjVDXHVGRjFBJHtzY2hlZHVsZXIudHJpZ2dlckFjdGlvbn1cdUZGMDlgKVxyXG4gICAgICBkaXNwYXRjaCh7IGtpbmQ6ICdzY2hlZHVsZXInLCBzY2hlZHVsZXJJZDogc2NoZWR1bGVyLmlkLCBqb2JJZCwgdHJpZ2dlckFjdGlvbjogc2NoZWR1bGVyLnRyaWdnZXJBY3Rpb24gfSlcclxuICAgIH1cclxuXHJcbiAgICBhcm0oKVxyXG4gIH1cclxuXHJcbiAgcmV0dXJuIHtcclxuICAgIHN0YXJ0KCkge1xyXG4gICAgICBydW5uaW5nID0gdHJ1ZVxyXG4gICAgICBhcm0oKVxyXG4gICAgfSxcclxuXHJcbiAgICBzdG9wKCkge1xyXG4gICAgICBydW5uaW5nID0gZmFsc2VcclxuICAgICAgaWYgKHRpbWVyICE9PSBudWxsKSB7XHJcbiAgICAgICAgY2xlYXJUaW1lb3V0KHRpbWVyKVxyXG4gICAgICAgIHRpbWVyID0gbnVsbFxyXG4gICAgICB9XHJcbiAgICB9LFxyXG5cclxuICAgIHRpY2ssXHJcblxyXG4gICAgcmVmcmVzaCgpIHtcclxuICAgICAgYXJtKClcclxuICAgIH0sXHJcbiAgfVxyXG59XHJcbiIsICIvLyBMdW1hIFx1MDBCNyBhZ2VudC1sb29wIFx1NzY4NFx1NURFNVx1NTE3N1x1OTZDNlx1MzAwMlxuLy9cbi8vIFx1NkEyMVx1NTc4Qlx1NTNFQVx1ODBGRFx1OTAxQVx1OEZDN1x1OEZEOVx1OTFDQ1x1NzY4NFx1NURFNVx1NTE3N1x1NjUzOVx1NTNEOFx1NEUxNlx1NzU0Q1x1RkYxQVx1NjdFNVx1NEYxQVx1OEJERCAvIFx1NjdFNVx1NkQ4OFx1NjA2RiAvIFx1NUVGQVx1NEVGQlx1NTJBMSAvIFx1NTNEMVx1NkQ4OFx1NjA2RiAvIFx1OTVFRVx1NEUzQlx1NEVCQSAvXG4vLyBcdTVFRkFcdThCQTJcdTk2MDUgLyBcdTg5RTZcdTUzRDFcdThCQTJcdTk2MDUgLyBcdTVFRkFcdTVCOUFcdTY1RjZcdTMwMDJcdTZCQ0ZcdTRFMkFcdTVERTVcdTUxNzdcdTkwRkRcdThGRDRcdTU2REVcdTdFQUYgSlNPTlx1RkYwQ2xvb3AgXHU0RjFBXHU2MjhBXHU1QjgzXHU4QkIwXHU4RkRCXHU1RjUzXHU1MjREIEpvYiBcdTc2ODRcdThEMjZcdTY3MkNcdTMwMDJcbi8vIFx1NTNDMlx1NjU3MFx1NjgyMVx1OUE4Q1x1NTkzMVx1OEQyNVx1NEUwRFx1NjI5Qlx1NUYwMlx1NUUzOFx1RkYwQ1x1N0VERlx1NEUwMFx1OEZENFx1NTZERSB7IG9rOmZhbHNlLCBlcnJvciB9XHVGRjBDXHU4QkE5XHU2QTIxXHU1NzhCXHU4MUVBXHU1REYxXHU2NTM5XHU2QjYzXHUzMDAyXG5cbmltcG9ydCB0eXBlIHsgQ2hhdFByb3ZpZGVyLCBDb250YWN0LCBTZW5kVGFyZ2V0IH0gZnJvbSAnLi9wb3J0cy5qcydcbmltcG9ydCB0eXBlIHsgRW50aXR5U3RvcmUgfSBmcm9tICcuL3N0b3JlLmpzJ1xuaW1wb3J0IHR5cGUgeyBUb29sU2NoZW1hIH0gZnJvbSAnLi9sbG0uanMnXG5pbXBvcnQgdHlwZSB7IEpvYlN0YXRlLCBTY2hlZHVsZXIsIFNjaGVkdWxlclRyaWdnZXIsIFN1YnNjcmlwdGlvbiwgU3Vic2NyaXB0aW9uVHJpZ2dlciwgV2F0Y2hTY29wZSB9IGZyb20gJy4vdHlwZXMuanMnXG5pbXBvcnQgeyBERUZBVUxUX1RJTUVaT05FLCBmb3JtYXRab25lZCwgaXNWYWxpZFRpbWVab25lLCBuZXh0Q3JvblJ1biwgcGFyc2VDcm9uIH0gZnJvbSAnLi9jcm9uLmpzJ1xuXG4vKiogXHU0RTAwXHU2QjIxXHU1REU1XHU1MTc3XHU2MjY3XHU4ODRDXHU3Njg0XHU3M0FGXHU1ODgzXHUzMDAyICovXG5leHBvcnQgaW50ZXJmYWNlIFRvb2xSdW50aW1lIHtcbiAgLyoqIFFRIFx1NjJCRFx1OEM2MVx1RkYwOFx1NTNEMVx1NkQ4OFx1NjA2RiAvIFx1NjdFNVx1NEYxQVx1OEJERCAvIFx1OEJGQlx1NTM4Nlx1NTNGMlx1RkYwOVx1MzAwMiAqL1xuICBwcm92aWRlcjogQ2hhdFByb3ZpZGVyXG4gIC8qKiBcdTVCOUVcdTRGNTNcdTRFRDNcdTVFOTNcdUZGMDhcdTRFRkJcdTUyQTEgLyBcdThCQTJcdTk2MDVcdUZGMDlcdTMwMDIgKi9cbiAgc3RvcmU6IEVudGl0eVN0b3JlXG4gIC8qKiBcdTY1RjZcdTk0OUZcdTMwMDIgKi9cbiAgbm93OiAoKSA9PiBudW1iZXJcbiAgLyoqIFx1NUY1M1x1NTI0RFx1NTUyNFx1OTE5Mlx1NTE3M1x1ODA1NFx1NzY4NFx1NEVGQlx1NTJBMVx1RkYxQlx1NURFNVx1NTE3N1x1NkNBMVx1NjMwN1x1NUI5QSBqb2JJZCBcdTY1RjZcdTc1MjhcdTVCODNcdTVGNTJcdThEMjZcdTMwMDIgKi9cbiAgam9iSWQ6IHN0cmluZyB8IG51bGxcbiAgLyoqIFx1NUY1M1x1NTI0RFx1NTUyNFx1OTE5Mlx1NjI0MFx1NTcyOFx1NEYxQVx1OEJERFx1RkYxQlx1NURFNVx1NTE3N1x1NTNDMlx1NjU3MFx1N0YzQVx1NzcwMVx1NjVGNlx1NTE1Q1x1NUU5NVx1MzAwMiAqL1xuICBjaGF0SWQ6IHN0cmluZ1xufVxuXG4vKiogXHU0RTAwXHU2QjIxXHU1REU1XHU1MTc3XHU2MjY3XHU4ODRDXHU3Njg0XHU3RUQzXHU2NzlDXHUzMDAyICovXG5leHBvcnQgaW50ZXJmYWNlIFRvb2xPdXRjb21lIHtcbiAgLyoqIFx1OEZENFx1NTZERVx1N0VEOVx1NkEyMVx1NTc4Qlx1NzY4NCBKU09OXHUzMDAyICovXG4gIHJldHVybnM6IFJlY29yZDxzdHJpbmcsIHVua25vd24+XG4gIC8qKiBcdThGRDlcdTZCMjFcdThDMDNcdTc1MjhcdTVGNTJcdTVDNUVcdTc2ODQgam9iXHVGRjA4bnVsbCBcdTg4NjhcdTc5M0FcdTRFMERcdTUxNjVcdThEMjZcdUZGMDlcdTMwMDIgKi9cbiAgam9iSWQ6IHN0cmluZyB8IG51bGxcbn1cblxuLyoqIFx1N0VEOVx1NkEyMVx1NTc4Qlx1NzcwQlx1NzY4NFx1NURFNVx1NTE3N1x1NThGMFx1NjYwRVx1NTIxN1x1ODg2OFx1MzAwMiAqL1xuZXhwb3J0IGNvbnN0IFRPT0xfU0NIRU1BUzogVG9vbFNjaGVtYVtdID0gW1xuICB7XG4gICAgbmFtZTogJ3F1ZXJ5Q29udGFjdHMnLFxuICAgIGRlc2NyaXB0aW9uOlxuICAgICAgJ1x1NjdFNVx1OEJFMlx1NjczQVx1NTY2OFx1NEVCQVx1NjI0MFx1NTcyOFx1NzY4NFx1NEYxQVx1OEJERFx1RkYwOFx1N0ZBNFx1ODA0QSAvIFx1NzlDMVx1ODA0QVx1RkYwOVx1MzAwMlx1NEYyMCBjaGF0SWQgXHU2NUY2XHU1QzU1XHU1RjAwXHU4QkU1XHU3RkE0XHU2MjEwXHU1NDU4XHVGRjFCXHU0RjIwIGtleXdvcmQgXHU2NUY2XHU2MzA5XHU1NDBEXHU1QjU3XHU2MjE2IGNoYXRJZCBcdThGQzdcdTZFRTRcdTMwMDJcdTRFMERcdTc3RTVcdTkwNTMgY2hhdElkIFx1NjVGNlx1NTE0OFx1NzUyOFx1NUI4M1x1MzAwMicsXG4gICAgcGFyYW1ldGVyczoge1xuICAgICAgdHlwZTogJ29iamVjdCcsXG4gICAgICBwcm9wZXJ0aWVzOiB7XG4gICAgICAgIGNoYXRJZDogeyB0eXBlOiAnc3RyaW5nJywgZGVzY3JpcHRpb246ICdcdTg5ODFcdTVDNTVcdTVGMDBcdTYyMTBcdTU0NThcdTc2ODRcdTdGQTRcdTRGMUFcdThCREQgaWRcdUZGMENcdTRGOEJcdTU5ODIgZ3JvdXA6MzAwMDEnIH0sXG4gICAgICAgIGtleXdvcmQ6IHsgdHlwZTogJ3N0cmluZycsIGRlc2NyaXB0aW9uOiAnXHU2MzA5XHU3RkE0XHU1NDBEIC8gXHU2NjM1XHU3OUYwIC8gY2hhdElkIFx1OEZDN1x1NkVFNCcgfSxcbiAgICAgIH0sXG4gICAgICBhZGRpdGlvbmFsUHJvcGVydGllczogZmFsc2UsXG4gICAgfSxcbiAgfSxcbiAge1xuICAgIG5hbWU6ICdxdWVyeU1lc3NhZ2VzJyxcbiAgICBkZXNjcmlwdGlvbjogJ1x1OEJGQlx1NTNENlx1NjdEMFx1NEUyQVx1NEYxQVx1OEJERFx1NjcwMFx1OEZEMVx1NzY4NFx1NkQ4OFx1NjA2Rlx1MzAwMlx1NTNFRlx1NzUyOFx1NEU4RVx1Nzg2RVx1OEJBNFx1NEUwQVx1NEUwQlx1NjU4N1x1NjIxNlx1NjgzOFx1NUJGOVx1OEJBMlx1OTYwNVx1Njc2MVx1NEVGNlx1MzAwMicsXG4gICAgcGFyYW1ldGVyczoge1xuICAgICAgdHlwZTogJ29iamVjdCcsXG4gICAgICBwcm9wZXJ0aWVzOiB7XG4gICAgICAgIGNoYXRJZDogeyB0eXBlOiAnc3RyaW5nJywgZGVzY3JpcHRpb246ICdcdTRGMUFcdThCREQgaWRcdUZGMENcdTRGOEJcdTU5ODIgZ3JvdXA6MzAwMDEgXHU2MjE2IHByaXZhdGU6MTAwMDAnIH0sXG4gICAgICAgIGxpbWl0OiB7IHR5cGU6ICdudW1iZXInLCBkZXNjcmlwdGlvbjogJ1x1NTNENlx1NjcwMFx1OEZEMVx1NTkxQVx1NUMxMVx1Njc2MVx1RkYwQ1x1OUVEOFx1OEJBNCAyMFx1RkYwQ1x1NjcwMFx1NTkxQSA1MCcgfSxcbiAgICAgICAga2V5d29yZDogeyB0eXBlOiAnc3RyaW5nJywgZGVzY3JpcHRpb246ICdcdTUzRUFcdTRGRERcdTc1NTlcdTUzMDVcdTU0MkJcdThCRTVcdTUxNzNcdTk1MkVcdThCQ0RcdTc2ODRcdTZEODhcdTYwNkYnIH0sXG4gICAgICB9LFxuICAgICAgcmVxdWlyZWQ6IFsnY2hhdElkJ10sXG4gICAgICBhZGRpdGlvbmFsUHJvcGVydGllczogZmFsc2UsXG4gICAgfSxcbiAgfSxcbiAge1xuICAgIG5hbWU6ICdxdWVyeUpvYnMnLFxuICAgIGRlc2NyaXB0aW9uOiAnXHU2N0U1XHU4QkUyXHU0RUZCXHU1MkExXHU1MjE3XHU4ODY4XHVGRjFCXHU0RjIwIGlkIFx1NjVGNlx1NjdFNVx1NTM1NVx1NEUyQVx1NEVGQlx1NTJBMVx1RkYwOFx1NTQyQlx1NUI4Q1x1NjU3NFx1NURFNVx1NTE3N1x1NjI2N1x1ODg0Q1x1OEQyNlx1NjcyQ1x1RkYwOVx1MzAwMicsXG4gICAgcGFyYW1ldGVyczoge1xuICAgICAgdHlwZTogJ29iamVjdCcsXG4gICAgICBwcm9wZXJ0aWVzOiB7IGlkOiB7IHR5cGU6ICdzdHJpbmcnLCBkZXNjcmlwdGlvbjogJ1x1NEVGQlx1NTJBMSBpZFx1RkYwQ1x1NEY4Qlx1NTk4MiBqb2ItMScgfSB9LFxuICAgICAgYWRkaXRpb25hbFByb3BlcnRpZXM6IGZhbHNlLFxuICAgIH0sXG4gIH0sXG4gIHtcbiAgICBuYW1lOiAnam9iJyxcbiAgICBkZXNjcmlwdGlvbjpcbiAgICAgICdcdTUyMUJcdTVFRkFcdTYyMTZcdTY2RjRcdTY1QjBcdTRFMDBcdTRFMkFcdTk1N0ZcdTY3MUZcdTRFRkJcdTUyQTFcdTMwMDJcdTRFMERcdTRGMjAgaWQgXHU4ODY4XHU3OTNBXHU2NUIwXHU1RUZBXHVGRjA4XHU4RkQ0XHU1NkRFXHU2NUIwIGlkXHVGRjA5XHVGRjFCXHU0RjIwIGlkIFx1ODg2OFx1NzkzQVx1NjZGNFx1NjVCMFx1NjQ1OFx1ODk4MSAvIFx1NzJCNlx1NjAwMVx1N0I0OVx1NUI1N1x1NkJCNVx1MzAwMlx1NTFFMVx1NjYyRlx1OTcwMFx1ODk4MVx1OERFOFx1NTkxQVx1OEY2RVx1NjNBOFx1OEZEQlx1NzY4NFx1NEU4Qlx1RkYwQ1x1OTBGRFx1NUU5NFx1OEJFNVx1NUVGQVx1NEVGQlx1NTJBMVx1MzAwMicsXG4gICAgcGFyYW1ldGVyczoge1xuICAgICAgdHlwZTogJ29iamVjdCcsXG4gICAgICBwcm9wZXJ0aWVzOiB7XG4gICAgICAgIGlkOiB7IHR5cGU6ICdzdHJpbmcnLCBkZXNjcmlwdGlvbjogJ1x1ODk4MVx1NjZGNFx1NjVCMFx1NzY4NFx1NEVGQlx1NTJBMSBpZFx1RkYxQlx1NjVCMFx1NUVGQVx1NjVGNlx1NEUwRFx1ODk4MVx1NEYyMCcgfSxcbiAgICAgICAgbmFtZTogeyB0eXBlOiAnc3RyaW5nJywgZGVzY3JpcHRpb246ICdcdTRFRkJcdTUyQTFcdTU0MEQnIH0sXG4gICAgICAgIGRlc2NyaXB0aW9uOiB7IHR5cGU6ICdzdHJpbmcnLCBkZXNjcmlwdGlvbjogJ1x1NUI4Q1x1NjU3NFx1OTcwMFx1NkM0Mlx1NjNDRlx1OEZGMCcgfSxcbiAgICAgICAgYWJzdHJhY3Q6IHsgdHlwZTogJ3N0cmluZycsIGRlc2NyaXB0aW9uOiAnXHU1RjUzXHU1MjREXHU4RkRCXHU1QzU1XHU2NDU4XHU4OTgxXHVGRjBDXHU0RjlCXHU0RTBCXHU0RTAwXHU4RjZFXHU1RkVCXHU5MDFGXHU2M0E1XHU0RTBBJyB9LFxuICAgICAgICBzdGF0ZTogeyB0eXBlOiAnc3RyaW5nJywgZW51bTogWyduZWVkc19pbmZvJywgJ3J1bm5pbmcnLCAnZG9uZScsICdzdG9wcGVkJ10sIGRlc2NyaXB0aW9uOiAnXHU0RUZCXHU1MkExXHU3MkI2XHU2MDAxJyB9LFxuICAgICAgfSxcbiAgICAgIGFkZGl0aW9uYWxQcm9wZXJ0aWVzOiBmYWxzZSxcbiAgICB9LFxuICB9LFxuICB7XG4gICAgbmFtZTogJ3NlbmRNZXNzYWdlJyxcbiAgICBkZXNjcmlwdGlvbjogJ1x1NUY4MFx1NjMwN1x1NUI5QVx1NEYxQVx1OEJERFx1NTNEMVx1NEUwMFx1Njc2MVx1NjU4N1x1NUI1N1x1NkQ4OFx1NjA2Rlx1MzAwMlx1NEUwRFx1OTcwMFx1ODk4MVx1NTZERVx1NTkwRFx1NjVGNlx1NEUwRFx1ODk4MVx1OEMwM1x1NzUyOFx1MzAwMicsXG4gICAgcGFyYW1ldGVyczoge1xuICAgICAgdHlwZTogJ29iamVjdCcsXG4gICAgICBwcm9wZXJ0aWVzOiB7XG4gICAgICAgIHRhcmdldDoge1xuICAgICAgICAgIHR5cGU6ICdvYmplY3QnLFxuICAgICAgICAgIGRlc2NyaXB0aW9uOiAnXHU1M0QxXHU1MjMwXHU1NEVBJyxcbiAgICAgICAgICBwcm9wZXJ0aWVzOiB7XG4gICAgICAgICAgICBraW5kOiB7IHR5cGU6ICdzdHJpbmcnLCBlbnVtOiBbJ2dyb3VwJywgJ3ByaXZhdGUnXSB9LFxuICAgICAgICAgICAgY2hhdElkOiB7IHR5cGU6ICdzdHJpbmcnLCBkZXNjcmlwdGlvbjogJ1x1NEYxQVx1OEJERCBpZFx1RkYwQ1x1NEY4Qlx1NTk4MiBwcml2YXRlOjEwMDAwJyB9LFxuICAgICAgICAgIH0sXG4gICAgICAgICAgcmVxdWlyZWQ6IFsna2luZCcsICdjaGF0SWQnXSxcbiAgICAgICAgICBhZGRpdGlvbmFsUHJvcGVydGllczogZmFsc2UsXG4gICAgICAgIH0sXG4gICAgICAgIHRleHQ6IHsgdHlwZTogJ3N0cmluZycsIGRlc2NyaXB0aW9uOiAnXHU2RDg4XHU2MDZGXHU1MTg1XHU1QkI5JyB9LFxuICAgICAgfSxcbiAgICAgIHJlcXVpcmVkOiBbJ3RhcmdldCcsICd0ZXh0J10sXG4gICAgICBhZGRpdGlvbmFsUHJvcGVydGllczogZmFsc2UsXG4gICAgfSxcbiAgfSxcbiAge1xuICAgIG5hbWU6ICdhc2snLFxuICAgIGRlc2NyaXB0aW9uOlxuICAgICAgJ1x1NTQxMVx1NjdEMFx1NEVCQVx1NjNEMFx1OTVFRVx1NUU3Nlx1N0I0OVx1NUY4NVx1NTZERVx1NTkwRFx1RkYxQVx1NTNEMVx1NTFGQVx1OTVFRVx1OTg5OFx1RkYwQ1x1NTQwQ1x1NjVGNlx1NTIxQlx1NUVGQVx1NEUwMFx1NEUyQSByZXBseSBcdThCQTJcdTk2MDVcdUZGMENcdTVCRjlcdTY1QjlcdTU2REVcdTU5MERcdTU0MEVcdTgxRUFcdTUyQThcdTU1MjRcdTkxOTJcdTVFNzZcdTdFRTdcdTdFRURcdTYzQThcdThGREIgam9iXHUzMDAyXHU5NzAwXHU4OTgxXHU0RTNCXHU0RUJBXHU3ODZFXHU4QkE0XHU0RkUxXHU2MDZGXHU2NUY2XHU0RjE4XHU1MTQ4XHU3NTI4XHU1QjgzXHUzMDAyJyxcbiAgICBwYXJhbWV0ZXJzOiB7XG4gICAgICB0eXBlOiAnb2JqZWN0JyxcbiAgICAgIHByb3BlcnRpZXM6IHtcbiAgICAgICAgam9iSWQ6IHsgdHlwZTogJ3N0cmluZycsIGRlc2NyaXB0aW9uOiAnXHU1MTczXHU4MDU0XHU0RUZCXHU1MkExIGlkJyB9LFxuICAgICAgICB0YXJnZXQ6IHtcbiAgICAgICAgICB0eXBlOiAnb2JqZWN0JyxcbiAgICAgICAgICBkZXNjcmlwdGlvbjogJ1x1OTVFRVx1OEMwMScsXG4gICAgICAgICAgcHJvcGVydGllczoge1xuICAgICAgICAgICAga2luZDogeyB0eXBlOiAnc3RyaW5nJywgZW51bTogWydncm91cCcsICdwcml2YXRlJ10gfSxcbiAgICAgICAgICAgIGNoYXRJZDogeyB0eXBlOiAnc3RyaW5nJyB9LFxuICAgICAgICAgIH0sXG4gICAgICAgICAgcmVxdWlyZWQ6IFsna2luZCcsICdjaGF0SWQnXSxcbiAgICAgICAgICBhZGRpdGlvbmFsUHJvcGVydGllczogZmFsc2UsXG4gICAgICAgIH0sXG4gICAgICAgIHRleHQ6IHsgdHlwZTogJ3N0cmluZycsIGRlc2NyaXB0aW9uOiAnXHU5NUVFXHU5ODk4XHU1MTg1XHU1QkI5JyB9LFxuICAgICAgICByZXBseVNjb3BlOiB7XG4gICAgICAgICAgdHlwZTogJ29iamVjdCcsXG4gICAgICAgICAgZGVzY3JpcHRpb246ICdcdTc2RDFcdTU0MkNcdTU0RUFcdTkxQ0NcdTc2ODRcdTU2REVcdTU5MERcdUZGMUJcdTdGM0FcdTc3MDFcdTdCNDlcdTRFOEUgdGFyZ2V0JyxcbiAgICAgICAgICBwcm9wZXJ0aWVzOiB7XG4gICAgICAgICAgICBraW5kOiB7IHR5cGU6ICdzdHJpbmcnLCBlbnVtOiBbJ2dyb3VwJywgJ3ByaXZhdGUnXSB9LFxuICAgICAgICAgICAgY2hhdElkOiB7IHR5cGU6ICdzdHJpbmcnIH0sXG4gICAgICAgICAgICBzZW5kZXJzOiB7XG4gICAgICAgICAgICAgIHR5cGU6ICdhcnJheScsXG4gICAgICAgICAgICAgIGl0ZW1zOiB7IHR5cGU6ICdzdHJpbmcnIH0sXG4gICAgICAgICAgICAgIGRlc2NyaXB0aW9uOiAnXHU1M0VBXHU3NkQxXHU1NDJDXHU4RkQ5XHU0RTlCIFFRIFx1NTNGN1x1RkYxQlx1NEUwRFx1NEYyMFx1ODg2OFx1NzkzQVx1NEUwRFx1OTY1MFx1NTIzNlx1RkYwQ1x1N0E3QVx1NjU3MFx1N0VDNFx1ODg2OFx1NzkzQVx1NEVGQlx1NjEwRlx1NEVCQScsXG4gICAgICAgICAgICB9LFxuICAgICAgICAgIH0sXG4gICAgICAgICAgcmVxdWlyZWQ6IFsna2luZCcsICdjaGF0SWQnXSxcbiAgICAgICAgICBhZGRpdGlvbmFsUHJvcGVydGllczogZmFsc2UsXG4gICAgICAgIH0sXG4gICAgICB9LFxuICAgICAgcmVxdWlyZWQ6IFsnam9iSWQnLCAndGFyZ2V0JywgJ3RleHQnXSxcbiAgICAgIGFkZGl0aW9uYWxQcm9wZXJ0aWVzOiBmYWxzZSxcbiAgICB9LFxuICB9LFxuICB7XG4gICAgbmFtZTogJ3N1YnNjcmlwdGlvbicsXG4gICAgZGVzY3JpcHRpb246XG4gICAgICAnXHU1MjFCXHU1RUZBIC8gXHU2N0U1XHU4QkUyIC8gXHU1M0Q2XHU2RDg4XHU4QkEyXHU5NjA1XHUzMDAyXHU0RTBEXHU0RjIwIGlkIFx1ODg2OFx1NzkzQVx1NjVCMFx1NUVGQVx1RkYxQlx1NEYyMCBpZCBcdTg4NjhcdTc5M0FcdTY3RTVcdThCRTJcdUZGMENcdTRGMjAgaWQgKyBzdGF0dXM9ZW5kZWQgXHU4ODY4XHU3OTNBXHU1M0Q2XHU2RDg4XHUzMDAyXHU4QkEyXHU5NjA1XHU3NTI4XHU0RThFXHU3NkVGXHU0RjRGXHU2N0QwXHU0RTJBXHU0RjFBXHU4QkREXHU3Njg0XHU1NDBFXHU3RUVEXHU2RDg4XHU2MDZGXHVGRjFBa2V5d29yZCBcdTc1MzFcdTdBMEJcdTVFOEZcdTY3M0FcdTY4QjBcdTUzMzlcdTkxNERcdUZGMDhrZXl3b3JkcyBcdTRFM0FcdTdBN0FcdTg4NjhcdTc5M0FcdTRFRkJcdTYxMEZcdTZEODhcdTYwNkZcdUZGMDlcdUZGMUJzZW1hbnRpYyAvIHJlcGx5IFx1NzUzMVx1NEY2MFx1NTcyOFx1NjUzNlx1NTIzMFx1NkQ4OFx1NjA2Rlx1NjVGNlx1NTIyNFx1NjVBRFx1NjYyRlx1NTQyNlx1NTQ3RFx1NEUyRFx1MzAwMicsXG4gICAgcGFyYW1ldGVyczoge1xuICAgICAgdHlwZTogJ29iamVjdCcsXG4gICAgICBwcm9wZXJ0aWVzOiB7XG4gICAgICAgIGlkOiB7IHR5cGU6ICdzdHJpbmcnLCBkZXNjcmlwdGlvbjogJ1x1ODk4MVx1NjdFNVx1OEJFMiAvIFx1NTNENlx1NkQ4OFx1NzY4NFx1OEJBMlx1OTYwNSBpZFx1RkYxQlx1NjVCMFx1NUVGQVx1NjVGNlx1NEUwRFx1ODk4MVx1NEYyMCcgfSxcbiAgICAgICAgc3RhdHVzOiB7IHR5cGU6ICdzdHJpbmcnLCBlbnVtOiBbJ2VuZGVkJ10sIGRlc2NyaXB0aW9uOiAnXHU0RjIwIGVuZGVkIFx1ODg2OFx1NzkzQVx1NTNENlx1NkQ4OFx1OEJFNVx1OEJBMlx1OTYwNScgfSxcbiAgICAgICAgdGl0bGU6IHsgdHlwZTogJ3N0cmluZycsIGRlc2NyaXB0aW9uOiAnXHU0RTAwXHU1M0U1XHU4QkREXHU2ODA3XHU5ODk4XHVGRjBDXHU4QkY0XHU2NjBFXHU1NzI4XHU3QjQ5XHU0RUMwXHU0RTQ4JyB9LFxuICAgICAgICBqb2JJZDogeyB0eXBlOiAnc3RyaW5nJywgZGVzY3JpcHRpb246ICdcdTUxNzNcdTgwNTRcdTRFRkJcdTUyQTEgaWRcdUZGMUJcdTdGM0FcdTc3MDFcdTc1MjhcdTVGNTNcdTUyNERcdTRFRkJcdTUyQTEnIH0sXG4gICAgICAgIHNjb3BlOiB7XG4gICAgICAgICAgdHlwZTogJ2FycmF5JyxcbiAgICAgICAgICBkZXNjcmlwdGlvbjogJ1x1NzZEMVx1NTQyQ1x1ODMwM1x1NTZGNFx1RkYwOFx1NTkxQVx1NEUyQVx1NEYxQVx1OEJERFx1NTNENlx1NUU3Nlx1OTZDNlx1RkYwOScsXG4gICAgICAgICAgaXRlbXM6IHtcbiAgICAgICAgICAgIHR5cGU6ICdvYmplY3QnLFxuICAgICAgICAgICAgcHJvcGVydGllczoge1xuICAgICAgICAgICAgICBraW5kOiB7IHR5cGU6ICdzdHJpbmcnLCBlbnVtOiBbJ2dyb3VwJywgJ3ByaXZhdGUnXSB9LFxuICAgICAgICAgICAgICBjaGF0SWQ6IHsgdHlwZTogJ3N0cmluZycgfSxcbiAgICAgICAgICAgICAgc2VuZGVyczoge1xuICAgICAgICAgICAgICAgIHR5cGU6ICdhcnJheScsXG4gICAgICAgICAgICAgICAgaXRlbXM6IHsgdHlwZTogJ3N0cmluZycgfSxcbiAgICAgICAgICAgICAgICBkZXNjcmlwdGlvbjogJ1x1NTNFQVx1NzZEMVx1NTQyQ1x1OEZEOVx1NEU5QiBRUSBcdTUzRjdcdUZGMUJcdTRFMERcdTRGMjBcdTg4NjhcdTc5M0FcdTRFMERcdTk2NTBcdTUyMzZcdUZGMENcdTdBN0FcdTY1NzBcdTdFQzRcdTg4NjhcdTc5M0FcdTRFRkJcdTYxMEZcdTRFQkEnLFxuICAgICAgICAgICAgICB9LFxuICAgICAgICAgICAgfSxcbiAgICAgICAgICAgIHJlcXVpcmVkOiBbJ2tpbmQnLCAnY2hhdElkJ10sXG4gICAgICAgICAgICBhZGRpdGlvbmFsUHJvcGVydGllczogZmFsc2UsXG4gICAgICAgICAgfSxcbiAgICAgICAgfSxcbiAgICAgICAgdHJpZ2dlcjoge1xuICAgICAgICAgIHR5cGU6ICdvYmplY3QnLFxuICAgICAgICAgIGRlc2NyaXB0aW9uOiAnXHU4OUU2XHU1M0QxXHU2NzYxXHU0RUY2JyxcbiAgICAgICAgICBwcm9wZXJ0aWVzOiB7XG4gICAgICAgICAgICB0eXBlOiB7IHR5cGU6ICdzdHJpbmcnLCBlbnVtOiBbJ2tleXdvcmQnLCAnc2VtYW50aWMnLCAncmVwbHknXSB9LFxuICAgICAgICAgICAga2V5d29yZHM6IHsgdHlwZTogJ2FycmF5JywgaXRlbXM6IHsgdHlwZTogJ3N0cmluZycgfSwgZGVzY3JpcHRpb246ICd0eXBlPWtleXdvcmQgXHU2NUY2XHU0RjdGXHU3NTI4JyB9LFxuICAgICAgICAgICAgaW5zdHJ1Y3Rpb246IHsgdHlwZTogJ3N0cmluZycsIGRlc2NyaXB0aW9uOiAndHlwZT1zZW1hbnRpYy9yZXBseSBcdTY1RjZcdTRGN0ZcdTc1MjhcdUZGMUFcdThGRDlcdTY3NjFcdTZEODhcdTYwNkZcdTY2MkZcdTU0MjZcdTZFRTFcdThEQjNcdThCRTVcdTY3NjFcdTRFRjYnIH0sXG4gICAgICAgICAgICBtaWQ6IHsgdHlwZTogJ3N0cmluZycsIGRlc2NyaXB0aW9uOiAndHlwZT1yZXBseSBcdTY1RjZcdTRGN0ZcdTc1MjhcdUZGMUFcdTU2REVcdTU5MERcdTU0RUFcdTY3NjFcdTZEODhcdTYwNkYnIH0sXG4gICAgICAgICAgfSxcbiAgICAgICAgICByZXF1aXJlZDogWyd0eXBlJ10sXG4gICAgICAgICAgYWRkaXRpb25hbFByb3BlcnRpZXM6IGZhbHNlLFxuICAgICAgICB9LFxuICAgICAgICBvbmNlOiB7IHR5cGU6ICdib29sZWFuJywgZGVzY3JpcHRpb246ICdcdTUzRUFcdTg5RTZcdTUzRDFcdTRFMDBcdTZCMjFcdUZGMUZcdTlFRDhcdThCQTQgZmFsc2UnIH0sXG4gICAgICAgIHRyaWdnZXJBY3Rpb246IHsgdHlwZTogJ3N0cmluZycsIGRlc2NyaXB0aW9uOiAnXHU1NDdEXHU0RTJEXHU1NDBFXHU0RUE0XHU3RUQ5IGFnZW50IFx1NzY4NFx1NEUwQlx1NEUwMFx1NkI2NVx1NjMwN1x1NEVFNFx1RkYwQ1x1NEY4Qlx1NTk4Mlx1MzAwQ1x1OTAxQVx1NzdFNSBtYXN0ZXJcdTMwMEQnIH0sXG4gICAgICB9LFxuICAgICAgYWRkaXRpb25hbFByb3BlcnRpZXM6IGZhbHNlLFxuICAgIH0sXG4gIH0sXG4gIHtcbiAgICBuYW1lOiAndHJpZ2dlclN1YnNjcmlwdGlvbicsXG4gICAgZGVzY3JpcHRpb246ICdcdTYyOEFcdTRFMDBcdTRFMkFcdThCQTJcdTk2MDVcdTY4MDdcdThCQjBcdTRFM0FcdTVERjJcdTg5RTZcdTUzRDFcdUZGMENcdTVFNzZcdTUzRDZcdTU2REVcdTVCODNcdTc2ODQgdHJpZ2dlckFjdGlvblx1MzAwMlx1NEVDNVx1NUY1M1x1NUY1M1x1NTI0RFx1NkQ4OFx1NjA2Rlx1Nzg2RVx1NUI5RVx1NkVFMVx1OERCM1x1OEJBMlx1OTYwNVx1Njc2MVx1NEVGNlx1NjVGNlx1OEMwM1x1NzUyOFx1MzAwMicsXG4gICAgcGFyYW1ldGVyczoge1xuICAgICAgdHlwZTogJ29iamVjdCcsXG4gICAgICBwcm9wZXJ0aWVzOiB7IGlkOiB7IHR5cGU6ICdzdHJpbmcnLCBkZXNjcmlwdGlvbjogJ1x1OEJBMlx1OTYwNSBpZCcgfSB9LFxuICAgICAgcmVxdWlyZWQ6IFsnaWQnXSxcbiAgICAgIGFkZGl0aW9uYWxQcm9wZXJ0aWVzOiBmYWxzZSxcbiAgICB9LFxuICB9LFxuICB7XG4gICAgbmFtZTogJ3NjaGVkdWxlcicsXG4gICAgZGVzY3JpcHRpb246XG4gICAgICAnXHU1MjFCXHU1RUZBIC8gXHU2N0U1XHU4QkUyIC8gXHU1M0Q2XHU2RDg4XHU1QjlBXHU2NUY2XHU1NTI0XHU5MTkyXHUzMDAyXHU0RTBEXHU0RjIwIGlkIFx1ODg2OFx1NzkzQVx1NjVCMFx1NUVGQVx1RkYxQlx1NEYyMCBpZCBcdTg4NjhcdTc5M0FcdTY3RTVcdThCRTJcdUZGMENcdTRGMjAgaWQgKyBzdGF0dXM9ZW5kZWQgXHU4ODY4XHU3OTNBXHU1M0Q2XHU2RDg4XHUzMDAyb25jZSBcdTc1MjhcdTdFRERcdTVCRjlcdTZCRUJcdTc5RDJcdTY1RjZcdTk1RjRcdTYyMzNcdUZGMUJjcm9uIFx1NzUyOCA1IFx1NkJCNVx1ODg2OFx1OEZCRVx1NUYwRlx1RkYwOFx1NTIwNiBcdTY1RjYgXHU2NUU1IFx1NjcwOCBcdTU0NjhcdUZGMDlcdUZGMENcdTYzMDkgQXNpYS9TaGFuZ2hhaVx1MzAwMlx1OEZENFx1NTZERVx1NTAzQ1x1OTFDQ1x1NzY4NCBuZXh0UnVuQXQgLyBuZXh0UnVuQXRMb2NhbCBcdTc1MjhcdTRFOEVcdTY4MzhcdTVCRjlcdTY1RjZcdTk1RjRcdTY2MkZcdTU0MjZcdTYzNjJcdTdCOTdcdTZCNjNcdTc4NkVcdTMwMDInLFxuICAgIHBhcmFtZXRlcnM6IHtcbiAgICAgIHR5cGU6ICdvYmplY3QnLFxuICAgICAgcHJvcGVydGllczoge1xuICAgICAgICBpZDogeyB0eXBlOiAnc3RyaW5nJywgZGVzY3JpcHRpb246ICdcdTg5ODFcdTY3RTVcdThCRTIgLyBcdTUzRDZcdTZEODhcdTc2ODRcdTVCOUFcdTY1RjYgaWRcdUZGMUJcdTY1QjBcdTVFRkFcdTY1RjZcdTRFMERcdTg5ODFcdTRGMjAnIH0sXG4gICAgICAgIHN0YXR1czogeyB0eXBlOiAnc3RyaW5nJywgZW51bTogWydlbmRlZCddLCBkZXNjcmlwdGlvbjogJ1x1NEYyMCBlbmRlZCBcdTg4NjhcdTc5M0FcdTUzRDZcdTZEODhcdThCRTVcdTVCOUFcdTY1RjYnIH0sXG4gICAgICAgIHRpdGxlOiB7IHR5cGU6ICdzdHJpbmcnLCBkZXNjcmlwdGlvbjogJ1x1NEUwMFx1NTNFNVx1OEJERFx1NjgwN1x1OTg5OFx1RkYwQ1x1OEJGNFx1NjYwRVx1OEZEOVx1NEUyQVx1NUI5QVx1NjVGNlx1NTcyOFx1N0I0OVx1NEVDMFx1NEU0OCcgfSxcbiAgICAgICAgam9iSWQ6IHsgdHlwZTogJ3N0cmluZycsIGRlc2NyaXB0aW9uOiAnXHU1MTczXHU4MDU0XHU0RUZCXHU1MkExIGlkXHVGRjFCXHU3RjNBXHU3NzAxXHU3NTI4XHU1RjUzXHU1MjREXHU0RUZCXHU1MkExJyB9LFxuICAgICAgICB0cmlnZ2VyOiB7XG4gICAgICAgICAgdHlwZTogJ29iamVjdCcsXG4gICAgICAgICAgZGVzY3JpcHRpb246ICdcdTg5RTZcdTUzRDFcdTY3NjFcdTRFRjYnLFxuICAgICAgICAgIHByb3BlcnRpZXM6IHtcbiAgICAgICAgICAgIHR5cGU6IHsgdHlwZTogJ3N0cmluZycsIGVudW06IFsnb25jZScsICdjcm9uJ10gfSxcbiAgICAgICAgICAgIGF0OiB7IHR5cGU6ICdudW1iZXInLCBkZXNjcmlwdGlvbjogJ3R5cGU9b25jZVx1RkYxQVx1ODlFNlx1NTNEMVx1NjVGNlx1OTVGNFx1RkYwOFx1NkJFQlx1NzlEMlx1NjVGNlx1OTVGNFx1NjIzM1x1RkYwQ1x1NUZDNVx1OTg3Qlx1NTcyOFx1NjcyQVx1Njc2NVx1RkYwOScgfSxcbiAgICAgICAgICAgIGV4cHJlc3Npb246IHsgdHlwZTogJ3N0cmluZycsIGRlc2NyaXB0aW9uOiAndHlwZT1jcm9uXHVGRjFBNSBcdTZCQjVcdTg4NjhcdThGQkVcdTVGMEZcdUZGMENcdTRGOEJcdTU5ODIgXCIwIDkgKiAqIDEtNVwiJyB9LFxuICAgICAgICAgICAgdGltZXpvbmU6IHsgdHlwZTogJ3N0cmluZycsIGRlc2NyaXB0aW9uOiAndHlwZT1jcm9uXHVGRjFBSUFOQSBcdTY1RjZcdTUzM0FcdUZGMENcdTdGM0FcdTc3MDEgQXNpYS9TaGFuZ2hhaScgfSxcbiAgICAgICAgICB9LFxuICAgICAgICAgIHJlcXVpcmVkOiBbJ3R5cGUnXSxcbiAgICAgICAgICBhZGRpdGlvbmFsUHJvcGVydGllczogZmFsc2UsXG4gICAgICAgIH0sXG4gICAgICAgIHRyaWdnZXJBY3Rpb246IHsgdHlwZTogJ3N0cmluZycsIGRlc2NyaXB0aW9uOiAnXHU1MjMwXHU3MEI5XHU1NDBFXHU0RUE0XHU3RUQ5IGFnZW50IFx1NzY4NFx1NEUwQlx1NEUwMFx1NkI2NVx1NjMwN1x1NEVFNFx1RkYwQ1x1NEY4Qlx1NTk4Mlx1MzAwQ1x1NjNEMFx1OTE5MiBtYXN0ZXJcdTMwMEQnIH0sXG4gICAgICB9LFxuICAgICAgYWRkaXRpb25hbFByb3BlcnRpZXM6IGZhbHNlLFxuICAgIH0sXG4gIH0sXG5dXG5cbi8qKlxuICogXHU2MjY3XHU4ODRDXHU0RTAwXHU0RTJBXHU1REU1XHU1MTc3XHUzMDAyXG4gKiBAcGFyYW0gbmFtZSBcdTVERTVcdTUxNzdcdTU0MERcdUZGMDhcdTRFMEUgVE9PTF9TQ0hFTUFTIFx1NUJGOVx1NUU5NFx1RkYwOVx1MzAwMlxuICogQHBhcmFtIGFyZ3MgXHU2QTIxXHU1NzhCXHU3RUQ5XHU3Njg0XHU1M0MyXHU2NTcwXHUzMDAyXG4gKiBAcGFyYW0gcnVudGltZSBcdTYyNjdcdTg4NENcdTczQUZcdTU4ODNcdTMwMDJcbiAqIEByZXR1cm5zIFx1OEZENFx1NTZERVx1N0VEOVx1NkEyMVx1NTc4Qlx1NzY4NCBKU09OICsgXHU1RjUyXHU1QzVFXHU0RUZCXHU1MkExXHUzMDAyXG4gKi9cbmV4cG9ydCBhc3luYyBmdW5jdGlvbiBydW5Ub29sKG5hbWU6IHN0cmluZywgYXJnczogUmVjb3JkPHN0cmluZywgdW5rbm93bj4sIHJ1bnRpbWU6IFRvb2xSdW50aW1lKTogUHJvbWlzZTxUb29sT3V0Y29tZT4ge1xuICBzd2l0Y2ggKG5hbWUpIHtcbiAgICBjYXNlICdxdWVyeUNvbnRhY3RzJzpcbiAgICAgIHJldHVybiBxdWVyeUNvbnRhY3RzKGFyZ3MsIHJ1bnRpbWUpXG4gICAgY2FzZSAncXVlcnlNZXNzYWdlcyc6XG4gICAgICByZXR1cm4gcXVlcnlNZXNzYWdlcyhhcmdzLCBydW50aW1lKVxuICAgIGNhc2UgJ3F1ZXJ5Sm9icyc6XG4gICAgICByZXR1cm4gcXVlcnlKb2JzKGFyZ3MsIHJ1bnRpbWUpXG4gICAgY2FzZSAnam9iJzpcbiAgICAgIHJldHVybiB1cHNlcnRKb2IoYXJncywgcnVudGltZSlcbiAgICBjYXNlICdzZW5kTWVzc2FnZSc6XG4gICAgICByZXR1cm4gc2VuZE1lc3NhZ2UoYXJncywgcnVudGltZSlcbiAgICBjYXNlICdhc2snOlxuICAgICAgcmV0dXJuIGFzayhhcmdzLCBydW50aW1lKVxuICAgIGNhc2UgJ3N1YnNjcmlwdGlvbic6XG4gICAgICByZXR1cm4gdXBzZXJ0U3Vic2NyaXB0aW9uKGFyZ3MsIHJ1bnRpbWUpXG4gICAgY2FzZSAndHJpZ2dlclN1YnNjcmlwdGlvbic6XG4gICAgICByZXR1cm4gdHJpZ2dlclN1YnNjcmlwdGlvbihhcmdzLCBydW50aW1lKVxuICAgIGNhc2UgJ3NjaGVkdWxlcic6XG4gICAgICByZXR1cm4gdXBzZXJ0U2NoZWR1bGVyKGFyZ3MsIHJ1bnRpbWUpXG4gICAgZGVmYXVsdDpcbiAgICAgIHJldHVybiBmYWlsKGBcdTY3MkFcdTc3RTVcdTVERTVcdTUxNzdcdUZGMUEke25hbWV9YClcbiAgfVxufVxuXG4vKipcbiAqIFx1NjdFNVx1NEYxQVx1OEJERCAvIFx1N0ZBNFx1NjIxMFx1NTQ1OFx1MzAwMlxuICogQHBhcmFtIGFyZ3MgXHU4OUMxIFRPT0xfU0NIRU1BU1x1MzAwMlxuICogQHBhcmFtIHJ1bnRpbWUgXHU2MjY3XHU4ODRDXHU3M0FGXHU1ODgzXHUzMDAyXG4gKiBAcmV0dXJucyBcdTRGMUFcdThCRERcdTYyMTZcdTYyMTBcdTU0NThcdTUyMTdcdTg4NjhcdTMwMDJcbiAqL1xuZnVuY3Rpb24gcXVlcnlDb250YWN0cyhhcmdzOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiwgcnVudGltZTogVG9vbFJ1bnRpbWUpOiBUb29sT3V0Y29tZSB7XG4gIGNvbnN0IGNoYXRJZCA9IGFzVGV4dChhcmdzLmNoYXRJZClcbiAgaWYgKGNoYXRJZCkge1xuICAgIGNvbnN0IG1lbWJlcnMgPSBydW50aW1lLnByb3ZpZGVyLmxpc3RNZW1iZXJzKGNoYXRJZClcbiAgICBpZiAoIW1lbWJlcnMpIHJldHVybiBmYWlsKGBcdTRFMERcdTY2MkZcdTdGQTRcdTRGMUFcdThCRERcdTYyMTZcdTRFMERcdTVCNThcdTU3MjhcdUZGMUEke2NoYXRJZH1gKVxuICAgIHJldHVybiBvayh7IGNoYXRJZCwgbWVtYmVyczogbWVtYmVycy5tYXAoY29udGFjdFZpZXcpIH0pXG4gIH1cbiAgY29uc3Qga2V5d29yZCA9IGFzVGV4dChhcmdzLmtleXdvcmQpLnRvTG93ZXJDYXNlKClcbiAgY29uc3QgY2hhdHMgPSBydW50aW1lLnByb3ZpZGVyXG4gICAgLmxpc3RDb250YWN0cygpXG4gICAgLmZpbHRlcigoY29udGFjdCkgPT4gIWtleXdvcmQgfHwgY29udGFjdC5uYW1lLnRvTG93ZXJDYXNlKCkuaW5jbHVkZXMoa2V5d29yZCkgfHwgY29udGFjdC5jaGF0SWQudG9Mb3dlckNhc2UoKS5pbmNsdWRlcyhrZXl3b3JkKSlcbiAgcmV0dXJuIG9rKHsgY2hhdHM6IGNoYXRzLm1hcChjb250YWN0VmlldykgfSlcbn1cblxuLyoqXG4gKiBcdThCRkJcdTRGMUFcdThCRERcdTUzODZcdTUzRjJcdTMwMDJcbiAqIEBwYXJhbSBhcmdzIFx1ODlDMSBUT09MX1NDSEVNQVNcdTMwMDJcbiAqIEBwYXJhbSBydW50aW1lIFx1NjI2N1x1ODg0Q1x1NzNBRlx1NTg4M1x1MzAwMlxuICogQHJldHVybnMgXHU2RDg4XHU2MDZGXHU1MjE3XHU4ODY4XHVGRjA4XHU1REYyXHU4MTMxXHU1M0JCXHU1MTg1XHU5MEU4XHU1QjU3XHU2QkI1XHVGRjA5XHUzMDAyXG4gKi9cbmZ1bmN0aW9uIHF1ZXJ5TWVzc2FnZXMoYXJnczogUmVjb3JkPHN0cmluZywgdW5rbm93bj4sIHJ1bnRpbWU6IFRvb2xSdW50aW1lKTogVG9vbE91dGNvbWUge1xuICBjb25zdCBjaGF0SWQgPSBhc1RleHQoYXJncy5jaGF0SWQpXG4gIGlmICghY2hhdElkKSByZXR1cm4gZmFpbCgnY2hhdElkIFx1NEUwRFx1ODBGRFx1NEUzQVx1N0E3QScpXG4gIGNvbnN0IGxpbWl0ID0gY2xhbXBOdW1iZXIoYXJncy5saW1pdCwgMjAsIDEsIDUwKVxuICBjb25zdCBrZXl3b3JkID0gYXNUZXh0KGFyZ3Mua2V5d29yZClcbiAgY29uc3QgcmVjb3JkcyA9IHJ1bnRpbWUucHJvdmlkZXJcbiAgICAucmVhZE1lc3NhZ2VzKGNoYXRJZCwgbGltaXQpXG4gICAgLmZpbHRlcigocmVjb3JkKSA9PiAha2V5d29yZCB8fCByZWNvcmQudGV4dC5pbmNsdWRlcyhrZXl3b3JkKSlcbiAgcmV0dXJuIG9rKHtcbiAgICBjaGF0SWQsXG4gICAgbWVzc2FnZXM6IHJlY29yZHMubWFwKChyZWNvcmQpID0+ICh7XG4gICAgICBhdDogcmVjb3JkLmF0LFxuICAgICAgdWlkOiByZWNvcmQudWlkLFxuICAgICAgbmljazogcmVjb3JkLm5pY2ssXG4gICAgICByb2xlOiByZWNvcmQucm9sZSxcbiAgICAgIHRleHQ6IHJlY29yZC5yZWNhbGxlZCA/ICdcdUZGMDhcdTVERjJcdTY0QTRcdTU2REVcdUZGMDknIDogcmVjb3JkLnRleHQsXG4gICAgICBhdEJvdDogcmVjb3JkLmF0Qm90LFxuICAgIH0pKSxcbiAgfSlcbn1cblxuLyoqXG4gKiBcdTY3RTVcdTRFRkJcdTUyQTFcdTMwMDJcbiAqIEBwYXJhbSBhcmdzIFx1ODlDMSBUT09MX1NDSEVNQVNcdTMwMDJcbiAqIEBwYXJhbSBydW50aW1lIFx1NjI2N1x1ODg0Q1x1NzNBRlx1NTg4M1x1MzAwMlxuICogQHJldHVybnMgXHU0RUZCXHU1MkExXHU1MjE3XHU4ODY4XHU2MjE2XHU1MzU1XHU0RTJBXHU0RUZCXHU1MkExXHUzMDAyXG4gKi9cbmZ1bmN0aW9uIHF1ZXJ5Sm9icyhhcmdzOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiwgcnVudGltZTogVG9vbFJ1bnRpbWUpOiBUb29sT3V0Y29tZSB7XG4gIGNvbnN0IGlkID0gYXNUZXh0KGFyZ3MuaWQpXG4gIGlmIChpZCkge1xuICAgIGNvbnN0IGpvYiA9IHJ1bnRpbWUuc3RvcmUuam9iKGlkKVxuICAgIHJldHVybiBqb2IgPyBvayh7IGpvYiB9KSA6IGZhaWwoYFx1NEVGQlx1NTJBMVx1NEUwRFx1NUI1OFx1NTcyOFx1RkYxQSR7aWR9YClcbiAgfVxuICByZXR1cm4gb2soeyBqb2JzOiBydW50aW1lLnN0b3JlLmpvYnMoKSB9KVxufVxuXG4vKipcbiAqIFx1NjVCMFx1NUVGQVx1NjIxNlx1NjZGNFx1NjVCMFx1NEVGQlx1NTJBMVx1MzAwMlxuICogQHBhcmFtIGFyZ3MgXHU4OUMxIFRPT0xfU0NIRU1BU1x1MzAwMlxuICogQHBhcmFtIHJ1bnRpbWUgXHU2MjY3XHU4ODRDXHU3M0FGXHU1ODgzXHUzMDAyXG4gKiBAcmV0dXJucyBcdTRFRkJcdTUyQTEgaWRcdTMwMDJcbiAqL1xuZnVuY3Rpb24gdXBzZXJ0Sm9iKGFyZ3M6IFJlY29yZDxzdHJpbmcsIHVua25vd24+LCBydW50aW1lOiBUb29sUnVudGltZSk6IFRvb2xPdXRjb21lIHtcbiAgY29uc3QgaWQgPSBhc1RleHQoYXJncy5pZClcbiAgY29uc3Qgc3RhdGUgPSBhc0pvYlN0YXRlKGFyZ3Muc3RhdGUpXG4gIGlmIChhcmdzLnN0YXRlICE9PSB1bmRlZmluZWQgJiYgIXN0YXRlKSByZXR1cm4gZmFpbChgc3RhdGUgXHU1M0VBXHU4MEZEXHU2NjJGIG5lZWRzX2luZm8gLyBydW5uaW5nIC8gZG9uZSAvIHN0b3BwZWRgKVxuXG4gIGlmIChpZCkge1xuICAgIGNvbnN0IHVwZGF0ZWQgPSBydW50aW1lLnN0b3JlLnVwZGF0ZUpvYihpZCwge1xuICAgICAgbmFtZTogYXNUZXh0KGFyZ3MubmFtZSkgfHwgdW5kZWZpbmVkLFxuICAgICAgZGVzY3JpcHRpb246IGFyZ3MuZGVzY3JpcHRpb24gPT09IHVuZGVmaW5lZCA/IHVuZGVmaW5lZCA6IGFzVGV4dChhcmdzLmRlc2NyaXB0aW9uKSxcbiAgICAgIGFic3RyYWN0OiBhcmdzLmFic3RyYWN0ID09PSB1bmRlZmluZWQgPyB1bmRlZmluZWQgOiBhc1RleHQoYXJncy5hYnN0cmFjdCksXG4gICAgICBzdGF0ZTogc3RhdGUgPz8gdW5kZWZpbmVkLFxuICAgIH0pXG4gICAgaWYgKCF1cGRhdGVkKSByZXR1cm4gZmFpbChgXHU0RUZCXHU1MkExXHU0RTBEXHU1QjU4XHU1NzI4XHVGRjFBJHtpZH1gKVxuICAgIC8vIFx1NEVGQlx1NTJBMVx1N0VEM1x1Njc1Rlx1NjVGNlx1NEVEM1x1NUU5M1x1NEYxQVx1N0VBN1x1ODA1NFx1NTE3M1x1OTVFRFx1NTE3M1x1ODA1NFx1OEJBMlx1OTYwNSAvIFx1NUI5QVx1NjVGNlx1RkYwQ1x1NjI4QVx1N0VEM1x1Njc5Q1x1NTZERVx1NjYzRVx1N0VEOVx1NkEyMVx1NTc4Qlx1RkYwQ1x1OTA3Rlx1NTE0RFx1NUI4M1x1NTE4RFx1NjI0Qlx1NTJBOFx1NTNENlx1NkQ4OFx1NEUwMFx1OTA0RFxuICAgIGNvbnN0IGNsb3NlZENvdW50ID0gdXBkYXRlZC5jbG9zZWQuc3Vic2NyaXB0aW9ucy5sZW5ndGggKyB1cGRhdGVkLmNsb3NlZC5zY2hlZHVsZXJzLmxlbmd0aFxuICAgIHJldHVybiB7XG4gICAgICByZXR1cm5zOiB7XG4gICAgICAgIG9rOiB0cnVlLFxuICAgICAgICBpZCxcbiAgICAgICAgLi4uKGNsb3NlZENvdW50ID4gMCA/IHsgY2xvc2VkOiB1cGRhdGVkLmNsb3NlZCB9IDoge30pLFxuICAgICAgfSxcbiAgICAgIGpvYklkOiBpZCxcbiAgICB9XG4gIH1cblxuICBjb25zdCBqb2IgPSBydW50aW1lLnN0b3JlLmNyZWF0ZUpvYih7XG4gICAgbmFtZTogYXNUZXh0KGFyZ3MubmFtZSkgfHwgdW5kZWZpbmVkLFxuICAgIGRlc2NyaXB0aW9uOiBhcmdzLmRlc2NyaXB0aW9uID09PSB1bmRlZmluZWQgPyB1bmRlZmluZWQgOiBhc1RleHQoYXJncy5kZXNjcmlwdGlvbiksXG4gICAgYWJzdHJhY3Q6IGFyZ3MuYWJzdHJhY3QgPT09IHVuZGVmaW5lZCA/IHVuZGVmaW5lZCA6IGFzVGV4dChhcmdzLmFic3RyYWN0KSxcbiAgICBzdGF0ZTogc3RhdGUgPz8gdW5kZWZpbmVkLFxuICB9KVxuICByZXR1cm4geyByZXR1cm5zOiB7IG9rOiB0cnVlLCBpZDogam9iLmlkIH0sIGpvYklkOiBqb2IuaWQgfVxufVxuXG4vKipcbiAqIFx1NTNEMVx1NEUwMFx1Njc2MVx1NkQ4OFx1NjA2Rlx1MzAwMlxuICogQHBhcmFtIGFyZ3MgXHU4OUMxIFRPT0xfU0NIRU1BU1x1MzAwMlxuICogQHBhcmFtIHJ1bnRpbWUgXHU2MjY3XHU4ODRDXHU3M0FGXHU1ODgzXHUzMDAyXG4gKiBAcmV0dXJucyBvayArIG1pZFx1MzAwMlxuICovXG5hc3luYyBmdW5jdGlvbiBzZW5kTWVzc2FnZShhcmdzOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiwgcnVudGltZTogVG9vbFJ1bnRpbWUpOiBQcm9taXNlPFRvb2xPdXRjb21lPiB7XG4gIGNvbnN0IHRhcmdldCA9IGFzVGFyZ2V0KGFyZ3MudGFyZ2V0KSA/PyB7IGtpbmQ6ICdwcml2YXRlJyBhcyBjb25zdCwgY2hhdElkOiBydW50aW1lLmNoYXRJZCB9XG4gIGNvbnN0IHRleHQgPSBhc1RleHQoYXJncy50ZXh0KVxuICBpZiAoIXRleHQpIHJldHVybiBmYWlsKCd0ZXh0IFx1NEUwRFx1ODBGRFx1NEUzQVx1N0E3QScpXG4gIGNvbnN0IHNlbnQgPSBhd2FpdCBydW50aW1lLnByb3ZpZGVyLnNlbmRNZXNzYWdlKHRhcmdldCwgdGV4dClcbiAgaWYgKCFzZW50Lm9rKSByZXR1cm4gZmFpbChgXHU1M0QxXHU5MDAxXHU1OTMxXHU4RDI1XHVGRjFBJHt0YXJnZXQuY2hhdElkfSBcdTRFMERcdTVCNThcdTU3MjhcdTYyMTZcdTRFMERcdTUzRUZcdTUzRDFgKVxuICByZXR1cm4geyByZXR1cm5zOiB7IG9rOiB0cnVlLCBtaWQ6IHNlbnQubWlkIH0sIGpvYklkOiBydW50aW1lLmpvYklkIH1cbn1cblxuLyoqXG4gKiBcdTYzRDBcdTk1RUUgKyBcdTVFRkEgcmVwbHkgXHU4QkEyXHU5NjA1XHVGRjA4XHU0RTAwXHU2QjY1XHU1QjhDXHU2MjEwXHUzMDBDXHU5NUVFIG1hc3RlciBcdTVFNzZcdTdCNDlcdTU2REVcdTU5MERcdTMwMERcdUZGMDlcdTMwMDJcbiAqIEBwYXJhbSBhcmdzIFx1ODlDMSBUT09MX1NDSEVNQVNcdTMwMDJcbiAqIEBwYXJhbSBydW50aW1lIFx1NjI2N1x1ODg0Q1x1NzNBRlx1NTg4M1x1MzAwMlxuICogQHJldHVybnMgXHU4QkEyXHU5NjA1IGlkIFx1NEUwRSBtaWRcdTMwMDJcbiAqL1xuYXN5bmMgZnVuY3Rpb24gYXNrKGFyZ3M6IFJlY29yZDxzdHJpbmcsIHVua25vd24+LCBydW50aW1lOiBUb29sUnVudGltZSk6IFByb21pc2U8VG9vbE91dGNvbWU+IHtcbiAgY29uc3Qgam9iSWQgPSBhc1RleHQoYXJncy5qb2JJZCkgfHwgcnVudGltZS5qb2JJZFxuICBjb25zdCB0YXJnZXQgPSBhc1RhcmdldChhcmdzLnRhcmdldClcbiAgY29uc3QgcXVlc3Rpb24gPSBhc1RleHQoYXJncy50ZXh0KVxuICBpZiAoIWpvYklkKSByZXR1cm4gZmFpbCgnYXNrIFx1OTcwMFx1ODk4MSBqb2JJZFx1RkYwOFx1NTE0OFx1NUVGQVx1NEVGQlx1NTJBMVx1NTE4RFx1NjNEMFx1OTVFRVx1RkYwOScpXG4gIGlmIChydW50aW1lLnN0b3JlLmpvYkVuZGVkKGpvYklkKSkgcmV0dXJuIGZhaWwoYFx1NEVGQlx1NTJBMSAke2pvYklkfSBcdTVERjJcdTdFRDNcdTY3NUZcdUZGMENcdTUxNDhcdTYyOEFcdTVCODNcdTY1MzlcdTU2REUgcnVubmluZyBcdTUxOERcdTYzRDBcdTk1RUVgKVxuICBpZiAoIXRhcmdldCkgcmV0dXJuIGZhaWwoJ3RhcmdldCBcdTk3MDBcdTg5ODEga2luZCArIGNoYXRJZCcpXG4gIGlmICghcXVlc3Rpb24pIHJldHVybiBmYWlsKCd0ZXh0IFx1NEUwRFx1ODBGRFx1NEUzQVx1N0E3QScpXG5cbiAgY29uc3Qgc2VudCA9IGF3YWl0IHJ1bnRpbWUucHJvdmlkZXIuc2VuZE1lc3NhZ2UodGFyZ2V0LCBxdWVzdGlvbilcbiAgaWYgKCFzZW50Lm9rIHx8ICFzZW50Lm1pZCkgcmV0dXJuIGZhaWwoYFx1NjNEMFx1OTVFRVx1NTNEMVx1OTAwMVx1NTkzMVx1OEQyNVx1RkYxQSR7dGFyZ2V0LmNoYXRJZH1gKVxuXG4gIGlmIChydW50aW1lLnN0b3JlLmpvYkVuZGVkKGpvYklkKSkgcmV0dXJuIGZhaWwoJ1x1NEVGQlx1NTJBMVx1NURGMlx1N0VEM1x1Njc1RicpXG4gIGNvbnN0IHJlcGx5U2NvcGUgPSBhc1Njb3BlKGFyZ3MucmVwbHlTY29wZSkgPz8geyBraW5kOiB0YXJnZXQua2luZCwgY2hhdElkOiB0YXJnZXQuY2hhdElkLCBzZW5kZXJzOiBudWxsIH1cbiAgY29uc3Qgc3Vic2NyaXB0aW9uID0gcnVudGltZS5zdG9yZS5jcmVhdGVTdWJzY3JpcHRpb24oe1xuICAgIHRpdGxlOiBgXHU3QjQ5XHU1Rjg1ICR7cmVwbHlTY29wZS5jaGF0SWR9IFx1NTZERVx1NTkwRFx1RkYxQSR7cXVlc3Rpb259YCxcbiAgICBqb2JJZCxcbiAgICBzY29wZTogW3JlcGx5U2NvcGVdLFxuICAgIHRyaWdnZXI6IHtcbiAgICAgIHR5cGU6ICdyZXBseScsXG4gICAgICBtaWQ6IHNlbnQubWlkLFxuICAgICAgaW5zdHJ1Y3Rpb246IGBcdTY3MkNcdTZEODhcdTYwNkZcdTgwRkRcdTU0MjZcdTU2REVcdTdCNTQgXHUyMDFDJHtxdWVzdGlvbn1cdTIwMUQgXHU4RkQ5XHU0RTJBXHU5NUVFXHU5ODk4YCxcbiAgICB9LFxuICAgIG9uY2U6IHRydWUsXG4gICAgdHJpZ2dlckFjdGlvbjogYFx1N0VFN1x1N0VFRFx1NjNBOFx1OEZEQiBqb2I6JHtqb2JJZH1gLFxuICB9KVxuICByZXR1cm4ge1xuICAgIHJldHVybnM6IHsgb2s6IHRydWUsIGpvYklkLCBzdWJzY3JpcHRpb25JZDogc3Vic2NyaXB0aW9uLmlkLCBtaWQ6IHNlbnQubWlkIH0sXG4gICAgam9iSWQsXG4gIH1cbn1cblxuLyoqXG4gKiBcdTY1QjBcdTVFRkEgLyBcdTY3RTVcdThCRTIgLyBcdTUzRDZcdTZEODhcdThCQTJcdTk2MDVcdTMwMDJcbiAqIEBwYXJhbSBhcmdzIFx1ODlDMSBUT09MX1NDSEVNQVNcdUZGMUFcdTRFMERcdTRGMjAgaWQgXHU2NUIwXHU1RUZBXHVGRjFCXHU0RjIwIGlkIFx1NjdFNVx1OEJFMlx1RkYxQlx1NEYyMCBpZCArIHN0YXR1cz1lbmRlZCBcdTUzRDZcdTZEODhcdTMwMDJcbiAqIEBwYXJhbSBydW50aW1lIFx1NjI2N1x1ODg0Q1x1NzNBRlx1NTg4M1x1MzAwMlxuICogQHJldHVybnMgXHU2NUIwXHU1RUZBXHU4RkQ0XHU1NkRFIGlkXHVGRjFCXHU2N0U1XHU4QkUyXHU4RkQ0XHU1NkRFXHU4QkEyXHU5NjA1XHVGRjFCXHU1M0Q2XHU2RDg4XHU4RkQ0XHU1NkRFXHU3MkI2XHU2MDAxXHUzMDAyXG4gKi9cbmZ1bmN0aW9uIHVwc2VydFN1YnNjcmlwdGlvbihhcmdzOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiwgcnVudGltZTogVG9vbFJ1bnRpbWUpOiBUb29sT3V0Y29tZSB7XG4gIGNvbnN0IGlkID0gYXNUZXh0KGFyZ3MuaWQpXG4gIGlmIChpZCkge1xuICAgIGNvbnN0IHN1YnNjcmlwdGlvbiA9IHJ1bnRpbWUuc3RvcmUuc3Vic2NyaXB0aW9uKGlkKVxuICAgIGlmICghc3Vic2NyaXB0aW9uKSByZXR1cm4gZmFpbChgXHU4QkEyXHU5NjA1XHU0RTBEXHU1QjU4XHU1NzI4XHVGRjFBJHtpZH1gKVxuICAgIC8vIFx1NTNENlx1NkQ4OFx1RkYxQVx1NTNFQVx1NTE0MVx1OEJCOFx1OEY2Q1x1NTQxMSBlbmRlZFx1RkYwOFx1NEUwRVx1NUI5QVx1NjVGNlx1NEUwMFx1ODFGNFx1RkYwOVxuICAgIGlmIChhcmdzLnN0YXR1cyAhPT0gdW5kZWZpbmVkKSB7XG4gICAgICBpZiAoYXJncy5zdGF0dXMgIT09ICdlbmRlZCcpIHJldHVybiBmYWlsKCdzdGF0dXMgXHU3NkVFXHU1MjREXHU1M0VBXHU2NTJGXHU2MzAxIGVuZGVkJylcbiAgICAgIHJ1bnRpbWUuc3RvcmUudXBkYXRlU3Vic2NyaXB0aW9uKGlkLCB7IHN0YXR1czogJ2VuZGVkJyB9KVxuICAgICAgcmV0dXJuIHsgcmV0dXJuczogeyBvazogdHJ1ZSwgaWQsIHN0YXR1czogJ2VuZGVkJyB9LCBqb2JJZDogc3Vic2NyaXB0aW9uLmpvYklkID8/IHJ1bnRpbWUuam9iSWQgfVxuICAgIH1cbiAgICByZXR1cm4geyByZXR1cm5zOiB7IG9rOiB0cnVlLCBzdWJzY3JpcHRpb24gfSwgam9iSWQ6IHN1YnNjcmlwdGlvbi5qb2JJZCA/PyBydW50aW1lLmpvYklkIH1cbiAgfVxuXG4gIGNvbnN0IHRpdGxlID0gYXNUZXh0KGFyZ3MudGl0bGUpXG4gIGNvbnN0IHNjb3BlID0gYXNTY29wZXMoYXJncy5zY29wZSlcbiAgY29uc3QgdHJpZ2dlciA9IGFzVHJpZ2dlcihhcmdzLnRyaWdnZXIpXG4gIGNvbnN0IHRyaWdnZXJBY3Rpb24gPSBhc1RleHQoYXJncy50cmlnZ2VyQWN0aW9uKVxuICBpZiAoIXRpdGxlKSByZXR1cm4gZmFpbCgndGl0bGUgXHU0RTBEXHU4MEZEXHU0RTNBXHU3QTdBJylcbiAgaWYgKCFzY29wZS5sZW5ndGgpIHJldHVybiBmYWlsKCdzY29wZSBcdTgxRjNcdTVDMTFcdTk3MDBcdTg5ODFcdTRFMDBcdTRFMkFcdTRGMUFcdThCREQnKVxuICBpZiAoIXRyaWdnZXIpIHJldHVybiBmYWlsKCd0cmlnZ2VyLnR5cGUgXHU1M0VBXHU4MEZEXHU2NjJGIGtleXdvcmQgLyBzZW1hbnRpYyAvIHJlcGx5XHVGRjBDXHU0RTE0XHU1M0MyXHU2NTcwXHU1QjhDXHU2NTc0JylcbiAgaWYgKCF0cmlnZ2VyQWN0aW9uKSByZXR1cm4gZmFpbCgndHJpZ2dlckFjdGlvbiBcdTRFMERcdTgwRkRcdTRFM0FcdTdBN0EnKVxuXG4gIGNvbnN0IGpvYklkID0gYXNUZXh0KGFyZ3Muam9iSWQpIHx8IHJ1bnRpbWUuam9iSWRcbiAgaWYgKGpvYklkICYmIHJ1bnRpbWUuc3RvcmUuam9iRW5kZWQoam9iSWQpKSB7XG4gICAgcmV0dXJuIGZhaWwoYFx1NEVGQlx1NTJBMSAke2pvYklkfSBcdTVERjJcdTdFRDNcdTY3NUZcdUZGMENcdTUxNDhcdTYyOEFcdTVCODNcdTY1MzlcdTU2REUgcnVubmluZyBcdTUxOERcdTUyMUJcdTVFRkFcdThCQTJcdTk2MDVgKVxuICB9XG4gIGNvbnN0IHN1YnNjcmlwdGlvbiA9IHJ1bnRpbWUuc3RvcmUuY3JlYXRlU3Vic2NyaXB0aW9uKHtcbiAgICB0aXRsZSxcbiAgICBqb2JJZCxcbiAgICBzY29wZSxcbiAgICB0cmlnZ2VyLFxuICAgIG9uY2U6IGFyZ3Mub25jZSA9PT0gdHJ1ZSxcbiAgICB0cmlnZ2VyQWN0aW9uLFxuICB9KVxuICByZXR1cm4geyByZXR1cm5zOiB7IG9rOiB0cnVlLCBpZDogc3Vic2NyaXB0aW9uLmlkIH0sIGpvYklkIH1cbn1cblxuLyoqXG4gKiBcdTY4MDdcdThCQjBcdThCQTJcdTk2MDVcdTVERjJcdTg5RTZcdTUzRDFcdTMwMDJcbiAqIEBwYXJhbSBhcmdzIFx1ODlDMSBUT09MX1NDSEVNQVNcdTMwMDJcbiAqIEBwYXJhbSBydW50aW1lIFx1NjI2N1x1ODg0Q1x1NzNBRlx1NTg4M1x1MzAwMlxuICogQHJldHVybnMgdHJpZ2dlckFjdGlvbiBcdTRFMEVcdTUxNzNcdTgwNTRcdTRFRkJcdTUyQTFcdTMwMDJcbiAqL1xuZnVuY3Rpb24gdHJpZ2dlclN1YnNjcmlwdGlvbihhcmdzOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiwgcnVudGltZTogVG9vbFJ1bnRpbWUpOiBUb29sT3V0Y29tZSB7XG4gIGNvbnN0IGlkID0gYXNUZXh0KGFyZ3MuaWQpXG4gIGlmICghaWQpIHJldHVybiBmYWlsKCdpZCBcdTRFMERcdTgwRkRcdTRFM0FcdTdBN0EnKVxuICBjb25zdCBzdWJzY3JpcHRpb24gPSBydW50aW1lLnN0b3JlLnN1YnNjcmlwdGlvbihpZClcbiAgaWYgKCFzdWJzY3JpcHRpb24pIHJldHVybiBmYWlsKGBcdThCQTJcdTk2MDVcdTRFMERcdTVCNThcdTU3MjhcdUZGMUEke2lkfWApXG4gIGlmIChzdWJzY3JpcHRpb24uc3RhdHVzICE9PSAnYWN0aXZlJykgcmV0dXJuIGZhaWwoYFx1OEJBMlx1OTYwNVx1NURGMlx1N0VEM1x1Njc1Rlx1RkYxQSR7aWR9YClcblxuICBydW50aW1lLnN0b3JlLnVwZGF0ZVN1YnNjcmlwdGlvbihpZCwge1xuICAgIHRyaWdnZXJlZENvdW50OiBzdWJzY3JpcHRpb24udHJpZ2dlcmVkQ291bnQgKyAxLFxuICAgIGxhc3RUcmlnZ2VyZWRBdDogcnVudGltZS5ub3coKSxcbiAgICAuLi4oc3Vic2NyaXB0aW9uLm9uY2UgPyB7IHN0YXR1czogJ2VuZGVkJyBhcyBjb25zdCB9IDoge30pLFxuICB9KVxuICByZXR1cm4ge1xuICAgIHJldHVybnM6IHsgb2s6IHRydWUsIHRyaWdnZXJBY3Rpb246IHN1YnNjcmlwdGlvbi50cmlnZ2VyQWN0aW9uLCBqb2JJZDogc3Vic2NyaXB0aW9uLmpvYklkIH0sXG4gICAgam9iSWQ6IHN1YnNjcmlwdGlvbi5qb2JJZCA/PyBydW50aW1lLmpvYklkLFxuICB9XG59XG5cbi8qKlxuICogXHU2NUIwXHU1RUZBIC8gXHU2N0U1XHU4QkUyIC8gXHU1M0Q2XHU2RDg4XHU1QjlBXHU2NUY2XHUzMDAyXG4gKiBAcGFyYW0gYXJncyBcdTg5QzEgVE9PTF9TQ0hFTUFTXHUzMDAyXG4gKiBAcGFyYW0gcnVudGltZSBcdTYyNjdcdTg4NENcdTczQUZcdTU4ODNcdTMwMDJcbiAqIEByZXR1cm5zIFx1NUI5QVx1NjVGNiBpZFx1MzAwMVx1NEUwQlx1NEUwMFx1NkIyMVx1ODlFNlx1NTNEMVx1NjVGNlx1OTVGNFx1RkYwQ1x1NjIxNlx1NUI5QVx1NjVGNlx1OEJFNlx1NjBDNVx1MzAwMlxuICovXG5mdW5jdGlvbiB1cHNlcnRTY2hlZHVsZXIoYXJnczogUmVjb3JkPHN0cmluZywgdW5rbm93bj4sIHJ1bnRpbWU6IFRvb2xSdW50aW1lKTogVG9vbE91dGNvbWUge1xuICBjb25zdCBpZCA9IGFzVGV4dChhcmdzLmlkKVxuICBpZiAoaWQpIHtcbiAgICBjb25zdCBleGlzdGluZyA9IHJ1bnRpbWUuc3RvcmUuc2NoZWR1bGVyKGlkKVxuICAgIGlmICghZXhpc3RpbmcpIHJldHVybiBmYWlsKGBcdTVCOUFcdTY1RjZcdTRFMERcdTVCNThcdTU3MjhcdUZGMUEke2lkfWApXG4gICAgaWYgKGFyZ3Muc3RhdHVzID09PSAnZW5kZWQnKSB7XG4gICAgICBydW50aW1lLnN0b3JlLnVwZGF0ZVNjaGVkdWxlcihpZCwgeyBzdGF0dXM6ICdlbmRlZCcsIG5leHRSdW5BdDogbnVsbCB9KVxuICAgICAgcmV0dXJuIHsgcmV0dXJuczogeyBvazogdHJ1ZSwgaWQsIHN0YXR1czogJ2VuZGVkJyB9LCBqb2JJZDogZXhpc3Rpbmcuam9iSWQgPz8gcnVudGltZS5qb2JJZCB9XG4gICAgfVxuICAgIHJldHVybiB7IHJldHVybnM6IHsgb2s6IHRydWUsIHNjaGVkdWxlcjogc2NoZWR1bGVyVmlldyhleGlzdGluZykgfSwgam9iSWQ6IGV4aXN0aW5nLmpvYklkID8/IHJ1bnRpbWUuam9iSWQgfVxuICB9XG5cbiAgY29uc3QgdGl0bGUgPSBhc1RleHQoYXJncy50aXRsZSlcbiAgY29uc3QgdHJpZ2dlckFjdGlvbiA9IGFzVGV4dChhcmdzLnRyaWdnZXJBY3Rpb24pXG4gIGlmICghdGl0bGUpIHJldHVybiBmYWlsKCd0aXRsZSBcdTRFMERcdTgwRkRcdTRFM0FcdTdBN0EnKVxuICBpZiAoIXRyaWdnZXJBY3Rpb24pIHJldHVybiBmYWlsKCd0cmlnZ2VyQWN0aW9uIFx1NEUwRFx1ODBGRFx1NEUzQVx1N0E3QScpXG4gIGNvbnN0IHRyaWdnZXIgPSBhc1NjaGVkdWxlclRyaWdnZXIoYXJncy50cmlnZ2VyLCBydW50aW1lLm5vdygpKVxuICBpZiAoIXRyaWdnZXIpIHtcbiAgICByZXR1cm4gZmFpbCgndHJpZ2dlciBcdTk3MDBcdTg5ODEgdHlwZT1vbmNlXHVGRjA4YXQgXHU0RTNBXHU2NzJBXHU2NzY1XHU2QkVCXHU3OUQyXHU2NUY2XHU5NUY0XHU2MjMzXHVGRjA5XHU2MjE2IHR5cGU9Y3Jvblx1RkYwOFx1NTQwOFx1NkNENSA1IFx1NkJCNVx1ODg2OFx1OEZCRVx1NUYwRiArIFx1NjcwOVx1NjU0OFx1NjVGNlx1NTMzQVx1RkYwOScpXG4gIH1cblxuICBjb25zdCBuZXh0UnVuQXQgPSB0cmlnZ2VyLnR5cGUgPT09ICdvbmNlJyA/IHRyaWdnZXIuYXQgOiBuZXh0Q3JvblJ1bih0cmlnZ2VyLmV4cHJlc3Npb24sIHJ1bnRpbWUubm93KCksIHRyaWdnZXIudGltZXpvbmUpXG4gIGlmIChuZXh0UnVuQXQgPT09IG51bGwpIHJldHVybiBmYWlsKCdjcm9uIFx1ODg2OFx1OEZCRVx1NUYwRlx1NTcyOCA1IFx1NUU3NFx1NTE4NVx1NkNBMVx1NjcwOVx1NEUwQlx1NEUwMFx1NkIyMVx1ODlFNlx1NTNEMVx1NjVGNlx1OTVGNCcpXG5cbiAgY29uc3Qgam9iSWQgPSBhc1RleHQoYXJncy5qb2JJZCkgfHwgcnVudGltZS5qb2JJZFxuICBpZiAoam9iSWQgJiYgcnVudGltZS5zdG9yZS5qb2JFbmRlZChqb2JJZCkpIHtcbiAgICByZXR1cm4gZmFpbChgXHU0RUZCXHU1MkExICR7am9iSWR9IFx1NURGMlx1N0VEM1x1Njc1Rlx1RkYwQ1x1NTE0OFx1NjI4QVx1NUI4M1x1NjUzOVx1NTZERSBydW5uaW5nIFx1NTE4RFx1NTIxQlx1NUVGQVx1NUI5QVx1NjVGNmApXG4gIH1cbiAgY29uc3Qgc2NoZWR1bGVyID0gcnVudGltZS5zdG9yZS5jcmVhdGVTY2hlZHVsZXIoeyB0aXRsZSwgam9iSWQsIHRyaWdnZXIsIHRyaWdnZXJBY3Rpb24sIG5leHRSdW5BdCB9KVxuICByZXR1cm4ge1xuICAgIHJldHVybnM6IHtcbiAgICAgIG9rOiB0cnVlLFxuICAgICAgaWQ6IHNjaGVkdWxlci5pZCxcbiAgICAgIG5leHRSdW5BdCxcbiAgICAgIG5leHRSdW5BdExvY2FsOiBmb3JtYXRab25lZChuZXh0UnVuQXQsIHRyaWdnZXIudHlwZSA9PT0gJ2Nyb24nID8gdHJpZ2dlci50aW1lem9uZSA6IERFRkFVTFRfVElNRVpPTkUpLFxuICAgIH0sXG4gICAgam9iSWQsXG4gIH1cbn1cblxuLyoqXG4gKiBcdTYyOEFcdTVCOUFcdTY1RjZcdTUzOEJcdTYyMTBcdTdFRDlcdTZBMjFcdTU3OEJcdTc3MEJcdTc2ODRcdTdFQUYgSlNPTlx1MzAwMlxuICogQHBhcmFtIHNjaGVkdWxlciBcdTVCOUFcdTY1RjZcdTVCOUVcdTRGNTNcdTMwMDJcbiAqIEByZXR1cm5zIFx1NTQyQlx1NTNFRlx1OEJGQlx1NjVGNlx1OTVGNFx1NUI1N1x1NkJCNVx1NzY4NFx1ODlDNlx1NTZGRVx1MzAwMlxuICovXG5mdW5jdGlvbiBzY2hlZHVsZXJWaWV3KHNjaGVkdWxlcjogU2NoZWR1bGVyKTogUmVjb3JkPHN0cmluZywgdW5rbm93bj4ge1xuICBjb25zdCB0aW1lem9uZSA9IHNjaGVkdWxlci50cmlnZ2VyLnR5cGUgPT09ICdjcm9uJyA/IHNjaGVkdWxlci50cmlnZ2VyLnRpbWV6b25lIDogREVGQVVMVF9USU1FWk9ORVxuICByZXR1cm4ge1xuICAgIC4uLnNjaGVkdWxlcixcbiAgICBuZXh0UnVuQXRMb2NhbDogc2NoZWR1bGVyLm5leHRSdW5BdCA9PT0gbnVsbCA/IG51bGwgOiBmb3JtYXRab25lZChzY2hlZHVsZXIubmV4dFJ1bkF0LCB0aW1lem9uZSksXG4gIH1cbn1cblxuLyoqXG4gKiBcdThCRkJcdTUzRDZcdTVCOUFcdTY1RjZcdTg5RTZcdTUzRDFcdTY3NjFcdTRFRjZcdTMwMDJcbiAqIEBwYXJhbSB2YWx1ZSBcdTUzOUZcdTU5Q0JcdTUwM0NcdTMwMDJcbiAqIEBwYXJhbSBub3cgXHU1RjUzXHU1MjREXHU2NUY2XHU5NUY0XHU2MjMzXHVGRjA4b25jZSBcdTVGQzVcdTk4N0JcdTRFMjVcdTY4M0NcdTY2NUFcdTRFOEVcdTVCODNcdUZGMDlcdTMwMDJcbiAqIEByZXR1cm5zIFx1NTQwOFx1NkNENVx1ODlFNlx1NTNEMVx1Njc2MVx1NEVGNlx1RkYxQlx1NEUwRFx1NTQwOFx1NkNENVx1N0VEOSBudWxsXHUzMDAyXG4gKi9cbmZ1bmN0aW9uIGFzU2NoZWR1bGVyVHJpZ2dlcih2YWx1ZTogdW5rbm93biwgbm93OiBudW1iZXIpOiBTY2hlZHVsZXJUcmlnZ2VyIHwgbnVsbCB7XG4gIGlmICghdmFsdWUgfHwgdHlwZW9mIHZhbHVlICE9PSAnb2JqZWN0JykgcmV0dXJuIG51bGxcbiAgY29uc3QgcmVjb3JkID0gdmFsdWUgYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj5cbiAgaWYgKHJlY29yZC50eXBlID09PSAnb25jZScpIHtcbiAgICBjb25zdCBhdCA9IHR5cGVvZiByZWNvcmQuYXQgPT09ICdudW1iZXInICYmIE51bWJlci5pc0Zpbml0ZShyZWNvcmQuYXQpID8gTWF0aC5mbG9vcihyZWNvcmQuYXQpIDogTmFOXG4gICAgaWYgKCFOdW1iZXIuaXNGaW5pdGUoYXQpIHx8IGF0IDw9IG5vdykgcmV0dXJuIG51bGxcbiAgICByZXR1cm4geyB0eXBlOiAnb25jZScsIGF0IH1cbiAgfVxuICBpZiAocmVjb3JkLnR5cGUgPT09ICdjcm9uJykge1xuICAgIGNvbnN0IGV4cHJlc3Npb24gPSBhc1RleHQocmVjb3JkLmV4cHJlc3Npb24pXG4gICAgY29uc3QgdGltZXpvbmUgPSBhc1RleHQocmVjb3JkLnRpbWV6b25lKSB8fCBERUZBVUxUX1RJTUVaT05FXG4gICAgaWYgKCFwYXJzZUNyb24oZXhwcmVzc2lvbikgfHwgIWlzVmFsaWRUaW1lWm9uZSh0aW1lem9uZSkpIHJldHVybiBudWxsXG4gICAgcmV0dXJuIHsgdHlwZTogJ2Nyb24nLCBleHByZXNzaW9uLCB0aW1lem9uZSB9XG4gIH1cbiAgcmV0dXJuIG51bGxcbn1cblxuLyoqXG4gKiBcdTYyOEFcdTRGMUFcdThCRERcdTYzQ0ZcdThGRjBcdTUzOEJcdTYyMTBcdTdFRDlcdTZBMjFcdTU3OEJcdTc3MEJcdTc2ODRcdTdFQUYgSlNPTlx1MzAwMlxuICogQHBhcmFtIGNvbnRhY3QgXHU0RjFBXHU4QkREXHU2M0NGXHU4RkYwXHUzMDAyXG4gKiBAcmV0dXJucyBcdTUzRUFcdTRGRERcdTc1NTlcdTUxQjNcdTdCNTZcdTk3MDBcdTg5ODFcdTc2ODRcdTVCNTdcdTZCQjVcdTMwMDJcbiAqL1xuZnVuY3Rpb24gY29udGFjdFZpZXcoY29udGFjdDogQ29udGFjdCk6IFJlY29yZDxzdHJpbmcsIHVua25vd24+IHtcbiAgcmV0dXJuIHtcbiAgICBraW5kOiBjb250YWN0LmtpbmQsXG4gICAgY2hhdElkOiBjb250YWN0LmNoYXRJZCxcbiAgICBuYW1lOiBjb250YWN0Lm5hbWUsXG4gICAgdWluOiBjb250YWN0LnVpbixcbiAgICBtZW1iZXJDb3VudDogY29udGFjdC5tZW1iZXJDb3VudCxcbiAgICBvd25lckluOiBjb250YWN0Lm93bmVySW4sXG4gIH1cbn1cblxuLyoqXG4gKiBcdTU5MzFcdThEMjVcdTdFRDNcdTY3OUNcdTMwMDJcbiAqIEBwYXJhbSBlcnJvciBcdTRFMDBcdTUzRTVcdThCRERcdTUzOUZcdTU2RTBcdTMwMDJcbiAqIEByZXR1cm5zIHsgb2s6ZmFsc2UsIGVycm9yIH1cdTMwMDJcbiAqL1xuZnVuY3Rpb24gZmFpbChlcnJvcjogc3RyaW5nKTogVG9vbE91dGNvbWUge1xuICByZXR1cm4geyByZXR1cm5zOiB7IG9rOiBmYWxzZSwgZXJyb3IgfSwgam9iSWQ6IG51bGwgfVxufVxuXG4vKipcbiAqIFx1NjIxMFx1NTI5Rlx1N0VEM1x1Njc5Q1x1MzAwMlxuICogQHBhcmFtIHJldHVybnMgXHU4RkQ0XHU1NkRFXHU1QjU3XHU2QkI1XHUzMDAyXG4gKiBAcmV0dXJucyB7IG9rOnRydWUsIC4uLnJldHVybnMgfVx1MzAwMlxuICovXG5mdW5jdGlvbiBvayhyZXR1cm5zOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPik6IFRvb2xPdXRjb21lIHtcbiAgcmV0dXJuIHsgcmV0dXJuczogeyBvazogdHJ1ZSwgLi4ucmV0dXJucyB9LCBqb2JJZDogbnVsbCB9XG59XG5cbi8qKlxuICogXHU4QkZCXHU1QjU3XHU3QjI2XHU0RTMyXHU1M0MyXHU2NTcwXHUzMDAyXG4gKiBAcGFyYW0gdmFsdWUgXHU1MzlGXHU1OUNCXHU1MDNDXHUzMDAyXG4gKiBAcmV0dXJucyBcdTUzQkJcdTdBN0FcdTc2N0RcdTU0MEVcdTc2ODRcdTVCNTdcdTdCMjZcdTRFMzJcdUZGMUJcdTk3NUVcdTVCNTdcdTdCMjZcdTRFMzJcdTdFRDlcdTdBN0FcdTRFMzJcdTMwMDJcbiAqL1xuZnVuY3Rpb24gYXNUZXh0KHZhbHVlOiB1bmtub3duKTogc3RyaW5nIHtcbiAgcmV0dXJuIHR5cGVvZiB2YWx1ZSA9PT0gJ3N0cmluZycgPyB2YWx1ZS50cmltKCkgOiAnJ1xufVxuXG4vKipcbiAqIFx1OEJGQlx1NjU3MFx1NUI1N1x1NTNDMlx1NjU3MFx1NUU3Nlx1NTkzOVx1NTIzMFx1NTMzQVx1OTVGNFx1OTFDQ1x1MzAwMlxuICogQHBhcmFtIHZhbHVlIFx1NTM5Rlx1NTlDQlx1NTAzQ1x1MzAwMlxuICogQHBhcmFtIGZhbGxiYWNrIFx1N0YzQVx1NzcwMVx1NTAzQ1x1MzAwMlxuICogQHBhcmFtIG1pbiBcdTRFMEJcdTk2NTBcdTMwMDJcbiAqIEBwYXJhbSBtYXggXHU0RTBBXHU5NjUwXHUzMDAyXG4gKiBAcmV0dXJucyBcdTU5MzlcdTU5N0RcdTc2ODRcdTY1NzRcdTY1NzBcdTMwMDJcbiAqL1xuZnVuY3Rpb24gY2xhbXBOdW1iZXIodmFsdWU6IHVua25vd24sIGZhbGxiYWNrOiBudW1iZXIsIG1pbjogbnVtYmVyLCBtYXg6IG51bWJlcik6IG51bWJlciB7XG4gIGNvbnN0IG51bWJlciA9IHR5cGVvZiB2YWx1ZSA9PT0gJ251bWJlcicgJiYgTnVtYmVyLmlzRmluaXRlKHZhbHVlKSA/IE1hdGguZmxvb3IodmFsdWUpIDogZmFsbGJhY2tcbiAgcmV0dXJuIE1hdGgubWluKG1heCwgTWF0aC5tYXgobWluLCBudW1iZXIpKVxufVxuXG4vKipcbiAqIFx1OEJGQlx1NEVGQlx1NTJBMVx1NzJCNlx1NjAwMVx1MzAwMlxuICogQHBhcmFtIHZhbHVlIFx1NTM5Rlx1NTlDQlx1NTAzQ1x1MzAwMlxuICogQHJldHVybnMgXHU1NDA4XHU2Q0Q1XHU3MkI2XHU2MDAxXHVGRjFCXHU0RTBEXHU1NDA4XHU2Q0Q1XHU3RUQ5IG51bGxcdTMwMDJcbiAqL1xuZnVuY3Rpb24gYXNKb2JTdGF0ZSh2YWx1ZTogdW5rbm93bik6IEpvYlN0YXRlIHwgbnVsbCB7XG4gIHJldHVybiB2YWx1ZSA9PT0gJ25lZWRzX2luZm8nIHx8IHZhbHVlID09PSAncnVubmluZycgfHwgdmFsdWUgPT09ICdkb25lJyB8fCB2YWx1ZSA9PT0gJ3N0b3BwZWQnID8gdmFsdWUgOiBudWxsXG59XG5cbi8qKlxuICogXHU4QkZCXHU1M0QxXHU5MDAxXHU3NkVFXHU2ODA3XHUzMDAyXG4gKiBAcGFyYW0gdmFsdWUgXHU1MzlGXHU1OUNCXHU1MDNDXHUzMDAyXG4gKiBAcmV0dXJucyBcdTU0MDhcdTZDRDVcdTc2RUVcdTY4MDdcdUZGMUJcdTRFMERcdTU0MDhcdTZDRDVcdTdFRDkgbnVsbFx1MzAwMlxuICovXG5mdW5jdGlvbiBhc1RhcmdldCh2YWx1ZTogdW5rbm93bik6IFNlbmRUYXJnZXQgfCBudWxsIHtcbiAgaWYgKCF2YWx1ZSB8fCB0eXBlb2YgdmFsdWUgIT09ICdvYmplY3QnKSByZXR1cm4gbnVsbFxuICBjb25zdCByZWNvcmQgPSB2YWx1ZSBhcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPlxuICBjb25zdCBraW5kID0gcmVjb3JkLmtpbmRcbiAgY29uc3QgY2hhdElkID0gYXNUZXh0KHJlY29yZC5jaGF0SWQpXG4gIGlmICgoa2luZCAhPT0gJ2dyb3VwJyAmJiBraW5kICE9PSAncHJpdmF0ZScpIHx8ICFjaGF0SWQpIHJldHVybiBudWxsXG4gIHJldHVybiB7IGtpbmQsIGNoYXRJZCB9XG59XG5cbi8qKlxuICogXHU4QkZCXHU3NkQxXHU1NDJDXHU4MzAzXHU1NkY0XHUzMDAyXG4gKiBAcGFyYW0gdmFsdWUgXHU1MzlGXHU1OUNCXHU1MDNDXHUzMDAyXG4gKiBAcmV0dXJucyBcdTU0MDhcdTZDRDVcdTgzMDNcdTU2RjRcdUZGMUJcdTRFMERcdTU0MDhcdTZDRDVcdTdFRDkgbnVsbFx1MzAwMlxuICovXG5mdW5jdGlvbiBhc1Njb3BlKHZhbHVlOiB1bmtub3duKTogV2F0Y2hTY29wZSB8IG51bGwge1xuICBjb25zdCB0YXJnZXQgPSBhc1RhcmdldCh2YWx1ZSlcbiAgaWYgKCF0YXJnZXQpIHJldHVybiBudWxsXG4gIGNvbnN0IHJlY29yZCA9IHZhbHVlIGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+XG4gIGNvbnN0IHNlbmRlcnMgPSByZWNvcmQuc2VuZGVyc1xuICByZXR1cm4ge1xuICAgIGtpbmQ6IHRhcmdldC5raW5kLFxuICAgIGNoYXRJZDogdGFyZ2V0LmNoYXRJZCxcbiAgICBzZW5kZXJzOiBBcnJheS5pc0FycmF5KHNlbmRlcnMpID8gc2VuZGVycy5maWx0ZXIoKGl0ZW0pOiBpdGVtIGlzIHN0cmluZyA9PiB0eXBlb2YgaXRlbSA9PT0gJ3N0cmluZycpIDogbnVsbCxcbiAgfVxufVxuXG4vKipcbiAqIFx1OEJGQlx1NzZEMVx1NTQyQ1x1ODMwM1x1NTZGNFx1NjU3MFx1N0VDNFx1MzAwMlxuICogQHBhcmFtIHZhbHVlIFx1NTM5Rlx1NTlDQlx1NTAzQ1x1MzAwMlxuICogQHJldHVybnMgXHU1NDA4XHU2Q0Q1XHU4MzAzXHU1NkY0XHU1MjE3XHU4ODY4XHVGRjA4XHU4REYzXHU4RkM3XHU0RTBEXHU1NDA4XHU2Q0Q1XHU5ODc5XHVGRjA5XHUzMDAyXG4gKi9cbmZ1bmN0aW9uIGFzU2NvcGVzKHZhbHVlOiB1bmtub3duKTogV2F0Y2hTY29wZVtdIHtcbiAgaWYgKCFBcnJheS5pc0FycmF5KHZhbHVlKSkgcmV0dXJuIFtdXG4gIHJldHVybiB2YWx1ZS5tYXAoYXNTY29wZSkuZmlsdGVyKChzY29wZSk6IHNjb3BlIGlzIFdhdGNoU2NvcGUgPT4gc2NvcGUgIT09IG51bGwpXG59XG5cbi8qKlxuICogXHU4QkZCXHU4QkEyXHU5NjA1XHU4OUU2XHU1M0QxXHU2NzYxXHU0RUY2XHUzMDAyXG4gKiBAcGFyYW0gdmFsdWUgXHU1MzlGXHU1OUNCXHU1MDNDXHUzMDAyXG4gKiBAcmV0dXJucyBcdTU0MDhcdTZDRDVcdTY3NjFcdTRFRjZcdUZGMUJcdTRFMERcdTU0MDhcdTZDRDVcdTdFRDkgbnVsbFx1MzAwMlxuICovXG5mdW5jdGlvbiBhc1RyaWdnZXIodmFsdWU6IHVua25vd24pOiBTdWJzY3JpcHRpb25UcmlnZ2VyIHwgbnVsbCB7XG4gIGlmICghdmFsdWUgfHwgdHlwZW9mIHZhbHVlICE9PSAnb2JqZWN0JykgcmV0dXJuIG51bGxcbiAgY29uc3QgcmVjb3JkID0gdmFsdWUgYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj5cbiAgY29uc3QgdHlwZSA9IHJlY29yZC50eXBlXG4gIGlmICh0eXBlID09PSAna2V5d29yZCcpIHtcbiAgICBjb25zdCBrZXl3b3JkcyA9IEFycmF5LmlzQXJyYXkocmVjb3JkLmtleXdvcmRzKVxuICAgICAgPyByZWNvcmQua2V5d29yZHMuZmlsdGVyKChpdGVtKTogaXRlbSBpcyBzdHJpbmcgPT4gdHlwZW9mIGl0ZW0gPT09ICdzdHJpbmcnICYmIGl0ZW0udHJpbSgpLmxlbmd0aCA+IDApXG4gICAgICA6IFtdXG4gICAgcmV0dXJuIHsgdHlwZTogJ2tleXdvcmQnLCBrZXl3b3JkcyB9XG4gIH1cbiAgaWYgKHR5cGUgPT09ICdzZW1hbnRpYycpIHtcbiAgICBjb25zdCBpbnN0cnVjdGlvbiA9IGFzVGV4dChyZWNvcmQuaW5zdHJ1Y3Rpb24pXG4gICAgcmV0dXJuIGluc3RydWN0aW9uID8geyB0eXBlOiAnc2VtYW50aWMnLCBpbnN0cnVjdGlvbiB9IDogbnVsbFxuICB9XG4gIGlmICh0eXBlID09PSAncmVwbHknKSB7XG4gICAgY29uc3QgbWlkID0gYXNUZXh0KHJlY29yZC5taWQpXG4gICAgY29uc3QgaW5zdHJ1Y3Rpb24gPSBhc1RleHQocmVjb3JkLmluc3RydWN0aW9uKVxuICAgIHJldHVybiBtaWQgJiYgaW5zdHJ1Y3Rpb24gPyB7IHR5cGU6ICdyZXBseScsIG1pZCwgaW5zdHJ1Y3Rpb24gfSA6IG51bGxcbiAgfVxuICByZXR1cm4gbnVsbFxufVxuXG4vKiogXHU4QkEyXHU5NjA1XHU4OUU2XHU1M0QxXHU2NzYxXHU0RUY2XHU2NjJGXHU1NDI2XHU5NzAwXHU4OTgxIEFJIFx1NTIyNFx1NUI5QVx1RkYwOHJlcGx5IC8gc2VtYW50aWNcdUZGMDlcdTMwMDIgKi9cbmV4cG9ydCBmdW5jdGlvbiBuZWVkc0p1ZGdlbWVudChzdWJzY3JpcHRpb246IFN1YnNjcmlwdGlvbik6IGJvb2xlYW4ge1xuICByZXR1cm4gc3Vic2NyaXB0aW9uLnRyaWdnZXIudHlwZSAhPT0gJ2tleXdvcmQnXG59XG4iLCAiLy8gTHVtYSBcdTAwQjcgYWdlbnQtbG9vcCBcdTc2ODRcdTYzRDBcdTc5M0FcdThCQ0RcdTMwMDJcclxuLy9cclxuLy8gXHU2QkNGXHU2QjIxXHU1NTI0XHU5MTkyXHU5MEZEXHU5MUNEXHU2NUIwXHU2MkZDXHU0RTAwXHU0RUZEXHUzMDBDXHU3M0IwXHU1NzNBXHUzMDBEXHVGRjFBXHU0RjFBXHU4QkREXHU1MjE3XHU4ODY4XHUzMDAxXHU2NzAwXHU4RkQxXHU2RDg4XHU2MDZGXHUzMDAxXHU0RUZCXHU1MkExXHUzMDAxXHU4QkEyXHU5NjA1XHUzMDAxXHU2NzJDXHU2NzYxXHU2RDg4XHU2MDZGXHUzMDAxXHU4OUU2XHU1M0QxXHU2NzY1XHU2RTkwXHUzMDAyXHJcbi8vIFx1NEUwRFx1NTA1QVx1OERFOFx1OEY2RVx1N0YxM1x1NUI1OFx1RkYwQ1x1NEZERFx1OEJDMVx1NkEyMVx1NTc4Qlx1NzcwQlx1NTIzMFx1NzY4NFx1NzJCNlx1NjAwMVx1NTQ4Q1x1NEVEM1x1NUU5M1x1OTFDQ1x1NzY4NFx1NUI5RVx1NEY1M1x1NEUwMFx1ODFGNFx1RkYwOFx1OEMwM1x1OEJENVx1NjVGNlx1NEU1Rlx1NjZGNFx1NUJCOVx1NjYxM1x1NTkwRFx1NzNCMFx1RkYwOVx1MzAwMlxyXG5cclxuaW1wb3J0IHR5cGUgeyBDaGF0UHJvdmlkZXIgfSBmcm9tICcuL3BvcnRzLmpzJ1xyXG5pbXBvcnQgdHlwZSB7IEVudGl0eVN0b3JlIH0gZnJvbSAnLi9zdG9yZS5qcydcclxuaW1wb3J0IHR5cGUgeyBTdWJzY3JpcHRpb24sIFdha2VDYXVzZSB9IGZyb20gJy4vdHlwZXMuanMnXHJcbmltcG9ydCB7IERFRkFVTFRfVElNRVpPTkUsIGZvcm1hdFpvbmVkIH0gZnJvbSAnLi9jcm9uLmpzJ1xyXG5cclxuLyoqIFx1NkJDRlx1NEUyQVx1NEYxQVx1OEJERFx1NTcyOFx1NjNEMFx1NzkzQVx1OEJDRFx1OTFDQ1x1NUUyNlx1NTkxQVx1NUMxMVx1Njc2MVx1NjcwMFx1OEZEMVx1NkQ4OFx1NjA2Rlx1MzAwMiAqL1xyXG5jb25zdCBNRVNTQUdFU19QRVJfQ0hBVCA9IDhcclxuXHJcbi8qKlxyXG4gKiBcdTdDRkJcdTdFREZcdTYzRDBcdTc5M0FcdThCQ0RcdUZGMUFcdTg5RDJcdTgyNzIgKyBcdTVERTVcdTUxNzdcdTRGN0ZcdTc1MjhcdTg5QzRcdTUyMTlcdTMwMDJcclxuICogQHJldHVybnMgXHU1NkZBXHU1QjlBXHU2NTg3XHU2ODQ4XHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gYnVpbGRTeXN0ZW1Qcm9tcHQoKTogc3RyaW5nIHtcclxuICByZXR1cm4gW1xyXG4gICAgJ1x1NEY2MFx1NjYyRlx1NEUwMFx1NEUyQSBRUSBcdTUyQTlcdTYyNEJcdUZGMENcdTU0MERcdTVCNTdcdTUzRUIgTHVtYVx1MzAwMlx1NEY2MFx1NjZGRlx1NEUzQlx1NEVCQVx1NTkwNFx1NzQwNiBRUSBcdTRFMEFcdTc2ODRcdTZEODhcdTYwNkZcdUZGMENcdTY1RTJcdTgwRkRcdTc2RjRcdTYzQTVcdTgwNEFcdTU5MjlcdUZGMENcdTRFNUZcdTgwRkRcdTk1N0ZcdTY3MUZcdThEREZcdThFMkFcdTRFOEJcdTYwQzVcdTMwMDInLFxyXG4gICAgJycsXHJcbiAgICAnXHU1REU1XHU0RjVDXHU2NUI5XHU1RjBGXHVGRjFBJyxcclxuICAgICctIFx1NkJDRlx1NEUwMFx1OEY2RVx1OTBGRFx1NEYxQVx1NjJGRlx1NTIzMFx1NUI4Q1x1NjU3NFx1NzNCMFx1NTczQVx1RkYwOFx1NEYxQVx1OEJERFx1NTIxN1x1ODg2OFx1MzAwMVx1NjcwMFx1OEZEMVx1NkQ4OFx1NjA2Rlx1MzAwMVx1NEVGQlx1NTJBMVx1MzAwMVx1OEJBMlx1OTYwNVx1MzAwMVx1NUI5QVx1NjVGNlx1MzAwMVx1NjcyQ1x1Njc2MVx1NkQ4OFx1NjA2Rlx1MzAwMVx1ODlFNlx1NTNEMVx1Njc2NVx1NkU5MFx1RkYwOVx1RkYwQ1x1NURGMlx1NzdFNVx1NEZFMVx1NjA2Rlx1NEUwRFx1NzUyOFx1OTFDRFx1NTkwRFx1NjdFNVx1OEJFMlx1MzAwMicsXHJcbiAgICAnLSBcdTYyNDBcdTY3MDlcdTUyQThcdTRGNUNcdTkwRkRcdTkwMUFcdThGQzdcdTVERTVcdTUxNzdcdTVCOENcdTYyMTBcdUZGMUJcdTRFMERcdTg5ODFcdTdGMTZcdTkwMjAgY2hhdElkXHVGRjBDXHU0RTAwXHU1RjhCXHU0RjdGXHU3NTI4XHU3M0IwXHU1NzNBXHU1MjE3XHU1MUZBXHU3Njg0XHU0RjFBXHU4QkREIGlkXHUzMDAyJyxcclxuICAgICctIFx1OTcwMFx1ODk4MVx1OERFOFx1NTkxQVx1OEY2RVx1NjNBOFx1OEZEQlx1NzY4NFx1NEU4Qlx1NjBDNVx1RkYwQ1x1NTE0OFx1NzUyOCBqb2IgXHU1REU1XHU1MTc3XHU1RUZBXHU0RUZCXHU1MkExXHVGRjFCXHU0RTRCXHU1NDBFXHU3NTI4XHU1NDBDXHU0RTAwXHU0RTJBIGpvYklkIFx1NjZGNFx1NjVCMFx1NjQ1OFx1ODk4MVx1NTQ4Q1x1NzJCNlx1NjAwMVx1MzAwMicsXHJcbiAgICAnLSBcdTk3MDBcdTg5ODFcdTY3RDBcdTRFQkFcdTc4NkVcdThCQTRcdTRGRTFcdTYwNkZcdTY1RjZcdUZGMENcdTc1MjggYXNrIFx1NURFNVx1NTE3N1x1RkYwOFx1NTNEMVx1OTVFRVx1OTg5OCArIFx1ODFFQVx1NTJBOFx1NUVGQSByZXBseSBcdThCQTJcdTk2MDVcdUZGMDlcdUZGMENcdTRFMERcdTg5ODFcdTUzRUFcdTUzRDFcdTZEODhcdTYwNkZcdTUwQkJcdTdCNDlcdTMwMDInLFxyXG4gICAgJy0gXHU3NTI4XHU2MjM3XHU2M0QwXHU1MjMwXHU3Njg0XHU3RkE0XHU1NDBEL1x1NEVCQVx1NTQwRFx1RkYwQ1x1NTk4Mlx1Njc5Q1x1NEYxQVx1OEJERFx1NTIxN1x1ODg2OFx1OTFDQ1x1NkNBMVx1NjcwOVx1NUI4Q1x1NTE2OFx1NTQwQ1x1NTQwRFx1NzY4NFx1NEYxQVx1OEJERFx1RkYwQ1x1NTE0OFx1NzUyOCBhc2sgXHU1NDExXHU0RTNCXHU0RUJBXHU3ODZFXHU4QkE0XHU2MzA3XHU3Njg0XHU2NjJGXHU1NEVBXHU0RTAwXHU0RTJBXHVGRjBDXHU0RTBEXHU4OTgxXHU5NzYwXHU1NDBEXHU1QjU3XHU1MzA1XHU1NDJCXHU1MTczXHU3Q0ZCXHU4MUVBXHU4ODRDXHU3MzFDXHU2RDRCXHUzMDAyJyxcclxuICAgICctIFx1NTE3M1x1OTUyRVx1NEZFMVx1NjA2Rlx1NUMxQVx1NjcyQVx1Nzg2RVx1OEJBNFx1NzY4NFx1NEVGQlx1NTJBMVx1RkYwQ3N0YXRlIFx1NzUyOCBuZWVkc19pbmZvXHVGRjFCXHU3ODZFXHU4QkE0XHU2RTA1XHU2OTVBXHU1RTc2XHU1RjAwXHU1OUNCXHU2M0E4XHU4RkRCXHU1NDBFXHU1MThEXHU2NTM5XHU2MjEwIHJ1bm5pbmdcdTMwMDInLFxyXG4gICAgJy0gXHU5NzAwXHU4OTgxXHU3NkVGXHU0RjRGXHU1NDBFXHU3RUVEXHU2RDg4XHU2MDZGXHU2NUY2XHVGRjBDXHU3NTI4IHN1YnNjcmlwdGlvbiBcdTVERTVcdTUxNzdcdUZGMUFcdTUxNzNcdTk1MkVcdThCQ0RcdTY3NjFcdTRFRjZcdTc1Mjgga2V5d29yZFx1RkYwQ1x1OEJFRFx1NEU0OVx1Njc2MVx1NEVGNlx1NzUyOCBzZW1hbnRpY1x1RkYwQ1x1N0I0OVx1NUY4NVx1NjdEMFx1Njc2MVx1NkQ4OFx1NjA2Rlx1NzY4NFx1NTZERVx1NTkwRFx1NzUyOCByZXBseVx1MzAwMicsXHJcbiAgICAnLSBcdTRFMERcdTUxOERcdTk3MDBcdTg5ODFcdTc2RUZcdTY3RDBcdTY3NjFcdTZEODhcdTYwNkZcdTY1RjZcdUZGMENcdTc1Mjggc3Vic2NyaXB0aW9uXHVGRjA4aWQgKyBzdGF0dXM9ZW5kZWRcdUZGMDlcdTUzRDZcdTZEODhcdTVCODNcdUZGMUJcdTRFMERcdTg5ODFcdTRFM0FcdTZCNjRcdTUwNUNcdTYzODlcdTY1NzRcdTRFMkFcdTRFRkJcdTUyQTFcdTMwMDInLFxyXG4gICAgJy0gXHU5NzAwXHU4OTgxXHU1NzI4XHU2NzJBXHU2NzY1XHU2N0QwXHU0RTJBXHU2NUY2XHU5NUY0XHU3MEI5XHU2MjE2XHU2MzA5XHU1NDY4XHU2NzFGXHU4MUVBXHU1MkE4XHU1NTI0XHU5MTkyXHU4MUVBXHU1REYxXHVGRjA4XHU2M0QwXHU5MTkyXHUzMDAxXHU1QjlBXHU2NUY2XHU2OEMwXHU2N0U1XHVGRjA5XHU2NUY2XHVGRjBDXHU3NTI4IHNjaGVkdWxlciBcdTVERTVcdTUxNzdcdUZGMUFcdTRFMDBcdTZCMjFcdTYwMjdcdTc1Mjggb25jZVx1RkYwOGF0IFx1NEUzQVx1NkJFQlx1NzlEMlx1NjVGNlx1OTVGNFx1NjIzM1x1RkYwOVx1RkYwQ1x1NTQ2OFx1NjcxRlx1NzUyOCBjcm9uXHVGRjA4NSBcdTZCQjVcdTg4NjhcdThGQkVcdTVGMEZcdUZGMENcdTYzMDkgQXNpYS9TaGFuZ2hhaVx1RkYwOVx1MzAwMicsXHJcbiAgICAnLSBcdTc1Mjggc2NoZWR1bGVyIFx1NTQwRVx1ODk4MVx1NjgzOFx1NUJGOVx1OEZENFx1NTZERVx1NzY4NCBuZXh0UnVuQXRMb2NhbCBcdTY2MkZcdTU0MjZcdTdCNDlcdTRFOEVcdTRFM0JcdTRFQkFcdTg5ODFcdTZDNDJcdTc2ODRcdTY1RjZcdTk1RjRcdUZGMUJcdTRFMERcdTRFMDBcdTgxRjRcdTVDMzFcdTUzRDZcdTZEODhcdTU0MEVcdTkxQ0RcdTVFRkFcdTMwMDInLFxyXG4gICAgJy0gXHU1RjUzXHUzMDBDXHU4OUU2XHU1M0QxXHU2NzY1XHU2RTkwXHUzMDBEXHU2NjNFXHU3OTNBXHU2N0QwXHU0RTJBXHU4QkEyXHU5NjA1XHU4OEFCXHU1NDdEXHU0RTJEXHU2NUY2XHVGRjBDXHU1RkM1XHU5ODdCXHU2MjY3XHU4ODRDXHU1QjgzXHU3Njg0XHU4OUU2XHU1M0QxXHU1MkE4XHU0RjVDXHUzMDAyJyxcclxuICAgICctIFx1NURFNVx1NTE3N1x1OEZENFx1NTZERSB0cmlnZ2VyQWN0aW9uIFx1NjVGNlx1RkYwQ1x1NjMwOVx1NUI4M1x1N0VFN1x1N0VFRFx1NjNBOFx1OEZEQlx1RkYwQ1x1NzZGNFx1NTIzMFx1Nzg2RVx1NUI5RVx1NEUwRFx1OTcwMFx1ODk4MVx1NTE4RFx1OEMwM1x1NzUyOFx1NURFNVx1NTE3N1x1MzAwMicsXHJcbiAgICAnLSBcdTRFRkJcdTUyQTFcdTcyQjZcdTYwMDFcdTU0MkJcdTRFNDlcdUZGMUFuZWVkc19pbmZvIFx1N0YzQVx1NEZFMVx1NjA2Rlx1MzAwMXJ1bm5pbmcgXHU2M0E4XHU4RkRCXHU0RTJEXHUzMDAxZG9uZSBcdTVCOENcdTYyMTBcdTMwMDFzdG9wcGVkIFx1NTA1Q1x1NkI2Mlx1MzAwMlx1NEVGQlx1NTJBMVx1NjcwOVx1NjVCMFx1OEZEQlx1NUM1NVx1NUMzMVx1NTNDQVx1NjVGNlx1NjZGNFx1NjVCMCBhYnN0cmFjdFx1MzAwMicsXHJcbiAgICAnLSBcdTRFRkJcdTUyQTFcdThCQkVcdTYyMTAgZG9uZSAvIHN0b3BwZWQgXHU2NUY2XHVGRjBDXHU3Q0ZCXHU3RURGXHU0RjFBXHU4MUVBXHU1MkE4XHU2MjhBXHU1QjgzXHU1MTczXHU4MDU0XHU3Njg0XHU4QkEyXHU5NjA1XHU1NDhDXHU1QjlBXHU2NUY2XHU3RjZFXHU0RTNBIGVuZGVkXHVGRjFCXHU1REU1XHU1MTc3XHU0RjFBXHU1NkRFXHU2NjNFIGNsb3NlZCBcdTUyMTdcdTg4NjhcdUZGMENcdTRFMERcdTc1MjhcdTUxOERcdTYyNEJcdTUyQThcdTUzRDZcdTZEODhcdTMwMDInLFxyXG4gICAgJy0gXHU0RTBEXHU4OTgxXHU3RUQ5XHU1REYyXHU3RUQzXHU2NzVGXHU3Njg0XHU0RUZCXHU1MkExXHU1MjFCXHU1RUZBXHU4QkEyXHU5NjA1IC8gXHU1QjlBXHU2NUY2XHVGRjA4XHU0RjFBXHU4OEFCXHU2MkQyXHU3RUREXHVGRjA5XHVGRjFCXHU4OTgxXHU2M0E1XHU3NzQwXHU1MDVBXHU1QzMxXHU1MTQ4XHU2MjhBXHU0RUZCXHU1MkExXHU2NTM5XHU1NkRFIHJ1bm5pbmdcdUZGMENcdTRFNEJcdTUyNERcdTUxNzNcdTk1RURcdTc2ODRcdThCQTJcdTk2MDUgLyBcdTVCOUFcdTY1RjZcdTRFMERcdTRGMUFcdTgxRUFcdTUyQThcdTYwNjJcdTU5MERcdUZGMENcdTk3MDBcdTg5ODFcdTkxQ0RcdTY1QjBcdTUyMUJcdTVFRkFcdTMwMDInLFxyXG4gICAgJy0gXHU2NjZFXHU5MDFBXHU2RDg4XHU2MDZGXHU5NzAwXHU4OTgxXHU1NkRFXHU1RTk0XHU2NUY2XHU2MjREXHU4QzAzXHU3NTI4IHNlbmRNZXNzYWdlXHVGRjFCXHU3RkE0XHU5MUNDXHU2Q0ExIEAgXHU0RjYwXHU3Njg0XHU5NUYyXHU4MDRBXHU0RTBEXHU4OTgxXHU2M0QyXHU4QkREXHUzMDAyJyxcclxuICAgICctIFx1NjcwMFx1NTQwRVx1NEUwMFx1OEY2RVx1NTk4Mlx1Njc5Q1x1NEY2MFx1NjcwOVx1OEJERFx1ODk4MVx1OEJGNFx1RkYwQ1x1NEUxNFx1NUY1M1x1NTI0RFx1NjYyRlx1NEUzQlx1NEVCQVx1NzlDMVx1ODA0QVx1RkYwQ1x1NTNFRlx1NEVFNVx1NzZGNFx1NjNBNVx1OEY5M1x1NTFGQVx1NjU4N1x1NUI1N1x1RkYwOFx1NEYxQVx1NTNEMVx1N0VEOVx1NEUzQlx1NEVCQVx1RkYwOVx1RkYxQlx1NTE3Nlx1NEVENlx1NTczQVx1NjY2Rlx1OEJGN1x1NzUyOCBzZW5kTWVzc2FnZVx1MzAwMicsXHJcbiAgICAnLSBcdTVERjJcdTdFQ0ZcdTc1MjggYXNrIC8gc2VuZE1lc3NhZ2UgXHU1M0QxXHU3RUQ5XHU1NDBDXHU0RTAwXHU0RTJBXHU0RjFBXHU4QkREXHU3Njg0XHU1MTg1XHU1QkI5XHVGRjBDXHU0RTBEXHU4OTgxXHU1NzI4XHU2NzAwXHU1NDBFXHU0RTAwXHU4RjZFXHU1MThEXHU1OTBEXHU4RkYwXHU0RTAwXHU5MDREXHVGRjFCXHU2Q0ExXHU2NzA5XHU2NUIwXHU0RkUxXHU2MDZGXHU1QzMxXHU4RjkzXHU1MUZBXHU3QTdBXHU2NTg3XHU1QjU3XHUzMDAyJyxcclxuICAgICctIFx1NEUwRFx1ODk4MVx1OEY5M1x1NTFGQVx1NEUwRVx1NURFNVx1NTE3N1x1NjVFMFx1NTE3M1x1NzY4NFx1ODlFM1x1OTFDQVx1NjAyN1x1OTU3Rlx1NjU4N1x1MzAwMicsXHJcbiAgXS5qb2luKCdcXG4nKVxyXG59XHJcblxyXG4vKipcclxuICogXHU2MkZDXHU1MUZBXHU2NzJDXHU4RjZFXHU3Njg0XHU3NTI4XHU2MjM3XHU2RDg4XHU2MDZGXHVGRjA4XHU3M0IwXHU1NzNBXHU1RkVCXHU3MTY3XHVGRjA5XHUzMDAyXHJcbiAqIEBwYXJhbSBpbnB1dCBwcm92aWRlciAvIHN0b3JlIC8gXHU1NTI0XHU5MTkyXHU2NzY1XHU2RTkwIC8gXHU1RjUzXHU1MjREXHU2NUY2XHU5NUY0XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NEUwMFx1NkJCNVx1NTNFRlx1OEJGQlx1NzY4NFx1NzNCMFx1NTczQVx1NjNDRlx1OEZGMFx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIGJ1aWxkVXNlclByb21wdChpbnB1dDoge1xyXG4gIHByb3ZpZGVyOiBDaGF0UHJvdmlkZXJcclxuICBzdG9yZTogRW50aXR5U3RvcmVcclxuICB3YWtlOiBXYWtlQ2F1c2VcclxuICBub3c6IG51bWJlclxyXG59KTogc3RyaW5nIHtcclxuICBjb25zdCB7IHByb3ZpZGVyLCBzdG9yZSwgd2FrZSwgbm93IH0gPSBpbnB1dFxyXG4gIC8vIFx1NUI5QVx1NjVGNlx1NTUyNFx1OTE5Mlx1NkNBMVx1NjcwOVx1MzAwQ1x1NjcyQ1x1Njc2MVx1NkQ4OFx1NjA2Rlx1MzAwRFx1RkYwQ1x1NTE3Nlx1NEY1OVx1NTUyNFx1OTE5Mlx1OTBGRFx1NUUyNlx1NkQ4OFx1NjA2RlxyXG4gIGNvbnN0IHJlYyA9IHdha2Uua2luZCA9PT0gJ3NjaGVkdWxlcicgPyBudWxsIDogd2FrZS5yZWNcclxuICBjb25zdCBjb250YWN0cyA9IHByb3ZpZGVyLmxpc3RDb250YWN0cygpXHJcbiAgY29uc3QgbGluZXM6IHN0cmluZ1tdID0gW11cclxuXHJcbiAgbGluZXMucHVzaCgnIyBcdTczQjBcdTU3MjgnLCBmbXRUaW1lKG5vdyksICcnKVxyXG4gIGxpbmVzLnB1c2goJyMgXHU4RUFCXHU0RUZEJywgYFx1NEY2MFx1NjYyRiBRUSBcdTUyQTlcdTYyNEIgTHVtYVx1RkYwOFFRICR7cHJvdmlkZXIuc2VsZlVpbn1cdUZGMDlcdTMwMDJcdTRFM0JcdTRFQkEgUVEgJHtwcm92aWRlci5vd25lclVpbn1cdTMwMDJgLCAnJylcclxuXHJcbiAgbGluZXMucHVzaCgnIyBcdTRGMUFcdThCRERcdTUyMTdcdTg4NjgnKVxyXG4gIGZvciAoY29uc3QgY29udGFjdCBvZiBjb250YWN0cykge1xyXG4gICAgY29uc3QgcGFydHMgPSBbY29udGFjdC5jaGF0SWQsIGNvbnRhY3Qua2luZCA9PT0gJ2dyb3VwJyA/ICdcdTdGQTRcdTgwNEEnIDogJ1x1NzlDMVx1ODA0QSddXHJcbiAgICBpZiAoY29udGFjdC5tZW1iZXJDb3VudCAhPT0gbnVsbCkgcGFydHMucHVzaChgJHtjb250YWN0Lm1lbWJlckNvdW50fSBcdTRFQkFgKVxyXG4gICAgaWYgKGNvbnRhY3Qub3duZXJJbikgcGFydHMucHVzaChjb250YWN0LmtpbmQgPT09ICdncm91cCcgPyAnXHU0RTNCXHU0RUJBXHU1NzI4XHU3RkE0JyA6ICdcdTRFM0JcdTRFQkEnKVxyXG4gICAgbGluZXMucHVzaChgLSAke3BhcnRzLmpvaW4oJyBcdTAwQjcgJyl9XHVGRjFBJHtjb250YWN0Lm5hbWV9YClcclxuICB9XHJcbiAgbGluZXMucHVzaCgnJylcclxuXHJcbiAgbGluZXMucHVzaCgnIyBcdTY3MDBcdThGRDFcdTZEODhcdTYwNkYnKVxyXG4gIGxldCByZW5kZXJlZENoYXRzID0gMFxyXG4gIGZvciAoY29uc3QgY29udGFjdCBvZiBjb250YWN0cykge1xyXG4gICAgY29uc3QgcmVjb3JkcyA9IHByb3ZpZGVyLnJlYWRNZXNzYWdlcyhjb250YWN0LmNoYXRJZCwgTUVTU0FHRVNfUEVSX0NIQVQpXHJcbiAgICBpZiAocmVjb3Jkcy5sZW5ndGggPT09IDApIGNvbnRpbnVlXHJcbiAgICByZW5kZXJlZENoYXRzKytcclxuICAgIGxpbmVzLnB1c2goYCMjICR7Y29udGFjdC5jaGF0SWR9ICR7Y29udGFjdC5uYW1lfWApXHJcbiAgICBmb3IgKGNvbnN0IHJlY29yZCBvZiByZWNvcmRzKSB7XHJcbiAgICAgIGNvbnN0IGZsYWdzID0gW3JlY29yZC5hdEJvdCA/ICdAXHU2MjExJyA6ICcnLCByZWNvcmQucmVjYWxsZWQgPyAnXHU1REYyXHU2NEE0XHU1NkRFJyA6ICcnXS5maWx0ZXIoQm9vbGVhbilcclxuICAgICAgY29uc3Qgc3VmZml4ID0gZmxhZ3MubGVuZ3RoID4gMCA/IGBcdUZGMDgke2ZsYWdzLmpvaW4oJ1x1RkYwQycpfVx1RkYwOWAgOiAnJ1xyXG4gICAgICBsaW5lcy5wdXNoKGBbJHtmbXRUaW1lKHJlY29yZC5hdCl9XSAke3JlY29yZC5uaWNrfSgke3JlY29yZC51aWR9KTogJHtyZWNvcmQudGV4dH0ke3N1ZmZpeH1gKVxyXG4gICAgfVxyXG4gIH1cclxuICBpZiAocmVuZGVyZWRDaGF0cyA9PT0gMCkgbGluZXMucHVzaCgnXHVGRjA4XHU2NjgyXHU2NUUwXHU2RDg4XHU2MDZGXHVGRjA5JylcclxuICBsaW5lcy5wdXNoKCcnKVxyXG5cclxuICBsaW5lcy5wdXNoKCcjIFx1NEVGQlx1NTJBMScpXHJcbiAgY29uc3Qgam9icyA9IHN0b3JlLmpvYnMoKVxyXG4gIGlmIChqb2JzLmxlbmd0aCA9PT0gMCkgbGluZXMucHVzaCgnXHVGRjA4XHU2NjgyXHU2NUUwXHU0RUZCXHU1MkExXHVGRjA5JylcclxuICBmb3IgKGNvbnN0IGpvYiBvZiBqb2JzKSB7XHJcbiAgICBsaW5lcy5wdXNoKGAtICR7am9iLmlkfSBbJHtqb2Iuc3RhdGV9XSAke2pvYi5uYW1lfWApXHJcbiAgICBpZiAoam9iLmRlc2NyaXB0aW9uKSBsaW5lcy5wdXNoKGAgIFx1NjNDRlx1OEZGMFx1RkYxQSR7b25lTGluZShqb2IuZGVzY3JpcHRpb24pfWApXHJcbiAgICBpZiAoam9iLmFic3RyYWN0KSBsaW5lcy5wdXNoKGAgIFx1OEZEQlx1NUM1NVx1RkYxQSR7b25lTGluZShqb2IuYWJzdHJhY3QpfWApXHJcbiAgICBsaW5lcy5wdXNoKGAgIFx1NURGMlx1NjI2N1x1ODg0Q1x1NURFNVx1NTE3N1x1RkYxQSR7am9iLnRvb2xFeGVjdXRpb25SZXN1bHRzLmxlbmd0aH0gXHU2QjIxYClcclxuICB9XHJcbiAgbGluZXMucHVzaCgnJylcclxuXHJcbiAgbGluZXMucHVzaCgnIyBcdThCQTJcdTk2MDUnKVxyXG4gIGNvbnN0IHN1YnNjcmlwdGlvbnMgPSBzdG9yZS5zdWJzY3JpcHRpb25zKClcclxuICBpZiAoc3Vic2NyaXB0aW9ucy5sZW5ndGggPT09IDApIGxpbmVzLnB1c2goJ1x1RkYwOFx1NjY4Mlx1NjVFMFx1OEJBMlx1OTYwNVx1RkYwOScpXHJcbiAgZm9yIChjb25zdCBzdWJzY3JpcHRpb24gb2Ygc3Vic2NyaXB0aW9ucykge1xyXG4gICAgbGluZXMucHVzaChgLSAke3N1YnNjcmlwdGlvbi5pZH0gWyR7c3Vic2NyaXB0aW9uLnN0YXR1c31dICR7c3Vic2NyaXB0aW9uLnRpdGxlfWApXHJcbiAgICBsaW5lcy5wdXNoKGAgIFx1NzZEMVx1NTQyQ1x1RkYxQSR7c3Vic2NyaXB0aW9uLnNjb3BlLm1hcChzY29wZVRleHQpLmpvaW4oJ1x1MzAwMScpfWApXHJcbiAgICBsaW5lcy5wdXNoKGAgIFx1ODlFNlx1NTNEMVx1RkYxQSR7dHJpZ2dlclRleHQoc3Vic2NyaXB0aW9uKX1gKVxyXG4gICAgbGluZXMucHVzaChgICBcdTUyQThcdTRGNUNcdUZGMUEke3N1YnNjcmlwdGlvbi50cmlnZ2VyQWN0aW9ufVx1RkYwOFx1NURGMlx1ODlFNlx1NTNEMSAke3N1YnNjcmlwdGlvbi50cmlnZ2VyZWRDb3VudH0gXHU2QjIxXHVGRjBDJHtzdWJzY3JpcHRpb24ub25jZSA/ICdcdTRFMDBcdTZCMjFcdTYwMjcnIDogJ1x1OTU3Rlx1NjcxRid9XHVGRjA5YClcclxuICB9XHJcbiAgbGluZXMucHVzaCgnJylcclxuXHJcbiAgbGluZXMucHVzaCgnIyBcdTVCOUFcdTY1RjYnKVxyXG4gIGNvbnN0IHNjaGVkdWxlcnMgPSBzdG9yZS5zY2hlZHVsZXJzKClcclxuICBpZiAoc2NoZWR1bGVycy5sZW5ndGggPT09IDApIGxpbmVzLnB1c2goJ1x1RkYwOFx1NjY4Mlx1NjVFMFx1NUI5QVx1NjVGNlx1RkYwOScpXHJcbiAgZm9yIChjb25zdCBzY2hlZHVsZXIgb2Ygc2NoZWR1bGVycykge1xyXG4gICAgbGluZXMucHVzaChgLSAke3NjaGVkdWxlci5pZH0gWyR7c2NoZWR1bGVyLnN0YXR1c31dICR7c2NoZWR1bGVyLnRpdGxlfWApXHJcbiAgICBpZiAoc2NoZWR1bGVyLnRyaWdnZXIudHlwZSA9PT0gJ29uY2UnKSB7XHJcbiAgICAgIGxpbmVzLnB1c2goYCAgXHU4OUU2XHU1M0QxXHVGRjFBXHU0RTAwXHU2QjIxXHU2MDI3ICR7Zm9ybWF0Wm9uZWQoc2NoZWR1bGVyLnRyaWdnZXIuYXQsIERFRkFVTFRfVElNRVpPTkUpfWApXHJcbiAgICB9IGVsc2Uge1xyXG4gICAgICBsaW5lcy5wdXNoKGAgIFx1ODlFNlx1NTNEMVx1RkYxQWNyb24gJHtzY2hlZHVsZXIudHJpZ2dlci5leHByZXNzaW9ufVx1RkYwOCR7c2NoZWR1bGVyLnRyaWdnZXIudGltZXpvbmV9XHVGRjA5YClcclxuICAgIH1cclxuICAgIGlmIChzY2hlZHVsZXIubmV4dFJ1bkF0ICE9PSBudWxsKSB7XHJcbiAgICAgIGNvbnN0IHRpbWV6b25lID0gc2NoZWR1bGVyLnRyaWdnZXIudHlwZSA9PT0gJ2Nyb24nID8gc2NoZWR1bGVyLnRyaWdnZXIudGltZXpvbmUgOiBERUZBVUxUX1RJTUVaT05FXHJcbiAgICAgIGxpbmVzLnB1c2goYCAgXHU0RTBCXHU2QjIxXHVGRjFBJHtmb3JtYXRab25lZChzY2hlZHVsZXIubmV4dFJ1bkF0LCB0aW1lem9uZSl9YClcclxuICAgIH1cclxuICAgIGxpbmVzLnB1c2goYCAgXHU1MkE4XHU0RjVDXHVGRjFBJHtzY2hlZHVsZXIudHJpZ2dlckFjdGlvbn1cdUZGMDhcdTVERjJcdTg5RTZcdTUzRDEgJHtzY2hlZHVsZXIucnVuQ291bnR9IFx1NkIyMVx1RkYwOWApXHJcbiAgfVxyXG4gIGxpbmVzLnB1c2goJycpXHJcblxyXG4gIGlmIChyZWMpIHtcclxuICAgIGxpbmVzLnB1c2goJyMgXHU2NzJDXHU2NzYxXHU2RDg4XHU2MDZGJylcclxuICAgIGNvbnN0IHNlbmRlck5hbWUgPSByZWMudWlkID09PSBwcm92aWRlci5vd25lclVpbiA/ICdcdTRFM0JcdTRFQkEnIDogcmVjLm5pY2tcclxuICAgIGxpbmVzLnB1c2goYFx1NEYxQVx1OEJERFx1RkYxQSR7cmVjLmNoYXRJZH1cdUZGMDgke3JlYy5raW5kID09PSAnZ3JvdXAnID8gJ1x1N0ZBNFx1ODA0QScgOiAnXHU3OUMxXHU4MDRBJ31cdUZGMDlgKVxyXG4gICAgbGluZXMucHVzaChgXHU1M0QxXHU5MDAxXHU4MDA1XHVGRjFBJHtzZW5kZXJOYW1lfVx1RkYwOCR7cmVjLnVpZH1cdUZGMDlgKVxyXG4gICAgbGluZXMucHVzaChgXHU1MTg1XHU1QkI5XHVGRjFBJHtyZWMudGV4dH1gKVxyXG4gICAgbGluZXMucHVzaChgXHU2RDg4XHU2MDZGIGlkXHVGRjFBJHtyZWMubWlkfWApXHJcbiAgICBpZiAocmVjLnJlcGx5VG8pIGxpbmVzLnB1c2goYFx1NTZERVx1NTkwRFx1NzY4NFx1NkQ4OFx1NjA2RiBpZFx1RkYxQSR7cmVjLnJlcGx5VG99YClcclxuICAgIGxpbmVzLnB1c2goYEBcdTYyMTFcdUZGMUEke3JlYy5hdEJvdCA/ICdcdTY2MkYnIDogJ1x1NTQyNid9YClcclxuICAgIGxpbmVzLnB1c2goJycpXHJcbiAgfVxyXG5cclxuICBsaW5lcy5wdXNoKCcjIFx1ODlFNlx1NTNEMVx1Njc2NVx1NkU5MCcpXHJcbiAgaWYgKHdha2Uua2luZCA9PT0gJ21hc3RlcicpIHtcclxuICAgIGxpbmVzLnB1c2goJ1x1NEUzQlx1NEVCQVx1NzlDMVx1ODA0QVx1NkQ4OFx1NjA2Rlx1RkYwOFx1NUZDNVx1NUI5QVx1NTUyNFx1OTE5Mlx1RkYwOVx1MzAwMicpXHJcbiAgICBpZiAod2FrZS5zdWJzY3JpcHRpb25JZHMubGVuZ3RoID4gMCkge1xyXG4gICAgICBsaW5lcy5wdXNoKGBcdTUzRTZcdTU5MTZcdUZGMENcdThCQTJcdTk2MDUgJHt3YWtlLnN1YnNjcmlwdGlvbklkcy5qb2luKCdcdTMwMDEnKX0gXHU4NDNEXHU1NzI4XHU4RkQ5XHU2NzYxXHU2RDg4XHU2MDZGXHU0RTBBXHVGRjFBXHU1OTgyXHU2NzlDXHU1QjgzXHU2RUUxXHU4REIzXHU2NzYxXHU0RUY2XHVGRjBDXHU4QzAzXHU3NTI4IHRyaWdnZXJTdWJzY3JpcHRpb24gXHU1RTc2XHU2MzA5XHU1MTc2IHRyaWdnZXJBY3Rpb24gXHU3RUU3XHU3RUVEXHUzMDAyYClcclxuICAgIH1cclxuICB9IGVsc2UgaWYgKHdha2Uua2luZCA9PT0gJ2p1ZGdlJykge1xyXG4gICAgbGluZXMucHVzaChgXHU1QjU4XHU1NzI4XHU1Rjg1XHU1MjI0XHU1QjlBXHU3Njg0XHU4QkEyXHU5NjA1XHVGRjFBJHt3YWtlLnN1YnNjcmlwdGlvbklkcy5qb2luKCdcdTMwMDEnKX1cdTMwMDJgKVxyXG4gICAgbGluZXMucHVzaCgnXHU1OTgyXHU2NzlDXHU2NzJDXHU2NzYxXHU2RDg4XHU2MDZGXHU2RUUxXHU4REIzXHU1MTc2XHU0RTJEXHU2N0QwXHU0RTJBXHU4QkEyXHU5NjA1XHU3Njg0XHU2NzYxXHU0RUY2XHVGRjBDXHU4QzAzXHU3NTI4IHRyaWdnZXJTdWJzY3JpcHRpb24gXHU1RTc2XHU2MzA5XHU1MTc2IHRyaWdnZXJBY3Rpb24gXHU3RUU3XHU3RUVEXHVGRjFCXHU1NDI2XHU1MjE5XHU0RTBEXHU4OTgxXHU4QzAzXHU3NTI4XHU0RUZCXHU0RjU1XHU1REU1XHU1MTc3XHUzMDAyJylcclxuICB9IGVsc2UgaWYgKHdha2Uua2luZCA9PT0gJ3NjaGVkdWxlcicpIHtcclxuICAgIGxpbmVzLnB1c2goYFx1NUI5QVx1NjVGNiAke3dha2Uuc2NoZWR1bGVySWR9IFx1NTIzMFx1NzBCOVx1MzAwMmApXHJcbiAgICBsaW5lcy5wdXNoKGBcdTg5RTZcdTUzRDFcdTUyQThcdTRGNUNcdUZGMUEke3dha2UudHJpZ2dlckFjdGlvbn1gKVxyXG4gICAgaWYgKHdha2Uuam9iSWQpIGxpbmVzLnB1c2goYFx1NTE3M1x1ODA1NFx1NEVGQlx1NTJBMVx1RkYxQSR7d2FrZS5qb2JJZH1gKVxyXG4gICAgbGluZXMucHVzaCgnXHU4QkY3XHU2MjY3XHU4ODRDXHU4OUU2XHU1M0QxXHU1MkE4XHU0RjVDXHUzMDAyJylcclxuICB9IGVsc2Uge1xyXG4gICAgbGluZXMucHVzaChgXHU4QkEyXHU5NjA1ICR7d2FrZS5zdWJzY3JpcHRpb25JZH0gXHU4OEFCXHU1NDdEXHU0RTJEXHUzMDAyYClcclxuICAgIGxpbmVzLnB1c2goYFx1ODlFNlx1NTNEMVx1NTJBOFx1NEY1Q1x1RkYxQSR7d2FrZS50cmlnZ2VyQWN0aW9ufWApXHJcbiAgICBpZiAod2FrZS5qb2JJZCkgbGluZXMucHVzaChgXHU1MTczXHU4MDU0XHU0RUZCXHU1MkExXHVGRjFBJHt3YWtlLmpvYklkfWApXHJcbiAgICBsaW5lcy5wdXNoKCdcdThCRjdcdTYyNjdcdTg4NENcdTg5RTZcdTUzRDFcdTUyQThcdTRGNUNcdTMwMDInKVxyXG4gIH1cclxuXHJcbiAgcmV0dXJuIGxpbmVzLmpvaW4oJ1xcbicpXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTY4M0NcdTVGMEZcdTUzMTZcdTY3MkNcdTU3MzBcdTY1RjZcdTk1RjRcdUZGMUFcdTc3RURcdTY4M0NcdTVGMEZcdTc1MjhcdTRFOEVcdTZEODhcdTYwNkZcdTg4NENcdUZGMENcdTk1N0ZcdTY4M0NcdTVGMEZcdTc1MjhcdTRFOEVcdTMwMENcdTczQjBcdTU3MjhcdTMwMERcdTMwMDJcclxuICogQHBhcmFtIHRzIFx1NkJFQlx1NzlEMlx1NjVGNlx1OTVGNFx1NjIzM1x1MzAwMlxyXG4gKiBAcmV0dXJucyB5eXl5LU1NLWRkIEhIOm1tXHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiBmbXRUaW1lKHRzOiBudW1iZXIpOiBzdHJpbmcge1xyXG4gIGNvbnN0IGRhdGUgPSBuZXcgRGF0ZSh0cylcclxuICByZXR1cm4gYCR7ZGF0ZS5nZXRGdWxsWWVhcigpfS0ke3BhZChkYXRlLmdldE1vbnRoKCkgKyAxKX0tJHtwYWQoZGF0ZS5nZXREYXRlKCkpfSAke3BhZChkYXRlLmdldEhvdXJzKCkpfToke3BhZChkYXRlLmdldE1pbnV0ZXMoKSl9YFxyXG59XHJcblxyXG4vKipcclxuICogXHU4ODY1XHU0RTI0XHU0RjREXHUzMDAyXHJcbiAqIEBwYXJhbSB2YWx1ZSBcdTY1NzBcdTVCNTdcdTMwMDJcclxuICogQHJldHVybnMgXHU0RTI0XHU0RjREXHU1QjU3XHU3QjI2XHU0RTMyXHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiBwYWQodmFsdWU6IG51bWJlcik6IHN0cmluZyB7XHJcbiAgcmV0dXJuIFN0cmluZyh2YWx1ZSkucGFkU3RhcnQoMiwgJzAnKVxyXG59XHJcblxyXG4vKipcclxuICogXHU2MjhBXHU1OTFBXHU4ODRDXHU2NTg3XHU2NzJDXHU1MzhCXHU2MjEwXHU0RTAwXHU4ODRDXHVGRjA4XHU0RUZCXHU1MkExXHU2M0NGXHU4RkYwIC8gXHU2NDU4XHU4OTgxXHU1M0VGXHU4MEZEXHU1RTI2XHU2MzYyXHU4ODRDXHVGRjA5XHUzMDAyXHJcbiAqIEBwYXJhbSB0ZXh0IFx1NTM5Rlx1NTlDQlx1NjU4N1x1NjcyQ1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTUzNTVcdTg4NENcdTY1ODdcdTY3MkNcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIG9uZUxpbmUodGV4dDogc3RyaW5nKTogc3RyaW5nIHtcclxuICByZXR1cm4gdGV4dC5yZXBsYWNlKC9cXHMrL2csICcgJykudHJpbSgpXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTZFMzJcdTY3RDNcdTc2RDFcdTU0MkNcdTgzMDNcdTU2RjRcdTMwMDJcclxuICogQHBhcmFtIHNjb3BlIFx1NzZEMVx1NTQyQ1x1ODMwM1x1NTZGNFx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTRFMDBcdTg4NENcdThCRjRcdTY2MEVcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIHNjb3BlVGV4dChzY29wZTogU3Vic2NyaXB0aW9uWydzY29wZSddW251bWJlcl0pOiBzdHJpbmcge1xyXG4gIGlmIChzY29wZS5zZW5kZXJzID09PSBudWxsKSByZXR1cm4gc2NvcGUuY2hhdElkXHJcbiAgaWYgKHNjb3BlLnNlbmRlcnMubGVuZ3RoID09PSAwKSByZXR1cm4gYCR7c2NvcGUuY2hhdElkfVx1RkYwOFx1NEVGQlx1NjEwRlx1NEVCQVx1RkYwOWBcclxuICByZXR1cm4gYCR7c2NvcGUuY2hhdElkfVx1RkYwOFx1NEVDNSAke3Njb3BlLnNlbmRlcnMuam9pbignXHUzMDAxJyl9XHVGRjA5YFxyXG59XHJcblxyXG4vKipcclxuICogXHU2RTMyXHU2N0QzXHU4QkEyXHU5NjA1XHU4OUU2XHU1M0QxXHU2NzYxXHU0RUY2XHUzMDAyXHJcbiAqIEBwYXJhbSBzdWJzY3JpcHRpb24gXHU4QkEyXHU5NjA1XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NEUwMFx1ODg0Q1x1OEJGNFx1NjYwRVx1MzAwMlxyXG4gKi9cclxuZnVuY3Rpb24gdHJpZ2dlclRleHQoc3Vic2NyaXB0aW9uOiBTdWJzY3JpcHRpb24pOiBzdHJpbmcge1xyXG4gIGNvbnN0IHRyaWdnZXIgPSBzdWJzY3JpcHRpb24udHJpZ2dlclxyXG4gIGlmICh0cmlnZ2VyLnR5cGUgPT09ICdrZXl3b3JkJykge1xyXG4gICAgcmV0dXJuIHRyaWdnZXIua2V5d29yZHMubGVuZ3RoID09PSAwID8gJ2tleXdvcmRcdUZGMUFcdTRFRkJcdTYxMEZcdTZEODhcdTYwNkYnIDogYGtleXdvcmRcdUZGMUEke3RyaWdnZXIua2V5d29yZHMuam9pbignXHUzMDAxJyl9YFxyXG4gIH1cclxuICBpZiAodHJpZ2dlci50eXBlID09PSAnc2VtYW50aWMnKSByZXR1cm4gYHNlbWFudGljXHVGRjFBJHt0cmlnZ2VyLmluc3RydWN0aW9ufWBcclxuICByZXR1cm4gYHJlcGx5KG1pZD0ke3RyaWdnZXIubWlkfSlcdUZGMUEke3RyaWdnZXIuaW5zdHJ1Y3Rpb259YFxyXG59XHJcbiIsICIvLyBMdW1hIFx1MDBCNyBhZ2VudC1sb29wIFx1NzY4NFx1NjI2N1x1ODg0Q1x1NUZBQVx1NzNBRlx1MzAwMlxuLy9cbi8vIFx1NEUwMFx1NkIyMVx1NTUyNFx1OTE5MiA9IFx1NEUwMFx1NkJCNVx1NTkxQVx1OEY2RVx1NUJGOVx1OEJERFx1RkYxQVx1NkEyMVx1NTc4Qlx1NTNFRlx1NEVFNVx1OEZERVx1N0VFRFx1OEMwM1x1NzUyOFx1NURFNVx1NTE3N1x1RkYwQ1x1NkJDRlx1OEY2RVx1OTBGRFx1NjI4QVx1NURFNVx1NTE3N1x1N0VEM1x1Njc5Q1x1NTZERVx1NzA0Q1x1N0VEOVx1NkEyMVx1NTc4Qlx1RkYwQ1xuLy8gXHU3NkY0XHU1MjMwXHU2QTIxXHU1NzhCXHU0RTBEXHU1MThEXHU4QzAzXHU3NTI4XHU1REU1XHU1MTc3XHVGRjA4XHU2MjE2XHU4RkJFXHU1MjMwXHU2NzAwXHU1OTI3XHU4RjZFXHU2NTcwXHVGRjA5XHUzMDAyXG4vLyBcdTVERTVcdTUxNzdcdTYyNjdcdTg4NENcdTYyMTBcdTUyOUZcdTY1RjZcdUZGMENcdTdFRDNcdTY3OUNcdTRGMUFcdThCQjBcdThGREJcdTUxNzNcdTgwNTQgSm9iIFx1NzY4NCB0b29sRXhlY3V0aW9uUmVzdWx0cyBcdThEMjZcdTY3MkNcdUZGMENcdTRGOUJcdTRFMEJcdTRFMDBcdThGNkUvXHU0RTBCXHU2QjIxXHU1NTI0XHU5MTkyXHU1OTBEXHU3NkQ4XHUzMDAyXG5cbmltcG9ydCB0eXBlIHsgQWdlbnRDb250ZW50QmxvY2ssIEFnZW50TWVzc2FnZSwgTGxtQ2xpZW50IH0gZnJvbSAnLi9sbG0uanMnXG5pbXBvcnQgdHlwZSB7IENoYXRQcm92aWRlciB9IGZyb20gJy4vcG9ydHMuanMnXG5pbXBvcnQgdHlwZSB7IEVudGl0eVN0b3JlIH0gZnJvbSAnLi9zdG9yZS5qcydcbmltcG9ydCB7IFRPT0xfU0NIRU1BUywgcnVuVG9vbCB9IGZyb20gJy4vdG9vbHMuanMnXG5pbXBvcnQgdHlwZSB7IEFnZW50RXZlbnRLaW5kLCBXYWtlQ2F1c2UgfSBmcm9tICcuL3R5cGVzLmpzJ1xuaW1wb3J0IHsgYnVpbGRTeXN0ZW1Qcm9tcHQsIGJ1aWxkVXNlclByb21wdCB9IGZyb20gJy4vcHJvbXB0LmpzJ1xuXG4vKiogXHU2MjY3XHU4ODRDXHU1RkFBXHU3M0FGXHU0RjlEXHU4RDU2XHUzMDAyICovXG5leHBvcnQgaW50ZXJmYWNlIExvb3BPcHRpb25zIHtcbiAgLyoqIFFRIFx1NjJCRFx1OEM2MVx1RkYwOFx1NTNEMVx1NkQ4OFx1NjA2RiAvIFx1OEJGQlx1NTM4Nlx1NTNGMlx1RkYwOVx1MzAwMiAqL1xuICBwcm92aWRlcjogQ2hhdFByb3ZpZGVyXG4gIC8qKiBcdTVCOUVcdTRGNTNcdTRFRDNcdTVFOTNcdUZGMDhcdTRFRkJcdTUyQTEgLyBcdThCQTJcdTk2MDUgLyBcdThEMjZcdTY3MkNcdUZGMDlcdTMwMDIgKi9cbiAgc3RvcmU6IEVudGl0eVN0b3JlXG4gIC8qKiBcdTUzRDZcdTZBMjFcdTU3OEJcdTVCQTJcdTYyMzdcdTdBRUZcdUZGMDhcdTZCQ0ZcdTZCMjFcdTczQjBcdTUzRDZcdUZGMENcdTVCQkZcdTRFM0JcdTY3MERcdTUyQTFcdTUzRUZcdTgwRkRcdTU0MEVcdTZDRThcdTUxOENcdUZGMDlcdTMwMDIgKi9cbiAgbGxtOiAoKSA9PiBMbG1DbGllbnRcbiAgLyoqIFx1NjVGNlx1OTQ5Rlx1MzAwMiAqL1xuICBub3c6ICgpID0+IG51bWJlclxuICAvKiogXHU4RkQ5XHU2QjIxXHU1NTI0XHU5MTkyXHU2NjJGXHU1NDI2XHU4RkQ4XHU2NzA5XHU2NTQ4XHVGRjA4XHU5NzYyXHU2NzdGXHU5MUNEXHU3RjZFXHU1NDBFXHU2NUU3XHU0RUZCXHU1MkExXHU0RjFBXHU0RjVDXHU1RTlGXHVGRjA5XHUzMDAyICovXG4gIGNoZWNrcG9pbnQ/OiAoKSA9PiB2b2lkXG4gIGFsaXZlOiAoKSA9PiBib29sZWFuXG4gIC8qKiBcdThCQjBcdTVGNTVcdTZEM0JcdTUyQThcdTY1RTVcdTVGRDdcdTMwMDIgKi9cbiAgbG9nKGtpbmQ6IEFnZW50RXZlbnRLaW5kLCB0ZXh0OiBzdHJpbmcpOiB2b2lkXG4gIC8qKiBcdTUzNTVcdTZCMjFcdTU1MjRcdTkxOTJcdTY3MDBcdTU5MUFcdThERDFcdTUxRTBcdThGNkVcdUZGMENcdTlFRDhcdThCQTQgNlx1MzAwMiAqL1xuICBtYXhSb3VuZHM/OiBudW1iZXJcbn1cblxuLyoqIFx1OUVEOFx1OEJBNFx1NjcwMFx1NTkyN1x1OEY2RVx1NjU3MFx1MzAwMiAqL1xuY29uc3QgREVGQVVMVF9NQVhfUk9VTkRTID0gNlxuXG4vKipcbiAqIFx1OEREMVx1NEUwMFx1NkIyMVx1NTUyNFx1OTE5Mlx1RkYxQVx1NTkxQVx1OEY2RVx1NkEyMVx1NTc4QiArIFx1NURFNVx1NTE3N1x1RkYwQ1x1NzZGNFx1NTIzMFx1NkEyMVx1NTc4Qlx1NEUwRFx1NTE4RFx1OEMwM1x1NzUyOFx1NURFNVx1NTE3N1x1MzAwMlxuICogQHBhcmFtIG9wdGlvbnMgXHU4OUMxIExvb3BPcHRpb25zXHUzMDAyXG4gKiBAcGFyYW0gd2FrZSBcdTU1MjRcdTkxOTJcdTY3NjVcdTZFOTBcdTMwMDJcbiAqIEByZXR1cm5zIFx1NUZBQVx1NzNBRlx1N0VEM1x1Njc1Rlx1NjVGNiByZXNvbHZlXHVGRjFCXHU2QTIxXHU1NzhCXHU2MjE2XHU1REU1XHU1MTc3XHU1RjAyXHU1RTM4XHU1M0VBXHU4QkIwXHU1RjU1XHU2NUU1XHU1RkQ3XHVGRjBDXHU0RTBEXHU2MjlCXHU1MUZBXHUzMDAyXG4gKi9cbmV4cG9ydCBhc3luYyBmdW5jdGlvbiBydW5XYWtlKG9wdGlvbnM6IExvb3BPcHRpb25zLCB3YWtlOiBXYWtlQ2F1c2UpOiBQcm9taXNlPHZvaWQ+IHtcbiAgY29uc3QgeyBwcm92aWRlciwgc3RvcmUsIG5vdywgbG9nIH0gPSBvcHRpb25zXG4gIGNvbnN0IG1heFJvdW5kcyA9IG9wdGlvbnMubWF4Um91bmRzID8/IERFRkFVTFRfTUFYX1JPVU5EU1xuICBjb25zdCBzeXN0ZW0gPSBidWlsZFN5c3RlbVByb21wdCgpXG4gIC8qKiBcdTVCRjlcdThCRERcdTUzODZcdTUzRjJcdUZGMUFcdTk5OTZcdTY3NjFcdTY2MkZcdTczQjBcdTU3M0FcdTVGRUJcdTcxNjdcdUZGMENcdTRFNEJcdTU0MEVcdTY2MkYgYXNzaXN0YW50IFx1NURFNVx1NTE3N1x1OEMwM1x1NzUyOFx1NEUwRSB0b29sIFx1N0VEM1x1Njc5Q1x1MzAwMiAqL1xuICBjb25zdCBtZXNzYWdlczogQWdlbnRNZXNzYWdlW10gPSBbXG4gICAgeyByb2xlOiAndXNlcicsIGNvbnRlbnQ6IFt7IHR5cGU6ICd0ZXh0JywgdGV4dDogYnVpbGRVc2VyUHJvbXB0KHsgcHJvdmlkZXIsIHN0b3JlLCB3YWtlLCBub3c6IG5vdygpIH0pIH1dIH0sXG4gIF1cbiAgLyoqIFx1NUY1M1x1NTI0RFx1NUY1Mlx1NUM1RVx1NEVGQlx1NTJBMVx1RkYxQVx1NURFNVx1NTE3N1x1NkNBMVx1NjMwN1x1NUI5QSBqb2JJZCBcdTY1RjZcdTc1MjhcdTVCODNcdThCQjBcdThEMjZcdTMwMDIgKi9cbiAgbGV0IGpvYklkID0gaW5pdGlhbEpvYklkKHN0b3JlLCB3YWtlKVxuICAvKiogXHU2NzJDXHU2QjIxXHU1NTI0XHU5MTkyXHU5MUNDXHU2NjJGXHU1NDI2XHU1REYyXHU3RUNGXHU5MDFBXHU4RkM3XHU1REU1XHU1MTc3XHU3RUQ5XHU0RTNCXHU0RUJBXHU3OUMxXHU4MDRBXHU1M0QxXHU4RkM3XHU2RDg4XHU2MDZGXHVGRjA4XHU5MDdGXHU1MTREXHU2NzAwXHU1NDBFXHU0RTAwXHU4RjZFXHU1MThEXHU1OTBEXHU4RkYwXHU0RTAwXHU5MDREXHVGRjA5XHUzMDAyICovXG4gIGxldCBzZW50VG9Pd25lciA9IGZhbHNlXG5cbiAgZm9yIChsZXQgcm91bmQgPSAxOyByb3VuZCA8PSBtYXhSb3VuZHM7IHJvdW5kICs9IDEpIHtcbiAgICBpZiAoIW9wdGlvbnMuYWxpdmUoKSkgcmV0dXJuXG4gICAgbG9nKCdyb3VuZCcsIGBcdTdCMkMgJHtyb3VuZH0gXHU4RjZFYClcblxuICAgIC8qKiBcdTY3MkNcdThGNkVcdTZBMjFcdTU3OEJcdTU2REVcdTU5MERcdTMwMDIgKi9cbiAgICBsZXQgcmVwbHlcbiAgICB0cnkge1xuICAgICAgcmVwbHkgPSBhd2FpdCBvcHRpb25zLmxsbSgpLmNoYXQoeyBzeXN0ZW0sIG1lc3NhZ2VzLCB0b29sczogVE9PTF9TQ0hFTUFTIH0pXG4gICAgfSBjYXRjaCAoZXJyb3IpIHtcbiAgICAgIGxvZygnZXJyb3InLCBgXHU2QTIxXHU1NzhCXHU4QkY3XHU2QzQyXHU1OTMxXHU4RDI1XHVGRjFBJHttZXNzYWdlT2YoZXJyb3IpfWApXG4gICAgICByZXR1cm5cbiAgICB9XG4gICAgaWYgKCFvcHRpb25zLmFsaXZlKCkpIHJldHVyblxuXG4gICAgLy8gXHU2Q0ExXHU2NzA5XHU1REU1XHU1MTc3XHU4QzAzXHU3NTI4XHVGRjFBXHU2NzJDXHU4RjZFXHU3RUQzXHU2NzVGXG4gICAgaWYgKHJlcGx5LnRvb2xDYWxscy5sZW5ndGggPT09IDApIHtcbiAgICAgIGNvbnN0IHRleHQgPSByZXBseS50ZXh0LnRyaW0oKVxuICAgICAgLy8gXHU2NzJDXHU2QjIxXHU1NTI0XHU5MTkyXHU1REYyXHU3RUNGXHU5MDFBXHU4RkM3IGFzayAvIHNlbmRNZXNzYWdlIFx1N0VEOVx1NEUzQlx1NEVCQVx1NTNEMVx1OEZDN1x1NTQwQ1x1NjgzN1x1NTE4NVx1NUJCOVx1NjVGNlx1RkYwQ1x1NEUwRFx1NTE4RFx1OTFDRFx1NTkwRFx1NTNEMVx1OTAwMVxuICAgICAgaWYgKHRleHQgIT09ICcnICYmICEod2FrZS5raW5kID09PSAnbWFzdGVyJyAmJiBzZW50VG9Pd25lcikpIGF3YWl0IGhhbmRsZUZpbmFsVGV4dCh0ZXh0LCB3YWtlLCBwcm92aWRlcilcbiAgICAgIGxvZygnc3RvcCcsICdcdTZDQTFcdTY3MDlcdTY2RjRcdTU5MUFcdTVERTVcdTUxNzdcdThDMDNcdTc1MjhcdUZGMENcdTY3MkNcdThGNkVcdTdFRDNcdTY3NUYnKVxuICAgICAgcmV0dXJuXG4gICAgfVxuXG4gICAgLy8gXHU2MjhBIGFzc2lzdGFudCBcdTc2ODRcdTY1ODdcdTY3MkMgKyBcdTVERTVcdTUxNzdcdThDMDNcdTc1MjhcdTUzOUZcdTY4MzdcdThCQjBcdThGREJcdTUzODZcdTUzRjJcdUZGMENcdTRGRERcdThCQzEgdG9vbCBcdTdFRDNcdTY3OUNcdTY3MDlcdTVCRjlcdTVFOTRcdThDMDNcdTc1MjhcbiAgICAvKiogYXNzaXN0YW50IFx1NTE4NVx1NUJCOVx1NTc1N1x1MzAwMiAqL1xuICAgIGNvbnN0IGJsb2NrczogQWdlbnRDb250ZW50QmxvY2tbXSA9IFtdXG4gICAgaWYgKHJlcGx5LnRleHQgIT09ICcnKSBibG9ja3MucHVzaCh7IHR5cGU6ICd0ZXh0JywgdGV4dDogcmVwbHkudGV4dCB9KVxuICAgIGZvciAoY29uc3QgY2FsbCBvZiByZXBseS50b29sQ2FsbHMpIHtcbiAgICAgIGJsb2Nrcy5wdXNoKHsgdHlwZTogJ3Rvb2wtY2FsbCcsIGlkOiBjYWxsLmlkLCBuYW1lOiBjYWxsLm5hbWUsIGFyZ3VtZW50czogSlNPTi5zdHJpbmdpZnkoY2FsbC5hcmdzKSB9KVxuICAgIH1cbiAgICBtZXNzYWdlcy5wdXNoKHsgcm9sZTogJ2Fzc2lzdGFudCcsIGNvbnRlbnQ6IGJsb2NrcyB9KVxuXG4gICAgLy8gXHU5MDEwXHU0RTJBXHU2MjY3XHU4ODRDXHU1REU1XHU1MTc3XG4gICAgZm9yIChjb25zdCBjYWxsIG9mIHJlcGx5LnRvb2xDYWxscykge1xuICAgICAgaWYgKCFvcHRpb25zLmFsaXZlKCkpIHJldHVyblxuICAgICAgLyoqIFx1NURFNVx1NTE3N1x1OEZENFx1NTZERVx1MzAwMiAqL1xuICAgICAgbGV0IHJldHVybnM6IFJlY29yZDxzdHJpbmcsIHVua25vd24+XG4gICAgICAvKiogXHU1REU1XHU1MTc3XHU1RjUyXHU1QzVFXHU3Njg0XHU0RUZCXHU1MkExXHUzMDAyICovXG4gICAgICBsZXQgb3duZXI6IHN0cmluZyB8IG51bGwgPSBudWxsXG4gICAgICB0cnkge1xuICAgICAgICBjb25zdCBvdXRjb21lID0gYXdhaXQgcnVuVG9vbChjYWxsLm5hbWUsIGNhbGwuYXJncywge1xuICAgICAgICAgIHByb3ZpZGVyLFxuICAgICAgICAgIHN0b3JlLFxuICAgICAgICAgIG5vdyxcbiAgICAgICAgICBqb2JJZCxcbiAgICAgICAgICAvLyBcdTVCOUFcdTY1RjZcdTU1MjRcdTkxOTJcdTZDQTFcdTY3MDlcdTY3NjVcdTZFOTBcdTRGMUFcdThCRERcdUZGMENcdTlFRDhcdThCQTRcdTc2RUVcdTY4MDdcdTU2REVcdTg0M0RcdTUyMzBcdTRFM0JcdTRFQkFcdTc5QzFcdTgwNEFcdUZGMDhcdTYzRDBcdTkxOTJcdTdDN0JcdTUyQThcdTRGNUNcdTY3MDBcdTVFMzhcdTc1MjhcdUZGMDlcbiAgICAgICAgICBjaGF0SWQ6IHdha2Uua2luZCA9PT0gJ3NjaGVkdWxlcicgPyBgcHJpdmF0ZToke3Byb3ZpZGVyLm93bmVyVWlufWAgOiB3YWtlLnJlYy5jaGF0SWQsXG4gICAgICAgIH0pXG4gICAgICAgIHJldHVybnMgPSBvdXRjb21lLnJldHVybnNcbiAgICAgICAgb3duZXIgPSBvdXRjb21lLmpvYklkXG4gICAgICB9IGNhdGNoIChlcnJvcikge1xuICAgICAgICByZXR1cm5zID0geyBvazogZmFsc2UsIGVycm9yOiBtZXNzYWdlT2YoZXJyb3IpIH1cbiAgICAgIH1cblxuICAgICAgaWYgKG93bmVyKSB7XG4gICAgICAgIGpvYklkID0gb3duZXJcbiAgICAgICAgc3RvcmUuYWRkVG9vbFJlc3VsdChvd25lciwgeyBuYW1lOiBjYWxsLm5hbWUsIHBhcmFtczogY2FsbC5hcmdzLCByZXR1cm5zLCBhdDogbm93KCkgfSlcbiAgICAgIH1cbiAgICAgIGlmICghb3B0aW9ucy5hbGl2ZSgpKSByZXR1cm5cbiAgICAgIG9wdGlvbnMuY2hlY2twb2ludD8uKClcbiAgICAgIGxvZygndG9vbCcsIGAke2NhbGwubmFtZX0ke3JldHVybnMub2sgPT09IGZhbHNlID8gJyBcdTU5MzFcdThEMjUnIDogJyd9XHVGRjFBJHtzdW1tYXJpemUoY2FsbC5hcmdzLCByZXR1cm5zKX1gKVxuICAgICAgLy8gXHU4QkIwXHU0RTBCXHUzMDBDXHU2NzJDXHU2QjIxXHU1NTI0XHU5MTkyXHU1REYyXHU3RUQ5XHU0RTNCXHU0RUJBXHU3OUMxXHU4MDRBXHU1M0QxXHU4RkM3XHU2RDg4XHU2MDZGXHUzMDBEXHVGRjBDXHU2NzAwXHU1NDBFXHU0RTAwXHU4RjZFXHU1QzMxXHU0RTBEXHU1MThEXHU5MUNEXHU1OTBEXHU1NDBDXHU0RTAwXHU2QkI1XHU4QkREXG4gICAgICBpZiAocmV0dXJucy5vayAhPT0gZmFsc2UgJiYgc2VuZHNUb093bmVyKGNhbGwubmFtZSwgY2FsbC5hcmdzLCBwcm92aWRlcikpIHNlbnRUb093bmVyID0gdHJ1ZVxuICAgICAgbWVzc2FnZXMucHVzaCh7XG4gICAgICAgIHJvbGU6ICd0b29sJyxcbiAgICAgICAgdG9vbENhbGxJZDogY2FsbC5pZCxcbiAgICAgICAgY29udGVudDogW3sgdHlwZTogJ3RleHQnLCB0ZXh0OiBKU09OLnN0cmluZ2lmeShyZXR1cm5zKSB9XSxcbiAgICAgIH0pXG4gICAgfVxuICB9XG5cbiAgbG9nKCdzdG9wJywgYFx1OEZCRVx1NTIzMFx1NjcwMFx1NTkyN1x1OEY2RVx1NjU3MCAke21heFJvdW5kc31cdUZGMENcdTUwNUNcdTZCNjJgKVxufVxuXG4vKipcbiAqIFx1NTkwNFx1NzQwNlx1NkEyMVx1NTc4Qlx1NjcwMFx1NTQwRVx1NEUwMFx1OEY2RVx1NzY4NFx1NjU4N1x1NUI1N1x1RkYxQVx1NEUzQlx1NEVCQVx1NzlDMVx1ODA0QVx1OTFDQ1x1NzZGNFx1NjNBNVx1NTZERVx1N0VEOVx1NEUzQlx1NEVCQVx1RkYwQ1x1NTE3Nlx1NEVENlx1NTczQVx1NjY2Rlx1NEUwRFx1NjRDNVx1ODFFQVx1NTNEMVx1OEEwMFx1MzAwMlxuICogQHBhcmFtIHRleHQgXHU2QTIxXHU1NzhCXHU4RjkzXHU1MUZBXHU3Njg0XHU2NTg3XHU1QjU3XHUzMDAyXG4gKiBAcGFyYW0gd2FrZSBcdTU1MjRcdTkxOTJcdTY3NjVcdTZFOTBcdTMwMDJcbiAqIEBwYXJhbSBwcm92aWRlciBRUSBcdTYyQkRcdThDNjFcdUZGMDhcdTUzRDFcdTZEODhcdTYwNkZcdTc1MjhcdUZGMDlcdTMwMDJcbiAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxuICovXG5hc3luYyBmdW5jdGlvbiBoYW5kbGVGaW5hbFRleHQodGV4dDogc3RyaW5nLCB3YWtlOiBXYWtlQ2F1c2UsIHByb3ZpZGVyOiBDaGF0UHJvdmlkZXIpOiBQcm9taXNlPHZvaWQ+IHtcbiAgLy8gXHU2NzJDXHU4RjZFXHU2Q0ExXHU2NzA5XHU1NDBFXHU3RUVEXHU1REU1XHU1MTc3XHU2NUY2XHVGRjBDXHU1M0VBXHU2NzA5XHU0RTNCXHU0RUJBXHU3OUMxXHU4MDRBXHU3Njg0XHU3RUFGXHU2NTg3XHU1QjU3XHU2MjREXHU1RjUzXHU0RjVDXHU1NkRFXHU1OTBEXHU1M0QxXHU1MUZBXHU1M0JCXG4gIGlmICh3YWtlLmtpbmQgIT09ICdtYXN0ZXInKSByZXR1cm5cbiAgYXdhaXQgcHJvdmlkZXIuc2VuZE1lc3NhZ2UoeyBraW5kOiAncHJpdmF0ZScsIGNoYXRJZDogYHByaXZhdGU6JHtwcm92aWRlci5vd25lclVpbn1gIH0sIHRleHQpXG59XG5cbi8qKlxuICogXHU1MjI0XHU2NUFEXHU0RTAwXHU2QjIxXHU1REU1XHU1MTc3XHU4QzAzXHU3NTI4XHU2NjJGXHU0RTBEXHU2NjJGXHU1NzI4XHU3RUQ5XHU0RTNCXHU0RUJBXHU3OUMxXHU4MDRBXHU1M0QxXHU2RDg4XHU2MDZGXHUzMDAyXG4gKiBAcGFyYW0gbmFtZSBcdTVERTVcdTUxNzdcdTU0MERcdTMwMDJcbiAqIEBwYXJhbSBhcmdzIFx1OEMwM1x1NzUyOFx1NTNDMlx1NjU3MFx1MzAwMlxuICogQHBhcmFtIHByb3ZpZGVyIFFRIFx1NjJCRFx1OEM2MVx1RkYwOFx1NTNENlx1NEUzQlx1NEVCQVx1NTNGN1x1RkYwOVx1MzAwMlxuICogQHJldHVybnMgXHU2NjJGIGFzayAvIHNlbmRNZXNzYWdlIFx1NEUxNCB0YXJnZXQgXHU0RTNBXHU0RTNCXHU0RUJBXHU3OUMxXHU4MDRBXHU2NUY2XHU0RTNBIHRydWVcdTMwMDJcbiAqL1xuZnVuY3Rpb24gc2VuZHNUb093bmVyKG5hbWU6IHN0cmluZywgYXJnczogUmVjb3JkPHN0cmluZywgdW5rbm93bj4sIHByb3ZpZGVyOiBDaGF0UHJvdmlkZXIpOiBib29sZWFuIHtcbiAgaWYgKG5hbWUgIT09ICdhc2snICYmIG5hbWUgIT09ICdzZW5kTWVzc2FnZScpIHJldHVybiBmYWxzZVxuICBjb25zdCB0YXJnZXQgPSBhcmdzLnRhcmdldCBhcyB7IGNoYXRJZD86IHVua25vd24gfSB8IHVuZGVmaW5lZFxuICByZXR1cm4gdGFyZ2V0Py5jaGF0SWQgPT09IGBwcml2YXRlOiR7cHJvdmlkZXIub3duZXJVaW59YFxufVxuXG4vKipcbiAqIFx1NTNENlx1OEZEOVx1NkIyMVx1NTUyNFx1OTE5Mlx1NzY4NFx1NTIxRFx1NTlDQlx1NUY1Mlx1NUM1RVx1NEVGQlx1NTJBMVx1MzAwMlxuICogQHBhcmFtIHN0b3JlIFx1NUI5RVx1NEY1M1x1NEVEM1x1NUU5M1x1MzAwMlxuICogQHBhcmFtIHdha2UgXHU1NTI0XHU5MTkyXHU2NzY1XHU2RTkwXHUzMDAyXG4gKiBAcmV0dXJucyBcdTRFRkJcdTUyQTEgaWRcdUZGMUJcdTZDQTFcdTY3MDlcdThGRDRcdTU2REUgbnVsbFx1MzAwMlxuICovXG5mdW5jdGlvbiBpbml0aWFsSm9iSWQoc3RvcmU6IEVudGl0eVN0b3JlLCB3YWtlOiBXYWtlQ2F1c2UpOiBzdHJpbmcgfCBudWxsIHtcbiAgaWYgKHdha2Uua2luZCA9PT0gJ3N1YnNjcmlwdGlvbicpIHJldHVybiB3YWtlLmpvYklkXG4gIGlmICh3YWtlLmtpbmQgPT09ICdzY2hlZHVsZXInKSByZXR1cm4gd2FrZS5qb2JJZFxuICBpZiAod2FrZS5raW5kID09PSAnanVkZ2UnKSB7XG4gICAgZm9yIChjb25zdCBpZCBvZiB3YWtlLnN1YnNjcmlwdGlvbklkcykge1xuICAgICAgY29uc3Qgam9iID0gc3RvcmUuc3Vic2NyaXB0aW9uKGlkKT8uam9iSWQgPz8gbnVsbFxuICAgICAgaWYgKGpvYikgcmV0dXJuIGpvYlxuICAgIH1cbiAgfVxuICByZXR1cm4gbnVsbFxufVxuXG4vKipcbiAqIFx1NjI4QVx1OTUxOVx1OEJFRlx1NTM4Qlx1NjIxMFx1NEUwMFx1NTNFNVx1OEJERFx1MzAwMlxuICogQHBhcmFtIGVycm9yIFx1NjM1NVx1ODNCN1x1NTIzMFx1NzY4NFx1NUYwMlx1NUUzOFx1MzAwMlxuICogQHJldHVybnMgXHU5NTE5XHU4QkVGXHU2M0NGXHU4RkYwXHUzMDAyXG4gKi9cbmZ1bmN0aW9uIG1lc3NhZ2VPZihlcnJvcjogdW5rbm93bik6IHN0cmluZyB7XG4gIHJldHVybiBlcnJvciBpbnN0YW5jZW9mIEVycm9yID8gZXJyb3IubWVzc2FnZSA6IFN0cmluZyhlcnJvcilcbn1cblxuLyoqXG4gKiBcdTYyOEFcdTRFMDBcdTZCMjFcdTVERTVcdTUxNzdcdThDMDNcdTc1MjhcdTUzOEJcdTYyMTBcdTRFMDBcdTg4NENcdTY1RTVcdTVGRDdcdTMwMDJcbiAqIEBwYXJhbSBhcmdzIFx1OEMwM1x1NzUyOFx1NTNDMlx1NjU3MFx1MzAwMlxuICogQHBhcmFtIHJldHVybnMgXHU4RkQ0XHU1NkRFXHU3RUQzXHU2NzlDXHUzMDAyXG4gKiBAcmV0dXJucyBcdTRFMDBcdTg4NENcdThCRjRcdTY2MEVcdUZGMDhcdTYyMkFcdTY1QURcdTUyMzAgMjAwIFx1NUI1N1x1RkYwOVx1MzAwMlxuICovXG5mdW5jdGlvbiBzdW1tYXJpemUoYXJnczogUmVjb3JkPHN0cmluZywgdW5rbm93bj4sIHJldHVybnM6IFJlY29yZDxzdHJpbmcsIHVua25vd24+KTogc3RyaW5nIHtcbiAgY29uc3QgdGV4dCA9IGAke0pTT04uc3RyaW5naWZ5KGFyZ3MpfSBcdTIxOTIgJHtKU09OLnN0cmluZ2lmeShyZXR1cm5zKX1gXG4gIHJldHVybiB0ZXh0Lmxlbmd0aCA+IDIwMCA/IGAke3RleHQuc2xpY2UoMCwgMjAwKX1cdTIwMjZgIDogdGV4dFxufVxuIiwgIi8vIEx1bWEgXHUwMEI3IGFnZW50LWxvb3AgXHU3Njg0IEhUVFAgXHU1QzQyXHVGRjFBXHU2MjhBIC9hZ2VudC8qIFx1NjMwMlx1NTIzMFx1NUJCRlx1NEUzQiB3ZWJTZXJ2ZXIgXHU0RTBBXHUzMDAyXHJcbi8vXHJcbi8vIFx1OTc2Mlx1Njc3Rlx1MzAwQ2FnZW50IFx1OEMwM1x1OEJENVx1MzAwRFx1OTg3NVx1NzUyOFx1NUI4M1x1ODlDMlx1NUJERiBhZ2VudCBcdTczQjBcdTU3M0FcdUZGMUFcclxuLy8gICBHRVQgIC9hZ2VudC9zdGF0ZSAgXHU5NjFGXHU1MjE3IC8gXHU0RUZCXHU1MkExIC8gXHU4QkEyXHU5NjA1IC8gXHU2NzAwXHU4RkQxXHU2RDNCXHU1MkE4XHU2NUU1XHU1RkQ3XHJcbi8vICAgUE9TVCAvYWdlbnQvcmVzZXQgIFx1NkUwNVx1N0E3QVx1NEVGQlx1NTJBMVx1NEUwRVx1OEJBMlx1OTYwNVx1RkYwOFx1OTE0RFx1NTQwOCBtb2NrIFx1NzY4NFx1MzAwQ1x1OTFDRFx1N0Y2RVx1NkEyMVx1NjJERlx1MzAwRFx1NEUwMFx1OEQ3N1x1NzUyOFx1RkYwOVxyXG4vLyBcdTUzRUFcdTUwNUEgSFRUUCBcdThCRURcdTRFNDlcdUZGMENcdTRFMUFcdTUyQTFcdTkwRkRcdTU3MjggQWdlbnRMb29wIFx1NEUwQVx1MzAwMlxyXG5cclxuaW1wb3J0IHR5cGUgeyBEaXNwb3NhYmxlLCBIdHRwUmVxdWVzdCwgSHR0cFJlc3BvbnNlLCBXZWJTZXJ2ZXJTZXJ2aWNlIH0gZnJvbSAnLi4vdHlwZXMvaG9zdC1jb250ZXh0LmpzJ1xyXG5pbXBvcnQgeyByZWRhY3QgfSBmcm9tICcuLi9jb3JlL3JlZGFjdC5qcydcclxuaW1wb3J0IHR5cGUgeyBBZ2VudExvb3AgfSBmcm9tICcuL2luZGV4LmpzJ1xyXG5cclxuLyoqIFx1NkNFOFx1NTE4QyBhZ2VudCBcdThERUZcdTc1MzFcdTk3MDBcdTg5ODFcdTc2ODRcdTRGOURcdThENTZcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBSZWdpc3RlckFnZW50Um91dGVzT3B0aW9ucyB7XHJcbiAgLyoqIFx1NUJCRlx1NEUzQlx1NjNEMFx1NEY5Qlx1NzY4NFx1OTc2Mlx1Njc3RiBIVFRQIFx1NjcwRFx1NTJBMVx1MzAwMiAqL1xyXG4gIHdlYlNlcnZlcjogV2ViU2VydmVyU2VydmljZVxyXG4gIC8qKiBcdTVCQkZcdTRFM0JcdTc1MUZcdTU0N0RcdTU0NjhcdTY3MUZcdTZDRThcdTUxOENcdTU2NjhcdUZGMDhjdHguZWZmZWN0XHVGRjA5XHVGRjBDXHU3NTI4XHU2NzY1XHU1NzI4XHU2M0QyXHU0RUY2XHU1Mzc4XHU4RjdEXHU2NUY2XHU2NDU4XHU2Mzg5XHU4REVGXHU3NTMxXHUzMDAyICovXHJcbiAgZWZmZWN0KGluc3RhbGw6ICgpID0+IERpc3Bvc2FibGUgfCB2b2lkLCBsYWJlbD86IHN0cmluZyk6IHZvaWRcclxuICAvKiogXHU2M0E1XHU1M0UzXHU1MjREXHU3RjAwXHVGRjBDXHU0RjhCXHU1OTgyIC9sdW1hL2FwaVx1MzAwMiAqL1xyXG4gIHByZWZpeDogc3RyaW5nXHJcbiAgLyoqIGFnZW50IFx1OEZEMFx1ODg0Q1x1NjVGNlx1MzAwMiAqL1xyXG4gIGFnZW50OiBBZ2VudExvb3BcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NkNFOFx1NTE4QyBhZ2VudCBcdThDMDNcdThCRDVcdTYzQTVcdTUzRTNcdTMwMDJcclxuICogQHBhcmFtIG9wdGlvbnMgXHU4OUMxIFJlZ2lzdGVyQWdlbnRSb3V0ZXNPcHRpb25zXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NjVFMFx1RkYwOFx1OERFRlx1NzUzMVx1OTY4Rlx1NjNEMlx1NEVGNlx1NzUxRlx1NTQ3RFx1NTQ2OFx1NjcxRlx1ODFFQVx1NTJBOFx1NkNFOFx1OTUwMFx1RkYwOVx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIHJlZ2lzdGVyQWdlbnRSb3V0ZXMob3B0aW9uczogUmVnaXN0ZXJBZ2VudFJvdXRlc09wdGlvbnMpOiB2b2lkIHtcclxuICBjb25zdCB7IHdlYlNlcnZlciwgZWZmZWN0LCBwcmVmaXgsIGFnZW50IH0gPSBvcHRpb25zXHJcblxyXG4gIC8qKlxyXG4gICAqIFx1OEZENFx1NTZERSBKU09OIFx1NTRDRFx1NUU5NFx1MzAwMlxyXG4gICAqIEBwYXJhbSByZXMgXHU1NENEXHU1RTk0XHU1QkY5XHU4QzYxXHUzMDAyXHJcbiAgICogQHBhcmFtIGNvZGUgSFRUUCBcdTcyQjZcdTYwMDFcdTc4MDFcdTMwMDJcclxuICAgKiBAcGFyYW0gYm9keSBcdTU0Q0RcdTVFOTRcdTRGNTNcdUZGMDhcdTgxRUFcdTUyQTggSlNPTiBcdTVFOEZcdTUyMTdcdTUzMTZcdUZGMDlcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBzZW5kKHJlczogSHR0cFJlc3BvbnNlLCBjb2RlOiBudW1iZXIsIGJvZHk6IHVua25vd24pOiB2b2lkIHtcclxuICAgIHRyeSB7XHJcbiAgICAgIHJlcy5zdGF0dXNDb2RlID0gY29kZVxyXG4gICAgICByZXMuc2V0SGVhZGVyPy4oJ2NvbnRlbnQtdHlwZScsICdhcHBsaWNhdGlvbi9qc29uOyBjaGFyc2V0PXV0Zi04JylcclxuICAgICAgcmVzLnNldEhlYWRlcj8uKCdjYWNoZS1jb250cm9sJywgJ25vLXN0b3JlJylcclxuICAgICAgcmVzLmVuZD8uKEpTT04uc3RyaW5naWZ5KGJvZHkpKVxyXG4gICAgfSBjYXRjaCB7XHJcbiAgICAgIC8vIFx1OEZERVx1NjNBNVx1NURGMlx1N0VDRlx1NjVBRFx1NEU4Nlx1RkYwQ1x1NTE5OVx1NEUwRFx1OEZEQlx1NTNCQlx1NUMzMVx1N0I5N1x1NEU4NlxyXG4gICAgfVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU2MjY3XHU4ODRDXHU1OTA0XHU3NDA2XHU1MUZEXHU2NTcwXHU1RTc2XHU2MjhBXHU3RUQzXHU2NzlDXHU1MTk5XHU2MjEwIEpTT05cdUZGMUJcdTVGMDJcdTVFMzhcdTRFNUZcdTUzMDVcdTYyMTAgMjAwICsgb2s6ZmFsc2VcdUZGMDhcdTk3NjJcdTY3N0ZcdTdFREZcdTRFMDBcdTU5MDRcdTc0MDZcdUZGMDlcdTMwMDJcclxuICAgKiBAcGFyYW0gcmVzIFx1NTRDRFx1NUU5NFx1NUJGOVx1OEM2MVx1MzAwMlxyXG4gICAqIEBwYXJhbSBoYW5kbGVyIFx1NTkwNFx1NzQwNlx1NTFGRFx1NjU3MFx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIGFuc3dlcihyZXM6IEh0dHBSZXNwb25zZSwgaGFuZGxlcjogKCkgPT4gdW5rbm93biB8IFByb21pc2U8dW5rbm93bj4pOiBQcm9taXNlPHZvaWQ+IHtcclxuICAgIHRyeSB7XHJcbiAgICAgIHNlbmQocmVzLCAyMDAsIGF3YWl0IGhhbmRsZXIoKSlcclxuICAgIH0gY2F0Y2ggKGVycm9yKSB7XHJcbiAgICAgIHNlbmQocmVzLCAyMDAsIHsgb2s6IGZhbHNlLCBtZXNzYWdlOiByZWRhY3QoKGVycm9yIGFzIEVycm9yKT8ubWVzc2FnZSA/PyBTdHJpbmcoZXJyb3IpKSB9KVxyXG4gICAgfVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU2Q0U4XHU1MThDXHU0RTAwXHU2NzYxXHU3Q0JFXHU3ODZFXHU4REVGXHU1Rjg0XHU3Njg0XHU2M0E1XHU1M0UzXHVGRjBDXHU2M0QyXHU0RUY2XHU1Mzc4XHU4RjdEXHU2NUY2XHU4MUVBXHU1MkE4XHU2NDU4XHU2Mzg5XHUzMDAyXHJcbiAgICogQHBhcmFtIHBhdGggXHU3NkY4XHU1QkY5IHByZWZpeCBcdTc2ODRcdThERUZcdTVGODRcdTMwMDJcclxuICAgKiBAcGFyYW0gaGFuZGxlciBcdTU5MDRcdTc0MDZcdTUxRkRcdTY1NzBcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiByb3V0ZShwYXRoOiBzdHJpbmcsIGhhbmRsZXI6IChyZXE6IEh0dHBSZXF1ZXN0KSA9PiB1bmtub3duIHwgUHJvbWlzZTx1bmtub3duPik6IHZvaWQge1xyXG4gICAgZWZmZWN0KFxyXG4gICAgICAoKSA9PlxyXG4gICAgICAgIHdlYlNlcnZlci5yZWdpc3Rlcih7XHJcbiAgICAgICAgICBraW5kOiAnZXhhY3QnLFxyXG4gICAgICAgICAgcGF0aDogcHJlZml4ICsgcGF0aCxcclxuICAgICAgICAgIGhhbmRsZXI6IChyZXEsIHJlcykgPT4ge1xyXG4gICAgICAgICAgICB2b2lkIGFuc3dlcihyZXMsICgpID0+IGhhbmRsZXIocmVxKSlcclxuICAgICAgICAgIH0sXHJcbiAgICAgICAgfSksXHJcbiAgICAgIGBsdW1hOiBhZ2VudCBcdThERUZcdTc1MzEgJHtwYXRofWAsXHJcbiAgICApXHJcbiAgfVxyXG5cclxuICAvLyAtLS0tLS0tLS0tIGFnZW50IFx1NzNCMFx1NTczQSAtLS0tLS0tLS0tXHJcbiAgcm91dGUoJy9hZ2VudC9zdGF0ZScsICgpID0+ICh7IG9rOiB0cnVlLCAuLi5hZ2VudC5zbmFwc2hvdCgpIH0pKVxyXG5cclxuICAvLyAtLS0tLS0tLS0tIFx1OTFDRFx1N0Y2RSBhZ2VudCBcdTcyQjZcdTYwMDEgLS0tLS0tLS0tLVxyXG4gIHJvdXRlKCcvYWdlbnQvcmVzZXQnLCAocmVxKSA9PiB7XHJcbiAgICBpZiAoKHJlcS5tZXRob2QgPz8gJ1BPU1QnKS50b1VwcGVyQ2FzZSgpICE9PSAnUE9TVCcpIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogJ1x1OEJGN1x1NzUyOCBQT1NUIFx1OTFDRFx1N0Y2RSBhZ2VudCcgfVxyXG4gICAgYWdlbnQucmVzZXQoKVxyXG4gICAgcmV0dXJuIHsgb2s6IHRydWUgfVxyXG4gIH0pXHJcbn1cclxuIiwgIi8vIEx1bWEgXHUwMEI3IGFnZW50LWxvb3AgXHU0RTBFXHU2QTIxXHU1NzhCXHU0RTRCXHU5NUY0XHU3Njg0XHU2NzAwXHU1QzBGXHU1OTUxXHU3RUE2XHUzMDAyXHJcbi8vXHJcbi8vIFx1OEZEOVx1OTFDQ1x1NTIzQlx1NjEwRlx1NEUwRFx1NEY5RFx1OEQ1NiBkc2ggXHU3Njg0IGxsbSBcdTUzMDVcdTdDN0JcdTU3OEJcdUZGMUFhZ2VudC1sb29wIFx1NTNFQVx1OTcwMFx1ODk4MVx1MzAwQ1x1NTNEMVx1NEUwMFx1NkJCNVx1NUJGOVx1OEJERFx1MzAwMVx1NjJGRlx1NTZERVx1NjU4N1x1NUI1N1x1NTQ4Q1x1NURFNVx1NTE3N1x1OEMwM1x1NzUyOFx1MzAwRFx1MzAwMlxyXG4vLyAgIC0gXHU3NTFGXHU0RUE3XHVGRjFBY3JlYXRlSG9zdExsbSBcdTYyOEFcdTVCQkZcdTRFM0IgY3R4LmdldCgnbGxtJykuc3RyZWFtIFx1OTAwMlx1OTE0RFx1NjIxMCBMbG1DbGllbnRcdUZGMUJcclxuLy8gICAtIFx1NkQ0Qlx1OEJENVx1RkYxQVx1NzZGNFx1NjNBNVx1N0VEOVx1NEUwMFx1NEUyQVx1ODExQVx1NjcyQ1x1NTMxNlx1NzY4NFx1NTA0NyBMbG1DbGllbnRcdUZGMENcdTVDMzFcdTgwRkRcdTU2REVcdTY1M0UgUzEubWQgXHU3Njg0XHU1MTY4XHU2RDQxXHU3QTBCXHUzMDAyXHJcblxyXG4vKiogXHU0RTAwXHU2QkI1XHU2NTg3XHU1QjU3XHU1NzU3XHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgQWdlbnRUZXh0QmxvY2sge1xyXG4gIHR5cGU6ICd0ZXh0J1xyXG4gIHRleHQ6IHN0cmluZ1xyXG59XHJcblxyXG4vKiogXHU0RTAwXHU2QkI1XHU1REU1XHU1MTc3XHU4QzAzXHU3NTI4XHU1NzU3XHVGRjA4YXNzaXN0YW50IFx1NkQ4OFx1NjA2Rlx1OTFDQ1x1NTM5Rlx1NjgzN1x1NTZERVx1NEYyMFx1RkYwQ2FyZ3VtZW50cyBcdTY2MkYgSlNPTiBcdTVCNTdcdTdCMjZcdTRFMzJcdUZGMDlcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBBZ2VudFRvb2xDYWxsQmxvY2sge1xyXG4gIHR5cGU6ICd0b29sLWNhbGwnXHJcbiAgaWQ6IHN0cmluZ1xyXG4gIG5hbWU6IHN0cmluZ1xyXG4gIGFyZ3VtZW50czogc3RyaW5nXHJcbn1cclxuXHJcbi8qKiBcdTZEODhcdTYwNkZcdTkxQ0NcdTUzRUZcdTgwRkRcdTUxRkFcdTczQjBcdTc2ODRcdTU3NTdcdTMwMDIgKi9cclxuZXhwb3J0IHR5cGUgQWdlbnRDb250ZW50QmxvY2sgPSBBZ2VudFRleHRCbG9jayB8IEFnZW50VG9vbENhbGxCbG9ja1xyXG5cclxuLyoqIFx1NTNEMVx1N0VEOVx1NkEyMVx1NTc4Qlx1NzY4NFx1NEUwMFx1Njc2MVx1NkQ4OFx1NjA2Rlx1RkYwOFx1NTNFQVx1NzUyOFx1NTIzMCByb2xlIC8gY29udGVudCAvIHRvb2xDYWxsSWRcdUZGMDlcdTMwMDIgKi9cclxuZXhwb3J0IHR5cGUgQWdlbnRNZXNzYWdlID1cclxuICB8IHsgcm9sZTogJ3VzZXInOyBjb250ZW50OiBBZ2VudENvbnRlbnRCbG9ja1tdIH1cclxuICB8IHsgcm9sZTogJ2Fzc2lzdGFudCc7IGNvbnRlbnQ6IEFnZW50Q29udGVudEJsb2NrW10gfVxyXG4gIHwgeyByb2xlOiAndG9vbCc7IHRvb2xDYWxsSWQ6IHN0cmluZzsgY29udGVudDogQWdlbnRDb250ZW50QmxvY2tbXSB9XHJcblxyXG4vKiogXHU3RUQ5XHU2QTIxXHU1NzhCXHU3NzBCXHU3Njg0XHU1REU1XHU1MTc3XHU1OEYwXHU2NjBFXHVGRjA4SlNPTiBTY2hlbWFcdUZGMDlcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBUb29sU2NoZW1hIHtcclxuICBuYW1lOiBzdHJpbmdcclxuICBkZXNjcmlwdGlvbjogc3RyaW5nXHJcbiAgcGFyYW1ldGVyczogUmVjb3JkPHN0cmluZywgdW5rbm93bj5cclxufVxyXG5cclxuLyoqIFx1NkEyMVx1NTc4Qlx1NEUwMFx1NkIyMVx1NTZERVx1NTkwRFx1ODlFM1x1Njc5MFx1NTQwRVx1NzY4NFx1N0VEM1x1Njc5Q1x1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIExsbVJlcGx5IHtcclxuICAvKiogXHU2NTg3XHU1QjU3XHU5MEU4XHU1MjA2XHVGRjA4XHU2Q0ExXHU2NzA5XHU1QzMxXHU0RTNBXHU3QTdBXHU0RTMyXHVGRjA5XHUzMDAyICovXHJcbiAgdGV4dDogc3RyaW5nXHJcbiAgLyoqIFx1NURFNVx1NTE3N1x1OEMwM1x1NzUyOFx1RkYwOFx1NkNBMVx1NjcwOVx1NUMzMVx1NEUzQVx1N0E3QVx1NjU3MFx1N0VDNFx1RkYwOVx1MzAwMiAqL1xyXG4gIHRvb2xDYWxsczogeyBpZDogc3RyaW5nOyBuYW1lOiBzdHJpbmc7IGFyZ3M6IFJlY29yZDxzdHJpbmcsIHVua25vd24+IH1bXVxyXG59XHJcblxyXG4vKiogYWdlbnQtbG9vcCBcdTRGOURcdThENTZcdTc2ODRcdTZBMjFcdTU3OEJcdTVCQTJcdTYyMzdcdTdBRUZcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBMbG1DbGllbnQge1xyXG4gIC8qKlxyXG4gICAqIFx1OEREMVx1NEUwMFx1NkIyMVx1NkEyMVx1NTc4Qlx1OEJGN1x1NkM0Mlx1MzAwMlxyXG4gICAqIEBwYXJhbSBpbnB1dCBzeXN0ZW0gLyBcdTVCRjlcdThCRERcdTUzODZcdTUzRjIgLyBcdTVERTVcdTUxNzdcdTU4RjBcdTY2MEUgLyBcdTRFMkRcdTZCNjJcdTRGRTFcdTUzRjdcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY1ODdcdTVCNTcgKyBcdTVERTVcdTUxNzdcdThDMDNcdTc1MjhcdTMwMDJcclxuICAgKi9cclxuICBjaGF0KGlucHV0OiB7IHN5c3RlbTogc3RyaW5nOyBtZXNzYWdlczogQWdlbnRNZXNzYWdlW107IHRvb2xzOiBUb29sU2NoZW1hW107IHNpZ25hbD86IEFib3J0U2lnbmFsIH0pOiBQcm9taXNlPExsbVJlcGx5PlxyXG59XHJcblxyXG4vKiogXHU1QkJGXHU0RTNCIGxsbSBcdTY3MERcdTUyQTFcdTc2ODRcdTY3MDBcdTVDMEZcdTVGNjJcdTYwMDFcdUZGMDhcdTUzRUFcdTU4RjBcdTY2MEVcdTc1MjhcdTUyMzBcdTc2ODQgc3RyZWFtXHVGRjA5XHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgSG9zdExsbVNlcnZpY2Uge1xyXG4gIHN0cmVhbShvcHRpb25zOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPik6IEFzeW5jSXRlcmFibGU8SG9zdExsbUNodW5rPlxyXG59XHJcblxyXG4vKiogXHU1QkJGXHU0RTNCIHN0cmVhbSBcdTU0MTBcdTUxRkFcdTc2ODQgY2h1bmtcdUZGMDhcdTVCNTdcdTZCQjVcdTRFMEVcdTYyMTFcdTRFRUNcdTc1MjhcdTUyMzBcdTc2ODRcdTkwRThcdTUyMDZcdTRFMDBcdTgxRjRcdUZGMDlcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBIb3N0TGxtQ2h1bmsge1xyXG4gIHR5cGU6IHN0cmluZ1xyXG4gIGluZGV4PzogbnVtYmVyXHJcbiAgdGV4dD86IHN0cmluZ1xyXG4gIGlkPzogc3RyaW5nXHJcbiAgbmFtZT86IHN0cmluZ1xyXG4gIGFyZ3VtZW50c0RlbHRhPzogc3RyaW5nXHJcbiAgLyoqIGZpbmlzaCBcdTUzOUZcdTU2RTBcdUZGMUFcdTVCQkZcdTRFM0JcdTdFRDlcdTc2ODRcdTY2MkYgeyBraW5kLCBmYWlsdXJlIH0gXHU1QkY5XHU4QzYxXHUzMDAyICovXHJcbiAgcmVhc29uPzogc3RyaW5nIHwgeyBraW5kPzogc3RyaW5nOyBmYWlsdXJlPzogeyBjb2RlPzogc3RyaW5nOyBtZXNzYWdlPzogc3RyaW5nIH0gfVxyXG4gIC8qKiBmaW5pc2ggXHU3Njg0XHU4ODY1XHU1MTQ1XHU4QkY0XHU2NjBFXHVGRjA4XHU5MEU4XHU1MjA2XHU5MDAyXHU5MTREXHU1NjY4XHU2NTNFXHU1NzI4XHU4RkQ5XHU5MUNDXHVGRjA5XHUzMDAyICovXHJcbiAgbWVzc2FnZT86IHN0cmluZ1xyXG59XHJcblxyXG4vKiogXHU1QkJGXHU0RTNCXHUzMDBDXHU5RUQ4XHU4QkE0XHU2QTIxXHU1NzhCXHUzMDBEXHU2NzBEXHU1MkExXHU3Njg0XHU2NzAwXHU1QzBGXHU1RjYyXHU2MDAxXHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgSG9zdERlZmF1bHRNb2RlbCB7XHJcbiAgY3VycmVudFNlbGVjdGlvbigpOiB7IHByb3ZpZGVyOiBzdHJpbmc7IG1vZGVsOiBzdHJpbmc7IHJlYXNvbmluZ0VmZm9ydD86IHN0cmluZyB9XHJcbn1cclxuXHJcbi8qKiBcdTc1MUZcdTRFQTdcdTczQUZcdTU4ODNcdTc2ODQgTGxtQ2xpZW50IFx1OTE0RFx1N0Y2RVx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIEhvc3RMbG1PcHRpb25zIHtcclxuICAvKiogXHU1M0Q2IGxsbSBcdTY3MERcdTUyQTFcdUZGMUJcdTYzRDJcdTRFRjZcdTU0MkZcdTUyQThcdTY1RjZcdTUzRUZcdTgwRkRcdThGRDhcdTZDQTFcdTZDRThcdTUxOENcdUZGMENcdTYyNDBcdTRFRTVcdTZCQ0ZcdTZCMjFcdThDMDNcdTc1MjhcdTUxOERcdTUzRDZcdTMwMDIgKi9cclxuICBnZXRMbG06ICgpID0+IEhvc3RMbG1TZXJ2aWNlIHwgdW5kZWZpbmVkXHJcbiAgLyoqIFx1NTNENlx1OUVEOFx1OEJBNFx1NkEyMVx1NTc4Qlx1OTAwOVx1NjJFOVx1RkYwOHByb3ZpZGVyIC8gbW9kZWwgLyByZWFzb25pbmdFZmZvcnRcdUZGMDlcdTMwMDIgKi9cclxuICBnZXRNb2RlbDogKCkgPT4gSG9zdERlZmF1bHRNb2RlbCB8IHVuZGVmaW5lZFxyXG4gIC8qKiBcdTUzNTVcdTZCMjFcdTU2REVcdTU5MERcdTc2ODRcdThGOTNcdTUxRkFcdTRFMEFcdTk2NTBcdUZGMENcdTlFRDhcdThCQTQgMjA0OFx1MzAwMiAqL1xyXG4gIG1heFRva2Vucz86IG51bWJlclxyXG59XHJcblxyXG4vKipcclxuICogXHU2MjhBXHU1QkJGXHU0RTNCXHU3Njg0IGxsbS5zdHJlYW0gXHU5MDAyXHU5MTREXHU2MjEwIExsbUNsaWVudFx1MzAwMlxyXG4gKiBAcGFyYW0gb3B0aW9ucyBcdTg5QzEgSG9zdExsbU9wdGlvbnNcdTMwMDJcclxuICogQHJldHVybnMgXHU1M0VGXHU3NkY0XHU2M0E1XHU0RUE0XHU3RUQ5IGFnZW50LWxvb3AgXHU3Njg0XHU1QkEyXHU2MjM3XHU3QUVGXHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gY3JlYXRlSG9zdExsbShvcHRpb25zOiBIb3N0TGxtT3B0aW9ucyk6IExsbUNsaWVudCB7XHJcbiAgLyoqIFx1NkNBMVx1NjcwOSBpZCBcdTc2ODRcdTVERTVcdTUxNzdcdThDMDNcdTc1MjhcdTg4NjVcdTRFMDBcdTRFMkFcdTdBMzNcdTVCOUFcdTU1MkZcdTRFMDAgaWRcdUZGMENcdTkwN0ZcdTUxNERcdTU5MUFcdThGNkVcdTRFNEJcdTk1RjRcdTY0OUVcdThGNjZcdTMwMDIgKi9cclxuICBsZXQgZmFsbGJhY2tDYWxsU2VxID0gMFxyXG4gIC8qKiBcdTZEODhcdTYwNkYgaWQgXHU1RThGXHU1M0Y3XHVGRjFBXHU1QkJGXHU0RTNCXHU0RjFBXHU2MjhBXHU2RDg4XHU2MDZGXHU1RjUzXHU2MzAxXHU0RTQ1XHU1QjlFXHU0RjUzXHU3NzBCXHU1Rjg1XHVGRjBDaWQgLyBzb3VyY2UgXHU1RkM1XHU5ODdCXHU5RjUwXHU1MTY4XHUzMDAyICovXHJcbiAgbGV0IG1lc3NhZ2VTZXEgPSAwXHJcblxyXG4gIHJldHVybiB7XHJcbiAgICBhc3luYyBjaGF0KHsgc3lzdGVtLCBtZXNzYWdlcywgdG9vbHMsIHNpZ25hbCB9KSB7XHJcbiAgICAgIGNvbnN0IHNlcnZpY2UgPSBvcHRpb25zLmdldExsbSgpXHJcbiAgICAgIGlmICghc2VydmljZSkgdGhyb3cgbmV3IEVycm9yKCdcdTVCQkZcdTRFM0JcdTZDQTFcdTY3MDkgbGxtIFx1NjcwRFx1NTJBMVx1RkYwQ1x1NjVFMFx1NkNENVx1NTUyNFx1OTE5MiBhZ2VudCcpXHJcbiAgICAgIGNvbnN0IHNlbGVjdGlvbiA9IG9wdGlvbnMuZ2V0TW9kZWwoKT8uY3VycmVudFNlbGVjdGlvbigpXHJcbiAgICAgIGlmICghc2VsZWN0aW9uKSB0aHJvdyBuZXcgRXJyb3IoJ1x1NUJCRlx1NEUzQlx1NkNBMVx1NjcwOVx1OUVEOFx1OEJBNFx1NkEyMVx1NTc4Qlx1RkYwQ1x1NjVFMFx1NkNENVx1NTUyNFx1OTE5MiBhZ2VudCcpXHJcbiAgICAgIC8qKiBcdTY3MkNcdThGNkVcdTc2ODRcdTU2RkFcdTVCOUFcdThERUZcdTc1MzFcdUZGMDhcdTk1RURcdTUzMDVcdTUxODVcdTRGN0ZcdTc1MjhcdUZGMENcdTkwN0ZcdTUxNERcdTRFOENcdTZCMjFcdTY1MzZcdTdBODRcdUZGMDlcdTMwMDIgKi9cclxuICAgICAgY29uc3Qgcm91dGUgPSB7IHByb3ZpZGVyOiBzZWxlY3Rpb24ucHJvdmlkZXIsIG1vZGVsOiBzZWxlY3Rpb24ubW9kZWwgfVxyXG5cclxuICAgICAgLyoqXHJcbiAgICAgICAqIFx1N0VEOVx1NkQ4OFx1NjA2Rlx1ODg2NVx1NEUwQVx1NUJCRlx1NEUzQlx1ODk4MVx1NkM0Mlx1NzY4NCBpZCBcdTRFMEUgc291cmNlXHUzMDAyXHJcbiAgICAgICAqIExsbVJ1bnRpbWUgXHU0RjFBXHU4QkZCIGFzc2lzdGFudCBcdTZEODhcdTYwNkZcdTc2ODQgc291cmNlLnJlcGxheVN0YXRlXHVGRjBDXHU3RjNBIHNvdXJjZSBcdTRGMUFcdTc2RjRcdTYzQTVcdTYyOUJcdTk1MTlcdTMwMDJcclxuICAgICAgICogQHBhcmFtIG1lc3NhZ2UgYWdlbnQgXHU0RkE3XHU3Njg0XHU3Q0JFXHU3QjgwXHU2RDg4XHU2MDZGXHUzMDAyXHJcbiAgICAgICAqIEByZXR1cm5zIFx1NUJCRlx1NEUzQlx1NTNFRlx1NjNBNVx1NTNEN1x1NzY4NFx1NUI4Q1x1NjU3NFx1NkQ4OFx1NjA2Rlx1MzAwMlxyXG4gICAgICAgKi9cclxuICAgICAgZnVuY3Rpb24gc3RhbXAobWVzc2FnZTogQWdlbnRNZXNzYWdlKTogUmVjb3JkPHN0cmluZywgdW5rbm93bj4ge1xyXG4gICAgICAgIG1lc3NhZ2VTZXEgKz0gMVxyXG4gICAgICAgIGNvbnN0IGJhc2UgPSB7IC4uLm1lc3NhZ2UsIGlkOiBgYWdlbnQtbXNnLSR7bWVzc2FnZVNlcX1gIH1cclxuICAgICAgICBpZiAobWVzc2FnZS5yb2xlID09PSAnYXNzaXN0YW50Jykge1xyXG4gICAgICAgICAgcmV0dXJuIHsgLi4uYmFzZSwgc291cmNlOiB7IGtpbmQ6ICdtb2RlbCcsIHByb3ZpZGVyOiByb3V0ZS5wcm92aWRlciwgbW9kZWw6IHJvdXRlLm1vZGVsIH0gfVxyXG4gICAgICAgIH1cclxuICAgICAgICBpZiAobWVzc2FnZS5yb2xlID09PSAndG9vbCcpIHtcclxuICAgICAgICAgIHJldHVybiB7IC4uLmJhc2UsIHNvdXJjZTogeyBraW5kOiAndG9vbCcsIGNhbGxJZDogbWVzc2FnZS50b29sQ2FsbElkIH0gfVxyXG4gICAgICAgIH1cclxuICAgICAgICByZXR1cm4geyAuLi5iYXNlLCBzb3VyY2U6IHsga2luZDogJ3VzZXInIH0gfVxyXG4gICAgICB9XHJcblxyXG4gICAgICBsZXQgdGV4dCA9ICcnXHJcbiAgICAgIC8qKiBcdTYzMDkgaW5kZXggXHU4MDVBXHU1NDA4XHU2RDQxXHU1RjBGXHU1REU1XHU1MTc3XHU4QzAzXHU3NTI4XHUzMDAyICovXHJcbiAgICAgIGNvbnN0IGNhbGxzID0gbmV3IE1hcDxudW1iZXIsIHsgaWQ6IHN0cmluZzsgbmFtZTogc3RyaW5nOyBhcmdzOiBzdHJpbmcgfT4oKVxyXG4gICAgICBjb25zdCBjaHVua3MgPSBzZXJ2aWNlLnN0cmVhbSh7XHJcbiAgICAgICAgcHJvdmlkZXI6IHJvdXRlLnByb3ZpZGVyLFxyXG4gICAgICAgIG1vZGVsOiByb3V0ZS5tb2RlbCxcclxuICAgICAgICByZWFzb25pbmdFZmZvcnQ6IHNlbGVjdGlvbi5yZWFzb25pbmdFZmZvcnQsXHJcbiAgICAgICAgc3lzdGVtLFxyXG4gICAgICAgIG1lc3NhZ2VzOiBtZXNzYWdlcy5tYXAoc3RhbXApLFxyXG4gICAgICAgIHRvb2xzLFxyXG4gICAgICAgIG1heFRva2Vuczogb3B0aW9ucy5tYXhUb2tlbnMgPz8gMjA0OCxcclxuICAgICAgICBzaWduYWwsXHJcbiAgICAgIH0pXHJcbiAgICAgIGZvciBhd2FpdCAoY29uc3QgY2h1bmsgb2YgY2h1bmtzKSB7XHJcbiAgICAgICAgaWYgKGNodW5rLnR5cGUgPT09ICd0ZXh0LWRlbHRhJykge1xyXG4gICAgICAgICAgdGV4dCArPSBjaHVuay50ZXh0ID8/ICcnXHJcbiAgICAgICAgfSBlbHNlIGlmIChjaHVuay50eXBlID09PSAndG9vbC1jYWxsLWRlbHRhJykge1xyXG4gICAgICAgICAgY29uc3QgaW5kZXggPSBjaHVuay5pbmRleCA/PyAwXHJcbiAgICAgICAgICBjb25zdCBlbnRyeSA9IGNhbGxzLmdldChpbmRleCkgPz8geyBpZDogJycsIG5hbWU6ICcnLCBhcmdzOiAnJyB9XHJcbiAgICAgICAgICBpZiAoY2h1bmsuaWQpIGVudHJ5LmlkID0gY2h1bmsuaWRcclxuICAgICAgICAgIGlmIChjaHVuay5uYW1lKSBlbnRyeS5uYW1lID0gY2h1bmsubmFtZVxyXG4gICAgICAgICAgaWYgKGNodW5rLmFyZ3VtZW50c0RlbHRhKSBlbnRyeS5hcmdzICs9IGNodW5rLmFyZ3VtZW50c0RlbHRhXHJcbiAgICAgICAgICBjYWxscy5zZXQoaW5kZXgsIGVudHJ5KVxyXG4gICAgICAgIH0gZWxzZSBpZiAoY2h1bmsudHlwZSA9PT0gJ2ZpbmlzaCcpIHtcclxuICAgICAgICAgIGNvbnN0IGtpbmQgPSB0eXBlb2YgY2h1bmsucmVhc29uID09PSAnc3RyaW5nJyA/IGNodW5rLnJlYXNvbiA6IGNodW5rLnJlYXNvbj8ua2luZFxyXG4gICAgICAgICAgaWYgKGtpbmQgPT09ICdlcnJvcicgfHwga2luZCA9PT0gJ2Fib3J0ZWQnKSB7XHJcbiAgICAgICAgICAgIGNvbnN0IGZhaWx1cmUgPSB0eXBlb2YgY2h1bmsucmVhc29uID09PSAnb2JqZWN0JyA/IGNodW5rLnJlYXNvbj8uZmFpbHVyZT8ubWVzc2FnZSA6IHVuZGVmaW5lZFxyXG4gICAgICAgICAgICB0aHJvdyBuZXcgRXJyb3IoZmFpbHVyZSB8fCBjaHVuay5tZXNzYWdlIHx8IGBcdTZBMjFcdTU3OEJcdThCRjdcdTZDNDJcdTY3MkFcdTVCOENcdTYyMTBcdUZGMDgke2tpbmR9XHVGRjA5YClcclxuICAgICAgICAgIH1cclxuICAgICAgICB9XHJcbiAgICAgIH1cclxuXHJcbiAgICAgIGNvbnN0IHRvb2xDYWxscyA9IFsuLi5jYWxscy52YWx1ZXMoKV1cclxuICAgICAgICAuZmlsdGVyKChjYWxsKSA9PiBjYWxsLm5hbWUpXHJcbiAgICAgICAgLm1hcCgoY2FsbCkgPT4gKHtcclxuICAgICAgICAgIGlkOiBjYWxsLmlkIHx8IGBjYWxsLSR7KytmYWxsYmFja0NhbGxTZXF9YCxcclxuICAgICAgICAgIG5hbWU6IGNhbGwubmFtZSxcclxuICAgICAgICAgIGFyZ3M6IHBhcnNlQXJncyhjYWxsLmFyZ3MpLFxyXG4gICAgICAgIH0pKVxyXG4gICAgICByZXR1cm4geyB0ZXh0LCB0b29sQ2FsbHMgfVxyXG4gICAgfSxcclxuICB9XHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTYyOEFcdTVERTVcdTUxNzdcdTUzQzJcdTY1NzAgSlNPTiBcdTVCNTdcdTdCMjZcdTRFMzJcdTg5RTNcdTY3OTBcdTYyMTBcdTVCRjlcdThDNjFcdUZGMUJcdTg5RTNcdTY3OTBcdTU5MzFcdThEMjVcdTY1RjZcdThGRDRcdTU2REVcdTdBN0FcdTVCRjlcdThDNjFcdUZGMDhcdTc1MzFcdTVERTVcdTUxNzdcdTgxRUFcdTVERjFcdTYyQTVcdTUzQzJcdTY1NzBcdTk1MTlcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIHJhdyBcdTUzOUZcdTU5Q0IgSlNPTiBcdTVCNTdcdTdCMjZcdTRFMzJcdTMwMDJcclxuICogQHJldHVybnMgXHU1M0MyXHU2NTcwXHU1QkY5XHU4QzYxXHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiBwYXJzZUFyZ3MocmF3OiBzdHJpbmcpOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiB7XHJcbiAgdHJ5IHtcclxuICAgIGNvbnN0IHZhbHVlID0gSlNPTi5wYXJzZShyYXcpIGFzIHVua25vd25cclxuICAgIHJldHVybiB2YWx1ZSAmJiB0eXBlb2YgdmFsdWUgPT09ICdvYmplY3QnICYmICFBcnJheS5pc0FycmF5KHZhbHVlKSA/ICh2YWx1ZSBhcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPikgOiB7fVxyXG4gIH0gY2F0Y2gge1xyXG4gICAgcmV0dXJuIHt9XHJcbiAgfVxyXG59XHJcbiIsICIvLyBMdW1hIFx1MDBCNyBxcS1hZ2VudC1sb29wIFx1NTUyRlx1NEUwMFx1NUJGOVx1NTkxNlx1NTE2NVx1NTNFM1x1MzAwMlxuLy9cbi8vIFx1NjI4QVx1MzAwQ1x1NkQ4OFx1NjA2Rlx1OERFRlx1NzUzMSBcdTIxOTIgXHU0RTMyXHU4ODRDXHU5NjFGXHU1MjE3IFx1MjE5MiBcdTU5MUFcdThGNkVcdTZBMjFcdTU3OEIgKyBcdTVERTVcdTUxNzdcdTMwMERcdTg4QzVcdTYyMTBcdTRFMDBcdTRFMkFcdThGRDBcdTg4NENcdTY1RjZcdUZGMUFcbi8vICAgY29uc3QgYWdlbnQgPSBjcmVhdGVBZ2VudExvb3AoeyBwcm92aWRlciwgbGxtOiAoKSA9PiBjcmVhdGVIb3N0TGxtKC4uLikgfSlcbi8vICAgbW9jay5zZXRBZ2VudCgocmVjKSA9PiBhZ2VudC5oYW5kbGUocmVjKSlcbi8vIFx1OTc2Mlx1Njc3Rlx1OTAxQVx1OEZDNyByZWdpc3RlckFnZW50Um91dGVzIFx1OEJGQlx1NTNENiBzbmFwc2hvdCgpIFx1ODlDMlx1NUJERlx1NzNCMFx1NTczQVx1MzAwMlxuLy8gXHU3NkVFXHU1RjU1XHU1OTE2XHU5MEU4XHVGRjA4aG9zdC50cyAvIFx1OTc2Mlx1Njc3Rlx1RkYwOVx1NTNFQVx1NTE0MVx1OEJCOFx1NEVDRVx1NjcyQ1x1NjU4N1x1NEVGNlx1NUJGQ1x1NTE2NVx1MzAwMlxuXG5pbXBvcnQgeyBvcGVuQWdlbnRTdGF0ZSwgdHlwZSBQZW5kaW5nV2FrZSB9IGZyb20gJy4vcGVyc2lzdGVuY2UuanMnXG5pbXBvcnQgeyByZWNvdmVyQWdlbnQgfSBmcm9tICcuL3JlY292ZXJ5LmpzJ1xuaW1wb3J0IHR5cGUgeyBGZWVkUmVjb3JkIH0gZnJvbSAnLi4vcXEtbXNnLXN0b3JlL2luZGV4LmpzJ1xuaW1wb3J0IHR5cGUgeyBMbG1DbGllbnQgfSBmcm9tICcuL2xsbS5qcydcbmltcG9ydCB0eXBlIHsgQ2hhdFByb3ZpZGVyIH0gZnJvbSAnLi9wb3J0cy5qcydcbmltcG9ydCB7IGNyZWF0ZVNlcmlhbFF1ZXVlIH0gZnJvbSAnLi9xdWV1ZS5qcydcbmltcG9ydCB7IGNyZWF0ZVJvdXRlciB9IGZyb20gJy4vcm91dGVyLmpzJ1xuaW1wb3J0IHsgY3JlYXRlU2NoZWR1bGVyUnVubmVyIH0gZnJvbSAnLi9zY2hlZHVsZXIuanMnXG5pbXBvcnQgeyBydW5XYWtlIH0gZnJvbSAnLi9sb29wLmpzJ1xuaW1wb3J0IHsgaXNKb2JUZXJtaW5hbCB9IGZyb20gJy4vc3RvcmUuanMnXG5pbXBvcnQgdHlwZSB7IEFnZW50RXZlbnQsIEFnZW50RXZlbnRLaW5kLCBBZ2VudFNuYXBzaG90LCBXYWtlQ2F1c2UgfSBmcm9tICcuL3R5cGVzLmpzJ1xuXG4vLyBcdTc2RUVcdTVGNTVcdTU5MTZcdTkwRThcdTUzRUFcdTRFQ0VcdThGRDlcdTkxQ0NcdTVCRkNcdTUxNjVcdUZGMUFcdThGRDBcdTg4NENcdTY1RjZcdTVERTVcdTUzODIgKyBIVFRQIFx1OERFRlx1NzUzMSArIFx1NTE3M1x1OTUyRVx1N0M3Qlx1NTc4Qlx1MzAwMlxuZXhwb3J0IHsgcmVnaXN0ZXJBZ2VudFJvdXRlcyB9IGZyb20gJy4vcm91dGVzLmpzJ1xuZXhwb3J0IHR5cGUgeyBSZWdpc3RlckFnZW50Um91dGVzT3B0aW9ucyB9IGZyb20gJy4vcm91dGVzLmpzJ1xuZXhwb3J0IHsgY3JlYXRlSG9zdExsbSB9IGZyb20gJy4vbGxtLmpzJ1xuZXhwb3J0IHR5cGUgeyBIb3N0TGxtU2VydmljZSwgSG9zdERlZmF1bHRNb2RlbCwgTGxtQ2xpZW50IH0gZnJvbSAnLi9sbG0uanMnXG5leHBvcnQgdHlwZSB7IENoYXRQcm92aWRlciB9IGZyb20gJy4vcG9ydHMuanMnXG5leHBvcnQgdHlwZSB7XG4gIEFnZW50RXZlbnQsXG4gIEFnZW50RXZlbnRLaW5kLFxuICBBZ2VudFNuYXBzaG90LFxuICBKb2IsXG4gIEpvYlN0YXRlLFxuICBTY2hlZHVsZXIsXG4gIFNjaGVkdWxlclRyaWdnZXIsXG4gIFN1YnNjcmlwdGlvbixcbiAgU3Vic2NyaXB0aW9uVHJpZ2dlcixcbiAgVG9vbEV4ZWN1dGlvblJlc3VsdCxcbiAgV2F0Y2hTY29wZSxcbn0gZnJvbSAnLi90eXBlcy5qcydcblxuLyoqIFx1NEU4Qlx1NEVGNlx1NjVFNVx1NUZEN1x1NjcwMFx1NTkxQVx1NEZERFx1NzU1OVx1NTkxQVx1NUMxMVx1Njc2MVx1RkYwOFx1OTc2Mlx1Njc3Rlx1NTNFQVx1NUM1NVx1NzkzQVx1NjcwMFx1OEZEMVx1NEUwMFx1NkJCNVx1RkYwOVx1MzAwMiAqL1xuY29uc3QgTUFYX0VWRU5UUyA9IDIwMFxuXG4vKiogYWdlbnQgXHU4RkQwXHU4ODRDXHU2NUY2XHU1MjFCXHU1RUZBXHU1M0MyXHU2NTcwXHUzMDAyICovXG5leHBvcnQgaW50ZXJmYWNlIEFnZW50TG9vcE9wdGlvbnMge1xuICAvKiogUVEgXHU2MkJEXHU4QzYxXHVGRjA4bW9jayBcdTYyMTZcdTc3MUZcdTVCOUVcdTdGNTFcdTUxNzNcdUZGMDlcdTMwMDIgKi9cbiAgcHJvdmlkZXI6IENoYXRQcm92aWRlclxuICAvKiogXHU1M0Q2XHU2QTIxXHU1NzhCXHU1QkEyXHU2MjM3XHU3QUVGXHVGRjFCXHU2QkNGXHU2QjIxXHU1NTI0XHU5MTkyXHU3M0IwXHU1M0Q2XHVGRjBDXHU1QkJGXHU0RTNCXHU2NzBEXHU1MkExXHU1M0VGXHU4MEZEXHU1NDBFXHU2Q0U4XHU1MThDXHUzMDAyICovXG4gIGxsbTogKCkgPT4gTGxtQ2xpZW50XG4gIC8qKiBcdTY1RjZcdTk0OUZcdUZGMENcdTlFRDhcdThCQTQgRGF0ZS5ub3dcdTMwMDIgKi9cbiAgbm93PzogKCkgPT4gbnVtYmVyXG4gIC8qKiBcdTk4OURcdTU5MTZcdTY1RTVcdTVGRDdcdTUxRkFcdTUzRTNcdUZGMDhcdTVCQkZcdTRFM0IgbG9nZ2VyXHVGRjA5XHUzMDAyICovXG4gIGxvZz86IChsaW5lOiBzdHJpbmcpID0+IHZvaWRcbiAgLyoqIFx1NTM1NVx1NkIyMVx1NTUyNFx1OTE5Mlx1NjcwMFx1NTkxQVx1OEREMVx1NTFFMFx1OEY2RVx1RkYwQ1x1OUVEOFx1OEJBNCA2XHUzMDAyICovXG4gIHN0YXRlRmlsZT86IHN0cmluZ1xuICAvKiogQ29tcGxldGUgYXV0aG9yaXplZCBtZXNzYWdlIGhpc3Rvcnkgc2luY2UgdGhlIHByZXZpb3VzIHNlc3Npb24uICovXG4gIHJlY292ZXJ5TWVzc2FnZXM/OiAoKSA9PiBGZWVkUmVjb3JkW10gfCBQcm9taXNlPEZlZWRSZWNvcmRbXT5cbiAgbWF4Um91bmRzPzogbnVtYmVyXG59XG5cbi8qKiBhZ2VudCBcdThGRDBcdTg4NENcdTY1RjZcdTMwMDIgKi9cbmV4cG9ydCBpbnRlcmZhY2UgQWdlbnRMb29wIHtcbiAgLyoqIFx1NTkwNFx1NzQwNlx1NEUwMFx1Njc2MVx1NTIxQVx1ODQzRFx1NUU5M1x1NzY4NFx1NkQ4OFx1NjA2Rlx1RkYwOFx1NzUzMSBtb2NrIC8gXHU3RjUxXHU1MTczXHU1NkRFXHU4QzAzXHVGRjA5XHUzMDAyICovXG4gIGhhbmRsZShyZWM6IEZlZWRSZWNvcmQpOiB2b2lkXG4gIC8qKiBcdTVGNTNcdTUyNERcdTczQjBcdTU3M0FcdTVGRUJcdTcxNjdcdUZGMDhcdTk3NjJcdTY3N0ZcdThGNkVcdThCRTJcdTc1MjhcdUZGMDlcdTMwMDIgKi9cbiAgc25hcHNob3QoKTogQWdlbnRTbmFwc2hvdFxuICAvKiogXHU2RTA1XHU3QTdBXHU0RUZCXHU1MkExXHUzMDAxXHU4QkEyXHU5NjA1XHU0RTBFXHU0RThCXHU0RUY2XHVGRjA4XHU2NUU3XHU1NTI0XHU5MTkyXHU4MUVBXHU1MkE4XHU0RjVDXHU1RTlGXHVGRjA5XHUzMDAyICovXG4gIGNsb3NlKCk6IHZvaWRcbiAgcmVzZXQoKTogdm9pZFxuICBjYW5jZWxGb3JBY2NvdW50Q2hhbmdlKCk6IHZvaWRcbiAgLyoqIFx1N0FDQlx1NTM3M1x1NjhDMFx1NjdFNVx1NEUwMFx1NkIyMVx1NTIzMFx1NjcxRlx1NUI5QVx1NjVGNlx1RkYwOFx1NkQ0Qlx1OEJENVx1NzUyOFx1RkYxQlx1NkI2M1x1NUUzOFx1NzUzMVx1NTE4NVx1OTBFOFx1OEJBMVx1NjVGNlx1NTY2OFx1OUE3MVx1NTJBOFx1RkYwOVx1MzAwMiAqL1xuICB0aWNrU2NoZWR1bGVycygpOiB2b2lkXG4gIC8qKiBcdTdCNDlcdTVGNTNcdTUyNERcdTk2MUZcdTUyMTdcdThERDFcdTdBN0FcdUZGMDhcdTZENEJcdThCRDVcdTc1MjhcdUZGMDlcdTMwMDIgKi9cbiAgaWRsZSgpOiBQcm9taXNlPHZvaWQ+XG59XG5cbi8qKlxuICogXHU1RUZBXHU0RTAwXHU0RTJBIGFnZW50IFx1OEZEMFx1ODg0Q1x1NjVGNlx1MzAwMlxuICogQHBhcmFtIG9wdGlvbnMgXHU4OUMxIEFnZW50TG9vcE9wdGlvbnNcdTMwMDJcbiAqIEByZXR1cm5zIFx1OEZEMFx1ODg0Q1x1NjVGNlx1NUI5RVx1NEY4Qlx1MzAwMlxuICovXG5leHBvcnQgZnVuY3Rpb24gY3JlYXRlQWdlbnRMb29wKG9wdGlvbnM6IEFnZW50TG9vcE9wdGlvbnMpOiBBZ2VudExvb3Age1xuICBjb25zdCBub3cgPSBvcHRpb25zLm5vdyA/PyBEYXRlLm5vd1xuICBjb25zdCB7IHN0b3JlLCBwZW5kaW5nLCBzYXZlLCBhY2NlcHQsIHJlc3RvcmVkIH0gPSBvcGVuQWdlbnRTdGF0ZShvcHRpb25zLnN0YXRlRmlsZSwgbm93KVxuICBjb25zdCBxdWV1ZSA9IGNyZWF0ZVNlcmlhbFF1ZXVlKClcbiAgLyoqIFx1NjcwMFx1OEZEMVx1NkQzQlx1NTJBOFx1NjVFNVx1NUZEN1x1MzAwMiAqL1xuICBsZXQgZXZlbnRzOiBBZ2VudEV2ZW50W10gPSBbXVxuICAvKiogXHU2NUU1XHU1RkQ3XHU1RThGXHU1M0Y3XHUzMDAyICovXG4gIGxldCBzZXEgPSAwXG4gIC8qKiBcdTRFRTNcdTZCMjFcdUZGMUFyZXNldCBcdTY1RjYgKzFcdUZGMENcdTY1RTdcdTU1MjRcdTkxOTJcdTYzNkVcdTZCNjRcdTgxRUFcdTUyQThcdTRGNUNcdTVFOUZcdTMwMDIgKi9cbiAgbGV0IGdlbmVyYXRpb24gPSAwXG5cbiAgLyoqXG4gICAqIFx1OEJCMFx1NEUwMFx1Njc2MVx1NkQzQlx1NTJBOFx1NjVFNVx1NUZEN1x1RkYwOFx1NTQwQ1x1NjVGNlx1OEY2Q1x1N0VEOVx1NUJCRlx1NEUzQiBsb2dnZXJcdUZGMDlcdTMwMDJcbiAgICogQHBhcmFtIGtpbmQgXHU0RThCXHU0RUY2XHU3QzdCXHU1NzhCXHUzMDAyXG4gICAqIEBwYXJhbSB0ZXh0IFx1NjNDRlx1OEZGMFx1MzAwMlxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcbiAgICovXG4gIGZ1bmN0aW9uIGxvZyhraW5kOiBBZ2VudEV2ZW50S2luZCwgdGV4dDogc3RyaW5nKTogdm9pZCB7XG4gICAgc2VxICs9IDFcbiAgICBldmVudHMucHVzaCh7IHNlcSwgYXQ6IG5vdygpLCBraW5kLCB0ZXh0IH0pXG4gICAgaWYgKGV2ZW50cy5sZW5ndGggPiBNQVhfRVZFTlRTKSBldmVudHMgPSBldmVudHMuc2xpY2UoZXZlbnRzLmxlbmd0aCAtIE1BWF9FVkVOVFMpXG4gICAgb3B0aW9ucy5sb2c/LihgWyR7a2luZH1dICR7dGV4dH1gKVxuICB9XG5cbiAgLyoqXG4gICAqIFx1NjI4QVx1NEUwMFx1NkIyMVx1NTUyNFx1OTE5Mlx1NjM5Mlx1OEZEQlx1NEUzMlx1ODg0Q1x1OTYxRlx1NTIxN1x1RkYxQnJlc2V0IFx1NEU0Qlx1NTQwRVx1NjM5Mlx1OTYxRlx1NzY4NFx1NjVFN1x1NTUyNFx1OTE5Mlx1NzZGNFx1NjNBNVx1NEUyMlx1NUYwM1x1MzAwMlxuICAgKiBAcGFyYW0gd2FrZSBcdTU1MjRcdTkxOTJcdTY3NjVcdTZFOTBcdTMwMDJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXG4gICAqL1xuICBsZXQgcm91dGluZzogUGVuZGluZ1dha2VbXSB8IG51bGwgPSBudWxsXG4gIGZ1bmN0aW9uIGRpc3BhdGNoKHdha2U6IFdha2VDYXVzZSk6IHZvaWQge1xuICAgIGNvbnN0IGVudHJ5ID0geyB3YWtlLCBzdGFydGVkOiBmYWxzZSB9XG4gICAgcGVuZGluZy5wdXNoKGVudHJ5KVxuICAgIGlmIChyb3V0aW5nKSB7XG4gICAgICByb3V0aW5nLnB1c2goZW50cnkpXG4gICAgICByZXR1cm5cbiAgICB9XG4gICAgc2F2ZSgpXG4gICAgZW5xdWV1ZShlbnRyeSlcbiAgfVxuXG4gIGZ1bmN0aW9uIGVucXVldWUoZW50cnk6IFBlbmRpbmdXYWtlKTogdm9pZCB7XG4gICAgY29uc3Qgd2FrZSA9IGVudHJ5Lndha2VcbiAgICBjb25zdCBnZW4gPSBnZW5lcmF0aW9uXG4gICAgcXVldWUucHVzaChhc3luYyAoKSA9PiB7XG4gICAgICBpZiAoZ2VuICE9PSBnZW5lcmF0aW9uKSByZXR1cm5cbiAgICAgIGVudHJ5LnN0YXJ0ZWQgPSB0cnVlXG4gICAgICBzYXZlKClcbiAgICAgIHRyeSB7XG4gICAgICAgIGF3YWl0IHJ1bldha2UoXG4gICAgICAgICAge1xuICAgICAgICAgICAgcHJvdmlkZXI6IG9wdGlvbnMucHJvdmlkZXIsXG4gICAgICAgICAgICBzdG9yZSxcbiAgICAgICAgICAgIGxsbTogb3B0aW9ucy5sbG0sXG4gICAgICAgICAgICBub3csXG4gICAgICAgICAgICBtYXhSb3VuZHM6IG9wdGlvbnMubWF4Um91bmRzLFxuICAgICAgICAgICAgY2hlY2twb2ludDogc2F2ZSxcbiAgICAgICAgICAgIGFsaXZlOiAoKSA9PiBnZW4gPT09IGdlbmVyYXRpb24sXG4gICAgICAgICAgICBsb2csXG4gICAgICAgICAgfSxcbiAgICAgICAgICB3YWtlLFxuICAgICAgICApXG4gICAgICB9IGNhdGNoIChlcnJvcikge1xuICAgICAgICBsb2coJ2Vycm9yJywgYGFnZW50IFx1OEZEMFx1ODg0Q1x1NTkzMVx1OEQyNVx1RkYxQSR7ZXJyb3IgaW5zdGFuY2VvZiBFcnJvciA/IGVycm9yLm1lc3NhZ2UgOiBTdHJpbmcoZXJyb3IpfWApXG4gICAgICB9IGZpbmFsbHkge1xuICAgICAgICAvLyBcdTU1MjRcdTkxOTJcdTkxQ0NcdTc2ODRcdTVERTVcdTUxNzdcdTUzRUZcdTgwRkRcdTY1QjBcdTVFRkEgLyBcdTUzRDZcdTZEODggLyBcdTY1MzlcdTRFODZcdTVCOUFcdTY1RjZcdUZGMENcdTU1MjRcdTkxOTJcdTdFRDNcdTY3NUZcdTU0MEVcdTkxQ0RcdTY1QjBcdTRFMEFcdTVGMjZcdUZGMDhcdTU0MjZcdTUyMTlcdTY1QjBcdTVCOUFcdTY1RjZcdTZDMzhcdThGRENcdTdCNDlcdTRFMERcdTUyMzAgdGlja1x1RkYwOVxuICAgICAgICBpZiAoZ2VuID09PSBnZW5lcmF0aW9uKSB7XG4gICAgICAgICAgcGVuZGluZy5zcGxpY2UocGVuZGluZy5pbmRleE9mKGVudHJ5KSwgMSlcbiAgICAgICAgICBzYXZlKClcbiAgICAgICAgICBzY2hlZHVsZXJSdW5uZXIucmVmcmVzaCgpXG4gICAgICAgIH1cbiAgICAgIH1cbiAgICB9KVxuICB9XG5cbiAgY29uc3Qgcm91dGVyID0gY3JlYXRlUm91dGVyKHsgcHJvdmlkZXI6IG9wdGlvbnMucHJvdmlkZXIsIHN0b3JlLCBub3csIGRpc3BhdGNoLCBsb2cgfSlcbiAgY29uc3Qgc2NoZWR1bGVyUnVubmVyID0gY3JlYXRlU2NoZWR1bGVyUnVubmVyKHsgc3RvcmUsIG5vdywgZGlzcGF0Y2gsIGxvZyB9KVxuICBmdW5jdGlvbiBoYW5kbGUocmVjOiBGZWVkUmVjb3JkKTogdm9pZCB7XG4gICAgaWYgKCFhY2NlcHQocmVjKSkgcmV0dXJuXG4gICAgY29uc3QgZW50cmllczogUGVuZGluZ1dha2VbXSA9IFtdXG4gICAgcm91dGluZyA9IGVudHJpZXNcbiAgICB0cnkge1xuICAgICAgcm91dGVyLmhhbmRsZShyZWMpXG4gICAgICBzYXZlKClcbiAgICB9IGZpbmFsbHkge1xuICAgICAgcm91dGluZyA9IG51bGxcbiAgICB9XG4gICAgZm9yIChjb25zdCBlbnRyeSBvZiBlbnRyaWVzKSBlbnF1ZXVlKGVudHJ5KVxuICB9XG5cbiAgbGV0IGNsb3NlZCA9IGZhbHNlXG4gIGxldCByZWNvdmVyaW5nID0gcmVzdG9yZWRcbiAgY29uc3QgYXJyaXZpbmc6IEZlZWRSZWNvcmRbXSA9IFtdXG4gIGNvbnN0IHJlY292ZXJ5R2VuZXJhdGlvbiA9IGdlbmVyYXRpb25cbiAgY29uc3QgcmVjb3ZlcnkgPSByZXN0b3JlZCA/IHJlY292ZXJBZ2VudCh7XG4gICAgcGVuZGluZywgYXJyaXZpbmcsIHN0b3JlLCBub3csIGVucXVldWUsIGhhbmRsZSwgbG9nLCBzYXZlLFxuICAgIGlkbGU6IHF1ZXVlLmlkbGUsXG4gICAgYWxpdmU6ICgpID0+ICFjbG9zZWQgJiYgZ2VuZXJhdGlvbiA9PT0gcmVjb3ZlcnlHZW5lcmF0aW9uLFxuICAgIGhpc3RvcnlTaW5jZVNodXRkb3duOiBvcHRpb25zLnJlY292ZXJ5TWVzc2FnZXMsXG4gICAgcmVzdW1lKCkge1xuICAgICAgcmVjb3ZlcmluZyA9IGZhbHNlXG4gICAgICBzY2hlZHVsZXJSdW5uZXIuc3RhcnQoKVxuICAgIH0sXG4gIH0pLmNhdGNoKChlcnJvcikgPT4ge1xuICAgIGxvZygnZXJyb3InLCBgXHU2MDYyXHU1OTBEXHU2NzJBXHU1QjhDXHU2MjEwXHVGRjBDXHU1QjlBXHU2NUY2XHU0RkREXHU2MzAxXHU2NjgyXHU1MDVDXHVGRjFBJHtTdHJpbmcoZXJyb3IpfWApXG4gIH0pIDogUHJvbWlzZS5yZXNvbHZlKHNjaGVkdWxlclJ1bm5lci5zdGFydCgpKVxuXG4gIHJldHVybiB7XG4gICAgaGFuZGxlKHJlYykge1xuICAgICAgaWYgKGNsb3NlZCkgcmV0dXJuXG4gICAgICBpZiAocmVjb3ZlcmluZykgYXJyaXZpbmcucHVzaChyZWMpXG4gICAgICBlbHNlIGhhbmRsZShyZWMpXG4gICAgfSxcbiAgICBjbG9zZSgpIHtcbiAgICAgIGNsb3NlZCA9IHRydWVcbiAgICAgIGdlbmVyYXRpb24gKz0gMVxuICAgICAgc2NoZWR1bGVyUnVubmVyLnN0b3AoKVxuICAgIH0sXG5cbiAgICBzbmFwc2hvdCgpIHtcbiAgICAgIHJldHVybiB7XG4gICAgICAgIGJ1c3k6IHF1ZXVlLnNpemUoKSA+IDAsXG4gICAgICAgIHF1ZXVlOiBxdWV1ZS5zaXplKCksXG4gICAgICAgIGpvYnM6IHN0b3JlLmpvYnMoKSxcbiAgICAgICAgc3Vic2NyaXB0aW9uczogc3RvcmUuc3Vic2NyaXB0aW9ucygpLFxuICAgICAgICBzY2hlZHVsZXJzOiBzdG9yZS5zY2hlZHVsZXJzKCksXG4gICAgICAgIGV2ZW50czogZXZlbnRzLnNsaWNlKCksXG4gICAgICB9XG4gICAgfSxcblxuICAgIGNhbmNlbEZvckFjY291bnRDaGFuZ2UoKSB7XG4gICAgICBnZW5lcmF0aW9uICs9IDFcbiAgICAgIHJlY292ZXJpbmcgPSBmYWxzZVxuICAgICAgYXJyaXZpbmcubGVuZ3RoID0gMFxuICAgICAgcGVuZGluZy5sZW5ndGggPSAwXG4gICAgICBmb3IgKGNvbnN0IGpvYiBvZiBzdG9yZS5qb2JzKCkpIHtcbiAgICAgICAgaWYgKCFpc0pvYlRlcm1pbmFsKGpvYi5zdGF0ZSkpIHN0b3JlLnVwZGF0ZUpvYihqb2IuaWQsIHsgc3RhdGU6ICdzdG9wcGVkJyB9KVxuICAgICAgfVxuICAgICAgc2F2ZSgpXG4gICAgICBzY2hlZHVsZXJSdW5uZXIuc3RhcnQoKVxuICAgICAgbG9nKCdzdG9wJywgJ1FRIFx1OEQyNlx1NTNGN1x1NURGMlx1NTNEOFx1NjZGNFx1RkYwQ1x1NjVFN1x1NEVGQlx1NTJBMVx1NURGMlx1NTNENlx1NkQ4OCcpXG4gICAgfSxcblxuICAgIHJlc2V0KCkge1xuICAgICAgZ2VuZXJhdGlvbiArPSAxXG4gICAgICBzY2hlZHVsZXJSdW5uZXIuc3RvcCgpXG4gICAgICByZWNvdmVyaW5nID0gZmFsc2VcbiAgICAgIGFycml2aW5nLmxlbmd0aCA9IDBcbiAgICAgIHN0b3JlLnJlc2V0KClcbiAgICAgIHBlbmRpbmcubGVuZ3RoID0gMFxuICAgICAgc2F2ZSgpXG4gICAgICBldmVudHMgPSBbXVxuICAgICAgc2NoZWR1bGVyUnVubmVyLnN0YXJ0KClcbiAgICAgIGxvZygnc3RvcCcsICdcdTVERjJcdTkxQ0RcdTdGNkUgYWdlbnQgXHU3MkI2XHU2MDAxXHVGRjA4XHU0RUZCXHU1MkExIC8gXHU4QkEyXHU5NjA1IC8gXHU1QjlBXHU2NUY2IC8gXHU2NUU1XHU1RkQ3XHVGRjA5JylcbiAgICB9LFxuXG4gICAgdGlja1NjaGVkdWxlcnMoKSB7XG4gICAgICBpZiAoIXJlY292ZXJpbmcgJiYgIWNsb3NlZCkgc2NoZWR1bGVyUnVubmVyLnRpY2soKVxuICAgIH0sXG5cbiAgICBpZGxlKCkge1xuICAgICAgcmV0dXJuIHJlY292ZXJ5LnRoZW4oKCkgPT4gcXVldWUuaWRsZSgpKVxuICAgIH0sXG4gIH1cbn1cbiIsICIvLyBMdW1hIFx1MDBCNyBcdTRGMUFcdThCRERcdThCRkJcdTUxOTlcdTY3NDNcdTk2NTBcdUZGMDhcdTY3MkNcdTVDNDJcdTRFMERcdTRGOURcdThENTZcdTRFRkJcdTRGNTUgRFNIIC8gT25lQm90IFx1NEVFM1x1NzgwMVx1RkYwOVxyXG4vL1xyXG4vLyBcdThCQkVcdThCQTFcdTg5QzFcdTMwMEFRUSBcdTZEODhcdTYwNkZcdTYzQTVcdTY1MzZcdTRFMEVcdTVCNThcdTUwQThcdTY3M0FcdTUyMzZcdTMwMEJcdTAwQTdcdTRFOENcdUZGMUFcdTZCQ0ZcdTRFMkFcdTRGMUFcdThCRERcdTRFMjRcdTRFMkFcdTcyRUNcdTdBQ0JcdTVGMDBcdTUxNzNcdUZGMENcclxuLy8gICBcdThCRkJcdTY3NDNcdTk2NTAgPSBcdTUxNDFcdThCQjhcdTYzQTVcdTY1MzZcdTMwMDFcdTVCNThcdTUwQThcdTMwMDFcdTZEODhcdThEMzlcdThCRTVcdTRGMUFcdThCRERcdTc2ODRcdTZEODhcdTYwNkZcdUZGMDhcdTRFOEJcdTRFRjZcdTUxNjVcdTUzRTNcdTdCMkNcdTRFMDBcdTkwNTNcdTk1RjhcdUZGMENcdTdCQTFcdTUyMzBcdTg0M0RcdTc2RDhcdUZGMDlcdUZGMUJcclxuLy8gICBcdTUxOTlcdTY3NDNcdTk2NTAgPSBcdTUxNDFcdThCQjhcdTU0MTFcdThCRTVcdTRGMUFcdThCRERcdTUzRDFcdTkwMDFcdTRFRkJcdTRGNTVcdTUxODVcdTVCQjlcdUZGMDhcdTYyOTVcdTkwMTJcdTVDNDJcdTU1MkZcdTRFMDBcdTUxRkFcdTUzRTNcdTY4QzBcdTY3RTVcdUZGMDlcdTMwMDJcclxuLy9cclxuLy8gXHU0RTA5XHU2NzYxXHU3ODZDXHU4OUM0XHU1MjE5XHVGRjFBXHJcbi8vICAgMS4gXHU0RTNCXHU0RUJBXHU3OUMxXHU4MDRBXHU2MDUyXHU0RTNBXHU4QkZCICsgXHU1MTk5XHVGRjBDXHU3NTMxXHU0RUUzXHU3ODAxXHU3N0VEXHU4REVGXHU0RkREXHU4QkMxXHVGRjBDXHU0RTBEXHU1MTk5XHU4RkRCIGFjY2Vzcy5qc29uXHVGRjA4XHU5NjkwXHU3OUMxXHU5NzYyXHU2NzAwXHU1QzBGXHVGRjA5XHVGRjFCXHJcbi8vICAgMi4gXHU2NzQzXHU5NjUwXHU0RTAwXHU1RjhCXHU2N0U1XHU1MTg1XHU1QjU4XHU3MEVEXHU4ODY4XHVGRjBDXHU2QkNGXHU2QjIxXHU3M0IwXHU2N0U1XHU1RjUzXHU0RTBCXHU1MDNDXHVGRjBDXHU0RTBEXHU3RjEzXHU1QjU4XHU1MjI0XHU1QjlBXHU3RUQzXHU2NzlDXHVGRjA4XHU2NEE0XHU5NTAwXHU3QUNCXHU1MzczXHU3NTFGXHU2NTQ4XHVGRjA5XHVGRjFCXHJcbi8vICAgMy4gXHU1M0VBXHU2NzA5IGZhbHNlIFx1MjE5MiB0cnVlIC8gdHJ1ZSBcdTIxOTIgZmFsc2UgXHU2MjREXHU3Qjk3XHU1M0Q4XHU2NkY0XHVGRjBDXHU5MUNEXHU1OTBEXHU2Mzg4XHU0RTg4XHU0RTBEXHU5MUNEXHU1MTk5XHU2NTg3XHU0RUY2XHUzMDAyXHJcblxyXG5pbXBvcnQgeyBleGlzdHNTeW5jIH0gZnJvbSAnbm9kZTpmcydcclxuaW1wb3J0IHsgam9pbiB9IGZyb20gJ25vZGU6cGF0aCdcclxuXHJcbmltcG9ydCB0eXBlIHsgTG9nU2luayB9IGZyb20gJy4uL2NvcmUvbG9nZ2VyLmpzJ1xyXG5pbXBvcnQgeyBkYXRhRGlyIGFzIGx1bWFEYXRhRGlyLCByZWFkSnNvbiwgd3JpdGVKc29uIH0gZnJvbSAnLi4vY29yZS9zdG9yZS5qcydcclxuXHJcbi8qKiBcdTRFMDBcdTRFMkFcdTRGMUFcdThCRERcdTc2ODRcdTY3NDNcdTk2NTBcdThCQjBcdTVGNTVcdUZGMDhhY2Nlc3MuanNvbiBcdTc2ODRcdTRFMDBcdTY4M0NcdUZGMDlcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBDaGF0UGVybXMge1xyXG4gIC8qKiBcdThCRkJcdTY3NDNcdTk2NTBcdUZGMUFcdTUxNDFcdThCQjhcdTYzQTVcdTY1MzZcdTMwMDFcdTVCNThcdTUwQThcdTMwMDFcdTZEODhcdThEMzlcdThCRTVcdTRGMUFcdThCRERcdTc2ODRcdTZEODhcdTYwNkZcdTMwMDIgKi9cclxuICByZWFkOiBib29sZWFuXHJcbiAgLyoqIFx1NTE5OVx1Njc0M1x1OTY1MFx1RkYxQVx1NTE0MVx1OEJCOFx1NTQxMVx1OEJFNVx1NEYxQVx1OEJERFx1NTNEMVx1OTAwMVx1NEVGQlx1NEY1NVx1NTE4NVx1NUJCOVx1MzAwMiAqL1xyXG4gIHdyaXRlOiBib29sZWFuXHJcbiAgLyoqIFx1OEJGQlx1Njc0M1x1OTY1MFx1NjM4OFx1NEU4OFx1NjVGNlx1NTIzQlx1RkYwOG1zXHVGRjA5XHVGRjBDXHU1Mzg2XHU1M0YyXHU1NkRFXHU4ODY1XHU3Njg0XHU4RDc3XHU3MEI5XHU1MjI0XHU1QjlBXHU3NTI4XHVGRjFCXHU0RUNFXHU2NzJBXHU2Mzg4XHU0RTg4XHU0RTNBIG51bGxcdTMwMDIgKi9cclxuICByZWFkR3JhbnRlZEF0OiBudW1iZXIgfCBudWxsXHJcbiAgLyoqIFx1NTE5OVx1Njc0M1x1OTY1MFx1NjM4OFx1NEU4OFx1NjVGNlx1NTIzQlx1RkYwOG1zXHVGRjA5XHUzMDAyICovXHJcbiAgd3JpdGVHcmFudGVkQXQ6IG51bWJlciB8IG51bGxcclxuICAvKiogXHU4QkZCXHU2NzQzXHU5NjUwXHU2NEE0XHU5NTAwXHU2NUY2XHU1MjNCXHVGRjA4bXNcdUZGMDlcdUZGMENcdTc1MjhcdTY3NjVcdTg5RTNcdTkxQ0FcdTMwMENcdThGRDlcdTZCQjVcdTY1RjZcdTk1RjRcdTRFM0FcdTRFQzBcdTRFNDhcdTZDQTFcdTY3MDlcdThCRTVcdTRGMUFcdThCRERcdTc2ODRcdTZEODhcdTYwNkZcdTMwMERcdTMwMDIgKi9cclxuICByZXZva2VkUmVhZEF0OiBudW1iZXIgfCBudWxsXHJcbiAgLyoqIFx1NTE5OVx1Njc0M1x1OTY1MFx1NjRBNFx1OTUwMFx1NjVGNlx1NTIzQlx1RkYwOG1zXHVGRjA5XHUzMDAyICovXHJcbiAgcmV2b2tlZFdyaXRlQXQ6IG51bWJlciB8IG51bGxcclxufVxyXG5cclxuLyoqIFx1Njc0M1x1OTY1MFx1NTFGQVx1NTNFM1x1RkYxQVx1NEU4Qlx1NEVGNlx1NTE2NVx1NTNFM1x1NEUwRVx1NjI5NVx1OTAxMlx1NUM0Mlx1NTNFQVx1NzUyOFx1OEZEOVx1NTFFMFx1NEUyQVx1NjVCOVx1NkNENVx1RkYwQ1x1NEUwRFx1NzhCMFx1NUI1OFx1NTBBOFx1N0VDNlx1ODI4Mlx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIEFjY2Vzc1N0b3JlIHtcclxuICAvKiogXHU4QkU1XHU0RjFBXHU4QkREXHU3M0IwXHU1NzI4XHU4MEZEXHU0RTBEXHU4MEZEXHU4QkZCXHVGRjA4XHU0RTNCXHU0RUJBXHU3OUMxXHU4MDRBXHU2MDUyXHU0RTNBIHRydWVcdUZGMDlcdTMwMDIgKi9cclxuICBjYW5SZWFkKGNoYXRJZDogc3RyaW5nKTogYm9vbGVhblxyXG4gIC8qKiBcdThCRTVcdTRGMUFcdThCRERcdTczQjBcdTU3MjhcdTgwRkRcdTRFMERcdTgwRkRcdTUxOTlcdUZGMDhcdTRFM0JcdTRFQkFcdTc5QzFcdTgwNEFcdTYwNTJcdTRFM0EgdHJ1ZVx1RkYwOVx1MzAwMiAqL1xyXG4gIGNhbldyaXRlKGNoYXRJZDogc3RyaW5nKTogYm9vbGVhblxyXG4gIC8qKiBcdTYzODhcdTRFODhcdThCRkJcdTY3NDNcdTk2NTBcdUZGMUJcdThGRDRcdTU2REVcdTY2MkZcdTU0MjZcdTc3MUZcdTc2ODRcdTUzRDFcdTc1MUZcdTRFODYgZmFsc2UgXHUyMTkyIHRydWVcdUZGMDhcdTU2REVcdTg4NjVcdTk2MUZcdTUyMTdcdTk3NjBcdTVCODNcdTg5RTZcdTUzRDFcdUZGMDlcdTMwMDIgKi9cclxuICBncmFudFJlYWQoY2hhdElkOiBzdHJpbmcpOiB7IGNoYW5nZWQ6IGJvb2xlYW4gfVxyXG4gIC8qKiBcdTY0QTRcdTk1MDBcdThCRkJcdTY3NDNcdTk2NTBcdUZGMDhcdTVERjJcdTVCNThcdTY1NzBcdTYzNkVcdTRGRERcdTc1NTlcdUZGMENcdTUzRUFcdTY2MkZcdTUwNUNcdTZCNjJcdTYzQTVcdTY1MzZcdTRFMEVcdTZEODhcdThEMzlcdUZGMDlcdTMwMDIgKi9cclxuICByZXZva2VSZWFkKGNoYXRJZDogc3RyaW5nKTogeyBjaGFuZ2VkOiBib29sZWFuIH1cclxuICAvKiogXHU2Mzg4XHU0RTg4XHU1MTk5XHU2NzQzXHU5NjUwXHUzMDAyICovXHJcbiAgZ3JhbnRXcml0ZShjaGF0SWQ6IHN0cmluZyk6IHsgY2hhbmdlZDogYm9vbGVhbiB9XHJcbiAgLyoqIFx1NjRBNFx1OTUwMFx1NTE5OVx1Njc0M1x1OTY1MFx1RkYwOFx1N0FDQlx1NTM3M1x1NzUxRlx1NjU0OFx1RkYwQ1x1NjI5NVx1OTAxMlx1NUM0Mlx1NEUwQlx1NkIyMVx1NjhDMFx1NjdFNVx1NUMzMVx1NjJEMlx1RkYwOVx1MzAwMiAqL1xyXG4gIHJldm9rZVdyaXRlKGNoYXRJZDogc3RyaW5nKTogeyBjaGFuZ2VkOiBib29sZWFuIH1cclxuICAvKiogXHU1MjE3XHU1MUZBXHU2MjQwXHU2NzA5XHU4NDNEXHU4RkM3XHU3NkQ4XHU3Njg0XHU0RjFBXHU4QkREXHU2NzQzXHU5NjUwXHVGRjA4XHU0RTBEXHU1NDJCXHU0RTNCXHU0RUJBXHU3OUMxXHU4MDRBXHVGRjA5XHVGRjBDXHU2MzA5IGNoYXRJZCBcdTYzOTJcdTVFOEZcdTMwMDIgKi9cclxuICBsaXN0KCk6IEFycmF5PHsgY2hhdElkOiBzdHJpbmcgfSAmIENoYXRQZXJtcz5cclxuICAvKiogXHU0RTNCXHU0RUJBXHU3OUMxXHU4MDRBXHU3Njg0XHU0RjFBXHU4QkREIGlkXHVGRjA4XHU1RjYyXHU1OTgyIHByaXZhdGU6MTAwMDFcdUZGMDlcdUZGMUJcdTZDQTFcdTkxNERcdTRFM0JcdTRFQkFcdTUzRjdcdTY1RjZcdTRFM0FcdTdBN0FcdTRFMzJcdTMwMDIgKi9cclxuICBvd25lckNoYXRJZCgpOiBzdHJpbmdcclxufVxyXG5cclxuLyoqIFx1NTIxQlx1NUVGQVx1Njc0M1x1OTY1MFx1ODg2OFx1NjI0MFx1OTcwMFx1NzY4NFx1NEY5RFx1OEQ1Nlx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIEFjY2Vzc09wdGlvbnMge1xyXG4gIC8qKiBcdTY1NzBcdTYzNkVcdTc2RUVcdTVGNTVcdUZGMUJcdTRFMERcdTRGMjBcdTUyMTlcdTc1Mjggc3RvcmUudHMgXHU3Njg0IGRhdGFEaXIoKVx1RkYwOFx1NTNENyBMVU1BX0RBVEFfRElSIFx1NUY3MVx1NTRDRFx1RkYwOVx1MzAwMiAqL1xyXG4gIGRhdGFEaXI/OiBzdHJpbmdcclxuICAvKiogXHU0RTNCXHU0RUJBIFFRIFx1NTNGN1x1RkYwOFx1Njc2NVx1ODFFQVx1OTE0RFx1N0Y2RVx1RkYwOVx1RkYxQlx1NEUzQVx1N0E3QVx1NjVGNlx1NEUwRFx1NTA1QVx1MzAwQ1x1NEUzQlx1NEVCQVx1NzlDMVx1ODA0QVx1NjA1Mlx1OEJGQlx1NTE5OVx1MzAwRFx1NzdFRFx1OERFRlx1MzAwMlxyXG4gICAqICBcdTRGMjBcdTUxRkRcdTY1NzBcdTY1RjZcdTZCQ0ZcdTZCMjFcdTczQjBcdTUzRDZcdUZGMDhcdTk3NjJcdTY3N0ZcdTY1MzlcdTUzRjdcdTU0MEVcdTdBQ0JcdTUzNzNcdTc1MUZcdTY1NDhcdUZGMENcdTRFMEUgUG9saWN5IFx1NzBFRFx1NzUxRlx1NjU0OFx1NTNFM1x1NUY4NFx1NEUwMFx1ODFGNFx1RkYwOVx1MzAwMiAqL1xyXG4gIG93bmVyVWluOiBzdHJpbmcgfCAoKCkgPT4gc3RyaW5nKVxyXG4gIC8qKiBcdTUzRDZcdTVGNTNcdTUyNERcdTY1RjZcdTUyM0JcdUZGMENcdTlFRDhcdThCQTQgRGF0ZS5ub3dcdUZGMUJcdTZENEJcdThCRDVcdTZDRThcdTUxNjVcdTUwNDdcdTY1RjZcdTk0OUZcdTMwMDIgKi9cclxuICBub3c/OiAoKSA9PiBudW1iZXJcclxuICAvKiogXHU2NUU1XHU1RkQ3XHU1MUZBXHU1M0UzXHVGRjFCYWNjZXNzLmpzb24gXHU1NzRGXHU2Mzg5XHU2NUY2XHU1NzI4XHU4RkQ5XHU5MUNDXHU1NDRBXHU4QjY2XHUzMDAyICovXHJcbiAgbG9nPzogTG9nU2lua1xyXG59XHJcblxyXG4vKiogXHU2NTg3XHU0RUY2XHU1NDBEXHVGRjFBXHU2NzQzXHU5NjUwXHU4NDNEXHU1NzI4XHU2NTcwXHU2MzZFXHU3NkVFXHU1RjU1XHU0RTBCXHU3Njg0IGFjY2Vzcy5qc29uXHUzMDAyICovXHJcbmNvbnN0IEFDQ0VTU19GSUxFID0gJ2FjY2Vzcy5qc29uJ1xyXG5cclxuLyoqIFx1NjU4N1x1NEVGNlx1NTE4NVx1NUJCOVx1NUY2Mlx1NzJCNlx1RkYxQVx1NTNFQVx1NjcwOSBjaGF0cyBcdTRFMDBcdTVDNDJcdUZGMENpZCBcdTVGNjJcdTU5ODIgJ2dyb3VwOjEyMycgLyAncHJpdmF0ZTo3ODknXHUzMDAyICovXHJcbmludGVyZmFjZSBBY2Nlc3NGaWxlIHtcclxuICBjaGF0czogUmVjb3JkPHN0cmluZywgdW5rbm93bj5cclxufVxyXG5cclxuLyoqXHJcbiAqIFx1OTAyMFx1NEUwMFx1NEVGRFx1N0E3QVx1Njc0M1x1OTY1MFx1RkYxQVx1OEJGQlx1NTE5OVx1OTBGRFx1NTE3M1x1MzAwMVx1NTZEQlx1NEUyQVx1NjVGNlx1NTIzQlx1OTBGRFx1N0E3QVx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTY1QjBcdTc2ODRcdTY3NDNcdTk2NTBcdTVCRjlcdThDNjFcdUZGMDhcdTZCQ0ZcdTZCMjFcdThDMDNcdTc1MjhcdTkwRkRcdTY2MkZcdTY1QjBcdTVCOUVcdTRGOEJcdUZGMENcdTkwN0ZcdTUxNERcdTUxNzFcdTRFQUJcdTVGMTVcdTc1MjhcdUZGMDlcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIGVtcHR5UGVybXMoKTogQ2hhdFBlcm1zIHtcclxuICByZXR1cm4ge1xyXG4gICAgcmVhZDogZmFsc2UsXHJcbiAgICB3cml0ZTogZmFsc2UsXHJcbiAgICByZWFkR3JhbnRlZEF0OiBudWxsLFxyXG4gICAgd3JpdGVHcmFudGVkQXQ6IG51bGwsXHJcbiAgICByZXZva2VkUmVhZEF0OiBudWxsLFxyXG4gICAgcmV2b2tlZFdyaXRlQXQ6IG51bGwsXHJcbiAgfVxyXG59XHJcblxyXG4vKipcclxuICogXHU2MjhBXHU2NzJBXHU3N0U1XHU1MDNDXHU2NTM2XHU3QTg0XHU2MjEwXHU2QkVCXHU3OUQyXHU2NUY2XHU5NUY0XHU2MjMzXHVGRjA4XHU1M0VBXHU4QkE0XHU2NzA5XHU5NjUwXHU2NTcwXHU1QjU3XHVGRjBDXHU1MTc2XHU0RjU5XHU1RjUzIG51bGxcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIHZhbHVlIFx1NjU4N1x1NEVGNlx1OTFDQ1x1OEJGQlx1NTIzMFx1NzY4NFx1NTM5Rlx1NTlDQlx1NTAzQ1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTUzRUZcdTc1MjhcdTc2ODRcdTY1RjZcdTk1RjRcdTYyMzNcdTYyMTYgbnVsbFx1MzAwMlxyXG4gKi9cclxuZnVuY3Rpb24gYXNUaW1lKHZhbHVlOiB1bmtub3duKTogbnVtYmVyIHwgbnVsbCB7XHJcbiAgcmV0dXJuIHR5cGVvZiB2YWx1ZSA9PT0gJ251bWJlcicgJiYgTnVtYmVyLmlzRmluaXRlKHZhbHVlKSA/IHZhbHVlIDogbnVsbFxyXG59XHJcblxyXG4vKipcclxuICogXHU2MjhBXHU2NTg3XHU0RUY2XHU5MUNDXHU3Njg0XHU0RTAwXHU2ODNDXHU2NTM2XHU3QTg0XHU2MjEwIENoYXRQZXJtc1x1RkYwQ1x1NUI1N1x1NkJCNVx1N0M3Qlx1NTc4Qlx1NEUwRFx1NUJGOVx1NEUwMFx1NUY4Qlx1NjMwOVx1OUVEOFx1OEJBNFx1NTAzQ1x1MzAwMlxyXG4gKiBAcGFyYW0gcmF3IGFjY2Vzcy5qc29uIFx1OTFDQ1x1NTM1NVx1NEUyQVx1NEYxQVx1OEJERFx1NzY4NFx1NTM5Rlx1NTlDQlx1NTAzQ1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTY1MzZcdTdBODRcdTU0MEVcdTc2ODRcdTY3NDNcdTk2NTBcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIG5vcm1hbGl6ZVBlcm1zKHJhdzogdW5rbm93bik6IENoYXRQZXJtcyB7XHJcbiAgY29uc3Qgc3JjID0gKHJhdyAmJiB0eXBlb2YgcmF3ID09PSAnb2JqZWN0JyA/IHJhdyA6IHt9KSBhcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPlxyXG4gIHJldHVybiB7XHJcbiAgICByZWFkOiBzcmMucmVhZCA9PT0gdHJ1ZSxcclxuICAgIHdyaXRlOiBzcmMud3JpdGUgPT09IHRydWUsXHJcbiAgICByZWFkR3JhbnRlZEF0OiBhc1RpbWUoc3JjLnJlYWRHcmFudGVkQXQpLFxyXG4gICAgd3JpdGVHcmFudGVkQXQ6IGFzVGltZShzcmMud3JpdGVHcmFudGVkQXQpLFxyXG4gICAgcmV2b2tlZFJlYWRBdDogYXNUaW1lKHNyYy5yZXZva2VkUmVhZEF0KSxcclxuICAgIHJldm9rZWRXcml0ZUF0OiBhc1RpbWUoc3JjLnJldm9rZWRXcml0ZUF0KSxcclxuICB9XHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTUyMUJcdTVFRkFcdTY3NDNcdTk2NTBcdTg4NjhcdUZGMUFcdTU0MkZcdTUyQThcdTY1RjZcdThGN0RcdTUxNjUgYWNjZXNzLmpzb24gXHU1RUZBXHU1MTg1XHU1QjU4XHU3MEVEXHU4ODY4XHVGRjBDXHU0RTRCXHU1NDBFXHU2QkNGXHU2QjIxXHU1M0Q4XHU2NkY0XHU1MjM3XHU3MEVEXHU4ODY4ICsgXHU1MzlGXHU1QjUwXHU4NDNEXHU3NkQ4XHUzMDAyXHJcbiAqIEBwYXJhbSBvcHRpb25zIFx1ODlDMSBBY2Nlc3NPcHRpb25zXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1Njc0M1x1OTY1MFx1NTFGQVx1NTNFM1x1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIGNyZWF0ZUFjY2Vzc1N0b3JlKG9wdGlvbnM6IEFjY2Vzc09wdGlvbnMpOiBBY2Nlc3NTdG9yZSB7XHJcbiAgY29uc3QgZmlsZSA9IGpvaW4ob3B0aW9ucy5kYXRhRGlyID8/IGx1bWFEYXRhRGlyKCksIEFDQ0VTU19GSUxFKVxyXG4gIGNvbnN0IG5vdyA9IG9wdGlvbnMubm93ID8/IERhdGUubm93XHJcbiAgY29uc3QgbG9nID0gb3B0aW9ucy5sb2dcclxuXHJcbiAgLyoqXHJcbiAgICogXHU3M0IwXHU1M0Q2XHU0RTNCXHU0RUJBXHU3OUMxXHU4MDRBXHU3Njg0XHU0RjFBXHU4QkREIGlkXHVGRjA4XHU5MTREXHU3RjZFXHU2NTM5XHU1M0Y3XHU1NDBFXHU3QUNCXHU1MzczXHU4RERGXHU5NjhGXHVGRjBDXHU0RTBEXHU3RjEzXHU1QjU4XHVGRjA5XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU1RjYyXHU1OTgyIHByaXZhdGU6MTAwMDFcdUZGMUJcdTZDQTFcdTkxNERcdTRFM0JcdTRFQkFcdTUzRjdcdTY1RjZcdTRFM0FcdTdBN0FcdTRFMzJcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBjdXJyZW50T3duZXJJZCgpOiBzdHJpbmcge1xyXG4gICAgY29uc3QgdWluID0gdHlwZW9mIG9wdGlvbnMub3duZXJVaW4gPT09ICdmdW5jdGlvbicgPyBvcHRpb25zLm93bmVyVWluKCkgOiBvcHRpb25zLm93bmVyVWluXHJcbiAgICByZXR1cm4gdWluID8gYHByaXZhdGU6JHt1aW59YCA6ICcnXHJcbiAgfVxyXG5cclxuICAvKiogXHU1MTg1XHU1QjU4XHU3MEVEXHU4ODY4XHVGRjFBXHU0RThCXHU0RUY2XHU1MTY1XHU1M0UzXHU2QkNGXHU2NzYxXHU2RDg4XHU2MDZGXHU5MEZEXHU4OTgxXHU2N0U1XHVGRjBDXHU2MjQwXHU0RUU1XHU1M0VBXHU2N0U1XHU4RkQ5XHU5MUNDXHUzMDAxXHU0RTBEXHU2N0U1XHU3OEMxXHU3NkQ4XHUzMDAyICovXHJcbiAgY29uc3QgdGFibGUgPSBuZXcgTWFwPHN0cmluZywgQ2hhdFBlcm1zPigpXHJcblxyXG4gIC8qKiByZWFkSnNvbiBcdTc2ODQgZmFsbGJhY2sgXHU3NTI4XHU0RTAwXHU0RTJBXHU1NkZBXHU1QjlBXHU1QkY5XHU4QzYxXHVGRjBDXHU5NzYwXHU1RjE1XHU3NTI4XHU3NkY4XHU3QjQ5XHU1MjI0XHU2NUFEXHUzMDBDXHU2NTg3XHU0RUY2XHU1NzI4XHU0RjQ2XHU4QkZCXHU0RTBEXHU1MUZBXHU2NzY1XHUzMDBEXHUzMDAyICovXHJcbiAgY29uc3QgZmFsbGJhY2s6IEFjY2Vzc0ZpbGUgPSB7IGNoYXRzOiB7fSB9XHJcbiAgY29uc3QgcmF3ID0gcmVhZEpzb248QWNjZXNzRmlsZT4oZmlsZSwgZmFsbGJhY2spXHJcbiAgaWYgKHJhdyA9PT0gZmFsbGJhY2sgJiYgZXhpc3RzU3luYyhmaWxlKSkge1xyXG4gICAgbG9nPy53YXJuKGBhY2Nlc3MuanNvbiBcdThCRkJcdTUzRDZcdTU5MzFcdThEMjVcdUZGMENcdTVERjJcdTYzMDlcdTMwMENcdTUxNjhcdTkwRThcdTY3MkFcdTYzODhcdTY3NDNcdTMwMERcdTU5MDRcdTc0MDZcdUZGMUEke2ZpbGV9YClcclxuICB9XHJcbiAgY29uc3QgY2hhdHMgPSByYXcgJiYgdHlwZW9mIHJhdy5jaGF0cyA9PT0gJ29iamVjdCcgJiYgcmF3LmNoYXRzICE9PSBudWxsID8gcmF3LmNoYXRzIDoge31cclxuICBmb3IgKGNvbnN0IFtjaGF0SWQsIHZhbHVlXSBvZiBPYmplY3QuZW50cmllcyhjaGF0cykpIHRhYmxlLnNldChjaGF0SWQsIG5vcm1hbGl6ZVBlcm1zKHZhbHVlKSlcclxuXHJcbiAgLyoqXHJcbiAgICogXHU1MjI0XHU2NUFEXHU2NjJGXHU0RTBEXHU2NjJGXHU0RTNCXHU0RUJBXHU3OUMxXHU4MDRBXHVGRjA4XHU2MDUyXHU4QkZCXHU1MTk5XHUzMDAxXHU0RTBEXHU1M0VGXHU1MTczXHU3Njg0XHU5MEEzXHU0RTAwXHU2ODNDXHVGRjA5XHUzMDAyXHJcbiAgICogQHBhcmFtIGNoYXRJZCBcdTRGMUFcdThCREQgaWRcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY2MkZcdTRFM0JcdTRFQkFcdTc5QzFcdTgwNEFcdThGRDRcdTU2REUgdHJ1ZVx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIGlzT3duZXIoY2hhdElkOiBzdHJpbmcpOiBib29sZWFuIHtcclxuICAgIGNvbnN0IG93bmVySWQgPSBjdXJyZW50T3duZXJJZCgpXHJcbiAgICByZXR1cm4gb3duZXJJZCAhPT0gJycgJiYgY2hhdElkID09PSBvd25lcklkXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTUzRDZcdTRFMDBcdTY4M0NcdTY3NDNcdTk2NTBcdUZGMENcdTZDQTFcdTY3MDlcdTVDMzFcdTYzMDlcdTdBN0FcdTY3NDNcdTk2NTBcdTVFRkFcdTRFMDBcdTY4M0NcdUZGMDhcdThDMDNcdTc1MjhcdTY1QjlcdTk2OEZcdTU0MEVcdTY1MzlcdTVCNTdcdTZCQjVcdUZGMDlcdTMwMDJcclxuICAgKiBAcGFyYW0gY2hhdElkIFx1NEYxQVx1OEJERCBpZFx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NzBFRFx1ODg2OFx1OTFDQ1x1NzY4NFx1Njc0M1x1OTY1MFx1NUJGOVx1OEM2MVx1RkYwOFx1NTNFRlx1NzZGNFx1NjNBNVx1NjUzOVx1RkYwOVx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIGVuc3VyZShjaGF0SWQ6IHN0cmluZyk6IENoYXRQZXJtcyB7XHJcbiAgICBjb25zdCBleGlzdGluZyA9IHRhYmxlLmdldChjaGF0SWQpXHJcbiAgICBpZiAoZXhpc3RpbmcgIT09IHVuZGVmaW5lZCkgcmV0dXJuIGV4aXN0aW5nXHJcbiAgICBjb25zdCBmcmVzaCA9IGVtcHR5UGVybXMoKVxyXG4gICAgdGFibGUuc2V0KGNoYXRJZCwgZnJlc2gpXHJcbiAgICByZXR1cm4gZnJlc2hcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NjI4QVx1NzBFRFx1ODg2OFx1NjU3NFx1NEY1M1x1NTE5OVx1NjIxMCBhY2Nlc3MuanNvblx1RkYwOFx1NTM5Rlx1NUI1MFx1NTE5OVx1RkYxQVx1NTE0OFx1NEUzNFx1NjVGNlx1NjU4N1x1NEVGNlx1NTE4RFx1NjUzOVx1NTQwRFx1RkYwOVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIHBlcnNpc3QoKTogdm9pZCB7XHJcbiAgICBjb25zdCBvdXQ6IFJlY29yZDxzdHJpbmcsIENoYXRQZXJtcz4gPSB7fVxyXG4gICAgZm9yIChjb25zdCBbY2hhdElkLCBwZXJtc10gb2YgdGFibGUpIG91dFtjaGF0SWRdID0gcGVybXNcclxuICAgIHdyaXRlSnNvbihmaWxlLCB7IGNoYXRzOiBvdXQgfSlcclxuICB9XHJcblxyXG4gIHJldHVybiB7XHJcbiAgICBjYW5SZWFkKGNoYXRJZDogc3RyaW5nKTogYm9vbGVhbiB7XHJcbiAgICAgIGlmIChpc093bmVyKGNoYXRJZCkpIHJldHVybiB0cnVlXHJcbiAgICAgIHJldHVybiB0YWJsZS5nZXQoY2hhdElkKT8ucmVhZCA9PT0gdHJ1ZVxyXG4gICAgfSxcclxuXHJcbiAgICBjYW5Xcml0ZShjaGF0SWQ6IHN0cmluZyk6IGJvb2xlYW4ge1xyXG4gICAgICBpZiAoaXNPd25lcihjaGF0SWQpKSByZXR1cm4gdHJ1ZVxyXG4gICAgICByZXR1cm4gdGFibGUuZ2V0KGNoYXRJZCk/LndyaXRlID09PSB0cnVlXHJcbiAgICB9LFxyXG5cclxuICAgIGdyYW50UmVhZChjaGF0SWQ6IHN0cmluZyk6IHsgY2hhbmdlZDogYm9vbGVhbiB9IHtcclxuICAgICAgaWYgKGlzT3duZXIoY2hhdElkKSB8fCB0YWJsZS5nZXQoY2hhdElkKT8ucmVhZCA9PT0gdHJ1ZSkgcmV0dXJuIHsgY2hhbmdlZDogZmFsc2UgfVxyXG4gICAgICBjb25zdCBwZXJtcyA9IGVuc3VyZShjaGF0SWQpXHJcbiAgICAgIHBlcm1zLnJlYWQgPSB0cnVlXHJcbiAgICAgIHBlcm1zLnJlYWRHcmFudGVkQXQgPSBub3coKVxyXG4gICAgICBwZXJtcy5yZXZva2VkUmVhZEF0ID0gbnVsbFxyXG4gICAgICBwZXJzaXN0KClcclxuICAgICAgcmV0dXJuIHsgY2hhbmdlZDogdHJ1ZSB9XHJcbiAgICB9LFxyXG5cclxuICAgIHJldm9rZVJlYWQoY2hhdElkOiBzdHJpbmcpOiB7IGNoYW5nZWQ6IGJvb2xlYW4gfSB7XHJcbiAgICAgIGNvbnN0IHBlcm1zID0gdGFibGUuZ2V0KGNoYXRJZClcclxuICAgICAgaWYgKGlzT3duZXIoY2hhdElkKSB8fCBwZXJtcz8ucmVhZCAhPT0gdHJ1ZSkgcmV0dXJuIHsgY2hhbmdlZDogZmFsc2UgfVxyXG4gICAgICBwZXJtcy5yZWFkID0gZmFsc2VcclxuICAgICAgcGVybXMucmV2b2tlZFJlYWRBdCA9IG5vdygpXHJcbiAgICAgIHBlcnNpc3QoKVxyXG4gICAgICByZXR1cm4geyBjaGFuZ2VkOiB0cnVlIH1cclxuICAgIH0sXHJcblxyXG4gICAgZ3JhbnRXcml0ZShjaGF0SWQ6IHN0cmluZyk6IHsgY2hhbmdlZDogYm9vbGVhbiB9IHtcclxuICAgICAgaWYgKGlzT3duZXIoY2hhdElkKSB8fCB0YWJsZS5nZXQoY2hhdElkKT8ud3JpdGUgPT09IHRydWUpIHJldHVybiB7IGNoYW5nZWQ6IGZhbHNlIH1cclxuICAgICAgY29uc3QgcGVybXMgPSBlbnN1cmUoY2hhdElkKVxyXG4gICAgICBwZXJtcy53cml0ZSA9IHRydWVcclxuICAgICAgcGVybXMud3JpdGVHcmFudGVkQXQgPSBub3coKVxyXG4gICAgICBwZXJtcy5yZXZva2VkV3JpdGVBdCA9IG51bGxcclxuICAgICAgcGVyc2lzdCgpXHJcbiAgICAgIHJldHVybiB7IGNoYW5nZWQ6IHRydWUgfVxyXG4gICAgfSxcclxuXHJcbiAgICByZXZva2VXcml0ZShjaGF0SWQ6IHN0cmluZyk6IHsgY2hhbmdlZDogYm9vbGVhbiB9IHtcclxuICAgICAgY29uc3QgcGVybXMgPSB0YWJsZS5nZXQoY2hhdElkKVxyXG4gICAgICBpZiAoaXNPd25lcihjaGF0SWQpIHx8IHBlcm1zPy53cml0ZSAhPT0gdHJ1ZSkgcmV0dXJuIHsgY2hhbmdlZDogZmFsc2UgfVxyXG4gICAgICBwZXJtcy53cml0ZSA9IGZhbHNlXHJcbiAgICAgIHBlcm1zLnJldm9rZWRXcml0ZUF0ID0gbm93KClcclxuICAgICAgcGVyc2lzdCgpXHJcbiAgICAgIHJldHVybiB7IGNoYW5nZWQ6IHRydWUgfVxyXG4gICAgfSxcclxuXHJcbiAgICBsaXN0KCk6IEFycmF5PHsgY2hhdElkOiBzdHJpbmcgfSAmIENoYXRQZXJtcz4ge1xyXG4gICAgICBjb25zdCBvd25lcklkID0gY3VycmVudE93bmVySWQoKVxyXG4gICAgICByZXR1cm4gWy4uLnRhYmxlLmVudHJpZXMoKV1cclxuICAgICAgICAuZmlsdGVyKChbY2hhdElkXSkgPT4gY2hhdElkICE9PSBvd25lcklkKVxyXG4gICAgICAgIC5tYXAoKFtjaGF0SWQsIHBlcm1zXSkgPT4gKHsgY2hhdElkLCAuLi5wZXJtcyB9KSlcclxuICAgICAgICAuc29ydCgoYSwgYikgPT4gKGEuY2hhdElkIDwgYi5jaGF0SWQgPyAtMSA6IGEuY2hhdElkID4gYi5jaGF0SWQgPyAxIDogMCkpXHJcbiAgICB9LFxyXG5cclxuICAgIG93bmVyQ2hhdElkKCk6IHN0cmluZyB7XHJcbiAgICAgIHJldHVybiBjdXJyZW50T3duZXJJZCgpXHJcbiAgICB9LFxyXG4gIH1cclxufVxyXG4iLCAiLy8gTHVtYSBcdTAwQjcgXHU2NTRGXHU2MTFGXHU1MkE4XHU0RjVDXHU3NTU5XHU3NUQ1XHVGRjA4XHU2NzJDXHU1QzQyXHU0RTBEXHU0RjlEXHU4RDU2IERTSCAvIE9uZUJvdFx1RkYwOVxyXG4vL1xyXG4vLyBcdTUzRUFcdThCQjBcdTMwMENcdTUyMjBcdTRFODZcdTRFQzBcdTRFNDhcdTRFMUNcdTg5N0ZcdTMwMERcdThGRDlcdTdDN0JcdTRFMERcdTUzRUZcdTYwNjJcdTU5MERcdTc2ODRcdTUyQThcdTRGNUNcdUZGMENcdTg0M0RcdTU3MjggPGRhdGFEaXI+L2F1ZGl0Lmpzb25sXHVGRjFBXHJcbi8vICAgLSBcdTRFMDBcdTZCMjFcdTUyQThcdTRGNUNcdTRFMDBcdTg4NEMgSlNPTlx1RkYwQ2FwcGVuZC1vbmx5XHVGRjBDXHU0RTBEXHU1MDVBXHU4RjZFXHU4RjZDXHVGRjFCXHJcbi8vICAgLSBcdTUxOTlcdTUxNjVcdTUyNERcdTdFREZcdTRFMDBcdThGQzcgcmVkYWN0XHVGRjBDXHU5MDdGXHU1MTREXHU1MkE4XHU0RjVDXHU2M0NGXHU4RkYwXHU5MUNDXHU2REY3XHU4RkRCIHRva2VuIC8gXHU1QkM2XHU3ODAxXHVGRjFCXHJcbi8vICAgLSBcdTUyNERcdTdBRUZcdTRFOENcdTZCMjFcdTc4NkVcdThCQTRcdTUzRUFcdTY2MkZcdTRGNTNcdTlBOENcdUZGMENcdTU0MEVcdTdBRUZcdTc1NTlcdTc1RDVcdTY2MkZcdTVFOTVcdTdFQkZcdUZGMUFcdTc2RjRcdTYzQTVcdThDMDMgQVBJIFx1NEU1Rlx1NEYxQVx1NzU1OVx1NEUwMFx1Njc2MVx1MzAwMlxyXG5cclxuaW1wb3J0IHsgYXBwZW5kRmlsZVN5bmMsIG1rZGlyU3luYywgcmVhZEZpbGVTeW5jIH0gZnJvbSAnbm9kZTpmcydcclxuaW1wb3J0IHsgam9pbiB9IGZyb20gJ25vZGU6cGF0aCdcclxuXHJcbmltcG9ydCB0eXBlIHsgTG9nU2luayB9IGZyb20gJy4uL2NvcmUvbG9nZ2VyLmpzJ1xyXG5pbXBvcnQgeyByZWRhY3QgfSBmcm9tICcuLi9jb3JlL3JlZGFjdC5qcydcclxuXHJcbi8qKiBcdTc1NTlcdTc1RDVcdTc2ODRcdTUyQThcdTRGNUNcdTdDN0JcdTU3OEJcdUZGMDhcdTVDMDZcdTY3NjVcdTY3MDlcdTY1QjBcdTc2ODRcdTRFMERcdTUzRUZcdTYwNjJcdTU5MERcdTUyQThcdTRGNUNcdTVDMzFcdTVGODBcdThGRDlcdTkxQ0NcdTUyQTBcdUZGMDlcdTMwMDIgKi9cclxuZXhwb3J0IHR5cGUgQXVkaXRBY3Rpb24gPSAnZmVlZC5yZW1vdmUnXHJcblxyXG4vKiogXHU0RTAwXHU2NzYxXHU3NTU5XHU3NUQ1XHU4QkIwXHU1RjU1XHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgQXVkaXRFbnRyeSB7XHJcbiAgLyoqIFx1NTJBOFx1NEY1Q1x1NTNEMVx1NzUxRlx1NzY4NFx1NjVGNlx1NTIzQlx1RkYwOG1zXHVGRjA5XHUzMDAyICovXHJcbiAgYXQ6IG51bWJlclxyXG4gIC8qKiBcdTUyQThcdTRGNUNcdTdDN0JcdTU3OEJcdTMwMDIgKi9cclxuICBhY3Rpb246IEF1ZGl0QWN0aW9uXHJcbiAgLyoqIFx1NkQ4OVx1NTNDQVx1NzY4NFx1NEYxQVx1OEJERCBpZFx1MzAwMiAqL1xyXG4gIGNoYXRJZDogc3RyaW5nXHJcbiAgLyoqIFx1NjcyQ1x1NkIyMVx1NTIyMFx1NjM4OVx1NzY4NFx1NkQ4OFx1NjA2Rlx1Njc2MVx1NjU3MFx1MzAwMiAqL1xyXG4gIHJlbW92ZWQ6IG51bWJlclxyXG4gIC8qKiBcdTZFMzhcdTY4MDdcdTY2MkZcdTU0MjZcdTRFMDBcdTVFNzZcdTUyMjBcdTk2NjRcdTMwMDIgKi9cclxuICBjdXJzb3JzPzogYm9vbGVhblxyXG4gIC8qKiBcdTRFMDBcdTVFNzZcdTUyMjBcdTk2NjRcdTc2ODRcdTdGM0FcdTUzRTNcdTY3NjFcdTY1NzBcdTMwMDIgKi9cclxuICBnYXBzPzogbnVtYmVyXHJcbiAgLyoqIFx1ODlFNlx1NTNEMVx1Njc2NVx1NkU5MFx1RkYxQWFwaSA9IFx1OTc2Mlx1Njc3Rlx1NjNBNVx1NTNFM1x1NzZGNFx1NjNBNVx1OEMwM1x1NzUyOFx1MzAwMiAqL1xyXG4gIHZpYT86IHN0cmluZ1xyXG59XHJcblxyXG4vKiogXHU3NTU5XHU3NUQ1XHU1MUZBXHU1M0UzXHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgQXVkaXRTdG9yZSB7XHJcbiAgLyoqIFx1OEZGRFx1NTJBMFx1NEUwMFx1Njc2MVx1NzU1OVx1NzVENVx1NUU3Nlx1ODQzRFx1NzZEOFx1RkYwOFx1NTkzMVx1OEQyNVx1NTNFQVx1NTQ0QVx1OEI2Nlx1RkYwQ1x1NEUwRFx1NUY3MVx1NTRDRFx1NEUzQlx1NkQ0MVx1N0EwQlx1RkYwOVx1MzAwMiAqL1xyXG4gIHJlY29yZChlbnRyeTogT21pdDxBdWRpdEVudHJ5LCAnYXQnPik6IHZvaWRcclxuICAvKiogXHU4QkZCXHU2NzAwXHU4RkQxIGxpbWl0IFx1Njc2MVx1RkYwOFx1NjVCMFx1NzY4NFx1NTcyOFx1NTQwRVx1RkYwOVx1RkYwQ1x1NEY5Qlx1NkQ0Qlx1OEJENVx1NEUwRVx1NjM5Mlx1OTY5Q1x1MzAwMiAqL1xyXG4gIGxpc3QobGltaXQ/OiBudW1iZXIpOiBBdWRpdEVudHJ5W11cclxufVxyXG5cclxuLyoqIFx1NjI1M1x1NUYwMFx1NzU1OVx1NzVENVx1NUI1OFx1NTBBOFx1OTcwMFx1ODk4MVx1NzY4NFx1NEY5RFx1OEQ1Nlx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIEF1ZGl0T3B0aW9ucyB7XHJcbiAgLyoqIFx1NjNEMlx1NEVGNlx1NjU3MFx1NjM2RVx1NjgzOVx1NzZFRVx1NUY1NVx1RkYxQlx1NjU4N1x1NEVGNlx1ODQzRFx1NTcyOCA8ZGF0YURpcj4vYXVkaXQuanNvbmxcdTMwMDIgKi9cclxuICBkYXRhRGlyOiBzdHJpbmdcclxuICAvKiogXHU1M0Q2XHU1RjUzXHU1MjREXHU2NUY2XHU1MjNCXHVGRjBDXHU5RUQ4XHU4QkE0IERhdGUubm93XHVGRjFCXHU2RDRCXHU4QkQ1XHU2Q0U4XHU1MTY1XHU1MDQ3XHU2NUY2XHU5NDlGXHUzMDAyICovXHJcbiAgbm93PzogKCkgPT4gbnVtYmVyXHJcbiAgLyoqIFx1NjVFNVx1NUZEN1x1NTFGQVx1NTNFM1x1RkYxQVx1NTE5OVx1NTkzMVx1OEQyNVx1NjVGNlx1NTQ0QVx1OEI2Nlx1MzAwMiAqL1xyXG4gIGxvZz86IExvZ1NpbmtcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NjI1M1x1NUYwMFx1NzU1OVx1NzVENVx1NUI1OFx1NTBBOFx1MzAwMlxyXG4gKiBAcGFyYW0gb3B0aW9ucyBcdTg5QzEgQXVkaXRPcHRpb25zXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NzU1OVx1NzVENVx1NTFGQVx1NTNFM1x1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIGNyZWF0ZUF1ZGl0KG9wdGlvbnM6IEF1ZGl0T3B0aW9ucyk6IEF1ZGl0U3RvcmUge1xyXG4gIGNvbnN0IG5vdyA9IG9wdGlvbnMubm93ID8/IERhdGUubm93XHJcbiAgY29uc3QgbG9nID0gb3B0aW9ucy5sb2dcclxuICBjb25zdCBmaWxlID0gam9pbihvcHRpb25zLmRhdGFEaXIsICdhdWRpdC5qc29ubCcpXHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NjI4QVx1NEUwMFx1Njc2MVx1OEJCMFx1NUY1NVx1NUU4Rlx1NTIxN1x1NTMxNlx1NjIxMFx1NEUwMFx1ODg0Q1x1RkYwOFx1NTE0OFx1ODEzMVx1NjU0Rlx1NTE4RFx1ODQzRFx1NzZEOFx1RkYwOVx1MzAwMlxyXG4gICAqIEBwYXJhbSBlbnRyeSBcdTVCOENcdTY1NzRcdThCQjBcdTVGNTVcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTRFMDBcdTg4NEMgSlNPTlx1RkYwOFx1NEUwRFx1NTQyQlx1NjM2Mlx1ODg0Q1x1RkYwOVx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIHRvTGluZShlbnRyeTogQXVkaXRFbnRyeSk6IHN0cmluZyB7XHJcbiAgICByZXR1cm4gcmVkYWN0KEpTT04uc3RyaW5naWZ5KGVudHJ5KSlcclxuICB9XHJcblxyXG4gIHJldHVybiB7XHJcbiAgICByZWNvcmQoZW50cnk6IE9taXQ8QXVkaXRFbnRyeSwgJ2F0Jz4pOiB2b2lkIHtcclxuICAgICAgdHJ5IHtcclxuICAgICAgICBta2RpclN5bmMob3B0aW9ucy5kYXRhRGlyLCB7IHJlY3Vyc2l2ZTogdHJ1ZSB9KVxyXG4gICAgICAgIGFwcGVuZEZpbGVTeW5jKGZpbGUsIGAke3RvTGluZSh7IC4uLmVudHJ5LCBhdDogbm93KCkgfSl9XFxuYCwgJ3V0ZjgnKVxyXG4gICAgICB9IGNhdGNoIChlcnJvcikge1xyXG4gICAgICAgIGxvZz8ud2FybihgXHU3NTU5XHU3NUQ1XHU1MTk5XHU1MTY1XHU1OTMxXHU4RDI1XHVGRjFBJHtlcnJvciBpbnN0YW5jZW9mIEVycm9yID8gZXJyb3IubWVzc2FnZSA6IFN0cmluZyhlcnJvcil9YClcclxuICAgICAgfVxyXG4gICAgfSxcclxuXHJcbiAgICBsaXN0KGxpbWl0PzogbnVtYmVyKTogQXVkaXRFbnRyeVtdIHtcclxuICAgICAgbGV0IHRleHQgPSAnJ1xyXG4gICAgICB0cnkge1xyXG4gICAgICAgIHRleHQgPSByZWFkRmlsZVN5bmMoZmlsZSwgJ3V0ZjgnKVxyXG4gICAgICB9IGNhdGNoIHtcclxuICAgICAgICByZXR1cm4gW11cclxuICAgICAgfVxyXG4gICAgICBjb25zdCBvdXQ6IEF1ZGl0RW50cnlbXSA9IFtdXHJcbiAgICAgIGZvciAoY29uc3QgbGluZSBvZiB0ZXh0LnNwbGl0KCdcXG4nKSkge1xyXG4gICAgICAgIGlmIChsaW5lLnRyaW0oKSA9PT0gJycpIGNvbnRpbnVlXHJcbiAgICAgICAgdHJ5IHtcclxuICAgICAgICAgIG91dC5wdXNoKEpTT04ucGFyc2UobGluZSkgYXMgQXVkaXRFbnRyeSlcclxuICAgICAgICB9IGNhdGNoIHtcclxuICAgICAgICAgIC8vIFx1NTM0QVx1ODg0Q1x1NTE5OVx1NTE2NVx1NEUwRFx1OTYzQlx1NTg1RVx1OEJGQlx1NTNENlx1RkYwQ1x1OERGM1x1OEZDN1x1NTM3M1x1NTNFRlxyXG4gICAgICAgIH1cclxuICAgICAgfVxyXG4gICAgICByZXR1cm4gbGltaXQgIT09IHVuZGVmaW5lZCAmJiBvdXQubGVuZ3RoID4gbGltaXQgPyBvdXQuc2xpY2UoLWxpbWl0KSA6IG91dFxyXG4gICAgfSxcclxuICB9XHJcbn1cclxuIiwgIi8vIEx1bWEgXHUwMEI3IE9uZUJvdCBcdTUzODZcdTUzRjJcdTZEODhcdTYwNkZcdTUyQThcdTRGNUNcdTRFMEVcdTVGNTJcdTRFMDBcdTUzMTZcclxuLy9cclxuLy8gXHU2NzJDXHU1QzQyXHU1M0VBXHU1MDVBXHU0RTI0XHU0RUY2XHU0RThCXHVGRjFBXHU4QzAzXHU0RTAwXHU2QjIxIGdldF9ncm91cF9tc2dfaGlzdG9yeSAvIGdldF9mcmllbmRfbXNnX2hpc3RvcnlcdUZGMENcdTYyOEFcdTUzOUZcdTU5Q0JcdTZEODhcdTYwNkZcdTVGNTJcdTRFMDBcdTUzMTZcdTYyMTAgRmVlZFJlY29yZFx1MzAwMlxyXG4vLyBcdTRFMERcdTUwNUFcdTkxQ0RcdThCRDVcdTMwMDFcdTRFMERcdTUwNUFcdTk2NTBcdTZENDFcdTMwMDFcdTRFMERcdTUwNUFcdTdCNTZcdTc1NjVcdTIwMTRcdTIwMTRcdTYzOTJcdTk2MUZcdTRFMEVcdTk4ODRcdTdCOTdcdTU3MjggYmFja2ZpbGwudHNcdTMwMDJcclxuLy9cclxuLy8gXHU1QjlFXHU2NUY2XHU0RThCXHU0RUY2XHU0RTBFXHU1NkRFXHU4ODY1XHU1MTcxXHU3NTI4IHRvRmVlZFJlY29yZFx1RkYwQ1x1NEZERFx1OEJDMVx1NEUyNFx1OEZCOVx1NTE5OVx1NTFGQVx1Njc2NVx1NzY4NFx1NUU0Mlx1N0I0OVx1OTUyRVx1NTNFM1x1NUY4NFx1NEUwMFx1ODFGNFx1RkYwOFx1ODlDMVx1MzAwQVFRXHU2RDg4XHU2MDZGXHU2M0E1XHU2NTM2XHU0RTBFXHU1QjU4XHU1MEE4XHU2NzNBXHU1MjM2XHUzMDBCXHUwMEE3My4zXHVGRjA5XHUzMDAyXHJcbi8vIFx1N0ZGQlx1OTg3NVx1NTNDMlx1NjU3MFx1NzUyOCBtZXNzYWdlX3NlcVx1RkYwOFx1OEJCRVx1OEJBMVx1NjU4N1x1Njg2M1x1NjgwN1x1NEU4Nlx1MzAwQ1x1NUZDNVx1OTg3Qlx1NzcxRlx1NjczQVx1OUE4Q1x1OEJDMVx1MzAwRFx1RkYxQlx1N0Y1MVx1NTE3M1x1NEUwRFx1NjUyRlx1NjMwMVx1NjVGNlx1NTNFQVx1ODBGRFx1NTNENlx1NjcwMFx1OEZEMSBOIFx1Njc2MVx1OTc2MCBtaWQgXHU1NDdEXHU0RTJEXHVGRjA5XHUzMDAyXHJcblxyXG5pbXBvcnQgdHlwZSB7IEZlZWRSZWNvcmQgfSBmcm9tICcuL3R5cGVzLmpzJ1xyXG5pbXBvcnQgeyBjYWxsQWN0aW9uLCBlcnJvckRldGFpbCwgZmFpbFRleHQgfSBmcm9tICcuLi9vbmVib3QvYWN0aW9uLmpzJ1xyXG5pbXBvcnQgdHlwZSB7IE9uZUJvdEVuZHBvaW50IH0gZnJvbSAnLi4vb25lYm90L3R5cGVzLmpzJ1xyXG5cclxuLyoqIFx1N0Y1MVx1NTE3M1x1OEZENFx1NTZERVx1NzY4NFx1NEUwMFx1Njc2MVx1NTM4Nlx1NTNGMlx1NkQ4OFx1NjA2Rlx1RkYxQU9uZUJvdCB2MTEgXHU2RDg4XHU2MDZGXHU0RThCXHU0RUY2XHU1M0JCXHU2Mzg5XHU2M0E4XHU5MDAxXHU1OTE2XHU1OEYzXHU1NDBFXHU3Njg0XHU1RjYyXHU3MkI2XHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgSGlzdG9yeU1zZyB7XHJcbiAgLyoqIFFRIFx1NkQ4OFx1NjA2RiBpZFx1RkYwQ1x1NUU0Mlx1N0I0OVx1NEUzQlx1OTUyRVx1OTk5Nlx1OTAwOVx1MzAwMiAqL1xyXG4gIG1lc3NhZ2VfaWQ/OiBudW1iZXIgfCBzdHJpbmdcclxuICAvKiogU25vd0x1bWEgXHU1M0U2XHU3RUQ5XHU3Njg0XHU3NzFGXHU1QjlFXHU2RDg4XHU2MDZGIGlkXHVGRjBDbWVzc2FnZV9pZCBcdTdGM0FcdTU5MzFcdTY1RjZcdTUxNUNcdTVFOTVcdTMwMDIgKi9cclxuICByZWFsX2lkPzogbnVtYmVyIHwgc3RyaW5nXHJcbiAgLyoqIE9uZUJvdCBtZXNzYWdlX3NlcVx1RkYwQ1x1N0ZGQlx1OTg3NVx1OTUxQVx1NzBCOVx1MzAwMiAqL1xyXG4gIG1lc3NhZ2Vfc2VxPzogbnVtYmVyIHwgc3RyaW5nXHJcbiAgLyoqIFx1NzlEMlx1N0VBN1x1NjVGNlx1OTVGNFx1NjIzM1x1RkYwOFx1NEUyQVx1NTIyQlx1NUI5RVx1NzNCMFx1N0VEOVx1NkJFQlx1NzlEMlx1RkYwQ3RvRmVlZFJlY29yZCBcdTRGMUFcdTUyMjRcdTY1QURcdUZGMDlcdTMwMDIgKi9cclxuICB0aW1lPzogbnVtYmVyXHJcbiAgLyoqIGdyb3VwIC8gcHJpdmF0ZVx1RkYwQ1x1NTM4Nlx1NTNGMlx1NjNBNVx1NTNFM1x1OTFDQ1x1NTNFRlx1ODBGRFx1NEUwRFx1N0VEOVx1RkYwQ1x1NjMwOVx1OEJGN1x1NkM0Mlx1NzY4NFx1NEYxQVx1OEJERFx1N0M3Qlx1NTc4Qlx1ODk4Nlx1NzZENlx1MzAwMiAqL1xyXG4gIG1lc3NhZ2VfdHlwZT86IHN0cmluZ1xyXG4gIC8qKiBcdTUzRDFcdTkwMDFcdTgwMDUgUVEgXHU1M0Y3XHVGRjA4c2VuZGVyIFx1OTFDQ1x1NEU1Rlx1NTNFRlx1ODBGRFx1NjcwOVx1RkYwOVx1MzAwMiAqL1xyXG4gIHVzZXJfaWQ/OiBudW1iZXIgfCBzdHJpbmdcclxuICAvKiogXHU3RkE0XHU1M0Y3XHVGRjBDXHU3OUMxXHU4MDRBXHU2Q0ExXHU2NzA5XHUzMDAyICovXHJcbiAgZ3JvdXBfaWQ/OiBudW1iZXIgfCBzdHJpbmdcclxuICAvKiogXHU2RDg4XHU2MDZGXHU2QkI1XHU2NTcwXHU3RUM0XHVGRjBDXHU2MjE2XHU1QjU3XHU3QjI2XHU0RTMyXHU1RjYyXHU1RjBGXHU3Njg0IENRIFx1NzgwMVx1MzAwMiAqL1xyXG4gIG1lc3NhZ2U/OiB1bmtub3duXHJcbiAgLyoqIFx1NTM5Rlx1NTlDQiBDUSBcdTc4MDFcdTY1ODdcdTY3MkNcdUZGMENtZXNzYWdlIFx1N0YzQVx1NTkzMVx1NjVGNlx1NTE1Q1x1NUU5NVx1MzAwMiAqL1xyXG4gIHJhd19tZXNzYWdlPzogc3RyaW5nXHJcbiAgLyoqIFx1NTNEMVx1OTAwMVx1ODAwNVx1NEZFMVx1NjA2Rlx1MzAwMiAqL1xyXG4gIHNlbmRlcj86IHtcclxuICAgIHVzZXJfaWQ/OiBudW1iZXIgfCBzdHJpbmdcclxuICAgIG5pY2tuYW1lPzogc3RyaW5nXHJcbiAgICBjYXJkPzogc3RyaW5nXHJcbiAgICByb2xlPzogc3RyaW5nXHJcbiAgfVxyXG59XHJcblxyXG4vKiogXHU2MkM5XHU1Mzg2XHU1M0YyXHU2NUY2XHU3Njg0XHU1M0VGXHU5MDA5XHU1M0MyXHU2NTcwXHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgSGlzdG9yeU9wdGlvbnMge1xyXG4gIC8qKiBcdTdGRkJcdTk4NzVcdTk1MUFcdTcwQjlcdUZGMUFcdTRFQ0VcdThGRDlcdTRFMkEgc2VxIFx1NUY4MFx1NTZERVx1NTNENlx1RkYxQlx1NEUwRFx1NEYyMCA9IFx1NTNENlx1NjcwMFx1OEZEMVx1NEUwMFx1OTg3NVx1MzAwMiAqL1xyXG4gIHNlcT86IG51bWJlclxyXG4gIC8qKiBcdTUzNTVcdTk4NzVcdTY3NjFcdTY1NzBcdUZGMENcdTlFRDhcdThCQTQgNTBcdTMwMDIgKi9cclxuICBjb3VudD86IG51bWJlclxyXG4gIC8qKiBcdThEODVcdTY1RjZcdUZGMDhcdTZCRUJcdTc5RDJcdUZGMDlcdUZGMENcdTlFRDhcdThCQTQgOCBcdTc5RDJcdTMwMDIgKi9cclxuICB0aW1lb3V0TXM/OiBudW1iZXJcclxufVxyXG5cclxuLyoqIFx1NUY1Mlx1NEUwMFx1NTMxNlx1NEUwMFx1Njc2MVx1NkQ4OFx1NjA2Rlx1NjVGNlx1NzUyOFx1NTIzMFx1NzY4NFx1NTkxNlx1OTBFOFx1NEZFMVx1NjA2Rlx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIE5vcm1hbGl6ZU9wdGlvbnMge1xyXG4gIC8qKiBcdTY3M0FcdTU2NjhcdTRFQkEgUVEgXHU1M0Y3XHVGRjFBXHU3NTI4XHU2NzY1XHU1MjI0XHU1QjlBIGF0Qm90XHVGRjBDXHU0RTVGXHU3NTI4XHU2NzY1XHU1M0JCXHU2Mzg5XHU1QkY5XHU2NzNBXHU1NjY4XHU0RUJBXHU4MUVBXHU1REYxXHU3Njg0IEAgXHU2NTg3XHU2NzJDXHUzMDAyICovXHJcbiAgc2VsZlVpbj86IHN0cmluZ1xyXG59XHJcblxyXG4vKipcclxuICogXHU2MjhBXHU2NzJBXHU3N0U1XHU1MDNDXHU2NTM2XHU3QTg0XHU2MjEwXHU2NzA5XHU5NjUwXHU2NTcwXHU1QjU3XHVGRjBDXHU5NzVFXHU2NTcwXHU1QjU3XHU4RkQ0XHU1NkRFIG51bGxcdTMwMDJcclxuICogQHBhcmFtIHZhbHVlIFx1NTM5Rlx1NTlDQlx1NTAzQ1x1RkYwOFx1NTNFRlx1ODBGRFx1NjYyRlx1NjU3MFx1NUI1N1x1NUI1N1x1N0IyNlx1NEUzMlx1RkYwOVx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTY1NzBcdTVCNTdcdTYyMTYgbnVsbFx1MzAwMlxyXG4gKi9cclxuZnVuY3Rpb24gbnVtYmVyT3JOdWxsKHZhbHVlOiB1bmtub3duKTogbnVtYmVyIHwgbnVsbCB7XHJcbiAgY29uc3QgcGFyc2VkID1cclxuICAgIHR5cGVvZiB2YWx1ZSA9PT0gJ251bWJlcicgPyB2YWx1ZSA6IHR5cGVvZiB2YWx1ZSA9PT0gJ3N0cmluZycgJiYgdmFsdWUudHJpbSgpICE9PSAnJyA/IE51bWJlcih2YWx1ZSkgOiBOdW1iZXIuTmFOXHJcbiAgcmV0dXJuIE51bWJlci5pc0Zpbml0ZShwYXJzZWQpID8gcGFyc2VkIDogbnVsbFxyXG59XHJcblxyXG4vKipcclxuICogXHU2MjhBXHU3OUQyXHU3RUE3IC8gXHU2QkVCXHU3OUQyXHU3RUE3XHU2NUY2XHU5NUY0XHU2MjMzXHU3RURGXHU0RTAwXHU2MjEwXHU2QkVCXHU3OUQyXHVGRjFCXHU3RjNBXHU2NUY2XHU5NUY0XHU4RkQ0XHU1NkRFIDBcdUZGMDhcdThDMDNcdTc1MjhcdTY1QjlcdTYzMDlcdTMwMENcdTY3MkFcdTc3RTVcdTY1RjZcdTk1RjRcdTMwMERcdTU5MDRcdTc0MDZcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIHRpbWUgXHU3RjUxXHU1MTczXHU3RUQ5XHU3Njg0IHRpbWUgXHU1QjU3XHU2QkI1XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NkJFQlx1NzlEMlx1NjVGNlx1OTVGNFx1NjIzM1x1MzAwMlxyXG4gKi9cclxuZnVuY3Rpb24gdG9NaWxsaXModGltZTogdW5rbm93bik6IG51bWJlciB7XHJcbiAgY29uc3QgdmFsdWUgPSBudW1iZXJPck51bGwodGltZSlcclxuICBpZiAodmFsdWUgPT09IG51bGwgfHwgdmFsdWUgPD0gMCkgcmV0dXJuIDBcclxuICByZXR1cm4gTWF0aC5yb3VuZCh2YWx1ZSA+IDFlMTIgPyB2YWx1ZSA6IHZhbHVlICogMTAwMClcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NjI4QVx1NkQ4OFx1NjA2Rlx1NkJCNVx1NUY1Mlx1NEUwMFx1NTMxNlx1NjIxMFx1N0VBRlx1NjU4N1x1NUI1N1x1MzAwMVx1NkJCNVx1N0M3Qlx1NTc4Qlx1MzAwMUBcdTY3M0FcdTU2NjhcdTRFQkFcdTMwMDFcdTU2REVcdTU5MERcdTc2RUVcdTY4MDdcdTMwMDJcclxuICogXHU1QjU3XHU3QjI2XHU0RTMyXHU1RjYyXHU1RjBGXHU3Njg0IENRIFx1NzgwMVx1NTNFQVx1NTNENlx1NTNCQlx1NjM4OSBDUSBcdTY4MDdcdThCQjBcdTU0MEVcdTc2ODRcdTdFQUZcdTY1ODdcdTVCNTdcdUZGMDhcdTRFMEVcdTUzQzJcdTgwMDNcdTk4NzlcdTc2RUUgaW5ib3VuZC5qcyBcdTU0MENcdTUzRTNcdTVGODRcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIHJhdyBcdTZEODhcdTYwNkZcdTZCQjVcdTY1NzBcdTdFQzRcdTYyMTZcdTUzOUZcdTU5Q0JcdTVCNTdcdTdCMjZcdTRFMzJcdTMwMDJcclxuICogQHBhcmFtIHNlbGZVaW4gXHU2NzNBXHU1NjY4XHU0RUJBIFFRIFx1NTNGN1x1RkYwOFx1N0E3QVx1NEUzMlx1ODg2OFx1NzkzQVx1NEUwRFx1NzdFNVx1OTA1M1x1RkYwQ1x1NkI2NFx1NjVGNlx1NEVGQlx1NEY1NSBAIFx1OTBGRFx1NjMwOVx1MzAwQ0BcdTY3RDBcdTRFQkFcdTMwMERcdThCQjBcdTVGNTVcdUZGMDlcdTMwMDJcclxuICogQHJldHVybnMgXHU1RjUyXHU0RTAwXHU1MzE2XHU3RUQzXHU2NzlDXHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiBub3JtYWxpemVNZXNzYWdlKFxyXG4gIHJhdzogdW5rbm93bixcclxuICBzZWxmVWluOiBzdHJpbmcsXHJcbik6IHsgdGV4dDogc3RyaW5nOyBzZWdzOiBzdHJpbmdbXTsgYXRCb3Q6IGJvb2xlYW47IHJlcGx5VG86IHN0cmluZyB8IG51bGwgfSB7XHJcbiAgY29uc3Qgc2Vnczogc3RyaW5nW10gPSBbXVxyXG4gIGNvbnN0IHRleHRzOiBzdHJpbmdbXSA9IFtdXHJcbiAgbGV0IGF0Qm90ID0gZmFsc2VcclxuICBsZXQgcmVwbHlUbzogc3RyaW5nIHwgbnVsbCA9IG51bGxcclxuXHJcbiAgY29uc3Qgc2VnbWVudHM6IHVua25vd25bXSA9IEFycmF5LmlzQXJyYXkocmF3KVxyXG4gICAgPyByYXdcclxuICAgIDogdHlwZW9mIHJhdyA9PT0gJ3N0cmluZydcclxuICAgICAgPyBbeyB0eXBlOiAndGV4dCcsIGRhdGE6IHsgdGV4dDogcmF3LnJlcGxhY2UoL1xcW0NROlteXFxdXSpcXF0vZywgJycpIH0gfV1cclxuICAgICAgOiBbXVxyXG5cclxuICBmb3IgKGNvbnN0IGl0ZW0gb2Ygc2VnbWVudHMpIHtcclxuICAgIGlmICghaXRlbSB8fCB0eXBlb2YgaXRlbSAhPT0gJ29iamVjdCcpIGNvbnRpbnVlXHJcbiAgICBjb25zdCBzZWcgPSBpdGVtIGFzIHsgdHlwZT86IHVua25vd247IGRhdGE/OiB1bmtub3duIH1cclxuICAgIGNvbnN0IHR5cGUgPSB0eXBlb2Ygc2VnLnR5cGUgPT09ICdzdHJpbmcnID8gc2VnLnR5cGUgOiAnJ1xyXG4gICAgY29uc3QgZGF0YSA9IChzZWcuZGF0YSAmJiB0eXBlb2Ygc2VnLmRhdGEgPT09ICdvYmplY3QnID8gc2VnLmRhdGEgOiB7fSkgYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj5cclxuICAgIGlmICh0eXBlKSBzZWdzLnB1c2godHlwZSlcclxuICAgIHN3aXRjaCAodHlwZSkge1xyXG4gICAgICBjYXNlICd0ZXh0JzpcclxuICAgICAgICB0ZXh0cy5wdXNoKFN0cmluZyhkYXRhLnRleHQgPz8gJycpKVxyXG4gICAgICAgIGJyZWFrXHJcbiAgICAgIGNhc2UgJ2F0Jzoge1xyXG4gICAgICAgIGNvbnN0IHFxID0gU3RyaW5nKGRhdGEucXEgPz8gJycpXHJcbiAgICAgICAgaWYgKHNlbGZVaW4gIT09ICcnICYmIHFxID09PSBzZWxmVWluKSBhdEJvdCA9IHRydWVcclxuICAgICAgICBlbHNlIHRleHRzLnB1c2goYEAke1N0cmluZyhkYXRhLm5hbWUgPz8gcXEpfSBgKVxyXG4gICAgICAgIGJyZWFrXHJcbiAgICAgIH1cclxuICAgICAgY2FzZSAncmVwbHknOlxyXG4gICAgICAgIHJlcGx5VG8gPSBTdHJpbmcoZGF0YS5pZCA/PyAnJykgfHwgbnVsbFxyXG4gICAgICAgIGJyZWFrXHJcbiAgICAgIGNhc2UgJ2ZhY2UnOlxyXG4gICAgICAgIHRleHRzLnB1c2goJ1tcdTg4NjhcdTYwQzVdJylcclxuICAgICAgICBicmVha1xyXG4gICAgICBjYXNlICdtZmFjZSc6XHJcbiAgICAgICAgdGV4dHMucHVzaCgnW1x1ODg2OFx1NjBDNVx1NTMwNV0nKVxyXG4gICAgICAgIGJyZWFrXHJcbiAgICAgIGNhc2UgJ2ltYWdlJzpcclxuICAgICAgICB0ZXh0cy5wdXNoKCdbXHU1NkZFXHU3MjQ3XScpXHJcbiAgICAgICAgYnJlYWtcclxuICAgICAgY2FzZSAncmVjb3JkJzpcclxuICAgICAgICB0ZXh0cy5wdXNoKCdbXHU4QkVEXHU5N0YzXScpXHJcbiAgICAgICAgYnJlYWtcclxuICAgICAgY2FzZSAndmlkZW8nOlxyXG4gICAgICAgIHRleHRzLnB1c2goJ1tcdTg5QzZcdTk4OTFdJylcclxuICAgICAgICBicmVha1xyXG4gICAgICBjYXNlICdmaWxlJzpcclxuICAgICAgICB0ZXh0cy5wdXNoKGBbXHU2NTg3XHU0RUY2ICR7U3RyaW5nKGRhdGEubmFtZSA/PyBkYXRhLmZpbGUgPz8gJycpfV1gKVxyXG4gICAgICAgIGJyZWFrXHJcbiAgICAgIGNhc2UgJ2pzb24nOlxyXG4gICAgICBjYXNlICd4bWwnOlxyXG4gICAgICAgIHRleHRzLnB1c2goJ1tcdTUzNjFcdTcyNDdcdTZEODhcdTYwNkZdJylcclxuICAgICAgICBicmVha1xyXG4gICAgICBjYXNlICdwb2tlJzpcclxuICAgICAgICB0ZXh0cy5wdXNoKCdbXHU2MjMzXHU0RTAwXHU2MjMzXScpXHJcbiAgICAgICAgYnJlYWtcclxuICAgICAgY2FzZSAnZm9yd2FyZCc6XHJcbiAgICAgICAgdGV4dHMucHVzaCgnW1x1NTQwOFx1NUU3Nlx1OEY2Q1x1NTNEMV0nKVxyXG4gICAgICAgIGJyZWFrXHJcbiAgICAgIGRlZmF1bHQ6XHJcbiAgICAgICAgYnJlYWtcclxuICAgIH1cclxuICB9XHJcblxyXG4gIC8vIEAgXHU2QkI1XHU4MUVBXHU1RTI2XHU1QzNFXHU5NjhGXHU3QTdBXHU2ODNDXHVGRjBDXHU3MjQ3XHU2QkI1XHU5OTk2XHU1QzNFXHU1M0M4XHU1RTM4XHU2NzA5XHU3QTdBXHU2ODNDXHVGRjFBXHU1NDA4XHU1RTc2XHU1NDBFXHU2MjhBXHU4RkRFXHU3RUVEXHU3QTdBXHU2ODNDXHU2NTM2XHU2MjEwXHU0RTAwXHU0RTJBXHVGRjBDXHU5MDdGXHU1MTREXHUzMDBDQFx1Njc0RVx1NTZEQiAgXHU0RTAwXHU4RDc3XHUzMDBEXHJcbiAgY29uc3QgdGV4dCA9IHRleHRzXHJcbiAgICAuam9pbignJylcclxuICAgIC5yZXBsYWNlKC9bIFxcdF17Mix9L2csICcgJylcclxuICAgIC5yZXBsYWNlKC9cXHMrXFxuL2csICdcXG4nKVxyXG4gICAgLnRyaW0oKVxyXG4gIHJldHVybiB7IHRleHQsIHNlZ3MsIGF0Qm90LCByZXBseVRvIH1cclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NjI4QSBPbmVCb3QgXHU1MzlGXHU1OUNCXHU2RDg4XHU2MDZGXHU1RjUyXHU0RTAwXHU1MzE2XHU2MjEwIGZlZWQgXHU4QkIwXHU1RjU1XHUzMDAyXHJcbiAqIFx1NUI5RVx1NjVGNlx1NEU4Qlx1NEVGNlx1NEUwRVx1NTM4Nlx1NTNGMlx1NTZERVx1ODg2NVx1OTBGRFx1OEQ3MFx1OEZEOVx1NEUwMFx1NEVGRFx1RkYwQ1x1NEZERFx1OEJDMVx1NUU0Mlx1N0I0OVx1OTUyRVx1RkYwOG1pZCAvIHNlcSAvIFx1NTE4NVx1NUJCOVx1NTRDOFx1NUUwQ1x1RkYwOVx1NTNFM1x1NUY4NFx1NEUwMFx1ODFGNFx1MzAwMlxyXG4gKiBAcGFyYW0gbXNnIFx1NTM5Rlx1NTlDQlx1NkQ4OFx1NjA2Rlx1MzAwMlxyXG4gKiBAcGFyYW0gY2hhdElkIFx1NEYxQVx1OEJERCBpZFx1RkYwOCdncm91cDoxMjMnIHwgJ3ByaXZhdGU6Nzg5J1x1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gYmYgXHU1NkRFXHU4ODY1XHU1MzlGXHU1NkUwXHVGRjFCXHU1QjlFXHU2NUY2XHU2RDg4XHU2MDZGXHU0RjIwIG51bGxcdTMwMDJcclxuICogQHBhcmFtIG9wdGlvbnMuc2VsZlVpbiBcdTY3M0FcdTU2NjhcdTRFQkEgUVEgXHU1M0Y3XHVGRjBDXHU3NTI4XHU2NzY1XHU1MjI0XHU1QjlBIGF0Qm90XHUzMDAyXHJcbiAqIEByZXR1cm5zIGZlZWQgXHU4QkIwXHU1RjU1XHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gdG9GZWVkUmVjb3JkKFxyXG4gIG1zZzogSGlzdG9yeU1zZyxcclxuICBjaGF0SWQ6IHN0cmluZyxcclxuICBiZjogRmVlZFJlY29yZFsnYmYnXSxcclxuICBvcHRpb25zOiBOb3JtYWxpemVPcHRpb25zID0ge30sXHJcbik6IEZlZWRSZWNvcmQge1xyXG4gIGNvbnN0IHNlbmRlciA9IG1zZy5zZW5kZXIgPz8ge31cclxuICBjb25zdCB1aWQgPSBTdHJpbmcoc2VuZGVyLnVzZXJfaWQgPz8gbXNnLnVzZXJfaWQgPz8gJycpXHJcbiAgY29uc3QgbWVzc2FnZUlkID0gbXNnLm1lc3NhZ2VfaWQgPz8gbXNnLnJlYWxfaWRcclxuICBjb25zdCBub3JtYWxpemVkID0gbm9ybWFsaXplTWVzc2FnZShtc2cubWVzc2FnZSA/PyBtc2cucmF3X21lc3NhZ2UsIG9wdGlvbnMuc2VsZlVpbiA/PyAnJylcclxuXHJcbiAgcmV0dXJuIHtcclxuICAgIHY6IDEsXHJcbiAgICBjaGF0SWQsXHJcbiAgICBraW5kOiBjaGF0SWQuc3RhcnRzV2l0aCgnZ3JvdXA6JykgPyAnZ3JvdXAnIDogJ3ByaXZhdGUnLFxyXG4gICAgbWlkOiBtZXNzYWdlSWQgPT09IHVuZGVmaW5lZCB8fCBtZXNzYWdlSWQgPT09IG51bGwgfHwgbWVzc2FnZUlkID09PSAnJyA/IG51bGwgOiBTdHJpbmcobWVzc2FnZUlkKSxcclxuICAgIHNlcTogbnVtYmVyT3JOdWxsKG1zZy5tZXNzYWdlX3NlcSksXHJcbiAgICBhdDogdG9NaWxsaXMobXNnLnRpbWUpLFxyXG4gICAgdWlkLFxyXG4gICAgbmljazogU3RyaW5nKHNlbmRlci5jYXJkIHx8IHNlbmRlci5uaWNrbmFtZSB8fCB1aWQpLFxyXG4gICAgcm9sZTogU3RyaW5nKHNlbmRlci5yb2xlID8/ICcnKSxcclxuICAgIHRleHQ6IG5vcm1hbGl6ZWQudGV4dCxcclxuICAgIHNlZ3M6IG5vcm1hbGl6ZWQuc2VncyxcclxuICAgIGF0Qm90OiBub3JtYWxpemVkLmF0Qm90LFxyXG4gICAgcmVwbHlUbzogbm9ybWFsaXplZC5yZXBseVRvLFxyXG4gICAgcmVjYWxsZWQ6IGZhbHNlLFxyXG4gICAgc3JjOiBiZiA9PT0gbnVsbCA/ICdsaXZlJyA6ICdiYWNrZmlsbCcsXHJcbiAgICBiZixcclxuICB9XHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTRFQ0VcdTdGNTFcdTUxNzNcdTU0Q0RcdTVFOTRcdTkxQ0NcdTUzRDZcdTUxRkFcdTZEODhcdTYwNkZcdTY1NzBcdTdFQzRcdUZGMDhcdTUxN0NcdTVCQjkgZGF0YS5tZXNzYWdlcyBcdTRFMEVcdTk4NzZcdTVDNDIgbWVzc2FnZXMgXHU0RTI0XHU3OUNEXHU1MzA1XHU2Q0Q1XHVGRjA5XHUzMDAyXHJcbiAqIEBwYXJhbSBqc29uIFx1N0Y1MVx1NTE3M1x1NTRDRFx1NUU5NFx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTZEODhcdTYwNkZcdTY1NzBcdTdFQzRcdUZGMDhcdTk3NUVcdTVCRjlcdThDNjFcdTY3NjFcdTc2RUVcdTc2RjRcdTYzQTVcdTRFMjJcdTVGMDNcdUZGMDlcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIG1lc3NhZ2VzT2YoanNvbjogUmVjb3JkPHN0cmluZywgdW5rbm93bj4pOiBIaXN0b3J5TXNnW10ge1xyXG4gIGNvbnN0IGRhdGEgPSBqc29uLmRhdGEgJiYgdHlwZW9mIGpzb24uZGF0YSA9PT0gJ29iamVjdCcgPyAoanNvbi5kYXRhIGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+KSA6IHt9XHJcbiAgY29uc3QgbGlzdCA9IGRhdGEubWVzc2FnZXMgPz8ganNvbi5tZXNzYWdlc1xyXG4gIHJldHVybiBBcnJheS5pc0FycmF5KGxpc3QpID8gbGlzdC5maWx0ZXIoKGl0ZW0pOiBpdGVtIGlzIEhpc3RvcnlNc2cgPT4gQm9vbGVhbihpdGVtKSAmJiB0eXBlb2YgaXRlbSA9PT0gJ29iamVjdCcpIDogW11cclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NjJDOVx1NEUwMFx1OTg3NVx1NTM4Nlx1NTNGMlx1NkQ4OFx1NjA2Rlx1RkYwOFx1N0ZBNCAvIFx1NzlDMVx1ODA0QVx1NTE3MVx1NzUyOFx1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gZW5kcG9pbnQgXHU3RjUxXHU1MTczXHU1NzMwXHU1NzQwXHUzMDAyXHJcbiAqIEBwYXJhbSBhY3Rpb24gXHU1MkE4XHU0RjVDXHU1NDBEXHUzMDAyXHJcbiAqIEBwYXJhbSBpZEZpZWxkIFx1NEYxQVx1OEJERCBpZCBcdTc2ODRcdTVCNTdcdTZCQjVcdTU0MERcdUZGMDhncm91cF9pZCAvIHVzZXJfaWRcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIGlkIFx1NEYxQVx1OEJERFx1NTNGN1x1MzAwMlxyXG4gKiBAcGFyYW0gb3B0cyBcdTdGRkJcdTk4NzVcdTRFMEVcdThEODVcdTY1RjZcdTUzQzJcdTY1NzBcdTMwMDJcclxuICogQHJldHVybnMgXHU1MzlGXHU1OUNCXHU2RDg4XHU2MDZGXHU2NTcwXHU3RUM0XHVGRjFCXHU1OTMxXHU4RDI1XHU2MjlCXHU5NTE5XHVGRjA4XHU5NTE5XHU4QkVGXHU0RkUxXHU2MDZGXHU1NDJCXHU1MzlGXHU1NkUwXHVGRjA5XHVGRjBDXHU0RTBEXHU5MUNEXHU4QkQ1XHUzMDAyXHJcbiAqL1xyXG5hc3luYyBmdW5jdGlvbiBmZXRjaEhpc3RvcnkoXHJcbiAgZW5kcG9pbnQ6IE9uZUJvdEVuZHBvaW50LFxyXG4gIGFjdGlvbjogc3RyaW5nLFxyXG4gIGlkRmllbGQ6ICdncm91cF9pZCcgfCAndXNlcl9pZCcsXHJcbiAgaWQ6IHN0cmluZyxcclxuICBvcHRzOiBIaXN0b3J5T3B0aW9ucyxcclxuKTogUHJvbWlzZTxIaXN0b3J5TXNnW10+IHtcclxuICBpZiAoIWVuZHBvaW50Lmh0dHBVcmwpIHRocm93IG5ldyBFcnJvcignXHU2Q0ExXHU2NzA5IE9uZUJvdCBIVFRQIFx1NTczMFx1NTc0MFx1RkYxQVx1OEJGN1x1NTE0OFx1NTcyOCBTbm93THVtYSBcdTYzQTdcdTUyMzZcdTUzRjBcdTkxQ0NcdTVGMDBcdTRFMDBcdTRFMkEgSFRUUCBcdTY3MERcdTUyQTEnKVxyXG4gIGNvbnN0IG51bWVyaWMgPSBOdW1iZXIoU3RyaW5nKGlkIHx8ICcnKS50cmltKCkpXHJcbiAgaWYgKCFOdW1iZXIuaXNJbnRlZ2VyKG51bWVyaWMpIHx8IG51bWVyaWMgPD0gMCkgdGhyb3cgbmV3IEVycm9yKGAke2lkRmllbGR9IFx1NEUwRFx1NTQwOFx1NkNENVx1RkYxQSR7aWR9YClcclxuXHJcbiAgY29uc3QgcGF5bG9hZDogUmVjb3JkPHN0cmluZywgdW5rbm93bj4gPSB7IFtpZEZpZWxkXTogbnVtZXJpYywgY291bnQ6IG9wdHMuY291bnQgPz8gNTAgfVxyXG4gIGlmIChvcHRzLnNlcSAhPT0gdW5kZWZpbmVkKSBwYXlsb2FkLm1lc3NhZ2Vfc2VxID0gb3B0cy5zZXFcclxuXHJcbiAgbGV0IGpzb246IFJlY29yZDxzdHJpbmcsIHVua25vd24+XHJcbiAgdHJ5IHtcclxuICAgIGpzb24gPSBhd2FpdCBjYWxsQWN0aW9uKGVuZHBvaW50LCBhY3Rpb24sIHBheWxvYWQsIG9wdHMudGltZW91dE1zID8/IDgwMDApXHJcbiAgfSBjYXRjaCAoZXJyb3IpIHtcclxuICAgIHRocm93IG5ldyBFcnJvcihgJHthY3Rpb259IFx1OEJGN1x1NkM0Mlx1NTkzMVx1OEQyNVx1RkYxQSR7ZXJyb3JEZXRhaWwoZXJyb3IpfWApXHJcbiAgfVxyXG4gIGlmICghKGpzb24uc3RhdHVzID09PSAnb2snIHx8IGpzb24ucmV0Y29kZSA9PT0gMCkpIHRocm93IG5ldyBFcnJvcihgJHthY3Rpb259IFx1NTkzMVx1OEQyNVx1RkYxQSR7ZmFpbFRleHQoanNvbil9YClcclxuICByZXR1cm4gbWVzc2FnZXNPZihqc29uKVxyXG59XHJcblxyXG4vKipcclxuICogXHU2MkM5XHU3RkE0XHU4MDRBXHU1Mzg2XHU1M0YyXHUzMDAyXHJcbiAqIEBwYXJhbSBlbmRwb2ludCBcdTdGNTFcdTUxNzNcdTU3MzBcdTU3NDBcdTMwMDJcclxuICogQHBhcmFtIGdyb3VwSWQgXHU3RkE0XHU1M0Y3XHUzMDAyXHJcbiAqIEBwYXJhbSBvcHRzIFx1N0ZGQlx1OTg3NVx1NEUwRVx1OEQ4NVx1NjVGNlx1NTNDMlx1NjU3MFx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTUzOUZcdTU5Q0JcdTZEODhcdTYwNkZcdTY1NzBcdTdFQzRcdUZGMDhcdTdGNTFcdTUxNzNcdTdFRDlcdTc2ODRcdTk4N0FcdTVFOEZcdUZGMENcdTkwMUFcdTVFMzhcdTYzMDlcdTY1RjZcdTk1RjRcdTUzNDdcdTVFOEZcdUZGMDlcdTMwMDJcclxuICovXHJcbmV4cG9ydCBhc3luYyBmdW5jdGlvbiBmZXRjaEdyb3VwSGlzdG9yeShcclxuICBlbmRwb2ludDogT25lQm90RW5kcG9pbnQsXHJcbiAgZ3JvdXBJZDogc3RyaW5nLFxyXG4gIG9wdHM6IEhpc3RvcnlPcHRpb25zID0ge30sXHJcbik6IFByb21pc2U8SGlzdG9yeU1zZ1tdPiB7XHJcbiAgcmV0dXJuIGZldGNoSGlzdG9yeShlbmRwb2ludCwgJ2dldF9ncm91cF9tc2dfaGlzdG9yeScsICdncm91cF9pZCcsIGdyb3VwSWQsIG9wdHMpXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTYyQzlcdTc5QzFcdTgwNEFcdTUzODZcdTUzRjJcdTMwMDJcclxuICogQHBhcmFtIGVuZHBvaW50IFx1N0Y1MVx1NTE3M1x1NTczMFx1NTc0MFx1MzAwMlxyXG4gKiBAcGFyYW0gdXNlcklkIFx1NUJGOVx1NjVCOSBRUSBcdTUzRjdcdTMwMDJcclxuICogQHBhcmFtIG9wdHMgXHU3RkZCXHU5ODc1XHU0RTBFXHU4RDg1XHU2NUY2XHU1M0MyXHU2NTcwXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NTM5Rlx1NTlDQlx1NkQ4OFx1NjA2Rlx1NjU3MFx1N0VDNFx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGFzeW5jIGZ1bmN0aW9uIGZldGNoRnJpZW5kSGlzdG9yeShcclxuICBlbmRwb2ludDogT25lQm90RW5kcG9pbnQsXHJcbiAgdXNlcklkOiBzdHJpbmcsXHJcbiAgb3B0czogSGlzdG9yeU9wdGlvbnMgPSB7fSxcclxuKTogUHJvbWlzZTxIaXN0b3J5TXNnW10+IHtcclxuICByZXR1cm4gZmV0Y2hIaXN0b3J5KGVuZHBvaW50LCAnZ2V0X2ZyaWVuZF9tc2dfaGlzdG9yeScsICd1c2VyX2lkJywgdXNlcklkLCBvcHRzKVxyXG59XHJcbiIsICIvLyBMdW1hIFx1MDBCNyBcdTU2REVcdTg4NjUgd29ya2VyXHVGRjFBXHU2MjhBXHU3RjUxXHU1MTczXHU1Mzg2XHU1M0YyXHU4ODY1XHU4RkRCIGZlZWRcdUZGMENcdTVFNzZcdTYyOEFcdTMwMENcdTg4NjVcdTUyMzBcdTU0RUFcdTMwMERcdTMwMENcdTg4NjVcdTRFMERcdTUyMzBcdTU0RUFcdTMwMERcdThCQjBcdTRFMEJcdTY3NjVcclxuLy9cclxuLy8gXHU4QkJFXHU4QkExXHU4OUMxXHUzMDBBUVEgXHU2RDg4XHU2MDZGXHU2M0E1XHU2NTM2XHU0RTBFXHU1QjU4XHU1MEE4XHU2NzNBXHU1MjM2XHUzMDBCXHUwMEE3XHU1NkRCIC8gXHUwMEE3XHU0RTk0XHVGRjFBXHJcbi8vICAgLSBcdTUxNjhcdTVDNDBcdTUzNTUgd29ya2VyXHVGRjBDRklGTyBcdTRFMzJcdTg4NENcdUZGMENcdTRFMDBcdTRFMkFcdTRGMUFcdThCRERcdTYyQzlcdTVCOENcdTUxOERcdTRFMEJcdTRFMDBcdTRFMkFcdUZGMDhcdTk2NTBcdTkwMUZcdTk3NjBcdTZDRThcdTUxNjVcdTc2ODQgc2xlZXBcdUZGMENcdTZENEJcdThCRDVcdTRFMERcdTc3MUZcdTdCNDlcdUZGMDlcdUZGMUJcclxuLy8gICAtIFx1NEVDRVx1NjcwMFx1NjVCMFx1NUY4MFx1NTZERVx1N0ZGQlx1OTg3NVx1RkYwQ1x1NzZGNFx1NTIzMFx1NTQ3RFx1NEUyRFx1NkUzOFx1NjgwNyBsYXN0TWlkIC8gXHU3RkZCXHU1MjMwXHU1OTM0IC8gXHU4RkJFXHU0RTBBXHU5NjUwXHVGRjFCXHJcbi8vICAgLSBcdTU0N0RcdTRFMkRcdTZFMzhcdTY4MDcgXHUyMTkyIFx1NTA1Q1x1NkI2Mlx1N0ZGQlx1OTg3NVx1RkYxQlx1N0ZGQlx1NTIzMFx1NTkzNFx1NjcyQVx1NTQ3RFx1NEUyRCAvIFx1OEQ4NVx1NEUwQVx1OTY1MCBcdTIxOTIgXHU4QkIwIGdhcHMuanNvblx1RkYwQ1x1NTZERVx1N0I1NFx1MzAwQ1x1NEUzQVx1NEVDMFx1NEU0OFx1NjZGNFx1NjVFOVx1NzY4NFx1NkNBMVx1NjcwOVx1NEU4Nlx1MzAwRFx1RkYxQlxyXG4vLyAgIC0gXHU2MkM5XHU1MjMwXHU3Njg0XHU2RDg4XHU2MDZGXHU3RURGXHU0RTAwXHU4RDcwIHRvRmVlZFJlY29yZCArIGZlZWQuYXBwZW5kSWZBYnNlbnRcdUZGMENcdTRFMEUgbGl2ZSBcdTZENDFcdTk3NjBcdTVFNDJcdTdCNDlcdTk1MkVcdTgxRUFcdTcxMzZcdTkxQ0RcdTUzRTBcdTUzQkJcdTkxQ0RcdUZGMUJcclxuLy8gICAtIFx1NjdEMFx1OTg3NVx1NTkzMVx1OEQyNVx1NTNFQVx1OEJCMFx1NjVFNVx1NUZEN1x1MzAwMVx1NEUwRFx1ODFFQVx1NTJBOFx1OTFDRFx1OEJENVx1RkYwQ1x1N0VFN1x1N0VFRFx1NEUwQlx1NEUwMFx1NEUyQVx1NEYxQVx1OEJERFx1RkYwOFx1OTUxOVx1OEJFRlx1OEJBMVx1NjU3MFx1NEUwRVx1OTFDRFx1OEJENVx1NzU1OVx1N0VEOVx1N0I1Nlx1NzU2NVx1NUM0Mlx1RkYwOVx1MzAwMlxyXG5cclxuaW1wb3J0IHR5cGUgeyBMb2dTaW5rIH0gZnJvbSAnLi4vY29yZS9sb2dnZXIuanMnXHJcbmltcG9ydCB7IHRvRmVlZFJlY29yZCwgdHlwZSBIaXN0b3J5TXNnIH0gZnJvbSAnLi9oaXN0b3J5LmpzJ1xyXG5pbXBvcnQgdHlwZSB7IEZlZWQgfSBmcm9tICcuL2ZlZWQuanMnXHJcbmltcG9ydCB0eXBlIHsgQ3Vyc29yU3RvcmUsIEdhcFN0b3JlIH0gZnJvbSAnLi9jdXJzb3JzLmpzJ1xyXG5pbXBvcnQgdHlwZSB7IEN1cnNvciwgRmVlZFJlY29yZCB9IGZyb20gJy4vdHlwZXMuanMnXHJcblxyXG4vKiogXHU1NkRFXHU4ODY1XHU1MzlGXHU1NkUwXHVGRjFBXHU5OTk2XHU2QjIxXHU2Mzg4XHU0RTg4IC8gXHU1RjAwXHU2NzNBXHU4ODY1XHU5RjUwIC8gXHU5MUNEXHU4RkRFXHU4ODY1XHU5RjUwXHUzMDAyICovXHJcbmV4cG9ydCB0eXBlIEJhY2tmaWxsUmVhc29uID0gJ2dyYW50JyB8ICdyZXN0YXJ0JyB8ICdyZWNvbm5lY3QnXHJcblxyXG4vKiogXHU1NkRFXHU4ODY1XHU4RkRCXHU1RUE2XHVGRjFBXHU5NzYyXHU2NzdGXHU0RTBBXHU3Njg0XHUzMDBDXHU2QjYzXHU1NzI4XHU1NDBDXHU2QjY1XHU1Mzg2XHU1M0YyXHVGRjFBZG9uZS90b3RhbFx1MzAwRFx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIEJhY2tmaWxsUHJvZ3Jlc3Mge1xyXG4gIC8qKiBcdTRGMUFcdThCREQgaWRcdTMwMDIgKi9cclxuICBjaGF0SWQ6IHN0cmluZ1xyXG4gIC8qKiBcdTVERjJcdTUxNjVcdTVFOTNcdTY3NjFcdTY1NzBcdTMwMDIgKi9cclxuICBkb25lOiBudW1iZXJcclxuICAvKiogXHU2NzJDXHU2QjIxXHU0RTBBXHU5NjUwXHVGRjA4XHU2MDNCXHU2NzYxXHU2NTcwXHVGRjA5XHUzMDAyICovXHJcbiAgdG90YWw6IG51bWJlclxyXG59XHJcblxyXG4vKiogXHU1NkRFXHU4ODY1XHU0RjVDXHU0RTFBXHU3RUQzXHU2NzVGXHU3Njg0XHU5MDFBXHU3N0U1XHVGRjFBXHU2MjEwXHU1MjlGXHU0RTBFXHU1NDI2XHU5MEZEXHU1M0QxXHU0RTAwXHU2QjIxXHVGRjBDXHU4OEM1XHU5MTREXHU1QzQyXHU3NTI4XHU1QjgzXHU2RTA1XHU4RkRCXHU1RUE2XHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgQmFja2ZpbGxEb25lIHtcclxuICAvKiogXHU0RjFBXHU4QkREIGlkXHUzMDAyICovXHJcbiAgY2hhdElkOiBzdHJpbmdcclxuICAvKiogXHU1NkRFXHU4ODY1XHU1MzlGXHU1NkUwXHUzMDAyICovXHJcbiAgcmVhc29uOiBCYWNrZmlsbFJlYXNvblxyXG4gIC8qKiBcdTY3MkNcdTZCMjFcdTRGNUNcdTRFMUFcdTY2MkZcdTU0MjZcdTU2RTBcdTVGMDJcdTVFMzhcdTYzRDBcdTUyNERcdTdFRDNcdTY3NUZcdUZGMDhcdTdGRkJcdTk4NzVcdTU5MzFcdThEMjVcdTRFMERcdTdCOTdcdTVGMDJcdTVFMzhcdUZGMENcdTUzRUFcdTY3MDlcdTYxMEZcdTU5MTZcdTYyNERcdTRFM0EgdHJ1ZVx1RkYwOVx1MzAwMiAqL1xyXG4gIGVycm9yOiBib29sZWFuXHJcbn1cclxuXHJcbi8qKiBcdTU2REVcdTg4NjUgd29ya2VyIFx1NTFGQVx1NTNFM1x1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIEJhY2tmaWxsV29ya2VyIHtcclxuICAvKiogXHU1MTY1XHU5NjFGXHU0RTAwXHU2QjIxXHU1NkRFXHU4ODY1XHVGRjFCXHU0RTMyXHU4ODRDXHU2MjY3XHU4ODRDXHVGRjBDXHU4QzAzXHU3NTI4XHU1MzczXHU4RkQ0XHU1NkRFXHUzMDAyICovXHJcbiAgZW5xdWV1ZShqb2I6IHsgY2hhdElkOiBzdHJpbmc7IHJlYXNvbjogQmFja2ZpbGxSZWFzb24gfSk6IHZvaWRcclxuICAvKiogXHU2Q0U4XHU1MThDXHU4RkRCXHU1RUE2XHU1NkRFXHU4QzAzXHVGRjA4XHU1M0VGXHU1OTFBXHU2QjIxXHU2Q0U4XHU1MThDXHVGRjA5XHUzMDAyICovXHJcbiAgb25Qcm9ncmVzcyhjYjogKHByb2dyZXNzOiBCYWNrZmlsbFByb2dyZXNzKSA9PiB2b2lkKTogdm9pZFxyXG4gIC8qKiBcdTZDRThcdTUxOENcdTRGNUNcdTRFMUFcdTdFRDNcdTY3NUZcdTU2REVcdThDMDNcdUZGMDhcdTUzRUZcdTU5MUFcdTZCMjFcdTZDRThcdTUxOENcdUZGMDlcdUZGMENcdTc1MjhcdTY3NjVcdTYyOEFcdTMwMENcdTZCNjNcdTU3MjhcdTU0MENcdTZCNjVcdTMwMERcdTZFMDVcdTYzODlcdTMwMDIgKi9cclxuICBvbkRvbmUoY2I6IChkb25lOiBCYWNrZmlsbERvbmUpID0+IHZvaWQpOiB2b2lkXHJcbiAgLyoqIFx1N0I0OVx1OTYxRlx1NTIxN1x1OTFDQ1x1NjI0MFx1NjcwOVx1NEY1Q1x1NEUxQVx1OEREMVx1NUI4Q1x1RkYwOFx1NkQ0Qlx1OEJENVx1NEUwRVx1NTM3OFx1OEY3RFx1NjVGNlx1NzUyOFx1RkYwOVx1MzAwMiAqL1xyXG4gIGlkbGUoKTogUHJvbWlzZTx2b2lkPlxyXG59XHJcblxyXG4vKiogXHU2MjUzXHU1RjAwXHU1NkRFXHU4ODY1IHdvcmtlciBcdTk3MDBcdTg5ODFcdTc2ODRcdTRGOURcdThENTZcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBCYWNrZmlsbE9wdGlvbnMge1xyXG4gIC8qKiBmZWVkXHVGRjFBXHU1NkRFXHU4ODY1XHU3RUQzXHU2NzlDXHU4NDNEXHU1MjMwXHU4RkQ5XHU5MUNDXHUzMDAyICovXHJcbiAgZmVlZDogRmVlZFxyXG4gIC8qKiBcdTZFMzhcdTY4MDdcdUZGMUFcdTUxQjNcdTVCOUFcdTRFQ0VcdTU0RUFcdTYzQTVcdTRFMEFcdTMwMDFcdTg4NjVcdTVCOENcdTUxOTlcdTU2REVcdTMwMDIgKi9cclxuICBjdXJzb3JzOiBDdXJzb3JTdG9yZVxyXG4gIC8qKiBcdTdGM0FcdTUzRTNcdUZGMUFcdTg4NjVcdTRFMERcdTUyMzBcdTc2ODRcdTkwRThcdTUyMDZcdTc1NTlcdTc1RDVcdTMwMDIgKi9cclxuICBnYXBzOiBHYXBTdG9yZVxyXG4gIC8qKiBcdTYyQzlcdTRFMDBcdTk4NzVcdTUzODZcdTUzRjJcdUZGMUJzZXEgXHU0RTNBIHVuZGVmaW5lZCBcdTg4NjhcdTc5M0FcdTMwMENcdTY3MDBcdTY1QjBcdTRFMDBcdTk4NzVcdTMwMERcdTMwMDIgKi9cclxuICBmZXRjaDogKGNoYXRJZDogc3RyaW5nLCBwYWdlOiB7IHNlcT86IG51bWJlcjsgY291bnQ6IG51bWJlciB9KSA9PiBQcm9taXNlPEhpc3RvcnlNc2dbXT5cclxuICAvKiogXHU2QkNGXHU3OUNEXHU1MzlGXHU1NkUwXHU3Njg0XHU2QjIxXHU2NTcwXHU0RTBBXHU5NjUwXHVGRjBDXHU5RUQ4XHU4QkE0XHU5MTREIDUwMCAvIDIwMCAvIDUwXHUzMDAyICovXHJcbiAgbGltaXRzOiBSZWNvcmQ8QmFja2ZpbGxSZWFzb24sIG51bWJlcj5cclxuICAvKiogXHU1MzU1XHU5ODc1XHU2NzYxXHU2NTcwXHVGRjBDXHU5RUQ4XHU4QkE0IDUwXHUzMDAyICovXHJcbiAgcGFnZVNpemU/OiBudW1iZXJcclxuICAvKiogXHU3NkY4XHU5MEJCXHU0RTI0XHU2QjIxXHU4QkY3XHU2QzQyXHU0RTRCXHU5NUY0XHU3Njg0XHU3QjQ5XHU1Rjg1XHVGRjBDXHU5RUQ4XHU4QkE0IDUwMG1zXHUzMDAyICovXHJcbiAgcmVxdWVzdEludGVydmFsTXM/OiBudW1iZXJcclxuICAvKiogXHU3QjQ5XHU1Rjg1XHU1QjlFXHU3M0IwXHVGRjFCXHU2RDRCXHU4QkQ1XHU2Q0U4XHU1MTY1XHUzMDBDXHU1M0VBXHU2M0E4XHU4RkRCXHU1MDQ3XHU2NUY2XHU5NDlGXHUzMDBEXHU3Njg0XHU3MjQ4XHU2NzJDXHUzMDAyICovXHJcbiAgc2xlZXA/OiAobXM6IG51bWJlcikgPT4gUHJvbWlzZTx2b2lkPlxyXG4gIC8qKiBcdTUzRDZcdTVGNTNcdTUyNERcdTY1RjZcdTUyM0JcdUZGMENcdTlFRDhcdThCQTQgRGF0ZS5ub3dcdUZGMUJcdTZENEJcdThCRDVcdTZDRThcdTUxNjVcdTUwNDdcdTY1RjZcdTk0OUZcdTMwMDIgKi9cclxuICBub3c/OiAoKSA9PiBudW1iZXJcclxuICAvKiogXHU2NzNBXHU1NjY4XHU0RUJBIFFRIFx1NTNGN1x1RkYxQVx1NUY1Mlx1NEUwMFx1NTMxNlx1NjVGNlx1NTIyNFx1NUI5QSBhdEJvdFx1MzAwMiAqL1xyXG4gIHNlbGZVaW4/OiBzdHJpbmdcclxuICAvKiogXHU2NUU1XHU1RkQ3XHU1MUZBXHU1M0UzXHVGRjFBXHU1MzU1XHU5ODc1XHU1OTMxXHU4RDI1XHUzMDAxXHU0RjVDXHU0RTFBXHU1OTMxXHU4RDI1XHU2NUY2XHU1NDRBXHU4QjY2XHUzMDAyICovXHJcbiAgbG9nPzogTG9nU2lua1xyXG59XHJcblxyXG4vKiogXHU3RjNBXHU1M0UzXHU1MzlGXHU1NkUwXHU2NTg3XHU2ODQ4XHVGRjA4XHU5NzYyXHU2NzdGXHU0RTBFXHU2RDRCXHU4QkQ1XHU5MEZEXHU2MzA5XHU4RkQ5XHU0RTA5XHU0RTJBXHU1QjU3XHU3QjI2XHU0RTMyXHU2NUFEXHU4QTAwXHVGRjA5XHUzMDAyICovXHJcbmNvbnN0IEdBUF9SRUFTT04gPSB7XHJcbiAgLyoqIFx1OEZCRVx1NTIzMFx1NkIyMVx1NjU3MFx1NEUwQVx1OTY1MFx1RkYwQ1x1NjZGNFx1NjVFOVx1NzY4NFx1NkNBMVx1NjJDOVx1MzAwMiAqL1xyXG4gIGxpbWl0OiAnXHU4RDg1XHU0RTBBXHU5NjUwJyxcclxuICAvKiogXHU2NzA5XHU2RTM4XHU2ODA3XHU0RjQ2XHU3RkZCXHU1MjMwXHU1OTM0XHU0RTVGXHU2Q0ExXHU1NDdEXHU0RTJEXHVGRjBDXHU4QkY0XHU2NjBFXHU0RTJEXHU5NUY0XHU2NzA5XHU2NUFEXHU1QzQyXHUzMDAyICovXHJcbiAgY3Vyc29yTWlzczogJ1x1NTZERVx1NkVBRlx1NEUwRFx1NTIzMFx1NkUzOFx1NjgwNycsXHJcbiAgLyoqIFx1OTk5Nlx1NkIyMVx1NjM4OFx1NEU4OFx1NkNBMVx1NjcwOVx1NkUzOFx1NjgwN1x1RkYwQ1x1N0ZGQlx1NTIzMFx1N0Y1MVx1NTE3M1x1NUMzRFx1NTkzNFx1NEUzQVx1NkI2Mlx1MzAwMiAqL1xyXG4gIGdyYW50RW5kOiAnZ3JhbnRcdTU2REVcdTg4NjVcdTUyMzBcdTU5MzQnLFxyXG4gIC8qKiBcdTVGMDBcdTY3M0EgLyBcdTkxQ0RcdThGREVcdTY1RjZcdTZDQTFcdTY3MDlcdTZFMzhcdTY4MDdcdUZGMENcdTdGRkJcdTUyMzBcdTdGNTFcdTUxNzNcdTVDM0RcdTU5MzRcdTRFM0FcdTZCNjJcdTMwMDIgKi9cclxuICBzdGFydEVuZDogJ1x1NTQyRlx1NTJBOFx1NTZERVx1ODg2NVx1NTIzMFx1NTkzNCcsXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTc3MUZcdTdCNDlcdTVGODVcdUZGMUFcdTc1MUZcdTRFQTdcdTczQUZcdTU4ODNcdTc1MjhcdUZGMENcdTZENEJcdThCRDVcdTRFMDBcdTVGOEJcdTZDRThcdTUxNjVcdTUwNDdcdTc2ODRcdTMwMDJcclxuICogQHBhcmFtIG1zIFx1NkJFQlx1NzlEMlx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTUyMzBcdTcwQjlcdTU0MEUgcmVzb2x2ZVx1MzAwMlxyXG4gKi9cclxuZnVuY3Rpb24gcmVhbFNsZWVwKG1zOiBudW1iZXIpOiBQcm9taXNlPHZvaWQ+IHtcclxuICByZXR1cm4gbmV3IFByb21pc2UoKHJlc29sdmUpID0+IHNldFRpbWVvdXQocmVzb2x2ZSwgbXMpKVxyXG59XHJcblxyXG4vKipcclxuICogXHU0RUNFXHU0RTAwXHU5ODc1XHU1MzlGXHU1OUNCXHU2RDg4XHU2MDZGXHU5MUNDXHU1M0Q2XHU3RkZCXHU5ODc1XHU5NTFBXHU3MEI5XHVGRjA4XHU2NzJDXHU5ODc1XHU2NzAwXHU2NUU5XHU0RTAwXHU2NzYxXHU3Njg0IG1lc3NhZ2Vfc2VxXHVGRjA5XHUzMDAyXHJcbiAqIEBwYXJhbSBwYWdlIFx1NjcyQ1x1OTg3NVx1NkQ4OFx1NjA2Rlx1RkYwOFx1N0Y1MVx1NTE3M1x1NEUwMFx1ODIyQ1x1NjMwOVx1NjVGNlx1OTVGNFx1NTM0N1x1NUU4Rlx1RkYwOVx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTk1MUFcdTcwQjkgc2VxXHVGRjFCXHU2MkZGXHU0RTBEXHU1MjMwXHU4RkQ0XHU1NkRFIG51bGxcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIG9sZGVzdFNlcShwYWdlOiBIaXN0b3J5TXNnW10pOiBudW1iZXIgfCBudWxsIHtcclxuICBjb25zdCBmaXJzdCA9IHBhZ2VbMF1cclxuICBjb25zdCB2YWx1ZSA9IGZpcnN0Py5tZXNzYWdlX3NlcVxyXG4gIGNvbnN0IHBhcnNlZCA9XHJcbiAgICB0eXBlb2YgdmFsdWUgPT09ICdudW1iZXInID8gdmFsdWUgOiB0eXBlb2YgdmFsdWUgPT09ICdzdHJpbmcnICYmIHZhbHVlICE9PSAnJyA/IE51bWJlcih2YWx1ZSkgOiBOdW1iZXIuTmFOXHJcbiAgcmV0dXJuIE51bWJlci5pc0Zpbml0ZShwYXJzZWQpID8gcGFyc2VkIDogbnVsbFxyXG59XHJcblxyXG4vKipcclxuICogXHU1MjFCXHU1RUZBXHU1NkRFXHU4ODY1IHdvcmtlclx1RkYxQVx1NTNFQVx1NjcwOVx1NEUwMFx1Njc2MVx1NjI2N1x1ODg0Q1x1OTRGRVx1RkYwQ1x1NTE2NVx1OTYxRlx1NTM3M1x1NjM5Mlx1OTYxRlx1MzAwMlxyXG4gKiBAcGFyYW0gb3B0aW9ucyBcdTg5QzEgQmFja2ZpbGxPcHRpb25zXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NTZERVx1ODg2NSB3b3JrZXJcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBjcmVhdGVCYWNrZmlsbFdvcmtlcihvcHRpb25zOiBCYWNrZmlsbE9wdGlvbnMpOiBCYWNrZmlsbFdvcmtlciB7XHJcbiAgY29uc3Qge1xyXG4gICAgZmVlZCxcclxuICAgIGN1cnNvcnMsXHJcbiAgICBnYXBzLFxyXG4gICAgZmV0Y2g6IGZldGNoUGFnZSxcclxuICAgIGxpbWl0cyxcclxuICAgIHBhZ2VTaXplID0gNTAsXHJcbiAgICByZXF1ZXN0SW50ZXJ2YWxNcyA9IDUwMCxcclxuICAgIHNsZWVwID0gcmVhbFNsZWVwLFxyXG4gICAgbm93ID0gRGF0ZS5ub3csXHJcbiAgICBzZWxmVWluID0gJycsXHJcbiAgICBsb2csXHJcbiAgfSA9IG9wdGlvbnNcclxuXHJcbiAgLyoqIFx1NEUzMlx1ODg0Q1x1NjI2N1x1ODg0Q1x1OTRGRVx1RkYxQVx1NjI0MFx1NjcwOVx1NEY1Q1x1NEUxQVx1NjM5Mlx1NTcyOFx1OEZEOVx1NEUwMFx1Njc2MVx1OTRGRVx1NEUwQVx1MzAwMiAqL1xyXG4gIGxldCB0YWlsOiBQcm9taXNlPHZvaWQ+ID0gUHJvbWlzZS5yZXNvbHZlKClcclxuICAvKiogXHU1MTY4XHU1QzQwXHU1REYyXHU1M0QxXHU1MUZBXHU3Njg0XHU4QkY3XHU2QzQyXHU2NTcwXHVGRjFBXHU1M0VBXHU2NzA5XHU1QjgzXHU0RTNBIDAgXHU2NUY2XHU3QjJDXHU0RTAwXHU5ODc1XHU3QUNCXHU1MjNCXHU1M0QxXHVGRjBDXHU0RTRCXHU1NDBFXHU2QkNGXHU5ODc1XHU1MTQ4XHU3QjQ5XHU0RTAwXHU2QjIxXHUzMDAyICovXHJcbiAgbGV0IHJlcXVlc3RzID0gMFxyXG4gIC8qKiBcdThGREJcdTVFQTZcdTU2REVcdThDMDNcdTUyMTdcdTg4NjhcdTMwMDIgKi9cclxuICBjb25zdCBwcm9ncmVzc0NiczogQXJyYXk8KHByb2dyZXNzOiBCYWNrZmlsbFByb2dyZXNzKSA9PiB2b2lkPiA9IFtdXHJcbiAgLyoqIFx1NEY1Q1x1NEUxQVx1N0VEM1x1Njc1Rlx1NTZERVx1OEMwM1x1NTIxN1x1ODg2OFx1MzAwMiAqL1xyXG4gIGNvbnN0IGRvbmVDYnM6IEFycmF5PChkb25lOiBCYWNrZmlsbERvbmUpID0+IHZvaWQ+ID0gW11cclxuXHJcbiAgLyoqXHJcbiAgICogXHU1RTdGXHU2NEFEXHU4RkRCXHU1RUE2XHU3RUQ5XHU2MjQwXHU2NzA5XHU2Q0U4XHU1MThDXHU2NUI5XHVGRjFCXHU1NkRFXHU4QzAzXHU3NTI4XHU1QjgzXHU4MUVBXHU1REYxXHU1MUZBXHU5NTE5XHU0RTVGXHU0RTBEXHU4MEZEXHU1RTI2XHU1RDI5IHdvcmtlclx1MzAwMlxyXG4gICAqIEBwYXJhbSBwcm9ncmVzcyBcdThGREJcdTVFQTZcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBlbWl0KHByb2dyZXNzOiBCYWNrZmlsbFByb2dyZXNzKTogdm9pZCB7XHJcbiAgICBmb3IgKGNvbnN0IGNiIG9mIHByb2dyZXNzQ2JzKSB7XHJcbiAgICAgIHRyeSB7XHJcbiAgICAgICAgY2IocHJvZ3Jlc3MpXHJcbiAgICAgIH0gY2F0Y2ggKGVycm9yKSB7XHJcbiAgICAgICAgbG9nPy53YXJuKGBcdTU2REVcdTg4NjVcdThGREJcdTVFQTZcdTU2REVcdThDMDNcdTVGMDJcdTVFMzhcdUZGMUEke2Vycm9yIGluc3RhbmNlb2YgRXJyb3IgPyBlcnJvci5tZXNzYWdlIDogU3RyaW5nKGVycm9yKX1gKVxyXG4gICAgICB9XHJcbiAgICB9XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTVFN0ZcdTY0QURcdTRGNUNcdTRFMUFcdTdFRDNcdTY3NUZcdUZGMUJcdTU0MENcdTY4MzdcdTRFMERcdTUxNDFcdThCQjhcdTU2REVcdThDMDNcdTVGMDJcdTVFMzhcdTVGNzFcdTU0Q0RcdTk2MUZcdTUyMTdcdTMwMDJcclxuICAgKiBAcGFyYW0gZG9uZSBcdTdFRDNcdTY3NUZcdTRGRTFcdTYwNkZcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBlbWl0RG9uZShkb25lOiBCYWNrZmlsbERvbmUpOiB2b2lkIHtcclxuICAgIGZvciAoY29uc3QgY2Igb2YgZG9uZUNicykge1xyXG4gICAgICB0cnkge1xyXG4gICAgICAgIGNiKGRvbmUpXHJcbiAgICAgIH0gY2F0Y2ggKGVycm9yKSB7XHJcbiAgICAgICAgbG9nPy53YXJuKGBcdTU2REVcdTg4NjVcdTdFRDNcdTY3NUZcdTU2REVcdThDMDNcdTVGMDJcdTVFMzhcdUZGMUEke2Vycm9yIGluc3RhbmNlb2YgRXJyb3IgPyBlcnJvci5tZXNzYWdlIDogU3RyaW5nKGVycm9yKX1gKVxyXG4gICAgICB9XHJcbiAgICB9XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdThERDFcdTRFMDBcdTRFMkFcdTRGMUFcdThCRERcdTc2ODRcdTU2REVcdTg4NjVcdUZGMUFcdTdGRkJcdTk4NzUgXHUyMTkyIFx1NTE2NVx1NUU5MyBcdTIxOTIgXHU1NDdEXHU0RTJEL1x1NTIzMFx1NTkzNC9cdThEODVcdTk2NTAgXHUyMTkyIFx1NTE5OVx1NkUzOFx1NjgwN1x1NEUwRVx1N0YzQVx1NTNFM1x1MzAwMlxyXG4gICAqIEBwYXJhbSBqb2IgXHU0RjFBXHU4QkREXHU0RTBFXHU1MzlGXHU1NkUwXHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICovXHJcbiAgYXN5bmMgZnVuY3Rpb24gYmFja2ZpbGxDaGF0KGpvYjogeyBjaGF0SWQ6IHN0cmluZzsgcmVhc29uOiBCYWNrZmlsbFJlYXNvbiB9KTogUHJvbWlzZTx2b2lkPiB7XHJcbiAgICBjb25zdCBjYXAgPSBNYXRoLm1heCgwLCBsaW1pdHNbam9iLnJlYXNvbl0pXHJcbiAgICBjb25zdCBjdXJzb3IgPSBjdXJzb3JzLmdldChqb2IuY2hhdElkKVxyXG4gICAgLyoqIFx1NjcwOVx1NkUzOFx1NjgwN1x1NjI0RFx1OEMwOFx1NUY5N1x1NEUwQVx1MzAwQ1x1NTQ3RFx1NEUyRFx1MzAwRFx1RkYxQlx1NkNBMVx1NjcwOVx1NkUzOFx1NjgwN1x1NUMzMVx1NjYyRlx1OTk5Nlx1NkIyMVx1NjM4OFx1NEU4OFx1MzAwMiAqL1xyXG4gICAgY29uc3QgaGl0TWlkID0gY3Vyc29yPy5sYXN0TWlkID8/IG51bGxcclxuICAgIGNvbnN0IGNvbGxlY3RlZDogRmVlZFJlY29yZFtdID0gW11cclxuICAgIGxldCBzZXE6IG51bWJlciB8IHVuZGVmaW5lZFxyXG4gICAgbGV0IGZldGNoZWQgPSAwXHJcbiAgICBsZXQgaGl0ID0gZmFsc2VcclxuICAgIGxldCByZWFjaGVkRW5kID0gZmFsc2VcclxuXHJcbiAgICB3aGlsZSAoZmV0Y2hlZCA8IGNhcCkge1xyXG4gICAgICBpZiAocmVxdWVzdHMgPiAwKSBhd2FpdCBzbGVlcChyZXF1ZXN0SW50ZXJ2YWxNcylcclxuICAgICAgY29uc3QgY291bnQgPSBNYXRoLm1pbihwYWdlU2l6ZSwgY2FwIC0gZmV0Y2hlZClcclxuICAgICAgbGV0IHBhZ2U6IEhpc3RvcnlNc2dbXVxyXG4gICAgICB0cnkge1xyXG4gICAgICAgIHBhZ2UgPSBhd2FpdCBmZXRjaFBhZ2Uoam9iLmNoYXRJZCwgeyBzZXEsIGNvdW50IH0pXHJcbiAgICAgICAgcmVxdWVzdHMgKz0gMVxyXG4gICAgICB9IGNhdGNoIChlcnJvcikge1xyXG4gICAgICAgIGxvZz8ud2FybihcclxuICAgICAgICAgIGBcdTU2REVcdTg4NjUgJHtqb2IuY2hhdElkfSBcdTdCMkMgJHtyZXF1ZXN0cyArIDF9IFx1NkIyMVx1OEJGN1x1NkM0Mlx1NTkzMVx1OEQyNVx1RkYxQSR7ZXJyb3IgaW5zdGFuY2VvZiBFcnJvciA/IGVycm9yLm1lc3NhZ2UgOiBTdHJpbmcoZXJyb3IpfWAsXHJcbiAgICAgICAgKVxyXG4gICAgICAgIHJldHVyblxyXG4gICAgICB9XHJcblxyXG4gICAgICBpZiAocGFnZS5sZW5ndGggPT09IDApIHtcclxuICAgICAgICByZWFjaGVkRW5kID0gdHJ1ZVxyXG4gICAgICAgIGJyZWFrXHJcbiAgICAgIH1cclxuXHJcbiAgICAgIGNvbnN0IHJlY29yZHMgPSBwYWdlLm1hcCgobXNnKSA9PiB0b0ZlZWRSZWNvcmQobXNnLCBqb2IuY2hhdElkLCBqb2IucmVhc29uLCB7IHNlbGZVaW4gfSkpXHJcbiAgICAgIGZlZWQuYXBwZW5kSWZBYnNlbnQocmVjb3JkcylcclxuICAgICAgY29sbGVjdGVkLnB1c2goLi4ucmVjb3JkcylcclxuICAgICAgZmV0Y2hlZCArPSBwYWdlLmxlbmd0aFxyXG4gICAgICBlbWl0KHsgY2hhdElkOiBqb2IuY2hhdElkLCBkb25lOiBmZXRjaGVkLCB0b3RhbDogY2FwIH0pXHJcblxyXG4gICAgICBpZiAoaGl0TWlkICE9PSBudWxsICYmIHBhZ2Uuc29tZSgobXNnKSA9PiBTdHJpbmcobXNnLm1lc3NhZ2VfaWQgPz8gbXNnLnJlYWxfaWQgPz8gJycpID09PSBoaXRNaWQpKSB7XHJcbiAgICAgICAgaGl0ID0gdHJ1ZVxyXG4gICAgICAgIGJyZWFrXHJcbiAgICAgIH1cclxuXHJcbiAgICAgIGNvbnN0IG5leHRTZXEgPSBvbGRlc3RTZXEocGFnZSlcclxuICAgICAgaWYgKHBhZ2UubGVuZ3RoIDwgY291bnQgfHwgbmV4dFNlcSA9PT0gbnVsbCB8fCBuZXh0U2VxID09PSBzZXEpIHtcclxuICAgICAgICByZWFjaGVkRW5kID0gdHJ1ZVxyXG4gICAgICAgIGJyZWFrXHJcbiAgICAgIH1cclxuICAgICAgc2VxID0gbmV4dFNlcVxyXG4gICAgfVxyXG5cclxuICAgIC8vIFx1NkNBMVx1NTQ3RFx1NEUyRFx1NkUzOFx1NjgwN1x1RkYxQVx1ODk4MVx1NEU0OFx1OEQ4NVx1NEU4Nlx1NEUwQVx1OTY1MFx1RkYwQ1x1ODk4MVx1NEU0OFx1N0Y1MVx1NTE3M1x1NUMzMVx1OEZEOVx1NEU0OFx1NTkxQVx1RkYwQ1x1NEUyNFx1NzlDRFx1OTBGRFx1ODk4MVx1NzU1OVx1NzVENVxyXG4gICAgaWYgKCFoaXQpIHtcclxuICAgICAgaWYgKGZldGNoZWQgPj0gY2FwKSB7XHJcbiAgICAgICAgZ2Fwcy5yZWNvcmQoeyBjaGF0SWQ6IGpvYi5jaGF0SWQsIGF0OiBub3coKSwgcmVhc29uOiBHQVBfUkVBU09OLmxpbWl0LCBiZjogam9iLnJlYXNvbiB9KVxyXG4gICAgICB9IGVsc2UgaWYgKHJlYWNoZWRFbmQpIHtcclxuICAgICAgICBnYXBzLnJlY29yZCh7XHJcbiAgICAgICAgICBjaGF0SWQ6IGpvYi5jaGF0SWQsXHJcbiAgICAgICAgICBhdDogbm93KCksXHJcbiAgICAgICAgICByZWFzb246XHJcbiAgICAgICAgICAgIGhpdE1pZCA9PT0gbnVsbFxyXG4gICAgICAgICAgICAgID8gam9iLnJlYXNvbiA9PT0gJ2dyYW50J1xyXG4gICAgICAgICAgICAgICAgPyBHQVBfUkVBU09OLmdyYW50RW5kXHJcbiAgICAgICAgICAgICAgICA6IEdBUF9SRUFTT04uc3RhcnRFbmRcclxuICAgICAgICAgICAgICA6IEdBUF9SRUFTT04uY3Vyc29yTWlzcyxcclxuICAgICAgICAgIGZyb21NaWQ6IGhpdE1pZCxcclxuICAgICAgICAgIGJmOiBqb2IucmVhc29uLFxyXG4gICAgICAgIH0pXHJcbiAgICAgIH1cclxuICAgIH1cclxuXHJcbiAgICAvLyBcdTZFMzhcdTY4MDdcdTUzRDZcdTMwMENcdTY3MkNcdTZCMjFcdTYyQzlcdTUyMzBcdTc2ODRcdTY3MDBcdTY1QjBcdTRFMDBcdTY3NjFcdTMwMERcdUZGMUFcdTRFMEJcdTZCMjFcdTVGMDBcdTY3M0EvXHU5MUNEXHU4RkRFXHU0RUNFXHU4RkQ5XHU5MUNDXHU1RjgwXHU0RTBBXHU2M0E1XHJcbiAgICBpZiAoY29sbGVjdGVkLmxlbmd0aCA+IDApIHtcclxuICAgICAgbGV0IG5ld2VzdCA9IGNvbGxlY3RlZFswXSBhcyBGZWVkUmVjb3JkXHJcbiAgICAgIGZvciAoY29uc3QgcmVjIG9mIGNvbGxlY3RlZCkgaWYgKHJlYy5hdCA+PSBuZXdlc3QuYXQpIG5ld2VzdCA9IHJlY1xyXG4gICAgICBjdXJzb3JzLnNldChqb2IuY2hhdElkLCB7IGxhc3RNaWQ6IG5ld2VzdC5taWQsIGxhc3RTZXE6IG5ld2VzdC5zZXEsIGxhc3RBdDogbmV3ZXN0LmF0IH0gc2F0aXNmaWVzIEN1cnNvcilcclxuICAgIH1cclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1OEREMVx1NEUwMFx1NEUyQVx1NEY1Q1x1NEUxQVx1RkYxQVx1NEVGQlx1NEY1NVx1NUYwMlx1NUUzOFx1OTBGRFx1NTNFQVx1OEJCMFx1NjVFNVx1NUZEN1x1RkYwQ1x1NEZERFx1OEJDMVx1OTYxRlx1NTIxN1x1NEUwRFx1NjVBRFx1MzAwMlxyXG4gICAqIEBwYXJhbSBqb2IgXHU0RjVDXHU0RTFBXHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICovXHJcbiAgYXN5bmMgZnVuY3Rpb24gcnVuKGpvYjogeyBjaGF0SWQ6IHN0cmluZzsgcmVhc29uOiBCYWNrZmlsbFJlYXNvbiB9KTogUHJvbWlzZTx2b2lkPiB7XHJcbiAgICBsZXQgZXJyb3IgPSBmYWxzZVxyXG4gICAgdHJ5IHtcclxuICAgICAgYXdhaXQgYmFja2ZpbGxDaGF0KGpvYilcclxuICAgIH0gY2F0Y2ggKGVycikge1xyXG4gICAgICBlcnJvciA9IHRydWVcclxuICAgICAgbG9nPy53YXJuKGBcdTU2REVcdTg4NjUgJHtqb2IuY2hhdElkfSBcdTVGMDJcdTVFMzhcdUZGMUEke2VyciBpbnN0YW5jZW9mIEVycm9yID8gZXJyLm1lc3NhZ2UgOiBTdHJpbmcoZXJyKX1gKVxyXG4gICAgfSBmaW5hbGx5IHtcclxuICAgICAgZW1pdERvbmUoeyBjaGF0SWQ6IGpvYi5jaGF0SWQsIHJlYXNvbjogam9iLnJlYXNvbiwgZXJyb3IgfSlcclxuICAgIH1cclxuICB9XHJcblxyXG4gIHJldHVybiB7XHJcbiAgICBlbnF1ZXVlKGpvYjogeyBjaGF0SWQ6IHN0cmluZzsgcmVhc29uOiBCYWNrZmlsbFJlYXNvbiB9KTogdm9pZCB7XHJcbiAgICAgIHRhaWwgPSB0YWlsLnRoZW4oKCkgPT4gcnVuKGpvYikpXHJcbiAgICB9LFxyXG5cclxuICAgIG9uUHJvZ3Jlc3MoY2I6IChwcm9ncmVzczogQmFja2ZpbGxQcm9ncmVzcykgPT4gdm9pZCk6IHZvaWQge1xyXG4gICAgICBwcm9ncmVzc0Nicy5wdXNoKGNiKVxyXG4gICAgfSxcclxuXHJcbiAgICBvbkRvbmUoY2I6IChkb25lOiBCYWNrZmlsbERvbmUpID0+IHZvaWQpOiB2b2lkIHtcclxuICAgICAgZG9uZUNicy5wdXNoKGNiKVxyXG4gICAgfSxcclxuXHJcbiAgICBhc3luYyBpZGxlKCk6IFByb21pc2U8dm9pZD4ge1xyXG4gICAgICBhd2FpdCB0YWlsXHJcbiAgICB9LFxyXG4gIH1cclxufVxyXG4iLCAiLy8gTHVtYSBcdTAwQjcgXHU2RTM4XHU2ODA3XHU0RTBFXHU3RjNBXHU1M0UzXHU3Njg0XHU1QzBGXHU4QkZCXHU1MTk5XHU1QzAxXHU4OEM1XHVGRjA4XHU3RUFGXHU5MDNCXHU4RjkxXHVGRjBDXHU0RTBEXHU0RjlEXHU4RDU2IERTSCAvIE9uZUJvdFx1RkYwOVxyXG4vL1xyXG4vLyBcdTRFMjRcdTRFMkFcdTY1ODdcdTRFRjZcdUZGMUFcclxuLy8gICBjdXJzb3JzLmpzb24gIFx1NkJDRlx1NEYxQVx1OEJERFx1NEUwMFx1NjgzQ1x1NkUzOFx1NjgwN1x1RkYwQ1x1NUU3M1x1OTRGQVx1NjIxMCB7IFwiZ3JvdXA6MTIzXCI6IHsgbGFzdE1pZCwgbGFzdFNlcSwgbGFzdEF0IH0gfVx1RkYwOFx1OEJCRVx1OEJBMSBcdTAwQTc1LjNcdUZGMDlcclxuLy8gICBnYXBzLmpzb24gICAgIFx1ODg2NVx1NEUwRFx1NTZERVx1Njc2NVx1NzY4NFx1N0YzQVx1NTNFM1x1NjU3MFx1N0VDNFx1RkYwQ1x1NTZERVx1N0I1NFx1MzAwQ1x1NEUzQVx1NEVDMFx1NEU0OFx1NjZGNFx1NjVFOS9cdTY3RDBcdTZCQjVcdTY1RjZcdTk1RjRcdTZDQTFcdTY3MDlcdTRFODZcdTMwMERcdUZGMDhcdThCQkVcdThCQTEgXHUwMEE3NS40XHVGRjA5XHJcbi8vXHJcbi8vIFx1OEJGQlx1NTE5OVx1NTNFM1x1NUY4NFx1RkYxQVx1OEY3RFx1NTE2NVx1NEUwMFx1NkIyMVx1OEZEQlx1NTE4NVx1NUI1OFx1RkYwQ1x1NkJDRlx1NkIyMVx1NTNEOFx1NjZGNFx1NjU3NFx1NEY1M1x1NTM5Rlx1NUI1MFx1ODQzRFx1NzZEOFx1RkYwOGNvcmUvc3RvcmUudHMgXHU3Njg0IHdyaXRlSnNvblx1RkYwOVx1RkYxQlxyXG4vLyBcdTY1ODdcdTRFRjZcdTUxOTlcdTU3NEZcdTY1RjZcdTYzMDlcdTdBN0FcdTY1NzBcdTYzNkVcdTU5MDRcdTc0MDZcdTVFNzZcdTU0NEFcdThCNjZcdUZGMENcdThGREJcdTdBMEJcdTRFMERcdTVEMjlcdTMwMDJcclxuXHJcbmltcG9ydCB7IGV4aXN0c1N5bmMgfSBmcm9tICdub2RlOmZzJ1xyXG5pbXBvcnQgeyBqb2luIH0gZnJvbSAnbm9kZTpwYXRoJ1xyXG5cclxuaW1wb3J0IHR5cGUgeyBMb2dTaW5rIH0gZnJvbSAnLi4vY29yZS9sb2dnZXIuanMnXHJcbmltcG9ydCB7IHJlYWRKc29uLCB3cml0ZUpzb24gfSBmcm9tICcuLi9jb3JlL3N0b3JlLmpzJ1xyXG5pbXBvcnQgdHlwZSB7IEN1cnNvciwgR2FwIH0gZnJvbSAnLi90eXBlcy5qcydcclxuXHJcbi8qKiBcdTZFMzhcdTY4MDdcdTUxRkFcdTUzRTNcdUZGMUFcdTU2REVcdTg4NjUgd29ya2VyIFx1NTNFQVx1NzUyOCBnZXQgLyBzZXRcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBDdXJzb3JTdG9yZSB7XHJcbiAgLyoqIFx1OEJGQlx1NjdEMFx1NEYxQVx1OEJERFx1NzY4NFx1NkUzOFx1NjgwN1x1RkYxQlx1NkNBMVx1NjcwOVx1OEZENFx1NTZERSBudWxsXHUzMDAyICovXHJcbiAgZ2V0KGNoYXRJZDogc3RyaW5nKTogQ3Vyc29yIHwgbnVsbFxyXG4gIC8qKiBcdTUxOTlcdTY3RDBcdTRGMUFcdThCRERcdTZFMzhcdTY4MDdcdTVFNzZcdTg0M0RcdTc2RDhcdTMwMDIgKi9cclxuICBzZXQoY2hhdElkOiBzdHJpbmcsIGN1cnNvcjogQ3Vyc29yKTogdm9pZFxyXG4gIC8qKiBcdTUyMjBcdTYzODlcdTY3RDBcdTRGMUFcdThCRERcdTZFMzhcdTY4MDdcdTVFNzZcdTg0M0RcdTc2RDhcdUZGMUJcdTY3MkNcdTY3NjVcdTZDQTFcdTY3MDlcdTVDMzFcdThGRDRcdTU2REUgZmFsc2VcdTMwMDIgKi9cclxuICByZW1vdmUoY2hhdElkOiBzdHJpbmcpOiBib29sZWFuXHJcbiAgLyoqIFx1NTIxN1x1NTFGQVx1NTE2OFx1OTBFOFx1NkUzOFx1NjgwN1x1RkYwQ1x1NjMwOSBsYXN0QXQgXHU5NjREXHU1RThGXHVGRjA4XHU2NzAwXHU4RkQxXHU2RDNCXHU4REMzXHU1NzI4XHU1MjREXHVGRjBDXHU0RjlCXHU1RjAwXHU2NzNBXHU1NkRFXHU4ODY1XHU2MzkyXHU0RjE4XHU1MTQ4XHU3RUE3XHVGRjA5XHUzMDAyICovXHJcbiAgbGlzdCgpOiBBcnJheTx7IGNoYXRJZDogc3RyaW5nIH0gJiBDdXJzb3I+XHJcbn1cclxuXHJcbi8qKiBcdTdGM0FcdTUzRTNcdTUxRkFcdTUzRTNcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBHYXBTdG9yZSB7XHJcbiAgLyoqIFx1OEZGRFx1NTJBMFx1NEUwMFx1Njc2MVx1N0YzQVx1NTNFM1x1NUU3Nlx1ODQzRFx1NzZEOFx1MzAwMiAqL1xyXG4gIHJlY29yZChnYXA6IEdhcCk6IHZvaWRcclxuICAvKiogXHU2RTA1XHU3QTdBXHU2N0QwXHU0RjFBXHU4QkREXHU3Njg0XHU3RjNBXHU1M0UzXHU1RTc2XHU4NDNEXHU3NkQ4XHVGRjBDXHU4RkQ0XHU1NkRFXHU1MjIwXHU2Mzg5XHU3Njg0XHU2NzYxXHU2NTcwXHUzMDAyICovXHJcbiAgY2xlYXIoY2hhdElkOiBzdHJpbmcpOiBudW1iZXJcclxuICAvKiogXHU1MjE3XHU1MUZBXHU3RjNBXHU1M0UzXHVGRjA4XHU1M0VGXHU2MzA5XHU0RjFBXHU4QkREXHU4RkM3XHU2RUU0XHVGRjA5XHVGRjBDXHU2MzA5IGF0IFx1NTM0N1x1NUU4Rlx1MzAwMiAqL1xyXG4gIGxpc3QoY2hhdElkPzogc3RyaW5nKTogR2FwW11cclxufVxyXG5cclxuLyoqIFx1NjI1M1x1NUYwMFx1NkUzOFx1NjgwNyAvIFx1N0YzQVx1NTNFM1x1NUI1OFx1NTBBOFx1OTcwMFx1ODk4MVx1NzY4NFx1NEY5RFx1OEQ1Nlx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIFN0b3JlT3B0aW9ucyB7XHJcbiAgLyoqIFx1NjNEMlx1NEVGNlx1NjU3MFx1NjM2RVx1NjgzOVx1NzZFRVx1NUY1NVx1RkYwOGN1cnNvcnMuanNvbiAvIGdhcHMuanNvbiBcdTc2RjRcdTYzQTVcdTg0M0RcdTU3MjhcdTVCODNcdTRFMEJcdTk3NjJcdUZGMDlcdTMwMDIgKi9cclxuICBkYXRhRGlyOiBzdHJpbmdcclxuICAvKiogXHU2NUU1XHU1RkQ3XHU1MUZBXHU1M0UzXHVGRjFBXHU2NTg3XHU0RUY2XHU1MTk5XHU1NzRGXHU2NUY2XHU1NDRBXHU4QjY2XHUzMDAyICovXHJcbiAgbG9nPzogTG9nU2lua1xyXG59XHJcblxyXG4vKiogXHU2RTM4XHU2ODA3XHU2NTg3XHU0RUY2XHU1MTg1XHU1QkI5XHVGRjFBXHU1RTczXHU5NEZBXHU3Njg0IGNoYXRJZCBcdTIxOTIgQ3Vyc29yXHUzMDAyICovXHJcbnR5cGUgQ3Vyc29yRmlsZSA9IFJlY29yZDxzdHJpbmcsIHVua25vd24+XHJcblxyXG4vKiogXHU3RjNBXHU1M0UzXHU2NTg3XHU0RUY2XHU1MTg1XHU1QkI5XHVGRjFBXHU0RTAwXHU0RTJBXHU2NTcwXHU3RUM0XHUzMDAyICovXHJcbmludGVyZmFjZSBHYXBGaWxlIHtcclxuICBnYXBzPzogdW5rbm93blxyXG59XHJcblxyXG4vKipcclxuICogXHU2MjhBXHU2NzJBXHU3N0U1XHU1MDNDXHU2NTM2XHU3QTg0XHU2MjEwXHU2NzA5XHU5NjUwXHU2NTcwXHU1QjU3XHVGRjBDXHU5NzVFXHU2NTcwXHU1QjU3XHU4RkQ0XHU1NkRFIG51bGxcdTMwMDJcclxuICogQHBhcmFtIHZhbHVlIFx1NTM5Rlx1NTlDQlx1NTAzQ1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTY1NzBcdTVCNTdcdTYyMTYgbnVsbFx1MzAwMlxyXG4gKi9cclxuZnVuY3Rpb24gbnVtYmVyT3JOdWxsKHZhbHVlOiB1bmtub3duKTogbnVtYmVyIHwgbnVsbCB7XHJcbiAgcmV0dXJuIHR5cGVvZiB2YWx1ZSA9PT0gJ251bWJlcicgJiYgTnVtYmVyLmlzRmluaXRlKHZhbHVlKSA/IHZhbHVlIDogbnVsbFxyXG59XHJcblxyXG4vKipcclxuICogXHU2MjhBXHU2NTg3XHU0RUY2XHU5MUNDXHU3Njg0XHU0RTAwXHU2ODNDXHU2NTM2XHU3QTg0XHU2MjEwIEN1cnNvclx1RkYwQ1x1NUI1N1x1NkJCNVx1N0M3Qlx1NTc4Qlx1NEUwRFx1NUJGOVx1NEUwMFx1NUY4Qlx1NjMwOVx1OUVEOFx1OEJBNFx1NTAzQ1x1MzAwMlxyXG4gKiBAcGFyYW0gcmF3IFx1NTM5Rlx1NTlDQlx1NTAzQ1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTY1MzZcdTdBODRcdTU0MEVcdTc2ODRcdTZFMzhcdTY4MDdcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIG5vcm1hbGl6ZUN1cnNvcihyYXc6IHVua25vd24pOiBDdXJzb3Ige1xyXG4gIGNvbnN0IHNyYyA9IChyYXcgJiYgdHlwZW9mIHJhdyA9PT0gJ29iamVjdCcgPyByYXcgOiB7fSkgYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj5cclxuICByZXR1cm4ge1xyXG4gICAgbGFzdE1pZDogdHlwZW9mIHNyYy5sYXN0TWlkID09PSAnc3RyaW5nJyAmJiBzcmMubGFzdE1pZCAhPT0gJycgPyBzcmMubGFzdE1pZCA6IG51bGwsXHJcbiAgICBsYXN0U2VxOiBudW1iZXJPck51bGwoc3JjLmxhc3RTZXEpLFxyXG4gICAgbGFzdEF0OiBudW1iZXJPck51bGwoc3JjLmxhc3RBdCkgPz8gMCxcclxuICB9XHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTYyOEFcdTY1ODdcdTRFRjZcdTkxQ0NcdTc2ODRcdTRFMDBcdTY3NjFcdTY1MzZcdTdBODRcdTYyMTAgR2FwXHVGRjBDXHU3RjNBXHU1MTczXHU5NTJFXHU1QjU3XHU2QkI1XHU3Njg0XHU3NkY0XHU2M0E1XHU0RTIyXHU1RjAzXHVGRjA4XHU4RkQ0XHU1NkRFIG51bGxcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIHJhdyBcdTUzOUZcdTU5Q0JcdTUwM0NcdTMwMDJcclxuICogQHJldHVybnMgXHU3RjNBXHU1M0UzXHU2MjE2IG51bGxcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIG5vcm1hbGl6ZUdhcChyYXc6IHVua25vd24pOiBHYXAgfCBudWxsIHtcclxuICBpZiAoIXJhdyB8fCB0eXBlb2YgcmF3ICE9PSAnb2JqZWN0JykgcmV0dXJuIG51bGxcclxuICBjb25zdCBzcmMgPSByYXcgYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj5cclxuICBpZiAodHlwZW9mIHNyYy5jaGF0SWQgIT09ICdzdHJpbmcnIHx8IHNyYy5jaGF0SWQgPT09ICcnKSByZXR1cm4gbnVsbFxyXG4gIGlmICh0eXBlb2Ygc3JjLnJlYXNvbiAhPT0gJ3N0cmluZycpIHJldHVybiBudWxsXHJcbiAgaWYgKHR5cGVvZiBzcmMuYXQgIT09ICdudW1iZXInIHx8ICFOdW1iZXIuaXNGaW5pdGUoc3JjLmF0KSkgcmV0dXJuIG51bGxcclxuICBjb25zdCBiZiA9IHNyYy5iZiA9PT0gJ2dyYW50JyB8fCBzcmMuYmYgPT09ICdyZXN0YXJ0JyB8fCBzcmMuYmYgPT09ICdyZWNvbm5lY3QnID8gc3JjLmJmIDogJ2dyYW50J1xyXG4gIHJldHVybiB7XHJcbiAgICBjaGF0SWQ6IHNyYy5jaGF0SWQsXHJcbiAgICBhdDogc3JjLmF0LFxyXG4gICAgcmVhc29uOiBzcmMucmVhc29uLFxyXG4gICAgZnJvbU1pZDogdHlwZW9mIHNyYy5mcm9tTWlkID09PSAnc3RyaW5nJyA/IHNyYy5mcm9tTWlkIDogbnVsbCxcclxuICAgIGJmLFxyXG4gICAgZnJvbUF0OiBudW1iZXJPck51bGwoc3JjLmZyb21BdCksXHJcbiAgICB0b0F0OiBudW1iZXJPck51bGwoc3JjLnRvQXQpLFxyXG4gIH1cclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NjI1M1x1NUYwMFx1NkUzOFx1NjgwN1x1NUI1OFx1NTBBOFx1RkYxQVx1NTQyRlx1NTJBOFx1NjVGNlx1OEY3RFx1NTE2NSBjdXJzb3JzLmpzb25cdUZGMENcdTUzRDhcdTY2RjRcdTUzNzNcdTY1NzRcdTRGNTNcdTg0M0RcdTc2RDhcdTMwMDJcclxuICogQHBhcmFtIG9wdGlvbnMgXHU4OUMxIFN0b3JlT3B0aW9uc1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTZFMzhcdTY4MDdcdTUxRkFcdTUzRTNcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBvcGVuQ3Vyc29ycyhvcHRpb25zOiBTdG9yZU9wdGlvbnMpOiBDdXJzb3JTdG9yZSB7XHJcbiAgY29uc3QgZmlsZSA9IGpvaW4ob3B0aW9ucy5kYXRhRGlyLCAnY3Vyc29ycy5qc29uJylcclxuICBjb25zdCBmYWxsYmFjazogQ3Vyc29yRmlsZSA9IHt9XHJcbiAgY29uc3QgcmF3ID0gcmVhZEpzb248Q3Vyc29yRmlsZT4oZmlsZSwgZmFsbGJhY2spXHJcbiAgaWYgKHJhdyA9PT0gZmFsbGJhY2sgJiYgZXhpc3RzU3luYyhmaWxlKSkgb3B0aW9ucy5sb2c/Lndhcm4oYGN1cnNvcnMuanNvbiBcdThCRkJcdTUzRDZcdTU5MzFcdThEMjVcdUZGMENcdTVERjJcdTYzMDlcdTdBN0FcdTZFMzhcdTY4MDdcdTU5MDRcdTc0MDZcdUZGMUEke2ZpbGV9YClcclxuXHJcbiAgLyoqIFx1NTE4NVx1NUI1OFx1NzBFRFx1NjU3MFx1NjM2RVx1RkYxQXdvcmtlciBcdTZCQ0ZcdTk4NzVcdTkwRkRcdTg5ODEgZ2V0XHVGRjBDXHU0RTBEXHU3OEIwXHU3OEMxXHU3NkQ4XHUzMDAyICovXHJcbiAgY29uc3QgdGFibGUgPSBuZXcgTWFwPHN0cmluZywgQ3Vyc29yPigpXHJcbiAgZm9yIChjb25zdCBbY2hhdElkLCB2YWx1ZV0gb2YgT2JqZWN0LmVudHJpZXMocmF3ID8/IHt9KSkgdGFibGUuc2V0KGNoYXRJZCwgbm9ybWFsaXplQ3Vyc29yKHZhbHVlKSlcclxuXHJcbiAgLyoqXHJcbiAgICogXHU2MjhBXHU1MTg1XHU1QjU4XHU2NTc0XHU0RjUzXHU1MTk5XHU2MjEwIGN1cnNvcnMuanNvblx1RkYwOFx1NTM5Rlx1NUI1MFx1NTE5OVx1RkYwOVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIHBlcnNpc3QoKTogdm9pZCB7XHJcbiAgICBjb25zdCBvdXQ6IFJlY29yZDxzdHJpbmcsIEN1cnNvcj4gPSB7fVxyXG4gICAgZm9yIChjb25zdCBbY2hhdElkLCBjdXJzb3JdIG9mIHRhYmxlKSBvdXRbY2hhdElkXSA9IGN1cnNvclxyXG4gICAgd3JpdGVKc29uKGZpbGUsIG91dClcclxuICB9XHJcblxyXG4gIHJldHVybiB7XHJcbiAgICBnZXQoY2hhdElkOiBzdHJpbmcpOiBDdXJzb3IgfCBudWxsIHtcclxuICAgICAgcmV0dXJuIHRhYmxlLmdldChjaGF0SWQpID8/IG51bGxcclxuICAgIH0sXHJcblxyXG4gICAgc2V0KGNoYXRJZDogc3RyaW5nLCBjdXJzb3I6IEN1cnNvcik6IHZvaWQge1xyXG4gICAgICB0YWJsZS5zZXQoY2hhdElkLCBub3JtYWxpemVDdXJzb3IoY3Vyc29yKSlcclxuICAgICAgcGVyc2lzdCgpXHJcbiAgICB9LFxyXG5cclxuICAgIHJlbW92ZShjaGF0SWQ6IHN0cmluZyk6IGJvb2xlYW4ge1xyXG4gICAgICBpZiAoIXRhYmxlLmRlbGV0ZShjaGF0SWQpKSByZXR1cm4gZmFsc2VcclxuICAgICAgcGVyc2lzdCgpXHJcbiAgICAgIHJldHVybiB0cnVlXHJcbiAgICB9LFxyXG5cclxuICAgIGxpc3QoKTogQXJyYXk8eyBjaGF0SWQ6IHN0cmluZyB9ICYgQ3Vyc29yPiB7XHJcbiAgICAgIHJldHVybiBbLi4udGFibGUuZW50cmllcygpXS5tYXAoKFtjaGF0SWQsIGN1cnNvcl0pID0+ICh7IGNoYXRJZCwgLi4uY3Vyc29yIH0pKS5zb3J0KChhLCBiKSA9PiBiLmxhc3RBdCAtIGEubGFzdEF0KVxyXG4gICAgfSxcclxuICB9XHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTYyNTNcdTVGMDBcdTdGM0FcdTUzRTNcdTVCNThcdTUwQThcdUZGMUFcdTU0MkZcdTUyQThcdTY1RjZcdThGN0RcdTUxNjUgZ2Fwcy5qc29uXHVGRjBDXHU4RkZEXHU1MkEwXHU1MzczXHU2NTc0XHU0RjUzXHU4NDNEXHU3NkQ4XHUzMDAyXHJcbiAqIEBwYXJhbSBvcHRpb25zIFx1ODlDMSBTdG9yZU9wdGlvbnNcdTMwMDJcclxuICogQHJldHVybnMgXHU3RjNBXHU1M0UzXHU1MUZBXHU1M0UzXHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gb3BlbkdhcHMob3B0aW9uczogU3RvcmVPcHRpb25zKTogR2FwU3RvcmUge1xyXG4gIGNvbnN0IGZpbGUgPSBqb2luKG9wdGlvbnMuZGF0YURpciwgJ2dhcHMuanNvbicpXHJcbiAgY29uc3QgZmFsbGJhY2s6IEdhcEZpbGUgPSB7IGdhcHM6IFtdIH1cclxuICBjb25zdCByYXcgPSByZWFkSnNvbjxHYXBGaWxlPihmaWxlLCBmYWxsYmFjaylcclxuICBpZiAocmF3ID09PSBmYWxsYmFjayAmJiBleGlzdHNTeW5jKGZpbGUpKSBvcHRpb25zLmxvZz8ud2FybihgZ2Fwcy5qc29uIFx1OEJGQlx1NTNENlx1NTkzMVx1OEQyNVx1RkYwQ1x1NURGMlx1NjMwOVx1N0E3QVx1N0YzQVx1NTNFM1x1NTkwNFx1NzQwNlx1RkYxQSR7ZmlsZX1gKVxyXG5cclxuICAvKiogXHU1MTg1XHU1QjU4XHU5MUNDXHU3Njg0XHU3RjNBXHU1M0UzXHU1MjE3XHU4ODY4XHVGRjA4XHU2MzA5XHU4RkZEXHU1MkEwXHU5ODdBXHU1RThGXHVGRjA5XHUzMDAyICovXHJcbiAgY29uc3QgaXRlbXM6IEdhcFtdID0gW11cclxuICBpZiAoQXJyYXkuaXNBcnJheShyYXc/LmdhcHMpKSB7XHJcbiAgICBmb3IgKGNvbnN0IHZhbHVlIG9mIHJhdy5nYXBzKSB7XHJcbiAgICAgIGNvbnN0IGdhcCA9IG5vcm1hbGl6ZUdhcCh2YWx1ZSlcclxuICAgICAgaWYgKGdhcCkgaXRlbXMucHVzaChnYXApXHJcbiAgICB9XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTYyOEFcdTUxODVcdTVCNThcdTY1NzRcdTRGNTNcdTUxOTlcdTYyMTAgZ2Fwcy5qc29uXHVGRjA4XHU1MzlGXHU1QjUwXHU1MTk5XHVGRjA5XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gcGVyc2lzdCgpOiB2b2lkIHtcclxuICAgIHdyaXRlSnNvbihmaWxlLCB7IGdhcHM6IGl0ZW1zIH0pXHJcbiAgfVxyXG5cclxuICByZXR1cm4ge1xyXG4gICAgcmVjb3JkKGdhcDogR2FwKTogdm9pZCB7XHJcbiAgICAgIGNvbnN0IG5vcm1hbGl6ZWQgPSBub3JtYWxpemVHYXAoZ2FwKVxyXG4gICAgICBpZiAobm9ybWFsaXplZCA9PT0gbnVsbCkgcmV0dXJuXHJcbiAgICAgIGl0ZW1zLnB1c2gobm9ybWFsaXplZClcclxuICAgICAgcGVyc2lzdCgpXHJcbiAgICB9LFxyXG5cclxuICAgIGNsZWFyKGNoYXRJZDogc3RyaW5nKTogbnVtYmVyIHtcclxuICAgICAgbGV0IHJlbW92ZWQgPSAwXHJcbiAgICAgIGZvciAobGV0IGkgPSBpdGVtcy5sZW5ndGggLSAxOyBpID49IDA7IGkgLT0gMSkge1xyXG4gICAgICAgIGlmIChpdGVtc1tpXT8uY2hhdElkICE9PSBjaGF0SWQpIGNvbnRpbnVlXHJcbiAgICAgICAgaXRlbXMuc3BsaWNlKGksIDEpXHJcbiAgICAgICAgcmVtb3ZlZCArPSAxXHJcbiAgICAgIH1cclxuICAgICAgaWYgKHJlbW92ZWQgPiAwKSBwZXJzaXN0KClcclxuICAgICAgcmV0dXJuIHJlbW92ZWRcclxuICAgIH0sXHJcblxyXG4gICAgbGlzdChjaGF0SWQ/OiBzdHJpbmcpOiBHYXBbXSB7XHJcbiAgICAgIGNvbnN0IG91dCA9IGNoYXRJZCA9PT0gdW5kZWZpbmVkID8gWy4uLml0ZW1zXSA6IGl0ZW1zLmZpbHRlcigoZ2FwKSA9PiBnYXAuY2hhdElkID09PSBjaGF0SWQpXHJcbiAgICAgIHJldHVybiBvdXQuc29ydCgoYSwgYikgPT4gYS5hdCAtIGIuYXQpXHJcbiAgICB9LFxyXG4gIH1cclxufVxyXG4iLCAiLy8gTHVtYSBcdTAwQjcgZmVlZCBcdTVCNThcdTUwQThcdUZGMUFcdTYzODhcdTY3NDNcdTRGMUFcdThCRERcdTc2ODRcdTUxNjhcdTkxQ0ZcdTRFOEJcdTRFRjZcdUZGMENcdTYzMDlcdTU5MjlcdTUyMDZcdTcyNDcgYXBwZW5kLW9ubHlcdUZGMDhcdTY3MkNcdTVDNDJcdTRFMERcdTRGOURcdThENTYgRFNIIC8gT25lQm90XHVGRjA5XHJcbi8vXHJcbi8vIFx1OEJCRVx1OEJBMVx1ODlDMVx1MzAwQVFRIFx1NkQ4OFx1NjA2Rlx1NjNBNVx1NjUzNlx1NEUwRVx1NUI1OFx1NTBBOFx1NjczQVx1NTIzNlx1MzAwQlx1MDBBN1x1NEUwOVx1RkYxQVxyXG4vLyAgIC0gXHU0RTAwXHU4ODRDXHU0RTAwXHU2NzYxIEpTT05cdUZGMENcdTg0M0RcdTU3MjggPGRhdGFEaXI+L2ZlZWQvWVlZWS1NTS1ERC5qc29ubFx1RkYwQ1x1NjMwOVx1NTE5OVx1NTE2NVx1NjVGNlx1NTIzQlx1NTIwNlx1NzI0N1x1RkYxQlxyXG4vLyAgIC0gXHU4NDNEXHU3NkQ4XHU5ODdBXHU1RThGXHU2NjJGXHU1MjMwXHU4RkJFXHU5ODdBXHU1RThGXHVGRjBDXHU4QkZCXHU1M0Q2XHU3QUVGXHU0RTAwXHU1RjhCXHU2MzA5IGF0IFx1NjM5Mlx1NUU4Rlx1RkYwOFx1NTZERVx1ODg2NVx1NEYxQVx1NjNEMlx1NTE2NVx1NjZGNFx1NjVFOVx1NzY4NFx1NkQ4OFx1NjA2Rlx1RkYwOVx1RkYxQlxyXG4vLyAgIC0gXHU1RTQyXHU3QjQ5IGtleSA9IGNoYXRJZCArICcjJyArIChtaWQgfHwgc2VxIHx8IHNoYTEoYXR8dWlkfHRleHQpKVx1RkYwQ1x1NTZERVx1ODg2NVx1NEUwRVx1NUI5RVx1NjVGNlx1NkQ0MVx1NUZDNVx1NzEzNlx1OTFDRFx1NTNFMFx1RkYxQlxyXG4vLyAgIC0gXHU1MTg1XHU1QjU4XHU3RjEzXHU1MUIyXHU2Mjc5XHU5MUNGXHU1MTk5XHVGRjA4MjAwbXMgXHU2MjE2IDUwIFx1Njc2MVx1RkYwOVx1RkYwQ2ZsdXNoIFx1OEQyM1x1NEVGQlx1NEVBNFx1N0VEOVx1NUJCRlx1NEUzQlx1NzUxRlx1NTQ3RFx1NTQ2OFx1NjcxRlx1RkYwQ1x1NEUwRFx1NjMwMiBwcm9jZXNzLm9uKCdleGl0JylcdUZGMUJcclxuLy8gICAtIFx1NTQyRlx1NTJBOFx1NjVGNlx1N0VEOVx1MzAwQ1x1NkNBMVx1NjcwOVx1NjM2Mlx1ODg0Q1x1N0VEM1x1NUMzRVx1MzAwRFx1NzY4NFx1NTIwNlx1NzI0N1x1ODg2NVx1NEUwMFx1NEUyQSAnXFxuJ1x1RkYwQ1x1OTA3Rlx1NTE0RFx1NUQyOVx1NkU4M1x1NzU1OVx1NEUwQlx1NzY4NFx1NTM0QVx1ODg0Q1x1NTQxRVx1NjM4OVx1OTFDRFx1NTQyRlx1NTQwRVx1NzY4NFx1N0IyQ1x1NEUwMFx1Njc2MVx1OEJCMFx1NUY1NVx1RkYxQlxyXG4vLyAgIC0gXHU1MzU1XHU4RkRCXHU3QTBCXHU1MTk5XHU1MDQ3XHU4QkJFXHVGRjFBXHU1OTFBXHU1QjlFXHU0RjhCXHU0RjFBXHU2NDlFXHU1RTQyXHU3QjQ5XHU3RDIyXHU1RjE1XHVGRjBDXHU2NzJDXHU1QzQyXHU0RTBEXHU1MDVBXHU1MjA2XHU1RTAzXHU1RjBGXHUzMDAyXHJcblxyXG5pbXBvcnQgeyBjcmVhdGVIYXNoIH0gZnJvbSAnbm9kZTpjcnlwdG8nXHJcbmltcG9ydCB7XHJcbiAgY2xvc2VTeW5jLFxyXG4gIG1rZGlyU3luYyxcclxuICBvcGVuU3luYyxcclxuICByZWFkRmlsZVN5bmMsXHJcbiAgcmVhZGRpclN5bmMsXHJcbiAgcmVhZFN5bmMsXHJcbiAgcmVuYW1lU3luYyxcclxuICBzdGF0U3luYyxcclxuICB1bmxpbmtTeW5jLFxyXG4gIHdyaXRlRmlsZVN5bmMsXHJcbiAgd3JpdGVTeW5jLFxyXG59IGZyb20gJ25vZGU6ZnMnXHJcbmltcG9ydCB7IGFwcGVuZEZpbGUgfSBmcm9tICdub2RlOmZzL3Byb21pc2VzJ1xyXG5pbXBvcnQgeyBqb2luIH0gZnJvbSAnbm9kZTpwYXRoJ1xyXG5cclxuaW1wb3J0IHR5cGUgeyBMb2dTaW5rIH0gZnJvbSAnLi4vY29yZS9sb2dnZXIuanMnXHJcbmltcG9ydCB0eXBlIHsgRmVlZFJlY29yZCB9IGZyb20gJy4vdHlwZXMuanMnXHJcblxyXG4vKiogXHU2NUU1XHU1MjA2XHU3MjQ3XHU2NTg3XHU0RUY2XHU1NDBEXHVGRjFBZmVlZC9ZWVlZLU1NLURELmpzb25sXHUzMDAyICovXHJcbmNvbnN0IFNIQVJEX1BBVFRFUk4gPSAvXlxcZHs0fS1cXGR7Mn0tXFxkezJ9XFwuanNvbmwkL1xyXG5cclxuLyoqIFx1NTQyRlx1NTJBOFx1NjVGNlx1OTFDRFx1NUVGQVx1NUU0Mlx1N0I0OVx1N0QyMlx1NUYxNVx1NTZERVx1NjUzRVx1NzY4NFx1NjcwMFx1OEZEMVx1NTkyOVx1NjU3MFx1MzAwMiAqL1xyXG5jb25zdCBJTkRFWF9EQVlTID0gMlxyXG5cclxuLyoqIFx1OEJGQlx1NTNENlx1NjVGNlx1N0I1Qlx1OTAwOVx1NzUyOFx1NzY4NFx1NEUwMFx1N0VDNFx1Njc2MVx1NEVGNlx1RkYwOFx1NTE2OFx1OTBFOFx1NTNFRlx1OTAwOVx1RkYwQ1x1OTBGRFx1N0VEOVx1NUMzMVx1NjYyRlx1NEVBNFx1OTZDNlx1RkYwOVx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIFJlYWRPcHRpb25zIHtcclxuICAvKiogXHU4RDc3XHU1OUNCXHU0RThCXHU0RUY2XHU2NUY2XHU5NUY0XHVGRjA4XHU1NDJCXHVGRjA5XHUzMDAyICovXHJcbiAgZnJvbUF0PzogbnVtYmVyXHJcbiAgLyoqIFx1N0VEM1x1Njc1Rlx1NEU4Qlx1NEVGNlx1NjVGNlx1OTVGNFx1RkYwOFx1NTQyQlx1RkYwOVx1MzAwMiAqL1xyXG4gIHRvQXQ/OiBudW1iZXJcclxuICAvKiogXHU1M0VBXHU1M0Q2XHU2MzA5IGF0IFx1NTM0N1x1NUU4Rlx1NTQwRVx1NzY4NFx1NjcwMFx1NTQwRSBsaW1pdCBcdTY3NjFcdUZGMDhcdTUzNzNcdTMwMENcdTY3MDBcdThGRDEgTiBcdTY3NjFcdTMwMERcdUZGMDlcdTMwMDIgKi9cclxuICBsaW1pdD86IG51bWJlclxyXG59XHJcblxyXG4vKiogZmVlZCBcdTUxRkFcdTUzRTNcdUZGMUFcdTUxOTlcdTUxNjVcdTMwMDFcdThCRkJcdTUzRDZcdTMwMDFcdTY0QTRcdTU2REVcdTU4OTNcdTc4OTFcdTMwMDFcdTUyMzdcdTc2RDhcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBGZWVkIHtcclxuICAvKiogXHU1QjlFXHU2NUY2XHU4REVGXHU1Rjg0XHVGRjFBXHU1M0JCXHU5MUNEXHU1NDBFXHU4RkRCXHU3RjEzXHU1MUIyXHVGRjBDXHU4RkQ0XHU1NkRFXHU2NUIwXHU1ODlFXHU2NzYxXHU2NTcwXHVGRjA4XHU1RTQyXHU3QjQ5XHU1NDdEXHU0RTJEXHU0RTBEXHU4QkExXHVGRjA5XHUzMDAyICovXHJcbiAgYXBwZW5kKHJlY3M6IEZlZWRSZWNvcmRbXSk6IG51bWJlclxyXG4gIC8qKiBcdTU2REVcdTg4NjVcdThERUZcdTVGODRcdUZGMUFcdTU0MENcdTRFMEFcdUZGMENcdThCRURcdTRFNDlcdTRFMEFcdTVGM0FcdThDMDNcdTMwMENcdTVERjJcdTdFQ0ZcdTY3MDlcdTVDMzFcdThERjNcdThGQzdcdTMwMERcdTMwMDIgKi9cclxuICBhcHBlbmRJZkFic2VudChyZWNzOiBGZWVkUmVjb3JkW10pOiBudW1iZXJcclxuICAvKiogXHU2MzA5XHU0RjFBXHU4QkREXHU4QkZCXHU1M0Q2XHVGRjFBXHU1M0VBXHU2MzA5IGNoYXRJZCBcdThGQzdcdTZFRTRcdUZGMENcdThGOTNcdTUxRkFcdTRFMDBcdTVGOEJcdTYzMDkgYXQgXHU1MzQ3XHU1RThGXHUzMDAyICovXHJcbiAgcmVhZChjaGF0SWQ6IHN0cmluZywgb3B0cz86IFJlYWRPcHRpb25zKTogRmVlZFJlY29yZFtdXHJcbiAgLyoqIFx1NjRBNFx1NTZERVx1NTg5M1x1Nzg5MVx1RkYxQVx1NjI4QVx1OEJFNVx1NEYxQVx1OEJERFx1OEJFNSBtaWQgXHU3Njg0XHU4ODRDXHU2NTM5XHU2MjEwIHJlY2FsbGVkOnRydWVcdUZGMENcdTUzOUZcdTY1ODdcdTRGRERcdTc1NTlcdUZGMUJcdTYyN0VcdTRFMERcdTUyMzBcdThGRDRcdTU2REUgZmFsc2VcdTMwMDIgKi9cclxuICBtYXJrUmVjYWxsZWQoY2hhdElkOiBzdHJpbmcsIG1pZDogc3RyaW5nKTogYm9vbGVhblxyXG4gIC8qKiBcdTYzMDlcdTRGMUFcdThCRERcdTZFMDVcdTk2NjRcdUZGMUFcdTkxQ0RcdTUxOTlcdTY1RTVcdTUyMDZcdTcyNDdcdTUyNTRcdTk2NjRcdThCRTVcdTRGMUFcdThCRERcdTc2ODRcdTg4NENcdUZGMDhcdTUxNDhcdTUxOTlcdTRFMzRcdTY1RjZcdTY1ODdcdTRFRjZcdTUxOERcdTY1MzlcdTU0MERcdUZGMDlcdUZGMENcdThGRDRcdTU2REVcdTUyMjBcdTk2NjRcdTY3NjFcdTY1NzBcdTMwMDIgKi9cclxuICByZW1vdmVDaGF0KGNoYXRJZDogc3RyaW5nKTogUHJvbWlzZTxudW1iZXI+XHJcbiAgLyoqIFx1NjI4QVx1N0YxM1x1NTFCMlx1NTE2OFx1OTBFOFx1ODQzRFx1NzZEOFx1RkYwOFx1NUU3Nlx1NTNEMVx1OEMwM1x1NzUyOFx1ODFFQVx1NTJBOFx1NjM5Mlx1OTYxRlx1RkYwQ1x1N0I0OVx1NzY4NFx1NjYyRlx1OTYxRlx1NTIxN1x1NUMzRVx1RkYwOVx1MzAwMiAqL1xyXG4gIGZsdXNoKCk6IFByb21pc2U8dm9pZD5cclxuICAvKiogXHU4RkQwXHU4ODRDXHU2NUY2XHU0RjUzXHU2OEMwXHU2NTcwXHU1QjU3XHVGRjFBXHU4QkZCXHU1M0Q2XHU5MDQ3XHU1MjMwXHU3Njg0XHU1NzRGXHU4ODRDXHU2NTcwXHUzMDAxXHU2NzJBXHU4NDNEXHU3NkQ4XHU2NzYxXHU2NTcwXHUzMDAxXHU2NUU1XHU1MjA2XHU3MjQ3XHU0RTJBXHU2NTcwXHUzMDAyICovXHJcbiAgc3RhdHMoKTogeyBiYWRMaW5lczogbnVtYmVyOyBidWZmZXJlZDogbnVtYmVyOyBmaWxlczogbnVtYmVyIH1cclxuICAvKiogXHU1MDVDXHU1QjlBXHU2NUY2XHU1NjY4XHU1RTc2XHU1RjNBXHU1MjM2IGZsdXNoXHVGRjBDXHU0RTRCXHU1NDBFXHU0RTBEXHU1MThEXHU1MTk5XHU3NkQ4XHUzMDAyICovXHJcbiAgY2xvc2UoKTogUHJvbWlzZTx2b2lkPlxyXG59XHJcblxyXG4vKiogXHU2MjUzXHU1RjAwIGZlZWQgXHU5NzAwXHU4OTgxXHU3Njg0XHU0RjlEXHU4RDU2XHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgT3BlbkZlZWRPcHRpb25zIHtcclxuICAvKiogXHU2M0QyXHU0RUY2XHU2NTcwXHU2MzZFXHU2ODM5XHU3NkVFXHU1RjU1XHVGRjFCXHU2NUU1XHU1MjA2XHU3MjQ3XHU1QjlFXHU5NjQ1XHU4NDNEXHU1NzI4IDxkYXRhRGlyPi9mZWVkLyBcdTRFMEJcdTMwMDIgKi9cclxuICBkYXRhRGlyOiBzdHJpbmdcclxuICAvKiogXHU1M0Q2XHU1RjUzXHU1MjREXHU2NUY2XHU1MjNCXHVGRjBDXHU5RUQ4XHU4QkE0IERhdGUubm93XHVGRjFCXHU2RDRCXHU4QkQ1XHU2Q0U4XHU1MTY1XHU1MDQ3XHU2NUY2XHU5NDlGXHVGRjA4XHU1MjA2XHU3MjQ3XHU2NUU1XHU2NzFGXHUzMDAxXHU0RkREXHU3NTU5XHU2NzFGXHU5MEZEXHU5NzYwXHU1QjgzXHVGRjA5XHUzMDAyICovXHJcbiAgbm93PzogKCkgPT4gbnVtYmVyXHJcbiAgLyoqIFx1NUI5QVx1NjVGNlx1NTIzN1x1NzZEOFx1OTVGNFx1OTY5NFx1RkYwOG1zXHVGRjA5XHVGRjBDXHU5RUQ4XHU4QkE0IDIwMFx1MzAwMiAqL1xyXG4gIGZsdXNoSW50ZXJ2YWxNcz86IG51bWJlclxyXG4gIC8qKiBcdTdGMTNcdTUxQjJcdTUyMzBcdTU5MUFcdTVDMTFcdTY3NjFcdTdBQ0JcdTUzNzNcdTUyMzdcdTc2RDhcdUZGMENcdTlFRDhcdThCQTQgNTBcdTMwMDIgKi9cclxuICBmbHVzaFRocmVzaG9sZD86IG51bWJlclxyXG4gIC8qKiBcdTY1RTVcdTUyMDZcdTcyNDdcdTRGRERcdTc1NTlcdTU5MjlcdTY1NzBcdUZGMENcdTlFRDhcdThCQTQgMzBcdUZGMUJcdThEODVcdTY3MUZcdTU3MjhcdTU0MkZcdTUyQThcdTU0OENcdThERThcdTU5MjlcdTY1RjZcdTUyMjBcdTk2NjRcdTMwMDIgKi9cclxuICByZXRlbnRpb25EYXlzPzogbnVtYmVyXHJcbiAgLyoqIFx1NjVFNVx1NUZEN1x1NTFGQVx1NTNFM1x1RkYxQVx1NTIzN1x1NzZEOFx1NTkzMVx1OEQyNVx1MzAwMVx1NkUwNVx1NzQwNlx1NTkzMVx1OEQyNVx1NjVGNlx1NTQ0QVx1OEI2Nlx1MzAwMiAqL1xyXG4gIGxvZz86IExvZ1NpbmtcclxufVxyXG5cclxuLyoqIFx1N0YxM1x1NTFCMlx1OTFDQ1x1NzY4NFx1NEUwMFx1Njc2MVx1RkYxQVx1NUUyNlx1NEUwQVx1NTE5OVx1NTE2NVx1NUY1M1x1NTkyOVx1RkYwQ1x1NEZERFx1OEJDMVx1OERFOFx1NTkyOSBmbHVzaCBcdTRFQ0RcdTgwRkRcdTUyMDZcdTUyMzBcdTZCNjNcdTc4NkVcdTUyMDZcdTcyNDdcdTMwMDIgKi9cclxuaW50ZXJmYWNlIFBlbmRpbmcge1xyXG4gIHJlYzogRmVlZFJlY29yZFxyXG4gIGRheTogc3RyaW5nXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTVFNDJcdTdCNDlcdTk1MkVcdUZGMUFjaGF0SWQgKyAnIycgKyAobWlkIHx8IHNlcSB8fCBzaGExKGF0fHVpZHx0ZXh0KSlcdTMwMDJcclxuICogXHU0RTA5XHU3RUE3XHU1NkRFXHU5MDAwXHU0RkREXHU4QkMxXHUzMDBDbWlkIFx1N0YzQVx1NTkzMVx1OTAwMCBzZXFcdUZGMENcdTRFMjRcdTgwMDVcdTkwRkRcdTdGM0FcdTU5MzFcdTkwMDBcdTUxODVcdTVCQjlcdTU0QzhcdTVFMENcdTMwMERcdTMwMDJcclxuICogQHBhcmFtIHJlYyBmZWVkIFx1OEJCMFx1NUY1NVx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTVFNDJcdTdCNDlcdTk1MkVcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBpZGVtcG90ZW5jeUtleShyZWM6IEZlZWRSZWNvcmQpOiBzdHJpbmcge1xyXG4gIGNvbnN0IGlkID1cclxuICAgIHJlYy5taWQgfHxcclxuICAgIChyZWMuc2VxICE9PSBudWxsID8gU3RyaW5nKHJlYy5zZXEpIDogY3JlYXRlSGFzaCgnc2hhMScpLnVwZGF0ZShgJHtyZWMuYXR9fCR7cmVjLnVpZH18JHtyZWMudGV4dH1gKS5kaWdlc3QoJ2hleCcpKVxyXG4gIHJldHVybiBgJHtyZWMuY2hhdElkfSMke2lkfWBcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NjI4QVx1NkJFQlx1NzlEMlx1NjVGNlx1OTVGNFx1NjIzM1x1NjgzQ1x1NUYwRlx1NTMxNlx1NjIxMFx1NjcyQ1x1NTczMFx1NjVFNVx1NjcxRlx1RkYwOHl5eXktTU0tZGRcdUZGMDlcdUZGMENcdTUyMDZcdTcyNDdcdTY1ODdcdTRFRjZcdTU0MERcdTc1MjhcdTMwMDJcclxuICogQHBhcmFtIHRzIFx1NkJFQlx1NzlEMlx1NjVGNlx1OTVGNFx1NjIzM1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTY3MkNcdTU3MzBcdTY1RTVcdTY3MUZcdTVCNTdcdTdCMjZcdTRFMzJcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIGRheUtleSh0czogbnVtYmVyKTogc3RyaW5nIHtcclxuICBjb25zdCBkID0gbmV3IERhdGUodHMpXHJcbiAgY29uc3QgcGFkID0gKG46IG51bWJlcik6IHN0cmluZyA9PiBTdHJpbmcobikucGFkU3RhcnQoMiwgJzAnKVxyXG4gIHJldHVybiBgJHtkLmdldEZ1bGxZZWFyKCl9LSR7cGFkKGQuZ2V0TW9udGgoKSArIDEpfS0ke3BhZChkLmdldERhdGUoKSl9YFxyXG59XHJcblxyXG4vKipcclxuICogXHU4OUUzXHU2NzkwXHU0RTAwXHU4ODRDIEpTT05MXHVGRjFCXHU3QTdBXHU4ODRDXHU4RkQ0XHU1NkRFIG51bGwgXHU0RTE0XHU0RTBEXHU3Qjk3XHU1NzRGXHU4ODRDXHVGRjBDXHU3RUQzXHU2Nzg0XHU0RTBEXHU1QkY5XHU4RkQ0XHU1NkRFIG51bGwgXHU0RTE0XHU3Qjk3XHU1NzRGXHU4ODRDXHUzMDAyXHJcbiAqIEBwYXJhbSBsaW5lIFx1NEUwMFx1ODg0Q1x1NTM5Rlx1NjU4N1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdThCQjBcdTVGNTVcdTYyMTYgbnVsbFx1MzAwMlxyXG4gKi9cclxuZnVuY3Rpb24gcGFyc2VMaW5lKGxpbmU6IHN0cmluZyk6IEZlZWRSZWNvcmQgfCBudWxsIHtcclxuICBpZiAobGluZS50cmltKCkgPT09ICcnKSByZXR1cm4gbnVsbFxyXG4gIHRyeSB7XHJcbiAgICBjb25zdCB2YWx1ZSA9IEpTT04ucGFyc2UobGluZSkgYXMgRmVlZFJlY29yZFxyXG4gICAgaWYgKHZhbHVlICYmIHR5cGVvZiB2YWx1ZS5jaGF0SWQgPT09ICdzdHJpbmcnICYmIHR5cGVvZiB2YWx1ZS5hdCA9PT0gJ251bWJlcicpIHJldHVybiB2YWx1ZVxyXG4gIH0gY2F0Y2gge1xyXG4gICAgLy8gXHU1MzRBXHU4ODRDXHU1MTk5XHU1MTY1XHU2NjJGXHU1RDI5XHU2RTgzXHU1NDBFXHU3Njg0XHU2QjYzXHU1RTM4XHU3M0IwXHU4QzYxXHVGRjBDXHU0RUE0XHU3RUQ5XHU4QzAzXHU3NTI4XHU2NUI5XHU4QkExXHU2NTcwXHJcbiAgfVxyXG4gIHJldHVybiBudWxsXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTYyNTNcdTVGMDAgZmVlZFx1RkYxQVx1Nzg2RVx1NEZERFx1NzZFRVx1NUY1NVx1NUI1OFx1NTcyOFx1MzAwMVx1NkUwNVx1NzQwNlx1OEQ4NVx1NjcxRlx1NTIwNlx1NzI0N1x1MzAwMVx1OTFDRFx1NjUzRVx1NjcwMFx1OEZEMVx1NEUyNFx1NTkyOVx1OTFDRFx1NUVGQVx1NUU0Mlx1N0I0OVx1N0QyMlx1NUYxNVx1MzAwMlxyXG4gKiBAcGFyYW0gb3B0aW9ucyBcdTg5QzEgT3BlbkZlZWRPcHRpb25zXHUzMDAyXHJcbiAqIEByZXR1cm5zIGZlZWQgXHU1MUZBXHU1M0UzXHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gb3BlbkZlZWQob3B0aW9uczogT3BlbkZlZWRPcHRpb25zKTogRmVlZCB7XHJcbiAgY29uc3Qgbm93ID0gb3B0aW9ucy5ub3cgPz8gRGF0ZS5ub3dcclxuICBjb25zdCBmbHVzaEludGVydmFsTXMgPSBvcHRpb25zLmZsdXNoSW50ZXJ2YWxNcyA/PyAyMDBcclxuICBjb25zdCBmbHVzaFRocmVzaG9sZCA9IG9wdGlvbnMuZmx1c2hUaHJlc2hvbGQgPz8gNTBcclxuICBjb25zdCByZXRlbnRpb25EYXlzID0gTWF0aC5tYXgoMSwgb3B0aW9ucy5yZXRlbnRpb25EYXlzID8/IDMwKVxyXG4gIGNvbnN0IGxvZyA9IG9wdGlvbnMubG9nXHJcbiAgY29uc3QgZmVlZERpciA9IGpvaW4ob3B0aW9ucy5kYXRhRGlyLCAnZmVlZCcpXHJcbiAgbWtkaXJTeW5jKGZlZWREaXIsIHsgcmVjdXJzaXZlOiB0cnVlIH0pXHJcblxyXG4gIC8qKiBcdTVFNDJcdTdCNDlcdTdEMjJcdTVGMTVcdUZGMUFcdTUzRUFcdTRGRERcdTc1NTlcdTY3MDBcdThGRDFcdTRFMjRcdTU5MjlcdTc2ODQga2V5XHVGRjBDXHU1NDJGXHU1MkE4XHU2NUY2XHU5MUNEXHU2NTNFXHU5MUNEXHU1RUZBXHUzMDAyICovXHJcbiAgY29uc3QgaW5kZXggPSBuZXcgU2V0PHN0cmluZz4oKVxyXG4gIC8qKiBcdTVGODVcdTUxOTlcdTdGMTNcdTUxQjJcdTMwMDIgKi9cclxuICBjb25zdCBidWZmZXI6IFBlbmRpbmdbXSA9IFtdXHJcbiAgLyoqIFx1NkI2M1x1NTcyOFx1NTE5OVx1NTE2NVx1NzhDMVx1NzZEOFx1NzY4NFx1NEUwMFx1NjI3OVx1RkYwOFx1OEJGQlx1NTNENlx1NjVGNlx1ODk4MVx1NTQwOFx1NUU3Nlx1RkYwQ1x1OTA3Rlx1NTE0RFx1NTIxQSBmbHVzaCBcdTVDMzFcdTMwMENcdTZEODhcdTU5MzFcdTMwMERcdUZGMDlcdTMwMDIgKi9cclxuICBjb25zdCBpbmZsaWdodDogRmVlZFJlY29yZFtdID0gW11cclxuICAvKiogXHU4QkZCXHU1M0Q2XHU2NUY2XHU5MDQ3XHU1MjMwXHU3Njg0XHU1NzRGXHU4ODRDXHVGRjA4ZmlsZSNsaW5lIFx1NTNCQlx1OTFDRFx1RkYwQ1x1OTFDRFx1NTkwRCByZWFkIFx1NEUwRFx1OTFDRFx1NTkwRFx1OEJBMVx1NjU3MFx1RkYwOVx1MzAwMiAqL1xyXG4gIGNvbnN0IGJhZEtleXMgPSBuZXcgU2V0PHN0cmluZz4oKVxyXG4gIC8qKiBcdTUxOTlcdTUxNjVcdTkwMTRcdTRFMkRcdTg4QUJcdTY0QTRcdTU2REVcdTc2ODRcdThCQjBcdTVGNTVcdUZGMENcdTdCNDlcdThGRDlcdTYyNzlcdTUxOTlcdTVCOENcdTUxOERcdTg4NjVcdTU4OTNcdTc4OTFcdTMwMDIgKi9cclxuICBjb25zdCBwZW5kaW5nUmVjYWxsID0gbmV3IE1hcDxzdHJpbmcsIHsgY2hhdElkOiBzdHJpbmc7IG1pZDogc3RyaW5nIH0+KClcclxuICAvKiogXHU1MTk5XHU3NkQ4XHU5NjFGXHU1MjE3XHVGRjFBXHU2MjQwXHU2NzA5XHU2Mjc5XHU2QjIxXHU0RTMyXHU4ODRDXHU2MjY3XHU4ODRDXHVGRjBDXHU0RkREXHU4QkMxXHU4NDNEXHU3NkQ4XHU5ODdBXHU1RThGXHUzMDAyICovXHJcbiAgbGV0IHdyaXRpbmc6IFByb21pc2U8dm9pZD4gPSBQcm9taXNlLnJlc29sdmUoKVxyXG4gIC8qKiBcdTVCOUFcdTY1RjZcdTUyMzdcdTc2RDhcdTUzRTVcdTY3QzRcdTMwMDIgKi9cclxuICBsZXQgdGltZXI6IFJldHVyblR5cGU8dHlwZW9mIHNldFRpbWVvdXQ+IHwgbnVsbCA9IG51bGxcclxuICBsZXQgY2xvc2VkID0gZmFsc2VcclxuXHJcbiAgLyoqXHJcbiAgICogXHU1MjE3XHU1MUZBXHU1RjUzXHU1MjREXHU2MjQwXHU2NzA5XHU2NUU1XHU1MjA2XHU3MjQ3XHU2NTg3XHU0RUY2XHU1NDBEXHVGRjA4XHU1MzQ3XHU1RThGID0gXHU2NUY2XHU5NUY0XHU1MzQ3XHU1RThGXHVGRjA5XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NTg3XHU0RUY2XHU1NDBEXHU2NTcwXHU3RUM0XHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gc2hhcmROYW1lcygpOiBzdHJpbmdbXSB7XHJcbiAgICB0cnkge1xyXG4gICAgICByZXR1cm4gcmVhZGRpclN5bmMoZmVlZERpcilcclxuICAgICAgICAuZmlsdGVyKChuYW1lKSA9PiBTSEFSRF9QQVRURVJOLnRlc3QobmFtZSkpXHJcbiAgICAgICAgLnNvcnQoKVxyXG4gICAgfSBjYXRjaCB7XHJcbiAgICAgIHJldHVybiBbXVxyXG4gICAgfVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU4QkZCXHU0RTAwXHU0RTJBXHU2NUU1XHU1MjA2XHU3MjQ3XHU3Njg0XHU1MTY4XHU5MEU4XHU4ODRDXHVGRjA4XHU4QkZCXHU0RTBEXHU1MjMwXHU1QzMxXHU1RjUzXHU3QTdBXHU2NTg3XHU0RUY2XHVGRjA5XHUzMDAyXHJcbiAgICogQHBhcmFtIG5hbWUgXHU1MjA2XHU3MjQ3XHU2NTg3XHU0RUY2XHU1NDBEXHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU4ODRDXHU2NTcwXHU3RUM0XHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gcmVhZFNoYXJkKG5hbWU6IHN0cmluZyk6IHN0cmluZ1tdIHtcclxuICAgIHRyeSB7XHJcbiAgICAgIHJldHVybiByZWFkRmlsZVN5bmMoam9pbihmZWVkRGlyLCBuYW1lKSwgJ3V0ZjgnKS5zcGxpdCgnXFxuJylcclxuICAgIH0gY2F0Y2gge1xyXG4gICAgICByZXR1cm4gW11cclxuICAgIH1cclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NEZERFx1OEJDMVx1NTIwNlx1NzI0N1x1NEVFNVx1NjM2Mlx1ODg0Q1x1N0VEM1x1NUMzRVx1RkYxQVx1NUQyOVx1NkU4M1x1NTNFRlx1ODBGRFx1NzU1OVx1NEUwQlx1NkNBMVx1NjcwOVx1NjM2Mlx1ODg0Q1x1NzY4NFx1NTM0QVx1ODg0Q1x1RkYwQ1x1OTFDRFx1NTQyRlx1NTQwRVx1NjVCMFx1OEJCMFx1NUY1NVx1NEYxQVx1NzZGNFx1NjNBNVx1N0M5OFx1NTcyOFx1NUI4M1x1NTQwRVx1OTc2Mlx1RkYwQ1xyXG4gICAqIFx1OEZERVx1NUUyNlx1NjI4QVx1OTFDRFx1NTQyRlx1NTQwRVx1NzY4NFx1N0IyQ1x1NEUwMFx1Njc2MVx1NEU1Rlx1NTNEOFx1NjIxMFx1NTc0Rlx1ODg0Q1x1ODAwQ1x1NkMzOFx1NEU0NVx1NEUyMlx1NTkzMVx1MzAwMlx1OEZEOVx1OTFDQ1x1NTNFQVx1ODg2NVx1NEUwMFx1NEUyQSAnXFxuJ1x1RkYwQ1x1NEUwRFx1NjUzOVx1NTJBOFx1NEVGQlx1NEY1NVx1NURGMlx1NjcwOVx1NTE4NVx1NUJCOVx1MzAwMlxyXG4gICAqIEBwYXJhbSBuYW1lIFx1NTIwNlx1NzI0N1x1NjU4N1x1NEVGNlx1NTQwRFx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIGVuc3VyZVRyYWlsaW5nTmV3bGluZShuYW1lOiBzdHJpbmcpOiB2b2lkIHtcclxuICAgIGNvbnN0IHBhdGggPSBqb2luKGZlZWREaXIsIG5hbWUpXHJcbiAgICBsZXQgZmQ6IG51bWJlciB8IG51bGwgPSBudWxsXHJcbiAgICB0cnkge1xyXG4gICAgICBjb25zdCBzaXplID0gc3RhdFN5bmMocGF0aCkuc2l6ZVxyXG4gICAgICBpZiAoc2l6ZSA9PT0gMCkgcmV0dXJuXHJcbiAgICAgIGZkID0gb3BlblN5bmMocGF0aCwgJ3IrJylcclxuICAgICAgY29uc3QgbGFzdCA9IEJ1ZmZlci5hbGxvYygxKVxyXG4gICAgICByZWFkU3luYyhmZCwgbGFzdCwgMCwgMSwgc2l6ZSAtIDEpXHJcbiAgICAgIGlmIChsYXN0WzBdID09PSAweDBhKSByZXR1cm5cclxuICAgICAgd3JpdGVTeW5jKGZkLCAnXFxuJywgc2l6ZSlcclxuICAgICAgbG9nPy53YXJuKGBmZWVkIFx1NTIwNlx1NzI0NyAke25hbWV9IFx1NjcyQlx1NUMzRVx1N0YzQVx1NjM2Mlx1ODg0Q1x1RkYwOFx1NzU5MVx1NEYzQ1x1NUQyOVx1NkU4M1x1NTM0QVx1ODg0Q1x1RkYwOVx1RkYwQ1x1NURGMlx1ODg2NVx1NjM2Mlx1ODg0Q1x1OTY5NFx1NzlCQlx1RkYwQ1x1OEJGQlx1NTNENlx1NjVGNlx1NEYxQVx1OERGM1x1OEZDN1x1OEJFNVx1ODg0Q2ApXHJcbiAgICB9IGNhdGNoIChlcnIpIHtcclxuICAgICAgbG9nPy53YXJuKGBmZWVkIFx1NTIwNlx1NzI0N1x1ODg2NVx1NjM2Mlx1ODg0Q1x1NTkzMVx1OEQyNVx1RkYxQSR7bmFtZX0gJHtlcnIgaW5zdGFuY2VvZiBFcnJvciA/IGVyci5tZXNzYWdlIDogU3RyaW5nKGVycil9YClcclxuICAgIH0gZmluYWxseSB7XHJcbiAgICAgIGlmIChmZCAhPT0gbnVsbCkgY2xvc2VTeW5jKGZkKVxyXG4gICAgfVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU1MjIwXHU5NjY0XHU4RDg1XHU4RkM3XHU0RkREXHU3NTU5XHU2NzFGXHU3Njg0XHU2NUU1XHU1MjA2XHU3MjQ3XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gY2xlYW51cCgpOiB2b2lkIHtcclxuICAgIGNvbnN0IGtlZXAgPSBuZXcgU2V0PHN0cmluZz4oKVxyXG4gICAgZm9yIChsZXQgaSA9IDA7IGkgPCByZXRlbnRpb25EYXlzOyBpICs9IDEpIGtlZXAuYWRkKGRheUtleShub3coKSAtIGkgKiA4Nl80MDBfMDAwKSlcclxuICAgIGZvciAoY29uc3QgbmFtZSBvZiBzaGFyZE5hbWVzKCkpIHtcclxuICAgICAgaWYgKGtlZXAuaGFzKG5hbWUuc2xpY2UoMCwgMTApKSkgY29udGludWVcclxuICAgICAgdHJ5IHtcclxuICAgICAgICB1bmxpbmtTeW5jKGpvaW4oZmVlZERpciwgbmFtZSkpXHJcbiAgICAgIH0gY2F0Y2gge1xyXG4gICAgICAgIGxvZz8ud2FybihgZmVlZCBcdTUyMDZcdTcyNDdcdTUyMjBcdTk2NjRcdTU5MzFcdThEMjVcdUZGMENcdTRGRERcdTc1NTlcdUZGMUEke25hbWV9YClcclxuICAgICAgfVxyXG4gICAgfVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU5MUNEXHU2NTNFXHU2NzAwXHU4RkQxXHU0RTI0XHU1OTI5XHU3Njg0XHU1MjA2XHU3MjQ3XHVGRjBDXHU5MUNEXHU1RUZBXHU1RTQyXHU3QjQ5XHU3RDIyXHU1RjE1XHVGRjA4XHU1NzRGXHU4ODRDXHU4REYzXHU4RkM3XHVGRjBDXHU0RTBEXHU1NDRBXHU4QjY2XHU1MjM3XHU1QzRGXHVGRjA5XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gcmVidWlsZEluZGV4KCk6IHZvaWQge1xyXG4gICAgY29uc3QgcmVjZW50ID0gbmV3IFNldDxzdHJpbmc+KClcclxuICAgIGZvciAobGV0IGkgPSAwOyBpIDwgSU5ERVhfREFZUzsgaSArPSAxKSByZWNlbnQuYWRkKGRheUtleShub3coKSAtIGkgKiA4Nl80MDBfMDAwKSlcclxuICAgIGZvciAoY29uc3QgbmFtZSBvZiBzaGFyZE5hbWVzKCkpIHtcclxuICAgICAgaWYgKCFyZWNlbnQuaGFzKG5hbWUuc2xpY2UoMCwgMTApKSkgY29udGludWVcclxuICAgICAgZm9yIChjb25zdCBsaW5lIG9mIHJlYWRTaGFyZChuYW1lKSkge1xyXG4gICAgICAgIGNvbnN0IHJlYyA9IHBhcnNlTGluZShsaW5lKVxyXG4gICAgICAgIGlmIChyZWMpIGluZGV4LmFkZChpZGVtcG90ZW5jeUtleShyZWMpKVxyXG4gICAgICB9XHJcbiAgICB9XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTU3MjhcdTY1RTVcdTUyMDZcdTcyNDdcdTkxQ0NcdTYyN0VcdTUyMzBcdTY3RDBcdTY3NjFcdTZEODhcdTYwNkZcdTVFNzZcdTYyOEEgcmVjYWxsZWQgXHU2NTM5XHU2MjEwIHRydWVcdUZGMDhcdTUxNDhcdTUxOTlcdTRFMzRcdTY1RjZcdTY1ODdcdTRFRjZcdTUxOERcdTY1MzlcdTU0MERcdUZGMDlcdTMwMDJcclxuICAgKiBAcGFyYW0gY2hhdElkIFx1NEYxQVx1OEJERCBpZFx1MzAwMlxyXG4gICAqIEBwYXJhbSBtaWQgXHU2RDg4XHU2MDZGIGlkXHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2MjdFXHU1MjMwXHU1RTc2XHU1OTA0XHU3NDA2XHU4RkQ0XHU1NkRFIHRydWVcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBwYXRjaFNoYXJkKGNoYXRJZDogc3RyaW5nLCBtaWQ6IHN0cmluZyk6IGJvb2xlYW4ge1xyXG4gICAgZm9yIChjb25zdCBuYW1lIG9mIHNoYXJkTmFtZXMoKS5yZXZlcnNlKCkpIHtcclxuICAgICAgY29uc3QgcGF0aCA9IGpvaW4oZmVlZERpciwgbmFtZSlcclxuICAgICAgbGV0IHRleHQ6IHN0cmluZ1xyXG4gICAgICB0cnkge1xyXG4gICAgICAgIHRleHQgPSByZWFkRmlsZVN5bmMocGF0aCwgJ3V0ZjgnKVxyXG4gICAgICB9IGNhdGNoIHtcclxuICAgICAgICBjb250aW51ZVxyXG4gICAgICB9XHJcbiAgICAgIGNvbnN0IGxpbmVzID0gdGV4dC5zcGxpdCgnXFxuJylcclxuICAgICAgbGV0IGhpdCA9IGZhbHNlXHJcbiAgICAgIGZvciAobGV0IGkgPSAwOyBpIDwgbGluZXMubGVuZ3RoOyBpICs9IDEpIHtcclxuICAgICAgICBjb25zdCBsaW5lID0gbGluZXNbaV1cclxuICAgICAgICBpZiAobGluZSA9PT0gdW5kZWZpbmVkIHx8ICFsaW5lLmluY2x1ZGVzKG1pZCkpIGNvbnRpbnVlXHJcbiAgICAgICAgY29uc3QgcmVjID0gcGFyc2VMaW5lKGxpbmUpXHJcbiAgICAgICAgaWYgKCFyZWMgfHwgcmVjLmNoYXRJZCAhPT0gY2hhdElkIHx8IHJlYy5taWQgIT09IG1pZCkgY29udGludWVcclxuICAgICAgICBpZiAocmVjLnJlY2FsbGVkKSByZXR1cm4gdHJ1ZVxyXG4gICAgICAgIGxpbmVzW2ldID0gSlNPTi5zdHJpbmdpZnkoeyAuLi5yZWMsIHJlY2FsbGVkOiB0cnVlIH0pXHJcbiAgICAgICAgaGl0ID0gdHJ1ZVxyXG4gICAgICB9XHJcbiAgICAgIGlmICghaGl0KSBjb250aW51ZVxyXG4gICAgICB0cnkge1xyXG4gICAgICAgIGNvbnN0IHRtcCA9IGAke3BhdGh9LnRtcC0ke3Byb2Nlc3MucGlkfWBcclxuICAgICAgICB3cml0ZUZpbGVTeW5jKHRtcCwgbGluZXMuam9pbignXFxuJyksICd1dGY4JylcclxuICAgICAgICByZW5hbWVTeW5jKHRtcCwgcGF0aClcclxuICAgICAgICByZXR1cm4gdHJ1ZVxyXG4gICAgICB9IGNhdGNoIChlcnIpIHtcclxuICAgICAgICBsb2c/Lndhcm4oYGZlZWQgXHU2NEE0XHU1NkRFXHU1ODkzXHU3ODkxXHU1MTk5XHU1MTY1XHU1OTMxXHU4RDI1XHVGRjFBJHtuYW1lfSAke2VyciBpbnN0YW5jZW9mIEVycm9yID8gZXJyLm1lc3NhZ2UgOiBTdHJpbmcoZXJyKX1gKVxyXG4gICAgICAgIHJldHVybiBmYWxzZVxyXG4gICAgICB9XHJcbiAgICB9XHJcbiAgICByZXR1cm4gZmFsc2VcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NTA1Q1x1NjM4OVx1NUI5QVx1NjVGNlx1NTY2OFx1RkYwOFx1NTIzN1x1NzZEOFx1NTI0RFx1NTE0OFx1NTA1Q1x1RkYwQ1x1OTA3Rlx1NTE0RFx1OTFDRFx1NTkwRFx1ODlFNlx1NTNEMVx1RkYwOVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIGNsZWFyVGltZXIoKTogdm9pZCB7XHJcbiAgICBpZiAodGltZXIgPT09IG51bGwpIHJldHVyblxyXG4gICAgY2xlYXJUaW1lb3V0KHRpbWVyKVxyXG4gICAgdGltZXIgPSBudWxsXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTVCODlcdTYzOTJcdTRFMDBcdTZCMjFcdTVCOUFcdTY1RjZcdTUyMzdcdTc2RDhcdUZGMDhcdTVERjJcdTY3MDlcdTVCOUFcdTY1RjZcdTU2NjhcdTVDMzFcdTRFMERcdTkxQ0RcdTU5MERcdTVCODlcdTYzOTJcdUZGMDlcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBzY2hlZHVsZUZsdXNoKCk6IHZvaWQge1xyXG4gICAgaWYgKHRpbWVyICE9PSBudWxsKSByZXR1cm5cclxuICAgIHRpbWVyID0gc2V0VGltZW91dCgoKSA9PiB7XHJcbiAgICAgIHRpbWVyID0gbnVsbFxyXG4gICAgICB2b2lkIGZsdXNoKClcclxuICAgIH0sIGZsdXNoSW50ZXJ2YWxNcylcclxuICAgIHRpbWVyLnVucmVmPy4oKVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU1RjAwXHU0RTAwXHU0RTJBXHU1MTk5XHU2Mjc5XHU2QjIxXHVGRjFBXHU1NDBDXHU2QjY1XHU2MjhBXHU3RjEzXHU1MUIyXHU2MzJBXHU1MjMwIGluZmxpZ2h0XHVGRjBDXHU1MThEXHU2MzkyXHU4RkRCXHU0RTMyXHU4ODRDXHU1MTk5XHU3Njg0XHU5NjFGXHU1MjE3XHUzMDAyXHJcbiAgICogXHU1NDBDXHU2QjY1XHU2MzJBXHU4RDcwXHU3Njg0XHU1OTdEXHU1OTA0XHU2NjJGIHN0YXRzKCkuYnVmZmVyZWQgXHU3QUNCXHU1MjNCXHU1RjUyXHU5NkY2XHVGRjBDXHU2RDRCXHU4QkQ1XHU0RTBFXHU5NzYyXHU2NzdGXHU5MEZEXHU0RTBEXHU3NTI4XHU3QjQ5IElPXHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2MzkyXHU5NjFGXHU1QzNFXHU3Njg0IHByb21pc2VcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBzdGFydEJhdGNoKCk6IFByb21pc2U8dm9pZD4ge1xyXG4gICAgY2xlYXJUaW1lcigpXHJcbiAgICBpZiAoYnVmZmVyLmxlbmd0aCA9PT0gMCkgcmV0dXJuIHdyaXRpbmdcclxuICAgIGNvbnN0IGJhdGNoID0gYnVmZmVyLnNwbGljZSgwLCBidWZmZXIubGVuZ3RoKVxyXG4gICAgZm9yIChjb25zdCBpdGVtIG9mIGJhdGNoKSBpbmZsaWdodC5wdXNoKGl0ZW0ucmVjKVxyXG5cclxuICAgIGNvbnN0IGJ5RGF5ID0gbmV3IE1hcDxzdHJpbmcsIHN0cmluZ1tdPigpXHJcbiAgICBmb3IgKGNvbnN0IHsgcmVjLCBkYXkgfSBvZiBiYXRjaCkge1xyXG4gICAgICBjb25zdCBsaW5lID0gSlNPTi5zdHJpbmdpZnkocmVjKVxyXG4gICAgICBjb25zdCBsaW5lcyA9IGJ5RGF5LmdldChkYXkpXHJcbiAgICAgIGlmIChsaW5lcyA9PT0gdW5kZWZpbmVkKSBieURheS5zZXQoZGF5LCBbbGluZV0pXHJcbiAgICAgIGVsc2UgbGluZXMucHVzaChsaW5lKVxyXG4gICAgfVxyXG5cclxuICAgIC8qKiBcdTRFMDBcdTYyNzlcdTUxOTlcdTVCOENcdUZGMDhcdTYyMTBcdTUyOUZcdTYyMTZcdTU5MzFcdThEMjVcdUZGMDlcdTkwRkRcdTg5ODFcdTYyOEFcdTVCODNcdTRFQ0UgaW5mbGlnaHQgXHU2NDU4XHU2Mzg5XHUzMDAyICovXHJcbiAgICBjb25zdCBzZXR0bGUgPSAoKTogdm9pZCA9PiB7XHJcbiAgICAgIGZvciAoY29uc3QgeyByZWMgfSBvZiBiYXRjaCkge1xyXG4gICAgICAgIGNvbnN0IGF0ID0gaW5mbGlnaHQuaW5kZXhPZihyZWMpXHJcbiAgICAgICAgaWYgKGF0ID49IDApIGluZmxpZ2h0LnNwbGljZShhdCwgMSlcclxuICAgICAgfVxyXG4gICAgfVxyXG5cclxuICAgIC8qKiBcdTc3MUZcdTZCNjNcdTUxOTlcdTc2RDhcdUZGMUFcdTYzMDlcdTU5MjlcdThGRkRcdTUyQTBcdUZGMUJcdTU5MzFcdThEMjVcdTUyMTlcdTYyOEFcdThGRDlcdTRFMDBcdTYyNzlcdTY1M0VcdTU2REVcdTdGMTNcdTUxQjJcdTdCNDlcdTRFMEJcdTZCMjFcdTMwMDIgKi9cclxuICAgIGNvbnN0IHdyaXRlID0gYXN5bmMgKCk6IFByb21pc2U8dm9pZD4gPT4ge1xyXG4gICAgICB0cnkge1xyXG4gICAgICAgIGZvciAoY29uc3QgW2RheSwgbGluZXNdIG9mIGJ5RGF5KSB7XHJcbiAgICAgICAgICBhd2FpdCBhcHBlbmRGaWxlKGpvaW4oZmVlZERpciwgYCR7ZGF5fS5qc29ubGApLCBsaW5lcy5tYXAoKGxpbmUpID0+IGAke2xpbmV9XFxuYCkuam9pbignJyksICd1dGY4JylcclxuICAgICAgICB9XHJcbiAgICAgICAgaWYgKHBlbmRpbmdSZWNhbGwuc2l6ZSA+IDApIHtcclxuICAgICAgICAgIGZvciAoY29uc3QgeyBjaGF0SWQsIG1pZCB9IG9mIHBlbmRpbmdSZWNhbGwudmFsdWVzKCkpIHBhdGNoU2hhcmQoY2hhdElkLCBtaWQpXHJcbiAgICAgICAgICBwZW5kaW5nUmVjYWxsLmNsZWFyKClcclxuICAgICAgICB9XHJcbiAgICAgIH0gY2F0Y2ggKGVycikge1xyXG4gICAgICAgIGJ1ZmZlci51bnNoaWZ0KC4uLmJhdGNoKVxyXG4gICAgICAgIGxvZz8ud2FybihgZmVlZCBcdTUxOTlcdTc2RDhcdTU5MzFcdThEMjVcdUZGMEMke2JhdGNoLmxlbmd0aH0gXHU2NzYxXHU2NTNFXHU1NkRFXHU3RjEzXHU1MUIyXHVGRjFBJHtlcnIgaW5zdGFuY2VvZiBFcnJvciA/IGVyci5tZXNzYWdlIDogU3RyaW5nKGVycil9YClcclxuICAgICAgfSBmaW5hbGx5IHtcclxuICAgICAgICBzZXR0bGUoKVxyXG4gICAgICB9XHJcbiAgICB9XHJcblxyXG4gICAgd3JpdGluZyA9IHdyaXRpbmcudGhlbih3cml0ZSwgd3JpdGUpXHJcbiAgICByZXR1cm4gd3JpdGluZ1xyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU1MjM3XHU3NkQ4XHVGRjFBXHU2MjhBXHU1RjUzXHU1MjREXHU3RjEzXHU1MUIyXHU1MTY4XHU5MEU4XHU0RUE0XHU3RUQ5XHU1MTk5XHU5NjFGXHU1MjE3XHVGRjBDXHU1RTc2XHU3QjQ5XHU5NjFGXHU1MjE3XHU4REQxXHU1QjhDXHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU5NjFGXHU1MjE3XHU1QzNFXHU3Njg0IHByb21pc2VcdTMwMDJcclxuICAgKi9cclxuICBhc3luYyBmdW5jdGlvbiBmbHVzaCgpOiBQcm9taXNlPHZvaWQ+IHtcclxuICAgIGNvbnN0IHRhaWwgPSBzdGFydEJhdGNoKClcclxuICAgIGF3YWl0IHRhaWxcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NTE5OVx1NTE2NVx1NEUwMFx1NjI3OVx1OEJCMFx1NUY1NVx1RkYxQVx1NjMwOVx1NUU0Mlx1N0I0OVx1OTUyRVx1NTNCQlx1OTFDRFx1NTQwRVx1OEZEQlx1N0YxM1x1NTFCMlx1RkYwQ1x1OEZCRVx1NTIzMFx1OTYwOFx1NTAzQ1x1N0FDQlx1NTM3M1x1NUYwMFx1NjI3OVx1NkIyMVx1MzAwMlxyXG4gICAqIEBwYXJhbSByZWNzIFx1NUY4NVx1NTE5OVx1OEJCMFx1NUY1NVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NzcxRlx1NkI2M1x1NjVCMFx1NTg5RVx1NzY4NFx1Njc2MVx1NjU3MFx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIHB1c2gocmVjczogRmVlZFJlY29yZFtdKTogbnVtYmVyIHtcclxuICAgIGxldCBhZGRlZCA9IDBcclxuICAgIGZvciAoY29uc3QgcmVjIG9mIHJlY3MpIHtcclxuICAgICAgY29uc3Qga2V5ID0gaWRlbXBvdGVuY3lLZXkocmVjKVxyXG4gICAgICBpZiAoaW5kZXguaGFzKGtleSkpIGNvbnRpbnVlXHJcbiAgICAgIGluZGV4LmFkZChrZXkpXHJcbiAgICAgIGJ1ZmZlci5wdXNoKHsgcmVjLCBkYXk6IGRheUtleShub3coKSkgfSlcclxuICAgICAgYWRkZWQgKz0gMVxyXG4gICAgfVxyXG4gICAgaWYgKGFkZGVkID09PSAwKSByZXR1cm4gMFxyXG4gICAgaWYgKGJ1ZmZlci5sZW5ndGggPj0gZmx1c2hUaHJlc2hvbGQpIHZvaWQgc3RhcnRCYXRjaCgpXHJcbiAgICBlbHNlIHNjaGVkdWxlRmx1c2goKVxyXG4gICAgcmV0dXJuIGFkZGVkXHJcbiAgfVxyXG5cclxuICAvLyBcdTU0MkZcdTUyQThcdTk4N0FcdTVFOEZcdUZGMUFcdTUxNDhcdTZFMDVcdThEODVcdTY3MUZcdTUyMDZcdTcyNDdcdUZGMENcdTUxOERcdTdFRDlcdTZCOEJcdTc1NTlcdTc2ODRcdTU3NEZcdTVDM0VcdTVERjRcdTg4NjVcdTYzNjJcdTg4NENcdUZGMENcdTY3MDBcdTU0MEVcdTkxQ0RcdTVFRkFcdTdEMjJcdTVGMTVcdUZGMDhcdTkwN0ZcdTUxNERcdTYyOEFcdTlBNkNcdTRFMEFcdTg5ODFcdTUyMjBcdTc2ODRcdTUyMDZcdTcyNDdcdThCRkJcdThGREJcdTUxODVcdTVCNThcdUZGMDlcdTMwMDJcclxuICBjbGVhbnVwKClcclxuICBmb3IgKGNvbnN0IG5hbWUgb2Ygc2hhcmROYW1lcygpKSBlbnN1cmVUcmFpbGluZ05ld2xpbmUobmFtZSlcclxuICByZWJ1aWxkSW5kZXgoKVxyXG5cclxuICByZXR1cm4ge1xyXG4gICAgYXBwZW5kKHJlY3M6IEZlZWRSZWNvcmRbXSk6IG51bWJlciB7XHJcbiAgICAgIHJldHVybiBwdXNoKHJlY3MpXHJcbiAgICB9LFxyXG5cclxuICAgIGFwcGVuZElmQWJzZW50KHJlY3M6IEZlZWRSZWNvcmRbXSk6IG51bWJlciB7XHJcbiAgICAgIHJldHVybiBwdXNoKHJlY3MpXHJcbiAgICB9LFxyXG5cclxuICAgIHJlYWQoY2hhdElkOiBzdHJpbmcsIG9wdHM6IFJlYWRPcHRpb25zID0ge30pOiBGZWVkUmVjb3JkW10ge1xyXG4gICAgICBjb25zdCBzZWVuID0gbmV3IFNldDxzdHJpbmc+KClcclxuICAgICAgY29uc3Qgb3V0OiBGZWVkUmVjb3JkW10gPSBbXVxyXG5cclxuICAgICAgLyoqIFx1NTQwOFx1NkQ0MVx1NzUyOFx1RkYxQVx1Njc2MVx1NEVGNlx1NTQ3RFx1NEUyRFx1NEUxNFx1NkNBMVx1OTFDRFx1NTkwRFx1NjI0RFx1NjUzNlx1OEZEQlx1N0VEM1x1Njc5Q1x1MzAwMiAqL1xyXG4gICAgICBjb25zdCB0YWtlID0gKHJlYzogRmVlZFJlY29yZCk6IHZvaWQgPT4ge1xyXG4gICAgICAgIGlmIChyZWMuY2hhdElkICE9PSBjaGF0SWQpIHJldHVyblxyXG4gICAgICAgIGlmIChvcHRzLmZyb21BdCAhPT0gdW5kZWZpbmVkICYmIHJlYy5hdCA8IG9wdHMuZnJvbUF0KSByZXR1cm5cclxuICAgICAgICBpZiAob3B0cy50b0F0ICE9PSB1bmRlZmluZWQgJiYgcmVjLmF0ID4gb3B0cy50b0F0KSByZXR1cm5cclxuICAgICAgICBjb25zdCBrZXkgPSBpZGVtcG90ZW5jeUtleShyZWMpXHJcbiAgICAgICAgaWYgKHNlZW4uaGFzKGtleSkpIHJldHVyblxyXG4gICAgICAgIHNlZW4uYWRkKGtleSlcclxuICAgICAgICBvdXQucHVzaChyZWMpXHJcbiAgICAgIH1cclxuXHJcbiAgICAgIGZvciAoY29uc3QgbmFtZSBvZiBzaGFyZE5hbWVzKCkpIHtcclxuICAgICAgICBjb25zdCBsaW5lcyA9IHJlYWRTaGFyZChuYW1lKVxyXG4gICAgICAgIGZvciAobGV0IGkgPSAwOyBpIDwgbGluZXMubGVuZ3RoOyBpICs9IDEpIHtcclxuICAgICAgICAgIGNvbnN0IGxpbmUgPSBsaW5lc1tpXVxyXG4gICAgICAgICAgaWYgKGxpbmUgPT09IHVuZGVmaW5lZCB8fCBsaW5lLnRyaW0oKSA9PT0gJycpIGNvbnRpbnVlXHJcbiAgICAgICAgICBjb25zdCByZWMgPSBwYXJzZUxpbmUobGluZSlcclxuICAgICAgICAgIGlmIChyZWMgPT09IG51bGwpIHtcclxuICAgICAgICAgICAgYmFkS2V5cy5hZGQoYCR7bmFtZX06JHtpfWApXHJcbiAgICAgICAgICAgIGNvbnRpbnVlXHJcbiAgICAgICAgICB9XHJcbiAgICAgICAgICB0YWtlKHJlYylcclxuICAgICAgICB9XHJcbiAgICAgIH1cclxuICAgICAgZm9yIChjb25zdCByZWMgb2YgaW5mbGlnaHQpIHRha2UocmVjKVxyXG4gICAgICBmb3IgKGNvbnN0IGl0ZW0gb2YgYnVmZmVyKSB0YWtlKGl0ZW0ucmVjKVxyXG5cclxuICAgICAgb3V0LnNvcnQoKGEsIGIpID0+IGEuYXQgLSBiLmF0KVxyXG4gICAgICByZXR1cm4gb3B0cy5saW1pdCAhPT0gdW5kZWZpbmVkICYmIG91dC5sZW5ndGggPiBvcHRzLmxpbWl0ID8gb3V0LnNsaWNlKC1vcHRzLmxpbWl0KSA6IG91dFxyXG4gICAgfSxcclxuXHJcbiAgICBtYXJrUmVjYWxsZWQoY2hhdElkOiBzdHJpbmcsIG1pZDogc3RyaW5nKTogYm9vbGVhbiB7XHJcbiAgICAgIGZvciAoY29uc3QgcmVjIG9mIGJ1ZmZlcikge1xyXG4gICAgICAgIGlmIChyZWMucmVjLmNoYXRJZCA9PT0gY2hhdElkICYmIHJlYy5yZWMubWlkID09PSBtaWQpIHtcclxuICAgICAgICAgIHJlYy5yZWMucmVjYWxsZWQgPSB0cnVlXHJcbiAgICAgICAgICByZXR1cm4gdHJ1ZVxyXG4gICAgICAgIH1cclxuICAgICAgfVxyXG4gICAgICBmb3IgKGNvbnN0IHJlYyBvZiBpbmZsaWdodCkge1xyXG4gICAgICAgIGlmIChyZWMuY2hhdElkID09PSBjaGF0SWQgJiYgcmVjLm1pZCA9PT0gbWlkKSB7XHJcbiAgICAgICAgICByZWMucmVjYWxsZWQgPSB0cnVlXHJcbiAgICAgICAgICBwZW5kaW5nUmVjYWxsLnNldChgJHtjaGF0SWR9IyR7bWlkfWAsIHsgY2hhdElkLCBtaWQgfSlcclxuICAgICAgICAgIHJldHVybiB0cnVlXHJcbiAgICAgICAgfVxyXG4gICAgICB9XHJcbiAgICAgIHJldHVybiBwYXRjaFNoYXJkKGNoYXRJZCwgbWlkKVxyXG4gICAgfSxcclxuXHJcbiAgICBhc3luYyByZW1vdmVDaGF0KGNoYXRJZDogc3RyaW5nKTogUHJvbWlzZTxudW1iZXI+IHtcclxuICAgICAgLy8gXHU1MTQ4XHU3QjQ5XHU1MTk5XHU5NjFGXHU1MjE3XHU2MzkyXHU3QTdBXHVGRjBDXHU5MDdGXHU1MTREXHU5MUNEXHU1MTk5XHU1MjA2XHU3MjQ3XHU1NDBFXHU4RkQ4XHU2NzA5XHU2NUU3XHU2Mjc5XHU2QjIxXHU2MjhBXHU4ODRDXHU1MTk5XHU1NkRFXHU2NzY1XHJcbiAgICAgIGF3YWl0IGZsdXNoKClcclxuICAgICAgbGV0IHJlbW92ZWQgPSAwXHJcblxyXG4gICAgICAvKipcclxuICAgICAgICogXHU0RUNFXHU1MTg1XHU1QjU4XHU5MUNDXHU2NDU4XHU2Mzg5XHU0RTAwXHU2NzYxXHU4QkU1XHU0RjFBXHU4QkREXHU3Njg0XHU4QkIwXHU1RjU1XHVGRjBDXHU1RTc2XHU1NDBDXHU2QjY1XHU1MjIwXHU2Mzg5XHU1RTQyXHU3QjQ5XHU3RDIyXHU1RjE1XHU5MUNDXHU3Njg0IGtleVx1MzAwMlxyXG4gICAgICAgKiBAcGFyYW0gcmVjIFx1OEJCMFx1NUY1NVx1MzAwMlxyXG4gICAgICAgKiBAcmV0dXJucyBcdTY0NThcdTYzODlcdThGRDRcdTU2REUgdHJ1ZVx1MzAwMlxyXG4gICAgICAgKi9cclxuICAgICAgY29uc3QgZHJvcCA9IChyZWM6IEZlZWRSZWNvcmQpOiBib29sZWFuID0+IHtcclxuICAgICAgICBpZiAocmVjLmNoYXRJZCAhPT0gY2hhdElkKSByZXR1cm4gZmFsc2VcclxuICAgICAgICBpbmRleC5kZWxldGUoaWRlbXBvdGVuY3lLZXkocmVjKSlcclxuICAgICAgICByZW1vdmVkICs9IDFcclxuICAgICAgICByZXR1cm4gdHJ1ZVxyXG4gICAgICB9XHJcblxyXG4gICAgICBmb3IgKGxldCBpID0gYnVmZmVyLmxlbmd0aCAtIDE7IGkgPj0gMDsgaSAtPSAxKSB7XHJcbiAgICAgICAgY29uc3QgaXRlbSA9IGJ1ZmZlcltpXVxyXG4gICAgICAgIGlmIChpdGVtICE9PSB1bmRlZmluZWQgJiYgZHJvcChpdGVtLnJlYykpIGJ1ZmZlci5zcGxpY2UoaSwgMSlcclxuICAgICAgfVxyXG4gICAgICBmb3IgKGxldCBpID0gaW5mbGlnaHQubGVuZ3RoIC0gMTsgaSA+PSAwOyBpIC09IDEpIHtcclxuICAgICAgICBjb25zdCByZWMgPSBpbmZsaWdodFtpXVxyXG4gICAgICAgIGlmIChyZWMgIT09IHVuZGVmaW5lZCAmJiBkcm9wKHJlYykpIGluZmxpZ2h0LnNwbGljZShpLCAxKVxyXG4gICAgICB9XHJcblxyXG4gICAgICAvLyBcdTkwMTBcdTUyMDZcdTcyNDdcdTkxQ0RcdTUxOTlcdUZGMUFcdThGQzdcdTZFRTRcdThCRTVcdTRGMUFcdThCRERcdTc2ODRcdTg4NENcdUZGMENcdTUxNDhcdTUxOTlcdTRFMzRcdTY1RjZcdTY1ODdcdTRFRjZcdTUxOERcdTY1MzlcdTU0MERcdUZGMENcdTRFMkRcdTY1QURcdTRFMERcdTRGMUFcdTc1NTlcdTRFMEJcdTUzNEFcdTUyMjBcdTcyQjZcdTYwMDFcclxuICAgICAgZm9yIChjb25zdCBuYW1lIG9mIHNoYXJkTmFtZXMoKSkge1xyXG4gICAgICAgIGNvbnN0IHBhdGggPSBqb2luKGZlZWREaXIsIG5hbWUpXHJcbiAgICAgICAgbGV0IHRleHQ6IHN0cmluZ1xyXG4gICAgICAgIHRyeSB7XHJcbiAgICAgICAgICB0ZXh0ID0gcmVhZEZpbGVTeW5jKHBhdGgsICd1dGY4JylcclxuICAgICAgICB9IGNhdGNoIHtcclxuICAgICAgICAgIGNvbnRpbnVlXHJcbiAgICAgICAgfVxyXG4gICAgICAgIGNvbnN0IGxpbmVzID0gdGV4dC5zcGxpdCgnXFxuJylcclxuICAgICAgICBjb25zdCBrZXB0OiBzdHJpbmdbXSA9IFtdXHJcbiAgICAgICAgbGV0IGhpdCA9IGZhbHNlXHJcbiAgICAgICAgZm9yIChjb25zdCBsaW5lIG9mIGxpbmVzKSB7XHJcbiAgICAgICAgICBpZiAobGluZS50cmltKCkgPT09ICcnKSBjb250aW51ZVxyXG4gICAgICAgICAgY29uc3QgcmVjID0gcGFyc2VMaW5lKGxpbmUpXHJcbiAgICAgICAgICBpZiAocmVjICE9PSBudWxsICYmIHJlYy5jaGF0SWQgPT09IGNoYXRJZCkge1xyXG4gICAgICAgICAgICBoaXQgPSB0cnVlXHJcbiAgICAgICAgICAgIGluZGV4LmRlbGV0ZShpZGVtcG90ZW5jeUtleShyZWMpKVxyXG4gICAgICAgICAgICByZW1vdmVkICs9IDFcclxuICAgICAgICAgICAgY29udGludWVcclxuICAgICAgICAgIH1cclxuICAgICAgICAgIGtlcHQucHVzaChsaW5lKVxyXG4gICAgICAgIH1cclxuICAgICAgICBpZiAoIWhpdCkgY29udGludWVcclxuICAgICAgICB0cnkge1xyXG4gICAgICAgICAgY29uc3QgdG1wID0gYCR7cGF0aH0udG1wLSR7cHJvY2Vzcy5waWR9LXJtYFxyXG4gICAgICAgICAgd3JpdGVGaWxlU3luYyh0bXAsIGtlcHQubWFwKChsaW5lKSA9PiBgJHtsaW5lfVxcbmApLmpvaW4oJycpLCAndXRmOCcpXHJcbiAgICAgICAgICByZW5hbWVTeW5jKHRtcCwgcGF0aClcclxuICAgICAgICB9IGNhdGNoIChlcnIpIHtcclxuICAgICAgICAgIGxvZz8ud2FybihgZmVlZCBcdTZFMDVcdTk2NjQgJHtjaGF0SWR9IFx1NTkzMVx1OEQyNVx1RkYxQSR7bmFtZX0gJHtlcnIgaW5zdGFuY2VvZiBFcnJvciA/IGVyci5tZXNzYWdlIDogU3RyaW5nKGVycil9YClcclxuICAgICAgICB9XHJcbiAgICAgIH1cclxuICAgICAgcmV0dXJuIHJlbW92ZWRcclxuICAgIH0sXHJcblxyXG4gICAgZmx1c2gsXHJcblxyXG4gICAgc3RhdHMoKTogeyBiYWRMaW5lczogbnVtYmVyOyBidWZmZXJlZDogbnVtYmVyOyBmaWxlczogbnVtYmVyIH0ge1xyXG4gICAgICByZXR1cm4geyBiYWRMaW5lczogYmFkS2V5cy5zaXplLCBidWZmZXJlZDogYnVmZmVyLmxlbmd0aCwgZmlsZXM6IHNoYXJkTmFtZXMoKS5sZW5ndGggfVxyXG4gICAgfSxcclxuXHJcbiAgICBhc3luYyBjbG9zZSgpOiBQcm9taXNlPHZvaWQ+IHtcclxuICAgICAgaWYgKGNsb3NlZCkgcmV0dXJuXHJcbiAgICAgIGNsb3NlZCA9IHRydWVcclxuICAgICAgY2xlYXJUaW1lcigpXHJcbiAgICAgIGF3YWl0IGZsdXNoKClcclxuICAgIH0sXHJcbiAgfVxyXG59XHJcbiIsICIvLyBMdW1hIFx1MDBCNyBcdTRFOEJcdTRFRjZcdTUxNjVcdTUzRTNcdUZGMUFcdTY3NDNcdTk2NTBcdTk1RjggXHUyMTkyIFx1Nzg2Q1x1OEZDN1x1NkVFNCBcdTIxOTIgXHU4NDNEXHU3NkQ4IFx1MjE5MiBcdTUyMDZcdTUzRDFcdUZGMDhcdTdFQUZcdTkwM0JcdThGOTFcdUZGMENcdTRFMERcdTc4QjBcdThGREVcdTYzQTVcdTVDNDJcdUZGMDlcclxuLy9cclxuLy8gXHU4QkJFXHU4QkExXHU4OUMxXHUzMDBBUVEgXHU2RDg4XHU2MDZGXHU2M0E1XHU2NTM2XHU0RTBFXHU1QjU4XHU1MEE4XHU2NzNBXHU1MjM2XHUzMDBCXHUwMEE3My41XHVGRjFBXHJcbi8vICAgb25FdmVudChldik6XHJcbi8vICAgICAxLiBcdTg5RTNcdTY3OTAgY2hhdElkXHVGRjA4XHU3RkE0IC8gXHU3OUMxXHU4MDRBXHVGRjFCXHU2NEE0XHU1NkRFXHU5MDFBXHU3N0U1XHU2MzA5XHU3RkE0XHU2MjE2XHU1OTdEXHU1M0NCXHVGRjA5XHJcbi8vICAgICAyLiBcdTY3RTVcdTY3NDNcdTk2NTBcdTcwRURcdTg4NjhcdUZGMUFcdTY1RTBcdThCRkJcdTY3NDNcdTk2NTAgXHUyMTkyIFx1NzZGNFx1NjNBNSByZXR1cm5cdUZGMDhcdTRFMERcdTg0M0RcdTc2RDhcdTMwMDFcdTRFMERcdTUyMDZcdTUzRDFcdUZGMDlcclxuLy8gICAgIDMuIFx1Nzg2Q1x1OEZDN1x1NkVFNFx1RkYxQVx1ODFFQVx1NURGMVx1NTNEMVx1NzY4NFx1MzAwMVx1N0E3QVx1NkQ4OFx1NjA2RlxyXG4vLyAgICAgNC4gZmVlZC5hcHBlbmQgXHU4NDNEXHU3NkQ4XHVGRjBDXHU1M0VBXHU2NzA5XHU3NzFGXHU2QjYzXHU2NUIwXHU1ODlFXHVGRjA4XHU5NzVFXHU1RTQyXHU3QjQ5XHU1NDdEXHU0RTJEXHVGRjA5XHU2MjREIGRpc3BhdGNoXHJcbi8vXHJcbi8vIHJlcXVlc3QgXHU3QzdCXHU0RThCXHU0RUY2XHU1M0VBXHU2MTFGXHU3N0U1XHU4NDNEXHU3NkQ4XHUzMDAxXHU0RTBEXHU1MjA2XHU1M0QxXHVGRjA4XHU1NDBDXHU2MTBGL1x1NjJEMlx1N0VERFx1NUZDNVx1OTg3Qlx1NzUzMVx1NEUzQlx1NEVCQVx1NjYzRVx1NUYwRlx1NjMwN1x1NEVFNFx1NjIxNlx1NUJBMVx1NjI3OVx1ODlFNlx1NTNEMVx1RkYwOVx1RkYxQlxyXG4vLyBub3RpY2UgXHU3QzdCXHU1M0VBXHU1OTA0XHU3NDA2XHU2NEE0XHU1NkRFXHVGRjBDXHU2NTM5XHU2MjEwXHU1ODkzXHU3ODkxXHVGRjBDXHU0RTBEXHU2NUIwXHU1ODlFXHU4ODRDXHUzMDAyXHJcbi8vIFx1NjExRlx1NzdFNVx1NUM0Mlx1NEUwRFx1NTA1QVx1NEUxQVx1NTJBMVx1OEZDN1x1NkVFNFx1RkYwOFx1NTkzNFx1ODg1NFx1MzAwMVx1OEZERVx1NTNEMVx1NTQwOFx1NUU3Nlx1NUM1RVx1NEU4RVx1N0YxNlx1NjM5Mlx1NUM0Mlx1RkYwOVx1RkYwQ1x1NEY0Nlx1Njc0M1x1OTY1MFx1NUM1RVx1NEU4RVx1NTFDNlx1NTE2NVx1RkYwQ1x1NUZDNVx1OTg3Qlx1NTcyOFx1OEZEOVx1NEUwMFx1NUM0Mlx1MzAwMlxyXG5cclxuaW1wb3J0IHR5cGUgeyBBY2Nlc3NTdG9yZSB9IGZyb20gJy4vYWNjZXNzLmpzJ1xyXG5pbXBvcnQgdHlwZSB7IExvZ1NpbmsgfSBmcm9tICcuLi9jb3JlL2xvZ2dlci5qcydcclxuaW1wb3J0IHR5cGUgeyBPbmVib3RFdmVudCB9IGZyb20gJy4uL29uZWJvdC90eXBlcy5qcydcclxuaW1wb3J0IHsgdG9GZWVkUmVjb3JkIH0gZnJvbSAnLi9oaXN0b3J5LmpzJ1xyXG5pbXBvcnQgdHlwZSB7IEZlZWQgfSBmcm9tICcuL2ZlZWQuanMnXHJcbmltcG9ydCB0eXBlIHsgRmVlZFJlY29yZCB9IGZyb20gJy4vdHlwZXMuanMnXHJcblxyXG4vKiogXHU0RThCXHU0RUY2XHU1MTY1XHU1M0UzXHU1MUZBXHU1M0UzXHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgSW5ncmVzcyB7XHJcbiAgLyoqIFx1OEZERVx1NjNBNVx1NUM0Mlx1NkJDRlx1NjUzNlx1NTIzMFx1NEUwMFx1NEUyQVx1NEU4Qlx1NEVGNlx1NUMzMVx1OEMwM1x1NEUwMFx1NkIyMVx1RkYxQlx1NTE4NVx1OTBFOFx1NEUwRFx1NjI5Qlx1OTUxOVx1RkYwOFx1NTNFQVx1OEJCMFx1NjVFNVx1NUZEN1x1RkYwOVx1MzAwMiAqL1xyXG4gIG9uRXZlbnQoZXY6IE9uZWJvdEV2ZW50KTogdm9pZFxyXG59XHJcblxyXG4vKiogXHU1MjFCXHU1RUZBXHU0RThCXHU0RUY2XHU1MTY1XHU1M0UzXHU5NzAwXHU4OTgxXHU3Njg0XHU0RjlEXHU4RDU2XHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgSW5ncmVzc09wdGlvbnMge1xyXG4gIC8qKiBcdTY3NDNcdTk2NTBcdTcwRURcdTg4NjhcdUZGMUFcdThCRkJcdTY3NDNcdTk2NTBcdTY2MkZcdTUxQzZcdTUxNjVcdTk1RjhcdTMwMDIgKi9cclxuICBhY2Nlc3M6IEFjY2Vzc1N0b3JlXHJcbiAgLyoqIGZlZWRcdUZGMUFcdTYzODhcdTY3NDNcdTRGMUFcdThCRERcdTc2ODRcdTZEODhcdTYwNkZcdTg0M0RcdThGRDlcdTkxQ0NcdTMwMDIgKi9cclxuICBmZWVkOiBGZWVkXHJcbiAgLyoqIFx1ODQzRFx1NzZEOFx1NTQwRVx1NzY4NFx1NTIwNlx1NTNEMVx1NTFGQVx1NTNFM1x1RkYwOFNpZ25hbCBcdTc1MUZcdTYyMTAgLyBcdTRGMUFcdThCRERcdThERUZcdTc1MzFcdTYzQTVcdTU3MjhcdThGRDlcdTkxQ0NcdUZGMDlcdTMwMDIgKi9cclxuICBkaXNwYXRjaDogKHJlYzogRmVlZFJlY29yZCkgPT4gdm9pZFxyXG4gIC8qKiBcdTY3M0FcdTU2NjhcdTRFQkFcdTgxRUFcdTVERjFcdTc2ODQgUVEgXHU1M0Y3XHVGRjFBXHU3NTI4XHU2NzY1XHU3ODZDXHU4RkM3XHU2RUU0XHU4MUVBXHU1M0QxXHU2RDg4XHU2MDZGXHUzMDAyICovXHJcbiAgc2VsZlVpbjogc3RyaW5nXHJcbiAgLyoqIFx1NjVFNVx1NUZEN1x1NTFGQVx1NTNFM1x1RkYxQVx1NTM1NVx1NEUyQVx1NEU4Qlx1NEVGNlx1NTkwNFx1NzQwNlx1NUYwMlx1NUUzOFx1NjVGNlx1NTQ0QVx1OEI2Nlx1RkYwQ1x1NEUwRFx1NjI1M1x1NjVBRFx1OEZERVx1NjNBNVx1MzAwMiAqL1xyXG4gIGxvZz86IExvZ1NpbmtcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NjI4QSBPbmVCb3QgXHU0RThCXHU0RUY2XHU4OUUzXHU2NzkwXHU2MjEwXHU0RjFBXHU4QkREIGlkXHVGRjFCXHU4OUUzXHU2NzkwXHU0RTBEXHU1MUZBXHU2NzY1XHVGRjA4XHU1RkMzXHU4REYzXHU3QjQ5XHVGRjA5XHU4RkQ0XHU1NkRFIG51bGxcdTMwMDJcclxuICogQHBhcmFtIGV2IFx1NEU4Qlx1NEVGNlx1MzAwMlxyXG4gKiBAcmV0dXJucyAnZ3JvdXA6MTIzJyAvICdwcml2YXRlOjc4OScgLyBudWxsXHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiBjaGF0SWRPZihldjogT25lYm90RXZlbnQpOiBzdHJpbmcgfCBudWxsIHtcclxuICBjb25zdCBncm91cElkID0gZXYuZ3JvdXBfaWQgPT09IHVuZGVmaW5lZCB8fCBldi5ncm91cF9pZCA9PT0gbnVsbCA/ICcnIDogU3RyaW5nKGV2Lmdyb3VwX2lkKVxyXG4gIGNvbnN0IHVzZXJJZCA9IGV2LnVzZXJfaWQgPT09IHVuZGVmaW5lZCB8fCBldi51c2VyX2lkID09PSBudWxsID8gJycgOiBTdHJpbmcoZXYudXNlcl9pZClcclxuXHJcbiAgaWYgKGV2LnBvc3RfdHlwZSA9PT0gJ21lc3NhZ2UnIHx8IGV2LnBvc3RfdHlwZSA9PT0gJ21lc3NhZ2Vfc2VudCcpIHtcclxuICAgIGlmIChldi5tZXNzYWdlX3R5cGUgPT09ICdncm91cCcgJiYgZ3JvdXBJZCAhPT0gJycpIHJldHVybiBgZ3JvdXA6JHtncm91cElkfWBcclxuICAgIGlmIChldi5tZXNzYWdlX3R5cGUgPT09ICdwcml2YXRlJyAmJiB1c2VySWQgIT09ICcnKSByZXR1cm4gYHByaXZhdGU6JHt1c2VySWR9YFxyXG4gICAgcmV0dXJuIG51bGxcclxuICB9XHJcbiAgaWYgKGV2LnBvc3RfdHlwZSA9PT0gJ3JlcXVlc3QnKSB7XHJcbiAgICBpZiAoZ3JvdXBJZCAhPT0gJycpIHJldHVybiBgZ3JvdXA6JHtncm91cElkfWBcclxuICAgIGlmICh1c2VySWQgIT09ICcnKSByZXR1cm4gYHByaXZhdGU6JHt1c2VySWR9YFxyXG4gICAgcmV0dXJuIG51bGxcclxuICB9XHJcbiAgaWYgKGV2LnBvc3RfdHlwZSA9PT0gJ25vdGljZScpIHtcclxuICAgIGlmIChldi5ub3RpY2VfdHlwZSA9PT0gJ2dyb3VwX3JlY2FsbCcgJiYgZ3JvdXBJZCAhPT0gJycpIHJldHVybiBgZ3JvdXA6JHtncm91cElkfWBcclxuICAgIGlmIChldi5ub3RpY2VfdHlwZSA9PT0gJ2ZyaWVuZF9yZWNhbGwnICYmIHVzZXJJZCAhPT0gJycpIHJldHVybiBgcHJpdmF0ZToke3VzZXJJZH1gXHJcbiAgICByZXR1cm4gbnVsbFxyXG4gIH1cclxuICByZXR1cm4gbnVsbFxyXG59XHJcblxyXG4vKipcclxuICogXHU1MjI0XHU2NUFEXHU2NjJGXHU0RTBEXHU2NjJGXHU2NzNBXHU1NjY4XHU0RUJBXHU4MUVBXHU1REYxXHU1M0QxXHU3Njg0XHVGRjA4XHU4MUVBXHU1REYxXHU1M0QxXHU3Njg0XHU0RTBEXHU1MTY1XHU1RTkzXHVGRjBDXHU5MDdGXHU1MTREXHU4MUVBXHU5NUVFXHU4MUVBXHU3QjU0XHVGRjA5XHUzMDAyXHJcbiAqIEBwYXJhbSBldiBcdTRFOEJcdTRFRjZcdTMwMDJcclxuICogQHBhcmFtIHNlbGZVaW4gXHU2NzNBXHU1NjY4XHU0RUJBIFFRIFx1NTNGN1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTY2MkZcdTgxRUFcdTUzRDFcdTZEODhcdTYwNkZcdThGRDRcdTU2REUgdHJ1ZVx1MzAwMlxyXG4gKi9cclxuZnVuY3Rpb24gaXNTZWxmKGV2OiBPbmVib3RFdmVudCwgc2VsZlVpbjogc3RyaW5nKTogYm9vbGVhbiB7XHJcbiAgaWYgKGV2LnBvc3RfdHlwZSA9PT0gJ21lc3NhZ2Vfc2VudCcpIHJldHVybiB0cnVlXHJcbiAgaWYgKHNlbGZVaW4gPT09ICcnKSByZXR1cm4gZmFsc2VcclxuICByZXR1cm4gU3RyaW5nKGV2LnVzZXJfaWQgPz8gJycpID09PSBzZWxmVWluIHx8IFN0cmluZyhldi5zZW5kZXI/LnVzZXJfaWQgPz8gJycpID09PSBzZWxmVWluXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTUyMjRcdTY1QURcdTZEODhcdTYwNkZcdTY2MkZcdTU0MjZcdTRFM0FcdTdBN0FcdUZGMDhcdTZDQTFcdTY3MDlcdTZCQjVcdTMwMDFcdTRFNUZcdTZDQTFcdTY3MDlcdTUzOUZcdTU5Q0JcdTY1ODdcdTY3MkNcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIGV2IFx1NEU4Qlx1NEVGNlx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTdBN0FcdTZEODhcdTYwNkZcdThGRDRcdTU2REUgdHJ1ZVx1MzAwMlxyXG4gKi9cclxuZnVuY3Rpb24gaXNFbXB0eShldjogT25lYm90RXZlbnQpOiBib29sZWFuIHtcclxuICBjb25zdCBoYXNSYXcgPSB0eXBlb2YgZXYucmF3X21lc3NhZ2UgPT09ICdzdHJpbmcnICYmIGV2LnJhd19tZXNzYWdlLnRyaW0oKSAhPT0gJydcclxuICBjb25zdCBtZXNzYWdlID0gZXYubWVzc2FnZVxyXG4gIGlmIChBcnJheS5pc0FycmF5KG1lc3NhZ2UpKSByZXR1cm4gbWVzc2FnZS5sZW5ndGggPT09IDAgJiYgIWhhc1Jhd1xyXG4gIGlmICh0eXBlb2YgbWVzc2FnZSA9PT0gJ3N0cmluZycpIHJldHVybiBtZXNzYWdlLnRyaW0oKSA9PT0gJycgJiYgIWhhc1Jhd1xyXG4gIHJldHVybiBtZXNzYWdlID09PSB1bmRlZmluZWQgfHwgbWVzc2FnZSA9PT0gbnVsbCA/ICFoYXNSYXcgOiBmYWxzZVxyXG59XHJcblxyXG4vKipcclxuICogXHU1MjFCXHU1RUZBXHU0RThCXHU0RUY2XHU1MTY1XHU1M0UzXHUzMDAyXHJcbiAqIEBwYXJhbSBvcHRpb25zIFx1ODlDMSBJbmdyZXNzT3B0aW9uc1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTRFOEJcdTRFRjZcdTUxNjVcdTUzRTNcdUZGMDhvbkV2ZW50XHVGRjA5XHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gY3JlYXRlSW5ncmVzcyhvcHRpb25zOiBJbmdyZXNzT3B0aW9ucyk6IEluZ3Jlc3Mge1xyXG4gIGNvbnN0IHsgYWNjZXNzLCBmZWVkLCBkaXNwYXRjaCwgc2VsZlVpbiwgbG9nIH0gPSBvcHRpb25zXHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NTkwNFx1NzQwNlx1NEUwMFx1Njc2MSByZXF1ZXN0XHVGRjFBXHU1M0VBXHU4NDNEXHU3NkQ4XHVGRjBDXHU0RTBEXHU4OUU2XHU1M0QxXHU0RUZCXHU0RjU1XHU4MUVBXHU1MkE4XHU1MkE4XHU0RjVDXHUzMDAyXHJcbiAgICogQHBhcmFtIGV2IFx1NEU4Qlx1NEVGNlx1MzAwMlxyXG4gICAqIEBwYXJhbSBjaGF0SWQgXHU0RjFBXHU4QkREIGlkXHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gaGFuZGxlUmVxdWVzdChldjogT25lYm90RXZlbnQsIGNoYXRJZDogc3RyaW5nKTogdm9pZCB7XHJcbiAgICBjb25zdCByZWMgPSB0b0ZlZWRSZWNvcmQoZXYsIGNoYXRJZCwgbnVsbCwgeyBzZWxmVWluIH0pXHJcbiAgICByZWMudGV4dCA9IEpTT04uc3RyaW5naWZ5KGV2KVxyXG4gICAgcmVjLnNlZ3MgPSBbJ3JlcXVlc3QnXVxyXG4gICAgcmVjLm1pZCA9IHR5cGVvZiBldi5mbGFnID09PSAnc3RyaW5nJyAmJiBldi5mbGFnICE9PSAnJyA/IGV2LmZsYWcgOiByZWMubWlkXHJcbiAgICBmZWVkLmFwcGVuZChbcmVjXSlcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NTkwNFx1NzQwNiBub3RpY2VcdUZGMUFcdTUzRUFcdThCQTRcdTY0QTRcdTU2REVcdUZGMENcdTUxNzZcdTRGNTlcdTVGRkRcdTc1NjVcdTMwMDJcclxuICAgKiBAcGFyYW0gZXYgXHU0RThCXHU0RUY2XHUzMDAyXHJcbiAgICogQHBhcmFtIGNoYXRJZCBcdTRGMUFcdThCREQgaWRcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBoYW5kbGVOb3RpY2UoZXY6IE9uZWJvdEV2ZW50LCBjaGF0SWQ6IHN0cmluZyk6IHZvaWQge1xyXG4gICAgaWYgKGV2Lm5vdGljZV90eXBlICE9PSAnZ3JvdXBfcmVjYWxsJyAmJiBldi5ub3RpY2VfdHlwZSAhPT0gJ2ZyaWVuZF9yZWNhbGwnKSByZXR1cm5cclxuICAgIGNvbnN0IG1pZCA9IGV2Lm1lc3NhZ2VfaWQgPT09IHVuZGVmaW5lZCB8fCBldi5tZXNzYWdlX2lkID09PSBudWxsID8gJycgOiBTdHJpbmcoZXYubWVzc2FnZV9pZClcclxuICAgIGlmIChtaWQgPT09ICcnKSByZXR1cm5cclxuICAgIGZlZWQubWFya1JlY2FsbGVkKGNoYXRJZCwgbWlkKVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU0RThCXHU0RUY2XHU0RTNCXHU2RDQxXHU3QTBCXHVGRjFBXHU4OUUzXHU2NzkwXHU0RjFBXHU4QkREIFx1MjE5MiBcdTY3NDNcdTk2NTBcdTk1RjggXHUyMTkyIFx1Nzg2Q1x1OEZDN1x1NkVFNCBcdTIxOTIgXHU4NDNEXHU3NkQ4IFx1MjE5MiBcdTUyMDZcdTUzRDFcdTMwMDJcclxuICAgKiBAcGFyYW0gZXYgXHU0RThCXHU0RUY2XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gaGFuZGxlKGV2OiBPbmVib3RFdmVudCk6IHZvaWQge1xyXG4gICAgY29uc3QgY2hhdElkID0gY2hhdElkT2YoZXYpXHJcbiAgICBpZiAoY2hhdElkID09PSBudWxsKSByZXR1cm5cclxuICAgIGlmICghYWNjZXNzLmNhblJlYWQoY2hhdElkKSkgcmV0dXJuXHJcblxyXG4gICAgaWYgKGV2LnBvc3RfdHlwZSA9PT0gJ25vdGljZScpIHtcclxuICAgICAgaGFuZGxlTm90aWNlKGV2LCBjaGF0SWQpXHJcbiAgICAgIHJldHVyblxyXG4gICAgfVxyXG4gICAgaWYgKGV2LnBvc3RfdHlwZSA9PT0gJ3JlcXVlc3QnKSB7XHJcbiAgICAgIGhhbmRsZVJlcXVlc3QoZXYsIGNoYXRJZClcclxuICAgICAgcmV0dXJuXHJcbiAgICB9XHJcbiAgICBpZiAoZXYucG9zdF90eXBlICE9PSAnbWVzc2FnZScgJiYgZXYucG9zdF90eXBlICE9PSAnbWVzc2FnZV9zZW50JykgcmV0dXJuXHJcbiAgICBpZiAoaXNTZWxmKGV2LCBzZWxmVWluKSB8fCBpc0VtcHR5KGV2KSkgcmV0dXJuXHJcblxyXG4gICAgY29uc3QgcmVjID0gdG9GZWVkUmVjb3JkKGV2LCBjaGF0SWQsIG51bGwsIHsgc2VsZlVpbiB9KVxyXG4gICAgLy8gXHU1RTQyXHU3QjQ5XHU1NDdEXHU0RTJEXHVGRjA4XHU5MUNEXHU1OTBEXHU2Mjk1XHU5MDEyXHVGRjA5XHU0RTBEXHU1MThEXHU1MjA2XHU1M0QxXHVGRjBDXHU5MDdGXHU1MTREXHU0RTBCXHU2RTM4XHU2MjhBXHU1NDBDXHU0RTAwXHU2NzYxXHU1OTA0XHU3NDA2XHU0RTI0XHU2QjIxXHJcbiAgICBpZiAoZmVlZC5hcHBlbmQoW3JlY10pID4gMCkge1xyXG4gICAgICBsb2c/LmRlYnVnKGAke2NoYXRJZH0gWyR7cmVjLnNyY31dICR7cmVjLm5pY2t9KCR7cmVjLnVpZH0pOiAke3JlYy50ZXh0fWApXHJcbiAgICAgIGRpc3BhdGNoKHJlYylcclxuICAgIH1cclxuICB9XHJcblxyXG4gIHJldHVybiB7XHJcbiAgICBvbkV2ZW50KGV2OiBPbmVib3RFdmVudCk6IHZvaWQge1xyXG4gICAgICB0cnkge1xyXG4gICAgICAgIGhhbmRsZShldilcclxuICAgICAgfSBjYXRjaCAoZXJyb3IpIHtcclxuICAgICAgICBsb2c/Lndhcm4oYFx1NEU4Qlx1NEVGNlx1NTE2NVx1NTNFM1x1NTkwNFx1NzQwNlx1NTkzMVx1OEQyNVx1RkYxQSR7ZXJyb3IgaW5zdGFuY2VvZiBFcnJvciA/IGVycm9yLm1lc3NhZ2UgOiBTdHJpbmcoZXJyb3IpfWApXHJcbiAgICAgIH1cclxuICAgIH0sXHJcbiAgfVxyXG59XHJcbiIsICIvLyBMdW1hIFx1MDBCNyBcdTYxMUZcdTc3RTVcdTVDNDJcdThGRDBcdTg4NENcdTY1RjZcdTg4QzVcdTkxNERcdUZGMUFcdTYyOEFcdTY3NDNcdTk2NTAgLyBmZWVkIC8gXHU2RTM4XHU2ODA3IC8gXHU3RjNBXHU1M0UzIC8gXHU1NkRFXHU4ODY1IC8gXHU0RThCXHU0RUY2XHU1MTY1XHU1M0UzXHU0RTMyXHU2MjEwXHU0RTAwXHU0RTJBXHU1MzU1XHU0RjhCXHJcbi8vXHJcbi8vIFx1OEZEOVx1NjYyRlx1NkI2NVx1OUFBNCA3IFx1NzY4NFx1NjcwMFx1NUMwRlx1ODhDNVx1OTE0RFx1NUM0Mlx1RkYwOFx1NUI4Q1x1NjU3NFx1NUJCRlx1NEUzQlx1ODhDNVx1OTE0RFx1NTcyOFx1NTQwRVx1N0VFRFx1NkI2NVx1OUFBNFx1RkYwOVx1RkYxQVxyXG4vLyAgIC0gXHU4REVGXHU3NTMxXHU1QzQyXHU1M0VBXHU2MkZGXHU4RkQ5XHU0RTAwXHU0RTJBXHU1MUZBXHU1M0UzXHVGRjBDXHU0RTBEXHU1MTczXHU1RkMzXHU0RTBCXHU5NzYyXHU1NDA0IHN0b3JlIFx1NjAwRVx1NEU0OFx1NUVGQVx1RkYxQlxyXG4vLyAgIC0gZ3JhbnRSZWFkIFx1OEZENFx1NTZERSBjaGFuZ2VkOnRydWUgXHU2NUY2XHU3QUNCXHU1MjNCXHU2MjhBXHU0RjFBXHU4QkREXHU2MzkyXHU4RkRCXHU1NkRFXHU4ODY1XHU5NjFGXHU1MjE3XHVGRjA4XHU4RkQ5XHU0RTAwXHU2QjY1XHU1NzI4XHU4RkQ5XHU5MUNDXHU2M0E1XHVGRjA5XHVGRjFCXHJcbi8vICAgLSBcdTU2REVcdTg4NjVcdThGREJcdTVFQTZcdTY1MzZcdTYyMTBcdTRFMDBcdTRFRkRcdTUxODVcdTVCNThcdTVGRUJcdTcxNjdcdUZGMENcdTk3NjJcdTY3N0ZcdThGNkVcdThCRTIgL2JhY2tmaWxsIFx1NUMzMVx1ODBGRFx1NzcwQlx1NTIzMFx1MzAwQ1x1NkI2M1x1NTcyOFx1NTQwQ1x1NkI2NVx1RkYxQWRvbmUvdG90YWxcdTMwMERcdUZGMUJcclxuLy8gICAtIFx1NjMwOVx1NEYxQVx1OEJERFx1NkUwNVx1OTY2NFx1N0VERlx1NEUwMFx1OEQ3MFx1OEZEOVx1OTFDQ1x1RkYxQWZlZWQgXHU4ODRDICsgXHU2RTM4XHU2ODA3ICsgXHU3RjNBXHU1M0UzXHU0RTAwXHU4RDc3XHU1MjIwXHVGRjBDXHU1RTc2XHU1MTk5XHU0RTAwXHU2NzYxIGF1ZGl0IFx1NzU1OVx1NzVENVx1MzAwMlxyXG5cclxuaW1wb3J0IHR5cGUgeyBMb2dTaW5rIH0gZnJvbSAnLi4vY29yZS9sb2dnZXIuanMnXHJcbmltcG9ydCB7IHJlZGFjdCB9IGZyb20gJy4uL2NvcmUvcmVkYWN0LmpzJ1xyXG5pbXBvcnQgeyBkYXRhRGlyIGFzIGx1bWFEYXRhRGlyIH0gZnJvbSAnLi4vY29yZS9zdG9yZS5qcydcclxuaW1wb3J0IHsgY3JlYXRlQWNjZXNzU3RvcmUgfSBmcm9tICcuL2FjY2Vzcy5qcydcclxuaW1wb3J0IHR5cGUgeyBBY2Nlc3NTdG9yZSwgQ2hhdFBlcm1zIH0gZnJvbSAnLi9hY2Nlc3MuanMnXHJcbmltcG9ydCB0eXBlIHsgSGlzdG9yeU1zZyB9IGZyb20gJy4vaGlzdG9yeS5qcydcclxuaW1wb3J0IHsgY3JlYXRlQXVkaXQgfSBmcm9tICcuL2F1ZGl0LmpzJ1xyXG5pbXBvcnQgdHlwZSB7IEF1ZGl0U3RvcmUgfSBmcm9tICcuL2F1ZGl0LmpzJ1xyXG5pbXBvcnQgeyBjcmVhdGVCYWNrZmlsbFdvcmtlciB9IGZyb20gJy4vYmFja2ZpbGwuanMnXHJcbmltcG9ydCB0eXBlIHsgQmFja2ZpbGxQcm9ncmVzcywgQmFja2ZpbGxSZWFzb24sIEJhY2tmaWxsV29ya2VyIH0gZnJvbSAnLi9iYWNrZmlsbC5qcydcclxuaW1wb3J0IHsgb3BlbkN1cnNvcnMsIG9wZW5HYXBzIH0gZnJvbSAnLi9jdXJzb3JzLmpzJ1xyXG5pbXBvcnQgdHlwZSB7IEN1cnNvclN0b3JlLCBHYXBTdG9yZSB9IGZyb20gJy4vY3Vyc29ycy5qcydcclxuaW1wb3J0IHsgb3BlbkZlZWQgfSBmcm9tICcuL2ZlZWQuanMnXHJcbmltcG9ydCB0eXBlIHsgRmVlZCB9IGZyb20gJy4vZmVlZC5qcydcclxuaW1wb3J0IHsgY3JlYXRlSW5ncmVzcyB9IGZyb20gJy4vaW5ncmVzcy5qcydcclxuaW1wb3J0IHR5cGUgeyBJbmdyZXNzIH0gZnJvbSAnLi9pbmdyZXNzLmpzJ1xyXG5pbXBvcnQgdHlwZSB7IEZlZWRSZWNvcmQgfSBmcm9tICcuL3R5cGVzLmpzJ1xyXG5cclxuLyoqIFx1OTc2Mlx1Njc3Rlx1NEUwQVx1ODk4MVx1NzcwQlx1NzY4NFx1NTZERVx1ODg2NVx1OEZEQlx1NUVBNlx1NUZFQlx1NzE2N1x1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIEJhY2tmaWxsVmlldyB7XHJcbiAgLyoqIFx1NkI2M1x1NTcyOFx1NTZERVx1ODg2NVx1NzY4NFx1NEYxQVx1OEJERFx1NEUwRVx1OEZEQlx1NUVBNlx1RkYxQlx1N0E3QVx1OTVGMlx1NjVGNlx1NEUzQSBudWxsXHUzMDAyICovXHJcbiAgY3VycmVudDogeyBjaGF0SWQ6IHN0cmluZzsgZG9uZTogbnVtYmVyOyB0b3RhbDogbnVtYmVyIH0gfCBudWxsXHJcbiAgLyoqIFx1NURGMlx1NTE2NVx1OTYxRlx1NEY0Nlx1OEZEOFx1NkNBMVx1OEREMVx1NUI4Q1x1NzY4NFx1NEY1Q1x1NEUxQVx1NjU3MFx1RkYwOFx1NTQyQlx1NkI2M1x1NTcyOFx1OEREMVx1NzY4NFx1RkYwOVx1MzAwMiAqL1xyXG4gIHBlbmRpbmc6IG51bWJlclxyXG4gIC8qKiBcdTY3MDBcdThGRDFcdTRFMDBcdTZCMjFcdTU2REVcdTg4NjVcdTVCOENcdTYyMTBcdTc2ODRcdTRGMUFcdThCRERcdUZGMUJcdTRFMDBcdTZCMjFcdTkwRkRcdTZDQTFcdThERDFcdThGQzdcdTY1RjZcdTRFM0EgbnVsbFx1MzAwMiAqL1xyXG4gIGxhc3Q6IHsgY2hhdElkOiBzdHJpbmc7IGF0OiBudW1iZXIgfSB8IG51bGxcclxufVxyXG5cclxuLyoqIFx1NjUzOVx1Njc0M1x1OTY1MFx1NzY4NFx1N0VEM1x1Njc5Q1x1RkYwOFx1NzZGNFx1NjNBNVx1N0VEOVx1OTc2Mlx1Njc3Rlx1NjNBNVx1NTNFM1x1NUY1M1x1NTRDRFx1NUU5NFx1NEY1M1x1RkYwOVx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIEFjY2Vzc0NoYW5nZSB7XHJcbiAgLyoqIFx1NEYxQVx1OEJERCBpZFx1MzAwMiAqL1xyXG4gIGNoYXRJZDogc3RyaW5nXHJcbiAgLyoqIFx1NjUzOVx1NUI4Q1x1NEU0Qlx1NTQwRVx1NzY4NFx1OEJGQlx1Njc0M1x1OTY1MFx1MzAwMiAqL1xyXG4gIHJlYWQ6IGJvb2xlYW5cclxuICAvKiogXHU2NTM5XHU1QjhDXHU0RTRCXHU1NDBFXHU3Njg0XHU1MTk5XHU2NzQzXHU5NjUwXHUzMDAyICovXHJcbiAgd3JpdGU6IGJvb2xlYW5cclxuICAvKiogXHU2NzJDXHU2QjIxXHU2NjJGXHU1NDI2XHU3NzFGXHU3Njg0XHU2NTM5XHU0RTg2XHU2NzQzXHU5NjUwXHVGRjA4XHU5MUNEXHU1OTBEXHU2Mzg4XHU0RTg4XHU0RTNBIGZhbHNlXHVGRjA5XHUzMDAyICovXHJcbiAgY2hhbmdlZDogYm9vbGVhblxyXG4gIC8qKiBcdTY2MkZcdTU0MjZcdTU2RTBcdTZCNjRcdTU0MkZcdTUyQThcdTRFODZcdTUzODZcdTUzRjJcdTU2REVcdTg4NjVcdTMwMDIgKi9cclxuICBiYWNrZmlsbFN0YXJ0ZWQ6IGJvb2xlYW5cclxuICAvKiogXHU1QjhDXHU2NTc0XHU2NzQzXHU5NjUwXHU4QkIwXHU1RjU1XHVGRjA4XHU1NDJCXHU2Mzg4XHU0RTg4IC8gXHU2NEE0XHU5NTAwXHU2NUY2XHU1MjNCXHVGRjA5XHUzMDAyICovXHJcbiAgcGVybXM6IENoYXRQZXJtc1xyXG59XHJcblxyXG4vKiogXHU2MzA5XHU0RjFBXHU4QkREXHU2RTA1XHU5NjY0XHU3Njg0XHU3RUQzXHU2NzlDXHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgUmVtb3ZlUmVzdWx0IHtcclxuICAvKiogXHU0RjFBXHU4QkREIGlkXHUzMDAyICovXHJcbiAgY2hhdElkOiBzdHJpbmdcclxuICAvKiogXHU1MjIwXHU2Mzg5XHU3Njg0XHU2RDg4XHU2MDZGXHU2NzYxXHU2NTcwXHUzMDAyICovXHJcbiAgcmVtb3ZlZDogbnVtYmVyXHJcbiAgLyoqIFx1NkUzOFx1NjgwN1x1NjYyRlx1NTQyNlx1NEUwMFx1NUU3Nlx1NTIyMFx1OTY2NFx1MzAwMiAqL1xyXG4gIGN1cnNvcnM6IGJvb2xlYW5cclxuICAvKiogXHU1MjIwXHU2Mzg5XHU3Njg0XHU3RjNBXHU1M0UzXHU2NzYxXHU2NTcwXHUzMDAyICovXHJcbiAgZ2FwczogbnVtYmVyXHJcbn1cclxuXHJcbi8qKiBcdTUyMUJcdTVFRkFcdThGRDBcdTg4NENcdTY1RjZcdTk3MDBcdTg5ODFcdTc2ODRcdTRGOURcdThENTZcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBGZWVkUnVudGltZU9wdGlvbnMge1xyXG4gIC8qKiBcdTYzRDJcdTRFRjZcdTY1NzBcdTYzNkVcdTY4MzlcdTc2RUVcdTVGNTVcdUZGMUJcdTRFMERcdTRGMjBcdTc1Mjggc3RvcmUudHMgXHU3Njg0IGRhdGFEaXIoKVx1RkYwOFx1NTNENyBMVU1BX0RBVEFfRElSIFx1NUY3MVx1NTRDRFx1RkYwOVx1MzAwMiAqL1xyXG4gIGRhdGFEaXI/OiBzdHJpbmdcclxuICAvKiogXHU0RTNCXHU0RUJBIFFRIFx1NTNGN1x1RkYxQVx1NEUzQlx1NEVCQVx1NzlDMVx1ODA0QVx1NjA1Mlx1OEJGQlx1NTE5OVx1MzAwMVx1NEUwRFx1ODQzRCBhY2Nlc3MuanNvblx1MzAwMlxyXG4gICAqICBcdTRGMjBcdTUxRkRcdTY1NzBcdTY1RjZcdTZCQ0ZcdTZCMjFcdTczQjBcdTUzRDZcdUZGMDhcdTk3NjJcdTY3N0ZcdTY1MzlcdTUzRjdcdTU0MEVcdTdBQ0JcdTUzNzNcdTc1MUZcdTY1NDhcdUZGMDlcdTMwMDIgKi9cclxuICBvd25lclVpbjogc3RyaW5nIHwgKCgpID0+IHN0cmluZylcclxuICAvKiogXHU2NzNBXHU1NjY4XHU0RUJBIFFRIFx1NTNGN1x1RkYxQVx1Nzg2Q1x1OEZDN1x1NkVFNFx1ODFFQVx1NTNEMVx1NkQ4OFx1NjA2Rlx1MzAwMVx1NTIyNFx1NUI5QSBhdEJvdFx1MzAwMiAqL1xyXG4gIHNlbGZVaW46IHN0cmluZ1xyXG4gIC8qKiBcdTUzRDZcdTVGNTNcdTUyNERcdTY1RjZcdTUyM0JcdUZGMENcdTlFRDhcdThCQTQgRGF0ZS5ub3dcdUZGMUJcdTZENEJcdThCRDVcdTZDRThcdTUxNjVcdTUwNDdcdTY1RjZcdTk0OUZcdTMwMDIgKi9cclxuICBub3c/OiAoKSA9PiBudW1iZXJcclxuICAvKiogXHU2NUU1XHU1RkQ3XHU1MUZBXHU1M0UzXHUzMDAyICovXHJcbiAgbG9nPzogTG9nU2lua1xyXG4gIC8qKiBcdTYyQzlcdTRFMDBcdTk4NzVcdTUzODZcdTUzRjJcdUZGMUJcdThGREVcdTYzQTVcdTVDNDJcdTYzQTVcdTU5N0RcdTU0MEVcdTc1MzFcdTg4QzVcdTkxNERcdTVDNDJcdTZDRThcdTUxNjVcdUZGMENcdTRFMERcdTRGMjBcdTY1RjZcdTU2REVcdTg4NjVcdTUzRUFcdThCQjBcdTY1RTVcdTVGRDdcdTMwMDIgKi9cclxuICBmZXRjaD86IChjaGF0SWQ6IHN0cmluZywgcGFnZTogeyBzZXE/OiBudW1iZXI7IGNvdW50OiBudW1iZXIgfSkgPT4gUHJvbWlzZTxIaXN0b3J5TXNnW10+XHJcbiAgLyoqIFx1NkJDRlx1NzlDRFx1NTZERVx1ODg2NVx1NTM5Rlx1NTZFMFx1NzY4NFx1NkIyMVx1NjU3MFx1NEUwQVx1OTY1MFx1RkYwQ1x1OUVEOFx1OEJBNCA1MDAgLyAyMDAgLyA1MFx1MzAwMiAqL1xyXG4gIGxpbWl0cz86IFJlY29yZDxCYWNrZmlsbFJlYXNvbiwgbnVtYmVyPlxyXG4gIC8qKiBcdTUzNTVcdTk4NzVcdTY3NjFcdTY1NzBcdUZGMENcdTlFRDhcdThCQTQgNTBcdTMwMDIgKi9cclxuICBwYWdlU2l6ZT86IG51bWJlclxyXG4gIC8qKiBcdTc2RjhcdTkwQkJcdTRFMjRcdTZCMjFcdThCRjdcdTZDNDJcdTRFNEJcdTk1RjRcdTc2ODRcdTdCNDlcdTVGODVcdUZGMENcdTlFRDhcdThCQTQgNTAwbXNcdTMwMDIgKi9cclxuICByZXF1ZXN0SW50ZXJ2YWxNcz86IG51bWJlclxyXG4gIC8qKiBcdTdCNDlcdTVGODVcdTVCOUVcdTczQjBcdUZGMUJcdTZENEJcdThCRDVcdTZDRThcdTUxNjVcdTMwMENcdTUzRUFcdTYzQThcdThGREJcdTUwNDdcdTY1RjZcdTk0OUZcdTMwMERcdTc2ODRcdTcyNDhcdTY3MkNcdTMwMDIgKi9cclxuICBzbGVlcD86IChtczogbnVtYmVyKSA9PiBQcm9taXNlPHZvaWQ+XHJcbiAgLyoqIFx1ODQzRFx1NzZEOFx1NTQwRVx1NzY4NFx1NTIwNlx1NTNEMVx1NTFGQVx1NTNFM1x1RkYwOFNpZ25hbCAvIFx1NEYxQVx1OEJERFx1OERFRlx1NzUzMVx1NzY4NFx1NjMwMlx1NzBCOVx1RkYwOVx1RkYxQlx1OUVEOFx1OEJBNFx1NEVDMFx1NEU0OFx1OTBGRFx1NEUwRFx1NTA1QVx1MzAwMiAqL1xyXG4gIGRpc3BhdGNoPzogKHJlYzogRmVlZFJlY29yZCkgPT4gdm9pZFxyXG59XHJcblxyXG4vKiogXHU4RkQwXHU4ODRDXHU2NUY2XHU1MUZBXHU1M0UzXHVGRjFBXHU4REVGXHU3NTMxXHU0RTBFXHU5NzYyXHU2NzdGXHU1M0VBXHU4QkE0XHU4RkQ5XHU0RTAwXHU1QzQyXHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgRmVlZFJ1bnRpbWUge1xyXG4gIC8qKiBcdTY3NDNcdTk2NTBcdTcwRURcdTg4NjhcdTMwMDIgKi9cclxuICBhY2Nlc3M6IEFjY2Vzc1N0b3JlXHJcbiAgLyoqIFx1NkQ4OFx1NjA2Rlx1NUI1OFx1NTBBOFx1MzAwMiAqL1xyXG4gIGZlZWQ6IEZlZWRcclxuICAvKiogXHU2RTM4XHU2ODA3XHUzMDAyICovXHJcbiAgY3Vyc29yczogQ3Vyc29yU3RvcmVcclxuICAvKiogXHU3RjNBXHU1M0UzXHUzMDAyICovXHJcbiAgZ2FwczogR2FwU3RvcmVcclxuICAvKiogXHU2NTRGXHU2MTFGXHU1MkE4XHU0RjVDXHU3NTU5XHU3NUQ1XHUzMDAyICovXHJcbiAgYXVkaXQ6IEF1ZGl0U3RvcmVcclxuICAvKiogXHU1NkRFXHU4ODY1XHU5NjFGXHU1MjE3XHUzMDAyICovXHJcbiAgYmFja2ZpbGw6IEJhY2tmaWxsV29ya2VyXHJcbiAgLyoqIFx1NEU4Qlx1NEVGNlx1NTE2NVx1NTNFM1x1RkYwOFx1OEZERVx1NjNBNVx1NUM0Mlx1NjNBNVx1NEUwQVx1NTQwRVx1NzUzMVx1NUI4M1x1NTU4Mlx1NEU4Qlx1NEVGNlx1RkYwOVx1MzAwMiAqL1xyXG4gIGluZ3Jlc3M6IEluZ3Jlc3NcclxuICAvKiogXHU2MzkyXHU0RTAwXHU2QjIxIHJlc3RhcnQgXHU1NkRFXHU4ODY1XHVGRjA4XHU0RTNCXHU0RUJBXHU3OUMxXHU4MDRBICsgXHU1REYyXHU2Mzg4XHU2NzQzXHU0RjFBXHU4QkREXHVGRjA5XHVGRjBDXHU4ODY1XHU0RTBBIERTSCBcdTUxNzNcdTk1RURcdTY3MUZcdTk1RjRcdTc2ODRcdTZEODhcdTYwNkZcdUZGMUJcdTUzRUZcdTkxQ0RcdTU5MERcdThDMDNcdTc1MjhcdUZGMENcdTVFNDJcdTdCNDlcdTk3NjAgZmVlZCBcdTRFMEVcdTZFMzhcdTY4MDdcdTMwMDIgKi9cclxuICBzdGFydCgpOiB2b2lkXHJcbiAgLyoqIFx1NUI5RVx1NjVGNlx1OEZERVx1NjNBNVx1NjVBRFx1N0VCRlx1NTQwRVx1OTFDRFx1NjVCMFx1OEZERVx1NEUwQVx1RkYwOGZyb21cdTIxOTJ0byBcdTdBOTdcdTUzRTNcdTZDQTFcdTU3MjhcdTY1MzZcdUZGMDlcdUZGMUFcdTdFRDlcdTYzODhcdTY3NDNcdTRGMUFcdThCRERcdThCQjBcdTdGM0FcdTUzRTNcdTVFNzZcdTYzOTIgcmVjb25uZWN0IFx1NTZERVx1ODg2NVx1MzAwMiAqL1xyXG4gIG5vdGVEaXNjb25uZWN0KGZyb206IG51bWJlciwgdG86IG51bWJlcik6IHZvaWRcclxuICAvKiogXHU2NTM5XHU4QkZCIC8gXHU1MTk5XHU2NzQzXHU5NjUwXHVGRjFCXHU2Mzg4XHU0RTg4XHU4QkZCXHU2NzQzXHU5NjUwXHU0RTE0XHU3NzFGXHU3Njg0XHU1M0Q4XHU2NkY0XHU2NUY2XHU4MUVBXHU1MkE4XHU2MzkyXHU1NkRFXHU4ODY1XHUzMDAyICovXHJcbiAgc2V0QWNjZXNzKGNoYXRJZDogc3RyaW5nLCBwYXRjaDogeyByZWFkPzogYm9vbGVhbjsgd3JpdGU/OiBib29sZWFuIH0pOiBBY2Nlc3NDaGFuZ2VcclxuICAvKiogXHU1M0Q2XHU1NkRFXHU4ODY1XHU4RkRCXHU1RUE2XHU1RkVCXHU3MTY3XHVGRjA4XHU5NzYyXHU2NzdGXHU4RjZFXHU4QkUyXHVGRjA5XHUzMDAyICovXHJcbiAgYmFja2ZpbGxTdGF0ZSgpOiBCYWNrZmlsbFZpZXdcclxuICAvKiogXHU2MzA5XHU0RjFBXHU4QkREXHU2RTA1XHU5NjY0XHU2RDg4XHU2MDZGXHUzMDAxXHU2RTM4XHU2ODA3XHUzMDAxXHU3RjNBXHU1M0UzXHU1RTc2XHU3NTU5XHU3NUQ1XHUzMDAyICovXHJcbiAgcmVtb3ZlQ2hhdChjaGF0SWQ6IHN0cmluZywgdmlhPzogc3RyaW5nKTogUHJvbWlzZTxSZW1vdmVSZXN1bHQ+XHJcbiAgLyoqIFx1N0I0OVx1NTZERVx1ODg2NVx1OTYxRlx1NTIxN1x1OEREMVx1NUI4Q1x1RkYwOFx1NkQ0Qlx1OEJENVx1NEUwRVx1NTM3OFx1OEY3RFx1NjVGNlx1NzUyOFx1RkYwOVx1MzAwMiAqL1xyXG4gIGlkbGUoKTogUHJvbWlzZTx2b2lkPlxyXG4gIC8qKiBcdTVGM0FcdTUyMzYgZmx1c2ggXHU1RTc2XHU1MDVDXHU1QjlBXHU2NUY2XHU1NjY4XHVGRjA4XHU2MzAyXHU1QkJGXHU0RTNCXHU3NTFGXHU1NDdEXHU1NDY4XHU2NzFGXHVGRjA5XHUzMDAyICovXHJcbiAgY2xvc2UoKTogUHJvbWlzZTx2b2lkPlxyXG59XHJcblxyXG4vKiogXHU1NkRFXHU4ODY1XHU0RTBBXHU5NjUwXHU5RUQ4XHU4QkE0XHU1MDNDXHVGRjFBXHU5OTk2XHU2QjIxXHU2Mzg4XHU0RTg4IC8gXHU1RjAwXHU2NzNBXHU4ODY1XHU5RjUwIC8gXHU5MUNEXHU4RkRFXHU4ODY1XHU5RjUwXHUzMDAyICovXHJcbmNvbnN0IERFRkFVTFRfTElNSVRTOiBSZWNvcmQ8QmFja2ZpbGxSZWFzb24sIG51bWJlcj4gPSB7IGdyYW50OiA1MDAsIHJlc3RhcnQ6IDIwMCwgcmVjb25uZWN0OiA1MCB9XHJcblxyXG4vKipcclxuICogXHU2Nzg0XHU5MDIwXHU4RkQwXHU4ODRDXHU2NUY2XHVGRjFBXHU2MjQwXHU2NzA5IHN0b3JlIFx1NTE3MVx1NzUyOFx1NEUwMFx1NEUyQVx1NjU3MFx1NjM2RVx1NzZFRVx1NUY1NVx1NEUwRVx1NjVGNlx1OTQ5Rlx1MzAwMlxyXG4gKiBAcGFyYW0gb3B0aW9ucyBcdTg5QzEgRmVlZFJ1bnRpbWVPcHRpb25zXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1OEZEMFx1ODg0Q1x1NjVGNlx1NTFGQVx1NTNFM1x1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIGNyZWF0ZUZlZWRSdW50aW1lKG9wdGlvbnM6IEZlZWRSdW50aW1lT3B0aW9ucyk6IEZlZWRSdW50aW1lIHtcclxuICBjb25zdCBub3cgPSBvcHRpb25zLm5vdyA/PyBEYXRlLm5vd1xyXG4gIGNvbnN0IGxvZyA9IG9wdGlvbnMubG9nXHJcbiAgY29uc3QgZGlyID0gb3B0aW9ucy5kYXRhRGlyID8/IGx1bWFEYXRhRGlyKClcclxuXHJcbiAgY29uc3QgYWNjZXNzID0gY3JlYXRlQWNjZXNzU3RvcmUoeyBkYXRhRGlyOiBkaXIsIG93bmVyVWluOiBvcHRpb25zLm93bmVyVWluLCBub3csIGxvZyB9KVxyXG4gIGNvbnN0IGZlZWQgPSBvcGVuRmVlZCh7IGRhdGFEaXI6IGRpciwgbm93LCBsb2cgfSlcclxuICBjb25zdCBjdXJzb3JzID0gb3BlbkN1cnNvcnMoeyBkYXRhRGlyOiBkaXIsIGxvZyB9KVxyXG4gIGNvbnN0IGdhcHMgPSBvcGVuR2Fwcyh7IGRhdGFEaXI6IGRpciwgbG9nIH0pXHJcbiAgY29uc3QgYXVkaXQgPSBjcmVhdGVBdWRpdCh7IGRhdGFEaXI6IGRpciwgbm93LCBsb2cgfSlcclxuXHJcbiAgLyoqIFx1NkI2M1x1NTcyOFx1OEREMVx1NzY4NFx1NEYxQVx1OEJERFx1OEZEQlx1NUVBNlx1RkYxQlx1N0E3QVx1OTVGMlx1NjVGNlx1NEUzQSBudWxsXHUzMDAyICovXHJcbiAgbGV0IGN1cnJlbnQ6IHsgY2hhdElkOiBzdHJpbmc7IGRvbmU6IG51bWJlcjsgdG90YWw6IG51bWJlciB9IHwgbnVsbCA9IG51bGxcclxuICAvKiogXHU1REYyXHU1MTY1XHU5NjFGXHU0RjQ2XHU4RkQ4XHU2Q0ExXHU4REQxXHU1QjhDXHU3Njg0XHU0RjVDXHU0RTFBXHU2NTcwXHUzMDAyICovXHJcbiAgbGV0IHBlbmRpbmcgPSAwXHJcbiAgLyoqIFx1NjcwMFx1OEZEMVx1NEUwMFx1NkIyMVx1NTZERVx1ODg2NVx1NUI4Q1x1NjIxMFx1NzY4NFx1NEYxQVx1OEJERFx1MzAwMiAqL1xyXG4gIGxldCBsYXN0OiB7IGNoYXRJZDogc3RyaW5nOyBhdDogbnVtYmVyIH0gfCBudWxsID0gbnVsbFxyXG5cclxuICBjb25zdCBiYWNrZmlsbCA9IGNyZWF0ZUJhY2tmaWxsV29ya2VyKHtcclxuICAgIGZlZWQsXHJcbiAgICBjdXJzb3JzLFxyXG4gICAgZ2FwcyxcclxuICAgIGZldGNoOlxyXG4gICAgICBvcHRpb25zLmZldGNoID8/XHJcbiAgICAgIChhc3luYyAoKSA9PiB7XHJcbiAgICAgICAgdGhyb3cgbmV3IEVycm9yKCdPbmVCb3QgXHU3RjUxXHU1MTczXHU4RkQ4XHU2Q0ExXHU2M0E1XHU1MTY1XHVGRjBDXHU1NkRFXHU4ODY1XHU2NjgyXHU0RTBEXHU1M0VGXHU3NTI4JylcclxuICAgICAgfSksXHJcbiAgICBsaW1pdHM6IG9wdGlvbnMubGltaXRzID8/IERFRkFVTFRfTElNSVRTLFxyXG4gICAgcGFnZVNpemU6IG9wdGlvbnMucGFnZVNpemUsXHJcbiAgICByZXF1ZXN0SW50ZXJ2YWxNczogb3B0aW9ucy5yZXF1ZXN0SW50ZXJ2YWxNcyxcclxuICAgIHNsZWVwOiBvcHRpb25zLnNsZWVwLFxyXG4gICAgbm93LFxyXG4gICAgc2VsZlVpbjogb3B0aW9ucy5zZWxmVWluLFxyXG4gICAgbG9nLFxyXG4gIH0pXHJcblxyXG4gIGJhY2tmaWxsLm9uUHJvZ3Jlc3MoKHByb2dyZXNzOiBCYWNrZmlsbFByb2dyZXNzKTogdm9pZCA9PiB7XHJcbiAgICBjdXJyZW50ID0geyBjaGF0SWQ6IHByb2dyZXNzLmNoYXRJZCwgZG9uZTogcHJvZ3Jlc3MuZG9uZSwgdG90YWw6IHByb2dyZXNzLnRvdGFsIH1cclxuICB9KVxyXG4gIGJhY2tmaWxsLm9uRG9uZSgoZG9uZSk6IHZvaWQgPT4ge1xyXG4gICAgcGVuZGluZyA9IE1hdGgubWF4KDAsIHBlbmRpbmcgLSAxKVxyXG4gICAgaWYgKGN1cnJlbnQ/LmNoYXRJZCA9PT0gZG9uZS5jaGF0SWQpIGN1cnJlbnQgPSBudWxsXHJcbiAgICBsYXN0ID0geyBjaGF0SWQ6IGRvbmUuY2hhdElkLCBhdDogbm93KCkgfVxyXG4gIH0pXHJcblxyXG4gIGNvbnN0IGluZ3Jlc3MgPSBjcmVhdGVJbmdyZXNzKHtcclxuICAgIGFjY2VzcyxcclxuICAgIGZlZWQsXHJcbiAgICBkaXNwYXRjaDogb3B0aW9ucy5kaXNwYXRjaCA/PyAoKCkgPT4ge30pLFxyXG4gICAgc2VsZlVpbjogb3B0aW9ucy5zZWxmVWluLFxyXG4gICAgbG9nLFxyXG4gIH0pXHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NjI4QVx1NEYxQVx1OEJERFx1NjM5Mlx1OEZEQlx1NTZERVx1ODg2NVx1OTYxRlx1NTIxN1x1RkYwQ1x1NUU3Nlx1OEJCMFx1OEQyNlx1N0I0OVx1NUI4M1x1N0VEM1x1Njc1Rlx1MzAwMlxyXG4gICAqIEBwYXJhbSBjaGF0SWQgXHU0RjFBXHU4QkREIGlkXHUzMDAyXHJcbiAgICogQHBhcmFtIHJlYXNvbiBcdTU2REVcdTg4NjVcdTUzOUZcdTU2RTBcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBlbnF1ZXVlQmFja2ZpbGwoY2hhdElkOiBzdHJpbmcsIHJlYXNvbjogQmFja2ZpbGxSZWFzb24pOiB2b2lkIHtcclxuICAgIHBlbmRpbmcgKz0gMVxyXG4gICAgYmFja2ZpbGwuZW5xdWV1ZSh7IGNoYXRJZCwgcmVhc29uIH0pXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTUzRDZcdTY3RDBcdTRGMUFcdThCRERcdTc2ODRcdTVCOENcdTY1NzRcdTY3NDNcdTk2NTBcdUZGMUJcdTZDQTFcdTY3MDlcdThCQjBcdTVGNTVcdTY1RjZcdTYzMDlcdTlFRDhcdThCQTRcdTUwM0MgKyBcdTVGNTNcdTRFMEJcdTVGMDBcdTUxNzNcdTYyRkNcdTRFMDBcdTY4M0NcdTMwMDJcclxuICAgKiBAcGFyYW0gY2hhdElkIFx1NEYxQVx1OEJERCBpZFx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1Njc0M1x1OTY1MFx1OEJCMFx1NUY1NVx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIHBlcm1zT2YoY2hhdElkOiBzdHJpbmcpOiBDaGF0UGVybXMge1xyXG4gICAgY29uc3QgZm91bmQgPSBhY2Nlc3MubGlzdCgpLmZpbmQoKGl0ZW0pID0+IGl0ZW0uY2hhdElkID09PSBjaGF0SWQpXHJcbiAgICBpZiAoZm91bmQpIHtcclxuICAgICAgcmV0dXJuIHtcclxuICAgICAgICByZWFkOiBmb3VuZC5yZWFkLFxyXG4gICAgICAgIHdyaXRlOiBmb3VuZC53cml0ZSxcclxuICAgICAgICByZWFkR3JhbnRlZEF0OiBmb3VuZC5yZWFkR3JhbnRlZEF0LFxyXG4gICAgICAgIHdyaXRlR3JhbnRlZEF0OiBmb3VuZC53cml0ZUdyYW50ZWRBdCxcclxuICAgICAgICByZXZva2VkUmVhZEF0OiBmb3VuZC5yZXZva2VkUmVhZEF0LFxyXG4gICAgICAgIHJldm9rZWRXcml0ZUF0OiBmb3VuZC5yZXZva2VkV3JpdGVBdCxcclxuICAgICAgfVxyXG4gICAgfVxyXG4gICAgcmV0dXJuIHtcclxuICAgICAgcmVhZDogYWNjZXNzLmNhblJlYWQoY2hhdElkKSxcclxuICAgICAgd3JpdGU6IGFjY2Vzcy5jYW5Xcml0ZShjaGF0SWQpLFxyXG4gICAgICByZWFkR3JhbnRlZEF0OiBudWxsLFxyXG4gICAgICB3cml0ZUdyYW50ZWRBdDogbnVsbCxcclxuICAgICAgcmV2b2tlZFJlYWRBdDogbnVsbCxcclxuICAgICAgcmV2b2tlZFdyaXRlQXQ6IG51bGwsXHJcbiAgICB9XHJcbiAgfVxyXG5cclxuICByZXR1cm4ge1xyXG4gICAgYWNjZXNzLFxyXG4gICAgZmVlZCxcclxuICAgIGN1cnNvcnMsXHJcbiAgICBnYXBzLFxyXG4gICAgYXVkaXQsXHJcbiAgICBiYWNrZmlsbCxcclxuICAgIGluZ3Jlc3MsXHJcblxyXG4gICAgc3RhcnQoKTogdm9pZCB7XHJcbiAgICAgIC8vIFx1NEUzQlx1NEVCQVx1NzlDMVx1ODA0QVx1NEUwRFx1NTcyOCBhY2Nlc3MubGlzdCgpIFx1OTFDQ1x1RkYwOFx1NjA1Mlx1OEJGQlx1NTE5OVx1MzAwMVx1NEUwRFx1ODQzRFx1NzZEOFx1RkYwOVx1RkYwQ1x1ODk4MVx1NTM1NVx1NzJFQ1x1NTJBMFx1OEZEQlx1Njc2NVxyXG4gICAgICBjb25zdCBjaGF0cyA9IG5ldyBTZXQ8c3RyaW5nPigpXHJcbiAgICAgIGNvbnN0IG93bmVyID0gYWNjZXNzLm93bmVyQ2hhdElkKClcclxuICAgICAgaWYgKG93bmVyICE9PSAnJykgY2hhdHMuYWRkKG93bmVyKVxyXG4gICAgICBmb3IgKGNvbnN0IGl0ZW0gb2YgYWNjZXNzLmxpc3QoKSkgaWYgKGl0ZW0ucmVhZCkgY2hhdHMuYWRkKGl0ZW0uY2hhdElkKVxyXG4gICAgICBmb3IgKGNvbnN0IGNoYXRJZCBvZiBjaGF0cykgZW5xdWV1ZUJhY2tmaWxsKGNoYXRJZCwgJ3Jlc3RhcnQnKVxyXG4gICAgICBpZiAoY2hhdHMuc2l6ZSA+IDApIGxvZz8uaW5mbyhgXHU1NDJGXHU1MkE4XHU1NkRFXHU4ODY1XHVGRjFBJHtjaGF0cy5zaXplfSBcdTRFMkFcdTRGMUFcdThCRERcdUZGMDhcdTU0MkJcdTRFM0JcdTRFQkFcdTc5QzFcdTgwNEFcdUZGMDlgKVxyXG4gICAgfSxcclxuXHJcbiAgICBub3RlRGlzY29ubmVjdChmcm9tOiBudW1iZXIsIHRvOiBudW1iZXIpOiB2b2lkIHtcclxuICAgICAgLy8gXHU1M0VBXHU2NzA5XHU2Mzg4XHU2NzQzXHU0RjFBXHU4QkREXHU2MjREXHU1M0VGXHU4MEZEXHU0RTIyXHU1QjlFXHU2NUY2XHU2RDg4XHU2MDZGXHVGRjBDXHU3RjNBXHU1M0UzXHU0RTVGXHU1QzMxXHU1M0VBXHU0RTNBXHU1QjgzXHU0RUVDXHU4QkIwXHJcbiAgICAgIGNvbnN0IGNoYXRzID0gbmV3IFNldDxzdHJpbmc+KClcclxuICAgICAgY29uc3Qgb3duZXIgPSBhY2Nlc3Mub3duZXJDaGF0SWQoKVxyXG4gICAgICBpZiAob3duZXIgIT09ICcnKSBjaGF0cy5hZGQob3duZXIpXHJcbiAgICAgIGZvciAoY29uc3QgaXRlbSBvZiBhY2Nlc3MubGlzdCgpKSBpZiAoaXRlbS5yZWFkKSBjaGF0cy5hZGQoaXRlbS5jaGF0SWQpXHJcbiAgICAgIGlmIChjaGF0cy5zaXplID09PSAwKSByZXR1cm5cclxuICAgICAgZm9yIChjb25zdCBjaGF0SWQgb2YgY2hhdHMpIHtcclxuICAgICAgICAvLyBcdTUxNDhcdThCQjBcdTdGM0FcdTUzRTNcdTUxOERcdTYzOTJcdTU2REVcdTg4NjVcdUZGMUFcdTU2REVcdTg4NjVcdTg4NjVcdTVGOTdcdTRFMEFcdTc2ODRcdTkwRThcdTUyMDZcdTRGMUFcdTg4QUJcdTVFNDJcdTdCNDlcdTdEMjJcdTVGMTVcdTYzMjFcdTRGNEZcdTkxQ0RcdTU5MERcdTUxNjVcdTVFOTNcdUZGMENcdTg4NjVcdTRFMERcdTRFMEFcdTc2ODRcdTc1NTlcdTc3NDBcdTdGM0FcdTUzRTNcdTUzRUZcdTg5RTNcdTkxQ0FcclxuICAgICAgICBnYXBzLnJlY29yZCh7IGNoYXRJZCwgYXQ6IHRvLCByZWFzb246ICdcdThGREVcdTYzQTVcdTRFMkRcdTY1QUQnLCBmcm9tQXQ6IGZyb20sIHRvQXQ6IHRvLCBiZjogJ3JlY29ubmVjdCcgfSlcclxuICAgICAgICBlbnF1ZXVlQmFja2ZpbGwoY2hhdElkLCAncmVjb25uZWN0JylcclxuICAgICAgfVxyXG4gICAgICBsb2c/LmluZm8oXHJcbiAgICAgICAgcmVkYWN0KGBcdTVCOUVcdTY1RjZcdThGREVcdTYzQTVcdTY1QURcdTdFQkYgJHtNYXRoLnJvdW5kKCh0byAtIGZyb20pIC8gMTAwMCl9IFx1NzlEMlx1NTQwRVx1NjA2Mlx1NTkwRFx1RkYxQSR7Y2hhdHMuc2l6ZX0gXHU0RTJBXHU0RjFBXHU4QkREXHU4QkIwXHU3RjNBXHU1M0UzXHU1RTc2XHU2MzkyXHU5MUNEXHU4RkRFXHU1NkRFXHU4ODY1YCksXHJcbiAgICAgIClcclxuICAgIH0sXHJcblxyXG4gICAgc2V0QWNjZXNzKGNoYXRJZDogc3RyaW5nLCBwYXRjaDogeyByZWFkPzogYm9vbGVhbjsgd3JpdGU/OiBib29sZWFuIH0pOiBBY2Nlc3NDaGFuZ2Uge1xyXG4gICAgICBsZXQgY2hhbmdlZCA9IGZhbHNlXHJcbiAgICAgIGxldCBiYWNrZmlsbFN0YXJ0ZWQgPSBmYWxzZVxyXG4gICAgICBpZiAocGF0Y2gucmVhZCA9PT0gdHJ1ZSkge1xyXG4gICAgICAgIGNvbnN0IHJlc3VsdCA9IGFjY2Vzcy5ncmFudFJlYWQoY2hhdElkKVxyXG4gICAgICAgIGNoYW5nZWQgPSBjaGFuZ2VkIHx8IHJlc3VsdC5jaGFuZ2VkXHJcbiAgICAgICAgaWYgKHJlc3VsdC5jaGFuZ2VkKSB7XHJcbiAgICAgICAgICBlbnF1ZXVlQmFja2ZpbGwoY2hhdElkLCAnZ3JhbnQnKVxyXG4gICAgICAgICAgYmFja2ZpbGxTdGFydGVkID0gdHJ1ZVxyXG4gICAgICAgIH1cclxuICAgICAgfSBlbHNlIGlmIChwYXRjaC5yZWFkID09PSBmYWxzZSkge1xyXG4gICAgICAgIGNoYW5nZWQgPSBhY2Nlc3MucmV2b2tlUmVhZChjaGF0SWQpLmNoYW5nZWQgfHwgY2hhbmdlZFxyXG4gICAgICB9XHJcbiAgICAgIGlmIChwYXRjaC53cml0ZSA9PT0gdHJ1ZSkgY2hhbmdlZCA9IGFjY2Vzcy5ncmFudFdyaXRlKGNoYXRJZCkuY2hhbmdlZCB8fCBjaGFuZ2VkXHJcbiAgICAgIGVsc2UgaWYgKHBhdGNoLndyaXRlID09PSBmYWxzZSkgY2hhbmdlZCA9IGFjY2Vzcy5yZXZva2VXcml0ZShjaGF0SWQpLmNoYW5nZWQgfHwgY2hhbmdlZFxyXG5cclxuICAgICAgY29uc3QgcGVybXMgPSBwZXJtc09mKGNoYXRJZClcclxuICAgICAgLy8gXHU0RjFBXHU4QkREIGlkIFx1NEUwRFx1NjYyRlx1NjU0Rlx1NjExRlx1NTAzQ1x1RkYwQ1x1NEY0Nlx1NEVDRFx1N0VERlx1NEUwMFx1OEZDNyByZWRhY3RcdUZGMENcdTkwN0ZcdTUxNERcdTVDMDZcdTY3NjVcdTY1RTVcdTVGRDdcdTkxQ0NcdTZERjdcdThGREJcdTUyMkJcdTc2ODRcdTVCNTdcdTZCQjVcclxuICAgICAgbG9nPy5pbmZvKFxyXG4gICAgICAgIHJlZGFjdChcclxuICAgICAgICAgIGBcdTRGMUFcdThCRERcdTY3NDNcdTk2NTAgJHtjaGF0SWR9XHVGRjFBXHU4QkZCPSR7cGVybXMucmVhZCA/ICdcdTVGMDAnIDogJ1x1NTE3Myd9IFx1NTE5OT0ke3Blcm1zLndyaXRlID8gJ1x1NUYwMCcgOiAnXHU1MTczJ30ke2NoYW5nZWQgPyAnXHVGRjA4XHU1REYyXHU1M0Q4XHU2NkY0XHVGRjA5JyA6ICdcdUZGMDhcdTY1RTBcdTUzRDhcdTUzMTZcdUZGMDknfWAsXHJcbiAgICAgICAgKSxcclxuICAgICAgKVxyXG4gICAgICByZXR1cm4geyBjaGF0SWQsIHJlYWQ6IHBlcm1zLnJlYWQsIHdyaXRlOiBwZXJtcy53cml0ZSwgY2hhbmdlZCwgYmFja2ZpbGxTdGFydGVkLCBwZXJtcyB9XHJcbiAgICB9LFxyXG5cclxuICAgIGJhY2tmaWxsU3RhdGUoKTogQmFja2ZpbGxWaWV3IHtcclxuICAgICAgcmV0dXJuIHsgY3VycmVudCwgcGVuZGluZywgbGFzdCB9XHJcbiAgICB9LFxyXG5cclxuICAgIGFzeW5jIHJlbW92ZUNoYXQoY2hhdElkOiBzdHJpbmcsIHZpYSA9ICdhcGknKTogUHJvbWlzZTxSZW1vdmVSZXN1bHQ+IHtcclxuICAgICAgY29uc3QgcmVtb3ZlZCA9IGF3YWl0IGZlZWQucmVtb3ZlQ2hhdChjaGF0SWQpXHJcbiAgICAgIGNvbnN0IGN1cnNvcnNSZW1vdmVkID0gY3Vyc29ycy5yZW1vdmUoY2hhdElkKVxyXG4gICAgICBjb25zdCBnYXBzUmVtb3ZlZCA9IGdhcHMuY2xlYXIoY2hhdElkKVxyXG4gICAgICBhdWRpdC5yZWNvcmQoeyBhY3Rpb246ICdmZWVkLnJlbW92ZScsIGNoYXRJZCwgcmVtb3ZlZCwgY3Vyc29yczogY3Vyc29yc1JlbW92ZWQsIGdhcHM6IGdhcHNSZW1vdmVkLCB2aWEgfSlcclxuICAgICAgbG9nPy5pbmZvKFxyXG4gICAgICAgIHJlZGFjdChcclxuICAgICAgICAgIGBcdTZFMDVcdTk2NjRcdTRGMUFcdThCRERcdTY1NzBcdTYzNkUgJHtjaGF0SWR9XHVGRjFBXHU2RDg4XHU2MDZGICR7cmVtb3ZlZH0gXHU2NzYxXHVGRjBDXHU2RTM4XHU2ODA3ICR7Y3Vyc29yc1JlbW92ZWQgPyAnXHU1REYyXHU1MjIwJyA6ICdcdTY1RTAnfVx1RkYwQ1x1N0YzQVx1NTNFMyAke2dhcHNSZW1vdmVkfSBcdTY3NjFgLFxyXG4gICAgICAgICksXHJcbiAgICAgIClcclxuICAgICAgcmV0dXJuIHsgY2hhdElkLCByZW1vdmVkLCBjdXJzb3JzOiBjdXJzb3JzUmVtb3ZlZCwgZ2FwczogZ2Fwc1JlbW92ZWQgfVxyXG4gICAgfSxcclxuXHJcbiAgICBhc3luYyBpZGxlKCk6IFByb21pc2U8dm9pZD4ge1xyXG4gICAgICBhd2FpdCBiYWNrZmlsbC5pZGxlKClcclxuICAgIH0sXHJcblxyXG4gICAgYXN5bmMgY2xvc2UoKTogUHJvbWlzZTx2b2lkPiB7XHJcbiAgICAgIGF3YWl0IGZlZWQuY2xvc2UoKVxyXG4gICAgfSxcclxuICB9XHJcbn1cclxuIiwgIi8vIEx1bWEgXHUwMEI3IFx1NkQ4OFx1OEQzOVx1OEZCOVx1NzU0Q1x1RkYxQVx1N0VEOVx1NEUwQlx1NkUzOFx1RkYwOFNpZ25hbCAvIFx1NEYxQVx1OEJERCAvIFx1NEVGQlx1NTJBMVx1RkYwOVx1OEJGQlx1NjU3MFx1NjM2RVx1NzY4NFx1NEUwMFx1NUM0Mlx1ODU4NFx1NUMwMVx1ODhDNVxyXG4vL1xyXG4vLyBcdThCQkVcdThCQTFcdTg5QzFcdTMwMEFRUSBcdTZEODhcdTYwNkZcdTYzQTVcdTY1MzZcdTRFMEVcdTVCNThcdTUwQThcdTY3M0FcdTUyMzZcdTMwMEJcdTAwQTc0LjQgLyBcdTAwQTdcdTUxNkRcdUZGMUFcclxuLy8gICAtIFx1NjRBNFx1OTUwMFx1OEJGQlx1NTQwRVx1NkQ4OFx1OEQzOVx1OTRGRVx1NUZDNVx1OTg3Qlx1NjU3NFx1NEY1M1x1OERGM1x1OEZDN1x1RkYxQXJlYWRDb250ZXh0IFx1NkJDRlx1NkIyMVx1NzNCMFx1NjdFNVx1Njc0M1x1OTY1MFx1NzBFRFx1ODg2OFx1RkYwQ1x1NEUwRFx1N0YxM1x1NUI1OFx1N0VEM1x1Njc5Q1x1RkYxQlxyXG4vLyAgIC0gXHU1NkRFXHU4ODY1XHU3OUVGXHU1MzhCXHU5MUNDXHU3Njg0IGRpcmVjdGVkIFx1NEZFMVx1NTNGN1x1NTNFQVx1NjcwOVx1MzAwQ1x1NjVCMFx1OUM5Q1x1MzAwRFx1NzY4NFx1NjI0RFx1NTE0MVx1OEJCOFx1NUYwMC9cdTdFRURcdTRGMUFcdThCRERcdUZGMENcdThEODVcdThGQzcgMTAgXHU1MjA2XHU5NDlGXHU3Njg0XHU1M0VBXHU4RkRCXHU0RTBBXHU0RTBCXHU2NTg3XHUzMDAyXHJcbi8vIHZhbGlkVW50aWwgLyBcdThCRURcdTRFNDlcdThCQTJcdTRFMERcdThCQTJcdTk2MDVcdTRFMERcdTU3MjhcdThGRDlcdTVDNDJcdUZGMENcdTkwQTNcdTY2MkYgU2lnbmFsIFx1NzUxRlx1NjIxMFx1NzY4NFx1NEU4Qlx1RkYxQlx1OEZEOVx1NUM0Mlx1NTNFQVx1NEZERFx1OEJDMVx1NjU3MFx1NjM2RVx1OTc2Mlx1NUU3Mlx1NTFDMFx1MzAwMlxyXG5cclxuaW1wb3J0IHR5cGUgeyBBY2Nlc3NTdG9yZSB9IGZyb20gJy4vYWNjZXNzLmpzJ1xyXG5pbXBvcnQgdHlwZSB7IEZlZWQsIFJlYWRPcHRpb25zIH0gZnJvbSAnLi9mZWVkLmpzJ1xyXG5pbXBvcnQgdHlwZSB7IEZlZWRSZWNvcmQgfSBmcm9tICcuL3R5cGVzLmpzJ1xyXG5cclxuLyoqIFx1MzAwQ1x1NjVCMFx1OUM5Q1x1MzAwRFx1OTYwOFx1NTAzQ1x1RkYxQVx1NTZERVx1ODg2NVx1Njc2NVx1NzY4NCBkaXJlY3RlZCBcdThCQjBcdTVGNTVcdTRFMEVcdTczQjBcdTU3MjhcdTc2ODRcdThERERcdTc5QkJcdThEODVcdThGQzcgMTAgXHU1MjA2XHU5NDlGXHU1QzMxXHU1M0VBXHU4RkRCXHU0RTBBXHU0RTBCXHU2NTg3XHUzMDAxXHU0RTBEXHU2MjUzXHU2MjcwXHUzMDAyICovXHJcbmV4cG9ydCBjb25zdCBGUkVTSF9ESVJFQ1RFRF9NUyA9IDEwICogNjAgKiAxMDAwXHJcblxyXG4vKipcclxuICogXHU2MzA5XHU0RjFBXHU4QkREXHU4QkZCXHU0RTBBXHU0RTBCXHU2NTg3XHVGRjFBXHU2Q0ExXHU2NzA5XHU4QkZCXHU2NzQzXHU5NjUwXHU3NkY0XHU2M0E1XHU4RkQ0XHU1NkRFXHU3QTdBXHU2NTcwXHU3RUM0XHVGRjA4XHU2NEE0XHU5NTAwXHU4QkZCXHU1NDBFXHU0RTBBXHU0RTBCXHU2NTg3L1x1OEJBMlx1OTYwNS9cdTRFRkJcdTUyQTFcdTUxNjhcdTkwRThcdThERjNcdThGQzdcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIGZlZWQgZmVlZCBcdTVCOUVcdTRGOEJcdTMwMDJcclxuICogQHBhcmFtIGFjY2VzcyBcdTY3NDNcdTk2NTBcdTcwRURcdTg4NjhcdTMwMDJcclxuICogQHBhcmFtIGNoYXRJZCBcdTRGMUFcdThCREQgaWRcdTMwMDJcclxuICogQHBhcmFtIG9wdHMgXHU5MDBGXHU0RjIwXHU3RUQ5IGZlZWQucmVhZCBcdTc2ODRcdTY1RjZcdTk1RjRcdTdBOTdcdTUzRTNcdTRFMEVcdTY3NjFcdTY1NzBcdTk2NTBcdTUyMzZcdTMwMDJcclxuICogQHJldHVybnMgXHU2MzA5IGF0IFx1NTM0N1x1NUU4Rlx1NzY4NFx1OEJCMFx1NUY1NVx1RkYxQlx1NjVFMFx1Njc0M1x1NjVGNlx1NEUzQVx1N0E3QVx1NjU3MFx1N0VDNFx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIHJlYWRDb250ZXh0KGZlZWQ6IEZlZWQsIGFjY2VzczogQWNjZXNzU3RvcmUsIGNoYXRJZDogc3RyaW5nLCBvcHRzOiBSZWFkT3B0aW9ucyA9IHt9KTogRmVlZFJlY29yZFtdIHtcclxuICBpZiAoIWFjY2Vzcy5jYW5SZWFkKGNoYXRJZCkpIHJldHVybiBbXVxyXG4gIHJldHVybiBmZWVkLnJlYWQoY2hhdElkLCBvcHRzKVxyXG59XHJcblxyXG4vKipcclxuICogXHU1MjI0XHU2NUFEXHU0RTAwXHU2NzYxIGRpcmVjdGVkIFx1OEJCMFx1NUY1NVx1NjYyRlx1NTQyNlx1OERCM1x1NTkxRlx1NjVCMFx1OUM5Q1x1MzAwMVx1NTNFRlx1NEVFNVx1NjM2RVx1NkI2NFx1NUYwMFx1NjIxNlx1N0VFRFx1NEYxQVx1OEJERFx1MzAwMlxyXG4gKiBsaXZlIFx1NjUzNlx1NTIzMFx1NzY4NFx1NjA1Mlx1NEUzQSB0cnVlXHVGRjFCXHU1NkRFXHU4ODY1XHU2NzY1XHU3Njg0XHU2MzA5XHUzMDBDYXQgXHU4REREXHU3M0IwXHU1NzI4IFx1MjI2NCAxMCBcdTUyMDZcdTk0OUZcdTMwMERcdTUyMjRcdTVCOUFcdUZGMDhcdTY3MkFcdTY3NjVcdTY1RjZcdTk1RjRcdTRFNUZcdTdCOTdcdTY1QjBcdTlDOUNcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIHJlYyBmZWVkIFx1OEJCMFx1NUY1NVx1RkYwOFx1OEMwM1x1NzUyOFx1NjVCOVx1NTNFQVx1NUJGOSBkaXJlY3RlZCBcdThCQjBcdTVGNTVcdThDMDNcdTc1MjhcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIG5vdyBcdTVGNTNcdTUyNERcdTY1RjZcdTUyM0JcdUZGMDhtc1x1RkYwOVx1RkYwQ1x1NzUzMVx1OEMwM1x1NzUyOFx1NjVCOVx1NkNFOFx1NTE2NVx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTY1QjBcdTlDOUNcdThGRDRcdTU2REUgdHJ1ZVx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIGlzRnJlc2hEaXJlY3RlZChyZWM6IEZlZWRSZWNvcmQsIG5vdzogbnVtYmVyKTogYm9vbGVhbiB7XHJcbiAgaWYgKHJlYy5zcmMgPT09ICdsaXZlJykgcmV0dXJuIHRydWVcclxuICByZXR1cm4gbm93IC0gcmVjLmF0IDw9IEZSRVNIX0RJUkVDVEVEX01TXHJcbn1cclxuIiwgIi8vIEx1bWEgXHUwMEI3IFx1NUJCRlx1NEUzQlx1NTM0QVx1OEZCOVx1RkYwOERTSCBcdTYzRDJcdTRFRjZcdTUxNjVcdTUzRTNcdUZGMDlcbi8vXG4vLyBcdTUzRUFcdTUwNUFcdTg4QzVcdTkxNERcdUZGMUFcdTVFRkFcdTY1RTVcdTVGRDdcdTU2NjggXHUyMTkyIFx1NUVGQVx1NjNBN1x1NTIzNlx1OTc2MiBcdTIxOTIgXHU2MzAyXHU5NzYyXHU2NzdGXHU4REVGXHU3NTMxIFx1MjE5MiBcdTYzQTVcdTYzRDJcdTRFRjZcdTc1MUZcdTU0N0RcdTU0NjhcdTY3MUZcdTMwMDJcbi8vIFx1NTE3N1x1NEY1M1x1NTIwNlx1NUM0Mlx1RkYxQVxuLy8gICAtIGhvc3QvY29udHJvbC50c1x1RkYxQVx1OTE0RFx1N0Y2RVx1MzAwMVNub3dMdW1hIFx1OEZEQlx1N0EwQlx1NEUwRVx1NjNBNVx1NTE2NVx1MzAwMVx1NzJCNlx1NjAwMVx1NUZFQlx1NzE2N1x1RkYwOFx1NEUwRFx1OEJBNCBIVFRQXHVGRjA5XG4vLyAgIC0gaG9zdC9yb3V0ZXMudHNcdUZGMUEvbHVtYS9hcGkvKiBcdTc2ODQgSFRUUCBcdThCRURcdTRFNDlcdUZGMDhcdTRFMERcdTUwNUFcdTRFMUFcdTUyQTFcdTUyMjRcdTY1QURcdUZGMDlcbi8vICAgLSBvbmVib3Qvc25vd2x1bWEvXHVGRjFBU25vd0x1bWEgXHU2OEMwXHU2RDRCXHUzMDAxXHU2M0E3XHU1MjM2XHU1M0YwXHU1QkEyXHU2MjM3XHU3QUVGXHUzMDAxXHU4RkRCXHU3QTBCXHU3QkExXHU3NDA2XG4vLyAgIC0gb25lYm90L2dhdGV3YXkudHNcdUZGMUFPbmVCb3QgXHU0RThCXHU0RUY2XHU2M0E1XHU1MTY1XHVGRjA4XHU2QjYzXHU1NDExIFdTICsgXHU2NUFEXHU3RUJGXHU5MUNEXHU4RkRFXHVGRjA5XG4vLyAgIC0gcXEtbXNnLXN0b3JlL1x1RkYxQVx1NjExRlx1NzdFNVx1NUM0Mlx1RkYwOFx1Njc0M1x1OTY1MCAvIGZlZWQgLyBcdTU2REVcdTg4NjUgLyBcdTRFOEJcdTRFRjZcdTUxNjVcdTUzRTNcdUZGMDlcdUZGMENcdTUzRUFcdTRFQ0UgaW5kZXgudHMgXHU1QkZDXHU1MTY1XG4vLyBcdThGRDhcdTZDQTFcdTUwNUFcdTc2ODRcdUZGMUFcdTRGMUFcdThCREQgLyBcdThCQTJcdTk2MDUgLyBcdTRFRkJcdTUyQTEgLyBcdTVCQTFcdTYyNzlcdTU2REVcdThERUZcdUZGMDhcdTg5QzEgbWFya2Rvd24vXHU1MjA2XHU2QjY1XHU1QjlFXHU3M0IwXHU2NUI5XHU2ODQ4Lm1kIFx1N0IyQyAzIFx1NkI2NVx1OEQ3N1x1RkYwOVx1MzAwMlxuLy9cbi8vIFx1NkNFOFx1NjEwRlx1RkYxQVx1OEZEOVx1NEUyQVx1NjU4N1x1NEVGNlx1NjYyRiBUeXBlU2NyaXB0IFx1NkU5MFx1NzgwMVx1RkYwQ0RTSCBcdTVCOUVcdTk2NDVcdTUyQTBcdThGN0RcdTc2ODRcdTY2MkYgc2NyaXB0cy9idWlsZC1ob3N0Lm1qcyBcdTYyNTNcdTUxRkFcdTY3NjVcdTc2ODQgZGlzdC9ob3N0LmpzXHUzMDAyXG4vLyBcdTY1MzlcdTVCOENcdTVGQzVcdTk4N0IgYG5wbSBydW4gYnVpbGQ6aG9zdGAgXHU1RTc2XHU5MUNEXHU1NDJGIERTSFx1MzAwMlxuXG5pbXBvcnQgeyBkYXRhRGlyIH0gZnJvbSAnLi9jb3JlL3N0b3JlLmpzJ1xuaW1wb3J0IHsgY3JlYXRlTG9nZ2VyIH0gZnJvbSAnLi9jb3JlL2xvZ2dlci5qcydcbmltcG9ydCB7IGNyZWF0ZUNvbnRyb2wgfSBmcm9tICcuL2hvc3QvY29udHJvbC5qcydcbmltcG9ydCB7IHJlZ2lzdGVyUm91dGVzIH0gZnJvbSAnLi9ob3N0L3JvdXRlcy5qcydcbmltcG9ydCB7IGNyZWF0ZU1vY2tRUSwgcmVnaXN0ZXJNb2NrUm91dGVzIH0gZnJvbSAnLi9tb2NrLXFxL2luZGV4LmpzJ1xuaW1wb3J0IHsgY3JlYXRlRXZlbnRDbGllbnQgfSBmcm9tICcuL29uZWJvdC9nYXRld2F5LmpzJ1xuaW1wb3J0IHtcbiAgY3JlYXRlQWdlbnRMb29wLFxuICBjcmVhdGVIb3N0TGxtLFxuICByZWdpc3RlckFnZW50Um91dGVzLFxufSBmcm9tICcuL3FxLWFnZW50LWxvb3AvaW5kZXguanMnXG5pbXBvcnQgdHlwZSB7IEhvc3REZWZhdWx0TW9kZWwsIEhvc3RMbG1TZXJ2aWNlIH0gZnJvbSAnLi9xcS1hZ2VudC1sb29wL2luZGV4LmpzJ1xuaW1wb3J0IHsgY3JlYXRlRmVlZFJ1bnRpbWUsIGZldGNoRnJpZW5kSGlzdG9yeSwgZmV0Y2hHcm91cEhpc3RvcnkgfSBmcm9tICcuL3FxLW1zZy1zdG9yZS9pbmRleC5qcydcbmltcG9ydCB0eXBlIHsgSG9zdENvbnRleHQgfSBmcm9tICcuL3R5cGVzL2hvc3QtY29udGV4dC5qcydcblxuLyoqIFx1NjNEMlx1NEVGNlx1NTQwRFx1RkYxQVx1NEUwRSBjb3JkaXMucGF0Y2gueW1sIFx1OTFDQ1x1NzY4NCBpZCBcdTRFMDBcdTgxRjRcdUZGMENcdTY1RTVcdTVGRDdcdTU0OENcdTk3NjJcdTY3N0ZcdTkxQ0NcdTkwRkRcdTYzMDlcdThGRDlcdTRFMkFcdTU0MERcdTVCNTdcdTYyN0VcdTVCODNcdTMwMDIgKi9cbmV4cG9ydCBjb25zdCBuYW1lID0gJ2x1bWEnXG5cbi8qKiBcdTk3MDBcdTg5ODFcdTc2ODRcdTVCQkZcdTRFM0JcdTY3MERcdTUyQTFcdUZGMUFcdTk3NjJcdTY3N0ZcdTYzQTVcdTUzRTNcdTg5ODFcdTc1Mjggd2ViU2VydmVyXHVGRjFCXHU2Q0ExXHU2NzA5XHU1QjgzXHU1QzMxXHU1M0VBXHU4REQxXHU1NDBFXHU1M0YwXHU3Njg0IFNub3dMdW1hIFx1N0JBMVx1NzQwNlx1MzAwMiAqL1xuZXhwb3J0IGNvbnN0IGluamVjdCA9IFsnd2ViU2VydmVyJ11cblxuLyoqIFx1OTc2Mlx1Njc3Rlx1NjNBNVx1NTNFM1x1NTI0RFx1N0YwMFx1RkYwQ1x1N0Y1MVx1OTg3NVx1NTM0QVx1OEZCOVx1NTE5OVx1NkI3Qlx1NTQwQ1x1NEUwMFx1NEUyQVx1NTAzQ1x1MzAwMiAqL1xuY29uc3QgUFJFRklYID0gJy9sdW1hL2FwaSdcblxuLyoqXG4gKiBcdTYzRDJcdTRFRjZcdTYzMDJcdThGN0RcdTUxNjVcdTUzRTNcdUZGMENcdTc1MzEgRFNIIFx1NTcyOFx1NkZDMFx1NkQzQlx1OEJFNVx1NjNEMlx1NEVGNlx1NjVGNlx1OEMwM1x1NzUyOFx1MzAwMlxuICogQHBhcmFtIGN0eCBEU0ggXHU1QkJGXHU0RTNCXHU0RTBBXHU0RTBCXHU2NTg3XHVGRjA4XHU3NTI4XHU1MjMwXHU3Njg0XHU2NzBEXHU1MkExXHU4OUMxIHNyYy90eXBlcy9ob3N0LWNvbnRleHQudHNcdUZGMDlcdTMwMDJcbiAqL1xuZXhwb3J0IGZ1bmN0aW9uIGFwcGx5KGN0eDogSG9zdENvbnRleHQpOiB2b2lkIHtcbiAgY29uc3QgbG9nZ2VyID0gY3JlYXRlTG9nZ2VyKHsgZHNoOiBjdHggfSlcbiAgY29uc3QgbG9nID0gbG9nZ2VyLmNoaWxkKCdjb3JlJylcbiAgbGV0IGNhbmNlbEFnZW50VGFza3M6ICgoKSA9PiB2b2lkKSB8IHVuZGVmaW5lZFxuICBjb25zdCBjb250cm9sID0gY3JlYXRlQ29udHJvbChsb2dnZXIsICgpID0+IGNhbmNlbEFnZW50VGFza3M/LigpKVxuICAvLyBcdTY3NDNcdTk2NTAgLyBcdTVCNThcdTUwQTggLyBcdTU2REVcdTg4NjVcdTc2ODRcdThGRDBcdTg4NENcdTY1RjZcdUZGMUJcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTUzRDZcdTVGNTNcdTUyNERcdTkxNERcdTdGNkVcdTVGRUJcdTcxNjdcdUZGMDhcdTY1MzlcdTUzRjdcdTU0MEVcdTk3NjBcdTkxQ0RcdTU0MkZcdThEREZcdTk2OEZcdUZGMDlcdUZGMENcbiAgLy8gXHU0RTNCXHU0RUJBXHU1M0Y3XHU2QkNGXHU2QjIxXHU3M0IwXHU1M0Q2XHVGRjA4XHU2NzQzXHU5NjUwXHU3N0VEXHU4REVGXHU0RTBFXHU2Mjk1XHU5MDEyXHU1MjI0XHU1QjlBXHU3QUNCXHU1MzczXHU4RERGXHU5NjhGXHVGRjA5XHUzMDAyXG4gIGNvbnN0IHNldHRpbmdzID0gY29udHJvbC5jb25maWcoKS5jb25maWdcbiAgY29uc3QgcnVudGltZSA9IGNyZWF0ZUZlZWRSdW50aW1lKHtcbiAgICAvLyBcdTRFM0JcdTRFQkFcdTUzRjdcdTZCQ0ZcdTZCMjFcdTczQjBcdTUzRDZcdUZGMUFcdTk3NjJcdTY3N0ZcdTY1MzlcdTUzRjdcdTU0MEVcdTY3NDNcdTk2NTBcdTc3RURcdThERUZcdTRFMEVcdTU2REVcdTg4NjVcdTdBQ0JcdTUzNzNcdThEREZcdTk2OEZcdUZGMDhcdTRFMEUgUG9saWN5IFx1NzBFRFx1NzUxRlx1NjU0OFx1NTNFM1x1NUY4NFx1NEUwMFx1ODFGNFx1RkYwOVxuICAgIG93bmVyVWluOiAoKSA9PiBjb250cm9sLmNvbmZpZygpLmNvbmZpZy51c2VyUVEsXG4gICAgc2VsZlVpbjogc2V0dGluZ3MuYm90UVEsXG4gICAgbG9nOiBsb2dnZXIuY2hpbGQoJ3N0b3JlJyksXG4gICAgLy8gXHU1NkRFXHU4ODY1XHU5NzYwXHU1QjgzXHU2MkM5XHU3RjUxXHU1MTczXHU1Mzg2XHU1M0YyXHVGRjFCXHU1NzMwXHU1NzQwXHU2QkNGXHU2QjIxXHU3M0IwXHU4QkZCXHVGRjBDXHU5NzYyXHU2NzdGXHU2NTM5XHU0RTg2XHU5MTREXHU3RjZFXHU0RTBCXHU0RTAwXHU4RjZFXHU4MUVBXHU1MkE4XHU3NTFGXHU2NTQ4XG4gICAgZmV0Y2g6IGFzeW5jIChjaGF0SWQsIHBhZ2UpID0+IHtcbiAgICAgIGNvbnN0IGVuZHBvaW50ID0gY29udHJvbC5lbmRwb2ludCgpXG4gICAgICBpZiAoY2hhdElkLnN0YXJ0c1dpdGgoJ2dyb3VwOicpKSB7XG4gICAgICAgIHJldHVybiBmZXRjaEdyb3VwSGlzdG9yeShlbmRwb2ludCwgY2hhdElkLnNsaWNlKCdncm91cDonLmxlbmd0aCksIHsgc2VxOiBwYWdlLnNlcSwgY291bnQ6IHBhZ2UuY291bnQgfSlcbiAgICAgIH1cbiAgICAgIGlmIChjaGF0SWQuc3RhcnRzV2l0aCgncHJpdmF0ZTonKSkge1xuICAgICAgICByZXR1cm4gZmV0Y2hGcmllbmRIaXN0b3J5KGVuZHBvaW50LCBjaGF0SWQuc2xpY2UoJ3ByaXZhdGU6Jy5sZW5ndGgpLCB7XG4gICAgICAgICAgc2VxOiBwYWdlLnNlcSxcbiAgICAgICAgICBjb3VudDogcGFnZS5jb3VudCxcbiAgICAgICAgfSlcbiAgICAgIH1cbiAgICAgIHRocm93IG5ldyBFcnJvcihgXHU0RjFBXHU4QkREIGlkIFx1NEUwRFx1NTQwOFx1NkNENVx1RkYxQSR7Y2hhdElkfWApXG4gICAgfSxcbiAgfSlcblxuICBjb25zdCB3ZWJTZXJ2ZXIgPSBjdHgud2ViU2VydmVyXG4gIGlmICghd2ViU2VydmVyKSB7XG4gICAgbG9nLndhcm4oJ1x1NUJCRlx1NEUzQlx1NkNBMVx1NjcwOSB3ZWJTZXJ2ZXIgXHU2NzBEXHU1MkExXHVGRjBDXHU5NzYyXHU2NzdGXHU2M0E1XHU1M0UzXHU0RTBEXHU2Q0U4XHU1MThDXHVGRjA4XHU1NDBFXHU1M0YwXHU3Njg0IFNub3dMdW1hIFx1N0JBMVx1NzQwNlx1NzE2N1x1NUUzOFx1RkYwOScpXG4gIH0gZWxzZSB7XG4gICAgcmVnaXN0ZXJSb3V0ZXMoe1xuICAgICAgd2ViU2VydmVyLFxuICAgICAgZWZmZWN0OiAoaW5zdGFsbCwgbGFiZWwpID0+IGN0eC5lZmZlY3QoaW5zdGFsbCwgbGFiZWwpLFxuICAgICAgcHJlZml4OiBQUkVGSVgsXG4gICAgICBjb250cm9sLFxuICAgICAgcnVudGltZSxcbiAgICB9KVxuXG4gICAgLy8gbW9jay1xcVx1RkYxQWFnZW50IFx1OEMwM1x1OEJENVx1OTc2Mlx1Njc3Rlx1NzUyOFx1NzY4NFx1NkEyMVx1NjJERiBRUVx1RkYwOFx1NTE4NVx1NUI1OFx1NjAwMVx1RkYwQ1x1NEUwRFx1OEZERSBTbm93THVtYVx1MzAwMVx1NEUwRFx1NTE5OSBmZWVkXHVGRjA5XHUzMDAyXG4gICAgY29uc3QgbW9jayA9IGNyZWF0ZU1vY2tRUShEYXRlLm5vdywgZGF0YURpcignbW9jay1xcS5qc29uJykpXG4gICAgcmVnaXN0ZXJNb2NrUm91dGVzKHtcbiAgICAgIHdlYlNlcnZlcixcbiAgICAgIGVmZmVjdDogKGluc3RhbGwsIGxhYmVsKSA9PiBjdHguZWZmZWN0KGluc3RhbGwsIGxhYmVsKSxcbiAgICAgIHByZWZpeDogUFJFRklYLFxuICAgICAgbW9jayxcbiAgICB9KVxuXG4gICAgLy8gYWdlbnQtbG9vcFx1RkYxQVx1OTc2Mlx1Njc3Rlx1NEUwQVx1NEVFNVx1NEVCQVx1N0M3Qlx1OEVBQlx1NEVGRFx1NTNEMVx1NzY4NFx1NkJDRlx1Njc2MVx1NkQ4OFx1NjA2Rlx1OTBGRFx1NEYxQVx1NTZERVx1OEMwM1x1NTIzMCBoYW5kbGVcdUZGMUJcbiAgICAvLyBcdTZBMjFcdTU3OEJcdThENzBcdTVCQkZcdTRFM0IgbGxtIFx1NjcwRFx1NTJBMVx1RkYwOFx1NkJDRlx1NkIyMVx1NTUyNFx1OTE5Mlx1NzNCMFx1NTNENlx1RkYwQ1x1NjcwRFx1NTJBMVx1NTQwRVx1NkNFOFx1NTE4Q1x1NEU1Rlx1ODBGRFx1NzUyOFx1NEUwQVx1RkYwOVx1MzAwMlxuICAgIGNvbnN0IGFnZW50ID0gY3JlYXRlQWdlbnRMb29wKHtcbiAgICAgIHByb3ZpZGVyOiBtb2NrLnByb3ZpZGVyLFxuICAgICAgc3RhdGVGaWxlOiBkYXRhRGlyKCdtb2NrLWFnZW50Lmpzb24nKSxcbiAgICAgIHJlY292ZXJ5TWVzc2FnZXM6ICgpID0+IG1vY2sucHJvdmlkZXIubGlzdENvbnRhY3RzKCkuZmxhdE1hcChcbiAgICAgICAgKGNoYXQpID0+IG1vY2sucHJvdmlkZXIucmVhZE1lc3NhZ2VzKGNoYXQuY2hhdElkLCBJbmZpbml0eSksXG4gICAgICApLFxuICAgICAgbGxtOiAoKSA9PlxuICAgICAgICBjcmVhdGVIb3N0TGxtKHtcbiAgICAgICAgICBnZXRMbG06ICgpID0+IGN0eC5nZXQoJ2xsbScpIGFzIEhvc3RMbG1TZXJ2aWNlIHwgdW5kZWZpbmVkLFxuICAgICAgICAgIGdldE1vZGVsOiAoKSA9PiBjdHguZ2V0KCdhZ2VudERlZmF1bHRNb2RlbCcpIGFzIEhvc3REZWZhdWx0TW9kZWwgfCB1bmRlZmluZWQsXG4gICAgICAgIH0pLFxuICAgICAgbm93OiAoKSA9PiBEYXRlLm5vdygpLFxuICAgICAgbG9nOiAobGluZSkgPT4gbG9nLmluZm8obGluZSksXG4gICAgfSlcbiAgICBjdHguZWZmZWN0KCgpID0+ICgpID0+IGFnZW50LmNsb3NlKCksICdsdW1hOiBhZ2VudCBcdTRFRkJcdTUyQTFcdTYwNjJcdTU5MEQnKVxuICAgIGNhbmNlbEFnZW50VGFza3MgPSBhZ2VudC5jYW5jZWxGb3JBY2NvdW50Q2hhbmdlXG4gICAgcmVnaXN0ZXJBZ2VudFJvdXRlcyh7XG4gICAgICB3ZWJTZXJ2ZXIsXG4gICAgICBlZmZlY3Q6IChpbnN0YWxsLCBsYWJlbCkgPT4gY3R4LmVmZmVjdChpbnN0YWxsLCBsYWJlbCksXG4gICAgICBwcmVmaXg6IFBSRUZJWCxcbiAgICAgIGFnZW50LFxuICAgIH0pXG4gICAgbW9jay5zZXRBZ2VudCgocmVjKSA9PiBhZ2VudC5oYW5kbGUocmVjKSlcbiAgfVxuXG4gIC8vIE9uZUJvdCBcdTRFOEJcdTRFRjZcdTYzQTVcdTUxNjVcdUZGMDhcdTUyMDZcdTZCNjVcdTVCOUVcdTczQjBcdTY1QjlcdTY4NDhcdTdCMkMgMCBcdTZCNjVcdUZGMDlcdUZGMUFcdThGREUgU25vd0x1bWEgXHU3Njg0XHU2QjYzXHU1NDExIFdTIFx1NjUzNlx1NTE2OFx1OTFDRlx1NEU4Qlx1NEVGNlx1MzAwMlxuICAvLyBcdTU3MzBcdTU3NDBcdTZCQ0ZcdTZCMjFcdTVDMURcdThCRDVcdTkwRkRcdTczQjBcdThCRkJcdUZGMENcdTk3NjJcdTY3N0ZcdTY1MzlcdTRFODYgU25vd0x1bWEgXHU3NkVFXHU1RjU1IC8gXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU0RTBCXHU0RTAwXHU4RjZFXHU4MUVBXHU1MkE4XHU3NTFGXHU2NTQ4XHUzMDAyXG4gIGNvbnN0IGxpdmUgPSBjcmVhdGVFdmVudENsaWVudCh7XG4gICAgZW5kcG9pbnQ6ICgpID0+IGNvbnRyb2wuZW5kcG9pbnQoKSxcbiAgICBleHBlY3RVaW46IHNldHRpbmdzLmJvdFFRLFxuICAgIG9uRXZlbnQ6IChldikgPT4ge1xuICAgICAgLy8gbG9nLmRlYnVnKGByYXcgZXZlbnQ6ICR7ZXYucG9zdF90eXBlfSAke0pTT04uc3RyaW5naWZ5KGV2KS5zbGljZSgwLCAzMDApfWApXG4gICAgICBydW50aW1lLmluZ3Jlc3Mub25FdmVudChldilcbiAgICB9LFxuICAgIC8vIFx1OEZERVx1NjNBNVx1NUMzMVx1N0VFQSArIFx1NzY3Qlx1NUY1NVx1NTNGN1x1NjgzOFx1NUJGOVx1OTAxQVx1OEZDN1x1RkYwOHNlbGZfaWQgXHU0RTBEXHU3QjI2XHU3Njg0XHU0RjFBXHU4OEFCXHU0RTIyXHU1RjAzXHU1RTc2XHU2NUFEXHU1RjAwXHVGRjA5XHUyMTkyIFx1NjM5Mlx1NEUwMFx1NkIyMSByZXN0YXJ0IFx1NTZERVx1ODg2NVx1RkYxQlxuICAgIC8vIFx1NEUwQVx1OTc2MiBTbm93THVtYSBcdTU0MkZcdTUyQThcdTU0MEVcdTkwQTNcdTY3NjFcdTRFQ0RcdTcxMzZcdTRGRERcdTc1NTlcdUZGMUFcdTZDQTFcdTkxNEQgV1MgXHU1NzMwXHU1NzQwXHU2NUY2XHU5NzYwXHU1QjgzXHU1MTVDXHU1RTk1XG4gICAgb25SZWFkeTogKCkgPT4gcnVudGltZS5zdGFydCgpLFxuICAgIG9uUmVjb25uZWN0OiAoeyBmcm9tLCB0byB9KSA9PiBydW50aW1lLm5vdGVEaXNjb25uZWN0KGZyb20sIHRvKSxcbiAgICBsb2c6IGxvZ2dlci5jaGlsZCgnZ2F0ZXdheScpLFxuICB9KVxuXG4gIGN0eC5lZmZlY3QoXG4gICAgKCkgPT4gKCkgPT4ge1xuICAgICAgLy8gXHU1Mzc4XHU4RjdEXHU1MzczIGZsdXNoXHVGRjBDXHU0RTBEXHU2MzAyIHByb2Nlc3Mub24oJ2V4aXQnKVxuICAgICAgdm9pZCBydW50aW1lLmNsb3NlKClcbiAgICB9LFxuICAgICdsdW1hOiBcdTYxMUZcdTc3RTVcdTVDNDJcdTVCNThcdTUwQTgnLFxuICApXG5cbiAgY3R4LmVmZmVjdCgoKSA9PiB7XG4gICAgLy8gXHU1MkZFXHU0RTg2XHUzMDBDXHU4MUVBXHU1MkE4XHU1NDJGXHU1MkE4XHUzMDBEXHU1QzMxXHU2MjhBIFNub3dMdW1hIFx1NjJDOVx1OEQ3N1x1Njc2NVx1RkYxQlx1OEQ3N1x1Njc2NVx1NEU0Qlx1NTQwRVx1NTE4RFx1ODg2NVx1NEUwMFx1NkIyMVx1NTM4Nlx1NTNGMlx1RkYxQVxuICAgIC8vIERTSCBcdTUxNzNcdTk1RURcdTY3MUZcdTk1RjRcdTc2ODRcdTZEODhcdTYwNkZcdThGRDhcdTU3MjhcdTdGNTFcdTUxNzNcdTkxQ0NcdUZGMENcdTU5MkFcdTY1RTlcdTYyQzlcdTRGMUFcdThGREVcdTRFMERcdTRFMEFcdTMwMDJcbiAgICAvLyBcdTUzRUFcdTUxNUNcdTVFOTVcdTMwMENcdTZDQTFcdTkxNEQgV1MgXHU1NzMwXHU1NzQwXHUzMDBEXHU3Njg0XHU1NzNBXHU2NjZGXHVGRjA4XHU5MEEzXHU2NUY2IG9uUmVhZHkgXHU2QzM4XHU4RkRDXHU0RTBEXHU0RjFBXHU2NzY1XHVGRjA5XHVGRjFCXHU5MTREXHU0RTg2IFdTIFx1NUMzMVx1N0I0OVxuICAgIC8vIFx1MzAwQ1x1OEZERVx1NjNBNVx1NUMzMVx1N0VFQVx1NEUxNFx1NzY3Qlx1NUY1NVx1NTNGN1x1NjgzOFx1NUJGOVx1OTAxQVx1OEZDN1x1MzAwRFx1NzY4NCBvblJlYWR5XHUyMDE0XHUyMDE0XHU4RkRFXHU3Njg0XHU0RTBEXHU2NjJGXHU1MkE5XHU2MjRCXHU4MUVBXHU1REYxXHU3Njg0XHU1M0Y3XHU2NUY2XHU3RUREXHU0RTBEXHU2MkM5XHU1Mzg2XHU1M0YyXHVGRjA4XHU4ODRDXHU0RTNBXHU4ODY4IFMtMDFcdUZGMDlcbiAgICB2b2lkIGNvbnRyb2wuc3RhcnQoKS50aGVuKCgpID0+IHtcbiAgICAgIGlmIChjb250cm9sLmVuZHBvaW50KCkud3NVcmwgPT09ICcnKSBydW50aW1lLnN0YXJ0KClcbiAgICB9KVxuICAgIHJldHVybiAoKSA9PiB7XG4gICAgICBjb250cm9sLnN0b3AoKVxuICAgIH1cbiAgfSwgJ2x1bWE6IFNub3dMdW1hIFx1N0JBMVx1NzQwNicpXG5cbiAgY3R4LmVmZmVjdCgoKSA9PiB7XG4gICAgLy8gXHU0RThCXHU0RUY2XHU1QkEyXHU2MjM3XHU3QUVGXHVGRjFBXHU4RkRFXHU2M0E1XHU1RkFBXHU3M0FGXHU4MUVBXHU1RTI2XHU5MUNEXHU4QkQ1XHU0RTBFXHU5MDAwXHU5MDdGXHVGRjBDU25vd0x1bWEgXHU2Q0ExXHU4RDc3XHU2NzY1XHU1QzMxXHU1MTQ4XHU3QTdBXHU4RjZDXHU5MUNEXHU2M0EyXG4gICAgbGl2ZS5zdGFydCgpXG4gICAgcmV0dXJuICgpID0+IHtcbiAgICAgIHZvaWQgbGl2ZS5zdG9wKClcbiAgICB9XG4gIH0sICdsdW1hOiBPbmVCb3QgXHU0RThCXHU0RUY2XHU2M0E1XHU1MTY1Jylcbn1cbiJdLAogICJtYXBwaW5ncyI6ICI7QUFLQSxTQUFTLFlBQVksV0FBVyxjQUFjLFlBQVkscUJBQXFCO0FBQy9FLFNBQVMsZUFBZTtBQUN4QixTQUFTLFNBQVMsWUFBWTtBQVF2QixTQUFTLFVBQWtCO0FBQ2hDLFNBQU8sUUFBUSxJQUFJLFlBQVksS0FBSyxRQUFRLEdBQUcsTUFBTTtBQUN2RDtBQU9PLFNBQVMsV0FBVyxPQUF5QjtBQUNsRCxRQUFNLE9BQU8sUUFBUSxJQUFJLGlCQUFpQixLQUFLLFFBQVEsR0FBRyxnQkFBZ0IsTUFBTTtBQUNoRixTQUFPLEtBQUssTUFBTSxHQUFHLEtBQUs7QUFDNUI7QUFNTyxTQUFTLGFBQXFCO0FBQ25DLFNBQU8sUUFBUSxhQUFhO0FBQzlCO0FBT08sU0FBUyxVQUFVLE1BQXNCO0FBQzlDLFlBQVUsTUFBTSxFQUFFLFdBQVcsS0FBSyxDQUFDO0FBQ25DLFNBQU87QUFDVDtBQVFPLFNBQVMsU0FBWSxNQUFjLFVBQWdCO0FBQ3hELE1BQUk7QUFDRixRQUFJLE9BQU8sYUFBYSxNQUFNLE1BQU07QUFDcEMsUUFBSSxLQUFLLFdBQVcsQ0FBQyxNQUFNLE1BQVEsUUFBTyxLQUFLLE1BQU0sQ0FBQztBQUN0RCxXQUFPLEtBQUssTUFBTSxJQUFJO0FBQUEsRUFDeEIsUUFBUTtBQUNOLFdBQU87QUFBQSxFQUNUO0FBQ0Y7QUFRTyxTQUFTLFVBQVUsTUFBYyxPQUFzQjtBQUM1RCxZQUFVLFFBQVEsSUFBSSxDQUFDO0FBQ3ZCLFFBQU0sTUFBTSxHQUFHLElBQUksUUFBUSxRQUFRLEdBQUc7QUFDdEMsZ0JBQWMsS0FBSyxLQUFLLFVBQVUsT0FBTyxNQUFNLENBQUMsR0FBRyxNQUFNO0FBQ3pELGFBQVcsS0FBSyxJQUFJO0FBQ3RCOzs7QUNyRUEsU0FBUyxnQkFBZ0IsYUFBYSxRQUFRLFVBQVUsa0JBQWtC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SztBQUFBLElBQ2Y7QUFBQSxFQUNGLEdBQUcsNkJBQW1CO0FBRXRCLE1BQUksT0FBTyxNQUFNO0FBRWYsU0FBSyxNQUFNO0FBQ1gsV0FBTyxNQUFNO0FBQ1gsV0FBSyxLQUFLLEtBQUs7QUFBQSxJQUNqQjtBQUFBLEVBQ0YsR0FBRyx1Q0FBbUI7QUFDeEI7IiwKICAibmFtZXMiOiBbImpvaW4iLCAibmFtZSIsICJqb2luIiwgInBhZCIsICJzcGF3biIsICJybVN5bmMiLCAiZXhpc3RzU3luYyIsICJyZWFkRmlsZVN5bmMiLCAiam9pbiIsICJyZWFkRmlsZVN5bmMiLCAiam9pbiIsICJleGlzdHNTeW5jIiwgImhvc3RPZiIsICJleGlzdHNTeW5jIiwgInVubGlua1N5bmMiLCAiam9pbiIsICJqb2luIiwgImV4aXN0c1N5bmMiLCAidW5saW5rU3luYyIsICJvayIsICJzcGF3biIsICJybVN5bmMiLCAibmFtZSIsICJyZWFkRmlsZVN5bmMiLCAicmVhZEZpbGVTeW5jIiwgImtub3duIiwgInJlYWRGaWxlU3luYyIsICJyZWFkRmlsZVN5bmMiLCAianVkZ2VJZHMiLCAibmFtZSIsICJzdWJzY3JpcHRpb24iLCAib25lTGluZSIsICJwYWQiLCAibmFtZSIsICJleGlzdHNTeW5jIiwgImpvaW4iLCAiam9pbiIsICJleGlzdHNTeW5jIiwgImFwcGVuZEZpbGVTeW5jIiwgIm1rZGlyU3luYyIsICJyZWFkRmlsZVN5bmMiLCAiam9pbiIsICJqb2luIiwgIm1rZGlyU3luYyIsICJhcHBlbmRGaWxlU3luYyIsICJyZWFkRmlsZVN5bmMiLCAic2xlZXAiLCAiZXhpc3RzU3luYyIsICJqb2luIiwgIm51bWJlck9yTnVsbCIsICJqb2luIiwgImV4aXN0c1N5bmMiLCAibWtkaXJTeW5jIiwgInJlYWRGaWxlU3luYyIsICJyZWFkZGlyU3luYyIsICJyZW5hbWVTeW5jIiwgInN0YXRTeW5jIiwgInVubGlua1N5bmMiLCAid3JpdGVGaWxlU3luYyIsICJqb2luIiwgInBhZCIsICJuYW1lIl0KfQo=
