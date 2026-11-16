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
async function sendPrivateMessage(endpoint, userId, message, options = {}) {
  if (!endpoint.httpUrl) {
    return { ok: false, message: "SnowLuma \u914D\u7F6E\u91CC\u6CA1\u8BFB\u5230 OneBot HTTP \u5730\u5740\uFF1A\u5728 SnowLuma \u63A7\u5236\u53F0\u91CC\u7ED9\u5B83\u5F00\u4E00\u4E2A HTTP \u670D\u52A1" };
  }
  const uin = Number(String(userId || "").trim());
  if (!Number.isInteger(uin) || uin <= 0) return { ok: false, message: "\u63A5\u6536\u6D88\u606F\u7684 QQ \u53F7\u4E0D\u5408\u6CD5" };
  let json;
  try {
    json = await callAction(
      endpoint,
      "send_private_msg",
      { user_id: uin, message, auto_escape: true },
      options.timeoutMs ?? 5e3
    );
  } catch (error) {
    options.log?.error(`send_private_msg \u8BF7\u6C42\u5931\u8D25\uFF1A${errorDetail(error)}`);
    return { ok: false, message: `\u6CA1\u8FDE\u4E0A QQ \u7F51\u5173\uFF1A${error.message}` };
  }
  const ok = json.status === "ok" || json.retcode === 0;
  return ok ? { ok: true, message: "\u81EA\u6D4B\u6D88\u606F\u5DF2\u53D1\u51FA" } : { ok: false, message: `\u53D1\u9001\u5931\u8D25\uFF1A${failText(json)}` };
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
    const result = await sendPrivateMessage(
      snowlumaEndpoint(),
      owner,
      "\u3010Luma \u81EA\u6D4B\u3011\u6536\u5230\u8FD9\u6761\u6D88\u606F\u8BF4\u660E\u673A\u5668\u4EBA\u53F7\u5DF2\u7ECF\u80FD\u6B63\u5E38\u53D1\u6D88\u606F\u4E86\u3002",
      { log }
    );
    if (result.ok) log.info("\u81EA\u6D4B\u6D88\u606F\u5DF2\u53D1\u5230\u7BA1\u7406\u5458 QQ");
    else log.warn(`\u81EA\u6D4B\u6D88\u606F\u6CA1\u53D1\u51FA\u53BB\uFF1A${result.message}`);
    return result;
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
    if (result.ok) runtime.start();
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
    if ((req.method ?? "GET").toUpperCase() !== "DELETE") return { ok: false, message: "\u8BF7\u7528 DELETE \u6E05\u9664\u4F1A\u8BDD\u6570\u636E" };
    return { ok: true, ...await runtime.removeChat(chatId, "api") };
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
  let everOpen = false;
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
    if (typeof data !== "string") return;
    let parsed;
    try {
      parsed = JSON.parse(data);
    } catch {
      log?.warn("OneBot \u63A8\u6765\u7684\u4E0D\u662F JSON\uFF0C\u5DF2\u4E22\u5F03");
      return;
    }
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return;
    const ev = parsed;
    if (typeof ev.echo === "string" && ev.echo !== "") return;
    if (typeof ev.post_type !== "string") return;
    const expected = (options.expectUin ?? "").trim();
    if (expected !== "") {
      const self = ev.self_id;
      if (self !== void 0 && self !== null && String(self) !== expected) {
        log?.error(`OneBot \u767B\u9519\u53F7\uFF1A\u4E8B\u4EF6 self_id=${String(self)}\uFF0C\u671F\u671B ${expected}\u3002\u65AD\u5F00\u8FDE\u63A5\u5E76\u4E22\u5F03\u8BE5\u4E8B\u4EF6`);
        consecutiveFails = 99;
        try {
          current?.close();
        } catch {
        }
        return;
      }
    }
    options.onEvent(ev);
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
        const at = now();
        if (!everOpen) {
          everOpen = true;
          log?.info(`OneBot \u4E8B\u4EF6\u8FDE\u63A5\u5DF2\u5EFA\u7ACB\uFF1A${hostOf(target.wsUrl)}`);
          options.onReady?.();
        } else {
          const from = disconnectedAt;
          if (from !== null) {
            log?.info(`OneBot \u4E8B\u4EF6\u8FDE\u63A5\u5DF2\u6062\u590D\uFF08\u65AD\u7EBF ${Math.round((at - from) / 1e3)} \u79D2\uFF09`);
            options.onReconnect?.({ from, to: at });
          }
          disconnectedAt = null;
        }
      });
      sock.addEventListener("message", (event) => {
        if (opened) handleMessage(event.data);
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

// src/onebot/history.ts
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

// src/core/store/access.ts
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
  const ownerId = options.ownerUin ? `private:${options.ownerUin}` : "";
  const table = /* @__PURE__ */ new Map();
  const fallback = { chats: {} };
  const raw = readJson(file, fallback);
  if (raw === fallback && existsSync4(file)) {
    log?.warn(`access.json \u8BFB\u53D6\u5931\u8D25\uFF0C\u5DF2\u6309\u300C\u5168\u90E8\u672A\u6388\u6743\u300D\u5904\u7406\uFF1A${file}`);
  }
  const chats = raw && typeof raw.chats === "object" && raw.chats !== null ? raw.chats : {};
  for (const [chatId, value] of Object.entries(chats)) table.set(chatId, normalizePerms(value));
  function isOwner(chatId) {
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
      return [...table.entries()].filter(([chatId]) => chatId !== ownerId).map(([chatId, perms]) => ({ chatId, ...perms })).sort((a, b) => a.chatId < b.chatId ? -1 : a.chatId > b.chatId ? 1 : 0);
    },
    ownerChatId() {
      return ownerId;
    }
  };
}

// src/store/audit.ts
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

// src/store/backfill.ts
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

// src/store/cursors.ts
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

// src/store/feed.ts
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

// src/store/ingress.ts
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

// src/store/runtime.ts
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
    ownerUin: settings.userQQ,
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
    void control.start().then(() => runtime.start());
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
//# sourceMappingURL=data:application/json;base64,ewogICJ2ZXJzaW9uIjogMywKICAic291cmNlcyI6IFsic3JjL2NvcmUvbG9nZ2VyLnRzIiwgInNyYy9jb3JlL3N0b3JlLnRzIiwgInNyYy9jb3JlL3JlZGFjdC50cyIsICJzcmMvaG9zdC9jb250cm9sLnRzIiwgInNyYy9jb3JlL2NvbmZpZy50cyIsICJzcmMvb25lYm90L2FjdGlvbi50cyIsICJzcmMvb25lYm90L3Nub3dsdW1hL2RldGVjdC50cyIsICJzcmMvb25lYm90L3Nub3dsdW1hL21hbmFnZXIudHMiLCAic3JjL29uZWJvdC9zbm93bHVtYS93ZWJ1aS50cyIsICJzcmMvaG9zdC9yb3V0ZXMudHMiLCAic3JjL29uZWJvdC9nYXRld2F5LnRzIiwgInNyYy9vbmVib3QvaGlzdG9yeS50cyIsICJzcmMvY29yZS9zdG9yZS9hY2Nlc3MudHMiLCAic3JjL3N0b3JlL2F1ZGl0LnRzIiwgInNyYy9zdG9yZS9iYWNrZmlsbC50cyIsICJzcmMvc3RvcmUvY3Vyc29ycy50cyIsICJzcmMvc3RvcmUvZmVlZC50cyIsICJzcmMvc3RvcmUvaW5ncmVzcy50cyIsICJzcmMvc3RvcmUvcnVudGltZS50cyIsICJzcmMvaG9zdC50cyJdLAogICJzb3VyY2VzQ29udGVudCI6IFsiLy8gTHVtYSBcdTAwQjcgXHU2NUU1XHU1RkQ3XHVGRjFBXHU2MzA5XHU1OTI5XHU1MTk5XHU2NTg3XHU0RUY2ICsgXHU1MTg1XHU1QjU4XHU3M0FGXHU1RjYyXHU3RjEzXHU1MUIyXHU3RUQ5XHU5NzYyXHU2NzdGXHU3NzBCXHUzMDAyXHU2MjQwXHU2NzA5XHU2NTg3XHU2NzJDXHU1MTQ4XHU4MTMxXHU2NTRGXHUzMDAyXHJcbi8vXHJcbi8vIFx1NEUzQVx1NEVDMFx1NEU0OFx1NEUwRFx1NzZGNFx1NjNBNSBjb25zb2xlLmxvZ1x1RkYxQVx1NUJCRlx1NEUzQlx1OEREMVx1NTcyOCBEU0ggXHU3Njg0IE5vZGUgXHU4RkRCXHU3QTBCXHU5MUNDXHVGRjBDXHU5NzYyXHU2NzdGXHU4OTgxXHU4MEZEXHU3NzBCXHU1MjMwXHUzMDBDXHU1MjFBXHU2MjREXHU1M0QxXHU3NTFGXHU0RTg2XHU0RUMwXHU0RTQ4XHUzMDBEXHVGRjBDXHJcbi8vIFx1NjI0MFx1NEVFNVx1NUZDNVx1OTg3Qlx1NzU1OVx1NEUwMFx1NEVGRFx1NTcyOFx1NTE4NVx1NUI1OFx1OTFDQ1x1RkYwQ1x1NzUzMSAvbHVtYS9hcGkvbG9ncyBcdThCRkJcdTUxRkFcdTY3NjVcdTMwMDJcclxuXHJcbmltcG9ydCB7IGFwcGVuZEZpbGVTeW5jLCByZWFkZGlyU3luYywgcm1TeW5jLCBzdGF0U3luYywgdW5saW5rU3luYyB9IGZyb20gJ25vZGU6ZnMnXHJcbmltcG9ydCB7IGpvaW4gfSBmcm9tICdub2RlOnBhdGgnXHJcblxyXG5pbXBvcnQgeyBkYXRhRGlyLCBlbnN1cmVEaXIgfSBmcm9tICcuL3N0b3JlLmpzJ1xyXG5pbXBvcnQgeyByZWRhY3QgfSBmcm9tICcuL3JlZGFjdC5qcydcclxuXHJcbi8qKiBcdTY1RTVcdTVGRDdcdTdFQTdcdTUyMkJcdUZGMDhcdTY1NzBcdTUwM0NcdThEOEFcdTU5MjdcdThEOEFcdTRFMjVcdTkxQ0RcdUZGMENcdTk3NjJcdTY3N0ZcdTYzMDlcdTdFQTdcdTUyMkJcdThGQzdcdTZFRTRcdTY1RjZcdTc1MjhcdUZGMDlcdTMwMDIgKi9cclxuZXhwb3J0IHR5cGUgTG9nTGV2ZWwgPSAnZGVidWcnIHwgJ2luZm8nIHwgJ3dhcm4nIHwgJ2Vycm9yJ1xyXG5cclxuLyoqIFx1NEUwMFx1Njc2MVx1NjVFNVx1NUZEN1x1RkYxQVx1OTc2Mlx1Njc3Rlx1NTM5Rlx1NjgzN1x1NUM1NVx1NzkzQVx1RkYwQ1x1NEUwRFx1NTE4RFx1ODlFM1x1Njc5MFx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIExvZ0VudHJ5IHtcclxuICAvKiogXHU2QkVCXHU3OUQyXHU2NUY2XHU5NUY0XHU2MjMzXHUzMDAyICovXHJcbiAgdDogbnVtYmVyXHJcbiAgLyoqIFx1NURGMlx1NjgzQ1x1NUYwRlx1NTMxNlx1NzY4NCBISDptbTpzc1x1MzAwMiAqL1xyXG4gIHRpbWU6IHN0cmluZ1xyXG4gIGxldmVsOiBMb2dMZXZlbFxyXG4gIC8qKiBcdTY3NjVcdTZFOTBcdTY4MDdcdTdCN0VcdUZGMUFjb3JlIC8gb25lYm90IC8gc25vd2x1bWFcdTMwMDIgKi9cclxuICBhcmVhOiBzdHJpbmdcclxuICAvKiogXHU1REYyXHU4MTMxXHU2NTRGXHU3Njg0XHU2QjYzXHU2NTg3XHUzMDAyICovXHJcbiAgdGV4dDogc3RyaW5nXHJcbn1cclxuXHJcbi8qKiBcdTk3NjJcdTU0MTFcdTY3RDBcdTRFMkFcdTUzM0FcdTU3REZcdTc2ODRcdTY1RTVcdTVGRDdcdTUxRkFcdTUzRTNcdUZGMDhsb2dnZXIuY2hpbGQoLi4uKSBcdTc2ODRcdThGRDRcdTU2REVcdTUwM0NcdUZGMDlcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBMb2dTaW5rIHtcclxuICBkZWJ1ZyguLi5hcmdzOiB1bmtub3duW10pOiB2b2lkXHJcbiAgaW5mbyguLi5hcmdzOiB1bmtub3duW10pOiB2b2lkXHJcbiAgd2FybiguLi5hcmdzOiB1bmtub3duW10pOiB2b2lkXHJcbiAgZXJyb3IoLi4uYXJnczogdW5rbm93bltdKTogdm9pZFxyXG59XHJcblxyXG4vKiogXHU2NUU1XHU1RkQ3XHU1NjY4XHVGRjFBXHU4RDFGXHU4RDIzXHU1MTk5XHU2NTg3XHU0RUY2XHUzMDAxXHU3NTU5XHU3RjEzXHU1MUIyXHUzMDAxXHU4RjZDXHU1M0QxXHU3RUQ5IERTSCBcdTgxRUFcdTVERjFcdTc2ODQgbG9nZ2VyXHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgTG9nZ2VyIHtcclxuICAvKiogXHU1M0Q2XHU0RTAwXHU0RTJBXHU1RTI2XHU1MzNBXHU1N0RGXHU2ODA3XHU3QjdFXHU3Njg0XHU2NUU1XHU1RkQ3XHU1MUZBXHU1M0UzXHUzMDAyICovXHJcbiAgY2hpbGQoYXJlYTogc3RyaW5nKTogTG9nU2lua1xyXG4gIC8qKiBcdTUzRDZcdTY3MDBcdThGRDFcdTc2ODRcdTgyRTVcdTVFNzJcdTY3NjFcdUZGMDhcdTY1QjBcdTc2ODRcdTU3MjhcdTU0MEVcdUZGMDlcdTMwMDIgKi9cclxuICByZWNlbnQobGltaXQ/OiBudW1iZXIpOiBMb2dFbnRyeVtdXHJcbiAgLyoqIFx1NkUwNVx1N0E3QVx1NTE4NVx1NUI1OFx1N0YxM1x1NTFCMlx1NTQ4Q1x1NjVFNVx1NUZEN1x1NjU4N1x1NEVGNlx1RkYwOFx1OEMwM1x1OEJENVx1NzUyOFx1MzAwQ1x1NkUwNVx1N0E3QVx1NjNEMlx1NEVGNlx1NjU3MFx1NjM2RVx1MzAwRFx1RkYwOVx1MzAwMiAqL1xyXG4gIGNsZWFyKCk6IHZvaWRcclxufVxyXG5cclxuLyoqIERTSCBcdTVCQkZcdTRFM0IgbG9nZ2VyIFx1NzY4NFx1NjcwMFx1NUMwRlx1NUY2Mlx1NjAwMVx1RkYwOFx1NkNBMVx1NjcwOVx1NEU1Rlx1NEUwRFx1NUY3MVx1NTRDRFx1NjNEMlx1NEVGNlx1NjVFNVx1NUZEN1x1RkYwOVx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIERzaExvZ2dlckhvc3Qge1xyXG4gIGxvZ2dlcj86IHtcclxuICAgIGluZm8/KG1lc3NhZ2U6IHN0cmluZyk6IHZvaWRcclxuICAgIHdhcm4/KG1lc3NhZ2U6IHN0cmluZyk6IHZvaWRcclxuICAgIGVycm9yPyhtZXNzYWdlOiBzdHJpbmcpOiB2b2lkXHJcbiAgfVxyXG59XHJcblxyXG4vKiogXHU1MTg1XHU1QjU4XHU5MUNDXHU0RkREXHU3NTU5XHU1OTFBXHU1QzExXHU2NzYxXHU3RUQ5XHU5NzYyXHU2NzdGXHUzMDAyICovXHJcbmNvbnN0IFJJTkdfU0laRSA9IDUwMFxyXG5jb25zdCBMRVZFTFM6IHJlYWRvbmx5IExvZ0xldmVsW10gPSBbJ2RlYnVnJywgJ2luZm8nLCAnd2FybicsICdlcnJvciddXHJcblxyXG4vKipcclxuICogXHU2MjhBXHU0RUZCXHU2MTBGXHU1M0MyXHU2NTcwXHU2MkZDXHU2MjEwXHU0RTAwXHU4ODRDXHU2NTg3XHU2NzJDXHVGRjFBRXJyb3IgXHU1M0Q2IG1lc3NhZ2VcdUZGMENcdTVCRjlcdThDNjFcdThENzAgSlNPTlx1MzAwMlxyXG4gKiBAcGFyYW0gdmFsdWUgXHU1MzU1XHU0RTJBXHU1M0MyXHU2NTcwXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NTNFRlx1NzZGNFx1NjNBNVx1NTE5OVx1OEZEQlx1NjVFNVx1NUZEN1x1NzY4NFx1NUI1N1x1N0IyNlx1NEUzMlx1MzAwMlxyXG4gKi9cclxuZnVuY3Rpb24gZm9ybWF0KHZhbHVlOiB1bmtub3duKTogc3RyaW5nIHtcclxuICBpZiAodmFsdWUgaW5zdGFuY2VvZiBFcnJvcikgcmV0dXJuIHZhbHVlLm1lc3NhZ2VcclxuICBpZiAodHlwZW9mIHZhbHVlID09PSAnc3RyaW5nJykgcmV0dXJuIHZhbHVlXHJcbiAgdHJ5IHtcclxuICAgIHJldHVybiBKU09OLnN0cmluZ2lmeSh2YWx1ZSlcclxuICB9IGNhdGNoIHtcclxuICAgIHJldHVybiBTdHJpbmcodmFsdWUpXHJcbiAgfVxyXG59XHJcblxyXG4vKipcclxuICogXHU1MjFCXHU1RUZBXHU2NUU1XHU1RkQ3XHU1NjY4XHUzMDAyXHJcbiAqIEBwYXJhbSBvcHRpb25zLmRzaCBEU0ggXHU1QkJGXHU0RTNCXHU0RTBBXHU0RTBCXHU2NTg3XHVGRjA4XHU2NzA5IGxvZ2dlciBcdTVDMzFcdTU0MENcdTZCNjVcdThGNkNcdTRFMDBcdTRFRkRcdThGQzdcdTUzQkJcdUZGMENcdTY1QjlcdTRGQkZcdTU3MjggRFNIIFx1N0VDOFx1N0FFRlx1OTFDQ1x1NzcwQlx1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gb3B0aW9ucy5yZXRhaW5EYXlzIFx1NjVFNVx1NUZEN1x1NjU4N1x1NEVGNlx1NEZERFx1NzU1OVx1NTkyOVx1NjU3MFx1RkYwQ1x1OEQ4NVx1NjcxRlx1NTcyOFx1NEUwQlx1NkIyMVx1NTE5OVx1NjVFNVx1NUZEN1x1NjVGNlx1NkUwNVx1NzQwNlx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTY1RTVcdTVGRDdcdTU2NjhcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBjcmVhdGVMb2dnZXIob3B0aW9uczogeyBkc2g/OiBEc2hMb2dnZXJIb3N0OyByZXRhaW5EYXlzPzogbnVtYmVyIH0gPSB7fSk6IExvZ2dlciB7XHJcbiAgY29uc3QgcmV0YWluRGF5cyA9IG9wdGlvbnMucmV0YWluRGF5cyA/PyAxNFxyXG4gIGNvbnN0IHJpbmc6IExvZ0VudHJ5W10gPSBbXVxyXG4gIGxldCBsYXN0Q2xlYW51cCA9IDBcclxuXHJcbiAgLyoqXHJcbiAgICogXHU1MjIwXHU2Mzg5XHU4RDg1XHU4RkM3XHU0RkREXHU3NTU5XHU1OTI5XHU2NTcwXHU3Njg0XHU2NUU1XHU1RkQ3XHU2NTg3XHU0RUY2XHVGRjA4XHU2NzAwXHU1OTFBIDYgXHU1QzBGXHU2NUY2XHU1MDVBXHU0RTAwXHU2QjIxXHVGRjA5XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gY2xlYW51cCgpOiB2b2lkIHtcclxuICAgIGNvbnN0IG5vdyA9IERhdGUubm93KClcclxuICAgIGlmIChub3cgLSBsYXN0Q2xlYW51cCA8IDYgKiAzNjAwXzAwMCkgcmV0dXJuXHJcbiAgICBsYXN0Q2xlYW51cCA9IG5vd1xyXG4gICAgY29uc3QgZGlyID0gZW5zdXJlRGlyKGRhdGFEaXIoJ2xvZ3MnKSlcclxuICAgIHRyeSB7XHJcbiAgICAgIGZvciAoY29uc3QgbmFtZSBvZiByZWFkZGlyU3luYyhkaXIpKSB7XHJcbiAgICAgICAgY29uc3QgcGF0aCA9IGpvaW4oZGlyLCBuYW1lKVxyXG4gICAgICAgIGlmIChub3cgLSBzdGF0U3luYyhwYXRoKS5tdGltZU1zID4gcmV0YWluRGF5cyAqIDg2NDAwXzAwMCkgdW5saW5rU3luYyhwYXRoKVxyXG4gICAgICB9XHJcbiAgICB9IGNhdGNoIHtcclxuICAgICAgLy8gXHU2RTA1XHU3NDA2XHU1OTMxXHU4RDI1XHU0RTBEXHU1RjcxXHU1NENEXHU1MTk5XHU2NUU1XHU1RkQ3XHJcbiAgICB9XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTUxOTlcdTRFMDBcdTY3NjFcdTY1RTVcdTVGRDdcdUZGMUFcdTgxMzFcdTY1NEYgXHUyMTkyIFx1OEZEQlx1NzNBRlx1NUY2Mlx1N0YxM1x1NTFCMiBcdTIxOTIgXHU4RkZEXHU1MkEwXHU2NTg3XHU0RUY2IFx1MjE5MiBcdThGNkNcdTdFRDkgRFNIXHUzMDAyXHJcbiAgICogQHBhcmFtIGxldmVsIFx1N0VBN1x1NTIyQlx1MzAwMlxyXG4gICAqIEBwYXJhbSBhcmVhIFx1NTMzQVx1NTdERlx1NjgwN1x1N0I3RVx1MzAwMlxyXG4gICAqIEBwYXJhbSBtZXNzYWdlIFx1NjcyQVx1ODEzMVx1NjU0Rlx1NzY4NFx1NkI2M1x1NjU4N1x1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NTE5OVx1NTE2NVx1NzY4NFx1OTBBM1x1Njc2MVx1OEJCMFx1NUY1NVx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIHdyaXRlKGxldmVsOiBMb2dMZXZlbCwgYXJlYTogc3RyaW5nLCBtZXNzYWdlOiBzdHJpbmcpOiBMb2dFbnRyeSB7XHJcbiAgICBjb25zdCB0ZXh0ID0gcmVkYWN0KG1lc3NhZ2UpXHJcbiAgICBjb25zdCBub3cgPSBuZXcgRGF0ZSgpXHJcbiAgICBjb25zdCBwYWQgPSAobjogbnVtYmVyKTogc3RyaW5nID0+IFN0cmluZyhuKS5wYWRTdGFydCgyLCAnMCcpXHJcbiAgICBjb25zdCBkYXkgPSBgJHtub3cuZ2V0RnVsbFllYXIoKX0tJHtwYWQobm93LmdldE1vbnRoKCkgKyAxKX0tJHtwYWQobm93LmdldERhdGUoKSl9YFxyXG4gICAgY29uc3QgdGltZSA9IGAke3BhZChub3cuZ2V0SG91cnMoKSl9OiR7cGFkKG5vdy5nZXRNaW51dGVzKCkpfToke3BhZChub3cuZ2V0U2Vjb25kcygpKX1gXHJcbiAgICBjb25zdCBlbnRyeTogTG9nRW50cnkgPSB7IHQ6IG5vdy5nZXRUaW1lKCksIHRpbWUsIGxldmVsLCBhcmVhLCB0ZXh0IH1cclxuICAgIHJpbmcucHVzaChlbnRyeSlcclxuICAgIGlmIChyaW5nLmxlbmd0aCA+IFJJTkdfU0laRSkgcmluZy5zaGlmdCgpXHJcbiAgICB0cnkge1xyXG4gICAgICBhcHBlbmRGaWxlU3luYyhqb2luKGVuc3VyZURpcihkYXRhRGlyKCdsb2dzJykpLCBgbHVtYS0ke2RheX0ubG9nYCksIGAke2RheX0gJHt0aW1lfSBbJHtsZXZlbH1dIFske2FyZWF9XSAke3RleHR9XFxuYCwgJ3V0ZjgnKVxyXG4gICAgfSBjYXRjaCB7XHJcbiAgICAgIC8vIFx1NzhDMVx1NzZEOFx1NkVFMSAvIFx1Njc0M1x1OTY1MFx1NEUwRFx1OERCM1x1NjVGNlx1NTNFQVx1NzU1OVx1NTE4NVx1NUI1OFx1OTFDQ1x1NzY4NFxyXG4gICAgfVxyXG4gICAgdHJ5IHtcclxuICAgICAgY29uc3QgaG9zdCA9IG9wdGlvbnMuZHNoPy5sb2dnZXJcclxuICAgICAgY29uc3QgbGluZSA9IGBsdW1hWyR7YXJlYX1dOiAke3RleHR9YFxyXG4gICAgICBpZiAobGV2ZWwgPT09ICdlcnJvcicpIGhvc3Q/LmVycm9yPy4obGluZSlcclxuICAgICAgZWxzZSBpZiAobGV2ZWwgPT09ICd3YXJuJykgaG9zdD8ud2Fybj8uKGxpbmUpXHJcbiAgICAgIGVsc2UgaWYgKGxldmVsID09PSAnaW5mbycpIGhvc3Q/LmluZm8/LihsaW5lKVxyXG4gICAgfSBjYXRjaCB7XHJcbiAgICAgIC8vIERTSCBsb2dnZXIgXHU1RjYyXHU3MkI2XHU1M0Q4XHU0RTg2XHU0RTVGXHU0RTBEXHU1RjcxXHU1NENEXHU2NzJDXHU2M0QyXHU0RUY2XHU2NUU1XHU1RkQ3XHJcbiAgICB9XHJcbiAgICBjbGVhbnVwKClcclxuICAgIHJldHVybiBlbnRyeVxyXG4gIH1cclxuXHJcbiAgcmV0dXJuIHtcclxuICAgIGNoaWxkKGFyZWE6IHN0cmluZyk6IExvZ1Npbmsge1xyXG4gICAgICBjb25zdCBzaW5rID0ge30gYXMgTG9nU2lua1xyXG4gICAgICBmb3IgKGNvbnN0IGxldmVsIG9mIExFVkVMUykge1xyXG4gICAgICAgIHNpbmtbbGV2ZWxdID0gKC4uLmFyZ3M6IHVua25vd25bXSk6IHZvaWQgPT4ge1xyXG4gICAgICAgICAgd3JpdGUobGV2ZWwsIGFyZWEsIGFyZ3MubWFwKGZvcm1hdCkuam9pbignICcpKVxyXG4gICAgICAgIH1cclxuICAgICAgfVxyXG4gICAgICByZXR1cm4gc2lua1xyXG4gICAgfSxcclxuICAgIHJlY2VudChsaW1pdCA9IDIwMCk6IExvZ0VudHJ5W10ge1xyXG4gICAgICByZXR1cm4gcmluZy5zbGljZSgtbGltaXQpXHJcbiAgICB9LFxyXG4gICAgY2xlYXIoKTogdm9pZCB7XHJcbiAgICAgIHJpbmcubGVuZ3RoID0gMFxyXG4gICAgICB0cnkge1xyXG4gICAgICAgIHJtU3luYyhkYXRhRGlyKCdsb2dzJyksIHsgcmVjdXJzaXZlOiB0cnVlLCBmb3JjZTogdHJ1ZSB9KVxyXG4gICAgICB9IGNhdGNoIHtcclxuICAgICAgICAvLyBcdTUyMjBcdTRFMERcdTYzODlcdTVDMzFcdTc1NTlcdTc3NDBcdUZGMENcdTRFMERcdTVGNzFcdTU0Q0RcdTkxNERcdTdGNkVcdTkxQ0RcdTdGNkVcclxuICAgICAgfVxyXG4gICAgfSxcclxuICB9XHJcbn1cclxuIiwgIi8vIEx1bWEgXHUwMEI3IFx1NjU3MFx1NjM2RVx1NzZFRVx1NUY1NVx1NEUwRSBKU09OIFx1OEJGQlx1NTE5OVx1RkYwOFx1NjcyQ1x1NUM0Mlx1NEUwRFx1NEY5RFx1OEQ1Nlx1NEVGQlx1NEY1NSBEU0ggLyBPbmVCb3QgXHU0RUUzXHU3ODAxXHVGRjA5XHJcbi8vXHJcbi8vIFx1NjI0MFx1NjcwOVx1ODQzRFx1NzZEOFx1NzY4NFx1NEUxQ1x1ODk3Rlx1OTBGRFx1NjUzRSAlVVNFUlBST0ZJTEUlXFwuZHNoXFxwbHVnaW5zLWRhdGFcXGx1bWFcXCBcdTRFMEJcdUZGMENcdTkxQ0RcdTg4QzVcdTUzNDdcdTdFQTdcdTRFMERcdTRFMjJcdTMwMDJcclxuLy8gXHU1MTk5XHU2NTg3XHU0RUY2XHU0RTAwXHU1RjhCXHUzMDBDXHU1MTQ4XHU1MTk5XHU0RTM0XHU2NUY2XHU2NTg3XHU0RUY2XHU1MThEXHU2NTM5XHU1NDBEXHUzMDBEXHVGRjBDXHU5MDdGXHU1MTREXHU4RkRCXHU3QTBCXHU4OEFCXHU1RjNBXHU2NzQwXHU2NUY2XHU3NTU5XHU0RTBCXHU1MzRBXHU2MjJBIEpTT05cdTMwMDJcclxuXHJcbmltcG9ydCB7IGV4aXN0c1N5bmMsIG1rZGlyU3luYywgcmVhZEZpbGVTeW5jLCByZW5hbWVTeW5jLCB3cml0ZUZpbGVTeW5jIH0gZnJvbSAnbm9kZTpmcydcclxuaW1wb3J0IHsgaG9tZWRpciB9IGZyb20gJ25vZGU6b3MnXHJcbmltcG9ydCB7IGRpcm5hbWUsIGpvaW4gfSBmcm9tICdub2RlOnBhdGgnXHJcblxyXG5leHBvcnQgeyBleGlzdHNTeW5jIH1cclxuXHJcbi8qKlxyXG4gKiBEU0ggXHU0RTNCXHU3NkVFXHU1RjU1XHVGRjFBXHU0RjE4XHU1MTQ4XHU4QkZCXHU3M0FGXHU1ODgzXHU1M0Q4XHU5MUNGIERTSF9IT01FXHVGRjBDXHU1NDI2XHU1MjE5XHU3NTI4IH4vLmRzaFx1MzAwMlxyXG4gKiBAcmV0dXJucyBEU0ggXHU2NTcwXHU2MzZFXHU2ODM5XHU3NkVFXHU1RjU1XHU3Njg0XHU3RUREXHU1QkY5XHU4REVGXHU1Rjg0XHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gZHNoSG9tZSgpOiBzdHJpbmcge1xyXG4gIHJldHVybiBwcm9jZXNzLmVudi5EU0hfSE9NRSB8fCBqb2luKGhvbWVkaXIoKSwgJy5kc2gnKVxyXG59XHJcblxyXG4vKipcclxuICogXHU2M0QyXHU0RUY2XHU2NTcwXHU2MzZFXHU3NkVFXHU1RjU1XHVGRjFBXHU5RUQ4XHU4QkE0IH4vLmRzaC9wbHVnaW5zLWRhdGEvbHVtYS9cdUZGMENcdTUzRUZcdTc1MjggTFVNQV9EQVRBX0RJUiBcdTg5ODZcdTc2RDZcdUZGMDhcdTZENEJcdThCRDVcdTc1MjhcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIHBhcnRzIFx1NEY5RFx1NkIyMVx1NjJGQ1x1NTcyOFx1NjU3MFx1NjM2RVx1NzZFRVx1NUY1NVx1NTQwRVx1OTc2Mlx1NzY4NFx1NUI1MFx1OERFRlx1NUY4NFx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTYyRkNcdTU5N0RcdTc2ODRcdTdFRERcdTVCRjlcdThERUZcdTVGODRcdUZGMDhcdTRFMERcdTRGRERcdThCQzFcdTVCNThcdTU3MjhcdUZGMDlcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBkYXRhRGlyKC4uLnBhcnRzOiBzdHJpbmdbXSk6IHN0cmluZyB7XHJcbiAgY29uc3QgYmFzZSA9IHByb2Nlc3MuZW52LkxVTUFfREFUQV9ESVIgfHwgam9pbihkc2hIb21lKCksICdwbHVnaW5zLWRhdGEnLCAnbHVtYScpXHJcbiAgcmV0dXJuIGpvaW4oYmFzZSwgLi4ucGFydHMpXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTkxNERcdTdGNkVcdTY1ODdcdTRFRjZcdThERUZcdTVGODRcdUZGMUF+Ly5kc2gvcGx1Z2lucy1kYXRhL2x1bWEvY29uZmlnLmpzb25cdTMwMDJcclxuICogQHJldHVybnMgXHU3RUREXHU1QkY5XHU4REVGXHU1Rjg0XHVGRjA4XHU0RTBEXHU0RkREXHU4QkMxXHU1QjU4XHU1NzI4XHVGRjA5XHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gY29uZmlnRmlsZSgpOiBzdHJpbmcge1xyXG4gIHJldHVybiBkYXRhRGlyKCdjb25maWcuanNvbicpXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTc4NkVcdTRGRERcdTc2RUVcdTVGNTVcdTVCNThcdTU3MjhcdUZGMDhcdTkwMTJcdTVGNTJcdTUyMUJcdTVFRkFcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIHBhdGggXHU3NkVFXHU2ODA3XHU3NkVFXHU1RjU1XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NTQwQ1x1NEUwMFx1NEUyQVx1OERFRlx1NUY4NFx1RkYwQ1x1NjVCOVx1NEZCRlx1OTRGRVx1NUYwRlx1NEY3Rlx1NzUyOFx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIGVuc3VyZURpcihwYXRoOiBzdHJpbmcpOiBzdHJpbmcge1xyXG4gIG1rZGlyU3luYyhwYXRoLCB7IHJlY3Vyc2l2ZTogdHJ1ZSB9KVxyXG4gIHJldHVybiBwYXRoXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdThCRkIgSlNPTiBcdTY1ODdcdTRFRjZcdUZGMUJcdTY1ODdcdTRFRjZcdTRFMERcdTVCNThcdTU3MjhcdTMwMDFcdTUxODVcdTVCQjlcdTU3NEZcdTYzODlcdTMwMDFcdTVCNTdcdTZCQjVcdTdDN0JcdTU3OEJcdTRFMERcdTVCRjlcdTkwRkRcdTkwMDBcdTU2REUgZmFsbGJhY2tcdUZGMENcdTRFMERcdTYyOUJcdTVGMDJcdTVFMzhcdTMwMDJcclxuICogQHBhcmFtIGZpbGUgXHU2NTg3XHU0RUY2XHU3RUREXHU1QkY5XHU4REVGXHU1Rjg0XHUzMDAyXHJcbiAqIEBwYXJhbSBmYWxsYmFjayBcdTlFRDhcdThCQTRcdTUwM0NcdUZGMDhcdTRGMjBcdTUxRkRcdTY1NzBcdTUyMTlcdTZCQ0ZcdTZCMjFcdTczQjBcdTdCOTdcdUZGMDlcdTMwMDJcclxuICogQHJldHVybnMgXHU4OUUzXHU2NzkwXHU1MUZBXHU3Njg0XHU1MDNDXHU2MjE2IGZhbGxiYWNrXHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gcmVhZEpzb248VD4oZmlsZTogc3RyaW5nLCBmYWxsYmFjazogVCk6IFQge1xyXG4gIHRyeSB7XHJcbiAgICBsZXQgdGV4dCA9IHJlYWRGaWxlU3luYyhmaWxlLCAndXRmOCcpXHJcbiAgICBpZiAodGV4dC5jaGFyQ29kZUF0KDApID09PSAweGZlZmYpIHRleHQgPSB0ZXh0LnNsaWNlKDEpXHJcbiAgICByZXR1cm4gSlNPTi5wYXJzZSh0ZXh0KSBhcyBUXHJcbiAgfSBjYXRjaCB7XHJcbiAgICByZXR1cm4gZmFsbGJhY2tcclxuICB9XHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTUxOTkgSlNPTiBcdTY1ODdcdTRFRjZcdUZGMDhVVEYtOFx1MzAwMTIgXHU3QTdBXHU2ODNDXHU3RjI5XHU4RkRCXHUzMDAxXHU1MTQ4XHU1MTk5XHU0RTM0XHU2NUY2XHU2NTg3XHU0RUY2XHU1MThEXHU2NTM5XHU1NDBEXHVGRjA5XHUzMDAyXHJcbiAqIEBwYXJhbSBmaWxlIFx1NjU4N1x1NEVGNlx1N0VERFx1NUJGOVx1OERFRlx1NUY4NFx1RkYwQ1x1NzIzNlx1NzZFRVx1NUY1NVx1NEYxQVx1ODFFQVx1NTJBOFx1NTIxQlx1NUVGQVx1MzAwMlxyXG4gKiBAcGFyYW0gdmFsdWUgXHU0RUZCXHU2MTBGXHU1M0VGXHU1RThGXHU1MjE3XHU1MzE2XHU1MDNDXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIHdyaXRlSnNvbihmaWxlOiBzdHJpbmcsIHZhbHVlOiB1bmtub3duKTogdm9pZCB7XHJcbiAgZW5zdXJlRGlyKGRpcm5hbWUoZmlsZSkpXHJcbiAgY29uc3QgdG1wID0gYCR7ZmlsZX0udG1wLSR7cHJvY2Vzcy5waWR9YFxyXG4gIHdyaXRlRmlsZVN5bmModG1wLCBKU09OLnN0cmluZ2lmeSh2YWx1ZSwgbnVsbCwgMiksICd1dGY4JylcclxuICByZW5hbWVTeW5jKHRtcCwgZmlsZSlcclxufVxyXG4iLCAiLy8gTHVtYSBcdTAwQjcgXHU4MTMxXHU2NTRGXHVGRjFBdG9rZW5cdTMwMDFcdTVCQzZcdTc4MDFcdTMwMDFDb29raWUgXHU0RTBEXHU4QkI4XHU1MzlGXHU2ODM3XHU1MUZBXHU3M0IwXHU1NzI4XHU2NUU1XHU1RkQ3XHU1NDhDXHU5NzYyXHU2NzdGXHU2M0E1XHU1M0UzXHU5MUNDXHUzMDAyXHJcblxyXG4vKiogXHU1NkZBXHU1QjlBXHU4OUM0XHU1MjE5XHVGRjFBXHU1RTM4XHU4OUMxXHU3Njg0XHUzMDBDXHU3NzBCXHU4RDc3XHU2NzY1XHU1QzMxXHU2NjJGXHU1QkM2XHU5NEE1XHUzMDBEXHU3Njg0XHU1MTk5XHU2Q0Q1XHVGRjBDXHU0RTAwXHU1RjhCXHU2MkI5XHU2MjEwICoqKlx1MzAwMiAqL1xyXG5jb25zdCBQQVRURVJOUzogUmVhZG9ubHlBcnJheTxyZWFkb25seSBbUmVnRXhwLCBzdHJpbmddPiA9IFtcclxuICAvLyBBdXRob3JpemF0aW9uOiBCZWFyZXIgeHh4XHVGRjA4XHU4OTgxXHU1MTQ4XHU0RThFXHU0RTBCXHU5NzYyXHU3Njg0IGtleT12YWx1ZVx1RkYwQ1x1NTQyNlx1NTIxOVx1NTNFQVx1NTI2OSBcIkJlYXJlclwiIFx1ODhBQlx1NjJCOVx1NjM4OVx1RkYwOVxyXG4gIFsvKEF1dGhvcml6YXRpb25bXCInXT9cXHMqWzo9XVxccypbXCInXT8pKD86QmVhcmVyXFxzKyk/W0EtWmEtejAtOS5ffisvPS1dezgsfS9naSwgJyQxKioqJ10sXHJcbiAgLy8ga2V5PXZhbHVlIC8ga2V5OiB2YWx1ZVxyXG4gIFsvKCg/OmFjY2Vzc1tfLV0/dG9rZW58dG9rZW58cGFzc3dvcmR8cGFzc3dkfHB3ZHxzZWNyZXR8YXBpW18tXT9rZXl8Y29va2llfGF1dGhvcml6YXRpb24pW1wiJ10/XFxzKls6PV1cXHMqW1wiJ10/KShbXlxcc1wiJyw7Jl17NCx9KS9naSwgJyQxKioqJ10sXHJcbiAgLy8gQmVhcmVyIHh4eFxyXG4gIFsvKEJlYXJlclxccyspW0EtWmEtejAtOS5ffisvPS1dezgsfS9nLCAnJDEqKionXSxcclxuICAvLyBzay0gXHU1RjAwXHU1OTM0XHU3Njg0XHU1QkM2XHU5NEE1XHJcbiAgWy9cXGJzay1bQS1aYS16MC05Xy1dezE2LH1cXGIvZywgJ3NrLSoqKiddLFxyXG4gIC8vIFVSTCBcdTY3RTVcdThCRTJcdTUzQzJcdTY1NzBcdTkxQ0NcdTc2ODQgdG9rZW5cclxuICBbLyhbPyZdKD86dG9rZW58YWNjZXNzX3Rva2VufGtleSk9KVteJlxcc10rL2dpLCAnJDEqKionXSxcclxuXVxyXG5cclxuLyoqIFx1OEZEMFx1ODg0Q1x1NjVGNlx1NzY3Qlx1OEJCMFx1NzY4NFx1NjU0Rlx1NjExRlx1NTAzQ1x1RkYwOFx1NkJENFx1NTk4Mlx1NUY1M1x1NTI0RCBPbmVCb3QgdG9rZW5cdUZGMDlcdUZGMUFcdTUxRkFcdTczQjBcdTVDMzFcdTY1NzRcdTZCQjVcdTY2RkZcdTYzNjJcdTMwMDIgKi9cclxuY29uc3Qga25vd24gPSBuZXcgU2V0PHN0cmluZz4oKVxyXG5cclxuLyoqXHJcbiAqIFx1NzY3Qlx1OEJCMFx1NEUwMFx1NEUyQVx1NjU0Rlx1NjExRlx1NTAzQ1x1RkYwQ1x1NEU0Qlx1NTQwRVx1NjI0MFx1NjcwOVx1NjVFNVx1NUZENyAvIFx1NjNBNVx1NTNFM1x1NjU4N1x1NjcyQ1x1OTFDQ1x1NTFGQVx1NzNCMFx1NUI4M1x1OTBGRFx1NEYxQVx1ODhBQlx1NjJCOVx1NjM4OVx1MzAwMlxyXG4gKiBAcGFyYW0gdmFsdWUgXHU2NTRGXHU2MTFGXHU1MDNDXHVGRjFCXHU3N0VEXHU0RThFIDYgXHU1QjU3XHU3QjI2XHU3Njg0XHU0RTBEXHU3NjdCXHU4QkIwXHVGRjA4XHU1OTJBXHU1QkI5XHU2NjEzXHU4QkVGXHU0RjI0XHU2QjYzXHU1RTM4XHU2NTg3XHU2NzJDXHVGRjA5XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIHJlZ2lzdGVyU2VjcmV0KHZhbHVlOiB1bmtub3duKTogdm9pZCB7XHJcbiAgY29uc3QgdGV4dCA9IFN0cmluZyh2YWx1ZSA/PyAnJylcclxuICBpZiAodGV4dC5sZW5ndGggPj0gNikga25vd24uYWRkKHRleHQpXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTYyOEFcdTRFMDBcdTZCQjVcdTY1ODdcdTY3MkNcdTkxQ0NcdTVERjJcdTc3RTVcdTc2ODRcdTY1NEZcdTYxMUZcdTUwM0NcdTMwMDFcdTVFMzhcdTg5QzFcdTVCQzZcdTk0QTVcdTUxOTlcdTZDRDVcdTUxNjhcdTkwRThcdTY2RkZcdTYzNjJcdTYyMTAgKioqXHUzMDAyXHJcbiAqIEBwYXJhbSB0ZXh0IFx1NTM5Rlx1NTlDQlx1NjU4N1x1NjcyQ1x1RkYwOFx1NEVGQlx1NjEwRlx1N0M3Qlx1NTc4Qlx1RkYwQ1x1NTE4NVx1OTBFOFx1OEY2Q1x1NUI1N1x1N0IyNlx1NEUzMlx1RkYwOVx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTgxMzFcdTY1NEZcdTU0MEVcdTc2ODRcdTY1ODdcdTY3MkNcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiByZWRhY3QodGV4dDogdW5rbm93bik6IHN0cmluZyB7XHJcbiAgbGV0IG91dCA9IFN0cmluZyh0ZXh0ID8/ICcnKVxyXG4gIGZvciAoY29uc3QgdmFsdWUgb2Yga25vd24pIHtcclxuICAgIGlmICh2YWx1ZSAmJiBvdXQuaW5jbHVkZXModmFsdWUpKSBvdXQgPSBvdXQuc3BsaXQodmFsdWUpLmpvaW4oJyoqKicpXHJcbiAgfVxyXG4gIGZvciAoY29uc3QgW3JlLCByZXBdIG9mIFBBVFRFUk5TKSBvdXQgPSBvdXQucmVwbGFjZShyZSwgcmVwKVxyXG4gIHJldHVybiBvdXRcclxufVxyXG4iLCAiLy8gTHVtYSBcdTAwQjcgXHU2M0E3XHU1MjM2XHU5NzYyXHVGRjFBXHU5MTREXHU3RjZFXHUzMDAxU25vd0x1bWEgXHU4RkRCXHU3QTBCXHU0RTBFXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU2M0E1XHU1MTY1XHUzMDAxXHU5NzYyXHU2NzdGXHU3MkI2XHU2MDAxXHUzMDAyXHJcbi8vXHJcbi8vIFx1MjZBMCBRUSBcdTdGNTFcdTUxNzNcdUZGMDhPbmVCb3RcdUZGMDlcdTc2ODRcdThGREVcdTYzQTVcdTkwM0JcdThGOTFcdTVERjJcdTc5RkJcdTk2NjRcdUZGMENcdTdCNDlcdTc3NDBcdTkxQ0RcdTUxOTlcdUZGMUFcdThGRDlcdTkxQ0NcdTRFMERcdTYzMDFcdTY3MDlcdTRFRkJcdTRGNTVcdThGREVcdTYzQTVcdTcyQjZcdTYwMDFcdUZGMENcclxuLy8gICBcdTUzRUFcdTRGRERcdTc1NTlcdTMwMENcdThCRkIgU25vd0x1bWEgXHU5MTREXHU3RjZFXHU5MUNDXHU3Njg0XHU1NzMwXHU1NzQwXHUzMDBEXHU4RkQ5XHU0RTAwXHU0RTJBXHU4MEZEXHU1MjlCXHVGRjA4XHU3NTI4XHU2NzY1XHU1MjI0XHU2NUFEXHU1QjgzXHU2NzA5XHU2Q0ExXHU2NzA5XHU1NzI4XHU4REQxXHUzMDAxXHU3QUVGXHU1M0UzXHU1NzI4XHU1NEVBXHVGRjA5XHUzMDAyXHJcbi8vIFx1NTIwNlx1NUM0Mlx1RkYxQVx1OEZEOVx1OTFDQ1x1NTNFQVx1OEJBNFx1MzAwQ1x1OTE0RFx1N0Y2RSArIFNub3dMdW1hIFx1N0JBMVx1NzQwNlx1NTY2OCArIFx1ODQzRFx1NzZEOFx1MzAwRFx1RkYwQ1x1NEUwRFx1OEJBNCBIVFRQXHVGRjA4cmVxL3JlcyBcdTU3MjggaG9zdC9yb3V0ZXMudHNcdUZGMDlcdTMwMDFcclxuLy8gXHU0RTBEXHU4QkE0XHU5NzYyXHU2NzdGIFVJXHVGRjBDXHU2MjQwXHU0RUU1XHU4MEZEXHU4MTMxXHU3OUJCIHdlYlNlcnZlciBcdTUzNTVcdTcyRUNcdTZENEJcdThCRDVcdTMwMDJcclxuXHJcbmltcG9ydCB7IHNwYXduIH0gZnJvbSAnbm9kZTpjaGlsZF9wcm9jZXNzJ1xyXG5pbXBvcnQgeyBybVN5bmMgfSBmcm9tICdub2RlOmZzJ1xyXG5cclxuaW1wb3J0IHsgbG9hZENvbmZpZywgbWVyZ2VDb25maWcsIHNhdmVDb25maWcgfSBmcm9tICcuLi9jb3JlL2NvbmZpZy5qcydcclxuaW1wb3J0IHR5cGUgeyBMdW1hQ29uZmlnIH0gZnJvbSAnLi4vY29yZS9jb25maWcuanMnXHJcbmltcG9ydCB0eXBlIHsgTG9nZ2VyLCBMb2dFbnRyeSB9IGZyb20gJy4uL2NvcmUvbG9nZ2VyLmpzJ1xyXG5pbXBvcnQgeyByZWdpc3RlclNlY3JldCB9IGZyb20gJy4uL2NvcmUvcmVkYWN0LmpzJ1xyXG5pbXBvcnQgeyBjb25maWdGaWxlLCBkYXRhRGlyLCBlbnN1cmVEaXIgfSBmcm9tICcuLi9jb3JlL3N0b3JlLmpzJ1xyXG5pbXBvcnQgeyBzZW5kUHJpdmF0ZU1lc3NhZ2UgfSBmcm9tICcuLi9vbmVib3QvYWN0aW9uLmpzJ1xyXG5pbXBvcnQgeyBkZXRlY3RJbnN0YWxsLCBET1dOTE9BRF9QQUdFLCByZWFkT25lQm90RW5kcG9pbnQgfSBmcm9tICcuLi9vbmVib3Qvc25vd2x1bWEvZGV0ZWN0LmpzJ1xyXG5pbXBvcnQgdHlwZSB7IERldGVjdGVkRW5kcG9pbnQsIEluc3RhbGxJbmZvIH0gZnJvbSAnLi4vb25lYm90L3Nub3dsdW1hL2RldGVjdC5qcydcclxuaW1wb3J0IHsgY3JlYXRlU25vd0x1bWFNYW5hZ2VyLCBkZXNjcmliZVByb2Nlc3NMaXN0RXJyb3IgfSBmcm9tICcuLi9vbmVib3Qvc25vd2x1bWEvbWFuYWdlci5qcydcclxuaW1wb3J0IHR5cGUgeyBBdHRhY2hSZXN1bHQsIFNub3dMdW1hTWFuYWdlciB9IGZyb20gJy4uL29uZWJvdC9zbm93bHVtYS9tYW5hZ2VyLmpzJ1xyXG5pbXBvcnQgdHlwZSB7IFNub3dMdW1hUHJvY2VzcyB9IGZyb20gJy4uL29uZWJvdC9zbm93bHVtYS93ZWJ1aS5qcydcclxuXHJcbi8qKiBcdTk3NjJcdTY3N0YgL3N0YXR1cyBcdThGRDRcdTU2REVcdTc2ODRcdTVCOENcdTY1NzRcdTVGRUJcdTcxNjdcdUZGMDhcdTUyNERcdTdBRUYgc3JjL2NsaWVudC9hcGkudHMgXHU3Njg0IFN0YXR1c1BheWxvYWQgXHU0RTBFXHU2QjY0XHU1QkY5XHU1RTk0XHVGRjA5XHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgUGFuZWxTdGF0dXMge1xyXG4gIG9rOiB0cnVlXHJcbiAgYm90UVE6IHN0cmluZ1xyXG4gIC8qKiBcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTc2ODRcdTY2MzVcdTc5RjBcdUZGMDhcdTRFQ0VcdThGREJcdTdBMEJcdTUyMTdcdTg4NjhcdTkxQ0NcdThCQTRcdTUyMzBcdTc2ODRcdUZGMUJcdThGRDhcdTZDQTFcdThCQTRcdTUyMzBcdTVDMzFcdTY2MkZcdTdBN0FcdTRFMzJcdUZGMDlcdTMwMDIgKi9cclxuICBib3ROaWNrbmFtZTogc3RyaW5nXHJcbiAgc25vd2x1bWE6IHtcclxuICAgIGRpcjogc3RyaW5nXHJcbiAgICBpbnN0YWxsZWQ6IGJvb2xlYW5cclxuICAgIHJlYXNvbjogc3RyaW5nXHJcbiAgICB2ZXJzaW9uOiBzdHJpbmdcclxuICAgIC8qKiBTbm93THVtYSBcdTkxNERcdTdGNkVcdTkxQ0NcdThCRkJcdTUyMzBcdTc2ODQgT25lQm90IFx1NTczMFx1NTc0MFx1RkYwOFx1OEJDQVx1NjVBRFx1NzUyOFx1RkYxQVx1N0FFRlx1NTNFM1x1OTE0RFx1NTcyOFx1NTRFQVx1RkYwOVx1MzAwMiAqL1xyXG4gICAgZW5kcG9pbnRGb3VuZDogYm9vbGVhblxyXG4gICAgaHR0cFVybDogc3RyaW5nXHJcbiAgICB3c1VybDogc3RyaW5nXHJcbiAgICAvKiogXHU3M0IwXHU1NzI4XHU2NzA5XHU2Q0ExXHU2NzA5XHU1NzI4XHU4RkQwXHU4ODRDXHVGRjA4XHU2M0E3XHU1MjM2XHU1M0YwXHU4MEZEXHU1NkRFXHU4QkREXHVGRjBDXHU2MjE2XHU3QUVGXHU1M0UzXHU1NzI4XHU3NkQxXHU1NDJDXHVGRjBDXHU2MjE2XHU2M0QyXHU0RUY2XHU1NDJGXHU1MkE4XHU3Njg0XHU4RkRCXHU3QTBCXHU4RkQ4XHU2RDNCXHU3NzQwXHVGRjA5XHUzMDAyICovXHJcbiAgICBydW5uaW5nOiBib29sZWFuXHJcbiAgICAvKiogXHU5NzYyXHU2NzdGXHU1MjFBXHU3MEI5XHU0RTg2XHUzMDBDXHU1NDJGXHU1MkE4XHUzMDBEXHVGRjBDXHU4RkQ4XHU1NzI4XHU3QjQ5XHU3RUQzXHU2NzlDXHUzMDAyICovXHJcbiAgICBzdGFydGluZzogYm9vbGVhblxyXG4gICAgLyoqIFx1NkJDRlx1NkIyMVx1NTQyRlx1NTJBOCBEU0ggXHU2NUY2XHU4MUVBXHU1MkE4XHU1NDJGXHU1MkE4XHVGRjA4XHU5NzYyXHU2NzdGXHU1RjAwXHU1MTczXHVGRjA5XHUzMDAyICovXHJcbiAgICBhdXRvU3RhcnQ6IGJvb2xlYW5cclxuICAgIC8qKiBcdTY2MkZcdTRFMERcdTY2MkZcdTYzRDJcdTRFRjZcdTgxRUFcdTVERjFcdTU0MkZcdTUyQThcdTc2ODRcdThGRDlcdTRFMkFcdThGREJcdTdBMEJcdTMwMDIgKi9cclxuICAgIG93bnM6IGJvb2xlYW5cclxuICAgIC8qKiBcdTYzQTdcdTUyMzZcdTUzRjBcdUZGMDhXZWJVSVx1RkYwOVx1OEZEOVx1NEUwMFx1NEZBN1x1RkYxQVx1OTc2Mlx1Njc3Rlx1ODk4MVx1NzUyOFx1NUI4M1x1NTIyNFx1NjVBRFx1MzAwQ1x1ODBGRFx1NEUwRFx1ODBGRFx1NjNBNVx1NTE2NVx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1MzAwRFx1MzAwMiAqL1xyXG4gICAgd2VidWk6IHtcclxuICAgICAgLyoqIFx1NjNBN1x1NTIzNlx1NTNGMFx1NTczMFx1NTc0MFx1MzAwMiAqL1xyXG4gICAgICB1cmw6IHN0cmluZ1xyXG4gICAgICAvKiogXHU2M0QyXHU0RUY2XHU2NzAwXHU4RkQxXHU0RTAwXHU2QjIxXHU1REYyXHU3N0U1XHU3Njg0XHU3NjdCXHU1RjU1XHU3RUQzXHU4QkJBXHVGRjA4XHU0RTBEXHU1MThEXHU3NTI4XHU4RjZFXHU4QkUyXHU4OUU2XHU1M0QxXHU3NjdCXHU1RjU1XHVGRjA5XHUzMDAyICovXHJcbiAgICAgIGxvZ2dlZEluOiBib29sZWFuXHJcbiAgICAgIC8qKiBcdTc2N0JcdTVGNTVcdTRFMERcdTRFMEFcdTY1RjZcdTc2ODRcdTRFMDBcdTUzRTVcdTRFQkFcdThCRERcdTMwMDIgKi9cclxuICAgICAgbWVzc2FnZTogc3RyaW5nXHJcbiAgICAgIC8qKiBcdTc2N0JcdTVGNTVcdTcyQjZcdTYwMDFcdTUyMDZcdTdDN0JcdUZGMUF1bmtub3duIC8gdW5hdXRob3JpemVkIC8gbXVzdC1jaGFuZ2UgLyBsb2NrZWQgLyBzdGFsZSBcdTdCNDlcdTMwMDIgKi9cclxuICAgICAgY29kZTogc3RyaW5nXHJcbiAgICAgIC8qKiBcdTVCQzZcdTc4MDFcdTY2MkZcdTYzRDJcdTRFRjZcdTgxRUFcdTUyQThcdTc1MUZcdTYyMTBcdTc2ODRcdUZGMDhcdTk3NjJcdTY3N0ZcdTUzRUZcdTRFRTVcdTY2M0VcdTc5M0FcdUZGMDlcdTMwMDIgKi9cclxuICAgICAgcGFzc3dvcmRBdXRvOiBib29sZWFuXHJcbiAgICB9XHJcbiAgICAvKiogXHU2NzAwXHU4RkQxXHU0RTAwXHU2QjIxXHUzMDBDXHU2M0E1XHU1MTY1XHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHUzMDBEXHU3Njg0XHU3RUQzXHU4QkJBXHUzMDAyICovXHJcbiAgICBhdHRhY2g6IEF0dGFjaFJlc3VsdFxyXG4gIH1cclxuICBjb25maWdGaWxlOiBzdHJpbmdcclxuICBkb3dubG9hZFBhZ2U6IHN0cmluZ1xyXG4gIGxvZ3M6IExvZ0VudHJ5W11cclxufVxyXG5cclxuLyoqIFx1NjNBN1x1NTIzNlx1OTc2Mlx1NUJGOVx1NTkxNlx1NjZCNFx1OTczMlx1NzY4NFx1NTJBOFx1NEY1Q1x1RkYxQVx1OERFRlx1NzUzMVx1NUM0Mlx1OTAxMFx1NEUyQVx1OEY2Q1x1NTNEMVx1RkYwQ1x1ODFFQVx1OEVBQlx1NEUwRFx1NTA1QVx1NEUxQVx1NTJBMVx1NTIyNFx1NjVBRFx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIEx1bWFDb250cm9sIHtcclxuICAvKiogXHU2M0QyXHU0RUY2XHU4OEM1XHU4RjdEXHU2NUY2XHU4QzAzXHU3NTI4XHVGRjFBXHU1MkZFXHU0RTg2XHUzMDBDXHU4MUVBXHU1MkE4XHU1NDJGXHU1MkE4XHUzMDBEXHU1QzMxXHU2MjhBIFNub3dMdW1hIFx1NjJDOVx1OEQ3N1x1Njc2NVx1RkYxQnJlc29sdmUgXHU2NUY2XHU4MUVBXHU1MkE4XHU1NDJGXHU1MkE4IC8gXHU4MUVBXHU1MkE4XHU2M0E1XHU1MTY1XHU1REYyXHU1QzNEXHU1MjlCXHU1MDVBXHU4RkM3XHUzMDAyICovXHJcbiAgc3RhcnQoKTogUHJvbWlzZTx2b2lkPlxyXG4gIC8qKiBcdTYzRDJcdTRFRjZcdTUzNzhcdThGN0RcdTY1RjZcdThDMDNcdTc1MjhcdUZGMUFcdTUwNUNcdTYzODlcdTgxRUFcdTVERjFcdTU0MkZcdTUyQThcdTc2ODQgU25vd0x1bWFcdTMwMDIgKi9cclxuICBzdG9wKCk6IHZvaWRcclxuICAvKiogXHU2MkZDXHU0RTAwXHU0RUZEXHU5NzYyXHU2NzdGXHU4OTgxXHU3Njg0XHU1QjhDXHU2NTc0XHU3MkI2XHU2MDAxXHUzMDAyICovXHJcbiAgc3RhdHVzKCk6IFBhbmVsU3RhdHVzXHJcbiAgLyoqIFx1OEJGQlx1NUY1M1x1NTI0RFx1OTE0RFx1N0Y2RVx1RkYwOFx1OTc2Mlx1Njc3RiBHRVQgL2NvbmZpZ1x1RkYwOVx1MzAwMiAqL1xyXG4gIGNvbmZpZygpOiB7IG9rOiB0cnVlOyBjb25maWc6IEx1bWFDb25maWc7IGNvbmZpZ0ZpbGU6IHN0cmluZyB9XHJcbiAgLyoqIFx1NTQwOFx1NUU3Nlx1NUU3Nlx1NEZERFx1NUI1OFx1OTc2Mlx1Njc3Rlx1NjNEMFx1NEVBNFx1NzY4NFx1OTE0RFx1N0Y2RVx1RkYwOFx1OTc2Mlx1Njc3RiBQT1NUIC9jb25maWdcdUZGMDlcdTMwMDIgKi9cclxuICBzYXZlKHBhdGNoOiB1bmtub3duKTogeyBvazogdHJ1ZTsgY29uZmlnOiBMdW1hQ29uZmlnOyBzdGF0dXM6IFBhbmVsU3RhdHVzIH1cclxuICAvKiogXHU1M0Q2XHU2NzAwXHU4RkQxXHU2NUU1XHU1RkQ3XHVGRjA4XHU5NzYyXHU2NzdGIEdFVCAvbG9nc1x1RkYwOVx1MzAwMiAqL1xyXG4gIGxvZ3MobGltaXQ/OiBudW1iZXIpOiB7IG9rOiB0cnVlOyBsb2dzOiBMb2dFbnRyeVtdIH1cclxuICAvKiogXHU1NzI4XHU3Q0ZCXHU3RURGXHU2NTg3XHU0RUY2XHU3QkExXHU3NDA2XHU1NjY4XHU5MUNDXHU2MjUzXHU1RjAwXHU2NUU1XHU1RkQ3XHU2NTg3XHU0RUY2XHU1OTM5XHVGRjA4XHU5NzYyXHU2NzdGXHUzMDBDXHU2MjUzXHU1RjAwXHU2NUU1XHU1RkQ3XHU2NTg3XHU0RUY2XHU1OTM5XHUzMDBEXHU2MzA5XHU5NEFFXHVGRjA5XHUzMDAyICovXHJcbiAgb3BlbkxvZ3NEaXIoKTogUHJvbWlzZTx7IG9rOiBib29sZWFuOyBtZXNzYWdlOiBzdHJpbmcgfT5cclxuICAvKiogXHU2RTA1XHU3QTdBXHU2M0QyXHU0RUY2XHU2NTcwXHU2MzZFXHVGRjA4XHU5MTREXHU3RjZFICsgXHU2NUU1XHU1RkQ3ICsgXHU0RjFBXHU4QkREXHU3RjEzXHU1QjU4XHVGRjA5XHVGRjBDXHU5NzYyXHU2NzdGXHUzMDBDXHU4QzAzXHU4QkQ1XHUzMDBEXHU2MzA5XHU5NEFFXHU3NTI4XHUzMDAyICovXHJcbiAgcmVzZXQoKTogeyBvazogdHJ1ZTsgY29uZmlnOiBMdW1hQ29uZmlnOyBzdGF0dXM6IFBhbmVsU3RhdHVzIH1cclxuICAvKiogXHU2ODIxXHU5QThDXHU2N0QwXHU0RTJBXHU3NkVFXHU1RjU1XHU2NjJGXHU0RTBEXHU2NjJGXHU4MEZEXHU3NTI4XHU3Njg0IFNub3dMdW1hXHVGRjA4XHU5NzYyXHU2NzdGXHU4RjkzXHU1MTY1XHU2ODQ2XHU4RkI5XHU0RTBBXHU3Njg0XHU1MzczXHU2NUY2XHU2OEMwXHU2N0U1XHVGRjBDXHU0RTBEXHU1MkE4XHU1REYyXHU0RkREXHU1QjU4XHU3Njg0XHU5MTREXHU3RjZFXHVGRjA5XHUzMDAyICovXHJcbiAgY2hlY2tEaXIoZGlyOiBzdHJpbmcpOiB7IG9rOiB0cnVlOyBpbnN0YWxsZWQ6IGJvb2xlYW47IHJlYXNvbjogc3RyaW5nOyB2ZXJzaW9uOiBzdHJpbmcgfVxyXG4gIC8qKiBcdTU0MkZcdTUyQTggU25vd0x1bWFcdUZGMDhcdTk3NjJcdTY3N0ZcdTMwMENcdTU0MkZcdTUyQTggU25vd0x1bWFcdTMwMERcdTYzMDlcdTk0QUVcdUZGMDlcdTMwMDIgKi9cclxuICBzbm93bHVtYVN0YXJ0KCk6IFByb21pc2U8eyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nIH0+XHJcbiAgLyoqIFx1NTNFQVx1N0VEOVx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1NkNFOFx1NTE2NSBob29rXHVGRjA4XHU5NzYyXHU2NzdGXHUzMDBDXHU2M0E1XHU1MTY1XHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHUzMDBEXHU2MzA5XHU5NEFFXHVGRjA5XHUzMDAyXHU0RjIwIHBpZCBcdTY1RjZcdTUzRUFcdTZDRThcdTUxNjVcdThGRDlcdTRFMDBcdTRFMkFcdThGREJcdTdBMEJcdTMwMDIgKi9cclxuICBzbm93bHVtYUF0dGFjaChwaWQ/OiBudW1iZXIpOiBQcm9taXNlPHsgb2s6IGJvb2xlYW47IG1lc3NhZ2U6IHN0cmluZyB9PlxyXG4gIC8qKiBcdTY0QTRcdTk1MDBcdTZDRThcdTUxNjVcdTMwMDIgKi9cclxuICBzbm93bHVtYVVubG9hZChwaWQ/OiBudW1iZXIpOiBQcm9taXNlPHsgb2s6IGJvb2xlYW47IG1lc3NhZ2U6IHN0cmluZyB9PlxyXG4gIC8qKiBcdThCRkIgUVEgXHU4RkRCXHU3QTBCXHU1MjE3XHU4ODY4XHVGRjA4XHU5NzYyXHU2NzdGXHUzMDBDXHU3NzBCXHU3NzBCXHU2NzA5XHU1NEVBXHU0RTlCIFFRIFx1OEZEQlx1N0EwQlx1MzAwRFx1RkYwOVx1MzAwMiAqL1xyXG4gIHNub3dsdW1hUHJvY2Vzc2VzKCk6IFByb21pc2U8eyBvazogYm9vbGVhbjsgbWVzc2FnZT86IHN0cmluZzsgbGlzdDogU25vd0x1bWFQcm9jZXNzW10gfT5cclxuICAvKiogXHU4QkE5XHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU3RUQ5XHU3QkExXHU3NDA2XHU1NDU4XHU1M0QxXHU0RTAwXHU2NzYxXHU4MUVBXHU2RDRCXHU2RDg4XHU2MDZGXHVGRjA4XHU1NDExXHU1QkZDXHU3QjJDIDUgXHU2QjY1XHVGRjA5XHUzMDAyICovXHJcbiAgc25vd2x1bWFUZXN0U2VuZCgpOiBQcm9taXNlPHsgb2s6IGJvb2xlYW47IG1lc3NhZ2U6IHN0cmluZyB9PlxyXG4gIC8qKiBcdTkxQ0RcdTdGNkUgU25vd0x1bWEgXHU2M0E3XHU1MjM2XHU1M0YwXHU1QkM2XHU3ODAxXHVGRjA4XHU0RTRCXHU1MjREXHU2MjRCXHU1MkE4XHU4QkJFXHU4RkM3XHU1QkM2XHU3ODAxXHUzMDAxXHU2M0QyXHU0RUY2XHU3NjdCXHU0RTBEXHU0RTBBXHU2NUY2XHU3NTI4XHVGRjA5XHUzMDAyICovXHJcbiAgc25vd2x1bWFSZXNldFBhc3N3b3JkKCk6IFByb21pc2U8eyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nIH0+XHJcbiAgLyoqIFx1NzNCMFx1NTcyOFx1NUI1OFx1NzY4NFx1NjNBN1x1NTIzNlx1NTNGMFx1NUJDNlx1NzgwMVx1RkYwOFx1OTc2Mlx1Njc3Rlx1MzAwQ1x1NjYzRVx1NzkzQVx1NUJDNlx1NzgwMVx1MzAwRFx1RkYwQ1x1NTNFQVx1NTcyOFx1NjcyQ1x1NjczQVx1OTc2Mlx1Njc3Rlx1OTFDQ1x1NzcwQlx1RkYwOVx1MzAwMiAqL1xyXG4gIHNub3dsdW1hUGFzc3dvcmQoKTogeyBvazogdHJ1ZTsgcGFzc3dvcmQ6IHN0cmluZzsgYXV0bzogYm9vbGVhbiB9XHJcbiAgLyoqIFx1NzNCMFx1OEJGQiBPbmVCb3QgXHU3RjUxXHU1MTczXHU1NzMwXHU1NzQwXHVGRjA4XHU1NkRFXHU4ODY1XHU2QkNGXHU2QjIxXHU5MEZEXHU1M0Q2XHU2NzAwXHU2NUIwXHU5MTREXHU3RjZFXHVGRjBDXHU2NTM5XHU3QUVGXHU1M0UzXHU1NDBFXHU0RTBCXHU0RTAwXHU4RjZFXHU4MUVBXHU1MkE4XHU3NTFGXHU2NTQ4XHVGRjA5XHUzMDAyICovXHJcbiAgZW5kcG9pbnQoKTogRGV0ZWN0ZWRFbmRwb2ludFxyXG59XHJcblxyXG4vKiogXHU4MUVBXHU1MkE4XHU2M0E1XHU1MTY1XHU3Njg0XHU5MUNEXHU4QkQ1XHU3QTk3XHU1M0UzXHU0RTBFXHU5NUY0XHU5Njk0XHVGRjA4XHU2QkVCXHU3OUQyXHVGRjA5XHVGRjFBUVEgXHU3NjdCXHU1RjU1XHU2MTYyXHU2NUY2XHU1OTFBXHU3QjQ5XHU0RTAwXHU0RjFBXHU1MTNGXHVGRjBDXHU4RDg1XHU2NUY2XHU1QzMxXHU2NTNFXHU1RjAzXHUzMDAyICovXHJcbmNvbnN0IEFVVE9fQVRUQUNIX1dJTkRPVyA9IDYwMDAwXHJcbmNvbnN0IEFVVE9fQVRUQUNIX0lOVEVSVkFMID0gMTAwMDBcclxuXHJcbi8qKiBcdTZCQ0ZcdTRFMkFcdTVCNTdcdTZCQjVcdTU3MjhcdTY1RTVcdTVGRDdcdTkxQ0NcdTc2ODRcdTVDNTVcdTc5M0FcdTU0MERcdUZGMUFcdTk1MkVcdTY2MkZcdTYyQ0RcdTVFNzNcdTU0MEVcdTc2ODRcdThERUZcdTVGODRcdUZGMENcdTUwM0NcdTY2MkZcdTdFRDlcdTRFM0JcdTRFQkFcdTc3MEJcdTc2ODRcdTU0MERcdTVCNTdcdTMwMDIgKi9cclxuY29uc3QgQ09ORklHX0xBQkVMUzogUmVjb3JkPHN0cmluZywgc3RyaW5nPiA9IHtcclxuICBib3RRUTogJ1x1NTJBOVx1NjI0QiBRUSBcdTUzRjcnLFxyXG4gIHVzZXJRUTogJ1x1N0JBMVx1NzQwNlx1NTQ1OCBRUSBcdTUzRjcnLFxyXG4gIGF1dG9BdHRhY2g6ICdcdTgxRUFcdTUyQThcdTYzQTVcdTUxNjUnLFxyXG4gICdzbm93bHVtYS5kaXInOiAnU25vd0x1bWEgXHU3NkVFXHU1RjU1JyxcclxuICAnc25vd2x1bWEuYXV0b1N0YXJ0JzogJ1x1ODFFQVx1NTJBOFx1NTQyRlx1NTJBOCcsXHJcbiAgJ3Nub3dsdW1hLndlYnVpUG9ydCc6ICdcdTYzQTdcdTUyMzZcdTUzRjBcdTdBRUZcdTUzRTMnLFxyXG4gICdzbm93bHVtYS53ZWJ1aVBhc3N3b3JkJzogJ1x1NjNBN1x1NTIzNlx1NTNGMFx1NUJDNlx1NzgwMScsXHJcbiAgJ3Nub3dsdW1hLnBhc3N3b3JkQXV0byc6ICdcdTVCQzZcdTc4MDFcdTgxRUFcdTUyQThcdTc1MUZcdTYyMTBcdTY4MDdcdThCQjAnLFxyXG59XHJcblxyXG4vKiogXHU5MTREXHU3RjZFXHU1MDNDXHU1NzI4XHU2NUU1XHU1RkQ3XHU5MUNDXHU3Njg0XHU1RjYyXHU2MDAxXHVGRjA4XHU1MzlGXHU1OUNCXHU3QzdCXHU1NzhCXHU1MzczXHU1M0VGXHVGRjBDXHU2QkQ0XHU4RjgzXHU3NTI4XHU0RTI1XHU2ODNDXHU3NkY4XHU3QjQ5XHVGRjA5XHUzMDAyICovXHJcbnR5cGUgQ29uZmlnVmFsdWUgPSBzdHJpbmcgfCBudW1iZXIgfCBib29sZWFuXHJcblxyXG4vKipcclxuICogXHU2MjhBXHU5MTREXHU3RjZFXHU2MkNEXHU1RTczXHU2MjEwXHUzMDBDXHU1QjU3XHU2QkI1XHU4REVGXHU1Rjg0IFx1MjE5MiBcdTUwM0NcdTMwMERcdUZGMENcdTY1QjlcdTRGQkZcdTkwMTBcdTk4NzlcdTZCRDRcdThGODNcdTMwMDJcclxuICogQHBhcmFtIGNmZyBcdTVCOENcdTY1NzRcdTkxNERcdTdGNkVcdTMwMDJcclxuICogQHJldHVybnMgXHU1QjU3XHU2QkI1XHU4REVGXHU1Rjg0XHU0RTBFXHU1QkY5XHU1RTk0XHU3Njg0XHU1MzlGXHU1OUNCXHU1MDNDXHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiBmbGF0dGVuQ29uZmlnKGNmZzogTHVtYUNvbmZpZyk6IEFycmF5PFtzdHJpbmcsIENvbmZpZ1ZhbHVlXT4ge1xyXG4gIHJldHVybiBbXHJcbiAgICBbJ2JvdFFRJywgY2ZnLmJvdFFRXSxcclxuICAgIFsndXNlclFRJywgY2ZnLnVzZXJRUV0sXHJcbiAgICBbJ2F1dG9BdHRhY2gnLCBjZmcuYXV0b0F0dGFjaF0sXHJcbiAgICBbJ3Nub3dsdW1hLmRpcicsIGNmZy5zbm93bHVtYS5kaXJdLFxyXG4gICAgWydzbm93bHVtYS5hdXRvU3RhcnQnLCBjZmcuc25vd2x1bWEuYXV0b1N0YXJ0XSxcclxuICAgIFsnc25vd2x1bWEud2VidWlQb3J0JywgY2ZnLnNub3dsdW1hLndlYnVpUG9ydF0sXHJcbiAgICBbJ3Nub3dsdW1hLndlYnVpUGFzc3dvcmQnLCBjZmcuc25vd2x1bWEud2VidWlQYXNzd29yZF0sXHJcbiAgICBbJ3Nub3dsdW1hLnBhc3N3b3JkQXV0bycsIGNmZy5zbm93bHVtYS5wYXNzd29yZEF1dG9dLFxyXG4gIF1cclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NjI4QVx1OTE0RFx1N0Y2RVx1NTAzQ1x1OEY2Q1x1NjIxMFx1NjVFNVx1NUZEN1x1OTFDQ1x1NTk3RFx1OEJGQlx1NzY4NFx1NjU4N1x1NjcyQ1x1RkYxQVx1N0E3QVx1NEUzMlx1NjYzRVx1NzkzQSAoXHU3QTdBKVx1RkYwQ1x1NUI1N1x1N0IyNlx1NEUzMlx1NUUyNlx1NUYxNVx1NTNGN1x1MzAwMlxyXG4gKiBAcGFyYW0gdmFsdWUgXHU5MTREXHU3RjZFXHU1MDNDXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NUM1NVx1NzkzQVx1NjU4N1x1NjcyQ1x1MzAwMlxyXG4gKi9cclxuZnVuY3Rpb24gZm9ybWF0Q29uZmlnVmFsdWUodmFsdWU6IENvbmZpZ1ZhbHVlIHwgdW5kZWZpbmVkKTogc3RyaW5nIHtcclxuICBpZiAodmFsdWUgPT09IHVuZGVmaW5lZCkgcmV0dXJuICcoXHU2NUUwKSdcclxuICBpZiAodHlwZW9mIHZhbHVlID09PSAnc3RyaW5nJykgcmV0dXJuIHZhbHVlID8gSlNPTi5zdHJpbmdpZnkodmFsdWUpIDogJyhcdTdBN0EpJ1xyXG4gIHJldHVybiBTdHJpbmcodmFsdWUpXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTc1MUZcdTYyMTBcdTkxNERcdTdGNkVcdTUzRDhcdTY2RjRcdThCRjRcdTY2MEVcdUZGMUFcdTUzRUFcdTUyMTdcdTUxRkFcdTUyNERcdTU0MEVcdTRFMERcdTU0MENcdTc2ODRcdTVCNTdcdTZCQjVcdUZGMENcdTVFNzZcdTVFMjZcdTRFMEFcdTY1RTdcdTUwM0NcdTU0OENcdTY1QjBcdTUwM0NcdTMwMDJcclxuICogXHU2M0E3XHU1MjM2XHU1M0YwXHU1QkM2XHU3ODAxXHU0RTBEXHU2MjUzXHU1MzcwXHU2NjBFXHU2NTg3XHVGRjA4XHU2NUIwXHU2NUU3XHU1MDNDXHU5MEZEXHU0RTBEXHU1MUZBXHU3M0IwXHVGRjA5XHVGRjBDXHU1M0VBXHU4QkY0XHU1QjgzXHU2NzA5XHU2Q0ExXHU2NzA5XHU4OEFCXHU2NTM5XHU1MkE4XHUzMDAyXHJcbiAqIEBwYXJhbSBiZWZvcmUgXHU0RkREXHU1QjU4XHU1MjREXHU3Njg0XHU5MTREXHU3RjZFXHUzMDAyXHJcbiAqIEBwYXJhbSBhZnRlciBcdTRGRERcdTVCNThcdTU0MEVcdTc2ODRcdTkxNERcdTdGNkVcdTMwMDJcclxuICogQHJldHVybnMgXHU1RjYyXHU1OTgyIGBcdTUyQTlcdTYyNEIgUVEgXHU1M0Y3OiBcIjExMVwiIFx1MjE5MiBcIjIyMlwiXHVGRjFCXHU2M0E3XHU1MjM2XHU1M0YwXHU3QUVGXHU1M0UzOiA1MDk5IFx1MjE5MiA2MDAwYFx1RkYxQlx1NjVFMFx1NTNEOFx1NTMxNlx1NjVGNlx1OEZENFx1NTZERVx1N0E3QVx1NEUzMlx1MzAwMlxyXG4gKi9cclxuZnVuY3Rpb24gZGVzY3JpYmVDb25maWdDaGFuZ2VzKGJlZm9yZTogTHVtYUNvbmZpZywgYWZ0ZXI6IEx1bWFDb25maWcpOiBzdHJpbmcge1xyXG4gIGNvbnN0IHByZXYgPSBuZXcgTWFwKGZsYXR0ZW5Db25maWcoYmVmb3JlKSlcclxuICBjb25zdCBwYXJ0czogc3RyaW5nW10gPSBbXVxyXG4gIGZvciAoY29uc3QgW2tleSwgdmFsdWVdIG9mIGZsYXR0ZW5Db25maWcoYWZ0ZXIpKSB7XHJcbiAgICBjb25zdCBvbGRWYWx1ZSA9IHByZXYuZ2V0KGtleSlcclxuICAgIGlmIChvbGRWYWx1ZSA9PT0gdmFsdWUpIGNvbnRpbnVlXHJcbiAgICBjb25zdCBsYWJlbCA9IENPTkZJR19MQUJFTFNba2V5XSA/PyBrZXlcclxuICAgIGlmIChrZXkgPT09ICdzbm93bHVtYS53ZWJ1aVBhc3N3b3JkJykge1xyXG4gICAgICBwYXJ0cy5wdXNoKGAke2xhYmVsfTogKFx1NURGMlx1NjUzOVx1NTJBOFx1RkYwQ1x1NEUwRFx1NjI1M1x1NTM3MClgKVxyXG4gICAgICBjb250aW51ZVxyXG4gICAgfVxyXG4gICAgcGFydHMucHVzaChgJHtsYWJlbH06ICR7Zm9ybWF0Q29uZmlnVmFsdWUob2xkVmFsdWUpfSBcdTIxOTIgJHtmb3JtYXRDb25maWdWYWx1ZSh2YWx1ZSl9YClcclxuICB9XHJcbiAgcmV0dXJuIHBhcnRzLmpvaW4oJ1x1RkYxQicpXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTUyMUJcdTVFRkFcdTYzQTdcdTUyMzZcdTk3NjJcdTMwMDJcclxuICogQHBhcmFtIGxvZ2dlciBcdTYzRDJcdTRFRjZcdTY1RTVcdTVGRDdcdTU2NjhcdUZGMDhcdTUxODVcdTkwRThcdTYzMDlcdTUzM0FcdTU3REZcdTUzRDYgY29yZSAvIHNub3dsdW1hIFx1NEUyNFx1NEUyQVx1NTFGQVx1NTNFM1x1RkYwOVx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTYzQTdcdTUyMzZcdTk3NjJcdTVCOUVcdTRGOEJcdUZGMENcdTcyQjZcdTYwMDFcdTUxNjhcdTkwRThcdTVDMDFcdTg4QzVcdTU3MjhcdTk1RURcdTUzMDVcdTkxQ0NcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBjcmVhdGVDb250cm9sKGxvZ2dlcjogTG9nZ2VyKTogTHVtYUNvbnRyb2wge1xyXG4gIGNvbnN0IGxvZyA9IGxvZ2dlci5jaGlsZCgnY29yZScpXHJcblxyXG4gIGxldCBjZmc6IEx1bWFDb25maWcgPSBsb2FkQ29uZmlnKClcclxuICAvKiogXHU3RjEzXHU1QjU4XHU0RTBBXHU0RTAwXHU2QjIxXHU2M0EyXHU2RDRCXHU1MjMwXHU3Njg0XHUzMDBDU25vd0x1bWEgXHU1NzI4XHU4RkQwXHU4ODRDXHUzMDBEXHVGRjA4XHU5NzYyXHU2NzdGXHU3MkI2XHU2MDAxXHU2NjJGXHU1NDBDXHU2QjY1XHU2MkZDXHU3Njg0XHVGRjBDXHU2M0EyXHU2RDRCXHU1NzI4XHU1NDBFXHU1M0YwXHU1MjM3XHU2NUIwXHVGRjA5XHUzMDAyICovXHJcbiAgbGV0IHNub3dsdW1hUnVubmluZyA9IGZhbHNlXHJcbiAgLyoqIFx1NkI2M1x1NTcyOFx1NjNBMlx1NkQ0Qlx1NEUyRFx1RkYxQVx1NTQwQ1x1NjVGNlx1Njc2NVx1NTFFMFx1NEUyQSAvc3RhdHVzIFx1NTNFQVx1NjNBMlx1NEUwMFx1NkIyMVx1MzAwMiAqL1xyXG4gIGxldCBwcm9iaW5nU25vd0x1bWEgPSBmYWxzZVxyXG5cclxuICAvKipcclxuICAgKiBcdTc2N0JcdThCQjBcdTVGNTNcdTUyNERcdTkxNERcdTdGNkVcdTkxQ0NcdTc2ODRcdTYyNDBcdTY3MDlcdTY1NEZcdTYxMUZcdTUwM0NcdUZGMDhcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQzZcdTc4MDFcdUZGMDlcdUZGMENcdTRGRERcdThCQzFcdTY1RTVcdTVGRDdcdTkxQ0NcdTUxRkFcdTczQjBcdTVDMzFcdTg4QUJcdTYyQjlcdTYzODlcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBzeW5jU2VjcmV0cygpOiB2b2lkIHtcclxuICAgIHJlZ2lzdGVyU2VjcmV0KGNmZy5zbm93bHVtYS53ZWJ1aVBhc3N3b3JkKVxyXG4gIH1cclxuXHJcbiAgc3luY1NlY3JldHMoKVxyXG5cclxuICAvKipcclxuICAgKiBcdTRFQ0UgU25vd0x1bWEgXHU3Njg0XHU5MTREXHU3RjZFXHU5MUNDXHU4QkZCIE9uZUJvdCBcdTU3MzBcdTU3NDBcdUZGMDhcdTUzRUFcdTdCQTFcdThCRkJcdUZGMENcdTRFMERcdThGREVcdTYzQTVcdUZGMDlcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY4QzBcdTZENEJcdTdFRDNcdTY3OUNcdUZGMUJcdTZDQTFcdTU4NkJcdTc2RUVcdTVGNTVcdTY1RjYgZm91bmQ9ZmFsc2VcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBzbm93bHVtYUVuZHBvaW50KCk6IERldGVjdGVkRW5kcG9pbnQge1xyXG4gICAgaWYgKCFjZmcuc25vd2x1bWEuZGlyKSByZXR1cm4geyBodHRwVXJsOiAnJywgd3NVcmw6ICcnLCBodHRwVG9rZW46ICcnLCB3c1Rva2VuOiAnJywgZm91bmQ6IGZhbHNlIH1cclxuICAgIHJldHVybiByZWFkT25lQm90RW5kcG9pbnQoY2ZnLnNub3dsdW1hLmRpciwgY2ZnLmJvdFFRKVxyXG4gIH1cclxuXHJcbiAgY29uc3Qgc25vd2x1bWE6IFNub3dMdW1hTWFuYWdlciA9IGNyZWF0ZVNub3dMdW1hTWFuYWdlcih7XHJcbiAgICBkaXI6ICgpID0+IGNmZy5zbm93bHVtYS5kaXIsXHJcbiAgICBwb3J0OiAoKSA9PiBjZmcuc25vd2x1bWEud2VidWlQb3J0LFxyXG4gICAgcGFzc3dvcmQ6ICgpID0+IGNmZy5zbm93bHVtYS53ZWJ1aVBhc3N3b3JkLFxyXG4gICAgYm90UVE6ICgpID0+IGNmZy5ib3RRUSxcclxuICAgIGVuZHBvaW50OiAoKSA9PiBzbm93bHVtYUVuZHBvaW50KCksXHJcbiAgICAvLyBcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQzZcdTc4MDFcdTc1MzFcdTYzRDJcdTRFRjZcdTgxRUFcdTUyQThcdTc1MUZcdTYyMTBcdTVFNzZcdTRGRERcdTVCNThcdUZGMENcdTRFM0JcdTRFQkFcdTRFMERcdTc1MjhcdTdCQTFcclxuICAgIHNhdmVQYXNzd29yZDogKHB3OiBzdHJpbmcsIGF1dG86IGJvb2xlYW4pOiB2b2lkID0+IHtcclxuICAgICAgY2ZnID0gc2F2ZUNvbmZpZyh7IC4uLmNmZywgc25vd2x1bWE6IHsgLi4uY2ZnLnNub3dsdW1hLCB3ZWJ1aVBhc3N3b3JkOiBwdywgcGFzc3dvcmRBdXRvOiBhdXRvIH0gfSlcclxuICAgICAgc3luY1NlY3JldHMoKVxyXG4gICAgfSxcclxuICAgIGxvZzogbG9nZ2VyLmNoaWxkKCdzbm93bHVtYScpLFxyXG4gIH0pXHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NTQwRVx1NTNGMFx1NTIzN1x1NjVCMFx1MzAwQ1Nub3dMdW1hIFx1NTcyOFx1OEZEMFx1ODg0Q1x1MzAwRFx1NzY4NFx1N0YxM1x1NUI1OFx1RkYwOC9zdGF0dXMgXHU2QkNGIDIgXHU3OUQyXHU0RjFBXHU4QzAzXHU0RTAwXHU2QjIxXHVGRjBDXHU4RkQ5XHU5MUNDXHU0RTBEXHU5NjNCXHU1ODVFXHU1QjgzXHVGRjA5XHUzMDAyXHJcbiAgICogXHU5ODdBXHU0RkJGXHU4QkE5XHUzMDBDUVEgXHU1REYyXHU2M0E1XHU1MTY1XHUzMDBEXHU4RERGXHU0RTBBXHU3NzFGXHU1QjlFXHU3MkI2XHU2MDAxXHVGRjFBU25vd0x1bWEgXHU1MDVDXHU0RTg2XHUzMDAxUVEgXHU1MTczXHU0RTg2XHU5MEZEXHU3Qjk3XHU2NzJBXHU2M0E1XHU1MTY1XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU1MjM3XHU2NUIwXHU1NDBFXHU3Njg0XHU3RUQzXHU2NzlDXHUzMDAyXHJcbiAgICovXHJcbiAgYXN5bmMgZnVuY3Rpb24gcmVmcmVzaFNub3dMdW1hUnVubmluZygpOiBQcm9taXNlPGJvb2xlYW4+IHtcclxuICAgIGlmIChwcm9iaW5nU25vd0x1bWEpIHJldHVybiBzbm93bHVtYVJ1bm5pbmdcclxuICAgIHByb2JpbmdTbm93THVtYSA9IHRydWVcclxuICAgIHRyeSB7XHJcbiAgICAgIC8vIFx1NjNEMlx1NEVGNlx1NjU3MFx1NjM2RVx1ODhBQlx1NkUwNVx1OEZDN1x1MzAwMVNub3dMdW1hIFx1OEZEOFx1NzU1OVx1Nzc0MFx1NjVFN1x1NTFFRFx1NjM2RVx1NjVGNlx1RkYwQ1x1NTE0OFx1NjI4QVx1NTkzMVx1NjU0OFx1NzY4NFx1NUJDNlx1NzgwMVx1ODFFQVx1NjEwOFx1NjM4OVx1RkYwQ1x1NTQyNlx1NTIxOVx1NEYxQVx1NEUwMFx1NzZGNFx1NzY3Qlx1NUY1NVx1NEUwRFx1NEUwQVxyXG4gICAgICBpZiAoY2ZnLnNub3dsdW1hLmRpcikgYXdhaXQgc25vd2x1bWEuaGVhbE1pc3NpbmdQYXNzd29yZCgpXHJcbiAgICAgIHNub3dsdW1hUnVubmluZyA9IGF3YWl0IHNub3dsdW1hLnJ1bm5pbmcoKVxyXG4gICAgfSBjYXRjaCB7XHJcbiAgICAgIHNub3dsdW1hUnVubmluZyA9IGZhbHNlXHJcbiAgICB9IGZpbmFsbHkge1xyXG4gICAgICBwcm9iaW5nU25vd0x1bWEgPSBmYWxzZVxyXG4gICAgfVxyXG4gICAgdHJ5IHtcclxuICAgICAgYXdhaXQgc25vd2x1bWEucmVjb25jaWxlQXR0YWNoKHNub3dsdW1hUnVubmluZylcclxuICAgIH0gY2F0Y2gge1xyXG4gICAgICAvLyBcdTVCRjlcdThEMjZcdTU5MzFcdThEMjVcdTRFMERcdTVGNzFcdTU0Q0RcdTcyQjZcdTYwMDFcdTY3MkNcdThFQUJcdUZGMENcdTRFMEJcdTRFMDBcdThGNkVcdTUxOERcdTVCRjlcclxuICAgIH1cclxuICAgIHJldHVybiBzbm93bHVtYVJ1bm5pbmdcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NjNEMlx1NEVGNlx1ODhDNVx1OEY3RFx1NjVGNlx1NTk4Mlx1Njc5Q1x1NTJGRVx1NEU4Nlx1MzAwQ1x1ODFFQVx1NTJBOFx1NTQyRlx1NTJBOFx1MzAwRFx1RkYxQVx1NjI4QSBTbm93THVtYSBcdTYyQzlcdThENzdcdTY3NjVcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICAgKi9cclxuICBhc3luYyBmdW5jdGlvbiBhdXRvU3RhcnRTbm93THVtYSgpOiBQcm9taXNlPHZvaWQ+IHtcclxuICAgIGNvbnN0IGluc3QgPSBkZXRlY3RJbnN0YWxsKGNmZy5zbm93bHVtYS5kaXIpXHJcbiAgICBpZiAoIWluc3QuaW5zdGFsbGVkKSB7XHJcbiAgICAgIGxvZy5pbmZvKGBcdTZDQTFcdTgxRUFcdTUyQThcdTU0MkZcdTUyQTggU25vd0x1bWFcdUZGMUEke2luc3QucmVhc29ufWApXHJcbiAgICAgIHJldHVyblxyXG4gICAgfVxyXG4gICAgaWYgKGF3YWl0IHNub3dsdW1hLnJ1bm5pbmcoKSkge1xyXG4gICAgICBzbm93bHVtYVJ1bm5pbmcgPSB0cnVlXHJcbiAgICAgIGxvZy5pbmZvKCdTbm93THVtYSBcdTVERjJcdTdFQ0ZcdTU3MjhcdThGRDBcdTg4NEMnKVxyXG4gICAgICByZXR1cm5cclxuICAgIH1cclxuICAgIGNvbnN0IHJlc3VsdCA9IGF3YWl0IHNub3dsdW1hLnN0YXJ0KClcclxuICAgIHNub3dsdW1hUnVubmluZyA9IHJlc3VsdC5va1xyXG4gICAgbG9nLmluZm8oYFx1ODFFQVx1NTJBOFx1NTQyRlx1NTJBOCBTbm93THVtYVx1RkYxQSR7cmVzdWx0Lm1lc3NhZ2V9YClcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NjNEMlx1NEVGNlx1ODhDNVx1OEY3RFx1NjVGNlx1NTk4Mlx1Njc5Q1x1NTJGRVx1NEU4Nlx1MzAwQ1x1ODFFQVx1NTJBOFx1NjNBNVx1NTE2NVx1MzAwRFx1RkYxQVx1NjMwOVx1NURGMlx1NEZERFx1NUI1OFx1NzY4NFx1NTJBOVx1NjI0Qlx1NTNGN1x1NkNFOFx1NTE2NVx1RkYwQ1x1OTY1MFx1NjVGNlx1OTFDRFx1OEJENVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIGF1dG9BdHRhY2hCb3QoKTogUHJvbWlzZTx2b2lkPiB7XHJcbiAgICBpZiAoIWNmZy5ib3RRUSkge1xyXG4gICAgICBsb2cuaW5mbygnXHU2Q0ExXHU4MUVBXHU1MkE4XHU2M0E1XHU1MTY1XHVGRjFBXHU4RkQ4XHU2Q0ExXHU1ODZCXHU1MkE5XHU2MjRCIFFRIFx1NTNGNycpXHJcbiAgICAgIHJldHVyblxyXG4gICAgfVxyXG4gICAgaWYgKCEoYXdhaXQgc25vd2x1bWEucnVubmluZygpKSkge1xyXG4gICAgICBsb2cuaW5mbygnXHU2Q0ExXHU4MUVBXHU1MkE4XHU2M0E1XHU1MTY1XHVGRjFBU25vd0x1bWEgXHU2Q0ExXHU1NzI4XHU4RkQwXHU4ODRDJylcclxuICAgICAgcmV0dXJuXHJcbiAgICB9XHJcbiAgICBjb25zdCBkZWFkbGluZSA9IERhdGUubm93KCkgKyBBVVRPX0FUVEFDSF9XSU5ET1dcclxuICAgIGZvciAoOzspIHtcclxuICAgICAgY29uc3QgcmVzdWx0ID0gYXdhaXQgc25vd2x1bWEuYXR0YWNoQm90KClcclxuICAgICAgaWYgKHJlc3VsdC5vaykgcmV0dXJuXHJcbiAgICAgIGlmIChEYXRlLm5vdygpID49IGRlYWRsaW5lKSByZXR1cm5cclxuICAgICAgYXdhaXQgbmV3IFByb21pc2UoKHJlc29sdmUpID0+IHNldFRpbWVvdXQocmVzb2x2ZSwgQVVUT19BVFRBQ0hfSU5URVJWQUwpKVxyXG4gICAgfVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU2MkZDXHU0RTAwXHU0RUZEXHU5NzYyXHU2NzdGXHU4OTgxXHU3Njg0XHU1QjhDXHU2NTc0XHU3MkI2XHU2MDAxXHVGRjA4XHU5NzYyXHU2NzdGXHU2QkNGIDIgXHU3OUQyXHU4RjZFXHU4QkUyXHU0RTAwXHU2QjIxXHVGRjA5XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU3MkI2XHU2MDAxXHU1QkY5XHU4QzYxXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gc3RhdHVzKCk6IFBhbmVsU3RhdHVzIHtcclxuICAgIGNvbnN0IGluc3Q6IEluc3RhbGxJbmZvID0gZGV0ZWN0SW5zdGFsbChjZmcuc25vd2x1bWEuZGlyKVxyXG4gICAgY29uc3QgYXV0byA9IHNub3dsdW1hRW5kcG9pbnQoKVxyXG4gICAgY29uc3Qgd2VidWlTdGF0ZSA9IHNub3dsdW1hLmxvZ2luU3RhdGUoKVxyXG4gICAgLy8gXHU1M0VBXHU1NzI4XHU1NDBFXHU1M0YwXHU2M0EyXHUzMDBDU25vd0x1bWEgXHU1NzI4XHU0RTBEXHU1NzI4XHU4REQxXHUzMDBEXHVGRjFCXHU3NjdCXHU1RjU1XHU2NjJGXHU2MEYwXHU2MDI3XHU3Njg0XHVGRjBDXHU4RjZFXHU4QkUyXHU3RUREXHU0RTBEXHU4OUU2XHU1M0QxIC9hcGkvbG9naW5cclxuICAgIHZvaWQgcmVmcmVzaFNub3dMdW1hUnVubmluZygpXHJcbiAgICByZXR1cm4ge1xyXG4gICAgICBvazogdHJ1ZSxcclxuICAgICAgYm90UVE6IGNmZy5ib3RRUSxcclxuICAgICAgYm90Tmlja25hbWU6IHNub3dsdW1hLmJvdE5pY2tuYW1lLFxyXG4gICAgICBzbm93bHVtYToge1xyXG4gICAgICAgIGRpcjogY2ZnLnNub3dsdW1hLmRpcixcclxuICAgICAgICBpbnN0YWxsZWQ6IGluc3QuaW5zdGFsbGVkLFxyXG4gICAgICAgIHJlYXNvbjogaW5zdC5yZWFzb24sXHJcbiAgICAgICAgdmVyc2lvbjogaW5zdC52ZXJzaW9uLFxyXG4gICAgICAgIGVuZHBvaW50Rm91bmQ6IGF1dG8uZm91bmQsXHJcbiAgICAgICAgaHR0cFVybDogYXV0by5odHRwVXJsLFxyXG4gICAgICAgIHdzVXJsOiBhdXRvLndzVXJsLFxyXG4gICAgICAgIHJ1bm5pbmc6IHNub3dsdW1hUnVubmluZyxcclxuICAgICAgICBzdGFydGluZzogc25vd2x1bWEuaXNTdGFydGluZygpLFxyXG4gICAgICAgIGF1dG9TdGFydDogY2ZnLnNub3dsdW1hLmF1dG9TdGFydCxcclxuICAgICAgICBvd25zOiBzbm93bHVtYS5vd25zUHJvY2VzcyxcclxuICAgICAgICB3ZWJ1aToge1xyXG4gICAgICAgICAgdXJsOiBzbm93bHVtYS53ZWJ1aVVybCxcclxuICAgICAgICAgIGxvZ2dlZEluOiB3ZWJ1aVN0YXRlLm9rLFxyXG4gICAgICAgICAgbWVzc2FnZTogd2VidWlTdGF0ZS5tZXNzYWdlLFxyXG4gICAgICAgICAgY29kZTogd2VidWlTdGF0ZS5jb2RlLFxyXG4gICAgICAgICAgcGFzc3dvcmRBdXRvOiBjZmcuc25vd2x1bWEucGFzc3dvcmRBdXRvLFxyXG4gICAgICAgIH0sXHJcbiAgICAgICAgYXR0YWNoOiBzbm93bHVtYS5sYXN0QXR0YWNoLFxyXG4gICAgICB9LFxyXG4gICAgICBjb25maWdGaWxlOiBjb25maWdGaWxlKCksXHJcbiAgICAgIGRvd25sb2FkUGFnZTogRE9XTkxPQURfUEFHRSxcclxuICAgICAgbG9nczogbG9nZ2VyLnJlY2VudCgyMDApLFxyXG4gICAgfVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU5NzYyXHU2NzdGXHU3MEI5XHUzMDBDXHU1NDJGXHU1MkE4IFNub3dMdW1hXHUzMDBEXHVGRjFBXHU2MkM5XHU4RDc3XHU4RkRCXHU3QTBCXHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU1NDJGXHU1MkE4XHU3RUQzXHU2NzlDXHU0RTBFXHU0RTAwXHU1M0U1XHU4QkREXHU4QkY0XHU2NjBFXHUzMDAyXHJcbiAgICovXHJcbiAgYXN5bmMgZnVuY3Rpb24gc25vd2x1bWFTdGFydCgpOiBQcm9taXNlPHsgb2s6IGJvb2xlYW47IG1lc3NhZ2U6IHN0cmluZyB9PiB7XHJcbiAgICBjb25zdCByZXN1bHQgPSBhd2FpdCBzbm93bHVtYS5zdGFydCgpXHJcbiAgICBzbm93bHVtYVJ1bm5pbmcgPSByZXN1bHQub2sgfHwgKGF3YWl0IHNub3dsdW1hLnJ1bm5pbmcoKSlcclxuICAgIHJldHVybiByZXN1bHRcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1OTc2Mlx1Njc3Rlx1NzBCOVx1MzAwQ1x1NjNBNVx1NTE2NVx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1MzAwRFx1RkYxQVx1NTNFQVx1N0VEOVx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1NkNFOFx1NTE2NVx1MzAwMlxyXG4gICAqIEBwYXJhbSBwaWQgXHU2MzA3XHU1QjlBXHU4OTgxXHU2Q0U4XHU1MTY1XHU3Njg0XHU4RkRCXHU3QTBCXHU1M0Y3XHVGRjA4XHU1NDExXHU1QkZDXHU5MDEwXHU4ODRDXHU2Q0U4XHU1MTY1XHU2NUY2XHU0RjIwXHVGRjA5XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2M0E1XHU1MTY1XHU3RUQzXHU2NzlDXHU0RTBFXHU0RTAwXHU1M0U1XHU4QkREXHU4QkY0XHU2NjBFXHUzMDAyXHJcbiAgICovXHJcbiAgYXN5bmMgZnVuY3Rpb24gc25vd2x1bWFBdHRhY2gocGlkPzogbnVtYmVyKTogUHJvbWlzZTx7IG9rOiBib29sZWFuOyBtZXNzYWdlOiBzdHJpbmcgfT4ge1xyXG4gICAgY29uc3QgcmVzdWx0ID0gYXdhaXQgc25vd2x1bWEuYXR0YWNoQm90KHBpZClcclxuICAgIHJldHVybiB7IG9rOiByZXN1bHQub2ssIG1lc3NhZ2U6IHJlc3VsdC5tZXNzYWdlIH1cclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NjRBNFx1OTUwMFx1NjdEMFx1NEUyQVx1OEZEQlx1N0EwQlx1NzY4NFx1NkNFOFx1NTE2NVx1MzAwMlxyXG4gICAqIEBwYXJhbSBwaWQgXHU2MzA3XHU1QjlBXHU4RkRCXHU3QTBCXHU1M0Y3XHVGRjFCXHU0RTBEXHU0RjIwXHU2NUY2XHU2NEE0XHU5NTAwXHU2NzAwXHU4RkQxXHU0RTAwXHU2QjIxXHU2Q0U4XHU1MTY1XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NEE0XHU5NTAwXHU3RUQzXHU2NzlDXHU0RTBFXHU0RTAwXHU1M0U1XHU4QkREXHU4QkY0XHU2NjBFXHUzMDAyXHJcbiAgICovXHJcbiAgYXN5bmMgZnVuY3Rpb24gc25vd2x1bWFVbmxvYWQocGlkPzogbnVtYmVyKTogUHJvbWlzZTx7IG9rOiBib29sZWFuOyBtZXNzYWdlOiBzdHJpbmcgfT4ge1xyXG4gICAgcmV0dXJuIHNub3dsdW1hLnVubG9hZExhc3QocGlkKVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU4QkZCIFFRIFx1OEZEQlx1N0EwQlx1NTIxN1x1ODg2OFx1RkYwOFx1OTc2Mlx1Njc3Rlx1MzAwQ1x1NzcwQlx1NzcwQlx1NjcwOVx1NTRFQVx1NEU5QiBRUSBcdThGREJcdTdBMEJcdTMwMERcdUZGMDlcdTMwMDJcclxuICAgKiBcdThCQTRcdTRFMERcdTUxRkFcdTUzRjdcdTc2ODRcdThGREJcdTdBMEJcdTRGMUFcdThCQTkgU25vd0x1bWEgXHU5MUNEXHU2NUIwXHU2M0EyXHU2RDRCXHU0RTAwXHU2QjIxXHU4RDI2XHU1M0Y3XHVGRjFBXHU1QjgzXHU3Njg0XHU4RDI2XHU1M0Y3XHU3RjEzXHU1QjU4XHU1M0VBXHU1NzI4XHUzMDBDXHU4MTBGXHUzMDBEXHU2NUY2XHU1MjM3XHU2NUIwXHVGRjBDXHJcbiAgICogXHU5MDAwXHU1MUZBXHU1MThEXHU3NjdCXHU1RjU1XHU1NDBFXHU1M0VGXHU4MEZEXHU0RTAwXHU3NkY0XHU4RkQ0XHU1NkRFXHU2NUU3XHU3Njg0IG51bGxcdUZGMENcdTUxNDlcdTk3NjBcdThCRkJcdTUyMTdcdTg4NjhcdTdFQTBcdTZCNjNcdTRFMERcdThGQzdcdTY3NjVcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdThGREJcdTdBMEJcdTUyMTdcdTg4NjhcdUZGMUJcdTYzQTdcdTUyMzZcdTUzRjBcdTc2N0JcdTRFMERcdTRFMEFcdTY1RjYgb2s9ZmFsc2UgKyBcdTUzOUZcdTU2RTBcdTMwMDJcclxuICAgKi9cclxuICBhc3luYyBmdW5jdGlvbiBzbm93bHVtYVByb2Nlc3NlcygpOiBQcm9taXNlPHsgb2s6IGJvb2xlYW47IG1lc3NhZ2U/OiBzdHJpbmc7IGxpc3Q6IFNub3dMdW1hUHJvY2Vzc1tdIH0+IHtcclxuICAgIHRyeSB7XHJcbiAgICAgIGNvbnN0IGxpc3QgPSBhd2FpdCBzbm93bHVtYS5wcm9jZXNzZXMoKVxyXG4gICAgICBjb25zdCByZWZyZXNoZWQgPSBhd2FpdCBQcm9taXNlLmFsbChcclxuICAgICAgICBsaXN0Lm1hcChhc3luYyAoaXRlbSkgPT4ge1xyXG4gICAgICAgICAgbG9nLmluZm8oYFx1OEZEQlx1N0EwQiAke2l0ZW0ucGlkfSBcdTc2ODRcdThEMjZcdTUzRjcgIHVpbjogJHtpdGVtLnVpbn1gKVxyXG4gICAgICAgICAgaWYgKGl0ZW0udWluKSByZXR1cm4gaXRlbVxyXG4gICAgICAgICAgdHJ5IHtcclxuICAgICAgICAgICAgcmV0dXJuIChhd2FpdCBzbm93bHVtYS5yZWZyZXNoUHJvY2VzcyhpdGVtLnBpZCkpID8/IGl0ZW1cclxuICAgICAgICAgIH0gY2F0Y2gge1xyXG4gICAgICAgICAgICAvLyBcdTUzNTVcdTRFMkFcdThGREJcdTdBMEJcdTUyMzdcdTY1QjBcdTU5MzFcdThEMjVcdTRFMERcdTVGNzFcdTU0Q0RcdTY1NzRcdTVGMjBcdTUyMTdcdTg4NjhcdUZGMUFcdTRGRERcdTc1NTlcdTUzOUZcdTY4MzdcdUZGMENcdTRFM0JcdTRFQkFcdThGRDhcdTgwRkRcdTc3MEJcdTUyMzBcdTUxNzZcdTRFRDZcdThGREJcdTdBMEJcclxuICAgICAgICAgICAgcmV0dXJuIGl0ZW1cclxuICAgICAgICAgIH1cclxuICAgICAgICB9KSxcclxuICAgICAgKVxyXG4gICAgICByZXR1cm4ge1xyXG4gICAgICAgIG9rOiB0cnVlLFxyXG4gICAgICAgIGxpc3Q6IHJlZnJlc2hlZCxcclxuICAgICAgICBtZXNzYWdlOiByZWZyZXNoZWQubGVuZ3RoID8gJycgOiAnU25vd0x1bWEgXHU4RkQ4XHU2Q0ExXHU3NzBCXHU1MjMwIFFRIFx1OEZEQlx1N0EwQlx1RkYxQVx1NTE0OFx1NjI4QVx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1OTBBM1x1NEUyQSBRUSBcdTYyNTNcdTVGMDAnLFxyXG4gICAgICB9XHJcbiAgICB9IGNhdGNoIChlcnJvcikge1xyXG4gICAgICByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6IGRlc2NyaWJlUHJvY2Vzc0xpc3RFcnJvcihlcnJvciksIGxpc3Q6IFtdIH1cclxuICAgIH1cclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1OEJBOVx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1N0VEOVx1N0JBMVx1NzQwNlx1NTQ1OFx1NTNEMVx1NEUwMFx1Njc2MVx1ODFFQVx1NkQ0Qlx1NkQ4OFx1NjA2Rlx1RkYxQVx1NTE0OFx1Nzg2RVx1OEJBNFx1OTE0RFx1N0Y2RVx1NTQ4QyBTbm93THVtYSBcdTkwRkRcdTU3MjhcdTRGNERcdUZGMENcdTUxOERcdThENzAgT25lQm90IEhUVFBcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTUzRDFcdTkwMDFcdTdFRDNcdTY3OUNcdTRFMEVcdTRFMDBcdTUzRTVcdThCRERcdThCRjRcdTY2MEVcdTMwMDJcclxuICAgKi9cclxuICBhc3luYyBmdW5jdGlvbiBzbm93bHVtYVRlc3RTZW5kKCk6IFByb21pc2U8eyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nIH0+IHtcclxuICAgIGNvbnN0IGJvdCA9IGNmZy5ib3RRUS50cmltKClcclxuICAgIGNvbnN0IG93bmVyID0gY2ZnLnVzZXJRUS50cmltKClcclxuICAgIGlmICghL15cXGR7NSwxMX0kLy50ZXN0KGJvdCkpIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogJ1x1NjczQVx1NTY2OFx1NEVCQSBRUSBcdTUzRjdcdTg5ODEgNX4xMSBcdTRGNERcdTdFQUZcdTY1NzBcdTVCNTcnIH1cclxuICAgIGlmICghL15cXGR7NSwxMX0kLy50ZXN0KG93bmVyKSkgcmV0dXJuIHsgb2s6IGZhbHNlLCBtZXNzYWdlOiAnXHU3QkExXHU3NDA2XHU1NDU4IFFRIFx1NTNGN1x1ODk4MSA1fjExIFx1NEY0RFx1N0VBRlx1NjU3MFx1NUI1NycgfVxyXG4gICAgaWYgKGJvdCA9PT0gb3duZXIpIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogJ1x1N0JBMVx1NzQwNlx1NTQ1OCBRUSBcdTUzRjdcdTU0OENcdTY3M0FcdTU2NjhcdTRFQkEgUVEgXHU1M0Y3XHU0RTBEXHU4MEZEXHU3NkY4XHU1NDBDJyB9XHJcbiAgICBjb25zdCBpbnN0OiBJbnN0YWxsSW5mbyA9IGRldGVjdEluc3RhbGwoY2ZnLnNub3dsdW1hLmRpcilcclxuICAgIGlmICghaW5zdC5pbnN0YWxsZWQpIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogaW5zdC5yZWFzb24gfVxyXG4gICAgaWYgKCEoYXdhaXQgc25vd2x1bWEucnVubmluZygpKSkgcmV0dXJuIHsgb2s6IGZhbHNlLCBtZXNzYWdlOiAnU25vd0x1bWEgXHU2Q0ExXHU1NzI4XHU4RkQwXHU4ODRDXHVGRjFBXHU1MTQ4XHU2MjhBXHU1QjgzXHU1NDJGXHU1MkE4XHU4RDc3XHU2NzY1JyB9XHJcbiAgICBjb25zdCByZXN1bHQgPSBhd2FpdCBzZW5kUHJpdmF0ZU1lc3NhZ2UoXHJcbiAgICAgIHNub3dsdW1hRW5kcG9pbnQoKSxcclxuICAgICAgb3duZXIsXHJcbiAgICAgICdcdTMwMTBMdW1hIFx1ODFFQVx1NkQ0Qlx1MzAxMVx1NjUzNlx1NTIzMFx1OEZEOVx1Njc2MVx1NkQ4OFx1NjA2Rlx1OEJGNFx1NjYwRVx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1NURGMlx1N0VDRlx1ODBGRFx1NkI2M1x1NUUzOFx1NTNEMVx1NkQ4OFx1NjA2Rlx1NEU4Nlx1MzAwMicsXHJcbiAgICAgIHsgbG9nIH0sXHJcbiAgICApXHJcbiAgICBpZiAocmVzdWx0Lm9rKSBsb2cuaW5mbygnXHU4MUVBXHU2RDRCXHU2RDg4XHU2MDZGXHU1REYyXHU1M0QxXHU1MjMwXHU3QkExXHU3NDA2XHU1NDU4IFFRJylcclxuICAgIGVsc2UgbG9nLndhcm4oYFx1ODFFQVx1NkQ0Qlx1NkQ4OFx1NjA2Rlx1NkNBMVx1NTNEMVx1NTFGQVx1NTNCQlx1RkYxQSR7cmVzdWx0Lm1lc3NhZ2V9YClcclxuICAgIHJldHVybiByZXN1bHRcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1OTFDRFx1N0Y2RVx1NjNBN1x1NTIzNlx1NTNGMFx1NUJDNlx1NzgwMVx1RkYxQVx1NTA1QyBTbm93THVtYSBcdTIxOTIgXHU1MjIwXHU2NUU3XHU1MUVEXHU2MzZFIFx1MjE5MiBcdTc1MjhcdTYzRDJcdTRFRjZcdTc1MUZcdTYyMTBcdTc2ODRcdTY1QjBcdTVCQzZcdTc4MDFcdTkxQ0RcdTU0MkZcdTMwMDJcclxuICAgKiBcdTc1MjhcdTRFOEVcdTMwMENcdTRFNEJcdTUyNERcdTYyNEJcdTUyQThcdThCQkVcdThGQzdcdTVCQzZcdTc4MDFcdUZGMENcdTYzRDJcdTRFRjZcdTc2N0JcdTRFMERcdTRFMEFcdTMwMERcdTc2ODRcdTYwQzVcdTUxQjVcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTdFRDNcdTY3OUNcdTRFMEVcdTRFMDBcdTUzRTVcdThCRERcdThCRjRcdTY2MEVcdTMwMDJcclxuICAgKi9cclxuICBhc3luYyBmdW5jdGlvbiBzbm93bHVtYVJlc2V0UGFzc3dvcmQoKTogUHJvbWlzZTx7IG9rOiBib29sZWFuOyBtZXNzYWdlOiBzdHJpbmcgfT4ge1xyXG4gICAgY29uc3QgcmVzdWx0ID0gYXdhaXQgc25vd2x1bWEucmVzZXRQYXNzd29yZCgpXHJcbiAgICBzbm93bHVtYVJ1bm5pbmcgPSByZXN1bHQub2sgfHwgKGF3YWl0IHNub3dsdW1hLnJ1bm5pbmcoKSlcclxuICAgIHJldHVybiByZXN1bHRcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NTcyOFx1N0NGQlx1N0VERlx1NjU4N1x1NEVGNlx1N0JBMVx1NzQwNlx1NTY2OFx1OTFDQ1x1NjI1M1x1NUYwMFx1NjVFNVx1NUZEN1x1NjU4N1x1NEVGNlx1NTkzOVx1RkYwOFx1NEUwRFx1NUI1OFx1NTcyOFx1NUMzMVx1NTE0OFx1NUVGQVx1NTFGQVx1Njc2NVx1RkYwOVx1MzAwMlxyXG4gICAqIFx1NEUwRFx1ODBGRFx1NUUyNiB3aW5kb3dzSGlkZVx1RkYxQU5vZGUgXHU0RjFBXHU2MjhBXHU1QjgzXHU3RkZCXHU4QkQxXHU2MjEwIFNUQVJUVVBJTkZPIFx1NzY4NCBTV19ISURFXHVGRjBDXHU4RDQ0XHU2RTkwXHU3QkExXHU3NDA2XHU1NjY4XHU3QTk3XHU1M0UzXHU0RjFBXHU4RERGXHU3NzQwXHU4OEFCXHU5NjkwXHU4NUNGXHVGRjA4XHU2MjUzXHU1RjAwXHU1Mzc0XHU3NzBCXHU0RTBEXHU4OUMxXHVGRjA5XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU3RUQzXHU2NzlDXHU0RTBFXHU2NTg3XHU0RUY2XHU1OTM5XHU4REVGXHU1Rjg0XHUzMDAyXHJcbiAgICovXHJcbiAgYXN5bmMgZnVuY3Rpb24gb3BlbkxvZ3NEaXIoKTogUHJvbWlzZTx7IG9rOiBib29sZWFuOyBtZXNzYWdlOiBzdHJpbmcgfT4ge1xyXG4gICAgY29uc3QgZGlyID0gZW5zdXJlRGlyKGRhdGFEaXIoJ2xvZ3MnKSlcclxuICAgIHJldHVybiBuZXcgUHJvbWlzZSgocmVzb2x2ZSkgPT4ge1xyXG4gICAgICBjb25zdCBjaGlsZCA9IHNwYXduKCdleHBsb3Jlci5leGUnLCBbZGlyXSwgeyBkZXRhY2hlZDogdHJ1ZSwgc3RkaW86ICdpZ25vcmUnIH0pXHJcbiAgICAgIGNoaWxkLm9uY2UoJ2Vycm9yJywgKGVycm9yOiBFcnJvcikgPT4ge1xyXG4gICAgICAgIGxvZy53YXJuKGBcdTYyNTNcdTVGMDBcdTY1RTVcdTVGRDdcdTY1ODdcdTRFRjZcdTU5MzlcdTU5MzFcdThEMjVcdUZGMUEke2Vycm9yLm1lc3NhZ2V9YClcclxuICAgICAgICByZXNvbHZlKHsgb2s6IGZhbHNlLCBtZXNzYWdlOiBgXHU2MjUzXHU0RTBEXHU1RjAwXHU2NUU1XHU1RkQ3XHU2NTg3XHU0RUY2XHU1OTM5XHVGRjFBJHtlcnJvci5tZXNzYWdlfWAgfSlcclxuICAgICAgfSlcclxuICAgICAgY2hpbGQub25jZSgnc3Bhd24nLCAoKSA9PiB7XHJcbiAgICAgICAgY2hpbGQudW5yZWYoKVxyXG4gICAgICAgIHJlc29sdmUoeyBvazogdHJ1ZSwgbWVzc2FnZTogYFx1NjVFNVx1NUZEN1x1NjU4N1x1NEVGNlx1NTkzOVx1NzZFRVx1NUY1NVx1RkYxQSR7ZGlyfWAgfSlcclxuICAgICAgfSlcclxuICAgIH0pXHJcbiAgfVxyXG5cclxuICByZXR1cm4ge1xyXG4gICAgLyoqXHJcbiAgICAgKiBcdTYzRDJcdTRFRjZcdTg4QzVcdThGN0RcdTY1RjZcdThDMDNcdTc1MjhcdUZGMUFcdTUxNDhcdTYzMDlcdTk3MDBcdTYyQzlcdThENzcgU25vd0x1bWFcdUZGMENcdTUxOERcdTYzMDlcdTk3MDBcdTgxRUFcdTUyQThcdTYzQTVcdTUxNjVcdTUyQTlcdTYyNEJcdTUzRjdcdTMwMDJcclxuICAgICAqIEByZXR1cm5zIFx1NEUyNFx1OTg3OVx1OTBGRFx1NUMzRFx1NTI5Qlx1NTA1QVx1NUI4Q1x1RkYwOFx1NjIxNlx1NTkzMVx1OEQyNVx1OEJCMFx1NjVFNVx1NUZEN1x1RkYwOVx1NTQwRSByZXNvbHZlXHUzMDAyXHJcbiAgICAgKi9cclxuICAgIHN0YXJ0KCk6IFByb21pc2U8dm9pZD4ge1xyXG4gICAgICByZXR1cm4gKGFzeW5jICgpID0+IHtcclxuICAgICAgICBpZiAoY2ZnLnNub3dsdW1hLmF1dG9TdGFydCkgYXdhaXQgYXV0b1N0YXJ0U25vd0x1bWEoKVxyXG4gICAgICAgIGlmIChjZmcuYXV0b0F0dGFjaCkgYXdhaXQgYXV0b0F0dGFjaEJvdCgpXHJcbiAgICAgIH0pKCkuY2F0Y2goKGVycm9yOiB1bmtub3duKSA9PiB7XHJcbiAgICAgICAgbG9nLndhcm4oJ1x1ODFFQVx1NTJBOFx1NTQyRlx1NTJBOCAvIFx1ODFFQVx1NTJBOFx1NjNBNVx1NTE2NVx1NTFGQVx1OTUxOVx1RkYxQScsIChlcnJvciBhcyBFcnJvcikubWVzc2FnZSlcclxuICAgICAgfSlcclxuICAgIH0sXHJcbiAgICBzdG9wKCk6IHZvaWQge1xyXG4gICAgICBzbm93bHVtYS5kaXNwb3NlKClcclxuICAgIH0sXHJcbiAgICBzdGF0dXMsXHJcbiAgICBjb25maWcoKTogeyBvazogdHJ1ZTsgY29uZmlnOiBMdW1hQ29uZmlnOyBjb25maWdGaWxlOiBzdHJpbmcgfSB7XHJcbiAgICAgIHJldHVybiB7IG9rOiB0cnVlLCBjb25maWc6IGNmZywgY29uZmlnRmlsZTogY29uZmlnRmlsZSgpIH1cclxuICAgIH0sXHJcbiAgICBzYXZlKHBhdGNoOiB1bmtub3duKTogeyBvazogdHJ1ZTsgY29uZmlnOiBMdW1hQ29uZmlnOyBzdGF0dXM6IFBhbmVsU3RhdHVzIH0ge1xyXG4gICAgICBjb25zdCBiZWZvcmUgPSBjZmdcclxuICAgICAgY2ZnID0gc2F2ZUNvbmZpZyhtZXJnZUNvbmZpZyhjZmcsIHBhdGNoKSlcclxuICAgICAgc3luY1NlY3JldHMoKVxyXG4gICAgICBjb25zdCBjaGFuZ2VzID0gZGVzY3JpYmVDb25maWdDaGFuZ2VzKGJlZm9yZSwgY2ZnKVxyXG4gICAgICBsb2cuaW5mbyhjaGFuZ2VzID8gYFx1OTE0RFx1N0Y2RVx1NURGMlx1NEZERFx1NUI1OFx1RkYxQSR7Y2hhbmdlc31gIDogJ1x1OTE0RFx1N0Y2RVx1NURGMlx1NEZERFx1NUI1OFx1RkYxQVx1NkNBMVx1NjcwOVx1NTNEOFx1NTMxNicpXHJcbiAgICAgIHJldHVybiB7IG9rOiB0cnVlLCBjb25maWc6IGNmZywgc3RhdHVzOiBzdGF0dXMoKSB9XHJcbiAgICB9LFxyXG4gICAgbG9ncyhsaW1pdCA9IDIwMCk6IHsgb2s6IHRydWU7IGxvZ3M6IExvZ0VudHJ5W10gfSB7XHJcbiAgICAgIHJldHVybiB7IG9rOiB0cnVlLCBsb2dzOiBsb2dnZXIucmVjZW50KGxpbWl0KSB9XHJcbiAgICB9LFxyXG4gICAgcmVzZXQoKTogeyBvazogdHJ1ZTsgY29uZmlnOiBMdW1hQ29uZmlnOyBzdGF0dXM6IFBhbmVsU3RhdHVzIH0ge1xyXG4gICAgICAvLyBcdTUxNDhcdTZFMDVcdTRGMUFcdThCRERcdTdGMTNcdTVCNThcdUZGMENcdTkwN0ZcdTUxNERcdTkxQ0RcdTdGNkVcdTU0MEVcdThGRDhcdTY2M0VcdTc5M0FcdTY1RTdcdTc2ODRcdTYzQTVcdTUxNjVcdTdFRDNcdThCQkEgLyBcdTY2MzVcdTc5RjAgLyBcdTc2N0JcdTVGNTUgdG9rZW5cclxuICAgICAgc25vd2x1bWEucmVzZXQoKVxyXG4gICAgICBzbm93bHVtYVJ1bm5pbmcgPSBmYWxzZVxyXG4gICAgICB0cnkge1xyXG4gICAgICAgIHJtU3luYyhkYXRhRGlyKCksIHsgcmVjdXJzaXZlOiB0cnVlLCBmb3JjZTogdHJ1ZSB9KVxyXG4gICAgICB9IGNhdGNoIChlcnJvcikge1xyXG4gICAgICAgIGxvZy53YXJuKGBcdTUyMjBcdTk2NjRcdTYzRDJcdTRFRjZcdTY1NzBcdTYzNkVcdTc2RUVcdTVGNTVcdTU5MzFcdThEMjVcdUZGMUEkeyhlcnJvciBhcyBFcnJvcikubWVzc2FnZX1gKVxyXG4gICAgICB9XHJcbiAgICAgIGxvZ2dlci5jbGVhcigpXHJcbiAgICAgIGNmZyA9IGxvYWRDb25maWcoKVxyXG4gICAgICBsb2cuaW5mbygnXHU1REYyXHU2RTA1XHU3QTdBXHU2M0QyXHU0RUY2XHU2NTcwXHU2MzZFXHVGRjFBXHU5MTREXHU3RjZFXHU1NDhDXHU2NUU1XHU1RkQ3XHU1NkRFXHU1MjMwXHU1MjFEXHU1OUNCXHU3MkI2XHU2MDAxJylcclxuICAgICAgcmV0dXJuIHsgb2s6IHRydWUsIGNvbmZpZzogY2ZnLCBzdGF0dXM6IHN0YXR1cygpIH1cclxuICAgIH0sXHJcbiAgICBvcGVuTG9nc0RpcixcclxuICAgIGNoZWNrRGlyKGRpcjogc3RyaW5nKTogeyBvazogdHJ1ZTsgaW5zdGFsbGVkOiBib29sZWFuOyByZWFzb246IHN0cmluZzsgdmVyc2lvbjogc3RyaW5nIH0ge1xyXG4gICAgICBjb25zdCBpbnN0OiBJbnN0YWxsSW5mbyA9IGRldGVjdEluc3RhbGwodHlwZW9mIGRpciA9PT0gJ3N0cmluZycgPyBkaXIgOiAnJylcclxuICAgICAgcmV0dXJuIHsgb2s6IHRydWUsIGluc3RhbGxlZDogaW5zdC5pbnN0YWxsZWQsIHJlYXNvbjogaW5zdC5yZWFzb24sIHZlcnNpb246IGluc3QudmVyc2lvbiB9XHJcbiAgICB9LFxyXG4gICAgc25vd2x1bWFTdGFydCxcclxuICAgIHNub3dsdW1hQXR0YWNoLFxyXG4gICAgc25vd2x1bWFVbmxvYWQsXHJcbiAgICBzbm93bHVtYVByb2Nlc3NlcyxcclxuICAgIHNub3dsdW1hVGVzdFNlbmQsXHJcbiAgICBzbm93bHVtYVJlc2V0UGFzc3dvcmQsXHJcbiAgICBzbm93bHVtYVBhc3N3b3JkKCk6IHsgb2s6IHRydWU7IHBhc3N3b3JkOiBzdHJpbmc7IGF1dG86IGJvb2xlYW4gfSB7XHJcbiAgICAgIHJldHVybiB7IG9rOiB0cnVlLCBwYXNzd29yZDogc25vd2x1bWEucGFzc3dvcmQoKSwgYXV0bzogY2ZnLnNub3dsdW1hLnBhc3N3b3JkQXV0byB9XHJcbiAgICB9LFxyXG4gICAgZW5kcG9pbnQoKTogRGV0ZWN0ZWRFbmRwb2ludCB7XHJcbiAgICAgIHJldHVybiBzbm93bHVtYUVuZHBvaW50KClcclxuICAgIH0sXHJcbiAgfVxyXG59XHJcbiIsICIvLyBMdW1hIFx1MDBCNyBcdTkxNERcdTdGNkVcdThCRkJcdTUxOTlcdUZGMUFcdTlFRDhcdThCQTRcdTUwM0NcdTMwMDFcdTdDN0JcdTU3OEJcdTY1MzZcdTdBODRcdTMwMDFcdTU0MDhcdTVFNzZcdTk3NjJcdTY3N0ZcdTYzRDBcdTRFQTRcdTc2ODRcdTg4NjVcdTRFMDFcdTMwMDJcclxuLy9cclxuLy8gXHU0RTBEXHU1MDVBIHpvZFx1RkYxQVx1NUI1N1x1NkJCNVx1NUMzMVx1OTBBM1x1NEU0OFx1NTFFMFx1NEUyQVx1RkYwQ1x1NjI0Qlx1NTE5OVx1NjUzNlx1N0E4NFx1NTFGRFx1NjU3MFx1NURGMlx1N0VDRlx1NTkxRlx1NzUyOFx1RkYwQ1x1NEU1Rlx1OTA3Rlx1NTE0RFx1NUYxNVx1NTE2NVx1OEZEMFx1ODg0Q1x1NjVGNlx1NEY5RFx1OEQ1Nlx1MzAwMlxyXG4vLyBcdTkxNERcdTdGNkVcdTg0M0RcdTU3Mjggfi8uZHNoL3BsdWdpbnMtZGF0YS9sdW1hL2NvbmZpZy5qc29uXHVGRjBDXHU5NzYyXHU2NzdGXHU1M0VGXHU0RUU1XHU5MDFBXHU4RkM3IC9sdW1hL2FwaS9jb25maWcgXHU2NTM5XHUzMDAyXHJcblxyXG5pbXBvcnQgeyBjb25maWdGaWxlLCByZWFkSnNvbiwgd3JpdGVKc29uIH0gZnJvbSAnLi9zdG9yZS5qcydcclxuXHJcbi8qKiBTbm93THVtYSBcdTc2RjhcdTUxNzNcdTc2ODRcdTkxNERcdTdGNkVcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBTbm93THVtYUNvbmZpZyB7XHJcbiAgLyoqIFx1NEUzQlx1NEVCQVx1ODFFQVx1NURGMVx1ODlFM1x1NTM4Qlx1NTFGQVx1Njc2NVx1NzY4NCBTbm93THVtYSBcdTc2RUVcdTVGNTVcdUZGMUJcdTdBN0EgPSBcdThGRDhcdTZDQTFcdTU4NkJcdTMwMDIgKi9cclxuICBkaXI6IHN0cmluZ1xyXG4gIC8qKiBcdTYzRDJcdTRFRjZcdTg4QzVcdThGN0RcdUZGMDg9IFx1NTQyRlx1NTJBOCBEU0hcdUZGMDlcdTY1RjZcdTk4N0FcdTYyNEJcdTU0MkZcdTUyQTggU25vd0x1bWFcdUZGMUJcdTk3NjJcdTY3N0ZcdTRFMEFcdTc2ODRcdTVGMDBcdTUxNzNcdUZGMENcdTlFRDhcdThCQTRcdTUxNzNcdTMwMDIgKi9cclxuICBhdXRvU3RhcnQ6IGJvb2xlYW5cclxuICAvKiogU25vd0x1bWEgXHU2M0E3XHU1MjM2XHU1M0YwXHVGRjA4V2ViVUlcdUZGMDlcdTdBRUZcdTUzRTNcdUZGMUFcdThDMDNcdTVCODNcdTc2ODRcdTdCQTFcdTc0MDZcdTYzQTVcdTUzRTNcdTg5ODFcdTc1MjhcdUZGMENcdTlFRDhcdThCQTQgNTA5OVx1MzAwMiAqL1xyXG4gIHdlYnVpUG9ydDogbnVtYmVyXHJcbiAgLyoqIFx1NjNBN1x1NTIzNlx1NTNGMFx1NUJDNlx1NzgwMVx1RkYxQVx1NjNEMlx1NEVGNlx1ODFFQVx1NTJBOFx1NzUxRlx1NjIxMFx1NUU3Nlx1NEZERFx1NUI1OFx1RkYwQ1x1NzUyOFx1Njc2NVx1NzY3Qlx1NUY1NVx1NUI4M1x1NzY4NFx1N0JBMVx1NzQwNlx1NjNBNVx1NTNFM1x1RkYwOFx1NjNBNVx1NTE2NVx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1MzAwMVx1NTQwQ1x1NjEwRlx1NTM0Rlx1OEJBRVx1RkYwOVx1MzAwMiAqL1xyXG4gIHdlYnVpUGFzc3dvcmQ6IHN0cmluZ1xyXG4gIC8qKiBcdTVCQzZcdTc4MDFcdTY2MkZcdTYzRDJcdTRFRjZcdTgxRUFcdTUyQThcdTc1MUZcdTYyMTBcdTc2ODRcdUZGMDhcdTk3NjJcdTY3N0ZcdTUzRUZcdTRFRTVcdTY2M0VcdTc5M0FcdTUxRkFcdTY3NjVcdUZGMENcdTRFM0JcdTRFQkFcdTgxRUFcdTVERjFcdThCQkVcdTc2ODRcdTUyMTlcdTY2M0VcdTc5M0FcdTRFM0FcdTdBN0FcdUZGMDlcdTMwMDIgKi9cclxuICBwYXNzd29yZEF1dG86IGJvb2xlYW5cclxufVxyXG5cclxuLyoqIFx1NjNEMlx1NEVGNlx1NTE2OFx1OTBFOFx1OTE0RFx1N0Y2RVx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIEx1bWFDb25maWcge1xyXG4gIC8qKiBcdTY3M0FcdTU2NjhcdTRFQkEgUVEgXHU1M0Y3XHVGRjFCXHU3NTI4XHU2NzY1XHU1NzI4IFNub3dMdW1hIFx1OTFDQ1x1OEJBNFx1NTFGQVx1OEJFNVx1NkNFOFx1NTE2NVx1NTRFQVx1NEUyQSBRUSBcdThGREJcdTdBMEJcdTMwMDIgKi9cclxuICBib3RRUTogc3RyaW5nXHJcbiAgLyoqIFx1NEUzQlx1NEVCQSBRUSBcdTUzRjdcdUZGMUJcdTY3NDNcdTk2NTBcdTUyMjRcdTY1QURcdTc1MjhcdUZGMENcdTYzRDJcdTRFRjZcdTUzRUFcdTY3MERcdTUyQTFcdThGRDlcdTRFMkFcdTUzRjdcdTMwMDIgKi9cclxuICB1c2VyUVE6IHN0cmluZ1xyXG4gIC8qKiBcdTYzRDJcdTRFRjZcdTg4QzVcdThGN0RcdUZGMDg9IFx1NTQyRlx1NTJBOCBEU0hcdUZGMDlcdTY1RjZcdTc1MjhcdTVERjJcdTRGRERcdTVCNThcdTc2ODRcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTgxRUFcdTUyQThcdTYzQTVcdTUxNjVcdUZGMUJcdTk3NjJcdTY3N0ZcdTVGMDBcdTUxNzNcdUZGMENcdTlFRDhcdThCQTRcdTUxNzNcdTMwMDIgKi9cclxuICBhdXRvQXR0YWNoOiBib29sZWFuXHJcbiAgc25vd2x1bWE6IFNub3dMdW1hQ29uZmlnXHJcbn1cclxuXHJcbi8qKiBcdTlFRDhcdThCQTRcdTkxNERcdTdGNkVcdUZGMUFcdTUxNjhcdTkwRThcdTRFM0FcdTdBN0FcdTMwMDJcdTdBN0FcdTc2RUVcdTVGNTUgPSBcdTZDQTFcdTg4QzUgU25vd0x1bWFcdTMwMDIgKi9cclxuZXhwb3J0IGNvbnN0IERFRkFVTFRfQ09ORklHOiBMdW1hQ29uZmlnID0ge1xyXG4gIGJvdFFROiAnJyxcclxuICB1c2VyUVE6ICcnLFxyXG4gIGF1dG9BdHRhY2g6IGZhbHNlLFxyXG4gIHNub3dsdW1hOiB7IGRpcjogJycsIGF1dG9TdGFydDogZmFsc2UsIHdlYnVpUG9ydDogNTA5OSwgd2VidWlQYXNzd29yZDogJycsIHBhc3N3b3JkQXV0bzogZmFsc2UgfSxcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NjI4QVx1NjcyQVx1NzdFNVx1NTAzQ1x1NjUzNlx1N0E4NFx1NjIxMFx1NUI1N1x1N0IyNlx1NEUzMlx1RkYwOFx1NTNCQlx1NjM4OVx1OTk5Nlx1NUMzRVx1N0E3QVx1NzY3RFx1RkYwOVx1RkYwQ1x1OTc1RVx1NUI1N1x1N0IyNlx1NEUzMlx1NEUwMFx1NUY4Qlx1NUY1M1x1N0E3QVx1MzAwMlxyXG4gKiBAcGFyYW0gdmFsdWUgXHU1OTE2XHU5MEU4XHU0RjIwXHU4RkRCXHU2NzY1XHU3Njg0XHU1MDNDXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NjUzNlx1N0E4NFx1NTQwRVx1NzY4NFx1NUI1N1x1N0IyNlx1NEUzMlx1MzAwMlxyXG4gKi9cclxuZnVuY3Rpb24gYXNTdHJpbmcodmFsdWU6IHVua25vd24pOiBzdHJpbmcge1xyXG4gIHJldHVybiB0eXBlb2YgdmFsdWUgPT09ICdzdHJpbmcnID8gdmFsdWUudHJpbSgpIDogJydcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NjI4QVx1NjcyQVx1NzdFNVx1NTAzQ1x1NjUzNlx1N0E4NFx1NjIxMFx1NUUwM1x1NUMxNFx1RkYwOFx1NTNFQVx1NjcwOVx1NzcxRlx1NkI2M1x1NzY4NCB0cnVlIC8gZmFsc2UgXHU2MjREXHU3Qjk3XHU2NTcwXHVGRjA5XHUzMDAyXHJcbiAqIEBwYXJhbSB2YWx1ZSBcdTU5MTZcdTkwRThcdTRGMjBcdThGREJcdTY3NjVcdTc2ODRcdTUwM0NcdTMwMDJcclxuICogQHBhcmFtIGZhbGxiYWNrIFx1NEUwRFx1NjYyRlx1NUUwM1x1NUMxNFx1NjVGNlx1NzUyOFx1NzY4NFx1OUVEOFx1OEJBNFx1NTAzQ1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTY1MzZcdTdBODRcdTU0MEVcdTc2ODRcdTVFMDNcdTVDMTRcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIGFzQm9vbGVhbih2YWx1ZTogdW5rbm93biwgZmFsbGJhY2s6IGJvb2xlYW4pOiBib29sZWFuIHtcclxuICByZXR1cm4gdHlwZW9mIHZhbHVlID09PSAnYm9vbGVhbicgPyB2YWx1ZSA6IGZhbGxiYWNrXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTYyOEFcdTY3MkFcdTc3RTVcdTUwM0NcdTY1MzZcdTdBODRcdTYyMTBcdTU0MDhcdTZDRDVcdTdBRUZcdTUzRTNcdTUzRjdcdUZGMDgxXHUyMDEzNjU1MzVcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIHZhbHVlIFx1NTkxNlx1OTBFOFx1NEYyMFx1OEZEQlx1Njc2NVx1NzY4NFx1NTAzQ1x1RkYwOFx1NjU3MFx1NUI1N1x1NjIxNlx1NjU3MFx1NUI1N1x1NUI1N1x1N0IyNlx1NEUzMlx1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gZmFsbGJhY2sgXHU0RTBEXHU1NDA4XHU2Q0Q1XHU2NUY2XHU3NTI4XHU3Njg0XHU5RUQ4XHU4QkE0XHU3QUVGXHU1M0UzXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NjUzNlx1N0E4NFx1NTQwRVx1NzY4NFx1N0FFRlx1NTNFM1x1MzAwMlxyXG4gKi9cclxuZnVuY3Rpb24gYXNQb3J0KHZhbHVlOiB1bmtub3duLCBmYWxsYmFjazogbnVtYmVyKTogbnVtYmVyIHtcclxuICBjb25zdCBwYXJzZWQgPSB0eXBlb2YgdmFsdWUgPT09ICdudW1iZXInID8gdmFsdWUgOiB0eXBlb2YgdmFsdWUgPT09ICdzdHJpbmcnID8gTnVtYmVyKHZhbHVlKSA6IE51bWJlci5OYU5cclxuICByZXR1cm4gTnVtYmVyLmlzSW50ZWdlcihwYXJzZWQpICYmIHBhcnNlZCA+IDAgJiYgcGFyc2VkIDwgNjU1MzYgPyBwYXJzZWQgOiBmYWxsYmFja1xyXG59XHJcblxyXG4vKipcclxuICogXHU2MjhBXHU1OTE2XHU5MEU4XHU2NTcwXHU2MzZFXHU2NTM2XHU3QTg0XHU2MjEwXHU5MTREXHU3RjZFXHU1QkY5XHU4QzYxXHVGRjBDXHU3RjNBXHU1QjU3XHU2QkI1XHU1ODZCXHU5RUQ4XHU4QkE0XHU1MDNDXHUzMDAyXHJcbiAqIFx1NzUyOFx1NEU4RVx1MzAwQ1x1OEJGQlx1NjU4N1x1NEVGNlx1MzAwRFx1NTQ4Q1x1MzAwQ1x1OEJGQlx1OTc2Mlx1Njc3Rlx1NjNEMFx1NEVBNFx1NzY4NCBKU09OXHUzMDBEXHU0RTI0XHU1OTA0XHUzMDAyXHJcbiAqIEBwYXJhbSByYXcgXHU2NzJBXHU3N0U1XHU3RUQzXHU2Nzg0XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NUI4Q1x1NjU3NFx1OTE0RFx1N0Y2RVx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIG5vcm1hbGl6ZUNvbmZpZyhyYXc6IHVua25vd24pOiBMdW1hQ29uZmlnIHtcclxuICBjb25zdCBzcmMgPSAocmF3ICYmIHR5cGVvZiByYXcgPT09ICdvYmplY3QnID8gcmF3IDoge30pIGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+XHJcbiAgY29uc3Qgc25vd2x1bWEgPSAoc3JjLnNub3dsdW1hICYmIHR5cGVvZiBzcmMuc25vd2x1bWEgPT09ICdvYmplY3QnID8gc3JjLnNub3dsdW1hIDoge30pIGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+XHJcbiAgY29uc3QgYXV0b1N0YXJ0ID0gYXNCb29sZWFuKHNub3dsdW1hLmF1dG9TdGFydCwgREVGQVVMVF9DT05GSUcuc25vd2x1bWEuYXV0b1N0YXJ0KVxyXG4gIHJldHVybiB7XHJcbiAgICBib3RRUTogYXNTdHJpbmcoc3JjLmJvdFFRKSxcclxuICAgIHVzZXJRUTogYXNTdHJpbmcoc3JjLnVzZXJRUSksXHJcbiAgICAvLyBcdTgxRUFcdTUyQThcdTYzQTVcdTUxNjVcdTRGOURcdThENTYgU25vd0x1bWEgXHU1NzI4XHU4RkQwXHU4ODRDXHVGRjFBXHU2Q0ExXHU1RjAwXHU4MUVBXHU1MkE4XHU1NDJGXHU1MkE4XHU2NUY2XHU4RkQ5XHU0RTJBXHU1RjAwXHU1MTczXHU2Q0ExXHU2NzA5XHU2MTBGXHU0RTQ5XHVGRjBDXHU3RURGXHU0RTAwXHU2NTM2XHU2MjEwIGZhbHNlXHJcbiAgICBhdXRvQXR0YWNoOiBhdXRvU3RhcnQgPyBhc0Jvb2xlYW4oc3JjLmF1dG9BdHRhY2gsIERFRkFVTFRfQ09ORklHLmF1dG9BdHRhY2gpIDogZmFsc2UsXHJcbiAgICBzbm93bHVtYToge1xyXG4gICAgICBkaXI6IGFzU3RyaW5nKHNub3dsdW1hLmRpciksXHJcbiAgICAgIGF1dG9TdGFydCxcclxuICAgICAgd2VidWlQb3J0OiBhc1BvcnQoc25vd2x1bWEud2VidWlQb3J0LCBERUZBVUxUX0NPTkZJRy5zbm93bHVtYS53ZWJ1aVBvcnQpLFxyXG4gICAgICB3ZWJ1aVBhc3N3b3JkOiBhc1N0cmluZyhzbm93bHVtYS53ZWJ1aVBhc3N3b3JkKSxcclxuICAgICAgcGFzc3dvcmRBdXRvOiBhc0Jvb2xlYW4oc25vd2x1bWEucGFzc3dvcmRBdXRvLCBERUZBVUxUX0NPTkZJRy5zbm93bHVtYS5wYXNzd29yZEF1dG8pLFxyXG4gICAgfSxcclxuICB9XHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTc1MjhcdTk3NjJcdTY3N0ZcdTYzRDBcdTRFQTRcdTc2ODRcdTg4NjVcdTRFMDFcdTg5ODZcdTc2RDZcdTczQjBcdTY3MDlcdTkxNERcdTdGNkVcdUZGMUFcdTUzRUFcdThCQTRcdTUxRkFcdTczQjBcdTRFMTRcdTY2MkZcdTVCNTdcdTdCMjZcdTRFMzJcdTc2ODRcdTVCNTdcdTZCQjVcdUZGMENcdTUxNzZcdTRGNTlcdTRGRERcdTYzMDFcdTUzOUZcdTUwM0NcdTMwMDJcclxuICogQHBhcmFtIGJhc2UgXHU3M0IwXHU2NzA5XHU5MTREXHU3RjZFXHUzMDAyXHJcbiAqIEBwYXJhbSBwYXRjaCBcdTk3NjJcdTY3N0ZcdTYzRDBcdTRFQTRcdTc2ODRcdTY3MkFcdTc3RTVcdTdFRDNcdTY3ODRcdTMwMDJcclxuICogQHJldHVybnMgXHU1NDA4XHU1RTc2XHU1NDBFXHU3Njg0XHU2NUIwXHU5MTREXHU3RjZFXHVGRjA4XHU0RTBEXHU1MTk5XHU3NkQ4XHVGRjA5XHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gbWVyZ2VDb25maWcoYmFzZTogTHVtYUNvbmZpZywgcGF0Y2g6IHVua25vd24pOiBMdW1hQ29uZmlnIHtcclxuICBjb25zdCBzcmMgPSAocGF0Y2ggJiYgdHlwZW9mIHBhdGNoID09PSAnb2JqZWN0JyA/IHBhdGNoIDoge30pIGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+XHJcbiAgY29uc3QgcGljayA9IChvYmo6IFJlY29yZDxzdHJpbmcsIHVua25vd24+LCBrZXk6IHN0cmluZywgZmFsbGJhY2s6IHN0cmluZyk6IHN0cmluZyA9PiB7XHJcbiAgICBjb25zdCB2YWx1ZSA9IG9ialtrZXldXHJcbiAgICByZXR1cm4gdHlwZW9mIHZhbHVlID09PSAnc3RyaW5nJyA/IHZhbHVlLnRyaW0oKSA6IGZhbGxiYWNrXHJcbiAgfVxyXG4gIGNvbnN0IHBpY2tCb29sZWFuID0gKG9iajogUmVjb3JkPHN0cmluZywgdW5rbm93bj4sIGtleTogc3RyaW5nLCBmYWxsYmFjazogYm9vbGVhbik6IGJvb2xlYW4gPT4ge1xyXG4gICAgY29uc3QgdmFsdWUgPSBvYmpba2V5XVxyXG4gICAgcmV0dXJuIHR5cGVvZiB2YWx1ZSA9PT0gJ2Jvb2xlYW4nID8gdmFsdWUgOiBmYWxsYmFja1xyXG4gIH1cclxuICBjb25zdCBwaWNrUG9ydCA9IChvYmo6IFJlY29yZDxzdHJpbmcsIHVua25vd24+LCBrZXk6IHN0cmluZywgZmFsbGJhY2s6IG51bWJlcik6IG51bWJlciA9PiB7XHJcbiAgICByZXR1cm4gYXNQb3J0KG9ialtrZXldLCBmYWxsYmFjaylcclxuICB9XHJcbiAgY29uc3Qgc25vd2x1bWEgPSAoc3JjLnNub3dsdW1hICYmIHR5cGVvZiBzcmMuc25vd2x1bWEgPT09ICdvYmplY3QnID8gc3JjLnNub3dsdW1hIDoge30pIGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+XHJcbiAgY29uc3QgYXV0b1N0YXJ0ID0gcGlja0Jvb2xlYW4oc25vd2x1bWEsICdhdXRvU3RhcnQnLCBiYXNlLnNub3dsdW1hLmF1dG9TdGFydClcclxuICByZXR1cm4ge1xyXG4gICAgYm90UVE6IHBpY2soc3JjLCAnYm90UVEnLCBiYXNlLmJvdFFRKSxcclxuICAgIHVzZXJRUTogcGljayhzcmMsICd1c2VyUVEnLCBiYXNlLnVzZXJRUSksXHJcbiAgICAvLyBcdTgxRUFcdTUyQThcdTYzQTVcdTUxNjVcdTRGOURcdThENTYgU25vd0x1bWEgXHU1NzI4XHU4RkQwXHU4ODRDXHVGRjFBXHU2Q0ExXHU1RjAwXHU4MUVBXHU1MkE4XHU1NDJGXHU1MkE4XHU2NUY2XHU4RkQ5XHU0RTJBXHU1RjAwXHU1MTczXHU2Q0ExXHU2NzA5XHU2MTBGXHU0RTQ5XHVGRjBDXHU3RURGXHU0RTAwXHU2NTM2XHU2MjEwIGZhbHNlXHJcbiAgICBhdXRvQXR0YWNoOiBhdXRvU3RhcnQgPyBwaWNrQm9vbGVhbihzcmMsICdhdXRvQXR0YWNoJywgYmFzZS5hdXRvQXR0YWNoKSA6IGZhbHNlLFxyXG4gICAgc25vd2x1bWE6IHtcclxuICAgICAgZGlyOiBwaWNrKHNub3dsdW1hLCAnZGlyJywgYmFzZS5zbm93bHVtYS5kaXIpLFxyXG4gICAgICBhdXRvU3RhcnQsXHJcbiAgICAgIHdlYnVpUG9ydDogcGlja1BvcnQoc25vd2x1bWEsICd3ZWJ1aVBvcnQnLCBiYXNlLnNub3dsdW1hLndlYnVpUG9ydCksXHJcbiAgICAgIHdlYnVpUGFzc3dvcmQ6IHBpY2soc25vd2x1bWEsICd3ZWJ1aVBhc3N3b3JkJywgYmFzZS5zbm93bHVtYS53ZWJ1aVBhc3N3b3JkKSxcclxuICAgICAgcGFzc3dvcmRBdXRvOiBwaWNrQm9vbGVhbihzbm93bHVtYSwgJ3Bhc3N3b3JkQXV0bycsIGJhc2Uuc25vd2x1bWEucGFzc3dvcmRBdXRvKSxcclxuICAgIH0sXHJcbiAgfVxyXG59XHJcblxyXG4vKipcclxuICogXHU4QkZCXHU5MTREXHU3RjZFXHVGRjFBXHU2NTg3XHU0RUY2XHU0RTBEXHU1QjU4XHU1NzI4XHU2MjE2XHU1QjU3XHU2QkI1XHU1NzRGXHU0RTg2XHU5MEZEXHU5MDAwXHU1NkRFXHU5RUQ4XHU4QkE0XHU1MDNDXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NUI4Q1x1NjU3NFx1OTE0RFx1N0Y2RVx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIGxvYWRDb25maWcoKTogTHVtYUNvbmZpZyB7XHJcbiAgcmV0dXJuIG5vcm1hbGl6ZUNvbmZpZyhyZWFkSnNvbjx1bmtub3duPihjb25maWdGaWxlKCksIERFRkFVTFRfQ09ORklHKSlcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NTE5OVx1OTE0RFx1N0Y2RVx1RkYxQVx1NTE0OFx1NjUzNlx1N0E4NFx1NTE4RFx1ODQzRFx1NzZEOFx1RkYwQ1x1NEZERFx1OEJDMVx1NzhDMVx1NzZEOFx1NEUwQVx1NkMzOFx1OEZEQ1x1NjYyRlx1NUI4Q1x1NjU3NFx1N0VEM1x1Njc4NFx1MzAwMlxyXG4gKiBAcGFyYW0gbmV4dCBcdTVGODVcdTRGRERcdTVCNThcdTc2ODRcdTkxNERcdTdGNkVcdUZGMDhcdTUzRUZcdTRFRTVcdTY2MkZcdTRFRkJcdTYxMEZcdTdFRDNcdTY3ODRcdUZGMDlcdTMwMDJcclxuICogQHJldHVybnMgXHU1QjlFXHU5NjQ1XHU1MTk5XHU4RkRCXHU1M0JCXHU3Njg0XHU5MTREXHU3RjZFXHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gc2F2ZUNvbmZpZyhuZXh0OiB1bmtub3duKTogTHVtYUNvbmZpZyB7XHJcbiAgY29uc3QgY29uZmlnID0gbm9ybWFsaXplQ29uZmlnKG5leHQpXHJcbiAgd3JpdGVKc29uKGNvbmZpZ0ZpbGUoKSwgY29uZmlnKVxyXG4gIHJldHVybiBjb25maWdcclxufVxyXG4iLCAiLy8gTHVtYSBcdTAwQjcgT25lQm90IHYxMSBIVFRQIFx1NTJBOFx1NEY1Q1x1RkYxQVx1NzZGNFx1OEZERSBTbm93THVtYSBcdTc2ODQgSFRUUCBcdTYzQTVcdTUzRTNcdTUzRDFcdTZEODhcdTYwNkZcdTMwMDJcclxuLy9cclxuLy8gXHU4RkQ5XHU5MUNDXHU0RTBEXHU1RUZBIFdlYlNvY2tldCBcdThGREVcdTYzQTVcdUZGMDhcdTRFOEJcdTRFRjZcdThCQTJcdTk2MDVcdThGRDhcdTZDQTFcdTkxQ0RcdTUxOTlcdUZGMDlcdUZGMENcdTUzRUFcdTUwNUFcdTMwMENcdThDMDNcdTRFMDBcdTZCMjFcdTUyQThcdTRGNUNcdTMwMDFcdTc3MEJcdThGRDRcdTU2REVcdTUwM0NcdTMwMERcdThGRDlcdTRFMDBcdTRFRjZcdTRFOEJcdTMwMDJcclxuLy8gXHU1NzMwXHU1NzQwXHU0RTBFIHRva2VuIFx1Njc2NVx1ODFFQSBTbm93THVtYSBcdTc2ODRcdTkxNERcdTdGNkVcdUZGMDhcdTg5QzEgc25vd2x1bWEvZGV0ZWN0LnRzIFx1NzY4NCByZWFkT25lQm90RW5kcG9pbnRcdUZGMDlcdTMwMDJcclxuXHJcbmltcG9ydCB0eXBlIHsgTG9nU2luayB9IGZyb20gJy4uL2NvcmUvbG9nZ2VyLmpzJ1xyXG5pbXBvcnQgdHlwZSB7IE9uZUJvdEVuZHBvaW50IH0gZnJvbSAnLi90eXBlcy5qcydcclxuXHJcbi8qKiBcdTRFMDBcdTZCMjFcdTUyQThcdTRGNUNcdThDMDNcdTc1MjhcdTc2ODRcdTdFRDNcdTY3OUNcdUZGMUFcdTdFRDlcdTk3NjJcdTY3N0ZcdTc2ODRcdTRFMDBcdTUzRTVcdThCRERcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBBY3Rpb25SZXN1bHQge1xyXG4gIC8qKiBcdTdGNTFcdTUxNzNcdTY3MDlcdTZDQTFcdTY3MDlcdTYzQTVcdTUzRDdcdThGRDlcdTZCMjFcdTUyQThcdTRGNUNcdTMwMDIgKi9cclxuICBvazogYm9vbGVhblxyXG4gIC8qKiBcdTk3NjJcdTU0MTFcdTRFM0JcdTRFQkFcdTc2ODRcdThCRjRcdTY2MEVcdTMwMDIgKi9cclxuICBtZXNzYWdlOiBzdHJpbmdcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1OEMwM1x1NEUwMFx1NkIyMSBPbmVCb3QgSFRUUCBcdTUyQThcdTRGNUNcdTMwMDJcclxuICogQHBhcmFtIGVuZHBvaW50IFx1N0Y1MVx1NTE3M1x1NTczMFx1NTc0MFx1RkYwOFx1NUZDNVx1OTg3Qlx1NjcwOSBodHRwVXJsXHVGRjA5XHUzMDAyXHJcbiAqIEBwYXJhbSBhY3Rpb24gXHU1MkE4XHU0RjVDXHU1NDBEXHVGRjBDXHU0RjhCXHU1OTgyIHNlbmRfcHJpdmF0ZV9tc2dcdTMwMDJcclxuICogQHBhcmFtIHBheWxvYWQgXHU1MkE4XHU0RjVDXHU1M0MyXHU2NTcwXHUzMDAyXHJcbiAqIEBwYXJhbSB0aW1lb3V0TXMgXHU4RDg1XHU2NUY2XHVGRjA4XHU2QkVCXHU3OUQyXHVGRjA5XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1N0Y1MVx1NTE3M1x1OEZENFx1NTZERVx1NzY4NCBKU09OXHVGRjFCXHU4RkRFXHU0RTBEXHU0RTBBIC8gXHU0RTBEXHU2NjJGIEpTT04gXHU2NUY2XHU2MjlCXHU5NTE5XHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgYXN5bmMgZnVuY3Rpb24gY2FsbEFjdGlvbihcclxuICBlbmRwb2ludDogT25lQm90RW5kcG9pbnQsXHJcbiAgYWN0aW9uOiBzdHJpbmcsXHJcbiAgcGF5bG9hZDogUmVjb3JkPHN0cmluZywgdW5rbm93bj4sXHJcbiAgdGltZW91dE1zOiBudW1iZXIsXHJcbik6IFByb21pc2U8UmVjb3JkPHN0cmluZywgdW5rbm93bj4+IHtcclxuICBjb25zdCBoZWFkZXJzOiBSZWNvcmQ8c3RyaW5nLCBzdHJpbmc+ID0geyAnY29udGVudC10eXBlJzogJ2FwcGxpY2F0aW9uL2pzb24nIH1cclxuICBpZiAoZW5kcG9pbnQuaHR0cFRva2VuKSBoZWFkZXJzLmF1dGhvcml6YXRpb24gPSBgQmVhcmVyICR7ZW5kcG9pbnQuaHR0cFRva2VufWBcclxuICBjb25zdCByZXNwb25zZSA9IGF3YWl0IGZldGNoKGAke2VuZHBvaW50Lmh0dHBVcmwucmVwbGFjZSgvXFwvKyQvLCAnJyl9LyR7YWN0aW9ufWAsIHtcclxuICAgIG1ldGhvZDogJ1BPU1QnLFxyXG4gICAgaGVhZGVycyxcclxuICAgIGJvZHk6IEpTT04uc3RyaW5naWZ5KHBheWxvYWQpLFxyXG4gICAgc2lnbmFsOiBBYm9ydFNpZ25hbC50aW1lb3V0KHRpbWVvdXRNcyksXHJcbiAgfSlcclxuICBjb25zdCB0ZXh0ID0gYXdhaXQgcmVzcG9uc2UudGV4dCgpXHJcbiAgdHJ5IHtcclxuICAgIGNvbnN0IGpzb24gPSBKU09OLnBhcnNlKHRleHQpIGFzIHVua25vd25cclxuICAgIHJldHVybiBqc29uICYmIHR5cGVvZiBqc29uID09PSAnb2JqZWN0JyA/IChqc29uIGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+KSA6IHt9XHJcbiAgfSBjYXRjaCB7XHJcbiAgICB0aHJvdyBuZXcgRXJyb3IoYEhUVFAgJHtyZXNwb25zZS5zdGF0dXN9XHVGRjFBXHU3RjUxXHU1MTczXHU4RkQ0XHU1NkRFXHU3Njg0XHU0RTBEXHU2NjJGIEpTT05gKVxyXG4gIH1cclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NTNENlx1N0Y1MVx1NTE3M1x1NTRDRFx1NUU5NFx1OTFDQ1x1NzY4NFx1NEUwMFx1NTNFNVx1OEJERFx1RkYwOFx1NTkzMVx1OEQyNVx1NjVGNlx1N0VEOVx1NEUzQlx1NEVCQVx1NzcwQlx1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0ganNvbiBcdTdGNTFcdTUxNzNcdTU0Q0RcdTVFOTRcdTMwMDJcclxuICogQHJldHVybnMgXHU4QkY0XHU2NjBFXHU2NTg3XHU1QjU3XHVGRjFCXHU3RjUxXHU1MTczXHU2Q0ExXHU3RUQ5XHU1QzMxXHU3NTI4XHU5MDFBXHU3NTI4XHU2M0FBXHU4RjlFXHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gZmFpbFRleHQoanNvbjogUmVjb3JkPHN0cmluZywgdW5rbm93bj4pOiBzdHJpbmcge1xyXG4gIGNvbnN0IG1lc3NhZ2UgPSB0eXBlb2YganNvbi5tZXNzYWdlID09PSAnc3RyaW5nJyA/IGpzb24ubWVzc2FnZSA6ICcnXHJcbiAgY29uc3Qgd29yZGluZyA9IHR5cGVvZiBqc29uLndvcmRpbmcgPT09ICdzdHJpbmcnID8ganNvbi53b3JkaW5nIDogJydcclxuICByZXR1cm4gbWVzc2FnZSB8fCB3b3JkaW5nIHx8ICdcdTdGNTFcdTUxNzNcdTZDQTFcdTY3MDlcdThCRjRcdTY2MEVcdTUzOUZcdTU2RTAnXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTYyOEFcdTUzOUZcdTU5Q0JcdTk1MTlcdThCRUZcdTYyRkNcdTYyMTBcdTRFMDBcdTg4NENcdTUzRUZcdThCRkJcdTY1ODdcdTY3MkNcdUZGMUFcdTVFMjZcdTk1MTlcdThCRUZcdTdDN0JcdTU3OEJcdTMwMDFcdTZEODhcdTYwNkZcdTU0OEMgY2F1c2VcdUZGMDhmZXRjaCBcdTc2ODRcdTc3MUZcdTVCOUVcdTUzOUZcdTU2RTBcdTg1Q0ZcdTU3MjggY2F1c2UgXHU5MUNDXHVGRjA5XHUzMDAyXHJcbiAqIEBwYXJhbSBlcnJvciBjYXRjaCBcdTUyMzBcdTc2ODRcdTRFRkJcdTYxMEZcdTUwM0NcdTMwMDJcclxuICogQHJldHVybnMgXHU0RTAwXHU4ODRDXHU4QkY0XHU2NjBFXHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gZXJyb3JEZXRhaWwoZXJyb3I6IHVua25vd24pOiBzdHJpbmcge1xyXG4gIGlmICghKGVycm9yIGluc3RhbmNlb2YgRXJyb3IpKSByZXR1cm4gU3RyaW5nKGVycm9yKVxyXG4gIGNvbnN0IGNhdXNlID0gKGVycm9yIGFzIHsgY2F1c2U/OiB1bmtub3duIH0pLmNhdXNlXHJcbiAgY29uc3QgY2F1c2VUZXh0ID0gY2F1c2UgaW5zdGFuY2VvZiBFcnJvciA/IGNhdXNlLm1lc3NhZ2UgOiBjYXVzZSA/IFN0cmluZyhjYXVzZSkgOiAnJ1xyXG4gIHJldHVybiBjYXVzZVRleHQgPyBgJHtlcnJvci5uYW1lfTogJHtlcnJvci5tZXNzYWdlfVx1RkYwOFx1NTM5Rlx1NTZFMFx1RkYxQSR7Y2F1c2VUZXh0fVx1RkYwOWAgOiBgJHtlcnJvci5uYW1lfTogJHtlcnJvci5tZXNzYWdlfWBcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NzUyOFx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1N0VEOVx1NjdEMFx1NEUyQSBRUSBcdTUzRDFcdTRFMDBcdTY3NjFcdTc5QzFcdTgwNEFcdTZEODhcdTYwNkZcdTMwMDJcclxuICogQHBhcmFtIGVuZHBvaW50IFx1N0Y1MVx1NTE3M1x1NTczMFx1NTc0MFx1RkYwOFx1NkNBMVx1NjcwOSBodHRwVXJsIFx1NjVGNlx1NzZGNFx1NjNBNVx1OEZENFx1NTZERVx1NTkzMVx1OEQyNVx1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gdXNlcklkIFx1NjNBNVx1NjUzNlx1ODAwNVx1NzY4NCBRUSBcdTUzRjdcdTMwMDJcclxuICogQHBhcmFtIG1lc3NhZ2UgXHU2RDg4XHU2MDZGXHU2QjYzXHU2NTg3XHVGRjA4XHU3RUFGXHU2NTg3XHU2NzJDXHVGRjA5XHUzMDAyXHJcbiAqIEBwYXJhbSBvcHRpb25zLnRpbWVvdXRNcyBcdThEODVcdTY1RjZcdUZGMDhcdTlFRDhcdThCQTQgNSBcdTc5RDJcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIG9wdGlvbnMubG9nIFx1NjVFNVx1NUZEN1x1NTFGQVx1NTNFM1x1RkYwOFx1NEYyMFx1NEU4Nlx1NUMzMVx1NjI4QVx1OEZERVx1NEUwRFx1NEUwQVx1NzY4NFx1NTM5Rlx1NTlDQlx1OTUxOVx1OEJFRlx1OEJCMFx1OEZEQlx1NTNCQlx1RkYwOVx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTUzRDFcdTkwMDFcdTdFRDNcdTY3OUNcdTRFMEVcdTRFMDBcdTUzRTVcdThCRERcdThCRjRcdTY2MEVcdTMwMDJcclxuICovXHJcbmV4cG9ydCBhc3luYyBmdW5jdGlvbiBzZW5kUHJpdmF0ZU1lc3NhZ2UoXHJcbiAgZW5kcG9pbnQ6IE9uZUJvdEVuZHBvaW50LFxyXG4gIHVzZXJJZDogc3RyaW5nLFxyXG4gIG1lc3NhZ2U6IHN0cmluZyxcclxuICBvcHRpb25zOiB7IHRpbWVvdXRNcz86IG51bWJlcjsgbG9nPzogTG9nU2luayB9ID0ge30sXHJcbik6IFByb21pc2U8QWN0aW9uUmVzdWx0PiB7XHJcbiAgaWYgKCFlbmRwb2ludC5odHRwVXJsKSB7XHJcbiAgICByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6ICdTbm93THVtYSBcdTkxNERcdTdGNkVcdTkxQ0NcdTZDQTFcdThCRkJcdTUyMzAgT25lQm90IEhUVFAgXHU1NzMwXHU1NzQwXHVGRjFBXHU1NzI4IFNub3dMdW1hIFx1NjNBN1x1NTIzNlx1NTNGMFx1OTFDQ1x1N0VEOVx1NUI4M1x1NUYwMFx1NEUwMFx1NEUyQSBIVFRQIFx1NjcwRFx1NTJBMScgfVxyXG4gIH1cclxuICBjb25zdCB1aW4gPSBOdW1iZXIoU3RyaW5nKHVzZXJJZCB8fCAnJykudHJpbSgpKVxyXG4gIGlmICghTnVtYmVyLmlzSW50ZWdlcih1aW4pIHx8IHVpbiA8PSAwKSByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6ICdcdTYzQTVcdTY1MzZcdTZEODhcdTYwNkZcdTc2ODQgUVEgXHU1M0Y3XHU0RTBEXHU1NDA4XHU2Q0Q1JyB9XHJcblxyXG4gIGxldCBqc29uOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPlxyXG4gIHRyeSB7XHJcbiAgICBqc29uID0gYXdhaXQgY2FsbEFjdGlvbihcclxuICAgICAgZW5kcG9pbnQsXHJcbiAgICAgICdzZW5kX3ByaXZhdGVfbXNnJyxcclxuICAgICAgeyB1c2VyX2lkOiB1aW4sIG1lc3NhZ2UsIGF1dG9fZXNjYXBlOiB0cnVlIH0sXHJcbiAgICAgIG9wdGlvbnMudGltZW91dE1zID8/IDUwMDAsXHJcbiAgICApXHJcbiAgfSBjYXRjaCAoZXJyb3IpIHtcclxuICAgIC8vIFx1OTc2Mlx1Njc3Rlx1NTNFQVx1NjYzRVx1NzkzQVx1NEUwMFx1NTNFNVx1OEJERFx1RkYwQ1x1OEZEOVx1OTFDQ1x1NjI4QVx1NTM5Rlx1NTlDQlx1OTUxOVx1OEJFRlx1RkYwOFx1NTQyQiBmZXRjaCBcdTc2ODQgY2F1c2VcdUZGMDlcdThGREJcdTY1RTVcdTVGRDdcdUZGMENcdTY1QjlcdTRGQkZcdTYzOTJcdTk2OUNcclxuICAgIG9wdGlvbnMubG9nPy5lcnJvcihgc2VuZF9wcml2YXRlX21zZyBcdThCRjdcdTZDNDJcdTU5MzFcdThEMjVcdUZGMUEke2Vycm9yRGV0YWlsKGVycm9yKX1gKVxyXG4gICAgcmV0dXJuIHsgb2s6IGZhbHNlLCBtZXNzYWdlOiBgXHU2Q0ExXHU4RkRFXHU0RTBBIFFRIFx1N0Y1MVx1NTE3M1x1RkYxQSR7KGVycm9yIGFzIEVycm9yKS5tZXNzYWdlfWAgfVxyXG4gIH1cclxuXHJcbiAgY29uc3Qgb2sgPSBqc29uLnN0YXR1cyA9PT0gJ29rJyB8fCBqc29uLnJldGNvZGUgPT09IDBcclxuICByZXR1cm4gb2sgPyB7IG9rOiB0cnVlLCBtZXNzYWdlOiAnXHU4MUVBXHU2RDRCXHU2RDg4XHU2MDZGXHU1REYyXHU1M0QxXHU1MUZBJyB9IDogeyBvazogZmFsc2UsIG1lc3NhZ2U6IGBcdTUzRDFcdTkwMDFcdTU5MzFcdThEMjVcdUZGMUEke2ZhaWxUZXh0KGpzb24pfWAgfVxyXG59XHJcbiIsICIvLyBMdW1hIFx1MDBCNyBTbm93THVtYSBcdTY4QzBcdTZENEJcdUZGMUFcdTRFM0JcdTRFQkFcdTgxRUFcdTVERjFcdTg5RTNcdTUzOEJcdTU5N0RcdTc2ODRcdTkwQTNcdTRFRkRcdTU3MjhcdTRFMERcdTU3MjhcdTMwMDFcdTVCODNcdTc2ODQgT25lQm90IFx1N0FFRlx1NTNFM1x1NTQ4QyB0b2tlbiBcdTY2MkZcdTU5MUFcdTVDMTFcdTMwMDFcdTdGNTFcdTUxNzNcdTZEM0JcdTZDQTFcdTZEM0JcdTMwMDJcclxuLy9cclxuLy8gXHU1M0VBXHUzMDBDXHU3NzBCXHUzMDBEXHU0RTBEXHUzMDBDXHU3QkExXHUzMDBEXHVGRjFBXHU0RTBEXHU0RTBCXHU4RjdEXHUzMDAxXHU0RTBEXHU4OUUzXHU1MzhCXHUzMDAxXHU0RTBEXHU1NDJGXHU1MkE4XHUzMDAxXHU0RTBEXHU2NkZGXHU0RTNCXHU0RUJBXHU1NDBDXHU2MTBGXHU1MzRGXHU4QkFFXHVGRjA4RVVMQSA1LjQgXHU3Njg0XHU4RkI5XHU3NTRDXHVGRjA5XHUzMDAyXHJcbi8vIFx1NTQyRlx1NTA1Q1x1MzAwMVx1NkNFOFx1NTE2NVx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1NjUzRVx1NTcyOCBtYW5hZ2VyLnRzXHVGRjA4XHU0RTBCXHU0RTAwXHU5NjM2XHU2QkI1XHVGRjA5XHVGRjBDXHU4RkQ5XHU5MUNDXHU1M0VBXHU2M0QwXHU0RjlCXHU2NzAwXHU1QzBGXHU4RkRFXHU2M0E1XHU5NUVEXHU3M0FGXHU4OTgxXHU3NTI4XHU3Njg0XHU4QkZCXHU4MEZEXHU1MjlCXHUzMDAyXHJcblxyXG5pbXBvcnQgbmV0IGZyb20gJ25vZGU6bmV0J1xyXG5pbXBvcnQgeyBleGlzdHNTeW5jLCByZWFkRmlsZVN5bmMgfSBmcm9tICdub2RlOmZzJ1xyXG5pbXBvcnQgeyBqb2luIH0gZnJvbSAnbm9kZTpwYXRoJ1xyXG5cclxuaW1wb3J0IHsgcmVnaXN0ZXJTZWNyZXQgfSBmcm9tICcuLi8uLi9jb3JlL3JlZGFjdC5qcydcclxuaW1wb3J0IHR5cGUgeyBPbmVCb3RFbmRwb2ludCB9IGZyb20gJy4uL3R5cGVzLmpzJ1xyXG5cclxuLyoqIFNub3dMdW1hIFx1NzY4NFx1NEUwQlx1OEY3RFx1NTczMFx1NTc0MFx1RkYxQVx1OTc2Mlx1Njc3Rlx1NEUwQVx1N0VEOVx1NEUzQlx1NEVCQVx1NjMwN1x1OERFRlx1NzUyOFx1MzAwMiAqL1xyXG5leHBvcnQgY29uc3QgRE9XTkxPQURfUEFHRSA9ICdodHRwczovL2dpdGh1Yi5jb20vU25vd0x1bWEvU25vd0x1bWEvcmVsZWFzZXMvbGF0ZXN0J1xyXG5cclxuLyoqIFx1NUI4OVx1ODhDNVx1NjhDMFx1NkQ0Qlx1N0VEM1x1Njc5Q1x1RkYxQVx1NUI1N1x1NkJCNVx1NjA1Mlx1NUI5QVx1NUI1OFx1NTcyOFx1RkYwQ1x1ODhDNVx1NkNBMVx1ODhDNVx1NzcwQiBpbnN0YWxsZWRcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBJbnN0YWxsSW5mbyB7XHJcbiAgLyoqIFx1NzZFRVx1NUY1NVx1OTFDQ1x1NjcwOVx1NkNBMVx1NjcwOSBpbmRleC5tanNcdTMwMDIgKi9cclxuICBpbnN0YWxsZWQ6IGJvb2xlYW5cclxuICAvKiogXHU2Q0ExXHU4OEM1IC8gXHU4OEM1XHU1Rjk3XHU0RTBEXHU1QkY5XHU3Njg0XHU1MzlGXHU1NkUwXHVGRjFCXHU4OEM1XHU1OTdEXHU0RTg2XHU2NjJGXHU3QTdBXHU0RTMyXHUzMDAyICovXHJcbiAgcmVhc29uOiBzdHJpbmdcclxuICAvKiogXHU4OUM0XHU4MzAzXHU1MzE2XHU1NDBFXHU3Njg0XHU3NkVFXHU1RjU1XHU4REVGXHU1Rjg0XHUzMDAyICovXHJcbiAgZGlyOiBzdHJpbmdcclxuICAvKiogXHU1MTY1XHU1M0UzXHU2NTg3XHU0RUY2XHU3RUREXHU1QkY5XHU4REVGXHU1Rjg0XHUzMDAyICovXHJcbiAgZW50cnk6IHN0cmluZ1xyXG4gIC8qKiBcdTgxRUFcdTVFMjZcdTc2ODQgbm9kZS5leGVcdUZGMUJcdTdBN0EgPSBcdTc1MjhcdTVCQkZcdTRFM0JcdThGREJcdTdBMEJcdTc2ODQgTm9kZSBcdTU0MkZcdTUyQThcdTMwMDIgKi9cclxuICBub2RlRXhlOiBzdHJpbmdcclxuICAvKiogXHU3MjQ4XHU2NzJDXHU1M0Y3XHVGRjBDXHU4QkZCXHU0RTBEXHU1MjMwXHU1QzMxXHU2NjJGICc/J1x1MzAwMiAqL1xyXG4gIHZlcnNpb246IHN0cmluZ1xyXG59XHJcblxyXG4vKiogXHU0RUNFIFNub3dMdW1hIFx1OTE0RFx1N0Y2RVx1OTFDQ1x1OEJGQlx1NTFGQVx1Njc2NVx1NzY4NFx1N0Y1MVx1NTE3M1x1NTczMFx1NTc0MFx1RkYwOFx1NUUyNiBmb3VuZCBcdTg4NjhcdTc5M0FcdTgxRjNcdTVDMTFcdThCRkJcdTUyMzBcdTRFMDBcdTRFMkFcdUZGMDlcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBEZXRlY3RlZEVuZHBvaW50IGV4dGVuZHMgT25lQm90RW5kcG9pbnQge1xyXG4gIGZvdW5kOiBib29sZWFuXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdThCRkIgSlNPTiBcdTY1ODdcdTRFRjZcdUZGMENcdTU3NEZcdTYzODlcdTVDMzFcdThGRDRcdTU2REUgbnVsbFx1RkYwOFNub3dMdW1hIFx1NzY4NFx1OTE0RFx1N0Y2RVx1NTNFRlx1ODBGRFx1ODhBQlx1NEVCQVx1NjI0Qlx1NjUzOVx1OEZDN1x1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gZmlsZSBcdTY1ODdcdTRFRjZcdThERUZcdTVGODRcdTMwMDJcclxuICogQHJldHVybnMgXHU4OUUzXHU2NzkwXHU3RUQzXHU2NzlDXHU2MjE2IG51bGxcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIHJlYWRKc29uU2FmZShmaWxlOiBzdHJpbmcpOiB1bmtub3duIHtcclxuICB0cnkge1xyXG4gICAgbGV0IHRleHQgPSByZWFkRmlsZVN5bmMoZmlsZSwgJ3V0ZjgnKVxyXG4gICAgaWYgKHRleHQuY2hhckNvZGVBdCgwKSA9PT0gMHhmZWZmKSB0ZXh0ID0gdGV4dC5zbGljZSgxKVxyXG4gICAgcmV0dXJuIEpTT04ucGFyc2UodGV4dClcclxuICB9IGNhdGNoIHtcclxuICAgIHJldHVybiBudWxsXHJcbiAgfVxyXG59XHJcblxyXG4vKipcclxuICogXHU1M0Q2XHU1QkY5XHU4QzYxXHU0RTBBXHU3Njg0XHU2N0QwXHU0RTJBXHU1QjUwXHU1QkY5XHU4QzYxXHVGRjA4XHU0RTBEXHU2NjJGXHU1QkY5XHU4QzYxXHU1QzMxXHU3RUQ5XHU3QTdBXHU1QkY5XHU4QzYxXHVGRjA5XHUzMDAyXHJcbiAqIEBwYXJhbSB2YWx1ZSBcdTY3MkFcdTc3RTVcdTUwM0NcdTMwMDJcclxuICogQHBhcmFtIGtleSBcdTk1MkVcdTU0MERcdTMwMDJcclxuICogQHJldHVybnMgXHU1QjUwXHU1QkY5XHU4QzYxXHVGRjBDXHU0RkREXHU4QkMxXHU1M0VGXHU1Qjg5XHU1MTY4XHU4QkZCXHU1QzVFXHU2MDI3XHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiBvYmplY3RBdCh2YWx1ZTogdW5rbm93biwga2V5OiBzdHJpbmcpOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiB7XHJcbiAgaWYgKCF2YWx1ZSB8fCB0eXBlb2YgdmFsdWUgIT09ICdvYmplY3QnKSByZXR1cm4ge31cclxuICBjb25zdCBjaGlsZCA9ICh2YWx1ZSBhcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPilba2V5XVxyXG4gIHJldHVybiBjaGlsZCAmJiB0eXBlb2YgY2hpbGQgPT09ICdvYmplY3QnID8gKGNoaWxkIGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+KSA6IHt9XHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTUzRDZcdTVCRjlcdThDNjFcdTRFMEFcdTc2ODRcdTVCNTdcdTdCMjZcdTRFMzJcdTVCNTdcdTZCQjVcdTMwMDJcclxuICogQHBhcmFtIHZhbHVlIFx1NjcyQVx1NzdFNVx1NTAzQ1x1MzAwMlxyXG4gKiBAcGFyYW0ga2V5IFx1OTUyRVx1NTQwRFx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTVCNTdcdTdCMjZcdTRFMzJcdUZGMUJcdTRFMERcdTY2MkZcdTVCNTdcdTdCMjZcdTRFMzJcdTY1RjZcdTdFRDlcdTdBN0FcdTRFMzJcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIHN0cmluZ0F0KHZhbHVlOiB1bmtub3duLCBrZXk6IHN0cmluZyk6IHN0cmluZyB7XHJcbiAgaWYgKCF2YWx1ZSB8fCB0eXBlb2YgdmFsdWUgIT09ICdvYmplY3QnKSByZXR1cm4gJydcclxuICBjb25zdCBjaGlsZCA9ICh2YWx1ZSBhcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPilba2V5XVxyXG4gIHJldHVybiB0eXBlb2YgY2hpbGQgPT09ICdzdHJpbmcnID8gY2hpbGQgOiAnJ1xyXG59XHJcblxyXG4vKipcclxuICogXHU1M0Q2XHU2NTcwXHU3RUM0XHU5MUNDXHU3QjJDXHU0RTAwXHU0RTJBXHUzMDBDZW5hYmxlIFx1NEUwRFx1NEUzQSBmYWxzZVx1MzAwRFx1NzY4NFx1NTE0M1x1N0QyMFx1RkYxQlx1OTBGRFx1NkNBMVx1NjcwOVx1NUMzMVx1OTAwMFx1NTZERVx1N0IyQ1x1NEUwMFx1NEUyQVx1NTE0M1x1N0QyMFx1MzAwMlxyXG4gKiBAcGFyYW0gbGlzdCBcdTY3MkFcdTc3RTVcdTUwM0NcdUZGMDhcdTY3MUZcdTY3MUJcdTY2MkZcdTY1NzBcdTdFQzRcdUZGMDlcdTMwMDJcclxuICogQHJldHVybnMgXHU2MjdFXHU1MjMwXHU3Njg0XHU1MTQzXHU3RDIwXHVGRjFCXHU2Q0ExXHU2NzA5XHU1MjE5IG51bGxcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIHBpY2tTZXJ2ZXIobGlzdDogdW5rbm93bik6IFJlY29yZDxzdHJpbmcsIHVua25vd24+IHwgbnVsbCB7XHJcbiAgaWYgKCFBcnJheS5pc0FycmF5KGxpc3QpKSByZXR1cm4gbnVsbFxyXG4gIGNvbnN0IGl0ZW1zID0gbGlzdC5maWx0ZXIoKGl0ZW0pOiBpdGVtIGlzIFJlY29yZDxzdHJpbmcsIHVua25vd24+ID0+IEJvb2xlYW4oaXRlbSkgJiYgdHlwZW9mIGl0ZW0gPT09ICdvYmplY3QnKVxyXG4gIHJldHVybiBpdGVtcy5maW5kKChpdGVtKSA9PiBpdGVtLmVuYWJsZSAhPT0gZmFsc2UpID8/IGl0ZW1zWzBdID8/IG51bGxcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NjhDMFx1NkQ0QiBTbm93THVtYSBcdTY2MkZcdTU0MjZcdTg4QzVcdTU5N0RcdTMwMDJcclxuICogQHBhcmFtIGRpciBcdTRFM0JcdTRFQkFcdTU4NkJcdTc2ODRcdTc2RUVcdTVGNTVcdTMwMDJcclxuICogQHJldHVybnMgXHU2OEMwXHU2RDRCXHU3RUQzXHU2NzlDXHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gZGV0ZWN0SW5zdGFsbChkaXI6IHN0cmluZyk6IEluc3RhbGxJbmZvIHtcclxuICBjb25zdCB0YXJnZXQgPSBTdHJpbmcoZGlyIHx8ICcnKS50cmltKClcclxuICBpZiAoIXRhcmdldCkgcmV0dXJuIHsgaW5zdGFsbGVkOiBmYWxzZSwgcmVhc29uOiAnXHU4RkQ4XHU2Q0ExXHU1ODZCIFNub3dMdW1hIFx1NzZFRVx1NUY1NScsIGRpcjogJycsIGVudHJ5OiAnJywgbm9kZUV4ZTogJycsIHZlcnNpb246ICcnIH1cclxuICBpZiAoL1teXFx4MDAtXFx4N2ZdLy50ZXN0KHRhcmdldCkpIHtcclxuICAgIHJldHVybiB7XHJcbiAgICAgIGluc3RhbGxlZDogZmFsc2UsXHJcbiAgICAgIHJlYXNvbjogJ1x1NzZFRVx1NUY1NVx1OTFDQ1x1NjcwOVx1NEUyRFx1NjU4N1x1RkYwQ1x1OEJGN1x1NjM2Mlx1NjIxMFx1N0VBRlx1ODJGMVx1NjU4N1x1OERFRlx1NUY4NFx1RkYwOFx1NEY4Qlx1NTk4MiBEOlxcXFxTbm93THVtYVx1RkYwOScsXHJcbiAgICAgIGRpcjogdGFyZ2V0LFxyXG4gICAgICBlbnRyeTogJycsXHJcbiAgICAgIG5vZGVFeGU6ICcnLFxyXG4gICAgICB2ZXJzaW9uOiAnJyxcclxuICAgIH1cclxuICB9XHJcbiAgY29uc3QgZW50cnkgPSBqb2luKHRhcmdldCwgJ2luZGV4Lm1qcycpXHJcbiAgaWYgKCFleGlzdHNTeW5jKGVudHJ5KSkge1xyXG4gICAgcmV0dXJuIHtcclxuICAgICAgaW5zdGFsbGVkOiBmYWxzZSxcclxuICAgICAgcmVhc29uOiBgXHU1NzI4ICR7dGFyZ2V0fSBcdTkxQ0NcdTZDQTFcdTYyN0VcdTUyMzAgaW5kZXgubWpzXHVGRjBDXHU4QkY3XHU3ODZFXHU4QkE0IFNub3dMdW1hIFx1NzZFRVx1NUY1NVx1NEY0RFx1N0Y2RWAsXHJcbiAgICAgIGRpcjogdGFyZ2V0LFxyXG4gICAgICBlbnRyeTogJycsXHJcbiAgICAgIG5vZGVFeGU6ICcnLFxyXG4gICAgICB2ZXJzaW9uOiAnJyxcclxuICAgIH1cclxuICB9XHJcbiAgY29uc3Qgbm9kZUV4ZSA9IGpvaW4odGFyZ2V0LCAnbm9kZS5leGUnKVxyXG4gIGNvbnN0IHJlbGVhc2UgPSByZWFkSnNvblNhZmUoam9pbih0YXJnZXQsICdyZWxlYXNlLmpzb24nKSlcclxuICBjb25zdCBwa2cgPSByZWFkSnNvblNhZmUoam9pbih0YXJnZXQsICdwYWNrYWdlLmpzb24nKSlcclxuICBjb25zdCB2ZXJzaW9uID0gc3RyaW5nQXQocmVsZWFzZSwgJ3ZlcnNpb24nKSB8fCBzdHJpbmdBdChwa2csICd2ZXJzaW9uJykgfHwgJz8nXHJcbiAgcmV0dXJuIHsgaW5zdGFsbGVkOiB0cnVlLCByZWFzb246ICcnLCBkaXI6IHRhcmdldCwgZW50cnksIG5vZGVFeGU6IGV4aXN0c1N5bmMobm9kZUV4ZSkgPyBub2RlRXhlIDogJycsIHZlcnNpb24gfVxyXG59XHJcblxyXG4vKipcclxuICogXHU0RUNFIFNub3dMdW1hIFx1NzY4NFx1OTE0RFx1N0Y2RVx1OTFDQ1x1OEJGQlx1NTFGQVx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1NzY4NCBPbmVCb3QgSFRUUCAvIFdTIFx1NTczMFx1NTc0MFx1NEUwRSB0b2tlblx1MzAwMlxyXG4gKiBcdTUzNTVcdTUzRjdcdTg5ODZcdTc2RDZcdTY1ODdcdTRFRjYgb25lYm90Xzx1aW4+Lmpzb24gXHU5MUNDIG1vZGU9c25hcHNob3QgXHU2NUY2XHU4ODY4XHU3OTNBXHUzMDBDXHU2NTc0XHU0RUZEXHU1RkVCXHU3MTY3XHUzMDBEXHVGRjBDXHU0RTBEXHU1MThEXHU1NDhDXHU1MTY4XHU1QzQwXHU1M0UwXHU1MkEwXHUzMDAyXHJcbiAqIEBwYXJhbSBkaXIgU25vd0x1bWEgXHU3NkVFXHU1RjU1XHUzMDAyXHJcbiAqIEBwYXJhbSB1aW4gXHU2NzNBXHU1NjY4XHU0RUJBIFFRIFx1NTNGN1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTU3MzBcdTU3NDBcdUZGMUJcdTRFMDBcdTRFMkFcdTkwRkRcdTZDQTFcdThCRkJcdTUyMzBcdTY1RjYgZm91bmQ9ZmFsc2VcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiByZWFkT25lQm90RW5kcG9pbnQoZGlyOiBzdHJpbmcsIHVpbjogc3RyaW5nKTogRGV0ZWN0ZWRFbmRwb2ludCB7XHJcbiAgY29uc3QgY2ZnRGlyID0gam9pbihTdHJpbmcoZGlyIHx8ICcnKS50cmltKCksICdjb25maWcnKVxyXG4gIGNvbnN0IGdsb2JhbCA9IHJlYWRKc29uU2FmZShqb2luKGNmZ0RpciwgJ29uZWJvdC5qc29uJykpXHJcbiAgY29uc3QgcGVyID0gcmVhZEpzb25TYWZlKGpvaW4oY2ZnRGlyLCBgb25lYm90XyR7U3RyaW5nKHVpbiB8fCAnJykudHJpbSgpfS5qc29uYCkpXHJcbiAgY29uc3Qgc25hcHNob3QgPSBzdHJpbmdBdChwZXIsICdtb2RlJykgPT09ICdzbmFwc2hvdCdcclxuICBjb25zdCBzb3VyY2VzID0gc25hcHNob3QgPyBbcGVyXSA6IFtnbG9iYWwsIHBlcl0uZmlsdGVyKChpdGVtKSA9PiBpdGVtICE9PSBudWxsKVxyXG4gIGxldCBodHRwOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiB8IG51bGwgPSBudWxsXHJcbiAgbGV0IHdzOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiB8IG51bGwgPSBudWxsXHJcbiAgZm9yIChjb25zdCBzb3VyY2Ugb2Ygc291cmNlcykge1xyXG4gICAgY29uc3QgbmV0d29ya3MgPSBvYmplY3RBdChzb3VyY2UsICduZXR3b3JrcycpXHJcbiAgICBjb25zdCBmb3VuZEh0dHAgPSBwaWNrU2VydmVyKG5ldHdvcmtzLmh0dHBTZXJ2ZXJzKVxyXG4gICAgY29uc3QgZm91bmRXcyA9IHBpY2tTZXJ2ZXIobmV0d29ya3Mud3NTZXJ2ZXJzKVxyXG4gICAgaWYgKGZvdW5kSHR0cCkgaHR0cCA9IGZvdW5kSHR0cFxyXG4gICAgaWYgKGZvdW5kV3MpIHdzID0gZm91bmRXc1xyXG4gIH1cclxuICBjb25zdCBodHRwU2VydmVyOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiB8IG51bGwgPSBodHRwXHJcbiAgY29uc3Qgd3NTZXJ2ZXI6IFJlY29yZDxzdHJpbmcsIHVua25vd24+IHwgbnVsbCA9IHdzXHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NzZEMVx1NTQyQ1x1NTcyOCAwLjAuMC4wIC8gOjogXHU2NUY2XHU2MzYyXHU2MjEwXHU2NzJDXHU2NzNBXHU1NkRFXHU3M0FGXHU1NzMwXHU1NzQwXHUzMDAyXHJcbiAgICogQHBhcmFtIHNlcnZlciBcdTkxNERcdTdGNkVcdTkxQ0NcdTc2ODRcdTY3MERcdTUyQTFcdTk4NzlcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTUzRUZcdTc1MjhcdTRFOEVcdThGREVcdTYzQTVcdTc2ODQgaG9zdFx1MzAwMlxyXG4gICAqL1xyXG4gIGNvbnN0IGhvc3RPZiA9IChzZXJ2ZXI6IFJlY29yZDxzdHJpbmcsIHVua25vd24+IHwgbnVsbCk6IHN0cmluZyA9PiB7XHJcbiAgICBjb25zdCBob3N0ID0gc3RyaW5nQXQoc2VydmVyLCAnaG9zdCcpXHJcbiAgICByZXR1cm4gIWhvc3QgfHwgaG9zdCA9PT0gJzAuMC4wLjAnIHx8IGhvc3QgPT09ICc6OicgPyAnMTI3LjAuMC4xJyA6IGhvc3RcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NTNENlx1NjcwRFx1NTJBMVx1OTg3OVx1OTFDQ1x1NzY4NFx1N0FFRlx1NTNFM1x1RkYwOFx1NTNFRlx1ODBGRFx1NjYyRlx1NjU3MFx1NUI1N1x1NjIxNlx1NUI1N1x1N0IyNlx1NEUzMlx1RkYwOVx1MzAwMlxyXG4gICAqIEBwYXJhbSBzZXJ2ZXIgXHU5MTREXHU3RjZFXHU5MUNDXHU3Njg0XHU2NzBEXHU1MkExXHU5ODc5XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU3QUVGXHU1M0UzXHU1QjU3XHU3QjI2XHU0RTMyXHVGRjFCXHU4QkZCXHU0RTBEXHU1MjMwXHU3RUQ5XHU3QTdBXHU0RTMyXHUzMDAyXHJcbiAgICovXHJcbiAgY29uc3QgcG9ydE9mID0gKHNlcnZlcjogUmVjb3JkPHN0cmluZywgdW5rbm93bj4gfCBudWxsKTogc3RyaW5nID0+IHtcclxuICAgIGlmICghc2VydmVyKSByZXR1cm4gJydcclxuICAgIGNvbnN0IHBvcnQgPSBzZXJ2ZXIucG9ydFxyXG4gICAgcmV0dXJuIHR5cGVvZiBwb3J0ID09PSAnbnVtYmVyJyA/IFN0cmluZyhwb3J0KSA6IHR5cGVvZiBwb3J0ID09PSAnc3RyaW5nJyA/IHBvcnQgOiAnJ1xyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU1M0Q2XHU2NzBEXHU1MkExXHU5ODc5XHU5MUNDXHU3Njg0IHBhdGhcdUZGMDgnLycgXHU3QjQ5XHU0RThFXHU2Q0ExXHU2NzA5XHVGRjA5XHUzMDAyXHJcbiAgICogQHBhcmFtIHNlcnZlciBcdTkxNERcdTdGNkVcdTkxQ0NcdTc2ODRcdTY3MERcdTUyQTFcdTk4NzlcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTRFRTUgLyBcdTVGMDBcdTU5MzRcdTc2ODRcdThERUZcdTVGODRcdTYyMTZcdTdBN0FcdTRFMzJcdTMwMDJcclxuICAgKi9cclxuICBjb25zdCBwYXRoT2YgPSAoc2VydmVyOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiB8IG51bGwpOiBzdHJpbmcgPT4ge1xyXG4gICAgY29uc3QgcGF0aCA9IHN0cmluZ0F0KHNlcnZlciwgJ3BhdGgnKVxyXG4gICAgcmV0dXJuIHBhdGggJiYgcGF0aCAhPT0gJy8nID8gKHBhdGguc3RhcnRzV2l0aCgnLycpID8gcGF0aCA6IGAvJHtwYXRofWApIDogJydcclxuICB9XHJcblxyXG4gIGNvbnN0IGh0dHBQb3J0ID0gcG9ydE9mKGh0dHBTZXJ2ZXIpXHJcbiAgY29uc3Qgd3NQb3J0ID0gcG9ydE9mKHdzU2VydmVyKVxyXG4gIGNvbnN0IGh0dHBUb2tlbiA9IHN0cmluZ0F0KGh0dHBTZXJ2ZXIsICdhY2Nlc3NUb2tlbicpXHJcbiAgY29uc3Qgd3NUb2tlbiA9IHN0cmluZ0F0KHdzU2VydmVyLCAnYWNjZXNzVG9rZW4nKVxyXG4gIHJlZ2lzdGVyU2VjcmV0KGh0dHBUb2tlbilcclxuICByZWdpc3RlclNlY3JldCh3c1Rva2VuKVxyXG4gIHJldHVybiB7XHJcbiAgICBodHRwVXJsOiBodHRwUG9ydCA/IGBodHRwOi8vJHtob3N0T2YoaHR0cFNlcnZlcil9OiR7aHR0cFBvcnR9JHtwYXRoT2YoaHR0cFNlcnZlcil9YCA6ICcnLFxyXG4gICAgd3NVcmw6IHdzUG9ydCA/IGB3czovLyR7aG9zdE9mKHdzU2VydmVyKX06JHt3c1BvcnR9JHtwYXRoT2Yod3NTZXJ2ZXIpfWAgOiAnJyxcclxuICAgIGh0dHBUb2tlbixcclxuICAgIHdzVG9rZW4sXHJcbiAgICBmb3VuZDogQm9vbGVhbihodHRwUG9ydCB8fCB3c1BvcnQpLFxyXG4gIH1cclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NEVDRVx1NTczMFx1NTc0MFx1OTFDQ1x1NjJDNiBob3N0IC8gcG9ydFx1RkYwOFx1NjNBMlx1N0FFRlx1NTNFM1x1NzUyOFx1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gdXJsIGh0dHAocykvd3MocykgXHU1NzMwXHU1NzQwXHUzMDAyXHJcbiAqIEByZXR1cm5zIGhvc3QgXHU0RTBFIHBvcnRcdUZGMUJcdTg5RTNcdTY3OTBcdTRFMERcdTUxRkFcdTY3NjVcdTdFRDkgbnVsbFx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIGVuZHBvaW50SG9zdFBvcnQodXJsOiBzdHJpbmcpOiB7IGhvc3Q6IHN0cmluZzsgcG9ydDogbnVtYmVyIH0gfCBudWxsIHtcclxuICB0cnkge1xyXG4gICAgY29uc3QgcGFyc2VkID0gbmV3IFVSTChTdHJpbmcodXJsIHx8ICcnKSlcclxuICAgIGNvbnN0IHBvcnQgPSBOdW1iZXIocGFyc2VkLnBvcnQgfHwgKHBhcnNlZC5wcm90b2NvbCA9PT0gJ2h0dHBzOicgfHwgcGFyc2VkLnByb3RvY29sID09PSAnd3NzOicgPyA0NDMgOiA4MCkpXHJcbiAgICByZXR1cm4gcGFyc2VkLmhvc3RuYW1lICYmIHBvcnQgPyB7IGhvc3Q6IHBhcnNlZC5ob3N0bmFtZSwgcG9ydCB9IDogbnVsbFxyXG4gIH0gY2F0Y2gge1xyXG4gICAgcmV0dXJuIG51bGxcclxuICB9XHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdThGRDlcdTRFMkFcdTdBRUZcdTUzRTNcdTczQjBcdTU3MjhcdTgwRkRcdTRFMERcdTgwRkRcdThGREVcdTRFMEFcdUZGMDhcdTgwRkRcdThGREUgPSBcdTY3MDlcdTdBMEJcdTVFOEZcdTU3MjhcdTc2RDFcdTU0MkNcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIHRhcmdldCBob3N0IFx1NEUwRSBwb3J0XHUzMDAyXHJcbiAqIEBwYXJhbSBvcHRpb25zLnRpbWVvdXRNcyBcdThGREVcdTYzQTVcdThEODVcdTY1RjZcdTMwMDJcclxuICogQHJldHVybnMgXHU2NjJGXHU1NDI2XHU4RkRFXHU1Rjk3XHU0RTBBXHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gcG9ydE9wZW4oXHJcbiAgdGFyZ2V0OiB7IGhvc3Q6IHN0cmluZzsgcG9ydDogbnVtYmVyIH0sXHJcbiAgb3B0aW9uczogeyB0aW1lb3V0TXM/OiBudW1iZXIgfSA9IHt9LFxyXG4pOiBQcm9taXNlPGJvb2xlYW4+IHtcclxuICBjb25zdCB0aW1lb3V0TXMgPSBvcHRpb25zLnRpbWVvdXRNcyA/PyA4MDBcclxuICByZXR1cm4gbmV3IFByb21pc2U8Ym9vbGVhbj4oKHJlc29sdmUpID0+IHtcclxuICAgIGxldCBzZXR0bGVkID0gZmFsc2VcclxuICAgIGNvbnN0IHNvY2tldCA9IG5ldC5jb25uZWN0KHsgaG9zdDogdGFyZ2V0Lmhvc3QsIHBvcnQ6IHRhcmdldC5wb3J0IH0pXHJcbiAgICAvKipcclxuICAgICAqIFx1NjUzNlx1NUMzRVx1RkYxQVx1NEZERFx1OEJDMVx1NTNFQSByZXNvbHZlIFx1NEUwMFx1NkIyMVx1RkYwQ1x1NUU3Nlx1OTUwMFx1NkJDMVx1NjNBMlx1NkQ0Qlx1NzUyOFx1NzY4NFx1OEZERVx1NjNBNVx1MzAwMlxyXG4gICAgICogQHBhcmFtIHZhbHVlIFx1N0VEM1x1Njc5Q1x1MzAwMlxyXG4gICAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICAgKi9cclxuICAgIGNvbnN0IGZpbmlzaCA9ICh2YWx1ZTogYm9vbGVhbik6IHZvaWQgPT4ge1xyXG4gICAgICBpZiAoc2V0dGxlZCkgcmV0dXJuXHJcbiAgICAgIHNldHRsZWQgPSB0cnVlXHJcbiAgICAgIHNvY2tldC5kZXN0cm95KClcclxuICAgICAgcmVzb2x2ZSh2YWx1ZSlcclxuICAgIH1cclxuICAgIHNvY2tldC5zZXRUaW1lb3V0KHRpbWVvdXRNcywgKCkgPT4gZmluaXNoKGZhbHNlKSlcclxuICAgIHNvY2tldC5vbmNlKCdjb25uZWN0JywgKCkgPT4gZmluaXNoKHRydWUpKVxyXG4gICAgc29ja2V0Lm9uY2UoJ2Vycm9yJywgKCkgPT4gZmluaXNoKGZhbHNlKSlcclxuICB9KVxyXG59XHJcblxyXG4vKipcclxuICogXHU3RjUxXHU1MTczXHU2NjJGXHU0RTBEXHU2NjJGXHU3NzFGXHU3Njg0XHU2RDNCXHU3NzQwXHVGRjA4XHU0RTBEXHU1M0VBXHU3NzBCXHU3QUVGXHU1M0UzXHVGRjBDXHU4MDBDXHU2NjJGXHU3NzFGXHU4MEZEXHU1NkRFXHU0RTAwXHU2QjIxIE9uZUJvdCBcdThCRjdcdTZDNDJcdUZGMDlcdTMwMDJcclxuICogXHU3NTI4XHU2NzY1XHU1MjI0XHU2NUFEXHUzMDBDXHU1REYyXHU3RUNGXHU2NzA5XHU0RTAwXHU0RTJBIFNub3dMdW1hIFx1NTcyOFx1OEREMVx1RkYwQ1x1NzZGNFx1NjNBNVx1NTkwRFx1NzUyOFx1MzAwRFx1MzAwMlxyXG4gKiBAcGFyYW0gZW5kcG9pbnQgXHU3RjUxXHU1MTczXHU1NzMwXHU1NzQwXHUzMDAyXHJcbiAqIEBwYXJhbSBvcHRpb25zLnRpbWVvdXRNcyBcdThEODVcdTY1RjZcdTMwMDJcclxuICogQHJldHVybnMgXHU2NjJGXHU1NDI2XHU1M0VGXHU3NTI4XHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgYXN5bmMgZnVuY3Rpb24gZ2F0ZXdheUhlYWx0aHkoZW5kcG9pbnQ6IE9uZUJvdEVuZHBvaW50LCBvcHRpb25zOiB7IHRpbWVvdXRNcz86IG51bWJlciB9ID0ge30pOiBQcm9taXNlPGJvb2xlYW4+IHtcclxuICBpZiAoIWVuZHBvaW50Lmh0dHBVcmwpIHJldHVybiBmYWxzZVxyXG4gIHRyeSB7XHJcbiAgICBjb25zdCBoZWFkZXJzOiBSZWNvcmQ8c3RyaW5nLCBzdHJpbmc+ID0geyAnY29udGVudC10eXBlJzogJ2FwcGxpY2F0aW9uL2pzb24nIH1cclxuICAgIGlmIChlbmRwb2ludC5odHRwVG9rZW4pIGhlYWRlcnMuYXV0aG9yaXphdGlvbiA9IGBCZWFyZXIgJHtlbmRwb2ludC5odHRwVG9rZW59YFxyXG4gICAgY29uc3QgcmVzcG9uc2UgPSBhd2FpdCBmZXRjaChgJHtlbmRwb2ludC5odHRwVXJsLnJlcGxhY2UoL1xcLyskLywgJycpfS9nZXRfbG9naW5faW5mb2AsIHtcclxuICAgICAgbWV0aG9kOiAnUE9TVCcsXHJcbiAgICAgIGhlYWRlcnMsXHJcbiAgICAgIGJvZHk6ICd7fScsXHJcbiAgICAgIHNpZ25hbDogQWJvcnRTaWduYWwudGltZW91dChvcHRpb25zLnRpbWVvdXRNcyA/PyAxNTAwKSxcclxuICAgIH0pXHJcbiAgICBjb25zdCBqc29uID0gKGF3YWl0IHJlc3BvbnNlLmpzb24oKS5jYXRjaCgoKSA9PiBudWxsKSkgYXMgeyBzdGF0dXM/OiBzdHJpbmc7IHJldGNvZGU/OiBudW1iZXIgfSB8IG51bGxcclxuICAgIHJldHVybiBCb29sZWFuKGpzb24gJiYgKGpzb24uc3RhdHVzID09PSAnb2snIHx8IGpzb24ucmV0Y29kZSA9PT0gMCkpXHJcbiAgfSBjYXRjaCB7XHJcbiAgICByZXR1cm4gZmFsc2VcclxuICB9XHJcbn1cclxuIiwgIi8vIEx1bWEgXHUwMEI3IFNub3dMdW1hIFx1OEZEQlx1N0EwQlx1N0JBMVx1NzQwNiArIFx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1NjNBNVx1NTE2NVx1MzAwMlxyXG4vL1xyXG4vLyBcdTI2QTAgU25vd0x1bWEgXHU3Njg0IEVVTEEgXHU3QjJDIDUuNCBcdTY3NjFcdUZGMUFcdTYyOEFcdTVCODNcdTMwMENcdTVFNzZcdTUxNjVcdTdCMkNcdTRFMDlcdTY1QjlcdTVCODlcdTg4QzVcdTUzMDVcdTYyMTZcdTkwMUFcdThGQzdcdTgxRUFcdTUyQThcdTUzMTZcdTgxMUFcdTY3MkNcdTkwRThcdTdGNzJcdTMwMERcdTk3MDBcdTg5ODFcdTRGNUNcdTgwMDVcdTRFNjZcdTk3NjJcdTYzODhcdTY3NDNcdTMwMDJcclxuLy8gICBcdTYyNDBcdTRFRTVcdThGRDlcdTkxQ0NcdTRFMERcdTRFMEJcdThGN0RcdTMwMDFcdTRFMERcdTg5RTNcdTUzOEJcdTMwMDFcdTRFMERcdTY2RkZcdTRFM0JcdTRFQkFcdTU0MENcdTYxMEZcdTUzNEZcdThCQUVcdTIwMTRcdTIwMTRcdTUzRUFcdTdCQTFcdTc0MDZcdTRFM0JcdTRFQkFcdTgxRUFcdTVERjFcdTg4QzVcdTU5N0RcdTMwMDFcdTVFNzZcdTU3MjhcdTVCODNcdTgxRUFcdTVERjFcdTc2ODRcdTc1NENcdTk3NjJcdTkxQ0NcdTU0MENcdTYxMEZcdThGQzdcdTUzNEZcdThCQUVcdTc2ODRcdTkwQTNcdTRFRkRcdTUyNkZcdTY3MkNcdTMwMDJcclxuLy8gXHUyNkEwIFx1NkMzOFx1OEZEQ1x1NEUwRFx1NUYwMCBob29rQXV0b0xvYWRcdUZGMUFcdTUzRUFcdTdFRDlcdTMwMENcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTYyNDBcdTU3MjhcdTc2ODRcdTkwQTNcdTRFMkEgUVEgXHU4RkRCXHU3QTBCXHUzMDBEXHU2MjRCXHU1MkE4XHU2M0E1XHU1MTY1XHVGRjBDXHU0RTNCXHU0RUJBXHU3Njg0XHU0RTNCXHU1M0Y3XHU3OEIwXHU5MEZEXHU0RTBEXHU3OEIwXHUzMDAyXHJcbi8vICAgXHU4QkE0XHU0RTBEXHU1MUZBXHU4RkRCXHU3QTBCXHU3NjdCXHU1RjU1XHU3Njg0XHU2NjJGXHU1NEVBXHU0RTJBXHU1M0Y3XHU2NUY2XHU1QjgxXHU1M0VGXHU0RTBEXHU2M0E1XHU1MTY1XHVGRjFBXHU5MDAwXHU1MUZBXHU3NjdCXHU1RjU1XHU3Njg0IFFRIFx1OEZEQlx1N0EwQlx1OEJBNFx1NEUwRFx1NTFGQVx1NTNGN1x1RkYwQ1x1NjNBNVx1OEZEQlx1NTNCQlx1NTNFQVx1NEYxQVx1NUY5N1x1NTIzMFx1NEUwMFx1NEUyQVx1OEZERVx1NEUwRFx1NEUwQVx1NzY4NCBob29rXHUzMDAyXHJcblxyXG5pbXBvcnQgeyBleGVjRmlsZSwgc3Bhd24gfSBmcm9tICdub2RlOmNoaWxkX3Byb2Nlc3MnXHJcbmltcG9ydCB0eXBlIHsgQ2hpbGRQcm9jZXNzIH0gZnJvbSAnbm9kZTpjaGlsZF9wcm9jZXNzJ1xyXG5pbXBvcnQgeyByYW5kb21CeXRlcyB9IGZyb20gJ25vZGU6Y3J5cHRvJ1xyXG5pbXBvcnQgeyBleGlzdHNTeW5jLCB1bmxpbmtTeW5jIH0gZnJvbSAnbm9kZTpmcydcclxuaW1wb3J0IHsgam9pbiB9IGZyb20gJ25vZGU6cGF0aCdcclxuXHJcbmltcG9ydCB0eXBlIHsgTG9nU2luayB9IGZyb20gJy4uLy4uL2NvcmUvbG9nZ2VyLmpzJ1xyXG5pbXBvcnQgdHlwZSB7IE9uZUJvdEVuZHBvaW50IH0gZnJvbSAnLi4vdHlwZXMuanMnXHJcbmltcG9ydCB7IGRldGVjdEluc3RhbGwsIGVuZHBvaW50SG9zdFBvcnQsIGdhdGV3YXlIZWFsdGh5LCBwb3J0T3BlbiB9IGZyb20gJy4vZGV0ZWN0LmpzJ1xyXG5pbXBvcnQgeyBjcmVhdGVTbm93THVtYVdlYlVpLCBTbm93THVtYVdlYlVpRXJyb3IgfSBmcm9tICcuL3dlYnVpLmpzJ1xyXG5pbXBvcnQgdHlwZSB7IFNub3dMdW1hUHJvY2VzcywgU25vd0x1bWFXZWJVaSB9IGZyb20gJy4vd2VidWkuanMnXHJcblxyXG4vKiogXHU1NDJGXHU1MkE4IC8gXHU2M0E1XHU1MTY1XHU3Njg0XHU3RUQzXHU2NzlDXHVGRjFBXHU3RUQ5XHU5NzYyXHU2NzdGXHU3Njg0XHU0RTAwXHU1M0U1XHU4QkREXHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgU25vd0x1bWFSZXN1bHQge1xyXG4gIC8qKiBcdTUyQThcdTRGNUNcdTY2MkZcdTU0MjZcdTYyMTBcdTUyOUZcdTMwMDIgKi9cclxuICBvazogYm9vbGVhblxyXG4gIC8qKiBcdTk3NjJcdTU0MTFcdTRFM0JcdTRFQkFcdTc2ODRcdThCRjRcdTY2MEVcdTMwMDIgKi9cclxuICBtZXNzYWdlOiBzdHJpbmdcclxufVxyXG5cclxuLyoqIFx1NEUwMFx1NkIyMVx1MzAwQ1x1NjNBNVx1NTE2NVx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1MzAwRFx1NzY4NFx1N0VEM1x1OEJCQVx1RkYwOFx1OTc2Mlx1Njc3Rlx1NUM1NVx1NzkzQVx1NjVGNlx1OTVGNFx1N0VCRlx1NzUyOFx1RkYwOVx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIEF0dGFjaFJlc3VsdCBleHRlbmRzIFNub3dMdW1hUmVzdWx0IHtcclxuICAvKiogXHU2QkVCXHU3OUQyXHU2NUY2XHU5NUY0XHU2MjMzXHUzMDAyICovXHJcbiAgYXQ6IG51bWJlclxyXG59XHJcblxyXG4vKiogXHU2MzExXHU5MDA5XHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU4RkRCXHU3QTBCXHU3Njg0XHU3RUQzXHU4QkJBXHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgQm90UHJvY2Vzc1BpY2sge1xyXG4gIC8qKiBcdTkwMDlcdTRFMkRcdTc2ODRcdThGREJcdTdBMEJcdUZGMUJudWxsID0gXHU2Q0ExXHU2Q0Q1XHU1Qjg5XHU1MTY4XHU1NzMwXHU5MDA5XHUzMDAyICovXHJcbiAgcHJvYzogU25vd0x1bWFQcm9jZXNzIHwgbnVsbFxyXG4gIC8qKiBcdTZDQTFcdTkwMDlcdTRFMkRcdTY1RjZcdTc2ODRcdTUzOUZcdTU2RTBcdUZGMDhcdTdFRDlcdTRFM0JcdTRFQkFcdTc3MEJcdUZGMDlcdTMwMDIgKi9cclxuICByZWFzb246IHN0cmluZ1xyXG59XHJcblxyXG4vKiogXHU3QkExXHU3NDA2IFNub3dMdW1hIFx1OTcwMFx1ODk4MVx1NzY4NFx1NTkxNlx1OTBFOFx1OEY5M1x1NTE2NVx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIFNub3dMdW1hTWFuYWdlck9wdGlvbnMge1xyXG4gIC8qKiBcdTRFM0JcdTRFQkFcdTU4NkJcdTc2ODQgU25vd0x1bWEgXHU3NkVFXHU1RjU1XHVGRjA4XHU3M0IwXHU1M0Q2XHVGRjFBXHU5NzYyXHU2NzdGXHU2NTM5XHU5MTREXHU3RjZFXHU1NDBFXHU0RTBEXHU3NTI4XHU5MUNEXHU1RUZBXHU3QkExXHU3NDA2XHU1NjY4XHVGRjA5XHUzMDAyICovXHJcbiAgZGlyOiAoKSA9PiBzdHJpbmdcclxuICAvKiogXHU2M0E3XHU1MjM2XHU1M0YwXHU3QUVGXHU1M0UzXHUzMDAyICovXHJcbiAgcG9ydDogKCkgPT4gbnVtYmVyXHJcbiAgLyoqIFx1NjNBN1x1NTIzNlx1NTNGMFx1NUJDNlx1NzgwMVx1MzAwMiAqL1xyXG4gIHBhc3N3b3JkOiAoKSA9PiBzdHJpbmdcclxuICAvKiogXHU0RkREXHU1QjU4XHVGRjA4XHU2MjE2XHU2NTM5XHU2Mzg5XHVGRjA5XHU2M0E3XHU1MjM2XHU1M0YwXHU1QkM2XHU3ODAxXHVGRjFCYXV0bz10cnVlIFx1ODg2OFx1NzkzQVx1NjYyRlx1NjNEMlx1NEVGNlx1ODFFQVx1NTJBOFx1NzUxRlx1NjIxMFx1NzY4NFx1MzAwMiAqL1xyXG4gIHNhdmVQYXNzd29yZDogKHB3OiBzdHJpbmcsIGF1dG86IGJvb2xlYW4pID0+IHZvaWRcclxuICAvKiogXHU2NzNBXHU1NjY4XHU0RUJBIFFRIFx1NTNGN1x1RkYwOFx1NTNFQVx1N0VEOVx1NUI4M1x1NjNBNVx1NTE2NVx1RkYwOVx1MzAwMiAqL1xyXG4gIGJvdFFROiAoKSA9PiBzdHJpbmdcclxuICAvKiogXHU1RjUzXHU1MjREXHU3NTFGXHU2NTQ4XHU3Njg0IE9uZUJvdCBcdTU3MzBcdTU3NDBcdUZGMDhcdTUyMjRcdTY1QURcdTMwMENcdTVERjJcdTdFQ0ZcdTY3MDlcdTVCOUVcdTRGOEJcdTU3MjhcdThERDFcdTMwMERcdTc1MjhcdUZGMDlcdTMwMDIgKi9cclxuICBlbmRwb2ludDogKCkgPT4gT25lQm90RW5kcG9pbnRcclxuICAvKiogXHU2NUU1XHU1RkQ3XHU1MUZBXHU1M0UzXHVGRjA4c25vd2x1bWEgXHU1MzNBXHU1N0RGXHVGRjA5XHUzMDAyICovXHJcbiAgbG9nOiBMb2dTaW5rXHJcbn1cclxuXHJcbi8qKiBcdTVCRjlcdTU5MTZcdTY2QjRcdTk3MzJcdTc2ODRcdTdCQTFcdTc0MDZcdTU2NjhcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBTbm93THVtYU1hbmFnZXIge1xyXG4gIC8qKiBcdTczQjBcdTU3MjhcdTY3MDlcdTZDQTFcdTY3MDlcdTU3MjhcdThGRDBcdTg4NENcdUZGMDhcdTYzQTdcdTUyMzZcdTUzRjBcdTgwRkRcdTU2REVcdThCRERcdUZGMENcdTYyMTZcdTdBRUZcdTUzRTNcdTU3MjhcdTc2RDFcdTU0MkNcdUZGMENcdTYyMTZcdTYzRDJcdTRFRjZcdTU0MkZcdTUyQThcdTc2ODRcdThGREJcdTdBMEJcdThGRDhcdTZEM0JcdTc3NDBcdUZGMDlcdTMwMDIgKi9cclxuICBydW5uaW5nKCk6IFByb21pc2U8Ym9vbGVhbj5cclxuICAvKiogXHU1NDJGXHU1MkE4XHU4QkY3XHU2QzQyXHU4RkQ4XHU2Q0ExXHU3RUQzXHU2NzVGXHVGRjA4XHU5NzYyXHU2NzdGXHU2MjhBXHU2MzA5XHU5NEFFXHU2NjNFXHU3OTNBXHU2MjEwXHUzMDBDXHU2QjYzXHU1NzI4XHU1NDJGXHU1MkE4XHUzMDBEXHVGRjA5XHUzMDAyICovXHJcbiAgaXNTdGFydGluZygpOiBib29sZWFuXHJcbiAgLyoqIFx1NTQyRlx1NTJBOFx1RkYwOFx1OEZERVx1NzBCOVx1NEU1Rlx1NTNFQVx1NEYxQSBzcGF3biBcdTRFMDBcdTZCMjFcdUZGMDlcdTMwMDIgKi9cclxuICBzdGFydCgpOiBQcm9taXNlPFNub3dMdW1hUmVzdWx0PlxyXG4gIC8qKiBcdThCRkIgUVEgXHU4RkRCXHU3QTBCXHU1MjE3XHU4ODY4XHVGRjA4XHU5NzYyXHU2NzdGXHUzMDBDXHU3NzBCXHU3NzBCXHU2NzA5XHU1NEVBXHU0RTlCIFFRIFx1OEZEQlx1N0EwQlx1MzAwRFx1RkYwOVx1MzAwMiAqL1xyXG4gIHByb2Nlc3NlcygpOiBQcm9taXNlPFNub3dMdW1hUHJvY2Vzc1tdPlxyXG4gIC8qKlxyXG4gICAqIFx1OEJBOSBTbm93THVtYSBcdTkxQ0RcdTY1QjBcdTYzQTJcdTZENEJcdTY3RDBcdTRFMkFcdThGREJcdTdBMEJcdTc2N0JcdTVGNTVcdTc2ODRcdThEMjZcdTUzRjdcdUZGMDhcdTVGM0FcdTUyMzZcdTRGNUNcdTVFOUZcdTVCODNcdTc2ODRcdThEMjZcdTUzRjdcdTdGMTNcdTVCNThcdUZGMDlcdTMwMDJcclxuICAgKiBAcGFyYW0gcGlkIFx1OEZEQlx1N0EwQlx1NTNGN1x1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjcwMFx1NjVCMFx1OEZEQlx1N0EwQlx1NEZFMVx1NjA2Rlx1RkYxQlx1NjNBN1x1NTIzNlx1NTNGMFx1NkNBMVx1N0VEOVx1NTZERVx1Njc2NVx1NjVGNlx1NjYyRiBudWxsXHUzMDAyXHJcbiAgICovXHJcbiAgcmVmcmVzaFByb2Nlc3MocGlkOiBudW1iZXIpOiBQcm9taXNlPFNub3dMdW1hUHJvY2VzcyB8IG51bGw+XHJcbiAgLyoqIFx1NTNFQVx1N0VEOVx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1NjNBNVx1NTE2NVx1RkYxQlx1NTIyQlx1NzY4NFx1NTNGN1x1NEUwRFx1NzhCMFx1MzAwMlx1NEYyMCBwaWQgXHU2NUY2XHU1M0VBXHU2M0E1XHU1MTY1XHU4RkQ5XHU0RTAwXHU0RTJBXHU4RkRCXHU3QTBCXHVGRjA4XHU1NDExXHU1QkZDXHU5MDEwXHU4ODRDXHU2M0E1XHU1MTY1XHU3NTI4XHVGRjA5XHUzMDAyICovXHJcbiAgYXR0YWNoQm90KHBpZD86IG51bWJlcik6IFByb21pc2U8QXR0YWNoUmVzdWx0PlxyXG4gIC8qKiBcdTY0QTRcdTk1MDBcdTY3MDBcdThGRDFcdTRFMDBcdTZCMjFcdUZGMDhcdTYyMTZcdTYzMDdcdTVCOUEgcGlkXHVGRjA5XHU3Njg0XHU2M0E1XHU1MTY1XHUzMDAyICovXHJcbiAgdW5sb2FkTGFzdChwaWQ/OiBudW1iZXIpOiBQcm9taXNlPFNub3dMdW1hUmVzdWx0PlxyXG4gIC8qKlxyXG4gICAqIFx1NTQwRVx1NTNGMFx1NUJGOVx1OEQyNlx1RkYwOFx1NzUzMSAvc3RhdHVzIFx1OEY2RVx1OEJFMlx1OUE3MVx1NTJBOFx1RkYwOVx1RkYxQVx1OEJBOVx1MzAwQ1FRIFx1NURGMlx1NjNBNVx1NTE2NVx1MzAwRFx1OERERlx1NEUwQVx1NzcxRlx1NUI5RVx1NzJCNlx1NjAwMVx1MzAwMlxyXG4gICAqIFNub3dMdW1hIFx1NkNBMVx1NTcyOFx1OEREMVx1NjVGNlx1NkNFOFx1NTE2NVx1OTY4Rlx1NEU0Qlx1NkQ4OFx1NTkzMVx1RkYwQ1x1NEY1Q1x1NUU5Rlx1NjVFN1x1N0VEM1x1OEJCQVx1RkYxQlx1NTcyOFx1OEREMVx1NEUxNFx1NjI0Qlx1OTFDQ1x1NjcwOVx1NjcwOVx1NjU0OFx1NzY3Qlx1NUY1NSB0b2tlbiBcdTY1RjZcdTY4MzhcdTVCRjlcdThGREJcdTdBMEJcdTUyMTdcdTg4NjhcdUZGMUFcclxuICAgKiBcdTUzRUFcdTYyOEFcdTMwMENcdThEMjZcdTUzRjdcdTc4NkVcdThCQTRcdTY2MkZcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTMwMERcdTc2ODRcdThGREJcdTdBMEJcdTdCOTdcdTRGNUNcdTVERjJcdTYzQTVcdTUxNjVcdUZGMUJcdThCQTRcdTUxRkFcdTY3NjVcdTRFMERcdTY2MkZcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTc2ODRcdTdBQ0JcdTUyM0JcdTY0QTRcdTk1MDBcdTZDRThcdTUxNjVcdUZGMUJcclxuICAgKiBcdThCQTRcdTRFMERcdTUxRkFcdTUzRjdcdTc2ODRcdTdFRERcdTRFMERcdTUzNDdcdTdFQTdcdTYyMTBcdTVERjJcdTYzQTVcdTUxNjVcdTMwMDJcclxuICAgKiBcdTdFRERcdTRFMERcdTg5RTZcdTUzRDFcdTc2N0JcdTVGNTVcdUZGMUFcdTZDQTEgdG9rZW4gXHU2NUY2XHU1M0VBXHU2MzA5XHU4RkQwXHU4ODRDXHU3MkI2XHU2MDAxXHU1QkY5XHU4RDI2XHUzMDAyXHJcbiAgICogQHBhcmFtIHJ1bm5pbmcgXHU1RjUzXHU1MjREXHU2M0EyXHU2RDRCXHU1MjMwXHU3Njg0IFNub3dMdW1hIFx1OEZEMFx1ODg0Q1x1NzJCNlx1NjAwMVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAqL1xyXG4gIHJlY29uY2lsZUF0dGFjaChydW5uaW5nOiBib29sZWFuKTogUHJvbWlzZTx2b2lkPlxyXG4gIC8qKiBcdThGREVcdTRFMEFcdTRFNEJcdTU0MEVcdTY4MzhcdTVCRjlcdTc2N0JcdTVGNTVcdTc2ODRcdTUzRjdcdUZGMUFcdTRFMERcdTY2MkZcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTVDMzFcdTY0QTRcdTk1MDBcdTkwQTNcdTZCMjFcdTYzQTVcdTUxNjVcdTMwMDIgKi9cclxuICBjb25maXJtTG9naW4odWluOiBzdHJpbmcpOiBQcm9taXNlPGJvb2xlYW4+XHJcbiAgLyoqIFx1NjcwMFx1OEZEMVx1NEUwMFx1NkIyMVx1NURGMlx1NzdFNVx1NzY4NFx1NjNBN1x1NTIzNlx1NTNGMFx1NzY3Qlx1NUY1NVx1N0VEM1x1OEJCQVx1RkYwOFx1NTNFQVx1OEJGQlx1N0YxM1x1NUI1OFx1RkYwQ1x1NEUwRFx1NEYxQVx1ODlFNlx1NTNEMVx1NzY3Qlx1NUY1NVx1RkYwOVx1MzAwMiAqL1xyXG4gIGxvZ2luU3RhdGUoKTogeyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nOyBjb2RlOiBzdHJpbmcgfVxyXG4gIC8qKiBcdTczQjBcdTU3MjhcdTVCNThcdTc2ODRcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQzZcdTc4MDFcdUZGMDhcdTk3NjJcdTY3N0ZcdTMwMENcdTY2M0VcdTc5M0FcdTVCQzZcdTc4MDFcdTMwMERcdTc1MjhcdUZGMENcdTUzRUFcdTU3MjhcdTY3MkNcdTY3M0FcdTk3NjJcdTY3N0ZcdTkxQ0NcdTc3MEJcdTVGOTdcdTUyMzBcdUZGMDlcdTMwMDIgKi9cclxuICBwYXNzd29yZCgpOiBzdHJpbmdcclxuICAvKiogXHU5MUNEXHU3RjZFXHU2M0E3XHU1MjM2XHU1M0YwXHU1QkM2XHU3ODAxXHVGRjFBXHU1MDVDXHU2Mzg5IFNub3dMdW1hIFx1MjE5MiBcdTUyMjBcdTY1RTdcdTUxRURcdTYzNkUgXHUyMTkyIFx1NzUyOFx1NjVCMFx1NUJDNlx1NzgwMVx1OTFDRFx1NTQyRlx1MzAwMiAqL1xyXG4gIHJlc2V0UGFzc3dvcmQoKTogUHJvbWlzZTxTbm93THVtYVJlc3VsdD5cclxuICAvKipcclxuICAgKiBcdTgxRUFcdTYxMDhcdTMwMENcdTYzRDJcdTRFRjZcdTkxNERcdTdGNkVcdTkxQ0NcdTZDQTFcdTY3MDlcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQzZcdTc4MDFcdTMwMDFcdTRGNDYgU25vd0x1bWEgXHU4RkQ4XHU3NTU5XHU3NzQwXHU2NUU3XHU1MUVEXHU2MzZFXHUzMDBEXHVGRjFBXHJcbiAgICogXHU2NUU3XHU1QkM2XHU3ODAxXHU1REYyXHU2NUUwXHU0RUNFXHU1Rjk3XHU3N0U1XHVGRjBDXHU1M0VBXHU4MEZEXHU1MjIwXHU2Mzg5XHU2NUU3XHU1MUVEXHU2MzZFXHU1RTc2XHU3NTFGXHU2MjEwXHU2NUIwXHU1QkM2XHU3ODAxXHVGRjA4XHU2QjYzXHU1NzI4XHU4RkQwXHU4ODRDXHU2NUY2XHU0RjFBXHU1MTQ4XHU1MDVDXHU2Mzg5XHU1QjgzXHVGRjA5XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NjJGXHU1NDI2XHU1MDVBXHU0RTg2XHU4MUVBXHU2MTA4XHVGRjA4dHJ1ZSBcdTg4NjhcdTc5M0FcdTY1RTdcdTUxRURcdTYzNkVcdTVERjJcdTUyMjBcdTMwMDFcdTY1QjBcdTVCQzZcdTc4MDFcdTVERjJcdTRGRERcdTVCNThcdUZGMENcdTkxQ0RcdTU0MkYgU25vd0x1bWEgXHU1NDBFXHU3NTFGXHU2NTQ4XHVGRjA5XHUzMDAyXHJcbiAgICovXHJcbiAgaGVhbE1pc3NpbmdQYXNzd29yZCgpOiBQcm9taXNlPGJvb2xlYW4+XHJcbiAgLyoqIFx1NkUwNVx1N0E3QVx1NjcyQ1x1NkIyMVx1NEYxQVx1OEJERFx1NzY4NFx1N0YxM1x1NUI1OFx1RkYwOFx1NjNBNVx1NTE2NVx1N0VEM1x1OEJCQSAvIFx1NjYzNVx1NzlGMCAvIFx1NjNBN1x1NTIzNlx1NTNGMCB0b2tlblx1RkYwOVx1RkYwQ1x1NEUwRFx1NTJBOFx1NkI2M1x1NTcyOFx1OEZEMFx1ODg0Q1x1NzY4NFx1OEZEQlx1N0EwQlx1MzAwMiAqL1xyXG4gIHJlc2V0KCk6IHZvaWRcclxuICAvKiogXHU2M0QyXHU0RUY2XHU1Mzc4XHU4RjdEXHU2NUY2XHU4QzAzXHU3NTI4XHVGRjFBXHU1M0VBXHU1MTczXHU2Mzg5XHU4MUVBXHU1REYxXHU1NDJGXHU1MkE4XHU3Njg0XHU5MEEzXHU0RTJBXHU4RkRCXHU3QTBCXHUzMDAyICovXHJcbiAgZGlzcG9zZSgpOiB2b2lkXHJcbiAgLyoqIFx1NjNEMlx1NEVGNlx1NTQyRlx1NTJBOFx1NzY4NFx1OTBBM1x1NEUyQSBTbm93THVtYSBcdThGREJcdTdBMEJcdUZGMDhcdTk3NjJcdTY3N0ZcdTYzNkVcdTZCNjRcdTUxQjNcdTVCOUFcdTg5ODFcdTRFMERcdTg5ODFcdTY2M0VcdTc5M0FcdTMwMENcdTUwNUNcdTZCNjJcdTMwMERcdUZGMDlcdTMwMDIgKi9cclxuICByZWFkb25seSBvd25zUHJvY2VzczogYm9vbGVhblxyXG4gIC8qKiBcdTY3MDBcdThGRDFcdTRFMDBcdTZCMjFcdTYzQTVcdTUxNjVcdTc2ODRcdTdFRDNcdThCQkFcdTMwMDIgKi9cclxuICByZWFkb25seSBsYXN0QXR0YWNoOiBBdHRhY2hSZXN1bHRcclxuICAvKiogXHU2NzAwXHU4RkQxXHU0RTAwXHU2QjIxXHU0RUNFXHU4RkRCXHU3QTBCXHU1MjE3XHU4ODY4XHU5MUNDXHU4QkE0XHU1MjMwXHU3Njg0XHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU2NjM1XHU3OUYwXHVGRjA4XHU4RkQ4XHU2Q0ExXHU4QkE0XHU1MjMwXHU1QzMxXHU2NjJGXHU3QTdBXHU0RTMyXHVGRjA5XHUzMDAyICovXHJcbiAgcmVhZG9ubHkgYm90Tmlja25hbWU6IHN0cmluZ1xyXG4gIC8qKiBcdTYzQTdcdTUyMzZcdTUzRjBcdTU3MzBcdTU3NDBcdUZGMDhcdTk3NjJcdTY3N0ZcdTMwMENcdTYyNTNcdTVGMDBcdTYzQTdcdTUyMzZcdTUzRjBcdTMwMERcdTc1MjhcdUZGMDlcdTMwMDIgKi9cclxuICByZWFkb25seSB3ZWJ1aVVybDogc3RyaW5nXHJcbn1cclxuXHJcbi8qKiBcdTdCNDlcdTYzQTdcdTUyMzZcdTUzRjBcdThENzdcdTY3NjVcdTc2ODRcdTY3MDBcdTk1N0ZcdTY1RjZcdTk1RjRcdTRFMEVcdThGNkVcdThCRTJcdTk1RjRcdTk2OTRcdUZGMDhcdTZCRUJcdTc5RDJcdUZGMDlcdTMwMDIgKi9cclxuY29uc3QgU1RBUlRfVElNRU9VVCA9IDIwMDAwXHJcbmNvbnN0IFNUQVJUX0lOVEVSVkFMID0gNTAwXHJcblxyXG4vKiogXHU2M0E1XHU1MTY1XHU3MkI2XHU2MDAxXHU1QkY5XHU4RDI2XHVGRjFBXHU4RkRCXHU3QTBCXHU1MjE3XHU4ODY4XHU2ODM4XHU1QkY5XHU3Njg0XHU2NzAwXHU1QzBGXHU5NUY0XHU5Njk0XHVGRjA4L3N0YXR1cyBcdTRFMjRcdTc5RDJcdTRFMDBcdThGNkVcdUZGMENcdTUyMkJcdTZCQ0ZcdThGNkVcdTkwRkRcdTYyNTNcdTYyNzBcdTYzQTdcdTUyMzZcdTUzRjBcdUZGMDlcdTMwMDIgKi9cclxuY29uc3QgUkVDT05DSUxFX0lOVEVSVkFMID0gNTAwMFxyXG4vKiogXHU2M0E1XHU1MTY1XHU3MkI2XHU2MDAxXHU1QkY5XHU4RDI2XHVGRjFBXHU1MjFBXHU2M0E1XHU1MTY1XHU2MjEwXHU1MjlGXHU3Njg0XHU1QkJEXHU5NjUwXHU2NzFGXHVGRjA4XHU2QkVCXHU3OUQyXHVGRjA5XHVGRjBDaG9vayBcdThGREVcdTYzQTVcdThGRDhcdTZDQTFcdTVFRkFcdTU5N0RcdTc2ODRcdThGRDlcdTUxRTBcdTc5RDJcdTUxODVcdTUzRUFcdTg4NjVcdTRFMERcdTRGNUNcdTVFOUZcdTMwMDIgKi9cclxuY29uc3QgUkVDT05DSUxFX0dSQUNFID0gMTUwMDBcclxuXHJcbi8qKiBcdThGNkNcdTUzRDEgU25vd0x1bWEgXHU4RjkzXHU1MUZBXHU2NUY2XHU0RkREXHU3NTU5XHU3Njg0XHU4ODRDXHVGRjFBXHU1NDRBXHU4QjY2L1x1OTUxOVx1OEJFRlx1MzAwMVx1NjNBNVx1NTE2NVx1NkQ0MVx1N0EwQlx1RkYwOEhvb2tcdUZGMDlcdTMwMDFPbmVCb3QgXHU3MkI2XHU2MDAxXHU0RTBFXHU1NDJGXHU1MkE4XHU2ODA3XHU4QkIwXHUzMDAyICovXHJcbmNvbnN0IFJFTEFZX0tFRVAgPSAvXFxiKD86V0FSTnxFUlJPUnxGQVRBTClcXGJ8XFxbSG9va1xcXXxcXFtPbmVCb3RbLlxcXV18U25vd0x1bWEgc3RhcnRpbmcvXHJcbi8qKiBcdTdGQTRcdTYyMTBcdTU0NThcdTk4ODRcdTcwRURcdTUzRUFcdTU3MjhcdTU5MzFcdThEMjVcdTY1RjZcdTRGRERcdTc1NTlcdUZGMUFmYWlsZWQ9MCBcdTY2MkZcdTRGOEJcdTg4NENcdTdFREZcdThCQTFcdUZGMENcdTZDQTFcdTY3MDlcdTYzOTJcdTk2OUNcdTRFRjdcdTUwM0NcdTMwMDIgKi9cclxuY29uc3QgUkVMQVlfV0FSTVVQX0ZBSUxFRCA9IC9tZW1iZXIgd2FybXVwIGNvbXBsZXRlZC4qZmFpbGVkPVsxLTldL1xyXG5cclxuLyoqXHJcbiAqIFx1N0I0OVx1NEUwMFx1NEUwQlx1MzAwMlxyXG4gKiBAcGFyYW0gbXMgXHU2QkVCXHU3OUQyXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NTIzMFx1NzBCOVx1NTQwRSByZXNvbHZlXHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiBzbGVlcChtczogbnVtYmVyKTogUHJvbWlzZTx2b2lkPiB7XHJcbiAgcmV0dXJuIG5ldyBQcm9taXNlKChyZXNvbHZlKSA9PiB7XHJcbiAgICBzZXRUaW1lb3V0KHJlc29sdmUsIG1zKVxyXG4gIH0pXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBTbm93THVtYSBcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQzZcdTc4MDFcdTc2ODRcdTVGM0FcdTVFQTZcdTg5ODFcdTZDNDJcdUZGMDhcdTU0OENcdTVCODNcdTgxRUFcdTVERjFcdTc2ODRcdTg5QzRcdTUyMTlcdTRFMDBcdTgxRjRcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIHB3IFx1NUY4NVx1NjhDMFx1NjdFNVx1NzY4NFx1NUJDNlx1NzgwMVx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTZDQTFcdTZFRTFcdThEQjNcdTc2ODRcdTkwQTNcdTUxRTBcdTY3NjFcdUZGMUJcdTdBN0FcdTY1NzBcdTdFQzQgPSBcdTU0MDhcdTY4M0NcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBwYXNzd29yZFByb2JsZW1zKHB3OiBzdHJpbmcpOiBzdHJpbmdbXSB7XHJcbiAgY29uc3QgdGV4dCA9IFN0cmluZyhwdyB8fCAnJylcclxuICBjb25zdCBydWxlczogQXJyYXk8W2Jvb2xlYW4sIHN0cmluZ10+ID0gW1xyXG4gICAgW3RleHQubGVuZ3RoID49IDEwLCAnXHU4MUYzXHU1QzExIDEwIFx1NEY0RCddLFxyXG4gICAgWy9bYS16XS8udGVzdCh0ZXh0KSwgJ1x1ODk4MVx1NjcwOVx1NUMwRlx1NTE5OVx1NUI1N1x1NkJDRCddLFxyXG4gICAgWy9bQS1aXS8udGVzdCh0ZXh0KSwgJ1x1ODk4MVx1NjcwOVx1NTkyN1x1NTE5OVx1NUI1N1x1NkJDRCddLFxyXG4gICAgWy9bXkEtWmEtejAtOVxcc10vLnRlc3QodGV4dCksICdcdTg5ODFcdTY3MDlcdTdCMjZcdTUzRjdcdUZGMDhcdTZCRDRcdTU5ODIgISBAICNcdUZGMDknXSxcclxuICAgIFshL1xccy8udGVzdCh0ZXh0KSwgJ1x1NEUwRFx1ODBGRFx1NjcwOVx1N0E3QVx1NjgzQyddLFxyXG4gIF1cclxuICByZXR1cm4gcnVsZXMuZmlsdGVyKChbb2tdKSA9PiAhb2spLm1hcCgoWywgd2h5XSkgPT4gd2h5KVxyXG59XHJcblxyXG4vKipcclxuICogXHU3NTFGXHU2MjEwXHU2RUUxXHU4REIzIFNub3dMdW1hIFx1ODlDNFx1NTIxOVx1NzY4NFx1NUYzQVx1NUJDNlx1NzgwMVx1RkYxQVx1MjI2NTEwIFx1NEY0RFx1MzAwMVx1NjcwOVx1NTkyN1x1NUMwRlx1NTE5OVx1NTQ4Q1x1N0IyNlx1NTNGN1x1MzAwMVx1NjVFMFx1N0E3QVx1NjgzQ1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTVCQzZcdTc4MDFcdUZGMDhcdTRFMERcdTg5ODFcdTUxOTlcdThGREJcdTY1RTVcdTVGRDdcdUZGMDlcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBnZW5lcmF0ZVBhc3N3b3JkKCk6IHN0cmluZyB7XHJcbiAgY29uc3QgYm9keSA9IHJhbmRvbUJ5dGVzKDE4KS50b1N0cmluZygnYmFzZTY0dXJsJykucmVwbGFjZSgvWy1fXS9nLCAnJylcclxuICByZXR1cm4gYEFiJHtib2R5LnNsaWNlKDAsIDE2KX0jOSFgXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTUzRUFcdTYzMTFcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTYyNDBcdTU3MjhcdTc2ODRcdTkwQTNcdTRFMkEgUVEgXHU4RkRCXHU3QTBCXHUzMDAyXHU4QkM2XHU1MjJCXHU0RTBEXHU1MUZBXHU2NzY1XHU1QzMxXHU4RkQ0XHU1NkRFIG51bGxcdUZGMDhcdTVCODFcdTUzRUZcdTRFMERcdTYzQTVcdTUxNjVcdUZGMDlcdTMwMDJcclxuICpcclxuICogXHU4QkE0XHU0RTBEXHU1MUZBXHU1M0Y3XHU3Njg0XHU4RkRCXHU3QTBCXHU0RTBEXHU2M0E1XHU1MTY1XHVGRjFBUVEgXHU5MDAwXHU1MUZBXHU3NjdCXHU1RjU1XHU1NDBFXHU4RkRCXHU3QTBCXHU4RkQ4XHU1NzI4XHVGRjBDXHU0RjQ2IFNub3dMdW1hIFx1OEJBNFx1NEUwRFx1NTFGQVx1NUI4M1x1NzY3Qlx1NUY1NVx1NzY4NFx1NjYyRlx1NTRFQVx1NEUyQVx1NTNGN1x1RkYwQ1xyXG4gKiBcdTYzQTVcdThGREJcdTUzQkJcdTUzRUFcdTRGMUFcdTVGOTdcdTUyMzBcdTRFMDBcdTRFMkFcdThGREVcdTRFMERcdTRFMEFcdTc2ODQgaG9va1x1RkYwQ1x1OEZEOFx1NEYxQVx1NjI4QVx1MzAwQ1x1NkNBMVx1NjNBNVx1NEUwQVx1MzAwRFx1OTUxOVx1NjJBNVx1NjIxMFx1MzAwQ1x1NURGMlx1NjNBNVx1NTE2NVx1MzAwRFx1MzAwMlxyXG4gKiBcdTVERjJcdTdFQ0ZcdThCQTRcdTUxRkFcdTY2MkZcdTUyMkJcdTc2ODRcdTUzRjdcdTc2ODRcdThGREJcdTdBMEJcdTZDMzhcdThGRENcdTRFMERcdTc4QjBcdTMwMDJcclxuICogQHBhcmFtIGxpc3QgXHU2M0E3XHU1MjM2XHU1M0YwXHU3RUQ5XHU3Njg0XHU4RkRCXHU3QTBCXHU1MjE3XHU4ODY4XHUzMDAyXHJcbiAqIEBwYXJhbSBib3RVaW4gXHU2NzNBXHU1NjY4XHU0RUJBIFFRIFx1NTNGN1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTkwMDlcdTRFMkRcdTc2ODRcdThGREJcdTdBMEJcdTRFMEVcdThCRjRcdTY2MEVcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBwaWNrQm90UHJvY2VzcyhsaXN0OiByZWFkb25seSBTbm93THVtYVByb2Nlc3NbXSwgYm90VWluOiBzdHJpbmcpOiBCb3RQcm9jZXNzUGljayB7XHJcbiAgY29uc3QgYm90ID0gU3RyaW5nKGJvdFVpbiB8fCAnJykudHJpbSgpXHJcbiAgY29uc3QgYWxsID0gWy4uLmxpc3RdXHJcbiAgY29uc3QgbWluZSA9IGFsbC5maWx0ZXIoKGl0ZW0pID0+IGl0ZW0udWluID09PSBib3QpXHJcbiAgaWYgKG1pbmUubGVuZ3RoID4gMSkgcmV0dXJuIHsgcHJvYzogbnVsbCwgcmVhc29uOiAnXHU2NzA5XHU1OTFBXHU0RTJBXHU4RkRCXHU3QTBCXHU1OEYwXHU3OUYwXHU2NjJGXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHVGRjBDXHU0RTNBXHU1Qjg5XHU1MTY4XHU4RDc3XHU4OUMxXHU0RTBEXHU2M0E1XHU1MTY1JyB9XHJcbiAgY29uc3Qgb25seSA9IG1pbmVbMF1cclxuICBpZiAob25seSkgcmV0dXJuIHsgcHJvYzogb25seSwgcmVhc29uOiAnJyB9XHJcbiAgY29uc3QgdW5rbm93biA9IGFsbC5maWx0ZXIoKGl0ZW0pID0+ICFpdGVtLnVpbilcclxuICBpZiAodW5rbm93bi5sZW5ndGggPiAxKSB7XHJcbiAgICByZXR1cm4ge1xyXG4gICAgICBwcm9jOiBudWxsLFxyXG4gICAgICByZWFzb246XHJcbiAgICAgICAgJ1Nub3dMdW1hIFx1OEJBNFx1NEUwRFx1NTFGQVx1OEZEOVx1NTFFMFx1NEUyQSBRUSBcdThGREJcdTdBMEJcdTc2N0JcdTVGNTVcdTc2ODRcdTY2MkZcdTU0RUFcdTRFMkFcdTUzRjdcdUZGMENcdTRFM0FcdTVCODlcdTUxNjhcdThENzdcdTg5QzFcdTRFMERcdTYzQTVcdTUxNjVcdTMwMDJcdTUzRUFcdTVGMDBcdTc3NDBcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTkwQTNcdTRFMkEgUVEgXHU1MThEXHU3MEI5XHU0RTAwXHU2QjIxXHUzMDBDXHU2M0E1XHU1MTY1XHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHUzMDBEJyxcclxuICAgIH1cclxuICB9XHJcbiAgY29uc3QgbG9uZSA9IHVua25vd25bMF1cclxuICBpZiAobG9uZSkge1xyXG4gICAgcmV0dXJuIHtcclxuICAgICAgcHJvYzogbnVsbCxcclxuICAgICAgcmVhc29uOiBgJHtsb25lLnBpZH0gXHU4RkRCXHU3QTBCXHU3Njg0IFFRIFx1NjcyQVx1NzY3Qlx1NUY1NVx1RkYwQ1x1OEJGN1x1NTE0OFx1NzY3Qlx1NUY1NSAke2JvdH0gXHU3Njg0IFFRIFx1NUJBMlx1NjIzN1x1N0FFRmAsXHJcbiAgICB9XHJcbiAgfVxyXG4gIHJldHVybiB7IHByb2M6IG51bGwsIHJlYXNvbjogYFx1OEJGN1x1NjI1M1x1NUYwMCAke2JvdH0gXHU3Njg0IFFRIFx1NUJBMlx1NjIzN1x1N0FFRmAgfVxyXG59XHJcblxyXG4vKipcclxuICogXHU2MjhBXHUzMDBDXHU4QkZCIFFRIFx1OEZEQlx1N0EwQlx1NTIxN1x1ODg2OFx1NTkzMVx1OEQyNVx1MzAwRFx1NzY4NFx1OTUxOVx1OEJFRlx1N0ZGQlx1NjIxMFx1NEUzQlx1NEVCQVx1ODBGRFx1NjRDRFx1NEY1Q1x1NzY4NFx1OEJERFx1RkYxQVxyXG4gKiBcdTVCQzZcdTc4MDFcdTVCRjlcdTRFMERcdTRFMEFcdUZGMDh1bmF1dGhvcml6ZWRcdUZGMDlcdTY1RjZcdUZGMENcdTVGMTVcdTVCRkNcdTRFM0JcdTRFQkFcdTUzQkJcdTk3NjJcdTY3N0ZcdTcwQjlcdTMwMENcdTkxQ0RcdTdGNkVcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQzZcdTc4MDFcdTMwMERcdUZGMENcdTgwMENcdTRFMERcdTY2MkZcdTUzRUFcdTc1MjlcdTRFMDBcdTUzRTVcdTMwMENcdTVCQzZcdTc4MDFcdTk1MTlcdThCRUZcdTMwMERcdTMwMDJcclxuICogQHBhcmFtIGVycm9yIFx1NjM1NVx1ODNCN1x1NTIzMFx1NzY4NFx1OTUxOVx1OEJFRlx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTdFRDlcdTRFM0JcdTRFQkFcdTc3MEJcdTc2ODRcdThCRjRcdTY2MEVcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBkZXNjcmliZVByb2Nlc3NMaXN0RXJyb3IoZXJyb3I6IHVua25vd24pOiBzdHJpbmcge1xyXG4gIGNvbnN0IG1lc3NhZ2UgPSAoZXJyb3IgYXMgRXJyb3IpLm1lc3NhZ2VcclxuICBpZiAoZXJyb3IgaW5zdGFuY2VvZiBTbm93THVtYVdlYlVpRXJyb3IgJiYgZXJyb3IuY29kZSA9PT0gJ3VuYXV0aG9yaXplZCcpIHtcclxuICAgIHJldHVybiBgJHttZXNzYWdlfVx1RkYxQVx1NjNEMlx1NEVGNlx1NEZERFx1NUI1OFx1NzY4NFx1NUJDNlx1NzgwMVx1NTQ4Q1x1NUY1M1x1NTI0RFx1NTQyRlx1NTJBOFx1NzY4NCBTbm93THVtYSBcdTc2ODRcdTVCQzZcdTc4MDFcdTRFMERcdTRFMDBcdTgxRjRcdUZGMENcdThCRjdcdTcwQjlcdTUxRkJcdTMwMENcdTkxQ0RcdTdGNkVcdTVCQzZcdTc4MDFcdTMwMERgXHJcbiAgfVxyXG4gIHJldHVybiBtZXNzYWdlXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTUyMUJcdTVFRkEgU25vd0x1bWEgXHU3QkExXHU3NDA2XHU1NjY4XHUzMDAyXHJcbiAqIEBwYXJhbSBvcHRpb25zIFx1ODlDMSBTbm93THVtYU1hbmFnZXJPcHRpb25zXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1N0JBMVx1NzQwNlx1NTY2OFx1NUI5RVx1NEY4Qlx1RkYwOFx1OEZEQlx1N0EwQlx1NTNFNVx1NjdDNFx1NTQ4Q1x1NjNBN1x1NTIzNlx1NTNGMCB0b2tlbiBcdTkwRkRcdTVDMDFcdTg4QzVcdTU3MjhcdTk1RURcdTUzMDVcdTkxQ0NcdUZGMDlcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBjcmVhdGVTbm93THVtYU1hbmFnZXIob3B0aW9uczogU25vd0x1bWFNYW5hZ2VyT3B0aW9ucyk6IFNub3dMdW1hTWFuYWdlciB7XHJcbiAgY29uc3QgeyBkaXIsIHBvcnQsIGJvdFFRLCBlbmRwb2ludCwgbG9nIH0gPSBvcHRpb25zXHJcbiAgY29uc3Qgd2VidWk6IFNub3dMdW1hV2ViVWkgPSBjcmVhdGVTbm93THVtYVdlYlVpKHsgcG9ydCwgcGFzc3dvcmQ6IG9wdGlvbnMucGFzc3dvcmQgfSlcclxuICAvKiogXHU2M0QyXHU0RUY2XHU4MUVBXHU1REYxXHU1NDJGXHU1MkE4XHU3Njg0XHU4RkRCXHU3QTBCXHVGRjFCbnVsbCA9IFx1NEUwRFx1NjYyRlx1NjIxMVx1NEVFQ1x1NTQyRlx1NTJBOFx1NzY4NFx1RkYwQ1x1NjIxNlx1ODAwNVx1NURGMlx1N0VDRlx1OTAwMFx1NTFGQVx1NEU4Nlx1MzAwMiAqL1xyXG4gIGxldCBjaGlsZDogQ2hpbGRQcm9jZXNzIHwgbnVsbCA9IG51bGxcclxuICAvKiogXHU2QjYzXHU1NzI4XHU1NDJGXHU1MkE4XHU0RTJEXHU3Njg0XHU5MEEzXHU0RTAwXHU2QjIxXHU4QzAzXHU3NTI4XHVGRjA4XHU4RkRFXHU3MEI5XHU2MzA5XHU5NEFFXHU2NUY2XHU1OTBEXHU3NTI4XHU1QjgzXHVGRjBDXHU0RTBEXHU5MUNEXHU1OTBEIHNwYXduXHVGRjA5XHUzMDAyICovXHJcbiAgbGV0IHBlbmRpbmc6IFByb21pc2U8U25vd0x1bWFSZXN1bHQ+IHwgbnVsbCA9IG51bGxcclxuICAvKiogXHU2NzAwXHU4RkQxXHU0RTAwXHU2QjIxXHU2M0E1XHU1MTY1XHU3Njg0XHU3RUQzXHU4QkJBXHUzMDAyICovXHJcbiAgbGV0IGxhc3RBdHRhY2g6IEF0dGFjaFJlc3VsdCA9IHsgYXQ6IDAsIG9rOiBmYWxzZSwgbWVzc2FnZTogJycgfVxyXG4gIC8qKiBcdThCQTRcdTRFMERcdTUxRkFcdTUzRjdcdTMwMDFcdTk3NjBcdTRFOEJcdTU0MEVcdTY4MzhcdTVCRjlcdTYyNERcdTYzQTVcdTUxNjVcdTc2ODRcdThGREJcdTdBMEJcdUZGMDhcdTVGNTNcdTUyNERcdTYzQTVcdTUxNjVcdTZENDFcdTdBMEJcdTRFMERcdTRGMUFcdTRFQTdcdTc1MUZcdUZGMENcdTc1NTlcdTdFRDkgT25lQm90IFx1OEZERVx1NjNBNVx1NUM0Mlx1NjNBNVx1NEUwQVx1NTQwRVx1NzY4NFx1NjgzOFx1NUJGOVx1RkYwOVx1MzAwMiAqL1xyXG4gIGxldCBwZW5kaW5nVmVyaWZ5OiBudW1iZXIgfCBudWxsID0gbnVsbFxyXG4gIC8qKiBcdTY3MkNcdTZCMjFcdTc1MzFcdTYyMTFcdTRFRUNcdTYzQTVcdTUxNjVcdTc2ODRcdTkwQTNcdTRFMkFcdThGREJcdTdBMEJcdTUzRjdcdUZGMDhcdTUyMDdcdTYzNjJcdTUyQTlcdTc0MDZcdTUzRjdcdTMwMDFcdTY0QTRcdTk1MDBcdTYzQTVcdTUxNjVcdTY1RjZcdTc1MjhcdUZGMDlcdTMwMDIgKi9cclxuICBsZXQgbGFzdEluamVjdGVkUGlkOiBudW1iZXIgfCBudWxsID0gbnVsbFxyXG4gIC8qKiBcdTdGMTNcdTVCNThcdTkxQ0NcdTc2ODRcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTY2MzVcdTc5RjBcdUZGMDgvc3RhdHVzIFx1NjYyRlx1NTQwQ1x1NkI2NVx1NjJGQ1x1NzY4NFx1RkYwQ1x1NTNFQVx1ODBGRFx1OEJGQlx1N0YxM1x1NUI1OFx1RkYwOVx1MzAwMiAqL1xyXG4gIGxldCBib3ROaWNrbmFtZSA9ICcnXHJcbiAgLyoqIFx1OEZEOVx1NEUyQVx1NjYzNVx1NzlGMFx1NUJGOVx1NUU5NFx1NzY4NFx1NjYyRlx1NTRFQVx1NEUyQVx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1RkYxQlx1NjM2Mlx1NEU4Nlx1NTNGN1x1NUMzMVx1NEY1Q1x1NUU5Rlx1NjVFN1x1NjYzNVx1NzlGMFx1MzAwMiAqL1xyXG4gIGxldCBib3ROaWNrbmFtZUZvciA9ICcnXHJcbiAgLyoqIFx1NEUwQVx1NEUwMFx1NkIyMVx1NjgzOFx1NUJGOVx1OEZEQlx1N0EwQlx1NTIxN1x1ODg2OFx1NzY4NFx1NjVGNlx1OTVGNFx1RkYwOFx1NUJGOVx1OEQyNlx1ODI4Mlx1NkQ0MVx1NzUyOFx1RkYwOVx1MzAwMiAqL1xyXG4gIGxldCBsYXN0UmVjb25jaWxlQXQgPSAwXHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NEVDRVx1OEZEQlx1N0EwQlx1NTIxN1x1ODg2OFx1OTFDQ1x1OEJBNFx1NEUwMFx1OTA0RFx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1NzY4NFx1NjYzNVx1NzlGMFx1RkYwQ1x1NTE5OVx1OEZEQlx1N0YxM1x1NUI1OFx1MzAwMlxyXG4gICAqIEBwYXJhbSBsaXN0IFNub3dMdW1hIFx1NzcwQlx1NTIzMFx1NzY4NCBRUSBcdThGREJcdTdBMEJcdTUyMTdcdTg4NjhcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiByZW1lbWJlckJvdE5pY2tuYW1lKGxpc3Q6IFNub3dMdW1hUHJvY2Vzc1tdKTogdm9pZCB7XHJcbiAgICBjb25zdCBib3QgPSBib3RRUSgpXHJcbiAgICBpZiAoYm90Tmlja25hbWVGb3IgIT09IGJvdCkge1xyXG4gICAgICBib3ROaWNrbmFtZSA9ICcnXHJcbiAgICAgIGJvdE5pY2tuYW1lRm9yID0gYm90XHJcbiAgICB9XHJcbiAgICBjb25zdCBmb3VuZCA9IGxpc3QuZmluZCgoaXRlbSkgPT4gaXRlbS51aW4gPT09IGJvdCAmJiBpdGVtLm5pY2tuYW1lKVxyXG4gICAgaWYgKGZvdW5kKSBib3ROaWNrbmFtZSA9IGZvdW5kLm5pY2tuYW1lXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTYzRDJcdTRFRjZcdTU0MkZcdTUyQThcdTc2ODRcdTkwQTNcdTRFMkFcdThGREJcdTdBMEJcdThGRDhcdTZEM0JcdTc3NDBcdTU0MTdcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdThGREJcdTdBMEJcdTVCNThcdTU3MjhcdTRFMTRcdTZDQTFcdTkwMDBcdTUxRkFcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBhbGl2ZSgpOiBib29sZWFuIHtcclxuICAgIHJldHVybiBCb29sZWFuKGNoaWxkICYmIGNoaWxkLmV4aXRDb2RlID09PSBudWxsICYmICFjaGlsZC5raWxsZWQpXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTdGNTFcdTUxNzNcdTdBRUZcdTUzRTMvXHU2M0E1XHU1M0UzXHU2NzA5XHU2Q0ExXHU2NzA5XHU1NENEXHU1RTk0XHVGRjA4XHU4MEZEXHU1NENEXHU1RTk0ID0gXHU1REYyXHU3RUNGXHU2NzA5XHU1QjlFXHU0RjhCXHU1NzI4XHU4REQxXHVGRjBDXHU1MjJCXHU4RDc3XHU3QjJDXHU0RThDXHU0RTJBXHVGRjA5XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NjJGXHU1NDI2XHU1REYyXHU1NzI4XHU4RkQwXHU4ODRDXHUzMDAyXHJcbiAgICovXHJcbiAgYXN5bmMgZnVuY3Rpb24gcHJvYmVMaXN0ZW5pbmcoKTogUHJvbWlzZTxib29sZWFuPiB7XHJcbiAgICBpZiAoYXdhaXQgZ2F0ZXdheUhlYWx0aHkoZW5kcG9pbnQoKSkpIHJldHVybiB0cnVlXHJcbiAgICBjb25zdCB0YXJnZXQgPSBlbmRwb2ludEhvc3RQb3J0KGVuZHBvaW50KCkuaHR0cFVybCkgPz8gZW5kcG9pbnRIb3N0UG9ydChlbmRwb2ludCgpLndzVXJsKVxyXG4gICAgcmV0dXJuIHRhcmdldCA/IHBvcnRPcGVuKHRhcmdldCkgOiBmYWxzZVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU2MjdFXHU1MUZBXHU1MzYwXHU3NzQwXHU2M0E3XHU1MjM2XHU1M0YwXHU3QUVGXHU1M0UzXHUzMDAxXHU0RTE0XHU3ODZFXHU1QjlFXHU2NjJGXHU5MTREXHU3RjZFXHU3NkVFXHU1RjU1XHU5MUNDXHU5MEEzXHU0RUZEIFNub3dMdW1hIFx1NzY4NFx1OEZEQlx1N0EwQlx1RkYwOFx1OTFDRFx1N0Y2RVx1NUJDNlx1NzgwMVx1NjVGNlx1ODk4MVx1NTE0OFx1NTA1Q1x1NjM4OVx1NUI4M1x1RkYwOVx1MzAwMlxyXG4gICAqIFx1NTNFQVx1OEJBNFx1OERFRlx1NUY4NFx1NTcyOCBTbm93THVtYSBcdTc2RUVcdTVGNTVcdTRFMEJcdTc2ODRcdThGREJcdTdBMEJcdUZGMUFcdTUyMkJcdTc2ODRcdTdBMEJcdTVFOEZcdTUzNjBcdTc3NDBcdThGRDlcdTRFMkFcdTdBRUZcdTUzRTNcdTVDMzFcdTRFMERcdTUyQThcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdThGREJcdTdBMEJcdTUzRjdcdUZGMUJcdTYyN0VcdTRFMERcdTUyMzBcdTdFRDkgMFx1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIGZpbmRSdW5uaW5nUGlkKCk6IFByb21pc2U8bnVtYmVyPiB7XHJcbiAgICBjb25zdCBpbnN0ID0gZGV0ZWN0SW5zdGFsbChkaXIoKSlcclxuICAgIGlmICghaW5zdC5pbnN0YWxsZWQpIHJldHVybiAwXHJcbiAgICBjb25zdCBvdXQgPSBhd2FpdCBuZXcgUHJvbWlzZTxzdHJpbmc+KChyZXNvbHZlKSA9PiB7XHJcbiAgICAgIGV4ZWNGaWxlKCduZXRzdGF0JywgWyctYW5vJywgJy1wJywgJ1RDUCddLCB7IHdpbmRvd3NIaWRlOiB0cnVlIH0sIChlcnJvciwgc3Rkb3V0KSA9PlxyXG4gICAgICAgIHJlc29sdmUoU3RyaW5nKHN0ZG91dCB8fCAnJykpLFxyXG4gICAgICApXHJcbiAgICB9KVxyXG4gICAgY29uc3QgbGluZSA9IG91dFxyXG4gICAgICAuc3BsaXQoL1xccj9cXG4vKVxyXG4gICAgICAuZmluZCgoaXRlbSkgPT4gbmV3IFJlZ0V4cChgMTI3XFxcXC4wXFxcXC4wXFxcXC4xOiR7cG9ydCgpfVxcXFxzK1xcXFxTK1xcXFxzK0xJU1RFTklOR2ApLnRlc3QoaXRlbSkpXHJcbiAgICBjb25zdCBwaWQgPSBOdW1iZXIobGluZSA/IGxpbmUudHJpbSgpLnNwbGl0KC9cXHMrLykucG9wKCkgOiAwKVxyXG4gICAgaWYgKCFwaWQpIHJldHVybiAwXHJcbiAgICBjb25zdCBleGVQYXRoID0gYXdhaXQgbmV3IFByb21pc2U8c3RyaW5nPigocmVzb2x2ZSkgPT4ge1xyXG4gICAgICBleGVjRmlsZShcclxuICAgICAgICAncG93ZXJzaGVsbC5leGUnLFxyXG4gICAgICAgIFsnLU5vUHJvZmlsZScsICctTm9uSW50ZXJhY3RpdmUnLCAnLUNvbW1hbmQnLCBgKEdldC1Qcm9jZXNzIC1JZCAke3BpZH0pLlBhdGhgXSxcclxuICAgICAgICB7IHdpbmRvd3NIaWRlOiB0cnVlIH0sXHJcbiAgICAgICAgKGVycm9yLCBzdGRvdXQpID0+IHJlc29sdmUoU3RyaW5nKHN0ZG91dCB8fCAnJykudHJpbSgpKSxcclxuICAgICAgKVxyXG4gICAgfSlcclxuICAgIHJldHVybiBleGVQYXRoLnRvTG93ZXJDYXNlKCkuc3RhcnRzV2l0aChpbnN0LmRpci50b0xvd2VyQ2FzZSgpKSA/IHBpZCA6IDBcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1ODFFQVx1NjEwOFx1MzAwQ1x1NjNEMlx1NEVGNlx1OTE0RFx1N0Y2RVx1OTFDQ1x1NkNBMVx1NjcwOVx1NjNBN1x1NTIzNlx1NTNGMFx1NUJDNlx1NzgwMVx1MzAwMVx1NEY0NiBTbm93THVtYSBcdThGRDhcdTc1NTlcdTc3NDBcdTY1RTdcdTUxRURcdTYzNkVcdTMwMERcdTMwMDJcclxuICAgKiBcdTUxNzhcdTU3OEJcdTU3M0FcdTY2NkZcdUZGMUFcdTYzRDJcdTRFRjZcdTY1NzBcdTYzNkVcdTc2RUVcdTVGNTVcdTg4QUJcdTZFMDVcdTdBN0EgLyBcdTkxQ0RcdTg4QzVcdUZGMENcdTRGNDYgU25vd0x1bWEgXHU2Q0ExXHU5MUNEXHU4OEM1XHVGRjBDXHU1QjgzXHU3Njg0IGNvbmZpZy93ZWJ1aS5qc29uIFx1OEZEOFx1NTcyOFx1MzAwMlxyXG4gICAqIFx1NjVFN1x1NUJDNlx1NzgwMVx1NkNBMVx1NTczMFx1NjVCOVx1NjI3RVx1NTZERVx1Njc2NVx1RkYwQ1x1NTNFQVx1ODBGRFx1NTA1Q1x1NjM4OVx1NkI2M1x1NTcyOFx1OEZEMFx1ODg0Q1x1NzY4NFx1NUI5RVx1NEY4Qlx1MzAwMVx1NTIyMFx1NjM4OVx1NTFFRFx1NjM2RVx1RkYwQ1x1NTE4RFx1NzUxRlx1NjIxMFx1NEUwMFx1NEUyQVx1NjVCMFx1NUJDNlx1NzgwMVx1NUI1OFx1OEZEQlx1OTE0RFx1N0Y2RVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjYyRlx1NTQyNlx1NTA1QVx1NEU4Nlx1ODFFQVx1NjEwOFx1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIGhlYWxNaXNzaW5nUGFzc3dvcmQoKTogUHJvbWlzZTxib29sZWFuPiB7XHJcbiAgICBpZiAob3B0aW9ucy5wYXNzd29yZCgpKSByZXR1cm4gZmFsc2VcclxuICAgIGNvbnN0IGluc3QgPSBkZXRlY3RJbnN0YWxsKGRpcigpKVxyXG4gICAgaWYgKCFpbnN0Lmluc3RhbGxlZCkgcmV0dXJuIGZhbHNlXHJcbiAgICBjb25zdCBjcmVkZW50aWFsRmlsZSA9IGpvaW4oaW5zdC5kaXIsICdjb25maWcnLCAnd2VidWkuanNvbicpXHJcbiAgICBpZiAoIWV4aXN0c1N5bmMoY3JlZGVudGlhbEZpbGUpKSByZXR1cm4gZmFsc2VcclxuICAgIC8vIFx1NTFFRFx1NjM2RVx1NTNFQVx1NTcyOFx1NTQyRlx1NTJBOFx1NjVGNlx1OEJGQlx1NTNENlx1RkYxQVx1NEUwRFx1OTFDRFx1NTQyRlx1NUMzMVx1NjM2Mlx1NEUwRFx1NjM4OVx1NUJDNlx1NzgwMVx1RkYwQ1x1NjI0MFx1NEVFNVx1NTE0OFx1NjI4QVx1NkI2M1x1NTcyOFx1OEZEMFx1ODg0Q1x1NzY4NFx1NUI5RVx1NEY4Qlx1NTA1Q1x1NjM4OVxyXG4gICAgaWYgKGNoaWxkKSB7XHJcbiAgICAgIHRyeSB7XHJcbiAgICAgICAgY2hpbGQua2lsbCgpXHJcbiAgICAgIH0gY2F0Y2gge1xyXG4gICAgICAgIC8vIFx1NURGMlx1N0VDRlx1OTAwMFx1NEU4NlxyXG4gICAgICB9XHJcbiAgICB9IGVsc2UgaWYgKGF3YWl0IHdlYnVpLnJ1bm5pbmcoKSkge1xyXG4gICAgICBjb25zdCBwaWQgPSBhd2FpdCBmaW5kUnVubmluZ1BpZCgpXHJcbiAgICAgIGlmICghcGlkKSByZXR1cm4gZmFsc2UgLy8gXHU3QUVGXHU1M0UzXHU4OEFCXHU1MjJCXHU3Njg0XHU3QTBCXHU1RThGXHU1MzYwXHU3NzQwXHVGRjBDXHU1MjJCXHU0RTcxXHU1MkE4XHJcbiAgICAgIHRyeSB7XHJcbiAgICAgICAgcHJvY2Vzcy5raWxsKHBpZClcclxuICAgICAgfSBjYXRjaCAoZXJyb3IpIHtcclxuICAgICAgICBsb2cud2FybihgXHU4MUVBXHU2MTA4XHU2M0E3XHU1MjM2XHU1M0YwXHU1QkM2XHU3ODAxXHU1OTMxXHU4RDI1XHVGRjFBXHU1MDVDXHU0RTBEXHU2Mzg5IFNub3dMdW1hXHVGRjA4JHsoZXJyb3IgYXMgRXJyb3IpLm1lc3NhZ2V9XHVGRjA5YClcclxuICAgICAgICByZXR1cm4gZmFsc2VcclxuICAgICAgfVxyXG4gICAgfVxyXG4gICAgZm9yIChsZXQgaSA9IDA7IGkgPCAyMCAmJiAoYXdhaXQgd2VidWkucnVubmluZygpKTsgaSArPSAxKSBhd2FpdCBzbGVlcCg1MDApXHJcbiAgICB0cnkge1xyXG4gICAgICB1bmxpbmtTeW5jKGNyZWRlbnRpYWxGaWxlKVxyXG4gICAgfSBjYXRjaCB7XHJcbiAgICAgIC8vIFx1NTIyMFx1NEUwRFx1NjM4OVx1NUMzMVx1N0VFN1x1N0VFRFx1NzUxRlx1NjIxMFx1NUJDNlx1NzgwMVx1RkYwQ1x1NEUwQlx1NkIyMVx1NTQyRlx1NTJBOFx1NTNFRlx1ODBGRFx1NEVDRFx1NzEzNlx1NzY3Qlx1NUY1NVx1NEUwRFx1NEUwQVxyXG4gICAgfVxyXG4gICAgb3B0aW9ucy5zYXZlUGFzc3dvcmQoZ2VuZXJhdGVQYXNzd29yZCgpLCB0cnVlKVxyXG4gICAgd2VidWkucmVzZXRUb2tlbigpXHJcbiAgICBsb2cuaW5mbygnXHU5MTREXHU3RjZFXHU5MUNDXHU2Q0ExXHU2NzA5XHU2M0E3XHU1MjM2XHU1M0YwXHU1QkM2XHU3ODAxXHVGRjFBXHU1REYyXHU1MjIwXHU5NjY0IFNub3dMdW1hIFx1NjVFN1x1NTFFRFx1NjM2RVx1NUU3Nlx1NzUxRlx1NjIxMFx1NjVCMFx1NUJDNlx1NzgwMVx1RkYwQ1x1OTFDRFx1NTQyRiBTbm93THVtYSBcdTU0MEVcdTc1MUZcdTY1NDgnKVxyXG4gICAgcmV0dXJuIHRydWVcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1OEJCMFx1NEUwMFx1Njc2MVx1NjNBNVx1NTE2NVx1N0VEM1x1OEJCQVx1MzAwMlxyXG4gICAqIEBwYXJhbSBvayBcdTYyMTBcdTUyOUZcdTRFMEVcdTU0MjZcdTMwMDJcclxuICAgKiBAcGFyYW0gbWVzc2FnZSBcdThCRjRcdTY2MEVcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTdFRDNcdThCQkFcdUZGMDhcdTU0MENcdTY1RjZcdTUxOTlcdThGREIgbGFzdEF0dGFjaFx1RkYwOVx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIHJlY29yZChvazogYm9vbGVhbiwgbWVzc2FnZTogc3RyaW5nKTogQXR0YWNoUmVzdWx0IHtcclxuICAgIGxhc3RBdHRhY2ggPSB7IGF0OiBEYXRlLm5vdygpLCBvaywgbWVzc2FnZSB9XHJcbiAgICBpZiAob2spIGxvZy5pbmZvKG1lc3NhZ2UpXHJcbiAgICBlbHNlIGxvZy53YXJuKG1lc3NhZ2UpXHJcbiAgICByZXR1cm4gbGFzdEF0dGFjaFxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU3NzFGXHU2QjYzXHU2MkM5XHU4RDc3XHU4RkRCXHU3QTBCXHVGRjFBXHU2OEMwXHU2RDRCXHU3NkVFXHU1RjU1IFx1MjE5MiBcdTkwN0ZcdTVGMDBcdTVERjJcdTY3MDlcdTVCOUVcdTRGOEIgXHUyMTkyIHNwYXduIFx1MjE5MiBcdTdCNDlcdTYzQTdcdTUyMzZcdTUzRjBcdTU2REVcdThCRERcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTU0MkZcdTUyQThcdTdFRDNcdTY3OUNcdTMwMDJcclxuICAgKi9cclxuICBhc3luYyBmdW5jdGlvbiBsYXVuY2goKTogUHJvbWlzZTxTbm93THVtYVJlc3VsdD4ge1xyXG4gICAgY29uc3QgaW5zdCA9IGRldGVjdEluc3RhbGwoZGlyKCkpXHJcbiAgICBpZiAoIWluc3QuaW5zdGFsbGVkKSB7XHJcbiAgICAgIGxvZy53YXJuKGBcdTRFMERcdTgwRkRcdTU0MkZcdTUyQTggU25vd0x1bWFcdUZGMUEke2luc3QucmVhc29ufWApXHJcbiAgICAgIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogaW5zdC5yZWFzb24gfVxyXG4gICAgfVxyXG4gICAgLy8gXHU2M0QyXHU0RUY2XHU2NTcwXHU2MzZFXHU4OEFCXHU2RTA1XHU4RkM3XHUzMDAxU25vd0x1bWEgXHU4RkQ4XHU3NTU5XHU3NzQwXHU2NUU3XHU1MUVEXHU2MzZFXHVGRjFBXHU1MTQ4XHU3NTI4XHU2NUIwXHU1QkM2XHU3ODAxXHU2NkZGXHU2Mzg5XHVGRjBDXHU1NDI2XHU1MjE5XHU2MkZGXHU3QTdBXHU1QkM2XHU3ODAxXHU3NjdCXHU1RjU1XHU0RTBEXHU0RTBBXHJcbiAgICBhd2FpdCBoZWFsTWlzc2luZ1Bhc3N3b3JkKClcclxuICAgIC8vIFx1NjNBN1x1NTIzNlx1NTNGMFx1NTcyOFx1MzAwMVx1NjIxNlx1ODAwNSBPbmVCb3QgXHU3QUVGXHU1M0UzXHU1NzI4XHVGRjBDXHU5MEZEXHU4QkY0XHU2NjBFXHU1REYyXHU3RUNGXHU2NzA5XHU0RTAwXHU0RTJBXHU1QjlFXHU0RjhCXHVGRjFBXHU3RUREXHU0RTBEXHU1MThEXHU4RDc3XHU3QjJDXHU0RThDXHU0RTJBXHVGRjA4XHU0RjFBXHU2MkEyXHU3QUVGXHU1M0UzXHVGRjA5XHJcbiAgICBpZiAoKGF3YWl0IHdlYnVpLnJ1bm5pbmcoKSkgfHwgKGF3YWl0IHByb2JlTGlzdGVuaW5nKCkpKSB7XHJcbiAgICAgIGxvZy5pbmZvKCdTbm93THVtYSBcdTVERjJcdTdFQ0ZcdTU3MjhcdThGRDBcdTg4NENcdUZGMENcdTRFMERcdTUxOERcdTU0MkZcdTUyQThcdTdCMkNcdTRFOENcdTRFMkFcdTVCOUVcdTRGOEInKVxyXG4gICAgICByZXR1cm4geyBvazogdHJ1ZSwgbWVzc2FnZTogJ1Nub3dMdW1hIFx1NURGMlx1N0VDRlx1NTcyOFx1OEZEMFx1ODg0QycgfVxyXG4gICAgfVxyXG4gICAgLy8gXHU2NUIwXHU4RkRCXHU3QTBCXHU4RDc3XHU2NzY1XHU1NDBFXHU2NUU3XHU3Njg0XHU2M0E1XHU1MTY1XHU5MEZEXHU0RTBEXHU1NzI4XHU0RTg2XHVGRjBDXHU2M0E1XHU1MTY1XHU3RUQzXHU4QkJBXHU0RjVDXHU1RTlGXHVGRjFCXHU1REYyXHU3RUNGXHU1NzI4XHU4REQxXHU3Njg0XHU2MEM1XHU1MUI1XHU0RTBEXHU1MkE4XHJcbiAgICBsYXN0QXR0YWNoID0geyBhdDogMCwgb2s6IGZhbHNlLCBtZXNzYWdlOiAnJyB9XHJcbiAgICBsYXN0SW5qZWN0ZWRQaWQgPSBudWxsXHJcbiAgICBwZW5kaW5nVmVyaWZ5ID0gbnVsbFxyXG4gICAgY29uc3QgZXhlID0gaW5zdC5ub2RlRXhlIHx8IHByb2Nlc3MuZXhlY1BhdGhcclxuICAgIGNvbnN0IGVudjogTm9kZUpTLlByb2Nlc3NFbnYgPSB7IC4uLnByb2Nlc3MuZW52LCBTTk9XTFVNQV9IT09LX0FVVE9MT0FEOiAnMCcsIFNOT1dMVU1BX1VQREFURV9DSEVDSzogJzAnIH1cclxuICAgIGRlbGV0ZSBlbnYuU05PV0xVTUFfSE9PS19BVVRPTE9BRF9BTExcclxuICAgIGRlbGV0ZSBlbnYuRUxFQ1RST05fUlVOX0FTX05PREVcclxuICAgIGRlbGV0ZSBlbnYuTk9ERV9PUFRJT05TXHJcbiAgICBkZWxldGUgZW52LlNOT1dMVU1BX1dFQlVJX0JPT1RTVFJBUF9QQVNTV09SRFxyXG4gICAgLy8gXHU2Q0ExXHU1RTI2XHU4MUVBXHU1REYxXHU3Njg0IG5vZGUuZXhlXHVGRjFBXHU3NTI4XHU1QkJGXHU0RTNCXHU4RkRCXHU3QTBCXHU3Njg0IE5vZGUgXHU4RDc3XHU2NzY1XHVGRjA4RWxlY3Ryb24gXHU1QkJGXHU0RTNCXHU4OTgxXHU5NzYwXHU4RkQ5XHU0RTJBXHU1RjAwXHU1MTczXHU1RjUzXHU2NjZFXHU5MDFBIE5vZGUgXHU4REQxXHVGRjA5XHJcbiAgICBpZiAoIWluc3Qubm9kZUV4ZSkgZW52LkVMRUNUUk9OX1JVTl9BU19OT0RFID0gJzEnXHJcbiAgICAvLyBcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQzZcdTc4MDFcdTUxNjhcdTgxRUFcdTUyQThcdUZGMUFcdThGRDhcdTZDQTFcdTY3MDlcdTUxRURcdTYzNkVcdTY1ODdcdTRFRjZcdUZGMDhcdTdCMkNcdTRFMDBcdTZCMjFcdTU0MkZcdTUyQTggLyBcdTUyMUFcdTkxQ0RcdTdGNkVcdUZGMDlcdTY1RjZcdUZGMENcdTc1MzFcdTYzRDJcdTRFRjZcdTc1MUZcdTYyMTBcdTVGM0FcdTVCQzZcdTc4MDFcdTRFQTRcdTdFRDkgU25vd0x1bWEgXHU1RjUzXHU1MjFEXHU1OUNCXHU1QkM2XHU3ODAxXHJcbiAgICBpZiAoIWV4aXN0c1N5bmMoam9pbihpbnN0LmRpciwgJ2NvbmZpZycsICd3ZWJ1aS5qc29uJykpKSB7XHJcbiAgICAgIGxldCBwdyA9IG9wdGlvbnMucGFzc3dvcmQoKVxyXG4gICAgICBpZiAoIXB3KSB7XHJcbiAgICAgICAgcHcgPSBnZW5lcmF0ZVBhc3N3b3JkKClcclxuICAgICAgICBvcHRpb25zLnNhdmVQYXNzd29yZChwdywgdHJ1ZSlcclxuICAgICAgICBsb2cuaW5mbygnXHU1REYyXHU0RTNBIFNub3dMdW1hIFx1NjNBN1x1NTIzNlx1NTNGMFx1ODFFQVx1NTJBOFx1NzUxRlx1NjIxMFx1NUJDNlx1NzgwMScpXHJcbiAgICAgIH1cclxuICAgICAgZW52LlNOT1dMVU1BX1dFQlVJX0JPT1RTVFJBUF9QQVNTV09SRCA9IHB3XHJcbiAgICB9XHJcbiAgICBsZXQgcHJvYzogQ2hpbGRQcm9jZXNzXHJcbiAgICB0cnkge1xyXG4gICAgICBwcm9jID0gc3Bhd24oZXhlLCBbJy4vaW5kZXgubWpzJ10sIHtcclxuICAgICAgICBjd2Q6IGluc3QuZGlyLFxyXG4gICAgICAgIGVudixcclxuICAgICAgICB3aW5kb3dzSGlkZTogdHJ1ZSxcclxuICAgICAgICBkZXRhY2hlZDogZmFsc2UsXHJcbiAgICAgICAgc3RkaW86IFsnaWdub3JlJywgJ3BpcGUnLCAncGlwZSddLFxyXG4gICAgICB9KVxyXG4gICAgfSBjYXRjaCAoZXJyb3IpIHtcclxuICAgICAgcmV0dXJuIHsgb2s6IGZhbHNlLCBtZXNzYWdlOiBgXHU1NDJGXHU1MkE4XHU1OTMxXHU4RDI1XHVGRjFBJHsoZXJyb3IgYXMgRXJyb3IpLm1lc3NhZ2V9YCB9XHJcbiAgICB9XHJcbiAgICBjaGlsZCA9IHByb2NcclxuICAgIC8vIFx1NjM2Mlx1OEZEQlx1N0EwQlx1NEU4Nlx1RkYwQ1x1NjVFNyB0b2tlbiBcdTRFMDBcdTVGOEJcdTRGNUNcdTVFOUZcclxuICAgIHdlYnVpLnJlc2V0VG9rZW4oKVxyXG4gICAgLyoqXHJcbiAgICAgKiBcdThGNkNcdTUzRDFcdTVCNTBcdThGREJcdTdBMEJcdThGOTNcdTUxRkFcdUZGMUFcdTUzRUFcdTc1NTlcdTYzOTJcdTk2OUNcdTk3MDBcdTg5ODFcdTc2ODRcdTU0NEFcdThCNjZcdTRFMEVcdTUxNzNcdTk1MkVcdTcyQjZcdTYwMDFcdUZGMUJcdTUxRURcdTYzNkVcdTMwMDFcdTgwNEFcdTU5MjlcdTY2MEVcdTdFQzZcdTU0OENcdTRGOEJcdTg4NENcdTdFREZcdThCQTFcdTRFMERcdThGREJcdTY1RTVcdTVGRDdcdTMwMDJcclxuICAgICAqIEBwYXJhbSBjaHVuayBcdTRFMDBcdTZCQjVcdThGOTNcdTUxRkFcdTMwMDJcclxuICAgICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAgICovXHJcbiAgICBjb25zdCByZWxheSA9IChjaHVuazogQnVmZmVyKTogdm9pZCA9PiB7XHJcbiAgICAgIGZvciAoY29uc3QgbGluZSBvZiBjaHVuay50b1N0cmluZygndXRmOCcpLnNwbGl0KC9cXHI/XFxuLykpIHtcclxuICAgICAgICBjb25zdCB0ZXh0ID0gbGluZS50cmltKClcclxuICAgICAgICBpZiAoIXRleHQpIGNvbnRpbnVlXHJcbiAgICAgICAgaWYgKC9cdTVCQzZcdTc4MDF8cGFzc3dvcmR8Y3JlZGVudGlhbHxcdTUxRURcdTYzNkV8dG9rZW4vaS50ZXN0KHRleHQpKSBjb250aW51ZVxyXG4gICAgICAgIGlmICh0ZXh0LmluY2x1ZGVzKCdbRXZlbnRdJykgfHwgdGV4dC5pbmNsdWRlcygnW0JyaWRnZS5BY3Rpb25dJykpIGNvbnRpbnVlXHJcbiAgICAgICAgLy8gXHU3NjdEXHU1NDBEXHU1MzU1XHVGRjFBXHU1NDRBXHU4QjY2L1x1OTUxOVx1OEJFRlx1MzAwMVx1NjNBNVx1NTE2NVx1NkQ0MVx1N0EwQlx1MzAwMU9uZUJvdCBcdTcyQjZcdTYwMDFcdTRFMEVcdTU0MkZcdTUyQThcdTY4MDdcdThCQjBcdUZGMUJcdTgwNTRcdTdDRkJcdTRFQkFcdTdGMTNcdTVCNThcdTdCNDlcdTRGOEJcdTg4NENcdTdFREZcdThCQTFcdTc2RjRcdTYzQTVcdTRFMjJcdTYzODlcdTMwMDJcclxuICAgICAgICBpZiAodGV4dC5pbmNsdWRlcygncmtleXMgbG9hZGVkJykpIGNvbnRpbnVlXHJcbiAgICAgICAgY29uc3QgaW1wb3J0YW50ID0gUkVMQVlfS0VFUC50ZXN0KHRleHQpIHx8IFJFTEFZX1dBUk1VUF9GQUlMRUQudGVzdCh0ZXh0KVxyXG4gICAgICAgIGlmICghaW1wb3J0YW50KSBjb250aW51ZVxyXG4gICAgICAgIGNvbnN0IGN1dCA9IHRleHQuc2xpY2UoMCwgNDAwKVxyXG4gICAgICAgIC8vIFx1NjI4QSBTbm93THVtYSBcdTgxRUFcdTVFMjZcdTc2ODRcdTdFQTdcdTUyMkJcdTVFMjZcdThGQzdcdTY3NjVcdUZGMENcdTk3NjJcdTY3N0ZcdTYzMDlcdTdFQTdcdTUyMkJcdThGQzdcdTZFRTRcdTY1RjZcdTU0NEFcdThCNjZcdTRFMERcdTRGMUFcdTg4QUIgZGVidWcgXHU2REY5XHU2Q0ExXHUzMDAyXHJcbiAgICAgICAgaWYgKC9cXGIoRVJST1J8RkFUQUwpXFxiLy50ZXN0KHRleHQpKSBsb2cuZXJyb3IoY3V0KVxyXG4gICAgICAgIGVsc2UgaWYgKC9cXGJXQVJOXFxiLy50ZXN0KHRleHQpKSBsb2cud2FybihjdXQpXHJcbiAgICAgICAgZWxzZSBsb2cuZGVidWcoY3V0KVxyXG4gICAgICB9XHJcbiAgICB9XHJcbiAgICBwcm9jLnN0ZG91dD8ub24oJ2RhdGEnLCByZWxheSlcclxuICAgIHByb2Muc3RkZXJyPy5vbignZGF0YScsIHJlbGF5KVxyXG4gICAgcHJvYy5vbignZXhpdCcsIChjb2RlKSA9PiB7XHJcbiAgICAgIGxvZy53YXJuKGBTbm93THVtYSBcdTkwMDBcdTUxRkFcdTRFODZcdUZGMDhjb2RlICR7Y29kZX1cdUZGMDlgKVxyXG4gICAgICBpZiAoY2hpbGQgPT09IHByb2MpIGNoaWxkID0gbnVsbFxyXG4gICAgfSlcclxuICAgIHByb2Mub24oJ2Vycm9yJywgKGVycm9yKSA9PiB7XHJcbiAgICAgIGxvZy53YXJuKCdcdTU0MkZcdTUyQTggU25vd0x1bWEgXHU1MUZBXHU5NTE5XHVGRjFBJywgZXJyb3IubWVzc2FnZSlcclxuICAgICAgaWYgKGNoaWxkID09PSBwcm9jKSBjaGlsZCA9IG51bGxcclxuICAgIH0pXHJcbiAgICBsb2cuaW5mbyhgXHU1REYyXHU1NzI4XHU1NDBFXHU1M0YwXHU1NDJGXHU1MkE4IFNub3dMdW1hXHVGRjA4cGlkICR7cHJvYy5waWQgPz8gJz8nfVx1RkYwOWApXHJcblxyXG4gICAgZm9yIChsZXQgd2FpdGVkID0gMDsgd2FpdGVkIDwgU1RBUlRfVElNRU9VVDsgd2FpdGVkICs9IFNUQVJUX0lOVEVSVkFMKSB7XHJcbiAgICAgIGF3YWl0IHNsZWVwKFNUQVJUX0lOVEVSVkFMKVxyXG4gICAgICBpZiAoYXdhaXQgd2VidWkucnVubmluZygpKSB7XHJcbiAgICAgICAgbG9nLmluZm8oYFNub3dMdW1hIFx1NjNBN1x1NTIzNlx1NTNGMFx1NURGMlx1NTQyRlx1NTJBOFx1RkYwOCR7d2VidWkuYmFzZSgpfVx1RkYwOWApXHJcbiAgICAgICAgLy8gXHU1MjFBXHU1NDJGXHU1MkE4XHU2NUY2XHU1QkM2XHU3ODAxXHU2NjJGXHU2M0QyXHU0RUY2XHU4MUVBXHU1REYxXHU0RUE0XHU4RkM3XHU1M0JCXHU3Njg0XHVGRjBDXHU3NjdCXHU1RjU1XHU0RTAwXHU2QjIxXHU1RkM1XHU2MjEwXHVGRjFCXHU0RTRCXHU1NDBFXHU5NzYyXHU2NzdGXHU1QzMxXHU4MEZEXHU2NjNFXHU3OTNBXHU1MUM2XHU3ODZFXHU3MkI2XHU2MDAxXHJcbiAgICAgICAgdm9pZCB3ZWJ1aS5sb2dpbigpLmNhdGNoKCgpID0+IHt9KVxyXG4gICAgICAgIHJldHVybiB7IG9rOiB0cnVlLCBtZXNzYWdlOiAnXHU1REYyXHU1NDJGXHU1MkE4JyB9XHJcbiAgICAgIH1cclxuICAgICAgaWYgKCFhbGl2ZSgpKSByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6ICdTbm93THVtYSBcdTU0MkZcdTUyQThcdTU0MEVcdTlBNkNcdTRFMEFcdTkwMDBcdTUxRkFcdTRFODZcdUZGMDhcdTc3MEJcdTY1RTVcdTVGRDdcdTkxQ0NcdTc2ODQgc25vd2x1bWEgXHU2QkI1XHVGRjA5JyB9XHJcbiAgICB9XHJcbiAgICByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6ICdcdTdCNDlcdTRFODYgMjAgXHU3OUQyXHU2M0E3XHU1MjM2XHU1M0YwXHU4RkQ4XHU2Q0ExXHU4RDc3XHU2NzY1XHVGRjA4XHU3NzBCXHU2NUU1XHU1RkQ3XHU5MUNDXHU3Njg0IHNub3dsdW1hIFx1NkJCNVx1RkYwOScgfVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU1NDJGXHU1MkE4XHU0RTAwXHU2QjIxXHVGRjA4XHU4RkRFXHU3MEI5XHU1OTBEXHU3NTI4XHU1NDBDXHU0RTAwXHU0RTJBIFByb21pc2VcdUZGMDlcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTU0MkZcdTUyQThcdTdFRDNcdTY3OUNcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBzdGFydE9uY2UoKTogUHJvbWlzZTxTbm93THVtYVJlc3VsdD4ge1xyXG4gICAgaWYgKCFwZW5kaW5nKSB7XHJcbiAgICAgIHBlbmRpbmcgPSBsYXVuY2goKS5maW5hbGx5KCgpID0+IHtcclxuICAgICAgICBwZW5kaW5nID0gbnVsbFxyXG4gICAgICB9KVxyXG4gICAgfVxyXG4gICAgcmV0dXJuIHBlbmRpbmdcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1OEZEOVx1NEUyQVx1OEZEQlx1N0EwQlx1OEZEOFx1NTcyOFx1NEUwRFx1NTcyOFx1RkYwOFx1NTIyNFx1NjVBRCBRUSBcdTY2MkZcdTU0MjZcdTg4QUJcdTUxNzNcdTYzODlcdUZGMUJcdTRFMERcdTRGOURcdThENTYgU25vd0x1bWEgXHU2M0E3XHU1MjM2XHU1M0YwXHU3NjdCXHU1RjU1XHVGRjA5XHUzMDAyXHJcbiAgICogQHBhcmFtIHBpZCBcdThGREJcdTdBMEJcdTUzRjdcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdThGREJcdTdBMEJcdTVCNThcdTU3MjhcdUZGMDhcdTU0MkJcdTY1RTBcdTY3NDNcdTk2NTBcdTY3RTVcdThCRTJcdUZGMENcdTkwQTNcdTRFNUZcdThCRjRcdTY2MEVcdTVCODNcdThGRDhcdTZEM0JcdTc3NDBcdUZGMDlcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBwaWRBbGl2ZShwaWQ6IG51bWJlcik6IGJvb2xlYW4ge1xyXG4gICAgdHJ5IHtcclxuICAgICAgcHJvY2Vzcy5raWxsKHBpZCwgMClcclxuICAgICAgcmV0dXJuIHRydWVcclxuICAgIH0gY2F0Y2ggKGVycm9yKSB7XHJcbiAgICAgIC8vIEVTUkNIID0gXHU4RkRCXHU3QTBCXHU0RTBEXHU1QjU4XHU1NzI4XHVGRjFCRVBFUk0gPSBcdThGREJcdTdBMEJcdTU3MjhcdTRGNDZcdTZDQTFcdTY3NDNcdTk2NTBcdUZGMENcdTRFQ0RcdTcxMzZcdTdCOTdcdTZEM0JcdTc3NDBcclxuICAgICAgcmV0dXJuIChlcnJvciBhcyBOb2RlSlMuRXJybm9FeGNlcHRpb24pLmNvZGUgPT09ICdFUEVSTSdcclxuICAgIH1cclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NTQwRVx1NTNGMFx1NUJGOVx1OEQyNlx1RkYxQVx1OEJBOVx1MzAwQ1FRIFx1NURGMlx1NjNBNVx1NTE2NVx1MzAwRFx1OERERlx1NEUwQVx1NzcxRlx1NUI5RVx1NzJCNlx1NjAwMVx1RkYwOFx1NTNFQVx1OEJCMFx1NzJCNlx1NjAwMVx1N0ZGQlx1OEY2Q1x1RkYwQ1x1NEUwRFx1NTIzN1x1NjVGNlx1OTVGNFx1N0VCRlx1RkYwOVx1MzAwMlxyXG4gICAqIEBwYXJhbSBydW5uaW5nIFx1NUY1M1x1NTI0RFx1NjNBMlx1NkQ0Qlx1NTIzMFx1NzY4NCBTbm93THVtYSBcdThGRDBcdTg4NENcdTcyQjZcdTYwMDFcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICAgKi9cclxuICBhc3luYyBmdW5jdGlvbiByZWNvbmNpbGVBdHRhY2gocnVubmluZzogYm9vbGVhbik6IFByb21pc2U8dm9pZD4ge1xyXG4gICAgaWYgKCFydW5uaW5nKSB7XHJcbiAgICAgIC8vIFNub3dMdW1hIFx1NkNBMVx1NEU4Nlx1RkYwQ1x1NkNFOFx1NTE2NVx1OTY4Rlx1NUI4M1x1NEUwMFx1OEQ3N1x1NkNBMVx1RkYxQVx1NjVFN1x1N0VEM1x1OEJCQVx1MzAwMVx1OEZEQlx1N0EwQlx1NTNGN1x1MzAwMVx1NUY4NVx1NjgzOFx1NUJGOVx1NEUwMFx1NUY4Qlx1NEY1Q1x1NUU5RlxyXG4gICAgICBpZiAobGFzdEF0dGFjaC5vaykge1xyXG4gICAgICAgIGxhc3RBdHRhY2ggPSB7IGF0OiAwLCBvazogZmFsc2UsIG1lc3NhZ2U6ICcnIH1cclxuICAgICAgICBsb2cuaW5mbygnU25vd0x1bWEgXHU1REYyXHU1MDVDXHU2QjYyXHVGRjBDXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU3Njg0XHU2M0E1XHU1MTY1XHU0RTAwXHU1RTc2XHU1OTMxXHU2NTQ4JylcclxuICAgICAgfVxyXG4gICAgICBsYXN0SW5qZWN0ZWRQaWQgPSBudWxsXHJcbiAgICAgIHBlbmRpbmdWZXJpZnkgPSBudWxsXHJcbiAgICAgIHJldHVyblxyXG4gICAgfVxyXG4gICAgLy8gXHU3QjJDXHU0RTAwXHU5MDUzXHVGRjA4XHU0RTBEXHU5NzAwXHU4OTgxXHU2M0E3XHU1MjM2XHU1M0YwXHU3NjdCXHU1RjU1XHVGRjA5XHVGRjFBXHU2MjExXHU0RUVDXHU2Q0U4XHU1MTY1XHU4RkM3XHU3Njg0XHU5MEEzXHU0RTJBIFFRIFx1OEZEQlx1N0EwQlx1NkNBMVx1NEU4Nlx1RkYwQ1x1NkNFOFx1NTE2NVx1NEUwMFx1NUI5QVx1OERERlx1Nzc0MFx1NkNBMVx1NEU4NlxyXG4gICAgaWYgKGxhc3RJbmplY3RlZFBpZCAhPT0gbnVsbCAmJiAhcGlkQWxpdmUobGFzdEluamVjdGVkUGlkKSkge1xyXG4gICAgICBjb25zdCBwaWQgPSBsYXN0SW5qZWN0ZWRQaWRcclxuICAgICAgbGFzdEF0dGFjaCA9IHsgYXQ6IDAsIG9rOiBmYWxzZSwgbWVzc2FnZTogJycgfVxyXG4gICAgICBsYXN0SW5qZWN0ZWRQaWQgPSBudWxsXHJcbiAgICAgIGlmIChwZW5kaW5nVmVyaWZ5ID09PSBwaWQpIHBlbmRpbmdWZXJpZnkgPSBudWxsXHJcbiAgICAgIGxvZy5pbmZvKGBcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTc2ODQgUVEgXHU4RkRCXHU3QTBCXHVGRjA4cGlkICR7cGlkfVx1RkYwOVx1NURGMlx1OTAwMFx1NTFGQVx1RkYwQ1x1NjNBNVx1NTE2NVx1NzJCNlx1NjAwMVx1NURGMlx1NjZGNFx1NkI2M1x1NEUzQVx1NjcyQVx1NjNBNVx1NTE2NWApXHJcbiAgICAgIHJldHVyblxyXG4gICAgfVxyXG4gICAgLy8gXHU1Rjg1XHU2ODM4XHU1QkY5XHU3Njg0XHU4RkRCXHU3QTBCXHU0RTVGXHU2Q0ExXHU0RTg2XHVGRjFBXHU2Q0ExXHU2NzA5IGhvb2sgXHU1M0VGXHU2ODM4XHU1QkY5XHVGRjBDXHU2MjRCXHU2N0M0XHU0RTAwXHU4RDc3XHU0RjVDXHU1RTlGXHJcbiAgICBpZiAocGVuZGluZ1ZlcmlmeSAhPT0gbnVsbCAmJiAhcGlkQWxpdmUocGVuZGluZ1ZlcmlmeSkpIHBlbmRpbmdWZXJpZnkgPSBudWxsXHJcbiAgICAvLyBcdTdCMkNcdTRFOENcdTkwNTNcdTk3MDBcdTg5ODFcdTc2N0JcdTVGNTVcdUZGMUFcdTZDQTEgdG9rZW4gXHU2NUY2XHU4REYzXHU4RkM3XHU4RkRCXHU3QTBCXHU2ODM4XHU1QkY5XHVGRjBDXHU3RUREXHU0RTBEXHU0RTNBXHU0RTg2XHU1QkY5XHU4RDI2XHU1M0JCXHU2MjUzIC9hcGkvbG9naW5cclxuICAgIGlmICghd2VidWkuaGFzVG9rZW4oKSkgcmV0dXJuXHJcbiAgICBpZiAoRGF0ZS5ub3coKSAtIGxhc3RSZWNvbmNpbGVBdCA8IFJFQ09OQ0lMRV9JTlRFUlZBTCkgcmV0dXJuXHJcbiAgICBsYXN0UmVjb25jaWxlQXQgPSBEYXRlLm5vdygpXHJcbiAgICAvLyBcdTUyMUFcdTYzQTVcdTUxNjVcdTYyMTBcdTUyOUZcdTc2ODRcdTUxRTBcdTc5RDJcdTUxODUgaG9vayBcdThGREVcdTYzQTVcdTUzRUZcdTgwRkRcdThGRDhcdTZDQTFcdTVFRkFcdTU5N0RcdUZGMENcdThGRDlcdTY3MUZcdTk1RjRcdTUzRUFcdTg4NjVcdTRFMERcdTRGNUNcdTVFOUZcclxuICAgIGNvbnN0IGluR3JhY2UgPSBsYXN0QXR0YWNoLm9rICYmIERhdGUubm93KCkgLSBsYXN0QXR0YWNoLmF0IDwgUkVDT05DSUxFX0dSQUNFXHJcbiAgICBsZXQgbGlzdDogU25vd0x1bWFQcm9jZXNzW11cclxuICAgIHRyeSB7XHJcbiAgICAgIGxpc3QgPSBhd2FpdCB3ZWJ1aS5wcm9jZXNzZXMoKVxyXG4gICAgfSBjYXRjaCB7XHJcbiAgICAgIC8vIFx1NjNBN1x1NTIzNlx1NTNGMFx1OEZEOVx1OEY2RVx1NkNBMVx1NTZERVx1OEJERFx1RkYxQVx1NEZERFx1NjMwMVx1NzNCMFx1NzJCNlx1RkYwQ1x1NEUwQlx1NEUwMFx1OEY2RVx1NTE4RFx1NUJGOVxyXG4gICAgICByZXR1cm5cclxuICAgIH1cclxuICAgIHJlbWVtYmVyQm90Tmlja25hbWUobGlzdClcclxuICAgIGNvbnN0IGJvdCA9IGJvdFFRKClcclxuICAgIC8qKlxyXG4gICAgICogXHU4RkQ5XHU0RTJBXHU4RkRCXHU3QTBCXHU2NjJGXHU0RTBEXHU2NjJGXHU2MjExXHU0RUVDXHU2Q0U4XHU1MTY1XHU3Njg0XHVGRjA4XHU2NzJDXHU2QjIxXHU4QkIwXHU1RjU1XHU2MjE2XHU1Rjg1XHU2ODM4XHU1QkY5XHU3Njg0XHVGRjA5XHUzMDAyXHU1MjJCXHU0RUJBXHU2MjRCXHU1MkE4XHU2M0E1XHU1MTY1XHU3Njg0XHU4RkRCXHU3QTBCXHU0RTAwXHU1RjhCXHU0RTBEXHU3OEIwXHUzMDAyXHJcbiAgICAgKiBAcGFyYW0gaXRlbSBcdThGREJcdTdBMEJcdTMwMDJcclxuICAgICAqIEByZXR1cm5zIFx1NjYyRiA9IFx1NTNFRlx1NEVFNVx1NjMwOVx1NUJGOVx1OEQyNlx1N0VEM1x1OEJCQVx1NTkwNFx1NzQwNlx1MzAwMlxyXG4gICAgICovXHJcbiAgICBjb25zdCBvdXJzID0gKGl0ZW06IFNub3dMdW1hUHJvY2Vzcyk6IGJvb2xlYW4gPT4gaXRlbS5waWQgPT09IGxhc3RJbmplY3RlZFBpZCB8fCBpdGVtLnBpZCA9PT0gcGVuZGluZ1ZlcmlmeVxyXG4gICAgLy8gXHU4RUFCXHU0RUZEXHU1REYyXHU3ODZFXHU4QkE0XHU0RTE0XHU0RTBEXHU2NjJGXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHVGRjFBXHU3QUNCXHU1MjNCXHU2NEE0XHU5NTAwXHUzMDAyXHU0RTNCXHU0RUJBXHU3Njg0XHU0RTNCXHU1M0Y3XHU3RUREXHU0RTBEXHU4MEZEXHU3NTU5XHU1NzI4IGhvb2sgXHU0RTBBXHVGRjA4XHU4OUMxXHU2NTg3XHU0RUY2XHU1OTM0XHU3Njg0XHU3ODZDXHU3RUE2XHU2NzVGXHVGRjA5XHJcbiAgICBjb25zdCBpbXBvc3RvciA9IGxpc3QuZmluZChcclxuICAgICAgKGl0ZW0pID0+IG91cnMoaXRlbSkgJiYgaXRlbS5pbmplY3RlZCAmJiBib3QgIT09ICcnICYmIGl0ZW0udWluICE9PSAnJyAmJiBpdGVtLnVpbiAhPT0gYm90LFxyXG4gICAgKVxyXG4gICAgaWYgKGltcG9zdG9yKSB7XHJcbiAgICAgIGNvbnN0IHBpZCA9IGltcG9zdG9yLnBpZFxyXG4gICAgICBsZXQgdW5kb25lID0gZmFsc2VcclxuICAgICAgdHJ5IHtcclxuICAgICAgICB1bmRvbmUgPSAoYXdhaXQgd2VidWkudW5sb2FkKHBpZCkpLm9rXHJcbiAgICAgIH0gY2F0Y2ggKGVycm9yKSB7XHJcbiAgICAgICAgbG9nLndhcm4oYFx1NjRBNFx1OTUwMCBwaWQgJHtwaWR9IFx1NzY4NFx1NkNFOFx1NTE2NVx1NTFGQVx1OTUxOVx1RkYxQSR7KGVycm9yIGFzIEVycm9yKS5tZXNzYWdlfWApXHJcbiAgICAgIH1cclxuICAgICAgaWYgKHVuZG9uZSkge1xyXG4gICAgICAgIGxhc3RBdHRhY2ggPSB7XHJcbiAgICAgICAgICBhdDogRGF0ZS5ub3coKSxcclxuICAgICAgICAgIG9rOiBmYWxzZSxcclxuICAgICAgICAgIG1lc3NhZ2U6IGBwaWQgJHtwaWR9IFx1NzY3Qlx1NUY1NVx1NzY4NFx1NjYyRiAke2ltcG9zdG9yLnVpbn1cdUZGMENcdTRFMERcdTY2MkZcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjcgJHtib3R9XHVGRjBDXHU1REYyXHU2NEE0XHU5NTAwXHU2M0E1XHU1MTY1YCxcclxuICAgICAgICB9XHJcbiAgICAgICAgbGFzdEluamVjdGVkUGlkID0gbnVsbFxyXG4gICAgICAgIHBlbmRpbmdWZXJpZnkgPSBudWxsXHJcbiAgICAgICAgbG9nLndhcm4obGFzdEF0dGFjaC5tZXNzYWdlKVxyXG4gICAgICB9IGVsc2Uge1xyXG4gICAgICAgIC8vIFx1NjRBNFx1NEUwRFx1NjM4OVx1NUMzMVx1NjMwOVx1NjcyQVx1NjNBNVx1NTE2NVx1NTkwNFx1NzQwNlx1RkYwQ1x1NEUwQlx1NEUwMFx1OEY2RVx1NjNBNVx1Nzc0MFx1NjRBNFx1RkYxQVx1NTIyQlx1OEJBOVx1OTUxOVx1OEJFRlx1OEQyNlx1NTNGN1x1NEUwMFx1NzZGNFx1NjMwMlx1NTcyOCBob29rIFx1NEUwQVxyXG4gICAgICAgIGxhc3RBdHRhY2ggPSB7IGF0OiAwLCBvazogZmFsc2UsIG1lc3NhZ2U6ICcnIH1cclxuICAgICAgICBsb2cud2FybihgcGlkICR7cGlkfSBcdTc2N0JcdTVGNTVcdTc2ODRcdTY2MkYgJHtpbXBvc3Rvci51aW59XHVGRjBDXHU0RTBEXHU2NjJGXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3ICR7Ym90fVx1RkYwQ1x1NEY0Nlx1NjRBNFx1OTUwMFx1NkNFOFx1NTE2NVx1NTkzMVx1OEQyNVx1RkYwQ1x1NEUwQlx1NEUwMFx1OEY2RVx1OTFDRFx1OEJENWApXHJcbiAgICAgIH1cclxuICAgICAgcmV0dXJuXHJcbiAgICB9XHJcbiAgICAvLyBcdTUzRUFcdThCQTRcdTMwMENcdThEMjZcdTUzRjdcdTc4NkVcdThCQTRcdTY2MkZcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTMwMERcdTc2ODRcdThGREJcdTdBMEJcdUZGMUJcdThCQTRcdTRFMERcdTUxRkFcdTUzRjdcdTc2ODRcdTdFRERcdTRFMERcdTUzNDdcdTdFQTdcdTYyMTBcdTVERjJcdTYzQTVcdTUxNjVcclxuICAgIGNvbnN0IG1pbmUgPSBsaXN0LmZpbmQoKGl0ZW0pID0+IGl0ZW0uaW5qZWN0ZWQgJiYgaXRlbS5jb25uZWN0ZWQgJiYgYm90ICE9PSAnJyAmJiBpdGVtLnVpbiA9PT0gYm90KVxyXG4gICAgLy8gXHU2MjExXHU0RUVDXHU2Q0U4XHU1MTY1XHU3Njg0XHU4RkRCXHU3QTBCXHU4RkQ4XHU1NzI4XHUzMDAxXHU4RkRFXHU2M0E1XHU0RTVGXHU2QjYzXHU1RTM4XHVGRjBDXHU1M0VBXHU2NjJGIFNub3dMdW1hIFx1OEZEOFx1NkNBMVx1NjJBNVx1NTFGQVx1OEQyNlx1NTNGN1x1RkYxQVx1NEZERFx1NjMwMVx1NUY4NVx1NjgzOFx1NUJGOVx1RkYwQ1x1NjVFMlx1NEUwRFx1NTM0N1x1N0VBN1x1NEU1Rlx1NEUwRFx1NEY1Q1x1NUU5RlxyXG4gICAgY29uc3QgdW5yZXNvbHZlZCA9XHJcbiAgICAgIHBlbmRpbmdWZXJpZnkgIT09IG51bGwgJiZcclxuICAgICAgbGlzdC5zb21lKChpdGVtKSA9PiBpdGVtLnBpZCA9PT0gcGVuZGluZ1ZlcmlmeSAmJiBpdGVtLmluamVjdGVkICYmIGl0ZW0uY29ubmVjdGVkICYmIGl0ZW0udWluID09PSAnJylcclxuICAgIGlmIChtaW5lKSB7XHJcbiAgICAgIGxhc3RJbmplY3RlZFBpZCA9IG1pbmUucGlkXHJcbiAgICAgIGlmICghbGFzdEF0dGFjaC5vaykge1xyXG4gICAgICAgIGxhc3RBdHRhY2ggPSB7IGF0OiBEYXRlLm5vdygpLCBvazogdHJ1ZSwgbWVzc2FnZTogYFx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1RkYwOHBpZCAke21pbmUucGlkfVx1RkYwOVx1NURGMlx1NjNBNVx1NTE2NWAgfVxyXG4gICAgICAgIGxvZy5pbmZvKGBcdTUzRDFcdTczQjBcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTVERjJcdTYzQTVcdTUxNjVcdUZGMDhwaWQgJHttaW5lLnBpZH1cdUZGMDlcdUZGMENcdTYzQTVcdTUxNjVcdTcyQjZcdTYwMDFcdTVERjJcdTY2RjRcdTZCNjNgKVxyXG4gICAgICB9XHJcbiAgICB9IGVsc2UgaWYgKGxhc3RBdHRhY2gub2sgJiYgIWluR3JhY2UgJiYgIXVucmVzb2x2ZWQpIHtcclxuICAgICAgbGFzdEF0dGFjaCA9IHsgYXQ6IDAsIG9rOiBmYWxzZSwgbWVzc2FnZTogJycgfVxyXG4gICAgICAvLyBob29rIFx1OEZEOFx1NTcyOFx1NzY4NFx1NEZERFx1NzU1OVx1OEZEQlx1N0EwQlx1NTNGN1x1RkYwOFx1NjRBNFx1OTUwMFx1NjVGNlx1NzUyOFx1RkYwOVx1RkYwQ2hvb2sgXHU2Q0ExXHU0RTg2XHU3Njg0XHU0RTIyXHU2Mzg5XHVGRjFCXHU2ODM4XHU1QkY5XHU2MjRCXHU2N0M0XHU1M0VBXHU1NzI4IGhvb2sgXHU2Q0ExXHU0RTg2XHU2NUY2XHU0RjVDXHU1RTlGXHJcbiAgICAgIGNvbnN0IGhvb2tlZCA9IGxhc3RJbmplY3RlZFBpZCAhPT0gbnVsbCAmJiBsaXN0LnNvbWUoKGl0ZW0pID0+IGl0ZW0ucGlkID09PSBsYXN0SW5qZWN0ZWRQaWQgJiYgaXRlbS5pbmplY3RlZClcclxuICAgICAgaWYgKCFob29rZWQpIGxhc3RJbmplY3RlZFBpZCA9IG51bGxcclxuICAgICAgaWYgKHBlbmRpbmdWZXJpZnkgIT09IG51bGwgJiYgIWxpc3Quc29tZSgoaXRlbSkgPT4gaXRlbS5waWQgPT09IHBlbmRpbmdWZXJpZnkgJiYgaXRlbS5pbmplY3RlZCkpIHtcclxuICAgICAgICBwZW5kaW5nVmVyaWZ5ID0gbnVsbFxyXG4gICAgICB9XHJcbiAgICAgIGxvZy5pbmZvKCdcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTc2ODRcdTYzQTVcdTUxNjVcdTVERjJcdTU5MzFcdTY1NDhcdUZGMDhcdThGREJcdTdBMEJcdTRFMERcdTU3MjhcdTYyMTYgaG9vayBcdTg4QUJcdTY0QTRcdTk1MDBcdUZGMDlcdUZGMENcdTYzQTVcdTUxNjVcdTcyQjZcdTYwMDFcdTVERjJcdTY2RjRcdTZCNjNcdTRFM0FcdTY3MkFcdTYzQTVcdTUxNjUnKVxyXG4gICAgfVxyXG4gIH1cclxuXHJcbiAgcmV0dXJuIHtcclxuICAgIGFzeW5jIHJ1bm5pbmcoKTogUHJvbWlzZTxib29sZWFuPiB7XHJcbiAgICAgIHJldHVybiBhbGl2ZSgpIHx8IChhd2FpdCB3ZWJ1aS5ydW5uaW5nKCkpIHx8IChhd2FpdCBwcm9iZUxpc3RlbmluZygpKVxyXG4gICAgfSxcclxuICAgIGlzU3RhcnRpbmcoKTogYm9vbGVhbiB7XHJcbiAgICAgIHJldHVybiBwZW5kaW5nICE9PSBudWxsXHJcbiAgICB9LFxyXG4gICAgc3RhcnQ6IHN0YXJ0T25jZSxcclxuICAgIHByb2Nlc3NlcygpOiBQcm9taXNlPFNub3dMdW1hUHJvY2Vzc1tdPiB7XHJcbiAgICAgIHJldHVybiB3ZWJ1aS5wcm9jZXNzZXMoKS50aGVuKChsaXN0KSA9PiB7XHJcbiAgICAgICAgcmVtZW1iZXJCb3ROaWNrbmFtZShsaXN0KVxyXG4gICAgICAgIHJldHVybiBsaXN0XHJcbiAgICAgIH0pXHJcbiAgICB9LFxyXG4gICAgcmVmcmVzaFByb2Nlc3MocGlkOiBudW1iZXIpOiBQcm9taXNlPFNub3dMdW1hUHJvY2VzcyB8IG51bGw+IHtcclxuICAgICAgcmV0dXJuIHdlYnVpLnJlZnJlc2hQcm9jZXNzKHBpZCkudGhlbigocHJvYykgPT4ge1xyXG4gICAgICAgIGlmIChwcm9jKSByZW1lbWJlckJvdE5pY2tuYW1lKFtwcm9jXSlcclxuICAgICAgICByZXR1cm4gcHJvY1xyXG4gICAgICB9KVxyXG4gICAgfSxcclxuICAgIGFzeW5jIGF0dGFjaEJvdChwaWQ/OiBudW1iZXIpOiBQcm9taXNlPEF0dGFjaFJlc3VsdD4ge1xyXG4gICAgICBjb25zdCBib3QgPSBib3RRUSgpXHJcbiAgICAgIGlmICghYm90KSByZXR1cm4gcmVjb3JkKGZhbHNlLCAnXHU4RkQ4XHU2Q0ExXHU1ODZCXHU2NzNBXHU1NjY4XHU0RUJBIFFRIFx1NTNGNycpXHJcbiAgICAgIC8vIFx1OEJGQlx1OEZEQlx1N0EwQlx1NTIxN1x1ODg2OFx1NUZDNVx1OTg3Qlx1OTc2MFx1NjNBN1x1NTIzNlx1NTNGMFx1RkYxQVx1NUI4M1x1NkNBMVx1NTcyOFx1OEREMVx1NjVGNlx1NTE0OFx1N0VEOVx1NTFGQVx1NjYwRVx1Nzg2RVx1NTM5Rlx1NTZFMFx1RkYwQ1x1NTIyQlx1NjI4QSBmZXRjaCBcdTc2ODRcdTVFOTVcdTVDNDJcdTYyQTVcdTk1MTlcdTc2RjRcdTYzQTVcdTc1MjlcdTdFRDlcdTRFM0JcdTRFQkFcclxuICAgICAgaWYgKCEoYXdhaXQgd2VidWkucnVubmluZygpKSkge1xyXG4gICAgICAgIHJldHVybiByZWNvcmQoXHJcbiAgICAgICAgICBmYWxzZSxcclxuICAgICAgICAgIHBlbmRpbmcgPyAnU25vd0x1bWEgXHU2QjYzXHU1NzI4XHU1NDJGXHU1MkE4XHVGRjFBXHU3QjQ5XHU2M0E3XHU1MjM2XHU1M0YwXHU4RDc3XHU2NzY1XHU1MThEXHU2M0E1XHU1MTY1JyA6ICdTbm93THVtYSBcdTY3MkFcdTU0MkZcdTUyQThcdUZGMUFcdTUxNDhcdTU0MkZcdTUyQTggU25vd0x1bWEgXHU1MThEXHU2M0E1XHU1MTY1JyxcclxuICAgICAgICApXHJcbiAgICAgIH1cclxuICAgICAgbGV0IGxpc3Q6IFNub3dMdW1hUHJvY2Vzc1tdXHJcbiAgICAgIHRyeSB7XHJcbiAgICAgICAgbGlzdCA9IGF3YWl0IHdlYnVpLnByb2Nlc3NlcygpXHJcbiAgICAgIH0gY2F0Y2ggKGVycm9yKSB7XHJcbiAgICAgICAgcmV0dXJuIHJlY29yZChmYWxzZSwgYFx1OEJGQlx1NEUwRFx1NTIzMCBRUSBcdThGREJcdTdBMEJcdTUyMTdcdTg4NjhcdUZGMUEke2Rlc2NyaWJlUHJvY2Vzc0xpc3RFcnJvcihlcnJvcil9YClcclxuICAgICAgfVxyXG4gICAgICAvLyBTbm93THVtYSBcdTc2ODRcdThEMjZcdTUzRjdcdTdGMTNcdTVCNThcdTUzRUFcdTU3MjhcdTVCODNcdTgxRUFcdTVERjFcdTg5QzlcdTVGOTdcdTMwMENcdTgxMEZcdTMwMERcdTY1RjZcdTYyNERcdTUyMzdcdTY1QjBcdUZGMUFRUSBcdTkwMDBcdTUxRkFcdTUxOERcdTc2N0JcdTVGNTVcdTU0MEVcdTUzRUZcdTgwRkRcdTRFMDBcdTc2RjRcdTdFRDlcdTY1RTdcdTc2ODQgbnVsbFx1MzAwMlxyXG4gICAgICAvLyBcdTZDQTFcdThCQTRcdTUxRkFcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTMwMDFcdTUzQzhcdTY3MDlcdThCQTRcdTRFMERcdTUxRkFcdTUzRjdcdTc2ODRcdThGREJcdTdBMEJcdTY1RjZcdUZGMENcdTUxNDhcdThCQTlcdTYzQTdcdTUyMzZcdTUzRjBcdTkwMTBcdTRFMkFcdTkxQ0RcdTY1QjBcdTYzQTJcdTZENEJcdUZGMENcdTUxOERcdTYzMTFcdTMwMDJcclxuICAgICAgaWYgKCFsaXN0LnNvbWUoKGl0ZW0pID0+IGl0ZW0udWluID09PSBib3QpICYmIGxpc3Quc29tZSgoaXRlbSkgPT4gIWl0ZW0udWluKSkge1xyXG4gICAgICAgIGxpc3QgPSBhd2FpdCBQcm9taXNlLmFsbChcclxuICAgICAgICAgIGxpc3QubWFwKGFzeW5jIChpdGVtKSA9PiB7XHJcbiAgICAgICAgICAgIGlmIChpdGVtLnVpbikgcmV0dXJuIGl0ZW1cclxuICAgICAgICAgICAgdHJ5IHtcclxuICAgICAgICAgICAgICByZXR1cm4gKGF3YWl0IHdlYnVpLnJlZnJlc2hQcm9jZXNzKGl0ZW0ucGlkKSkgPz8gaXRlbVxyXG4gICAgICAgICAgICB9IGNhdGNoIHtcclxuICAgICAgICAgICAgICByZXR1cm4gaXRlbVxyXG4gICAgICAgICAgICB9XHJcbiAgICAgICAgICB9KSxcclxuICAgICAgICApXHJcbiAgICAgIH1cclxuICAgICAgbGV0IHByb2M6IFNub3dMdW1hUHJvY2VzcyB8IG51bGwgPSBudWxsXHJcbiAgICAgIGxldCByZWFzb24gPSAnJ1xyXG4gICAgICBpZiAodHlwZW9mIHBpZCA9PT0gJ251bWJlcicgJiYgcGlkID4gMCkge1xyXG4gICAgICAgIC8vIFx1NTQxMVx1NUJGQ1x1OTAxMFx1ODg0Q1x1NjNBNVx1NTE2NVx1RkYxQVx1NTNFQVx1OEJBNFx1NzUyOFx1NjIzN1x1NzBCOVx1NzY4NFx1OTBBM1x1NEUwMFx1NEUyQVx1OEZEQlx1N0EwQlx1RkYwQ1x1NEUwRFx1NTE4RFx1NjMwOVx1NTNGN1x1OTFDRFx1NjVCMFx1NjMxMVxyXG4gICAgICAgIGNvbnN0IGZvdW5kID0gbGlzdC5maW5kKChpdGVtKSA9PiBpdGVtLnBpZCA9PT0gcGlkKVxyXG4gICAgICAgIGlmICghZm91bmQpIHJldHVybiByZWNvcmQoZmFsc2UsIGBcdThGREJcdTdBMEIgJHtwaWR9IFx1NURGMlx1N0VDRlx1NEUwRFx1NTcyOFx1NEU4Nlx1RkYwQ1x1NTIzN1x1NjVCMFx1NTIxN1x1ODg2OFx1NTE4RFx1OEJENWApXHJcbiAgICAgICAgaWYgKCFmb3VuZC51aW4pIHJldHVybiByZWNvcmQoZmFsc2UsICdcdThGRDlcdTRFMkFcdThGREJcdTdBMEJcdThCQTRcdTRFMERcdTUxRkFcdTc2N0JcdTVGNTVcdTc2ODRcdTUzRjdcdUZGMUJcdTUxNDhcdTc2N0JcdTVGNTVcdTUyQTlcdTc0MDZcdTUzRjdcdUZGMENcdTdCNDkgU25vd0x1bWEgXHU4QkM2XHU1MjJCXHU1NDBFXHU1MThEXHU4QkQ1JylcclxuICAgICAgICBpZiAoZm91bmQudWluICE9PSBib3QpIHJldHVybiByZWNvcmQoZmFsc2UsIGBcdThGRDlcdTRFMkFcdThGREJcdTdBMEJcdTc2N0JcdTVGNTVcdTc2ODRcdTY2MkYgJHtmb3VuZC51aW59XHVGRjBDXHU0RTBEXHU2NjJGXHU1MkE5XHU3NDA2XHU1M0Y3ICR7Ym90fWApXHJcbiAgICAgICAgcHJvYyA9IGZvdW5kXHJcbiAgICAgIH0gZWxzZSB7XHJcbiAgICAgICAgY29uc3QgcGljayA9IHBpY2tCb3RQcm9jZXNzKGxpc3QsIGJvdClcclxuICAgICAgICBwcm9jID0gcGljay5wcm9jXHJcbiAgICAgICAgcmVhc29uID0gcGljay5yZWFzb25cclxuICAgICAgfVxyXG4gICAgICBpZiAoIXByb2MpIHJldHVybiByZWNvcmQoZmFsc2UsIHJlYXNvbilcclxuICAgICAgcmVtZW1iZXJCb3ROaWNrbmFtZShbcHJvY10pXHJcbiAgICAgIC8vIFx1NTQwQ1x1NEUwMFx1NjVGNlx1OTVGNFx1NTNFQVx1NEZERFx1NzU1OVx1NEUwMFx1NEUyQVx1NjNBNVx1NTE2NVx1RkYxQVx1NjNBNVx1NTE2NVx1NTI0RFx1NTE0OFx1NjRBNFx1OTUwMFx1OTY2NFx1NzZFRVx1NjgwN1x1OEZEQlx1N0EwQlx1NTkxNlx1NjI0MFx1NjcwOVx1NURGMlx1NjNBNVx1NTE2NVx1NzY4NFx1OEZEQlx1N0EwQlxyXG4gICAgICBjb25zdCBzdGFsZSA9IG5ldyBTZXQ8bnVtYmVyPigpXHJcbiAgICAgIGZvciAoY29uc3QgaXRlbSBvZiBsaXN0KSB7XHJcbiAgICAgICAgaWYgKChpdGVtLmluamVjdGVkIHx8IGl0ZW0uY29ubmVjdGVkKSAmJiBpdGVtLnBpZCAhPT0gcHJvYy5waWQpIHN0YWxlLmFkZChpdGVtLnBpZClcclxuICAgICAgfVxyXG4gICAgICBmb3IgKGNvbnN0IG9sZFBpZCBvZiBzdGFsZSkge1xyXG4gICAgICAgIHRyeSB7XHJcbiAgICAgICAgICBjb25zdCB1bmRvbmUgPSBhd2FpdCB3ZWJ1aS51bmxvYWQob2xkUGlkKVxyXG4gICAgICAgICAgaWYgKCF1bmRvbmUub2spIHtcclxuICAgICAgICAgICAgcmV0dXJuIHJlY29yZChcclxuICAgICAgICAgICAgICBmYWxzZSxcclxuICAgICAgICAgICAgICBgXHU1MjA3XHU2MzYyXHU1MkE5XHU3NDA2XHU1M0Y3XHU1OTMxXHU4RDI1XHVGRjFBXHU2NEE0XHU5NTAwIHBpZCAke29sZFBpZH0gXHU3Njg0XHU2M0E1XHU1MTY1XHU2Q0ExXHU2MjEwXHU1MjlGXHVGRjA4JHt1bmRvbmUubWVzc2FnZX1cdUZGMDlcdUZGMENcdTY3MkNcdTZCMjFcdTZDQTFcdTY3MDlcdTYzQTVcdTUxNjVcdTY1QjBcdTUzRjdgLFxyXG4gICAgICAgICAgICApXHJcbiAgICAgICAgICB9XHJcbiAgICAgICAgICBpZiAocGVuZGluZ1ZlcmlmeSA9PT0gb2xkUGlkKSBwZW5kaW5nVmVyaWZ5ID0gbnVsbFxyXG4gICAgICAgICAgaWYgKGxhc3RJbmplY3RlZFBpZCA9PT0gb2xkUGlkKSBsYXN0SW5qZWN0ZWRQaWQgPSBudWxsXHJcbiAgICAgICAgICBsb2cuaW5mbyhgXHU1MjA3XHU2MzYyXHU1MkE5XHU3NDA2XHU1M0Y3XHVGRjFBXHU1REYyXHU2NEE0XHU5NTAwIHBpZCAke29sZFBpZH0gXHU3Njg0XHU2M0E1XHU1MTY1YClcclxuICAgICAgICB9IGNhdGNoIChlcnJvcikge1xyXG4gICAgICAgICAgcmV0dXJuIHJlY29yZChcclxuICAgICAgICAgICAgZmFsc2UsXHJcbiAgICAgICAgICAgIGBcdTUyMDdcdTYzNjJcdTUyQTlcdTc0MDZcdTUzRjdcdTU5MzFcdThEMjVcdUZGMUFcdTY0QTRcdTk1MDAgcGlkICR7b2xkUGlkfSBcdTc2ODRcdTYzQTVcdTUxNjVcdTUxRkFcdTk1MTlcdUZGMDgkeyhlcnJvciBhcyBFcnJvcikubWVzc2FnZX1cdUZGMDlcdUZGMENcdTY3MkNcdTZCMjFcdTZDQTFcdTY3MDlcdTYzQTVcdTUxNjVcdTY1QjBcdTUzRjdgLFxyXG4gICAgICAgICAgKVxyXG4gICAgICAgIH1cclxuICAgICAgfVxyXG4gICAgICBpZiAocHJvYy5pbmplY3RlZCAmJiBwcm9jLmNvbm5lY3RlZCkge1xyXG4gICAgICAgIGxhc3RJbmplY3RlZFBpZCA9IHByb2MucGlkXHJcbiAgICAgICAgbGFzdEF0dGFjaCA9IHsgYXQ6IERhdGUubm93KCksIG9rOiB0cnVlLCBtZXNzYWdlOiBgXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHVGRjA4cGlkICR7cHJvYy5waWR9XHVGRjA5XHU1REYyXHU2M0E1XHU1MTY1YCB9XHJcbiAgICAgICAgcmV0dXJuIGxhc3RBdHRhY2hcclxuICAgICAgfVxyXG4gICAgICB0cnkge1xyXG4gICAgICAgIGNvbnN0IHJlc3VsdCA9IGF3YWl0IHdlYnVpLmxvYWQocHJvYy5waWQpXHJcbiAgICAgICAgaWYgKHJlc3VsdC5vaykgbGFzdEluamVjdGVkUGlkID0gcHJvYy5waWRcclxuICAgICAgICByZXR1cm4gcmVjb3JkKHJlc3VsdC5vaywgcmVzdWx0Lm9rID8gYFx1NURGMlx1NjNBNVx1NTE2NSBRUSBcdThGREJcdTdBMEJcdUZGMDhwaWQgJHtwcm9jLnBpZH1cdUZGMDlgIDogYFx1NjNBNVx1NTE2NVx1NTkzMVx1OEQyNVx1RkYxQSR7cmVzdWx0Lm1lc3NhZ2V9YClcclxuICAgICAgfSBjYXRjaCAoZXJyb3IpIHtcclxuICAgICAgICByZXR1cm4gcmVjb3JkKGZhbHNlLCBgXHU2M0E1XHU1MTY1XHU1OTMxXHU4RDI1XHVGRjFBJHsoZXJyb3IgYXMgRXJyb3IpLm1lc3NhZ2V9YClcclxuICAgICAgfVxyXG4gICAgfSxcclxuICAgIGFzeW5jIHVubG9hZExhc3QocGlkPzogbnVtYmVyKTogUHJvbWlzZTxTbm93THVtYVJlc3VsdD4ge1xyXG4gICAgICBsZXQgdGFyZ2V0ID0gdHlwZW9mIHBpZCA9PT0gJ251bWJlcicgJiYgcGlkID4gMCA/IHBpZCA6IGxhc3RJbmplY3RlZFBpZFxyXG4gICAgICBpZiAoIXRhcmdldCkge1xyXG4gICAgICAgIC8vIFx1NkNBMVx1NjcwOVx1NjcyQ1x1NkIyMVx1OEJCMFx1NUY1NVx1RkYwOFx1NkJENFx1NTk4Mlx1NjYyRlx1NEUwQVx1NkIyMVx1NEYxQVx1OEJERFx1NjNBNVx1NTE2NVx1NzY4NFx1RkYwOVx1RkYxQVx1NjMwOVx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1NjI3RVx1OTBBM1x1NEUyQVx1NURGMlx1NjNBNVx1NTE2NVx1NzY4NFx1OEZEQlx1N0EwQlxyXG4gICAgICAgIHRyeSB7XHJcbiAgICAgICAgICBjb25zdCBsaXN0ID0gYXdhaXQgd2VidWkucHJvY2Vzc2VzKClcclxuICAgICAgICAgIGNvbnN0IGJvdCA9IGJvdFFRKClcclxuICAgICAgICAgIGNvbnN0IGZvdW5kID0gbGlzdC5maW5kKChpdGVtKSA9PiBpdGVtLnVpbiA9PT0gYm90ICYmIChpdGVtLmluamVjdGVkIHx8IGl0ZW0uY29ubmVjdGVkKSlcclxuICAgICAgICAgIHRhcmdldCA9IGZvdW5kPy5waWQgPz8gMFxyXG4gICAgICAgIH0gY2F0Y2ggKGVycm9yKSB7XHJcbiAgICAgICAgICByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6IGBcdThCRkJcdTRFMERcdTUyMzAgUVEgXHU4RkRCXHU3QTBCXHU1MjE3XHU4ODY4XHVGRjFBJHtkZXNjcmliZVByb2Nlc3NMaXN0RXJyb3IoZXJyb3IpfWAgfVxyXG4gICAgICAgIH1cclxuICAgICAgfVxyXG4gICAgICBpZiAoIXRhcmdldCkgcmV0dXJuIHsgb2s6IGZhbHNlLCBtZXNzYWdlOiAnXHU2Q0ExXHU2NzA5XHU1M0VGXHU2NEE0XHU5NTAwXHU3Njg0XHU2M0E1XHU1MTY1XHVGRjFBXHU1MTQ4XHU1NzI4XHU3QjJDIDMgXHU2QjY1XHU2M0E1XHU1MTY1XHU1MkE5XHU3NDA2XHU1M0Y3JyB9XHJcbiAgICAgIHRyeSB7XHJcbiAgICAgICAgY29uc3QgcmVzdWx0ID0gYXdhaXQgd2VidWkudW5sb2FkKHRhcmdldClcclxuICAgICAgICBpZiAocmVzdWx0Lm9rKSB7XHJcbiAgICAgICAgICBwZW5kaW5nVmVyaWZ5ID0gbnVsbFxyXG4gICAgICAgICAgaWYgKGxhc3RJbmplY3RlZFBpZCA9PT0gdGFyZ2V0KSBsYXN0SW5qZWN0ZWRQaWQgPSBudWxsXHJcbiAgICAgICAgICBsYXN0QXR0YWNoID0geyBhdDogRGF0ZS5ub3coKSwgb2s6IGZhbHNlLCBtZXNzYWdlOiBgXHU1REYyXHU2NEE0XHU5NTAwIHBpZCAke3RhcmdldH0gXHU3Njg0XHU2M0E1XHU1MTY1YCB9XHJcbiAgICAgICAgICBsb2cuaW5mbyhsYXN0QXR0YWNoLm1lc3NhZ2UpXHJcbiAgICAgICAgfSBlbHNlIHtcclxuICAgICAgICAgIGxvZy53YXJuKGBcdTY0QTRcdTk1MDAgcGlkICR7dGFyZ2V0fSBcdTc2ODRcdTYzQTVcdTUxNjVcdTU5MzFcdThEMjVcdUZGMUEke3Jlc3VsdC5tZXNzYWdlIHx8ICdcdTY0QTRcdTk1MDBcdTU5MzFcdThEMjUnfWApXHJcbiAgICAgICAgfVxyXG4gICAgICAgIHJldHVybiByZXN1bHRcclxuICAgICAgfSBjYXRjaCAoZXJyb3IpIHtcclxuICAgICAgICByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6IGBcdTY0QTRcdTk1MDBcdTYzQTVcdTUxNjVcdTU5MzFcdThEMjVcdUZGMUEkeyhlcnJvciBhcyBFcnJvcikubWVzc2FnZX1gIH1cclxuICAgICAgfVxyXG4gICAgfSxcclxuICAgIHJlY29uY2lsZUF0dGFjaCxcclxuICAgIGFzeW5jIGNvbmZpcm1Mb2dpbih1aW46IHN0cmluZyk6IFByb21pc2U8Ym9vbGVhbj4ge1xyXG4gICAgICBjb25zdCBib3QgPSBib3RRUSgpXHJcbiAgICAgIGNvbnN0IHBlbmQgPSBwZW5kaW5nVmVyaWZ5XHJcbiAgICAgIGlmIChTdHJpbmcodWluKSA9PT0gYm90KSB7XHJcbiAgICAgICAgaWYgKHBlbmQgIT09IG51bGwpIHtcclxuICAgICAgICAgIHBlbmRpbmdWZXJpZnkgPSBudWxsXHJcbiAgICAgICAgICBsYXN0QXR0YWNoID0geyBhdDogRGF0ZS5ub3coKSwgb2s6IHRydWUsIG1lc3NhZ2U6IGBcdTVERjJcdTY4MzhcdTVCRjlcdUZGMUFwaWQgJHtwZW5kfSBcdTc2N0JcdTVGNTVcdTc2ODRcdTVDMzFcdTY2MkZcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjcgJHtib3R9YCB9XHJcbiAgICAgICAgICBsb2cuaW5mbyhsYXN0QXR0YWNoLm1lc3NhZ2UpXHJcbiAgICAgICAgfVxyXG4gICAgICAgIHJldHVybiB0cnVlXHJcbiAgICAgIH1cclxuICAgICAgcGVuZGluZ1ZlcmlmeSA9IG51bGxcclxuICAgICAgbGV0IHVuZG9uZSA9IGZhbHNlXHJcbiAgICAgIGlmIChwZW5kICE9PSBudWxsKSB7XHJcbiAgICAgICAgaWYgKGxhc3RJbmplY3RlZFBpZCA9PT0gcGVuZCkgbGFzdEluamVjdGVkUGlkID0gbnVsbFxyXG4gICAgICAgIHRyeSB7XHJcbiAgICAgICAgICB1bmRvbmUgPSAoYXdhaXQgd2VidWkudW5sb2FkKHBlbmQpKS5va1xyXG4gICAgICAgIH0gY2F0Y2ggKGVycm9yKSB7XHJcbiAgICAgICAgICBsb2cud2FybignXHU2NEE0XHU5NTAwXHU2M0E1XHU1MTY1XHU1OTMxXHU4RDI1XHVGRjFBJywgKGVycm9yIGFzIEVycm9yKS5tZXNzYWdlKVxyXG4gICAgICAgIH1cclxuICAgICAgfVxyXG4gICAgICBjb25zdCB0YWlsID0gcGVuZCA9PT0gbnVsbCA/ICcnIDogdW5kb25lID8gJ1x1RkYwQ1x1NUU3Nlx1NjRBNFx1OTUwMFx1NEU4Nlx1NjNBNVx1NTE2NScgOiBgXHVGRjFCcGlkICR7cGVuZH0gXHU3Njg0XHU2M0E1XHU1MTY1XHU2NEE0XHU0RTBEXHU2Mzg5XHVGRjBDXHU5MUNEXHU1NDJGXHU5MEEzXHU0RTJBIFFRIFx1NUMzMVx1NkNBMVx1NEU4NmBcclxuICAgICAgcmV0dXJuIHJlY29yZChmYWxzZSwgYFx1OEZERVx1NEUwQVx1NzY4NFx1NjYyRiAke3VpbiB8fCAnXHU2NzJBXHU3N0U1XHU1M0Y3J31cdUZGMENcdTRFMERcdTY2MkZcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjcgJHtib3R9XHVGRjBDXHU1REYyXHU2NUFEXHU1RjAwXHU0RTBEXHU3NTI4JHt0YWlsfWApLm9rXHJcbiAgICB9LFxyXG4gICAgbG9naW5TdGF0ZSgpOiB7IG9rOiBib29sZWFuOyBtZXNzYWdlOiBzdHJpbmc7IGNvZGU6IHN0cmluZyB9IHtcclxuICAgICAgcmV0dXJuIHdlYnVpLmxvZ2luU3RhdGUoKVxyXG4gICAgfSxcclxuICAgIHBhc3N3b3JkKCk6IHN0cmluZyB7XHJcbiAgICAgIHJldHVybiBvcHRpb25zLnBhc3N3b3JkKClcclxuICAgIH0sXHJcbiAgICBhc3luYyByZXNldFBhc3N3b3JkKCk6IFByb21pc2U8U25vd0x1bWFSZXN1bHQ+IHtcclxuICAgICAgY29uc3QgaW5zdCA9IGRldGVjdEluc3RhbGwoZGlyKCkpXHJcbiAgICAgIGlmICghaW5zdC5pbnN0YWxsZWQpIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogaW5zdC5yZWFzb24gfVxyXG4gICAgICBpZiAoY2hpbGQpIHtcclxuICAgICAgICB0cnkge1xyXG4gICAgICAgICAgY2hpbGQua2lsbCgpXHJcbiAgICAgICAgfSBjYXRjaCB7XHJcbiAgICAgICAgICAvLyBcdTVERjJcdTdFQ0ZcdTkwMDBcdTRFODZcclxuICAgICAgICB9XHJcbiAgICAgIH0gZWxzZSBpZiAoYXdhaXQgd2VidWkucnVubmluZygpKSB7XHJcbiAgICAgICAgLy8gXHU0RTBEXHU2NjJGXHU2M0QyXHU0RUY2XHU1NDJGXHU1MkE4XHU3Njg0XHVGRjFBXHU3ODZFXHU4QkE0XHU1MzYwXHU3NzQwXHU2M0E3XHU1MjM2XHU1M0YwXHU3QUVGXHU1M0UzXHU3Njg0XHU1QzMxXHU2NjJGXHU5MTREXHU3RjZFXHU3NkVFXHU1RjU1XHU5MUNDXHU5MEEzXHU0RUZEXHVGRjBDXHU2MjREXHU2NTYyXHU1MDVDXHU1QjgzXHJcbiAgICAgICAgY29uc3QgcGlkID0gYXdhaXQgZmluZFJ1bm5pbmdQaWQoKVxyXG4gICAgICAgIGlmICghcGlkKSByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6ICdcdTY3MDlcdTRFMDBcdTRFMkEgU25vd0x1bWEgXHU1NzI4XHU4RkQwXHU4ODRDXHVGRjBDXHU0RjQ2XHU0RTBEXHU2NjJGXHU5MTREXHU3RjZFXHU3NkVFXHU1RjU1XHU5MUNDXHU5MEEzXHU0RUZEXHVGRjBDXHU2Q0ExXHU2Q0Q1XHU2NkZGXHU0RjYwXHU5MUNEXHU3RjZFJyB9XHJcbiAgICAgICAgdHJ5IHtcclxuICAgICAgICAgIHByb2Nlc3Mua2lsbChwaWQpXHJcbiAgICAgICAgfSBjYXRjaCAoZXJyb3IpIHtcclxuICAgICAgICAgIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogYFx1NTA1Q1x1NEUwRFx1NjM4OVx1NkI2M1x1NTcyOFx1OEZEMFx1ODg0Q1x1NzY4NCBTbm93THVtYVx1RkYxQSR7KGVycm9yIGFzIEVycm9yKS5tZXNzYWdlfWAgfVxyXG4gICAgICAgIH1cclxuICAgICAgfVxyXG4gICAgICBmb3IgKGxldCBpID0gMDsgaSA8IDIwICYmIChhd2FpdCB3ZWJ1aS5ydW5uaW5nKCkpOyBpICs9IDEpIGF3YWl0IHNsZWVwKDUwMClcclxuICAgICAgdHJ5IHtcclxuICAgICAgICB1bmxpbmtTeW5jKGpvaW4oaW5zdC5kaXIsICdjb25maWcnLCAnd2VidWkuanNvbicpKVxyXG4gICAgICB9IGNhdGNoIHtcclxuICAgICAgICAvLyBcdTY3MkNcdTY3NjVcdTVDMzFcdTZDQTFcdTY3MDlcclxuICAgICAgfVxyXG4gICAgICB3ZWJ1aS5yZXNldFRva2VuKClcclxuICAgICAgb3B0aW9ucy5zYXZlUGFzc3dvcmQoZ2VuZXJhdGVQYXNzd29yZCgpLCB0cnVlKVxyXG4gICAgICByZXR1cm4gc3RhcnRPbmNlKClcclxuICAgIH0sXHJcbiAgICBoZWFsTWlzc2luZ1Bhc3N3b3JkLFxyXG4gICAgcmVzZXQoKTogdm9pZCB7XHJcbiAgICAgIGxhc3RBdHRhY2ggPSB7IGF0OiAwLCBvazogZmFsc2UsIG1lc3NhZ2U6ICcnIH1cclxuICAgICAgcGVuZGluZ1ZlcmlmeSA9IG51bGxcclxuICAgICAgbGFzdEluamVjdGVkUGlkID0gbnVsbFxyXG4gICAgICBib3ROaWNrbmFtZSA9ICcnXHJcbiAgICAgIGJvdE5pY2tuYW1lRm9yID0gJydcclxuICAgICAgbGFzdFJlY29uY2lsZUF0ID0gMFxyXG4gICAgICB3ZWJ1aS5yZXNldFRva2VuKClcclxuICAgICAgbG9nLmluZm8oJ1x1NURGMlx1NkUwNVx1N0E3QSBTbm93THVtYSBcdTRGMUFcdThCRERcdTdGMTNcdTVCNTgnKVxyXG4gICAgfSxcclxuICAgIGRpc3Bvc2UoKTogdm9pZCB7XHJcbiAgICAgIGNvbnN0IHByb2MgPSBjaGlsZFxyXG4gICAgICBjaGlsZCA9IG51bGxcclxuICAgICAgaWYgKCFwcm9jIHx8IHByb2MuZXhpdENvZGUgIT09IG51bGwpIHJldHVyblxyXG4gICAgICB0cnkge1xyXG4gICAgICAgIHByb2Mua2lsbCgpXHJcbiAgICAgICAgbG9nLmluZm8oJ1x1NjNEMlx1NEVGNlx1NjUzNlx1NUMzRVx1RkYxQVx1NURGMlx1NTA1Q1x1NjM4OVx1ODFFQVx1NURGMVx1NTQyRlx1NTJBOFx1NzY4NCBTbm93THVtYScpXHJcbiAgICAgIH0gY2F0Y2gge1xyXG4gICAgICAgIC8vIFx1OEZEQlx1N0EwQlx1NURGMlx1N0VDRlx1ODFFQVx1NURGMVx1OTAwMFx1NTFGQVx1NEU4NlxyXG4gICAgICB9XHJcbiAgICB9LFxyXG4gICAgZ2V0IG93bnNQcm9jZXNzKCk6IGJvb2xlYW4ge1xyXG4gICAgICByZXR1cm4gQm9vbGVhbihjaGlsZClcclxuICAgIH0sXHJcbiAgICBnZXQgbGFzdEF0dGFjaCgpOiBBdHRhY2hSZXN1bHQge1xyXG4gICAgICByZXR1cm4gbGFzdEF0dGFjaFxyXG4gICAgfSxcclxuICAgIGdldCBib3ROaWNrbmFtZSgpOiBzdHJpbmcge1xyXG4gICAgICByZXR1cm4gYm90Tmlja25hbWVcclxuICAgIH0sXHJcbiAgICBnZXQgd2VidWlVcmwoKTogc3RyaW5nIHtcclxuICAgICAgcmV0dXJuIGAke3dlYnVpLmJhc2UoKX0vYFxyXG4gICAgfSxcclxuICB9XHJcbn1cclxuIiwgIi8vIEx1bWEgXHUwMEI3IFNub3dMdW1hIFx1NjNBN1x1NTIzNlx1NTNGMFx1RkYwOFdlYlVJXHVGRjA5XHU1QkEyXHU2MjM3XHU3QUVGXHVGRjFBXHU3NjdCXHU1RjU1XHU2MzYyIHRva2VuXHUzMDAxXHU4QkZCIFFRIFx1OEZEQlx1N0EwQlx1NTIxN1x1ODg2OFx1MzAwMVx1NkNFOFx1NTE2NSAvIFx1NjRBNFx1OTUwMFx1NkNFOFx1NTE2NVx1MzAwMlxyXG4vL1xyXG4vLyBcdTUzRUFcdTU3MjggMTI3LjAuMC4xOjx3ZWJ1aVBvcnQ+IFx1NEUwQVx1NTQ4Q1x1NjcyQ1x1NjczQVx1NzY4NCBTbm93THVtYSBcdThCRjRcdThCRERcdUZGMENcdTRFMERcdTc4QjBcdTVCODNcdTc2ODRcdTc1MjhcdTYyMzdcdTUzNEZcdThCQUVcdUZGMDhcdTU0MENcdTYxMEZcdTRFMEVcdTU0MjZcdTc1MzFcdTRFM0JcdTRFQkFcdTUxQjNcdTVCOUFcdUZGMDlcdTMwMDJcclxuLy8gXHU1QkM2XHU3ODAxXHU3NTMxXHU2M0QyXHU0RUY2XHU3NTFGXHU2MjEwXHU1RTc2XHU0RkREXHU1QjU4XHVGRjA4XHU3QjJDXHU0RTAwXHU2QjIxXHU1NDJGXHU1MkE4IFNub3dMdW1hIFx1NjVGNlx1OTAxQVx1OEZDNyBTTk9XTFVNQV9XRUJVSV9CT09UU1RSQVBfUEFTU1dPUkQgXHU0RUE0XHU3RUQ5XHU1QjgzXHVGRjA5XHVGRjBDXHJcbi8vIFx1NjI0MFx1NEVFNVx1OEZEOVx1OTFDQ1x1NTNFQVx1N0JBMVx1MzAwQ1x1NjJGRlx1NUJDNlx1NzgwMVx1NjM2MiB0b2tlblx1MzAwRFx1RkYwQ3Rva2VuIFx1OEZDN1x1NjcxRlx1NjIxNlx1NUJDNlx1NzgwMVx1NTNEOFx1NEU4Nlx1NUMzMVx1OTFDRFx1NjVCMFx1NzY3Qlx1NUY1NVx1MzAwMlxyXG5cclxuaW1wb3J0IHsgcmVnaXN0ZXJTZWNyZXQgfSBmcm9tICcuLi8uLi9jb3JlL3JlZGFjdC5qcydcclxuXHJcbi8qKiBcdTYzQTdcdTUyMzZcdTUzRjBcdTkxQ0NcdTRFMDBcdTRFMkEgUVEgXHU4RkRCXHU3QTBCXHU3Njg0XHU3MkI2XHU2MDAxXHVGRjA4XHU1QjU3XHU2QkI1XHU4OEMxXHU1MjZBXHU4MUVBIC9hcGkvcHJvY2Vzc2VzXHVGRjA5XHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgU25vd0x1bWFQcm9jZXNzIHtcclxuICAvKiogXHU4RkRCXHU3QTBCXHU1M0Y3XHUzMDAyICovXHJcbiAgcGlkOiBudW1iZXJcclxuICAvKiogXHU4RkRCXHU3QTBCXHU1NDBEXHVGRjA4XHU0RTAwXHU4MjJDXHU2NjJGIFFRLmV4ZVx1RkYwOVx1MzAwMiAqL1xyXG4gIG5hbWU6IHN0cmluZ1xyXG4gIC8qKiBTbm93THVtYSBcdTVERjJcdTdFQ0ZcdTYyOEFcdThGRDlcdTRFMkFcdThGREJcdTdBMEIgaG9vayBcdTRFMEFcdTRFODZcdTMwMDIgKi9cclxuICBpbmplY3RlZDogYm9vbGVhblxyXG4gIC8qKiBob29rIFx1NEU0Qlx1NTQwRVx1NzY4NFx1OEZERVx1NjNBNVx1NjYyRlx1NTQyNlx1NkI2M1x1NUUzOFx1MzAwMiAqL1xyXG4gIGNvbm5lY3RlZDogYm9vbGVhblxyXG4gIC8qKiBcdThGRDlcdTRFMkFcdThGREJcdTdBMEJcdTkxQ0NcdTc2ODQgUVEgXHU1REYyXHU3RUNGXHU3NjdCXHU1RjU1XHUzMDAyICovXHJcbiAgbG9nZ2VkSW46IGJvb2xlYW5cclxuICAvKiogU25vd0x1bWEgXHU3RUQ5XHU3Njg0XHU1MzlGXHU1OUNCXHU3MkI2XHU2MDAxXHU2NTg3XHU1QjU3XHUzMDAyICovXHJcbiAgc3RhdHVzOiBzdHJpbmdcclxuICAvKiogU25vd0x1bWEgXHU3RUQ5XHU3Njg0XHU5NTE5XHU4QkVGXHVGRjA4XHU2Q0ExXHU2NzA5XHU1QzMxXHU2NjJGXHU3QTdBXHU0RTMyXHVGRjA5XHUzMDAyICovXHJcbiAgZXJyb3I6IHN0cmluZ1xyXG4gIC8qKiBcdTc2N0JcdTVGNTVcdTc2ODQgUVEgXHU1M0Y3XHVGRjFCXHU4QkE0XHU0RTBEXHU1MUZBXHU2NzY1XHU2NjJGXHU3QTdBXHU0RTMyXHUzMDAyICovXHJcbiAgdWluOiBzdHJpbmdcclxuICAvKiogXHU2NjM1XHU3OUYwXHUzMDAyICovXHJcbiAgbmlja25hbWU6IHN0cmluZ1xyXG59XHJcblxyXG4vKiogXHU2M0E3XHU1MjM2XHU1M0YwXHU1QkEyXHU2MjM3XHU3QUVGXHU5NzAwXHU4OTgxXHU3Njg0XHU4RjkzXHU1MTY1XHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgU25vd0x1bWFXZWJVaU9wdGlvbnMge1xyXG4gIC8qKiBcdTYzQTdcdTUyMzZcdTUzRjBcdTdBRUZcdTUzRTNcdUZGMDhcdTczQjBcdTUzRDZcdUZGMENcdTk3NjJcdTY3N0ZcdTY1MzlcdTRFODZcdTRFMERcdTc1MjhcdTkxQ0RcdTVFRkFcdUZGMDlcdTMwMDIgKi9cclxuICBwb3J0OiAoKSA9PiBudW1iZXJcclxuICAvKiogXHU2M0E3XHU1MjM2XHU1M0YwXHU1QkM2XHU3ODAxXHVGRjA4XHU3M0IwXHU1M0Q2XHVGRjA5XHUzMDAyICovXHJcbiAgcGFzc3dvcmQ6ICgpID0+IHN0cmluZ1xyXG59XHJcblxyXG4vKiogXHU2M0E3XHU1MjM2XHU1M0YwXHU1QkEyXHU2MjM3XHU3QUVGXHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgU25vd0x1bWFXZWJVaSB7XHJcbiAgLyoqIFx1NjNBN1x1NTIzNlx1NTNGMFx1NTczMFx1NTc0MFx1RkYwOFx1OTc2Mlx1Njc3Rlx1NEUwQVx1MzAwQ1x1NjI1M1x1NUYwMFx1NjNBN1x1NTIzNlx1NTNGMFx1MzAwRFx1NzUyOFx1RkYwOVx1MzAwMiAqL1xyXG4gIGJhc2UoKTogc3RyaW5nXHJcbiAgLyoqIFx1NzY3Qlx1NUY1NVx1NjM2MiB0b2tlblx1RkYxQlx1NkNBMVx1NUJDNlx1NzgwMSAvIFx1NUJDNlx1NzgwMVx1NEUwRFx1NUJGOVx1NEYxQVx1NjI5Qlx1OTUxOVx1MzAwMiAqL1xyXG4gIGxvZ2luKCk6IFByb21pc2U8c3RyaW5nPlxyXG4gIC8qKiBcdTYzQTdcdTUyMzZcdTUzRjBcdThGREJcdTdBMEJcdTY2MkZcdTU0MjZcdTU3MjhcdUZGMDhcdTgwRkRcdTU2REUgL2FwaS9zdGF0dXMgXHU1QzMxXHU3Qjk3XHVGRjA5XHUzMDAyICovXHJcbiAgcnVubmluZygpOiBQcm9taXNlPGJvb2xlYW4+XHJcbiAgLyoqIFx1NjcwMFx1OEZEMVx1NEUwMFx1NkIyMVx1NURGMlx1NzdFNVx1NzY4NFx1NzY3Qlx1NUY1NVx1N0VEM1x1OEJCQVx1RkYwOFx1NTNFQVx1OEJGQlx1N0YxM1x1NUI1OFx1RkYwQ1x1NEUwRFx1NEYxQVx1ODlFNlx1NTNEMVx1NzcxRlx1NUI5RVx1NzY3Qlx1NUY1NVx1RkYwOVx1MzAwMiAqL1xyXG4gIGxvZ2luU3RhdGUoKTogeyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nOyBjb2RlOiBzdHJpbmcgfVxyXG4gIC8qKiBcdTYyNEJcdTkxQ0NcdTY3MDlcdTZDQTFcdTY3MDlcdThGRDhcdTU3MjhcdTY3MDlcdTY1NDhcdTY3MUZcdTUxODVcdTc2ODRcdTc2N0JcdTVGNTUgdG9rZW5cdUZGMDhcdTU0MEVcdTUzRjBcdTVCRjlcdThEMjZcdTYzNkVcdTZCNjRcdTUxQjNcdTVCOUFcdTgwRkRcdTRFMERcdTgwRkRcdTY3RTVcdThGREJcdTdBMEJcdTUyMTdcdTg4NjhcdUZGMUJcdTZDQTEgdG9rZW4gXHU1QzMxXHU4REYzXHU4RkM3XHVGRjBDXHU3RUREXHU0RTBEXHU4OUU2XHU1M0QxXHU3NjdCXHU1RjU1XHVGRjA5XHUzMDAyICovXHJcbiAgaGFzVG9rZW4oKTogYm9vbGVhblxyXG4gIC8qKiBcdThCRkIgUVEgXHU4RkRCXHU3QTBCXHU1MjE3XHU4ODY4XHUzMDAyICovXHJcbiAgcHJvY2Vzc2VzKCk6IFByb21pc2U8U25vd0x1bWFQcm9jZXNzW10+XHJcbiAgLyoqXHJcbiAgICogXHU4QkE5IFNub3dMdW1hIFx1OTFDRFx1NjVCMFx1NjNBMlx1NkQ0Qlx1NjdEMFx1NEUyQVx1OEZEQlx1N0EwQlx1NzY3Qlx1NUY1NVx1NzY4NFx1OEQyNlx1NTNGN1x1RkYwOFx1NEYxQVx1NUYzQVx1NTIzNlx1NEY1Q1x1NUU5Rlx1NUI4M1x1NzY4NFx1OEQyNlx1NTNGN1x1N0YxM1x1NUI1OFx1RkYwOVx1RkYwQ1x1OEZENFx1NTZERVx1NjcwMFx1NjVCMFx1NzY4NFx1OEZEQlx1N0EwQlx1NEZFMVx1NjA2Rlx1MzAwMlxyXG4gICAqIEBwYXJhbSBwaWQgXHU4RkRCXHU3QTBCXHU1M0Y3XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NzAwXHU2NUIwXHU4RkRCXHU3QTBCXHU0RkUxXHU2MDZGXHVGRjFCXHU2M0E3XHU1MjM2XHU1M0YwXHU2Q0ExXHU3RUQ5XHU1NkRFXHU2NzY1XHU2NUY2XHU2NjJGIG51bGxcdTMwMDJcclxuICAgKi9cclxuICByZWZyZXNoUHJvY2VzcyhwaWQ6IG51bWJlcik6IFByb21pc2U8U25vd0x1bWFQcm9jZXNzIHwgbnVsbD5cclxuICAvKiogXHU3RUQ5XHU2N0QwXHU0RTJBXHU4RkRCXHU3QTBCXHU2Q0U4XHU1MTY1IGhvb2tcdTMwMDIgKi9cclxuICBsb2FkKHBpZDogbnVtYmVyKTogUHJvbWlzZTx7IG9rOiBib29sZWFuOyBtZXNzYWdlOiBzdHJpbmcgfT5cclxuICAvKiogXHU2NEE0XHU5NTAwXHU2N0QwXHU0RTJBXHU4RkRCXHU3QTBCXHU3Njg0XHU2Q0U4XHU1MTY1XHUzMDAyICovXHJcbiAgdW5sb2FkKHBpZDogbnVtYmVyKTogUHJvbWlzZTx7IG9rOiBib29sZWFuOyBtZXNzYWdlOiBzdHJpbmcgfT5cclxuICAvKiogXHU1RkQ4XHU2Mzg5XHU3RjEzXHU1QjU4XHU3Njg0IHRva2VuXHVGRjA4XHU5MUNEXHU1NDJGIFNub3dMdW1hIC8gXHU2NTM5XHU1QkM2XHU3ODAxXHU1NDBFXHU4QzAzXHU3NTI4XHVGRjA5XHUzMDAyICovXHJcbiAgcmVzZXRUb2tlbigpOiB2b2lkXHJcbn1cclxuXHJcbi8qKiB0b2tlbiBcdTY3MDlcdTY1NDhcdTY3MUZcdUZGMUEzMCBcdTUyMDZcdTk0OUZcdTVDMzFcdTkxQ0RcdTY1QjBcdTc2N0JcdTVGNTVcdTRFMDBcdTZCMjFcdUZGMENcdTkwN0ZcdTUxNERcdTYyRkZcdTc3NDBcdThGQzdcdTY3MUYgdG9rZW4gXHU0RTAwXHU3NkY0IDQwMVx1MzAwMiAqL1xyXG5jb25zdCBUT0tFTl9UVEwgPSAzMCAqIDYwXzAwMFxyXG5cclxuLyoqIFx1NzY3Qlx1NUY1NVx1NTkzMVx1OEQyNVx1NTQwRVx1NzY4NFx1NUMwMVx1OTUwMVx1RkYxQVx1NTQwQ1x1NEUwMFx1NUJDNlx1NzgwMVx1MzAwMVx1NTFCN1x1NTM3NFx1NkNBMVx1NTIzMFx1NEU0Qlx1NTI0RFx1NEUwRFx1NTE4RFx1NjI1MyAvYXBpL2xvZ2luXHVGRjA4XHU5NjMyXHU2QjYyXHU2MjhBXHU1QzFEXHU4QkQ1XHU2QjIxXHU2NTcwXHU4MDE3XHU1MTQ5XHVGRjA5XHUzMDAyICovXHJcbmludGVyZmFjZSBMb2dpbkJsb2NrIHtcclxuICAvKiogXHU4OUU2XHU1M0QxXHU1QzAxXHU5NTAxXHU2NUY2XHU3Njg0XHU1QkM2XHU3ODAxXHVGRjFBXHU1QkM2XHU3ODAxXHU2MzYyXHU0RTg2XHU1QzMxXHU4MUVBXHU1MkE4XHU4OUUzXHU5NjY0XHUzMDAyICovXHJcbiAgcGFzc3dvcmQ6IHN0cmluZ1xyXG4gIC8qKiBcdTVDMDFcdTk1MDFcdTUzOUZcdTU2RTBcdTUyMDZcdTdDN0JcdUZGMDhcdTRFMEUgU25vd0x1bWFXZWJVaUVycm9yLmNvZGUgXHU0RTAwXHU4MUY0XHVGRjA5XHUzMDAyICovXHJcbiAgY29kZTogc3RyaW5nXHJcbiAgLyoqIFx1N0VEOVx1NEUzQlx1NEVCQVx1NzcwQlx1NzY4NFx1OEJGNFx1NjYwRVx1MzAwMiAqL1xyXG4gIG1lc3NhZ2U6IHN0cmluZ1xyXG4gIC8qKiBcdTg5RTNcdTk2NjRcdTY1RjZcdTk1RjRcdUZGMDhcdTZCRUJcdTc5RDJcdUZGMDlcdUZGMUJJbmZpbml0eSA9IFx1N0I0OVx1NUJDNlx1NzgwMVx1NTNEOFx1NjZGNFx1NjIxNiByZXNldFRva2VuIFx1NjI0RFx1ODlFM1x1OTY2NFx1MzAwMiAqL1xyXG4gIHVudGlsOiBudW1iZXJcclxufVxyXG5cclxuLyoqIFx1NjNBN1x1NTIzNlx1NTNGMFx1NjNBNVx1NTNFM1x1OEMwM1x1NzUyOFx1NTkzMVx1OEQyNVx1RkYxQXN0YXR1cyBcdTY2MkYgSFRUUCBcdTcyQjZcdTYwMDFcdTc4MDFcdUZGMENjb2RlIFx1NjYyRlx1NjNEMlx1NEVGNlx1ODFFQVx1NURGMVx1NzY4NFx1NTIwNlx1N0M3Qlx1MzAwMiAqL1xyXG5leHBvcnQgY2xhc3MgU25vd0x1bWFXZWJVaUVycm9yIGV4dGVuZHMgRXJyb3Ige1xyXG4gIHJlYWRvbmx5IHN0YXR1czogbnVtYmVyXHJcbiAgcmVhZG9ubHkgY29kZTogc3RyaW5nXHJcblxyXG4gIC8qKlxyXG4gICAqIEBwYXJhbSBtZXNzYWdlIFx1N0VEOVx1NEUzQlx1NEVCQVx1NzcwQlx1NzY4NFx1OEJGNFx1NjYwRVx1MzAwMlxyXG4gICAqIEBwYXJhbSBvcHRpb25zLnN0YXR1cyBIVFRQIFx1NzJCNlx1NjAwMVx1NzgwMVx1RkYwODAgPSBcdTY4MzlcdTY3MkNcdTZDQTFcdThGREVcdTRFMEFcdUZGMDlcdTMwMDJcclxuICAgKiBAcGFyYW0gb3B0aW9ucy5jb2RlIFx1NTIwNlx1N0M3Qlx1RkYxQW5vLXBhc3N3b3JkIC8gbXVzdC1jaGFuZ2UgLyB1bmF1dGhvcml6ZWQgLyBsb2NrZWQgLyBzdGFsZSAvIG9mZmxpbmVcdTMwMDJcclxuICAgKi9cclxuICBjb25zdHJ1Y3RvcihtZXNzYWdlOiBzdHJpbmcsIG9wdGlvbnM6IHsgc3RhdHVzPzogbnVtYmVyOyBjb2RlPzogc3RyaW5nIH0gPSB7fSkge1xyXG4gICAgc3VwZXIobWVzc2FnZSlcclxuICAgIHRoaXMubmFtZSA9ICdTbm93THVtYVdlYlVpRXJyb3InXHJcbiAgICB0aGlzLnN0YXR1cyA9IG9wdGlvbnMuc3RhdHVzID8/IDBcclxuICAgIHRoaXMuY29kZSA9IG9wdGlvbnMuY29kZSA/PyAnJ1xyXG4gIH1cclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NjI4QVx1NEUwMFx1NEUyQSAvYXBpL3Byb2Nlc3NlcyBcdTY3NjFcdTc2RUVcdTg4QzFcdTUyNkFcdTYyMTBcdTk3NjJcdTY3N0ZcdTc1MjhcdTc2ODRcdTdFRDNcdTY3ODRcdTMwMDJcclxuICogQHBhcmFtIGl0ZW0gXHU2M0E3XHU1MjM2XHU1M0YwXHU4RkQ0XHU1NkRFXHU3Njg0XHU1MzlGXHU1OUNCXHU2NzYxXHU3NkVFXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1OEZEQlx1N0EwQlx1NEZFMVx1NjA2Rlx1RkYxQlx1NEUwRFx1NjYyRlx1NUJGOVx1OEM2MVx1NjIxNiBwaWQgXHU0RTBEXHU1NDA4XHU2Q0Q1XHU2NUY2XHU3RUQ5IG51bGxcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIHRvUHJvY2VzcyhpdGVtOiB1bmtub3duKTogU25vd0x1bWFQcm9jZXNzIHwgbnVsbCB7XHJcbiAgaWYgKCFpdGVtIHx8IHR5cGVvZiBpdGVtICE9PSAnb2JqZWN0JykgcmV0dXJuIG51bGxcclxuICBjb25zdCByYXcgPSBpdGVtIGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+XHJcbiAgY29uc3QgcGlkID0gTnVtYmVyKHJhdy5waWQpIHx8IDBcclxuICBpZiAocGlkIDw9IDApIHJldHVybiBudWxsXHJcbiAgY29uc3QgYWNjb3VudCA9IChyYXcuYWNjb3VudCAmJiB0eXBlb2YgcmF3LmFjY291bnQgPT09ICdvYmplY3QnID8gcmF3LmFjY291bnQgOiB7fSkgYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj5cclxuICAvLyBTbm93THVtYSBcdThCQTRcdTRFMERcdTUxRkFcdTUzRjdcdTY1RjZcdTUzRUZcdTgwRkRcdTdFRDkgbnVsbCAvICcnIC8gJzAnXHVGRjFBXHU3RURGXHU0RTAwXHU2MzA5XHU3QTdBXHU0RTMyXHU1OTA0XHU3NDA2XHVGRjBDXHU1MjJCXHU1RjUzXHU2MjEwXHU3NzFGXHU1QjlFXHU4RDI2XHU1M0Y3XHJcbiAgY29uc3QgcmF3VWluID0gU3RyaW5nKGFjY291bnQudWluID8/IHJhdy51aW4gPz8gJycpLnRyaW0oKVxyXG4gIHJldHVybiB7XHJcbiAgICBwaWQsXHJcbiAgICBuYW1lOiB0eXBlb2YgcmF3Lm5hbWUgPT09ICdzdHJpbmcnID8gcmF3Lm5hbWUgOiAnJyxcclxuICAgIGluamVjdGVkOiByYXcuaW5qZWN0ZWQgPT09IHRydWUsXHJcbiAgICBjb25uZWN0ZWQ6IHJhdy5jb25uZWN0ZWQgPT09IHRydWUsXHJcbiAgICBsb2dnZWRJbjogcmF3LmxvZ2dlZEluID09PSB0cnVlLFxyXG4gICAgc3RhdHVzOiB0eXBlb2YgcmF3LnN0YXR1cyA9PT0gJ3N0cmluZycgPyByYXcuc3RhdHVzIDogJycsXHJcbiAgICBlcnJvcjogdHlwZW9mIHJhdy5lcnJvciA9PT0gJ3N0cmluZycgPyByYXcuZXJyb3IgOiAnJyxcclxuICAgIHVpbjogcmF3VWluID09PSAnMCcgPyAnJyA6IHJhd1VpbixcclxuICAgIG5pY2tuYW1lOiB0eXBlb2YgYWNjb3VudC5uaWNrbmFtZSA9PT0gJ3N0cmluZycgPyBhY2NvdW50Lm5pY2tuYW1lIDogJycsXHJcbiAgfVxyXG59XHJcblxyXG4vKipcclxuICogXHU1MjFCXHU1RUZBXHU2M0E3XHU1MjM2XHU1M0YwXHU1QkEyXHU2MjM3XHU3QUVGXHUzMDAyXHJcbiAqIEBwYXJhbSBvcHRpb25zIFx1ODlDMSBTbm93THVtYVdlYlVpT3B0aW9uc1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTVCQTJcdTYyMzdcdTdBRUZcdTVCOUVcdTRGOEJcdUZGMDh0b2tlbiBcdTdGMTNcdTVCNThcdTU3MjhcdTk1RURcdTUzMDVcdTkxQ0NcdUZGMDlcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBjcmVhdGVTbm93THVtYVdlYlVpKG9wdGlvbnM6IFNub3dMdW1hV2ViVWlPcHRpb25zKTogU25vd0x1bWFXZWJVaSB7XHJcbiAgY29uc3QgeyBwb3J0LCBwYXNzd29yZCB9ID0gb3B0aW9uc1xyXG4gIGxldCB0b2tlbiA9ICcnXHJcbiAgbGV0IHRva2VuQXQgPSAwXHJcbiAgbGV0IHRva2VuUGFzc3dvcmQgPSAnJ1xyXG4gIC8qKiBcdTZCNjNcdTU3MjhcdThGREJcdTg4NENcdTc2ODRcdTc2N0JcdTVGNTVcdUZGMDhcdTVFNzZcdTUzRDFcdThDMDNcdTc1MjhcdTUxNzFcdTRFQUJcdTVCODNcdUZGMENcdTkwN0ZcdTUxNERcdTU0MENcdTY1RjZcdTYyNTNcdTU5N0RcdTUxRTBcdTZCMjEgL2FwaS9sb2dpblx1RkYwOVx1MzAwMiAqL1xyXG4gIGxldCBpbmZsaWdodDogUHJvbWlzZTxzdHJpbmc+IHwgbnVsbCA9IG51bGxcclxuICAvKiogXHU3NjdCXHU1RjU1XHU1OTMxXHU4RDI1XHU1NDBFXHU3Njg0XHU1QzAxXHU5NTAxXHVGRjFCXHU1QkM2XHU3ODAxXHU2MzYyXHU0RTg2XHU2MjE2IHJlc2V0VG9rZW4gXHU0RTRCXHU1MjREXHU0RTBEXHU1MThEXHU1QzFEXHU4QkQ1XHUzMDAyICovXHJcbiAgbGV0IGJsb2NrZWQ6IExvZ2luQmxvY2sgfCBudWxsID0gbnVsbFxyXG4gIC8qKiBcdTY3MDBcdThGRDFcdTRFMDBcdTZCMjFcdTVERjJcdTc3RTVcdTc2ODRcdTc2N0JcdTVGNTVcdTdFRDNcdThCQkFcdUZGMDhcdTk3NjJcdTY3N0ZcdTcyQjZcdTYwMDFcdTUzRUFcdThCRkJcdTVCODNcdUZGMENcdTRFMERcdTUxOERcdThGNkVcdThCRTJcdTg5RTZcdTUzRDFcdTc2N0JcdTVGNTVcdUZGMDlcdTMwMDIgKi9cclxuICBsZXQgbGFzdDogeyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nOyBjb2RlOiBzdHJpbmcgfSA9IHtcclxuICAgIG9rOiBmYWxzZSxcclxuICAgIG1lc3NhZ2U6ICdcdThGRDhcdTZDQTFcdTlBOENcdThCQzFcdTYzQTdcdTUyMzZcdTUzRjBcdTc2N0JcdTVGNTVcdUZGMUJcdTcwQjlcdTMwMENcdTYzQTVcdTUxNjVcdTMwMERcdTYyMTZcdTMwMENcdTc3MEJcdTc3MEJcdTY3MDlcdTU0RUFcdTRFOUIgUVEgXHU4RkRCXHU3QTBCXHUzMDBEXHU2NUY2XHU2MjREXHU0RjFBXHU3NjdCXHU1RjU1JyxcclxuICAgIGNvZGU6ICd1bmtub3duJyxcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NjNBN1x1NTIzNlx1NTNGMFx1NjgzOVx1NTczMFx1NTc0MFx1MzAwMlxyXG4gICAqIEByZXR1cm5zIGh0dHA6Ly8xMjcuMC4wLjE6PHBvcnQ+XHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gYmFzZSgpOiBzdHJpbmcge1xyXG4gICAgcmV0dXJuIGBodHRwOi8vMTI3LjAuMC4xOiR7cG9ydCgpfWBcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NEVDRSA0MjkgXHU1NENEXHU1RTk0XHU5MUNDXHU3Qjk3XHU1MUZBXHU4OTgxXHU3QjQ5XHU1OTFBXHU1QzExXHU3OUQyXHVGRjFBXHU0RjE4XHU1MTQ4IFJldHJ5LUFmdGVyXHVGRjBDXHU1MTc2XHU2QjIxXHU4QkZCXHU2M0QwXHU3OTNBXHU5MUNDXHU3Njg0XHUzMDBDTiBcdTc5RDJcdTMwMERcdTMwMDJcclxuICAgKiBAcGFyYW0gcmVzcG9uc2UgXHU1OTMxXHU4RDI1XHU1NENEXHU1RTk0XHUzMDAyXHJcbiAgICogQHBhcmFtIG1lc3NhZ2UgU25vd0x1bWEgXHU3RUQ5XHU3Njg0XHU2M0QwXHU3OTNBXHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU1MUI3XHU1Mzc0XHU3OUQyXHU2NTcwXHVGRjA4XHU4MUYzXHU1QzExIDFcdUZGMDlcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBsb2NrU2Vjb25kcyhyZXNwb25zZTogUmVzcG9uc2UsIG1lc3NhZ2U6IHN0cmluZyk6IG51bWJlciB7XHJcbiAgICBjb25zdCBoZWFkZXIgPSByZXNwb25zZS5oZWFkZXJzLmdldCgncmV0cnktYWZ0ZXInKVxyXG4gICAgaWYgKGhlYWRlcikge1xyXG4gICAgICBjb25zdCBzZWNvbmRzID0gTnVtYmVyKGhlYWRlcilcclxuICAgICAgaWYgKE51bWJlci5pc0Zpbml0ZShzZWNvbmRzKSAmJiBzZWNvbmRzID4gMCkgcmV0dXJuIHNlY29uZHNcclxuICAgICAgY29uc3QgYXQgPSBEYXRlLnBhcnNlKGhlYWRlcilcclxuICAgICAgaWYgKE51bWJlci5pc0Zpbml0ZShhdCkpIHJldHVybiBNYXRoLm1heCgxLCBNYXRoLmNlaWwoKGF0IC0gRGF0ZS5ub3coKSkgLyAxMDAwKSlcclxuICAgIH1cclxuICAgIGNvbnN0IGZvdW5kID0gLyhcXGQrKVxccypcdTc5RDIvLmV4ZWMobWVzc2FnZSlcclxuICAgIHJldHVybiBmb3VuZCA/IE51bWJlcihmb3VuZFsxXSkgOiA2MFxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU3NzBCXHU1RjUzXHU1MjREXHU1QkM2XHU3ODAxXHU2NzA5XHU2Q0ExXHU2NzA5XHU4RkQ4XHU1NzI4XHU3NTFGXHU2NTQ4XHU3Njg0XHU1QzAxXHU5NTAxXHVGRjA4XHU1QkM2XHU3ODAxXHU2MzYyXHU0RTg2XHU1QzMxXHU4MUVBXHU1MkE4XHU4OUUzXHU5NjY0XHVGRjA5XHUzMDAyXHJcbiAgICogQHBhcmFtIHB3IFx1NUY1M1x1NTI0RFx1NUJDNlx1NzgwMVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NzUxRlx1NjU0OFx1NEUyRFx1NzY4NFx1NUMwMVx1OTUwMVx1RkYxQlx1NkNBMVx1NjcwOVx1NTIxOSBudWxsXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gYWN0aXZlQmxvY2socHc6IHN0cmluZyk6IExvZ2luQmxvY2sgfCBudWxsIHtcclxuICAgIGlmICghYmxvY2tlZCkgcmV0dXJuIG51bGxcclxuICAgIGlmIChibG9ja2VkLnBhc3N3b3JkICE9PSBwdyB8fCBEYXRlLm5vdygpID49IGJsb2NrZWQudW50aWwpIHtcclxuICAgICAgLy8gXHU1MUI3XHU1Mzc0XHU3RUQzXHU2NzVGXHU1NDBFXHU2MDYyXHU1OTBEXHU2MjEwXHUzMDBDXHU2NzJBXHU3N0U1XHUzMDBEXHVGRjFBXHU0RTBCXHU2QjIxXHU2NENEXHU0RjVDXHU0RjFBXHU5MUNEXHU2NUIwXHU3NjdCXHU1RjU1XHVGRjBDXHU1MjJCXHU4QkE5XHU5NzYyXHU2NzdGXHU0RTAwXHU3NkY0XHU1MDVDXHU1NzI4XHU5MEEzXHU1M0U1XHU2NUU3XHU2M0QwXHU3OTNBXHU0RTBBXHJcbiAgICAgIGlmIChibG9ja2VkLmNvZGUgPT09ICdsb2NrZWQnKSB7XHJcbiAgICAgICAgbGFzdCA9IHsgb2s6IGZhbHNlLCBtZXNzYWdlOiAnXHU3NjdCXHU1RjU1XHU1MUI3XHU1Mzc0XHU1REYyXHU3RUQzXHU2NzVGXHVGRjFCXHU0RTBCXHU2QjIxXHU2NENEXHU0RjVDXHU0RjFBXHU5MUNEXHU2NUIwXHU3NjdCXHU1RjU1JywgY29kZTogJ3Vua25vd24nIH1cclxuICAgICAgfVxyXG4gICAgICBibG9ja2VkID0gbnVsbFxyXG4gICAgICByZXR1cm4gbnVsbFxyXG4gICAgfVxyXG4gICAgcmV0dXJuIGJsb2NrZWRcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NzcxRlx1NkI2M1x1NTNEMVx1NEUwMFx1NkIyMVx1NzY3Qlx1NUY1NVx1OEJGN1x1NkM0Mlx1RkYwOFx1NzUzMSBsb2dpbiBcdTc2ODQgc2luZ2xlLWZsaWdodCBcdTUzMDVcdTRGNEZcdUZGMDlcdTMwMDJcclxuICAgKiBAcGFyYW0gcHcgXHU1RjUzXHU1MjREXHU1QkM2XHU3ODAxXHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU4QkJGXHU5NUVFXHU0RUU0XHU3MjRDXHUzMDAyXHJcbiAgICovXHJcbiAgYXN5bmMgZnVuY3Rpb24gZG9Mb2dpbihwdzogc3RyaW5nKTogUHJvbWlzZTxzdHJpbmc+IHtcclxuICAgIHJlZ2lzdGVyU2VjcmV0KHB3KVxyXG4gICAgbGV0IHJlc3BvbnNlOiBSZXNwb25zZVxyXG4gICAgdHJ5IHtcclxuICAgICAgcmVzcG9uc2UgPSBhd2FpdCBmZXRjaChgJHtiYXNlKCl9L2FwaS9sb2dpbmAsIHtcclxuICAgICAgICBtZXRob2Q6ICdQT1NUJyxcclxuICAgICAgICBoZWFkZXJzOiB7ICdjb250ZW50LXR5cGUnOiAnYXBwbGljYXRpb24vanNvbicgfSxcclxuICAgICAgICBib2R5OiBKU09OLnN0cmluZ2lmeSh7IHBhc3N3b3JkOiBwdyB9KSxcclxuICAgICAgICBzaWduYWw6IEFib3J0U2lnbmFsLnRpbWVvdXQoMTUwMDApLFxyXG4gICAgICB9KVxyXG4gICAgfSBjYXRjaCAoZXJyb3IpIHtcclxuICAgICAgbGFzdCA9IHsgb2s6IGZhbHNlLCBtZXNzYWdlOiBgXHU4RkRFXHU0RTBEXHU0RTBBIFNub3dMdW1hIFx1NjNBN1x1NTIzNlx1NTNGMFx1RkYwOCR7YmFzZSgpfVx1RkYwOVx1RkYxQSR7KGVycm9yIGFzIEVycm9yKS5tZXNzYWdlfWAsIGNvZGU6ICdvZmZsaW5lJyB9XHJcbiAgICAgIHRocm93IG5ldyBTbm93THVtYVdlYlVpRXJyb3IobGFzdC5tZXNzYWdlLCB7IGNvZGU6ICdvZmZsaW5lJyB9KVxyXG4gICAgfVxyXG4gICAgY29uc3QgYm9keSA9IChhd2FpdCByZXNwb25zZS5qc29uKCkuY2F0Y2goKCkgPT4gKHt9KSkpIGFzIHtcclxuICAgICAgc3VjY2Vzcz86IGJvb2xlYW5cclxuICAgICAgdG9rZW4/OiBzdHJpbmdcclxuICAgICAgbWVzc2FnZT86IHN0cmluZ1xyXG4gICAgICBtdXN0Q2hhbmdlUGFzc3dvcmQ/OiBib29sZWFuXHJcbiAgICB9XHJcbiAgICBpZiAoYm9keS5tdXN0Q2hhbmdlUGFzc3dvcmQpIHtcclxuICAgICAgbGFzdCA9IHsgb2s6IGZhbHNlLCBtZXNzYWdlOiAnU25vd0x1bWEgXHU4OTgxXHU2QzQyXHU1MTQ4XHU1NzI4XHU1QjgzXHU4MUVBXHU1REYxXHU3Njg0XHU2M0E3XHU1MjM2XHU1M0YwXHU5MUNDXHU2NTM5XHU0RTAwXHU2QjIxXHU1QkM2XHU3ODAxJywgY29kZTogJ211c3QtY2hhbmdlJyB9XHJcbiAgICAgIGJsb2NrZWQgPSB7IHBhc3N3b3JkOiBwdywgY29kZTogJ211c3QtY2hhbmdlJywgbWVzc2FnZTogbGFzdC5tZXNzYWdlLCB1bnRpbDogSW5maW5pdHkgfVxyXG4gICAgICB0aHJvdyBuZXcgU25vd0x1bWFXZWJVaUVycm9yKGxhc3QubWVzc2FnZSwgeyBzdGF0dXM6IDQwMywgY29kZTogJ211c3QtY2hhbmdlJyB9KVxyXG4gICAgfVxyXG4gICAgaWYgKCFib2R5LnN1Y2Nlc3MgfHwgIWJvZHkudG9rZW4pIHtcclxuICAgICAgY29uc3QgbWVzc2FnZSA9IGJvZHkubWVzc2FnZSB8fCAnXHU3NjdCXHU1RjU1IFNub3dMdW1hIFx1NjNBN1x1NTIzNlx1NTNGMFx1NTkzMVx1OEQyNVx1RkYwOFx1NUJDNlx1NzgwMVx1NEUwRFx1NUJGOVx1RkYxRlx1RkYwOSdcclxuICAgICAgLy8gU25vd0x1bWEgXHU1M0VBXHU1QkY5XHU3NjdCXHU1RjU1XHU1QzFEXHU4QkQ1XHU5NjUwXHU2RDQxXHVGRjFBXHU2NDlFXHU0RTBBXHU5NjUwXHU1NDBFXHU1QzMxXHU2MzA5XHU1QjgzXHU3RUQ5XHU3Njg0XHU3OUQyXHU2NTcwXHU1MUI3XHU1Mzc0XHVGRjBDXHU2NzFGXHU5NUY0XHU3RUREXHU0RTBEXHU1MThEXHU2MjUzIC9hcGkvbG9naW5cclxuICAgICAgaWYgKHJlc3BvbnNlLnN0YXR1cyA9PT0gNDI5IHx8IC9cdTVDMURcdThCRDVcdThGQzdcdTU5MUF8dG9vIG1hbnkvaS50ZXN0KG1lc3NhZ2UpKSB7XHJcbiAgICAgICAgY29uc3Qgc2Vjb25kcyA9IGxvY2tTZWNvbmRzKHJlc3BvbnNlLCBtZXNzYWdlKVxyXG4gICAgICAgIGxhc3QgPSB7IG9rOiBmYWxzZSwgbWVzc2FnZTogYFx1NzY3Qlx1NUY1NVx1NUMxRFx1OEJENVx1OEZDN1x1NTkxQVx1RkYwQ1x1OEJGNyAke3NlY29uZHN9IFx1NzlEMlx1NTQwRVx1OTFDRFx1OEJENWAsIGNvZGU6ICdsb2NrZWQnIH1cclxuICAgICAgICBibG9ja2VkID0geyBwYXNzd29yZDogcHcsIGNvZGU6ICdsb2NrZWQnLCBtZXNzYWdlOiBsYXN0Lm1lc3NhZ2UsIHVudGlsOiBEYXRlLm5vdygpICsgc2Vjb25kcyAqIDEwMDAgfVxyXG4gICAgICAgIHRocm93IG5ldyBTbm93THVtYVdlYlVpRXJyb3IobGFzdC5tZXNzYWdlLCB7IHN0YXR1czogcmVzcG9uc2Uuc3RhdHVzLCBjb2RlOiAnbG9ja2VkJyB9KVxyXG4gICAgICB9XHJcbiAgICAgIC8vIFx1NUJDNlx1NzgwMVx1NEUwRFx1NUJGOSAvIFx1ODk4MVx1NkM0Mlx1NTE0OFx1NjUzOVx1NUJDNlx1NzgwMVx1OEZEOVx1N0M3Qlx1NTkzMVx1OEQyNVx1OTFDRFx1OEJENVx1NEU1Rlx1NkNBMVx1NzUyOFx1RkYxQVx1NTFCQlx1N0VEM1x1NTIzMFx1NUJDNlx1NzgwMVx1NTNEOFx1NjZGNFx1NjIxNiByZXNldFRva2VuXHJcbiAgICAgIGxhc3QgPSB7IG9rOiBmYWxzZSwgbWVzc2FnZSwgY29kZTogJ3VuYXV0aG9yaXplZCcgfVxyXG4gICAgICBibG9ja2VkID0geyBwYXNzd29yZDogcHcsIGNvZGU6ICd1bmF1dGhvcml6ZWQnLCBtZXNzYWdlLCB1bnRpbDogSW5maW5pdHkgfVxyXG4gICAgICB0aHJvdyBuZXcgU25vd0x1bWFXZWJVaUVycm9yKG1lc3NhZ2UsIHsgc3RhdHVzOiByZXNwb25zZS5zdGF0dXMsIGNvZGU6ICd1bmF1dGhvcml6ZWQnIH0pXHJcbiAgICB9XHJcbiAgICByZWdpc3RlclNlY3JldChib2R5LnRva2VuKVxyXG4gICAgdG9rZW4gPSBib2R5LnRva2VuXHJcbiAgICB0b2tlbkF0ID0gRGF0ZS5ub3coKVxyXG4gICAgdG9rZW5QYXNzd29yZCA9IHB3XHJcbiAgICBibG9ja2VkID0gbnVsbFxyXG4gICAgbGFzdCA9IHsgb2s6IHRydWUsIG1lc3NhZ2U6ICcnLCBjb2RlOiAnJyB9XHJcbiAgICByZXR1cm4gdG9rZW5cclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NzY3Qlx1NUY1NVx1NjM2MiB0b2tlblx1RkYwODMwIFx1NTIwNlx1OTQ5Rlx1NTE4NVx1NTkwRFx1NzUyOFx1RkYxQlx1NTQwQ1x1NEUwMFx1NjVGNlx1NTIzQlx1NTNFQVx1NTNEMVx1NEUwMFx1NkIyMVx1OEJGN1x1NkM0Mlx1RkYwOVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1OEJCRlx1OTVFRVx1NEVFNFx1NzI0Q1x1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIGxvZ2luKCk6IFByb21pc2U8c3RyaW5nPiB7XHJcbiAgICBjb25zdCBwdyA9IHBhc3N3b3JkKClcclxuICAgIGlmICh0b2tlbiAmJiB0b2tlblBhc3N3b3JkID09PSBwdyAmJiBEYXRlLm5vdygpIC0gdG9rZW5BdCA8IFRPS0VOX1RUTCkgcmV0dXJuIHRva2VuXHJcbiAgICBpZiAoIXB3KSB0aHJvdyBuZXcgU25vd0x1bWFXZWJVaUVycm9yKCdcdThGRDhcdTZDQTFcdTYyRkZcdTUyMzAgU25vd0x1bWEgXHU2M0E3XHU1MjM2XHU1M0YwXHU1QkM2XHU3ODAxJywgeyBjb2RlOiAnbm8tcGFzc3dvcmQnIH0pXHJcbiAgICBjb25zdCBibG9jayA9IGFjdGl2ZUJsb2NrKHB3KVxyXG4gICAgaWYgKGJsb2NrKSB7XHJcbiAgICAgIGNvbnN0IHdhaXQgPSBibG9jay51bnRpbCA9PT0gSW5maW5pdHkgPyAwIDogTWF0aC5tYXgoMSwgTWF0aC5jZWlsKChibG9jay51bnRpbCAtIERhdGUubm93KCkpIC8gMTAwMCkpXHJcbiAgICAgIGNvbnN0IG1lc3NhZ2UgPSBibG9jay5jb2RlID09PSAnbG9ja2VkJyAmJiB3YWl0ID8gYFx1NzY3Qlx1NUY1NVx1NUMxRFx1OEJENVx1OEZDN1x1NTkxQVx1RkYwQ1x1OEJGNyAke3dhaXR9IFx1NzlEMlx1NTQwRVx1OTFDRFx1OEJENWAgOiBibG9jay5tZXNzYWdlXHJcbiAgICAgIHRocm93IG5ldyBTbm93THVtYVdlYlVpRXJyb3IobWVzc2FnZSwgeyBjb2RlOiBibG9jay5jb2RlIH0pXHJcbiAgICB9XHJcbiAgICBpZiAoIWluZmxpZ2h0KSB7XHJcbiAgICAgIGluZmxpZ2h0ID0gZG9Mb2dpbihwdykuZmluYWxseSgoKSA9PiB7XHJcbiAgICAgICAgaW5mbGlnaHQgPSBudWxsXHJcbiAgICAgIH0pXHJcbiAgICB9XHJcbiAgICByZXR1cm4gaW5mbGlnaHRcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1OEMwM1x1NEUwMFx1NEUyQVx1NjNBN1x1NTIzNlx1NTNGMFx1NjNBNVx1NTNFM1x1MzAwMlxyXG4gICAqIEBwYXJhbSBwYXRoIFx1NzZGOFx1NUJGOVx1OERFRlx1NUY4NFx1RkYwQ1x1NEY4Qlx1NTk4MiAvYXBpL3Byb2Nlc3Nlc1x1MzAwMlxyXG4gICAqIEBwYXJhbSBpbml0IFx1OEJGN1x1NkM0Mlx1NTNDMlx1NjU3MFx1MzAwMlxyXG4gICAqIEBwYXJhbSBhdXRoIFx1NjYyRlx1NTQyNlx1NUUyNiB0b2tlblx1RkYwOFx1NzY3Qlx1NUY1NVx1MzAwMVx1NzJCNlx1NjAwMVx1NjNBNVx1NTNFM1x1NEUwRFx1OTcwMFx1ODk4MVx1RkYwOVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1ODlFM1x1Njc5MFx1NTQwRVx1NzY4NFx1NTRDRFx1NUU5NFx1NEY1M1x1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIGFwaTxUPihwYXRoOiBzdHJpbmcsIGluaXQ6IHsgbWV0aG9kPzogc3RyaW5nOyBib2R5PzogdW5rbm93biB9ID0ge30sIGF1dGggPSB0cnVlKTogUHJvbWlzZTxUPiB7XHJcbiAgICBjb25zdCBoZWFkZXJzOiBSZWNvcmQ8c3RyaW5nLCBzdHJpbmc+ID0geyAnY29udGVudC10eXBlJzogJ2FwcGxpY2F0aW9uL2pzb24nIH1cclxuICAgIGlmIChhdXRoKSBoZWFkZXJzWyd4LXNub3dsdW1hLXRva2VuJ10gPSBhd2FpdCBsb2dpbigpXHJcbiAgICBsZXQgcmVzcG9uc2U6IFJlc3BvbnNlXHJcbiAgICB0cnkge1xyXG4gICAgICByZXNwb25zZSA9IGF3YWl0IGZldGNoKGJhc2UoKSArIHBhdGgsIHtcclxuICAgICAgICBtZXRob2Q6IGluaXQubWV0aG9kID8/ICdHRVQnLFxyXG4gICAgICAgIGhlYWRlcnMsXHJcbiAgICAgICAgYm9keTogaW5pdC5ib2R5ID09PSB1bmRlZmluZWQgPyB1bmRlZmluZWQgOiBKU09OLnN0cmluZ2lmeShpbml0LmJvZHkpLFxyXG4gICAgICAgIHNpZ25hbDogQWJvcnRTaWduYWwudGltZW91dCgyMDAwMCksXHJcbiAgICAgIH0pXHJcbiAgICB9IGNhdGNoIChlcnJvcikge1xyXG4gICAgICB0aHJvdyBuZXcgU25vd0x1bWFXZWJVaUVycm9yKGBcdThGREVcdTRFMERcdTRFMEEgU25vd0x1bWEgXHU2M0E3XHU1MjM2XHU1M0YwXHVGRjA4JHtiYXNlKCl9XHVGRjA5XHVGRjFBJHsoZXJyb3IgYXMgRXJyb3IpLm1lc3NhZ2V9YCwge1xyXG4gICAgICAgIGNvZGU6ICdvZmZsaW5lJyxcclxuICAgICAgfSlcclxuICAgIH1cclxuICAgIGNvbnN0IGJvZHkgPSAoYXdhaXQgcmVzcG9uc2UuanNvbigpLmNhdGNoKCgpID0+ICh7fSkpKSBhcyBUICYgeyBtZXNzYWdlPzogc3RyaW5nIH1cclxuICAgIGlmIChyZXNwb25zZS5zdGF0dXMgPT09IDQwMSAmJiBhdXRoKSB7XHJcbiAgICAgIC8vIHRva2VuIFx1OEZDN1x1NjcxRiAvIFNub3dMdW1hIFx1OTFDRFx1NTQyRlx1RkYxQVx1NTNFQVx1NkUwNSB0b2tlblx1RkYwQ1x1NEUwQlx1NkIyMVx1NjRDRFx1NEY1Q1x1NEYxQVx1OTFDRFx1NjVCMFx1NzY3Qlx1NUY1NVx1NEUwMFx1NkIyMVxyXG4gICAgICB0b2tlbiA9ICcnXHJcbiAgICAgIGxhc3QgPSB7IG9rOiBmYWxzZSwgbWVzc2FnZTogJ1x1NjNBN1x1NTIzNlx1NTNGMFx1NzY3Qlx1NUY1NVx1NURGMlx1NTkzMVx1NjU0OFx1RkYwQ1x1NEUwQlx1NkIyMVx1NjRDRFx1NEY1Q1x1NEYxQVx1ODFFQVx1NTJBOFx1OTFDRFx1NjVCMFx1NzY3Qlx1NUY1NScsIGNvZGU6ICdzdGFsZScgfVxyXG4gICAgfVxyXG4gICAgaWYgKCFyZXNwb25zZS5vaykge1xyXG4gICAgICB0aHJvdyBuZXcgU25vd0x1bWFXZWJVaUVycm9yKGJvZHk/Lm1lc3NhZ2UgfHwgYFNub3dMdW1hIFx1NjNBN1x1NTIzNlx1NTNGMFx1OEZENFx1NTZERSBIVFRQICR7cmVzcG9uc2Uuc3RhdHVzfWAsIHtcclxuICAgICAgICBzdGF0dXM6IHJlc3BvbnNlLnN0YXR1cyxcclxuICAgICAgICBjb2RlOiByZXNwb25zZS5zdGF0dXMgPT09IDQwMSA/ICd1bmF1dGhvcml6ZWQnIDogJycsXHJcbiAgICAgIH0pXHJcbiAgICB9XHJcbiAgICByZXR1cm4gYm9keVxyXG4gIH1cclxuXHJcbiAgcmV0dXJuIHtcclxuICAgIGJhc2UsXHJcbiAgICBsb2dpbixcclxuICAgIGxvZ2luU3RhdGUoKTogeyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nOyBjb2RlOiBzdHJpbmcgfSB7XHJcbiAgICAgIC8vIFx1NTFCN1x1NTM3NFx1NEUyRFx1NzY4NFx1NzlEMlx1NjU3MFx1ODk4MVx1NzNCMFx1N0I5N1x1RkYwQ1x1OTc2Mlx1Njc3Rlx1NkJDRiAyIFx1NzlEMlx1OEY2RVx1OEJFMlx1NjI0RFx1ODBGRFx1NzcwQlx1NTIzMFx1NTAxMlx1OEJBMVx1NjVGNlx1NTcyOFx1OEQ3MFxyXG4gICAgICBjb25zdCBibG9jayA9IGFjdGl2ZUJsb2NrKHBhc3N3b3JkKCkpXHJcbiAgICAgIGlmIChibG9jayAmJiBibG9jay5jb2RlID09PSAnbG9ja2VkJykge1xyXG4gICAgICAgIGNvbnN0IHdhaXQgPSBNYXRoLm1heCgxLCBNYXRoLmNlaWwoKGJsb2NrLnVudGlsIC0gRGF0ZS5ub3coKSkgLyAxMDAwKSlcclxuICAgICAgICByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6IGBcdTc2N0JcdTVGNTVcdTVDMURcdThCRDVcdThGQzdcdTU5MUFcdUZGMENcdThCRjcgJHt3YWl0fSBcdTc5RDJcdTU0MEVcdTkxQ0RcdThCRDVgLCBjb2RlOiAnbG9ja2VkJyB9XHJcbiAgICAgIH1cclxuICAgICAgcmV0dXJuIHsgLi4ubGFzdCB9XHJcbiAgICB9LFxyXG4gICAgYXN5bmMgcnVubmluZygpOiBQcm9taXNlPGJvb2xlYW4+IHtcclxuICAgICAgdHJ5IHtcclxuICAgICAgICBjb25zdCByZXNwb25zZSA9IGF3YWl0IGZldGNoKGAke2Jhc2UoKX0vYXBpL3N0YXR1c2AsIHsgc2lnbmFsOiBBYm9ydFNpZ25hbC50aW1lb3V0KDMwMDApIH0pXHJcbiAgICAgICAgcmV0dXJuIHJlc3BvbnNlLnN0YXR1cyA+IDBcclxuICAgICAgfSBjYXRjaCB7XHJcbiAgICAgICAgcmV0dXJuIGZhbHNlXHJcbiAgICAgIH1cclxuICAgIH0sXHJcbiAgICBoYXNUb2tlbigpOiBib29sZWFuIHtcclxuICAgICAgcmV0dXJuIEJvb2xlYW4odG9rZW4gJiYgdG9rZW5QYXNzd29yZCA9PT0gcGFzc3dvcmQoKSAmJiBEYXRlLm5vdygpIC0gdG9rZW5BdCA8IFRPS0VOX1RUTClcclxuICAgIH0sXHJcbiAgICBhc3luYyBwcm9jZXNzZXMoKTogUHJvbWlzZTxTbm93THVtYVByb2Nlc3NbXT4ge1xyXG4gICAgICBjb25zdCBib2R5ID0gYXdhaXQgYXBpPHsgbGlzdD86IHVua25vd25bXSB9PignL2FwaS9wcm9jZXNzZXMnKVxyXG4gICAgICBjb25zdCBsaXN0ID0gQXJyYXkuaXNBcnJheShib2R5Lmxpc3QpID8gYm9keS5saXN0IDogW11cclxuICAgICAgcmV0dXJuIGxpc3QubWFwKHRvUHJvY2VzcykuZmlsdGVyKChpdGVtKTogaXRlbSBpcyBTbm93THVtYVByb2Nlc3MgPT4gaXRlbSAhPT0gbnVsbClcclxuICAgIH0sXHJcbiAgICAvKipcclxuICAgICAqIFx1OEJBOSBTbm93THVtYSBcdTkxQ0RcdTY1QjBcdTYzQTJcdTZENEJcdTY3RDBcdTRFMkFcdThGREJcdTdBMEJcdTc2N0JcdTVGNTVcdTc2ODRcdThEMjZcdTUzRjdcdUZGMDhcdTRGMUFcdTVGM0FcdTUyMzZcdTRGNUNcdTVFOUZcdTVCODNcdTc2ODRcdThEMjZcdTUzRjdcdTdGMTNcdTVCNThcdUZGMDlcdTMwMDJcclxuICAgICAqIEBwYXJhbSBwaWQgXHU4RkRCXHU3QTBCXHU1M0Y3XHUzMDAyXHJcbiAgICAgKiBAcmV0dXJucyBcdTY3MDBcdTY1QjBcdThGREJcdTdBMEJcdTRGRTFcdTYwNkZcdUZGMUJcdTYzQTdcdTUyMzZcdTUzRjBcdTZDQTFcdTdFRDlcdTU2REVcdTY3NjVcdTY1RjZcdTY2MkYgbnVsbFx1MzAwMlxyXG4gICAgICovXHJcbiAgICBhc3luYyByZWZyZXNoUHJvY2VzcyhwaWQ6IG51bWJlcik6IFByb21pc2U8U25vd0x1bWFQcm9jZXNzIHwgbnVsbD4ge1xyXG4gICAgICBjb25zdCBib2R5ID0gYXdhaXQgYXBpPHsgc3VjY2Vzcz86IGJvb2xlYW47IHByb2Nlc3M/OiB1bmtub3duIH0+KCcvYXBpL3Byb2Nlc3Nlcy8nICsgcGlkICsgJy9yZWZyZXNoJywge1xyXG4gICAgICAgIG1ldGhvZDogJ1BPU1QnLFxyXG4gICAgICB9KVxyXG4gICAgICByZXR1cm4gYm9keS5zdWNjZXNzID09PSB0cnVlID8gdG9Qcm9jZXNzKGJvZHkucHJvY2VzcykgOiBudWxsXHJcbiAgICB9LFxyXG4gICAgYXN5bmMgbG9hZChwaWQ6IG51bWJlcik6IFByb21pc2U8eyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nIH0+IHtcclxuICAgICAgY29uc3QgYm9keSA9IGF3YWl0IGFwaTx7IHN1Y2Nlc3M/OiBib29sZWFuOyBtZXNzYWdlPzogc3RyaW5nIH0+KGAvYXBpL3Byb2Nlc3Nlcy8ke3BpZH0vbG9hZGAsIHsgbWV0aG9kOiAnUE9TVCcgfSlcclxuICAgICAgcmV0dXJuIHsgb2s6IGJvZHkuc3VjY2VzcyA9PT0gdHJ1ZSwgbWVzc2FnZTogYm9keS5tZXNzYWdlIHx8IChib2R5LnN1Y2Nlc3MgPyAnJyA6ICdcdTZDRThcdTUxNjVcdTU5MzFcdThEMjUnKSB9XHJcbiAgICB9LFxyXG4gICAgYXN5bmMgdW5sb2FkKHBpZDogbnVtYmVyKTogUHJvbWlzZTx7IG9rOiBib29sZWFuOyBtZXNzYWdlOiBzdHJpbmcgfT4ge1xyXG4gICAgICBjb25zdCBib2R5ID0gYXdhaXQgYXBpPHsgc3VjY2Vzcz86IGJvb2xlYW47IG1lc3NhZ2U/OiBzdHJpbmcgfT4oYC9hcGkvcHJvY2Vzc2VzLyR7cGlkfS91bmxvYWRgLCB7XHJcbiAgICAgICAgbWV0aG9kOiAnUE9TVCcsXHJcbiAgICAgIH0pXHJcbiAgICAgIHJldHVybiB7IG9rOiBib2R5LnN1Y2Nlc3MgPT09IHRydWUsIG1lc3NhZ2U6IGJvZHkubWVzc2FnZSB8fCAoYm9keS5zdWNjZXNzID8gJycgOiAnXHU2NEE0XHU5NTAwXHU1OTMxXHU4RDI1JykgfVxyXG4gICAgfSxcclxuICAgIHJlc2V0VG9rZW4oKTogdm9pZCB7XHJcbiAgICAgIHRva2VuID0gJydcclxuICAgICAgdG9rZW5BdCA9IDBcclxuICAgICAgdG9rZW5QYXNzd29yZCA9ICcnXHJcbiAgICAgIGJsb2NrZWQgPSBudWxsXHJcbiAgICAgIGxhc3QgPSB7XHJcbiAgICAgICAgb2s6IGZhbHNlLFxyXG4gICAgICAgIG1lc3NhZ2U6ICdcdThGRDhcdTZDQTFcdTlBOENcdThCQzFcdTYzQTdcdTUyMzZcdTUzRjBcdTc2N0JcdTVGNTVcdUZGMUJcdTcwQjlcdTMwMENcdTYzQTVcdTUxNjVcdTMwMERcdTYyMTZcdTMwMENcdTc3MEJcdTc3MEJcdTY3MDlcdTU0RUFcdTRFOUIgUVEgXHU4RkRCXHU3QTBCXHUzMDBEXHU2NUY2XHU2MjREXHU0RjFBXHU3NjdCXHU1RjU1JyxcclxuICAgICAgICBjb2RlOiAndW5rbm93bicsXHJcbiAgICAgIH1cclxuICAgIH0sXHJcbiAgfVxyXG59XHJcbiIsICIvLyBMdW1hIFx1MDBCNyBcdTk3NjJcdTY3N0YgSFRUUCBcdTVDNDJcdUZGMUFcdTYyOEEgL2x1bWEvYXBpLyogXHU3Njg0XHU4REVGXHU3NTMxXHU2MzAyXHU1MjMwXHU1QkJGXHU0RTNCIHdlYlNlcnZlciBcdTRFMEFcdTMwMDJcclxuLy9cclxuLy8gXHU1MjA2XHU1QzQyXHVGRjFBXHU4RkQ5XHU5MUNDXHU1M0VBXHU1MDVBXHUzMDBDSFRUUCBcdThCRURcdTRFNDlcdTMwMERcdTIwMTRcdTIwMTRcdThCRkJcdThCRjdcdTZDNDJcdTRGNTNcdTMwMDFcdTYyRkMgSlNPTiBcdTU0Q0RcdTVFOTRcdTMwMDFcdTUzMDVcdTVGMDJcdTVFMzhcdTMwMDFcdTg5RTNcdTY3OTBcdTY3RTVcdThCRTJcdTUzQzJcdTY1NzBcdUZGMUJcclxuLy8gXHU0RTFBXHU1MkExXHU1MjI0XHU2NUFEXHU4RjZDXHU1M0QxXHU3RUQ5IGhvc3QvY29udHJvbC50c1x1RkYwOFNub3dMdW1hIFx1NjNBN1x1NTIzNlx1OTc2Mlx1RkYwOVx1NEUwRSBzdG9yZS9ydW50aW1lLnRzXHVGRjA4XHU2MTFGXHU3N0U1XHU1QzQyXHVGRjA5XHUzMDAyXHJcbi8vIFx1NjI0MFx1NEVFNVx1NTJBMFx1NEUwMFx1Njc2MVx1NjVCMFx1NjNBNVx1NTNFM1x1NjVGNlx1RkYwQ1x1NTNFQVx1OTcwMFx1ODk4MVx1NTcyOCBjb250cm9sIC8gcnVudGltZSBcdTUyQTBcdTRFMDBcdTRFMkFcdTY1QjlcdTZDRDVcdTMwMDJcclxuXHJcbmltcG9ydCB0eXBlIHsgRGlzcG9zYWJsZSwgSHR0cFJlcXVlc3QsIEh0dHBSZXNwb25zZSwgV2ViU2VydmVyU2VydmljZSB9IGZyb20gJy4uL3R5cGVzL2hvc3QtY29udGV4dC5qcydcclxuaW1wb3J0IHsgcmVkYWN0IH0gZnJvbSAnLi4vY29yZS9yZWRhY3QuanMnXHJcbmltcG9ydCB0eXBlIHsgRmVlZFJ1bnRpbWUgfSBmcm9tICcuLi9zdG9yZS9ydW50aW1lLmpzJ1xyXG5pbXBvcnQgdHlwZSB7IEx1bWFDb250cm9sIH0gZnJvbSAnLi9jb250cm9sLmpzJ1xyXG5cclxuLyoqIFx1NEUwMFx1Njc2MVx1OERFRlx1NzUzMVx1NzY4NFx1NTkwNFx1NzQwNlx1NTFGRFx1NjU3MFx1RkYxQVx1OEZENFx1NTZERVx1NzY4NFx1NUJGOVx1OEM2MVx1NEYxQVx1ODhBQlx1NUU4Rlx1NTIxN1x1NTMxNlx1NjIxMCBKU09OXHUzMDAyICovXHJcbnR5cGUgSGFuZGxlciA9IChyZXE6IEh0dHBSZXF1ZXN0LCByZXM6IEh0dHBSZXNwb25zZSkgPT4gdW5rbm93biB8IFByb21pc2U8dW5rbm93bj5cclxuXHJcbi8qKiBcdTZDRThcdTUxOENcdThERUZcdTc1MzFcdTk3MDBcdTg5ODFcdTc2ODRcdTRGOURcdThENTZcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBSZWdpc3RlclJvdXRlc09wdGlvbnMge1xyXG4gIC8qKiBcdTVCQkZcdTRFM0JcdTYzRDBcdTRGOUJcdTc2ODRcdTk3NjJcdTY3N0YgSFRUUCBcdTY3MERcdTUyQTFcdTMwMDIgKi9cclxuICB3ZWJTZXJ2ZXI6IFdlYlNlcnZlclNlcnZpY2VcclxuICAvKiogXHU1QkJGXHU0RTNCXHU3NTFGXHU1NDdEXHU1NDY4XHU2NzFGXHU2Q0U4XHU1MThDXHU1NjY4XHVGRjA4Y3R4LmVmZmVjdFx1RkYwOVx1RkYwQ1x1NzUyOFx1Njc2NVx1NTcyOFx1NjNEMlx1NEVGNlx1NTM3OFx1OEY3RFx1NjVGNlx1NjQ1OFx1NjM4OVx1OERFRlx1NzUzMVx1MzAwMiAqL1xyXG4gIGVmZmVjdChpbnN0YWxsOiAoKSA9PiBEaXNwb3NhYmxlIHwgdm9pZCwgbGFiZWw/OiBzdHJpbmcpOiB2b2lkXHJcbiAgLyoqIFx1NjNBNVx1NTNFM1x1NTI0RFx1N0YwMFx1RkYwQ1x1NEY4Qlx1NTk4MiAvbHVtYS9hcGlcdTMwMDIgKi9cclxuICBwcmVmaXg6IHN0cmluZ1xyXG4gIC8qKiBcdThGREVcdTYzQTVcdTYzQTdcdTUyMzZcdTk3NjJcdTMwMDIgKi9cclxuICBjb250cm9sOiBMdW1hQ29udHJvbFxyXG4gIC8qKiBcdTYxMUZcdTc3RTVcdTVDNDJcdThGRDBcdTg4NENcdTY1RjZcdUZGMDhcdTY3NDNcdTk2NTAgLyBcdTVCNThcdTUwQTggLyBcdTU2REVcdTg4NjUgLyBcdTZFMDVcdTk2NjRcdUZGMDlcdTMwMDIgKi9cclxuICBydW50aW1lOiBGZWVkUnVudGltZVxyXG59XHJcblxyXG4vKipcclxuICogXHU2Q0U4XHU1MThDXHU1MTY4XHU5MEU4XHU5NzYyXHU2NzdGXHU2M0E1XHU1M0UzXHUzMDAyXHJcbiAqIEBwYXJhbSBvcHRpb25zIFx1ODlDMSBSZWdpc3RlclJvdXRlc09wdGlvbnNcdTMwMDJcclxuICogQHJldHVybnMgXHU2NUUwXHVGRjA4XHU4REVGXHU3NTMxXHU5NjhGXHU2M0QyXHU0RUY2XHU3NTFGXHU1NDdEXHU1NDY4XHU2NzFGXHU4MUVBXHU1MkE4XHU2Q0U4XHU5NTAwXHVGRjA5XHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gcmVnaXN0ZXJSb3V0ZXMob3B0aW9uczogUmVnaXN0ZXJSb3V0ZXNPcHRpb25zKTogdm9pZCB7XHJcbiAgY29uc3QgeyB3ZWJTZXJ2ZXIsIGVmZmVjdCwgcHJlZml4LCBjb250cm9sLCBydW50aW1lIH0gPSBvcHRpb25zXHJcblxyXG4gIC8qKlxyXG4gICAqIFx1OEZENFx1NTZERSBKU09OIFx1NTRDRFx1NUU5NFx1MzAwMlxyXG4gICAqIEBwYXJhbSByZXMgXHU1NENEXHU1RTk0XHU1QkY5XHU4QzYxXHUzMDAyXHJcbiAgICogQHBhcmFtIGNvZGUgSFRUUCBcdTcyQjZcdTYwMDFcdTc4MDFcdTMwMDJcclxuICAgKiBAcGFyYW0gYm9keSBcdTU0Q0RcdTVFOTRcdTRGNTNcdUZGMDhcdTgxRUFcdTUyQTggSlNPTiBcdTVFOEZcdTUyMTdcdTUzMTZcdUZGMDlcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBzZW5kKHJlczogSHR0cFJlc3BvbnNlLCBjb2RlOiBudW1iZXIsIGJvZHk6IHVua25vd24pOiB2b2lkIHtcclxuICAgIHRyeSB7XHJcbiAgICAgIHJlcy5zdGF0dXNDb2RlID0gY29kZVxyXG4gICAgICByZXMuc2V0SGVhZGVyPy4oJ2NvbnRlbnQtdHlwZScsICdhcHBsaWNhdGlvbi9qc29uOyBjaGFyc2V0PXV0Zi04JylcclxuICAgICAgcmVzLnNldEhlYWRlcj8uKCdjYWNoZS1jb250cm9sJywgJ25vLXN0b3JlJylcclxuICAgICAgcmVzLmVuZD8uKEpTT04uc3RyaW5naWZ5KGJvZHkpKVxyXG4gICAgfSBjYXRjaCB7XHJcbiAgICAgIC8vIFx1OEZERVx1NjNBNVx1NURGMlx1N0VDRlx1NjVBRFx1NEU4Nlx1RkYwQ1x1NTE5OVx1NEUwRFx1OEZEQlx1NTNCQlx1NUMzMVx1N0I5N1x1NEU4NlxyXG4gICAgfVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU4QkZCXHU1QjhDXHU2NTc0XHU0RTJBXHU4QkY3XHU2QzQyXHU0RjUzXHU1RTc2XHU4OUUzXHU2NzkwXHU2MjEwIEpTT05cdUZGMUJcdTg5RTNcdTY3OTBcdTU5MzFcdThEMjVcdTdFRDlcdTdBN0FcdTVCRjlcdThDNjFcdTMwMDJcclxuICAgKiBAcGFyYW0gcmVxIFx1OEJGN1x1NkM0Mlx1NUJGOVx1OEM2MVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1ODlFM1x1Njc5MFx1N0VEM1x1Njc5Q1x1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIHJlYWRCb2R5KHJlcTogSHR0cFJlcXVlc3QpOiBQcm9taXNlPHVua25vd24+IHtcclxuICAgIGxldCB0ZXh0ID0gJydcclxuICAgIHRyeSB7XHJcbiAgICAgIGZvciBhd2FpdCAoY29uc3QgY2h1bmsgb2YgcmVxKSB0ZXh0ICs9IHR5cGVvZiBjaHVuayA9PT0gJ3N0cmluZycgPyBjaHVuayA6IEJ1ZmZlci5mcm9tKGNodW5rKS50b1N0cmluZygndXRmOCcpXHJcbiAgICB9IGNhdGNoIHtcclxuICAgICAgcmV0dXJuIHt9XHJcbiAgICB9XHJcbiAgICB0cnkge1xyXG4gICAgICByZXR1cm4gSlNPTi5wYXJzZSh0ZXh0IHx8ICd7fScpIGFzIHVua25vd25cclxuICAgIH0gY2F0Y2gge1xyXG4gICAgICByZXR1cm4ge31cclxuICAgIH1cclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NEVDRVx1OEJGN1x1NkM0Mlx1NEY1M1x1OTFDQ1x1NTNENlx1OEZEQlx1N0EwQlx1NTNGN1x1RkYxQlx1NkNBMVx1N0VEOVx1NjIxNlx1NEUwRFx1NjYyRlx1NkI2M1x1NjU3NFx1NjU3MFx1NUMzMVx1OEZENFx1NTZERSB1bmRlZmluZWRcdTMwMDJcclxuICAgKiBAcGFyYW0gYm9keSBcdTg5RTNcdTY3OTBcdTU0MEVcdTc2ODRcdThCRjdcdTZDNDJcdTRGNTNcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTU0MDhcdTZDRDVcdTc2ODQgcGlkIFx1NjIxNiB1bmRlZmluZWRcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBwaWRPZihib2R5OiB1bmtub3duKTogbnVtYmVyIHwgdW5kZWZpbmVkIHtcclxuICAgIGNvbnN0IHNyYyA9IGJvZHkgJiYgdHlwZW9mIGJvZHkgPT09ICdvYmplY3QnID8gKGJvZHkgYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj4pIDoge31cclxuICAgIGNvbnN0IHZhbHVlID0gdHlwZW9mIHNyYy5waWQgPT09ICdudW1iZXInID8gc3JjLnBpZCA6IE51bWJlcihzcmMucGlkKVxyXG4gICAgcmV0dXJuIE51bWJlci5pc0ludGVnZXIodmFsdWUpICYmIHZhbHVlID4gMCA/IHZhbHVlIDogdW5kZWZpbmVkXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTYyNjdcdTg4NENcdTU5MDRcdTc0MDZcdTUxRkRcdTY1NzBcdTVFNzZcdTYyOEFcdTdFRDNcdTY3OUNcdTUxOTlcdTYyMTAgSlNPTlx1RkYxQlx1NUYwMlx1NUUzOFx1NEU1Rlx1NTMwNVx1NjIxMCAyMDAgKyBvazpmYWxzZVx1RkYwOFx1OTc2Mlx1Njc3Rlx1N0VERlx1NEUwMFx1NTkwNFx1NzQwNlx1RkYwOVx1MzAwMlxyXG4gICAqIEBwYXJhbSByZXMgXHU1NENEXHU1RTk0XHU1QkY5XHU4QzYxXHUzMDAyXHJcbiAgICogQHBhcmFtIGhhbmRsZXIgXHU1OTA0XHU3NDA2XHU1MUZEXHU2NTcwXHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICovXHJcbiAgYXN5bmMgZnVuY3Rpb24gYW5zd2VyKHJlczogSHR0cFJlc3BvbnNlLCBoYW5kbGVyOiAoKSA9PiB1bmtub3duIHwgUHJvbWlzZTx1bmtub3duPik6IFByb21pc2U8dm9pZD4ge1xyXG4gICAgdHJ5IHtcclxuICAgICAgY29uc3QgcmVzdWx0ID0gYXdhaXQgaGFuZGxlcigpXHJcbiAgICAgIGlmIChyZXN1bHQgIT09IHVuZGVmaW5lZCkgc2VuZChyZXMsIDIwMCwgcmVzdWx0KVxyXG4gICAgfSBjYXRjaCAoZXJyb3IpIHtcclxuICAgICAgc2VuZChyZXMsIDIwMCwgeyBvazogZmFsc2UsIG1lc3NhZ2U6IHJlZGFjdCgoZXJyb3IgYXMgRXJyb3IpPy5tZXNzYWdlID8/IFN0cmluZyhlcnJvcikpIH0pXHJcbiAgICB9XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTZDRThcdTUxOENcdTRFMDBcdTY3NjFcdTdDQkVcdTc4NkVcdThERUZcdTVGODRcdTc2ODRcdTk3NjJcdTY3N0ZcdTYzQTVcdTUzRTNcdUZGMENcdTYzRDJcdTRFRjZcdTUzNzhcdThGN0RcdTY1RjZcdTgxRUFcdTUyQThcdTY0NThcdTYzODlcdTMwMDJcclxuICAgKiBAcGFyYW0gcGF0aCBcdTc2RjhcdTVCRjkgcHJlZml4IFx1NzY4NFx1OERFRlx1NUY4NFx1MzAwMlxyXG4gICAqIEBwYXJhbSBoYW5kbGVyIFx1NTkwNFx1NzQwNlx1NTFGRFx1NjU3MFx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIHJvdXRlKHBhdGg6IHN0cmluZywgaGFuZGxlcjogSGFuZGxlcik6IHZvaWQge1xyXG4gICAgZWZmZWN0KFxyXG4gICAgICAoKSA9PlxyXG4gICAgICAgIHdlYlNlcnZlci5yZWdpc3Rlcih7XHJcbiAgICAgICAgICBraW5kOiAnZXhhY3QnLFxyXG4gICAgICAgICAgcGF0aDogcHJlZml4ICsgcGF0aCxcclxuICAgICAgICAgIGhhbmRsZXI6IChyZXEsIHJlcykgPT4ge1xyXG4gICAgICAgICAgICB2b2lkIGFuc3dlcihyZXMsICgpID0+IGhhbmRsZXIocmVxLCByZXMpKVxyXG4gICAgICAgICAgfSxcclxuICAgICAgICB9KSxcclxuICAgICAgYGx1bWE6IFx1OERFRlx1NzUzMSAke3BhdGh9YCxcclxuICAgIClcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NEVDRVx1NjdFNVx1OEJFMlx1NEUzMlx1OTFDQ1x1NTNENlx1NjVFNVx1NUZEN1x1Njc2MVx1NjU3MFx1RkYwODFcdTIwMTM1MDBcdUZGMENcdTlFRDhcdThCQTQgMjAwXHVGRjA5XHUzMDAyXHJcbiAgICogQHBhcmFtIHJlcSBcdThCRjdcdTZDNDJcdTVCRjlcdThDNjFcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTU0MDhcdTZDRDVcdTY3NjFcdTY1NzBcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBsb2dMaW1pdChyZXE6IEh0dHBSZXF1ZXN0KTogbnVtYmVyIHtcclxuICAgIHRyeSB7XHJcbiAgICAgIGNvbnN0IHF1ZXJ5ID0gbmV3IFVSTChyZXEudXJsID8/ICcvJywgJ2h0dHA6Ly94Jykuc2VhcmNoUGFyYW1zLmdldCgnbGltaXQnKVxyXG4gICAgICBpZiAocXVlcnkpIHJldHVybiBNYXRoLm1heCgxLCBNYXRoLm1pbig1MDAsIE51bWJlcihxdWVyeSkgfHwgMjAwKSlcclxuICAgIH0gY2F0Y2gge1xyXG4gICAgICAvLyBVUkwgXHU0RTBEXHU1NDA4XHU2Q0Q1XHU1QzMxXHU3NTI4XHU5RUQ4XHU4QkE0XHU2NzYxXHU2NTcwXHJcbiAgICB9XHJcbiAgICByZXR1cm4gMjAwXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTZDRThcdTUxOENcdTRFMDBcdTY3NjFcdTVFMjZcdTRGMUFcdThCREQgaWQgXHU3Njg0XHU5NzYyXHU2NzdGXHU2M0E1XHU1M0UzXHVGRjA4XHU4REVGXHU1Rjg0XHU1RjYyXHU1OTgyIC9hY2Nlc3MvOmNoYXRJZFx1RkYwOVx1RkYwQ1x1NjNEMlx1NEVGNlx1NTM3OFx1OEY3RFx1NjVGNlx1ODFFQVx1NTJBOFx1NjQ1OFx1NjM4OVx1MzAwMlxyXG4gICAqIHdlYlNlcnZlciBcdTUzRUFcdThCQTQgZXhhY3QgLyBwcmVmaXggXHU0RTI0XHU3OUNEXHU1MzM5XHU5MTREXHVGRjBDXHU0RTE0XHU1MjREXHU3RjAwXHU4REVGXHU1Rjg0XHU0RTBEXHU4MEZEXHU1RTI2XHU3RUQzXHU1QzNFXHU2NTlDXHU2NzYwXHVGRjBDXHJcbiAgICogXHU2MjQwXHU0RUU1XHU4RkQ5XHU5MUNDXHU2MzA5XHU2NUUwXHU2NTlDXHU2NzYwXHU1MjREXHU3RjAwXHU2Q0U4XHU1MThDXHVGRjBDXHU1MThEXHU4MUVBXHU1REYxXHU0RUNFIFVSTCBcdTVDM0VcdTZCQjVcdTUzRDZcdTRGMUFcdThCREQgaWRcdTMwMDJcclxuICAgKiBAcGFyYW0gYmFzZSBcdTc2RjhcdTVCRjkgcHJlZml4IFx1NzY4NFx1NTI0RFx1N0YwMFx1RkYwOFx1NEUwRFx1NUUyNlx1N0VEM1x1NUMzRVx1NjU5Q1x1Njc2MFx1RkYwOVx1RkYwQ1x1NEY4Qlx1NTk4MiAvYWNjZXNzXHUzMDAyXHJcbiAgICogQHBhcmFtIGhhbmRsZXIgXHU1OTA0XHU3NDA2XHU1MUZEXHU2NTcwXHVGRjBDXHU3QjJDXHU0RTAwXHU0RTJBXHU1M0MyXHU2NTcwXHU2NjJGXHU4OUUzXHU3ODAxXHU1NDBFXHU3Njg0XHU0RjFBXHU4QkREIGlkXHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gcm91dGVQcmVmaXgoYmFzZTogc3RyaW5nLCBoYW5kbGVyOiAoY2hhdElkOiBzdHJpbmcsIHJlcTogSHR0cFJlcXVlc3QpID0+IHVua25vd24gfCBQcm9taXNlPHVua25vd24+KTogdm9pZCB7XHJcbiAgICBjb25zdCBmdWxsID0gcHJlZml4ICsgYmFzZVxyXG4gICAgZWZmZWN0KFxyXG4gICAgICAoKSA9PlxyXG4gICAgICAgIHdlYlNlcnZlci5yZWdpc3Rlcih7XHJcbiAgICAgICAgICBraW5kOiAncHJlZml4JyxcclxuICAgICAgICAgIHBhdGg6IGZ1bGwsXHJcbiAgICAgICAgICBoYW5kbGVyOiAocmVxLCByZXMpID0+IHtcclxuICAgICAgICAgICAgdm9pZCBhbnN3ZXIocmVzLCAoKSA9PiB7XHJcbiAgICAgICAgICAgICAgY29uc3QgY2hhdElkID0gY2hhdElkRnJvbShyZXEsIGAke2Z1bGx9L2ApXHJcbiAgICAgICAgICAgICAgaWYgKGNoYXRJZCA9PT0gbnVsbCkgcmV0dXJuIHsgb2s6IGZhbHNlLCBtZXNzYWdlOiAnXHU3RjNBXHU1QzExXHU0RjFBXHU4QkREIGlkJyB9XHJcbiAgICAgICAgICAgICAgcmV0dXJuIGhhbmRsZXIoY2hhdElkLCByZXEpXHJcbiAgICAgICAgICAgIH0pXHJcbiAgICAgICAgICB9LFxyXG4gICAgICAgIH0pLFxyXG4gICAgICBgbHVtYTogXHU4REVGXHU3NTMxICR7YmFzZX0vOmNoYXRJZGAsXHJcbiAgICApXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTRFQ0UgVVJMIFx1OTFDQ1x1NTNENlx1NTFGQVx1NTI0RFx1N0YwMFx1NTQwRVx1OTc2Mlx1NzY4NFx1NEYxQVx1OEJERCBpZCBcdTVFNzZcdTg5RTNcdTc4MDFcdTMwMDJcclxuICAgKiBAcGFyYW0gcmVxIFx1OEJGN1x1NkM0Mlx1NUJGOVx1OEM2MVx1MzAwMlxyXG4gICAqIEBwYXJhbSBiYXNlIFx1NUI4Q1x1NjU3NFx1NTI0RFx1N0YwMFx1RkYwOFx1NTQyQlx1N0VEM1x1NUMzRVx1NjU5Q1x1Njc2MFx1RkYwOVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NEYxQVx1OEJERCBpZFx1RkYxQlx1OERFRlx1NUY4NFx1NEUwRFx1NTMzOVx1OTE0RFx1NjIxNlx1NUMzRVx1NkJCNVx1NEUzQVx1N0E3QVx1NjVGNlx1OEZENFx1NTZERSBudWxsXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gY2hhdElkRnJvbShyZXE6IEh0dHBSZXF1ZXN0LCBiYXNlOiBzdHJpbmcpOiBzdHJpbmcgfCBudWxsIHtcclxuICAgIGNvbnN0IHBhdGggPSAocmVxLnVybCA/PyAnLycpLnNwbGl0KCc/JylbMF0gPz8gJydcclxuICAgIGlmICghcGF0aC5zdGFydHNXaXRoKGJhc2UpKSByZXR1cm4gbnVsbFxyXG4gICAgY29uc3QgcmVzdCA9IHBhdGguc2xpY2UoYmFzZS5sZW5ndGgpXHJcbiAgICBpZiAocmVzdCA9PT0gJycpIHJldHVybiBudWxsXHJcbiAgICB0cnkge1xyXG4gICAgICByZXR1cm4gZGVjb2RlVVJJQ29tcG9uZW50KHJlc3QpXHJcbiAgICB9IGNhdGNoIHtcclxuICAgICAgcmV0dXJuIHJlc3RcclxuICAgIH1cclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NEVDRVx1OEJGN1x1NkM0Mlx1NEY1M1x1OTFDQ1x1NTNENlx1OEJGQlx1NTE5OVx1NUYwMFx1NTE3M1x1RkYxQlx1OTc1RVx1NUUwM1x1NUMxNFx1NTAzQ1x1NEUwMFx1NUY4Qlx1NUZGRFx1NzU2NVx1MzAwMlxyXG4gICAqIEBwYXJhbSBib2R5IFx1ODlFM1x1Njc5MFx1NTQwRVx1NzY4NFx1OEJGN1x1NkM0Mlx1NEY1M1x1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NTNFQVx1NTQyQlx1NTQwOFx1NkNENVx1NUI1N1x1NkJCNVx1NzY4NFx1ODg2NVx1NEUwMVx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIGFjY2Vzc1BhdGNoKGJvZHk6IHVua25vd24pOiB7IHJlYWQ/OiBib29sZWFuOyB3cml0ZT86IGJvb2xlYW4gfSB7XHJcbiAgICBjb25zdCBzcmMgPSBib2R5ICYmIHR5cGVvZiBib2R5ID09PSAnb2JqZWN0JyA/IChib2R5IGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+KSA6IHt9XHJcbiAgICBjb25zdCBwYXRjaDogeyByZWFkPzogYm9vbGVhbjsgd3JpdGU/OiBib29sZWFuIH0gPSB7fVxyXG4gICAgaWYgKHR5cGVvZiBzcmMucmVhZCA9PT0gJ2Jvb2xlYW4nKSBwYXRjaC5yZWFkID0gc3JjLnJlYWRcclxuICAgIGlmICh0eXBlb2Ygc3JjLndyaXRlID09PSAnYm9vbGVhbicpIHBhdGNoLndyaXRlID0gc3JjLndyaXRlXHJcbiAgICByZXR1cm4gcGF0Y2hcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NEVDRVx1NjdFNVx1OEJFMlx1NEUzMlx1OTFDQ1x1NTNENlx1NEUwMFx1NEUyQVx1NTNDMlx1NjU3MFx1RkYwOFx1NTNENlx1NEUwRFx1NTIzMFx1OEZENFx1NTZERVx1N0E3QVx1NEUzMlx1RkYwOVx1MzAwMlxyXG4gICAqIEBwYXJhbSByZXEgXHU4QkY3XHU2QzQyXHU1QkY5XHU4QzYxXHUzMDAyXHJcbiAgICogQHBhcmFtIG5hbWUgXHU1M0MyXHU2NTcwXHU1NDBEXHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU1M0MyXHU2NTcwXHU1MDNDXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gcXVlcnlWYWx1ZShyZXE6IEh0dHBSZXF1ZXN0LCBuYW1lOiBzdHJpbmcpOiBzdHJpbmcge1xyXG4gICAgdHJ5IHtcclxuICAgICAgcmV0dXJuIG5ldyBVUkwocmVxLnVybCA/PyAnLycsICdodHRwOi8veCcpLnNlYXJjaFBhcmFtcy5nZXQobmFtZSkgPz8gJydcclxuICAgIH0gY2F0Y2gge1xyXG4gICAgICByZXR1cm4gJydcclxuICAgIH1cclxuICB9XHJcblxyXG4gIHJvdXRlKCcvc3RhdHVzJywgKCkgPT4gY29udHJvbC5zdGF0dXMoKSlcclxuXHJcbiAgcm91dGUoJy9jb25maWcnLCBhc3luYyAocmVxKSA9PiB7XHJcbiAgICAvLyBHRVQgXHU4QkZCXHU5MTREXHU3RjZFXHVGRjBDUE9TVCBcdTVCNThcdTkxNERcdTdGNkVcdUZGMDhcdTU0MkIgdG9rZW5cdUZGMENcdTY3MkNcdTY3M0FcdTk3NjJcdTY3N0ZcdTgxRUFcdTVERjFcdTc1MjhcdUZGMDlcclxuICAgIGlmIChyZXEubWV0aG9kICE9PSAnUE9TVCcpIHJldHVybiBjb250cm9sLmNvbmZpZygpXHJcbiAgICByZXR1cm4gY29udHJvbC5zYXZlKGF3YWl0IHJlYWRCb2R5KHJlcSkpXHJcbiAgfSlcclxuXHJcbiAgcm91dGUoJy9sb2dzJywgKHJlcSkgPT4gY29udHJvbC5sb2dzKGxvZ0xpbWl0KHJlcSkpKVxyXG5cclxuICAvLyBcdThDMDNcdThCRDVcdTc1MjhcdUZGMUFcdTZFMDVcdTdBN0FcdTkxNERcdTdGNkVcdTMwMDFcdTY1RTVcdTVGRDdcdTU0OENcdTRGMUFcdThCRERcdTdGMTNcdTVCNThcdTMwMDJcdTUzRUFcdTYzQTVcdTUzRDcgUE9TVFx1RkYwQ1x1OTA3Rlx1NTE0RFx1OEJFRlx1ODlFNlxyXG4gIHJvdXRlKCcvcmVzZXQnLCAocmVxKSA9PiAocmVxLm1ldGhvZCA9PT0gJ1BPU1QnID8gY29udHJvbC5yZXNldCgpIDogeyBvazogZmFsc2UsIG1lc3NhZ2U6ICdcdThCRjdcdTc1MjggUE9TVCBcdTZFMDVcdTdBN0FcdTYzRDJcdTRFRjZcdTY1NzBcdTYzNkUnIH0pKVxyXG5cclxuICAvLyBcdTUzRUFcdTYzQTVcdTUzRDcgUE9TVFx1RkYxQVx1OTA3Rlx1NTE0RCBHRVQgXHU5ODg0XHU1M0Q2IC8gXHU2NjZFXHU5MDFBXHU5NEZFXHU2M0E1XHU4QkVGXHU4OUU2XHVGRjBDXHU5ODdBXHU2MjRCXHU2NTM2XHU3QTg0XHU4REU4XHU3QUQ5XHU4OUU2XHU1M0QxXHU5NzYyXHJcbiAgcm91dGUoJy9sb2dzL29wZW4nLCAocmVxKSA9PlxyXG4gICAgcmVxLm1ldGhvZCA9PT0gJ1BPU1QnID8gY29udHJvbC5vcGVuTG9nc0RpcigpIDogeyBvazogZmFsc2UsIG1lc3NhZ2U6ICdcdThCRjdcdTc1MjggUE9TVCBcdTYyNTNcdTVGMDBcdTY1RTVcdTVGRDdcdTY1ODdcdTRFRjZcdTU5MzknIH0sXHJcbiAgKVxyXG5cclxuICByb3V0ZSgnL3Nub3dsdW1hL2NoZWNrJywgKHJlcSkgPT4ge1xyXG4gICAgbGV0IGRpciA9ICcnXHJcbiAgICB0cnkge1xyXG4gICAgICBkaXIgPSBuZXcgVVJMKHJlcS51cmwgPz8gJy8nLCAnaHR0cDovL3gnKS5zZWFyY2hQYXJhbXMuZ2V0KCdkaXInKSA/PyAnJ1xyXG4gICAgfSBjYXRjaCB7XHJcbiAgICAgIC8vIFVSTCBcdTRFMERcdTU0MDhcdTZDRDVcdTVDMzFcdTYzMDlcdTdBN0FcdTc2RUVcdTVGNTVcdTY4QzBcdTY3RTVcdUZGMDhcdThGRDRcdTU2REVcdTMwMENcdThGRDhcdTZDQTFcdTU4NkJcdTMwMERcdUZGMDlcclxuICAgIH1cclxuICAgIHJldHVybiBjb250cm9sLmNoZWNrRGlyKGRpcilcclxuICB9KVxyXG5cclxuICByb3V0ZSgnL3Nub3dsdW1hL3N0YXJ0JywgYXN5bmMgKCkgPT4ge1xyXG4gICAgY29uc3QgcmVzdWx0ID0gYXdhaXQgY29udHJvbC5zbm93bHVtYVN0YXJ0KClcclxuICAgIC8vIFx1N0Y1MVx1NTE3M1x1NTIxQVx1OEQ3N1x1Njc2NVx1RkYxQVx1NjI4QSBEU0ggXHU1MTczXHU5NUVEXHU2NzFGXHU5NUY0XHU3Njg0XHU2RDg4XHU2MDZGXHU4ODY1XHU0RTAwXHU2QjIxXHVGRjA4XHU1OTMxXHU4RDI1XHU0RTBEXHU4OTgxXHU3RDI3XHVGRjBDXHU0RTBCXHU2QjIxXHU1NDJGXHU1MkE4IC8gXHU5MUNEXHU4RkRFXHU0RjFBXHU1MThEXHU4QkQ1XHVGRjA5XHJcbiAgICBpZiAocmVzdWx0Lm9rKSBydW50aW1lLnN0YXJ0KClcclxuICAgIHJldHVybiByZXN1bHRcclxuICB9KVxyXG5cclxuICByb3V0ZSgnL3Nub3dsdW1hL2F0dGFjaCcsIGFzeW5jIChyZXEpID0+IGNvbnRyb2wuc25vd2x1bWFBdHRhY2gocGlkT2YoYXdhaXQgcmVhZEJvZHkocmVxKSkpKVxyXG4gIHJvdXRlKCcvc25vd2x1bWEvdW5sb2FkJywgYXN5bmMgKHJlcSkgPT4gY29udHJvbC5zbm93bHVtYVVubG9hZChwaWRPZihhd2FpdCByZWFkQm9keShyZXEpKSkpXHJcblxyXG4gIHJvdXRlKCcvc25vd2x1bWEvcHJvY2Vzc2VzJywgKCkgPT4gY29udHJvbC5zbm93bHVtYVByb2Nlc3NlcygpKVxyXG5cclxuICByb3V0ZSgnL3Nub3dsdW1hL3Rlc3Qtc2VuZCcsICgpID0+IGNvbnRyb2wuc25vd2x1bWFUZXN0U2VuZCgpKVxyXG5cclxuICByb3V0ZSgnL3Nub3dsdW1hL3Jlc2V0LXBhc3N3b3JkJywgKCkgPT4gY29udHJvbC5zbm93bHVtYVJlc2V0UGFzc3dvcmQoKSlcclxuXHJcbiAgcm91dGUoJy9zbm93bHVtYS9wYXNzd29yZCcsICgpID0+IGNvbnRyb2wuc25vd2x1bWFQYXNzd29yZCgpKVxyXG5cclxuICAvLyAtLS0tLS0tLS0tIFx1NjExRlx1NzdFNVx1NUM0Mlx1RkYxQVx1NEYxQVx1OEJERFx1Njc0M1x1OTY1MCAvIFx1NTZERVx1ODg2NVx1OEZEQlx1NUVBNiAvIFx1N0YzQVx1NTNFMyAvIFx1NjMwOVx1NEYxQVx1OEJERFx1NkUwNVx1OTY2NCAtLS0tLS0tLS0tXHJcblxyXG4gIHJvdXRlKCcvYWNjZXNzJywgKCkgPT4gKHsgb2s6IHRydWUsIG93bmVyOiBydW50aW1lLmFjY2Vzcy5vd25lckNoYXRJZCgpLCBjaGF0czogcnVudGltZS5hY2Nlc3MubGlzdCgpIH0pKVxyXG5cclxuICByb3V0ZSgnL2JhY2tmaWxsJywgKCkgPT4gKHsgb2s6IHRydWUsIC4uLnJ1bnRpbWUuYmFja2ZpbGxTdGF0ZSgpIH0pKVxyXG5cclxuICByb3V0ZSgnL2dhcHMnLCAocmVxKSA9PiB7XHJcbiAgICBjb25zdCBjaGF0SWQgPSBxdWVyeVZhbHVlKHJlcSwgJ2NoYXRJZCcpXHJcbiAgICByZXR1cm4geyBvazogdHJ1ZSwgZ2FwczogcnVudGltZS5nYXBzLmxpc3QoY2hhdElkID09PSAnJyA/IHVuZGVmaW5lZCA6IGNoYXRJZCkgfVxyXG4gIH0pXHJcblxyXG4gIHJvdXRlUHJlZml4KCcvYWNjZXNzJywgYXN5bmMgKGNoYXRJZCwgcmVxKSA9PiB7XHJcbiAgICBpZiAoKHJlcS5tZXRob2QgPz8gJ0dFVCcpLnRvVXBwZXJDYXNlKCkgIT09ICdQVVQnKSByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6ICdcdThCRjdcdTc1MjggUFVUIFx1NEZFRVx1NjUzOVx1NEYxQVx1OEJERFx1Njc0M1x1OTY1MCcgfVxyXG4gICAgcmV0dXJuIHsgb2s6IHRydWUsIC4uLnJ1bnRpbWUuc2V0QWNjZXNzKGNoYXRJZCwgYWNjZXNzUGF0Y2goYXdhaXQgcmVhZEJvZHkocmVxKSkpIH1cclxuICB9KVxyXG5cclxuICAvLyBcdTUyNERcdTdBRUZcdTRGMUFcdTUxNDhcdTUwNUFcdTRFOENcdTZCMjFcdTc4NkVcdThCQTRcdUZGMENcdTRGNDZcdTU0MEVcdTdBRUZcdTRFMERcdTRGOURcdThENTZcdTVCODNcdUZGMUFcdTc2RjRcdTYzQTVcdThDMDNcdTRFNUZcdTYyNjdcdTg4NENcdUZGMENhdWRpdCBcdTkxQ0NcdTcxNjdcdTY4MzdcdTc1NTlcdTc1RDVcclxuICByb3V0ZVByZWZpeCgnL2ZlZWQnLCBhc3luYyAoY2hhdElkLCByZXEpID0+IHtcclxuICAgIGlmICgocmVxLm1ldGhvZCA/PyAnR0VUJykudG9VcHBlckNhc2UoKSAhPT0gJ0RFTEVURScpIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogJ1x1OEJGN1x1NzUyOCBERUxFVEUgXHU2RTA1XHU5NjY0XHU0RjFBXHU4QkREXHU2NTcwXHU2MzZFJyB9XHJcbiAgICByZXR1cm4geyBvazogdHJ1ZSwgLi4uKGF3YWl0IHJ1bnRpbWUucmVtb3ZlQ2hhdChjaGF0SWQsICdhcGknKSkgfVxyXG4gIH0pXHJcbn1cclxuIiwgIi8vIEx1bWEgXHUwMEI3IE9uZUJvdCBcdTRFOEJcdTRFRjZcdTYzQTVcdTUxNjVcdUZGMDhcdTUyMDZcdTZCNjVcdTVCOUVcdTczQjBcdTY1QjlcdTY4NDhcdTdCMkMgMCBcdTZCNjVcdUZGMDlcdUZGMUFcdThGREUgU25vd0x1bWEgXHU3Njg0XHU2QjYzXHU1NDExIFdTXHVGRjBDXHU2NTM2XHU1MTY4XHU5MUNGXHU0RThCXHU0RUY2XHUzMDAyXHJcbi8vXHJcbi8vIFx1ODA0Q1x1OEQyM1x1NTIzQlx1NjEwRlx1NjUzNlx1N0E4NFx1RkYxQVxyXG4vLyAgIC0gXHU1M0VBXHU4RDFGXHU4RDIzXHUzMDBDXHU4RkRFXHU2M0E1IFx1MjE5MiBcdTY1MzZcdTRFOEJcdTRFRjYgXHUyMTkyIFx1NTZERVx1OEMwMyBvbkV2ZW50XHUzMDBEXHVGRjBDXHU0RTBEXHU4OUUzXHU2NzkwXHUzMDAxXHU0RTBEXHU4RkM3XHU2RUU0XHUzMDAxXHU0RTBEXHU4NDNEXHU3NkQ4XHVGRjA4XHU5MEEzXHU2NjJGIHN0b3JlL2luZ3Jlc3MudHMgXHU3Njg0XHU0RThCXHVGRjA5XHVGRjFCXHJcbi8vICAgLSBcdTY1QURcdTdFQkZcdTgxRUFcdTUyQThcdTkxQ0RcdThGREVcdUZGMUFcdTYzMDdcdTY1NzBcdTkwMDBcdTkwN0ZcdUZGMDhcdTlFRDhcdThCQTQgNXMgXHU4RDc3XHU2QjY1XHUzMDAxNjBzIFx1NUMwMVx1OTg3Nlx1RkYwOVx1RkYwQ1x1NkJDRlx1NkIyMVx1NUMxRFx1OEJENVx1OTBGRFx1NzNCMFx1OEJGQiBlbmRwb2ludFx1RkYwQ1xyXG4vLyAgICAgXHU5NzYyXHU2NzdGXHU5MUNDXHU2NTM5XHU0RTg2IFNub3dMdW1hIFx1NzZFRVx1NUY1NSAvIFx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1RkYwQ1x1NEUwQlx1NEUwMFx1OEY2RVx1ODFFQVx1NTJBOFx1NzUxRlx1NjU0OFx1RkYxQlxyXG4vLyAgIC0gXHUzMDBDXHU2NkZFXHU3RUNGXHU4RkRFXHU0RTBBXHU4RkM3IFx1MjE5MiBcdTYzODlcdTdFQkYgXHUyMTkyIFx1NTE4RFx1OEZERVx1NEUwQVx1MzAwRFx1ODlDNlx1NEUzQVx1NjVBRFx1N0VCRlx1N0E5N1x1NTNFM1x1RkYwQ1x1NTZERVx1OEMwMyBvblJlY29ubmVjdCh7IGZyb20sIHRvIH0pXHVGRjBDXHJcbi8vICAgICBcdTc1MzFcdTg4QzVcdTkxNERcdTVDNDJcdThCQjBcdTdGM0FcdTUzRTNcdTVFNzZcdTYzOTIgcmVjb25uZWN0IFx1NTZERVx1ODg2NVx1RkYwOFx1OEZERVx1NjNBNVx1NUM0Mlx1ODFFQVx1NURGMVx1NEUwRFx1NzdFNVx1OTA1MyBmZWVkIFx1NEUwRVx1NTZERVx1ODg2NVx1RkYwOVx1RkYxQlxyXG4vLyAgIC0gXHU3NjdCXHU1RjU1XHU1M0Y3XHU2ODM4XHU1QkY5XHVGRjFBXHU0RThCXHU0RUY2IHNlbGZfaWQgXHU0RTBFXHU2NzFGXHU2NzFCXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU0RTBEXHU3QjI2XHU2NUY2XHU0RTIyXHU1RjAzXHU4QkU1XHU0RThCXHU0RUY2XHU1RTc2XHU2NUFEXHU1RjAwXHVGRjBDXHJcbi8vICAgICBcdTYzMDlcdTY3MDBcdTk1N0ZcdTkwMDBcdTkwN0ZcdTkxQ0RcdThCRDVcdTIwMTRcdTIwMTRcdTRFM0JcdTRFQkFcdTYzNjJcdTU2REVcdTZCNjNcdTc4NkVcdTc2ODRcdTc2N0JcdTVGNTVcdTUzRjdcdTU0MEVcdTgwRkRcdTgxRUFcdTYxMDhcdUZGMUJcclxuLy8gICAtIHRva2VuIFx1OEQ3MCBVUkwgXHU2N0U1XHU4QkUyXHU1M0MyXHU2NTcwIGFjY2Vzc190b2tlblx1RkYxQU5vZGUgXHU4MUVBXHU1RTI2XHU3Njg0IFdlYlNvY2tldCBcdTRFMERcdTY1MkZcdTYzMDFcdTgxRUFcdTVCOUFcdTRFNDlcdThCRjdcdTZDNDJcdTU5MzRcdUZGMENcclxuLy8gICAgIE9uZUJvdCB2MTEgXHU1MTQxXHU4QkI4XHU2N0U1XHU4QkUyXHU1M0MyXHU2NTcwXHU5Mjc0XHU2NzQzXHUzMDAyXHJcbi8vXHJcbi8vIFx1NkNBMVx1OTE0RCBXUyBcdTU3MzBcdTU3NDBcdTY1RjZcdTRFMERcdTY2MkZcdTk1MTlcdThCRUZcdUZGMUFcdThCQjBcdTRFMDBcdTY3NjFcdTU0NEFcdThCNjZcdTU0MEVcdTVCOUFcdTY3MUZcdTkxQ0RcdTYzQTJcdUZGMDhcdTc1MjhcdTYyMzdcdTY1MzlcdTU5N0QgU25vd0x1bWEgXHU5MTREXHU3RjZFXHU1MzczXHU4MUVBXHU1MkE4XHU2M0E1XHU0RTBBXHVGRjA5XHUzMDAyXHJcblxyXG5pbXBvcnQgdHlwZSB7IExvZ1NpbmsgfSBmcm9tICcuLi9jb3JlL2xvZ2dlci5qcydcclxuaW1wb3J0IHR5cGUgeyBPbmVib3RFdmVudCB9IGZyb20gJy4vdHlwZXMuanMnXHJcblxyXG4vKiogXHU2RDRGXHU4OUM4XHU1NjY4XHU1RjBGIFdlYlNvY2tldCBcdTc2ODRcdTY3MDBcdTVDMEZcdTVGNjJcdTYwMDFcdUZGMDhOb2RlIFx1MjI2NSAyMiBcdTgxRUFcdTVFMjZcdUZGMENcdThGRDlcdTkxQ0NcdTUzRUFcdTc1MjhcdTUyMzBcdThGRDlcdTUxRTBcdTRFMkFcdTYyMTBcdTU0NThcdUZGMDlcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBSYXdTb2NrZXQge1xyXG4gIGNsb3NlKGNvZGU/OiBudW1iZXIsIHJlYXNvbj86IHN0cmluZyk6IHZvaWRcclxuICBhZGRFdmVudExpc3RlbmVyKHR5cGU6IHN0cmluZywgbGlzdGVuZXI6IChldmVudDogeyBkYXRhPzogdW5rbm93biB9KSA9PiB2b2lkKTogdm9pZFxyXG59XHJcblxyXG4vKiogXHU5MDIwXHU0RTAwXHU2NzYxXHU4RkRFXHU2M0E1XHU3Njg0XHU1REU1XHU1MzgyXHVGRjFCXHU5RUQ4XHU4QkE0XHU3NTI4XHU1MTY4XHU1QzQwIFdlYlNvY2tldFx1RkYwQ1x1NkQ0Qlx1OEJENVx1NkNFOFx1NTE2NVx1NTA0N1x1NEVGNlx1MzAwMiAqL1xyXG5leHBvcnQgdHlwZSBTb2NrZXRGYWN0b3J5ID0gKHVybDogc3RyaW5nKSA9PiBSYXdTb2NrZXRcclxuXHJcbi8qKiBcdThGREVcdTYzQTVcdTc2RUVcdTY4MDdcdUZGMUFcdTRFQ0UgU25vd0x1bWEgXHU5MTREXHU3RjZFXHU4QkZCXHU1MUZBXHU2NzY1XHU3Njg0IFdTIFx1NTczMFx1NTc0MFx1NEUwRSB0b2tlblx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIEdhdGV3YXlUYXJnZXQge1xyXG4gIHdzVXJsOiBzdHJpbmdcclxuICB3c1Rva2VuOiBzdHJpbmdcclxufVxyXG5cclxuLyoqIFx1NjVBRFx1N0VCRlx1N0E5N1x1NTNFM1x1RkYxQVx1NEVDRVx1NjhDMFx1NkQ0Qlx1NTIzMFx1NjM4OVx1N0VCRlx1NTIzMFx1OTFDRFx1NjVCMFx1OEZERVx1NEUwQVx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIFJlY29ubmVjdEluZm8ge1xyXG4gIC8qKiBcdTY4QzBcdTZENEJcdTUyMzBcdTYzODlcdTdFQkZcdTc2ODRcdTY1RjZcdTUyM0JcdUZGMDhtc1x1RkYwOVx1MzAwMiAqL1xyXG4gIGZyb206IG51bWJlclxyXG4gIC8qKiBcdTkxQ0RcdTY1QjBcdThGREVcdTRFMEFcdTc2ODRcdTY1RjZcdTUyM0JcdUZGMDhtc1x1RkYwOVx1MzAwMiAqL1xyXG4gIHRvOiBudW1iZXJcclxufVxyXG5cclxuLyoqIFx1NTIxQlx1NUVGQVx1NEU4Qlx1NEVGNlx1NUJBMlx1NjIzN1x1N0FFRlx1OTcwMFx1ODk4MVx1NzY4NFx1NEY5RFx1OEQ1Nlx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIEV2ZW50Q2xpZW50T3B0aW9ucyB7XHJcbiAgLyoqIFx1NkJDRlx1NkIyMVx1NUMxRFx1OEJENVx1OTBGRFx1NzNCMFx1OEJGQlx1RkYwOFx1OTE0RFx1N0Y2RVx1NjUzOVx1NEU4Nlx1NEUwQlx1NEUwMFx1OEY2RVx1NzUxRlx1NjU0OFx1RkYwOVx1MzAwMiAqL1xyXG4gIGVuZHBvaW50OiAoKSA9PiBHYXRld2F5VGFyZ2V0XHJcbiAgLyoqIFx1NjUzNlx1NTIzMFx1NEUwMFx1NEUyQVx1NEU4Qlx1NEVGNlx1NUMzMVx1NTZERVx1OEMwM1x1RkYwOFx1NEUwRFx1ODlFM1x1Njc5MFx1MzAwMVx1NEUwRFx1OEZDN1x1NkVFNFx1MjAxNFx1MjAxNFx1OTBBM1x1NjYyRiBpbmdyZXNzIFx1NzY4NFx1NEU4Qlx1RkYwOVx1MzAwMiAqL1xyXG4gIG9uRXZlbnQ6IChldjogT25lYm90RXZlbnQpID0+IHZvaWRcclxuICAvKiogXHU2NzFGXHU2NzFCXHU3Njg0XHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHVGRjFBXHU0RThCXHU0RUY2IHNlbGZfaWQgXHU0RTBEXHU3QjI2XHU2NUY2XHU0RTIyXHU1RjAzXHU1RTc2XHU2NUFEXHU1RjAwXHVGRjFCXHU3QTdBXHU0RTMyXHU4ODY4XHU3OTNBXHU0RTBEXHU2ODM4XHU1QkY5XHUzMDAyICovXHJcbiAgZXhwZWN0VWluPzogc3RyaW5nXHJcbiAgLyoqIFx1N0IyQ1x1NEUwMFx1NkIyMVx1OEZERVx1NEUwQVx1NjVGNlx1NTZERVx1OEMwM1x1RkYwOFx1ODhDNVx1OTE0RFx1NUM0Mlx1NTcyOFx1OEZEOVx1OTFDQ1x1NjM5MiByZXN0YXJ0IFx1NTZERVx1ODg2NVx1RkYwOVx1MzAwMiAqL1xyXG4gIG9uUmVhZHk/OiAoKSA9PiB2b2lkXHJcbiAgLyoqIFx1NjZGRVx1N0VDRlx1OEZERVx1NEUwQVx1OEZDN1x1MzAwMVx1NjM4OVx1N0VCRlx1NTQwRVx1NTE4RFx1OEZERVx1NEUwQVx1NjVGNlx1NTZERVx1OEMwM1x1RkYwOFx1ODhDNVx1OTE0RFx1NUM0Mlx1OEJCMFx1N0YzQVx1NTNFM1x1MzAwMVx1NjM5MiByZWNvbm5lY3QgXHU1NkRFXHU4ODY1XHVGRjA5XHUzMDAyICovXHJcbiAgb25SZWNvbm5lY3Q/OiAoaW5mbzogUmVjb25uZWN0SW5mbykgPT4gdm9pZFxyXG4gIC8qKiBcdTUzRDZcdTVGNTNcdTUyNERcdTY1RjZcdTUyM0JcdUZGMENcdTlFRDhcdThCQTQgRGF0ZS5ub3dcdUZGMUJcdTZENEJcdThCRDVcdTZDRThcdTUxNjVcdTUwNDdcdTY1RjZcdTk0OUZcdTMwMDIgKi9cclxuICBub3c/OiAoKSA9PiBudW1iZXJcclxuICAvKiogXHU5MDAwXHU5MDdGIC8gXHU2M0EyXHU2RDRCXHU3QjQ5XHU1Rjg1XHVGRjBDXHU5RUQ4XHU4QkE0IHNldFRpbWVvdXRcdUZGMUJcdTZENEJcdThCRDVcdTZDRThcdTUxNjVcdTUxNERcdTc3MUZcdTdCNDlcdTMwMDIgKi9cclxuICB3YWl0PzogKG1zOiBudW1iZXIpID0+IFByb21pc2U8dm9pZD5cclxuICAvKiogXHU5MUNEXHU4QkQ1XHU5MDAwXHU5MDdGXHU4RDc3XHU2QjY1XHU5NUY0XHU5Njk0XHVGRjA4bXNcdUZGMDlcdUZGMENcdTlFRDhcdThCQTQgNTAwMFx1MzAwMiAqL1xyXG4gIHJldHJ5QmFzZU1zPzogbnVtYmVyXHJcbiAgLyoqIFx1OTFDRFx1OEJENVx1OTAwMFx1OTA3Rlx1NUMwMVx1OTg3Nlx1RkYwOG1zXHVGRjA5XHVGRjBDXHU5RUQ4XHU4QkE0IDYwMDAwXHUzMDAyICovXHJcbiAgcmV0cnlNYXhNcz86IG51bWJlclxyXG4gIC8qKiBcdTZDQTFcdTkxNEQgV1MgXHU1NzMwXHU1NzQwXHU2NUY2XHU3Njg0XHU5MUNEXHU2M0EyXHU5NUY0XHU5Njk0XHVGRjA4bXNcdUZGMDlcdUZGMENcdTlFRDhcdThCQTQgMzAwMDBcdTMwMDIgKi9cclxuICBwcm9iZU1zPzogbnVtYmVyXHJcbiAgLyoqIFx1NUVGQVx1OEZERVx1OEQ4NVx1NjVGNlx1RkYwOG1zXHVGRjA5XHVGRjBDXHU5RUQ4XHU4QkE0IDEwMDAwXHUzMDAyICovXHJcbiAgY29ubmVjdFRpbWVvdXRNcz86IG51bWJlclxyXG4gIC8qKiBcdTkwMjBcdThGREVcdTYzQTVcdTc2ODRcdTVERTVcdTUzODJcdUZGMUJcdTRFMERcdTRGMjBcdTc1MjhcdTUxNjhcdTVDNDAgV2ViU29ja2V0XHVGRjA4XHU2Q0ExXHU2NzA5XHU1MTY4XHU1QzQwXHU1QkY5XHU4QzYxXHU2NUY2XHU1QkEyXHU2MjM3XHU3QUVGXHU0RTBEXHU1NDJGXHU1MkE4XHU1RTc2XHU1NDRBXHU4QjY2XHVGRjA5XHUzMDAyICovXHJcbiAgc29ja2V0PzogU29ja2V0RmFjdG9yeVxyXG4gIC8qKiBcdTY1RTVcdTVGRDdcdTUxRkFcdTUzRTNcdTMwMDIgKi9cclxuICBsb2c/OiBMb2dTaW5rXHJcbn1cclxuXHJcbi8qKiBcdTRFOEJcdTRFRjZcdTVCQTJcdTYyMzdcdTdBRUZcdTUxRkFcdTUzRTNcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBFdmVudENsaWVudCB7XHJcbiAgLyoqIFx1NUYwMFx1NTlDQlx1OEZERVx1NjNBNVx1NUZBQVx1NzNBRlx1RkYwOFx1NUU0Mlx1N0I0OVx1RkYxQVx1NURGMlx1NTQyRlx1NTJBOFx1NTE4RFx1OEMwM1x1NjYyRlx1N0E3QVx1NjRDRFx1NEY1Q1x1RkYwOVx1MzAwMiAqL1xyXG4gIHN0YXJ0KCk6IHZvaWRcclxuICAvKiogXHU1MDVDXHU2QjYyXHVGRjFBXHU2NUFEXHU1RjAwXHU1RjUzXHU1MjREXHU4RkRFXHU2M0E1XHU1RTc2XHU3QjQ5XHU1RkFBXHU3M0FGXHU3NzFGXHU2QjYzXHU5MDAwXHU1MUZBXHUzMDAyICovXHJcbiAgc3RvcCgpOiBQcm9taXNlPHZvaWQ+XHJcbiAgLyoqIFx1OEZEMFx1ODg0Q1x1NjVGNlx1NzJCNlx1NjAwMVx1NUZFQlx1NzE2N1x1MzAwMiAqL1xyXG4gIHN0YXRlKCk6IHsgY29ubmVjdGVkOiBib29sZWFuOyBhdHRlbXB0czogbnVtYmVyIH1cclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NzcxRlx1N0I0OVx1NUY4NVx1RkYxQVx1NzUxRlx1NEVBN1x1NzNBRlx1NTg4M1x1NzUyOFx1RkYwQ3VucmVmIFx1NEZERFx1OEJDMVx1NEUwRFx1NjJENlx1NEY0Rlx1NUJCRlx1NEUzQlx1OTAwMFx1NTFGQVx1MzAwMlxyXG4gKiBAcGFyYW0gbXMgXHU2QkVCXHU3OUQyXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NTIzMFx1NzBCOVx1NTQwRSByZXNvbHZlXHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiBkZWZhdWx0V2FpdChtczogbnVtYmVyKTogUHJvbWlzZTx2b2lkPiB7XHJcbiAgcmV0dXJuIG5ldyBQcm9taXNlPHZvaWQ+KChyZXNvbHZlKSA9PiB7XHJcbiAgICBjb25zdCB0aW1lciA9IHNldFRpbWVvdXQocmVzb2x2ZSwgbXMpXHJcbiAgICB0aW1lci51bnJlZj8uKClcclxuICB9KVxyXG59XHJcblxyXG4vKipcclxuICogXHU5RUQ4XHU4QkE0XHU4RkRFXHU2M0E1XHU1REU1XHU1MzgyXHVGRjFBXHU3NTI4IE5vZGUgXHU4MUVBXHU1RTI2XHU3Njg0XHU1MTY4XHU1QzQwIFdlYlNvY2tldFx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTVERTVcdTUzODJcdUZGMUJcdTZDQTFcdTY3MDlcdTUxNjhcdTVDNDBcdTVCRjlcdThDNjFcdUZGMDhOb2RlIDwgMjJcdUZGMDlcdTY1RjZcdThGRDRcdTU2REUgbnVsbFx1MzAwMlxyXG4gKi9cclxuZnVuY3Rpb24gZGVmYXVsdFNvY2tldEZhY3RvcnkoKTogU29ja2V0RmFjdG9yeSB8IG51bGwge1xyXG4gIGNvbnN0IGNhbmRpZGF0ZSA9IChnbG9iYWxUaGlzIGFzIHsgV2ViU29ja2V0PzogdW5rbm93biB9KS5XZWJTb2NrZXRcclxuICBpZiAodHlwZW9mIGNhbmRpZGF0ZSAhPT0gJ2Z1bmN0aW9uJykgcmV0dXJuIG51bGxcclxuICBjb25zdCBDdG9yID0gY2FuZGlkYXRlIGFzIG5ldyAodXJsOiBzdHJpbmcpID0+IFJhd1NvY2tldFxyXG4gIHJldHVybiAodXJsOiBzdHJpbmcpOiBSYXdTb2NrZXQgPT4gbmV3IEN0b3IodXJsKVxyXG59XHJcblxyXG4vKipcclxuICogXHU1M0Q2XHU1NzMwXHU1NzQwXHU5MUNDXHU3Njg0IGhvc3Q6cG9ydFx1RkYwOFx1NjVFNVx1NUZEN1x1OTFDQ1x1NTNFQVx1NTFGQVx1NzNCMFx1OEZEOVx1NEUyQVx1RkYwQ1x1NEUwRFx1NTFGQVx1NzNCMCB0b2tlblx1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gdXJsIFx1NUI4Q1x1NjU3NFx1NTczMFx1NTc0MFx1MzAwMlxyXG4gKiBAcmV0dXJucyBob3N0OnBvcnRcdUZGMUJcdTg5RTNcdTY3OTBcdTRFMERcdTUxRkFcdTY3NjVcdThGRDRcdTU2REVcdTUzOUZcdTY1ODdcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIGhvc3RPZih1cmw6IHN0cmluZyk6IHN0cmluZyB7XHJcbiAgdHJ5IHtcclxuICAgIHJldHVybiBuZXcgVVJMKHVybCkuaG9zdFxyXG4gIH0gY2F0Y2gge1xyXG4gICAgcmV0dXJuIHVybFxyXG4gIH1cclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NjI4QSB0b2tlbiBcdTYyRkNcdThGREJcdTU3MzBcdTU3NDBcdTY3RTVcdThCRTJcdTUzQzJcdTY1NzBcdUZGMDhXZWJTb2NrZXQgXHU2Q0ExXHU2Q0Q1XHU1RTI2XHU4MUVBXHU1QjlBXHU0RTQ5XHU4QkY3XHU2QzQyXHU1OTM0XHVGRjA5XHUzMDAyXHJcbiAqIEBwYXJhbSB3c1VybCBXUyBcdTU3MzBcdTU3NDBcdTMwMDJcclxuICogQHBhcmFtIHRva2VuIFx1OEJCRlx1OTVFRVx1NEVFNFx1NzI0Q1x1RkYxQlx1N0E3QVx1NEUzMlx1NEUwRFx1NjJGQ1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTYyRkNcdTU5N0RcdTc2ODRcdTU3MzBcdTU3NDBcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIHdpdGhUb2tlbih3c1VybDogc3RyaW5nLCB0b2tlbjogc3RyaW5nKTogc3RyaW5nIHtcclxuICBjb25zdCBjbGVhbiA9IHdzVXJsLnRyaW0oKVxyXG4gIGlmICh0b2tlbiA9PT0gJycpIHJldHVybiBjbGVhblxyXG4gIHJldHVybiBgJHtjbGVhbn0ke2NsZWFuLmluY2x1ZGVzKCc/JykgPyAnJicgOiAnPyd9YWNjZXNzX3Rva2VuPSR7ZW5jb2RlVVJJQ29tcG9uZW50KHRva2VuKX1gXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTUyMUJcdTVFRkEgT25lQm90IFx1NEU4Qlx1NEVGNlx1NUJBMlx1NjIzN1x1N0FFRlx1MzAwMlxyXG4gKiBAcGFyYW0gb3B0aW9ucyBcdTg5QzEgRXZlbnRDbGllbnRPcHRpb25zXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NEU4Qlx1NEVGNlx1NUJBMlx1NjIzN1x1N0FFRlx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIGNyZWF0ZUV2ZW50Q2xpZW50KG9wdGlvbnM6IEV2ZW50Q2xpZW50T3B0aW9ucyk6IEV2ZW50Q2xpZW50IHtcclxuICBjb25zdCBub3cgPSBvcHRpb25zLm5vdyA/PyBEYXRlLm5vd1xyXG4gIGNvbnN0IGxvZyA9IG9wdGlvbnMubG9nXHJcbiAgY29uc3QgcmV0cnlCYXNlTXMgPSBNYXRoLm1heCgwLCBvcHRpb25zLnJldHJ5QmFzZU1zID8/IDUwMDApXHJcbiAgY29uc3QgcmV0cnlNYXhNcyA9IE1hdGgubWF4KHJldHJ5QmFzZU1zLCBvcHRpb25zLnJldHJ5TWF4TXMgPz8gNjBfMDAwKVxyXG4gIGNvbnN0IHByb2JlTXMgPSBNYXRoLm1heCgxLCBvcHRpb25zLnByb2JlTXMgPz8gMzBfMDAwKVxyXG4gIGNvbnN0IGNvbm5lY3RUaW1lb3V0TXMgPSBNYXRoLm1heCgxLCBvcHRpb25zLmNvbm5lY3RUaW1lb3V0TXMgPz8gMTBfMDAwKVxyXG4gIGNvbnN0IHdhaXQgPSBvcHRpb25zLndhaXQgPz8gZGVmYXVsdFdhaXRcclxuICBjb25zdCBmYWN0b3J5OiBTb2NrZXRGYWN0b3J5IHwgbnVsbCA9IG9wdGlvbnMuc29ja2V0ID8/IGRlZmF1bHRTb2NrZXRGYWN0b3J5KClcclxuXHJcbiAgbGV0IHN0YXJ0ZWQgPSBmYWxzZVxyXG4gIGxldCBzdG9wcGVkID0gZmFsc2VcclxuICBsZXQgY29ubmVjdGVkID0gZmFsc2VcclxuICBsZXQgYXR0ZW1wdHMgPSAwXHJcbiAgbGV0IGV2ZXJPcGVuID0gZmFsc2VcclxuICBsZXQgd2FybmVkTm9VcmwgPSBmYWxzZVxyXG4gIGxldCBjb25zZWN1dGl2ZUZhaWxzID0gMFxyXG4gIGxldCBsb29wRG9uZTogUHJvbWlzZTx2b2lkPiA9IFByb21pc2UucmVzb2x2ZSgpXHJcbiAgLyoqIFx1NjhDMFx1NkQ0Qlx1NTIzMFx1NjM4OVx1N0VCRlx1NzY4NFx1NjVGNlx1NTIzQlx1RkYxQm51bGwgXHU4ODY4XHU3OTNBXHU1RjUzXHU1MjREXHU1NzI4XHU3RUJGXHU2MjE2XHU0RUNFXHU2Q0ExXHU4RkRFXHU0RTBBXHU4RkM3XHUzMDAyICovXHJcbiAgbGV0IGRpc2Nvbm5lY3RlZEF0OiBudW1iZXIgfCBudWxsID0gbnVsbFxyXG4gIC8qKiBcdTVGNTNcdTUyNERcdThGREVcdTYzQTVcdUZGMUJcdTc2N0JcdTk1MTlcdTUzRjdcdTY1RjZcdTg5ODFcdTRFQ0VcdTZEODhcdTYwNkZcdTU2REVcdThDMDNcdTkxQ0NcdTYyOEFcdTVCODNcdTUxNzNcdTYzODlcdTMwMDIgKi9cclxuICBsZXQgY3VycmVudDogUmF3U29ja2V0IHwgbnVsbCA9IG51bGxcclxuICAvKiogc3RvcCBcdTY1RjZcdTY1M0VcdTg4NENcdTYyNDBcdTY3MDlcdTU3MjhcdTdCNDlcdTc2ODRcdTkwMDBcdTkwN0YgLyBcdTYzQTJcdTZENEJcdTMwMDIgKi9cclxuICBsZXQgcmVsZWFzZTogKCkgPT4gdm9pZCA9ICgpID0+IHt9XHJcbiAgY29uc3Qgc3RvcFNpZ25hbCA9IG5ldyBQcm9taXNlPHZvaWQ+KChyZXNvbHZlKSA9PiB7XHJcbiAgICByZWxlYXNlID0gcmVzb2x2ZVxyXG4gIH0pXHJcblxyXG4gIC8qKlxyXG4gICAqIFx1N0I0OVx1NUY4NVx1RkYwQ1x1NEY0NiBzdG9wIFx1NEYxOFx1NTE0OFx1RkYxQVx1NTA1Q1x1NUJBMlx1NjIzN1x1N0FFRlx1NEUwRFx1NUZDNVx1N0I0OVx1NUI4Q1x1OTAwMFx1OTA3Rlx1MzAwMlxyXG4gICAqIEBwYXJhbSBtcyBcdTY3MkNcdTY3NjVcdTg5ODFcdTdCNDlcdTU5MUFcdTRFNDVcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICAgKi9cclxuICBhc3luYyBmdW5jdGlvbiB3YWl0T3JTdG9wKG1zOiBudW1iZXIpOiBQcm9taXNlPHZvaWQ+IHtcclxuICAgIGF3YWl0IFByb21pc2UucmFjZShbd2FpdChtcyksIHN0b3BTaWduYWxdKVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU1OTA0XHU3NDA2XHU0RTAwXHU2NzYxXHU2M0E4XHU5MDAxXHVGRjFBSlNPTiBcdTIxOTIgXHU0RThCXHU0RUY2IFx1MjE5MiBvbkV2ZW50XHUzMDAyXHU5NzVFIEpTT05cdTMwMDFcdTk3NUVcdTRFOEJcdTRFRjZcdTMwMDFcdTc2N0JcdTk1MTlcdTUzRjdcdTkwRkRcdTVDMzFcdTU3MzBcdTRFMjJcdTVGMDNcdTMwMDJcclxuICAgKiBAcGFyYW0gZGF0YSBcdTRFMDBcdTVFMjdcdTUzOUZcdTY1ODdcdUZGMDhcdTUzRUFcdTUzRUZcdTgwRkRcdTY2MkZcdTY1ODdcdTY3MkNcdTVFMjdcdUZGMENcdTRFOENcdThGREJcdTUyMzZcdTVFMjdcdTc2RjRcdTYzQTVcdTRFMjJcdUZGMDlcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBoYW5kbGVNZXNzYWdlKGRhdGE6IHVua25vd24pOiB2b2lkIHtcclxuICAgIGlmICh0eXBlb2YgZGF0YSAhPT0gJ3N0cmluZycpIHJldHVyblxyXG4gICAgbGV0IHBhcnNlZDogdW5rbm93blxyXG4gICAgdHJ5IHtcclxuICAgICAgcGFyc2VkID0gSlNPTi5wYXJzZShkYXRhKVxyXG4gICAgfSBjYXRjaCB7XHJcbiAgICAgIGxvZz8ud2FybignT25lQm90IFx1NjNBOFx1Njc2NVx1NzY4NFx1NEUwRFx1NjYyRiBKU09OXHVGRjBDXHU1REYyXHU0RTIyXHU1RjAzJylcclxuICAgICAgcmV0dXJuXHJcbiAgICB9XHJcbiAgICBpZiAocGFyc2VkID09PSBudWxsIHx8IHR5cGVvZiBwYXJzZWQgIT09ICdvYmplY3QnIHx8IEFycmF5LmlzQXJyYXkocGFyc2VkKSkgcmV0dXJuXHJcbiAgICBjb25zdCBldiA9IHBhcnNlZCBhcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPlxyXG4gICAgLy8gZWNobyBcdTY2MkYgV1MgXHU1MkE4XHU0RjVDXHU1NENEXHU1RTk0XHVGRjA4XHU1QzA2XHU2NzY1XHU1NzI4IFdTIFx1NEUwQVx1OEMwM1x1NTJBOFx1NEY1Q1x1NjI0RFx1NjcwOVx1RkYwOVx1RkYwQ1x1NEUwRFx1NjYyRlx1NEU4Qlx1NEVGNlxyXG4gICAgaWYgKHR5cGVvZiBldi5lY2hvID09PSAnc3RyaW5nJyAmJiBldi5lY2hvICE9PSAnJykgcmV0dXJuXHJcbiAgICBpZiAodHlwZW9mIGV2LnBvc3RfdHlwZSAhPT0gJ3N0cmluZycpIHJldHVyblxyXG5cclxuICAgIGNvbnN0IGV4cGVjdGVkID0gKG9wdGlvbnMuZXhwZWN0VWluID8/ICcnKS50cmltKClcclxuICAgIGlmIChleHBlY3RlZCAhPT0gJycpIHtcclxuICAgICAgY29uc3Qgc2VsZiA9IGV2LnNlbGZfaWRcclxuICAgICAgaWYgKHNlbGYgIT09IHVuZGVmaW5lZCAmJiBzZWxmICE9PSBudWxsICYmIFN0cmluZyhzZWxmKSAhPT0gZXhwZWN0ZWQpIHtcclxuICAgICAgICBsb2c/LmVycm9yKGBPbmVCb3QgXHU3NjdCXHU5NTE5XHU1M0Y3XHVGRjFBXHU0RThCXHU0RUY2IHNlbGZfaWQ9JHtTdHJpbmcoc2VsZil9XHVGRjBDXHU2NzFGXHU2NzFCICR7ZXhwZWN0ZWR9XHUzMDAyXHU2NUFEXHU1RjAwXHU4RkRFXHU2M0E1XHU1RTc2XHU0RTIyXHU1RjAzXHU4QkU1XHU0RThCXHU0RUY2YClcclxuICAgICAgICAvLyBcdTYzMDlcdTY3MDBcdTk1N0ZcdTkwMDBcdTkwN0ZcdTkxQ0RcdThCRDVcdUZGMUFcdTRFM0JcdTRFQkFcdTYzNjJcdTU2REVcdTZCNjNcdTc4NkVcdTc2N0JcdTVGNTVcdTUzRjdcdTU0MEVcdTgwRkRcdTgxRUFcdTYxMDhcclxuICAgICAgICBjb25zZWN1dGl2ZUZhaWxzID0gOTlcclxuICAgICAgICB0cnkge1xyXG4gICAgICAgICAgY3VycmVudD8uY2xvc2UoKVxyXG4gICAgICAgIH0gY2F0Y2gge1xyXG4gICAgICAgICAgLy8gXHU1REYyXHU2NUFEXHU1RjAwXHJcbiAgICAgICAgfVxyXG4gICAgICAgIHJldHVyblxyXG4gICAgICB9XHJcbiAgICB9XHJcbiAgICBvcHRpb25zLm9uRXZlbnQoZXYgYXMgT25lYm90RXZlbnQpXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdThGREVcdTRFMDBcdTZCMjFcdTVFNzZcdTdCNDlcdTUyMzBcdTVCODNcdTUxNzNcdTk1RURcdUZGMDhcdTVFRkFcdThGREVcdTU5MzFcdThEMjVcdTRFNUZcdTU3MjhcdThGRDlcdTY3NjEgcHJvbWlzZSBcdTkxQ0NcdTY1MzZcdTVDM0VcdUZGMDlcdTMwMDJcclxuICAgKiBAcGFyYW0gdGFyZ2V0IFx1OEZERVx1NjNBNVx1NzZFRVx1NjgwN1x1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1OEZERVx1NjNBNVx1NTE3M1x1OTVFRFx1NTQwRSByZXNvbHZlXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gY29ubmVjdE9uY2UobWFrZTogU29ja2V0RmFjdG9yeSwgdGFyZ2V0OiBHYXRld2F5VGFyZ2V0KTogUHJvbWlzZTx2b2lkPiB7XHJcbiAgICByZXR1cm4gbmV3IFByb21pc2U8dm9pZD4oKHJlc29sdmUpID0+IHtcclxuICAgICAgY29uc3QgdXJsID0gd2l0aFRva2VuKHRhcmdldC53c1VybCwgdGFyZ2V0LndzVG9rZW4pXHJcbiAgICAgIGxldCBzb2NrOiBSYXdTb2NrZXRcclxuICAgICAgdHJ5IHtcclxuICAgICAgICBzb2NrID0gbWFrZSh1cmwpXHJcbiAgICAgIH0gY2F0Y2ggKGVycikge1xyXG4gICAgICAgIGxvZz8ud2FybihgT25lQm90IFdTIFx1NTczMFx1NTc0MFx1NEUwRFx1NTQwOFx1NkNENVx1RkYwQ1x1NjVFMFx1NkNENVx1OEZERVx1NjNBNVx1RkYxQSR7ZXJyIGluc3RhbmNlb2YgRXJyb3IgPyBlcnIubWVzc2FnZSA6IFN0cmluZyhlcnIpfWApXHJcbiAgICAgICAgY29uc2VjdXRpdmVGYWlscyArPSAxXHJcbiAgICAgICAgcmVzb2x2ZSgpXHJcbiAgICAgICAgcmV0dXJuXHJcbiAgICAgIH1cclxuICAgICAgY3VycmVudCA9IHNvY2tcclxuICAgICAgbGV0IHNldHRsZWQgPSBmYWxzZVxyXG4gICAgICBsZXQgb3BlbmVkID0gZmFsc2VcclxuXHJcbiAgICAgIC8qKiBcdTY1MzZcdTVDM0VcdUZGMUFcdTUzRUEgcmVzb2x2ZSBcdTRFMDBcdTZCMjFcdUZGMENcdTUwNUNcdTYzODlcdTVFRkFcdThGREVcdThEODVcdTY1RjZcdTVCOUFcdTY1RjZcdTU2NjhcdTMwMDIgKi9cclxuICAgICAgY29uc3QgZmluaXNoID0gKCk6IHZvaWQgPT4ge1xyXG4gICAgICAgIGlmIChzZXR0bGVkKSByZXR1cm5cclxuICAgICAgICBzZXR0bGVkID0gdHJ1ZVxyXG4gICAgICAgIGNsZWFyVGltZW91dCh0aW1lcilcclxuICAgICAgICBpZiAoY3VycmVudCA9PT0gc29jaykgY3VycmVudCA9IG51bGxcclxuICAgICAgICByZXNvbHZlKClcclxuICAgICAgfVxyXG5cclxuICAgICAgLy8gXHU1RUZBXHU4RkRFXHU4RDg1XHU2NUY2XHVGRjFBXHU2M0UxXHU2MjRCXHU0RTBEXHU1QjhDXHU1QzMxXHU2NUFEXHU2Mzg5XHVGRjBDXHU0RUE0XHU3RUQ5IGNsb3NlIFx1NjUzNlx1NUMzRVx1RkYwOFx1OTYzMlx1NkI2Mlx1NTM0QVx1OEZERVx1NjNBNVx1NjI4QVx1NUZBQVx1NzNBRlx1NjMwMlx1NkI3Qlx1RkYwOVxyXG4gICAgICBjb25zdCB0aW1lciA9IHNldFRpbWVvdXQoKCkgPT4ge1xyXG4gICAgICAgIGxvZz8ud2FybihgT25lQm90IFdTIFx1NUVGQVx1OEZERVx1OEQ4NVx1NjVGNlx1RkYwOCR7Y29ubmVjdFRpbWVvdXRNc31tc1x1RkYwOVx1RkYwQ1x1NjcyQ1x1OEY2RVx1NjUzRVx1NUYwM2ApXHJcbiAgICAgICAgdHJ5IHtcclxuICAgICAgICAgIHNvY2suY2xvc2UoKVxyXG4gICAgICAgIH0gY2F0Y2gge1xyXG4gICAgICAgICAgLy8gXHU1REYyXHU3RUNGXHU2QjdCXHU0RTg2XHJcbiAgICAgICAgfVxyXG4gICAgICB9LCBjb25uZWN0VGltZW91dE1zKVxyXG4gICAgICB0aW1lci51bnJlZj8uKClcclxuXHJcbiAgICAgIHNvY2suYWRkRXZlbnRMaXN0ZW5lcignb3BlbicsICgpID0+IHtcclxuICAgICAgICBjbGVhclRpbWVvdXQodGltZXIpXHJcbiAgICAgICAgb3BlbmVkID0gdHJ1ZVxyXG4gICAgICAgIGNvbm5lY3RlZCA9IHRydWVcclxuICAgICAgICBjb25zZWN1dGl2ZUZhaWxzID0gMFxyXG4gICAgICAgIGNvbnN0IGF0ID0gbm93KClcclxuICAgICAgICBpZiAoIWV2ZXJPcGVuKSB7XHJcbiAgICAgICAgICBldmVyT3BlbiA9IHRydWVcclxuICAgICAgICAgIGxvZz8uaW5mbyhgT25lQm90IFx1NEU4Qlx1NEVGNlx1OEZERVx1NjNBNVx1NURGMlx1NUVGQVx1N0FDQlx1RkYxQSR7aG9zdE9mKHRhcmdldC53c1VybCl9YClcclxuICAgICAgICAgIG9wdGlvbnMub25SZWFkeT8uKClcclxuICAgICAgICB9IGVsc2Uge1xyXG4gICAgICAgICAgY29uc3QgZnJvbSA9IGRpc2Nvbm5lY3RlZEF0XHJcbiAgICAgICAgICBpZiAoZnJvbSAhPT0gbnVsbCkge1xyXG4gICAgICAgICAgICBsb2c/LmluZm8oYE9uZUJvdCBcdTRFOEJcdTRFRjZcdThGREVcdTYzQTVcdTVERjJcdTYwNjJcdTU5MERcdUZGMDhcdTY1QURcdTdFQkYgJHtNYXRoLnJvdW5kKChhdCAtIGZyb20pIC8gMTAwMCl9IFx1NzlEMlx1RkYwOWApXHJcbiAgICAgICAgICAgIG9wdGlvbnMub25SZWNvbm5lY3Q/Lih7IGZyb20sIHRvOiBhdCB9KVxyXG4gICAgICAgICAgfVxyXG4gICAgICAgICAgZGlzY29ubmVjdGVkQXQgPSBudWxsXHJcbiAgICAgICAgfVxyXG4gICAgICB9KVxyXG5cclxuICAgICAgc29jay5hZGRFdmVudExpc3RlbmVyKCdtZXNzYWdlJywgKGV2ZW50KSA9PiB7XHJcbiAgICAgICAgaWYgKG9wZW5lZCkgaGFuZGxlTWVzc2FnZShldmVudC5kYXRhKVxyXG4gICAgICB9KVxyXG5cclxuICAgICAgc29jay5hZGRFdmVudExpc3RlbmVyKCdlcnJvcicsICgpID0+IHtcclxuICAgICAgICBpZiAob3BlbmVkKSByZXR1cm5cclxuICAgICAgICBsb2c/Lndhcm4oYE9uZUJvdCBXUyBcdThGREVcdTRFMERcdTRFMEFcdUZGMUEke2hvc3RPZih0YXJnZXQud3NVcmwpfVx1RkYwOFx1NEUwQlx1NEUwMFx1OEY2RVx1ODFFQVx1NTJBOFx1OTFDRFx1OEJENVx1RkYwOWApXHJcbiAgICAgICAgLy8gXHU2M0UxXHU2MjRCXHU4OEFCXHU2MkQyXHVGRjA4dG9rZW4gXHU0RTBEXHU1QkY5XHVGRjA5XHU2NUY2XHU2NzA5XHU3Njg0XHU1QjlFXHU3M0IwXHU1M0VBXHU1M0QxIGVycm9yIFx1NEUwRFx1NTNEMSBjbG9zZVx1RkYxQVxyXG4gICAgICAgIC8vIFx1NEUzQlx1NTJBOFx1NjUzNlx1NUMzRVx1RkYwQ1x1OEJBOVx1NEUzQlx1NUZBQVx1NzNBRlx1NzE2N1x1NUUzOFx1OTAwMFx1OTA3Rlx1OTFDRFx1OEJENVx1RkYwQ1x1NTIyQlx1NTcyOFx1OEZEOVx1Njc2MVx1NkI3Qlx1OEZERVx1NjNBNVx1NEUwQVx1NUU3Mlx1N0I0OVxyXG4gICAgICAgIHRyeSB7XHJcbiAgICAgICAgICBzb2NrLmNsb3NlKClcclxuICAgICAgICB9IGNhdGNoIHtcclxuICAgICAgICAgIC8vIFx1NURGMlx1N0VDRlx1NkI3Qlx1NEU4NlxyXG4gICAgICAgIH1cclxuICAgICAgICBmaW5pc2goKVxyXG4gICAgICB9KVxyXG5cclxuICAgICAgc29jay5hZGRFdmVudExpc3RlbmVyKCdjbG9zZScsICgpID0+IHtcclxuICAgICAgICBpZiAob3BlbmVkKSB7XHJcbiAgICAgICAgICBvcGVuZWQgPSBmYWxzZVxyXG4gICAgICAgICAgY29ubmVjdGVkID0gZmFsc2VcclxuICAgICAgICAgIGRpc2Nvbm5lY3RlZEF0ID0gbm93KClcclxuICAgICAgICB9IGVsc2Uge1xyXG4gICAgICAgICAgY29uc2VjdXRpdmVGYWlscyArPSAxXHJcbiAgICAgICAgfVxyXG4gICAgICAgIGZpbmlzaCgpXHJcbiAgICAgIH0pXHJcblxyXG4gICAgICAvLyBcdTUwNUNcdTY3M0FcdTUxNUNcdTVFOTVcdUZGMUFcdTY3RDBcdTRFOUJcdTU5MzFcdThEMjVcdThERUZcdTVGODRcdUZGMDhcdTYzRTFcdTYyNEJcdTg4QUJcdTYyRDJcdTU0MEVcdThGREVcdTYzQTVcdTg4QUJcdTYzOTBcdTY1QURcdUZGMDlcdTRFMERcdTRGRERcdThCQzFcdTg5RTZcdTUzRDEgY2xvc2VcdUZGMENcclxuICAgICAgLy8gXHU3QjQ5XHU1QjgzXHU1QzMxXHU3QjQ5XHU2MjEwXHU0RTg2XHU2MzAyXHU2QjdCXHUyMDE0XHUyMDE0c3RvcCBcdTY1RjZcdTRFM0JcdTUyQThcdTY1MzZcdTVDM0VcdUZGMENcdThCQTlcdTRFM0JcdTVGQUFcdTczQUZcdTgwRkRcdTkwMDBcdTUxRkFcclxuICAgICAgdm9pZCBzdG9wU2lnbmFsLnRoZW4oKCkgPT4ge1xyXG4gICAgICAgIHRyeSB7XHJcbiAgICAgICAgICBzb2NrLmNsb3NlKClcclxuICAgICAgICB9IGNhdGNoIHtcclxuICAgICAgICAgIC8vIFx1NURGMlx1NjVBRFx1NUYwMFxyXG4gICAgICAgIH1cclxuICAgICAgICBmaW5pc2goKVxyXG4gICAgICB9KVxyXG4gICAgfSlcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NEUzQlx1NUZBQVx1NzNBRlx1RkYxQVx1OEJGQlx1NTczMFx1NTc0MCBcdTIxOTIgXHU4RkRFIFx1MjE5MiBcdTdCNDlcdTVCODNcdTY1QUQgXHUyMTkyIFx1OTAwMFx1OTA3RiBcdTIxOTIgXHU1MThEXHU2NzY1XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICovXHJcbiAgYXN5bmMgZnVuY3Rpb24gbG9vcChtYWtlOiBTb2NrZXRGYWN0b3J5KTogUHJvbWlzZTx2b2lkPiB7XHJcbiAgICB3aGlsZSAoIXN0b3BwZWQpIHtcclxuICAgICAgY29uc3QgdGFyZ2V0ID0gb3B0aW9ucy5lbmRwb2ludCgpXHJcbiAgICAgIGlmICghdGFyZ2V0LndzVXJsKSB7XHJcbiAgICAgICAgaWYgKCF3YXJuZWROb1VybCkge1xyXG4gICAgICAgICAgd2FybmVkTm9VcmwgPSB0cnVlXHJcbiAgICAgICAgICBsb2c/Lndhcm4oJ1Nub3dMdW1hIFx1OTE0RFx1N0Y2RVx1OTFDQ1x1NkNBMVx1OEJGQlx1NTIzMCBPbmVCb3QgV1MgXHU1NzMwXHU1NzQwXHVGRjFBXHU2NjgyXHU2NUY2XHU2NTM2XHU0RTBEXHU1MjMwXHU1QjlFXHU2NUY2XHU0RThCXHU0RUY2XHVGRjBDXHU5MTREXHU3RjZFXHU2NTM5XHU1OTdEXHU1NDBFXHU0RjFBXHU4MUVBXHU1MkE4XHU2M0E1XHU0RTBBJylcclxuICAgICAgICB9XHJcbiAgICAgICAgYXdhaXQgd2FpdE9yU3RvcChwcm9iZU1zKVxyXG4gICAgICAgIGNvbnRpbnVlXHJcbiAgICAgIH1cclxuICAgICAgd2FybmVkTm9VcmwgPSBmYWxzZVxyXG4gICAgICBhdHRlbXB0cyArPSAxXHJcbiAgICAgIGF3YWl0IGNvbm5lY3RPbmNlKG1ha2UsIHRhcmdldClcclxuICAgICAgaWYgKHN0b3BwZWQpIGJyZWFrXHJcbiAgICAgIGNvbnN0IGJhY2tvZmYgPSBNYXRoLm1pbihyZXRyeU1heE1zLCByZXRyeUJhc2VNcyAqIDIgKiogTWF0aC5taW4oY29uc2VjdXRpdmVGYWlscywgMzApKVxyXG4gICAgICBhd2FpdCB3YWl0T3JTdG9wKGJhY2tvZmYpXHJcbiAgICB9XHJcbiAgfVxyXG5cclxuICByZXR1cm4ge1xyXG4gICAgc3RhcnQoKTogdm9pZCB7XHJcbiAgICAgIGlmIChzdGFydGVkKSByZXR1cm5cclxuICAgICAgc3RhcnRlZCA9IHRydWVcclxuICAgICAgaWYgKGZhY3RvcnkgPT09IG51bGwpIHtcclxuICAgICAgICBsb2c/LmVycm9yKCdcdTVGNTNcdTUyNEQgTm9kZSBcdTZDQTFcdTY3MDkgV2ViU29ja2V0IFx1NTE2OFx1NUM0MFx1NUJGOVx1OEM2MVx1RkYwQ09uZUJvdCBcdTRFOEJcdTRFRjZcdTYzQTVcdTUxNjVcdTRFMERcdTUzRUZcdTc1MjhcdUZGMDhcdTk3MDBcdTg5ODEgTm9kZSBcdTIyNjUgMjJcdUZGMDknKVxyXG4gICAgICAgIHJldHVyblxyXG4gICAgICB9XHJcbiAgICAgIGxvb3BEb25lID0gbG9vcChmYWN0b3J5KVxyXG4gICAgfSxcclxuXHJcbiAgICBhc3luYyBzdG9wKCk6IFByb21pc2U8dm9pZD4ge1xyXG4gICAgICBzdG9wcGVkID0gdHJ1ZVxyXG4gICAgICByZWxlYXNlKClcclxuICAgICAgdHJ5IHtcclxuICAgICAgICBjdXJyZW50Py5jbG9zZSgpXHJcbiAgICAgIH0gY2F0Y2gge1xyXG4gICAgICAgIC8vIFx1NURGMlx1NjVBRFx1NUYwMFxyXG4gICAgICB9XHJcbiAgICAgIGF3YWl0IGxvb3BEb25lXHJcbiAgICB9LFxyXG5cclxuICAgIHN0YXRlKCk6IHsgY29ubmVjdGVkOiBib29sZWFuOyBhdHRlbXB0czogbnVtYmVyIH0ge1xyXG4gICAgICByZXR1cm4geyBjb25uZWN0ZWQsIGF0dGVtcHRzIH1cclxuICAgIH0sXHJcbiAgfVxyXG59XHJcbiIsICIvLyBMdW1hIFx1MDBCNyBPbmVCb3QgXHU1Mzg2XHU1M0YyXHU2RDg4XHU2MDZGXHU1MkE4XHU0RjVDXHU0RTBFXHU1RjUyXHU0RTAwXHU1MzE2XG4vL1xuLy8gXHU2NzJDXHU1QzQyXHU1M0VBXHU1MDVBXHU0RTI0XHU0RUY2XHU0RThCXHVGRjFBXHU4QzAzXHU0RTAwXHU2QjIxIGdldF9ncm91cF9tc2dfaGlzdG9yeSAvIGdldF9mcmllbmRfbXNnX2hpc3RvcnlcdUZGMENcdTYyOEFcdTUzOUZcdTU5Q0JcdTZEODhcdTYwNkZcdTVGNTJcdTRFMDBcdTUzMTZcdTYyMTAgRmVlZFJlY29yZFx1MzAwMlxuLy8gXHU0RTBEXHU1MDVBXHU5MUNEXHU4QkQ1XHUzMDAxXHU0RTBEXHU1MDVBXHU5NjUwXHU2RDQxXHUzMDAxXHU0RTBEXHU1MDVBXHU3QjU2XHU3NTY1XHUyMDE0XHUyMDE0XHU2MzkyXHU5NjFGXHU0RTBFXHU5ODg0XHU3Qjk3XHU1NzI4IHN0b3JlL2JhY2tmaWxsLnRzXHUzMDAyXG4vL1xuLy8gXHU1QjlFXHU2NUY2XHU0RThCXHU0RUY2XHU0RTBFXHU1NkRFXHU4ODY1XHU1MTcxXHU3NTI4IHRvRmVlZFJlY29yZFx1RkYwQ1x1NEZERFx1OEJDMVx1NEUyNFx1OEZCOVx1NTE5OVx1NTFGQVx1Njc2NVx1NzY4NFx1NUU0Mlx1N0I0OVx1OTUyRVx1NTNFM1x1NUY4NFx1NEUwMFx1ODFGNFx1RkYwOFx1ODlDMVx1MzAwQVFRXHU2RDg4XHU2MDZGXHU2M0E1XHU2NTM2XHU0RTBFXHU1QjU4XHU1MEE4XHU2NzNBXHU1MjM2XHUzMDBCXHUwMEE3My4zXHVGRjA5XHUzMDAyXG4vLyBcdTdGRkJcdTk4NzVcdTUzQzJcdTY1NzBcdTc1MjggbWVzc2FnZV9zZXFcdUZGMDhcdThCQkVcdThCQTFcdTY1ODdcdTY4NjNcdTY4MDdcdTRFODZcdTMwMENcdTVGQzVcdTk4N0JcdTc3MUZcdTY3M0FcdTlBOENcdThCQzFcdTMwMERcdUZGMUJcdTdGNTFcdTUxNzNcdTRFMERcdTY1MkZcdTYzMDFcdTY1RjZcdTUzRUFcdTgwRkRcdTUzRDZcdTY3MDBcdThGRDEgTiBcdTY3NjFcdTk3NjAgbWlkIFx1NTQ3RFx1NEUyRFx1RkYwOVx1MzAwMlxuXG5pbXBvcnQgdHlwZSB7IEZlZWRSZWNvcmQgfSBmcm9tICcuLi9zdG9yZS90eXBlcy5qcydcbmltcG9ydCB7IGNhbGxBY3Rpb24sIGVycm9yRGV0YWlsLCBmYWlsVGV4dCB9IGZyb20gJy4vYWN0aW9uLmpzJ1xuaW1wb3J0IHR5cGUgeyBPbmVCb3RFbmRwb2ludCB9IGZyb20gJy4vdHlwZXMuanMnXG5cbi8qKiBcdTdGNTFcdTUxNzNcdThGRDRcdTU2REVcdTc2ODRcdTRFMDBcdTY3NjFcdTUzODZcdTUzRjJcdTZEODhcdTYwNkZcdUZGMUFPbmVCb3QgdjExIFx1NkQ4OFx1NjA2Rlx1NEU4Qlx1NEVGNlx1NTNCQlx1NjM4OVx1NjNBOFx1OTAwMVx1NTkxNlx1NThGM1x1NTQwRVx1NzY4NFx1NUY2Mlx1NzJCNlx1MzAwMiAqL1xuZXhwb3J0IGludGVyZmFjZSBIaXN0b3J5TXNnIHtcbiAgLyoqIFFRIFx1NkQ4OFx1NjA2RiBpZFx1RkYwQ1x1NUU0Mlx1N0I0OVx1NEUzQlx1OTUyRVx1OTk5Nlx1OTAwOVx1MzAwMiAqL1xuICBtZXNzYWdlX2lkPzogbnVtYmVyIHwgc3RyaW5nXG4gIC8qKiBTbm93THVtYSBcdTUzRTZcdTdFRDlcdTc2ODRcdTc3MUZcdTVCOUVcdTZEODhcdTYwNkYgaWRcdUZGMENtZXNzYWdlX2lkIFx1N0YzQVx1NTkzMVx1NjVGNlx1NTE1Q1x1NUU5NVx1MzAwMiAqL1xuICByZWFsX2lkPzogbnVtYmVyIHwgc3RyaW5nXG4gIC8qKiBPbmVCb3QgbWVzc2FnZV9zZXFcdUZGMENcdTdGRkJcdTk4NzVcdTk1MUFcdTcwQjlcdTMwMDIgKi9cbiAgbWVzc2FnZV9zZXE/OiBudW1iZXIgfCBzdHJpbmdcbiAgLyoqIFx1NzlEMlx1N0VBN1x1NjVGNlx1OTVGNFx1NjIzM1x1RkYwOFx1NEUyQVx1NTIyQlx1NUI5RVx1NzNCMFx1N0VEOVx1NkJFQlx1NzlEMlx1RkYwQ3RvRmVlZFJlY29yZCBcdTRGMUFcdTUyMjRcdTY1QURcdUZGMDlcdTMwMDIgKi9cbiAgdGltZT86IG51bWJlclxuICAvKiogZ3JvdXAgLyBwcml2YXRlXHVGRjBDXHU1Mzg2XHU1M0YyXHU2M0E1XHU1M0UzXHU5MUNDXHU1M0VGXHU4MEZEXHU0RTBEXHU3RUQ5XHVGRjBDXHU2MzA5XHU4QkY3XHU2QzQyXHU3Njg0XHU0RjFBXHU4QkREXHU3QzdCXHU1NzhCXHU4OTg2XHU3NkQ2XHUzMDAyICovXG4gIG1lc3NhZ2VfdHlwZT86IHN0cmluZ1xuICAvKiogXHU1M0QxXHU5MDAxXHU4MDA1IFFRIFx1NTNGN1x1RkYwOHNlbmRlciBcdTkxQ0NcdTRFNUZcdTUzRUZcdTgwRkRcdTY3MDlcdUZGMDlcdTMwMDIgKi9cbiAgdXNlcl9pZD86IG51bWJlciB8IHN0cmluZ1xuICAvKiogXHU3RkE0XHU1M0Y3XHVGRjBDXHU3OUMxXHU4MDRBXHU2Q0ExXHU2NzA5XHUzMDAyICovXG4gIGdyb3VwX2lkPzogbnVtYmVyIHwgc3RyaW5nXG4gIC8qKiBcdTZEODhcdTYwNkZcdTZCQjVcdTY1NzBcdTdFQzRcdUZGMENcdTYyMTZcdTVCNTdcdTdCMjZcdTRFMzJcdTVGNjJcdTVGMEZcdTc2ODQgQ1EgXHU3ODAxXHUzMDAyICovXG4gIG1lc3NhZ2U/OiB1bmtub3duXG4gIC8qKiBcdTUzOUZcdTU5Q0IgQ1EgXHU3ODAxXHU2NTg3XHU2NzJDXHVGRjBDbWVzc2FnZSBcdTdGM0FcdTU5MzFcdTY1RjZcdTUxNUNcdTVFOTVcdTMwMDIgKi9cbiAgcmF3X21lc3NhZ2U/OiBzdHJpbmdcbiAgLyoqIFx1NTNEMVx1OTAwMVx1ODAwNVx1NEZFMVx1NjA2Rlx1MzAwMiAqL1xuICBzZW5kZXI/OiB7XG4gICAgdXNlcl9pZD86IG51bWJlciB8IHN0cmluZ1xuICAgIG5pY2tuYW1lPzogc3RyaW5nXG4gICAgY2FyZD86IHN0cmluZ1xuICAgIHJvbGU/OiBzdHJpbmdcbiAgfVxufVxuXG4vKiogXHU2MkM5XHU1Mzg2XHU1M0YyXHU2NUY2XHU3Njg0XHU1M0VGXHU5MDA5XHU1M0MyXHU2NTcwXHUzMDAyICovXG5leHBvcnQgaW50ZXJmYWNlIEhpc3RvcnlPcHRpb25zIHtcbiAgLyoqIFx1N0ZGQlx1OTg3NVx1OTUxQVx1NzBCOVx1RkYxQVx1NEVDRVx1OEZEOVx1NEUyQSBzZXEgXHU1RjgwXHU1NkRFXHU1M0Q2XHVGRjFCXHU0RTBEXHU0RjIwID0gXHU1M0Q2XHU2NzAwXHU4RkQxXHU0RTAwXHU5ODc1XHUzMDAyICovXG4gIHNlcT86IG51bWJlclxuICAvKiogXHU1MzU1XHU5ODc1XHU2NzYxXHU2NTcwXHVGRjBDXHU5RUQ4XHU4QkE0IDUwXHUzMDAyICovXG4gIGNvdW50PzogbnVtYmVyXG4gIC8qKiBcdThEODVcdTY1RjZcdUZGMDhcdTZCRUJcdTc5RDJcdUZGMDlcdUZGMENcdTlFRDhcdThCQTQgOCBcdTc5RDJcdTMwMDIgKi9cbiAgdGltZW91dE1zPzogbnVtYmVyXG59XG5cbi8qKiBcdTVGNTJcdTRFMDBcdTUzMTZcdTRFMDBcdTY3NjFcdTZEODhcdTYwNkZcdTY1RjZcdTc1MjhcdTUyMzBcdTc2ODRcdTU5MTZcdTkwRThcdTRGRTFcdTYwNkZcdTMwMDIgKi9cbmV4cG9ydCBpbnRlcmZhY2UgTm9ybWFsaXplT3B0aW9ucyB7XG4gIC8qKiBcdTY3M0FcdTU2NjhcdTRFQkEgUVEgXHU1M0Y3XHVGRjFBXHU3NTI4XHU2NzY1XHU1MjI0XHU1QjlBIGF0Qm90XHVGRjBDXHU0RTVGXHU3NTI4XHU2NzY1XHU1M0JCXHU2Mzg5XHU1QkY5XHU2NzNBXHU1NjY4XHU0RUJBXHU4MUVBXHU1REYxXHU3Njg0IEAgXHU2NTg3XHU2NzJDXHUzMDAyICovXG4gIHNlbGZVaW4/OiBzdHJpbmdcbn1cblxuLyoqXG4gKiBcdTYyOEFcdTY3MkFcdTc3RTVcdTUwM0NcdTY1MzZcdTdBODRcdTYyMTBcdTY3MDlcdTk2NTBcdTY1NzBcdTVCNTdcdUZGMENcdTk3NUVcdTY1NzBcdTVCNTdcdThGRDRcdTU2REUgbnVsbFx1MzAwMlxuICogQHBhcmFtIHZhbHVlIFx1NTM5Rlx1NTlDQlx1NTAzQ1x1RkYwOFx1NTNFRlx1ODBGRFx1NjYyRlx1NjU3MFx1NUI1N1x1NUI1N1x1N0IyNlx1NEUzMlx1RkYwOVx1MzAwMlxuICogQHJldHVybnMgXHU2NTcwXHU1QjU3XHU2MjE2IG51bGxcdTMwMDJcbiAqL1xuZnVuY3Rpb24gbnVtYmVyT3JOdWxsKHZhbHVlOiB1bmtub3duKTogbnVtYmVyIHwgbnVsbCB7XG4gIGNvbnN0IHBhcnNlZCA9XG4gICAgdHlwZW9mIHZhbHVlID09PSAnbnVtYmVyJyA/IHZhbHVlIDogdHlwZW9mIHZhbHVlID09PSAnc3RyaW5nJyAmJiB2YWx1ZS50cmltKCkgIT09ICcnID8gTnVtYmVyKHZhbHVlKSA6IE51bWJlci5OYU5cbiAgcmV0dXJuIE51bWJlci5pc0Zpbml0ZShwYXJzZWQpID8gcGFyc2VkIDogbnVsbFxufVxuXG4vKipcbiAqIFx1NjI4QVx1NzlEMlx1N0VBNyAvIFx1NkJFQlx1NzlEMlx1N0VBN1x1NjVGNlx1OTVGNFx1NjIzM1x1N0VERlx1NEUwMFx1NjIxMFx1NkJFQlx1NzlEMlx1RkYxQlx1N0YzQVx1NjVGNlx1OTVGNFx1OEZENFx1NTZERSAwXHVGRjA4XHU4QzAzXHU3NTI4XHU2NUI5XHU2MzA5XHUzMDBDXHU2NzJBXHU3N0U1XHU2NUY2XHU5NUY0XHUzMDBEXHU1OTA0XHU3NDA2XHVGRjA5XHUzMDAyXG4gKiBAcGFyYW0gdGltZSBcdTdGNTFcdTUxNzNcdTdFRDlcdTc2ODQgdGltZSBcdTVCNTdcdTZCQjVcdTMwMDJcbiAqIEByZXR1cm5zIFx1NkJFQlx1NzlEMlx1NjVGNlx1OTVGNFx1NjIzM1x1MzAwMlxuICovXG5mdW5jdGlvbiB0b01pbGxpcyh0aW1lOiB1bmtub3duKTogbnVtYmVyIHtcbiAgY29uc3QgdmFsdWUgPSBudW1iZXJPck51bGwodGltZSlcbiAgaWYgKHZhbHVlID09PSBudWxsIHx8IHZhbHVlIDw9IDApIHJldHVybiAwXG4gIHJldHVybiBNYXRoLnJvdW5kKHZhbHVlID4gMWUxMiA/IHZhbHVlIDogdmFsdWUgKiAxMDAwKVxufVxuXG4vKipcbiAqIFx1NjI4QVx1NkQ4OFx1NjA2Rlx1NkJCNVx1NUY1Mlx1NEUwMFx1NTMxNlx1NjIxMFx1N0VBRlx1NjU4N1x1NUI1N1x1MzAwMVx1NkJCNVx1N0M3Qlx1NTc4Qlx1MzAwMUBcdTY3M0FcdTU2NjhcdTRFQkFcdTMwMDFcdTU2REVcdTU5MERcdTc2RUVcdTY4MDdcdTMwMDJcbiAqIFx1NUI1N1x1N0IyNlx1NEUzMlx1NUY2Mlx1NUYwRlx1NzY4NCBDUSBcdTc4MDFcdTUzRUFcdTUzRDZcdTUzQkJcdTYzODkgQ1EgXHU2ODA3XHU4QkIwXHU1NDBFXHU3Njg0XHU3RUFGXHU2NTg3XHU1QjU3XHVGRjA4XHU0RTBFXHU1M0MyXHU4MDAzXHU5ODc5XHU3NkVFIGluYm91bmQuanMgXHU1NDBDXHU1M0UzXHU1Rjg0XHVGRjA5XHUzMDAyXG4gKiBAcGFyYW0gcmF3IFx1NkQ4OFx1NjA2Rlx1NkJCNVx1NjU3MFx1N0VDNFx1NjIxNlx1NTM5Rlx1NTlDQlx1NUI1N1x1N0IyNlx1NEUzMlx1MzAwMlxuICogQHBhcmFtIHNlbGZVaW4gXHU2NzNBXHU1NjY4XHU0RUJBIFFRIFx1NTNGN1x1RkYwOFx1N0E3QVx1NEUzMlx1ODg2OFx1NzkzQVx1NEUwRFx1NzdFNVx1OTA1M1x1RkYwQ1x1NkI2NFx1NjVGNlx1NEVGQlx1NEY1NSBAIFx1OTBGRFx1NjMwOVx1MzAwQ0BcdTY3RDBcdTRFQkFcdTMwMERcdThCQjBcdTVGNTVcdUZGMDlcdTMwMDJcbiAqIEByZXR1cm5zIFx1NUY1Mlx1NEUwMFx1NTMxNlx1N0VEM1x1Njc5Q1x1MzAwMlxuICovXG5mdW5jdGlvbiBub3JtYWxpemVNZXNzYWdlKFxuICByYXc6IHVua25vd24sXG4gIHNlbGZVaW46IHN0cmluZyxcbik6IHsgdGV4dDogc3RyaW5nOyBzZWdzOiBzdHJpbmdbXTsgYXRCb3Q6IGJvb2xlYW47IHJlcGx5VG86IHN0cmluZyB8IG51bGwgfSB7XG4gIGNvbnN0IHNlZ3M6IHN0cmluZ1tdID0gW11cbiAgY29uc3QgdGV4dHM6IHN0cmluZ1tdID0gW11cbiAgbGV0IGF0Qm90ID0gZmFsc2VcbiAgbGV0IHJlcGx5VG86IHN0cmluZyB8IG51bGwgPSBudWxsXG5cbiAgY29uc3Qgc2VnbWVudHM6IHVua25vd25bXSA9IEFycmF5LmlzQXJyYXkocmF3KVxuICAgID8gcmF3XG4gICAgOiB0eXBlb2YgcmF3ID09PSAnc3RyaW5nJ1xuICAgICAgPyBbeyB0eXBlOiAndGV4dCcsIGRhdGE6IHsgdGV4dDogcmF3LnJlcGxhY2UoL1xcW0NROlteXFxdXSpcXF0vZywgJycpIH0gfV1cbiAgICAgIDogW11cblxuICBmb3IgKGNvbnN0IGl0ZW0gb2Ygc2VnbWVudHMpIHtcbiAgICBpZiAoIWl0ZW0gfHwgdHlwZW9mIGl0ZW0gIT09ICdvYmplY3QnKSBjb250aW51ZVxuICAgIGNvbnN0IHNlZyA9IGl0ZW0gYXMgeyB0eXBlPzogdW5rbm93bjsgZGF0YT86IHVua25vd24gfVxuICAgIGNvbnN0IHR5cGUgPSB0eXBlb2Ygc2VnLnR5cGUgPT09ICdzdHJpbmcnID8gc2VnLnR5cGUgOiAnJ1xuICAgIGNvbnN0IGRhdGEgPSAoc2VnLmRhdGEgJiYgdHlwZW9mIHNlZy5kYXRhID09PSAnb2JqZWN0JyA/IHNlZy5kYXRhIDoge30pIGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+XG4gICAgaWYgKHR5cGUpIHNlZ3MucHVzaCh0eXBlKVxuICAgIHN3aXRjaCAodHlwZSkge1xuICAgICAgY2FzZSAndGV4dCc6XG4gICAgICAgIHRleHRzLnB1c2goU3RyaW5nKGRhdGEudGV4dCA/PyAnJykpXG4gICAgICAgIGJyZWFrXG4gICAgICBjYXNlICdhdCc6IHtcbiAgICAgICAgY29uc3QgcXEgPSBTdHJpbmcoZGF0YS5xcSA/PyAnJylcbiAgICAgICAgaWYgKHNlbGZVaW4gIT09ICcnICYmIHFxID09PSBzZWxmVWluKSBhdEJvdCA9IHRydWVcbiAgICAgICAgZWxzZSB0ZXh0cy5wdXNoKGBAJHtTdHJpbmcoZGF0YS5uYW1lID8/IHFxKX0gYClcbiAgICAgICAgYnJlYWtcbiAgICAgIH1cbiAgICAgIGNhc2UgJ3JlcGx5JzpcbiAgICAgICAgcmVwbHlUbyA9IFN0cmluZyhkYXRhLmlkID8/ICcnKSB8fCBudWxsXG4gICAgICAgIGJyZWFrXG4gICAgICBjYXNlICdmYWNlJzpcbiAgICAgICAgdGV4dHMucHVzaCgnW1x1ODg2OFx1NjBDNV0nKVxuICAgICAgICBicmVha1xuICAgICAgY2FzZSAnbWZhY2UnOlxuICAgICAgICB0ZXh0cy5wdXNoKCdbXHU4ODY4XHU2MEM1XHU1MzA1XScpXG4gICAgICAgIGJyZWFrXG4gICAgICBjYXNlICdpbWFnZSc6XG4gICAgICAgIHRleHRzLnB1c2goJ1tcdTU2RkVcdTcyNDddJylcbiAgICAgICAgYnJlYWtcbiAgICAgIGNhc2UgJ3JlY29yZCc6XG4gICAgICAgIHRleHRzLnB1c2goJ1tcdThCRURcdTk3RjNdJylcbiAgICAgICAgYnJlYWtcbiAgICAgIGNhc2UgJ3ZpZGVvJzpcbiAgICAgICAgdGV4dHMucHVzaCgnW1x1ODlDNlx1OTg5MV0nKVxuICAgICAgICBicmVha1xuICAgICAgY2FzZSAnZmlsZSc6XG4gICAgICAgIHRleHRzLnB1c2goYFtcdTY1ODdcdTRFRjYgJHtTdHJpbmcoZGF0YS5uYW1lID8/IGRhdGEuZmlsZSA/PyAnJyl9XWApXG4gICAgICAgIGJyZWFrXG4gICAgICBjYXNlICdqc29uJzpcbiAgICAgIGNhc2UgJ3htbCc6XG4gICAgICAgIHRleHRzLnB1c2goJ1tcdTUzNjFcdTcyNDdcdTZEODhcdTYwNkZdJylcbiAgICAgICAgYnJlYWtcbiAgICAgIGNhc2UgJ3Bva2UnOlxuICAgICAgICB0ZXh0cy5wdXNoKCdbXHU2MjMzXHU0RTAwXHU2MjMzXScpXG4gICAgICAgIGJyZWFrXG4gICAgICBjYXNlICdmb3J3YXJkJzpcbiAgICAgICAgdGV4dHMucHVzaCgnW1x1NTQwOFx1NUU3Nlx1OEY2Q1x1NTNEMV0nKVxuICAgICAgICBicmVha1xuICAgICAgZGVmYXVsdDpcbiAgICAgICAgYnJlYWtcbiAgICB9XG4gIH1cblxuICAvLyBAIFx1NkJCNVx1ODFFQVx1NUUyNlx1NUMzRVx1OTY4Rlx1N0E3QVx1NjgzQ1x1RkYwQ1x1NzI0N1x1NkJCNVx1OTk5Nlx1NUMzRVx1NTNDOFx1NUUzOFx1NjcwOVx1N0E3QVx1NjgzQ1x1RkYxQVx1NTQwOFx1NUU3Nlx1NTQwRVx1NjI4QVx1OEZERVx1N0VFRFx1N0E3QVx1NjgzQ1x1NjUzNlx1NjIxMFx1NEUwMFx1NEUyQVx1RkYwQ1x1OTA3Rlx1NTE0RFx1MzAwQ0BcdTY3NEVcdTU2REIgIFx1NEUwMFx1OEQ3N1x1MzAwRFxuICBjb25zdCB0ZXh0ID0gdGV4dHNcbiAgICAuam9pbignJylcbiAgICAucmVwbGFjZSgvWyBcXHRdezIsfS9nLCAnICcpXG4gICAgLnJlcGxhY2UoL1xccytcXG4vZywgJ1xcbicpXG4gICAgLnRyaW0oKVxuICByZXR1cm4geyB0ZXh0LCBzZWdzLCBhdEJvdCwgcmVwbHlUbyB9XG59XG5cbi8qKlxuICogXHU2MjhBIE9uZUJvdCBcdTUzOUZcdTU5Q0JcdTZEODhcdTYwNkZcdTVGNTJcdTRFMDBcdTUzMTZcdTYyMTAgZmVlZCBcdThCQjBcdTVGNTVcdTMwMDJcbiAqIFx1NUI5RVx1NjVGNlx1NEU4Qlx1NEVGNlx1NEUwRVx1NTM4Nlx1NTNGMlx1NTZERVx1ODg2NVx1OTBGRFx1OEQ3MFx1OEZEOVx1NEUwMFx1NEVGRFx1RkYwQ1x1NEZERFx1OEJDMVx1NUU0Mlx1N0I0OVx1OTUyRVx1RkYwOG1pZCAvIHNlcSAvIFx1NTE4NVx1NUJCOVx1NTRDOFx1NUUwQ1x1RkYwOVx1NTNFM1x1NUY4NFx1NEUwMFx1ODFGNFx1MzAwMlxuICogQHBhcmFtIG1zZyBcdTUzOUZcdTU5Q0JcdTZEODhcdTYwNkZcdTMwMDJcbiAqIEBwYXJhbSBjaGF0SWQgXHU0RjFBXHU4QkREIGlkXHVGRjA4J2dyb3VwOjEyMycgfCAncHJpdmF0ZTo3ODknXHVGRjA5XHUzMDAyXG4gKiBAcGFyYW0gYmYgXHU1NkRFXHU4ODY1XHU1MzlGXHU1NkUwXHVGRjFCXHU1QjlFXHU2NUY2XHU2RDg4XHU2MDZGXHU0RjIwIG51bGxcdTMwMDJcbiAqIEBwYXJhbSBvcHRpb25zLnNlbGZVaW4gXHU2NzNBXHU1NjY4XHU0RUJBIFFRIFx1NTNGN1x1RkYwQ1x1NzUyOFx1Njc2NVx1NTIyNFx1NUI5QSBhdEJvdFx1MzAwMlxuICogQHJldHVybnMgZmVlZCBcdThCQjBcdTVGNTVcdTMwMDJcbiAqL1xuZXhwb3J0IGZ1bmN0aW9uIHRvRmVlZFJlY29yZChcbiAgbXNnOiBIaXN0b3J5TXNnLFxuICBjaGF0SWQ6IHN0cmluZyxcbiAgYmY6IEZlZWRSZWNvcmRbJ2JmJ10sXG4gIG9wdGlvbnM6IE5vcm1hbGl6ZU9wdGlvbnMgPSB7fSxcbik6IEZlZWRSZWNvcmQge1xuICBjb25zdCBzZW5kZXIgPSBtc2cuc2VuZGVyID8/IHt9XG4gIGNvbnN0IHVpZCA9IFN0cmluZyhzZW5kZXIudXNlcl9pZCA/PyBtc2cudXNlcl9pZCA/PyAnJylcbiAgY29uc3QgbWVzc2FnZUlkID0gbXNnLm1lc3NhZ2VfaWQgPz8gbXNnLnJlYWxfaWRcbiAgY29uc3Qgbm9ybWFsaXplZCA9IG5vcm1hbGl6ZU1lc3NhZ2UobXNnLm1lc3NhZ2UgPz8gbXNnLnJhd19tZXNzYWdlLCBvcHRpb25zLnNlbGZVaW4gPz8gJycpXG5cbiAgcmV0dXJuIHtcbiAgICB2OiAxLFxuICAgIGNoYXRJZCxcbiAgICBraW5kOiBjaGF0SWQuc3RhcnRzV2l0aCgnZ3JvdXA6JykgPyAnZ3JvdXAnIDogJ3ByaXZhdGUnLFxuICAgIG1pZDogbWVzc2FnZUlkID09PSB1bmRlZmluZWQgfHwgbWVzc2FnZUlkID09PSBudWxsIHx8IG1lc3NhZ2VJZCA9PT0gJycgPyBudWxsIDogU3RyaW5nKG1lc3NhZ2VJZCksXG4gICAgc2VxOiBudW1iZXJPck51bGwobXNnLm1lc3NhZ2Vfc2VxKSxcbiAgICBhdDogdG9NaWxsaXMobXNnLnRpbWUpLFxuICAgIHVpZCxcbiAgICBuaWNrOiBTdHJpbmcoc2VuZGVyLmNhcmQgfHwgc2VuZGVyLm5pY2tuYW1lIHx8IHVpZCksXG4gICAgcm9sZTogU3RyaW5nKHNlbmRlci5yb2xlID8/ICcnKSxcbiAgICB0ZXh0OiBub3JtYWxpemVkLnRleHQsXG4gICAgc2Vnczogbm9ybWFsaXplZC5zZWdzLFxuICAgIGF0Qm90OiBub3JtYWxpemVkLmF0Qm90LFxuICAgIHJlcGx5VG86IG5vcm1hbGl6ZWQucmVwbHlUbyxcbiAgICByZWNhbGxlZDogZmFsc2UsXG4gICAgc3JjOiBiZiA9PT0gbnVsbCA/ICdsaXZlJyA6ICdiYWNrZmlsbCcsXG4gICAgYmYsXG4gIH1cbn1cblxuLyoqXG4gKiBcdTRFQ0VcdTdGNTFcdTUxNzNcdTU0Q0RcdTVFOTRcdTkxQ0NcdTUzRDZcdTUxRkFcdTZEODhcdTYwNkZcdTY1NzBcdTdFQzRcdUZGMDhcdTUxN0NcdTVCQjkgZGF0YS5tZXNzYWdlcyBcdTRFMEVcdTk4NzZcdTVDNDIgbWVzc2FnZXMgXHU0RTI0XHU3OUNEXHU1MzA1XHU2Q0Q1XHVGRjA5XHUzMDAyXG4gKiBAcGFyYW0ganNvbiBcdTdGNTFcdTUxNzNcdTU0Q0RcdTVFOTRcdTMwMDJcbiAqIEByZXR1cm5zIFx1NkQ4OFx1NjA2Rlx1NjU3MFx1N0VDNFx1RkYwOFx1OTc1RVx1NUJGOVx1OEM2MVx1Njc2MVx1NzZFRVx1NzZGNFx1NjNBNVx1NEUyMlx1NUYwM1x1RkYwOVx1MzAwMlxuICovXG5mdW5jdGlvbiBtZXNzYWdlc09mKGpzb246IFJlY29yZDxzdHJpbmcsIHVua25vd24+KTogSGlzdG9yeU1zZ1tdIHtcbiAgY29uc3QgZGF0YSA9IGpzb24uZGF0YSAmJiB0eXBlb2YganNvbi5kYXRhID09PSAnb2JqZWN0JyA/IChqc29uLmRhdGEgYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj4pIDoge31cbiAgY29uc3QgbGlzdCA9IGRhdGEubWVzc2FnZXMgPz8ganNvbi5tZXNzYWdlc1xuICByZXR1cm4gQXJyYXkuaXNBcnJheShsaXN0KSA/IGxpc3QuZmlsdGVyKChpdGVtKTogaXRlbSBpcyBIaXN0b3J5TXNnID0+IEJvb2xlYW4oaXRlbSkgJiYgdHlwZW9mIGl0ZW0gPT09ICdvYmplY3QnKSA6IFtdXG59XG5cbi8qKlxuICogXHU2MkM5XHU0RTAwXHU5ODc1XHU1Mzg2XHU1M0YyXHU2RDg4XHU2MDZGXHVGRjA4XHU3RkE0IC8gXHU3OUMxXHU4MDRBXHU1MTcxXHU3NTI4XHVGRjA5XHUzMDAyXG4gKiBAcGFyYW0gZW5kcG9pbnQgXHU3RjUxXHU1MTczXHU1NzMwXHU1NzQwXHUzMDAyXG4gKiBAcGFyYW0gYWN0aW9uIFx1NTJBOFx1NEY1Q1x1NTQwRFx1MzAwMlxuICogQHBhcmFtIGlkRmllbGQgXHU0RjFBXHU4QkREIGlkIFx1NzY4NFx1NUI1N1x1NkJCNVx1NTQwRFx1RkYwOGdyb3VwX2lkIC8gdXNlcl9pZFx1RkYwOVx1MzAwMlxuICogQHBhcmFtIGlkIFx1NEYxQVx1OEJERFx1NTNGN1x1MzAwMlxuICogQHBhcmFtIG9wdHMgXHU3RkZCXHU5ODc1XHU0RTBFXHU4RDg1XHU2NUY2XHU1M0MyXHU2NTcwXHUzMDAyXG4gKiBAcmV0dXJucyBcdTUzOUZcdTU5Q0JcdTZEODhcdTYwNkZcdTY1NzBcdTdFQzRcdUZGMUJcdTU5MzFcdThEMjVcdTYyOUJcdTk1MTlcdUZGMDhcdTk1MTlcdThCRUZcdTRGRTFcdTYwNkZcdTU0MkJcdTUzOUZcdTU2RTBcdUZGMDlcdUZGMENcdTRFMERcdTkxQ0RcdThCRDVcdTMwMDJcbiAqL1xuYXN5bmMgZnVuY3Rpb24gZmV0Y2hIaXN0b3J5KFxuICBlbmRwb2ludDogT25lQm90RW5kcG9pbnQsXG4gIGFjdGlvbjogc3RyaW5nLFxuICBpZEZpZWxkOiAnZ3JvdXBfaWQnIHwgJ3VzZXJfaWQnLFxuICBpZDogc3RyaW5nLFxuICBvcHRzOiBIaXN0b3J5T3B0aW9ucyxcbik6IFByb21pc2U8SGlzdG9yeU1zZ1tdPiB7XG4gIGlmICghZW5kcG9pbnQuaHR0cFVybCkgdGhyb3cgbmV3IEVycm9yKCdcdTZDQTFcdTY3MDkgT25lQm90IEhUVFAgXHU1NzMwXHU1NzQwXHVGRjFBXHU4QkY3XHU1MTQ4XHU1NzI4IFNub3dMdW1hIFx1NjNBN1x1NTIzNlx1NTNGMFx1OTFDQ1x1NUYwMFx1NEUwMFx1NEUyQSBIVFRQIFx1NjcwRFx1NTJBMScpXG4gIGNvbnN0IG51bWVyaWMgPSBOdW1iZXIoU3RyaW5nKGlkIHx8ICcnKS50cmltKCkpXG4gIGlmICghTnVtYmVyLmlzSW50ZWdlcihudW1lcmljKSB8fCBudW1lcmljIDw9IDApIHRocm93IG5ldyBFcnJvcihgJHtpZEZpZWxkfSBcdTRFMERcdTU0MDhcdTZDRDVcdUZGMUEke2lkfWApXG5cbiAgY29uc3QgcGF5bG9hZDogUmVjb3JkPHN0cmluZywgdW5rbm93bj4gPSB7IFtpZEZpZWxkXTogbnVtZXJpYywgY291bnQ6IG9wdHMuY291bnQgPz8gNTAgfVxuICBpZiAob3B0cy5zZXEgIT09IHVuZGVmaW5lZCkgcGF5bG9hZC5tZXNzYWdlX3NlcSA9IG9wdHMuc2VxXG5cbiAgbGV0IGpzb246IFJlY29yZDxzdHJpbmcsIHVua25vd24+XG4gIHRyeSB7XG4gICAganNvbiA9IGF3YWl0IGNhbGxBY3Rpb24oZW5kcG9pbnQsIGFjdGlvbiwgcGF5bG9hZCwgb3B0cy50aW1lb3V0TXMgPz8gODAwMClcbiAgfSBjYXRjaCAoZXJyb3IpIHtcbiAgICB0aHJvdyBuZXcgRXJyb3IoYCR7YWN0aW9ufSBcdThCRjdcdTZDNDJcdTU5MzFcdThEMjVcdUZGMUEke2Vycm9yRGV0YWlsKGVycm9yKX1gKVxuICB9XG4gIGlmICghKGpzb24uc3RhdHVzID09PSAnb2snIHx8IGpzb24ucmV0Y29kZSA9PT0gMCkpIHRocm93IG5ldyBFcnJvcihgJHthY3Rpb259IFx1NTkzMVx1OEQyNVx1RkYxQSR7ZmFpbFRleHQoanNvbil9YClcbiAgcmV0dXJuIG1lc3NhZ2VzT2YoanNvbilcbn1cblxuLyoqXG4gKiBcdTYyQzlcdTdGQTRcdTgwNEFcdTUzODZcdTUzRjJcdTMwMDJcbiAqIEBwYXJhbSBlbmRwb2ludCBcdTdGNTFcdTUxNzNcdTU3MzBcdTU3NDBcdTMwMDJcbiAqIEBwYXJhbSBncm91cElkIFx1N0ZBNFx1NTNGN1x1MzAwMlxuICogQHBhcmFtIG9wdHMgXHU3RkZCXHU5ODc1XHU0RTBFXHU4RDg1XHU2NUY2XHU1M0MyXHU2NTcwXHUzMDAyXG4gKiBAcmV0dXJucyBcdTUzOUZcdTU5Q0JcdTZEODhcdTYwNkZcdTY1NzBcdTdFQzRcdUZGMDhcdTdGNTFcdTUxNzNcdTdFRDlcdTc2ODRcdTk4N0FcdTVFOEZcdUZGMENcdTkwMUFcdTVFMzhcdTYzMDlcdTY1RjZcdTk1RjRcdTUzNDdcdTVFOEZcdUZGMDlcdTMwMDJcbiAqL1xuZXhwb3J0IGFzeW5jIGZ1bmN0aW9uIGZldGNoR3JvdXBIaXN0b3J5KFxuICBlbmRwb2ludDogT25lQm90RW5kcG9pbnQsXG4gIGdyb3VwSWQ6IHN0cmluZyxcbiAgb3B0czogSGlzdG9yeU9wdGlvbnMgPSB7fSxcbik6IFByb21pc2U8SGlzdG9yeU1zZ1tdPiB7XG4gIHJldHVybiBmZXRjaEhpc3RvcnkoZW5kcG9pbnQsICdnZXRfZ3JvdXBfbXNnX2hpc3RvcnknLCAnZ3JvdXBfaWQnLCBncm91cElkLCBvcHRzKVxufVxuXG4vKipcbiAqIFx1NjJDOVx1NzlDMVx1ODA0QVx1NTM4Nlx1NTNGMlx1MzAwMlxuICogQHBhcmFtIGVuZHBvaW50IFx1N0Y1MVx1NTE3M1x1NTczMFx1NTc0MFx1MzAwMlxuICogQHBhcmFtIHVzZXJJZCBcdTVCRjlcdTY1QjkgUVEgXHU1M0Y3XHUzMDAyXG4gKiBAcGFyYW0gb3B0cyBcdTdGRkJcdTk4NzVcdTRFMEVcdThEODVcdTY1RjZcdTUzQzJcdTY1NzBcdTMwMDJcbiAqIEByZXR1cm5zIFx1NTM5Rlx1NTlDQlx1NkQ4OFx1NjA2Rlx1NjU3MFx1N0VDNFx1MzAwMlxuICovXG5leHBvcnQgYXN5bmMgZnVuY3Rpb24gZmV0Y2hGcmllbmRIaXN0b3J5KFxuICBlbmRwb2ludDogT25lQm90RW5kcG9pbnQsXG4gIHVzZXJJZDogc3RyaW5nLFxuICBvcHRzOiBIaXN0b3J5T3B0aW9ucyA9IHt9LFxuKTogUHJvbWlzZTxIaXN0b3J5TXNnW10+IHtcbiAgcmV0dXJuIGZldGNoSGlzdG9yeShlbmRwb2ludCwgJ2dldF9mcmllbmRfbXNnX2hpc3RvcnknLCAndXNlcl9pZCcsIHVzZXJJZCwgb3B0cylcbn1cbiIsICIvLyBMdW1hIFx1MDBCNyBcdTRGMUFcdThCRERcdThCRkJcdTUxOTlcdTY3NDNcdTk2NTBcdUZGMDhcdTY3MkNcdTVDNDJcdTRFMERcdTRGOURcdThENTZcdTRFRkJcdTRGNTUgRFNIIC8gT25lQm90IFx1NEVFM1x1NzgwMVx1RkYwOVxuLy9cbi8vIFx1OEJCRVx1OEJBMVx1ODlDMVx1MzAwQVFRIFx1NkQ4OFx1NjA2Rlx1NjNBNVx1NjUzNlx1NEUwRVx1NUI1OFx1NTBBOFx1NjczQVx1NTIzNlx1MzAwQlx1MDBBN1x1NEU4Q1x1RkYxQVx1NkJDRlx1NEUyQVx1NEYxQVx1OEJERFx1NEUyNFx1NEUyQVx1NzJFQ1x1N0FDQlx1NUYwMFx1NTE3M1x1RkYwQ1xuLy8gICBcdThCRkJcdTY3NDNcdTk2NTAgPSBcdTUxNDFcdThCQjhcdTYzQTVcdTY1MzZcdTMwMDFcdTVCNThcdTUwQThcdTMwMDFcdTZEODhcdThEMzlcdThCRTVcdTRGMUFcdThCRERcdTc2ODRcdTZEODhcdTYwNkZcdUZGMDhcdTRFOEJcdTRFRjZcdTUxNjVcdTUzRTNcdTdCMkNcdTRFMDBcdTkwNTNcdTk1RjhcdUZGMENcdTdCQTFcdTUyMzBcdTg0M0RcdTc2RDhcdUZGMDlcdUZGMUJcbi8vICAgXHU1MTk5XHU2NzQzXHU5NjUwID0gXHU1MTQxXHU4QkI4XHU1NDExXHU4QkU1XHU0RjFBXHU4QkREXHU1M0QxXHU5MDAxXHU0RUZCXHU0RjU1XHU1MTg1XHU1QkI5XHVGRjA4XHU2Mjk1XHU5MDEyXHU1QzQyXHU1NTJGXHU0RTAwXHU1MUZBXHU1M0UzXHU2OEMwXHU2N0U1XHVGRjA5XHUzMDAyXG4vL1xuLy8gXHU0RTA5XHU2NzYxXHU3ODZDXHU4OUM0XHU1MjE5XHVGRjFBXG4vLyAgIDEuIFx1NEUzQlx1NEVCQVx1NzlDMVx1ODA0QVx1NjA1Mlx1NEUzQVx1OEJGQiArIFx1NTE5OVx1RkYwQ1x1NzUzMVx1NEVFM1x1NzgwMVx1NzdFRFx1OERFRlx1NEZERFx1OEJDMVx1RkYwQ1x1NEUwRFx1NTE5OVx1OEZEQiBhY2Nlc3MuanNvblx1RkYwOFx1OTY5MFx1NzlDMVx1OTc2Mlx1NjcwMFx1NUMwRlx1RkYwOVx1RkYxQlxuLy8gICAyLiBcdTY3NDNcdTk2NTBcdTRFMDBcdTVGOEJcdTY3RTVcdTUxODVcdTVCNThcdTcwRURcdTg4NjhcdUZGMENcdTZCQ0ZcdTZCMjFcdTczQjBcdTY3RTVcdTVGNTNcdTRFMEJcdTUwM0NcdUZGMENcdTRFMERcdTdGMTNcdTVCNThcdTUyMjRcdTVCOUFcdTdFRDNcdTY3OUNcdUZGMDhcdTY0QTRcdTk1MDBcdTdBQ0JcdTUzNzNcdTc1MUZcdTY1NDhcdUZGMDlcdUZGMUJcbi8vICAgMy4gXHU1M0VBXHU2NzA5IGZhbHNlIFx1MjE5MiB0cnVlIC8gdHJ1ZSBcdTIxOTIgZmFsc2UgXHU2MjREXHU3Qjk3XHU1M0Q4XHU2NkY0XHVGRjBDXHU5MUNEXHU1OTBEXHU2Mzg4XHU0RTg4XHU0RTBEXHU5MUNEXHU1MTk5XHU2NTg3XHU0RUY2XHUzMDAyXG5cbmltcG9ydCB7IGV4aXN0c1N5bmMgfSBmcm9tICdub2RlOmZzJ1xuaW1wb3J0IHsgam9pbiB9IGZyb20gJ25vZGU6cGF0aCdcblxuaW1wb3J0IHR5cGUgeyBMb2dTaW5rIH0gZnJvbSAnLi4vbG9nZ2VyLmpzJ1xuaW1wb3J0IHsgZGF0YURpciBhcyBsdW1hRGF0YURpciwgcmVhZEpzb24sIHdyaXRlSnNvbiB9IGZyb20gJy4uL3N0b3JlLmpzJ1xuXG4vKiogXHU0RTAwXHU0RTJBXHU0RjFBXHU4QkREXHU3Njg0XHU2NzQzXHU5NjUwXHU4QkIwXHU1RjU1XHVGRjA4YWNjZXNzLmpzb24gXHU3Njg0XHU0RTAwXHU2ODNDXHVGRjA5XHUzMDAyICovXG5leHBvcnQgaW50ZXJmYWNlIENoYXRQZXJtcyB7XG4gIC8qKiBcdThCRkJcdTY3NDNcdTk2NTBcdUZGMUFcdTUxNDFcdThCQjhcdTYzQTVcdTY1MzZcdTMwMDFcdTVCNThcdTUwQThcdTMwMDFcdTZEODhcdThEMzlcdThCRTVcdTRGMUFcdThCRERcdTc2ODRcdTZEODhcdTYwNkZcdTMwMDIgKi9cbiAgcmVhZDogYm9vbGVhblxuICAvKiogXHU1MTk5XHU2NzQzXHU5NjUwXHVGRjFBXHU1MTQxXHU4QkI4XHU1NDExXHU4QkU1XHU0RjFBXHU4QkREXHU1M0QxXHU5MDAxXHU0RUZCXHU0RjU1XHU1MTg1XHU1QkI5XHUzMDAyICovXG4gIHdyaXRlOiBib29sZWFuXG4gIC8qKiBcdThCRkJcdTY3NDNcdTk2NTBcdTYzODhcdTRFODhcdTY1RjZcdTUyM0JcdUZGMDhtc1x1RkYwOVx1RkYwQ1x1NTM4Nlx1NTNGMlx1NTZERVx1ODg2NVx1NzY4NFx1OEQ3N1x1NzBCOVx1NTIyNFx1NUI5QVx1NzUyOFx1RkYxQlx1NEVDRVx1NjcyQVx1NjM4OFx1NEU4OFx1NEUzQSBudWxsXHUzMDAyICovXG4gIHJlYWRHcmFudGVkQXQ6IG51bWJlciB8IG51bGxcbiAgLyoqIFx1NTE5OVx1Njc0M1x1OTY1MFx1NjM4OFx1NEU4OFx1NjVGNlx1NTIzQlx1RkYwOG1zXHVGRjA5XHUzMDAyICovXG4gIHdyaXRlR3JhbnRlZEF0OiBudW1iZXIgfCBudWxsXG4gIC8qKiBcdThCRkJcdTY3NDNcdTk2NTBcdTY0QTRcdTk1MDBcdTY1RjZcdTUyM0JcdUZGMDhtc1x1RkYwOVx1RkYwQ1x1NzUyOFx1Njc2NVx1ODlFM1x1OTFDQVx1MzAwQ1x1OEZEOVx1NkJCNVx1NjVGNlx1OTVGNFx1NEUzQVx1NEVDMFx1NEU0OFx1NkNBMVx1NjcwOVx1OEJFNVx1NEYxQVx1OEJERFx1NzY4NFx1NkQ4OFx1NjA2Rlx1MzAwRFx1MzAwMiAqL1xuICByZXZva2VkUmVhZEF0OiBudW1iZXIgfCBudWxsXG4gIC8qKiBcdTUxOTlcdTY3NDNcdTk2NTBcdTY0QTRcdTk1MDBcdTY1RjZcdTUyM0JcdUZGMDhtc1x1RkYwOVx1MzAwMiAqL1xuICByZXZva2VkV3JpdGVBdDogbnVtYmVyIHwgbnVsbFxufVxuXG4vKiogXHU2NzQzXHU5NjUwXHU1MUZBXHU1M0UzXHVGRjFBXHU0RThCXHU0RUY2XHU1MTY1XHU1M0UzXHU0RTBFXHU2Mjk1XHU5MDEyXHU1QzQyXHU1M0VBXHU3NTI4XHU4RkQ5XHU1MUUwXHU0RTJBXHU2NUI5XHU2Q0Q1XHVGRjBDXHU0RTBEXHU3OEIwXHU1QjU4XHU1MEE4XHU3RUM2XHU4MjgyXHUzMDAyICovXG5leHBvcnQgaW50ZXJmYWNlIEFjY2Vzc1N0b3JlIHtcbiAgLyoqIFx1OEJFNVx1NEYxQVx1OEJERFx1NzNCMFx1NTcyOFx1ODBGRFx1NEUwRFx1ODBGRFx1OEJGQlx1RkYwOFx1NEUzQlx1NEVCQVx1NzlDMVx1ODA0QVx1NjA1Mlx1NEUzQSB0cnVlXHVGRjA5XHUzMDAyICovXG4gIGNhblJlYWQoY2hhdElkOiBzdHJpbmcpOiBib29sZWFuXG4gIC8qKiBcdThCRTVcdTRGMUFcdThCRERcdTczQjBcdTU3MjhcdTgwRkRcdTRFMERcdTgwRkRcdTUxOTlcdUZGMDhcdTRFM0JcdTRFQkFcdTc5QzFcdTgwNEFcdTYwNTJcdTRFM0EgdHJ1ZVx1RkYwOVx1MzAwMiAqL1xuICBjYW5Xcml0ZShjaGF0SWQ6IHN0cmluZyk6IGJvb2xlYW5cbiAgLyoqIFx1NjM4OFx1NEU4OFx1OEJGQlx1Njc0M1x1OTY1MFx1RkYxQlx1OEZENFx1NTZERVx1NjYyRlx1NTQyNlx1NzcxRlx1NzY4NFx1NTNEMVx1NzUxRlx1NEU4NiBmYWxzZSBcdTIxOTIgdHJ1ZVx1RkYwOFx1NTZERVx1ODg2NVx1OTYxRlx1NTIxN1x1OTc2MFx1NUI4M1x1ODlFNlx1NTNEMVx1RkYwOVx1MzAwMiAqL1xuICBncmFudFJlYWQoY2hhdElkOiBzdHJpbmcpOiB7IGNoYW5nZWQ6IGJvb2xlYW4gfVxuICAvKiogXHU2NEE0XHU5NTAwXHU4QkZCXHU2NzQzXHU5NjUwXHVGRjA4XHU1REYyXHU1QjU4XHU2NTcwXHU2MzZFXHU0RkREXHU3NTU5XHVGRjBDXHU1M0VBXHU2NjJGXHU1MDVDXHU2QjYyXHU2M0E1XHU2NTM2XHU0RTBFXHU2RDg4XHU4RDM5XHVGRjA5XHUzMDAyICovXG4gIHJldm9rZVJlYWQoY2hhdElkOiBzdHJpbmcpOiB7IGNoYW5nZWQ6IGJvb2xlYW4gfVxuICAvKiogXHU2Mzg4XHU0RTg4XHU1MTk5XHU2NzQzXHU5NjUwXHUzMDAyICovXG4gIGdyYW50V3JpdGUoY2hhdElkOiBzdHJpbmcpOiB7IGNoYW5nZWQ6IGJvb2xlYW4gfVxuICAvKiogXHU2NEE0XHU5NTAwXHU1MTk5XHU2NzQzXHU5NjUwXHVGRjA4XHU3QUNCXHU1MzczXHU3NTFGXHU2NTQ4XHVGRjBDXHU2Mjk1XHU5MDEyXHU1QzQyXHU0RTBCXHU2QjIxXHU2OEMwXHU2N0U1XHU1QzMxXHU2MkQyXHVGRjA5XHUzMDAyICovXG4gIHJldm9rZVdyaXRlKGNoYXRJZDogc3RyaW5nKTogeyBjaGFuZ2VkOiBib29sZWFuIH1cbiAgLyoqIFx1NTIxN1x1NTFGQVx1NjI0MFx1NjcwOVx1ODQzRFx1OEZDN1x1NzZEOFx1NzY4NFx1NEYxQVx1OEJERFx1Njc0M1x1OTY1MFx1RkYwOFx1NEUwRFx1NTQyQlx1NEUzQlx1NEVCQVx1NzlDMVx1ODA0QVx1RkYwOVx1RkYwQ1x1NjMwOSBjaGF0SWQgXHU2MzkyXHU1RThGXHUzMDAyICovXG4gIGxpc3QoKTogQXJyYXk8eyBjaGF0SWQ6IHN0cmluZyB9ICYgQ2hhdFBlcm1zPlxuICAvKiogXHU0RTNCXHU0RUJBXHU3OUMxXHU4MDRBXHU3Njg0XHU0RjFBXHU4QkREIGlkXHVGRjA4XHU1RjYyXHU1OTgyIHByaXZhdGU6MTAwMDFcdUZGMDlcdUZGMUJcdTZDQTFcdTkxNERcdTRFM0JcdTRFQkFcdTUzRjdcdTY1RjZcdTRFM0FcdTdBN0FcdTRFMzJcdTMwMDIgKi9cbiAgb3duZXJDaGF0SWQoKTogc3RyaW5nXG59XG5cbi8qKiBcdTUyMUJcdTVFRkFcdTY3NDNcdTk2NTBcdTg4NjhcdTYyNDBcdTk3MDBcdTc2ODRcdTRGOURcdThENTZcdTMwMDIgKi9cbmV4cG9ydCBpbnRlcmZhY2UgQWNjZXNzT3B0aW9ucyB7XG4gIC8qKiBcdTY1NzBcdTYzNkVcdTc2RUVcdTVGNTVcdUZGMUJcdTRFMERcdTRGMjBcdTUyMTlcdTc1Mjggc3RvcmUudHMgXHU3Njg0IGRhdGFEaXIoKVx1RkYwOFx1NTNENyBMVU1BX0RBVEFfRElSIFx1NUY3MVx1NTRDRFx1RkYwOVx1MzAwMiAqL1xuICBkYXRhRGlyPzogc3RyaW5nXG4gIC8qKiBcdTRFM0JcdTRFQkEgUVEgXHU1M0Y3XHVGRjA4XHU2NzY1XHU4MUVBXHU5MTREXHU3RjZFXHVGRjA5XHVGRjFCXHU0RTNBXHU3QTdBXHU2NUY2XHU0RTBEXHU1MDVBXHUzMDBDXHU0RTNCXHU0RUJBXHU3OUMxXHU4MDRBXHU2MDUyXHU4QkZCXHU1MTk5XHUzMDBEXHU3N0VEXHU4REVGXHUzMDAyICovXG4gIG93bmVyVWluOiBzdHJpbmdcbiAgLyoqIFx1NTNENlx1NUY1M1x1NTI0RFx1NjVGNlx1NTIzQlx1RkYwQ1x1OUVEOFx1OEJBNCBEYXRlLm5vd1x1RkYxQlx1NkQ0Qlx1OEJENVx1NkNFOFx1NTE2NVx1NTA0N1x1NjVGNlx1OTQ5Rlx1MzAwMiAqL1xuICBub3c/OiAoKSA9PiBudW1iZXJcbiAgLyoqIFx1NjVFNVx1NUZEN1x1NTFGQVx1NTNFM1x1RkYxQmFjY2Vzcy5qc29uIFx1NTc0Rlx1NjM4OVx1NjVGNlx1NTcyOFx1OEZEOVx1OTFDQ1x1NTQ0QVx1OEI2Nlx1MzAwMiAqL1xuICBsb2c/OiBMb2dTaW5rXG59XG5cbi8qKiBcdTY1ODdcdTRFRjZcdTU0MERcdUZGMUFcdTY3NDNcdTk2NTBcdTg0M0RcdTU3MjhcdTY1NzBcdTYzNkVcdTc2RUVcdTVGNTVcdTRFMEJcdTc2ODQgYWNjZXNzLmpzb25cdTMwMDIgKi9cbmNvbnN0IEFDQ0VTU19GSUxFID0gJ2FjY2Vzcy5qc29uJ1xuXG4vKiogXHU2NTg3XHU0RUY2XHU1MTg1XHU1QkI5XHU1RjYyXHU3MkI2XHVGRjFBXHU1M0VBXHU2NzA5IGNoYXRzIFx1NEUwMFx1NUM0Mlx1RkYwQ2lkIFx1NUY2Mlx1NTk4MiAnZ3JvdXA6MTIzJyAvICdwcml2YXRlOjc4OSdcdTMwMDIgKi9cbmludGVyZmFjZSBBY2Nlc3NGaWxlIHtcbiAgY2hhdHM6IFJlY29yZDxzdHJpbmcsIHVua25vd24+XG59XG5cbi8qKlxuICogXHU5MDIwXHU0RTAwXHU0RUZEXHU3QTdBXHU2NzQzXHU5NjUwXHVGRjFBXHU4QkZCXHU1MTk5XHU5MEZEXHU1MTczXHUzMDAxXHU1NkRCXHU0RTJBXHU2NUY2XHU1MjNCXHU5MEZEXHU3QTdBXHUzMDAyXG4gKiBAcmV0dXJucyBcdTY1QjBcdTc2ODRcdTY3NDNcdTk2NTBcdTVCRjlcdThDNjFcdUZGMDhcdTZCQ0ZcdTZCMjFcdThDMDNcdTc1MjhcdTkwRkRcdTY2MkZcdTY1QjBcdTVCOUVcdTRGOEJcdUZGMENcdTkwN0ZcdTUxNERcdTUxNzFcdTRFQUJcdTVGMTVcdTc1MjhcdUZGMDlcdTMwMDJcbiAqL1xuZnVuY3Rpb24gZW1wdHlQZXJtcygpOiBDaGF0UGVybXMge1xuICByZXR1cm4ge1xuICAgIHJlYWQ6IGZhbHNlLFxuICAgIHdyaXRlOiBmYWxzZSxcbiAgICByZWFkR3JhbnRlZEF0OiBudWxsLFxuICAgIHdyaXRlR3JhbnRlZEF0OiBudWxsLFxuICAgIHJldm9rZWRSZWFkQXQ6IG51bGwsXG4gICAgcmV2b2tlZFdyaXRlQXQ6IG51bGwsXG4gIH1cbn1cblxuLyoqXG4gKiBcdTYyOEFcdTY3MkFcdTc3RTVcdTUwM0NcdTY1MzZcdTdBODRcdTYyMTBcdTZCRUJcdTc5RDJcdTY1RjZcdTk1RjRcdTYyMzNcdUZGMDhcdTUzRUFcdThCQTRcdTY3MDlcdTk2NTBcdTY1NzBcdTVCNTdcdUZGMENcdTUxNzZcdTRGNTlcdTVGNTMgbnVsbFx1RkYwOVx1MzAwMlxuICogQHBhcmFtIHZhbHVlIFx1NjU4N1x1NEVGNlx1OTFDQ1x1OEJGQlx1NTIzMFx1NzY4NFx1NTM5Rlx1NTlDQlx1NTAzQ1x1MzAwMlxuICogQHJldHVybnMgXHU1M0VGXHU3NTI4XHU3Njg0XHU2NUY2XHU5NUY0XHU2MjMzXHU2MjE2IG51bGxcdTMwMDJcbiAqL1xuZnVuY3Rpb24gYXNUaW1lKHZhbHVlOiB1bmtub3duKTogbnVtYmVyIHwgbnVsbCB7XG4gIHJldHVybiB0eXBlb2YgdmFsdWUgPT09ICdudW1iZXInICYmIE51bWJlci5pc0Zpbml0ZSh2YWx1ZSkgPyB2YWx1ZSA6IG51bGxcbn1cblxuLyoqXG4gKiBcdTYyOEFcdTY1ODdcdTRFRjZcdTkxQ0NcdTc2ODRcdTRFMDBcdTY4M0NcdTY1MzZcdTdBODRcdTYyMTAgQ2hhdFBlcm1zXHVGRjBDXHU1QjU3XHU2QkI1XHU3QzdCXHU1NzhCXHU0RTBEXHU1QkY5XHU0RTAwXHU1RjhCXHU2MzA5XHU5RUQ4XHU4QkE0XHU1MDNDXHUzMDAyXG4gKiBAcGFyYW0gcmF3IGFjY2Vzcy5qc29uIFx1OTFDQ1x1NTM1NVx1NEUyQVx1NEYxQVx1OEJERFx1NzY4NFx1NTM5Rlx1NTlDQlx1NTAzQ1x1MzAwMlxuICogQHJldHVybnMgXHU2NTM2XHU3QTg0XHU1NDBFXHU3Njg0XHU2NzQzXHU5NjUwXHUzMDAyXG4gKi9cbmZ1bmN0aW9uIG5vcm1hbGl6ZVBlcm1zKHJhdzogdW5rbm93bik6IENoYXRQZXJtcyB7XG4gIGNvbnN0IHNyYyA9IChyYXcgJiYgdHlwZW9mIHJhdyA9PT0gJ29iamVjdCcgPyByYXcgOiB7fSkgYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj5cbiAgcmV0dXJuIHtcbiAgICByZWFkOiBzcmMucmVhZCA9PT0gdHJ1ZSxcbiAgICB3cml0ZTogc3JjLndyaXRlID09PSB0cnVlLFxuICAgIHJlYWRHcmFudGVkQXQ6IGFzVGltZShzcmMucmVhZEdyYW50ZWRBdCksXG4gICAgd3JpdGVHcmFudGVkQXQ6IGFzVGltZShzcmMud3JpdGVHcmFudGVkQXQpLFxuICAgIHJldm9rZWRSZWFkQXQ6IGFzVGltZShzcmMucmV2b2tlZFJlYWRBdCksXG4gICAgcmV2b2tlZFdyaXRlQXQ6IGFzVGltZShzcmMucmV2b2tlZFdyaXRlQXQpLFxuICB9XG59XG5cbi8qKlxuICogXHU1MjFCXHU1RUZBXHU2NzQzXHU5NjUwXHU4ODY4XHVGRjFBXHU1NDJGXHU1MkE4XHU2NUY2XHU4RjdEXHU1MTY1IGFjY2Vzcy5qc29uIFx1NUVGQVx1NTE4NVx1NUI1OFx1NzBFRFx1ODg2OFx1RkYwQ1x1NEU0Qlx1NTQwRVx1NkJDRlx1NkIyMVx1NTNEOFx1NjZGNFx1NTIzN1x1NzBFRFx1ODg2OCArIFx1NTM5Rlx1NUI1MFx1ODQzRFx1NzZEOFx1MzAwMlxuICogQHBhcmFtIG9wdGlvbnMgXHU4OUMxIEFjY2Vzc09wdGlvbnNcdTMwMDJcbiAqIEByZXR1cm5zIFx1Njc0M1x1OTY1MFx1NTFGQVx1NTNFM1x1MzAwMlxuICovXG5leHBvcnQgZnVuY3Rpb24gY3JlYXRlQWNjZXNzU3RvcmUob3B0aW9uczogQWNjZXNzT3B0aW9ucyk6IEFjY2Vzc1N0b3JlIHtcbiAgY29uc3QgZmlsZSA9IGpvaW4ob3B0aW9ucy5kYXRhRGlyID8/IGx1bWFEYXRhRGlyKCksIEFDQ0VTU19GSUxFKVxuICBjb25zdCBub3cgPSBvcHRpb25zLm5vdyA/PyBEYXRlLm5vd1xuICBjb25zdCBsb2cgPSBvcHRpb25zLmxvZ1xuICBjb25zdCBvd25lcklkID0gb3B0aW9ucy5vd25lclVpbiA/IGBwcml2YXRlOiR7b3B0aW9ucy5vd25lclVpbn1gIDogJydcblxuICAvKiogXHU1MTg1XHU1QjU4XHU3MEVEXHU4ODY4XHVGRjFBXHU0RThCXHU0RUY2XHU1MTY1XHU1M0UzXHU2QkNGXHU2NzYxXHU2RDg4XHU2MDZGXHU5MEZEXHU4OTgxXHU2N0U1XHVGRjBDXHU2MjQwXHU0RUU1XHU1M0VBXHU2N0U1XHU4RkQ5XHU5MUNDXHUzMDAxXHU0RTBEXHU2N0U1XHU3OEMxXHU3NkQ4XHUzMDAyICovXG4gIGNvbnN0IHRhYmxlID0gbmV3IE1hcDxzdHJpbmcsIENoYXRQZXJtcz4oKVxuXG4gIC8qKiByZWFkSnNvbiBcdTc2ODQgZmFsbGJhY2sgXHU3NTI4XHU0RTAwXHU0RTJBXHU1NkZBXHU1QjlBXHU1QkY5XHU4QzYxXHVGRjBDXHU5NzYwXHU1RjE1XHU3NTI4XHU3NkY4XHU3QjQ5XHU1MjI0XHU2NUFEXHUzMDBDXHU2NTg3XHU0RUY2XHU1NzI4XHU0RjQ2XHU4QkZCXHU0RTBEXHU1MUZBXHU2NzY1XHUzMDBEXHUzMDAyICovXG4gIGNvbnN0IGZhbGxiYWNrOiBBY2Nlc3NGaWxlID0geyBjaGF0czoge30gfVxuICBjb25zdCByYXcgPSByZWFkSnNvbjxBY2Nlc3NGaWxlPihmaWxlLCBmYWxsYmFjaylcbiAgaWYgKHJhdyA9PT0gZmFsbGJhY2sgJiYgZXhpc3RzU3luYyhmaWxlKSkge1xuICAgIGxvZz8ud2FybihgYWNjZXNzLmpzb24gXHU4QkZCXHU1M0Q2XHU1OTMxXHU4RDI1XHVGRjBDXHU1REYyXHU2MzA5XHUzMDBDXHU1MTY4XHU5MEU4XHU2NzJBXHU2Mzg4XHU2NzQzXHUzMDBEXHU1OTA0XHU3NDA2XHVGRjFBJHtmaWxlfWApXG4gIH1cbiAgY29uc3QgY2hhdHMgPSByYXcgJiYgdHlwZW9mIHJhdy5jaGF0cyA9PT0gJ29iamVjdCcgJiYgcmF3LmNoYXRzICE9PSBudWxsID8gcmF3LmNoYXRzIDoge31cbiAgZm9yIChjb25zdCBbY2hhdElkLCB2YWx1ZV0gb2YgT2JqZWN0LmVudHJpZXMoY2hhdHMpKSB0YWJsZS5zZXQoY2hhdElkLCBub3JtYWxpemVQZXJtcyh2YWx1ZSkpXG5cbiAgLyoqXG4gICAqIFx1NTIyNFx1NjVBRFx1NjYyRlx1NEUwRFx1NjYyRlx1NEUzQlx1NEVCQVx1NzlDMVx1ODA0QVx1RkYwOFx1NjA1Mlx1OEJGQlx1NTE5OVx1MzAwMVx1NEUwRFx1NTNFRlx1NTE3M1x1NzY4NFx1OTBBM1x1NEUwMFx1NjgzQ1x1RkYwOVx1MzAwMlxuICAgKiBAcGFyYW0gY2hhdElkIFx1NEYxQVx1OEJERCBpZFx1MzAwMlxuICAgKiBAcmV0dXJucyBcdTY2MkZcdTRFM0JcdTRFQkFcdTc5QzFcdTgwNEFcdThGRDRcdTU2REUgdHJ1ZVx1MzAwMlxuICAgKi9cbiAgZnVuY3Rpb24gaXNPd25lcihjaGF0SWQ6IHN0cmluZyk6IGJvb2xlYW4ge1xuICAgIHJldHVybiBvd25lcklkICE9PSAnJyAmJiBjaGF0SWQgPT09IG93bmVySWRcbiAgfVxuXG4gIC8qKlxuICAgKiBcdTUzRDZcdTRFMDBcdTY4M0NcdTY3NDNcdTk2NTBcdUZGMENcdTZDQTFcdTY3MDlcdTVDMzFcdTYzMDlcdTdBN0FcdTY3NDNcdTk2NTBcdTVFRkFcdTRFMDBcdTY4M0NcdUZGMDhcdThDMDNcdTc1MjhcdTY1QjlcdTk2OEZcdTU0MEVcdTY1MzlcdTVCNTdcdTZCQjVcdUZGMDlcdTMwMDJcbiAgICogQHBhcmFtIGNoYXRJZCBcdTRGMUFcdThCREQgaWRcdTMwMDJcbiAgICogQHJldHVybnMgXHU3MEVEXHU4ODY4XHU5MUNDXHU3Njg0XHU2NzQzXHU5NjUwXHU1QkY5XHU4QzYxXHVGRjA4XHU1M0VGXHU3NkY0XHU2M0E1XHU2NTM5XHVGRjA5XHUzMDAyXG4gICAqL1xuICBmdW5jdGlvbiBlbnN1cmUoY2hhdElkOiBzdHJpbmcpOiBDaGF0UGVybXMge1xuICAgIGNvbnN0IGV4aXN0aW5nID0gdGFibGUuZ2V0KGNoYXRJZClcbiAgICBpZiAoZXhpc3RpbmcgIT09IHVuZGVmaW5lZCkgcmV0dXJuIGV4aXN0aW5nXG4gICAgY29uc3QgZnJlc2ggPSBlbXB0eVBlcm1zKClcbiAgICB0YWJsZS5zZXQoY2hhdElkLCBmcmVzaClcbiAgICByZXR1cm4gZnJlc2hcbiAgfVxuXG4gIC8qKlxuICAgKiBcdTYyOEFcdTcwRURcdTg4NjhcdTY1NzRcdTRGNTNcdTUxOTlcdTYyMTAgYWNjZXNzLmpzb25cdUZGMDhcdTUzOUZcdTVCNTBcdTUxOTlcdUZGMUFcdTUxNDhcdTRFMzRcdTY1RjZcdTY1ODdcdTRFRjZcdTUxOERcdTY1MzlcdTU0MERcdUZGMDlcdTMwMDJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXG4gICAqL1xuICBmdW5jdGlvbiBwZXJzaXN0KCk6IHZvaWQge1xuICAgIGNvbnN0IG91dDogUmVjb3JkPHN0cmluZywgQ2hhdFBlcm1zPiA9IHt9XG4gICAgZm9yIChjb25zdCBbY2hhdElkLCBwZXJtc10gb2YgdGFibGUpIG91dFtjaGF0SWRdID0gcGVybXNcbiAgICB3cml0ZUpzb24oZmlsZSwgeyBjaGF0czogb3V0IH0pXG4gIH1cblxuICByZXR1cm4ge1xuICAgIGNhblJlYWQoY2hhdElkOiBzdHJpbmcpOiBib29sZWFuIHtcbiAgICAgIGlmIChpc093bmVyKGNoYXRJZCkpIHJldHVybiB0cnVlXG4gICAgICByZXR1cm4gdGFibGUuZ2V0KGNoYXRJZCk/LnJlYWQgPT09IHRydWVcbiAgICB9LFxuXG4gICAgY2FuV3JpdGUoY2hhdElkOiBzdHJpbmcpOiBib29sZWFuIHtcbiAgICAgIGlmIChpc093bmVyKGNoYXRJZCkpIHJldHVybiB0cnVlXG4gICAgICByZXR1cm4gdGFibGUuZ2V0KGNoYXRJZCk/LndyaXRlID09PSB0cnVlXG4gICAgfSxcblxuICAgIGdyYW50UmVhZChjaGF0SWQ6IHN0cmluZyk6IHsgY2hhbmdlZDogYm9vbGVhbiB9IHtcbiAgICAgIGlmIChpc093bmVyKGNoYXRJZCkgfHwgdGFibGUuZ2V0KGNoYXRJZCk/LnJlYWQgPT09IHRydWUpIHJldHVybiB7IGNoYW5nZWQ6IGZhbHNlIH1cbiAgICAgIGNvbnN0IHBlcm1zID0gZW5zdXJlKGNoYXRJZClcbiAgICAgIHBlcm1zLnJlYWQgPSB0cnVlXG4gICAgICBwZXJtcy5yZWFkR3JhbnRlZEF0ID0gbm93KClcbiAgICAgIHBlcm1zLnJldm9rZWRSZWFkQXQgPSBudWxsXG4gICAgICBwZXJzaXN0KClcbiAgICAgIHJldHVybiB7IGNoYW5nZWQ6IHRydWUgfVxuICAgIH0sXG5cbiAgICByZXZva2VSZWFkKGNoYXRJZDogc3RyaW5nKTogeyBjaGFuZ2VkOiBib29sZWFuIH0ge1xuICAgICAgY29uc3QgcGVybXMgPSB0YWJsZS5nZXQoY2hhdElkKVxuICAgICAgaWYgKGlzT3duZXIoY2hhdElkKSB8fCBwZXJtcz8ucmVhZCAhPT0gdHJ1ZSkgcmV0dXJuIHsgY2hhbmdlZDogZmFsc2UgfVxuICAgICAgcGVybXMucmVhZCA9IGZhbHNlXG4gICAgICBwZXJtcy5yZXZva2VkUmVhZEF0ID0gbm93KClcbiAgICAgIHBlcnNpc3QoKVxuICAgICAgcmV0dXJuIHsgY2hhbmdlZDogdHJ1ZSB9XG4gICAgfSxcblxuICAgIGdyYW50V3JpdGUoY2hhdElkOiBzdHJpbmcpOiB7IGNoYW5nZWQ6IGJvb2xlYW4gfSB7XG4gICAgICBpZiAoaXNPd25lcihjaGF0SWQpIHx8IHRhYmxlLmdldChjaGF0SWQpPy53cml0ZSA9PT0gdHJ1ZSkgcmV0dXJuIHsgY2hhbmdlZDogZmFsc2UgfVxuICAgICAgY29uc3QgcGVybXMgPSBlbnN1cmUoY2hhdElkKVxuICAgICAgcGVybXMud3JpdGUgPSB0cnVlXG4gICAgICBwZXJtcy53cml0ZUdyYW50ZWRBdCA9IG5vdygpXG4gICAgICBwZXJtcy5yZXZva2VkV3JpdGVBdCA9IG51bGxcbiAgICAgIHBlcnNpc3QoKVxuICAgICAgcmV0dXJuIHsgY2hhbmdlZDogdHJ1ZSB9XG4gICAgfSxcblxuICAgIHJldm9rZVdyaXRlKGNoYXRJZDogc3RyaW5nKTogeyBjaGFuZ2VkOiBib29sZWFuIH0ge1xuICAgICAgY29uc3QgcGVybXMgPSB0YWJsZS5nZXQoY2hhdElkKVxuICAgICAgaWYgKGlzT3duZXIoY2hhdElkKSB8fCBwZXJtcz8ud3JpdGUgIT09IHRydWUpIHJldHVybiB7IGNoYW5nZWQ6IGZhbHNlIH1cbiAgICAgIHBlcm1zLndyaXRlID0gZmFsc2VcbiAgICAgIHBlcm1zLnJldm9rZWRXcml0ZUF0ID0gbm93KClcbiAgICAgIHBlcnNpc3QoKVxuICAgICAgcmV0dXJuIHsgY2hhbmdlZDogdHJ1ZSB9XG4gICAgfSxcblxuICAgIGxpc3QoKTogQXJyYXk8eyBjaGF0SWQ6IHN0cmluZyB9ICYgQ2hhdFBlcm1zPiB7XG4gICAgICByZXR1cm4gWy4uLnRhYmxlLmVudHJpZXMoKV1cbiAgICAgICAgLmZpbHRlcigoW2NoYXRJZF0pID0+IGNoYXRJZCAhPT0gb3duZXJJZClcbiAgICAgICAgLm1hcCgoW2NoYXRJZCwgcGVybXNdKSA9PiAoeyBjaGF0SWQsIC4uLnBlcm1zIH0pKVxuICAgICAgICAuc29ydCgoYSwgYikgPT4gKGEuY2hhdElkIDwgYi5jaGF0SWQgPyAtMSA6IGEuY2hhdElkID4gYi5jaGF0SWQgPyAxIDogMCkpXG4gICAgfSxcblxuICAgIG93bmVyQ2hhdElkKCk6IHN0cmluZyB7XG4gICAgICByZXR1cm4gb3duZXJJZFxuICAgIH0sXG4gIH1cbn1cbiIsICIvLyBMdW1hIFx1MDBCNyBcdTY1NEZcdTYxMUZcdTUyQThcdTRGNUNcdTc1NTlcdTc1RDVcdUZGMDhcdTY3MkNcdTVDNDJcdTRFMERcdTRGOURcdThENTYgRFNIIC8gT25lQm90XHVGRjA5XG4vL1xuLy8gXHU1M0VBXHU4QkIwXHUzMDBDXHU1MjIwXHU0RTg2XHU0RUMwXHU0RTQ4XHU0RTFDXHU4OTdGXHUzMDBEXHU4RkQ5XHU3QzdCXHU0RTBEXHU1M0VGXHU2MDYyXHU1OTBEXHU3Njg0XHU1MkE4XHU0RjVDXHVGRjBDXHU4NDNEXHU1NzI4IDxkYXRhRGlyPi9hdWRpdC5qc29ubFx1RkYxQVxuLy8gICAtIFx1NEUwMFx1NkIyMVx1NTJBOFx1NEY1Q1x1NEUwMFx1ODg0QyBKU09OXHVGRjBDYXBwZW5kLW9ubHlcdUZGMENcdTRFMERcdTUwNUFcdThGNkVcdThGNkNcdUZGMUJcbi8vICAgLSBcdTUxOTlcdTUxNjVcdTUyNERcdTdFREZcdTRFMDBcdThGQzcgcmVkYWN0XHVGRjBDXHU5MDdGXHU1MTREXHU1MkE4XHU0RjVDXHU2M0NGXHU4RkYwXHU5MUNDXHU2REY3XHU4RkRCIHRva2VuIC8gXHU1QkM2XHU3ODAxXHVGRjFCXG4vLyAgIC0gXHU1MjREXHU3QUVGXHU0RThDXHU2QjIxXHU3ODZFXHU4QkE0XHU1M0VBXHU2NjJGXHU0RjUzXHU5QThDXHVGRjBDXHU1NDBFXHU3QUVGXHU3NTU5XHU3NUQ1XHU2NjJGXHU1RTk1XHU3RUJGXHVGRjFBXHU3NkY0XHU2M0E1XHU4QzAzIEFQSSBcdTRFNUZcdTRGMUFcdTc1NTlcdTRFMDBcdTY3NjFcdTMwMDJcblxuaW1wb3J0IHsgYXBwZW5kRmlsZVN5bmMsIG1rZGlyU3luYywgcmVhZEZpbGVTeW5jIH0gZnJvbSAnbm9kZTpmcydcbmltcG9ydCB7IGpvaW4gfSBmcm9tICdub2RlOnBhdGgnXG5cbmltcG9ydCB0eXBlIHsgTG9nU2luayB9IGZyb20gJy4uL2NvcmUvbG9nZ2VyLmpzJ1xuaW1wb3J0IHsgcmVkYWN0IH0gZnJvbSAnLi4vY29yZS9yZWRhY3QuanMnXG5cbi8qKiBcdTc1NTlcdTc1RDVcdTc2ODRcdTUyQThcdTRGNUNcdTdDN0JcdTU3OEJcdUZGMDhcdTVDMDZcdTY3NjVcdTY3MDlcdTY1QjBcdTc2ODRcdTRFMERcdTUzRUZcdTYwNjJcdTU5MERcdTUyQThcdTRGNUNcdTVDMzFcdTVGODBcdThGRDlcdTkxQ0NcdTUyQTBcdUZGMDlcdTMwMDIgKi9cbmV4cG9ydCB0eXBlIEF1ZGl0QWN0aW9uID0gJ2ZlZWQucmVtb3ZlJ1xuXG4vKiogXHU0RTAwXHU2NzYxXHU3NTU5XHU3NUQ1XHU4QkIwXHU1RjU1XHUzMDAyICovXG5leHBvcnQgaW50ZXJmYWNlIEF1ZGl0RW50cnkge1xuICAvKiogXHU1MkE4XHU0RjVDXHU1M0QxXHU3NTFGXHU3Njg0XHU2NUY2XHU1MjNCXHVGRjA4bXNcdUZGMDlcdTMwMDIgKi9cbiAgYXQ6IG51bWJlclxuICAvKiogXHU1MkE4XHU0RjVDXHU3QzdCXHU1NzhCXHUzMDAyICovXG4gIGFjdGlvbjogQXVkaXRBY3Rpb25cbiAgLyoqIFx1NkQ4OVx1NTNDQVx1NzY4NFx1NEYxQVx1OEJERCBpZFx1MzAwMiAqL1xuICBjaGF0SWQ6IHN0cmluZ1xuICAvKiogXHU2NzJDXHU2QjIxXHU1MjIwXHU2Mzg5XHU3Njg0XHU2RDg4XHU2MDZGXHU2NzYxXHU2NTcwXHUzMDAyICovXG4gIHJlbW92ZWQ6IG51bWJlclxuICAvKiogXHU2RTM4XHU2ODA3XHU2NjJGXHU1NDI2XHU0RTAwXHU1RTc2XHU1MjIwXHU5NjY0XHUzMDAyICovXG4gIGN1cnNvcnM/OiBib29sZWFuXG4gIC8qKiBcdTRFMDBcdTVFNzZcdTUyMjBcdTk2NjRcdTc2ODRcdTdGM0FcdTUzRTNcdTY3NjFcdTY1NzBcdTMwMDIgKi9cbiAgZ2Fwcz86IG51bWJlclxuICAvKiogXHU4OUU2XHU1M0QxXHU2NzY1XHU2RTkwXHVGRjFBYXBpID0gXHU5NzYyXHU2NzdGXHU2M0E1XHU1M0UzXHU3NkY0XHU2M0E1XHU4QzAzXHU3NTI4XHUzMDAyICovXG4gIHZpYT86IHN0cmluZ1xufVxuXG4vKiogXHU3NTU5XHU3NUQ1XHU1MUZBXHU1M0UzXHUzMDAyICovXG5leHBvcnQgaW50ZXJmYWNlIEF1ZGl0U3RvcmUge1xuICAvKiogXHU4RkZEXHU1MkEwXHU0RTAwXHU2NzYxXHU3NTU5XHU3NUQ1XHU1RTc2XHU4NDNEXHU3NkQ4XHVGRjA4XHU1OTMxXHU4RDI1XHU1M0VBXHU1NDRBXHU4QjY2XHVGRjBDXHU0RTBEXHU1RjcxXHU1NENEXHU0RTNCXHU2RDQxXHU3QTBCXHVGRjA5XHUzMDAyICovXG4gIHJlY29yZChlbnRyeTogT21pdDxBdWRpdEVudHJ5LCAnYXQnPik6IHZvaWRcbiAgLyoqIFx1OEJGQlx1NjcwMFx1OEZEMSBsaW1pdCBcdTY3NjFcdUZGMDhcdTY1QjBcdTc2ODRcdTU3MjhcdTU0MEVcdUZGMDlcdUZGMENcdTRGOUJcdTZENEJcdThCRDVcdTRFMEVcdTYzOTJcdTk2OUNcdTMwMDIgKi9cbiAgbGlzdChsaW1pdD86IG51bWJlcik6IEF1ZGl0RW50cnlbXVxufVxuXG4vKiogXHU2MjUzXHU1RjAwXHU3NTU5XHU3NUQ1XHU1QjU4XHU1MEE4XHU5NzAwXHU4OTgxXHU3Njg0XHU0RjlEXHU4RDU2XHUzMDAyICovXG5leHBvcnQgaW50ZXJmYWNlIEF1ZGl0T3B0aW9ucyB7XG4gIC8qKiBcdTYzRDJcdTRFRjZcdTY1NzBcdTYzNkVcdTY4MzlcdTc2RUVcdTVGNTVcdUZGMUJcdTY1ODdcdTRFRjZcdTg0M0RcdTU3MjggPGRhdGFEaXI+L2F1ZGl0Lmpzb25sXHUzMDAyICovXG4gIGRhdGFEaXI6IHN0cmluZ1xuICAvKiogXHU1M0Q2XHU1RjUzXHU1MjREXHU2NUY2XHU1MjNCXHVGRjBDXHU5RUQ4XHU4QkE0IERhdGUubm93XHVGRjFCXHU2RDRCXHU4QkQ1XHU2Q0U4XHU1MTY1XHU1MDQ3XHU2NUY2XHU5NDlGXHUzMDAyICovXG4gIG5vdz86ICgpID0+IG51bWJlclxuICAvKiogXHU2NUU1XHU1RkQ3XHU1MUZBXHU1M0UzXHVGRjFBXHU1MTk5XHU1OTMxXHU4RDI1XHU2NUY2XHU1NDRBXHU4QjY2XHUzMDAyICovXG4gIGxvZz86IExvZ1Npbmtcbn1cblxuLyoqXG4gKiBcdTYyNTNcdTVGMDBcdTc1NTlcdTc1RDVcdTVCNThcdTUwQThcdTMwMDJcbiAqIEBwYXJhbSBvcHRpb25zIFx1ODlDMSBBdWRpdE9wdGlvbnNcdTMwMDJcbiAqIEByZXR1cm5zIFx1NzU1OVx1NzVENVx1NTFGQVx1NTNFM1x1MzAwMlxuICovXG5leHBvcnQgZnVuY3Rpb24gY3JlYXRlQXVkaXQob3B0aW9uczogQXVkaXRPcHRpb25zKTogQXVkaXRTdG9yZSB7XG4gIGNvbnN0IG5vdyA9IG9wdGlvbnMubm93ID8/IERhdGUubm93XG4gIGNvbnN0IGxvZyA9IG9wdGlvbnMubG9nXG4gIGNvbnN0IGZpbGUgPSBqb2luKG9wdGlvbnMuZGF0YURpciwgJ2F1ZGl0Lmpzb25sJylcblxuICAvKipcbiAgICogXHU2MjhBXHU0RTAwXHU2NzYxXHU4QkIwXHU1RjU1XHU1RThGXHU1MjE3XHU1MzE2XHU2MjEwXHU0RTAwXHU4ODRDXHVGRjA4XHU1MTQ4XHU4MTMxXHU2NTRGXHU1MThEXHU4NDNEXHU3NkQ4XHVGRjA5XHUzMDAyXG4gICAqIEBwYXJhbSBlbnRyeSBcdTVCOENcdTY1NzRcdThCQjBcdTVGNTVcdTMwMDJcbiAgICogQHJldHVybnMgXHU0RTAwXHU4ODRDIEpTT05cdUZGMDhcdTRFMERcdTU0MkJcdTYzNjJcdTg4NENcdUZGMDlcdTMwMDJcbiAgICovXG4gIGZ1bmN0aW9uIHRvTGluZShlbnRyeTogQXVkaXRFbnRyeSk6IHN0cmluZyB7XG4gICAgcmV0dXJuIHJlZGFjdChKU09OLnN0cmluZ2lmeShlbnRyeSkpXG4gIH1cblxuICByZXR1cm4ge1xuICAgIHJlY29yZChlbnRyeTogT21pdDxBdWRpdEVudHJ5LCAnYXQnPik6IHZvaWQge1xuICAgICAgdHJ5IHtcbiAgICAgICAgbWtkaXJTeW5jKG9wdGlvbnMuZGF0YURpciwgeyByZWN1cnNpdmU6IHRydWUgfSlcbiAgICAgICAgYXBwZW5kRmlsZVN5bmMoZmlsZSwgYCR7dG9MaW5lKHsgLi4uZW50cnksIGF0OiBub3coKSB9KX1cXG5gLCAndXRmOCcpXG4gICAgICB9IGNhdGNoIChlcnJvcikge1xuICAgICAgICBsb2c/Lndhcm4oYFx1NzU1OVx1NzVENVx1NTE5OVx1NTE2NVx1NTkzMVx1OEQyNVx1RkYxQSR7ZXJyb3IgaW5zdGFuY2VvZiBFcnJvciA/IGVycm9yLm1lc3NhZ2UgOiBTdHJpbmcoZXJyb3IpfWApXG4gICAgICB9XG4gICAgfSxcblxuICAgIGxpc3QobGltaXQ/OiBudW1iZXIpOiBBdWRpdEVudHJ5W10ge1xuICAgICAgbGV0IHRleHQgPSAnJ1xuICAgICAgdHJ5IHtcbiAgICAgICAgdGV4dCA9IHJlYWRGaWxlU3luYyhmaWxlLCAndXRmOCcpXG4gICAgICB9IGNhdGNoIHtcbiAgICAgICAgcmV0dXJuIFtdXG4gICAgICB9XG4gICAgICBjb25zdCBvdXQ6IEF1ZGl0RW50cnlbXSA9IFtdXG4gICAgICBmb3IgKGNvbnN0IGxpbmUgb2YgdGV4dC5zcGxpdCgnXFxuJykpIHtcbiAgICAgICAgaWYgKGxpbmUudHJpbSgpID09PSAnJykgY29udGludWVcbiAgICAgICAgdHJ5IHtcbiAgICAgICAgICBvdXQucHVzaChKU09OLnBhcnNlKGxpbmUpIGFzIEF1ZGl0RW50cnkpXG4gICAgICAgIH0gY2F0Y2gge1xuICAgICAgICAgIC8vIFx1NTM0QVx1ODg0Q1x1NTE5OVx1NTE2NVx1NEUwRFx1OTYzQlx1NTg1RVx1OEJGQlx1NTNENlx1RkYwQ1x1OERGM1x1OEZDN1x1NTM3M1x1NTNFRlxuICAgICAgICB9XG4gICAgICB9XG4gICAgICByZXR1cm4gbGltaXQgIT09IHVuZGVmaW5lZCAmJiBvdXQubGVuZ3RoID4gbGltaXQgPyBvdXQuc2xpY2UoLWxpbWl0KSA6IG91dFxuICAgIH0sXG4gIH1cbn1cbiIsICIvLyBMdW1hIFx1MDBCNyBcdTU2REVcdTg4NjUgd29ya2VyXHVGRjFBXHU2MjhBXHU3RjUxXHU1MTczXHU1Mzg2XHU1M0YyXHU4ODY1XHU4RkRCIGZlZWRcdUZGMENcdTVFNzZcdTYyOEFcdTMwMENcdTg4NjVcdTUyMzBcdTU0RUFcdTMwMERcdTMwMENcdTg4NjVcdTRFMERcdTUyMzBcdTU0RUFcdTMwMERcdThCQjBcdTRFMEJcdTY3NjVcbi8vXG4vLyBcdThCQkVcdThCQTFcdTg5QzFcdTMwMEFRUSBcdTZEODhcdTYwNkZcdTYzQTVcdTY1MzZcdTRFMEVcdTVCNThcdTUwQThcdTY3M0FcdTUyMzZcdTMwMEJcdTAwQTdcdTU2REIgLyBcdTAwQTdcdTRFOTRcdUZGMUFcbi8vICAgLSBcdTUxNjhcdTVDNDBcdTUzNTUgd29ya2VyXHVGRjBDRklGTyBcdTRFMzJcdTg4NENcdUZGMENcdTRFMDBcdTRFMkFcdTRGMUFcdThCRERcdTYyQzlcdTVCOENcdTUxOERcdTRFMEJcdTRFMDBcdTRFMkFcdUZGMDhcdTk2NTBcdTkwMUZcdTk3NjBcdTZDRThcdTUxNjVcdTc2ODQgc2xlZXBcdUZGMENcdTZENEJcdThCRDVcdTRFMERcdTc3MUZcdTdCNDlcdUZGMDlcdUZGMUJcbi8vICAgLSBcdTRFQ0VcdTY3MDBcdTY1QjBcdTVGODBcdTU2REVcdTdGRkJcdTk4NzVcdUZGMENcdTc2RjRcdTUyMzBcdTU0N0RcdTRFMkRcdTZFMzhcdTY4MDcgbGFzdE1pZCAvIFx1N0ZGQlx1NTIzMFx1NTkzNCAvIFx1OEZCRVx1NEUwQVx1OTY1MFx1RkYxQlxuLy8gICAtIFx1NTQ3RFx1NEUyRFx1NkUzOFx1NjgwNyBcdTIxOTIgXHU1MDVDXHU2QjYyXHU3RkZCXHU5ODc1XHVGRjFCXHU3RkZCXHU1MjMwXHU1OTM0XHU2NzJBXHU1NDdEXHU0RTJEIC8gXHU4RDg1XHU0RTBBXHU5NjUwIFx1MjE5MiBcdThCQjAgZ2Fwcy5qc29uXHVGRjBDXHU1NkRFXHU3QjU0XHUzMDBDXHU0RTNBXHU0RUMwXHU0RTQ4XHU2NkY0XHU2NUU5XHU3Njg0XHU2Q0ExXHU2NzA5XHU0RTg2XHUzMDBEXHVGRjFCXG4vLyAgIC0gXHU2MkM5XHU1MjMwXHU3Njg0XHU2RDg4XHU2MDZGXHU3RURGXHU0RTAwXHU4RDcwIHRvRmVlZFJlY29yZCArIGZlZWQuYXBwZW5kSWZBYnNlbnRcdUZGMENcdTRFMEUgbGl2ZSBcdTZENDFcdTk3NjBcdTVFNDJcdTdCNDlcdTk1MkVcdTgxRUFcdTcxMzZcdTkxQ0RcdTUzRTBcdTUzQkJcdTkxQ0RcdUZGMUJcbi8vICAgLSBcdTY3RDBcdTk4NzVcdTU5MzFcdThEMjVcdTUzRUFcdThCQjBcdTY1RTVcdTVGRDdcdTMwMDFcdTRFMERcdTgxRUFcdTUyQThcdTkxQ0RcdThCRDVcdUZGMENcdTdFRTdcdTdFRURcdTRFMEJcdTRFMDBcdTRFMkFcdTRGMUFcdThCRERcdUZGMDhcdTk1MTlcdThCRUZcdThCQTFcdTY1NzBcdTRFMEVcdTkxQ0RcdThCRDVcdTc1NTlcdTdFRDlcdTdCNTZcdTc1NjVcdTVDNDJcdUZGMDlcdTMwMDJcblxuaW1wb3J0IHR5cGUgeyBMb2dTaW5rIH0gZnJvbSAnLi4vY29yZS9sb2dnZXIuanMnXG5pbXBvcnQgeyB0b0ZlZWRSZWNvcmQsIHR5cGUgSGlzdG9yeU1zZyB9IGZyb20gJy4uL29uZWJvdC9oaXN0b3J5LmpzJ1xuaW1wb3J0IHR5cGUgeyBGZWVkIH0gZnJvbSAnLi9mZWVkLmpzJ1xuaW1wb3J0IHR5cGUgeyBDdXJzb3JTdG9yZSwgR2FwU3RvcmUgfSBmcm9tICcuL2N1cnNvcnMuanMnXG5pbXBvcnQgdHlwZSB7IEN1cnNvciwgRmVlZFJlY29yZCB9IGZyb20gJy4vdHlwZXMuanMnXG5cbi8qKiBcdTU2REVcdTg4NjVcdTUzOUZcdTU2RTBcdUZGMUFcdTk5OTZcdTZCMjFcdTYzODhcdTRFODggLyBcdTVGMDBcdTY3M0FcdTg4NjVcdTlGNTAgLyBcdTkxQ0RcdThGREVcdTg4NjVcdTlGNTBcdTMwMDIgKi9cbmV4cG9ydCB0eXBlIEJhY2tmaWxsUmVhc29uID0gJ2dyYW50JyB8ICdyZXN0YXJ0JyB8ICdyZWNvbm5lY3QnXG5cbi8qKiBcdTU2REVcdTg4NjVcdThGREJcdTVFQTZcdUZGMUFcdTk3NjJcdTY3N0ZcdTRFMEFcdTc2ODRcdTMwMENcdTZCNjNcdTU3MjhcdTU0MENcdTZCNjVcdTUzODZcdTUzRjJcdUZGMUFkb25lL3RvdGFsXHUzMDBEXHUzMDAyICovXG5leHBvcnQgaW50ZXJmYWNlIEJhY2tmaWxsUHJvZ3Jlc3Mge1xuICAvKiogXHU0RjFBXHU4QkREIGlkXHUzMDAyICovXG4gIGNoYXRJZDogc3RyaW5nXG4gIC8qKiBcdTVERjJcdTUxNjVcdTVFOTNcdTY3NjFcdTY1NzBcdTMwMDIgKi9cbiAgZG9uZTogbnVtYmVyXG4gIC8qKiBcdTY3MkNcdTZCMjFcdTRFMEFcdTk2NTBcdUZGMDhcdTYwM0JcdTY3NjFcdTY1NzBcdUZGMDlcdTMwMDIgKi9cbiAgdG90YWw6IG51bWJlclxufVxuXG4vKiogXHU1NkRFXHU4ODY1XHU0RjVDXHU0RTFBXHU3RUQzXHU2NzVGXHU3Njg0XHU5MDFBXHU3N0U1XHVGRjFBXHU2MjEwXHU1MjlGXHU0RTBFXHU1NDI2XHU5MEZEXHU1M0QxXHU0RTAwXHU2QjIxXHVGRjBDXHU4OEM1XHU5MTREXHU1QzQyXHU3NTI4XHU1QjgzXHU2RTA1XHU4RkRCXHU1RUE2XHUzMDAyICovXG5leHBvcnQgaW50ZXJmYWNlIEJhY2tmaWxsRG9uZSB7XG4gIC8qKiBcdTRGMUFcdThCREQgaWRcdTMwMDIgKi9cbiAgY2hhdElkOiBzdHJpbmdcbiAgLyoqIFx1NTZERVx1ODg2NVx1NTM5Rlx1NTZFMFx1MzAwMiAqL1xuICByZWFzb246IEJhY2tmaWxsUmVhc29uXG4gIC8qKiBcdTY3MkNcdTZCMjFcdTRGNUNcdTRFMUFcdTY2MkZcdTU0MjZcdTU2RTBcdTVGMDJcdTVFMzhcdTYzRDBcdTUyNERcdTdFRDNcdTY3NUZcdUZGMDhcdTdGRkJcdTk4NzVcdTU5MzFcdThEMjVcdTRFMERcdTdCOTdcdTVGMDJcdTVFMzhcdUZGMENcdTUzRUFcdTY3MDlcdTYxMEZcdTU5MTZcdTYyNERcdTRFM0EgdHJ1ZVx1RkYwOVx1MzAwMiAqL1xuICBlcnJvcjogYm9vbGVhblxufVxuXG4vKiogXHU1NkRFXHU4ODY1IHdvcmtlciBcdTUxRkFcdTUzRTNcdTMwMDIgKi9cbmV4cG9ydCBpbnRlcmZhY2UgQmFja2ZpbGxXb3JrZXIge1xuICAvKiogXHU1MTY1XHU5NjFGXHU0RTAwXHU2QjIxXHU1NkRFXHU4ODY1XHVGRjFCXHU0RTMyXHU4ODRDXHU2MjY3XHU4ODRDXHVGRjBDXHU4QzAzXHU3NTI4XHU1MzczXHU4RkQ0XHU1NkRFXHUzMDAyICovXG4gIGVucXVldWUoam9iOiB7IGNoYXRJZDogc3RyaW5nOyByZWFzb246IEJhY2tmaWxsUmVhc29uIH0pOiB2b2lkXG4gIC8qKiBcdTZDRThcdTUxOENcdThGREJcdTVFQTZcdTU2REVcdThDMDNcdUZGMDhcdTUzRUZcdTU5MUFcdTZCMjFcdTZDRThcdTUxOENcdUZGMDlcdTMwMDIgKi9cbiAgb25Qcm9ncmVzcyhjYjogKHByb2dyZXNzOiBCYWNrZmlsbFByb2dyZXNzKSA9PiB2b2lkKTogdm9pZFxuICAvKiogXHU2Q0U4XHU1MThDXHU0RjVDXHU0RTFBXHU3RUQzXHU2NzVGXHU1NkRFXHU4QzAzXHVGRjA4XHU1M0VGXHU1OTFBXHU2QjIxXHU2Q0U4XHU1MThDXHVGRjA5XHVGRjBDXHU3NTI4XHU2NzY1XHU2MjhBXHUzMDBDXHU2QjYzXHU1NzI4XHU1NDBDXHU2QjY1XHUzMDBEXHU2RTA1XHU2Mzg5XHUzMDAyICovXG4gIG9uRG9uZShjYjogKGRvbmU6IEJhY2tmaWxsRG9uZSkgPT4gdm9pZCk6IHZvaWRcbiAgLyoqIFx1N0I0OVx1OTYxRlx1NTIxN1x1OTFDQ1x1NjI0MFx1NjcwOVx1NEY1Q1x1NEUxQVx1OEREMVx1NUI4Q1x1RkYwOFx1NkQ0Qlx1OEJENVx1NEUwRVx1NTM3OFx1OEY3RFx1NjVGNlx1NzUyOFx1RkYwOVx1MzAwMiAqL1xuICBpZGxlKCk6IFByb21pc2U8dm9pZD5cbn1cblxuLyoqIFx1NjI1M1x1NUYwMFx1NTZERVx1ODg2NSB3b3JrZXIgXHU5NzAwXHU4OTgxXHU3Njg0XHU0RjlEXHU4RDU2XHUzMDAyICovXG5leHBvcnQgaW50ZXJmYWNlIEJhY2tmaWxsT3B0aW9ucyB7XG4gIC8qKiBmZWVkXHVGRjFBXHU1NkRFXHU4ODY1XHU3RUQzXHU2NzlDXHU4NDNEXHU1MjMwXHU4RkQ5XHU5MUNDXHUzMDAyICovXG4gIGZlZWQ6IEZlZWRcbiAgLyoqIFx1NkUzOFx1NjgwN1x1RkYxQVx1NTFCM1x1NUI5QVx1NEVDRVx1NTRFQVx1NjNBNVx1NEUwQVx1MzAwMVx1ODg2NVx1NUI4Q1x1NTE5OVx1NTZERVx1MzAwMiAqL1xuICBjdXJzb3JzOiBDdXJzb3JTdG9yZVxuICAvKiogXHU3RjNBXHU1M0UzXHVGRjFBXHU4ODY1XHU0RTBEXHU1MjMwXHU3Njg0XHU5MEU4XHU1MjA2XHU3NTU5XHU3NUQ1XHUzMDAyICovXG4gIGdhcHM6IEdhcFN0b3JlXG4gIC8qKiBcdTYyQzlcdTRFMDBcdTk4NzVcdTUzODZcdTUzRjJcdUZGMUJzZXEgXHU0RTNBIHVuZGVmaW5lZCBcdTg4NjhcdTc5M0FcdTMwMENcdTY3MDBcdTY1QjBcdTRFMDBcdTk4NzVcdTMwMERcdTMwMDIgKi9cbiAgZmV0Y2g6IChjaGF0SWQ6IHN0cmluZywgcGFnZTogeyBzZXE/OiBudW1iZXI7IGNvdW50OiBudW1iZXIgfSkgPT4gUHJvbWlzZTxIaXN0b3J5TXNnW10+XG4gIC8qKiBcdTZCQ0ZcdTc5Q0RcdTUzOUZcdTU2RTBcdTc2ODRcdTZCMjFcdTY1NzBcdTRFMEFcdTk2NTBcdUZGMENcdTlFRDhcdThCQTRcdTkxNEQgNTAwIC8gMjAwIC8gNTBcdTMwMDIgKi9cbiAgbGltaXRzOiBSZWNvcmQ8QmFja2ZpbGxSZWFzb24sIG51bWJlcj5cbiAgLyoqIFx1NTM1NVx1OTg3NVx1Njc2MVx1NjU3MFx1RkYwQ1x1OUVEOFx1OEJBNCA1MFx1MzAwMiAqL1xuICBwYWdlU2l6ZT86IG51bWJlclxuICAvKiogXHU3NkY4XHU5MEJCXHU0RTI0XHU2QjIxXHU4QkY3XHU2QzQyXHU0RTRCXHU5NUY0XHU3Njg0XHU3QjQ5XHU1Rjg1XHVGRjBDXHU5RUQ4XHU4QkE0IDUwMG1zXHUzMDAyICovXG4gIHJlcXVlc3RJbnRlcnZhbE1zPzogbnVtYmVyXG4gIC8qKiBcdTdCNDlcdTVGODVcdTVCOUVcdTczQjBcdUZGMUJcdTZENEJcdThCRDVcdTZDRThcdTUxNjVcdTMwMENcdTUzRUFcdTYzQThcdThGREJcdTUwNDdcdTY1RjZcdTk0OUZcdTMwMERcdTc2ODRcdTcyNDhcdTY3MkNcdTMwMDIgKi9cbiAgc2xlZXA/OiAobXM6IG51bWJlcikgPT4gUHJvbWlzZTx2b2lkPlxuICAvKiogXHU1M0Q2XHU1RjUzXHU1MjREXHU2NUY2XHU1MjNCXHVGRjBDXHU5RUQ4XHU4QkE0IERhdGUubm93XHVGRjFCXHU2RDRCXHU4QkQ1XHU2Q0U4XHU1MTY1XHU1MDQ3XHU2NUY2XHU5NDlGXHUzMDAyICovXG4gIG5vdz86ICgpID0+IG51bWJlclxuICAvKiogXHU2NzNBXHU1NjY4XHU0RUJBIFFRIFx1NTNGN1x1RkYxQVx1NUY1Mlx1NEUwMFx1NTMxNlx1NjVGNlx1NTIyNFx1NUI5QSBhdEJvdFx1MzAwMiAqL1xuICBzZWxmVWluPzogc3RyaW5nXG4gIC8qKiBcdTY1RTVcdTVGRDdcdTUxRkFcdTUzRTNcdUZGMUFcdTUzNTVcdTk4NzVcdTU5MzFcdThEMjVcdTMwMDFcdTRGNUNcdTRFMUFcdTU5MzFcdThEMjVcdTY1RjZcdTU0NEFcdThCNjZcdTMwMDIgKi9cbiAgbG9nPzogTG9nU2lua1xufVxuXG4vKiogXHU3RjNBXHU1M0UzXHU1MzlGXHU1NkUwXHU2NTg3XHU2ODQ4XHVGRjA4XHU5NzYyXHU2NzdGXHU0RTBFXHU2RDRCXHU4QkQ1XHU5MEZEXHU2MzA5XHU4RkQ5XHU0RTA5XHU0RTJBXHU1QjU3XHU3QjI2XHU0RTMyXHU2NUFEXHU4QTAwXHVGRjA5XHUzMDAyICovXG5jb25zdCBHQVBfUkVBU09OID0ge1xuICAvKiogXHU4RkJFXHU1MjMwXHU2QjIxXHU2NTcwXHU0RTBBXHU5NjUwXHVGRjBDXHU2NkY0XHU2NUU5XHU3Njg0XHU2Q0ExXHU2MkM5XHUzMDAyICovXG4gIGxpbWl0OiAnXHU4RDg1XHU0RTBBXHU5NjUwJyxcbiAgLyoqIFx1NjcwOVx1NkUzOFx1NjgwN1x1NEY0Nlx1N0ZGQlx1NTIzMFx1NTkzNFx1NEU1Rlx1NkNBMVx1NTQ3RFx1NEUyRFx1RkYwQ1x1OEJGNFx1NjYwRVx1NEUyRFx1OTVGNFx1NjcwOVx1NjVBRFx1NUM0Mlx1MzAwMiAqL1xuICBjdXJzb3JNaXNzOiAnXHU1NkRFXHU2RUFGXHU0RTBEXHU1MjMwXHU2RTM4XHU2ODA3JyxcbiAgLyoqIFx1OTk5Nlx1NkIyMVx1NjM4OFx1NEU4OFx1NkNBMVx1NjcwOVx1NkUzOFx1NjgwN1x1RkYwQ1x1N0ZGQlx1NTIzMFx1N0Y1MVx1NTE3M1x1NUMzRFx1NTkzNFx1NEUzQVx1NkI2Mlx1MzAwMiAqL1xuICBncmFudEVuZDogJ2dyYW50XHU1NkRFXHU4ODY1XHU1MjMwXHU1OTM0JyxcbiAgLyoqIFx1NUYwMFx1NjczQSAvIFx1OTFDRFx1OEZERVx1NjVGNlx1NkNBMVx1NjcwOVx1NkUzOFx1NjgwN1x1RkYwQ1x1N0ZGQlx1NTIzMFx1N0Y1MVx1NTE3M1x1NUMzRFx1NTkzNFx1NEUzQVx1NkI2Mlx1MzAwMiAqL1xuICBzdGFydEVuZDogJ1x1NTQyRlx1NTJBOFx1NTZERVx1ODg2NVx1NTIzMFx1NTkzNCcsXG59XG5cbi8qKlxuICogXHU3NzFGXHU3QjQ5XHU1Rjg1XHVGRjFBXHU3NTFGXHU0RUE3XHU3M0FGXHU1ODgzXHU3NTI4XHVGRjBDXHU2RDRCXHU4QkQ1XHU0RTAwXHU1RjhCXHU2Q0U4XHU1MTY1XHU1MDQ3XHU3Njg0XHUzMDAyXG4gKiBAcGFyYW0gbXMgXHU2QkVCXHU3OUQyXHUzMDAyXG4gKiBAcmV0dXJucyBcdTUyMzBcdTcwQjlcdTU0MEUgcmVzb2x2ZVx1MzAwMlxuICovXG5mdW5jdGlvbiByZWFsU2xlZXAobXM6IG51bWJlcik6IFByb21pc2U8dm9pZD4ge1xuICByZXR1cm4gbmV3IFByb21pc2UoKHJlc29sdmUpID0+IHNldFRpbWVvdXQocmVzb2x2ZSwgbXMpKVxufVxuXG4vKipcbiAqIFx1NEVDRVx1NEUwMFx1OTg3NVx1NTM5Rlx1NTlDQlx1NkQ4OFx1NjA2Rlx1OTFDQ1x1NTNENlx1N0ZGQlx1OTg3NVx1OTUxQVx1NzBCOVx1RkYwOFx1NjcyQ1x1OTg3NVx1NjcwMFx1NjVFOVx1NEUwMFx1Njc2MVx1NzY4NCBtZXNzYWdlX3NlcVx1RkYwOVx1MzAwMlxuICogQHBhcmFtIHBhZ2UgXHU2NzJDXHU5ODc1XHU2RDg4XHU2MDZGXHVGRjA4XHU3RjUxXHU1MTczXHU0RTAwXHU4MjJDXHU2MzA5XHU2NUY2XHU5NUY0XHU1MzQ3XHU1RThGXHVGRjA5XHUzMDAyXG4gKiBAcmV0dXJucyBcdTk1MUFcdTcwQjkgc2VxXHVGRjFCXHU2MkZGXHU0RTBEXHU1MjMwXHU4RkQ0XHU1NkRFIG51bGxcdTMwMDJcbiAqL1xuZnVuY3Rpb24gb2xkZXN0U2VxKHBhZ2U6IEhpc3RvcnlNc2dbXSk6IG51bWJlciB8IG51bGwge1xuICBjb25zdCBmaXJzdCA9IHBhZ2VbMF1cbiAgY29uc3QgdmFsdWUgPSBmaXJzdD8ubWVzc2FnZV9zZXFcbiAgY29uc3QgcGFyc2VkID1cbiAgICB0eXBlb2YgdmFsdWUgPT09ICdudW1iZXInID8gdmFsdWUgOiB0eXBlb2YgdmFsdWUgPT09ICdzdHJpbmcnICYmIHZhbHVlICE9PSAnJyA/IE51bWJlcih2YWx1ZSkgOiBOdW1iZXIuTmFOXG4gIHJldHVybiBOdW1iZXIuaXNGaW5pdGUocGFyc2VkKSA/IHBhcnNlZCA6IG51bGxcbn1cblxuLyoqXG4gKiBcdTUyMUJcdTVFRkFcdTU2REVcdTg4NjUgd29ya2VyXHVGRjFBXHU1M0VBXHU2NzA5XHU0RTAwXHU2NzYxXHU2MjY3XHU4ODRDXHU5NEZFXHVGRjBDXHU1MTY1XHU5NjFGXHU1MzczXHU2MzkyXHU5NjFGXHUzMDAyXG4gKiBAcGFyYW0gb3B0aW9ucyBcdTg5QzEgQmFja2ZpbGxPcHRpb25zXHUzMDAyXG4gKiBAcmV0dXJucyBcdTU2REVcdTg4NjUgd29ya2VyXHUzMDAyXG4gKi9cbmV4cG9ydCBmdW5jdGlvbiBjcmVhdGVCYWNrZmlsbFdvcmtlcihvcHRpb25zOiBCYWNrZmlsbE9wdGlvbnMpOiBCYWNrZmlsbFdvcmtlciB7XG4gIGNvbnN0IHtcbiAgICBmZWVkLFxuICAgIGN1cnNvcnMsXG4gICAgZ2FwcyxcbiAgICBmZXRjaDogZmV0Y2hQYWdlLFxuICAgIGxpbWl0cyxcbiAgICBwYWdlU2l6ZSA9IDUwLFxuICAgIHJlcXVlc3RJbnRlcnZhbE1zID0gNTAwLFxuICAgIHNsZWVwID0gcmVhbFNsZWVwLFxuICAgIG5vdyA9IERhdGUubm93LFxuICAgIHNlbGZVaW4gPSAnJyxcbiAgICBsb2csXG4gIH0gPSBvcHRpb25zXG5cbiAgLyoqIFx1NEUzMlx1ODg0Q1x1NjI2N1x1ODg0Q1x1OTRGRVx1RkYxQVx1NjI0MFx1NjcwOVx1NEY1Q1x1NEUxQVx1NjM5Mlx1NTcyOFx1OEZEOVx1NEUwMFx1Njc2MVx1OTRGRVx1NEUwQVx1MzAwMiAqL1xuICBsZXQgdGFpbDogUHJvbWlzZTx2b2lkPiA9IFByb21pc2UucmVzb2x2ZSgpXG4gIC8qKiBcdTUxNjhcdTVDNDBcdTVERjJcdTUzRDFcdTUxRkFcdTc2ODRcdThCRjdcdTZDNDJcdTY1NzBcdUZGMUFcdTUzRUFcdTY3MDlcdTVCODNcdTRFM0EgMCBcdTY1RjZcdTdCMkNcdTRFMDBcdTk4NzVcdTdBQ0JcdTUyM0JcdTUzRDFcdUZGMENcdTRFNEJcdTU0MEVcdTZCQ0ZcdTk4NzVcdTUxNDhcdTdCNDlcdTRFMDBcdTZCMjFcdTMwMDIgKi9cbiAgbGV0IHJlcXVlc3RzID0gMFxuICAvKiogXHU4RkRCXHU1RUE2XHU1NkRFXHU4QzAzXHU1MjE3XHU4ODY4XHUzMDAyICovXG4gIGNvbnN0IHByb2dyZXNzQ2JzOiBBcnJheTwocHJvZ3Jlc3M6IEJhY2tmaWxsUHJvZ3Jlc3MpID0+IHZvaWQ+ID0gW11cbiAgLyoqIFx1NEY1Q1x1NEUxQVx1N0VEM1x1Njc1Rlx1NTZERVx1OEMwM1x1NTIxN1x1ODg2OFx1MzAwMiAqL1xuICBjb25zdCBkb25lQ2JzOiBBcnJheTwoZG9uZTogQmFja2ZpbGxEb25lKSA9PiB2b2lkPiA9IFtdXG5cbiAgLyoqXG4gICAqIFx1NUU3Rlx1NjRBRFx1OEZEQlx1NUVBNlx1N0VEOVx1NjI0MFx1NjcwOVx1NkNFOFx1NTE4Q1x1NjVCOVx1RkYxQlx1NTZERVx1OEMwM1x1NzUyOFx1NUI4M1x1ODFFQVx1NURGMVx1NTFGQVx1OTUxOVx1NEU1Rlx1NEUwRFx1ODBGRFx1NUUyNlx1NUQyOSB3b3JrZXJcdTMwMDJcbiAgICogQHBhcmFtIHByb2dyZXNzIFx1OEZEQlx1NUVBNlx1MzAwMlxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcbiAgICovXG4gIGZ1bmN0aW9uIGVtaXQocHJvZ3Jlc3M6IEJhY2tmaWxsUHJvZ3Jlc3MpOiB2b2lkIHtcbiAgICBmb3IgKGNvbnN0IGNiIG9mIHByb2dyZXNzQ2JzKSB7XG4gICAgICB0cnkge1xuICAgICAgICBjYihwcm9ncmVzcylcbiAgICAgIH0gY2F0Y2ggKGVycm9yKSB7XG4gICAgICAgIGxvZz8ud2FybihgXHU1NkRFXHU4ODY1XHU4RkRCXHU1RUE2XHU1NkRFXHU4QzAzXHU1RjAyXHU1RTM4XHVGRjFBJHtlcnJvciBpbnN0YW5jZW9mIEVycm9yID8gZXJyb3IubWVzc2FnZSA6IFN0cmluZyhlcnJvcil9YClcbiAgICAgIH1cbiAgICB9XG4gIH1cblxuICAvKipcbiAgICogXHU1RTdGXHU2NEFEXHU0RjVDXHU0RTFBXHU3RUQzXHU2NzVGXHVGRjFCXHU1NDBDXHU2ODM3XHU0RTBEXHU1MTQxXHU4QkI4XHU1NkRFXHU4QzAzXHU1RjAyXHU1RTM4XHU1RjcxXHU1NENEXHU5NjFGXHU1MjE3XHUzMDAyXG4gICAqIEBwYXJhbSBkb25lIFx1N0VEM1x1Njc1Rlx1NEZFMVx1NjA2Rlx1MzAwMlxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcbiAgICovXG4gIGZ1bmN0aW9uIGVtaXREb25lKGRvbmU6IEJhY2tmaWxsRG9uZSk6IHZvaWQge1xuICAgIGZvciAoY29uc3QgY2Igb2YgZG9uZUNicykge1xuICAgICAgdHJ5IHtcbiAgICAgICAgY2IoZG9uZSlcbiAgICAgIH0gY2F0Y2ggKGVycm9yKSB7XG4gICAgICAgIGxvZz8ud2FybihgXHU1NkRFXHU4ODY1XHU3RUQzXHU2NzVGXHU1NkRFXHU4QzAzXHU1RjAyXHU1RTM4XHVGRjFBJHtlcnJvciBpbnN0YW5jZW9mIEVycm9yID8gZXJyb3IubWVzc2FnZSA6IFN0cmluZyhlcnJvcil9YClcbiAgICAgIH1cbiAgICB9XG4gIH1cblxuICAvKipcbiAgICogXHU4REQxXHU0RTAwXHU0RTJBXHU0RjFBXHU4QkREXHU3Njg0XHU1NkRFXHU4ODY1XHVGRjFBXHU3RkZCXHU5ODc1IFx1MjE5MiBcdTUxNjVcdTVFOTMgXHUyMTkyIFx1NTQ3RFx1NEUyRC9cdTUyMzBcdTU5MzQvXHU4RDg1XHU5NjUwIFx1MjE5MiBcdTUxOTlcdTZFMzhcdTY4MDdcdTRFMEVcdTdGM0FcdTUzRTNcdTMwMDJcbiAgICogQHBhcmFtIGpvYiBcdTRGMUFcdThCRERcdTRFMEVcdTUzOUZcdTU2RTBcdTMwMDJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXG4gICAqL1xuICBhc3luYyBmdW5jdGlvbiBiYWNrZmlsbENoYXQoam9iOiB7IGNoYXRJZDogc3RyaW5nOyByZWFzb246IEJhY2tmaWxsUmVhc29uIH0pOiBQcm9taXNlPHZvaWQ+IHtcbiAgICBjb25zdCBjYXAgPSBNYXRoLm1heCgwLCBsaW1pdHNbam9iLnJlYXNvbl0pXG4gICAgY29uc3QgY3Vyc29yID0gY3Vyc29ycy5nZXQoam9iLmNoYXRJZClcbiAgICAvKiogXHU2NzA5XHU2RTM4XHU2ODA3XHU2MjREXHU4QzA4XHU1Rjk3XHU0RTBBXHUzMDBDXHU1NDdEXHU0RTJEXHUzMDBEXHVGRjFCXHU2Q0ExXHU2NzA5XHU2RTM4XHU2ODA3XHU1QzMxXHU2NjJGXHU5OTk2XHU2QjIxXHU2Mzg4XHU0RTg4XHUzMDAyICovXG4gICAgY29uc3QgaGl0TWlkID0gY3Vyc29yPy5sYXN0TWlkID8/IG51bGxcbiAgICBjb25zdCBjb2xsZWN0ZWQ6IEZlZWRSZWNvcmRbXSA9IFtdXG4gICAgbGV0IHNlcTogbnVtYmVyIHwgdW5kZWZpbmVkXG4gICAgbGV0IGZldGNoZWQgPSAwXG4gICAgbGV0IGhpdCA9IGZhbHNlXG4gICAgbGV0IHJlYWNoZWRFbmQgPSBmYWxzZVxuXG4gICAgd2hpbGUgKGZldGNoZWQgPCBjYXApIHtcbiAgICAgIGlmIChyZXF1ZXN0cyA+IDApIGF3YWl0IHNsZWVwKHJlcXVlc3RJbnRlcnZhbE1zKVxuICAgICAgY29uc3QgY291bnQgPSBNYXRoLm1pbihwYWdlU2l6ZSwgY2FwIC0gZmV0Y2hlZClcbiAgICAgIGxldCBwYWdlOiBIaXN0b3J5TXNnW11cbiAgICAgIHRyeSB7XG4gICAgICAgIHBhZ2UgPSBhd2FpdCBmZXRjaFBhZ2Uoam9iLmNoYXRJZCwgeyBzZXEsIGNvdW50IH0pXG4gICAgICAgIHJlcXVlc3RzICs9IDFcbiAgICAgIH0gY2F0Y2ggKGVycm9yKSB7XG4gICAgICAgIGxvZz8ud2FybihcbiAgICAgICAgICBgXHU1NkRFXHU4ODY1ICR7am9iLmNoYXRJZH0gXHU3QjJDICR7cmVxdWVzdHMgKyAxfSBcdTZCMjFcdThCRjdcdTZDNDJcdTU5MzFcdThEMjVcdUZGMUEke2Vycm9yIGluc3RhbmNlb2YgRXJyb3IgPyBlcnJvci5tZXNzYWdlIDogU3RyaW5nKGVycm9yKX1gLFxuICAgICAgICApXG4gICAgICAgIHJldHVyblxuICAgICAgfVxuXG4gICAgICBpZiAocGFnZS5sZW5ndGggPT09IDApIHtcbiAgICAgICAgcmVhY2hlZEVuZCA9IHRydWVcbiAgICAgICAgYnJlYWtcbiAgICAgIH1cblxuICAgICAgY29uc3QgcmVjb3JkcyA9IHBhZ2UubWFwKChtc2cpID0+IHRvRmVlZFJlY29yZChtc2csIGpvYi5jaGF0SWQsIGpvYi5yZWFzb24sIHsgc2VsZlVpbiB9KSlcbiAgICAgIGZlZWQuYXBwZW5kSWZBYnNlbnQocmVjb3JkcylcbiAgICAgIGNvbGxlY3RlZC5wdXNoKC4uLnJlY29yZHMpXG4gICAgICBmZXRjaGVkICs9IHBhZ2UubGVuZ3RoXG4gICAgICBlbWl0KHsgY2hhdElkOiBqb2IuY2hhdElkLCBkb25lOiBmZXRjaGVkLCB0b3RhbDogY2FwIH0pXG5cbiAgICAgIGlmIChoaXRNaWQgIT09IG51bGwgJiYgcGFnZS5zb21lKChtc2cpID0+IFN0cmluZyhtc2cubWVzc2FnZV9pZCA/PyBtc2cucmVhbF9pZCA/PyAnJykgPT09IGhpdE1pZCkpIHtcbiAgICAgICAgaGl0ID0gdHJ1ZVxuICAgICAgICBicmVha1xuICAgICAgfVxuXG4gICAgICBjb25zdCBuZXh0U2VxID0gb2xkZXN0U2VxKHBhZ2UpXG4gICAgICBpZiAocGFnZS5sZW5ndGggPCBjb3VudCB8fCBuZXh0U2VxID09PSBudWxsIHx8IG5leHRTZXEgPT09IHNlcSkge1xuICAgICAgICByZWFjaGVkRW5kID0gdHJ1ZVxuICAgICAgICBicmVha1xuICAgICAgfVxuICAgICAgc2VxID0gbmV4dFNlcVxuICAgIH1cblxuICAgIC8vIFx1NkNBMVx1NTQ3RFx1NEUyRFx1NkUzOFx1NjgwN1x1RkYxQVx1ODk4MVx1NEU0OFx1OEQ4NVx1NEU4Nlx1NEUwQVx1OTY1MFx1RkYwQ1x1ODk4MVx1NEU0OFx1N0Y1MVx1NTE3M1x1NUMzMVx1OEZEOVx1NEU0OFx1NTkxQVx1RkYwQ1x1NEUyNFx1NzlDRFx1OTBGRFx1ODk4MVx1NzU1OVx1NzVENVxuICAgIGlmICghaGl0KSB7XG4gICAgICBpZiAoZmV0Y2hlZCA+PSBjYXApIHtcbiAgICAgICAgZ2Fwcy5yZWNvcmQoeyBjaGF0SWQ6IGpvYi5jaGF0SWQsIGF0OiBub3coKSwgcmVhc29uOiBHQVBfUkVBU09OLmxpbWl0LCBiZjogam9iLnJlYXNvbiB9KVxuICAgICAgfSBlbHNlIGlmIChyZWFjaGVkRW5kKSB7XG4gICAgICAgIGdhcHMucmVjb3JkKHtcbiAgICAgICAgICBjaGF0SWQ6IGpvYi5jaGF0SWQsXG4gICAgICAgICAgYXQ6IG5vdygpLFxuICAgICAgICAgIHJlYXNvbjpcbiAgICAgICAgICAgIGhpdE1pZCA9PT0gbnVsbFxuICAgICAgICAgICAgICA/IGpvYi5yZWFzb24gPT09ICdncmFudCdcbiAgICAgICAgICAgICAgICA/IEdBUF9SRUFTT04uZ3JhbnRFbmRcbiAgICAgICAgICAgICAgICA6IEdBUF9SRUFTT04uc3RhcnRFbmRcbiAgICAgICAgICAgICAgOiBHQVBfUkVBU09OLmN1cnNvck1pc3MsXG4gICAgICAgICAgZnJvbU1pZDogaGl0TWlkLFxuICAgICAgICAgIGJmOiBqb2IucmVhc29uLFxuICAgICAgICB9KVxuICAgICAgfVxuICAgIH1cblxuICAgIC8vIFx1NkUzOFx1NjgwN1x1NTNENlx1MzAwQ1x1NjcyQ1x1NkIyMVx1NjJDOVx1NTIzMFx1NzY4NFx1NjcwMFx1NjVCMFx1NEUwMFx1Njc2MVx1MzAwRFx1RkYxQVx1NEUwQlx1NkIyMVx1NUYwMFx1NjczQS9cdTkxQ0RcdThGREVcdTRFQ0VcdThGRDlcdTkxQ0NcdTVGODBcdTRFMEFcdTYzQTVcbiAgICBpZiAoY29sbGVjdGVkLmxlbmd0aCA+IDApIHtcbiAgICAgIGxldCBuZXdlc3QgPSBjb2xsZWN0ZWRbMF0gYXMgRmVlZFJlY29yZFxuICAgICAgZm9yIChjb25zdCByZWMgb2YgY29sbGVjdGVkKSBpZiAocmVjLmF0ID49IG5ld2VzdC5hdCkgbmV3ZXN0ID0gcmVjXG4gICAgICBjdXJzb3JzLnNldChqb2IuY2hhdElkLCB7IGxhc3RNaWQ6IG5ld2VzdC5taWQsIGxhc3RTZXE6IG5ld2VzdC5zZXEsIGxhc3RBdDogbmV3ZXN0LmF0IH0gc2F0aXNmaWVzIEN1cnNvcilcbiAgICB9XG4gIH1cblxuICAvKipcbiAgICogXHU4REQxXHU0RTAwXHU0RTJBXHU0RjVDXHU0RTFBXHVGRjFBXHU0RUZCXHU0RjU1XHU1RjAyXHU1RTM4XHU5MEZEXHU1M0VBXHU4QkIwXHU2NUU1XHU1RkQ3XHVGRjBDXHU0RkREXHU4QkMxXHU5NjFGXHU1MjE3XHU0RTBEXHU2NUFEXHUzMDAyXG4gICAqIEBwYXJhbSBqb2IgXHU0RjVDXHU0RTFBXHUzMDAyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxuICAgKi9cbiAgYXN5bmMgZnVuY3Rpb24gcnVuKGpvYjogeyBjaGF0SWQ6IHN0cmluZzsgcmVhc29uOiBCYWNrZmlsbFJlYXNvbiB9KTogUHJvbWlzZTx2b2lkPiB7XG4gICAgbGV0IGVycm9yID0gZmFsc2VcbiAgICB0cnkge1xuICAgICAgYXdhaXQgYmFja2ZpbGxDaGF0KGpvYilcbiAgICB9IGNhdGNoIChlcnIpIHtcbiAgICAgIGVycm9yID0gdHJ1ZVxuICAgICAgbG9nPy53YXJuKGBcdTU2REVcdTg4NjUgJHtqb2IuY2hhdElkfSBcdTVGMDJcdTVFMzhcdUZGMUEke2VyciBpbnN0YW5jZW9mIEVycm9yID8gZXJyLm1lc3NhZ2UgOiBTdHJpbmcoZXJyKX1gKVxuICAgIH0gZmluYWxseSB7XG4gICAgICBlbWl0RG9uZSh7IGNoYXRJZDogam9iLmNoYXRJZCwgcmVhc29uOiBqb2IucmVhc29uLCBlcnJvciB9KVxuICAgIH1cbiAgfVxuXG4gIHJldHVybiB7XG4gICAgZW5xdWV1ZShqb2I6IHsgY2hhdElkOiBzdHJpbmc7IHJlYXNvbjogQmFja2ZpbGxSZWFzb24gfSk6IHZvaWQge1xuICAgICAgdGFpbCA9IHRhaWwudGhlbigoKSA9PiBydW4oam9iKSlcbiAgICB9LFxuXG4gICAgb25Qcm9ncmVzcyhjYjogKHByb2dyZXNzOiBCYWNrZmlsbFByb2dyZXNzKSA9PiB2b2lkKTogdm9pZCB7XG4gICAgICBwcm9ncmVzc0Nicy5wdXNoKGNiKVxuICAgIH0sXG5cbiAgICBvbkRvbmUoY2I6IChkb25lOiBCYWNrZmlsbERvbmUpID0+IHZvaWQpOiB2b2lkIHtcbiAgICAgIGRvbmVDYnMucHVzaChjYilcbiAgICB9LFxuXG4gICAgYXN5bmMgaWRsZSgpOiBQcm9taXNlPHZvaWQ+IHtcbiAgICAgIGF3YWl0IHRhaWxcbiAgICB9LFxuICB9XG59XG4iLCAiLy8gTHVtYSBcdTAwQjcgXHU2RTM4XHU2ODA3XHU0RTBFXHU3RjNBXHU1M0UzXHU3Njg0XHU1QzBGXHU4QkZCXHU1MTk5XHU1QzAxXHU4OEM1XHVGRjA4XHU3RUFGXHU5MDNCXHU4RjkxXHVGRjBDXHU0RTBEXHU0RjlEXHU4RDU2IERTSCAvIE9uZUJvdFx1RkYwOVxuLy9cbi8vIFx1NEUyNFx1NEUyQVx1NjU4N1x1NEVGNlx1RkYxQVxuLy8gICBjdXJzb3JzLmpzb24gIFx1NkJDRlx1NEYxQVx1OEJERFx1NEUwMFx1NjgzQ1x1NkUzOFx1NjgwN1x1RkYwQ1x1NUU3M1x1OTRGQVx1NjIxMCB7IFwiZ3JvdXA6MTIzXCI6IHsgbGFzdE1pZCwgbGFzdFNlcSwgbGFzdEF0IH0gfVx1RkYwOFx1OEJCRVx1OEJBMSBcdTAwQTc1LjNcdUZGMDlcbi8vICAgZ2Fwcy5qc29uICAgICBcdTg4NjVcdTRFMERcdTU2REVcdTY3NjVcdTc2ODRcdTdGM0FcdTUzRTNcdTY1NzBcdTdFQzRcdUZGMENcdTU2REVcdTdCNTRcdTMwMENcdTRFM0FcdTRFQzBcdTRFNDhcdTY2RjRcdTY1RTkvXHU2N0QwXHU2QkI1XHU2NUY2XHU5NUY0XHU2Q0ExXHU2NzA5XHU0RTg2XHUzMDBEXHVGRjA4XHU4QkJFXHU4QkExIFx1MDBBNzUuNFx1RkYwOVxuLy9cbi8vIFx1OEJGQlx1NTE5OVx1NTNFM1x1NUY4NFx1RkYxQVx1OEY3RFx1NTE2NVx1NEUwMFx1NkIyMVx1OEZEQlx1NTE4NVx1NUI1OFx1RkYwQ1x1NkJDRlx1NkIyMVx1NTNEOFx1NjZGNFx1NjU3NFx1NEY1M1x1NTM5Rlx1NUI1MFx1ODQzRFx1NzZEOFx1RkYwOGNvcmUvc3RvcmUudHMgXHU3Njg0IHdyaXRlSnNvblx1RkYwOVx1RkYxQlxuLy8gXHU2NTg3XHU0RUY2XHU1MTk5XHU1NzRGXHU2NUY2XHU2MzA5XHU3QTdBXHU2NTcwXHU2MzZFXHU1OTA0XHU3NDA2XHU1RTc2XHU1NDRBXHU4QjY2XHVGRjBDXHU4RkRCXHU3QTBCXHU0RTBEXHU1RDI5XHUzMDAyXG5cbmltcG9ydCB7IGV4aXN0c1N5bmMgfSBmcm9tICdub2RlOmZzJ1xuaW1wb3J0IHsgam9pbiB9IGZyb20gJ25vZGU6cGF0aCdcblxuaW1wb3J0IHR5cGUgeyBMb2dTaW5rIH0gZnJvbSAnLi4vY29yZS9sb2dnZXIuanMnXG5pbXBvcnQgeyByZWFkSnNvbiwgd3JpdGVKc29uIH0gZnJvbSAnLi4vY29yZS9zdG9yZS5qcydcbmltcG9ydCB0eXBlIHsgQ3Vyc29yLCBHYXAgfSBmcm9tICcuL3R5cGVzLmpzJ1xuXG4vKiogXHU2RTM4XHU2ODA3XHU1MUZBXHU1M0UzXHVGRjFBXHU1NkRFXHU4ODY1IHdvcmtlciBcdTUzRUFcdTc1MjggZ2V0IC8gc2V0XHUzMDAyICovXG5leHBvcnQgaW50ZXJmYWNlIEN1cnNvclN0b3JlIHtcbiAgLyoqIFx1OEJGQlx1NjdEMFx1NEYxQVx1OEJERFx1NzY4NFx1NkUzOFx1NjgwN1x1RkYxQlx1NkNBMVx1NjcwOVx1OEZENFx1NTZERSBudWxsXHUzMDAyICovXG4gIGdldChjaGF0SWQ6IHN0cmluZyk6IEN1cnNvciB8IG51bGxcbiAgLyoqIFx1NTE5OVx1NjdEMFx1NEYxQVx1OEJERFx1NkUzOFx1NjgwN1x1NUU3Nlx1ODQzRFx1NzZEOFx1MzAwMiAqL1xuICBzZXQoY2hhdElkOiBzdHJpbmcsIGN1cnNvcjogQ3Vyc29yKTogdm9pZFxuICAvKiogXHU1MjIwXHU2Mzg5XHU2N0QwXHU0RjFBXHU4QkREXHU2RTM4XHU2ODA3XHU1RTc2XHU4NDNEXHU3NkQ4XHVGRjFCXHU2NzJDXHU2NzY1XHU2Q0ExXHU2NzA5XHU1QzMxXHU4RkQ0XHU1NkRFIGZhbHNlXHUzMDAyICovXG4gIHJlbW92ZShjaGF0SWQ6IHN0cmluZyk6IGJvb2xlYW5cbiAgLyoqIFx1NTIxN1x1NTFGQVx1NTE2OFx1OTBFOFx1NkUzOFx1NjgwN1x1RkYwQ1x1NjMwOSBsYXN0QXQgXHU5NjREXHU1RThGXHVGRjA4XHU2NzAwXHU4RkQxXHU2RDNCXHU4REMzXHU1NzI4XHU1MjREXHVGRjBDXHU0RjlCXHU1RjAwXHU2NzNBXHU1NkRFXHU4ODY1XHU2MzkyXHU0RjE4XHU1MTQ4XHU3RUE3XHVGRjA5XHUzMDAyICovXG4gIGxpc3QoKTogQXJyYXk8eyBjaGF0SWQ6IHN0cmluZyB9ICYgQ3Vyc29yPlxufVxuXG4vKiogXHU3RjNBXHU1M0UzXHU1MUZBXHU1M0UzXHUzMDAyICovXG5leHBvcnQgaW50ZXJmYWNlIEdhcFN0b3JlIHtcbiAgLyoqIFx1OEZGRFx1NTJBMFx1NEUwMFx1Njc2MVx1N0YzQVx1NTNFM1x1NUU3Nlx1ODQzRFx1NzZEOFx1MzAwMiAqL1xuICByZWNvcmQoZ2FwOiBHYXApOiB2b2lkXG4gIC8qKiBcdTZFMDVcdTdBN0FcdTY3RDBcdTRGMUFcdThCRERcdTc2ODRcdTdGM0FcdTUzRTNcdTVFNzZcdTg0M0RcdTc2RDhcdUZGMENcdThGRDRcdTU2REVcdTUyMjBcdTYzODlcdTc2ODRcdTY3NjFcdTY1NzBcdTMwMDIgKi9cbiAgY2xlYXIoY2hhdElkOiBzdHJpbmcpOiBudW1iZXJcbiAgLyoqIFx1NTIxN1x1NTFGQVx1N0YzQVx1NTNFM1x1RkYwOFx1NTNFRlx1NjMwOVx1NEYxQVx1OEJERFx1OEZDN1x1NkVFNFx1RkYwOVx1RkYwQ1x1NjMwOSBhdCBcdTUzNDdcdTVFOEZcdTMwMDIgKi9cbiAgbGlzdChjaGF0SWQ/OiBzdHJpbmcpOiBHYXBbXVxufVxuXG4vKiogXHU2MjUzXHU1RjAwXHU2RTM4XHU2ODA3IC8gXHU3RjNBXHU1M0UzXHU1QjU4XHU1MEE4XHU5NzAwXHU4OTgxXHU3Njg0XHU0RjlEXHU4RDU2XHUzMDAyICovXG5leHBvcnQgaW50ZXJmYWNlIFN0b3JlT3B0aW9ucyB7XG4gIC8qKiBcdTYzRDJcdTRFRjZcdTY1NzBcdTYzNkVcdTY4MzlcdTc2RUVcdTVGNTVcdUZGMDhjdXJzb3JzLmpzb24gLyBnYXBzLmpzb24gXHU3NkY0XHU2M0E1XHU4NDNEXHU1NzI4XHU1QjgzXHU0RTBCXHU5NzYyXHVGRjA5XHUzMDAyICovXG4gIGRhdGFEaXI6IHN0cmluZ1xuICAvKiogXHU2NUU1XHU1RkQ3XHU1MUZBXHU1M0UzXHVGRjFBXHU2NTg3XHU0RUY2XHU1MTk5XHU1NzRGXHU2NUY2XHU1NDRBXHU4QjY2XHUzMDAyICovXG4gIGxvZz86IExvZ1Npbmtcbn1cblxuLyoqIFx1NkUzOFx1NjgwN1x1NjU4N1x1NEVGNlx1NTE4NVx1NUJCOVx1RkYxQVx1NUU3M1x1OTRGQVx1NzY4NCBjaGF0SWQgXHUyMTkyIEN1cnNvclx1MzAwMiAqL1xudHlwZSBDdXJzb3JGaWxlID0gUmVjb3JkPHN0cmluZywgdW5rbm93bj5cblxuLyoqIFx1N0YzQVx1NTNFM1x1NjU4N1x1NEVGNlx1NTE4NVx1NUJCOVx1RkYxQVx1NEUwMFx1NEUyQVx1NjU3MFx1N0VDNFx1MzAwMiAqL1xuaW50ZXJmYWNlIEdhcEZpbGUge1xuICBnYXBzPzogdW5rbm93blxufVxuXG4vKipcbiAqIFx1NjI4QVx1NjcyQVx1NzdFNVx1NTAzQ1x1NjUzNlx1N0E4NFx1NjIxMFx1NjcwOVx1OTY1MFx1NjU3MFx1NUI1N1x1RkYwQ1x1OTc1RVx1NjU3MFx1NUI1N1x1OEZENFx1NTZERSBudWxsXHUzMDAyXG4gKiBAcGFyYW0gdmFsdWUgXHU1MzlGXHU1OUNCXHU1MDNDXHUzMDAyXG4gKiBAcmV0dXJucyBcdTY1NzBcdTVCNTdcdTYyMTYgbnVsbFx1MzAwMlxuICovXG5mdW5jdGlvbiBudW1iZXJPck51bGwodmFsdWU6IHVua25vd24pOiBudW1iZXIgfCBudWxsIHtcbiAgcmV0dXJuIHR5cGVvZiB2YWx1ZSA9PT0gJ251bWJlcicgJiYgTnVtYmVyLmlzRmluaXRlKHZhbHVlKSA/IHZhbHVlIDogbnVsbFxufVxuXG4vKipcbiAqIFx1NjI4QVx1NjU4N1x1NEVGNlx1OTFDQ1x1NzY4NFx1NEUwMFx1NjgzQ1x1NjUzNlx1N0E4NFx1NjIxMCBDdXJzb3JcdUZGMENcdTVCNTdcdTZCQjVcdTdDN0JcdTU3OEJcdTRFMERcdTVCRjlcdTRFMDBcdTVGOEJcdTYzMDlcdTlFRDhcdThCQTRcdTUwM0NcdTMwMDJcbiAqIEBwYXJhbSByYXcgXHU1MzlGXHU1OUNCXHU1MDNDXHUzMDAyXG4gKiBAcmV0dXJucyBcdTY1MzZcdTdBODRcdTU0MEVcdTc2ODRcdTZFMzhcdTY4MDdcdTMwMDJcbiAqL1xuZnVuY3Rpb24gbm9ybWFsaXplQ3Vyc29yKHJhdzogdW5rbm93bik6IEN1cnNvciB7XG4gIGNvbnN0IHNyYyA9IChyYXcgJiYgdHlwZW9mIHJhdyA9PT0gJ29iamVjdCcgPyByYXcgOiB7fSkgYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj5cbiAgcmV0dXJuIHtcbiAgICBsYXN0TWlkOiB0eXBlb2Ygc3JjLmxhc3RNaWQgPT09ICdzdHJpbmcnICYmIHNyYy5sYXN0TWlkICE9PSAnJyA/IHNyYy5sYXN0TWlkIDogbnVsbCxcbiAgICBsYXN0U2VxOiBudW1iZXJPck51bGwoc3JjLmxhc3RTZXEpLFxuICAgIGxhc3RBdDogbnVtYmVyT3JOdWxsKHNyYy5sYXN0QXQpID8/IDAsXG4gIH1cbn1cblxuLyoqXG4gKiBcdTYyOEFcdTY1ODdcdTRFRjZcdTkxQ0NcdTc2ODRcdTRFMDBcdTY3NjFcdTY1MzZcdTdBODRcdTYyMTAgR2FwXHVGRjBDXHU3RjNBXHU1MTczXHU5NTJFXHU1QjU3XHU2QkI1XHU3Njg0XHU3NkY0XHU2M0E1XHU0RTIyXHU1RjAzXHVGRjA4XHU4RkQ0XHU1NkRFIG51bGxcdUZGMDlcdTMwMDJcbiAqIEBwYXJhbSByYXcgXHU1MzlGXHU1OUNCXHU1MDNDXHUzMDAyXG4gKiBAcmV0dXJucyBcdTdGM0FcdTUzRTNcdTYyMTYgbnVsbFx1MzAwMlxuICovXG5mdW5jdGlvbiBub3JtYWxpemVHYXAocmF3OiB1bmtub3duKTogR2FwIHwgbnVsbCB7XG4gIGlmICghcmF3IHx8IHR5cGVvZiByYXcgIT09ICdvYmplY3QnKSByZXR1cm4gbnVsbFxuICBjb25zdCBzcmMgPSByYXcgYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj5cbiAgaWYgKHR5cGVvZiBzcmMuY2hhdElkICE9PSAnc3RyaW5nJyB8fCBzcmMuY2hhdElkID09PSAnJykgcmV0dXJuIG51bGxcbiAgaWYgKHR5cGVvZiBzcmMucmVhc29uICE9PSAnc3RyaW5nJykgcmV0dXJuIG51bGxcbiAgaWYgKHR5cGVvZiBzcmMuYXQgIT09ICdudW1iZXInIHx8ICFOdW1iZXIuaXNGaW5pdGUoc3JjLmF0KSkgcmV0dXJuIG51bGxcbiAgY29uc3QgYmYgPSBzcmMuYmYgPT09ICdncmFudCcgfHwgc3JjLmJmID09PSAncmVzdGFydCcgfHwgc3JjLmJmID09PSAncmVjb25uZWN0JyA/IHNyYy5iZiA6ICdncmFudCdcbiAgcmV0dXJuIHtcbiAgICBjaGF0SWQ6IHNyYy5jaGF0SWQsXG4gICAgYXQ6IHNyYy5hdCxcbiAgICByZWFzb246IHNyYy5yZWFzb24sXG4gICAgZnJvbU1pZDogdHlwZW9mIHNyYy5mcm9tTWlkID09PSAnc3RyaW5nJyA/IHNyYy5mcm9tTWlkIDogbnVsbCxcbiAgICBiZixcbiAgICBmcm9tQXQ6IG51bWJlck9yTnVsbChzcmMuZnJvbUF0KSxcbiAgICB0b0F0OiBudW1iZXJPck51bGwoc3JjLnRvQXQpLFxuICB9XG59XG5cbi8qKlxuICogXHU2MjUzXHU1RjAwXHU2RTM4XHU2ODA3XHU1QjU4XHU1MEE4XHVGRjFBXHU1NDJGXHU1MkE4XHU2NUY2XHU4RjdEXHU1MTY1IGN1cnNvcnMuanNvblx1RkYwQ1x1NTNEOFx1NjZGNFx1NTM3M1x1NjU3NFx1NEY1M1x1ODQzRFx1NzZEOFx1MzAwMlxuICogQHBhcmFtIG9wdGlvbnMgXHU4OUMxIFN0b3JlT3B0aW9uc1x1MzAwMlxuICogQHJldHVybnMgXHU2RTM4XHU2ODA3XHU1MUZBXHU1M0UzXHUzMDAyXG4gKi9cbmV4cG9ydCBmdW5jdGlvbiBvcGVuQ3Vyc29ycyhvcHRpb25zOiBTdG9yZU9wdGlvbnMpOiBDdXJzb3JTdG9yZSB7XG4gIGNvbnN0IGZpbGUgPSBqb2luKG9wdGlvbnMuZGF0YURpciwgJ2N1cnNvcnMuanNvbicpXG4gIGNvbnN0IGZhbGxiYWNrOiBDdXJzb3JGaWxlID0ge31cbiAgY29uc3QgcmF3ID0gcmVhZEpzb248Q3Vyc29yRmlsZT4oZmlsZSwgZmFsbGJhY2spXG4gIGlmIChyYXcgPT09IGZhbGxiYWNrICYmIGV4aXN0c1N5bmMoZmlsZSkpIG9wdGlvbnMubG9nPy53YXJuKGBjdXJzb3JzLmpzb24gXHU4QkZCXHU1M0Q2XHU1OTMxXHU4RDI1XHVGRjBDXHU1REYyXHU2MzA5XHU3QTdBXHU2RTM4XHU2ODA3XHU1OTA0XHU3NDA2XHVGRjFBJHtmaWxlfWApXG5cbiAgLyoqIFx1NTE4NVx1NUI1OFx1NzBFRFx1NjU3MFx1NjM2RVx1RkYxQXdvcmtlciBcdTZCQ0ZcdTk4NzVcdTkwRkRcdTg5ODEgZ2V0XHVGRjBDXHU0RTBEXHU3OEIwXHU3OEMxXHU3NkQ4XHUzMDAyICovXG4gIGNvbnN0IHRhYmxlID0gbmV3IE1hcDxzdHJpbmcsIEN1cnNvcj4oKVxuICBmb3IgKGNvbnN0IFtjaGF0SWQsIHZhbHVlXSBvZiBPYmplY3QuZW50cmllcyhyYXcgPz8ge30pKSB0YWJsZS5zZXQoY2hhdElkLCBub3JtYWxpemVDdXJzb3IodmFsdWUpKVxuXG4gIC8qKlxuICAgKiBcdTYyOEFcdTUxODVcdTVCNThcdTY1NzRcdTRGNTNcdTUxOTlcdTYyMTAgY3Vyc29ycy5qc29uXHVGRjA4XHU1MzlGXHU1QjUwXHU1MTk5XHVGRjA5XHUzMDAyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxuICAgKi9cbiAgZnVuY3Rpb24gcGVyc2lzdCgpOiB2b2lkIHtcbiAgICBjb25zdCBvdXQ6IFJlY29yZDxzdHJpbmcsIEN1cnNvcj4gPSB7fVxuICAgIGZvciAoY29uc3QgW2NoYXRJZCwgY3Vyc29yXSBvZiB0YWJsZSkgb3V0W2NoYXRJZF0gPSBjdXJzb3JcbiAgICB3cml0ZUpzb24oZmlsZSwgb3V0KVxuICB9XG5cbiAgcmV0dXJuIHtcbiAgICBnZXQoY2hhdElkOiBzdHJpbmcpOiBDdXJzb3IgfCBudWxsIHtcbiAgICAgIHJldHVybiB0YWJsZS5nZXQoY2hhdElkKSA/PyBudWxsXG4gICAgfSxcblxuICAgIHNldChjaGF0SWQ6IHN0cmluZywgY3Vyc29yOiBDdXJzb3IpOiB2b2lkIHtcbiAgICAgIHRhYmxlLnNldChjaGF0SWQsIG5vcm1hbGl6ZUN1cnNvcihjdXJzb3IpKVxuICAgICAgcGVyc2lzdCgpXG4gICAgfSxcblxuICAgIHJlbW92ZShjaGF0SWQ6IHN0cmluZyk6IGJvb2xlYW4ge1xuICAgICAgaWYgKCF0YWJsZS5kZWxldGUoY2hhdElkKSkgcmV0dXJuIGZhbHNlXG4gICAgICBwZXJzaXN0KClcbiAgICAgIHJldHVybiB0cnVlXG4gICAgfSxcblxuICAgIGxpc3QoKTogQXJyYXk8eyBjaGF0SWQ6IHN0cmluZyB9ICYgQ3Vyc29yPiB7XG4gICAgICByZXR1cm4gWy4uLnRhYmxlLmVudHJpZXMoKV0ubWFwKChbY2hhdElkLCBjdXJzb3JdKSA9PiAoeyBjaGF0SWQsIC4uLmN1cnNvciB9KSkuc29ydCgoYSwgYikgPT4gYi5sYXN0QXQgLSBhLmxhc3RBdClcbiAgICB9LFxuICB9XG59XG5cbi8qKlxuICogXHU2MjUzXHU1RjAwXHU3RjNBXHU1M0UzXHU1QjU4XHU1MEE4XHVGRjFBXHU1NDJGXHU1MkE4XHU2NUY2XHU4RjdEXHU1MTY1IGdhcHMuanNvblx1RkYwQ1x1OEZGRFx1NTJBMFx1NTM3M1x1NjU3NFx1NEY1M1x1ODQzRFx1NzZEOFx1MzAwMlxuICogQHBhcmFtIG9wdGlvbnMgXHU4OUMxIFN0b3JlT3B0aW9uc1x1MzAwMlxuICogQHJldHVybnMgXHU3RjNBXHU1M0UzXHU1MUZBXHU1M0UzXHUzMDAyXG4gKi9cbmV4cG9ydCBmdW5jdGlvbiBvcGVuR2FwcyhvcHRpb25zOiBTdG9yZU9wdGlvbnMpOiBHYXBTdG9yZSB7XG4gIGNvbnN0IGZpbGUgPSBqb2luKG9wdGlvbnMuZGF0YURpciwgJ2dhcHMuanNvbicpXG4gIGNvbnN0IGZhbGxiYWNrOiBHYXBGaWxlID0geyBnYXBzOiBbXSB9XG4gIGNvbnN0IHJhdyA9IHJlYWRKc29uPEdhcEZpbGU+KGZpbGUsIGZhbGxiYWNrKVxuICBpZiAocmF3ID09PSBmYWxsYmFjayAmJiBleGlzdHNTeW5jKGZpbGUpKSBvcHRpb25zLmxvZz8ud2FybihgZ2Fwcy5qc29uIFx1OEJGQlx1NTNENlx1NTkzMVx1OEQyNVx1RkYwQ1x1NURGMlx1NjMwOVx1N0E3QVx1N0YzQVx1NTNFM1x1NTkwNFx1NzQwNlx1RkYxQSR7ZmlsZX1gKVxuXG4gIC8qKiBcdTUxODVcdTVCNThcdTkxQ0NcdTc2ODRcdTdGM0FcdTUzRTNcdTUyMTdcdTg4NjhcdUZGMDhcdTYzMDlcdThGRkRcdTUyQTBcdTk4N0FcdTVFOEZcdUZGMDlcdTMwMDIgKi9cbiAgY29uc3QgaXRlbXM6IEdhcFtdID0gW11cbiAgaWYgKEFycmF5LmlzQXJyYXkocmF3Py5nYXBzKSkge1xuICAgIGZvciAoY29uc3QgdmFsdWUgb2YgcmF3LmdhcHMpIHtcbiAgICAgIGNvbnN0IGdhcCA9IG5vcm1hbGl6ZUdhcCh2YWx1ZSlcbiAgICAgIGlmIChnYXApIGl0ZW1zLnB1c2goZ2FwKVxuICAgIH1cbiAgfVxuXG4gIC8qKlxuICAgKiBcdTYyOEFcdTUxODVcdTVCNThcdTY1NzRcdTRGNTNcdTUxOTlcdTYyMTAgZ2Fwcy5qc29uXHVGRjA4XHU1MzlGXHU1QjUwXHU1MTk5XHVGRjA5XHUzMDAyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxuICAgKi9cbiAgZnVuY3Rpb24gcGVyc2lzdCgpOiB2b2lkIHtcbiAgICB3cml0ZUpzb24oZmlsZSwgeyBnYXBzOiBpdGVtcyB9KVxuICB9XG5cbiAgcmV0dXJuIHtcbiAgICByZWNvcmQoZ2FwOiBHYXApOiB2b2lkIHtcbiAgICAgIGNvbnN0IG5vcm1hbGl6ZWQgPSBub3JtYWxpemVHYXAoZ2FwKVxuICAgICAgaWYgKG5vcm1hbGl6ZWQgPT09IG51bGwpIHJldHVyblxuICAgICAgaXRlbXMucHVzaChub3JtYWxpemVkKVxuICAgICAgcGVyc2lzdCgpXG4gICAgfSxcblxuICAgIGNsZWFyKGNoYXRJZDogc3RyaW5nKTogbnVtYmVyIHtcbiAgICAgIGxldCByZW1vdmVkID0gMFxuICAgICAgZm9yIChsZXQgaSA9IGl0ZW1zLmxlbmd0aCAtIDE7IGkgPj0gMDsgaSAtPSAxKSB7XG4gICAgICAgIGlmIChpdGVtc1tpXT8uY2hhdElkICE9PSBjaGF0SWQpIGNvbnRpbnVlXG4gICAgICAgIGl0ZW1zLnNwbGljZShpLCAxKVxuICAgICAgICByZW1vdmVkICs9IDFcbiAgICAgIH1cbiAgICAgIGlmIChyZW1vdmVkID4gMCkgcGVyc2lzdCgpXG4gICAgICByZXR1cm4gcmVtb3ZlZFxuICAgIH0sXG5cbiAgICBsaXN0KGNoYXRJZD86IHN0cmluZyk6IEdhcFtdIHtcbiAgICAgIGNvbnN0IG91dCA9IGNoYXRJZCA9PT0gdW5kZWZpbmVkID8gWy4uLml0ZW1zXSA6IGl0ZW1zLmZpbHRlcigoZ2FwKSA9PiBnYXAuY2hhdElkID09PSBjaGF0SWQpXG4gICAgICByZXR1cm4gb3V0LnNvcnQoKGEsIGIpID0+IGEuYXQgLSBiLmF0KVxuICAgIH0sXG4gIH1cbn1cbiIsICIvLyBMdW1hIFx1MDBCNyBmZWVkIFx1NUI1OFx1NTBBOFx1RkYxQVx1NjM4OFx1Njc0M1x1NEYxQVx1OEJERFx1NzY4NFx1NTE2OFx1OTFDRlx1NEU4Qlx1NEVGNlx1RkYwQ1x1NjMwOVx1NTkyOVx1NTIwNlx1NzI0NyBhcHBlbmQtb25seVx1RkYwOFx1NjcyQ1x1NUM0Mlx1NEUwRFx1NEY5RFx1OEQ1NiBEU0ggLyBPbmVCb3RcdUZGMDlcbi8vXG4vLyBcdThCQkVcdThCQTFcdTg5QzFcdTMwMEFRUSBcdTZEODhcdTYwNkZcdTYzQTVcdTY1MzZcdTRFMEVcdTVCNThcdTUwQThcdTY3M0FcdTUyMzZcdTMwMEJcdTAwQTdcdTRFMDlcdUZGMUFcbi8vICAgLSBcdTRFMDBcdTg4NENcdTRFMDBcdTY3NjEgSlNPTlx1RkYwQ1x1ODQzRFx1NTcyOCA8ZGF0YURpcj4vZmVlZC9ZWVlZLU1NLURELmpzb25sXHVGRjBDXHU2MzA5XHU1MTk5XHU1MTY1XHU2NUY2XHU1MjNCXHU1MjA2XHU3MjQ3XHVGRjFCXG4vLyAgIC0gXHU4NDNEXHU3NkQ4XHU5ODdBXHU1RThGXHU2NjJGXHU1MjMwXHU4RkJFXHU5ODdBXHU1RThGXHVGRjBDXHU4QkZCXHU1M0Q2XHU3QUVGXHU0RTAwXHU1RjhCXHU2MzA5IGF0IFx1NjM5Mlx1NUU4Rlx1RkYwOFx1NTZERVx1ODg2NVx1NEYxQVx1NjNEMlx1NTE2NVx1NjZGNFx1NjVFOVx1NzY4NFx1NkQ4OFx1NjA2Rlx1RkYwOVx1RkYxQlxuLy8gICAtIFx1NUU0Mlx1N0I0OSBrZXkgPSBjaGF0SWQgKyAnIycgKyAobWlkIHx8IHNlcSB8fCBzaGExKGF0fHVpZHx0ZXh0KSlcdUZGMENcdTU2REVcdTg4NjVcdTRFMEVcdTVCOUVcdTY1RjZcdTZENDFcdTVGQzVcdTcxMzZcdTkxQ0RcdTUzRTBcdUZGMUJcbi8vICAgLSBcdTUxODVcdTVCNThcdTdGMTNcdTUxQjJcdTYyNzlcdTkxQ0ZcdTUxOTlcdUZGMDgyMDBtcyBcdTYyMTYgNTAgXHU2NzYxXHVGRjA5XHVGRjBDZmx1c2ggXHU4RDIzXHU0RUZCXHU0RUE0XHU3RUQ5XHU1QkJGXHU0RTNCXHU3NTFGXHU1NDdEXHU1NDY4XHU2NzFGXHVGRjBDXHU0RTBEXHU2MzAyIHByb2Nlc3Mub24oJ2V4aXQnKVx1RkYxQlxuLy8gICAtIFx1NTQyRlx1NTJBOFx1NjVGNlx1N0VEOVx1MzAwQ1x1NkNBMVx1NjcwOVx1NjM2Mlx1ODg0Q1x1N0VEM1x1NUMzRVx1MzAwRFx1NzY4NFx1NTIwNlx1NzI0N1x1ODg2NVx1NEUwMFx1NEUyQSAnXFxuJ1x1RkYwQ1x1OTA3Rlx1NTE0RFx1NUQyOVx1NkU4M1x1NzU1OVx1NEUwQlx1NzY4NFx1NTM0QVx1ODg0Q1x1NTQxRVx1NjM4OVx1OTFDRFx1NTQyRlx1NTQwRVx1NzY4NFx1N0IyQ1x1NEUwMFx1Njc2MVx1OEJCMFx1NUY1NVx1RkYxQlxuLy8gICAtIFx1NTM1NVx1OEZEQlx1N0EwQlx1NTE5OVx1NTA0N1x1OEJCRVx1RkYxQVx1NTkxQVx1NUI5RVx1NEY4Qlx1NEYxQVx1NjQ5RVx1NUU0Mlx1N0I0OVx1N0QyMlx1NUYxNVx1RkYwQ1x1NjcyQ1x1NUM0Mlx1NEUwRFx1NTA1QVx1NTIwNlx1NUUwM1x1NUYwRlx1MzAwMlxuXG5pbXBvcnQgeyBjcmVhdGVIYXNoIH0gZnJvbSAnbm9kZTpjcnlwdG8nXG5pbXBvcnQge1xuICBjbG9zZVN5bmMsXG4gIG1rZGlyU3luYyxcbiAgb3BlblN5bmMsXG4gIHJlYWRGaWxlU3luYyxcbiAgcmVhZGRpclN5bmMsXG4gIHJlYWRTeW5jLFxuICByZW5hbWVTeW5jLFxuICBzdGF0U3luYyxcbiAgdW5saW5rU3luYyxcbiAgd3JpdGVGaWxlU3luYyxcbiAgd3JpdGVTeW5jLFxufSBmcm9tICdub2RlOmZzJ1xuaW1wb3J0IHsgYXBwZW5kRmlsZSB9IGZyb20gJ25vZGU6ZnMvcHJvbWlzZXMnXG5pbXBvcnQgeyBqb2luIH0gZnJvbSAnbm9kZTpwYXRoJ1xuXG5pbXBvcnQgdHlwZSB7IExvZ1NpbmsgfSBmcm9tICcuLi9jb3JlL2xvZ2dlci5qcydcbmltcG9ydCB0eXBlIHsgRmVlZFJlY29yZCB9IGZyb20gJy4vdHlwZXMuanMnXG5cbi8qKiBcdTY1RTVcdTUyMDZcdTcyNDdcdTY1ODdcdTRFRjZcdTU0MERcdUZGMUFmZWVkL1lZWVktTU0tREQuanNvbmxcdTMwMDIgKi9cbmNvbnN0IFNIQVJEX1BBVFRFUk4gPSAvXlxcZHs0fS1cXGR7Mn0tXFxkezJ9XFwuanNvbmwkL1xuXG4vKiogXHU1NDJGXHU1MkE4XHU2NUY2XHU5MUNEXHU1RUZBXHU1RTQyXHU3QjQ5XHU3RDIyXHU1RjE1XHU1NkRFXHU2NTNFXHU3Njg0XHU2NzAwXHU4RkQxXHU1OTI5XHU2NTcwXHUzMDAyICovXG5jb25zdCBJTkRFWF9EQVlTID0gMlxuXG4vKiogXHU4QkZCXHU1M0Q2XHU2NUY2XHU3QjVCXHU5MDA5XHU3NTI4XHU3Njg0XHU0RTAwXHU3RUM0XHU2NzYxXHU0RUY2XHVGRjA4XHU1MTY4XHU5MEU4XHU1M0VGXHU5MDA5XHVGRjBDXHU5MEZEXHU3RUQ5XHU1QzMxXHU2NjJGXHU0RUE0XHU5NkM2XHVGRjA5XHUzMDAyICovXG5leHBvcnQgaW50ZXJmYWNlIFJlYWRPcHRpb25zIHtcbiAgLyoqIFx1OEQ3N1x1NTlDQlx1NEU4Qlx1NEVGNlx1NjVGNlx1OTVGNFx1RkYwOFx1NTQyQlx1RkYwOVx1MzAwMiAqL1xuICBmcm9tQXQ/OiBudW1iZXJcbiAgLyoqIFx1N0VEM1x1Njc1Rlx1NEU4Qlx1NEVGNlx1NjVGNlx1OTVGNFx1RkYwOFx1NTQyQlx1RkYwOVx1MzAwMiAqL1xuICB0b0F0PzogbnVtYmVyXG4gIC8qKiBcdTUzRUFcdTUzRDZcdTYzMDkgYXQgXHU1MzQ3XHU1RThGXHU1NDBFXHU3Njg0XHU2NzAwXHU1NDBFIGxpbWl0IFx1Njc2MVx1RkYwOFx1NTM3M1x1MzAwQ1x1NjcwMFx1OEZEMSBOIFx1Njc2MVx1MzAwRFx1RkYwOVx1MzAwMiAqL1xuICBsaW1pdD86IG51bWJlclxufVxuXG4vKiogZmVlZCBcdTUxRkFcdTUzRTNcdUZGMUFcdTUxOTlcdTUxNjVcdTMwMDFcdThCRkJcdTUzRDZcdTMwMDFcdTY0QTRcdTU2REVcdTU4OTNcdTc4OTFcdTMwMDFcdTUyMzdcdTc2RDhcdTMwMDIgKi9cbmV4cG9ydCBpbnRlcmZhY2UgRmVlZCB7XG4gIC8qKiBcdTVCOUVcdTY1RjZcdThERUZcdTVGODRcdUZGMUFcdTUzQkJcdTkxQ0RcdTU0MEVcdThGREJcdTdGMTNcdTUxQjJcdUZGMENcdThGRDRcdTU2REVcdTY1QjBcdTU4OUVcdTY3NjFcdTY1NzBcdUZGMDhcdTVFNDJcdTdCNDlcdTU0N0RcdTRFMkRcdTRFMERcdThCQTFcdUZGMDlcdTMwMDIgKi9cbiAgYXBwZW5kKHJlY3M6IEZlZWRSZWNvcmRbXSk6IG51bWJlclxuICAvKiogXHU1NkRFXHU4ODY1XHU4REVGXHU1Rjg0XHVGRjFBXHU1NDBDXHU0RTBBXHVGRjBDXHU4QkVEXHU0RTQ5XHU0RTBBXHU1RjNBXHU4QzAzXHUzMDBDXHU1REYyXHU3RUNGXHU2NzA5XHU1QzMxXHU4REYzXHU4RkM3XHUzMDBEXHUzMDAyICovXG4gIGFwcGVuZElmQWJzZW50KHJlY3M6IEZlZWRSZWNvcmRbXSk6IG51bWJlclxuICAvKiogXHU2MzA5XHU0RjFBXHU4QkREXHU4QkZCXHU1M0Q2XHVGRjFBXHU1M0VBXHU2MzA5IGNoYXRJZCBcdThGQzdcdTZFRTRcdUZGMENcdThGOTNcdTUxRkFcdTRFMDBcdTVGOEJcdTYzMDkgYXQgXHU1MzQ3XHU1RThGXHUzMDAyICovXG4gIHJlYWQoY2hhdElkOiBzdHJpbmcsIG9wdHM/OiBSZWFkT3B0aW9ucyk6IEZlZWRSZWNvcmRbXVxuICAvKiogXHU2NEE0XHU1NkRFXHU1ODkzXHU3ODkxXHVGRjFBXHU2MjhBXHU4QkU1XHU0RjFBXHU4QkREXHU4QkU1IG1pZCBcdTc2ODRcdTg4NENcdTY1MzlcdTYyMTAgcmVjYWxsZWQ6dHJ1ZVx1RkYwQ1x1NTM5Rlx1NjU4N1x1NEZERFx1NzU1OVx1RkYxQlx1NjI3RVx1NEUwRFx1NTIzMFx1OEZENFx1NTZERSBmYWxzZVx1MzAwMiAqL1xuICBtYXJrUmVjYWxsZWQoY2hhdElkOiBzdHJpbmcsIG1pZDogc3RyaW5nKTogYm9vbGVhblxuICAvKiogXHU2MzA5XHU0RjFBXHU4QkREXHU2RTA1XHU5NjY0XHVGRjFBXHU5MUNEXHU1MTk5XHU2NUU1XHU1MjA2XHU3MjQ3XHU1MjU0XHU5NjY0XHU4QkU1XHU0RjFBXHU4QkREXHU3Njg0XHU4ODRDXHVGRjA4XHU1MTQ4XHU1MTk5XHU0RTM0XHU2NUY2XHU2NTg3XHU0RUY2XHU1MThEXHU2NTM5XHU1NDBEXHVGRjA5XHVGRjBDXHU4RkQ0XHU1NkRFXHU1MjIwXHU5NjY0XHU2NzYxXHU2NTcwXHUzMDAyICovXG4gIHJlbW92ZUNoYXQoY2hhdElkOiBzdHJpbmcpOiBQcm9taXNlPG51bWJlcj5cbiAgLyoqIFx1NjI4QVx1N0YxM1x1NTFCMlx1NTE2OFx1OTBFOFx1ODQzRFx1NzZEOFx1RkYwOFx1NUU3Nlx1NTNEMVx1OEMwM1x1NzUyOFx1ODFFQVx1NTJBOFx1NjM5Mlx1OTYxRlx1RkYwQ1x1N0I0OVx1NzY4NFx1NjYyRlx1OTYxRlx1NTIxN1x1NUMzRVx1RkYwOVx1MzAwMiAqL1xuICBmbHVzaCgpOiBQcm9taXNlPHZvaWQ+XG4gIC8qKiBcdThGRDBcdTg4NENcdTY1RjZcdTRGNTNcdTY4QzBcdTY1NzBcdTVCNTdcdUZGMUFcdThCRkJcdTUzRDZcdTkwNDdcdTUyMzBcdTc2ODRcdTU3NEZcdTg4NENcdTY1NzBcdTMwMDFcdTY3MkFcdTg0M0RcdTc2RDhcdTY3NjFcdTY1NzBcdTMwMDFcdTY1RTVcdTUyMDZcdTcyNDdcdTRFMkFcdTY1NzBcdTMwMDIgKi9cbiAgc3RhdHMoKTogeyBiYWRMaW5lczogbnVtYmVyOyBidWZmZXJlZDogbnVtYmVyOyBmaWxlczogbnVtYmVyIH1cbiAgLyoqIFx1NTA1Q1x1NUI5QVx1NjVGNlx1NTY2OFx1NUU3Nlx1NUYzQVx1NTIzNiBmbHVzaFx1RkYwQ1x1NEU0Qlx1NTQwRVx1NEUwRFx1NTE4RFx1NTE5OVx1NzZEOFx1MzAwMiAqL1xuICBjbG9zZSgpOiBQcm9taXNlPHZvaWQ+XG59XG5cbi8qKiBcdTYyNTNcdTVGMDAgZmVlZCBcdTk3MDBcdTg5ODFcdTc2ODRcdTRGOURcdThENTZcdTMwMDIgKi9cbmV4cG9ydCBpbnRlcmZhY2UgT3BlbkZlZWRPcHRpb25zIHtcbiAgLyoqIFx1NjNEMlx1NEVGNlx1NjU3MFx1NjM2RVx1NjgzOVx1NzZFRVx1NUY1NVx1RkYxQlx1NjVFNVx1NTIwNlx1NzI0N1x1NUI5RVx1OTY0NVx1ODQzRFx1NTcyOCA8ZGF0YURpcj4vZmVlZC8gXHU0RTBCXHUzMDAyICovXG4gIGRhdGFEaXI6IHN0cmluZ1xuICAvKiogXHU1M0Q2XHU1RjUzXHU1MjREXHU2NUY2XHU1MjNCXHVGRjBDXHU5RUQ4XHU4QkE0IERhdGUubm93XHVGRjFCXHU2RDRCXHU4QkQ1XHU2Q0U4XHU1MTY1XHU1MDQ3XHU2NUY2XHU5NDlGXHVGRjA4XHU1MjA2XHU3MjQ3XHU2NUU1XHU2NzFGXHUzMDAxXHU0RkREXHU3NTU5XHU2NzFGXHU5MEZEXHU5NzYwXHU1QjgzXHVGRjA5XHUzMDAyICovXG4gIG5vdz86ICgpID0+IG51bWJlclxuICAvKiogXHU1QjlBXHU2NUY2XHU1MjM3XHU3NkQ4XHU5NUY0XHU5Njk0XHVGRjA4bXNcdUZGMDlcdUZGMENcdTlFRDhcdThCQTQgMjAwXHUzMDAyICovXG4gIGZsdXNoSW50ZXJ2YWxNcz86IG51bWJlclxuICAvKiogXHU3RjEzXHU1MUIyXHU1MjMwXHU1OTFBXHU1QzExXHU2NzYxXHU3QUNCXHU1MzczXHU1MjM3XHU3NkQ4XHVGRjBDXHU5RUQ4XHU4QkE0IDUwXHUzMDAyICovXG4gIGZsdXNoVGhyZXNob2xkPzogbnVtYmVyXG4gIC8qKiBcdTY1RTVcdTUyMDZcdTcyNDdcdTRGRERcdTc1NTlcdTU5MjlcdTY1NzBcdUZGMENcdTlFRDhcdThCQTQgMzBcdUZGMUJcdThEODVcdTY3MUZcdTU3MjhcdTU0MkZcdTUyQThcdTU0OENcdThERThcdTU5MjlcdTY1RjZcdTUyMjBcdTk2NjRcdTMwMDIgKi9cbiAgcmV0ZW50aW9uRGF5cz86IG51bWJlclxuICAvKiogXHU2NUU1XHU1RkQ3XHU1MUZBXHU1M0UzXHVGRjFBXHU1MjM3XHU3NkQ4XHU1OTMxXHU4RDI1XHUzMDAxXHU2RTA1XHU3NDA2XHU1OTMxXHU4RDI1XHU2NUY2XHU1NDRBXHU4QjY2XHUzMDAyICovXG4gIGxvZz86IExvZ1Npbmtcbn1cblxuLyoqIFx1N0YxM1x1NTFCMlx1OTFDQ1x1NzY4NFx1NEUwMFx1Njc2MVx1RkYxQVx1NUUyNlx1NEUwQVx1NTE5OVx1NTE2NVx1NUY1M1x1NTkyOVx1RkYwQ1x1NEZERFx1OEJDMVx1OERFOFx1NTkyOSBmbHVzaCBcdTRFQ0RcdTgwRkRcdTUyMDZcdTUyMzBcdTZCNjNcdTc4NkVcdTUyMDZcdTcyNDdcdTMwMDIgKi9cbmludGVyZmFjZSBQZW5kaW5nIHtcbiAgcmVjOiBGZWVkUmVjb3JkXG4gIGRheTogc3RyaW5nXG59XG5cbi8qKlxuICogXHU1RTQyXHU3QjQ5XHU5NTJFXHVGRjFBY2hhdElkICsgJyMnICsgKG1pZCB8fCBzZXEgfHwgc2hhMShhdHx1aWR8dGV4dCkpXHUzMDAyXG4gKiBcdTRFMDlcdTdFQTdcdTU2REVcdTkwMDBcdTRGRERcdThCQzFcdTMwMENtaWQgXHU3RjNBXHU1OTMxXHU5MDAwIHNlcVx1RkYwQ1x1NEUyNFx1ODAwNVx1OTBGRFx1N0YzQVx1NTkzMVx1OTAwMFx1NTE4NVx1NUJCOVx1NTRDOFx1NUUwQ1x1MzAwRFx1MzAwMlxuICogQHBhcmFtIHJlYyBmZWVkIFx1OEJCMFx1NUY1NVx1MzAwMlxuICogQHJldHVybnMgXHU1RTQyXHU3QjQ5XHU5NTJFXHUzMDAyXG4gKi9cbmV4cG9ydCBmdW5jdGlvbiBpZGVtcG90ZW5jeUtleShyZWM6IEZlZWRSZWNvcmQpOiBzdHJpbmcge1xuICBjb25zdCBpZCA9XG4gICAgcmVjLm1pZCB8fFxuICAgIChyZWMuc2VxICE9PSBudWxsID8gU3RyaW5nKHJlYy5zZXEpIDogY3JlYXRlSGFzaCgnc2hhMScpLnVwZGF0ZShgJHtyZWMuYXR9fCR7cmVjLnVpZH18JHtyZWMudGV4dH1gKS5kaWdlc3QoJ2hleCcpKVxuICByZXR1cm4gYCR7cmVjLmNoYXRJZH0jJHtpZH1gXG59XG5cbi8qKlxuICogXHU2MjhBXHU2QkVCXHU3OUQyXHU2NUY2XHU5NUY0XHU2MjMzXHU2ODNDXHU1RjBGXHU1MzE2XHU2MjEwXHU2NzJDXHU1NzMwXHU2NUU1XHU2NzFGXHVGRjA4eXl5eS1NTS1kZFx1RkYwOVx1RkYwQ1x1NTIwNlx1NzI0N1x1NjU4N1x1NEVGNlx1NTQwRFx1NzUyOFx1MzAwMlxuICogQHBhcmFtIHRzIFx1NkJFQlx1NzlEMlx1NjVGNlx1OTVGNFx1NjIzM1x1MzAwMlxuICogQHJldHVybnMgXHU2NzJDXHU1NzMwXHU2NUU1XHU2NzFGXHU1QjU3XHU3QjI2XHU0RTMyXHUzMDAyXG4gKi9cbmZ1bmN0aW9uIGRheUtleSh0czogbnVtYmVyKTogc3RyaW5nIHtcbiAgY29uc3QgZCA9IG5ldyBEYXRlKHRzKVxuICBjb25zdCBwYWQgPSAobjogbnVtYmVyKTogc3RyaW5nID0+IFN0cmluZyhuKS5wYWRTdGFydCgyLCAnMCcpXG4gIHJldHVybiBgJHtkLmdldEZ1bGxZZWFyKCl9LSR7cGFkKGQuZ2V0TW9udGgoKSArIDEpfS0ke3BhZChkLmdldERhdGUoKSl9YFxufVxuXG4vKipcbiAqIFx1ODlFM1x1Njc5MFx1NEUwMFx1ODg0QyBKU09OTFx1RkYxQlx1N0E3QVx1ODg0Q1x1OEZENFx1NTZERSBudWxsIFx1NEUxNFx1NEUwRFx1N0I5N1x1NTc0Rlx1ODg0Q1x1RkYwQ1x1N0VEM1x1Njc4NFx1NEUwRFx1NUJGOVx1OEZENFx1NTZERSBudWxsIFx1NEUxNFx1N0I5N1x1NTc0Rlx1ODg0Q1x1MzAwMlxuICogQHBhcmFtIGxpbmUgXHU0RTAwXHU4ODRDXHU1MzlGXHU2NTg3XHUzMDAyXG4gKiBAcmV0dXJucyBcdThCQjBcdTVGNTVcdTYyMTYgbnVsbFx1MzAwMlxuICovXG5mdW5jdGlvbiBwYXJzZUxpbmUobGluZTogc3RyaW5nKTogRmVlZFJlY29yZCB8IG51bGwge1xuICBpZiAobGluZS50cmltKCkgPT09ICcnKSByZXR1cm4gbnVsbFxuICB0cnkge1xuICAgIGNvbnN0IHZhbHVlID0gSlNPTi5wYXJzZShsaW5lKSBhcyBGZWVkUmVjb3JkXG4gICAgaWYgKHZhbHVlICYmIHR5cGVvZiB2YWx1ZS5jaGF0SWQgPT09ICdzdHJpbmcnICYmIHR5cGVvZiB2YWx1ZS5hdCA9PT0gJ251bWJlcicpIHJldHVybiB2YWx1ZVxuICB9IGNhdGNoIHtcbiAgICAvLyBcdTUzNEFcdTg4NENcdTUxOTlcdTUxNjVcdTY2MkZcdTVEMjlcdTZFODNcdTU0MEVcdTc2ODRcdTZCNjNcdTVFMzhcdTczQjBcdThDNjFcdUZGMENcdTRFQTRcdTdFRDlcdThDMDNcdTc1MjhcdTY1QjlcdThCQTFcdTY1NzBcbiAgfVxuICByZXR1cm4gbnVsbFxufVxuXG4vKipcbiAqIFx1NjI1M1x1NUYwMCBmZWVkXHVGRjFBXHU3ODZFXHU0RkREXHU3NkVFXHU1RjU1XHU1QjU4XHU1NzI4XHUzMDAxXHU2RTA1XHU3NDA2XHU4RDg1XHU2NzFGXHU1MjA2XHU3MjQ3XHUzMDAxXHU5MUNEXHU2NTNFXHU2NzAwXHU4RkQxXHU0RTI0XHU1OTI5XHU5MUNEXHU1RUZBXHU1RTQyXHU3QjQ5XHU3RDIyXHU1RjE1XHUzMDAyXG4gKiBAcGFyYW0gb3B0aW9ucyBcdTg5QzEgT3BlbkZlZWRPcHRpb25zXHUzMDAyXG4gKiBAcmV0dXJucyBmZWVkIFx1NTFGQVx1NTNFM1x1MzAwMlxuICovXG5leHBvcnQgZnVuY3Rpb24gb3BlbkZlZWQob3B0aW9uczogT3BlbkZlZWRPcHRpb25zKTogRmVlZCB7XG4gIGNvbnN0IG5vdyA9IG9wdGlvbnMubm93ID8/IERhdGUubm93XG4gIGNvbnN0IGZsdXNoSW50ZXJ2YWxNcyA9IG9wdGlvbnMuZmx1c2hJbnRlcnZhbE1zID8/IDIwMFxuICBjb25zdCBmbHVzaFRocmVzaG9sZCA9IG9wdGlvbnMuZmx1c2hUaHJlc2hvbGQgPz8gNTBcbiAgY29uc3QgcmV0ZW50aW9uRGF5cyA9IE1hdGgubWF4KDEsIG9wdGlvbnMucmV0ZW50aW9uRGF5cyA/PyAzMClcbiAgY29uc3QgbG9nID0gb3B0aW9ucy5sb2dcbiAgY29uc3QgZmVlZERpciA9IGpvaW4ob3B0aW9ucy5kYXRhRGlyLCAnZmVlZCcpXG4gIG1rZGlyU3luYyhmZWVkRGlyLCB7IHJlY3Vyc2l2ZTogdHJ1ZSB9KVxuXG4gIC8qKiBcdTVFNDJcdTdCNDlcdTdEMjJcdTVGMTVcdUZGMUFcdTUzRUFcdTRGRERcdTc1NTlcdTY3MDBcdThGRDFcdTRFMjRcdTU5MjlcdTc2ODQga2V5XHVGRjBDXHU1NDJGXHU1MkE4XHU2NUY2XHU5MUNEXHU2NTNFXHU5MUNEXHU1RUZBXHUzMDAyICovXG4gIGNvbnN0IGluZGV4ID0gbmV3IFNldDxzdHJpbmc+KClcbiAgLyoqIFx1NUY4NVx1NTE5OVx1N0YxM1x1NTFCMlx1MzAwMiAqL1xuICBjb25zdCBidWZmZXI6IFBlbmRpbmdbXSA9IFtdXG4gIC8qKiBcdTZCNjNcdTU3MjhcdTUxOTlcdTUxNjVcdTc4QzFcdTc2RDhcdTc2ODRcdTRFMDBcdTYyNzlcdUZGMDhcdThCRkJcdTUzRDZcdTY1RjZcdTg5ODFcdTU0MDhcdTVFNzZcdUZGMENcdTkwN0ZcdTUxNERcdTUyMUEgZmx1c2ggXHU1QzMxXHUzMDBDXHU2RDg4XHU1OTMxXHUzMDBEXHVGRjA5XHUzMDAyICovXG4gIGNvbnN0IGluZmxpZ2h0OiBGZWVkUmVjb3JkW10gPSBbXVxuICAvKiogXHU4QkZCXHU1M0Q2XHU2NUY2XHU5MDQ3XHU1MjMwXHU3Njg0XHU1NzRGXHU4ODRDXHVGRjA4ZmlsZSNsaW5lIFx1NTNCQlx1OTFDRFx1RkYwQ1x1OTFDRFx1NTkwRCByZWFkIFx1NEUwRFx1OTFDRFx1NTkwRFx1OEJBMVx1NjU3MFx1RkYwOVx1MzAwMiAqL1xuICBjb25zdCBiYWRLZXlzID0gbmV3IFNldDxzdHJpbmc+KClcbiAgLyoqIFx1NTE5OVx1NTE2NVx1OTAxNFx1NEUyRFx1ODhBQlx1NjRBNFx1NTZERVx1NzY4NFx1OEJCMFx1NUY1NVx1RkYwQ1x1N0I0OVx1OEZEOVx1NjI3OVx1NTE5OVx1NUI4Q1x1NTE4RFx1ODg2NVx1NTg5M1x1Nzg5MVx1MzAwMiAqL1xuICBjb25zdCBwZW5kaW5nUmVjYWxsID0gbmV3IE1hcDxzdHJpbmcsIHsgY2hhdElkOiBzdHJpbmc7IG1pZDogc3RyaW5nIH0+KClcbiAgLyoqIFx1NTE5OVx1NzZEOFx1OTYxRlx1NTIxN1x1RkYxQVx1NjI0MFx1NjcwOVx1NjI3OVx1NkIyMVx1NEUzMlx1ODg0Q1x1NjI2N1x1ODg0Q1x1RkYwQ1x1NEZERFx1OEJDMVx1ODQzRFx1NzZEOFx1OTg3QVx1NUU4Rlx1MzAwMiAqL1xuICBsZXQgd3JpdGluZzogUHJvbWlzZTx2b2lkPiA9IFByb21pc2UucmVzb2x2ZSgpXG4gIC8qKiBcdTVCOUFcdTY1RjZcdTUyMzdcdTc2RDhcdTUzRTVcdTY3QzRcdTMwMDIgKi9cbiAgbGV0IHRpbWVyOiBSZXR1cm5UeXBlPHR5cGVvZiBzZXRUaW1lb3V0PiB8IG51bGwgPSBudWxsXG4gIGxldCBjbG9zZWQgPSBmYWxzZVxuXG4gIC8qKlxuICAgKiBcdTUyMTdcdTUxRkFcdTVGNTNcdTUyNERcdTYyNDBcdTY3MDlcdTY1RTVcdTUyMDZcdTcyNDdcdTY1ODdcdTRFRjZcdTU0MERcdUZGMDhcdTUzNDdcdTVFOEYgPSBcdTY1RjZcdTk1RjRcdTUzNDdcdTVFOEZcdUZGMDlcdTMwMDJcbiAgICogQHJldHVybnMgXHU2NTg3XHU0RUY2XHU1NDBEXHU2NTcwXHU3RUM0XHUzMDAyXG4gICAqL1xuICBmdW5jdGlvbiBzaGFyZE5hbWVzKCk6IHN0cmluZ1tdIHtcbiAgICB0cnkge1xuICAgICAgcmV0dXJuIHJlYWRkaXJTeW5jKGZlZWREaXIpXG4gICAgICAgIC5maWx0ZXIoKG5hbWUpID0+IFNIQVJEX1BBVFRFUk4udGVzdChuYW1lKSlcbiAgICAgICAgLnNvcnQoKVxuICAgIH0gY2F0Y2gge1xuICAgICAgcmV0dXJuIFtdXG4gICAgfVxuICB9XG5cbiAgLyoqXG4gICAqIFx1OEJGQlx1NEUwMFx1NEUyQVx1NjVFNVx1NTIwNlx1NzI0N1x1NzY4NFx1NTE2OFx1OTBFOFx1ODg0Q1x1RkYwOFx1OEJGQlx1NEUwRFx1NTIzMFx1NUMzMVx1NUY1M1x1N0E3QVx1NjU4N1x1NEVGNlx1RkYwOVx1MzAwMlxuICAgKiBAcGFyYW0gbmFtZSBcdTUyMDZcdTcyNDdcdTY1ODdcdTRFRjZcdTU0MERcdTMwMDJcbiAgICogQHJldHVybnMgXHU4ODRDXHU2NTcwXHU3RUM0XHUzMDAyXG4gICAqL1xuICBmdW5jdGlvbiByZWFkU2hhcmQobmFtZTogc3RyaW5nKTogc3RyaW5nW10ge1xuICAgIHRyeSB7XG4gICAgICByZXR1cm4gcmVhZEZpbGVTeW5jKGpvaW4oZmVlZERpciwgbmFtZSksICd1dGY4Jykuc3BsaXQoJ1xcbicpXG4gICAgfSBjYXRjaCB7XG4gICAgICByZXR1cm4gW11cbiAgICB9XG4gIH1cblxuICAvKipcbiAgICogXHU0RkREXHU4QkMxXHU1MjA2XHU3MjQ3XHU0RUU1XHU2MzYyXHU4ODRDXHU3RUQzXHU1QzNFXHVGRjFBXHU1RDI5XHU2RTgzXHU1M0VGXHU4MEZEXHU3NTU5XHU0RTBCXHU2Q0ExXHU2NzA5XHU2MzYyXHU4ODRDXHU3Njg0XHU1MzRBXHU4ODRDXHVGRjBDXHU5MUNEXHU1NDJGXHU1NDBFXHU2NUIwXHU4QkIwXHU1RjU1XHU0RjFBXHU3NkY0XHU2M0E1XHU3Qzk4XHU1NzI4XHU1QjgzXHU1NDBFXHU5NzYyXHVGRjBDXG4gICAqIFx1OEZERVx1NUUyNlx1NjI4QVx1OTFDRFx1NTQyRlx1NTQwRVx1NzY4NFx1N0IyQ1x1NEUwMFx1Njc2MVx1NEU1Rlx1NTNEOFx1NjIxMFx1NTc0Rlx1ODg0Q1x1ODAwQ1x1NkMzOFx1NEU0NVx1NEUyMlx1NTkzMVx1MzAwMlx1OEZEOVx1OTFDQ1x1NTNFQVx1ODg2NVx1NEUwMFx1NEUyQSAnXFxuJ1x1RkYwQ1x1NEUwRFx1NjUzOVx1NTJBOFx1NEVGQlx1NEY1NVx1NURGMlx1NjcwOVx1NTE4NVx1NUJCOVx1MzAwMlxuICAgKiBAcGFyYW0gbmFtZSBcdTUyMDZcdTcyNDdcdTY1ODdcdTRFRjZcdTU0MERcdTMwMDJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXG4gICAqL1xuICBmdW5jdGlvbiBlbnN1cmVUcmFpbGluZ05ld2xpbmUobmFtZTogc3RyaW5nKTogdm9pZCB7XG4gICAgY29uc3QgcGF0aCA9IGpvaW4oZmVlZERpciwgbmFtZSlcbiAgICBsZXQgZmQ6IG51bWJlciB8IG51bGwgPSBudWxsXG4gICAgdHJ5IHtcbiAgICAgIGNvbnN0IHNpemUgPSBzdGF0U3luYyhwYXRoKS5zaXplXG4gICAgICBpZiAoc2l6ZSA9PT0gMCkgcmV0dXJuXG4gICAgICBmZCA9IG9wZW5TeW5jKHBhdGgsICdyKycpXG4gICAgICBjb25zdCBsYXN0ID0gQnVmZmVyLmFsbG9jKDEpXG4gICAgICByZWFkU3luYyhmZCwgbGFzdCwgMCwgMSwgc2l6ZSAtIDEpXG4gICAgICBpZiAobGFzdFswXSA9PT0gMHgwYSkgcmV0dXJuXG4gICAgICB3cml0ZVN5bmMoZmQsICdcXG4nLCBzaXplKVxuICAgICAgbG9nPy53YXJuKGBmZWVkIFx1NTIwNlx1NzI0NyAke25hbWV9IFx1NjcyQlx1NUMzRVx1N0YzQVx1NjM2Mlx1ODg0Q1x1RkYwOFx1NzU5MVx1NEYzQ1x1NUQyOVx1NkU4M1x1NTM0QVx1ODg0Q1x1RkYwOVx1RkYwQ1x1NURGMlx1ODg2NVx1NjM2Mlx1ODg0Q1x1OTY5NFx1NzlCQlx1RkYwQ1x1OEJGQlx1NTNENlx1NjVGNlx1NEYxQVx1OERGM1x1OEZDN1x1OEJFNVx1ODg0Q2ApXG4gICAgfSBjYXRjaCAoZXJyKSB7XG4gICAgICBsb2c/Lndhcm4oYGZlZWQgXHU1MjA2XHU3MjQ3XHU4ODY1XHU2MzYyXHU4ODRDXHU1OTMxXHU4RDI1XHVGRjFBJHtuYW1lfSAke2VyciBpbnN0YW5jZW9mIEVycm9yID8gZXJyLm1lc3NhZ2UgOiBTdHJpbmcoZXJyKX1gKVxuICAgIH0gZmluYWxseSB7XG4gICAgICBpZiAoZmQgIT09IG51bGwpIGNsb3NlU3luYyhmZClcbiAgICB9XG4gIH1cblxuICAvKipcbiAgICogXHU1MjIwXHU5NjY0XHU4RDg1XHU4RkM3XHU0RkREXHU3NTU5XHU2NzFGXHU3Njg0XHU2NUU1XHU1MjA2XHU3MjQ3XHUzMDAyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxuICAgKi9cbiAgZnVuY3Rpb24gY2xlYW51cCgpOiB2b2lkIHtcbiAgICBjb25zdCBrZWVwID0gbmV3IFNldDxzdHJpbmc+KClcbiAgICBmb3IgKGxldCBpID0gMDsgaSA8IHJldGVudGlvbkRheXM7IGkgKz0gMSkga2VlcC5hZGQoZGF5S2V5KG5vdygpIC0gaSAqIDg2XzQwMF8wMDApKVxuICAgIGZvciAoY29uc3QgbmFtZSBvZiBzaGFyZE5hbWVzKCkpIHtcbiAgICAgIGlmIChrZWVwLmhhcyhuYW1lLnNsaWNlKDAsIDEwKSkpIGNvbnRpbnVlXG4gICAgICB0cnkge1xuICAgICAgICB1bmxpbmtTeW5jKGpvaW4oZmVlZERpciwgbmFtZSkpXG4gICAgICB9IGNhdGNoIHtcbiAgICAgICAgbG9nPy53YXJuKGBmZWVkIFx1NTIwNlx1NzI0N1x1NTIyMFx1OTY2NFx1NTkzMVx1OEQyNVx1RkYwQ1x1NEZERFx1NzU1OVx1RkYxQSR7bmFtZX1gKVxuICAgICAgfVxuICAgIH1cbiAgfVxuXG4gIC8qKlxuICAgKiBcdTkxQ0RcdTY1M0VcdTY3MDBcdThGRDFcdTRFMjRcdTU5MjlcdTc2ODRcdTUyMDZcdTcyNDdcdUZGMENcdTkxQ0RcdTVFRkFcdTVFNDJcdTdCNDlcdTdEMjJcdTVGMTVcdUZGMDhcdTU3NEZcdTg4NENcdThERjNcdThGQzdcdUZGMENcdTRFMERcdTU0NEFcdThCNjZcdTUyMzdcdTVDNEZcdUZGMDlcdTMwMDJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXG4gICAqL1xuICBmdW5jdGlvbiByZWJ1aWxkSW5kZXgoKTogdm9pZCB7XG4gICAgY29uc3QgcmVjZW50ID0gbmV3IFNldDxzdHJpbmc+KClcbiAgICBmb3IgKGxldCBpID0gMDsgaSA8IElOREVYX0RBWVM7IGkgKz0gMSkgcmVjZW50LmFkZChkYXlLZXkobm93KCkgLSBpICogODZfNDAwXzAwMCkpXG4gICAgZm9yIChjb25zdCBuYW1lIG9mIHNoYXJkTmFtZXMoKSkge1xuICAgICAgaWYgKCFyZWNlbnQuaGFzKG5hbWUuc2xpY2UoMCwgMTApKSkgY29udGludWVcbiAgICAgIGZvciAoY29uc3QgbGluZSBvZiByZWFkU2hhcmQobmFtZSkpIHtcbiAgICAgICAgY29uc3QgcmVjID0gcGFyc2VMaW5lKGxpbmUpXG4gICAgICAgIGlmIChyZWMpIGluZGV4LmFkZChpZGVtcG90ZW5jeUtleShyZWMpKVxuICAgICAgfVxuICAgIH1cbiAgfVxuXG4gIC8qKlxuICAgKiBcdTU3MjhcdTY1RTVcdTUyMDZcdTcyNDdcdTkxQ0NcdTYyN0VcdTUyMzBcdTY3RDBcdTY3NjFcdTZEODhcdTYwNkZcdTVFNzZcdTYyOEEgcmVjYWxsZWQgXHU2NTM5XHU2MjEwIHRydWVcdUZGMDhcdTUxNDhcdTUxOTlcdTRFMzRcdTY1RjZcdTY1ODdcdTRFRjZcdTUxOERcdTY1MzlcdTU0MERcdUZGMDlcdTMwMDJcbiAgICogQHBhcmFtIGNoYXRJZCBcdTRGMUFcdThCREQgaWRcdTMwMDJcbiAgICogQHBhcmFtIG1pZCBcdTZEODhcdTYwNkYgaWRcdTMwMDJcbiAgICogQHJldHVybnMgXHU2MjdFXHU1MjMwXHU1RTc2XHU1OTA0XHU3NDA2XHU4RkQ0XHU1NkRFIHRydWVcdTMwMDJcbiAgICovXG4gIGZ1bmN0aW9uIHBhdGNoU2hhcmQoY2hhdElkOiBzdHJpbmcsIG1pZDogc3RyaW5nKTogYm9vbGVhbiB7XG4gICAgZm9yIChjb25zdCBuYW1lIG9mIHNoYXJkTmFtZXMoKS5yZXZlcnNlKCkpIHtcbiAgICAgIGNvbnN0IHBhdGggPSBqb2luKGZlZWREaXIsIG5hbWUpXG4gICAgICBsZXQgdGV4dDogc3RyaW5nXG4gICAgICB0cnkge1xuICAgICAgICB0ZXh0ID0gcmVhZEZpbGVTeW5jKHBhdGgsICd1dGY4JylcbiAgICAgIH0gY2F0Y2gge1xuICAgICAgICBjb250aW51ZVxuICAgICAgfVxuICAgICAgY29uc3QgbGluZXMgPSB0ZXh0LnNwbGl0KCdcXG4nKVxuICAgICAgbGV0IGhpdCA9IGZhbHNlXG4gICAgICBmb3IgKGxldCBpID0gMDsgaSA8IGxpbmVzLmxlbmd0aDsgaSArPSAxKSB7XG4gICAgICAgIGNvbnN0IGxpbmUgPSBsaW5lc1tpXVxuICAgICAgICBpZiAobGluZSA9PT0gdW5kZWZpbmVkIHx8ICFsaW5lLmluY2x1ZGVzKG1pZCkpIGNvbnRpbnVlXG4gICAgICAgIGNvbnN0IHJlYyA9IHBhcnNlTGluZShsaW5lKVxuICAgICAgICBpZiAoIXJlYyB8fCByZWMuY2hhdElkICE9PSBjaGF0SWQgfHwgcmVjLm1pZCAhPT0gbWlkKSBjb250aW51ZVxuICAgICAgICBpZiAocmVjLnJlY2FsbGVkKSByZXR1cm4gdHJ1ZVxuICAgICAgICBsaW5lc1tpXSA9IEpTT04uc3RyaW5naWZ5KHsgLi4ucmVjLCByZWNhbGxlZDogdHJ1ZSB9KVxuICAgICAgICBoaXQgPSB0cnVlXG4gICAgICB9XG4gICAgICBpZiAoIWhpdCkgY29udGludWVcbiAgICAgIHRyeSB7XG4gICAgICAgIGNvbnN0IHRtcCA9IGAke3BhdGh9LnRtcC0ke3Byb2Nlc3MucGlkfWBcbiAgICAgICAgd3JpdGVGaWxlU3luYyh0bXAsIGxpbmVzLmpvaW4oJ1xcbicpLCAndXRmOCcpXG4gICAgICAgIHJlbmFtZVN5bmModG1wLCBwYXRoKVxuICAgICAgICByZXR1cm4gdHJ1ZVxuICAgICAgfSBjYXRjaCAoZXJyKSB7XG4gICAgICAgIGxvZz8ud2FybihgZmVlZCBcdTY0QTRcdTU2REVcdTU4OTNcdTc4OTFcdTUxOTlcdTUxNjVcdTU5MzFcdThEMjVcdUZGMUEke25hbWV9ICR7ZXJyIGluc3RhbmNlb2YgRXJyb3IgPyBlcnIubWVzc2FnZSA6IFN0cmluZyhlcnIpfWApXG4gICAgICAgIHJldHVybiBmYWxzZVxuICAgICAgfVxuICAgIH1cbiAgICByZXR1cm4gZmFsc2VcbiAgfVxuXG4gIC8qKlxuICAgKiBcdTUwNUNcdTYzODlcdTVCOUFcdTY1RjZcdTU2NjhcdUZGMDhcdTUyMzdcdTc2RDhcdTUyNERcdTUxNDhcdTUwNUNcdUZGMENcdTkwN0ZcdTUxNERcdTkxQ0RcdTU5MERcdTg5RTZcdTUzRDFcdUZGMDlcdTMwMDJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXG4gICAqL1xuICBmdW5jdGlvbiBjbGVhclRpbWVyKCk6IHZvaWQge1xuICAgIGlmICh0aW1lciA9PT0gbnVsbCkgcmV0dXJuXG4gICAgY2xlYXJUaW1lb3V0KHRpbWVyKVxuICAgIHRpbWVyID0gbnVsbFxuICB9XG5cbiAgLyoqXG4gICAqIFx1NUI4OVx1NjM5Mlx1NEUwMFx1NkIyMVx1NUI5QVx1NjVGNlx1NTIzN1x1NzZEOFx1RkYwOFx1NURGMlx1NjcwOVx1NUI5QVx1NjVGNlx1NTY2OFx1NUMzMVx1NEUwRFx1OTFDRFx1NTkwRFx1NUI4OVx1NjM5Mlx1RkYwOVx1MzAwMlxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcbiAgICovXG4gIGZ1bmN0aW9uIHNjaGVkdWxlRmx1c2goKTogdm9pZCB7XG4gICAgaWYgKHRpbWVyICE9PSBudWxsKSByZXR1cm5cbiAgICB0aW1lciA9IHNldFRpbWVvdXQoKCkgPT4ge1xuICAgICAgdGltZXIgPSBudWxsXG4gICAgICB2b2lkIGZsdXNoKClcbiAgICB9LCBmbHVzaEludGVydmFsTXMpXG4gICAgdGltZXIudW5yZWY/LigpXG4gIH1cblxuICAvKipcbiAgICogXHU1RjAwXHU0RTAwXHU0RTJBXHU1MTk5XHU2Mjc5XHU2QjIxXHVGRjFBXHU1NDBDXHU2QjY1XHU2MjhBXHU3RjEzXHU1MUIyXHU2MzJBXHU1MjMwIGluZmxpZ2h0XHVGRjBDXHU1MThEXHU2MzkyXHU4RkRCXHU0RTMyXHU4ODRDXHU1MTk5XHU3Njg0XHU5NjFGXHU1MjE3XHUzMDAyXG4gICAqIFx1NTQwQ1x1NkI2NVx1NjMyQVx1OEQ3MFx1NzY4NFx1NTk3RFx1NTkwNFx1NjYyRiBzdGF0cygpLmJ1ZmZlcmVkIFx1N0FDQlx1NTIzQlx1NUY1Mlx1OTZGNlx1RkYwQ1x1NkQ0Qlx1OEJENVx1NEUwRVx1OTc2Mlx1Njc3Rlx1OTBGRFx1NEUwRFx1NzUyOFx1N0I0OSBJT1x1MzAwMlxuICAgKiBAcmV0dXJucyBcdTYzOTJcdTk2MUZcdTVDM0VcdTc2ODQgcHJvbWlzZVx1MzAwMlxuICAgKi9cbiAgZnVuY3Rpb24gc3RhcnRCYXRjaCgpOiBQcm9taXNlPHZvaWQ+IHtcbiAgICBjbGVhclRpbWVyKClcbiAgICBpZiAoYnVmZmVyLmxlbmd0aCA9PT0gMCkgcmV0dXJuIHdyaXRpbmdcbiAgICBjb25zdCBiYXRjaCA9IGJ1ZmZlci5zcGxpY2UoMCwgYnVmZmVyLmxlbmd0aClcbiAgICBmb3IgKGNvbnN0IGl0ZW0gb2YgYmF0Y2gpIGluZmxpZ2h0LnB1c2goaXRlbS5yZWMpXG5cbiAgICBjb25zdCBieURheSA9IG5ldyBNYXA8c3RyaW5nLCBzdHJpbmdbXT4oKVxuICAgIGZvciAoY29uc3QgeyByZWMsIGRheSB9IG9mIGJhdGNoKSB7XG4gICAgICBjb25zdCBsaW5lID0gSlNPTi5zdHJpbmdpZnkocmVjKVxuICAgICAgY29uc3QgbGluZXMgPSBieURheS5nZXQoZGF5KVxuICAgICAgaWYgKGxpbmVzID09PSB1bmRlZmluZWQpIGJ5RGF5LnNldChkYXksIFtsaW5lXSlcbiAgICAgIGVsc2UgbGluZXMucHVzaChsaW5lKVxuICAgIH1cblxuICAgIC8qKiBcdTRFMDBcdTYyNzlcdTUxOTlcdTVCOENcdUZGMDhcdTYyMTBcdTUyOUZcdTYyMTZcdTU5MzFcdThEMjVcdUZGMDlcdTkwRkRcdTg5ODFcdTYyOEFcdTVCODNcdTRFQ0UgaW5mbGlnaHQgXHU2NDU4XHU2Mzg5XHUzMDAyICovXG4gICAgY29uc3Qgc2V0dGxlID0gKCk6IHZvaWQgPT4ge1xuICAgICAgZm9yIChjb25zdCB7IHJlYyB9IG9mIGJhdGNoKSB7XG4gICAgICAgIGNvbnN0IGF0ID0gaW5mbGlnaHQuaW5kZXhPZihyZWMpXG4gICAgICAgIGlmIChhdCA+PSAwKSBpbmZsaWdodC5zcGxpY2UoYXQsIDEpXG4gICAgICB9XG4gICAgfVxuXG4gICAgLyoqIFx1NzcxRlx1NkI2M1x1NTE5OVx1NzZEOFx1RkYxQVx1NjMwOVx1NTkyOVx1OEZGRFx1NTJBMFx1RkYxQlx1NTkzMVx1OEQyNVx1NTIxOVx1NjI4QVx1OEZEOVx1NEUwMFx1NjI3OVx1NjUzRVx1NTZERVx1N0YxM1x1NTFCMlx1N0I0OVx1NEUwQlx1NkIyMVx1MzAwMiAqL1xuICAgIGNvbnN0IHdyaXRlID0gYXN5bmMgKCk6IFByb21pc2U8dm9pZD4gPT4ge1xuICAgICAgdHJ5IHtcbiAgICAgICAgZm9yIChjb25zdCBbZGF5LCBsaW5lc10gb2YgYnlEYXkpIHtcbiAgICAgICAgICBhd2FpdCBhcHBlbmRGaWxlKGpvaW4oZmVlZERpciwgYCR7ZGF5fS5qc29ubGApLCBsaW5lcy5tYXAoKGxpbmUpID0+IGAke2xpbmV9XFxuYCkuam9pbignJyksICd1dGY4JylcbiAgICAgICAgfVxuICAgICAgICBpZiAocGVuZGluZ1JlY2FsbC5zaXplID4gMCkge1xuICAgICAgICAgIGZvciAoY29uc3QgeyBjaGF0SWQsIG1pZCB9IG9mIHBlbmRpbmdSZWNhbGwudmFsdWVzKCkpIHBhdGNoU2hhcmQoY2hhdElkLCBtaWQpXG4gICAgICAgICAgcGVuZGluZ1JlY2FsbC5jbGVhcigpXG4gICAgICAgIH1cbiAgICAgIH0gY2F0Y2ggKGVycikge1xuICAgICAgICBidWZmZXIudW5zaGlmdCguLi5iYXRjaClcbiAgICAgICAgbG9nPy53YXJuKGBmZWVkIFx1NTE5OVx1NzZEOFx1NTkzMVx1OEQyNVx1RkYwQyR7YmF0Y2gubGVuZ3RofSBcdTY3NjFcdTY1M0VcdTU2REVcdTdGMTNcdTUxQjJcdUZGMUEke2VyciBpbnN0YW5jZW9mIEVycm9yID8gZXJyLm1lc3NhZ2UgOiBTdHJpbmcoZXJyKX1gKVxuICAgICAgfSBmaW5hbGx5IHtcbiAgICAgICAgc2V0dGxlKClcbiAgICAgIH1cbiAgICB9XG5cbiAgICB3cml0aW5nID0gd3JpdGluZy50aGVuKHdyaXRlLCB3cml0ZSlcbiAgICByZXR1cm4gd3JpdGluZ1xuICB9XG5cbiAgLyoqXG4gICAqIFx1NTIzN1x1NzZEOFx1RkYxQVx1NjI4QVx1NUY1M1x1NTI0RFx1N0YxM1x1NTFCMlx1NTE2OFx1OTBFOFx1NEVBNFx1N0VEOVx1NTE5OVx1OTYxRlx1NTIxN1x1RkYwQ1x1NUU3Nlx1N0I0OVx1OTYxRlx1NTIxN1x1OEREMVx1NUI4Q1x1MzAwMlxuICAgKiBAcmV0dXJucyBcdTk2MUZcdTUyMTdcdTVDM0VcdTc2ODQgcHJvbWlzZVx1MzAwMlxuICAgKi9cbiAgYXN5bmMgZnVuY3Rpb24gZmx1c2goKTogUHJvbWlzZTx2b2lkPiB7XG4gICAgY29uc3QgdGFpbCA9IHN0YXJ0QmF0Y2goKVxuICAgIGF3YWl0IHRhaWxcbiAgfVxuXG4gIC8qKlxuICAgKiBcdTUxOTlcdTUxNjVcdTRFMDBcdTYyNzlcdThCQjBcdTVGNTVcdUZGMUFcdTYzMDlcdTVFNDJcdTdCNDlcdTk1MkVcdTUzQkJcdTkxQ0RcdTU0MEVcdThGREJcdTdGMTNcdTUxQjJcdUZGMENcdThGQkVcdTUyMzBcdTk2MDhcdTUwM0NcdTdBQ0JcdTUzNzNcdTVGMDBcdTYyNzlcdTZCMjFcdTMwMDJcbiAgICogQHBhcmFtIHJlY3MgXHU1Rjg1XHU1MTk5XHU4QkIwXHU1RjU1XHUzMDAyXG4gICAqIEByZXR1cm5zIFx1NzcxRlx1NkI2M1x1NjVCMFx1NTg5RVx1NzY4NFx1Njc2MVx1NjU3MFx1MzAwMlxuICAgKi9cbiAgZnVuY3Rpb24gcHVzaChyZWNzOiBGZWVkUmVjb3JkW10pOiBudW1iZXIge1xuICAgIGxldCBhZGRlZCA9IDBcbiAgICBmb3IgKGNvbnN0IHJlYyBvZiByZWNzKSB7XG4gICAgICBjb25zdCBrZXkgPSBpZGVtcG90ZW5jeUtleShyZWMpXG4gICAgICBpZiAoaW5kZXguaGFzKGtleSkpIGNvbnRpbnVlXG4gICAgICBpbmRleC5hZGQoa2V5KVxuICAgICAgYnVmZmVyLnB1c2goeyByZWMsIGRheTogZGF5S2V5KG5vdygpKSB9KVxuICAgICAgYWRkZWQgKz0gMVxuICAgIH1cbiAgICBpZiAoYWRkZWQgPT09IDApIHJldHVybiAwXG4gICAgaWYgKGJ1ZmZlci5sZW5ndGggPj0gZmx1c2hUaHJlc2hvbGQpIHZvaWQgc3RhcnRCYXRjaCgpXG4gICAgZWxzZSBzY2hlZHVsZUZsdXNoKClcbiAgICByZXR1cm4gYWRkZWRcbiAgfVxuXG4gIC8vIFx1NTQyRlx1NTJBOFx1OTg3QVx1NUU4Rlx1RkYxQVx1NTE0OFx1NkUwNVx1OEQ4NVx1NjcxRlx1NTIwNlx1NzI0N1x1RkYwQ1x1NTE4RFx1N0VEOVx1NkI4Qlx1NzU1OVx1NzY4NFx1NTc0Rlx1NUMzRVx1NURGNFx1ODg2NVx1NjM2Mlx1ODg0Q1x1RkYwQ1x1NjcwMFx1NTQwRVx1OTFDRFx1NUVGQVx1N0QyMlx1NUYxNVx1RkYwOFx1OTA3Rlx1NTE0RFx1NjI4QVx1OUE2Q1x1NEUwQVx1ODk4MVx1NTIyMFx1NzY4NFx1NTIwNlx1NzI0N1x1OEJGQlx1OEZEQlx1NTE4NVx1NUI1OFx1RkYwOVx1MzAwMlxuICBjbGVhbnVwKClcbiAgZm9yIChjb25zdCBuYW1lIG9mIHNoYXJkTmFtZXMoKSkgZW5zdXJlVHJhaWxpbmdOZXdsaW5lKG5hbWUpXG4gIHJlYnVpbGRJbmRleCgpXG5cbiAgcmV0dXJuIHtcbiAgICBhcHBlbmQocmVjczogRmVlZFJlY29yZFtdKTogbnVtYmVyIHtcbiAgICAgIHJldHVybiBwdXNoKHJlY3MpXG4gICAgfSxcblxuICAgIGFwcGVuZElmQWJzZW50KHJlY3M6IEZlZWRSZWNvcmRbXSk6IG51bWJlciB7XG4gICAgICByZXR1cm4gcHVzaChyZWNzKVxuICAgIH0sXG5cbiAgICByZWFkKGNoYXRJZDogc3RyaW5nLCBvcHRzOiBSZWFkT3B0aW9ucyA9IHt9KTogRmVlZFJlY29yZFtdIHtcbiAgICAgIGNvbnN0IHNlZW4gPSBuZXcgU2V0PHN0cmluZz4oKVxuICAgICAgY29uc3Qgb3V0OiBGZWVkUmVjb3JkW10gPSBbXVxuXG4gICAgICAvKiogXHU1NDA4XHU2RDQxXHU3NTI4XHVGRjFBXHU2NzYxXHU0RUY2XHU1NDdEXHU0RTJEXHU0RTE0XHU2Q0ExXHU5MUNEXHU1OTBEXHU2MjREXHU2NTM2XHU4RkRCXHU3RUQzXHU2NzlDXHUzMDAyICovXG4gICAgICBjb25zdCB0YWtlID0gKHJlYzogRmVlZFJlY29yZCk6IHZvaWQgPT4ge1xuICAgICAgICBpZiAocmVjLmNoYXRJZCAhPT0gY2hhdElkKSByZXR1cm5cbiAgICAgICAgaWYgKG9wdHMuZnJvbUF0ICE9PSB1bmRlZmluZWQgJiYgcmVjLmF0IDwgb3B0cy5mcm9tQXQpIHJldHVyblxuICAgICAgICBpZiAob3B0cy50b0F0ICE9PSB1bmRlZmluZWQgJiYgcmVjLmF0ID4gb3B0cy50b0F0KSByZXR1cm5cbiAgICAgICAgY29uc3Qga2V5ID0gaWRlbXBvdGVuY3lLZXkocmVjKVxuICAgICAgICBpZiAoc2Vlbi5oYXMoa2V5KSkgcmV0dXJuXG4gICAgICAgIHNlZW4uYWRkKGtleSlcbiAgICAgICAgb3V0LnB1c2gocmVjKVxuICAgICAgfVxuXG4gICAgICBmb3IgKGNvbnN0IG5hbWUgb2Ygc2hhcmROYW1lcygpKSB7XG4gICAgICAgIGNvbnN0IGxpbmVzID0gcmVhZFNoYXJkKG5hbWUpXG4gICAgICAgIGZvciAobGV0IGkgPSAwOyBpIDwgbGluZXMubGVuZ3RoOyBpICs9IDEpIHtcbiAgICAgICAgICBjb25zdCBsaW5lID0gbGluZXNbaV1cbiAgICAgICAgICBpZiAobGluZSA9PT0gdW5kZWZpbmVkIHx8IGxpbmUudHJpbSgpID09PSAnJykgY29udGludWVcbiAgICAgICAgICBjb25zdCByZWMgPSBwYXJzZUxpbmUobGluZSlcbiAgICAgICAgICBpZiAocmVjID09PSBudWxsKSB7XG4gICAgICAgICAgICBiYWRLZXlzLmFkZChgJHtuYW1lfToke2l9YClcbiAgICAgICAgICAgIGNvbnRpbnVlXG4gICAgICAgICAgfVxuICAgICAgICAgIHRha2UocmVjKVxuICAgICAgICB9XG4gICAgICB9XG4gICAgICBmb3IgKGNvbnN0IHJlYyBvZiBpbmZsaWdodCkgdGFrZShyZWMpXG4gICAgICBmb3IgKGNvbnN0IGl0ZW0gb2YgYnVmZmVyKSB0YWtlKGl0ZW0ucmVjKVxuXG4gICAgICBvdXQuc29ydCgoYSwgYikgPT4gYS5hdCAtIGIuYXQpXG4gICAgICByZXR1cm4gb3B0cy5saW1pdCAhPT0gdW5kZWZpbmVkICYmIG91dC5sZW5ndGggPiBvcHRzLmxpbWl0ID8gb3V0LnNsaWNlKC1vcHRzLmxpbWl0KSA6IG91dFxuICAgIH0sXG5cbiAgICBtYXJrUmVjYWxsZWQoY2hhdElkOiBzdHJpbmcsIG1pZDogc3RyaW5nKTogYm9vbGVhbiB7XG4gICAgICBmb3IgKGNvbnN0IHJlYyBvZiBidWZmZXIpIHtcbiAgICAgICAgaWYgKHJlYy5yZWMuY2hhdElkID09PSBjaGF0SWQgJiYgcmVjLnJlYy5taWQgPT09IG1pZCkge1xuICAgICAgICAgIHJlYy5yZWMucmVjYWxsZWQgPSB0cnVlXG4gICAgICAgICAgcmV0dXJuIHRydWVcbiAgICAgICAgfVxuICAgICAgfVxuICAgICAgZm9yIChjb25zdCByZWMgb2YgaW5mbGlnaHQpIHtcbiAgICAgICAgaWYgKHJlYy5jaGF0SWQgPT09IGNoYXRJZCAmJiByZWMubWlkID09PSBtaWQpIHtcbiAgICAgICAgICByZWMucmVjYWxsZWQgPSB0cnVlXG4gICAgICAgICAgcGVuZGluZ1JlY2FsbC5zZXQoYCR7Y2hhdElkfSMke21pZH1gLCB7IGNoYXRJZCwgbWlkIH0pXG4gICAgICAgICAgcmV0dXJuIHRydWVcbiAgICAgICAgfVxuICAgICAgfVxuICAgICAgcmV0dXJuIHBhdGNoU2hhcmQoY2hhdElkLCBtaWQpXG4gICAgfSxcblxuICAgIGFzeW5jIHJlbW92ZUNoYXQoY2hhdElkOiBzdHJpbmcpOiBQcm9taXNlPG51bWJlcj4ge1xuICAgICAgLy8gXHU1MTQ4XHU3QjQ5XHU1MTk5XHU5NjFGXHU1MjE3XHU2MzkyXHU3QTdBXHVGRjBDXHU5MDdGXHU1MTREXHU5MUNEXHU1MTk5XHU1MjA2XHU3MjQ3XHU1NDBFXHU4RkQ4XHU2NzA5XHU2NUU3XHU2Mjc5XHU2QjIxXHU2MjhBXHU4ODRDXHU1MTk5XHU1NkRFXHU2NzY1XG4gICAgICBhd2FpdCBmbHVzaCgpXG4gICAgICBsZXQgcmVtb3ZlZCA9IDBcblxuICAgICAgLyoqXG4gICAgICAgKiBcdTRFQ0VcdTUxODVcdTVCNThcdTkxQ0NcdTY0NThcdTYzODlcdTRFMDBcdTY3NjFcdThCRTVcdTRGMUFcdThCRERcdTc2ODRcdThCQjBcdTVGNTVcdUZGMENcdTVFNzZcdTU0MENcdTZCNjVcdTUyMjBcdTYzODlcdTVFNDJcdTdCNDlcdTdEMjJcdTVGMTVcdTkxQ0NcdTc2ODQga2V5XHUzMDAyXG4gICAgICAgKiBAcGFyYW0gcmVjIFx1OEJCMFx1NUY1NVx1MzAwMlxuICAgICAgICogQHJldHVybnMgXHU2NDU4XHU2Mzg5XHU4RkQ0XHU1NkRFIHRydWVcdTMwMDJcbiAgICAgICAqL1xuICAgICAgY29uc3QgZHJvcCA9IChyZWM6IEZlZWRSZWNvcmQpOiBib29sZWFuID0+IHtcbiAgICAgICAgaWYgKHJlYy5jaGF0SWQgIT09IGNoYXRJZCkgcmV0dXJuIGZhbHNlXG4gICAgICAgIGluZGV4LmRlbGV0ZShpZGVtcG90ZW5jeUtleShyZWMpKVxuICAgICAgICByZW1vdmVkICs9IDFcbiAgICAgICAgcmV0dXJuIHRydWVcbiAgICAgIH1cblxuICAgICAgZm9yIChsZXQgaSA9IGJ1ZmZlci5sZW5ndGggLSAxOyBpID49IDA7IGkgLT0gMSkge1xuICAgICAgICBjb25zdCBpdGVtID0gYnVmZmVyW2ldXG4gICAgICAgIGlmIChpdGVtICE9PSB1bmRlZmluZWQgJiYgZHJvcChpdGVtLnJlYykpIGJ1ZmZlci5zcGxpY2UoaSwgMSlcbiAgICAgIH1cbiAgICAgIGZvciAobGV0IGkgPSBpbmZsaWdodC5sZW5ndGggLSAxOyBpID49IDA7IGkgLT0gMSkge1xuICAgICAgICBjb25zdCByZWMgPSBpbmZsaWdodFtpXVxuICAgICAgICBpZiAocmVjICE9PSB1bmRlZmluZWQgJiYgZHJvcChyZWMpKSBpbmZsaWdodC5zcGxpY2UoaSwgMSlcbiAgICAgIH1cblxuICAgICAgLy8gXHU5MDEwXHU1MjA2XHU3MjQ3XHU5MUNEXHU1MTk5XHVGRjFBXHU4RkM3XHU2RUU0XHU4QkU1XHU0RjFBXHU4QkREXHU3Njg0XHU4ODRDXHVGRjBDXHU1MTQ4XHU1MTk5XHU0RTM0XHU2NUY2XHU2NTg3XHU0RUY2XHU1MThEXHU2NTM5XHU1NDBEXHVGRjBDXHU0RTJEXHU2NUFEXHU0RTBEXHU0RjFBXHU3NTU5XHU0RTBCXHU1MzRBXHU1MjIwXHU3MkI2XHU2MDAxXG4gICAgICBmb3IgKGNvbnN0IG5hbWUgb2Ygc2hhcmROYW1lcygpKSB7XG4gICAgICAgIGNvbnN0IHBhdGggPSBqb2luKGZlZWREaXIsIG5hbWUpXG4gICAgICAgIGxldCB0ZXh0OiBzdHJpbmdcbiAgICAgICAgdHJ5IHtcbiAgICAgICAgICB0ZXh0ID0gcmVhZEZpbGVTeW5jKHBhdGgsICd1dGY4JylcbiAgICAgICAgfSBjYXRjaCB7XG4gICAgICAgICAgY29udGludWVcbiAgICAgICAgfVxuICAgICAgICBjb25zdCBsaW5lcyA9IHRleHQuc3BsaXQoJ1xcbicpXG4gICAgICAgIGNvbnN0IGtlcHQ6IHN0cmluZ1tdID0gW11cbiAgICAgICAgbGV0IGhpdCA9IGZhbHNlXG4gICAgICAgIGZvciAoY29uc3QgbGluZSBvZiBsaW5lcykge1xuICAgICAgICAgIGlmIChsaW5lLnRyaW0oKSA9PT0gJycpIGNvbnRpbnVlXG4gICAgICAgICAgY29uc3QgcmVjID0gcGFyc2VMaW5lKGxpbmUpXG4gICAgICAgICAgaWYgKHJlYyAhPT0gbnVsbCAmJiByZWMuY2hhdElkID09PSBjaGF0SWQpIHtcbiAgICAgICAgICAgIGhpdCA9IHRydWVcbiAgICAgICAgICAgIGluZGV4LmRlbGV0ZShpZGVtcG90ZW5jeUtleShyZWMpKVxuICAgICAgICAgICAgcmVtb3ZlZCArPSAxXG4gICAgICAgICAgICBjb250aW51ZVxuICAgICAgICAgIH1cbiAgICAgICAgICBrZXB0LnB1c2gobGluZSlcbiAgICAgICAgfVxuICAgICAgICBpZiAoIWhpdCkgY29udGludWVcbiAgICAgICAgdHJ5IHtcbiAgICAgICAgICBjb25zdCB0bXAgPSBgJHtwYXRofS50bXAtJHtwcm9jZXNzLnBpZH0tcm1gXG4gICAgICAgICAgd3JpdGVGaWxlU3luYyh0bXAsIGtlcHQubWFwKChsaW5lKSA9PiBgJHtsaW5lfVxcbmApLmpvaW4oJycpLCAndXRmOCcpXG4gICAgICAgICAgcmVuYW1lU3luYyh0bXAsIHBhdGgpXG4gICAgICAgIH0gY2F0Y2ggKGVycikge1xuICAgICAgICAgIGxvZz8ud2FybihgZmVlZCBcdTZFMDVcdTk2NjQgJHtjaGF0SWR9IFx1NTkzMVx1OEQyNVx1RkYxQSR7bmFtZX0gJHtlcnIgaW5zdGFuY2VvZiBFcnJvciA/IGVyci5tZXNzYWdlIDogU3RyaW5nKGVycil9YClcbiAgICAgICAgfVxuICAgICAgfVxuICAgICAgcmV0dXJuIHJlbW92ZWRcbiAgICB9LFxuXG4gICAgZmx1c2gsXG5cbiAgICBzdGF0cygpOiB7IGJhZExpbmVzOiBudW1iZXI7IGJ1ZmZlcmVkOiBudW1iZXI7IGZpbGVzOiBudW1iZXIgfSB7XG4gICAgICByZXR1cm4geyBiYWRMaW5lczogYmFkS2V5cy5zaXplLCBidWZmZXJlZDogYnVmZmVyLmxlbmd0aCwgZmlsZXM6IHNoYXJkTmFtZXMoKS5sZW5ndGggfVxuICAgIH0sXG5cbiAgICBhc3luYyBjbG9zZSgpOiBQcm9taXNlPHZvaWQ+IHtcbiAgICAgIGlmIChjbG9zZWQpIHJldHVyblxuICAgICAgY2xvc2VkID0gdHJ1ZVxuICAgICAgY2xlYXJUaW1lcigpXG4gICAgICBhd2FpdCBmbHVzaCgpXG4gICAgfSxcbiAgfVxufVxuIiwgIi8vIEx1bWEgXHUwMEI3IFx1NEU4Qlx1NEVGNlx1NTE2NVx1NTNFM1x1RkYxQVx1Njc0M1x1OTY1MFx1OTVGOCBcdTIxOTIgXHU3ODZDXHU4RkM3XHU2RUU0IFx1MjE5MiBcdTg0M0RcdTc2RDggXHUyMTkyIFx1NTIwNlx1NTNEMVx1RkYwOFx1N0VBRlx1OTAzQlx1OEY5MVx1RkYwQ1x1NEUwRFx1NzhCMFx1OEZERVx1NjNBNVx1NUM0Mlx1RkYwOVxuLy9cbi8vIFx1OEJCRVx1OEJBMVx1ODlDMVx1MzAwQVFRIFx1NkQ4OFx1NjA2Rlx1NjNBNVx1NjUzNlx1NEUwRVx1NUI1OFx1NTBBOFx1NjczQVx1NTIzNlx1MzAwQlx1MDBBNzMuNVx1RkYxQVxuLy8gICBvbkV2ZW50KGV2KTpcbi8vICAgICAxLiBcdTg5RTNcdTY3OTAgY2hhdElkXHVGRjA4XHU3RkE0IC8gXHU3OUMxXHU4MDRBXHVGRjFCXHU2NEE0XHU1NkRFXHU5MDFBXHU3N0U1XHU2MzA5XHU3RkE0XHU2MjE2XHU1OTdEXHU1M0NCXHVGRjA5XG4vLyAgICAgMi4gXHU2N0U1XHU2NzQzXHU5NjUwXHU3MEVEXHU4ODY4XHVGRjFBXHU2NUUwXHU4QkZCXHU2NzQzXHU5NjUwIFx1MjE5MiBcdTc2RjRcdTYzQTUgcmV0dXJuXHVGRjA4XHU0RTBEXHU4NDNEXHU3NkQ4XHUzMDAxXHU0RTBEXHU1MjA2XHU1M0QxXHVGRjA5XG4vLyAgICAgMy4gXHU3ODZDXHU4RkM3XHU2RUU0XHVGRjFBXHU4MUVBXHU1REYxXHU1M0QxXHU3Njg0XHUzMDAxXHU3QTdBXHU2RDg4XHU2MDZGXG4vLyAgICAgNC4gZmVlZC5hcHBlbmQgXHU4NDNEXHU3NkQ4XHVGRjBDXHU1M0VBXHU2NzA5XHU3NzFGXHU2QjYzXHU2NUIwXHU1ODlFXHVGRjA4XHU5NzVFXHU1RTQyXHU3QjQ5XHU1NDdEXHU0RTJEXHVGRjA5XHU2MjREIGRpc3BhdGNoXG4vL1xuLy8gcmVxdWVzdCBcdTdDN0JcdTRFOEJcdTRFRjZcdTUzRUFcdTYxMUZcdTc3RTVcdTg0M0RcdTc2RDhcdTMwMDFcdTRFMERcdTUyMDZcdTUzRDFcdUZGMDhcdTU0MENcdTYxMEYvXHU2MkQyXHU3RUREXHU1RkM1XHU5ODdCXHU3NTMxXHU0RTNCXHU0RUJBXHU2NjNFXHU1RjBGXHU2MzA3XHU0RUU0XHU2MjE2XHU1QkExXHU2Mjc5XHU4OUU2XHU1M0QxXHVGRjA5XHVGRjFCXG4vLyBub3RpY2UgXHU3QzdCXHU1M0VBXHU1OTA0XHU3NDA2XHU2NEE0XHU1NkRFXHVGRjBDXHU2NTM5XHU2MjEwXHU1ODkzXHU3ODkxXHVGRjBDXHU0RTBEXHU2NUIwXHU1ODlFXHU4ODRDXHUzMDAyXG4vLyBcdTYxMUZcdTc3RTVcdTVDNDJcdTRFMERcdTUwNUFcdTRFMUFcdTUyQTFcdThGQzdcdTZFRTRcdUZGMDhcdTU5MzRcdTg4NTRcdTMwMDFcdThGREVcdTUzRDFcdTU0MDhcdTVFNzZcdTVDNUVcdTRFOEVcdTdGMTZcdTYzOTJcdTVDNDJcdUZGMDlcdUZGMENcdTRGNDZcdTY3NDNcdTk2NTBcdTVDNUVcdTRFOEVcdTUxQzZcdTUxNjVcdUZGMENcdTVGQzVcdTk4N0JcdTU3MjhcdThGRDlcdTRFMDBcdTVDNDJcdTMwMDJcblxuaW1wb3J0IHR5cGUgeyBBY2Nlc3NTdG9yZSB9IGZyb20gJy4uL2NvcmUvc3RvcmUvYWNjZXNzLmpzJ1xuaW1wb3J0IHR5cGUgeyBMb2dTaW5rIH0gZnJvbSAnLi4vY29yZS9sb2dnZXIuanMnXG5pbXBvcnQgdHlwZSB7IE9uZWJvdEV2ZW50IH0gZnJvbSAnLi4vb25lYm90L3R5cGVzLmpzJ1xuaW1wb3J0IHsgdG9GZWVkUmVjb3JkIH0gZnJvbSAnLi4vb25lYm90L2hpc3RvcnkuanMnXG5pbXBvcnQgdHlwZSB7IEZlZWQgfSBmcm9tICcuL2ZlZWQuanMnXG5pbXBvcnQgdHlwZSB7IEZlZWRSZWNvcmQgfSBmcm9tICcuL3R5cGVzLmpzJ1xuXG4vKiogXHU0RThCXHU0RUY2XHU1MTY1XHU1M0UzXHU1MUZBXHU1M0UzXHUzMDAyICovXG5leHBvcnQgaW50ZXJmYWNlIEluZ3Jlc3Mge1xuICAvKiogXHU4RkRFXHU2M0E1XHU1QzQyXHU2QkNGXHU2NTM2XHU1MjMwXHU0RTAwXHU0RTJBXHU0RThCXHU0RUY2XHU1QzMxXHU4QzAzXHU0RTAwXHU2QjIxXHVGRjFCXHU1MTg1XHU5MEU4XHU0RTBEXHU2MjlCXHU5NTE5XHVGRjA4XHU1M0VBXHU4QkIwXHU2NUU1XHU1RkQ3XHVGRjA5XHUzMDAyICovXG4gIG9uRXZlbnQoZXY6IE9uZWJvdEV2ZW50KTogdm9pZFxufVxuXG4vKiogXHU1MjFCXHU1RUZBXHU0RThCXHU0RUY2XHU1MTY1XHU1M0UzXHU5NzAwXHU4OTgxXHU3Njg0XHU0RjlEXHU4RDU2XHUzMDAyICovXG5leHBvcnQgaW50ZXJmYWNlIEluZ3Jlc3NPcHRpb25zIHtcbiAgLyoqIFx1Njc0M1x1OTY1MFx1NzBFRFx1ODg2OFx1RkYxQVx1OEJGQlx1Njc0M1x1OTY1MFx1NjYyRlx1NTFDNlx1NTE2NVx1OTVGOFx1MzAwMiAqL1xuICBhY2Nlc3M6IEFjY2Vzc1N0b3JlXG4gIC8qKiBmZWVkXHVGRjFBXHU2Mzg4XHU2NzQzXHU0RjFBXHU4QkREXHU3Njg0XHU2RDg4XHU2MDZGXHU4NDNEXHU4RkQ5XHU5MUNDXHUzMDAyICovXG4gIGZlZWQ6IEZlZWRcbiAgLyoqIFx1ODQzRFx1NzZEOFx1NTQwRVx1NzY4NFx1NTIwNlx1NTNEMVx1NTFGQVx1NTNFM1x1RkYwOFNpZ25hbCBcdTc1MUZcdTYyMTAgLyBcdTRGMUFcdThCRERcdThERUZcdTc1MzFcdTYzQTVcdTU3MjhcdThGRDlcdTkxQ0NcdUZGMDlcdTMwMDIgKi9cbiAgZGlzcGF0Y2g6IChyZWM6IEZlZWRSZWNvcmQpID0+IHZvaWRcbiAgLyoqIFx1NjczQVx1NTY2OFx1NEVCQVx1ODFFQVx1NURGMVx1NzY4NCBRUSBcdTUzRjdcdUZGMUFcdTc1MjhcdTY3NjVcdTc4NkNcdThGQzdcdTZFRTRcdTgxRUFcdTUzRDFcdTZEODhcdTYwNkZcdTMwMDIgKi9cbiAgc2VsZlVpbjogc3RyaW5nXG4gIC8qKiBcdTY1RTVcdTVGRDdcdTUxRkFcdTUzRTNcdUZGMUFcdTUzNTVcdTRFMkFcdTRFOEJcdTRFRjZcdTU5MDRcdTc0MDZcdTVGMDJcdTVFMzhcdTY1RjZcdTU0NEFcdThCNjZcdUZGMENcdTRFMERcdTYyNTNcdTY1QURcdThGREVcdTYzQTVcdTMwMDIgKi9cbiAgbG9nPzogTG9nU2lua1xufVxuXG4vKipcbiAqIFx1NjI4QSBPbmVCb3QgXHU0RThCXHU0RUY2XHU4OUUzXHU2NzkwXHU2MjEwXHU0RjFBXHU4QkREIGlkXHVGRjFCXHU4OUUzXHU2NzkwXHU0RTBEXHU1MUZBXHU2NzY1XHVGRjA4XHU1RkMzXHU4REYzXHU3QjQ5XHVGRjA5XHU4RkQ0XHU1NkRFIG51bGxcdTMwMDJcbiAqIEBwYXJhbSBldiBcdTRFOEJcdTRFRjZcdTMwMDJcbiAqIEByZXR1cm5zICdncm91cDoxMjMnIC8gJ3ByaXZhdGU6Nzg5JyAvIG51bGxcdTMwMDJcbiAqL1xuZnVuY3Rpb24gY2hhdElkT2YoZXY6IE9uZWJvdEV2ZW50KTogc3RyaW5nIHwgbnVsbCB7XG4gIGNvbnN0IGdyb3VwSWQgPSBldi5ncm91cF9pZCA9PT0gdW5kZWZpbmVkIHx8IGV2Lmdyb3VwX2lkID09PSBudWxsID8gJycgOiBTdHJpbmcoZXYuZ3JvdXBfaWQpXG4gIGNvbnN0IHVzZXJJZCA9IGV2LnVzZXJfaWQgPT09IHVuZGVmaW5lZCB8fCBldi51c2VyX2lkID09PSBudWxsID8gJycgOiBTdHJpbmcoZXYudXNlcl9pZClcblxuICBpZiAoZXYucG9zdF90eXBlID09PSAnbWVzc2FnZScgfHwgZXYucG9zdF90eXBlID09PSAnbWVzc2FnZV9zZW50Jykge1xuICAgIGlmIChldi5tZXNzYWdlX3R5cGUgPT09ICdncm91cCcgJiYgZ3JvdXBJZCAhPT0gJycpIHJldHVybiBgZ3JvdXA6JHtncm91cElkfWBcbiAgICBpZiAoZXYubWVzc2FnZV90eXBlID09PSAncHJpdmF0ZScgJiYgdXNlcklkICE9PSAnJykgcmV0dXJuIGBwcml2YXRlOiR7dXNlcklkfWBcbiAgICByZXR1cm4gbnVsbFxuICB9XG4gIGlmIChldi5wb3N0X3R5cGUgPT09ICdyZXF1ZXN0Jykge1xuICAgIGlmIChncm91cElkICE9PSAnJykgcmV0dXJuIGBncm91cDoke2dyb3VwSWR9YFxuICAgIGlmICh1c2VySWQgIT09ICcnKSByZXR1cm4gYHByaXZhdGU6JHt1c2VySWR9YFxuICAgIHJldHVybiBudWxsXG4gIH1cbiAgaWYgKGV2LnBvc3RfdHlwZSA9PT0gJ25vdGljZScpIHtcbiAgICBpZiAoZXYubm90aWNlX3R5cGUgPT09ICdncm91cF9yZWNhbGwnICYmIGdyb3VwSWQgIT09ICcnKSByZXR1cm4gYGdyb3VwOiR7Z3JvdXBJZH1gXG4gICAgaWYgKGV2Lm5vdGljZV90eXBlID09PSAnZnJpZW5kX3JlY2FsbCcgJiYgdXNlcklkICE9PSAnJykgcmV0dXJuIGBwcml2YXRlOiR7dXNlcklkfWBcbiAgICByZXR1cm4gbnVsbFxuICB9XG4gIHJldHVybiBudWxsXG59XG5cbi8qKlxuICogXHU1MjI0XHU2NUFEXHU2NjJGXHU0RTBEXHU2NjJGXHU2NzNBXHU1NjY4XHU0RUJBXHU4MUVBXHU1REYxXHU1M0QxXHU3Njg0XHVGRjA4XHU4MUVBXHU1REYxXHU1M0QxXHU3Njg0XHU0RTBEXHU1MTY1XHU1RTkzXHVGRjBDXHU5MDdGXHU1MTREXHU4MUVBXHU5NUVFXHU4MUVBXHU3QjU0XHVGRjA5XHUzMDAyXG4gKiBAcGFyYW0gZXYgXHU0RThCXHU0RUY2XHUzMDAyXG4gKiBAcGFyYW0gc2VsZlVpbiBcdTY3M0FcdTU2NjhcdTRFQkEgUVEgXHU1M0Y3XHUzMDAyXG4gKiBAcmV0dXJucyBcdTY2MkZcdTgxRUFcdTUzRDFcdTZEODhcdTYwNkZcdThGRDRcdTU2REUgdHJ1ZVx1MzAwMlxuICovXG5mdW5jdGlvbiBpc1NlbGYoZXY6IE9uZWJvdEV2ZW50LCBzZWxmVWluOiBzdHJpbmcpOiBib29sZWFuIHtcbiAgaWYgKGV2LnBvc3RfdHlwZSA9PT0gJ21lc3NhZ2Vfc2VudCcpIHJldHVybiB0cnVlXG4gIGlmIChzZWxmVWluID09PSAnJykgcmV0dXJuIGZhbHNlXG4gIHJldHVybiBTdHJpbmcoZXYudXNlcl9pZCA/PyAnJykgPT09IHNlbGZVaW4gfHwgU3RyaW5nKGV2LnNlbmRlcj8udXNlcl9pZCA/PyAnJykgPT09IHNlbGZVaW5cbn1cblxuLyoqXG4gKiBcdTUyMjRcdTY1QURcdTZEODhcdTYwNkZcdTY2MkZcdTU0MjZcdTRFM0FcdTdBN0FcdUZGMDhcdTZDQTFcdTY3MDlcdTZCQjVcdTMwMDFcdTRFNUZcdTZDQTFcdTY3MDlcdTUzOUZcdTU5Q0JcdTY1ODdcdTY3MkNcdUZGMDlcdTMwMDJcbiAqIEBwYXJhbSBldiBcdTRFOEJcdTRFRjZcdTMwMDJcbiAqIEByZXR1cm5zIFx1N0E3QVx1NkQ4OFx1NjA2Rlx1OEZENFx1NTZERSB0cnVlXHUzMDAyXG4gKi9cbmZ1bmN0aW9uIGlzRW1wdHkoZXY6IE9uZWJvdEV2ZW50KTogYm9vbGVhbiB7XG4gIGNvbnN0IGhhc1JhdyA9IHR5cGVvZiBldi5yYXdfbWVzc2FnZSA9PT0gJ3N0cmluZycgJiYgZXYucmF3X21lc3NhZ2UudHJpbSgpICE9PSAnJ1xuICBjb25zdCBtZXNzYWdlID0gZXYubWVzc2FnZVxuICBpZiAoQXJyYXkuaXNBcnJheShtZXNzYWdlKSkgcmV0dXJuIG1lc3NhZ2UubGVuZ3RoID09PSAwICYmICFoYXNSYXdcbiAgaWYgKHR5cGVvZiBtZXNzYWdlID09PSAnc3RyaW5nJykgcmV0dXJuIG1lc3NhZ2UudHJpbSgpID09PSAnJyAmJiAhaGFzUmF3XG4gIHJldHVybiBtZXNzYWdlID09PSB1bmRlZmluZWQgfHwgbWVzc2FnZSA9PT0gbnVsbCA/ICFoYXNSYXcgOiBmYWxzZVxufVxuXG4vKipcbiAqIFx1NTIxQlx1NUVGQVx1NEU4Qlx1NEVGNlx1NTE2NVx1NTNFM1x1MzAwMlxuICogQHBhcmFtIG9wdGlvbnMgXHU4OUMxIEluZ3Jlc3NPcHRpb25zXHUzMDAyXG4gKiBAcmV0dXJucyBcdTRFOEJcdTRFRjZcdTUxNjVcdTUzRTNcdUZGMDhvbkV2ZW50XHVGRjA5XHUzMDAyXG4gKi9cbmV4cG9ydCBmdW5jdGlvbiBjcmVhdGVJbmdyZXNzKG9wdGlvbnM6IEluZ3Jlc3NPcHRpb25zKTogSW5ncmVzcyB7XG4gIGNvbnN0IHsgYWNjZXNzLCBmZWVkLCBkaXNwYXRjaCwgc2VsZlVpbiwgbG9nIH0gPSBvcHRpb25zXG5cbiAgLyoqXG4gICAqIFx1NTkwNFx1NzQwNlx1NEUwMFx1Njc2MSByZXF1ZXN0XHVGRjFBXHU1M0VBXHU4NDNEXHU3NkQ4XHVGRjBDXHU0RTBEXHU4OUU2XHU1M0QxXHU0RUZCXHU0RjU1XHU4MUVBXHU1MkE4XHU1MkE4XHU0RjVDXHUzMDAyXG4gICAqIEBwYXJhbSBldiBcdTRFOEJcdTRFRjZcdTMwMDJcbiAgICogQHBhcmFtIGNoYXRJZCBcdTRGMUFcdThCREQgaWRcdTMwMDJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXG4gICAqL1xuICBmdW5jdGlvbiBoYW5kbGVSZXF1ZXN0KGV2OiBPbmVib3RFdmVudCwgY2hhdElkOiBzdHJpbmcpOiB2b2lkIHtcbiAgICBjb25zdCByZWMgPSB0b0ZlZWRSZWNvcmQoZXYsIGNoYXRJZCwgbnVsbCwgeyBzZWxmVWluIH0pXG4gICAgcmVjLnRleHQgPSBKU09OLnN0cmluZ2lmeShldilcbiAgICByZWMuc2VncyA9IFsncmVxdWVzdCddXG4gICAgcmVjLm1pZCA9IHR5cGVvZiBldi5mbGFnID09PSAnc3RyaW5nJyAmJiBldi5mbGFnICE9PSAnJyA/IGV2LmZsYWcgOiByZWMubWlkXG4gICAgZmVlZC5hcHBlbmQoW3JlY10pXG4gIH1cblxuICAvKipcbiAgICogXHU1OTA0XHU3NDA2IG5vdGljZVx1RkYxQVx1NTNFQVx1OEJBNFx1NjRBNFx1NTZERVx1RkYwQ1x1NTE3Nlx1NEY1OVx1NUZGRFx1NzU2NVx1MzAwMlxuICAgKiBAcGFyYW0gZXYgXHU0RThCXHU0RUY2XHUzMDAyXG4gICAqIEBwYXJhbSBjaGF0SWQgXHU0RjFBXHU4QkREIGlkXHUzMDAyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxuICAgKi9cbiAgZnVuY3Rpb24gaGFuZGxlTm90aWNlKGV2OiBPbmVib3RFdmVudCwgY2hhdElkOiBzdHJpbmcpOiB2b2lkIHtcbiAgICBpZiAoZXYubm90aWNlX3R5cGUgIT09ICdncm91cF9yZWNhbGwnICYmIGV2Lm5vdGljZV90eXBlICE9PSAnZnJpZW5kX3JlY2FsbCcpIHJldHVyblxuICAgIGNvbnN0IG1pZCA9IGV2Lm1lc3NhZ2VfaWQgPT09IHVuZGVmaW5lZCB8fCBldi5tZXNzYWdlX2lkID09PSBudWxsID8gJycgOiBTdHJpbmcoZXYubWVzc2FnZV9pZClcbiAgICBpZiAobWlkID09PSAnJykgcmV0dXJuXG4gICAgZmVlZC5tYXJrUmVjYWxsZWQoY2hhdElkLCBtaWQpXG4gIH1cblxuICAvKipcbiAgICogXHU0RThCXHU0RUY2XHU0RTNCXHU2RDQxXHU3QTBCXHVGRjFBXHU4OUUzXHU2NzkwXHU0RjFBXHU4QkREIFx1MjE5MiBcdTY3NDNcdTk2NTBcdTk1RjggXHUyMTkyIFx1Nzg2Q1x1OEZDN1x1NkVFNCBcdTIxOTIgXHU4NDNEXHU3NkQ4IFx1MjE5MiBcdTUyMDZcdTUzRDFcdTMwMDJcbiAgICogQHBhcmFtIGV2IFx1NEU4Qlx1NEVGNlx1MzAwMlxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcbiAgICovXG4gIGZ1bmN0aW9uIGhhbmRsZShldjogT25lYm90RXZlbnQpOiB2b2lkIHtcbiAgICBjb25zdCBjaGF0SWQgPSBjaGF0SWRPZihldilcbiAgICBpZiAoY2hhdElkID09PSBudWxsKSByZXR1cm5cbiAgICBpZiAoIWFjY2Vzcy5jYW5SZWFkKGNoYXRJZCkpIHJldHVyblxuXG4gICAgaWYgKGV2LnBvc3RfdHlwZSA9PT0gJ25vdGljZScpIHtcbiAgICAgIGhhbmRsZU5vdGljZShldiwgY2hhdElkKVxuICAgICAgcmV0dXJuXG4gICAgfVxuICAgIGlmIChldi5wb3N0X3R5cGUgPT09ICdyZXF1ZXN0Jykge1xuICAgICAgaGFuZGxlUmVxdWVzdChldiwgY2hhdElkKVxuICAgICAgcmV0dXJuXG4gICAgfVxuICAgIGlmIChldi5wb3N0X3R5cGUgIT09ICdtZXNzYWdlJyAmJiBldi5wb3N0X3R5cGUgIT09ICdtZXNzYWdlX3NlbnQnKSByZXR1cm5cbiAgICBpZiAoaXNTZWxmKGV2LCBzZWxmVWluKSB8fCBpc0VtcHR5KGV2KSkgcmV0dXJuXG5cbiAgICBjb25zdCByZWMgPSB0b0ZlZWRSZWNvcmQoZXYsIGNoYXRJZCwgbnVsbCwgeyBzZWxmVWluIH0pXG4gICAgLy8gXHU1RTQyXHU3QjQ5XHU1NDdEXHU0RTJEXHVGRjA4XHU5MUNEXHU1OTBEXHU2Mjk1XHU5MDEyXHVGRjA5XHU0RTBEXHU1MThEXHU1MjA2XHU1M0QxXHVGRjBDXHU5MDdGXHU1MTREXHU0RTBCXHU2RTM4XHU2MjhBXHU1NDBDXHU0RTAwXHU2NzYxXHU1OTA0XHU3NDA2XHU0RTI0XHU2QjIxXG4gICAgaWYgKGZlZWQuYXBwZW5kKFtyZWNdKSA+IDApIHtcbiAgICAgIGxvZz8uZGVidWcoYCR7Y2hhdElkfSBbJHtyZWMuc3JjfV0gJHtyZWMubmlja30oJHtyZWMudWlkfSk6ICR7cmVjLnRleHR9YClcbiAgICAgIGRpc3BhdGNoKHJlYylcbiAgICB9XG4gIH1cblxuICByZXR1cm4ge1xuICAgIG9uRXZlbnQoZXY6IE9uZWJvdEV2ZW50KTogdm9pZCB7XG4gICAgICB0cnkge1xuICAgICAgICBoYW5kbGUoZXYpXG4gICAgICB9IGNhdGNoIChlcnJvcikge1xuICAgICAgICBsb2c/Lndhcm4oYFx1NEU4Qlx1NEVGNlx1NTE2NVx1NTNFM1x1NTkwNFx1NzQwNlx1NTkzMVx1OEQyNVx1RkYxQSR7ZXJyb3IgaW5zdGFuY2VvZiBFcnJvciA/IGVycm9yLm1lc3NhZ2UgOiBTdHJpbmcoZXJyb3IpfWApXG4gICAgICB9XG4gICAgfSxcbiAgfVxufVxuIiwgIi8vIEx1bWEgXHUwMEI3IFx1NjExRlx1NzdFNVx1NUM0Mlx1OEZEMFx1ODg0Q1x1NjVGNlx1ODhDNVx1OTE0RFx1RkYxQVx1NjI4QVx1Njc0M1x1OTY1MCAvIGZlZWQgLyBcdTZFMzhcdTY4MDcgLyBcdTdGM0FcdTUzRTMgLyBcdTU2REVcdTg4NjUgLyBcdTRFOEJcdTRFRjZcdTUxNjVcdTUzRTNcdTRFMzJcdTYyMTBcdTRFMDBcdTRFMkFcdTUzNTVcdTRGOEJcbi8vXG4vLyBcdThGRDlcdTY2MkZcdTZCNjVcdTlBQTQgNyBcdTc2ODRcdTY3MDBcdTVDMEZcdTg4QzVcdTkxNERcdTVDNDJcdUZGMDhcdTVCOENcdTY1NzRcdTVCQkZcdTRFM0JcdTg4QzVcdTkxNERcdTU3MjhcdTU0MEVcdTdFRURcdTZCNjVcdTlBQTRcdUZGMDlcdUZGMUFcbi8vICAgLSBcdThERUZcdTc1MzFcdTVDNDJcdTUzRUFcdTYyRkZcdThGRDlcdTRFMDBcdTRFMkFcdTUxRkFcdTUzRTNcdUZGMENcdTRFMERcdTUxNzNcdTVGQzNcdTRFMEJcdTk3NjJcdTU0MDQgc3RvcmUgXHU2MDBFXHU0RTQ4XHU1RUZBXHVGRjFCXG4vLyAgIC0gZ3JhbnRSZWFkIFx1OEZENFx1NTZERSBjaGFuZ2VkOnRydWUgXHU2NUY2XHU3QUNCXHU1MjNCXHU2MjhBXHU0RjFBXHU4QkREXHU2MzkyXHU4RkRCXHU1NkRFXHU4ODY1XHU5NjFGXHU1MjE3XHVGRjA4XHU4RkQ5XHU0RTAwXHU2QjY1XHU1NzI4XHU4RkQ5XHU5MUNDXHU2M0E1XHVGRjA5XHVGRjFCXG4vLyAgIC0gXHU1NkRFXHU4ODY1XHU4RkRCXHU1RUE2XHU2NTM2XHU2MjEwXHU0RTAwXHU0RUZEXHU1MTg1XHU1QjU4XHU1RkVCXHU3MTY3XHVGRjBDXHU5NzYyXHU2NzdGXHU4RjZFXHU4QkUyIC9iYWNrZmlsbCBcdTVDMzFcdTgwRkRcdTc3MEJcdTUyMzBcdTMwMENcdTZCNjNcdTU3MjhcdTU0MENcdTZCNjVcdUZGMUFkb25lL3RvdGFsXHUzMDBEXHVGRjFCXG4vLyAgIC0gXHU2MzA5XHU0RjFBXHU4QkREXHU2RTA1XHU5NjY0XHU3RURGXHU0RTAwXHU4RDcwXHU4RkQ5XHU5MUNDXHVGRjFBZmVlZCBcdTg4NEMgKyBcdTZFMzhcdTY4MDcgKyBcdTdGM0FcdTUzRTNcdTRFMDBcdThENzdcdTUyMjBcdUZGMENcdTVFNzZcdTUxOTlcdTRFMDBcdTY3NjEgYXVkaXQgXHU3NTU5XHU3NUQ1XHUzMDAyXG5cbmltcG9ydCB0eXBlIHsgTG9nU2luayB9IGZyb20gJy4uL2NvcmUvbG9nZ2VyLmpzJ1xuaW1wb3J0IHsgcmVkYWN0IH0gZnJvbSAnLi4vY29yZS9yZWRhY3QuanMnXG5pbXBvcnQgeyBkYXRhRGlyIGFzIGx1bWFEYXRhRGlyIH0gZnJvbSAnLi4vY29yZS9zdG9yZS5qcydcbmltcG9ydCB7IGNyZWF0ZUFjY2Vzc1N0b3JlIH0gZnJvbSAnLi4vY29yZS9zdG9yZS9hY2Nlc3MuanMnXG5pbXBvcnQgdHlwZSB7IEFjY2Vzc1N0b3JlLCBDaGF0UGVybXMgfSBmcm9tICcuLi9jb3JlL3N0b3JlL2FjY2Vzcy5qcydcbmltcG9ydCB0eXBlIHsgSGlzdG9yeU1zZyB9IGZyb20gJy4uL29uZWJvdC9oaXN0b3J5LmpzJ1xuaW1wb3J0IHsgY3JlYXRlQXVkaXQgfSBmcm9tICcuL2F1ZGl0LmpzJ1xuaW1wb3J0IHR5cGUgeyBBdWRpdFN0b3JlIH0gZnJvbSAnLi9hdWRpdC5qcydcbmltcG9ydCB7IGNyZWF0ZUJhY2tmaWxsV29ya2VyIH0gZnJvbSAnLi9iYWNrZmlsbC5qcydcbmltcG9ydCB0eXBlIHsgQmFja2ZpbGxQcm9ncmVzcywgQmFja2ZpbGxSZWFzb24sIEJhY2tmaWxsV29ya2VyIH0gZnJvbSAnLi9iYWNrZmlsbC5qcydcbmltcG9ydCB7IG9wZW5DdXJzb3JzLCBvcGVuR2FwcyB9IGZyb20gJy4vY3Vyc29ycy5qcydcbmltcG9ydCB0eXBlIHsgQ3Vyc29yU3RvcmUsIEdhcFN0b3JlIH0gZnJvbSAnLi9jdXJzb3JzLmpzJ1xuaW1wb3J0IHsgb3BlbkZlZWQgfSBmcm9tICcuL2ZlZWQuanMnXG5pbXBvcnQgdHlwZSB7IEZlZWQgfSBmcm9tICcuL2ZlZWQuanMnXG5pbXBvcnQgeyBjcmVhdGVJbmdyZXNzIH0gZnJvbSAnLi9pbmdyZXNzLmpzJ1xuaW1wb3J0IHR5cGUgeyBJbmdyZXNzIH0gZnJvbSAnLi9pbmdyZXNzLmpzJ1xuaW1wb3J0IHR5cGUgeyBGZWVkUmVjb3JkIH0gZnJvbSAnLi90eXBlcy5qcydcblxuLyoqIFx1OTc2Mlx1Njc3Rlx1NEUwQVx1ODk4MVx1NzcwQlx1NzY4NFx1NTZERVx1ODg2NVx1OEZEQlx1NUVBNlx1NUZFQlx1NzE2N1x1MzAwMiAqL1xuZXhwb3J0IGludGVyZmFjZSBCYWNrZmlsbFZpZXcge1xuICAvKiogXHU2QjYzXHU1NzI4XHU1NkRFXHU4ODY1XHU3Njg0XHU0RjFBXHU4QkREXHU0RTBFXHU4RkRCXHU1RUE2XHVGRjFCXHU3QTdBXHU5NUYyXHU2NUY2XHU0RTNBIG51bGxcdTMwMDIgKi9cbiAgY3VycmVudDogeyBjaGF0SWQ6IHN0cmluZzsgZG9uZTogbnVtYmVyOyB0b3RhbDogbnVtYmVyIH0gfCBudWxsXG4gIC8qKiBcdTVERjJcdTUxNjVcdTk2MUZcdTRGNDZcdThGRDhcdTZDQTFcdThERDFcdTVCOENcdTc2ODRcdTRGNUNcdTRFMUFcdTY1NzBcdUZGMDhcdTU0MkJcdTZCNjNcdTU3MjhcdThERDFcdTc2ODRcdUZGMDlcdTMwMDIgKi9cbiAgcGVuZGluZzogbnVtYmVyXG4gIC8qKiBcdTY3MDBcdThGRDFcdTRFMDBcdTZCMjFcdTU2REVcdTg4NjVcdTVCOENcdTYyMTBcdTc2ODRcdTRGMUFcdThCRERcdUZGMUJcdTRFMDBcdTZCMjFcdTkwRkRcdTZDQTFcdThERDFcdThGQzdcdTY1RjZcdTRFM0EgbnVsbFx1MzAwMiAqL1xuICBsYXN0OiB7IGNoYXRJZDogc3RyaW5nOyBhdDogbnVtYmVyIH0gfCBudWxsXG59XG5cbi8qKiBcdTY1MzlcdTY3NDNcdTk2NTBcdTc2ODRcdTdFRDNcdTY3OUNcdUZGMDhcdTc2RjRcdTYzQTVcdTdFRDlcdTk3NjJcdTY3N0ZcdTYzQTVcdTUzRTNcdTVGNTNcdTU0Q0RcdTVFOTRcdTRGNTNcdUZGMDlcdTMwMDIgKi9cbmV4cG9ydCBpbnRlcmZhY2UgQWNjZXNzQ2hhbmdlIHtcbiAgLyoqIFx1NEYxQVx1OEJERCBpZFx1MzAwMiAqL1xuICBjaGF0SWQ6IHN0cmluZ1xuICAvKiogXHU2NTM5XHU1QjhDXHU0RTRCXHU1NDBFXHU3Njg0XHU4QkZCXHU2NzQzXHU5NjUwXHUzMDAyICovXG4gIHJlYWQ6IGJvb2xlYW5cbiAgLyoqIFx1NjUzOVx1NUI4Q1x1NEU0Qlx1NTQwRVx1NzY4NFx1NTE5OVx1Njc0M1x1OTY1MFx1MzAwMiAqL1xuICB3cml0ZTogYm9vbGVhblxuICAvKiogXHU2NzJDXHU2QjIxXHU2NjJGXHU1NDI2XHU3NzFGXHU3Njg0XHU2NTM5XHU0RTg2XHU2NzQzXHU5NjUwXHVGRjA4XHU5MUNEXHU1OTBEXHU2Mzg4XHU0RTg4XHU0RTNBIGZhbHNlXHVGRjA5XHUzMDAyICovXG4gIGNoYW5nZWQ6IGJvb2xlYW5cbiAgLyoqIFx1NjYyRlx1NTQyNlx1NTZFMFx1NkI2NFx1NTQyRlx1NTJBOFx1NEU4Nlx1NTM4Nlx1NTNGMlx1NTZERVx1ODg2NVx1MzAwMiAqL1xuICBiYWNrZmlsbFN0YXJ0ZWQ6IGJvb2xlYW5cbiAgLyoqIFx1NUI4Q1x1NjU3NFx1Njc0M1x1OTY1MFx1OEJCMFx1NUY1NVx1RkYwOFx1NTQyQlx1NjM4OFx1NEU4OCAvIFx1NjRBNFx1OTUwMFx1NjVGNlx1NTIzQlx1RkYwOVx1MzAwMiAqL1xuICBwZXJtczogQ2hhdFBlcm1zXG59XG5cbi8qKiBcdTYzMDlcdTRGMUFcdThCRERcdTZFMDVcdTk2NjRcdTc2ODRcdTdFRDNcdTY3OUNcdTMwMDIgKi9cbmV4cG9ydCBpbnRlcmZhY2UgUmVtb3ZlUmVzdWx0IHtcbiAgLyoqIFx1NEYxQVx1OEJERCBpZFx1MzAwMiAqL1xuICBjaGF0SWQ6IHN0cmluZ1xuICAvKiogXHU1MjIwXHU2Mzg5XHU3Njg0XHU2RDg4XHU2MDZGXHU2NzYxXHU2NTcwXHUzMDAyICovXG4gIHJlbW92ZWQ6IG51bWJlclxuICAvKiogXHU2RTM4XHU2ODA3XHU2NjJGXHU1NDI2XHU0RTAwXHU1RTc2XHU1MjIwXHU5NjY0XHUzMDAyICovXG4gIGN1cnNvcnM6IGJvb2xlYW5cbiAgLyoqIFx1NTIyMFx1NjM4OVx1NzY4NFx1N0YzQVx1NTNFM1x1Njc2MVx1NjU3MFx1MzAwMiAqL1xuICBnYXBzOiBudW1iZXJcbn1cblxuLyoqIFx1NTIxQlx1NUVGQVx1OEZEMFx1ODg0Q1x1NjVGNlx1OTcwMFx1ODk4MVx1NzY4NFx1NEY5RFx1OEQ1Nlx1MzAwMiAqL1xuZXhwb3J0IGludGVyZmFjZSBGZWVkUnVudGltZU9wdGlvbnMge1xuICAvKiogXHU2M0QyXHU0RUY2XHU2NTcwXHU2MzZFXHU2ODM5XHU3NkVFXHU1RjU1XHVGRjFCXHU0RTBEXHU0RjIwXHU3NTI4IHN0b3JlLnRzIFx1NzY4NCBkYXRhRGlyKClcdUZGMDhcdTUzRDcgTFVNQV9EQVRBX0RJUiBcdTVGNzFcdTU0Q0RcdUZGMDlcdTMwMDIgKi9cbiAgZGF0YURpcj86IHN0cmluZ1xuICAvKiogXHU0RTNCXHU0RUJBIFFRIFx1NTNGN1x1RkYxQVx1NEUzQlx1NEVCQVx1NzlDMVx1ODA0QVx1NjA1Mlx1OEJGQlx1NTE5OVx1MzAwMVx1NEUwRFx1ODQzRCBhY2Nlc3MuanNvblx1MzAwMiAqL1xuICBvd25lclVpbjogc3RyaW5nXG4gIC8qKiBcdTY3M0FcdTU2NjhcdTRFQkEgUVEgXHU1M0Y3XHVGRjFBXHU3ODZDXHU4RkM3XHU2RUU0XHU4MUVBXHU1M0QxXHU2RDg4XHU2MDZGXHUzMDAxXHU1MjI0XHU1QjlBIGF0Qm90XHUzMDAyICovXG4gIHNlbGZVaW46IHN0cmluZ1xuICAvKiogXHU1M0Q2XHU1RjUzXHU1MjREXHU2NUY2XHU1MjNCXHVGRjBDXHU5RUQ4XHU4QkE0IERhdGUubm93XHVGRjFCXHU2RDRCXHU4QkQ1XHU2Q0U4XHU1MTY1XHU1MDQ3XHU2NUY2XHU5NDlGXHUzMDAyICovXG4gIG5vdz86ICgpID0+IG51bWJlclxuICAvKiogXHU2NUU1XHU1RkQ3XHU1MUZBXHU1M0UzXHUzMDAyICovXG4gIGxvZz86IExvZ1NpbmtcbiAgLyoqIFx1NjJDOVx1NEUwMFx1OTg3NVx1NTM4Nlx1NTNGMlx1RkYxQlx1OEZERVx1NjNBNVx1NUM0Mlx1NjNBNVx1NTk3RFx1NTQwRVx1NzUzMVx1ODhDNVx1OTE0RFx1NUM0Mlx1NkNFOFx1NTE2NVx1RkYwQ1x1NEUwRFx1NEYyMFx1NjVGNlx1NTZERVx1ODg2NVx1NTNFQVx1OEJCMFx1NjVFNVx1NUZEN1x1MzAwMiAqL1xuICBmZXRjaD86IChjaGF0SWQ6IHN0cmluZywgcGFnZTogeyBzZXE/OiBudW1iZXI7IGNvdW50OiBudW1iZXIgfSkgPT4gUHJvbWlzZTxIaXN0b3J5TXNnW10+XG4gIC8qKiBcdTZCQ0ZcdTc5Q0RcdTU2REVcdTg4NjVcdTUzOUZcdTU2RTBcdTc2ODRcdTZCMjFcdTY1NzBcdTRFMEFcdTk2NTBcdUZGMENcdTlFRDhcdThCQTQgNTAwIC8gMjAwIC8gNTBcdTMwMDIgKi9cbiAgbGltaXRzPzogUmVjb3JkPEJhY2tmaWxsUmVhc29uLCBudW1iZXI+XG4gIC8qKiBcdTUzNTVcdTk4NzVcdTY3NjFcdTY1NzBcdUZGMENcdTlFRDhcdThCQTQgNTBcdTMwMDIgKi9cbiAgcGFnZVNpemU/OiBudW1iZXJcbiAgLyoqIFx1NzZGOFx1OTBCQlx1NEUyNFx1NkIyMVx1OEJGN1x1NkM0Mlx1NEU0Qlx1OTVGNFx1NzY4NFx1N0I0OVx1NUY4NVx1RkYwQ1x1OUVEOFx1OEJBNCA1MDBtc1x1MzAwMiAqL1xuICByZXF1ZXN0SW50ZXJ2YWxNcz86IG51bWJlclxuICAvKiogXHU3QjQ5XHU1Rjg1XHU1QjlFXHU3M0IwXHVGRjFCXHU2RDRCXHU4QkQ1XHU2Q0U4XHU1MTY1XHUzMDBDXHU1M0VBXHU2M0E4XHU4RkRCXHU1MDQ3XHU2NUY2XHU5NDlGXHUzMDBEXHU3Njg0XHU3MjQ4XHU2NzJDXHUzMDAyICovXG4gIHNsZWVwPzogKG1zOiBudW1iZXIpID0+IFByb21pc2U8dm9pZD5cbiAgLyoqIFx1ODQzRFx1NzZEOFx1NTQwRVx1NzY4NFx1NTIwNlx1NTNEMVx1NTFGQVx1NTNFM1x1RkYwOFNpZ25hbCAvIFx1NEYxQVx1OEJERFx1OERFRlx1NzUzMVx1NzY4NFx1NjMwMlx1NzBCOVx1RkYwOVx1RkYxQlx1OUVEOFx1OEJBNFx1NEVDMFx1NEU0OFx1OTBGRFx1NEUwRFx1NTA1QVx1MzAwMiAqL1xuICBkaXNwYXRjaD86IChyZWM6IEZlZWRSZWNvcmQpID0+IHZvaWRcbn1cblxuLyoqIFx1OEZEMFx1ODg0Q1x1NjVGNlx1NTFGQVx1NTNFM1x1RkYxQVx1OERFRlx1NzUzMVx1NEUwRVx1OTc2Mlx1Njc3Rlx1NTNFQVx1OEJBNFx1OEZEOVx1NEUwMFx1NUM0Mlx1MzAwMiAqL1xuZXhwb3J0IGludGVyZmFjZSBGZWVkUnVudGltZSB7XG4gIC8qKiBcdTY3NDNcdTk2NTBcdTcwRURcdTg4NjhcdTMwMDIgKi9cbiAgYWNjZXNzOiBBY2Nlc3NTdG9yZVxuICAvKiogXHU2RDg4XHU2MDZGXHU1QjU4XHU1MEE4XHUzMDAyICovXG4gIGZlZWQ6IEZlZWRcbiAgLyoqIFx1NkUzOFx1NjgwN1x1MzAwMiAqL1xuICBjdXJzb3JzOiBDdXJzb3JTdG9yZVxuICAvKiogXHU3RjNBXHU1M0UzXHUzMDAyICovXG4gIGdhcHM6IEdhcFN0b3JlXG4gIC8qKiBcdTY1NEZcdTYxMUZcdTUyQThcdTRGNUNcdTc1NTlcdTc1RDVcdTMwMDIgKi9cbiAgYXVkaXQ6IEF1ZGl0U3RvcmVcbiAgLyoqIFx1NTZERVx1ODg2NVx1OTYxRlx1NTIxN1x1MzAwMiAqL1xuICBiYWNrZmlsbDogQmFja2ZpbGxXb3JrZXJcbiAgLyoqIFx1NEU4Qlx1NEVGNlx1NTE2NVx1NTNFM1x1RkYwOFx1OEZERVx1NjNBNVx1NUM0Mlx1NjNBNVx1NEUwQVx1NTQwRVx1NzUzMVx1NUI4M1x1NTU4Mlx1NEU4Qlx1NEVGNlx1RkYwOVx1MzAwMiAqL1xuICBpbmdyZXNzOiBJbmdyZXNzXG4gIC8qKiBcdTYzOTJcdTRFMDBcdTZCMjEgcmVzdGFydCBcdTU2REVcdTg4NjVcdUZGMDhcdTRFM0JcdTRFQkFcdTc5QzFcdTgwNEEgKyBcdTVERjJcdTYzODhcdTY3NDNcdTRGMUFcdThCRERcdUZGMDlcdUZGMENcdTg4NjVcdTRFMEEgRFNIIFx1NTE3M1x1OTVFRFx1NjcxRlx1OTVGNFx1NzY4NFx1NkQ4OFx1NjA2Rlx1RkYxQlx1NTNFRlx1OTFDRFx1NTkwRFx1OEMwM1x1NzUyOFx1RkYwQ1x1NUU0Mlx1N0I0OVx1OTc2MCBmZWVkIFx1NEUwRVx1NkUzOFx1NjgwN1x1MzAwMiAqL1xuICBzdGFydCgpOiB2b2lkXG4gIC8qKiBcdTVCOUVcdTY1RjZcdThGREVcdTYzQTVcdTY1QURcdTdFQkZcdTU0MEVcdTkxQ0RcdTY1QjBcdThGREVcdTRFMEFcdUZGMDhmcm9tXHUyMTkydG8gXHU3QTk3XHU1M0UzXHU2Q0ExXHU1NzI4XHU2NTM2XHVGRjA5XHVGRjFBXHU3RUQ5XHU2Mzg4XHU2NzQzXHU0RjFBXHU4QkREXHU4QkIwXHU3RjNBXHU1M0UzXHU1RTc2XHU2MzkyIHJlY29ubmVjdCBcdTU2REVcdTg4NjVcdTMwMDIgKi9cbiAgbm90ZURpc2Nvbm5lY3QoZnJvbTogbnVtYmVyLCB0bzogbnVtYmVyKTogdm9pZFxuICAvKiogXHU2NTM5XHU4QkZCIC8gXHU1MTk5XHU2NzQzXHU5NjUwXHVGRjFCXHU2Mzg4XHU0RTg4XHU4QkZCXHU2NzQzXHU5NjUwXHU0RTE0XHU3NzFGXHU3Njg0XHU1M0Q4XHU2NkY0XHU2NUY2XHU4MUVBXHU1MkE4XHU2MzkyXHU1NkRFXHU4ODY1XHUzMDAyICovXG4gIHNldEFjY2VzcyhjaGF0SWQ6IHN0cmluZywgcGF0Y2g6IHsgcmVhZD86IGJvb2xlYW47IHdyaXRlPzogYm9vbGVhbiB9KTogQWNjZXNzQ2hhbmdlXG4gIC8qKiBcdTUzRDZcdTU2REVcdTg4NjVcdThGREJcdTVFQTZcdTVGRUJcdTcxNjdcdUZGMDhcdTk3NjJcdTY3N0ZcdThGNkVcdThCRTJcdUZGMDlcdTMwMDIgKi9cbiAgYmFja2ZpbGxTdGF0ZSgpOiBCYWNrZmlsbFZpZXdcbiAgLyoqIFx1NjMwOVx1NEYxQVx1OEJERFx1NkUwNVx1OTY2NFx1NkQ4OFx1NjA2Rlx1MzAwMVx1NkUzOFx1NjgwN1x1MzAwMVx1N0YzQVx1NTNFM1x1NUU3Nlx1NzU1OVx1NzVENVx1MzAwMiAqL1xuICByZW1vdmVDaGF0KGNoYXRJZDogc3RyaW5nLCB2aWE/OiBzdHJpbmcpOiBQcm9taXNlPFJlbW92ZVJlc3VsdD5cbiAgLyoqIFx1N0I0OVx1NTZERVx1ODg2NVx1OTYxRlx1NTIxN1x1OEREMVx1NUI4Q1x1RkYwOFx1NkQ0Qlx1OEJENVx1NEUwRVx1NTM3OFx1OEY3RFx1NjVGNlx1NzUyOFx1RkYwOVx1MzAwMiAqL1xuICBpZGxlKCk6IFByb21pc2U8dm9pZD5cbiAgLyoqIFx1NUYzQVx1NTIzNiBmbHVzaCBcdTVFNzZcdTUwNUNcdTVCOUFcdTY1RjZcdTU2NjhcdUZGMDhcdTYzMDJcdTVCQkZcdTRFM0JcdTc1MUZcdTU0N0RcdTU0NjhcdTY3MUZcdUZGMDlcdTMwMDIgKi9cbiAgY2xvc2UoKTogUHJvbWlzZTx2b2lkPlxufVxuXG4vKiogXHU1NkRFXHU4ODY1XHU0RTBBXHU5NjUwXHU5RUQ4XHU4QkE0XHU1MDNDXHVGRjFBXHU5OTk2XHU2QjIxXHU2Mzg4XHU0RTg4IC8gXHU1RjAwXHU2NzNBXHU4ODY1XHU5RjUwIC8gXHU5MUNEXHU4RkRFXHU4ODY1XHU5RjUwXHUzMDAyICovXG5jb25zdCBERUZBVUxUX0xJTUlUUzogUmVjb3JkPEJhY2tmaWxsUmVhc29uLCBudW1iZXI+ID0geyBncmFudDogNTAwLCByZXN0YXJ0OiAyMDAsIHJlY29ubmVjdDogNTAgfVxuXG4vKipcbiAqIFx1Njc4NFx1OTAyMFx1OEZEMFx1ODg0Q1x1NjVGNlx1RkYxQVx1NjI0MFx1NjcwOSBzdG9yZSBcdTUxNzFcdTc1MjhcdTRFMDBcdTRFMkFcdTY1NzBcdTYzNkVcdTc2RUVcdTVGNTVcdTRFMEVcdTY1RjZcdTk0OUZcdTMwMDJcbiAqIEBwYXJhbSBvcHRpb25zIFx1ODlDMSBGZWVkUnVudGltZU9wdGlvbnNcdTMwMDJcbiAqIEByZXR1cm5zIFx1OEZEMFx1ODg0Q1x1NjVGNlx1NTFGQVx1NTNFM1x1MzAwMlxuICovXG5leHBvcnQgZnVuY3Rpb24gY3JlYXRlRmVlZFJ1bnRpbWUob3B0aW9uczogRmVlZFJ1bnRpbWVPcHRpb25zKTogRmVlZFJ1bnRpbWUge1xuICBjb25zdCBub3cgPSBvcHRpb25zLm5vdyA/PyBEYXRlLm5vd1xuICBjb25zdCBsb2cgPSBvcHRpb25zLmxvZ1xuICBjb25zdCBkaXIgPSBvcHRpb25zLmRhdGFEaXIgPz8gbHVtYURhdGFEaXIoKVxuXG4gIGNvbnN0IGFjY2VzcyA9IGNyZWF0ZUFjY2Vzc1N0b3JlKHsgZGF0YURpcjogZGlyLCBvd25lclVpbjogb3B0aW9ucy5vd25lclVpbiwgbm93LCBsb2cgfSlcbiAgY29uc3QgZmVlZCA9IG9wZW5GZWVkKHsgZGF0YURpcjogZGlyLCBub3csIGxvZyB9KVxuICBjb25zdCBjdXJzb3JzID0gb3BlbkN1cnNvcnMoeyBkYXRhRGlyOiBkaXIsIGxvZyB9KVxuICBjb25zdCBnYXBzID0gb3BlbkdhcHMoeyBkYXRhRGlyOiBkaXIsIGxvZyB9KVxuICBjb25zdCBhdWRpdCA9IGNyZWF0ZUF1ZGl0KHsgZGF0YURpcjogZGlyLCBub3csIGxvZyB9KVxuXG4gIC8qKiBcdTZCNjNcdTU3MjhcdThERDFcdTc2ODRcdTRGMUFcdThCRERcdThGREJcdTVFQTZcdUZGMUJcdTdBN0FcdTk1RjJcdTY1RjZcdTRFM0EgbnVsbFx1MzAwMiAqL1xuICBsZXQgY3VycmVudDogeyBjaGF0SWQ6IHN0cmluZzsgZG9uZTogbnVtYmVyOyB0b3RhbDogbnVtYmVyIH0gfCBudWxsID0gbnVsbFxuICAvKiogXHU1REYyXHU1MTY1XHU5NjFGXHU0RjQ2XHU4RkQ4XHU2Q0ExXHU4REQxXHU1QjhDXHU3Njg0XHU0RjVDXHU0RTFBXHU2NTcwXHUzMDAyICovXG4gIGxldCBwZW5kaW5nID0gMFxuICAvKiogXHU2NzAwXHU4RkQxXHU0RTAwXHU2QjIxXHU1NkRFXHU4ODY1XHU1QjhDXHU2MjEwXHU3Njg0XHU0RjFBXHU4QkREXHUzMDAyICovXG4gIGxldCBsYXN0OiB7IGNoYXRJZDogc3RyaW5nOyBhdDogbnVtYmVyIH0gfCBudWxsID0gbnVsbFxuXG4gIGNvbnN0IGJhY2tmaWxsID0gY3JlYXRlQmFja2ZpbGxXb3JrZXIoe1xuICAgIGZlZWQsXG4gICAgY3Vyc29ycyxcbiAgICBnYXBzLFxuICAgIGZldGNoOlxuICAgICAgb3B0aW9ucy5mZXRjaCA/P1xuICAgICAgKGFzeW5jICgpID0+IHtcbiAgICAgICAgdGhyb3cgbmV3IEVycm9yKCdPbmVCb3QgXHU3RjUxXHU1MTczXHU4RkQ4XHU2Q0ExXHU2M0E1XHU1MTY1XHVGRjBDXHU1NkRFXHU4ODY1XHU2NjgyXHU0RTBEXHU1M0VGXHU3NTI4JylcbiAgICAgIH0pLFxuICAgIGxpbWl0czogb3B0aW9ucy5saW1pdHMgPz8gREVGQVVMVF9MSU1JVFMsXG4gICAgcGFnZVNpemU6IG9wdGlvbnMucGFnZVNpemUsXG4gICAgcmVxdWVzdEludGVydmFsTXM6IG9wdGlvbnMucmVxdWVzdEludGVydmFsTXMsXG4gICAgc2xlZXA6IG9wdGlvbnMuc2xlZXAsXG4gICAgbm93LFxuICAgIHNlbGZVaW46IG9wdGlvbnMuc2VsZlVpbixcbiAgICBsb2csXG4gIH0pXG5cbiAgYmFja2ZpbGwub25Qcm9ncmVzcygocHJvZ3Jlc3M6IEJhY2tmaWxsUHJvZ3Jlc3MpOiB2b2lkID0+IHtcbiAgICBjdXJyZW50ID0geyBjaGF0SWQ6IHByb2dyZXNzLmNoYXRJZCwgZG9uZTogcHJvZ3Jlc3MuZG9uZSwgdG90YWw6IHByb2dyZXNzLnRvdGFsIH1cbiAgfSlcbiAgYmFja2ZpbGwub25Eb25lKChkb25lKTogdm9pZCA9PiB7XG4gICAgcGVuZGluZyA9IE1hdGgubWF4KDAsIHBlbmRpbmcgLSAxKVxuICAgIGlmIChjdXJyZW50Py5jaGF0SWQgPT09IGRvbmUuY2hhdElkKSBjdXJyZW50ID0gbnVsbFxuICAgIGxhc3QgPSB7IGNoYXRJZDogZG9uZS5jaGF0SWQsIGF0OiBub3coKSB9XG4gIH0pXG5cbiAgY29uc3QgaW5ncmVzcyA9IGNyZWF0ZUluZ3Jlc3Moe1xuICAgIGFjY2VzcyxcbiAgICBmZWVkLFxuICAgIGRpc3BhdGNoOiBvcHRpb25zLmRpc3BhdGNoID8/ICgoKSA9PiB7fSksXG4gICAgc2VsZlVpbjogb3B0aW9ucy5zZWxmVWluLFxuICAgIGxvZyxcbiAgfSlcblxuICAvKipcbiAgICogXHU2MjhBXHU0RjFBXHU4QkREXHU2MzkyXHU4RkRCXHU1NkRFXHU4ODY1XHU5NjFGXHU1MjE3XHVGRjBDXHU1RTc2XHU4QkIwXHU4RDI2XHU3QjQ5XHU1QjgzXHU3RUQzXHU2NzVGXHUzMDAyXG4gICAqIEBwYXJhbSBjaGF0SWQgXHU0RjFBXHU4QkREIGlkXHUzMDAyXG4gICAqIEBwYXJhbSByZWFzb24gXHU1NkRFXHU4ODY1XHU1MzlGXHU1NkUwXHUzMDAyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxuICAgKi9cbiAgZnVuY3Rpb24gZW5xdWV1ZUJhY2tmaWxsKGNoYXRJZDogc3RyaW5nLCByZWFzb246IEJhY2tmaWxsUmVhc29uKTogdm9pZCB7XG4gICAgcGVuZGluZyArPSAxXG4gICAgYmFja2ZpbGwuZW5xdWV1ZSh7IGNoYXRJZCwgcmVhc29uIH0pXG4gIH1cblxuICAvKipcbiAgICogXHU1M0Q2XHU2N0QwXHU0RjFBXHU4QkREXHU3Njg0XHU1QjhDXHU2NTc0XHU2NzQzXHU5NjUwXHVGRjFCXHU2Q0ExXHU2NzA5XHU4QkIwXHU1RjU1XHU2NUY2XHU2MzA5XHU5RUQ4XHU4QkE0XHU1MDNDICsgXHU1RjUzXHU0RTBCXHU1RjAwXHU1MTczXHU2MkZDXHU0RTAwXHU2ODNDXHUzMDAyXG4gICAqIEBwYXJhbSBjaGF0SWQgXHU0RjFBXHU4QkREIGlkXHUzMDAyXG4gICAqIEByZXR1cm5zIFx1Njc0M1x1OTY1MFx1OEJCMFx1NUY1NVx1MzAwMlxuICAgKi9cbiAgZnVuY3Rpb24gcGVybXNPZihjaGF0SWQ6IHN0cmluZyk6IENoYXRQZXJtcyB7XG4gICAgY29uc3QgZm91bmQgPSBhY2Nlc3MubGlzdCgpLmZpbmQoKGl0ZW0pID0+IGl0ZW0uY2hhdElkID09PSBjaGF0SWQpXG4gICAgaWYgKGZvdW5kKSB7XG4gICAgICByZXR1cm4ge1xuICAgICAgICByZWFkOiBmb3VuZC5yZWFkLFxuICAgICAgICB3cml0ZTogZm91bmQud3JpdGUsXG4gICAgICAgIHJlYWRHcmFudGVkQXQ6IGZvdW5kLnJlYWRHcmFudGVkQXQsXG4gICAgICAgIHdyaXRlR3JhbnRlZEF0OiBmb3VuZC53cml0ZUdyYW50ZWRBdCxcbiAgICAgICAgcmV2b2tlZFJlYWRBdDogZm91bmQucmV2b2tlZFJlYWRBdCxcbiAgICAgICAgcmV2b2tlZFdyaXRlQXQ6IGZvdW5kLnJldm9rZWRXcml0ZUF0LFxuICAgICAgfVxuICAgIH1cbiAgICByZXR1cm4ge1xuICAgICAgcmVhZDogYWNjZXNzLmNhblJlYWQoY2hhdElkKSxcbiAgICAgIHdyaXRlOiBhY2Nlc3MuY2FuV3JpdGUoY2hhdElkKSxcbiAgICAgIHJlYWRHcmFudGVkQXQ6IG51bGwsXG4gICAgICB3cml0ZUdyYW50ZWRBdDogbnVsbCxcbiAgICAgIHJldm9rZWRSZWFkQXQ6IG51bGwsXG4gICAgICByZXZva2VkV3JpdGVBdDogbnVsbCxcbiAgICB9XG4gIH1cblxuICByZXR1cm4ge1xuICAgIGFjY2VzcyxcbiAgICBmZWVkLFxuICAgIGN1cnNvcnMsXG4gICAgZ2FwcyxcbiAgICBhdWRpdCxcbiAgICBiYWNrZmlsbCxcbiAgICBpbmdyZXNzLFxuXG4gICAgc3RhcnQoKTogdm9pZCB7XG4gICAgICAvLyBcdTRFM0JcdTRFQkFcdTc5QzFcdTgwNEFcdTRFMERcdTU3MjggYWNjZXNzLmxpc3QoKSBcdTkxQ0NcdUZGMDhcdTYwNTJcdThCRkJcdTUxOTlcdTMwMDFcdTRFMERcdTg0M0RcdTc2RDhcdUZGMDlcdUZGMENcdTg5ODFcdTUzNTVcdTcyRUNcdTUyQTBcdThGREJcdTY3NjVcbiAgICAgIGNvbnN0IGNoYXRzID0gbmV3IFNldDxzdHJpbmc+KClcbiAgICAgIGNvbnN0IG93bmVyID0gYWNjZXNzLm93bmVyQ2hhdElkKClcbiAgICAgIGlmIChvd25lciAhPT0gJycpIGNoYXRzLmFkZChvd25lcilcbiAgICAgIGZvciAoY29uc3QgaXRlbSBvZiBhY2Nlc3MubGlzdCgpKSBpZiAoaXRlbS5yZWFkKSBjaGF0cy5hZGQoaXRlbS5jaGF0SWQpXG4gICAgICBmb3IgKGNvbnN0IGNoYXRJZCBvZiBjaGF0cykgZW5xdWV1ZUJhY2tmaWxsKGNoYXRJZCwgJ3Jlc3RhcnQnKVxuICAgICAgaWYgKGNoYXRzLnNpemUgPiAwKSBsb2c/LmluZm8oYFx1NTQyRlx1NTJBOFx1NTZERVx1ODg2NVx1RkYxQSR7Y2hhdHMuc2l6ZX0gXHU0RTJBXHU0RjFBXHU4QkREXHVGRjA4XHU1NDJCXHU0RTNCXHU0RUJBXHU3OUMxXHU4MDRBXHVGRjA5YClcbiAgICB9LFxuXG4gICAgbm90ZURpc2Nvbm5lY3QoZnJvbTogbnVtYmVyLCB0bzogbnVtYmVyKTogdm9pZCB7XG4gICAgICAvLyBcdTUzRUFcdTY3MDlcdTYzODhcdTY3NDNcdTRGMUFcdThCRERcdTYyNERcdTUzRUZcdTgwRkRcdTRFMjJcdTVCOUVcdTY1RjZcdTZEODhcdTYwNkZcdUZGMENcdTdGM0FcdTUzRTNcdTRFNUZcdTVDMzFcdTUzRUFcdTRFM0FcdTVCODNcdTRFRUNcdThCQjBcbiAgICAgIGNvbnN0IGNoYXRzID0gbmV3IFNldDxzdHJpbmc+KClcbiAgICAgIGNvbnN0IG93bmVyID0gYWNjZXNzLm93bmVyQ2hhdElkKClcbiAgICAgIGlmIChvd25lciAhPT0gJycpIGNoYXRzLmFkZChvd25lcilcbiAgICAgIGZvciAoY29uc3QgaXRlbSBvZiBhY2Nlc3MubGlzdCgpKSBpZiAoaXRlbS5yZWFkKSBjaGF0cy5hZGQoaXRlbS5jaGF0SWQpXG4gICAgICBpZiAoY2hhdHMuc2l6ZSA9PT0gMCkgcmV0dXJuXG4gICAgICBmb3IgKGNvbnN0IGNoYXRJZCBvZiBjaGF0cykge1xuICAgICAgICAvLyBcdTUxNDhcdThCQjBcdTdGM0FcdTUzRTNcdTUxOERcdTYzOTJcdTU2REVcdTg4NjVcdUZGMUFcdTU2REVcdTg4NjVcdTg4NjVcdTVGOTdcdTRFMEFcdTc2ODRcdTkwRThcdTUyMDZcdTRGMUFcdTg4QUJcdTVFNDJcdTdCNDlcdTdEMjJcdTVGMTVcdTYzMjFcdTRGNEZcdTkxQ0RcdTU5MERcdTUxNjVcdTVFOTNcdUZGMENcdTg4NjVcdTRFMERcdTRFMEFcdTc2ODRcdTc1NTlcdTc3NDBcdTdGM0FcdTUzRTNcdTUzRUZcdTg5RTNcdTkxQ0FcbiAgICAgICAgZ2Fwcy5yZWNvcmQoeyBjaGF0SWQsIGF0OiB0bywgcmVhc29uOiAnXHU4RkRFXHU2M0E1XHU0RTJEXHU2NUFEJywgZnJvbUF0OiBmcm9tLCB0b0F0OiB0bywgYmY6ICdyZWNvbm5lY3QnIH0pXG4gICAgICAgIGVucXVldWVCYWNrZmlsbChjaGF0SWQsICdyZWNvbm5lY3QnKVxuICAgICAgfVxuICAgICAgbG9nPy5pbmZvKFxuICAgICAgICByZWRhY3QoYFx1NUI5RVx1NjVGNlx1OEZERVx1NjNBNVx1NjVBRFx1N0VCRiAke01hdGgucm91bmQoKHRvIC0gZnJvbSkgLyAxMDAwKX0gXHU3OUQyXHU1NDBFXHU2MDYyXHU1OTBEXHVGRjFBJHtjaGF0cy5zaXplfSBcdTRFMkFcdTRGMUFcdThCRERcdThCQjBcdTdGM0FcdTUzRTNcdTVFNzZcdTYzOTJcdTkxQ0RcdThGREVcdTU2REVcdTg4NjVgKSxcbiAgICAgIClcbiAgICB9LFxuXG4gICAgc2V0QWNjZXNzKGNoYXRJZDogc3RyaW5nLCBwYXRjaDogeyByZWFkPzogYm9vbGVhbjsgd3JpdGU/OiBib29sZWFuIH0pOiBBY2Nlc3NDaGFuZ2Uge1xuICAgICAgbGV0IGNoYW5nZWQgPSBmYWxzZVxuICAgICAgbGV0IGJhY2tmaWxsU3RhcnRlZCA9IGZhbHNlXG4gICAgICBpZiAocGF0Y2gucmVhZCA9PT0gdHJ1ZSkge1xuICAgICAgICBjb25zdCByZXN1bHQgPSBhY2Nlc3MuZ3JhbnRSZWFkKGNoYXRJZClcbiAgICAgICAgY2hhbmdlZCA9IGNoYW5nZWQgfHwgcmVzdWx0LmNoYW5nZWRcbiAgICAgICAgaWYgKHJlc3VsdC5jaGFuZ2VkKSB7XG4gICAgICAgICAgZW5xdWV1ZUJhY2tmaWxsKGNoYXRJZCwgJ2dyYW50JylcbiAgICAgICAgICBiYWNrZmlsbFN0YXJ0ZWQgPSB0cnVlXG4gICAgICAgIH1cbiAgICAgIH0gZWxzZSBpZiAocGF0Y2gucmVhZCA9PT0gZmFsc2UpIHtcbiAgICAgICAgY2hhbmdlZCA9IGFjY2Vzcy5yZXZva2VSZWFkKGNoYXRJZCkuY2hhbmdlZCB8fCBjaGFuZ2VkXG4gICAgICB9XG4gICAgICBpZiAocGF0Y2gud3JpdGUgPT09IHRydWUpIGNoYW5nZWQgPSBhY2Nlc3MuZ3JhbnRXcml0ZShjaGF0SWQpLmNoYW5nZWQgfHwgY2hhbmdlZFxuICAgICAgZWxzZSBpZiAocGF0Y2gud3JpdGUgPT09IGZhbHNlKSBjaGFuZ2VkID0gYWNjZXNzLnJldm9rZVdyaXRlKGNoYXRJZCkuY2hhbmdlZCB8fCBjaGFuZ2VkXG5cbiAgICAgIGNvbnN0IHBlcm1zID0gcGVybXNPZihjaGF0SWQpXG4gICAgICAvLyBcdTRGMUFcdThCREQgaWQgXHU0RTBEXHU2NjJGXHU2NTRGXHU2MTFGXHU1MDNDXHVGRjBDXHU0RjQ2XHU0RUNEXHU3RURGXHU0RTAwXHU4RkM3IHJlZGFjdFx1RkYwQ1x1OTA3Rlx1NTE0RFx1NUMwNlx1Njc2NVx1NjVFNVx1NUZEN1x1OTFDQ1x1NkRGN1x1OEZEQlx1NTIyQlx1NzY4NFx1NUI1N1x1NkJCNVxuICAgICAgbG9nPy5pbmZvKFxuICAgICAgICByZWRhY3QoXG4gICAgICAgICAgYFx1NEYxQVx1OEJERFx1Njc0M1x1OTY1MCAke2NoYXRJZH1cdUZGMUFcdThCRkI9JHtwZXJtcy5yZWFkID8gJ1x1NUYwMCcgOiAnXHU1MTczJ30gXHU1MTk5PSR7cGVybXMud3JpdGUgPyAnXHU1RjAwJyA6ICdcdTUxNzMnfSR7Y2hhbmdlZCA/ICdcdUZGMDhcdTVERjJcdTUzRDhcdTY2RjRcdUZGMDknIDogJ1x1RkYwOFx1NjVFMFx1NTNEOFx1NTMxNlx1RkYwOSd9YCxcbiAgICAgICAgKSxcbiAgICAgIClcbiAgICAgIHJldHVybiB7IGNoYXRJZCwgcmVhZDogcGVybXMucmVhZCwgd3JpdGU6IHBlcm1zLndyaXRlLCBjaGFuZ2VkLCBiYWNrZmlsbFN0YXJ0ZWQsIHBlcm1zIH1cbiAgICB9LFxuXG4gICAgYmFja2ZpbGxTdGF0ZSgpOiBCYWNrZmlsbFZpZXcge1xuICAgICAgcmV0dXJuIHsgY3VycmVudCwgcGVuZGluZywgbGFzdCB9XG4gICAgfSxcblxuICAgIGFzeW5jIHJlbW92ZUNoYXQoY2hhdElkOiBzdHJpbmcsIHZpYSA9ICdhcGknKTogUHJvbWlzZTxSZW1vdmVSZXN1bHQ+IHtcbiAgICAgIGNvbnN0IHJlbW92ZWQgPSBhd2FpdCBmZWVkLnJlbW92ZUNoYXQoY2hhdElkKVxuICAgICAgY29uc3QgY3Vyc29yc1JlbW92ZWQgPSBjdXJzb3JzLnJlbW92ZShjaGF0SWQpXG4gICAgICBjb25zdCBnYXBzUmVtb3ZlZCA9IGdhcHMuY2xlYXIoY2hhdElkKVxuICAgICAgYXVkaXQucmVjb3JkKHsgYWN0aW9uOiAnZmVlZC5yZW1vdmUnLCBjaGF0SWQsIHJlbW92ZWQsIGN1cnNvcnM6IGN1cnNvcnNSZW1vdmVkLCBnYXBzOiBnYXBzUmVtb3ZlZCwgdmlhIH0pXG4gICAgICBsb2c/LmluZm8oXG4gICAgICAgIHJlZGFjdChcbiAgICAgICAgICBgXHU2RTA1XHU5NjY0XHU0RjFBXHU4QkREXHU2NTcwXHU2MzZFICR7Y2hhdElkfVx1RkYxQVx1NkQ4OFx1NjA2RiAke3JlbW92ZWR9IFx1Njc2MVx1RkYwQ1x1NkUzOFx1NjgwNyAke2N1cnNvcnNSZW1vdmVkID8gJ1x1NURGMlx1NTIyMCcgOiAnXHU2NUUwJ31cdUZGMENcdTdGM0FcdTUzRTMgJHtnYXBzUmVtb3ZlZH0gXHU2NzYxYCxcbiAgICAgICAgKSxcbiAgICAgIClcbiAgICAgIHJldHVybiB7IGNoYXRJZCwgcmVtb3ZlZCwgY3Vyc29yczogY3Vyc29yc1JlbW92ZWQsIGdhcHM6IGdhcHNSZW1vdmVkIH1cbiAgICB9LFxuXG4gICAgYXN5bmMgaWRsZSgpOiBQcm9taXNlPHZvaWQ+IHtcbiAgICAgIGF3YWl0IGJhY2tmaWxsLmlkbGUoKVxuICAgIH0sXG5cbiAgICBhc3luYyBjbG9zZSgpOiBQcm9taXNlPHZvaWQ+IHtcbiAgICAgIGF3YWl0IGZlZWQuY2xvc2UoKVxuICAgIH0sXG4gIH1cbn1cbiIsICIvLyBMdW1hIFx1MDBCNyBcdTVCQkZcdTRFM0JcdTUzNEFcdThGQjlcdUZGMDhEU0ggXHU2M0QyXHU0RUY2XHU1MTY1XHU1M0UzXHVGRjA5XHJcbi8vXHJcbi8vIFx1NTNFQVx1NTA1QVx1ODhDNVx1OTE0RFx1RkYxQVx1NUVGQVx1NjVFNVx1NUZEN1x1NTY2OCBcdTIxOTIgXHU1RUZBXHU2M0E3XHU1MjM2XHU5NzYyIFx1MjE5MiBcdTYzMDJcdTk3NjJcdTY3N0ZcdThERUZcdTc1MzEgXHUyMTkyIFx1NjNBNVx1NjNEMlx1NEVGNlx1NzUxRlx1NTQ3RFx1NTQ2OFx1NjcxRlx1MzAwMlxyXG4vLyBcdTUxNzdcdTRGNTNcdTUyMDZcdTVDNDJcdUZGMUFcclxuLy8gICAtIGhvc3QvY29udHJvbC50c1x1RkYxQVx1OTE0RFx1N0Y2RVx1MzAwMVNub3dMdW1hIFx1OEZEQlx1N0EwQlx1NEUwRVx1NjNBNVx1NTE2NVx1MzAwMVx1NzJCNlx1NjAwMVx1NUZFQlx1NzE2N1x1RkYwOFx1NEUwRFx1OEJBNCBIVFRQXHVGRjA5XHJcbi8vICAgLSBob3N0L3JvdXRlcy50c1x1RkYxQS9sdW1hL2FwaS8qIFx1NzY4NCBIVFRQIFx1OEJFRFx1NEU0OVx1RkYwOFx1NEUwRFx1NTA1QVx1NEUxQVx1NTJBMVx1NTIyNFx1NjVBRFx1RkYwOVxyXG4vLyAgIC0gb25lYm90L3Nub3dsdW1hL1x1RkYxQVNub3dMdW1hIFx1NjhDMFx1NkQ0Qlx1MzAwMVx1NjNBN1x1NTIzNlx1NTNGMFx1NUJBMlx1NjIzN1x1N0FFRlx1MzAwMVx1OEZEQlx1N0EwQlx1N0JBMVx1NzQwNlxyXG4vLyAgIC0gb25lYm90L2dhdGV3YXkudHNcdUZGMUFPbmVCb3QgXHU0RThCXHU0RUY2XHU2M0E1XHU1MTY1XHVGRjA4XHU2QjYzXHU1NDExIFdTICsgXHU2NUFEXHU3RUJGXHU5MUNEXHU4RkRFXHVGRjA5XHJcbi8vICAgLSBzdG9yZS9ydW50aW1lLnRzXHVGRjFBXHU2MTFGXHU3N0U1XHU1QzQyXHU4RkQwXHU4ODRDXHU2NUY2XHVGRjA4XHU2NzQzXHU5NjUwIC8gZmVlZCAvIFx1NTZERVx1ODg2NSAvIFx1NEU4Qlx1NEVGNlx1NTE2NVx1NTNFM1x1RkYwOVxyXG4vLyBcdThGRDhcdTZDQTFcdTUwNUFcdTc2ODRcdUZGMUFcdTgwNEFcdTU5MjlcdTRFMkRcdTY3QTJcdUZGMDhTaWduYWwgLyBcdTRGMUFcdThCREQgLyBcdTYyOTVcdTkwMTJcdUZGMENcdTg5QzEgbWFya2Rvd24vXHU1MjA2XHU2QjY1XHU1QjlFXHU3M0IwXHU2NUI5XHU2ODQ4Lm1kIFx1N0IyQyAxIFx1NkI2NVx1OEQ3N1x1RkYwOVx1MzAwMlxyXG4vL1xyXG4vLyBcdTZDRThcdTYxMEZcdUZGMUFcdThGRDlcdTRFMkFcdTY1ODdcdTRFRjZcdTY2MkYgVHlwZVNjcmlwdCBcdTZFOTBcdTc4MDFcdUZGMENEU0ggXHU1QjlFXHU5NjQ1XHU1MkEwXHU4RjdEXHU3Njg0XHU2NjJGIHNjcmlwdHMvYnVpbGQtaG9zdC5tanMgXHU2MjUzXHU1MUZBXHU2NzY1XHU3Njg0IGRpc3QvaG9zdC5qc1x1MzAwMlxyXG4vLyBcdTY1MzlcdTVCOENcdTVGQzVcdTk4N0IgYG5wbSBydW4gYnVpbGQ6aG9zdGAgXHU1RTc2XHU5MUNEXHU1NDJGIERTSFx1MzAwMlxyXG5cclxuaW1wb3J0IHsgY3JlYXRlTG9nZ2VyIH0gZnJvbSAnLi9jb3JlL2xvZ2dlci5qcydcclxuaW1wb3J0IHsgY3JlYXRlQ29udHJvbCB9IGZyb20gJy4vaG9zdC9jb250cm9sLmpzJ1xyXG5pbXBvcnQgeyByZWdpc3RlclJvdXRlcyB9IGZyb20gJy4vaG9zdC9yb3V0ZXMuanMnXHJcbmltcG9ydCB7IGNyZWF0ZUV2ZW50Q2xpZW50IH0gZnJvbSAnLi9vbmVib3QvZ2F0ZXdheS5qcydcclxuaW1wb3J0IHsgZmV0Y2hGcmllbmRIaXN0b3J5LCBmZXRjaEdyb3VwSGlzdG9yeSB9IGZyb20gJy4vb25lYm90L2hpc3RvcnkuanMnXHJcbmltcG9ydCB7IGNyZWF0ZUZlZWRSdW50aW1lIH0gZnJvbSAnLi9zdG9yZS9ydW50aW1lLmpzJ1xyXG5pbXBvcnQgdHlwZSB7IEhvc3RDb250ZXh0IH0gZnJvbSAnLi90eXBlcy9ob3N0LWNvbnRleHQuanMnXHJcblxyXG4vKiogXHU2M0QyXHU0RUY2XHU1NDBEXHVGRjFBXHU0RTBFIGNvcmRpcy5wYXRjaC55bWwgXHU5MUNDXHU3Njg0IGlkIFx1NEUwMFx1ODFGNFx1RkYwQ1x1NjVFNVx1NUZEN1x1NTQ4Q1x1OTc2Mlx1Njc3Rlx1OTFDQ1x1OTBGRFx1NjMwOVx1OEZEOVx1NEUyQVx1NTQwRFx1NUI1N1x1NjI3RVx1NUI4M1x1MzAwMiAqL1xyXG5leHBvcnQgY29uc3QgbmFtZSA9ICdsdW1hJ1xyXG5cclxuLyoqIFx1OTcwMFx1ODk4MVx1NzY4NFx1NUJCRlx1NEUzQlx1NjcwRFx1NTJBMVx1RkYxQVx1OTc2Mlx1Njc3Rlx1NjNBNVx1NTNFM1x1ODk4MVx1NzUyOCB3ZWJTZXJ2ZXJcdUZGMUJcdTZDQTFcdTY3MDlcdTVCODNcdTVDMzFcdTUzRUFcdThERDFcdTU0MEVcdTUzRjBcdTc2ODQgU25vd0x1bWEgXHU3QkExXHU3NDA2XHUzMDAyICovXHJcbmV4cG9ydCBjb25zdCBpbmplY3QgPSBbJ3dlYlNlcnZlciddXHJcblxyXG4vKiogXHU5NzYyXHU2NzdGXHU2M0E1XHU1M0UzXHU1MjREXHU3RjAwXHVGRjBDXHU3RjUxXHU5ODc1XHU1MzRBXHU4RkI5XHU1MTk5XHU2QjdCXHU1NDBDXHU0RTAwXHU0RTJBXHU1MDNDXHUzMDAyICovXHJcbmNvbnN0IFBSRUZJWCA9ICcvbHVtYS9hcGknXHJcblxyXG4vKipcclxuICogXHU2M0QyXHU0RUY2XHU2MzAyXHU4RjdEXHU1MTY1XHU1M0UzXHVGRjBDXHU3NTMxIERTSCBcdTU3MjhcdTZGQzBcdTZEM0JcdThCRTVcdTYzRDJcdTRFRjZcdTY1RjZcdThDMDNcdTc1MjhcdTMwMDJcclxuICogQHBhcmFtIGN0eCBEU0ggXHU1QkJGXHU0RTNCXHU0RTBBXHU0RTBCXHU2NTg3XHVGRjA4XHU3NTI4XHU1MjMwXHU3Njg0XHU2NzBEXHU1MkExXHU4OUMxIHNyYy90eXBlcy9ob3N0LWNvbnRleHQudHNcdUZGMDlcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBhcHBseShjdHg6IEhvc3RDb250ZXh0KTogdm9pZCB7XHJcbiAgY29uc3QgbG9nZ2VyID0gY3JlYXRlTG9nZ2VyKHsgZHNoOiBjdHggfSlcclxuICBjb25zdCBsb2cgPSBsb2dnZXIuY2hpbGQoJ2NvcmUnKVxyXG4gIGNvbnN0IGNvbnRyb2wgPSBjcmVhdGVDb250cm9sKGxvZ2dlcilcclxuICAvLyBcdTY3NDNcdTk2NTAgLyBcdTVCNThcdTUwQTggLyBcdTU2REVcdTg4NjVcdTc2ODRcdThGRDBcdTg4NENcdTY1RjZcdUZGMUJcdTRFM0JcdTRFQkFcdTUzRjdcdTRFMEVcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTUzRDZcdTVGNTNcdTUyNERcdTkxNERcdTdGNkVcdTVGRUJcdTcxNjdcdUZGMENcclxuICAvLyBcdTkxNERcdTdGNkVcdTY1MzlcdTUzRjdcdTU0MEVcdTk3NjJcdTY3N0ZcdThERUZcdTc1MzFcdTRGMUFcdTc1MjhcdTY1RTdcdTUwM0NcdTIwMTRcdTIwMTRcdTVCOENcdTY1NzRcdTkxQ0RcdTVFRkFcdTc1NTlcdTdFRDlcdTU0MEVcdTdFRURcdTc2ODRcdTVCQkZcdTRFM0JcdTg4QzVcdTkxNERcdTZCNjVcdTlBQTRcdTMwMDJcclxuICBjb25zdCBzZXR0aW5ncyA9IGNvbnRyb2wuY29uZmlnKCkuY29uZmlnXHJcbiAgY29uc3QgcnVudGltZSA9IGNyZWF0ZUZlZWRSdW50aW1lKHtcclxuICAgIG93bmVyVWluOiBzZXR0aW5ncy51c2VyUVEsXHJcbiAgICBzZWxmVWluOiBzZXR0aW5ncy5ib3RRUSxcclxuICAgIGxvZzogbG9nZ2VyLmNoaWxkKCdzdG9yZScpLFxyXG4gICAgLy8gXHU1NkRFXHU4ODY1XHU5NzYwXHU1QjgzXHU2MkM5XHU3RjUxXHU1MTczXHU1Mzg2XHU1M0YyXHVGRjFCXHU1NzMwXHU1NzQwXHU2QkNGXHU2QjIxXHU3M0IwXHU4QkZCXHVGRjBDXHU5NzYyXHU2NzdGXHU2NTM5XHU0RTg2XHU5MTREXHU3RjZFXHU0RTBCXHU0RTAwXHU4RjZFXHU4MUVBXHU1MkE4XHU3NTFGXHU2NTQ4XHJcbiAgICBmZXRjaDogYXN5bmMgKGNoYXRJZCwgcGFnZSkgPT4ge1xyXG4gICAgICBjb25zdCBlbmRwb2ludCA9IGNvbnRyb2wuZW5kcG9pbnQoKVxyXG4gICAgICBpZiAoY2hhdElkLnN0YXJ0c1dpdGgoJ2dyb3VwOicpKSB7XHJcbiAgICAgICAgcmV0dXJuIGZldGNoR3JvdXBIaXN0b3J5KGVuZHBvaW50LCBjaGF0SWQuc2xpY2UoJ2dyb3VwOicubGVuZ3RoKSwgeyBzZXE6IHBhZ2Uuc2VxLCBjb3VudDogcGFnZS5jb3VudCB9KVxyXG4gICAgICB9XHJcbiAgICAgIGlmIChjaGF0SWQuc3RhcnRzV2l0aCgncHJpdmF0ZTonKSkge1xyXG4gICAgICAgIHJldHVybiBmZXRjaEZyaWVuZEhpc3RvcnkoZW5kcG9pbnQsIGNoYXRJZC5zbGljZSgncHJpdmF0ZTonLmxlbmd0aCksIHtcclxuICAgICAgICAgIHNlcTogcGFnZS5zZXEsXHJcbiAgICAgICAgICBjb3VudDogcGFnZS5jb3VudCxcclxuICAgICAgICB9KVxyXG4gICAgICB9XHJcbiAgICAgIHRocm93IG5ldyBFcnJvcihgXHU0RjFBXHU4QkREIGlkIFx1NEUwRFx1NTQwOFx1NkNENVx1RkYxQSR7Y2hhdElkfWApXHJcbiAgICB9LFxyXG4gIH0pXHJcblxyXG4gIGNvbnN0IHdlYlNlcnZlciA9IGN0eC53ZWJTZXJ2ZXJcclxuICBpZiAoIXdlYlNlcnZlcikge1xyXG4gICAgbG9nLndhcm4oJ1x1NUJCRlx1NEUzQlx1NkNBMVx1NjcwOSB3ZWJTZXJ2ZXIgXHU2NzBEXHU1MkExXHVGRjBDXHU5NzYyXHU2NzdGXHU2M0E1XHU1M0UzXHU0RTBEXHU2Q0U4XHU1MThDXHVGRjA4XHU1NDBFXHU1M0YwXHU3Njg0IFNub3dMdW1hIFx1N0JBMVx1NzQwNlx1NzE2N1x1NUUzOFx1RkYwOScpXHJcbiAgfSBlbHNlIHtcclxuICAgIHJlZ2lzdGVyUm91dGVzKHtcclxuICAgICAgd2ViU2VydmVyLFxyXG4gICAgICBlZmZlY3Q6IChpbnN0YWxsLCBsYWJlbCkgPT4gY3R4LmVmZmVjdChpbnN0YWxsLCBsYWJlbCksXHJcbiAgICAgIHByZWZpeDogUFJFRklYLFxyXG4gICAgICBjb250cm9sLFxyXG4gICAgICBydW50aW1lLFxyXG4gICAgfSlcclxuICB9XHJcblxyXG4gIC8vIE9uZUJvdCBcdTRFOEJcdTRFRjZcdTYzQTVcdTUxNjVcdUZGMDhcdTUyMDZcdTZCNjVcdTVCOUVcdTczQjBcdTY1QjlcdTY4NDhcdTdCMkMgMCBcdTZCNjVcdUZGMDlcdUZGMUFcdThGREUgU25vd0x1bWEgXHU3Njg0XHU2QjYzXHU1NDExIFdTIFx1NjUzNlx1NTE2OFx1OTFDRlx1NEU4Qlx1NEVGNlx1MzAwMlxyXG4gIC8vIFx1NTczMFx1NTc0MFx1NkJDRlx1NkIyMVx1NUMxRFx1OEJENVx1OTBGRFx1NzNCMFx1OEJGQlx1RkYwQ1x1OTc2Mlx1Njc3Rlx1NjUzOVx1NEU4NiBTbm93THVtYSBcdTc2RUVcdTVGNTUgLyBcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTRFMEJcdTRFMDBcdThGNkVcdTgxRUFcdTUyQThcdTc1MUZcdTY1NDhcdTMwMDJcclxuICBjb25zdCBsaXZlID0gY3JlYXRlRXZlbnRDbGllbnQoe1xyXG4gICAgZW5kcG9pbnQ6ICgpID0+IGNvbnRyb2wuZW5kcG9pbnQoKSxcclxuICAgIGV4cGVjdFVpbjogc2V0dGluZ3MuYm90UVEsXHJcbiAgICBvbkV2ZW50OiAoZXYpID0+IHtcclxuICAgICAgLy8gbG9nLmRlYnVnKGByYXcgZXZlbnQ6ICR7ZXYucG9zdF90eXBlfSAke0pTT04uc3RyaW5naWZ5KGV2KS5zbGljZSgwLCAzMDApfWApXHJcbiAgICAgIHJ1bnRpbWUuaW5ncmVzcy5vbkV2ZW50KGV2KVxyXG4gICAgfSxcclxuICAgIC8vIFx1OEZERVx1NjNBNVx1NUMzMVx1N0VFQSArIFx1NzY3Qlx1NUY1NVx1NTNGN1x1NjgzOFx1NUJGOVx1OTAxQVx1OEZDN1x1RkYwOHNlbGZfaWQgXHU0RTBEXHU3QjI2XHU3Njg0XHU0RjFBXHU4OEFCXHU0RTIyXHU1RjAzXHU1RTc2XHU2NUFEXHU1RjAwXHVGRjA5XHUyMTkyIFx1NjM5Mlx1NEUwMFx1NkIyMSByZXN0YXJ0IFx1NTZERVx1ODg2NVx1RkYxQlxyXG4gICAgLy8gXHU0RTBBXHU5NzYyIFNub3dMdW1hIFx1NTQyRlx1NTJBOFx1NTQwRVx1OTBBM1x1Njc2MVx1NEVDRFx1NzEzNlx1NEZERFx1NzU1OVx1RkYxQVx1NkNBMVx1OTE0RCBXUyBcdTU3MzBcdTU3NDBcdTY1RjZcdTk3NjBcdTVCODNcdTUxNUNcdTVFOTVcclxuICAgIG9uUmVhZHk6ICgpID0+IHJ1bnRpbWUuc3RhcnQoKSxcclxuICAgIG9uUmVjb25uZWN0OiAoeyBmcm9tLCB0byB9KSA9PiBydW50aW1lLm5vdGVEaXNjb25uZWN0KGZyb20sIHRvKSxcclxuICAgIGxvZzogbG9nZ2VyLmNoaWxkKCdnYXRld2F5JyksXHJcbiAgfSlcclxuXHJcbiAgY3R4LmVmZmVjdChcclxuICAgICgpID0+ICgpID0+IHtcclxuICAgICAgLy8gXHU1Mzc4XHU4RjdEXHU1MzczIGZsdXNoXHVGRjBDXHU0RTBEXHU2MzAyIHByb2Nlc3Mub24oJ2V4aXQnKVxyXG4gICAgICB2b2lkIHJ1bnRpbWUuY2xvc2UoKVxyXG4gICAgfSxcclxuICAgICdsdW1hOiBcdTYxMUZcdTc3RTVcdTVDNDJcdTVCNThcdTUwQTgnLFxyXG4gIClcclxuXHJcbiAgY3R4LmVmZmVjdCgoKSA9PiB7XHJcbiAgICAvLyBcdTUyRkVcdTRFODZcdTMwMENcdTgxRUFcdTUyQThcdTU0MkZcdTUyQThcdTMwMERcdTVDMzFcdTYyOEEgU25vd0x1bWEgXHU2MkM5XHU4RDc3XHU2NzY1XHVGRjFCXHU4RDc3XHU2NzY1XHU0RTRCXHU1NDBFXHU1MThEXHU4ODY1XHU0RTAwXHU2QjIxXHU1Mzg2XHU1M0YyXHVGRjFBXHJcbiAgICAvLyBEU0ggXHU1MTczXHU5NUVEXHU2NzFGXHU5NUY0XHU3Njg0XHU2RDg4XHU2MDZGXHU4RkQ4XHU1NzI4XHU3RjUxXHU1MTczXHU5MUNDXHVGRjBDXHU1OTJBXHU2NUU5XHU2MkM5XHU0RjFBXHU4RkRFXHU0RTBEXHU0RTBBXHJcbiAgICB2b2lkIGNvbnRyb2wuc3RhcnQoKS50aGVuKCgpID0+IHJ1bnRpbWUuc3RhcnQoKSlcclxuICAgIHJldHVybiAoKSA9PiB7XHJcbiAgICAgIGNvbnRyb2wuc3RvcCgpXHJcbiAgICB9XHJcbiAgfSwgJ2x1bWE6IFNub3dMdW1hIFx1N0JBMVx1NzQwNicpXHJcblxyXG4gIGN0eC5lZmZlY3QoKCkgPT4ge1xyXG4gICAgLy8gXHU0RThCXHU0RUY2XHU1QkEyXHU2MjM3XHU3QUVGXHVGRjFBXHU4RkRFXHU2M0E1XHU1RkFBXHU3M0FGXHU4MUVBXHU1RTI2XHU5MUNEXHU4QkQ1XHU0RTBFXHU5MDAwXHU5MDdGXHVGRjBDU25vd0x1bWEgXHU2Q0ExXHU4RDc3XHU2NzY1XHU1QzMxXHU1MTQ4XHU3QTdBXHU4RjZDXHU5MUNEXHU2M0EyXHJcbiAgICBsaXZlLnN0YXJ0KClcclxuICAgIHJldHVybiAoKSA9PiB7XHJcbiAgICAgIHZvaWQgbGl2ZS5zdG9wKClcclxuICAgIH1cclxuICB9LCAnbHVtYTogT25lQm90IFx1NEU4Qlx1NEVGNlx1NjNBNVx1NTE2NScpXHJcbn1cclxuIl0sCiAgIm1hcHBpbmdzIjogIjtBQUtBLFNBQVMsZ0JBQWdCLGFBQWEsUUFBUSxVQUFVLGtCQUFrQjtBQUMxRSxTQUFTLFFBQUFBLGFBQVk7OztBQ0RyQixTQUFTLFlBQVksV0FBVyxjQUFjLFlBQVkscUJBQXFCO0FBQy9FLFNBQVMsZUFBZTtBQUN4QixTQUFTLFNBQVMsWUFBWTtBQVF2QixTQUFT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QUFDLEVBQUUsTUFBTSxHQUFHLE1BQU0sUUFBUSxlQUFlLE1BQU0sRUFBRTtBQUFBLElBQzlELEtBQUssT0FBTyxNQUFNLFNBQVM7QUFBQSxFQUM3QixDQUFDO0FBRUQsTUFBSTtBQUFBLElBQ0YsTUFBTSxNQUFNO0FBRVYsV0FBSyxRQUFRLE1BQU07QUFBQSxJQUNyQjtBQUFBLElBQ0E7QUFBQSxFQUNGO0FBRUEsTUFBSSxPQUFPLE1BQU07QUFHZixTQUFLLFFBQVEsTUFBTSxFQUFFLEtBQUssTUFBTSxRQUFRLE1BQU0sQ0FBQztBQUMvQyxXQUFPLE1BQU07QUFDWCxjQUFRLEtBQUs7QUFBQSxJQUNmO0FBQUEsRUFDRixHQUFHLDZCQUFtQjtBQUV0QixNQUFJLE9BQU8sTUFBTTtBQUVmLFNBQUssTUFBTTtBQUNYLFdBQU8sTUFBTTtBQUNYLFdBQUssS0FBSyxLQUFLO0FBQUEsSUFDakI7QUFBQSxFQUNGLEdBQUcsdUNBQW1CO0FBQ3hCOyIsCiAgIm5hbWVzIjogWyJqb2luIiwgIm5hbWUiLCAiam9pbiIsICJzcGF3biIsICJybVN5bmMiLCAiZXhpc3RzU3luYyIsICJyZWFkRmlsZVN5bmMiLCAiam9pbiIsICJyZWFkRmlsZVN5bmMiLCAiam9pbiIsICJleGlzdHNTeW5jIiwgImhvc3RPZiIsICJleGlzdHNTeW5jIiwgInVubGlua1N5bmMiLCAiam9pbiIsICJqb2luIiwgImV4aXN0c1N5bmMiLCAidW5saW5rU3luYyIsICJzcGF3biIsICJybVN5bmMiLCAibmFtZSIsICJleGlzdHNTeW5jIiwgImpvaW4iLCAiam9pbiIsICJleGlzdHNTeW5jIiwgImFwcGVuZEZpbGVTeW5jIiwgIm1rZGlyU3luYyIsICJyZWFkRmlsZVN5bmMiLCAiam9pbiIsICJqb2luIiwgIm1rZGlyU3luYyIsICJhcHBlbmRGaWxlU3luYyIsICJyZWFkRmlsZVN5bmMiLCAic2xlZXAiLCAiZXhpc3RzU3luYyIsICJqb2luIiwgIm51bWJlck9yTnVsbCIsICJqb2luIiwgImV4aXN0c1N5bmMiLCAibWtkaXJTeW5jIiwgInJlYWRGaWxlU3luYyIsICJyZWFkZGlyU3luYyIsICJyZW5hbWVTeW5jIiwgInN0YXRTeW5jIiwgInVubGlua1N5bmMiLCAid3JpdGVGaWxlU3luYyIsICJqb2luIiwgIm5hbWUiXQp9Cg==
