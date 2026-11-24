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
async function callAction(endpoint, action2, payload, timeoutMs) {
  const headers = { "content-type": "application/json" };
  if (endpoint.httpToken) headers.authorization = `Bearer ${endpoint.httpToken}`;
  const response = await fetch(`${endpoint.httpUrl.replace(/\/+$/, "")}/${action2}`, {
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
import { appendFileSync as appendFileSync2, mkdirSync as mkdirSync2, readFileSync as readFileSync4 } from "node:fs";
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
        text = readFileSync4(file, "utf8");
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
async function fetchHistory(endpoint, action2, idField, id, opts) {
  if (!endpoint.httpUrl) throw new Error("\u6CA1\u6709 OneBot HTTP \u5730\u5740\uFF1A\u8BF7\u5148\u5728 SnowLuma \u63A7\u5236\u53F0\u91CC\u5F00\u4E00\u4E2A HTTP \u670D\u52A1");
  const numeric = Number(String(id || "").trim());
  if (!Number.isInteger(numeric) || numeric <= 0) throw new Error(`${idField} \u4E0D\u5408\u6CD5\uFF1A${id}`);
  const payload = { [idField]: numeric, count: opts.count ?? 50 };
  if (opts.seq !== void 0) payload.message_seq = opts.seq;
  let json;
  try {
    json = await callAction(endpoint, action2, payload, opts.timeoutMs ?? 8e3);
  } catch (error) {
    throw new Error(`${action2} \u8BF7\u6C42\u5931\u8D25\uFF1A${errorDetail(error)}`);
  }
  if (!(json.status === "ok" || json.retcode === 0)) throw new Error(`${action2} \u5931\u8D25\uFF1A${failText(json)}`);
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
      const botUin = typeof selfUin === "function" ? selfUin() : selfUin;
      const records = page.map((msg) => toFeedRecord(msg, job.chatId, job.reason, { selfUin: botUin }));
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
  readFileSync as readFileSync5,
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
      return readFileSync5(join8(feedDir, name2), "utf8").split("\n");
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
        text = readFileSync5(path, "utf8");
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
          text = readFileSync5(path, "utf8");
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
  const currentSelfUin = () => typeof selfUin === "function" ? selfUin() : selfUin;
  function handleRequest(ev, chatId) {
    const rec = toFeedRecord(ev, chatId, null, { selfUin: currentSelfUin() });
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
    const botUin = currentSelfUin();
    if (isSelf(ev, botUin) || isEmpty(ev)) return;
    const rec = toFeedRecord(ev, chatId, null, { selfUin: botUin });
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
function readContext(feed, access, chatId, opts = {}) {
  if (!access.canRead(chatId)) return [];
  return feed.read(chatId, opts);
}

// src/onebot/chat-provider.ts
var ACTION_TIMEOUT_MS = 5e3;
function targetId(chatId, kind) {
  if (!chatId.startsWith(kind + ":")) return null;
  const id = chatId.slice(kind.length + 1);
  return /^[1-9]\d{0,14}$/.test(id) ? Number(id) : null;
}
async function action(endpoint, name2, payload) {
  const result = await callAction(endpoint, name2, payload, ACTION_TIMEOUT_MS);
  if (result.retcode !== void 0 ? result.retcode !== 0 : result.status !== "ok") {
    throw new Error(failText(result));
  }
  return result.data;
}
function createLiveChatProvider({ runtime, account, endpoint, active }) {
  const { access, feed } = runtime;
  const listeners = /* @__PURE__ */ new Set();
  async function verifyEndpoint() {
    const currentAccount = account();
    const target = endpoint();
    const isCurrent = () => {
      if (!active() || account() !== currentAccount) return false;
      const current = endpoint();
      return current.httpUrl === target.httpUrl && current.httpToken === target.httpToken;
    };
    if (!active() || !target.httpUrl || !currentAccount.botQQ || !currentAccount.userQQ) {
      throw new Error("QQ \u7F51\u5173\u6216\u8D26\u53F7\u5C1A\u672A\u914D\u7F6E");
    }
    const login = await action(target, "get_login_info", {});
    if (String(login?.user_id ?? "") !== currentAccount.botQQ) throw new Error("OneBot HTTP \u767B\u5F55\u53F7\u4E0E\u673A\u5668\u4EBA QQ \u4E0D\u4E00\u81F4");
    if (!isCurrent()) throw new Error("QQ \u8FDE\u63A5\u914D\u7F6E\u5DF2\u53D8\u66F4");
    return { target, isCurrent };
  }
  const provider = {
    get selfUin() {
      return account().botQQ;
    },
    get ownerUin() {
      return account().userQQ;
    },
    async sendMessage(destination, text) {
      const { kind, chatId } = destination;
      const id = targetId(chatId, kind);
      if (id === null) throw new Error(`\u6295\u9012\u76EE\u6807\u65E0\u6548\uFF1A${chatId}`);
      if (!access.canWrite(chatId)) throw new Error(`\u4F1A\u8BDD\u672A\u5F00\u542F\u5199\u6743\u9650\uFF1A${chatId}`);
      const { target } = await verifyEndpoint();
      if (!access.canWrite(chatId)) throw new Error(`\u4F1A\u8BDD\u672A\u5F00\u542F\u5199\u6743\u9650\uFF1A${chatId}`);
      const group = kind === "group";
      const data = await action(target, group ? "send_group_msg" : "send_private_msg", {
        [group ? "group_id" : "user_id"]: id,
        message: text,
        auto_escape: true
      });
      return { ok: true, mid: data?.message_id == null ? null : String(data.message_id) };
    },
    onMessage(handler) {
      listeners.add(handler);
      return () => {
        listeners.delete(handler);
      };
    },
    listContacts() {
      const owner = access.ownerChatId();
      const chatIds = [owner, ...access.list().filter((entry) => entry.read).map((entry) => entry.chatId)];
      return chatIds.filter((chatId) => Boolean(chatId)).map((chatId) => {
        const kind = chatId.startsWith("group:") ? "group" : "private";
        const uin = kind === "private" ? chatId.slice("private:".length) : null;
        const name2 = uin ? readContext(feed, access, chatId, { limit: 1 })[0]?.nick : null;
        return { chatId, kind, name: name2 || chatId, uin, memberCount: null, ownerIn: chatId === owner };
      });
    },
    async listMembers(chatId) {
      const id = targetId(chatId, "group");
      if (id === null || !access.canRead(chatId)) return null;
      const { target, isCurrent } = await verifyEndpoint();
      if (!access.canRead(chatId)) return null;
      const data = await action(target, "get_group_member_list", { group_id: id });
      if (!isCurrent() || !access.canRead(chatId)) return null;
      if (!Array.isArray(data)) throw new Error("OneBot \u8FD4\u56DE\u7684\u7FA4\u6210\u5458\u5217\u8868\u65E0\u6548");
      return data.flatMap((member) => {
        const uin = String(member?.user_id ?? "");
        if (targetId(`private:${uin}`, "private") === null) return [];
        const name2 = String(member.card || member.nickname || uin);
        return [{ chatId: `private:${uin}`, kind: "private", name: name2, uin, memberCount: null, ownerIn: uin === provider.ownerUin }];
      });
    },
    readMessages(chatId, limit) {
      return readContext(feed, access, chatId, { limit });
    }
  };
  return {
    provider,
    /** 仅分发通过入库权限检查的实时消息。 */
    dispatch(rec) {
      if (rec.src !== "live" || !access.canRead(rec.chatId)) return;
      for (const handler of listeners) handler(rec);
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
  const expectedUin = () => {
    const expected = options.expectUin;
    return (typeof expected === "function" ? expected() : expected ?? "").trim();
  };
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
    const expected = expectedUin();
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
      let verified = expectedUin() === "";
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
import { readFileSync as readFileSync6 } from "node:fs";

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
  const saved = file && existsSync(file) ? JSON.parse(readFileSync6(file, "utf8")) : void 0;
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
async function queryContacts(args, runtime) {
  const chatId = asText(args.chatId);
  if (chatId) {
    const members = await runtime.provider.listMembers(chatId);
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
  const target = asTarget(args.target) ?? {
    kind: runtime.chatId.startsWith("group:") ? "group" : "private",
    chatId: runtime.chatId
  };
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
        if (wake.kind !== "scheduler" && options.canRead && !options.canRead(wake.rec.chatId)) return;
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

// src/host.ts
var name = "luma";
var inject = ["webServer"];
var PREFIX = "/luma/api";
var devMode = true;
function apply(ctx) {
  const logger = createLogger({ dsh: ctx });
  const log = logger.child("core");
  let liveAgent;
  let accountChanged = false;
  const control = createControl(logger, () => {
    accountChanged = true;
    liveAgent?.cancelForAccountChange();
  });
  let dispatchLive;
  let active = true;
  const runtime = createFeedRuntime({
    // 主人号每次现取：面板改号后权限短路与回补立即跟随（与 Policy 热生效口径一致）
    ownerUin: () => control.config().config.userQQ,
    selfUin: () => control.config().config.botQQ,
    log: logger.child("store"),
    dispatch: (rec) => dispatchLive?.(rec),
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
  const liveChat = createLiveChatProvider({
    runtime,
    account: () => control.config().config,
    endpoint: () => control.endpoint(),
    active: () => active
  });
  function startAgent(options) {
    return createAgentLoop({
      ...options,
      llm: () => createHostLlm({
        getLlm: () => ctx.get("llm"),
        getModel: () => ctx.get("agentDefaultModel")
      }),
      log: (line) => log.info(line)
    });
  }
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
  if (webServer && devMode) {
    const mock = createMockQQ(Date.now, dataDir("mock-qq.json"));
    registerMockRoutes({
      webServer,
      effect: (install, label) => ctx.effect(install, label),
      prefix: PREFIX,
      mock
    });
    const mockAgent = startAgent({
      provider: mock.provider,
      stateFile: dataDir("mock-agent.json"),
      recoveryMessages: () => mock.provider.listContacts().flatMap(
        (chat) => mock.provider.readMessages(chat.chatId, Infinity)
      )
    });
    ctx.effect(() => () => mockAgent.close(), "luma: \u6A21\u62DF Agent");
    registerAgentRoutes({
      webServer,
      effect: (install, label) => ctx.effect(install, label),
      prefix: PREFIX,
      agent: mockAgent
    });
    mock.setAgent((rec) => mockAgent.handle(rec));
  }
  const live = createEventClient({
    endpoint: () => control.endpoint(),
    expectUin: () => control.config().config.botQQ,
    onEvent: (ev) => {
      const { botQQ, userQQ } = control.config().config;
      const verified = botQQ !== "" && userQQ !== "" && botQQ !== userQQ && String(ev.self_id ?? "") === botQQ;
      if (active && verified) {
        if (!liveAgent) {
          const loop = startAgent({
            provider: liveChat.provider,
            stateFile: dataDir("agent.json"),
            canRead: (chatId) => runtime.access.canRead(chatId)
          });
          liveAgent = loop;
          if (accountChanged) loop.cancelForAccountChange();
          liveChat.provider.onMessage((rec) => loop.handle(rec));
        }
        dispatchLive = liveChat.dispatch;
      }
      try {
        runtime.ingress.onEvent(ev);
      } finally {
        dispatchLive = void 0;
      }
    },
    // 连接就绪 + 登录号核对通过（self_id 不符的会被丢弃并断开）→ 排一次 restart 回补；
    // 上面 SnowLuma 启动后那条仍然保留：没配 WS 地址时靠它兜底
    onReady: () => runtime.start(),
    onReconnect: ({ from, to }) => runtime.noteDisconnect(from, to),
    log: logger.child("gateway")
  });
  ctx.effect(
    () => () => {
      active = false;
      liveAgent?.close();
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
//# sourceMappingURL=data:application/json;base64,ewogICJ2ZXJzaW9uIjogMywKICAic291cmNlcyI6IFsic3JjL2NvcmUvc3RvcmUudHMiLCAic3JjL2NvcmUvbG9nZ2VyLnRzIiwgInNyYy9jb3JlL3JlZGFjdC50cyIsICJzcmMvaG9zdC9jb250cm9sLnRzIiwgInNyYy9jb3JlL2NvbmZpZy50cyIsICJzcmMvb25lYm90L2FjdGlvbi50cyIsICJzcmMvb25lYm90L3Nub3dsdW1hL2RldGVjdC50cyIsICJzcmMvb25lYm90L3Nub3dsdW1hL21hbmFnZXIudHMiLCAic3JjL29uZWJvdC9zbm93bHVtYS93ZWJ1aS50cyIsICJzcmMvaG9zdC9yb3V0ZXMudHMiLCAic3JjL21vY2stcXEvc3RhdGUudHMiLCAic3JjL21vY2stcXEvcm91dGVzLnRzIiwgInNyYy9tb2NrLXFxL2luZGV4LnRzIiwgInNyYy9xcS1tc2ctc3RvcmUvYWNjZXNzLnRzIiwgInNyYy9xcS1tc2ctc3RvcmUvYXVkaXQudHMiLCAic3JjL3FxLW1zZy1zdG9yZS9oaXN0b3J5LnRzIiwgInNyYy9xcS1tc2ctc3RvcmUvYmFja2ZpbGwudHMiLCAic3JjL3FxLW1zZy1zdG9yZS9jdXJzb3JzLnRzIiwgInNyYy9xcS1tc2ctc3RvcmUvZmVlZC50cyIsICJzcmMvcXEtbXNnLXN0b3JlL2luZ3Jlc3MudHMiLCAic3JjL3FxLW1zZy1zdG9yZS9ydW50aW1lLnRzIiwgInNyYy9xcS1tc2ctc3RvcmUvY29udGV4dC50cyIsICJzcmMvb25lYm90L2NoYXQtcHJvdmlkZXIudHMiLCAic3JjL29uZWJvdC9nYXRld2F5LnRzIiwgInNyYy9xcS1hZ2VudC1sb29wL3BlcnNpc3RlbmNlLnRzIiwgInNyYy9xcS1hZ2VudC1sb29wL3N0b3JlLnRzIiwgInNyYy9xcS1hZ2VudC1sb29wL2Nyb24udHMiLCAic3JjL3FxLWFnZW50LWxvb3AvcmVjb3ZlcnkudHMiLCAic3JjL3FxLWFnZW50LWxvb3AvcXVldWUudHMiLCAic3JjL3FxLWFnZW50LWxvb3Avcm91dGVyLnRzIiwgInNyYy9xcS1hZ2VudC1sb29wL3NjaGVkdWxlci50cyIsICJzcmMvcXEtYWdlbnQtbG9vcC90b29scy50cyIsICJzcmMvcXEtYWdlbnQtbG9vcC9wcm9tcHQudHMiLCAic3JjL3FxLWFnZW50LWxvb3AvbG9vcC50cyIsICJzcmMvcXEtYWdlbnQtbG9vcC9yb3V0ZXMudHMiLCAic3JjL3FxLWFnZW50LWxvb3AvbGxtLnRzIiwgInNyYy9xcS1hZ2VudC1sb29wL2luZGV4LnRzIiwgInNyYy9ob3N0LnRzIl0sCiAgInNvdXJjZXNDb250ZW50IjogWyIvLyBMdW1hIFx1MDBCNyBcdTY1NzBcdTYzNkVcdTc2RUVcdTVGNTVcdTRFMEUgSlNPTiBcdThCRkJcdTUxOTlcdUZGMDhcdTY3MkNcdTVDNDJcdTRFMERcdTRGOURcdThENTZcdTRFRkJcdTRGNTUgRFNIIC8gT25lQm90IFx1NEVFM1x1NzgwMVx1RkYwOVxyXG4vL1xyXG4vLyBcdTYyNDBcdTY3MDlcdTg0M0RcdTc2RDhcdTc2ODRcdTRFMUNcdTg5N0ZcdTkwRkRcdTY1M0UgJVVTRVJQUk9GSUxFJVxcLmRzaFxccGx1Z2lucy1kYXRhXFxsdW1hXFwgXHU0RTBCXHVGRjBDXHU5MUNEXHU4OEM1XHU1MzQ3XHU3RUE3XHU0RTBEXHU0RTIyXHUzMDAyXHJcbi8vIFx1NTE5OVx1NjU4N1x1NEVGNlx1NEUwMFx1NUY4Qlx1MzAwQ1x1NTE0OFx1NTE5OVx1NEUzNFx1NjVGNlx1NjU4N1x1NEVGNlx1NTE4RFx1NjUzOVx1NTQwRFx1MzAwRFx1RkYwQ1x1OTA3Rlx1NTE0RFx1OEZEQlx1N0EwQlx1ODhBQlx1NUYzQVx1Njc0MFx1NjVGNlx1NzU1OVx1NEUwQlx1NTM0QVx1NjIyQSBKU09OXHUzMDAyXHJcblxyXG5pbXBvcnQgeyBleGlzdHNTeW5jLCBta2RpclN5bmMsIHJlYWRGaWxlU3luYywgcmVuYW1lU3luYywgd3JpdGVGaWxlU3luYyB9IGZyb20gJ25vZGU6ZnMnXHJcbmltcG9ydCB7IGhvbWVkaXIgfSBmcm9tICdub2RlOm9zJ1xyXG5pbXBvcnQgeyBkaXJuYW1lLCBqb2luIH0gZnJvbSAnbm9kZTpwYXRoJ1xyXG5cclxuZXhwb3J0IHsgZXhpc3RzU3luYyB9XHJcblxyXG4vKipcclxuICogRFNIIFx1NEUzQlx1NzZFRVx1NUY1NVx1RkYxQVx1NEYxOFx1NTE0OFx1OEJGQlx1NzNBRlx1NTg4M1x1NTNEOFx1OTFDRiBEU0hfSE9NRVx1RkYwQ1x1NTQyNlx1NTIxOVx1NzUyOCB+Ly5kc2hcdTMwMDJcclxuICogQHJldHVybnMgRFNIIFx1NjU3MFx1NjM2RVx1NjgzOVx1NzZFRVx1NUY1NVx1NzY4NFx1N0VERFx1NUJGOVx1OERFRlx1NUY4NFx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIGRzaEhvbWUoKTogc3RyaW5nIHtcclxuICByZXR1cm4gcHJvY2Vzcy5lbnYuRFNIX0hPTUUgfHwgam9pbihob21lZGlyKCksICcuZHNoJylcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NjNEMlx1NEVGNlx1NjU3MFx1NjM2RVx1NzZFRVx1NUY1NVx1RkYxQVx1OUVEOFx1OEJBNCB+Ly5kc2gvcGx1Z2lucy1kYXRhL2x1bWEvXHVGRjBDXHU1M0VGXHU3NTI4IExVTUFfREFUQV9ESVIgXHU4OTg2XHU3NkQ2XHVGRjA4XHU2RDRCXHU4QkQ1XHU3NTI4XHVGRjA5XHUzMDAyXHJcbiAqIEBwYXJhbSBwYXJ0cyBcdTRGOURcdTZCMjFcdTYyRkNcdTU3MjhcdTY1NzBcdTYzNkVcdTc2RUVcdTVGNTVcdTU0MEVcdTk3NjJcdTc2ODRcdTVCNTBcdThERUZcdTVGODRcdTMwMDJcclxuICogQHJldHVybnMgXHU2MkZDXHU1OTdEXHU3Njg0XHU3RUREXHU1QkY5XHU4REVGXHU1Rjg0XHVGRjA4XHU0RTBEXHU0RkREXHU4QkMxXHU1QjU4XHU1NzI4XHVGRjA5XHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gZGF0YURpciguLi5wYXJ0czogc3RyaW5nW10pOiBzdHJpbmcge1xyXG4gIGNvbnN0IGJhc2UgPSBwcm9jZXNzLmVudi5MVU1BX0RBVEFfRElSIHx8IGpvaW4oZHNoSG9tZSgpLCAncGx1Z2lucy1kYXRhJywgJ2x1bWEnKVxyXG4gIHJldHVybiBqb2luKGJhc2UsIC4uLnBhcnRzKVxyXG59XHJcblxyXG4vKipcclxuICogXHU5MTREXHU3RjZFXHU2NTg3XHU0RUY2XHU4REVGXHU1Rjg0XHVGRjFBfi8uZHNoL3BsdWdpbnMtZGF0YS9sdW1hL2NvbmZpZy5qc29uXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1N0VERFx1NUJGOVx1OERFRlx1NUY4NFx1RkYwOFx1NEUwRFx1NEZERFx1OEJDMVx1NUI1OFx1NTcyOFx1RkYwOVx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIGNvbmZpZ0ZpbGUoKTogc3RyaW5nIHtcclxuICByZXR1cm4gZGF0YURpcignY29uZmlnLmpzb24nKVxyXG59XHJcblxyXG4vKipcclxuICogXHU3ODZFXHU0RkREXHU3NkVFXHU1RjU1XHU1QjU4XHU1NzI4XHVGRjA4XHU5MDEyXHU1RjUyXHU1MjFCXHU1RUZBXHVGRjA5XHUzMDAyXHJcbiAqIEBwYXJhbSBwYXRoIFx1NzZFRVx1NjgwN1x1NzZFRVx1NUY1NVx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTU0MENcdTRFMDBcdTRFMkFcdThERUZcdTVGODRcdUZGMENcdTY1QjlcdTRGQkZcdTk0RkVcdTVGMEZcdTRGN0ZcdTc1MjhcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBlbnN1cmVEaXIocGF0aDogc3RyaW5nKTogc3RyaW5nIHtcclxuICBta2RpclN5bmMocGF0aCwgeyByZWN1cnNpdmU6IHRydWUgfSlcclxuICByZXR1cm4gcGF0aFxyXG59XHJcblxyXG4vKipcclxuICogXHU4QkZCIEpTT04gXHU2NTg3XHU0RUY2XHVGRjFCXHU2NTg3XHU0RUY2XHU0RTBEXHU1QjU4XHU1NzI4XHUzMDAxXHU1MTg1XHU1QkI5XHU1NzRGXHU2Mzg5XHUzMDAxXHU1QjU3XHU2QkI1XHU3QzdCXHU1NzhCXHU0RTBEXHU1QkY5XHU5MEZEXHU5MDAwXHU1NkRFIGZhbGxiYWNrXHVGRjBDXHU0RTBEXHU2MjlCXHU1RjAyXHU1RTM4XHUzMDAyXHJcbiAqIEBwYXJhbSBmaWxlIFx1NjU4N1x1NEVGNlx1N0VERFx1NUJGOVx1OERFRlx1NUY4NFx1MzAwMlxyXG4gKiBAcGFyYW0gZmFsbGJhY2sgXHU5RUQ4XHU4QkE0XHU1MDNDXHVGRjA4XHU0RjIwXHU1MUZEXHU2NTcwXHU1MjE5XHU2QkNGXHU2QjIxXHU3M0IwXHU3Qjk3XHVGRjA5XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1ODlFM1x1Njc5MFx1NTFGQVx1NzY4NFx1NTAzQ1x1NjIxNiBmYWxsYmFja1x1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIHJlYWRKc29uPFQ+KGZpbGU6IHN0cmluZywgZmFsbGJhY2s6IFQpOiBUIHtcclxuICB0cnkge1xyXG4gICAgbGV0IHRleHQgPSByZWFkRmlsZVN5bmMoZmlsZSwgJ3V0ZjgnKVxyXG4gICAgaWYgKHRleHQuY2hhckNvZGVBdCgwKSA9PT0gMHhmZWZmKSB0ZXh0ID0gdGV4dC5zbGljZSgxKVxyXG4gICAgcmV0dXJuIEpTT04ucGFyc2UodGV4dCkgYXMgVFxyXG4gIH0gY2F0Y2gge1xyXG4gICAgcmV0dXJuIGZhbGxiYWNrXHJcbiAgfVxyXG59XHJcblxyXG4vKipcclxuICogXHU1MTk5IEpTT04gXHU2NTg3XHU0RUY2XHVGRjA4VVRGLThcdTMwMDEyIFx1N0E3QVx1NjgzQ1x1N0YyOVx1OEZEQlx1MzAwMVx1NTE0OFx1NTE5OVx1NEUzNFx1NjVGNlx1NjU4N1x1NEVGNlx1NTE4RFx1NjUzOVx1NTQwRFx1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gZmlsZSBcdTY1ODdcdTRFRjZcdTdFRERcdTVCRjlcdThERUZcdTVGODRcdUZGMENcdTcyMzZcdTc2RUVcdTVGNTVcdTRGMUFcdTgxRUFcdTUyQThcdTUyMUJcdTVFRkFcdTMwMDJcclxuICogQHBhcmFtIHZhbHVlIFx1NEVGQlx1NjEwRlx1NTNFRlx1NUU4Rlx1NTIxN1x1NTMxNlx1NTAzQ1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiB3cml0ZUpzb24oZmlsZTogc3RyaW5nLCB2YWx1ZTogdW5rbm93bik6IHZvaWQge1xyXG4gIGVuc3VyZURpcihkaXJuYW1lKGZpbGUpKVxyXG4gIGNvbnN0IHRtcCA9IGAke2ZpbGV9LnRtcC0ke3Byb2Nlc3MucGlkfWBcclxuICB3cml0ZUZpbGVTeW5jKHRtcCwgSlNPTi5zdHJpbmdpZnkodmFsdWUsIG51bGwsIDIpLCAndXRmOCcpXHJcbiAgcmVuYW1lU3luYyh0bXAsIGZpbGUpXHJcbn1cclxuIiwgIi8vIEx1bWEgXHUwMEI3IFx1NjVFNVx1NUZEN1x1RkYxQVx1NjMwOVx1NTkyOVx1NTE5OVx1NjU4N1x1NEVGNiArIFx1NTE4NVx1NUI1OFx1NzNBRlx1NUY2Mlx1N0YxM1x1NTFCMlx1N0VEOVx1OTc2Mlx1Njc3Rlx1NzcwQlx1MzAwMlx1NjI0MFx1NjcwOVx1NjU4N1x1NjcyQ1x1NTE0OFx1ODEzMVx1NjU0Rlx1MzAwMlxyXG4vL1xyXG4vLyBcdTRFM0FcdTRFQzBcdTRFNDhcdTRFMERcdTc2RjRcdTYzQTUgY29uc29sZS5sb2dcdUZGMUFcdTVCQkZcdTRFM0JcdThERDFcdTU3MjggRFNIIFx1NzY4NCBOb2RlIFx1OEZEQlx1N0EwQlx1OTFDQ1x1RkYwQ1x1OTc2Mlx1Njc3Rlx1ODk4MVx1ODBGRFx1NzcwQlx1NTIzMFx1MzAwQ1x1NTIxQVx1NjI0RFx1NTNEMVx1NzUxRlx1NEU4Nlx1NEVDMFx1NEU0OFx1MzAwRFx1RkYwQ1xyXG4vLyBcdTYyNDBcdTRFRTVcdTVGQzVcdTk4N0JcdTc1NTlcdTRFMDBcdTRFRkRcdTU3MjhcdTUxODVcdTVCNThcdTkxQ0NcdUZGMENcdTc1MzEgL2x1bWEvYXBpL2xvZ3MgXHU4QkZCXHU1MUZBXHU2NzY1XHUzMDAyXHJcblxyXG5pbXBvcnQgeyBhcHBlbmRGaWxlU3luYywgcmVhZGRpclN5bmMsIHJtU3luYywgc3RhdFN5bmMsIHVubGlua1N5bmMgfSBmcm9tICdub2RlOmZzJ1xyXG5pbXBvcnQgeyBqb2luIH0gZnJvbSAnbm9kZTpwYXRoJ1xyXG5cclxuaW1wb3J0IHsgZGF0YURpciwgZW5zdXJlRGlyIH0gZnJvbSAnLi9zdG9yZS5qcydcclxuaW1wb3J0IHsgcmVkYWN0IH0gZnJvbSAnLi9yZWRhY3QuanMnXHJcblxyXG4vKiogXHU2NUU1XHU1RkQ3XHU3RUE3XHU1MjJCXHVGRjA4XHU2NTcwXHU1MDNDXHU4RDhBXHU1OTI3XHU4RDhBXHU0RTI1XHU5MUNEXHVGRjBDXHU5NzYyXHU2NzdGXHU2MzA5XHU3RUE3XHU1MjJCXHU4RkM3XHU2RUU0XHU2NUY2XHU3NTI4XHVGRjA5XHUzMDAyICovXHJcbmV4cG9ydCB0eXBlIExvZ0xldmVsID0gJ2RlYnVnJyB8ICdpbmZvJyB8ICd3YXJuJyB8ICdlcnJvcidcclxuXHJcbi8qKiBcdTRFMDBcdTY3NjFcdTY1RTVcdTVGRDdcdUZGMUFcdTk3NjJcdTY3N0ZcdTUzOUZcdTY4MzdcdTVDNTVcdTc5M0FcdUZGMENcdTRFMERcdTUxOERcdTg5RTNcdTY3OTBcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBMb2dFbnRyeSB7XHJcbiAgLyoqIFx1NkJFQlx1NzlEMlx1NjVGNlx1OTVGNFx1NjIzM1x1MzAwMiAqL1xyXG4gIHQ6IG51bWJlclxyXG4gIC8qKiBcdTVERjJcdTY4M0NcdTVGMEZcdTUzMTZcdTc2ODQgSEg6bW06c3NcdTMwMDIgKi9cclxuICB0aW1lOiBzdHJpbmdcclxuICBsZXZlbDogTG9nTGV2ZWxcclxuICAvKiogXHU2NzY1XHU2RTkwXHU2ODA3XHU3QjdFXHVGRjFBY29yZSAvIG9uZWJvdCAvIHNub3dsdW1hXHUzMDAyICovXHJcbiAgYXJlYTogc3RyaW5nXHJcbiAgLyoqIFx1NURGMlx1ODEzMVx1NjU0Rlx1NzY4NFx1NkI2M1x1NjU4N1x1MzAwMiAqL1xyXG4gIHRleHQ6IHN0cmluZ1xyXG59XHJcblxyXG4vKiogXHU5NzYyXHU1NDExXHU2N0QwXHU0RTJBXHU1MzNBXHU1N0RGXHU3Njg0XHU2NUU1XHU1RkQ3XHU1MUZBXHU1M0UzXHVGRjA4bG9nZ2VyLmNoaWxkKC4uLikgXHU3Njg0XHU4RkQ0XHU1NkRFXHU1MDNDXHVGRjA5XHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgTG9nU2luayB7XHJcbiAgZGVidWcoLi4uYXJnczogdW5rbm93bltdKTogdm9pZFxyXG4gIGluZm8oLi4uYXJnczogdW5rbm93bltdKTogdm9pZFxyXG4gIHdhcm4oLi4uYXJnczogdW5rbm93bltdKTogdm9pZFxyXG4gIGVycm9yKC4uLmFyZ3M6IHVua25vd25bXSk6IHZvaWRcclxufVxyXG5cclxuLyoqIFx1NjVFNVx1NUZEN1x1NTY2OFx1RkYxQVx1OEQxRlx1OEQyM1x1NTE5OVx1NjU4N1x1NEVGNlx1MzAwMVx1NzU1OVx1N0YxM1x1NTFCMlx1MzAwMVx1OEY2Q1x1NTNEMVx1N0VEOSBEU0ggXHU4MUVBXHU1REYxXHU3Njg0IGxvZ2dlclx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIExvZ2dlciB7XHJcbiAgLyoqIFx1NTNENlx1NEUwMFx1NEUyQVx1NUUyNlx1NTMzQVx1NTdERlx1NjgwN1x1N0I3RVx1NzY4NFx1NjVFNVx1NUZEN1x1NTFGQVx1NTNFM1x1MzAwMiAqL1xyXG4gIGNoaWxkKGFyZWE6IHN0cmluZyk6IExvZ1NpbmtcclxuICAvKiogXHU1M0Q2XHU2NzAwXHU4RkQxXHU3Njg0XHU4MkU1XHU1RTcyXHU2NzYxXHVGRjA4XHU2NUIwXHU3Njg0XHU1NzI4XHU1NDBFXHVGRjA5XHUzMDAyICovXHJcbiAgcmVjZW50KGxpbWl0PzogbnVtYmVyKTogTG9nRW50cnlbXVxyXG4gIC8qKiBcdTZFMDVcdTdBN0FcdTUxODVcdTVCNThcdTdGMTNcdTUxQjJcdTU0OENcdTY1RTVcdTVGRDdcdTY1ODdcdTRFRjZcdUZGMDhcdThDMDNcdThCRDVcdTc1MjhcdTMwMENcdTZFMDVcdTdBN0FcdTYzRDJcdTRFRjZcdTY1NzBcdTYzNkVcdTMwMERcdUZGMDlcdTMwMDIgKi9cclxuICBjbGVhcigpOiB2b2lkXHJcbn1cclxuXHJcbi8qKiBEU0ggXHU1QkJGXHU0RTNCIGxvZ2dlciBcdTc2ODRcdTY3MDBcdTVDMEZcdTVGNjJcdTYwMDFcdUZGMDhcdTZDQTFcdTY3MDlcdTRFNUZcdTRFMERcdTVGNzFcdTU0Q0RcdTYzRDJcdTRFRjZcdTY1RTVcdTVGRDdcdUZGMDlcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBEc2hMb2dnZXJIb3N0IHtcclxuICBsb2dnZXI/OiB7XHJcbiAgICBpbmZvPyhtZXNzYWdlOiBzdHJpbmcpOiB2b2lkXHJcbiAgICB3YXJuPyhtZXNzYWdlOiBzdHJpbmcpOiB2b2lkXHJcbiAgICBlcnJvcj8obWVzc2FnZTogc3RyaW5nKTogdm9pZFxyXG4gIH1cclxufVxyXG5cclxuLyoqIFx1NTE4NVx1NUI1OFx1OTFDQ1x1NEZERFx1NzU1OVx1NTkxQVx1NUMxMVx1Njc2MVx1N0VEOVx1OTc2Mlx1Njc3Rlx1MzAwMiAqL1xyXG5jb25zdCBSSU5HX1NJWkUgPSA1MDBcclxuY29uc3QgTEVWRUxTOiByZWFkb25seSBMb2dMZXZlbFtdID0gWydkZWJ1ZycsICdpbmZvJywgJ3dhcm4nLCAnZXJyb3InXVxyXG5cclxuLyoqXHJcbiAqIFx1NjI4QVx1NEVGQlx1NjEwRlx1NTNDMlx1NjU3MFx1NjJGQ1x1NjIxMFx1NEUwMFx1ODg0Q1x1NjU4N1x1NjcyQ1x1RkYxQUVycm9yIFx1NTNENiBtZXNzYWdlXHVGRjBDXHU1QkY5XHU4QzYxXHU4RDcwIEpTT05cdTMwMDJcclxuICogQHBhcmFtIHZhbHVlIFx1NTM1NVx1NEUyQVx1NTNDMlx1NjU3MFx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTUzRUZcdTc2RjRcdTYzQTVcdTUxOTlcdThGREJcdTY1RTVcdTVGRDdcdTc2ODRcdTVCNTdcdTdCMjZcdTRFMzJcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIGZvcm1hdCh2YWx1ZTogdW5rbm93bik6IHN0cmluZyB7XHJcbiAgaWYgKHZhbHVlIGluc3RhbmNlb2YgRXJyb3IpIHJldHVybiB2YWx1ZS5tZXNzYWdlXHJcbiAgaWYgKHR5cGVvZiB2YWx1ZSA9PT0gJ3N0cmluZycpIHJldHVybiB2YWx1ZVxyXG4gIHRyeSB7XHJcbiAgICByZXR1cm4gSlNPTi5zdHJpbmdpZnkodmFsdWUpXHJcbiAgfSBjYXRjaCB7XHJcbiAgICByZXR1cm4gU3RyaW5nKHZhbHVlKVxyXG4gIH1cclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NTIxQlx1NUVGQVx1NjVFNVx1NUZEN1x1NTY2OFx1MzAwMlxyXG4gKiBAcGFyYW0gb3B0aW9ucy5kc2ggRFNIIFx1NUJCRlx1NEUzQlx1NEUwQVx1NEUwQlx1NjU4N1x1RkYwOFx1NjcwOSBsb2dnZXIgXHU1QzMxXHU1NDBDXHU2QjY1XHU4RjZDXHU0RTAwXHU0RUZEXHU4RkM3XHU1M0JCXHVGRjBDXHU2NUI5XHU0RkJGXHU1NzI4IERTSCBcdTdFQzhcdTdBRUZcdTkxQ0NcdTc3MEJcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIG9wdGlvbnMucmV0YWluRGF5cyBcdTY1RTVcdTVGRDdcdTY1ODdcdTRFRjZcdTRGRERcdTc1NTlcdTU5MjlcdTY1NzBcdUZGMENcdThEODVcdTY3MUZcdTU3MjhcdTRFMEJcdTZCMjFcdTUxOTlcdTY1RTVcdTVGRDdcdTY1RjZcdTZFMDVcdTc0MDZcdTMwMDJcclxuICogQHJldHVybnMgXHU2NUU1XHU1RkQ3XHU1NjY4XHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gY3JlYXRlTG9nZ2VyKG9wdGlvbnM6IHsgZHNoPzogRHNoTG9nZ2VySG9zdDsgcmV0YWluRGF5cz86IG51bWJlciB9ID0ge30pOiBMb2dnZXIge1xyXG4gIGNvbnN0IHJldGFpbkRheXMgPSBvcHRpb25zLnJldGFpbkRheXMgPz8gMTRcclxuICBjb25zdCByaW5nOiBMb2dFbnRyeVtdID0gW11cclxuICBsZXQgbGFzdENsZWFudXAgPSAwXHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NTIyMFx1NjM4OVx1OEQ4NVx1OEZDN1x1NEZERFx1NzU1OVx1NTkyOVx1NjU3MFx1NzY4NFx1NjVFNVx1NUZEN1x1NjU4N1x1NEVGNlx1RkYwOFx1NjcwMFx1NTkxQSA2IFx1NUMwRlx1NjVGNlx1NTA1QVx1NEUwMFx1NkIyMVx1RkYwOVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIGNsZWFudXAoKTogdm9pZCB7XHJcbiAgICBjb25zdCBub3cgPSBEYXRlLm5vdygpXHJcbiAgICBpZiAobm93IC0gbGFzdENsZWFudXAgPCA2ICogMzYwMF8wMDApIHJldHVyblxyXG4gICAgbGFzdENsZWFudXAgPSBub3dcclxuICAgIGNvbnN0IGRpciA9IGVuc3VyZURpcihkYXRhRGlyKCdsb2dzJykpXHJcbiAgICB0cnkge1xyXG4gICAgICBmb3IgKGNvbnN0IG5hbWUgb2YgcmVhZGRpclN5bmMoZGlyKSkge1xyXG4gICAgICAgIGNvbnN0IHBhdGggPSBqb2luKGRpciwgbmFtZSlcclxuICAgICAgICBpZiAobm93IC0gc3RhdFN5bmMocGF0aCkubXRpbWVNcyA+IHJldGFpbkRheXMgKiA4NjQwMF8wMDApIHVubGlua1N5bmMocGF0aClcclxuICAgICAgfVxyXG4gICAgfSBjYXRjaCB7XHJcbiAgICAgIC8vIFx1NkUwNVx1NzQwNlx1NTkzMVx1OEQyNVx1NEUwRFx1NUY3MVx1NTRDRFx1NTE5OVx1NjVFNVx1NUZEN1xyXG4gICAgfVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU1MTk5XHU0RTAwXHU2NzYxXHU2NUU1XHU1RkQ3XHVGRjFBXHU4MTMxXHU2NTRGIFx1MjE5MiBcdThGREJcdTczQUZcdTVGNjJcdTdGMTNcdTUxQjIgXHUyMTkyIFx1OEZGRFx1NTJBMFx1NjU4N1x1NEVGNiBcdTIxOTIgXHU4RjZDXHU3RUQ5IERTSFx1MzAwMlxyXG4gICAqIEBwYXJhbSBsZXZlbCBcdTdFQTdcdTUyMkJcdTMwMDJcclxuICAgKiBAcGFyYW0gYXJlYSBcdTUzM0FcdTU3REZcdTY4MDdcdTdCN0VcdTMwMDJcclxuICAgKiBAcGFyYW0gbWVzc2FnZSBcdTY3MkFcdTgxMzFcdTY1NEZcdTc2ODRcdTZCNjNcdTY1ODdcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTUxOTlcdTUxNjVcdTc2ODRcdTkwQTNcdTY3NjFcdThCQjBcdTVGNTVcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiB3cml0ZShsZXZlbDogTG9nTGV2ZWwsIGFyZWE6IHN0cmluZywgbWVzc2FnZTogc3RyaW5nKTogTG9nRW50cnkge1xyXG4gICAgY29uc3QgdGV4dCA9IHJlZGFjdChtZXNzYWdlKVxyXG4gICAgY29uc3Qgbm93ID0gbmV3IERhdGUoKVxyXG4gICAgY29uc3QgcGFkID0gKG46IG51bWJlcik6IHN0cmluZyA9PiBTdHJpbmcobikucGFkU3RhcnQoMiwgJzAnKVxyXG4gICAgY29uc3QgZGF5ID0gYCR7bm93LmdldEZ1bGxZZWFyKCl9LSR7cGFkKG5vdy5nZXRNb250aCgpICsgMSl9LSR7cGFkKG5vdy5nZXREYXRlKCkpfWBcclxuICAgIGNvbnN0IHRpbWUgPSBgJHtwYWQobm93LmdldEhvdXJzKCkpfToke3BhZChub3cuZ2V0TWludXRlcygpKX06JHtwYWQobm93LmdldFNlY29uZHMoKSl9YFxyXG4gICAgY29uc3QgZW50cnk6IExvZ0VudHJ5ID0geyB0OiBub3cuZ2V0VGltZSgpLCB0aW1lLCBsZXZlbCwgYXJlYSwgdGV4dCB9XHJcbiAgICByaW5nLnB1c2goZW50cnkpXHJcbiAgICBpZiAocmluZy5sZW5ndGggPiBSSU5HX1NJWkUpIHJpbmcuc2hpZnQoKVxyXG4gICAgdHJ5IHtcclxuICAgICAgYXBwZW5kRmlsZVN5bmMoXHJcbiAgICAgICAgam9pbihlbnN1cmVEaXIoZGF0YURpcignbG9ncycpKSwgYGx1bWEtJHtkYXl9LmxvZ2ApLFxyXG4gICAgICAgIGAke2RheX0gJHt0aW1lfSBbJHtsZXZlbH1dIFske2FyZWF9XSAke3RleHR9XFxuYCxcclxuICAgICAgICAndXRmOCcsXHJcbiAgICAgIClcclxuICAgIH0gY2F0Y2gge1xyXG4gICAgICAvLyBcdTc4QzFcdTc2RDhcdTZFRTEgLyBcdTY3NDNcdTk2NTBcdTRFMERcdThEQjNcdTY1RjZcdTUzRUFcdTc1NTlcdTUxODVcdTVCNThcdTkxQ0NcdTc2ODRcclxuICAgIH1cclxuICAgIHRyeSB7XHJcbiAgICAgIGNvbnN0IGhvc3QgPSBvcHRpb25zLmRzaD8ubG9nZ2VyXHJcbiAgICAgIGNvbnN0IGxpbmUgPSBgbHVtYVske2FyZWF9XTogJHt0ZXh0fWBcclxuICAgICAgaWYgKGxldmVsID09PSAnZXJyb3InKSBob3N0Py5lcnJvcj8uKGxpbmUpXHJcbiAgICAgIGVsc2UgaWYgKGxldmVsID09PSAnd2FybicpIGhvc3Q/Lndhcm4/LihsaW5lKVxyXG4gICAgICBlbHNlIGlmIChsZXZlbCA9PT0gJ2luZm8nKSBob3N0Py5pbmZvPy4obGluZSlcclxuICAgIH0gY2F0Y2gge1xyXG4gICAgICAvLyBEU0ggbG9nZ2VyIFx1NUY2Mlx1NzJCNlx1NTNEOFx1NEU4Nlx1NEU1Rlx1NEUwRFx1NUY3MVx1NTRDRFx1NjcyQ1x1NjNEMlx1NEVGNlx1NjVFNVx1NUZEN1xyXG4gICAgfVxyXG4gICAgY2xlYW51cCgpXHJcbiAgICByZXR1cm4gZW50cnlcclxuICB9XHJcblxyXG4gIHJldHVybiB7XHJcbiAgICBjaGlsZChhcmVhOiBzdHJpbmcpOiBMb2dTaW5rIHtcclxuICAgICAgY29uc3Qgc2luayA9IHt9IGFzIExvZ1NpbmtcclxuICAgICAgZm9yIChjb25zdCBsZXZlbCBvZiBMRVZFTFMpIHtcclxuICAgICAgICBzaW5rW2xldmVsXSA9ICguLi5hcmdzOiB1bmtub3duW10pOiB2b2lkID0+IHtcclxuICAgICAgICAgIHdyaXRlKGxldmVsLCBhcmVhLCBhcmdzLm1hcChmb3JtYXQpLmpvaW4oJyAnKSlcclxuICAgICAgICB9XHJcbiAgICAgIH1cclxuICAgICAgcmV0dXJuIHNpbmtcclxuICAgIH0sXHJcbiAgICByZWNlbnQobGltaXQgPSAyMDApOiBMb2dFbnRyeVtdIHtcclxuICAgICAgcmV0dXJuIHJpbmcuc2xpY2UoLWxpbWl0KVxyXG4gICAgfSxcclxuICAgIGNsZWFyKCk6IHZvaWQge1xyXG4gICAgICByaW5nLmxlbmd0aCA9IDBcclxuICAgICAgdHJ5IHtcclxuICAgICAgICBybVN5bmMoZGF0YURpcignbG9ncycpLCB7IHJlY3Vyc2l2ZTogdHJ1ZSwgZm9yY2U6IHRydWUgfSlcclxuICAgICAgfSBjYXRjaCB7XHJcbiAgICAgICAgLy8gXHU1MjIwXHU0RTBEXHU2Mzg5XHU1QzMxXHU3NTU5XHU3NzQwXHVGRjBDXHU0RTBEXHU1RjcxXHU1NENEXHU5MTREXHU3RjZFXHU5MUNEXHU3RjZFXHJcbiAgICAgIH1cclxuICAgIH0sXHJcbiAgfVxyXG59XHJcbiIsICIvLyBMdW1hIFx1MDBCNyBcdTgxMzFcdTY1NEZcdUZGMUF0b2tlblx1MzAwMVx1NUJDNlx1NzgwMVx1MzAwMUNvb2tpZSBcdTRFMERcdThCQjhcdTUzOUZcdTY4MzdcdTUxRkFcdTczQjBcdTU3MjhcdTY1RTVcdTVGRDdcdTU0OENcdTk3NjJcdTY3N0ZcdTYzQTVcdTUzRTNcdTkxQ0NcdTMwMDJcclxuXHJcbi8qKiBcdTU2RkFcdTVCOUFcdTg5QzRcdTUyMTlcdUZGMUFcdTVFMzhcdTg5QzFcdTc2ODRcdTMwMENcdTc3MEJcdThENzdcdTY3NjVcdTVDMzFcdTY2MkZcdTVCQzZcdTk0QTVcdTMwMERcdTc2ODRcdTUxOTlcdTZDRDVcdUZGMENcdTRFMDBcdTVGOEJcdTYyQjlcdTYyMTAgKioqXHUzMDAyICovXHJcbmNvbnN0IFBBVFRFUk5TOiBSZWFkb25seUFycmF5PHJlYWRvbmx5IFtSZWdFeHAsIHN0cmluZ10+ID0gW1xyXG4gIC8vIEF1dGhvcml6YXRpb246IEJlYXJlciB4eHhcdUZGMDhcdTg5ODFcdTUxNDhcdTRFOEVcdTRFMEJcdTk3NjJcdTc2ODQga2V5PXZhbHVlXHVGRjBDXHU1NDI2XHU1MjE5XHU1M0VBXHU1MjY5IFwiQmVhcmVyXCIgXHU4OEFCXHU2MkI5XHU2Mzg5XHVGRjA5XHJcbiAgWy8oQXV0aG9yaXphdGlvbltcIiddP1xccypbOj1dXFxzKltcIiddPykoPzpCZWFyZXJcXHMrKT9bQS1aYS16MC05Ll9+Ky89LV17OCx9L2dpLCAnJDEqKionXSxcclxuICAvLyBrZXk9dmFsdWUgLyBrZXk6IHZhbHVlXHJcbiAgW1xyXG4gICAgLygoPzphY2Nlc3NbXy1dP3Rva2VufHRva2VufHBhc3N3b3JkfHBhc3N3ZHxwd2R8c2VjcmV0fGFwaVtfLV0/a2V5fGNvb2tpZXxhdXRob3JpemF0aW9uKVtcIiddP1xccypbOj1dXFxzKltcIiddPykoW15cXHNcIicsOyZdezQsfSkvZ2ksXHJcbiAgICAnJDEqKionLFxyXG4gIF0sXHJcbiAgLy8gQmVhcmVyIHh4eFxyXG4gIFsvKEJlYXJlclxccyspW0EtWmEtejAtOS5ffisvPS1dezgsfS9nLCAnJDEqKionXSxcclxuICAvLyBzay0gXHU1RjAwXHU1OTM0XHU3Njg0XHU1QkM2XHU5NEE1XHJcbiAgWy9cXGJzay1bQS1aYS16MC05Xy1dezE2LH1cXGIvZywgJ3NrLSoqKiddLFxyXG4gIC8vIFVSTCBcdTY3RTVcdThCRTJcdTUzQzJcdTY1NzBcdTkxQ0NcdTc2ODQgdG9rZW5cclxuICBbLyhbPyZdKD86dG9rZW58YWNjZXNzX3Rva2VufGtleSk9KVteJlxcc10rL2dpLCAnJDEqKionXSxcclxuXVxyXG5cclxuLyoqIFx1OEZEMFx1ODg0Q1x1NjVGNlx1NzY3Qlx1OEJCMFx1NzY4NFx1NjU0Rlx1NjExRlx1NTAzQ1x1RkYwOFx1NkJENFx1NTk4Mlx1NUY1M1x1NTI0RCBPbmVCb3QgdG9rZW5cdUZGMDlcdUZGMUFcdTUxRkFcdTczQjBcdTVDMzFcdTY1NzRcdTZCQjVcdTY2RkZcdTYzNjJcdTMwMDIgKi9cclxuY29uc3Qga25vd24gPSBuZXcgU2V0PHN0cmluZz4oKVxyXG5cclxuLyoqXHJcbiAqIFx1NzY3Qlx1OEJCMFx1NEUwMFx1NEUyQVx1NjU0Rlx1NjExRlx1NTAzQ1x1RkYwQ1x1NEU0Qlx1NTQwRVx1NjI0MFx1NjcwOVx1NjVFNVx1NUZENyAvIFx1NjNBNVx1NTNFM1x1NjU4N1x1NjcyQ1x1OTFDQ1x1NTFGQVx1NzNCMFx1NUI4M1x1OTBGRFx1NEYxQVx1ODhBQlx1NjJCOVx1NjM4OVx1MzAwMlxyXG4gKiBAcGFyYW0gdmFsdWUgXHU2NTRGXHU2MTFGXHU1MDNDXHVGRjFCXHU3N0VEXHU0RThFIDYgXHU1QjU3XHU3QjI2XHU3Njg0XHU0RTBEXHU3NjdCXHU4QkIwXHVGRjA4XHU1OTJBXHU1QkI5XHU2NjEzXHU4QkVGXHU0RjI0XHU2QjYzXHU1RTM4XHU2NTg3XHU2NzJDXHVGRjA5XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIHJlZ2lzdGVyU2VjcmV0KHZhbHVlOiB1bmtub3duKTogdm9pZCB7XHJcbiAgY29uc3QgdGV4dCA9IFN0cmluZyh2YWx1ZSA/PyAnJylcclxuICBpZiAodGV4dC5sZW5ndGggPj0gNikga25vd24uYWRkKHRleHQpXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTYyOEFcdTRFMDBcdTZCQjVcdTY1ODdcdTY3MkNcdTkxQ0NcdTVERjJcdTc3RTVcdTc2ODRcdTY1NEZcdTYxMUZcdTUwM0NcdTMwMDFcdTVFMzhcdTg5QzFcdTVCQzZcdTk0QTVcdTUxOTlcdTZDRDVcdTUxNjhcdTkwRThcdTY2RkZcdTYzNjJcdTYyMTAgKioqXHUzMDAyXHJcbiAqIEBwYXJhbSB0ZXh0IFx1NTM5Rlx1NTlDQlx1NjU4N1x1NjcyQ1x1RkYwOFx1NEVGQlx1NjEwRlx1N0M3Qlx1NTc4Qlx1RkYwQ1x1NTE4NVx1OTBFOFx1OEY2Q1x1NUI1N1x1N0IyNlx1NEUzMlx1RkYwOVx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTgxMzFcdTY1NEZcdTU0MEVcdTc2ODRcdTY1ODdcdTY3MkNcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiByZWRhY3QodGV4dDogdW5rbm93bik6IHN0cmluZyB7XHJcbiAgbGV0IG91dCA9IFN0cmluZyh0ZXh0ID8/ICcnKVxyXG4gIGZvciAoY29uc3QgdmFsdWUgb2Yga25vd24pIHtcclxuICAgIGlmICh2YWx1ZSAmJiBvdXQuaW5jbHVkZXModmFsdWUpKSBvdXQgPSBvdXQuc3BsaXQodmFsdWUpLmpvaW4oJyoqKicpXHJcbiAgfVxyXG4gIGZvciAoY29uc3QgW3JlLCByZXBdIG9mIFBBVFRFUk5TKSBvdXQgPSBvdXQucmVwbGFjZShyZSwgcmVwKVxyXG4gIHJldHVybiBvdXRcclxufVxyXG4iLCAiLy8gTHVtYSBcdTAwQjcgXHU2M0E3XHU1MjM2XHU5NzYyXHVGRjFBXHU5MTREXHU3RjZFXHUzMDAxU25vd0x1bWEgXHU4RkRCXHU3QTBCXHU0RTBFXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU2M0E1XHU1MTY1XHUzMDAxXHU5NzYyXHU2NzdGXHU3MkI2XHU2MDAxXHUzMDAyXG4vL1xuLy8gXHUyNkEwIFFRIFx1N0Y1MVx1NTE3M1x1RkYwOE9uZUJvdFx1RkYwOVx1NzY4NFx1OEZERVx1NjNBNVx1OTAzQlx1OEY5MVx1NURGMlx1NzlGQlx1OTY2NFx1RkYwQ1x1N0I0OVx1Nzc0MFx1OTFDRFx1NTE5OVx1RkYxQVx1OEZEOVx1OTFDQ1x1NEUwRFx1NjMwMVx1NjcwOVx1NEVGQlx1NEY1NVx1OEZERVx1NjNBNVx1NzJCNlx1NjAwMVx1RkYwQ1xuLy8gICBcdTUzRUFcdTRGRERcdTc1NTlcdTMwMENcdThCRkIgU25vd0x1bWEgXHU5MTREXHU3RjZFXHU5MUNDXHU3Njg0XHU1NzMwXHU1NzQwXHUzMDBEXHU4RkQ5XHU0RTAwXHU0RTJBXHU4MEZEXHU1MjlCXHVGRjA4XHU3NTI4XHU2NzY1XHU1MjI0XHU2NUFEXHU1QjgzXHU2NzA5XHU2Q0ExXHU2NzA5XHU1NzI4XHU4REQxXHUzMDAxXHU3QUVGXHU1M0UzXHU1NzI4XHU1NEVBXHVGRjA5XHUzMDAyXG4vLyBcdTUyMDZcdTVDNDJcdUZGMUFcdThGRDlcdTkxQ0NcdTUzRUFcdThCQTRcdTMwMENcdTkxNERcdTdGNkUgKyBTbm93THVtYSBcdTdCQTFcdTc0MDZcdTU2NjggKyBcdTg0M0RcdTc2RDhcdTMwMERcdUZGMENcdTRFMERcdThCQTQgSFRUUFx1RkYwOHJlcS9yZXMgXHU1NzI4IGhvc3Qvcm91dGVzLnRzXHVGRjA5XHUzMDAxXG4vLyBcdTRFMERcdThCQTRcdTk3NjJcdTY3N0YgVUlcdUZGMENcdTYyNDBcdTRFRTVcdTgwRkRcdTgxMzFcdTc5QkIgd2ViU2VydmVyIFx1NTM1NVx1NzJFQ1x1NkQ0Qlx1OEJENVx1MzAwMlxuXG5pbXBvcnQgeyBzcGF3biB9IGZyb20gJ25vZGU6Y2hpbGRfcHJvY2VzcydcbmltcG9ydCB7IHJtU3luYyB9IGZyb20gJ25vZGU6ZnMnXG5cbmltcG9ydCB7IGxvYWRDb25maWcsIG1lcmdlQ29uZmlnLCBzYXZlQ29uZmlnIH0gZnJvbSAnLi4vY29yZS9jb25maWcuanMnXG5pbXBvcnQgdHlwZSB7IEx1bWFDb25maWcgfSBmcm9tICcuLi9jb3JlL2NvbmZpZy5qcydcbmltcG9ydCB0eXBlIHsgTG9nZ2VyLCBMb2dFbnRyeSB9IGZyb20gJy4uL2NvcmUvbG9nZ2VyLmpzJ1xuaW1wb3J0IHsgcmVnaXN0ZXJTZWNyZXQgfSBmcm9tICcuLi9jb3JlL3JlZGFjdC5qcydcbmltcG9ydCB7IGNvbmZpZ0ZpbGUsIGRhdGFEaXIsIGVuc3VyZURpciB9IGZyb20gJy4uL2NvcmUvc3RvcmUuanMnXG5pbXBvcnQgeyBjYWxsQWN0aW9uLCBmYWlsVGV4dCB9IGZyb20gJy4uL29uZWJvdC9hY3Rpb24uanMnXG5pbXBvcnQgeyBkZXRlY3RJbnN0YWxsLCBET1dOTE9BRF9QQUdFLCByZWFkT25lQm90RW5kcG9pbnQgfSBmcm9tICcuLi9vbmVib3Qvc25vd2x1bWEvZGV0ZWN0LmpzJ1xuaW1wb3J0IHR5cGUgeyBEZXRlY3RlZEVuZHBvaW50LCBJbnN0YWxsSW5mbyB9IGZyb20gJy4uL29uZWJvdC9zbm93bHVtYS9kZXRlY3QuanMnXG5pbXBvcnQgeyBjcmVhdGVTbm93THVtYU1hbmFnZXIsIGRlc2NyaWJlUHJvY2Vzc0xpc3RFcnJvciB9IGZyb20gJy4uL29uZWJvdC9zbm93bHVtYS9tYW5hZ2VyLmpzJ1xuaW1wb3J0IHR5cGUgeyBBdHRhY2hSZXN1bHQsIFNub3dMdW1hTWFuYWdlciB9IGZyb20gJy4uL29uZWJvdC9zbm93bHVtYS9tYW5hZ2VyLmpzJ1xuaW1wb3J0IHR5cGUgeyBTbm93THVtYVByb2Nlc3MgfSBmcm9tICcuLi9vbmVib3Qvc25vd2x1bWEvd2VidWkuanMnXG5cbi8qKiBcdTk3NjJcdTY3N0YgL3N0YXR1cyBcdThGRDRcdTU2REVcdTc2ODRcdTVCOENcdTY1NzRcdTVGRUJcdTcxNjdcdUZGMDhcdTUyNERcdTdBRUYgc3JjL2NsaWVudC9hcGkudHMgXHU3Njg0IFN0YXR1c1BheWxvYWQgXHU0RTBFXHU2QjY0XHU1QkY5XHU1RTk0XHVGRjA5XHUzMDAyICovXG5leHBvcnQgaW50ZXJmYWNlIFBhbmVsU3RhdHVzIHtcbiAgb2s6IHRydWVcbiAgYm90UVE6IHN0cmluZ1xuICAvKiogXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU3Njg0XHU2NjM1XHU3OUYwXHVGRjA4XHU0RUNFXHU4RkRCXHU3QTBCXHU1MjE3XHU4ODY4XHU5MUNDXHU4QkE0XHU1MjMwXHU3Njg0XHVGRjFCXHU4RkQ4XHU2Q0ExXHU4QkE0XHU1MjMwXHU1QzMxXHU2NjJGXHU3QTdBXHU0RTMyXHVGRjA5XHUzMDAyICovXG4gIGJvdE5pY2tuYW1lOiBzdHJpbmdcbiAgc25vd2x1bWE6IHtcbiAgICBkaXI6IHN0cmluZ1xuICAgIGluc3RhbGxlZDogYm9vbGVhblxuICAgIHJlYXNvbjogc3RyaW5nXG4gICAgdmVyc2lvbjogc3RyaW5nXG4gICAgLyoqIFNub3dMdW1hIFx1OTE0RFx1N0Y2RVx1OTFDQ1x1OEJGQlx1NTIzMFx1NzY4NCBPbmVCb3QgXHU1NzMwXHU1NzQwXHVGRjA4XHU4QkNBXHU2NUFEXHU3NTI4XHVGRjFBXHU3QUVGXHU1M0UzXHU5MTREXHU1NzI4XHU1NEVBXHVGRjA5XHUzMDAyICovXG4gICAgZW5kcG9pbnRGb3VuZDogYm9vbGVhblxuICAgIGh0dHBVcmw6IHN0cmluZ1xuICAgIHdzVXJsOiBzdHJpbmdcbiAgICAvKiogXHU3M0IwXHU1NzI4XHU2NzA5XHU2Q0ExXHU2NzA5XHU1NzI4XHU4RkQwXHU4ODRDXHVGRjA4XHU2M0E3XHU1MjM2XHU1M0YwXHU4MEZEXHU1NkRFXHU4QkREXHVGRjBDXHU2MjE2XHU3QUVGXHU1M0UzXHU1NzI4XHU3NkQxXHU1NDJDXHVGRjBDXHU2MjE2XHU2M0QyXHU0RUY2XHU1NDJGXHU1MkE4XHU3Njg0XHU4RkRCXHU3QTBCXHU4RkQ4XHU2RDNCXHU3NzQwXHVGRjA5XHUzMDAyICovXG4gICAgcnVubmluZzogYm9vbGVhblxuICAgIC8qKiBcdTk3NjJcdTY3N0ZcdTUyMUFcdTcwQjlcdTRFODZcdTMwMENcdTU0MkZcdTUyQThcdTMwMERcdUZGMENcdThGRDhcdTU3MjhcdTdCNDlcdTdFRDNcdTY3OUNcdTMwMDIgKi9cbiAgICBzdGFydGluZzogYm9vbGVhblxuICAgIC8qKiBcdTZCQ0ZcdTZCMjFcdTU0MkZcdTUyQTggRFNIIFx1NjVGNlx1ODFFQVx1NTJBOFx1NTQyRlx1NTJBOFx1RkYwOFx1OTc2Mlx1Njc3Rlx1NUYwMFx1NTE3M1x1RkYwOVx1MzAwMiAqL1xuICAgIGF1dG9TdGFydDogYm9vbGVhblxuICAgIC8qKiBcdTY2MkZcdTRFMERcdTY2MkZcdTYzRDJcdTRFRjZcdTgxRUFcdTVERjFcdTU0MkZcdTUyQThcdTc2ODRcdThGRDlcdTRFMkFcdThGREJcdTdBMEJcdTMwMDIgKi9cbiAgICBvd25zOiBib29sZWFuXG4gICAgLyoqIFx1NjNBN1x1NTIzNlx1NTNGMFx1RkYwOFdlYlVJXHVGRjA5XHU4RkQ5XHU0RTAwXHU0RkE3XHVGRjFBXHU5NzYyXHU2NzdGXHU4OTgxXHU3NTI4XHU1QjgzXHU1MjI0XHU2NUFEXHUzMDBDXHU4MEZEXHU0RTBEXHU4MEZEXHU2M0E1XHU1MTY1XHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHUzMDBEXHUzMDAyICovXG4gICAgd2VidWk6IHtcbiAgICAgIC8qKiBcdTYzQTdcdTUyMzZcdTUzRjBcdTU3MzBcdTU3NDBcdTMwMDIgKi9cbiAgICAgIHVybDogc3RyaW5nXG4gICAgICAvKiogXHU2M0QyXHU0RUY2XHU2NzAwXHU4RkQxXHU0RTAwXHU2QjIxXHU1REYyXHU3N0U1XHU3Njg0XHU3NjdCXHU1RjU1XHU3RUQzXHU4QkJBXHVGRjA4XHU0RTBEXHU1MThEXHU3NTI4XHU4RjZFXHU4QkUyXHU4OUU2XHU1M0QxXHU3NjdCXHU1RjU1XHVGRjA5XHUzMDAyICovXG4gICAgICBsb2dnZWRJbjogYm9vbGVhblxuICAgICAgLyoqIFx1NzY3Qlx1NUY1NVx1NEUwRFx1NEUwQVx1NjVGNlx1NzY4NFx1NEUwMFx1NTNFNVx1NEVCQVx1OEJERFx1MzAwMiAqL1xuICAgICAgbWVzc2FnZTogc3RyaW5nXG4gICAgICAvKiogXHU3NjdCXHU1RjU1XHU3MkI2XHU2MDAxXHU1MjA2XHU3QzdCXHVGRjFBdW5rbm93biAvIHVuYXV0aG9yaXplZCAvIG11c3QtY2hhbmdlIC8gbG9ja2VkIC8gc3RhbGUgXHU3QjQ5XHUzMDAyICovXG4gICAgICBjb2RlOiBzdHJpbmdcbiAgICAgIC8qKiBcdTVCQzZcdTc4MDFcdTY2MkZcdTYzRDJcdTRFRjZcdTgxRUFcdTUyQThcdTc1MUZcdTYyMTBcdTc2ODRcdUZGMDhcdTk3NjJcdTY3N0ZcdTUzRUZcdTRFRTVcdTY2M0VcdTc5M0FcdUZGMDlcdTMwMDIgKi9cbiAgICAgIHBhc3N3b3JkQXV0bzogYm9vbGVhblxuICAgIH1cbiAgICAvKiogXHU2NzAwXHU4RkQxXHU0RTAwXHU2QjIxXHUzMDBDXHU2M0E1XHU1MTY1XHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHUzMDBEXHU3Njg0XHU3RUQzXHU4QkJBXHUzMDAyICovXG4gICAgYXR0YWNoOiBBdHRhY2hSZXN1bHRcbiAgfVxuICBjb25maWdGaWxlOiBzdHJpbmdcbiAgZG93bmxvYWRQYWdlOiBzdHJpbmdcbiAgbG9nczogTG9nRW50cnlbXVxufVxuXG4vKiogXHU2M0E3XHU1MjM2XHU5NzYyXHU1QkY5XHU1OTE2XHU2NkI0XHU5NzMyXHU3Njg0XHU1MkE4XHU0RjVDXHVGRjFBXHU4REVGXHU3NTMxXHU1QzQyXHU5MDEwXHU0RTJBXHU4RjZDXHU1M0QxXHVGRjBDXHU4MUVBXHU4RUFCXHU0RTBEXHU1MDVBXHU0RTFBXHU1MkExXHU1MjI0XHU2NUFEXHUzMDAyICovXG5leHBvcnQgaW50ZXJmYWNlIEx1bWFDb250cm9sIHtcbiAgLyoqIFx1NjNEMlx1NEVGNlx1ODhDNVx1OEY3RFx1NjVGNlx1OEMwM1x1NzUyOFx1RkYxQVx1NTJGRVx1NEU4Nlx1MzAwQ1x1ODFFQVx1NTJBOFx1NTQyRlx1NTJBOFx1MzAwRFx1NUMzMVx1NjI4QSBTbm93THVtYSBcdTYyQzlcdThENzdcdTY3NjVcdUZGMUJyZXNvbHZlIFx1NjVGNlx1ODFFQVx1NTJBOFx1NTQyRlx1NTJBOCAvIFx1ODFFQVx1NTJBOFx1NjNBNVx1NTE2NVx1NURGMlx1NUMzRFx1NTI5Qlx1NTA1QVx1OEZDN1x1MzAwMiAqL1xuICBzdGFydCgpOiBQcm9taXNlPHZvaWQ+XG4gIC8qKiBcdTYzRDJcdTRFRjZcdTUzNzhcdThGN0RcdTY1RjZcdThDMDNcdTc1MjhcdUZGMUFcdTUwNUNcdTYzODlcdTgxRUFcdTVERjFcdTU0MkZcdTUyQThcdTc2ODQgU25vd0x1bWFcdTMwMDIgKi9cbiAgc3RvcCgpOiB2b2lkXG4gIC8qKiBcdTYyRkNcdTRFMDBcdTRFRkRcdTk3NjJcdTY3N0ZcdTg5ODFcdTc2ODRcdTVCOENcdTY1NzRcdTcyQjZcdTYwMDFcdTMwMDIgKi9cbiAgc3RhdHVzKCk6IFBhbmVsU3RhdHVzXG4gIC8qKiBcdThCRkJcdTVGNTNcdTUyNERcdTkxNERcdTdGNkVcdUZGMDhcdTk3NjJcdTY3N0YgR0VUIC9jb25maWdcdUZGMDlcdTMwMDIgKi9cbiAgY29uZmlnKCk6IHsgb2s6IHRydWU7IGNvbmZpZzogTHVtYUNvbmZpZzsgY29uZmlnRmlsZTogc3RyaW5nIH1cbiAgLyoqIFx1NTQwOFx1NUU3Nlx1NUU3Nlx1NEZERFx1NUI1OFx1OTc2Mlx1Njc3Rlx1NjNEMFx1NEVBNFx1NzY4NFx1OTE0RFx1N0Y2RVx1RkYwOFx1OTc2Mlx1Njc3RiBQT1NUIC9jb25maWdcdUZGMDlcdTMwMDIgKi9cbiAgc2F2ZShwYXRjaDogdW5rbm93bik6IHsgb2s6IHRydWU7IGNvbmZpZzogTHVtYUNvbmZpZzsgc3RhdHVzOiBQYW5lbFN0YXR1cyB9XG4gIC8qKiBcdTUzRDZcdTY3MDBcdThGRDFcdTY1RTVcdTVGRDdcdUZGMDhcdTk3NjJcdTY3N0YgR0VUIC9sb2dzXHVGRjA5XHUzMDAyICovXG4gIGxvZ3MobGltaXQ/OiBudW1iZXIpOiB7IG9rOiB0cnVlOyBsb2dzOiBMb2dFbnRyeVtdIH1cbiAgLyoqIFx1NTcyOFx1N0NGQlx1N0VERlx1NjU4N1x1NEVGNlx1N0JBMVx1NzQwNlx1NTY2OFx1OTFDQ1x1NjI1M1x1NUYwMFx1NjVFNVx1NUZEN1x1NjU4N1x1NEVGNlx1NTkzOVx1RkYwOFx1OTc2Mlx1Njc3Rlx1MzAwQ1x1NjI1M1x1NUYwMFx1NjVFNVx1NUZEN1x1NjU4N1x1NEVGNlx1NTkzOVx1MzAwRFx1NjMwOVx1OTRBRVx1RkYwOVx1MzAwMiAqL1xuICBvcGVuTG9nc0RpcigpOiBQcm9taXNlPHsgb2s6IGJvb2xlYW47IG1lc3NhZ2U6IHN0cmluZyB9PlxuICAvKiogXHU2RTA1XHU3QTdBXHU2M0QyXHU0RUY2XHU2NTcwXHU2MzZFXHVGRjA4XHU5MTREXHU3RjZFICsgXHU2NUU1XHU1RkQ3ICsgXHU0RjFBXHU4QkREXHU3RjEzXHU1QjU4XHVGRjA5XHVGRjBDXHU5NzYyXHU2NzdGXHUzMDBDXHU4QzAzXHU4QkQ1XHUzMDBEXHU2MzA5XHU5NEFFXHU3NTI4XHUzMDAyICovXG4gIHJlc2V0KCk6IHsgb2s6IHRydWU7IGNvbmZpZzogTHVtYUNvbmZpZzsgc3RhdHVzOiBQYW5lbFN0YXR1cyB9XG4gIC8qKiBcdTY4MjFcdTlBOENcdTY3RDBcdTRFMkFcdTc2RUVcdTVGNTVcdTY2MkZcdTRFMERcdTY2MkZcdTgwRkRcdTc1MjhcdTc2ODQgU25vd0x1bWFcdUZGMDhcdTk3NjJcdTY3N0ZcdThGOTNcdTUxNjVcdTY4NDZcdThGQjlcdTRFMEFcdTc2ODRcdTUzNzNcdTY1RjZcdTY4QzBcdTY3RTVcdUZGMENcdTRFMERcdTUyQThcdTVERjJcdTRGRERcdTVCNThcdTc2ODRcdTkxNERcdTdGNkVcdUZGMDlcdTMwMDIgKi9cbiAgY2hlY2tEaXIoZGlyOiBzdHJpbmcpOiB7IG9rOiB0cnVlOyBpbnN0YWxsZWQ6IGJvb2xlYW47IHJlYXNvbjogc3RyaW5nOyB2ZXJzaW9uOiBzdHJpbmcgfVxuICAvKiogXHU1NDJGXHU1MkE4IFNub3dMdW1hXHVGRjA4XHU5NzYyXHU2NzdGXHUzMDBDXHU1NDJGXHU1MkE4IFNub3dMdW1hXHUzMDBEXHU2MzA5XHU5NEFFXHVGRjA5XHUzMDAyICovXG4gIHNub3dsdW1hU3RhcnQoKTogUHJvbWlzZTx7IG9rOiBib29sZWFuOyBtZXNzYWdlOiBzdHJpbmcgfT5cbiAgLyoqIFx1NTNFQVx1N0VEOVx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1NkNFOFx1NTE2NSBob29rXHVGRjA4XHU5NzYyXHU2NzdGXHUzMDBDXHU2M0E1XHU1MTY1XHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHUzMDBEXHU2MzA5XHU5NEFFXHVGRjA5XHUzMDAyXHU0RjIwIHBpZCBcdTY1RjZcdTUzRUFcdTZDRThcdTUxNjVcdThGRDlcdTRFMDBcdTRFMkFcdThGREJcdTdBMEJcdTMwMDIgKi9cbiAgc25vd2x1bWFBdHRhY2gocGlkPzogbnVtYmVyKTogUHJvbWlzZTx7IG9rOiBib29sZWFuOyBtZXNzYWdlOiBzdHJpbmcgfT5cbiAgLyoqIFx1NjRBNFx1OTUwMFx1NkNFOFx1NTE2NVx1MzAwMiAqL1xuICBzbm93bHVtYVVubG9hZChwaWQ/OiBudW1iZXIpOiBQcm9taXNlPHsgb2s6IGJvb2xlYW47IG1lc3NhZ2U6IHN0cmluZyB9PlxuICAvKiogXHU4QkZCIFFRIFx1OEZEQlx1N0EwQlx1NTIxN1x1ODg2OFx1RkYwOFx1OTc2Mlx1Njc3Rlx1MzAwQ1x1NzcwQlx1NzcwQlx1NjcwOVx1NTRFQVx1NEU5QiBRUSBcdThGREJcdTdBMEJcdTMwMERcdUZGMDlcdTMwMDIgKi9cbiAgc25vd2x1bWFQcm9jZXNzZXMoKTogUHJvbWlzZTx7IG9rOiBib29sZWFuOyBtZXNzYWdlPzogc3RyaW5nOyBsaXN0OiBTbm93THVtYVByb2Nlc3NbXSB9PlxuICAvKiogXHU4QkE5XHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU3RUQ5XHU3QkExXHU3NDA2XHU1NDU4XHU1M0QxXHU0RTAwXHU2NzYxXHU4MUVBXHU2RDRCXHU2RDg4XHU2MDZGXHVGRjA4XHU1NDExXHU1QkZDXHU3QjJDIDUgXHU2QjY1XHVGRjA5XHUzMDAyICovXG4gIHNub3dsdW1hVGVzdFNlbmQoKTogUHJvbWlzZTx7IG9rOiBib29sZWFuOyBtZXNzYWdlOiBzdHJpbmcgfT5cbiAgLyoqIFx1OTFDRFx1N0Y2RSBTbm93THVtYSBcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQzZcdTc4MDFcdUZGMDhcdTRFNEJcdTUyNERcdTYyNEJcdTUyQThcdThCQkVcdThGQzdcdTVCQzZcdTc4MDFcdTMwMDFcdTYzRDJcdTRFRjZcdTc2N0JcdTRFMERcdTRFMEFcdTY1RjZcdTc1MjhcdUZGMDlcdTMwMDIgKi9cbiAgc25vd2x1bWFSZXNldFBhc3N3b3JkKCk6IFByb21pc2U8eyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nIH0+XG4gIC8qKiBcdTczQjBcdTU3MjhcdTVCNThcdTc2ODRcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQzZcdTc4MDFcdUZGMDhcdTk3NjJcdTY3N0ZcdTMwMENcdTY2M0VcdTc5M0FcdTVCQzZcdTc4MDFcdTMwMERcdUZGMENcdTUzRUFcdTU3MjhcdTY3MkNcdTY3M0FcdTk3NjJcdTY3N0ZcdTkxQ0NcdTc3MEJcdUZGMDlcdTMwMDIgKi9cbiAgc25vd2x1bWFQYXNzd29yZCgpOiB7IG9rOiB0cnVlOyBwYXNzd29yZDogc3RyaW5nOyBhdXRvOiBib29sZWFuIH1cbiAgLyoqIFx1NzNCMFx1OEJGQiBPbmVCb3QgXHU3RjUxXHU1MTczXHU1NzMwXHU1NzQwXHVGRjA4XHU1NkRFXHU4ODY1XHU2QkNGXHU2QjIxXHU5MEZEXHU1M0Q2XHU2NzAwXHU2NUIwXHU5MTREXHU3RjZFXHVGRjBDXHU2NTM5XHU3QUVGXHU1M0UzXHU1NDBFXHU0RTBCXHU0RTAwXHU4RjZFXHU4MUVBXHU1MkE4XHU3NTFGXHU2NTQ4XHVGRjA5XHUzMDAyICovXG4gIGVuZHBvaW50KCk6IERldGVjdGVkRW5kcG9pbnRcbn1cblxuLyoqIFx1ODFFQVx1NTJBOFx1NjNBNVx1NTE2NVx1NzY4NFx1OTFDRFx1OEJENVx1N0E5N1x1NTNFM1x1NEUwRVx1OTVGNFx1OTY5NFx1RkYwOFx1NkJFQlx1NzlEMlx1RkYwOVx1RkYxQVFRIFx1NzY3Qlx1NUY1NVx1NjE2Mlx1NjVGNlx1NTkxQVx1N0I0OVx1NEUwMFx1NEYxQVx1NTEzRlx1RkYwQ1x1OEQ4NVx1NjVGNlx1NUMzMVx1NjUzRVx1NUYwM1x1MzAwMiAqL1xuY29uc3QgQVVUT19BVFRBQ0hfV0lORE9XID0gNjAwMDBcbmNvbnN0IEFVVE9fQVRUQUNIX0lOVEVSVkFMID0gMTAwMDBcblxuLyoqIFx1NkJDRlx1NEUyQVx1NUI1N1x1NkJCNVx1NTcyOFx1NjVFNVx1NUZEN1x1OTFDQ1x1NzY4NFx1NUM1NVx1NzkzQVx1NTQwRFx1RkYxQVx1OTUyRVx1NjYyRlx1NjJDRFx1NUU3M1x1NTQwRVx1NzY4NFx1OERFRlx1NUY4NFx1RkYwQ1x1NTAzQ1x1NjYyRlx1N0VEOVx1NEUzQlx1NEVCQVx1NzcwQlx1NzY4NFx1NTQwRFx1NUI1N1x1MzAwMiAqL1xuY29uc3QgQ09ORklHX0xBQkVMUzogUmVjb3JkPHN0cmluZywgc3RyaW5nPiA9IHtcbiAgYm90UVE6ICdcdTUyQTlcdTYyNEIgUVEgXHU1M0Y3JyxcbiAgdXNlclFROiAnXHU3QkExXHU3NDA2XHU1NDU4IFFRIFx1NTNGNycsXG4gIGF1dG9BdHRhY2g6ICdcdTgxRUFcdTUyQThcdTYzQTVcdTUxNjUnLFxuICAnc25vd2x1bWEuZGlyJzogJ1Nub3dMdW1hIFx1NzZFRVx1NUY1NScsXG4gICdzbm93bHVtYS5hdXRvU3RhcnQnOiAnXHU4MUVBXHU1MkE4XHU1NDJGXHU1MkE4JyxcbiAgJ3Nub3dsdW1hLndlYnVpUG9ydCc6ICdcdTYzQTdcdTUyMzZcdTUzRjBcdTdBRUZcdTUzRTMnLFxuICAnc25vd2x1bWEud2VidWlQYXNzd29yZCc6ICdcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQzZcdTc4MDEnLFxuICAnc25vd2x1bWEucGFzc3dvcmRBdXRvJzogJ1x1NUJDNlx1NzgwMVx1ODFFQVx1NTJBOFx1NzUxRlx1NjIxMFx1NjgwN1x1OEJCMCcsXG59XG5cbi8qKiBcdTkxNERcdTdGNkVcdTUwM0NcdTU3MjhcdTY1RTVcdTVGRDdcdTkxQ0NcdTc2ODRcdTVGNjJcdTYwMDFcdUZGMDhcdTUzOUZcdTU5Q0JcdTdDN0JcdTU3OEJcdTUzNzNcdTUzRUZcdUZGMENcdTZCRDRcdThGODNcdTc1MjhcdTRFMjVcdTY4M0NcdTc2RjhcdTdCNDlcdUZGMDlcdTMwMDIgKi9cbnR5cGUgQ29uZmlnVmFsdWUgPSBzdHJpbmcgfCBudW1iZXIgfCBib29sZWFuXG5cbi8qKlxuICogXHU2MjhBXHU5MTREXHU3RjZFXHU2MkNEXHU1RTczXHU2MjEwXHUzMDBDXHU1QjU3XHU2QkI1XHU4REVGXHU1Rjg0IFx1MjE5MiBcdTUwM0NcdTMwMERcdUZGMENcdTY1QjlcdTRGQkZcdTkwMTBcdTk4NzlcdTZCRDRcdThGODNcdTMwMDJcbiAqIEBwYXJhbSBjZmcgXHU1QjhDXHU2NTc0XHU5MTREXHU3RjZFXHUzMDAyXG4gKiBAcmV0dXJucyBcdTVCNTdcdTZCQjVcdThERUZcdTVGODRcdTRFMEVcdTVCRjlcdTVFOTRcdTc2ODRcdTUzOUZcdTU5Q0JcdTUwM0NcdTMwMDJcbiAqL1xuZnVuY3Rpb24gZmxhdHRlbkNvbmZpZyhjZmc6IEx1bWFDb25maWcpOiBBcnJheTxbc3RyaW5nLCBDb25maWdWYWx1ZV0+IHtcbiAgcmV0dXJuIFtcbiAgICBbJ2JvdFFRJywgY2ZnLmJvdFFRXSxcbiAgICBbJ3VzZXJRUScsIGNmZy51c2VyUVFdLFxuICAgIFsnYXV0b0F0dGFjaCcsIGNmZy5hdXRvQXR0YWNoXSxcbiAgICBbJ3Nub3dsdW1hLmRpcicsIGNmZy5zbm93bHVtYS5kaXJdLFxuICAgIFsnc25vd2x1bWEuYXV0b1N0YXJ0JywgY2ZnLnNub3dsdW1hLmF1dG9TdGFydF0sXG4gICAgWydzbm93bHVtYS53ZWJ1aVBvcnQnLCBjZmcuc25vd2x1bWEud2VidWlQb3J0XSxcbiAgICBbJ3Nub3dsdW1hLndlYnVpUGFzc3dvcmQnLCBjZmcuc25vd2x1bWEud2VidWlQYXNzd29yZF0sXG4gICAgWydzbm93bHVtYS5wYXNzd29yZEF1dG8nLCBjZmcuc25vd2x1bWEucGFzc3dvcmRBdXRvXSxcbiAgXVxufVxuXG4vKipcbiAqIFx1NjI4QVx1OTE0RFx1N0Y2RVx1NTAzQ1x1OEY2Q1x1NjIxMFx1NjVFNVx1NUZEN1x1OTFDQ1x1NTk3RFx1OEJGQlx1NzY4NFx1NjU4N1x1NjcyQ1x1RkYxQVx1N0E3QVx1NEUzMlx1NjYzRVx1NzkzQSAoXHU3QTdBKVx1RkYwQ1x1NUI1N1x1N0IyNlx1NEUzMlx1NUUyNlx1NUYxNVx1NTNGN1x1MzAwMlxuICogQHBhcmFtIHZhbHVlIFx1OTE0RFx1N0Y2RVx1NTAzQ1x1MzAwMlxuICogQHJldHVybnMgXHU1QzU1XHU3OTNBXHU2NTg3XHU2NzJDXHUzMDAyXG4gKi9cbmZ1bmN0aW9uIGZvcm1hdENvbmZpZ1ZhbHVlKHZhbHVlOiBDb25maWdWYWx1ZSB8IHVuZGVmaW5lZCk6IHN0cmluZyB7XG4gIGlmICh2YWx1ZSA9PT0gdW5kZWZpbmVkKSByZXR1cm4gJyhcdTY1RTApJ1xuICBpZiAodHlwZW9mIHZhbHVlID09PSAnc3RyaW5nJykgcmV0dXJuIHZhbHVlID8gSlNPTi5zdHJpbmdpZnkodmFsdWUpIDogJyhcdTdBN0EpJ1xuICByZXR1cm4gU3RyaW5nKHZhbHVlKVxufVxuXG4vKipcbiAqIFx1NzUxRlx1NjIxMFx1OTE0RFx1N0Y2RVx1NTNEOFx1NjZGNFx1OEJGNFx1NjYwRVx1RkYxQVx1NTNFQVx1NTIxN1x1NTFGQVx1NTI0RFx1NTQwRVx1NEUwRFx1NTQwQ1x1NzY4NFx1NUI1N1x1NkJCNVx1RkYwQ1x1NUU3Nlx1NUUyNlx1NEUwQVx1NjVFN1x1NTAzQ1x1NTQ4Q1x1NjVCMFx1NTAzQ1x1MzAwMlxuICogXHU2M0E3XHU1MjM2XHU1M0YwXHU1QkM2XHU3ODAxXHU0RTBEXHU2MjUzXHU1MzcwXHU2NjBFXHU2NTg3XHVGRjA4XHU2NUIwXHU2NUU3XHU1MDNDXHU5MEZEXHU0RTBEXHU1MUZBXHU3M0IwXHVGRjA5XHVGRjBDXHU1M0VBXHU4QkY0XHU1QjgzXHU2NzA5XHU2Q0ExXHU2NzA5XHU4OEFCXHU2NTM5XHU1MkE4XHUzMDAyXG4gKiBAcGFyYW0gYmVmb3JlIFx1NEZERFx1NUI1OFx1NTI0RFx1NzY4NFx1OTE0RFx1N0Y2RVx1MzAwMlxuICogQHBhcmFtIGFmdGVyIFx1NEZERFx1NUI1OFx1NTQwRVx1NzY4NFx1OTE0RFx1N0Y2RVx1MzAwMlxuICogQHJldHVybnMgXHU1RjYyXHU1OTgyIGBcdTUyQTlcdTYyNEIgUVEgXHU1M0Y3OiBcIjExMVwiIFx1MjE5MiBcIjIyMlwiXHVGRjFCXHU2M0E3XHU1MjM2XHU1M0YwXHU3QUVGXHU1M0UzOiA1MDk5IFx1MjE5MiA2MDAwYFx1RkYxQlx1NjVFMFx1NTNEOFx1NTMxNlx1NjVGNlx1OEZENFx1NTZERVx1N0E3QVx1NEUzMlx1MzAwMlxuICovXG5mdW5jdGlvbiBkZXNjcmliZUNvbmZpZ0NoYW5nZXMoYmVmb3JlOiBMdW1hQ29uZmlnLCBhZnRlcjogTHVtYUNvbmZpZyk6IHN0cmluZyB7XG4gIGNvbnN0IHByZXYgPSBuZXcgTWFwKGZsYXR0ZW5Db25maWcoYmVmb3JlKSlcbiAgY29uc3QgcGFydHM6IHN0cmluZ1tdID0gW11cbiAgZm9yIChjb25zdCBba2V5LCB2YWx1ZV0gb2YgZmxhdHRlbkNvbmZpZyhhZnRlcikpIHtcbiAgICBjb25zdCBvbGRWYWx1ZSA9IHByZXYuZ2V0KGtleSlcbiAgICBpZiAob2xkVmFsdWUgPT09IHZhbHVlKSBjb250aW51ZVxuICAgIGNvbnN0IGxhYmVsID0gQ09ORklHX0xBQkVMU1trZXldID8/IGtleVxuICAgIGlmIChrZXkgPT09ICdzbm93bHVtYS53ZWJ1aVBhc3N3b3JkJykge1xuICAgICAgcGFydHMucHVzaChgJHtsYWJlbH06IChcdTVERjJcdTY1MzlcdTUyQThcdUZGMENcdTRFMERcdTYyNTNcdTUzNzApYClcbiAgICAgIGNvbnRpbnVlXG4gICAgfVxuICAgIHBhcnRzLnB1c2goYCR7bGFiZWx9OiAke2Zvcm1hdENvbmZpZ1ZhbHVlKG9sZFZhbHVlKX0gXHUyMTkyICR7Zm9ybWF0Q29uZmlnVmFsdWUodmFsdWUpfWApXG4gIH1cbiAgcmV0dXJuIHBhcnRzLmpvaW4oJ1x1RkYxQicpXG59XG5cbi8qKlxuICogXHU1MjFCXHU1RUZBXHU2M0E3XHU1MjM2XHU5NzYyXHUzMDAyXG4gKiBAcGFyYW0gbG9nZ2VyIFx1NjNEMlx1NEVGNlx1NjVFNVx1NUZEN1x1NTY2OFx1RkYwOFx1NTE4NVx1OTBFOFx1NjMwOVx1NTMzQVx1NTdERlx1NTNENiBjb3JlIC8gc25vd2x1bWEgXHU0RTI0XHU0RTJBXHU1MUZBXHU1M0UzXHVGRjA5XHUzMDAyXG4gKiBAcmV0dXJucyBcdTYzQTdcdTUyMzZcdTk3NjJcdTVCOUVcdTRGOEJcdUZGMENcdTcyQjZcdTYwMDFcdTUxNjhcdTkwRThcdTVDMDFcdTg4QzVcdTU3MjhcdTk1RURcdTUzMDVcdTkxQ0NcdTMwMDJcbiAqL1xuZXhwb3J0IGZ1bmN0aW9uIGNyZWF0ZUNvbnRyb2wobG9nZ2VyOiBMb2dnZXIsIG9uQWNjb3VudENoYW5nZT86ICgpID0+IHZvaWQpOiBMdW1hQ29udHJvbCB7XG4gIGNvbnN0IGxvZyA9IGxvZ2dlci5jaGlsZCgnY29yZScpXG5cbiAgbGV0IGNmZzogTHVtYUNvbmZpZyA9IGxvYWRDb25maWcoKVxuICAvKiogXHU3RjEzXHU1QjU4XHU0RTBBXHU0RTAwXHU2QjIxXHU2M0EyXHU2RDRCXHU1MjMwXHU3Njg0XHUzMDBDU25vd0x1bWEgXHU1NzI4XHU4RkQwXHU4ODRDXHUzMDBEXHVGRjA4XHU5NzYyXHU2NzdGXHU3MkI2XHU2MDAxXHU2NjJGXHU1NDBDXHU2QjY1XHU2MkZDXHU3Njg0XHVGRjBDXHU2M0EyXHU2RDRCXHU1NzI4XHU1NDBFXHU1M0YwXHU1MjM3XHU2NUIwXHVGRjA5XHUzMDAyICovXG4gIGxldCBzbm93bHVtYVJ1bm5pbmcgPSBmYWxzZVxuICAvKiogXHU2QjYzXHU1NzI4XHU2M0EyXHU2RDRCXHU0RTJEXHVGRjFBXHU1NDBDXHU2NUY2XHU2NzY1XHU1MUUwXHU0RTJBIC9zdGF0dXMgXHU1M0VBXHU2M0EyXHU0RTAwXHU2QjIxXHUzMDAyICovXG4gIGxldCBwcm9iaW5nU25vd0x1bWEgPSBmYWxzZVxuXG4gIC8qKlxuICAgKiBcdTc2N0JcdThCQjBcdTVGNTNcdTUyNERcdTkxNERcdTdGNkVcdTkxQ0NcdTc2ODRcdTYyNDBcdTY3MDlcdTY1NEZcdTYxMUZcdTUwM0NcdUZGMDhcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQzZcdTc4MDFcdUZGMDlcdUZGMENcdTRGRERcdThCQzFcdTY1RTVcdTVGRDdcdTkxQ0NcdTUxRkFcdTczQjBcdTVDMzFcdTg4QUJcdTYyQjlcdTYzODlcdTMwMDJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXG4gICAqL1xuICBmdW5jdGlvbiBzeW5jU2VjcmV0cygpOiB2b2lkIHtcbiAgICByZWdpc3RlclNlY3JldChjZmcuc25vd2x1bWEud2VidWlQYXNzd29yZClcbiAgfVxuXG4gIHN5bmNTZWNyZXRzKClcblxuICAvKipcbiAgICogXHU0RUNFIFNub3dMdW1hIFx1NzY4NFx1OTE0RFx1N0Y2RVx1OTFDQ1x1OEJGQiBPbmVCb3QgXHU1NzMwXHU1NzQwXHVGRjA4XHU1M0VBXHU3QkExXHU4QkZCXHVGRjBDXHU0RTBEXHU4RkRFXHU2M0E1XHVGRjA5XHUzMDAyXG4gICAqIEByZXR1cm5zIFx1NjhDMFx1NkQ0Qlx1N0VEM1x1Njc5Q1x1RkYxQlx1NkNBMVx1NTg2Qlx1NzZFRVx1NUY1NVx1NjVGNiBmb3VuZD1mYWxzZVx1MzAwMlxuICAgKi9cbiAgZnVuY3Rpb24gc25vd2x1bWFFbmRwb2ludCgpOiBEZXRlY3RlZEVuZHBvaW50IHtcbiAgICBpZiAoIWNmZy5zbm93bHVtYS5kaXIpIHJldHVybiB7IGh0dHBVcmw6ICcnLCB3c1VybDogJycsIGh0dHBUb2tlbjogJycsIHdzVG9rZW46ICcnLCBmb3VuZDogZmFsc2UgfVxuICAgIHJldHVybiByZWFkT25lQm90RW5kcG9pbnQoY2ZnLnNub3dsdW1hLmRpciwgY2ZnLmJvdFFRKVxuICB9XG5cbiAgY29uc3Qgc25vd2x1bWE6IFNub3dMdW1hTWFuYWdlciA9IGNyZWF0ZVNub3dMdW1hTWFuYWdlcih7XG4gICAgZGlyOiAoKSA9PiBjZmcuc25vd2x1bWEuZGlyLFxuICAgIHBvcnQ6ICgpID0+IGNmZy5zbm93bHVtYS53ZWJ1aVBvcnQsXG4gICAgcGFzc3dvcmQ6ICgpID0+IGNmZy5zbm93bHVtYS53ZWJ1aVBhc3N3b3JkLFxuICAgIGJvdFFROiAoKSA9PiBjZmcuYm90UVEsXG4gICAgZW5kcG9pbnQ6ICgpID0+IHNub3dsdW1hRW5kcG9pbnQoKSxcbiAgICAvLyBcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQzZcdTc4MDFcdTc1MzFcdTYzRDJcdTRFRjZcdTgxRUFcdTUyQThcdTc1MUZcdTYyMTBcdTVFNzZcdTRGRERcdTVCNThcdUZGMENcdTRFM0JcdTRFQkFcdTRFMERcdTc1MjhcdTdCQTFcbiAgICBzYXZlUGFzc3dvcmQ6IChwdzogc3RyaW5nLCBhdXRvOiBib29sZWFuKTogdm9pZCA9PiB7XG4gICAgICBjZmcgPSBzYXZlQ29uZmlnKHsgLi4uY2ZnLCBzbm93bHVtYTogeyAuLi5jZmcuc25vd2x1bWEsIHdlYnVpUGFzc3dvcmQ6IHB3LCBwYXNzd29yZEF1dG86IGF1dG8gfSB9KVxuICAgICAgc3luY1NlY3JldHMoKVxuICAgIH0sXG4gICAgbG9nOiBsb2dnZXIuY2hpbGQoJ3Nub3dsdW1hJyksXG4gIH0pXG5cbiAgLyoqXG4gICAqIFx1NTQwRVx1NTNGMFx1NTIzN1x1NjVCMFx1MzAwQ1Nub3dMdW1hIFx1NTcyOFx1OEZEMFx1ODg0Q1x1MzAwRFx1NzY4NFx1N0YxM1x1NUI1OFx1RkYwOC9zdGF0dXMgXHU2QkNGIDIgXHU3OUQyXHU0RjFBXHU4QzAzXHU0RTAwXHU2QjIxXHVGRjBDXHU4RkQ5XHU5MUNDXHU0RTBEXHU5NjNCXHU1ODVFXHU1QjgzXHVGRjA5XHUzMDAyXG4gICAqIFx1OTg3QVx1NEZCRlx1OEJBOVx1MzAwQ1FRIFx1NURGMlx1NjNBNVx1NTE2NVx1MzAwRFx1OERERlx1NEUwQVx1NzcxRlx1NUI5RVx1NzJCNlx1NjAwMVx1RkYxQVNub3dMdW1hIFx1NTA1Q1x1NEU4Nlx1MzAwMVFRIFx1NTE3M1x1NEU4Nlx1OTBGRFx1N0I5N1x1NjcyQVx1NjNBNVx1NTE2NVx1MzAwMlxuICAgKiBAcmV0dXJucyBcdTUyMzdcdTY1QjBcdTU0MEVcdTc2ODRcdTdFRDNcdTY3OUNcdTMwMDJcbiAgICovXG4gIGFzeW5jIGZ1bmN0aW9uIHJlZnJlc2hTbm93THVtYVJ1bm5pbmcoKTogUHJvbWlzZTxib29sZWFuPiB7XG4gICAgaWYgKHByb2JpbmdTbm93THVtYSkgcmV0dXJuIHNub3dsdW1hUnVubmluZ1xuICAgIHByb2JpbmdTbm93THVtYSA9IHRydWVcbiAgICB0cnkge1xuICAgICAgLy8gXHU2M0QyXHU0RUY2XHU2NTcwXHU2MzZFXHU4OEFCXHU2RTA1XHU4RkM3XHUzMDAxU25vd0x1bWEgXHU4RkQ4XHU3NTU5XHU3NzQwXHU2NUU3XHU1MUVEXHU2MzZFXHU2NUY2XHVGRjBDXHU1MTQ4XHU2MjhBXHU1OTMxXHU2NTQ4XHU3Njg0XHU1QkM2XHU3ODAxXHU4MUVBXHU2MTA4XHU2Mzg5XHVGRjBDXHU1NDI2XHU1MjE5XHU0RjFBXHU0RTAwXHU3NkY0XHU3NjdCXHU1RjU1XHU0RTBEXHU0RTBBXG4gICAgICBpZiAoY2ZnLnNub3dsdW1hLmRpcikgYXdhaXQgc25vd2x1bWEuaGVhbE1pc3NpbmdQYXNzd29yZCgpXG4gICAgICBzbm93bHVtYVJ1bm5pbmcgPSBhd2FpdCBzbm93bHVtYS5ydW5uaW5nKClcbiAgICB9IGNhdGNoIHtcbiAgICAgIHNub3dsdW1hUnVubmluZyA9IGZhbHNlXG4gICAgfSBmaW5hbGx5IHtcbiAgICAgIHByb2JpbmdTbm93THVtYSA9IGZhbHNlXG4gICAgfVxuICAgIHRyeSB7XG4gICAgICBhd2FpdCBzbm93bHVtYS5yZWNvbmNpbGVBdHRhY2goc25vd2x1bWFSdW5uaW5nKVxuICAgIH0gY2F0Y2gge1xuICAgICAgLy8gXHU1QkY5XHU4RDI2XHU1OTMxXHU4RDI1XHU0RTBEXHU1RjcxXHU1NENEXHU3MkI2XHU2MDAxXHU2NzJDXHU4RUFCXHVGRjBDXHU0RTBCXHU0RTAwXHU4RjZFXHU1MThEXHU1QkY5XG4gICAgfVxuICAgIHJldHVybiBzbm93bHVtYVJ1bm5pbmdcbiAgfVxuXG4gIC8qKlxuICAgKiBcdTYzRDJcdTRFRjZcdTg4QzVcdThGN0RcdTY1RjZcdTU5ODJcdTY3OUNcdTUyRkVcdTRFODZcdTMwMENcdTgxRUFcdTUyQThcdTU0MkZcdTUyQThcdTMwMERcdUZGMUFcdTYyOEEgU25vd0x1bWEgXHU2MkM5XHU4RDc3XHU2NzY1XHUzMDAyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxuICAgKi9cbiAgYXN5bmMgZnVuY3Rpb24gYXV0b1N0YXJ0U25vd0x1bWEoKTogUHJvbWlzZTx2b2lkPiB7XG4gICAgY29uc3QgaW5zdCA9IGRldGVjdEluc3RhbGwoY2ZnLnNub3dsdW1hLmRpcilcbiAgICBpZiAoIWluc3QuaW5zdGFsbGVkKSB7XG4gICAgICBsb2cuaW5mbyhgXHU2Q0ExXHU4MUVBXHU1MkE4XHU1NDJGXHU1MkE4IFNub3dMdW1hXHVGRjFBJHtpbnN0LnJlYXNvbn1gKVxuICAgICAgcmV0dXJuXG4gICAgfVxuICAgIGlmIChhd2FpdCBzbm93bHVtYS5ydW5uaW5nKCkpIHtcbiAgICAgIHNub3dsdW1hUnVubmluZyA9IHRydWVcbiAgICAgIGxvZy5pbmZvKCdTbm93THVtYSBcdTVERjJcdTdFQ0ZcdTU3MjhcdThGRDBcdTg4NEMnKVxuICAgICAgcmV0dXJuXG4gICAgfVxuICAgIGNvbnN0IHJlc3VsdCA9IGF3YWl0IHNub3dsdW1hLnN0YXJ0KClcbiAgICBzbm93bHVtYVJ1bm5pbmcgPSByZXN1bHQub2tcbiAgICBsb2cuaW5mbyhgXHU4MUVBXHU1MkE4XHU1NDJGXHU1MkE4IFNub3dMdW1hXHVGRjFBJHtyZXN1bHQubWVzc2FnZX1gKVxuICB9XG5cbiAgLyoqXG4gICAqIFx1NjNEMlx1NEVGNlx1ODhDNVx1OEY3RFx1NjVGNlx1NTk4Mlx1Njc5Q1x1NTJGRVx1NEU4Nlx1MzAwQ1x1ODFFQVx1NTJBOFx1NjNBNVx1NTE2NVx1MzAwRFx1RkYxQVx1NjMwOVx1NURGMlx1NEZERFx1NUI1OFx1NzY4NFx1NTJBOVx1NjI0Qlx1NTNGN1x1NkNFOFx1NTE2NVx1RkYwQ1x1OTY1MFx1NjVGNlx1OTFDRFx1OEJENVx1MzAwMlxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcbiAgICovXG4gIGFzeW5jIGZ1bmN0aW9uIGF1dG9BdHRhY2hCb3QoKTogUHJvbWlzZTx2b2lkPiB7XG4gICAgaWYgKCFjZmcuYm90UVEpIHtcbiAgICAgIGxvZy5pbmZvKCdcdTZDQTFcdTgxRUFcdTUyQThcdTYzQTVcdTUxNjVcdUZGMUFcdThGRDhcdTZDQTFcdTU4NkJcdTUyQTlcdTYyNEIgUVEgXHU1M0Y3JylcbiAgICAgIHJldHVyblxuICAgIH1cbiAgICBpZiAoIShhd2FpdCBzbm93bHVtYS5ydW5uaW5nKCkpKSB7XG4gICAgICBsb2cuaW5mbygnXHU2Q0ExXHU4MUVBXHU1MkE4XHU2M0E1XHU1MTY1XHVGRjFBU25vd0x1bWEgXHU2Q0ExXHU1NzI4XHU4RkQwXHU4ODRDJylcbiAgICAgIHJldHVyblxuICAgIH1cbiAgICBjb25zdCBkZWFkbGluZSA9IERhdGUubm93KCkgKyBBVVRPX0FUVEFDSF9XSU5ET1dcbiAgICBmb3IgKDs7KSB7XG4gICAgICBjb25zdCByZXN1bHQgPSBhd2FpdCBzbm93bHVtYS5hdHRhY2hCb3QoKVxuICAgICAgaWYgKHJlc3VsdC5vaykgcmV0dXJuXG4gICAgICBpZiAoRGF0ZS5ub3coKSA+PSBkZWFkbGluZSkgcmV0dXJuXG4gICAgICBhd2FpdCBuZXcgUHJvbWlzZSgocmVzb2x2ZSkgPT4gc2V0VGltZW91dChyZXNvbHZlLCBBVVRPX0FUVEFDSF9JTlRFUlZBTCkpXG4gICAgfVxuICB9XG5cbiAgLyoqXG4gICAqIFx1NjJGQ1x1NEUwMFx1NEVGRFx1OTc2Mlx1Njc3Rlx1ODk4MVx1NzY4NFx1NUI4Q1x1NjU3NFx1NzJCNlx1NjAwMVx1RkYwOFx1OTc2Mlx1Njc3Rlx1NkJDRiAyIFx1NzlEMlx1OEY2RVx1OEJFMlx1NEUwMFx1NkIyMVx1RkYwOVx1MzAwMlxuICAgKiBAcmV0dXJucyBcdTcyQjZcdTYwMDFcdTVCRjlcdThDNjFcdTMwMDJcbiAgICovXG4gIGZ1bmN0aW9uIHN0YXR1cygpOiBQYW5lbFN0YXR1cyB7XG4gICAgY29uc3QgaW5zdDogSW5zdGFsbEluZm8gPSBkZXRlY3RJbnN0YWxsKGNmZy5zbm93bHVtYS5kaXIpXG4gICAgY29uc3QgYXV0byA9IHNub3dsdW1hRW5kcG9pbnQoKVxuICAgIGNvbnN0IHdlYnVpU3RhdGUgPSBzbm93bHVtYS5sb2dpblN0YXRlKClcbiAgICAvLyBcdTUzRUFcdTU3MjhcdTU0MEVcdTUzRjBcdTYzQTJcdTMwMENTbm93THVtYSBcdTU3MjhcdTRFMERcdTU3MjhcdThERDFcdTMwMERcdUZGMUJcdTc2N0JcdTVGNTVcdTY2MkZcdTYwRjBcdTYwMjdcdTc2ODRcdUZGMENcdThGNkVcdThCRTJcdTdFRERcdTRFMERcdTg5RTZcdTUzRDEgL2FwaS9sb2dpblxuICAgIHZvaWQgcmVmcmVzaFNub3dMdW1hUnVubmluZygpXG4gICAgcmV0dXJuIHtcbiAgICAgIG9rOiB0cnVlLFxuICAgICAgYm90UVE6IGNmZy5ib3RRUSxcbiAgICAgIGJvdE5pY2tuYW1lOiBzbm93bHVtYS5ib3ROaWNrbmFtZSxcbiAgICAgIHNub3dsdW1hOiB7XG4gICAgICAgIGRpcjogY2ZnLnNub3dsdW1hLmRpcixcbiAgICAgICAgaW5zdGFsbGVkOiBpbnN0Lmluc3RhbGxlZCxcbiAgICAgICAgcmVhc29uOiBpbnN0LnJlYXNvbixcbiAgICAgICAgdmVyc2lvbjogaW5zdC52ZXJzaW9uLFxuICAgICAgICBlbmRwb2ludEZvdW5kOiBhdXRvLmZvdW5kLFxuICAgICAgICBodHRwVXJsOiBhdXRvLmh0dHBVcmwsXG4gICAgICAgIHdzVXJsOiBhdXRvLndzVXJsLFxuICAgICAgICBydW5uaW5nOiBzbm93bHVtYVJ1bm5pbmcsXG4gICAgICAgIHN0YXJ0aW5nOiBzbm93bHVtYS5pc1N0YXJ0aW5nKCksXG4gICAgICAgIGF1dG9TdGFydDogY2ZnLnNub3dsdW1hLmF1dG9TdGFydCxcbiAgICAgICAgb3duczogc25vd2x1bWEub3duc1Byb2Nlc3MsXG4gICAgICAgIHdlYnVpOiB7XG4gICAgICAgICAgdXJsOiBzbm93bHVtYS53ZWJ1aVVybCxcbiAgICAgICAgICBsb2dnZWRJbjogd2VidWlTdGF0ZS5vayxcbiAgICAgICAgICBtZXNzYWdlOiB3ZWJ1aVN0YXRlLm1lc3NhZ2UsXG4gICAgICAgICAgY29kZTogd2VidWlTdGF0ZS5jb2RlLFxuICAgICAgICAgIHBhc3N3b3JkQXV0bzogY2ZnLnNub3dsdW1hLnBhc3N3b3JkQXV0byxcbiAgICAgICAgfSxcbiAgICAgICAgYXR0YWNoOiBzbm93bHVtYS5sYXN0QXR0YWNoLFxuICAgICAgfSxcbiAgICAgIGNvbmZpZ0ZpbGU6IGNvbmZpZ0ZpbGUoKSxcbiAgICAgIGRvd25sb2FkUGFnZTogRE9XTkxPQURfUEFHRSxcbiAgICAgIGxvZ3M6IGxvZ2dlci5yZWNlbnQoMjAwKSxcbiAgICB9XG4gIH1cblxuICAvKipcbiAgICogXHU5NzYyXHU2NzdGXHU3MEI5XHUzMDBDXHU1NDJGXHU1MkE4IFNub3dMdW1hXHUzMDBEXHVGRjFBXHU2MkM5XHU4RDc3XHU4RkRCXHU3QTBCXHUzMDAyXG4gICAqIEByZXR1cm5zIFx1NTQyRlx1NTJBOFx1N0VEM1x1Njc5Q1x1NEUwRVx1NEUwMFx1NTNFNVx1OEJERFx1OEJGNFx1NjYwRVx1MzAwMlxuICAgKi9cbiAgYXN5bmMgZnVuY3Rpb24gc25vd2x1bWFTdGFydCgpOiBQcm9taXNlPHsgb2s6IGJvb2xlYW47IG1lc3NhZ2U6IHN0cmluZyB9PiB7XG4gICAgY29uc3QgcmVzdWx0ID0gYXdhaXQgc25vd2x1bWEuc3RhcnQoKVxuICAgIHNub3dsdW1hUnVubmluZyA9IHJlc3VsdC5vayB8fCAoYXdhaXQgc25vd2x1bWEucnVubmluZygpKVxuICAgIHJldHVybiByZXN1bHRcbiAgfVxuXG4gIC8qKlxuICAgKiBcdTk3NjJcdTY3N0ZcdTcwQjlcdTMwMENcdTYzQTVcdTUxNjVcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTMwMERcdUZGMUFcdTUzRUFcdTdFRDlcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTZDRThcdTUxNjVcdTMwMDJcbiAgICogQHBhcmFtIHBpZCBcdTYzMDdcdTVCOUFcdTg5ODFcdTZDRThcdTUxNjVcdTc2ODRcdThGREJcdTdBMEJcdTUzRjdcdUZGMDhcdTU0MTFcdTVCRkNcdTkwMTBcdTg4NENcdTZDRThcdTUxNjVcdTY1RjZcdTRGMjBcdUZGMDlcdTMwMDJcbiAgICogQHJldHVybnMgXHU2M0E1XHU1MTY1XHU3RUQzXHU2NzlDXHU0RTBFXHU0RTAwXHU1M0U1XHU4QkREXHU4QkY0XHU2NjBFXHUzMDAyXG4gICAqL1xuICBhc3luYyBmdW5jdGlvbiBzbm93bHVtYUF0dGFjaChwaWQ/OiBudW1iZXIpOiBQcm9taXNlPHsgb2s6IGJvb2xlYW47IG1lc3NhZ2U6IHN0cmluZyB9PiB7XG4gICAgY29uc3QgcmVzdWx0ID0gYXdhaXQgc25vd2x1bWEuYXR0YWNoQm90KHBpZClcbiAgICByZXR1cm4geyBvazogcmVzdWx0Lm9rLCBtZXNzYWdlOiByZXN1bHQubWVzc2FnZSB9XG4gIH1cblxuICAvKipcbiAgICogXHU2NEE0XHU5NTAwXHU2N0QwXHU0RTJBXHU4RkRCXHU3QTBCXHU3Njg0XHU2Q0U4XHU1MTY1XHUzMDAyXG4gICAqIEBwYXJhbSBwaWQgXHU2MzA3XHU1QjlBXHU4RkRCXHU3QTBCXHU1M0Y3XHVGRjFCXHU0RTBEXHU0RjIwXHU2NUY2XHU2NEE0XHU5NTAwXHU2NzAwXHU4RkQxXHU0RTAwXHU2QjIxXHU2Q0U4XHU1MTY1XHUzMDAyXG4gICAqIEByZXR1cm5zIFx1NjRBNFx1OTUwMFx1N0VEM1x1Njc5Q1x1NEUwRVx1NEUwMFx1NTNFNVx1OEJERFx1OEJGNFx1NjYwRVx1MzAwMlxuICAgKi9cbiAgYXN5bmMgZnVuY3Rpb24gc25vd2x1bWFVbmxvYWQocGlkPzogbnVtYmVyKTogUHJvbWlzZTx7IG9rOiBib29sZWFuOyBtZXNzYWdlOiBzdHJpbmcgfT4ge1xuICAgIHJldHVybiBzbm93bHVtYS51bmxvYWRMYXN0KHBpZClcbiAgfVxuXG4gIC8qKlxuICAgKiBcdThCRkIgUVEgXHU4RkRCXHU3QTBCXHU1MjE3XHU4ODY4XHVGRjA4XHU5NzYyXHU2NzdGXHUzMDBDXHU3NzBCXHU3NzBCXHU2NzA5XHU1NEVBXHU0RTlCIFFRIFx1OEZEQlx1N0EwQlx1MzAwRFx1RkYwOVx1MzAwMlxuICAgKiBcdThCQTRcdTRFMERcdTUxRkFcdTUzRjdcdTc2ODRcdThGREJcdTdBMEJcdTRGMUFcdThCQTkgU25vd0x1bWEgXHU5MUNEXHU2NUIwXHU2M0EyXHU2RDRCXHU0RTAwXHU2QjIxXHU4RDI2XHU1M0Y3XHVGRjFBXHU1QjgzXHU3Njg0XHU4RDI2XHU1M0Y3XHU3RjEzXHU1QjU4XHU1M0VBXHU1NzI4XHUzMDBDXHU4MTBGXHUzMDBEXHU2NUY2XHU1MjM3XHU2NUIwXHVGRjBDXG4gICAqIFx1OTAwMFx1NTFGQVx1NTE4RFx1NzY3Qlx1NUY1NVx1NTQwRVx1NTNFRlx1ODBGRFx1NEUwMFx1NzZGNFx1OEZENFx1NTZERVx1NjVFN1x1NzY4NCBudWxsXHVGRjBDXHU1MTQ5XHU5NzYwXHU4QkZCXHU1MjE3XHU4ODY4XHU3RUEwXHU2QjYzXHU0RTBEXHU4RkM3XHU2NzY1XHUzMDAyXG4gICAqIEByZXR1cm5zIFx1OEZEQlx1N0EwQlx1NTIxN1x1ODg2OFx1RkYxQlx1NjNBN1x1NTIzNlx1NTNGMFx1NzY3Qlx1NEUwRFx1NEUwQVx1NjVGNiBvaz1mYWxzZSArIFx1NTM5Rlx1NTZFMFx1MzAwMlxuICAgKi9cbiAgYXN5bmMgZnVuY3Rpb24gc25vd2x1bWFQcm9jZXNzZXMoKTogUHJvbWlzZTx7IG9rOiBib29sZWFuOyBtZXNzYWdlPzogc3RyaW5nOyBsaXN0OiBTbm93THVtYVByb2Nlc3NbXSB9PiB7XG4gICAgdHJ5IHtcbiAgICAgIGNvbnN0IGxpc3QgPSBhd2FpdCBzbm93bHVtYS5wcm9jZXNzZXMoKVxuICAgICAgY29uc3QgcmVmcmVzaGVkID0gYXdhaXQgUHJvbWlzZS5hbGwoXG4gICAgICAgIGxpc3QubWFwKGFzeW5jIChpdGVtKSA9PiB7XG4gICAgICAgICAgbG9nLmluZm8oYFx1OEZEQlx1N0EwQiAke2l0ZW0ucGlkfSBcdTc2ODRcdThEMjZcdTUzRjcgIHVpbjogJHtpdGVtLnVpbn1gKVxuICAgICAgICAgIGlmIChpdGVtLnVpbikgcmV0dXJuIGl0ZW1cbiAgICAgICAgICB0cnkge1xuICAgICAgICAgICAgcmV0dXJuIChhd2FpdCBzbm93bHVtYS5yZWZyZXNoUHJvY2VzcyhpdGVtLnBpZCkpID8/IGl0ZW1cbiAgICAgICAgICB9IGNhdGNoIHtcbiAgICAgICAgICAgIC8vIFx1NTM1NVx1NEUyQVx1OEZEQlx1N0EwQlx1NTIzN1x1NjVCMFx1NTkzMVx1OEQyNVx1NEUwRFx1NUY3MVx1NTRDRFx1NjU3NFx1NUYyMFx1NTIxN1x1ODg2OFx1RkYxQVx1NEZERFx1NzU1OVx1NTM5Rlx1NjgzN1x1RkYwQ1x1NEUzQlx1NEVCQVx1OEZEOFx1ODBGRFx1NzcwQlx1NTIzMFx1NTE3Nlx1NEVENlx1OEZEQlx1N0EwQlxuICAgICAgICAgICAgcmV0dXJuIGl0ZW1cbiAgICAgICAgICB9XG4gICAgICAgIH0pLFxuICAgICAgKVxuICAgICAgcmV0dXJuIHtcbiAgICAgICAgb2s6IHRydWUsXG4gICAgICAgIGxpc3Q6IHJlZnJlc2hlZCxcbiAgICAgICAgbWVzc2FnZTogcmVmcmVzaGVkLmxlbmd0aCA/ICcnIDogJ1Nub3dMdW1hIFx1OEZEOFx1NkNBMVx1NzcwQlx1NTIzMCBRUSBcdThGREJcdTdBMEJcdUZGMUFcdTUxNDhcdTYyOEFcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTkwQTNcdTRFMkEgUVEgXHU2MjUzXHU1RjAwJyxcbiAgICAgIH1cbiAgICB9IGNhdGNoIChlcnJvcikge1xuICAgICAgcmV0dXJuIHsgb2s6IGZhbHNlLCBtZXNzYWdlOiBkZXNjcmliZVByb2Nlc3NMaXN0RXJyb3IoZXJyb3IpLCBsaXN0OiBbXSB9XG4gICAgfVxuICB9XG5cbiAgLyoqXG4gICAqIFx1OEJBOVx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1N0VEOVx1N0JBMVx1NzQwNlx1NTQ1OFx1NTNEMVx1NEUwMFx1Njc2MVx1ODFFQVx1NkQ0Qlx1NkQ4OFx1NjA2Rlx1RkYxQVx1NTE0OFx1Nzg2RVx1OEJBNFx1OTE0RFx1N0Y2RVx1NTQ4QyBTbm93THVtYSBcdTkwRkRcdTU3MjhcdTRGNERcdUZGMENcdTUxOERcdTc2RjRcdThGREUgT25lQm90IEhUVFAgXHU1M0QxXHU5MDAxXHUzMDAyXG4gICAqIEByZXR1cm5zIFx1NTNEMVx1OTAwMVx1N0VEM1x1Njc5Q1x1NEUwRVx1NEUwMFx1NTNFNVx1OEJERFx1OEJGNFx1NjYwRVx1MzAwMlxuICAgKi9cbiAgYXN5bmMgZnVuY3Rpb24gc25vd2x1bWFUZXN0U2VuZCgpOiBQcm9taXNlPHsgb2s6IGJvb2xlYW47IG1lc3NhZ2U6IHN0cmluZyB9PiB7XG4gICAgY29uc3QgYm90ID0gY2ZnLmJvdFFRLnRyaW0oKVxuICAgIGNvbnN0IG93bmVyID0gY2ZnLnVzZXJRUS50cmltKClcbiAgICBpZiAoIS9eXFxkezUsMTF9JC8udGVzdChib3QpKSByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6ICdcdTY3M0FcdTU2NjhcdTRFQkEgUVEgXHU1M0Y3XHU4OTgxIDV+MTEgXHU0RjREXHU3RUFGXHU2NTcwXHU1QjU3JyB9XG4gICAgaWYgKCEvXlxcZHs1LDExfSQvLnRlc3Qob3duZXIpKSByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6ICdcdTdCQTFcdTc0MDZcdTU0NTggUVEgXHU1M0Y3XHU4OTgxIDV+MTEgXHU0RjREXHU3RUFGXHU2NTcwXHU1QjU3JyB9XG4gICAgaWYgKGJvdCA9PT0gb3duZXIpIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogJ1x1N0JBMVx1NzQwNlx1NTQ1OCBRUSBcdTUzRjdcdTU0OENcdTY3M0FcdTU2NjhcdTRFQkEgUVEgXHU1M0Y3XHU0RTBEXHU4MEZEXHU3NkY4XHU1NDBDJyB9XG4gICAgY29uc3QgaW5zdDogSW5zdGFsbEluZm8gPSBkZXRlY3RJbnN0YWxsKGNmZy5zbm93bHVtYS5kaXIpXG4gICAgaWYgKCFpbnN0Lmluc3RhbGxlZCkgcmV0dXJuIHsgb2s6IGZhbHNlLCBtZXNzYWdlOiBpbnN0LnJlYXNvbiB9XG4gICAgaWYgKCEoYXdhaXQgc25vd2x1bWEucnVubmluZygpKSkgcmV0dXJuIHsgb2s6IGZhbHNlLCBtZXNzYWdlOiAnU25vd0x1bWEgXHU2Q0ExXHU1NzI4XHU4RkQwXHU4ODRDXHVGRjFBXHU1MTQ4XHU2MjhBXHU1QjgzXHU1NDJGXHU1MkE4XHU4RDc3XHU2NzY1JyB9XG4gICAgY29uc3QgZW5kcG9pbnQgPSBzbm93bHVtYUVuZHBvaW50KClcbiAgICBpZiAoIWVuZHBvaW50Lmh0dHBVcmwpIHtcbiAgICAgIHJldHVybiB7XG4gICAgICAgIG9rOiBmYWxzZSxcbiAgICAgICAgbWVzc2FnZTogJ1Nub3dMdW1hIFx1OTE0RFx1N0Y2RVx1OTFDQ1x1NkNBMVx1OEJGQlx1NTIzMCBPbmVCb3QgSFRUUCBcdTU3MzBcdTU3NDBcdUZGMUFcdTU3MjggU25vd0x1bWEgXHU2M0E3XHU1MjM2XHU1M0YwXHU5MUNDXHU3RUQ5XHU1QjgzXHU1RjAwXHU0RTAwXHU0RTJBIEhUVFAgXHU2NzBEXHU1MkExJyxcbiAgICAgIH1cbiAgICB9XG4gICAgbGV0IGpzb246IFJlY29yZDxzdHJpbmcsIHVua25vd24+XG4gICAgdHJ5IHtcbiAgICAgIGpzb24gPSBhd2FpdCBjYWxsQWN0aW9uKFxuICAgICAgICBlbmRwb2ludCxcbiAgICAgICAgJ3NlbmRfcHJpdmF0ZV9tc2cnLFxuICAgICAgICB7XG4gICAgICAgICAgdXNlcl9pZDogTnVtYmVyKG93bmVyKSxcbiAgICAgICAgICBtZXNzYWdlOiAnXHUzMDEwTHVtYSBcdTgxRUFcdTZENEJcdTMwMTFcdTY1MzZcdTUyMzBcdThGRDlcdTY3NjFcdTZEODhcdTYwNkZcdThCRjRcdTY2MEVcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTVERjJcdTdFQ0ZcdTgwRkRcdTZCNjNcdTVFMzhcdTUzRDFcdTZEODhcdTYwNkZcdTRFODZcdTMwMDInLFxuICAgICAgICAgIGF1dG9fZXNjYXBlOiB0cnVlLFxuICAgICAgICB9LFxuICAgICAgICA1MDAwLFxuICAgICAgKVxuICAgIH0gY2F0Y2ggKGVycm9yKSB7XG4gICAgICBjb25zdCBtZXNzYWdlID0gYFx1NkNBMVx1OEZERVx1NEUwQSBRUSBcdTdGNTFcdTUxNzNcdUZGMUEke2Vycm9yIGluc3RhbmNlb2YgRXJyb3IgPyBlcnJvci5tZXNzYWdlIDogU3RyaW5nKGVycm9yKX1gXG4gICAgICBsb2cud2FybihgXHU4MUVBXHU2RDRCXHU2RDg4XHU2MDZGXHU2Q0ExXHU1M0QxXHU1MUZBXHU1M0JCXHVGRjFBJHttZXNzYWdlfWApXG4gICAgICByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2UgfVxuICAgIH1cbiAgICBpZiAoanNvbi5zdGF0dXMgIT09ICdvaycgJiYganNvbi5yZXRjb2RlICE9PSAwKSB7XG4gICAgICBjb25zdCBtZXNzYWdlID0gYFx1NTNEMVx1OTAwMVx1NTkzMVx1OEQyNVx1RkYxQSR7ZmFpbFRleHQoanNvbil9YFxuICAgICAgbG9nLndhcm4oYFx1ODFFQVx1NkQ0Qlx1NkQ4OFx1NjA2Rlx1NkNBMVx1NTNEMVx1NTFGQVx1NTNCQlx1RkYxQSR7bWVzc2FnZX1gKVxuICAgICAgcmV0dXJuIHsgb2s6IGZhbHNlLCBtZXNzYWdlIH1cbiAgICB9XG4gICAgbG9nLmluZm8oJ1x1ODFFQVx1NkQ0Qlx1NkQ4OFx1NjA2Rlx1NURGMlx1NTNEMVx1NTIzMFx1N0JBMVx1NzQwNlx1NTQ1OCBRUScpXG4gICAgcmV0dXJuIHsgb2s6IHRydWUsIG1lc3NhZ2U6ICdcdTgxRUFcdTZENEJcdTZEODhcdTYwNkZcdTVERjJcdTUzRDFcdTUxRkEnIH1cbiAgfVxuXG4gIC8qKlxuICAgKiBcdTkxQ0RcdTdGNkVcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQzZcdTc4MDFcdUZGMUFcdTUwNUMgU25vd0x1bWEgXHUyMTkyIFx1NTIyMFx1NjVFN1x1NTFFRFx1NjM2RSBcdTIxOTIgXHU3NTI4XHU2M0QyXHU0RUY2XHU3NTFGXHU2MjEwXHU3Njg0XHU2NUIwXHU1QkM2XHU3ODAxXHU5MUNEXHU1NDJGXHUzMDAyXG4gICAqIFx1NzUyOFx1NEU4RVx1MzAwQ1x1NEU0Qlx1NTI0RFx1NjI0Qlx1NTJBOFx1OEJCRVx1OEZDN1x1NUJDNlx1NzgwMVx1RkYwQ1x1NjNEMlx1NEVGNlx1NzY3Qlx1NEUwRFx1NEUwQVx1MzAwRFx1NzY4NFx1NjBDNVx1NTFCNVx1MzAwMlxuICAgKiBAcmV0dXJucyBcdTdFRDNcdTY3OUNcdTRFMEVcdTRFMDBcdTUzRTVcdThCRERcdThCRjRcdTY2MEVcdTMwMDJcbiAgICovXG4gIGFzeW5jIGZ1bmN0aW9uIHNub3dsdW1hUmVzZXRQYXNzd29yZCgpOiBQcm9taXNlPHsgb2s6IGJvb2xlYW47IG1lc3NhZ2U6IHN0cmluZyB9PiB7XG4gICAgY29uc3QgcmVzdWx0ID0gYXdhaXQgc25vd2x1bWEucmVzZXRQYXNzd29yZCgpXG4gICAgc25vd2x1bWFSdW5uaW5nID0gcmVzdWx0Lm9rIHx8IChhd2FpdCBzbm93bHVtYS5ydW5uaW5nKCkpXG4gICAgcmV0dXJuIHJlc3VsdFxuICB9XG5cbiAgLyoqXG4gICAqIFx1NTcyOFx1N0NGQlx1N0VERlx1NjU4N1x1NEVGNlx1N0JBMVx1NzQwNlx1NTY2OFx1OTFDQ1x1NjI1M1x1NUYwMFx1NjVFNVx1NUZEN1x1NjU4N1x1NEVGNlx1NTkzOVx1RkYwOFx1NEUwRFx1NUI1OFx1NTcyOFx1NUMzMVx1NTE0OFx1NUVGQVx1NTFGQVx1Njc2NVx1RkYwOVx1MzAwMlxuICAgKiBcdTRFMERcdTgwRkRcdTVFMjYgd2luZG93c0hpZGVcdUZGMUFOb2RlIFx1NEYxQVx1NjI4QVx1NUI4M1x1N0ZGQlx1OEJEMVx1NjIxMCBTVEFSVFVQSU5GTyBcdTc2ODQgU1dfSElERVx1RkYwQ1x1OEQ0NFx1NkU5MFx1N0JBMVx1NzQwNlx1NTY2OFx1N0E5N1x1NTNFM1x1NEYxQVx1OERERlx1Nzc0MFx1ODhBQlx1OTY5MFx1ODVDRlx1RkYwOFx1NjI1M1x1NUYwMFx1NTM3NFx1NzcwQlx1NEUwRFx1ODlDMVx1RkYwOVx1MzAwMlxuICAgKiBAcmV0dXJucyBcdTdFRDNcdTY3OUNcdTRFMEVcdTY1ODdcdTRFRjZcdTU5MzlcdThERUZcdTVGODRcdTMwMDJcbiAgICovXG4gIGFzeW5jIGZ1bmN0aW9uIG9wZW5Mb2dzRGlyKCk6IFByb21pc2U8eyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nIH0+IHtcbiAgICBjb25zdCBkaXIgPSBlbnN1cmVEaXIoZGF0YURpcignbG9ncycpKVxuICAgIHJldHVybiBuZXcgUHJvbWlzZSgocmVzb2x2ZSkgPT4ge1xuICAgICAgY29uc3QgY2hpbGQgPSBzcGF3bignZXhwbG9yZXIuZXhlJywgW2Rpcl0sIHsgZGV0YWNoZWQ6IHRydWUsIHN0ZGlvOiAnaWdub3JlJyB9KVxuICAgICAgY2hpbGQub25jZSgnZXJyb3InLCAoZXJyb3I6IEVycm9yKSA9PiB7XG4gICAgICAgIGxvZy53YXJuKGBcdTYyNTNcdTVGMDBcdTY1RTVcdTVGRDdcdTY1ODdcdTRFRjZcdTU5MzlcdTU5MzFcdThEMjVcdUZGMUEke2Vycm9yLm1lc3NhZ2V9YClcbiAgICAgICAgcmVzb2x2ZSh7IG9rOiBmYWxzZSwgbWVzc2FnZTogYFx1NjI1M1x1NEUwRFx1NUYwMFx1NjVFNVx1NUZEN1x1NjU4N1x1NEVGNlx1NTkzOVx1RkYxQSR7ZXJyb3IubWVzc2FnZX1gIH0pXG4gICAgICB9KVxuICAgICAgY2hpbGQub25jZSgnc3Bhd24nLCAoKSA9PiB7XG4gICAgICAgIGNoaWxkLnVucmVmKClcbiAgICAgICAgcmVzb2x2ZSh7IG9rOiB0cnVlLCBtZXNzYWdlOiBgXHU2NUU1XHU1RkQ3XHU2NTg3XHU0RUY2XHU1OTM5XHU3NkVFXHU1RjU1XHVGRjFBJHtkaXJ9YCB9KVxuICAgICAgfSlcbiAgICB9KVxuICB9XG5cbiAgcmV0dXJuIHtcbiAgICAvKipcbiAgICAgKiBcdTYzRDJcdTRFRjZcdTg4QzVcdThGN0RcdTY1RjZcdThDMDNcdTc1MjhcdUZGMUFcdTUxNDhcdTYzMDlcdTk3MDBcdTYyQzlcdThENzcgU25vd0x1bWFcdUZGMENcdTUxOERcdTYzMDlcdTk3MDBcdTgxRUFcdTUyQThcdTYzQTVcdTUxNjVcdTUyQTlcdTYyNEJcdTUzRjdcdTMwMDJcbiAgICAgKiBAcmV0dXJucyBcdTRFMjRcdTk4NzlcdTkwRkRcdTVDM0RcdTUyOUJcdTUwNUFcdTVCOENcdUZGMDhcdTYyMTZcdTU5MzFcdThEMjVcdThCQjBcdTY1RTVcdTVGRDdcdUZGMDlcdTU0MEUgcmVzb2x2ZVx1MzAwMlxuICAgICAqL1xuICAgIHN0YXJ0KCk6IFByb21pc2U8dm9pZD4ge1xuICAgICAgcmV0dXJuIChhc3luYyAoKSA9PiB7XG4gICAgICAgIGlmIChjZmcuc25vd2x1bWEuYXV0b1N0YXJ0KSBhd2FpdCBhdXRvU3RhcnRTbm93THVtYSgpXG4gICAgICAgIGlmIChjZmcuYXV0b0F0dGFjaCkgYXdhaXQgYXV0b0F0dGFjaEJvdCgpXG4gICAgICB9KSgpLmNhdGNoKChlcnJvcjogdW5rbm93bikgPT4ge1xuICAgICAgICBsb2cud2FybignXHU4MUVBXHU1MkE4XHU1NDJGXHU1MkE4IC8gXHU4MUVBXHU1MkE4XHU2M0E1XHU1MTY1XHU1MUZBXHU5NTE5XHVGRjFBJywgKGVycm9yIGFzIEVycm9yKS5tZXNzYWdlKVxuICAgICAgfSlcbiAgICB9LFxuICAgIHN0b3AoKTogdm9pZCB7XG4gICAgICBzbm93bHVtYS5kaXNwb3NlKClcbiAgICB9LFxuICAgIHN0YXR1cyxcbiAgICBjb25maWcoKTogeyBvazogdHJ1ZTsgY29uZmlnOiBMdW1hQ29uZmlnOyBjb25maWdGaWxlOiBzdHJpbmcgfSB7XG4gICAgICByZXR1cm4geyBvazogdHJ1ZSwgY29uZmlnOiBjZmcsIGNvbmZpZ0ZpbGU6IGNvbmZpZ0ZpbGUoKSB9XG4gICAgfSxcbiAgICBzYXZlKHBhdGNoOiB1bmtub3duKTogeyBvazogdHJ1ZTsgY29uZmlnOiBMdW1hQ29uZmlnOyBzdGF0dXM6IFBhbmVsU3RhdHVzIH0ge1xuICAgICAgY29uc3QgYmVmb3JlID0gY2ZnXG4gICAgICBjZmcgPSBzYXZlQ29uZmlnKG1lcmdlQ29uZmlnKGNmZywgcGF0Y2gpKVxuICAgICAgaWYgKGJlZm9yZS51c2VyUVEgIT09IGNmZy51c2VyUVEgfHwgYmVmb3JlLmJvdFFRICE9PSBjZmcuYm90UVEpIG9uQWNjb3VudENoYW5nZT8uKClcbiAgICAgIHN5bmNTZWNyZXRzKClcbiAgICAgIGNvbnN0IGNoYW5nZXMgPSBkZXNjcmliZUNvbmZpZ0NoYW5nZXMoYmVmb3JlLCBjZmcpXG4gICAgICBsb2cuaW5mbyhjaGFuZ2VzID8gYFx1OTE0RFx1N0Y2RVx1NURGMlx1NEZERFx1NUI1OFx1RkYxQSR7Y2hhbmdlc31gIDogJ1x1OTE0RFx1N0Y2RVx1NURGMlx1NEZERFx1NUI1OFx1RkYxQVx1NkNBMVx1NjcwOVx1NTNEOFx1NTMxNicpXG4gICAgICByZXR1cm4geyBvazogdHJ1ZSwgY29uZmlnOiBjZmcsIHN0YXR1czogc3RhdHVzKCkgfVxuICAgIH0sXG4gICAgbG9ncyhsaW1pdCA9IDIwMCk6IHsgb2s6IHRydWU7IGxvZ3M6IExvZ0VudHJ5W10gfSB7XG4gICAgICByZXR1cm4geyBvazogdHJ1ZSwgbG9nczogbG9nZ2VyLnJlY2VudChsaW1pdCkgfVxuICAgIH0sXG4gICAgcmVzZXQoKTogeyBvazogdHJ1ZTsgY29uZmlnOiBMdW1hQ29uZmlnOyBzdGF0dXM6IFBhbmVsU3RhdHVzIH0ge1xuICAgICAgLy8gXHU1MTQ4XHU2RTA1XHU0RjFBXHU4QkREXHU3RjEzXHU1QjU4XHVGRjBDXHU5MDdGXHU1MTREXHU5MUNEXHU3RjZFXHU1NDBFXHU4RkQ4XHU2NjNFXHU3OTNBXHU2NUU3XHU3Njg0XHU2M0E1XHU1MTY1XHU3RUQzXHU4QkJBIC8gXHU2NjM1XHU3OUYwIC8gXHU3NjdCXHU1RjU1IHRva2VuXG4gICAgICBzbm93bHVtYS5yZXNldCgpXG4gICAgICBzbm93bHVtYVJ1bm5pbmcgPSBmYWxzZVxuICAgICAgdHJ5IHtcbiAgICAgICAgcm1TeW5jKGRhdGFEaXIoKSwgeyByZWN1cnNpdmU6IHRydWUsIGZvcmNlOiB0cnVlIH0pXG4gICAgICB9IGNhdGNoIChlcnJvcikge1xuICAgICAgICBsb2cud2FybihgXHU1MjIwXHU5NjY0XHU2M0QyXHU0RUY2XHU2NTcwXHU2MzZFXHU3NkVFXHU1RjU1XHU1OTMxXHU4RDI1XHVGRjFBJHsoZXJyb3IgYXMgRXJyb3IpLm1lc3NhZ2V9YClcbiAgICAgIH1cbiAgICAgIGxvZ2dlci5jbGVhcigpXG4gICAgICBjZmcgPSBsb2FkQ29uZmlnKClcbiAgICAgIGxvZy5pbmZvKCdcdTVERjJcdTZFMDVcdTdBN0FcdTYzRDJcdTRFRjZcdTY1NzBcdTYzNkVcdUZGMUFcdTkxNERcdTdGNkVcdTU0OENcdTY1RTVcdTVGRDdcdTU2REVcdTUyMzBcdTUyMURcdTU5Q0JcdTcyQjZcdTYwMDEnKVxuICAgICAgcmV0dXJuIHsgb2s6IHRydWUsIGNvbmZpZzogY2ZnLCBzdGF0dXM6IHN0YXR1cygpIH1cbiAgICB9LFxuICAgIG9wZW5Mb2dzRGlyLFxuICAgIGNoZWNrRGlyKGRpcjogc3RyaW5nKTogeyBvazogdHJ1ZTsgaW5zdGFsbGVkOiBib29sZWFuOyByZWFzb246IHN0cmluZzsgdmVyc2lvbjogc3RyaW5nIH0ge1xuICAgICAgY29uc3QgaW5zdDogSW5zdGFsbEluZm8gPSBkZXRlY3RJbnN0YWxsKHR5cGVvZiBkaXIgPT09ICdzdHJpbmcnID8gZGlyIDogJycpXG4gICAgICByZXR1cm4geyBvazogdHJ1ZSwgaW5zdGFsbGVkOiBpbnN0Lmluc3RhbGxlZCwgcmVhc29uOiBpbnN0LnJlYXNvbiwgdmVyc2lvbjogaW5zdC52ZXJzaW9uIH1cbiAgICB9LFxuICAgIHNub3dsdW1hU3RhcnQsXG4gICAgc25vd2x1bWFBdHRhY2gsXG4gICAgc25vd2x1bWFVbmxvYWQsXG4gICAgc25vd2x1bWFQcm9jZXNzZXMsXG4gICAgc25vd2x1bWFUZXN0U2VuZCxcbiAgICBzbm93bHVtYVJlc2V0UGFzc3dvcmQsXG4gICAgc25vd2x1bWFQYXNzd29yZCgpOiB7IG9rOiB0cnVlOyBwYXNzd29yZDogc3RyaW5nOyBhdXRvOiBib29sZWFuIH0ge1xuICAgICAgcmV0dXJuIHsgb2s6IHRydWUsIHBhc3N3b3JkOiBzbm93bHVtYS5wYXNzd29yZCgpLCBhdXRvOiBjZmcuc25vd2x1bWEucGFzc3dvcmRBdXRvIH1cbiAgICB9LFxuICAgIGVuZHBvaW50KCk6IERldGVjdGVkRW5kcG9pbnQge1xuICAgICAgcmV0dXJuIHNub3dsdW1hRW5kcG9pbnQoKVxuICAgIH0sXG4gIH1cbn1cbiIsICIvLyBMdW1hIFx1MDBCNyBcdTkxNERcdTdGNkVcdThCRkJcdTUxOTlcdUZGMUFcdTlFRDhcdThCQTRcdTUwM0NcdTMwMDFcdTdDN0JcdTU3OEJcdTY1MzZcdTdBODRcdTMwMDFcdTU0MDhcdTVFNzZcdTk3NjJcdTY3N0ZcdTYzRDBcdTRFQTRcdTc2ODRcdTg4NjVcdTRFMDFcdTMwMDJcclxuLy9cclxuLy8gXHU0RTBEXHU1MDVBIHpvZFx1RkYxQVx1NUI1N1x1NkJCNVx1NUMzMVx1OTBBM1x1NEU0OFx1NTFFMFx1NEUyQVx1RkYwQ1x1NjI0Qlx1NTE5OVx1NjUzNlx1N0E4NFx1NTFGRFx1NjU3MFx1NURGMlx1N0VDRlx1NTkxRlx1NzUyOFx1RkYwQ1x1NEU1Rlx1OTA3Rlx1NTE0RFx1NUYxNVx1NTE2NVx1OEZEMFx1ODg0Q1x1NjVGNlx1NEY5RFx1OEQ1Nlx1MzAwMlxyXG4vLyBcdTkxNERcdTdGNkVcdTg0M0RcdTU3Mjggfi8uZHNoL3BsdWdpbnMtZGF0YS9sdW1hL2NvbmZpZy5qc29uXHVGRjBDXHU5NzYyXHU2NzdGXHU1M0VGXHU0RUU1XHU5MDFBXHU4RkM3IC9sdW1hL2FwaS9jb25maWcgXHU2NTM5XHUzMDAyXHJcblxyXG5pbXBvcnQgeyBjb25maWdGaWxlLCByZWFkSnNvbiwgd3JpdGVKc29uIH0gZnJvbSAnLi9zdG9yZS5qcydcclxuXHJcbi8qKiBTbm93THVtYSBcdTc2RjhcdTUxNzNcdTc2ODRcdTkxNERcdTdGNkVcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBTbm93THVtYUNvbmZpZyB7XHJcbiAgLyoqIFx1NEUzQlx1NEVCQVx1ODFFQVx1NURGMVx1ODlFM1x1NTM4Qlx1NTFGQVx1Njc2NVx1NzY4NCBTbm93THVtYSBcdTc2RUVcdTVGNTVcdUZGMUJcdTdBN0EgPSBcdThGRDhcdTZDQTFcdTU4NkJcdTMwMDIgKi9cclxuICBkaXI6IHN0cmluZ1xyXG4gIC8qKiBcdTYzRDJcdTRFRjZcdTg4QzVcdThGN0RcdUZGMDg9IFx1NTQyRlx1NTJBOCBEU0hcdUZGMDlcdTY1RjZcdTk4N0FcdTYyNEJcdTU0MkZcdTUyQTggU25vd0x1bWFcdUZGMUJcdTk3NjJcdTY3N0ZcdTRFMEFcdTc2ODRcdTVGMDBcdTUxNzNcdUZGMENcdTlFRDhcdThCQTRcdTUxNzNcdTMwMDIgKi9cclxuICBhdXRvU3RhcnQ6IGJvb2xlYW5cclxuICAvKiogU25vd0x1bWEgXHU2M0E3XHU1MjM2XHU1M0YwXHVGRjA4V2ViVUlcdUZGMDlcdTdBRUZcdTUzRTNcdUZGMUFcdThDMDNcdTVCODNcdTc2ODRcdTdCQTFcdTc0MDZcdTYzQTVcdTUzRTNcdTg5ODFcdTc1MjhcdUZGMENcdTlFRDhcdThCQTQgNTA5OVx1MzAwMiAqL1xyXG4gIHdlYnVpUG9ydDogbnVtYmVyXHJcbiAgLyoqIFx1NjNBN1x1NTIzNlx1NTNGMFx1NUJDNlx1NzgwMVx1RkYxQVx1NjNEMlx1NEVGNlx1ODFFQVx1NTJBOFx1NzUxRlx1NjIxMFx1NUU3Nlx1NEZERFx1NUI1OFx1RkYwQ1x1NzUyOFx1Njc2NVx1NzY3Qlx1NUY1NVx1NUI4M1x1NzY4NFx1N0JBMVx1NzQwNlx1NjNBNVx1NTNFM1x1RkYwOFx1NjNBNVx1NTE2NVx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1MzAwMVx1NTQwQ1x1NjEwRlx1NTM0Rlx1OEJBRVx1RkYwOVx1MzAwMiAqL1xyXG4gIHdlYnVpUGFzc3dvcmQ6IHN0cmluZ1xyXG4gIC8qKiBcdTVCQzZcdTc4MDFcdTY2MkZcdTYzRDJcdTRFRjZcdTgxRUFcdTUyQThcdTc1MUZcdTYyMTBcdTc2ODRcdUZGMDhcdTk3NjJcdTY3N0ZcdTUzRUZcdTRFRTVcdTY2M0VcdTc5M0FcdTUxRkFcdTY3NjVcdUZGMENcdTRFM0JcdTRFQkFcdTgxRUFcdTVERjFcdThCQkVcdTc2ODRcdTUyMTlcdTY2M0VcdTc5M0FcdTRFM0FcdTdBN0FcdUZGMDlcdTMwMDIgKi9cclxuICBwYXNzd29yZEF1dG86IGJvb2xlYW5cclxufVxyXG5cclxuLyoqIFx1NjNEMlx1NEVGNlx1NTE2OFx1OTBFOFx1OTE0RFx1N0Y2RVx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIEx1bWFDb25maWcge1xyXG4gIC8qKiBcdTY3M0FcdTU2NjhcdTRFQkEgUVEgXHU1M0Y3XHVGRjFCXHU3NTI4XHU2NzY1XHU1NzI4IFNub3dMdW1hIFx1OTFDQ1x1OEJBNFx1NTFGQVx1OEJFNVx1NkNFOFx1NTE2NVx1NTRFQVx1NEUyQSBRUSBcdThGREJcdTdBMEJcdTMwMDIgKi9cclxuICBib3RRUTogc3RyaW5nXHJcbiAgLyoqIFx1NEUzQlx1NEVCQSBRUSBcdTUzRjdcdUZGMUJcdTY3NDNcdTk2NTBcdTUyMjRcdTY1QURcdTc1MjhcdUZGMENcdTYzRDJcdTRFRjZcdTUzRUFcdTY3MERcdTUyQTFcdThGRDlcdTRFMkFcdTUzRjdcdTMwMDIgKi9cclxuICB1c2VyUVE6IHN0cmluZ1xyXG4gIC8qKiBcdTYzRDJcdTRFRjZcdTg4QzVcdThGN0RcdUZGMDg9IFx1NTQyRlx1NTJBOCBEU0hcdUZGMDlcdTY1RjZcdTc1MjhcdTVERjJcdTRGRERcdTVCNThcdTc2ODRcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTgxRUFcdTUyQThcdTYzQTVcdTUxNjVcdUZGMUJcdTk3NjJcdTY3N0ZcdTVGMDBcdTUxNzNcdUZGMENcdTlFRDhcdThCQTRcdTUxNzNcdTMwMDIgKi9cclxuICBhdXRvQXR0YWNoOiBib29sZWFuXHJcbiAgc25vd2x1bWE6IFNub3dMdW1hQ29uZmlnXHJcbn1cclxuXHJcbi8qKiBcdTlFRDhcdThCQTRcdTkxNERcdTdGNkVcdUZGMUFcdTUxNjhcdTkwRThcdTRFM0FcdTdBN0FcdTMwMDJcdTdBN0FcdTc2RUVcdTVGNTUgPSBcdTZDQTFcdTg4QzUgU25vd0x1bWFcdTMwMDIgKi9cclxuZXhwb3J0IGNvbnN0IERFRkFVTFRfQ09ORklHOiBMdW1hQ29uZmlnID0ge1xyXG4gIGJvdFFROiAnJyxcclxuICB1c2VyUVE6ICcnLFxyXG4gIGF1dG9BdHRhY2g6IGZhbHNlLFxyXG4gIHNub3dsdW1hOiB7IGRpcjogJycsIGF1dG9TdGFydDogZmFsc2UsIHdlYnVpUG9ydDogNTA5OSwgd2VidWlQYXNzd29yZDogJycsIHBhc3N3b3JkQXV0bzogZmFsc2UgfSxcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NjI4QVx1NjcyQVx1NzdFNVx1NTAzQ1x1NjUzNlx1N0E4NFx1NjIxMFx1NUI1N1x1N0IyNlx1NEUzMlx1RkYwOFx1NTNCQlx1NjM4OVx1OTk5Nlx1NUMzRVx1N0E3QVx1NzY3RFx1RkYwOVx1RkYwQ1x1OTc1RVx1NUI1N1x1N0IyNlx1NEUzMlx1NEUwMFx1NUY4Qlx1NUY1M1x1N0E3QVx1MzAwMlxyXG4gKiBAcGFyYW0gdmFsdWUgXHU1OTE2XHU5MEU4XHU0RjIwXHU4RkRCXHU2NzY1XHU3Njg0XHU1MDNDXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NjUzNlx1N0E4NFx1NTQwRVx1NzY4NFx1NUI1N1x1N0IyNlx1NEUzMlx1MzAwMlxyXG4gKi9cclxuZnVuY3Rpb24gYXNTdHJpbmcodmFsdWU6IHVua25vd24pOiBzdHJpbmcge1xyXG4gIHJldHVybiB0eXBlb2YgdmFsdWUgPT09ICdzdHJpbmcnID8gdmFsdWUudHJpbSgpIDogJydcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NjI4QVx1NjcyQVx1NzdFNVx1NTAzQ1x1NjUzNlx1N0E4NFx1NjIxMFx1NUUwM1x1NUMxNFx1RkYwOFx1NTNFQVx1NjcwOVx1NzcxRlx1NkI2M1x1NzY4NCB0cnVlIC8gZmFsc2UgXHU2MjREXHU3Qjk3XHU2NTcwXHVGRjA5XHUzMDAyXHJcbiAqIEBwYXJhbSB2YWx1ZSBcdTU5MTZcdTkwRThcdTRGMjBcdThGREJcdTY3NjVcdTc2ODRcdTUwM0NcdTMwMDJcclxuICogQHBhcmFtIGZhbGxiYWNrIFx1NEUwRFx1NjYyRlx1NUUwM1x1NUMxNFx1NjVGNlx1NzUyOFx1NzY4NFx1OUVEOFx1OEJBNFx1NTAzQ1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTY1MzZcdTdBODRcdTU0MEVcdTc2ODRcdTVFMDNcdTVDMTRcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIGFzQm9vbGVhbih2YWx1ZTogdW5rbm93biwgZmFsbGJhY2s6IGJvb2xlYW4pOiBib29sZWFuIHtcclxuICByZXR1cm4gdHlwZW9mIHZhbHVlID09PSAnYm9vbGVhbicgPyB2YWx1ZSA6IGZhbGxiYWNrXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTYyOEFcdTY3MkFcdTc3RTVcdTUwM0NcdTY1MzZcdTdBODRcdTYyMTBcdTU0MDhcdTZDRDVcdTdBRUZcdTUzRTNcdTUzRjdcdUZGMDgxXHUyMDEzNjU1MzVcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIHZhbHVlIFx1NTkxNlx1OTBFOFx1NEYyMFx1OEZEQlx1Njc2NVx1NzY4NFx1NTAzQ1x1RkYwOFx1NjU3MFx1NUI1N1x1NjIxNlx1NjU3MFx1NUI1N1x1NUI1N1x1N0IyNlx1NEUzMlx1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gZmFsbGJhY2sgXHU0RTBEXHU1NDA4XHU2Q0Q1XHU2NUY2XHU3NTI4XHU3Njg0XHU5RUQ4XHU4QkE0XHU3QUVGXHU1M0UzXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NjUzNlx1N0E4NFx1NTQwRVx1NzY4NFx1N0FFRlx1NTNFM1x1MzAwMlxyXG4gKi9cclxuZnVuY3Rpb24gYXNQb3J0KHZhbHVlOiB1bmtub3duLCBmYWxsYmFjazogbnVtYmVyKTogbnVtYmVyIHtcclxuICBjb25zdCBwYXJzZWQgPSB0eXBlb2YgdmFsdWUgPT09ICdudW1iZXInID8gdmFsdWUgOiB0eXBlb2YgdmFsdWUgPT09ICdzdHJpbmcnID8gTnVtYmVyKHZhbHVlKSA6IE51bWJlci5OYU5cclxuICByZXR1cm4gTnVtYmVyLmlzSW50ZWdlcihwYXJzZWQpICYmIHBhcnNlZCA+IDAgJiYgcGFyc2VkIDwgNjU1MzYgPyBwYXJzZWQgOiBmYWxsYmFja1xyXG59XHJcblxyXG4vKipcclxuICogXHU2MjhBXHU1OTE2XHU5MEU4XHU2NTcwXHU2MzZFXHU2NTM2XHU3QTg0XHU2MjEwXHU5MTREXHU3RjZFXHU1QkY5XHU4QzYxXHVGRjBDXHU3RjNBXHU1QjU3XHU2QkI1XHU1ODZCXHU5RUQ4XHU4QkE0XHU1MDNDXHUzMDAyXHJcbiAqIFx1NzUyOFx1NEU4RVx1MzAwQ1x1OEJGQlx1NjU4N1x1NEVGNlx1MzAwRFx1NTQ4Q1x1MzAwQ1x1OEJGQlx1OTc2Mlx1Njc3Rlx1NjNEMFx1NEVBNFx1NzY4NCBKU09OXHUzMDBEXHU0RTI0XHU1OTA0XHUzMDAyXHJcbiAqIEBwYXJhbSByYXcgXHU2NzJBXHU3N0U1XHU3RUQzXHU2Nzg0XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NUI4Q1x1NjU3NFx1OTE0RFx1N0Y2RVx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIG5vcm1hbGl6ZUNvbmZpZyhyYXc6IHVua25vd24pOiBMdW1hQ29uZmlnIHtcclxuICBjb25zdCBzcmMgPSAocmF3ICYmIHR5cGVvZiByYXcgPT09ICdvYmplY3QnID8gcmF3IDoge30pIGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+XHJcbiAgY29uc3Qgc25vd2x1bWEgPSAoc3JjLnNub3dsdW1hICYmIHR5cGVvZiBzcmMuc25vd2x1bWEgPT09ICdvYmplY3QnID8gc3JjLnNub3dsdW1hIDoge30pIGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+XHJcbiAgY29uc3QgYXV0b1N0YXJ0ID0gYXNCb29sZWFuKHNub3dsdW1hLmF1dG9TdGFydCwgREVGQVVMVF9DT05GSUcuc25vd2x1bWEuYXV0b1N0YXJ0KVxyXG4gIHJldHVybiB7XHJcbiAgICBib3RRUTogYXNTdHJpbmcoc3JjLmJvdFFRKSxcclxuICAgIHVzZXJRUTogYXNTdHJpbmcoc3JjLnVzZXJRUSksXHJcbiAgICAvLyBcdTgxRUFcdTUyQThcdTYzQTVcdTUxNjVcdTRGOURcdThENTYgU25vd0x1bWEgXHU1NzI4XHU4RkQwXHU4ODRDXHVGRjFBXHU2Q0ExXHU1RjAwXHU4MUVBXHU1MkE4XHU1NDJGXHU1MkE4XHU2NUY2XHU4RkQ5XHU0RTJBXHU1RjAwXHU1MTczXHU2Q0ExXHU2NzA5XHU2MTBGXHU0RTQ5XHVGRjBDXHU3RURGXHU0RTAwXHU2NTM2XHU2MjEwIGZhbHNlXHJcbiAgICBhdXRvQXR0YWNoOiBhdXRvU3RhcnQgPyBhc0Jvb2xlYW4oc3JjLmF1dG9BdHRhY2gsIERFRkFVTFRfQ09ORklHLmF1dG9BdHRhY2gpIDogZmFsc2UsXHJcbiAgICBzbm93bHVtYToge1xyXG4gICAgICBkaXI6IGFzU3RyaW5nKHNub3dsdW1hLmRpciksXHJcbiAgICAgIGF1dG9TdGFydCxcclxuICAgICAgd2VidWlQb3J0OiBhc1BvcnQoc25vd2x1bWEud2VidWlQb3J0LCBERUZBVUxUX0NPTkZJRy5zbm93bHVtYS53ZWJ1aVBvcnQpLFxyXG4gICAgICB3ZWJ1aVBhc3N3b3JkOiBhc1N0cmluZyhzbm93bHVtYS53ZWJ1aVBhc3N3b3JkKSxcclxuICAgICAgcGFzc3dvcmRBdXRvOiBhc0Jvb2xlYW4oc25vd2x1bWEucGFzc3dvcmRBdXRvLCBERUZBVUxUX0NPTkZJRy5zbm93bHVtYS5wYXNzd29yZEF1dG8pLFxyXG4gICAgfSxcclxuICB9XHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTc1MjhcdTk3NjJcdTY3N0ZcdTYzRDBcdTRFQTRcdTc2ODRcdTg4NjVcdTRFMDFcdTg5ODZcdTc2RDZcdTczQjBcdTY3MDlcdTkxNERcdTdGNkVcdUZGMUFcdTUzRUFcdThCQTRcdTUxRkFcdTczQjBcdTRFMTRcdTY2MkZcdTVCNTdcdTdCMjZcdTRFMzJcdTc2ODRcdTVCNTdcdTZCQjVcdUZGMENcdTUxNzZcdTRGNTlcdTRGRERcdTYzMDFcdTUzOUZcdTUwM0NcdTMwMDJcclxuICogQHBhcmFtIGJhc2UgXHU3M0IwXHU2NzA5XHU5MTREXHU3RjZFXHUzMDAyXHJcbiAqIEBwYXJhbSBwYXRjaCBcdTk3NjJcdTY3N0ZcdTYzRDBcdTRFQTRcdTc2ODRcdTY3MkFcdTc3RTVcdTdFRDNcdTY3ODRcdTMwMDJcclxuICogQHJldHVybnMgXHU1NDA4XHU1RTc2XHU1NDBFXHU3Njg0XHU2NUIwXHU5MTREXHU3RjZFXHVGRjA4XHU0RTBEXHU1MTk5XHU3NkQ4XHVGRjA5XHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gbWVyZ2VDb25maWcoYmFzZTogTHVtYUNvbmZpZywgcGF0Y2g6IHVua25vd24pOiBMdW1hQ29uZmlnIHtcclxuICBjb25zdCBzcmMgPSAocGF0Y2ggJiYgdHlwZW9mIHBhdGNoID09PSAnb2JqZWN0JyA/IHBhdGNoIDoge30pIGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+XHJcbiAgY29uc3QgcGljayA9IChvYmo6IFJlY29yZDxzdHJpbmcsIHVua25vd24+LCBrZXk6IHN0cmluZywgZmFsbGJhY2s6IHN0cmluZyk6IHN0cmluZyA9PiB7XHJcbiAgICBjb25zdCB2YWx1ZSA9IG9ialtrZXldXHJcbiAgICByZXR1cm4gdHlwZW9mIHZhbHVlID09PSAnc3RyaW5nJyA/IHZhbHVlLnRyaW0oKSA6IGZhbGxiYWNrXHJcbiAgfVxyXG4gIGNvbnN0IHBpY2tCb29sZWFuID0gKG9iajogUmVjb3JkPHN0cmluZywgdW5rbm93bj4sIGtleTogc3RyaW5nLCBmYWxsYmFjazogYm9vbGVhbik6IGJvb2xlYW4gPT4ge1xyXG4gICAgY29uc3QgdmFsdWUgPSBvYmpba2V5XVxyXG4gICAgcmV0dXJuIHR5cGVvZiB2YWx1ZSA9PT0gJ2Jvb2xlYW4nID8gdmFsdWUgOiBmYWxsYmFja1xyXG4gIH1cclxuICBjb25zdCBwaWNrUG9ydCA9IChvYmo6IFJlY29yZDxzdHJpbmcsIHVua25vd24+LCBrZXk6IHN0cmluZywgZmFsbGJhY2s6IG51bWJlcik6IG51bWJlciA9PiB7XHJcbiAgICByZXR1cm4gYXNQb3J0KG9ialtrZXldLCBmYWxsYmFjaylcclxuICB9XHJcbiAgY29uc3Qgc25vd2x1bWEgPSAoc3JjLnNub3dsdW1hICYmIHR5cGVvZiBzcmMuc25vd2x1bWEgPT09ICdvYmplY3QnID8gc3JjLnNub3dsdW1hIDoge30pIGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+XHJcbiAgY29uc3QgYXV0b1N0YXJ0ID0gcGlja0Jvb2xlYW4oc25vd2x1bWEsICdhdXRvU3RhcnQnLCBiYXNlLnNub3dsdW1hLmF1dG9TdGFydClcclxuICByZXR1cm4ge1xyXG4gICAgYm90UVE6IHBpY2soc3JjLCAnYm90UVEnLCBiYXNlLmJvdFFRKSxcclxuICAgIHVzZXJRUTogcGljayhzcmMsICd1c2VyUVEnLCBiYXNlLnVzZXJRUSksXHJcbiAgICAvLyBcdTgxRUFcdTUyQThcdTYzQTVcdTUxNjVcdTRGOURcdThENTYgU25vd0x1bWEgXHU1NzI4XHU4RkQwXHU4ODRDXHVGRjFBXHU2Q0ExXHU1RjAwXHU4MUVBXHU1MkE4XHU1NDJGXHU1MkE4XHU2NUY2XHU4RkQ5XHU0RTJBXHU1RjAwXHU1MTczXHU2Q0ExXHU2NzA5XHU2MTBGXHU0RTQ5XHVGRjBDXHU3RURGXHU0RTAwXHU2NTM2XHU2MjEwIGZhbHNlXHJcbiAgICBhdXRvQXR0YWNoOiBhdXRvU3RhcnQgPyBwaWNrQm9vbGVhbihzcmMsICdhdXRvQXR0YWNoJywgYmFzZS5hdXRvQXR0YWNoKSA6IGZhbHNlLFxyXG4gICAgc25vd2x1bWE6IHtcclxuICAgICAgZGlyOiBwaWNrKHNub3dsdW1hLCAnZGlyJywgYmFzZS5zbm93bHVtYS5kaXIpLFxyXG4gICAgICBhdXRvU3RhcnQsXHJcbiAgICAgIHdlYnVpUG9ydDogcGlja1BvcnQoc25vd2x1bWEsICd3ZWJ1aVBvcnQnLCBiYXNlLnNub3dsdW1hLndlYnVpUG9ydCksXHJcbiAgICAgIHdlYnVpUGFzc3dvcmQ6IHBpY2soc25vd2x1bWEsICd3ZWJ1aVBhc3N3b3JkJywgYmFzZS5zbm93bHVtYS53ZWJ1aVBhc3N3b3JkKSxcclxuICAgICAgcGFzc3dvcmRBdXRvOiBwaWNrQm9vbGVhbihzbm93bHVtYSwgJ3Bhc3N3b3JkQXV0bycsIGJhc2Uuc25vd2x1bWEucGFzc3dvcmRBdXRvKSxcclxuICAgIH0sXHJcbiAgfVxyXG59XHJcblxyXG4vKipcclxuICogXHU4QkZCXHU5MTREXHU3RjZFXHVGRjFBXHU2NTg3XHU0RUY2XHU0RTBEXHU1QjU4XHU1NzI4XHU2MjE2XHU1QjU3XHU2QkI1XHU1NzRGXHU0RTg2XHU5MEZEXHU5MDAwXHU1NkRFXHU5RUQ4XHU4QkE0XHU1MDNDXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NUI4Q1x1NjU3NFx1OTE0RFx1N0Y2RVx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIGxvYWRDb25maWcoKTogTHVtYUNvbmZpZyB7XHJcbiAgcmV0dXJuIG5vcm1hbGl6ZUNvbmZpZyhyZWFkSnNvbjx1bmtub3duPihjb25maWdGaWxlKCksIERFRkFVTFRfQ09ORklHKSlcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NTE5OVx1OTE0RFx1N0Y2RVx1RkYxQVx1NTE0OFx1NjUzNlx1N0E4NFx1NTE4RFx1ODQzRFx1NzZEOFx1RkYwQ1x1NEZERFx1OEJDMVx1NzhDMVx1NzZEOFx1NEUwQVx1NkMzOFx1OEZEQ1x1NjYyRlx1NUI4Q1x1NjU3NFx1N0VEM1x1Njc4NFx1MzAwMlxyXG4gKiBAcGFyYW0gbmV4dCBcdTVGODVcdTRGRERcdTVCNThcdTc2ODRcdTkxNERcdTdGNkVcdUZGMDhcdTUzRUZcdTRFRTVcdTY2MkZcdTRFRkJcdTYxMEZcdTdFRDNcdTY3ODRcdUZGMDlcdTMwMDJcclxuICogQHJldHVybnMgXHU1QjlFXHU5NjQ1XHU1MTk5XHU4RkRCXHU1M0JCXHU3Njg0XHU5MTREXHU3RjZFXHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gc2F2ZUNvbmZpZyhuZXh0OiB1bmtub3duKTogTHVtYUNvbmZpZyB7XHJcbiAgY29uc3QgY29uZmlnID0gbm9ybWFsaXplQ29uZmlnKG5leHQpXHJcbiAgd3JpdGVKc29uKGNvbmZpZ0ZpbGUoKSwgY29uZmlnKVxyXG4gIHJldHVybiBjb25maWdcclxufVxyXG4iLCAiLy8gTHVtYSBcdTAwQjcgT25lQm90IHYxMSBIVFRQIFx1NTJBOFx1NEY1Q1x1RkYxQVx1NzZGNFx1OEZERSBTbm93THVtYSBcdTc2ODQgSFRUUCBcdTYzQTVcdTUzRTNcdTUzRDFcdTZEODhcdTYwNkZcdTMwMDJcclxuLy9cclxuLy8gXHU4RkQ5XHU5MUNDXHU0RTBEXHU1RUZBIFdlYlNvY2tldCBcdThGREVcdTYzQTVcdUZGMDhcdTRFOEJcdTRFRjZcdThCQTJcdTk2MDVcdThGRDhcdTZDQTFcdTkxQ0RcdTUxOTlcdUZGMDlcdUZGMENcdTUzRUFcdTUwNUFcdTMwMENcdThDMDNcdTRFMDBcdTZCMjFcdTUyQThcdTRGNUNcdTMwMDFcdTc3MEJcdThGRDRcdTU2REVcdTUwM0NcdTMwMERcdThGRDlcdTRFMDBcdTRFRjZcdTRFOEJcdTMwMDJcclxuLy8gXHU1NzMwXHU1NzQwXHU0RTBFIHRva2VuIFx1Njc2NVx1ODFFQSBTbm93THVtYSBcdTc2ODRcdTkxNERcdTdGNkVcdUZGMDhcdTg5QzEgc25vd2x1bWEvZGV0ZWN0LnRzIFx1NzY4NCByZWFkT25lQm90RW5kcG9pbnRcdUZGMDlcdTMwMDJcclxuXHJcbmltcG9ydCB0eXBlIHsgT25lQm90RW5kcG9pbnQgfSBmcm9tICcuL3R5cGVzLmpzJ1xyXG5cclxuLyoqXHJcbiAqIFx1OEMwM1x1NEUwMFx1NkIyMSBPbmVCb3QgSFRUUCBcdTUyQThcdTRGNUNcdTMwMDJcclxuICogQHBhcmFtIGVuZHBvaW50IFx1N0Y1MVx1NTE3M1x1NTczMFx1NTc0MFx1RkYwOFx1NUZDNVx1OTg3Qlx1NjcwOSBodHRwVXJsXHVGRjA5XHUzMDAyXHJcbiAqIEBwYXJhbSBhY3Rpb24gXHU1MkE4XHU0RjVDXHU1NDBEXHVGRjBDXHU0RjhCXHU1OTgyIHNlbmRfcHJpdmF0ZV9tc2dcdTMwMDJcclxuICogQHBhcmFtIHBheWxvYWQgXHU1MkE4XHU0RjVDXHU1M0MyXHU2NTcwXHUzMDAyXHJcbiAqIEBwYXJhbSB0aW1lb3V0TXMgXHU4RDg1XHU2NUY2XHVGRjA4XHU2QkVCXHU3OUQyXHVGRjA5XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1N0Y1MVx1NTE3M1x1OEZENFx1NTZERVx1NzY4NCBKU09OXHVGRjFCXHU4RkRFXHU0RTBEXHU0RTBBIC8gXHU0RTBEXHU2NjJGIEpTT04gXHU2NUY2XHU2MjlCXHU5NTE5XHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgYXN5bmMgZnVuY3Rpb24gY2FsbEFjdGlvbihcclxuICBlbmRwb2ludDogT25lQm90RW5kcG9pbnQsXHJcbiAgYWN0aW9uOiBzdHJpbmcsXHJcbiAgcGF5bG9hZDogUmVjb3JkPHN0cmluZywgdW5rbm93bj4sXHJcbiAgdGltZW91dE1zOiBudW1iZXIsXHJcbik6IFByb21pc2U8UmVjb3JkPHN0cmluZywgdW5rbm93bj4+IHtcclxuICBjb25zdCBoZWFkZXJzOiBSZWNvcmQ8c3RyaW5nLCBzdHJpbmc+ID0geyAnY29udGVudC10eXBlJzogJ2FwcGxpY2F0aW9uL2pzb24nIH1cclxuICBpZiAoZW5kcG9pbnQuaHR0cFRva2VuKSBoZWFkZXJzLmF1dGhvcml6YXRpb24gPSBgQmVhcmVyICR7ZW5kcG9pbnQuaHR0cFRva2VufWBcclxuICBjb25zdCByZXNwb25zZSA9IGF3YWl0IGZldGNoKGAke2VuZHBvaW50Lmh0dHBVcmwucmVwbGFjZSgvXFwvKyQvLCAnJyl9LyR7YWN0aW9ufWAsIHtcclxuICAgIG1ldGhvZDogJ1BPU1QnLFxyXG4gICAgaGVhZGVycyxcclxuICAgIGJvZHk6IEpTT04uc3RyaW5naWZ5KHBheWxvYWQpLFxyXG4gICAgc2lnbmFsOiBBYm9ydFNpZ25hbC50aW1lb3V0KHRpbWVvdXRNcyksXHJcbiAgfSlcclxuICBjb25zdCB0ZXh0ID0gYXdhaXQgcmVzcG9uc2UudGV4dCgpXHJcbiAgdHJ5IHtcclxuICAgIGNvbnN0IGpzb24gPSBKU09OLnBhcnNlKHRleHQpIGFzIHVua25vd25cclxuICAgIHJldHVybiBqc29uICYmIHR5cGVvZiBqc29uID09PSAnb2JqZWN0JyA/IChqc29uIGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+KSA6IHt9XHJcbiAgfSBjYXRjaCB7XHJcbiAgICB0aHJvdyBuZXcgRXJyb3IoYEhUVFAgJHtyZXNwb25zZS5zdGF0dXN9XHVGRjFBXHU3RjUxXHU1MTczXHU4RkQ0XHU1NkRFXHU3Njg0XHU0RTBEXHU2NjJGIEpTT05gKVxyXG4gIH1cclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NTNENlx1N0Y1MVx1NTE3M1x1NTRDRFx1NUU5NFx1OTFDQ1x1NzY4NFx1NEUwMFx1NTNFNVx1OEJERFx1RkYwOFx1NTkzMVx1OEQyNVx1NjVGNlx1N0VEOVx1NEUzQlx1NEVCQVx1NzcwQlx1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0ganNvbiBcdTdGNTFcdTUxNzNcdTU0Q0RcdTVFOTRcdTMwMDJcclxuICogQHJldHVybnMgXHU4QkY0XHU2NjBFXHU2NTg3XHU1QjU3XHVGRjFCXHU3RjUxXHU1MTczXHU2Q0ExXHU3RUQ5XHU1QzMxXHU3NTI4XHU5MDFBXHU3NTI4XHU2M0FBXHU4RjlFXHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gZmFpbFRleHQoanNvbjogUmVjb3JkPHN0cmluZywgdW5rbm93bj4pOiBzdHJpbmcge1xyXG4gIGNvbnN0IG1lc3NhZ2UgPSB0eXBlb2YganNvbi5tZXNzYWdlID09PSAnc3RyaW5nJyA/IGpzb24ubWVzc2FnZSA6ICcnXHJcbiAgY29uc3Qgd29yZGluZyA9IHR5cGVvZiBqc29uLndvcmRpbmcgPT09ICdzdHJpbmcnID8ganNvbi53b3JkaW5nIDogJydcclxuICByZXR1cm4gbWVzc2FnZSB8fCB3b3JkaW5nIHx8ICdcdTdGNTFcdTUxNzNcdTZDQTFcdTY3MDlcdThCRjRcdTY2MEVcdTUzOUZcdTU2RTAnXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTYyOEFcdTUzOUZcdTU5Q0JcdTk1MTlcdThCRUZcdTYyRkNcdTYyMTBcdTRFMDBcdTg4NENcdTUzRUZcdThCRkJcdTY1ODdcdTY3MkNcdUZGMUFcdTVFMjZcdTk1MTlcdThCRUZcdTdDN0JcdTU3OEJcdTMwMDFcdTZEODhcdTYwNkZcdTU0OEMgY2F1c2VcdUZGMDhmZXRjaCBcdTc2ODRcdTc3MUZcdTVCOUVcdTUzOUZcdTU2RTBcdTg1Q0ZcdTU3MjggY2F1c2UgXHU5MUNDXHVGRjA5XHUzMDAyXHJcbiAqIEBwYXJhbSBlcnJvciBjYXRjaCBcdTUyMzBcdTc2ODRcdTRFRkJcdTYxMEZcdTUwM0NcdTMwMDJcclxuICogQHJldHVybnMgXHU0RTAwXHU4ODRDXHU4QkY0XHU2NjBFXHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gZXJyb3JEZXRhaWwoZXJyb3I6IHVua25vd24pOiBzdHJpbmcge1xyXG4gIGlmICghKGVycm9yIGluc3RhbmNlb2YgRXJyb3IpKSByZXR1cm4gU3RyaW5nKGVycm9yKVxyXG4gIGNvbnN0IGNhdXNlID0gKGVycm9yIGFzIHsgY2F1c2U/OiB1bmtub3duIH0pLmNhdXNlXHJcbiAgY29uc3QgY2F1c2VUZXh0ID0gY2F1c2UgaW5zdGFuY2VvZiBFcnJvciA/IGNhdXNlLm1lc3NhZ2UgOiBjYXVzZSA/IFN0cmluZyhjYXVzZSkgOiAnJ1xyXG4gIHJldHVybiBjYXVzZVRleHQgPyBgJHtlcnJvci5uYW1lfTogJHtlcnJvci5tZXNzYWdlfVx1RkYwOFx1NTM5Rlx1NTZFMFx1RkYxQSR7Y2F1c2VUZXh0fVx1RkYwOWAgOiBgJHtlcnJvci5uYW1lfTogJHtlcnJvci5tZXNzYWdlfWBcclxufVxyXG4iLCAiLy8gTHVtYSBcdTAwQjcgU25vd0x1bWEgXHU2OEMwXHU2RDRCXHVGRjFBXHU0RTNCXHU0RUJBXHU4MUVBXHU1REYxXHU4OUUzXHU1MzhCXHU1OTdEXHU3Njg0XHU5MEEzXHU0RUZEXHU1NzI4XHU0RTBEXHU1NzI4XHUzMDAxXHU1QjgzXHU3Njg0IE9uZUJvdCBcdTdBRUZcdTUzRTNcdTU0OEMgdG9rZW4gXHU2NjJGXHU1OTFBXHU1QzExXHUzMDAxXHU3RjUxXHU1MTczXHU2RDNCXHU2Q0ExXHU2RDNCXHUzMDAyXHJcbi8vXHJcbi8vIFx1NTNFQVx1MzAwQ1x1NzcwQlx1MzAwRFx1NEUwRFx1MzAwQ1x1N0JBMVx1MzAwRFx1RkYxQVx1NEUwRFx1NEUwQlx1OEY3RFx1MzAwMVx1NEUwRFx1ODlFM1x1NTM4Qlx1MzAwMVx1NEUwRFx1NTQyRlx1NTJBOFx1MzAwMVx1NEUwRFx1NjZGRlx1NEUzQlx1NEVCQVx1NTQwQ1x1NjEwRlx1NTM0Rlx1OEJBRVx1RkYwOEVVTEEgNS40IFx1NzY4NFx1OEZCOVx1NzU0Q1x1RkYwOVx1MzAwMlxyXG4vLyBcdTU0MkZcdTUwNUNcdTMwMDFcdTZDRThcdTUxNjVcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTY1M0VcdTU3MjggbWFuYWdlci50c1x1RkYwOFx1NEUwQlx1NEUwMFx1OTYzNlx1NkJCNVx1RkYwOVx1RkYwQ1x1OEZEOVx1OTFDQ1x1NTNFQVx1NjNEMFx1NEY5Qlx1NjcwMFx1NUMwRlx1OEZERVx1NjNBNVx1OTVFRFx1NzNBRlx1ODk4MVx1NzUyOFx1NzY4NFx1OEJGQlx1ODBGRFx1NTI5Qlx1MzAwMlxyXG5cclxuaW1wb3J0IG5ldCBmcm9tICdub2RlOm5ldCdcclxuaW1wb3J0IHsgZXhpc3RzU3luYywgcmVhZEZpbGVTeW5jIH0gZnJvbSAnbm9kZTpmcydcclxuaW1wb3J0IHsgam9pbiB9IGZyb20gJ25vZGU6cGF0aCdcclxuXHJcbmltcG9ydCB7IHJlZ2lzdGVyU2VjcmV0IH0gZnJvbSAnLi4vLi4vY29yZS9yZWRhY3QuanMnXHJcbmltcG9ydCB0eXBlIHsgT25lQm90RW5kcG9pbnQgfSBmcm9tICcuLi90eXBlcy5qcydcclxuXHJcbi8qKiBTbm93THVtYSBcdTc2ODRcdTRFMEJcdThGN0RcdTU3MzBcdTU3NDBcdUZGMUFcdTk3NjJcdTY3N0ZcdTRFMEFcdTdFRDlcdTRFM0JcdTRFQkFcdTYzMDdcdThERUZcdTc1MjhcdTMwMDIgKi9cclxuZXhwb3J0IGNvbnN0IERPV05MT0FEX1BBR0UgPSAnaHR0cHM6Ly9naXRodWIuY29tL1Nub3dMdW1hL1Nub3dMdW1hL3JlbGVhc2VzL2xhdGVzdCdcclxuXHJcbi8qKiBcdTVCODlcdTg4QzVcdTY4QzBcdTZENEJcdTdFRDNcdTY3OUNcdUZGMUFcdTVCNTdcdTZCQjVcdTYwNTJcdTVCOUFcdTVCNThcdTU3MjhcdUZGMENcdTg4QzVcdTZDQTFcdTg4QzVcdTc3MEIgaW5zdGFsbGVkXHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgSW5zdGFsbEluZm8ge1xyXG4gIC8qKiBcdTc2RUVcdTVGNTVcdTkxQ0NcdTY3MDlcdTZDQTFcdTY3MDkgaW5kZXgubWpzXHUzMDAyICovXHJcbiAgaW5zdGFsbGVkOiBib29sZWFuXHJcbiAgLyoqIFx1NkNBMVx1ODhDNSAvIFx1ODhDNVx1NUY5N1x1NEUwRFx1NUJGOVx1NzY4NFx1NTM5Rlx1NTZFMFx1RkYxQlx1ODhDNVx1NTk3RFx1NEU4Nlx1NjYyRlx1N0E3QVx1NEUzMlx1MzAwMiAqL1xyXG4gIHJlYXNvbjogc3RyaW5nXHJcbiAgLyoqIFx1ODlDNFx1ODMwM1x1NTMxNlx1NTQwRVx1NzY4NFx1NzZFRVx1NUY1NVx1OERFRlx1NUY4NFx1MzAwMiAqL1xyXG4gIGRpcjogc3RyaW5nXHJcbiAgLyoqIFx1NTE2NVx1NTNFM1x1NjU4N1x1NEVGNlx1N0VERFx1NUJGOVx1OERFRlx1NUY4NFx1MzAwMiAqL1xyXG4gIGVudHJ5OiBzdHJpbmdcclxuICAvKiogXHU4MUVBXHU1RTI2XHU3Njg0IG5vZGUuZXhlXHVGRjFCXHU3QTdBID0gXHU3NTI4XHU1QkJGXHU0RTNCXHU4RkRCXHU3QTBCXHU3Njg0IE5vZGUgXHU1NDJGXHU1MkE4XHUzMDAyICovXHJcbiAgbm9kZUV4ZTogc3RyaW5nXHJcbiAgLyoqIFx1NzI0OFx1NjcyQ1x1NTNGN1x1RkYwQ1x1OEJGQlx1NEUwRFx1NTIzMFx1NUMzMVx1NjYyRiAnPydcdTMwMDIgKi9cclxuICB2ZXJzaW9uOiBzdHJpbmdcclxufVxyXG5cclxuLyoqIFx1NEVDRSBTbm93THVtYSBcdTkxNERcdTdGNkVcdTkxQ0NcdThCRkJcdTUxRkFcdTY3NjVcdTc2ODRcdTdGNTFcdTUxNzNcdTU3MzBcdTU3NDBcdUZGMDhcdTVFMjYgZm91bmQgXHU4ODY4XHU3OTNBXHU4MUYzXHU1QzExXHU4QkZCXHU1MjMwXHU0RTAwXHU0RTJBXHVGRjA5XHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgRGV0ZWN0ZWRFbmRwb2ludCBleHRlbmRzIE9uZUJvdEVuZHBvaW50IHtcclxuICBmb3VuZDogYm9vbGVhblxyXG59XHJcblxyXG4vKipcclxuICogXHU4QkZCIEpTT04gXHU2NTg3XHU0RUY2XHVGRjBDXHU1NzRGXHU2Mzg5XHU1QzMxXHU4RkQ0XHU1NkRFIG51bGxcdUZGMDhTbm93THVtYSBcdTc2ODRcdTkxNERcdTdGNkVcdTUzRUZcdTgwRkRcdTg4QUJcdTRFQkFcdTYyNEJcdTY1MzlcdThGQzdcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIGZpbGUgXHU2NTg3XHU0RUY2XHU4REVGXHU1Rjg0XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1ODlFM1x1Njc5MFx1N0VEM1x1Njc5Q1x1NjIxNiBudWxsXHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiByZWFkSnNvblNhZmUoZmlsZTogc3RyaW5nKTogdW5rbm93biB7XHJcbiAgdHJ5IHtcclxuICAgIGxldCB0ZXh0ID0gcmVhZEZpbGVTeW5jKGZpbGUsICd1dGY4JylcclxuICAgIGlmICh0ZXh0LmNoYXJDb2RlQXQoMCkgPT09IDB4ZmVmZikgdGV4dCA9IHRleHQuc2xpY2UoMSlcclxuICAgIHJldHVybiBKU09OLnBhcnNlKHRleHQpXHJcbiAgfSBjYXRjaCB7XHJcbiAgICByZXR1cm4gbnVsbFxyXG4gIH1cclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NTNENlx1NUJGOVx1OEM2MVx1NEUwQVx1NzY4NFx1NjdEMFx1NEUyQVx1NUI1MFx1NUJGOVx1OEM2MVx1RkYwOFx1NEUwRFx1NjYyRlx1NUJGOVx1OEM2MVx1NUMzMVx1N0VEOVx1N0E3QVx1NUJGOVx1OEM2MVx1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gdmFsdWUgXHU2NzJBXHU3N0U1XHU1MDNDXHUzMDAyXHJcbiAqIEBwYXJhbSBrZXkgXHU5NTJFXHU1NDBEXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NUI1MFx1NUJGOVx1OEM2MVx1RkYwQ1x1NEZERFx1OEJDMVx1NTNFRlx1NUI4OVx1NTE2OFx1OEJGQlx1NUM1RVx1NjAyN1x1MzAwMlxyXG4gKi9cclxuZnVuY3Rpb24gb2JqZWN0QXQodmFsdWU6IHVua25vd24sIGtleTogc3RyaW5nKTogUmVjb3JkPHN0cmluZywgdW5rbm93bj4ge1xyXG4gIGlmICghdmFsdWUgfHwgdHlwZW9mIHZhbHVlICE9PSAnb2JqZWN0JykgcmV0dXJuIHt9XHJcbiAgY29uc3QgY2hpbGQgPSAodmFsdWUgYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj4pW2tleV1cclxuICByZXR1cm4gY2hpbGQgJiYgdHlwZW9mIGNoaWxkID09PSAnb2JqZWN0JyA/IChjaGlsZCBhcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPikgOiB7fVxyXG59XHJcblxyXG4vKipcclxuICogXHU1M0Q2XHU1QkY5XHU4QzYxXHU0RTBBXHU3Njg0XHU1QjU3XHU3QjI2XHU0RTMyXHU1QjU3XHU2QkI1XHUzMDAyXHJcbiAqIEBwYXJhbSB2YWx1ZSBcdTY3MkFcdTc3RTVcdTUwM0NcdTMwMDJcclxuICogQHBhcmFtIGtleSBcdTk1MkVcdTU0MERcdTMwMDJcclxuICogQHJldHVybnMgXHU1QjU3XHU3QjI2XHU0RTMyXHVGRjFCXHU0RTBEXHU2NjJGXHU1QjU3XHU3QjI2XHU0RTMyXHU2NUY2XHU3RUQ5XHU3QTdBXHU0RTMyXHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiBzdHJpbmdBdCh2YWx1ZTogdW5rbm93biwga2V5OiBzdHJpbmcpOiBzdHJpbmcge1xyXG4gIGlmICghdmFsdWUgfHwgdHlwZW9mIHZhbHVlICE9PSAnb2JqZWN0JykgcmV0dXJuICcnXHJcbiAgY29uc3QgY2hpbGQgPSAodmFsdWUgYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj4pW2tleV1cclxuICByZXR1cm4gdHlwZW9mIGNoaWxkID09PSAnc3RyaW5nJyA/IGNoaWxkIDogJydcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NTNENlx1NjU3MFx1N0VDNFx1OTFDQ1x1N0IyQ1x1NEUwMFx1NEUyQVx1MzAwQ2VuYWJsZSBcdTRFMERcdTRFM0EgZmFsc2VcdTMwMERcdTc2ODRcdTUxNDNcdTdEMjBcdUZGMUJcdTkwRkRcdTZDQTFcdTY3MDlcdTVDMzFcdTkwMDBcdTU2REVcdTdCMkNcdTRFMDBcdTRFMkFcdTUxNDNcdTdEMjBcdTMwMDJcclxuICogQHBhcmFtIGxpc3QgXHU2NzJBXHU3N0U1XHU1MDNDXHVGRjA4XHU2NzFGXHU2NzFCXHU2NjJGXHU2NTcwXHU3RUM0XHVGRjA5XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NjI3RVx1NTIzMFx1NzY4NFx1NTE0M1x1N0QyMFx1RkYxQlx1NkNBMVx1NjcwOVx1NTIxOSBudWxsXHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiBwaWNrU2VydmVyKGxpc3Q6IHVua25vd24pOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiB8IG51bGwge1xyXG4gIGlmICghQXJyYXkuaXNBcnJheShsaXN0KSkgcmV0dXJuIG51bGxcclxuICBjb25zdCBpdGVtcyA9IGxpc3QuZmlsdGVyKChpdGVtKTogaXRlbSBpcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiA9PiBCb29sZWFuKGl0ZW0pICYmIHR5cGVvZiBpdGVtID09PSAnb2JqZWN0JylcclxuICByZXR1cm4gaXRlbXMuZmluZCgoaXRlbSkgPT4gaXRlbS5lbmFibGUgIT09IGZhbHNlKSA/PyBpdGVtc1swXSA/PyBudWxsXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTY4QzBcdTZENEIgU25vd0x1bWEgXHU2NjJGXHU1NDI2XHU4OEM1XHU1OTdEXHUzMDAyXHJcbiAqIEBwYXJhbSBkaXIgXHU0RTNCXHU0RUJBXHU1ODZCXHU3Njg0XHU3NkVFXHU1RjU1XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NjhDMFx1NkQ0Qlx1N0VEM1x1Njc5Q1x1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIGRldGVjdEluc3RhbGwoZGlyOiBzdHJpbmcpOiBJbnN0YWxsSW5mbyB7XHJcbiAgY29uc3QgdGFyZ2V0ID0gU3RyaW5nKGRpciB8fCAnJykudHJpbSgpXHJcbiAgaWYgKCF0YXJnZXQpIHJldHVybiB7IGluc3RhbGxlZDogZmFsc2UsIHJlYXNvbjogJ1x1OEZEOFx1NkNBMVx1NTg2QiBTbm93THVtYSBcdTc2RUVcdTVGNTUnLCBkaXI6ICcnLCBlbnRyeTogJycsIG5vZGVFeGU6ICcnLCB2ZXJzaW9uOiAnJyB9XHJcbiAgaWYgKC9bXlxceDAwLVxceDdmXS8udGVzdCh0YXJnZXQpKSB7XHJcbiAgICByZXR1cm4ge1xyXG4gICAgICBpbnN0YWxsZWQ6IGZhbHNlLFxyXG4gICAgICByZWFzb246ICdcdTc2RUVcdTVGNTVcdTkxQ0NcdTY3MDlcdTRFMkRcdTY1ODdcdUZGMENcdThCRjdcdTYzNjJcdTYyMTBcdTdFQUZcdTgyRjFcdTY1ODdcdThERUZcdTVGODRcdUZGMDhcdTRGOEJcdTU5ODIgRDpcXFxcU25vd0x1bWFcdUZGMDknLFxyXG4gICAgICBkaXI6IHRhcmdldCxcclxuICAgICAgZW50cnk6ICcnLFxyXG4gICAgICBub2RlRXhlOiAnJyxcclxuICAgICAgdmVyc2lvbjogJycsXHJcbiAgICB9XHJcbiAgfVxyXG4gIGNvbnN0IGVudHJ5ID0gam9pbih0YXJnZXQsICdpbmRleC5tanMnKVxyXG4gIGlmICghZXhpc3RzU3luYyhlbnRyeSkpIHtcclxuICAgIHJldHVybiB7XHJcbiAgICAgIGluc3RhbGxlZDogZmFsc2UsXHJcbiAgICAgIHJlYXNvbjogYFx1NTcyOCAke3RhcmdldH0gXHU5MUNDXHU2Q0ExXHU2MjdFXHU1MjMwIGluZGV4Lm1qc1x1RkYwQ1x1OEJGN1x1Nzg2RVx1OEJBNCBTbm93THVtYSBcdTc2RUVcdTVGNTVcdTRGNERcdTdGNkVgLFxyXG4gICAgICBkaXI6IHRhcmdldCxcclxuICAgICAgZW50cnk6ICcnLFxyXG4gICAgICBub2RlRXhlOiAnJyxcclxuICAgICAgdmVyc2lvbjogJycsXHJcbiAgICB9XHJcbiAgfVxyXG4gIGNvbnN0IG5vZGVFeGUgPSBqb2luKHRhcmdldCwgJ25vZGUuZXhlJylcclxuICBjb25zdCByZWxlYXNlID0gcmVhZEpzb25TYWZlKGpvaW4odGFyZ2V0LCAncmVsZWFzZS5qc29uJykpXHJcbiAgY29uc3QgcGtnID0gcmVhZEpzb25TYWZlKGpvaW4odGFyZ2V0LCAncGFja2FnZS5qc29uJykpXHJcbiAgY29uc3QgdmVyc2lvbiA9IHN0cmluZ0F0KHJlbGVhc2UsICd2ZXJzaW9uJykgfHwgc3RyaW5nQXQocGtnLCAndmVyc2lvbicpIHx8ICc/J1xyXG4gIHJldHVybiB7IGluc3RhbGxlZDogdHJ1ZSwgcmVhc29uOiAnJywgZGlyOiB0YXJnZXQsIGVudHJ5LCBub2RlRXhlOiBleGlzdHNTeW5jKG5vZGVFeGUpID8gbm9kZUV4ZSA6ICcnLCB2ZXJzaW9uIH1cclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NEVDRSBTbm93THVtYSBcdTc2ODRcdTkxNERcdTdGNkVcdTkxQ0NcdThCRkJcdTUxRkFcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTc2ODQgT25lQm90IEhUVFAgLyBXUyBcdTU3MzBcdTU3NDBcdTRFMEUgdG9rZW5cdTMwMDJcclxuICogXHU1MzU1XHU1M0Y3XHU4OTg2XHU3NkQ2XHU2NTg3XHU0RUY2IG9uZWJvdF88dWluPi5qc29uIFx1OTFDQyBtb2RlPXNuYXBzaG90IFx1NjVGNlx1ODg2OFx1NzkzQVx1MzAwQ1x1NjU3NFx1NEVGRFx1NUZFQlx1NzE2N1x1MzAwRFx1RkYwQ1x1NEUwRFx1NTE4RFx1NTQ4Q1x1NTE2OFx1NUM0MFx1NTNFMFx1NTJBMFx1MzAwMlxyXG4gKiBAcGFyYW0gZGlyIFNub3dMdW1hIFx1NzZFRVx1NUY1NVx1MzAwMlxyXG4gKiBAcGFyYW0gdWluIFx1NjczQVx1NTY2OFx1NEVCQSBRUSBcdTUzRjdcdTMwMDJcclxuICogQHJldHVybnMgXHU1NzMwXHU1NzQwXHVGRjFCXHU0RTAwXHU0RTJBXHU5MEZEXHU2Q0ExXHU4QkZCXHU1MjMwXHU2NUY2IGZvdW5kPWZhbHNlXHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gcmVhZE9uZUJvdEVuZHBvaW50KGRpcjogc3RyaW5nLCB1aW46IHN0cmluZyk6IERldGVjdGVkRW5kcG9pbnQge1xyXG4gIGNvbnN0IGNmZ0RpciA9IGpvaW4oU3RyaW5nKGRpciB8fCAnJykudHJpbSgpLCAnY29uZmlnJylcclxuICBjb25zdCBnbG9iYWwgPSByZWFkSnNvblNhZmUoam9pbihjZmdEaXIsICdvbmVib3QuanNvbicpKVxyXG4gIGNvbnN0IHBlciA9IHJlYWRKc29uU2FmZShqb2luKGNmZ0RpciwgYG9uZWJvdF8ke1N0cmluZyh1aW4gfHwgJycpLnRyaW0oKX0uanNvbmApKVxyXG4gIGNvbnN0IHNuYXBzaG90ID0gc3RyaW5nQXQocGVyLCAnbW9kZScpID09PSAnc25hcHNob3QnXHJcbiAgY29uc3Qgc291cmNlcyA9IHNuYXBzaG90ID8gW3Blcl0gOiBbZ2xvYmFsLCBwZXJdLmZpbHRlcigoaXRlbSkgPT4gaXRlbSAhPT0gbnVsbClcclxuICBsZXQgaHR0cDogUmVjb3JkPHN0cmluZywgdW5rbm93bj4gfCBudWxsID0gbnVsbFxyXG4gIGxldCB3czogUmVjb3JkPHN0cmluZywgdW5rbm93bj4gfCBudWxsID0gbnVsbFxyXG4gIGZvciAoY29uc3Qgc291cmNlIG9mIHNvdXJjZXMpIHtcclxuICAgIGNvbnN0IG5ldHdvcmtzID0gb2JqZWN0QXQoc291cmNlLCAnbmV0d29ya3MnKVxyXG4gICAgY29uc3QgZm91bmRIdHRwID0gcGlja1NlcnZlcihuZXR3b3Jrcy5odHRwU2VydmVycylcclxuICAgIGNvbnN0IGZvdW5kV3MgPSBwaWNrU2VydmVyKG5ldHdvcmtzLndzU2VydmVycylcclxuICAgIGlmIChmb3VuZEh0dHApIGh0dHAgPSBmb3VuZEh0dHBcclxuICAgIGlmIChmb3VuZFdzKSB3cyA9IGZvdW5kV3NcclxuICB9XHJcbiAgY29uc3QgaHR0cFNlcnZlcjogUmVjb3JkPHN0cmluZywgdW5rbm93bj4gfCBudWxsID0gaHR0cFxyXG4gIGNvbnN0IHdzU2VydmVyOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiB8IG51bGwgPSB3c1xyXG5cclxuICAvKipcclxuICAgKiBcdTc2RDFcdTU0MkNcdTU3MjggMC4wLjAuMCAvIDo6IFx1NjVGNlx1NjM2Mlx1NjIxMFx1NjcyQ1x1NjczQVx1NTZERVx1NzNBRlx1NTczMFx1NTc0MFx1MzAwMlxyXG4gICAqIEBwYXJhbSBzZXJ2ZXIgXHU5MTREXHU3RjZFXHU5MUNDXHU3Njg0XHU2NzBEXHU1MkExXHU5ODc5XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU1M0VGXHU3NTI4XHU0RThFXHU4RkRFXHU2M0E1XHU3Njg0IGhvc3RcdTMwMDJcclxuICAgKi9cclxuICBjb25zdCBob3N0T2YgPSAoc2VydmVyOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiB8IG51bGwpOiBzdHJpbmcgPT4ge1xyXG4gICAgY29uc3QgaG9zdCA9IHN0cmluZ0F0KHNlcnZlciwgJ2hvc3QnKVxyXG4gICAgcmV0dXJuICFob3N0IHx8IGhvc3QgPT09ICcwLjAuMC4wJyB8fCBob3N0ID09PSAnOjonID8gJzEyNy4wLjAuMScgOiBob3N0XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTUzRDZcdTY3MERcdTUyQTFcdTk4NzlcdTkxQ0NcdTc2ODRcdTdBRUZcdTUzRTNcdUZGMDhcdTUzRUZcdTgwRkRcdTY2MkZcdTY1NzBcdTVCNTdcdTYyMTZcdTVCNTdcdTdCMjZcdTRFMzJcdUZGMDlcdTMwMDJcclxuICAgKiBAcGFyYW0gc2VydmVyIFx1OTE0RFx1N0Y2RVx1OTFDQ1x1NzY4NFx1NjcwRFx1NTJBMVx1OTg3OVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1N0FFRlx1NTNFM1x1NUI1N1x1N0IyNlx1NEUzMlx1RkYxQlx1OEJGQlx1NEUwRFx1NTIzMFx1N0VEOVx1N0E3QVx1NEUzMlx1MzAwMlxyXG4gICAqL1xyXG4gIGNvbnN0IHBvcnRPZiA9IChzZXJ2ZXI6IFJlY29yZDxzdHJpbmcsIHVua25vd24+IHwgbnVsbCk6IHN0cmluZyA9PiB7XHJcbiAgICBpZiAoIXNlcnZlcikgcmV0dXJuICcnXHJcbiAgICBjb25zdCBwb3J0ID0gc2VydmVyLnBvcnRcclxuICAgIHJldHVybiB0eXBlb2YgcG9ydCA9PT0gJ251bWJlcicgPyBTdHJpbmcocG9ydCkgOiB0eXBlb2YgcG9ydCA9PT0gJ3N0cmluZycgPyBwb3J0IDogJydcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NTNENlx1NjcwRFx1NTJBMVx1OTg3OVx1OTFDQ1x1NzY4NCBwYXRoXHVGRjA4Jy8nIFx1N0I0OVx1NEU4RVx1NkNBMVx1NjcwOVx1RkYwOVx1MzAwMlxyXG4gICAqIEBwYXJhbSBzZXJ2ZXIgXHU5MTREXHU3RjZFXHU5MUNDXHU3Njg0XHU2NzBEXHU1MkExXHU5ODc5XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU0RUU1IC8gXHU1RjAwXHU1OTM0XHU3Njg0XHU4REVGXHU1Rjg0XHU2MjE2XHU3QTdBXHU0RTMyXHUzMDAyXHJcbiAgICovXHJcbiAgY29uc3QgcGF0aE9mID0gKHNlcnZlcjogUmVjb3JkPHN0cmluZywgdW5rbm93bj4gfCBudWxsKTogc3RyaW5nID0+IHtcclxuICAgIGNvbnN0IHBhdGggPSBzdHJpbmdBdChzZXJ2ZXIsICdwYXRoJylcclxuICAgIHJldHVybiBwYXRoICYmIHBhdGggIT09ICcvJyA/IChwYXRoLnN0YXJ0c1dpdGgoJy8nKSA/IHBhdGggOiBgLyR7cGF0aH1gKSA6ICcnXHJcbiAgfVxyXG5cclxuICBjb25zdCBodHRwUG9ydCA9IHBvcnRPZihodHRwU2VydmVyKVxyXG4gIGNvbnN0IHdzUG9ydCA9IHBvcnRPZih3c1NlcnZlcilcclxuICBjb25zdCBodHRwVG9rZW4gPSBzdHJpbmdBdChodHRwU2VydmVyLCAnYWNjZXNzVG9rZW4nKVxyXG4gIGNvbnN0IHdzVG9rZW4gPSBzdHJpbmdBdCh3c1NlcnZlciwgJ2FjY2Vzc1Rva2VuJylcclxuICByZWdpc3RlclNlY3JldChodHRwVG9rZW4pXHJcbiAgcmVnaXN0ZXJTZWNyZXQod3NUb2tlbilcclxuICByZXR1cm4ge1xyXG4gICAgaHR0cFVybDogaHR0cFBvcnQgPyBgaHR0cDovLyR7aG9zdE9mKGh0dHBTZXJ2ZXIpfToke2h0dHBQb3J0fSR7cGF0aE9mKGh0dHBTZXJ2ZXIpfWAgOiAnJyxcclxuICAgIHdzVXJsOiB3c1BvcnQgPyBgd3M6Ly8ke2hvc3RPZih3c1NlcnZlcil9OiR7d3NQb3J0fSR7cGF0aE9mKHdzU2VydmVyKX1gIDogJycsXHJcbiAgICBodHRwVG9rZW4sXHJcbiAgICB3c1Rva2VuLFxyXG4gICAgZm91bmQ6IEJvb2xlYW4oaHR0cFBvcnQgfHwgd3NQb3J0KSxcclxuICB9XHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTRFQ0VcdTU3MzBcdTU3NDBcdTkxQ0NcdTYyQzYgaG9zdCAvIHBvcnRcdUZGMDhcdTYzQTJcdTdBRUZcdTUzRTNcdTc1MjhcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIHVybCBodHRwKHMpL3dzKHMpIFx1NTczMFx1NTc0MFx1MzAwMlxyXG4gKiBAcmV0dXJucyBob3N0IFx1NEUwRSBwb3J0XHVGRjFCXHU4OUUzXHU2NzkwXHU0RTBEXHU1MUZBXHU2NzY1XHU3RUQ5IG51bGxcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBlbmRwb2ludEhvc3RQb3J0KHVybDogc3RyaW5nKTogeyBob3N0OiBzdHJpbmc7IHBvcnQ6IG51bWJlciB9IHwgbnVsbCB7XHJcbiAgdHJ5IHtcclxuICAgIGNvbnN0IHBhcnNlZCA9IG5ldyBVUkwoU3RyaW5nKHVybCB8fCAnJykpXHJcbiAgICBjb25zdCBwb3J0ID0gTnVtYmVyKHBhcnNlZC5wb3J0IHx8IChwYXJzZWQucHJvdG9jb2wgPT09ICdodHRwczonIHx8IHBhcnNlZC5wcm90b2NvbCA9PT0gJ3dzczonID8gNDQzIDogODApKVxyXG4gICAgcmV0dXJuIHBhcnNlZC5ob3N0bmFtZSAmJiBwb3J0ID8geyBob3N0OiBwYXJzZWQuaG9zdG5hbWUsIHBvcnQgfSA6IG51bGxcclxuICB9IGNhdGNoIHtcclxuICAgIHJldHVybiBudWxsXHJcbiAgfVxyXG59XHJcblxyXG4vKipcclxuICogXHU4RkQ5XHU0RTJBXHU3QUVGXHU1M0UzXHU3M0IwXHU1NzI4XHU4MEZEXHU0RTBEXHU4MEZEXHU4RkRFXHU0RTBBXHVGRjA4XHU4MEZEXHU4RkRFID0gXHU2NzA5XHU3QTBCXHU1RThGXHU1NzI4XHU3NkQxXHU1NDJDXHVGRjA5XHUzMDAyXHJcbiAqIEBwYXJhbSB0YXJnZXQgaG9zdCBcdTRFMEUgcG9ydFx1MzAwMlxyXG4gKiBAcGFyYW0gb3B0aW9ucy50aW1lb3V0TXMgXHU4RkRFXHU2M0E1XHU4RDg1XHU2NUY2XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NjYyRlx1NTQyNlx1OEZERVx1NUY5N1x1NEUwQVx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIHBvcnRPcGVuKFxyXG4gIHRhcmdldDogeyBob3N0OiBzdHJpbmc7IHBvcnQ6IG51bWJlciB9LFxyXG4gIG9wdGlvbnM6IHsgdGltZW91dE1zPzogbnVtYmVyIH0gPSB7fSxcclxuKTogUHJvbWlzZTxib29sZWFuPiB7XHJcbiAgY29uc3QgdGltZW91dE1zID0gb3B0aW9ucy50aW1lb3V0TXMgPz8gODAwXHJcbiAgcmV0dXJuIG5ldyBQcm9taXNlPGJvb2xlYW4+KChyZXNvbHZlKSA9PiB7XHJcbiAgICBsZXQgc2V0dGxlZCA9IGZhbHNlXHJcbiAgICBjb25zdCBzb2NrZXQgPSBuZXQuY29ubmVjdCh7IGhvc3Q6IHRhcmdldC5ob3N0LCBwb3J0OiB0YXJnZXQucG9ydCB9KVxyXG4gICAgLyoqXHJcbiAgICAgKiBcdTY1MzZcdTVDM0VcdUZGMUFcdTRGRERcdThCQzFcdTUzRUEgcmVzb2x2ZSBcdTRFMDBcdTZCMjFcdUZGMENcdTVFNzZcdTk1MDBcdTZCQzFcdTYzQTJcdTZENEJcdTc1MjhcdTc2ODRcdThGREVcdTYzQTVcdTMwMDJcclxuICAgICAqIEBwYXJhbSB2YWx1ZSBcdTdFRDNcdTY3OUNcdTMwMDJcclxuICAgICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAgICovXHJcbiAgICBjb25zdCBmaW5pc2ggPSAodmFsdWU6IGJvb2xlYW4pOiB2b2lkID0+IHtcclxuICAgICAgaWYgKHNldHRsZWQpIHJldHVyblxyXG4gICAgICBzZXR0bGVkID0gdHJ1ZVxyXG4gICAgICBzb2NrZXQuZGVzdHJveSgpXHJcbiAgICAgIHJlc29sdmUodmFsdWUpXHJcbiAgICB9XHJcbiAgICBzb2NrZXQuc2V0VGltZW91dCh0aW1lb3V0TXMsICgpID0+IGZpbmlzaChmYWxzZSkpXHJcbiAgICBzb2NrZXQub25jZSgnY29ubmVjdCcsICgpID0+IGZpbmlzaCh0cnVlKSlcclxuICAgIHNvY2tldC5vbmNlKCdlcnJvcicsICgpID0+IGZpbmlzaChmYWxzZSkpXHJcbiAgfSlcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1N0Y1MVx1NTE3M1x1NjYyRlx1NEUwRFx1NjYyRlx1NzcxRlx1NzY4NFx1NkQzQlx1Nzc0MFx1RkYwOFx1NEUwRFx1NTNFQVx1NzcwQlx1N0FFRlx1NTNFM1x1RkYwQ1x1ODAwQ1x1NjYyRlx1NzcxRlx1ODBGRFx1NTZERVx1NEUwMFx1NkIyMSBPbmVCb3QgXHU4QkY3XHU2QzQyXHVGRjA5XHUzMDAyXHJcbiAqIFx1NzUyOFx1Njc2NVx1NTIyNFx1NjVBRFx1MzAwQ1x1NURGMlx1N0VDRlx1NjcwOVx1NEUwMFx1NEUyQSBTbm93THVtYSBcdTU3MjhcdThERDFcdUZGMENcdTc2RjRcdTYzQTVcdTU5MERcdTc1MjhcdTMwMERcdTMwMDJcclxuICogQHBhcmFtIGVuZHBvaW50IFx1N0Y1MVx1NTE3M1x1NTczMFx1NTc0MFx1MzAwMlxyXG4gKiBAcGFyYW0gb3B0aW9ucy50aW1lb3V0TXMgXHU4RDg1XHU2NUY2XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NjYyRlx1NTQyNlx1NTNFRlx1NzUyOFx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGFzeW5jIGZ1bmN0aW9uIGdhdGV3YXlIZWFsdGh5KGVuZHBvaW50OiBPbmVCb3RFbmRwb2ludCwgb3B0aW9uczogeyB0aW1lb3V0TXM/OiBudW1iZXIgfSA9IHt9KTogUHJvbWlzZTxib29sZWFuPiB7XHJcbiAgaWYgKCFlbmRwb2ludC5odHRwVXJsKSByZXR1cm4gZmFsc2VcclxuICB0cnkge1xyXG4gICAgY29uc3QgaGVhZGVyczogUmVjb3JkPHN0cmluZywgc3RyaW5nPiA9IHsgJ2NvbnRlbnQtdHlwZSc6ICdhcHBsaWNhdGlvbi9qc29uJyB9XHJcbiAgICBpZiAoZW5kcG9pbnQuaHR0cFRva2VuKSBoZWFkZXJzLmF1dGhvcml6YXRpb24gPSBgQmVhcmVyICR7ZW5kcG9pbnQuaHR0cFRva2VufWBcclxuICAgIGNvbnN0IHJlc3BvbnNlID0gYXdhaXQgZmV0Y2goYCR7ZW5kcG9pbnQuaHR0cFVybC5yZXBsYWNlKC9cXC8rJC8sICcnKX0vZ2V0X2xvZ2luX2luZm9gLCB7XHJcbiAgICAgIG1ldGhvZDogJ1BPU1QnLFxyXG4gICAgICBoZWFkZXJzLFxyXG4gICAgICBib2R5OiAne30nLFxyXG4gICAgICBzaWduYWw6IEFib3J0U2lnbmFsLnRpbWVvdXQob3B0aW9ucy50aW1lb3V0TXMgPz8gMTUwMCksXHJcbiAgICB9KVxyXG4gICAgY29uc3QganNvbiA9IChhd2FpdCByZXNwb25zZS5qc29uKCkuY2F0Y2goKCkgPT4gbnVsbCkpIGFzIHsgc3RhdHVzPzogc3RyaW5nOyByZXRjb2RlPzogbnVtYmVyIH0gfCBudWxsXHJcbiAgICByZXR1cm4gQm9vbGVhbihqc29uICYmIChqc29uLnN0YXR1cyA9PT0gJ29rJyB8fCBqc29uLnJldGNvZGUgPT09IDApKVxyXG4gIH0gY2F0Y2gge1xyXG4gICAgcmV0dXJuIGZhbHNlXHJcbiAgfVxyXG59XHJcbiIsICIvLyBMdW1hIFx1MDBCNyBTbm93THVtYSBcdThGREJcdTdBMEJcdTdCQTFcdTc0MDYgKyBcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTYzQTVcdTUxNjVcdTMwMDJcclxuLy9cclxuLy8gXHUyNkEwIFNub3dMdW1hIFx1NzY4NCBFVUxBIFx1N0IyQyA1LjQgXHU2NzYxXHVGRjFBXHU2MjhBXHU1QjgzXHUzMDBDXHU1RTc2XHU1MTY1XHU3QjJDXHU0RTA5XHU2NUI5XHU1Qjg5XHU4OEM1XHU1MzA1XHU2MjE2XHU5MDFBXHU4RkM3XHU4MUVBXHU1MkE4XHU1MzE2XHU4MTFBXHU2NzJDXHU5MEU4XHU3RjcyXHUzMDBEXHU5NzAwXHU4OTgxXHU0RjVDXHU4MDA1XHU0RTY2XHU5NzYyXHU2Mzg4XHU2NzQzXHUzMDAyXHJcbi8vICAgXHU2MjQwXHU0RUU1XHU4RkQ5XHU5MUNDXHU0RTBEXHU0RTBCXHU4RjdEXHUzMDAxXHU0RTBEXHU4OUUzXHU1MzhCXHUzMDAxXHU0RTBEXHU2NkZGXHU0RTNCXHU0RUJBXHU1NDBDXHU2MTBGXHU1MzRGXHU4QkFFXHUyMDE0XHUyMDE0XHU1M0VBXHU3QkExXHU3NDA2XHU0RTNCXHU0RUJBXHU4MUVBXHU1REYxXHU4OEM1XHU1OTdEXHUzMDAxXHU1RTc2XHU1NzI4XHU1QjgzXHU4MUVBXHU1REYxXHU3Njg0XHU3NTRDXHU5NzYyXHU5MUNDXHU1NDBDXHU2MTBGXHU4RkM3XHU1MzRGXHU4QkFFXHU3Njg0XHU5MEEzXHU0RUZEXHU1MjZGXHU2NzJDXHUzMDAyXHJcbi8vIFx1MjZBMCBcdTZDMzhcdThGRENcdTRFMERcdTVGMDAgaG9va0F1dG9Mb2FkXHVGRjFBXHU1M0VBXHU3RUQ5XHUzMDBDXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU2MjQwXHU1NzI4XHU3Njg0XHU5MEEzXHU0RTJBIFFRIFx1OEZEQlx1N0EwQlx1MzAwRFx1NjI0Qlx1NTJBOFx1NjNBNVx1NTE2NVx1RkYwQ1x1NEUzQlx1NEVCQVx1NzY4NFx1NEUzQlx1NTNGN1x1NzhCMFx1OTBGRFx1NEUwRFx1NzhCMFx1MzAwMlxyXG4vLyAgIFx1OEJBNFx1NEUwRFx1NTFGQVx1OEZEQlx1N0EwQlx1NzY3Qlx1NUY1NVx1NzY4NFx1NjYyRlx1NTRFQVx1NEUyQVx1NTNGN1x1NjVGNlx1NUI4MVx1NTNFRlx1NEUwRFx1NjNBNVx1NTE2NVx1RkYxQVx1OTAwMFx1NTFGQVx1NzY3Qlx1NUY1NVx1NzY4NCBRUSBcdThGREJcdTdBMEJcdThCQTRcdTRFMERcdTUxRkFcdTUzRjdcdUZGMENcdTYzQTVcdThGREJcdTUzQkJcdTUzRUFcdTRGMUFcdTVGOTdcdTUyMzBcdTRFMDBcdTRFMkFcdThGREVcdTRFMERcdTRFMEFcdTc2ODQgaG9va1x1MzAwMlxyXG5cclxuaW1wb3J0IHsgZXhlY0ZpbGUsIHNwYXduIH0gZnJvbSAnbm9kZTpjaGlsZF9wcm9jZXNzJ1xyXG5pbXBvcnQgdHlwZSB7IENoaWxkUHJvY2VzcyB9IGZyb20gJ25vZGU6Y2hpbGRfcHJvY2VzcydcclxuaW1wb3J0IHsgcmFuZG9tQnl0ZXMgfSBmcm9tICdub2RlOmNyeXB0bydcclxuaW1wb3J0IHsgZXhpc3RzU3luYywgdW5saW5rU3luYyB9IGZyb20gJ25vZGU6ZnMnXHJcbmltcG9ydCB7IGpvaW4gfSBmcm9tICdub2RlOnBhdGgnXHJcblxyXG5pbXBvcnQgdHlwZSB7IExvZ1NpbmsgfSBmcm9tICcuLi8uLi9jb3JlL2xvZ2dlci5qcydcclxuaW1wb3J0IHR5cGUgeyBPbmVCb3RFbmRwb2ludCB9IGZyb20gJy4uL3R5cGVzLmpzJ1xyXG5pbXBvcnQgeyBkZXRlY3RJbnN0YWxsLCBlbmRwb2ludEhvc3RQb3J0LCBnYXRld2F5SGVhbHRoeSwgcG9ydE9wZW4gfSBmcm9tICcuL2RldGVjdC5qcydcclxuaW1wb3J0IHsgY3JlYXRlU25vd0x1bWFXZWJVaSwgU25vd0x1bWFXZWJVaUVycm9yIH0gZnJvbSAnLi93ZWJ1aS5qcydcclxuaW1wb3J0IHR5cGUgeyBTbm93THVtYVByb2Nlc3MsIFNub3dMdW1hV2ViVWkgfSBmcm9tICcuL3dlYnVpLmpzJ1xyXG5cclxuLyoqIFx1NTQyRlx1NTJBOCAvIFx1NjNBNVx1NTE2NVx1NzY4NFx1N0VEM1x1Njc5Q1x1RkYxQVx1N0VEOVx1OTc2Mlx1Njc3Rlx1NzY4NFx1NEUwMFx1NTNFNVx1OEJERFx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIFNub3dMdW1hUmVzdWx0IHtcclxuICAvKiogXHU1MkE4XHU0RjVDXHU2NjJGXHU1NDI2XHU2MjEwXHU1MjlGXHUzMDAyICovXHJcbiAgb2s6IGJvb2xlYW5cclxuICAvKiogXHU5NzYyXHU1NDExXHU0RTNCXHU0RUJBXHU3Njg0XHU4QkY0XHU2NjBFXHUzMDAyICovXHJcbiAgbWVzc2FnZTogc3RyaW5nXHJcbn1cclxuXHJcbi8qKiBcdTRFMDBcdTZCMjFcdTMwMENcdTYzQTVcdTUxNjVcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTMwMERcdTc2ODRcdTdFRDNcdThCQkFcdUZGMDhcdTk3NjJcdTY3N0ZcdTVDNTVcdTc5M0FcdTY1RjZcdTk1RjRcdTdFQkZcdTc1MjhcdUZGMDlcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBBdHRhY2hSZXN1bHQgZXh0ZW5kcyBTbm93THVtYVJlc3VsdCB7XHJcbiAgLyoqIFx1NkJFQlx1NzlEMlx1NjVGNlx1OTVGNFx1NjIzM1x1MzAwMiAqL1xyXG4gIGF0OiBudW1iZXJcclxufVxyXG5cclxuLyoqIFx1NjMxMVx1OTAwOVx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1OEZEQlx1N0EwQlx1NzY4NFx1N0VEM1x1OEJCQVx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIEJvdFByb2Nlc3NQaWNrIHtcclxuICAvKiogXHU5MDA5XHU0RTJEXHU3Njg0XHU4RkRCXHU3QTBCXHVGRjFCbnVsbCA9IFx1NkNBMVx1NkNENVx1NUI4OVx1NTE2OFx1NTczMFx1OTAwOVx1MzAwMiAqL1xyXG4gIHByb2M6IFNub3dMdW1hUHJvY2VzcyB8IG51bGxcclxuICAvKiogXHU2Q0ExXHU5MDA5XHU0RTJEXHU2NUY2XHU3Njg0XHU1MzlGXHU1NkUwXHVGRjA4XHU3RUQ5XHU0RTNCXHU0RUJBXHU3NzBCXHVGRjA5XHUzMDAyICovXHJcbiAgcmVhc29uOiBzdHJpbmdcclxufVxyXG5cclxuLyoqIFx1N0JBMVx1NzQwNiBTbm93THVtYSBcdTk3MDBcdTg5ODFcdTc2ODRcdTU5MTZcdTkwRThcdThGOTNcdTUxNjVcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBTbm93THVtYU1hbmFnZXJPcHRpb25zIHtcclxuICAvKiogXHU0RTNCXHU0RUJBXHU1ODZCXHU3Njg0IFNub3dMdW1hIFx1NzZFRVx1NUY1NVx1RkYwOFx1NzNCMFx1NTNENlx1RkYxQVx1OTc2Mlx1Njc3Rlx1NjUzOVx1OTE0RFx1N0Y2RVx1NTQwRVx1NEUwRFx1NzUyOFx1OTFDRFx1NUVGQVx1N0JBMVx1NzQwNlx1NTY2OFx1RkYwOVx1MzAwMiAqL1xyXG4gIGRpcjogKCkgPT4gc3RyaW5nXHJcbiAgLyoqIFx1NjNBN1x1NTIzNlx1NTNGMFx1N0FFRlx1NTNFM1x1MzAwMiAqL1xyXG4gIHBvcnQ6ICgpID0+IG51bWJlclxyXG4gIC8qKiBcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQzZcdTc4MDFcdTMwMDIgKi9cclxuICBwYXNzd29yZDogKCkgPT4gc3RyaW5nXHJcbiAgLyoqIFx1NEZERFx1NUI1OFx1RkYwOFx1NjIxNlx1NjUzOVx1NjM4OVx1RkYwOVx1NjNBN1x1NTIzNlx1NTNGMFx1NUJDNlx1NzgwMVx1RkYxQmF1dG89dHJ1ZSBcdTg4NjhcdTc5M0FcdTY2MkZcdTYzRDJcdTRFRjZcdTgxRUFcdTUyQThcdTc1MUZcdTYyMTBcdTc2ODRcdTMwMDIgKi9cclxuICBzYXZlUGFzc3dvcmQ6IChwdzogc3RyaW5nLCBhdXRvOiBib29sZWFuKSA9PiB2b2lkXHJcbiAgLyoqIFx1NjczQVx1NTY2OFx1NEVCQSBRUSBcdTUzRjdcdUZGMDhcdTUzRUFcdTdFRDlcdTVCODNcdTYzQTVcdTUxNjVcdUZGMDlcdTMwMDIgKi9cclxuICBib3RRUTogKCkgPT4gc3RyaW5nXHJcbiAgLyoqIFx1NUY1M1x1NTI0RFx1NzUxRlx1NjU0OFx1NzY4NCBPbmVCb3QgXHU1NzMwXHU1NzQwXHVGRjA4XHU1MjI0XHU2NUFEXHUzMDBDXHU1REYyXHU3RUNGXHU2NzA5XHU1QjlFXHU0RjhCXHU1NzI4XHU4REQxXHUzMDBEXHU3NTI4XHVGRjA5XHUzMDAyICovXHJcbiAgZW5kcG9pbnQ6ICgpID0+IE9uZUJvdEVuZHBvaW50XHJcbiAgLyoqIFx1NjVFNVx1NUZEN1x1NTFGQVx1NTNFM1x1RkYwOHNub3dsdW1hIFx1NTMzQVx1NTdERlx1RkYwOVx1MzAwMiAqL1xyXG4gIGxvZzogTG9nU2lua1xyXG59XHJcblxyXG4vKiogXHU1QkY5XHU1OTE2XHU2NkI0XHU5NzMyXHU3Njg0XHU3QkExXHU3NDA2XHU1NjY4XHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgU25vd0x1bWFNYW5hZ2VyIHtcclxuICAvKiogXHU3M0IwXHU1NzI4XHU2NzA5XHU2Q0ExXHU2NzA5XHU1NzI4XHU4RkQwXHU4ODRDXHVGRjA4XHU2M0E3XHU1MjM2XHU1M0YwXHU4MEZEXHU1NkRFXHU4QkREXHVGRjBDXHU2MjE2XHU3QUVGXHU1M0UzXHU1NzI4XHU3NkQxXHU1NDJDXHVGRjBDXHU2MjE2XHU2M0QyXHU0RUY2XHU1NDJGXHU1MkE4XHU3Njg0XHU4RkRCXHU3QTBCXHU4RkQ4XHU2RDNCXHU3NzQwXHVGRjA5XHUzMDAyICovXHJcbiAgcnVubmluZygpOiBQcm9taXNlPGJvb2xlYW4+XHJcbiAgLyoqIFx1NTQyRlx1NTJBOFx1OEJGN1x1NkM0Mlx1OEZEOFx1NkNBMVx1N0VEM1x1Njc1Rlx1RkYwOFx1OTc2Mlx1Njc3Rlx1NjI4QVx1NjMwOVx1OTRBRVx1NjYzRVx1NzkzQVx1NjIxMFx1MzAwQ1x1NkI2M1x1NTcyOFx1NTQyRlx1NTJBOFx1MzAwRFx1RkYwOVx1MzAwMiAqL1xyXG4gIGlzU3RhcnRpbmcoKTogYm9vbGVhblxyXG4gIC8qKiBcdTU0MkZcdTUyQThcdUZGMDhcdThGREVcdTcwQjlcdTRFNUZcdTUzRUFcdTRGMUEgc3Bhd24gXHU0RTAwXHU2QjIxXHVGRjA5XHUzMDAyICovXHJcbiAgc3RhcnQoKTogUHJvbWlzZTxTbm93THVtYVJlc3VsdD5cclxuICAvKiogXHU4QkZCIFFRIFx1OEZEQlx1N0EwQlx1NTIxN1x1ODg2OFx1RkYwOFx1OTc2Mlx1Njc3Rlx1MzAwQ1x1NzcwQlx1NzcwQlx1NjcwOVx1NTRFQVx1NEU5QiBRUSBcdThGREJcdTdBMEJcdTMwMERcdUZGMDlcdTMwMDIgKi9cclxuICBwcm9jZXNzZXMoKTogUHJvbWlzZTxTbm93THVtYVByb2Nlc3NbXT5cclxuICAvKipcclxuICAgKiBcdThCQTkgU25vd0x1bWEgXHU5MUNEXHU2NUIwXHU2M0EyXHU2RDRCXHU2N0QwXHU0RTJBXHU4RkRCXHU3QTBCXHU3NjdCXHU1RjU1XHU3Njg0XHU4RDI2XHU1M0Y3XHVGRjA4XHU1RjNBXHU1MjM2XHU0RjVDXHU1RTlGXHU1QjgzXHU3Njg0XHU4RDI2XHU1M0Y3XHU3RjEzXHU1QjU4XHVGRjA5XHUzMDAyXHJcbiAgICogQHBhcmFtIHBpZCBcdThGREJcdTdBMEJcdTUzRjdcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY3MDBcdTY1QjBcdThGREJcdTdBMEJcdTRGRTFcdTYwNkZcdUZGMUJcdTYzQTdcdTUyMzZcdTUzRjBcdTZDQTFcdTdFRDlcdTU2REVcdTY3NjVcdTY1RjZcdTY2MkYgbnVsbFx1MzAwMlxyXG4gICAqL1xyXG4gIHJlZnJlc2hQcm9jZXNzKHBpZDogbnVtYmVyKTogUHJvbWlzZTxTbm93THVtYVByb2Nlc3MgfCBudWxsPlxyXG4gIC8qKiBcdTUzRUFcdTdFRDlcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTYzQTVcdTUxNjVcdUZGMUJcdTUyMkJcdTc2ODRcdTUzRjdcdTRFMERcdTc4QjBcdTMwMDJcdTRGMjAgcGlkIFx1NjVGNlx1NTNFQVx1NjNBNVx1NTE2NVx1OEZEOVx1NEUwMFx1NEUyQVx1OEZEQlx1N0EwQlx1RkYwOFx1NTQxMVx1NUJGQ1x1OTAxMFx1ODg0Q1x1NjNBNVx1NTE2NVx1NzUyOFx1RkYwOVx1MzAwMiAqL1xyXG4gIGF0dGFjaEJvdChwaWQ/OiBudW1iZXIpOiBQcm9taXNlPEF0dGFjaFJlc3VsdD5cclxuICAvKiogXHU2NEE0XHU5NTAwXHU2NzAwXHU4RkQxXHU0RTAwXHU2QjIxXHVGRjA4XHU2MjE2XHU2MzA3XHU1QjlBIHBpZFx1RkYwOVx1NzY4NFx1NjNBNVx1NTE2NVx1MzAwMiAqL1xyXG4gIHVubG9hZExhc3QocGlkPzogbnVtYmVyKTogUHJvbWlzZTxTbm93THVtYVJlc3VsdD5cclxuICAvKipcclxuICAgKiBcdTU0MEVcdTUzRjBcdTVCRjlcdThEMjZcdUZGMDhcdTc1MzEgL3N0YXR1cyBcdThGNkVcdThCRTJcdTlBNzFcdTUyQThcdUZGMDlcdUZGMUFcdThCQTlcdTMwMENRUSBcdTVERjJcdTYzQTVcdTUxNjVcdTMwMERcdThEREZcdTRFMEFcdTc3MUZcdTVCOUVcdTcyQjZcdTYwMDFcdTMwMDJcclxuICAgKiBTbm93THVtYSBcdTZDQTFcdTU3MjhcdThERDFcdTY1RjZcdTZDRThcdTUxNjVcdTk2OEZcdTRFNEJcdTZEODhcdTU5MzFcdUZGMENcdTRGNUNcdTVFOUZcdTY1RTdcdTdFRDNcdThCQkFcdUZGMUJcdTU3MjhcdThERDFcdTRFMTRcdTYyNEJcdTkxQ0NcdTY3MDlcdTY3MDlcdTY1NDhcdTc2N0JcdTVGNTUgdG9rZW4gXHU2NUY2XHU2ODM4XHU1QkY5XHU4RkRCXHU3QTBCXHU1MjE3XHU4ODY4XHVGRjFBXHJcbiAgICogXHU1M0VBXHU2MjhBXHUzMDBDXHU4RDI2XHU1M0Y3XHU3ODZFXHU4QkE0XHU2NjJGXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHUzMDBEXHU3Njg0XHU4RkRCXHU3QTBCXHU3Qjk3XHU0RjVDXHU1REYyXHU2M0E1XHU1MTY1XHVGRjFCXHU4QkE0XHU1MUZBXHU2NzY1XHU0RTBEXHU2NjJGXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU3Njg0XHU3QUNCXHU1MjNCXHU2NEE0XHU5NTAwXHU2Q0U4XHU1MTY1XHVGRjFCXHJcbiAgICogXHU4QkE0XHU0RTBEXHU1MUZBXHU1M0Y3XHU3Njg0XHU3RUREXHU0RTBEXHU1MzQ3XHU3RUE3XHU2MjEwXHU1REYyXHU2M0E1XHU1MTY1XHUzMDAyXHJcbiAgICogXHU3RUREXHU0RTBEXHU4OUU2XHU1M0QxXHU3NjdCXHU1RjU1XHVGRjFBXHU2Q0ExIHRva2VuIFx1NjVGNlx1NTNFQVx1NjMwOVx1OEZEMFx1ODg0Q1x1NzJCNlx1NjAwMVx1NUJGOVx1OEQyNlx1MzAwMlxyXG4gICAqIEBwYXJhbSBydW5uaW5nIFx1NUY1M1x1NTI0RFx1NjNBMlx1NkQ0Qlx1NTIzMFx1NzY4NCBTbm93THVtYSBcdThGRDBcdTg4NENcdTcyQjZcdTYwMDFcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICAgKi9cclxuICByZWNvbmNpbGVBdHRhY2gocnVubmluZzogYm9vbGVhbik6IFByb21pc2U8dm9pZD5cclxuICAvKiogXHU4RkRFXHU0RTBBXHU0RTRCXHU1NDBFXHU2ODM4XHU1QkY5XHU3NjdCXHU1RjU1XHU3Njg0XHU1M0Y3XHVGRjFBXHU0RTBEXHU2NjJGXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU1QzMxXHU2NEE0XHU5NTAwXHU5MEEzXHU2QjIxXHU2M0E1XHU1MTY1XHUzMDAyICovXHJcbiAgY29uZmlybUxvZ2luKHVpbjogc3RyaW5nKTogUHJvbWlzZTxib29sZWFuPlxyXG4gIC8qKiBcdTY3MDBcdThGRDFcdTRFMDBcdTZCMjFcdTVERjJcdTc3RTVcdTc2ODRcdTYzQTdcdTUyMzZcdTUzRjBcdTc2N0JcdTVGNTVcdTdFRDNcdThCQkFcdUZGMDhcdTUzRUFcdThCRkJcdTdGMTNcdTVCNThcdUZGMENcdTRFMERcdTRGMUFcdTg5RTZcdTUzRDFcdTc2N0JcdTVGNTVcdUZGMDlcdTMwMDIgKi9cclxuICBsb2dpblN0YXRlKCk6IHsgb2s6IGJvb2xlYW47IG1lc3NhZ2U6IHN0cmluZzsgY29kZTogc3RyaW5nIH1cclxuICAvKiogXHU3M0IwXHU1NzI4XHU1QjU4XHU3Njg0XHU2M0E3XHU1MjM2XHU1M0YwXHU1QkM2XHU3ODAxXHVGRjA4XHU5NzYyXHU2NzdGXHUzMDBDXHU2NjNFXHU3OTNBXHU1QkM2XHU3ODAxXHUzMDBEXHU3NTI4XHVGRjBDXHU1M0VBXHU1NzI4XHU2NzJDXHU2NzNBXHU5NzYyXHU2NzdGXHU5MUNDXHU3NzBCXHU1Rjk3XHU1MjMwXHVGRjA5XHUzMDAyICovXHJcbiAgcGFzc3dvcmQoKTogc3RyaW5nXHJcbiAgLyoqIFx1OTFDRFx1N0Y2RVx1NjNBN1x1NTIzNlx1NTNGMFx1NUJDNlx1NzgwMVx1RkYxQVx1NTA1Q1x1NjM4OSBTbm93THVtYSBcdTIxOTIgXHU1MjIwXHU2NUU3XHU1MUVEXHU2MzZFIFx1MjE5MiBcdTc1MjhcdTY1QjBcdTVCQzZcdTc4MDFcdTkxQ0RcdTU0MkZcdTMwMDIgKi9cclxuICByZXNldFBhc3N3b3JkKCk6IFByb21pc2U8U25vd0x1bWFSZXN1bHQ+XHJcbiAgLyoqXHJcbiAgICogXHU4MUVBXHU2MTA4XHUzMDBDXHU2M0QyXHU0RUY2XHU5MTREXHU3RjZFXHU5MUNDXHU2Q0ExXHU2NzA5XHU2M0E3XHU1MjM2XHU1M0YwXHU1QkM2XHU3ODAxXHUzMDAxXHU0RjQ2IFNub3dMdW1hIFx1OEZEOFx1NzU1OVx1Nzc0MFx1NjVFN1x1NTFFRFx1NjM2RVx1MzAwRFx1RkYxQVxyXG4gICAqIFx1NjVFN1x1NUJDNlx1NzgwMVx1NURGMlx1NjVFMFx1NEVDRVx1NUY5N1x1NzdFNVx1RkYwQ1x1NTNFQVx1ODBGRFx1NTIyMFx1NjM4OVx1NjVFN1x1NTFFRFx1NjM2RVx1NUU3Nlx1NzUxRlx1NjIxMFx1NjVCMFx1NUJDNlx1NzgwMVx1RkYwOFx1NkI2M1x1NTcyOFx1OEZEMFx1ODg0Q1x1NjVGNlx1NEYxQVx1NTE0OFx1NTA1Q1x1NjM4OVx1NUI4M1x1RkYwOVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjYyRlx1NTQyNlx1NTA1QVx1NEU4Nlx1ODFFQVx1NjEwOFx1RkYwOHRydWUgXHU4ODY4XHU3OTNBXHU2NUU3XHU1MUVEXHU2MzZFXHU1REYyXHU1MjIwXHUzMDAxXHU2NUIwXHU1QkM2XHU3ODAxXHU1REYyXHU0RkREXHU1QjU4XHVGRjBDXHU5MUNEXHU1NDJGIFNub3dMdW1hIFx1NTQwRVx1NzUxRlx1NjU0OFx1RkYwOVx1MzAwMlxyXG4gICAqL1xyXG4gIGhlYWxNaXNzaW5nUGFzc3dvcmQoKTogUHJvbWlzZTxib29sZWFuPlxyXG4gIC8qKiBcdTZFMDVcdTdBN0FcdTY3MkNcdTZCMjFcdTRGMUFcdThCRERcdTc2ODRcdTdGMTNcdTVCNThcdUZGMDhcdTYzQTVcdTUxNjVcdTdFRDNcdThCQkEgLyBcdTY2MzVcdTc5RjAgLyBcdTYzQTdcdTUyMzZcdTUzRjAgdG9rZW5cdUZGMDlcdUZGMENcdTRFMERcdTUyQThcdTZCNjNcdTU3MjhcdThGRDBcdTg4NENcdTc2ODRcdThGREJcdTdBMEJcdTMwMDIgKi9cclxuICByZXNldCgpOiB2b2lkXHJcbiAgLyoqIFx1NjNEMlx1NEVGNlx1NTM3OFx1OEY3RFx1NjVGNlx1OEMwM1x1NzUyOFx1RkYxQVx1NTNFQVx1NTE3M1x1NjM4OVx1ODFFQVx1NURGMVx1NTQyRlx1NTJBOFx1NzY4NFx1OTBBM1x1NEUyQVx1OEZEQlx1N0EwQlx1MzAwMiAqL1xyXG4gIGRpc3Bvc2UoKTogdm9pZFxyXG4gIC8qKiBcdTYzRDJcdTRFRjZcdTU0MkZcdTUyQThcdTc2ODRcdTkwQTNcdTRFMkEgU25vd0x1bWEgXHU4RkRCXHU3QTBCXHVGRjA4XHU5NzYyXHU2NzdGXHU2MzZFXHU2QjY0XHU1MUIzXHU1QjlBXHU4OTgxXHU0RTBEXHU4OTgxXHU2NjNFXHU3OTNBXHUzMDBDXHU1MDVDXHU2QjYyXHUzMDBEXHVGRjA5XHUzMDAyICovXHJcbiAgcmVhZG9ubHkgb3duc1Byb2Nlc3M6IGJvb2xlYW5cclxuICAvKiogXHU2NzAwXHU4RkQxXHU0RTAwXHU2QjIxXHU2M0E1XHU1MTY1XHU3Njg0XHU3RUQzXHU4QkJBXHUzMDAyICovXHJcbiAgcmVhZG9ubHkgbGFzdEF0dGFjaDogQXR0YWNoUmVzdWx0XHJcbiAgLyoqIFx1NjcwMFx1OEZEMVx1NEUwMFx1NkIyMVx1NEVDRVx1OEZEQlx1N0EwQlx1NTIxN1x1ODg2OFx1OTFDQ1x1OEJBNFx1NTIzMFx1NzY4NFx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1NjYzNVx1NzlGMFx1RkYwOFx1OEZEOFx1NkNBMVx1OEJBNFx1NTIzMFx1NUMzMVx1NjYyRlx1N0E3QVx1NEUzMlx1RkYwOVx1MzAwMiAqL1xyXG4gIHJlYWRvbmx5IGJvdE5pY2tuYW1lOiBzdHJpbmdcclxuICAvKiogXHU2M0E3XHU1MjM2XHU1M0YwXHU1NzMwXHU1NzQwXHVGRjA4XHU5NzYyXHU2NzdGXHUzMDBDXHU2MjUzXHU1RjAwXHU2M0E3XHU1MjM2XHU1M0YwXHUzMDBEXHU3NTI4XHVGRjA5XHUzMDAyICovXHJcbiAgcmVhZG9ubHkgd2VidWlVcmw6IHN0cmluZ1xyXG59XHJcblxyXG4vKiogXHU3QjQ5XHU2M0E3XHU1MjM2XHU1M0YwXHU4RDc3XHU2NzY1XHU3Njg0XHU2NzAwXHU5NTdGXHU2NUY2XHU5NUY0XHU0RTBFXHU4RjZFXHU4QkUyXHU5NUY0XHU5Njk0XHVGRjA4XHU2QkVCXHU3OUQyXHVGRjA5XHUzMDAyICovXHJcbmNvbnN0IFNUQVJUX1RJTUVPVVQgPSAyMDAwMFxyXG5jb25zdCBTVEFSVF9JTlRFUlZBTCA9IDUwMFxyXG5cclxuLyoqIFx1NjNBNVx1NTE2NVx1NzJCNlx1NjAwMVx1NUJGOVx1OEQyNlx1RkYxQVx1OEZEQlx1N0EwQlx1NTIxN1x1ODg2OFx1NjgzOFx1NUJGOVx1NzY4NFx1NjcwMFx1NUMwRlx1OTVGNFx1OTY5NFx1RkYwOC9zdGF0dXMgXHU0RTI0XHU3OUQyXHU0RTAwXHU4RjZFXHVGRjBDXHU1MjJCXHU2QkNGXHU4RjZFXHU5MEZEXHU2MjUzXHU2MjcwXHU2M0E3XHU1MjM2XHU1M0YwXHVGRjA5XHUzMDAyICovXHJcbmNvbnN0IFJFQ09OQ0lMRV9JTlRFUlZBTCA9IDUwMDBcclxuLyoqIFx1NjNBNVx1NTE2NVx1NzJCNlx1NjAwMVx1NUJGOVx1OEQyNlx1RkYxQVx1NTIxQVx1NjNBNVx1NTE2NVx1NjIxMFx1NTI5Rlx1NzY4NFx1NUJCRFx1OTY1MFx1NjcxRlx1RkYwOFx1NkJFQlx1NzlEMlx1RkYwOVx1RkYwQ2hvb2sgXHU4RkRFXHU2M0E1XHU4RkQ4XHU2Q0ExXHU1RUZBXHU1OTdEXHU3Njg0XHU4RkQ5XHU1MUUwXHU3OUQyXHU1MTg1XHU1M0VBXHU4ODY1XHU0RTBEXHU0RjVDXHU1RTlGXHUzMDAyICovXHJcbmNvbnN0IFJFQ09OQ0lMRV9HUkFDRSA9IDE1MDAwXHJcblxyXG4vKiogXHU4RjZDXHU1M0QxIFNub3dMdW1hIFx1OEY5M1x1NTFGQVx1NjVGNlx1NEZERFx1NzU1OVx1NzY4NFx1ODg0Q1x1RkYxQVx1NTQ0QVx1OEI2Ni9cdTk1MTlcdThCRUZcdTMwMDFcdTYzQTVcdTUxNjVcdTZENDFcdTdBMEJcdUZGMDhIb29rXHVGRjA5XHUzMDAxT25lQm90IFx1NzJCNlx1NjAwMVx1NEUwRVx1NTQyRlx1NTJBOFx1NjgwN1x1OEJCMFx1MzAwMiAqL1xyXG5jb25zdCBSRUxBWV9LRUVQID0gL1xcYig/OldBUk58RVJST1J8RkFUQUwpXFxifFxcW0hvb2tcXF18XFxbT25lQm90Wy5cXF1dfFNub3dMdW1hIHN0YXJ0aW5nL1xyXG4vKiogXHU3RkE0XHU2MjEwXHU1NDU4XHU5ODg0XHU3MEVEXHU1M0VBXHU1NzI4XHU1OTMxXHU4RDI1XHU2NUY2XHU0RkREXHU3NTU5XHVGRjFBZmFpbGVkPTAgXHU2NjJGXHU0RjhCXHU4ODRDXHU3RURGXHU4QkExXHVGRjBDXHU2Q0ExXHU2NzA5XHU2MzkyXHU5NjlDXHU0RUY3XHU1MDNDXHUzMDAyICovXHJcbmNvbnN0IFJFTEFZX1dBUk1VUF9GQUlMRUQgPSAvbWVtYmVyIHdhcm11cCBjb21wbGV0ZWQuKmZhaWxlZD1bMS05XS9cclxuXHJcbi8qKlxyXG4gKiBcdTdCNDlcdTRFMDBcdTRFMEJcdTMwMDJcclxuICogQHBhcmFtIG1zIFx1NkJFQlx1NzlEMlx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTUyMzBcdTcwQjlcdTU0MEUgcmVzb2x2ZVx1MzAwMlxyXG4gKi9cclxuZnVuY3Rpb24gc2xlZXAobXM6IG51bWJlcik6IFByb21pc2U8dm9pZD4ge1xyXG4gIHJldHVybiBuZXcgUHJvbWlzZSgocmVzb2x2ZSkgPT4ge1xyXG4gICAgc2V0VGltZW91dChyZXNvbHZlLCBtcylcclxuICB9KVxyXG59XHJcblxyXG4vKipcclxuICogU25vd0x1bWEgXHU2M0E3XHU1MjM2XHU1M0YwXHU1QkM2XHU3ODAxXHU3Njg0XHU1RjNBXHU1RUE2XHU4OTgxXHU2QzQyXHVGRjA4XHU1NDhDXHU1QjgzXHU4MUVBXHU1REYxXHU3Njg0XHU4OUM0XHU1MjE5XHU0RTAwXHU4MUY0XHVGRjA5XHUzMDAyXHJcbiAqIEBwYXJhbSBwdyBcdTVGODVcdTY4QzBcdTY3RTVcdTc2ODRcdTVCQzZcdTc4MDFcdTMwMDJcclxuICogQHJldHVybnMgXHU2Q0ExXHU2RUUxXHU4REIzXHU3Njg0XHU5MEEzXHU1MUUwXHU2NzYxXHVGRjFCXHU3QTdBXHU2NTcwXHU3RUM0ID0gXHU1NDA4XHU2ODNDXHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gcGFzc3dvcmRQcm9ibGVtcyhwdzogc3RyaW5nKTogc3RyaW5nW10ge1xyXG4gIGNvbnN0IHRleHQgPSBTdHJpbmcocHcgfHwgJycpXHJcbiAgY29uc3QgcnVsZXM6IEFycmF5PFtib29sZWFuLCBzdHJpbmddPiA9IFtcclxuICAgIFt0ZXh0Lmxlbmd0aCA+PSAxMCwgJ1x1ODFGM1x1NUMxMSAxMCBcdTRGNEQnXSxcclxuICAgIFsvW2Etel0vLnRlc3QodGV4dCksICdcdTg5ODFcdTY3MDlcdTVDMEZcdTUxOTlcdTVCNTdcdTZCQ0QnXSxcclxuICAgIFsvW0EtWl0vLnRlc3QodGV4dCksICdcdTg5ODFcdTY3MDlcdTU5MjdcdTUxOTlcdTVCNTdcdTZCQ0QnXSxcclxuICAgIFsvW15BLVphLXowLTlcXHNdLy50ZXN0KHRleHQpLCAnXHU4OTgxXHU2NzA5XHU3QjI2XHU1M0Y3XHVGRjA4XHU2QkQ0XHU1OTgyICEgQCAjXHVGRjA5J10sXHJcbiAgICBbIS9cXHMvLnRlc3QodGV4dCksICdcdTRFMERcdTgwRkRcdTY3MDlcdTdBN0FcdTY4M0MnXSxcclxuICBdXHJcbiAgcmV0dXJuIHJ1bGVzLmZpbHRlcigoW29rXSkgPT4gIW9rKS5tYXAoKFssIHdoeV0pID0+IHdoeSlcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NzUxRlx1NjIxMFx1NkVFMVx1OERCMyBTbm93THVtYSBcdTg5QzRcdTUyMTlcdTc2ODRcdTVGM0FcdTVCQzZcdTc4MDFcdUZGMUFcdTIyNjUxMCBcdTRGNERcdTMwMDFcdTY3MDlcdTU5MjdcdTVDMEZcdTUxOTlcdTU0OENcdTdCMjZcdTUzRjdcdTMwMDFcdTY1RTBcdTdBN0FcdTY4M0NcdTMwMDJcclxuICogQHJldHVybnMgXHU1QkM2XHU3ODAxXHVGRjA4XHU0RTBEXHU4OTgxXHU1MTk5XHU4RkRCXHU2NUU1XHU1RkQ3XHVGRjA5XHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gZ2VuZXJhdGVQYXNzd29yZCgpOiBzdHJpbmcge1xyXG4gIGNvbnN0IGJvZHkgPSByYW5kb21CeXRlcygxOCkudG9TdHJpbmcoJ2Jhc2U2NHVybCcpLnJlcGxhY2UoL1stX10vZywgJycpXHJcbiAgcmV0dXJuIGBBYiR7Ym9keS5zbGljZSgwLCAxNil9IzkhYFxyXG59XHJcblxyXG4vKipcclxuICogXHU1M0VBXHU2MzExXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU2MjQwXHU1NzI4XHU3Njg0XHU5MEEzXHU0RTJBIFFRIFx1OEZEQlx1N0EwQlx1MzAwMlx1OEJDNlx1NTIyQlx1NEUwRFx1NTFGQVx1Njc2NVx1NUMzMVx1OEZENFx1NTZERSBudWxsXHVGRjA4XHU1QjgxXHU1M0VGXHU0RTBEXHU2M0E1XHU1MTY1XHVGRjA5XHUzMDAyXHJcbiAqXHJcbiAqIFx1OEJBNFx1NEUwRFx1NTFGQVx1NTNGN1x1NzY4NFx1OEZEQlx1N0EwQlx1NEUwRFx1NjNBNVx1NTE2NVx1RkYxQVFRIFx1OTAwMFx1NTFGQVx1NzY3Qlx1NUY1NVx1NTQwRVx1OEZEQlx1N0EwQlx1OEZEOFx1NTcyOFx1RkYwQ1x1NEY0NiBTbm93THVtYSBcdThCQTRcdTRFMERcdTUxRkFcdTVCODNcdTc2N0JcdTVGNTVcdTc2ODRcdTY2MkZcdTU0RUFcdTRFMkFcdTUzRjdcdUZGMENcclxuICogXHU2M0E1XHU4RkRCXHU1M0JCXHU1M0VBXHU0RjFBXHU1Rjk3XHU1MjMwXHU0RTAwXHU0RTJBXHU4RkRFXHU0RTBEXHU0RTBBXHU3Njg0IGhvb2tcdUZGMENcdThGRDhcdTRGMUFcdTYyOEFcdTMwMENcdTZDQTFcdTYzQTVcdTRFMEFcdTMwMERcdTk1MTlcdTYyQTVcdTYyMTBcdTMwMENcdTVERjJcdTYzQTVcdTUxNjVcdTMwMERcdTMwMDJcclxuICogXHU1REYyXHU3RUNGXHU4QkE0XHU1MUZBXHU2NjJGXHU1MjJCXHU3Njg0XHU1M0Y3XHU3Njg0XHU4RkRCXHU3QTBCXHU2QzM4XHU4RkRDXHU0RTBEXHU3OEIwXHUzMDAyXHJcbiAqIEBwYXJhbSBsaXN0IFx1NjNBN1x1NTIzNlx1NTNGMFx1N0VEOVx1NzY4NFx1OEZEQlx1N0EwQlx1NTIxN1x1ODg2OFx1MzAwMlxyXG4gKiBAcGFyYW0gYm90VWluIFx1NjczQVx1NTY2OFx1NEVCQSBRUSBcdTUzRjdcdTMwMDJcclxuICogQHJldHVybnMgXHU5MDA5XHU0RTJEXHU3Njg0XHU4RkRCXHU3QTBCXHU0RTBFXHU4QkY0XHU2NjBFXHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gcGlja0JvdFByb2Nlc3MobGlzdDogcmVhZG9ubHkgU25vd0x1bWFQcm9jZXNzW10sIGJvdFVpbjogc3RyaW5nKTogQm90UHJvY2Vzc1BpY2sge1xyXG4gIGNvbnN0IGJvdCA9IFN0cmluZyhib3RVaW4gfHwgJycpLnRyaW0oKVxyXG4gIGNvbnN0IGFsbCA9IFsuLi5saXN0XVxyXG4gIGNvbnN0IG1pbmUgPSBhbGwuZmlsdGVyKChpdGVtKSA9PiBpdGVtLnVpbiA9PT0gYm90KVxyXG4gIGlmIChtaW5lLmxlbmd0aCA+IDEpIHJldHVybiB7IHByb2M6IG51bGwsIHJlYXNvbjogJ1x1NjcwOVx1NTkxQVx1NEUyQVx1OEZEQlx1N0EwQlx1NThGMFx1NzlGMFx1NjYyRlx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1RkYwQ1x1NEUzQVx1NUI4OVx1NTE2OFx1OEQ3N1x1ODlDMVx1NEUwRFx1NjNBNVx1NTE2NScgfVxyXG4gIGNvbnN0IG9ubHkgPSBtaW5lWzBdXHJcbiAgaWYgKG9ubHkpIHJldHVybiB7IHByb2M6IG9ubHksIHJlYXNvbjogJycgfVxyXG4gIGNvbnN0IHVua25vd24gPSBhbGwuZmlsdGVyKChpdGVtKSA9PiAhaXRlbS51aW4pXHJcbiAgaWYgKHVua25vd24ubGVuZ3RoID4gMSkge1xyXG4gICAgcmV0dXJuIHtcclxuICAgICAgcHJvYzogbnVsbCxcclxuICAgICAgcmVhc29uOlxyXG4gICAgICAgICdTbm93THVtYSBcdThCQTRcdTRFMERcdTUxRkFcdThGRDlcdTUxRTBcdTRFMkEgUVEgXHU4RkRCXHU3QTBCXHU3NjdCXHU1RjU1XHU3Njg0XHU2NjJGXHU1NEVBXHU0RTJBXHU1M0Y3XHVGRjBDXHU0RTNBXHU1Qjg5XHU1MTY4XHU4RDc3XHU4OUMxXHU0RTBEXHU2M0E1XHU1MTY1XHUzMDAyXHU1M0VBXHU1RjAwXHU3NzQwXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU5MEEzXHU0RTJBIFFRIFx1NTE4RFx1NzBCOVx1NEUwMFx1NkIyMVx1MzAwQ1x1NjNBNVx1NTE2NVx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1MzAwRCcsXHJcbiAgICB9XHJcbiAgfVxyXG4gIGNvbnN0IGxvbmUgPSB1bmtub3duWzBdXHJcbiAgaWYgKGxvbmUpIHtcclxuICAgIHJldHVybiB7XHJcbiAgICAgIHByb2M6IG51bGwsXHJcbiAgICAgIHJlYXNvbjogYCR7bG9uZS5waWR9IFx1OEZEQlx1N0EwQlx1NzY4NCBRUSBcdTY3MkFcdTc2N0JcdTVGNTVcdUZGMENcdThCRjdcdTUxNDhcdTc2N0JcdTVGNTUgJHtib3R9IFx1NzY4NCBRUSBcdTVCQTJcdTYyMzdcdTdBRUZgLFxyXG4gICAgfVxyXG4gIH1cclxuICByZXR1cm4geyBwcm9jOiBudWxsLCByZWFzb246IGBcdThCRjdcdTYyNTNcdTVGMDAgJHtib3R9IFx1NzY4NCBRUSBcdTVCQTJcdTYyMzdcdTdBRUZgIH1cclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NjI4QVx1MzAwQ1x1OEJGQiBRUSBcdThGREJcdTdBMEJcdTUyMTdcdTg4NjhcdTU5MzFcdThEMjVcdTMwMERcdTc2ODRcdTk1MTlcdThCRUZcdTdGRkJcdTYyMTBcdTRFM0JcdTRFQkFcdTgwRkRcdTY0Q0RcdTRGNUNcdTc2ODRcdThCRERcdUZGMUFcclxuICogXHU1QkM2XHU3ODAxXHU1QkY5XHU0RTBEXHU0RTBBXHVGRjA4dW5hdXRob3JpemVkXHVGRjA5XHU2NUY2XHVGRjBDXHU1RjE1XHU1QkZDXHU0RTNCXHU0RUJBXHU1M0JCXHU5NzYyXHU2NzdGXHU3MEI5XHUzMDBDXHU5MUNEXHU3RjZFXHU2M0E3XHU1MjM2XHU1M0YwXHU1QkM2XHU3ODAxXHUzMDBEXHVGRjBDXHU4MDBDXHU0RTBEXHU2NjJGXHU1M0VBXHU3NTI5XHU0RTAwXHU1M0U1XHUzMDBDXHU1QkM2XHU3ODAxXHU5NTE5XHU4QkVGXHUzMDBEXHUzMDAyXHJcbiAqIEBwYXJhbSBlcnJvciBcdTYzNTVcdTgzQjdcdTUyMzBcdTc2ODRcdTk1MTlcdThCRUZcdTMwMDJcclxuICogQHJldHVybnMgXHU3RUQ5XHU0RTNCXHU0RUJBXHU3NzBCXHU3Njg0XHU4QkY0XHU2NjBFXHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gZGVzY3JpYmVQcm9jZXNzTGlzdEVycm9yKGVycm9yOiB1bmtub3duKTogc3RyaW5nIHtcclxuICBjb25zdCBtZXNzYWdlID0gKGVycm9yIGFzIEVycm9yKS5tZXNzYWdlXHJcbiAgaWYgKGVycm9yIGluc3RhbmNlb2YgU25vd0x1bWFXZWJVaUVycm9yICYmIGVycm9yLmNvZGUgPT09ICd1bmF1dGhvcml6ZWQnKSB7XHJcbiAgICByZXR1cm4gYCR7bWVzc2FnZX1cdUZGMUFcdTYzRDJcdTRFRjZcdTRGRERcdTVCNThcdTc2ODRcdTVCQzZcdTc4MDFcdTU0OENcdTVGNTNcdTUyNERcdTU0MkZcdTUyQThcdTc2ODQgU25vd0x1bWEgXHU3Njg0XHU1QkM2XHU3ODAxXHU0RTBEXHU0RTAwXHU4MUY0XHVGRjBDXHU4QkY3XHU3MEI5XHU1MUZCXHUzMDBDXHU5MUNEXHU3RjZFXHU1QkM2XHU3ODAxXHUzMDBEYFxyXG4gIH1cclxuICByZXR1cm4gbWVzc2FnZVxyXG59XHJcblxyXG4vKipcclxuICogXHU1MjFCXHU1RUZBIFNub3dMdW1hIFx1N0JBMVx1NzQwNlx1NTY2OFx1MzAwMlxyXG4gKiBAcGFyYW0gb3B0aW9ucyBcdTg5QzEgU25vd0x1bWFNYW5hZ2VyT3B0aW9uc1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTdCQTFcdTc0MDZcdTU2NjhcdTVCOUVcdTRGOEJcdUZGMDhcdThGREJcdTdBMEJcdTUzRTVcdTY3QzRcdTU0OENcdTYzQTdcdTUyMzZcdTUzRjAgdG9rZW4gXHU5MEZEXHU1QzAxXHU4OEM1XHU1NzI4XHU5NUVEXHU1MzA1XHU5MUNDXHVGRjA5XHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gY3JlYXRlU25vd0x1bWFNYW5hZ2VyKG9wdGlvbnM6IFNub3dMdW1hTWFuYWdlck9wdGlvbnMpOiBTbm93THVtYU1hbmFnZXIge1xyXG4gIGNvbnN0IHsgZGlyLCBwb3J0LCBib3RRUSwgZW5kcG9pbnQsIGxvZyB9ID0gb3B0aW9uc1xyXG4gIGNvbnN0IHdlYnVpOiBTbm93THVtYVdlYlVpID0gY3JlYXRlU25vd0x1bWFXZWJVaSh7IHBvcnQsIHBhc3N3b3JkOiBvcHRpb25zLnBhc3N3b3JkIH0pXHJcbiAgLyoqIFx1NjNEMlx1NEVGNlx1ODFFQVx1NURGMVx1NTQyRlx1NTJBOFx1NzY4NFx1OEZEQlx1N0EwQlx1RkYxQm51bGwgPSBcdTRFMERcdTY2MkZcdTYyMTFcdTRFRUNcdTU0MkZcdTUyQThcdTc2ODRcdUZGMENcdTYyMTZcdTgwMDVcdTVERjJcdTdFQ0ZcdTkwMDBcdTUxRkFcdTRFODZcdTMwMDIgKi9cclxuICBsZXQgY2hpbGQ6IENoaWxkUHJvY2VzcyB8IG51bGwgPSBudWxsXHJcbiAgLyoqIFx1NkI2M1x1NTcyOFx1NTQyRlx1NTJBOFx1NEUyRFx1NzY4NFx1OTBBM1x1NEUwMFx1NkIyMVx1OEMwM1x1NzUyOFx1RkYwOFx1OEZERVx1NzBCOVx1NjMwOVx1OTRBRVx1NjVGNlx1NTkwRFx1NzUyOFx1NUI4M1x1RkYwQ1x1NEUwRFx1OTFDRFx1NTkwRCBzcGF3blx1RkYwOVx1MzAwMiAqL1xyXG4gIGxldCBwZW5kaW5nOiBQcm9taXNlPFNub3dMdW1hUmVzdWx0PiB8IG51bGwgPSBudWxsXHJcbiAgLyoqIFx1NjcwMFx1OEZEMVx1NEUwMFx1NkIyMVx1NjNBNVx1NTE2NVx1NzY4NFx1N0VEM1x1OEJCQVx1MzAwMiAqL1xyXG4gIGxldCBsYXN0QXR0YWNoOiBBdHRhY2hSZXN1bHQgPSB7IGF0OiAwLCBvazogZmFsc2UsIG1lc3NhZ2U6ICcnIH1cclxuICAvKiogXHU4QkE0XHU0RTBEXHU1MUZBXHU1M0Y3XHUzMDAxXHU5NzYwXHU0RThCXHU1NDBFXHU2ODM4XHU1QkY5XHU2MjREXHU2M0E1XHU1MTY1XHU3Njg0XHU4RkRCXHU3QTBCXHVGRjA4XHU1RjUzXHU1MjREXHU2M0E1XHU1MTY1XHU2RDQxXHU3QTBCXHU0RTBEXHU0RjFBXHU0RUE3XHU3NTFGXHVGRjBDXHU3NTU5XHU3RUQ5IE9uZUJvdCBcdThGREVcdTYzQTVcdTVDNDJcdTYzQTVcdTRFMEFcdTU0MEVcdTc2ODRcdTY4MzhcdTVCRjlcdUZGMDlcdTMwMDIgKi9cclxuICBsZXQgcGVuZGluZ1ZlcmlmeTogbnVtYmVyIHwgbnVsbCA9IG51bGxcclxuICAvKiogXHU2NzJDXHU2QjIxXHU3NTMxXHU2MjExXHU0RUVDXHU2M0E1XHU1MTY1XHU3Njg0XHU5MEEzXHU0RTJBXHU4RkRCXHU3QTBCXHU1M0Y3XHVGRjA4XHU1MjA3XHU2MzYyXHU1MkE5XHU3NDA2XHU1M0Y3XHUzMDAxXHU2NEE0XHU5NTAwXHU2M0E1XHU1MTY1XHU2NUY2XHU3NTI4XHVGRjA5XHUzMDAyICovXHJcbiAgbGV0IGxhc3RJbmplY3RlZFBpZDogbnVtYmVyIHwgbnVsbCA9IG51bGxcclxuICAvKiogXHU3RjEzXHU1QjU4XHU5MUNDXHU3Njg0XHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU2NjM1XHU3OUYwXHVGRjA4L3N0YXR1cyBcdTY2MkZcdTU0MENcdTZCNjVcdTYyRkNcdTc2ODRcdUZGMENcdTUzRUFcdTgwRkRcdThCRkJcdTdGMTNcdTVCNThcdUZGMDlcdTMwMDIgKi9cclxuICBsZXQgYm90Tmlja25hbWUgPSAnJ1xyXG4gIC8qKiBcdThGRDlcdTRFMkFcdTY2MzVcdTc5RjBcdTVCRjlcdTVFOTRcdTc2ODRcdTY2MkZcdTU0RUFcdTRFMkFcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdUZGMUJcdTYzNjJcdTRFODZcdTUzRjdcdTVDMzFcdTRGNUNcdTVFOUZcdTY1RTdcdTY2MzVcdTc5RjBcdTMwMDIgKi9cclxuICBsZXQgYm90Tmlja25hbWVGb3IgPSAnJ1xyXG4gIC8qKiBcdTRFMEFcdTRFMDBcdTZCMjFcdTY4MzhcdTVCRjlcdThGREJcdTdBMEJcdTUyMTdcdTg4NjhcdTc2ODRcdTY1RjZcdTk1RjRcdUZGMDhcdTVCRjlcdThEMjZcdTgyODJcdTZENDFcdTc1MjhcdUZGMDlcdTMwMDIgKi9cclxuICBsZXQgbGFzdFJlY29uY2lsZUF0ID0gMFxyXG5cclxuICAvKipcclxuICAgKiBcdTRFQ0VcdThGREJcdTdBMEJcdTUyMTdcdTg4NjhcdTkxQ0NcdThCQTRcdTRFMDBcdTkwNERcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTc2ODRcdTY2MzVcdTc5RjBcdUZGMENcdTUxOTlcdThGREJcdTdGMTNcdTVCNThcdTMwMDJcclxuICAgKiBAcGFyYW0gbGlzdCBTbm93THVtYSBcdTc3MEJcdTUyMzBcdTc2ODQgUVEgXHU4RkRCXHU3QTBCXHU1MjE3XHU4ODY4XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gcmVtZW1iZXJCb3ROaWNrbmFtZShsaXN0OiBTbm93THVtYVByb2Nlc3NbXSk6IHZvaWQge1xyXG4gICAgY29uc3QgYm90ID0gYm90UVEoKVxyXG4gICAgaWYgKGJvdE5pY2tuYW1lRm9yICE9PSBib3QpIHtcclxuICAgICAgYm90Tmlja25hbWUgPSAnJ1xyXG4gICAgICBib3ROaWNrbmFtZUZvciA9IGJvdFxyXG4gICAgfVxyXG4gICAgY29uc3QgZm91bmQgPSBsaXN0LmZpbmQoKGl0ZW0pID0+IGl0ZW0udWluID09PSBib3QgJiYgaXRlbS5uaWNrbmFtZSlcclxuICAgIGlmIChmb3VuZCkgYm90Tmlja25hbWUgPSBmb3VuZC5uaWNrbmFtZVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU2M0QyXHU0RUY2XHU1NDJGXHU1MkE4XHU3Njg0XHU5MEEzXHU0RTJBXHU4RkRCXHU3QTBCXHU4RkQ4XHU2RDNCXHU3NzQwXHU1NDE3XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU4RkRCXHU3QTBCXHU1QjU4XHU1NzI4XHU0RTE0XHU2Q0ExXHU5MDAwXHU1MUZBXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gYWxpdmUoKTogYm9vbGVhbiB7XHJcbiAgICByZXR1cm4gQm9vbGVhbihjaGlsZCAmJiBjaGlsZC5leGl0Q29kZSA9PT0gbnVsbCAmJiAhY2hpbGQua2lsbGVkKVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU3RjUxXHU1MTczXHU3QUVGXHU1M0UzL1x1NjNBNVx1NTNFM1x1NjcwOVx1NkNBMVx1NjcwOVx1NTRDRFx1NUU5NFx1RkYwOFx1ODBGRFx1NTRDRFx1NUU5NCA9IFx1NURGMlx1N0VDRlx1NjcwOVx1NUI5RVx1NEY4Qlx1NTcyOFx1OEREMVx1RkYwQ1x1NTIyQlx1OEQ3N1x1N0IyQ1x1NEU4Q1x1NEUyQVx1RkYwOVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjYyRlx1NTQyNlx1NURGMlx1NTcyOFx1OEZEMFx1ODg0Q1x1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIHByb2JlTGlzdGVuaW5nKCk6IFByb21pc2U8Ym9vbGVhbj4ge1xyXG4gICAgaWYgKGF3YWl0IGdhdGV3YXlIZWFsdGh5KGVuZHBvaW50KCkpKSByZXR1cm4gdHJ1ZVxyXG4gICAgY29uc3QgdGFyZ2V0ID0gZW5kcG9pbnRIb3N0UG9ydChlbmRwb2ludCgpLmh0dHBVcmwpID8/IGVuZHBvaW50SG9zdFBvcnQoZW5kcG9pbnQoKS53c1VybClcclxuICAgIHJldHVybiB0YXJnZXQgPyBwb3J0T3Blbih0YXJnZXQpIDogZmFsc2VcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NjI3RVx1NTFGQVx1NTM2MFx1Nzc0MFx1NjNBN1x1NTIzNlx1NTNGMFx1N0FFRlx1NTNFM1x1MzAwMVx1NEUxNFx1Nzg2RVx1NUI5RVx1NjYyRlx1OTE0RFx1N0Y2RVx1NzZFRVx1NUY1NVx1OTFDQ1x1OTBBM1x1NEVGRCBTbm93THVtYSBcdTc2ODRcdThGREJcdTdBMEJcdUZGMDhcdTkxQ0RcdTdGNkVcdTVCQzZcdTc4MDFcdTY1RjZcdTg5ODFcdTUxNDhcdTUwNUNcdTYzODlcdTVCODNcdUZGMDlcdTMwMDJcclxuICAgKiBcdTUzRUFcdThCQTRcdThERUZcdTVGODRcdTU3MjggU25vd0x1bWEgXHU3NkVFXHU1RjU1XHU0RTBCXHU3Njg0XHU4RkRCXHU3QTBCXHVGRjFBXHU1MjJCXHU3Njg0XHU3QTBCXHU1RThGXHU1MzYwXHU3NzQwXHU4RkQ5XHU0RTJBXHU3QUVGXHU1M0UzXHU1QzMxXHU0RTBEXHU1MkE4XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU4RkRCXHU3QTBCXHU1M0Y3XHVGRjFCXHU2MjdFXHU0RTBEXHU1MjMwXHU3RUQ5IDBcdTMwMDJcclxuICAgKi9cclxuICBhc3luYyBmdW5jdGlvbiBmaW5kUnVubmluZ1BpZCgpOiBQcm9taXNlPG51bWJlcj4ge1xyXG4gICAgY29uc3QgaW5zdCA9IGRldGVjdEluc3RhbGwoZGlyKCkpXHJcbiAgICBpZiAoIWluc3QuaW5zdGFsbGVkKSByZXR1cm4gMFxyXG4gICAgY29uc3Qgb3V0ID0gYXdhaXQgbmV3IFByb21pc2U8c3RyaW5nPigocmVzb2x2ZSkgPT4ge1xyXG4gICAgICBleGVjRmlsZSgnbmV0c3RhdCcsIFsnLWFubycsICctcCcsICdUQ1AnXSwgeyB3aW5kb3dzSGlkZTogdHJ1ZSB9LCAoZXJyb3IsIHN0ZG91dCkgPT5cclxuICAgICAgICByZXNvbHZlKFN0cmluZyhzdGRvdXQgfHwgJycpKSxcclxuICAgICAgKVxyXG4gICAgfSlcclxuICAgIGNvbnN0IGxpbmUgPSBvdXRcclxuICAgICAgLnNwbGl0KC9cXHI/XFxuLylcclxuICAgICAgLmZpbmQoKGl0ZW0pID0+IG5ldyBSZWdFeHAoYDEyN1xcXFwuMFxcXFwuMFxcXFwuMToke3BvcnQoKX1cXFxccytcXFxcUytcXFxccytMSVNURU5JTkdgKS50ZXN0KGl0ZW0pKVxyXG4gICAgY29uc3QgcGlkID0gTnVtYmVyKGxpbmUgPyBsaW5lLnRyaW0oKS5zcGxpdCgvXFxzKy8pLnBvcCgpIDogMClcclxuICAgIGlmICghcGlkKSByZXR1cm4gMFxyXG4gICAgY29uc3QgZXhlUGF0aCA9IGF3YWl0IG5ldyBQcm9taXNlPHN0cmluZz4oKHJlc29sdmUpID0+IHtcclxuICAgICAgZXhlY0ZpbGUoXHJcbiAgICAgICAgJ3Bvd2Vyc2hlbGwuZXhlJyxcclxuICAgICAgICBbJy1Ob1Byb2ZpbGUnLCAnLU5vbkludGVyYWN0aXZlJywgJy1Db21tYW5kJywgYChHZXQtUHJvY2VzcyAtSWQgJHtwaWR9KS5QYXRoYF0sXHJcbiAgICAgICAgeyB3aW5kb3dzSGlkZTogdHJ1ZSB9LFxyXG4gICAgICAgIChlcnJvciwgc3Rkb3V0KSA9PiByZXNvbHZlKFN0cmluZyhzdGRvdXQgfHwgJycpLnRyaW0oKSksXHJcbiAgICAgIClcclxuICAgIH0pXHJcbiAgICByZXR1cm4gZXhlUGF0aC50b0xvd2VyQ2FzZSgpLnN0YXJ0c1dpdGgoaW5zdC5kaXIudG9Mb3dlckNhc2UoKSkgPyBwaWQgOiAwXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTgxRUFcdTYxMDhcdTMwMENcdTYzRDJcdTRFRjZcdTkxNERcdTdGNkVcdTkxQ0NcdTZDQTFcdTY3MDlcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQzZcdTc4MDFcdTMwMDFcdTRGNDYgU25vd0x1bWEgXHU4RkQ4XHU3NTU5XHU3NzQwXHU2NUU3XHU1MUVEXHU2MzZFXHUzMDBEXHUzMDAyXHJcbiAgICogXHU1MTc4XHU1NzhCXHU1NzNBXHU2NjZGXHVGRjFBXHU2M0QyXHU0RUY2XHU2NTcwXHU2MzZFXHU3NkVFXHU1RjU1XHU4OEFCXHU2RTA1XHU3QTdBIC8gXHU5MUNEXHU4OEM1XHVGRjBDXHU0RjQ2IFNub3dMdW1hIFx1NkNBMVx1OTFDRFx1ODhDNVx1RkYwQ1x1NUI4M1x1NzY4NCBjb25maWcvd2VidWkuanNvbiBcdThGRDhcdTU3MjhcdTMwMDJcclxuICAgKiBcdTY1RTdcdTVCQzZcdTc4MDFcdTZDQTFcdTU3MzBcdTY1QjlcdTYyN0VcdTU2REVcdTY3NjVcdUZGMENcdTUzRUFcdTgwRkRcdTUwNUNcdTYzODlcdTZCNjNcdTU3MjhcdThGRDBcdTg4NENcdTc2ODRcdTVCOUVcdTRGOEJcdTMwMDFcdTUyMjBcdTYzODlcdTUxRURcdTYzNkVcdUZGMENcdTUxOERcdTc1MUZcdTYyMTBcdTRFMDBcdTRFMkFcdTY1QjBcdTVCQzZcdTc4MDFcdTVCNThcdThGREJcdTkxNERcdTdGNkVcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY2MkZcdTU0MjZcdTUwNUFcdTRFODZcdTgxRUFcdTYxMDhcdTMwMDJcclxuICAgKi9cclxuICBhc3luYyBmdW5jdGlvbiBoZWFsTWlzc2luZ1Bhc3N3b3JkKCk6IFByb21pc2U8Ym9vbGVhbj4ge1xyXG4gICAgaWYgKG9wdGlvbnMucGFzc3dvcmQoKSkgcmV0dXJuIGZhbHNlXHJcbiAgICBjb25zdCBpbnN0ID0gZGV0ZWN0SW5zdGFsbChkaXIoKSlcclxuICAgIGlmICghaW5zdC5pbnN0YWxsZWQpIHJldHVybiBmYWxzZVxyXG4gICAgY29uc3QgY3JlZGVudGlhbEZpbGUgPSBqb2luKGluc3QuZGlyLCAnY29uZmlnJywgJ3dlYnVpLmpzb24nKVxyXG4gICAgaWYgKCFleGlzdHNTeW5jKGNyZWRlbnRpYWxGaWxlKSkgcmV0dXJuIGZhbHNlXHJcbiAgICAvLyBcdTUxRURcdTYzNkVcdTUzRUFcdTU3MjhcdTU0MkZcdTUyQThcdTY1RjZcdThCRkJcdTUzRDZcdUZGMUFcdTRFMERcdTkxQ0RcdTU0MkZcdTVDMzFcdTYzNjJcdTRFMERcdTYzODlcdTVCQzZcdTc4MDFcdUZGMENcdTYyNDBcdTRFRTVcdTUxNDhcdTYyOEFcdTZCNjNcdTU3MjhcdThGRDBcdTg4NENcdTc2ODRcdTVCOUVcdTRGOEJcdTUwNUNcdTYzODlcclxuICAgIGlmIChjaGlsZCkge1xyXG4gICAgICB0cnkge1xyXG4gICAgICAgIGNoaWxkLmtpbGwoKVxyXG4gICAgICB9IGNhdGNoIHtcclxuICAgICAgICAvLyBcdTVERjJcdTdFQ0ZcdTkwMDBcdTRFODZcclxuICAgICAgfVxyXG4gICAgfSBlbHNlIGlmIChhd2FpdCB3ZWJ1aS5ydW5uaW5nKCkpIHtcclxuICAgICAgY29uc3QgcGlkID0gYXdhaXQgZmluZFJ1bm5pbmdQaWQoKVxyXG4gICAgICBpZiAoIXBpZCkgcmV0dXJuIGZhbHNlIC8vIFx1N0FFRlx1NTNFM1x1ODhBQlx1NTIyQlx1NzY4NFx1N0EwQlx1NUU4Rlx1NTM2MFx1Nzc0MFx1RkYwQ1x1NTIyQlx1NEU3MVx1NTJBOFxyXG4gICAgICB0cnkge1xyXG4gICAgICAgIHByb2Nlc3Mua2lsbChwaWQpXHJcbiAgICAgIH0gY2F0Y2ggKGVycm9yKSB7XHJcbiAgICAgICAgbG9nLndhcm4oYFx1ODFFQVx1NjEwOFx1NjNBN1x1NTIzNlx1NTNGMFx1NUJDNlx1NzgwMVx1NTkzMVx1OEQyNVx1RkYxQVx1NTA1Q1x1NEUwRFx1NjM4OSBTbm93THVtYVx1RkYwOCR7KGVycm9yIGFzIEVycm9yKS5tZXNzYWdlfVx1RkYwOWApXHJcbiAgICAgICAgcmV0dXJuIGZhbHNlXHJcbiAgICAgIH1cclxuICAgIH1cclxuICAgIGZvciAobGV0IGkgPSAwOyBpIDwgMjAgJiYgKGF3YWl0IHdlYnVpLnJ1bm5pbmcoKSk7IGkgKz0gMSkgYXdhaXQgc2xlZXAoNTAwKVxyXG4gICAgdHJ5IHtcclxuICAgICAgdW5saW5rU3luYyhjcmVkZW50aWFsRmlsZSlcclxuICAgIH0gY2F0Y2gge1xyXG4gICAgICAvLyBcdTUyMjBcdTRFMERcdTYzODlcdTVDMzFcdTdFRTdcdTdFRURcdTc1MUZcdTYyMTBcdTVCQzZcdTc4MDFcdUZGMENcdTRFMEJcdTZCMjFcdTU0MkZcdTUyQThcdTUzRUZcdTgwRkRcdTRFQ0RcdTcxMzZcdTc2N0JcdTVGNTVcdTRFMERcdTRFMEFcclxuICAgIH1cclxuICAgIG9wdGlvbnMuc2F2ZVBhc3N3b3JkKGdlbmVyYXRlUGFzc3dvcmQoKSwgdHJ1ZSlcclxuICAgIHdlYnVpLnJlc2V0VG9rZW4oKVxyXG4gICAgbG9nLmluZm8oJ1x1OTE0RFx1N0Y2RVx1OTFDQ1x1NkNBMVx1NjcwOVx1NjNBN1x1NTIzNlx1NTNGMFx1NUJDNlx1NzgwMVx1RkYxQVx1NURGMlx1NTIyMFx1OTY2NCBTbm93THVtYSBcdTY1RTdcdTUxRURcdTYzNkVcdTVFNzZcdTc1MUZcdTYyMTBcdTY1QjBcdTVCQzZcdTc4MDFcdUZGMENcdTkxQ0RcdTU0MkYgU25vd0x1bWEgXHU1NDBFXHU3NTFGXHU2NTQ4JylcclxuICAgIHJldHVybiB0cnVlXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdThCQjBcdTRFMDBcdTY3NjFcdTYzQTVcdTUxNjVcdTdFRDNcdThCQkFcdTMwMDJcclxuICAgKiBAcGFyYW0gb2sgXHU2MjEwXHU1MjlGXHU0RTBFXHU1NDI2XHUzMDAyXHJcbiAgICogQHBhcmFtIG1lc3NhZ2UgXHU4QkY0XHU2NjBFXHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU3RUQzXHU4QkJBXHVGRjA4XHU1NDBDXHU2NUY2XHU1MTk5XHU4RkRCIGxhc3RBdHRhY2hcdUZGMDlcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiByZWNvcmQob2s6IGJvb2xlYW4sIG1lc3NhZ2U6IHN0cmluZyk6IEF0dGFjaFJlc3VsdCB7XHJcbiAgICBsYXN0QXR0YWNoID0geyBhdDogRGF0ZS5ub3coKSwgb2ssIG1lc3NhZ2UgfVxyXG4gICAgaWYgKG9rKSBsb2cuaW5mbyhtZXNzYWdlKVxyXG4gICAgZWxzZSBsb2cud2FybihtZXNzYWdlKVxyXG4gICAgcmV0dXJuIGxhc3RBdHRhY2hcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NzcxRlx1NkI2M1x1NjJDOVx1OEQ3N1x1OEZEQlx1N0EwQlx1RkYxQVx1NjhDMFx1NkQ0Qlx1NzZFRVx1NUY1NSBcdTIxOTIgXHU5MDdGXHU1RjAwXHU1REYyXHU2NzA5XHU1QjlFXHU0RjhCIFx1MjE5MiBzcGF3biBcdTIxOTIgXHU3QjQ5XHU2M0E3XHU1MjM2XHU1M0YwXHU1NkRFXHU4QkREXHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU1NDJGXHU1MkE4XHU3RUQzXHU2NzlDXHUzMDAyXHJcbiAgICovXHJcbiAgYXN5bmMgZnVuY3Rpb24gbGF1bmNoKCk6IFByb21pc2U8U25vd0x1bWFSZXN1bHQ+IHtcclxuICAgIGNvbnN0IGluc3QgPSBkZXRlY3RJbnN0YWxsKGRpcigpKVxyXG4gICAgaWYgKCFpbnN0Lmluc3RhbGxlZCkge1xyXG4gICAgICBsb2cud2FybihgXHU0RTBEXHU4MEZEXHU1NDJGXHU1MkE4IFNub3dMdW1hXHVGRjFBJHtpbnN0LnJlYXNvbn1gKVxyXG4gICAgICByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6IGluc3QucmVhc29uIH1cclxuICAgIH1cclxuICAgIC8vIFx1NjNEMlx1NEVGNlx1NjU3MFx1NjM2RVx1ODhBQlx1NkUwNVx1OEZDN1x1MzAwMVNub3dMdW1hIFx1OEZEOFx1NzU1OVx1Nzc0MFx1NjVFN1x1NTFFRFx1NjM2RVx1RkYxQVx1NTE0OFx1NzUyOFx1NjVCMFx1NUJDNlx1NzgwMVx1NjZGRlx1NjM4OVx1RkYwQ1x1NTQyNlx1NTIxOVx1NjJGRlx1N0E3QVx1NUJDNlx1NzgwMVx1NzY3Qlx1NUY1NVx1NEUwRFx1NEUwQVxyXG4gICAgYXdhaXQgaGVhbE1pc3NpbmdQYXNzd29yZCgpXHJcbiAgICAvLyBcdTYzQTdcdTUyMzZcdTUzRjBcdTU3MjhcdTMwMDFcdTYyMTZcdTgwMDUgT25lQm90IFx1N0FFRlx1NTNFM1x1NTcyOFx1RkYwQ1x1OTBGRFx1OEJGNFx1NjYwRVx1NURGMlx1N0VDRlx1NjcwOVx1NEUwMFx1NEUyQVx1NUI5RVx1NEY4Qlx1RkYxQVx1N0VERFx1NEUwRFx1NTE4RFx1OEQ3N1x1N0IyQ1x1NEU4Q1x1NEUyQVx1RkYwOFx1NEYxQVx1NjJBMlx1N0FFRlx1NTNFM1x1RkYwOVxyXG4gICAgaWYgKChhd2FpdCB3ZWJ1aS5ydW5uaW5nKCkpIHx8IChhd2FpdCBwcm9iZUxpc3RlbmluZygpKSkge1xyXG4gICAgICBsb2cuaW5mbygnU25vd0x1bWEgXHU1REYyXHU3RUNGXHU1NzI4XHU4RkQwXHU4ODRDXHVGRjBDXHU0RTBEXHU1MThEXHU1NDJGXHU1MkE4XHU3QjJDXHU0RThDXHU0RTJBXHU1QjlFXHU0RjhCJylcclxuICAgICAgcmV0dXJuIHsgb2s6IHRydWUsIG1lc3NhZ2U6ICdTbm93THVtYSBcdTVERjJcdTdFQ0ZcdTU3MjhcdThGRDBcdTg4NEMnIH1cclxuICAgIH1cclxuICAgIC8vIFx1NjVCMFx1OEZEQlx1N0EwQlx1OEQ3N1x1Njc2NVx1NTQwRVx1NjVFN1x1NzY4NFx1NjNBNVx1NTE2NVx1OTBGRFx1NEUwRFx1NTcyOFx1NEU4Nlx1RkYwQ1x1NjNBNVx1NTE2NVx1N0VEM1x1OEJCQVx1NEY1Q1x1NUU5Rlx1RkYxQlx1NURGMlx1N0VDRlx1NTcyOFx1OEREMVx1NzY4NFx1NjBDNVx1NTFCNVx1NEUwRFx1NTJBOFxyXG4gICAgbGFzdEF0dGFjaCA9IHsgYXQ6IDAsIG9rOiBmYWxzZSwgbWVzc2FnZTogJycgfVxyXG4gICAgbGFzdEluamVjdGVkUGlkID0gbnVsbFxyXG4gICAgcGVuZGluZ1ZlcmlmeSA9IG51bGxcclxuICAgIGNvbnN0IGV4ZSA9IGluc3Qubm9kZUV4ZSB8fCBwcm9jZXNzLmV4ZWNQYXRoXHJcbiAgICBjb25zdCBlbnY6IE5vZGVKUy5Qcm9jZXNzRW52ID0geyAuLi5wcm9jZXNzLmVudiwgU05PV0xVTUFfSE9PS19BVVRPTE9BRDogJzAnLCBTTk9XTFVNQV9VUERBVEVfQ0hFQ0s6ICcwJyB9XHJcbiAgICBkZWxldGUgZW52LlNOT1dMVU1BX0hPT0tfQVVUT0xPQURfQUxMXHJcbiAgICBkZWxldGUgZW52LkVMRUNUUk9OX1JVTl9BU19OT0RFXHJcbiAgICBkZWxldGUgZW52Lk5PREVfT1BUSU9OU1xyXG4gICAgZGVsZXRlIGVudi5TTk9XTFVNQV9XRUJVSV9CT09UU1RSQVBfUEFTU1dPUkRcclxuICAgIC8vIFx1NkNBMVx1NUUyNlx1ODFFQVx1NURGMVx1NzY4NCBub2RlLmV4ZVx1RkYxQVx1NzUyOFx1NUJCRlx1NEUzQlx1OEZEQlx1N0EwQlx1NzY4NCBOb2RlIFx1OEQ3N1x1Njc2NVx1RkYwOEVsZWN0cm9uIFx1NUJCRlx1NEUzQlx1ODk4MVx1OTc2MFx1OEZEOVx1NEUyQVx1NUYwMFx1NTE3M1x1NUY1M1x1NjY2RVx1OTAxQSBOb2RlIFx1OEREMVx1RkYwOVxyXG4gICAgaWYgKCFpbnN0Lm5vZGVFeGUpIGVudi5FTEVDVFJPTl9SVU5fQVNfTk9ERSA9ICcxJ1xyXG4gICAgLy8gXHU2M0E3XHU1MjM2XHU1M0YwXHU1QkM2XHU3ODAxXHU1MTY4XHU4MUVBXHU1MkE4XHVGRjFBXHU4RkQ4XHU2Q0ExXHU2NzA5XHU1MUVEXHU2MzZFXHU2NTg3XHU0RUY2XHVGRjA4XHU3QjJDXHU0RTAwXHU2QjIxXHU1NDJGXHU1MkE4IC8gXHU1MjFBXHU5MUNEXHU3RjZFXHVGRjA5XHU2NUY2XHVGRjBDXHU3NTMxXHU2M0QyXHU0RUY2XHU3NTFGXHU2MjEwXHU1RjNBXHU1QkM2XHU3ODAxXHU0RUE0XHU3RUQ5IFNub3dMdW1hIFx1NUY1M1x1NTIxRFx1NTlDQlx1NUJDNlx1NzgwMVxyXG4gICAgaWYgKCFleGlzdHNTeW5jKGpvaW4oaW5zdC5kaXIsICdjb25maWcnLCAnd2VidWkuanNvbicpKSkge1xyXG4gICAgICBsZXQgcHcgPSBvcHRpb25zLnBhc3N3b3JkKClcclxuICAgICAgaWYgKCFwdykge1xyXG4gICAgICAgIHB3ID0gZ2VuZXJhdGVQYXNzd29yZCgpXHJcbiAgICAgICAgb3B0aW9ucy5zYXZlUGFzc3dvcmQocHcsIHRydWUpXHJcbiAgICAgICAgbG9nLmluZm8oJ1x1NURGMlx1NEUzQSBTbm93THVtYSBcdTYzQTdcdTUyMzZcdTUzRjBcdTgxRUFcdTUyQThcdTc1MUZcdTYyMTBcdTVCQzZcdTc4MDEnKVxyXG4gICAgICB9XHJcbiAgICAgIGVudi5TTk9XTFVNQV9XRUJVSV9CT09UU1RSQVBfUEFTU1dPUkQgPSBwd1xyXG4gICAgfVxyXG4gICAgbGV0IHByb2M6IENoaWxkUHJvY2Vzc1xyXG4gICAgdHJ5IHtcclxuICAgICAgcHJvYyA9IHNwYXduKGV4ZSwgWycuL2luZGV4Lm1qcyddLCB7XHJcbiAgICAgICAgY3dkOiBpbnN0LmRpcixcclxuICAgICAgICBlbnYsXHJcbiAgICAgICAgd2luZG93c0hpZGU6IHRydWUsXHJcbiAgICAgICAgZGV0YWNoZWQ6IGZhbHNlLFxyXG4gICAgICAgIHN0ZGlvOiBbJ2lnbm9yZScsICdwaXBlJywgJ3BpcGUnXSxcclxuICAgICAgfSlcclxuICAgIH0gY2F0Y2ggKGVycm9yKSB7XHJcbiAgICAgIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogYFx1NTQyRlx1NTJBOFx1NTkzMVx1OEQyNVx1RkYxQSR7KGVycm9yIGFzIEVycm9yKS5tZXNzYWdlfWAgfVxyXG4gICAgfVxyXG4gICAgY2hpbGQgPSBwcm9jXHJcbiAgICAvLyBcdTYzNjJcdThGREJcdTdBMEJcdTRFODZcdUZGMENcdTY1RTcgdG9rZW4gXHU0RTAwXHU1RjhCXHU0RjVDXHU1RTlGXHJcbiAgICB3ZWJ1aS5yZXNldFRva2VuKClcclxuICAgIC8qKlxyXG4gICAgICogXHU4RjZDXHU1M0QxXHU1QjUwXHU4RkRCXHU3QTBCXHU4RjkzXHU1MUZBXHVGRjFBXHU1M0VBXHU3NTU5XHU2MzkyXHU5NjlDXHU5NzAwXHU4OTgxXHU3Njg0XHU1NDRBXHU4QjY2XHU0RTBFXHU1MTczXHU5NTJFXHU3MkI2XHU2MDAxXHVGRjFCXHU1MUVEXHU2MzZFXHUzMDAxXHU4MDRBXHU1OTI5XHU2NjBFXHU3RUM2XHU1NDhDXHU0RjhCXHU4ODRDXHU3RURGXHU4QkExXHU0RTBEXHU4RkRCXHU2NUU1XHU1RkQ3XHUzMDAyXHJcbiAgICAgKiBAcGFyYW0gY2h1bmsgXHU0RTAwXHU2QkI1XHU4RjkzXHU1MUZBXHUzMDAyXHJcbiAgICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICAgICAqL1xyXG4gICAgY29uc3QgcmVsYXkgPSAoY2h1bms6IEJ1ZmZlcik6IHZvaWQgPT4ge1xyXG4gICAgICBmb3IgKGNvbnN0IGxpbmUgb2YgY2h1bmsudG9TdHJpbmcoJ3V0ZjgnKS5zcGxpdCgvXFxyP1xcbi8pKSB7XHJcbiAgICAgICAgY29uc3QgdGV4dCA9IGxpbmUudHJpbSgpXHJcbiAgICAgICAgaWYgKCF0ZXh0KSBjb250aW51ZVxyXG4gICAgICAgIGlmICgvXHU1QkM2XHU3ODAxfHBhc3N3b3JkfGNyZWRlbnRpYWx8XHU1MUVEXHU2MzZFfHRva2VuL2kudGVzdCh0ZXh0KSkgY29udGludWVcclxuICAgICAgICBpZiAodGV4dC5pbmNsdWRlcygnW0V2ZW50XScpIHx8IHRleHQuaW5jbHVkZXMoJ1tCcmlkZ2UuQWN0aW9uXScpKSBjb250aW51ZVxyXG4gICAgICAgIC8vIFx1NzY3RFx1NTQwRFx1NTM1NVx1RkYxQVx1NTQ0QVx1OEI2Ni9cdTk1MTlcdThCRUZcdTMwMDFcdTYzQTVcdTUxNjVcdTZENDFcdTdBMEJcdTMwMDFPbmVCb3QgXHU3MkI2XHU2MDAxXHU0RTBFXHU1NDJGXHU1MkE4XHU2ODA3XHU4QkIwXHVGRjFCXHU4MDU0XHU3Q0ZCXHU0RUJBXHU3RjEzXHU1QjU4XHU3QjQ5XHU0RjhCXHU4ODRDXHU3RURGXHU4QkExXHU3NkY0XHU2M0E1XHU0RTIyXHU2Mzg5XHUzMDAyXHJcbiAgICAgICAgaWYgKHRleHQuaW5jbHVkZXMoJ3JrZXlzIGxvYWRlZCcpKSBjb250aW51ZVxyXG4gICAgICAgIGNvbnN0IGltcG9ydGFudCA9IFJFTEFZX0tFRVAudGVzdCh0ZXh0KSB8fCBSRUxBWV9XQVJNVVBfRkFJTEVELnRlc3QodGV4dClcclxuICAgICAgICBpZiAoIWltcG9ydGFudCkgY29udGludWVcclxuICAgICAgICBjb25zdCBjdXQgPSB0ZXh0LnNsaWNlKDAsIDQwMClcclxuICAgICAgICAvLyBcdTYyOEEgU25vd0x1bWEgXHU4MUVBXHU1RTI2XHU3Njg0XHU3RUE3XHU1MjJCXHU1RTI2XHU4RkM3XHU2NzY1XHVGRjBDXHU5NzYyXHU2NzdGXHU2MzA5XHU3RUE3XHU1MjJCXHU4RkM3XHU2RUU0XHU2NUY2XHU1NDRBXHU4QjY2XHU0RTBEXHU0RjFBXHU4OEFCIGRlYnVnIFx1NkRGOVx1NkNBMVx1MzAwMlxyXG4gICAgICAgIGlmICgvXFxiKEVSUk9SfEZBVEFMKVxcYi8udGVzdCh0ZXh0KSkgbG9nLmVycm9yKGN1dClcclxuICAgICAgICBlbHNlIGlmICgvXFxiV0FSTlxcYi8udGVzdCh0ZXh0KSkgbG9nLndhcm4oY3V0KVxyXG4gICAgICAgIGVsc2UgbG9nLmRlYnVnKGN1dClcclxuICAgICAgfVxyXG4gICAgfVxyXG4gICAgcHJvYy5zdGRvdXQ/Lm9uKCdkYXRhJywgcmVsYXkpXHJcbiAgICBwcm9jLnN0ZGVycj8ub24oJ2RhdGEnLCByZWxheSlcclxuICAgIHByb2Mub24oJ2V4aXQnLCAoY29kZSkgPT4ge1xyXG4gICAgICBsb2cud2FybihgU25vd0x1bWEgXHU5MDAwXHU1MUZBXHU0RTg2XHVGRjA4Y29kZSAke2NvZGV9XHVGRjA5YClcclxuICAgICAgaWYgKGNoaWxkID09PSBwcm9jKSBjaGlsZCA9IG51bGxcclxuICAgIH0pXHJcbiAgICBwcm9jLm9uKCdlcnJvcicsIChlcnJvcikgPT4ge1xyXG4gICAgICBsb2cud2FybignXHU1NDJGXHU1MkE4IFNub3dMdW1hIFx1NTFGQVx1OTUxOVx1RkYxQScsIGVycm9yLm1lc3NhZ2UpXHJcbiAgICAgIGlmIChjaGlsZCA9PT0gcHJvYykgY2hpbGQgPSBudWxsXHJcbiAgICB9KVxyXG4gICAgbG9nLmluZm8oYFx1NURGMlx1NTcyOFx1NTQwRVx1NTNGMFx1NTQyRlx1NTJBOCBTbm93THVtYVx1RkYwOHBpZCAke3Byb2MucGlkID8/ICc/J31cdUZGMDlgKVxyXG5cclxuICAgIGZvciAobGV0IHdhaXRlZCA9IDA7IHdhaXRlZCA8IFNUQVJUX1RJTUVPVVQ7IHdhaXRlZCArPSBTVEFSVF9JTlRFUlZBTCkge1xyXG4gICAgICBhd2FpdCBzbGVlcChTVEFSVF9JTlRFUlZBTClcclxuICAgICAgaWYgKGF3YWl0IHdlYnVpLnJ1bm5pbmcoKSkge1xyXG4gICAgICAgIGxvZy5pbmZvKGBTbm93THVtYSBcdTYzQTdcdTUyMzZcdTUzRjBcdTVERjJcdTU0MkZcdTUyQThcdUZGMDgke3dlYnVpLmJhc2UoKX1cdUZGMDlgKVxyXG4gICAgICAgIC8vIFx1NTIxQVx1NTQyRlx1NTJBOFx1NjVGNlx1NUJDNlx1NzgwMVx1NjYyRlx1NjNEMlx1NEVGNlx1ODFFQVx1NURGMVx1NEVBNFx1OEZDN1x1NTNCQlx1NzY4NFx1RkYwQ1x1NzY3Qlx1NUY1NVx1NEUwMFx1NkIyMVx1NUZDNVx1NjIxMFx1RkYxQlx1NEU0Qlx1NTQwRVx1OTc2Mlx1Njc3Rlx1NUMzMVx1ODBGRFx1NjYzRVx1NzkzQVx1NTFDNlx1Nzg2RVx1NzJCNlx1NjAwMVxyXG4gICAgICAgIHZvaWQgd2VidWkubG9naW4oKS5jYXRjaCgoKSA9PiB7fSlcclxuICAgICAgICByZXR1cm4geyBvazogdHJ1ZSwgbWVzc2FnZTogJ1x1NURGMlx1NTQyRlx1NTJBOCcgfVxyXG4gICAgICB9XHJcbiAgICAgIGlmICghYWxpdmUoKSkgcmV0dXJuIHsgb2s6IGZhbHNlLCBtZXNzYWdlOiAnU25vd0x1bWEgXHU1NDJGXHU1MkE4XHU1NDBFXHU5QTZDXHU0RTBBXHU5MDAwXHU1MUZBXHU0RTg2XHVGRjA4XHU3NzBCXHU2NUU1XHU1RkQ3XHU5MUNDXHU3Njg0IHNub3dsdW1hIFx1NkJCNVx1RkYwOScgfVxyXG4gICAgfVxyXG4gICAgcmV0dXJuIHsgb2s6IGZhbHNlLCBtZXNzYWdlOiAnXHU3QjQ5XHU0RTg2IDIwIFx1NzlEMlx1NjNBN1x1NTIzNlx1NTNGMFx1OEZEOFx1NkNBMVx1OEQ3N1x1Njc2NVx1RkYwOFx1NzcwQlx1NjVFNVx1NUZEN1x1OTFDQ1x1NzY4NCBzbm93bHVtYSBcdTZCQjVcdUZGMDknIH1cclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NTQyRlx1NTJBOFx1NEUwMFx1NkIyMVx1RkYwOFx1OEZERVx1NzBCOVx1NTkwRFx1NzUyOFx1NTQwQ1x1NEUwMFx1NEUyQSBQcm9taXNlXHVGRjA5XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU1NDJGXHU1MkE4XHU3RUQzXHU2NzlDXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gc3RhcnRPbmNlKCk6IFByb21pc2U8U25vd0x1bWFSZXN1bHQ+IHtcclxuICAgIGlmICghcGVuZGluZykge1xyXG4gICAgICBwZW5kaW5nID0gbGF1bmNoKCkuZmluYWxseSgoKSA9PiB7XHJcbiAgICAgICAgcGVuZGluZyA9IG51bGxcclxuICAgICAgfSlcclxuICAgIH1cclxuICAgIHJldHVybiBwZW5kaW5nXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdThGRDlcdTRFMkFcdThGREJcdTdBMEJcdThGRDhcdTU3MjhcdTRFMERcdTU3MjhcdUZGMDhcdTUyMjRcdTY1QUQgUVEgXHU2NjJGXHU1NDI2XHU4OEFCXHU1MTczXHU2Mzg5XHVGRjFCXHU0RTBEXHU0RjlEXHU4RDU2IFNub3dMdW1hIFx1NjNBN1x1NTIzNlx1NTNGMFx1NzY3Qlx1NUY1NVx1RkYwOVx1MzAwMlxyXG4gICAqIEBwYXJhbSBwaWQgXHU4RkRCXHU3QTBCXHU1M0Y3XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU4RkRCXHU3QTBCXHU1QjU4XHU1NzI4XHVGRjA4XHU1NDJCXHU2NUUwXHU2NzQzXHU5NjUwXHU2N0U1XHU4QkUyXHVGRjBDXHU5MEEzXHU0RTVGXHU4QkY0XHU2NjBFXHU1QjgzXHU4RkQ4XHU2RDNCXHU3NzQwXHVGRjA5XHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gcGlkQWxpdmUocGlkOiBudW1iZXIpOiBib29sZWFuIHtcclxuICAgIHRyeSB7XHJcbiAgICAgIHByb2Nlc3Mua2lsbChwaWQsIDApXHJcbiAgICAgIHJldHVybiB0cnVlXHJcbiAgICB9IGNhdGNoIChlcnJvcikge1xyXG4gICAgICAvLyBFU1JDSCA9IFx1OEZEQlx1N0EwQlx1NEUwRFx1NUI1OFx1NTcyOFx1RkYxQkVQRVJNID0gXHU4RkRCXHU3QTBCXHU1NzI4XHU0RjQ2XHU2Q0ExXHU2NzQzXHU5NjUwXHVGRjBDXHU0RUNEXHU3MTM2XHU3Qjk3XHU2RDNCXHU3NzQwXHJcbiAgICAgIHJldHVybiAoZXJyb3IgYXMgTm9kZUpTLkVycm5vRXhjZXB0aW9uKS5jb2RlID09PSAnRVBFUk0nXHJcbiAgICB9XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTU0MEVcdTUzRjBcdTVCRjlcdThEMjZcdUZGMUFcdThCQTlcdTMwMENRUSBcdTVERjJcdTYzQTVcdTUxNjVcdTMwMERcdThEREZcdTRFMEFcdTc3MUZcdTVCOUVcdTcyQjZcdTYwMDFcdUZGMDhcdTUzRUFcdThCQjBcdTcyQjZcdTYwMDFcdTdGRkJcdThGNkNcdUZGMENcdTRFMERcdTUyMzdcdTY1RjZcdTk1RjRcdTdFQkZcdUZGMDlcdTMwMDJcclxuICAgKiBAcGFyYW0gcnVubmluZyBcdTVGNTNcdTUyNERcdTYzQTJcdTZENEJcdTUyMzBcdTc2ODQgU25vd0x1bWEgXHU4RkQwXHU4ODRDXHU3MkI2XHU2MDAxXHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICovXHJcbiAgYXN5bmMgZnVuY3Rpb24gcmVjb25jaWxlQXR0YWNoKHJ1bm5pbmc6IGJvb2xlYW4pOiBQcm9taXNlPHZvaWQ+IHtcclxuICAgIGlmICghcnVubmluZykge1xyXG4gICAgICAvLyBTbm93THVtYSBcdTZDQTFcdTRFODZcdUZGMENcdTZDRThcdTUxNjVcdTk2OEZcdTVCODNcdTRFMDBcdThENzdcdTZDQTFcdUZGMUFcdTY1RTdcdTdFRDNcdThCQkFcdTMwMDFcdThGREJcdTdBMEJcdTUzRjdcdTMwMDFcdTVGODVcdTY4MzhcdTVCRjlcdTRFMDBcdTVGOEJcdTRGNUNcdTVFOUZcclxuICAgICAgaWYgKGxhc3RBdHRhY2gub2spIHtcclxuICAgICAgICBsYXN0QXR0YWNoID0geyBhdDogMCwgb2s6IGZhbHNlLCBtZXNzYWdlOiAnJyB9XHJcbiAgICAgICAgbG9nLmluZm8oJ1Nub3dMdW1hIFx1NURGMlx1NTA1Q1x1NkI2Mlx1RkYwQ1x1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1NzY4NFx1NjNBNVx1NTE2NVx1NEUwMFx1NUU3Nlx1NTkzMVx1NjU0OCcpXHJcbiAgICAgIH1cclxuICAgICAgbGFzdEluamVjdGVkUGlkID0gbnVsbFxyXG4gICAgICBwZW5kaW5nVmVyaWZ5ID0gbnVsbFxyXG4gICAgICByZXR1cm5cclxuICAgIH1cclxuICAgIC8vIFx1N0IyQ1x1NEUwMFx1OTA1M1x1RkYwOFx1NEUwRFx1OTcwMFx1ODk4MVx1NjNBN1x1NTIzNlx1NTNGMFx1NzY3Qlx1NUY1NVx1RkYwOVx1RkYxQVx1NjIxMVx1NEVFQ1x1NkNFOFx1NTE2NVx1OEZDN1x1NzY4NFx1OTBBM1x1NEUyQSBRUSBcdThGREJcdTdBMEJcdTZDQTFcdTRFODZcdUZGMENcdTZDRThcdTUxNjVcdTRFMDBcdTVCOUFcdThEREZcdTc3NDBcdTZDQTFcdTRFODZcclxuICAgIGlmIChsYXN0SW5qZWN0ZWRQaWQgIT09IG51bGwgJiYgIXBpZEFsaXZlKGxhc3RJbmplY3RlZFBpZCkpIHtcclxuICAgICAgY29uc3QgcGlkID0gbGFzdEluamVjdGVkUGlkXHJcbiAgICAgIGxhc3RBdHRhY2ggPSB7IGF0OiAwLCBvazogZmFsc2UsIG1lc3NhZ2U6ICcnIH1cclxuICAgICAgbGFzdEluamVjdGVkUGlkID0gbnVsbFxyXG4gICAgICBpZiAocGVuZGluZ1ZlcmlmeSA9PT0gcGlkKSBwZW5kaW5nVmVyaWZ5ID0gbnVsbFxyXG4gICAgICBsb2cuaW5mbyhgXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU3Njg0IFFRIFx1OEZEQlx1N0EwQlx1RkYwOHBpZCAke3BpZH1cdUZGMDlcdTVERjJcdTkwMDBcdTUxRkFcdUZGMENcdTYzQTVcdTUxNjVcdTcyQjZcdTYwMDFcdTVERjJcdTY2RjRcdTZCNjNcdTRFM0FcdTY3MkFcdTYzQTVcdTUxNjVgKVxyXG4gICAgICByZXR1cm5cclxuICAgIH1cclxuICAgIC8vIFx1NUY4NVx1NjgzOFx1NUJGOVx1NzY4NFx1OEZEQlx1N0EwQlx1NEU1Rlx1NkNBMVx1NEU4Nlx1RkYxQVx1NkNBMVx1NjcwOSBob29rIFx1NTNFRlx1NjgzOFx1NUJGOVx1RkYwQ1x1NjI0Qlx1NjdDNFx1NEUwMFx1OEQ3N1x1NEY1Q1x1NUU5RlxyXG4gICAgaWYgKHBlbmRpbmdWZXJpZnkgIT09IG51bGwgJiYgIXBpZEFsaXZlKHBlbmRpbmdWZXJpZnkpKSBwZW5kaW5nVmVyaWZ5ID0gbnVsbFxyXG4gICAgLy8gXHU3QjJDXHU0RThDXHU5MDUzXHU5NzAwXHU4OTgxXHU3NjdCXHU1RjU1XHVGRjFBXHU2Q0ExIHRva2VuIFx1NjVGNlx1OERGM1x1OEZDN1x1OEZEQlx1N0EwQlx1NjgzOFx1NUJGOVx1RkYwQ1x1N0VERFx1NEUwRFx1NEUzQVx1NEU4Nlx1NUJGOVx1OEQyNlx1NTNCQlx1NjI1MyAvYXBpL2xvZ2luXHJcbiAgICBpZiAoIXdlYnVpLmhhc1Rva2VuKCkpIHJldHVyblxyXG4gICAgaWYgKERhdGUubm93KCkgLSBsYXN0UmVjb25jaWxlQXQgPCBSRUNPTkNJTEVfSU5URVJWQUwpIHJldHVyblxyXG4gICAgbGFzdFJlY29uY2lsZUF0ID0gRGF0ZS5ub3coKVxyXG4gICAgLy8gXHU1MjFBXHU2M0E1XHU1MTY1XHU2MjEwXHU1MjlGXHU3Njg0XHU1MUUwXHU3OUQyXHU1MTg1IGhvb2sgXHU4RkRFXHU2M0E1XHU1M0VGXHU4MEZEXHU4RkQ4XHU2Q0ExXHU1RUZBXHU1OTdEXHVGRjBDXHU4RkQ5XHU2NzFGXHU5NUY0XHU1M0VBXHU4ODY1XHU0RTBEXHU0RjVDXHU1RTlGXHJcbiAgICBjb25zdCBpbkdyYWNlID0gbGFzdEF0dGFjaC5vayAmJiBEYXRlLm5vdygpIC0gbGFzdEF0dGFjaC5hdCA8IFJFQ09OQ0lMRV9HUkFDRVxyXG4gICAgbGV0IGxpc3Q6IFNub3dMdW1hUHJvY2Vzc1tdXHJcbiAgICB0cnkge1xyXG4gICAgICBsaXN0ID0gYXdhaXQgd2VidWkucHJvY2Vzc2VzKClcclxuICAgIH0gY2F0Y2gge1xyXG4gICAgICAvLyBcdTYzQTdcdTUyMzZcdTUzRjBcdThGRDlcdThGNkVcdTZDQTFcdTU2REVcdThCRERcdUZGMUFcdTRGRERcdTYzMDFcdTczQjBcdTcyQjZcdUZGMENcdTRFMEJcdTRFMDBcdThGNkVcdTUxOERcdTVCRjlcclxuICAgICAgcmV0dXJuXHJcbiAgICB9XHJcbiAgICByZW1lbWJlckJvdE5pY2tuYW1lKGxpc3QpXHJcbiAgICBjb25zdCBib3QgPSBib3RRUSgpXHJcbiAgICAvKipcclxuICAgICAqIFx1OEZEOVx1NEUyQVx1OEZEQlx1N0EwQlx1NjYyRlx1NEUwRFx1NjYyRlx1NjIxMVx1NEVFQ1x1NkNFOFx1NTE2NVx1NzY4NFx1RkYwOFx1NjcyQ1x1NkIyMVx1OEJCMFx1NUY1NVx1NjIxNlx1NUY4NVx1NjgzOFx1NUJGOVx1NzY4NFx1RkYwOVx1MzAwMlx1NTIyQlx1NEVCQVx1NjI0Qlx1NTJBOFx1NjNBNVx1NTE2NVx1NzY4NFx1OEZEQlx1N0EwQlx1NEUwMFx1NUY4Qlx1NEUwRFx1NzhCMFx1MzAwMlxyXG4gICAgICogQHBhcmFtIGl0ZW0gXHU4RkRCXHU3QTBCXHUzMDAyXHJcbiAgICAgKiBAcmV0dXJucyBcdTY2MkYgPSBcdTUzRUZcdTRFRTVcdTYzMDlcdTVCRjlcdThEMjZcdTdFRDNcdThCQkFcdTU5MDRcdTc0MDZcdTMwMDJcclxuICAgICAqL1xyXG4gICAgY29uc3Qgb3VycyA9IChpdGVtOiBTbm93THVtYVByb2Nlc3MpOiBib29sZWFuID0+IGl0ZW0ucGlkID09PSBsYXN0SW5qZWN0ZWRQaWQgfHwgaXRlbS5waWQgPT09IHBlbmRpbmdWZXJpZnlcclxuICAgIC8vIFx1OEVBQlx1NEVGRFx1NURGMlx1Nzg2RVx1OEJBNFx1NEUxNFx1NEUwRFx1NjYyRlx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1RkYxQVx1N0FDQlx1NTIzQlx1NjRBNFx1OTUwMFx1MzAwMlx1NEUzQlx1NEVCQVx1NzY4NFx1NEUzQlx1NTNGN1x1N0VERFx1NEUwRFx1ODBGRFx1NzU1OVx1NTcyOCBob29rIFx1NEUwQVx1RkYwOFx1ODlDMVx1NjU4N1x1NEVGNlx1NTkzNFx1NzY4NFx1Nzg2Q1x1N0VBNlx1Njc1Rlx1RkYwOVxyXG4gICAgY29uc3QgaW1wb3N0b3IgPSBsaXN0LmZpbmQoXHJcbiAgICAgIChpdGVtKSA9PiBvdXJzKGl0ZW0pICYmIGl0ZW0uaW5qZWN0ZWQgJiYgYm90ICE9PSAnJyAmJiBpdGVtLnVpbiAhPT0gJycgJiYgaXRlbS51aW4gIT09IGJvdCxcclxuICAgIClcclxuICAgIGlmIChpbXBvc3Rvcikge1xyXG4gICAgICBjb25zdCBwaWQgPSBpbXBvc3Rvci5waWRcclxuICAgICAgbGV0IHVuZG9uZSA9IGZhbHNlXHJcbiAgICAgIHRyeSB7XHJcbiAgICAgICAgdW5kb25lID0gKGF3YWl0IHdlYnVpLnVubG9hZChwaWQpKS5va1xyXG4gICAgICB9IGNhdGNoIChlcnJvcikge1xyXG4gICAgICAgIGxvZy53YXJuKGBcdTY0QTRcdTk1MDAgcGlkICR7cGlkfSBcdTc2ODRcdTZDRThcdTUxNjVcdTUxRkFcdTk1MTlcdUZGMUEkeyhlcnJvciBhcyBFcnJvcikubWVzc2FnZX1gKVxyXG4gICAgICB9XHJcbiAgICAgIGlmICh1bmRvbmUpIHtcclxuICAgICAgICBsYXN0QXR0YWNoID0ge1xyXG4gICAgICAgICAgYXQ6IERhdGUubm93KCksXHJcbiAgICAgICAgICBvazogZmFsc2UsXHJcbiAgICAgICAgICBtZXNzYWdlOiBgcGlkICR7cGlkfSBcdTc2N0JcdTVGNTVcdTc2ODRcdTY2MkYgJHtpbXBvc3Rvci51aW59XHVGRjBDXHU0RTBEXHU2NjJGXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3ICR7Ym90fVx1RkYwQ1x1NURGMlx1NjRBNFx1OTUwMFx1NjNBNVx1NTE2NWAsXHJcbiAgICAgICAgfVxyXG4gICAgICAgIGxhc3RJbmplY3RlZFBpZCA9IG51bGxcclxuICAgICAgICBwZW5kaW5nVmVyaWZ5ID0gbnVsbFxyXG4gICAgICAgIGxvZy53YXJuKGxhc3RBdHRhY2gubWVzc2FnZSlcclxuICAgICAgfSBlbHNlIHtcclxuICAgICAgICAvLyBcdTY0QTRcdTRFMERcdTYzODlcdTVDMzFcdTYzMDlcdTY3MkFcdTYzQTVcdTUxNjVcdTU5MDRcdTc0MDZcdUZGMENcdTRFMEJcdTRFMDBcdThGNkVcdTYzQTVcdTc3NDBcdTY0QTRcdUZGMUFcdTUyMkJcdThCQTlcdTk1MTlcdThCRUZcdThEMjZcdTUzRjdcdTRFMDBcdTc2RjRcdTYzMDJcdTU3MjggaG9vayBcdTRFMEFcclxuICAgICAgICBsYXN0QXR0YWNoID0geyBhdDogMCwgb2s6IGZhbHNlLCBtZXNzYWdlOiAnJyB9XHJcbiAgICAgICAgbG9nLndhcm4oYHBpZCAke3BpZH0gXHU3NjdCXHU1RjU1XHU3Njg0XHU2NjJGICR7aW1wb3N0b3IudWlufVx1RkYwQ1x1NEUwRFx1NjYyRlx1NjczQVx1NTY2OFx1NEVCQVx1NTNGNyAke2JvdH1cdUZGMENcdTRGNDZcdTY0QTRcdTk1MDBcdTZDRThcdTUxNjVcdTU5MzFcdThEMjVcdUZGMENcdTRFMEJcdTRFMDBcdThGNkVcdTkxQ0RcdThCRDVgKVxyXG4gICAgICB9XHJcbiAgICAgIHJldHVyblxyXG4gICAgfVxyXG4gICAgLy8gXHU1M0VBXHU4QkE0XHUzMDBDXHU4RDI2XHU1M0Y3XHU3ODZFXHU4QkE0XHU2NjJGXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHUzMDBEXHU3Njg0XHU4RkRCXHU3QTBCXHVGRjFCXHU4QkE0XHU0RTBEXHU1MUZBXHU1M0Y3XHU3Njg0XHU3RUREXHU0RTBEXHU1MzQ3XHU3RUE3XHU2MjEwXHU1REYyXHU2M0E1XHU1MTY1XHJcbiAgICBjb25zdCBtaW5lID0gbGlzdC5maW5kKChpdGVtKSA9PiBpdGVtLmluamVjdGVkICYmIGl0ZW0uY29ubmVjdGVkICYmIGJvdCAhPT0gJycgJiYgaXRlbS51aW4gPT09IGJvdClcclxuICAgIC8vIFx1NjIxMVx1NEVFQ1x1NkNFOFx1NTE2NVx1NzY4NFx1OEZEQlx1N0EwQlx1OEZEOFx1NTcyOFx1MzAwMVx1OEZERVx1NjNBNVx1NEU1Rlx1NkI2M1x1NUUzOFx1RkYwQ1x1NTNFQVx1NjYyRiBTbm93THVtYSBcdThGRDhcdTZDQTFcdTYyQTVcdTUxRkFcdThEMjZcdTUzRjdcdUZGMUFcdTRGRERcdTYzMDFcdTVGODVcdTY4MzhcdTVCRjlcdUZGMENcdTY1RTJcdTRFMERcdTUzNDdcdTdFQTdcdTRFNUZcdTRFMERcdTRGNUNcdTVFOUZcclxuICAgIGNvbnN0IHVucmVzb2x2ZWQgPVxyXG4gICAgICBwZW5kaW5nVmVyaWZ5ICE9PSBudWxsICYmXHJcbiAgICAgIGxpc3Quc29tZSgoaXRlbSkgPT4gaXRlbS5waWQgPT09IHBlbmRpbmdWZXJpZnkgJiYgaXRlbS5pbmplY3RlZCAmJiBpdGVtLmNvbm5lY3RlZCAmJiBpdGVtLnVpbiA9PT0gJycpXHJcbiAgICBpZiAobWluZSkge1xyXG4gICAgICBsYXN0SW5qZWN0ZWRQaWQgPSBtaW5lLnBpZFxyXG4gICAgICBpZiAoIWxhc3RBdHRhY2gub2spIHtcclxuICAgICAgICBsYXN0QXR0YWNoID0geyBhdDogRGF0ZS5ub3coKSwgb2s6IHRydWUsIG1lc3NhZ2U6IGBcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdUZGMDhwaWQgJHttaW5lLnBpZH1cdUZGMDlcdTVERjJcdTYzQTVcdTUxNjVgIH1cclxuICAgICAgICBsb2cuaW5mbyhgXHU1M0QxXHU3M0IwXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU1REYyXHU2M0E1XHU1MTY1XHVGRjA4cGlkICR7bWluZS5waWR9XHVGRjA5XHVGRjBDXHU2M0E1XHU1MTY1XHU3MkI2XHU2MDAxXHU1REYyXHU2NkY0XHU2QjYzYClcclxuICAgICAgfVxyXG4gICAgfSBlbHNlIGlmIChsYXN0QXR0YWNoLm9rICYmICFpbkdyYWNlICYmICF1bnJlc29sdmVkKSB7XHJcbiAgICAgIGxhc3RBdHRhY2ggPSB7IGF0OiAwLCBvazogZmFsc2UsIG1lc3NhZ2U6ICcnIH1cclxuICAgICAgLy8gaG9vayBcdThGRDhcdTU3MjhcdTc2ODRcdTRGRERcdTc1NTlcdThGREJcdTdBMEJcdTUzRjdcdUZGMDhcdTY0QTRcdTk1MDBcdTY1RjZcdTc1MjhcdUZGMDlcdUZGMENob29rIFx1NkNBMVx1NEU4Nlx1NzY4NFx1NEUyMlx1NjM4OVx1RkYxQlx1NjgzOFx1NUJGOVx1NjI0Qlx1NjdDNFx1NTNFQVx1NTcyOCBob29rIFx1NkNBMVx1NEU4Nlx1NjVGNlx1NEY1Q1x1NUU5RlxyXG4gICAgICBjb25zdCBob29rZWQgPSBsYXN0SW5qZWN0ZWRQaWQgIT09IG51bGwgJiYgbGlzdC5zb21lKChpdGVtKSA9PiBpdGVtLnBpZCA9PT0gbGFzdEluamVjdGVkUGlkICYmIGl0ZW0uaW5qZWN0ZWQpXHJcbiAgICAgIGlmICghaG9va2VkKSBsYXN0SW5qZWN0ZWRQaWQgPSBudWxsXHJcbiAgICAgIGlmIChwZW5kaW5nVmVyaWZ5ICE9PSBudWxsICYmICFsaXN0LnNvbWUoKGl0ZW0pID0+IGl0ZW0ucGlkID09PSBwZW5kaW5nVmVyaWZ5ICYmIGl0ZW0uaW5qZWN0ZWQpKSB7XHJcbiAgICAgICAgcGVuZGluZ1ZlcmlmeSA9IG51bGxcclxuICAgICAgfVxyXG4gICAgICBsb2cuaW5mbygnXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU3Njg0XHU2M0E1XHU1MTY1XHU1REYyXHU1OTMxXHU2NTQ4XHVGRjA4XHU4RkRCXHU3QTBCXHU0RTBEXHU1NzI4XHU2MjE2IGhvb2sgXHU4OEFCXHU2NEE0XHU5NTAwXHVGRjA5XHVGRjBDXHU2M0E1XHU1MTY1XHU3MkI2XHU2MDAxXHU1REYyXHU2NkY0XHU2QjYzXHU0RTNBXHU2NzJBXHU2M0E1XHU1MTY1JylcclxuICAgIH1cclxuICB9XHJcblxyXG4gIHJldHVybiB7XHJcbiAgICBhc3luYyBydW5uaW5nKCk6IFByb21pc2U8Ym9vbGVhbj4ge1xyXG4gICAgICByZXR1cm4gYWxpdmUoKSB8fCAoYXdhaXQgd2VidWkucnVubmluZygpKSB8fCAoYXdhaXQgcHJvYmVMaXN0ZW5pbmcoKSlcclxuICAgIH0sXHJcbiAgICBpc1N0YXJ0aW5nKCk6IGJvb2xlYW4ge1xyXG4gICAgICByZXR1cm4gcGVuZGluZyAhPT0gbnVsbFxyXG4gICAgfSxcclxuICAgIHN0YXJ0OiBzdGFydE9uY2UsXHJcbiAgICBwcm9jZXNzZXMoKTogUHJvbWlzZTxTbm93THVtYVByb2Nlc3NbXT4ge1xyXG4gICAgICByZXR1cm4gd2VidWkucHJvY2Vzc2VzKCkudGhlbigobGlzdCkgPT4ge1xyXG4gICAgICAgIHJlbWVtYmVyQm90Tmlja25hbWUobGlzdClcclxuICAgICAgICByZXR1cm4gbGlzdFxyXG4gICAgICB9KVxyXG4gICAgfSxcclxuICAgIHJlZnJlc2hQcm9jZXNzKHBpZDogbnVtYmVyKTogUHJvbWlzZTxTbm93THVtYVByb2Nlc3MgfCBudWxsPiB7XHJcbiAgICAgIHJldHVybiB3ZWJ1aS5yZWZyZXNoUHJvY2VzcyhwaWQpLnRoZW4oKHByb2MpID0+IHtcclxuICAgICAgICBpZiAocHJvYykgcmVtZW1iZXJCb3ROaWNrbmFtZShbcHJvY10pXHJcbiAgICAgICAgcmV0dXJuIHByb2NcclxuICAgICAgfSlcclxuICAgIH0sXHJcbiAgICBhc3luYyBhdHRhY2hCb3QocGlkPzogbnVtYmVyKTogUHJvbWlzZTxBdHRhY2hSZXN1bHQ+IHtcclxuICAgICAgY29uc3QgYm90ID0gYm90UVEoKVxyXG4gICAgICBpZiAoIWJvdCkgcmV0dXJuIHJlY29yZChmYWxzZSwgJ1x1OEZEOFx1NkNBMVx1NTg2Qlx1NjczQVx1NTY2OFx1NEVCQSBRUSBcdTUzRjcnKVxyXG4gICAgICAvLyBcdThCRkJcdThGREJcdTdBMEJcdTUyMTdcdTg4NjhcdTVGQzVcdTk4N0JcdTk3NjBcdTYzQTdcdTUyMzZcdTUzRjBcdUZGMUFcdTVCODNcdTZDQTFcdTU3MjhcdThERDFcdTY1RjZcdTUxNDhcdTdFRDlcdTUxRkFcdTY2MEVcdTc4NkVcdTUzOUZcdTU2RTBcdUZGMENcdTUyMkJcdTYyOEEgZmV0Y2ggXHU3Njg0XHU1RTk1XHU1QzQyXHU2MkE1XHU5NTE5XHU3NkY0XHU2M0E1XHU3NTI5XHU3RUQ5XHU0RTNCXHU0RUJBXHJcbiAgICAgIGlmICghKGF3YWl0IHdlYnVpLnJ1bm5pbmcoKSkpIHtcclxuICAgICAgICByZXR1cm4gcmVjb3JkKFxyXG4gICAgICAgICAgZmFsc2UsXHJcbiAgICAgICAgICBwZW5kaW5nID8gJ1Nub3dMdW1hIFx1NkI2M1x1NTcyOFx1NTQyRlx1NTJBOFx1RkYxQVx1N0I0OVx1NjNBN1x1NTIzNlx1NTNGMFx1OEQ3N1x1Njc2NVx1NTE4RFx1NjNBNVx1NTE2NScgOiAnU25vd0x1bWEgXHU2NzJBXHU1NDJGXHU1MkE4XHVGRjFBXHU1MTQ4XHU1NDJGXHU1MkE4IFNub3dMdW1hIFx1NTE4RFx1NjNBNVx1NTE2NScsXHJcbiAgICAgICAgKVxyXG4gICAgICB9XHJcbiAgICAgIGxldCBsaXN0OiBTbm93THVtYVByb2Nlc3NbXVxyXG4gICAgICB0cnkge1xyXG4gICAgICAgIGxpc3QgPSBhd2FpdCB3ZWJ1aS5wcm9jZXNzZXMoKVxyXG4gICAgICB9IGNhdGNoIChlcnJvcikge1xyXG4gICAgICAgIHJldHVybiByZWNvcmQoZmFsc2UsIGBcdThCRkJcdTRFMERcdTUyMzAgUVEgXHU4RkRCXHU3QTBCXHU1MjE3XHU4ODY4XHVGRjFBJHtkZXNjcmliZVByb2Nlc3NMaXN0RXJyb3IoZXJyb3IpfWApXHJcbiAgICAgIH1cclxuICAgICAgLy8gU25vd0x1bWEgXHU3Njg0XHU4RDI2XHU1M0Y3XHU3RjEzXHU1QjU4XHU1M0VBXHU1NzI4XHU1QjgzXHU4MUVBXHU1REYxXHU4OUM5XHU1Rjk3XHUzMDBDXHU4MTBGXHUzMDBEXHU2NUY2XHU2MjREXHU1MjM3XHU2NUIwXHVGRjFBUVEgXHU5MDAwXHU1MUZBXHU1MThEXHU3NjdCXHU1RjU1XHU1NDBFXHU1M0VGXHU4MEZEXHU0RTAwXHU3NkY0XHU3RUQ5XHU2NUU3XHU3Njg0IG51bGxcdTMwMDJcclxuICAgICAgLy8gXHU2Q0ExXHU4QkE0XHU1MUZBXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHUzMDAxXHU1M0M4XHU2NzA5XHU4QkE0XHU0RTBEXHU1MUZBXHU1M0Y3XHU3Njg0XHU4RkRCXHU3QTBCXHU2NUY2XHVGRjBDXHU1MTQ4XHU4QkE5XHU2M0E3XHU1MjM2XHU1M0YwXHU5MDEwXHU0RTJBXHU5MUNEXHU2NUIwXHU2M0EyXHU2RDRCXHVGRjBDXHU1MThEXHU2MzExXHUzMDAyXHJcbiAgICAgIGlmICghbGlzdC5zb21lKChpdGVtKSA9PiBpdGVtLnVpbiA9PT0gYm90KSAmJiBsaXN0LnNvbWUoKGl0ZW0pID0+ICFpdGVtLnVpbikpIHtcclxuICAgICAgICBsaXN0ID0gYXdhaXQgUHJvbWlzZS5hbGwoXHJcbiAgICAgICAgICBsaXN0Lm1hcChhc3luYyAoaXRlbSkgPT4ge1xyXG4gICAgICAgICAgICBpZiAoaXRlbS51aW4pIHJldHVybiBpdGVtXHJcbiAgICAgICAgICAgIHRyeSB7XHJcbiAgICAgICAgICAgICAgcmV0dXJuIChhd2FpdCB3ZWJ1aS5yZWZyZXNoUHJvY2VzcyhpdGVtLnBpZCkpID8/IGl0ZW1cclxuICAgICAgICAgICAgfSBjYXRjaCB7XHJcbiAgICAgICAgICAgICAgcmV0dXJuIGl0ZW1cclxuICAgICAgICAgICAgfVxyXG4gICAgICAgICAgfSksXHJcbiAgICAgICAgKVxyXG4gICAgICB9XHJcbiAgICAgIGxldCBwcm9jOiBTbm93THVtYVByb2Nlc3MgfCBudWxsID0gbnVsbFxyXG4gICAgICBsZXQgcmVhc29uID0gJydcclxuICAgICAgaWYgKHR5cGVvZiBwaWQgPT09ICdudW1iZXInICYmIHBpZCA+IDApIHtcclxuICAgICAgICAvLyBcdTU0MTFcdTVCRkNcdTkwMTBcdTg4NENcdTYzQTVcdTUxNjVcdUZGMUFcdTUzRUFcdThCQTRcdTc1MjhcdTYyMzdcdTcwQjlcdTc2ODRcdTkwQTNcdTRFMDBcdTRFMkFcdThGREJcdTdBMEJcdUZGMENcdTRFMERcdTUxOERcdTYzMDlcdTUzRjdcdTkxQ0RcdTY1QjBcdTYzMTFcclxuICAgICAgICBjb25zdCBmb3VuZCA9IGxpc3QuZmluZCgoaXRlbSkgPT4gaXRlbS5waWQgPT09IHBpZClcclxuICAgICAgICBpZiAoIWZvdW5kKSByZXR1cm4gcmVjb3JkKGZhbHNlLCBgXHU4RkRCXHU3QTBCICR7cGlkfSBcdTVERjJcdTdFQ0ZcdTRFMERcdTU3MjhcdTRFODZcdUZGMENcdTUyMzdcdTY1QjBcdTUyMTdcdTg4NjhcdTUxOERcdThCRDVgKVxyXG4gICAgICAgIGlmICghZm91bmQudWluKSByZXR1cm4gcmVjb3JkKGZhbHNlLCAnXHU4RkQ5XHU0RTJBXHU4RkRCXHU3QTBCXHU4QkE0XHU0RTBEXHU1MUZBXHU3NjdCXHU1RjU1XHU3Njg0XHU1M0Y3XHVGRjFCXHU1MTQ4XHU3NjdCXHU1RjU1XHU1MkE5XHU3NDA2XHU1M0Y3XHVGRjBDXHU3QjQ5IFNub3dMdW1hIFx1OEJDNlx1NTIyQlx1NTQwRVx1NTE4RFx1OEJENScpXHJcbiAgICAgICAgaWYgKGZvdW5kLnVpbiAhPT0gYm90KSByZXR1cm4gcmVjb3JkKGZhbHNlLCBgXHU4RkQ5XHU0RTJBXHU4RkRCXHU3QTBCXHU3NjdCXHU1RjU1XHU3Njg0XHU2NjJGICR7Zm91bmQudWlufVx1RkYwQ1x1NEUwRFx1NjYyRlx1NTJBOVx1NzQwNlx1NTNGNyAke2JvdH1gKVxyXG4gICAgICAgIHByb2MgPSBmb3VuZFxyXG4gICAgICB9IGVsc2Uge1xyXG4gICAgICAgIGNvbnN0IHBpY2sgPSBwaWNrQm90UHJvY2VzcyhsaXN0LCBib3QpXHJcbiAgICAgICAgcHJvYyA9IHBpY2sucHJvY1xyXG4gICAgICAgIHJlYXNvbiA9IHBpY2sucmVhc29uXHJcbiAgICAgIH1cclxuICAgICAgaWYgKCFwcm9jKSByZXR1cm4gcmVjb3JkKGZhbHNlLCByZWFzb24pXHJcbiAgICAgIHJlbWVtYmVyQm90Tmlja25hbWUoW3Byb2NdKVxyXG4gICAgICAvLyBcdTU0MENcdTRFMDBcdTY1RjZcdTk1RjRcdTUzRUFcdTRGRERcdTc1NTlcdTRFMDBcdTRFMkFcdTYzQTVcdTUxNjVcdUZGMUFcdTYzQTVcdTUxNjVcdTUyNERcdTUxNDhcdTY0QTRcdTk1MDBcdTk2NjRcdTc2RUVcdTY4MDdcdThGREJcdTdBMEJcdTU5MTZcdTYyNDBcdTY3MDlcdTVERjJcdTYzQTVcdTUxNjVcdTc2ODRcdThGREJcdTdBMEJcclxuICAgICAgY29uc3Qgc3RhbGUgPSBuZXcgU2V0PG51bWJlcj4oKVxyXG4gICAgICBmb3IgKGNvbnN0IGl0ZW0gb2YgbGlzdCkge1xyXG4gICAgICAgIGlmICgoaXRlbS5pbmplY3RlZCB8fCBpdGVtLmNvbm5lY3RlZCkgJiYgaXRlbS5waWQgIT09IHByb2MucGlkKSBzdGFsZS5hZGQoaXRlbS5waWQpXHJcbiAgICAgIH1cclxuICAgICAgZm9yIChjb25zdCBvbGRQaWQgb2Ygc3RhbGUpIHtcclxuICAgICAgICB0cnkge1xyXG4gICAgICAgICAgY29uc3QgdW5kb25lID0gYXdhaXQgd2VidWkudW5sb2FkKG9sZFBpZClcclxuICAgICAgICAgIGlmICghdW5kb25lLm9rKSB7XHJcbiAgICAgICAgICAgIHJldHVybiByZWNvcmQoXHJcbiAgICAgICAgICAgICAgZmFsc2UsXHJcbiAgICAgICAgICAgICAgYFx1NTIwN1x1NjM2Mlx1NTJBOVx1NzQwNlx1NTNGN1x1NTkzMVx1OEQyNVx1RkYxQVx1NjRBNFx1OTUwMCBwaWQgJHtvbGRQaWR9IFx1NzY4NFx1NjNBNVx1NTE2NVx1NkNBMVx1NjIxMFx1NTI5Rlx1RkYwOCR7dW5kb25lLm1lc3NhZ2V9XHVGRjA5XHVGRjBDXHU2NzJDXHU2QjIxXHU2Q0ExXHU2NzA5XHU2M0E1XHU1MTY1XHU2NUIwXHU1M0Y3YCxcclxuICAgICAgICAgICAgKVxyXG4gICAgICAgICAgfVxyXG4gICAgICAgICAgaWYgKHBlbmRpbmdWZXJpZnkgPT09IG9sZFBpZCkgcGVuZGluZ1ZlcmlmeSA9IG51bGxcclxuICAgICAgICAgIGlmIChsYXN0SW5qZWN0ZWRQaWQgPT09IG9sZFBpZCkgbGFzdEluamVjdGVkUGlkID0gbnVsbFxyXG4gICAgICAgICAgbG9nLmluZm8oYFx1NTIwN1x1NjM2Mlx1NTJBOVx1NzQwNlx1NTNGN1x1RkYxQVx1NURGMlx1NjRBNFx1OTUwMCBwaWQgJHtvbGRQaWR9IFx1NzY4NFx1NjNBNVx1NTE2NWApXHJcbiAgICAgICAgfSBjYXRjaCAoZXJyb3IpIHtcclxuICAgICAgICAgIHJldHVybiByZWNvcmQoXHJcbiAgICAgICAgICAgIGZhbHNlLFxyXG4gICAgICAgICAgICBgXHU1MjA3XHU2MzYyXHU1MkE5XHU3NDA2XHU1M0Y3XHU1OTMxXHU4RDI1XHVGRjFBXHU2NEE0XHU5NTAwIHBpZCAke29sZFBpZH0gXHU3Njg0XHU2M0E1XHU1MTY1XHU1MUZBXHU5NTE5XHVGRjA4JHsoZXJyb3IgYXMgRXJyb3IpLm1lc3NhZ2V9XHVGRjA5XHVGRjBDXHU2NzJDXHU2QjIxXHU2Q0ExXHU2NzA5XHU2M0E1XHU1MTY1XHU2NUIwXHU1M0Y3YCxcclxuICAgICAgICAgIClcclxuICAgICAgICB9XHJcbiAgICAgIH1cclxuICAgICAgaWYgKHByb2MuaW5qZWN0ZWQgJiYgcHJvYy5jb25uZWN0ZWQpIHtcclxuICAgICAgICBsYXN0SW5qZWN0ZWRQaWQgPSBwcm9jLnBpZFxyXG4gICAgICAgIGxhc3RBdHRhY2ggPSB7IGF0OiBEYXRlLm5vdygpLCBvazogdHJ1ZSwgbWVzc2FnZTogYFx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1RkYwOHBpZCAke3Byb2MucGlkfVx1RkYwOVx1NURGMlx1NjNBNVx1NTE2NWAgfVxyXG4gICAgICAgIHJldHVybiBsYXN0QXR0YWNoXHJcbiAgICAgIH1cclxuICAgICAgdHJ5IHtcclxuICAgICAgICBjb25zdCByZXN1bHQgPSBhd2FpdCB3ZWJ1aS5sb2FkKHByb2MucGlkKVxyXG4gICAgICAgIGlmIChyZXN1bHQub2spIGxhc3RJbmplY3RlZFBpZCA9IHByb2MucGlkXHJcbiAgICAgICAgcmV0dXJuIHJlY29yZChyZXN1bHQub2ssIHJlc3VsdC5vayA/IGBcdTVERjJcdTYzQTVcdTUxNjUgUVEgXHU4RkRCXHU3QTBCXHVGRjA4cGlkICR7cHJvYy5waWR9XHVGRjA5YCA6IGBcdTYzQTVcdTUxNjVcdTU5MzFcdThEMjVcdUZGMUEke3Jlc3VsdC5tZXNzYWdlfWApXHJcbiAgICAgIH0gY2F0Y2ggKGVycm9yKSB7XHJcbiAgICAgICAgcmV0dXJuIHJlY29yZChmYWxzZSwgYFx1NjNBNVx1NTE2NVx1NTkzMVx1OEQyNVx1RkYxQSR7KGVycm9yIGFzIEVycm9yKS5tZXNzYWdlfWApXHJcbiAgICAgIH1cclxuICAgIH0sXHJcbiAgICBhc3luYyB1bmxvYWRMYXN0KHBpZD86IG51bWJlcik6IFByb21pc2U8U25vd0x1bWFSZXN1bHQ+IHtcclxuICAgICAgbGV0IHRhcmdldCA9IHR5cGVvZiBwaWQgPT09ICdudW1iZXInICYmIHBpZCA+IDAgPyBwaWQgOiBsYXN0SW5qZWN0ZWRQaWRcclxuICAgICAgaWYgKCF0YXJnZXQpIHtcclxuICAgICAgICAvLyBcdTZDQTFcdTY3MDlcdTY3MkNcdTZCMjFcdThCQjBcdTVGNTVcdUZGMDhcdTZCRDRcdTU5ODJcdTY2MkZcdTRFMEFcdTZCMjFcdTRGMUFcdThCRERcdTYzQTVcdTUxNjVcdTc2ODRcdUZGMDlcdUZGMUFcdTYzMDlcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTYyN0VcdTkwQTNcdTRFMkFcdTVERjJcdTYzQTVcdTUxNjVcdTc2ODRcdThGREJcdTdBMEJcclxuICAgICAgICB0cnkge1xyXG4gICAgICAgICAgY29uc3QgbGlzdCA9IGF3YWl0IHdlYnVpLnByb2Nlc3NlcygpXHJcbiAgICAgICAgICBjb25zdCBib3QgPSBib3RRUSgpXHJcbiAgICAgICAgICBjb25zdCBmb3VuZCA9IGxpc3QuZmluZCgoaXRlbSkgPT4gaXRlbS51aW4gPT09IGJvdCAmJiAoaXRlbS5pbmplY3RlZCB8fCBpdGVtLmNvbm5lY3RlZCkpXHJcbiAgICAgICAgICB0YXJnZXQgPSBmb3VuZD8ucGlkID8/IDBcclxuICAgICAgICB9IGNhdGNoIChlcnJvcikge1xyXG4gICAgICAgICAgcmV0dXJuIHsgb2s6IGZhbHNlLCBtZXNzYWdlOiBgXHU4QkZCXHU0RTBEXHU1MjMwIFFRIFx1OEZEQlx1N0EwQlx1NTIxN1x1ODg2OFx1RkYxQSR7ZGVzY3JpYmVQcm9jZXNzTGlzdEVycm9yKGVycm9yKX1gIH1cclxuICAgICAgICB9XHJcbiAgICAgIH1cclxuICAgICAgaWYgKCF0YXJnZXQpIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogJ1x1NkNBMVx1NjcwOVx1NTNFRlx1NjRBNFx1OTUwMFx1NzY4NFx1NjNBNVx1NTE2NVx1RkYxQVx1NTE0OFx1NTcyOFx1N0IyQyAzIFx1NkI2NVx1NjNBNVx1NTE2NVx1NTJBOVx1NzQwNlx1NTNGNycgfVxyXG4gICAgICB0cnkge1xyXG4gICAgICAgIGNvbnN0IHJlc3VsdCA9IGF3YWl0IHdlYnVpLnVubG9hZCh0YXJnZXQpXHJcbiAgICAgICAgaWYgKHJlc3VsdC5vaykge1xyXG4gICAgICAgICAgcGVuZGluZ1ZlcmlmeSA9IG51bGxcclxuICAgICAgICAgIGlmIChsYXN0SW5qZWN0ZWRQaWQgPT09IHRhcmdldCkgbGFzdEluamVjdGVkUGlkID0gbnVsbFxyXG4gICAgICAgICAgbGFzdEF0dGFjaCA9IHsgYXQ6IERhdGUubm93KCksIG9rOiBmYWxzZSwgbWVzc2FnZTogYFx1NURGMlx1NjRBNFx1OTUwMCBwaWQgJHt0YXJnZXR9IFx1NzY4NFx1NjNBNVx1NTE2NWAgfVxyXG4gICAgICAgICAgbG9nLmluZm8obGFzdEF0dGFjaC5tZXNzYWdlKVxyXG4gICAgICAgIH0gZWxzZSB7XHJcbiAgICAgICAgICBsb2cud2FybihgXHU2NEE0XHU5NTAwIHBpZCAke3RhcmdldH0gXHU3Njg0XHU2M0E1XHU1MTY1XHU1OTMxXHU4RDI1XHVGRjFBJHtyZXN1bHQubWVzc2FnZSB8fCAnXHU2NEE0XHU5NTAwXHU1OTMxXHU4RDI1J31gKVxyXG4gICAgICAgIH1cclxuICAgICAgICByZXR1cm4gcmVzdWx0XHJcbiAgICAgIH0gY2F0Y2ggKGVycm9yKSB7XHJcbiAgICAgICAgcmV0dXJuIHsgb2s6IGZhbHNlLCBtZXNzYWdlOiBgXHU2NEE0XHU5NTAwXHU2M0E1XHU1MTY1XHU1OTMxXHU4RDI1XHVGRjFBJHsoZXJyb3IgYXMgRXJyb3IpLm1lc3NhZ2V9YCB9XHJcbiAgICAgIH1cclxuICAgIH0sXHJcbiAgICByZWNvbmNpbGVBdHRhY2gsXHJcbiAgICBhc3luYyBjb25maXJtTG9naW4odWluOiBzdHJpbmcpOiBQcm9taXNlPGJvb2xlYW4+IHtcclxuICAgICAgY29uc3QgYm90ID0gYm90UVEoKVxyXG4gICAgICBjb25zdCBwZW5kID0gcGVuZGluZ1ZlcmlmeVxyXG4gICAgICBpZiAoU3RyaW5nKHVpbikgPT09IGJvdCkge1xyXG4gICAgICAgIGlmIChwZW5kICE9PSBudWxsKSB7XHJcbiAgICAgICAgICBwZW5kaW5nVmVyaWZ5ID0gbnVsbFxyXG4gICAgICAgICAgbGFzdEF0dGFjaCA9IHsgYXQ6IERhdGUubm93KCksIG9rOiB0cnVlLCBtZXNzYWdlOiBgXHU1REYyXHU2ODM4XHU1QkY5XHVGRjFBcGlkICR7cGVuZH0gXHU3NjdCXHU1RjU1XHU3Njg0XHU1QzMxXHU2NjJGXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3ICR7Ym90fWAgfVxyXG4gICAgICAgICAgbG9nLmluZm8obGFzdEF0dGFjaC5tZXNzYWdlKVxyXG4gICAgICAgIH1cclxuICAgICAgICByZXR1cm4gdHJ1ZVxyXG4gICAgICB9XHJcbiAgICAgIHBlbmRpbmdWZXJpZnkgPSBudWxsXHJcbiAgICAgIGxldCB1bmRvbmUgPSBmYWxzZVxyXG4gICAgICBpZiAocGVuZCAhPT0gbnVsbCkge1xyXG4gICAgICAgIGlmIChsYXN0SW5qZWN0ZWRQaWQgPT09IHBlbmQpIGxhc3RJbmplY3RlZFBpZCA9IG51bGxcclxuICAgICAgICB0cnkge1xyXG4gICAgICAgICAgdW5kb25lID0gKGF3YWl0IHdlYnVpLnVubG9hZChwZW5kKSkub2tcclxuICAgICAgICB9IGNhdGNoIChlcnJvcikge1xyXG4gICAgICAgICAgbG9nLndhcm4oJ1x1NjRBNFx1OTUwMFx1NjNBNVx1NTE2NVx1NTkzMVx1OEQyNVx1RkYxQScsIChlcnJvciBhcyBFcnJvcikubWVzc2FnZSlcclxuICAgICAgICB9XHJcbiAgICAgIH1cclxuICAgICAgY29uc3QgdGFpbCA9IHBlbmQgPT09IG51bGwgPyAnJyA6IHVuZG9uZSA/ICdcdUZGMENcdTVFNzZcdTY0QTRcdTk1MDBcdTRFODZcdTYzQTVcdTUxNjUnIDogYFx1RkYxQnBpZCAke3BlbmR9IFx1NzY4NFx1NjNBNVx1NTE2NVx1NjRBNFx1NEUwRFx1NjM4OVx1RkYwQ1x1OTFDRFx1NTQyRlx1OTBBM1x1NEUyQSBRUSBcdTVDMzFcdTZDQTFcdTRFODZgXHJcbiAgICAgIHJldHVybiByZWNvcmQoZmFsc2UsIGBcdThGREVcdTRFMEFcdTc2ODRcdTY2MkYgJHt1aW4gfHwgJ1x1NjcyQVx1NzdFNVx1NTNGNyd9XHVGRjBDXHU0RTBEXHU2NjJGXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3ICR7Ym90fVx1RkYwQ1x1NURGMlx1NjVBRFx1NUYwMFx1NEUwRFx1NzUyOCR7dGFpbH1gKS5va1xyXG4gICAgfSxcclxuICAgIGxvZ2luU3RhdGUoKTogeyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nOyBjb2RlOiBzdHJpbmcgfSB7XHJcbiAgICAgIHJldHVybiB3ZWJ1aS5sb2dpblN0YXRlKClcclxuICAgIH0sXHJcbiAgICBwYXNzd29yZCgpOiBzdHJpbmcge1xyXG4gICAgICByZXR1cm4gb3B0aW9ucy5wYXNzd29yZCgpXHJcbiAgICB9LFxyXG4gICAgYXN5bmMgcmVzZXRQYXNzd29yZCgpOiBQcm9taXNlPFNub3dMdW1hUmVzdWx0PiB7XHJcbiAgICAgIGNvbnN0IGluc3QgPSBkZXRlY3RJbnN0YWxsKGRpcigpKVxyXG4gICAgICBpZiAoIWluc3QuaW5zdGFsbGVkKSByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6IGluc3QucmVhc29uIH1cclxuICAgICAgaWYgKGNoaWxkKSB7XHJcbiAgICAgICAgdHJ5IHtcclxuICAgICAgICAgIGNoaWxkLmtpbGwoKVxyXG4gICAgICAgIH0gY2F0Y2gge1xyXG4gICAgICAgICAgLy8gXHU1REYyXHU3RUNGXHU5MDAwXHU0RTg2XHJcbiAgICAgICAgfVxyXG4gICAgICB9IGVsc2UgaWYgKGF3YWl0IHdlYnVpLnJ1bm5pbmcoKSkge1xyXG4gICAgICAgIC8vIFx1NEUwRFx1NjYyRlx1NjNEMlx1NEVGNlx1NTQyRlx1NTJBOFx1NzY4NFx1RkYxQVx1Nzg2RVx1OEJBNFx1NTM2MFx1Nzc0MFx1NjNBN1x1NTIzNlx1NTNGMFx1N0FFRlx1NTNFM1x1NzY4NFx1NUMzMVx1NjYyRlx1OTE0RFx1N0Y2RVx1NzZFRVx1NUY1NVx1OTFDQ1x1OTBBM1x1NEVGRFx1RkYwQ1x1NjI0RFx1NjU2Mlx1NTA1Q1x1NUI4M1xyXG4gICAgICAgIGNvbnN0IHBpZCA9IGF3YWl0IGZpbmRSdW5uaW5nUGlkKClcclxuICAgICAgICBpZiAoIXBpZCkgcmV0dXJuIHsgb2s6IGZhbHNlLCBtZXNzYWdlOiAnXHU2NzA5XHU0RTAwXHU0RTJBIFNub3dMdW1hIFx1NTcyOFx1OEZEMFx1ODg0Q1x1RkYwQ1x1NEY0Nlx1NEUwRFx1NjYyRlx1OTE0RFx1N0Y2RVx1NzZFRVx1NUY1NVx1OTFDQ1x1OTBBM1x1NEVGRFx1RkYwQ1x1NkNBMVx1NkNENVx1NjZGRlx1NEY2MFx1OTFDRFx1N0Y2RScgfVxyXG4gICAgICAgIHRyeSB7XHJcbiAgICAgICAgICBwcm9jZXNzLmtpbGwocGlkKVxyXG4gICAgICAgIH0gY2F0Y2ggKGVycm9yKSB7XHJcbiAgICAgICAgICByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6IGBcdTUwNUNcdTRFMERcdTYzODlcdTZCNjNcdTU3MjhcdThGRDBcdTg4NENcdTc2ODQgU25vd0x1bWFcdUZGMUEkeyhlcnJvciBhcyBFcnJvcikubWVzc2FnZX1gIH1cclxuICAgICAgICB9XHJcbiAgICAgIH1cclxuICAgICAgZm9yIChsZXQgaSA9IDA7IGkgPCAyMCAmJiAoYXdhaXQgd2VidWkucnVubmluZygpKTsgaSArPSAxKSBhd2FpdCBzbGVlcCg1MDApXHJcbiAgICAgIHRyeSB7XHJcbiAgICAgICAgdW5saW5rU3luYyhqb2luKGluc3QuZGlyLCAnY29uZmlnJywgJ3dlYnVpLmpzb24nKSlcclxuICAgICAgfSBjYXRjaCB7XHJcbiAgICAgICAgLy8gXHU2NzJDXHU2NzY1XHU1QzMxXHU2Q0ExXHU2NzA5XHJcbiAgICAgIH1cclxuICAgICAgd2VidWkucmVzZXRUb2tlbigpXHJcbiAgICAgIG9wdGlvbnMuc2F2ZVBhc3N3b3JkKGdlbmVyYXRlUGFzc3dvcmQoKSwgdHJ1ZSlcclxuICAgICAgcmV0dXJuIHN0YXJ0T25jZSgpXHJcbiAgICB9LFxyXG4gICAgaGVhbE1pc3NpbmdQYXNzd29yZCxcclxuICAgIHJlc2V0KCk6IHZvaWQge1xyXG4gICAgICBsYXN0QXR0YWNoID0geyBhdDogMCwgb2s6IGZhbHNlLCBtZXNzYWdlOiAnJyB9XHJcbiAgICAgIHBlbmRpbmdWZXJpZnkgPSBudWxsXHJcbiAgICAgIGxhc3RJbmplY3RlZFBpZCA9IG51bGxcclxuICAgICAgYm90Tmlja25hbWUgPSAnJ1xyXG4gICAgICBib3ROaWNrbmFtZUZvciA9ICcnXHJcbiAgICAgIGxhc3RSZWNvbmNpbGVBdCA9IDBcclxuICAgICAgd2VidWkucmVzZXRUb2tlbigpXHJcbiAgICAgIGxvZy5pbmZvKCdcdTVERjJcdTZFMDVcdTdBN0EgU25vd0x1bWEgXHU0RjFBXHU4QkREXHU3RjEzXHU1QjU4JylcclxuICAgIH0sXHJcbiAgICBkaXNwb3NlKCk6IHZvaWQge1xyXG4gICAgICBjb25zdCBwcm9jID0gY2hpbGRcclxuICAgICAgY2hpbGQgPSBudWxsXHJcbiAgICAgIGlmICghcHJvYyB8fCBwcm9jLmV4aXRDb2RlICE9PSBudWxsKSByZXR1cm5cclxuICAgICAgdHJ5IHtcclxuICAgICAgICBwcm9jLmtpbGwoKVxyXG4gICAgICAgIGxvZy5pbmZvKCdcdTYzRDJcdTRFRjZcdTY1MzZcdTVDM0VcdUZGMUFcdTVERjJcdTUwNUNcdTYzODlcdTgxRUFcdTVERjFcdTU0MkZcdTUyQThcdTc2ODQgU25vd0x1bWEnKVxyXG4gICAgICB9IGNhdGNoIHtcclxuICAgICAgICAvLyBcdThGREJcdTdBMEJcdTVERjJcdTdFQ0ZcdTgxRUFcdTVERjFcdTkwMDBcdTUxRkFcdTRFODZcclxuICAgICAgfVxyXG4gICAgfSxcclxuICAgIGdldCBvd25zUHJvY2VzcygpOiBib29sZWFuIHtcclxuICAgICAgcmV0dXJuIEJvb2xlYW4oY2hpbGQpXHJcbiAgICB9LFxyXG4gICAgZ2V0IGxhc3RBdHRhY2goKTogQXR0YWNoUmVzdWx0IHtcclxuICAgICAgcmV0dXJuIGxhc3RBdHRhY2hcclxuICAgIH0sXHJcbiAgICBnZXQgYm90Tmlja25hbWUoKTogc3RyaW5nIHtcclxuICAgICAgcmV0dXJuIGJvdE5pY2tuYW1lXHJcbiAgICB9LFxyXG4gICAgZ2V0IHdlYnVpVXJsKCk6IHN0cmluZyB7XHJcbiAgICAgIHJldHVybiBgJHt3ZWJ1aS5iYXNlKCl9L2BcclxuICAgIH0sXHJcbiAgfVxyXG59XHJcbiIsICIvLyBMdW1hIFx1MDBCNyBTbm93THVtYSBcdTYzQTdcdTUyMzZcdTUzRjBcdUZGMDhXZWJVSVx1RkYwOVx1NUJBMlx1NjIzN1x1N0FFRlx1RkYxQVx1NzY3Qlx1NUY1NVx1NjM2MiB0b2tlblx1MzAwMVx1OEJGQiBRUSBcdThGREJcdTdBMEJcdTUyMTdcdTg4NjhcdTMwMDFcdTZDRThcdTUxNjUgLyBcdTY0QTRcdTk1MDBcdTZDRThcdTUxNjVcdTMwMDJcclxuLy9cclxuLy8gXHU1M0VBXHU1NzI4IDEyNy4wLjAuMTo8d2VidWlQb3J0PiBcdTRFMEFcdTU0OENcdTY3MkNcdTY3M0FcdTc2ODQgU25vd0x1bWEgXHU4QkY0XHU4QkREXHVGRjBDXHU0RTBEXHU3OEIwXHU1QjgzXHU3Njg0XHU3NTI4XHU2MjM3XHU1MzRGXHU4QkFFXHVGRjA4XHU1NDBDXHU2MTBGXHU0RTBFXHU1NDI2XHU3NTMxXHU0RTNCXHU0RUJBXHU1MUIzXHU1QjlBXHVGRjA5XHUzMDAyXHJcbi8vIFx1NUJDNlx1NzgwMVx1NzUzMVx1NjNEMlx1NEVGNlx1NzUxRlx1NjIxMFx1NUU3Nlx1NEZERFx1NUI1OFx1RkYwOFx1N0IyQ1x1NEUwMFx1NkIyMVx1NTQyRlx1NTJBOCBTbm93THVtYSBcdTY1RjZcdTkwMUFcdThGQzcgU05PV0xVTUFfV0VCVUlfQk9PVFNUUkFQX1BBU1NXT1JEIFx1NEVBNFx1N0VEOVx1NUI4M1x1RkYwOVx1RkYwQ1xyXG4vLyBcdTYyNDBcdTRFRTVcdThGRDlcdTkxQ0NcdTUzRUFcdTdCQTFcdTMwMENcdTYyRkZcdTVCQzZcdTc4MDFcdTYzNjIgdG9rZW5cdTMwMERcdUZGMEN0b2tlbiBcdThGQzdcdTY3MUZcdTYyMTZcdTVCQzZcdTc4MDFcdTUzRDhcdTRFODZcdTVDMzFcdTkxQ0RcdTY1QjBcdTc2N0JcdTVGNTVcdTMwMDJcclxuXHJcbmltcG9ydCB7IHJlZ2lzdGVyU2VjcmV0IH0gZnJvbSAnLi4vLi4vY29yZS9yZWRhY3QuanMnXHJcblxyXG4vKiogXHU2M0E3XHU1MjM2XHU1M0YwXHU5MUNDXHU0RTAwXHU0RTJBIFFRIFx1OEZEQlx1N0EwQlx1NzY4NFx1NzJCNlx1NjAwMVx1RkYwOFx1NUI1N1x1NkJCNVx1ODhDMVx1NTI2QVx1ODFFQSAvYXBpL3Byb2Nlc3Nlc1x1RkYwOVx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIFNub3dMdW1hUHJvY2VzcyB7XHJcbiAgLyoqIFx1OEZEQlx1N0EwQlx1NTNGN1x1MzAwMiAqL1xyXG4gIHBpZDogbnVtYmVyXHJcbiAgLyoqIFx1OEZEQlx1N0EwQlx1NTQwRFx1RkYwOFx1NEUwMFx1ODIyQ1x1NjYyRiBRUS5leGVcdUZGMDlcdTMwMDIgKi9cclxuICBuYW1lOiBzdHJpbmdcclxuICAvKiogU25vd0x1bWEgXHU1REYyXHU3RUNGXHU2MjhBXHU4RkQ5XHU0RTJBXHU4RkRCXHU3QTBCIGhvb2sgXHU0RTBBXHU0RTg2XHUzMDAyICovXHJcbiAgaW5qZWN0ZWQ6IGJvb2xlYW5cclxuICAvKiogaG9vayBcdTRFNEJcdTU0MEVcdTc2ODRcdThGREVcdTYzQTVcdTY2MkZcdTU0MjZcdTZCNjNcdTVFMzhcdTMwMDIgKi9cclxuICBjb25uZWN0ZWQ6IGJvb2xlYW5cclxuICAvKiogXHU4RkQ5XHU0RTJBXHU4RkRCXHU3QTBCXHU5MUNDXHU3Njg0IFFRIFx1NURGMlx1N0VDRlx1NzY3Qlx1NUY1NVx1MzAwMiAqL1xyXG4gIGxvZ2dlZEluOiBib29sZWFuXHJcbiAgLyoqIFNub3dMdW1hIFx1N0VEOVx1NzY4NFx1NTM5Rlx1NTlDQlx1NzJCNlx1NjAwMVx1NjU4N1x1NUI1N1x1MzAwMiAqL1xyXG4gIHN0YXR1czogc3RyaW5nXHJcbiAgLyoqIFNub3dMdW1hIFx1N0VEOVx1NzY4NFx1OTUxOVx1OEJFRlx1RkYwOFx1NkNBMVx1NjcwOVx1NUMzMVx1NjYyRlx1N0E3QVx1NEUzMlx1RkYwOVx1MzAwMiAqL1xyXG4gIGVycm9yOiBzdHJpbmdcclxuICAvKiogXHU3NjdCXHU1RjU1XHU3Njg0IFFRIFx1NTNGN1x1RkYxQlx1OEJBNFx1NEUwRFx1NTFGQVx1Njc2NVx1NjYyRlx1N0E3QVx1NEUzMlx1MzAwMiAqL1xyXG4gIHVpbjogc3RyaW5nXHJcbiAgLyoqIFx1NjYzNVx1NzlGMFx1MzAwMiAqL1xyXG4gIG5pY2tuYW1lOiBzdHJpbmdcclxufVxyXG5cclxuLyoqIFx1NjNBN1x1NTIzNlx1NTNGMFx1NUJBMlx1NjIzN1x1N0FFRlx1OTcwMFx1ODk4MVx1NzY4NFx1OEY5M1x1NTE2NVx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIFNub3dMdW1hV2ViVWlPcHRpb25zIHtcclxuICAvKiogXHU2M0E3XHU1MjM2XHU1M0YwXHU3QUVGXHU1M0UzXHVGRjA4XHU3M0IwXHU1M0Q2XHVGRjBDXHU5NzYyXHU2NzdGXHU2NTM5XHU0RTg2XHU0RTBEXHU3NTI4XHU5MUNEXHU1RUZBXHVGRjA5XHUzMDAyICovXHJcbiAgcG9ydDogKCkgPT4gbnVtYmVyXHJcbiAgLyoqIFx1NjNBN1x1NTIzNlx1NTNGMFx1NUJDNlx1NzgwMVx1RkYwOFx1NzNCMFx1NTNENlx1RkYwOVx1MzAwMiAqL1xyXG4gIHBhc3N3b3JkOiAoKSA9PiBzdHJpbmdcclxufVxyXG5cclxuLyoqIFx1NjNBN1x1NTIzNlx1NTNGMFx1NUJBMlx1NjIzN1x1N0FFRlx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIFNub3dMdW1hV2ViVWkge1xyXG4gIC8qKiBcdTYzQTdcdTUyMzZcdTUzRjBcdTU3MzBcdTU3NDBcdUZGMDhcdTk3NjJcdTY3N0ZcdTRFMEFcdTMwMENcdTYyNTNcdTVGMDBcdTYzQTdcdTUyMzZcdTUzRjBcdTMwMERcdTc1MjhcdUZGMDlcdTMwMDIgKi9cclxuICBiYXNlKCk6IHN0cmluZ1xyXG4gIC8qKiBcdTc2N0JcdTVGNTVcdTYzNjIgdG9rZW5cdUZGMUJcdTZDQTFcdTVCQzZcdTc4MDEgLyBcdTVCQzZcdTc4MDFcdTRFMERcdTVCRjlcdTRGMUFcdTYyOUJcdTk1MTlcdTMwMDIgKi9cclxuICBsb2dpbigpOiBQcm9taXNlPHN0cmluZz5cclxuICAvKiogXHU2M0E3XHU1MjM2XHU1M0YwXHU4RkRCXHU3QTBCXHU2NjJGXHU1NDI2XHU1NzI4XHVGRjA4XHU4MEZEXHU1NkRFIC9hcGkvc3RhdHVzIFx1NUMzMVx1N0I5N1x1RkYwOVx1MzAwMiAqL1xyXG4gIHJ1bm5pbmcoKTogUHJvbWlzZTxib29sZWFuPlxyXG4gIC8qKiBcdTY3MDBcdThGRDFcdTRFMDBcdTZCMjFcdTVERjJcdTc3RTVcdTc2ODRcdTc2N0JcdTVGNTVcdTdFRDNcdThCQkFcdUZGMDhcdTUzRUFcdThCRkJcdTdGMTNcdTVCNThcdUZGMENcdTRFMERcdTRGMUFcdTg5RTZcdTUzRDFcdTc3MUZcdTVCOUVcdTc2N0JcdTVGNTVcdUZGMDlcdTMwMDIgKi9cclxuICBsb2dpblN0YXRlKCk6IHsgb2s6IGJvb2xlYW47IG1lc3NhZ2U6IHN0cmluZzsgY29kZTogc3RyaW5nIH1cclxuICAvKiogXHU2MjRCXHU5MUNDXHU2NzA5XHU2Q0ExXHU2NzA5XHU4RkQ4XHU1NzI4XHU2NzA5XHU2NTQ4XHU2NzFGXHU1MTg1XHU3Njg0XHU3NjdCXHU1RjU1IHRva2VuXHVGRjA4XHU1NDBFXHU1M0YwXHU1QkY5XHU4RDI2XHU2MzZFXHU2QjY0XHU1MUIzXHU1QjlBXHU4MEZEXHU0RTBEXHU4MEZEXHU2N0U1XHU4RkRCXHU3QTBCXHU1MjE3XHU4ODY4XHVGRjFCXHU2Q0ExIHRva2VuIFx1NUMzMVx1OERGM1x1OEZDN1x1RkYwQ1x1N0VERFx1NEUwRFx1ODlFNlx1NTNEMVx1NzY3Qlx1NUY1NVx1RkYwOVx1MzAwMiAqL1xyXG4gIGhhc1Rva2VuKCk6IGJvb2xlYW5cclxuICAvKiogXHU4QkZCIFFRIFx1OEZEQlx1N0EwQlx1NTIxN1x1ODg2OFx1MzAwMiAqL1xyXG4gIHByb2Nlc3NlcygpOiBQcm9taXNlPFNub3dMdW1hUHJvY2Vzc1tdPlxyXG4gIC8qKlxyXG4gICAqIFx1OEJBOSBTbm93THVtYSBcdTkxQ0RcdTY1QjBcdTYzQTJcdTZENEJcdTY3RDBcdTRFMkFcdThGREJcdTdBMEJcdTc2N0JcdTVGNTVcdTc2ODRcdThEMjZcdTUzRjdcdUZGMDhcdTRGMUFcdTVGM0FcdTUyMzZcdTRGNUNcdTVFOUZcdTVCODNcdTc2ODRcdThEMjZcdTUzRjdcdTdGMTNcdTVCNThcdUZGMDlcdUZGMENcdThGRDRcdTU2REVcdTY3MDBcdTY1QjBcdTc2ODRcdThGREJcdTdBMEJcdTRGRTFcdTYwNkZcdTMwMDJcclxuICAgKiBAcGFyYW0gcGlkIFx1OEZEQlx1N0EwQlx1NTNGN1x1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjcwMFx1NjVCMFx1OEZEQlx1N0EwQlx1NEZFMVx1NjA2Rlx1RkYxQlx1NjNBN1x1NTIzNlx1NTNGMFx1NkNBMVx1N0VEOVx1NTZERVx1Njc2NVx1NjVGNlx1NjYyRiBudWxsXHUzMDAyXHJcbiAgICovXHJcbiAgcmVmcmVzaFByb2Nlc3MocGlkOiBudW1iZXIpOiBQcm9taXNlPFNub3dMdW1hUHJvY2VzcyB8IG51bGw+XHJcbiAgLyoqIFx1N0VEOVx1NjdEMFx1NEUyQVx1OEZEQlx1N0EwQlx1NkNFOFx1NTE2NSBob29rXHUzMDAyICovXHJcbiAgbG9hZChwaWQ6IG51bWJlcik6IFByb21pc2U8eyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nIH0+XHJcbiAgLyoqIFx1NjRBNFx1OTUwMFx1NjdEMFx1NEUyQVx1OEZEQlx1N0EwQlx1NzY4NFx1NkNFOFx1NTE2NVx1MzAwMiAqL1xyXG4gIHVubG9hZChwaWQ6IG51bWJlcik6IFByb21pc2U8eyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nIH0+XHJcbiAgLyoqIFx1NUZEOFx1NjM4OVx1N0YxM1x1NUI1OFx1NzY4NCB0b2tlblx1RkYwOFx1OTFDRFx1NTQyRiBTbm93THVtYSAvIFx1NjUzOVx1NUJDNlx1NzgwMVx1NTQwRVx1OEMwM1x1NzUyOFx1RkYwOVx1MzAwMiAqL1xyXG4gIHJlc2V0VG9rZW4oKTogdm9pZFxyXG59XHJcblxyXG4vKiogdG9rZW4gXHU2NzA5XHU2NTQ4XHU2NzFGXHVGRjFBMzAgXHU1MjA2XHU5NDlGXHU1QzMxXHU5MUNEXHU2NUIwXHU3NjdCXHU1RjU1XHU0RTAwXHU2QjIxXHVGRjBDXHU5MDdGXHU1MTREXHU2MkZGXHU3NzQwXHU4RkM3XHU2NzFGIHRva2VuIFx1NEUwMFx1NzZGNCA0MDFcdTMwMDIgKi9cclxuY29uc3QgVE9LRU5fVFRMID0gMzAgKiA2MF8wMDBcclxuXHJcbi8qKiBcdTc2N0JcdTVGNTVcdTU5MzFcdThEMjVcdTU0MEVcdTc2ODRcdTVDMDFcdTk1MDFcdUZGMUFcdTU0MENcdTRFMDBcdTVCQzZcdTc4MDFcdTMwMDFcdTUxQjdcdTUzNzRcdTZDQTFcdTUyMzBcdTRFNEJcdTUyNERcdTRFMERcdTUxOERcdTYyNTMgL2FwaS9sb2dpblx1RkYwOFx1OTYzMlx1NkI2Mlx1NjI4QVx1NUMxRFx1OEJENVx1NkIyMVx1NjU3MFx1ODAxN1x1NTE0OVx1RkYwOVx1MzAwMiAqL1xyXG5pbnRlcmZhY2UgTG9naW5CbG9jayB7XHJcbiAgLyoqIFx1ODlFNlx1NTNEMVx1NUMwMVx1OTUwMVx1NjVGNlx1NzY4NFx1NUJDNlx1NzgwMVx1RkYxQVx1NUJDNlx1NzgwMVx1NjM2Mlx1NEU4Nlx1NUMzMVx1ODFFQVx1NTJBOFx1ODlFM1x1OTY2NFx1MzAwMiAqL1xyXG4gIHBhc3N3b3JkOiBzdHJpbmdcclxuICAvKiogXHU1QzAxXHU5NTAxXHU1MzlGXHU1NkUwXHU1MjA2XHU3QzdCXHVGRjA4XHU0RTBFIFNub3dMdW1hV2ViVWlFcnJvci5jb2RlIFx1NEUwMFx1ODFGNFx1RkYwOVx1MzAwMiAqL1xyXG4gIGNvZGU6IHN0cmluZ1xyXG4gIC8qKiBcdTdFRDlcdTRFM0JcdTRFQkFcdTc3MEJcdTc2ODRcdThCRjRcdTY2MEVcdTMwMDIgKi9cclxuICBtZXNzYWdlOiBzdHJpbmdcclxuICAvKiogXHU4OUUzXHU5NjY0XHU2NUY2XHU5NUY0XHVGRjA4XHU2QkVCXHU3OUQyXHVGRjA5XHVGRjFCSW5maW5pdHkgPSBcdTdCNDlcdTVCQzZcdTc4MDFcdTUzRDhcdTY2RjRcdTYyMTYgcmVzZXRUb2tlbiBcdTYyNERcdTg5RTNcdTk2NjRcdTMwMDIgKi9cclxuICB1bnRpbDogbnVtYmVyXHJcbn1cclxuXHJcbi8qKiBcdTYzQTdcdTUyMzZcdTUzRjBcdTYzQTVcdTUzRTNcdThDMDNcdTc1MjhcdTU5MzFcdThEMjVcdUZGMUFzdGF0dXMgXHU2NjJGIEhUVFAgXHU3MkI2XHU2MDAxXHU3ODAxXHVGRjBDY29kZSBcdTY2MkZcdTYzRDJcdTRFRjZcdTgxRUFcdTVERjFcdTc2ODRcdTUyMDZcdTdDN0JcdTMwMDIgKi9cclxuZXhwb3J0IGNsYXNzIFNub3dMdW1hV2ViVWlFcnJvciBleHRlbmRzIEVycm9yIHtcclxuICByZWFkb25seSBzdGF0dXM6IG51bWJlclxyXG4gIHJlYWRvbmx5IGNvZGU6IHN0cmluZ1xyXG5cclxuICAvKipcclxuICAgKiBAcGFyYW0gbWVzc2FnZSBcdTdFRDlcdTRFM0JcdTRFQkFcdTc3MEJcdTc2ODRcdThCRjRcdTY2MEVcdTMwMDJcclxuICAgKiBAcGFyYW0gb3B0aW9ucy5zdGF0dXMgSFRUUCBcdTcyQjZcdTYwMDFcdTc4MDFcdUZGMDgwID0gXHU2ODM5XHU2NzJDXHU2Q0ExXHU4RkRFXHU0RTBBXHVGRjA5XHUzMDAyXHJcbiAgICogQHBhcmFtIG9wdGlvbnMuY29kZSBcdTUyMDZcdTdDN0JcdUZGMUFuby1wYXNzd29yZCAvIG11c3QtY2hhbmdlIC8gdW5hdXRob3JpemVkIC8gbG9ja2VkIC8gc3RhbGUgLyBvZmZsaW5lXHUzMDAyXHJcbiAgICovXHJcbiAgY29uc3RydWN0b3IobWVzc2FnZTogc3RyaW5nLCBvcHRpb25zOiB7IHN0YXR1cz86IG51bWJlcjsgY29kZT86IHN0cmluZyB9ID0ge30pIHtcclxuICAgIHN1cGVyKG1lc3NhZ2UpXHJcbiAgICB0aGlzLm5hbWUgPSAnU25vd0x1bWFXZWJVaUVycm9yJ1xyXG4gICAgdGhpcy5zdGF0dXMgPSBvcHRpb25zLnN0YXR1cyA/PyAwXHJcbiAgICB0aGlzLmNvZGUgPSBvcHRpb25zLmNvZGUgPz8gJydcclxuICB9XHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTYyOEFcdTRFMDBcdTRFMkEgL2FwaS9wcm9jZXNzZXMgXHU2NzYxXHU3NkVFXHU4OEMxXHU1MjZBXHU2MjEwXHU5NzYyXHU2NzdGXHU3NTI4XHU3Njg0XHU3RUQzXHU2Nzg0XHUzMDAyXHJcbiAqIEBwYXJhbSBpdGVtIFx1NjNBN1x1NTIzNlx1NTNGMFx1OEZENFx1NTZERVx1NzY4NFx1NTM5Rlx1NTlDQlx1Njc2MVx1NzZFRVx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdThGREJcdTdBMEJcdTRGRTFcdTYwNkZcdUZGMUJcdTRFMERcdTY2MkZcdTVCRjlcdThDNjFcdTYyMTYgcGlkIFx1NEUwRFx1NTQwOFx1NkNENVx1NjVGNlx1N0VEOSBudWxsXHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiB0b1Byb2Nlc3MoaXRlbTogdW5rbm93bik6IFNub3dMdW1hUHJvY2VzcyB8IG51bGwge1xyXG4gIGlmICghaXRlbSB8fCB0eXBlb2YgaXRlbSAhPT0gJ29iamVjdCcpIHJldHVybiBudWxsXHJcbiAgY29uc3QgcmF3ID0gaXRlbSBhcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPlxyXG4gIGNvbnN0IHBpZCA9IE51bWJlcihyYXcucGlkKSB8fCAwXHJcbiAgaWYgKHBpZCA8PSAwKSByZXR1cm4gbnVsbFxyXG4gIGNvbnN0IGFjY291bnQgPSAocmF3LmFjY291bnQgJiYgdHlwZW9mIHJhdy5hY2NvdW50ID09PSAnb2JqZWN0JyA/IHJhdy5hY2NvdW50IDoge30pIGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+XHJcbiAgLy8gU25vd0x1bWEgXHU4QkE0XHU0RTBEXHU1MUZBXHU1M0Y3XHU2NUY2XHU1M0VGXHU4MEZEXHU3RUQ5IG51bGwgLyAnJyAvICcwJ1x1RkYxQVx1N0VERlx1NEUwMFx1NjMwOVx1N0E3QVx1NEUzMlx1NTkwNFx1NzQwNlx1RkYwQ1x1NTIyQlx1NUY1M1x1NjIxMFx1NzcxRlx1NUI5RVx1OEQyNlx1NTNGN1xyXG4gIGNvbnN0IHJhd1VpbiA9IFN0cmluZyhhY2NvdW50LnVpbiA/PyByYXcudWluID8/ICcnKS50cmltKClcclxuICByZXR1cm4ge1xyXG4gICAgcGlkLFxyXG4gICAgbmFtZTogdHlwZW9mIHJhdy5uYW1lID09PSAnc3RyaW5nJyA/IHJhdy5uYW1lIDogJycsXHJcbiAgICBpbmplY3RlZDogcmF3LmluamVjdGVkID09PSB0cnVlLFxyXG4gICAgY29ubmVjdGVkOiByYXcuY29ubmVjdGVkID09PSB0cnVlLFxyXG4gICAgbG9nZ2VkSW46IHJhdy5sb2dnZWRJbiA9PT0gdHJ1ZSxcclxuICAgIHN0YXR1czogdHlwZW9mIHJhdy5zdGF0dXMgPT09ICdzdHJpbmcnID8gcmF3LnN0YXR1cyA6ICcnLFxyXG4gICAgZXJyb3I6IHR5cGVvZiByYXcuZXJyb3IgPT09ICdzdHJpbmcnID8gcmF3LmVycm9yIDogJycsXHJcbiAgICB1aW46IHJhd1VpbiA9PT0gJzAnID8gJycgOiByYXdVaW4sXHJcbiAgICBuaWNrbmFtZTogdHlwZW9mIGFjY291bnQubmlja25hbWUgPT09ICdzdHJpbmcnID8gYWNjb3VudC5uaWNrbmFtZSA6ICcnLFxyXG4gIH1cclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NTIxQlx1NUVGQVx1NjNBN1x1NTIzNlx1NTNGMFx1NUJBMlx1NjIzN1x1N0FFRlx1MzAwMlxyXG4gKiBAcGFyYW0gb3B0aW9ucyBcdTg5QzEgU25vd0x1bWFXZWJVaU9wdGlvbnNcdTMwMDJcclxuICogQHJldHVybnMgXHU1QkEyXHU2MjM3XHU3QUVGXHU1QjlFXHU0RjhCXHVGRjA4dG9rZW4gXHU3RjEzXHU1QjU4XHU1NzI4XHU5NUVEXHU1MzA1XHU5MUNDXHVGRjA5XHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gY3JlYXRlU25vd0x1bWFXZWJVaShvcHRpb25zOiBTbm93THVtYVdlYlVpT3B0aW9ucyk6IFNub3dMdW1hV2ViVWkge1xyXG4gIGNvbnN0IHsgcG9ydCwgcGFzc3dvcmQgfSA9IG9wdGlvbnNcclxuICBsZXQgdG9rZW4gPSAnJ1xyXG4gIGxldCB0b2tlbkF0ID0gMFxyXG4gIGxldCB0b2tlblBhc3N3b3JkID0gJydcclxuICAvKiogXHU2QjYzXHU1NzI4XHU4RkRCXHU4ODRDXHU3Njg0XHU3NjdCXHU1RjU1XHVGRjA4XHU1RTc2XHU1M0QxXHU4QzAzXHU3NTI4XHU1MTcxXHU0RUFCXHU1QjgzXHVGRjBDXHU5MDdGXHU1MTREXHU1NDBDXHU2NUY2XHU2MjUzXHU1OTdEXHU1MUUwXHU2QjIxIC9hcGkvbG9naW5cdUZGMDlcdTMwMDIgKi9cclxuICBsZXQgaW5mbGlnaHQ6IFByb21pc2U8c3RyaW5nPiB8IG51bGwgPSBudWxsXHJcbiAgLyoqIFx1NzY3Qlx1NUY1NVx1NTkzMVx1OEQyNVx1NTQwRVx1NzY4NFx1NUMwMVx1OTUwMVx1RkYxQlx1NUJDNlx1NzgwMVx1NjM2Mlx1NEU4Nlx1NjIxNiByZXNldFRva2VuIFx1NEU0Qlx1NTI0RFx1NEUwRFx1NTE4RFx1NUMxRFx1OEJENVx1MzAwMiAqL1xyXG4gIGxldCBibG9ja2VkOiBMb2dpbkJsb2NrIHwgbnVsbCA9IG51bGxcclxuICAvKiogXHU2NzAwXHU4RkQxXHU0RTAwXHU2QjIxXHU1REYyXHU3N0U1XHU3Njg0XHU3NjdCXHU1RjU1XHU3RUQzXHU4QkJBXHVGRjA4XHU5NzYyXHU2NzdGXHU3MkI2XHU2MDAxXHU1M0VBXHU4QkZCXHU1QjgzXHVGRjBDXHU0RTBEXHU1MThEXHU4RjZFXHU4QkUyXHU4OUU2XHU1M0QxXHU3NjdCXHU1RjU1XHVGRjA5XHUzMDAyICovXHJcbiAgbGV0IGxhc3Q6IHsgb2s6IGJvb2xlYW47IG1lc3NhZ2U6IHN0cmluZzsgY29kZTogc3RyaW5nIH0gPSB7XHJcbiAgICBvazogZmFsc2UsXHJcbiAgICBtZXNzYWdlOiAnXHU4RkQ4XHU2Q0ExXHU5QThDXHU4QkMxXHU2M0E3XHU1MjM2XHU1M0YwXHU3NjdCXHU1RjU1XHVGRjFCXHU3MEI5XHUzMDBDXHU2M0E1XHU1MTY1XHUzMDBEXHU2MjE2XHUzMDBDXHU3NzBCXHU3NzBCXHU2NzA5XHU1NEVBXHU0RTlCIFFRIFx1OEZEQlx1N0EwQlx1MzAwRFx1NjVGNlx1NjI0RFx1NEYxQVx1NzY3Qlx1NUY1NScsXHJcbiAgICBjb2RlOiAndW5rbm93bicsXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTYzQTdcdTUyMzZcdTUzRjBcdTY4MzlcdTU3MzBcdTU3NDBcdTMwMDJcclxuICAgKiBAcmV0dXJucyBodHRwOi8vMTI3LjAuMC4xOjxwb3J0Plx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIGJhc2UoKTogc3RyaW5nIHtcclxuICAgIHJldHVybiBgaHR0cDovLzEyNy4wLjAuMToke3BvcnQoKX1gXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTRFQ0UgNDI5IFx1NTRDRFx1NUU5NFx1OTFDQ1x1N0I5N1x1NTFGQVx1ODk4MVx1N0I0OVx1NTkxQVx1NUMxMVx1NzlEMlx1RkYxQVx1NEYxOFx1NTE0OCBSZXRyeS1BZnRlclx1RkYwQ1x1NTE3Nlx1NkIyMVx1OEJGQlx1NjNEMFx1NzkzQVx1OTFDQ1x1NzY4NFx1MzAwQ04gXHU3OUQyXHUzMDBEXHUzMDAyXHJcbiAgICogQHBhcmFtIHJlc3BvbnNlIFx1NTkzMVx1OEQyNVx1NTRDRFx1NUU5NFx1MzAwMlxyXG4gICAqIEBwYXJhbSBtZXNzYWdlIFNub3dMdW1hIFx1N0VEOVx1NzY4NFx1NjNEMFx1NzkzQVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NTFCN1x1NTM3NFx1NzlEMlx1NjU3MFx1RkYwOFx1ODFGM1x1NUMxMSAxXHVGRjA5XHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gbG9ja1NlY29uZHMocmVzcG9uc2U6IFJlc3BvbnNlLCBtZXNzYWdlOiBzdHJpbmcpOiBudW1iZXIge1xyXG4gICAgY29uc3QgaGVhZGVyID0gcmVzcG9uc2UuaGVhZGVycy5nZXQoJ3JldHJ5LWFmdGVyJylcclxuICAgIGlmIChoZWFkZXIpIHtcclxuICAgICAgY29uc3Qgc2Vjb25kcyA9IE51bWJlcihoZWFkZXIpXHJcbiAgICAgIGlmIChOdW1iZXIuaXNGaW5pdGUoc2Vjb25kcykgJiYgc2Vjb25kcyA+IDApIHJldHVybiBzZWNvbmRzXHJcbiAgICAgIGNvbnN0IGF0ID0gRGF0ZS5wYXJzZShoZWFkZXIpXHJcbiAgICAgIGlmIChOdW1iZXIuaXNGaW5pdGUoYXQpKSByZXR1cm4gTWF0aC5tYXgoMSwgTWF0aC5jZWlsKChhdCAtIERhdGUubm93KCkpIC8gMTAwMCkpXHJcbiAgICB9XHJcbiAgICBjb25zdCBmb3VuZCA9IC8oXFxkKylcXHMqXHU3OUQyLy5leGVjKG1lc3NhZ2UpXHJcbiAgICByZXR1cm4gZm91bmQgPyBOdW1iZXIoZm91bmRbMV0pIDogNjBcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NzcwQlx1NUY1M1x1NTI0RFx1NUJDNlx1NzgwMVx1NjcwOVx1NkNBMVx1NjcwOVx1OEZEOFx1NTcyOFx1NzUxRlx1NjU0OFx1NzY4NFx1NUMwMVx1OTUwMVx1RkYwOFx1NUJDNlx1NzgwMVx1NjM2Mlx1NEU4Nlx1NUMzMVx1ODFFQVx1NTJBOFx1ODlFM1x1OTY2NFx1RkYwOVx1MzAwMlxyXG4gICAqIEBwYXJhbSBwdyBcdTVGNTNcdTUyNERcdTVCQzZcdTc4MDFcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTc1MUZcdTY1NDhcdTRFMkRcdTc2ODRcdTVDMDFcdTk1MDFcdUZGMUJcdTZDQTFcdTY3MDlcdTUyMTkgbnVsbFx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIGFjdGl2ZUJsb2NrKHB3OiBzdHJpbmcpOiBMb2dpbkJsb2NrIHwgbnVsbCB7XHJcbiAgICBpZiAoIWJsb2NrZWQpIHJldHVybiBudWxsXHJcbiAgICBpZiAoYmxvY2tlZC5wYXNzd29yZCAhPT0gcHcgfHwgRGF0ZS5ub3coKSA+PSBibG9ja2VkLnVudGlsKSB7XHJcbiAgICAgIC8vIFx1NTFCN1x1NTM3NFx1N0VEM1x1Njc1Rlx1NTQwRVx1NjA2Mlx1NTkwRFx1NjIxMFx1MzAwQ1x1NjcyQVx1NzdFNVx1MzAwRFx1RkYxQVx1NEUwQlx1NkIyMVx1NjRDRFx1NEY1Q1x1NEYxQVx1OTFDRFx1NjVCMFx1NzY3Qlx1NUY1NVx1RkYwQ1x1NTIyQlx1OEJBOVx1OTc2Mlx1Njc3Rlx1NEUwMFx1NzZGNFx1NTA1Q1x1NTcyOFx1OTBBM1x1NTNFNVx1NjVFN1x1NjNEMFx1NzkzQVx1NEUwQVxyXG4gICAgICBpZiAoYmxvY2tlZC5jb2RlID09PSAnbG9ja2VkJykge1xyXG4gICAgICAgIGxhc3QgPSB7IG9rOiBmYWxzZSwgbWVzc2FnZTogJ1x1NzY3Qlx1NUY1NVx1NTFCN1x1NTM3NFx1NURGMlx1N0VEM1x1Njc1Rlx1RkYxQlx1NEUwQlx1NkIyMVx1NjRDRFx1NEY1Q1x1NEYxQVx1OTFDRFx1NjVCMFx1NzY3Qlx1NUY1NScsIGNvZGU6ICd1bmtub3duJyB9XHJcbiAgICAgIH1cclxuICAgICAgYmxvY2tlZCA9IG51bGxcclxuICAgICAgcmV0dXJuIG51bGxcclxuICAgIH1cclxuICAgIHJldHVybiBibG9ja2VkXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTc3MUZcdTZCNjNcdTUzRDFcdTRFMDBcdTZCMjFcdTc2N0JcdTVGNTVcdThCRjdcdTZDNDJcdUZGMDhcdTc1MzEgbG9naW4gXHU3Njg0IHNpbmdsZS1mbGlnaHQgXHU1MzA1XHU0RjRGXHVGRjA5XHUzMDAyXHJcbiAgICogQHBhcmFtIHB3IFx1NUY1M1x1NTI0RFx1NUJDNlx1NzgwMVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1OEJCRlx1OTVFRVx1NEVFNFx1NzI0Q1x1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIGRvTG9naW4ocHc6IHN0cmluZyk6IFByb21pc2U8c3RyaW5nPiB7XHJcbiAgICByZWdpc3RlclNlY3JldChwdylcclxuICAgIGxldCByZXNwb25zZTogUmVzcG9uc2VcclxuICAgIHRyeSB7XHJcbiAgICAgIHJlc3BvbnNlID0gYXdhaXQgZmV0Y2goYCR7YmFzZSgpfS9hcGkvbG9naW5gLCB7XHJcbiAgICAgICAgbWV0aG9kOiAnUE9TVCcsXHJcbiAgICAgICAgaGVhZGVyczogeyAnY29udGVudC10eXBlJzogJ2FwcGxpY2F0aW9uL2pzb24nIH0sXHJcbiAgICAgICAgYm9keTogSlNPTi5zdHJpbmdpZnkoeyBwYXNzd29yZDogcHcgfSksXHJcbiAgICAgICAgc2lnbmFsOiBBYm9ydFNpZ25hbC50aW1lb3V0KDE1MDAwKSxcclxuICAgICAgfSlcclxuICAgIH0gY2F0Y2ggKGVycm9yKSB7XHJcbiAgICAgIGxhc3QgPSB7IG9rOiBmYWxzZSwgbWVzc2FnZTogYFx1OEZERVx1NEUwRFx1NEUwQSBTbm93THVtYSBcdTYzQTdcdTUyMzZcdTUzRjBcdUZGMDgke2Jhc2UoKX1cdUZGMDlcdUZGMUEkeyhlcnJvciBhcyBFcnJvcikubWVzc2FnZX1gLCBjb2RlOiAnb2ZmbGluZScgfVxyXG4gICAgICB0aHJvdyBuZXcgU25vd0x1bWFXZWJVaUVycm9yKGxhc3QubWVzc2FnZSwgeyBjb2RlOiAnb2ZmbGluZScgfSlcclxuICAgIH1cclxuICAgIGNvbnN0IGJvZHkgPSAoYXdhaXQgcmVzcG9uc2UuanNvbigpLmNhdGNoKCgpID0+ICh7fSkpKSBhcyB7XHJcbiAgICAgIHN1Y2Nlc3M/OiBib29sZWFuXHJcbiAgICAgIHRva2VuPzogc3RyaW5nXHJcbiAgICAgIG1lc3NhZ2U/OiBzdHJpbmdcclxuICAgICAgbXVzdENoYW5nZVBhc3N3b3JkPzogYm9vbGVhblxyXG4gICAgfVxyXG4gICAgaWYgKGJvZHkubXVzdENoYW5nZVBhc3N3b3JkKSB7XHJcbiAgICAgIGxhc3QgPSB7IG9rOiBmYWxzZSwgbWVzc2FnZTogJ1Nub3dMdW1hIFx1ODk4MVx1NkM0Mlx1NTE0OFx1NTcyOFx1NUI4M1x1ODFFQVx1NURGMVx1NzY4NFx1NjNBN1x1NTIzNlx1NTNGMFx1OTFDQ1x1NjUzOVx1NEUwMFx1NkIyMVx1NUJDNlx1NzgwMScsIGNvZGU6ICdtdXN0LWNoYW5nZScgfVxyXG4gICAgICBibG9ja2VkID0geyBwYXNzd29yZDogcHcsIGNvZGU6ICdtdXN0LWNoYW5nZScsIG1lc3NhZ2U6IGxhc3QubWVzc2FnZSwgdW50aWw6IEluZmluaXR5IH1cclxuICAgICAgdGhyb3cgbmV3IFNub3dMdW1hV2ViVWlFcnJvcihsYXN0Lm1lc3NhZ2UsIHsgc3RhdHVzOiA0MDMsIGNvZGU6ICdtdXN0LWNoYW5nZScgfSlcclxuICAgIH1cclxuICAgIGlmICghYm9keS5zdWNjZXNzIHx8ICFib2R5LnRva2VuKSB7XHJcbiAgICAgIGNvbnN0IG1lc3NhZ2UgPSBib2R5Lm1lc3NhZ2UgfHwgJ1x1NzY3Qlx1NUY1NSBTbm93THVtYSBcdTYzQTdcdTUyMzZcdTUzRjBcdTU5MzFcdThEMjVcdUZGMDhcdTVCQzZcdTc4MDFcdTRFMERcdTVCRjlcdUZGMUZcdUZGMDknXHJcbiAgICAgIC8vIFNub3dMdW1hIFx1NTNFQVx1NUJGOVx1NzY3Qlx1NUY1NVx1NUMxRFx1OEJENVx1OTY1MFx1NkQ0MVx1RkYxQVx1NjQ5RVx1NEUwQVx1OTY1MFx1NTQwRVx1NUMzMVx1NjMwOVx1NUI4M1x1N0VEOVx1NzY4NFx1NzlEMlx1NjU3MFx1NTFCN1x1NTM3NFx1RkYwQ1x1NjcxRlx1OTVGNFx1N0VERFx1NEUwRFx1NTE4RFx1NjI1MyAvYXBpL2xvZ2luXHJcbiAgICAgIGlmIChyZXNwb25zZS5zdGF0dXMgPT09IDQyOSB8fCAvXHU1QzFEXHU4QkQ1XHU4RkM3XHU1OTFBfHRvbyBtYW55L2kudGVzdChtZXNzYWdlKSkge1xyXG4gICAgICAgIGNvbnN0IHNlY29uZHMgPSBsb2NrU2Vjb25kcyhyZXNwb25zZSwgbWVzc2FnZSlcclxuICAgICAgICBsYXN0ID0geyBvazogZmFsc2UsIG1lc3NhZ2U6IGBcdTc2N0JcdTVGNTVcdTVDMURcdThCRDVcdThGQzdcdTU5MUFcdUZGMENcdThCRjcgJHtzZWNvbmRzfSBcdTc5RDJcdTU0MEVcdTkxQ0RcdThCRDVgLCBjb2RlOiAnbG9ja2VkJyB9XHJcbiAgICAgICAgYmxvY2tlZCA9IHsgcGFzc3dvcmQ6IHB3LCBjb2RlOiAnbG9ja2VkJywgbWVzc2FnZTogbGFzdC5tZXNzYWdlLCB1bnRpbDogRGF0ZS5ub3coKSArIHNlY29uZHMgKiAxMDAwIH1cclxuICAgICAgICB0aHJvdyBuZXcgU25vd0x1bWFXZWJVaUVycm9yKGxhc3QubWVzc2FnZSwgeyBzdGF0dXM6IHJlc3BvbnNlLnN0YXR1cywgY29kZTogJ2xvY2tlZCcgfSlcclxuICAgICAgfVxyXG4gICAgICAvLyBcdTVCQzZcdTc4MDFcdTRFMERcdTVCRjkgLyBcdTg5ODFcdTZDNDJcdTUxNDhcdTY1MzlcdTVCQzZcdTc4MDFcdThGRDlcdTdDN0JcdTU5MzFcdThEMjVcdTkxQ0RcdThCRDVcdTRFNUZcdTZDQTFcdTc1MjhcdUZGMUFcdTUxQkJcdTdFRDNcdTUyMzBcdTVCQzZcdTc4MDFcdTUzRDhcdTY2RjRcdTYyMTYgcmVzZXRUb2tlblxyXG4gICAgICBsYXN0ID0geyBvazogZmFsc2UsIG1lc3NhZ2UsIGNvZGU6ICd1bmF1dGhvcml6ZWQnIH1cclxuICAgICAgYmxvY2tlZCA9IHsgcGFzc3dvcmQ6IHB3LCBjb2RlOiAndW5hdXRob3JpemVkJywgbWVzc2FnZSwgdW50aWw6IEluZmluaXR5IH1cclxuICAgICAgdGhyb3cgbmV3IFNub3dMdW1hV2ViVWlFcnJvcihtZXNzYWdlLCB7IHN0YXR1czogcmVzcG9uc2Uuc3RhdHVzLCBjb2RlOiAndW5hdXRob3JpemVkJyB9KVxyXG4gICAgfVxyXG4gICAgcmVnaXN0ZXJTZWNyZXQoYm9keS50b2tlbilcclxuICAgIHRva2VuID0gYm9keS50b2tlblxyXG4gICAgdG9rZW5BdCA9IERhdGUubm93KClcclxuICAgIHRva2VuUGFzc3dvcmQgPSBwd1xyXG4gICAgYmxvY2tlZCA9IG51bGxcclxuICAgIGxhc3QgPSB7IG9rOiB0cnVlLCBtZXNzYWdlOiAnJywgY29kZTogJycgfVxyXG4gICAgcmV0dXJuIHRva2VuXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTc2N0JcdTVGNTVcdTYzNjIgdG9rZW5cdUZGMDgzMCBcdTUyMDZcdTk0OUZcdTUxODVcdTU5MERcdTc1MjhcdUZGMUJcdTU0MENcdTRFMDBcdTY1RjZcdTUyM0JcdTUzRUFcdTUzRDFcdTRFMDBcdTZCMjFcdThCRjdcdTZDNDJcdUZGMDlcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdThCQkZcdTk1RUVcdTRFRTRcdTcyNENcdTMwMDJcclxuICAgKi9cclxuICBhc3luYyBmdW5jdGlvbiBsb2dpbigpOiBQcm9taXNlPHN0cmluZz4ge1xyXG4gICAgY29uc3QgcHcgPSBwYXNzd29yZCgpXHJcbiAgICBpZiAodG9rZW4gJiYgdG9rZW5QYXNzd29yZCA9PT0gcHcgJiYgRGF0ZS5ub3coKSAtIHRva2VuQXQgPCBUT0tFTl9UVEwpIHJldHVybiB0b2tlblxyXG4gICAgaWYgKCFwdykgdGhyb3cgbmV3IFNub3dMdW1hV2ViVWlFcnJvcignXHU4RkQ4XHU2Q0ExXHU2MkZGXHU1MjMwIFNub3dMdW1hIFx1NjNBN1x1NTIzNlx1NTNGMFx1NUJDNlx1NzgwMScsIHsgY29kZTogJ25vLXBhc3N3b3JkJyB9KVxyXG4gICAgY29uc3QgYmxvY2sgPSBhY3RpdmVCbG9jayhwdylcclxuICAgIGlmIChibG9jaykge1xyXG4gICAgICBjb25zdCB3YWl0ID0gYmxvY2sudW50aWwgPT09IEluZmluaXR5ID8gMCA6IE1hdGgubWF4KDEsIE1hdGguY2VpbCgoYmxvY2sudW50aWwgLSBEYXRlLm5vdygpKSAvIDEwMDApKVxyXG4gICAgICBjb25zdCBtZXNzYWdlID0gYmxvY2suY29kZSA9PT0gJ2xvY2tlZCcgJiYgd2FpdCA/IGBcdTc2N0JcdTVGNTVcdTVDMURcdThCRDVcdThGQzdcdTU5MUFcdUZGMENcdThCRjcgJHt3YWl0fSBcdTc5RDJcdTU0MEVcdTkxQ0RcdThCRDVgIDogYmxvY2subWVzc2FnZVxyXG4gICAgICB0aHJvdyBuZXcgU25vd0x1bWFXZWJVaUVycm9yKG1lc3NhZ2UsIHsgY29kZTogYmxvY2suY29kZSB9KVxyXG4gICAgfVxyXG4gICAgaWYgKCFpbmZsaWdodCkge1xyXG4gICAgICBpbmZsaWdodCA9IGRvTG9naW4ocHcpLmZpbmFsbHkoKCkgPT4ge1xyXG4gICAgICAgIGluZmxpZ2h0ID0gbnVsbFxyXG4gICAgICB9KVxyXG4gICAgfVxyXG4gICAgcmV0dXJuIGluZmxpZ2h0XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdThDMDNcdTRFMDBcdTRFMkFcdTYzQTdcdTUyMzZcdTUzRjBcdTYzQTVcdTUzRTNcdTMwMDJcclxuICAgKiBAcGFyYW0gcGF0aCBcdTc2RjhcdTVCRjlcdThERUZcdTVGODRcdUZGMENcdTRGOEJcdTU5ODIgL2FwaS9wcm9jZXNzZXNcdTMwMDJcclxuICAgKiBAcGFyYW0gaW5pdCBcdThCRjdcdTZDNDJcdTUzQzJcdTY1NzBcdTMwMDJcclxuICAgKiBAcGFyYW0gYXV0aCBcdTY2MkZcdTU0MjZcdTVFMjYgdG9rZW5cdUZGMDhcdTc2N0JcdTVGNTVcdTMwMDFcdTcyQjZcdTYwMDFcdTYzQTVcdTUzRTNcdTRFMERcdTk3MDBcdTg5ODFcdUZGMDlcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTg5RTNcdTY3OTBcdTU0MEVcdTc2ODRcdTU0Q0RcdTVFOTRcdTRGNTNcdTMwMDJcclxuICAgKi9cclxuICBhc3luYyBmdW5jdGlvbiBhcGk8VD4ocGF0aDogc3RyaW5nLCBpbml0OiB7IG1ldGhvZD86IHN0cmluZzsgYm9keT86IHVua25vd24gfSA9IHt9LCBhdXRoID0gdHJ1ZSk6IFByb21pc2U8VD4ge1xyXG4gICAgY29uc3QgaGVhZGVyczogUmVjb3JkPHN0cmluZywgc3RyaW5nPiA9IHsgJ2NvbnRlbnQtdHlwZSc6ICdhcHBsaWNhdGlvbi9qc29uJyB9XHJcbiAgICBpZiAoYXV0aCkgaGVhZGVyc1sneC1zbm93bHVtYS10b2tlbiddID0gYXdhaXQgbG9naW4oKVxyXG4gICAgbGV0IHJlc3BvbnNlOiBSZXNwb25zZVxyXG4gICAgdHJ5IHtcclxuICAgICAgcmVzcG9uc2UgPSBhd2FpdCBmZXRjaChiYXNlKCkgKyBwYXRoLCB7XHJcbiAgICAgICAgbWV0aG9kOiBpbml0Lm1ldGhvZCA/PyAnR0VUJyxcclxuICAgICAgICBoZWFkZXJzLFxyXG4gICAgICAgIGJvZHk6IGluaXQuYm9keSA9PT0gdW5kZWZpbmVkID8gdW5kZWZpbmVkIDogSlNPTi5zdHJpbmdpZnkoaW5pdC5ib2R5KSxcclxuICAgICAgICBzaWduYWw6IEFib3J0U2lnbmFsLnRpbWVvdXQoMjAwMDApLFxyXG4gICAgICB9KVxyXG4gICAgfSBjYXRjaCAoZXJyb3IpIHtcclxuICAgICAgdGhyb3cgbmV3IFNub3dMdW1hV2ViVWlFcnJvcihgXHU4RkRFXHU0RTBEXHU0RTBBIFNub3dMdW1hIFx1NjNBN1x1NTIzNlx1NTNGMFx1RkYwOCR7YmFzZSgpfVx1RkYwOVx1RkYxQSR7KGVycm9yIGFzIEVycm9yKS5tZXNzYWdlfWAsIHtcclxuICAgICAgICBjb2RlOiAnb2ZmbGluZScsXHJcbiAgICAgIH0pXHJcbiAgICB9XHJcbiAgICBjb25zdCBib2R5ID0gKGF3YWl0IHJlc3BvbnNlLmpzb24oKS5jYXRjaCgoKSA9PiAoe30pKSkgYXMgVCAmIHsgbWVzc2FnZT86IHN0cmluZyB9XHJcbiAgICBpZiAocmVzcG9uc2Uuc3RhdHVzID09PSA0MDEgJiYgYXV0aCkge1xyXG4gICAgICAvLyB0b2tlbiBcdThGQzdcdTY3MUYgLyBTbm93THVtYSBcdTkxQ0RcdTU0MkZcdUZGMUFcdTUzRUFcdTZFMDUgdG9rZW5cdUZGMENcdTRFMEJcdTZCMjFcdTY0Q0RcdTRGNUNcdTRGMUFcdTkxQ0RcdTY1QjBcdTc2N0JcdTVGNTVcdTRFMDBcdTZCMjFcclxuICAgICAgdG9rZW4gPSAnJ1xyXG4gICAgICBsYXN0ID0geyBvazogZmFsc2UsIG1lc3NhZ2U6ICdcdTYzQTdcdTUyMzZcdTUzRjBcdTc2N0JcdTVGNTVcdTVERjJcdTU5MzFcdTY1NDhcdUZGMENcdTRFMEJcdTZCMjFcdTY0Q0RcdTRGNUNcdTRGMUFcdTgxRUFcdTUyQThcdTkxQ0RcdTY1QjBcdTc2N0JcdTVGNTUnLCBjb2RlOiAnc3RhbGUnIH1cclxuICAgIH1cclxuICAgIGlmICghcmVzcG9uc2Uub2spIHtcclxuICAgICAgdGhyb3cgbmV3IFNub3dMdW1hV2ViVWlFcnJvcihib2R5Py5tZXNzYWdlIHx8IGBTbm93THVtYSBcdTYzQTdcdTUyMzZcdTUzRjBcdThGRDRcdTU2REUgSFRUUCAke3Jlc3BvbnNlLnN0YXR1c31gLCB7XHJcbiAgICAgICAgc3RhdHVzOiByZXNwb25zZS5zdGF0dXMsXHJcbiAgICAgICAgY29kZTogcmVzcG9uc2Uuc3RhdHVzID09PSA0MDEgPyAndW5hdXRob3JpemVkJyA6ICcnLFxyXG4gICAgICB9KVxyXG4gICAgfVxyXG4gICAgcmV0dXJuIGJvZHlcclxuICB9XHJcblxyXG4gIHJldHVybiB7XHJcbiAgICBiYXNlLFxyXG4gICAgbG9naW4sXHJcbiAgICBsb2dpblN0YXRlKCk6IHsgb2s6IGJvb2xlYW47IG1lc3NhZ2U6IHN0cmluZzsgY29kZTogc3RyaW5nIH0ge1xyXG4gICAgICAvLyBcdTUxQjdcdTUzNzRcdTRFMkRcdTc2ODRcdTc5RDJcdTY1NzBcdTg5ODFcdTczQjBcdTdCOTdcdUZGMENcdTk3NjJcdTY3N0ZcdTZCQ0YgMiBcdTc5RDJcdThGNkVcdThCRTJcdTYyNERcdTgwRkRcdTc3MEJcdTUyMzBcdTUwMTJcdThCQTFcdTY1RjZcdTU3MjhcdThENzBcclxuICAgICAgY29uc3QgYmxvY2sgPSBhY3RpdmVCbG9jayhwYXNzd29yZCgpKVxyXG4gICAgICBpZiAoYmxvY2sgJiYgYmxvY2suY29kZSA9PT0gJ2xvY2tlZCcpIHtcclxuICAgICAgICBjb25zdCB3YWl0ID0gTWF0aC5tYXgoMSwgTWF0aC5jZWlsKChibG9jay51bnRpbCAtIERhdGUubm93KCkpIC8gMTAwMCkpXHJcbiAgICAgICAgcmV0dXJuIHsgb2s6IGZhbHNlLCBtZXNzYWdlOiBgXHU3NjdCXHU1RjU1XHU1QzFEXHU4QkQ1XHU4RkM3XHU1OTFBXHVGRjBDXHU4QkY3ICR7d2FpdH0gXHU3OUQyXHU1NDBFXHU5MUNEXHU4QkQ1YCwgY29kZTogJ2xvY2tlZCcgfVxyXG4gICAgICB9XHJcbiAgICAgIHJldHVybiB7IC4uLmxhc3QgfVxyXG4gICAgfSxcclxuICAgIGFzeW5jIHJ1bm5pbmcoKTogUHJvbWlzZTxib29sZWFuPiB7XHJcbiAgICAgIHRyeSB7XHJcbiAgICAgICAgY29uc3QgcmVzcG9uc2UgPSBhd2FpdCBmZXRjaChgJHtiYXNlKCl9L2FwaS9zdGF0dXNgLCB7IHNpZ25hbDogQWJvcnRTaWduYWwudGltZW91dCgzMDAwKSB9KVxyXG4gICAgICAgIHJldHVybiByZXNwb25zZS5zdGF0dXMgPiAwXHJcbiAgICAgIH0gY2F0Y2gge1xyXG4gICAgICAgIHJldHVybiBmYWxzZVxyXG4gICAgICB9XHJcbiAgICB9LFxyXG4gICAgaGFzVG9rZW4oKTogYm9vbGVhbiB7XHJcbiAgICAgIHJldHVybiBCb29sZWFuKHRva2VuICYmIHRva2VuUGFzc3dvcmQgPT09IHBhc3N3b3JkKCkgJiYgRGF0ZS5ub3coKSAtIHRva2VuQXQgPCBUT0tFTl9UVEwpXHJcbiAgICB9LFxyXG4gICAgYXN5bmMgcHJvY2Vzc2VzKCk6IFByb21pc2U8U25vd0x1bWFQcm9jZXNzW10+IHtcclxuICAgICAgY29uc3QgYm9keSA9IGF3YWl0IGFwaTx7IGxpc3Q/OiB1bmtub3duW10gfT4oJy9hcGkvcHJvY2Vzc2VzJylcclxuICAgICAgY29uc3QgbGlzdCA9IEFycmF5LmlzQXJyYXkoYm9keS5saXN0KSA/IGJvZHkubGlzdCA6IFtdXHJcbiAgICAgIHJldHVybiBsaXN0Lm1hcCh0b1Byb2Nlc3MpLmZpbHRlcigoaXRlbSk6IGl0ZW0gaXMgU25vd0x1bWFQcm9jZXNzID0+IGl0ZW0gIT09IG51bGwpXHJcbiAgICB9LFxyXG4gICAgLyoqXHJcbiAgICAgKiBcdThCQTkgU25vd0x1bWEgXHU5MUNEXHU2NUIwXHU2M0EyXHU2RDRCXHU2N0QwXHU0RTJBXHU4RkRCXHU3QTBCXHU3NjdCXHU1RjU1XHU3Njg0XHU4RDI2XHU1M0Y3XHVGRjA4XHU0RjFBXHU1RjNBXHU1MjM2XHU0RjVDXHU1RTlGXHU1QjgzXHU3Njg0XHU4RDI2XHU1M0Y3XHU3RjEzXHU1QjU4XHVGRjA5XHUzMDAyXHJcbiAgICAgKiBAcGFyYW0gcGlkIFx1OEZEQlx1N0EwQlx1NTNGN1x1MzAwMlxyXG4gICAgICogQHJldHVybnMgXHU2NzAwXHU2NUIwXHU4RkRCXHU3QTBCXHU0RkUxXHU2MDZGXHVGRjFCXHU2M0E3XHU1MjM2XHU1M0YwXHU2Q0ExXHU3RUQ5XHU1NkRFXHU2NzY1XHU2NUY2XHU2NjJGIG51bGxcdTMwMDJcclxuICAgICAqL1xyXG4gICAgYXN5bmMgcmVmcmVzaFByb2Nlc3MocGlkOiBudW1iZXIpOiBQcm9taXNlPFNub3dMdW1hUHJvY2VzcyB8IG51bGw+IHtcclxuICAgICAgY29uc3QgYm9keSA9IGF3YWl0IGFwaTx7IHN1Y2Nlc3M/OiBib29sZWFuOyBwcm9jZXNzPzogdW5rbm93biB9PignL2FwaS9wcm9jZXNzZXMvJyArIHBpZCArICcvcmVmcmVzaCcsIHtcclxuICAgICAgICBtZXRob2Q6ICdQT1NUJyxcclxuICAgICAgfSlcclxuICAgICAgcmV0dXJuIGJvZHkuc3VjY2VzcyA9PT0gdHJ1ZSA/IHRvUHJvY2Vzcyhib2R5LnByb2Nlc3MpIDogbnVsbFxyXG4gICAgfSxcclxuICAgIGFzeW5jIGxvYWQocGlkOiBudW1iZXIpOiBQcm9taXNlPHsgb2s6IGJvb2xlYW47IG1lc3NhZ2U6IHN0cmluZyB9PiB7XHJcbiAgICAgIGNvbnN0IGJvZHkgPSBhd2FpdCBhcGk8eyBzdWNjZXNzPzogYm9vbGVhbjsgbWVzc2FnZT86IHN0cmluZyB9PihgL2FwaS9wcm9jZXNzZXMvJHtwaWR9L2xvYWRgLCB7IG1ldGhvZDogJ1BPU1QnIH0pXHJcbiAgICAgIHJldHVybiB7IG9rOiBib2R5LnN1Y2Nlc3MgPT09IHRydWUsIG1lc3NhZ2U6IGJvZHkubWVzc2FnZSB8fCAoYm9keS5zdWNjZXNzID8gJycgOiAnXHU2Q0U4XHU1MTY1XHU1OTMxXHU4RDI1JykgfVxyXG4gICAgfSxcclxuICAgIGFzeW5jIHVubG9hZChwaWQ6IG51bWJlcik6IFByb21pc2U8eyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nIH0+IHtcclxuICAgICAgY29uc3QgYm9keSA9IGF3YWl0IGFwaTx7IHN1Y2Nlc3M/OiBib29sZWFuOyBtZXNzYWdlPzogc3RyaW5nIH0+KGAvYXBpL3Byb2Nlc3Nlcy8ke3BpZH0vdW5sb2FkYCwge1xyXG4gICAgICAgIG1ldGhvZDogJ1BPU1QnLFxyXG4gICAgICB9KVxyXG4gICAgICByZXR1cm4geyBvazogYm9keS5zdWNjZXNzID09PSB0cnVlLCBtZXNzYWdlOiBib2R5Lm1lc3NhZ2UgfHwgKGJvZHkuc3VjY2VzcyA/ICcnIDogJ1x1NjRBNFx1OTUwMFx1NTkzMVx1OEQyNScpIH1cclxuICAgIH0sXHJcbiAgICByZXNldFRva2VuKCk6IHZvaWQge1xyXG4gICAgICB0b2tlbiA9ICcnXHJcbiAgICAgIHRva2VuQXQgPSAwXHJcbiAgICAgIHRva2VuUGFzc3dvcmQgPSAnJ1xyXG4gICAgICBibG9ja2VkID0gbnVsbFxyXG4gICAgICBsYXN0ID0ge1xyXG4gICAgICAgIG9rOiBmYWxzZSxcclxuICAgICAgICBtZXNzYWdlOiAnXHU4RkQ4XHU2Q0ExXHU5QThDXHU4QkMxXHU2M0E3XHU1MjM2XHU1M0YwXHU3NjdCXHU1RjU1XHVGRjFCXHU3MEI5XHUzMDBDXHU2M0E1XHU1MTY1XHUzMDBEXHU2MjE2XHUzMDBDXHU3NzBCXHU3NzBCXHU2NzA5XHU1NEVBXHU0RTlCIFFRIFx1OEZEQlx1N0EwQlx1MzAwRFx1NjVGNlx1NjI0RFx1NEYxQVx1NzY3Qlx1NUY1NScsXHJcbiAgICAgICAgY29kZTogJ3Vua25vd24nLFxyXG4gICAgICB9XHJcbiAgICB9LFxyXG4gIH1cclxufVxyXG4iLCAiLy8gTHVtYSBcdTAwQjcgXHU5NzYyXHU2NzdGIEhUVFAgXHU1QzQyXHVGRjFBXHU2MjhBIC9sdW1hL2FwaS8qIFx1NzY4NFx1OERFRlx1NzUzMVx1NjMwMlx1NTIzMFx1NUJCRlx1NEUzQiB3ZWJTZXJ2ZXIgXHU0RTBBXHUzMDAyXHJcbi8vXHJcbi8vIFx1NTIwNlx1NUM0Mlx1RkYxQVx1OEZEOVx1OTFDQ1x1NTNFQVx1NTA1QVx1MzAwQ0hUVFAgXHU4QkVEXHU0RTQ5XHUzMDBEXHUyMDE0XHUyMDE0XHU4QkZCXHU4QkY3XHU2QzQyXHU0RjUzXHUzMDAxXHU2MkZDIEpTT04gXHU1NENEXHU1RTk0XHUzMDAxXHU1MzA1XHU1RjAyXHU1RTM4XHUzMDAxXHU4OUUzXHU2NzkwXHU2N0U1XHU4QkUyXHU1M0MyXHU2NTcwXHVGRjFCXHJcbi8vIFx1NEUxQVx1NTJBMVx1NTIyNFx1NjVBRFx1OEY2Q1x1NTNEMVx1N0VEOSBob3N0L2NvbnRyb2wudHNcdUZGMDhTbm93THVtYSBcdTYzQTdcdTUyMzZcdTk3NjJcdUZGMDlcdTRFMEUgcXEtbXNnLXN0b3JlXHVGRjA4XHU2MTFGXHU3N0U1XHU1QzQyXHVGRjA5XHUzMDAyXHJcbi8vIFx1NjI0MFx1NEVFNVx1NTJBMFx1NEUwMFx1Njc2MVx1NjVCMFx1NjNBNVx1NTNFM1x1NjVGNlx1RkYwQ1x1NTNFQVx1OTcwMFx1ODk4MVx1NTcyOCBjb250cm9sIC8gcnVudGltZSBcdTUyQTBcdTRFMDBcdTRFMkFcdTY1QjlcdTZDRDVcdTMwMDJcclxuXHJcbmltcG9ydCB0eXBlIHsgRGlzcG9zYWJsZSwgSHR0cFJlcXVlc3QsIEh0dHBSZXNwb25zZSwgV2ViU2VydmVyU2VydmljZSB9IGZyb20gJy4uL3R5cGVzL2hvc3QtY29udGV4dC5qcydcclxuaW1wb3J0IHsgcmVkYWN0IH0gZnJvbSAnLi4vY29yZS9yZWRhY3QuanMnXHJcbmltcG9ydCB0eXBlIHsgRmVlZFJ1bnRpbWUgfSBmcm9tICcuLi9xcS1tc2ctc3RvcmUvaW5kZXguanMnXHJcbmltcG9ydCB0eXBlIHsgTHVtYUNvbnRyb2wgfSBmcm9tICcuL2NvbnRyb2wuanMnXHJcblxyXG4vKiogXHU0RTAwXHU2NzYxXHU4REVGXHU3NTMxXHU3Njg0XHU1OTA0XHU3NDA2XHU1MUZEXHU2NTcwXHVGRjFBXHU4RkQ0XHU1NkRFXHU3Njg0XHU1QkY5XHU4QzYxXHU0RjFBXHU4OEFCXHU1RThGXHU1MjE3XHU1MzE2XHU2MjEwIEpTT05cdTMwMDIgKi9cclxudHlwZSBIYW5kbGVyID0gKHJlcTogSHR0cFJlcXVlc3QsIHJlczogSHR0cFJlc3BvbnNlKSA9PiB1bmtub3duIHwgUHJvbWlzZTx1bmtub3duPlxyXG5cclxuLyoqIFx1NkNFOFx1NTE4Q1x1OERFRlx1NzUzMVx1OTcwMFx1ODk4MVx1NzY4NFx1NEY5RFx1OEQ1Nlx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIFJlZ2lzdGVyUm91dGVzT3B0aW9ucyB7XHJcbiAgLyoqIFx1NUJCRlx1NEUzQlx1NjNEMFx1NEY5Qlx1NzY4NFx1OTc2Mlx1Njc3RiBIVFRQIFx1NjcwRFx1NTJBMVx1MzAwMiAqL1xyXG4gIHdlYlNlcnZlcjogV2ViU2VydmVyU2VydmljZVxyXG4gIC8qKiBcdTVCQkZcdTRFM0JcdTc1MUZcdTU0N0RcdTU0NjhcdTY3MUZcdTZDRThcdTUxOENcdTU2NjhcdUZGMDhjdHguZWZmZWN0XHVGRjA5XHVGRjBDXHU3NTI4XHU2NzY1XHU1NzI4XHU2M0QyXHU0RUY2XHU1Mzc4XHU4RjdEXHU2NUY2XHU2NDU4XHU2Mzg5XHU4REVGXHU3NTMxXHUzMDAyICovXHJcbiAgZWZmZWN0KGluc3RhbGw6ICgpID0+IERpc3Bvc2FibGUgfCB2b2lkLCBsYWJlbD86IHN0cmluZyk6IHZvaWRcclxuICAvKiogXHU2M0E1XHU1M0UzXHU1MjREXHU3RjAwXHVGRjBDXHU0RjhCXHU1OTgyIC9sdW1hL2FwaVx1MzAwMiAqL1xyXG4gIHByZWZpeDogc3RyaW5nXHJcbiAgLyoqIFx1OEZERVx1NjNBNVx1NjNBN1x1NTIzNlx1OTc2Mlx1MzAwMiAqL1xyXG4gIGNvbnRyb2w6IEx1bWFDb250cm9sXHJcbiAgLyoqIFx1NjExRlx1NzdFNVx1NUM0Mlx1OEZEMFx1ODg0Q1x1NjVGNlx1RkYwOFx1Njc0M1x1OTY1MCAvIFx1NUI1OFx1NTBBOCAvIFx1NTZERVx1ODg2NSAvIFx1NkUwNVx1OTY2NFx1RkYwOVx1MzAwMiAqL1xyXG4gIHJ1bnRpbWU6IEZlZWRSdW50aW1lXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTZDRThcdTUxOENcdTUxNjhcdTkwRThcdTk3NjJcdTY3N0ZcdTYzQTVcdTUzRTNcdTMwMDJcclxuICogQHBhcmFtIG9wdGlvbnMgXHU4OUMxIFJlZ2lzdGVyUm91dGVzT3B0aW9uc1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTY1RTBcdUZGMDhcdThERUZcdTc1MzFcdTk2OEZcdTYzRDJcdTRFRjZcdTc1MUZcdTU0N0RcdTU0NjhcdTY3MUZcdTgxRUFcdTUyQThcdTZDRThcdTk1MDBcdUZGMDlcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiByZWdpc3RlclJvdXRlcyhvcHRpb25zOiBSZWdpc3RlclJvdXRlc09wdGlvbnMpOiB2b2lkIHtcclxuICBjb25zdCB7IHdlYlNlcnZlciwgZWZmZWN0LCBwcmVmaXgsIGNvbnRyb2wsIHJ1bnRpbWUgfSA9IG9wdGlvbnNcclxuXHJcbiAgLyoqXHJcbiAgICogXHU4RkQ0XHU1NkRFIEpTT04gXHU1NENEXHU1RTk0XHUzMDAyXHJcbiAgICogQHBhcmFtIHJlcyBcdTU0Q0RcdTVFOTRcdTVCRjlcdThDNjFcdTMwMDJcclxuICAgKiBAcGFyYW0gY29kZSBIVFRQIFx1NzJCNlx1NjAwMVx1NzgwMVx1MzAwMlxyXG4gICAqIEBwYXJhbSBib2R5IFx1NTRDRFx1NUU5NFx1NEY1M1x1RkYwOFx1ODFFQVx1NTJBOCBKU09OIFx1NUU4Rlx1NTIxN1x1NTMxNlx1RkYwOVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIHNlbmQocmVzOiBIdHRwUmVzcG9uc2UsIGNvZGU6IG51bWJlciwgYm9keTogdW5rbm93bik6IHZvaWQge1xyXG4gICAgdHJ5IHtcclxuICAgICAgcmVzLnN0YXR1c0NvZGUgPSBjb2RlXHJcbiAgICAgIHJlcy5zZXRIZWFkZXI/LignY29udGVudC10eXBlJywgJ2FwcGxpY2F0aW9uL2pzb247IGNoYXJzZXQ9dXRmLTgnKVxyXG4gICAgICByZXMuc2V0SGVhZGVyPy4oJ2NhY2hlLWNvbnRyb2wnLCAnbm8tc3RvcmUnKVxyXG4gICAgICByZXMuZW5kPy4oSlNPTi5zdHJpbmdpZnkoYm9keSkpXHJcbiAgICB9IGNhdGNoIHtcclxuICAgICAgLy8gXHU4RkRFXHU2M0E1XHU1REYyXHU3RUNGXHU2NUFEXHU0RTg2XHVGRjBDXHU1MTk5XHU0RTBEXHU4RkRCXHU1M0JCXHU1QzMxXHU3Qjk3XHU0RTg2XHJcbiAgICB9XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdThCRkJcdTVCOENcdTY1NzRcdTRFMkFcdThCRjdcdTZDNDJcdTRGNTNcdTVFNzZcdTg5RTNcdTY3OTBcdTYyMTAgSlNPTlx1RkYxQlx1ODlFM1x1Njc5MFx1NTkzMVx1OEQyNVx1N0VEOVx1N0E3QVx1NUJGOVx1OEM2MVx1MzAwMlxyXG4gICAqIEBwYXJhbSByZXEgXHU4QkY3XHU2QzQyXHU1QkY5XHU4QzYxXHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU4OUUzXHU2NzkwXHU3RUQzXHU2NzlDXHUzMDAyXHJcbiAgICovXHJcbiAgYXN5bmMgZnVuY3Rpb24gcmVhZEJvZHkocmVxOiBIdHRwUmVxdWVzdCk6IFByb21pc2U8dW5rbm93bj4ge1xyXG4gICAgbGV0IHRleHQgPSAnJ1xyXG4gICAgdHJ5IHtcclxuICAgICAgZm9yIGF3YWl0IChjb25zdCBjaHVuayBvZiByZXEpIHRleHQgKz0gdHlwZW9mIGNodW5rID09PSAnc3RyaW5nJyA/IGNodW5rIDogQnVmZmVyLmZyb20oY2h1bmspLnRvU3RyaW5nKCd1dGY4JylcclxuICAgIH0gY2F0Y2gge1xyXG4gICAgICByZXR1cm4ge31cclxuICAgIH1cclxuICAgIHRyeSB7XHJcbiAgICAgIHJldHVybiBKU09OLnBhcnNlKHRleHQgfHwgJ3t9JykgYXMgdW5rbm93blxyXG4gICAgfSBjYXRjaCB7XHJcbiAgICAgIHJldHVybiB7fVxyXG4gICAgfVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU0RUNFXHU4QkY3XHU2QzQyXHU0RjUzXHU5MUNDXHU1M0Q2XHU4RkRCXHU3QTBCXHU1M0Y3XHVGRjFCXHU2Q0ExXHU3RUQ5XHU2MjE2XHU0RTBEXHU2NjJGXHU2QjYzXHU2NTc0XHU2NTcwXHU1QzMxXHU4RkQ0XHU1NkRFIHVuZGVmaW5lZFx1MzAwMlxyXG4gICAqIEBwYXJhbSBib2R5IFx1ODlFM1x1Njc5MFx1NTQwRVx1NzY4NFx1OEJGN1x1NkM0Mlx1NEY1M1x1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NTQwOFx1NkNENVx1NzY4NCBwaWQgXHU2MjE2IHVuZGVmaW5lZFx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIHBpZE9mKGJvZHk6IHVua25vd24pOiBudW1iZXIgfCB1bmRlZmluZWQge1xyXG4gICAgY29uc3Qgc3JjID0gYm9keSAmJiB0eXBlb2YgYm9keSA9PT0gJ29iamVjdCcgPyAoYm9keSBhcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPikgOiB7fVxyXG4gICAgY29uc3QgdmFsdWUgPSB0eXBlb2Ygc3JjLnBpZCA9PT0gJ251bWJlcicgPyBzcmMucGlkIDogTnVtYmVyKHNyYy5waWQpXHJcbiAgICByZXR1cm4gTnVtYmVyLmlzSW50ZWdlcih2YWx1ZSkgJiYgdmFsdWUgPiAwID8gdmFsdWUgOiB1bmRlZmluZWRcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NjI2N1x1ODg0Q1x1NTkwNFx1NzQwNlx1NTFGRFx1NjU3MFx1NUU3Nlx1NjI4QVx1N0VEM1x1Njc5Q1x1NTE5OVx1NjIxMCBKU09OXHVGRjFCXHU1RjAyXHU1RTM4XHU0RTVGXHU1MzA1XHU2MjEwIDIwMCArIG9rOmZhbHNlXHVGRjA4XHU5NzYyXHU2NzdGXHU3RURGXHU0RTAwXHU1OTA0XHU3NDA2XHVGRjA5XHUzMDAyXHJcbiAgICogQHBhcmFtIHJlcyBcdTU0Q0RcdTVFOTRcdTVCRjlcdThDNjFcdTMwMDJcclxuICAgKiBAcGFyYW0gaGFuZGxlciBcdTU5MDRcdTc0MDZcdTUxRkRcdTY1NzBcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICAgKi9cclxuICBhc3luYyBmdW5jdGlvbiBhbnN3ZXIocmVzOiBIdHRwUmVzcG9uc2UsIGhhbmRsZXI6ICgpID0+IHVua25vd24gfCBQcm9taXNlPHVua25vd24+KTogUHJvbWlzZTx2b2lkPiB7XHJcbiAgICB0cnkge1xyXG4gICAgICBjb25zdCByZXN1bHQgPSBhd2FpdCBoYW5kbGVyKClcclxuICAgICAgaWYgKHJlc3VsdCAhPT0gdW5kZWZpbmVkKSBzZW5kKHJlcywgMjAwLCByZXN1bHQpXHJcbiAgICB9IGNhdGNoIChlcnJvcikge1xyXG4gICAgICBzZW5kKHJlcywgMjAwLCB7IG9rOiBmYWxzZSwgbWVzc2FnZTogcmVkYWN0KChlcnJvciBhcyBFcnJvcik/Lm1lc3NhZ2UgPz8gU3RyaW5nKGVycm9yKSkgfSlcclxuICAgIH1cclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NkNFOFx1NTE4Q1x1NEUwMFx1Njc2MVx1N0NCRVx1Nzg2RVx1OERFRlx1NUY4NFx1NzY4NFx1OTc2Mlx1Njc3Rlx1NjNBNVx1NTNFM1x1RkYwQ1x1NjNEMlx1NEVGNlx1NTM3OFx1OEY3RFx1NjVGNlx1ODFFQVx1NTJBOFx1NjQ1OFx1NjM4OVx1MzAwMlxyXG4gICAqIEBwYXJhbSBwYXRoIFx1NzZGOFx1NUJGOSBwcmVmaXggXHU3Njg0XHU4REVGXHU1Rjg0XHUzMDAyXHJcbiAgICogQHBhcmFtIGhhbmRsZXIgXHU1OTA0XHU3NDA2XHU1MUZEXHU2NTcwXHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gcm91dGUocGF0aDogc3RyaW5nLCBoYW5kbGVyOiBIYW5kbGVyKTogdm9pZCB7XHJcbiAgICBlZmZlY3QoXHJcbiAgICAgICgpID0+XHJcbiAgICAgICAgd2ViU2VydmVyLnJlZ2lzdGVyKHtcclxuICAgICAgICAgIGtpbmQ6ICdleGFjdCcsXHJcbiAgICAgICAgICBwYXRoOiBwcmVmaXggKyBwYXRoLFxyXG4gICAgICAgICAgaGFuZGxlcjogKHJlcSwgcmVzKSA9PiB7XHJcbiAgICAgICAgICAgIHZvaWQgYW5zd2VyKHJlcywgKCkgPT4gaGFuZGxlcihyZXEsIHJlcykpXHJcbiAgICAgICAgICB9LFxyXG4gICAgICAgIH0pLFxyXG4gICAgICBgbHVtYTogXHU4REVGXHU3NTMxICR7cGF0aH1gLFxyXG4gICAgKVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU0RUNFXHU2N0U1XHU4QkUyXHU0RTMyXHU5MUNDXHU1M0Q2XHU2NUU1XHU1RkQ3XHU2NzYxXHU2NTcwXHVGRjA4MVx1MjAxMzUwMFx1RkYwQ1x1OUVEOFx1OEJBNCAyMDBcdUZGMDlcdTMwMDJcclxuICAgKiBAcGFyYW0gcmVxIFx1OEJGN1x1NkM0Mlx1NUJGOVx1OEM2MVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NTQwOFx1NkNENVx1Njc2MVx1NjU3MFx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIGxvZ0xpbWl0KHJlcTogSHR0cFJlcXVlc3QpOiBudW1iZXIge1xyXG4gICAgdHJ5IHtcclxuICAgICAgY29uc3QgcXVlcnkgPSBuZXcgVVJMKHJlcS51cmwgPz8gJy8nLCAnaHR0cDovL3gnKS5zZWFyY2hQYXJhbXMuZ2V0KCdsaW1pdCcpXHJcbiAgICAgIGlmIChxdWVyeSkgcmV0dXJuIE1hdGgubWF4KDEsIE1hdGgubWluKDUwMCwgTnVtYmVyKHF1ZXJ5KSB8fCAyMDApKVxyXG4gICAgfSBjYXRjaCB7XHJcbiAgICAgIC8vIFVSTCBcdTRFMERcdTU0MDhcdTZDRDVcdTVDMzFcdTc1MjhcdTlFRDhcdThCQTRcdTY3NjFcdTY1NzBcclxuICAgIH1cclxuICAgIHJldHVybiAyMDBcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NEVDRVx1NjdFNVx1OEJFMlx1NEUzMlx1OTFDQ1x1NTNENlx1NkQ4OFx1NjA2Rlx1Njc2MVx1NjU3MFx1RkYwODFcdTIwMTMxMDAwXHVGRjBDXHU5RUQ4XHU4QkE0IDIwMFx1RkYwOVx1MzAwMlxyXG4gICAqIEBwYXJhbSByZXEgXHU4QkY3XHU2QzQyXHU1QkY5XHU4QzYxXHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU1NDA4XHU2Q0Q1XHU2NzYxXHU2NTcwXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gbWVzc2FnZUxpbWl0KHJlcTogSHR0cFJlcXVlc3QpOiBudW1iZXIge1xyXG4gICAgY29uc3QgcXVlcnkgPSBxdWVyeVZhbHVlKHJlcSwgJ2xpbWl0JylcclxuICAgIGlmIChxdWVyeSkgcmV0dXJuIE1hdGgubWF4KDEsIE1hdGgubWluKDEwMDAsIE51bWJlcihxdWVyeSkgfHwgMjAwKSlcclxuICAgIHJldHVybiAyMDBcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NkNFOFx1NTE4Q1x1NEUwMFx1Njc2MVx1NUUyNlx1NEYxQVx1OEJERCBpZCBcdTc2ODRcdTk3NjJcdTY3N0ZcdTYzQTVcdTUzRTNcdUZGMDhcdThERUZcdTVGODRcdTVGNjJcdTU5ODIgL2FjY2Vzcy86Y2hhdElkXHVGRjA5XHVGRjBDXHU2M0QyXHU0RUY2XHU1Mzc4XHU4RjdEXHU2NUY2XHU4MUVBXHU1MkE4XHU2NDU4XHU2Mzg5XHUzMDAyXHJcbiAgICogd2ViU2VydmVyIFx1NTNFQVx1OEJBNCBleGFjdCAvIHByZWZpeCBcdTRFMjRcdTc5Q0RcdTUzMzlcdTkxNERcdUZGMENcdTRFMTRcdTUyNERcdTdGMDBcdThERUZcdTVGODRcdTRFMERcdTgwRkRcdTVFMjZcdTdFRDNcdTVDM0VcdTY1OUNcdTY3NjBcdUZGMENcclxuICAgKiBcdTYyNDBcdTRFRTVcdThGRDlcdTkxQ0NcdTYzMDlcdTY1RTBcdTY1OUNcdTY3NjBcdTUyNERcdTdGMDBcdTZDRThcdTUxOENcdUZGMENcdTUxOERcdTgxRUFcdTVERjFcdTRFQ0UgVVJMIFx1NUMzRVx1NkJCNVx1NTNENlx1NEYxQVx1OEJERCBpZFx1MzAwMlxyXG4gICAqIEBwYXJhbSBiYXNlIFx1NzZGOFx1NUJGOSBwcmVmaXggXHU3Njg0XHU1MjREXHU3RjAwXHVGRjA4XHU0RTBEXHU1RTI2XHU3RUQzXHU1QzNFXHU2NTlDXHU2NzYwXHVGRjA5XHVGRjBDXHU0RjhCXHU1OTgyIC9hY2Nlc3NcdTMwMDJcclxuICAgKiBAcGFyYW0gaGFuZGxlciBcdTU5MDRcdTc0MDZcdTUxRkRcdTY1NzBcdUZGMENcdTdCMkNcdTRFMDBcdTRFMkFcdTUzQzJcdTY1NzBcdTY2MkZcdTg5RTNcdTc4MDFcdTU0MEVcdTc2ODRcdTRGMUFcdThCREQgaWRcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiByb3V0ZVByZWZpeChiYXNlOiBzdHJpbmcsIGhhbmRsZXI6IChjaGF0SWQ6IHN0cmluZywgcmVxOiBIdHRwUmVxdWVzdCkgPT4gdW5rbm93biB8IFByb21pc2U8dW5rbm93bj4pOiB2b2lkIHtcclxuICAgIGNvbnN0IGZ1bGwgPSBwcmVmaXggKyBiYXNlXHJcbiAgICBlZmZlY3QoXHJcbiAgICAgICgpID0+XHJcbiAgICAgICAgd2ViU2VydmVyLnJlZ2lzdGVyKHtcclxuICAgICAgICAgIGtpbmQ6ICdwcmVmaXgnLFxyXG4gICAgICAgICAgcGF0aDogZnVsbCxcclxuICAgICAgICAgIGhhbmRsZXI6IChyZXEsIHJlcykgPT4ge1xyXG4gICAgICAgICAgICB2b2lkIGFuc3dlcihyZXMsICgpID0+IHtcclxuICAgICAgICAgICAgICBjb25zdCBjaGF0SWQgPSBjaGF0SWRGcm9tKHJlcSwgYCR7ZnVsbH0vYClcclxuICAgICAgICAgICAgICBpZiAoY2hhdElkID09PSBudWxsKSByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6ICdcdTdGM0FcdTVDMTFcdTRGMUFcdThCREQgaWQnIH1cclxuICAgICAgICAgICAgICByZXR1cm4gaGFuZGxlcihjaGF0SWQsIHJlcSlcclxuICAgICAgICAgICAgfSlcclxuICAgICAgICAgIH0sXHJcbiAgICAgICAgfSksXHJcbiAgICAgIGBsdW1hOiBcdThERUZcdTc1MzEgJHtiYXNlfS86Y2hhdElkYCxcclxuICAgIClcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NEVDRSBVUkwgXHU5MUNDXHU1M0Q2XHU1MUZBXHU1MjREXHU3RjAwXHU1NDBFXHU5NzYyXHU3Njg0XHU0RjFBXHU4QkREIGlkIFx1NUU3Nlx1ODlFM1x1NzgwMVx1MzAwMlxyXG4gICAqIEBwYXJhbSByZXEgXHU4QkY3XHU2QzQyXHU1QkY5XHU4QzYxXHUzMDAyXHJcbiAgICogQHBhcmFtIGJhc2UgXHU1QjhDXHU2NTc0XHU1MjREXHU3RjAwXHVGRjA4XHU1NDJCXHU3RUQzXHU1QzNFXHU2NTlDXHU2NzYwXHVGRjA5XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU0RjFBXHU4QkREIGlkXHVGRjFCXHU4REVGXHU1Rjg0XHU0RTBEXHU1MzM5XHU5MTREXHU2MjE2XHU1QzNFXHU2QkI1XHU0RTNBXHU3QTdBXHU2NUY2XHU4RkQ0XHU1NkRFIG51bGxcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBjaGF0SWRGcm9tKHJlcTogSHR0cFJlcXVlc3QsIGJhc2U6IHN0cmluZyk6IHN0cmluZyB8IG51bGwge1xyXG4gICAgY29uc3QgcGF0aCA9IChyZXEudXJsID8/ICcvJykuc3BsaXQoJz8nKVswXSA/PyAnJ1xyXG4gICAgaWYgKCFwYXRoLnN0YXJ0c1dpdGgoYmFzZSkpIHJldHVybiBudWxsXHJcbiAgICBjb25zdCByZXN0ID0gcGF0aC5zbGljZShiYXNlLmxlbmd0aClcclxuICAgIGlmIChyZXN0ID09PSAnJykgcmV0dXJuIG51bGxcclxuICAgIHRyeSB7XHJcbiAgICAgIHJldHVybiBkZWNvZGVVUklDb21wb25lbnQocmVzdClcclxuICAgIH0gY2F0Y2gge1xyXG4gICAgICByZXR1cm4gcmVzdFxyXG4gICAgfVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU0RUNFXHU4QkY3XHU2QzQyXHU0RjUzXHU5MUNDXHU1M0Q2XHU4QkZCXHU1MTk5XHU1RjAwXHU1MTczXHVGRjFCXHU5NzVFXHU1RTAzXHU1QzE0XHU1MDNDXHU0RTAwXHU1RjhCXHU1RkZEXHU3NTY1XHUzMDAyXHJcbiAgICogQHBhcmFtIGJvZHkgXHU4OUUzXHU2NzkwXHU1NDBFXHU3Njg0XHU4QkY3XHU2QzQyXHU0RjUzXHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU1M0VBXHU1NDJCXHU1NDA4XHU2Q0Q1XHU1QjU3XHU2QkI1XHU3Njg0XHU4ODY1XHU0RTAxXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gYWNjZXNzUGF0Y2goYm9keTogdW5rbm93bik6IHsgcmVhZD86IGJvb2xlYW47IHdyaXRlPzogYm9vbGVhbiB9IHtcclxuICAgIGNvbnN0IHNyYyA9IGJvZHkgJiYgdHlwZW9mIGJvZHkgPT09ICdvYmplY3QnID8gKGJvZHkgYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj4pIDoge31cclxuICAgIGNvbnN0IHBhdGNoOiB7IHJlYWQ/OiBib29sZWFuOyB3cml0ZT86IGJvb2xlYW4gfSA9IHt9XHJcbiAgICBpZiAodHlwZW9mIHNyYy5yZWFkID09PSAnYm9vbGVhbicpIHBhdGNoLnJlYWQgPSBzcmMucmVhZFxyXG4gICAgaWYgKHR5cGVvZiBzcmMud3JpdGUgPT09ICdib29sZWFuJykgcGF0Y2gud3JpdGUgPSBzcmMud3JpdGVcclxuICAgIHJldHVybiBwYXRjaFxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU0RUNFXHU2N0U1XHU4QkUyXHU0RTMyXHU5MUNDXHU1M0Q2XHU0RTAwXHU0RTJBXHU1M0MyXHU2NTcwXHVGRjA4XHU1M0Q2XHU0RTBEXHU1MjMwXHU4RkQ0XHU1NkRFXHU3QTdBXHU0RTMyXHVGRjA5XHUzMDAyXHJcbiAgICogQHBhcmFtIHJlcSBcdThCRjdcdTZDNDJcdTVCRjlcdThDNjFcdTMwMDJcclxuICAgKiBAcGFyYW0gbmFtZSBcdTUzQzJcdTY1NzBcdTU0MERcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTUzQzJcdTY1NzBcdTUwM0NcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBxdWVyeVZhbHVlKHJlcTogSHR0cFJlcXVlc3QsIG5hbWU6IHN0cmluZyk6IHN0cmluZyB7XHJcbiAgICB0cnkge1xyXG4gICAgICByZXR1cm4gbmV3IFVSTChyZXEudXJsID8/ICcvJywgJ2h0dHA6Ly94Jykuc2VhcmNoUGFyYW1zLmdldChuYW1lKSA/PyAnJ1xyXG4gICAgfSBjYXRjaCB7XHJcbiAgICAgIHJldHVybiAnJ1xyXG4gICAgfVxyXG4gIH1cclxuXHJcbiAgcm91dGUoJy9zdGF0dXMnLCAoKSA9PiBjb250cm9sLnN0YXR1cygpKVxyXG5cclxuICByb3V0ZSgnL2NvbmZpZycsIGFzeW5jIChyZXEpID0+IHtcclxuICAgIC8vIEdFVCBcdThCRkJcdTkxNERcdTdGNkVcdUZGMENQT1NUIFx1NUI1OFx1OTE0RFx1N0Y2RVx1RkYwOFx1NTQyQiB0b2tlblx1RkYwQ1x1NjcyQ1x1NjczQVx1OTc2Mlx1Njc3Rlx1ODFFQVx1NURGMVx1NzUyOFx1RkYwOVxyXG4gICAgaWYgKHJlcS5tZXRob2QgIT09ICdQT1NUJykgcmV0dXJuIGNvbnRyb2wuY29uZmlnKClcclxuICAgIHJldHVybiBjb250cm9sLnNhdmUoYXdhaXQgcmVhZEJvZHkocmVxKSlcclxuICB9KVxyXG5cclxuICByb3V0ZSgnL2xvZ3MnLCAocmVxKSA9PiBjb250cm9sLmxvZ3MobG9nTGltaXQocmVxKSkpXHJcblxyXG4gIC8vIFx1OEMwM1x1OEJENVx1NzUyOFx1RkYxQVx1NkUwNVx1N0E3QVx1OTE0RFx1N0Y2RVx1MzAwMVx1NjVFNVx1NUZEN1x1NTQ4Q1x1NEYxQVx1OEJERFx1N0YxM1x1NUI1OFx1MzAwMlx1NTNFQVx1NjNBNVx1NTNENyBQT1NUXHVGRjBDXHU5MDdGXHU1MTREXHU4QkVGXHU4OUU2XHJcbiAgcm91dGUoJy9yZXNldCcsIChyZXEpID0+IChyZXEubWV0aG9kID09PSAnUE9TVCcgPyBjb250cm9sLnJlc2V0KCkgOiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogJ1x1OEJGN1x1NzUyOCBQT1NUIFx1NkUwNVx1N0E3QVx1NjNEMlx1NEVGNlx1NjU3MFx1NjM2RScgfSkpXHJcblxyXG4gIC8vIFx1NTNFQVx1NjNBNVx1NTNENyBQT1NUXHVGRjFBXHU5MDdGXHU1MTREIEdFVCBcdTk4ODRcdTUzRDYgLyBcdTY2NkVcdTkwMUFcdTk0RkVcdTYzQTVcdThCRUZcdTg5RTZcdUZGMENcdTk4N0FcdTYyNEJcdTY1MzZcdTdBODRcdThERThcdTdBRDlcdTg5RTZcdTUzRDFcdTk3NjJcclxuICByb3V0ZSgnL2xvZ3Mvb3BlbicsIChyZXEpID0+XHJcbiAgICByZXEubWV0aG9kID09PSAnUE9TVCcgPyBjb250cm9sLm9wZW5Mb2dzRGlyKCkgOiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogJ1x1OEJGN1x1NzUyOCBQT1NUIFx1NjI1M1x1NUYwMFx1NjVFNVx1NUZEN1x1NjU4N1x1NEVGNlx1NTkzOScgfSxcclxuICApXHJcblxyXG4gIHJvdXRlKCcvc25vd2x1bWEvY2hlY2snLCAocmVxKSA9PiB7XHJcbiAgICBsZXQgZGlyID0gJydcclxuICAgIHRyeSB7XHJcbiAgICAgIGRpciA9IG5ldyBVUkwocmVxLnVybCA/PyAnLycsICdodHRwOi8veCcpLnNlYXJjaFBhcmFtcy5nZXQoJ2RpcicpID8/ICcnXHJcbiAgICB9IGNhdGNoIHtcclxuICAgICAgLy8gVVJMIFx1NEUwRFx1NTQwOFx1NkNENVx1NUMzMVx1NjMwOVx1N0E3QVx1NzZFRVx1NUY1NVx1NjhDMFx1NjdFNVx1RkYwOFx1OEZENFx1NTZERVx1MzAwQ1x1OEZEOFx1NkNBMVx1NTg2Qlx1MzAwRFx1RkYwOVxyXG4gICAgfVxyXG4gICAgcmV0dXJuIGNvbnRyb2wuY2hlY2tEaXIoZGlyKVxyXG4gIH0pXHJcblxyXG4gIHJvdXRlKCcvc25vd2x1bWEvc3RhcnQnLCBhc3luYyAoKSA9PiB7XHJcbiAgICBjb25zdCByZXN1bHQgPSBhd2FpdCBjb250cm9sLnNub3dsdW1hU3RhcnQoKVxyXG4gICAgLy8gXHU3RjUxXHU1MTczXHU1MjFBXHU4RDc3XHU2NzY1XHVGRjFBXHU2MjhBIERTSCBcdTUxNzNcdTk1RURcdTY3MUZcdTk1RjRcdTc2ODRcdTZEODhcdTYwNkZcdTg4NjVcdTRFMDBcdTZCMjFcdUZGMDhcdTU5MzFcdThEMjVcdTRFMERcdTg5ODFcdTdEMjdcdUZGMENcdTRFMEJcdTZCMjFcdTU0MkZcdTUyQTggLyBcdTkxQ0RcdThGREVcdTRGMUFcdTUxOERcdThCRDVcdUZGMDlcdTMwMDJcclxuICAgIC8vIFx1NTNFQVx1NTE1Q1x1NUU5NVx1MzAwQ1x1NkNBMVx1OTE0RCBXUyBcdTU3MzBcdTU3NDBcdTMwMERcdTc2ODRcdTU3M0FcdTY2NkZcdUZGMUJcdTkxNERcdTRFODYgV1MgXHU1QzMxXHU3QjQ5XHU3NjdCXHU1RjU1XHU1M0Y3XHU2ODM4XHU1QkY5XHU5MDFBXHU4RkM3XHU3Njg0IG9uUmVhZHlcdTIwMTRcdTIwMTRcclxuICAgIC8vIFx1OEZERVx1NzY4NFx1NEUwRFx1NjYyRlx1NTJBOVx1NjI0Qlx1ODFFQVx1NURGMVx1NzY4NFx1NTNGN1x1NjVGNlx1N0VERFx1NEUwRFx1NjJDOVx1NTM4Nlx1NTNGMlx1RkYwOFx1ODg0Q1x1NEUzQVx1ODg2OCBTLTAxXHVGRjA5XHJcbiAgICBpZiAocmVzdWx0Lm9rICYmIGNvbnRyb2wuZW5kcG9pbnQoKS53c1VybCA9PT0gJycpIHJ1bnRpbWUuc3RhcnQoKVxyXG4gICAgcmV0dXJuIHJlc3VsdFxyXG4gIH0pXHJcblxyXG4gIHJvdXRlKCcvc25vd2x1bWEvYXR0YWNoJywgYXN5bmMgKHJlcSkgPT4gY29udHJvbC5zbm93bHVtYUF0dGFjaChwaWRPZihhd2FpdCByZWFkQm9keShyZXEpKSkpXHJcbiAgcm91dGUoJy9zbm93bHVtYS91bmxvYWQnLCBhc3luYyAocmVxKSA9PiBjb250cm9sLnNub3dsdW1hVW5sb2FkKHBpZE9mKGF3YWl0IHJlYWRCb2R5KHJlcSkpKSlcclxuXHJcbiAgcm91dGUoJy9zbm93bHVtYS9wcm9jZXNzZXMnLCAoKSA9PiBjb250cm9sLnNub3dsdW1hUHJvY2Vzc2VzKCkpXHJcblxyXG4gIHJvdXRlKCcvc25vd2x1bWEvdGVzdC1zZW5kJywgKCkgPT4gY29udHJvbC5zbm93bHVtYVRlc3RTZW5kKCkpXHJcblxyXG4gIHJvdXRlKCcvc25vd2x1bWEvcmVzZXQtcGFzc3dvcmQnLCAoKSA9PiBjb250cm9sLnNub3dsdW1hUmVzZXRQYXNzd29yZCgpKVxyXG5cclxuICByb3V0ZSgnL3Nub3dsdW1hL3Bhc3N3b3JkJywgKCkgPT4gY29udHJvbC5zbm93bHVtYVBhc3N3b3JkKCkpXHJcblxyXG4gIC8vIC0tLS0tLS0tLS0gXHU2MTFGXHU3N0U1XHU1QzQyXHVGRjFBXHU0RjFBXHU4QkREXHU2NzQzXHU5NjUwIC8gXHU1NkRFXHU4ODY1XHU4RkRCXHU1RUE2IC8gXHU3RjNBXHU1M0UzIC8gXHU2MzA5XHU0RjFBXHU4QkREXHU2RTA1XHU5NjY0IC0tLS0tLS0tLS1cclxuXHJcbiAgcm91dGUoJy9hY2Nlc3MnLCAoKSA9PiAoeyBvazogdHJ1ZSwgb3duZXI6IHJ1bnRpbWUuYWNjZXNzLm93bmVyQ2hhdElkKCksIGNoYXRzOiBydW50aW1lLmFjY2Vzcy5saXN0KCkgfSkpXHJcblxyXG4gIHJvdXRlKCcvYmFja2ZpbGwnLCAoKSA9PiAoeyBvazogdHJ1ZSwgLi4ucnVudGltZS5iYWNrZmlsbFN0YXRlKCkgfSkpXHJcblxyXG4gIHJvdXRlKCcvZ2FwcycsIChyZXEpID0+IHtcclxuICAgIGNvbnN0IGNoYXRJZCA9IHF1ZXJ5VmFsdWUocmVxLCAnY2hhdElkJylcclxuICAgIHJldHVybiB7IG9rOiB0cnVlLCBnYXBzOiBydW50aW1lLmdhcHMubGlzdChjaGF0SWQgPT09ICcnID8gdW5kZWZpbmVkIDogY2hhdElkKSB9XHJcbiAgfSlcclxuXHJcbiAgcm91dGVQcmVmaXgoJy9hY2Nlc3MnLCBhc3luYyAoY2hhdElkLCByZXEpID0+IHtcclxuICAgIGlmICgocmVxLm1ldGhvZCA/PyAnR0VUJykudG9VcHBlckNhc2UoKSAhPT0gJ1BVVCcpIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogJ1x1OEJGN1x1NzUyOCBQVVQgXHU0RkVFXHU2NTM5XHU0RjFBXHU4QkREXHU2NzQzXHU5NjUwJyB9XHJcbiAgICByZXR1cm4geyBvazogdHJ1ZSwgLi4ucnVudGltZS5zZXRBY2Nlc3MoY2hhdElkLCBhY2Nlc3NQYXRjaChhd2FpdCByZWFkQm9keShyZXEpKSkgfVxyXG4gIH0pXHJcblxyXG4gIC8vIEdFVCBcdThCRkJcdTY3MDBcdThGRDEgTiBcdTY3NjFcdUZGMDhcdTVGMDBcdTUzRDFcdThDMDNcdThCRDVcdTc1MjhcdUZGMDlcdUZGMUJERUxFVEUgXHU2RTA1XHU5NjY0XHVGRjA4XHU1MjREXHU3QUVGXHU0RjFBXHU1MTQ4XHU1MDVBXHU0RThDXHU2QjIxXHU3ODZFXHU4QkE0XHVGRjBDXHU0RjQ2XHU1NDBFXHU3QUVGXHU0RTBEXHU0RjlEXHU4RDU2XHU1QjgzXHVGRjFBXHJcbiAgLy8gXHU3NkY0XHU2M0E1XHU4QzAzXHU0RTVGXHU2MjY3XHU4ODRDXHVGRjBDYXVkaXQgXHU5MUNDXHU3MTY3XHU2ODM3XHU3NTU5XHU3NUQ1XHVGRjA5XHJcbiAgcm91dGVQcmVmaXgoJy9mZWVkJywgYXN5bmMgKGNoYXRJZCwgcmVxKSA9PiB7XHJcbiAgICBjb25zdCBtZXRob2QgPSAocmVxLm1ldGhvZCA/PyAnR0VUJykudG9VcHBlckNhc2UoKVxyXG4gICAgaWYgKG1ldGhvZCA9PT0gJ0RFTEVURScpIHJldHVybiB7IG9rOiB0cnVlLCAuLi4oYXdhaXQgcnVudGltZS5yZW1vdmVDaGF0KGNoYXRJZCwgJ2FwaScpKSB9XHJcbiAgICBpZiAobWV0aG9kID09PSAnR0VUJykgcmV0dXJuIHsgb2s6IHRydWUsIGNoYXRJZCwgbWVzc2FnZXM6IHJ1bnRpbWUuZmVlZC5yZWFkKGNoYXRJZCwgeyBsaW1pdDogbWVzc2FnZUxpbWl0KHJlcSkgfSkgfVxyXG4gICAgcmV0dXJuIHsgb2s6IGZhbHNlLCBtZXNzYWdlOiAnXHU4QkY3XHU3NTI4IEdFVCBcdThCRkJcdTUzRDYgLyBERUxFVEUgXHU2RTA1XHU5NjY0XHU0RjFBXHU4QkREXHU2NTcwXHU2MzZFJyB9XHJcbiAgfSlcclxufVxyXG4iLCAiLy8gTHVtYSBcdTAwQjcgbW9jay1xcSBcdTc2ODRcdTRFMTZcdTc1NENcdTVCOUFcdTRFNDlcdTRFMEVcdTZEODhcdTYwNkZcdTUxODVcdTVCNThcdTYwMDFcdUZGMDhob3N0IFx1NEZBN1x1RkYwQ1x1NEUwRFx1ODQzRFx1NzZEOFx1MzAwMVx1OTFDRFx1NTQyRlx1NTM3M1x1OTFDRFx1N0Y2RVx1RkYwOVx1MzAwMlxuLy9cbi8vIFx1NzZFRVx1NzY4NFx1RkYxQVx1NTcyOFx1OTc2Mlx1Njc3Rlx1NEUwQVx1NjNEMFx1NEY5Qlx1NEUwMFx1NEUyQVx1MzAwQ2FnZW50IFx1OEMwM1x1OEJENVx1MzAwRFx1NzUyOFx1NzY4NFx1NkEyMVx1NjJERiBRUVx1MjAxNFx1MjAxNFx1NEUwRFx1OEZERSBTbm93THVtYVx1MzAwMVx1NEUwRFx1NTE5OSBxcS1tc2ctc3RvcmVcdUZGMENcbi8vIFx1NEY0Nlx1NEVBN1x1NTFGQVx1NzY4NFx1NkQ4OFx1NjA2Rlx1NUY2Mlx1NzJCNlx1NEUwRVx1NzcxRlx1NUI5RSBmZWVkIFx1NUI4Q1x1NTE2OFx1NEUwMFx1ODFGNFx1RkYwOEZlZWRSZWNvcmRcdUZGMDlcdUZGMENhZ2VudC1sb29wIFx1NUMwNlx1Njc2NVx1NzZGNFx1NjNBNVx1NkQ4OFx1OEQzOVx1MzAwMlxuLy9cbi8vIFx1NEUxNlx1NzU0Q1x1OEJCRVx1NUI5QVx1RkYwODUgXHU0RTJBXHU0RjFBXHU4QkREXHVGRjBDXHU4OTg2XHU3NkQ2XHU4REVGXHU3NTMxXHU3N0U5XHU5NjM1XHU3Njg0XHU1MTY4XHU5MEU4XHU4REVGXHU1Rjg0XHVGRjA5XHVGRjFBXG4vLyAgIDEuIHByaXZhdGU6MTAwMDAgXHU0RTNCXHU0RUJBXHU3OUMxXHU4MDRBICAgICAgICAgICAgXHUyMDE0XHUyMDE0IG1hc3RlciBcdTVGQzVcdTVCOUFcdTU1MjRcdTkxOTJcdThERUZcdTVGODRcbi8vICAgMi4gcHJpdmF0ZToyMDAwMSBcdTU0MENcdTVCNjZBIFx1NzlDMVx1ODA0QSAgICAgICAgICBcdTIwMTRcdTIwMTQgXHU0RUQ2XHU0RUJBXHU3OUMxXHU4MDRBXG4vLyAgIDMuIHByaXZhdGU6MjAwMDIgXHU1NDBDXHU0RThCQiBcdTc5QzFcdTgwNEEgICAgICAgICAgXHUyMDE0XHUyMDE0IFx1NEVENlx1NEVCQVx1NzlDMVx1ODA0QVxuLy8gICA0LiBncm91cDozMDAwMSBcdTU5MjdcdTgwQTVcdTlDN0NcdTZENEJcdThCRDVcdTdGQTRcdUZGMDhcdTRFM0JcdTRFQkFcdTU3MjhcdUZGMDkgXHUyMDE0XHUyMDE0IFx1N0ZBNFx1ODA0QSArIG1hc3RlciBcdTU3MjhcdTU3M0FcdUZGMDhcdTU0MERcdTVCNTdcdTRFMEUgUzEgXHU0RjhCXHU1QjUwXHU0RTAwXHU4MUY0XHVGRjBDXHU0RTBEXHU1NDJCXHUzMDBDXHU2RDRCXHU4QkQ1XHU3RkE0XHUzMDBEXHU1MTY4XHU1NDBEXHVGRjA5XG4vLyAgIDUuIGdyb3VwOjMwMDAyIFx1NjQ3OFx1OUM3Q1x1N0ZBNFx1RkYwOFx1NEUzQlx1NEVCQVx1NEUwRFx1NTcyOFx1RkYwOSAgICBcdTIwMTRcdTIwMTQgXHU3RkE0XHU4MDRBICsgbWFzdGVyIFx1NEUwRFx1NTcyOFx1NTczQVxuXG5pbXBvcnQgeyByZWFkRmlsZVN5bmMgfSBmcm9tICdub2RlOmZzJ1xuaW1wb3J0IHsgZXhpc3RzU3luYywgd3JpdGVKc29uIH0gZnJvbSAnLi4vY29yZS9zdG9yZS5qcydcbmltcG9ydCB0eXBlIHsgRmVlZFJlY29yZCB9IGZyb20gJy4uL3FxLW1zZy1zdG9yZS9pbmRleC5qcydcblxuLyoqIFx1NEUwMFx1NEUyQVx1NTNDMlx1NEUwRVx1ODAwNVx1NzY4NFx1OEQ0NFx1NjU5OVx1MzAwMiAqL1xuZXhwb3J0IGludGVyZmFjZSBBY3RvciB7XG4gIC8qKiBRUSBcdTUzRjdcdTMwMDIgKi9cbiAgdWluOiBzdHJpbmdcbiAgLyoqIFx1NjYzNVx1NzlGMFx1MzAwMiAqL1xuICBuaWNrOiBzdHJpbmdcbn1cblxuLyoqIFx1NEUwMFx1NEUyQVx1NEYxQVx1OEJERFx1NzY4NFx1OTc1OVx1NjAwMVx1NUI5QVx1NEU0OVx1MzAwMiAqL1xuZXhwb3J0IGludGVyZmFjZSBDaGF0RGVmIHtcbiAgLyoqIFx1NEYxQVx1OEJERCBpZFx1RkYxQSdncm91cDoxMjMnIHwgJ3ByaXZhdGU6Nzg5J1x1MzAwMiAqL1xuICBjaGF0SWQ6IHN0cmluZ1xuICAvKiogXHU0RjFBXHU4QkREXHU3QzdCXHU1NzhCXHUzMDAyICovXG4gIGtpbmQ6ICdncm91cCcgfCAncHJpdmF0ZSdcbiAgLyoqIFx1NjYzRVx1NzkzQVx1NTQwRFx1RkYxQVx1N0ZBNFx1NTQwRCAvIFx1NzlDMVx1ODA0QVx1NUJGOVx1NjVCOVx1NzY4NFx1NjYzNVx1NzlGMFx1MzAwMiAqL1xuICBuYW1lOiBzdHJpbmdcbiAgLyoqIFx1NEYxQVx1OEJERFx1OTFDQ1x1NzY4NFx1NEVCQVx1N0M3Qlx1NTNDMlx1NEUwRVx1ODAwNVx1RkYwOHVpbiBcdTUyMTdcdTg4NjhcdUZGMDlcdUZGMUJcdTY3M0FcdTU2NjhcdTRFQkFcdTRFMERcdTdCOTdcdTU3MjhcdTUxODVcdTMwMDJcdTc5QzFcdTgwNEEgPSBcdTVCRjlcdTY1QjlcdTRFMDBcdTRFQkFcdUZGMENcdTdGQTRcdTgwNEEgPSBcdTdGQTRcdTYyMTBcdTU0NThcdTMwMDIgKi9cbiAgYWN0b3JzOiBzdHJpbmdbXVxufVxuXG4vKiogXHU2NzNBXHU1NjY4XHU0RUJBXHU4MUVBXHU1REYxXHUzMDAyICovXG5leHBvcnQgY29uc3QgQk9UOiBBY3RvciA9IHsgdWluOiAnODg4ODgnLCBuaWNrOiAnTHVtYScgfVxuLyoqIG1hc3Rlclx1RkYxQVx1NEUzQlx1NEVCQVx1NzlDMVx1ODA0QVx1NjA1Mlx1NTNFRlx1NTNEMVx1RkYwQ1x1N0ZBNFx1ODA0QVx1OTFDQ1x1NTNFQVx1NTcyOCBhY3RvcnMgXHU1NDJCXHU0RUQ2XHU2NUY2XHU1NzI4XHU1NzNBXHUzMDAyICovXG5leHBvcnQgY29uc3QgTUFTVEVSOiBBY3RvciA9IHsgdWluOiAnMTAwMDAnLCBuaWNrOiAnXHU0RTNCXHU0RUJBJyB9XG5cbi8qKiBcdTUxNjhcdTkwRThcdTRFQkFcdTdDN0JcdTUzQzJcdTRFMEVcdTgwMDVcdUZGMUFcdTk3NjJcdTY3N0ZcdTRFMEFcdTUzRUZcdTYyNkVcdTZGMTRcdTc2ODRcdTUzRDFcdTkwMDFcdTgwMDVcdTVDMzFcdTRFQ0VcdThGRDlcdTRFMkFcdTg4NjhcdTkxQ0NcdTY3NjVcdTMwMDIgKi9cbmV4cG9ydCBjb25zdCBBQ1RPUlM6IFJlY29yZDxzdHJpbmcsIEFjdG9yPiA9IHtcbiAgbWFzdGVyOiBNQVNURVIsXG4gIHRvbmd4dWVBOiB7IHVpbjogJzIwMDAxJywgbmljazogJ1x1NTQwQ1x1NUI2NkEnIH0sXG4gIHRvbmdzaGlCOiB7IHVpbjogJzIwMDAyJywgbmljazogJ1x1NTQwQ1x1NEU4QkInIH0sXG4gIGx1cmVuQzogeyB1aW46ICczMDAwMycsIG5pY2s6ICdcdThERUZcdTRFQkFDJyB9LFxufVxuXG4vKiogXHU1MTY4XHU5MEU4XHU0RjFBXHU4QkREXHU1QjlBXHU0RTQ5XHVGRjFBXHU5ODdBXHU1RThGXHU1QzMxXHU2NjJGXHU5NzYyXHU2NzdGXHU0RTBBXHU3Njg0XHU1QzU1XHU3OTNBXHU5ODdBXHU1RThGXHUzMDAyICovXG5leHBvcnQgY29uc3QgQ0hBVFM6IENoYXREZWZbXSA9IFtcbiAgeyBjaGF0SWQ6ICdwcml2YXRlOjEwMDAwJywga2luZDogJ3ByaXZhdGUnLCBuYW1lOiAnXHU0RTNCXHU0RUJBXHU3OUMxXHU4MDRBJywgYWN0b3JzOiBbJzEwMDAwJ10gfSxcbiAgeyBjaGF0SWQ6ICdwcml2YXRlOjIwMDAxJywga2luZDogJ3ByaXZhdGUnLCBuYW1lOiAnXHU1NDBDXHU1QjY2QVx1NzlDMVx1ODA0QScsIGFjdG9yczogWycyMDAwMSddIH0sXG4gIHsgY2hhdElkOiAncHJpdmF0ZToyMDAwMicsIGtpbmQ6ICdwcml2YXRlJywgbmFtZTogJ1x1NTQwQ1x1NEU4QkJcdTc5QzFcdTgwNEEnLCBhY3RvcnM6IFsnMjAwMDInXSB9LFxuICB7IGNoYXRJZDogJ2dyb3VwOjMwMDAxJywga2luZDogJ2dyb3VwJywgbmFtZTogJ1x1NTkyN1x1ODBBNVx1OUM3Q1x1NkQ0Qlx1OEJENVx1N0ZBNCcsIGFjdG9yczogWycxMDAwMCcsICcyMDAwMScsICcyMDAwMiddIH0sXG4gIHsgY2hhdElkOiAnZ3JvdXA6MzAwMDInLCBraW5kOiAnZ3JvdXAnLCBuYW1lOiAnXHU2NDc4XHU5QzdDXHU3RkE0XHVGRjA4XHU0RTNCXHU0RUJBXHU0RTBEXHU1NzI4XHVGRjA5JywgYWN0b3JzOiBbJzIwMDAxJywgJzMwMDAzJ10gfSxcbl1cblxuLyoqXG4gKiBcdTYzMDkgdWluIFx1NjI3RVx1NTNDMlx1NEUwRVx1ODAwNVx1OEQ0NFx1NjU5OVx1MzAwMlxuICogQHBhcmFtIHVpbiBRUSBcdTUzRjdcdTMwMDJcbiAqIEByZXR1cm5zIFx1NTNDMlx1NEUwRVx1ODAwNVx1RkYxQlx1NEUwRFx1NTcyOFx1NEUxNlx1NzU0Q1x1OTFDQ1x1RkYwOFx1NTQyQlx1NjczQVx1NTY2OFx1NEVCQVx1RkYwOVx1OEZENFx1NTZERSBudWxsXHUzMDAyXG4gKi9cbmV4cG9ydCBmdW5jdGlvbiBhY3RvckJ5VWluKHVpbjogc3RyaW5nKTogQWN0b3IgfCBudWxsIHtcbiAgaWYgKHVpbiA9PT0gQk9ULnVpbikgcmV0dXJuIEJPVFxuICBmb3IgKGNvbnN0IGFjdG9yIG9mIE9iamVjdC52YWx1ZXMoQUNUT1JTKSkge1xuICAgIGlmIChhY3Rvci51aW4gPT09IHVpbikgcmV0dXJuIGFjdG9yXG4gIH1cbiAgcmV0dXJuIG51bGxcbn1cblxuLyoqXG4gKiBcdTYzMDlcdTRGMUFcdThCREQgaWQgXHU2MjdFXHU0RjFBXHU4QkREXHU1QjlBXHU0RTQ5XHUzMDAyXG4gKiBAcGFyYW0gY2hhdElkIFx1NEYxQVx1OEJERCBpZFx1MzAwMlxuICogQHJldHVybnMgXHU0RjFBXHU4QkREXHU1QjlBXHU0RTQ5XHVGRjFCXHU0RTBEXHU1QjU4XHU1NzI4XHU4RkQ0XHU1NkRFIG51bGxcdTMwMDJcbiAqL1xuZXhwb3J0IGZ1bmN0aW9uIGNoYXRCeUlkKGNoYXRJZDogc3RyaW5nKTogQ2hhdERlZiB8IG51bGwge1xuICByZXR1cm4gQ0hBVFMuZmluZCgoY2hhdCkgPT4gY2hhdC5jaGF0SWQgPT09IGNoYXRJZCkgPz8gbnVsbFxufVxuXG4vKipcbiAqIFx1NjdEMFx1NEUyQSB1aW4gXHU2NjJGXHU0RTBEXHU2NjJGXHU4RkQ5XHU0RTJBXHU0RjFBXHU4QkREXHU3Njg0XHU1NDA4XHU2Q0Q1XHU1M0QxXHU5MDAxXHU4MDA1XHVGRjA4XHU3RkE0XHU2MjEwXHU1NDU4IC8gXHU3OUMxXHU4MDRBXHU1QkY5XHU2NUI5IC8gXHU2NzNBXHU1NjY4XHU0RUJBXHVGRjA5XHUzMDAyXG4gKiBAcGFyYW0gY2hhdCBcdTRGMUFcdThCRERcdTVCOUFcdTRFNDlcdTMwMDJcbiAqIEBwYXJhbSB1aW4gXHU1M0QxXHU5MDAxXHU4MDA1IFFRIFx1NTNGN1x1MzAwMlxuICogQHJldHVybnMgXHU2NjJGXHU1NDI2XHU1NDA4XHU2Q0Q1XHUzMDAyXG4gKi9cbmV4cG9ydCBmdW5jdGlvbiBjYW5TZW5kKGNoYXQ6IENoYXREZWYsIHVpbjogc3RyaW5nKTogYm9vbGVhbiB7XG4gIHJldHVybiB1aW4gPT09IEJPVC51aW4gfHwgY2hhdC5hY3RvcnMuaW5jbHVkZXModWluKVxufVxuXG4vKiogXHU2RDg4XHU2MDZGXHU1MTg1XHU1QjU4XHU2MDAxXHVGRjFBYXBwZW5kIC8gcmVhZCAvIHJlc2V0XHVGRjBDXHU1MTY4XHU5MEU4XHU1NDBDXHU2QjY1XHUzMDAxXHU2NUUwIElPXHUzMDAyICovXG5leHBvcnQgaW50ZXJmYWNlIE1vY2tTdGF0ZSB7XG4gIC8qKiBcdTVGODBcdTY3RDBcdTRGMUFcdThCRERcdThGRkRcdTUyQTBcdTRFMDBcdTY3NjFcdTZEODhcdTYwNkZcdUZGMUJcdTRGMUFcdThCRERcdTYyMTZcdTUzRDFcdTkwMDFcdTgwMDVcdTRFMERcdTU0MDhcdTZDRDVcdTY1RjZcdThGRDRcdTU2REUgbnVsbFx1MzAwMiAqL1xuICBhcHBlbmQoY2hhdElkOiBzdHJpbmcsIHVpbjogc3RyaW5nLCB0ZXh0OiBzdHJpbmcpOiBGZWVkUmVjb3JkIHwgbnVsbFxuICAvKiogXHU4QkZCXHU2N0QwXHU0RjFBXHU4QkREXHU2NzAwXHU4RkQxXHU3Njg0XHU2RDg4XHU2MDZGXHVGRjA4XHU2MzA5XHU2NUY2XHU5NUY0XHU1MzQ3XHU1RThGXHU4RkQ0XHU1NkRFXHU2NzAwXHU1NDBFIGxpbWl0IFx1Njc2MVx1RkYwOVx1RkYxQlx1NEYxQVx1OEJERFx1NEUwRFx1NUI1OFx1NTcyOFx1OEZENFx1NTZERSBudWxsXHUzMDAyICovXG4gIHJlYWQoY2hhdElkOiBzdHJpbmcsIGxpbWl0PzogbnVtYmVyKTogRmVlZFJlY29yZFtdIHwgbnVsbFxuICAvKiogXHU2RTA1XHU3QTdBXHU1MTY4XHU5MEU4XHU2RDg4XHU2MDZGXHVGRjA4XHU5MUNEXHU3RjZFXHU0RTE2XHU3NTRDXHU3NTI4XHVGRjA5XHUzMDAyICovXG4gIHJlc2V0KCk6IHZvaWRcbn1cblxuLyoqXG4gKiBcdTVFRkFcdTRFMDBcdTRFMkFcdTZEODhcdTYwNkZcdTUxODVcdTVCNThcdTYwMDFcdTMwMDJcbiAqIEBwYXJhbSBub3cgXHU1M0Q2XHU1RjUzXHU1MjREXHU2NUY2XHU1MjNCXHVGRjA4bXNcdUZGMDlcdUZGMUJcdTZENEJcdThCRDVcdTZDRThcdTUxNjVcdTUwNDdcdTY1RjZcdTk0OUZcdTc1MjhcdUZGMENcdTlFRDhcdThCQTQgRGF0ZS5ub3dcdTMwMDJcbiAqIEByZXR1cm5zIFx1NTE4NVx1NUI1OFx1NjAwMVx1NUJGOVx1OEM2MVx1MzAwMlxuICovXG5leHBvcnQgZnVuY3Rpb24gY3JlYXRlTW9ja1N0YXRlKG5vdzogKCkgPT4gbnVtYmVyID0gRGF0ZS5ub3csIGZpbGU/OiBzdHJpbmcpOiBNb2NrU3RhdGUge1xuICAvKiogXHU2QkNGXHU0RjFBXHU4QkREXHU3Njg0XHU2RDg4XHU2MDZGXHU1MjE3XHU4ODY4XHVGRjFCa2V5IFx1NjYyRiBjaGF0SWRcdTMwMDIgKi9cbiAgY29uc3QgbWVzc2FnZXMgPSBuZXcgTWFwPHN0cmluZywgRmVlZFJlY29yZFtdPigpXG4gIC8qKiBcdTUxNjhcdTVDNDBcdTkwMTJcdTU4OUVcdTc2ODRcdTZEODhcdTYwNkZcdTVFOEZcdTUzRjdcdUZGMENtaWQgXHU0RTBFIHNlcSBcdTkwRkRcdTRFQ0VcdTVCODNcdTY3NjVcdTMwMDIgKi9cbiAgbGV0IGNvdW50ZXIgPSAwXG4gIGlmIChmaWxlICYmIGV4aXN0c1N5bmMoZmlsZSkpIHtcbiAgICBjb25zdCBzYXZlZCA9IEpTT04ucGFyc2UocmVhZEZpbGVTeW5jKGZpbGUsICd1dGY4JykpXG4gICAgY291bnRlciA9IHNhdmVkLmNvdW50ZXJcbiAgICBmb3IgKGNvbnN0IFtjaGF0SWQsIHJlY29yZHNdIG9mIHNhdmVkLm1lc3NhZ2VzKSBtZXNzYWdlcy5zZXQoY2hhdElkLCByZWNvcmRzKVxuICB9XG4gIGZ1bmN0aW9uIHNhdmUoKTogdm9pZCB7XG4gICAgaWYgKGZpbGUpIHdyaXRlSnNvbihmaWxlLCB7IGNvdW50ZXIsIG1lc3NhZ2VzOiBbLi4ubWVzc2FnZXNdIH0pXG4gIH1cblxuICAvKipcbiAgICogXHU3ODZFXHU0RkREXHU2N0QwXHU0RjFBXHU4QkREXHU3Njg0XHU2RDg4XHU2MDZGXHU1MjE3XHU4ODY4XHU1QjU4XHU1NzI4XHUzMDAyXG4gICAqIEBwYXJhbSBjaGF0SWQgXHU0RjFBXHU4QkREIGlkXHUzMDAyXG4gICAqIEByZXR1cm5zIFx1NkQ4OFx1NjA2Rlx1NTIxN1x1ODg2OFx1RkYxQlx1NEYxQVx1OEJERFx1NEUwRFx1NUI1OFx1NTcyOFx1OEZENFx1NTZERSBudWxsXHUzMDAyXG4gICAqL1xuICBmdW5jdGlvbiBidWNrZXRPZihjaGF0SWQ6IHN0cmluZyk6IEZlZWRSZWNvcmRbXSB8IG51bGwge1xuICAgIGNvbnN0IGNoYXQgPSBjaGF0QnlJZChjaGF0SWQpXG4gICAgaWYgKCFjaGF0KSByZXR1cm4gbnVsbFxuICAgIGxldCBidWNrZXQgPSBtZXNzYWdlcy5nZXQoY2hhdElkKVxuICAgIGlmICghYnVja2V0KSB7XG4gICAgICBidWNrZXQgPSBbXVxuICAgICAgbWVzc2FnZXMuc2V0KGNoYXRJZCwgYnVja2V0KVxuICAgIH1cbiAgICByZXR1cm4gYnVja2V0XG4gIH1cblxuICByZXR1cm4ge1xuICAgIGFwcGVuZChjaGF0SWQsIHVpbiwgdGV4dCkge1xuICAgICAgY29uc3QgY2hhdCA9IGNoYXRCeUlkKGNoYXRJZClcbiAgICAgIGlmICghY2hhdCB8fCAhY2FuU2VuZChjaGF0LCB1aW4pKSByZXR1cm4gbnVsbFxuICAgICAgY29uc3QgYWN0b3IgPSBhY3RvckJ5VWluKHVpbilcbiAgICAgIGlmICghYWN0b3IpIHJldHVybiBudWxsXG4gICAgICBjb3VudGVyICs9IDFcbiAgICAgIGNvbnN0IHJlYzogRmVlZFJlY29yZCA9IHtcbiAgICAgICAgdjogMSxcbiAgICAgICAgY2hhdElkLFxuICAgICAgICBraW5kOiBjaGF0LmtpbmQsXG4gICAgICAgIG1pZDogYG1vY2stJHtjb3VudGVyfWAsXG4gICAgICAgIHNlcTogY291bnRlcixcbiAgICAgICAgYXQ6IG5vdygpLFxuICAgICAgICB1aWQ6IGFjdG9yLnVpbixcbiAgICAgICAgbmljazogYWN0b3IubmljayxcbiAgICAgICAgcm9sZTogY2hhdC5raW5kID09PSAnZ3JvdXAnID8gJ21lbWJlcicgOiAnJyxcbiAgICAgICAgdGV4dCxcbiAgICAgICAgc2VnczogdGV4dCA9PT0gJycgPyBbXSA6IFsndGV4dCddLFxuICAgICAgICAvLyBcdTRFMEVcdTc3MUZcdTVCOUVcdTdGNTFcdTUxNzNcdTc2ODRcdTVGNTJcdTRFMDBcdTUzMTZcdTUzRTNcdTVGODRcdTVCRjlcdTlGNTBcdUZGMUFcdTZEODhcdTYwNkZcdTRFRTUgQFx1NjczQVx1NTY2OFx1NEVCQSBcdTVGMDBcdTU5MzRcdTYyNERcdTdCOTcgQCBcdTRFODZcdTY3M0FcdTU2NjhcdTRFQkFcbiAgICAgICAgYXRCb3Q6IC9eXFxzKkBMdW1hXFxiLy50ZXN0KHRleHQpLFxuICAgICAgICByZXBseVRvOiBudWxsLFxuICAgICAgICByZWNhbGxlZDogZmFsc2UsXG4gICAgICAgIHNyYzogJ2xpdmUnLFxuICAgICAgICBiZjogbnVsbCxcbiAgICAgIH1cbiAgICAgIGNvbnN0IGJ1Y2tldCA9IGJ1Y2tldE9mKGNoYXRJZClcbiAgICAgIGlmICghYnVja2V0KSByZXR1cm4gbnVsbFxuICAgICAgYnVja2V0LnB1c2gocmVjKVxuICAgICAgc2F2ZSgpXG4gICAgICByZXR1cm4gcmVjXG4gICAgfSxcbiAgICByZWFkKGNoYXRJZCwgbGltaXQgPSAyMDApIHtcbiAgICAgIGNvbnN0IGJ1Y2tldCA9IG1lc3NhZ2VzLmdldChjaGF0SWQpXG4gICAgICBpZiAoYnVja2V0ID09PSB1bmRlZmluZWQpIHJldHVybiBjaGF0QnlJZChjaGF0SWQpID8gW10gOiBudWxsXG4gICAgICByZXR1cm4gbGltaXQgPj0gYnVja2V0Lmxlbmd0aCA/IFsuLi5idWNrZXRdIDogYnVja2V0LnNsaWNlKGJ1Y2tldC5sZW5ndGggLSBsaW1pdClcbiAgICB9LFxuICAgIHJlc2V0KCkge1xuICAgICAgbWVzc2FnZXMuY2xlYXIoKVxuICAgICAgc2F2ZSgpXG4gICAgfSxcbiAgfVxufVxuIiwgIi8vIEx1bWEgXHUwMEI3IG1vY2stcXEgXHU3Njg0IEhUVFAgXHU1QzQyXHVGRjFBXHU2MjhBIC9sdW1hL2FwaS9tb2NrLyogXHU2MzAyXHU1MjMwXHU1QkJGXHU0RTNCIHdlYlNlcnZlciBcdTRFMEFcdTMwMDJcclxuLy9cclxuLy8gXHU1M0VBXHU1MDVBXHUzMDBDSFRUUCBcdThCRURcdTRFNDlcdTMwMERcdTIwMTRcdTIwMTRcdThCRkJcdThCRjdcdTZDNDJcdTRGNTNcdTMwMDFcdTYyRkMgSlNPTiBcdTU0Q0RcdTVFOTRcdTMwMDFcdTUzMDVcdTVGMDJcdTVFMzhcdUZGMUJcdTRFMUFcdTUyQTFcdTkwRkRcdTU3MjggTW9ja1FRIFx1NEUwQVx1MzAwMlxyXG4vLyBcdTk3NjJcdTY3N0ZcdTMwMENhZ2VudCBcdThDMDNcdThCRDVcdTMwMERcdTk4NzVcdTUzRUFcdThCQTRcdThGRDlcdTkxQ0NcdTc2ODRcdTU2REJcdTRFMkFcdTYzQTVcdTUzRTNcdUZGMUFcclxuLy8gICBHRVQgIC9tb2NrL2NoYXRzICAgICAgICBcdTRGMUFcdThCRERcdTUyMTdcdTg4NjhcdUZGMDhcdTU0MkJcdTUzRUZcdTYyNkVcdTZGMTRcdTc2ODRcdTUzRDFcdTkwMDFcdTgwMDVcdTRFMEVcdTY3MDBcdThGRDFcdTRFMDBcdTY3NjFcdTZEODhcdTYwNkZcdUZGMDlcclxuLy8gICBHRVQgIC9tb2NrL2ZlZWQvOmNoYXRJZCBcdTY3RDBcdTRFMkFcdTRGMUFcdThCRERcdTY3MDBcdThGRDFcdTc2ODRcdTZEODhcdTYwNkZcclxuLy8gICBQT1NUIC9tb2NrL3NlbmQgICAgICAgICBcdTRFRTVcdTY3RDBcdTRFMkFcdTRFQkFcdTdDN0JcdThFQUJcdTRFRkRcdTUzRDFcdTZEODhcdTYwNkZcdUZGMDhhZ2VudCBcdTYzQTVcdTUxNjVcdTcwQjlcdUZGMUFcdTg0M0RcdTVFOTNcdTU0MEVcdTRGMUFcdTU2REVcdThDMDMgYWdlbnRcdUZGMDlcclxuLy8gICBQT1NUIC9tb2NrL3Jlc2V0ICAgICAgICBcdTZFMDVcdTdBN0FcdTUxNjhcdTkwRThcdTZEODhcdTYwNkZcclxuXHJcbmltcG9ydCB0eXBlIHsgRGlzcG9zYWJsZSwgSHR0cFJlcXVlc3QsIEh0dHBSZXNwb25zZSwgV2ViU2VydmVyU2VydmljZSB9IGZyb20gJy4uL3R5cGVzL2hvc3QtY29udGV4dC5qcydcclxuaW1wb3J0IHsgcmVkYWN0IH0gZnJvbSAnLi4vY29yZS9yZWRhY3QuanMnXHJcbmltcG9ydCB0eXBlIHsgTW9ja1FRIH0gZnJvbSAnLi9pbmRleC5qcydcclxuXHJcbi8qKiBcdTZDRThcdTUxOEMgbW9jayBcdThERUZcdTc1MzFcdTk3MDBcdTg5ODFcdTc2ODRcdTRGOURcdThENTZcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBSZWdpc3Rlck1vY2tSb3V0ZXNPcHRpb25zIHtcclxuICAvKiogXHU1QkJGXHU0RTNCXHU2M0QwXHU0RjlCXHU3Njg0XHU5NzYyXHU2NzdGIEhUVFAgXHU2NzBEXHU1MkExXHUzMDAyICovXHJcbiAgd2ViU2VydmVyOiBXZWJTZXJ2ZXJTZXJ2aWNlXHJcbiAgLyoqIFx1NUJCRlx1NEUzQlx1NzUxRlx1NTQ3RFx1NTQ2OFx1NjcxRlx1NkNFOFx1NTE4Q1x1NTY2OFx1RkYwOGN0eC5lZmZlY3RcdUZGMDlcdUZGMENcdTc1MjhcdTY3NjVcdTU3MjhcdTYzRDJcdTRFRjZcdTUzNzhcdThGN0RcdTY1RjZcdTY0NThcdTYzODlcdThERUZcdTc1MzFcdTMwMDIgKi9cclxuICBlZmZlY3QoaW5zdGFsbDogKCkgPT4gRGlzcG9zYWJsZSB8IHZvaWQsIGxhYmVsPzogc3RyaW5nKTogdm9pZFxyXG4gIC8qKiBcdTYzQTVcdTUzRTNcdTUyNERcdTdGMDBcdUZGMENcdTRGOEJcdTU5ODIgL2x1bWEvYXBpXHUzMDAyICovXHJcbiAgcHJlZml4OiBzdHJpbmdcclxuICAvKiogbW9jay1xcSBcdThGRDBcdTg4NENcdTY1RjZcdTMwMDIgKi9cclxuICBtb2NrOiBNb2NrUVFcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NkNFOFx1NTE4Q1x1NTE2OFx1OTBFOCBtb2NrIFx1OEMwM1x1OEJENVx1NjNBNVx1NTNFM1x1MzAwMlxyXG4gKiBAcGFyYW0gb3B0aW9ucyBcdTg5QzEgUmVnaXN0ZXJNb2NrUm91dGVzT3B0aW9uc1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTY1RTBcdUZGMDhcdThERUZcdTc1MzFcdTk2OEZcdTYzRDJcdTRFRjZcdTc1MUZcdTU0N0RcdTU0NjhcdTY3MUZcdTgxRUFcdTUyQThcdTZDRThcdTk1MDBcdUZGMDlcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiByZWdpc3Rlck1vY2tSb3V0ZXMob3B0aW9uczogUmVnaXN0ZXJNb2NrUm91dGVzT3B0aW9ucyk6IHZvaWQge1xyXG4gIGNvbnN0IHsgd2ViU2VydmVyLCBlZmZlY3QsIHByZWZpeCwgbW9jayB9ID0gb3B0aW9uc1xyXG5cclxuICAvKipcclxuICAgKiBcdThGRDRcdTU2REUgSlNPTiBcdTU0Q0RcdTVFOTRcdTMwMDJcclxuICAgKiBAcGFyYW0gcmVzIFx1NTRDRFx1NUU5NFx1NUJGOVx1OEM2MVx1MzAwMlxyXG4gICAqIEBwYXJhbSBjb2RlIEhUVFAgXHU3MkI2XHU2MDAxXHU3ODAxXHUzMDAyXHJcbiAgICogQHBhcmFtIGJvZHkgXHU1NENEXHU1RTk0XHU0RjUzXHVGRjA4XHU4MUVBXHU1MkE4IEpTT04gXHU1RThGXHU1MjE3XHU1MzE2XHVGRjA5XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gc2VuZChyZXM6IEh0dHBSZXNwb25zZSwgY29kZTogbnVtYmVyLCBib2R5OiB1bmtub3duKTogdm9pZCB7XHJcbiAgICB0cnkge1xyXG4gICAgICByZXMuc3RhdHVzQ29kZSA9IGNvZGVcclxuICAgICAgcmVzLnNldEhlYWRlcj8uKCdjb250ZW50LXR5cGUnLCAnYXBwbGljYXRpb24vanNvbjsgY2hhcnNldD11dGYtOCcpXHJcbiAgICAgIHJlcy5zZXRIZWFkZXI/LignY2FjaGUtY29udHJvbCcsICduby1zdG9yZScpXHJcbiAgICAgIHJlcy5lbmQ/LihKU09OLnN0cmluZ2lmeShib2R5KSlcclxuICAgIH0gY2F0Y2gge1xyXG4gICAgICAvLyBcdThGREVcdTYzQTVcdTVERjJcdTdFQ0ZcdTY1QURcdTRFODZcdUZGMENcdTUxOTlcdTRFMERcdThGREJcdTUzQkJcdTVDMzFcdTdCOTdcdTRFODZcclxuICAgIH1cclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1OEJGQlx1NUI4Q1x1NjU3NFx1NEUyQVx1OEJGN1x1NkM0Mlx1NEY1M1x1NUU3Nlx1ODlFM1x1Njc5MFx1NjIxMCBKU09OXHVGRjFCXHU4OUUzXHU2NzkwXHU1OTMxXHU4RDI1XHU3RUQ5XHU3QTdBXHU1QkY5XHU4QzYxXHUzMDAyXHJcbiAgICogQHBhcmFtIHJlcSBcdThCRjdcdTZDNDJcdTVCRjlcdThDNjFcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTg5RTNcdTY3OTBcdTdFRDNcdTY3OUNcdTMwMDJcclxuICAgKi9cclxuICBhc3luYyBmdW5jdGlvbiByZWFkQm9keShyZXE6IEh0dHBSZXF1ZXN0KTogUHJvbWlzZTxSZWNvcmQ8c3RyaW5nLCB1bmtub3duPj4ge1xyXG4gICAgbGV0IHRleHQgPSAnJ1xyXG4gICAgdHJ5IHtcclxuICAgICAgZm9yIGF3YWl0IChjb25zdCBjaHVuayBvZiByZXEpIHRleHQgKz0gdHlwZW9mIGNodW5rID09PSAnc3RyaW5nJyA/IGNodW5rIDogQnVmZmVyLmZyb20oY2h1bmspLnRvU3RyaW5nKCd1dGY4JylcclxuICAgIH0gY2F0Y2gge1xyXG4gICAgICByZXR1cm4ge31cclxuICAgIH1cclxuICAgIHRyeSB7XHJcbiAgICAgIGNvbnN0IHBhcnNlZCA9IEpTT04ucGFyc2UodGV4dCB8fCAne30nKSBhcyB1bmtub3duXHJcbiAgICAgIHJldHVybiBwYXJzZWQgJiYgdHlwZW9mIHBhcnNlZCA9PT0gJ29iamVjdCcgPyAocGFyc2VkIGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+KSA6IHt9XHJcbiAgICB9IGNhdGNoIHtcclxuICAgICAgcmV0dXJuIHt9XHJcbiAgICB9XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTYyNjdcdTg4NENcdTU5MDRcdTc0MDZcdTUxRkRcdTY1NzBcdTVFNzZcdTYyOEFcdTdFRDNcdTY3OUNcdTUxOTlcdTYyMTAgSlNPTlx1RkYxQlx1NUYwMlx1NUUzOFx1NEU1Rlx1NTMwNVx1NjIxMCAyMDAgKyBvazpmYWxzZVx1RkYwOFx1OTc2Mlx1Njc3Rlx1N0VERlx1NEUwMFx1NTkwNFx1NzQwNlx1RkYwOVx1MzAwMlxyXG4gICAqIEBwYXJhbSByZXMgXHU1NENEXHU1RTk0XHU1QkY5XHU4QzYxXHUzMDAyXHJcbiAgICogQHBhcmFtIGhhbmRsZXIgXHU1OTA0XHU3NDA2XHU1MUZEXHU2NTcwXHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICovXHJcbiAgYXN5bmMgZnVuY3Rpb24gYW5zd2VyKHJlczogSHR0cFJlc3BvbnNlLCBoYW5kbGVyOiAoKSA9PiB1bmtub3duIHwgUHJvbWlzZTx1bmtub3duPik6IFByb21pc2U8dm9pZD4ge1xyXG4gICAgdHJ5IHtcclxuICAgICAgY29uc3QgcmVzdWx0ID0gYXdhaXQgaGFuZGxlcigpXHJcbiAgICAgIGlmIChyZXN1bHQgIT09IHVuZGVmaW5lZCkgc2VuZChyZXMsIDIwMCwgcmVzdWx0KVxyXG4gICAgfSBjYXRjaCAoZXJyb3IpIHtcclxuICAgICAgc2VuZChyZXMsIDIwMCwgeyBvazogZmFsc2UsIG1lc3NhZ2U6IHJlZGFjdCgoZXJyb3IgYXMgRXJyb3IpPy5tZXNzYWdlID8/IFN0cmluZyhlcnJvcikpIH0pXHJcbiAgICB9XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTZDRThcdTUxOENcdTRFMDBcdTY3NjFcdTdDQkVcdTc4NkVcdThERUZcdTVGODRcdTc2ODRcdTYzQTVcdTUzRTNcdUZGMENcdTYzRDJcdTRFRjZcdTUzNzhcdThGN0RcdTY1RjZcdTgxRUFcdTUyQThcdTY0NThcdTYzODlcdTMwMDJcclxuICAgKiBAcGFyYW0gcGF0aCBcdTc2RjhcdTVCRjkgcHJlZml4IFx1NzY4NFx1OERFRlx1NUY4NFx1MzAwMlxyXG4gICAqIEBwYXJhbSBoYW5kbGVyIFx1NTkwNFx1NzQwNlx1NTFGRFx1NjU3MFx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIHJvdXRlKHBhdGg6IHN0cmluZywgaGFuZGxlcjogKHJlcTogSHR0cFJlcXVlc3QpID0+IHVua25vd24gfCBQcm9taXNlPHVua25vd24+KTogdm9pZCB7XHJcbiAgICBlZmZlY3QoXHJcbiAgICAgICgpID0+XHJcbiAgICAgICAgd2ViU2VydmVyLnJlZ2lzdGVyKHtcclxuICAgICAgICAgIGtpbmQ6ICdleGFjdCcsXHJcbiAgICAgICAgICBwYXRoOiBwcmVmaXggKyBwYXRoLFxyXG4gICAgICAgICAgaGFuZGxlcjogKHJlcSwgcmVzKSA9PiB7XHJcbiAgICAgICAgICAgIHZvaWQgYW5zd2VyKHJlcywgKCkgPT4gaGFuZGxlcihyZXEpKVxyXG4gICAgICAgICAgfSxcclxuICAgICAgICB9KSxcclxuICAgICAgYGx1bWE6IG1vY2sgXHU4REVGXHU3NTMxICR7cGF0aH1gLFxyXG4gICAgKVxyXG4gIH1cclxuXHJcbiAgLy8gLS0tLS0tLS0tLSBcdTRGMUFcdThCRERcdTUyMTdcdTg4NjggLS0tLS0tLS0tLVxyXG5cclxuICByb3V0ZSgnL21vY2svY2hhdHMnLCAoKSA9PiAoeyBvazogdHJ1ZSwgY2hhdHM6IG1vY2sudmlld3MoKSB9KSlcclxuXHJcbiAgLy8gLS0tLS0tLS0tLSBcdTY3RDBcdTRFMkFcdTRGMUFcdThCRERcdTc2ODRcdTZEODhcdTYwNkYgLS0tLS0tLS0tLVxyXG4gIC8vIHdlYlNlcnZlciBcdTUzRUFcdThCQTQgZXhhY3QgLyBwcmVmaXggXHU0RTI0XHU3OUNEXHU1MzM5XHU5MTREXHVGRjBDXHU2MzA5XHU1MjREXHU3RjAwXHU2Q0U4XHU1MThDXHU1NDBFXHU4MUVBXHU1REYxXHU0RUNFIFVSTCBcdTVDM0VcdTZCQjVcdTUzRDZcdTRGMUFcdThCREQgaWRcdTMwMDJcclxuICBjb25zdCBmZWVkQmFzZSA9IHByZWZpeCArICcvbW9jay9mZWVkJ1xyXG4gIGVmZmVjdChcclxuICAgICgpID0+XHJcbiAgICAgIHdlYlNlcnZlci5yZWdpc3Rlcih7XHJcbiAgICAgICAga2luZDogJ3ByZWZpeCcsXHJcbiAgICAgICAgcGF0aDogZmVlZEJhc2UsXHJcbiAgICAgICAgaGFuZGxlcjogKHJlcSwgcmVzKSA9PiB7XHJcbiAgICAgICAgICB2b2lkIGFuc3dlcihyZXMsICgpID0+IHtcclxuICAgICAgICAgICAgY29uc3QgcGF0aCA9IChyZXEudXJsID8/ICcvJykuc3BsaXQoJz8nKVswXSA/PyAnJ1xyXG4gICAgICAgICAgICBpZiAoIXBhdGguc3RhcnRzV2l0aChgJHtmZWVkQmFzZX0vYCkpIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogJ1x1N0YzQVx1NUMxMVx1NEYxQVx1OEJERCBpZCcgfVxyXG4gICAgICAgICAgICBjb25zdCBjaGF0SWQgPSBkZWNvZGVVUklDb21wb25lbnQocGF0aC5zbGljZShgJHtmZWVkQmFzZX0vYC5sZW5ndGgpKVxyXG4gICAgICAgICAgICBpZiAoY2hhdElkID09PSAnJykgcmV0dXJuIHsgb2s6IGZhbHNlLCBtZXNzYWdlOiAnXHU3RjNBXHU1QzExXHU0RjFBXHU4QkREIGlkJyB9XHJcbiAgICAgICAgICAgIGNvbnN0IG1lc3NhZ2VzID0gbW9jay5wcm92aWRlci5yZWFkTWVzc2FnZXMoY2hhdElkKVxyXG4gICAgICAgICAgICAvLyByZWFkTWVzc2FnZXMgXHU1QkY5XHU0RTBEXHU1QjU4XHU1NzI4XHU3Njg0XHU0RjFBXHU4QkREXHU3RUQ5XHU3QTdBXHU2NTcwXHU3RUM0XHVGRjFCXHU3NTI4IHZpZXdzIFx1NTMzQVx1NTIwNlx1NEUwMFx1NEUwQlx1NjZGNFx1NTNDQlx1NTk3RFxyXG4gICAgICAgICAgICBjb25zdCBrbm93biA9IG1vY2sudmlld3MoKS5zb21lKCh2aWV3KSA9PiB2aWV3LmNoYXRJZCA9PT0gY2hhdElkKVxyXG4gICAgICAgICAgICBpZiAoIWtub3duKSByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6IGBcdTRGMUFcdThCRERcdTRFMERcdTVCNThcdTU3MjhcdUZGMUEke2NoYXRJZH1gIH1cclxuICAgICAgICAgICAgcmV0dXJuIHsgb2s6IHRydWUsIGNoYXRJZCwgbWVzc2FnZXMgfVxyXG4gICAgICAgICAgfSlcclxuICAgICAgICB9LFxyXG4gICAgICB9KSxcclxuICAgICdsdW1hOiBtb2NrIFx1OERFRlx1NzUzMSAvbW9jay9mZWVkLzpjaGF0SWQnLFxyXG4gIClcclxuXHJcbiAgLy8gLS0tLS0tLS0tLSBcdTRFRTVcdTY3RDBcdTRFMkFcdTRFQkFcdTdDN0JcdThFQUJcdTRFRkRcdTUzRDFcdTZEODhcdTYwNkYgLS0tLS0tLS0tLVxyXG5cclxuICByb3V0ZSgnL21vY2svc2VuZCcsIGFzeW5jIChyZXEpID0+IHtcclxuICAgIGlmICgocmVxLm1ldGhvZCA/PyAnUE9TVCcpLnRvVXBwZXJDYXNlKCkgIT09ICdQT1NUJykgcmV0dXJuIHsgb2s6IGZhbHNlLCBtZXNzYWdlOiAnXHU4QkY3XHU3NTI4IFBPU1QgXHU1M0QxXHU5MDAxXHU2RDg4XHU2MDZGJyB9XHJcbiAgICBjb25zdCBib2R5ID0gYXdhaXQgcmVhZEJvZHkocmVxKVxyXG4gICAgY29uc3QgY2hhdElkID0gdHlwZW9mIGJvZHkuY2hhdElkID09PSAnc3RyaW5nJyA/IGJvZHkuY2hhdElkIDogJydcclxuICAgIGNvbnN0IHNlbmRlclVpbiA9IHR5cGVvZiBib2R5LnNlbmRlclVpbiA9PT0gJ3N0cmluZycgPyBib2R5LnNlbmRlclVpbiA6ICcnXHJcbiAgICBjb25zdCB0ZXh0ID0gdHlwZW9mIGJvZHkudGV4dCA9PT0gJ3N0cmluZycgPyBib2R5LnRleHQgOiAnJ1xyXG4gICAgaWYgKGNoYXRJZCA9PT0gJycgfHwgc2VuZGVyVWluID09PSAnJykgcmV0dXJuIHsgb2s6IGZhbHNlLCBtZXNzYWdlOiAnXHU3RjNBXHU1QzExXHU0RjFBXHU4QkREXHU2MjE2XHU1M0QxXHU5MDAxXHU4MDA1JyB9XHJcbiAgICBjb25zdCByZWMgPSBtb2NrLnNlbmQoY2hhdElkLCBzZW5kZXJVaW4sIHRleHQpXHJcbiAgICBpZiAoIXJlYykgcmV0dXJuIHsgb2s6IGZhbHNlLCBtZXNzYWdlOiAnXHU0RjFBXHU4QkREXHU0RTBEXHU1QjU4XHU1NzI4XHVGRjBDXHU2MjE2XHU4QkU1XHU4RUFCXHU0RUZEXHU0RTBEXHU1NzI4XHU4RkQ5XHU0RTJBXHU0RjFBXHU4QkREXHU5MUNDJyB9XHJcbiAgICByZXR1cm4geyBvazogdHJ1ZSwgbWlkOiByZWMubWlkIH1cclxuICB9KVxyXG5cclxuICAvLyAtLS0tLS0tLS0tIFx1OTFDRFx1N0Y2RVx1NkEyMVx1NjJERiAtLS0tLS0tLS0tXHJcblxyXG4gIHJvdXRlKCcvbW9jay9yZXNldCcsIChyZXEpID0+IHtcclxuICAgIGlmICgocmVxLm1ldGhvZCA/PyAnUE9TVCcpLnRvVXBwZXJDYXNlKCkgIT09ICdQT1NUJykgcmV0dXJuIHsgb2s6IGZhbHNlLCBtZXNzYWdlOiAnXHU4QkY3XHU3NTI4IFBPU1QgXHU5MUNEXHU3RjZFXHU2QTIxXHU2MkRGJyB9XHJcbiAgICBtb2NrLnJlc2V0KClcclxuICAgIHJldHVybiB7IG9rOiB0cnVlIH1cclxuICB9KVxyXG59XHJcbiIsICIvLyBMdW1hIFx1MDBCNyBtb2NrLXFxIFx1NTUyRlx1NEUwMFx1NUJGOVx1NTkxNlx1NTE2NVx1NTNFM1x1RkYxQVx1NTE4NVx1NUI1OFx1NjAwMVx1NkEyMVx1NjJERiBRUVx1RkYwQ1x1NEY5Qlx1MzAwQ2FnZW50IFx1OEMwM1x1OEJENVx1MzAwRFx1OTc2Mlx1Njc3Rlx1NzJFQ1x1N0FDQlx1OEREMVx1OTAxQSBhZ2VudFx1MzAwMlxuLy9cbi8vIFx1NEUwRFx1OEZERSBTbm93THVtYVx1MzAwMVx1NEUwRFx1NTE5OSBxcS1tc2ctc3RvcmUgXHU3Njg0IGZlZWRcdUZGMENcdTkxQ0RcdTU0MkZcdTUzNzNcdTkxQ0RcdTdGNkVcdUZGMUJcbi8vIFx1NEVBN1x1NTFGQVx1NzY4NFx1NkQ4OFx1NjA2Rlx1NUY2Mlx1NzJCNlx1NEUwRVx1NzcxRlx1NUI5RSBmZWVkIFx1OEJCMFx1NUY1NVx1RkYwOEZlZWRSZWNvcmRcdUZGMDlcdTVCOENcdTUxNjhcdTRFMDBcdTgxRjRcdTMwMDJcbi8vIGFnZW50LWxvb3AgXHU3Njg0XHU2M0E1XHU1MTY1XHU3MEI5XHU2NjJGIHNldEFnZW50XHVGRjFBXHU5NzYyXHU2NzdGXHU0RTBBXHU2NzA5XHU0RUJBXHU1M0QxXHU2RDg4XHU2MDZGIFx1MjE5MiBcdThGRDlcdTkxQ0NcdTU2REVcdThDMDMgXHUyMTkyIFx1NUMwNlx1Njc2NVx1NEVBNFx1N0VEOSByb3V0ZXJcdTMwMDJcbi8vIFx1NzZFRVx1NUY1NVx1NTkxNlx1OTBFOFx1RkYwOGhvc3QudHNcdUZGMDlcdTUzRUFcdTUxNDFcdThCQjhcdTRFQ0VcdTY3MkNcdTY1ODdcdTRFRjZcdTVCRkNcdTUxNjVcdUZGMENcdTUxODVcdTkwRThcdTVCOUVcdTczQjBcdTUzRUZcdTgxRUFcdTc1MzFcdTkxQ0RcdTY3ODRcdTMwMDJcblxuaW1wb3J0IHR5cGUgeyBGZWVkUmVjb3JkIH0gZnJvbSAnLi4vcXEtbXNnLXN0b3JlL2luZGV4LmpzJ1xuaW1wb3J0IHR5cGUgeyBDaGF0UHJvdmlkZXIsIENvbnRhY3QsIFNlbmRUYXJnZXQgfSBmcm9tICcuLi9xcS1hZ2VudC1sb29wL3BvcnRzLmpzJ1xuaW1wb3J0IHsgQk9ULCBDSEFUUywgTUFTVEVSLCBhY3RvckJ5VWluLCBjaGF0QnlJZCwgY3JlYXRlTW9ja1N0YXRlIH0gZnJvbSAnLi9zdGF0ZS5qcydcbmltcG9ydCB0eXBlIHsgQWN0b3IsIE1vY2tTdGF0ZSB9IGZyb20gJy4vc3RhdGUuanMnXG5cbi8vIFx1NzZFRVx1NUY1NVx1NTkxNlx1OTBFOFx1RkYwOGhvc3QudHNcdUZGMDlcdTUzRUFcdTRFQ0VcdThGRDlcdTkxQ0NcdTVCRkNcdTUxNjVcdUZGMUFcdThGRDBcdTg4NENcdTY1RjZcdTVERTVcdTUzODIgKyBIVFRQIFx1OERFRlx1NzUzMVx1NkNFOFx1NTE4Q1x1MzAwMlxuZXhwb3J0IHsgcmVnaXN0ZXJNb2NrUm91dGVzIH0gZnJvbSAnLi9yb3V0ZXMuanMnXG5leHBvcnQgdHlwZSB7IFJlZ2lzdGVyTW9ja1JvdXRlc09wdGlvbnMgfSBmcm9tICcuL3JvdXRlcy5qcydcblxuLyoqIFx1OTc2Mlx1Njc3Rlx1NEUwQVx1NEUwMFx1NEUyQVx1NEYxQVx1OEJERFx1NzY4NFx1ODlDNlx1NTZGRVx1RkYxQVx1NEYxQVx1OEJERFx1OEQ0NFx1NjU5OSArIFx1NTNFRlx1NjI2RVx1NkYxNFx1NzY4NFx1NTNEMVx1OTAwMVx1ODAwNSArIFx1NkQ4OFx1NjA2Rlx1Njk4Mlx1NTFCNVx1MzAwMiAqL1xuZXhwb3J0IGludGVyZmFjZSBNb2NrQ2hhdFZpZXcge1xuICBjaGF0SWQ6IHN0cmluZ1xuICBraW5kOiAnZ3JvdXAnIHwgJ3ByaXZhdGUnXG4gIG5hbWU6IHN0cmluZ1xuICAvKiogbWFzdGVyIFx1NjYyRlx1NTQyNlx1NTcyOFx1OEZEOVx1NEUyQVx1NEYxQVx1OEJERFx1OTFDQ1x1MzAwMiAqL1xuICBvd25lckluOiBib29sZWFuXG4gIC8qKiBcdTdGQTRcdTYyMTBcdTU0NThcdTY1NzBcdUZGMDhcdTU0MkJcdTY3M0FcdTU2NjhcdTRFQkFcdUZGMDlcdUZGMUJcdTc5QzFcdTgwNEFcdTRFM0EgMlx1RkYwOFx1NUJGOVx1NjVCOSArIFx1NjczQVx1NTY2OFx1NEVCQVx1RkYwOVx1MzAwMiAqL1xuICBtZW1iZXJDb3VudDogbnVtYmVyXG4gIC8qKiBcdTk3NjJcdTY3N0ZcdTRFMEFcdTUzRUZcdTYyNkVcdTZGMTRcdTc2ODRcdTUzRDFcdTkwMDFcdTgwMDVcdUZGMDhcdTRFQkFcdTdDN0JcdTYyMTBcdTU0NThcdUZGMUJcdTRFM0JcdTRFQkFcdTc5QzFcdTgwNEFcdTVDMzFcdTY2MkZcdTRFM0JcdTRFQkFcdTgxRUFcdTVERjFcdUZGMDlcdTMwMDIgKi9cbiAgc2VuZGVyczogeyB1aW46IHN0cmluZzsgbmljazogc3RyaW5nIH1bXVxuICAvKiogXHU1REYyXHU3RDJGXHU3OUVGXHU3Njg0XHU2RDg4XHU2MDZGXHU2NzYxXHU2NTcwXHUzMDAyICovXG4gIGNvdW50OiBudW1iZXJcbiAgLyoqIFx1NjcwMFx1OEZEMVx1NEUwMFx1Njc2MVx1NkQ4OFx1NjA2Rlx1RkYxQlx1NEYxQVx1OEJERFx1OEZEOFx1NkNBMVx1NkQ4OFx1NjA2Rlx1NjVGNlx1NEUzQSBudWxsXHUzMDAyICovXG4gIGxhc3Q6IHsgbmljazogc3RyaW5nOyB0ZXh0OiBzdHJpbmc7IGF0OiBudW1iZXIgfSB8IG51bGxcbn1cblxuLyoqIG1vY2stcXEgXHU4RkQwXHU4ODRDXHU2NUY2XHVGRjFBXHU4REVGXHU3NTMxXHU1QzQyXHVGRjA4bW9jay9yb3V0ZXMudHNcdUZGMDlcdTRFMEVcdTVDMDZcdTY3NjVcdTc2ODQgYWdlbnQtbG9vcCBcdTkwRkRcdTUzRUFcdThCQTRcdThGRDlcdTRFMDBcdTRFMkFcdTVCRjlcdThDNjFcdTMwMDIgKi9cbmV4cG9ydCBpbnRlcmZhY2UgTW9ja1FRIHtcbiAgLyoqIENoYXRQcm92aWRlciBcdTVCOUVcdTczQjBcdUZGMUFhZ2VudC1sb29wIFx1NjJGRlx1NTIzMFx1NUI4M1x1NUMzMVx1ODBGRFx1NjI4QSBtb2NrIFx1NEUxNlx1NzU0Q1x1NUY1M1x1NzcxRiBRUSBcdTc1MjhcdTMwMDIgKi9cbiAgcHJvdmlkZXI6IENoYXRQcm92aWRlclxuICAvKiogXHU1MTY4XHU5MEU4XHU0RjFBXHU4QkREXHU3Njg0XHU4OUM2XHU1NkZFXHVGRjA4XHU5NzYyXHU2NzdGXHU1REU2XHU0RkE3XHU1MjE3XHU4ODY4XHVGRjA5XHUzMDAyICovXG4gIHZpZXdzKCk6IE1vY2tDaGF0Vmlld1tdXG4gIC8qKiBcdTRFRTVcdTY3RDBcdTRFMkFcdTRFQkFcdTdDN0JcdThFQUJcdTRFRkRcdTUzRDFcdTZEODhcdTYwNkZcdUZGMDhcdTk3NjJcdTY3N0ZcdTUzRDFcdTkwMDFcdTY4NDZcdTUxNjVcdTUzRTNcdUZGMDlcdUZGMUJcdThGRDRcdTU2REVcdTg0M0RcdTVFOTNcdTc2ODRcdTZEODhcdTYwNkZcdUZGMENcdTk3NUVcdTZDRDVcdThGRDRcdTU2REUgbnVsbFx1MzAwMiAqL1xuICBzZW5kKGNoYXRJZDogc3RyaW5nLCBzZW5kZXJVaW46IHN0cmluZywgdGV4dDogc3RyaW5nKTogRmVlZFJlY29yZCB8IG51bGxcbiAgLyoqIFx1NkUwNVx1N0E3QVx1NTE2OFx1OTBFOFx1NkQ4OFx1NjA2Rlx1RkYwOFx1OTc2Mlx1Njc3Rlx1MzAwQ1x1OTFDRFx1N0Y2RVx1NkEyMVx1NjJERlx1MzAwRFx1NjMwOVx1OTRBRVx1RkYwOVx1MzAwMiAqL1xuICByZXNldCgpOiB2b2lkXG4gIC8qKlxuICAgKiBcdThCQkVcdTdGNkUgYWdlbnQgXHU2RDg4XHU2MDZGXHU1OTA0XHU3NDA2XHU1NjY4XHVGRjFBXHU0RUJBXHU3QzdCXHU2RDg4XHU2MDZGXHU4NDNEXHU1RTkzXHU1NDBFXHU1NkRFXHU4QzAzXHUzMDAyXG4gICAqIFx1NzcxRlx1NUI5RVx1N0Y1MVx1NTE3M1x1NEYxQVx1Nzg2Q1x1OEZDN1x1NkVFNFx1NjczQVx1NTY2OFx1NEVCQVx1ODFFQVx1NTNEMVx1NkQ4OFx1NjA2Rlx1RkYwQ1x1OEZEOVx1OTFDQ1x1NEZERFx1NjMwMVx1NTQwQ1x1NTNFM1x1NUY4NFx1RkYxQWJvdCBcdTc2ODQgc2VuZE1lc3NhZ2UgXHU0RTBEXHU4OUU2XHU1M0QxXHUzMDAyXG4gICAqL1xuICBzZXRBZ2VudChoYW5kbGVyOiAoKHJlYzogRmVlZFJlY29yZCkgPT4gdm9pZCkgfCBudWxsKTogdm9pZFxufVxuXG4vKipcbiAqIFx1NUVGQVx1NEUwMFx1NEUyQVx1NkEyMVx1NjJERiBRUSBcdThGRDBcdTg4NENcdTY1RjZcdTMwMDJcbiAqIEBwYXJhbSBub3cgXHU1M0Q2XHU1RjUzXHU1MjREXHU2NUY2XHU1MjNCXHVGRjA4bXNcdUZGMDlcdUZGMUJcdTZENEJcdThCRDVcdTZDRThcdTUxNjVcdTUwNDdcdTY1RjZcdTk0OUZcdTc1MjhcdUZGMENcdTlFRDhcdThCQTQgRGF0ZS5ub3dcdTMwMDJcbiAqIEByZXR1cm5zIFx1OEZEMFx1ODg0Q1x1NjVGNlx1NUJGOVx1OEM2MVx1MzAwMlxuICovXG5leHBvcnQgZnVuY3Rpb24gY3JlYXRlTW9ja1FRKG5vdzogKCkgPT4gbnVtYmVyID0gRGF0ZS5ub3csIHN0YXRlRmlsZT86IHN0cmluZyk6IE1vY2tRUSB7XG4gIGNvbnN0IHN0YXRlOiBNb2NrU3RhdGUgPSBjcmVhdGVNb2NrU3RhdGUobm93LCBzdGF0ZUZpbGUpXG4gIC8qKiBhZ2VudCBcdTZEODhcdTYwNkZcdTU5MDRcdTc0MDZcdTU2NjhcdUZGMDhzZXRBZ2VudCBcdThCQkVcdTdGNkVcdUZGMDlcdUZGMUJcdTk3NjJcdTY3N0ZcdTZEODhcdTYwNkZcdTg0M0RcdTVFOTNcdTU0MEVcdTU2REVcdThDMDNcdTMwMDIgKi9cbiAgbGV0IGFnZW50OiAoKHJlYzogRmVlZFJlY29yZCkgPT4gdm9pZCkgfCBudWxsID0gbnVsbFxuICAvKiogcHJvdmlkZXIub25NZXNzYWdlIFx1NzY4NFx1OEJBMlx1OTYwNVx1ODAwNVx1RkYxQlx1NEUwRSBhZ2VudCBcdTRFMDBcdTVFNzZcdTU3MjhcdTRFQkFcdTdDN0JcdTZEODhcdTYwNkZcdTg0M0RcdTVFOTNcdTU0MEVcdTY1MzZcdTUyMzBcdTU2REVcdThDMDNcdTMwMDIgKi9cbiAgY29uc3Qgc3Vic2NyaWJlcnMgPSBuZXcgU2V0PChyZWM6IEZlZWRSZWNvcmQpID0+IHZvaWQ+KClcblxuICAvKipcbiAgICogXHU5MDFBXHU3N0U1XHU1MTY4XHU5MEU4XHU4QkEyXHU5NjA1XHU4MDA1XHVGRjA4YWdlbnQgKyBvbk1lc3NhZ2UgXHU3Njg0XHU4QkEyXHU5NjA1XHU4MDA1XHVGRjA5XHVGRjFCXHU1M0VBXHU1QkY5XHU0RUJBXHU3QzdCXHU2RDg4XHU2MDZGXHU4QzAzXHU3NTI4XHUzMDAyXG4gICAqIEBwYXJhbSByZWMgXHU1MjFBXHU4NDNEXHU1RTkzXHU3Njg0XHU2RDg4XHU2MDZGXHUzMDAyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxuICAgKi9cbiAgZnVuY3Rpb24gZW1pdChyZWM6IEZlZWRSZWNvcmQpOiB2b2lkIHtcbiAgICBhZ2VudD8uKHJlYylcbiAgICBmb3IgKGNvbnN0IGhhbmRsZXIgb2Ygc3Vic2NyaWJlcnMpIGhhbmRsZXIocmVjKVxuICB9XG5cbiAgLyoqXG4gICAqIFx1NUVGQVx1NEUwMFx1NEUyQVx1NEYxQVx1OEJERFx1NzY4NFx1ODlDNlx1NTZGRVx1MzAwMlxuICAgKiBAcGFyYW0gY2hhdElkIFx1NEYxQVx1OEJERCBpZFx1MzAwMlxuICAgKiBAcGFyYW0gbWVzc2FnZXMgXHU4QkU1XHU0RjFBXHU4QkREXHU1RjUzXHU1MjREXHU2RDg4XHU2MDZGXHUzMDAyXG4gICAqIEByZXR1cm5zIFx1ODlDNlx1NTZGRVx1NUJGOVx1OEM2MVx1MzAwMlxuICAgKi9cbiAgZnVuY3Rpb24gdmlld09mKGNoYXRJZDogc3RyaW5nLCBtZXNzYWdlczogRmVlZFJlY29yZFtdKTogTW9ja0NoYXRWaWV3IHtcbiAgICBjb25zdCBjaGF0ID0gY2hhdEJ5SWQoY2hhdElkKVxuICAgIGlmICghY2hhdCkgdGhyb3cgbmV3IEVycm9yKGBcdTRGMUFcdThCREQgaWQgXHU0RTBEXHU1NDA4XHU2Q0Q1XHVGRjFBJHtjaGF0SWR9YClcbiAgICBjb25zdCBzZW5kZXJzOiB7IHVpbjogc3RyaW5nOyBuaWNrOiBzdHJpbmcgfVtdID0gW11cbiAgICBmb3IgKGNvbnN0IHVpbiBvZiBjaGF0LmFjdG9ycykge1xuICAgICAgY29uc3QgYWN0b3IgPSBhY3RvckJ5VWluKHVpbilcbiAgICAgIGlmIChhY3Rvcikgc2VuZGVycy5wdXNoKHsgdWluOiBhY3Rvci51aW4sIG5pY2s6IGFjdG9yLm5pY2sgfSlcbiAgICB9XG4gICAgY29uc3QgbGFzdFJlYyA9IG1lc3NhZ2VzLmxlbmd0aCA+IDAgPyBtZXNzYWdlc1ttZXNzYWdlcy5sZW5ndGggLSAxXSA6IHVuZGVmaW5lZFxuICAgIHJldHVybiB7XG4gICAgICBjaGF0SWQsXG4gICAgICBraW5kOiBjaGF0LmtpbmQsXG4gICAgICBuYW1lOiBjaGF0Lm5hbWUsXG4gICAgICBvd25lckluOiBjaGF0LmFjdG9ycy5pbmNsdWRlcyhNQVNURVIudWluKSxcbiAgICAgIG1lbWJlckNvdW50OiBjaGF0LmFjdG9ycy5sZW5ndGggKyAxLFxuICAgICAgc2VuZGVycyxcbiAgICAgIGNvdW50OiBtZXNzYWdlcy5sZW5ndGgsXG4gICAgICBsYXN0OiBsYXN0UmVjID8geyBuaWNrOiBsYXN0UmVjLm5pY2ssIHRleHQ6IGxhc3RSZWMudGV4dCwgYXQ6IGxhc3RSZWMuYXQgfSA6IG51bGwsXG4gICAgfVxuICB9XG5cbiAgLyoqXG4gICAqIFx1NUVGQVx1NEUwMFx1NEUyQVx1NEYxQVx1OEJERFx1NzY4NCBDb250YWN0XHVGRjA4cHJvdmlkZXIgXHU3Njg0IGxpc3RDb250YWN0cyAvIGxpc3RNZW1iZXJzIFx1NzUyOFx1RkYwOVx1MzAwMlxuICAgKiBAcGFyYW0gY2hhdCBcdTRGMUFcdThCRERcdTVCOUFcdTRFNDlcdTMwMDJcbiAgICogQHJldHVybnMgXHU4MDU0XHU3Q0ZCXHU0RUJBXHU2M0NGXHU4RkYwXHUzMDAyXG4gICAqL1xuICBmdW5jdGlvbiBjb250YWN0T2YoY2hhdDogeyBjaGF0SWQ6IHN0cmluZzsga2luZDogJ2dyb3VwJyB8ICdwcml2YXRlJzsgbmFtZTogc3RyaW5nOyBhY3RvcnM6IHN0cmluZ1tdIH0pOiBDb250YWN0IHtcbiAgICByZXR1cm4ge1xuICAgICAga2luZDogY2hhdC5raW5kLFxuICAgICAgY2hhdElkOiBjaGF0LmNoYXRJZCxcbiAgICAgIG5hbWU6IGNoYXQubmFtZSxcbiAgICAgIHVpbjogY2hhdC5raW5kID09PSAncHJpdmF0ZScgPyAoY2hhdC5hY3RvcnNbMF0gPz8gJycpIDogbnVsbCxcbiAgICAgIG1lbWJlckNvdW50OiBjaGF0LmtpbmQgPT09ICdncm91cCcgPyBjaGF0LmFjdG9ycy5sZW5ndGggKyAxIDogbnVsbCxcbiAgICAgIG93bmVySW46IGNoYXQuYWN0b3JzLmluY2x1ZGVzKE1BU1RFUi51aW4pLFxuICAgIH1cbiAgfVxuXG4gIGNvbnN0IHByb3ZpZGVyOiBDaGF0UHJvdmlkZXIgPSB7XG4gICAgc2VsZlVpbjogQk9ULnVpbixcbiAgICBvd25lclVpbjogTUFTVEVSLnVpbixcbiAgICBhc3luYyBzZW5kTWVzc2FnZSh0YXJnZXQ6IFNlbmRUYXJnZXQsIHRleHQ6IHN0cmluZykge1xuICAgICAgLy8gXHU2NzNBXHU1NjY4XHU0RUJBXHU4OUM2XHU4OUQyXHU1M0QxXHU2RDg4XHU2MDZGXHVGRjFBXHU4NDNEXHU1RTkzXHU0RjQ2XHU0RTBEXHU4OUU2XHU1M0QxIGFnZW50XHVGRjA4XHU0RTBFXHU3NzFGXHU1QjlFXHU3RjUxXHU1MTczXHU4RkM3XHU2RUU0XHU4MUVBXHU1M0QxXHU2RDg4XHU2MDZGXHU1NDBDXHU1M0UzXHU1Rjg0XHVGRjA5XG4gICAgICBjb25zdCByZWMgPSBzdGF0ZS5hcHBlbmQodGFyZ2V0LmNoYXRJZCwgQk9ULnVpbiwgdGV4dClcbiAgICAgIHJldHVybiByZWMgPyB7IG9rOiB0cnVlLCBtaWQ6IHJlYy5taWQgfSA6IHsgb2s6IGZhbHNlLCBtaWQ6IG51bGwgfVxuICAgIH0sXG4gICAgb25NZXNzYWdlKGhhbmRsZXI6IChyZWM6IEZlZWRSZWNvcmQpID0+IHZvaWQpIHtcbiAgICAgIHN1YnNjcmliZXJzLmFkZChoYW5kbGVyKVxuICAgICAgcmV0dXJuICgpID0+IHtcbiAgICAgICAgc3Vic2NyaWJlcnMuZGVsZXRlKGhhbmRsZXIpXG4gICAgICB9XG4gICAgfSxcbiAgICBsaXN0Q29udGFjdHMoKSB7XG4gICAgICByZXR1cm4gQ0hBVFMubWFwKChjaGF0KSA9PiBjb250YWN0T2YoY2hhdCkpXG4gICAgfSxcbiAgICBsaXN0TWVtYmVycyhjaGF0SWQ6IHN0cmluZykge1xuICAgICAgY29uc3QgY2hhdCA9IGNoYXRCeUlkKGNoYXRJZClcbiAgICAgIGlmICghY2hhdCB8fCBjaGF0LmtpbmQgIT09ICdncm91cCcpIHJldHVybiBudWxsXG4gICAgICByZXR1cm4gY2hhdC5hY3RvcnNcbiAgICAgICAgLm1hcCgodWluKSA9PiBhY3RvckJ5VWluKHVpbikpXG4gICAgICAgIC5maWx0ZXIoKGFjdG9yKTogYWN0b3IgaXMgQWN0b3IgPT4gYWN0b3IgIT09IG51bGwpXG4gICAgICAgIC5tYXAoKGFjdG9yKSA9PiAoe1xuICAgICAgICAgIGtpbmQ6ICdwcml2YXRlJyBhcyBjb25zdCxcbiAgICAgICAgICBjaGF0SWQ6IGBwcml2YXRlOiR7YWN0b3IudWlufWAsXG4gICAgICAgICAgbmFtZTogYWN0b3IubmljayxcbiAgICAgICAgICB1aW46IGFjdG9yLnVpbixcbiAgICAgICAgICBtZW1iZXJDb3VudDogbnVsbCxcbiAgICAgICAgICBvd25lckluOiBhY3Rvci51aW4gPT09ICcxMDAwMCcsXG4gICAgICAgIH0pKVxuICAgIH0sXG4gICAgcmVhZE1lc3NhZ2VzKGNoYXRJZDogc3RyaW5nLCBsaW1pdD86IG51bWJlcikge1xuICAgICAgcmV0dXJuIHN0YXRlLnJlYWQoY2hhdElkLCBsaW1pdCkgPz8gW11cbiAgICB9LFxuICB9XG5cbiAgcmV0dXJuIHtcbiAgICBwcm92aWRlcixcbiAgICB2aWV3cygpIHtcbiAgICAgIHJldHVybiBDSEFUUy5tYXAoKGNoYXQpID0+IHZpZXdPZihjaGF0LmNoYXRJZCwgc3RhdGUucmVhZChjaGF0LmNoYXRJZCkgPz8gW10pKVxuICAgIH0sXG4gICAgc2VuZChjaGF0SWQsIHNlbmRlclVpbiwgdGV4dCkge1xuICAgICAgY29uc3QgcmVjID0gc3RhdGUuYXBwZW5kKGNoYXRJZCwgc2VuZGVyVWluLCB0ZXh0KVxuICAgICAgaWYgKHJlYykgZW1pdChyZWMpXG4gICAgICByZXR1cm4gcmVjXG4gICAgfSxcbiAgICByZXNldCgpIHtcbiAgICAgIHN0YXRlLnJlc2V0KClcbiAgICB9LFxuICAgIHNldEFnZW50KGhhbmRsZXIpIHtcbiAgICAgIGFnZW50ID0gaGFuZGxlclxuICAgIH0sXG4gIH1cbn1cbiIsICIvLyBMdW1hIFx1MDBCNyBcdTRGMUFcdThCRERcdThCRkJcdTUxOTlcdTY3NDNcdTk2NTBcdUZGMDhcdTY3MkNcdTVDNDJcdTRFMERcdTRGOURcdThENTZcdTRFRkJcdTRGNTUgRFNIIC8gT25lQm90IFx1NEVFM1x1NzgwMVx1RkYwOVxyXG4vL1xyXG4vLyBcdThCQkVcdThCQTFcdTg5QzFcdTMwMEFRUSBcdTZEODhcdTYwNkZcdTYzQTVcdTY1MzZcdTRFMEVcdTVCNThcdTUwQThcdTY3M0FcdTUyMzZcdTMwMEJcdTAwQTdcdTRFOENcdUZGMUFcdTZCQ0ZcdTRFMkFcdTRGMUFcdThCRERcdTRFMjRcdTRFMkFcdTcyRUNcdTdBQ0JcdTVGMDBcdTUxNzNcdUZGMENcclxuLy8gICBcdThCRkJcdTY3NDNcdTk2NTAgPSBcdTUxNDFcdThCQjhcdTYzQTVcdTY1MzZcdTMwMDFcdTVCNThcdTUwQThcdTMwMDFcdTZEODhcdThEMzlcdThCRTVcdTRGMUFcdThCRERcdTc2ODRcdTZEODhcdTYwNkZcdUZGMDhcdTRFOEJcdTRFRjZcdTUxNjVcdTUzRTNcdTdCMkNcdTRFMDBcdTkwNTNcdTk1RjhcdUZGMENcdTdCQTFcdTUyMzBcdTg0M0RcdTc2RDhcdUZGMDlcdUZGMUJcclxuLy8gICBcdTUxOTlcdTY3NDNcdTk2NTAgPSBcdTUxNDFcdThCQjhcdTU0MTFcdThCRTVcdTRGMUFcdThCRERcdTUzRDFcdTkwMDFcdTRFRkJcdTRGNTVcdTUxODVcdTVCQjlcdUZGMDhcdTYyOTVcdTkwMTJcdTVDNDJcdTU1MkZcdTRFMDBcdTUxRkFcdTUzRTNcdTY4QzBcdTY3RTVcdUZGMDlcdTMwMDJcclxuLy9cclxuLy8gXHU0RTA5XHU2NzYxXHU3ODZDXHU4OUM0XHU1MjE5XHVGRjFBXHJcbi8vICAgMS4gXHU0RTNCXHU0RUJBXHU3OUMxXHU4MDRBXHU2MDUyXHU0RTNBXHU4QkZCICsgXHU1MTk5XHVGRjBDXHU3NTMxXHU0RUUzXHU3ODAxXHU3N0VEXHU4REVGXHU0RkREXHU4QkMxXHVGRjBDXHU0RTBEXHU1MTk5XHU4RkRCIGFjY2Vzcy5qc29uXHVGRjA4XHU5NjkwXHU3OUMxXHU5NzYyXHU2NzAwXHU1QzBGXHVGRjA5XHVGRjFCXHJcbi8vICAgMi4gXHU2NzQzXHU5NjUwXHU0RTAwXHU1RjhCXHU2N0U1XHU1MTg1XHU1QjU4XHU3MEVEXHU4ODY4XHVGRjBDXHU2QkNGXHU2QjIxXHU3M0IwXHU2N0U1XHU1RjUzXHU0RTBCXHU1MDNDXHVGRjBDXHU0RTBEXHU3RjEzXHU1QjU4XHU1MjI0XHU1QjlBXHU3RUQzXHU2NzlDXHVGRjA4XHU2NEE0XHU5NTAwXHU3QUNCXHU1MzczXHU3NTFGXHU2NTQ4XHVGRjA5XHVGRjFCXHJcbi8vICAgMy4gXHU1M0VBXHU2NzA5IGZhbHNlIFx1MjE5MiB0cnVlIC8gdHJ1ZSBcdTIxOTIgZmFsc2UgXHU2MjREXHU3Qjk3XHU1M0Q4XHU2NkY0XHVGRjBDXHU5MUNEXHU1OTBEXHU2Mzg4XHU0RTg4XHU0RTBEXHU5MUNEXHU1MTk5XHU2NTg3XHU0RUY2XHUzMDAyXHJcblxyXG5pbXBvcnQgeyBleGlzdHNTeW5jIH0gZnJvbSAnbm9kZTpmcydcclxuaW1wb3J0IHsgam9pbiB9IGZyb20gJ25vZGU6cGF0aCdcclxuXHJcbmltcG9ydCB0eXBlIHsgTG9nU2luayB9IGZyb20gJy4uL2NvcmUvbG9nZ2VyLmpzJ1xyXG5pbXBvcnQgeyBkYXRhRGlyIGFzIGx1bWFEYXRhRGlyLCByZWFkSnNvbiwgd3JpdGVKc29uIH0gZnJvbSAnLi4vY29yZS9zdG9yZS5qcydcclxuXHJcbi8qKiBcdTRFMDBcdTRFMkFcdTRGMUFcdThCRERcdTc2ODRcdTY3NDNcdTk2NTBcdThCQjBcdTVGNTVcdUZGMDhhY2Nlc3MuanNvbiBcdTc2ODRcdTRFMDBcdTY4M0NcdUZGMDlcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBDaGF0UGVybXMge1xyXG4gIC8qKiBcdThCRkJcdTY3NDNcdTk2NTBcdUZGMUFcdTUxNDFcdThCQjhcdTYzQTVcdTY1MzZcdTMwMDFcdTVCNThcdTUwQThcdTMwMDFcdTZEODhcdThEMzlcdThCRTVcdTRGMUFcdThCRERcdTc2ODRcdTZEODhcdTYwNkZcdTMwMDIgKi9cclxuICByZWFkOiBib29sZWFuXHJcbiAgLyoqIFx1NTE5OVx1Njc0M1x1OTY1MFx1RkYxQVx1NTE0MVx1OEJCOFx1NTQxMVx1OEJFNVx1NEYxQVx1OEJERFx1NTNEMVx1OTAwMVx1NEVGQlx1NEY1NVx1NTE4NVx1NUJCOVx1MzAwMiAqL1xyXG4gIHdyaXRlOiBib29sZWFuXHJcbiAgLyoqIFx1OEJGQlx1Njc0M1x1OTY1MFx1NjM4OFx1NEU4OFx1NjVGNlx1NTIzQlx1RkYwOG1zXHVGRjA5XHVGRjBDXHU1Mzg2XHU1M0YyXHU1NkRFXHU4ODY1XHU3Njg0XHU4RDc3XHU3MEI5XHU1MjI0XHU1QjlBXHU3NTI4XHVGRjFCXHU0RUNFXHU2NzJBXHU2Mzg4XHU0RTg4XHU0RTNBIG51bGxcdTMwMDIgKi9cclxuICByZWFkR3JhbnRlZEF0OiBudW1iZXIgfCBudWxsXHJcbiAgLyoqIFx1NTE5OVx1Njc0M1x1OTY1MFx1NjM4OFx1NEU4OFx1NjVGNlx1NTIzQlx1RkYwOG1zXHVGRjA5XHUzMDAyICovXHJcbiAgd3JpdGVHcmFudGVkQXQ6IG51bWJlciB8IG51bGxcclxuICAvKiogXHU4QkZCXHU2NzQzXHU5NjUwXHU2NEE0XHU5NTAwXHU2NUY2XHU1MjNCXHVGRjA4bXNcdUZGMDlcdUZGMENcdTc1MjhcdTY3NjVcdTg5RTNcdTkxQ0FcdTMwMENcdThGRDlcdTZCQjVcdTY1RjZcdTk1RjRcdTRFM0FcdTRFQzBcdTRFNDhcdTZDQTFcdTY3MDlcdThCRTVcdTRGMUFcdThCRERcdTc2ODRcdTZEODhcdTYwNkZcdTMwMERcdTMwMDIgKi9cclxuICByZXZva2VkUmVhZEF0OiBudW1iZXIgfCBudWxsXHJcbiAgLyoqIFx1NTE5OVx1Njc0M1x1OTY1MFx1NjRBNFx1OTUwMFx1NjVGNlx1NTIzQlx1RkYwOG1zXHVGRjA5XHUzMDAyICovXHJcbiAgcmV2b2tlZFdyaXRlQXQ6IG51bWJlciB8IG51bGxcclxufVxyXG5cclxuLyoqIFx1Njc0M1x1OTY1MFx1NTFGQVx1NTNFM1x1RkYxQVx1NEU4Qlx1NEVGNlx1NTE2NVx1NTNFM1x1NEUwRVx1NjI5NVx1OTAxMlx1NUM0Mlx1NTNFQVx1NzUyOFx1OEZEOVx1NTFFMFx1NEUyQVx1NjVCOVx1NkNENVx1RkYwQ1x1NEUwRFx1NzhCMFx1NUI1OFx1NTBBOFx1N0VDNlx1ODI4Mlx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIEFjY2Vzc1N0b3JlIHtcclxuICAvKiogXHU4QkU1XHU0RjFBXHU4QkREXHU3M0IwXHU1NzI4XHU4MEZEXHU0RTBEXHU4MEZEXHU4QkZCXHVGRjA4XHU0RTNCXHU0RUJBXHU3OUMxXHU4MDRBXHU2MDUyXHU0RTNBIHRydWVcdUZGMDlcdTMwMDIgKi9cclxuICBjYW5SZWFkKGNoYXRJZDogc3RyaW5nKTogYm9vbGVhblxyXG4gIC8qKiBcdThCRTVcdTRGMUFcdThCRERcdTczQjBcdTU3MjhcdTgwRkRcdTRFMERcdTgwRkRcdTUxOTlcdUZGMDhcdTRFM0JcdTRFQkFcdTc5QzFcdTgwNEFcdTYwNTJcdTRFM0EgdHJ1ZVx1RkYwOVx1MzAwMiAqL1xyXG4gIGNhbldyaXRlKGNoYXRJZDogc3RyaW5nKTogYm9vbGVhblxyXG4gIC8qKiBcdTYzODhcdTRFODhcdThCRkJcdTY3NDNcdTk2NTBcdUZGMUJcdThGRDRcdTU2REVcdTY2MkZcdTU0MjZcdTc3MUZcdTc2ODRcdTUzRDFcdTc1MUZcdTRFODYgZmFsc2UgXHUyMTkyIHRydWVcdUZGMDhcdTU2REVcdTg4NjVcdTk2MUZcdTUyMTdcdTk3NjBcdTVCODNcdTg5RTZcdTUzRDFcdUZGMDlcdTMwMDIgKi9cclxuICBncmFudFJlYWQoY2hhdElkOiBzdHJpbmcpOiB7IGNoYW5nZWQ6IGJvb2xlYW4gfVxyXG4gIC8qKiBcdTY0QTRcdTk1MDBcdThCRkJcdTY3NDNcdTk2NTBcdUZGMDhcdTVERjJcdTVCNThcdTY1NzBcdTYzNkVcdTRGRERcdTc1NTlcdUZGMENcdTUzRUFcdTY2MkZcdTUwNUNcdTZCNjJcdTYzQTVcdTY1MzZcdTRFMEVcdTZEODhcdThEMzlcdUZGMDlcdTMwMDIgKi9cclxuICByZXZva2VSZWFkKGNoYXRJZDogc3RyaW5nKTogeyBjaGFuZ2VkOiBib29sZWFuIH1cclxuICAvKiogXHU2Mzg4XHU0RTg4XHU1MTk5XHU2NzQzXHU5NjUwXHUzMDAyICovXHJcbiAgZ3JhbnRXcml0ZShjaGF0SWQ6IHN0cmluZyk6IHsgY2hhbmdlZDogYm9vbGVhbiB9XHJcbiAgLyoqIFx1NjRBNFx1OTUwMFx1NTE5OVx1Njc0M1x1OTY1MFx1RkYwOFx1N0FDQlx1NTM3M1x1NzUxRlx1NjU0OFx1RkYwQ1x1NjI5NVx1OTAxMlx1NUM0Mlx1NEUwQlx1NkIyMVx1NjhDMFx1NjdFNVx1NUMzMVx1NjJEMlx1RkYwOVx1MzAwMiAqL1xyXG4gIHJldm9rZVdyaXRlKGNoYXRJZDogc3RyaW5nKTogeyBjaGFuZ2VkOiBib29sZWFuIH1cclxuICAvKiogXHU1MjE3XHU1MUZBXHU2MjQwXHU2NzA5XHU4NDNEXHU4RkM3XHU3NkQ4XHU3Njg0XHU0RjFBXHU4QkREXHU2NzQzXHU5NjUwXHVGRjA4XHU0RTBEXHU1NDJCXHU0RTNCXHU0RUJBXHU3OUMxXHU4MDRBXHVGRjA5XHVGRjBDXHU2MzA5IGNoYXRJZCBcdTYzOTJcdTVFOEZcdTMwMDIgKi9cclxuICBsaXN0KCk6IEFycmF5PHsgY2hhdElkOiBzdHJpbmcgfSAmIENoYXRQZXJtcz5cclxuICAvKiogXHU0RTNCXHU0RUJBXHU3OUMxXHU4MDRBXHU3Njg0XHU0RjFBXHU4QkREIGlkXHVGRjA4XHU1RjYyXHU1OTgyIHByaXZhdGU6MTAwMDFcdUZGMDlcdUZGMUJcdTZDQTFcdTkxNERcdTRFM0JcdTRFQkFcdTUzRjdcdTY1RjZcdTRFM0FcdTdBN0FcdTRFMzJcdTMwMDIgKi9cclxuICBvd25lckNoYXRJZCgpOiBzdHJpbmdcclxufVxyXG5cclxuLyoqIFx1NTIxQlx1NUVGQVx1Njc0M1x1OTY1MFx1ODg2OFx1NjI0MFx1OTcwMFx1NzY4NFx1NEY5RFx1OEQ1Nlx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIEFjY2Vzc09wdGlvbnMge1xyXG4gIC8qKiBcdTY1NzBcdTYzNkVcdTc2RUVcdTVGNTVcdUZGMUJcdTRFMERcdTRGMjBcdTUyMTlcdTc1Mjggc3RvcmUudHMgXHU3Njg0IGRhdGFEaXIoKVx1RkYwOFx1NTNENyBMVU1BX0RBVEFfRElSIFx1NUY3MVx1NTRDRFx1RkYwOVx1MzAwMiAqL1xyXG4gIGRhdGFEaXI/OiBzdHJpbmdcclxuICAvKiogXHU0RTNCXHU0RUJBIFFRIFx1NTNGN1x1RkYwOFx1Njc2NVx1ODFFQVx1OTE0RFx1N0Y2RVx1RkYwOVx1RkYxQlx1NEUzQVx1N0E3QVx1NjVGNlx1NEUwRFx1NTA1QVx1MzAwQ1x1NEUzQlx1NEVCQVx1NzlDMVx1ODA0QVx1NjA1Mlx1OEJGQlx1NTE5OVx1MzAwRFx1NzdFRFx1OERFRlx1MzAwMlxyXG4gICAqICBcdTRGMjBcdTUxRkRcdTY1NzBcdTY1RjZcdTZCQ0ZcdTZCMjFcdTczQjBcdTUzRDZcdUZGMDhcdTk3NjJcdTY3N0ZcdTY1MzlcdTUzRjdcdTU0MEVcdTdBQ0JcdTUzNzNcdTc1MUZcdTY1NDhcdUZGMENcdTRFMEUgUG9saWN5IFx1NzBFRFx1NzUxRlx1NjU0OFx1NTNFM1x1NUY4NFx1NEUwMFx1ODFGNFx1RkYwOVx1MzAwMiAqL1xyXG4gIG93bmVyVWluOiBzdHJpbmcgfCAoKCkgPT4gc3RyaW5nKVxyXG4gIC8qKiBcdTUzRDZcdTVGNTNcdTUyNERcdTY1RjZcdTUyM0JcdUZGMENcdTlFRDhcdThCQTQgRGF0ZS5ub3dcdUZGMUJcdTZENEJcdThCRDVcdTZDRThcdTUxNjVcdTUwNDdcdTY1RjZcdTk0OUZcdTMwMDIgKi9cclxuICBub3c/OiAoKSA9PiBudW1iZXJcclxuICAvKiogXHU2NUU1XHU1RkQ3XHU1MUZBXHU1M0UzXHVGRjFCYWNjZXNzLmpzb24gXHU1NzRGXHU2Mzg5XHU2NUY2XHU1NzI4XHU4RkQ5XHU5MUNDXHU1NDRBXHU4QjY2XHUzMDAyICovXHJcbiAgbG9nPzogTG9nU2lua1xyXG59XHJcblxyXG4vKiogXHU2NTg3XHU0RUY2XHU1NDBEXHVGRjFBXHU2NzQzXHU5NjUwXHU4NDNEXHU1NzI4XHU2NTcwXHU2MzZFXHU3NkVFXHU1RjU1XHU0RTBCXHU3Njg0IGFjY2Vzcy5qc29uXHUzMDAyICovXHJcbmNvbnN0IEFDQ0VTU19GSUxFID0gJ2FjY2Vzcy5qc29uJ1xyXG5cclxuLyoqIFx1NjU4N1x1NEVGNlx1NTE4NVx1NUJCOVx1NUY2Mlx1NzJCNlx1RkYxQVx1NTNFQVx1NjcwOSBjaGF0cyBcdTRFMDBcdTVDNDJcdUZGMENpZCBcdTVGNjJcdTU5ODIgJ2dyb3VwOjEyMycgLyAncHJpdmF0ZTo3ODknXHUzMDAyICovXHJcbmludGVyZmFjZSBBY2Nlc3NGaWxlIHtcclxuICBjaGF0czogUmVjb3JkPHN0cmluZywgdW5rbm93bj5cclxufVxyXG5cclxuLyoqXHJcbiAqIFx1OTAyMFx1NEUwMFx1NEVGRFx1N0E3QVx1Njc0M1x1OTY1MFx1RkYxQVx1OEJGQlx1NTE5OVx1OTBGRFx1NTE3M1x1MzAwMVx1NTZEQlx1NEUyQVx1NjVGNlx1NTIzQlx1OTBGRFx1N0E3QVx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTY1QjBcdTc2ODRcdTY3NDNcdTk2NTBcdTVCRjlcdThDNjFcdUZGMDhcdTZCQ0ZcdTZCMjFcdThDMDNcdTc1MjhcdTkwRkRcdTY2MkZcdTY1QjBcdTVCOUVcdTRGOEJcdUZGMENcdTkwN0ZcdTUxNERcdTUxNzFcdTRFQUJcdTVGMTVcdTc1MjhcdUZGMDlcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIGVtcHR5UGVybXMoKTogQ2hhdFBlcm1zIHtcclxuICByZXR1cm4ge1xyXG4gICAgcmVhZDogZmFsc2UsXHJcbiAgICB3cml0ZTogZmFsc2UsXHJcbiAgICByZWFkR3JhbnRlZEF0OiBudWxsLFxyXG4gICAgd3JpdGVHcmFudGVkQXQ6IG51bGwsXHJcbiAgICByZXZva2VkUmVhZEF0OiBudWxsLFxyXG4gICAgcmV2b2tlZFdyaXRlQXQ6IG51bGwsXHJcbiAgfVxyXG59XHJcblxyXG4vKipcclxuICogXHU2MjhBXHU2NzJBXHU3N0U1XHU1MDNDXHU2NTM2XHU3QTg0XHU2MjEwXHU2QkVCXHU3OUQyXHU2NUY2XHU5NUY0XHU2MjMzXHVGRjA4XHU1M0VBXHU4QkE0XHU2NzA5XHU5NjUwXHU2NTcwXHU1QjU3XHVGRjBDXHU1MTc2XHU0RjU5XHU1RjUzIG51bGxcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIHZhbHVlIFx1NjU4N1x1NEVGNlx1OTFDQ1x1OEJGQlx1NTIzMFx1NzY4NFx1NTM5Rlx1NTlDQlx1NTAzQ1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTUzRUZcdTc1MjhcdTc2ODRcdTY1RjZcdTk1RjRcdTYyMzNcdTYyMTYgbnVsbFx1MzAwMlxyXG4gKi9cclxuZnVuY3Rpb24gYXNUaW1lKHZhbHVlOiB1bmtub3duKTogbnVtYmVyIHwgbnVsbCB7XHJcbiAgcmV0dXJuIHR5cGVvZiB2YWx1ZSA9PT0gJ251bWJlcicgJiYgTnVtYmVyLmlzRmluaXRlKHZhbHVlKSA/IHZhbHVlIDogbnVsbFxyXG59XHJcblxyXG4vKipcclxuICogXHU2MjhBXHU2NTg3XHU0RUY2XHU5MUNDXHU3Njg0XHU0RTAwXHU2ODNDXHU2NTM2XHU3QTg0XHU2MjEwIENoYXRQZXJtc1x1RkYwQ1x1NUI1N1x1NkJCNVx1N0M3Qlx1NTc4Qlx1NEUwRFx1NUJGOVx1NEUwMFx1NUY4Qlx1NjMwOVx1OUVEOFx1OEJBNFx1NTAzQ1x1MzAwMlxyXG4gKiBAcGFyYW0gcmF3IGFjY2Vzcy5qc29uIFx1OTFDQ1x1NTM1NVx1NEUyQVx1NEYxQVx1OEJERFx1NzY4NFx1NTM5Rlx1NTlDQlx1NTAzQ1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTY1MzZcdTdBODRcdTU0MEVcdTc2ODRcdTY3NDNcdTk2NTBcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIG5vcm1hbGl6ZVBlcm1zKHJhdzogdW5rbm93bik6IENoYXRQZXJtcyB7XHJcbiAgY29uc3Qgc3JjID0gKHJhdyAmJiB0eXBlb2YgcmF3ID09PSAnb2JqZWN0JyA/IHJhdyA6IHt9KSBhcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPlxyXG4gIHJldHVybiB7XHJcbiAgICByZWFkOiBzcmMucmVhZCA9PT0gdHJ1ZSxcclxuICAgIHdyaXRlOiBzcmMud3JpdGUgPT09IHRydWUsXHJcbiAgICByZWFkR3JhbnRlZEF0OiBhc1RpbWUoc3JjLnJlYWRHcmFudGVkQXQpLFxyXG4gICAgd3JpdGVHcmFudGVkQXQ6IGFzVGltZShzcmMud3JpdGVHcmFudGVkQXQpLFxyXG4gICAgcmV2b2tlZFJlYWRBdDogYXNUaW1lKHNyYy5yZXZva2VkUmVhZEF0KSxcclxuICAgIHJldm9rZWRXcml0ZUF0OiBhc1RpbWUoc3JjLnJldm9rZWRXcml0ZUF0KSxcclxuICB9XHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTUyMUJcdTVFRkFcdTY3NDNcdTk2NTBcdTg4NjhcdUZGMUFcdTU0MkZcdTUyQThcdTY1RjZcdThGN0RcdTUxNjUgYWNjZXNzLmpzb24gXHU1RUZBXHU1MTg1XHU1QjU4XHU3MEVEXHU4ODY4XHVGRjBDXHU0RTRCXHU1NDBFXHU2QkNGXHU2QjIxXHU1M0Q4XHU2NkY0XHU1MjM3XHU3MEVEXHU4ODY4ICsgXHU1MzlGXHU1QjUwXHU4NDNEXHU3NkQ4XHUzMDAyXHJcbiAqIEBwYXJhbSBvcHRpb25zIFx1ODlDMSBBY2Nlc3NPcHRpb25zXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1Njc0M1x1OTY1MFx1NTFGQVx1NTNFM1x1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIGNyZWF0ZUFjY2Vzc1N0b3JlKG9wdGlvbnM6IEFjY2Vzc09wdGlvbnMpOiBBY2Nlc3NTdG9yZSB7XHJcbiAgY29uc3QgZmlsZSA9IGpvaW4ob3B0aW9ucy5kYXRhRGlyID8/IGx1bWFEYXRhRGlyKCksIEFDQ0VTU19GSUxFKVxyXG4gIGNvbnN0IG5vdyA9IG9wdGlvbnMubm93ID8/IERhdGUubm93XHJcbiAgY29uc3QgbG9nID0gb3B0aW9ucy5sb2dcclxuXHJcbiAgLyoqXHJcbiAgICogXHU3M0IwXHU1M0Q2XHU0RTNCXHU0RUJBXHU3OUMxXHU4MDRBXHU3Njg0XHU0RjFBXHU4QkREIGlkXHVGRjA4XHU5MTREXHU3RjZFXHU2NTM5XHU1M0Y3XHU1NDBFXHU3QUNCXHU1MzczXHU4RERGXHU5NjhGXHVGRjBDXHU0RTBEXHU3RjEzXHU1QjU4XHVGRjA5XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU1RjYyXHU1OTgyIHByaXZhdGU6MTAwMDFcdUZGMUJcdTZDQTFcdTkxNERcdTRFM0JcdTRFQkFcdTUzRjdcdTY1RjZcdTRFM0FcdTdBN0FcdTRFMzJcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBjdXJyZW50T3duZXJJZCgpOiBzdHJpbmcge1xyXG4gICAgY29uc3QgdWluID0gdHlwZW9mIG9wdGlvbnMub3duZXJVaW4gPT09ICdmdW5jdGlvbicgPyBvcHRpb25zLm93bmVyVWluKCkgOiBvcHRpb25zLm93bmVyVWluXHJcbiAgICByZXR1cm4gdWluID8gYHByaXZhdGU6JHt1aW59YCA6ICcnXHJcbiAgfVxyXG5cclxuICAvKiogXHU1MTg1XHU1QjU4XHU3MEVEXHU4ODY4XHVGRjFBXHU0RThCXHU0RUY2XHU1MTY1XHU1M0UzXHU2QkNGXHU2NzYxXHU2RDg4XHU2MDZGXHU5MEZEXHU4OTgxXHU2N0U1XHVGRjBDXHU2MjQwXHU0RUU1XHU1M0VBXHU2N0U1XHU4RkQ5XHU5MUNDXHUzMDAxXHU0RTBEXHU2N0U1XHU3OEMxXHU3NkQ4XHUzMDAyICovXHJcbiAgY29uc3QgdGFibGUgPSBuZXcgTWFwPHN0cmluZywgQ2hhdFBlcm1zPigpXHJcblxyXG4gIC8qKiByZWFkSnNvbiBcdTc2ODQgZmFsbGJhY2sgXHU3NTI4XHU0RTAwXHU0RTJBXHU1NkZBXHU1QjlBXHU1QkY5XHU4QzYxXHVGRjBDXHU5NzYwXHU1RjE1XHU3NTI4XHU3NkY4XHU3QjQ5XHU1MjI0XHU2NUFEXHUzMDBDXHU2NTg3XHU0RUY2XHU1NzI4XHU0RjQ2XHU4QkZCXHU0RTBEXHU1MUZBXHU2NzY1XHUzMDBEXHUzMDAyICovXHJcbiAgY29uc3QgZmFsbGJhY2s6IEFjY2Vzc0ZpbGUgPSB7IGNoYXRzOiB7fSB9XHJcbiAgY29uc3QgcmF3ID0gcmVhZEpzb248QWNjZXNzRmlsZT4oZmlsZSwgZmFsbGJhY2spXHJcbiAgaWYgKHJhdyA9PT0gZmFsbGJhY2sgJiYgZXhpc3RzU3luYyhmaWxlKSkge1xyXG4gICAgbG9nPy53YXJuKGBhY2Nlc3MuanNvbiBcdThCRkJcdTUzRDZcdTU5MzFcdThEMjVcdUZGMENcdTVERjJcdTYzMDlcdTMwMENcdTUxNjhcdTkwRThcdTY3MkFcdTYzODhcdTY3NDNcdTMwMERcdTU5MDRcdTc0MDZcdUZGMUEke2ZpbGV9YClcclxuICB9XHJcbiAgY29uc3QgY2hhdHMgPSByYXcgJiYgdHlwZW9mIHJhdy5jaGF0cyA9PT0gJ29iamVjdCcgJiYgcmF3LmNoYXRzICE9PSBudWxsID8gcmF3LmNoYXRzIDoge31cclxuICBmb3IgKGNvbnN0IFtjaGF0SWQsIHZhbHVlXSBvZiBPYmplY3QuZW50cmllcyhjaGF0cykpIHRhYmxlLnNldChjaGF0SWQsIG5vcm1hbGl6ZVBlcm1zKHZhbHVlKSlcclxuXHJcbiAgLyoqXHJcbiAgICogXHU1MjI0XHU2NUFEXHU2NjJGXHU0RTBEXHU2NjJGXHU0RTNCXHU0RUJBXHU3OUMxXHU4MDRBXHVGRjA4XHU2MDUyXHU4QkZCXHU1MTk5XHUzMDAxXHU0RTBEXHU1M0VGXHU1MTczXHU3Njg0XHU5MEEzXHU0RTAwXHU2ODNDXHVGRjA5XHUzMDAyXHJcbiAgICogQHBhcmFtIGNoYXRJZCBcdTRGMUFcdThCREQgaWRcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY2MkZcdTRFM0JcdTRFQkFcdTc5QzFcdTgwNEFcdThGRDRcdTU2REUgdHJ1ZVx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIGlzT3duZXIoY2hhdElkOiBzdHJpbmcpOiBib29sZWFuIHtcclxuICAgIGNvbnN0IG93bmVySWQgPSBjdXJyZW50T3duZXJJZCgpXHJcbiAgICByZXR1cm4gb3duZXJJZCAhPT0gJycgJiYgY2hhdElkID09PSBvd25lcklkXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTUzRDZcdTRFMDBcdTY4M0NcdTY3NDNcdTk2NTBcdUZGMENcdTZDQTFcdTY3MDlcdTVDMzFcdTYzMDlcdTdBN0FcdTY3NDNcdTk2NTBcdTVFRkFcdTRFMDBcdTY4M0NcdUZGMDhcdThDMDNcdTc1MjhcdTY1QjlcdTk2OEZcdTU0MEVcdTY1MzlcdTVCNTdcdTZCQjVcdUZGMDlcdTMwMDJcclxuICAgKiBAcGFyYW0gY2hhdElkIFx1NEYxQVx1OEJERCBpZFx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NzBFRFx1ODg2OFx1OTFDQ1x1NzY4NFx1Njc0M1x1OTY1MFx1NUJGOVx1OEM2MVx1RkYwOFx1NTNFRlx1NzZGNFx1NjNBNVx1NjUzOVx1RkYwOVx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIGVuc3VyZShjaGF0SWQ6IHN0cmluZyk6IENoYXRQZXJtcyB7XHJcbiAgICBjb25zdCBleGlzdGluZyA9IHRhYmxlLmdldChjaGF0SWQpXHJcbiAgICBpZiAoZXhpc3RpbmcgIT09IHVuZGVmaW5lZCkgcmV0dXJuIGV4aXN0aW5nXHJcbiAgICBjb25zdCBmcmVzaCA9IGVtcHR5UGVybXMoKVxyXG4gICAgdGFibGUuc2V0KGNoYXRJZCwgZnJlc2gpXHJcbiAgICByZXR1cm4gZnJlc2hcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NjI4QVx1NzBFRFx1ODg2OFx1NjU3NFx1NEY1M1x1NTE5OVx1NjIxMCBhY2Nlc3MuanNvblx1RkYwOFx1NTM5Rlx1NUI1MFx1NTE5OVx1RkYxQVx1NTE0OFx1NEUzNFx1NjVGNlx1NjU4N1x1NEVGNlx1NTE4RFx1NjUzOVx1NTQwRFx1RkYwOVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIHBlcnNpc3QoKTogdm9pZCB7XHJcbiAgICBjb25zdCBvdXQ6IFJlY29yZDxzdHJpbmcsIENoYXRQZXJtcz4gPSB7fVxyXG4gICAgZm9yIChjb25zdCBbY2hhdElkLCBwZXJtc10gb2YgdGFibGUpIG91dFtjaGF0SWRdID0gcGVybXNcclxuICAgIHdyaXRlSnNvbihmaWxlLCB7IGNoYXRzOiBvdXQgfSlcclxuICB9XHJcblxyXG4gIHJldHVybiB7XHJcbiAgICBjYW5SZWFkKGNoYXRJZDogc3RyaW5nKTogYm9vbGVhbiB7XHJcbiAgICAgIGlmIChpc093bmVyKGNoYXRJZCkpIHJldHVybiB0cnVlXHJcbiAgICAgIHJldHVybiB0YWJsZS5nZXQoY2hhdElkKT8ucmVhZCA9PT0gdHJ1ZVxyXG4gICAgfSxcclxuXHJcbiAgICBjYW5Xcml0ZShjaGF0SWQ6IHN0cmluZyk6IGJvb2xlYW4ge1xyXG4gICAgICBpZiAoaXNPd25lcihjaGF0SWQpKSByZXR1cm4gdHJ1ZVxyXG4gICAgICByZXR1cm4gdGFibGUuZ2V0KGNoYXRJZCk/LndyaXRlID09PSB0cnVlXHJcbiAgICB9LFxyXG5cclxuICAgIGdyYW50UmVhZChjaGF0SWQ6IHN0cmluZyk6IHsgY2hhbmdlZDogYm9vbGVhbiB9IHtcclxuICAgICAgaWYgKGlzT3duZXIoY2hhdElkKSB8fCB0YWJsZS5nZXQoY2hhdElkKT8ucmVhZCA9PT0gdHJ1ZSkgcmV0dXJuIHsgY2hhbmdlZDogZmFsc2UgfVxyXG4gICAgICBjb25zdCBwZXJtcyA9IGVuc3VyZShjaGF0SWQpXHJcbiAgICAgIHBlcm1zLnJlYWQgPSB0cnVlXHJcbiAgICAgIHBlcm1zLnJlYWRHcmFudGVkQXQgPSBub3coKVxyXG4gICAgICBwZXJtcy5yZXZva2VkUmVhZEF0ID0gbnVsbFxyXG4gICAgICBwZXJzaXN0KClcclxuICAgICAgcmV0dXJuIHsgY2hhbmdlZDogdHJ1ZSB9XHJcbiAgICB9LFxyXG5cclxuICAgIHJldm9rZVJlYWQoY2hhdElkOiBzdHJpbmcpOiB7IGNoYW5nZWQ6IGJvb2xlYW4gfSB7XHJcbiAgICAgIGNvbnN0IHBlcm1zID0gdGFibGUuZ2V0KGNoYXRJZClcclxuICAgICAgaWYgKGlzT3duZXIoY2hhdElkKSB8fCBwZXJtcz8ucmVhZCAhPT0gdHJ1ZSkgcmV0dXJuIHsgY2hhbmdlZDogZmFsc2UgfVxyXG4gICAgICBwZXJtcy5yZWFkID0gZmFsc2VcclxuICAgICAgcGVybXMucmV2b2tlZFJlYWRBdCA9IG5vdygpXHJcbiAgICAgIHBlcnNpc3QoKVxyXG4gICAgICByZXR1cm4geyBjaGFuZ2VkOiB0cnVlIH1cclxuICAgIH0sXHJcblxyXG4gICAgZ3JhbnRXcml0ZShjaGF0SWQ6IHN0cmluZyk6IHsgY2hhbmdlZDogYm9vbGVhbiB9IHtcclxuICAgICAgaWYgKGlzT3duZXIoY2hhdElkKSB8fCB0YWJsZS5nZXQoY2hhdElkKT8ud3JpdGUgPT09IHRydWUpIHJldHVybiB7IGNoYW5nZWQ6IGZhbHNlIH1cclxuICAgICAgY29uc3QgcGVybXMgPSBlbnN1cmUoY2hhdElkKVxyXG4gICAgICBwZXJtcy53cml0ZSA9IHRydWVcclxuICAgICAgcGVybXMud3JpdGVHcmFudGVkQXQgPSBub3coKVxyXG4gICAgICBwZXJtcy5yZXZva2VkV3JpdGVBdCA9IG51bGxcclxuICAgICAgcGVyc2lzdCgpXHJcbiAgICAgIHJldHVybiB7IGNoYW5nZWQ6IHRydWUgfVxyXG4gICAgfSxcclxuXHJcbiAgICByZXZva2VXcml0ZShjaGF0SWQ6IHN0cmluZyk6IHsgY2hhbmdlZDogYm9vbGVhbiB9IHtcclxuICAgICAgY29uc3QgcGVybXMgPSB0YWJsZS5nZXQoY2hhdElkKVxyXG4gICAgICBpZiAoaXNPd25lcihjaGF0SWQpIHx8IHBlcm1zPy53cml0ZSAhPT0gdHJ1ZSkgcmV0dXJuIHsgY2hhbmdlZDogZmFsc2UgfVxyXG4gICAgICBwZXJtcy53cml0ZSA9IGZhbHNlXHJcbiAgICAgIHBlcm1zLnJldm9rZWRXcml0ZUF0ID0gbm93KClcclxuICAgICAgcGVyc2lzdCgpXHJcbiAgICAgIHJldHVybiB7IGNoYW5nZWQ6IHRydWUgfVxyXG4gICAgfSxcclxuXHJcbiAgICBsaXN0KCk6IEFycmF5PHsgY2hhdElkOiBzdHJpbmcgfSAmIENoYXRQZXJtcz4ge1xyXG4gICAgICBjb25zdCBvd25lcklkID0gY3VycmVudE93bmVySWQoKVxyXG4gICAgICByZXR1cm4gWy4uLnRhYmxlLmVudHJpZXMoKV1cclxuICAgICAgICAuZmlsdGVyKChbY2hhdElkXSkgPT4gY2hhdElkICE9PSBvd25lcklkKVxyXG4gICAgICAgIC5tYXAoKFtjaGF0SWQsIHBlcm1zXSkgPT4gKHsgY2hhdElkLCAuLi5wZXJtcyB9KSlcclxuICAgICAgICAuc29ydCgoYSwgYikgPT4gKGEuY2hhdElkIDwgYi5jaGF0SWQgPyAtMSA6IGEuY2hhdElkID4gYi5jaGF0SWQgPyAxIDogMCkpXHJcbiAgICB9LFxyXG5cclxuICAgIG93bmVyQ2hhdElkKCk6IHN0cmluZyB7XHJcbiAgICAgIHJldHVybiBjdXJyZW50T3duZXJJZCgpXHJcbiAgICB9LFxyXG4gIH1cclxufVxyXG4iLCAiLy8gTHVtYSBcdTAwQjcgXHU2NTRGXHU2MTFGXHU1MkE4XHU0RjVDXHU3NTU5XHU3NUQ1XHVGRjA4XHU2NzJDXHU1QzQyXHU0RTBEXHU0RjlEXHU4RDU2IERTSCAvIE9uZUJvdFx1RkYwOVxyXG4vL1xyXG4vLyBcdTUzRUFcdThCQjBcdTMwMENcdTUyMjBcdTRFODZcdTRFQzBcdTRFNDhcdTRFMUNcdTg5N0ZcdTMwMERcdThGRDlcdTdDN0JcdTRFMERcdTUzRUZcdTYwNjJcdTU5MERcdTc2ODRcdTUyQThcdTRGNUNcdUZGMENcdTg0M0RcdTU3MjggPGRhdGFEaXI+L2F1ZGl0Lmpzb25sXHVGRjFBXHJcbi8vICAgLSBcdTRFMDBcdTZCMjFcdTUyQThcdTRGNUNcdTRFMDBcdTg4NEMgSlNPTlx1RkYwQ2FwcGVuZC1vbmx5XHVGRjBDXHU0RTBEXHU1MDVBXHU4RjZFXHU4RjZDXHVGRjFCXHJcbi8vICAgLSBcdTUxOTlcdTUxNjVcdTUyNERcdTdFREZcdTRFMDBcdThGQzcgcmVkYWN0XHVGRjBDXHU5MDdGXHU1MTREXHU1MkE4XHU0RjVDXHU2M0NGXHU4RkYwXHU5MUNDXHU2REY3XHU4RkRCIHRva2VuIC8gXHU1QkM2XHU3ODAxXHVGRjFCXHJcbi8vICAgLSBcdTUyNERcdTdBRUZcdTRFOENcdTZCMjFcdTc4NkVcdThCQTRcdTUzRUFcdTY2MkZcdTRGNTNcdTlBOENcdUZGMENcdTU0MEVcdTdBRUZcdTc1NTlcdTc1RDVcdTY2MkZcdTVFOTVcdTdFQkZcdUZGMUFcdTc2RjRcdTYzQTVcdThDMDMgQVBJIFx1NEU1Rlx1NEYxQVx1NzU1OVx1NEUwMFx1Njc2MVx1MzAwMlxyXG5cclxuaW1wb3J0IHsgYXBwZW5kRmlsZVN5bmMsIG1rZGlyU3luYywgcmVhZEZpbGVTeW5jIH0gZnJvbSAnbm9kZTpmcydcclxuaW1wb3J0IHsgam9pbiB9IGZyb20gJ25vZGU6cGF0aCdcclxuXHJcbmltcG9ydCB0eXBlIHsgTG9nU2luayB9IGZyb20gJy4uL2NvcmUvbG9nZ2VyLmpzJ1xyXG5pbXBvcnQgeyByZWRhY3QgfSBmcm9tICcuLi9jb3JlL3JlZGFjdC5qcydcclxuXHJcbi8qKiBcdTc1NTlcdTc1RDVcdTc2ODRcdTUyQThcdTRGNUNcdTdDN0JcdTU3OEJcdUZGMDhcdTVDMDZcdTY3NjVcdTY3MDlcdTY1QjBcdTc2ODRcdTRFMERcdTUzRUZcdTYwNjJcdTU5MERcdTUyQThcdTRGNUNcdTVDMzFcdTVGODBcdThGRDlcdTkxQ0NcdTUyQTBcdUZGMDlcdTMwMDIgKi9cclxuZXhwb3J0IHR5cGUgQXVkaXRBY3Rpb24gPSAnZmVlZC5yZW1vdmUnXHJcblxyXG4vKiogXHU0RTAwXHU2NzYxXHU3NTU5XHU3NUQ1XHU4QkIwXHU1RjU1XHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgQXVkaXRFbnRyeSB7XHJcbiAgLyoqIFx1NTJBOFx1NEY1Q1x1NTNEMVx1NzUxRlx1NzY4NFx1NjVGNlx1NTIzQlx1RkYwOG1zXHVGRjA5XHUzMDAyICovXHJcbiAgYXQ6IG51bWJlclxyXG4gIC8qKiBcdTUyQThcdTRGNUNcdTdDN0JcdTU3OEJcdTMwMDIgKi9cclxuICBhY3Rpb246IEF1ZGl0QWN0aW9uXHJcbiAgLyoqIFx1NkQ4OVx1NTNDQVx1NzY4NFx1NEYxQVx1OEJERCBpZFx1MzAwMiAqL1xyXG4gIGNoYXRJZDogc3RyaW5nXHJcbiAgLyoqIFx1NjcyQ1x1NkIyMVx1NTIyMFx1NjM4OVx1NzY4NFx1NkQ4OFx1NjA2Rlx1Njc2MVx1NjU3MFx1MzAwMiAqL1xyXG4gIHJlbW92ZWQ6IG51bWJlclxyXG4gIC8qKiBcdTZFMzhcdTY4MDdcdTY2MkZcdTU0MjZcdTRFMDBcdTVFNzZcdTUyMjBcdTk2NjRcdTMwMDIgKi9cclxuICBjdXJzb3JzPzogYm9vbGVhblxyXG4gIC8qKiBcdTRFMDBcdTVFNzZcdTUyMjBcdTk2NjRcdTc2ODRcdTdGM0FcdTUzRTNcdTY3NjFcdTY1NzBcdTMwMDIgKi9cclxuICBnYXBzPzogbnVtYmVyXHJcbiAgLyoqIFx1ODlFNlx1NTNEMVx1Njc2NVx1NkU5MFx1RkYxQWFwaSA9IFx1OTc2Mlx1Njc3Rlx1NjNBNVx1NTNFM1x1NzZGNFx1NjNBNVx1OEMwM1x1NzUyOFx1MzAwMiAqL1xyXG4gIHZpYT86IHN0cmluZ1xyXG59XHJcblxyXG4vKiogXHU3NTU5XHU3NUQ1XHU1MUZBXHU1M0UzXHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgQXVkaXRTdG9yZSB7XHJcbiAgLyoqIFx1OEZGRFx1NTJBMFx1NEUwMFx1Njc2MVx1NzU1OVx1NzVENVx1NUU3Nlx1ODQzRFx1NzZEOFx1RkYwOFx1NTkzMVx1OEQyNVx1NTNFQVx1NTQ0QVx1OEI2Nlx1RkYwQ1x1NEUwRFx1NUY3MVx1NTRDRFx1NEUzQlx1NkQ0MVx1N0EwQlx1RkYwOVx1MzAwMiAqL1xyXG4gIHJlY29yZChlbnRyeTogT21pdDxBdWRpdEVudHJ5LCAnYXQnPik6IHZvaWRcclxuICAvKiogXHU4QkZCXHU2NzAwXHU4RkQxIGxpbWl0IFx1Njc2MVx1RkYwOFx1NjVCMFx1NzY4NFx1NTcyOFx1NTQwRVx1RkYwOVx1RkYwQ1x1NEY5Qlx1NkQ0Qlx1OEJENVx1NEUwRVx1NjM5Mlx1OTY5Q1x1MzAwMiAqL1xyXG4gIGxpc3QobGltaXQ/OiBudW1iZXIpOiBBdWRpdEVudHJ5W11cclxufVxyXG5cclxuLyoqIFx1NjI1M1x1NUYwMFx1NzU1OVx1NzVENVx1NUI1OFx1NTBBOFx1OTcwMFx1ODk4MVx1NzY4NFx1NEY5RFx1OEQ1Nlx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIEF1ZGl0T3B0aW9ucyB7XHJcbiAgLyoqIFx1NjNEMlx1NEVGNlx1NjU3MFx1NjM2RVx1NjgzOVx1NzZFRVx1NUY1NVx1RkYxQlx1NjU4N1x1NEVGNlx1ODQzRFx1NTcyOCA8ZGF0YURpcj4vYXVkaXQuanNvbmxcdTMwMDIgKi9cclxuICBkYXRhRGlyOiBzdHJpbmdcclxuICAvKiogXHU1M0Q2XHU1RjUzXHU1MjREXHU2NUY2XHU1MjNCXHVGRjBDXHU5RUQ4XHU4QkE0IERhdGUubm93XHVGRjFCXHU2RDRCXHU4QkQ1XHU2Q0U4XHU1MTY1XHU1MDQ3XHU2NUY2XHU5NDlGXHUzMDAyICovXHJcbiAgbm93PzogKCkgPT4gbnVtYmVyXHJcbiAgLyoqIFx1NjVFNVx1NUZEN1x1NTFGQVx1NTNFM1x1RkYxQVx1NTE5OVx1NTkzMVx1OEQyNVx1NjVGNlx1NTQ0QVx1OEI2Nlx1MzAwMiAqL1xyXG4gIGxvZz86IExvZ1NpbmtcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NjI1M1x1NUYwMFx1NzU1OVx1NzVENVx1NUI1OFx1NTBBOFx1MzAwMlxyXG4gKiBAcGFyYW0gb3B0aW9ucyBcdTg5QzEgQXVkaXRPcHRpb25zXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NzU1OVx1NzVENVx1NTFGQVx1NTNFM1x1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIGNyZWF0ZUF1ZGl0KG9wdGlvbnM6IEF1ZGl0T3B0aW9ucyk6IEF1ZGl0U3RvcmUge1xyXG4gIGNvbnN0IG5vdyA9IG9wdGlvbnMubm93ID8/IERhdGUubm93XHJcbiAgY29uc3QgbG9nID0gb3B0aW9ucy5sb2dcclxuICBjb25zdCBmaWxlID0gam9pbihvcHRpb25zLmRhdGFEaXIsICdhdWRpdC5qc29ubCcpXHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NjI4QVx1NEUwMFx1Njc2MVx1OEJCMFx1NUY1NVx1NUU4Rlx1NTIxN1x1NTMxNlx1NjIxMFx1NEUwMFx1ODg0Q1x1RkYwOFx1NTE0OFx1ODEzMVx1NjU0Rlx1NTE4RFx1ODQzRFx1NzZEOFx1RkYwOVx1MzAwMlxyXG4gICAqIEBwYXJhbSBlbnRyeSBcdTVCOENcdTY1NzRcdThCQjBcdTVGNTVcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTRFMDBcdTg4NEMgSlNPTlx1RkYwOFx1NEUwRFx1NTQyQlx1NjM2Mlx1ODg0Q1x1RkYwOVx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIHRvTGluZShlbnRyeTogQXVkaXRFbnRyeSk6IHN0cmluZyB7XHJcbiAgICByZXR1cm4gcmVkYWN0KEpTT04uc3RyaW5naWZ5KGVudHJ5KSlcclxuICB9XHJcblxyXG4gIHJldHVybiB7XHJcbiAgICByZWNvcmQoZW50cnk6IE9taXQ8QXVkaXRFbnRyeSwgJ2F0Jz4pOiB2b2lkIHtcclxuICAgICAgdHJ5IHtcclxuICAgICAgICBta2RpclN5bmMob3B0aW9ucy5kYXRhRGlyLCB7IHJlY3Vyc2l2ZTogdHJ1ZSB9KVxyXG4gICAgICAgIGFwcGVuZEZpbGVTeW5jKGZpbGUsIGAke3RvTGluZSh7IC4uLmVudHJ5LCBhdDogbm93KCkgfSl9XFxuYCwgJ3V0ZjgnKVxyXG4gICAgICB9IGNhdGNoIChlcnJvcikge1xyXG4gICAgICAgIGxvZz8ud2FybihgXHU3NTU5XHU3NUQ1XHU1MTk5XHU1MTY1XHU1OTMxXHU4RDI1XHVGRjFBJHtlcnJvciBpbnN0YW5jZW9mIEVycm9yID8gZXJyb3IubWVzc2FnZSA6IFN0cmluZyhlcnJvcil9YClcclxuICAgICAgfVxyXG4gICAgfSxcclxuXHJcbiAgICBsaXN0KGxpbWl0PzogbnVtYmVyKTogQXVkaXRFbnRyeVtdIHtcclxuICAgICAgbGV0IHRleHQgPSAnJ1xyXG4gICAgICB0cnkge1xyXG4gICAgICAgIHRleHQgPSByZWFkRmlsZVN5bmMoZmlsZSwgJ3V0ZjgnKVxyXG4gICAgICB9IGNhdGNoIHtcclxuICAgICAgICByZXR1cm4gW11cclxuICAgICAgfVxyXG4gICAgICBjb25zdCBvdXQ6IEF1ZGl0RW50cnlbXSA9IFtdXHJcbiAgICAgIGZvciAoY29uc3QgbGluZSBvZiB0ZXh0LnNwbGl0KCdcXG4nKSkge1xyXG4gICAgICAgIGlmIChsaW5lLnRyaW0oKSA9PT0gJycpIGNvbnRpbnVlXHJcbiAgICAgICAgdHJ5IHtcclxuICAgICAgICAgIG91dC5wdXNoKEpTT04ucGFyc2UobGluZSkgYXMgQXVkaXRFbnRyeSlcclxuICAgICAgICB9IGNhdGNoIHtcclxuICAgICAgICAgIC8vIFx1NTM0QVx1ODg0Q1x1NTE5OVx1NTE2NVx1NEUwRFx1OTYzQlx1NTg1RVx1OEJGQlx1NTNENlx1RkYwQ1x1OERGM1x1OEZDN1x1NTM3M1x1NTNFRlxyXG4gICAgICAgIH1cclxuICAgICAgfVxyXG4gICAgICByZXR1cm4gbGltaXQgIT09IHVuZGVmaW5lZCAmJiBvdXQubGVuZ3RoID4gbGltaXQgPyBvdXQuc2xpY2UoLWxpbWl0KSA6IG91dFxyXG4gICAgfSxcclxuICB9XHJcbn1cclxuIiwgIi8vIEx1bWEgXHUwMEI3IE9uZUJvdCBcdTUzODZcdTUzRjJcdTZEODhcdTYwNkZcdTUyQThcdTRGNUNcdTRFMEVcdTVGNTJcdTRFMDBcdTUzMTZcclxuLy9cclxuLy8gXHU2NzJDXHU1QzQyXHU1M0VBXHU1MDVBXHU0RTI0XHU0RUY2XHU0RThCXHVGRjFBXHU4QzAzXHU0RTAwXHU2QjIxIGdldF9ncm91cF9tc2dfaGlzdG9yeSAvIGdldF9mcmllbmRfbXNnX2hpc3RvcnlcdUZGMENcdTYyOEFcdTUzOUZcdTU5Q0JcdTZEODhcdTYwNkZcdTVGNTJcdTRFMDBcdTUzMTZcdTYyMTAgRmVlZFJlY29yZFx1MzAwMlxyXG4vLyBcdTRFMERcdTUwNUFcdTkxQ0RcdThCRDVcdTMwMDFcdTRFMERcdTUwNUFcdTk2NTBcdTZENDFcdTMwMDFcdTRFMERcdTUwNUFcdTdCNTZcdTc1NjVcdTIwMTRcdTIwMTRcdTYzOTJcdTk2MUZcdTRFMEVcdTk4ODRcdTdCOTdcdTU3MjggYmFja2ZpbGwudHNcdTMwMDJcclxuLy9cclxuLy8gXHU1QjlFXHU2NUY2XHU0RThCXHU0RUY2XHU0RTBFXHU1NkRFXHU4ODY1XHU1MTcxXHU3NTI4IHRvRmVlZFJlY29yZFx1RkYwQ1x1NEZERFx1OEJDMVx1NEUyNFx1OEZCOVx1NTE5OVx1NTFGQVx1Njc2NVx1NzY4NFx1NUU0Mlx1N0I0OVx1OTUyRVx1NTNFM1x1NUY4NFx1NEUwMFx1ODFGNFx1RkYwOFx1ODlDMVx1MzAwQVFRXHU2RDg4XHU2MDZGXHU2M0E1XHU2NTM2XHU0RTBFXHU1QjU4XHU1MEE4XHU2NzNBXHU1MjM2XHUzMDBCXHUwMEE3My4zXHVGRjA5XHUzMDAyXHJcbi8vIFx1N0ZGQlx1OTg3NVx1NTNDMlx1NjU3MFx1NzUyOCBtZXNzYWdlX3NlcVx1RkYwOFx1OEJCRVx1OEJBMVx1NjU4N1x1Njg2M1x1NjgwN1x1NEU4Nlx1MzAwQ1x1NUZDNVx1OTg3Qlx1NzcxRlx1NjczQVx1OUE4Q1x1OEJDMVx1MzAwRFx1RkYxQlx1N0Y1MVx1NTE3M1x1NEUwRFx1NjUyRlx1NjMwMVx1NjVGNlx1NTNFQVx1ODBGRFx1NTNENlx1NjcwMFx1OEZEMSBOIFx1Njc2MVx1OTc2MCBtaWQgXHU1NDdEXHU0RTJEXHVGRjA5XHUzMDAyXHJcblxyXG5pbXBvcnQgdHlwZSB7IEZlZWRSZWNvcmQgfSBmcm9tICcuL3R5cGVzLmpzJ1xyXG5pbXBvcnQgeyBjYWxsQWN0aW9uLCBlcnJvckRldGFpbCwgZmFpbFRleHQgfSBmcm9tICcuLi9vbmVib3QvYWN0aW9uLmpzJ1xyXG5pbXBvcnQgdHlwZSB7IE9uZUJvdEVuZHBvaW50IH0gZnJvbSAnLi4vb25lYm90L3R5cGVzLmpzJ1xyXG5cclxuLyoqIFx1N0Y1MVx1NTE3M1x1OEZENFx1NTZERVx1NzY4NFx1NEUwMFx1Njc2MVx1NTM4Nlx1NTNGMlx1NkQ4OFx1NjA2Rlx1RkYxQU9uZUJvdCB2MTEgXHU2RDg4XHU2MDZGXHU0RThCXHU0RUY2XHU1M0JCXHU2Mzg5XHU2M0E4XHU5MDAxXHU1OTE2XHU1OEYzXHU1NDBFXHU3Njg0XHU1RjYyXHU3MkI2XHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgSGlzdG9yeU1zZyB7XHJcbiAgLyoqIFFRIFx1NkQ4OFx1NjA2RiBpZFx1RkYwQ1x1NUU0Mlx1N0I0OVx1NEUzQlx1OTUyRVx1OTk5Nlx1OTAwOVx1MzAwMiAqL1xyXG4gIG1lc3NhZ2VfaWQ/OiBudW1iZXIgfCBzdHJpbmdcclxuICAvKiogU25vd0x1bWEgXHU1M0U2XHU3RUQ5XHU3Njg0XHU3NzFGXHU1QjlFXHU2RDg4XHU2MDZGIGlkXHVGRjBDbWVzc2FnZV9pZCBcdTdGM0FcdTU5MzFcdTY1RjZcdTUxNUNcdTVFOTVcdTMwMDIgKi9cclxuICByZWFsX2lkPzogbnVtYmVyIHwgc3RyaW5nXHJcbiAgLyoqIE9uZUJvdCBtZXNzYWdlX3NlcVx1RkYwQ1x1N0ZGQlx1OTg3NVx1OTUxQVx1NzBCOVx1MzAwMiAqL1xyXG4gIG1lc3NhZ2Vfc2VxPzogbnVtYmVyIHwgc3RyaW5nXHJcbiAgLyoqIFx1NzlEMlx1N0VBN1x1NjVGNlx1OTVGNFx1NjIzM1x1RkYwOFx1NEUyQVx1NTIyQlx1NUI5RVx1NzNCMFx1N0VEOVx1NkJFQlx1NzlEMlx1RkYwQ3RvRmVlZFJlY29yZCBcdTRGMUFcdTUyMjRcdTY1QURcdUZGMDlcdTMwMDIgKi9cclxuICB0aW1lPzogbnVtYmVyXHJcbiAgLyoqIGdyb3VwIC8gcHJpdmF0ZVx1RkYwQ1x1NTM4Nlx1NTNGMlx1NjNBNVx1NTNFM1x1OTFDQ1x1NTNFRlx1ODBGRFx1NEUwRFx1N0VEOVx1RkYwQ1x1NjMwOVx1OEJGN1x1NkM0Mlx1NzY4NFx1NEYxQVx1OEJERFx1N0M3Qlx1NTc4Qlx1ODk4Nlx1NzZENlx1MzAwMiAqL1xyXG4gIG1lc3NhZ2VfdHlwZT86IHN0cmluZ1xyXG4gIC8qKiBcdTUzRDFcdTkwMDFcdTgwMDUgUVEgXHU1M0Y3XHVGRjA4c2VuZGVyIFx1OTFDQ1x1NEU1Rlx1NTNFRlx1ODBGRFx1NjcwOVx1RkYwOVx1MzAwMiAqL1xyXG4gIHVzZXJfaWQ/OiBudW1iZXIgfCBzdHJpbmdcclxuICAvKiogXHU3RkE0XHU1M0Y3XHVGRjBDXHU3OUMxXHU4MDRBXHU2Q0ExXHU2NzA5XHUzMDAyICovXHJcbiAgZ3JvdXBfaWQ/OiBudW1iZXIgfCBzdHJpbmdcclxuICAvKiogXHU2RDg4XHU2MDZGXHU2QkI1XHU2NTcwXHU3RUM0XHVGRjBDXHU2MjE2XHU1QjU3XHU3QjI2XHU0RTMyXHU1RjYyXHU1RjBGXHU3Njg0IENRIFx1NzgwMVx1MzAwMiAqL1xyXG4gIG1lc3NhZ2U/OiB1bmtub3duXHJcbiAgLyoqIFx1NTM5Rlx1NTlDQiBDUSBcdTc4MDFcdTY1ODdcdTY3MkNcdUZGMENtZXNzYWdlIFx1N0YzQVx1NTkzMVx1NjVGNlx1NTE1Q1x1NUU5NVx1MzAwMiAqL1xyXG4gIHJhd19tZXNzYWdlPzogc3RyaW5nXHJcbiAgLyoqIFx1NTNEMVx1OTAwMVx1ODAwNVx1NEZFMVx1NjA2Rlx1MzAwMiAqL1xyXG4gIHNlbmRlcj86IHtcclxuICAgIHVzZXJfaWQ/OiBudW1iZXIgfCBzdHJpbmdcclxuICAgIG5pY2tuYW1lPzogc3RyaW5nXHJcbiAgICBjYXJkPzogc3RyaW5nXHJcbiAgICByb2xlPzogc3RyaW5nXHJcbiAgfVxyXG59XHJcblxyXG4vKiogXHU2MkM5XHU1Mzg2XHU1M0YyXHU2NUY2XHU3Njg0XHU1M0VGXHU5MDA5XHU1M0MyXHU2NTcwXHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgSGlzdG9yeU9wdGlvbnMge1xyXG4gIC8qKiBcdTdGRkJcdTk4NzVcdTk1MUFcdTcwQjlcdUZGMUFcdTRFQ0VcdThGRDlcdTRFMkEgc2VxIFx1NUY4MFx1NTZERVx1NTNENlx1RkYxQlx1NEUwRFx1NEYyMCA9IFx1NTNENlx1NjcwMFx1OEZEMVx1NEUwMFx1OTg3NVx1MzAwMiAqL1xyXG4gIHNlcT86IG51bWJlclxyXG4gIC8qKiBcdTUzNTVcdTk4NzVcdTY3NjFcdTY1NzBcdUZGMENcdTlFRDhcdThCQTQgNTBcdTMwMDIgKi9cclxuICBjb3VudD86IG51bWJlclxyXG4gIC8qKiBcdThEODVcdTY1RjZcdUZGMDhcdTZCRUJcdTc5RDJcdUZGMDlcdUZGMENcdTlFRDhcdThCQTQgOCBcdTc5RDJcdTMwMDIgKi9cclxuICB0aW1lb3V0TXM/OiBudW1iZXJcclxufVxyXG5cclxuLyoqIFx1NUY1Mlx1NEUwMFx1NTMxNlx1NEUwMFx1Njc2MVx1NkQ4OFx1NjA2Rlx1NjVGNlx1NzUyOFx1NTIzMFx1NzY4NFx1NTkxNlx1OTBFOFx1NEZFMVx1NjA2Rlx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIE5vcm1hbGl6ZU9wdGlvbnMge1xyXG4gIC8qKiBcdTY3M0FcdTU2NjhcdTRFQkEgUVEgXHU1M0Y3XHVGRjFBXHU3NTI4XHU2NzY1XHU1MjI0XHU1QjlBIGF0Qm90XHVGRjBDXHU0RTVGXHU3NTI4XHU2NzY1XHU1M0JCXHU2Mzg5XHU1QkY5XHU2NzNBXHU1NjY4XHU0RUJBXHU4MUVBXHU1REYxXHU3Njg0IEAgXHU2NTg3XHU2NzJDXHUzMDAyICovXHJcbiAgc2VsZlVpbj86IHN0cmluZ1xyXG59XHJcblxyXG4vKipcclxuICogXHU2MjhBXHU2NzJBXHU3N0U1XHU1MDNDXHU2NTM2XHU3QTg0XHU2MjEwXHU2NzA5XHU5NjUwXHU2NTcwXHU1QjU3XHVGRjBDXHU5NzVFXHU2NTcwXHU1QjU3XHU4RkQ0XHU1NkRFIG51bGxcdTMwMDJcclxuICogQHBhcmFtIHZhbHVlIFx1NTM5Rlx1NTlDQlx1NTAzQ1x1RkYwOFx1NTNFRlx1ODBGRFx1NjYyRlx1NjU3MFx1NUI1N1x1NUI1N1x1N0IyNlx1NEUzMlx1RkYwOVx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTY1NzBcdTVCNTdcdTYyMTYgbnVsbFx1MzAwMlxyXG4gKi9cclxuZnVuY3Rpb24gbnVtYmVyT3JOdWxsKHZhbHVlOiB1bmtub3duKTogbnVtYmVyIHwgbnVsbCB7XHJcbiAgY29uc3QgcGFyc2VkID1cclxuICAgIHR5cGVvZiB2YWx1ZSA9PT0gJ251bWJlcicgPyB2YWx1ZSA6IHR5cGVvZiB2YWx1ZSA9PT0gJ3N0cmluZycgJiYgdmFsdWUudHJpbSgpICE9PSAnJyA/IE51bWJlcih2YWx1ZSkgOiBOdW1iZXIuTmFOXHJcbiAgcmV0dXJuIE51bWJlci5pc0Zpbml0ZShwYXJzZWQpID8gcGFyc2VkIDogbnVsbFxyXG59XHJcblxyXG4vKipcclxuICogXHU2MjhBXHU3OUQyXHU3RUE3IC8gXHU2QkVCXHU3OUQyXHU3RUE3XHU2NUY2XHU5NUY0XHU2MjMzXHU3RURGXHU0RTAwXHU2MjEwXHU2QkVCXHU3OUQyXHVGRjFCXHU3RjNBXHU2NUY2XHU5NUY0XHU4RkQ0XHU1NkRFIDBcdUZGMDhcdThDMDNcdTc1MjhcdTY1QjlcdTYzMDlcdTMwMENcdTY3MkFcdTc3RTVcdTY1RjZcdTk1RjRcdTMwMERcdTU5MDRcdTc0MDZcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIHRpbWUgXHU3RjUxXHU1MTczXHU3RUQ5XHU3Njg0IHRpbWUgXHU1QjU3XHU2QkI1XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NkJFQlx1NzlEMlx1NjVGNlx1OTVGNFx1NjIzM1x1MzAwMlxyXG4gKi9cclxuZnVuY3Rpb24gdG9NaWxsaXModGltZTogdW5rbm93bik6IG51bWJlciB7XHJcbiAgY29uc3QgdmFsdWUgPSBudW1iZXJPck51bGwodGltZSlcclxuICBpZiAodmFsdWUgPT09IG51bGwgfHwgdmFsdWUgPD0gMCkgcmV0dXJuIDBcclxuICByZXR1cm4gTWF0aC5yb3VuZCh2YWx1ZSA+IDFlMTIgPyB2YWx1ZSA6IHZhbHVlICogMTAwMClcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NjI4QVx1NkQ4OFx1NjA2Rlx1NkJCNVx1NUY1Mlx1NEUwMFx1NTMxNlx1NjIxMFx1N0VBRlx1NjU4N1x1NUI1N1x1MzAwMVx1NkJCNVx1N0M3Qlx1NTc4Qlx1MzAwMUBcdTY3M0FcdTU2NjhcdTRFQkFcdTMwMDFcdTU2REVcdTU5MERcdTc2RUVcdTY4MDdcdTMwMDJcclxuICogXHU1QjU3XHU3QjI2XHU0RTMyXHU1RjYyXHU1RjBGXHU3Njg0IENRIFx1NzgwMVx1NTNFQVx1NTNENlx1NTNCQlx1NjM4OSBDUSBcdTY4MDdcdThCQjBcdTU0MEVcdTc2ODRcdTdFQUZcdTY1ODdcdTVCNTdcdUZGMDhcdTRFMEVcdTUzQzJcdTgwMDNcdTk4NzlcdTc2RUUgaW5ib3VuZC5qcyBcdTU0MENcdTUzRTNcdTVGODRcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIHJhdyBcdTZEODhcdTYwNkZcdTZCQjVcdTY1NzBcdTdFQzRcdTYyMTZcdTUzOUZcdTU5Q0JcdTVCNTdcdTdCMjZcdTRFMzJcdTMwMDJcclxuICogQHBhcmFtIHNlbGZVaW4gXHU2NzNBXHU1NjY4XHU0RUJBIFFRIFx1NTNGN1x1RkYwOFx1N0E3QVx1NEUzMlx1ODg2OFx1NzkzQVx1NEUwRFx1NzdFNVx1OTA1M1x1RkYwQ1x1NkI2NFx1NjVGNlx1NEVGQlx1NEY1NSBAIFx1OTBGRFx1NjMwOVx1MzAwQ0BcdTY3RDBcdTRFQkFcdTMwMERcdThCQjBcdTVGNTVcdUZGMDlcdTMwMDJcclxuICogQHJldHVybnMgXHU1RjUyXHU0RTAwXHU1MzE2XHU3RUQzXHU2NzlDXHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiBub3JtYWxpemVNZXNzYWdlKFxyXG4gIHJhdzogdW5rbm93bixcclxuICBzZWxmVWluOiBzdHJpbmcsXHJcbik6IHsgdGV4dDogc3RyaW5nOyBzZWdzOiBzdHJpbmdbXTsgYXRCb3Q6IGJvb2xlYW47IHJlcGx5VG86IHN0cmluZyB8IG51bGwgfSB7XHJcbiAgY29uc3Qgc2Vnczogc3RyaW5nW10gPSBbXVxyXG4gIGNvbnN0IHRleHRzOiBzdHJpbmdbXSA9IFtdXHJcbiAgbGV0IGF0Qm90ID0gZmFsc2VcclxuICBsZXQgcmVwbHlUbzogc3RyaW5nIHwgbnVsbCA9IG51bGxcclxuXHJcbiAgY29uc3Qgc2VnbWVudHM6IHVua25vd25bXSA9IEFycmF5LmlzQXJyYXkocmF3KVxyXG4gICAgPyByYXdcclxuICAgIDogdHlwZW9mIHJhdyA9PT0gJ3N0cmluZydcclxuICAgICAgPyBbeyB0eXBlOiAndGV4dCcsIGRhdGE6IHsgdGV4dDogcmF3LnJlcGxhY2UoL1xcW0NROlteXFxdXSpcXF0vZywgJycpIH0gfV1cclxuICAgICAgOiBbXVxyXG5cclxuICBmb3IgKGNvbnN0IGl0ZW0gb2Ygc2VnbWVudHMpIHtcclxuICAgIGlmICghaXRlbSB8fCB0eXBlb2YgaXRlbSAhPT0gJ29iamVjdCcpIGNvbnRpbnVlXHJcbiAgICBjb25zdCBzZWcgPSBpdGVtIGFzIHsgdHlwZT86IHVua25vd247IGRhdGE/OiB1bmtub3duIH1cclxuICAgIGNvbnN0IHR5cGUgPSB0eXBlb2Ygc2VnLnR5cGUgPT09ICdzdHJpbmcnID8gc2VnLnR5cGUgOiAnJ1xyXG4gICAgY29uc3QgZGF0YSA9IChzZWcuZGF0YSAmJiB0eXBlb2Ygc2VnLmRhdGEgPT09ICdvYmplY3QnID8gc2VnLmRhdGEgOiB7fSkgYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj5cclxuICAgIGlmICh0eXBlKSBzZWdzLnB1c2godHlwZSlcclxuICAgIHN3aXRjaCAodHlwZSkge1xyXG4gICAgICBjYXNlICd0ZXh0JzpcclxuICAgICAgICB0ZXh0cy5wdXNoKFN0cmluZyhkYXRhLnRleHQgPz8gJycpKVxyXG4gICAgICAgIGJyZWFrXHJcbiAgICAgIGNhc2UgJ2F0Jzoge1xyXG4gICAgICAgIGNvbnN0IHFxID0gU3RyaW5nKGRhdGEucXEgPz8gJycpXHJcbiAgICAgICAgaWYgKHNlbGZVaW4gIT09ICcnICYmIHFxID09PSBzZWxmVWluKSBhdEJvdCA9IHRydWVcclxuICAgICAgICBlbHNlIHRleHRzLnB1c2goYEAke1N0cmluZyhkYXRhLm5hbWUgPz8gcXEpfSBgKVxyXG4gICAgICAgIGJyZWFrXHJcbiAgICAgIH1cclxuICAgICAgY2FzZSAncmVwbHknOlxyXG4gICAgICAgIHJlcGx5VG8gPSBTdHJpbmcoZGF0YS5pZCA/PyAnJykgfHwgbnVsbFxyXG4gICAgICAgIGJyZWFrXHJcbiAgICAgIGNhc2UgJ2ZhY2UnOlxyXG4gICAgICAgIHRleHRzLnB1c2goJ1tcdTg4NjhcdTYwQzVdJylcclxuICAgICAgICBicmVha1xyXG4gICAgICBjYXNlICdtZmFjZSc6XHJcbiAgICAgICAgdGV4dHMucHVzaCgnW1x1ODg2OFx1NjBDNVx1NTMwNV0nKVxyXG4gICAgICAgIGJyZWFrXHJcbiAgICAgIGNhc2UgJ2ltYWdlJzpcclxuICAgICAgICB0ZXh0cy5wdXNoKCdbXHU1NkZFXHU3MjQ3XScpXHJcbiAgICAgICAgYnJlYWtcclxuICAgICAgY2FzZSAncmVjb3JkJzpcclxuICAgICAgICB0ZXh0cy5wdXNoKCdbXHU4QkVEXHU5N0YzXScpXHJcbiAgICAgICAgYnJlYWtcclxuICAgICAgY2FzZSAndmlkZW8nOlxyXG4gICAgICAgIHRleHRzLnB1c2goJ1tcdTg5QzZcdTk4OTFdJylcclxuICAgICAgICBicmVha1xyXG4gICAgICBjYXNlICdmaWxlJzpcclxuICAgICAgICB0ZXh0cy5wdXNoKGBbXHU2NTg3XHU0RUY2ICR7U3RyaW5nKGRhdGEubmFtZSA/PyBkYXRhLmZpbGUgPz8gJycpfV1gKVxyXG4gICAgICAgIGJyZWFrXHJcbiAgICAgIGNhc2UgJ2pzb24nOlxyXG4gICAgICBjYXNlICd4bWwnOlxyXG4gICAgICAgIHRleHRzLnB1c2goJ1tcdTUzNjFcdTcyNDdcdTZEODhcdTYwNkZdJylcclxuICAgICAgICBicmVha1xyXG4gICAgICBjYXNlICdwb2tlJzpcclxuICAgICAgICB0ZXh0cy5wdXNoKCdbXHU2MjMzXHU0RTAwXHU2MjMzXScpXHJcbiAgICAgICAgYnJlYWtcclxuICAgICAgY2FzZSAnZm9yd2FyZCc6XHJcbiAgICAgICAgdGV4dHMucHVzaCgnW1x1NTQwOFx1NUU3Nlx1OEY2Q1x1NTNEMV0nKVxyXG4gICAgICAgIGJyZWFrXHJcbiAgICAgIGRlZmF1bHQ6XHJcbiAgICAgICAgYnJlYWtcclxuICAgIH1cclxuICB9XHJcblxyXG4gIC8vIEAgXHU2QkI1XHU4MUVBXHU1RTI2XHU1QzNFXHU5NjhGXHU3QTdBXHU2ODNDXHVGRjBDXHU3MjQ3XHU2QkI1XHU5OTk2XHU1QzNFXHU1M0M4XHU1RTM4XHU2NzA5XHU3QTdBXHU2ODNDXHVGRjFBXHU1NDA4XHU1RTc2XHU1NDBFXHU2MjhBXHU4RkRFXHU3RUVEXHU3QTdBXHU2ODNDXHU2NTM2XHU2MjEwXHU0RTAwXHU0RTJBXHVGRjBDXHU5MDdGXHU1MTREXHUzMDBDQFx1Njc0RVx1NTZEQiAgXHU0RTAwXHU4RDc3XHUzMDBEXHJcbiAgY29uc3QgdGV4dCA9IHRleHRzXHJcbiAgICAuam9pbignJylcclxuICAgIC5yZXBsYWNlKC9bIFxcdF17Mix9L2csICcgJylcclxuICAgIC5yZXBsYWNlKC9cXHMrXFxuL2csICdcXG4nKVxyXG4gICAgLnRyaW0oKVxyXG4gIHJldHVybiB7IHRleHQsIHNlZ3MsIGF0Qm90LCByZXBseVRvIH1cclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NjI4QSBPbmVCb3QgXHU1MzlGXHU1OUNCXHU2RDg4XHU2MDZGXHU1RjUyXHU0RTAwXHU1MzE2XHU2MjEwIGZlZWQgXHU4QkIwXHU1RjU1XHUzMDAyXHJcbiAqIFx1NUI5RVx1NjVGNlx1NEU4Qlx1NEVGNlx1NEUwRVx1NTM4Nlx1NTNGMlx1NTZERVx1ODg2NVx1OTBGRFx1OEQ3MFx1OEZEOVx1NEUwMFx1NEVGRFx1RkYwQ1x1NEZERFx1OEJDMVx1NUU0Mlx1N0I0OVx1OTUyRVx1RkYwOG1pZCAvIHNlcSAvIFx1NTE4NVx1NUJCOVx1NTRDOFx1NUUwQ1x1RkYwOVx1NTNFM1x1NUY4NFx1NEUwMFx1ODFGNFx1MzAwMlxyXG4gKiBAcGFyYW0gbXNnIFx1NTM5Rlx1NTlDQlx1NkQ4OFx1NjA2Rlx1MzAwMlxyXG4gKiBAcGFyYW0gY2hhdElkIFx1NEYxQVx1OEJERCBpZFx1RkYwOCdncm91cDoxMjMnIHwgJ3ByaXZhdGU6Nzg5J1x1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gYmYgXHU1NkRFXHU4ODY1XHU1MzlGXHU1NkUwXHVGRjFCXHU1QjlFXHU2NUY2XHU2RDg4XHU2MDZGXHU0RjIwIG51bGxcdTMwMDJcclxuICogQHBhcmFtIG9wdGlvbnMuc2VsZlVpbiBcdTY3M0FcdTU2NjhcdTRFQkEgUVEgXHU1M0Y3XHVGRjBDXHU3NTI4XHU2NzY1XHU1MjI0XHU1QjlBIGF0Qm90XHUzMDAyXHJcbiAqIEByZXR1cm5zIGZlZWQgXHU4QkIwXHU1RjU1XHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gdG9GZWVkUmVjb3JkKFxyXG4gIG1zZzogSGlzdG9yeU1zZyxcclxuICBjaGF0SWQ6IHN0cmluZyxcclxuICBiZjogRmVlZFJlY29yZFsnYmYnXSxcclxuICBvcHRpb25zOiBOb3JtYWxpemVPcHRpb25zID0ge30sXHJcbik6IEZlZWRSZWNvcmQge1xyXG4gIGNvbnN0IHNlbmRlciA9IG1zZy5zZW5kZXIgPz8ge31cclxuICBjb25zdCB1aWQgPSBTdHJpbmcoc2VuZGVyLnVzZXJfaWQgPz8gbXNnLnVzZXJfaWQgPz8gJycpXHJcbiAgY29uc3QgbWVzc2FnZUlkID0gbXNnLm1lc3NhZ2VfaWQgPz8gbXNnLnJlYWxfaWRcclxuICBjb25zdCBub3JtYWxpemVkID0gbm9ybWFsaXplTWVzc2FnZShtc2cubWVzc2FnZSA/PyBtc2cucmF3X21lc3NhZ2UsIG9wdGlvbnMuc2VsZlVpbiA/PyAnJylcclxuXHJcbiAgcmV0dXJuIHtcclxuICAgIHY6IDEsXHJcbiAgICBjaGF0SWQsXHJcbiAgICBraW5kOiBjaGF0SWQuc3RhcnRzV2l0aCgnZ3JvdXA6JykgPyAnZ3JvdXAnIDogJ3ByaXZhdGUnLFxyXG4gICAgbWlkOiBtZXNzYWdlSWQgPT09IHVuZGVmaW5lZCB8fCBtZXNzYWdlSWQgPT09IG51bGwgfHwgbWVzc2FnZUlkID09PSAnJyA/IG51bGwgOiBTdHJpbmcobWVzc2FnZUlkKSxcclxuICAgIHNlcTogbnVtYmVyT3JOdWxsKG1zZy5tZXNzYWdlX3NlcSksXHJcbiAgICBhdDogdG9NaWxsaXMobXNnLnRpbWUpLFxyXG4gICAgdWlkLFxyXG4gICAgbmljazogU3RyaW5nKHNlbmRlci5jYXJkIHx8IHNlbmRlci5uaWNrbmFtZSB8fCB1aWQpLFxyXG4gICAgcm9sZTogU3RyaW5nKHNlbmRlci5yb2xlID8/ICcnKSxcclxuICAgIHRleHQ6IG5vcm1hbGl6ZWQudGV4dCxcclxuICAgIHNlZ3M6IG5vcm1hbGl6ZWQuc2VncyxcclxuICAgIGF0Qm90OiBub3JtYWxpemVkLmF0Qm90LFxyXG4gICAgcmVwbHlUbzogbm9ybWFsaXplZC5yZXBseVRvLFxyXG4gICAgcmVjYWxsZWQ6IGZhbHNlLFxyXG4gICAgc3JjOiBiZiA9PT0gbnVsbCA/ICdsaXZlJyA6ICdiYWNrZmlsbCcsXHJcbiAgICBiZixcclxuICB9XHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTRFQ0VcdTdGNTFcdTUxNzNcdTU0Q0RcdTVFOTRcdTkxQ0NcdTUzRDZcdTUxRkFcdTZEODhcdTYwNkZcdTY1NzBcdTdFQzRcdUZGMDhcdTUxN0NcdTVCQjkgZGF0YS5tZXNzYWdlcyBcdTRFMEVcdTk4NzZcdTVDNDIgbWVzc2FnZXMgXHU0RTI0XHU3OUNEXHU1MzA1XHU2Q0Q1XHVGRjA5XHUzMDAyXHJcbiAqIEBwYXJhbSBqc29uIFx1N0Y1MVx1NTE3M1x1NTRDRFx1NUU5NFx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTZEODhcdTYwNkZcdTY1NzBcdTdFQzRcdUZGMDhcdTk3NUVcdTVCRjlcdThDNjFcdTY3NjFcdTc2RUVcdTc2RjRcdTYzQTVcdTRFMjJcdTVGMDNcdUZGMDlcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIG1lc3NhZ2VzT2YoanNvbjogUmVjb3JkPHN0cmluZywgdW5rbm93bj4pOiBIaXN0b3J5TXNnW10ge1xyXG4gIGNvbnN0IGRhdGEgPSBqc29uLmRhdGEgJiYgdHlwZW9mIGpzb24uZGF0YSA9PT0gJ29iamVjdCcgPyAoanNvbi5kYXRhIGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+KSA6IHt9XHJcbiAgY29uc3QgbGlzdCA9IGRhdGEubWVzc2FnZXMgPz8ganNvbi5tZXNzYWdlc1xyXG4gIHJldHVybiBBcnJheS5pc0FycmF5KGxpc3QpID8gbGlzdC5maWx0ZXIoKGl0ZW0pOiBpdGVtIGlzIEhpc3RvcnlNc2cgPT4gQm9vbGVhbihpdGVtKSAmJiB0eXBlb2YgaXRlbSA9PT0gJ29iamVjdCcpIDogW11cclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NjJDOVx1NEUwMFx1OTg3NVx1NTM4Nlx1NTNGMlx1NkQ4OFx1NjA2Rlx1RkYwOFx1N0ZBNCAvIFx1NzlDMVx1ODA0QVx1NTE3MVx1NzUyOFx1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gZW5kcG9pbnQgXHU3RjUxXHU1MTczXHU1NzMwXHU1NzQwXHUzMDAyXHJcbiAqIEBwYXJhbSBhY3Rpb24gXHU1MkE4XHU0RjVDXHU1NDBEXHUzMDAyXHJcbiAqIEBwYXJhbSBpZEZpZWxkIFx1NEYxQVx1OEJERCBpZCBcdTc2ODRcdTVCNTdcdTZCQjVcdTU0MERcdUZGMDhncm91cF9pZCAvIHVzZXJfaWRcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIGlkIFx1NEYxQVx1OEJERFx1NTNGN1x1MzAwMlxyXG4gKiBAcGFyYW0gb3B0cyBcdTdGRkJcdTk4NzVcdTRFMEVcdThEODVcdTY1RjZcdTUzQzJcdTY1NzBcdTMwMDJcclxuICogQHJldHVybnMgXHU1MzlGXHU1OUNCXHU2RDg4XHU2MDZGXHU2NTcwXHU3RUM0XHVGRjFCXHU1OTMxXHU4RDI1XHU2MjlCXHU5NTE5XHVGRjA4XHU5NTE5XHU4QkVGXHU0RkUxXHU2MDZGXHU1NDJCXHU1MzlGXHU1NkUwXHVGRjA5XHVGRjBDXHU0RTBEXHU5MUNEXHU4QkQ1XHUzMDAyXHJcbiAqL1xyXG5hc3luYyBmdW5jdGlvbiBmZXRjaEhpc3RvcnkoXHJcbiAgZW5kcG9pbnQ6IE9uZUJvdEVuZHBvaW50LFxyXG4gIGFjdGlvbjogc3RyaW5nLFxyXG4gIGlkRmllbGQ6ICdncm91cF9pZCcgfCAndXNlcl9pZCcsXHJcbiAgaWQ6IHN0cmluZyxcclxuICBvcHRzOiBIaXN0b3J5T3B0aW9ucyxcclxuKTogUHJvbWlzZTxIaXN0b3J5TXNnW10+IHtcclxuICBpZiAoIWVuZHBvaW50Lmh0dHBVcmwpIHRocm93IG5ldyBFcnJvcignXHU2Q0ExXHU2NzA5IE9uZUJvdCBIVFRQIFx1NTczMFx1NTc0MFx1RkYxQVx1OEJGN1x1NTE0OFx1NTcyOCBTbm93THVtYSBcdTYzQTdcdTUyMzZcdTUzRjBcdTkxQ0NcdTVGMDBcdTRFMDBcdTRFMkEgSFRUUCBcdTY3MERcdTUyQTEnKVxyXG4gIGNvbnN0IG51bWVyaWMgPSBOdW1iZXIoU3RyaW5nKGlkIHx8ICcnKS50cmltKCkpXHJcbiAgaWYgKCFOdW1iZXIuaXNJbnRlZ2VyKG51bWVyaWMpIHx8IG51bWVyaWMgPD0gMCkgdGhyb3cgbmV3IEVycm9yKGAke2lkRmllbGR9IFx1NEUwRFx1NTQwOFx1NkNENVx1RkYxQSR7aWR9YClcclxuXHJcbiAgY29uc3QgcGF5bG9hZDogUmVjb3JkPHN0cmluZywgdW5rbm93bj4gPSB7IFtpZEZpZWxkXTogbnVtZXJpYywgY291bnQ6IG9wdHMuY291bnQgPz8gNTAgfVxyXG4gIGlmIChvcHRzLnNlcSAhPT0gdW5kZWZpbmVkKSBwYXlsb2FkLm1lc3NhZ2Vfc2VxID0gb3B0cy5zZXFcclxuXHJcbiAgbGV0IGpzb246IFJlY29yZDxzdHJpbmcsIHVua25vd24+XHJcbiAgdHJ5IHtcclxuICAgIGpzb24gPSBhd2FpdCBjYWxsQWN0aW9uKGVuZHBvaW50LCBhY3Rpb24sIHBheWxvYWQsIG9wdHMudGltZW91dE1zID8/IDgwMDApXHJcbiAgfSBjYXRjaCAoZXJyb3IpIHtcclxuICAgIHRocm93IG5ldyBFcnJvcihgJHthY3Rpb259IFx1OEJGN1x1NkM0Mlx1NTkzMVx1OEQyNVx1RkYxQSR7ZXJyb3JEZXRhaWwoZXJyb3IpfWApXHJcbiAgfVxyXG4gIGlmICghKGpzb24uc3RhdHVzID09PSAnb2snIHx8IGpzb24ucmV0Y29kZSA9PT0gMCkpIHRocm93IG5ldyBFcnJvcihgJHthY3Rpb259IFx1NTkzMVx1OEQyNVx1RkYxQSR7ZmFpbFRleHQoanNvbil9YClcclxuICByZXR1cm4gbWVzc2FnZXNPZihqc29uKVxyXG59XHJcblxyXG4vKipcclxuICogXHU2MkM5XHU3RkE0XHU4MDRBXHU1Mzg2XHU1M0YyXHUzMDAyXHJcbiAqIEBwYXJhbSBlbmRwb2ludCBcdTdGNTFcdTUxNzNcdTU3MzBcdTU3NDBcdTMwMDJcclxuICogQHBhcmFtIGdyb3VwSWQgXHU3RkE0XHU1M0Y3XHUzMDAyXHJcbiAqIEBwYXJhbSBvcHRzIFx1N0ZGQlx1OTg3NVx1NEUwRVx1OEQ4NVx1NjVGNlx1NTNDMlx1NjU3MFx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTUzOUZcdTU5Q0JcdTZEODhcdTYwNkZcdTY1NzBcdTdFQzRcdUZGMDhcdTdGNTFcdTUxNzNcdTdFRDlcdTc2ODRcdTk4N0FcdTVFOEZcdUZGMENcdTkwMUFcdTVFMzhcdTYzMDlcdTY1RjZcdTk1RjRcdTUzNDdcdTVFOEZcdUZGMDlcdTMwMDJcclxuICovXHJcbmV4cG9ydCBhc3luYyBmdW5jdGlvbiBmZXRjaEdyb3VwSGlzdG9yeShcclxuICBlbmRwb2ludDogT25lQm90RW5kcG9pbnQsXHJcbiAgZ3JvdXBJZDogc3RyaW5nLFxyXG4gIG9wdHM6IEhpc3RvcnlPcHRpb25zID0ge30sXHJcbik6IFByb21pc2U8SGlzdG9yeU1zZ1tdPiB7XHJcbiAgcmV0dXJuIGZldGNoSGlzdG9yeShlbmRwb2ludCwgJ2dldF9ncm91cF9tc2dfaGlzdG9yeScsICdncm91cF9pZCcsIGdyb3VwSWQsIG9wdHMpXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTYyQzlcdTc5QzFcdTgwNEFcdTUzODZcdTUzRjJcdTMwMDJcclxuICogQHBhcmFtIGVuZHBvaW50IFx1N0Y1MVx1NTE3M1x1NTczMFx1NTc0MFx1MzAwMlxyXG4gKiBAcGFyYW0gdXNlcklkIFx1NUJGOVx1NjVCOSBRUSBcdTUzRjdcdTMwMDJcclxuICogQHBhcmFtIG9wdHMgXHU3RkZCXHU5ODc1XHU0RTBFXHU4RDg1XHU2NUY2XHU1M0MyXHU2NTcwXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NTM5Rlx1NTlDQlx1NkQ4OFx1NjA2Rlx1NjU3MFx1N0VDNFx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGFzeW5jIGZ1bmN0aW9uIGZldGNoRnJpZW5kSGlzdG9yeShcclxuICBlbmRwb2ludDogT25lQm90RW5kcG9pbnQsXHJcbiAgdXNlcklkOiBzdHJpbmcsXHJcbiAgb3B0czogSGlzdG9yeU9wdGlvbnMgPSB7fSxcclxuKTogUHJvbWlzZTxIaXN0b3J5TXNnW10+IHtcclxuICByZXR1cm4gZmV0Y2hIaXN0b3J5KGVuZHBvaW50LCAnZ2V0X2ZyaWVuZF9tc2dfaGlzdG9yeScsICd1c2VyX2lkJywgdXNlcklkLCBvcHRzKVxyXG59XHJcbiIsICIvLyBMdW1hIFx1MDBCNyBcdTU2REVcdTg4NjUgd29ya2VyXHVGRjFBXHU2MjhBXHU3RjUxXHU1MTczXHU1Mzg2XHU1M0YyXHU4ODY1XHU4RkRCIGZlZWRcdUZGMENcdTVFNzZcdTYyOEFcdTMwMENcdTg4NjVcdTUyMzBcdTU0RUFcdTMwMERcdTMwMENcdTg4NjVcdTRFMERcdTUyMzBcdTU0RUFcdTMwMERcdThCQjBcdTRFMEJcdTY3NjVcclxuLy9cclxuLy8gXHU4QkJFXHU4QkExXHU4OUMxXHUzMDBBUVEgXHU2RDg4XHU2MDZGXHU2M0E1XHU2NTM2XHU0RTBFXHU1QjU4XHU1MEE4XHU2NzNBXHU1MjM2XHUzMDBCXHUwMEE3XHU1NkRCIC8gXHUwMEE3XHU0RTk0XHVGRjFBXHJcbi8vICAgLSBcdTUxNjhcdTVDNDBcdTUzNTUgd29ya2VyXHVGRjBDRklGTyBcdTRFMzJcdTg4NENcdUZGMENcdTRFMDBcdTRFMkFcdTRGMUFcdThCRERcdTYyQzlcdTVCOENcdTUxOERcdTRFMEJcdTRFMDBcdTRFMkFcdUZGMDhcdTk2NTBcdTkwMUZcdTk3NjBcdTZDRThcdTUxNjVcdTc2ODQgc2xlZXBcdUZGMENcdTZENEJcdThCRDVcdTRFMERcdTc3MUZcdTdCNDlcdUZGMDlcdUZGMUJcclxuLy8gICAtIFx1NEVDRVx1NjcwMFx1NjVCMFx1NUY4MFx1NTZERVx1N0ZGQlx1OTg3NVx1RkYwQ1x1NzZGNFx1NTIzMFx1NTQ3RFx1NEUyRFx1NkUzOFx1NjgwNyBsYXN0TWlkIC8gXHU3RkZCXHU1MjMwXHU1OTM0IC8gXHU4RkJFXHU0RTBBXHU5NjUwXHVGRjFCXHJcbi8vICAgLSBcdTU0N0RcdTRFMkRcdTZFMzhcdTY4MDcgXHUyMTkyIFx1NTA1Q1x1NkI2Mlx1N0ZGQlx1OTg3NVx1RkYxQlx1N0ZGQlx1NTIzMFx1NTkzNFx1NjcyQVx1NTQ3RFx1NEUyRCAvIFx1OEQ4NVx1NEUwQVx1OTY1MCBcdTIxOTIgXHU4QkIwIGdhcHMuanNvblx1RkYwQ1x1NTZERVx1N0I1NFx1MzAwQ1x1NEUzQVx1NEVDMFx1NEU0OFx1NjZGNFx1NjVFOVx1NzY4NFx1NkNBMVx1NjcwOVx1NEU4Nlx1MzAwRFx1RkYxQlxyXG4vLyAgIC0gXHU2MkM5XHU1MjMwXHU3Njg0XHU2RDg4XHU2MDZGXHU3RURGXHU0RTAwXHU4RDcwIHRvRmVlZFJlY29yZCArIGZlZWQuYXBwZW5kSWZBYnNlbnRcdUZGMENcdTRFMEUgbGl2ZSBcdTZENDFcdTk3NjBcdTVFNDJcdTdCNDlcdTk1MkVcdTgxRUFcdTcxMzZcdTkxQ0RcdTUzRTBcdTUzQkJcdTkxQ0RcdUZGMUJcclxuLy8gICAtIFx1NjdEMFx1OTg3NVx1NTkzMVx1OEQyNVx1NTNFQVx1OEJCMFx1NjVFNVx1NUZEN1x1MzAwMVx1NEUwRFx1ODFFQVx1NTJBOFx1OTFDRFx1OEJENVx1RkYwQ1x1N0VFN1x1N0VFRFx1NEUwQlx1NEUwMFx1NEUyQVx1NEYxQVx1OEJERFx1RkYwOFx1OTUxOVx1OEJFRlx1OEJBMVx1NjU3MFx1NEUwRVx1OTFDRFx1OEJENVx1NzU1OVx1N0VEOVx1N0I1Nlx1NzU2NVx1NUM0Mlx1RkYwOVx1MzAwMlxyXG5cclxuaW1wb3J0IHR5cGUgeyBMb2dTaW5rIH0gZnJvbSAnLi4vY29yZS9sb2dnZXIuanMnXHJcbmltcG9ydCB7IHRvRmVlZFJlY29yZCwgdHlwZSBIaXN0b3J5TXNnIH0gZnJvbSAnLi9oaXN0b3J5LmpzJ1xyXG5pbXBvcnQgdHlwZSB7IEZlZWQgfSBmcm9tICcuL2ZlZWQuanMnXHJcbmltcG9ydCB0eXBlIHsgQ3Vyc29yU3RvcmUsIEdhcFN0b3JlIH0gZnJvbSAnLi9jdXJzb3JzLmpzJ1xyXG5pbXBvcnQgdHlwZSB7IEN1cnNvciwgRmVlZFJlY29yZCB9IGZyb20gJy4vdHlwZXMuanMnXHJcblxyXG4vKiogXHU1NkRFXHU4ODY1XHU1MzlGXHU1NkUwXHVGRjFBXHU5OTk2XHU2QjIxXHU2Mzg4XHU0RTg4IC8gXHU1RjAwXHU2NzNBXHU4ODY1XHU5RjUwIC8gXHU5MUNEXHU4RkRFXHU4ODY1XHU5RjUwXHUzMDAyICovXHJcbmV4cG9ydCB0eXBlIEJhY2tmaWxsUmVhc29uID0gJ2dyYW50JyB8ICdyZXN0YXJ0JyB8ICdyZWNvbm5lY3QnXHJcblxyXG4vKiogXHU1NkRFXHU4ODY1XHU4RkRCXHU1RUE2XHVGRjFBXHU5NzYyXHU2NzdGXHU0RTBBXHU3Njg0XHUzMDBDXHU2QjYzXHU1NzI4XHU1NDBDXHU2QjY1XHU1Mzg2XHU1M0YyXHVGRjFBZG9uZS90b3RhbFx1MzAwRFx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIEJhY2tmaWxsUHJvZ3Jlc3Mge1xyXG4gIC8qKiBcdTRGMUFcdThCREQgaWRcdTMwMDIgKi9cclxuICBjaGF0SWQ6IHN0cmluZ1xyXG4gIC8qKiBcdTVERjJcdTUxNjVcdTVFOTNcdTY3NjFcdTY1NzBcdTMwMDIgKi9cclxuICBkb25lOiBudW1iZXJcclxuICAvKiogXHU2NzJDXHU2QjIxXHU0RTBBXHU5NjUwXHVGRjA4XHU2MDNCXHU2NzYxXHU2NTcwXHVGRjA5XHUzMDAyICovXHJcbiAgdG90YWw6IG51bWJlclxyXG59XHJcblxyXG4vKiogXHU1NkRFXHU4ODY1XHU0RjVDXHU0RTFBXHU3RUQzXHU2NzVGXHU3Njg0XHU5MDFBXHU3N0U1XHVGRjFBXHU2MjEwXHU1MjlGXHU0RTBFXHU1NDI2XHU5MEZEXHU1M0QxXHU0RTAwXHU2QjIxXHVGRjBDXHU4OEM1XHU5MTREXHU1QzQyXHU3NTI4XHU1QjgzXHU2RTA1XHU4RkRCXHU1RUE2XHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgQmFja2ZpbGxEb25lIHtcclxuICAvKiogXHU0RjFBXHU4QkREIGlkXHUzMDAyICovXHJcbiAgY2hhdElkOiBzdHJpbmdcclxuICAvKiogXHU1NkRFXHU4ODY1XHU1MzlGXHU1NkUwXHUzMDAyICovXHJcbiAgcmVhc29uOiBCYWNrZmlsbFJlYXNvblxyXG4gIC8qKiBcdTY3MkNcdTZCMjFcdTRGNUNcdTRFMUFcdTY2MkZcdTU0MjZcdTU2RTBcdTVGMDJcdTVFMzhcdTYzRDBcdTUyNERcdTdFRDNcdTY3NUZcdUZGMDhcdTdGRkJcdTk4NzVcdTU5MzFcdThEMjVcdTRFMERcdTdCOTdcdTVGMDJcdTVFMzhcdUZGMENcdTUzRUFcdTY3MDlcdTYxMEZcdTU5MTZcdTYyNERcdTRFM0EgdHJ1ZVx1RkYwOVx1MzAwMiAqL1xyXG4gIGVycm9yOiBib29sZWFuXHJcbn1cclxuXHJcbi8qKiBcdTU2REVcdTg4NjUgd29ya2VyIFx1NTFGQVx1NTNFM1x1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIEJhY2tmaWxsV29ya2VyIHtcclxuICAvKiogXHU1MTY1XHU5NjFGXHU0RTAwXHU2QjIxXHU1NkRFXHU4ODY1XHVGRjFCXHU0RTMyXHU4ODRDXHU2MjY3XHU4ODRDXHVGRjBDXHU4QzAzXHU3NTI4XHU1MzczXHU4RkQ0XHU1NkRFXHUzMDAyICovXHJcbiAgZW5xdWV1ZShqb2I6IHsgY2hhdElkOiBzdHJpbmc7IHJlYXNvbjogQmFja2ZpbGxSZWFzb24gfSk6IHZvaWRcclxuICAvKiogXHU2Q0U4XHU1MThDXHU4RkRCXHU1RUE2XHU1NkRFXHU4QzAzXHVGRjA4XHU1M0VGXHU1OTFBXHU2QjIxXHU2Q0U4XHU1MThDXHVGRjA5XHUzMDAyICovXHJcbiAgb25Qcm9ncmVzcyhjYjogKHByb2dyZXNzOiBCYWNrZmlsbFByb2dyZXNzKSA9PiB2b2lkKTogdm9pZFxyXG4gIC8qKiBcdTZDRThcdTUxOENcdTRGNUNcdTRFMUFcdTdFRDNcdTY3NUZcdTU2REVcdThDMDNcdUZGMDhcdTUzRUZcdTU5MUFcdTZCMjFcdTZDRThcdTUxOENcdUZGMDlcdUZGMENcdTc1MjhcdTY3NjVcdTYyOEFcdTMwMENcdTZCNjNcdTU3MjhcdTU0MENcdTZCNjVcdTMwMERcdTZFMDVcdTYzODlcdTMwMDIgKi9cclxuICBvbkRvbmUoY2I6IChkb25lOiBCYWNrZmlsbERvbmUpID0+IHZvaWQpOiB2b2lkXHJcbiAgLyoqIFx1N0I0OVx1OTYxRlx1NTIxN1x1OTFDQ1x1NjI0MFx1NjcwOVx1NEY1Q1x1NEUxQVx1OEREMVx1NUI4Q1x1RkYwOFx1NkQ0Qlx1OEJENVx1NEUwRVx1NTM3OFx1OEY3RFx1NjVGNlx1NzUyOFx1RkYwOVx1MzAwMiAqL1xyXG4gIGlkbGUoKTogUHJvbWlzZTx2b2lkPlxyXG59XHJcblxyXG4vKiogXHU2MjUzXHU1RjAwXHU1NkRFXHU4ODY1IHdvcmtlciBcdTk3MDBcdTg5ODFcdTc2ODRcdTRGOURcdThENTZcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBCYWNrZmlsbE9wdGlvbnMge1xyXG4gIC8qKiBmZWVkXHVGRjFBXHU1NkRFXHU4ODY1XHU3RUQzXHU2NzlDXHU4NDNEXHU1MjMwXHU4RkQ5XHU5MUNDXHUzMDAyICovXHJcbiAgZmVlZDogRmVlZFxyXG4gIC8qKiBcdTZFMzhcdTY4MDdcdUZGMUFcdTUxQjNcdTVCOUFcdTRFQ0VcdTU0RUFcdTYzQTVcdTRFMEFcdTMwMDFcdTg4NjVcdTVCOENcdTUxOTlcdTU2REVcdTMwMDIgKi9cclxuICBjdXJzb3JzOiBDdXJzb3JTdG9yZVxyXG4gIC8qKiBcdTdGM0FcdTUzRTNcdUZGMUFcdTg4NjVcdTRFMERcdTUyMzBcdTc2ODRcdTkwRThcdTUyMDZcdTc1NTlcdTc1RDVcdTMwMDIgKi9cclxuICBnYXBzOiBHYXBTdG9yZVxyXG4gIC8qKiBcdTYyQzlcdTRFMDBcdTk4NzVcdTUzODZcdTUzRjJcdUZGMUJzZXEgXHU0RTNBIHVuZGVmaW5lZCBcdTg4NjhcdTc5M0FcdTMwMENcdTY3MDBcdTY1QjBcdTRFMDBcdTk4NzVcdTMwMERcdTMwMDIgKi9cclxuICBmZXRjaDogKGNoYXRJZDogc3RyaW5nLCBwYWdlOiB7IHNlcT86IG51bWJlcjsgY291bnQ6IG51bWJlciB9KSA9PiBQcm9taXNlPEhpc3RvcnlNc2dbXT5cclxuICAvKiogXHU2QkNGXHU3OUNEXHU1MzlGXHU1NkUwXHU3Njg0XHU2QjIxXHU2NTcwXHU0RTBBXHU5NjUwXHVGRjBDXHU5RUQ4XHU4QkE0XHU5MTREIDUwMCAvIDIwMCAvIDUwXHUzMDAyICovXHJcbiAgbGltaXRzOiBSZWNvcmQ8QmFja2ZpbGxSZWFzb24sIG51bWJlcj5cclxuICAvKiogXHU1MzU1XHU5ODc1XHU2NzYxXHU2NTcwXHVGRjBDXHU5RUQ4XHU4QkE0IDUwXHUzMDAyICovXHJcbiAgcGFnZVNpemU/OiBudW1iZXJcclxuICAvKiogXHU3NkY4XHU5MEJCXHU0RTI0XHU2QjIxXHU4QkY3XHU2QzQyXHU0RTRCXHU5NUY0XHU3Njg0XHU3QjQ5XHU1Rjg1XHVGRjBDXHU5RUQ4XHU4QkE0IDUwMG1zXHUzMDAyICovXHJcbiAgcmVxdWVzdEludGVydmFsTXM/OiBudW1iZXJcclxuICAvKiogXHU3QjQ5XHU1Rjg1XHU1QjlFXHU3M0IwXHVGRjFCXHU2RDRCXHU4QkQ1XHU2Q0U4XHU1MTY1XHUzMDBDXHU1M0VBXHU2M0E4XHU4RkRCXHU1MDQ3XHU2NUY2XHU5NDlGXHUzMDBEXHU3Njg0XHU3MjQ4XHU2NzJDXHUzMDAyICovXHJcbiAgc2xlZXA/OiAobXM6IG51bWJlcikgPT4gUHJvbWlzZTx2b2lkPlxyXG4gIC8qKiBcdTUzRDZcdTVGNTNcdTUyNERcdTY1RjZcdTUyM0JcdUZGMENcdTlFRDhcdThCQTQgRGF0ZS5ub3dcdUZGMUJcdTZENEJcdThCRDVcdTZDRThcdTUxNjVcdTUwNDdcdTY1RjZcdTk0OUZcdTMwMDIgKi9cclxuICBub3c/OiAoKSA9PiBudW1iZXJcclxuICAvKiogXHU2NzNBXHU1NjY4XHU0RUJBIFFRIFx1NTNGN1x1RkYxQVx1NUY1Mlx1NEUwMFx1NTMxNlx1NjVGNlx1NTIyNFx1NUI5QSBhdEJvdFx1MzAwMiAqL1xyXG4gIHNlbGZVaW4/OiBzdHJpbmcgfCAoKCkgPT4gc3RyaW5nKVxyXG4gIC8qKiBcdTY1RTVcdTVGRDdcdTUxRkFcdTUzRTNcdUZGMUFcdTUzNTVcdTk4NzVcdTU5MzFcdThEMjVcdTMwMDFcdTRGNUNcdTRFMUFcdTU5MzFcdThEMjVcdTY1RjZcdTU0NEFcdThCNjZcdTMwMDIgKi9cclxuICBsb2c/OiBMb2dTaW5rXHJcbn1cclxuXHJcbi8qKiBcdTdGM0FcdTUzRTNcdTUzOUZcdTU2RTBcdTY1ODdcdTY4NDhcdUZGMDhcdTk3NjJcdTY3N0ZcdTRFMEVcdTZENEJcdThCRDVcdTkwRkRcdTYzMDlcdThGRDlcdTRFMDlcdTRFMkFcdTVCNTdcdTdCMjZcdTRFMzJcdTY1QURcdThBMDBcdUZGMDlcdTMwMDIgKi9cclxuY29uc3QgR0FQX1JFQVNPTiA9IHtcclxuICAvKiogXHU4RkJFXHU1MjMwXHU2QjIxXHU2NTcwXHU0RTBBXHU5NjUwXHVGRjBDXHU2NkY0XHU2NUU5XHU3Njg0XHU2Q0ExXHU2MkM5XHUzMDAyICovXHJcbiAgbGltaXQ6ICdcdThEODVcdTRFMEFcdTk2NTAnLFxyXG4gIC8qKiBcdTY3MDlcdTZFMzhcdTY4MDdcdTRGNDZcdTdGRkJcdTUyMzBcdTU5MzRcdTRFNUZcdTZDQTFcdTU0N0RcdTRFMkRcdUZGMENcdThCRjRcdTY2MEVcdTRFMkRcdTk1RjRcdTY3MDlcdTY1QURcdTVDNDJcdTMwMDIgKi9cclxuICBjdXJzb3JNaXNzOiAnXHU1NkRFXHU2RUFGXHU0RTBEXHU1MjMwXHU2RTM4XHU2ODA3JyxcclxuICAvKiogXHU5OTk2XHU2QjIxXHU2Mzg4XHU0RTg4XHU2Q0ExXHU2NzA5XHU2RTM4XHU2ODA3XHVGRjBDXHU3RkZCXHU1MjMwXHU3RjUxXHU1MTczXHU1QzNEXHU1OTM0XHU0RTNBXHU2QjYyXHUzMDAyICovXHJcbiAgZ3JhbnRFbmQ6ICdncmFudFx1NTZERVx1ODg2NVx1NTIzMFx1NTkzNCcsXHJcbiAgLyoqIFx1NUYwMFx1NjczQSAvIFx1OTFDRFx1OEZERVx1NjVGNlx1NkNBMVx1NjcwOVx1NkUzOFx1NjgwN1x1RkYwQ1x1N0ZGQlx1NTIzMFx1N0Y1MVx1NTE3M1x1NUMzRFx1NTkzNFx1NEUzQVx1NkI2Mlx1MzAwMiAqL1xyXG4gIHN0YXJ0RW5kOiAnXHU1NDJGXHU1MkE4XHU1NkRFXHU4ODY1XHU1MjMwXHU1OTM0JyxcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NzcxRlx1N0I0OVx1NUY4NVx1RkYxQVx1NzUxRlx1NEVBN1x1NzNBRlx1NTg4M1x1NzUyOFx1RkYwQ1x1NkQ0Qlx1OEJENVx1NEUwMFx1NUY4Qlx1NkNFOFx1NTE2NVx1NTA0N1x1NzY4NFx1MzAwMlxyXG4gKiBAcGFyYW0gbXMgXHU2QkVCXHU3OUQyXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NTIzMFx1NzBCOVx1NTQwRSByZXNvbHZlXHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiByZWFsU2xlZXAobXM6IG51bWJlcik6IFByb21pc2U8dm9pZD4ge1xyXG4gIHJldHVybiBuZXcgUHJvbWlzZSgocmVzb2x2ZSkgPT4gc2V0VGltZW91dChyZXNvbHZlLCBtcykpXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTRFQ0VcdTRFMDBcdTk4NzVcdTUzOUZcdTU5Q0JcdTZEODhcdTYwNkZcdTkxQ0NcdTUzRDZcdTdGRkJcdTk4NzVcdTk1MUFcdTcwQjlcdUZGMDhcdTY3MkNcdTk4NzVcdTY3MDBcdTY1RTlcdTRFMDBcdTY3NjFcdTc2ODQgbWVzc2FnZV9zZXFcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIHBhZ2UgXHU2NzJDXHU5ODc1XHU2RDg4XHU2MDZGXHVGRjA4XHU3RjUxXHU1MTczXHU0RTAwXHU4MjJDXHU2MzA5XHU2NUY2XHU5NUY0XHU1MzQ3XHU1RThGXHVGRjA5XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1OTUxQVx1NzBCOSBzZXFcdUZGMUJcdTYyRkZcdTRFMERcdTUyMzBcdThGRDRcdTU2REUgbnVsbFx1MzAwMlxyXG4gKi9cclxuZnVuY3Rpb24gb2xkZXN0U2VxKHBhZ2U6IEhpc3RvcnlNc2dbXSk6IG51bWJlciB8IG51bGwge1xyXG4gIGNvbnN0IGZpcnN0ID0gcGFnZVswXVxyXG4gIGNvbnN0IHZhbHVlID0gZmlyc3Q/Lm1lc3NhZ2Vfc2VxXHJcbiAgY29uc3QgcGFyc2VkID1cclxuICAgIHR5cGVvZiB2YWx1ZSA9PT0gJ251bWJlcicgPyB2YWx1ZSA6IHR5cGVvZiB2YWx1ZSA9PT0gJ3N0cmluZycgJiYgdmFsdWUgIT09ICcnID8gTnVtYmVyKHZhbHVlKSA6IE51bWJlci5OYU5cclxuICByZXR1cm4gTnVtYmVyLmlzRmluaXRlKHBhcnNlZCkgPyBwYXJzZWQgOiBudWxsXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTUyMUJcdTVFRkFcdTU2REVcdTg4NjUgd29ya2VyXHVGRjFBXHU1M0VBXHU2NzA5XHU0RTAwXHU2NzYxXHU2MjY3XHU4ODRDXHU5NEZFXHVGRjBDXHU1MTY1XHU5NjFGXHU1MzczXHU2MzkyXHU5NjFGXHUzMDAyXHJcbiAqIEBwYXJhbSBvcHRpb25zIFx1ODlDMSBCYWNrZmlsbE9wdGlvbnNcdTMwMDJcclxuICogQHJldHVybnMgXHU1NkRFXHU4ODY1IHdvcmtlclx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIGNyZWF0ZUJhY2tmaWxsV29ya2VyKG9wdGlvbnM6IEJhY2tmaWxsT3B0aW9ucyk6IEJhY2tmaWxsV29ya2VyIHtcclxuICBjb25zdCB7XHJcbiAgICBmZWVkLFxyXG4gICAgY3Vyc29ycyxcclxuICAgIGdhcHMsXHJcbiAgICBmZXRjaDogZmV0Y2hQYWdlLFxyXG4gICAgbGltaXRzLFxyXG4gICAgcGFnZVNpemUgPSA1MCxcclxuICAgIHJlcXVlc3RJbnRlcnZhbE1zID0gNTAwLFxyXG4gICAgc2xlZXAgPSByZWFsU2xlZXAsXHJcbiAgICBub3cgPSBEYXRlLm5vdyxcclxuICAgIHNlbGZVaW4gPSAnJyxcclxuICAgIGxvZyxcclxuICB9ID0gb3B0aW9uc1xyXG5cclxuICAvKiogXHU0RTMyXHU4ODRDXHU2MjY3XHU4ODRDXHU5NEZFXHVGRjFBXHU2MjQwXHU2NzA5XHU0RjVDXHU0RTFBXHU2MzkyXHU1NzI4XHU4RkQ5XHU0RTAwXHU2NzYxXHU5NEZFXHU0RTBBXHUzMDAyICovXHJcbiAgbGV0IHRhaWw6IFByb21pc2U8dm9pZD4gPSBQcm9taXNlLnJlc29sdmUoKVxyXG4gIC8qKiBcdTUxNjhcdTVDNDBcdTVERjJcdTUzRDFcdTUxRkFcdTc2ODRcdThCRjdcdTZDNDJcdTY1NzBcdUZGMUFcdTUzRUFcdTY3MDlcdTVCODNcdTRFM0EgMCBcdTY1RjZcdTdCMkNcdTRFMDBcdTk4NzVcdTdBQ0JcdTUyM0JcdTUzRDFcdUZGMENcdTRFNEJcdTU0MEVcdTZCQ0ZcdTk4NzVcdTUxNDhcdTdCNDlcdTRFMDBcdTZCMjFcdTMwMDIgKi9cclxuICBsZXQgcmVxdWVzdHMgPSAwXHJcbiAgLyoqIFx1OEZEQlx1NUVBNlx1NTZERVx1OEMwM1x1NTIxN1x1ODg2OFx1MzAwMiAqL1xyXG4gIGNvbnN0IHByb2dyZXNzQ2JzOiBBcnJheTwocHJvZ3Jlc3M6IEJhY2tmaWxsUHJvZ3Jlc3MpID0+IHZvaWQ+ID0gW11cclxuICAvKiogXHU0RjVDXHU0RTFBXHU3RUQzXHU2NzVGXHU1NkRFXHU4QzAzXHU1MjE3XHU4ODY4XHUzMDAyICovXHJcbiAgY29uc3QgZG9uZUNiczogQXJyYXk8KGRvbmU6IEJhY2tmaWxsRG9uZSkgPT4gdm9pZD4gPSBbXVxyXG5cclxuICAvKipcclxuICAgKiBcdTVFN0ZcdTY0QURcdThGREJcdTVFQTZcdTdFRDlcdTYyNDBcdTY3MDlcdTZDRThcdTUxOENcdTY1QjlcdUZGMUJcdTU2REVcdThDMDNcdTc1MjhcdTVCODNcdTgxRUFcdTVERjFcdTUxRkFcdTk1MTlcdTRFNUZcdTRFMERcdTgwRkRcdTVFMjZcdTVEMjkgd29ya2VyXHUzMDAyXHJcbiAgICogQHBhcmFtIHByb2dyZXNzIFx1OEZEQlx1NUVBNlx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIGVtaXQocHJvZ3Jlc3M6IEJhY2tmaWxsUHJvZ3Jlc3MpOiB2b2lkIHtcclxuICAgIGZvciAoY29uc3QgY2Igb2YgcHJvZ3Jlc3NDYnMpIHtcclxuICAgICAgdHJ5IHtcclxuICAgICAgICBjYihwcm9ncmVzcylcclxuICAgICAgfSBjYXRjaCAoZXJyb3IpIHtcclxuICAgICAgICBsb2c/Lndhcm4oYFx1NTZERVx1ODg2NVx1OEZEQlx1NUVBNlx1NTZERVx1OEMwM1x1NUYwMlx1NUUzOFx1RkYxQSR7ZXJyb3IgaW5zdGFuY2VvZiBFcnJvciA/IGVycm9yLm1lc3NhZ2UgOiBTdHJpbmcoZXJyb3IpfWApXHJcbiAgICAgIH1cclxuICAgIH1cclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NUU3Rlx1NjRBRFx1NEY1Q1x1NEUxQVx1N0VEM1x1Njc1Rlx1RkYxQlx1NTQwQ1x1NjgzN1x1NEUwRFx1NTE0MVx1OEJCOFx1NTZERVx1OEMwM1x1NUYwMlx1NUUzOFx1NUY3MVx1NTRDRFx1OTYxRlx1NTIxN1x1MzAwMlxyXG4gICAqIEBwYXJhbSBkb25lIFx1N0VEM1x1Njc1Rlx1NEZFMVx1NjA2Rlx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIGVtaXREb25lKGRvbmU6IEJhY2tmaWxsRG9uZSk6IHZvaWQge1xyXG4gICAgZm9yIChjb25zdCBjYiBvZiBkb25lQ2JzKSB7XHJcbiAgICAgIHRyeSB7XHJcbiAgICAgICAgY2IoZG9uZSlcclxuICAgICAgfSBjYXRjaCAoZXJyb3IpIHtcclxuICAgICAgICBsb2c/Lndhcm4oYFx1NTZERVx1ODg2NVx1N0VEM1x1Njc1Rlx1NTZERVx1OEMwM1x1NUYwMlx1NUUzOFx1RkYxQSR7ZXJyb3IgaW5zdGFuY2VvZiBFcnJvciA/IGVycm9yLm1lc3NhZ2UgOiBTdHJpbmcoZXJyb3IpfWApXHJcbiAgICAgIH1cclxuICAgIH1cclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1OEREMVx1NEUwMFx1NEUyQVx1NEYxQVx1OEJERFx1NzY4NFx1NTZERVx1ODg2NVx1RkYxQVx1N0ZGQlx1OTg3NSBcdTIxOTIgXHU1MTY1XHU1RTkzIFx1MjE5MiBcdTU0N0RcdTRFMkQvXHU1MjMwXHU1OTM0L1x1OEQ4NVx1OTY1MCBcdTIxOTIgXHU1MTk5XHU2RTM4XHU2ODA3XHU0RTBFXHU3RjNBXHU1M0UzXHUzMDAyXHJcbiAgICogQHBhcmFtIGpvYiBcdTRGMUFcdThCRERcdTRFMEVcdTUzOUZcdTU2RTBcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICAgKi9cclxuICBhc3luYyBmdW5jdGlvbiBiYWNrZmlsbENoYXQoam9iOiB7IGNoYXRJZDogc3RyaW5nOyByZWFzb246IEJhY2tmaWxsUmVhc29uIH0pOiBQcm9taXNlPHZvaWQ+IHtcclxuICAgIGNvbnN0IGNhcCA9IE1hdGgubWF4KDAsIGxpbWl0c1tqb2IucmVhc29uXSlcclxuICAgIGNvbnN0IGN1cnNvciA9IGN1cnNvcnMuZ2V0KGpvYi5jaGF0SWQpXHJcbiAgICAvKiogXHU2NzA5XHU2RTM4XHU2ODA3XHU2MjREXHU4QzA4XHU1Rjk3XHU0RTBBXHUzMDBDXHU1NDdEXHU0RTJEXHUzMDBEXHVGRjFCXHU2Q0ExXHU2NzA5XHU2RTM4XHU2ODA3XHU1QzMxXHU2NjJGXHU5OTk2XHU2QjIxXHU2Mzg4XHU0RTg4XHUzMDAyICovXHJcbiAgICBjb25zdCBoaXRNaWQgPSBjdXJzb3I/Lmxhc3RNaWQgPz8gbnVsbFxyXG4gICAgY29uc3QgY29sbGVjdGVkOiBGZWVkUmVjb3JkW10gPSBbXVxyXG4gICAgbGV0IHNlcTogbnVtYmVyIHwgdW5kZWZpbmVkXHJcbiAgICBsZXQgZmV0Y2hlZCA9IDBcclxuICAgIGxldCBoaXQgPSBmYWxzZVxyXG4gICAgbGV0IHJlYWNoZWRFbmQgPSBmYWxzZVxyXG5cclxuICAgIHdoaWxlIChmZXRjaGVkIDwgY2FwKSB7XHJcbiAgICAgIGlmIChyZXF1ZXN0cyA+IDApIGF3YWl0IHNsZWVwKHJlcXVlc3RJbnRlcnZhbE1zKVxyXG4gICAgICBjb25zdCBjb3VudCA9IE1hdGgubWluKHBhZ2VTaXplLCBjYXAgLSBmZXRjaGVkKVxyXG4gICAgICBsZXQgcGFnZTogSGlzdG9yeU1zZ1tdXHJcbiAgICAgIHRyeSB7XHJcbiAgICAgICAgcGFnZSA9IGF3YWl0IGZldGNoUGFnZShqb2IuY2hhdElkLCB7IHNlcSwgY291bnQgfSlcclxuICAgICAgICByZXF1ZXN0cyArPSAxXHJcbiAgICAgIH0gY2F0Y2ggKGVycm9yKSB7XHJcbiAgICAgICAgbG9nPy53YXJuKFxyXG4gICAgICAgICAgYFx1NTZERVx1ODg2NSAke2pvYi5jaGF0SWR9IFx1N0IyQyAke3JlcXVlc3RzICsgMX0gXHU2QjIxXHU4QkY3XHU2QzQyXHU1OTMxXHU4RDI1XHVGRjFBJHtlcnJvciBpbnN0YW5jZW9mIEVycm9yID8gZXJyb3IubWVzc2FnZSA6IFN0cmluZyhlcnJvcil9YCxcclxuICAgICAgICApXHJcbiAgICAgICAgcmV0dXJuXHJcbiAgICAgIH1cclxuXHJcbiAgICAgIGlmIChwYWdlLmxlbmd0aCA9PT0gMCkge1xyXG4gICAgICAgIHJlYWNoZWRFbmQgPSB0cnVlXHJcbiAgICAgICAgYnJlYWtcclxuICAgICAgfVxyXG5cclxuICAgICAgY29uc3QgYm90VWluID0gdHlwZW9mIHNlbGZVaW4gPT09ICdmdW5jdGlvbicgPyBzZWxmVWluKCkgOiBzZWxmVWluXHJcbiAgICAgIGNvbnN0IHJlY29yZHMgPSBwYWdlLm1hcCgobXNnKSA9PiB0b0ZlZWRSZWNvcmQobXNnLCBqb2IuY2hhdElkLCBqb2IucmVhc29uLCB7IHNlbGZVaW46IGJvdFVpbiB9KSlcclxuICAgICAgZmVlZC5hcHBlbmRJZkFic2VudChyZWNvcmRzKVxyXG4gICAgICBjb2xsZWN0ZWQucHVzaCguLi5yZWNvcmRzKVxyXG4gICAgICBmZXRjaGVkICs9IHBhZ2UubGVuZ3RoXHJcbiAgICAgIGVtaXQoeyBjaGF0SWQ6IGpvYi5jaGF0SWQsIGRvbmU6IGZldGNoZWQsIHRvdGFsOiBjYXAgfSlcclxuXHJcbiAgICAgIGlmIChoaXRNaWQgIT09IG51bGwgJiYgcGFnZS5zb21lKChtc2cpID0+IFN0cmluZyhtc2cubWVzc2FnZV9pZCA/PyBtc2cucmVhbF9pZCA/PyAnJykgPT09IGhpdE1pZCkpIHtcclxuICAgICAgICBoaXQgPSB0cnVlXHJcbiAgICAgICAgYnJlYWtcclxuICAgICAgfVxyXG5cclxuICAgICAgY29uc3QgbmV4dFNlcSA9IG9sZGVzdFNlcShwYWdlKVxyXG4gICAgICBpZiAocGFnZS5sZW5ndGggPCBjb3VudCB8fCBuZXh0U2VxID09PSBudWxsIHx8IG5leHRTZXEgPT09IHNlcSkge1xyXG4gICAgICAgIHJlYWNoZWRFbmQgPSB0cnVlXHJcbiAgICAgICAgYnJlYWtcclxuICAgICAgfVxyXG4gICAgICBzZXEgPSBuZXh0U2VxXHJcbiAgICB9XHJcblxyXG4gICAgLy8gXHU2Q0ExXHU1NDdEXHU0RTJEXHU2RTM4XHU2ODA3XHVGRjFBXHU4OTgxXHU0RTQ4XHU4RDg1XHU0RTg2XHU0RTBBXHU5NjUwXHVGRjBDXHU4OTgxXHU0RTQ4XHU3RjUxXHU1MTczXHU1QzMxXHU4RkQ5XHU0RTQ4XHU1OTFBXHVGRjBDXHU0RTI0XHU3OUNEXHU5MEZEXHU4OTgxXHU3NTU5XHU3NUQ1XHJcbiAgICBpZiAoIWhpdCkge1xyXG4gICAgICBpZiAoZmV0Y2hlZCA+PSBjYXApIHtcclxuICAgICAgICBnYXBzLnJlY29yZCh7IGNoYXRJZDogam9iLmNoYXRJZCwgYXQ6IG5vdygpLCByZWFzb246IEdBUF9SRUFTT04ubGltaXQsIGJmOiBqb2IucmVhc29uIH0pXHJcbiAgICAgIH0gZWxzZSBpZiAocmVhY2hlZEVuZCkge1xyXG4gICAgICAgIGdhcHMucmVjb3JkKHtcclxuICAgICAgICAgIGNoYXRJZDogam9iLmNoYXRJZCxcclxuICAgICAgICAgIGF0OiBub3coKSxcclxuICAgICAgICAgIHJlYXNvbjpcclxuICAgICAgICAgICAgaGl0TWlkID09PSBudWxsXHJcbiAgICAgICAgICAgICAgPyBqb2IucmVhc29uID09PSAnZ3JhbnQnXHJcbiAgICAgICAgICAgICAgICA/IEdBUF9SRUFTT04uZ3JhbnRFbmRcclxuICAgICAgICAgICAgICAgIDogR0FQX1JFQVNPTi5zdGFydEVuZFxyXG4gICAgICAgICAgICAgIDogR0FQX1JFQVNPTi5jdXJzb3JNaXNzLFxyXG4gICAgICAgICAgZnJvbU1pZDogaGl0TWlkLFxyXG4gICAgICAgICAgYmY6IGpvYi5yZWFzb24sXHJcbiAgICAgICAgfSlcclxuICAgICAgfVxyXG4gICAgfVxyXG5cclxuICAgIC8vIFx1NkUzOFx1NjgwN1x1NTNENlx1MzAwQ1x1NjcyQ1x1NkIyMVx1NjJDOVx1NTIzMFx1NzY4NFx1NjcwMFx1NjVCMFx1NEUwMFx1Njc2MVx1MzAwRFx1RkYxQVx1NEUwQlx1NkIyMVx1NUYwMFx1NjczQS9cdTkxQ0RcdThGREVcdTRFQ0VcdThGRDlcdTkxQ0NcdTVGODBcdTRFMEFcdTYzQTVcclxuICAgIGlmIChjb2xsZWN0ZWQubGVuZ3RoID4gMCkge1xyXG4gICAgICBsZXQgbmV3ZXN0ID0gY29sbGVjdGVkWzBdIGFzIEZlZWRSZWNvcmRcclxuICAgICAgZm9yIChjb25zdCByZWMgb2YgY29sbGVjdGVkKSBpZiAocmVjLmF0ID49IG5ld2VzdC5hdCkgbmV3ZXN0ID0gcmVjXHJcbiAgICAgIGN1cnNvcnMuc2V0KGpvYi5jaGF0SWQsIHsgbGFzdE1pZDogbmV3ZXN0Lm1pZCwgbGFzdFNlcTogbmV3ZXN0LnNlcSwgbGFzdEF0OiBuZXdlc3QuYXQgfSBzYXRpc2ZpZXMgQ3Vyc29yKVxyXG4gICAgfVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU4REQxXHU0RTAwXHU0RTJBXHU0RjVDXHU0RTFBXHVGRjFBXHU0RUZCXHU0RjU1XHU1RjAyXHU1RTM4XHU5MEZEXHU1M0VBXHU4QkIwXHU2NUU1XHU1RkQ3XHVGRjBDXHU0RkREXHU4QkMxXHU5NjFGXHU1MjE3XHU0RTBEXHU2NUFEXHUzMDAyXHJcbiAgICogQHBhcmFtIGpvYiBcdTRGNUNcdTRFMUFcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICAgKi9cclxuICBhc3luYyBmdW5jdGlvbiBydW4oam9iOiB7IGNoYXRJZDogc3RyaW5nOyByZWFzb246IEJhY2tmaWxsUmVhc29uIH0pOiBQcm9taXNlPHZvaWQ+IHtcclxuICAgIGxldCBlcnJvciA9IGZhbHNlXHJcbiAgICB0cnkge1xyXG4gICAgICBhd2FpdCBiYWNrZmlsbENoYXQoam9iKVxyXG4gICAgfSBjYXRjaCAoZXJyKSB7XHJcbiAgICAgIGVycm9yID0gdHJ1ZVxyXG4gICAgICBsb2c/Lndhcm4oYFx1NTZERVx1ODg2NSAke2pvYi5jaGF0SWR9IFx1NUYwMlx1NUUzOFx1RkYxQSR7ZXJyIGluc3RhbmNlb2YgRXJyb3IgPyBlcnIubWVzc2FnZSA6IFN0cmluZyhlcnIpfWApXHJcbiAgICB9IGZpbmFsbHkge1xyXG4gICAgICBlbWl0RG9uZSh7IGNoYXRJZDogam9iLmNoYXRJZCwgcmVhc29uOiBqb2IucmVhc29uLCBlcnJvciB9KVxyXG4gICAgfVxyXG4gIH1cclxuXHJcbiAgcmV0dXJuIHtcclxuICAgIGVucXVldWUoam9iOiB7IGNoYXRJZDogc3RyaW5nOyByZWFzb246IEJhY2tmaWxsUmVhc29uIH0pOiB2b2lkIHtcclxuICAgICAgdGFpbCA9IHRhaWwudGhlbigoKSA9PiBydW4oam9iKSlcclxuICAgIH0sXHJcblxyXG4gICAgb25Qcm9ncmVzcyhjYjogKHByb2dyZXNzOiBCYWNrZmlsbFByb2dyZXNzKSA9PiB2b2lkKTogdm9pZCB7XHJcbiAgICAgIHByb2dyZXNzQ2JzLnB1c2goY2IpXHJcbiAgICB9LFxyXG5cclxuICAgIG9uRG9uZShjYjogKGRvbmU6IEJhY2tmaWxsRG9uZSkgPT4gdm9pZCk6IHZvaWQge1xyXG4gICAgICBkb25lQ2JzLnB1c2goY2IpXHJcbiAgICB9LFxyXG5cclxuICAgIGFzeW5jIGlkbGUoKTogUHJvbWlzZTx2b2lkPiB7XHJcbiAgICAgIGF3YWl0IHRhaWxcclxuICAgIH0sXHJcbiAgfVxyXG59XHJcbiIsICIvLyBMdW1hIFx1MDBCNyBcdTZFMzhcdTY4MDdcdTRFMEVcdTdGM0FcdTUzRTNcdTc2ODRcdTVDMEZcdThCRkJcdTUxOTlcdTVDMDFcdTg4QzVcdUZGMDhcdTdFQUZcdTkwM0JcdThGOTFcdUZGMENcdTRFMERcdTRGOURcdThENTYgRFNIIC8gT25lQm90XHVGRjA5XHJcbi8vXHJcbi8vIFx1NEUyNFx1NEUyQVx1NjU4N1x1NEVGNlx1RkYxQVxyXG4vLyAgIGN1cnNvcnMuanNvbiAgXHU2QkNGXHU0RjFBXHU4QkREXHU0RTAwXHU2ODNDXHU2RTM4XHU2ODA3XHVGRjBDXHU1RTczXHU5NEZBXHU2MjEwIHsgXCJncm91cDoxMjNcIjogeyBsYXN0TWlkLCBsYXN0U2VxLCBsYXN0QXQgfSB9XHVGRjA4XHU4QkJFXHU4QkExIFx1MDBBNzUuM1x1RkYwOVxyXG4vLyAgIGdhcHMuanNvbiAgICAgXHU4ODY1XHU0RTBEXHU1NkRFXHU2NzY1XHU3Njg0XHU3RjNBXHU1M0UzXHU2NTcwXHU3RUM0XHVGRjBDXHU1NkRFXHU3QjU0XHUzMDBDXHU0RTNBXHU0RUMwXHU0RTQ4XHU2NkY0XHU2NUU5L1x1NjdEMFx1NkJCNVx1NjVGNlx1OTVGNFx1NkNBMVx1NjcwOVx1NEU4Nlx1MzAwRFx1RkYwOFx1OEJCRVx1OEJBMSBcdTAwQTc1LjRcdUZGMDlcclxuLy9cclxuLy8gXHU4QkZCXHU1MTk5XHU1M0UzXHU1Rjg0XHVGRjFBXHU4RjdEXHU1MTY1XHU0RTAwXHU2QjIxXHU4RkRCXHU1MTg1XHU1QjU4XHVGRjBDXHU2QkNGXHU2QjIxXHU1M0Q4XHU2NkY0XHU2NTc0XHU0RjUzXHU1MzlGXHU1QjUwXHU4NDNEXHU3NkQ4XHVGRjA4Y29yZS9zdG9yZS50cyBcdTc2ODQgd3JpdGVKc29uXHVGRjA5XHVGRjFCXHJcbi8vIFx1NjU4N1x1NEVGNlx1NTE5OVx1NTc0Rlx1NjVGNlx1NjMwOVx1N0E3QVx1NjU3MFx1NjM2RVx1NTkwNFx1NzQwNlx1NUU3Nlx1NTQ0QVx1OEI2Nlx1RkYwQ1x1OEZEQlx1N0EwQlx1NEUwRFx1NUQyOVx1MzAwMlxyXG5cclxuaW1wb3J0IHsgZXhpc3RzU3luYyB9IGZyb20gJ25vZGU6ZnMnXHJcbmltcG9ydCB7IGpvaW4gfSBmcm9tICdub2RlOnBhdGgnXHJcblxyXG5pbXBvcnQgdHlwZSB7IExvZ1NpbmsgfSBmcm9tICcuLi9jb3JlL2xvZ2dlci5qcydcclxuaW1wb3J0IHsgcmVhZEpzb24sIHdyaXRlSnNvbiB9IGZyb20gJy4uL2NvcmUvc3RvcmUuanMnXHJcbmltcG9ydCB0eXBlIHsgQ3Vyc29yLCBHYXAgfSBmcm9tICcuL3R5cGVzLmpzJ1xyXG5cclxuLyoqIFx1NkUzOFx1NjgwN1x1NTFGQVx1NTNFM1x1RkYxQVx1NTZERVx1ODg2NSB3b3JrZXIgXHU1M0VBXHU3NTI4IGdldCAvIHNldFx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIEN1cnNvclN0b3JlIHtcclxuICAvKiogXHU4QkZCXHU2N0QwXHU0RjFBXHU4QkREXHU3Njg0XHU2RTM4XHU2ODA3XHVGRjFCXHU2Q0ExXHU2NzA5XHU4RkQ0XHU1NkRFIG51bGxcdTMwMDIgKi9cclxuICBnZXQoY2hhdElkOiBzdHJpbmcpOiBDdXJzb3IgfCBudWxsXHJcbiAgLyoqIFx1NTE5OVx1NjdEMFx1NEYxQVx1OEJERFx1NkUzOFx1NjgwN1x1NUU3Nlx1ODQzRFx1NzZEOFx1MzAwMiAqL1xyXG4gIHNldChjaGF0SWQ6IHN0cmluZywgY3Vyc29yOiBDdXJzb3IpOiB2b2lkXHJcbiAgLyoqIFx1NTIyMFx1NjM4OVx1NjdEMFx1NEYxQVx1OEJERFx1NkUzOFx1NjgwN1x1NUU3Nlx1ODQzRFx1NzZEOFx1RkYxQlx1NjcyQ1x1Njc2NVx1NkNBMVx1NjcwOVx1NUMzMVx1OEZENFx1NTZERSBmYWxzZVx1MzAwMiAqL1xyXG4gIHJlbW92ZShjaGF0SWQ6IHN0cmluZyk6IGJvb2xlYW5cclxuICAvKiogXHU1MjE3XHU1MUZBXHU1MTY4XHU5MEU4XHU2RTM4XHU2ODA3XHVGRjBDXHU2MzA5IGxhc3RBdCBcdTk2NERcdTVFOEZcdUZGMDhcdTY3MDBcdThGRDFcdTZEM0JcdThEQzNcdTU3MjhcdTUyNERcdUZGMENcdTRGOUJcdTVGMDBcdTY3M0FcdTU2REVcdTg4NjVcdTYzOTJcdTRGMThcdTUxNDhcdTdFQTdcdUZGMDlcdTMwMDIgKi9cclxuICBsaXN0KCk6IEFycmF5PHsgY2hhdElkOiBzdHJpbmcgfSAmIEN1cnNvcj5cclxufVxyXG5cclxuLyoqIFx1N0YzQVx1NTNFM1x1NTFGQVx1NTNFM1x1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIEdhcFN0b3JlIHtcclxuICAvKiogXHU4RkZEXHU1MkEwXHU0RTAwXHU2NzYxXHU3RjNBXHU1M0UzXHU1RTc2XHU4NDNEXHU3NkQ4XHUzMDAyICovXHJcbiAgcmVjb3JkKGdhcDogR2FwKTogdm9pZFxyXG4gIC8qKiBcdTZFMDVcdTdBN0FcdTY3RDBcdTRGMUFcdThCRERcdTc2ODRcdTdGM0FcdTUzRTNcdTVFNzZcdTg0M0RcdTc2RDhcdUZGMENcdThGRDRcdTU2REVcdTUyMjBcdTYzODlcdTc2ODRcdTY3NjFcdTY1NzBcdTMwMDIgKi9cclxuICBjbGVhcihjaGF0SWQ6IHN0cmluZyk6IG51bWJlclxyXG4gIC8qKiBcdTUyMTdcdTUxRkFcdTdGM0FcdTUzRTNcdUZGMDhcdTUzRUZcdTYzMDlcdTRGMUFcdThCRERcdThGQzdcdTZFRTRcdUZGMDlcdUZGMENcdTYzMDkgYXQgXHU1MzQ3XHU1RThGXHUzMDAyICovXHJcbiAgbGlzdChjaGF0SWQ/OiBzdHJpbmcpOiBHYXBbXVxyXG59XHJcblxyXG4vKiogXHU2MjUzXHU1RjAwXHU2RTM4XHU2ODA3IC8gXHU3RjNBXHU1M0UzXHU1QjU4XHU1MEE4XHU5NzAwXHU4OTgxXHU3Njg0XHU0RjlEXHU4RDU2XHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgU3RvcmVPcHRpb25zIHtcclxuICAvKiogXHU2M0QyXHU0RUY2XHU2NTcwXHU2MzZFXHU2ODM5XHU3NkVFXHU1RjU1XHVGRjA4Y3Vyc29ycy5qc29uIC8gZ2Fwcy5qc29uIFx1NzZGNFx1NjNBNVx1ODQzRFx1NTcyOFx1NUI4M1x1NEUwQlx1OTc2Mlx1RkYwOVx1MzAwMiAqL1xyXG4gIGRhdGFEaXI6IHN0cmluZ1xyXG4gIC8qKiBcdTY1RTVcdTVGRDdcdTUxRkFcdTUzRTNcdUZGMUFcdTY1ODdcdTRFRjZcdTUxOTlcdTU3NEZcdTY1RjZcdTU0NEFcdThCNjZcdTMwMDIgKi9cclxuICBsb2c/OiBMb2dTaW5rXHJcbn1cclxuXHJcbi8qKiBcdTZFMzhcdTY4MDdcdTY1ODdcdTRFRjZcdTUxODVcdTVCQjlcdUZGMUFcdTVFNzNcdTk0RkFcdTc2ODQgY2hhdElkIFx1MjE5MiBDdXJzb3JcdTMwMDIgKi9cclxudHlwZSBDdXJzb3JGaWxlID0gUmVjb3JkPHN0cmluZywgdW5rbm93bj5cclxuXHJcbi8qKiBcdTdGM0FcdTUzRTNcdTY1ODdcdTRFRjZcdTUxODVcdTVCQjlcdUZGMUFcdTRFMDBcdTRFMkFcdTY1NzBcdTdFQzRcdTMwMDIgKi9cclxuaW50ZXJmYWNlIEdhcEZpbGUge1xyXG4gIGdhcHM/OiB1bmtub3duXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTYyOEFcdTY3MkFcdTc3RTVcdTUwM0NcdTY1MzZcdTdBODRcdTYyMTBcdTY3MDlcdTk2NTBcdTY1NzBcdTVCNTdcdUZGMENcdTk3NUVcdTY1NzBcdTVCNTdcdThGRDRcdTU2REUgbnVsbFx1MzAwMlxyXG4gKiBAcGFyYW0gdmFsdWUgXHU1MzlGXHU1OUNCXHU1MDNDXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NjU3MFx1NUI1N1x1NjIxNiBudWxsXHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiBudW1iZXJPck51bGwodmFsdWU6IHVua25vd24pOiBudW1iZXIgfCBudWxsIHtcclxuICByZXR1cm4gdHlwZW9mIHZhbHVlID09PSAnbnVtYmVyJyAmJiBOdW1iZXIuaXNGaW5pdGUodmFsdWUpID8gdmFsdWUgOiBudWxsXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTYyOEFcdTY1ODdcdTRFRjZcdTkxQ0NcdTc2ODRcdTRFMDBcdTY4M0NcdTY1MzZcdTdBODRcdTYyMTAgQ3Vyc29yXHVGRjBDXHU1QjU3XHU2QkI1XHU3QzdCXHU1NzhCXHU0RTBEXHU1QkY5XHU0RTAwXHU1RjhCXHU2MzA5XHU5RUQ4XHU4QkE0XHU1MDNDXHUzMDAyXHJcbiAqIEBwYXJhbSByYXcgXHU1MzlGXHU1OUNCXHU1MDNDXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NjUzNlx1N0E4NFx1NTQwRVx1NzY4NFx1NkUzOFx1NjgwN1x1MzAwMlxyXG4gKi9cclxuZnVuY3Rpb24gbm9ybWFsaXplQ3Vyc29yKHJhdzogdW5rbm93bik6IEN1cnNvciB7XHJcbiAgY29uc3Qgc3JjID0gKHJhdyAmJiB0eXBlb2YgcmF3ID09PSAnb2JqZWN0JyA/IHJhdyA6IHt9KSBhcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPlxyXG4gIHJldHVybiB7XHJcbiAgICBsYXN0TWlkOiB0eXBlb2Ygc3JjLmxhc3RNaWQgPT09ICdzdHJpbmcnICYmIHNyYy5sYXN0TWlkICE9PSAnJyA/IHNyYy5sYXN0TWlkIDogbnVsbCxcclxuICAgIGxhc3RTZXE6IG51bWJlck9yTnVsbChzcmMubGFzdFNlcSksXHJcbiAgICBsYXN0QXQ6IG51bWJlck9yTnVsbChzcmMubGFzdEF0KSA/PyAwLFxyXG4gIH1cclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NjI4QVx1NjU4N1x1NEVGNlx1OTFDQ1x1NzY4NFx1NEUwMFx1Njc2MVx1NjUzNlx1N0E4NFx1NjIxMCBHYXBcdUZGMENcdTdGM0FcdTUxNzNcdTk1MkVcdTVCNTdcdTZCQjVcdTc2ODRcdTc2RjRcdTYzQTVcdTRFMjJcdTVGMDNcdUZGMDhcdThGRDRcdTU2REUgbnVsbFx1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gcmF3IFx1NTM5Rlx1NTlDQlx1NTAzQ1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTdGM0FcdTUzRTNcdTYyMTYgbnVsbFx1MzAwMlxyXG4gKi9cclxuZnVuY3Rpb24gbm9ybWFsaXplR2FwKHJhdzogdW5rbm93bik6IEdhcCB8IG51bGwge1xyXG4gIGlmICghcmF3IHx8IHR5cGVvZiByYXcgIT09ICdvYmplY3QnKSByZXR1cm4gbnVsbFxyXG4gIGNvbnN0IHNyYyA9IHJhdyBhcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPlxyXG4gIGlmICh0eXBlb2Ygc3JjLmNoYXRJZCAhPT0gJ3N0cmluZycgfHwgc3JjLmNoYXRJZCA9PT0gJycpIHJldHVybiBudWxsXHJcbiAgaWYgKHR5cGVvZiBzcmMucmVhc29uICE9PSAnc3RyaW5nJykgcmV0dXJuIG51bGxcclxuICBpZiAodHlwZW9mIHNyYy5hdCAhPT0gJ251bWJlcicgfHwgIU51bWJlci5pc0Zpbml0ZShzcmMuYXQpKSByZXR1cm4gbnVsbFxyXG4gIGNvbnN0IGJmID0gc3JjLmJmID09PSAnZ3JhbnQnIHx8IHNyYy5iZiA9PT0gJ3Jlc3RhcnQnIHx8IHNyYy5iZiA9PT0gJ3JlY29ubmVjdCcgPyBzcmMuYmYgOiAnZ3JhbnQnXHJcbiAgcmV0dXJuIHtcclxuICAgIGNoYXRJZDogc3JjLmNoYXRJZCxcclxuICAgIGF0OiBzcmMuYXQsXHJcbiAgICByZWFzb246IHNyYy5yZWFzb24sXHJcbiAgICBmcm9tTWlkOiB0eXBlb2Ygc3JjLmZyb21NaWQgPT09ICdzdHJpbmcnID8gc3JjLmZyb21NaWQgOiBudWxsLFxyXG4gICAgYmYsXHJcbiAgICBmcm9tQXQ6IG51bWJlck9yTnVsbChzcmMuZnJvbUF0KSxcclxuICAgIHRvQXQ6IG51bWJlck9yTnVsbChzcmMudG9BdCksXHJcbiAgfVxyXG59XHJcblxyXG4vKipcclxuICogXHU2MjUzXHU1RjAwXHU2RTM4XHU2ODA3XHU1QjU4XHU1MEE4XHVGRjFBXHU1NDJGXHU1MkE4XHU2NUY2XHU4RjdEXHU1MTY1IGN1cnNvcnMuanNvblx1RkYwQ1x1NTNEOFx1NjZGNFx1NTM3M1x1NjU3NFx1NEY1M1x1ODQzRFx1NzZEOFx1MzAwMlxyXG4gKiBAcGFyYW0gb3B0aW9ucyBcdTg5QzEgU3RvcmVPcHRpb25zXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NkUzOFx1NjgwN1x1NTFGQVx1NTNFM1x1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIG9wZW5DdXJzb3JzKG9wdGlvbnM6IFN0b3JlT3B0aW9ucyk6IEN1cnNvclN0b3JlIHtcclxuICBjb25zdCBmaWxlID0gam9pbihvcHRpb25zLmRhdGFEaXIsICdjdXJzb3JzLmpzb24nKVxyXG4gIGNvbnN0IGZhbGxiYWNrOiBDdXJzb3JGaWxlID0ge31cclxuICBjb25zdCByYXcgPSByZWFkSnNvbjxDdXJzb3JGaWxlPihmaWxlLCBmYWxsYmFjaylcclxuICBpZiAocmF3ID09PSBmYWxsYmFjayAmJiBleGlzdHNTeW5jKGZpbGUpKSBvcHRpb25zLmxvZz8ud2FybihgY3Vyc29ycy5qc29uIFx1OEJGQlx1NTNENlx1NTkzMVx1OEQyNVx1RkYwQ1x1NURGMlx1NjMwOVx1N0E3QVx1NkUzOFx1NjgwN1x1NTkwNFx1NzQwNlx1RkYxQSR7ZmlsZX1gKVxyXG5cclxuICAvKiogXHU1MTg1XHU1QjU4XHU3MEVEXHU2NTcwXHU2MzZFXHVGRjFBd29ya2VyIFx1NkJDRlx1OTg3NVx1OTBGRFx1ODk4MSBnZXRcdUZGMENcdTRFMERcdTc4QjBcdTc4QzFcdTc2RDhcdTMwMDIgKi9cclxuICBjb25zdCB0YWJsZSA9IG5ldyBNYXA8c3RyaW5nLCBDdXJzb3I+KClcclxuICBmb3IgKGNvbnN0IFtjaGF0SWQsIHZhbHVlXSBvZiBPYmplY3QuZW50cmllcyhyYXcgPz8ge30pKSB0YWJsZS5zZXQoY2hhdElkLCBub3JtYWxpemVDdXJzb3IodmFsdWUpKVxyXG5cclxuICAvKipcclxuICAgKiBcdTYyOEFcdTUxODVcdTVCNThcdTY1NzRcdTRGNTNcdTUxOTlcdTYyMTAgY3Vyc29ycy5qc29uXHVGRjA4XHU1MzlGXHU1QjUwXHU1MTk5XHVGRjA5XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gcGVyc2lzdCgpOiB2b2lkIHtcclxuICAgIGNvbnN0IG91dDogUmVjb3JkPHN0cmluZywgQ3Vyc29yPiA9IHt9XHJcbiAgICBmb3IgKGNvbnN0IFtjaGF0SWQsIGN1cnNvcl0gb2YgdGFibGUpIG91dFtjaGF0SWRdID0gY3Vyc29yXHJcbiAgICB3cml0ZUpzb24oZmlsZSwgb3V0KVxyXG4gIH1cclxuXHJcbiAgcmV0dXJuIHtcclxuICAgIGdldChjaGF0SWQ6IHN0cmluZyk6IEN1cnNvciB8IG51bGwge1xyXG4gICAgICByZXR1cm4gdGFibGUuZ2V0KGNoYXRJZCkgPz8gbnVsbFxyXG4gICAgfSxcclxuXHJcbiAgICBzZXQoY2hhdElkOiBzdHJpbmcsIGN1cnNvcjogQ3Vyc29yKTogdm9pZCB7XHJcbiAgICAgIHRhYmxlLnNldChjaGF0SWQsIG5vcm1hbGl6ZUN1cnNvcihjdXJzb3IpKVxyXG4gICAgICBwZXJzaXN0KClcclxuICAgIH0sXHJcblxyXG4gICAgcmVtb3ZlKGNoYXRJZDogc3RyaW5nKTogYm9vbGVhbiB7XHJcbiAgICAgIGlmICghdGFibGUuZGVsZXRlKGNoYXRJZCkpIHJldHVybiBmYWxzZVxyXG4gICAgICBwZXJzaXN0KClcclxuICAgICAgcmV0dXJuIHRydWVcclxuICAgIH0sXHJcblxyXG4gICAgbGlzdCgpOiBBcnJheTx7IGNoYXRJZDogc3RyaW5nIH0gJiBDdXJzb3I+IHtcclxuICAgICAgcmV0dXJuIFsuLi50YWJsZS5lbnRyaWVzKCldLm1hcCgoW2NoYXRJZCwgY3Vyc29yXSkgPT4gKHsgY2hhdElkLCAuLi5jdXJzb3IgfSkpLnNvcnQoKGEsIGIpID0+IGIubGFzdEF0IC0gYS5sYXN0QXQpXHJcbiAgICB9LFxyXG4gIH1cclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NjI1M1x1NUYwMFx1N0YzQVx1NTNFM1x1NUI1OFx1NTBBOFx1RkYxQVx1NTQyRlx1NTJBOFx1NjVGNlx1OEY3RFx1NTE2NSBnYXBzLmpzb25cdUZGMENcdThGRkRcdTUyQTBcdTUzNzNcdTY1NzRcdTRGNTNcdTg0M0RcdTc2RDhcdTMwMDJcclxuICogQHBhcmFtIG9wdGlvbnMgXHU4OUMxIFN0b3JlT3B0aW9uc1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTdGM0FcdTUzRTNcdTUxRkFcdTUzRTNcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBvcGVuR2FwcyhvcHRpb25zOiBTdG9yZU9wdGlvbnMpOiBHYXBTdG9yZSB7XHJcbiAgY29uc3QgZmlsZSA9IGpvaW4ob3B0aW9ucy5kYXRhRGlyLCAnZ2Fwcy5qc29uJylcclxuICBjb25zdCBmYWxsYmFjazogR2FwRmlsZSA9IHsgZ2FwczogW10gfVxyXG4gIGNvbnN0IHJhdyA9IHJlYWRKc29uPEdhcEZpbGU+KGZpbGUsIGZhbGxiYWNrKVxyXG4gIGlmIChyYXcgPT09IGZhbGxiYWNrICYmIGV4aXN0c1N5bmMoZmlsZSkpIG9wdGlvbnMubG9nPy53YXJuKGBnYXBzLmpzb24gXHU4QkZCXHU1M0Q2XHU1OTMxXHU4RDI1XHVGRjBDXHU1REYyXHU2MzA5XHU3QTdBXHU3RjNBXHU1M0UzXHU1OTA0XHU3NDA2XHVGRjFBJHtmaWxlfWApXHJcblxyXG4gIC8qKiBcdTUxODVcdTVCNThcdTkxQ0NcdTc2ODRcdTdGM0FcdTUzRTNcdTUyMTdcdTg4NjhcdUZGMDhcdTYzMDlcdThGRkRcdTUyQTBcdTk4N0FcdTVFOEZcdUZGMDlcdTMwMDIgKi9cclxuICBjb25zdCBpdGVtczogR2FwW10gPSBbXVxyXG4gIGlmIChBcnJheS5pc0FycmF5KHJhdz8uZ2FwcykpIHtcclxuICAgIGZvciAoY29uc3QgdmFsdWUgb2YgcmF3LmdhcHMpIHtcclxuICAgICAgY29uc3QgZ2FwID0gbm9ybWFsaXplR2FwKHZhbHVlKVxyXG4gICAgICBpZiAoZ2FwKSBpdGVtcy5wdXNoKGdhcClcclxuICAgIH1cclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NjI4QVx1NTE4NVx1NUI1OFx1NjU3NFx1NEY1M1x1NTE5OVx1NjIxMCBnYXBzLmpzb25cdUZGMDhcdTUzOUZcdTVCNTBcdTUxOTlcdUZGMDlcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBwZXJzaXN0KCk6IHZvaWQge1xyXG4gICAgd3JpdGVKc29uKGZpbGUsIHsgZ2FwczogaXRlbXMgfSlcclxuICB9XHJcblxyXG4gIHJldHVybiB7XHJcbiAgICByZWNvcmQoZ2FwOiBHYXApOiB2b2lkIHtcclxuICAgICAgY29uc3Qgbm9ybWFsaXplZCA9IG5vcm1hbGl6ZUdhcChnYXApXHJcbiAgICAgIGlmIChub3JtYWxpemVkID09PSBudWxsKSByZXR1cm5cclxuICAgICAgaXRlbXMucHVzaChub3JtYWxpemVkKVxyXG4gICAgICBwZXJzaXN0KClcclxuICAgIH0sXHJcblxyXG4gICAgY2xlYXIoY2hhdElkOiBzdHJpbmcpOiBudW1iZXIge1xyXG4gICAgICBsZXQgcmVtb3ZlZCA9IDBcclxuICAgICAgZm9yIChsZXQgaSA9IGl0ZW1zLmxlbmd0aCAtIDE7IGkgPj0gMDsgaSAtPSAxKSB7XHJcbiAgICAgICAgaWYgKGl0ZW1zW2ldPy5jaGF0SWQgIT09IGNoYXRJZCkgY29udGludWVcclxuICAgICAgICBpdGVtcy5zcGxpY2UoaSwgMSlcclxuICAgICAgICByZW1vdmVkICs9IDFcclxuICAgICAgfVxyXG4gICAgICBpZiAocmVtb3ZlZCA+IDApIHBlcnNpc3QoKVxyXG4gICAgICByZXR1cm4gcmVtb3ZlZFxyXG4gICAgfSxcclxuXHJcbiAgICBsaXN0KGNoYXRJZD86IHN0cmluZyk6IEdhcFtdIHtcclxuICAgICAgY29uc3Qgb3V0ID0gY2hhdElkID09PSB1bmRlZmluZWQgPyBbLi4uaXRlbXNdIDogaXRlbXMuZmlsdGVyKChnYXApID0+IGdhcC5jaGF0SWQgPT09IGNoYXRJZClcclxuICAgICAgcmV0dXJuIG91dC5zb3J0KChhLCBiKSA9PiBhLmF0IC0gYi5hdClcclxuICAgIH0sXHJcbiAgfVxyXG59XHJcbiIsICIvLyBMdW1hIFx1MDBCNyBmZWVkIFx1NUI1OFx1NTBBOFx1RkYxQVx1NjM4OFx1Njc0M1x1NEYxQVx1OEJERFx1NzY4NFx1NTE2OFx1OTFDRlx1NEU4Qlx1NEVGNlx1RkYwQ1x1NjMwOVx1NTkyOVx1NTIwNlx1NzI0NyBhcHBlbmQtb25seVx1RkYwOFx1NjcyQ1x1NUM0Mlx1NEUwRFx1NEY5RFx1OEQ1NiBEU0ggLyBPbmVCb3RcdUZGMDlcclxuLy9cclxuLy8gXHU4QkJFXHU4QkExXHU4OUMxXHUzMDBBUVEgXHU2RDg4XHU2MDZGXHU2M0E1XHU2NTM2XHU0RTBFXHU1QjU4XHU1MEE4XHU2NzNBXHU1MjM2XHUzMDBCXHUwMEE3XHU0RTA5XHVGRjFBXHJcbi8vICAgLSBcdTRFMDBcdTg4NENcdTRFMDBcdTY3NjEgSlNPTlx1RkYwQ1x1ODQzRFx1NTcyOCA8ZGF0YURpcj4vZmVlZC9ZWVlZLU1NLURELmpzb25sXHVGRjBDXHU2MzA5XHU1MTk5XHU1MTY1XHU2NUY2XHU1MjNCXHU1MjA2XHU3MjQ3XHVGRjFCXHJcbi8vICAgLSBcdTg0M0RcdTc2RDhcdTk4N0FcdTVFOEZcdTY2MkZcdTUyMzBcdThGQkVcdTk4N0FcdTVFOEZcdUZGMENcdThCRkJcdTUzRDZcdTdBRUZcdTRFMDBcdTVGOEJcdTYzMDkgYXQgXHU2MzkyXHU1RThGXHVGRjA4XHU1NkRFXHU4ODY1XHU0RjFBXHU2M0QyXHU1MTY1XHU2NkY0XHU2NUU5XHU3Njg0XHU2RDg4XHU2MDZGXHVGRjA5XHVGRjFCXHJcbi8vICAgLSBcdTVFNDJcdTdCNDkga2V5ID0gY2hhdElkICsgJyMnICsgKG1pZCB8fCBzZXEgfHwgc2hhMShhdHx1aWR8dGV4dCkpXHVGRjBDXHU1NkRFXHU4ODY1XHU0RTBFXHU1QjlFXHU2NUY2XHU2RDQxXHU1RkM1XHU3MTM2XHU5MUNEXHU1M0UwXHVGRjFCXHJcbi8vICAgLSBcdTUxODVcdTVCNThcdTdGMTNcdTUxQjJcdTYyNzlcdTkxQ0ZcdTUxOTlcdUZGMDgyMDBtcyBcdTYyMTYgNTAgXHU2NzYxXHVGRjA5XHVGRjBDZmx1c2ggXHU4RDIzXHU0RUZCXHU0RUE0XHU3RUQ5XHU1QkJGXHU0RTNCXHU3NTFGXHU1NDdEXHU1NDY4XHU2NzFGXHVGRjBDXHU0RTBEXHU2MzAyIHByb2Nlc3Mub24oJ2V4aXQnKVx1RkYxQlxyXG4vLyAgIC0gXHU1NDJGXHU1MkE4XHU2NUY2XHU3RUQ5XHUzMDBDXHU2Q0ExXHU2NzA5XHU2MzYyXHU4ODRDXHU3RUQzXHU1QzNFXHUzMDBEXHU3Njg0XHU1MjA2XHU3MjQ3XHU4ODY1XHU0RTAwXHU0RTJBICdcXG4nXHVGRjBDXHU5MDdGXHU1MTREXHU1RDI5XHU2RTgzXHU3NTU5XHU0RTBCXHU3Njg0XHU1MzRBXHU4ODRDXHU1NDFFXHU2Mzg5XHU5MUNEXHU1NDJGXHU1NDBFXHU3Njg0XHU3QjJDXHU0RTAwXHU2NzYxXHU4QkIwXHU1RjU1XHVGRjFCXHJcbi8vICAgLSBcdTUzNTVcdThGREJcdTdBMEJcdTUxOTlcdTUwNDdcdThCQkVcdUZGMUFcdTU5MUFcdTVCOUVcdTRGOEJcdTRGMUFcdTY0OUVcdTVFNDJcdTdCNDlcdTdEMjJcdTVGMTVcdUZGMENcdTY3MkNcdTVDNDJcdTRFMERcdTUwNUFcdTUyMDZcdTVFMDNcdTVGMEZcdTMwMDJcclxuXHJcbmltcG9ydCB7IGNyZWF0ZUhhc2ggfSBmcm9tICdub2RlOmNyeXB0bydcclxuaW1wb3J0IHtcclxuICBjbG9zZVN5bmMsXHJcbiAgbWtkaXJTeW5jLFxyXG4gIG9wZW5TeW5jLFxyXG4gIHJlYWRGaWxlU3luYyxcclxuICByZWFkZGlyU3luYyxcclxuICByZWFkU3luYyxcclxuICByZW5hbWVTeW5jLFxyXG4gIHN0YXRTeW5jLFxyXG4gIHVubGlua1N5bmMsXHJcbiAgd3JpdGVGaWxlU3luYyxcclxuICB3cml0ZVN5bmMsXHJcbn0gZnJvbSAnbm9kZTpmcydcclxuaW1wb3J0IHsgYXBwZW5kRmlsZSB9IGZyb20gJ25vZGU6ZnMvcHJvbWlzZXMnXHJcbmltcG9ydCB7IGpvaW4gfSBmcm9tICdub2RlOnBhdGgnXHJcblxyXG5pbXBvcnQgdHlwZSB7IExvZ1NpbmsgfSBmcm9tICcuLi9jb3JlL2xvZ2dlci5qcydcclxuaW1wb3J0IHR5cGUgeyBGZWVkUmVjb3JkIH0gZnJvbSAnLi90eXBlcy5qcydcclxuXHJcbi8qKiBcdTY1RTVcdTUyMDZcdTcyNDdcdTY1ODdcdTRFRjZcdTU0MERcdUZGMUFmZWVkL1lZWVktTU0tREQuanNvbmxcdTMwMDIgKi9cclxuY29uc3QgU0hBUkRfUEFUVEVSTiA9IC9eXFxkezR9LVxcZHsyfS1cXGR7Mn1cXC5qc29ubCQvXHJcblxyXG4vKiogXHU1NDJGXHU1MkE4XHU2NUY2XHU5MUNEXHU1RUZBXHU1RTQyXHU3QjQ5XHU3RDIyXHU1RjE1XHU1NkRFXHU2NTNFXHU3Njg0XHU2NzAwXHU4RkQxXHU1OTI5XHU2NTcwXHUzMDAyICovXHJcbmNvbnN0IElOREVYX0RBWVMgPSAyXHJcblxyXG4vKiogXHU4QkZCXHU1M0Q2XHU2NUY2XHU3QjVCXHU5MDA5XHU3NTI4XHU3Njg0XHU0RTAwXHU3RUM0XHU2NzYxXHU0RUY2XHVGRjA4XHU1MTY4XHU5MEU4XHU1M0VGXHU5MDA5XHVGRjBDXHU5MEZEXHU3RUQ5XHU1QzMxXHU2NjJGXHU0RUE0XHU5NkM2XHVGRjA5XHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgUmVhZE9wdGlvbnMge1xyXG4gIC8qKiBcdThENzdcdTU5Q0JcdTRFOEJcdTRFRjZcdTY1RjZcdTk1RjRcdUZGMDhcdTU0MkJcdUZGMDlcdTMwMDIgKi9cclxuICBmcm9tQXQ/OiBudW1iZXJcclxuICAvKiogXHU3RUQzXHU2NzVGXHU0RThCXHU0RUY2XHU2NUY2XHU5NUY0XHVGRjA4XHU1NDJCXHVGRjA5XHUzMDAyICovXHJcbiAgdG9BdD86IG51bWJlclxyXG4gIC8qKiBcdTUzRUFcdTUzRDZcdTYzMDkgYXQgXHU1MzQ3XHU1RThGXHU1NDBFXHU3Njg0XHU2NzAwXHU1NDBFIGxpbWl0IFx1Njc2MVx1RkYwOFx1NTM3M1x1MzAwQ1x1NjcwMFx1OEZEMSBOIFx1Njc2MVx1MzAwRFx1RkYwOVx1MzAwMiAqL1xyXG4gIGxpbWl0PzogbnVtYmVyXHJcbn1cclxuXHJcbi8qKiBmZWVkIFx1NTFGQVx1NTNFM1x1RkYxQVx1NTE5OVx1NTE2NVx1MzAwMVx1OEJGQlx1NTNENlx1MzAwMVx1NjRBNFx1NTZERVx1NTg5M1x1Nzg5MVx1MzAwMVx1NTIzN1x1NzZEOFx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIEZlZWQge1xyXG4gIC8qKiBcdTVCOUVcdTY1RjZcdThERUZcdTVGODRcdUZGMUFcdTUzQkJcdTkxQ0RcdTU0MEVcdThGREJcdTdGMTNcdTUxQjJcdUZGMENcdThGRDRcdTU2REVcdTY1QjBcdTU4OUVcdTY3NjFcdTY1NzBcdUZGMDhcdTVFNDJcdTdCNDlcdTU0N0RcdTRFMkRcdTRFMERcdThCQTFcdUZGMDlcdTMwMDIgKi9cclxuICBhcHBlbmQocmVjczogRmVlZFJlY29yZFtdKTogbnVtYmVyXHJcbiAgLyoqIFx1NTZERVx1ODg2NVx1OERFRlx1NUY4NFx1RkYxQVx1NTQwQ1x1NEUwQVx1RkYwQ1x1OEJFRFx1NEU0OVx1NEUwQVx1NUYzQVx1OEMwM1x1MzAwQ1x1NURGMlx1N0VDRlx1NjcwOVx1NUMzMVx1OERGM1x1OEZDN1x1MzAwRFx1MzAwMiAqL1xyXG4gIGFwcGVuZElmQWJzZW50KHJlY3M6IEZlZWRSZWNvcmRbXSk6IG51bWJlclxyXG4gIC8qKiBcdTYzMDlcdTRGMUFcdThCRERcdThCRkJcdTUzRDZcdUZGMUFcdTUzRUFcdTYzMDkgY2hhdElkIFx1OEZDN1x1NkVFNFx1RkYwQ1x1OEY5M1x1NTFGQVx1NEUwMFx1NUY4Qlx1NjMwOSBhdCBcdTUzNDdcdTVFOEZcdTMwMDIgKi9cclxuICByZWFkKGNoYXRJZDogc3RyaW5nLCBvcHRzPzogUmVhZE9wdGlvbnMpOiBGZWVkUmVjb3JkW11cclxuICAvKiogXHU2NEE0XHU1NkRFXHU1ODkzXHU3ODkxXHVGRjFBXHU2MjhBXHU4QkU1XHU0RjFBXHU4QkREXHU4QkU1IG1pZCBcdTc2ODRcdTg4NENcdTY1MzlcdTYyMTAgcmVjYWxsZWQ6dHJ1ZVx1RkYwQ1x1NTM5Rlx1NjU4N1x1NEZERFx1NzU1OVx1RkYxQlx1NjI3RVx1NEUwRFx1NTIzMFx1OEZENFx1NTZERSBmYWxzZVx1MzAwMiAqL1xyXG4gIG1hcmtSZWNhbGxlZChjaGF0SWQ6IHN0cmluZywgbWlkOiBzdHJpbmcpOiBib29sZWFuXHJcbiAgLyoqIFx1NjMwOVx1NEYxQVx1OEJERFx1NkUwNVx1OTY2NFx1RkYxQVx1OTFDRFx1NTE5OVx1NjVFNVx1NTIwNlx1NzI0N1x1NTI1NFx1OTY2NFx1OEJFNVx1NEYxQVx1OEJERFx1NzY4NFx1ODg0Q1x1RkYwOFx1NTE0OFx1NTE5OVx1NEUzNFx1NjVGNlx1NjU4N1x1NEVGNlx1NTE4RFx1NjUzOVx1NTQwRFx1RkYwOVx1RkYwQ1x1OEZENFx1NTZERVx1NTIyMFx1OTY2NFx1Njc2MVx1NjU3MFx1MzAwMiAqL1xyXG4gIHJlbW92ZUNoYXQoY2hhdElkOiBzdHJpbmcpOiBQcm9taXNlPG51bWJlcj5cclxuICAvKiogXHU2MjhBXHU3RjEzXHU1MUIyXHU1MTY4XHU5MEU4XHU4NDNEXHU3NkQ4XHVGRjA4XHU1RTc2XHU1M0QxXHU4QzAzXHU3NTI4XHU4MUVBXHU1MkE4XHU2MzkyXHU5NjFGXHVGRjBDXHU3QjQ5XHU3Njg0XHU2NjJGXHU5NjFGXHU1MjE3XHU1QzNFXHVGRjA5XHUzMDAyICovXHJcbiAgZmx1c2goKTogUHJvbWlzZTx2b2lkPlxyXG4gIC8qKiBcdThGRDBcdTg4NENcdTY1RjZcdTRGNTNcdTY4QzBcdTY1NzBcdTVCNTdcdUZGMUFcdThCRkJcdTUzRDZcdTkwNDdcdTUyMzBcdTc2ODRcdTU3NEZcdTg4NENcdTY1NzBcdTMwMDFcdTY3MkFcdTg0M0RcdTc2RDhcdTY3NjFcdTY1NzBcdTMwMDFcdTY1RTVcdTUyMDZcdTcyNDdcdTRFMkFcdTY1NzBcdTMwMDIgKi9cclxuICBzdGF0cygpOiB7IGJhZExpbmVzOiBudW1iZXI7IGJ1ZmZlcmVkOiBudW1iZXI7IGZpbGVzOiBudW1iZXIgfVxyXG4gIC8qKiBcdTUwNUNcdTVCOUFcdTY1RjZcdTU2NjhcdTVFNzZcdTVGM0FcdTUyMzYgZmx1c2hcdUZGMENcdTRFNEJcdTU0MEVcdTRFMERcdTUxOERcdTUxOTlcdTc2RDhcdTMwMDIgKi9cclxuICBjbG9zZSgpOiBQcm9taXNlPHZvaWQ+XHJcbn1cclxuXHJcbi8qKiBcdTYyNTNcdTVGMDAgZmVlZCBcdTk3MDBcdTg5ODFcdTc2ODRcdTRGOURcdThENTZcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBPcGVuRmVlZE9wdGlvbnMge1xyXG4gIC8qKiBcdTYzRDJcdTRFRjZcdTY1NzBcdTYzNkVcdTY4MzlcdTc2RUVcdTVGNTVcdUZGMUJcdTY1RTVcdTUyMDZcdTcyNDdcdTVCOUVcdTk2NDVcdTg0M0RcdTU3MjggPGRhdGFEaXI+L2ZlZWQvIFx1NEUwQlx1MzAwMiAqL1xyXG4gIGRhdGFEaXI6IHN0cmluZ1xyXG4gIC8qKiBcdTUzRDZcdTVGNTNcdTUyNERcdTY1RjZcdTUyM0JcdUZGMENcdTlFRDhcdThCQTQgRGF0ZS5ub3dcdUZGMUJcdTZENEJcdThCRDVcdTZDRThcdTUxNjVcdTUwNDdcdTY1RjZcdTk0OUZcdUZGMDhcdTUyMDZcdTcyNDdcdTY1RTVcdTY3MUZcdTMwMDFcdTRGRERcdTc1NTlcdTY3MUZcdTkwRkRcdTk3NjBcdTVCODNcdUZGMDlcdTMwMDIgKi9cclxuICBub3c/OiAoKSA9PiBudW1iZXJcclxuICAvKiogXHU1QjlBXHU2NUY2XHU1MjM3XHU3NkQ4XHU5NUY0XHU5Njk0XHVGRjA4bXNcdUZGMDlcdUZGMENcdTlFRDhcdThCQTQgMjAwXHUzMDAyICovXHJcbiAgZmx1c2hJbnRlcnZhbE1zPzogbnVtYmVyXHJcbiAgLyoqIFx1N0YxM1x1NTFCMlx1NTIzMFx1NTkxQVx1NUMxMVx1Njc2MVx1N0FDQlx1NTM3M1x1NTIzN1x1NzZEOFx1RkYwQ1x1OUVEOFx1OEJBNCA1MFx1MzAwMiAqL1xyXG4gIGZsdXNoVGhyZXNob2xkPzogbnVtYmVyXHJcbiAgLyoqIFx1NjVFNVx1NTIwNlx1NzI0N1x1NEZERFx1NzU1OVx1NTkyOVx1NjU3MFx1RkYwQ1x1OUVEOFx1OEJBNCAzMFx1RkYxQlx1OEQ4NVx1NjcxRlx1NTcyOFx1NTQyRlx1NTJBOFx1NTQ4Q1x1OERFOFx1NTkyOVx1NjVGNlx1NTIyMFx1OTY2NFx1MzAwMiAqL1xyXG4gIHJldGVudGlvbkRheXM/OiBudW1iZXJcclxuICAvKiogXHU2NUU1XHU1RkQ3XHU1MUZBXHU1M0UzXHVGRjFBXHU1MjM3XHU3NkQ4XHU1OTMxXHU4RDI1XHUzMDAxXHU2RTA1XHU3NDA2XHU1OTMxXHU4RDI1XHU2NUY2XHU1NDRBXHU4QjY2XHUzMDAyICovXHJcbiAgbG9nPzogTG9nU2lua1xyXG59XHJcblxyXG4vKiogXHU3RjEzXHU1MUIyXHU5MUNDXHU3Njg0XHU0RTAwXHU2NzYxXHVGRjFBXHU1RTI2XHU0RTBBXHU1MTk5XHU1MTY1XHU1RjUzXHU1OTI5XHVGRjBDXHU0RkREXHU4QkMxXHU4REU4XHU1OTI5IGZsdXNoIFx1NEVDRFx1ODBGRFx1NTIwNlx1NTIzMFx1NkI2M1x1Nzg2RVx1NTIwNlx1NzI0N1x1MzAwMiAqL1xyXG5pbnRlcmZhY2UgUGVuZGluZyB7XHJcbiAgcmVjOiBGZWVkUmVjb3JkXHJcbiAgZGF5OiBzdHJpbmdcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NUU0Mlx1N0I0OVx1OTUyRVx1RkYxQWNoYXRJZCArICcjJyArIChtaWQgfHwgc2VxIHx8IHNoYTEoYXR8dWlkfHRleHQpKVx1MzAwMlxyXG4gKiBcdTRFMDlcdTdFQTdcdTU2REVcdTkwMDBcdTRGRERcdThCQzFcdTMwMENtaWQgXHU3RjNBXHU1OTMxXHU5MDAwIHNlcVx1RkYwQ1x1NEUyNFx1ODAwNVx1OTBGRFx1N0YzQVx1NTkzMVx1OTAwMFx1NTE4NVx1NUJCOVx1NTRDOFx1NUUwQ1x1MzAwRFx1MzAwMlxyXG4gKiBAcGFyYW0gcmVjIGZlZWQgXHU4QkIwXHU1RjU1XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NUU0Mlx1N0I0OVx1OTUyRVx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIGlkZW1wb3RlbmN5S2V5KHJlYzogRmVlZFJlY29yZCk6IHN0cmluZyB7XHJcbiAgY29uc3QgaWQgPVxyXG4gICAgcmVjLm1pZCB8fFxyXG4gICAgKHJlYy5zZXEgIT09IG51bGwgPyBTdHJpbmcocmVjLnNlcSkgOiBjcmVhdGVIYXNoKCdzaGExJykudXBkYXRlKGAke3JlYy5hdH18JHtyZWMudWlkfXwke3JlYy50ZXh0fWApLmRpZ2VzdCgnaGV4JykpXHJcbiAgcmV0dXJuIGAke3JlYy5jaGF0SWR9IyR7aWR9YFxyXG59XHJcblxyXG4vKipcclxuICogXHU2MjhBXHU2QkVCXHU3OUQyXHU2NUY2XHU5NUY0XHU2MjMzXHU2ODNDXHU1RjBGXHU1MzE2XHU2MjEwXHU2NzJDXHU1NzMwXHU2NUU1XHU2NzFGXHVGRjA4eXl5eS1NTS1kZFx1RkYwOVx1RkYwQ1x1NTIwNlx1NzI0N1x1NjU4N1x1NEVGNlx1NTQwRFx1NzUyOFx1MzAwMlxyXG4gKiBAcGFyYW0gdHMgXHU2QkVCXHU3OUQyXHU2NUY2XHU5NUY0XHU2MjMzXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NjcyQ1x1NTczMFx1NjVFNVx1NjcxRlx1NUI1N1x1N0IyNlx1NEUzMlx1MzAwMlxyXG4gKi9cclxuZnVuY3Rpb24gZGF5S2V5KHRzOiBudW1iZXIpOiBzdHJpbmcge1xyXG4gIGNvbnN0IGQgPSBuZXcgRGF0ZSh0cylcclxuICBjb25zdCBwYWQgPSAobjogbnVtYmVyKTogc3RyaW5nID0+IFN0cmluZyhuKS5wYWRTdGFydCgyLCAnMCcpXHJcbiAgcmV0dXJuIGAke2QuZ2V0RnVsbFllYXIoKX0tJHtwYWQoZC5nZXRNb250aCgpICsgMSl9LSR7cGFkKGQuZ2V0RGF0ZSgpKX1gXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTg5RTNcdTY3OTBcdTRFMDBcdTg4NEMgSlNPTkxcdUZGMUJcdTdBN0FcdTg4NENcdThGRDRcdTU2REUgbnVsbCBcdTRFMTRcdTRFMERcdTdCOTdcdTU3NEZcdTg4NENcdUZGMENcdTdFRDNcdTY3ODRcdTRFMERcdTVCRjlcdThGRDRcdTU2REUgbnVsbCBcdTRFMTRcdTdCOTdcdTU3NEZcdTg4NENcdTMwMDJcclxuICogQHBhcmFtIGxpbmUgXHU0RTAwXHU4ODRDXHU1MzlGXHU2NTg3XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1OEJCMFx1NUY1NVx1NjIxNiBudWxsXHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiBwYXJzZUxpbmUobGluZTogc3RyaW5nKTogRmVlZFJlY29yZCB8IG51bGwge1xyXG4gIGlmIChsaW5lLnRyaW0oKSA9PT0gJycpIHJldHVybiBudWxsXHJcbiAgdHJ5IHtcclxuICAgIGNvbnN0IHZhbHVlID0gSlNPTi5wYXJzZShsaW5lKSBhcyBGZWVkUmVjb3JkXHJcbiAgICBpZiAodmFsdWUgJiYgdHlwZW9mIHZhbHVlLmNoYXRJZCA9PT0gJ3N0cmluZycgJiYgdHlwZW9mIHZhbHVlLmF0ID09PSAnbnVtYmVyJykgcmV0dXJuIHZhbHVlXHJcbiAgfSBjYXRjaCB7XHJcbiAgICAvLyBcdTUzNEFcdTg4NENcdTUxOTlcdTUxNjVcdTY2MkZcdTVEMjlcdTZFODNcdTU0MEVcdTc2ODRcdTZCNjNcdTVFMzhcdTczQjBcdThDNjFcdUZGMENcdTRFQTRcdTdFRDlcdThDMDNcdTc1MjhcdTY1QjlcdThCQTFcdTY1NzBcclxuICB9XHJcbiAgcmV0dXJuIG51bGxcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NjI1M1x1NUYwMCBmZWVkXHVGRjFBXHU3ODZFXHU0RkREXHU3NkVFXHU1RjU1XHU1QjU4XHU1NzI4XHUzMDAxXHU2RTA1XHU3NDA2XHU4RDg1XHU2NzFGXHU1MjA2XHU3MjQ3XHUzMDAxXHU5MUNEXHU2NTNFXHU2NzAwXHU4RkQxXHU0RTI0XHU1OTI5XHU5MUNEXHU1RUZBXHU1RTQyXHU3QjQ5XHU3RDIyXHU1RjE1XHUzMDAyXHJcbiAqIEBwYXJhbSBvcHRpb25zIFx1ODlDMSBPcGVuRmVlZE9wdGlvbnNcdTMwMDJcclxuICogQHJldHVybnMgZmVlZCBcdTUxRkFcdTUzRTNcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBvcGVuRmVlZChvcHRpb25zOiBPcGVuRmVlZE9wdGlvbnMpOiBGZWVkIHtcclxuICBjb25zdCBub3cgPSBvcHRpb25zLm5vdyA/PyBEYXRlLm5vd1xyXG4gIGNvbnN0IGZsdXNoSW50ZXJ2YWxNcyA9IG9wdGlvbnMuZmx1c2hJbnRlcnZhbE1zID8/IDIwMFxyXG4gIGNvbnN0IGZsdXNoVGhyZXNob2xkID0gb3B0aW9ucy5mbHVzaFRocmVzaG9sZCA/PyA1MFxyXG4gIGNvbnN0IHJldGVudGlvbkRheXMgPSBNYXRoLm1heCgxLCBvcHRpb25zLnJldGVudGlvbkRheXMgPz8gMzApXHJcbiAgY29uc3QgbG9nID0gb3B0aW9ucy5sb2dcclxuICBjb25zdCBmZWVkRGlyID0gam9pbihvcHRpb25zLmRhdGFEaXIsICdmZWVkJylcclxuICBta2RpclN5bmMoZmVlZERpciwgeyByZWN1cnNpdmU6IHRydWUgfSlcclxuXHJcbiAgLyoqIFx1NUU0Mlx1N0I0OVx1N0QyMlx1NUYxNVx1RkYxQVx1NTNFQVx1NEZERFx1NzU1OVx1NjcwMFx1OEZEMVx1NEUyNFx1NTkyOVx1NzY4NCBrZXlcdUZGMENcdTU0MkZcdTUyQThcdTY1RjZcdTkxQ0RcdTY1M0VcdTkxQ0RcdTVFRkFcdTMwMDIgKi9cclxuICBjb25zdCBpbmRleCA9IG5ldyBTZXQ8c3RyaW5nPigpXHJcbiAgLyoqIFx1NUY4NVx1NTE5OVx1N0YxM1x1NTFCMlx1MzAwMiAqL1xyXG4gIGNvbnN0IGJ1ZmZlcjogUGVuZGluZ1tdID0gW11cclxuICAvKiogXHU2QjYzXHU1NzI4XHU1MTk5XHU1MTY1XHU3OEMxXHU3NkQ4XHU3Njg0XHU0RTAwXHU2Mjc5XHVGRjA4XHU4QkZCXHU1M0Q2XHU2NUY2XHU4OTgxXHU1NDA4XHU1RTc2XHVGRjBDXHU5MDdGXHU1MTREXHU1MjFBIGZsdXNoIFx1NUMzMVx1MzAwQ1x1NkQ4OFx1NTkzMVx1MzAwRFx1RkYwOVx1MzAwMiAqL1xyXG4gIGNvbnN0IGluZmxpZ2h0OiBGZWVkUmVjb3JkW10gPSBbXVxyXG4gIC8qKiBcdThCRkJcdTUzRDZcdTY1RjZcdTkwNDdcdTUyMzBcdTc2ODRcdTU3NEZcdTg4NENcdUZGMDhmaWxlI2xpbmUgXHU1M0JCXHU5MUNEXHVGRjBDXHU5MUNEXHU1OTBEIHJlYWQgXHU0RTBEXHU5MUNEXHU1OTBEXHU4QkExXHU2NTcwXHVGRjA5XHUzMDAyICovXHJcbiAgY29uc3QgYmFkS2V5cyA9IG5ldyBTZXQ8c3RyaW5nPigpXHJcbiAgLyoqIFx1NTE5OVx1NTE2NVx1OTAxNFx1NEUyRFx1ODhBQlx1NjRBNFx1NTZERVx1NzY4NFx1OEJCMFx1NUY1NVx1RkYwQ1x1N0I0OVx1OEZEOVx1NjI3OVx1NTE5OVx1NUI4Q1x1NTE4RFx1ODg2NVx1NTg5M1x1Nzg5MVx1MzAwMiAqL1xyXG4gIGNvbnN0IHBlbmRpbmdSZWNhbGwgPSBuZXcgTWFwPHN0cmluZywgeyBjaGF0SWQ6IHN0cmluZzsgbWlkOiBzdHJpbmcgfT4oKVxyXG4gIC8qKiBcdTUxOTlcdTc2RDhcdTk2MUZcdTUyMTdcdUZGMUFcdTYyNDBcdTY3MDlcdTYyNzlcdTZCMjFcdTRFMzJcdTg4NENcdTYyNjdcdTg4NENcdUZGMENcdTRGRERcdThCQzFcdTg0M0RcdTc2RDhcdTk4N0FcdTVFOEZcdTMwMDIgKi9cclxuICBsZXQgd3JpdGluZzogUHJvbWlzZTx2b2lkPiA9IFByb21pc2UucmVzb2x2ZSgpXHJcbiAgLyoqIFx1NUI5QVx1NjVGNlx1NTIzN1x1NzZEOFx1NTNFNVx1NjdDNFx1MzAwMiAqL1xyXG4gIGxldCB0aW1lcjogUmV0dXJuVHlwZTx0eXBlb2Ygc2V0VGltZW91dD4gfCBudWxsID0gbnVsbFxyXG4gIGxldCBjbG9zZWQgPSBmYWxzZVxyXG5cclxuICAvKipcclxuICAgKiBcdTUyMTdcdTUxRkFcdTVGNTNcdTUyNERcdTYyNDBcdTY3MDlcdTY1RTVcdTUyMDZcdTcyNDdcdTY1ODdcdTRFRjZcdTU0MERcdUZGMDhcdTUzNDdcdTVFOEYgPSBcdTY1RjZcdTk1RjRcdTUzNDdcdTVFOEZcdUZGMDlcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY1ODdcdTRFRjZcdTU0MERcdTY1NzBcdTdFQzRcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBzaGFyZE5hbWVzKCk6IHN0cmluZ1tdIHtcclxuICAgIHRyeSB7XHJcbiAgICAgIHJldHVybiByZWFkZGlyU3luYyhmZWVkRGlyKVxyXG4gICAgICAgIC5maWx0ZXIoKG5hbWUpID0+IFNIQVJEX1BBVFRFUk4udGVzdChuYW1lKSlcclxuICAgICAgICAuc29ydCgpXHJcbiAgICB9IGNhdGNoIHtcclxuICAgICAgcmV0dXJuIFtdXHJcbiAgICB9XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdThCRkJcdTRFMDBcdTRFMkFcdTY1RTVcdTUyMDZcdTcyNDdcdTc2ODRcdTUxNjhcdTkwRThcdTg4NENcdUZGMDhcdThCRkJcdTRFMERcdTUyMzBcdTVDMzFcdTVGNTNcdTdBN0FcdTY1ODdcdTRFRjZcdUZGMDlcdTMwMDJcclxuICAgKiBAcGFyYW0gbmFtZSBcdTUyMDZcdTcyNDdcdTY1ODdcdTRFRjZcdTU0MERcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTg4NENcdTY1NzBcdTdFQzRcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiByZWFkU2hhcmQobmFtZTogc3RyaW5nKTogc3RyaW5nW10ge1xyXG4gICAgdHJ5IHtcclxuICAgICAgcmV0dXJuIHJlYWRGaWxlU3luYyhqb2luKGZlZWREaXIsIG5hbWUpLCAndXRmOCcpLnNwbGl0KCdcXG4nKVxyXG4gICAgfSBjYXRjaCB7XHJcbiAgICAgIHJldHVybiBbXVxyXG4gICAgfVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU0RkREXHU4QkMxXHU1MjA2XHU3MjQ3XHU0RUU1XHU2MzYyXHU4ODRDXHU3RUQzXHU1QzNFXHVGRjFBXHU1RDI5XHU2RTgzXHU1M0VGXHU4MEZEXHU3NTU5XHU0RTBCXHU2Q0ExXHU2NzA5XHU2MzYyXHU4ODRDXHU3Njg0XHU1MzRBXHU4ODRDXHVGRjBDXHU5MUNEXHU1NDJGXHU1NDBFXHU2NUIwXHU4QkIwXHU1RjU1XHU0RjFBXHU3NkY0XHU2M0E1XHU3Qzk4XHU1NzI4XHU1QjgzXHU1NDBFXHU5NzYyXHVGRjBDXHJcbiAgICogXHU4RkRFXHU1RTI2XHU2MjhBXHU5MUNEXHU1NDJGXHU1NDBFXHU3Njg0XHU3QjJDXHU0RTAwXHU2NzYxXHU0RTVGXHU1M0Q4XHU2MjEwXHU1NzRGXHU4ODRDXHU4MDBDXHU2QzM4XHU0RTQ1XHU0RTIyXHU1OTMxXHUzMDAyXHU4RkQ5XHU5MUNDXHU1M0VBXHU4ODY1XHU0RTAwXHU0RTJBICdcXG4nXHVGRjBDXHU0RTBEXHU2NTM5XHU1MkE4XHU0RUZCXHU0RjU1XHU1REYyXHU2NzA5XHU1MTg1XHU1QkI5XHUzMDAyXHJcbiAgICogQHBhcmFtIG5hbWUgXHU1MjA2XHU3MjQ3XHU2NTg3XHU0RUY2XHU1NDBEXHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gZW5zdXJlVHJhaWxpbmdOZXdsaW5lKG5hbWU6IHN0cmluZyk6IHZvaWQge1xyXG4gICAgY29uc3QgcGF0aCA9IGpvaW4oZmVlZERpciwgbmFtZSlcclxuICAgIGxldCBmZDogbnVtYmVyIHwgbnVsbCA9IG51bGxcclxuICAgIHRyeSB7XHJcbiAgICAgIGNvbnN0IHNpemUgPSBzdGF0U3luYyhwYXRoKS5zaXplXHJcbiAgICAgIGlmIChzaXplID09PSAwKSByZXR1cm5cclxuICAgICAgZmQgPSBvcGVuU3luYyhwYXRoLCAncisnKVxyXG4gICAgICBjb25zdCBsYXN0ID0gQnVmZmVyLmFsbG9jKDEpXHJcbiAgICAgIHJlYWRTeW5jKGZkLCBsYXN0LCAwLCAxLCBzaXplIC0gMSlcclxuICAgICAgaWYgKGxhc3RbMF0gPT09IDB4MGEpIHJldHVyblxyXG4gICAgICB3cml0ZVN5bmMoZmQsICdcXG4nLCBzaXplKVxyXG4gICAgICBsb2c/Lndhcm4oYGZlZWQgXHU1MjA2XHU3MjQ3ICR7bmFtZX0gXHU2NzJCXHU1QzNFXHU3RjNBXHU2MzYyXHU4ODRDXHVGRjA4XHU3NTkxXHU0RjNDXHU1RDI5XHU2RTgzXHU1MzRBXHU4ODRDXHVGRjA5XHVGRjBDXHU1REYyXHU4ODY1XHU2MzYyXHU4ODRDXHU5Njk0XHU3OUJCXHVGRjBDXHU4QkZCXHU1M0Q2XHU2NUY2XHU0RjFBXHU4REYzXHU4RkM3XHU4QkU1XHU4ODRDYClcclxuICAgIH0gY2F0Y2ggKGVycikge1xyXG4gICAgICBsb2c/Lndhcm4oYGZlZWQgXHU1MjA2XHU3MjQ3XHU4ODY1XHU2MzYyXHU4ODRDXHU1OTMxXHU4RDI1XHVGRjFBJHtuYW1lfSAke2VyciBpbnN0YW5jZW9mIEVycm9yID8gZXJyLm1lc3NhZ2UgOiBTdHJpbmcoZXJyKX1gKVxyXG4gICAgfSBmaW5hbGx5IHtcclxuICAgICAgaWYgKGZkICE9PSBudWxsKSBjbG9zZVN5bmMoZmQpXHJcbiAgICB9XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTUyMjBcdTk2NjRcdThEODVcdThGQzdcdTRGRERcdTc1NTlcdTY3MUZcdTc2ODRcdTY1RTVcdTUyMDZcdTcyNDdcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBjbGVhbnVwKCk6IHZvaWQge1xyXG4gICAgY29uc3Qga2VlcCA9IG5ldyBTZXQ8c3RyaW5nPigpXHJcbiAgICBmb3IgKGxldCBpID0gMDsgaSA8IHJldGVudGlvbkRheXM7IGkgKz0gMSkga2VlcC5hZGQoZGF5S2V5KG5vdygpIC0gaSAqIDg2XzQwMF8wMDApKVxyXG4gICAgZm9yIChjb25zdCBuYW1lIG9mIHNoYXJkTmFtZXMoKSkge1xyXG4gICAgICBpZiAoa2VlcC5oYXMobmFtZS5zbGljZSgwLCAxMCkpKSBjb250aW51ZVxyXG4gICAgICB0cnkge1xyXG4gICAgICAgIHVubGlua1N5bmMoam9pbihmZWVkRGlyLCBuYW1lKSlcclxuICAgICAgfSBjYXRjaCB7XHJcbiAgICAgICAgbG9nPy53YXJuKGBmZWVkIFx1NTIwNlx1NzI0N1x1NTIyMFx1OTY2NFx1NTkzMVx1OEQyNVx1RkYwQ1x1NEZERFx1NzU1OVx1RkYxQSR7bmFtZX1gKVxyXG4gICAgICB9XHJcbiAgICB9XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTkxQ0RcdTY1M0VcdTY3MDBcdThGRDFcdTRFMjRcdTU5MjlcdTc2ODRcdTUyMDZcdTcyNDdcdUZGMENcdTkxQ0RcdTVFRkFcdTVFNDJcdTdCNDlcdTdEMjJcdTVGMTVcdUZGMDhcdTU3NEZcdTg4NENcdThERjNcdThGQzdcdUZGMENcdTRFMERcdTU0NEFcdThCNjZcdTUyMzdcdTVDNEZcdUZGMDlcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiByZWJ1aWxkSW5kZXgoKTogdm9pZCB7XHJcbiAgICBjb25zdCByZWNlbnQgPSBuZXcgU2V0PHN0cmluZz4oKVxyXG4gICAgZm9yIChsZXQgaSA9IDA7IGkgPCBJTkRFWF9EQVlTOyBpICs9IDEpIHJlY2VudC5hZGQoZGF5S2V5KG5vdygpIC0gaSAqIDg2XzQwMF8wMDApKVxyXG4gICAgZm9yIChjb25zdCBuYW1lIG9mIHNoYXJkTmFtZXMoKSkge1xyXG4gICAgICBpZiAoIXJlY2VudC5oYXMobmFtZS5zbGljZSgwLCAxMCkpKSBjb250aW51ZVxyXG4gICAgICBmb3IgKGNvbnN0IGxpbmUgb2YgcmVhZFNoYXJkKG5hbWUpKSB7XHJcbiAgICAgICAgY29uc3QgcmVjID0gcGFyc2VMaW5lKGxpbmUpXHJcbiAgICAgICAgaWYgKHJlYykgaW5kZXguYWRkKGlkZW1wb3RlbmN5S2V5KHJlYykpXHJcbiAgICAgIH1cclxuICAgIH1cclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NTcyOFx1NjVFNVx1NTIwNlx1NzI0N1x1OTFDQ1x1NjI3RVx1NTIzMFx1NjdEMFx1Njc2MVx1NkQ4OFx1NjA2Rlx1NUU3Nlx1NjI4QSByZWNhbGxlZCBcdTY1MzlcdTYyMTAgdHJ1ZVx1RkYwOFx1NTE0OFx1NTE5OVx1NEUzNFx1NjVGNlx1NjU4N1x1NEVGNlx1NTE4RFx1NjUzOVx1NTQwRFx1RkYwOVx1MzAwMlxyXG4gICAqIEBwYXJhbSBjaGF0SWQgXHU0RjFBXHU4QkREIGlkXHUzMDAyXHJcbiAgICogQHBhcmFtIG1pZCBcdTZEODhcdTYwNkYgaWRcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTYyN0VcdTUyMzBcdTVFNzZcdTU5MDRcdTc0MDZcdThGRDRcdTU2REUgdHJ1ZVx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIHBhdGNoU2hhcmQoY2hhdElkOiBzdHJpbmcsIG1pZDogc3RyaW5nKTogYm9vbGVhbiB7XHJcbiAgICBmb3IgKGNvbnN0IG5hbWUgb2Ygc2hhcmROYW1lcygpLnJldmVyc2UoKSkge1xyXG4gICAgICBjb25zdCBwYXRoID0gam9pbihmZWVkRGlyLCBuYW1lKVxyXG4gICAgICBsZXQgdGV4dDogc3RyaW5nXHJcbiAgICAgIHRyeSB7XHJcbiAgICAgICAgdGV4dCA9IHJlYWRGaWxlU3luYyhwYXRoLCAndXRmOCcpXHJcbiAgICAgIH0gY2F0Y2gge1xyXG4gICAgICAgIGNvbnRpbnVlXHJcbiAgICAgIH1cclxuICAgICAgY29uc3QgbGluZXMgPSB0ZXh0LnNwbGl0KCdcXG4nKVxyXG4gICAgICBsZXQgaGl0ID0gZmFsc2VcclxuICAgICAgZm9yIChsZXQgaSA9IDA7IGkgPCBsaW5lcy5sZW5ndGg7IGkgKz0gMSkge1xyXG4gICAgICAgIGNvbnN0IGxpbmUgPSBsaW5lc1tpXVxyXG4gICAgICAgIGlmIChsaW5lID09PSB1bmRlZmluZWQgfHwgIWxpbmUuaW5jbHVkZXMobWlkKSkgY29udGludWVcclxuICAgICAgICBjb25zdCByZWMgPSBwYXJzZUxpbmUobGluZSlcclxuICAgICAgICBpZiAoIXJlYyB8fCByZWMuY2hhdElkICE9PSBjaGF0SWQgfHwgcmVjLm1pZCAhPT0gbWlkKSBjb250aW51ZVxyXG4gICAgICAgIGlmIChyZWMucmVjYWxsZWQpIHJldHVybiB0cnVlXHJcbiAgICAgICAgbGluZXNbaV0gPSBKU09OLnN0cmluZ2lmeSh7IC4uLnJlYywgcmVjYWxsZWQ6IHRydWUgfSlcclxuICAgICAgICBoaXQgPSB0cnVlXHJcbiAgICAgIH1cclxuICAgICAgaWYgKCFoaXQpIGNvbnRpbnVlXHJcbiAgICAgIHRyeSB7XHJcbiAgICAgICAgY29uc3QgdG1wID0gYCR7cGF0aH0udG1wLSR7cHJvY2Vzcy5waWR9YFxyXG4gICAgICAgIHdyaXRlRmlsZVN5bmModG1wLCBsaW5lcy5qb2luKCdcXG4nKSwgJ3V0ZjgnKVxyXG4gICAgICAgIHJlbmFtZVN5bmModG1wLCBwYXRoKVxyXG4gICAgICAgIHJldHVybiB0cnVlXHJcbiAgICAgIH0gY2F0Y2ggKGVycikge1xyXG4gICAgICAgIGxvZz8ud2FybihgZmVlZCBcdTY0QTRcdTU2REVcdTU4OTNcdTc4OTFcdTUxOTlcdTUxNjVcdTU5MzFcdThEMjVcdUZGMUEke25hbWV9ICR7ZXJyIGluc3RhbmNlb2YgRXJyb3IgPyBlcnIubWVzc2FnZSA6IFN0cmluZyhlcnIpfWApXHJcbiAgICAgICAgcmV0dXJuIGZhbHNlXHJcbiAgICAgIH1cclxuICAgIH1cclxuICAgIHJldHVybiBmYWxzZVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU1MDVDXHU2Mzg5XHU1QjlBXHU2NUY2XHU1NjY4XHVGRjA4XHU1MjM3XHU3NkQ4XHU1MjREXHU1MTQ4XHU1MDVDXHVGRjBDXHU5MDdGXHU1MTREXHU5MUNEXHU1OTBEXHU4OUU2XHU1M0QxXHVGRjA5XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gY2xlYXJUaW1lcigpOiB2b2lkIHtcclxuICAgIGlmICh0aW1lciA9PT0gbnVsbCkgcmV0dXJuXHJcbiAgICBjbGVhclRpbWVvdXQodGltZXIpXHJcbiAgICB0aW1lciA9IG51bGxcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NUI4OVx1NjM5Mlx1NEUwMFx1NkIyMVx1NUI5QVx1NjVGNlx1NTIzN1x1NzZEOFx1RkYwOFx1NURGMlx1NjcwOVx1NUI5QVx1NjVGNlx1NTY2OFx1NUMzMVx1NEUwRFx1OTFDRFx1NTkwRFx1NUI4OVx1NjM5Mlx1RkYwOVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIHNjaGVkdWxlRmx1c2goKTogdm9pZCB7XHJcbiAgICBpZiAodGltZXIgIT09IG51bGwpIHJldHVyblxyXG4gICAgdGltZXIgPSBzZXRUaW1lb3V0KCgpID0+IHtcclxuICAgICAgdGltZXIgPSBudWxsXHJcbiAgICAgIHZvaWQgZmx1c2goKVxyXG4gICAgfSwgZmx1c2hJbnRlcnZhbE1zKVxyXG4gICAgdGltZXIudW5yZWY/LigpXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTVGMDBcdTRFMDBcdTRFMkFcdTUxOTlcdTYyNzlcdTZCMjFcdUZGMUFcdTU0MENcdTZCNjVcdTYyOEFcdTdGMTNcdTUxQjJcdTYzMkFcdTUyMzAgaW5mbGlnaHRcdUZGMENcdTUxOERcdTYzOTJcdThGREJcdTRFMzJcdTg4NENcdTUxOTlcdTc2ODRcdTk2MUZcdTUyMTdcdTMwMDJcclxuICAgKiBcdTU0MENcdTZCNjVcdTYzMkFcdThENzBcdTc2ODRcdTU5N0RcdTU5MDRcdTY2MkYgc3RhdHMoKS5idWZmZXJlZCBcdTdBQ0JcdTUyM0JcdTVGNTJcdTk2RjZcdUZGMENcdTZENEJcdThCRDVcdTRFMEVcdTk3NjJcdTY3N0ZcdTkwRkRcdTRFMERcdTc1MjhcdTdCNDkgSU9cdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTYzOTJcdTk2MUZcdTVDM0VcdTc2ODQgcHJvbWlzZVx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIHN0YXJ0QmF0Y2goKTogUHJvbWlzZTx2b2lkPiB7XHJcbiAgICBjbGVhclRpbWVyKClcclxuICAgIGlmIChidWZmZXIubGVuZ3RoID09PSAwKSByZXR1cm4gd3JpdGluZ1xyXG4gICAgY29uc3QgYmF0Y2ggPSBidWZmZXIuc3BsaWNlKDAsIGJ1ZmZlci5sZW5ndGgpXHJcbiAgICBmb3IgKGNvbnN0IGl0ZW0gb2YgYmF0Y2gpIGluZmxpZ2h0LnB1c2goaXRlbS5yZWMpXHJcblxyXG4gICAgY29uc3QgYnlEYXkgPSBuZXcgTWFwPHN0cmluZywgc3RyaW5nW10+KClcclxuICAgIGZvciAoY29uc3QgeyByZWMsIGRheSB9IG9mIGJhdGNoKSB7XHJcbiAgICAgIGNvbnN0IGxpbmUgPSBKU09OLnN0cmluZ2lmeShyZWMpXHJcbiAgICAgIGNvbnN0IGxpbmVzID0gYnlEYXkuZ2V0KGRheSlcclxuICAgICAgaWYgKGxpbmVzID09PSB1bmRlZmluZWQpIGJ5RGF5LnNldChkYXksIFtsaW5lXSlcclxuICAgICAgZWxzZSBsaW5lcy5wdXNoKGxpbmUpXHJcbiAgICB9XHJcblxyXG4gICAgLyoqIFx1NEUwMFx1NjI3OVx1NTE5OVx1NUI4Q1x1RkYwOFx1NjIxMFx1NTI5Rlx1NjIxNlx1NTkzMVx1OEQyNVx1RkYwOVx1OTBGRFx1ODk4MVx1NjI4QVx1NUI4M1x1NEVDRSBpbmZsaWdodCBcdTY0NThcdTYzODlcdTMwMDIgKi9cclxuICAgIGNvbnN0IHNldHRsZSA9ICgpOiB2b2lkID0+IHtcclxuICAgICAgZm9yIChjb25zdCB7IHJlYyB9IG9mIGJhdGNoKSB7XHJcbiAgICAgICAgY29uc3QgYXQgPSBpbmZsaWdodC5pbmRleE9mKHJlYylcclxuICAgICAgICBpZiAoYXQgPj0gMCkgaW5mbGlnaHQuc3BsaWNlKGF0LCAxKVxyXG4gICAgICB9XHJcbiAgICB9XHJcblxyXG4gICAgLyoqIFx1NzcxRlx1NkI2M1x1NTE5OVx1NzZEOFx1RkYxQVx1NjMwOVx1NTkyOVx1OEZGRFx1NTJBMFx1RkYxQlx1NTkzMVx1OEQyNVx1NTIxOVx1NjI4QVx1OEZEOVx1NEUwMFx1NjI3OVx1NjUzRVx1NTZERVx1N0YxM1x1NTFCMlx1N0I0OVx1NEUwQlx1NkIyMVx1MzAwMiAqL1xyXG4gICAgY29uc3Qgd3JpdGUgPSBhc3luYyAoKTogUHJvbWlzZTx2b2lkPiA9PiB7XHJcbiAgICAgIHRyeSB7XHJcbiAgICAgICAgZm9yIChjb25zdCBbZGF5LCBsaW5lc10gb2YgYnlEYXkpIHtcclxuICAgICAgICAgIGF3YWl0IGFwcGVuZEZpbGUoam9pbihmZWVkRGlyLCBgJHtkYXl9Lmpzb25sYCksIGxpbmVzLm1hcCgobGluZSkgPT4gYCR7bGluZX1cXG5gKS5qb2luKCcnKSwgJ3V0ZjgnKVxyXG4gICAgICAgIH1cclxuICAgICAgICBpZiAocGVuZGluZ1JlY2FsbC5zaXplID4gMCkge1xyXG4gICAgICAgICAgZm9yIChjb25zdCB7IGNoYXRJZCwgbWlkIH0gb2YgcGVuZGluZ1JlY2FsbC52YWx1ZXMoKSkgcGF0Y2hTaGFyZChjaGF0SWQsIG1pZClcclxuICAgICAgICAgIHBlbmRpbmdSZWNhbGwuY2xlYXIoKVxyXG4gICAgICAgIH1cclxuICAgICAgfSBjYXRjaCAoZXJyKSB7XHJcbiAgICAgICAgYnVmZmVyLnVuc2hpZnQoLi4uYmF0Y2gpXHJcbiAgICAgICAgbG9nPy53YXJuKGBmZWVkIFx1NTE5OVx1NzZEOFx1NTkzMVx1OEQyNVx1RkYwQyR7YmF0Y2gubGVuZ3RofSBcdTY3NjFcdTY1M0VcdTU2REVcdTdGMTNcdTUxQjJcdUZGMUEke2VyciBpbnN0YW5jZW9mIEVycm9yID8gZXJyLm1lc3NhZ2UgOiBTdHJpbmcoZXJyKX1gKVxyXG4gICAgICB9IGZpbmFsbHkge1xyXG4gICAgICAgIHNldHRsZSgpXHJcbiAgICAgIH1cclxuICAgIH1cclxuXHJcbiAgICB3cml0aW5nID0gd3JpdGluZy50aGVuKHdyaXRlLCB3cml0ZSlcclxuICAgIHJldHVybiB3cml0aW5nXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTUyMzdcdTc2RDhcdUZGMUFcdTYyOEFcdTVGNTNcdTUyNERcdTdGMTNcdTUxQjJcdTUxNjhcdTkwRThcdTRFQTRcdTdFRDlcdTUxOTlcdTk2MUZcdTUyMTdcdUZGMENcdTVFNzZcdTdCNDlcdTk2MUZcdTUyMTdcdThERDFcdTVCOENcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTk2MUZcdTUyMTdcdTVDM0VcdTc2ODQgcHJvbWlzZVx1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIGZsdXNoKCk6IFByb21pc2U8dm9pZD4ge1xyXG4gICAgY29uc3QgdGFpbCA9IHN0YXJ0QmF0Y2goKVxyXG4gICAgYXdhaXQgdGFpbFxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU1MTk5XHU1MTY1XHU0RTAwXHU2Mjc5XHU4QkIwXHU1RjU1XHVGRjFBXHU2MzA5XHU1RTQyXHU3QjQ5XHU5NTJFXHU1M0JCXHU5MUNEXHU1NDBFXHU4RkRCXHU3RjEzXHU1MUIyXHVGRjBDXHU4RkJFXHU1MjMwXHU5NjA4XHU1MDNDXHU3QUNCXHU1MzczXHU1RjAwXHU2Mjc5XHU2QjIxXHUzMDAyXHJcbiAgICogQHBhcmFtIHJlY3MgXHU1Rjg1XHU1MTk5XHU4QkIwXHU1RjU1XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU3NzFGXHU2QjYzXHU2NUIwXHU1ODlFXHU3Njg0XHU2NzYxXHU2NTcwXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gcHVzaChyZWNzOiBGZWVkUmVjb3JkW10pOiBudW1iZXIge1xyXG4gICAgbGV0IGFkZGVkID0gMFxyXG4gICAgZm9yIChjb25zdCByZWMgb2YgcmVjcykge1xyXG4gICAgICBjb25zdCBrZXkgPSBpZGVtcG90ZW5jeUtleShyZWMpXHJcbiAgICAgIGlmIChpbmRleC5oYXMoa2V5KSkgY29udGludWVcclxuICAgICAgaW5kZXguYWRkKGtleSlcclxuICAgICAgYnVmZmVyLnB1c2goeyByZWMsIGRheTogZGF5S2V5KG5vdygpKSB9KVxyXG4gICAgICBhZGRlZCArPSAxXHJcbiAgICB9XHJcbiAgICBpZiAoYWRkZWQgPT09IDApIHJldHVybiAwXHJcbiAgICBpZiAoYnVmZmVyLmxlbmd0aCA+PSBmbHVzaFRocmVzaG9sZCkgdm9pZCBzdGFydEJhdGNoKClcclxuICAgIGVsc2Ugc2NoZWR1bGVGbHVzaCgpXHJcbiAgICByZXR1cm4gYWRkZWRcclxuICB9XHJcblxyXG4gIC8vIFx1NTQyRlx1NTJBOFx1OTg3QVx1NUU4Rlx1RkYxQVx1NTE0OFx1NkUwNVx1OEQ4NVx1NjcxRlx1NTIwNlx1NzI0N1x1RkYwQ1x1NTE4RFx1N0VEOVx1NkI4Qlx1NzU1OVx1NzY4NFx1NTc0Rlx1NUMzRVx1NURGNFx1ODg2NVx1NjM2Mlx1ODg0Q1x1RkYwQ1x1NjcwMFx1NTQwRVx1OTFDRFx1NUVGQVx1N0QyMlx1NUYxNVx1RkYwOFx1OTA3Rlx1NTE0RFx1NjI4QVx1OUE2Q1x1NEUwQVx1ODk4MVx1NTIyMFx1NzY4NFx1NTIwNlx1NzI0N1x1OEJGQlx1OEZEQlx1NTE4NVx1NUI1OFx1RkYwOVx1MzAwMlxyXG4gIGNsZWFudXAoKVxyXG4gIGZvciAoY29uc3QgbmFtZSBvZiBzaGFyZE5hbWVzKCkpIGVuc3VyZVRyYWlsaW5nTmV3bGluZShuYW1lKVxyXG4gIHJlYnVpbGRJbmRleCgpXHJcblxyXG4gIHJldHVybiB7XHJcbiAgICBhcHBlbmQocmVjczogRmVlZFJlY29yZFtdKTogbnVtYmVyIHtcclxuICAgICAgcmV0dXJuIHB1c2gocmVjcylcclxuICAgIH0sXHJcblxyXG4gICAgYXBwZW5kSWZBYnNlbnQocmVjczogRmVlZFJlY29yZFtdKTogbnVtYmVyIHtcclxuICAgICAgcmV0dXJuIHB1c2gocmVjcylcclxuICAgIH0sXHJcblxyXG4gICAgcmVhZChjaGF0SWQ6IHN0cmluZywgb3B0czogUmVhZE9wdGlvbnMgPSB7fSk6IEZlZWRSZWNvcmRbXSB7XHJcbiAgICAgIGNvbnN0IHNlZW4gPSBuZXcgU2V0PHN0cmluZz4oKVxyXG4gICAgICBjb25zdCBvdXQ6IEZlZWRSZWNvcmRbXSA9IFtdXHJcblxyXG4gICAgICAvKiogXHU1NDA4XHU2RDQxXHU3NTI4XHVGRjFBXHU2NzYxXHU0RUY2XHU1NDdEXHU0RTJEXHU0RTE0XHU2Q0ExXHU5MUNEXHU1OTBEXHU2MjREXHU2NTM2XHU4RkRCXHU3RUQzXHU2NzlDXHUzMDAyICovXHJcbiAgICAgIGNvbnN0IHRha2UgPSAocmVjOiBGZWVkUmVjb3JkKTogdm9pZCA9PiB7XHJcbiAgICAgICAgaWYgKHJlYy5jaGF0SWQgIT09IGNoYXRJZCkgcmV0dXJuXHJcbiAgICAgICAgaWYgKG9wdHMuZnJvbUF0ICE9PSB1bmRlZmluZWQgJiYgcmVjLmF0IDwgb3B0cy5mcm9tQXQpIHJldHVyblxyXG4gICAgICAgIGlmIChvcHRzLnRvQXQgIT09IHVuZGVmaW5lZCAmJiByZWMuYXQgPiBvcHRzLnRvQXQpIHJldHVyblxyXG4gICAgICAgIGNvbnN0IGtleSA9IGlkZW1wb3RlbmN5S2V5KHJlYylcclxuICAgICAgICBpZiAoc2Vlbi5oYXMoa2V5KSkgcmV0dXJuXHJcbiAgICAgICAgc2Vlbi5hZGQoa2V5KVxyXG4gICAgICAgIG91dC5wdXNoKHJlYylcclxuICAgICAgfVxyXG5cclxuICAgICAgZm9yIChjb25zdCBuYW1lIG9mIHNoYXJkTmFtZXMoKSkge1xyXG4gICAgICAgIGNvbnN0IGxpbmVzID0gcmVhZFNoYXJkKG5hbWUpXHJcbiAgICAgICAgZm9yIChsZXQgaSA9IDA7IGkgPCBsaW5lcy5sZW5ndGg7IGkgKz0gMSkge1xyXG4gICAgICAgICAgY29uc3QgbGluZSA9IGxpbmVzW2ldXHJcbiAgICAgICAgICBpZiAobGluZSA9PT0gdW5kZWZpbmVkIHx8IGxpbmUudHJpbSgpID09PSAnJykgY29udGludWVcclxuICAgICAgICAgIGNvbnN0IHJlYyA9IHBhcnNlTGluZShsaW5lKVxyXG4gICAgICAgICAgaWYgKHJlYyA9PT0gbnVsbCkge1xyXG4gICAgICAgICAgICBiYWRLZXlzLmFkZChgJHtuYW1lfToke2l9YClcclxuICAgICAgICAgICAgY29udGludWVcclxuICAgICAgICAgIH1cclxuICAgICAgICAgIHRha2UocmVjKVxyXG4gICAgICAgIH1cclxuICAgICAgfVxyXG4gICAgICBmb3IgKGNvbnN0IHJlYyBvZiBpbmZsaWdodCkgdGFrZShyZWMpXHJcbiAgICAgIGZvciAoY29uc3QgaXRlbSBvZiBidWZmZXIpIHRha2UoaXRlbS5yZWMpXHJcblxyXG4gICAgICBvdXQuc29ydCgoYSwgYikgPT4gYS5hdCAtIGIuYXQpXHJcbiAgICAgIHJldHVybiBvcHRzLmxpbWl0ICE9PSB1bmRlZmluZWQgJiYgb3V0Lmxlbmd0aCA+IG9wdHMubGltaXQgPyBvdXQuc2xpY2UoLW9wdHMubGltaXQpIDogb3V0XHJcbiAgICB9LFxyXG5cclxuICAgIG1hcmtSZWNhbGxlZChjaGF0SWQ6IHN0cmluZywgbWlkOiBzdHJpbmcpOiBib29sZWFuIHtcclxuICAgICAgZm9yIChjb25zdCByZWMgb2YgYnVmZmVyKSB7XHJcbiAgICAgICAgaWYgKHJlYy5yZWMuY2hhdElkID09PSBjaGF0SWQgJiYgcmVjLnJlYy5taWQgPT09IG1pZCkge1xyXG4gICAgICAgICAgcmVjLnJlYy5yZWNhbGxlZCA9IHRydWVcclxuICAgICAgICAgIHJldHVybiB0cnVlXHJcbiAgICAgICAgfVxyXG4gICAgICB9XHJcbiAgICAgIGZvciAoY29uc3QgcmVjIG9mIGluZmxpZ2h0KSB7XHJcbiAgICAgICAgaWYgKHJlYy5jaGF0SWQgPT09IGNoYXRJZCAmJiByZWMubWlkID09PSBtaWQpIHtcclxuICAgICAgICAgIHJlYy5yZWNhbGxlZCA9IHRydWVcclxuICAgICAgICAgIHBlbmRpbmdSZWNhbGwuc2V0KGAke2NoYXRJZH0jJHttaWR9YCwgeyBjaGF0SWQsIG1pZCB9KVxyXG4gICAgICAgICAgcmV0dXJuIHRydWVcclxuICAgICAgICB9XHJcbiAgICAgIH1cclxuICAgICAgcmV0dXJuIHBhdGNoU2hhcmQoY2hhdElkLCBtaWQpXHJcbiAgICB9LFxyXG5cclxuICAgIGFzeW5jIHJlbW92ZUNoYXQoY2hhdElkOiBzdHJpbmcpOiBQcm9taXNlPG51bWJlcj4ge1xyXG4gICAgICAvLyBcdTUxNDhcdTdCNDlcdTUxOTlcdTk2MUZcdTUyMTdcdTYzOTJcdTdBN0FcdUZGMENcdTkwN0ZcdTUxNERcdTkxQ0RcdTUxOTlcdTUyMDZcdTcyNDdcdTU0MEVcdThGRDhcdTY3MDlcdTY1RTdcdTYyNzlcdTZCMjFcdTYyOEFcdTg4NENcdTUxOTlcdTU2REVcdTY3NjVcclxuICAgICAgYXdhaXQgZmx1c2goKVxyXG4gICAgICBsZXQgcmVtb3ZlZCA9IDBcclxuXHJcbiAgICAgIC8qKlxyXG4gICAgICAgKiBcdTRFQ0VcdTUxODVcdTVCNThcdTkxQ0NcdTY0NThcdTYzODlcdTRFMDBcdTY3NjFcdThCRTVcdTRGMUFcdThCRERcdTc2ODRcdThCQjBcdTVGNTVcdUZGMENcdTVFNzZcdTU0MENcdTZCNjVcdTUyMjBcdTYzODlcdTVFNDJcdTdCNDlcdTdEMjJcdTVGMTVcdTkxQ0NcdTc2ODQga2V5XHUzMDAyXHJcbiAgICAgICAqIEBwYXJhbSByZWMgXHU4QkIwXHU1RjU1XHUzMDAyXHJcbiAgICAgICAqIEByZXR1cm5zIFx1NjQ1OFx1NjM4OVx1OEZENFx1NTZERSB0cnVlXHUzMDAyXHJcbiAgICAgICAqL1xyXG4gICAgICBjb25zdCBkcm9wID0gKHJlYzogRmVlZFJlY29yZCk6IGJvb2xlYW4gPT4ge1xyXG4gICAgICAgIGlmIChyZWMuY2hhdElkICE9PSBjaGF0SWQpIHJldHVybiBmYWxzZVxyXG4gICAgICAgIGluZGV4LmRlbGV0ZShpZGVtcG90ZW5jeUtleShyZWMpKVxyXG4gICAgICAgIHJlbW92ZWQgKz0gMVxyXG4gICAgICAgIHJldHVybiB0cnVlXHJcbiAgICAgIH1cclxuXHJcbiAgICAgIGZvciAobGV0IGkgPSBidWZmZXIubGVuZ3RoIC0gMTsgaSA+PSAwOyBpIC09IDEpIHtcclxuICAgICAgICBjb25zdCBpdGVtID0gYnVmZmVyW2ldXHJcbiAgICAgICAgaWYgKGl0ZW0gIT09IHVuZGVmaW5lZCAmJiBkcm9wKGl0ZW0ucmVjKSkgYnVmZmVyLnNwbGljZShpLCAxKVxyXG4gICAgICB9XHJcbiAgICAgIGZvciAobGV0IGkgPSBpbmZsaWdodC5sZW5ndGggLSAxOyBpID49IDA7IGkgLT0gMSkge1xyXG4gICAgICAgIGNvbnN0IHJlYyA9IGluZmxpZ2h0W2ldXHJcbiAgICAgICAgaWYgKHJlYyAhPT0gdW5kZWZpbmVkICYmIGRyb3AocmVjKSkgaW5mbGlnaHQuc3BsaWNlKGksIDEpXHJcbiAgICAgIH1cclxuXHJcbiAgICAgIC8vIFx1OTAxMFx1NTIwNlx1NzI0N1x1OTFDRFx1NTE5OVx1RkYxQVx1OEZDN1x1NkVFNFx1OEJFNVx1NEYxQVx1OEJERFx1NzY4NFx1ODg0Q1x1RkYwQ1x1NTE0OFx1NTE5OVx1NEUzNFx1NjVGNlx1NjU4N1x1NEVGNlx1NTE4RFx1NjUzOVx1NTQwRFx1RkYwQ1x1NEUyRFx1NjVBRFx1NEUwRFx1NEYxQVx1NzU1OVx1NEUwQlx1NTM0QVx1NTIyMFx1NzJCNlx1NjAwMVxyXG4gICAgICBmb3IgKGNvbnN0IG5hbWUgb2Ygc2hhcmROYW1lcygpKSB7XHJcbiAgICAgICAgY29uc3QgcGF0aCA9IGpvaW4oZmVlZERpciwgbmFtZSlcclxuICAgICAgICBsZXQgdGV4dDogc3RyaW5nXHJcbiAgICAgICAgdHJ5IHtcclxuICAgICAgICAgIHRleHQgPSByZWFkRmlsZVN5bmMocGF0aCwgJ3V0ZjgnKVxyXG4gICAgICAgIH0gY2F0Y2gge1xyXG4gICAgICAgICAgY29udGludWVcclxuICAgICAgICB9XHJcbiAgICAgICAgY29uc3QgbGluZXMgPSB0ZXh0LnNwbGl0KCdcXG4nKVxyXG4gICAgICAgIGNvbnN0IGtlcHQ6IHN0cmluZ1tdID0gW11cclxuICAgICAgICBsZXQgaGl0ID0gZmFsc2VcclxuICAgICAgICBmb3IgKGNvbnN0IGxpbmUgb2YgbGluZXMpIHtcclxuICAgICAgICAgIGlmIChsaW5lLnRyaW0oKSA9PT0gJycpIGNvbnRpbnVlXHJcbiAgICAgICAgICBjb25zdCByZWMgPSBwYXJzZUxpbmUobGluZSlcclxuICAgICAgICAgIGlmIChyZWMgIT09IG51bGwgJiYgcmVjLmNoYXRJZCA9PT0gY2hhdElkKSB7XHJcbiAgICAgICAgICAgIGhpdCA9IHRydWVcclxuICAgICAgICAgICAgaW5kZXguZGVsZXRlKGlkZW1wb3RlbmN5S2V5KHJlYykpXHJcbiAgICAgICAgICAgIHJlbW92ZWQgKz0gMVxyXG4gICAgICAgICAgICBjb250aW51ZVxyXG4gICAgICAgICAgfVxyXG4gICAgICAgICAga2VwdC5wdXNoKGxpbmUpXHJcbiAgICAgICAgfVxyXG4gICAgICAgIGlmICghaGl0KSBjb250aW51ZVxyXG4gICAgICAgIHRyeSB7XHJcbiAgICAgICAgICBjb25zdCB0bXAgPSBgJHtwYXRofS50bXAtJHtwcm9jZXNzLnBpZH0tcm1gXHJcbiAgICAgICAgICB3cml0ZUZpbGVTeW5jKHRtcCwga2VwdC5tYXAoKGxpbmUpID0+IGAke2xpbmV9XFxuYCkuam9pbignJyksICd1dGY4JylcclxuICAgICAgICAgIHJlbmFtZVN5bmModG1wLCBwYXRoKVxyXG4gICAgICAgIH0gY2F0Y2ggKGVycikge1xyXG4gICAgICAgICAgbG9nPy53YXJuKGBmZWVkIFx1NkUwNVx1OTY2NCAke2NoYXRJZH0gXHU1OTMxXHU4RDI1XHVGRjFBJHtuYW1lfSAke2VyciBpbnN0YW5jZW9mIEVycm9yID8gZXJyLm1lc3NhZ2UgOiBTdHJpbmcoZXJyKX1gKVxyXG4gICAgICAgIH1cclxuICAgICAgfVxyXG4gICAgICByZXR1cm4gcmVtb3ZlZFxyXG4gICAgfSxcclxuXHJcbiAgICBmbHVzaCxcclxuXHJcbiAgICBzdGF0cygpOiB7IGJhZExpbmVzOiBudW1iZXI7IGJ1ZmZlcmVkOiBudW1iZXI7IGZpbGVzOiBudW1iZXIgfSB7XHJcbiAgICAgIHJldHVybiB7IGJhZExpbmVzOiBiYWRLZXlzLnNpemUsIGJ1ZmZlcmVkOiBidWZmZXIubGVuZ3RoLCBmaWxlczogc2hhcmROYW1lcygpLmxlbmd0aCB9XHJcbiAgICB9LFxyXG5cclxuICAgIGFzeW5jIGNsb3NlKCk6IFByb21pc2U8dm9pZD4ge1xyXG4gICAgICBpZiAoY2xvc2VkKSByZXR1cm5cclxuICAgICAgY2xvc2VkID0gdHJ1ZVxyXG4gICAgICBjbGVhclRpbWVyKClcclxuICAgICAgYXdhaXQgZmx1c2goKVxyXG4gICAgfSxcclxuICB9XHJcbn1cclxuIiwgIi8vIEx1bWEgXHUwMEI3IFx1NEU4Qlx1NEVGNlx1NTE2NVx1NTNFM1x1RkYxQVx1Njc0M1x1OTY1MFx1OTVGOCBcdTIxOTIgXHU3ODZDXHU4RkM3XHU2RUU0IFx1MjE5MiBcdTg0M0RcdTc2RDggXHUyMTkyIFx1NTIwNlx1NTNEMVx1RkYwOFx1N0VBRlx1OTAzQlx1OEY5MVx1RkYwQ1x1NEUwRFx1NzhCMFx1OEZERVx1NjNBNVx1NUM0Mlx1RkYwOVxyXG4vL1xyXG4vLyBcdThCQkVcdThCQTFcdTg5QzFcdTMwMEFRUSBcdTZEODhcdTYwNkZcdTYzQTVcdTY1MzZcdTRFMEVcdTVCNThcdTUwQThcdTY3M0FcdTUyMzZcdTMwMEJcdTAwQTczLjVcdUZGMUFcclxuLy8gICBvbkV2ZW50KGV2KTpcclxuLy8gICAgIDEuIFx1ODlFM1x1Njc5MCBjaGF0SWRcdUZGMDhcdTdGQTQgLyBcdTc5QzFcdTgwNEFcdUZGMUJcdTY0QTRcdTU2REVcdTkwMUFcdTc3RTVcdTYzMDlcdTdGQTRcdTYyMTZcdTU5N0RcdTUzQ0JcdUZGMDlcclxuLy8gICAgIDIuIFx1NjdFNVx1Njc0M1x1OTY1MFx1NzBFRFx1ODg2OFx1RkYxQVx1NjVFMFx1OEJGQlx1Njc0M1x1OTY1MCBcdTIxOTIgXHU3NkY0XHU2M0E1IHJldHVyblx1RkYwOFx1NEUwRFx1ODQzRFx1NzZEOFx1MzAwMVx1NEUwRFx1NTIwNlx1NTNEMVx1RkYwOVxyXG4vLyAgICAgMy4gXHU3ODZDXHU4RkM3XHU2RUU0XHVGRjFBXHU4MUVBXHU1REYxXHU1M0QxXHU3Njg0XHUzMDAxXHU3QTdBXHU2RDg4XHU2MDZGXHJcbi8vICAgICA0LiBmZWVkLmFwcGVuZCBcdTg0M0RcdTc2RDhcdUZGMENcdTUzRUFcdTY3MDlcdTc3MUZcdTZCNjNcdTY1QjBcdTU4OUVcdUZGMDhcdTk3NUVcdTVFNDJcdTdCNDlcdTU0N0RcdTRFMkRcdUZGMDlcdTYyNEQgZGlzcGF0Y2hcclxuLy9cclxuLy8gcmVxdWVzdCBcdTdDN0JcdTRFOEJcdTRFRjZcdTUzRUFcdTYxMUZcdTc3RTVcdTg0M0RcdTc2RDhcdTMwMDFcdTRFMERcdTUyMDZcdTUzRDFcdUZGMDhcdTU0MENcdTYxMEYvXHU2MkQyXHU3RUREXHU1RkM1XHU5ODdCXHU3NTMxXHU0RTNCXHU0RUJBXHU2NjNFXHU1RjBGXHU2MzA3XHU0RUU0XHU2MjE2XHU1QkExXHU2Mjc5XHU4OUU2XHU1M0QxXHVGRjA5XHVGRjFCXHJcbi8vIG5vdGljZSBcdTdDN0JcdTUzRUFcdTU5MDRcdTc0MDZcdTY0QTRcdTU2REVcdUZGMENcdTY1MzlcdTYyMTBcdTU4OTNcdTc4OTFcdUZGMENcdTRFMERcdTY1QjBcdTU4OUVcdTg4NENcdTMwMDJcclxuLy8gXHU2MTFGXHU3N0U1XHU1QzQyXHU0RTBEXHU1MDVBXHU0RTFBXHU1MkExXHU4RkM3XHU2RUU0XHVGRjA4XHU1OTM0XHU4ODU0XHUzMDAxXHU4RkRFXHU1M0QxXHU1NDA4XHU1RTc2XHU1QzVFXHU0RThFXHU3RjE2XHU2MzkyXHU1QzQyXHVGRjA5XHVGRjBDXHU0RjQ2XHU2NzQzXHU5NjUwXHU1QzVFXHU0RThFXHU1MUM2XHU1MTY1XHVGRjBDXHU1RkM1XHU5ODdCXHU1NzI4XHU4RkQ5XHU0RTAwXHU1QzQyXHUzMDAyXHJcblxyXG5pbXBvcnQgdHlwZSB7IEFjY2Vzc1N0b3JlIH0gZnJvbSAnLi9hY2Nlc3MuanMnXHJcbmltcG9ydCB0eXBlIHsgTG9nU2luayB9IGZyb20gJy4uL2NvcmUvbG9nZ2VyLmpzJ1xyXG5pbXBvcnQgdHlwZSB7IE9uZWJvdEV2ZW50IH0gZnJvbSAnLi4vb25lYm90L3R5cGVzLmpzJ1xyXG5pbXBvcnQgeyB0b0ZlZWRSZWNvcmQgfSBmcm9tICcuL2hpc3RvcnkuanMnXHJcbmltcG9ydCB0eXBlIHsgRmVlZCB9IGZyb20gJy4vZmVlZC5qcydcclxuaW1wb3J0IHR5cGUgeyBGZWVkUmVjb3JkIH0gZnJvbSAnLi90eXBlcy5qcydcclxuXHJcbi8qKiBcdTRFOEJcdTRFRjZcdTUxNjVcdTUzRTNcdTUxRkFcdTUzRTNcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBJbmdyZXNzIHtcclxuICAvKiogXHU4RkRFXHU2M0E1XHU1QzQyXHU2QkNGXHU2NTM2XHU1MjMwXHU0RTAwXHU0RTJBXHU0RThCXHU0RUY2XHU1QzMxXHU4QzAzXHU0RTAwXHU2QjIxXHVGRjFCXHU1MTg1XHU5MEU4XHU0RTBEXHU2MjlCXHU5NTE5XHVGRjA4XHU1M0VBXHU4QkIwXHU2NUU1XHU1RkQ3XHVGRjA5XHUzMDAyICovXHJcbiAgb25FdmVudChldjogT25lYm90RXZlbnQpOiB2b2lkXHJcbn1cclxuXHJcbi8qKiBcdTUyMUJcdTVFRkFcdTRFOEJcdTRFRjZcdTUxNjVcdTUzRTNcdTk3MDBcdTg5ODFcdTc2ODRcdTRGOURcdThENTZcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBJbmdyZXNzT3B0aW9ucyB7XHJcbiAgLyoqIFx1Njc0M1x1OTY1MFx1NzBFRFx1ODg2OFx1RkYxQVx1OEJGQlx1Njc0M1x1OTY1MFx1NjYyRlx1NTFDNlx1NTE2NVx1OTVGOFx1MzAwMiAqL1xyXG4gIGFjY2VzczogQWNjZXNzU3RvcmVcclxuICAvKiogZmVlZFx1RkYxQVx1NjM4OFx1Njc0M1x1NEYxQVx1OEJERFx1NzY4NFx1NkQ4OFx1NjA2Rlx1ODQzRFx1OEZEOVx1OTFDQ1x1MzAwMiAqL1xyXG4gIGZlZWQ6IEZlZWRcclxuICAvKiogXHU4NDNEXHU3NkQ4XHU1NDBFXHU3Njg0XHU1MjA2XHU1M0QxXHU1MUZBXHU1M0UzXHVGRjA4U2lnbmFsIFx1NzUxRlx1NjIxMCAvIFx1NEYxQVx1OEJERFx1OERFRlx1NzUzMVx1NjNBNVx1NTcyOFx1OEZEOVx1OTFDQ1x1RkYwOVx1MzAwMiAqL1xyXG4gIGRpc3BhdGNoOiAocmVjOiBGZWVkUmVjb3JkKSA9PiB2b2lkXHJcbiAgLyoqIFx1NjczQVx1NTY2OFx1NEVCQVx1ODFFQVx1NURGMVx1NzY4NCBRUSBcdTUzRjdcdUZGMUFcdTc1MjhcdTY3NjVcdTc4NkNcdThGQzdcdTZFRTRcdTgxRUFcdTUzRDFcdTZEODhcdTYwNkZcdTMwMDIgKi9cclxuICBzZWxmVWluOiBzdHJpbmcgfCAoKCkgPT4gc3RyaW5nKVxyXG4gIC8qKiBcdTY1RTVcdTVGRDdcdTUxRkFcdTUzRTNcdUZGMUFcdTUzNTVcdTRFMkFcdTRFOEJcdTRFRjZcdTU5MDRcdTc0MDZcdTVGMDJcdTVFMzhcdTY1RjZcdTU0NEFcdThCNjZcdUZGMENcdTRFMERcdTYyNTNcdTY1QURcdThGREVcdTYzQTVcdTMwMDIgKi9cclxuICBsb2c/OiBMb2dTaW5rXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTYyOEEgT25lQm90IFx1NEU4Qlx1NEVGNlx1ODlFM1x1Njc5MFx1NjIxMFx1NEYxQVx1OEJERCBpZFx1RkYxQlx1ODlFM1x1Njc5MFx1NEUwRFx1NTFGQVx1Njc2NVx1RkYwOFx1NUZDM1x1OERGM1x1N0I0OVx1RkYwOVx1OEZENFx1NTZERSBudWxsXHUzMDAyXHJcbiAqIEBwYXJhbSBldiBcdTRFOEJcdTRFRjZcdTMwMDJcclxuICogQHJldHVybnMgJ2dyb3VwOjEyMycgLyAncHJpdmF0ZTo3ODknIC8gbnVsbFx1MzAwMlxyXG4gKi9cclxuZnVuY3Rpb24gY2hhdElkT2YoZXY6IE9uZWJvdEV2ZW50KTogc3RyaW5nIHwgbnVsbCB7XHJcbiAgY29uc3QgZ3JvdXBJZCA9IGV2Lmdyb3VwX2lkID09PSB1bmRlZmluZWQgfHwgZXYuZ3JvdXBfaWQgPT09IG51bGwgPyAnJyA6IFN0cmluZyhldi5ncm91cF9pZClcclxuICBjb25zdCB1c2VySWQgPSBldi51c2VyX2lkID09PSB1bmRlZmluZWQgfHwgZXYudXNlcl9pZCA9PT0gbnVsbCA/ICcnIDogU3RyaW5nKGV2LnVzZXJfaWQpXHJcblxyXG4gIGlmIChldi5wb3N0X3R5cGUgPT09ICdtZXNzYWdlJyB8fCBldi5wb3N0X3R5cGUgPT09ICdtZXNzYWdlX3NlbnQnKSB7XHJcbiAgICBpZiAoZXYubWVzc2FnZV90eXBlID09PSAnZ3JvdXAnICYmIGdyb3VwSWQgIT09ICcnKSByZXR1cm4gYGdyb3VwOiR7Z3JvdXBJZH1gXHJcbiAgICBpZiAoZXYubWVzc2FnZV90eXBlID09PSAncHJpdmF0ZScgJiYgdXNlcklkICE9PSAnJykgcmV0dXJuIGBwcml2YXRlOiR7dXNlcklkfWBcclxuICAgIHJldHVybiBudWxsXHJcbiAgfVxyXG4gIGlmIChldi5wb3N0X3R5cGUgPT09ICdyZXF1ZXN0Jykge1xyXG4gICAgaWYgKGdyb3VwSWQgIT09ICcnKSByZXR1cm4gYGdyb3VwOiR7Z3JvdXBJZH1gXHJcbiAgICBpZiAodXNlcklkICE9PSAnJykgcmV0dXJuIGBwcml2YXRlOiR7dXNlcklkfWBcclxuICAgIHJldHVybiBudWxsXHJcbiAgfVxyXG4gIGlmIChldi5wb3N0X3R5cGUgPT09ICdub3RpY2UnKSB7XHJcbiAgICBpZiAoZXYubm90aWNlX3R5cGUgPT09ICdncm91cF9yZWNhbGwnICYmIGdyb3VwSWQgIT09ICcnKSByZXR1cm4gYGdyb3VwOiR7Z3JvdXBJZH1gXHJcbiAgICBpZiAoZXYubm90aWNlX3R5cGUgPT09ICdmcmllbmRfcmVjYWxsJyAmJiB1c2VySWQgIT09ICcnKSByZXR1cm4gYHByaXZhdGU6JHt1c2VySWR9YFxyXG4gICAgcmV0dXJuIG51bGxcclxuICB9XHJcbiAgcmV0dXJuIG51bGxcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NTIyNFx1NjVBRFx1NjYyRlx1NEUwRFx1NjYyRlx1NjczQVx1NTY2OFx1NEVCQVx1ODFFQVx1NURGMVx1NTNEMVx1NzY4NFx1RkYwOFx1ODFFQVx1NURGMVx1NTNEMVx1NzY4NFx1NEUwRFx1NTE2NVx1NUU5M1x1RkYwQ1x1OTA3Rlx1NTE0RFx1ODFFQVx1OTVFRVx1ODFFQVx1N0I1NFx1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gZXYgXHU0RThCXHU0RUY2XHUzMDAyXHJcbiAqIEBwYXJhbSBzZWxmVWluIFx1NjczQVx1NTY2OFx1NEVCQSBRUSBcdTUzRjdcdTMwMDJcclxuICogQHJldHVybnMgXHU2NjJGXHU4MUVBXHU1M0QxXHU2RDg4XHU2MDZGXHU4RkQ0XHU1NkRFIHRydWVcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIGlzU2VsZihldjogT25lYm90RXZlbnQsIHNlbGZVaW46IHN0cmluZyk6IGJvb2xlYW4ge1xyXG4gIGlmIChldi5wb3N0X3R5cGUgPT09ICdtZXNzYWdlX3NlbnQnKSByZXR1cm4gdHJ1ZVxyXG4gIGlmIChzZWxmVWluID09PSAnJykgcmV0dXJuIGZhbHNlXHJcbiAgcmV0dXJuIFN0cmluZyhldi51c2VyX2lkID8/ICcnKSA9PT0gc2VsZlVpbiB8fCBTdHJpbmcoZXYuc2VuZGVyPy51c2VyX2lkID8/ICcnKSA9PT0gc2VsZlVpblxyXG59XHJcblxyXG4vKipcclxuICogXHU1MjI0XHU2NUFEXHU2RDg4XHU2MDZGXHU2NjJGXHU1NDI2XHU0RTNBXHU3QTdBXHVGRjA4XHU2Q0ExXHU2NzA5XHU2QkI1XHUzMDAxXHU0RTVGXHU2Q0ExXHU2NzA5XHU1MzlGXHU1OUNCXHU2NTg3XHU2NzJDXHVGRjA5XHUzMDAyXHJcbiAqIEBwYXJhbSBldiBcdTRFOEJcdTRFRjZcdTMwMDJcclxuICogQHJldHVybnMgXHU3QTdBXHU2RDg4XHU2MDZGXHU4RkQ0XHU1NkRFIHRydWVcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIGlzRW1wdHkoZXY6IE9uZWJvdEV2ZW50KTogYm9vbGVhbiB7XHJcbiAgY29uc3QgaGFzUmF3ID0gdHlwZW9mIGV2LnJhd19tZXNzYWdlID09PSAnc3RyaW5nJyAmJiBldi5yYXdfbWVzc2FnZS50cmltKCkgIT09ICcnXHJcbiAgY29uc3QgbWVzc2FnZSA9IGV2Lm1lc3NhZ2VcclxuICBpZiAoQXJyYXkuaXNBcnJheShtZXNzYWdlKSkgcmV0dXJuIG1lc3NhZ2UubGVuZ3RoID09PSAwICYmICFoYXNSYXdcclxuICBpZiAodHlwZW9mIG1lc3NhZ2UgPT09ICdzdHJpbmcnKSByZXR1cm4gbWVzc2FnZS50cmltKCkgPT09ICcnICYmICFoYXNSYXdcclxuICByZXR1cm4gbWVzc2FnZSA9PT0gdW5kZWZpbmVkIHx8IG1lc3NhZ2UgPT09IG51bGwgPyAhaGFzUmF3IDogZmFsc2VcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NTIxQlx1NUVGQVx1NEU4Qlx1NEVGNlx1NTE2NVx1NTNFM1x1MzAwMlxyXG4gKiBAcGFyYW0gb3B0aW9ucyBcdTg5QzEgSW5ncmVzc09wdGlvbnNcdTMwMDJcclxuICogQHJldHVybnMgXHU0RThCXHU0RUY2XHU1MTY1XHU1M0UzXHVGRjA4b25FdmVudFx1RkYwOVx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIGNyZWF0ZUluZ3Jlc3Mob3B0aW9uczogSW5ncmVzc09wdGlvbnMpOiBJbmdyZXNzIHtcclxuICBjb25zdCB7IGFjY2VzcywgZmVlZCwgZGlzcGF0Y2gsIHNlbGZVaW4sIGxvZyB9ID0gb3B0aW9uc1xyXG4gIC8qKiBcdTVCOUVcdTY1RjZcdTU5MDRcdTc0MDZcdTRGN0ZcdTc1MjhcdTVGNTNcdTUyNERcdTkxNERcdTdGNkVcdTc2ODRcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTMwMDIgKi9cclxuICBjb25zdCBjdXJyZW50U2VsZlVpbiA9ICgpOiBzdHJpbmcgPT4gdHlwZW9mIHNlbGZVaW4gPT09ICdmdW5jdGlvbicgPyBzZWxmVWluKCkgOiBzZWxmVWluXHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NTkwNFx1NzQwNlx1NEUwMFx1Njc2MSByZXF1ZXN0XHVGRjFBXHU1M0VBXHU4NDNEXHU3NkQ4XHVGRjBDXHU0RTBEXHU4OUU2XHU1M0QxXHU0RUZCXHU0RjU1XHU4MUVBXHU1MkE4XHU1MkE4XHU0RjVDXHUzMDAyXHJcbiAgICogQHBhcmFtIGV2IFx1NEU4Qlx1NEVGNlx1MzAwMlxyXG4gICAqIEBwYXJhbSBjaGF0SWQgXHU0RjFBXHU4QkREIGlkXHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gaGFuZGxlUmVxdWVzdChldjogT25lYm90RXZlbnQsIGNoYXRJZDogc3RyaW5nKTogdm9pZCB7XHJcbiAgICBjb25zdCByZWMgPSB0b0ZlZWRSZWNvcmQoZXYsIGNoYXRJZCwgbnVsbCwgeyBzZWxmVWluOiBjdXJyZW50U2VsZlVpbigpIH0pXHJcbiAgICByZWMudGV4dCA9IEpTT04uc3RyaW5naWZ5KGV2KVxyXG4gICAgcmVjLnNlZ3MgPSBbJ3JlcXVlc3QnXVxyXG4gICAgcmVjLm1pZCA9IHR5cGVvZiBldi5mbGFnID09PSAnc3RyaW5nJyAmJiBldi5mbGFnICE9PSAnJyA/IGV2LmZsYWcgOiByZWMubWlkXHJcbiAgICBmZWVkLmFwcGVuZChbcmVjXSlcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NTkwNFx1NzQwNiBub3RpY2VcdUZGMUFcdTUzRUFcdThCQTRcdTY0QTRcdTU2REVcdUZGMENcdTUxNzZcdTRGNTlcdTVGRkRcdTc1NjVcdTMwMDJcclxuICAgKiBAcGFyYW0gZXYgXHU0RThCXHU0RUY2XHUzMDAyXHJcbiAgICogQHBhcmFtIGNoYXRJZCBcdTRGMUFcdThCREQgaWRcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBoYW5kbGVOb3RpY2UoZXY6IE9uZWJvdEV2ZW50LCBjaGF0SWQ6IHN0cmluZyk6IHZvaWQge1xyXG4gICAgaWYgKGV2Lm5vdGljZV90eXBlICE9PSAnZ3JvdXBfcmVjYWxsJyAmJiBldi5ub3RpY2VfdHlwZSAhPT0gJ2ZyaWVuZF9yZWNhbGwnKSByZXR1cm5cclxuICAgIGNvbnN0IG1pZCA9IGV2Lm1lc3NhZ2VfaWQgPT09IHVuZGVmaW5lZCB8fCBldi5tZXNzYWdlX2lkID09PSBudWxsID8gJycgOiBTdHJpbmcoZXYubWVzc2FnZV9pZClcclxuICAgIGlmIChtaWQgPT09ICcnKSByZXR1cm5cclxuICAgIGZlZWQubWFya1JlY2FsbGVkKGNoYXRJZCwgbWlkKVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU0RThCXHU0RUY2XHU0RTNCXHU2RDQxXHU3QTBCXHVGRjFBXHU4OUUzXHU2NzkwXHU0RjFBXHU4QkREIFx1MjE5MiBcdTY3NDNcdTk2NTBcdTk1RjggXHUyMTkyIFx1Nzg2Q1x1OEZDN1x1NkVFNCBcdTIxOTIgXHU4NDNEXHU3NkQ4IFx1MjE5MiBcdTUyMDZcdTUzRDFcdTMwMDJcclxuICAgKiBAcGFyYW0gZXYgXHU0RThCXHU0RUY2XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gaGFuZGxlKGV2OiBPbmVib3RFdmVudCk6IHZvaWQge1xyXG4gICAgY29uc3QgY2hhdElkID0gY2hhdElkT2YoZXYpXHJcbiAgICBpZiAoY2hhdElkID09PSBudWxsKSByZXR1cm5cclxuICAgIGlmICghYWNjZXNzLmNhblJlYWQoY2hhdElkKSkgcmV0dXJuXHJcblxyXG4gICAgaWYgKGV2LnBvc3RfdHlwZSA9PT0gJ25vdGljZScpIHtcclxuICAgICAgaGFuZGxlTm90aWNlKGV2LCBjaGF0SWQpXHJcbiAgICAgIHJldHVyblxyXG4gICAgfVxyXG4gICAgaWYgKGV2LnBvc3RfdHlwZSA9PT0gJ3JlcXVlc3QnKSB7XHJcbiAgICAgIGhhbmRsZVJlcXVlc3QoZXYsIGNoYXRJZClcclxuICAgICAgcmV0dXJuXHJcbiAgICB9XHJcbiAgICBpZiAoZXYucG9zdF90eXBlICE9PSAnbWVzc2FnZScgJiYgZXYucG9zdF90eXBlICE9PSAnbWVzc2FnZV9zZW50JykgcmV0dXJuXHJcbiAgICBjb25zdCBib3RVaW4gPSBjdXJyZW50U2VsZlVpbigpXHJcbiAgICBpZiAoaXNTZWxmKGV2LCBib3RVaW4pIHx8IGlzRW1wdHkoZXYpKSByZXR1cm5cclxuXHJcbiAgICBjb25zdCByZWMgPSB0b0ZlZWRSZWNvcmQoZXYsIGNoYXRJZCwgbnVsbCwgeyBzZWxmVWluOiBib3RVaW4gfSlcclxuICAgIC8vIFx1NUU0Mlx1N0I0OVx1NTQ3RFx1NEUyRFx1RkYwOFx1OTFDRFx1NTkwRFx1NjI5NVx1OTAxMlx1RkYwOVx1NEUwRFx1NTE4RFx1NTIwNlx1NTNEMVx1RkYwQ1x1OTA3Rlx1NTE0RFx1NEUwQlx1NkUzOFx1NjI4QVx1NTQwQ1x1NEUwMFx1Njc2MVx1NTkwNFx1NzQwNlx1NEUyNFx1NkIyMVxyXG4gICAgaWYgKGZlZWQuYXBwZW5kKFtyZWNdKSA+IDApIHtcclxuICAgICAgbG9nPy5kZWJ1ZyhgJHtjaGF0SWR9IFske3JlYy5zcmN9XSAke3JlYy5uaWNrfSgke3JlYy51aWR9KTogJHtyZWMudGV4dH1gKVxyXG4gICAgICBkaXNwYXRjaChyZWMpXHJcbiAgICB9XHJcbiAgfVxyXG5cclxuICByZXR1cm4ge1xyXG4gICAgb25FdmVudChldjogT25lYm90RXZlbnQpOiB2b2lkIHtcclxuICAgICAgdHJ5IHtcclxuICAgICAgICBoYW5kbGUoZXYpXHJcbiAgICAgIH0gY2F0Y2ggKGVycm9yKSB7XHJcbiAgICAgICAgbG9nPy53YXJuKGBcdTRFOEJcdTRFRjZcdTUxNjVcdTUzRTNcdTU5MDRcdTc0MDZcdTU5MzFcdThEMjVcdUZGMUEke2Vycm9yIGluc3RhbmNlb2YgRXJyb3IgPyBlcnJvci5tZXNzYWdlIDogU3RyaW5nKGVycm9yKX1gKVxyXG4gICAgICB9XHJcbiAgICB9LFxyXG4gIH1cclxufVxyXG4iLCAiLy8gTHVtYSBcdTAwQjcgXHU2MTFGXHU3N0U1XHU1QzQyXHU4RkQwXHU4ODRDXHU2NUY2XHU4OEM1XHU5MTREXHVGRjFBXHU2MjhBXHU2NzQzXHU5NjUwIC8gZmVlZCAvIFx1NkUzOFx1NjgwNyAvIFx1N0YzQVx1NTNFMyAvIFx1NTZERVx1ODg2NSAvIFx1NEU4Qlx1NEVGNlx1NTE2NVx1NTNFM1x1NEUzMlx1NjIxMFx1NEUwMFx1NEUyQVx1NTM1NVx1NEY4QlxyXG4vL1xyXG4vLyBcdThGRDlcdTY2MkZcdTZCNjVcdTlBQTQgNyBcdTc2ODRcdTY3MDBcdTVDMEZcdTg4QzVcdTkxNERcdTVDNDJcdUZGMDhcdTVCOENcdTY1NzRcdTVCQkZcdTRFM0JcdTg4QzVcdTkxNERcdTU3MjhcdTU0MEVcdTdFRURcdTZCNjVcdTlBQTRcdUZGMDlcdUZGMUFcclxuLy8gICAtIFx1OERFRlx1NzUzMVx1NUM0Mlx1NTNFQVx1NjJGRlx1OEZEOVx1NEUwMFx1NEUyQVx1NTFGQVx1NTNFM1x1RkYwQ1x1NEUwRFx1NTE3M1x1NUZDM1x1NEUwQlx1OTc2Mlx1NTQwNCBzdG9yZSBcdTYwMEVcdTRFNDhcdTVFRkFcdUZGMUJcclxuLy8gICAtIGdyYW50UmVhZCBcdThGRDRcdTU2REUgY2hhbmdlZDp0cnVlIFx1NjVGNlx1N0FDQlx1NTIzQlx1NjI4QVx1NEYxQVx1OEJERFx1NjM5Mlx1OEZEQlx1NTZERVx1ODg2NVx1OTYxRlx1NTIxN1x1RkYwOFx1OEZEOVx1NEUwMFx1NkI2NVx1NTcyOFx1OEZEOVx1OTFDQ1x1NjNBNVx1RkYwOVx1RkYxQlxyXG4vLyAgIC0gXHU1NkRFXHU4ODY1XHU4RkRCXHU1RUE2XHU2NTM2XHU2MjEwXHU0RTAwXHU0RUZEXHU1MTg1XHU1QjU4XHU1RkVCXHU3MTY3XHVGRjBDXHU5NzYyXHU2NzdGXHU4RjZFXHU4QkUyIC9iYWNrZmlsbCBcdTVDMzFcdTgwRkRcdTc3MEJcdTUyMzBcdTMwMENcdTZCNjNcdTU3MjhcdTU0MENcdTZCNjVcdUZGMUFkb25lL3RvdGFsXHUzMDBEXHVGRjFCXHJcbi8vICAgLSBcdTYzMDlcdTRGMUFcdThCRERcdTZFMDVcdTk2NjRcdTdFREZcdTRFMDBcdThENzBcdThGRDlcdTkxQ0NcdUZGMUFmZWVkIFx1ODg0QyArIFx1NkUzOFx1NjgwNyArIFx1N0YzQVx1NTNFM1x1NEUwMFx1OEQ3N1x1NTIyMFx1RkYwQ1x1NUU3Nlx1NTE5OVx1NEUwMFx1Njc2MSBhdWRpdCBcdTc1NTlcdTc1RDVcdTMwMDJcclxuXHJcbmltcG9ydCB0eXBlIHsgTG9nU2luayB9IGZyb20gJy4uL2NvcmUvbG9nZ2VyLmpzJ1xyXG5pbXBvcnQgeyByZWRhY3QgfSBmcm9tICcuLi9jb3JlL3JlZGFjdC5qcydcclxuaW1wb3J0IHsgZGF0YURpciBhcyBsdW1hRGF0YURpciB9IGZyb20gJy4uL2NvcmUvc3RvcmUuanMnXHJcbmltcG9ydCB7IGNyZWF0ZUFjY2Vzc1N0b3JlIH0gZnJvbSAnLi9hY2Nlc3MuanMnXHJcbmltcG9ydCB0eXBlIHsgQWNjZXNzU3RvcmUsIENoYXRQZXJtcyB9IGZyb20gJy4vYWNjZXNzLmpzJ1xyXG5pbXBvcnQgdHlwZSB7IEhpc3RvcnlNc2cgfSBmcm9tICcuL2hpc3RvcnkuanMnXHJcbmltcG9ydCB7IGNyZWF0ZUF1ZGl0IH0gZnJvbSAnLi9hdWRpdC5qcydcclxuaW1wb3J0IHR5cGUgeyBBdWRpdFN0b3JlIH0gZnJvbSAnLi9hdWRpdC5qcydcclxuaW1wb3J0IHsgY3JlYXRlQmFja2ZpbGxXb3JrZXIgfSBmcm9tICcuL2JhY2tmaWxsLmpzJ1xyXG5pbXBvcnQgdHlwZSB7IEJhY2tmaWxsUHJvZ3Jlc3MsIEJhY2tmaWxsUmVhc29uLCBCYWNrZmlsbFdvcmtlciB9IGZyb20gJy4vYmFja2ZpbGwuanMnXHJcbmltcG9ydCB7IG9wZW5DdXJzb3JzLCBvcGVuR2FwcyB9IGZyb20gJy4vY3Vyc29ycy5qcydcclxuaW1wb3J0IHR5cGUgeyBDdXJzb3JTdG9yZSwgR2FwU3RvcmUgfSBmcm9tICcuL2N1cnNvcnMuanMnXHJcbmltcG9ydCB7IG9wZW5GZWVkIH0gZnJvbSAnLi9mZWVkLmpzJ1xyXG5pbXBvcnQgdHlwZSB7IEZlZWQgfSBmcm9tICcuL2ZlZWQuanMnXHJcbmltcG9ydCB7IGNyZWF0ZUluZ3Jlc3MgfSBmcm9tICcuL2luZ3Jlc3MuanMnXHJcbmltcG9ydCB0eXBlIHsgSW5ncmVzcyB9IGZyb20gJy4vaW5ncmVzcy5qcydcclxuaW1wb3J0IHR5cGUgeyBGZWVkUmVjb3JkIH0gZnJvbSAnLi90eXBlcy5qcydcclxuXHJcbi8qKiBcdTk3NjJcdTY3N0ZcdTRFMEFcdTg5ODFcdTc3MEJcdTc2ODRcdTU2REVcdTg4NjVcdThGREJcdTVFQTZcdTVGRUJcdTcxNjdcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBCYWNrZmlsbFZpZXcge1xyXG4gIC8qKiBcdTZCNjNcdTU3MjhcdTU2REVcdTg4NjVcdTc2ODRcdTRGMUFcdThCRERcdTRFMEVcdThGREJcdTVFQTZcdUZGMUJcdTdBN0FcdTk1RjJcdTY1RjZcdTRFM0EgbnVsbFx1MzAwMiAqL1xyXG4gIGN1cnJlbnQ6IHsgY2hhdElkOiBzdHJpbmc7IGRvbmU6IG51bWJlcjsgdG90YWw6IG51bWJlciB9IHwgbnVsbFxyXG4gIC8qKiBcdTVERjJcdTUxNjVcdTk2MUZcdTRGNDZcdThGRDhcdTZDQTFcdThERDFcdTVCOENcdTc2ODRcdTRGNUNcdTRFMUFcdTY1NzBcdUZGMDhcdTU0MkJcdTZCNjNcdTU3MjhcdThERDFcdTc2ODRcdUZGMDlcdTMwMDIgKi9cclxuICBwZW5kaW5nOiBudW1iZXJcclxuICAvKiogXHU2NzAwXHU4RkQxXHU0RTAwXHU2QjIxXHU1NkRFXHU4ODY1XHU1QjhDXHU2MjEwXHU3Njg0XHU0RjFBXHU4QkREXHVGRjFCXHU0RTAwXHU2QjIxXHU5MEZEXHU2Q0ExXHU4REQxXHU4RkM3XHU2NUY2XHU0RTNBIG51bGxcdTMwMDIgKi9cclxuICBsYXN0OiB7IGNoYXRJZDogc3RyaW5nOyBhdDogbnVtYmVyIH0gfCBudWxsXHJcbn1cclxuXHJcbi8qKiBcdTY1MzlcdTY3NDNcdTk2NTBcdTc2ODRcdTdFRDNcdTY3OUNcdUZGMDhcdTc2RjRcdTYzQTVcdTdFRDlcdTk3NjJcdTY3N0ZcdTYzQTVcdTUzRTNcdTVGNTNcdTU0Q0RcdTVFOTRcdTRGNTNcdUZGMDlcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBBY2Nlc3NDaGFuZ2Uge1xyXG4gIC8qKiBcdTRGMUFcdThCREQgaWRcdTMwMDIgKi9cclxuICBjaGF0SWQ6IHN0cmluZ1xyXG4gIC8qKiBcdTY1MzlcdTVCOENcdTRFNEJcdTU0MEVcdTc2ODRcdThCRkJcdTY3NDNcdTk2NTBcdTMwMDIgKi9cclxuICByZWFkOiBib29sZWFuXHJcbiAgLyoqIFx1NjUzOVx1NUI4Q1x1NEU0Qlx1NTQwRVx1NzY4NFx1NTE5OVx1Njc0M1x1OTY1MFx1MzAwMiAqL1xyXG4gIHdyaXRlOiBib29sZWFuXHJcbiAgLyoqIFx1NjcyQ1x1NkIyMVx1NjYyRlx1NTQyNlx1NzcxRlx1NzY4NFx1NjUzOVx1NEU4Nlx1Njc0M1x1OTY1MFx1RkYwOFx1OTFDRFx1NTkwRFx1NjM4OFx1NEU4OFx1NEUzQSBmYWxzZVx1RkYwOVx1MzAwMiAqL1xyXG4gIGNoYW5nZWQ6IGJvb2xlYW5cclxuICAvKiogXHU2NjJGXHU1NDI2XHU1NkUwXHU2QjY0XHU1NDJGXHU1MkE4XHU0RTg2XHU1Mzg2XHU1M0YyXHU1NkRFXHU4ODY1XHUzMDAyICovXHJcbiAgYmFja2ZpbGxTdGFydGVkOiBib29sZWFuXHJcbiAgLyoqIFx1NUI4Q1x1NjU3NFx1Njc0M1x1OTY1MFx1OEJCMFx1NUY1NVx1RkYwOFx1NTQyQlx1NjM4OFx1NEU4OCAvIFx1NjRBNFx1OTUwMFx1NjVGNlx1NTIzQlx1RkYwOVx1MzAwMiAqL1xyXG4gIHBlcm1zOiBDaGF0UGVybXNcclxufVxyXG5cclxuLyoqIFx1NjMwOVx1NEYxQVx1OEJERFx1NkUwNVx1OTY2NFx1NzY4NFx1N0VEM1x1Njc5Q1x1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIFJlbW92ZVJlc3VsdCB7XHJcbiAgLyoqIFx1NEYxQVx1OEJERCBpZFx1MzAwMiAqL1xyXG4gIGNoYXRJZDogc3RyaW5nXHJcbiAgLyoqIFx1NTIyMFx1NjM4OVx1NzY4NFx1NkQ4OFx1NjA2Rlx1Njc2MVx1NjU3MFx1MzAwMiAqL1xyXG4gIHJlbW92ZWQ6IG51bWJlclxyXG4gIC8qKiBcdTZFMzhcdTY4MDdcdTY2MkZcdTU0MjZcdTRFMDBcdTVFNzZcdTUyMjBcdTk2NjRcdTMwMDIgKi9cclxuICBjdXJzb3JzOiBib29sZWFuXHJcbiAgLyoqIFx1NTIyMFx1NjM4OVx1NzY4NFx1N0YzQVx1NTNFM1x1Njc2MVx1NjU3MFx1MzAwMiAqL1xyXG4gIGdhcHM6IG51bWJlclxyXG59XHJcblxyXG4vKiogXHU1MjFCXHU1RUZBXHU4RkQwXHU4ODRDXHU2NUY2XHU5NzAwXHU4OTgxXHU3Njg0XHU0RjlEXHU4RDU2XHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgRmVlZFJ1bnRpbWVPcHRpb25zIHtcclxuICAvKiogXHU2M0QyXHU0RUY2XHU2NTcwXHU2MzZFXHU2ODM5XHU3NkVFXHU1RjU1XHVGRjFCXHU0RTBEXHU0RjIwXHU3NTI4IHN0b3JlLnRzIFx1NzY4NCBkYXRhRGlyKClcdUZGMDhcdTUzRDcgTFVNQV9EQVRBX0RJUiBcdTVGNzFcdTU0Q0RcdUZGMDlcdTMwMDIgKi9cclxuICBkYXRhRGlyPzogc3RyaW5nXHJcbiAgLyoqIFx1NEUzQlx1NEVCQSBRUSBcdTUzRjdcdUZGMUFcdTRFM0JcdTRFQkFcdTc5QzFcdTgwNEFcdTYwNTJcdThCRkJcdTUxOTlcdTMwMDFcdTRFMERcdTg0M0QgYWNjZXNzLmpzb25cdTMwMDJcclxuICAgKiAgXHU0RjIwXHU1MUZEXHU2NTcwXHU2NUY2XHU2QkNGXHU2QjIxXHU3M0IwXHU1M0Q2XHVGRjA4XHU5NzYyXHU2NzdGXHU2NTM5XHU1M0Y3XHU1NDBFXHU3QUNCXHU1MzczXHU3NTFGXHU2NTQ4XHVGRjA5XHUzMDAyICovXHJcbiAgb3duZXJVaW46IHN0cmluZyB8ICgoKSA9PiBzdHJpbmcpXHJcbiAgLyoqIFx1NjczQVx1NTY2OFx1NEVCQSBRUSBcdTUzRjdcdUZGMUFcdTc4NkNcdThGQzdcdTZFRTRcdTgxRUFcdTUzRDFcdTZEODhcdTYwNkZcdTMwMDFcdTUyMjRcdTVCOUEgYXRCb3RcdTMwMDIgKi9cclxuICBzZWxmVWluOiBzdHJpbmcgfCAoKCkgPT4gc3RyaW5nKVxyXG4gIC8qKiBcdTUzRDZcdTVGNTNcdTUyNERcdTY1RjZcdTUyM0JcdUZGMENcdTlFRDhcdThCQTQgRGF0ZS5ub3dcdUZGMUJcdTZENEJcdThCRDVcdTZDRThcdTUxNjVcdTUwNDdcdTY1RjZcdTk0OUZcdTMwMDIgKi9cclxuICBub3c/OiAoKSA9PiBudW1iZXJcclxuICAvKiogXHU2NUU1XHU1RkQ3XHU1MUZBXHU1M0UzXHUzMDAyICovXHJcbiAgbG9nPzogTG9nU2lua1xyXG4gIC8qKiBcdTYyQzlcdTRFMDBcdTk4NzVcdTUzODZcdTUzRjJcdUZGMUJcdThGREVcdTYzQTVcdTVDNDJcdTYzQTVcdTU5N0RcdTU0MEVcdTc1MzFcdTg4QzVcdTkxNERcdTVDNDJcdTZDRThcdTUxNjVcdUZGMENcdTRFMERcdTRGMjBcdTY1RjZcdTU2REVcdTg4NjVcdTUzRUFcdThCQjBcdTY1RTVcdTVGRDdcdTMwMDIgKi9cclxuICBmZXRjaD86IChjaGF0SWQ6IHN0cmluZywgcGFnZTogeyBzZXE/OiBudW1iZXI7IGNvdW50OiBudW1iZXIgfSkgPT4gUHJvbWlzZTxIaXN0b3J5TXNnW10+XHJcbiAgLyoqIFx1NkJDRlx1NzlDRFx1NTZERVx1ODg2NVx1NTM5Rlx1NTZFMFx1NzY4NFx1NkIyMVx1NjU3MFx1NEUwQVx1OTY1MFx1RkYwQ1x1OUVEOFx1OEJBNCA1MDAgLyAyMDAgLyA1MFx1MzAwMiAqL1xyXG4gIGxpbWl0cz86IFJlY29yZDxCYWNrZmlsbFJlYXNvbiwgbnVtYmVyPlxyXG4gIC8qKiBcdTUzNTVcdTk4NzVcdTY3NjFcdTY1NzBcdUZGMENcdTlFRDhcdThCQTQgNTBcdTMwMDIgKi9cclxuICBwYWdlU2l6ZT86IG51bWJlclxyXG4gIC8qKiBcdTc2RjhcdTkwQkJcdTRFMjRcdTZCMjFcdThCRjdcdTZDNDJcdTRFNEJcdTk1RjRcdTc2ODRcdTdCNDlcdTVGODVcdUZGMENcdTlFRDhcdThCQTQgNTAwbXNcdTMwMDIgKi9cclxuICByZXF1ZXN0SW50ZXJ2YWxNcz86IG51bWJlclxyXG4gIC8qKiBcdTdCNDlcdTVGODVcdTVCOUVcdTczQjBcdUZGMUJcdTZENEJcdThCRDVcdTZDRThcdTUxNjVcdTMwMENcdTUzRUFcdTYzQThcdThGREJcdTUwNDdcdTY1RjZcdTk0OUZcdTMwMERcdTc2ODRcdTcyNDhcdTY3MkNcdTMwMDIgKi9cclxuICBzbGVlcD86IChtczogbnVtYmVyKSA9PiBQcm9taXNlPHZvaWQ+XHJcbiAgLyoqIFx1ODQzRFx1NzZEOFx1NTQwRVx1NzY4NFx1NTIwNlx1NTNEMVx1NTFGQVx1NTNFM1x1RkYwOFNpZ25hbCAvIFx1NEYxQVx1OEJERFx1OERFRlx1NzUzMVx1NzY4NFx1NjMwMlx1NzBCOVx1RkYwOVx1RkYxQlx1OUVEOFx1OEJBNFx1NEVDMFx1NEU0OFx1OTBGRFx1NEUwRFx1NTA1QVx1MzAwMiAqL1xyXG4gIGRpc3BhdGNoPzogKHJlYzogRmVlZFJlY29yZCkgPT4gdm9pZFxyXG59XHJcblxyXG4vKiogXHU4RkQwXHU4ODRDXHU2NUY2XHU1MUZBXHU1M0UzXHVGRjFBXHU4REVGXHU3NTMxXHU0RTBFXHU5NzYyXHU2NzdGXHU1M0VBXHU4QkE0XHU4RkQ5XHU0RTAwXHU1QzQyXHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgRmVlZFJ1bnRpbWUge1xyXG4gIC8qKiBcdTY3NDNcdTk2NTBcdTcwRURcdTg4NjhcdTMwMDIgKi9cclxuICBhY2Nlc3M6IEFjY2Vzc1N0b3JlXHJcbiAgLyoqIFx1NkQ4OFx1NjA2Rlx1NUI1OFx1NTBBOFx1MzAwMiAqL1xyXG4gIGZlZWQ6IEZlZWRcclxuICAvKiogXHU2RTM4XHU2ODA3XHUzMDAyICovXHJcbiAgY3Vyc29yczogQ3Vyc29yU3RvcmVcclxuICAvKiogXHU3RjNBXHU1M0UzXHUzMDAyICovXHJcbiAgZ2FwczogR2FwU3RvcmVcclxuICAvKiogXHU2NTRGXHU2MTFGXHU1MkE4XHU0RjVDXHU3NTU5XHU3NUQ1XHUzMDAyICovXHJcbiAgYXVkaXQ6IEF1ZGl0U3RvcmVcclxuICAvKiogXHU1NkRFXHU4ODY1XHU5NjFGXHU1MjE3XHUzMDAyICovXHJcbiAgYmFja2ZpbGw6IEJhY2tmaWxsV29ya2VyXHJcbiAgLyoqIFx1NEU4Qlx1NEVGNlx1NTE2NVx1NTNFM1x1RkYwOFx1OEZERVx1NjNBNVx1NUM0Mlx1NjNBNVx1NEUwQVx1NTQwRVx1NzUzMVx1NUI4M1x1NTU4Mlx1NEU4Qlx1NEVGNlx1RkYwOVx1MzAwMiAqL1xyXG4gIGluZ3Jlc3M6IEluZ3Jlc3NcclxuICAvKiogXHU2MzkyXHU0RTAwXHU2QjIxIHJlc3RhcnQgXHU1NkRFXHU4ODY1XHVGRjA4XHU0RTNCXHU0RUJBXHU3OUMxXHU4MDRBICsgXHU1REYyXHU2Mzg4XHU2NzQzXHU0RjFBXHU4QkREXHVGRjA5XHVGRjBDXHU4ODY1XHU0RTBBIERTSCBcdTUxNzNcdTk1RURcdTY3MUZcdTk1RjRcdTc2ODRcdTZEODhcdTYwNkZcdUZGMUJcdTUzRUZcdTkxQ0RcdTU5MERcdThDMDNcdTc1MjhcdUZGMENcdTVFNDJcdTdCNDlcdTk3NjAgZmVlZCBcdTRFMEVcdTZFMzhcdTY4MDdcdTMwMDIgKi9cclxuICBzdGFydCgpOiB2b2lkXHJcbiAgLyoqIFx1NUI5RVx1NjVGNlx1OEZERVx1NjNBNVx1NjVBRFx1N0VCRlx1NTQwRVx1OTFDRFx1NjVCMFx1OEZERVx1NEUwQVx1RkYwOGZyb21cdTIxOTJ0byBcdTdBOTdcdTUzRTNcdTZDQTFcdTU3MjhcdTY1MzZcdUZGMDlcdUZGMUFcdTdFRDlcdTYzODhcdTY3NDNcdTRGMUFcdThCRERcdThCQjBcdTdGM0FcdTUzRTNcdTVFNzZcdTYzOTIgcmVjb25uZWN0IFx1NTZERVx1ODg2NVx1MzAwMiAqL1xyXG4gIG5vdGVEaXNjb25uZWN0KGZyb206IG51bWJlciwgdG86IG51bWJlcik6IHZvaWRcclxuICAvKiogXHU2NTM5XHU4QkZCIC8gXHU1MTk5XHU2NzQzXHU5NjUwXHVGRjFCXHU2Mzg4XHU0RTg4XHU4QkZCXHU2NzQzXHU5NjUwXHU0RTE0XHU3NzFGXHU3Njg0XHU1M0Q4XHU2NkY0XHU2NUY2XHU4MUVBXHU1MkE4XHU2MzkyXHU1NkRFXHU4ODY1XHUzMDAyICovXHJcbiAgc2V0QWNjZXNzKGNoYXRJZDogc3RyaW5nLCBwYXRjaDogeyByZWFkPzogYm9vbGVhbjsgd3JpdGU/OiBib29sZWFuIH0pOiBBY2Nlc3NDaGFuZ2VcclxuICAvKiogXHU1M0Q2XHU1NkRFXHU4ODY1XHU4RkRCXHU1RUE2XHU1RkVCXHU3MTY3XHVGRjA4XHU5NzYyXHU2NzdGXHU4RjZFXHU4QkUyXHVGRjA5XHUzMDAyICovXHJcbiAgYmFja2ZpbGxTdGF0ZSgpOiBCYWNrZmlsbFZpZXdcclxuICAvKiogXHU2MzA5XHU0RjFBXHU4QkREXHU2RTA1XHU5NjY0XHU2RDg4XHU2MDZGXHUzMDAxXHU2RTM4XHU2ODA3XHUzMDAxXHU3RjNBXHU1M0UzXHU1RTc2XHU3NTU5XHU3NUQ1XHUzMDAyICovXHJcbiAgcmVtb3ZlQ2hhdChjaGF0SWQ6IHN0cmluZywgdmlhPzogc3RyaW5nKTogUHJvbWlzZTxSZW1vdmVSZXN1bHQ+XHJcbiAgLyoqIFx1N0I0OVx1NTZERVx1ODg2NVx1OTYxRlx1NTIxN1x1OEREMVx1NUI4Q1x1RkYwOFx1NkQ0Qlx1OEJENVx1NEUwRVx1NTM3OFx1OEY3RFx1NjVGNlx1NzUyOFx1RkYwOVx1MzAwMiAqL1xyXG4gIGlkbGUoKTogUHJvbWlzZTx2b2lkPlxyXG4gIC8qKiBcdTVGM0FcdTUyMzYgZmx1c2ggXHU1RTc2XHU1MDVDXHU1QjlBXHU2NUY2XHU1NjY4XHVGRjA4XHU2MzAyXHU1QkJGXHU0RTNCXHU3NTFGXHU1NDdEXHU1NDY4XHU2NzFGXHVGRjA5XHUzMDAyICovXHJcbiAgY2xvc2UoKTogUHJvbWlzZTx2b2lkPlxyXG59XHJcblxyXG4vKiogXHU1NkRFXHU4ODY1XHU0RTBBXHU5NjUwXHU5RUQ4XHU4QkE0XHU1MDNDXHVGRjFBXHU5OTk2XHU2QjIxXHU2Mzg4XHU0RTg4IC8gXHU1RjAwXHU2NzNBXHU4ODY1XHU5RjUwIC8gXHU5MUNEXHU4RkRFXHU4ODY1XHU5RjUwXHUzMDAyICovXHJcbmNvbnN0IERFRkFVTFRfTElNSVRTOiBSZWNvcmQ8QmFja2ZpbGxSZWFzb24sIG51bWJlcj4gPSB7IGdyYW50OiA1MDAsIHJlc3RhcnQ6IDIwMCwgcmVjb25uZWN0OiA1MCB9XHJcblxyXG4vKipcclxuICogXHU2Nzg0XHU5MDIwXHU4RkQwXHU4ODRDXHU2NUY2XHVGRjFBXHU2MjQwXHU2NzA5IHN0b3JlIFx1NTE3MVx1NzUyOFx1NEUwMFx1NEUyQVx1NjU3MFx1NjM2RVx1NzZFRVx1NUY1NVx1NEUwRVx1NjVGNlx1OTQ5Rlx1MzAwMlxyXG4gKiBAcGFyYW0gb3B0aW9ucyBcdTg5QzEgRmVlZFJ1bnRpbWVPcHRpb25zXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1OEZEMFx1ODg0Q1x1NjVGNlx1NTFGQVx1NTNFM1x1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIGNyZWF0ZUZlZWRSdW50aW1lKG9wdGlvbnM6IEZlZWRSdW50aW1lT3B0aW9ucyk6IEZlZWRSdW50aW1lIHtcclxuICBjb25zdCBub3cgPSBvcHRpb25zLm5vdyA/PyBEYXRlLm5vd1xyXG4gIGNvbnN0IGxvZyA9IG9wdGlvbnMubG9nXHJcbiAgY29uc3QgZGlyID0gb3B0aW9ucy5kYXRhRGlyID8/IGx1bWFEYXRhRGlyKClcclxuXHJcbiAgY29uc3QgYWNjZXNzID0gY3JlYXRlQWNjZXNzU3RvcmUoeyBkYXRhRGlyOiBkaXIsIG93bmVyVWluOiBvcHRpb25zLm93bmVyVWluLCBub3csIGxvZyB9KVxyXG4gIGNvbnN0IGZlZWQgPSBvcGVuRmVlZCh7IGRhdGFEaXI6IGRpciwgbm93LCBsb2cgfSlcclxuICBjb25zdCBjdXJzb3JzID0gb3BlbkN1cnNvcnMoeyBkYXRhRGlyOiBkaXIsIGxvZyB9KVxyXG4gIGNvbnN0IGdhcHMgPSBvcGVuR2Fwcyh7IGRhdGFEaXI6IGRpciwgbG9nIH0pXHJcbiAgY29uc3QgYXVkaXQgPSBjcmVhdGVBdWRpdCh7IGRhdGFEaXI6IGRpciwgbm93LCBsb2cgfSlcclxuXHJcbiAgLyoqIFx1NkI2M1x1NTcyOFx1OEREMVx1NzY4NFx1NEYxQVx1OEJERFx1OEZEQlx1NUVBNlx1RkYxQlx1N0E3QVx1OTVGMlx1NjVGNlx1NEUzQSBudWxsXHUzMDAyICovXHJcbiAgbGV0IGN1cnJlbnQ6IHsgY2hhdElkOiBzdHJpbmc7IGRvbmU6IG51bWJlcjsgdG90YWw6IG51bWJlciB9IHwgbnVsbCA9IG51bGxcclxuICAvKiogXHU1REYyXHU1MTY1XHU5NjFGXHU0RjQ2XHU4RkQ4XHU2Q0ExXHU4REQxXHU1QjhDXHU3Njg0XHU0RjVDXHU0RTFBXHU2NTcwXHUzMDAyICovXHJcbiAgbGV0IHBlbmRpbmcgPSAwXHJcbiAgLyoqIFx1NjcwMFx1OEZEMVx1NEUwMFx1NkIyMVx1NTZERVx1ODg2NVx1NUI4Q1x1NjIxMFx1NzY4NFx1NEYxQVx1OEJERFx1MzAwMiAqL1xyXG4gIGxldCBsYXN0OiB7IGNoYXRJZDogc3RyaW5nOyBhdDogbnVtYmVyIH0gfCBudWxsID0gbnVsbFxyXG5cclxuICBjb25zdCBiYWNrZmlsbCA9IGNyZWF0ZUJhY2tmaWxsV29ya2VyKHtcclxuICAgIGZlZWQsXHJcbiAgICBjdXJzb3JzLFxyXG4gICAgZ2FwcyxcclxuICAgIGZldGNoOlxyXG4gICAgICBvcHRpb25zLmZldGNoID8/XHJcbiAgICAgIChhc3luYyAoKSA9PiB7XHJcbiAgICAgICAgdGhyb3cgbmV3IEVycm9yKCdPbmVCb3QgXHU3RjUxXHU1MTczXHU4RkQ4XHU2Q0ExXHU2M0E1XHU1MTY1XHVGRjBDXHU1NkRFXHU4ODY1XHU2NjgyXHU0RTBEXHU1M0VGXHU3NTI4JylcclxuICAgICAgfSksXHJcbiAgICBsaW1pdHM6IG9wdGlvbnMubGltaXRzID8/IERFRkFVTFRfTElNSVRTLFxyXG4gICAgcGFnZVNpemU6IG9wdGlvbnMucGFnZVNpemUsXHJcbiAgICByZXF1ZXN0SW50ZXJ2YWxNczogb3B0aW9ucy5yZXF1ZXN0SW50ZXJ2YWxNcyxcclxuICAgIHNsZWVwOiBvcHRpb25zLnNsZWVwLFxyXG4gICAgbm93LFxyXG4gICAgc2VsZlVpbjogb3B0aW9ucy5zZWxmVWluLFxyXG4gICAgbG9nLFxyXG4gIH0pXHJcblxyXG4gIGJhY2tmaWxsLm9uUHJvZ3Jlc3MoKHByb2dyZXNzOiBCYWNrZmlsbFByb2dyZXNzKTogdm9pZCA9PiB7XHJcbiAgICBjdXJyZW50ID0geyBjaGF0SWQ6IHByb2dyZXNzLmNoYXRJZCwgZG9uZTogcHJvZ3Jlc3MuZG9uZSwgdG90YWw6IHByb2dyZXNzLnRvdGFsIH1cclxuICB9KVxyXG4gIGJhY2tmaWxsLm9uRG9uZSgoZG9uZSk6IHZvaWQgPT4ge1xyXG4gICAgcGVuZGluZyA9IE1hdGgubWF4KDAsIHBlbmRpbmcgLSAxKVxyXG4gICAgaWYgKGN1cnJlbnQ/LmNoYXRJZCA9PT0gZG9uZS5jaGF0SWQpIGN1cnJlbnQgPSBudWxsXHJcbiAgICBsYXN0ID0geyBjaGF0SWQ6IGRvbmUuY2hhdElkLCBhdDogbm93KCkgfVxyXG4gIH0pXHJcblxyXG4gIGNvbnN0IGluZ3Jlc3MgPSBjcmVhdGVJbmdyZXNzKHtcclxuICAgIGFjY2VzcyxcclxuICAgIGZlZWQsXHJcbiAgICBkaXNwYXRjaDogb3B0aW9ucy5kaXNwYXRjaCA/PyAoKCkgPT4ge30pLFxyXG4gICAgc2VsZlVpbjogb3B0aW9ucy5zZWxmVWluLFxyXG4gICAgbG9nLFxyXG4gIH0pXHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NjI4QVx1NEYxQVx1OEJERFx1NjM5Mlx1OEZEQlx1NTZERVx1ODg2NVx1OTYxRlx1NTIxN1x1RkYwQ1x1NUU3Nlx1OEJCMFx1OEQyNlx1N0I0OVx1NUI4M1x1N0VEM1x1Njc1Rlx1MzAwMlxyXG4gICAqIEBwYXJhbSBjaGF0SWQgXHU0RjFBXHU4QkREIGlkXHUzMDAyXHJcbiAgICogQHBhcmFtIHJlYXNvbiBcdTU2REVcdTg4NjVcdTUzOUZcdTU2RTBcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBlbnF1ZXVlQmFja2ZpbGwoY2hhdElkOiBzdHJpbmcsIHJlYXNvbjogQmFja2ZpbGxSZWFzb24pOiB2b2lkIHtcclxuICAgIHBlbmRpbmcgKz0gMVxyXG4gICAgYmFja2ZpbGwuZW5xdWV1ZSh7IGNoYXRJZCwgcmVhc29uIH0pXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTUzRDZcdTY3RDBcdTRGMUFcdThCRERcdTc2ODRcdTVCOENcdTY1NzRcdTY3NDNcdTk2NTBcdUZGMUJcdTZDQTFcdTY3MDlcdThCQjBcdTVGNTVcdTY1RjZcdTYzMDlcdTlFRDhcdThCQTRcdTUwM0MgKyBcdTVGNTNcdTRFMEJcdTVGMDBcdTUxNzNcdTYyRkNcdTRFMDBcdTY4M0NcdTMwMDJcclxuICAgKiBAcGFyYW0gY2hhdElkIFx1NEYxQVx1OEJERCBpZFx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1Njc0M1x1OTY1MFx1OEJCMFx1NUY1NVx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIHBlcm1zT2YoY2hhdElkOiBzdHJpbmcpOiBDaGF0UGVybXMge1xyXG4gICAgY29uc3QgZm91bmQgPSBhY2Nlc3MubGlzdCgpLmZpbmQoKGl0ZW0pID0+IGl0ZW0uY2hhdElkID09PSBjaGF0SWQpXHJcbiAgICBpZiAoZm91bmQpIHtcclxuICAgICAgcmV0dXJuIHtcclxuICAgICAgICByZWFkOiBmb3VuZC5yZWFkLFxyXG4gICAgICAgIHdyaXRlOiBmb3VuZC53cml0ZSxcclxuICAgICAgICByZWFkR3JhbnRlZEF0OiBmb3VuZC5yZWFkR3JhbnRlZEF0LFxyXG4gICAgICAgIHdyaXRlR3JhbnRlZEF0OiBmb3VuZC53cml0ZUdyYW50ZWRBdCxcclxuICAgICAgICByZXZva2VkUmVhZEF0OiBmb3VuZC5yZXZva2VkUmVhZEF0LFxyXG4gICAgICAgIHJldm9rZWRXcml0ZUF0OiBmb3VuZC5yZXZva2VkV3JpdGVBdCxcclxuICAgICAgfVxyXG4gICAgfVxyXG4gICAgcmV0dXJuIHtcclxuICAgICAgcmVhZDogYWNjZXNzLmNhblJlYWQoY2hhdElkKSxcclxuICAgICAgd3JpdGU6IGFjY2Vzcy5jYW5Xcml0ZShjaGF0SWQpLFxyXG4gICAgICByZWFkR3JhbnRlZEF0OiBudWxsLFxyXG4gICAgICB3cml0ZUdyYW50ZWRBdDogbnVsbCxcclxuICAgICAgcmV2b2tlZFJlYWRBdDogbnVsbCxcclxuICAgICAgcmV2b2tlZFdyaXRlQXQ6IG51bGwsXHJcbiAgICB9XHJcbiAgfVxyXG5cclxuICByZXR1cm4ge1xyXG4gICAgYWNjZXNzLFxyXG4gICAgZmVlZCxcclxuICAgIGN1cnNvcnMsXHJcbiAgICBnYXBzLFxyXG4gICAgYXVkaXQsXHJcbiAgICBiYWNrZmlsbCxcclxuICAgIGluZ3Jlc3MsXHJcblxyXG4gICAgc3RhcnQoKTogdm9pZCB7XHJcbiAgICAgIC8vIFx1NEUzQlx1NEVCQVx1NzlDMVx1ODA0QVx1NEUwRFx1NTcyOCBhY2Nlc3MubGlzdCgpIFx1OTFDQ1x1RkYwOFx1NjA1Mlx1OEJGQlx1NTE5OVx1MzAwMVx1NEUwRFx1ODQzRFx1NzZEOFx1RkYwOVx1RkYwQ1x1ODk4MVx1NTM1NVx1NzJFQ1x1NTJBMFx1OEZEQlx1Njc2NVxyXG4gICAgICBjb25zdCBjaGF0cyA9IG5ldyBTZXQ8c3RyaW5nPigpXHJcbiAgICAgIGNvbnN0IG93bmVyID0gYWNjZXNzLm93bmVyQ2hhdElkKClcclxuICAgICAgaWYgKG93bmVyICE9PSAnJykgY2hhdHMuYWRkKG93bmVyKVxyXG4gICAgICBmb3IgKGNvbnN0IGl0ZW0gb2YgYWNjZXNzLmxpc3QoKSkgaWYgKGl0ZW0ucmVhZCkgY2hhdHMuYWRkKGl0ZW0uY2hhdElkKVxyXG4gICAgICBmb3IgKGNvbnN0IGNoYXRJZCBvZiBjaGF0cykgZW5xdWV1ZUJhY2tmaWxsKGNoYXRJZCwgJ3Jlc3RhcnQnKVxyXG4gICAgICBpZiAoY2hhdHMuc2l6ZSA+IDApIGxvZz8uaW5mbyhgXHU1NDJGXHU1MkE4XHU1NkRFXHU4ODY1XHVGRjFBJHtjaGF0cy5zaXplfSBcdTRFMkFcdTRGMUFcdThCRERcdUZGMDhcdTU0MkJcdTRFM0JcdTRFQkFcdTc5QzFcdTgwNEFcdUZGMDlgKVxyXG4gICAgfSxcclxuXHJcbiAgICBub3RlRGlzY29ubmVjdChmcm9tOiBudW1iZXIsIHRvOiBudW1iZXIpOiB2b2lkIHtcclxuICAgICAgLy8gXHU1M0VBXHU2NzA5XHU2Mzg4XHU2NzQzXHU0RjFBXHU4QkREXHU2MjREXHU1M0VGXHU4MEZEXHU0RTIyXHU1QjlFXHU2NUY2XHU2RDg4XHU2MDZGXHVGRjBDXHU3RjNBXHU1M0UzXHU0RTVGXHU1QzMxXHU1M0VBXHU0RTNBXHU1QjgzXHU0RUVDXHU4QkIwXHJcbiAgICAgIGNvbnN0IGNoYXRzID0gbmV3IFNldDxzdHJpbmc+KClcclxuICAgICAgY29uc3Qgb3duZXIgPSBhY2Nlc3Mub3duZXJDaGF0SWQoKVxyXG4gICAgICBpZiAob3duZXIgIT09ICcnKSBjaGF0cy5hZGQob3duZXIpXHJcbiAgICAgIGZvciAoY29uc3QgaXRlbSBvZiBhY2Nlc3MubGlzdCgpKSBpZiAoaXRlbS5yZWFkKSBjaGF0cy5hZGQoaXRlbS5jaGF0SWQpXHJcbiAgICAgIGlmIChjaGF0cy5zaXplID09PSAwKSByZXR1cm5cclxuICAgICAgZm9yIChjb25zdCBjaGF0SWQgb2YgY2hhdHMpIHtcclxuICAgICAgICAvLyBcdTUxNDhcdThCQjBcdTdGM0FcdTUzRTNcdTUxOERcdTYzOTJcdTU2REVcdTg4NjVcdUZGMUFcdTU2REVcdTg4NjVcdTg4NjVcdTVGOTdcdTRFMEFcdTc2ODRcdTkwRThcdTUyMDZcdTRGMUFcdTg4QUJcdTVFNDJcdTdCNDlcdTdEMjJcdTVGMTVcdTYzMjFcdTRGNEZcdTkxQ0RcdTU5MERcdTUxNjVcdTVFOTNcdUZGMENcdTg4NjVcdTRFMERcdTRFMEFcdTc2ODRcdTc1NTlcdTc3NDBcdTdGM0FcdTUzRTNcdTUzRUZcdTg5RTNcdTkxQ0FcclxuICAgICAgICBnYXBzLnJlY29yZCh7IGNoYXRJZCwgYXQ6IHRvLCByZWFzb246ICdcdThGREVcdTYzQTVcdTRFMkRcdTY1QUQnLCBmcm9tQXQ6IGZyb20sIHRvQXQ6IHRvLCBiZjogJ3JlY29ubmVjdCcgfSlcclxuICAgICAgICBlbnF1ZXVlQmFja2ZpbGwoY2hhdElkLCAncmVjb25uZWN0JylcclxuICAgICAgfVxyXG4gICAgICBsb2c/LmluZm8oXHJcbiAgICAgICAgcmVkYWN0KGBcdTVCOUVcdTY1RjZcdThGREVcdTYzQTVcdTY1QURcdTdFQkYgJHtNYXRoLnJvdW5kKCh0byAtIGZyb20pIC8gMTAwMCl9IFx1NzlEMlx1NTQwRVx1NjA2Mlx1NTkwRFx1RkYxQSR7Y2hhdHMuc2l6ZX0gXHU0RTJBXHU0RjFBXHU4QkREXHU4QkIwXHU3RjNBXHU1M0UzXHU1RTc2XHU2MzkyXHU5MUNEXHU4RkRFXHU1NkRFXHU4ODY1YCksXHJcbiAgICAgIClcclxuICAgIH0sXHJcblxyXG4gICAgc2V0QWNjZXNzKGNoYXRJZDogc3RyaW5nLCBwYXRjaDogeyByZWFkPzogYm9vbGVhbjsgd3JpdGU/OiBib29sZWFuIH0pOiBBY2Nlc3NDaGFuZ2Uge1xyXG4gICAgICBsZXQgY2hhbmdlZCA9IGZhbHNlXHJcbiAgICAgIGxldCBiYWNrZmlsbFN0YXJ0ZWQgPSBmYWxzZVxyXG4gICAgICBpZiAocGF0Y2gucmVhZCA9PT0gdHJ1ZSkge1xyXG4gICAgICAgIGNvbnN0IHJlc3VsdCA9IGFjY2Vzcy5ncmFudFJlYWQoY2hhdElkKVxyXG4gICAgICAgIGNoYW5nZWQgPSBjaGFuZ2VkIHx8IHJlc3VsdC5jaGFuZ2VkXHJcbiAgICAgICAgaWYgKHJlc3VsdC5jaGFuZ2VkKSB7XHJcbiAgICAgICAgICBlbnF1ZXVlQmFja2ZpbGwoY2hhdElkLCAnZ3JhbnQnKVxyXG4gICAgICAgICAgYmFja2ZpbGxTdGFydGVkID0gdHJ1ZVxyXG4gICAgICAgIH1cclxuICAgICAgfSBlbHNlIGlmIChwYXRjaC5yZWFkID09PSBmYWxzZSkge1xyXG4gICAgICAgIGNoYW5nZWQgPSBhY2Nlc3MucmV2b2tlUmVhZChjaGF0SWQpLmNoYW5nZWQgfHwgY2hhbmdlZFxyXG4gICAgICB9XHJcbiAgICAgIGlmIChwYXRjaC53cml0ZSA9PT0gdHJ1ZSkgY2hhbmdlZCA9IGFjY2Vzcy5ncmFudFdyaXRlKGNoYXRJZCkuY2hhbmdlZCB8fCBjaGFuZ2VkXHJcbiAgICAgIGVsc2UgaWYgKHBhdGNoLndyaXRlID09PSBmYWxzZSkgY2hhbmdlZCA9IGFjY2Vzcy5yZXZva2VXcml0ZShjaGF0SWQpLmNoYW5nZWQgfHwgY2hhbmdlZFxyXG5cclxuICAgICAgY29uc3QgcGVybXMgPSBwZXJtc09mKGNoYXRJZClcclxuICAgICAgLy8gXHU0RjFBXHU4QkREIGlkIFx1NEUwRFx1NjYyRlx1NjU0Rlx1NjExRlx1NTAzQ1x1RkYwQ1x1NEY0Nlx1NEVDRFx1N0VERlx1NEUwMFx1OEZDNyByZWRhY3RcdUZGMENcdTkwN0ZcdTUxNERcdTVDMDZcdTY3NjVcdTY1RTVcdTVGRDdcdTkxQ0NcdTZERjdcdThGREJcdTUyMkJcdTc2ODRcdTVCNTdcdTZCQjVcclxuICAgICAgbG9nPy5pbmZvKFxyXG4gICAgICAgIHJlZGFjdChcclxuICAgICAgICAgIGBcdTRGMUFcdThCRERcdTY3NDNcdTk2NTAgJHtjaGF0SWR9XHVGRjFBXHU4QkZCPSR7cGVybXMucmVhZCA/ICdcdTVGMDAnIDogJ1x1NTE3Myd9IFx1NTE5OT0ke3Blcm1zLndyaXRlID8gJ1x1NUYwMCcgOiAnXHU1MTczJ30ke2NoYW5nZWQgPyAnXHVGRjA4XHU1REYyXHU1M0Q4XHU2NkY0XHVGRjA5JyA6ICdcdUZGMDhcdTY1RTBcdTUzRDhcdTUzMTZcdUZGMDknfWAsXHJcbiAgICAgICAgKSxcclxuICAgICAgKVxyXG4gICAgICByZXR1cm4geyBjaGF0SWQsIHJlYWQ6IHBlcm1zLnJlYWQsIHdyaXRlOiBwZXJtcy53cml0ZSwgY2hhbmdlZCwgYmFja2ZpbGxTdGFydGVkLCBwZXJtcyB9XHJcbiAgICB9LFxyXG5cclxuICAgIGJhY2tmaWxsU3RhdGUoKTogQmFja2ZpbGxWaWV3IHtcclxuICAgICAgcmV0dXJuIHsgY3VycmVudCwgcGVuZGluZywgbGFzdCB9XHJcbiAgICB9LFxyXG5cclxuICAgIGFzeW5jIHJlbW92ZUNoYXQoY2hhdElkOiBzdHJpbmcsIHZpYSA9ICdhcGknKTogUHJvbWlzZTxSZW1vdmVSZXN1bHQ+IHtcclxuICAgICAgY29uc3QgcmVtb3ZlZCA9IGF3YWl0IGZlZWQucmVtb3ZlQ2hhdChjaGF0SWQpXHJcbiAgICAgIGNvbnN0IGN1cnNvcnNSZW1vdmVkID0gY3Vyc29ycy5yZW1vdmUoY2hhdElkKVxyXG4gICAgICBjb25zdCBnYXBzUmVtb3ZlZCA9IGdhcHMuY2xlYXIoY2hhdElkKVxyXG4gICAgICBhdWRpdC5yZWNvcmQoeyBhY3Rpb246ICdmZWVkLnJlbW92ZScsIGNoYXRJZCwgcmVtb3ZlZCwgY3Vyc29yczogY3Vyc29yc1JlbW92ZWQsIGdhcHM6IGdhcHNSZW1vdmVkLCB2aWEgfSlcclxuICAgICAgbG9nPy5pbmZvKFxyXG4gICAgICAgIHJlZGFjdChcclxuICAgICAgICAgIGBcdTZFMDVcdTk2NjRcdTRGMUFcdThCRERcdTY1NzBcdTYzNkUgJHtjaGF0SWR9XHVGRjFBXHU2RDg4XHU2MDZGICR7cmVtb3ZlZH0gXHU2NzYxXHVGRjBDXHU2RTM4XHU2ODA3ICR7Y3Vyc29yc1JlbW92ZWQgPyAnXHU1REYyXHU1MjIwJyA6ICdcdTY1RTAnfVx1RkYwQ1x1N0YzQVx1NTNFMyAke2dhcHNSZW1vdmVkfSBcdTY3NjFgLFxyXG4gICAgICAgICksXHJcbiAgICAgIClcclxuICAgICAgcmV0dXJuIHsgY2hhdElkLCByZW1vdmVkLCBjdXJzb3JzOiBjdXJzb3JzUmVtb3ZlZCwgZ2FwczogZ2Fwc1JlbW92ZWQgfVxyXG4gICAgfSxcclxuXHJcbiAgICBhc3luYyBpZGxlKCk6IFByb21pc2U8dm9pZD4ge1xyXG4gICAgICBhd2FpdCBiYWNrZmlsbC5pZGxlKClcclxuICAgIH0sXHJcblxyXG4gICAgYXN5bmMgY2xvc2UoKTogUHJvbWlzZTx2b2lkPiB7XHJcbiAgICAgIGF3YWl0IGZlZWQuY2xvc2UoKVxyXG4gICAgfSxcclxuICB9XHJcbn1cclxuIiwgIi8vIEx1bWEgXHUwMEI3IFx1NkQ4OFx1OEQzOVx1OEZCOVx1NzU0Q1x1RkYxQVx1N0VEOVx1NEUwQlx1NkUzOFx1RkYwOFNpZ25hbCAvIFx1NEYxQVx1OEJERCAvIFx1NEVGQlx1NTJBMVx1RkYwOVx1OEJGQlx1NjU3MFx1NjM2RVx1NzY4NFx1NEUwMFx1NUM0Mlx1ODU4NFx1NUMwMVx1ODhDNVxyXG4vL1xyXG4vLyBcdThCQkVcdThCQTFcdTg5QzFcdTMwMEFRUSBcdTZEODhcdTYwNkZcdTYzQTVcdTY1MzZcdTRFMEVcdTVCNThcdTUwQThcdTY3M0FcdTUyMzZcdTMwMEJcdTAwQTc0LjQgLyBcdTAwQTdcdTUxNkRcdUZGMUFcclxuLy8gICAtIFx1NjRBNFx1OTUwMFx1OEJGQlx1NTQwRVx1NkQ4OFx1OEQzOVx1OTRGRVx1NUZDNVx1OTg3Qlx1NjU3NFx1NEY1M1x1OERGM1x1OEZDN1x1RkYxQXJlYWRDb250ZXh0IFx1NkJDRlx1NkIyMVx1NzNCMFx1NjdFNVx1Njc0M1x1OTY1MFx1NzBFRFx1ODg2OFx1RkYwQ1x1NEUwRFx1N0YxM1x1NUI1OFx1N0VEM1x1Njc5Q1x1RkYxQlxyXG4vLyAgIC0gXHU1NkRFXHU4ODY1XHU3OUVGXHU1MzhCXHU5MUNDXHU3Njg0IGRpcmVjdGVkIFx1NEZFMVx1NTNGN1x1NTNFQVx1NjcwOVx1MzAwQ1x1NjVCMFx1OUM5Q1x1MzAwRFx1NzY4NFx1NjI0RFx1NTE0MVx1OEJCOFx1NUYwMC9cdTdFRURcdTRGMUFcdThCRERcdUZGMENcdThEODVcdThGQzcgMTAgXHU1MjA2XHU5NDlGXHU3Njg0XHU1M0VBXHU4RkRCXHU0RTBBXHU0RTBCXHU2NTg3XHUzMDAyXHJcbi8vIHZhbGlkVW50aWwgLyBcdThCRURcdTRFNDlcdThCQTJcdTRFMERcdThCQTJcdTk2MDVcdTRFMERcdTU3MjhcdThGRDlcdTVDNDJcdUZGMENcdTkwQTNcdTY2MkYgU2lnbmFsIFx1NzUxRlx1NjIxMFx1NzY4NFx1NEU4Qlx1RkYxQlx1OEZEOVx1NUM0Mlx1NTNFQVx1NEZERFx1OEJDMVx1NjU3MFx1NjM2RVx1OTc2Mlx1NUU3Mlx1NTFDMFx1MzAwMlxyXG5cclxuaW1wb3J0IHR5cGUgeyBBY2Nlc3NTdG9yZSB9IGZyb20gJy4vYWNjZXNzLmpzJ1xyXG5pbXBvcnQgdHlwZSB7IEZlZWQsIFJlYWRPcHRpb25zIH0gZnJvbSAnLi9mZWVkLmpzJ1xyXG5pbXBvcnQgdHlwZSB7IEZlZWRSZWNvcmQgfSBmcm9tICcuL3R5cGVzLmpzJ1xyXG5cclxuLyoqIFx1MzAwQ1x1NjVCMFx1OUM5Q1x1MzAwRFx1OTYwOFx1NTAzQ1x1RkYxQVx1NTZERVx1ODg2NVx1Njc2NVx1NzY4NCBkaXJlY3RlZCBcdThCQjBcdTVGNTVcdTRFMEVcdTczQjBcdTU3MjhcdTc2ODRcdThERERcdTc5QkJcdThEODVcdThGQzcgMTAgXHU1MjA2XHU5NDlGXHU1QzMxXHU1M0VBXHU4RkRCXHU0RTBBXHU0RTBCXHU2NTg3XHUzMDAxXHU0RTBEXHU2MjUzXHU2MjcwXHUzMDAyICovXHJcbmV4cG9ydCBjb25zdCBGUkVTSF9ESVJFQ1RFRF9NUyA9IDEwICogNjAgKiAxMDAwXHJcblxyXG4vKipcclxuICogXHU2MzA5XHU0RjFBXHU4QkREXHU4QkZCXHU0RTBBXHU0RTBCXHU2NTg3XHVGRjFBXHU2Q0ExXHU2NzA5XHU4QkZCXHU2NzQzXHU5NjUwXHU3NkY0XHU2M0E1XHU4RkQ0XHU1NkRFXHU3QTdBXHU2NTcwXHU3RUM0XHVGRjA4XHU2NEE0XHU5NTAwXHU4QkZCXHU1NDBFXHU0RTBBXHU0RTBCXHU2NTg3L1x1OEJBMlx1OTYwNS9cdTRFRkJcdTUyQTFcdTUxNjhcdTkwRThcdThERjNcdThGQzdcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIGZlZWQgZmVlZCBcdTVCOUVcdTRGOEJcdTMwMDJcclxuICogQHBhcmFtIGFjY2VzcyBcdTY3NDNcdTk2NTBcdTcwRURcdTg4NjhcdTMwMDJcclxuICogQHBhcmFtIGNoYXRJZCBcdTRGMUFcdThCREQgaWRcdTMwMDJcclxuICogQHBhcmFtIG9wdHMgXHU5MDBGXHU0RjIwXHU3RUQ5IGZlZWQucmVhZCBcdTc2ODRcdTY1RjZcdTk1RjRcdTdBOTdcdTUzRTNcdTRFMEVcdTY3NjFcdTY1NzBcdTk2NTBcdTUyMzZcdTMwMDJcclxuICogQHJldHVybnMgXHU2MzA5IGF0IFx1NTM0N1x1NUU4Rlx1NzY4NFx1OEJCMFx1NUY1NVx1RkYxQlx1NjVFMFx1Njc0M1x1NjVGNlx1NEUzQVx1N0E3QVx1NjU3MFx1N0VDNFx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIHJlYWRDb250ZXh0KGZlZWQ6IEZlZWQsIGFjY2VzczogQWNjZXNzU3RvcmUsIGNoYXRJZDogc3RyaW5nLCBvcHRzOiBSZWFkT3B0aW9ucyA9IHt9KTogRmVlZFJlY29yZFtdIHtcclxuICBpZiAoIWFjY2Vzcy5jYW5SZWFkKGNoYXRJZCkpIHJldHVybiBbXVxyXG4gIHJldHVybiBmZWVkLnJlYWQoY2hhdElkLCBvcHRzKVxyXG59XHJcblxyXG4vKipcclxuICogXHU1MjI0XHU2NUFEXHU0RTAwXHU2NzYxIGRpcmVjdGVkIFx1OEJCMFx1NUY1NVx1NjYyRlx1NTQyNlx1OERCM1x1NTkxRlx1NjVCMFx1OUM5Q1x1MzAwMVx1NTNFRlx1NEVFNVx1NjM2RVx1NkI2NFx1NUYwMFx1NjIxNlx1N0VFRFx1NEYxQVx1OEJERFx1MzAwMlxyXG4gKiBsaXZlIFx1NjUzNlx1NTIzMFx1NzY4NFx1NjA1Mlx1NEUzQSB0cnVlXHVGRjFCXHU1NkRFXHU4ODY1XHU2NzY1XHU3Njg0XHU2MzA5XHUzMDBDYXQgXHU4REREXHU3M0IwXHU1NzI4IFx1MjI2NCAxMCBcdTUyMDZcdTk0OUZcdTMwMERcdTUyMjRcdTVCOUFcdUZGMDhcdTY3MkFcdTY3NjVcdTY1RjZcdTk1RjRcdTRFNUZcdTdCOTdcdTY1QjBcdTlDOUNcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIHJlYyBmZWVkIFx1OEJCMFx1NUY1NVx1RkYwOFx1OEMwM1x1NzUyOFx1NjVCOVx1NTNFQVx1NUJGOSBkaXJlY3RlZCBcdThCQjBcdTVGNTVcdThDMDNcdTc1MjhcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIG5vdyBcdTVGNTNcdTUyNERcdTY1RjZcdTUyM0JcdUZGMDhtc1x1RkYwOVx1RkYwQ1x1NzUzMVx1OEMwM1x1NzUyOFx1NjVCOVx1NkNFOFx1NTE2NVx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTY1QjBcdTlDOUNcdThGRDRcdTU2REUgdHJ1ZVx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIGlzRnJlc2hEaXJlY3RlZChyZWM6IEZlZWRSZWNvcmQsIG5vdzogbnVtYmVyKTogYm9vbGVhbiB7XHJcbiAgaWYgKHJlYy5zcmMgPT09ICdsaXZlJykgcmV0dXJuIHRydWVcclxuICByZXR1cm4gbm93IC0gcmVjLmF0IDw9IEZSRVNIX0RJUkVDVEVEX01TXHJcbn1cclxuIiwgImltcG9ydCB0eXBlIHsgQ2hhdFByb3ZpZGVyIH0gZnJvbSAnLi4vcXEtYWdlbnQtbG9vcC9pbmRleC5qcydcbmltcG9ydCB7IHJlYWRDb250ZXh0LCB0eXBlIEZlZWRSZWNvcmQsIHR5cGUgRmVlZFJ1bnRpbWUgfSBmcm9tICcuLi9xcS1tc2ctc3RvcmUvaW5kZXguanMnXG5pbXBvcnQgeyBjYWxsQWN0aW9uLCBmYWlsVGV4dCB9IGZyb20gJy4vYWN0aW9uLmpzJ1xuaW1wb3J0IHR5cGUgeyBPbmVCb3RFbmRwb2ludCB9IGZyb20gJy4vdHlwZXMuanMnXG5cbmludGVyZmFjZSBMaXZlQ2hhdE9wdGlvbnMge1xuICBydW50aW1lOiBGZWVkUnVudGltZVxuICBhY2NvdW50OiAoKSA9PiB7IGJvdFFROiBzdHJpbmc7IHVzZXJRUTogc3RyaW5nIH1cbiAgZW5kcG9pbnQ6ICgpID0+IE9uZUJvdEVuZHBvaW50XG4gIGFjdGl2ZTogKCkgPT4gYm9vbGVhblxufVxuXG5jb25zdCBBQ1RJT05fVElNRU9VVF9NUyA9IDUwMDBcblxuLyoqIFx1NEVDRVx1ODlDNFx1ODMwM1x1NEYxQVx1OEJERCBJRCBcdTRFMkRcdTUzRDZcdTUxRkFcdTY1NzBcdTVCNTcgUVEgXHU1M0Y3XHU2MjE2XHU3RkE0XHU1M0Y3XHUzMDAyICovXG5mdW5jdGlvbiB0YXJnZXRJZChjaGF0SWQ6IHN0cmluZywga2luZDogJ2dyb3VwJyB8ICdwcml2YXRlJyk6IG51bWJlciB8IG51bGwge1xuICBpZiAoIWNoYXRJZC5zdGFydHNXaXRoKGtpbmQgKyAnOicpKSByZXR1cm4gbnVsbFxuICBjb25zdCBpZCA9IGNoYXRJZC5zbGljZShraW5kLmxlbmd0aCArIDEpXG4gIHJldHVybiAvXlsxLTldXFxkezAsMTR9JC8udGVzdChpZCkgPyBOdW1iZXIoaWQpIDogbnVsbFxufVxuXG4vKiogXHU4QzAzXHU3NTI4IE9uZUJvdCBcdTUyQThcdTRGNUNcdTVFNzZcdThGRDRcdTU2REVcdTYyMTBcdTUyOUZcdTU0Q0RcdTVFOTRcdTc2ODRcdTY1NzBcdTYzNkVcdTMwMDIgKi9cbmFzeW5jIGZ1bmN0aW9uIGFjdGlvbihlbmRwb2ludDogT25lQm90RW5kcG9pbnQsIG5hbWU6IHN0cmluZywgcGF5bG9hZDogUmVjb3JkPHN0cmluZywgdW5rbm93bj4pOiBQcm9taXNlPHVua25vd24+IHtcbiAgY29uc3QgcmVzdWx0ID0gYXdhaXQgY2FsbEFjdGlvbihlbmRwb2ludCwgbmFtZSwgcGF5bG9hZCwgQUNUSU9OX1RJTUVPVVRfTVMpXG4gIGlmIChyZXN1bHQucmV0Y29kZSAhPT0gdW5kZWZpbmVkID8gcmVzdWx0LnJldGNvZGUgIT09IDAgOiByZXN1bHQuc3RhdHVzICE9PSAnb2snKSB7XG4gICAgdGhyb3cgbmV3IEVycm9yKGZhaWxUZXh0KHJlc3VsdCkpXG4gIH1cbiAgcmV0dXJuIHJlc3VsdC5kYXRhXG59XG5cbi8qKiBcdThGREVcdTYzQTUgQWdlbnQgXHU1NDhDXHU1REYyXHU2Mzg4XHU2NzQzXHU3Njg0XHU3NzFGXHU1QjlFIFFRIFx1NEYxQVx1OEJERFx1RkYwQ1x1NUI5RVx1NjVGNlx1NEU4Qlx1NEVGNlx1NzUzMVx1NkQ4OFx1NjA2Rlx1NUI1OFx1NTBBOFx1NTE2NVx1NTNFM1x1NTIwNlx1NTNEMVx1MzAwMiAqL1xuZXhwb3J0IGZ1bmN0aW9uIGNyZWF0ZUxpdmVDaGF0UHJvdmlkZXIoeyBydW50aW1lLCBhY2NvdW50LCBlbmRwb2ludCwgYWN0aXZlIH06IExpdmVDaGF0T3B0aW9ucykge1xuICBjb25zdCB7IGFjY2VzcywgZmVlZCB9ID0gcnVudGltZVxuICBjb25zdCBsaXN0ZW5lcnMgPSBuZXcgU2V0PFBhcmFtZXRlcnM8Q2hhdFByb3ZpZGVyWydvbk1lc3NhZ2UnXT5bMF0+KClcblxuICAvKiogXHU2ODM4XHU1QkY5IEhUVFAgXHU1MkE4XHU0RjVDXHU4RkRFXHU2M0E1XHU3Njg0XHU3NjdCXHU1RjU1XHU1M0Y3XHVGRjBDXHU1RTc2XHU2M0QwXHU0RjlCXHU0RTAwXHU0RTJBXHU2OEMwXHU2N0U1XHU4RkRFXHU2M0E1XHU5MTREXHU3RjZFXHU2NjJGXHU1NDI2XHU0RUNEXHU2NzA5XHU2NTQ4XHU3Njg0XHU1MUZEXHU2NTcwXHUzMDAyICovXG4gIGFzeW5jIGZ1bmN0aW9uIHZlcmlmeUVuZHBvaW50KCkge1xuICAgIGNvbnN0IGN1cnJlbnRBY2NvdW50ID0gYWNjb3VudCgpXG4gICAgY29uc3QgdGFyZ2V0ID0gZW5kcG9pbnQoKVxuICAgIC8qKiBcdTU3MjhcdTVGMDJcdTZCNjVcdTY4MjFcdTlBOENcdTU0MEVcdTkxQ0RcdTY1QjBcdTc4NkVcdThCQTRcdThEMjZcdTUzRjdcdTU0OENcdTdGNTFcdTUxNzNcdTkxNERcdTdGNkVcdUZGMENcdTk2MzJcdTZCNjJcdTY1RTdcdThCRjdcdTZDNDJcdTRGN0ZcdTc1MjhcdTVERjJcdTY2RjRcdTYzNjJcdTc2ODRcdThGREVcdTYzQTVcdTMwMDIgKi9cbiAgICBjb25zdCBpc0N1cnJlbnQgPSAoKTogYm9vbGVhbiA9PiB7XG4gICAgICBpZiAoIWFjdGl2ZSgpIHx8IGFjY291bnQoKSAhPT0gY3VycmVudEFjY291bnQpIHJldHVybiBmYWxzZVxuICAgICAgY29uc3QgY3VycmVudCA9IGVuZHBvaW50KClcbiAgICAgIHJldHVybiBjdXJyZW50Lmh0dHBVcmwgPT09IHRhcmdldC5odHRwVXJsICYmIGN1cnJlbnQuaHR0cFRva2VuID09PSB0YXJnZXQuaHR0cFRva2VuXG4gICAgfVxuICAgIGlmICghYWN0aXZlKCkgfHwgIXRhcmdldC5odHRwVXJsIHx8ICFjdXJyZW50QWNjb3VudC5ib3RRUSB8fCAhY3VycmVudEFjY291bnQudXNlclFRKSB7XG4gICAgICB0aHJvdyBuZXcgRXJyb3IoJ1FRIFx1N0Y1MVx1NTE3M1x1NjIxNlx1OEQyNlx1NTNGN1x1NUMxQVx1NjcyQVx1OTE0RFx1N0Y2RScpXG4gICAgfVxuICAgIGNvbnN0IGxvZ2luID0gYXdhaXQgYWN0aW9uKHRhcmdldCwgJ2dldF9sb2dpbl9pbmZvJywge30pIGFzIHsgdXNlcl9pZD86IHVua25vd24gfSB8IG51bGwgfCB1bmRlZmluZWRcbiAgICBpZiAoU3RyaW5nKGxvZ2luPy51c2VyX2lkID8/ICcnKSAhPT0gY3VycmVudEFjY291bnQuYm90UVEpIHRocm93IG5ldyBFcnJvcignT25lQm90IEhUVFAgXHU3NjdCXHU1RjU1XHU1M0Y3XHU0RTBFXHU2NzNBXHU1NjY4XHU0RUJBIFFRIFx1NEUwRFx1NEUwMFx1ODFGNCcpXG4gICAgaWYgKCFpc0N1cnJlbnQoKSkgdGhyb3cgbmV3IEVycm9yKCdRUSBcdThGREVcdTYzQTVcdTkxNERcdTdGNkVcdTVERjJcdTUzRDhcdTY2RjQnKVxuICAgIHJldHVybiB7IHRhcmdldCwgaXNDdXJyZW50IH1cbiAgfVxuXG4gIGNvbnN0IHByb3ZpZGVyOiBDaGF0UHJvdmlkZXIgPSB7XG4gICAgZ2V0IHNlbGZVaW4oKSB7XG4gICAgICByZXR1cm4gYWNjb3VudCgpLmJvdFFRXG4gICAgfSxcbiAgICBnZXQgb3duZXJVaW4oKSB7XG4gICAgICByZXR1cm4gYWNjb3VudCgpLnVzZXJRUVxuICAgIH0sXG4gICAgYXN5bmMgc2VuZE1lc3NhZ2UoZGVzdGluYXRpb24sIHRleHQpIHtcbiAgICAgIGNvbnN0IHsga2luZCwgY2hhdElkIH0gPSBkZXN0aW5hdGlvblxuICAgICAgY29uc3QgaWQgPSB0YXJnZXRJZChjaGF0SWQsIGtpbmQpXG4gICAgICBpZiAoaWQgPT09IG51bGwpIHRocm93IG5ldyBFcnJvcihgXHU2Mjk1XHU5MDEyXHU3NkVFXHU2ODA3XHU2NUUwXHU2NTQ4XHVGRjFBJHtjaGF0SWR9YClcbiAgICAgIGlmICghYWNjZXNzLmNhbldyaXRlKGNoYXRJZCkpIHRocm93IG5ldyBFcnJvcihgXHU0RjFBXHU4QkREXHU2NzJBXHU1RjAwXHU1NDJGXHU1MTk5XHU2NzQzXHU5NjUwXHVGRjFBJHtjaGF0SWR9YClcbiAgICAgIGNvbnN0IHsgdGFyZ2V0IH0gPSBhd2FpdCB2ZXJpZnlFbmRwb2ludCgpXG4gICAgICBpZiAoIWFjY2Vzcy5jYW5Xcml0ZShjaGF0SWQpKSB0aHJvdyBuZXcgRXJyb3IoYFx1NEYxQVx1OEJERFx1NjcyQVx1NUYwMFx1NTQyRlx1NTE5OVx1Njc0M1x1OTY1MFx1RkYxQSR7Y2hhdElkfWApXG4gICAgICBjb25zdCBncm91cCA9IGtpbmQgPT09ICdncm91cCdcbiAgICAgIGNvbnN0IGRhdGEgPSBhd2FpdCBhY3Rpb24odGFyZ2V0LCBncm91cCA/ICdzZW5kX2dyb3VwX21zZycgOiAnc2VuZF9wcml2YXRlX21zZycsIHtcbiAgICAgICAgW2dyb3VwID8gJ2dyb3VwX2lkJyA6ICd1c2VyX2lkJ106IGlkLFxuICAgICAgICBtZXNzYWdlOiB0ZXh0LFxuICAgICAgICBhdXRvX2VzY2FwZTogdHJ1ZSxcbiAgICAgIH0pIGFzIHsgbWVzc2FnZV9pZD86IHN0cmluZyB8IG51bWJlciB9IHwgbnVsbCB8IHVuZGVmaW5lZFxuICAgICAgcmV0dXJuIHsgb2s6IHRydWUsIG1pZDogZGF0YT8ubWVzc2FnZV9pZCA9PSBudWxsID8gbnVsbCA6IFN0cmluZyhkYXRhLm1lc3NhZ2VfaWQpIH1cbiAgICB9LFxuICAgIG9uTWVzc2FnZShoYW5kbGVyKSB7XG4gICAgICBsaXN0ZW5lcnMuYWRkKGhhbmRsZXIpXG4gICAgICByZXR1cm4gKCkgPT4geyBsaXN0ZW5lcnMuZGVsZXRlKGhhbmRsZXIpIH1cbiAgICB9LFxuICAgIGxpc3RDb250YWN0cygpIHtcbiAgICAgIGNvbnN0IG93bmVyID0gYWNjZXNzLm93bmVyQ2hhdElkKClcbiAgICAgIGNvbnN0IGNoYXRJZHMgPSBbb3duZXIsIC4uLmFjY2Vzcy5saXN0KCkuZmlsdGVyKChlbnRyeSkgPT4gZW50cnkucmVhZCkubWFwKChlbnRyeSkgPT4gZW50cnkuY2hhdElkKV1cbiAgICAgIHJldHVybiBjaGF0SWRzLmZpbHRlcigoY2hhdElkKTogY2hhdElkIGlzIHN0cmluZyA9PiBCb29sZWFuKGNoYXRJZCkpLm1hcCgoY2hhdElkKSA9PiB7XG4gICAgICAgIGNvbnN0IGtpbmQgPSBjaGF0SWQuc3RhcnRzV2l0aCgnZ3JvdXA6JykgPyAnZ3JvdXAnIDogJ3ByaXZhdGUnXG4gICAgICAgIGNvbnN0IHVpbiA9IGtpbmQgPT09ICdwcml2YXRlJyA/IGNoYXRJZC5zbGljZSgncHJpdmF0ZTonLmxlbmd0aCkgOiBudWxsXG4gICAgICAgIGNvbnN0IG5hbWUgPSB1aW4gPyByZWFkQ29udGV4dChmZWVkLCBhY2Nlc3MsIGNoYXRJZCwgeyBsaW1pdDogMSB9KVswXT8ubmljayA6IG51bGxcbiAgICAgICAgcmV0dXJuIHsgY2hhdElkLCBraW5kLCBuYW1lOiBuYW1lIHx8IGNoYXRJZCwgdWluLCBtZW1iZXJDb3VudDogbnVsbCwgb3duZXJJbjogY2hhdElkID09PSBvd25lciB9XG4gICAgICB9KVxuICAgIH0sXG4gICAgYXN5bmMgbGlzdE1lbWJlcnMoY2hhdElkKSB7XG4gICAgICBjb25zdCBpZCA9IHRhcmdldElkKGNoYXRJZCwgJ2dyb3VwJylcbiAgICAgIGlmIChpZCA9PT0gbnVsbCB8fCAhYWNjZXNzLmNhblJlYWQoY2hhdElkKSkgcmV0dXJuIG51bGxcbiAgICAgIGNvbnN0IHsgdGFyZ2V0LCBpc0N1cnJlbnQgfSA9IGF3YWl0IHZlcmlmeUVuZHBvaW50KClcbiAgICAgIGlmICghYWNjZXNzLmNhblJlYWQoY2hhdElkKSkgcmV0dXJuIG51bGxcbiAgICAgIGNvbnN0IGRhdGEgPSBhd2FpdCBhY3Rpb24odGFyZ2V0LCAnZ2V0X2dyb3VwX21lbWJlcl9saXN0JywgeyBncm91cF9pZDogaWQgfSlcbiAgICAgIGlmICghaXNDdXJyZW50KCkgfHwgIWFjY2Vzcy5jYW5SZWFkKGNoYXRJZCkpIHJldHVybiBudWxsXG4gICAgICBpZiAoIUFycmF5LmlzQXJyYXkoZGF0YSkpIHRocm93IG5ldyBFcnJvcignT25lQm90IFx1OEZENFx1NTZERVx1NzY4NFx1N0ZBNFx1NjIxMFx1NTQ1OFx1NTIxN1x1ODg2OFx1NjVFMFx1NjU0OCcpXG4gICAgICByZXR1cm4gZGF0YS5mbGF0TWFwKChtZW1iZXIpID0+IHtcbiAgICAgICAgY29uc3QgdWluID0gU3RyaW5nKG1lbWJlcj8udXNlcl9pZCA/PyAnJylcbiAgICAgICAgaWYgKHRhcmdldElkKGBwcml2YXRlOiR7dWlufWAsICdwcml2YXRlJykgPT09IG51bGwpIHJldHVybiBbXVxuICAgICAgICBjb25zdCBuYW1lID0gU3RyaW5nKG1lbWJlci5jYXJkIHx8IG1lbWJlci5uaWNrbmFtZSB8fCB1aW4pXG4gICAgICAgIHJldHVybiBbeyBjaGF0SWQ6IGBwcml2YXRlOiR7dWlufWAsIGtpbmQ6ICdwcml2YXRlJyBhcyBjb25zdCwgbmFtZSwgdWluLCBtZW1iZXJDb3VudDogbnVsbCwgb3duZXJJbjogdWluID09PSBwcm92aWRlci5vd25lclVpbiB9XVxuICAgICAgfSlcbiAgICB9LFxuICAgIHJlYWRNZXNzYWdlcyhjaGF0SWQsIGxpbWl0KSB7XG4gICAgICByZXR1cm4gcmVhZENvbnRleHQoZmVlZCwgYWNjZXNzLCBjaGF0SWQsIHsgbGltaXQgfSlcbiAgICB9LFxuICB9XG5cbiAgcmV0dXJuIHtcbiAgICBwcm92aWRlcixcbiAgICAvKiogXHU0RUM1XHU1MjA2XHU1M0QxXHU5MDFBXHU4RkM3XHU1MTY1XHU1RTkzXHU2NzQzXHU5NjUwXHU2OEMwXHU2N0U1XHU3Njg0XHU1QjlFXHU2NUY2XHU2RDg4XHU2MDZGXHUzMDAyICovXG4gICAgZGlzcGF0Y2gocmVjOiBGZWVkUmVjb3JkKSB7XG4gICAgICBpZiAocmVjLnNyYyAhPT0gJ2xpdmUnIHx8ICFhY2Nlc3MuY2FuUmVhZChyZWMuY2hhdElkKSkgcmV0dXJuXG4gICAgICBmb3IgKGNvbnN0IGhhbmRsZXIgb2YgbGlzdGVuZXJzKSBoYW5kbGVyKHJlYylcbiAgICB9LFxuICB9XG59XG4iLCAiLy8gTHVtYSBcdTAwQjcgT25lQm90IFx1NEU4Qlx1NEVGNlx1NjNBNVx1NTE2NVx1RkYwOFx1NTIwNlx1NkI2NVx1NUI5RVx1NzNCMFx1NjVCOVx1Njg0OFx1N0IyQyAwIFx1NkI2NVx1RkYwOVx1RkYxQVx1OEZERSBTbm93THVtYSBcdTc2ODRcdTZCNjNcdTU0MTEgV1NcdUZGMENcdTY1MzZcdTUxNjhcdTkxQ0ZcdTRFOEJcdTRFRjZcdTMwMDJcclxuLy9cclxuLy8gXHU4MDRDXHU4RDIzXHU1MjNCXHU2MTBGXHU2NTM2XHU3QTg0XHVGRjFBXHJcbi8vICAgLSBcdTUzRUFcdThEMUZcdThEMjNcdTMwMENcdThGREVcdTYzQTUgXHUyMTkyIFx1NjUzNlx1NEU4Qlx1NEVGNiBcdTIxOTIgXHU1NkRFXHU4QzAzIG9uRXZlbnRcdTMwMERcdUZGMENcdTRFMERcdTg5RTNcdTY3OTBcdTMwMDFcdTRFMERcdThGQzdcdTZFRTRcdTMwMDFcdTRFMERcdTg0M0RcdTc2RDhcdUZGMDhcdTkwQTNcdTY2MkYgcXEtbXNnLXN0b3JlL2luZ3Jlc3MudHMgXHU3Njg0XHU0RThCXHVGRjA5XHVGRjFCXHJcbi8vICAgLSBcdTY1QURcdTdFQkZcdTgxRUFcdTUyQThcdTkxQ0RcdThGREVcdUZGMUFcdTYzMDdcdTY1NzBcdTkwMDBcdTkwN0ZcdUZGMDhcdTlFRDhcdThCQTQgNXMgXHU4RDc3XHU2QjY1XHUzMDAxNjBzIFx1NUMwMVx1OTg3Nlx1RkYwOVx1RkYwQ1x1NkJDRlx1NkIyMVx1NUMxRFx1OEJENVx1OTBGRFx1NzNCMFx1OEJGQiBlbmRwb2ludFx1RkYwQ1xyXG4vLyAgICAgXHU5NzYyXHU2NzdGXHU5MUNDXHU2NTM5XHU0RTg2IFNub3dMdW1hIFx1NzZFRVx1NUY1NSAvIFx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1RkYwQ1x1NEUwQlx1NEUwMFx1OEY2RVx1ODFFQVx1NTJBOFx1NzUxRlx1NjU0OFx1RkYxQlxyXG4vLyAgIC0gXHUzMDBDXHU2NkZFXHU3RUNGXHU4RkRFXHU0RTBBXHU4RkM3IFx1MjE5MiBcdTYzODlcdTdFQkYgXHUyMTkyIFx1NTE4RFx1OEZERVx1NEUwQVx1MzAwRFx1ODlDNlx1NEUzQVx1NjVBRFx1N0VCRlx1N0E5N1x1NTNFM1x1RkYwQ1x1NTZERVx1OEMwMyBvblJlY29ubmVjdCh7IGZyb20sIHRvIH0pXHVGRjBDXHJcbi8vICAgICBcdTc1MzFcdTg4QzVcdTkxNERcdTVDNDJcdThCQjBcdTdGM0FcdTUzRTNcdTVFNzZcdTYzOTIgcmVjb25uZWN0IFx1NTZERVx1ODg2NVx1RkYwOFx1OEZERVx1NjNBNVx1NUM0Mlx1ODFFQVx1NURGMVx1NEUwRFx1NzdFNVx1OTA1MyBmZWVkIFx1NEUwRVx1NTZERVx1ODg2NVx1RkYwOVx1RkYxQlxyXG4vLyAgIC0gXHU3NjdCXHU1RjU1XHU1M0Y3XHU2ODM4XHU1QkY5XHVGRjFBXHU0RThCXHU0RUY2IHNlbGZfaWQgXHU0RTBFXHU2NzFGXHU2NzFCXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU0RTBEXHU3QjI2XHU2NUY2XHU0RTIyXHU1RjAzXHU4QkU1XHU0RThCXHU0RUY2XHU1RTc2XHU2NUFEXHU1RjAwXHVGRjBDXHJcbi8vICAgICBcdTYzMDlcdTY3MDBcdTk1N0ZcdTkwMDBcdTkwN0ZcdTkxQ0RcdThCRDVcdTIwMTRcdTIwMTRcdTRFM0JcdTRFQkFcdTYzNjJcdTU2REVcdTZCNjNcdTc4NkVcdTc2ODRcdTc2N0JcdTVGNTVcdTUzRjdcdTU0MEVcdTgwRkRcdTgxRUFcdTYxMDhcdUZGMUJcclxuLy8gICAtIG9uUmVhZHkgLyBvblJlY29ubmVjdCBcdTkwRkRcdTRFRTVcdTMwMENcdTc2N0JcdTVGNTVcdTUzRjdcdTY4MzhcdTVCRjlcdTkwMUFcdThGQzdcdTMwMERcdTRFM0FcdTUyNERcdTYzRDBcdUZGMDhcdTkxNERcdTRFODYgZXhwZWN0VWluIFx1NjVGNlx1NEVFNVx1N0IyQ1x1NEUwMFx1Njc2MVxyXG4vLyAgICAgc2VsZl9pZCBcdTVCRjlcdTVGOTdcdTRFMEFcdTc2ODRcdTRFOEJcdTRFRjZcdTRFM0FcdTUxQzZcdUZGMDlcdUZGMUFcdThGREVcdTc2ODRcdTRFMERcdTY2MkZcdTUyQTlcdTYyNEJcdTgxRUFcdTVERjFcdTc2ODRcdTUzRjdcdUZGMENcdTRFMEFcdTVDNDJcdTdFRERcdTRFMERcdTYzNkVcdTZCNjRcdTYyQzlcdTUzODZcdTUzRjJcdUZGMDhcdTg4NENcdTRFM0FcdTg4NjggUy0wMVx1RkYwOVx1RkYxQlxyXG4vLyAgIC0gdG9rZW4gXHU4RDcwIFVSTCBcdTY3RTVcdThCRTJcdTUzQzJcdTY1NzAgYWNjZXNzX3Rva2VuXHVGRjFBTm9kZSBcdTgxRUFcdTVFMjZcdTc2ODQgV2ViU29ja2V0IFx1NEUwRFx1NjUyRlx1NjMwMVx1ODFFQVx1NUI5QVx1NEU0OVx1OEJGN1x1NkM0Mlx1NTkzNFx1RkYwQ1xyXG4vLyAgICAgT25lQm90IHYxMSBcdTUxNDFcdThCQjhcdTY3RTVcdThCRTJcdTUzQzJcdTY1NzBcdTkyNzRcdTY3NDNcdTMwMDJcclxuLy9cclxuLy8gXHU2Q0ExXHU5MTREIFdTIFx1NTczMFx1NTc0MFx1NjVGNlx1NEUwRFx1NjYyRlx1OTUxOVx1OEJFRlx1RkYxQVx1OEJCMFx1NEUwMFx1Njc2MVx1NTQ0QVx1OEI2Nlx1NTQwRVx1NUI5QVx1NjcxRlx1OTFDRFx1NjNBMlx1RkYwOFx1NzUyOFx1NjIzN1x1NjUzOVx1NTk3RCBTbm93THVtYSBcdTkxNERcdTdGNkVcdTUzNzNcdTgxRUFcdTUyQThcdTYzQTVcdTRFMEFcdUZGMDlcdTMwMDJcclxuXHJcbmltcG9ydCB0eXBlIHsgTG9nU2luayB9IGZyb20gJy4uL2NvcmUvbG9nZ2VyLmpzJ1xyXG5pbXBvcnQgdHlwZSB7IE9uZWJvdEV2ZW50IH0gZnJvbSAnLi90eXBlcy5qcydcclxuXHJcbi8qKiBcdTZENEZcdTg5QzhcdTU2NjhcdTVGMEYgV2ViU29ja2V0IFx1NzY4NFx1NjcwMFx1NUMwRlx1NUY2Mlx1NjAwMVx1RkYwOE5vZGUgXHUyMjY1IDIyIFx1ODFFQVx1NUUyNlx1RkYwQ1x1OEZEOVx1OTFDQ1x1NTNFQVx1NzUyOFx1NTIzMFx1OEZEOVx1NTFFMFx1NEUyQVx1NjIxMFx1NTQ1OFx1RkYwOVx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIFJhd1NvY2tldCB7XHJcbiAgY2xvc2UoY29kZT86IG51bWJlciwgcmVhc29uPzogc3RyaW5nKTogdm9pZFxyXG4gIGFkZEV2ZW50TGlzdGVuZXIodHlwZTogc3RyaW5nLCBsaXN0ZW5lcjogKGV2ZW50OiB7IGRhdGE/OiB1bmtub3duIH0pID0+IHZvaWQpOiB2b2lkXHJcbn1cclxuXHJcbi8qKiBcdTkwMjBcdTRFMDBcdTY3NjFcdThGREVcdTYzQTVcdTc2ODRcdTVERTVcdTUzODJcdUZGMUJcdTlFRDhcdThCQTRcdTc1MjhcdTUxNjhcdTVDNDAgV2ViU29ja2V0XHVGRjBDXHU2RDRCXHU4QkQ1XHU2Q0U4XHU1MTY1XHU1MDQ3XHU0RUY2XHUzMDAyICovXHJcbmV4cG9ydCB0eXBlIFNvY2tldEZhY3RvcnkgPSAodXJsOiBzdHJpbmcpID0+IFJhd1NvY2tldFxyXG5cclxuLyoqIFx1OEZERVx1NjNBNVx1NzZFRVx1NjgwN1x1RkYxQVx1NEVDRSBTbm93THVtYSBcdTkxNERcdTdGNkVcdThCRkJcdTUxRkFcdTY3NjVcdTc2ODQgV1MgXHU1NzMwXHU1NzQwXHU0RTBFIHRva2VuXHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgR2F0ZXdheVRhcmdldCB7XHJcbiAgd3NVcmw6IHN0cmluZ1xyXG4gIHdzVG9rZW46IHN0cmluZ1xyXG59XHJcblxyXG4vKiogXHU2NUFEXHU3RUJGXHU3QTk3XHU1M0UzXHVGRjFBXHU0RUNFXHU2OEMwXHU2RDRCXHU1MjMwXHU2Mzg5XHU3RUJGXHU1MjMwXHU5MUNEXHU2NUIwXHU4RkRFXHU0RTBBXHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgUmVjb25uZWN0SW5mbyB7XHJcbiAgLyoqIFx1NjhDMFx1NkQ0Qlx1NTIzMFx1NjM4OVx1N0VCRlx1NzY4NFx1NjVGNlx1NTIzQlx1RkYwOG1zXHVGRjA5XHUzMDAyICovXHJcbiAgZnJvbTogbnVtYmVyXHJcbiAgLyoqIFx1OTFDRFx1NjVCMFx1OEZERVx1NEUwQVx1NzY4NFx1NjVGNlx1NTIzQlx1RkYwOG1zXHVGRjA5XHUzMDAyICovXHJcbiAgdG86IG51bWJlclxyXG59XHJcblxyXG4vKiogXHU1MjFCXHU1RUZBXHU0RThCXHU0RUY2XHU1QkEyXHU2MjM3XHU3QUVGXHU5NzAwXHU4OTgxXHU3Njg0XHU0RjlEXHU4RDU2XHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgRXZlbnRDbGllbnRPcHRpb25zIHtcclxuICAvKiogXHU2QkNGXHU2QjIxXHU1QzFEXHU4QkQ1XHU5MEZEXHU3M0IwXHU4QkZCXHVGRjA4XHU5MTREXHU3RjZFXHU2NTM5XHU0RTg2XHU0RTBCXHU0RTAwXHU4RjZFXHU3NTFGXHU2NTQ4XHVGRjA5XHUzMDAyICovXHJcbiAgZW5kcG9pbnQ6ICgpID0+IEdhdGV3YXlUYXJnZXRcclxuICAvKiogXHU2NTM2XHU1MjMwXHU0RTAwXHU0RTJBXHU0RThCXHU0RUY2XHU1QzMxXHU1NkRFXHU4QzAzXHVGRjA4XHU0RTBEXHU4OUUzXHU2NzkwXHUzMDAxXHU0RTBEXHU4RkM3XHU2RUU0XHUyMDE0XHUyMDE0XHU5MEEzXHU2NjJGIGluZ3Jlc3MgXHU3Njg0XHU0RThCXHVGRjA5XHUzMDAyICovXHJcbiAgb25FdmVudDogKGV2OiBPbmVib3RFdmVudCkgPT4gdm9pZFxyXG4gIC8qKiBcdTY3MUZcdTY3MUJcdTc2ODRcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdUZGMUFcdTRFOEJcdTRFRjYgc2VsZl9pZCBcdTRFMERcdTdCMjZcdTY1RjZcdTRFMjJcdTVGMDNcdTVFNzZcdTY1QURcdTVGMDBcdUZGMUJcdTdBN0FcdTRFMzJcdTg4NjhcdTc5M0FcdTRFMERcdTY4MzhcdTVCRjlcdTMwMDIgKi9cclxuICBleHBlY3RVaW4/OiBzdHJpbmcgfCAoKCkgPT4gc3RyaW5nKVxyXG4gIC8qKiBcdTdCMkNcdTRFMDBcdTZCMjFcdTMwMENcdThGREVcdTYzQTVcdTVDMzFcdTdFRUFcdTRFMTRcdTc2N0JcdTVGNTVcdTUzRjdcdTY4MzhcdTVCRjlcdTkwMUFcdThGQzdcdTMwMERcdTY1RjZcdTU2REVcdThDMDNcdUZGMDhcdTg4QzVcdTkxNERcdTVDNDJcdTU3MjhcdThGRDlcdTkxQ0NcdTYzOTIgcmVzdGFydCBcdTU2REVcdTg4NjVcdUZGMDlcdTMwMDIgKi9cclxuICBvblJlYWR5PzogKCkgPT4gdm9pZFxyXG4gIC8qKiBcdTY2RkVcdTdFQ0ZcdTVDMzFcdTdFRUFcdThGQzdcdTMwMDFcdTYzODlcdTdFQkZcdTU0MEVcdTUxOERcdThGREVcdTRFMEFcdTRFMTRcdTY4MzhcdTVCRjlcdTkwMUFcdThGQzdcdTY1RjZcdTU2REVcdThDMDNcdUZGMDhcdTg4QzVcdTkxNERcdTVDNDJcdThCQjBcdTdGM0FcdTUzRTNcdTMwMDFcdTYzOTIgcmVjb25uZWN0IFx1NTZERVx1ODg2NVx1RkYwOVx1MzAwMiAqL1xyXG4gIG9uUmVjb25uZWN0PzogKGluZm86IFJlY29ubmVjdEluZm8pID0+IHZvaWRcclxuICAvKiogXHU1M0Q2XHU1RjUzXHU1MjREXHU2NUY2XHU1MjNCXHVGRjBDXHU5RUQ4XHU4QkE0IERhdGUubm93XHVGRjFCXHU2RDRCXHU4QkQ1XHU2Q0U4XHU1MTY1XHU1MDQ3XHU2NUY2XHU5NDlGXHUzMDAyICovXHJcbiAgbm93PzogKCkgPT4gbnVtYmVyXHJcbiAgLyoqIFx1OTAwMFx1OTA3RiAvIFx1NjNBMlx1NkQ0Qlx1N0I0OVx1NUY4NVx1RkYwQ1x1OUVEOFx1OEJBNCBzZXRUaW1lb3V0XHVGRjFCXHU2RDRCXHU4QkQ1XHU2Q0U4XHU1MTY1XHU1MTREXHU3NzFGXHU3QjQ5XHUzMDAyICovXHJcbiAgd2FpdD86IChtczogbnVtYmVyKSA9PiBQcm9taXNlPHZvaWQ+XHJcbiAgLyoqIFx1OTFDRFx1OEJENVx1OTAwMFx1OTA3Rlx1OEQ3N1x1NkI2NVx1OTVGNFx1OTY5NFx1RkYwOG1zXHVGRjA5XHVGRjBDXHU5RUQ4XHU4QkE0IDUwMDBcdTMwMDIgKi9cclxuICByZXRyeUJhc2VNcz86IG51bWJlclxyXG4gIC8qKiBcdTkxQ0RcdThCRDVcdTkwMDBcdTkwN0ZcdTVDMDFcdTk4NzZcdUZGMDhtc1x1RkYwOVx1RkYwQ1x1OUVEOFx1OEJBNCA2MDAwMFx1MzAwMiAqL1xyXG4gIHJldHJ5TWF4TXM/OiBudW1iZXJcclxuICAvKiogXHU2Q0ExXHU5MTREIFdTIFx1NTczMFx1NTc0MFx1NjVGNlx1NzY4NFx1OTFDRFx1NjNBMlx1OTVGNFx1OTY5NFx1RkYwOG1zXHVGRjA5XHVGRjBDXHU5RUQ4XHU4QkE0IDMwMDAwXHUzMDAyICovXHJcbiAgcHJvYmVNcz86IG51bWJlclxyXG4gIC8qKiBcdTVFRkFcdThGREVcdThEODVcdTY1RjZcdUZGMDhtc1x1RkYwOVx1RkYwQ1x1OUVEOFx1OEJBNCAxMDAwMFx1MzAwMiAqL1xyXG4gIGNvbm5lY3RUaW1lb3V0TXM/OiBudW1iZXJcclxuICAvKiogXHU5MDIwXHU4RkRFXHU2M0E1XHU3Njg0XHU1REU1XHU1MzgyXHVGRjFCXHU0RTBEXHU0RjIwXHU3NTI4XHU1MTY4XHU1QzQwIFdlYlNvY2tldFx1RkYwOFx1NkNBMVx1NjcwOVx1NTE2OFx1NUM0MFx1NUJGOVx1OEM2MVx1NjVGNlx1NUJBMlx1NjIzN1x1N0FFRlx1NEUwRFx1NTQyRlx1NTJBOFx1NUU3Nlx1NTQ0QVx1OEI2Nlx1RkYwOVx1MzAwMiAqL1xyXG4gIHNvY2tldD86IFNvY2tldEZhY3RvcnlcclxuICAvKiogXHU2NUU1XHU1RkQ3XHU1MUZBXHU1M0UzXHUzMDAyICovXHJcbiAgbG9nPzogTG9nU2lua1xyXG59XHJcblxyXG4vKiogXHU0RThCXHU0RUY2XHU1QkEyXHU2MjM3XHU3QUVGXHU1MUZBXHU1M0UzXHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgRXZlbnRDbGllbnQge1xyXG4gIC8qKiBcdTVGMDBcdTU5Q0JcdThGREVcdTYzQTVcdTVGQUFcdTczQUZcdUZGMDhcdTVFNDJcdTdCNDlcdUZGMUFcdTVERjJcdTU0MkZcdTUyQThcdTUxOERcdThDMDNcdTY2MkZcdTdBN0FcdTY0Q0RcdTRGNUNcdUZGMDlcdTMwMDIgKi9cclxuICBzdGFydCgpOiB2b2lkXHJcbiAgLyoqIFx1NTA1Q1x1NkI2Mlx1RkYxQVx1NjVBRFx1NUYwMFx1NUY1M1x1NTI0RFx1OEZERVx1NjNBNVx1NUU3Nlx1N0I0OVx1NUZBQVx1NzNBRlx1NzcxRlx1NkI2M1x1OTAwMFx1NTFGQVx1MzAwMiAqL1xyXG4gIHN0b3AoKTogUHJvbWlzZTx2b2lkPlxyXG4gIC8qKiBcdThGRDBcdTg4NENcdTY1RjZcdTcyQjZcdTYwMDFcdTVGRUJcdTcxNjdcdTMwMDIgKi9cclxuICBzdGF0ZSgpOiB7IGNvbm5lY3RlZDogYm9vbGVhbjsgYXR0ZW1wdHM6IG51bWJlciB9XHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTc3MUZcdTdCNDlcdTVGODVcdUZGMUFcdTc1MUZcdTRFQTdcdTczQUZcdTU4ODNcdTc1MjhcdUZGMEN1bnJlZiBcdTRGRERcdThCQzFcdTRFMERcdTYyRDZcdTRGNEZcdTVCQkZcdTRFM0JcdTkwMDBcdTUxRkFcdTMwMDJcclxuICogQHBhcmFtIG1zIFx1NkJFQlx1NzlEMlx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTUyMzBcdTcwQjlcdTU0MEUgcmVzb2x2ZVx1MzAwMlxyXG4gKi9cclxuZnVuY3Rpb24gZGVmYXVsdFdhaXQobXM6IG51bWJlcik6IFByb21pc2U8dm9pZD4ge1xyXG4gIHJldHVybiBuZXcgUHJvbWlzZTx2b2lkPigocmVzb2x2ZSkgPT4ge1xyXG4gICAgY29uc3QgdGltZXIgPSBzZXRUaW1lb3V0KHJlc29sdmUsIG1zKVxyXG4gICAgdGltZXIudW5yZWY/LigpXHJcbiAgfSlcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1OUVEOFx1OEJBNFx1OEZERVx1NjNBNVx1NURFNVx1NTM4Mlx1RkYxQVx1NzUyOCBOb2RlIFx1ODFFQVx1NUUyNlx1NzY4NFx1NTE2OFx1NUM0MCBXZWJTb2NrZXRcdTMwMDJcclxuICogQHJldHVybnMgXHU1REU1XHU1MzgyXHVGRjFCXHU2Q0ExXHU2NzA5XHU1MTY4XHU1QzQwXHU1QkY5XHU4QzYxXHVGRjA4Tm9kZSA8IDIyXHVGRjA5XHU2NUY2XHU4RkQ0XHU1NkRFIG51bGxcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIGRlZmF1bHRTb2NrZXRGYWN0b3J5KCk6IFNvY2tldEZhY3RvcnkgfCBudWxsIHtcclxuICBjb25zdCBjYW5kaWRhdGUgPSAoZ2xvYmFsVGhpcyBhcyB7IFdlYlNvY2tldD86IHVua25vd24gfSkuV2ViU29ja2V0XHJcbiAgaWYgKHR5cGVvZiBjYW5kaWRhdGUgIT09ICdmdW5jdGlvbicpIHJldHVybiBudWxsXHJcbiAgY29uc3QgQ3RvciA9IGNhbmRpZGF0ZSBhcyBuZXcgKHVybDogc3RyaW5nKSA9PiBSYXdTb2NrZXRcclxuICByZXR1cm4gKHVybDogc3RyaW5nKTogUmF3U29ja2V0ID0+IG5ldyBDdG9yKHVybClcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NTNENlx1NTczMFx1NTc0MFx1OTFDQ1x1NzY4NCBob3N0OnBvcnRcdUZGMDhcdTY1RTVcdTVGRDdcdTkxQ0NcdTUzRUFcdTUxRkFcdTczQjBcdThGRDlcdTRFMkFcdUZGMENcdTRFMERcdTUxRkFcdTczQjAgdG9rZW5cdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIHVybCBcdTVCOENcdTY1NzRcdTU3MzBcdTU3NDBcdTMwMDJcclxuICogQHJldHVybnMgaG9zdDpwb3J0XHVGRjFCXHU4OUUzXHU2NzkwXHU0RTBEXHU1MUZBXHU2NzY1XHU4RkQ0XHU1NkRFXHU1MzlGXHU2NTg3XHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiBob3N0T2YodXJsOiBzdHJpbmcpOiBzdHJpbmcge1xyXG4gIHRyeSB7XHJcbiAgICByZXR1cm4gbmV3IFVSTCh1cmwpLmhvc3RcclxuICB9IGNhdGNoIHtcclxuICAgIHJldHVybiB1cmxcclxuICB9XHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTYyOEEgdG9rZW4gXHU2MkZDXHU4RkRCXHU1NzMwXHU1NzQwXHU2N0U1XHU4QkUyXHU1M0MyXHU2NTcwXHVGRjA4V2ViU29ja2V0IFx1NkNBMVx1NkNENVx1NUUyNlx1ODFFQVx1NUI5QVx1NEU0OVx1OEJGN1x1NkM0Mlx1NTkzNFx1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gd3NVcmwgV1MgXHU1NzMwXHU1NzQwXHUzMDAyXHJcbiAqIEBwYXJhbSB0b2tlbiBcdThCQkZcdTk1RUVcdTRFRTRcdTcyNENcdUZGMUJcdTdBN0FcdTRFMzJcdTRFMERcdTYyRkNcdTMwMDJcclxuICogQHJldHVybnMgXHU2MkZDXHU1OTdEXHU3Njg0XHU1NzMwXHU1NzQwXHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiB3aXRoVG9rZW4od3NVcmw6IHN0cmluZywgdG9rZW46IHN0cmluZyk6IHN0cmluZyB7XHJcbiAgY29uc3QgY2xlYW4gPSB3c1VybC50cmltKClcclxuICBpZiAodG9rZW4gPT09ICcnKSByZXR1cm4gY2xlYW5cclxuICByZXR1cm4gYCR7Y2xlYW59JHtjbGVhbi5pbmNsdWRlcygnPycpID8gJyYnIDogJz8nfWFjY2Vzc190b2tlbj0ke2VuY29kZVVSSUNvbXBvbmVudCh0b2tlbil9YFxyXG59XHJcblxyXG4vKipcclxuICogXHU1MjFCXHU1RUZBIE9uZUJvdCBcdTRFOEJcdTRFRjZcdTVCQTJcdTYyMzdcdTdBRUZcdTMwMDJcclxuICogQHBhcmFtIG9wdGlvbnMgXHU4OUMxIEV2ZW50Q2xpZW50T3B0aW9uc1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTRFOEJcdTRFRjZcdTVCQTJcdTYyMzdcdTdBRUZcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBjcmVhdGVFdmVudENsaWVudChvcHRpb25zOiBFdmVudENsaWVudE9wdGlvbnMpOiBFdmVudENsaWVudCB7XHJcbiAgY29uc3Qgbm93ID0gb3B0aW9ucy5ub3cgPz8gRGF0ZS5ub3dcclxuICBjb25zdCBsb2cgPSBvcHRpb25zLmxvZ1xyXG4gIGNvbnN0IHJldHJ5QmFzZU1zID0gTWF0aC5tYXgoMCwgb3B0aW9ucy5yZXRyeUJhc2VNcyA/PyA1MDAwKVxyXG4gIGNvbnN0IHJldHJ5TWF4TXMgPSBNYXRoLm1heChyZXRyeUJhc2VNcywgb3B0aW9ucy5yZXRyeU1heE1zID8/IDYwXzAwMClcclxuICBjb25zdCBwcm9iZU1zID0gTWF0aC5tYXgoMSwgb3B0aW9ucy5wcm9iZU1zID8/IDMwXzAwMClcclxuICBjb25zdCBjb25uZWN0VGltZW91dE1zID0gTWF0aC5tYXgoMSwgb3B0aW9ucy5jb25uZWN0VGltZW91dE1zID8/IDEwXzAwMClcclxuICBjb25zdCB3YWl0ID0gb3B0aW9ucy53YWl0ID8/IGRlZmF1bHRXYWl0XHJcbiAgY29uc3QgZmFjdG9yeTogU29ja2V0RmFjdG9yeSB8IG51bGwgPSBvcHRpb25zLnNvY2tldCA/PyBkZWZhdWx0U29ja2V0RmFjdG9yeSgpXHJcbiAgLyoqIFx1NTNENlx1NUY1M1x1NTI0RFx1OTE0RFx1N0Y2RVx1NzY4NFx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1RkYwQ1x1OEZEMFx1ODg0Q1x1NEUyRFx1NjUzOVx1NTNGN1x1NjVGNlx1NEUwQlx1NEUwMFx1Njc2MVx1NEU4Qlx1NEVGNlx1NTM3M1x1NjVGNlx1OTFDN1x1NzUyOFx1NjVCMFx1NTAzQ1x1MzAwMiAqL1xyXG4gIGNvbnN0IGV4cGVjdGVkVWluID0gKCk6IHN0cmluZyA9PiB7XHJcbiAgICBjb25zdCBleHBlY3RlZCA9IG9wdGlvbnMuZXhwZWN0VWluXHJcbiAgICByZXR1cm4gKHR5cGVvZiBleHBlY3RlZCA9PT0gJ2Z1bmN0aW9uJyA/IGV4cGVjdGVkKCkgOiBleHBlY3RlZCA/PyAnJykudHJpbSgpXHJcbiAgfVxyXG5cclxuICBsZXQgc3RhcnRlZCA9IGZhbHNlXHJcbiAgbGV0IHN0b3BwZWQgPSBmYWxzZVxyXG4gIGxldCBjb25uZWN0ZWQgPSBmYWxzZVxyXG4gIGxldCBhdHRlbXB0cyA9IDBcclxuICAvKiogb25SZWFkeSBcdTY2MkZcdTU0MjZcdTVERjJcdTg5RTZcdTUzRDFcdThGQzdcdUZGMUFcdTg5RTZcdTUzRDFcdThGQzdcdTRFNEJcdTU0MEVcdUZGMENcdTMwMENcdTYzODlcdTdFQkZcdTIxOTJcdTUxOERcdThGREVcdTRFMEFcdTMwMERcdTYyNERcdTdCOTcgb25SZWNvbm5lY3RcdUZGMDhcdTgwMENcdTRFMERcdTY2MkZcdTdCMkNcdTRFMDBcdTZCMjFcdTVDMzFcdTdFRUFcdUZGMDlcdTMwMDIgKi9cclxuICBsZXQgZXZlclJlYWR5ID0gZmFsc2VcclxuICBsZXQgd2FybmVkTm9VcmwgPSBmYWxzZVxyXG4gIC8qKiBcdTVERjJcdTdFQ0ZcdTRFM0FcdTU0RUFcdTRFMkFcdTU3MzBcdTU3NDBcdTU0NEFcdThGQzdcdTMwMENcdThGREVcdTRFMERcdTRFMEFcdTMwMERcdUZGMUFcdTU0MENcdTRFMDBcdTU3MzBcdTU3NDBcdTc2ODRcdThGREVcdTdFRURcdTU5MzFcdThEMjVcdTUzRUFcdTU0NEFcdThCNjZcdTRFMDBcdTZCMjFcdUZGMENcdTkwN0ZcdTUxNERcdTkwMDBcdTkwN0ZcdTVDMDFcdTk4NzZcdTU0MEVcdTZCQ0ZcdTUyMDZcdTk0OUZcdTUyMzdcdTRFMDBcdTY3NjFcdTMwMDIgKi9cclxuICBsZXQgd2FybmVkRmFpbEhvc3QgPSAnJ1xyXG4gIGxldCBjb25zZWN1dGl2ZUZhaWxzID0gMFxyXG4gIGxldCBsb29wRG9uZTogUHJvbWlzZTx2b2lkPiA9IFByb21pc2UucmVzb2x2ZSgpXHJcbiAgLyoqIFx1NjhDMFx1NkQ0Qlx1NTIzMFx1NjM4OVx1N0VCRlx1NzY4NFx1NjVGNlx1NTIzQlx1RkYxQm51bGwgXHU4ODY4XHU3OTNBXHU1RjUzXHU1MjREXHU1NzI4XHU3RUJGXHU2MjE2XHU0RUNFXHU2Q0ExXHU4RkRFXHU0RTBBXHU4RkM3XHUzMDAyICovXHJcbiAgbGV0IGRpc2Nvbm5lY3RlZEF0OiBudW1iZXIgfCBudWxsID0gbnVsbFxyXG4gIC8qKiBcdTVGNTNcdTUyNERcdThGREVcdTYzQTVcdUZGMUJcdTc2N0JcdTk1MTlcdTUzRjdcdTY1RjZcdTg5ODFcdTRFQ0VcdTZEODhcdTYwNkZcdTU2REVcdThDMDNcdTkxQ0NcdTYyOEFcdTVCODNcdTUxNzNcdTYzODlcdTMwMDIgKi9cclxuICBsZXQgY3VycmVudDogUmF3U29ja2V0IHwgbnVsbCA9IG51bGxcclxuICAvKiogc3RvcCBcdTY1RjZcdTY1M0VcdTg4NENcdTYyNDBcdTY3MDlcdTU3MjhcdTdCNDlcdTc2ODRcdTkwMDBcdTkwN0YgLyBcdTYzQTJcdTZENEJcdTMwMDIgKi9cclxuICBsZXQgcmVsZWFzZTogKCkgPT4gdm9pZCA9ICgpID0+IHt9XHJcbiAgY29uc3Qgc3RvcFNpZ25hbCA9IG5ldyBQcm9taXNlPHZvaWQ+KChyZXNvbHZlKSA9PiB7XHJcbiAgICByZWxlYXNlID0gcmVzb2x2ZVxyXG4gIH0pXHJcblxyXG4gIC8qKlxyXG4gICAqIFx1N0I0OVx1NUY4NVx1RkYwQ1x1NEY0NiBzdG9wIFx1NEYxOFx1NTE0OFx1RkYxQVx1NTA1Q1x1NUJBMlx1NjIzN1x1N0FFRlx1NEUwRFx1NUZDNVx1N0I0OVx1NUI4Q1x1OTAwMFx1OTA3Rlx1MzAwMlxyXG4gICAqIEBwYXJhbSBtcyBcdTY3MkNcdTY3NjVcdTg5ODFcdTdCNDlcdTU5MUFcdTRFNDVcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICAgKi9cclxuICBhc3luYyBmdW5jdGlvbiB3YWl0T3JTdG9wKG1zOiBudW1iZXIpOiBQcm9taXNlPHZvaWQ+IHtcclxuICAgIGF3YWl0IFByb21pc2UucmFjZShbd2FpdChtcyksIHN0b3BTaWduYWxdKVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU1OTA0XHU3NDA2XHU0RTAwXHU2NzYxXHU2M0E4XHU5MDAxXHVGRjFBSlNPTiBcdTIxOTIgXHU0RThCXHU0RUY2IFx1MjE5MiBvbkV2ZW50XHUzMDAyXHU5NzVFIEpTT05cdTMwMDFcdTk3NUVcdTRFOEJcdTRFRjZcdTMwMDFcdTc2N0JcdTk1MTlcdTUzRjdcdTkwRkRcdTVDMzFcdTU3MzBcdTRFMjJcdTVGMDNcdTMwMDJcclxuICAgKiBAcGFyYW0gZGF0YSBcdTRFMDBcdTVFMjdcdTUzOUZcdTY1ODdcdUZGMDhcdTUzRUFcdTUzRUZcdTgwRkRcdTY2MkZcdTY1ODdcdTY3MkNcdTVFMjdcdUZGMENcdTRFOENcdThGREJcdTUyMzZcdTVFMjdcdTc2RjRcdTYzQTVcdTRFMjJcdUZGMDlcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdThCRTVcdTRFOEJcdTRFRjZcdTY2MkZcdTU0MjZcdThCQzFcdTY2MEVcdTRFODZcdTc2N0JcdTVGNTVcdTUzRjdcdTZCNjNcdTc4NkVcdUZGMDhzZWxmX2lkIFx1NEUwRVx1NjcxRlx1NjcxQlx1NEUwMFx1ODFGNFx1RkYwOVx1MjAxNFx1MjAxNG9uUmVhZHkgLyBvblJlY29ubmVjdCBcdTc2ODRcdTg5RTZcdTUzRDFcdTRGOURcdTYzNkVcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBoYW5kbGVNZXNzYWdlKGRhdGE6IHVua25vd24pOiBib29sZWFuIHtcclxuICAgIGlmICh0eXBlb2YgZGF0YSAhPT0gJ3N0cmluZycpIHJldHVybiBmYWxzZVxyXG4gICAgbGV0IHBhcnNlZDogdW5rbm93blxyXG4gICAgdHJ5IHtcclxuICAgICAgcGFyc2VkID0gSlNPTi5wYXJzZShkYXRhKVxyXG4gICAgfSBjYXRjaCB7XHJcbiAgICAgIGxvZz8ud2FybignT25lQm90IFx1NjNBOFx1Njc2NVx1NzY4NFx1NEUwRFx1NjYyRiBKU09OXHVGRjBDXHU1REYyXHU0RTIyXHU1RjAzJylcclxuICAgICAgcmV0dXJuIGZhbHNlXHJcbiAgICB9XHJcbiAgICBpZiAocGFyc2VkID09PSBudWxsIHx8IHR5cGVvZiBwYXJzZWQgIT09ICdvYmplY3QnIHx8IEFycmF5LmlzQXJyYXkocGFyc2VkKSkgcmV0dXJuIGZhbHNlXHJcbiAgICBjb25zdCBldiA9IHBhcnNlZCBhcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPlxyXG4gICAgLy8gZWNobyBcdTY2MkYgV1MgXHU1MkE4XHU0RjVDXHU1NENEXHU1RTk0XHVGRjA4XHU1QzA2XHU2NzY1XHU1NzI4IFdTIFx1NEUwQVx1OEMwM1x1NTJBOFx1NEY1Q1x1NjI0RFx1NjcwOVx1RkYwOVx1RkYwQ1x1NEUwRFx1NjYyRlx1NEU4Qlx1NEVGNlxyXG4gICAgaWYgKHR5cGVvZiBldi5lY2hvID09PSAnc3RyaW5nJyAmJiBldi5lY2hvICE9PSAnJykgcmV0dXJuIGZhbHNlXHJcbiAgICBpZiAodHlwZW9mIGV2LnBvc3RfdHlwZSAhPT0gJ3N0cmluZycpIHJldHVybiBmYWxzZVxyXG5cclxuICAgIGNvbnN0IGV4cGVjdGVkID0gZXhwZWN0ZWRVaW4oKVxyXG4gICAgY29uc3Qgc2VsZiA9IGV2LnNlbGZfaWRcclxuICAgIGlmIChleHBlY3RlZCAhPT0gJycgJiYgc2VsZiAhPT0gdW5kZWZpbmVkICYmIHNlbGYgIT09IG51bGwgJiYgU3RyaW5nKHNlbGYpICE9PSBleHBlY3RlZCkge1xyXG4gICAgICBsb2c/LmVycm9yKGBPbmVCb3QgXHU3NjdCXHU5NTE5XHU1M0Y3XHVGRjFBXHU0RThCXHU0RUY2IHNlbGZfaWQ9JHtTdHJpbmcoc2VsZil9XHVGRjBDXHU2NzFGXHU2NzFCICR7ZXhwZWN0ZWR9XHUzMDAyXHU2NUFEXHU1RjAwXHU4RkRFXHU2M0E1XHU1RTc2XHU0RTIyXHU1RjAzXHU4QkU1XHU0RThCXHU0RUY2YClcclxuICAgICAgLy8gXHU2MzA5XHU2NzAwXHU5NTdGXHU5MDAwXHU5MDdGXHU5MUNEXHU4QkQ1XHVGRjFBXHU0RTNCXHU0RUJBXHU2MzYyXHU1NkRFXHU2QjYzXHU3ODZFXHU3NjdCXHU1RjU1XHU1M0Y3XHU1NDBFXHU4MEZEXHU4MUVBXHU2MTA4XHJcbiAgICAgIGNvbnNlY3V0aXZlRmFpbHMgPSA5OVxyXG4gICAgICB0cnkge1xyXG4gICAgICAgIGN1cnJlbnQ/LmNsb3NlKClcclxuICAgICAgfSBjYXRjaCB7XHJcbiAgICAgICAgLy8gXHU1REYyXHU2NUFEXHU1RjAwXHJcbiAgICAgIH1cclxuICAgICAgcmV0dXJuIGZhbHNlXHJcbiAgICB9XHJcbiAgICBvcHRpb25zLm9uRXZlbnQoZXYgYXMgT25lYm90RXZlbnQpXHJcbiAgICAvLyBcdTc2N0JcdTVGNTVcdTUzRjdcdTY4MzhcdTVCRjlcdTkwMUFcdThGQzdcdTc2ODRcdTUyMjRcdTYzNkVcdUZGMUFcdTZDQTFcdTkxNEQgZXhwZWN0VWluIFx1NjVFMFx1OTcwMFx1NjgzOFx1NUJGOVx1RkYxQlx1OTE0RFx1NEU4Nlx1NUMzMVx1ODk4MVx1NjcwOVx1NEUwMFx1Njc2MSBzZWxmX2lkIFx1NUJGOVx1NUY5N1x1NEUwQVx1NzY4NFx1NEU4Qlx1NEVGNlxyXG4gICAgLy8gXHVGRjA4XHU2Q0ExXHU1RTI2IHNlbGZfaWQgXHU3Njg0XHU0RThCXHU0RUY2XHU3MTY3XHU1RTM4XHU2Mjk1XHU3RUQ5IG9uRXZlbnRcdUZGMENcdTRGNDZcdThCQzFcdTY2MEVcdTRFMERcdTRFODZcdTc2N0JcdTVGNTVcdTUzRjdcdUZGMENcdTVDMzFcdTdFRUFcdTdFRTdcdTdFRURcdTdCNDlcdUZGMDlcclxuICAgIHJldHVybiBleHBlY3RlZCA9PT0gJycgfHwgKHNlbGYgIT09IHVuZGVmaW5lZCAmJiBzZWxmICE9PSBudWxsKVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU4RkRFXHU0RTAwXHU2QjIxXHU1RTc2XHU3QjQ5XHU1MjMwXHU1QjgzXHU1MTczXHU5NUVEXHVGRjA4XHU1RUZBXHU4RkRFXHU1OTMxXHU4RDI1XHU0RTVGXHU1NzI4XHU4RkQ5XHU2NzYxIHByb21pc2UgXHU5MUNDXHU2NTM2XHU1QzNFXHVGRjA5XHUzMDAyXHJcbiAgICogQHBhcmFtIHRhcmdldCBcdThGREVcdTYzQTVcdTc2RUVcdTY4MDdcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdThGREVcdTYzQTVcdTUxNzNcdTk1RURcdTU0MEUgcmVzb2x2ZVx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIGNvbm5lY3RPbmNlKG1ha2U6IFNvY2tldEZhY3RvcnksIHRhcmdldDogR2F0ZXdheVRhcmdldCk6IFByb21pc2U8dm9pZD4ge1xyXG4gICAgcmV0dXJuIG5ldyBQcm9taXNlPHZvaWQ+KChyZXNvbHZlKSA9PiB7XHJcbiAgICAgIGNvbnN0IHVybCA9IHdpdGhUb2tlbih0YXJnZXQud3NVcmwsIHRhcmdldC53c1Rva2VuKVxyXG4gICAgICBsZXQgc29jazogUmF3U29ja2V0XHJcbiAgICAgIHRyeSB7XHJcbiAgICAgICAgc29jayA9IG1ha2UodXJsKVxyXG4gICAgICB9IGNhdGNoIChlcnIpIHtcclxuICAgICAgICBsb2c/Lndhcm4oYE9uZUJvdCBXUyBcdTU3MzBcdTU3NDBcdTRFMERcdTU0MDhcdTZDRDVcdUZGMENcdTY1RTBcdTZDRDVcdThGREVcdTYzQTVcdUZGMUEke2VyciBpbnN0YW5jZW9mIEVycm9yID8gZXJyLm1lc3NhZ2UgOiBTdHJpbmcoZXJyKX1gKVxyXG4gICAgICAgIGNvbnNlY3V0aXZlRmFpbHMgKz0gMVxyXG4gICAgICAgIHJlc29sdmUoKVxyXG4gICAgICAgIHJldHVyblxyXG4gICAgICB9XHJcbiAgICAgIGN1cnJlbnQgPSBzb2NrXHJcbiAgICAgIGxldCBzZXR0bGVkID0gZmFsc2VcclxuICAgICAgbGV0IG9wZW5lZCA9IGZhbHNlXHJcbiAgICAgIC8qKiBcdTY3MkNcdTZCMjFcdThGREVcdTYzQTVcdTY2MkZcdTU0MjZcdTVERjJcdTkwMUFcdThGQzdcdTc2N0JcdTVGNTVcdTUzRjdcdTY4MzhcdTVCRjlcdUZGMDhcdTZDQTFcdTkxNEQgZXhwZWN0VWluIFx1NjVGNlx1NUVGQVx1OEZERVx1NTM3M1x1ODlDNlx1NEUzQVx1OTAxQVx1OEZDN1x1RkYwOVx1MzAwMiAqL1xyXG4gICAgICBsZXQgdmVyaWZpZWQgPSBleHBlY3RlZFVpbigpID09PSAnJ1xyXG5cclxuICAgICAgLyoqXHJcbiAgICAgICAqIFx1OEZERVx1NjNBNVx1NUMzMVx1N0VFQVx1RkYwOFx1NzY3Qlx1NUY1NVx1NTNGN1x1NjgzOFx1NUJGOVx1OTAxQVx1OEZDN1x1NjI0RFx1N0I5N1x1RkYwOVx1RkYxQVx1OTk5Nlx1NkIyMVx1ODlFNlx1NTNEMSBvblJlYWR5XHVGRjFCXHU0RTRCXHU1NDBFXHU2QkNGXHU2QjIxXHUzMDBDXHU2Mzg5XHU3RUJGXHUyMTkyXHU1MThEXHU4RkRFXHU0RTBBXHUzMDBEXHU4OUU2XHU1M0QxIG9uUmVjb25uZWN0XHUzMDAyXHJcbiAgICAgICAqIFx1NjgzOFx1NUJGOVx1OTAxQVx1OEZDN1x1NTI0RFx1N0VERFx1NEUwRFx1ODlFNlx1NTNEMVx1MjAxNFx1MjAxNFx1OEZERVx1NzY4NFx1NEUwRFx1NjYyRlx1NTJBOVx1NjI0Qlx1ODFFQVx1NURGMVx1NzY4NFx1NTNGN1x1NjVGNlx1RkYwQ1x1NEUwQVx1NUM0Mlx1NEUwRFx1OEJFNVx1NjM2RVx1NkI2NFx1NjJDOVx1NTM4Nlx1NTNGMlx1RkYwOFx1ODg0Q1x1NEUzQVx1ODg2OCBTLTAxXHVGRjA5XHUzMDAyXHJcbiAgICAgICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAgICAgKi9cclxuICAgICAgY29uc3QgbWFya1JlYWR5ID0gKCk6IHZvaWQgPT4ge1xyXG4gICAgICAgIGNvbnN0IGF0ID0gbm93KClcclxuICAgICAgICBpZiAoIWV2ZXJSZWFkeSkge1xyXG4gICAgICAgICAgZXZlclJlYWR5ID0gdHJ1ZVxyXG4gICAgICAgICAgbG9nPy5pbmZvKGBPbmVCb3QgXHU0RThCXHU0RUY2XHU4RkRFXHU2M0E1XHU1REYyXHU1RUZBXHU3QUNCXHVGRjFBJHtob3N0T2YodGFyZ2V0LndzVXJsKX1gKVxyXG4gICAgICAgICAgb3B0aW9ucy5vblJlYWR5Py4oKVxyXG4gICAgICAgICAgcmV0dXJuXHJcbiAgICAgICAgfVxyXG4gICAgICAgIGNvbnN0IGZyb20gPSBkaXNjb25uZWN0ZWRBdFxyXG4gICAgICAgIGlmIChmcm9tICE9PSBudWxsKSB7XHJcbiAgICAgICAgICBsb2c/LmluZm8oYE9uZUJvdCBcdTRFOEJcdTRFRjZcdThGREVcdTYzQTVcdTVERjJcdTYwNjJcdTU5MERcdUZGMDhcdTY1QURcdTdFQkYgJHtNYXRoLnJvdW5kKChhdCAtIGZyb20pIC8gMTAwMCl9IFx1NzlEMlx1RkYwOWApXHJcbiAgICAgICAgICBvcHRpb25zLm9uUmVjb25uZWN0Py4oeyBmcm9tLCB0bzogYXQgfSlcclxuICAgICAgICB9XHJcbiAgICAgICAgZGlzY29ubmVjdGVkQXQgPSBudWxsXHJcbiAgICAgIH1cclxuXHJcbiAgICAgIC8qKiBcdTY1MzZcdTVDM0VcdUZGMUFcdTUzRUEgcmVzb2x2ZSBcdTRFMDBcdTZCMjFcdUZGMENcdTUwNUNcdTYzODlcdTVFRkFcdThGREVcdThEODVcdTY1RjZcdTVCOUFcdTY1RjZcdTU2NjhcdTMwMDIgKi9cclxuICAgICAgY29uc3QgZmluaXNoID0gKCk6IHZvaWQgPT4ge1xyXG4gICAgICAgIGlmIChzZXR0bGVkKSByZXR1cm5cclxuICAgICAgICBzZXR0bGVkID0gdHJ1ZVxyXG4gICAgICAgIGNsZWFyVGltZW91dCh0aW1lcilcclxuICAgICAgICBpZiAoY3VycmVudCA9PT0gc29jaykgY3VycmVudCA9IG51bGxcclxuICAgICAgICByZXNvbHZlKClcclxuICAgICAgfVxyXG5cclxuICAgICAgLy8gXHU1RUZBXHU4RkRFXHU4RDg1XHU2NUY2XHVGRjFBXHU2M0UxXHU2MjRCXHU0RTBEXHU1QjhDXHU1QzMxXHU2NUFEXHU2Mzg5XHVGRjBDXHU0RUE0XHU3RUQ5IGNsb3NlIFx1NjUzNlx1NUMzRVx1RkYwOFx1OTYzMlx1NkI2Mlx1NTM0QVx1OEZERVx1NjNBNVx1NjI4QVx1NUZBQVx1NzNBRlx1NjMwMlx1NkI3Qlx1RkYwOVxyXG4gICAgICBjb25zdCB0aW1lciA9IHNldFRpbWVvdXQoKCkgPT4ge1xyXG4gICAgICAgIGxvZz8ud2FybihgT25lQm90IFdTIFx1NUVGQVx1OEZERVx1OEQ4NVx1NjVGNlx1RkYwOCR7Y29ubmVjdFRpbWVvdXRNc31tc1x1RkYwOVx1RkYwQ1x1NjcyQ1x1OEY2RVx1NjUzRVx1NUYwM2ApXHJcbiAgICAgICAgdHJ5IHtcclxuICAgICAgICAgIHNvY2suY2xvc2UoKVxyXG4gICAgICAgIH0gY2F0Y2gge1xyXG4gICAgICAgICAgLy8gXHU1REYyXHU3RUNGXHU2QjdCXHU0RTg2XHJcbiAgICAgICAgfVxyXG4gICAgICB9LCBjb25uZWN0VGltZW91dE1zKVxyXG4gICAgICB0aW1lci51bnJlZj8uKClcclxuXHJcbiAgICAgIHNvY2suYWRkRXZlbnRMaXN0ZW5lcignb3BlbicsICgpID0+IHtcclxuICAgICAgICBjbGVhclRpbWVvdXQodGltZXIpXHJcbiAgICAgICAgb3BlbmVkID0gdHJ1ZVxyXG4gICAgICAgIGNvbm5lY3RlZCA9IHRydWVcclxuICAgICAgICBjb25zZWN1dGl2ZUZhaWxzID0gMFxyXG4gICAgICAgIC8vIFx1OEZERVx1NEUwQVx1OEZDN1x1NUMzMVx1NkUwNVx1NjM4OVx1NTQ0QVx1OEI2Nlx1OEJCMFx1NUZDNlx1RkYxQVx1NEVFNVx1NTQwRVx1NTE4RFx1NjM4OVx1N0VCRlx1NjYyRlx1NjVCMFx1NEUwMFx1OEY2RVx1NjU0NVx1OTY5Q1x1RkYwQ1x1NTAzQ1x1NUY5N1x1NTE4RFx1NTQ0QVx1OEI2Nlx1NEUwMFx1NkIyMVxyXG4gICAgICAgIHdhcm5lZEZhaWxIb3N0ID0gJydcclxuICAgICAgICAvLyBcdTZDQTFcdTkxNEQgZXhwZWN0VWluIFx1NjVGNlx1NjVFMFx1NEVDRVx1NjgzOFx1NUJGOVx1RkYwQ1x1NUVGQVx1OEZERVx1NTM3M1x1ODlDNlx1NEUzQVx1NUMzMVx1N0VFQVx1RkYxQlx1OTE0RFx1NEU4Nlx1NUMzMVx1N0I0OVx1N0IyQ1x1NEUwMFx1Njc2MSBzZWxmX2lkIFx1NUJGOVx1NUY5N1x1NEUwQVx1NzY4NFx1NEU4Qlx1NEVGNlxyXG4gICAgICAgIGlmICh2ZXJpZmllZCkgbWFya1JlYWR5KClcclxuICAgICAgfSlcclxuXHJcbiAgICAgIHNvY2suYWRkRXZlbnRMaXN0ZW5lcignbWVzc2FnZScsIChldmVudCkgPT4ge1xyXG4gICAgICAgIGlmICghb3BlbmVkKSByZXR1cm5cclxuICAgICAgICAvLyBcdTc2N0JcdTVGNTVcdTUzRjdcdTY4MzhcdTVCRjlcdTkwMUFcdThGQzdcdTc2ODRcdTdCMkNcdTRFMDBcdTY3NjFcdTRFOEJcdTRFRjZcdTYyNERcdTg5RTZcdTUzRDFcdTVDMzFcdTdFRUFcdUZGMUJcdTc2N0JcdTk1MTlcdTUzRjdcdUZGMDhcdTY4MzhcdTVCRjlcdTRFMERcdTkwMUFcdThGQzdcdUZGMDlcdTU3MjggaGFuZGxlTWVzc2FnZSBcdTkxQ0NcdTY1QURcdTVGMDBcclxuICAgICAgICBpZiAoaGFuZGxlTWVzc2FnZShldmVudC5kYXRhKSAmJiAhdmVyaWZpZWQpIHtcclxuICAgICAgICAgIHZlcmlmaWVkID0gdHJ1ZVxyXG4gICAgICAgICAgbWFya1JlYWR5KClcclxuICAgICAgICB9XHJcbiAgICAgIH0pXHJcblxyXG4gICAgICBzb2NrLmFkZEV2ZW50TGlzdGVuZXIoJ2Vycm9yJywgKCkgPT4ge1xyXG4gICAgICAgIGlmIChvcGVuZWQpIHJldHVyblxyXG4gICAgICAgIC8vIFx1NTQwQ1x1NEUwMFx1NkIyMVx1NjU0NVx1OTY5Q1x1NTNFQVx1NTQ0QVx1OEI2Nlx1NEUwMFx1Njc2MVx1RkYxQVx1OTAwMFx1OTA3Rlx1NUMwMVx1OTg3Nlx1NTQwRVx1NkJDRlx1OEY2RVx1OTBGRFx1NTIzNyB3YXJuIFx1NEYxQVx1NjI4QVx1OTc2Mlx1Njc3Rlx1NTQ4Q1x1N0VDOFx1N0FFRlx1NTIzN1x1NkVFMVx1RkYwQ1xyXG4gICAgICAgIC8vIFx1NjM5Mlx1OTY5Q1x1ODk4MVx1NzY4NFx1OTFDRFx1NTkwRFx1NEZFMVx1NjA2Rlx1OTY0RFx1N0VBN1x1NTIzMCBkZWJ1Z1x1RkYwOFx1OTc2Mlx1Njc3Rlx1NjMwOVx1N0VBN1x1NTIyQlx1OEZDN1x1NkVFNFx1NEVDRFx1NzcwQlx1NUY5N1x1NTIzMFx1RkYwOVxyXG4gICAgICAgIGNvbnN0IGhvc3QgPSBob3N0T2YodGFyZ2V0LndzVXJsKVxyXG4gICAgICAgIGlmICh3YXJuZWRGYWlsSG9zdCAhPT0gaG9zdCkge1xyXG4gICAgICAgICAgd2FybmVkRmFpbEhvc3QgPSBob3N0XHJcbiAgICAgICAgICBsb2c/Lndhcm4oYE9uZUJvdCBXUyBcdThGREVcdTRFMERcdTRFMEFcdUZGMUEke2hvc3R9XHVGRjA4XHU4MUVBXHU1MkE4XHU5MUNEXHU4QkQ1XHU0RTJEXHVGRjBDXHU1NDBDXHU0RTAwXHU1NzMwXHU1NzQwXHU4RkRFXHU3RUVEXHU1OTMxXHU4RDI1XHU0RTBEXHU1MThEXHU5MUNEXHU1OTBEXHU1NDRBXHU4QjY2XHVGRjA5YClcclxuICAgICAgICB9IGVsc2Uge1xyXG4gICAgICAgICAgbG9nPy5kZWJ1ZyhgT25lQm90IFdTIFx1NEVDRFx1OEZERVx1NEUwRFx1NEUwQVx1RkYxQSR7aG9zdH1cdUZGMDhcdTdCMkMgJHtjb25zZWN1dGl2ZUZhaWxzICsgMX0gXHU2QjIxXHU1OTMxXHU4RDI1XHVGRjA5YClcclxuICAgICAgICB9XHJcbiAgICAgICAgLy8gXHU2M0UxXHU2MjRCXHU4OEFCXHU2MkQyXHVGRjA4dG9rZW4gXHU0RTBEXHU1QkY5XHVGRjA5XHU2NUY2XHU2NzA5XHU3Njg0XHU1QjlFXHU3M0IwXHU1M0VBXHU1M0QxIGVycm9yIFx1NEUwRFx1NTNEMSBjbG9zZVx1RkYxQVxyXG4gICAgICAgIC8vIFx1NEUzQlx1NTJBOFx1NjUzNlx1NUMzRVx1RkYwQ1x1OEJBOVx1NEUzQlx1NUZBQVx1NzNBRlx1NzE2N1x1NUUzOFx1OTAwMFx1OTA3Rlx1OTFDRFx1OEJENVx1RkYwQ1x1NTIyQlx1NTcyOFx1OEZEOVx1Njc2MVx1NkI3Qlx1OEZERVx1NjNBNVx1NEUwQVx1NUU3Mlx1N0I0OVxyXG4gICAgICAgIHRyeSB7XHJcbiAgICAgICAgICBzb2NrLmNsb3NlKClcclxuICAgICAgICB9IGNhdGNoIHtcclxuICAgICAgICAgIC8vIFx1NURGMlx1N0VDRlx1NkI3Qlx1NEU4NlxyXG4gICAgICAgIH1cclxuICAgICAgICBmaW5pc2goKVxyXG4gICAgICB9KVxyXG5cclxuICAgICAgc29jay5hZGRFdmVudExpc3RlbmVyKCdjbG9zZScsICgpID0+IHtcclxuICAgICAgICBpZiAob3BlbmVkKSB7XHJcbiAgICAgICAgICBvcGVuZWQgPSBmYWxzZVxyXG4gICAgICAgICAgY29ubmVjdGVkID0gZmFsc2VcclxuICAgICAgICAgIGRpc2Nvbm5lY3RlZEF0ID0gbm93KClcclxuICAgICAgICB9IGVsc2Uge1xyXG4gICAgICAgICAgY29uc2VjdXRpdmVGYWlscyArPSAxXHJcbiAgICAgICAgfVxyXG4gICAgICAgIGZpbmlzaCgpXHJcbiAgICAgIH0pXHJcblxyXG4gICAgICAvLyBcdTUwNUNcdTY3M0FcdTUxNUNcdTVFOTVcdUZGMUFcdTY3RDBcdTRFOUJcdTU5MzFcdThEMjVcdThERUZcdTVGODRcdUZGMDhcdTYzRTFcdTYyNEJcdTg4QUJcdTYyRDJcdTU0MEVcdThGREVcdTYzQTVcdTg4QUJcdTYzOTBcdTY1QURcdUZGMDlcdTRFMERcdTRGRERcdThCQzFcdTg5RTZcdTUzRDEgY2xvc2VcdUZGMENcclxuICAgICAgLy8gXHU3QjQ5XHU1QjgzXHU1QzMxXHU3QjQ5XHU2MjEwXHU0RTg2XHU2MzAyXHU2QjdCXHUyMDE0XHUyMDE0c3RvcCBcdTY1RjZcdTRFM0JcdTUyQThcdTY1MzZcdTVDM0VcdUZGMENcdThCQTlcdTRFM0JcdTVGQUFcdTczQUZcdTgwRkRcdTkwMDBcdTUxRkFcclxuICAgICAgdm9pZCBzdG9wU2lnbmFsLnRoZW4oKCkgPT4ge1xyXG4gICAgICAgIHRyeSB7XHJcbiAgICAgICAgICBzb2NrLmNsb3NlKClcclxuICAgICAgICB9IGNhdGNoIHtcclxuICAgICAgICAgIC8vIFx1NURGMlx1NjVBRFx1NUYwMFxyXG4gICAgICAgIH1cclxuICAgICAgICBmaW5pc2goKVxyXG4gICAgICB9KVxyXG4gICAgfSlcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NEUzQlx1NUZBQVx1NzNBRlx1RkYxQVx1OEJGQlx1NTczMFx1NTc0MCBcdTIxOTIgXHU4RkRFIFx1MjE5MiBcdTdCNDlcdTVCODNcdTY1QUQgXHUyMTkyIFx1OTAwMFx1OTA3RiBcdTIxOTIgXHU1MThEXHU2NzY1XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICovXHJcbiAgYXN5bmMgZnVuY3Rpb24gbG9vcChtYWtlOiBTb2NrZXRGYWN0b3J5KTogUHJvbWlzZTx2b2lkPiB7XHJcbiAgICB3aGlsZSAoIXN0b3BwZWQpIHtcclxuICAgICAgY29uc3QgdGFyZ2V0ID0gb3B0aW9ucy5lbmRwb2ludCgpXHJcbiAgICAgIGlmICghdGFyZ2V0LndzVXJsKSB7XHJcbiAgICAgICAgaWYgKCF3YXJuZWROb1VybCkge1xyXG4gICAgICAgICAgd2FybmVkTm9VcmwgPSB0cnVlXHJcbiAgICAgICAgICBsb2c/Lndhcm4oJ1Nub3dMdW1hIFx1OTE0RFx1N0Y2RVx1OTFDQ1x1NkNBMVx1OEJGQlx1NTIzMCBPbmVCb3QgV1MgXHU1NzMwXHU1NzQwXHVGRjFBXHU2NjgyXHU2NUY2XHU2NTM2XHU0RTBEXHU1MjMwXHU1QjlFXHU2NUY2XHU0RThCXHU0RUY2XHVGRjBDXHU5MTREXHU3RjZFXHU2NTM5XHU1OTdEXHU1NDBFXHU0RjFBXHU4MUVBXHU1MkE4XHU2M0E1XHU0RTBBJylcclxuICAgICAgICB9XHJcbiAgICAgICAgYXdhaXQgd2FpdE9yU3RvcChwcm9iZU1zKVxyXG4gICAgICAgIGNvbnRpbnVlXHJcbiAgICAgIH1cclxuICAgICAgd2FybmVkTm9VcmwgPSBmYWxzZVxyXG4gICAgICBhdHRlbXB0cyArPSAxXHJcbiAgICAgIGF3YWl0IGNvbm5lY3RPbmNlKG1ha2UsIHRhcmdldClcclxuICAgICAgaWYgKHN0b3BwZWQpIGJyZWFrXHJcbiAgICAgIGNvbnN0IGJhY2tvZmYgPSBNYXRoLm1pbihyZXRyeU1heE1zLCByZXRyeUJhc2VNcyAqIDIgKiogTWF0aC5taW4oY29uc2VjdXRpdmVGYWlscywgMzApKVxyXG4gICAgICBhd2FpdCB3YWl0T3JTdG9wKGJhY2tvZmYpXHJcbiAgICB9XHJcbiAgfVxyXG5cclxuICByZXR1cm4ge1xyXG4gICAgc3RhcnQoKTogdm9pZCB7XHJcbiAgICAgIGlmIChzdGFydGVkKSByZXR1cm5cclxuICAgICAgc3RhcnRlZCA9IHRydWVcclxuICAgICAgaWYgKGZhY3RvcnkgPT09IG51bGwpIHtcclxuICAgICAgICBsb2c/LmVycm9yKCdcdTVGNTNcdTUyNEQgTm9kZSBcdTZDQTFcdTY3MDkgV2ViU29ja2V0IFx1NTE2OFx1NUM0MFx1NUJGOVx1OEM2MVx1RkYwQ09uZUJvdCBcdTRFOEJcdTRFRjZcdTYzQTVcdTUxNjVcdTRFMERcdTUzRUZcdTc1MjhcdUZGMDhcdTk3MDBcdTg5ODEgTm9kZSBcdTIyNjUgMjJcdUZGMDknKVxyXG4gICAgICAgIHJldHVyblxyXG4gICAgICB9XHJcbiAgICAgIGxvb3BEb25lID0gbG9vcChmYWN0b3J5KVxyXG4gICAgfSxcclxuXHJcbiAgICBhc3luYyBzdG9wKCk6IFByb21pc2U8dm9pZD4ge1xyXG4gICAgICBzdG9wcGVkID0gdHJ1ZVxyXG4gICAgICByZWxlYXNlKClcclxuICAgICAgdHJ5IHtcclxuICAgICAgICBjdXJyZW50Py5jbG9zZSgpXHJcbiAgICAgIH0gY2F0Y2gge1xyXG4gICAgICAgIC8vIFx1NURGMlx1NjVBRFx1NUYwMFxyXG4gICAgICB9XHJcbiAgICAgIGF3YWl0IGxvb3BEb25lXHJcbiAgICB9LFxyXG5cclxuICAgIHN0YXRlKCk6IHsgY29ubmVjdGVkOiBib29sZWFuOyBhdHRlbXB0czogbnVtYmVyIH0ge1xyXG4gICAgICByZXR1cm4geyBjb25uZWN0ZWQsIGF0dGVtcHRzIH1cclxuICAgIH0sXHJcbiAgfVxyXG59XHJcbiIsICJpbXBvcnQgeyByZWFkRmlsZVN5bmMgfSBmcm9tICdub2RlOmZzJ1xuaW1wb3J0IHsgZXhpc3RzU3luYywgd3JpdGVKc29uIH0gZnJvbSAnLi4vY29yZS9zdG9yZS5qcydcbmltcG9ydCB0eXBlIHsgRmVlZFJlY29yZCB9IGZyb20gJy4uL3FxLW1zZy1zdG9yZS9pbmRleC5qcydcbmltcG9ydCB7IGNyZWF0ZVN0b3JlLCB0eXBlIFN0b3JlZEVudGl0aWVzIH0gZnJvbSAnLi9zdG9yZS5qcydcbmltcG9ydCB0eXBlIHsgV2FrZUNhdXNlIH0gZnJvbSAnLi90eXBlcy5qcydcblxuZXhwb3J0IGludGVyZmFjZSBQZW5kaW5nV2FrZSB7XG4gIHdha2U6IFdha2VDYXVzZVxuICBzdGFydGVkOiBib29sZWFuXG59XG5cbmV4cG9ydCBmdW5jdGlvbiBvcGVuQWdlbnRTdGF0ZShmaWxlOiBzdHJpbmcgfCB1bmRlZmluZWQsIG5vdzogKCkgPT4gbnVtYmVyKSB7XG4gIHR5cGUgU2F2ZWQgPSBTdG9yZWRFbnRpdGllcyAmIHsgcGVuZGluZzogUGVuZGluZ1dha2VbXTsgc2Vlbjogc3RyaW5nW10gfVxuICBjb25zdCBzYXZlZDogU2F2ZWQgfCB1bmRlZmluZWQgPSBmaWxlICYmIGV4aXN0c1N5bmMoZmlsZSlcbiAgICA/IEpTT04ucGFyc2UocmVhZEZpbGVTeW5jKGZpbGUsICd1dGY4JykpIDogdW5kZWZpbmVkXG4gIGNvbnN0IHN0b3JlID0gY3JlYXRlU3RvcmUobm93LCBzYXZlZClcbiAgY29uc3QgcGVuZGluZyA9IHNhdmVkPy5wZW5kaW5nID8/IFtdXG4gIGNvbnN0IHNlZW4gPSBuZXcgU2V0KHNhdmVkPy5zZWVuKVxuICBmdW5jdGlvbiBzYXZlKCk6IHZvaWQge1xuICAgIGlmIChmaWxlKSB3cml0ZUpzb24oZmlsZSwge1xuICAgICAgam9iczogc3RvcmUuam9icygpLCBzdWJzY3JpcHRpb25zOiBzdG9yZS5zdWJzY3JpcHRpb25zKCksIHNjaGVkdWxlcnM6IHN0b3JlLnNjaGVkdWxlcnMoKSxcbiAgICAgIHBlbmRpbmcsIHNlZW46IFsuLi5zZWVuXSxcbiAgICB9KVxuICB9XG5cbiAgZnVuY3Rpb24gYWNjZXB0KHJlYzogRmVlZFJlY29yZCk6IGJvb2xlYW4ge1xuICAgIGNvbnN0IGtleSA9IEpTT04uc3RyaW5naWZ5KFtyZWMuY2hhdElkLCByZWMubWlkID8/IFtyZWMuc2VxLCByZWMudWlkLCByZWMuYXQsIHJlYy50ZXh0XV0pXG4gICAgaWYgKHNlZW4uaGFzKGtleSkpIHJldHVybiBmYWxzZVxuICAgIHNlZW4uYWRkKGtleSlcbiAgICByZXR1cm4gdHJ1ZVxuICB9XG5cbiAgcmV0dXJuIHsgc3RvcmUsIHBlbmRpbmcsIHNhdmUsIGFjY2VwdCwgcmVzdG9yZWQ6IEJvb2xlYW4oc2F2ZWQpIH1cbn1cbiIsICIvLyBMdW1hIFx1MDBCNyBhZ2VudC1sb29wIFx1NzY4NFx1NUI5RVx1NEY1M1x1NEVEM1x1NUU5M1x1RkYxQUpvYiAvIFN1YnNjcmlwdGlvbiAvIFNjaGVkdWxlciBcdTc2ODRcdTU4OUVcdTUyMjBcdTY1MzlcdTY3RTVcdTMwMDJcbi8vXG4vLyBcdTUzRUFcdTUwNUFcdTUxODVcdTVCNThcdTYwMDFcdTMwMDJtb2NrLXFxIFx1NEUxNlx1NzU0Q1x1OTFDQ1x1NzY4NFx1NEUwMFx1NTIwN1x1RkYwOFx1NTQyQlx1NkQ4OFx1NjA2Rlx1RkYwOVx1OTBGRFx1NjYyRlx1NTE4NVx1NUI1OFx1NjAwMVx1RkYwQ1x1OTFDRFx1NTQyRlx1NTM3M1x1NkUwNVx1N0E3QVx1RkYwQ1xuLy8gXHU4RkQ5XHU2ODM3XHU4QzAzXHU4QkQ1XHU5NzYyXHU2NzdGXHU3Njg0XHU4ODRDXHU0RTNBXHU1M0VGXHU5ODg0XHU2RDRCXHVGRjFCXHU2M0E1XHU3NzFGXHU1QjlFXHU3RjUxXHU1MTczXHU2NUY2XHU1MThEXHU2MzA5XHU1NDBDXHU0RTAwXHU2M0E1XHU1M0UzXHU2MzYyXHU2MzAxXHU0RTQ1XHU1MzE2XHU1QjlFXHU3M0IwXHUzMDAyXG5cbmltcG9ydCB0eXBlIHsgSm9iLCBKb2JTdGF0ZSwgU2NoZWR1bGVyLCBTdWJzY3JpcHRpb24sIFRvb2xFeGVjdXRpb25SZXN1bHQgfSBmcm9tICcuL3R5cGVzLmpzJ1xuXG4vKiogXHU2NUIwXHU1RUZBIEpvYiBcdTc2ODRcdTUxNjVcdTUzQzJcdTMwMDIgKi9cbmV4cG9ydCBpbnRlcmZhY2UgQ3JlYXRlSm9iSW5wdXQge1xuICAvKiogXHU1NDBEXHU1QjU3XHVGRjFCXHU0RTBEXHU0RjIwXHU2NUY2XHU3NTI4XHUzMDBDXHU2NzJBXHU1NDdEXHU1NDBEXHU0RUZCXHU1MkExXHUzMDBEXHUzMDAyICovXG4gIG5hbWU/OiBzdHJpbmdcbiAgLyoqIFx1NUI4Q1x1NjU3NFx1OTcwMFx1NkM0Mlx1NjNDRlx1OEZGMFx1MzAwMiAqL1xuICBkZXNjcmlwdGlvbj86IHN0cmluZ1xuICAvKiogXHU1RjUzXHU1MjREXHU4RkRCXHU1QzU1XHU2NDU4XHU4OTgxXHUzMDAyICovXG4gIGFic3RyYWN0Pzogc3RyaW5nXG4gIC8qKiBcdTUyMURcdTU5Q0JcdTcyQjZcdTYwMDFcdUZGMUJcdTlFRDhcdThCQTQgbmVlZHNfaW5mb1x1MzAwMiAqL1xuICBzdGF0ZT86IEpvYlN0YXRlXG59XG5cbi8qKiBcdTY2RjRcdTY1QjAgSm9iIFx1NzY4NFx1NTE2NVx1NTNDMlx1RkYxQVx1NTNFQVx1NjUzOVx1NEYyMFx1OEZEQlx1Njc2NVx1NzY4NFx1NUI1N1x1NkJCNVx1MzAwMiAqL1xuZXhwb3J0IGludGVyZmFjZSBVcGRhdGVKb2JJbnB1dCB7XG4gIG5hbWU/OiBzdHJpbmdcbiAgZGVzY3JpcHRpb24/OiBzdHJpbmdcbiAgYWJzdHJhY3Q/OiBzdHJpbmdcbiAgc3RhdGU/OiBKb2JTdGF0ZVxufVxuXG4vKiogXHU0RUZCXHU1MkExXHU3RUQzXHU2NzVGXHU2NUY2XHU4OEFCXHU3RUE3XHU4MDU0XHU1MTczXHU5NUVEXHU3Njg0XHU1QjUwXHU1QjlFXHU0RjUzIGlkXHUzMDAyICovXG5leHBvcnQgaW50ZXJmYWNlIENsb3NlZEVudGl0aWVzIHtcbiAgLyoqIFx1ODhBQlx1NTE3M1x1OTVFRFx1NzY4NFx1OEJBMlx1OTYwNSBpZFx1MzAwMiAqL1xuICBzdWJzY3JpcHRpb25zOiBzdHJpbmdbXVxuICAvKiogXHU4OEFCXHU1MTczXHU5NUVEXHU3Njg0XHU1QjlBXHU2NUY2IGlkXHUzMDAyICovXG4gIHNjaGVkdWxlcnM6IHN0cmluZ1tdXG59XG5cbi8qKiBcdTY2RjRcdTY1QjBcdTRFRkJcdTUyQTFcdTc2ODRcdTdFRDNcdTY3OUNcdUZGMUFcdTRFRkJcdTUyQTFcdTY3MkNcdThFQUIgKyBcdTY3MkNcdTZCMjFcdTdFQTdcdTgwNTRcdTUxNzNcdTk1RURcdTc2ODRcdTVCNTBcdTVCOUVcdTRGNTNcdTMwMDIgKi9cbmV4cG9ydCBpbnRlcmZhY2UgVXBkYXRlSm9iUmVzdWx0IHtcbiAgLyoqIFx1NjZGNFx1NjVCMFx1NTQwRVx1NzY4NFx1NEVGQlx1NTJBMVx1MzAwMiAqL1xuICBqb2I6IEpvYlxuICAvKiogXHU2NzJDXHU2QjIxXHU4OEFCXHU3RUE3XHU4MDU0XHU1MTczXHU5NUVEXHU3Njg0XHU1QjUwXHU1QjlFXHU0RjUzXHVGRjA4XHU0RUM1XHUzMDBDXHU2RDNCXHU4REMzIFx1MjE5MiBcdTdFQzhcdTYwMDFcdTMwMERcdTkwQTNcdTRFMDBcdTZCMjFcdTk3NUVcdTdBN0FcdUZGMDlcdTMwMDIgKi9cbiAgY2xvc2VkOiBDbG9zZWRFbnRpdGllc1xufVxuXG4vKipcbiAqIFx1NEVGQlx1NTJBMVx1NzJCNlx1NjAwMVx1NjYyRlx1NTQyNlx1NURGMlx1N0VEM1x1Njc1Rlx1RkYwOGRvbmUgLyBzdG9wcGVkXHVGRjA5XHUzMDAyXG4gKiBAcGFyYW0gc3RhdGUgXHU0RUZCXHU1MkExXHU3MkI2XHU2MDAxXHUzMDAyXG4gKiBAcmV0dXJucyBcdTVERjJcdTdFRDNcdTY3NUZcdThGRDRcdTU2REUgdHJ1ZVx1MzAwMlxuICovXG5leHBvcnQgZnVuY3Rpb24gaXNKb2JUZXJtaW5hbChzdGF0ZTogSm9iU3RhdGUpOiBib29sZWFuIHtcbiAgcmV0dXJuIHN0YXRlID09PSAnZG9uZScgfHwgc3RhdGUgPT09ICdzdG9wcGVkJ1xufVxuXG4vKiogXHU2NUIwXHU1RUZBIFN1YnNjcmlwdGlvbiBcdTc2ODRcdTUxNjVcdTUzQzJcdTMwMDIgKi9cbmV4cG9ydCBpbnRlcmZhY2UgQ3JlYXRlU3Vic2NyaXB0aW9uSW5wdXQge1xuICB0aXRsZTogc3RyaW5nXG4gIGpvYklkOiBzdHJpbmcgfCBudWxsXG4gIHNjb3BlOiBTdWJzY3JpcHRpb25bJ3Njb3BlJ11cbiAgdHJpZ2dlcjogU3Vic2NyaXB0aW9uWyd0cmlnZ2VyJ11cbiAgb25jZTogYm9vbGVhblxuICB0cmlnZ2VyQWN0aW9uOiBzdHJpbmdcbn1cblxuLyoqIFx1NjVCMFx1NUVGQSBTY2hlZHVsZXIgXHU3Njg0XHU1MTY1XHU1M0MyXHVGRjA4bmV4dFJ1bkF0IFx1NzUzMVx1OEMwM1x1NzUyOFx1NjVCOVx1N0I5N1x1NTk3RFx1RkYwOVx1MzAwMiAqL1xuZXhwb3J0IGludGVyZmFjZSBDcmVhdGVTY2hlZHVsZXJJbnB1dCB7XG4gIHRpdGxlOiBzdHJpbmdcbiAgam9iSWQ6IHN0cmluZyB8IG51bGxcbiAgdHJpZ2dlcjogU2NoZWR1bGVyWyd0cmlnZ2VyJ11cbiAgdHJpZ2dlckFjdGlvbjogc3RyaW5nXG4gIG5leHRSdW5BdDogbnVtYmVyIHwgbnVsbFxufVxuXG4vKiogXHU2NkY0XHU2NUIwIFNjaGVkdWxlciBcdTc2ODRcdTUxNjVcdTUzQzJcdUZGMUFcdTUzRUFcdTY1MzlcdTRGMjBcdThGREJcdTY3NjVcdTc2ODRcdTVCNTdcdTZCQjVcdTMwMDIgKi9cbmV4cG9ydCBpbnRlcmZhY2UgVXBkYXRlU2NoZWR1bGVySW5wdXQge1xuICBzdGF0dXM/OiBTY2hlZHVsZXJbJ3N0YXR1cyddXG4gIG5leHRSdW5BdD86IG51bWJlciB8IG51bGxcbiAgbGFzdFJ1bkF0PzogbnVtYmVyIHwgbnVsbFxuICBydW5Db3VudD86IG51bWJlclxufVxuXG4vKiogXHU1QjlFXHU0RjUzXHU0RUQzXHU1RTkzXHVGRjFBYWdlbnQtbG9vcCBcdTUxODVcdTU1MkZcdTRFMDBcdTgwRkRcdTY1MzkgSm9iIC8gU3Vic2NyaXB0aW9uIC8gU2NoZWR1bGVyIFx1NzY4NFx1NTczMFx1NjVCOVx1MzAwMiAqL1xuZXhwb3J0IGludGVyZmFjZSBFbnRpdHlTdG9yZSB7XG4gIC8qKiBcdTUxNjhcdTkwRThcdTRFRkJcdTUyQTFcdUZGMDhcdTYzMDlcdTUyMUJcdTVFRkFcdTk4N0FcdTVFOEZcdUZGMDlcdTMwMDIgKi9cbiAgam9icygpOiBKb2JbXVxuICAvKiogXHU2MzA5IGlkIFx1NTNENlx1NEVGQlx1NTJBMVx1RkYxQlx1NEUwRFx1NUI1OFx1NTcyOFx1OEZENFx1NTZERSBudWxsXHUzMDAyICovXG4gIGpvYihpZDogc3RyaW5nKTogSm9iIHwgbnVsbFxuICAvKiogXHU2NUIwXHU1RUZBXHU0RUZCXHU1MkExXHUzMDAyICovXG4gIGNyZWF0ZUpvYihpbnB1dDogQ3JlYXRlSm9iSW5wdXQpOiBKb2JcbiAgLyoqIFx1NjZGNFx1NjVCMFx1NEVGQlx1NTJBMVx1RkYxQlx1NEUwRFx1NUI1OFx1NTcyOFx1OEZENFx1NTZERSBudWxsXHUzMDAyXHU0RUZCXHU1MkExXHU4RjZDXHU1MTY1IGRvbmUvc3RvcHBlZCBcdTY1RjZcdTRGMUFcdTdFQTdcdTgwNTRcdTUxNzNcdTk1RURcdTUxNzZcdThCQTJcdTk2MDVcdTRFMEVcdTVCOUFcdTY1RjZcdTMwMDIgKi9cbiAgdXBkYXRlSm9iKGlkOiBzdHJpbmcsIHBhdGNoOiBVcGRhdGVKb2JJbnB1dCk6IFVwZGF0ZUpvYlJlc3VsdCB8IG51bGxcbiAgLyoqIFx1NTE3M1x1ODA1NFx1NEVGQlx1NTJBMVx1NjYyRlx1NTQyNlx1NURGMlx1N0VEM1x1Njc1Rlx1RkYwOGRvbmUgLyBzdG9wcGVkIFx1NjIxNlx1NEVGQlx1NTJBMVx1NEUwRFx1NUI1OFx1NTcyOFx1RkYwOVx1RkYxQmpvYklkIFx1NEUzQSBudWxsIFx1NjVGNlx1OEZENFx1NTZERSBmYWxzZVx1MzAwMiAqL1xuICBqb2JFbmRlZChqb2JJZDogc3RyaW5nIHwgbnVsbCk6IGJvb2xlYW5cbiAgLyoqIFx1NUY4MFx1NEVGQlx1NTJBMVx1NzY4NFx1OEQyNlx1NjcyQ1x1OTFDQ1x1OEZGRFx1NTJBMFx1NEUwMFx1Njc2MVx1NURFNVx1NTE3N1x1NjI2N1x1ODg0Q1x1OEJCMFx1NUY1NVx1RkYxQlx1NEVGQlx1NTJBMVx1NEUwRFx1NUI1OFx1NTcyOFx1NjVGNlx1OTc1OVx1OUVEOFx1NUZGRFx1NzU2NVx1MzAwMiAqL1xuICBhZGRUb29sUmVzdWx0KGpvYklkOiBzdHJpbmcsIHJlc3VsdDogVG9vbEV4ZWN1dGlvblJlc3VsdCk6IHZvaWRcbiAgLyoqIFx1NTE2OFx1OTBFOFx1OEJBMlx1OTYwNVx1RkYwOFx1NjMwOVx1NTIxQlx1NUVGQVx1OTg3QVx1NUU4Rlx1RkYwOVx1MzAwMiAqL1xuICBzdWJzY3JpcHRpb25zKCk6IFN1YnNjcmlwdGlvbltdXG4gIC8qKiBcdTYzMDkgaWQgXHU1M0Q2XHU4QkEyXHU5NjA1XHVGRjFCXHU0RTBEXHU1QjU4XHU1NzI4XHU4RkQ0XHU1NkRFIG51bGxcdTMwMDIgKi9cbiAgc3Vic2NyaXB0aW9uKGlkOiBzdHJpbmcpOiBTdWJzY3JpcHRpb24gfCBudWxsXG4gIC8qKiBcdTY1QjBcdTVFRkFcdThCQTJcdTk2MDVcdTMwMDIgKi9cbiAgY3JlYXRlU3Vic2NyaXB0aW9uKGlucHV0OiBDcmVhdGVTdWJzY3JpcHRpb25JbnB1dCk6IFN1YnNjcmlwdGlvblxuICAvKiogXHU2NkY0XHU2NUIwXHU4QkEyXHU5NjA1XHVGRjFCXHU0RTBEXHU1QjU4XHU1NzI4XHU4RkQ0XHU1NkRFIG51bGxcdTMwMDIgKi9cbiAgdXBkYXRlU3Vic2NyaXB0aW9uKGlkOiBzdHJpbmcsIHBhdGNoOiBQYXJ0aWFsPFBpY2s8U3Vic2NyaXB0aW9uLCAnc3RhdHVzJyB8ICd0cmlnZ2VyZWRDb3VudCcgfCAnbGFzdFRyaWdnZXJlZEF0Jz4+KTogU3Vic2NyaXB0aW9uIHwgbnVsbFxuICAvKiogXHU1MTY4XHU5MEU4XHU1QjlBXHU2NUY2XHVGRjA4XHU2MzA5XHU1MjFCXHU1RUZBXHU5ODdBXHU1RThGXHVGRjA5XHUzMDAyICovXG4gIHNjaGVkdWxlcnMoKTogU2NoZWR1bGVyW11cbiAgLyoqIFx1NjMwOSBpZCBcdTUzRDZcdTVCOUFcdTY1RjZcdUZGMUJcdTRFMERcdTVCNThcdTU3MjhcdThGRDRcdTU2REUgbnVsbFx1MzAwMiAqL1xuICBzY2hlZHVsZXIoaWQ6IHN0cmluZyk6IFNjaGVkdWxlciB8IG51bGxcbiAgLyoqIFx1NjVCMFx1NUVGQVx1NUI5QVx1NjVGNlx1MzAwMiAqL1xuICBjcmVhdGVTY2hlZHVsZXIoaW5wdXQ6IENyZWF0ZVNjaGVkdWxlcklucHV0KTogU2NoZWR1bGVyXG4gIC8qKiBcdTY2RjRcdTY1QjBcdTVCOUFcdTY1RjZcdUZGMUJcdTRFMERcdTVCNThcdTU3MjhcdThGRDRcdTU2REUgbnVsbFx1MzAwMiAqL1xuICB1cGRhdGVTY2hlZHVsZXIoaWQ6IHN0cmluZywgcGF0Y2g6IFVwZGF0ZVNjaGVkdWxlcklucHV0KTogU2NoZWR1bGVyIHwgbnVsbFxuICAvKiogXHU2RTA1XHU3QTdBXHU1MTY4XHU5MEU4XHU1QjlFXHU0RjUzXHVGRjA4XHU5NzYyXHU2NzdGXHUzMDBDXHU5MUNEXHU3RjZFXHU2QTIxXHU2MkRGXHUzMDBEXHU3NTI4XHVGRjA5XHUzMDAyICovXG4gIHJlc2V0KCk6IHZvaWRcbn1cblxuLyoqXG4gKiBcdTVFRkFcdTRFMDBcdTRFMkFcdTUxODVcdTVCNThcdTYwMDFcdTVCOUVcdTRGNTNcdTRFRDNcdTVFOTNcdTMwMDJcbiAqIEBwYXJhbSBub3cgXHU2NUY2XHU5NDlGXHVGRjA4XHU2RDRCXHU4QkQ1XHU1M0VGXHU2Q0U4XHU1MTY1XHU1MDQ3XHU2NUY2XHU5NDlGXHVGRjA5XHUzMDAyXG4gKiBAcmV0dXJucyBcdTRFRDNcdTVFOTNcdTVCOUVcdTRGOEJcdTMwMDJcbiAqL1xuZXhwb3J0IGludGVyZmFjZSBTdG9yZWRFbnRpdGllcyB7XG4gIGpvYnM6IEpvYltdXG4gIHN1YnNjcmlwdGlvbnM6IFN1YnNjcmlwdGlvbltdXG4gIHNjaGVkdWxlcnM6IFNjaGVkdWxlcltdXG59XG5cbmV4cG9ydCBmdW5jdGlvbiBjcmVhdGVTdG9yZShub3c6ICgpID0+IG51bWJlciwgaW5pdGlhbD86IFN0b3JlZEVudGl0aWVzKTogRW50aXR5U3RvcmUge1xuICAvKiogXHU1MTY4XHU5MEU4XHU0RUZCXHU1MkExXHVGRjBDXHU0RkREXHU2MzAxXHU1MjFCXHU1RUZBXHU5ODdBXHU1RThGXHUzMDAyICovXG4gIGxldCBqb2JMaXN0OiBKb2JbXSA9IGluaXRpYWw/LmpvYnMgPz8gW11cbiAgLyoqIFx1NTE2OFx1OTBFOFx1OEJBMlx1OTYwNVx1RkYwQ1x1NEZERFx1NjMwMVx1NTIxQlx1NUVGQVx1OTg3QVx1NUU4Rlx1MzAwMiAqL1xuICBsZXQgc3Vic2NyaXB0aW9uTGlzdDogU3Vic2NyaXB0aW9uW10gPSBpbml0aWFsPy5zdWJzY3JpcHRpb25zID8/IFtdXG4gIC8qKiBcdTUxNjhcdTkwRThcdTVCOUFcdTY1RjZcdUZGMENcdTRGRERcdTYzMDFcdTUyMUJcdTVFRkFcdTk4N0FcdTVFOEZcdTMwMDIgKi9cbiAgbGV0IHNjaGVkdWxlckxpc3Q6IFNjaGVkdWxlcltdID0gaW5pdGlhbD8uc2NoZWR1bGVycyA/PyBbXVxuICAvKiogam9iIFx1NzY4NFx1ODFFQVx1NTg5RVx1NUU4Rlx1NTNGN1x1MzAwMiAqL1xuICBsZXQgam9iU2VxID0gam9iTGlzdC5yZWR1Y2UoKG1heCwgaXRlbSkgPT4gTWF0aC5tYXgobWF4LCBOdW1iZXIoaXRlbS5pZC5zcGxpdCgnLScpWzFdKSksIDApXG4gIC8qKiBzdWJzY3JpcHRpb24gXHU3Njg0XHU4MUVBXHU1ODlFXHU1RThGXHU1M0Y3XHUzMDAyICovXG4gIGxldCBzdWJzY3JpcHRpb25TZXEgPSBzdWJzY3JpcHRpb25MaXN0LnJlZHVjZSgobWF4LCBpdGVtKSA9PiBNYXRoLm1heChtYXgsIE51bWJlcihpdGVtLmlkLnNwbGl0KCctJylbMV0pKSwgMClcbiAgLyoqIHNjaGVkdWxlciBcdTc2ODRcdTgxRUFcdTU4OUVcdTVFOEZcdTUzRjdcdTMwMDIgKi9cbiAgbGV0IHNjaGVkdWxlclNlcSA9IHNjaGVkdWxlckxpc3QucmVkdWNlKChtYXgsIGl0ZW0pID0+IE1hdGgubWF4KG1heCwgTnVtYmVyKGl0ZW0uaWQuc3BsaXQoJy0nKVsxXSkpLCAwKVxuXG4gIHJldHVybiB7XG4gICAgam9icygpIHtcbiAgICAgIHJldHVybiBqb2JMaXN0XG4gICAgfSxcblxuICAgIGpvYihpZCkge1xuICAgICAgcmV0dXJuIGpvYkxpc3QuZmluZCgoam9iKSA9PiBqb2IuaWQgPT09IGlkKSA/PyBudWxsXG4gICAgfSxcblxuICAgIGNyZWF0ZUpvYihpbnB1dCkge1xuICAgICAgY29uc3QgYXQgPSBub3coKVxuICAgICAgY29uc3Qgam9iOiBKb2IgPSB7XG4gICAgICAgIGlkOiBgam9iLSR7Kytqb2JTZXF9YCxcbiAgICAgICAgbmFtZTogaW5wdXQubmFtZT8udHJpbSgpIHx8ICdcdTY3MkFcdTU0N0RcdTU0MERcdTRFRkJcdTUyQTEnLFxuICAgICAgICBkZXNjcmlwdGlvbjogaW5wdXQuZGVzY3JpcHRpb24gPz8gJycsXG4gICAgICAgIGFic3RyYWN0OiBpbnB1dC5hYnN0cmFjdCA/PyAnJyxcbiAgICAgICAgc3RhdGU6IGlucHV0LnN0YXRlID8/ICduZWVkc19pbmZvJyxcbiAgICAgICAgdG9vbEV4ZWN1dGlvblJlc3VsdHM6IFtdLFxuICAgICAgICBjcmVhdGVkQXQ6IGF0LFxuICAgICAgICB1cGRhdGVkQXQ6IGF0LFxuICAgICAgfVxuICAgICAgam9iTGlzdC5wdXNoKGpvYilcbiAgICAgIHJldHVybiBqb2JcbiAgICB9LFxuXG4gICAgdXBkYXRlSm9iKGlkLCBwYXRjaCkge1xuICAgICAgY29uc3Qgam9iID0gam9iTGlzdC5maW5kKChpdGVtKSA9PiBpdGVtLmlkID09PSBpZClcbiAgICAgIGlmICgham9iKSByZXR1cm4gbnVsbFxuICAgICAgLy8gXHU4QkIwXHU1RjU1XHU4RkMxXHU3OUZCXHU1MjREXHU3Njg0XHU3MkI2XHU2MDAxXHVGRjFBXHU1M0VBXHU2NzA5XHUzMDBDXHU2RDNCXHU4REMzIFx1MjE5MiBcdTdFQzhcdTYwMDFcdTMwMERcdTkwQTNcdTRFMDBcdTZCMjFcdTYyNERcdTdFQTdcdTgwNTRcdUZGMENcdTkxQ0RcdTU5MERcdTdGNkVcdTdFQzhcdTYwMDFcdTRFMERcdTRGMUFcdTkxQ0RcdTU5MERcdTUxNzNcdTVCNTBcdTVCOUVcdTRGNTNcbiAgICAgIGNvbnN0IHdhc1Rlcm1pbmFsID0gaXNKb2JUZXJtaW5hbChqb2Iuc3RhdGUpXG4gICAgICBpZiAocGF0Y2gubmFtZSAhPT0gdW5kZWZpbmVkKSBqb2IubmFtZSA9IHBhdGNoLm5hbWUudHJpbSgpIHx8IGpvYi5uYW1lXG4gICAgICBpZiAocGF0Y2guZGVzY3JpcHRpb24gIT09IHVuZGVmaW5lZCkgam9iLmRlc2NyaXB0aW9uID0gcGF0Y2guZGVzY3JpcHRpb25cbiAgICAgIGlmIChwYXRjaC5hYnN0cmFjdCAhPT0gdW5kZWZpbmVkKSBqb2IuYWJzdHJhY3QgPSBwYXRjaC5hYnN0cmFjdFxuICAgICAgaWYgKHBhdGNoLnN0YXRlICE9PSB1bmRlZmluZWQpIGpvYi5zdGF0ZSA9IHBhdGNoLnN0YXRlXG4gICAgICBqb2IudXBkYXRlZEF0ID0gbm93KClcblxuICAgICAgY29uc3QgY2xvc2VkOiBDbG9zZWRFbnRpdGllcyA9IHsgc3Vic2NyaXB0aW9uczogW10sIHNjaGVkdWxlcnM6IFtdIH1cbiAgICAgIGlmICghd2FzVGVybWluYWwgJiYgaXNKb2JUZXJtaW5hbChqb2Iuc3RhdGUpKSB7XG4gICAgICAgIC8vIFx1NEVGQlx1NTJBMVx1N0VEM1x1Njc1Rlx1RkYxQVx1OEJFNVx1NEVGQlx1NTJBMVx1NTQwRFx1NEUwQlx1NzY4NFx1NkQzQlx1OERDM1x1OEJBMlx1OTYwNVx1NEUwRVx1NUI5QVx1NjVGNlx1NEUwMFx1NUU3Nlx1NTE3M1x1OTVFRFx1RkYwOFx1NUI5QVx1NjVGNlx1OEZEOFx1ODk4MVx1NkUwNVx1NjM4OSBuZXh0UnVuQXRcdUZGMENcdTkwN0ZcdTUxNERcdTdFRTdcdTdFRURcdTRFMEFcdTVGMjZcdUZGMDlcbiAgICAgICAgZm9yIChjb25zdCBzdWJzY3JpcHRpb24gb2Ygc3Vic2NyaXB0aW9uTGlzdCkge1xuICAgICAgICAgIGlmIChzdWJzY3JpcHRpb24uam9iSWQgIT09IGlkIHx8IHN1YnNjcmlwdGlvbi5zdGF0dXMgIT09ICdhY3RpdmUnKSBjb250aW51ZVxuICAgICAgICAgIHN1YnNjcmlwdGlvbi5zdGF0dXMgPSAnZW5kZWQnXG4gICAgICAgICAgY2xvc2VkLnN1YnNjcmlwdGlvbnMucHVzaChzdWJzY3JpcHRpb24uaWQpXG4gICAgICAgIH1cbiAgICAgICAgZm9yIChjb25zdCBzY2hlZHVsZXIgb2Ygc2NoZWR1bGVyTGlzdCkge1xuICAgICAgICAgIGlmIChzY2hlZHVsZXIuam9iSWQgIT09IGlkIHx8IHNjaGVkdWxlci5zdGF0dXMgIT09ICdhY3RpdmUnKSBjb250aW51ZVxuICAgICAgICAgIHNjaGVkdWxlci5zdGF0dXMgPSAnZW5kZWQnXG4gICAgICAgICAgc2NoZWR1bGVyLm5leHRSdW5BdCA9IG51bGxcbiAgICAgICAgICBjbG9zZWQuc2NoZWR1bGVycy5wdXNoKHNjaGVkdWxlci5pZClcbiAgICAgICAgfVxuICAgICAgfVxuICAgICAgcmV0dXJuIHsgam9iLCBjbG9zZWQgfVxuICAgIH0sXG5cbiAgICBqb2JFbmRlZChqb2JJZCkge1xuICAgICAgaWYgKCFqb2JJZCkgcmV0dXJuIGZhbHNlXG4gICAgICBjb25zdCBqb2IgPSBqb2JMaXN0LmZpbmQoKGl0ZW0pID0+IGl0ZW0uaWQgPT09IGpvYklkKVxuICAgICAgLy8gXHU0RUZCXHU1MkExXHU1REYyXHU4OEFCXHU1NkRFXHU2NTM2XHVGRjA4XHU0RTBEXHU1QjU4XHU1NzI4XHVGRjA5XHU0RTVGXHU2MzA5XHU1REYyXHU3RUQzXHU2NzVGXHU1OTA0XHU3NDA2XHVGRjBDXHU5NjMyXHU2QjYyXHU1QjY0XHU1MTNGXHU1QjlFXHU0RjUzXHU0RTAwXHU3NkY0XHU4OUU2XHU1M0QxXG4gICAgICByZXR1cm4gam9iID09PSB1bmRlZmluZWQgfHwgaXNKb2JUZXJtaW5hbChqb2Iuc3RhdGUpXG4gICAgfSxcblxuICAgIGFkZFRvb2xSZXN1bHQoam9iSWQsIHJlc3VsdCkge1xuICAgICAgY29uc3Qgam9iID0gam9iTGlzdC5maW5kKChpdGVtKSA9PiBpdGVtLmlkID09PSBqb2JJZClcbiAgICAgIGlmICgham9iKSByZXR1cm5cbiAgICAgIGpvYi50b29sRXhlY3V0aW9uUmVzdWx0cy5wdXNoKHJlc3VsdClcbiAgICAgIGpvYi51cGRhdGVkQXQgPSBub3coKVxuICAgIH0sXG5cbiAgICBzdWJzY3JpcHRpb25zKCkge1xuICAgICAgcmV0dXJuIHN1YnNjcmlwdGlvbkxpc3RcbiAgICB9LFxuXG4gICAgc3Vic2NyaXB0aW9uKGlkKSB7XG4gICAgICByZXR1cm4gc3Vic2NyaXB0aW9uTGlzdC5maW5kKChpdGVtKSA9PiBpdGVtLmlkID09PSBpZCkgPz8gbnVsbFxuICAgIH0sXG5cbiAgICBjcmVhdGVTdWJzY3JpcHRpb24oaW5wdXQpIHtcbiAgICAgIGNvbnN0IHN1YnNjcmlwdGlvbjogU3Vic2NyaXB0aW9uID0ge1xuICAgICAgICBpZDogYHN1Yi0keysrc3Vic2NyaXB0aW9uU2VxfWAsXG4gICAgICAgIHRpdGxlOiBpbnB1dC50aXRsZSxcbiAgICAgICAgam9iSWQ6IGlucHV0LmpvYklkLFxuICAgICAgICBzY29wZTogaW5wdXQuc2NvcGUsXG4gICAgICAgIHRyaWdnZXI6IGlucHV0LnRyaWdnZXIsXG4gICAgICAgIG9uY2U6IGlucHV0Lm9uY2UsXG4gICAgICAgIHRyaWdnZXJBY3Rpb246IGlucHV0LnRyaWdnZXJBY3Rpb24sXG4gICAgICAgIHN0YXR1czogJ2FjdGl2ZScsXG4gICAgICAgIHRyaWdnZXJlZENvdW50OiAwLFxuICAgICAgICBsYXN0VHJpZ2dlcmVkQXQ6IG51bGwsXG4gICAgICAgIGNyZWF0ZWRBdDogbm93KCksXG4gICAgICB9XG4gICAgICBzdWJzY3JpcHRpb25MaXN0LnB1c2goc3Vic2NyaXB0aW9uKVxuICAgICAgcmV0dXJuIHN1YnNjcmlwdGlvblxuICAgIH0sXG5cbiAgICB1cGRhdGVTdWJzY3JpcHRpb24oaWQsIHBhdGNoKSB7XG4gICAgICBjb25zdCBzdWJzY3JpcHRpb24gPSBzdWJzY3JpcHRpb25MaXN0LmZpbmQoKGl0ZW0pID0+IGl0ZW0uaWQgPT09IGlkKVxuICAgICAgaWYgKCFzdWJzY3JpcHRpb24pIHJldHVybiBudWxsXG4gICAgICBpZiAocGF0Y2guc3RhdHVzICE9PSB1bmRlZmluZWQpIHN1YnNjcmlwdGlvbi5zdGF0dXMgPSBwYXRjaC5zdGF0dXNcbiAgICAgIGlmIChwYXRjaC50cmlnZ2VyZWRDb3VudCAhPT0gdW5kZWZpbmVkKSBzdWJzY3JpcHRpb24udHJpZ2dlcmVkQ291bnQgPSBwYXRjaC50cmlnZ2VyZWRDb3VudFxuICAgICAgaWYgKHBhdGNoLmxhc3RUcmlnZ2VyZWRBdCAhPT0gdW5kZWZpbmVkKSBzdWJzY3JpcHRpb24ubGFzdFRyaWdnZXJlZEF0ID0gcGF0Y2gubGFzdFRyaWdnZXJlZEF0XG4gICAgICByZXR1cm4gc3Vic2NyaXB0aW9uXG4gICAgfSxcblxuICAgIHNjaGVkdWxlcnMoKSB7XG4gICAgICByZXR1cm4gc2NoZWR1bGVyTGlzdFxuICAgIH0sXG5cbiAgICBzY2hlZHVsZXIoaWQpIHtcbiAgICAgIHJldHVybiBzY2hlZHVsZXJMaXN0LmZpbmQoKGl0ZW0pID0+IGl0ZW0uaWQgPT09IGlkKSA/PyBudWxsXG4gICAgfSxcblxuICAgIGNyZWF0ZVNjaGVkdWxlcihpbnB1dCkge1xuICAgICAgY29uc3Qgc2NoZWR1bGVyOiBTY2hlZHVsZXIgPSB7XG4gICAgICAgIGlkOiBgc2NoLSR7KytzY2hlZHVsZXJTZXF9YCxcbiAgICAgICAgdGl0bGU6IGlucHV0LnRpdGxlLFxuICAgICAgICBqb2JJZDogaW5wdXQuam9iSWQsXG4gICAgICAgIHRyaWdnZXI6IGlucHV0LnRyaWdnZXIsXG4gICAgICAgIHRyaWdnZXJBY3Rpb246IGlucHV0LnRyaWdnZXJBY3Rpb24sXG4gICAgICAgIHN0YXR1czogJ2FjdGl2ZScsXG4gICAgICAgIG5leHRSdW5BdDogaW5wdXQubmV4dFJ1bkF0LFxuICAgICAgICBsYXN0UnVuQXQ6IG51bGwsXG4gICAgICAgIHJ1bkNvdW50OiAwLFxuICAgICAgICBjcmVhdGVkQXQ6IG5vdygpLFxuICAgICAgfVxuICAgICAgc2NoZWR1bGVyTGlzdC5wdXNoKHNjaGVkdWxlcilcbiAgICAgIHJldHVybiBzY2hlZHVsZXJcbiAgICB9LFxuXG4gICAgdXBkYXRlU2NoZWR1bGVyKGlkLCBwYXRjaCkge1xuICAgICAgY29uc3Qgc2NoZWR1bGVyID0gc2NoZWR1bGVyTGlzdC5maW5kKChpdGVtKSA9PiBpdGVtLmlkID09PSBpZClcbiAgICAgIGlmICghc2NoZWR1bGVyKSByZXR1cm4gbnVsbFxuICAgICAgaWYgKHBhdGNoLnN0YXR1cyAhPT0gdW5kZWZpbmVkKSBzY2hlZHVsZXIuc3RhdHVzID0gcGF0Y2guc3RhdHVzXG4gICAgICBpZiAocGF0Y2gubmV4dFJ1bkF0ICE9PSB1bmRlZmluZWQpIHNjaGVkdWxlci5uZXh0UnVuQXQgPSBwYXRjaC5uZXh0UnVuQXRcbiAgICAgIGlmIChwYXRjaC5sYXN0UnVuQXQgIT09IHVuZGVmaW5lZCkgc2NoZWR1bGVyLmxhc3RSdW5BdCA9IHBhdGNoLmxhc3RSdW5BdFxuICAgICAgaWYgKHBhdGNoLnJ1bkNvdW50ICE9PSB1bmRlZmluZWQpIHNjaGVkdWxlci5ydW5Db3VudCA9IHBhdGNoLnJ1bkNvdW50XG4gICAgICByZXR1cm4gc2NoZWR1bGVyXG4gICAgfSxcblxuICAgIHJlc2V0KCkge1xuICAgICAgam9iTGlzdCA9IFtdXG4gICAgICBzdWJzY3JpcHRpb25MaXN0ID0gW11cbiAgICAgIHNjaGVkdWxlckxpc3QgPSBbXVxuICAgICAgam9iU2VxID0gMFxuICAgICAgc3Vic2NyaXB0aW9uU2VxID0gMFxuICAgICAgc2NoZWR1bGVyU2VxID0gMFxuICAgIH0sXG4gIH1cbn1cbiIsICIvLyBMdW1hIFx1MDBCNyBcdTY3MDBcdTVDMEYgY3JvbiBcdTg5RTNcdTY3OTBcdTU2NjhcdUZGMDhcdTUyMDZcdTk0OUZcdTdFQTdcdUZGMEM1IFx1NkJCNVx1RkYxQVx1NTIwNiBcdTY1RjYgXHU2NUU1IFx1NjcwOCBcdTU0NjhcdUZGMDlcdTMwMDJcclxuLy9cclxuLy8gXHU1M0VBXHU2NTJGXHU2MzAxXHU4QzAzXHU4QkQ1XHU5NzAwXHU4OTgxXHU3Njg0XHU4QkVEXHU2Q0Q1XHVGRjFBKlx1MzAwMVx1NjU3MFx1NUI1N1x1MzAwMWEtYlx1MzAwMSovblx1MzAwMWEtYi9uXHUzMDAxXHU5MDE3XHU1M0Y3XHU1MjE3XHU4ODY4XHVGRjFCXHU1NDY4IDAtNlx1RkYwOFx1NTQ2OFx1NjVFNT0wXHVGRjBDXHU0RTVGXHU2M0E1XHU1M0Q3IDdcdUZGMDlcdTMwMDJcclxuLy8gXHU2NUY2XHU1MzNBXHU2MzA5XHU1NkZBXHU1QjlBXHU1MDRGXHU3OUZCXHU2MzYyXHU3Qjk3XHVGRjFBXHU0RTJEXHU1NkZEXHU2NUUwXHU1OTBGXHU0RUU0XHU2NUY2XHVGRjBDXHU1M0Q2XHU0RTAwXHU2QjIxXHU1MDRGXHU3OUZCXHU1MzczXHU1M0VGXHVGRjFCXHU1QkY5IERTVCBcdTY1RjZcdTUzM0FcdTRGMUFcdTU3MjhcdTYyN0VcdTUyMzBcdTUwMTlcdTkwMDlcdTU0MEVcdTUxOERcdTY4MjFcdTZCNjNcdTRFMDBcdTZCMjFcdTMwMDJcclxuXHJcbi8qKiBcdTlFRDhcdThCQTRcdTY1RjZcdTUzM0FcdUZGMDhcdTRFMEVcdTVCQkZcdTRFM0JcdThGRDBcdTg4NENcdTczQUZcdTU4ODNcdTRFMDBcdTgxRjRcdUZGMDlcdTMwMDIgKi9cclxuZXhwb3J0IGNvbnN0IERFRkFVTFRfVElNRVpPTkUgPSAnQXNpYS9TaGFuZ2hhaSdcclxuXHJcbi8qKiBcdTRFMDBcdTUyMDZcdTk0OUZcdTc2ODRcdTZCRUJcdTc5RDJcdTY1NzBcdTMwMDIgKi9cclxuY29uc3QgTUlOVVRFID0gNjBfMDAwXHJcblxyXG4vKiogXHU2NzAwXHU1OTFBXHU1NDExXHU1NDBFXHU2MjdFXHU1OTFBXHU1QzExXHU1OTI5XHVGRjA4XHU4OTg2XHU3NkQ2XHU5NUYwXHU1RTc0IDIgXHU2NzA4IDI5IFx1NjVFNVx1N0I0OVx1N0EwMFx1NzU4Rlx1Njc2MVx1NEVGNlx1RkYwOVx1MzAwMiAqL1xyXG5jb25zdCBNQVhfTE9PS0FIRUFEX0RBWVMgPSAzNjYgKiA1XHJcblxyXG4vKiogXHU4OUUzXHU2NzkwXHU1NDBFXHU3Njg0IGNyb24gXHU4ODY4XHU4RkJFXHU1RjBGXHVGRjA4XHU1NDA0XHU1QjU3XHU2QkI1XHU5MEZEXHU2NjJGXHU1M0Q2XHU1MDNDXHU5NkM2XHU1NDA4XHVGRjA5XHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgQ3JvblNwZWMge1xyXG4gIC8qKiBcdTUyMDZcdTk0OUZcdUZGMDgwLTU5XHVGRjA5XHUzMDAyICovXHJcbiAgbWludXRlczogU2V0PG51bWJlcj5cclxuICAvKiogXHU1QzBGXHU2NUY2XHVGRjA4MC0yM1x1RkYwOVx1MzAwMiAqL1xyXG4gIGhvdXJzOiBTZXQ8bnVtYmVyPlxyXG4gIC8qKiBcdTY1RTVcdUZGMDgxLTMxXHVGRjA5XHUzMDAyICovXHJcbiAgZGF5czogU2V0PG51bWJlcj5cclxuICAvKiogXHU2NzA4XHVGRjA4MS0xMlx1RkYwOVx1MzAwMiAqL1xyXG4gIG1vbnRoczogU2V0PG51bWJlcj5cclxuICAvKiogXHU1NDY4XHVGRjA4MC02XHVGRjBDXHU1NDY4XHU2NUU1PTBcdUZGMDlcdTMwMDIgKi9cclxuICB3ZWVrZGF5czogU2V0PG51bWJlcj5cclxuICAvKiogXHU2NUU1XHU1QjU3XHU2QkI1XHU2NjJGXHU1NDI2XHU4OEFCXHU5NjUwXHU1MjM2XHVGRjA4XHU0RTBEXHU2NjJGICpcdUZGMDlcdTMwMDIgKi9cclxuICBkYXlSZXN0cmljdGVkOiBib29sZWFuXHJcbiAgLyoqIFx1NTQ2OFx1NUI1N1x1NkJCNVx1NjYyRlx1NTQyNlx1ODhBQlx1OTY1MFx1NTIzNlx1RkYwOFx1NEUwRFx1NjYyRiAqXHVGRjA5XHUzMDAyICovXHJcbiAgd2Vla2RheVJlc3RyaWN0ZWQ6IGJvb2xlYW5cclxufVxyXG5cclxuLyoqXHJcbiAqIFx1ODlFM1x1Njc5MCA1IFx1NkJCNSBjcm9uIFx1ODg2OFx1OEZCRVx1NUYwRlx1MzAwMlxyXG4gKiBAcGFyYW0gZXhwcmVzc2lvbiBcdTVGNjJcdTU5ODIgXCIqXFwvNSA5LTE4ICogKiAxLTVcIlx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTg5RTNcdTY3OTBcdTdFRDNcdTY3OUNcdUZGMUJcdThCRURcdTZDRDVcdTRFMERcdTU0MDhcdTZDRDVcdThGRDRcdTU2REUgbnVsbFx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIHBhcnNlQ3JvbihleHByZXNzaW9uOiBzdHJpbmcpOiBDcm9uU3BlYyB8IG51bGwge1xyXG4gIGNvbnN0IGZpZWxkcyA9IGV4cHJlc3Npb24udHJpbSgpLnNwbGl0KC9cXHMrLylcclxuICBpZiAoZmllbGRzLmxlbmd0aCAhPT0gNSkgcmV0dXJuIG51bGxcclxuICBjb25zdCBbbWludXRlVGV4dCwgaG91clRleHQsIGRheVRleHQsIG1vbnRoVGV4dCwgd2Vla2RheVRleHRdID0gZmllbGRzXHJcbiAgaWYgKCFtaW51dGVUZXh0IHx8ICFob3VyVGV4dCB8fCAhZGF5VGV4dCB8fCAhbW9udGhUZXh0IHx8ICF3ZWVrZGF5VGV4dCkgcmV0dXJuIG51bGxcclxuXHJcbiAgY29uc3QgbWludXRlcyA9IHBhcnNlRmllbGQobWludXRlVGV4dCwgMCwgNTkpXHJcbiAgY29uc3QgaG91cnMgPSBwYXJzZUZpZWxkKGhvdXJUZXh0LCAwLCAyMylcclxuICBjb25zdCBkYXlzID0gcGFyc2VGaWVsZChkYXlUZXh0LCAxLCAzMSlcclxuICBjb25zdCBtb250aHMgPSBwYXJzZUZpZWxkKG1vbnRoVGV4dCwgMSwgMTIpXHJcbiAgY29uc3QgcmF3V2Vla2RheXMgPSBwYXJzZUZpZWxkKHdlZWtkYXlUZXh0LCAwLCA3KVxyXG4gIGlmICghbWludXRlcyB8fCAhaG91cnMgfHwgIWRheXMgfHwgIW1vbnRocyB8fCAhcmF3V2Vla2RheXMpIHJldHVybiBudWxsXHJcblxyXG4gIGNvbnN0IHdlZWtkYXlzID0gbmV3IFNldDxudW1iZXI+KClcclxuICBmb3IgKGNvbnN0IHZhbHVlIG9mIHJhd1dlZWtkYXlzKSB3ZWVrZGF5cy5hZGQodmFsdWUgPT09IDcgPyAwIDogdmFsdWUpXHJcblxyXG4gIHJldHVybiB7XHJcbiAgICBtaW51dGVzLFxyXG4gICAgaG91cnMsXHJcbiAgICBkYXlzLFxyXG4gICAgbW9udGhzLFxyXG4gICAgd2Vla2RheXMsXHJcbiAgICBkYXlSZXN0cmljdGVkOiBkYXlUZXh0ICE9PSAnKicsXHJcbiAgICB3ZWVrZGF5UmVzdHJpY3RlZDogd2Vla2RheVRleHQgIT09ICcqJyxcclxuICB9XHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTg5RTNcdTY3OTBcdTUzNTVcdTRFMkFcdTVCNTdcdTZCQjVcdTRFM0FcdTUzRDZcdTUwM0NcdTk2QzZcdTU0MDhcdTMwMDJcclxuICogQHBhcmFtIHRleHQgXHU1QjU3XHU2QkI1XHU1MzlGXHU2NTg3XHVGRjBDXHU0RjhCXHU1OTgyIFwiMS01LzIsOVwiXHUzMDAyXHJcbiAqIEBwYXJhbSBtaW4gXHU1MTQxXHU4QkI4XHU3Njg0XHU2NzAwXHU1QzBGXHU1MDNDXHUzMDAyXHJcbiAqIEBwYXJhbSBtYXggXHU1MTQxXHU4QkI4XHU3Njg0XHU2NzAwXHU1OTI3XHU1MDNDXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NTNENlx1NTAzQ1x1OTZDNlx1NTQwOFx1RkYxQlx1OEQ4QVx1NzU0Q1x1NjIxNlx1OEJFRFx1NkNENVx1OTUxOVx1OEJFRlx1OEZENFx1NTZERSBudWxsXHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiBwYXJzZUZpZWxkKHRleHQ6IHN0cmluZywgbWluOiBudW1iZXIsIG1heDogbnVtYmVyKTogU2V0PG51bWJlcj4gfCBudWxsIHtcclxuICBjb25zdCB2YWx1ZXMgPSBuZXcgU2V0PG51bWJlcj4oKVxyXG4gIGZvciAoY29uc3QgcGFydCBvZiB0ZXh0LnNwbGl0KCcsJykpIHtcclxuICAgIGlmIChwYXJ0ID09PSAnJykgcmV0dXJuIG51bGxcclxuICAgIGNvbnN0IHNlZ21lbnRzID0gcGFydC5zcGxpdCgnLycpXHJcbiAgICBpZiAoc2VnbWVudHMubGVuZ3RoID4gMikgcmV0dXJuIG51bGxcclxuICAgIGNvbnN0IHJhbmdlVGV4dCA9IHNlZ21lbnRzWzBdID8/ICcnXHJcbiAgICBjb25zdCBzdGVwVGV4dCA9IHNlZ21lbnRzWzFdXHJcbiAgICBpZiAoc3RlcFRleHQgIT09IHVuZGVmaW5lZCAmJiAhL15cXGQrJC8udGVzdChzdGVwVGV4dCkpIHJldHVybiBudWxsXHJcbiAgICBjb25zdCBzdGVwID0gc3RlcFRleHQgPT09IHVuZGVmaW5lZCA/IDEgOiBOdW1iZXIoc3RlcFRleHQpXHJcbiAgICBpZiAoc3RlcCA8PSAwKSByZXR1cm4gbnVsbFxyXG5cclxuICAgIGxldCBzdGFydDogbnVtYmVyXHJcbiAgICBsZXQgZW5kOiBudW1iZXJcclxuICAgIGlmIChyYW5nZVRleHQgPT09ICcqJykge1xyXG4gICAgICBzdGFydCA9IG1pblxyXG4gICAgICBlbmQgPSBtYXhcclxuICAgIH0gZWxzZSBpZiAocmFuZ2VUZXh0LmluY2x1ZGVzKCctJykpIHtcclxuICAgICAgY29uc3QgYm91bmRzID0gcmFuZ2VUZXh0LnNwbGl0KCctJylcclxuICAgICAgaWYgKGJvdW5kcy5sZW5ndGggIT09IDIpIHJldHVybiBudWxsXHJcbiAgICAgIGNvbnN0IGxlZnQgPSBib3VuZHNbMF0gPz8gJydcclxuICAgICAgY29uc3QgcmlnaHQgPSBib3VuZHNbMV0gPz8gJydcclxuICAgICAgaWYgKCFpc0RpZ2l0cyhsZWZ0KSB8fCAhaXNEaWdpdHMocmlnaHQpKSByZXR1cm4gbnVsbFxyXG4gICAgICBzdGFydCA9IE51bWJlcihsZWZ0KVxyXG4gICAgICBlbmQgPSBOdW1iZXIocmlnaHQpXHJcbiAgICB9IGVsc2UgaWYgKGlzRGlnaXRzKHJhbmdlVGV4dCkpIHtcclxuICAgICAgc3RhcnQgPSBOdW1iZXIocmFuZ2VUZXh0KVxyXG4gICAgICAvLyBcIjUvMlwiIFx1ODg2OFx1NzkzQVx1NEVDRSA1IFx1NUYwMFx1NTlDQlx1NjMwOVx1NkI2NVx1OTU3Rlx1OEQ3MFx1NTIzMFx1NEUwQVx1NzU0Q1xyXG4gICAgICBlbmQgPSBzdGVwVGV4dCA9PT0gdW5kZWZpbmVkID8gc3RhcnQgOiBtYXhcclxuICAgIH0gZWxzZSB7XHJcbiAgICAgIHJldHVybiBudWxsXHJcbiAgICB9XHJcblxyXG4gICAgaWYgKHN0YXJ0IDwgbWluIHx8IGVuZCA+IG1heCB8fCBlbmQgPCBzdGFydCkgcmV0dXJuIG51bGxcclxuICAgIGZvciAobGV0IHZhbHVlID0gc3RhcnQ7IHZhbHVlIDw9IGVuZDsgdmFsdWUgKz0gc3RlcCkgdmFsdWVzLmFkZCh2YWx1ZSlcclxuICB9XHJcbiAgcmV0dXJuIHZhbHVlcy5zaXplID4gMCA/IHZhbHVlcyA6IG51bGxcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NTIyNFx1NjVBRFx1NEUwMFx1NkJCNVx1NjU4N1x1NjcyQ1x1NjYyRlx1NTQyNlx1NTE2OFx1NEUzQVx1NjU3MFx1NUI1N1x1MzAwMlxyXG4gKiBAcGFyYW0gdGV4dCBcdTVGODVcdTUyMjRcdTY1QURcdTY1ODdcdTY3MkNcdTMwMDJcclxuICogQHJldHVybnMgXHU5NzVFXHU3QTdBXHU0RTE0XHU1MTY4XHU0RTNBXHU2NTcwXHU1QjU3XHU2NUY2XHU0RTNBIHRydWVcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIGlzRGlnaXRzKHRleHQ6IHN0cmluZyk6IGJvb2xlYW4ge1xyXG4gIHJldHVybiB0ZXh0ICE9PSAnJyAmJiAvXlxcZCskLy50ZXN0KHRleHQpXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdThCQTFcdTdCOTcgY3JvbiBcdTg4NjhcdThGQkVcdTVGMEZcdTU3MjggZnJvbSBcdTRFNEJcdTU0MEVcdTc2ODRcdTRFMEJcdTRFMDBcdTZCMjFcdTg5RTZcdTUzRDFcdTY1RjZcdTk1RjRcdTMwMDJcclxuICogQHBhcmFtIGV4cHJlc3Npb24gNSBcdTZCQjUgY3JvbiBcdTg4NjhcdThGQkVcdTVGMEZcdTMwMDJcclxuICogQHBhcmFtIGZyb20gXHU4RDc3XHU1OUNCXHU2NUY2XHU5NUY0XHU2MjMzXHVGRjA4bXNcdUZGMDlcdUZGMENcdThGRDRcdTU2REVcdTUwM0NcdTRFMjVcdTY4M0NcdTU5MjdcdTRFOEVcdTVCODNcdTMwMDJcclxuICogQHBhcmFtIHRpbWV6b25lIElBTkEgXHU2NUY2XHU1MzNBXHVGRjBDXHU5RUQ4XHU4QkE0IEFzaWEvU2hhbmdoYWlcdTMwMDJcclxuICogQHJldHVybnMgXHU0RTBCXHU0RTAwXHU2QjIxXHU4OUU2XHU1M0QxXHU2NUY2XHU5NUY0XHVGRjA4bXNcdUZGMDlcdUZGMUJcdTg4NjhcdThGQkVcdTVGMEZcdTk3NUVcdTZDRDVcdTYyMTYgNSBcdTVFNzRcdTUxODVcdTY1RTBcdTg5RTNcdTY1RjZcdThGRDRcdTU2REUgbnVsbFx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIG5leHRDcm9uUnVuKGV4cHJlc3Npb246IHN0cmluZywgZnJvbTogbnVtYmVyLCB0aW1lem9uZSA9IERFRkFVTFRfVElNRVpPTkUpOiBudW1iZXIgfCBudWxsIHtcclxuICBjb25zdCBzcGVjID0gcGFyc2VDcm9uKGV4cHJlc3Npb24pXHJcbiAgaWYgKCFzcGVjKSByZXR1cm4gbnVsbFxyXG5cclxuICBjb25zdCBvZmZzZXQgPSB6b25lT2Zmc2V0TXModGltZXpvbmUsIGZyb20pXHJcbiAgLy8gY3Vyc29yIFx1NjYyRlx1MzAwQ1x1NTg5OVx1NEUwQVx1NjVGNlx1OTVGNFx1MzAwRFx1NzY4NFx1NkJFQlx1NzlEMlx1NTAzQ1x1RkYxQVx1NzUyOCBVVEMgXHU1QjU4XHU1M0Q2XHU1NjY4XHU4QkZCXHU1MUZBXHU2NzY1XHU1QzMxXHU2NjJGXHU3NkVFXHU2ODA3XHU2NUY2XHU1MzNBXHU3Njg0XHU1RTc0XHU2NzA4XHU2NUU1XHU2NUY2XHU1MjA2XHUzMDAyXHJcbiAgbGV0IGN1cnNvciA9IE1hdGguZmxvb3IoKGZyb20gKyBvZmZzZXQpIC8gTUlOVVRFKSAqIE1JTlVURSArIE1JTlVURVxyXG4gIGNvbnN0IGRlYWRsaW5lID0gY3Vyc29yICsgTUFYX0xPT0tBSEVBRF9EQVlTICogMjQgKiA2MCAqIE1JTlVURVxyXG5cclxuICB3aGlsZSAoY3Vyc29yIDw9IGRlYWRsaW5lKSB7XHJcbiAgICBjb25zdCBkYXRlID0gbmV3IERhdGUoY3Vyc29yKVxyXG4gICAgY29uc3QgbW9udGggPSBkYXRlLmdldFVUQ01vbnRoKCkgKyAxXHJcbiAgICBpZiAoIXNwZWMubW9udGhzLmhhcyhtb250aCkpIHtcclxuICAgICAgLy8gXHU2NTc0XHU2NzA4XHU0RTBEXHU1MzM5XHU5MTREXHVGRjFBXHU3NkY0XHU2M0E1XHU4REYzXHU1MjMwXHU0RTBCXHU0RTJBXHU2NzA4IDEgXHU1M0Y3IDAgXHU3MEI5XHJcbiAgICAgIGN1cnNvciA9IERhdGUuVVRDKGRhdGUuZ2V0VVRDRnVsbFllYXIoKSwgZGF0ZS5nZXRVVENNb250aCgpICsgMSwgMSwgMCwgMClcclxuICAgICAgY29udGludWVcclxuICAgIH1cclxuXHJcbiAgICBjb25zdCBkYXkgPSBkYXRlLmdldFVUQ0RhdGUoKVxyXG4gICAgY29uc3QgZGF5TWF0Y2ggPSBzcGVjLmRheXMuaGFzKGRheSlcclxuICAgIGNvbnN0IHdlZWtkYXlNYXRjaCA9IHNwZWMud2Vla2RheXMuaGFzKGRhdGUuZ2V0VVRDRGF5KCkpXHJcbiAgICBjb25zdCBkYXlPayA9IHNwZWMuZGF5UmVzdHJpY3RlZCAmJiBzcGVjLndlZWtkYXlSZXN0cmljdGVkID8gZGF5TWF0Y2ggfHwgd2Vla2RheU1hdGNoIDogZGF5TWF0Y2ggJiYgd2Vla2RheU1hdGNoXHJcbiAgICBpZiAoIWRheU9rKSB7XHJcbiAgICAgIC8vIFx1NjU3NFx1NTkyOVx1NEUwRFx1NTMzOVx1OTE0RFx1RkYxQVx1NzZGNFx1NjNBNVx1OERGM1x1NTIzMFx1N0IyQ1x1NEU4Q1x1NTkyOSAwIFx1NzBCOVxyXG4gICAgICBjdXJzb3IgPSBEYXRlLlVUQyhkYXRlLmdldFVUQ0Z1bGxZZWFyKCksIGRhdGUuZ2V0VVRDTW9udGgoKSwgZGF5ICsgMSwgMCwgMClcclxuICAgICAgY29udGludWVcclxuICAgIH1cclxuXHJcbiAgICBpZiAoIXNwZWMuaG91cnMuaGFzKGRhdGUuZ2V0VVRDSG91cnMoKSkpIHtcclxuICAgICAgY3Vyc29yID0gRGF0ZS5VVEMoZGF0ZS5nZXRVVENGdWxsWWVhcigpLCBkYXRlLmdldFVUQ01vbnRoKCksIGRheSwgZGF0ZS5nZXRVVENIb3VycygpICsgMSwgMClcclxuICAgICAgY29udGludWVcclxuICAgIH1cclxuXHJcbiAgICBpZiAoIXNwZWMubWludXRlcy5oYXMoZGF0ZS5nZXRVVENNaW51dGVzKCkpKSB7XHJcbiAgICAgIGN1cnNvciArPSBNSU5VVEVcclxuICAgICAgY29udGludWVcclxuICAgIH1cclxuXHJcbiAgICAvLyBcdTYyN0VcdTUyMzBcdTUwMTlcdTkwMDlcdUZGMUFcdTRFQ0VcdTU4OTlcdTRFMEFcdTY1RjZcdTk1RjRcdTYzNjJcdTU2REVcdTc3MUZcdTVCOUVcdTY1RjZcdTk1RjRcdTYyMzNcdUZGMDhEU1QgXHU2NUY2XHU1MzNBXHU2MzA5XHU1MDE5XHU5MDA5XHU2NUY2XHU1MjNCXHU1MThEXHU2ODIxXHU2QjYzXHU0RTAwXHU2QjIxXHU1MDRGXHU3OUZCXHVGRjA5XHJcbiAgICBjb25zdCBjYW5kaWRhdGUgPSBjdXJzb3IgLSB6b25lT2Zmc2V0TXModGltZXpvbmUsIGN1cnNvciAtIG9mZnNldClcclxuICAgIGlmIChjYW5kaWRhdGUgPiBmcm9tKSByZXR1cm4gY2FuZGlkYXRlXHJcbiAgICBjdXJzb3IgKz0gTUlOVVRFXHJcbiAgfVxyXG5cclxuICByZXR1cm4gbnVsbFxyXG59XHJcblxyXG4vKiogXHU2NUY2XHU1MzNBXHU2ODNDXHU1RjBGXHU1MzE2XHU1NjY4XHU3RjEzXHU1QjU4XHVGRjA4SW50bCBcdTY3ODRcdTkwMjBcdThGODNcdThEMzVcdUZGMDlcdTMwMDIgKi9cclxuY29uc3Qgb2Zmc2V0Rm9ybWF0dGVycyA9IG5ldyBNYXA8c3RyaW5nLCBJbnRsLkRhdGVUaW1lRm9ybWF0PigpXHJcblxyXG4vKipcclxuICogXHU1MjI0XHU2NUFEXHU2NUY2XHU1MzNBXHU1NDBEXHU2NjJGXHU1NDI2XHU1M0VGXHU3NTI4XHUzMDAyXHJcbiAqIEBwYXJhbSB0aW1lem9uZSBJQU5BIFx1NjVGNlx1NTMzQVx1NTQwRFx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTUzRUZcdTc1MjhcdThGRDRcdTU2REUgdHJ1ZVx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIGlzVmFsaWRUaW1lWm9uZSh0aW1lem9uZTogc3RyaW5nKTogYm9vbGVhbiB7XHJcbiAgdHJ5IHtcclxuICAgIGZvcm1hdHRlckZvcih0aW1lem9uZSlcclxuICAgIHJldHVybiB0cnVlXHJcbiAgfSBjYXRjaCB7XHJcbiAgICByZXR1cm4gZmFsc2VcclxuICB9XHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTUzRDZcdTY3RDBcdTY1RjZcdTUzM0FcdTU3MjhcdTY3RDBcdTRFMDBcdTY1RjZcdTUyM0JcdTc2RjhcdTVCRjkgVVRDIFx1NzY4NFx1NTA0Rlx1NzlGQlx1RkYwOFx1NkJFQlx1NzlEMlx1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gdGltZXpvbmUgSUFOQSBcdTY1RjZcdTUzM0FcdTU0MERcdTMwMDJcclxuICogQHBhcmFtIGF0IFx1NjVGNlx1OTVGNFx1NjIzM1x1RkYwOG1zXHVGRjA5XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NTA0Rlx1NzlGQlx1NkJFQlx1NzlEMlx1NjU3MFx1RkYwOFx1NEUxQ1x1NTE2Qlx1NTMzQVx1NEUzQSArOGhcdUZGMDlcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiB6b25lT2Zmc2V0TXModGltZXpvbmU6IHN0cmluZywgYXQ6IG51bWJlcik6IG51bWJlciB7XHJcbiAgY29uc3QgcGFydHMgPSBmb3JtYXR0ZXJGb3IodGltZXpvbmUpLmZvcm1hdFRvUGFydHMoYXQpXHJcbiAgbGV0IHllYXIgPSAxOTcwXHJcbiAgbGV0IG1vbnRoID0gMVxyXG4gIGxldCBkYXkgPSAxXHJcbiAgbGV0IGhvdXIgPSAwXHJcbiAgbGV0IG1pbnV0ZSA9IDBcclxuICBsZXQgc2Vjb25kID0gMFxyXG4gIGZvciAoY29uc3QgcGFydCBvZiBwYXJ0cykge1xyXG4gICAgY29uc3QgdmFsdWUgPSBOdW1iZXIocGFydC52YWx1ZSlcclxuICAgIGlmIChwYXJ0LnR5cGUgPT09ICd5ZWFyJykgeWVhciA9IHZhbHVlXHJcbiAgICBlbHNlIGlmIChwYXJ0LnR5cGUgPT09ICdtb250aCcpIG1vbnRoID0gdmFsdWVcclxuICAgIGVsc2UgaWYgKHBhcnQudHlwZSA9PT0gJ2RheScpIGRheSA9IHZhbHVlXHJcbiAgICBlbHNlIGlmIChwYXJ0LnR5cGUgPT09ICdob3VyJykgaG91ciA9IHZhbHVlXHJcbiAgICBlbHNlIGlmIChwYXJ0LnR5cGUgPT09ICdtaW51dGUnKSBtaW51dGUgPSB2YWx1ZVxyXG4gICAgZWxzZSBpZiAocGFydC50eXBlID09PSAnc2Vjb25kJykgc2Vjb25kID0gdmFsdWVcclxuICB9XHJcbiAgY29uc3Qgd2FsbCA9IERhdGUuVVRDKHllYXIsIG1vbnRoIC0gMSwgZGF5LCBob3VyLCBtaW51dGUsIHNlY29uZClcclxuICByZXR1cm4gd2FsbCAtIE1hdGguZmxvb3IoYXQgLyAxMDAwKSAqIDEwMDBcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NTNENlx1RkYwOFx1NjIxNlx1NTIxQlx1NUVGQVx1RkYwOVx1NjdEMFx1NjVGNlx1NTMzQVx1NzY4NFx1NjgzQ1x1NUYwRlx1NTMxNlx1NTY2OFx1MzAwMlxyXG4gKiBAcGFyYW0gdGltZXpvbmUgSUFOQSBcdTY1RjZcdTUzM0FcdTU0MERcdTMwMDJcclxuICogQHJldHVybnMgSW50bCBcdTY4M0NcdTVGMEZcdTUzMTZcdTU2NjhcdUZGMUJcdTk3NUVcdTZDRDVcdTY1RjZcdTUzM0FcdTRGMUFcdTYyOUIgUmFuZ2VFcnJvclx1MzAwMlxyXG4gKi9cclxuZnVuY3Rpb24gZm9ybWF0dGVyRm9yKHRpbWV6b25lOiBzdHJpbmcpOiBJbnRsLkRhdGVUaW1lRm9ybWF0IHtcclxuICBsZXQgZm9ybWF0dGVyID0gb2Zmc2V0Rm9ybWF0dGVycy5nZXQodGltZXpvbmUpXHJcbiAgaWYgKCFmb3JtYXR0ZXIpIHtcclxuICAgIGZvcm1hdHRlciA9IG5ldyBJbnRsLkRhdGVUaW1lRm9ybWF0KCdlbi1VUycsIHtcclxuICAgICAgdGltZVpvbmU6IHRpbWV6b25lLFxyXG4gICAgICBob3VyQ3ljbGU6ICdoMjMnLFxyXG4gICAgICB5ZWFyOiAnbnVtZXJpYycsXHJcbiAgICAgIG1vbnRoOiAnMi1kaWdpdCcsXHJcbiAgICAgIGRheTogJzItZGlnaXQnLFxyXG4gICAgICBob3VyOiAnMi1kaWdpdCcsXHJcbiAgICAgIG1pbnV0ZTogJzItZGlnaXQnLFxyXG4gICAgICBzZWNvbmQ6ICcyLWRpZ2l0JyxcclxuICAgIH0pXHJcbiAgICBvZmZzZXRGb3JtYXR0ZXJzLnNldCh0aW1lem9uZSwgZm9ybWF0dGVyKVxyXG4gIH1cclxuICByZXR1cm4gZm9ybWF0dGVyXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTYyOEFcdTY1RjZcdTk1RjRcdTYyMzNcdTY4M0NcdTVGMEZcdTUzMTZcdTYyMTBcdTc2RUVcdTY4MDdcdTY1RjZcdTUzM0FcdTc2ODQgeXl5eS1NTS1kZCBISDptbVx1RkYwOFx1N0VEOVx1NjNEMFx1NzkzQVx1OEJDRFx1NEUwRVx1NURFNVx1NTE3N1x1NTZERVx1NjYzRVx1NzUyOFx1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gdHMgXHU2NUY2XHU5NUY0XHU2MjMzXHVGRjA4bXNcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIHRpbWV6b25lIElBTkEgXHU2NUY2XHU1MzNBXHVGRjBDXHU5RUQ4XHU4QkE0IEFzaWEvU2hhbmdoYWlcdTMwMDJcclxuICogQHJldHVybnMgXHU1M0VGXHU4QkZCXHU3Njg0XHU2NzJDXHU1NzMwXHU2NUY2XHU5NUY0XHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gZm9ybWF0Wm9uZWQodHM6IG51bWJlciwgdGltZXpvbmUgPSBERUZBVUxUX1RJTUVaT05FKTogc3RyaW5nIHtcclxuICBjb25zdCBkYXRlID0gbmV3IERhdGUodHMgKyB6b25lT2Zmc2V0TXModGltZXpvbmUsIHRzKSlcclxuICByZXR1cm4gYCR7ZGF0ZS5nZXRVVENGdWxsWWVhcigpfS0ke3BhZChkYXRlLmdldFVUQ01vbnRoKCkgKyAxKX0tJHtwYWQoZGF0ZS5nZXRVVENEYXRlKCkpfSAke3BhZChkYXRlLmdldFVUQ0hvdXJzKCkpfToke3BhZChkYXRlLmdldFVUQ01pbnV0ZXMoKSl9YFxyXG59XHJcblxyXG4vKipcclxuICogXHU4ODY1XHU0RTI0XHU0RjREXHUzMDAyXHJcbiAqIEBwYXJhbSB2YWx1ZSBcdTY1NzBcdTVCNTdcdTMwMDJcclxuICogQHJldHVybnMgXHU0RTI0XHU0RjREXHU1QjU3XHU3QjI2XHU0RTMyXHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiBwYWQodmFsdWU6IG51bWJlcik6IHN0cmluZyB7XHJcbiAgcmV0dXJuIFN0cmluZyh2YWx1ZSkucGFkU3RhcnQoMiwgJzAnKVxyXG59XHJcbiIsICJpbXBvcnQgdHlwZSB7IEZlZWRSZWNvcmQgfSBmcm9tICcuLi9xcS1tc2ctc3RvcmUvaW5kZXguanMnXG5pbXBvcnQgdHlwZSB7IFBlbmRpbmdXYWtlIH0gZnJvbSAnLi9wZXJzaXN0ZW5jZS5qcydcbmltcG9ydCB0eXBlIHsgRW50aXR5U3RvcmUgfSBmcm9tICcuL3N0b3JlLmpzJ1xuaW1wb3J0IHsgbmV4dENyb25SdW4gfSBmcm9tICcuL2Nyb24uanMnXG5cbmludGVyZmFjZSBSZWNvdmVyeU9wdGlvbnMge1xuICBwZW5kaW5nOiBQZW5kaW5nV2FrZVtdXG4gIGFycml2aW5nOiBGZWVkUmVjb3JkW11cbiAgc3RvcmU6IEVudGl0eVN0b3JlXG4gIG5vdygpOiBudW1iZXJcbiAgYWxpdmUoKTogYm9vbGVhblxuICBpZGxlKCk6IFByb21pc2U8dm9pZD5cbiAgZW5xdWV1ZShlbnRyeTogUGVuZGluZ1dha2UpOiB2b2lkXG4gIGhhbmRsZShyZWM6IEZlZWRSZWNvcmQpOiB2b2lkXG4gIGhpc3RvcnlTaW5jZVNodXRkb3duPzogKCkgPT4gRmVlZFJlY29yZFtdIHwgUHJvbWlzZTxGZWVkUmVjb3JkW10+XG4gIGxvZyhraW5kOiAnZXJyb3InLCB0ZXh0OiBzdHJpbmcpOiB2b2lkXG4gIHNhdmUoKTogdm9pZFxuICByZXN1bWUoKTogdm9pZFxufVxuXG5leHBvcnQgYXN5bmMgZnVuY3Rpb24gcmVjb3ZlckFnZW50KG9wdGlvbnM6IFJlY292ZXJ5T3B0aW9ucyk6IFByb21pc2U8dm9pZD4ge1xuICBjb25zdCB7IHBlbmRpbmcsIGFycml2aW5nLCBzdG9yZSwgbm93LCBhbGl2ZSwgaWRsZSwgZW5xdWV1ZSwgaGFuZGxlLCBoaXN0b3J5U2luY2VTaHV0ZG93biwgbG9nLCBzYXZlLCByZXN1bWUgfSA9IG9wdGlvbnNcbiAgY29uc3QgZHVlOiBQZW5kaW5nV2FrZVtdID0gW11cbiAgZm9yIChjb25zdCBlbnRyeSBvZiBbLi4ucGVuZGluZ10pIHtcbiAgICBpZiAoZW50cnkuc3RhcnRlZCkge1xuICAgICAgbG9nKCdlcnJvcicsIGBcdTRFMEFcdTZCMjFcdTYyNjdcdTg4NENcdTg4QUJcdTRFMkRcdTY1QURcdUZGMENcdTdFRDNcdTY3OUNcdTVGODVcdTc4NkVcdThCQTRcdUZGMDgke2VudHJ5Lndha2Uua2luZH1cdUZGMDlgKVxuICAgIH0gZWxzZSBpZiAoZW50cnkud2FrZS5raW5kID09PSAnc2NoZWR1bGVyJykge1xuICAgICAgZHVlLnB1c2goZW50cnkpXG4gICAgfSBlbHNlIHtcbiAgICAgIGVucXVldWUoZW50cnkpXG4gICAgfVxuICB9XG4gIGF3YWl0IGlkbGUoKVxuICBjb25zdCBoaXN0b3J5ID0gYXdhaXQgaGlzdG9yeVNpbmNlU2h1dGRvd24/LigpID8/IFtdXG4gIGlmICghYWxpdmUoKSkgcmV0dXJuXG4gIGZvciAoY29uc3QgcmVjIG9mIGhpc3RvcnkpIGFycml2aW5nLnB1c2gocmVjKVxuICB3aGlsZSAoYXJyaXZpbmcubGVuZ3RoICYmIGFsaXZlKCkpIHtcbiAgICBjb25zdCBiYXRjaCA9IGFycml2aW5nLnNwbGljZSgwKS5zb3J0KChhLCBiKSA9PiBhLmF0IC0gYi5hdClcbiAgICBmb3IgKGNvbnN0IHJlYyBvZiBiYXRjaCkge1xuICAgICAgaWYgKCFhbGl2ZSgpKSBicmVha1xuICAgICAgaGFuZGxlKHJlYylcbiAgICAgIGF3YWl0IGlkbGUoKVxuICAgIH1cbiAgfVxuICBpZiAoYWxpdmUoKSkge1xuICAgIGZvciAoY29uc3QgZW50cnkgb2YgZHVlKSB7XG4gICAgICBpZiAoZW50cnkud2FrZS5raW5kID09PSAnc2NoZWR1bGVyJyAmJiBzdG9yZS5qb2JFbmRlZChlbnRyeS53YWtlLmpvYklkKSkge1xuICAgICAgICBwZW5kaW5nLnNwbGljZShwZW5kaW5nLmluZGV4T2YoZW50cnkpLCAxKVxuICAgICAgfSBlbHNlIHtcbiAgICAgICAgZW5xdWV1ZShlbnRyeSlcbiAgICAgIH1cbiAgICB9XG4gICAgZm9yIChjb25zdCBzY2hlZHVsZXIgb2Ygc3RvcmUuc2NoZWR1bGVycygpKSB7XG4gICAgICBpZiAoc2NoZWR1bGVyLnRyaWdnZXIudHlwZSA9PT0gJ2Nyb24nICYmIHNjaGVkdWxlci5uZXh0UnVuQXQgIT09IG51bGwgJiYgc2NoZWR1bGVyLm5leHRSdW5BdCA8IG5vdygpKSB7XG4gICAgICAgIHN0b3JlLnVwZGF0ZVNjaGVkdWxlcihzY2hlZHVsZXIuaWQsIHtcbiAgICAgICAgICBuZXh0UnVuQXQ6IG5leHRDcm9uUnVuKHNjaGVkdWxlci50cmlnZ2VyLmV4cHJlc3Npb24sIG5vdygpLCBzY2hlZHVsZXIudHJpZ2dlci50aW1lem9uZSksXG4gICAgICAgIH0pXG4gICAgICB9XG4gICAgfVxuICAgIHNhdmUoKVxuICAgIHJlc3VtZSgpXG4gIH1cbn1cbiIsICIvLyBMdW1hIFx1MDBCNyBhZ2VudC1sb29wIFx1NzY4NFx1NEUzMlx1ODg0Q1x1OTYxRlx1NTIxN1x1MzAwMlxyXG4vL1xyXG4vLyBcdTZCQ0ZcdTZCMjFcdTU1MjRcdTkxOTJcdTkwRkRcdTRGMUFcdThERDFcdTU5MUFcdThGNkVcdTZBMjFcdTU3OEIgKyBcdTVERTVcdTUxNzdcdUZGMENcdTU0MENcdTRFMDBcdTY1RjZcdTUyM0JcdTUzRUFcdTUxNDFcdThCQjhcdTRFMDBcdTRFMkFcdTU1MjRcdTkxOTJcdTU3MjhcdThERDFcdUZGMUFcclxuLy8gXHU4RkQ5XHU2ODM3XHU0RTI0XHU2QjY1XHU0RTRCXHU5NUY0XHVGRjA4XHU2QkQ0XHU1OTgyXHUzMDBDXHU5NUVFXHU0RTg2XHU0RTNCXHU0RUJBXHUzMDBEXHU1NDhDXHUzMDBDXHU1RUZBXHU0RTg2XHU4QkEyXHU5NjA1XHUzMDBEXHVGRjA5XHU0RTBEXHU0RjFBXHU0RUE0XHU5NTE5XHVGRjBDXHU1QjlFXHU0RjUzXHU3MkI2XHU2MDAxXHU1OUNCXHU3RUM4XHU0RTAwXHU4MUY0XHUzMDAyXHJcbi8vIFx1NTQwRVx1Njc2NVx1NzY4NFx1NTUyNFx1OTE5Mlx1NjM5Mlx1OTYxRlx1N0I0OVx1NUY4NVx1RkYwQ1x1OTc2Mlx1Njc3Rlx1NEUwQVx1ODBGRFx1NzcwQlx1NTIzMFx1OTYxRlx1NTIxN1x1OTU3Rlx1NUVBNlx1MzAwMlxyXG5cclxuLyoqIFx1NEUzMlx1ODg0Q1x1OTYxRlx1NTIxN1x1RkYxQXB1c2ggXHU3QUNCXHU1MzczXHU4RkQ0XHU1NkRFXHVGRjBDXHU0RUZCXHU1MkExXHU2MzA5XHU1MTY1XHU5NjFGXHU5ODdBXHU1RThGXHU5MDEwXHU0RTJBXHU4REQxXHU1QjhDXHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgU2VyaWFsUXVldWUge1xyXG4gIC8qKiBcdTYzOTJcdTRFMDBcdTRFMkFcdTRFRkJcdTUyQTFcdUZGMUJcdTUxODVcdTkwRThcdTgxRUFcdTUyQThcdTVGMDBcdTU5Q0IgZHJhaW5cdTMwMDIgKi9cclxuICBwdXNoKHRhc2s6ICgpID0+IFByb21pc2U8dm9pZD4pOiB2b2lkXHJcbiAgLyoqIFx1NjM5Mlx1OTYxRlx1NEUyRCArIFx1NkI2M1x1NTcyOFx1OEREMVx1NzY4NFx1NEVGQlx1NTJBMVx1NjU3MFx1RkYwOFx1N0E3QVx1OTVGMlx1NEUzQSAwXHVGRjA5XHUzMDAyICovXHJcbiAgc2l6ZSgpOiBudW1iZXJcclxuICAvKiogXHU3QjQ5XHU5NjFGXHU1MjE3XHU1RjdCXHU1RTk1XHU3QTdBXHU5NUYyXHUzMDAyICovXHJcbiAgaWRsZSgpOiBQcm9taXNlPHZvaWQ+XHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTVFRkFcdTRFMDBcdTRFMkFcdTRFMzJcdTg4NENcdTk2MUZcdTUyMTdcdTMwMDJcclxuICogQHJldHVybnMgXHU5NjFGXHU1MjE3XHU1QjlFXHU0RjhCXHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gY3JlYXRlU2VyaWFsUXVldWUoKTogU2VyaWFsUXVldWUge1xyXG4gIC8qKiBcdTVGODVcdThERDFcdTRFRkJcdTUyQTFcdUZGMENcdTUxNDhcdThGREJcdTUxNDhcdTUxRkFcdTMwMDIgKi9cclxuICBjb25zdCBwZW5kaW5nOiAoKCkgPT4gUHJvbWlzZTx2b2lkPilbXSA9IFtdXHJcbiAgLyoqIFx1NjYyRlx1NTQyNlx1NURGMlx1N0VDRlx1NjcwOVx1NEUwMFx1NEUyQSBkcmFpbiBcdTU3MjhcdThERDFcdTMwMDIgKi9cclxuICBsZXQgcnVubmluZyA9IGZhbHNlXHJcbiAgLyoqIGlkbGUoKSBcdTc2ODRcdTdCNDlcdTVGODVcdTgwMDVcdUZGMENcdTk2MUZcdTUyMTdcdTdBN0FcdTk1RjJcdTY1RjZcdTdFREZcdTRFMDBcdTU1MjRcdTkxOTJcdTMwMDIgKi9cclxuICBsZXQgd2FpdGVyczogKCgpID0+IHZvaWQpW10gPSBbXVxyXG5cclxuICAvKipcclxuICAgKiBcdTkwMTBcdTRFMkFcdThERDFcdTVCOENcdTk2MUZcdTUyMTdcdTkxQ0NcdTc2ODRcdTRFRkJcdTUyQTFcdUZGMUJcdTU5MzFcdThEMjVcdTc1MzFcdTRFRkJcdTUyQTFcdTgxRUFcdTVERjFcdTU5MDRcdTc0MDZcdUZGMENcdTk2MUZcdTUyMTdcdTUzRUFcdTRGRERcdThCQzFcdTdFRTdcdTdFRURcdTVGODBcdTU0MEVcdThERDFcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTk2MUZcdTUyMTdcdThERDFcdTdBN0FcdTY1RjYgcmVzb2x2ZVx1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIGRyYWluKCk6IFByb21pc2U8dm9pZD4ge1xyXG4gICAgaWYgKHJ1bm5pbmcpIHJldHVyblxyXG4gICAgcnVubmluZyA9IHRydWVcclxuICAgIHdoaWxlIChwZW5kaW5nLmxlbmd0aCA+IDApIHtcclxuICAgICAgY29uc3QgdGFzayA9IHBlbmRpbmcuc2hpZnQoKVxyXG4gICAgICBpZiAoIXRhc2spIGJyZWFrXHJcbiAgICAgIHRyeSB7XHJcbiAgICAgICAgYXdhaXQgdGFzaygpXHJcbiAgICAgIH0gY2F0Y2gge1xyXG4gICAgICAgIC8vIFx1NEVGQlx1NTJBMVx1NTE4NVx1OTBFOFx1NURGMlx1N0VDRlx1OEJCMFx1OEZDN1x1OTUxOVx1OEJFRlx1NjVFNVx1NUZEN1x1RkYxQlx1OEZEOVx1OTFDQ1x1NTNFQVx1NEZERFx1OEJDMVx1OTYxRlx1NTIxN1x1NEUwRFx1NEUyRFx1NjVBRFxyXG4gICAgICB9XHJcbiAgICB9XHJcbiAgICBydW5uaW5nID0gZmFsc2VcclxuICAgIGNvbnN0IHdhaXRpbmcgPSB3YWl0ZXJzXHJcbiAgICB3YWl0ZXJzID0gW11cclxuICAgIGZvciAoY29uc3QgcmVzb2x2ZSBvZiB3YWl0aW5nKSByZXNvbHZlKClcclxuICB9XHJcblxyXG4gIHJldHVybiB7XHJcbiAgICBwdXNoKHRhc2spIHtcclxuICAgICAgcGVuZGluZy5wdXNoKHRhc2spXHJcbiAgICAgIHZvaWQgZHJhaW4oKVxyXG4gICAgfSxcclxuXHJcbiAgICBzaXplKCkge1xyXG4gICAgICByZXR1cm4gcGVuZGluZy5sZW5ndGggKyAocnVubmluZyA/IDEgOiAwKVxyXG4gICAgfSxcclxuXHJcbiAgICBpZGxlKCkge1xyXG4gICAgICBpZiAoIXJ1bm5pbmcgJiYgcGVuZGluZy5sZW5ndGggPT09IDApIHJldHVybiBQcm9taXNlLnJlc29sdmUoKVxyXG4gICAgICByZXR1cm4gbmV3IFByb21pc2U8dm9pZD4oKHJlc29sdmUpID0+IHtcclxuICAgICAgICB3YWl0ZXJzLnB1c2gocmVzb2x2ZSlcclxuICAgICAgfSlcclxuICAgIH0sXHJcbiAgfVxyXG59XHJcbiIsICIvLyBMdW1hIFx1MDBCNyBhZ2VudC1sb29wIFx1NzY4NFx1NkQ4OFx1NjA2Rlx1OERFRlx1NzUzMVx1RkYwOFx1NTUyNFx1OTE5Mlx1NTIyNFx1NUI5QVx1RkYwOVx1MzAwMlxuLy9cbi8vIFx1NEUwMFx1Njc2MVx1NkQ4OFx1NjA2Rlx1OEZEQlx1Njc2NVx1RkYwQ1x1NjMwOSBtYXJrZG93bi9xcS1hZ2VudC1sb29wL1x1NjVCOVx1Njg0OC5tZCBcdTc2ODRcdTk4N0FcdTVFOEZcdTUyMjRcdTVCOUFcdUZGMUFcbi8vICAgXHUyNDYwIFx1NEUzQlx1NEVCQVx1NzlDMVx1ODA0QVx1RkYxQVx1NUZDNVx1NUI5QVx1NTUyNFx1OTE5Mlx1RkYwOFx1OTg3QVx1NUUyNlx1NjI4QVx1ODQzRFx1NTcyOFx1ODMwM1x1NTZGNFx1OTFDQ1x1NzY4NCByZXBseSAvIHNlbWFudGljIFx1OEJBMlx1OTYwNVx1NEVBNFx1N0VEOSBBSSBcdTUyMjRcdTVCOUFcdUZGMDlcdUZGMUJcbi8vICAgXHUyNDYxIGtleXdvcmQgXHU4QkEyXHU5NjA1XHVGRjFBXHU3QTBCXHU1RThGXHU2NzNBXHU2OEIwXHU1NDdEXHU0RTJEXHVGRjBDXHU3NkY0XHU2M0E1XHU4OUU2XHU1M0QxXHVGRjA4XHU2NTM5XHU4QkEyXHU5NjA1XHU3MkI2XHU2MDAxICsgXHU4QkIwIGpvYiBcdThEMjZcdTY3MkNcdUZGMDlcdTU0MEVcdTU1MjRcdTkxOTJcdUZGMUJcbi8vICAgXHUyNDYyIHNlbWFudGljIC8gcmVwbHkgXHU4QkEyXHU5NjA1XHVGRjFBXHU1NTI0XHU5MTkyIEFJXHVGRjBDXHU3NTMxIEFJIFx1NTFCM1x1NUI5QVx1NjYyRlx1NTQyNlx1OEMwM1x1NzUyOCB0cmlnZ2VyU3Vic2NyaXB0aW9uXHUzMDAyXG4vLyBcdThERUZcdTc1MzFcdTY3MkNcdThFQUJcdTRFMERcdTUwNUFcdTZBMjFcdTU3OEJcdThDMDNcdTc1MjhcdUZGMENcdTUzRUFcdTYyOEEgV2FrZUNhdXNlIFx1NEVBNFx1N0VEOSBkaXNwYXRjaFx1RkYwOFx1NEUzMlx1ODg0Q1x1OTYxRlx1NTIxN1x1RkYwOVx1MzAwMlxuXG5pbXBvcnQgdHlwZSB7IEZlZWRSZWNvcmQgfSBmcm9tICcuLi9xcS1tc2ctc3RvcmUvaW5kZXguanMnXG5pbXBvcnQgdHlwZSB7IENoYXRQcm92aWRlciB9IGZyb20gJy4vcG9ydHMuanMnXG5pbXBvcnQgdHlwZSB7IEVudGl0eVN0b3JlIH0gZnJvbSAnLi9zdG9yZS5qcydcbmltcG9ydCB0eXBlIHsgQWdlbnRFdmVudEtpbmQsIFN1YnNjcmlwdGlvbiwgV2FrZUNhdXNlIH0gZnJvbSAnLi90eXBlcy5qcydcblxuLyoqIFx1OERFRlx1NzUzMVx1NEY5RFx1OEQ1Nlx1MzAwMiAqL1xuZXhwb3J0IGludGVyZmFjZSBSb3V0ZXJPcHRpb25zIHtcbiAgLyoqIFFRIFx1NjJCRFx1OEM2MVx1RkYwOFx1NTNFQVx1NzcwQiBvd25lclVpbiAvIHNlbGZVaW5cdUZGMDlcdTMwMDIgKi9cbiAgcHJvdmlkZXI6IENoYXRQcm92aWRlclxuICAvKiogXHU1QjlFXHU0RjUzXHU0RUQzXHU1RTkzXHVGRjA4XHU2N0U1XHU4QkEyXHU5NjA1XHUzMDAxXHU2NTM5XHU4OUU2XHU1M0QxXHU3MkI2XHU2MDAxXHUzMDAxXHU4QkIwXHU4RDI2XHU2NzJDXHVGRjA5XHUzMDAyICovXG4gIHN0b3JlOiBFbnRpdHlTdG9yZVxuICAvKiogXHU2NUY2XHU5NDlGXHUzMDAyICovXG4gIG5vdzogKCkgPT4gbnVtYmVyXG4gIC8qKiBcdTYyOEFcdTRFMDBcdTZCMjFcdTU1MjRcdTkxOTJcdTYzOTJcdThGREJcdTk2MUZcdTUyMTdcdUZGMDhcdTc1MzEgaW5kZXggXHU2Q0U4XHU1MTY1XHVGRjBDXHU4REVGXHU3NTMxXHU0RTBEXHU1MTczXHU1RkMzXHU1RTc2XHU1M0QxXHU1QjlFXHU3M0IwXHVGRjA5XHUzMDAyICovXG4gIGRpc3BhdGNoKHdha2U6IFdha2VDYXVzZSk6IHZvaWRcbiAgLyoqIFx1OEJCMFx1NUY1NVx1NEUwMFx1Njc2MVx1NkQzQlx1NTJBOFx1NjVFNVx1NUZEN1x1MzAwMiAqL1xuICBsb2coa2luZDogQWdlbnRFdmVudEtpbmQsIHRleHQ6IHN0cmluZyk6IHZvaWRcbn1cblxuLyoqIFx1NkQ4OFx1NjA2Rlx1OERFRlx1NzUzMVx1NTY2OFx1MzAwMiAqL1xuZXhwb3J0IGludGVyZmFjZSBSb3V0ZXIge1xuICAvKiogXHU1OTA0XHU3NDA2XHU0RTAwXHU2NzYxXHU1MjFBXHU4NDNEXHU1RTkzXHU3Njg0XHU2RDg4XHU2MDZGXHUzMDAyICovXG4gIGhhbmRsZShyZWM6IEZlZWRSZWNvcmQpOiB2b2lkXG59XG5cbi8qKlxuICogXHU1RUZBXHU0RTAwXHU0RTJBXHU2RDg4XHU2MDZGXHU4REVGXHU3NTMxXHU1NjY4XHUzMDAyXG4gKiBAcGFyYW0gb3B0aW9ucyBcdTg5QzEgUm91dGVyT3B0aW9uc1x1MzAwMlxuICogQHJldHVybnMgXHU4REVGXHU3NTMxXHU1NjY4XHU1QjlFXHU0RjhCXHUzMDAyXG4gKi9cbmV4cG9ydCBmdW5jdGlvbiBjcmVhdGVSb3V0ZXIob3B0aW9uczogUm91dGVyT3B0aW9ucyk6IFJvdXRlciB7XG4gIGNvbnN0IHsgcHJvdmlkZXIsIHN0b3JlLCBub3csIGRpc3BhdGNoLCBsb2cgfSA9IG9wdGlvbnNcblxuICByZXR1cm4ge1xuICAgIGhhbmRsZShyZWMpIHtcbiAgICAgIGlmICghc2hvdWxkSGFuZGxlKHByb3ZpZGVyLCByZWMpKSB7XG4gICAgICAgIGxvZygnc2tpcCcsIGBcdThERjNcdThGQzcgJHtyZWMuY2hhdElkfSBcdTc2ODRcdTZEODhcdTYwNkZcdUZGMDgke3JlYy5uaWNrfVx1RkYwOVx1RkYxQVx1OTc1RVx1NUI5RVx1NjVGNiAvIFx1NURGMlx1NjRBNFx1NTZERSAvIFx1NjczQVx1NTY2OFx1NEVCQVx1ODFFQVx1NURGMSAvIFx1N0E3QVx1NTE4NVx1NUJCOWApXG4gICAgICAgIHJldHVyblxuICAgICAgfVxuICAgICAgbG9nKCdtZXNzYWdlJywgYCR7cmVjLm5pY2t9KCR7cmVjLnVpZH0pIEAgJHtyZWMuY2hhdElkfVx1RkYxQSR7b25lTGluZShyZWMudGV4dCl9YClcblxuICAgICAgLyoqIFx1ODQzRFx1NTcyOFx1NjcyQ1x1Njc2MVx1NkQ4OFx1NjA2Rlx1NEUwQVx1NzY4NFx1NkQzQlx1OERDM1x1OEJBMlx1OTYwNVx1RkYwOFx1ODMwM1x1NTZGNFx1NTMzOVx1OTE0RFx1RkYwOVx1MzAwMiAqL1xuICAgICAgY29uc3Qgd2F0Y2hlcyA9IHN0b3JlLnN1YnNjcmlwdGlvbnMoKS5maWx0ZXIoKGl0ZW0pID0+IGl0ZW0uc3RhdHVzID09PSAnYWN0aXZlJyAmJiBpblNjb3BlKGl0ZW0sIHJlYykpXG4gICAgICAvLyBcdTUxNUNcdTVFOTVcdTVCODhcdTUzNkJcdTc1MUZcdTY1NDhcdTU0MEVcdTc2ODRcdThCQTJcdTk2MDVcdUZGMDhcdTUxNzNcdTgwNTRcdTRFRkJcdTUyQTFcdTVERjJcdTdFRDNcdTY3NUZcdTY1RjZcdTc2RjRcdTYzQTVcdTUxNzNcdTYzODlcdUZGMENcdTRFMERcdTUxOERcdTUzQzJcdTRFMEVcdTUyMjRcdTVCOUFcdUZGMDlcbiAgICAgIGNvbnN0IGxpdmVXYXRjaGVzOiBTdWJzY3JpcHRpb25bXSA9IFtdXG4gICAgICBmb3IgKGNvbnN0IHN1YnNjcmlwdGlvbiBvZiB3YXRjaGVzKSB7XG4gICAgICAgIGlmICghc3RvcmUuam9iRW5kZWQoc3Vic2NyaXB0aW9uLmpvYklkKSkge1xuICAgICAgICAgIGxpdmVXYXRjaGVzLnB1c2goc3Vic2NyaXB0aW9uKVxuICAgICAgICAgIGNvbnRpbnVlXG4gICAgICAgIH1cbiAgICAgICAgc3RvcmUudXBkYXRlU3Vic2NyaXB0aW9uKHN1YnNjcmlwdGlvbi5pZCwgeyBzdGF0dXM6ICdlbmRlZCcgfSlcbiAgICAgICAgbG9nKCdza2lwJywgYFx1OEJBMlx1OTYwNSAke3N1YnNjcmlwdGlvbi5pZH0gXHU3Njg0XHU1MTczXHU4MDU0XHU0RUZCXHU1MkExICR7c3Vic2NyaXB0aW9uLmpvYklkfSBcdTVERjJcdTdFRDNcdTY3NUZcdUZGMENcdTUxNzNcdTk1RURcdThCQTJcdTk2MDVgKVxuICAgICAgfVxuXG4gICAgICAvLyBcdTI0NjAgXHU0RTNCXHU0RUJBXHU3OUMxXHU4MDRBXHU1RkM1XHU1QjlBXHU1NTI0XHU5MTkyXHVGRjFCXHU5ODdBXHU2MjRCXHU1RTI2XHU0RTBBXHU5NzAwXHU4OTgxIEFJIFx1NTIyNFx1NUI5QVx1NzY4NFx1OEJBMlx1OTYwNVxuICAgICAgaWYgKGlzTWFzdGVyUHJpdmF0ZShwcm92aWRlciwgcmVjKSkge1xuICAgICAgICBjb25zdCBqdWRnZUlkcyA9IGxpdmVXYXRjaGVzLmZpbHRlcigoaXRlbSkgPT4gaXRlbS50cmlnZ2VyLnR5cGUgIT09ICdrZXl3b3JkJykubWFwKChpdGVtKSA9PiBpdGVtLmlkKVxuICAgICAgICBsb2coJ3dha2UnLCBqdWRnZUlkcy5sZW5ndGggPiAwID8gYFx1NEUzQlx1NEVCQVx1NzlDMVx1ODA0QVx1RkYwQ1x1NTUyNFx1OTE5MiBhZ2VudFx1RkYwOFx1NUY4NVx1NTIyNFx1NUI5QVx1OEJBMlx1OTYwNSAke2p1ZGdlSWRzLmpvaW4oJ1x1MzAwMScpfVx1RkYwOWAgOiAnXHU0RTNCXHU0RUJBXHU3OUMxXHU4MDRBXHVGRjBDXHU1NTI0XHU5MTkyIGFnZW50JylcbiAgICAgICAgZGlzcGF0Y2goeyBraW5kOiAnbWFzdGVyJywgcmVjLCBzdWJzY3JpcHRpb25JZHM6IGp1ZGdlSWRzIH0pXG4gICAgICAgIHJldHVyblxuICAgICAgfVxuXG4gICAgICAvLyBcdTI0NjEga2V5d29yZCBcdThCQTJcdTk2MDVcdUZGMUFcdTdBMEJcdTVFOEZcdTY3M0FcdTY4QjBcdTU0N0RcdTRFMkRcdUZGMENcdTc2RjRcdTYzQTVcdTg5RTZcdTUzRDFcbiAgICAgIGZvciAoY29uc3Qgc3Vic2NyaXB0aW9uIG9mIGxpdmVXYXRjaGVzKSB7XG4gICAgICAgIGlmIChzdWJzY3JpcHRpb24udHJpZ2dlci50eXBlICE9PSAna2V5d29yZCcpIGNvbnRpbnVlXG4gICAgICAgIGlmICgha2V5d29yZE1hdGNoZXMoc3Vic2NyaXB0aW9uLCByZWMudGV4dCkpIGNvbnRpbnVlXG4gICAgICAgIGZpcmUoc3Vic2NyaXB0aW9uKVxuICAgICAgICBsb2coJ3dha2UnLCBgXHU4QkEyXHU5NjA1ICR7c3Vic2NyaXB0aW9uLmlkfSBcdTY3M0FcdTY4QjBcdTU0N0RcdTRFMkRcdUZGMENcdTU1MjRcdTkxOTIgYWdlbnQgXHU2MjY3XHU4ODRDXHVGRjFBJHtzdWJzY3JpcHRpb24udHJpZ2dlckFjdGlvbn1gKVxuICAgICAgICBkaXNwYXRjaCh7XG4gICAgICAgICAga2luZDogJ3N1YnNjcmlwdGlvbicsXG4gICAgICAgICAgcmVjLFxuICAgICAgICAgIHN1YnNjcmlwdGlvbklkOiBzdWJzY3JpcHRpb24uaWQsXG4gICAgICAgICAgam9iSWQ6IHN1YnNjcmlwdGlvbi5qb2JJZCxcbiAgICAgICAgICB0cmlnZ2VyQWN0aW9uOiBzdWJzY3JpcHRpb24udHJpZ2dlckFjdGlvbixcbiAgICAgICAgfSlcbiAgICAgIH1cblxuICAgICAgLy8gXHUyNDYyIHNlbWFudGljIC8gcmVwbHlcdUZGMUFcdTUzRUIgQUkgXHU2NzY1XHU1MjI0XHU2NUFEXHU2NjJGXHU1NDI2XHU1NDdEXHU0RTJEXG4gICAgICBjb25zdCBqdWRnZUlkcyA9IGxpdmVXYXRjaGVzLmZpbHRlcigoaXRlbSkgPT4gaXRlbS50cmlnZ2VyLnR5cGUgIT09ICdrZXl3b3JkJykubWFwKChpdGVtKSA9PiBpdGVtLmlkKVxuICAgICAgaWYgKGp1ZGdlSWRzLmxlbmd0aCA+IDApIHtcbiAgICAgICAgbG9nKCd3YWtlJywgYFx1NTUyNFx1OTE5MiBhZ2VudCBcdTUyMjRcdTVCOUFcdThCQTJcdTk2MDUgJHtqdWRnZUlkcy5qb2luKCdcdTMwMDEnKX0gXHU2NjJGXHU1NDI2XHU1NDdEXHU0RTJEYClcbiAgICAgICAgZGlzcGF0Y2goeyBraW5kOiAnanVkZ2UnLCByZWMsIHN1YnNjcmlwdGlvbklkczoganVkZ2VJZHMgfSlcbiAgICAgIH1cbiAgICB9LFxuICB9XG5cbiAgLyoqXG4gICAqIFx1NjI4QVx1OEJBMlx1OTYwNVx1NjgwN1x1OEJCMFx1NEUzQVx1NURGMlx1ODlFNlx1NTNEMVx1RkYwQ1x1NUU3Nlx1NjI4QVx1OEZEOVx1NkIyMVx1ODlFNlx1NTNEMVx1OEJCMFx1OEZEQlx1NTE3M1x1ODA1NCBqb2IgXHU3Njg0XHU4RDI2XHU2NzJDXHUzMDAyXG4gICAqIEBwYXJhbSBzdWJzY3JpcHRpb24gXHU1NDdEXHU0RTJEXHU3Njg0XHU4QkEyXHU5NjA1XHUzMDAyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxuICAgKi9cbiAgZnVuY3Rpb24gZmlyZShzdWJzY3JpcHRpb246IFN1YnNjcmlwdGlvbik6IHZvaWQge1xuICAgIGNvbnN0IGF0ID0gbm93KClcbiAgICBzdG9yZS51cGRhdGVTdWJzY3JpcHRpb24oc3Vic2NyaXB0aW9uLmlkLCB7XG4gICAgICB0cmlnZ2VyZWRDb3VudDogc3Vic2NyaXB0aW9uLnRyaWdnZXJlZENvdW50ICsgMSxcbiAgICAgIGxhc3RUcmlnZ2VyZWRBdDogYXQsXG4gICAgICAuLi4oc3Vic2NyaXB0aW9uLm9uY2UgPyB7IHN0YXR1czogJ2VuZGVkJyBhcyBjb25zdCB9IDoge30pLFxuICAgIH0pXG4gICAgaWYgKHN1YnNjcmlwdGlvbi5qb2JJZCkge1xuICAgICAgc3RvcmUuYWRkVG9vbFJlc3VsdChzdWJzY3JpcHRpb24uam9iSWQsIHtcbiAgICAgICAgbmFtZTogJ3RyaWdnZXJTdWJzY3JpcHRpb24nLFxuICAgICAgICBwYXJhbXM6IHsgaWQ6IHN1YnNjcmlwdGlvbi5pZCB9LFxuICAgICAgICByZXR1cm5zOiB7IG9rOiB0cnVlLCB0cmlnZ2VyQWN0aW9uOiBzdWJzY3JpcHRpb24udHJpZ2dlckFjdGlvbiwgam9iSWQ6IHN1YnNjcmlwdGlvbi5qb2JJZCB9LFxuICAgICAgICBhdCxcbiAgICAgIH0pXG4gICAgfVxuICB9XG59XG5cbi8qKlxuICogXHU1MjI0XHU2NUFEXHU4RkQ5XHU2NzYxXHU2RDg4XHU2MDZGXHU2NjJGXHU1NDI2XHU1MDNDXHU1Rjk3XHU1NTI0XHU5MTkyIGFnZW50XHUzMDAyXG4gKiBAcGFyYW0gcHJvdmlkZXIgUVEgXHU2MkJEXHU4QzYxXHUzMDAyXG4gKiBAcGFyYW0gcmVjIFx1NTIxQVx1ODQzRFx1NUU5M1x1NzY4NFx1NkQ4OFx1NjA2Rlx1MzAwMlxuICogQHJldHVybnMgXHU5NzAwXHU4OTgxXHU1OTA0XHU3NDA2XHU4RkQ0XHU1NkRFIHRydWVcdTMwMDJcbiAqL1xuZnVuY3Rpb24gc2hvdWxkSGFuZGxlKHByb3ZpZGVyOiBDaGF0UHJvdmlkZXIsIHJlYzogRmVlZFJlY29yZCk6IGJvb2xlYW4ge1xuICBpZiAocmVjLnNyYyA9PT0gJ2JhY2tmaWxsJyAmJiByZWMuYmYgIT09ICdyZXN0YXJ0JyAmJiByZWMuYmYgIT09ICdyZWNvbm5lY3QnKSByZXR1cm4gZmFsc2VcbiAgaWYgKHJlYy5yZWNhbGxlZCkgcmV0dXJuIGZhbHNlXG4gIGlmIChyZWMudWlkID09PSBwcm92aWRlci5zZWxmVWluKSByZXR1cm4gZmFsc2VcbiAgcmV0dXJuIHJlYy50ZXh0LnRyaW0oKSAhPT0gJydcbn1cblxuLyoqXG4gKiBcdTUyMjRcdTY1QURcdTY2MkZcdTRFMERcdTY2MkZcdTRFM0JcdTRFQkFcdTc5QzFcdTgwNEFcdTMwMDJcbiAqIEBwYXJhbSBwcm92aWRlciBRUSBcdTYyQkRcdThDNjFcdTMwMDJcbiAqIEBwYXJhbSByZWMgXHU2RDg4XHU2MDZGXHUzMDAyXG4gKiBAcmV0dXJucyBcdTY2MkZcdTRFM0JcdTRFQkFcdTc5QzFcdTgwNEFcdThGRDRcdTU2REUgdHJ1ZVx1MzAwMlxuICovXG5mdW5jdGlvbiBpc01hc3RlclByaXZhdGUocHJvdmlkZXI6IENoYXRQcm92aWRlciwgcmVjOiBGZWVkUmVjb3JkKTogYm9vbGVhbiB7XG4gIHJldHVybiByZWMua2luZCA9PT0gJ3ByaXZhdGUnICYmIHJlYy5jaGF0SWQgPT09IGBwcml2YXRlOiR7cHJvdmlkZXIub3duZXJVaW59YFxufVxuXG4vKipcbiAqIFx1NTIyNFx1NjVBRFx1NkQ4OFx1NjA2Rlx1NjYyRlx1NTQyNlx1ODQzRFx1NTcyOFx1OEJBMlx1OTYwNVx1NzY4NFx1NzZEMVx1NTQyQ1x1ODMwM1x1NTZGNFx1OTFDQ1x1RkYwOFx1NTkxQVx1NEUyQVx1NEYxQVx1OEJERFx1NTNENlx1NUU3Nlx1OTZDNlx1RkYwOVx1MzAwMlxuICogQHBhcmFtIHN1YnNjcmlwdGlvbiBcdThCQTJcdTk2MDVcdTMwMDJcbiAqIEBwYXJhbSByZWMgXHU2RDg4XHU2MDZGXHUzMDAyXG4gKiBAcmV0dXJucyBcdTg0M0RcdTU3MjhcdTgzMDNcdTU2RjRcdTkxQ0NcdThGRDRcdTU2REUgdHJ1ZVx1MzAwMlxuICovXG5mdW5jdGlvbiBpblNjb3BlKHN1YnNjcmlwdGlvbjogU3Vic2NyaXB0aW9uLCByZWM6IEZlZWRSZWNvcmQpOiBib29sZWFuIHtcbiAgcmV0dXJuIHN1YnNjcmlwdGlvbi5zY29wZS5zb21lKChzY29wZSkgPT4ge1xuICAgIGlmIChzY29wZS5jaGF0SWQgIT09IHJlYy5jaGF0SWQpIHJldHVybiBmYWxzZVxuICAgIC8vIHNlbmRlcnMgXHU0RTNBIG51bGwgLyBcdTdBN0FcdTY1NzBcdTdFQzRcdTkwRkRcdTg4NjhcdTc5M0FcdTRFMERcdTk2NTBcdTUyMzZcdTUzRDFcdTkwMDFcdTgwMDVcbiAgICBpZiAoc2NvcGUuc2VuZGVycyA9PT0gbnVsbCB8fCBzY29wZS5zZW5kZXJzLmxlbmd0aCA9PT0gMCkgcmV0dXJuIHRydWVcbiAgICByZXR1cm4gc2NvcGUuc2VuZGVycy5pbmNsdWRlcyhyZWMudWlkKVxuICB9KVxufVxuXG4vKipcbiAqIGtleXdvcmQgXHU4OUU2XHU1M0QxXHU2NzYxXHU0RUY2XHU2NjJGXHU1NDI2XHU1NDdEXHU0RTJEXHVGRjA4a2V5d29yZHMgXHU0RTNBXHU3QTdBXHU4ODY4XHU3OTNBXHU0RUZCXHU2MTBGXHU2RDg4XHU2MDZGXHVGRjA5XHUzMDAyXG4gKiBAcGFyYW0gc3Vic2NyaXB0aW9uIFx1OEJBMlx1OTYwNVx1MzAwMlxuICogQHBhcmFtIHRleHQgXHU2RDg4XHU2MDZGXHU2NTg3XHU2NzJDXHUzMDAyXG4gKiBAcmV0dXJucyBcdTU0N0RcdTRFMkRcdThGRDRcdTU2REUgdHJ1ZVx1MzAwMlxuICovXG5mdW5jdGlvbiBrZXl3b3JkTWF0Y2hlcyhzdWJzY3JpcHRpb246IFN1YnNjcmlwdGlvbiwgdGV4dDogc3RyaW5nKTogYm9vbGVhbiB7XG4gIGlmIChzdWJzY3JpcHRpb24udHJpZ2dlci50eXBlICE9PSAna2V5d29yZCcpIHJldHVybiBmYWxzZVxuICBjb25zdCBrZXl3b3JkcyA9IHN1YnNjcmlwdGlvbi50cmlnZ2VyLmtleXdvcmRzXG4gIGlmIChrZXl3b3Jkcy5sZW5ndGggPT09IDApIHJldHVybiB0cnVlXG4gIGNvbnN0IGxvd2VyID0gdGV4dC50b0xvd2VyQ2FzZSgpXG4gIHJldHVybiBrZXl3b3Jkcy5zb21lKCh3b3JkKSA9PiBsb3dlci5pbmNsdWRlcyh3b3JkLnRvTG93ZXJDYXNlKCkpKVxufVxuXG4vKipcbiAqIFx1NjI4QVx1NTkxQVx1ODg0Q1x1NjU4N1x1NjcyQ1x1NTM4Qlx1NjIxMFx1NEUwMFx1ODg0Q1x1RkYwOFx1NjVFNVx1NUZEN1x1OTFDQ1x1NzUyOFx1RkYwOVx1MzAwMlxuICogQHBhcmFtIHRleHQgXHU1MzlGXHU1OUNCXHU2NTg3XHU2NzJDXHUzMDAyXG4gKiBAcmV0dXJucyBcdTUzNTVcdTg4NENcdTY1ODdcdTY3MkNcdTMwMDJcbiAqL1xuZnVuY3Rpb24gb25lTGluZSh0ZXh0OiBzdHJpbmcpOiBzdHJpbmcge1xuICByZXR1cm4gdGV4dC5yZXBsYWNlKC9cXHMrL2csICcgJykudHJpbSgpXG59XG4iLCAiLy8gTHVtYSBcdTAwQjcgXHU1QjlBXHU2NUY2XHU1NTI0XHU5MTkyXHU1NjY4XHVGRjFBXHU3NkVGXHU3NzQwIFNjaGVkdWxlciBcdTc2ODQgbmV4dFJ1bkF0XHVGRjBDXHU1MjMwXHU3MEI5XHU2MjhBIHRyaWdnZXJBY3Rpb24gXHU0RUE0XHU3RUQ5IGFnZW50XHUzMDAyXHJcbi8vXHJcbi8vIFx1OEJCRVx1OEJBMVx1ODk4MVx1NzBCOVx1RkYxQVxyXG4vLyAgIC0gXHU1MTY4XHU1QzQwXHU1M0VBXHU2NzA5XHU0RTAwXHU0RTJBIHNldFRpbWVvdXRcdUZGMENcdTZCQ0ZcdTZCMjEgdGljayBcdTU0MEVcdTYzMDlcdTMwMENcdTY3MDBcdThGRDFcdTc2ODQgbmV4dFJ1bkF0XHUzMDBEXHU5MUNEXHU2NUIwXHU0RTBBXHU1RjI2XHVGRjFCXHJcbi8vICAgLSBcdTY3MDBcdTk1N0ZcdTdCNDlcdTVGODVcdTY3MDlcdTRFMEFcdTk2NTBcdUZGMDhcdTlFRDhcdThCQTQgNjBzXHVGRjA5XHVGRjBDXHU3Q0ZCXHU3RURGXHU0RjExXHU3NzIwIC8gXHU2NTM5XHU2NUY2XHU5NDlGXHU1NDBFXHU2NzAwXHU1OTFBXHU0RTAwXHU0RTJBIHRpY2sgXHU1MTg1XHU3RUEwXHU2QjYzXHVGRjFCXHJcbi8vICAgLSBcdTUzRUFcdTg4NjVcdTg5RTZcdTUzRDFcdTRFMDBcdTZCMjFcdUZGMUFcdTRGMTFcdTc3MjBcdTY3MUZcdTk1RjRcdThERThcdThGQzdcdTU5MUFcdTRFMkEgY3JvbiBcdTU0NjhcdTY3MUZcdUZGMENcdTRFNUZcdTRFMERcdThGREVcdTdFRURcdTg4NjVcdThERDFcdUZGMENcdTkwN0ZcdTUxNERcdTk2RUFcdTVEMjlcdUZGMUJcclxuLy8gICAtIFx1NUI5QVx1NjVGNlx1NTY2OCB1bnJlZlx1RkYwQ1x1NEUwRFx1OTYzQlx1NTg1RVx1NUJCRlx1NEUzQlx1OEZEQlx1N0EwQlx1OTAwMFx1NTFGQVx1MzAwMlxyXG5cclxuaW1wb3J0IHR5cGUgeyBFbnRpdHlTdG9yZSB9IGZyb20gJy4vc3RvcmUuanMnXHJcbmltcG9ydCB0eXBlIHsgQWdlbnRFdmVudEtpbmQsIFdha2VDYXVzZSB9IGZyb20gJy4vdHlwZXMuanMnXHJcbmltcG9ydCB7IG5leHRDcm9uUnVuIH0gZnJvbSAnLi9jcm9uLmpzJ1xyXG5cclxuLyoqIFx1NTM1NVx1NkIyMVx1N0I0OVx1NUY4NVx1NEUwQVx1OTY1MFx1RkYxQVx1NTE1Q1x1NUU5NVx1N0NGQlx1N0VERlx1NEYxMVx1NzcyMCAvIFx1NjVGNlx1OTQ5Rlx1OEMwM1x1NjU3NFx1MzAwMiAqL1xyXG5jb25zdCBNQVhfV0FJVF9NUyA9IDYwXzAwMFxyXG5cclxuLyoqIFx1NUI5QVx1NjVGNlx1NTUyNFx1OTE5Mlx1NTY2OFx1NzY4NFx1NTIxQlx1NUVGQVx1NTNDMlx1NjU3MFx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIFNjaGVkdWxlclJ1bm5lck9wdGlvbnMge1xyXG4gIC8qKiBcdTVCOUVcdTRGNTNcdTRFRDNcdTVFOTNcdUZGMDhcdThCRkJcdTVCOUFcdTY1RjZcdTMwMDFcdTY1MzkgbmV4dFJ1bkF0XHVGRjA5XHUzMDAyICovXHJcbiAgc3RvcmU6IEVudGl0eVN0b3JlXHJcbiAgLyoqIFx1NjVGNlx1OTQ5Rlx1MzAwMiAqL1xyXG4gIG5vdzogKCkgPT4gbnVtYmVyXHJcbiAgLyoqIFx1NjI4QVx1NEUwMFx1NkIyMVx1NTUyNFx1OTE5Mlx1NjM5Mlx1OEZEQiBhZ2VudCBcdTk2MUZcdTUyMTdcdTMwMDIgKi9cclxuICBkaXNwYXRjaDogKHdha2U6IFdha2VDYXVzZSkgPT4gdm9pZFxyXG4gIC8qKiBcdTZEM0JcdTUyQThcdTY1RTVcdTVGRDdcdTMwMDIgKi9cclxuICBsb2c6IChraW5kOiBBZ2VudEV2ZW50S2luZCwgdGV4dDogc3RyaW5nKSA9PiB2b2lkXHJcbn1cclxuXHJcbi8qKiBcdTVCOUFcdTY1RjZcdTU1MjRcdTkxOTJcdTU2NjhcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBTY2hlZHVsZXJSdW5uZXIge1xyXG4gIC8qKiBcdTVGMDBcdTU5Q0JcdTc2RUZcdTY1RjZcdTk0OUZcdUZGMDhcdTkxQ0RcdTU5MERcdThDMDNcdTc1MjhcdTY1RTBcdTUyNkZcdTRGNUNcdTc1MjhcdUZGMDlcdTMwMDIgKi9cclxuICBzdGFydCgpOiB2b2lkXHJcbiAgLyoqIFx1NTA1Q1x1NkI2Mlx1NzZFRlx1NjVGNlx1OTQ5Rlx1RkYwOHJlc2V0IFx1NjVGNlx1NzUyOFx1RkYwOVx1MzAwMiAqL1xyXG4gIHN0b3AoKTogdm9pZFxyXG4gIC8qKiBcdTdBQ0JcdTUzNzNcdTY4QzBcdTY3RTVcdTRFMDBcdTZCMjFcdTUyMzBcdTY3MUZcdTVCOUFcdTY1RjZcdUZGMDhcdTZENEJcdThCRDVcdTc2RjRcdTYzQTVcdThDMDNcdTc1MjhcdUZGMENcdTRFMERcdTdCNDlcdTc3MUZcdTVCOUVcdThCQTFcdTY1RjZcdTU2NjhcdUZGMDlcdTMwMDIgKi9cclxuICB0aWNrKCk6IHZvaWRcclxuICAvKipcclxuICAgKiBcdTVCOUFcdTY1RjZcdTk2QzZcdTU0MDhcdTg4QUJcdTY1MzlcdTUyQThcdTU0MEVcdTkxQ0RcdTY1QjBcdTRFMEFcdTVGMjZcdTMwMDJcclxuICAgKiBcdTU1MjRcdTkxOTJcdThGQzdcdTdBMEJcdTRFMkRcdTc2ODRcdTVERTVcdTUxNzdcdUZGMDhzY2hlZHVsZXIgXHU1MjFCXHU1RUZBIC8gXHU1M0Q2XHU2RDg4XHUzMDAxam9iIFx1NjZGNFx1NjVCMFx1RkYwOVx1NjUzOVx1NEU4Nlx1NUI5RVx1NEY1M1x1RkYwQ1xyXG4gICAqIFx1NEY0NiB0aW1lciBcdTUzRUFcdTU3Mjggc3RhcnQgLyB0aWNrIFx1NjVGNlx1NEUwQVx1NUYyNlx1RkYwQ1x1NUZDNVx1OTg3Qlx1NTcyOFx1OEZEOVx1OTFDQ1x1ODg2NVx1NEUwMFx1NkIyMVx1RkYwQ1x1NTQyNlx1NTIxOVx1NjVCMFx1NUI5QVx1NjVGNlx1NkMzOFx1OEZEQ1x1NEUwRFx1ODlFNlx1NTNEMVx1MzAwMlxyXG4gICAqL1xyXG4gIHJlZnJlc2goKTogdm9pZFxyXG59XHJcblxyXG4vKipcclxuICogXHU1RUZBXHU0RTAwXHU0RTJBXHU1QjlBXHU2NUY2XHU1NTI0XHU5MTkyXHU1NjY4XHUzMDAyXHJcbiAqIEBwYXJhbSBvcHRpb25zIFx1ODlDMSBTY2hlZHVsZXJSdW5uZXJPcHRpb25zXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NTUyNFx1OTE5Mlx1NTY2OFx1NUI5RVx1NEY4Qlx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIGNyZWF0ZVNjaGVkdWxlclJ1bm5lcihvcHRpb25zOiBTY2hlZHVsZXJSdW5uZXJPcHRpb25zKTogU2NoZWR1bGVyUnVubmVyIHtcclxuICBjb25zdCB7IHN0b3JlLCBub3csIGRpc3BhdGNoLCBsb2cgfSA9IG9wdGlvbnNcclxuICAvKiogXHU1RjUzXHU1MjREXHU2MzAyXHU1NzI4XHU2NUY2XHU5NDlGXHU0RTBBXHU3Njg0IHRpbWVyXHVGRjFCXHU2Q0ExXHU2NzA5XHU1Rjg1XHU4OUU2XHU1M0QxXHU1QjlBXHU2NUY2XHU2NUY2XHU0RTNBIG51bGxcdTMwMDIgKi9cclxuICBsZXQgdGltZXI6IFJldHVyblR5cGU8dHlwZW9mIHNldFRpbWVvdXQ+IHwgbnVsbCA9IG51bGxcclxuICAvKiogXHU2NjJGXHU1NDI2XHU1OTA0XHU0RThFXHU4RkQwXHU4ODRDXHU3MkI2XHU2MDAxXHUzMDAyICovXHJcbiAgbGV0IHJ1bm5pbmcgPSBmYWxzZVxyXG5cclxuICAvKipcclxuICAgKiBcdTYzMDlcdTY3MDBcdThGRDFcdTc2ODQgbmV4dFJ1bkF0IFx1OTFDRFx1NjVCMFx1NEUwQVx1NUYyNlx1RkYwOFx1NjcwMFx1NTkxQVx1N0I0OSBNQVhfV0FJVF9NU1x1RkYwOVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIGFybSgpOiB2b2lkIHtcclxuICAgIGlmICh0aW1lciAhPT0gbnVsbCkge1xyXG4gICAgICBjbGVhclRpbWVvdXQodGltZXIpXHJcbiAgICAgIHRpbWVyID0gbnVsbFxyXG4gICAgfVxyXG4gICAgaWYgKCFydW5uaW5nKSByZXR1cm5cclxuXHJcbiAgICBjb25zdCBhdCA9IG5vdygpXHJcbiAgICBsZXQgbmV4dDogbnVtYmVyIHwgbnVsbCA9IG51bGxcclxuICAgIGZvciAoY29uc3Qgc2NoZWR1bGVyIG9mIHN0b3JlLnNjaGVkdWxlcnMoKSkge1xyXG4gICAgICBpZiAoc2NoZWR1bGVyLnN0YXR1cyAhPT0gJ2FjdGl2ZScgfHwgc2NoZWR1bGVyLm5leHRSdW5BdCA9PT0gbnVsbCkgY29udGludWVcclxuICAgICAgaWYgKG5leHQgPT09IG51bGwgfHwgc2NoZWR1bGVyLm5leHRSdW5BdCA8IG5leHQpIG5leHQgPSBzY2hlZHVsZXIubmV4dFJ1bkF0XHJcbiAgICB9XHJcbiAgICBpZiAobmV4dCA9PT0gbnVsbCkgcmV0dXJuXHJcblxyXG4gICAgY29uc3QgZGVsYXkgPSBNYXRoLm1pbihNYXRoLm1heChuZXh0IC0gYXQsIDApLCBNQVhfV0FJVF9NUylcclxuICAgIHRpbWVyID0gc2V0VGltZW91dCgoKSA9PiB7XHJcbiAgICAgIHRpbWVyID0gbnVsbFxyXG4gICAgICB0aWNrKClcclxuICAgIH0sIGRlbGF5KVxyXG4gICAgLy8gTm9kZSBcdTczQUZcdTU4ODNcdTkxQ0MgdW5yZWYgXHU2Mzg5XHVGRjBDXHU5MDdGXHU1MTREXHU1QjlBXHU2NUY2XHU1NjY4XHU2MjhBXHU1QkJGXHU0RTNCXHU4RkRCXHU3QTBCXHU1NDBBXHU0RjRGXHVGRjA4XHU2RDRGXHU4OUM4XHU1NjY4XHU3M0FGXHU1ODgzXHU2Q0ExXHU2NzA5XHU2QjY0XHU2NUI5XHU2Q0Q1XHVGRjA5XHJcbiAgICA7KHRpbWVyIGFzIHVua25vd24gYXMgeyB1bnJlZj86ICgpID0+IHZvaWQgfSkudW5yZWY/LigpXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTY4QzBcdTY3RTVcdTVFNzZcdTg5RTZcdTUzRDFcdTYyNDBcdTY3MDlcdTUyMzBcdTY3MUZcdTVCOUFcdTY1RjZcdUZGMENcdTcxMzZcdTU0MEVcdTkxQ0RcdTY1QjBcdTRFMEFcdTVGMjZcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiB0aWNrKCk6IHZvaWQge1xyXG4gICAgY29uc3QgYXQgPSBub3coKVxyXG4gICAgY29uc3QgZHVlID0gc3RvcmUuc2NoZWR1bGVycygpLmZpbHRlcihcclxuICAgICAgKHNjaGVkdWxlcikgPT5cclxuICAgICAgICBzY2hlZHVsZXIuc3RhdHVzID09PSAnYWN0aXZlJyAmJiBzY2hlZHVsZXIubmV4dFJ1bkF0ICE9PSBudWxsICYmIHNjaGVkdWxlci5uZXh0UnVuQXQgPD0gYXQsXHJcbiAgICApXHJcblxyXG4gICAgZm9yIChjb25zdCBzY2hlZHVsZXIgb2YgZHVlKSB7XHJcbiAgICAgIC8vIFx1NTE1Q1x1NUU5NVx1NUI4OFx1NTM2Qlx1RkYxQVx1NTE3M1x1ODA1NFx1NEVGQlx1NTJBMVx1NURGMlx1N0VEM1x1Njc1Rlx1RkYwOFx1NjIxNlx1NURGMlx1NEUwRFx1NUI1OFx1NTcyOFx1RkYwOVx1NjVGNlx1NEUwRFx1NTE4RFx1NTUyNFx1OTE5Mlx1RkYwQ1x1NzZGNFx1NjNBNVx1NjI4QVx1NUI5QVx1NjVGNlx1NjUzNlx1NjM4OVxyXG4gICAgICBpZiAoc3RvcmUuam9iRW5kZWQoc2NoZWR1bGVyLmpvYklkKSkge1xyXG4gICAgICAgIHN0b3JlLnVwZGF0ZVNjaGVkdWxlcihzY2hlZHVsZXIuaWQsIHsgc3RhdHVzOiAnZW5kZWQnLCBuZXh0UnVuQXQ6IG51bGwgfSlcclxuICAgICAgICBsb2coJ3NraXAnLCBgXHU1QjlBXHU2NUY2ICR7c2NoZWR1bGVyLmlkfSBcdTc2ODRcdTUxNzNcdTgwNTRcdTRFRkJcdTUyQTEgJHtzY2hlZHVsZXIuam9iSWR9IFx1NURGMlx1N0VEM1x1Njc1Rlx1RkYwQ1x1OERGM1x1OEZDN1x1NUU3Nlx1NTE3M1x1OTVFRGApXHJcbiAgICAgICAgY29udGludWVcclxuICAgICAgfVxyXG5cclxuICAgICAgY29uc3Qgam9iSWQgPSBzY2hlZHVsZXIuam9iSWRcclxuICAgICAgY29uc3QgaXNPbmNlID0gc2NoZWR1bGVyLnRyaWdnZXIudHlwZSA9PT0gJ29uY2UnXHJcbiAgICAgIGNvbnN0IG5leHRSdW5BdCA9XHJcbiAgICAgICAgc2NoZWR1bGVyLnRyaWdnZXIudHlwZSA9PT0gJ2Nyb24nXHJcbiAgICAgICAgICA/IG5leHRDcm9uUnVuKHNjaGVkdWxlci50cmlnZ2VyLmV4cHJlc3Npb24sIGF0LCBzY2hlZHVsZXIudHJpZ2dlci50aW1lem9uZSlcclxuICAgICAgICAgIDogbnVsbFxyXG5cclxuICAgICAgc3RvcmUudXBkYXRlU2NoZWR1bGVyKHNjaGVkdWxlci5pZCwge1xyXG4gICAgICAgIGxhc3RSdW5BdDogYXQsXHJcbiAgICAgICAgcnVuQ291bnQ6IHNjaGVkdWxlci5ydW5Db3VudCArIDEsXHJcbiAgICAgICAgbmV4dFJ1bkF0LFxyXG4gICAgICAgIC8vIFx1NEUwMFx1NkIyMVx1NjAyN1x1NUI5QVx1NjVGNlx1ODlFNlx1NTNEMVx1NTQwRVx1ODFFQVx1NTJBOFx1N0VEM1x1Njc1RlxyXG4gICAgICAgIC4uLihpc09uY2UgPyB7IHN0YXR1czogJ2VuZGVkJyBhcyBjb25zdCB9IDoge30pLFxyXG4gICAgICB9KVxyXG5cclxuICAgICAgaWYgKGpvYklkKSB7XHJcbiAgICAgICAgc3RvcmUuYWRkVG9vbFJlc3VsdChqb2JJZCwge1xyXG4gICAgICAgICAgbmFtZTogJ3NjaGVkdWxlcicsXHJcbiAgICAgICAgICBwYXJhbXM6IHsgaWQ6IHNjaGVkdWxlci5pZCB9LFxyXG4gICAgICAgICAgcmV0dXJuczogeyBvazogdHJ1ZSwgdHJpZ2dlckFjdGlvbjogc2NoZWR1bGVyLnRyaWdnZXJBY3Rpb24sIG5leHRSdW5BdCB9LFxyXG4gICAgICAgICAgYXQsXHJcbiAgICAgICAgfSlcclxuICAgICAgfVxyXG5cclxuICAgICAgbG9nKCd3YWtlJywgYFx1NUI5QVx1NjVGNiAke3NjaGVkdWxlci5pZH0gXHU1MjMwXHU3MEI5XHVGRjFBJHtzY2hlZHVsZXIudGl0bGV9XHVGRjA4XHU1MkE4XHU0RjVDXHVGRjFBJHtzY2hlZHVsZXIudHJpZ2dlckFjdGlvbn1cdUZGMDlgKVxyXG4gICAgICBkaXNwYXRjaCh7IGtpbmQ6ICdzY2hlZHVsZXInLCBzY2hlZHVsZXJJZDogc2NoZWR1bGVyLmlkLCBqb2JJZCwgdHJpZ2dlckFjdGlvbjogc2NoZWR1bGVyLnRyaWdnZXJBY3Rpb24gfSlcclxuICAgIH1cclxuXHJcbiAgICBhcm0oKVxyXG4gIH1cclxuXHJcbiAgcmV0dXJuIHtcclxuICAgIHN0YXJ0KCkge1xyXG4gICAgICBydW5uaW5nID0gdHJ1ZVxyXG4gICAgICBhcm0oKVxyXG4gICAgfSxcclxuXHJcbiAgICBzdG9wKCkge1xyXG4gICAgICBydW5uaW5nID0gZmFsc2VcclxuICAgICAgaWYgKHRpbWVyICE9PSBudWxsKSB7XHJcbiAgICAgICAgY2xlYXJUaW1lb3V0KHRpbWVyKVxyXG4gICAgICAgIHRpbWVyID0gbnVsbFxyXG4gICAgICB9XHJcbiAgICB9LFxyXG5cclxuICAgIHRpY2ssXHJcblxyXG4gICAgcmVmcmVzaCgpIHtcclxuICAgICAgYXJtKClcclxuICAgIH0sXHJcbiAgfVxyXG59XHJcbiIsICIvLyBMdW1hIFx1MDBCNyBhZ2VudC1sb29wIFx1NzY4NFx1NURFNVx1NTE3N1x1OTZDNlx1MzAwMlxuLy9cbi8vIFx1NkEyMVx1NTc4Qlx1NTNFQVx1ODBGRFx1OTAxQVx1OEZDN1x1OEZEOVx1OTFDQ1x1NzY4NFx1NURFNVx1NTE3N1x1NjUzOVx1NTNEOFx1NEUxNlx1NzU0Q1x1RkYxQVx1NjdFNVx1NEYxQVx1OEJERCAvIFx1NjdFNVx1NkQ4OFx1NjA2RiAvIFx1NUVGQVx1NEVGQlx1NTJBMSAvIFx1NTNEMVx1NkQ4OFx1NjA2RiAvIFx1OTVFRVx1NEUzQlx1NEVCQSAvXG4vLyBcdTVFRkFcdThCQTJcdTk2MDUgLyBcdTg5RTZcdTUzRDFcdThCQTJcdTk2MDUgLyBcdTVFRkFcdTVCOUFcdTY1RjZcdTMwMDJcdTZCQ0ZcdTRFMkFcdTVERTVcdTUxNzdcdTkwRkRcdThGRDRcdTU2REVcdTdFQUYgSlNPTlx1RkYwQ2xvb3AgXHU0RjFBXHU2MjhBXHU1QjgzXHU4QkIwXHU4RkRCXHU1RjUzXHU1MjREIEpvYiBcdTc2ODRcdThEMjZcdTY3MkNcdTMwMDJcbi8vIFx1NTNDMlx1NjU3MFx1NjgyMVx1OUE4Q1x1NTkzMVx1OEQyNVx1NEUwRFx1NjI5Qlx1NUYwMlx1NUUzOFx1RkYwQ1x1N0VERlx1NEUwMFx1OEZENFx1NTZERSB7IG9rOmZhbHNlLCBlcnJvciB9XHVGRjBDXHU4QkE5XHU2QTIxXHU1NzhCXHU4MUVBXHU1REYxXHU2NTM5XHU2QjYzXHUzMDAyXG5cbmltcG9ydCB0eXBlIHsgQ2hhdFByb3ZpZGVyLCBDb250YWN0LCBTZW5kVGFyZ2V0IH0gZnJvbSAnLi9wb3J0cy5qcydcbmltcG9ydCB0eXBlIHsgRW50aXR5U3RvcmUgfSBmcm9tICcuL3N0b3JlLmpzJ1xuaW1wb3J0IHR5cGUgeyBUb29sU2NoZW1hIH0gZnJvbSAnLi9sbG0uanMnXG5pbXBvcnQgdHlwZSB7IEpvYlN0YXRlLCBTY2hlZHVsZXIsIFNjaGVkdWxlclRyaWdnZXIsIFN1YnNjcmlwdGlvbiwgU3Vic2NyaXB0aW9uVHJpZ2dlciwgV2F0Y2hTY29wZSB9IGZyb20gJy4vdHlwZXMuanMnXG5pbXBvcnQgeyBERUZBVUxUX1RJTUVaT05FLCBmb3JtYXRab25lZCwgaXNWYWxpZFRpbWVab25lLCBuZXh0Q3JvblJ1biwgcGFyc2VDcm9uIH0gZnJvbSAnLi9jcm9uLmpzJ1xuXG4vKiogXHU0RTAwXHU2QjIxXHU1REU1XHU1MTc3XHU2MjY3XHU4ODRDXHU3Njg0XHU3M0FGXHU1ODgzXHUzMDAyICovXG5leHBvcnQgaW50ZXJmYWNlIFRvb2xSdW50aW1lIHtcbiAgLyoqIFFRIFx1NjJCRFx1OEM2MVx1RkYwOFx1NTNEMVx1NkQ4OFx1NjA2RiAvIFx1NjdFNVx1NEYxQVx1OEJERCAvIFx1OEJGQlx1NTM4Nlx1NTNGMlx1RkYwOVx1MzAwMiAqL1xuICBwcm92aWRlcjogQ2hhdFByb3ZpZGVyXG4gIC8qKiBcdTVCOUVcdTRGNTNcdTRFRDNcdTVFOTNcdUZGMDhcdTRFRkJcdTUyQTEgLyBcdThCQTJcdTk2MDVcdUZGMDlcdTMwMDIgKi9cbiAgc3RvcmU6IEVudGl0eVN0b3JlXG4gIC8qKiBcdTY1RjZcdTk0OUZcdTMwMDIgKi9cbiAgbm93OiAoKSA9PiBudW1iZXJcbiAgLyoqIFx1NUY1M1x1NTI0RFx1NTUyNFx1OTE5Mlx1NTE3M1x1ODA1NFx1NzY4NFx1NEVGQlx1NTJBMVx1RkYxQlx1NURFNVx1NTE3N1x1NkNBMVx1NjMwN1x1NUI5QSBqb2JJZCBcdTY1RjZcdTc1MjhcdTVCODNcdTVGNTJcdThEMjZcdTMwMDIgKi9cbiAgam9iSWQ6IHN0cmluZyB8IG51bGxcbiAgLyoqIFx1NUY1M1x1NTI0RFx1NTUyNFx1OTE5Mlx1NjI0MFx1NTcyOFx1NEYxQVx1OEJERFx1RkYxQlx1NURFNVx1NTE3N1x1NTNDMlx1NjU3MFx1N0YzQVx1NzcwMVx1NjVGNlx1NTE1Q1x1NUU5NVx1MzAwMiAqL1xuICBjaGF0SWQ6IHN0cmluZ1xufVxuXG4vKiogXHU0RTAwXHU2QjIxXHU1REU1XHU1MTc3XHU2MjY3XHU4ODRDXHU3Njg0XHU3RUQzXHU2NzlDXHUzMDAyICovXG5leHBvcnQgaW50ZXJmYWNlIFRvb2xPdXRjb21lIHtcbiAgLyoqIFx1OEZENFx1NTZERVx1N0VEOVx1NkEyMVx1NTc4Qlx1NzY4NCBKU09OXHUzMDAyICovXG4gIHJldHVybnM6IFJlY29yZDxzdHJpbmcsIHVua25vd24+XG4gIC8qKiBcdThGRDlcdTZCMjFcdThDMDNcdTc1MjhcdTVGNTJcdTVDNUVcdTc2ODQgam9iXHVGRjA4bnVsbCBcdTg4NjhcdTc5M0FcdTRFMERcdTUxNjVcdThEMjZcdUZGMDlcdTMwMDIgKi9cbiAgam9iSWQ6IHN0cmluZyB8IG51bGxcbn1cblxuLyoqIFx1N0VEOVx1NkEyMVx1NTc4Qlx1NzcwQlx1NzY4NFx1NURFNVx1NTE3N1x1NThGMFx1NjYwRVx1NTIxN1x1ODg2OFx1MzAwMiAqL1xuZXhwb3J0IGNvbnN0IFRPT0xfU0NIRU1BUzogVG9vbFNjaGVtYVtdID0gW1xuICB7XG4gICAgbmFtZTogJ3F1ZXJ5Q29udGFjdHMnLFxuICAgIGRlc2NyaXB0aW9uOlxuICAgICAgJ1x1NjdFNVx1OEJFMlx1NjczQVx1NTY2OFx1NEVCQVx1NjI0MFx1NTcyOFx1NzY4NFx1NEYxQVx1OEJERFx1RkYwOFx1N0ZBNFx1ODA0QSAvIFx1NzlDMVx1ODA0QVx1RkYwOVx1MzAwMlx1NEYyMCBjaGF0SWQgXHU2NUY2XHU1QzU1XHU1RjAwXHU4QkU1XHU3RkE0XHU2MjEwXHU1NDU4XHVGRjFCXHU0RjIwIGtleXdvcmQgXHU2NUY2XHU2MzA5XHU1NDBEXHU1QjU3XHU2MjE2IGNoYXRJZCBcdThGQzdcdTZFRTRcdTMwMDJcdTRFMERcdTc3RTVcdTkwNTMgY2hhdElkIFx1NjVGNlx1NTE0OFx1NzUyOFx1NUI4M1x1MzAwMicsXG4gICAgcGFyYW1ldGVyczoge1xuICAgICAgdHlwZTogJ29iamVjdCcsXG4gICAgICBwcm9wZXJ0aWVzOiB7XG4gICAgICAgIGNoYXRJZDogeyB0eXBlOiAnc3RyaW5nJywgZGVzY3JpcHRpb246ICdcdTg5ODFcdTVDNTVcdTVGMDBcdTYyMTBcdTU0NThcdTc2ODRcdTdGQTRcdTRGMUFcdThCREQgaWRcdUZGMENcdTRGOEJcdTU5ODIgZ3JvdXA6MzAwMDEnIH0sXG4gICAgICAgIGtleXdvcmQ6IHsgdHlwZTogJ3N0cmluZycsIGRlc2NyaXB0aW9uOiAnXHU2MzA5XHU3RkE0XHU1NDBEIC8gXHU2NjM1XHU3OUYwIC8gY2hhdElkIFx1OEZDN1x1NkVFNCcgfSxcbiAgICAgIH0sXG4gICAgICBhZGRpdGlvbmFsUHJvcGVydGllczogZmFsc2UsXG4gICAgfSxcbiAgfSxcbiAge1xuICAgIG5hbWU6ICdxdWVyeU1lc3NhZ2VzJyxcbiAgICBkZXNjcmlwdGlvbjogJ1x1OEJGQlx1NTNENlx1NjdEMFx1NEUyQVx1NEYxQVx1OEJERFx1NjcwMFx1OEZEMVx1NzY4NFx1NkQ4OFx1NjA2Rlx1MzAwMlx1NTNFRlx1NzUyOFx1NEU4RVx1Nzg2RVx1OEJBNFx1NEUwQVx1NEUwQlx1NjU4N1x1NjIxNlx1NjgzOFx1NUJGOVx1OEJBMlx1OTYwNVx1Njc2MVx1NEVGNlx1MzAwMicsXG4gICAgcGFyYW1ldGVyczoge1xuICAgICAgdHlwZTogJ29iamVjdCcsXG4gICAgICBwcm9wZXJ0aWVzOiB7XG4gICAgICAgIGNoYXRJZDogeyB0eXBlOiAnc3RyaW5nJywgZGVzY3JpcHRpb246ICdcdTRGMUFcdThCREQgaWRcdUZGMENcdTRGOEJcdTU5ODIgZ3JvdXA6MzAwMDEgXHU2MjE2IHByaXZhdGU6MTAwMDAnIH0sXG4gICAgICAgIGxpbWl0OiB7IHR5cGU6ICdudW1iZXInLCBkZXNjcmlwdGlvbjogJ1x1NTNENlx1NjcwMFx1OEZEMVx1NTkxQVx1NUMxMVx1Njc2MVx1RkYwQ1x1OUVEOFx1OEJBNCAyMFx1RkYwQ1x1NjcwMFx1NTkxQSA1MCcgfSxcbiAgICAgICAga2V5d29yZDogeyB0eXBlOiAnc3RyaW5nJywgZGVzY3JpcHRpb246ICdcdTUzRUFcdTRGRERcdTc1NTlcdTUzMDVcdTU0MkJcdThCRTVcdTUxNzNcdTk1MkVcdThCQ0RcdTc2ODRcdTZEODhcdTYwNkYnIH0sXG4gICAgICB9LFxuICAgICAgcmVxdWlyZWQ6IFsnY2hhdElkJ10sXG4gICAgICBhZGRpdGlvbmFsUHJvcGVydGllczogZmFsc2UsXG4gICAgfSxcbiAgfSxcbiAge1xuICAgIG5hbWU6ICdxdWVyeUpvYnMnLFxuICAgIGRlc2NyaXB0aW9uOiAnXHU2N0U1XHU4QkUyXHU0RUZCXHU1MkExXHU1MjE3XHU4ODY4XHVGRjFCXHU0RjIwIGlkIFx1NjVGNlx1NjdFNVx1NTM1NVx1NEUyQVx1NEVGQlx1NTJBMVx1RkYwOFx1NTQyQlx1NUI4Q1x1NjU3NFx1NURFNVx1NTE3N1x1NjI2N1x1ODg0Q1x1OEQyNlx1NjcyQ1x1RkYwOVx1MzAwMicsXG4gICAgcGFyYW1ldGVyczoge1xuICAgICAgdHlwZTogJ29iamVjdCcsXG4gICAgICBwcm9wZXJ0aWVzOiB7IGlkOiB7IHR5cGU6ICdzdHJpbmcnLCBkZXNjcmlwdGlvbjogJ1x1NEVGQlx1NTJBMSBpZFx1RkYwQ1x1NEY4Qlx1NTk4MiBqb2ItMScgfSB9LFxuICAgICAgYWRkaXRpb25hbFByb3BlcnRpZXM6IGZhbHNlLFxuICAgIH0sXG4gIH0sXG4gIHtcbiAgICBuYW1lOiAnam9iJyxcbiAgICBkZXNjcmlwdGlvbjpcbiAgICAgICdcdTUyMUJcdTVFRkFcdTYyMTZcdTY2RjRcdTY1QjBcdTRFMDBcdTRFMkFcdTk1N0ZcdTY3MUZcdTRFRkJcdTUyQTFcdTMwMDJcdTRFMERcdTRGMjAgaWQgXHU4ODY4XHU3OTNBXHU2NUIwXHU1RUZBXHVGRjA4XHU4RkQ0XHU1NkRFXHU2NUIwIGlkXHVGRjA5XHVGRjFCXHU0RjIwIGlkIFx1ODg2OFx1NzkzQVx1NjZGNFx1NjVCMFx1NjQ1OFx1ODk4MSAvIFx1NzJCNlx1NjAwMVx1N0I0OVx1NUI1N1x1NkJCNVx1MzAwMlx1NTFFMVx1NjYyRlx1OTcwMFx1ODk4MVx1OERFOFx1NTkxQVx1OEY2RVx1NjNBOFx1OEZEQlx1NzY4NFx1NEU4Qlx1RkYwQ1x1OTBGRFx1NUU5NFx1OEJFNVx1NUVGQVx1NEVGQlx1NTJBMVx1MzAwMicsXG4gICAgcGFyYW1ldGVyczoge1xuICAgICAgdHlwZTogJ29iamVjdCcsXG4gICAgICBwcm9wZXJ0aWVzOiB7XG4gICAgICAgIGlkOiB7IHR5cGU6ICdzdHJpbmcnLCBkZXNjcmlwdGlvbjogJ1x1ODk4MVx1NjZGNFx1NjVCMFx1NzY4NFx1NEVGQlx1NTJBMSBpZFx1RkYxQlx1NjVCMFx1NUVGQVx1NjVGNlx1NEUwRFx1ODk4MVx1NEYyMCcgfSxcbiAgICAgICAgbmFtZTogeyB0eXBlOiAnc3RyaW5nJywgZGVzY3JpcHRpb246ICdcdTRFRkJcdTUyQTFcdTU0MEQnIH0sXG4gICAgICAgIGRlc2NyaXB0aW9uOiB7IHR5cGU6ICdzdHJpbmcnLCBkZXNjcmlwdGlvbjogJ1x1NUI4Q1x1NjU3NFx1OTcwMFx1NkM0Mlx1NjNDRlx1OEZGMCcgfSxcbiAgICAgICAgYWJzdHJhY3Q6IHsgdHlwZTogJ3N0cmluZycsIGRlc2NyaXB0aW9uOiAnXHU1RjUzXHU1MjREXHU4RkRCXHU1QzU1XHU2NDU4XHU4OTgxXHVGRjBDXHU0RjlCXHU0RTBCXHU0RTAwXHU4RjZFXHU1RkVCXHU5MDFGXHU2M0E1XHU0RTBBJyB9LFxuICAgICAgICBzdGF0ZTogeyB0eXBlOiAnc3RyaW5nJywgZW51bTogWyduZWVkc19pbmZvJywgJ3J1bm5pbmcnLCAnZG9uZScsICdzdG9wcGVkJ10sIGRlc2NyaXB0aW9uOiAnXHU0RUZCXHU1MkExXHU3MkI2XHU2MDAxJyB9LFxuICAgICAgfSxcbiAgICAgIGFkZGl0aW9uYWxQcm9wZXJ0aWVzOiBmYWxzZSxcbiAgICB9LFxuICB9LFxuICB7XG4gICAgbmFtZTogJ3NlbmRNZXNzYWdlJyxcbiAgICBkZXNjcmlwdGlvbjogJ1x1NUY4MFx1NjMwN1x1NUI5QVx1NEYxQVx1OEJERFx1NTNEMVx1NEUwMFx1Njc2MVx1NjU4N1x1NUI1N1x1NkQ4OFx1NjA2Rlx1MzAwMlx1NEUwRFx1OTcwMFx1ODk4MVx1NTZERVx1NTkwRFx1NjVGNlx1NEUwRFx1ODk4MVx1OEMwM1x1NzUyOFx1MzAwMicsXG4gICAgcGFyYW1ldGVyczoge1xuICAgICAgdHlwZTogJ29iamVjdCcsXG4gICAgICBwcm9wZXJ0aWVzOiB7XG4gICAgICAgIHRhcmdldDoge1xuICAgICAgICAgIHR5cGU6ICdvYmplY3QnLFxuICAgICAgICAgIGRlc2NyaXB0aW9uOiAnXHU1M0QxXHU1MjMwXHU1NEVBJyxcbiAgICAgICAgICBwcm9wZXJ0aWVzOiB7XG4gICAgICAgICAgICBraW5kOiB7IHR5cGU6ICdzdHJpbmcnLCBlbnVtOiBbJ2dyb3VwJywgJ3ByaXZhdGUnXSB9LFxuICAgICAgICAgICAgY2hhdElkOiB7IHR5cGU6ICdzdHJpbmcnLCBkZXNjcmlwdGlvbjogJ1x1NEYxQVx1OEJERCBpZFx1RkYwQ1x1NEY4Qlx1NTk4MiBwcml2YXRlOjEwMDAwJyB9LFxuICAgICAgICAgIH0sXG4gICAgICAgICAgcmVxdWlyZWQ6IFsna2luZCcsICdjaGF0SWQnXSxcbiAgICAgICAgICBhZGRpdGlvbmFsUHJvcGVydGllczogZmFsc2UsXG4gICAgICAgIH0sXG4gICAgICAgIHRleHQ6IHsgdHlwZTogJ3N0cmluZycsIGRlc2NyaXB0aW9uOiAnXHU2RDg4XHU2MDZGXHU1MTg1XHU1QkI5JyB9LFxuICAgICAgfSxcbiAgICAgIHJlcXVpcmVkOiBbJ3RhcmdldCcsICd0ZXh0J10sXG4gICAgICBhZGRpdGlvbmFsUHJvcGVydGllczogZmFsc2UsXG4gICAgfSxcbiAgfSxcbiAge1xuICAgIG5hbWU6ICdhc2snLFxuICAgIGRlc2NyaXB0aW9uOlxuICAgICAgJ1x1NTQxMVx1NjdEMFx1NEVCQVx1NjNEMFx1OTVFRVx1NUU3Nlx1N0I0OVx1NUY4NVx1NTZERVx1NTkwRFx1RkYxQVx1NTNEMVx1NTFGQVx1OTVFRVx1OTg5OFx1RkYwQ1x1NTQwQ1x1NjVGNlx1NTIxQlx1NUVGQVx1NEUwMFx1NEUyQSByZXBseSBcdThCQTJcdTk2MDVcdUZGMENcdTVCRjlcdTY1QjlcdTU2REVcdTU5MERcdTU0MEVcdTgxRUFcdTUyQThcdTU1MjRcdTkxOTJcdTVFNzZcdTdFRTdcdTdFRURcdTYzQThcdThGREIgam9iXHUzMDAyXHU5NzAwXHU4OTgxXHU0RTNCXHU0RUJBXHU3ODZFXHU4QkE0XHU0RkUxXHU2MDZGXHU2NUY2XHU0RjE4XHU1MTQ4XHU3NTI4XHU1QjgzXHUzMDAyJyxcbiAgICBwYXJhbWV0ZXJzOiB7XG4gICAgICB0eXBlOiAnb2JqZWN0JyxcbiAgICAgIHByb3BlcnRpZXM6IHtcbiAgICAgICAgam9iSWQ6IHsgdHlwZTogJ3N0cmluZycsIGRlc2NyaXB0aW9uOiAnXHU1MTczXHU4MDU0XHU0RUZCXHU1MkExIGlkJyB9LFxuICAgICAgICB0YXJnZXQ6IHtcbiAgICAgICAgICB0eXBlOiAnb2JqZWN0JyxcbiAgICAgICAgICBkZXNjcmlwdGlvbjogJ1x1OTVFRVx1OEMwMScsXG4gICAgICAgICAgcHJvcGVydGllczoge1xuICAgICAgICAgICAga2luZDogeyB0eXBlOiAnc3RyaW5nJywgZW51bTogWydncm91cCcsICdwcml2YXRlJ10gfSxcbiAgICAgICAgICAgIGNoYXRJZDogeyB0eXBlOiAnc3RyaW5nJyB9LFxuICAgICAgICAgIH0sXG4gICAgICAgICAgcmVxdWlyZWQ6IFsna2luZCcsICdjaGF0SWQnXSxcbiAgICAgICAgICBhZGRpdGlvbmFsUHJvcGVydGllczogZmFsc2UsXG4gICAgICAgIH0sXG4gICAgICAgIHRleHQ6IHsgdHlwZTogJ3N0cmluZycsIGRlc2NyaXB0aW9uOiAnXHU5NUVFXHU5ODk4XHU1MTg1XHU1QkI5JyB9LFxuICAgICAgICByZXBseVNjb3BlOiB7XG4gICAgICAgICAgdHlwZTogJ29iamVjdCcsXG4gICAgICAgICAgZGVzY3JpcHRpb246ICdcdTc2RDFcdTU0MkNcdTU0RUFcdTkxQ0NcdTc2ODRcdTU2REVcdTU5MERcdUZGMUJcdTdGM0FcdTc3MDFcdTdCNDlcdTRFOEUgdGFyZ2V0JyxcbiAgICAgICAgICBwcm9wZXJ0aWVzOiB7XG4gICAgICAgICAgICBraW5kOiB7IHR5cGU6ICdzdHJpbmcnLCBlbnVtOiBbJ2dyb3VwJywgJ3ByaXZhdGUnXSB9LFxuICAgICAgICAgICAgY2hhdElkOiB7IHR5cGU6ICdzdHJpbmcnIH0sXG4gICAgICAgICAgICBzZW5kZXJzOiB7XG4gICAgICAgICAgICAgIHR5cGU6ICdhcnJheScsXG4gICAgICAgICAgICAgIGl0ZW1zOiB7IHR5cGU6ICdzdHJpbmcnIH0sXG4gICAgICAgICAgICAgIGRlc2NyaXB0aW9uOiAnXHU1M0VBXHU3NkQxXHU1NDJDXHU4RkQ5XHU0RTlCIFFRIFx1NTNGN1x1RkYxQlx1NEUwRFx1NEYyMFx1ODg2OFx1NzkzQVx1NEUwRFx1OTY1MFx1NTIzNlx1RkYwQ1x1N0E3QVx1NjU3MFx1N0VDNFx1ODg2OFx1NzkzQVx1NEVGQlx1NjEwRlx1NEVCQScsXG4gICAgICAgICAgICB9LFxuICAgICAgICAgIH0sXG4gICAgICAgICAgcmVxdWlyZWQ6IFsna2luZCcsICdjaGF0SWQnXSxcbiAgICAgICAgICBhZGRpdGlvbmFsUHJvcGVydGllczogZmFsc2UsXG4gICAgICAgIH0sXG4gICAgICB9LFxuICAgICAgcmVxdWlyZWQ6IFsnam9iSWQnLCAndGFyZ2V0JywgJ3RleHQnXSxcbiAgICAgIGFkZGl0aW9uYWxQcm9wZXJ0aWVzOiBmYWxzZSxcbiAgICB9LFxuICB9LFxuICB7XG4gICAgbmFtZTogJ3N1YnNjcmlwdGlvbicsXG4gICAgZGVzY3JpcHRpb246XG4gICAgICAnXHU1MjFCXHU1RUZBIC8gXHU2N0U1XHU4QkUyIC8gXHU1M0Q2XHU2RDg4XHU4QkEyXHU5NjA1XHUzMDAyXHU0RTBEXHU0RjIwIGlkIFx1ODg2OFx1NzkzQVx1NjVCMFx1NUVGQVx1RkYxQlx1NEYyMCBpZCBcdTg4NjhcdTc5M0FcdTY3RTVcdThCRTJcdUZGMENcdTRGMjAgaWQgKyBzdGF0dXM9ZW5kZWQgXHU4ODY4XHU3OTNBXHU1M0Q2XHU2RDg4XHUzMDAyXHU4QkEyXHU5NjA1XHU3NTI4XHU0RThFXHU3NkVGXHU0RjRGXHU2N0QwXHU0RTJBXHU0RjFBXHU4QkREXHU3Njg0XHU1NDBFXHU3RUVEXHU2RDg4XHU2MDZGXHVGRjFBa2V5d29yZCBcdTc1MzFcdTdBMEJcdTVFOEZcdTY3M0FcdTY4QjBcdTUzMzlcdTkxNERcdUZGMDhrZXl3b3JkcyBcdTRFM0FcdTdBN0FcdTg4NjhcdTc5M0FcdTRFRkJcdTYxMEZcdTZEODhcdTYwNkZcdUZGMDlcdUZGMUJzZW1hbnRpYyAvIHJlcGx5IFx1NzUzMVx1NEY2MFx1NTcyOFx1NjUzNlx1NTIzMFx1NkQ4OFx1NjA2Rlx1NjVGNlx1NTIyNFx1NjVBRFx1NjYyRlx1NTQyNlx1NTQ3RFx1NEUyRFx1MzAwMicsXG4gICAgcGFyYW1ldGVyczoge1xuICAgICAgdHlwZTogJ29iamVjdCcsXG4gICAgICBwcm9wZXJ0aWVzOiB7XG4gICAgICAgIGlkOiB7IHR5cGU6ICdzdHJpbmcnLCBkZXNjcmlwdGlvbjogJ1x1ODk4MVx1NjdFNVx1OEJFMiAvIFx1NTNENlx1NkQ4OFx1NzY4NFx1OEJBMlx1OTYwNSBpZFx1RkYxQlx1NjVCMFx1NUVGQVx1NjVGNlx1NEUwRFx1ODk4MVx1NEYyMCcgfSxcbiAgICAgICAgc3RhdHVzOiB7IHR5cGU6ICdzdHJpbmcnLCBlbnVtOiBbJ2VuZGVkJ10sIGRlc2NyaXB0aW9uOiAnXHU0RjIwIGVuZGVkIFx1ODg2OFx1NzkzQVx1NTNENlx1NkQ4OFx1OEJFNVx1OEJBMlx1OTYwNScgfSxcbiAgICAgICAgdGl0bGU6IHsgdHlwZTogJ3N0cmluZycsIGRlc2NyaXB0aW9uOiAnXHU0RTAwXHU1M0U1XHU4QkREXHU2ODA3XHU5ODk4XHVGRjBDXHU4QkY0XHU2NjBFXHU1NzI4XHU3QjQ5XHU0RUMwXHU0RTQ4JyB9LFxuICAgICAgICBqb2JJZDogeyB0eXBlOiAnc3RyaW5nJywgZGVzY3JpcHRpb246ICdcdTUxNzNcdTgwNTRcdTRFRkJcdTUyQTEgaWRcdUZGMUJcdTdGM0FcdTc3MDFcdTc1MjhcdTVGNTNcdTUyNERcdTRFRkJcdTUyQTEnIH0sXG4gICAgICAgIHNjb3BlOiB7XG4gICAgICAgICAgdHlwZTogJ2FycmF5JyxcbiAgICAgICAgICBkZXNjcmlwdGlvbjogJ1x1NzZEMVx1NTQyQ1x1ODMwM1x1NTZGNFx1RkYwOFx1NTkxQVx1NEUyQVx1NEYxQVx1OEJERFx1NTNENlx1NUU3Nlx1OTZDNlx1RkYwOScsXG4gICAgICAgICAgaXRlbXM6IHtcbiAgICAgICAgICAgIHR5cGU6ICdvYmplY3QnLFxuICAgICAgICAgICAgcHJvcGVydGllczoge1xuICAgICAgICAgICAgICBraW5kOiB7IHR5cGU6ICdzdHJpbmcnLCBlbnVtOiBbJ2dyb3VwJywgJ3ByaXZhdGUnXSB9LFxuICAgICAgICAgICAgICBjaGF0SWQ6IHsgdHlwZTogJ3N0cmluZycgfSxcbiAgICAgICAgICAgICAgc2VuZGVyczoge1xuICAgICAgICAgICAgICAgIHR5cGU6ICdhcnJheScsXG4gICAgICAgICAgICAgICAgaXRlbXM6IHsgdHlwZTogJ3N0cmluZycgfSxcbiAgICAgICAgICAgICAgICBkZXNjcmlwdGlvbjogJ1x1NTNFQVx1NzZEMVx1NTQyQ1x1OEZEOVx1NEU5QiBRUSBcdTUzRjdcdUZGMUJcdTRFMERcdTRGMjBcdTg4NjhcdTc5M0FcdTRFMERcdTk2NTBcdTUyMzZcdUZGMENcdTdBN0FcdTY1NzBcdTdFQzRcdTg4NjhcdTc5M0FcdTRFRkJcdTYxMEZcdTRFQkEnLFxuICAgICAgICAgICAgICB9LFxuICAgICAgICAgICAgfSxcbiAgICAgICAgICAgIHJlcXVpcmVkOiBbJ2tpbmQnLCAnY2hhdElkJ10sXG4gICAgICAgICAgICBhZGRpdGlvbmFsUHJvcGVydGllczogZmFsc2UsXG4gICAgICAgICAgfSxcbiAgICAgICAgfSxcbiAgICAgICAgdHJpZ2dlcjoge1xuICAgICAgICAgIHR5cGU6ICdvYmplY3QnLFxuICAgICAgICAgIGRlc2NyaXB0aW9uOiAnXHU4OUU2XHU1M0QxXHU2NzYxXHU0RUY2JyxcbiAgICAgICAgICBwcm9wZXJ0aWVzOiB7XG4gICAgICAgICAgICB0eXBlOiB7IHR5cGU6ICdzdHJpbmcnLCBlbnVtOiBbJ2tleXdvcmQnLCAnc2VtYW50aWMnLCAncmVwbHknXSB9LFxuICAgICAgICAgICAga2V5d29yZHM6IHsgdHlwZTogJ2FycmF5JywgaXRlbXM6IHsgdHlwZTogJ3N0cmluZycgfSwgZGVzY3JpcHRpb246ICd0eXBlPWtleXdvcmQgXHU2NUY2XHU0RjdGXHU3NTI4JyB9LFxuICAgICAgICAgICAgaW5zdHJ1Y3Rpb246IHsgdHlwZTogJ3N0cmluZycsIGRlc2NyaXB0aW9uOiAndHlwZT1zZW1hbnRpYy9yZXBseSBcdTY1RjZcdTRGN0ZcdTc1MjhcdUZGMUFcdThGRDlcdTY3NjFcdTZEODhcdTYwNkZcdTY2MkZcdTU0MjZcdTZFRTFcdThEQjNcdThCRTVcdTY3NjFcdTRFRjYnIH0sXG4gICAgICAgICAgICBtaWQ6IHsgdHlwZTogJ3N0cmluZycsIGRlc2NyaXB0aW9uOiAndHlwZT1yZXBseSBcdTY1RjZcdTRGN0ZcdTc1MjhcdUZGMUFcdTU2REVcdTU5MERcdTU0RUFcdTY3NjFcdTZEODhcdTYwNkYnIH0sXG4gICAgICAgICAgfSxcbiAgICAgICAgICByZXF1aXJlZDogWyd0eXBlJ10sXG4gICAgICAgICAgYWRkaXRpb25hbFByb3BlcnRpZXM6IGZhbHNlLFxuICAgICAgICB9LFxuICAgICAgICBvbmNlOiB7IHR5cGU6ICdib29sZWFuJywgZGVzY3JpcHRpb246ICdcdTUzRUFcdTg5RTZcdTUzRDFcdTRFMDBcdTZCMjFcdUZGMUZcdTlFRDhcdThCQTQgZmFsc2UnIH0sXG4gICAgICAgIHRyaWdnZXJBY3Rpb246IHsgdHlwZTogJ3N0cmluZycsIGRlc2NyaXB0aW9uOiAnXHU1NDdEXHU0RTJEXHU1NDBFXHU0RUE0XHU3RUQ5IGFnZW50IFx1NzY4NFx1NEUwQlx1NEUwMFx1NkI2NVx1NjMwN1x1NEVFNFx1RkYwQ1x1NEY4Qlx1NTk4Mlx1MzAwQ1x1OTAxQVx1NzdFNSBtYXN0ZXJcdTMwMEQnIH0sXG4gICAgICB9LFxuICAgICAgYWRkaXRpb25hbFByb3BlcnRpZXM6IGZhbHNlLFxuICAgIH0sXG4gIH0sXG4gIHtcbiAgICBuYW1lOiAndHJpZ2dlclN1YnNjcmlwdGlvbicsXG4gICAgZGVzY3JpcHRpb246ICdcdTYyOEFcdTRFMDBcdTRFMkFcdThCQTJcdTk2MDVcdTY4MDdcdThCQjBcdTRFM0FcdTVERjJcdTg5RTZcdTUzRDFcdUZGMENcdTVFNzZcdTUzRDZcdTU2REVcdTVCODNcdTc2ODQgdHJpZ2dlckFjdGlvblx1MzAwMlx1NEVDNVx1NUY1M1x1NUY1M1x1NTI0RFx1NkQ4OFx1NjA2Rlx1Nzg2RVx1NUI5RVx1NkVFMVx1OERCM1x1OEJBMlx1OTYwNVx1Njc2MVx1NEVGNlx1NjVGNlx1OEMwM1x1NzUyOFx1MzAwMicsXG4gICAgcGFyYW1ldGVyczoge1xuICAgICAgdHlwZTogJ29iamVjdCcsXG4gICAgICBwcm9wZXJ0aWVzOiB7IGlkOiB7IHR5cGU6ICdzdHJpbmcnLCBkZXNjcmlwdGlvbjogJ1x1OEJBMlx1OTYwNSBpZCcgfSB9LFxuICAgICAgcmVxdWlyZWQ6IFsnaWQnXSxcbiAgICAgIGFkZGl0aW9uYWxQcm9wZXJ0aWVzOiBmYWxzZSxcbiAgICB9LFxuICB9LFxuICB7XG4gICAgbmFtZTogJ3NjaGVkdWxlcicsXG4gICAgZGVzY3JpcHRpb246XG4gICAgICAnXHU1MjFCXHU1RUZBIC8gXHU2N0U1XHU4QkUyIC8gXHU1M0Q2XHU2RDg4XHU1QjlBXHU2NUY2XHU1NTI0XHU5MTkyXHUzMDAyXHU0RTBEXHU0RjIwIGlkIFx1ODg2OFx1NzkzQVx1NjVCMFx1NUVGQVx1RkYxQlx1NEYyMCBpZCBcdTg4NjhcdTc5M0FcdTY3RTVcdThCRTJcdUZGMENcdTRGMjAgaWQgKyBzdGF0dXM9ZW5kZWQgXHU4ODY4XHU3OTNBXHU1M0Q2XHU2RDg4XHUzMDAyb25jZSBcdTc1MjhcdTdFRERcdTVCRjlcdTZCRUJcdTc5RDJcdTY1RjZcdTk1RjRcdTYyMzNcdUZGMUJjcm9uIFx1NzUyOCA1IFx1NkJCNVx1ODg2OFx1OEZCRVx1NUYwRlx1RkYwOFx1NTIwNiBcdTY1RjYgXHU2NUU1IFx1NjcwOCBcdTU0NjhcdUZGMDlcdUZGMENcdTYzMDkgQXNpYS9TaGFuZ2hhaVx1MzAwMlx1OEZENFx1NTZERVx1NTAzQ1x1OTFDQ1x1NzY4NCBuZXh0UnVuQXQgLyBuZXh0UnVuQXRMb2NhbCBcdTc1MjhcdTRFOEVcdTY4MzhcdTVCRjlcdTY1RjZcdTk1RjRcdTY2MkZcdTU0MjZcdTYzNjJcdTdCOTdcdTZCNjNcdTc4NkVcdTMwMDInLFxuICAgIHBhcmFtZXRlcnM6IHtcbiAgICAgIHR5cGU6ICdvYmplY3QnLFxuICAgICAgcHJvcGVydGllczoge1xuICAgICAgICBpZDogeyB0eXBlOiAnc3RyaW5nJywgZGVzY3JpcHRpb246ICdcdTg5ODFcdTY3RTVcdThCRTIgLyBcdTUzRDZcdTZEODhcdTc2ODRcdTVCOUFcdTY1RjYgaWRcdUZGMUJcdTY1QjBcdTVFRkFcdTY1RjZcdTRFMERcdTg5ODFcdTRGMjAnIH0sXG4gICAgICAgIHN0YXR1czogeyB0eXBlOiAnc3RyaW5nJywgZW51bTogWydlbmRlZCddLCBkZXNjcmlwdGlvbjogJ1x1NEYyMCBlbmRlZCBcdTg4NjhcdTc5M0FcdTUzRDZcdTZEODhcdThCRTVcdTVCOUFcdTY1RjYnIH0sXG4gICAgICAgIHRpdGxlOiB7IHR5cGU6ICdzdHJpbmcnLCBkZXNjcmlwdGlvbjogJ1x1NEUwMFx1NTNFNVx1OEJERFx1NjgwN1x1OTg5OFx1RkYwQ1x1OEJGNFx1NjYwRVx1OEZEOVx1NEUyQVx1NUI5QVx1NjVGNlx1NTcyOFx1N0I0OVx1NEVDMFx1NEU0OCcgfSxcbiAgICAgICAgam9iSWQ6IHsgdHlwZTogJ3N0cmluZycsIGRlc2NyaXB0aW9uOiAnXHU1MTczXHU4MDU0XHU0RUZCXHU1MkExIGlkXHVGRjFCXHU3RjNBXHU3NzAxXHU3NTI4XHU1RjUzXHU1MjREXHU0RUZCXHU1MkExJyB9LFxuICAgICAgICB0cmlnZ2VyOiB7XG4gICAgICAgICAgdHlwZTogJ29iamVjdCcsXG4gICAgICAgICAgZGVzY3JpcHRpb246ICdcdTg5RTZcdTUzRDFcdTY3NjFcdTRFRjYnLFxuICAgICAgICAgIHByb3BlcnRpZXM6IHtcbiAgICAgICAgICAgIHR5cGU6IHsgdHlwZTogJ3N0cmluZycsIGVudW06IFsnb25jZScsICdjcm9uJ10gfSxcbiAgICAgICAgICAgIGF0OiB7IHR5cGU6ICdudW1iZXInLCBkZXNjcmlwdGlvbjogJ3R5cGU9b25jZVx1RkYxQVx1ODlFNlx1NTNEMVx1NjVGNlx1OTVGNFx1RkYwOFx1NkJFQlx1NzlEMlx1NjVGNlx1OTVGNFx1NjIzM1x1RkYwQ1x1NUZDNVx1OTg3Qlx1NTcyOFx1NjcyQVx1Njc2NVx1RkYwOScgfSxcbiAgICAgICAgICAgIGV4cHJlc3Npb246IHsgdHlwZTogJ3N0cmluZycsIGRlc2NyaXB0aW9uOiAndHlwZT1jcm9uXHVGRjFBNSBcdTZCQjVcdTg4NjhcdThGQkVcdTVGMEZcdUZGMENcdTRGOEJcdTU5ODIgXCIwIDkgKiAqIDEtNVwiJyB9LFxuICAgICAgICAgICAgdGltZXpvbmU6IHsgdHlwZTogJ3N0cmluZycsIGRlc2NyaXB0aW9uOiAndHlwZT1jcm9uXHVGRjFBSUFOQSBcdTY1RjZcdTUzM0FcdUZGMENcdTdGM0FcdTc3MDEgQXNpYS9TaGFuZ2hhaScgfSxcbiAgICAgICAgICB9LFxuICAgICAgICAgIHJlcXVpcmVkOiBbJ3R5cGUnXSxcbiAgICAgICAgICBhZGRpdGlvbmFsUHJvcGVydGllczogZmFsc2UsXG4gICAgICAgIH0sXG4gICAgICAgIHRyaWdnZXJBY3Rpb246IHsgdHlwZTogJ3N0cmluZycsIGRlc2NyaXB0aW9uOiAnXHU1MjMwXHU3MEI5XHU1NDBFXHU0RUE0XHU3RUQ5IGFnZW50IFx1NzY4NFx1NEUwQlx1NEUwMFx1NkI2NVx1NjMwN1x1NEVFNFx1RkYwQ1x1NEY4Qlx1NTk4Mlx1MzAwQ1x1NjNEMFx1OTE5MiBtYXN0ZXJcdTMwMEQnIH0sXG4gICAgICB9LFxuICAgICAgYWRkaXRpb25hbFByb3BlcnRpZXM6IGZhbHNlLFxuICAgIH0sXG4gIH0sXG5dXG5cbi8qKlxuICogXHU2MjY3XHU4ODRDXHU0RTAwXHU0RTJBXHU1REU1XHU1MTc3XHUzMDAyXG4gKiBAcGFyYW0gbmFtZSBcdTVERTVcdTUxNzdcdTU0MERcdUZGMDhcdTRFMEUgVE9PTF9TQ0hFTUFTIFx1NUJGOVx1NUU5NFx1RkYwOVx1MzAwMlxuICogQHBhcmFtIGFyZ3MgXHU2QTIxXHU1NzhCXHU3RUQ5XHU3Njg0XHU1M0MyXHU2NTcwXHUzMDAyXG4gKiBAcGFyYW0gcnVudGltZSBcdTYyNjdcdTg4NENcdTczQUZcdTU4ODNcdTMwMDJcbiAqIEByZXR1cm5zIFx1OEZENFx1NTZERVx1N0VEOVx1NkEyMVx1NTc4Qlx1NzY4NCBKU09OICsgXHU1RjUyXHU1QzVFXHU0RUZCXHU1MkExXHUzMDAyXG4gKi9cbmV4cG9ydCBhc3luYyBmdW5jdGlvbiBydW5Ub29sKG5hbWU6IHN0cmluZywgYXJnczogUmVjb3JkPHN0cmluZywgdW5rbm93bj4sIHJ1bnRpbWU6IFRvb2xSdW50aW1lKTogUHJvbWlzZTxUb29sT3V0Y29tZT4ge1xuICBzd2l0Y2ggKG5hbWUpIHtcbiAgICBjYXNlICdxdWVyeUNvbnRhY3RzJzpcbiAgICAgIHJldHVybiBxdWVyeUNvbnRhY3RzKGFyZ3MsIHJ1bnRpbWUpXG4gICAgY2FzZSAncXVlcnlNZXNzYWdlcyc6XG4gICAgICByZXR1cm4gcXVlcnlNZXNzYWdlcyhhcmdzLCBydW50aW1lKVxuICAgIGNhc2UgJ3F1ZXJ5Sm9icyc6XG4gICAgICByZXR1cm4gcXVlcnlKb2JzKGFyZ3MsIHJ1bnRpbWUpXG4gICAgY2FzZSAnam9iJzpcbiAgICAgIHJldHVybiB1cHNlcnRKb2IoYXJncywgcnVudGltZSlcbiAgICBjYXNlICdzZW5kTWVzc2FnZSc6XG4gICAgICByZXR1cm4gc2VuZE1lc3NhZ2UoYXJncywgcnVudGltZSlcbiAgICBjYXNlICdhc2snOlxuICAgICAgcmV0dXJuIGFzayhhcmdzLCBydW50aW1lKVxuICAgIGNhc2UgJ3N1YnNjcmlwdGlvbic6XG4gICAgICByZXR1cm4gdXBzZXJ0U3Vic2NyaXB0aW9uKGFyZ3MsIHJ1bnRpbWUpXG4gICAgY2FzZSAndHJpZ2dlclN1YnNjcmlwdGlvbic6XG4gICAgICByZXR1cm4gdHJpZ2dlclN1YnNjcmlwdGlvbihhcmdzLCBydW50aW1lKVxuICAgIGNhc2UgJ3NjaGVkdWxlcic6XG4gICAgICByZXR1cm4gdXBzZXJ0U2NoZWR1bGVyKGFyZ3MsIHJ1bnRpbWUpXG4gICAgZGVmYXVsdDpcbiAgICAgIHJldHVybiBmYWlsKGBcdTY3MkFcdTc3RTVcdTVERTVcdTUxNzdcdUZGMUEke25hbWV9YClcbiAgfVxufVxuXG4vKipcbiAqIFx1NjdFNVx1NEYxQVx1OEJERCAvIFx1N0ZBNFx1NjIxMFx1NTQ1OFx1MzAwMlxuICogQHBhcmFtIGFyZ3MgXHU4OUMxIFRPT0xfU0NIRU1BU1x1MzAwMlxuICogQHBhcmFtIHJ1bnRpbWUgXHU2MjY3XHU4ODRDXHU3M0FGXHU1ODgzXHUzMDAyXG4gKiBAcmV0dXJucyBcdTRGMUFcdThCRERcdTYyMTZcdTYyMTBcdTU0NThcdTUyMTdcdTg4NjhcdTMwMDJcbiAqL1xuYXN5bmMgZnVuY3Rpb24gcXVlcnlDb250YWN0cyhhcmdzOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiwgcnVudGltZTogVG9vbFJ1bnRpbWUpOiBQcm9taXNlPFRvb2xPdXRjb21lPiB7XG4gIGNvbnN0IGNoYXRJZCA9IGFzVGV4dChhcmdzLmNoYXRJZClcbiAgaWYgKGNoYXRJZCkge1xuICAgIGNvbnN0IG1lbWJlcnMgPSBhd2FpdCBydW50aW1lLnByb3ZpZGVyLmxpc3RNZW1iZXJzKGNoYXRJZClcbiAgICBpZiAoIW1lbWJlcnMpIHJldHVybiBmYWlsKGBcdTRFMERcdTY2MkZcdTdGQTRcdTRGMUFcdThCRERcdTYyMTZcdTRFMERcdTVCNThcdTU3MjhcdUZGMUEke2NoYXRJZH1gKVxuICAgIHJldHVybiBvayh7IGNoYXRJZCwgbWVtYmVyczogbWVtYmVycy5tYXAoY29udGFjdFZpZXcpIH0pXG4gIH1cbiAgY29uc3Qga2V5d29yZCA9IGFzVGV4dChhcmdzLmtleXdvcmQpLnRvTG93ZXJDYXNlKClcbiAgY29uc3QgY2hhdHMgPSBydW50aW1lLnByb3ZpZGVyXG4gICAgLmxpc3RDb250YWN0cygpXG4gICAgLmZpbHRlcigoY29udGFjdCkgPT4gIWtleXdvcmQgfHwgY29udGFjdC5uYW1lLnRvTG93ZXJDYXNlKCkuaW5jbHVkZXMoa2V5d29yZCkgfHwgY29udGFjdC5jaGF0SWQudG9Mb3dlckNhc2UoKS5pbmNsdWRlcyhrZXl3b3JkKSlcbiAgcmV0dXJuIG9rKHsgY2hhdHM6IGNoYXRzLm1hcChjb250YWN0VmlldykgfSlcbn1cblxuLyoqXG4gKiBcdThCRkJcdTRGMUFcdThCRERcdTUzODZcdTUzRjJcdTMwMDJcbiAqIEBwYXJhbSBhcmdzIFx1ODlDMSBUT09MX1NDSEVNQVNcdTMwMDJcbiAqIEBwYXJhbSBydW50aW1lIFx1NjI2N1x1ODg0Q1x1NzNBRlx1NTg4M1x1MzAwMlxuICogQHJldHVybnMgXHU2RDg4XHU2MDZGXHU1MjE3XHU4ODY4XHVGRjA4XHU1REYyXHU4MTMxXHU1M0JCXHU1MTg1XHU5MEU4XHU1QjU3XHU2QkI1XHVGRjA5XHUzMDAyXG4gKi9cbmZ1bmN0aW9uIHF1ZXJ5TWVzc2FnZXMoYXJnczogUmVjb3JkPHN0cmluZywgdW5rbm93bj4sIHJ1bnRpbWU6IFRvb2xSdW50aW1lKTogVG9vbE91dGNvbWUge1xuICBjb25zdCBjaGF0SWQgPSBhc1RleHQoYXJncy5jaGF0SWQpXG4gIGlmICghY2hhdElkKSByZXR1cm4gZmFpbCgnY2hhdElkIFx1NEUwRFx1ODBGRFx1NEUzQVx1N0E3QScpXG4gIGNvbnN0IGxpbWl0ID0gY2xhbXBOdW1iZXIoYXJncy5saW1pdCwgMjAsIDEsIDUwKVxuICBjb25zdCBrZXl3b3JkID0gYXNUZXh0KGFyZ3Mua2V5d29yZClcbiAgY29uc3QgcmVjb3JkcyA9IHJ1bnRpbWUucHJvdmlkZXJcbiAgICAucmVhZE1lc3NhZ2VzKGNoYXRJZCwgbGltaXQpXG4gICAgLmZpbHRlcigocmVjb3JkKSA9PiAha2V5d29yZCB8fCByZWNvcmQudGV4dC5pbmNsdWRlcyhrZXl3b3JkKSlcbiAgcmV0dXJuIG9rKHtcbiAgICBjaGF0SWQsXG4gICAgbWVzc2FnZXM6IHJlY29yZHMubWFwKChyZWNvcmQpID0+ICh7XG4gICAgICBhdDogcmVjb3JkLmF0LFxuICAgICAgdWlkOiByZWNvcmQudWlkLFxuICAgICAgbmljazogcmVjb3JkLm5pY2ssXG4gICAgICByb2xlOiByZWNvcmQucm9sZSxcbiAgICAgIHRleHQ6IHJlY29yZC5yZWNhbGxlZCA/ICdcdUZGMDhcdTVERjJcdTY0QTRcdTU2REVcdUZGMDknIDogcmVjb3JkLnRleHQsXG4gICAgICBhdEJvdDogcmVjb3JkLmF0Qm90LFxuICAgIH0pKSxcbiAgfSlcbn1cblxuLyoqXG4gKiBcdTY3RTVcdTRFRkJcdTUyQTFcdTMwMDJcbiAqIEBwYXJhbSBhcmdzIFx1ODlDMSBUT09MX1NDSEVNQVNcdTMwMDJcbiAqIEBwYXJhbSBydW50aW1lIFx1NjI2N1x1ODg0Q1x1NzNBRlx1NTg4M1x1MzAwMlxuICogQHJldHVybnMgXHU0RUZCXHU1MkExXHU1MjE3XHU4ODY4XHU2MjE2XHU1MzU1XHU0RTJBXHU0RUZCXHU1MkExXHUzMDAyXG4gKi9cbmZ1bmN0aW9uIHF1ZXJ5Sm9icyhhcmdzOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiwgcnVudGltZTogVG9vbFJ1bnRpbWUpOiBUb29sT3V0Y29tZSB7XG4gIGNvbnN0IGlkID0gYXNUZXh0KGFyZ3MuaWQpXG4gIGlmIChpZCkge1xuICAgIGNvbnN0IGpvYiA9IHJ1bnRpbWUuc3RvcmUuam9iKGlkKVxuICAgIHJldHVybiBqb2IgPyBvayh7IGpvYiB9KSA6IGZhaWwoYFx1NEVGQlx1NTJBMVx1NEUwRFx1NUI1OFx1NTcyOFx1RkYxQSR7aWR9YClcbiAgfVxuICByZXR1cm4gb2soeyBqb2JzOiBydW50aW1lLnN0b3JlLmpvYnMoKSB9KVxufVxuXG4vKipcbiAqIFx1NjVCMFx1NUVGQVx1NjIxNlx1NjZGNFx1NjVCMFx1NEVGQlx1NTJBMVx1MzAwMlxuICogQHBhcmFtIGFyZ3MgXHU4OUMxIFRPT0xfU0NIRU1BU1x1MzAwMlxuICogQHBhcmFtIHJ1bnRpbWUgXHU2MjY3XHU4ODRDXHU3M0FGXHU1ODgzXHUzMDAyXG4gKiBAcmV0dXJucyBcdTRFRkJcdTUyQTEgaWRcdTMwMDJcbiAqL1xuZnVuY3Rpb24gdXBzZXJ0Sm9iKGFyZ3M6IFJlY29yZDxzdHJpbmcsIHVua25vd24+LCBydW50aW1lOiBUb29sUnVudGltZSk6IFRvb2xPdXRjb21lIHtcbiAgY29uc3QgaWQgPSBhc1RleHQoYXJncy5pZClcbiAgY29uc3Qgc3RhdGUgPSBhc0pvYlN0YXRlKGFyZ3Muc3RhdGUpXG4gIGlmIChhcmdzLnN0YXRlICE9PSB1bmRlZmluZWQgJiYgIXN0YXRlKSByZXR1cm4gZmFpbChgc3RhdGUgXHU1M0VBXHU4MEZEXHU2NjJGIG5lZWRzX2luZm8gLyBydW5uaW5nIC8gZG9uZSAvIHN0b3BwZWRgKVxuXG4gIGlmIChpZCkge1xuICAgIGNvbnN0IHVwZGF0ZWQgPSBydW50aW1lLnN0b3JlLnVwZGF0ZUpvYihpZCwge1xuICAgICAgbmFtZTogYXNUZXh0KGFyZ3MubmFtZSkgfHwgdW5kZWZpbmVkLFxuICAgICAgZGVzY3JpcHRpb246IGFyZ3MuZGVzY3JpcHRpb24gPT09IHVuZGVmaW5lZCA/IHVuZGVmaW5lZCA6IGFzVGV4dChhcmdzLmRlc2NyaXB0aW9uKSxcbiAgICAgIGFic3RyYWN0OiBhcmdzLmFic3RyYWN0ID09PSB1bmRlZmluZWQgPyB1bmRlZmluZWQgOiBhc1RleHQoYXJncy5hYnN0cmFjdCksXG4gICAgICBzdGF0ZTogc3RhdGUgPz8gdW5kZWZpbmVkLFxuICAgIH0pXG4gICAgaWYgKCF1cGRhdGVkKSByZXR1cm4gZmFpbChgXHU0RUZCXHU1MkExXHU0RTBEXHU1QjU4XHU1NzI4XHVGRjFBJHtpZH1gKVxuICAgIC8vIFx1NEVGQlx1NTJBMVx1N0VEM1x1Njc1Rlx1NjVGNlx1NEVEM1x1NUU5M1x1NEYxQVx1N0VBN1x1ODA1NFx1NTE3M1x1OTVFRFx1NTE3M1x1ODA1NFx1OEJBMlx1OTYwNSAvIFx1NUI5QVx1NjVGNlx1RkYwQ1x1NjI4QVx1N0VEM1x1Njc5Q1x1NTZERVx1NjYzRVx1N0VEOVx1NkEyMVx1NTc4Qlx1RkYwQ1x1OTA3Rlx1NTE0RFx1NUI4M1x1NTE4RFx1NjI0Qlx1NTJBOFx1NTNENlx1NkQ4OFx1NEUwMFx1OTA0RFxuICAgIGNvbnN0IGNsb3NlZENvdW50ID0gdXBkYXRlZC5jbG9zZWQuc3Vic2NyaXB0aW9ucy5sZW5ndGggKyB1cGRhdGVkLmNsb3NlZC5zY2hlZHVsZXJzLmxlbmd0aFxuICAgIHJldHVybiB7XG4gICAgICByZXR1cm5zOiB7XG4gICAgICAgIG9rOiB0cnVlLFxuICAgICAgICBpZCxcbiAgICAgICAgLi4uKGNsb3NlZENvdW50ID4gMCA/IHsgY2xvc2VkOiB1cGRhdGVkLmNsb3NlZCB9IDoge30pLFxuICAgICAgfSxcbiAgICAgIGpvYklkOiBpZCxcbiAgICB9XG4gIH1cblxuICBjb25zdCBqb2IgPSBydW50aW1lLnN0b3JlLmNyZWF0ZUpvYih7XG4gICAgbmFtZTogYXNUZXh0KGFyZ3MubmFtZSkgfHwgdW5kZWZpbmVkLFxuICAgIGRlc2NyaXB0aW9uOiBhcmdzLmRlc2NyaXB0aW9uID09PSB1bmRlZmluZWQgPyB1bmRlZmluZWQgOiBhc1RleHQoYXJncy5kZXNjcmlwdGlvbiksXG4gICAgYWJzdHJhY3Q6IGFyZ3MuYWJzdHJhY3QgPT09IHVuZGVmaW5lZCA/IHVuZGVmaW5lZCA6IGFzVGV4dChhcmdzLmFic3RyYWN0KSxcbiAgICBzdGF0ZTogc3RhdGUgPz8gdW5kZWZpbmVkLFxuICB9KVxuICByZXR1cm4geyByZXR1cm5zOiB7IG9rOiB0cnVlLCBpZDogam9iLmlkIH0sIGpvYklkOiBqb2IuaWQgfVxufVxuXG4vKipcbiAqIFx1NTNEMVx1NEUwMFx1Njc2MVx1NkQ4OFx1NjA2Rlx1MzAwMlxuICogQHBhcmFtIGFyZ3MgXHU4OUMxIFRPT0xfU0NIRU1BU1x1MzAwMlxuICogQHBhcmFtIHJ1bnRpbWUgXHU2MjY3XHU4ODRDXHU3M0FGXHU1ODgzXHUzMDAyXG4gKiBAcmV0dXJucyBvayArIG1pZFx1MzAwMlxuICovXG5hc3luYyBmdW5jdGlvbiBzZW5kTWVzc2FnZShhcmdzOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiwgcnVudGltZTogVG9vbFJ1bnRpbWUpOiBQcm9taXNlPFRvb2xPdXRjb21lPiB7XG4gIGNvbnN0IHRhcmdldCA9IGFzVGFyZ2V0KGFyZ3MudGFyZ2V0KSA/PyB7XG4gICAga2luZDogcnVudGltZS5jaGF0SWQuc3RhcnRzV2l0aCgnZ3JvdXA6JykgPyAnZ3JvdXAnIDogJ3ByaXZhdGUnLFxuICAgIGNoYXRJZDogcnVudGltZS5jaGF0SWQsXG4gIH1cbiAgY29uc3QgdGV4dCA9IGFzVGV4dChhcmdzLnRleHQpXG4gIGlmICghdGV4dCkgcmV0dXJuIGZhaWwoJ3RleHQgXHU0RTBEXHU4MEZEXHU0RTNBXHU3QTdBJylcbiAgY29uc3Qgc2VudCA9IGF3YWl0IHJ1bnRpbWUucHJvdmlkZXIuc2VuZE1lc3NhZ2UodGFyZ2V0LCB0ZXh0KVxuICBpZiAoIXNlbnQub2spIHJldHVybiBmYWlsKGBcdTUzRDFcdTkwMDFcdTU5MzFcdThEMjVcdUZGMUEke3RhcmdldC5jaGF0SWR9IFx1NEUwRFx1NUI1OFx1NTcyOFx1NjIxNlx1NEUwRFx1NTNFRlx1NTNEMWApXG4gIHJldHVybiB7IHJldHVybnM6IHsgb2s6IHRydWUsIG1pZDogc2VudC5taWQgfSwgam9iSWQ6IHJ1bnRpbWUuam9iSWQgfVxufVxuXG4vKipcbiAqIFx1NjNEMFx1OTVFRSArIFx1NUVGQSByZXBseSBcdThCQTJcdTk2MDVcdUZGMDhcdTRFMDBcdTZCNjVcdTVCOENcdTYyMTBcdTMwMENcdTk1RUUgbWFzdGVyIFx1NUU3Nlx1N0I0OVx1NTZERVx1NTkwRFx1MzAwRFx1RkYwOVx1MzAwMlxuICogQHBhcmFtIGFyZ3MgXHU4OUMxIFRPT0xfU0NIRU1BU1x1MzAwMlxuICogQHBhcmFtIHJ1bnRpbWUgXHU2MjY3XHU4ODRDXHU3M0FGXHU1ODgzXHUzMDAyXG4gKiBAcmV0dXJucyBcdThCQTJcdTk2MDUgaWQgXHU0RTBFIG1pZFx1MzAwMlxuICovXG5hc3luYyBmdW5jdGlvbiBhc2soYXJnczogUmVjb3JkPHN0cmluZywgdW5rbm93bj4sIHJ1bnRpbWU6IFRvb2xSdW50aW1lKTogUHJvbWlzZTxUb29sT3V0Y29tZT4ge1xuICBjb25zdCBqb2JJZCA9IGFzVGV4dChhcmdzLmpvYklkKSB8fCBydW50aW1lLmpvYklkXG4gIGNvbnN0IHRhcmdldCA9IGFzVGFyZ2V0KGFyZ3MudGFyZ2V0KVxuICBjb25zdCBxdWVzdGlvbiA9IGFzVGV4dChhcmdzLnRleHQpXG4gIGlmICgham9iSWQpIHJldHVybiBmYWlsKCdhc2sgXHU5NzAwXHU4OTgxIGpvYklkXHVGRjA4XHU1MTQ4XHU1RUZBXHU0RUZCXHU1MkExXHU1MThEXHU2M0QwXHU5NUVFXHVGRjA5JylcbiAgaWYgKHJ1bnRpbWUuc3RvcmUuam9iRW5kZWQoam9iSWQpKSByZXR1cm4gZmFpbChgXHU0RUZCXHU1MkExICR7am9iSWR9IFx1NURGMlx1N0VEM1x1Njc1Rlx1RkYwQ1x1NTE0OFx1NjI4QVx1NUI4M1x1NjUzOVx1NTZERSBydW5uaW5nIFx1NTE4RFx1NjNEMFx1OTVFRWApXG4gIGlmICghdGFyZ2V0KSByZXR1cm4gZmFpbCgndGFyZ2V0IFx1OTcwMFx1ODk4MSBraW5kICsgY2hhdElkJylcbiAgaWYgKCFxdWVzdGlvbikgcmV0dXJuIGZhaWwoJ3RleHQgXHU0RTBEXHU4MEZEXHU0RTNBXHU3QTdBJylcblxuICBjb25zdCBzZW50ID0gYXdhaXQgcnVudGltZS5wcm92aWRlci5zZW5kTWVzc2FnZSh0YXJnZXQsIHF1ZXN0aW9uKVxuICBpZiAoIXNlbnQub2sgfHwgIXNlbnQubWlkKSByZXR1cm4gZmFpbChgXHU2M0QwXHU5NUVFXHU1M0QxXHU5MDAxXHU1OTMxXHU4RDI1XHVGRjFBJHt0YXJnZXQuY2hhdElkfWApXG5cbiAgaWYgKHJ1bnRpbWUuc3RvcmUuam9iRW5kZWQoam9iSWQpKSByZXR1cm4gZmFpbCgnXHU0RUZCXHU1MkExXHU1REYyXHU3RUQzXHU2NzVGJylcbiAgY29uc3QgcmVwbHlTY29wZSA9IGFzU2NvcGUoYXJncy5yZXBseVNjb3BlKSA/PyB7IGtpbmQ6IHRhcmdldC5raW5kLCBjaGF0SWQ6IHRhcmdldC5jaGF0SWQsIHNlbmRlcnM6IG51bGwgfVxuICBjb25zdCBzdWJzY3JpcHRpb24gPSBydW50aW1lLnN0b3JlLmNyZWF0ZVN1YnNjcmlwdGlvbih7XG4gICAgdGl0bGU6IGBcdTdCNDlcdTVGODUgJHtyZXBseVNjb3BlLmNoYXRJZH0gXHU1NkRFXHU1OTBEXHVGRjFBJHtxdWVzdGlvbn1gLFxuICAgIGpvYklkLFxuICAgIHNjb3BlOiBbcmVwbHlTY29wZV0sXG4gICAgdHJpZ2dlcjoge1xuICAgICAgdHlwZTogJ3JlcGx5JyxcbiAgICAgIG1pZDogc2VudC5taWQsXG4gICAgICBpbnN0cnVjdGlvbjogYFx1NjcyQ1x1NkQ4OFx1NjA2Rlx1ODBGRFx1NTQyNlx1NTZERVx1N0I1NCBcdTIwMUMke3F1ZXN0aW9ufVx1MjAxRCBcdThGRDlcdTRFMkFcdTk1RUVcdTk4OThgLFxuICAgIH0sXG4gICAgb25jZTogdHJ1ZSxcbiAgICB0cmlnZ2VyQWN0aW9uOiBgXHU3RUU3XHU3RUVEXHU2M0E4XHU4RkRCIGpvYjoke2pvYklkfWAsXG4gIH0pXG4gIHJldHVybiB7XG4gICAgcmV0dXJuczogeyBvazogdHJ1ZSwgam9iSWQsIHN1YnNjcmlwdGlvbklkOiBzdWJzY3JpcHRpb24uaWQsIG1pZDogc2VudC5taWQgfSxcbiAgICBqb2JJZCxcbiAgfVxufVxuXG4vKipcbiAqIFx1NjVCMFx1NUVGQSAvIFx1NjdFNVx1OEJFMiAvIFx1NTNENlx1NkQ4OFx1OEJBMlx1OTYwNVx1MzAwMlxuICogQHBhcmFtIGFyZ3MgXHU4OUMxIFRPT0xfU0NIRU1BU1x1RkYxQVx1NEUwRFx1NEYyMCBpZCBcdTY1QjBcdTVFRkFcdUZGMUJcdTRGMjAgaWQgXHU2N0U1XHU4QkUyXHVGRjFCXHU0RjIwIGlkICsgc3RhdHVzPWVuZGVkIFx1NTNENlx1NkQ4OFx1MzAwMlxuICogQHBhcmFtIHJ1bnRpbWUgXHU2MjY3XHU4ODRDXHU3M0FGXHU1ODgzXHUzMDAyXG4gKiBAcmV0dXJucyBcdTY1QjBcdTVFRkFcdThGRDRcdTU2REUgaWRcdUZGMUJcdTY3RTVcdThCRTJcdThGRDRcdTU2REVcdThCQTJcdTk2MDVcdUZGMUJcdTUzRDZcdTZEODhcdThGRDRcdTU2REVcdTcyQjZcdTYwMDFcdTMwMDJcbiAqL1xuZnVuY3Rpb24gdXBzZXJ0U3Vic2NyaXB0aW9uKGFyZ3M6IFJlY29yZDxzdHJpbmcsIHVua25vd24+LCBydW50aW1lOiBUb29sUnVudGltZSk6IFRvb2xPdXRjb21lIHtcbiAgY29uc3QgaWQgPSBhc1RleHQoYXJncy5pZClcbiAgaWYgKGlkKSB7XG4gICAgY29uc3Qgc3Vic2NyaXB0aW9uID0gcnVudGltZS5zdG9yZS5zdWJzY3JpcHRpb24oaWQpXG4gICAgaWYgKCFzdWJzY3JpcHRpb24pIHJldHVybiBmYWlsKGBcdThCQTJcdTk2MDVcdTRFMERcdTVCNThcdTU3MjhcdUZGMUEke2lkfWApXG4gICAgLy8gXHU1M0Q2XHU2RDg4XHVGRjFBXHU1M0VBXHU1MTQxXHU4QkI4XHU4RjZDXHU1NDExIGVuZGVkXHVGRjA4XHU0RTBFXHU1QjlBXHU2NUY2XHU0RTAwXHU4MUY0XHVGRjA5XG4gICAgaWYgKGFyZ3Muc3RhdHVzICE9PSB1bmRlZmluZWQpIHtcbiAgICAgIGlmIChhcmdzLnN0YXR1cyAhPT0gJ2VuZGVkJykgcmV0dXJuIGZhaWwoJ3N0YXR1cyBcdTc2RUVcdTUyNERcdTUzRUFcdTY1MkZcdTYzMDEgZW5kZWQnKVxuICAgICAgcnVudGltZS5zdG9yZS51cGRhdGVTdWJzY3JpcHRpb24oaWQsIHsgc3RhdHVzOiAnZW5kZWQnIH0pXG4gICAgICByZXR1cm4geyByZXR1cm5zOiB7IG9rOiB0cnVlLCBpZCwgc3RhdHVzOiAnZW5kZWQnIH0sIGpvYklkOiBzdWJzY3JpcHRpb24uam9iSWQgPz8gcnVudGltZS5qb2JJZCB9XG4gICAgfVxuICAgIHJldHVybiB7IHJldHVybnM6IHsgb2s6IHRydWUsIHN1YnNjcmlwdGlvbiB9LCBqb2JJZDogc3Vic2NyaXB0aW9uLmpvYklkID8/IHJ1bnRpbWUuam9iSWQgfVxuICB9XG5cbiAgY29uc3QgdGl0bGUgPSBhc1RleHQoYXJncy50aXRsZSlcbiAgY29uc3Qgc2NvcGUgPSBhc1Njb3BlcyhhcmdzLnNjb3BlKVxuICBjb25zdCB0cmlnZ2VyID0gYXNUcmlnZ2VyKGFyZ3MudHJpZ2dlcilcbiAgY29uc3QgdHJpZ2dlckFjdGlvbiA9IGFzVGV4dChhcmdzLnRyaWdnZXJBY3Rpb24pXG4gIGlmICghdGl0bGUpIHJldHVybiBmYWlsKCd0aXRsZSBcdTRFMERcdTgwRkRcdTRFM0FcdTdBN0EnKVxuICBpZiAoIXNjb3BlLmxlbmd0aCkgcmV0dXJuIGZhaWwoJ3Njb3BlIFx1ODFGM1x1NUMxMVx1OTcwMFx1ODk4MVx1NEUwMFx1NEUyQVx1NEYxQVx1OEJERCcpXG4gIGlmICghdHJpZ2dlcikgcmV0dXJuIGZhaWwoJ3RyaWdnZXIudHlwZSBcdTUzRUFcdTgwRkRcdTY2MkYga2V5d29yZCAvIHNlbWFudGljIC8gcmVwbHlcdUZGMENcdTRFMTRcdTUzQzJcdTY1NzBcdTVCOENcdTY1NzQnKVxuICBpZiAoIXRyaWdnZXJBY3Rpb24pIHJldHVybiBmYWlsKCd0cmlnZ2VyQWN0aW9uIFx1NEUwRFx1ODBGRFx1NEUzQVx1N0E3QScpXG5cbiAgY29uc3Qgam9iSWQgPSBhc1RleHQoYXJncy5qb2JJZCkgfHwgcnVudGltZS5qb2JJZFxuICBpZiAoam9iSWQgJiYgcnVudGltZS5zdG9yZS5qb2JFbmRlZChqb2JJZCkpIHtcbiAgICByZXR1cm4gZmFpbChgXHU0RUZCXHU1MkExICR7am9iSWR9IFx1NURGMlx1N0VEM1x1Njc1Rlx1RkYwQ1x1NTE0OFx1NjI4QVx1NUI4M1x1NjUzOVx1NTZERSBydW5uaW5nIFx1NTE4RFx1NTIxQlx1NUVGQVx1OEJBMlx1OTYwNWApXG4gIH1cbiAgY29uc3Qgc3Vic2NyaXB0aW9uID0gcnVudGltZS5zdG9yZS5jcmVhdGVTdWJzY3JpcHRpb24oe1xuICAgIHRpdGxlLFxuICAgIGpvYklkLFxuICAgIHNjb3BlLFxuICAgIHRyaWdnZXIsXG4gICAgb25jZTogYXJncy5vbmNlID09PSB0cnVlLFxuICAgIHRyaWdnZXJBY3Rpb24sXG4gIH0pXG4gIHJldHVybiB7IHJldHVybnM6IHsgb2s6IHRydWUsIGlkOiBzdWJzY3JpcHRpb24uaWQgfSwgam9iSWQgfVxufVxuXG4vKipcbiAqIFx1NjgwN1x1OEJCMFx1OEJBMlx1OTYwNVx1NURGMlx1ODlFNlx1NTNEMVx1MzAwMlxuICogQHBhcmFtIGFyZ3MgXHU4OUMxIFRPT0xfU0NIRU1BU1x1MzAwMlxuICogQHBhcmFtIHJ1bnRpbWUgXHU2MjY3XHU4ODRDXHU3M0FGXHU1ODgzXHUzMDAyXG4gKiBAcmV0dXJucyB0cmlnZ2VyQWN0aW9uIFx1NEUwRVx1NTE3M1x1ODA1NFx1NEVGQlx1NTJBMVx1MzAwMlxuICovXG5mdW5jdGlvbiB0cmlnZ2VyU3Vic2NyaXB0aW9uKGFyZ3M6IFJlY29yZDxzdHJpbmcsIHVua25vd24+LCBydW50aW1lOiBUb29sUnVudGltZSk6IFRvb2xPdXRjb21lIHtcbiAgY29uc3QgaWQgPSBhc1RleHQoYXJncy5pZClcbiAgaWYgKCFpZCkgcmV0dXJuIGZhaWwoJ2lkIFx1NEUwRFx1ODBGRFx1NEUzQVx1N0E3QScpXG4gIGNvbnN0IHN1YnNjcmlwdGlvbiA9IHJ1bnRpbWUuc3RvcmUuc3Vic2NyaXB0aW9uKGlkKVxuICBpZiAoIXN1YnNjcmlwdGlvbikgcmV0dXJuIGZhaWwoYFx1OEJBMlx1OTYwNVx1NEUwRFx1NUI1OFx1NTcyOFx1RkYxQSR7aWR9YClcbiAgaWYgKHN1YnNjcmlwdGlvbi5zdGF0dXMgIT09ICdhY3RpdmUnKSByZXR1cm4gZmFpbChgXHU4QkEyXHU5NjA1XHU1REYyXHU3RUQzXHU2NzVGXHVGRjFBJHtpZH1gKVxuXG4gIHJ1bnRpbWUuc3RvcmUudXBkYXRlU3Vic2NyaXB0aW9uKGlkLCB7XG4gICAgdHJpZ2dlcmVkQ291bnQ6IHN1YnNjcmlwdGlvbi50cmlnZ2VyZWRDb3VudCArIDEsXG4gICAgbGFzdFRyaWdnZXJlZEF0OiBydW50aW1lLm5vdygpLFxuICAgIC4uLihzdWJzY3JpcHRpb24ub25jZSA/IHsgc3RhdHVzOiAnZW5kZWQnIGFzIGNvbnN0IH0gOiB7fSksXG4gIH0pXG4gIHJldHVybiB7XG4gICAgcmV0dXJuczogeyBvazogdHJ1ZSwgdHJpZ2dlckFjdGlvbjogc3Vic2NyaXB0aW9uLnRyaWdnZXJBY3Rpb24sIGpvYklkOiBzdWJzY3JpcHRpb24uam9iSWQgfSxcbiAgICBqb2JJZDogc3Vic2NyaXB0aW9uLmpvYklkID8/IHJ1bnRpbWUuam9iSWQsXG4gIH1cbn1cblxuLyoqXG4gKiBcdTY1QjBcdTVFRkEgLyBcdTY3RTVcdThCRTIgLyBcdTUzRDZcdTZEODhcdTVCOUFcdTY1RjZcdTMwMDJcbiAqIEBwYXJhbSBhcmdzIFx1ODlDMSBUT09MX1NDSEVNQVNcdTMwMDJcbiAqIEBwYXJhbSBydW50aW1lIFx1NjI2N1x1ODg0Q1x1NzNBRlx1NTg4M1x1MzAwMlxuICogQHJldHVybnMgXHU1QjlBXHU2NUY2IGlkXHUzMDAxXHU0RTBCXHU0RTAwXHU2QjIxXHU4OUU2XHU1M0QxXHU2NUY2XHU5NUY0XHVGRjBDXHU2MjE2XHU1QjlBXHU2NUY2XHU4QkU2XHU2MEM1XHUzMDAyXG4gKi9cbmZ1bmN0aW9uIHVwc2VydFNjaGVkdWxlcihhcmdzOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiwgcnVudGltZTogVG9vbFJ1bnRpbWUpOiBUb29sT3V0Y29tZSB7XG4gIGNvbnN0IGlkID0gYXNUZXh0KGFyZ3MuaWQpXG4gIGlmIChpZCkge1xuICAgIGNvbnN0IGV4aXN0aW5nID0gcnVudGltZS5zdG9yZS5zY2hlZHVsZXIoaWQpXG4gICAgaWYgKCFleGlzdGluZykgcmV0dXJuIGZhaWwoYFx1NUI5QVx1NjVGNlx1NEUwRFx1NUI1OFx1NTcyOFx1RkYxQSR7aWR9YClcbiAgICBpZiAoYXJncy5zdGF0dXMgPT09ICdlbmRlZCcpIHtcbiAgICAgIHJ1bnRpbWUuc3RvcmUudXBkYXRlU2NoZWR1bGVyKGlkLCB7IHN0YXR1czogJ2VuZGVkJywgbmV4dFJ1bkF0OiBudWxsIH0pXG4gICAgICByZXR1cm4geyByZXR1cm5zOiB7IG9rOiB0cnVlLCBpZCwgc3RhdHVzOiAnZW5kZWQnIH0sIGpvYklkOiBleGlzdGluZy5qb2JJZCA/PyBydW50aW1lLmpvYklkIH1cbiAgICB9XG4gICAgcmV0dXJuIHsgcmV0dXJuczogeyBvazogdHJ1ZSwgc2NoZWR1bGVyOiBzY2hlZHVsZXJWaWV3KGV4aXN0aW5nKSB9LCBqb2JJZDogZXhpc3Rpbmcuam9iSWQgPz8gcnVudGltZS5qb2JJZCB9XG4gIH1cblxuICBjb25zdCB0aXRsZSA9IGFzVGV4dChhcmdzLnRpdGxlKVxuICBjb25zdCB0cmlnZ2VyQWN0aW9uID0gYXNUZXh0KGFyZ3MudHJpZ2dlckFjdGlvbilcbiAgaWYgKCF0aXRsZSkgcmV0dXJuIGZhaWwoJ3RpdGxlIFx1NEUwRFx1ODBGRFx1NEUzQVx1N0E3QScpXG4gIGlmICghdHJpZ2dlckFjdGlvbikgcmV0dXJuIGZhaWwoJ3RyaWdnZXJBY3Rpb24gXHU0RTBEXHU4MEZEXHU0RTNBXHU3QTdBJylcbiAgY29uc3QgdHJpZ2dlciA9IGFzU2NoZWR1bGVyVHJpZ2dlcihhcmdzLnRyaWdnZXIsIHJ1bnRpbWUubm93KCkpXG4gIGlmICghdHJpZ2dlcikge1xuICAgIHJldHVybiBmYWlsKCd0cmlnZ2VyIFx1OTcwMFx1ODk4MSB0eXBlPW9uY2VcdUZGMDhhdCBcdTRFM0FcdTY3MkFcdTY3NjVcdTZCRUJcdTc5RDJcdTY1RjZcdTk1RjRcdTYyMzNcdUZGMDlcdTYyMTYgdHlwZT1jcm9uXHVGRjA4XHU1NDA4XHU2Q0Q1IDUgXHU2QkI1XHU4ODY4XHU4RkJFXHU1RjBGICsgXHU2NzA5XHU2NTQ4XHU2NUY2XHU1MzNBXHVGRjA5JylcbiAgfVxuXG4gIGNvbnN0IG5leHRSdW5BdCA9IHRyaWdnZXIudHlwZSA9PT0gJ29uY2UnID8gdHJpZ2dlci5hdCA6IG5leHRDcm9uUnVuKHRyaWdnZXIuZXhwcmVzc2lvbiwgcnVudGltZS5ub3coKSwgdHJpZ2dlci50aW1lem9uZSlcbiAgaWYgKG5leHRSdW5BdCA9PT0gbnVsbCkgcmV0dXJuIGZhaWwoJ2Nyb24gXHU4ODY4XHU4RkJFXHU1RjBGXHU1NzI4IDUgXHU1RTc0XHU1MTg1XHU2Q0ExXHU2NzA5XHU0RTBCXHU0RTAwXHU2QjIxXHU4OUU2XHU1M0QxXHU2NUY2XHU5NUY0JylcblxuICBjb25zdCBqb2JJZCA9IGFzVGV4dChhcmdzLmpvYklkKSB8fCBydW50aW1lLmpvYklkXG4gIGlmIChqb2JJZCAmJiBydW50aW1lLnN0b3JlLmpvYkVuZGVkKGpvYklkKSkge1xuICAgIHJldHVybiBmYWlsKGBcdTRFRkJcdTUyQTEgJHtqb2JJZH0gXHU1REYyXHU3RUQzXHU2NzVGXHVGRjBDXHU1MTQ4XHU2MjhBXHU1QjgzXHU2NTM5XHU1NkRFIHJ1bm5pbmcgXHU1MThEXHU1MjFCXHU1RUZBXHU1QjlBXHU2NUY2YClcbiAgfVxuICBjb25zdCBzY2hlZHVsZXIgPSBydW50aW1lLnN0b3JlLmNyZWF0ZVNjaGVkdWxlcih7IHRpdGxlLCBqb2JJZCwgdHJpZ2dlciwgdHJpZ2dlckFjdGlvbiwgbmV4dFJ1bkF0IH0pXG4gIHJldHVybiB7XG4gICAgcmV0dXJuczoge1xuICAgICAgb2s6IHRydWUsXG4gICAgICBpZDogc2NoZWR1bGVyLmlkLFxuICAgICAgbmV4dFJ1bkF0LFxuICAgICAgbmV4dFJ1bkF0TG9jYWw6IGZvcm1hdFpvbmVkKG5leHRSdW5BdCwgdHJpZ2dlci50eXBlID09PSAnY3JvbicgPyB0cmlnZ2VyLnRpbWV6b25lIDogREVGQVVMVF9USU1FWk9ORSksXG4gICAgfSxcbiAgICBqb2JJZCxcbiAgfVxufVxuXG4vKipcbiAqIFx1NjI4QVx1NUI5QVx1NjVGNlx1NTM4Qlx1NjIxMFx1N0VEOVx1NkEyMVx1NTc4Qlx1NzcwQlx1NzY4NFx1N0VBRiBKU09OXHUzMDAyXG4gKiBAcGFyYW0gc2NoZWR1bGVyIFx1NUI5QVx1NjVGNlx1NUI5RVx1NEY1M1x1MzAwMlxuICogQHJldHVybnMgXHU1NDJCXHU1M0VGXHU4QkZCXHU2NUY2XHU5NUY0XHU1QjU3XHU2QkI1XHU3Njg0XHU4OUM2XHU1NkZFXHUzMDAyXG4gKi9cbmZ1bmN0aW9uIHNjaGVkdWxlclZpZXcoc2NoZWR1bGVyOiBTY2hlZHVsZXIpOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiB7XG4gIGNvbnN0IHRpbWV6b25lID0gc2NoZWR1bGVyLnRyaWdnZXIudHlwZSA9PT0gJ2Nyb24nID8gc2NoZWR1bGVyLnRyaWdnZXIudGltZXpvbmUgOiBERUZBVUxUX1RJTUVaT05FXG4gIHJldHVybiB7XG4gICAgLi4uc2NoZWR1bGVyLFxuICAgIG5leHRSdW5BdExvY2FsOiBzY2hlZHVsZXIubmV4dFJ1bkF0ID09PSBudWxsID8gbnVsbCA6IGZvcm1hdFpvbmVkKHNjaGVkdWxlci5uZXh0UnVuQXQsIHRpbWV6b25lKSxcbiAgfVxufVxuXG4vKipcbiAqIFx1OEJGQlx1NTNENlx1NUI5QVx1NjVGNlx1ODlFNlx1NTNEMVx1Njc2MVx1NEVGNlx1MzAwMlxuICogQHBhcmFtIHZhbHVlIFx1NTM5Rlx1NTlDQlx1NTAzQ1x1MzAwMlxuICogQHBhcmFtIG5vdyBcdTVGNTNcdTUyNERcdTY1RjZcdTk1RjRcdTYyMzNcdUZGMDhvbmNlIFx1NUZDNVx1OTg3Qlx1NEUyNVx1NjgzQ1x1NjY1QVx1NEU4RVx1NUI4M1x1RkYwOVx1MzAwMlxuICogQHJldHVybnMgXHU1NDA4XHU2Q0Q1XHU4OUU2XHU1M0QxXHU2NzYxXHU0RUY2XHVGRjFCXHU0RTBEXHU1NDA4XHU2Q0Q1XHU3RUQ5IG51bGxcdTMwMDJcbiAqL1xuZnVuY3Rpb24gYXNTY2hlZHVsZXJUcmlnZ2VyKHZhbHVlOiB1bmtub3duLCBub3c6IG51bWJlcik6IFNjaGVkdWxlclRyaWdnZXIgfCBudWxsIHtcbiAgaWYgKCF2YWx1ZSB8fCB0eXBlb2YgdmFsdWUgIT09ICdvYmplY3QnKSByZXR1cm4gbnVsbFxuICBjb25zdCByZWNvcmQgPSB2YWx1ZSBhcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPlxuICBpZiAocmVjb3JkLnR5cGUgPT09ICdvbmNlJykge1xuICAgIGNvbnN0IGF0ID0gdHlwZW9mIHJlY29yZC5hdCA9PT0gJ251bWJlcicgJiYgTnVtYmVyLmlzRmluaXRlKHJlY29yZC5hdCkgPyBNYXRoLmZsb29yKHJlY29yZC5hdCkgOiBOYU5cbiAgICBpZiAoIU51bWJlci5pc0Zpbml0ZShhdCkgfHwgYXQgPD0gbm93KSByZXR1cm4gbnVsbFxuICAgIHJldHVybiB7IHR5cGU6ICdvbmNlJywgYXQgfVxuICB9XG4gIGlmIChyZWNvcmQudHlwZSA9PT0gJ2Nyb24nKSB7XG4gICAgY29uc3QgZXhwcmVzc2lvbiA9IGFzVGV4dChyZWNvcmQuZXhwcmVzc2lvbilcbiAgICBjb25zdCB0aW1lem9uZSA9IGFzVGV4dChyZWNvcmQudGltZXpvbmUpIHx8IERFRkFVTFRfVElNRVpPTkVcbiAgICBpZiAoIXBhcnNlQ3JvbihleHByZXNzaW9uKSB8fCAhaXNWYWxpZFRpbWVab25lKHRpbWV6b25lKSkgcmV0dXJuIG51bGxcbiAgICByZXR1cm4geyB0eXBlOiAnY3JvbicsIGV4cHJlc3Npb24sIHRpbWV6b25lIH1cbiAgfVxuICByZXR1cm4gbnVsbFxufVxuXG4vKipcbiAqIFx1NjI4QVx1NEYxQVx1OEJERFx1NjNDRlx1OEZGMFx1NTM4Qlx1NjIxMFx1N0VEOVx1NkEyMVx1NTc4Qlx1NzcwQlx1NzY4NFx1N0VBRiBKU09OXHUzMDAyXG4gKiBAcGFyYW0gY29udGFjdCBcdTRGMUFcdThCRERcdTYzQ0ZcdThGRjBcdTMwMDJcbiAqIEByZXR1cm5zIFx1NTNFQVx1NEZERFx1NzU1OVx1NTFCM1x1N0I1Nlx1OTcwMFx1ODk4MVx1NzY4NFx1NUI1N1x1NkJCNVx1MzAwMlxuICovXG5mdW5jdGlvbiBjb250YWN0Vmlldyhjb250YWN0OiBDb250YWN0KTogUmVjb3JkPHN0cmluZywgdW5rbm93bj4ge1xuICByZXR1cm4ge1xuICAgIGtpbmQ6IGNvbnRhY3Qua2luZCxcbiAgICBjaGF0SWQ6IGNvbnRhY3QuY2hhdElkLFxuICAgIG5hbWU6IGNvbnRhY3QubmFtZSxcbiAgICB1aW46IGNvbnRhY3QudWluLFxuICAgIG1lbWJlckNvdW50OiBjb250YWN0Lm1lbWJlckNvdW50LFxuICAgIG93bmVySW46IGNvbnRhY3Qub3duZXJJbixcbiAgfVxufVxuXG4vKipcbiAqIFx1NTkzMVx1OEQyNVx1N0VEM1x1Njc5Q1x1MzAwMlxuICogQHBhcmFtIGVycm9yIFx1NEUwMFx1NTNFNVx1OEJERFx1NTM5Rlx1NTZFMFx1MzAwMlxuICogQHJldHVybnMgeyBvazpmYWxzZSwgZXJyb3IgfVx1MzAwMlxuICovXG5mdW5jdGlvbiBmYWlsKGVycm9yOiBzdHJpbmcpOiBUb29sT3V0Y29tZSB7XG4gIHJldHVybiB7IHJldHVybnM6IHsgb2s6IGZhbHNlLCBlcnJvciB9LCBqb2JJZDogbnVsbCB9XG59XG5cbi8qKlxuICogXHU2MjEwXHU1MjlGXHU3RUQzXHU2NzlDXHUzMDAyXG4gKiBAcGFyYW0gcmV0dXJucyBcdThGRDRcdTU2REVcdTVCNTdcdTZCQjVcdTMwMDJcbiAqIEByZXR1cm5zIHsgb2s6dHJ1ZSwgLi4ucmV0dXJucyB9XHUzMDAyXG4gKi9cbmZ1bmN0aW9uIG9rKHJldHVybnM6IFJlY29yZDxzdHJpbmcsIHVua25vd24+KTogVG9vbE91dGNvbWUge1xuICByZXR1cm4geyByZXR1cm5zOiB7IG9rOiB0cnVlLCAuLi5yZXR1cm5zIH0sIGpvYklkOiBudWxsIH1cbn1cblxuLyoqXG4gKiBcdThCRkJcdTVCNTdcdTdCMjZcdTRFMzJcdTUzQzJcdTY1NzBcdTMwMDJcbiAqIEBwYXJhbSB2YWx1ZSBcdTUzOUZcdTU5Q0JcdTUwM0NcdTMwMDJcbiAqIEByZXR1cm5zIFx1NTNCQlx1N0E3QVx1NzY3RFx1NTQwRVx1NzY4NFx1NUI1N1x1N0IyNlx1NEUzMlx1RkYxQlx1OTc1RVx1NUI1N1x1N0IyNlx1NEUzMlx1N0VEOVx1N0E3QVx1NEUzMlx1MzAwMlxuICovXG5mdW5jdGlvbiBhc1RleHQodmFsdWU6IHVua25vd24pOiBzdHJpbmcge1xuICByZXR1cm4gdHlwZW9mIHZhbHVlID09PSAnc3RyaW5nJyA/IHZhbHVlLnRyaW0oKSA6ICcnXG59XG5cbi8qKlxuICogXHU4QkZCXHU2NTcwXHU1QjU3XHU1M0MyXHU2NTcwXHU1RTc2XHU1OTM5XHU1MjMwXHU1MzNBXHU5NUY0XHU5MUNDXHUzMDAyXG4gKiBAcGFyYW0gdmFsdWUgXHU1MzlGXHU1OUNCXHU1MDNDXHUzMDAyXG4gKiBAcGFyYW0gZmFsbGJhY2sgXHU3RjNBXHU3NzAxXHU1MDNDXHUzMDAyXG4gKiBAcGFyYW0gbWluIFx1NEUwQlx1OTY1MFx1MzAwMlxuICogQHBhcmFtIG1heCBcdTRFMEFcdTk2NTBcdTMwMDJcbiAqIEByZXR1cm5zIFx1NTkzOVx1NTk3RFx1NzY4NFx1NjU3NFx1NjU3MFx1MzAwMlxuICovXG5mdW5jdGlvbiBjbGFtcE51bWJlcih2YWx1ZTogdW5rbm93biwgZmFsbGJhY2s6IG51bWJlciwgbWluOiBudW1iZXIsIG1heDogbnVtYmVyKTogbnVtYmVyIHtcbiAgY29uc3QgbnVtYmVyID0gdHlwZW9mIHZhbHVlID09PSAnbnVtYmVyJyAmJiBOdW1iZXIuaXNGaW5pdGUodmFsdWUpID8gTWF0aC5mbG9vcih2YWx1ZSkgOiBmYWxsYmFja1xuICByZXR1cm4gTWF0aC5taW4obWF4LCBNYXRoLm1heChtaW4sIG51bWJlcikpXG59XG5cbi8qKlxuICogXHU4QkZCXHU0RUZCXHU1MkExXHU3MkI2XHU2MDAxXHUzMDAyXG4gKiBAcGFyYW0gdmFsdWUgXHU1MzlGXHU1OUNCXHU1MDNDXHUzMDAyXG4gKiBAcmV0dXJucyBcdTU0MDhcdTZDRDVcdTcyQjZcdTYwMDFcdUZGMUJcdTRFMERcdTU0MDhcdTZDRDVcdTdFRDkgbnVsbFx1MzAwMlxuICovXG5mdW5jdGlvbiBhc0pvYlN0YXRlKHZhbHVlOiB1bmtub3duKTogSm9iU3RhdGUgfCBudWxsIHtcbiAgcmV0dXJuIHZhbHVlID09PSAnbmVlZHNfaW5mbycgfHwgdmFsdWUgPT09ICdydW5uaW5nJyB8fCB2YWx1ZSA9PT0gJ2RvbmUnIHx8IHZhbHVlID09PSAnc3RvcHBlZCcgPyB2YWx1ZSA6IG51bGxcbn1cblxuLyoqXG4gKiBcdThCRkJcdTUzRDFcdTkwMDFcdTc2RUVcdTY4MDdcdTMwMDJcbiAqIEBwYXJhbSB2YWx1ZSBcdTUzOUZcdTU5Q0JcdTUwM0NcdTMwMDJcbiAqIEByZXR1cm5zIFx1NTQwOFx1NkNENVx1NzZFRVx1NjgwN1x1RkYxQlx1NEUwRFx1NTQwOFx1NkNENVx1N0VEOSBudWxsXHUzMDAyXG4gKi9cbmZ1bmN0aW9uIGFzVGFyZ2V0KHZhbHVlOiB1bmtub3duKTogU2VuZFRhcmdldCB8IG51bGwge1xuICBpZiAoIXZhbHVlIHx8IHR5cGVvZiB2YWx1ZSAhPT0gJ29iamVjdCcpIHJldHVybiBudWxsXG4gIGNvbnN0IHJlY29yZCA9IHZhbHVlIGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+XG4gIGNvbnN0IGtpbmQgPSByZWNvcmQua2luZFxuICBjb25zdCBjaGF0SWQgPSBhc1RleHQocmVjb3JkLmNoYXRJZClcbiAgaWYgKChraW5kICE9PSAnZ3JvdXAnICYmIGtpbmQgIT09ICdwcml2YXRlJykgfHwgIWNoYXRJZCkgcmV0dXJuIG51bGxcbiAgcmV0dXJuIHsga2luZCwgY2hhdElkIH1cbn1cblxuLyoqXG4gKiBcdThCRkJcdTc2RDFcdTU0MkNcdTgzMDNcdTU2RjRcdTMwMDJcbiAqIEBwYXJhbSB2YWx1ZSBcdTUzOUZcdTU5Q0JcdTUwM0NcdTMwMDJcbiAqIEByZXR1cm5zIFx1NTQwOFx1NkNENVx1ODMwM1x1NTZGNFx1RkYxQlx1NEUwRFx1NTQwOFx1NkNENVx1N0VEOSBudWxsXHUzMDAyXG4gKi9cbmZ1bmN0aW9uIGFzU2NvcGUodmFsdWU6IHVua25vd24pOiBXYXRjaFNjb3BlIHwgbnVsbCB7XG4gIGNvbnN0IHRhcmdldCA9IGFzVGFyZ2V0KHZhbHVlKVxuICBpZiAoIXRhcmdldCkgcmV0dXJuIG51bGxcbiAgY29uc3QgcmVjb3JkID0gdmFsdWUgYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj5cbiAgY29uc3Qgc2VuZGVycyA9IHJlY29yZC5zZW5kZXJzXG4gIHJldHVybiB7XG4gICAga2luZDogdGFyZ2V0LmtpbmQsXG4gICAgY2hhdElkOiB0YXJnZXQuY2hhdElkLFxuICAgIHNlbmRlcnM6IEFycmF5LmlzQXJyYXkoc2VuZGVycykgPyBzZW5kZXJzLmZpbHRlcigoaXRlbSk6IGl0ZW0gaXMgc3RyaW5nID0+IHR5cGVvZiBpdGVtID09PSAnc3RyaW5nJykgOiBudWxsLFxuICB9XG59XG5cbi8qKlxuICogXHU4QkZCXHU3NkQxXHU1NDJDXHU4MzAzXHU1NkY0XHU2NTcwXHU3RUM0XHUzMDAyXG4gKiBAcGFyYW0gdmFsdWUgXHU1MzlGXHU1OUNCXHU1MDNDXHUzMDAyXG4gKiBAcmV0dXJucyBcdTU0MDhcdTZDRDVcdTgzMDNcdTU2RjRcdTUyMTdcdTg4NjhcdUZGMDhcdThERjNcdThGQzdcdTRFMERcdTU0MDhcdTZDRDVcdTk4NzlcdUZGMDlcdTMwMDJcbiAqL1xuZnVuY3Rpb24gYXNTY29wZXModmFsdWU6IHVua25vd24pOiBXYXRjaFNjb3BlW10ge1xuICBpZiAoIUFycmF5LmlzQXJyYXkodmFsdWUpKSByZXR1cm4gW11cbiAgcmV0dXJuIHZhbHVlLm1hcChhc1Njb3BlKS5maWx0ZXIoKHNjb3BlKTogc2NvcGUgaXMgV2F0Y2hTY29wZSA9PiBzY29wZSAhPT0gbnVsbClcbn1cblxuLyoqXG4gKiBcdThCRkJcdThCQTJcdTk2MDVcdTg5RTZcdTUzRDFcdTY3NjFcdTRFRjZcdTMwMDJcbiAqIEBwYXJhbSB2YWx1ZSBcdTUzOUZcdTU5Q0JcdTUwM0NcdTMwMDJcbiAqIEByZXR1cm5zIFx1NTQwOFx1NkNENVx1Njc2MVx1NEVGNlx1RkYxQlx1NEUwRFx1NTQwOFx1NkNENVx1N0VEOSBudWxsXHUzMDAyXG4gKi9cbmZ1bmN0aW9uIGFzVHJpZ2dlcih2YWx1ZTogdW5rbm93bik6IFN1YnNjcmlwdGlvblRyaWdnZXIgfCBudWxsIHtcbiAgaWYgKCF2YWx1ZSB8fCB0eXBlb2YgdmFsdWUgIT09ICdvYmplY3QnKSByZXR1cm4gbnVsbFxuICBjb25zdCByZWNvcmQgPSB2YWx1ZSBhcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPlxuICBjb25zdCB0eXBlID0gcmVjb3JkLnR5cGVcbiAgaWYgKHR5cGUgPT09ICdrZXl3b3JkJykge1xuICAgIGNvbnN0IGtleXdvcmRzID0gQXJyYXkuaXNBcnJheShyZWNvcmQua2V5d29yZHMpXG4gICAgICA/IHJlY29yZC5rZXl3b3Jkcy5maWx0ZXIoKGl0ZW0pOiBpdGVtIGlzIHN0cmluZyA9PiB0eXBlb2YgaXRlbSA9PT0gJ3N0cmluZycgJiYgaXRlbS50cmltKCkubGVuZ3RoID4gMClcbiAgICAgIDogW11cbiAgICByZXR1cm4geyB0eXBlOiAna2V5d29yZCcsIGtleXdvcmRzIH1cbiAgfVxuICBpZiAodHlwZSA9PT0gJ3NlbWFudGljJykge1xuICAgIGNvbnN0IGluc3RydWN0aW9uID0gYXNUZXh0KHJlY29yZC5pbnN0cnVjdGlvbilcbiAgICByZXR1cm4gaW5zdHJ1Y3Rpb24gPyB7IHR5cGU6ICdzZW1hbnRpYycsIGluc3RydWN0aW9uIH0gOiBudWxsXG4gIH1cbiAgaWYgKHR5cGUgPT09ICdyZXBseScpIHtcbiAgICBjb25zdCBtaWQgPSBhc1RleHQocmVjb3JkLm1pZClcbiAgICBjb25zdCBpbnN0cnVjdGlvbiA9IGFzVGV4dChyZWNvcmQuaW5zdHJ1Y3Rpb24pXG4gICAgcmV0dXJuIG1pZCAmJiBpbnN0cnVjdGlvbiA/IHsgdHlwZTogJ3JlcGx5JywgbWlkLCBpbnN0cnVjdGlvbiB9IDogbnVsbFxuICB9XG4gIHJldHVybiBudWxsXG59XG5cbi8qKiBcdThCQTJcdTk2MDVcdTg5RTZcdTUzRDFcdTY3NjFcdTRFRjZcdTY2MkZcdTU0MjZcdTk3MDBcdTg5ODEgQUkgXHU1MjI0XHU1QjlBXHVGRjA4cmVwbHkgLyBzZW1hbnRpY1x1RkYwOVx1MzAwMiAqL1xuZXhwb3J0IGZ1bmN0aW9uIG5lZWRzSnVkZ2VtZW50KHN1YnNjcmlwdGlvbjogU3Vic2NyaXB0aW9uKTogYm9vbGVhbiB7XG4gIHJldHVybiBzdWJzY3JpcHRpb24udHJpZ2dlci50eXBlICE9PSAna2V5d29yZCdcbn1cbiIsICIvLyBMdW1hIFx1MDBCNyBhZ2VudC1sb29wIFx1NzY4NFx1NjNEMFx1NzkzQVx1OEJDRFx1MzAwMlxyXG4vL1xyXG4vLyBcdTZCQ0ZcdTZCMjFcdTU1MjRcdTkxOTJcdTkwRkRcdTkxQ0RcdTY1QjBcdTYyRkNcdTRFMDBcdTRFRkRcdTMwMENcdTczQjBcdTU3M0FcdTMwMERcdUZGMUFcdTRGMUFcdThCRERcdTUyMTdcdTg4NjhcdTMwMDFcdTY3MDBcdThGRDFcdTZEODhcdTYwNkZcdTMwMDFcdTRFRkJcdTUyQTFcdTMwMDFcdThCQTJcdTk2MDVcdTMwMDFcdTY3MkNcdTY3NjFcdTZEODhcdTYwNkZcdTMwMDFcdTg5RTZcdTUzRDFcdTY3NjVcdTZFOTBcdTMwMDJcclxuLy8gXHU0RTBEXHU1MDVBXHU4REU4XHU4RjZFXHU3RjEzXHU1QjU4XHVGRjBDXHU0RkREXHU4QkMxXHU2QTIxXHU1NzhCXHU3NzBCXHU1MjMwXHU3Njg0XHU3MkI2XHU2MDAxXHU1NDhDXHU0RUQzXHU1RTkzXHU5MUNDXHU3Njg0XHU1QjlFXHU0RjUzXHU0RTAwXHU4MUY0XHVGRjA4XHU4QzAzXHU4QkQ1XHU2NUY2XHU0RTVGXHU2NkY0XHU1QkI5XHU2NjEzXHU1OTBEXHU3M0IwXHVGRjA5XHUzMDAyXHJcblxyXG5pbXBvcnQgdHlwZSB7IENoYXRQcm92aWRlciB9IGZyb20gJy4vcG9ydHMuanMnXHJcbmltcG9ydCB0eXBlIHsgRW50aXR5U3RvcmUgfSBmcm9tICcuL3N0b3JlLmpzJ1xyXG5pbXBvcnQgdHlwZSB7IFN1YnNjcmlwdGlvbiwgV2FrZUNhdXNlIH0gZnJvbSAnLi90eXBlcy5qcydcclxuaW1wb3J0IHsgREVGQVVMVF9USU1FWk9ORSwgZm9ybWF0Wm9uZWQgfSBmcm9tICcuL2Nyb24uanMnXHJcblxyXG4vKiogXHU2QkNGXHU0RTJBXHU0RjFBXHU4QkREXHU1NzI4XHU2M0QwXHU3OTNBXHU4QkNEXHU5MUNDXHU1RTI2XHU1OTFBXHU1QzExXHU2NzYxXHU2NzAwXHU4RkQxXHU2RDg4XHU2MDZGXHUzMDAyICovXHJcbmNvbnN0IE1FU1NBR0VTX1BFUl9DSEFUID0gOFxyXG5cclxuLyoqXHJcbiAqIFx1N0NGQlx1N0VERlx1NjNEMFx1NzkzQVx1OEJDRFx1RkYxQVx1ODlEMlx1ODI3MiArIFx1NURFNVx1NTE3N1x1NEY3Rlx1NzUyOFx1ODlDNFx1NTIxOVx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTU2RkFcdTVCOUFcdTY1ODdcdTY4NDhcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBidWlsZFN5c3RlbVByb21wdCgpOiBzdHJpbmcge1xyXG4gIHJldHVybiBbXHJcbiAgICAnXHU0RjYwXHU2NjJGXHU0RTAwXHU0RTJBIFFRIFx1NTJBOVx1NjI0Qlx1RkYwQ1x1NTQwRFx1NUI1N1x1NTNFQiBMdW1hXHUzMDAyXHU0RjYwXHU2NkZGXHU0RTNCXHU0RUJBXHU1OTA0XHU3NDA2IFFRIFx1NEUwQVx1NzY4NFx1NkQ4OFx1NjA2Rlx1RkYwQ1x1NjVFMlx1ODBGRFx1NzZGNFx1NjNBNVx1ODA0QVx1NTkyOVx1RkYwQ1x1NEU1Rlx1ODBGRFx1OTU3Rlx1NjcxRlx1OERERlx1OEUyQVx1NEU4Qlx1NjBDNVx1MzAwMicsXHJcbiAgICAnJyxcclxuICAgICdcdTVERTVcdTRGNUNcdTY1QjlcdTVGMEZcdUZGMUEnLFxyXG4gICAgJy0gXHU2QkNGXHU0RTAwXHU4RjZFXHU5MEZEXHU0RjFBXHU2MkZGXHU1MjMwXHU1QjhDXHU2NTc0XHU3M0IwXHU1NzNBXHVGRjA4XHU0RjFBXHU4QkREXHU1MjE3XHU4ODY4XHUzMDAxXHU2NzAwXHU4RkQxXHU2RDg4XHU2MDZGXHUzMDAxXHU0RUZCXHU1MkExXHUzMDAxXHU4QkEyXHU5NjA1XHUzMDAxXHU1QjlBXHU2NUY2XHUzMDAxXHU2NzJDXHU2NzYxXHU2RDg4XHU2MDZGXHUzMDAxXHU4OUU2XHU1M0QxXHU2NzY1XHU2RTkwXHVGRjA5XHVGRjBDXHU1REYyXHU3N0U1XHU0RkUxXHU2MDZGXHU0RTBEXHU3NTI4XHU5MUNEXHU1OTBEXHU2N0U1XHU4QkUyXHUzMDAyJyxcclxuICAgICctIFx1NjI0MFx1NjcwOVx1NTJBOFx1NEY1Q1x1OTBGRFx1OTAxQVx1OEZDN1x1NURFNVx1NTE3N1x1NUI4Q1x1NjIxMFx1RkYxQlx1NEUwRFx1ODk4MVx1N0YxNlx1OTAyMCBjaGF0SWRcdUZGMENcdTRFMDBcdTVGOEJcdTRGN0ZcdTc1MjhcdTczQjBcdTU3M0FcdTUyMTdcdTUxRkFcdTc2ODRcdTRGMUFcdThCREQgaWRcdTMwMDInLFxyXG4gICAgJy0gXHU5NzAwXHU4OTgxXHU4REU4XHU1OTFBXHU4RjZFXHU2M0E4XHU4RkRCXHU3Njg0XHU0RThCXHU2MEM1XHVGRjBDXHU1MTQ4XHU3NTI4IGpvYiBcdTVERTVcdTUxNzdcdTVFRkFcdTRFRkJcdTUyQTFcdUZGMUJcdTRFNEJcdTU0MEVcdTc1MjhcdTU0MENcdTRFMDBcdTRFMkEgam9iSWQgXHU2NkY0XHU2NUIwXHU2NDU4XHU4OTgxXHU1NDhDXHU3MkI2XHU2MDAxXHUzMDAyJyxcclxuICAgICctIFx1OTcwMFx1ODk4MVx1NjdEMFx1NEVCQVx1Nzg2RVx1OEJBNFx1NEZFMVx1NjA2Rlx1NjVGNlx1RkYwQ1x1NzUyOCBhc2sgXHU1REU1XHU1MTc3XHVGRjA4XHU1M0QxXHU5NUVFXHU5ODk4ICsgXHU4MUVBXHU1MkE4XHU1RUZBIHJlcGx5IFx1OEJBMlx1OTYwNVx1RkYwOVx1RkYwQ1x1NEUwRFx1ODk4MVx1NTNFQVx1NTNEMVx1NkQ4OFx1NjA2Rlx1NTBCQlx1N0I0OVx1MzAwMicsXHJcbiAgICAnLSBcdTc1MjhcdTYyMzdcdTYzRDBcdTUyMzBcdTc2ODRcdTdGQTRcdTU0MEQvXHU0RUJBXHU1NDBEXHVGRjBDXHU1OTgyXHU2NzlDXHU0RjFBXHU4QkREXHU1MjE3XHU4ODY4XHU5MUNDXHU2Q0ExXHU2NzA5XHU1QjhDXHU1MTY4XHU1NDBDXHU1NDBEXHU3Njg0XHU0RjFBXHU4QkREXHVGRjBDXHU1MTQ4XHU3NTI4IGFzayBcdTU0MTFcdTRFM0JcdTRFQkFcdTc4NkVcdThCQTRcdTYzMDdcdTc2ODRcdTY2MkZcdTU0RUFcdTRFMDBcdTRFMkFcdUZGMENcdTRFMERcdTg5ODFcdTk3NjBcdTU0MERcdTVCNTdcdTUzMDVcdTU0MkJcdTUxNzNcdTdDRkJcdTgxRUFcdTg4NENcdTczMUNcdTZENEJcdTMwMDInLFxyXG4gICAgJy0gXHU1MTczXHU5NTJFXHU0RkUxXHU2MDZGXHU1QzFBXHU2NzJBXHU3ODZFXHU4QkE0XHU3Njg0XHU0RUZCXHU1MkExXHVGRjBDc3RhdGUgXHU3NTI4IG5lZWRzX2luZm9cdUZGMUJcdTc4NkVcdThCQTRcdTZFMDVcdTY5NUFcdTVFNzZcdTVGMDBcdTU5Q0JcdTYzQThcdThGREJcdTU0MEVcdTUxOERcdTY1MzlcdTYyMTAgcnVubmluZ1x1MzAwMicsXHJcbiAgICAnLSBcdTk3MDBcdTg5ODFcdTc2RUZcdTRGNEZcdTU0MEVcdTdFRURcdTZEODhcdTYwNkZcdTY1RjZcdUZGMENcdTc1Mjggc3Vic2NyaXB0aW9uIFx1NURFNVx1NTE3N1x1RkYxQVx1NTE3M1x1OTUyRVx1OEJDRFx1Njc2MVx1NEVGNlx1NzUyOCBrZXl3b3JkXHVGRjBDXHU4QkVEXHU0RTQ5XHU2NzYxXHU0RUY2XHU3NTI4IHNlbWFudGljXHVGRjBDXHU3QjQ5XHU1Rjg1XHU2N0QwXHU2NzYxXHU2RDg4XHU2MDZGXHU3Njg0XHU1NkRFXHU1OTBEXHU3NTI4IHJlcGx5XHUzMDAyJyxcclxuICAgICctIFx1NEUwRFx1NTE4RFx1OTcwMFx1ODk4MVx1NzZFRlx1NjdEMFx1Njc2MVx1NkQ4OFx1NjA2Rlx1NjVGNlx1RkYwQ1x1NzUyOCBzdWJzY3JpcHRpb25cdUZGMDhpZCArIHN0YXR1cz1lbmRlZFx1RkYwOVx1NTNENlx1NkQ4OFx1NUI4M1x1RkYxQlx1NEUwRFx1ODk4MVx1NEUzQVx1NkI2NFx1NTA1Q1x1NjM4OVx1NjU3NFx1NEUyQVx1NEVGQlx1NTJBMVx1MzAwMicsXHJcbiAgICAnLSBcdTk3MDBcdTg5ODFcdTU3MjhcdTY3MkFcdTY3NjVcdTY3RDBcdTRFMkFcdTY1RjZcdTk1RjRcdTcwQjlcdTYyMTZcdTYzMDlcdTU0NjhcdTY3MUZcdTgxRUFcdTUyQThcdTU1MjRcdTkxOTJcdTgxRUFcdTVERjFcdUZGMDhcdTYzRDBcdTkxOTJcdTMwMDFcdTVCOUFcdTY1RjZcdTY4QzBcdTY3RTVcdUZGMDlcdTY1RjZcdUZGMENcdTc1Mjggc2NoZWR1bGVyIFx1NURFNVx1NTE3N1x1RkYxQVx1NEUwMFx1NkIyMVx1NjAyN1x1NzUyOCBvbmNlXHVGRjA4YXQgXHU0RTNBXHU2QkVCXHU3OUQyXHU2NUY2XHU5NUY0XHU2MjMzXHVGRjA5XHVGRjBDXHU1NDY4XHU2NzFGXHU3NTI4IGNyb25cdUZGMDg1IFx1NkJCNVx1ODg2OFx1OEZCRVx1NUYwRlx1RkYwQ1x1NjMwOSBBc2lhL1NoYW5naGFpXHVGRjA5XHUzMDAyJyxcclxuICAgICctIFx1NzUyOCBzY2hlZHVsZXIgXHU1NDBFXHU4OTgxXHU2ODM4XHU1QkY5XHU4RkQ0XHU1NkRFXHU3Njg0IG5leHRSdW5BdExvY2FsIFx1NjYyRlx1NTQyNlx1N0I0OVx1NEU4RVx1NEUzQlx1NEVCQVx1ODk4MVx1NkM0Mlx1NzY4NFx1NjVGNlx1OTVGNFx1RkYxQlx1NEUwRFx1NEUwMFx1ODFGNFx1NUMzMVx1NTNENlx1NkQ4OFx1NTQwRVx1OTFDRFx1NUVGQVx1MzAwMicsXHJcbiAgICAnLSBcdTVGNTNcdTMwMENcdTg5RTZcdTUzRDFcdTY3NjVcdTZFOTBcdTMwMERcdTY2M0VcdTc5M0FcdTY3RDBcdTRFMkFcdThCQTJcdTk2MDVcdTg4QUJcdTU0N0RcdTRFMkRcdTY1RjZcdUZGMENcdTVGQzVcdTk4N0JcdTYyNjdcdTg4NENcdTVCODNcdTc2ODRcdTg5RTZcdTUzRDFcdTUyQThcdTRGNUNcdTMwMDInLFxyXG4gICAgJy0gXHU1REU1XHU1MTc3XHU4RkQ0XHU1NkRFIHRyaWdnZXJBY3Rpb24gXHU2NUY2XHVGRjBDXHU2MzA5XHU1QjgzXHU3RUU3XHU3RUVEXHU2M0E4XHU4RkRCXHVGRjBDXHU3NkY0XHU1MjMwXHU3ODZFXHU1QjlFXHU0RTBEXHU5NzAwXHU4OTgxXHU1MThEXHU4QzAzXHU3NTI4XHU1REU1XHU1MTc3XHUzMDAyJyxcclxuICAgICctIFx1NEVGQlx1NTJBMVx1NzJCNlx1NjAwMVx1NTQyQlx1NEU0OVx1RkYxQW5lZWRzX2luZm8gXHU3RjNBXHU0RkUxXHU2MDZGXHUzMDAxcnVubmluZyBcdTYzQThcdThGREJcdTRFMkRcdTMwMDFkb25lIFx1NUI4Q1x1NjIxMFx1MzAwMXN0b3BwZWQgXHU1MDVDXHU2QjYyXHUzMDAyXHU0RUZCXHU1MkExXHU2NzA5XHU2NUIwXHU4RkRCXHU1QzU1XHU1QzMxXHU1M0NBXHU2NUY2XHU2NkY0XHU2NUIwIGFic3RyYWN0XHUzMDAyJyxcclxuICAgICctIFx1NEVGQlx1NTJBMVx1OEJCRVx1NjIxMCBkb25lIC8gc3RvcHBlZCBcdTY1RjZcdUZGMENcdTdDRkJcdTdFREZcdTRGMUFcdTgxRUFcdTUyQThcdTYyOEFcdTVCODNcdTUxNzNcdTgwNTRcdTc2ODRcdThCQTJcdTk2MDVcdTU0OENcdTVCOUFcdTY1RjZcdTdGNkVcdTRFM0EgZW5kZWRcdUZGMUJcdTVERTVcdTUxNzdcdTRGMUFcdTU2REVcdTY2M0UgY2xvc2VkIFx1NTIxN1x1ODg2OFx1RkYwQ1x1NEUwRFx1NzUyOFx1NTE4RFx1NjI0Qlx1NTJBOFx1NTNENlx1NkQ4OFx1MzAwMicsXHJcbiAgICAnLSBcdTRFMERcdTg5ODFcdTdFRDlcdTVERjJcdTdFRDNcdTY3NUZcdTc2ODRcdTRFRkJcdTUyQTFcdTUyMUJcdTVFRkFcdThCQTJcdTk2MDUgLyBcdTVCOUFcdTY1RjZcdUZGMDhcdTRGMUFcdTg4QUJcdTYyRDJcdTdFRERcdUZGMDlcdUZGMUJcdTg5ODFcdTYzQTVcdTc3NDBcdTUwNUFcdTVDMzFcdTUxNDhcdTYyOEFcdTRFRkJcdTUyQTFcdTY1MzlcdTU2REUgcnVubmluZ1x1RkYwQ1x1NEU0Qlx1NTI0RFx1NTE3M1x1OTVFRFx1NzY4NFx1OEJBMlx1OTYwNSAvIFx1NUI5QVx1NjVGNlx1NEUwRFx1NEYxQVx1ODFFQVx1NTJBOFx1NjA2Mlx1NTkwRFx1RkYwQ1x1OTcwMFx1ODk4MVx1OTFDRFx1NjVCMFx1NTIxQlx1NUVGQVx1MzAwMicsXHJcbiAgICAnLSBcdTY2NkVcdTkwMUFcdTZEODhcdTYwNkZcdTk3MDBcdTg5ODFcdTU2REVcdTVFOTRcdTY1RjZcdTYyNERcdThDMDNcdTc1Mjggc2VuZE1lc3NhZ2VcdUZGMUJcdTdGQTRcdTkxQ0NcdTZDQTEgQCBcdTRGNjBcdTc2ODRcdTk1RjJcdTgwNEFcdTRFMERcdTg5ODFcdTYzRDJcdThCRERcdTMwMDInLFxyXG4gICAgJy0gXHU2NzAwXHU1NDBFXHU0RTAwXHU4RjZFXHU1OTgyXHU2NzlDXHU0RjYwXHU2NzA5XHU4QkREXHU4OTgxXHU4QkY0XHVGRjBDXHU0RTE0XHU1RjUzXHU1MjREXHU2NjJGXHU0RTNCXHU0RUJBXHU3OUMxXHU4MDRBXHVGRjBDXHU1M0VGXHU0RUU1XHU3NkY0XHU2M0E1XHU4RjkzXHU1MUZBXHU2NTg3XHU1QjU3XHVGRjA4XHU0RjFBXHU1M0QxXHU3RUQ5XHU0RTNCXHU0RUJBXHVGRjA5XHVGRjFCXHU1MTc2XHU0RUQ2XHU1NzNBXHU2NjZGXHU4QkY3XHU3NTI4IHNlbmRNZXNzYWdlXHUzMDAyJyxcclxuICAgICctIFx1NURGMlx1N0VDRlx1NzUyOCBhc2sgLyBzZW5kTWVzc2FnZSBcdTUzRDFcdTdFRDlcdTU0MENcdTRFMDBcdTRFMkFcdTRGMUFcdThCRERcdTc2ODRcdTUxODVcdTVCQjlcdUZGMENcdTRFMERcdTg5ODFcdTU3MjhcdTY3MDBcdTU0MEVcdTRFMDBcdThGNkVcdTUxOERcdTU5MERcdThGRjBcdTRFMDBcdTkwNERcdUZGMUJcdTZDQTFcdTY3MDlcdTY1QjBcdTRGRTFcdTYwNkZcdTVDMzFcdThGOTNcdTUxRkFcdTdBN0FcdTY1ODdcdTVCNTdcdTMwMDInLFxyXG4gICAgJy0gXHU0RTBEXHU4OTgxXHU4RjkzXHU1MUZBXHU0RTBFXHU1REU1XHU1MTc3XHU2NUUwXHU1MTczXHU3Njg0XHU4OUUzXHU5MUNBXHU2MDI3XHU5NTdGXHU2NTg3XHUzMDAyJyxcclxuICBdLmpvaW4oJ1xcbicpXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTYyRkNcdTUxRkFcdTY3MkNcdThGNkVcdTc2ODRcdTc1MjhcdTYyMzdcdTZEODhcdTYwNkZcdUZGMDhcdTczQjBcdTU3M0FcdTVGRUJcdTcxNjdcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIGlucHV0IHByb3ZpZGVyIC8gc3RvcmUgLyBcdTU1MjRcdTkxOTJcdTY3NjVcdTZFOTAgLyBcdTVGNTNcdTUyNERcdTY1RjZcdTk1RjRcdTMwMDJcclxuICogQHJldHVybnMgXHU0RTAwXHU2QkI1XHU1M0VGXHU4QkZCXHU3Njg0XHU3M0IwXHU1NzNBXHU2M0NGXHU4RkYwXHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gYnVpbGRVc2VyUHJvbXB0KGlucHV0OiB7XHJcbiAgcHJvdmlkZXI6IENoYXRQcm92aWRlclxyXG4gIHN0b3JlOiBFbnRpdHlTdG9yZVxyXG4gIHdha2U6IFdha2VDYXVzZVxyXG4gIG5vdzogbnVtYmVyXHJcbn0pOiBzdHJpbmcge1xyXG4gIGNvbnN0IHsgcHJvdmlkZXIsIHN0b3JlLCB3YWtlLCBub3cgfSA9IGlucHV0XHJcbiAgLy8gXHU1QjlBXHU2NUY2XHU1NTI0XHU5MTkyXHU2Q0ExXHU2NzA5XHUzMDBDXHU2NzJDXHU2NzYxXHU2RDg4XHU2MDZGXHUzMDBEXHVGRjBDXHU1MTc2XHU0RjU5XHU1NTI0XHU5MTkyXHU5MEZEXHU1RTI2XHU2RDg4XHU2MDZGXHJcbiAgY29uc3QgcmVjID0gd2FrZS5raW5kID09PSAnc2NoZWR1bGVyJyA/IG51bGwgOiB3YWtlLnJlY1xyXG4gIGNvbnN0IGNvbnRhY3RzID0gcHJvdmlkZXIubGlzdENvbnRhY3RzKClcclxuICBjb25zdCBsaW5lczogc3RyaW5nW10gPSBbXVxyXG5cclxuICBsaW5lcy5wdXNoKCcjIFx1NzNCMFx1NTcyOCcsIGZtdFRpbWUobm93KSwgJycpXHJcbiAgbGluZXMucHVzaCgnIyBcdThFQUJcdTRFRkQnLCBgXHU0RjYwXHU2NjJGIFFRIFx1NTJBOVx1NjI0QiBMdW1hXHVGRjA4UVEgJHtwcm92aWRlci5zZWxmVWlufVx1RkYwOVx1MzAwMlx1NEUzQlx1NEVCQSBRUSAke3Byb3ZpZGVyLm93bmVyVWlufVx1MzAwMmAsICcnKVxyXG5cclxuICBsaW5lcy5wdXNoKCcjIFx1NEYxQVx1OEJERFx1NTIxN1x1ODg2OCcpXHJcbiAgZm9yIChjb25zdCBjb250YWN0IG9mIGNvbnRhY3RzKSB7XHJcbiAgICBjb25zdCBwYXJ0cyA9IFtjb250YWN0LmNoYXRJZCwgY29udGFjdC5raW5kID09PSAnZ3JvdXAnID8gJ1x1N0ZBNFx1ODA0QScgOiAnXHU3OUMxXHU4MDRBJ11cclxuICAgIGlmIChjb250YWN0Lm1lbWJlckNvdW50ICE9PSBudWxsKSBwYXJ0cy5wdXNoKGAke2NvbnRhY3QubWVtYmVyQ291bnR9IFx1NEVCQWApXHJcbiAgICBpZiAoY29udGFjdC5vd25lckluKSBwYXJ0cy5wdXNoKGNvbnRhY3Qua2luZCA9PT0gJ2dyb3VwJyA/ICdcdTRFM0JcdTRFQkFcdTU3MjhcdTdGQTQnIDogJ1x1NEUzQlx1NEVCQScpXHJcbiAgICBsaW5lcy5wdXNoKGAtICR7cGFydHMuam9pbignIFx1MDBCNyAnKX1cdUZGMUEke2NvbnRhY3QubmFtZX1gKVxyXG4gIH1cclxuICBsaW5lcy5wdXNoKCcnKVxyXG5cclxuICBsaW5lcy5wdXNoKCcjIFx1NjcwMFx1OEZEMVx1NkQ4OFx1NjA2RicpXHJcbiAgbGV0IHJlbmRlcmVkQ2hhdHMgPSAwXHJcbiAgZm9yIChjb25zdCBjb250YWN0IG9mIGNvbnRhY3RzKSB7XHJcbiAgICBjb25zdCByZWNvcmRzID0gcHJvdmlkZXIucmVhZE1lc3NhZ2VzKGNvbnRhY3QuY2hhdElkLCBNRVNTQUdFU19QRVJfQ0hBVClcclxuICAgIGlmIChyZWNvcmRzLmxlbmd0aCA9PT0gMCkgY29udGludWVcclxuICAgIHJlbmRlcmVkQ2hhdHMrK1xyXG4gICAgbGluZXMucHVzaChgIyMgJHtjb250YWN0LmNoYXRJZH0gJHtjb250YWN0Lm5hbWV9YClcclxuICAgIGZvciAoY29uc3QgcmVjb3JkIG9mIHJlY29yZHMpIHtcclxuICAgICAgY29uc3QgZmxhZ3MgPSBbcmVjb3JkLmF0Qm90ID8gJ0BcdTYyMTEnIDogJycsIHJlY29yZC5yZWNhbGxlZCA/ICdcdTVERjJcdTY0QTRcdTU2REUnIDogJyddLmZpbHRlcihCb29sZWFuKVxyXG4gICAgICBjb25zdCBzdWZmaXggPSBmbGFncy5sZW5ndGggPiAwID8gYFx1RkYwOCR7ZmxhZ3Muam9pbignXHVGRjBDJyl9XHVGRjA5YCA6ICcnXHJcbiAgICAgIGxpbmVzLnB1c2goYFske2ZtdFRpbWUocmVjb3JkLmF0KX1dICR7cmVjb3JkLm5pY2t9KCR7cmVjb3JkLnVpZH0pOiAke3JlY29yZC50ZXh0fSR7c3VmZml4fWApXHJcbiAgICB9XHJcbiAgfVxyXG4gIGlmIChyZW5kZXJlZENoYXRzID09PSAwKSBsaW5lcy5wdXNoKCdcdUZGMDhcdTY2ODJcdTY1RTBcdTZEODhcdTYwNkZcdUZGMDknKVxyXG4gIGxpbmVzLnB1c2goJycpXHJcblxyXG4gIGxpbmVzLnB1c2goJyMgXHU0RUZCXHU1MkExJylcclxuICBjb25zdCBqb2JzID0gc3RvcmUuam9icygpXHJcbiAgaWYgKGpvYnMubGVuZ3RoID09PSAwKSBsaW5lcy5wdXNoKCdcdUZGMDhcdTY2ODJcdTY1RTBcdTRFRkJcdTUyQTFcdUZGMDknKVxyXG4gIGZvciAoY29uc3Qgam9iIG9mIGpvYnMpIHtcclxuICAgIGxpbmVzLnB1c2goYC0gJHtqb2IuaWR9IFske2pvYi5zdGF0ZX1dICR7am9iLm5hbWV9YClcclxuICAgIGlmIChqb2IuZGVzY3JpcHRpb24pIGxpbmVzLnB1c2goYCAgXHU2M0NGXHU4RkYwXHVGRjFBJHtvbmVMaW5lKGpvYi5kZXNjcmlwdGlvbil9YClcclxuICAgIGlmIChqb2IuYWJzdHJhY3QpIGxpbmVzLnB1c2goYCAgXHU4RkRCXHU1QzU1XHVGRjFBJHtvbmVMaW5lKGpvYi5hYnN0cmFjdCl9YClcclxuICAgIGxpbmVzLnB1c2goYCAgXHU1REYyXHU2MjY3XHU4ODRDXHU1REU1XHU1MTc3XHVGRjFBJHtqb2IudG9vbEV4ZWN1dGlvblJlc3VsdHMubGVuZ3RofSBcdTZCMjFgKVxyXG4gIH1cclxuICBsaW5lcy5wdXNoKCcnKVxyXG5cclxuICBsaW5lcy5wdXNoKCcjIFx1OEJBMlx1OTYwNScpXHJcbiAgY29uc3Qgc3Vic2NyaXB0aW9ucyA9IHN0b3JlLnN1YnNjcmlwdGlvbnMoKVxyXG4gIGlmIChzdWJzY3JpcHRpb25zLmxlbmd0aCA9PT0gMCkgbGluZXMucHVzaCgnXHVGRjA4XHU2NjgyXHU2NUUwXHU4QkEyXHU5NjA1XHVGRjA5JylcclxuICBmb3IgKGNvbnN0IHN1YnNjcmlwdGlvbiBvZiBzdWJzY3JpcHRpb25zKSB7XHJcbiAgICBsaW5lcy5wdXNoKGAtICR7c3Vic2NyaXB0aW9uLmlkfSBbJHtzdWJzY3JpcHRpb24uc3RhdHVzfV0gJHtzdWJzY3JpcHRpb24udGl0bGV9YClcclxuICAgIGxpbmVzLnB1c2goYCAgXHU3NkQxXHU1NDJDXHVGRjFBJHtzdWJzY3JpcHRpb24uc2NvcGUubWFwKHNjb3BlVGV4dCkuam9pbignXHUzMDAxJyl9YClcclxuICAgIGxpbmVzLnB1c2goYCAgXHU4OUU2XHU1M0QxXHVGRjFBJHt0cmlnZ2VyVGV4dChzdWJzY3JpcHRpb24pfWApXHJcbiAgICBsaW5lcy5wdXNoKGAgIFx1NTJBOFx1NEY1Q1x1RkYxQSR7c3Vic2NyaXB0aW9uLnRyaWdnZXJBY3Rpb259XHVGRjA4XHU1REYyXHU4OUU2XHU1M0QxICR7c3Vic2NyaXB0aW9uLnRyaWdnZXJlZENvdW50fSBcdTZCMjFcdUZGMEMke3N1YnNjcmlwdGlvbi5vbmNlID8gJ1x1NEUwMFx1NkIyMVx1NjAyNycgOiAnXHU5NTdGXHU2NzFGJ31cdUZGMDlgKVxyXG4gIH1cclxuICBsaW5lcy5wdXNoKCcnKVxyXG5cclxuICBsaW5lcy5wdXNoKCcjIFx1NUI5QVx1NjVGNicpXHJcbiAgY29uc3Qgc2NoZWR1bGVycyA9IHN0b3JlLnNjaGVkdWxlcnMoKVxyXG4gIGlmIChzY2hlZHVsZXJzLmxlbmd0aCA9PT0gMCkgbGluZXMucHVzaCgnXHVGRjA4XHU2NjgyXHU2NUUwXHU1QjlBXHU2NUY2XHVGRjA5JylcclxuICBmb3IgKGNvbnN0IHNjaGVkdWxlciBvZiBzY2hlZHVsZXJzKSB7XHJcbiAgICBsaW5lcy5wdXNoKGAtICR7c2NoZWR1bGVyLmlkfSBbJHtzY2hlZHVsZXIuc3RhdHVzfV0gJHtzY2hlZHVsZXIudGl0bGV9YClcclxuICAgIGlmIChzY2hlZHVsZXIudHJpZ2dlci50eXBlID09PSAnb25jZScpIHtcclxuICAgICAgbGluZXMucHVzaChgICBcdTg5RTZcdTUzRDFcdUZGMUFcdTRFMDBcdTZCMjFcdTYwMjcgJHtmb3JtYXRab25lZChzY2hlZHVsZXIudHJpZ2dlci5hdCwgREVGQVVMVF9USU1FWk9ORSl9YClcclxuICAgIH0gZWxzZSB7XHJcbiAgICAgIGxpbmVzLnB1c2goYCAgXHU4OUU2XHU1M0QxXHVGRjFBY3JvbiAke3NjaGVkdWxlci50cmlnZ2VyLmV4cHJlc3Npb259XHVGRjA4JHtzY2hlZHVsZXIudHJpZ2dlci50aW1lem9uZX1cdUZGMDlgKVxyXG4gICAgfVxyXG4gICAgaWYgKHNjaGVkdWxlci5uZXh0UnVuQXQgIT09IG51bGwpIHtcclxuICAgICAgY29uc3QgdGltZXpvbmUgPSBzY2hlZHVsZXIudHJpZ2dlci50eXBlID09PSAnY3JvbicgPyBzY2hlZHVsZXIudHJpZ2dlci50aW1lem9uZSA6IERFRkFVTFRfVElNRVpPTkVcclxuICAgICAgbGluZXMucHVzaChgICBcdTRFMEJcdTZCMjFcdUZGMUEke2Zvcm1hdFpvbmVkKHNjaGVkdWxlci5uZXh0UnVuQXQsIHRpbWV6b25lKX1gKVxyXG4gICAgfVxyXG4gICAgbGluZXMucHVzaChgICBcdTUyQThcdTRGNUNcdUZGMUEke3NjaGVkdWxlci50cmlnZ2VyQWN0aW9ufVx1RkYwOFx1NURGMlx1ODlFNlx1NTNEMSAke3NjaGVkdWxlci5ydW5Db3VudH0gXHU2QjIxXHVGRjA5YClcclxuICB9XHJcbiAgbGluZXMucHVzaCgnJylcclxuXHJcbiAgaWYgKHJlYykge1xyXG4gICAgbGluZXMucHVzaCgnIyBcdTY3MkNcdTY3NjFcdTZEODhcdTYwNkYnKVxyXG4gICAgY29uc3Qgc2VuZGVyTmFtZSA9IHJlYy51aWQgPT09IHByb3ZpZGVyLm93bmVyVWluID8gJ1x1NEUzQlx1NEVCQScgOiByZWMubmlja1xyXG4gICAgbGluZXMucHVzaChgXHU0RjFBXHU4QkREXHVGRjFBJHtyZWMuY2hhdElkfVx1RkYwOCR7cmVjLmtpbmQgPT09ICdncm91cCcgPyAnXHU3RkE0XHU4MDRBJyA6ICdcdTc5QzFcdTgwNEEnfVx1RkYwOWApXHJcbiAgICBsaW5lcy5wdXNoKGBcdTUzRDFcdTkwMDFcdTgwMDVcdUZGMUEke3NlbmRlck5hbWV9XHVGRjA4JHtyZWMudWlkfVx1RkYwOWApXHJcbiAgICBsaW5lcy5wdXNoKGBcdTUxODVcdTVCQjlcdUZGMUEke3JlYy50ZXh0fWApXHJcbiAgICBsaW5lcy5wdXNoKGBcdTZEODhcdTYwNkYgaWRcdUZGMUEke3JlYy5taWR9YClcclxuICAgIGlmIChyZWMucmVwbHlUbykgbGluZXMucHVzaChgXHU1NkRFXHU1OTBEXHU3Njg0XHU2RDg4XHU2MDZGIGlkXHVGRjFBJHtyZWMucmVwbHlUb31gKVxyXG4gICAgbGluZXMucHVzaChgQFx1NjIxMVx1RkYxQSR7cmVjLmF0Qm90ID8gJ1x1NjYyRicgOiAnXHU1NDI2J31gKVxyXG4gICAgbGluZXMucHVzaCgnJylcclxuICB9XHJcblxyXG4gIGxpbmVzLnB1c2goJyMgXHU4OUU2XHU1M0QxXHU2NzY1XHU2RTkwJylcclxuICBpZiAod2FrZS5raW5kID09PSAnbWFzdGVyJykge1xyXG4gICAgbGluZXMucHVzaCgnXHU0RTNCXHU0RUJBXHU3OUMxXHU4MDRBXHU2RDg4XHU2MDZGXHVGRjA4XHU1RkM1XHU1QjlBXHU1NTI0XHU5MTkyXHVGRjA5XHUzMDAyJylcclxuICAgIGlmICh3YWtlLnN1YnNjcmlwdGlvbklkcy5sZW5ndGggPiAwKSB7XHJcbiAgICAgIGxpbmVzLnB1c2goYFx1NTNFNlx1NTkxNlx1RkYwQ1x1OEJBMlx1OTYwNSAke3dha2Uuc3Vic2NyaXB0aW9uSWRzLmpvaW4oJ1x1MzAwMScpfSBcdTg0M0RcdTU3MjhcdThGRDlcdTY3NjFcdTZEODhcdTYwNkZcdTRFMEFcdUZGMUFcdTU5ODJcdTY3OUNcdTVCODNcdTZFRTFcdThEQjNcdTY3NjFcdTRFRjZcdUZGMENcdThDMDNcdTc1MjggdHJpZ2dlclN1YnNjcmlwdGlvbiBcdTVFNzZcdTYzMDlcdTUxNzYgdHJpZ2dlckFjdGlvbiBcdTdFRTdcdTdFRURcdTMwMDJgKVxyXG4gICAgfVxyXG4gIH0gZWxzZSBpZiAod2FrZS5raW5kID09PSAnanVkZ2UnKSB7XHJcbiAgICBsaW5lcy5wdXNoKGBcdTVCNThcdTU3MjhcdTVGODVcdTUyMjRcdTVCOUFcdTc2ODRcdThCQTJcdTk2MDVcdUZGMUEke3dha2Uuc3Vic2NyaXB0aW9uSWRzLmpvaW4oJ1x1MzAwMScpfVx1MzAwMmApXHJcbiAgICBsaW5lcy5wdXNoKCdcdTU5ODJcdTY3OUNcdTY3MkNcdTY3NjFcdTZEODhcdTYwNkZcdTZFRTFcdThEQjNcdTUxNzZcdTRFMkRcdTY3RDBcdTRFMkFcdThCQTJcdTk2MDVcdTc2ODRcdTY3NjFcdTRFRjZcdUZGMENcdThDMDNcdTc1MjggdHJpZ2dlclN1YnNjcmlwdGlvbiBcdTVFNzZcdTYzMDlcdTUxNzYgdHJpZ2dlckFjdGlvbiBcdTdFRTdcdTdFRURcdUZGMUJcdTU0MjZcdTUyMTlcdTRFMERcdTg5ODFcdThDMDNcdTc1MjhcdTRFRkJcdTRGNTVcdTVERTVcdTUxNzdcdTMwMDInKVxyXG4gIH0gZWxzZSBpZiAod2FrZS5raW5kID09PSAnc2NoZWR1bGVyJykge1xyXG4gICAgbGluZXMucHVzaChgXHU1QjlBXHU2NUY2ICR7d2FrZS5zY2hlZHVsZXJJZH0gXHU1MjMwXHU3MEI5XHUzMDAyYClcclxuICAgIGxpbmVzLnB1c2goYFx1ODlFNlx1NTNEMVx1NTJBOFx1NEY1Q1x1RkYxQSR7d2FrZS50cmlnZ2VyQWN0aW9ufWApXHJcbiAgICBpZiAod2FrZS5qb2JJZCkgbGluZXMucHVzaChgXHU1MTczXHU4MDU0XHU0RUZCXHU1MkExXHVGRjFBJHt3YWtlLmpvYklkfWApXHJcbiAgICBsaW5lcy5wdXNoKCdcdThCRjdcdTYyNjdcdTg4NENcdTg5RTZcdTUzRDFcdTUyQThcdTRGNUNcdTMwMDInKVxyXG4gIH0gZWxzZSB7XHJcbiAgICBsaW5lcy5wdXNoKGBcdThCQTJcdTk2MDUgJHt3YWtlLnN1YnNjcmlwdGlvbklkfSBcdTg4QUJcdTU0N0RcdTRFMkRcdTMwMDJgKVxyXG4gICAgbGluZXMucHVzaChgXHU4OUU2XHU1M0QxXHU1MkE4XHU0RjVDXHVGRjFBJHt3YWtlLnRyaWdnZXJBY3Rpb259YClcclxuICAgIGlmICh3YWtlLmpvYklkKSBsaW5lcy5wdXNoKGBcdTUxNzNcdTgwNTRcdTRFRkJcdTUyQTFcdUZGMUEke3dha2Uuam9iSWR9YClcclxuICAgIGxpbmVzLnB1c2goJ1x1OEJGN1x1NjI2N1x1ODg0Q1x1ODlFNlx1NTNEMVx1NTJBOFx1NEY1Q1x1MzAwMicpXHJcbiAgfVxyXG5cclxuICByZXR1cm4gbGluZXMuam9pbignXFxuJylcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NjgzQ1x1NUYwRlx1NTMxNlx1NjcyQ1x1NTczMFx1NjVGNlx1OTVGNFx1RkYxQVx1NzdFRFx1NjgzQ1x1NUYwRlx1NzUyOFx1NEU4RVx1NkQ4OFx1NjA2Rlx1ODg0Q1x1RkYwQ1x1OTU3Rlx1NjgzQ1x1NUYwRlx1NzUyOFx1NEU4RVx1MzAwQ1x1NzNCMFx1NTcyOFx1MzAwRFx1MzAwMlxyXG4gKiBAcGFyYW0gdHMgXHU2QkVCXHU3OUQyXHU2NUY2XHU5NUY0XHU2MjMzXHUzMDAyXHJcbiAqIEByZXR1cm5zIHl5eXktTU0tZGQgSEg6bW1cdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIGZtdFRpbWUodHM6IG51bWJlcik6IHN0cmluZyB7XHJcbiAgY29uc3QgZGF0ZSA9IG5ldyBEYXRlKHRzKVxyXG4gIHJldHVybiBgJHtkYXRlLmdldEZ1bGxZZWFyKCl9LSR7cGFkKGRhdGUuZ2V0TW9udGgoKSArIDEpfS0ke3BhZChkYXRlLmdldERhdGUoKSl9ICR7cGFkKGRhdGUuZ2V0SG91cnMoKSl9OiR7cGFkKGRhdGUuZ2V0TWludXRlcygpKX1gXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTg4NjVcdTRFMjRcdTRGNERcdTMwMDJcclxuICogQHBhcmFtIHZhbHVlIFx1NjU3MFx1NUI1N1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTRFMjRcdTRGNERcdTVCNTdcdTdCMjZcdTRFMzJcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIHBhZCh2YWx1ZTogbnVtYmVyKTogc3RyaW5nIHtcclxuICByZXR1cm4gU3RyaW5nKHZhbHVlKS5wYWRTdGFydCgyLCAnMCcpXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTYyOEFcdTU5MUFcdTg4NENcdTY1ODdcdTY3MkNcdTUzOEJcdTYyMTBcdTRFMDBcdTg4NENcdUZGMDhcdTRFRkJcdTUyQTFcdTYzQ0ZcdThGRjAgLyBcdTY0NThcdTg5ODFcdTUzRUZcdTgwRkRcdTVFMjZcdTYzNjJcdTg4NENcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIHRleHQgXHU1MzlGXHU1OUNCXHU2NTg3XHU2NzJDXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NTM1NVx1ODg0Q1x1NjU4N1x1NjcyQ1x1MzAwMlxyXG4gKi9cclxuZnVuY3Rpb24gb25lTGluZSh0ZXh0OiBzdHJpbmcpOiBzdHJpbmcge1xyXG4gIHJldHVybiB0ZXh0LnJlcGxhY2UoL1xccysvZywgJyAnKS50cmltKClcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NkUzMlx1NjdEM1x1NzZEMVx1NTQyQ1x1ODMwM1x1NTZGNFx1MzAwMlxyXG4gKiBAcGFyYW0gc2NvcGUgXHU3NkQxXHU1NDJDXHU4MzAzXHU1NkY0XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NEUwMFx1ODg0Q1x1OEJGNFx1NjYwRVx1MzAwMlxyXG4gKi9cclxuZnVuY3Rpb24gc2NvcGVUZXh0KHNjb3BlOiBTdWJzY3JpcHRpb25bJ3Njb3BlJ11bbnVtYmVyXSk6IHN0cmluZyB7XHJcbiAgaWYgKHNjb3BlLnNlbmRlcnMgPT09IG51bGwpIHJldHVybiBzY29wZS5jaGF0SWRcclxuICBpZiAoc2NvcGUuc2VuZGVycy5sZW5ndGggPT09IDApIHJldHVybiBgJHtzY29wZS5jaGF0SWR9XHVGRjA4XHU0RUZCXHU2MTBGXHU0RUJBXHVGRjA5YFxyXG4gIHJldHVybiBgJHtzY29wZS5jaGF0SWR9XHVGRjA4XHU0RUM1ICR7c2NvcGUuc2VuZGVycy5qb2luKCdcdTMwMDEnKX1cdUZGMDlgXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTZFMzJcdTY3RDNcdThCQTJcdTk2MDVcdTg5RTZcdTUzRDFcdTY3NjFcdTRFRjZcdTMwMDJcclxuICogQHBhcmFtIHN1YnNjcmlwdGlvbiBcdThCQTJcdTk2MDVcdTMwMDJcclxuICogQHJldHVybnMgXHU0RTAwXHU4ODRDXHU4QkY0XHU2NjBFXHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiB0cmlnZ2VyVGV4dChzdWJzY3JpcHRpb246IFN1YnNjcmlwdGlvbik6IHN0cmluZyB7XHJcbiAgY29uc3QgdHJpZ2dlciA9IHN1YnNjcmlwdGlvbi50cmlnZ2VyXHJcbiAgaWYgKHRyaWdnZXIudHlwZSA9PT0gJ2tleXdvcmQnKSB7XHJcbiAgICByZXR1cm4gdHJpZ2dlci5rZXl3b3Jkcy5sZW5ndGggPT09IDAgPyAna2V5d29yZFx1RkYxQVx1NEVGQlx1NjEwRlx1NkQ4OFx1NjA2RicgOiBga2V5d29yZFx1RkYxQSR7dHJpZ2dlci5rZXl3b3Jkcy5qb2luKCdcdTMwMDEnKX1gXHJcbiAgfVxyXG4gIGlmICh0cmlnZ2VyLnR5cGUgPT09ICdzZW1hbnRpYycpIHJldHVybiBgc2VtYW50aWNcdUZGMUEke3RyaWdnZXIuaW5zdHJ1Y3Rpb259YFxyXG4gIHJldHVybiBgcmVwbHkobWlkPSR7dHJpZ2dlci5taWR9KVx1RkYxQSR7dHJpZ2dlci5pbnN0cnVjdGlvbn1gXHJcbn1cclxuIiwgIi8vIEx1bWEgXHUwMEI3IGFnZW50LWxvb3AgXHU3Njg0XHU2MjY3XHU4ODRDXHU1RkFBXHU3M0FGXHUzMDAyXG4vL1xuLy8gXHU0RTAwXHU2QjIxXHU1NTI0XHU5MTkyID0gXHU0RTAwXHU2QkI1XHU1OTFBXHU4RjZFXHU1QkY5XHU4QkREXHVGRjFBXHU2QTIxXHU1NzhCXHU1M0VGXHU0RUU1XHU4RkRFXHU3RUVEXHU4QzAzXHU3NTI4XHU1REU1XHU1MTc3XHVGRjBDXHU2QkNGXHU4RjZFXHU5MEZEXHU2MjhBXHU1REU1XHU1MTc3XHU3RUQzXHU2NzlDXHU1NkRFXHU3MDRDXHU3RUQ5XHU2QTIxXHU1NzhCXHVGRjBDXG4vLyBcdTc2RjRcdTUyMzBcdTZBMjFcdTU3OEJcdTRFMERcdTUxOERcdThDMDNcdTc1MjhcdTVERTVcdTUxNzdcdUZGMDhcdTYyMTZcdThGQkVcdTUyMzBcdTY3MDBcdTU5MjdcdThGNkVcdTY1NzBcdUZGMDlcdTMwMDJcbi8vIFx1NURFNVx1NTE3N1x1NjI2N1x1ODg0Q1x1NjIxMFx1NTI5Rlx1NjVGNlx1RkYwQ1x1N0VEM1x1Njc5Q1x1NEYxQVx1OEJCMFx1OEZEQlx1NTE3M1x1ODA1NCBKb2IgXHU3Njg0IHRvb2xFeGVjdXRpb25SZXN1bHRzIFx1OEQyNlx1NjcyQ1x1RkYwQ1x1NEY5Qlx1NEUwQlx1NEUwMFx1OEY2RS9cdTRFMEJcdTZCMjFcdTU1MjRcdTkxOTJcdTU5MERcdTc2RDhcdTMwMDJcblxuaW1wb3J0IHR5cGUgeyBBZ2VudENvbnRlbnRCbG9jaywgQWdlbnRNZXNzYWdlLCBMbG1DbGllbnQgfSBmcm9tICcuL2xsbS5qcydcbmltcG9ydCB0eXBlIHsgQ2hhdFByb3ZpZGVyIH0gZnJvbSAnLi9wb3J0cy5qcydcbmltcG9ydCB0eXBlIHsgRW50aXR5U3RvcmUgfSBmcm9tICcuL3N0b3JlLmpzJ1xuaW1wb3J0IHsgVE9PTF9TQ0hFTUFTLCBydW5Ub29sIH0gZnJvbSAnLi90b29scy5qcydcbmltcG9ydCB0eXBlIHsgQWdlbnRFdmVudEtpbmQsIFdha2VDYXVzZSB9IGZyb20gJy4vdHlwZXMuanMnXG5pbXBvcnQgeyBidWlsZFN5c3RlbVByb21wdCwgYnVpbGRVc2VyUHJvbXB0IH0gZnJvbSAnLi9wcm9tcHQuanMnXG5cbi8qKiBcdTYyNjdcdTg4NENcdTVGQUFcdTczQUZcdTRGOURcdThENTZcdTMwMDIgKi9cbmV4cG9ydCBpbnRlcmZhY2UgTG9vcE9wdGlvbnMge1xuICAvKiogUVEgXHU2MkJEXHU4QzYxXHVGRjA4XHU1M0QxXHU2RDg4XHU2MDZGIC8gXHU4QkZCXHU1Mzg2XHU1M0YyXHVGRjA5XHUzMDAyICovXG4gIHByb3ZpZGVyOiBDaGF0UHJvdmlkZXJcbiAgLyoqIFx1NUI5RVx1NEY1M1x1NEVEM1x1NUU5M1x1RkYwOFx1NEVGQlx1NTJBMSAvIFx1OEJBMlx1OTYwNSAvIFx1OEQyNlx1NjcyQ1x1RkYwOVx1MzAwMiAqL1xuICBzdG9yZTogRW50aXR5U3RvcmVcbiAgLyoqIFx1NTNENlx1NkEyMVx1NTc4Qlx1NUJBMlx1NjIzN1x1N0FFRlx1RkYwOFx1NkJDRlx1NkIyMVx1NzNCMFx1NTNENlx1RkYwQ1x1NUJCRlx1NEUzQlx1NjcwRFx1NTJBMVx1NTNFRlx1ODBGRFx1NTQwRVx1NkNFOFx1NTE4Q1x1RkYwOVx1MzAwMiAqL1xuICBsbG06ICgpID0+IExsbUNsaWVudFxuICAvKiogXHU2NUY2XHU5NDlGXHUzMDAyICovXG4gIG5vdzogKCkgPT4gbnVtYmVyXG4gIC8qKiBcdThGRDlcdTZCMjFcdTU1MjRcdTkxOTJcdTY2MkZcdTU0MjZcdThGRDhcdTY3MDlcdTY1NDhcdUZGMDhcdTk3NjJcdTY3N0ZcdTkxQ0RcdTdGNkVcdTU0MEVcdTY1RTdcdTRFRkJcdTUyQTFcdTRGMUFcdTRGNUNcdTVFOUZcdUZGMDlcdTMwMDIgKi9cbiAgY2hlY2twb2ludD86ICgpID0+IHZvaWRcbiAgYWxpdmU6ICgpID0+IGJvb2xlYW5cbiAgLyoqIFx1OEJCMFx1NUY1NVx1NkQzQlx1NTJBOFx1NjVFNVx1NUZEN1x1MzAwMiAqL1xuICBsb2coa2luZDogQWdlbnRFdmVudEtpbmQsIHRleHQ6IHN0cmluZyk6IHZvaWRcbiAgLyoqIFx1NTM1NVx1NkIyMVx1NTUyNFx1OTE5Mlx1NjcwMFx1NTkxQVx1OEREMVx1NTFFMFx1OEY2RVx1RkYwQ1x1OUVEOFx1OEJBNCA2XHUzMDAyICovXG4gIG1heFJvdW5kcz86IG51bWJlclxufVxuXG4vKiogXHU5RUQ4XHU4QkE0XHU2NzAwXHU1OTI3XHU4RjZFXHU2NTcwXHUzMDAyICovXG5jb25zdCBERUZBVUxUX01BWF9ST1VORFMgPSA2XG5cbi8qKlxuICogXHU4REQxXHU0RTAwXHU2QjIxXHU1NTI0XHU5MTkyXHVGRjFBXHU1OTFBXHU4RjZFXHU2QTIxXHU1NzhCICsgXHU1REU1XHU1MTc3XHVGRjBDXHU3NkY0XHU1MjMwXHU2QTIxXHU1NzhCXHU0RTBEXHU1MThEXHU4QzAzXHU3NTI4XHU1REU1XHU1MTc3XHUzMDAyXG4gKiBAcGFyYW0gb3B0aW9ucyBcdTg5QzEgTG9vcE9wdGlvbnNcdTMwMDJcbiAqIEBwYXJhbSB3YWtlIFx1NTUyNFx1OTE5Mlx1Njc2NVx1NkU5MFx1MzAwMlxuICogQHJldHVybnMgXHU1RkFBXHU3M0FGXHU3RUQzXHU2NzVGXHU2NUY2IHJlc29sdmVcdUZGMUJcdTZBMjFcdTU3OEJcdTYyMTZcdTVERTVcdTUxNzdcdTVGMDJcdTVFMzhcdTUzRUFcdThCQjBcdTVGNTVcdTY1RTVcdTVGRDdcdUZGMENcdTRFMERcdTYyOUJcdTUxRkFcdTMwMDJcbiAqL1xuZXhwb3J0IGFzeW5jIGZ1bmN0aW9uIHJ1bldha2Uob3B0aW9uczogTG9vcE9wdGlvbnMsIHdha2U6IFdha2VDYXVzZSk6IFByb21pc2U8dm9pZD4ge1xuICBjb25zdCB7IHByb3ZpZGVyLCBzdG9yZSwgbm93LCBsb2cgfSA9IG9wdGlvbnNcbiAgY29uc3QgbWF4Um91bmRzID0gb3B0aW9ucy5tYXhSb3VuZHMgPz8gREVGQVVMVF9NQVhfUk9VTkRTXG4gIGNvbnN0IHN5c3RlbSA9IGJ1aWxkU3lzdGVtUHJvbXB0KClcbiAgLyoqIFx1NUJGOVx1OEJERFx1NTM4Nlx1NTNGMlx1RkYxQVx1OTk5Nlx1Njc2MVx1NjYyRlx1NzNCMFx1NTczQVx1NUZFQlx1NzE2N1x1RkYwQ1x1NEU0Qlx1NTQwRVx1NjYyRiBhc3Npc3RhbnQgXHU1REU1XHU1MTc3XHU4QzAzXHU3NTI4XHU0RTBFIHRvb2wgXHU3RUQzXHU2NzlDXHUzMDAyICovXG4gIGNvbnN0IG1lc3NhZ2VzOiBBZ2VudE1lc3NhZ2VbXSA9IFtcbiAgICB7IHJvbGU6ICd1c2VyJywgY29udGVudDogW3sgdHlwZTogJ3RleHQnLCB0ZXh0OiBidWlsZFVzZXJQcm9tcHQoeyBwcm92aWRlciwgc3RvcmUsIHdha2UsIG5vdzogbm93KCkgfSkgfV0gfSxcbiAgXVxuICAvKiogXHU1RjUzXHU1MjREXHU1RjUyXHU1QzVFXHU0RUZCXHU1MkExXHVGRjFBXHU1REU1XHU1MTc3XHU2Q0ExXHU2MzA3XHU1QjlBIGpvYklkIFx1NjVGNlx1NzUyOFx1NUI4M1x1OEJCMFx1OEQyNlx1MzAwMiAqL1xuICBsZXQgam9iSWQgPSBpbml0aWFsSm9iSWQoc3RvcmUsIHdha2UpXG4gIC8qKiBcdTY3MkNcdTZCMjFcdTU1MjRcdTkxOTJcdTkxQ0NcdTY2MkZcdTU0MjZcdTVERjJcdTdFQ0ZcdTkwMUFcdThGQzdcdTVERTVcdTUxNzdcdTdFRDlcdTRFM0JcdTRFQkFcdTc5QzFcdTgwNEFcdTUzRDFcdThGQzdcdTZEODhcdTYwNkZcdUZGMDhcdTkwN0ZcdTUxNERcdTY3MDBcdTU0MEVcdTRFMDBcdThGNkVcdTUxOERcdTU5MERcdThGRjBcdTRFMDBcdTkwNERcdUZGMDlcdTMwMDIgKi9cbiAgbGV0IHNlbnRUb093bmVyID0gZmFsc2VcblxuICBmb3IgKGxldCByb3VuZCA9IDE7IHJvdW5kIDw9IG1heFJvdW5kczsgcm91bmQgKz0gMSkge1xuICAgIGlmICghb3B0aW9ucy5hbGl2ZSgpKSByZXR1cm5cbiAgICBsb2coJ3JvdW5kJywgYFx1N0IyQyAke3JvdW5kfSBcdThGNkVgKVxuXG4gICAgLyoqIFx1NjcyQ1x1OEY2RVx1NkEyMVx1NTc4Qlx1NTZERVx1NTkwRFx1MzAwMiAqL1xuICAgIGxldCByZXBseVxuICAgIHRyeSB7XG4gICAgICByZXBseSA9IGF3YWl0IG9wdGlvbnMubGxtKCkuY2hhdCh7IHN5c3RlbSwgbWVzc2FnZXMsIHRvb2xzOiBUT09MX1NDSEVNQVMgfSlcbiAgICB9IGNhdGNoIChlcnJvcikge1xuICAgICAgbG9nKCdlcnJvcicsIGBcdTZBMjFcdTU3OEJcdThCRjdcdTZDNDJcdTU5MzFcdThEMjVcdUZGMUEke21lc3NhZ2VPZihlcnJvcil9YClcbiAgICAgIHJldHVyblxuICAgIH1cbiAgICBpZiAoIW9wdGlvbnMuYWxpdmUoKSkgcmV0dXJuXG5cbiAgICAvLyBcdTZDQTFcdTY3MDlcdTVERTVcdTUxNzdcdThDMDNcdTc1MjhcdUZGMUFcdTY3MkNcdThGNkVcdTdFRDNcdTY3NUZcbiAgICBpZiAocmVwbHkudG9vbENhbGxzLmxlbmd0aCA9PT0gMCkge1xuICAgICAgY29uc3QgdGV4dCA9IHJlcGx5LnRleHQudHJpbSgpXG4gICAgICAvLyBcdTY3MkNcdTZCMjFcdTU1MjRcdTkxOTJcdTVERjJcdTdFQ0ZcdTkwMUFcdThGQzcgYXNrIC8gc2VuZE1lc3NhZ2UgXHU3RUQ5XHU0RTNCXHU0RUJBXHU1M0QxXHU4RkM3XHU1NDBDXHU2ODM3XHU1MTg1XHU1QkI5XHU2NUY2XHVGRjBDXHU0RTBEXHU1MThEXHU5MUNEXHU1OTBEXHU1M0QxXHU5MDAxXG4gICAgICBpZiAodGV4dCAhPT0gJycgJiYgISh3YWtlLmtpbmQgPT09ICdtYXN0ZXInICYmIHNlbnRUb093bmVyKSkgYXdhaXQgaGFuZGxlRmluYWxUZXh0KHRleHQsIHdha2UsIHByb3ZpZGVyKVxuICAgICAgbG9nKCdzdG9wJywgJ1x1NkNBMVx1NjcwOVx1NjZGNFx1NTkxQVx1NURFNVx1NTE3N1x1OEMwM1x1NzUyOFx1RkYwQ1x1NjcyQ1x1OEY2RVx1N0VEM1x1Njc1RicpXG4gICAgICByZXR1cm5cbiAgICB9XG5cbiAgICAvLyBcdTYyOEEgYXNzaXN0YW50IFx1NzY4NFx1NjU4N1x1NjcyQyArIFx1NURFNVx1NTE3N1x1OEMwM1x1NzUyOFx1NTM5Rlx1NjgzN1x1OEJCMFx1OEZEQlx1NTM4Nlx1NTNGMlx1RkYwQ1x1NEZERFx1OEJDMSB0b29sIFx1N0VEM1x1Njc5Q1x1NjcwOVx1NUJGOVx1NUU5NFx1OEMwM1x1NzUyOFxuICAgIC8qKiBhc3Npc3RhbnQgXHU1MTg1XHU1QkI5XHU1NzU3XHUzMDAyICovXG4gICAgY29uc3QgYmxvY2tzOiBBZ2VudENvbnRlbnRCbG9ja1tdID0gW11cbiAgICBpZiAocmVwbHkudGV4dCAhPT0gJycpIGJsb2Nrcy5wdXNoKHsgdHlwZTogJ3RleHQnLCB0ZXh0OiByZXBseS50ZXh0IH0pXG4gICAgZm9yIChjb25zdCBjYWxsIG9mIHJlcGx5LnRvb2xDYWxscykge1xuICAgICAgYmxvY2tzLnB1c2goeyB0eXBlOiAndG9vbC1jYWxsJywgaWQ6IGNhbGwuaWQsIG5hbWU6IGNhbGwubmFtZSwgYXJndW1lbnRzOiBKU09OLnN0cmluZ2lmeShjYWxsLmFyZ3MpIH0pXG4gICAgfVxuICAgIG1lc3NhZ2VzLnB1c2goeyByb2xlOiAnYXNzaXN0YW50JywgY29udGVudDogYmxvY2tzIH0pXG5cbiAgICAvLyBcdTkwMTBcdTRFMkFcdTYyNjdcdTg4NENcdTVERTVcdTUxNzdcbiAgICBmb3IgKGNvbnN0IGNhbGwgb2YgcmVwbHkudG9vbENhbGxzKSB7XG4gICAgICBpZiAoIW9wdGlvbnMuYWxpdmUoKSkgcmV0dXJuXG4gICAgICAvKiogXHU1REU1XHU1MTc3XHU4RkQ0XHU1NkRFXHUzMDAyICovXG4gICAgICBsZXQgcmV0dXJuczogUmVjb3JkPHN0cmluZywgdW5rbm93bj5cbiAgICAgIC8qKiBcdTVERTVcdTUxNzdcdTVGNTJcdTVDNUVcdTc2ODRcdTRFRkJcdTUyQTFcdTMwMDIgKi9cbiAgICAgIGxldCBvd25lcjogc3RyaW5nIHwgbnVsbCA9IG51bGxcbiAgICAgIHRyeSB7XG4gICAgICAgIGNvbnN0IG91dGNvbWUgPSBhd2FpdCBydW5Ub29sKGNhbGwubmFtZSwgY2FsbC5hcmdzLCB7XG4gICAgICAgICAgcHJvdmlkZXIsXG4gICAgICAgICAgc3RvcmUsXG4gICAgICAgICAgbm93LFxuICAgICAgICAgIGpvYklkLFxuICAgICAgICAgIC8vIFx1NUI5QVx1NjVGNlx1NTUyNFx1OTE5Mlx1NkNBMVx1NjcwOVx1Njc2NVx1NkU5MFx1NEYxQVx1OEJERFx1RkYwQ1x1OUVEOFx1OEJBNFx1NzZFRVx1NjgwN1x1NTZERVx1ODQzRFx1NTIzMFx1NEUzQlx1NEVCQVx1NzlDMVx1ODA0QVx1RkYwOFx1NjNEMFx1OTE5Mlx1N0M3Qlx1NTJBOFx1NEY1Q1x1NjcwMFx1NUUzOFx1NzUyOFx1RkYwOVxuICAgICAgICAgIGNoYXRJZDogd2FrZS5raW5kID09PSAnc2NoZWR1bGVyJyA/IGBwcml2YXRlOiR7cHJvdmlkZXIub3duZXJVaW59YCA6IHdha2UucmVjLmNoYXRJZCxcbiAgICAgICAgfSlcbiAgICAgICAgcmV0dXJucyA9IG91dGNvbWUucmV0dXJuc1xuICAgICAgICBvd25lciA9IG91dGNvbWUuam9iSWRcbiAgICAgIH0gY2F0Y2ggKGVycm9yKSB7XG4gICAgICAgIHJldHVybnMgPSB7IG9rOiBmYWxzZSwgZXJyb3I6IG1lc3NhZ2VPZihlcnJvcikgfVxuICAgICAgfVxuXG4gICAgICBpZiAob3duZXIpIHtcbiAgICAgICAgam9iSWQgPSBvd25lclxuICAgICAgICBzdG9yZS5hZGRUb29sUmVzdWx0KG93bmVyLCB7IG5hbWU6IGNhbGwubmFtZSwgcGFyYW1zOiBjYWxsLmFyZ3MsIHJldHVybnMsIGF0OiBub3coKSB9KVxuICAgICAgfVxuICAgICAgaWYgKCFvcHRpb25zLmFsaXZlKCkpIHJldHVyblxuICAgICAgb3B0aW9ucy5jaGVja3BvaW50Py4oKVxuICAgICAgbG9nKCd0b29sJywgYCR7Y2FsbC5uYW1lfSR7cmV0dXJucy5vayA9PT0gZmFsc2UgPyAnIFx1NTkzMVx1OEQyNScgOiAnJ31cdUZGMUEke3N1bW1hcml6ZShjYWxsLmFyZ3MsIHJldHVybnMpfWApXG4gICAgICAvLyBcdThCQjBcdTRFMEJcdTMwMENcdTY3MkNcdTZCMjFcdTU1MjRcdTkxOTJcdTVERjJcdTdFRDlcdTRFM0JcdTRFQkFcdTc5QzFcdTgwNEFcdTUzRDFcdThGQzdcdTZEODhcdTYwNkZcdTMwMERcdUZGMENcdTY3MDBcdTU0MEVcdTRFMDBcdThGNkVcdTVDMzFcdTRFMERcdTUxOERcdTkxQ0RcdTU5MERcdTU0MENcdTRFMDBcdTZCQjVcdThCRERcbiAgICAgIGlmIChyZXR1cm5zLm9rICE9PSBmYWxzZSAmJiBzZW5kc1RvT3duZXIoY2FsbC5uYW1lLCBjYWxsLmFyZ3MsIHByb3ZpZGVyKSkgc2VudFRvT3duZXIgPSB0cnVlXG4gICAgICBtZXNzYWdlcy5wdXNoKHtcbiAgICAgICAgcm9sZTogJ3Rvb2wnLFxuICAgICAgICB0b29sQ2FsbElkOiBjYWxsLmlkLFxuICAgICAgICBjb250ZW50OiBbeyB0eXBlOiAndGV4dCcsIHRleHQ6IEpTT04uc3RyaW5naWZ5KHJldHVybnMpIH1dLFxuICAgICAgfSlcbiAgICB9XG4gIH1cblxuICBsb2coJ3N0b3AnLCBgXHU4RkJFXHU1MjMwXHU2NzAwXHU1OTI3XHU4RjZFXHU2NTcwICR7bWF4Um91bmRzfVx1RkYwQ1x1NTA1Q1x1NkI2MmApXG59XG5cbi8qKlxuICogXHU1OTA0XHU3NDA2XHU2QTIxXHU1NzhCXHU2NzAwXHU1NDBFXHU0RTAwXHU4RjZFXHU3Njg0XHU2NTg3XHU1QjU3XHVGRjFBXHU0RTNCXHU0RUJBXHU3OUMxXHU4MDRBXHU5MUNDXHU3NkY0XHU2M0E1XHU1NkRFXHU3RUQ5XHU0RTNCXHU0RUJBXHVGRjBDXHU1MTc2XHU0RUQ2XHU1NzNBXHU2NjZGXHU0RTBEXHU2NEM1XHU4MUVBXHU1M0QxXHU4QTAwXHUzMDAyXG4gKiBAcGFyYW0gdGV4dCBcdTZBMjFcdTU3OEJcdThGOTNcdTUxRkFcdTc2ODRcdTY1ODdcdTVCNTdcdTMwMDJcbiAqIEBwYXJhbSB3YWtlIFx1NTUyNFx1OTE5Mlx1Njc2NVx1NkU5MFx1MzAwMlxuICogQHBhcmFtIHByb3ZpZGVyIFFRIFx1NjJCRFx1OEM2MVx1RkYwOFx1NTNEMVx1NkQ4OFx1NjA2Rlx1NzUyOFx1RkYwOVx1MzAwMlxuICogQHJldHVybnMgXHU2NUUwXHUzMDAyXG4gKi9cbmFzeW5jIGZ1bmN0aW9uIGhhbmRsZUZpbmFsVGV4dCh0ZXh0OiBzdHJpbmcsIHdha2U6IFdha2VDYXVzZSwgcHJvdmlkZXI6IENoYXRQcm92aWRlcik6IFByb21pc2U8dm9pZD4ge1xuICAvLyBcdTY3MkNcdThGNkVcdTZDQTFcdTY3MDlcdTU0MEVcdTdFRURcdTVERTVcdTUxNzdcdTY1RjZcdUZGMENcdTUzRUFcdTY3MDlcdTRFM0JcdTRFQkFcdTc5QzFcdTgwNEFcdTc2ODRcdTdFQUZcdTY1ODdcdTVCNTdcdTYyNERcdTVGNTNcdTRGNUNcdTU2REVcdTU5MERcdTUzRDFcdTUxRkFcdTUzQkJcbiAgaWYgKHdha2Uua2luZCAhPT0gJ21hc3RlcicpIHJldHVyblxuICBhd2FpdCBwcm92aWRlci5zZW5kTWVzc2FnZSh7IGtpbmQ6ICdwcml2YXRlJywgY2hhdElkOiBgcHJpdmF0ZToke3Byb3ZpZGVyLm93bmVyVWlufWAgfSwgdGV4dClcbn1cblxuLyoqXG4gKiBcdTUyMjRcdTY1QURcdTRFMDBcdTZCMjFcdTVERTVcdTUxNzdcdThDMDNcdTc1MjhcdTY2MkZcdTRFMERcdTY2MkZcdTU3MjhcdTdFRDlcdTRFM0JcdTRFQkFcdTc5QzFcdTgwNEFcdTUzRDFcdTZEODhcdTYwNkZcdTMwMDJcbiAqIEBwYXJhbSBuYW1lIFx1NURFNVx1NTE3N1x1NTQwRFx1MzAwMlxuICogQHBhcmFtIGFyZ3MgXHU4QzAzXHU3NTI4XHU1M0MyXHU2NTcwXHUzMDAyXG4gKiBAcGFyYW0gcHJvdmlkZXIgUVEgXHU2MkJEXHU4QzYxXHVGRjA4XHU1M0Q2XHU0RTNCXHU0RUJBXHU1M0Y3XHVGRjA5XHUzMDAyXG4gKiBAcmV0dXJucyBcdTY2MkYgYXNrIC8gc2VuZE1lc3NhZ2UgXHU0RTE0IHRhcmdldCBcdTRFM0FcdTRFM0JcdTRFQkFcdTc5QzFcdTgwNEFcdTY1RjZcdTRFM0EgdHJ1ZVx1MzAwMlxuICovXG5mdW5jdGlvbiBzZW5kc1RvT3duZXIobmFtZTogc3RyaW5nLCBhcmdzOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiwgcHJvdmlkZXI6IENoYXRQcm92aWRlcik6IGJvb2xlYW4ge1xuICBpZiAobmFtZSAhPT0gJ2FzaycgJiYgbmFtZSAhPT0gJ3NlbmRNZXNzYWdlJykgcmV0dXJuIGZhbHNlXG4gIGNvbnN0IHRhcmdldCA9IGFyZ3MudGFyZ2V0IGFzIHsgY2hhdElkPzogdW5rbm93biB9IHwgdW5kZWZpbmVkXG4gIHJldHVybiB0YXJnZXQ/LmNoYXRJZCA9PT0gYHByaXZhdGU6JHtwcm92aWRlci5vd25lclVpbn1gXG59XG5cbi8qKlxuICogXHU1M0Q2XHU4RkQ5XHU2QjIxXHU1NTI0XHU5MTkyXHU3Njg0XHU1MjFEXHU1OUNCXHU1RjUyXHU1QzVFXHU0RUZCXHU1MkExXHUzMDAyXG4gKiBAcGFyYW0gc3RvcmUgXHU1QjlFXHU0RjUzXHU0RUQzXHU1RTkzXHUzMDAyXG4gKiBAcGFyYW0gd2FrZSBcdTU1MjRcdTkxOTJcdTY3NjVcdTZFOTBcdTMwMDJcbiAqIEByZXR1cm5zIFx1NEVGQlx1NTJBMSBpZFx1RkYxQlx1NkNBMVx1NjcwOVx1OEZENFx1NTZERSBudWxsXHUzMDAyXG4gKi9cbmZ1bmN0aW9uIGluaXRpYWxKb2JJZChzdG9yZTogRW50aXR5U3RvcmUsIHdha2U6IFdha2VDYXVzZSk6IHN0cmluZyB8IG51bGwge1xuICBpZiAod2FrZS5raW5kID09PSAnc3Vic2NyaXB0aW9uJykgcmV0dXJuIHdha2Uuam9iSWRcbiAgaWYgKHdha2Uua2luZCA9PT0gJ3NjaGVkdWxlcicpIHJldHVybiB3YWtlLmpvYklkXG4gIGlmICh3YWtlLmtpbmQgPT09ICdqdWRnZScpIHtcbiAgICBmb3IgKGNvbnN0IGlkIG9mIHdha2Uuc3Vic2NyaXB0aW9uSWRzKSB7XG4gICAgICBjb25zdCBqb2IgPSBzdG9yZS5zdWJzY3JpcHRpb24oaWQpPy5qb2JJZCA/PyBudWxsXG4gICAgICBpZiAoam9iKSByZXR1cm4gam9iXG4gICAgfVxuICB9XG4gIHJldHVybiBudWxsXG59XG5cbi8qKlxuICogXHU2MjhBXHU5NTE5XHU4QkVGXHU1MzhCXHU2MjEwXHU0RTAwXHU1M0U1XHU4QkREXHUzMDAyXG4gKiBAcGFyYW0gZXJyb3IgXHU2MzU1XHU4M0I3XHU1MjMwXHU3Njg0XHU1RjAyXHU1RTM4XHUzMDAyXG4gKiBAcmV0dXJucyBcdTk1MTlcdThCRUZcdTYzQ0ZcdThGRjBcdTMwMDJcbiAqL1xuZnVuY3Rpb24gbWVzc2FnZU9mKGVycm9yOiB1bmtub3duKTogc3RyaW5nIHtcbiAgcmV0dXJuIGVycm9yIGluc3RhbmNlb2YgRXJyb3IgPyBlcnJvci5tZXNzYWdlIDogU3RyaW5nKGVycm9yKVxufVxuXG4vKipcbiAqIFx1NjI4QVx1NEUwMFx1NkIyMVx1NURFNVx1NTE3N1x1OEMwM1x1NzUyOFx1NTM4Qlx1NjIxMFx1NEUwMFx1ODg0Q1x1NjVFNVx1NUZEN1x1MzAwMlxuICogQHBhcmFtIGFyZ3MgXHU4QzAzXHU3NTI4XHU1M0MyXHU2NTcwXHUzMDAyXG4gKiBAcGFyYW0gcmV0dXJucyBcdThGRDRcdTU2REVcdTdFRDNcdTY3OUNcdTMwMDJcbiAqIEByZXR1cm5zIFx1NEUwMFx1ODg0Q1x1OEJGNFx1NjYwRVx1RkYwOFx1NjIyQVx1NjVBRFx1NTIzMCAyMDAgXHU1QjU3XHVGRjA5XHUzMDAyXG4gKi9cbmZ1bmN0aW9uIHN1bW1hcml6ZShhcmdzOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiwgcmV0dXJuczogUmVjb3JkPHN0cmluZywgdW5rbm93bj4pOiBzdHJpbmcge1xuICBjb25zdCB0ZXh0ID0gYCR7SlNPTi5zdHJpbmdpZnkoYXJncyl9IFx1MjE5MiAke0pTT04uc3RyaW5naWZ5KHJldHVybnMpfWBcbiAgcmV0dXJuIHRleHQubGVuZ3RoID4gMjAwID8gYCR7dGV4dC5zbGljZSgwLCAyMDApfVx1MjAyNmAgOiB0ZXh0XG59XG4iLCAiLy8gTHVtYSBcdTAwQjcgYWdlbnQtbG9vcCBcdTc2ODQgSFRUUCBcdTVDNDJcdUZGMUFcdTYyOEEgL2FnZW50LyogXHU2MzAyXHU1MjMwXHU1QkJGXHU0RTNCIHdlYlNlcnZlciBcdTRFMEFcdTMwMDJcclxuLy9cclxuLy8gXHU5NzYyXHU2NzdGXHUzMDBDYWdlbnQgXHU4QzAzXHU4QkQ1XHUzMDBEXHU5ODc1XHU3NTI4XHU1QjgzXHU4OUMyXHU1QkRGIGFnZW50IFx1NzNCMFx1NTczQVx1RkYxQVxyXG4vLyAgIEdFVCAgL2FnZW50L3N0YXRlICBcdTk2MUZcdTUyMTcgLyBcdTRFRkJcdTUyQTEgLyBcdThCQTJcdTk2MDUgLyBcdTY3MDBcdThGRDFcdTZEM0JcdTUyQThcdTY1RTVcdTVGRDdcclxuLy8gICBQT1NUIC9hZ2VudC9yZXNldCAgXHU2RTA1XHU3QTdBXHU0RUZCXHU1MkExXHU0RTBFXHU4QkEyXHU5NjA1XHVGRjA4XHU5MTREXHU1NDA4IG1vY2sgXHU3Njg0XHUzMDBDXHU5MUNEXHU3RjZFXHU2QTIxXHU2MkRGXHUzMDBEXHU0RTAwXHU4RDc3XHU3NTI4XHVGRjA5XHJcbi8vIFx1NTNFQVx1NTA1QSBIVFRQIFx1OEJFRFx1NEU0OVx1RkYwQ1x1NEUxQVx1NTJBMVx1OTBGRFx1NTcyOCBBZ2VudExvb3AgXHU0RTBBXHUzMDAyXHJcblxyXG5pbXBvcnQgdHlwZSB7IERpc3Bvc2FibGUsIEh0dHBSZXF1ZXN0LCBIdHRwUmVzcG9uc2UsIFdlYlNlcnZlclNlcnZpY2UgfSBmcm9tICcuLi90eXBlcy9ob3N0LWNvbnRleHQuanMnXHJcbmltcG9ydCB7IHJlZGFjdCB9IGZyb20gJy4uL2NvcmUvcmVkYWN0LmpzJ1xyXG5pbXBvcnQgdHlwZSB7IEFnZW50TG9vcCB9IGZyb20gJy4vaW5kZXguanMnXHJcblxyXG4vKiogXHU2Q0U4XHU1MThDIGFnZW50IFx1OERFRlx1NzUzMVx1OTcwMFx1ODk4MVx1NzY4NFx1NEY5RFx1OEQ1Nlx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIFJlZ2lzdGVyQWdlbnRSb3V0ZXNPcHRpb25zIHtcclxuICAvKiogXHU1QkJGXHU0RTNCXHU2M0QwXHU0RjlCXHU3Njg0XHU5NzYyXHU2NzdGIEhUVFAgXHU2NzBEXHU1MkExXHUzMDAyICovXHJcbiAgd2ViU2VydmVyOiBXZWJTZXJ2ZXJTZXJ2aWNlXHJcbiAgLyoqIFx1NUJCRlx1NEUzQlx1NzUxRlx1NTQ3RFx1NTQ2OFx1NjcxRlx1NkNFOFx1NTE4Q1x1NTY2OFx1RkYwOGN0eC5lZmZlY3RcdUZGMDlcdUZGMENcdTc1MjhcdTY3NjVcdTU3MjhcdTYzRDJcdTRFRjZcdTUzNzhcdThGN0RcdTY1RjZcdTY0NThcdTYzODlcdThERUZcdTc1MzFcdTMwMDIgKi9cclxuICBlZmZlY3QoaW5zdGFsbDogKCkgPT4gRGlzcG9zYWJsZSB8IHZvaWQsIGxhYmVsPzogc3RyaW5nKTogdm9pZFxyXG4gIC8qKiBcdTYzQTVcdTUzRTNcdTUyNERcdTdGMDBcdUZGMENcdTRGOEJcdTU5ODIgL2x1bWEvYXBpXHUzMDAyICovXHJcbiAgcHJlZml4OiBzdHJpbmdcclxuICAvKiogYWdlbnQgXHU4RkQwXHU4ODRDXHU2NUY2XHUzMDAyICovXHJcbiAgYWdlbnQ6IEFnZW50TG9vcFxyXG59XHJcblxyXG4vKipcclxuICogXHU2Q0U4XHU1MThDIGFnZW50IFx1OEMwM1x1OEJENVx1NjNBNVx1NTNFM1x1MzAwMlxyXG4gKiBAcGFyYW0gb3B0aW9ucyBcdTg5QzEgUmVnaXN0ZXJBZ2VudFJvdXRlc09wdGlvbnNcdTMwMDJcclxuICogQHJldHVybnMgXHU2NUUwXHVGRjA4XHU4REVGXHU3NTMxXHU5NjhGXHU2M0QyXHU0RUY2XHU3NTFGXHU1NDdEXHU1NDY4XHU2NzFGXHU4MUVBXHU1MkE4XHU2Q0U4XHU5NTAwXHVGRjA5XHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gcmVnaXN0ZXJBZ2VudFJvdXRlcyhvcHRpb25zOiBSZWdpc3RlckFnZW50Um91dGVzT3B0aW9ucyk6IHZvaWQge1xyXG4gIGNvbnN0IHsgd2ViU2VydmVyLCBlZmZlY3QsIHByZWZpeCwgYWdlbnQgfSA9IG9wdGlvbnNcclxuXHJcbiAgLyoqXHJcbiAgICogXHU4RkQ0XHU1NkRFIEpTT04gXHU1NENEXHU1RTk0XHUzMDAyXHJcbiAgICogQHBhcmFtIHJlcyBcdTU0Q0RcdTVFOTRcdTVCRjlcdThDNjFcdTMwMDJcclxuICAgKiBAcGFyYW0gY29kZSBIVFRQIFx1NzJCNlx1NjAwMVx1NzgwMVx1MzAwMlxyXG4gICAqIEBwYXJhbSBib2R5IFx1NTRDRFx1NUU5NFx1NEY1M1x1RkYwOFx1ODFFQVx1NTJBOCBKU09OIFx1NUU4Rlx1NTIxN1x1NTMxNlx1RkYwOVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIHNlbmQocmVzOiBIdHRwUmVzcG9uc2UsIGNvZGU6IG51bWJlciwgYm9keTogdW5rbm93bik6IHZvaWQge1xyXG4gICAgdHJ5IHtcclxuICAgICAgcmVzLnN0YXR1c0NvZGUgPSBjb2RlXHJcbiAgICAgIHJlcy5zZXRIZWFkZXI/LignY29udGVudC10eXBlJywgJ2FwcGxpY2F0aW9uL2pzb247IGNoYXJzZXQ9dXRmLTgnKVxyXG4gICAgICByZXMuc2V0SGVhZGVyPy4oJ2NhY2hlLWNvbnRyb2wnLCAnbm8tc3RvcmUnKVxyXG4gICAgICByZXMuZW5kPy4oSlNPTi5zdHJpbmdpZnkoYm9keSkpXHJcbiAgICB9IGNhdGNoIHtcclxuICAgICAgLy8gXHU4RkRFXHU2M0E1XHU1REYyXHU3RUNGXHU2NUFEXHU0RTg2XHVGRjBDXHU1MTk5XHU0RTBEXHU4RkRCXHU1M0JCXHU1QzMxXHU3Qjk3XHU0RTg2XHJcbiAgICB9XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTYyNjdcdTg4NENcdTU5MDRcdTc0MDZcdTUxRkRcdTY1NzBcdTVFNzZcdTYyOEFcdTdFRDNcdTY3OUNcdTUxOTlcdTYyMTAgSlNPTlx1RkYxQlx1NUYwMlx1NUUzOFx1NEU1Rlx1NTMwNVx1NjIxMCAyMDAgKyBvazpmYWxzZVx1RkYwOFx1OTc2Mlx1Njc3Rlx1N0VERlx1NEUwMFx1NTkwNFx1NzQwNlx1RkYwOVx1MzAwMlxyXG4gICAqIEBwYXJhbSByZXMgXHU1NENEXHU1RTk0XHU1QkY5XHU4QzYxXHUzMDAyXHJcbiAgICogQHBhcmFtIGhhbmRsZXIgXHU1OTA0XHU3NDA2XHU1MUZEXHU2NTcwXHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICovXHJcbiAgYXN5bmMgZnVuY3Rpb24gYW5zd2VyKHJlczogSHR0cFJlc3BvbnNlLCBoYW5kbGVyOiAoKSA9PiB1bmtub3duIHwgUHJvbWlzZTx1bmtub3duPik6IFByb21pc2U8dm9pZD4ge1xyXG4gICAgdHJ5IHtcclxuICAgICAgc2VuZChyZXMsIDIwMCwgYXdhaXQgaGFuZGxlcigpKVxyXG4gICAgfSBjYXRjaCAoZXJyb3IpIHtcclxuICAgICAgc2VuZChyZXMsIDIwMCwgeyBvazogZmFsc2UsIG1lc3NhZ2U6IHJlZGFjdCgoZXJyb3IgYXMgRXJyb3IpPy5tZXNzYWdlID8/IFN0cmluZyhlcnJvcikpIH0pXHJcbiAgICB9XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTZDRThcdTUxOENcdTRFMDBcdTY3NjFcdTdDQkVcdTc4NkVcdThERUZcdTVGODRcdTc2ODRcdTYzQTVcdTUzRTNcdUZGMENcdTYzRDJcdTRFRjZcdTUzNzhcdThGN0RcdTY1RjZcdTgxRUFcdTUyQThcdTY0NThcdTYzODlcdTMwMDJcclxuICAgKiBAcGFyYW0gcGF0aCBcdTc2RjhcdTVCRjkgcHJlZml4IFx1NzY4NFx1OERFRlx1NUY4NFx1MzAwMlxyXG4gICAqIEBwYXJhbSBoYW5kbGVyIFx1NTkwNFx1NzQwNlx1NTFGRFx1NjU3MFx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIHJvdXRlKHBhdGg6IHN0cmluZywgaGFuZGxlcjogKHJlcTogSHR0cFJlcXVlc3QpID0+IHVua25vd24gfCBQcm9taXNlPHVua25vd24+KTogdm9pZCB7XHJcbiAgICBlZmZlY3QoXHJcbiAgICAgICgpID0+XHJcbiAgICAgICAgd2ViU2VydmVyLnJlZ2lzdGVyKHtcclxuICAgICAgICAgIGtpbmQ6ICdleGFjdCcsXHJcbiAgICAgICAgICBwYXRoOiBwcmVmaXggKyBwYXRoLFxyXG4gICAgICAgICAgaGFuZGxlcjogKHJlcSwgcmVzKSA9PiB7XHJcbiAgICAgICAgICAgIHZvaWQgYW5zd2VyKHJlcywgKCkgPT4gaGFuZGxlcihyZXEpKVxyXG4gICAgICAgICAgfSxcclxuICAgICAgICB9KSxcclxuICAgICAgYGx1bWE6IGFnZW50IFx1OERFRlx1NzUzMSAke3BhdGh9YCxcclxuICAgIClcclxuICB9XHJcblxyXG4gIC8vIC0tLS0tLS0tLS0gYWdlbnQgXHU3M0IwXHU1NzNBIC0tLS0tLS0tLS1cclxuICByb3V0ZSgnL2FnZW50L3N0YXRlJywgKCkgPT4gKHsgb2s6IHRydWUsIC4uLmFnZW50LnNuYXBzaG90KCkgfSkpXHJcblxyXG4gIC8vIC0tLS0tLS0tLS0gXHU5MUNEXHU3RjZFIGFnZW50IFx1NzJCNlx1NjAwMSAtLS0tLS0tLS0tXHJcbiAgcm91dGUoJy9hZ2VudC9yZXNldCcsIChyZXEpID0+IHtcclxuICAgIGlmICgocmVxLm1ldGhvZCA/PyAnUE9TVCcpLnRvVXBwZXJDYXNlKCkgIT09ICdQT1NUJykgcmV0dXJuIHsgb2s6IGZhbHNlLCBtZXNzYWdlOiAnXHU4QkY3XHU3NTI4IFBPU1QgXHU5MUNEXHU3RjZFIGFnZW50JyB9XHJcbiAgICBhZ2VudC5yZXNldCgpXHJcbiAgICByZXR1cm4geyBvazogdHJ1ZSB9XHJcbiAgfSlcclxufVxyXG4iLCAiLy8gTHVtYSBcdTAwQjcgYWdlbnQtbG9vcCBcdTRFMEVcdTZBMjFcdTU3OEJcdTRFNEJcdTk1RjRcdTc2ODRcdTY3MDBcdTVDMEZcdTU5NTFcdTdFQTZcdTMwMDJcclxuLy9cclxuLy8gXHU4RkQ5XHU5MUNDXHU1MjNCXHU2MTBGXHU0RTBEXHU0RjlEXHU4RDU2IGRzaCBcdTc2ODQgbGxtIFx1NTMwNVx1N0M3Qlx1NTc4Qlx1RkYxQWFnZW50LWxvb3AgXHU1M0VBXHU5NzAwXHU4OTgxXHUzMDBDXHU1M0QxXHU0RTAwXHU2QkI1XHU1QkY5XHU4QkREXHUzMDAxXHU2MkZGXHU1NkRFXHU2NTg3XHU1QjU3XHU1NDhDXHU1REU1XHU1MTc3XHU4QzAzXHU3NTI4XHUzMDBEXHUzMDAyXHJcbi8vICAgLSBcdTc1MUZcdTRFQTdcdUZGMUFjcmVhdGVIb3N0TGxtIFx1NjI4QVx1NUJCRlx1NEUzQiBjdHguZ2V0KCdsbG0nKS5zdHJlYW0gXHU5MDAyXHU5MTREXHU2MjEwIExsbUNsaWVudFx1RkYxQlxyXG4vLyAgIC0gXHU2RDRCXHU4QkQ1XHVGRjFBXHU3NkY0XHU2M0E1XHU3RUQ5XHU0RTAwXHU0RTJBXHU4MTFBXHU2NzJDXHU1MzE2XHU3Njg0XHU1MDQ3IExsbUNsaWVudFx1RkYwQ1x1NUMzMVx1ODBGRFx1NTZERVx1NjUzRSBTMS5tZCBcdTc2ODRcdTUxNjhcdTZENDFcdTdBMEJcdTMwMDJcclxuXHJcbi8qKiBcdTRFMDBcdTZCQjVcdTY1ODdcdTVCNTdcdTU3NTdcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBBZ2VudFRleHRCbG9jayB7XHJcbiAgdHlwZTogJ3RleHQnXHJcbiAgdGV4dDogc3RyaW5nXHJcbn1cclxuXHJcbi8qKiBcdTRFMDBcdTZCQjVcdTVERTVcdTUxNzdcdThDMDNcdTc1MjhcdTU3NTdcdUZGMDhhc3Npc3RhbnQgXHU2RDg4XHU2MDZGXHU5MUNDXHU1MzlGXHU2ODM3XHU1NkRFXHU0RjIwXHVGRjBDYXJndW1lbnRzIFx1NjYyRiBKU09OIFx1NUI1N1x1N0IyNlx1NEUzMlx1RkYwOVx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIEFnZW50VG9vbENhbGxCbG9jayB7XHJcbiAgdHlwZTogJ3Rvb2wtY2FsbCdcclxuICBpZDogc3RyaW5nXHJcbiAgbmFtZTogc3RyaW5nXHJcbiAgYXJndW1lbnRzOiBzdHJpbmdcclxufVxyXG5cclxuLyoqIFx1NkQ4OFx1NjA2Rlx1OTFDQ1x1NTNFRlx1ODBGRFx1NTFGQVx1NzNCMFx1NzY4NFx1NTc1N1x1MzAwMiAqL1xyXG5leHBvcnQgdHlwZSBBZ2VudENvbnRlbnRCbG9jayA9IEFnZW50VGV4dEJsb2NrIHwgQWdlbnRUb29sQ2FsbEJsb2NrXHJcblxyXG4vKiogXHU1M0QxXHU3RUQ5XHU2QTIxXHU1NzhCXHU3Njg0XHU0RTAwXHU2NzYxXHU2RDg4XHU2MDZGXHVGRjA4XHU1M0VBXHU3NTI4XHU1MjMwIHJvbGUgLyBjb250ZW50IC8gdG9vbENhbGxJZFx1RkYwOVx1MzAwMiAqL1xyXG5leHBvcnQgdHlwZSBBZ2VudE1lc3NhZ2UgPVxyXG4gIHwgeyByb2xlOiAndXNlcic7IGNvbnRlbnQ6IEFnZW50Q29udGVudEJsb2NrW10gfVxyXG4gIHwgeyByb2xlOiAnYXNzaXN0YW50JzsgY29udGVudDogQWdlbnRDb250ZW50QmxvY2tbXSB9XHJcbiAgfCB7IHJvbGU6ICd0b29sJzsgdG9vbENhbGxJZDogc3RyaW5nOyBjb250ZW50OiBBZ2VudENvbnRlbnRCbG9ja1tdIH1cclxuXHJcbi8qKiBcdTdFRDlcdTZBMjFcdTU3OEJcdTc3MEJcdTc2ODRcdTVERTVcdTUxNzdcdTU4RjBcdTY2MEVcdUZGMDhKU09OIFNjaGVtYVx1RkYwOVx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIFRvb2xTY2hlbWEge1xyXG4gIG5hbWU6IHN0cmluZ1xyXG4gIGRlc2NyaXB0aW9uOiBzdHJpbmdcclxuICBwYXJhbWV0ZXJzOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPlxyXG59XHJcblxyXG4vKiogXHU2QTIxXHU1NzhCXHU0RTAwXHU2QjIxXHU1NkRFXHU1OTBEXHU4OUUzXHU2NzkwXHU1NDBFXHU3Njg0XHU3RUQzXHU2NzlDXHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgTGxtUmVwbHkge1xyXG4gIC8qKiBcdTY1ODdcdTVCNTdcdTkwRThcdTUyMDZcdUZGMDhcdTZDQTFcdTY3MDlcdTVDMzFcdTRFM0FcdTdBN0FcdTRFMzJcdUZGMDlcdTMwMDIgKi9cclxuICB0ZXh0OiBzdHJpbmdcclxuICAvKiogXHU1REU1XHU1MTc3XHU4QzAzXHU3NTI4XHVGRjA4XHU2Q0ExXHU2NzA5XHU1QzMxXHU0RTNBXHU3QTdBXHU2NTcwXHU3RUM0XHVGRjA5XHUzMDAyICovXHJcbiAgdG9vbENhbGxzOiB7IGlkOiBzdHJpbmc7IG5hbWU6IHN0cmluZzsgYXJnczogUmVjb3JkPHN0cmluZywgdW5rbm93bj4gfVtdXHJcbn1cclxuXHJcbi8qKiBhZ2VudC1sb29wIFx1NEY5RFx1OEQ1Nlx1NzY4NFx1NkEyMVx1NTc4Qlx1NUJBMlx1NjIzN1x1N0FFRlx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIExsbUNsaWVudCB7XHJcbiAgLyoqXHJcbiAgICogXHU4REQxXHU0RTAwXHU2QjIxXHU2QTIxXHU1NzhCXHU4QkY3XHU2QzQyXHUzMDAyXHJcbiAgICogQHBhcmFtIGlucHV0IHN5c3RlbSAvIFx1NUJGOVx1OEJERFx1NTM4Nlx1NTNGMiAvIFx1NURFNVx1NTE3N1x1NThGMFx1NjYwRSAvIFx1NEUyRFx1NkI2Mlx1NEZFMVx1NTNGN1x1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjU4N1x1NUI1NyArIFx1NURFNVx1NTE3N1x1OEMwM1x1NzUyOFx1MzAwMlxyXG4gICAqL1xyXG4gIGNoYXQoaW5wdXQ6IHsgc3lzdGVtOiBzdHJpbmc7IG1lc3NhZ2VzOiBBZ2VudE1lc3NhZ2VbXTsgdG9vbHM6IFRvb2xTY2hlbWFbXTsgc2lnbmFsPzogQWJvcnRTaWduYWwgfSk6IFByb21pc2U8TGxtUmVwbHk+XHJcbn1cclxuXHJcbi8qKiBcdTVCQkZcdTRFM0IgbGxtIFx1NjcwRFx1NTJBMVx1NzY4NFx1NjcwMFx1NUMwRlx1NUY2Mlx1NjAwMVx1RkYwOFx1NTNFQVx1NThGMFx1NjYwRVx1NzUyOFx1NTIzMFx1NzY4NCBzdHJlYW1cdUZGMDlcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBIb3N0TGxtU2VydmljZSB7XHJcbiAgc3RyZWFtKG9wdGlvbnM6IFJlY29yZDxzdHJpbmcsIHVua25vd24+KTogQXN5bmNJdGVyYWJsZTxIb3N0TGxtQ2h1bms+XHJcbn1cclxuXHJcbi8qKiBcdTVCQkZcdTRFM0Igc3RyZWFtIFx1NTQxMFx1NTFGQVx1NzY4NCBjaHVua1x1RkYwOFx1NUI1N1x1NkJCNVx1NEUwRVx1NjIxMVx1NEVFQ1x1NzUyOFx1NTIzMFx1NzY4NFx1OTBFOFx1NTIwNlx1NEUwMFx1ODFGNFx1RkYwOVx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIEhvc3RMbG1DaHVuayB7XHJcbiAgdHlwZTogc3RyaW5nXHJcbiAgaW5kZXg/OiBudW1iZXJcclxuICB0ZXh0Pzogc3RyaW5nXHJcbiAgaWQ/OiBzdHJpbmdcclxuICBuYW1lPzogc3RyaW5nXHJcbiAgYXJndW1lbnRzRGVsdGE/OiBzdHJpbmdcclxuICAvKiogZmluaXNoIFx1NTM5Rlx1NTZFMFx1RkYxQVx1NUJCRlx1NEUzQlx1N0VEOVx1NzY4NFx1NjYyRiB7IGtpbmQsIGZhaWx1cmUgfSBcdTVCRjlcdThDNjFcdTMwMDIgKi9cclxuICByZWFzb24/OiBzdHJpbmcgfCB7IGtpbmQ/OiBzdHJpbmc7IGZhaWx1cmU/OiB7IGNvZGU/OiBzdHJpbmc7IG1lc3NhZ2U/OiBzdHJpbmcgfSB9XHJcbiAgLyoqIGZpbmlzaCBcdTc2ODRcdTg4NjVcdTUxNDVcdThCRjRcdTY2MEVcdUZGMDhcdTkwRThcdTUyMDZcdTkwMDJcdTkxNERcdTU2NjhcdTY1M0VcdTU3MjhcdThGRDlcdTkxQ0NcdUZGMDlcdTMwMDIgKi9cclxuICBtZXNzYWdlPzogc3RyaW5nXHJcbn1cclxuXHJcbi8qKiBcdTVCQkZcdTRFM0JcdTMwMENcdTlFRDhcdThCQTRcdTZBMjFcdTU3OEJcdTMwMERcdTY3MERcdTUyQTFcdTc2ODRcdTY3MDBcdTVDMEZcdTVGNjJcdTYwMDFcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBIb3N0RGVmYXVsdE1vZGVsIHtcclxuICBjdXJyZW50U2VsZWN0aW9uKCk6IHsgcHJvdmlkZXI6IHN0cmluZzsgbW9kZWw6IHN0cmluZzsgcmVhc29uaW5nRWZmb3J0Pzogc3RyaW5nIH1cclxufVxyXG5cclxuLyoqIFx1NzUxRlx1NEVBN1x1NzNBRlx1NTg4M1x1NzY4NCBMbG1DbGllbnQgXHU5MTREXHU3RjZFXHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgSG9zdExsbU9wdGlvbnMge1xyXG4gIC8qKiBcdTUzRDYgbGxtIFx1NjcwRFx1NTJBMVx1RkYxQlx1NjNEMlx1NEVGNlx1NTQyRlx1NTJBOFx1NjVGNlx1NTNFRlx1ODBGRFx1OEZEOFx1NkNBMVx1NkNFOFx1NTE4Q1x1RkYwQ1x1NjI0MFx1NEVFNVx1NkJDRlx1NkIyMVx1OEMwM1x1NzUyOFx1NTE4RFx1NTNENlx1MzAwMiAqL1xyXG4gIGdldExsbTogKCkgPT4gSG9zdExsbVNlcnZpY2UgfCB1bmRlZmluZWRcclxuICAvKiogXHU1M0Q2XHU5RUQ4XHU4QkE0XHU2QTIxXHU1NzhCXHU5MDA5XHU2MkU5XHVGRjA4cHJvdmlkZXIgLyBtb2RlbCAvIHJlYXNvbmluZ0VmZm9ydFx1RkYwOVx1MzAwMiAqL1xyXG4gIGdldE1vZGVsOiAoKSA9PiBIb3N0RGVmYXVsdE1vZGVsIHwgdW5kZWZpbmVkXHJcbiAgLyoqIFx1NTM1NVx1NkIyMVx1NTZERVx1NTkwRFx1NzY4NFx1OEY5M1x1NTFGQVx1NEUwQVx1OTY1MFx1RkYwQ1x1OUVEOFx1OEJBNCAyMDQ4XHUzMDAyICovXHJcbiAgbWF4VG9rZW5zPzogbnVtYmVyXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTYyOEFcdTVCQkZcdTRFM0JcdTc2ODQgbGxtLnN0cmVhbSBcdTkwMDJcdTkxNERcdTYyMTAgTGxtQ2xpZW50XHUzMDAyXHJcbiAqIEBwYXJhbSBvcHRpb25zIFx1ODlDMSBIb3N0TGxtT3B0aW9uc1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTUzRUZcdTc2RjRcdTYzQTVcdTRFQTRcdTdFRDkgYWdlbnQtbG9vcCBcdTc2ODRcdTVCQTJcdTYyMzdcdTdBRUZcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBjcmVhdGVIb3N0TGxtKG9wdGlvbnM6IEhvc3RMbG1PcHRpb25zKTogTGxtQ2xpZW50IHtcclxuICAvKiogXHU2Q0ExXHU2NzA5IGlkIFx1NzY4NFx1NURFNVx1NTE3N1x1OEMwM1x1NzUyOFx1ODg2NVx1NEUwMFx1NEUyQVx1N0EzM1x1NUI5QVx1NTUyRlx1NEUwMCBpZFx1RkYwQ1x1OTA3Rlx1NTE0RFx1NTkxQVx1OEY2RVx1NEU0Qlx1OTVGNFx1NjQ5RVx1OEY2Nlx1MzAwMiAqL1xyXG4gIGxldCBmYWxsYmFja0NhbGxTZXEgPSAwXHJcbiAgLyoqIFx1NkQ4OFx1NjA2RiBpZCBcdTVFOEZcdTUzRjdcdUZGMUFcdTVCQkZcdTRFM0JcdTRGMUFcdTYyOEFcdTZEODhcdTYwNkZcdTVGNTNcdTYzMDFcdTRFNDVcdTVCOUVcdTRGNTNcdTc3MEJcdTVGODVcdUZGMENpZCAvIHNvdXJjZSBcdTVGQzVcdTk4N0JcdTlGNTBcdTUxNjhcdTMwMDIgKi9cclxuICBsZXQgbWVzc2FnZVNlcSA9IDBcclxuXHJcbiAgcmV0dXJuIHtcclxuICAgIGFzeW5jIGNoYXQoeyBzeXN0ZW0sIG1lc3NhZ2VzLCB0b29scywgc2lnbmFsIH0pIHtcclxuICAgICAgY29uc3Qgc2VydmljZSA9IG9wdGlvbnMuZ2V0TGxtKClcclxuICAgICAgaWYgKCFzZXJ2aWNlKSB0aHJvdyBuZXcgRXJyb3IoJ1x1NUJCRlx1NEUzQlx1NkNBMVx1NjcwOSBsbG0gXHU2NzBEXHU1MkExXHVGRjBDXHU2NUUwXHU2Q0Q1XHU1NTI0XHU5MTkyIGFnZW50JylcclxuICAgICAgY29uc3Qgc2VsZWN0aW9uID0gb3B0aW9ucy5nZXRNb2RlbCgpPy5jdXJyZW50U2VsZWN0aW9uKClcclxuICAgICAgaWYgKCFzZWxlY3Rpb24pIHRocm93IG5ldyBFcnJvcignXHU1QkJGXHU0RTNCXHU2Q0ExXHU2NzA5XHU5RUQ4XHU4QkE0XHU2QTIxXHU1NzhCXHVGRjBDXHU2NUUwXHU2Q0Q1XHU1NTI0XHU5MTkyIGFnZW50JylcclxuICAgICAgLyoqIFx1NjcyQ1x1OEY2RVx1NzY4NFx1NTZGQVx1NUI5QVx1OERFRlx1NzUzMVx1RkYwOFx1OTVFRFx1NTMwNVx1NTE4NVx1NEY3Rlx1NzUyOFx1RkYwQ1x1OTA3Rlx1NTE0RFx1NEU4Q1x1NkIyMVx1NjUzNlx1N0E4NFx1RkYwOVx1MzAwMiAqL1xyXG4gICAgICBjb25zdCByb3V0ZSA9IHsgcHJvdmlkZXI6IHNlbGVjdGlvbi5wcm92aWRlciwgbW9kZWw6IHNlbGVjdGlvbi5tb2RlbCB9XHJcblxyXG4gICAgICAvKipcclxuICAgICAgICogXHU3RUQ5XHU2RDg4XHU2MDZGXHU4ODY1XHU0RTBBXHU1QkJGXHU0RTNCXHU4OTgxXHU2QzQyXHU3Njg0IGlkIFx1NEUwRSBzb3VyY2VcdTMwMDJcclxuICAgICAgICogTGxtUnVudGltZSBcdTRGMUFcdThCRkIgYXNzaXN0YW50IFx1NkQ4OFx1NjA2Rlx1NzY4NCBzb3VyY2UucmVwbGF5U3RhdGVcdUZGMENcdTdGM0Egc291cmNlIFx1NEYxQVx1NzZGNFx1NjNBNVx1NjI5Qlx1OTUxOVx1MzAwMlxyXG4gICAgICAgKiBAcGFyYW0gbWVzc2FnZSBhZ2VudCBcdTRGQTdcdTc2ODRcdTdDQkVcdTdCODBcdTZEODhcdTYwNkZcdTMwMDJcclxuICAgICAgICogQHJldHVybnMgXHU1QkJGXHU0RTNCXHU1M0VGXHU2M0E1XHU1M0Q3XHU3Njg0XHU1QjhDXHU2NTc0XHU2RDg4XHU2MDZGXHUzMDAyXHJcbiAgICAgICAqL1xyXG4gICAgICBmdW5jdGlvbiBzdGFtcChtZXNzYWdlOiBBZ2VudE1lc3NhZ2UpOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiB7XHJcbiAgICAgICAgbWVzc2FnZVNlcSArPSAxXHJcbiAgICAgICAgY29uc3QgYmFzZSA9IHsgLi4ubWVzc2FnZSwgaWQ6IGBhZ2VudC1tc2ctJHttZXNzYWdlU2VxfWAgfVxyXG4gICAgICAgIGlmIChtZXNzYWdlLnJvbGUgPT09ICdhc3Npc3RhbnQnKSB7XHJcbiAgICAgICAgICByZXR1cm4geyAuLi5iYXNlLCBzb3VyY2U6IHsga2luZDogJ21vZGVsJywgcHJvdmlkZXI6IHJvdXRlLnByb3ZpZGVyLCBtb2RlbDogcm91dGUubW9kZWwgfSB9XHJcbiAgICAgICAgfVxyXG4gICAgICAgIGlmIChtZXNzYWdlLnJvbGUgPT09ICd0b29sJykge1xyXG4gICAgICAgICAgcmV0dXJuIHsgLi4uYmFzZSwgc291cmNlOiB7IGtpbmQ6ICd0b29sJywgY2FsbElkOiBtZXNzYWdlLnRvb2xDYWxsSWQgfSB9XHJcbiAgICAgICAgfVxyXG4gICAgICAgIHJldHVybiB7IC4uLmJhc2UsIHNvdXJjZTogeyBraW5kOiAndXNlcicgfSB9XHJcbiAgICAgIH1cclxuXHJcbiAgICAgIGxldCB0ZXh0ID0gJydcclxuICAgICAgLyoqIFx1NjMwOSBpbmRleCBcdTgwNUFcdTU0MDhcdTZENDFcdTVGMEZcdTVERTVcdTUxNzdcdThDMDNcdTc1MjhcdTMwMDIgKi9cclxuICAgICAgY29uc3QgY2FsbHMgPSBuZXcgTWFwPG51bWJlciwgeyBpZDogc3RyaW5nOyBuYW1lOiBzdHJpbmc7IGFyZ3M6IHN0cmluZyB9PigpXHJcbiAgICAgIGNvbnN0IGNodW5rcyA9IHNlcnZpY2Uuc3RyZWFtKHtcclxuICAgICAgICBwcm92aWRlcjogcm91dGUucHJvdmlkZXIsXHJcbiAgICAgICAgbW9kZWw6IHJvdXRlLm1vZGVsLFxyXG4gICAgICAgIHJlYXNvbmluZ0VmZm9ydDogc2VsZWN0aW9uLnJlYXNvbmluZ0VmZm9ydCxcclxuICAgICAgICBzeXN0ZW0sXHJcbiAgICAgICAgbWVzc2FnZXM6IG1lc3NhZ2VzLm1hcChzdGFtcCksXHJcbiAgICAgICAgdG9vbHMsXHJcbiAgICAgICAgbWF4VG9rZW5zOiBvcHRpb25zLm1heFRva2VucyA/PyAyMDQ4LFxyXG4gICAgICAgIHNpZ25hbCxcclxuICAgICAgfSlcclxuICAgICAgZm9yIGF3YWl0IChjb25zdCBjaHVuayBvZiBjaHVua3MpIHtcclxuICAgICAgICBpZiAoY2h1bmsudHlwZSA9PT0gJ3RleHQtZGVsdGEnKSB7XHJcbiAgICAgICAgICB0ZXh0ICs9IGNodW5rLnRleHQgPz8gJydcclxuICAgICAgICB9IGVsc2UgaWYgKGNodW5rLnR5cGUgPT09ICd0b29sLWNhbGwtZGVsdGEnKSB7XHJcbiAgICAgICAgICBjb25zdCBpbmRleCA9IGNodW5rLmluZGV4ID8/IDBcclxuICAgICAgICAgIGNvbnN0IGVudHJ5ID0gY2FsbHMuZ2V0KGluZGV4KSA/PyB7IGlkOiAnJywgbmFtZTogJycsIGFyZ3M6ICcnIH1cclxuICAgICAgICAgIGlmIChjaHVuay5pZCkgZW50cnkuaWQgPSBjaHVuay5pZFxyXG4gICAgICAgICAgaWYgKGNodW5rLm5hbWUpIGVudHJ5Lm5hbWUgPSBjaHVuay5uYW1lXHJcbiAgICAgICAgICBpZiAoY2h1bmsuYXJndW1lbnRzRGVsdGEpIGVudHJ5LmFyZ3MgKz0gY2h1bmsuYXJndW1lbnRzRGVsdGFcclxuICAgICAgICAgIGNhbGxzLnNldChpbmRleCwgZW50cnkpXHJcbiAgICAgICAgfSBlbHNlIGlmIChjaHVuay50eXBlID09PSAnZmluaXNoJykge1xyXG4gICAgICAgICAgY29uc3Qga2luZCA9IHR5cGVvZiBjaHVuay5yZWFzb24gPT09ICdzdHJpbmcnID8gY2h1bmsucmVhc29uIDogY2h1bmsucmVhc29uPy5raW5kXHJcbiAgICAgICAgICBpZiAoa2luZCA9PT0gJ2Vycm9yJyB8fCBraW5kID09PSAnYWJvcnRlZCcpIHtcclxuICAgICAgICAgICAgY29uc3QgZmFpbHVyZSA9IHR5cGVvZiBjaHVuay5yZWFzb24gPT09ICdvYmplY3QnID8gY2h1bmsucmVhc29uPy5mYWlsdXJlPy5tZXNzYWdlIDogdW5kZWZpbmVkXHJcbiAgICAgICAgICAgIHRocm93IG5ldyBFcnJvcihmYWlsdXJlIHx8IGNodW5rLm1lc3NhZ2UgfHwgYFx1NkEyMVx1NTc4Qlx1OEJGN1x1NkM0Mlx1NjcyQVx1NUI4Q1x1NjIxMFx1RkYwOCR7a2luZH1cdUZGMDlgKVxyXG4gICAgICAgICAgfVxyXG4gICAgICAgIH1cclxuICAgICAgfVxyXG5cclxuICAgICAgY29uc3QgdG9vbENhbGxzID0gWy4uLmNhbGxzLnZhbHVlcygpXVxyXG4gICAgICAgIC5maWx0ZXIoKGNhbGwpID0+IGNhbGwubmFtZSlcclxuICAgICAgICAubWFwKChjYWxsKSA9PiAoe1xyXG4gICAgICAgICAgaWQ6IGNhbGwuaWQgfHwgYGNhbGwtJHsrK2ZhbGxiYWNrQ2FsbFNlcX1gLFxyXG4gICAgICAgICAgbmFtZTogY2FsbC5uYW1lLFxyXG4gICAgICAgICAgYXJnczogcGFyc2VBcmdzKGNhbGwuYXJncyksXHJcbiAgICAgICAgfSkpXHJcbiAgICAgIHJldHVybiB7IHRleHQsIHRvb2xDYWxscyB9XHJcbiAgICB9LFxyXG4gIH1cclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NjI4QVx1NURFNVx1NTE3N1x1NTNDMlx1NjU3MCBKU09OIFx1NUI1N1x1N0IyNlx1NEUzMlx1ODlFM1x1Njc5MFx1NjIxMFx1NUJGOVx1OEM2MVx1RkYxQlx1ODlFM1x1Njc5MFx1NTkzMVx1OEQyNVx1NjVGNlx1OEZENFx1NTZERVx1N0E3QVx1NUJGOVx1OEM2MVx1RkYwOFx1NzUzMVx1NURFNVx1NTE3N1x1ODFFQVx1NURGMVx1NjJBNVx1NTNDMlx1NjU3MFx1OTUxOVx1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gcmF3IFx1NTM5Rlx1NTlDQiBKU09OIFx1NUI1N1x1N0IyNlx1NEUzMlx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTUzQzJcdTY1NzBcdTVCRjlcdThDNjFcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIHBhcnNlQXJncyhyYXc6IHN0cmluZyk6IFJlY29yZDxzdHJpbmcsIHVua25vd24+IHtcclxuICB0cnkge1xyXG4gICAgY29uc3QgdmFsdWUgPSBKU09OLnBhcnNlKHJhdykgYXMgdW5rbm93blxyXG4gICAgcmV0dXJuIHZhbHVlICYmIHR5cGVvZiB2YWx1ZSA9PT0gJ29iamVjdCcgJiYgIUFycmF5LmlzQXJyYXkodmFsdWUpID8gKHZhbHVlIGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+KSA6IHt9XHJcbiAgfSBjYXRjaCB7XHJcbiAgICByZXR1cm4ge31cclxuICB9XHJcbn1cclxuIiwgIi8vIEx1bWEgXHUwMEI3IHFxLWFnZW50LWxvb3AgXHU1NTJGXHU0RTAwXHU1QkY5XHU1OTE2XHU1MTY1XHU1M0UzXHUzMDAyXG4vL1xuLy8gXHU2MjhBXHUzMDBDXHU2RDg4XHU2MDZGXHU4REVGXHU3NTMxIFx1MjE5MiBcdTRFMzJcdTg4NENcdTk2MUZcdTUyMTcgXHUyMTkyIFx1NTkxQVx1OEY2RVx1NkEyMVx1NTc4QiArIFx1NURFNVx1NTE3N1x1MzAwRFx1ODhDNVx1NjIxMFx1NEUwMFx1NEUyQVx1OEZEMFx1ODg0Q1x1NjVGNlx1RkYxQVxuLy8gICBjb25zdCBhZ2VudCA9IGNyZWF0ZUFnZW50TG9vcCh7IHByb3ZpZGVyLCBsbG06ICgpID0+IGNyZWF0ZUhvc3RMbG0oLi4uKSB9KVxuLy8gICBtb2NrLnNldEFnZW50KChyZWMpID0+IGFnZW50LmhhbmRsZShyZWMpKVxuLy8gXHU5NzYyXHU2NzdGXHU5MDFBXHU4RkM3IHJlZ2lzdGVyQWdlbnRSb3V0ZXMgXHU4QkZCXHU1M0Q2IHNuYXBzaG90KCkgXHU4OUMyXHU1QkRGXHU3M0IwXHU1NzNBXHUzMDAyXG4vLyBcdTc2RUVcdTVGNTVcdTU5MTZcdTkwRThcdUZGMDhob3N0LnRzIC8gXHU5NzYyXHU2NzdGXHVGRjA5XHU1M0VBXHU1MTQxXHU4QkI4XHU0RUNFXHU2NzJDXHU2NTg3XHU0RUY2XHU1QkZDXHU1MTY1XHUzMDAyXG5cbmltcG9ydCB7IG9wZW5BZ2VudFN0YXRlLCB0eXBlIFBlbmRpbmdXYWtlIH0gZnJvbSAnLi9wZXJzaXN0ZW5jZS5qcydcbmltcG9ydCB7IHJlY292ZXJBZ2VudCB9IGZyb20gJy4vcmVjb3ZlcnkuanMnXG5pbXBvcnQgdHlwZSB7IEZlZWRSZWNvcmQgfSBmcm9tICcuLi9xcS1tc2ctc3RvcmUvaW5kZXguanMnXG5pbXBvcnQgdHlwZSB7IExsbUNsaWVudCB9IGZyb20gJy4vbGxtLmpzJ1xuaW1wb3J0IHR5cGUgeyBDaGF0UHJvdmlkZXIgfSBmcm9tICcuL3BvcnRzLmpzJ1xuaW1wb3J0IHsgY3JlYXRlU2VyaWFsUXVldWUgfSBmcm9tICcuL3F1ZXVlLmpzJ1xuaW1wb3J0IHsgY3JlYXRlUm91dGVyIH0gZnJvbSAnLi9yb3V0ZXIuanMnXG5pbXBvcnQgeyBjcmVhdGVTY2hlZHVsZXJSdW5uZXIgfSBmcm9tICcuL3NjaGVkdWxlci5qcydcbmltcG9ydCB7IHJ1bldha2UgfSBmcm9tICcuL2xvb3AuanMnXG5pbXBvcnQgeyBpc0pvYlRlcm1pbmFsIH0gZnJvbSAnLi9zdG9yZS5qcydcbmltcG9ydCB0eXBlIHsgQWdlbnRFdmVudCwgQWdlbnRFdmVudEtpbmQsIEFnZW50U25hcHNob3QsIFdha2VDYXVzZSB9IGZyb20gJy4vdHlwZXMuanMnXG5cbi8vIFx1NzZFRVx1NUY1NVx1NTkxNlx1OTBFOFx1NTNFQVx1NEVDRVx1OEZEOVx1OTFDQ1x1NUJGQ1x1NTE2NVx1RkYxQVx1OEZEMFx1ODg0Q1x1NjVGNlx1NURFNVx1NTM4MiArIEhUVFAgXHU4REVGXHU3NTMxICsgXHU1MTczXHU5NTJFXHU3QzdCXHU1NzhCXHUzMDAyXG5leHBvcnQgeyByZWdpc3RlckFnZW50Um91dGVzIH0gZnJvbSAnLi9yb3V0ZXMuanMnXG5leHBvcnQgdHlwZSB7IFJlZ2lzdGVyQWdlbnRSb3V0ZXNPcHRpb25zIH0gZnJvbSAnLi9yb3V0ZXMuanMnXG5leHBvcnQgeyBjcmVhdGVIb3N0TGxtIH0gZnJvbSAnLi9sbG0uanMnXG5leHBvcnQgdHlwZSB7IEhvc3RMbG1TZXJ2aWNlLCBIb3N0RGVmYXVsdE1vZGVsLCBMbG1DbGllbnQgfSBmcm9tICcuL2xsbS5qcydcbmV4cG9ydCB0eXBlIHsgQ2hhdFByb3ZpZGVyIH0gZnJvbSAnLi9wb3J0cy5qcydcbmV4cG9ydCB0eXBlIHtcbiAgQWdlbnRFdmVudCxcbiAgQWdlbnRFdmVudEtpbmQsXG4gIEFnZW50U25hcHNob3QsXG4gIEpvYixcbiAgSm9iU3RhdGUsXG4gIFNjaGVkdWxlcixcbiAgU2NoZWR1bGVyVHJpZ2dlcixcbiAgU3Vic2NyaXB0aW9uLFxuICBTdWJzY3JpcHRpb25UcmlnZ2VyLFxuICBUb29sRXhlY3V0aW9uUmVzdWx0LFxuICBXYXRjaFNjb3BlLFxufSBmcm9tICcuL3R5cGVzLmpzJ1xuXG4vKiogXHU0RThCXHU0RUY2XHU2NUU1XHU1RkQ3XHU2NzAwXHU1OTFBXHU0RkREXHU3NTU5XHU1OTFBXHU1QzExXHU2NzYxXHVGRjA4XHU5NzYyXHU2NzdGXHU1M0VBXHU1QzU1XHU3OTNBXHU2NzAwXHU4RkQxXHU0RTAwXHU2QkI1XHVGRjA5XHUzMDAyICovXG5jb25zdCBNQVhfRVZFTlRTID0gMjAwXG5cbi8qKiBhZ2VudCBcdThGRDBcdTg4NENcdTY1RjZcdTUyMUJcdTVFRkFcdTUzQzJcdTY1NzBcdTMwMDIgKi9cbmV4cG9ydCBpbnRlcmZhY2UgQWdlbnRMb29wT3B0aW9ucyB7XG4gIC8qKiBRUSBcdTYyQkRcdThDNjFcdUZGMDhtb2NrIFx1NjIxNlx1NzcxRlx1NUI5RVx1N0Y1MVx1NTE3M1x1RkYwOVx1MzAwMiAqL1xuICBwcm92aWRlcjogQ2hhdFByb3ZpZGVyXG4gIC8qKiBcdTUzRDZcdTZBMjFcdTU3OEJcdTVCQTJcdTYyMzdcdTdBRUZcdUZGMUJcdTZCQ0ZcdTZCMjFcdTU1MjRcdTkxOTJcdTczQjBcdTUzRDZcdUZGMENcdTVCQkZcdTRFM0JcdTY3MERcdTUyQTFcdTUzRUZcdTgwRkRcdTU0MEVcdTZDRThcdTUxOENcdTMwMDIgKi9cbiAgbGxtOiAoKSA9PiBMbG1DbGllbnRcbiAgLyoqIFx1NjVGNlx1OTQ5Rlx1RkYwQ1x1OUVEOFx1OEJBNCBEYXRlLm5vd1x1MzAwMiAqL1xuICBub3c/OiAoKSA9PiBudW1iZXJcbiAgLyoqIFx1OTg5RFx1NTkxNlx1NjVFNVx1NUZEN1x1NTFGQVx1NTNFM1x1RkYwOFx1NUJCRlx1NEUzQiBsb2dnZXJcdUZGMDlcdTMwMDIgKi9cbiAgbG9nPzogKGxpbmU6IHN0cmluZykgPT4gdm9pZFxuICAvKiogXHU1MzU1XHU2QjIxXHU1NTI0XHU5MTkyXHU2NzAwXHU1OTFBXHU4REQxXHU1MUUwXHU4RjZFXHVGRjBDXHU5RUQ4XHU4QkE0IDZcdTMwMDIgKi9cbiAgc3RhdGVGaWxlPzogc3RyaW5nXG4gIC8qKiBDb21wbGV0ZSBhdXRob3JpemVkIG1lc3NhZ2UgaGlzdG9yeSBzaW5jZSB0aGUgcHJldmlvdXMgc2Vzc2lvbi4gKi9cbiAgcmVjb3ZlcnlNZXNzYWdlcz86ICgpID0+IEZlZWRSZWNvcmRbXSB8IFByb21pc2U8RmVlZFJlY29yZFtdPlxuICAvKiogXHU1RjAwXHU1OUNCXHU2MjY3XHU4ODRDXHU1MjREXHU3ODZFXHU4QkE0XHU4QkU1XHU1NTI0XHU5MTkyXHU3Njg0XHU2RDg4XHU2MDZGXHU0RUNEXHU1M0VGXHU4QkZCXHUzMDAyICovXG4gIGNhblJlYWQ/OiAoY2hhdElkOiBzdHJpbmcpID0+IGJvb2xlYW5cbiAgbWF4Um91bmRzPzogbnVtYmVyXG59XG5cbi8qKiBhZ2VudCBcdThGRDBcdTg4NENcdTY1RjZcdTMwMDIgKi9cbmV4cG9ydCBpbnRlcmZhY2UgQWdlbnRMb29wIHtcbiAgLyoqIFx1NTkwNFx1NzQwNlx1NEUwMFx1Njc2MVx1NTIxQVx1ODQzRFx1NUU5M1x1NzY4NFx1NkQ4OFx1NjA2Rlx1RkYwOFx1NzUzMSBtb2NrIC8gXHU3RjUxXHU1MTczXHU1NkRFXHU4QzAzXHVGRjA5XHUzMDAyICovXG4gIGhhbmRsZShyZWM6IEZlZWRSZWNvcmQpOiB2b2lkXG4gIC8qKiBcdTVGNTNcdTUyNERcdTczQjBcdTU3M0FcdTVGRUJcdTcxNjdcdUZGMDhcdTk3NjJcdTY3N0ZcdThGNkVcdThCRTJcdTc1MjhcdUZGMDlcdTMwMDIgKi9cbiAgc25hcHNob3QoKTogQWdlbnRTbmFwc2hvdFxuICAvKiogXHU2RTA1XHU3QTdBXHU0RUZCXHU1MkExXHUzMDAxXHU4QkEyXHU5NjA1XHU0RTBFXHU0RThCXHU0RUY2XHVGRjA4XHU2NUU3XHU1NTI0XHU5MTkyXHU4MUVBXHU1MkE4XHU0RjVDXHU1RTlGXHVGRjA5XHUzMDAyICovXG4gIGNsb3NlKCk6IHZvaWRcbiAgcmVzZXQoKTogdm9pZFxuICBjYW5jZWxGb3JBY2NvdW50Q2hhbmdlKCk6IHZvaWRcbiAgLyoqIFx1N0FDQlx1NTM3M1x1NjhDMFx1NjdFNVx1NEUwMFx1NkIyMVx1NTIzMFx1NjcxRlx1NUI5QVx1NjVGNlx1RkYwOFx1NkQ0Qlx1OEJENVx1NzUyOFx1RkYxQlx1NkI2M1x1NUUzOFx1NzUzMVx1NTE4NVx1OTBFOFx1OEJBMVx1NjVGNlx1NTY2OFx1OUE3MVx1NTJBOFx1RkYwOVx1MzAwMiAqL1xuICB0aWNrU2NoZWR1bGVycygpOiB2b2lkXG4gIC8qKiBcdTdCNDlcdTVGNTNcdTUyNERcdTk2MUZcdTUyMTdcdThERDFcdTdBN0FcdUZGMDhcdTZENEJcdThCRDVcdTc1MjhcdUZGMDlcdTMwMDIgKi9cbiAgaWRsZSgpOiBQcm9taXNlPHZvaWQ+XG59XG5cbi8qKlxuICogXHU1RUZBXHU0RTAwXHU0RTJBIGFnZW50IFx1OEZEMFx1ODg0Q1x1NjVGNlx1MzAwMlxuICogQHBhcmFtIG9wdGlvbnMgXHU4OUMxIEFnZW50TG9vcE9wdGlvbnNcdTMwMDJcbiAqIEByZXR1cm5zIFx1OEZEMFx1ODg0Q1x1NjVGNlx1NUI5RVx1NEY4Qlx1MzAwMlxuICovXG5leHBvcnQgZnVuY3Rpb24gY3JlYXRlQWdlbnRMb29wKG9wdGlvbnM6IEFnZW50TG9vcE9wdGlvbnMpOiBBZ2VudExvb3Age1xuICBjb25zdCBub3cgPSBvcHRpb25zLm5vdyA/PyBEYXRlLm5vd1xuICBjb25zdCB7IHN0b3JlLCBwZW5kaW5nLCBzYXZlLCBhY2NlcHQsIHJlc3RvcmVkIH0gPSBvcGVuQWdlbnRTdGF0ZShvcHRpb25zLnN0YXRlRmlsZSwgbm93KVxuICBjb25zdCBxdWV1ZSA9IGNyZWF0ZVNlcmlhbFF1ZXVlKClcbiAgLyoqIFx1NjcwMFx1OEZEMVx1NkQzQlx1NTJBOFx1NjVFNVx1NUZEN1x1MzAwMiAqL1xuICBsZXQgZXZlbnRzOiBBZ2VudEV2ZW50W10gPSBbXVxuICAvKiogXHU2NUU1XHU1RkQ3XHU1RThGXHU1M0Y3XHUzMDAyICovXG4gIGxldCBzZXEgPSAwXG4gIC8qKiBcdTRFRTNcdTZCMjFcdUZGMUFyZXNldCBcdTY1RjYgKzFcdUZGMENcdTY1RTdcdTU1MjRcdTkxOTJcdTYzNkVcdTZCNjRcdTgxRUFcdTUyQThcdTRGNUNcdTVFOUZcdTMwMDIgKi9cbiAgbGV0IGdlbmVyYXRpb24gPSAwXG5cbiAgLyoqXG4gICAqIFx1OEJCMFx1NEUwMFx1Njc2MVx1NkQzQlx1NTJBOFx1NjVFNVx1NUZEN1x1RkYwOFx1NTQwQ1x1NjVGNlx1OEY2Q1x1N0VEOVx1NUJCRlx1NEUzQiBsb2dnZXJcdUZGMDlcdTMwMDJcbiAgICogQHBhcmFtIGtpbmQgXHU0RThCXHU0RUY2XHU3QzdCXHU1NzhCXHUzMDAyXG4gICAqIEBwYXJhbSB0ZXh0IFx1NjNDRlx1OEZGMFx1MzAwMlxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcbiAgICovXG4gIGZ1bmN0aW9uIGxvZyhraW5kOiBBZ2VudEV2ZW50S2luZCwgdGV4dDogc3RyaW5nKTogdm9pZCB7XG4gICAgc2VxICs9IDFcbiAgICBldmVudHMucHVzaCh7IHNlcSwgYXQ6IG5vdygpLCBraW5kLCB0ZXh0IH0pXG4gICAgaWYgKGV2ZW50cy5sZW5ndGggPiBNQVhfRVZFTlRTKSBldmVudHMgPSBldmVudHMuc2xpY2UoZXZlbnRzLmxlbmd0aCAtIE1BWF9FVkVOVFMpXG4gICAgb3B0aW9ucy5sb2c/LihgWyR7a2luZH1dICR7dGV4dH1gKVxuICB9XG5cbiAgLyoqXG4gICAqIFx1NjI4QVx1NEUwMFx1NkIyMVx1NTUyNFx1OTE5Mlx1NjM5Mlx1OEZEQlx1NEUzMlx1ODg0Q1x1OTYxRlx1NTIxN1x1RkYxQnJlc2V0IFx1NEU0Qlx1NTQwRVx1NjM5Mlx1OTYxRlx1NzY4NFx1NjVFN1x1NTUyNFx1OTE5Mlx1NzZGNFx1NjNBNVx1NEUyMlx1NUYwM1x1MzAwMlxuICAgKiBAcGFyYW0gd2FrZSBcdTU1MjRcdTkxOTJcdTY3NjVcdTZFOTBcdTMwMDJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXG4gICAqL1xuICBsZXQgcm91dGluZzogUGVuZGluZ1dha2VbXSB8IG51bGwgPSBudWxsXG4gIGZ1bmN0aW9uIGRpc3BhdGNoKHdha2U6IFdha2VDYXVzZSk6IHZvaWQge1xuICAgIGNvbnN0IGVudHJ5ID0geyB3YWtlLCBzdGFydGVkOiBmYWxzZSB9XG4gICAgcGVuZGluZy5wdXNoKGVudHJ5KVxuICAgIGlmIChyb3V0aW5nKSB7XG4gICAgICByb3V0aW5nLnB1c2goZW50cnkpXG4gICAgICByZXR1cm5cbiAgICB9XG4gICAgc2F2ZSgpXG4gICAgZW5xdWV1ZShlbnRyeSlcbiAgfVxuXG4gIGZ1bmN0aW9uIGVucXVldWUoZW50cnk6IFBlbmRpbmdXYWtlKTogdm9pZCB7XG4gICAgY29uc3Qgd2FrZSA9IGVudHJ5Lndha2VcbiAgICBjb25zdCBnZW4gPSBnZW5lcmF0aW9uXG4gICAgcXVldWUucHVzaChhc3luYyAoKSA9PiB7XG4gICAgICBpZiAoZ2VuICE9PSBnZW5lcmF0aW9uKSByZXR1cm5cbiAgICAgIGVudHJ5LnN0YXJ0ZWQgPSB0cnVlXG4gICAgICBzYXZlKClcbiAgICAgIHRyeSB7XG4gICAgICAgIGlmICh3YWtlLmtpbmQgIT09ICdzY2hlZHVsZXInICYmIG9wdGlvbnMuY2FuUmVhZCAmJiAhb3B0aW9ucy5jYW5SZWFkKHdha2UucmVjLmNoYXRJZCkpIHJldHVyblxuICAgICAgICBhd2FpdCBydW5XYWtlKFxuICAgICAgICAgIHtcbiAgICAgICAgICAgIHByb3ZpZGVyOiBvcHRpb25zLnByb3ZpZGVyLFxuICAgICAgICAgICAgc3RvcmUsXG4gICAgICAgICAgICBsbG06IG9wdGlvbnMubGxtLFxuICAgICAgICAgICAgbm93LFxuICAgICAgICAgICAgbWF4Um91bmRzOiBvcHRpb25zLm1heFJvdW5kcyxcbiAgICAgICAgICAgIGNoZWNrcG9pbnQ6IHNhdmUsXG4gICAgICAgICAgICBhbGl2ZTogKCkgPT4gZ2VuID09PSBnZW5lcmF0aW9uLFxuICAgICAgICAgICAgbG9nLFxuICAgICAgICAgIH0sXG4gICAgICAgICAgd2FrZSxcbiAgICAgICAgKVxuICAgICAgfSBjYXRjaCAoZXJyb3IpIHtcbiAgICAgICAgbG9nKCdlcnJvcicsIGBhZ2VudCBcdThGRDBcdTg4NENcdTU5MzFcdThEMjVcdUZGMUEke2Vycm9yIGluc3RhbmNlb2YgRXJyb3IgPyBlcnJvci5tZXNzYWdlIDogU3RyaW5nKGVycm9yKX1gKVxuICAgICAgfSBmaW5hbGx5IHtcbiAgICAgICAgLy8gXHU1NTI0XHU5MTkyXHU5MUNDXHU3Njg0XHU1REU1XHU1MTc3XHU1M0VGXHU4MEZEXHU2NUIwXHU1RUZBIC8gXHU1M0Q2XHU2RDg4IC8gXHU2NTM5XHU0RTg2XHU1QjlBXHU2NUY2XHVGRjBDXHU1NTI0XHU5MTkyXHU3RUQzXHU2NzVGXHU1NDBFXHU5MUNEXHU2NUIwXHU0RTBBXHU1RjI2XHVGRjA4XHU1NDI2XHU1MjE5XHU2NUIwXHU1QjlBXHU2NUY2XHU2QzM4XHU4RkRDXHU3QjQ5XHU0RTBEXHU1MjMwIHRpY2tcdUZGMDlcbiAgICAgICAgaWYgKGdlbiA9PT0gZ2VuZXJhdGlvbikge1xuICAgICAgICAgIHBlbmRpbmcuc3BsaWNlKHBlbmRpbmcuaW5kZXhPZihlbnRyeSksIDEpXG4gICAgICAgICAgc2F2ZSgpXG4gICAgICAgICAgc2NoZWR1bGVyUnVubmVyLnJlZnJlc2goKVxuICAgICAgICB9XG4gICAgICB9XG4gICAgfSlcbiAgfVxuXG4gIGNvbnN0IHJvdXRlciA9IGNyZWF0ZVJvdXRlcih7IHByb3ZpZGVyOiBvcHRpb25zLnByb3ZpZGVyLCBzdG9yZSwgbm93LCBkaXNwYXRjaCwgbG9nIH0pXG4gIGNvbnN0IHNjaGVkdWxlclJ1bm5lciA9IGNyZWF0ZVNjaGVkdWxlclJ1bm5lcih7IHN0b3JlLCBub3csIGRpc3BhdGNoLCBsb2cgfSlcbiAgZnVuY3Rpb24gaGFuZGxlKHJlYzogRmVlZFJlY29yZCk6IHZvaWQge1xuICAgIGlmICghYWNjZXB0KHJlYykpIHJldHVyblxuICAgIGNvbnN0IGVudHJpZXM6IFBlbmRpbmdXYWtlW10gPSBbXVxuICAgIHJvdXRpbmcgPSBlbnRyaWVzXG4gICAgdHJ5IHtcbiAgICAgIHJvdXRlci5oYW5kbGUocmVjKVxuICAgICAgc2F2ZSgpXG4gICAgfSBmaW5hbGx5IHtcbiAgICAgIHJvdXRpbmcgPSBudWxsXG4gICAgfVxuICAgIGZvciAoY29uc3QgZW50cnkgb2YgZW50cmllcykgZW5xdWV1ZShlbnRyeSlcbiAgfVxuXG4gIGxldCBjbG9zZWQgPSBmYWxzZVxuICBsZXQgcmVjb3ZlcmluZyA9IHJlc3RvcmVkXG4gIGNvbnN0IGFycml2aW5nOiBGZWVkUmVjb3JkW10gPSBbXVxuICBjb25zdCByZWNvdmVyeUdlbmVyYXRpb24gPSBnZW5lcmF0aW9uXG4gIGNvbnN0IHJlY292ZXJ5ID0gcmVzdG9yZWQgPyByZWNvdmVyQWdlbnQoe1xuICAgIHBlbmRpbmcsIGFycml2aW5nLCBzdG9yZSwgbm93LCBlbnF1ZXVlLCBoYW5kbGUsIGxvZywgc2F2ZSxcbiAgICBpZGxlOiBxdWV1ZS5pZGxlLFxuICAgIGFsaXZlOiAoKSA9PiAhY2xvc2VkICYmIGdlbmVyYXRpb24gPT09IHJlY292ZXJ5R2VuZXJhdGlvbixcbiAgICBoaXN0b3J5U2luY2VTaHV0ZG93bjogb3B0aW9ucy5yZWNvdmVyeU1lc3NhZ2VzLFxuICAgIHJlc3VtZSgpIHtcbiAgICAgIHJlY292ZXJpbmcgPSBmYWxzZVxuICAgICAgc2NoZWR1bGVyUnVubmVyLnN0YXJ0KClcbiAgICB9LFxuICB9KS5jYXRjaCgoZXJyb3IpID0+IHtcbiAgICBsb2coJ2Vycm9yJywgYFx1NjA2Mlx1NTkwRFx1NjcyQVx1NUI4Q1x1NjIxMFx1RkYwQ1x1NUI5QVx1NjVGNlx1NEZERFx1NjMwMVx1NjY4Mlx1NTA1Q1x1RkYxQSR7U3RyaW5nKGVycm9yKX1gKVxuICB9KSA6IFByb21pc2UucmVzb2x2ZShzY2hlZHVsZXJSdW5uZXIuc3RhcnQoKSlcblxuICByZXR1cm4ge1xuICAgIGhhbmRsZShyZWMpIHtcbiAgICAgIGlmIChjbG9zZWQpIHJldHVyblxuICAgICAgaWYgKHJlY292ZXJpbmcpIGFycml2aW5nLnB1c2gocmVjKVxuICAgICAgZWxzZSBoYW5kbGUocmVjKVxuICAgIH0sXG4gICAgY2xvc2UoKSB7XG4gICAgICBjbG9zZWQgPSB0cnVlXG4gICAgICBnZW5lcmF0aW9uICs9IDFcbiAgICAgIHNjaGVkdWxlclJ1bm5lci5zdG9wKClcbiAgICB9LFxuXG4gICAgc25hcHNob3QoKSB7XG4gICAgICByZXR1cm4ge1xuICAgICAgICBidXN5OiBxdWV1ZS5zaXplKCkgPiAwLFxuICAgICAgICBxdWV1ZTogcXVldWUuc2l6ZSgpLFxuICAgICAgICBqb2JzOiBzdG9yZS5qb2JzKCksXG4gICAgICAgIHN1YnNjcmlwdGlvbnM6IHN0b3JlLnN1YnNjcmlwdGlvbnMoKSxcbiAgICAgICAgc2NoZWR1bGVyczogc3RvcmUuc2NoZWR1bGVycygpLFxuICAgICAgICBldmVudHM6IGV2ZW50cy5zbGljZSgpLFxuICAgICAgfVxuICAgIH0sXG5cbiAgICBjYW5jZWxGb3JBY2NvdW50Q2hhbmdlKCkge1xuICAgICAgZ2VuZXJhdGlvbiArPSAxXG4gICAgICByZWNvdmVyaW5nID0gZmFsc2VcbiAgICAgIGFycml2aW5nLmxlbmd0aCA9IDBcbiAgICAgIHBlbmRpbmcubGVuZ3RoID0gMFxuICAgICAgZm9yIChjb25zdCBqb2Igb2Ygc3RvcmUuam9icygpKSB7XG4gICAgICAgIGlmICghaXNKb2JUZXJtaW5hbChqb2Iuc3RhdGUpKSBzdG9yZS51cGRhdGVKb2Ioam9iLmlkLCB7IHN0YXRlOiAnc3RvcHBlZCcgfSlcbiAgICAgIH1cbiAgICAgIHNhdmUoKVxuICAgICAgc2NoZWR1bGVyUnVubmVyLnN0YXJ0KClcbiAgICAgIGxvZygnc3RvcCcsICdRUSBcdThEMjZcdTUzRjdcdTVERjJcdTUzRDhcdTY2RjRcdUZGMENcdTY1RTdcdTRFRkJcdTUyQTFcdTVERjJcdTUzRDZcdTZEODgnKVxuICAgIH0sXG5cbiAgICByZXNldCgpIHtcbiAgICAgIGdlbmVyYXRpb24gKz0gMVxuICAgICAgc2NoZWR1bGVyUnVubmVyLnN0b3AoKVxuICAgICAgcmVjb3ZlcmluZyA9IGZhbHNlXG4gICAgICBhcnJpdmluZy5sZW5ndGggPSAwXG4gICAgICBzdG9yZS5yZXNldCgpXG4gICAgICBwZW5kaW5nLmxlbmd0aCA9IDBcbiAgICAgIHNhdmUoKVxuICAgICAgZXZlbnRzID0gW11cbiAgICAgIHNjaGVkdWxlclJ1bm5lci5zdGFydCgpXG4gICAgICBsb2coJ3N0b3AnLCAnXHU1REYyXHU5MUNEXHU3RjZFIGFnZW50IFx1NzJCNlx1NjAwMVx1RkYwOFx1NEVGQlx1NTJBMSAvIFx1OEJBMlx1OTYwNSAvIFx1NUI5QVx1NjVGNiAvIFx1NjVFNVx1NUZEN1x1RkYwOScpXG4gICAgfSxcblxuICAgIHRpY2tTY2hlZHVsZXJzKCkge1xuICAgICAgaWYgKCFyZWNvdmVyaW5nICYmICFjbG9zZWQpIHNjaGVkdWxlclJ1bm5lci50aWNrKClcbiAgICB9LFxuXG4gICAgaWRsZSgpIHtcbiAgICAgIHJldHVybiByZWNvdmVyeS50aGVuKCgpID0+IHF1ZXVlLmlkbGUoKSlcbiAgICB9LFxuICB9XG59XG4iLCAiLy8gTHVtYSBcdTAwQjcgXHU1QkJGXHU0RTNCXHU1MzRBXHU4RkI5XHVGRjA4RFNIIFx1NjNEMlx1NEVGNlx1NTE2NVx1NTNFM1x1RkYwOVxuLy9cbi8vIFx1NTNFQVx1NTA1QVx1ODhDNVx1OTE0RFx1RkYxQVx1NUVGQVx1NjVFNVx1NUZEN1x1NTY2OCBcdTIxOTIgXHU1RUZBXHU2M0E3XHU1MjM2XHU5NzYyIFx1MjE5MiBcdTYzMDJcdTk3NjJcdTY3N0ZcdThERUZcdTc1MzEgXHUyMTkyIFx1NjNBNVx1NjNEMlx1NEVGNlx1NzUxRlx1NTQ3RFx1NTQ2OFx1NjcxRlx1MzAwMlxuLy8gXHU1MTc3XHU0RjUzXHU1MjA2XHU1QzQyXHVGRjFBXG4vLyAgIC0gaG9zdC9jb250cm9sLnRzXHVGRjFBXHU5MTREXHU3RjZFXHUzMDAxU25vd0x1bWEgXHU4RkRCXHU3QTBCXHU0RTBFXHU2M0E1XHU1MTY1XHUzMDAxXHU3MkI2XHU2MDAxXHU1RkVCXHU3MTY3XHVGRjA4XHU0RTBEXHU4QkE0IEhUVFBcdUZGMDlcbi8vICAgLSBob3N0L3JvdXRlcy50c1x1RkYxQS9sdW1hL2FwaS8qIFx1NzY4NCBIVFRQIFx1OEJFRFx1NEU0OVx1RkYwOFx1NEUwRFx1NTA1QVx1NEUxQVx1NTJBMVx1NTIyNFx1NjVBRFx1RkYwOVxuLy8gICAtIG9uZWJvdC9zbm93bHVtYS9cdUZGMUFTbm93THVtYSBcdTY4QzBcdTZENEJcdTMwMDFcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQTJcdTYyMzdcdTdBRUZcdTMwMDFcdThGREJcdTdBMEJcdTdCQTFcdTc0MDZcbi8vICAgLSBvbmVib3QvZ2F0ZXdheS50c1x1RkYxQU9uZUJvdCBcdTRFOEJcdTRFRjZcdTYzQTVcdTUxNjVcdUZGMDhcdTZCNjNcdTU0MTEgV1MgKyBcdTY1QURcdTdFQkZcdTkxQ0RcdThGREVcdUZGMDlcbi8vICAgLSBxcS1tc2ctc3RvcmUvXHVGRjFBXHU2MTFGXHU3N0U1XHU1QzQyXHVGRjA4XHU2NzQzXHU5NjUwIC8gZmVlZCAvIFx1NTZERVx1ODg2NSAvIFx1NEU4Qlx1NEVGNlx1NTE2NVx1NTNFM1x1RkYwOVx1RkYwQ1x1NTNFQVx1NEVDRSBpbmRleC50cyBcdTVCRkNcdTUxNjVcbi8vIFx1OEZEOFx1NkNBMVx1NTA1QVx1NzY4NFx1RkYxQVx1NEYxQVx1OEJERCAvIFx1OEJBMlx1OTYwNSAvIFx1NEVGQlx1NTJBMSAvIFx1NUJBMVx1NjI3OVx1NTZERVx1OERFRlx1RkYwOFx1ODlDMSBtYXJrZG93bi9cdTUyMDZcdTZCNjVcdTVCOUVcdTczQjBcdTY1QjlcdTY4NDgubWQgXHU3QjJDIDMgXHU2QjY1XHU4RDc3XHVGRjA5XHUzMDAyXG4vL1xuLy8gXHU2Q0U4XHU2MTBGXHVGRjFBXHU4RkQ5XHU0RTJBXHU2NTg3XHU0RUY2XHU2NjJGIFR5cGVTY3JpcHQgXHU2RTkwXHU3ODAxXHVGRjBDRFNIIFx1NUI5RVx1OTY0NVx1NTJBMFx1OEY3RFx1NzY4NFx1NjYyRiBzY3JpcHRzL2J1aWxkLWhvc3QubWpzIFx1NjI1M1x1NTFGQVx1Njc2NVx1NzY4NCBkaXN0L2hvc3QuanNcdTMwMDJcbi8vIFx1NjUzOVx1NUI4Q1x1NUZDNVx1OTg3QiBgbnBtIHJ1biBidWlsZDpob3N0YCBcdTVFNzZcdTkxQ0RcdTU0MkYgRFNIXHUzMDAyXG5cbmltcG9ydCB7IGRhdGFEaXIgfSBmcm9tICcuL2NvcmUvc3RvcmUuanMnXG5pbXBvcnQgeyBjcmVhdGVMb2dnZXIgfSBmcm9tICcuL2NvcmUvbG9nZ2VyLmpzJ1xuaW1wb3J0IHsgY3JlYXRlQ29udHJvbCB9IGZyb20gJy4vaG9zdC9jb250cm9sLmpzJ1xuaW1wb3J0IHsgcmVnaXN0ZXJSb3V0ZXMgfSBmcm9tICcuL2hvc3Qvcm91dGVzLmpzJ1xuaW1wb3J0IHsgY3JlYXRlTW9ja1FRLCByZWdpc3Rlck1vY2tSb3V0ZXMgfSBmcm9tICcuL21vY2stcXEvaW5kZXguanMnXG5pbXBvcnQgeyBjcmVhdGVMaXZlQ2hhdFByb3ZpZGVyIH0gZnJvbSAnLi9vbmVib3QvY2hhdC1wcm92aWRlci5qcydcbmltcG9ydCB7IGNyZWF0ZUV2ZW50Q2xpZW50IH0gZnJvbSAnLi9vbmVib3QvZ2F0ZXdheS5qcydcbmltcG9ydCB7XG4gIGNyZWF0ZUFnZW50TG9vcCxcbiAgY3JlYXRlSG9zdExsbSxcbiAgcmVnaXN0ZXJBZ2VudFJvdXRlcyxcbn0gZnJvbSAnLi9xcS1hZ2VudC1sb29wL2luZGV4LmpzJ1xuaW1wb3J0IHR5cGUgeyBBZ2VudExvb3AsIEFnZW50TG9vcE9wdGlvbnMsIEhvc3REZWZhdWx0TW9kZWwsIEhvc3RMbG1TZXJ2aWNlIH0gZnJvbSAnLi9xcS1hZ2VudC1sb29wL2luZGV4LmpzJ1xuaW1wb3J0IHsgY3JlYXRlRmVlZFJ1bnRpbWUsIGZldGNoRnJpZW5kSGlzdG9yeSwgZmV0Y2hHcm91cEhpc3RvcnksIHR5cGUgRmVlZFJlY29yZCB9IGZyb20gJy4vcXEtbXNnLXN0b3JlL2luZGV4LmpzJ1xuaW1wb3J0IHR5cGUgeyBIb3N0Q29udGV4dCB9IGZyb20gJy4vdHlwZXMvaG9zdC1jb250ZXh0LmpzJ1xuXG4vKiogXHU2M0QyXHU0RUY2XHU1NDBEXHVGRjFBXHU0RTBFIGNvcmRpcy5wYXRjaC55bWwgXHU5MUNDXHU3Njg0IGlkIFx1NEUwMFx1ODFGNFx1RkYwQ1x1NjVFNVx1NUZEN1x1NTQ4Q1x1OTc2Mlx1Njc3Rlx1OTFDQ1x1OTBGRFx1NjMwOVx1OEZEOVx1NEUyQVx1NTQwRFx1NUI1N1x1NjI3RVx1NUI4M1x1MzAwMiAqL1xuZXhwb3J0IGNvbnN0IG5hbWUgPSAnbHVtYSdcblxuLyoqIFx1OTcwMFx1ODk4MVx1NzY4NFx1NUJCRlx1NEUzQlx1NjcwRFx1NTJBMVx1RkYxQVx1OTc2Mlx1Njc3Rlx1NjNBNVx1NTNFM1x1ODk4MVx1NzUyOCB3ZWJTZXJ2ZXJcdUZGMUJcdTZDQTFcdTY3MDlcdTVCODNcdTVDMzFcdTUzRUFcdThERDFcdTU0MEVcdTUzRjBcdTc2ODQgU25vd0x1bWEgXHU3QkExXHU3NDA2XHUzMDAyICovXG5leHBvcnQgY29uc3QgaW5qZWN0ID0gWyd3ZWJTZXJ2ZXInXVxuXG4vKiogXHU5NzYyXHU2NzdGXHU2M0E1XHU1M0UzXHU1MjREXHU3RjAwXHVGRjBDXHU3RjUxXHU5ODc1XHU1MzRBXHU4RkI5XHU1MTk5XHU2QjdCXHU1NDBDXHU0RTAwXHU0RTJBXHU1MDNDXHUzMDAyICovXG5jb25zdCBQUkVGSVggPSAnL2x1bWEvYXBpJ1xuY29uc3QgZGV2TW9kZSA9IHByb2Nlc3MuZW52LkxVTUFfREVWX01PREUgPT09ICcxJ1xuXG4vKipcbiAqIFx1NjNEMlx1NEVGNlx1NjMwMlx1OEY3RFx1NTE2NVx1NTNFM1x1RkYwQ1x1NzUzMSBEU0ggXHU1NzI4XHU2RkMwXHU2RDNCXHU4QkU1XHU2M0QyXHU0RUY2XHU2NUY2XHU4QzAzXHU3NTI4XHUzMDAyXG4gKiBAcGFyYW0gY3R4IERTSCBcdTVCQkZcdTRFM0JcdTRFMEFcdTRFMEJcdTY1ODdcdUZGMDhcdTc1MjhcdTUyMzBcdTc2ODRcdTY3MERcdTUyQTFcdTg5QzEgc3JjL3R5cGVzL2hvc3QtY29udGV4dC50c1x1RkYwOVx1MzAwMlxuICovXG5leHBvcnQgZnVuY3Rpb24gYXBwbHkoY3R4OiBIb3N0Q29udGV4dCk6IHZvaWQge1xuICBjb25zdCBsb2dnZXIgPSBjcmVhdGVMb2dnZXIoeyBkc2g6IGN0eCB9KVxuICBjb25zdCBsb2cgPSBsb2dnZXIuY2hpbGQoJ2NvcmUnKVxuICBsZXQgbGl2ZUFnZW50OiBBZ2VudExvb3AgfCB1bmRlZmluZWRcbiAgbGV0IGFjY291bnRDaGFuZ2VkID0gZmFsc2VcbiAgY29uc3QgY29udHJvbCA9IGNyZWF0ZUNvbnRyb2wobG9nZ2VyLCAoKSA9PiB7XG4gICAgYWNjb3VudENoYW5nZWQgPSB0cnVlXG4gICAgbGl2ZUFnZW50Py5jYW5jZWxGb3JBY2NvdW50Q2hhbmdlKClcbiAgfSlcbiAgbGV0IGRpc3BhdGNoTGl2ZTogKChyZWM6IEZlZWRSZWNvcmQpID0+IHZvaWQpIHwgdW5kZWZpbmVkXG4gIGxldCBhY3RpdmUgPSB0cnVlXG4gIGNvbnN0IHJ1bnRpbWUgPSBjcmVhdGVGZWVkUnVudGltZSh7XG4gICAgLy8gXHU0RTNCXHU0RUJBXHU1M0Y3XHU2QkNGXHU2QjIxXHU3M0IwXHU1M0Q2XHVGRjFBXHU5NzYyXHU2NzdGXHU2NTM5XHU1M0Y3XHU1NDBFXHU2NzQzXHU5NjUwXHU3N0VEXHU4REVGXHU0RTBFXHU1NkRFXHU4ODY1XHU3QUNCXHU1MzczXHU4RERGXHU5NjhGXHVGRjA4XHU0RTBFIFBvbGljeSBcdTcwRURcdTc1MUZcdTY1NDhcdTUzRTNcdTVGODRcdTRFMDBcdTgxRjRcdUZGMDlcbiAgICBvd25lclVpbjogKCkgPT4gY29udHJvbC5jb25maWcoKS5jb25maWcudXNlclFRLFxuICAgIHNlbGZVaW46ICgpID0+IGNvbnRyb2wuY29uZmlnKCkuY29uZmlnLmJvdFFRLFxuICAgIGxvZzogbG9nZ2VyLmNoaWxkKCdzdG9yZScpLFxuICAgIGRpc3BhdGNoOiAocmVjKSA9PiBkaXNwYXRjaExpdmU/LihyZWMpLFxuICAgIC8vIFx1NTZERVx1ODg2NVx1OTc2MFx1NUI4M1x1NjJDOVx1N0Y1MVx1NTE3M1x1NTM4Nlx1NTNGMlx1RkYxQlx1NTczMFx1NTc0MFx1NkJDRlx1NkIyMVx1NzNCMFx1OEJGQlx1RkYwQ1x1OTc2Mlx1Njc3Rlx1NjUzOVx1NEU4Nlx1OTE0RFx1N0Y2RVx1NEUwQlx1NEUwMFx1OEY2RVx1ODFFQVx1NTJBOFx1NzUxRlx1NjU0OFxuICAgIGZldGNoOiBhc3luYyAoY2hhdElkLCBwYWdlKSA9PiB7XG4gICAgICBjb25zdCBlbmRwb2ludCA9IGNvbnRyb2wuZW5kcG9pbnQoKVxuICAgICAgaWYgKGNoYXRJZC5zdGFydHNXaXRoKCdncm91cDonKSkge1xuICAgICAgICByZXR1cm4gZmV0Y2hHcm91cEhpc3RvcnkoZW5kcG9pbnQsIGNoYXRJZC5zbGljZSgnZ3JvdXA6Jy5sZW5ndGgpLCB7IHNlcTogcGFnZS5zZXEsIGNvdW50OiBwYWdlLmNvdW50IH0pXG4gICAgICB9XG4gICAgICBpZiAoY2hhdElkLnN0YXJ0c1dpdGgoJ3ByaXZhdGU6JykpIHtcbiAgICAgICAgcmV0dXJuIGZldGNoRnJpZW5kSGlzdG9yeShlbmRwb2ludCwgY2hhdElkLnNsaWNlKCdwcml2YXRlOicubGVuZ3RoKSwge1xuICAgICAgICAgIHNlcTogcGFnZS5zZXEsXG4gICAgICAgICAgY291bnQ6IHBhZ2UuY291bnQsXG4gICAgICAgIH0pXG4gICAgICB9XG4gICAgICB0aHJvdyBuZXcgRXJyb3IoYFx1NEYxQVx1OEJERCBpZCBcdTRFMERcdTU0MDhcdTZDRDVcdUZGMUEke2NoYXRJZH1gKVxuICAgIH0sXG4gIH0pXG5cbiAgY29uc3QgbGl2ZUNoYXQgPSBjcmVhdGVMaXZlQ2hhdFByb3ZpZGVyKHtcbiAgICBydW50aW1lLFxuICAgIGFjY291bnQ6ICgpID0+IGNvbnRyb2wuY29uZmlnKCkuY29uZmlnLFxuICAgIGVuZHBvaW50OiAoKSA9PiBjb250cm9sLmVuZHBvaW50KCksXG4gICAgYWN0aXZlOiAoKSA9PiBhY3RpdmUsXG4gIH0pXG5cbiAgLyoqIFx1NzcxRlx1NUI5RVx1NTQ4Q1x1NkEyMVx1NjJERiBBZ2VudCBcdTU5MERcdTc1MjhcdTZBMjFcdTU3OEJcdTYzQTVcdTUxNjVcdUZGMENcdTU0MDRcdTgxRUFcdTdCQTFcdTc0MDZcdTcyQjZcdTYwMDFcdTU0OENcdTc1MUZcdTU0N0RcdTU0NjhcdTY3MUZcdTMwMDIgKi9cbiAgZnVuY3Rpb24gc3RhcnRBZ2VudChvcHRpb25zOiBPbWl0PEFnZW50TG9vcE9wdGlvbnMsICdsbG0nIHwgJ2xvZyc+KTogQWdlbnRMb29wIHtcbiAgICByZXR1cm4gY3JlYXRlQWdlbnRMb29wKHtcbiAgICAgIC4uLm9wdGlvbnMsXG4gICAgICBsbG06ICgpID0+XG4gICAgICAgIGNyZWF0ZUhvc3RMbG0oe1xuICAgICAgICAgIGdldExsbTogKCkgPT4gY3R4LmdldCgnbGxtJykgYXMgSG9zdExsbVNlcnZpY2UgfCB1bmRlZmluZWQsXG4gICAgICAgICAgZ2V0TW9kZWw6ICgpID0+IGN0eC5nZXQoJ2FnZW50RGVmYXVsdE1vZGVsJykgYXMgSG9zdERlZmF1bHRNb2RlbCB8IHVuZGVmaW5lZCxcbiAgICAgICAgfSksXG4gICAgICBsb2c6IChsaW5lKSA9PiBsb2cuaW5mbyhsaW5lKSxcbiAgICB9KVxuICB9XG5cbiAgY29uc3Qgd2ViU2VydmVyID0gY3R4LndlYlNlcnZlclxuICBpZiAoIXdlYlNlcnZlcikge1xuICAgIGxvZy53YXJuKCdcdTVCQkZcdTRFM0JcdTZDQTFcdTY3MDkgd2ViU2VydmVyIFx1NjcwRFx1NTJBMVx1RkYwQ1x1OTc2Mlx1Njc3Rlx1NjNBNVx1NTNFM1x1NEUwRFx1NkNFOFx1NTE4Q1x1RkYwOFx1NTQwRVx1NTNGMFx1NzY4NCBTbm93THVtYSBcdTdCQTFcdTc0MDZcdTcxNjdcdTVFMzhcdUZGMDknKVxuICB9IGVsc2Uge1xuICAgIHJlZ2lzdGVyUm91dGVzKHtcbiAgICAgIHdlYlNlcnZlcixcbiAgICAgIGVmZmVjdDogKGluc3RhbGwsIGxhYmVsKSA9PiBjdHguZWZmZWN0KGluc3RhbGwsIGxhYmVsKSxcbiAgICAgIHByZWZpeDogUFJFRklYLFxuICAgICAgY29udHJvbCxcbiAgICAgIHJ1bnRpbWUsXG4gICAgfSlcbiAgfVxuXG4gIGlmICh3ZWJTZXJ2ZXIgJiYgZGV2TW9kZSkge1xuICAgIC8vIG1vY2stcXFcdUZGMUFhZ2VudCBcdThDMDNcdThCRDVcdTk3NjJcdTY3N0ZcdTc1MjhcdTc2ODRcdTZBMjFcdTYyREYgUVFcdUZGMDhcdTUxODVcdTVCNThcdTYwMDFcdUZGMENcdTRFMERcdThGREUgU25vd0x1bWFcdTMwMDFcdTRFMERcdTUxOTkgZmVlZFx1RkYwOVx1MzAwMlxuICAgIGNvbnN0IG1vY2sgPSBjcmVhdGVNb2NrUVEoRGF0ZS5ub3csIGRhdGFEaXIoJ21vY2stcXEuanNvbicpKVxuICAgIHJlZ2lzdGVyTW9ja1JvdXRlcyh7XG4gICAgICB3ZWJTZXJ2ZXIsXG4gICAgICBlZmZlY3Q6IChpbnN0YWxsLCBsYWJlbCkgPT4gY3R4LmVmZmVjdChpbnN0YWxsLCBsYWJlbCksXG4gICAgICBwcmVmaXg6IFBSRUZJWCxcbiAgICAgIG1vY2ssXG4gICAgfSlcblxuICAgIC8vIGFnZW50LWxvb3BcdUZGMUFcdTk3NjJcdTY3N0ZcdTRFMEFcdTRFRTVcdTRFQkFcdTdDN0JcdThFQUJcdTRFRkRcdTUzRDFcdTc2ODRcdTZCQ0ZcdTY3NjFcdTZEODhcdTYwNkZcdTkwRkRcdTRGMUFcdTU2REVcdThDMDNcdTUyMzAgaGFuZGxlXHVGRjFCXG4gICAgLy8gXHU2QTIxXHU1NzhCXHU4RDcwXHU1QkJGXHU0RTNCIGxsbSBcdTY3MERcdTUyQTFcdUZGMDhcdTZCQ0ZcdTZCMjFcdTU1MjRcdTkxOTJcdTczQjBcdTUzRDZcdUZGMENcdTY3MERcdTUyQTFcdTU0MEVcdTZDRThcdTUxOENcdTRFNUZcdTgwRkRcdTc1MjhcdTRFMEFcdUZGMDlcdTMwMDJcbiAgICBjb25zdCBtb2NrQWdlbnQgPSBzdGFydEFnZW50KHtcbiAgICAgIHByb3ZpZGVyOiBtb2NrLnByb3ZpZGVyLFxuICAgICAgc3RhdGVGaWxlOiBkYXRhRGlyKCdtb2NrLWFnZW50Lmpzb24nKSxcbiAgICAgIHJlY292ZXJ5TWVzc2FnZXM6ICgpID0+IG1vY2sucHJvdmlkZXIubGlzdENvbnRhY3RzKCkuZmxhdE1hcChcbiAgICAgICAgKGNoYXQpID0+IG1vY2sucHJvdmlkZXIucmVhZE1lc3NhZ2VzKGNoYXQuY2hhdElkLCBJbmZpbml0eSksXG4gICAgICApLFxuICAgIH0pXG4gICAgY3R4LmVmZmVjdCgoKSA9PiAoKSA9PiBtb2NrQWdlbnQuY2xvc2UoKSwgJ2x1bWE6IFx1NkEyMVx1NjJERiBBZ2VudCcpXG4gICAgcmVnaXN0ZXJBZ2VudFJvdXRlcyh7XG4gICAgICB3ZWJTZXJ2ZXIsXG4gICAgICBlZmZlY3Q6IChpbnN0YWxsLCBsYWJlbCkgPT4gY3R4LmVmZmVjdChpbnN0YWxsLCBsYWJlbCksXG4gICAgICBwcmVmaXg6IFBSRUZJWCxcbiAgICAgIGFnZW50OiBtb2NrQWdlbnQsXG4gICAgfSlcbiAgICBtb2NrLnNldEFnZW50KChyZWMpID0+IG1vY2tBZ2VudC5oYW5kbGUocmVjKSlcbiAgfVxuXG4gIC8vIE9uZUJvdCBcdTRFOEJcdTRFRjZcdTYzQTVcdTUxNjVcdUZGMDhcdTUyMDZcdTZCNjVcdTVCOUVcdTczQjBcdTY1QjlcdTY4NDhcdTdCMkMgMCBcdTZCNjVcdUZGMDlcdUZGMUFcdThGREUgU25vd0x1bWEgXHU3Njg0XHU2QjYzXHU1NDExIFdTIFx1NjUzNlx1NTE2OFx1OTFDRlx1NEU4Qlx1NEVGNlx1MzAwMlxuICAvLyBcdTU3MzBcdTU3NDBcdTZCQ0ZcdTZCMjFcdTVDMURcdThCRDVcdTkwRkRcdTczQjBcdThCRkJcdUZGMENcdTk3NjJcdTY3N0ZcdTY1MzlcdTRFODYgU25vd0x1bWEgXHU3NkVFXHU1RjU1IC8gXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU0RTBCXHU0RTAwXHU4RjZFXHU4MUVBXHU1MkE4XHU3NTFGXHU2NTQ4XHUzMDAyXG4gIGNvbnN0IGxpdmUgPSBjcmVhdGVFdmVudENsaWVudCh7XG4gICAgZW5kcG9pbnQ6ICgpID0+IGNvbnRyb2wuZW5kcG9pbnQoKSxcbiAgICBleHBlY3RVaW46ICgpID0+IGNvbnRyb2wuY29uZmlnKCkuY29uZmlnLmJvdFFRLFxuICAgIG9uRXZlbnQ6IChldikgPT4ge1xuICAgICAgY29uc3QgeyBib3RRUSwgdXNlclFRIH0gPSBjb250cm9sLmNvbmZpZygpLmNvbmZpZ1xuICAgICAgY29uc3QgdmVyaWZpZWQgPSBib3RRUSAhPT0gJycgJiYgdXNlclFRICE9PSAnJyAmJiBib3RRUSAhPT0gdXNlclFRICYmIFN0cmluZyhldi5zZWxmX2lkID8/ICcnKSA9PT0gYm90UVFcbiAgICAgIGlmIChhY3RpdmUgJiYgdmVyaWZpZWQpIHtcbiAgICAgICAgaWYgKCFsaXZlQWdlbnQpIHtcbiAgICAgICAgICBjb25zdCBsb29wID0gc3RhcnRBZ2VudCh7XG4gICAgICAgICAgICBwcm92aWRlcjogbGl2ZUNoYXQucHJvdmlkZXIsXG4gICAgICAgICAgICBzdGF0ZUZpbGU6IGRhdGFEaXIoJ2FnZW50Lmpzb24nKSxcbiAgICAgICAgICAgIGNhblJlYWQ6IChjaGF0SWQpID0+IHJ1bnRpbWUuYWNjZXNzLmNhblJlYWQoY2hhdElkKSxcbiAgICAgICAgICB9KVxuICAgICAgICAgIGxpdmVBZ2VudCA9IGxvb3BcbiAgICAgICAgICBpZiAoYWNjb3VudENoYW5nZWQpIGxvb3AuY2FuY2VsRm9yQWNjb3VudENoYW5nZSgpXG4gICAgICAgICAgbGl2ZUNoYXQucHJvdmlkZXIub25NZXNzYWdlKChyZWMpID0+IGxvb3AuaGFuZGxlKHJlYykpXG4gICAgICAgIH1cbiAgICAgICAgZGlzcGF0Y2hMaXZlID0gbGl2ZUNoYXQuZGlzcGF0Y2hcbiAgICAgIH1cbiAgICAgIHRyeSB7XG4gICAgICAgIHJ1bnRpbWUuaW5ncmVzcy5vbkV2ZW50KGV2KVxuICAgICAgfSBmaW5hbGx5IHtcbiAgICAgICAgZGlzcGF0Y2hMaXZlID0gdW5kZWZpbmVkXG4gICAgICB9XG4gICAgfSxcbiAgICAvLyBcdThGREVcdTYzQTVcdTVDMzFcdTdFRUEgKyBcdTc2N0JcdTVGNTVcdTUzRjdcdTY4MzhcdTVCRjlcdTkwMUFcdThGQzdcdUZGMDhzZWxmX2lkIFx1NEUwRFx1N0IyNlx1NzY4NFx1NEYxQVx1ODhBQlx1NEUyMlx1NUYwM1x1NUU3Nlx1NjVBRFx1NUYwMFx1RkYwOVx1MjE5MiBcdTYzOTJcdTRFMDBcdTZCMjEgcmVzdGFydCBcdTU2REVcdTg4NjVcdUZGMUJcbiAgICAvLyBcdTRFMEFcdTk3NjIgU25vd0x1bWEgXHU1NDJGXHU1MkE4XHU1NDBFXHU5MEEzXHU2NzYxXHU0RUNEXHU3MTM2XHU0RkREXHU3NTU5XHVGRjFBXHU2Q0ExXHU5MTREIFdTIFx1NTczMFx1NTc0MFx1NjVGNlx1OTc2MFx1NUI4M1x1NTE1Q1x1NUU5NVxuICAgIG9uUmVhZHk6ICgpID0+IHJ1bnRpbWUuc3RhcnQoKSxcbiAgICBvblJlY29ubmVjdDogKHsgZnJvbSwgdG8gfSkgPT4gcnVudGltZS5ub3RlRGlzY29ubmVjdChmcm9tLCB0byksXG4gICAgbG9nOiBsb2dnZXIuY2hpbGQoJ2dhdGV3YXknKSxcbiAgfSlcblxuICBjdHguZWZmZWN0KFxuICAgICgpID0+ICgpID0+IHtcbiAgICAgIGFjdGl2ZSA9IGZhbHNlXG4gICAgICBsaXZlQWdlbnQ/LmNsb3NlKClcbiAgICAgIC8vIFx1NTM3OFx1OEY3RFx1NTM3MyBmbHVzaFx1RkYwQ1x1NEUwRFx1NjMwMiBwcm9jZXNzLm9uKCdleGl0JylcbiAgICAgIHZvaWQgcnVudGltZS5jbG9zZSgpXG4gICAgfSxcbiAgICAnbHVtYTogXHU2MTFGXHU3N0U1XHU1QzQyXHU1QjU4XHU1MEE4JyxcbiAgKVxuXG4gIGN0eC5lZmZlY3QoKCkgPT4ge1xuICAgIC8vIFx1NTJGRVx1NEU4Nlx1MzAwQ1x1ODFFQVx1NTJBOFx1NTQyRlx1NTJBOFx1MzAwRFx1NUMzMVx1NjI4QSBTbm93THVtYSBcdTYyQzlcdThENzdcdTY3NjVcdUZGMUJcdThENzdcdTY3NjVcdTRFNEJcdTU0MEVcdTUxOERcdTg4NjVcdTRFMDBcdTZCMjFcdTUzODZcdTUzRjJcdUZGMUFcbiAgICAvLyBEU0ggXHU1MTczXHU5NUVEXHU2NzFGXHU5NUY0XHU3Njg0XHU2RDg4XHU2MDZGXHU4RkQ4XHU1NzI4XHU3RjUxXHU1MTczXHU5MUNDXHVGRjBDXHU1OTJBXHU2NUU5XHU2MkM5XHU0RjFBXHU4RkRFXHU0RTBEXHU0RTBBXHUzMDAyXG4gICAgLy8gXHU1M0VBXHU1MTVDXHU1RTk1XHUzMDBDXHU2Q0ExXHU5MTREIFdTIFx1NTczMFx1NTc0MFx1MzAwRFx1NzY4NFx1NTczQVx1NjY2Rlx1RkYwOFx1OTBBM1x1NjVGNiBvblJlYWR5IFx1NkMzOFx1OEZEQ1x1NEUwRFx1NEYxQVx1Njc2NVx1RkYwOVx1RkYxQlx1OTE0RFx1NEU4NiBXUyBcdTVDMzFcdTdCNDlcbiAgICAvLyBcdTMwMENcdThGREVcdTYzQTVcdTVDMzFcdTdFRUFcdTRFMTRcdTc2N0JcdTVGNTVcdTUzRjdcdTY4MzhcdTVCRjlcdTkwMUFcdThGQzdcdTMwMERcdTc2ODQgb25SZWFkeVx1MjAxNFx1MjAxNFx1OEZERVx1NzY4NFx1NEUwRFx1NjYyRlx1NTJBOVx1NjI0Qlx1ODFFQVx1NURGMVx1NzY4NFx1NTNGN1x1NjVGNlx1N0VERFx1NEUwRFx1NjJDOVx1NTM4Nlx1NTNGMlx1RkYwOFx1ODg0Q1x1NEUzQVx1ODg2OCBTLTAxXHVGRjA5XG4gICAgdm9pZCBjb250cm9sLnN0YXJ0KCkudGhlbigoKSA9PiB7XG4gICAgICBpZiAoY29udHJvbC5lbmRwb2ludCgpLndzVXJsID09PSAnJykgcnVudGltZS5zdGFydCgpXG4gICAgfSlcbiAgICByZXR1cm4gKCkgPT4ge1xuICAgICAgY29udHJvbC5zdG9wKClcbiAgICB9XG4gIH0sICdsdW1hOiBTbm93THVtYSBcdTdCQTFcdTc0MDYnKVxuXG4gIGN0eC5lZmZlY3QoKCkgPT4ge1xuICAgIC8vIFx1NEU4Qlx1NEVGNlx1NUJBMlx1NjIzN1x1N0FFRlx1RkYxQVx1OEZERVx1NjNBNVx1NUZBQVx1NzNBRlx1ODFFQVx1NUUyNlx1OTFDRFx1OEJENVx1NEUwRVx1OTAwMFx1OTA3Rlx1RkYwQ1Nub3dMdW1hIFx1NkNBMVx1OEQ3N1x1Njc2NVx1NUMzMVx1NTE0OFx1N0E3QVx1OEY2Q1x1OTFDRFx1NjNBMlxuICAgIGxpdmUuc3RhcnQoKVxuICAgIHJldHVybiAoKSA9PiB7XG4gICAgICB2b2lkIGxpdmUuc3RvcCgpXG4gICAgfVxuICB9LCAnbHVtYTogT25lQm90IFx1NEU4Qlx1NEVGNlx1NjNBNVx1NTE2NScpXG59XG4iXSwKICAibWFwcGluZ3MiOiAiO0FBS0EsU0FBUyxZQUFZLFdBQVcsY0FBYyxZQUFZLHFCQUFxQjtBQUMvRSxTQUFTLGVBQWU7QUFDeEIsU0FBUyxTQUFTLFlBQVk7QUFRdkIsU0FBUyxVQUFrQjtBQUNoQyxTQUFPLFFBQVEsSUFBSSxZQUFZLEtBQUssUUFBUSxHQUFHLE1BQU07QUFDdkQ7QUFPTyxTQUFTLFdBQVcsT0FBeUI7QUFDbEQsUUFBTSxPQUFPLFFBQVEsSUFBSSxpQkFBaUIsS0FBSyxRQUFRLEdBQUcsZ0JBQWdCLE1BQU07QUFDaEYsU0FBTyxLQUFLLE1BQU0sR0FBRyxLQUFLO0FBQzVCO0FBTU8sU0FBUyxhQUFxQjtBQUNuQyxTQUFPLFFBQVEsYUFBYTtBQUM5QjtBQU9PLFNBQVMsVUFBVSxNQUFzQjtBQUM5QyxZQUFVLE1BQU0sRUFBRSxXQUFXLEtBQUssQ0FBQztBQUNuQyxTQUFPO0FBQ1Q7QUFRTyxTQUFTLFNBQVksTUFBYyxVQUFnQjtBQUN4RCxNQUFJO0FBQ0YsUUFBSSxPQUFPLGFBQWEsTUFBTSxNQUFNO0FBQ3BDLFFBQUksS0FBSyxXQUFXLENBQUMsTUFBTSxNQUFRLFFBQU8sS0FBSyxNQUFNLENBQUM7QUFDdEQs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TUFBSTtBQUFBLElBQ0YsTUFBTSxNQUFNO0FBQ1YsZUFBUztBQUNULGlCQUFXLE1BQU07QUFFakIsV0FBSyxRQUFRLE1BQU07QUFBQSxJQUNyQjtBQUFBLElBQ0E7QUFBQSxFQUNGO0FBRUEsTUFBSSxPQUFPLE1BQU07QUFLZixTQUFLLFFBQVEsTUFBTSxFQUFFLEtBQUssTUFBTTtBQUM5QixVQUFJLFFBQVEsU0FBUyxFQUFFLFVBQVUsR0FBSSxTQUFRLE1BQU07QUFBQSxJQUNyRCxDQUFDO0FBQ0QsV0FBTyxNQUFNO0FBQ1gsY0FBUSxLQUFLO0FBQUEsSUFDZjtBQUFBLEVBQ0YsR0FBRyw2QkFBbUI7QUFFdEIsTUFBSSxPQUFPLE1BQU07QUFFZixTQUFLLE1BQU07QUFDWCxXQUFPLE1BQU07QUFDWCxXQUFLLEtBQUssS0FBSztBQUFBLElBQ2pCO0FBQUEsRUFDRixHQUFHLHVDQUFtQjtBQUN4QjsiLAogICJuYW1lcyI6IFsiam9pbiIsICJuYW1lIiwgImpvaW4iLCAicGFkIiwgInNwYXduIiwgInJtU3luYyIsICJhY3Rpb24iLCAiZXhpc3RzU3luYyIsICJyZWFkRmlsZVN5bmMiLCAiam9pbiIsICJyZWFkRmlsZVN5bmMiLCAiam9pbiIsICJleGlzdHNTeW5jIiwgImhvc3RPZiIsICJleGlzdHNTeW5jIiwgInVubGlua1N5bmMiLCAiam9pbiIsICJqb2luIiwgImV4aXN0c1N5bmMiLCAidW5saW5rU3luYyIsICJvayIsICJzcGF3biIsICJybVN5bmMiLCAibmFtZSIsICJyZWFkRmlsZVN5bmMiLCAicmVhZEZpbGVTeW5jIiwgImtub3duIiwgImV4aXN0c1N5bmMiLCAiam9pbiIsICJqb2luIiwgImV4aXN0c1N5bmMiLCAiYXBwZW5kRmlsZVN5bmMiLCAibWtkaXJTeW5jIiwgInJlYWRGaWxlU3luYyIsICJqb2luIiwgImpvaW4iLCAibWtkaXJTeW5jIiwgImFwcGVuZEZpbGVTeW5jIiwgInJlYWRGaWxlU3luYyIsICJhY3Rpb24iLCAic2xlZXAiLCAiZXhpc3RzU3luYyIsICJqb2luIiwgIm51bWJlck9yTnVsbCIsICJqb2luIiwgImV4aXN0c1N5bmMiLCAibWtkaXJTeW5jIiwgInJlYWRGaWxlU3luYyIsICJyZWFkZGlyU3luYyIsICJyZW5hbWVTeW5jIiwgInN0YXRTeW5jIiwgInVubGlua1N5bmMiLCAid3JpdGVGaWxlU3luYyIsICJqb2luIiwgInBhZCIsICJuYW1lIiwgIm5hbWUiLCAicmVhZEZpbGVTeW5jIiwgInJlYWRGaWxlU3luYyIsICJqdWRnZUlkcyIsICJuYW1lIiwgInN1YnNjcmlwdGlvbiIsICJvbmVMaW5lIiwgInBhZCIsICJuYW1lIl0KfQo=
