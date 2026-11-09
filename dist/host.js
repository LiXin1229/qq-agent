// 生成文件，不要手改。源码在 src/host.ts，改完运行 npm run build:host。
// src/core/logger.ts
import { appendFileSync, readdirSync, statSync, unlinkSync } from "node:fs";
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
    }
  };
}

// src/host/control.ts
import { spawn as spawn2 } from "node:child_process";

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
  const hostOf = (server) => {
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
    httpUrl: httpPort ? `http://${hostOf(httpServer)}:${httpPort}${pathOf(httpServer)}` : "",
    wsUrl: wsPort ? `ws://${hostOf(wsServer)}:${wsPort}${pathOf(wsServer)}` : "",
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
  return { proc: null, reason: `\u6CA1\u6709\u6253\u5F00 ${bot} \u7684 QQ \u5BA2\u6237\u7AEF` };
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
     * @returns 无。
     */
    start() {
      void (async () => {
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
    }
  };
}

// src/host/routes.ts
function registerRoutes(options) {
  const { webServer, effect, prefix, control } = options;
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
  route("/status", () => control.status());
  route("/config", async (req) => {
    if (req.method !== "POST") return control.config();
    return control.save(await readBody(req));
  });
  route("/logs", (req) => control.logs(logLimit(req)));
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
  route("/snowluma/start", () => control.snowlumaStart());
  route("/snowluma/attach", async (req) => control.snowlumaAttach(pidOf(await readBody(req))));
  route("/snowluma/unload", async (req) => control.snowlumaUnload(pidOf(await readBody(req))));
  route("/snowluma/processes", () => control.snowlumaProcesses());
  route("/snowluma/test-send", () => control.snowlumaTestSend());
  route("/snowluma/reset-password", () => control.snowlumaResetPassword());
  route("/snowluma/password", () => control.snowlumaPassword());
}

// src/host.ts
var name = "luma";
var inject = ["webServer"];
var PREFIX = "/luma/api";
function apply(ctx) {
  const logger = createLogger({ dsh: ctx });
  const log = logger.child("core");
  const control = createControl(logger);
  const webServer = ctx.webServer;
  if (!webServer) {
    log.warn("\u5BBF\u4E3B\u6CA1\u6709 webServer \u670D\u52A1\uFF0C\u9762\u677F\u63A5\u53E3\u4E0D\u6CE8\u518C\uFF08\u540E\u53F0\u7684 SnowLuma \u7BA1\u7406\u7167\u5E38\uFF09");
  } else {
    registerRoutes({
      webServer,
      effect: (install, label) => ctx.effect(install, label),
      prefix: PREFIX,
      control
    });
  }
  ctx.effect(() => {
    control.start();
    return () => {
      control.stop();
    };
  }, "luma: SnowLuma \u7BA1\u7406");
}
export {
  apply,
  inject,
  name
};
//# sourceMappingURL=data:application/json;base64,ewogICJ2ZXJzaW9uIjogMywKICAic291cmNlcyI6IFsic3JjL2NvcmUvbG9nZ2VyLnRzIiwgInNyYy9jb3JlL3N0b3JlLnRzIiwgInNyYy9jb3JlL3JlZGFjdC50cyIsICJzcmMvaG9zdC9jb250cm9sLnRzIiwgInNyYy9jb3JlL2NvbmZpZy50cyIsICJzcmMvb25lYm90L2FjdGlvbi50cyIsICJzcmMvb25lYm90L3Nub3dsdW1hL2RldGVjdC50cyIsICJzcmMvb25lYm90L3Nub3dsdW1hL21hbmFnZXIudHMiLCAic3JjL29uZWJvdC9zbm93bHVtYS93ZWJ1aS50cyIsICJzcmMvaG9zdC9yb3V0ZXMudHMiLCAic3JjL2hvc3QudHMiXSwKICAic291cmNlc0NvbnRlbnQiOiBbIi8vIEx1bWEgXHUwMEI3IFx1NjVFNVx1NUZEN1x1RkYxQVx1NjMwOVx1NTkyOVx1NTE5OVx1NjU4N1x1NEVGNiArIFx1NTE4NVx1NUI1OFx1NzNBRlx1NUY2Mlx1N0YxM1x1NTFCMlx1N0VEOVx1OTc2Mlx1Njc3Rlx1NzcwQlx1MzAwMlx1NjI0MFx1NjcwOVx1NjU4N1x1NjcyQ1x1NTE0OFx1ODEzMVx1NjU0Rlx1MzAwMlxyXG4vL1xyXG4vLyBcdTRFM0FcdTRFQzBcdTRFNDhcdTRFMERcdTc2RjRcdTYzQTUgY29uc29sZS5sb2dcdUZGMUFcdTVCQkZcdTRFM0JcdThERDFcdTU3MjggRFNIIFx1NzY4NCBOb2RlIFx1OEZEQlx1N0EwQlx1OTFDQ1x1RkYwQ1x1OTc2Mlx1Njc3Rlx1ODk4MVx1ODBGRFx1NzcwQlx1NTIzMFx1MzAwQ1x1NTIxQVx1NjI0RFx1NTNEMVx1NzUxRlx1NEU4Nlx1NEVDMFx1NEU0OFx1MzAwRFx1RkYwQ1xyXG4vLyBcdTYyNDBcdTRFRTVcdTVGQzVcdTk4N0JcdTc1NTlcdTRFMDBcdTRFRkRcdTU3MjhcdTUxODVcdTVCNThcdTkxQ0NcdUZGMENcdTc1MzEgL2x1bWEvYXBpL2xvZ3MgXHU4QkZCXHU1MUZBXHU2NzY1XHUzMDAyXHJcblxyXG5pbXBvcnQgeyBhcHBlbmRGaWxlU3luYywgcmVhZGRpclN5bmMsIHN0YXRTeW5jLCB1bmxpbmtTeW5jIH0gZnJvbSAnbm9kZTpmcydcclxuaW1wb3J0IHsgam9pbiB9IGZyb20gJ25vZGU6cGF0aCdcclxuXHJcbmltcG9ydCB7IGRhdGFEaXIsIGVuc3VyZURpciB9IGZyb20gJy4vc3RvcmUuanMnXHJcbmltcG9ydCB7IHJlZGFjdCB9IGZyb20gJy4vcmVkYWN0LmpzJ1xyXG5cclxuLyoqIFx1NjVFNVx1NUZEN1x1N0VBN1x1NTIyQlx1RkYwOFx1NjU3MFx1NTAzQ1x1OEQ4QVx1NTkyN1x1OEQ4QVx1NEUyNVx1OTFDRFx1RkYwQ1x1OTc2Mlx1Njc3Rlx1NjMwOVx1N0VBN1x1NTIyQlx1OEZDN1x1NkVFNFx1NjVGNlx1NzUyOFx1RkYwOVx1MzAwMiAqL1xyXG5leHBvcnQgdHlwZSBMb2dMZXZlbCA9ICdkZWJ1ZycgfCAnaW5mbycgfCAnd2FybicgfCAnZXJyb3InXHJcblxyXG4vKiogXHU0RTAwXHU2NzYxXHU2NUU1XHU1RkQ3XHVGRjFBXHU5NzYyXHU2NzdGXHU1MzlGXHU2ODM3XHU1QzU1XHU3OTNBXHVGRjBDXHU0RTBEXHU1MThEXHU4OUUzXHU2NzkwXHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgTG9nRW50cnkge1xyXG4gIC8qKiBcdTZCRUJcdTc5RDJcdTY1RjZcdTk1RjRcdTYyMzNcdTMwMDIgKi9cclxuICB0OiBudW1iZXJcclxuICAvKiogXHU1REYyXHU2ODNDXHU1RjBGXHU1MzE2XHU3Njg0IEhIOm1tOnNzXHUzMDAyICovXHJcbiAgdGltZTogc3RyaW5nXHJcbiAgbGV2ZWw6IExvZ0xldmVsXHJcbiAgLyoqIFx1Njc2NVx1NkU5MFx1NjgwN1x1N0I3RVx1RkYxQWNvcmUgLyBvbmVib3QgLyBzbm93bHVtYVx1MzAwMiAqL1xyXG4gIGFyZWE6IHN0cmluZ1xyXG4gIC8qKiBcdTVERjJcdTgxMzFcdTY1NEZcdTc2ODRcdTZCNjNcdTY1ODdcdTMwMDIgKi9cclxuICB0ZXh0OiBzdHJpbmdcclxufVxyXG5cclxuLyoqIFx1OTc2Mlx1NTQxMVx1NjdEMFx1NEUyQVx1NTMzQVx1NTdERlx1NzY4NFx1NjVFNVx1NUZEN1x1NTFGQVx1NTNFM1x1RkYwOGxvZ2dlci5jaGlsZCguLi4pIFx1NzY4NFx1OEZENFx1NTZERVx1NTAzQ1x1RkYwOVx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIExvZ1Npbmsge1xyXG4gIGRlYnVnKC4uLmFyZ3M6IHVua25vd25bXSk6IHZvaWRcclxuICBpbmZvKC4uLmFyZ3M6IHVua25vd25bXSk6IHZvaWRcclxuICB3YXJuKC4uLmFyZ3M6IHVua25vd25bXSk6IHZvaWRcclxuICBlcnJvciguLi5hcmdzOiB1bmtub3duW10pOiB2b2lkXHJcbn1cclxuXHJcbi8qKiBcdTY1RTVcdTVGRDdcdTU2NjhcdUZGMUFcdThEMUZcdThEMjNcdTUxOTlcdTY1ODdcdTRFRjZcdTMwMDFcdTc1NTlcdTdGMTNcdTUxQjJcdTMwMDFcdThGNkNcdTUzRDFcdTdFRDkgRFNIIFx1ODFFQVx1NURGMVx1NzY4NCBsb2dnZXJcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBMb2dnZXIge1xyXG4gIC8qKiBcdTUzRDZcdTRFMDBcdTRFMkFcdTVFMjZcdTUzM0FcdTU3REZcdTY4MDdcdTdCN0VcdTc2ODRcdTY1RTVcdTVGRDdcdTUxRkFcdTUzRTNcdTMwMDIgKi9cclxuICBjaGlsZChhcmVhOiBzdHJpbmcpOiBMb2dTaW5rXHJcbiAgLyoqIFx1NTNENlx1NjcwMFx1OEZEMVx1NzY4NFx1ODJFNVx1NUU3Mlx1Njc2MVx1RkYwOFx1NjVCMFx1NzY4NFx1NTcyOFx1NTQwRVx1RkYwOVx1MzAwMiAqL1xyXG4gIHJlY2VudChsaW1pdD86IG51bWJlcik6IExvZ0VudHJ5W11cclxufVxyXG5cclxuLyoqIERTSCBcdTVCQkZcdTRFM0IgbG9nZ2VyIFx1NzY4NFx1NjcwMFx1NUMwRlx1NUY2Mlx1NjAwMVx1RkYwOFx1NkNBMVx1NjcwOVx1NEU1Rlx1NEUwRFx1NUY3MVx1NTRDRFx1NjNEMlx1NEVGNlx1NjVFNVx1NUZEN1x1RkYwOVx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIERzaExvZ2dlckhvc3Qge1xyXG4gIGxvZ2dlcj86IHtcclxuICAgIGluZm8/KG1lc3NhZ2U6IHN0cmluZyk6IHZvaWRcclxuICAgIHdhcm4/KG1lc3NhZ2U6IHN0cmluZyk6IHZvaWRcclxuICAgIGVycm9yPyhtZXNzYWdlOiBzdHJpbmcpOiB2b2lkXHJcbiAgfVxyXG59XHJcblxyXG4vKiogXHU1MTg1XHU1QjU4XHU5MUNDXHU0RkREXHU3NTU5XHU1OTFBXHU1QzExXHU2NzYxXHU3RUQ5XHU5NzYyXHU2NzdGXHUzMDAyICovXHJcbmNvbnN0IFJJTkdfU0laRSA9IDUwMFxyXG5jb25zdCBMRVZFTFM6IHJlYWRvbmx5IExvZ0xldmVsW10gPSBbJ2RlYnVnJywgJ2luZm8nLCAnd2FybicsICdlcnJvciddXHJcblxyXG4vKipcclxuICogXHU2MjhBXHU0RUZCXHU2MTBGXHU1M0MyXHU2NTcwXHU2MkZDXHU2MjEwXHU0RTAwXHU4ODRDXHU2NTg3XHU2NzJDXHVGRjFBRXJyb3IgXHU1M0Q2IG1lc3NhZ2VcdUZGMENcdTVCRjlcdThDNjFcdThENzAgSlNPTlx1MzAwMlxyXG4gKiBAcGFyYW0gdmFsdWUgXHU1MzU1XHU0RTJBXHU1M0MyXHU2NTcwXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NTNFRlx1NzZGNFx1NjNBNVx1NTE5OVx1OEZEQlx1NjVFNVx1NUZEN1x1NzY4NFx1NUI1N1x1N0IyNlx1NEUzMlx1MzAwMlxyXG4gKi9cclxuZnVuY3Rpb24gZm9ybWF0KHZhbHVlOiB1bmtub3duKTogc3RyaW5nIHtcclxuICBpZiAodmFsdWUgaW5zdGFuY2VvZiBFcnJvcikgcmV0dXJuIHZhbHVlLm1lc3NhZ2VcclxuICBpZiAodHlwZW9mIHZhbHVlID09PSAnc3RyaW5nJykgcmV0dXJuIHZhbHVlXHJcbiAgdHJ5IHtcclxuICAgIHJldHVybiBKU09OLnN0cmluZ2lmeSh2YWx1ZSlcclxuICB9IGNhdGNoIHtcclxuICAgIHJldHVybiBTdHJpbmcodmFsdWUpXHJcbiAgfVxyXG59XHJcblxyXG4vKipcclxuICogXHU1MjFCXHU1RUZBXHU2NUU1XHU1RkQ3XHU1NjY4XHUzMDAyXHJcbiAqIEBwYXJhbSBvcHRpb25zLmRzaCBEU0ggXHU1QkJGXHU0RTNCXHU0RTBBXHU0RTBCXHU2NTg3XHVGRjA4XHU2NzA5IGxvZ2dlciBcdTVDMzFcdTU0MENcdTZCNjVcdThGNkNcdTRFMDBcdTRFRkRcdThGQzdcdTUzQkJcdUZGMENcdTY1QjlcdTRGQkZcdTU3MjggRFNIIFx1N0VDOFx1N0FFRlx1OTFDQ1x1NzcwQlx1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gb3B0aW9ucy5yZXRhaW5EYXlzIFx1NjVFNVx1NUZEN1x1NjU4N1x1NEVGNlx1NEZERFx1NzU1OVx1NTkyOVx1NjU3MFx1RkYwQ1x1OEQ4NVx1NjcxRlx1NTcyOFx1NEUwQlx1NkIyMVx1NTE5OVx1NjVFNVx1NUZEN1x1NjVGNlx1NkUwNVx1NzQwNlx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTY1RTVcdTVGRDdcdTU2NjhcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBjcmVhdGVMb2dnZXIob3B0aW9uczogeyBkc2g/OiBEc2hMb2dnZXJIb3N0OyByZXRhaW5EYXlzPzogbnVtYmVyIH0gPSB7fSk6IExvZ2dlciB7XHJcbiAgY29uc3QgcmV0YWluRGF5cyA9IG9wdGlvbnMucmV0YWluRGF5cyA/PyAxNFxyXG4gIGNvbnN0IHJpbmc6IExvZ0VudHJ5W10gPSBbXVxyXG4gIGxldCBsYXN0Q2xlYW51cCA9IDBcclxuXHJcbiAgLyoqXHJcbiAgICogXHU1MjIwXHU2Mzg5XHU4RDg1XHU4RkM3XHU0RkREXHU3NTU5XHU1OTI5XHU2NTcwXHU3Njg0XHU2NUU1XHU1RkQ3XHU2NTg3XHU0RUY2XHVGRjA4XHU2NzAwXHU1OTFBIDYgXHU1QzBGXHU2NUY2XHU1MDVBXHU0RTAwXHU2QjIxXHVGRjA5XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gY2xlYW51cCgpOiB2b2lkIHtcclxuICAgIGNvbnN0IG5vdyA9IERhdGUubm93KClcclxuICAgIGlmIChub3cgLSBsYXN0Q2xlYW51cCA8IDYgKiAzNjAwXzAwMCkgcmV0dXJuXHJcbiAgICBsYXN0Q2xlYW51cCA9IG5vd1xyXG4gICAgY29uc3QgZGlyID0gZW5zdXJlRGlyKGRhdGFEaXIoJ2xvZ3MnKSlcclxuICAgIHRyeSB7XHJcbiAgICAgIGZvciAoY29uc3QgbmFtZSBvZiByZWFkZGlyU3luYyhkaXIpKSB7XHJcbiAgICAgICAgY29uc3QgcGF0aCA9IGpvaW4oZGlyLCBuYW1lKVxyXG4gICAgICAgIGlmIChub3cgLSBzdGF0U3luYyhwYXRoKS5tdGltZU1zID4gcmV0YWluRGF5cyAqIDg2NDAwXzAwMCkgdW5saW5rU3luYyhwYXRoKVxyXG4gICAgICB9XHJcbiAgICB9IGNhdGNoIHtcclxuICAgICAgLy8gXHU2RTA1XHU3NDA2XHU1OTMxXHU4RDI1XHU0RTBEXHU1RjcxXHU1NENEXHU1MTk5XHU2NUU1XHU1RkQ3XHJcbiAgICB9XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTUxOTlcdTRFMDBcdTY3NjFcdTY1RTVcdTVGRDdcdUZGMUFcdTgxMzFcdTY1NEYgXHUyMTkyIFx1OEZEQlx1NzNBRlx1NUY2Mlx1N0YxM1x1NTFCMiBcdTIxOTIgXHU4RkZEXHU1MkEwXHU2NTg3XHU0RUY2IFx1MjE5MiBcdThGNkNcdTdFRDkgRFNIXHUzMDAyXHJcbiAgICogQHBhcmFtIGxldmVsIFx1N0VBN1x1NTIyQlx1MzAwMlxyXG4gICAqIEBwYXJhbSBhcmVhIFx1NTMzQVx1NTdERlx1NjgwN1x1N0I3RVx1MzAwMlxyXG4gICAqIEBwYXJhbSBtZXNzYWdlIFx1NjcyQVx1ODEzMVx1NjU0Rlx1NzY4NFx1NkI2M1x1NjU4N1x1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NTE5OVx1NTE2NVx1NzY4NFx1OTBBM1x1Njc2MVx1OEJCMFx1NUY1NVx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIHdyaXRlKGxldmVsOiBMb2dMZXZlbCwgYXJlYTogc3RyaW5nLCBtZXNzYWdlOiBzdHJpbmcpOiBMb2dFbnRyeSB7XHJcbiAgICBjb25zdCB0ZXh0ID0gcmVkYWN0KG1lc3NhZ2UpXHJcbiAgICBjb25zdCBub3cgPSBuZXcgRGF0ZSgpXHJcbiAgICBjb25zdCBwYWQgPSAobjogbnVtYmVyKTogc3RyaW5nID0+IFN0cmluZyhuKS5wYWRTdGFydCgyLCAnMCcpXHJcbiAgICBjb25zdCBkYXkgPSBgJHtub3cuZ2V0RnVsbFllYXIoKX0tJHtwYWQobm93LmdldE1vbnRoKCkgKyAxKX0tJHtwYWQobm93LmdldERhdGUoKSl9YFxyXG4gICAgY29uc3QgdGltZSA9IGAke3BhZChub3cuZ2V0SG91cnMoKSl9OiR7cGFkKG5vdy5nZXRNaW51dGVzKCkpfToke3BhZChub3cuZ2V0U2Vjb25kcygpKX1gXHJcbiAgICBjb25zdCBlbnRyeTogTG9nRW50cnkgPSB7IHQ6IG5vdy5nZXRUaW1lKCksIHRpbWUsIGxldmVsLCBhcmVhLCB0ZXh0IH1cclxuICAgIHJpbmcucHVzaChlbnRyeSlcclxuICAgIGlmIChyaW5nLmxlbmd0aCA+IFJJTkdfU0laRSkgcmluZy5zaGlmdCgpXHJcbiAgICB0cnkge1xyXG4gICAgICBhcHBlbmRGaWxlU3luYyhqb2luKGVuc3VyZURpcihkYXRhRGlyKCdsb2dzJykpLCBgbHVtYS0ke2RheX0ubG9nYCksIGAke2RheX0gJHt0aW1lfSBbJHtsZXZlbH1dIFske2FyZWF9XSAke3RleHR9XFxuYCwgJ3V0ZjgnKVxyXG4gICAgfSBjYXRjaCB7XHJcbiAgICAgIC8vIFx1NzhDMVx1NzZEOFx1NkVFMSAvIFx1Njc0M1x1OTY1MFx1NEUwRFx1OERCM1x1NjVGNlx1NTNFQVx1NzU1OVx1NTE4NVx1NUI1OFx1OTFDQ1x1NzY4NFxyXG4gICAgfVxyXG4gICAgdHJ5IHtcclxuICAgICAgY29uc3QgaG9zdCA9IG9wdGlvbnMuZHNoPy5sb2dnZXJcclxuICAgICAgY29uc3QgbGluZSA9IGBsdW1hWyR7YXJlYX1dOiAke3RleHR9YFxyXG4gICAgICBpZiAobGV2ZWwgPT09ICdlcnJvcicpIGhvc3Q/LmVycm9yPy4obGluZSlcclxuICAgICAgZWxzZSBpZiAobGV2ZWwgPT09ICd3YXJuJykgaG9zdD8ud2Fybj8uKGxpbmUpXHJcbiAgICAgIGVsc2UgaWYgKGxldmVsID09PSAnaW5mbycpIGhvc3Q/LmluZm8/LihsaW5lKVxyXG4gICAgfSBjYXRjaCB7XHJcbiAgICAgIC8vIERTSCBsb2dnZXIgXHU1RjYyXHU3MkI2XHU1M0Q4XHU0RTg2XHU0RTVGXHU0RTBEXHU1RjcxXHU1NENEXHU2NzJDXHU2M0QyXHU0RUY2XHU2NUU1XHU1RkQ3XHJcbiAgICB9XHJcbiAgICBjbGVhbnVwKClcclxuICAgIHJldHVybiBlbnRyeVxyXG4gIH1cclxuXHJcbiAgcmV0dXJuIHtcclxuICAgIGNoaWxkKGFyZWE6IHN0cmluZyk6IExvZ1Npbmsge1xyXG4gICAgICBjb25zdCBzaW5rID0ge30gYXMgTG9nU2lua1xyXG4gICAgICBmb3IgKGNvbnN0IGxldmVsIG9mIExFVkVMUykge1xyXG4gICAgICAgIHNpbmtbbGV2ZWxdID0gKC4uLmFyZ3M6IHVua25vd25bXSk6IHZvaWQgPT4ge1xyXG4gICAgICAgICAgd3JpdGUobGV2ZWwsIGFyZWEsIGFyZ3MubWFwKGZvcm1hdCkuam9pbignICcpKVxyXG4gICAgICAgIH1cclxuICAgICAgfVxyXG4gICAgICByZXR1cm4gc2lua1xyXG4gICAgfSxcclxuICAgIHJlY2VudChsaW1pdCA9IDIwMCk6IExvZ0VudHJ5W10ge1xyXG4gICAgICByZXR1cm4gcmluZy5zbGljZSgtbGltaXQpXHJcbiAgICB9LFxyXG4gIH1cclxufVxyXG4iLCAiLy8gTHVtYSBcdTAwQjcgXHU2NTcwXHU2MzZFXHU3NkVFXHU1RjU1XHU0RTBFIEpTT04gXHU4QkZCXHU1MTk5XHVGRjA4XHU2NzJDXHU1QzQyXHU0RTBEXHU0RjlEXHU4RDU2XHU0RUZCXHU0RjU1IERTSCAvIE9uZUJvdCBcdTRFRTNcdTc4MDFcdUZGMDlcclxuLy9cclxuLy8gXHU2MjQwXHU2NzA5XHU4NDNEXHU3NkQ4XHU3Njg0XHU0RTFDXHU4OTdGXHU5MEZEXHU2NTNFICVVU0VSUFJPRklMRSVcXC5kc2hcXHBsdWdpbnMtZGF0YVxcbHVtYVxcIFx1NEUwQlx1RkYwQ1x1OTFDRFx1ODhDNVx1NTM0N1x1N0VBN1x1NEUwRFx1NEUyMlx1MzAwMlxyXG4vLyBcdTUxOTlcdTY1ODdcdTRFRjZcdTRFMDBcdTVGOEJcdTMwMENcdTUxNDhcdTUxOTlcdTRFMzRcdTY1RjZcdTY1ODdcdTRFRjZcdTUxOERcdTY1MzlcdTU0MERcdTMwMERcdUZGMENcdTkwN0ZcdTUxNERcdThGREJcdTdBMEJcdTg4QUJcdTVGM0FcdTY3NDBcdTY1RjZcdTc1NTlcdTRFMEJcdTUzNEFcdTYyMkEgSlNPTlx1MzAwMlxyXG5cclxuaW1wb3J0IHsgZXhpc3RzU3luYywgbWtkaXJTeW5jLCByZWFkRmlsZVN5bmMsIHJlbmFtZVN5bmMsIHdyaXRlRmlsZVN5bmMgfSBmcm9tICdub2RlOmZzJ1xyXG5pbXBvcnQgeyBob21lZGlyIH0gZnJvbSAnbm9kZTpvcydcclxuaW1wb3J0IHsgZGlybmFtZSwgam9pbiB9IGZyb20gJ25vZGU6cGF0aCdcclxuXHJcbmV4cG9ydCB7IGV4aXN0c1N5bmMgfVxyXG5cclxuLyoqXHJcbiAqIERTSCBcdTRFM0JcdTc2RUVcdTVGNTVcdUZGMUFcdTRGMThcdTUxNDhcdThCRkJcdTczQUZcdTU4ODNcdTUzRDhcdTkxQ0YgRFNIX0hPTUVcdUZGMENcdTU0MjZcdTUyMTlcdTc1Mjggfi8uZHNoXHUzMDAyXHJcbiAqIEByZXR1cm5zIERTSCBcdTY1NzBcdTYzNkVcdTY4MzlcdTc2RUVcdTVGNTVcdTc2ODRcdTdFRERcdTVCRjlcdThERUZcdTVGODRcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBkc2hIb21lKCk6IHN0cmluZyB7XHJcbiAgcmV0dXJuIHByb2Nlc3MuZW52LkRTSF9IT01FIHx8IGpvaW4oaG9tZWRpcigpLCAnLmRzaCcpXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTYzRDJcdTRFRjZcdTY1NzBcdTYzNkVcdTc2RUVcdTVGNTVcdUZGMUFcdTlFRDhcdThCQTQgfi8uZHNoL3BsdWdpbnMtZGF0YS9sdW1hL1x1RkYwQ1x1NTNFRlx1NzUyOCBMVU1BX0RBVEFfRElSIFx1ODk4Nlx1NzZENlx1RkYwOFx1NkQ0Qlx1OEJENVx1NzUyOFx1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gcGFydHMgXHU0RjlEXHU2QjIxXHU2MkZDXHU1NzI4XHU2NTcwXHU2MzZFXHU3NkVFXHU1RjU1XHU1NDBFXHU5NzYyXHU3Njg0XHU1QjUwXHU4REVGXHU1Rjg0XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NjJGQ1x1NTk3RFx1NzY4NFx1N0VERFx1NUJGOVx1OERFRlx1NUY4NFx1RkYwOFx1NEUwRFx1NEZERFx1OEJDMVx1NUI1OFx1NTcyOFx1RkYwOVx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIGRhdGFEaXIoLi4ucGFydHM6IHN0cmluZ1tdKTogc3RyaW5nIHtcclxuICBjb25zdCBiYXNlID0gcHJvY2Vzcy5lbnYuTFVNQV9EQVRBX0RJUiB8fCBqb2luKGRzaEhvbWUoKSwgJ3BsdWdpbnMtZGF0YScsICdsdW1hJylcclxuICByZXR1cm4gam9pbihiYXNlLCAuLi5wYXJ0cylcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1OTE0RFx1N0Y2RVx1NjU4N1x1NEVGNlx1OERFRlx1NUY4NFx1RkYxQX4vLmRzaC9wbHVnaW5zLWRhdGEvbHVtYS9jb25maWcuanNvblx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTdFRERcdTVCRjlcdThERUZcdTVGODRcdUZGMDhcdTRFMERcdTRGRERcdThCQzFcdTVCNThcdTU3MjhcdUZGMDlcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBjb25maWdGaWxlKCk6IHN0cmluZyB7XHJcbiAgcmV0dXJuIGRhdGFEaXIoJ2NvbmZpZy5qc29uJylcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1Nzg2RVx1NEZERFx1NzZFRVx1NUY1NVx1NUI1OFx1NTcyOFx1RkYwOFx1OTAxMlx1NUY1Mlx1NTIxQlx1NUVGQVx1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gcGF0aCBcdTc2RUVcdTY4MDdcdTc2RUVcdTVGNTVcdTMwMDJcclxuICogQHJldHVybnMgXHU1NDBDXHU0RTAwXHU0RTJBXHU4REVGXHU1Rjg0XHVGRjBDXHU2NUI5XHU0RkJGXHU5NEZFXHU1RjBGXHU0RjdGXHU3NTI4XHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gZW5zdXJlRGlyKHBhdGg6IHN0cmluZyk6IHN0cmluZyB7XHJcbiAgbWtkaXJTeW5jKHBhdGgsIHsgcmVjdXJzaXZlOiB0cnVlIH0pXHJcbiAgcmV0dXJuIHBhdGhcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1OEJGQiBKU09OIFx1NjU4N1x1NEVGNlx1RkYxQlx1NjU4N1x1NEVGNlx1NEUwRFx1NUI1OFx1NTcyOFx1MzAwMVx1NTE4NVx1NUJCOVx1NTc0Rlx1NjM4OVx1MzAwMVx1NUI1N1x1NkJCNVx1N0M3Qlx1NTc4Qlx1NEUwRFx1NUJGOVx1OTBGRFx1OTAwMFx1NTZERSBmYWxsYmFja1x1RkYwQ1x1NEUwRFx1NjI5Qlx1NUYwMlx1NUUzOFx1MzAwMlxyXG4gKiBAcGFyYW0gZmlsZSBcdTY1ODdcdTRFRjZcdTdFRERcdTVCRjlcdThERUZcdTVGODRcdTMwMDJcclxuICogQHBhcmFtIGZhbGxiYWNrIFx1OUVEOFx1OEJBNFx1NTAzQ1x1RkYwOFx1NEYyMFx1NTFGRFx1NjU3MFx1NTIxOVx1NkJDRlx1NkIyMVx1NzNCMFx1N0I5N1x1RkYwOVx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTg5RTNcdTY3OTBcdTUxRkFcdTc2ODRcdTUwM0NcdTYyMTYgZmFsbGJhY2tcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiByZWFkSnNvbjxUPihmaWxlOiBzdHJpbmcsIGZhbGxiYWNrOiBUKTogVCB7XHJcbiAgdHJ5IHtcclxuICAgIGxldCB0ZXh0ID0gcmVhZEZpbGVTeW5jKGZpbGUsICd1dGY4JylcclxuICAgIGlmICh0ZXh0LmNoYXJDb2RlQXQoMCkgPT09IDB4ZmVmZikgdGV4dCA9IHRleHQuc2xpY2UoMSlcclxuICAgIHJldHVybiBKU09OLnBhcnNlKHRleHQpIGFzIFRcclxuICB9IGNhdGNoIHtcclxuICAgIHJldHVybiBmYWxsYmFja1xyXG4gIH1cclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NTE5OSBKU09OIFx1NjU4N1x1NEVGNlx1RkYwOFVURi04XHUzMDAxMiBcdTdBN0FcdTY4M0NcdTdGMjlcdThGREJcdTMwMDFcdTUxNDhcdTUxOTlcdTRFMzRcdTY1RjZcdTY1ODdcdTRFRjZcdTUxOERcdTY1MzlcdTU0MERcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIGZpbGUgXHU2NTg3XHU0RUY2XHU3RUREXHU1QkY5XHU4REVGXHU1Rjg0XHVGRjBDXHU3MjM2XHU3NkVFXHU1RjU1XHU0RjFBXHU4MUVBXHU1MkE4XHU1MjFCXHU1RUZBXHUzMDAyXHJcbiAqIEBwYXJhbSB2YWx1ZSBcdTRFRkJcdTYxMEZcdTUzRUZcdTVFOEZcdTUyMTdcdTUzMTZcdTUwM0NcdTMwMDJcclxuICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gd3JpdGVKc29uKGZpbGU6IHN0cmluZywgdmFsdWU6IHVua25vd24pOiB2b2lkIHtcclxuICBlbnN1cmVEaXIoZGlybmFtZShmaWxlKSlcclxuICBjb25zdCB0bXAgPSBgJHtmaWxlfS50bXAtJHtwcm9jZXNzLnBpZH1gXHJcbiAgd3JpdGVGaWxlU3luYyh0bXAsIEpTT04uc3RyaW5naWZ5KHZhbHVlLCBudWxsLCAyKSwgJ3V0ZjgnKVxyXG4gIHJlbmFtZVN5bmModG1wLCBmaWxlKVxyXG59XHJcbiIsICIvLyBMdW1hIFx1MDBCNyBcdTgxMzFcdTY1NEZcdUZGMUF0b2tlblx1MzAwMVx1NUJDNlx1NzgwMVx1MzAwMUNvb2tpZSBcdTRFMERcdThCQjhcdTUzOUZcdTY4MzdcdTUxRkFcdTczQjBcdTU3MjhcdTY1RTVcdTVGRDdcdTU0OENcdTk3NjJcdTY3N0ZcdTYzQTVcdTUzRTNcdTkxQ0NcdTMwMDJcclxuXHJcbi8qKiBcdTU2RkFcdTVCOUFcdTg5QzRcdTUyMTlcdUZGMUFcdTVFMzhcdTg5QzFcdTc2ODRcdTMwMENcdTc3MEJcdThENzdcdTY3NjVcdTVDMzFcdTY2MkZcdTVCQzZcdTk0QTVcdTMwMERcdTc2ODRcdTUxOTlcdTZDRDVcdUZGMENcdTRFMDBcdTVGOEJcdTYyQjlcdTYyMTAgKioqXHUzMDAyICovXHJcbmNvbnN0IFBBVFRFUk5TOiBSZWFkb25seUFycmF5PHJlYWRvbmx5IFtSZWdFeHAsIHN0cmluZ10+ID0gW1xyXG4gIC8vIEF1dGhvcml6YXRpb246IEJlYXJlciB4eHhcdUZGMDhcdTg5ODFcdTUxNDhcdTRFOEVcdTRFMEJcdTk3NjJcdTc2ODQga2V5PXZhbHVlXHVGRjBDXHU1NDI2XHU1MjE5XHU1M0VBXHU1MjY5IFwiQmVhcmVyXCIgXHU4OEFCXHU2MkI5XHU2Mzg5XHVGRjA5XHJcbiAgWy8oQXV0aG9yaXphdGlvbltcIiddP1xccypbOj1dXFxzKltcIiddPykoPzpCZWFyZXJcXHMrKT9bQS1aYS16MC05Ll9+Ky89LV17OCx9L2dpLCAnJDEqKionXSxcclxuICAvLyBrZXk9dmFsdWUgLyBrZXk6IHZhbHVlXHJcbiAgWy8oKD86YWNjZXNzW18tXT90b2tlbnx0b2tlbnxwYXNzd29yZHxwYXNzd2R8cHdkfHNlY3JldHxhcGlbXy1dP2tleXxjb29raWV8YXV0aG9yaXphdGlvbilbXCInXT9cXHMqWzo9XVxccypbXCInXT8pKFteXFxzXCInLDsmXXs0LH0pL2dpLCAnJDEqKionXSxcclxuICAvLyBCZWFyZXIgeHh4XHJcbiAgWy8oQmVhcmVyXFxzKylbQS1aYS16MC05Ll9+Ky89LV17OCx9L2csICckMSoqKiddLFxyXG4gIC8vIHNrLSBcdTVGMDBcdTU5MzRcdTc2ODRcdTVCQzZcdTk0QTVcclxuICBbL1xcYnNrLVtBLVphLXowLTlfLV17MTYsfVxcYi9nLCAnc2stKioqJ10sXHJcbiAgLy8gVVJMIFx1NjdFNVx1OEJFMlx1NTNDMlx1NjU3MFx1OTFDQ1x1NzY4NCB0b2tlblxyXG4gIFsvKFs/Jl0oPzp0b2tlbnxhY2Nlc3NfdG9rZW58a2V5KT0pW14mXFxzXSsvZ2ksICckMSoqKiddLFxyXG5dXHJcblxyXG4vKiogXHU4RkQwXHU4ODRDXHU2NUY2XHU3NjdCXHU4QkIwXHU3Njg0XHU2NTRGXHU2MTFGXHU1MDNDXHVGRjA4XHU2QkQ0XHU1OTgyXHU1RjUzXHU1MjREIE9uZUJvdCB0b2tlblx1RkYwOVx1RkYxQVx1NTFGQVx1NzNCMFx1NUMzMVx1NjU3NFx1NkJCNVx1NjZGRlx1NjM2Mlx1MzAwMiAqL1xyXG5jb25zdCBrbm93biA9IG5ldyBTZXQ8c3RyaW5nPigpXHJcblxyXG4vKipcclxuICogXHU3NjdCXHU4QkIwXHU0RTAwXHU0RTJBXHU2NTRGXHU2MTFGXHU1MDNDXHVGRjBDXHU0RTRCXHU1NDBFXHU2MjQwXHU2NzA5XHU2NUU1XHU1RkQ3IC8gXHU2M0E1XHU1M0UzXHU2NTg3XHU2NzJDXHU5MUNDXHU1MUZBXHU3M0IwXHU1QjgzXHU5MEZEXHU0RjFBXHU4OEFCXHU2MkI5XHU2Mzg5XHUzMDAyXHJcbiAqIEBwYXJhbSB2YWx1ZSBcdTY1NEZcdTYxMUZcdTUwM0NcdUZGMUJcdTc3RURcdTRFOEUgNiBcdTVCNTdcdTdCMjZcdTc2ODRcdTRFMERcdTc2N0JcdThCQjBcdUZGMDhcdTU5MkFcdTVCQjlcdTY2MTNcdThCRUZcdTRGMjRcdTZCNjNcdTVFMzhcdTY1ODdcdTY3MkNcdUZGMDlcdTMwMDJcclxuICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gcmVnaXN0ZXJTZWNyZXQodmFsdWU6IHVua25vd24pOiB2b2lkIHtcclxuICBjb25zdCB0ZXh0ID0gU3RyaW5nKHZhbHVlID8/ICcnKVxyXG4gIGlmICh0ZXh0Lmxlbmd0aCA+PSA2KSBrbm93bi5hZGQodGV4dClcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NjI4QVx1NEUwMFx1NkJCNVx1NjU4N1x1NjcyQ1x1OTFDQ1x1NURGMlx1NzdFNVx1NzY4NFx1NjU0Rlx1NjExRlx1NTAzQ1x1MzAwMVx1NUUzOFx1ODlDMVx1NUJDNlx1OTRBNVx1NTE5OVx1NkNENVx1NTE2OFx1OTBFOFx1NjZGRlx1NjM2Mlx1NjIxMCAqKipcdTMwMDJcclxuICogQHBhcmFtIHRleHQgXHU1MzlGXHU1OUNCXHU2NTg3XHU2NzJDXHVGRjA4XHU0RUZCXHU2MTBGXHU3QzdCXHU1NzhCXHVGRjBDXHU1MTg1XHU5MEU4XHU4RjZDXHU1QjU3XHU3QjI2XHU0RTMyXHVGRjA5XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1ODEzMVx1NjU0Rlx1NTQwRVx1NzY4NFx1NjU4N1x1NjcyQ1x1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIHJlZGFjdCh0ZXh0OiB1bmtub3duKTogc3RyaW5nIHtcclxuICBsZXQgb3V0ID0gU3RyaW5nKHRleHQgPz8gJycpXHJcbiAgZm9yIChjb25zdCB2YWx1ZSBvZiBrbm93bikge1xyXG4gICAgaWYgKHZhbHVlICYmIG91dC5pbmNsdWRlcyh2YWx1ZSkpIG91dCA9IG91dC5zcGxpdCh2YWx1ZSkuam9pbignKioqJylcclxuICB9XHJcbiAgZm9yIChjb25zdCBbcmUsIHJlcF0gb2YgUEFUVEVSTlMpIG91dCA9IG91dC5yZXBsYWNlKHJlLCByZXApXHJcbiAgcmV0dXJuIG91dFxyXG59XHJcbiIsICIvLyBMdW1hIFx1MDBCNyBcdTYzQTdcdTUyMzZcdTk3NjJcdUZGMUFcdTkxNERcdTdGNkVcdTMwMDFTbm93THVtYSBcdThGREJcdTdBMEJcdTRFMEVcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTYzQTVcdTUxNjVcdTMwMDFcdTk3NjJcdTY3N0ZcdTcyQjZcdTYwMDFcdTMwMDJcclxuLy9cclxuLy8gXHUyNkEwIFFRIFx1N0Y1MVx1NTE3M1x1RkYwOE9uZUJvdFx1RkYwOVx1NzY4NFx1OEZERVx1NjNBNVx1OTAzQlx1OEY5MVx1NURGMlx1NzlGQlx1OTY2NFx1RkYwQ1x1N0I0OVx1Nzc0MFx1OTFDRFx1NTE5OVx1RkYxQVx1OEZEOVx1OTFDQ1x1NEUwRFx1NjMwMVx1NjcwOVx1NEVGQlx1NEY1NVx1OEZERVx1NjNBNVx1NzJCNlx1NjAwMVx1RkYwQ1xyXG4vLyAgIFx1NTNFQVx1NEZERFx1NzU1OVx1MzAwQ1x1OEJGQiBTbm93THVtYSBcdTkxNERcdTdGNkVcdTkxQ0NcdTc2ODRcdTU3MzBcdTU3NDBcdTMwMERcdThGRDlcdTRFMDBcdTRFMkFcdTgwRkRcdTUyOUJcdUZGMDhcdTc1MjhcdTY3NjVcdTUyMjRcdTY1QURcdTVCODNcdTY3MDlcdTZDQTFcdTY3MDlcdTU3MjhcdThERDFcdTMwMDFcdTdBRUZcdTUzRTNcdTU3MjhcdTU0RUFcdUZGMDlcdTMwMDJcclxuLy8gXHU1MjA2XHU1QzQyXHVGRjFBXHU4RkQ5XHU5MUNDXHU1M0VBXHU4QkE0XHUzMDBDXHU5MTREXHU3RjZFICsgU25vd0x1bWEgXHU3QkExXHU3NDA2XHU1NjY4ICsgXHU4NDNEXHU3NkQ4XHUzMDBEXHVGRjBDXHU0RTBEXHU4QkE0IEhUVFBcdUZGMDhyZXEvcmVzIFx1NTcyOCBob3N0L3JvdXRlcy50c1x1RkYwOVx1MzAwMVxyXG4vLyBcdTRFMERcdThCQTRcdTk3NjJcdTY3N0YgVUlcdUZGMENcdTYyNDBcdTRFRTVcdTgwRkRcdTgxMzFcdTc5QkIgd2ViU2VydmVyIFx1NTM1NVx1NzJFQ1x1NkQ0Qlx1OEJENVx1MzAwMlxyXG5cclxuaW1wb3J0IHsgc3Bhd24gfSBmcm9tICdub2RlOmNoaWxkX3Byb2Nlc3MnXHJcblxyXG5pbXBvcnQgeyBsb2FkQ29uZmlnLCBtZXJnZUNvbmZpZywgc2F2ZUNvbmZpZyB9IGZyb20gJy4uL2NvcmUvY29uZmlnLmpzJ1xyXG5pbXBvcnQgdHlwZSB7IEx1bWFDb25maWcgfSBmcm9tICcuLi9jb3JlL2NvbmZpZy5qcydcclxuaW1wb3J0IHR5cGUgeyBMb2dnZXIsIExvZ0VudHJ5IH0gZnJvbSAnLi4vY29yZS9sb2dnZXIuanMnXHJcbmltcG9ydCB7IHJlZ2lzdGVyU2VjcmV0IH0gZnJvbSAnLi4vY29yZS9yZWRhY3QuanMnXHJcbmltcG9ydCB7IGNvbmZpZ0ZpbGUsIGRhdGFEaXIsIGVuc3VyZURpciB9IGZyb20gJy4uL2NvcmUvc3RvcmUuanMnXHJcbmltcG9ydCB7IHNlbmRQcml2YXRlTWVzc2FnZSB9IGZyb20gJy4uL29uZWJvdC9hY3Rpb24uanMnXHJcbmltcG9ydCB7IGRldGVjdEluc3RhbGwsIERPV05MT0FEX1BBR0UsIHJlYWRPbmVCb3RFbmRwb2ludCB9IGZyb20gJy4uL29uZWJvdC9zbm93bHVtYS9kZXRlY3QuanMnXHJcbmltcG9ydCB0eXBlIHsgRGV0ZWN0ZWRFbmRwb2ludCwgSW5zdGFsbEluZm8gfSBmcm9tICcuLi9vbmVib3Qvc25vd2x1bWEvZGV0ZWN0LmpzJ1xyXG5pbXBvcnQgeyBjcmVhdGVTbm93THVtYU1hbmFnZXIsIGRlc2NyaWJlUHJvY2Vzc0xpc3RFcnJvciB9IGZyb20gJy4uL29uZWJvdC9zbm93bHVtYS9tYW5hZ2VyLmpzJ1xyXG5pbXBvcnQgdHlwZSB7IEF0dGFjaFJlc3VsdCwgU25vd0x1bWFNYW5hZ2VyIH0gZnJvbSAnLi4vb25lYm90L3Nub3dsdW1hL21hbmFnZXIuanMnXHJcbmltcG9ydCB0eXBlIHsgU25vd0x1bWFQcm9jZXNzIH0gZnJvbSAnLi4vb25lYm90L3Nub3dsdW1hL3dlYnVpLmpzJ1xyXG5cclxuLyoqIFx1OTc2Mlx1Njc3RiAvc3RhdHVzIFx1OEZENFx1NTZERVx1NzY4NFx1NUI4Q1x1NjU3NFx1NUZFQlx1NzE2N1x1RkYwOFx1NTI0RFx1N0FFRiBzcmMvY2xpZW50L2FwaS50cyBcdTc2ODQgU3RhdHVzUGF5bG9hZCBcdTRFMEVcdTZCNjRcdTVCRjlcdTVFOTRcdUZGMDlcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBQYW5lbFN0YXR1cyB7XHJcbiAgb2s6IHRydWVcclxuICBib3RRUTogc3RyaW5nXHJcbiAgLyoqIFx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1NzY4NFx1NjYzNVx1NzlGMFx1RkYwOFx1NEVDRVx1OEZEQlx1N0EwQlx1NTIxN1x1ODg2OFx1OTFDQ1x1OEJBNFx1NTIzMFx1NzY4NFx1RkYxQlx1OEZEOFx1NkNBMVx1OEJBNFx1NTIzMFx1NUMzMVx1NjYyRlx1N0E3QVx1NEUzMlx1RkYwOVx1MzAwMiAqL1xyXG4gIGJvdE5pY2tuYW1lOiBzdHJpbmdcclxuICBzbm93bHVtYToge1xyXG4gICAgZGlyOiBzdHJpbmdcclxuICAgIGluc3RhbGxlZDogYm9vbGVhblxyXG4gICAgcmVhc29uOiBzdHJpbmdcclxuICAgIHZlcnNpb246IHN0cmluZ1xyXG4gICAgLyoqIFNub3dMdW1hIFx1OTE0RFx1N0Y2RVx1OTFDQ1x1OEJGQlx1NTIzMFx1NzY4NCBPbmVCb3QgXHU1NzMwXHU1NzQwXHVGRjA4XHU4QkNBXHU2NUFEXHU3NTI4XHVGRjFBXHU3QUVGXHU1M0UzXHU5MTREXHU1NzI4XHU1NEVBXHVGRjA5XHUzMDAyICovXHJcbiAgICBlbmRwb2ludEZvdW5kOiBib29sZWFuXHJcbiAgICBodHRwVXJsOiBzdHJpbmdcclxuICAgIHdzVXJsOiBzdHJpbmdcclxuICAgIC8qKiBcdTczQjBcdTU3MjhcdTY3MDlcdTZDQTFcdTY3MDlcdTU3MjhcdThGRDBcdTg4NENcdUZGMDhcdTYzQTdcdTUyMzZcdTUzRjBcdTgwRkRcdTU2REVcdThCRERcdUZGMENcdTYyMTZcdTdBRUZcdTUzRTNcdTU3MjhcdTc2RDFcdTU0MkNcdUZGMENcdTYyMTZcdTYzRDJcdTRFRjZcdTU0MkZcdTUyQThcdTc2ODRcdThGREJcdTdBMEJcdThGRDhcdTZEM0JcdTc3NDBcdUZGMDlcdTMwMDIgKi9cclxuICAgIHJ1bm5pbmc6IGJvb2xlYW5cclxuICAgIC8qKiBcdTk3NjJcdTY3N0ZcdTUyMUFcdTcwQjlcdTRFODZcdTMwMENcdTU0MkZcdTUyQThcdTMwMERcdUZGMENcdThGRDhcdTU3MjhcdTdCNDlcdTdFRDNcdTY3OUNcdTMwMDIgKi9cclxuICAgIHN0YXJ0aW5nOiBib29sZWFuXHJcbiAgICAvKiogXHU2QkNGXHU2QjIxXHU1NDJGXHU1MkE4IERTSCBcdTY1RjZcdTgxRUFcdTUyQThcdTU0MkZcdTUyQThcdUZGMDhcdTk3NjJcdTY3N0ZcdTVGMDBcdTUxNzNcdUZGMDlcdTMwMDIgKi9cclxuICAgIGF1dG9TdGFydDogYm9vbGVhblxyXG4gICAgLyoqIFx1NjYyRlx1NEUwRFx1NjYyRlx1NjNEMlx1NEVGNlx1ODFFQVx1NURGMVx1NTQyRlx1NTJBOFx1NzY4NFx1OEZEOVx1NEUyQVx1OEZEQlx1N0EwQlx1MzAwMiAqL1xyXG4gICAgb3duczogYm9vbGVhblxyXG4gICAgLyoqIFx1NjNBN1x1NTIzNlx1NTNGMFx1RkYwOFdlYlVJXHVGRjA5XHU4RkQ5XHU0RTAwXHU0RkE3XHVGRjFBXHU5NzYyXHU2NzdGXHU4OTgxXHU3NTI4XHU1QjgzXHU1MjI0XHU2NUFEXHUzMDBDXHU4MEZEXHU0RTBEXHU4MEZEXHU2M0E1XHU1MTY1XHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHUzMDBEXHUzMDAyICovXHJcbiAgICB3ZWJ1aToge1xyXG4gICAgICAvKiogXHU2M0E3XHU1MjM2XHU1M0YwXHU1NzMwXHU1NzQwXHUzMDAyICovXHJcbiAgICAgIHVybDogc3RyaW5nXHJcbiAgICAgIC8qKiBcdTYzRDJcdTRFRjZcdTY3MDBcdThGRDFcdTRFMDBcdTZCMjFcdTVERjJcdTc3RTVcdTc2ODRcdTc2N0JcdTVGNTVcdTdFRDNcdThCQkFcdUZGMDhcdTRFMERcdTUxOERcdTc1MjhcdThGNkVcdThCRTJcdTg5RTZcdTUzRDFcdTc2N0JcdTVGNTVcdUZGMDlcdTMwMDIgKi9cclxuICAgICAgbG9nZ2VkSW46IGJvb2xlYW5cclxuICAgICAgLyoqIFx1NzY3Qlx1NUY1NVx1NEUwRFx1NEUwQVx1NjVGNlx1NzY4NFx1NEUwMFx1NTNFNVx1NEVCQVx1OEJERFx1MzAwMiAqL1xyXG4gICAgICBtZXNzYWdlOiBzdHJpbmdcclxuICAgICAgLyoqIFx1NzY3Qlx1NUY1NVx1NzJCNlx1NjAwMVx1NTIwNlx1N0M3Qlx1RkYxQXVua25vd24gLyB1bmF1dGhvcml6ZWQgLyBtdXN0LWNoYW5nZSAvIGxvY2tlZCAvIHN0YWxlIFx1N0I0OVx1MzAwMiAqL1xyXG4gICAgICBjb2RlOiBzdHJpbmdcclxuICAgICAgLyoqIFx1NUJDNlx1NzgwMVx1NjYyRlx1NjNEMlx1NEVGNlx1ODFFQVx1NTJBOFx1NzUxRlx1NjIxMFx1NzY4NFx1RkYwOFx1OTc2Mlx1Njc3Rlx1NTNFRlx1NEVFNVx1NjYzRVx1NzkzQVx1RkYwOVx1MzAwMiAqL1xyXG4gICAgICBwYXNzd29yZEF1dG86IGJvb2xlYW5cclxuICAgIH1cclxuICAgIC8qKiBcdTY3MDBcdThGRDFcdTRFMDBcdTZCMjFcdTMwMENcdTYzQTVcdTUxNjVcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTMwMERcdTc2ODRcdTdFRDNcdThCQkFcdTMwMDIgKi9cclxuICAgIGF0dGFjaDogQXR0YWNoUmVzdWx0XHJcbiAgfVxyXG4gIGNvbmZpZ0ZpbGU6IHN0cmluZ1xyXG4gIGRvd25sb2FkUGFnZTogc3RyaW5nXHJcbiAgbG9nczogTG9nRW50cnlbXVxyXG59XHJcblxyXG4vKiogXHU2M0E3XHU1MjM2XHU5NzYyXHU1QkY5XHU1OTE2XHU2NkI0XHU5NzMyXHU3Njg0XHU1MkE4XHU0RjVDXHVGRjFBXHU4REVGXHU3NTMxXHU1QzQyXHU5MDEwXHU0RTJBXHU4RjZDXHU1M0QxXHVGRjBDXHU4MUVBXHU4RUFCXHU0RTBEXHU1MDVBXHU0RTFBXHU1MkExXHU1MjI0XHU2NUFEXHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgTHVtYUNvbnRyb2wge1xyXG4gIC8qKiBcdTYzRDJcdTRFRjZcdTg4QzVcdThGN0RcdTY1RjZcdThDMDNcdTc1MjhcdUZGMUFcdTUyRkVcdTRFODZcdTMwMENcdTgxRUFcdTUyQThcdTU0MkZcdTUyQThcdTMwMERcdTVDMzFcdTYyOEEgU25vd0x1bWEgXHU2MkM5XHU4RDc3XHU2NzY1XHUzMDAyICovXHJcbiAgc3RhcnQoKTogdm9pZFxyXG4gIC8qKiBcdTYzRDJcdTRFRjZcdTUzNzhcdThGN0RcdTY1RjZcdThDMDNcdTc1MjhcdUZGMUFcdTUwNUNcdTYzODlcdTgxRUFcdTVERjFcdTU0MkZcdTUyQThcdTc2ODQgU25vd0x1bWFcdTMwMDIgKi9cclxuICBzdG9wKCk6IHZvaWRcclxuICAvKiogXHU2MkZDXHU0RTAwXHU0RUZEXHU5NzYyXHU2NzdGXHU4OTgxXHU3Njg0XHU1QjhDXHU2NTc0XHU3MkI2XHU2MDAxXHUzMDAyICovXHJcbiAgc3RhdHVzKCk6IFBhbmVsU3RhdHVzXHJcbiAgLyoqIFx1OEJGQlx1NUY1M1x1NTI0RFx1OTE0RFx1N0Y2RVx1RkYwOFx1OTc2Mlx1Njc3RiBHRVQgL2NvbmZpZ1x1RkYwOVx1MzAwMiAqL1xyXG4gIGNvbmZpZygpOiB7IG9rOiB0cnVlOyBjb25maWc6IEx1bWFDb25maWc7IGNvbmZpZ0ZpbGU6IHN0cmluZyB9XHJcbiAgLyoqIFx1NTQwOFx1NUU3Nlx1NUU3Nlx1NEZERFx1NUI1OFx1OTc2Mlx1Njc3Rlx1NjNEMFx1NEVBNFx1NzY4NFx1OTE0RFx1N0Y2RVx1RkYwOFx1OTc2Mlx1Njc3RiBQT1NUIC9jb25maWdcdUZGMDlcdTMwMDIgKi9cclxuICBzYXZlKHBhdGNoOiB1bmtub3duKTogeyBvazogdHJ1ZTsgY29uZmlnOiBMdW1hQ29uZmlnOyBzdGF0dXM6IFBhbmVsU3RhdHVzIH1cclxuICAvKiogXHU1M0Q2XHU2NzAwXHU4RkQxXHU2NUU1XHU1RkQ3XHVGRjA4XHU5NzYyXHU2NzdGIEdFVCAvbG9nc1x1RkYwOVx1MzAwMiAqL1xyXG4gIGxvZ3MobGltaXQ/OiBudW1iZXIpOiB7IG9rOiB0cnVlOyBsb2dzOiBMb2dFbnRyeVtdIH1cclxuICAvKiogXHU1NzI4XHU3Q0ZCXHU3RURGXHU2NTg3XHU0RUY2XHU3QkExXHU3NDA2XHU1NjY4XHU5MUNDXHU2MjUzXHU1RjAwXHU2NUU1XHU1RkQ3XHU2NTg3XHU0RUY2XHU1OTM5XHVGRjA4XHU5NzYyXHU2NzdGXHUzMDBDXHU2MjUzXHU1RjAwXHU2NUU1XHU1RkQ3XHU2NTg3XHU0RUY2XHU1OTM5XHUzMDBEXHU2MzA5XHU5NEFFXHVGRjA5XHUzMDAyICovXHJcbiAgb3BlbkxvZ3NEaXIoKTogUHJvbWlzZTx7IG9rOiBib29sZWFuOyBtZXNzYWdlOiBzdHJpbmcgfT5cclxuICAvKiogXHU2ODIxXHU5QThDXHU2N0QwXHU0RTJBXHU3NkVFXHU1RjU1XHU2NjJGXHU0RTBEXHU2NjJGXHU4MEZEXHU3NTI4XHU3Njg0IFNub3dMdW1hXHVGRjA4XHU5NzYyXHU2NzdGXHU4RjkzXHU1MTY1XHU2ODQ2XHU4RkI5XHU0RTBBXHU3Njg0XHU1MzczXHU2NUY2XHU2OEMwXHU2N0U1XHVGRjBDXHU0RTBEXHU1MkE4XHU1REYyXHU0RkREXHU1QjU4XHU3Njg0XHU5MTREXHU3RjZFXHVGRjA5XHUzMDAyICovXHJcbiAgY2hlY2tEaXIoZGlyOiBzdHJpbmcpOiB7IG9rOiB0cnVlOyBpbnN0YWxsZWQ6IGJvb2xlYW47IHJlYXNvbjogc3RyaW5nOyB2ZXJzaW9uOiBzdHJpbmcgfVxyXG4gIC8qKiBcdTU0MkZcdTUyQTggU25vd0x1bWFcdUZGMDhcdTk3NjJcdTY3N0ZcdTMwMENcdTU0MkZcdTUyQTggU25vd0x1bWFcdTMwMERcdTYzMDlcdTk0QUVcdUZGMDlcdTMwMDIgKi9cclxuICBzbm93bHVtYVN0YXJ0KCk6IFByb21pc2U8eyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nIH0+XHJcbiAgLyoqIFx1NTNFQVx1N0VEOVx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1NkNFOFx1NTE2NSBob29rXHVGRjA4XHU5NzYyXHU2NzdGXHUzMDBDXHU2M0E1XHU1MTY1XHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHUzMDBEXHU2MzA5XHU5NEFFXHVGRjA5XHUzMDAyXHU0RjIwIHBpZCBcdTY1RjZcdTUzRUFcdTZDRThcdTUxNjVcdThGRDlcdTRFMDBcdTRFMkFcdThGREJcdTdBMEJcdTMwMDIgKi9cclxuICBzbm93bHVtYUF0dGFjaChwaWQ/OiBudW1iZXIpOiBQcm9taXNlPHsgb2s6IGJvb2xlYW47IG1lc3NhZ2U6IHN0cmluZyB9PlxyXG4gIC8qKiBcdTY0QTRcdTk1MDBcdTZDRThcdTUxNjVcdTMwMDIgKi9cclxuICBzbm93bHVtYVVubG9hZChwaWQ/OiBudW1iZXIpOiBQcm9taXNlPHsgb2s6IGJvb2xlYW47IG1lc3NhZ2U6IHN0cmluZyB9PlxyXG4gIC8qKiBcdThCRkIgUVEgXHU4RkRCXHU3QTBCXHU1MjE3XHU4ODY4XHVGRjA4XHU5NzYyXHU2NzdGXHUzMDBDXHU3NzBCXHU3NzBCXHU2NzA5XHU1NEVBXHU0RTlCIFFRIFx1OEZEQlx1N0EwQlx1MzAwRFx1RkYwOVx1MzAwMiAqL1xyXG4gIHNub3dsdW1hUHJvY2Vzc2VzKCk6IFByb21pc2U8eyBvazogYm9vbGVhbjsgbWVzc2FnZT86IHN0cmluZzsgbGlzdDogU25vd0x1bWFQcm9jZXNzW10gfT5cclxuICAvKiogXHU4QkE5XHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU3RUQ5XHU3QkExXHU3NDA2XHU1NDU4XHU1M0QxXHU0RTAwXHU2NzYxXHU4MUVBXHU2RDRCXHU2RDg4XHU2MDZGXHVGRjA4XHU1NDExXHU1QkZDXHU3QjJDIDUgXHU2QjY1XHVGRjA5XHUzMDAyICovXHJcbiAgc25vd2x1bWFUZXN0U2VuZCgpOiBQcm9taXNlPHsgb2s6IGJvb2xlYW47IG1lc3NhZ2U6IHN0cmluZyB9PlxyXG4gIC8qKiBcdTkxQ0RcdTdGNkUgU25vd0x1bWEgXHU2M0E3XHU1MjM2XHU1M0YwXHU1QkM2XHU3ODAxXHVGRjA4XHU0RTRCXHU1MjREXHU2MjRCXHU1MkE4XHU4QkJFXHU4RkM3XHU1QkM2XHU3ODAxXHUzMDAxXHU2M0QyXHU0RUY2XHU3NjdCXHU0RTBEXHU0RTBBXHU2NUY2XHU3NTI4XHVGRjA5XHUzMDAyICovXHJcbiAgc25vd2x1bWFSZXNldFBhc3N3b3JkKCk6IFByb21pc2U8eyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nIH0+XHJcbiAgLyoqIFx1NzNCMFx1NTcyOFx1NUI1OFx1NzY4NFx1NjNBN1x1NTIzNlx1NTNGMFx1NUJDNlx1NzgwMVx1RkYwOFx1OTc2Mlx1Njc3Rlx1MzAwQ1x1NjYzRVx1NzkzQVx1NUJDNlx1NzgwMVx1MzAwRFx1RkYwQ1x1NTNFQVx1NTcyOFx1NjcyQ1x1NjczQVx1OTc2Mlx1Njc3Rlx1OTFDQ1x1NzcwQlx1RkYwOVx1MzAwMiAqL1xyXG4gIHNub3dsdW1hUGFzc3dvcmQoKTogeyBvazogdHJ1ZTsgcGFzc3dvcmQ6IHN0cmluZzsgYXV0bzogYm9vbGVhbiB9XHJcbn1cclxuXHJcbi8qKiBcdTgxRUFcdTUyQThcdTYzQTVcdTUxNjVcdTc2ODRcdTkxQ0RcdThCRDVcdTdBOTdcdTUzRTNcdTRFMEVcdTk1RjRcdTk2OTRcdUZGMDhcdTZCRUJcdTc5RDJcdUZGMDlcdUZGMUFRUSBcdTc2N0JcdTVGNTVcdTYxNjJcdTY1RjZcdTU5MUFcdTdCNDlcdTRFMDBcdTRGMUFcdTUxM0ZcdUZGMENcdThEODVcdTY1RjZcdTVDMzFcdTY1M0VcdTVGMDNcdTMwMDIgKi9cclxuY29uc3QgQVVUT19BVFRBQ0hfV0lORE9XID0gNjAwMDBcclxuY29uc3QgQVVUT19BVFRBQ0hfSU5URVJWQUwgPSAxMDAwMFxyXG5cclxuLyoqIFx1NkJDRlx1NEUyQVx1NUI1N1x1NkJCNVx1NTcyOFx1NjVFNVx1NUZEN1x1OTFDQ1x1NzY4NFx1NUM1NVx1NzkzQVx1NTQwRFx1RkYxQVx1OTUyRVx1NjYyRlx1NjJDRFx1NUU3M1x1NTQwRVx1NzY4NFx1OERFRlx1NUY4NFx1RkYwQ1x1NTAzQ1x1NjYyRlx1N0VEOVx1NEUzQlx1NEVCQVx1NzcwQlx1NzY4NFx1NTQwRFx1NUI1N1x1MzAwMiAqL1xyXG5jb25zdCBDT05GSUdfTEFCRUxTOiBSZWNvcmQ8c3RyaW5nLCBzdHJpbmc+ID0ge1xyXG4gIGJvdFFROiAnXHU1MkE5XHU2MjRCIFFRIFx1NTNGNycsXHJcbiAgdXNlclFROiAnXHU3QkExXHU3NDA2XHU1NDU4IFFRIFx1NTNGNycsXHJcbiAgYXV0b0F0dGFjaDogJ1x1ODFFQVx1NTJBOFx1NjNBNVx1NTE2NScsXHJcbiAgJ3Nub3dsdW1hLmRpcic6ICdTbm93THVtYSBcdTc2RUVcdTVGNTUnLFxyXG4gICdzbm93bHVtYS5hdXRvU3RhcnQnOiAnXHU4MUVBXHU1MkE4XHU1NDJGXHU1MkE4JyxcclxuICAnc25vd2x1bWEud2VidWlQb3J0JzogJ1x1NjNBN1x1NTIzNlx1NTNGMFx1N0FFRlx1NTNFMycsXHJcbiAgJ3Nub3dsdW1hLndlYnVpUGFzc3dvcmQnOiAnXHU2M0E3XHU1MjM2XHU1M0YwXHU1QkM2XHU3ODAxJyxcclxuICAnc25vd2x1bWEucGFzc3dvcmRBdXRvJzogJ1x1NUJDNlx1NzgwMVx1ODFFQVx1NTJBOFx1NzUxRlx1NjIxMFx1NjgwN1x1OEJCMCcsXHJcbn1cclxuXHJcbi8qKiBcdTkxNERcdTdGNkVcdTUwM0NcdTU3MjhcdTY1RTVcdTVGRDdcdTkxQ0NcdTc2ODRcdTVGNjJcdTYwMDFcdUZGMDhcdTUzOUZcdTU5Q0JcdTdDN0JcdTU3OEJcdTUzNzNcdTUzRUZcdUZGMENcdTZCRDRcdThGODNcdTc1MjhcdTRFMjVcdTY4M0NcdTc2RjhcdTdCNDlcdUZGMDlcdTMwMDIgKi9cclxudHlwZSBDb25maWdWYWx1ZSA9IHN0cmluZyB8IG51bWJlciB8IGJvb2xlYW5cclxuXHJcbi8qKlxyXG4gKiBcdTYyOEFcdTkxNERcdTdGNkVcdTYyQ0RcdTVFNzNcdTYyMTBcdTMwMENcdTVCNTdcdTZCQjVcdThERUZcdTVGODQgXHUyMTkyIFx1NTAzQ1x1MzAwRFx1RkYwQ1x1NjVCOVx1NEZCRlx1OTAxMFx1OTg3OVx1NkJENFx1OEY4M1x1MzAwMlxyXG4gKiBAcGFyYW0gY2ZnIFx1NUI4Q1x1NjU3NFx1OTE0RFx1N0Y2RVx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTVCNTdcdTZCQjVcdThERUZcdTVGODRcdTRFMEVcdTVCRjlcdTVFOTRcdTc2ODRcdTUzOUZcdTU5Q0JcdTUwM0NcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIGZsYXR0ZW5Db25maWcoY2ZnOiBMdW1hQ29uZmlnKTogQXJyYXk8W3N0cmluZywgQ29uZmlnVmFsdWVdPiB7XHJcbiAgcmV0dXJuIFtcclxuICAgIFsnYm90UVEnLCBjZmcuYm90UVFdLFxyXG4gICAgWyd1c2VyUVEnLCBjZmcudXNlclFRXSxcclxuICAgIFsnYXV0b0F0dGFjaCcsIGNmZy5hdXRvQXR0YWNoXSxcclxuICAgIFsnc25vd2x1bWEuZGlyJywgY2ZnLnNub3dsdW1hLmRpcl0sXHJcbiAgICBbJ3Nub3dsdW1hLmF1dG9TdGFydCcsIGNmZy5zbm93bHVtYS5hdXRvU3RhcnRdLFxyXG4gICAgWydzbm93bHVtYS53ZWJ1aVBvcnQnLCBjZmcuc25vd2x1bWEud2VidWlQb3J0XSxcclxuICAgIFsnc25vd2x1bWEud2VidWlQYXNzd29yZCcsIGNmZy5zbm93bHVtYS53ZWJ1aVBhc3N3b3JkXSxcclxuICAgIFsnc25vd2x1bWEucGFzc3dvcmRBdXRvJywgY2ZnLnNub3dsdW1hLnBhc3N3b3JkQXV0b10sXHJcbiAgXVxyXG59XHJcblxyXG4vKipcclxuICogXHU2MjhBXHU5MTREXHU3RjZFXHU1MDNDXHU4RjZDXHU2MjEwXHU2NUU1XHU1RkQ3XHU5MUNDXHU1OTdEXHU4QkZCXHU3Njg0XHU2NTg3XHU2NzJDXHVGRjFBXHU3QTdBXHU0RTMyXHU2NjNFXHU3OTNBIChcdTdBN0EpXHVGRjBDXHU1QjU3XHU3QjI2XHU0RTMyXHU1RTI2XHU1RjE1XHU1M0Y3XHUzMDAyXHJcbiAqIEBwYXJhbSB2YWx1ZSBcdTkxNERcdTdGNkVcdTUwM0NcdTMwMDJcclxuICogQHJldHVybnMgXHU1QzU1XHU3OTNBXHU2NTg3XHU2NzJDXHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiBmb3JtYXRDb25maWdWYWx1ZSh2YWx1ZTogQ29uZmlnVmFsdWUgfCB1bmRlZmluZWQpOiBzdHJpbmcge1xyXG4gIGlmICh2YWx1ZSA9PT0gdW5kZWZpbmVkKSByZXR1cm4gJyhcdTY1RTApJ1xyXG4gIGlmICh0eXBlb2YgdmFsdWUgPT09ICdzdHJpbmcnKSByZXR1cm4gdmFsdWUgPyBKU09OLnN0cmluZ2lmeSh2YWx1ZSkgOiAnKFx1N0E3QSknXHJcbiAgcmV0dXJuIFN0cmluZyh2YWx1ZSlcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NzUxRlx1NjIxMFx1OTE0RFx1N0Y2RVx1NTNEOFx1NjZGNFx1OEJGNFx1NjYwRVx1RkYxQVx1NTNFQVx1NTIxN1x1NTFGQVx1NTI0RFx1NTQwRVx1NEUwRFx1NTQwQ1x1NzY4NFx1NUI1N1x1NkJCNVx1RkYwQ1x1NUU3Nlx1NUUyNlx1NEUwQVx1NjVFN1x1NTAzQ1x1NTQ4Q1x1NjVCMFx1NTAzQ1x1MzAwMlxyXG4gKiBcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQzZcdTc4MDFcdTRFMERcdTYyNTNcdTUzNzBcdTY2MEVcdTY1ODdcdUZGMDhcdTY1QjBcdTY1RTdcdTUwM0NcdTkwRkRcdTRFMERcdTUxRkFcdTczQjBcdUZGMDlcdUZGMENcdTUzRUFcdThCRjRcdTVCODNcdTY3MDlcdTZDQTFcdTY3MDlcdTg4QUJcdTY1MzlcdTUyQThcdTMwMDJcclxuICogQHBhcmFtIGJlZm9yZSBcdTRGRERcdTVCNThcdTUyNERcdTc2ODRcdTkxNERcdTdGNkVcdTMwMDJcclxuICogQHBhcmFtIGFmdGVyIFx1NEZERFx1NUI1OFx1NTQwRVx1NzY4NFx1OTE0RFx1N0Y2RVx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTVGNjJcdTU5ODIgYFx1NTJBOVx1NjI0QiBRUSBcdTUzRjc6IFwiMTExXCIgXHUyMTkyIFwiMjIyXCJcdUZGMUJcdTYzQTdcdTUyMzZcdTUzRjBcdTdBRUZcdTUzRTM6IDUwOTkgXHUyMTkyIDYwMDBgXHVGRjFCXHU2NUUwXHU1M0Q4XHU1MzE2XHU2NUY2XHU4RkQ0XHU1NkRFXHU3QTdBXHU0RTMyXHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiBkZXNjcmliZUNvbmZpZ0NoYW5nZXMoYmVmb3JlOiBMdW1hQ29uZmlnLCBhZnRlcjogTHVtYUNvbmZpZyk6IHN0cmluZyB7XHJcbiAgY29uc3QgcHJldiA9IG5ldyBNYXAoZmxhdHRlbkNvbmZpZyhiZWZvcmUpKVxyXG4gIGNvbnN0IHBhcnRzOiBzdHJpbmdbXSA9IFtdXHJcbiAgZm9yIChjb25zdCBba2V5LCB2YWx1ZV0gb2YgZmxhdHRlbkNvbmZpZyhhZnRlcikpIHtcclxuICAgIGNvbnN0IG9sZFZhbHVlID0gcHJldi5nZXQoa2V5KVxyXG4gICAgaWYgKG9sZFZhbHVlID09PSB2YWx1ZSkgY29udGludWVcclxuICAgIGNvbnN0IGxhYmVsID0gQ09ORklHX0xBQkVMU1trZXldID8/IGtleVxyXG4gICAgaWYgKGtleSA9PT0gJ3Nub3dsdW1hLndlYnVpUGFzc3dvcmQnKSB7XHJcbiAgICAgIHBhcnRzLnB1c2goYCR7bGFiZWx9OiAoXHU1REYyXHU2NTM5XHU1MkE4XHVGRjBDXHU0RTBEXHU2MjUzXHU1MzcwKWApXHJcbiAgICAgIGNvbnRpbnVlXHJcbiAgICB9XHJcbiAgICBwYXJ0cy5wdXNoKGAke2xhYmVsfTogJHtmb3JtYXRDb25maWdWYWx1ZShvbGRWYWx1ZSl9IFx1MjE5MiAke2Zvcm1hdENvbmZpZ1ZhbHVlKHZhbHVlKX1gKVxyXG4gIH1cclxuICByZXR1cm4gcGFydHMuam9pbignXHVGRjFCJylcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NTIxQlx1NUVGQVx1NjNBN1x1NTIzNlx1OTc2Mlx1MzAwMlxyXG4gKiBAcGFyYW0gbG9nZ2VyIFx1NjNEMlx1NEVGNlx1NjVFNVx1NUZEN1x1NTY2OFx1RkYwOFx1NTE4NVx1OTBFOFx1NjMwOVx1NTMzQVx1NTdERlx1NTNENiBjb3JlIC8gc25vd2x1bWEgXHU0RTI0XHU0RTJBXHU1MUZBXHU1M0UzXHVGRjA5XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NjNBN1x1NTIzNlx1OTc2Mlx1NUI5RVx1NEY4Qlx1RkYwQ1x1NzJCNlx1NjAwMVx1NTE2OFx1OTBFOFx1NUMwMVx1ODhDNVx1NTcyOFx1OTVFRFx1NTMwNVx1OTFDQ1x1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIGNyZWF0ZUNvbnRyb2wobG9nZ2VyOiBMb2dnZXIpOiBMdW1hQ29udHJvbCB7XHJcbiAgY29uc3QgbG9nID0gbG9nZ2VyLmNoaWxkKCdjb3JlJylcclxuXHJcbiAgbGV0IGNmZzogTHVtYUNvbmZpZyA9IGxvYWRDb25maWcoKVxyXG4gIC8qKiBcdTdGMTNcdTVCNThcdTRFMEFcdTRFMDBcdTZCMjFcdTYzQTJcdTZENEJcdTUyMzBcdTc2ODRcdTMwMENTbm93THVtYSBcdTU3MjhcdThGRDBcdTg4NENcdTMwMERcdUZGMDhcdTk3NjJcdTY3N0ZcdTcyQjZcdTYwMDFcdTY2MkZcdTU0MENcdTZCNjVcdTYyRkNcdTc2ODRcdUZGMENcdTYzQTJcdTZENEJcdTU3MjhcdTU0MEVcdTUzRjBcdTUyMzdcdTY1QjBcdUZGMDlcdTMwMDIgKi9cclxuICBsZXQgc25vd2x1bWFSdW5uaW5nID0gZmFsc2VcclxuICAvKiogXHU2QjYzXHU1NzI4XHU2M0EyXHU2RDRCXHU0RTJEXHVGRjFBXHU1NDBDXHU2NUY2XHU2NzY1XHU1MUUwXHU0RTJBIC9zdGF0dXMgXHU1M0VBXHU2M0EyXHU0RTAwXHU2QjIxXHUzMDAyICovXHJcbiAgbGV0IHByb2JpbmdTbm93THVtYSA9IGZhbHNlXHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NzY3Qlx1OEJCMFx1NUY1M1x1NTI0RFx1OTE0RFx1N0Y2RVx1OTFDQ1x1NzY4NFx1NjI0MFx1NjcwOVx1NjU0Rlx1NjExRlx1NTAzQ1x1RkYwOFx1NjNBN1x1NTIzNlx1NTNGMFx1NUJDNlx1NzgwMVx1RkYwOVx1RkYwQ1x1NEZERFx1OEJDMVx1NjVFNVx1NUZEN1x1OTFDQ1x1NTFGQVx1NzNCMFx1NUMzMVx1ODhBQlx1NjJCOVx1NjM4OVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIHN5bmNTZWNyZXRzKCk6IHZvaWQge1xyXG4gICAgcmVnaXN0ZXJTZWNyZXQoY2ZnLnNub3dsdW1hLndlYnVpUGFzc3dvcmQpXHJcbiAgfVxyXG5cclxuICBzeW5jU2VjcmV0cygpXHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NEVDRSBTbm93THVtYSBcdTc2ODRcdTkxNERcdTdGNkVcdTkxQ0NcdThCRkIgT25lQm90IFx1NTczMFx1NTc0MFx1RkYwOFx1NTNFQVx1N0JBMVx1OEJGQlx1RkYwQ1x1NEUwRFx1OEZERVx1NjNBNVx1RkYwOVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjhDMFx1NkQ0Qlx1N0VEM1x1Njc5Q1x1RkYxQlx1NkNBMVx1NTg2Qlx1NzZFRVx1NUY1NVx1NjVGNiBmb3VuZD1mYWxzZVx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIHNub3dsdW1hRW5kcG9pbnQoKTogRGV0ZWN0ZWRFbmRwb2ludCB7XHJcbiAgICBpZiAoIWNmZy5zbm93bHVtYS5kaXIpIHJldHVybiB7IGh0dHBVcmw6ICcnLCB3c1VybDogJycsIGh0dHBUb2tlbjogJycsIHdzVG9rZW46ICcnLCBmb3VuZDogZmFsc2UgfVxyXG4gICAgcmV0dXJuIHJlYWRPbmVCb3RFbmRwb2ludChjZmcuc25vd2x1bWEuZGlyLCBjZmcuYm90UVEpXHJcbiAgfVxyXG5cclxuICBjb25zdCBzbm93bHVtYTogU25vd0x1bWFNYW5hZ2VyID0gY3JlYXRlU25vd0x1bWFNYW5hZ2VyKHtcclxuICAgIGRpcjogKCkgPT4gY2ZnLnNub3dsdW1hLmRpcixcclxuICAgIHBvcnQ6ICgpID0+IGNmZy5zbm93bHVtYS53ZWJ1aVBvcnQsXHJcbiAgICBwYXNzd29yZDogKCkgPT4gY2ZnLnNub3dsdW1hLndlYnVpUGFzc3dvcmQsXHJcbiAgICBib3RRUTogKCkgPT4gY2ZnLmJvdFFRLFxyXG4gICAgZW5kcG9pbnQ6ICgpID0+IHNub3dsdW1hRW5kcG9pbnQoKSxcclxuICAgIC8vIFx1NjNBN1x1NTIzNlx1NTNGMFx1NUJDNlx1NzgwMVx1NzUzMVx1NjNEMlx1NEVGNlx1ODFFQVx1NTJBOFx1NzUxRlx1NjIxMFx1NUU3Nlx1NEZERFx1NUI1OFx1RkYwQ1x1NEUzQlx1NEVCQVx1NEUwRFx1NzUyOFx1N0JBMVxyXG4gICAgc2F2ZVBhc3N3b3JkOiAocHc6IHN0cmluZywgYXV0bzogYm9vbGVhbik6IHZvaWQgPT4ge1xyXG4gICAgICBjZmcgPSBzYXZlQ29uZmlnKHsgLi4uY2ZnLCBzbm93bHVtYTogeyAuLi5jZmcuc25vd2x1bWEsIHdlYnVpUGFzc3dvcmQ6IHB3LCBwYXNzd29yZEF1dG86IGF1dG8gfSB9KVxyXG4gICAgICBzeW5jU2VjcmV0cygpXHJcbiAgICB9LFxyXG4gICAgbG9nOiBsb2dnZXIuY2hpbGQoJ3Nub3dsdW1hJyksXHJcbiAgfSlcclxuXHJcbiAgLyoqXHJcbiAgICogXHU1NDBFXHU1M0YwXHU1MjM3XHU2NUIwXHUzMDBDU25vd0x1bWEgXHU1NzI4XHU4RkQwXHU4ODRDXHUzMDBEXHU3Njg0XHU3RjEzXHU1QjU4XHVGRjA4L3N0YXR1cyBcdTZCQ0YgMiBcdTc5RDJcdTRGMUFcdThDMDNcdTRFMDBcdTZCMjFcdUZGMENcdThGRDlcdTkxQ0NcdTRFMERcdTk2M0JcdTU4NUVcdTVCODNcdUZGMDlcdTMwMDJcclxuICAgKiBcdTk4N0FcdTRGQkZcdThCQTlcdTMwMENRUSBcdTVERjJcdTYzQTVcdTUxNjVcdTMwMERcdThEREZcdTRFMEFcdTc3MUZcdTVCOUVcdTcyQjZcdTYwMDFcdUZGMUFTbm93THVtYSBcdTUwNUNcdTRFODZcdTMwMDFRUSBcdTUxNzNcdTRFODZcdTkwRkRcdTdCOTdcdTY3MkFcdTYzQTVcdTUxNjVcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTUyMzdcdTY1QjBcdTU0MEVcdTc2ODRcdTdFRDNcdTY3OUNcdTMwMDJcclxuICAgKi9cclxuICBhc3luYyBmdW5jdGlvbiByZWZyZXNoU25vd0x1bWFSdW5uaW5nKCk6IFByb21pc2U8Ym9vbGVhbj4ge1xyXG4gICAgaWYgKHByb2JpbmdTbm93THVtYSkgcmV0dXJuIHNub3dsdW1hUnVubmluZ1xyXG4gICAgcHJvYmluZ1Nub3dMdW1hID0gdHJ1ZVxyXG4gICAgdHJ5IHtcclxuICAgICAgc25vd2x1bWFSdW5uaW5nID0gYXdhaXQgc25vd2x1bWEucnVubmluZygpXHJcbiAgICB9IGNhdGNoIHtcclxuICAgICAgc25vd2x1bWFSdW5uaW5nID0gZmFsc2VcclxuICAgIH0gZmluYWxseSB7XHJcbiAgICAgIHByb2JpbmdTbm93THVtYSA9IGZhbHNlXHJcbiAgICB9XHJcbiAgICB0cnkge1xyXG4gICAgICBhd2FpdCBzbm93bHVtYS5yZWNvbmNpbGVBdHRhY2goc25vd2x1bWFSdW5uaW5nKVxyXG4gICAgfSBjYXRjaCB7XHJcbiAgICAgIC8vIFx1NUJGOVx1OEQyNlx1NTkzMVx1OEQyNVx1NEUwRFx1NUY3MVx1NTRDRFx1NzJCNlx1NjAwMVx1NjcyQ1x1OEVBQlx1RkYwQ1x1NEUwQlx1NEUwMFx1OEY2RVx1NTE4RFx1NUJGOVxyXG4gICAgfVxyXG4gICAgcmV0dXJuIHNub3dsdW1hUnVubmluZ1xyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU2M0QyXHU0RUY2XHU4OEM1XHU4RjdEXHU2NUY2XHU1OTgyXHU2NzlDXHU1MkZFXHU0RTg2XHUzMDBDXHU4MUVBXHU1MkE4XHU1NDJGXHU1MkE4XHUzMDBEXHVGRjFBXHU2MjhBIFNub3dMdW1hIFx1NjJDOVx1OEQ3N1x1Njc2NVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIGF1dG9TdGFydFNub3dMdW1hKCk6IFByb21pc2U8dm9pZD4ge1xyXG4gICAgY29uc3QgaW5zdCA9IGRldGVjdEluc3RhbGwoY2ZnLnNub3dsdW1hLmRpcilcclxuICAgIGlmICghaW5zdC5pbnN0YWxsZWQpIHtcclxuICAgICAgbG9nLmluZm8oYFx1NkNBMVx1ODFFQVx1NTJBOFx1NTQyRlx1NTJBOCBTbm93THVtYVx1RkYxQSR7aW5zdC5yZWFzb259YClcclxuICAgICAgcmV0dXJuXHJcbiAgICB9XHJcbiAgICBpZiAoYXdhaXQgc25vd2x1bWEucnVubmluZygpKSB7XHJcbiAgICAgIHNub3dsdW1hUnVubmluZyA9IHRydWVcclxuICAgICAgbG9nLmluZm8oJ1Nub3dMdW1hIFx1NURGMlx1N0VDRlx1NTcyOFx1OEZEMFx1ODg0QycpXHJcbiAgICAgIHJldHVyblxyXG4gICAgfVxyXG4gICAgY29uc3QgcmVzdWx0ID0gYXdhaXQgc25vd2x1bWEuc3RhcnQoKVxyXG4gICAgc25vd2x1bWFSdW5uaW5nID0gcmVzdWx0Lm9rXHJcbiAgICBsb2cuaW5mbyhgXHU4MUVBXHU1MkE4XHU1NDJGXHU1MkE4IFNub3dMdW1hXHVGRjFBJHtyZXN1bHQubWVzc2FnZX1gKVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU2M0QyXHU0RUY2XHU4OEM1XHU4RjdEXHU2NUY2XHU1OTgyXHU2NzlDXHU1MkZFXHU0RTg2XHUzMDBDXHU4MUVBXHU1MkE4XHU2M0E1XHU1MTY1XHUzMDBEXHVGRjFBXHU2MzA5XHU1REYyXHU0RkREXHU1QjU4XHU3Njg0XHU1MkE5XHU2MjRCXHU1M0Y3XHU2Q0U4XHU1MTY1XHVGRjBDXHU5NjUwXHU2NUY2XHU5MUNEXHU4QkQ1XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICovXHJcbiAgYXN5bmMgZnVuY3Rpb24gYXV0b0F0dGFjaEJvdCgpOiBQcm9taXNlPHZvaWQ+IHtcclxuICAgIGlmICghY2ZnLmJvdFFRKSB7XHJcbiAgICAgIGxvZy5pbmZvKCdcdTZDQTFcdTgxRUFcdTUyQThcdTYzQTVcdTUxNjVcdUZGMUFcdThGRDhcdTZDQTFcdTU4NkJcdTUyQTlcdTYyNEIgUVEgXHU1M0Y3JylcclxuICAgICAgcmV0dXJuXHJcbiAgICB9XHJcbiAgICBpZiAoIShhd2FpdCBzbm93bHVtYS5ydW5uaW5nKCkpKSB7XHJcbiAgICAgIGxvZy5pbmZvKCdcdTZDQTFcdTgxRUFcdTUyQThcdTYzQTVcdTUxNjVcdUZGMUFTbm93THVtYSBcdTZDQTFcdTU3MjhcdThGRDBcdTg4NEMnKVxyXG4gICAgICByZXR1cm5cclxuICAgIH1cclxuICAgIGNvbnN0IGRlYWRsaW5lID0gRGF0ZS5ub3coKSArIEFVVE9fQVRUQUNIX1dJTkRPV1xyXG4gICAgZm9yICg7Oykge1xyXG4gICAgICBjb25zdCByZXN1bHQgPSBhd2FpdCBzbm93bHVtYS5hdHRhY2hCb3QoKVxyXG4gICAgICBpZiAocmVzdWx0Lm9rKSByZXR1cm5cclxuICAgICAgaWYgKERhdGUubm93KCkgPj0gZGVhZGxpbmUpIHJldHVyblxyXG4gICAgICBhd2FpdCBuZXcgUHJvbWlzZSgocmVzb2x2ZSkgPT4gc2V0VGltZW91dChyZXNvbHZlLCBBVVRPX0FUVEFDSF9JTlRFUlZBTCkpXHJcbiAgICB9XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTYyRkNcdTRFMDBcdTRFRkRcdTk3NjJcdTY3N0ZcdTg5ODFcdTc2ODRcdTVCOENcdTY1NzRcdTcyQjZcdTYwMDFcdUZGMDhcdTk3NjJcdTY3N0ZcdTZCQ0YgMiBcdTc5RDJcdThGNkVcdThCRTJcdTRFMDBcdTZCMjFcdUZGMDlcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTcyQjZcdTYwMDFcdTVCRjlcdThDNjFcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBzdGF0dXMoKTogUGFuZWxTdGF0dXMge1xyXG4gICAgY29uc3QgaW5zdDogSW5zdGFsbEluZm8gPSBkZXRlY3RJbnN0YWxsKGNmZy5zbm93bHVtYS5kaXIpXHJcbiAgICBjb25zdCBhdXRvID0gc25vd2x1bWFFbmRwb2ludCgpXHJcbiAgICBjb25zdCB3ZWJ1aVN0YXRlID0gc25vd2x1bWEubG9naW5TdGF0ZSgpXHJcbiAgICAvLyBcdTUzRUFcdTU3MjhcdTU0MEVcdTUzRjBcdTYzQTJcdTMwMENTbm93THVtYSBcdTU3MjhcdTRFMERcdTU3MjhcdThERDFcdTMwMERcdUZGMUJcdTc2N0JcdTVGNTVcdTY2MkZcdTYwRjBcdTYwMjdcdTc2ODRcdUZGMENcdThGNkVcdThCRTJcdTdFRERcdTRFMERcdTg5RTZcdTUzRDEgL2FwaS9sb2dpblxyXG4gICAgdm9pZCByZWZyZXNoU25vd0x1bWFSdW5uaW5nKClcclxuICAgIHJldHVybiB7XHJcbiAgICAgIG9rOiB0cnVlLFxyXG4gICAgICBib3RRUTogY2ZnLmJvdFFRLFxyXG4gICAgICBib3ROaWNrbmFtZTogc25vd2x1bWEuYm90Tmlja25hbWUsXHJcbiAgICAgIHNub3dsdW1hOiB7XHJcbiAgICAgICAgZGlyOiBjZmcuc25vd2x1bWEuZGlyLFxyXG4gICAgICAgIGluc3RhbGxlZDogaW5zdC5pbnN0YWxsZWQsXHJcbiAgICAgICAgcmVhc29uOiBpbnN0LnJlYXNvbixcclxuICAgICAgICB2ZXJzaW9uOiBpbnN0LnZlcnNpb24sXHJcbiAgICAgICAgZW5kcG9pbnRGb3VuZDogYXV0by5mb3VuZCxcclxuICAgICAgICBodHRwVXJsOiBhdXRvLmh0dHBVcmwsXHJcbiAgICAgICAgd3NVcmw6IGF1dG8ud3NVcmwsXHJcbiAgICAgICAgcnVubmluZzogc25vd2x1bWFSdW5uaW5nLFxyXG4gICAgICAgIHN0YXJ0aW5nOiBzbm93bHVtYS5pc1N0YXJ0aW5nKCksXHJcbiAgICAgICAgYXV0b1N0YXJ0OiBjZmcuc25vd2x1bWEuYXV0b1N0YXJ0LFxyXG4gICAgICAgIG93bnM6IHNub3dsdW1hLm93bnNQcm9jZXNzLFxyXG4gICAgICAgIHdlYnVpOiB7XHJcbiAgICAgICAgICB1cmw6IHNub3dsdW1hLndlYnVpVXJsLFxyXG4gICAgICAgICAgbG9nZ2VkSW46IHdlYnVpU3RhdGUub2ssXHJcbiAgICAgICAgICBtZXNzYWdlOiB3ZWJ1aVN0YXRlLm1lc3NhZ2UsXHJcbiAgICAgICAgICBjb2RlOiB3ZWJ1aVN0YXRlLmNvZGUsXHJcbiAgICAgICAgICBwYXNzd29yZEF1dG86IGNmZy5zbm93bHVtYS5wYXNzd29yZEF1dG8sXHJcbiAgICAgICAgfSxcclxuICAgICAgICBhdHRhY2g6IHNub3dsdW1hLmxhc3RBdHRhY2gsXHJcbiAgICAgIH0sXHJcbiAgICAgIGNvbmZpZ0ZpbGU6IGNvbmZpZ0ZpbGUoKSxcclxuICAgICAgZG93bmxvYWRQYWdlOiBET1dOTE9BRF9QQUdFLFxyXG4gICAgICBsb2dzOiBsb2dnZXIucmVjZW50KDIwMCksXHJcbiAgICB9XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTk3NjJcdTY3N0ZcdTcwQjlcdTMwMENcdTU0MkZcdTUyQTggU25vd0x1bWFcdTMwMERcdUZGMUFcdTYyQzlcdThENzdcdThGREJcdTdBMEJcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTU0MkZcdTUyQThcdTdFRDNcdTY3OUNcdTRFMEVcdTRFMDBcdTUzRTVcdThCRERcdThCRjRcdTY2MEVcdTMwMDJcclxuICAgKi9cclxuICBhc3luYyBmdW5jdGlvbiBzbm93bHVtYVN0YXJ0KCk6IFByb21pc2U8eyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nIH0+IHtcclxuICAgIGNvbnN0IHJlc3VsdCA9IGF3YWl0IHNub3dsdW1hLnN0YXJ0KClcclxuICAgIHNub3dsdW1hUnVubmluZyA9IHJlc3VsdC5vayB8fCAoYXdhaXQgc25vd2x1bWEucnVubmluZygpKVxyXG4gICAgcmV0dXJuIHJlc3VsdFxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU5NzYyXHU2NzdGXHU3MEI5XHUzMDBDXHU2M0E1XHU1MTY1XHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHUzMDBEXHVGRjFBXHU1M0VBXHU3RUQ5XHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU2Q0U4XHU1MTY1XHUzMDAyXHJcbiAgICogQHBhcmFtIHBpZCBcdTYzMDdcdTVCOUFcdTg5ODFcdTZDRThcdTUxNjVcdTc2ODRcdThGREJcdTdBMEJcdTUzRjdcdUZGMDhcdTU0MTFcdTVCRkNcdTkwMTBcdTg4NENcdTZDRThcdTUxNjVcdTY1RjZcdTRGMjBcdUZGMDlcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTYzQTVcdTUxNjVcdTdFRDNcdTY3OUNcdTRFMEVcdTRFMDBcdTUzRTVcdThCRERcdThCRjRcdTY2MEVcdTMwMDJcclxuICAgKi9cclxuICBhc3luYyBmdW5jdGlvbiBzbm93bHVtYUF0dGFjaChwaWQ/OiBudW1iZXIpOiBQcm9taXNlPHsgb2s6IGJvb2xlYW47IG1lc3NhZ2U6IHN0cmluZyB9PiB7XHJcbiAgICBjb25zdCByZXN1bHQgPSBhd2FpdCBzbm93bHVtYS5hdHRhY2hCb3QocGlkKVxyXG4gICAgcmV0dXJuIHsgb2s6IHJlc3VsdC5vaywgbWVzc2FnZTogcmVzdWx0Lm1lc3NhZ2UgfVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU2NEE0XHU5NTAwXHU2N0QwXHU0RTJBXHU4RkRCXHU3QTBCXHU3Njg0XHU2Q0U4XHU1MTY1XHUzMDAyXHJcbiAgICogQHBhcmFtIHBpZCBcdTYzMDdcdTVCOUFcdThGREJcdTdBMEJcdTUzRjdcdUZGMUJcdTRFMERcdTRGMjBcdTY1RjZcdTY0QTRcdTk1MDBcdTY3MDBcdThGRDFcdTRFMDBcdTZCMjFcdTZDRThcdTUxNjVcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY0QTRcdTk1MDBcdTdFRDNcdTY3OUNcdTRFMEVcdTRFMDBcdTUzRTVcdThCRERcdThCRjRcdTY2MEVcdTMwMDJcclxuICAgKi9cclxuICBhc3luYyBmdW5jdGlvbiBzbm93bHVtYVVubG9hZChwaWQ/OiBudW1iZXIpOiBQcm9taXNlPHsgb2s6IGJvb2xlYW47IG1lc3NhZ2U6IHN0cmluZyB9PiB7XHJcbiAgICByZXR1cm4gc25vd2x1bWEudW5sb2FkTGFzdChwaWQpXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdThCRkIgUVEgXHU4RkRCXHU3QTBCXHU1MjE3XHU4ODY4XHVGRjA4XHU5NzYyXHU2NzdGXHUzMDBDXHU3NzBCXHU3NzBCXHU2NzA5XHU1NEVBXHU0RTlCIFFRIFx1OEZEQlx1N0EwQlx1MzAwRFx1RkYwOVx1MzAwMlxyXG4gICAqIFx1OEJBNFx1NEUwRFx1NTFGQVx1NTNGN1x1NzY4NFx1OEZEQlx1N0EwQlx1NEYxQVx1OEJBOSBTbm93THVtYSBcdTkxQ0RcdTY1QjBcdTYzQTJcdTZENEJcdTRFMDBcdTZCMjFcdThEMjZcdTUzRjdcdUZGMUFcdTVCODNcdTc2ODRcdThEMjZcdTUzRjdcdTdGMTNcdTVCNThcdTUzRUFcdTU3MjhcdTMwMENcdTgxMEZcdTMwMERcdTY1RjZcdTUyMzdcdTY1QjBcdUZGMENcclxuICAgKiBcdTkwMDBcdTUxRkFcdTUxOERcdTc2N0JcdTVGNTVcdTU0MEVcdTUzRUZcdTgwRkRcdTRFMDBcdTc2RjRcdThGRDRcdTU2REVcdTY1RTdcdTc2ODQgbnVsbFx1RkYwQ1x1NTE0OVx1OTc2MFx1OEJGQlx1NTIxN1x1ODg2OFx1N0VBMFx1NkI2M1x1NEUwRFx1OEZDN1x1Njc2NVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1OEZEQlx1N0EwQlx1NTIxN1x1ODg2OFx1RkYxQlx1NjNBN1x1NTIzNlx1NTNGMFx1NzY3Qlx1NEUwRFx1NEUwQVx1NjVGNiBvaz1mYWxzZSArIFx1NTM5Rlx1NTZFMFx1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIHNub3dsdW1hUHJvY2Vzc2VzKCk6IFByb21pc2U8eyBvazogYm9vbGVhbjsgbWVzc2FnZT86IHN0cmluZzsgbGlzdDogU25vd0x1bWFQcm9jZXNzW10gfT4ge1xyXG4gICAgdHJ5IHtcclxuICAgICAgY29uc3QgbGlzdCA9IGF3YWl0IHNub3dsdW1hLnByb2Nlc3NlcygpXHJcbiAgICAgIGNvbnN0IHJlZnJlc2hlZCA9IGF3YWl0IFByb21pc2UuYWxsKFxyXG4gICAgICAgIGxpc3QubWFwKGFzeW5jIChpdGVtKSA9PiB7XHJcbiAgICAgICAgICBsb2cuaW5mbyhgXHU4RkRCXHU3QTBCICR7aXRlbS5waWR9IFx1NzY4NFx1OEQyNlx1NTNGNyAgdWluOiAke2l0ZW0udWlufWApXHJcbiAgICAgICAgICBpZiAoaXRlbS51aW4pIHJldHVybiBpdGVtXHJcbiAgICAgICAgICB0cnkge1xyXG4gICAgICAgICAgICByZXR1cm4gKGF3YWl0IHNub3dsdW1hLnJlZnJlc2hQcm9jZXNzKGl0ZW0ucGlkKSkgPz8gaXRlbVxyXG4gICAgICAgICAgfSBjYXRjaCB7XHJcbiAgICAgICAgICAgIC8vIFx1NTM1NVx1NEUyQVx1OEZEQlx1N0EwQlx1NTIzN1x1NjVCMFx1NTkzMVx1OEQyNVx1NEUwRFx1NUY3MVx1NTRDRFx1NjU3NFx1NUYyMFx1NTIxN1x1ODg2OFx1RkYxQVx1NEZERFx1NzU1OVx1NTM5Rlx1NjgzN1x1RkYwQ1x1NEUzQlx1NEVCQVx1OEZEOFx1ODBGRFx1NzcwQlx1NTIzMFx1NTE3Nlx1NEVENlx1OEZEQlx1N0EwQlxyXG4gICAgICAgICAgICByZXR1cm4gaXRlbVxyXG4gICAgICAgICAgfVxyXG4gICAgICAgIH0pLFxyXG4gICAgICApXHJcbiAgICAgIHJldHVybiB7XHJcbiAgICAgICAgb2s6IHRydWUsXHJcbiAgICAgICAgbGlzdDogcmVmcmVzaGVkLFxyXG4gICAgICAgIG1lc3NhZ2U6IHJlZnJlc2hlZC5sZW5ndGggPyAnJyA6ICdTbm93THVtYSBcdThGRDhcdTZDQTFcdTc3MEJcdTUyMzAgUVEgXHU4RkRCXHU3QTBCXHVGRjFBXHU1MTQ4XHU2MjhBXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU5MEEzXHU0RTJBIFFRIFx1NjI1M1x1NUYwMCcsXHJcbiAgICAgIH1cclxuICAgIH0gY2F0Y2ggKGVycm9yKSB7XHJcbiAgICAgIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogZGVzY3JpYmVQcm9jZXNzTGlzdEVycm9yKGVycm9yKSwgbGlzdDogW10gfVxyXG4gICAgfVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU4QkE5XHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU3RUQ5XHU3QkExXHU3NDA2XHU1NDU4XHU1M0QxXHU0RTAwXHU2NzYxXHU4MUVBXHU2RDRCXHU2RDg4XHU2MDZGXHVGRjFBXHU1MTQ4XHU3ODZFXHU4QkE0XHU5MTREXHU3RjZFXHU1NDhDIFNub3dMdW1hIFx1OTBGRFx1NTcyOFx1NEY0RFx1RkYwQ1x1NTE4RFx1OEQ3MCBPbmVCb3QgSFRUUFx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NTNEMVx1OTAwMVx1N0VEM1x1Njc5Q1x1NEUwRVx1NEUwMFx1NTNFNVx1OEJERFx1OEJGNFx1NjYwRVx1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIHNub3dsdW1hVGVzdFNlbmQoKTogUHJvbWlzZTx7IG9rOiBib29sZWFuOyBtZXNzYWdlOiBzdHJpbmcgfT4ge1xyXG4gICAgY29uc3QgYm90ID0gY2ZnLmJvdFFRLnRyaW0oKVxyXG4gICAgY29uc3Qgb3duZXIgPSBjZmcudXNlclFRLnRyaW0oKVxyXG4gICAgaWYgKCEvXlxcZHs1LDExfSQvLnRlc3QoYm90KSkgcmV0dXJuIHsgb2s6IGZhbHNlLCBtZXNzYWdlOiAnXHU2NzNBXHU1NjY4XHU0RUJBIFFRIFx1NTNGN1x1ODk4MSA1fjExIFx1NEY0RFx1N0VBRlx1NjU3MFx1NUI1NycgfVxyXG4gICAgaWYgKCEvXlxcZHs1LDExfSQvLnRlc3Qob3duZXIpKSByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6ICdcdTdCQTFcdTc0MDZcdTU0NTggUVEgXHU1M0Y3XHU4OTgxIDV+MTEgXHU0RjREXHU3RUFGXHU2NTcwXHU1QjU3JyB9XHJcbiAgICBpZiAoYm90ID09PSBvd25lcikgcmV0dXJuIHsgb2s6IGZhbHNlLCBtZXNzYWdlOiAnXHU3QkExXHU3NDA2XHU1NDU4IFFRIFx1NTNGN1x1NTQ4Q1x1NjczQVx1NTY2OFx1NEVCQSBRUSBcdTUzRjdcdTRFMERcdTgwRkRcdTc2RjhcdTU0MEMnIH1cclxuICAgIGNvbnN0IGluc3Q6IEluc3RhbGxJbmZvID0gZGV0ZWN0SW5zdGFsbChjZmcuc25vd2x1bWEuZGlyKVxyXG4gICAgaWYgKCFpbnN0Lmluc3RhbGxlZCkgcmV0dXJuIHsgb2s6IGZhbHNlLCBtZXNzYWdlOiBpbnN0LnJlYXNvbiB9XHJcbiAgICBpZiAoIShhd2FpdCBzbm93bHVtYS5ydW5uaW5nKCkpKSByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6ICdTbm93THVtYSBcdTZDQTFcdTU3MjhcdThGRDBcdTg4NENcdUZGMUFcdTUxNDhcdTYyOEFcdTVCODNcdTU0MkZcdTUyQThcdThENzdcdTY3NjUnIH1cclxuICAgIGNvbnN0IHJlc3VsdCA9IGF3YWl0IHNlbmRQcml2YXRlTWVzc2FnZShcclxuICAgICAgc25vd2x1bWFFbmRwb2ludCgpLFxyXG4gICAgICBvd25lcixcclxuICAgICAgJ1x1MzAxMEx1bWEgXHU4MUVBXHU2RDRCXHUzMDExXHU2NTM2XHU1MjMwXHU4RkQ5XHU2NzYxXHU2RDg4XHU2MDZGXHU4QkY0XHU2NjBFXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU1REYyXHU3RUNGXHU4MEZEXHU2QjYzXHU1RTM4XHU1M0QxXHU2RDg4XHU2MDZGXHU0RTg2XHUzMDAyJyxcclxuICAgICAgeyBsb2cgfSxcclxuICAgIClcclxuICAgIGlmIChyZXN1bHQub2spIGxvZy5pbmZvKCdcdTgxRUFcdTZENEJcdTZEODhcdTYwNkZcdTVERjJcdTUzRDFcdTUyMzBcdTdCQTFcdTc0MDZcdTU0NTggUVEnKVxyXG4gICAgZWxzZSBsb2cud2FybihgXHU4MUVBXHU2RDRCXHU2RDg4XHU2MDZGXHU2Q0ExXHU1M0QxXHU1MUZBXHU1M0JCXHVGRjFBJHtyZXN1bHQubWVzc2FnZX1gKVxyXG4gICAgcmV0dXJuIHJlc3VsdFxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU5MUNEXHU3RjZFXHU2M0E3XHU1MjM2XHU1M0YwXHU1QkM2XHU3ODAxXHVGRjFBXHU1MDVDIFNub3dMdW1hIFx1MjE5MiBcdTUyMjBcdTY1RTdcdTUxRURcdTYzNkUgXHUyMTkyIFx1NzUyOFx1NjNEMlx1NEVGNlx1NzUxRlx1NjIxMFx1NzY4NFx1NjVCMFx1NUJDNlx1NzgwMVx1OTFDRFx1NTQyRlx1MzAwMlxyXG4gICAqIFx1NzUyOFx1NEU4RVx1MzAwQ1x1NEU0Qlx1NTI0RFx1NjI0Qlx1NTJBOFx1OEJCRVx1OEZDN1x1NUJDNlx1NzgwMVx1RkYwQ1x1NjNEMlx1NEVGNlx1NzY3Qlx1NEUwRFx1NEUwQVx1MzAwRFx1NzY4NFx1NjBDNVx1NTFCNVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1N0VEM1x1Njc5Q1x1NEUwRVx1NEUwMFx1NTNFNVx1OEJERFx1OEJGNFx1NjYwRVx1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIHNub3dsdW1hUmVzZXRQYXNzd29yZCgpOiBQcm9taXNlPHsgb2s6IGJvb2xlYW47IG1lc3NhZ2U6IHN0cmluZyB9PiB7XHJcbiAgICBjb25zdCByZXN1bHQgPSBhd2FpdCBzbm93bHVtYS5yZXNldFBhc3N3b3JkKClcclxuICAgIHNub3dsdW1hUnVubmluZyA9IHJlc3VsdC5vayB8fCAoYXdhaXQgc25vd2x1bWEucnVubmluZygpKVxyXG4gICAgcmV0dXJuIHJlc3VsdFxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU1NzI4XHU3Q0ZCXHU3RURGXHU2NTg3XHU0RUY2XHU3QkExXHU3NDA2XHU1NjY4XHU5MUNDXHU2MjUzXHU1RjAwXHU2NUU1XHU1RkQ3XHU2NTg3XHU0RUY2XHU1OTM5XHVGRjA4XHU0RTBEXHU1QjU4XHU1NzI4XHU1QzMxXHU1MTQ4XHU1RUZBXHU1MUZBXHU2NzY1XHVGRjA5XHUzMDAyXHJcbiAgICogXHU0RTBEXHU4MEZEXHU1RTI2IHdpbmRvd3NIaWRlXHVGRjFBTm9kZSBcdTRGMUFcdTYyOEFcdTVCODNcdTdGRkJcdThCRDFcdTYyMTAgU1RBUlRVUElORk8gXHU3Njg0IFNXX0hJREVcdUZGMENcdThENDRcdTZFOTBcdTdCQTFcdTc0MDZcdTU2NjhcdTdBOTdcdTUzRTNcdTRGMUFcdThEREZcdTc3NDBcdTg4QUJcdTk2OTBcdTg1Q0ZcdUZGMDhcdTYyNTNcdTVGMDBcdTUzNzRcdTc3MEJcdTRFMERcdTg5QzFcdUZGMDlcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTdFRDNcdTY3OUNcdTRFMEVcdTY1ODdcdTRFRjZcdTU5MzlcdThERUZcdTVGODRcdTMwMDJcclxuICAgKi9cclxuICBhc3luYyBmdW5jdGlvbiBvcGVuTG9nc0RpcigpOiBQcm9taXNlPHsgb2s6IGJvb2xlYW47IG1lc3NhZ2U6IHN0cmluZyB9PiB7XHJcbiAgICBjb25zdCBkaXIgPSBlbnN1cmVEaXIoZGF0YURpcignbG9ncycpKVxyXG4gICAgcmV0dXJuIG5ldyBQcm9taXNlKChyZXNvbHZlKSA9PiB7XHJcbiAgICAgIGNvbnN0IGNoaWxkID0gc3Bhd24oJ2V4cGxvcmVyLmV4ZScsIFtkaXJdLCB7IGRldGFjaGVkOiB0cnVlLCBzdGRpbzogJ2lnbm9yZScgfSlcclxuICAgICAgY2hpbGQub25jZSgnZXJyb3InLCAoZXJyb3I6IEVycm9yKSA9PiB7XHJcbiAgICAgICAgbG9nLndhcm4oYFx1NjI1M1x1NUYwMFx1NjVFNVx1NUZEN1x1NjU4N1x1NEVGNlx1NTkzOVx1NTkzMVx1OEQyNVx1RkYxQSR7ZXJyb3IubWVzc2FnZX1gKVxyXG4gICAgICAgIHJlc29sdmUoeyBvazogZmFsc2UsIG1lc3NhZ2U6IGBcdTYyNTNcdTRFMERcdTVGMDBcdTY1RTVcdTVGRDdcdTY1ODdcdTRFRjZcdTU5MzlcdUZGMUEke2Vycm9yLm1lc3NhZ2V9YCB9KVxyXG4gICAgICB9KVxyXG4gICAgICBjaGlsZC5vbmNlKCdzcGF3bicsICgpID0+IHtcclxuICAgICAgICBjaGlsZC51bnJlZigpXHJcbiAgICAgICAgcmVzb2x2ZSh7IG9rOiB0cnVlLCBtZXNzYWdlOiBgXHU2NUU1XHU1RkQ3XHU2NTg3XHU0RUY2XHU1OTM5XHU3NkVFXHU1RjU1XHVGRjFBJHtkaXJ9YCB9KVxyXG4gICAgICB9KVxyXG4gICAgfSlcclxuICB9XHJcblxyXG4gIHJldHVybiB7XHJcbiAgICAvKipcclxuICAgICAqIFx1NjNEMlx1NEVGNlx1ODhDNVx1OEY3RFx1NjVGNlx1OEMwM1x1NzUyOFx1RkYxQVx1NTE0OFx1NjMwOVx1OTcwMFx1NjJDOVx1OEQ3NyBTbm93THVtYVx1RkYwQ1x1NTE4RFx1NjMwOVx1OTcwMFx1ODFFQVx1NTJBOFx1NjNBNVx1NTE2NVx1NTJBOVx1NjI0Qlx1NTNGN1x1MzAwMlxyXG4gICAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICAgKi9cclxuICAgIHN0YXJ0KCk6IHZvaWQge1xyXG4gICAgICB2b2lkIChhc3luYyAoKSA9PiB7XHJcbiAgICAgICAgaWYgKGNmZy5zbm93bHVtYS5hdXRvU3RhcnQpIGF3YWl0IGF1dG9TdGFydFNub3dMdW1hKClcclxuICAgICAgICBpZiAoY2ZnLmF1dG9BdHRhY2gpIGF3YWl0IGF1dG9BdHRhY2hCb3QoKVxyXG4gICAgICB9KSgpLmNhdGNoKChlcnJvcjogdW5rbm93bikgPT4ge1xyXG4gICAgICAgIGxvZy53YXJuKCdcdTgxRUFcdTUyQThcdTU0MkZcdTUyQTggLyBcdTgxRUFcdTUyQThcdTYzQTVcdTUxNjVcdTUxRkFcdTk1MTlcdUZGMUEnLCAoZXJyb3IgYXMgRXJyb3IpLm1lc3NhZ2UpXHJcbiAgICAgIH0pXHJcbiAgICB9LFxyXG4gICAgc3RvcCgpOiB2b2lkIHtcclxuICAgICAgc25vd2x1bWEuZGlzcG9zZSgpXHJcbiAgICB9LFxyXG4gICAgc3RhdHVzLFxyXG4gICAgY29uZmlnKCk6IHsgb2s6IHRydWU7IGNvbmZpZzogTHVtYUNvbmZpZzsgY29uZmlnRmlsZTogc3RyaW5nIH0ge1xyXG4gICAgICByZXR1cm4geyBvazogdHJ1ZSwgY29uZmlnOiBjZmcsIGNvbmZpZ0ZpbGU6IGNvbmZpZ0ZpbGUoKSB9XHJcbiAgICB9LFxyXG4gICAgc2F2ZShwYXRjaDogdW5rbm93bik6IHsgb2s6IHRydWU7IGNvbmZpZzogTHVtYUNvbmZpZzsgc3RhdHVzOiBQYW5lbFN0YXR1cyB9IHtcclxuICAgICAgY29uc3QgYmVmb3JlID0gY2ZnXHJcbiAgICAgIGNmZyA9IHNhdmVDb25maWcobWVyZ2VDb25maWcoY2ZnLCBwYXRjaCkpXHJcbiAgICAgIHN5bmNTZWNyZXRzKClcclxuICAgICAgY29uc3QgY2hhbmdlcyA9IGRlc2NyaWJlQ29uZmlnQ2hhbmdlcyhiZWZvcmUsIGNmZylcclxuICAgICAgbG9nLmluZm8oY2hhbmdlcyA/IGBcdTkxNERcdTdGNkVcdTVERjJcdTRGRERcdTVCNThcdUZGMUEke2NoYW5nZXN9YCA6ICdcdTkxNERcdTdGNkVcdTVERjJcdTRGRERcdTVCNThcdUZGMUFcdTZDQTFcdTY3MDlcdTUzRDhcdTUzMTYnKVxyXG4gICAgICByZXR1cm4geyBvazogdHJ1ZSwgY29uZmlnOiBjZmcsIHN0YXR1czogc3RhdHVzKCkgfVxyXG4gICAgfSxcclxuICAgIGxvZ3MobGltaXQgPSAyMDApOiB7IG9rOiB0cnVlOyBsb2dzOiBMb2dFbnRyeVtdIH0ge1xyXG4gICAgICByZXR1cm4geyBvazogdHJ1ZSwgbG9nczogbG9nZ2VyLnJlY2VudChsaW1pdCkgfVxyXG4gICAgfSxcclxuICAgIG9wZW5Mb2dzRGlyLFxyXG4gICAgY2hlY2tEaXIoZGlyOiBzdHJpbmcpOiB7IG9rOiB0cnVlOyBpbnN0YWxsZWQ6IGJvb2xlYW47IHJlYXNvbjogc3RyaW5nOyB2ZXJzaW9uOiBzdHJpbmcgfSB7XHJcbiAgICAgIGNvbnN0IGluc3Q6IEluc3RhbGxJbmZvID0gZGV0ZWN0SW5zdGFsbCh0eXBlb2YgZGlyID09PSAnc3RyaW5nJyA/IGRpciA6ICcnKVxyXG4gICAgICByZXR1cm4geyBvazogdHJ1ZSwgaW5zdGFsbGVkOiBpbnN0Lmluc3RhbGxlZCwgcmVhc29uOiBpbnN0LnJlYXNvbiwgdmVyc2lvbjogaW5zdC52ZXJzaW9uIH1cclxuICAgIH0sXHJcbiAgICBzbm93bHVtYVN0YXJ0LFxyXG4gICAgc25vd2x1bWFBdHRhY2gsXHJcbiAgICBzbm93bHVtYVVubG9hZCxcclxuICAgIHNub3dsdW1hUHJvY2Vzc2VzLFxyXG4gICAgc25vd2x1bWFUZXN0U2VuZCxcclxuICAgIHNub3dsdW1hUmVzZXRQYXNzd29yZCxcclxuICAgIHNub3dsdW1hUGFzc3dvcmQoKTogeyBvazogdHJ1ZTsgcGFzc3dvcmQ6IHN0cmluZzsgYXV0bzogYm9vbGVhbiB9IHtcclxuICAgICAgcmV0dXJuIHsgb2s6IHRydWUsIHBhc3N3b3JkOiBzbm93bHVtYS5wYXNzd29yZCgpLCBhdXRvOiBjZmcuc25vd2x1bWEucGFzc3dvcmRBdXRvIH1cclxuICAgIH0sXHJcbiAgfVxyXG59XHJcbiIsICIvLyBMdW1hIFx1MDBCNyBcdTkxNERcdTdGNkVcdThCRkJcdTUxOTlcdUZGMUFcdTlFRDhcdThCQTRcdTUwM0NcdTMwMDFcdTdDN0JcdTU3OEJcdTY1MzZcdTdBODRcdTMwMDFcdTU0MDhcdTVFNzZcdTk3NjJcdTY3N0ZcdTYzRDBcdTRFQTRcdTc2ODRcdTg4NjVcdTRFMDFcdTMwMDJcclxuLy9cclxuLy8gXHU0RTBEXHU1MDVBIHpvZFx1RkYxQVx1NUI1N1x1NkJCNVx1NUMzMVx1OTBBM1x1NEU0OFx1NTFFMFx1NEUyQVx1RkYwQ1x1NjI0Qlx1NTE5OVx1NjUzNlx1N0E4NFx1NTFGRFx1NjU3MFx1NURGMlx1N0VDRlx1NTkxRlx1NzUyOFx1RkYwQ1x1NEU1Rlx1OTA3Rlx1NTE0RFx1NUYxNVx1NTE2NVx1OEZEMFx1ODg0Q1x1NjVGNlx1NEY5RFx1OEQ1Nlx1MzAwMlxyXG4vLyBcdTkxNERcdTdGNkVcdTg0M0RcdTU3Mjggfi8uZHNoL3BsdWdpbnMtZGF0YS9sdW1hL2NvbmZpZy5qc29uXHVGRjBDXHU5NzYyXHU2NzdGXHU1M0VGXHU0RUU1XHU5MDFBXHU4RkM3IC9sdW1hL2FwaS9jb25maWcgXHU2NTM5XHUzMDAyXHJcblxyXG5pbXBvcnQgeyBjb25maWdGaWxlLCByZWFkSnNvbiwgd3JpdGVKc29uIH0gZnJvbSAnLi9zdG9yZS5qcydcclxuXHJcbi8qKiBTbm93THVtYSBcdTc2RjhcdTUxNzNcdTc2ODRcdTkxNERcdTdGNkVcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBTbm93THVtYUNvbmZpZyB7XHJcbiAgLyoqIFx1NEUzQlx1NEVCQVx1ODFFQVx1NURGMVx1ODlFM1x1NTM4Qlx1NTFGQVx1Njc2NVx1NzY4NCBTbm93THVtYSBcdTc2RUVcdTVGNTVcdUZGMUJcdTdBN0EgPSBcdThGRDhcdTZDQTFcdTU4NkJcdTMwMDIgKi9cclxuICBkaXI6IHN0cmluZ1xyXG4gIC8qKiBcdTYzRDJcdTRFRjZcdTg4QzVcdThGN0RcdUZGMDg9IFx1NTQyRlx1NTJBOCBEU0hcdUZGMDlcdTY1RjZcdTk4N0FcdTYyNEJcdTU0MkZcdTUyQTggU25vd0x1bWFcdUZGMUJcdTk3NjJcdTY3N0ZcdTRFMEFcdTc2ODRcdTVGMDBcdTUxNzNcdUZGMENcdTlFRDhcdThCQTRcdTUxNzNcdTMwMDIgKi9cclxuICBhdXRvU3RhcnQ6IGJvb2xlYW5cclxuICAvKiogU25vd0x1bWEgXHU2M0E3XHU1MjM2XHU1M0YwXHVGRjA4V2ViVUlcdUZGMDlcdTdBRUZcdTUzRTNcdUZGMUFcdThDMDNcdTVCODNcdTc2ODRcdTdCQTFcdTc0MDZcdTYzQTVcdTUzRTNcdTg5ODFcdTc1MjhcdUZGMENcdTlFRDhcdThCQTQgNTA5OVx1MzAwMiAqL1xyXG4gIHdlYnVpUG9ydDogbnVtYmVyXHJcbiAgLyoqIFx1NjNBN1x1NTIzNlx1NTNGMFx1NUJDNlx1NzgwMVx1RkYxQVx1NjNEMlx1NEVGNlx1ODFFQVx1NTJBOFx1NzUxRlx1NjIxMFx1NUU3Nlx1NEZERFx1NUI1OFx1RkYwQ1x1NzUyOFx1Njc2NVx1NzY3Qlx1NUY1NVx1NUI4M1x1NzY4NFx1N0JBMVx1NzQwNlx1NjNBNVx1NTNFM1x1RkYwOFx1NjNBNVx1NTE2NVx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1MzAwMVx1NTQwQ1x1NjEwRlx1NTM0Rlx1OEJBRVx1RkYwOVx1MzAwMiAqL1xyXG4gIHdlYnVpUGFzc3dvcmQ6IHN0cmluZ1xyXG4gIC8qKiBcdTVCQzZcdTc4MDFcdTY2MkZcdTYzRDJcdTRFRjZcdTgxRUFcdTUyQThcdTc1MUZcdTYyMTBcdTc2ODRcdUZGMDhcdTk3NjJcdTY3N0ZcdTUzRUZcdTRFRTVcdTY2M0VcdTc5M0FcdTUxRkFcdTY3NjVcdUZGMENcdTRFM0JcdTRFQkFcdTgxRUFcdTVERjFcdThCQkVcdTc2ODRcdTUyMTlcdTY2M0VcdTc5M0FcdTRFM0FcdTdBN0FcdUZGMDlcdTMwMDIgKi9cclxuICBwYXNzd29yZEF1dG86IGJvb2xlYW5cclxufVxyXG5cclxuLyoqIFx1NjNEMlx1NEVGNlx1NTE2OFx1OTBFOFx1OTE0RFx1N0Y2RVx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIEx1bWFDb25maWcge1xyXG4gIC8qKiBcdTY3M0FcdTU2NjhcdTRFQkEgUVEgXHU1M0Y3XHVGRjFCXHU3NTI4XHU2NzY1XHU1NzI4IFNub3dMdW1hIFx1OTFDQ1x1OEJBNFx1NTFGQVx1OEJFNVx1NkNFOFx1NTE2NVx1NTRFQVx1NEUyQSBRUSBcdThGREJcdTdBMEJcdTMwMDIgKi9cclxuICBib3RRUTogc3RyaW5nXHJcbiAgLyoqIFx1NEUzQlx1NEVCQSBRUSBcdTUzRjdcdUZGMUJcdTY3NDNcdTk2NTBcdTUyMjRcdTY1QURcdTc1MjhcdUZGMENcdTYzRDJcdTRFRjZcdTUzRUFcdTY3MERcdTUyQTFcdThGRDlcdTRFMkFcdTUzRjdcdTMwMDIgKi9cclxuICB1c2VyUVE6IHN0cmluZ1xyXG4gIC8qKiBcdTYzRDJcdTRFRjZcdTg4QzVcdThGN0RcdUZGMDg9IFx1NTQyRlx1NTJBOCBEU0hcdUZGMDlcdTY1RjZcdTc1MjhcdTVERjJcdTRGRERcdTVCNThcdTc2ODRcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTgxRUFcdTUyQThcdTYzQTVcdTUxNjVcdUZGMUJcdTk3NjJcdTY3N0ZcdTVGMDBcdTUxNzNcdUZGMENcdTlFRDhcdThCQTRcdTUxNzNcdTMwMDIgKi9cclxuICBhdXRvQXR0YWNoOiBib29sZWFuXHJcbiAgc25vd2x1bWE6IFNub3dMdW1hQ29uZmlnXHJcbn1cclxuXHJcbi8qKiBcdTlFRDhcdThCQTRcdTkxNERcdTdGNkVcdUZGMUFcdTUxNjhcdTkwRThcdTRFM0FcdTdBN0FcdTMwMDJcdTdBN0FcdTc2RUVcdTVGNTUgPSBcdTZDQTFcdTg4QzUgU25vd0x1bWFcdTMwMDIgKi9cclxuZXhwb3J0IGNvbnN0IERFRkFVTFRfQ09ORklHOiBMdW1hQ29uZmlnID0ge1xyXG4gIGJvdFFROiAnJyxcclxuICB1c2VyUVE6ICcnLFxyXG4gIGF1dG9BdHRhY2g6IGZhbHNlLFxyXG4gIHNub3dsdW1hOiB7IGRpcjogJycsIGF1dG9TdGFydDogZmFsc2UsIHdlYnVpUG9ydDogNTA5OSwgd2VidWlQYXNzd29yZDogJycsIHBhc3N3b3JkQXV0bzogZmFsc2UgfSxcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NjI4QVx1NjcyQVx1NzdFNVx1NTAzQ1x1NjUzNlx1N0E4NFx1NjIxMFx1NUI1N1x1N0IyNlx1NEUzMlx1RkYwOFx1NTNCQlx1NjM4OVx1OTk5Nlx1NUMzRVx1N0E3QVx1NzY3RFx1RkYwOVx1RkYwQ1x1OTc1RVx1NUI1N1x1N0IyNlx1NEUzMlx1NEUwMFx1NUY4Qlx1NUY1M1x1N0E3QVx1MzAwMlxyXG4gKiBAcGFyYW0gdmFsdWUgXHU1OTE2XHU5MEU4XHU0RjIwXHU4RkRCXHU2NzY1XHU3Njg0XHU1MDNDXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NjUzNlx1N0E4NFx1NTQwRVx1NzY4NFx1NUI1N1x1N0IyNlx1NEUzMlx1MzAwMlxyXG4gKi9cclxuZnVuY3Rpb24gYXNTdHJpbmcodmFsdWU6IHVua25vd24pOiBzdHJpbmcge1xyXG4gIHJldHVybiB0eXBlb2YgdmFsdWUgPT09ICdzdHJpbmcnID8gdmFsdWUudHJpbSgpIDogJydcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NjI4QVx1NjcyQVx1NzdFNVx1NTAzQ1x1NjUzNlx1N0E4NFx1NjIxMFx1NUUwM1x1NUMxNFx1RkYwOFx1NTNFQVx1NjcwOVx1NzcxRlx1NkI2M1x1NzY4NCB0cnVlIC8gZmFsc2UgXHU2MjREXHU3Qjk3XHU2NTcwXHVGRjA5XHUzMDAyXHJcbiAqIEBwYXJhbSB2YWx1ZSBcdTU5MTZcdTkwRThcdTRGMjBcdThGREJcdTY3NjVcdTc2ODRcdTUwM0NcdTMwMDJcclxuICogQHBhcmFtIGZhbGxiYWNrIFx1NEUwRFx1NjYyRlx1NUUwM1x1NUMxNFx1NjVGNlx1NzUyOFx1NzY4NFx1OUVEOFx1OEJBNFx1NTAzQ1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTY1MzZcdTdBODRcdTU0MEVcdTc2ODRcdTVFMDNcdTVDMTRcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIGFzQm9vbGVhbih2YWx1ZTogdW5rbm93biwgZmFsbGJhY2s6IGJvb2xlYW4pOiBib29sZWFuIHtcclxuICByZXR1cm4gdHlwZW9mIHZhbHVlID09PSAnYm9vbGVhbicgPyB2YWx1ZSA6IGZhbGxiYWNrXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTYyOEFcdTY3MkFcdTc3RTVcdTUwM0NcdTY1MzZcdTdBODRcdTYyMTBcdTU0MDhcdTZDRDVcdTdBRUZcdTUzRTNcdTUzRjdcdUZGMDgxXHUyMDEzNjU1MzVcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIHZhbHVlIFx1NTkxNlx1OTBFOFx1NEYyMFx1OEZEQlx1Njc2NVx1NzY4NFx1NTAzQ1x1RkYwOFx1NjU3MFx1NUI1N1x1NjIxNlx1NjU3MFx1NUI1N1x1NUI1N1x1N0IyNlx1NEUzMlx1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gZmFsbGJhY2sgXHU0RTBEXHU1NDA4XHU2Q0Q1XHU2NUY2XHU3NTI4XHU3Njg0XHU5RUQ4XHU4QkE0XHU3QUVGXHU1M0UzXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NjUzNlx1N0E4NFx1NTQwRVx1NzY4NFx1N0FFRlx1NTNFM1x1MzAwMlxyXG4gKi9cclxuZnVuY3Rpb24gYXNQb3J0KHZhbHVlOiB1bmtub3duLCBmYWxsYmFjazogbnVtYmVyKTogbnVtYmVyIHtcclxuICBjb25zdCBwYXJzZWQgPSB0eXBlb2YgdmFsdWUgPT09ICdudW1iZXInID8gdmFsdWUgOiB0eXBlb2YgdmFsdWUgPT09ICdzdHJpbmcnID8gTnVtYmVyKHZhbHVlKSA6IE51bWJlci5OYU5cclxuICByZXR1cm4gTnVtYmVyLmlzSW50ZWdlcihwYXJzZWQpICYmIHBhcnNlZCA+IDAgJiYgcGFyc2VkIDwgNjU1MzYgPyBwYXJzZWQgOiBmYWxsYmFja1xyXG59XHJcblxyXG4vKipcclxuICogXHU2MjhBXHU1OTE2XHU5MEU4XHU2NTcwXHU2MzZFXHU2NTM2XHU3QTg0XHU2MjEwXHU5MTREXHU3RjZFXHU1QkY5XHU4QzYxXHVGRjBDXHU3RjNBXHU1QjU3XHU2QkI1XHU1ODZCXHU5RUQ4XHU4QkE0XHU1MDNDXHUzMDAyXHJcbiAqIFx1NzUyOFx1NEU4RVx1MzAwQ1x1OEJGQlx1NjU4N1x1NEVGNlx1MzAwRFx1NTQ4Q1x1MzAwQ1x1OEJGQlx1OTc2Mlx1Njc3Rlx1NjNEMFx1NEVBNFx1NzY4NCBKU09OXHUzMDBEXHU0RTI0XHU1OTA0XHUzMDAyXHJcbiAqIEBwYXJhbSByYXcgXHU2NzJBXHU3N0U1XHU3RUQzXHU2Nzg0XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NUI4Q1x1NjU3NFx1OTE0RFx1N0Y2RVx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIG5vcm1hbGl6ZUNvbmZpZyhyYXc6IHVua25vd24pOiBMdW1hQ29uZmlnIHtcclxuICBjb25zdCBzcmMgPSAocmF3ICYmIHR5cGVvZiByYXcgPT09ICdvYmplY3QnID8gcmF3IDoge30pIGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+XHJcbiAgY29uc3Qgc25vd2x1bWEgPSAoc3JjLnNub3dsdW1hICYmIHR5cGVvZiBzcmMuc25vd2x1bWEgPT09ICdvYmplY3QnID8gc3JjLnNub3dsdW1hIDoge30pIGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+XHJcbiAgY29uc3QgYXV0b1N0YXJ0ID0gYXNCb29sZWFuKHNub3dsdW1hLmF1dG9TdGFydCwgREVGQVVMVF9DT05GSUcuc25vd2x1bWEuYXV0b1N0YXJ0KVxyXG4gIHJldHVybiB7XHJcbiAgICBib3RRUTogYXNTdHJpbmcoc3JjLmJvdFFRKSxcclxuICAgIHVzZXJRUTogYXNTdHJpbmcoc3JjLnVzZXJRUSksXHJcbiAgICAvLyBcdTgxRUFcdTUyQThcdTYzQTVcdTUxNjVcdTRGOURcdThENTYgU25vd0x1bWEgXHU1NzI4XHU4RkQwXHU4ODRDXHVGRjFBXHU2Q0ExXHU1RjAwXHU4MUVBXHU1MkE4XHU1NDJGXHU1MkE4XHU2NUY2XHU4RkQ5XHU0RTJBXHU1RjAwXHU1MTczXHU2Q0ExXHU2NzA5XHU2MTBGXHU0RTQ5XHVGRjBDXHU3RURGXHU0RTAwXHU2NTM2XHU2MjEwIGZhbHNlXHJcbiAgICBhdXRvQXR0YWNoOiBhdXRvU3RhcnQgPyBhc0Jvb2xlYW4oc3JjLmF1dG9BdHRhY2gsIERFRkFVTFRfQ09ORklHLmF1dG9BdHRhY2gpIDogZmFsc2UsXHJcbiAgICBzbm93bHVtYToge1xyXG4gICAgICBkaXI6IGFzU3RyaW5nKHNub3dsdW1hLmRpciksXHJcbiAgICAgIGF1dG9TdGFydCxcclxuICAgICAgd2VidWlQb3J0OiBhc1BvcnQoc25vd2x1bWEud2VidWlQb3J0LCBERUZBVUxUX0NPTkZJRy5zbm93bHVtYS53ZWJ1aVBvcnQpLFxyXG4gICAgICB3ZWJ1aVBhc3N3b3JkOiBhc1N0cmluZyhzbm93bHVtYS53ZWJ1aVBhc3N3b3JkKSxcclxuICAgICAgcGFzc3dvcmRBdXRvOiBhc0Jvb2xlYW4oc25vd2x1bWEucGFzc3dvcmRBdXRvLCBERUZBVUxUX0NPTkZJRy5zbm93bHVtYS5wYXNzd29yZEF1dG8pLFxyXG4gICAgfSxcclxuICB9XHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTc1MjhcdTk3NjJcdTY3N0ZcdTYzRDBcdTRFQTRcdTc2ODRcdTg4NjVcdTRFMDFcdTg5ODZcdTc2RDZcdTczQjBcdTY3MDlcdTkxNERcdTdGNkVcdUZGMUFcdTUzRUFcdThCQTRcdTUxRkFcdTczQjBcdTRFMTRcdTY2MkZcdTVCNTdcdTdCMjZcdTRFMzJcdTc2ODRcdTVCNTdcdTZCQjVcdUZGMENcdTUxNzZcdTRGNTlcdTRGRERcdTYzMDFcdTUzOUZcdTUwM0NcdTMwMDJcclxuICogQHBhcmFtIGJhc2UgXHU3M0IwXHU2NzA5XHU5MTREXHU3RjZFXHUzMDAyXHJcbiAqIEBwYXJhbSBwYXRjaCBcdTk3NjJcdTY3N0ZcdTYzRDBcdTRFQTRcdTc2ODRcdTY3MkFcdTc3RTVcdTdFRDNcdTY3ODRcdTMwMDJcclxuICogQHJldHVybnMgXHU1NDA4XHU1RTc2XHU1NDBFXHU3Njg0XHU2NUIwXHU5MTREXHU3RjZFXHVGRjA4XHU0RTBEXHU1MTk5XHU3NkQ4XHVGRjA5XHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gbWVyZ2VDb25maWcoYmFzZTogTHVtYUNvbmZpZywgcGF0Y2g6IHVua25vd24pOiBMdW1hQ29uZmlnIHtcclxuICBjb25zdCBzcmMgPSAocGF0Y2ggJiYgdHlwZW9mIHBhdGNoID09PSAnb2JqZWN0JyA/IHBhdGNoIDoge30pIGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+XHJcbiAgY29uc3QgcGljayA9IChvYmo6IFJlY29yZDxzdHJpbmcsIHVua25vd24+LCBrZXk6IHN0cmluZywgZmFsbGJhY2s6IHN0cmluZyk6IHN0cmluZyA9PiB7XHJcbiAgICBjb25zdCB2YWx1ZSA9IG9ialtrZXldXHJcbiAgICByZXR1cm4gdHlwZW9mIHZhbHVlID09PSAnc3RyaW5nJyA/IHZhbHVlLnRyaW0oKSA6IGZhbGxiYWNrXHJcbiAgfVxyXG4gIGNvbnN0IHBpY2tCb29sZWFuID0gKG9iajogUmVjb3JkPHN0cmluZywgdW5rbm93bj4sIGtleTogc3RyaW5nLCBmYWxsYmFjazogYm9vbGVhbik6IGJvb2xlYW4gPT4ge1xyXG4gICAgY29uc3QgdmFsdWUgPSBvYmpba2V5XVxyXG4gICAgcmV0dXJuIHR5cGVvZiB2YWx1ZSA9PT0gJ2Jvb2xlYW4nID8gdmFsdWUgOiBmYWxsYmFja1xyXG4gIH1cclxuICBjb25zdCBwaWNrUG9ydCA9IChvYmo6IFJlY29yZDxzdHJpbmcsIHVua25vd24+LCBrZXk6IHN0cmluZywgZmFsbGJhY2s6IG51bWJlcik6IG51bWJlciA9PiB7XHJcbiAgICByZXR1cm4gYXNQb3J0KG9ialtrZXldLCBmYWxsYmFjaylcclxuICB9XHJcbiAgY29uc3Qgc25vd2x1bWEgPSAoc3JjLnNub3dsdW1hICYmIHR5cGVvZiBzcmMuc25vd2x1bWEgPT09ICdvYmplY3QnID8gc3JjLnNub3dsdW1hIDoge30pIGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+XHJcbiAgY29uc3QgYXV0b1N0YXJ0ID0gcGlja0Jvb2xlYW4oc25vd2x1bWEsICdhdXRvU3RhcnQnLCBiYXNlLnNub3dsdW1hLmF1dG9TdGFydClcclxuICByZXR1cm4ge1xyXG4gICAgYm90UVE6IHBpY2soc3JjLCAnYm90UVEnLCBiYXNlLmJvdFFRKSxcclxuICAgIHVzZXJRUTogcGljayhzcmMsICd1c2VyUVEnLCBiYXNlLnVzZXJRUSksXHJcbiAgICAvLyBcdTgxRUFcdTUyQThcdTYzQTVcdTUxNjVcdTRGOURcdThENTYgU25vd0x1bWEgXHU1NzI4XHU4RkQwXHU4ODRDXHVGRjFBXHU2Q0ExXHU1RjAwXHU4MUVBXHU1MkE4XHU1NDJGXHU1MkE4XHU2NUY2XHU4RkQ5XHU0RTJBXHU1RjAwXHU1MTczXHU2Q0ExXHU2NzA5XHU2MTBGXHU0RTQ5XHVGRjBDXHU3RURGXHU0RTAwXHU2NTM2XHU2MjEwIGZhbHNlXHJcbiAgICBhdXRvQXR0YWNoOiBhdXRvU3RhcnQgPyBwaWNrQm9vbGVhbihzcmMsICdhdXRvQXR0YWNoJywgYmFzZS5hdXRvQXR0YWNoKSA6IGZhbHNlLFxyXG4gICAgc25vd2x1bWE6IHtcclxuICAgICAgZGlyOiBwaWNrKHNub3dsdW1hLCAnZGlyJywgYmFzZS5zbm93bHVtYS5kaXIpLFxyXG4gICAgICBhdXRvU3RhcnQsXHJcbiAgICAgIHdlYnVpUG9ydDogcGlja1BvcnQoc25vd2x1bWEsICd3ZWJ1aVBvcnQnLCBiYXNlLnNub3dsdW1hLndlYnVpUG9ydCksXHJcbiAgICAgIHdlYnVpUGFzc3dvcmQ6IHBpY2soc25vd2x1bWEsICd3ZWJ1aVBhc3N3b3JkJywgYmFzZS5zbm93bHVtYS53ZWJ1aVBhc3N3b3JkKSxcclxuICAgICAgcGFzc3dvcmRBdXRvOiBwaWNrQm9vbGVhbihzbm93bHVtYSwgJ3Bhc3N3b3JkQXV0bycsIGJhc2Uuc25vd2x1bWEucGFzc3dvcmRBdXRvKSxcclxuICAgIH0sXHJcbiAgfVxyXG59XHJcblxyXG4vKipcclxuICogXHU4QkZCXHU5MTREXHU3RjZFXHVGRjFBXHU2NTg3XHU0RUY2XHU0RTBEXHU1QjU4XHU1NzI4XHU2MjE2XHU1QjU3XHU2QkI1XHU1NzRGXHU0RTg2XHU5MEZEXHU5MDAwXHU1NkRFXHU5RUQ4XHU4QkE0XHU1MDNDXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NUI4Q1x1NjU3NFx1OTE0RFx1N0Y2RVx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIGxvYWRDb25maWcoKTogTHVtYUNvbmZpZyB7XHJcbiAgcmV0dXJuIG5vcm1hbGl6ZUNvbmZpZyhyZWFkSnNvbjx1bmtub3duPihjb25maWdGaWxlKCksIERFRkFVTFRfQ09ORklHKSlcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NTE5OVx1OTE0RFx1N0Y2RVx1RkYxQVx1NTE0OFx1NjUzNlx1N0E4NFx1NTE4RFx1ODQzRFx1NzZEOFx1RkYwQ1x1NEZERFx1OEJDMVx1NzhDMVx1NzZEOFx1NEUwQVx1NkMzOFx1OEZEQ1x1NjYyRlx1NUI4Q1x1NjU3NFx1N0VEM1x1Njc4NFx1MzAwMlxyXG4gKiBAcGFyYW0gbmV4dCBcdTVGODVcdTRGRERcdTVCNThcdTc2ODRcdTkxNERcdTdGNkVcdUZGMDhcdTUzRUZcdTRFRTVcdTY2MkZcdTRFRkJcdTYxMEZcdTdFRDNcdTY3ODRcdUZGMDlcdTMwMDJcclxuICogQHJldHVybnMgXHU1QjlFXHU5NjQ1XHU1MTk5XHU4RkRCXHU1M0JCXHU3Njg0XHU5MTREXHU3RjZFXHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gc2F2ZUNvbmZpZyhuZXh0OiB1bmtub3duKTogTHVtYUNvbmZpZyB7XHJcbiAgY29uc3QgY29uZmlnID0gbm9ybWFsaXplQ29uZmlnKG5leHQpXHJcbiAgd3JpdGVKc29uKGNvbmZpZ0ZpbGUoKSwgY29uZmlnKVxyXG4gIHJldHVybiBjb25maWdcclxufVxyXG4iLCAiLy8gTHVtYSBcdTAwQjcgT25lQm90IHYxMSBIVFRQIFx1NTJBOFx1NEY1Q1x1RkYxQVx1NzZGNFx1OEZERSBTbm93THVtYSBcdTc2ODQgSFRUUCBcdTYzQTVcdTUzRTNcdTUzRDFcdTZEODhcdTYwNkZcdTMwMDJcbi8vXG4vLyBcdThGRDlcdTkxQ0NcdTRFMERcdTVFRkEgV2ViU29ja2V0IFx1OEZERVx1NjNBNVx1RkYwOFx1NEU4Qlx1NEVGNlx1OEJBMlx1OTYwNVx1OEZEOFx1NkNBMVx1OTFDRFx1NTE5OVx1RkYwOVx1RkYwQ1x1NTNFQVx1NTA1QVx1MzAwQ1x1OEMwM1x1NEUwMFx1NkIyMVx1NTJBOFx1NEY1Q1x1MzAwMVx1NzcwQlx1OEZENFx1NTZERVx1NTAzQ1x1MzAwRFx1OEZEOVx1NEUwMFx1NEVGNlx1NEU4Qlx1MzAwMlxuLy8gXHU1NzMwXHU1NzQwXHU0RTBFIHRva2VuIFx1Njc2NVx1ODFFQSBTbm93THVtYSBcdTc2ODRcdTkxNERcdTdGNkVcdUZGMDhcdTg5QzEgc25vd2x1bWEvZGV0ZWN0LnRzIFx1NzY4NCByZWFkT25lQm90RW5kcG9pbnRcdUZGMDlcdTMwMDJcblxuaW1wb3J0IHR5cGUgeyBMb2dTaW5rIH0gZnJvbSAnLi4vY29yZS9sb2dnZXIuanMnXG5pbXBvcnQgdHlwZSB7IE9uZUJvdEVuZHBvaW50IH0gZnJvbSAnLi90eXBlcy5qcydcblxuLyoqIFx1NEUwMFx1NkIyMVx1NTJBOFx1NEY1Q1x1OEMwM1x1NzUyOFx1NzY4NFx1N0VEM1x1Njc5Q1x1RkYxQVx1N0VEOVx1OTc2Mlx1Njc3Rlx1NzY4NFx1NEUwMFx1NTNFNVx1OEJERFx1MzAwMiAqL1xuZXhwb3J0IGludGVyZmFjZSBBY3Rpb25SZXN1bHQge1xuICAvKiogXHU3RjUxXHU1MTczXHU2NzA5XHU2Q0ExXHU2NzA5XHU2M0E1XHU1M0Q3XHU4RkQ5XHU2QjIxXHU1MkE4XHU0RjVDXHUzMDAyICovXG4gIG9rOiBib29sZWFuXG4gIC8qKiBcdTk3NjJcdTU0MTFcdTRFM0JcdTRFQkFcdTc2ODRcdThCRjRcdTY2MEVcdTMwMDIgKi9cbiAgbWVzc2FnZTogc3RyaW5nXG59XG5cbi8qKlxuICogXHU4QzAzXHU0RTAwXHU2QjIxIE9uZUJvdCBIVFRQIFx1NTJBOFx1NEY1Q1x1MzAwMlxuICogQHBhcmFtIGVuZHBvaW50IFx1N0Y1MVx1NTE3M1x1NTczMFx1NTc0MFx1RkYwOFx1NUZDNVx1OTg3Qlx1NjcwOSBodHRwVXJsXHVGRjA5XHUzMDAyXG4gKiBAcGFyYW0gYWN0aW9uIFx1NTJBOFx1NEY1Q1x1NTQwRFx1RkYwQ1x1NEY4Qlx1NTk4MiBzZW5kX3ByaXZhdGVfbXNnXHUzMDAyXG4gKiBAcGFyYW0gcGF5bG9hZCBcdTUyQThcdTRGNUNcdTUzQzJcdTY1NzBcdTMwMDJcbiAqIEBwYXJhbSB0aW1lb3V0TXMgXHU4RDg1XHU2NUY2XHVGRjA4XHU2QkVCXHU3OUQyXHVGRjA5XHUzMDAyXG4gKiBAcmV0dXJucyBcdTdGNTFcdTUxNzNcdThGRDRcdTU2REVcdTc2ODQgSlNPTlx1RkYxQlx1OEZERVx1NEUwRFx1NEUwQSAvIFx1NEUwRFx1NjYyRiBKU09OIFx1NjVGNlx1NjI5Qlx1OTUxOVx1MzAwMlxuICovXG5hc3luYyBmdW5jdGlvbiBjYWxsQWN0aW9uKFxuICBlbmRwb2ludDogT25lQm90RW5kcG9pbnQsXG4gIGFjdGlvbjogc3RyaW5nLFxuICBwYXlsb2FkOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPixcbiAgdGltZW91dE1zOiBudW1iZXIsXG4pOiBQcm9taXNlPFJlY29yZDxzdHJpbmcsIHVua25vd24+PiB7XG4gIGNvbnN0IGhlYWRlcnM6IFJlY29yZDxzdHJpbmcsIHN0cmluZz4gPSB7ICdjb250ZW50LXR5cGUnOiAnYXBwbGljYXRpb24vanNvbicgfVxuICBpZiAoZW5kcG9pbnQuaHR0cFRva2VuKSBoZWFkZXJzLmF1dGhvcml6YXRpb24gPSBgQmVhcmVyICR7ZW5kcG9pbnQuaHR0cFRva2VufWBcbiAgY29uc3QgcmVzcG9uc2UgPSBhd2FpdCBmZXRjaChgJHtlbmRwb2ludC5odHRwVXJsLnJlcGxhY2UoL1xcLyskLywgJycpfS8ke2FjdGlvbn1gLCB7XG4gICAgbWV0aG9kOiAnUE9TVCcsXG4gICAgaGVhZGVycyxcbiAgICBib2R5OiBKU09OLnN0cmluZ2lmeShwYXlsb2FkKSxcbiAgICBzaWduYWw6IEFib3J0U2lnbmFsLnRpbWVvdXQodGltZW91dE1zKSxcbiAgfSlcbiAgY29uc3QgdGV4dCA9IGF3YWl0IHJlc3BvbnNlLnRleHQoKVxuICB0cnkge1xuICAgIGNvbnN0IGpzb24gPSBKU09OLnBhcnNlKHRleHQpIGFzIHVua25vd25cbiAgICByZXR1cm4ganNvbiAmJiB0eXBlb2YganNvbiA9PT0gJ29iamVjdCcgPyAoanNvbiBhcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPikgOiB7fVxuICB9IGNhdGNoIHtcbiAgICB0aHJvdyBuZXcgRXJyb3IoYEhUVFAgJHtyZXNwb25zZS5zdGF0dXN9XHVGRjFBXHU3RjUxXHU1MTczXHU4RkQ0XHU1NkRFXHU3Njg0XHU0RTBEXHU2NjJGIEpTT05gKVxuICB9XG59XG5cbi8qKlxuICogXHU1M0Q2XHU3RjUxXHU1MTczXHU1NENEXHU1RTk0XHU5MUNDXHU3Njg0XHU0RTAwXHU1M0U1XHU4QkREXHVGRjA4XHU1OTMxXHU4RDI1XHU2NUY2XHU3RUQ5XHU0RTNCXHU0RUJBXHU3NzBCXHVGRjA5XHUzMDAyXG4gKiBAcGFyYW0ganNvbiBcdTdGNTFcdTUxNzNcdTU0Q0RcdTVFOTRcdTMwMDJcbiAqIEByZXR1cm5zIFx1OEJGNFx1NjYwRVx1NjU4N1x1NUI1N1x1RkYxQlx1N0Y1MVx1NTE3M1x1NkNBMVx1N0VEOVx1NUMzMVx1NzUyOFx1OTAxQVx1NzUyOFx1NjNBQVx1OEY5RVx1MzAwMlxuICovXG5mdW5jdGlvbiBmYWlsVGV4dChqc29uOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPik6IHN0cmluZyB7XG4gIGNvbnN0IG1lc3NhZ2UgPSB0eXBlb2YganNvbi5tZXNzYWdlID09PSAnc3RyaW5nJyA/IGpzb24ubWVzc2FnZSA6ICcnXG4gIGNvbnN0IHdvcmRpbmcgPSB0eXBlb2YganNvbi53b3JkaW5nID09PSAnc3RyaW5nJyA/IGpzb24ud29yZGluZyA6ICcnXG4gIHJldHVybiBtZXNzYWdlIHx8IHdvcmRpbmcgfHwgJ1x1N0Y1MVx1NTE3M1x1NkNBMVx1NjcwOVx1OEJGNFx1NjYwRVx1NTM5Rlx1NTZFMCdcbn1cblxuLyoqXG4gKiBcdTYyOEFcdTUzOUZcdTU5Q0JcdTk1MTlcdThCRUZcdTYyRkNcdTYyMTBcdTRFMDBcdTg4NENcdTUzRUZcdThCRkJcdTY1ODdcdTY3MkNcdUZGMUFcdTVFMjZcdTk1MTlcdThCRUZcdTdDN0JcdTU3OEJcdTMwMDFcdTZEODhcdTYwNkZcdTU0OEMgY2F1c2VcdUZGMDhmZXRjaCBcdTc2ODRcdTc3MUZcdTVCOUVcdTUzOUZcdTU2RTBcdTg1Q0ZcdTU3MjggY2F1c2UgXHU5MUNDXHVGRjA5XHUzMDAyXG4gKiBAcGFyYW0gZXJyb3IgY2F0Y2ggXHU1MjMwXHU3Njg0XHU0RUZCXHU2MTBGXHU1MDNDXHUzMDAyXG4gKiBAcmV0dXJucyBcdTRFMDBcdTg4NENcdThCRjRcdTY2MEVcdTMwMDJcbiAqL1xuZnVuY3Rpb24gZXJyb3JEZXRhaWwoZXJyb3I6IHVua25vd24pOiBzdHJpbmcge1xuICBpZiAoIShlcnJvciBpbnN0YW5jZW9mIEVycm9yKSkgcmV0dXJuIFN0cmluZyhlcnJvcilcbiAgY29uc3QgY2F1c2UgPSAoZXJyb3IgYXMgeyBjYXVzZT86IHVua25vd24gfSkuY2F1c2VcbiAgY29uc3QgY2F1c2VUZXh0ID0gY2F1c2UgaW5zdGFuY2VvZiBFcnJvciA/IGNhdXNlLm1lc3NhZ2UgOiBjYXVzZSA/IFN0cmluZyhjYXVzZSkgOiAnJ1xuICByZXR1cm4gY2F1c2VUZXh0ID8gYCR7ZXJyb3IubmFtZX06ICR7ZXJyb3IubWVzc2FnZX1cdUZGMDhcdTUzOUZcdTU2RTBcdUZGMUEke2NhdXNlVGV4dH1cdUZGMDlgIDogYCR7ZXJyb3IubmFtZX06ICR7ZXJyb3IubWVzc2FnZX1gXG59XG5cbi8qKlxuICogXHU3NTI4XHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU3RUQ5XHU2N0QwXHU0RTJBIFFRIFx1NTNEMVx1NEUwMFx1Njc2MVx1NzlDMVx1ODA0QVx1NkQ4OFx1NjA2Rlx1MzAwMlxuICogQHBhcmFtIGVuZHBvaW50IFx1N0Y1MVx1NTE3M1x1NTczMFx1NTc0MFx1RkYwOFx1NkNBMVx1NjcwOSBodHRwVXJsIFx1NjVGNlx1NzZGNFx1NjNBNVx1OEZENFx1NTZERVx1NTkzMVx1OEQyNVx1RkYwOVx1MzAwMlxuICogQHBhcmFtIHVzZXJJZCBcdTYzQTVcdTY1MzZcdTgwMDVcdTc2ODQgUVEgXHU1M0Y3XHUzMDAyXG4gKiBAcGFyYW0gbWVzc2FnZSBcdTZEODhcdTYwNkZcdTZCNjNcdTY1ODdcdUZGMDhcdTdFQUZcdTY1ODdcdTY3MkNcdUZGMDlcdTMwMDJcbiAqIEBwYXJhbSBvcHRpb25zLnRpbWVvdXRNcyBcdThEODVcdTY1RjZcdUZGMDhcdTlFRDhcdThCQTQgNSBcdTc5RDJcdUZGMDlcdTMwMDJcbiAqIEBwYXJhbSBvcHRpb25zLmxvZyBcdTY1RTVcdTVGRDdcdTUxRkFcdTUzRTNcdUZGMDhcdTRGMjBcdTRFODZcdTVDMzFcdTYyOEFcdThGREVcdTRFMERcdTRFMEFcdTc2ODRcdTUzOUZcdTU5Q0JcdTk1MTlcdThCRUZcdThCQjBcdThGREJcdTUzQkJcdUZGMDlcdTMwMDJcbiAqIEByZXR1cm5zIFx1NTNEMVx1OTAwMVx1N0VEM1x1Njc5Q1x1NEUwRVx1NEUwMFx1NTNFNVx1OEJERFx1OEJGNFx1NjYwRVx1MzAwMlxuICovXG5leHBvcnQgYXN5bmMgZnVuY3Rpb24gc2VuZFByaXZhdGVNZXNzYWdlKFxuICBlbmRwb2ludDogT25lQm90RW5kcG9pbnQsXG4gIHVzZXJJZDogc3RyaW5nLFxuICBtZXNzYWdlOiBzdHJpbmcsXG4gIG9wdGlvbnM6IHsgdGltZW91dE1zPzogbnVtYmVyOyBsb2c/OiBMb2dTaW5rIH0gPSB7fSxcbik6IFByb21pc2U8QWN0aW9uUmVzdWx0PiB7XG4gIGlmICghZW5kcG9pbnQuaHR0cFVybCkge1xuICAgIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogJ1Nub3dMdW1hIFx1OTE0RFx1N0Y2RVx1OTFDQ1x1NkNBMVx1OEJGQlx1NTIzMCBPbmVCb3QgSFRUUCBcdTU3MzBcdTU3NDBcdUZGMUFcdTU3MjggU25vd0x1bWEgXHU2M0E3XHU1MjM2XHU1M0YwXHU5MUNDXHU3RUQ5XHU1QjgzXHU1RjAwXHU0RTAwXHU0RTJBIEhUVFAgXHU2NzBEXHU1MkExJyB9XG4gIH1cbiAgY29uc3QgdWluID0gTnVtYmVyKFN0cmluZyh1c2VySWQgfHwgJycpLnRyaW0oKSlcbiAgaWYgKCFOdW1iZXIuaXNJbnRlZ2VyKHVpbikgfHwgdWluIDw9IDApIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogJ1x1NjNBNVx1NjUzNlx1NkQ4OFx1NjA2Rlx1NzY4NCBRUSBcdTUzRjdcdTRFMERcdTU0MDhcdTZDRDUnIH1cblxuICBsZXQganNvbjogUmVjb3JkPHN0cmluZywgdW5rbm93bj5cbiAgdHJ5IHtcbiAgICBqc29uID0gYXdhaXQgY2FsbEFjdGlvbihcbiAgICAgIGVuZHBvaW50LFxuICAgICAgJ3NlbmRfcHJpdmF0ZV9tc2cnLFxuICAgICAgeyB1c2VyX2lkOiB1aW4sIG1lc3NhZ2UsIGF1dG9fZXNjYXBlOiB0cnVlIH0sXG4gICAgICBvcHRpb25zLnRpbWVvdXRNcyA/PyA1MDAwLFxuICAgIClcbiAgfSBjYXRjaCAoZXJyb3IpIHtcbiAgICAvLyBcdTk3NjJcdTY3N0ZcdTUzRUFcdTY2M0VcdTc5M0FcdTRFMDBcdTUzRTVcdThCRERcdUZGMENcdThGRDlcdTkxQ0NcdTYyOEFcdTUzOUZcdTU5Q0JcdTk1MTlcdThCRUZcdUZGMDhcdTU0MkIgZmV0Y2ggXHU3Njg0IGNhdXNlXHVGRjA5XHU4RkRCXHU2NUU1XHU1RkQ3XHVGRjBDXHU2NUI5XHU0RkJGXHU2MzkyXHU5NjlDXG4gICAgb3B0aW9ucy5sb2c/LmVycm9yKGBzZW5kX3ByaXZhdGVfbXNnIFx1OEJGN1x1NkM0Mlx1NTkzMVx1OEQyNVx1RkYxQSR7ZXJyb3JEZXRhaWwoZXJyb3IpfWApXG4gICAgcmV0dXJuIHsgb2s6IGZhbHNlLCBtZXNzYWdlOiBgXHU2Q0ExXHU4RkRFXHU0RTBBIFFRIFx1N0Y1MVx1NTE3M1x1RkYxQSR7KGVycm9yIGFzIEVycm9yKS5tZXNzYWdlfWAgfVxuICB9XG5cbiAgY29uc3Qgb2sgPSBqc29uLnN0YXR1cyA9PT0gJ29rJyB8fCBqc29uLnJldGNvZGUgPT09IDBcbiAgcmV0dXJuIG9rID8geyBvazogdHJ1ZSwgbWVzc2FnZTogJ1x1ODFFQVx1NkQ0Qlx1NkQ4OFx1NjA2Rlx1NURGMlx1NTNEMVx1NTFGQScgfSA6IHsgb2s6IGZhbHNlLCBtZXNzYWdlOiBgXHU1M0QxXHU5MDAxXHU1OTMxXHU4RDI1XHVGRjFBJHtmYWlsVGV4dChqc29uKX1gIH1cbn1cbiIsICIvLyBMdW1hIFx1MDBCNyBTbm93THVtYSBcdTY4QzBcdTZENEJcdUZGMUFcdTRFM0JcdTRFQkFcdTgxRUFcdTVERjFcdTg5RTNcdTUzOEJcdTU5N0RcdTc2ODRcdTkwQTNcdTRFRkRcdTU3MjhcdTRFMERcdTU3MjhcdTMwMDFcdTVCODNcdTc2ODQgT25lQm90IFx1N0FFRlx1NTNFM1x1NTQ4QyB0b2tlbiBcdTY2MkZcdTU5MUFcdTVDMTFcdTMwMDFcdTdGNTFcdTUxNzNcdTZEM0JcdTZDQTFcdTZEM0JcdTMwMDJcclxuLy9cclxuLy8gXHU1M0VBXHUzMDBDXHU3NzBCXHUzMDBEXHU0RTBEXHUzMDBDXHU3QkExXHUzMDBEXHVGRjFBXHU0RTBEXHU0RTBCXHU4RjdEXHUzMDAxXHU0RTBEXHU4OUUzXHU1MzhCXHUzMDAxXHU0RTBEXHU1NDJGXHU1MkE4XHUzMDAxXHU0RTBEXHU2NkZGXHU0RTNCXHU0RUJBXHU1NDBDXHU2MTBGXHU1MzRGXHU4QkFFXHVGRjA4RVVMQSA1LjQgXHU3Njg0XHU4RkI5XHU3NTRDXHVGRjA5XHUzMDAyXHJcbi8vIFx1NTQyRlx1NTA1Q1x1MzAwMVx1NkNFOFx1NTE2NVx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1NjUzRVx1NTcyOCBtYW5hZ2VyLnRzXHVGRjA4XHU0RTBCXHU0RTAwXHU5NjM2XHU2QkI1XHVGRjA5XHVGRjBDXHU4RkQ5XHU5MUNDXHU1M0VBXHU2M0QwXHU0RjlCXHU2NzAwXHU1QzBGXHU4RkRFXHU2M0E1XHU5NUVEXHU3M0FGXHU4OTgxXHU3NTI4XHU3Njg0XHU4QkZCXHU4MEZEXHU1MjlCXHUzMDAyXHJcblxyXG5pbXBvcnQgbmV0IGZyb20gJ25vZGU6bmV0J1xyXG5pbXBvcnQgeyBleGlzdHNTeW5jLCByZWFkRmlsZVN5bmMgfSBmcm9tICdub2RlOmZzJ1xyXG5pbXBvcnQgeyBqb2luIH0gZnJvbSAnbm9kZTpwYXRoJ1xyXG5cclxuaW1wb3J0IHsgcmVnaXN0ZXJTZWNyZXQgfSBmcm9tICcuLi8uLi9jb3JlL3JlZGFjdC5qcydcclxuaW1wb3J0IHR5cGUgeyBPbmVCb3RFbmRwb2ludCB9IGZyb20gJy4uL3R5cGVzLmpzJ1xyXG5cclxuLyoqIFNub3dMdW1hIFx1NzY4NFx1NEUwQlx1OEY3RFx1NTczMFx1NTc0MFx1RkYxQVx1OTc2Mlx1Njc3Rlx1NEUwQVx1N0VEOVx1NEUzQlx1NEVCQVx1NjMwN1x1OERFRlx1NzUyOFx1MzAwMiAqL1xyXG5leHBvcnQgY29uc3QgRE9XTkxPQURfUEFHRSA9ICdodHRwczovL2dpdGh1Yi5jb20vU25vd0x1bWEvU25vd0x1bWEvcmVsZWFzZXMvbGF0ZXN0J1xyXG5cclxuLyoqIFx1NUI4OVx1ODhDNVx1NjhDMFx1NkQ0Qlx1N0VEM1x1Njc5Q1x1RkYxQVx1NUI1N1x1NkJCNVx1NjA1Mlx1NUI5QVx1NUI1OFx1NTcyOFx1RkYwQ1x1ODhDNVx1NkNBMVx1ODhDNVx1NzcwQiBpbnN0YWxsZWRcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBJbnN0YWxsSW5mbyB7XHJcbiAgLyoqIFx1NzZFRVx1NUY1NVx1OTFDQ1x1NjcwOVx1NkNBMVx1NjcwOSBpbmRleC5tanNcdTMwMDIgKi9cclxuICBpbnN0YWxsZWQ6IGJvb2xlYW5cclxuICAvKiogXHU2Q0ExXHU4OEM1IC8gXHU4OEM1XHU1Rjk3XHU0RTBEXHU1QkY5XHU3Njg0XHU1MzlGXHU1NkUwXHVGRjFCXHU4OEM1XHU1OTdEXHU0RTg2XHU2NjJGXHU3QTdBXHU0RTMyXHUzMDAyICovXHJcbiAgcmVhc29uOiBzdHJpbmdcclxuICAvKiogXHU4OUM0XHU4MzAzXHU1MzE2XHU1NDBFXHU3Njg0XHU3NkVFXHU1RjU1XHU4REVGXHU1Rjg0XHUzMDAyICovXHJcbiAgZGlyOiBzdHJpbmdcclxuICAvKiogXHU1MTY1XHU1M0UzXHU2NTg3XHU0RUY2XHU3RUREXHU1QkY5XHU4REVGXHU1Rjg0XHUzMDAyICovXHJcbiAgZW50cnk6IHN0cmluZ1xyXG4gIC8qKiBcdTgxRUFcdTVFMjZcdTc2ODQgbm9kZS5leGVcdUZGMUJcdTdBN0EgPSBcdTc1MjhcdTVCQkZcdTRFM0JcdThGREJcdTdBMEJcdTc2ODQgTm9kZSBcdTU0MkZcdTUyQThcdTMwMDIgKi9cclxuICBub2RlRXhlOiBzdHJpbmdcclxuICAvKiogXHU3MjQ4XHU2NzJDXHU1M0Y3XHVGRjBDXHU4QkZCXHU0RTBEXHU1MjMwXHU1QzMxXHU2NjJGICc/J1x1MzAwMiAqL1xyXG4gIHZlcnNpb246IHN0cmluZ1xyXG59XHJcblxyXG4vKiogXHU0RUNFIFNub3dMdW1hIFx1OTE0RFx1N0Y2RVx1OTFDQ1x1OEJGQlx1NTFGQVx1Njc2NVx1NzY4NFx1N0Y1MVx1NTE3M1x1NTczMFx1NTc0MFx1RkYwOFx1NUUyNiBmb3VuZCBcdTg4NjhcdTc5M0FcdTgxRjNcdTVDMTFcdThCRkJcdTUyMzBcdTRFMDBcdTRFMkFcdUZGMDlcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBEZXRlY3RlZEVuZHBvaW50IGV4dGVuZHMgT25lQm90RW5kcG9pbnQge1xyXG4gIGZvdW5kOiBib29sZWFuXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdThCRkIgSlNPTiBcdTY1ODdcdTRFRjZcdUZGMENcdTU3NEZcdTYzODlcdTVDMzFcdThGRDRcdTU2REUgbnVsbFx1RkYwOFNub3dMdW1hIFx1NzY4NFx1OTE0RFx1N0Y2RVx1NTNFRlx1ODBGRFx1ODhBQlx1NEVCQVx1NjI0Qlx1NjUzOVx1OEZDN1x1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gZmlsZSBcdTY1ODdcdTRFRjZcdThERUZcdTVGODRcdTMwMDJcclxuICogQHJldHVybnMgXHU4OUUzXHU2NzkwXHU3RUQzXHU2NzlDXHU2MjE2IG51bGxcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIHJlYWRKc29uU2FmZShmaWxlOiBzdHJpbmcpOiB1bmtub3duIHtcclxuICB0cnkge1xyXG4gICAgbGV0IHRleHQgPSByZWFkRmlsZVN5bmMoZmlsZSwgJ3V0ZjgnKVxyXG4gICAgaWYgKHRleHQuY2hhckNvZGVBdCgwKSA9PT0gMHhmZWZmKSB0ZXh0ID0gdGV4dC5zbGljZSgxKVxyXG4gICAgcmV0dXJuIEpTT04ucGFyc2UodGV4dClcclxuICB9IGNhdGNoIHtcclxuICAgIHJldHVybiBudWxsXHJcbiAgfVxyXG59XHJcblxyXG4vKipcclxuICogXHU1M0Q2XHU1QkY5XHU4QzYxXHU0RTBBXHU3Njg0XHU2N0QwXHU0RTJBXHU1QjUwXHU1QkY5XHU4QzYxXHVGRjA4XHU0RTBEXHU2NjJGXHU1QkY5XHU4QzYxXHU1QzMxXHU3RUQ5XHU3QTdBXHU1QkY5XHU4QzYxXHVGRjA5XHUzMDAyXHJcbiAqIEBwYXJhbSB2YWx1ZSBcdTY3MkFcdTc3RTVcdTUwM0NcdTMwMDJcclxuICogQHBhcmFtIGtleSBcdTk1MkVcdTU0MERcdTMwMDJcclxuICogQHJldHVybnMgXHU1QjUwXHU1QkY5XHU4QzYxXHVGRjBDXHU0RkREXHU4QkMxXHU1M0VGXHU1Qjg5XHU1MTY4XHU4QkZCXHU1QzVFXHU2MDI3XHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiBvYmplY3RBdCh2YWx1ZTogdW5rbm93biwga2V5OiBzdHJpbmcpOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiB7XHJcbiAgaWYgKCF2YWx1ZSB8fCB0eXBlb2YgdmFsdWUgIT09ICdvYmplY3QnKSByZXR1cm4ge31cclxuICBjb25zdCBjaGlsZCA9ICh2YWx1ZSBhcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPilba2V5XVxyXG4gIHJldHVybiBjaGlsZCAmJiB0eXBlb2YgY2hpbGQgPT09ICdvYmplY3QnID8gKGNoaWxkIGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+KSA6IHt9XHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTUzRDZcdTVCRjlcdThDNjFcdTRFMEFcdTc2ODRcdTVCNTdcdTdCMjZcdTRFMzJcdTVCNTdcdTZCQjVcdTMwMDJcclxuICogQHBhcmFtIHZhbHVlIFx1NjcyQVx1NzdFNVx1NTAzQ1x1MzAwMlxyXG4gKiBAcGFyYW0ga2V5IFx1OTUyRVx1NTQwRFx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTVCNTdcdTdCMjZcdTRFMzJcdUZGMUJcdTRFMERcdTY2MkZcdTVCNTdcdTdCMjZcdTRFMzJcdTY1RjZcdTdFRDlcdTdBN0FcdTRFMzJcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIHN0cmluZ0F0KHZhbHVlOiB1bmtub3duLCBrZXk6IHN0cmluZyk6IHN0cmluZyB7XHJcbiAgaWYgKCF2YWx1ZSB8fCB0eXBlb2YgdmFsdWUgIT09ICdvYmplY3QnKSByZXR1cm4gJydcclxuICBjb25zdCBjaGlsZCA9ICh2YWx1ZSBhcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPilba2V5XVxyXG4gIHJldHVybiB0eXBlb2YgY2hpbGQgPT09ICdzdHJpbmcnID8gY2hpbGQgOiAnJ1xyXG59XHJcblxyXG4vKipcclxuICogXHU1M0Q2XHU2NTcwXHU3RUM0XHU5MUNDXHU3QjJDXHU0RTAwXHU0RTJBXHUzMDBDZW5hYmxlIFx1NEUwRFx1NEUzQSBmYWxzZVx1MzAwRFx1NzY4NFx1NTE0M1x1N0QyMFx1RkYxQlx1OTBGRFx1NkNBMVx1NjcwOVx1NUMzMVx1OTAwMFx1NTZERVx1N0IyQ1x1NEUwMFx1NEUyQVx1NTE0M1x1N0QyMFx1MzAwMlxyXG4gKiBAcGFyYW0gbGlzdCBcdTY3MkFcdTc3RTVcdTUwM0NcdUZGMDhcdTY3MUZcdTY3MUJcdTY2MkZcdTY1NzBcdTdFQzRcdUZGMDlcdTMwMDJcclxuICogQHJldHVybnMgXHU2MjdFXHU1MjMwXHU3Njg0XHU1MTQzXHU3RDIwXHVGRjFCXHU2Q0ExXHU2NzA5XHU1MjE5IG51bGxcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIHBpY2tTZXJ2ZXIobGlzdDogdW5rbm93bik6IFJlY29yZDxzdHJpbmcsIHVua25vd24+IHwgbnVsbCB7XHJcbiAgaWYgKCFBcnJheS5pc0FycmF5KGxpc3QpKSByZXR1cm4gbnVsbFxyXG4gIGNvbnN0IGl0ZW1zID0gbGlzdC5maWx0ZXIoKGl0ZW0pOiBpdGVtIGlzIFJlY29yZDxzdHJpbmcsIHVua25vd24+ID0+IEJvb2xlYW4oaXRlbSkgJiYgdHlwZW9mIGl0ZW0gPT09ICdvYmplY3QnKVxyXG4gIHJldHVybiBpdGVtcy5maW5kKChpdGVtKSA9PiBpdGVtLmVuYWJsZSAhPT0gZmFsc2UpID8/IGl0ZW1zWzBdID8/IG51bGxcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NjhDMFx1NkQ0QiBTbm93THVtYSBcdTY2MkZcdTU0MjZcdTg4QzVcdTU5N0RcdTMwMDJcclxuICogQHBhcmFtIGRpciBcdTRFM0JcdTRFQkFcdTU4NkJcdTc2ODRcdTc2RUVcdTVGNTVcdTMwMDJcclxuICogQHJldHVybnMgXHU2OEMwXHU2RDRCXHU3RUQzXHU2NzlDXHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gZGV0ZWN0SW5zdGFsbChkaXI6IHN0cmluZyk6IEluc3RhbGxJbmZvIHtcclxuICBjb25zdCB0YXJnZXQgPSBTdHJpbmcoZGlyIHx8ICcnKS50cmltKClcclxuICBpZiAoIXRhcmdldCkgcmV0dXJuIHsgaW5zdGFsbGVkOiBmYWxzZSwgcmVhc29uOiAnXHU4RkQ4XHU2Q0ExXHU1ODZCIFNub3dMdW1hIFx1NzZFRVx1NUY1NScsIGRpcjogJycsIGVudHJ5OiAnJywgbm9kZUV4ZTogJycsIHZlcnNpb246ICcnIH1cclxuICBpZiAoL1teXFx4MDAtXFx4N2ZdLy50ZXN0KHRhcmdldCkpIHtcclxuICAgIHJldHVybiB7XHJcbiAgICAgIGluc3RhbGxlZDogZmFsc2UsXHJcbiAgICAgIHJlYXNvbjogJ1x1NzZFRVx1NUY1NVx1OTFDQ1x1NjcwOVx1NEUyRFx1NjU4N1x1RkYwQ1x1OEJGN1x1NjM2Mlx1NjIxMFx1N0VBRlx1ODJGMVx1NjU4N1x1OERFRlx1NUY4NFx1RkYwOFx1NEY4Qlx1NTk4MiBEOlxcXFxTbm93THVtYVx1RkYwOScsXHJcbiAgICAgIGRpcjogdGFyZ2V0LFxyXG4gICAgICBlbnRyeTogJycsXHJcbiAgICAgIG5vZGVFeGU6ICcnLFxyXG4gICAgICB2ZXJzaW9uOiAnJyxcclxuICAgIH1cclxuICB9XHJcbiAgY29uc3QgZW50cnkgPSBqb2luKHRhcmdldCwgJ2luZGV4Lm1qcycpXHJcbiAgaWYgKCFleGlzdHNTeW5jKGVudHJ5KSkge1xyXG4gICAgcmV0dXJuIHtcclxuICAgICAgaW5zdGFsbGVkOiBmYWxzZSxcclxuICAgICAgcmVhc29uOiBgXHU1NzI4ICR7dGFyZ2V0fSBcdTkxQ0NcdTZDQTFcdTYyN0VcdTUyMzAgaW5kZXgubWpzXHVGRjBDXHU4QkY3XHU3ODZFXHU4QkE0IFNub3dMdW1hIFx1NzZFRVx1NUY1NVx1NEY0RFx1N0Y2RWAsXHJcbiAgICAgIGRpcjogdGFyZ2V0LFxyXG4gICAgICBlbnRyeTogJycsXHJcbiAgICAgIG5vZGVFeGU6ICcnLFxyXG4gICAgICB2ZXJzaW9uOiAnJyxcclxuICAgIH1cclxuICB9XHJcbiAgY29uc3Qgbm9kZUV4ZSA9IGpvaW4odGFyZ2V0LCAnbm9kZS5leGUnKVxyXG4gIGNvbnN0IHJlbGVhc2UgPSByZWFkSnNvblNhZmUoam9pbih0YXJnZXQsICdyZWxlYXNlLmpzb24nKSlcclxuICBjb25zdCBwa2cgPSByZWFkSnNvblNhZmUoam9pbih0YXJnZXQsICdwYWNrYWdlLmpzb24nKSlcclxuICBjb25zdCB2ZXJzaW9uID0gc3RyaW5nQXQocmVsZWFzZSwgJ3ZlcnNpb24nKSB8fCBzdHJpbmdBdChwa2csICd2ZXJzaW9uJykgfHwgJz8nXHJcbiAgcmV0dXJuIHsgaW5zdGFsbGVkOiB0cnVlLCByZWFzb246ICcnLCBkaXI6IHRhcmdldCwgZW50cnksIG5vZGVFeGU6IGV4aXN0c1N5bmMobm9kZUV4ZSkgPyBub2RlRXhlIDogJycsIHZlcnNpb24gfVxyXG59XHJcblxyXG4vKipcclxuICogXHU0RUNFIFNub3dMdW1hIFx1NzY4NFx1OTE0RFx1N0Y2RVx1OTFDQ1x1OEJGQlx1NTFGQVx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1NzY4NCBPbmVCb3QgSFRUUCAvIFdTIFx1NTczMFx1NTc0MFx1NEUwRSB0b2tlblx1MzAwMlxyXG4gKiBcdTUzNTVcdTUzRjdcdTg5ODZcdTc2RDZcdTY1ODdcdTRFRjYgb25lYm90Xzx1aW4+Lmpzb24gXHU5MUNDIG1vZGU9c25hcHNob3QgXHU2NUY2XHU4ODY4XHU3OTNBXHUzMDBDXHU2NTc0XHU0RUZEXHU1RkVCXHU3MTY3XHUzMDBEXHVGRjBDXHU0RTBEXHU1MThEXHU1NDhDXHU1MTY4XHU1QzQwXHU1M0UwXHU1MkEwXHUzMDAyXHJcbiAqIEBwYXJhbSBkaXIgU25vd0x1bWEgXHU3NkVFXHU1RjU1XHUzMDAyXHJcbiAqIEBwYXJhbSB1aW4gXHU2NzNBXHU1NjY4XHU0RUJBIFFRIFx1NTNGN1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTU3MzBcdTU3NDBcdUZGMUJcdTRFMDBcdTRFMkFcdTkwRkRcdTZDQTFcdThCRkJcdTUyMzBcdTY1RjYgZm91bmQ9ZmFsc2VcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiByZWFkT25lQm90RW5kcG9pbnQoZGlyOiBzdHJpbmcsIHVpbjogc3RyaW5nKTogRGV0ZWN0ZWRFbmRwb2ludCB7XHJcbiAgY29uc3QgY2ZnRGlyID0gam9pbihTdHJpbmcoZGlyIHx8ICcnKS50cmltKCksICdjb25maWcnKVxyXG4gIGNvbnN0IGdsb2JhbCA9IHJlYWRKc29uU2FmZShqb2luKGNmZ0RpciwgJ29uZWJvdC5qc29uJykpXHJcbiAgY29uc3QgcGVyID0gcmVhZEpzb25TYWZlKGpvaW4oY2ZnRGlyLCBgb25lYm90XyR7U3RyaW5nKHVpbiB8fCAnJykudHJpbSgpfS5qc29uYCkpXHJcbiAgY29uc3Qgc25hcHNob3QgPSBzdHJpbmdBdChwZXIsICdtb2RlJykgPT09ICdzbmFwc2hvdCdcclxuICBjb25zdCBzb3VyY2VzID0gc25hcHNob3QgPyBbcGVyXSA6IFtnbG9iYWwsIHBlcl0uZmlsdGVyKChpdGVtKSA9PiBpdGVtICE9PSBudWxsKVxyXG4gIGxldCBodHRwOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiB8IG51bGwgPSBudWxsXHJcbiAgbGV0IHdzOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiB8IG51bGwgPSBudWxsXHJcbiAgZm9yIChjb25zdCBzb3VyY2Ugb2Ygc291cmNlcykge1xyXG4gICAgY29uc3QgbmV0d29ya3MgPSBvYmplY3RBdChzb3VyY2UsICduZXR3b3JrcycpXHJcbiAgICBjb25zdCBmb3VuZEh0dHAgPSBwaWNrU2VydmVyKG5ldHdvcmtzLmh0dHBTZXJ2ZXJzKVxyXG4gICAgY29uc3QgZm91bmRXcyA9IHBpY2tTZXJ2ZXIobmV0d29ya3Mud3NTZXJ2ZXJzKVxyXG4gICAgaWYgKGZvdW5kSHR0cCkgaHR0cCA9IGZvdW5kSHR0cFxyXG4gICAgaWYgKGZvdW5kV3MpIHdzID0gZm91bmRXc1xyXG4gIH1cclxuICBjb25zdCBodHRwU2VydmVyOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiB8IG51bGwgPSBodHRwXHJcbiAgY29uc3Qgd3NTZXJ2ZXI6IFJlY29yZDxzdHJpbmcsIHVua25vd24+IHwgbnVsbCA9IHdzXHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NzZEMVx1NTQyQ1x1NTcyOCAwLjAuMC4wIC8gOjogXHU2NUY2XHU2MzYyXHU2MjEwXHU2NzJDXHU2NzNBXHU1NkRFXHU3M0FGXHU1NzMwXHU1NzQwXHUzMDAyXHJcbiAgICogQHBhcmFtIHNlcnZlciBcdTkxNERcdTdGNkVcdTkxQ0NcdTc2ODRcdTY3MERcdTUyQTFcdTk4NzlcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTUzRUZcdTc1MjhcdTRFOEVcdThGREVcdTYzQTVcdTc2ODQgaG9zdFx1MzAwMlxyXG4gICAqL1xyXG4gIGNvbnN0IGhvc3RPZiA9IChzZXJ2ZXI6IFJlY29yZDxzdHJpbmcsIHVua25vd24+IHwgbnVsbCk6IHN0cmluZyA9PiB7XHJcbiAgICBjb25zdCBob3N0ID0gc3RyaW5nQXQoc2VydmVyLCAnaG9zdCcpXHJcbiAgICByZXR1cm4gIWhvc3QgfHwgaG9zdCA9PT0gJzAuMC4wLjAnIHx8IGhvc3QgPT09ICc6OicgPyAnMTI3LjAuMC4xJyA6IGhvc3RcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NTNENlx1NjcwRFx1NTJBMVx1OTg3OVx1OTFDQ1x1NzY4NFx1N0FFRlx1NTNFM1x1RkYwOFx1NTNFRlx1ODBGRFx1NjYyRlx1NjU3MFx1NUI1N1x1NjIxNlx1NUI1N1x1N0IyNlx1NEUzMlx1RkYwOVx1MzAwMlxyXG4gICAqIEBwYXJhbSBzZXJ2ZXIgXHU5MTREXHU3RjZFXHU5MUNDXHU3Njg0XHU2NzBEXHU1MkExXHU5ODc5XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU3QUVGXHU1M0UzXHU1QjU3XHU3QjI2XHU0RTMyXHVGRjFCXHU4QkZCXHU0RTBEXHU1MjMwXHU3RUQ5XHU3QTdBXHU0RTMyXHUzMDAyXHJcbiAgICovXHJcbiAgY29uc3QgcG9ydE9mID0gKHNlcnZlcjogUmVjb3JkPHN0cmluZywgdW5rbm93bj4gfCBudWxsKTogc3RyaW5nID0+IHtcclxuICAgIGlmICghc2VydmVyKSByZXR1cm4gJydcclxuICAgIGNvbnN0IHBvcnQgPSBzZXJ2ZXIucG9ydFxyXG4gICAgcmV0dXJuIHR5cGVvZiBwb3J0ID09PSAnbnVtYmVyJyA/IFN0cmluZyhwb3J0KSA6IHR5cGVvZiBwb3J0ID09PSAnc3RyaW5nJyA/IHBvcnQgOiAnJ1xyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU1M0Q2XHU2NzBEXHU1MkExXHU5ODc5XHU5MUNDXHU3Njg0IHBhdGhcdUZGMDgnLycgXHU3QjQ5XHU0RThFXHU2Q0ExXHU2NzA5XHVGRjA5XHUzMDAyXHJcbiAgICogQHBhcmFtIHNlcnZlciBcdTkxNERcdTdGNkVcdTkxQ0NcdTc2ODRcdTY3MERcdTUyQTFcdTk4NzlcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTRFRTUgLyBcdTVGMDBcdTU5MzRcdTc2ODRcdThERUZcdTVGODRcdTYyMTZcdTdBN0FcdTRFMzJcdTMwMDJcclxuICAgKi9cclxuICBjb25zdCBwYXRoT2YgPSAoc2VydmVyOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiB8IG51bGwpOiBzdHJpbmcgPT4ge1xyXG4gICAgY29uc3QgcGF0aCA9IHN0cmluZ0F0KHNlcnZlciwgJ3BhdGgnKVxyXG4gICAgcmV0dXJuIHBhdGggJiYgcGF0aCAhPT0gJy8nID8gKHBhdGguc3RhcnRzV2l0aCgnLycpID8gcGF0aCA6IGAvJHtwYXRofWApIDogJydcclxuICB9XHJcblxyXG4gIGNvbnN0IGh0dHBQb3J0ID0gcG9ydE9mKGh0dHBTZXJ2ZXIpXHJcbiAgY29uc3Qgd3NQb3J0ID0gcG9ydE9mKHdzU2VydmVyKVxyXG4gIGNvbnN0IGh0dHBUb2tlbiA9IHN0cmluZ0F0KGh0dHBTZXJ2ZXIsICdhY2Nlc3NUb2tlbicpXHJcbiAgY29uc3Qgd3NUb2tlbiA9IHN0cmluZ0F0KHdzU2VydmVyLCAnYWNjZXNzVG9rZW4nKVxyXG4gIHJlZ2lzdGVyU2VjcmV0KGh0dHBUb2tlbilcclxuICByZWdpc3RlclNlY3JldCh3c1Rva2VuKVxyXG4gIHJldHVybiB7XHJcbiAgICBodHRwVXJsOiBodHRwUG9ydCA/IGBodHRwOi8vJHtob3N0T2YoaHR0cFNlcnZlcil9OiR7aHR0cFBvcnR9JHtwYXRoT2YoaHR0cFNlcnZlcil9YCA6ICcnLFxyXG4gICAgd3NVcmw6IHdzUG9ydCA/IGB3czovLyR7aG9zdE9mKHdzU2VydmVyKX06JHt3c1BvcnR9JHtwYXRoT2Yod3NTZXJ2ZXIpfWAgOiAnJyxcclxuICAgIGh0dHBUb2tlbixcclxuICAgIHdzVG9rZW4sXHJcbiAgICBmb3VuZDogQm9vbGVhbihodHRwUG9ydCB8fCB3c1BvcnQpLFxyXG4gIH1cclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NEVDRVx1NTczMFx1NTc0MFx1OTFDQ1x1NjJDNiBob3N0IC8gcG9ydFx1RkYwOFx1NjNBMlx1N0FFRlx1NTNFM1x1NzUyOFx1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gdXJsIGh0dHAocykvd3MocykgXHU1NzMwXHU1NzQwXHUzMDAyXHJcbiAqIEByZXR1cm5zIGhvc3QgXHU0RTBFIHBvcnRcdUZGMUJcdTg5RTNcdTY3OTBcdTRFMERcdTUxRkFcdTY3NjVcdTdFRDkgbnVsbFx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIGVuZHBvaW50SG9zdFBvcnQodXJsOiBzdHJpbmcpOiB7IGhvc3Q6IHN0cmluZzsgcG9ydDogbnVtYmVyIH0gfCBudWxsIHtcclxuICB0cnkge1xyXG4gICAgY29uc3QgcGFyc2VkID0gbmV3IFVSTChTdHJpbmcodXJsIHx8ICcnKSlcclxuICAgIGNvbnN0IHBvcnQgPSBOdW1iZXIocGFyc2VkLnBvcnQgfHwgKHBhcnNlZC5wcm90b2NvbCA9PT0gJ2h0dHBzOicgfHwgcGFyc2VkLnByb3RvY29sID09PSAnd3NzOicgPyA0NDMgOiA4MCkpXHJcbiAgICByZXR1cm4gcGFyc2VkLmhvc3RuYW1lICYmIHBvcnQgPyB7IGhvc3Q6IHBhcnNlZC5ob3N0bmFtZSwgcG9ydCB9IDogbnVsbFxyXG4gIH0gY2F0Y2gge1xyXG4gICAgcmV0dXJuIG51bGxcclxuICB9XHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdThGRDlcdTRFMkFcdTdBRUZcdTUzRTNcdTczQjBcdTU3MjhcdTgwRkRcdTRFMERcdTgwRkRcdThGREVcdTRFMEFcdUZGMDhcdTgwRkRcdThGREUgPSBcdTY3MDlcdTdBMEJcdTVFOEZcdTU3MjhcdTc2RDFcdTU0MkNcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIHRhcmdldCBob3N0IFx1NEUwRSBwb3J0XHUzMDAyXHJcbiAqIEBwYXJhbSBvcHRpb25zLnRpbWVvdXRNcyBcdThGREVcdTYzQTVcdThEODVcdTY1RjZcdTMwMDJcclxuICogQHJldHVybnMgXHU2NjJGXHU1NDI2XHU4RkRFXHU1Rjk3XHU0RTBBXHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gcG9ydE9wZW4oXHJcbiAgdGFyZ2V0OiB7IGhvc3Q6IHN0cmluZzsgcG9ydDogbnVtYmVyIH0sXHJcbiAgb3B0aW9uczogeyB0aW1lb3V0TXM/OiBudW1iZXIgfSA9IHt9LFxyXG4pOiBQcm9taXNlPGJvb2xlYW4+IHtcclxuICBjb25zdCB0aW1lb3V0TXMgPSBvcHRpb25zLnRpbWVvdXRNcyA/PyA4MDBcclxuICByZXR1cm4gbmV3IFByb21pc2U8Ym9vbGVhbj4oKHJlc29sdmUpID0+IHtcclxuICAgIGxldCBzZXR0bGVkID0gZmFsc2VcclxuICAgIGNvbnN0IHNvY2tldCA9IG5ldC5jb25uZWN0KHsgaG9zdDogdGFyZ2V0Lmhvc3QsIHBvcnQ6IHRhcmdldC5wb3J0IH0pXHJcbiAgICAvKipcclxuICAgICAqIFx1NjUzNlx1NUMzRVx1RkYxQVx1NEZERFx1OEJDMVx1NTNFQSByZXNvbHZlIFx1NEUwMFx1NkIyMVx1RkYwQ1x1NUU3Nlx1OTUwMFx1NkJDMVx1NjNBMlx1NkQ0Qlx1NzUyOFx1NzY4NFx1OEZERVx1NjNBNVx1MzAwMlxyXG4gICAgICogQHBhcmFtIHZhbHVlIFx1N0VEM1x1Njc5Q1x1MzAwMlxyXG4gICAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICAgKi9cclxuICAgIGNvbnN0IGZpbmlzaCA9ICh2YWx1ZTogYm9vbGVhbik6IHZvaWQgPT4ge1xyXG4gICAgICBpZiAoc2V0dGxlZCkgcmV0dXJuXHJcbiAgICAgIHNldHRsZWQgPSB0cnVlXHJcbiAgICAgIHNvY2tldC5kZXN0cm95KClcclxuICAgICAgcmVzb2x2ZSh2YWx1ZSlcclxuICAgIH1cclxuICAgIHNvY2tldC5zZXRUaW1lb3V0KHRpbWVvdXRNcywgKCkgPT4gZmluaXNoKGZhbHNlKSlcclxuICAgIHNvY2tldC5vbmNlKCdjb25uZWN0JywgKCkgPT4gZmluaXNoKHRydWUpKVxyXG4gICAgc29ja2V0Lm9uY2UoJ2Vycm9yJywgKCkgPT4gZmluaXNoKGZhbHNlKSlcclxuICB9KVxyXG59XHJcblxyXG4vKipcclxuICogXHU3RjUxXHU1MTczXHU2NjJGXHU0RTBEXHU2NjJGXHU3NzFGXHU3Njg0XHU2RDNCXHU3NzQwXHVGRjA4XHU0RTBEXHU1M0VBXHU3NzBCXHU3QUVGXHU1M0UzXHVGRjBDXHU4MDBDXHU2NjJGXHU3NzFGXHU4MEZEXHU1NkRFXHU0RTAwXHU2QjIxIE9uZUJvdCBcdThCRjdcdTZDNDJcdUZGMDlcdTMwMDJcclxuICogXHU3NTI4XHU2NzY1XHU1MjI0XHU2NUFEXHUzMDBDXHU1REYyXHU3RUNGXHU2NzA5XHU0RTAwXHU0RTJBIFNub3dMdW1hIFx1NTcyOFx1OEREMVx1RkYwQ1x1NzZGNFx1NjNBNVx1NTkwRFx1NzUyOFx1MzAwRFx1MzAwMlxyXG4gKiBAcGFyYW0gZW5kcG9pbnQgXHU3RjUxXHU1MTczXHU1NzMwXHU1NzQwXHUzMDAyXHJcbiAqIEBwYXJhbSBvcHRpb25zLnRpbWVvdXRNcyBcdThEODVcdTY1RjZcdTMwMDJcclxuICogQHJldHVybnMgXHU2NjJGXHU1NDI2XHU1M0VGXHU3NTI4XHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgYXN5bmMgZnVuY3Rpb24gZ2F0ZXdheUhlYWx0aHkoZW5kcG9pbnQ6IE9uZUJvdEVuZHBvaW50LCBvcHRpb25zOiB7IHRpbWVvdXRNcz86IG51bWJlciB9ID0ge30pOiBQcm9taXNlPGJvb2xlYW4+IHtcclxuICBpZiAoIWVuZHBvaW50Lmh0dHBVcmwpIHJldHVybiBmYWxzZVxyXG4gIHRyeSB7XHJcbiAgICBjb25zdCBoZWFkZXJzOiBSZWNvcmQ8c3RyaW5nLCBzdHJpbmc+ID0geyAnY29udGVudC10eXBlJzogJ2FwcGxpY2F0aW9uL2pzb24nIH1cclxuICAgIGlmIChlbmRwb2ludC5odHRwVG9rZW4pIGhlYWRlcnMuYXV0aG9yaXphdGlvbiA9IGBCZWFyZXIgJHtlbmRwb2ludC5odHRwVG9rZW59YFxyXG4gICAgY29uc3QgcmVzcG9uc2UgPSBhd2FpdCBmZXRjaChgJHtlbmRwb2ludC5odHRwVXJsLnJlcGxhY2UoL1xcLyskLywgJycpfS9nZXRfbG9naW5faW5mb2AsIHtcclxuICAgICAgbWV0aG9kOiAnUE9TVCcsXHJcbiAgICAgIGhlYWRlcnMsXHJcbiAgICAgIGJvZHk6ICd7fScsXHJcbiAgICAgIHNpZ25hbDogQWJvcnRTaWduYWwudGltZW91dChvcHRpb25zLnRpbWVvdXRNcyA/PyAxNTAwKSxcclxuICAgIH0pXHJcbiAgICBjb25zdCBqc29uID0gKGF3YWl0IHJlc3BvbnNlLmpzb24oKS5jYXRjaCgoKSA9PiBudWxsKSkgYXMgeyBzdGF0dXM/OiBzdHJpbmc7IHJldGNvZGU/OiBudW1iZXIgfSB8IG51bGxcclxuICAgIHJldHVybiBCb29sZWFuKGpzb24gJiYgKGpzb24uc3RhdHVzID09PSAnb2snIHx8IGpzb24ucmV0Y29kZSA9PT0gMCkpXHJcbiAgfSBjYXRjaCB7XHJcbiAgICByZXR1cm4gZmFsc2VcclxuICB9XHJcbn1cclxuIiwgIi8vIEx1bWEgXHUwMEI3IFNub3dMdW1hIFx1OEZEQlx1N0EwQlx1N0JBMVx1NzQwNiArIFx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1NjNBNVx1NTE2NVx1MzAwMlxyXG4vL1xyXG4vLyBcdTI2QTAgU25vd0x1bWEgXHU3Njg0IEVVTEEgXHU3QjJDIDUuNCBcdTY3NjFcdUZGMUFcdTYyOEFcdTVCODNcdTMwMENcdTVFNzZcdTUxNjVcdTdCMkNcdTRFMDlcdTY1QjlcdTVCODlcdTg4QzVcdTUzMDVcdTYyMTZcdTkwMUFcdThGQzdcdTgxRUFcdTUyQThcdTUzMTZcdTgxMUFcdTY3MkNcdTkwRThcdTdGNzJcdTMwMERcdTk3MDBcdTg5ODFcdTRGNUNcdTgwMDVcdTRFNjZcdTk3NjJcdTYzODhcdTY3NDNcdTMwMDJcclxuLy8gICBcdTYyNDBcdTRFRTVcdThGRDlcdTkxQ0NcdTRFMERcdTRFMEJcdThGN0RcdTMwMDFcdTRFMERcdTg5RTNcdTUzOEJcdTMwMDFcdTRFMERcdTY2RkZcdTRFM0JcdTRFQkFcdTU0MENcdTYxMEZcdTUzNEZcdThCQUVcdTIwMTRcdTIwMTRcdTUzRUFcdTdCQTFcdTc0MDZcdTRFM0JcdTRFQkFcdTgxRUFcdTVERjFcdTg4QzVcdTU5N0RcdTMwMDFcdTVFNzZcdTU3MjhcdTVCODNcdTgxRUFcdTVERjFcdTc2ODRcdTc1NENcdTk3NjJcdTkxQ0NcdTU0MENcdTYxMEZcdThGQzdcdTUzNEZcdThCQUVcdTc2ODRcdTkwQTNcdTRFRkRcdTUyNkZcdTY3MkNcdTMwMDJcclxuLy8gXHUyNkEwIFx1NkMzOFx1OEZEQ1x1NEUwRFx1NUYwMCBob29rQXV0b0xvYWRcdUZGMUFcdTUzRUFcdTdFRDlcdTMwMENcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTYyNDBcdTU3MjhcdTc2ODRcdTkwQTNcdTRFMkEgUVEgXHU4RkRCXHU3QTBCXHUzMDBEXHU2MjRCXHU1MkE4XHU2M0E1XHU1MTY1XHVGRjBDXHU0RTNCXHU0RUJBXHU3Njg0XHU0RTNCXHU1M0Y3XHU3OEIwXHU5MEZEXHU0RTBEXHU3OEIwXHUzMDAyXHJcbi8vICAgXHU4QkE0XHU0RTBEXHU1MUZBXHU4RkRCXHU3QTBCXHU3NjdCXHU1RjU1XHU3Njg0XHU2NjJGXHU1NEVBXHU0RTJBXHU1M0Y3XHU2NUY2XHU1QjgxXHU1M0VGXHU0RTBEXHU2M0E1XHU1MTY1XHVGRjFBXHU5MDAwXHU1MUZBXHU3NjdCXHU1RjU1XHU3Njg0IFFRIFx1OEZEQlx1N0EwQlx1OEJBNFx1NEUwRFx1NTFGQVx1NTNGN1x1RkYwQ1x1NjNBNVx1OEZEQlx1NTNCQlx1NTNFQVx1NEYxQVx1NUY5N1x1NTIzMFx1NEUwMFx1NEUyQVx1OEZERVx1NEUwRFx1NEUwQVx1NzY4NCBob29rXHUzMDAyXHJcblxyXG5pbXBvcnQgeyBleGVjRmlsZSwgc3Bhd24gfSBmcm9tICdub2RlOmNoaWxkX3Byb2Nlc3MnXHJcbmltcG9ydCB0eXBlIHsgQ2hpbGRQcm9jZXNzIH0gZnJvbSAnbm9kZTpjaGlsZF9wcm9jZXNzJ1xyXG5pbXBvcnQgeyByYW5kb21CeXRlcyB9IGZyb20gJ25vZGU6Y3J5cHRvJ1xyXG5pbXBvcnQgeyBleGlzdHNTeW5jLCB1bmxpbmtTeW5jIH0gZnJvbSAnbm9kZTpmcydcclxuaW1wb3J0IHsgam9pbiB9IGZyb20gJ25vZGU6cGF0aCdcclxuXHJcbmltcG9ydCB0eXBlIHsgTG9nU2luayB9IGZyb20gJy4uLy4uL2NvcmUvbG9nZ2VyLmpzJ1xyXG5pbXBvcnQgdHlwZSB7IE9uZUJvdEVuZHBvaW50IH0gZnJvbSAnLi4vdHlwZXMuanMnXHJcbmltcG9ydCB7IGRldGVjdEluc3RhbGwsIGVuZHBvaW50SG9zdFBvcnQsIGdhdGV3YXlIZWFsdGh5LCBwb3J0T3BlbiB9IGZyb20gJy4vZGV0ZWN0LmpzJ1xyXG5pbXBvcnQgeyBjcmVhdGVTbm93THVtYVdlYlVpLCBTbm93THVtYVdlYlVpRXJyb3IgfSBmcm9tICcuL3dlYnVpLmpzJ1xyXG5pbXBvcnQgdHlwZSB7IFNub3dMdW1hUHJvY2VzcywgU25vd0x1bWFXZWJVaSB9IGZyb20gJy4vd2VidWkuanMnXHJcblxyXG4vKiogXHU1NDJGXHU1MkE4IC8gXHU2M0E1XHU1MTY1XHU3Njg0XHU3RUQzXHU2NzlDXHVGRjFBXHU3RUQ5XHU5NzYyXHU2NzdGXHU3Njg0XHU0RTAwXHU1M0U1XHU4QkREXHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgU25vd0x1bWFSZXN1bHQge1xyXG4gIC8qKiBcdTUyQThcdTRGNUNcdTY2MkZcdTU0MjZcdTYyMTBcdTUyOUZcdTMwMDIgKi9cclxuICBvazogYm9vbGVhblxyXG4gIC8qKiBcdTk3NjJcdTU0MTFcdTRFM0JcdTRFQkFcdTc2ODRcdThCRjRcdTY2MEVcdTMwMDIgKi9cclxuICBtZXNzYWdlOiBzdHJpbmdcclxufVxyXG5cclxuLyoqIFx1NEUwMFx1NkIyMVx1MzAwQ1x1NjNBNVx1NTE2NVx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1MzAwRFx1NzY4NFx1N0VEM1x1OEJCQVx1RkYwOFx1OTc2Mlx1Njc3Rlx1NUM1NVx1NzkzQVx1NjVGNlx1OTVGNFx1N0VCRlx1NzUyOFx1RkYwOVx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIEF0dGFjaFJlc3VsdCBleHRlbmRzIFNub3dMdW1hUmVzdWx0IHtcclxuICAvKiogXHU2QkVCXHU3OUQyXHU2NUY2XHU5NUY0XHU2MjMzXHUzMDAyICovXHJcbiAgYXQ6IG51bWJlclxyXG59XHJcblxyXG4vKiogXHU2MzExXHU5MDA5XHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU4RkRCXHU3QTBCXHU3Njg0XHU3RUQzXHU4QkJBXHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgQm90UHJvY2Vzc1BpY2sge1xyXG4gIC8qKiBcdTkwMDlcdTRFMkRcdTc2ODRcdThGREJcdTdBMEJcdUZGMUJudWxsID0gXHU2Q0ExXHU2Q0Q1XHU1Qjg5XHU1MTY4XHU1NzMwXHU5MDA5XHUzMDAyICovXHJcbiAgcHJvYzogU25vd0x1bWFQcm9jZXNzIHwgbnVsbFxyXG4gIC8qKiBcdTZDQTFcdTkwMDlcdTRFMkRcdTY1RjZcdTc2ODRcdTUzOUZcdTU2RTBcdUZGMDhcdTdFRDlcdTRFM0JcdTRFQkFcdTc3MEJcdUZGMDlcdTMwMDIgKi9cclxuICByZWFzb246IHN0cmluZ1xyXG59XHJcblxyXG4vKiogXHU3QkExXHU3NDA2IFNub3dMdW1hIFx1OTcwMFx1ODk4MVx1NzY4NFx1NTkxNlx1OTBFOFx1OEY5M1x1NTE2NVx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIFNub3dMdW1hTWFuYWdlck9wdGlvbnMge1xyXG4gIC8qKiBcdTRFM0JcdTRFQkFcdTU4NkJcdTc2ODQgU25vd0x1bWEgXHU3NkVFXHU1RjU1XHVGRjA4XHU3M0IwXHU1M0Q2XHVGRjFBXHU5NzYyXHU2NzdGXHU2NTM5XHU5MTREXHU3RjZFXHU1NDBFXHU0RTBEXHU3NTI4XHU5MUNEXHU1RUZBXHU3QkExXHU3NDA2XHU1NjY4XHVGRjA5XHUzMDAyICovXHJcbiAgZGlyOiAoKSA9PiBzdHJpbmdcclxuICAvKiogXHU2M0E3XHU1MjM2XHU1M0YwXHU3QUVGXHU1M0UzXHUzMDAyICovXHJcbiAgcG9ydDogKCkgPT4gbnVtYmVyXHJcbiAgLyoqIFx1NjNBN1x1NTIzNlx1NTNGMFx1NUJDNlx1NzgwMVx1MzAwMiAqL1xyXG4gIHBhc3N3b3JkOiAoKSA9PiBzdHJpbmdcclxuICAvKiogXHU0RkREXHU1QjU4XHVGRjA4XHU2MjE2XHU2NTM5XHU2Mzg5XHVGRjA5XHU2M0E3XHU1MjM2XHU1M0YwXHU1QkM2XHU3ODAxXHVGRjFCYXV0bz10cnVlIFx1ODg2OFx1NzkzQVx1NjYyRlx1NjNEMlx1NEVGNlx1ODFFQVx1NTJBOFx1NzUxRlx1NjIxMFx1NzY4NFx1MzAwMiAqL1xyXG4gIHNhdmVQYXNzd29yZDogKHB3OiBzdHJpbmcsIGF1dG86IGJvb2xlYW4pID0+IHZvaWRcclxuICAvKiogXHU2NzNBXHU1NjY4XHU0RUJBIFFRIFx1NTNGN1x1RkYwOFx1NTNFQVx1N0VEOVx1NUI4M1x1NjNBNVx1NTE2NVx1RkYwOVx1MzAwMiAqL1xyXG4gIGJvdFFROiAoKSA9PiBzdHJpbmdcclxuICAvKiogXHU1RjUzXHU1MjREXHU3NTFGXHU2NTQ4XHU3Njg0IE9uZUJvdCBcdTU3MzBcdTU3NDBcdUZGMDhcdTUyMjRcdTY1QURcdTMwMENcdTVERjJcdTdFQ0ZcdTY3MDlcdTVCOUVcdTRGOEJcdTU3MjhcdThERDFcdTMwMERcdTc1MjhcdUZGMDlcdTMwMDIgKi9cclxuICBlbmRwb2ludDogKCkgPT4gT25lQm90RW5kcG9pbnRcclxuICAvKiogXHU2NUU1XHU1RkQ3XHU1MUZBXHU1M0UzXHVGRjA4c25vd2x1bWEgXHU1MzNBXHU1N0RGXHVGRjA5XHUzMDAyICovXHJcbiAgbG9nOiBMb2dTaW5rXHJcbn1cclxuXHJcbi8qKiBcdTVCRjlcdTU5MTZcdTY2QjRcdTk3MzJcdTc2ODRcdTdCQTFcdTc0MDZcdTU2NjhcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBTbm93THVtYU1hbmFnZXIge1xyXG4gIC8qKiBcdTczQjBcdTU3MjhcdTY3MDlcdTZDQTFcdTY3MDlcdTU3MjhcdThGRDBcdTg4NENcdUZGMDhcdTYzQTdcdTUyMzZcdTUzRjBcdTgwRkRcdTU2REVcdThCRERcdUZGMENcdTYyMTZcdTdBRUZcdTUzRTNcdTU3MjhcdTc2RDFcdTU0MkNcdUZGMENcdTYyMTZcdTYzRDJcdTRFRjZcdTU0MkZcdTUyQThcdTc2ODRcdThGREJcdTdBMEJcdThGRDhcdTZEM0JcdTc3NDBcdUZGMDlcdTMwMDIgKi9cclxuICBydW5uaW5nKCk6IFByb21pc2U8Ym9vbGVhbj5cclxuICAvKiogXHU1NDJGXHU1MkE4XHU4QkY3XHU2QzQyXHU4RkQ4XHU2Q0ExXHU3RUQzXHU2NzVGXHVGRjA4XHU5NzYyXHU2NzdGXHU2MjhBXHU2MzA5XHU5NEFFXHU2NjNFXHU3OTNBXHU2MjEwXHUzMDBDXHU2QjYzXHU1NzI4XHU1NDJGXHU1MkE4XHUzMDBEXHVGRjA5XHUzMDAyICovXHJcbiAgaXNTdGFydGluZygpOiBib29sZWFuXHJcbiAgLyoqIFx1NTQyRlx1NTJBOFx1RkYwOFx1OEZERVx1NzBCOVx1NEU1Rlx1NTNFQVx1NEYxQSBzcGF3biBcdTRFMDBcdTZCMjFcdUZGMDlcdTMwMDIgKi9cclxuICBzdGFydCgpOiBQcm9taXNlPFNub3dMdW1hUmVzdWx0PlxyXG4gIC8qKiBcdThCRkIgUVEgXHU4RkRCXHU3QTBCXHU1MjE3XHU4ODY4XHVGRjA4XHU5NzYyXHU2NzdGXHUzMDBDXHU3NzBCXHU3NzBCXHU2NzA5XHU1NEVBXHU0RTlCIFFRIFx1OEZEQlx1N0EwQlx1MzAwRFx1RkYwOVx1MzAwMiAqL1xyXG4gIHByb2Nlc3NlcygpOiBQcm9taXNlPFNub3dMdW1hUHJvY2Vzc1tdPlxyXG4gIC8qKlxyXG4gICAqIFx1OEJBOSBTbm93THVtYSBcdTkxQ0RcdTY1QjBcdTYzQTJcdTZENEJcdTY3RDBcdTRFMkFcdThGREJcdTdBMEJcdTc2N0JcdTVGNTVcdTc2ODRcdThEMjZcdTUzRjdcdUZGMDhcdTVGM0FcdTUyMzZcdTRGNUNcdTVFOUZcdTVCODNcdTc2ODRcdThEMjZcdTUzRjdcdTdGMTNcdTVCNThcdUZGMDlcdTMwMDJcclxuICAgKiBAcGFyYW0gcGlkIFx1OEZEQlx1N0EwQlx1NTNGN1x1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjcwMFx1NjVCMFx1OEZEQlx1N0EwQlx1NEZFMVx1NjA2Rlx1RkYxQlx1NjNBN1x1NTIzNlx1NTNGMFx1NkNBMVx1N0VEOVx1NTZERVx1Njc2NVx1NjVGNlx1NjYyRiBudWxsXHUzMDAyXHJcbiAgICovXHJcbiAgcmVmcmVzaFByb2Nlc3MocGlkOiBudW1iZXIpOiBQcm9taXNlPFNub3dMdW1hUHJvY2VzcyB8IG51bGw+XHJcbiAgLyoqIFx1NTNFQVx1N0VEOVx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1NjNBNVx1NTE2NVx1RkYxQlx1NTIyQlx1NzY4NFx1NTNGN1x1NEUwRFx1NzhCMFx1MzAwMlx1NEYyMCBwaWQgXHU2NUY2XHU1M0VBXHU2M0E1XHU1MTY1XHU4RkQ5XHU0RTAwXHU0RTJBXHU4RkRCXHU3QTBCXHVGRjA4XHU1NDExXHU1QkZDXHU5MDEwXHU4ODRDXHU2M0E1XHU1MTY1XHU3NTI4XHVGRjA5XHUzMDAyICovXHJcbiAgYXR0YWNoQm90KHBpZD86IG51bWJlcik6IFByb21pc2U8QXR0YWNoUmVzdWx0PlxyXG4gIC8qKiBcdTY0QTRcdTk1MDBcdTY3MDBcdThGRDFcdTRFMDBcdTZCMjFcdUZGMDhcdTYyMTZcdTYzMDdcdTVCOUEgcGlkXHVGRjA5XHU3Njg0XHU2M0E1XHU1MTY1XHUzMDAyICovXHJcbiAgdW5sb2FkTGFzdChwaWQ/OiBudW1iZXIpOiBQcm9taXNlPFNub3dMdW1hUmVzdWx0PlxyXG4gIC8qKlxyXG4gICAqIFx1NTQwRVx1NTNGMFx1NUJGOVx1OEQyNlx1RkYwOFx1NzUzMSAvc3RhdHVzIFx1OEY2RVx1OEJFMlx1OUE3MVx1NTJBOFx1RkYwOVx1RkYxQVx1OEJBOVx1MzAwQ1FRIFx1NURGMlx1NjNBNVx1NTE2NVx1MzAwRFx1OERERlx1NEUwQVx1NzcxRlx1NUI5RVx1NzJCNlx1NjAwMVx1MzAwMlxyXG4gICAqIFNub3dMdW1hIFx1NkNBMVx1NTcyOFx1OEREMVx1NjVGNlx1NkNFOFx1NTE2NVx1OTY4Rlx1NEU0Qlx1NkQ4OFx1NTkzMVx1RkYwQ1x1NEY1Q1x1NUU5Rlx1NjVFN1x1N0VEM1x1OEJCQVx1RkYxQlx1NTcyOFx1OEREMVx1NEUxNFx1NjI0Qlx1OTFDQ1x1NjcwOVx1NjcwOVx1NjU0OFx1NzY3Qlx1NUY1NSB0b2tlbiBcdTY1RjZcdTY4MzhcdTVCRjlcdThGREJcdTdBMEJcdTUyMTdcdTg4NjhcdUZGMUFcclxuICAgKiBcdTUzRUFcdTYyOEFcdTMwMENcdThEMjZcdTUzRjdcdTc4NkVcdThCQTRcdTY2MkZcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTMwMERcdTc2ODRcdThGREJcdTdBMEJcdTdCOTdcdTRGNUNcdTVERjJcdTYzQTVcdTUxNjVcdUZGMUJcdThCQTRcdTUxRkFcdTY3NjVcdTRFMERcdTY2MkZcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTc2ODRcdTdBQ0JcdTUyM0JcdTY0QTRcdTk1MDBcdTZDRThcdTUxNjVcdUZGMUJcclxuICAgKiBcdThCQTRcdTRFMERcdTUxRkFcdTUzRjdcdTc2ODRcdTdFRERcdTRFMERcdTUzNDdcdTdFQTdcdTYyMTBcdTVERjJcdTYzQTVcdTUxNjVcdTMwMDJcclxuICAgKiBcdTdFRERcdTRFMERcdTg5RTZcdTUzRDFcdTc2N0JcdTVGNTVcdUZGMUFcdTZDQTEgdG9rZW4gXHU2NUY2XHU1M0VBXHU2MzA5XHU4RkQwXHU4ODRDXHU3MkI2XHU2MDAxXHU1QkY5XHU4RDI2XHUzMDAyXHJcbiAgICogQHBhcmFtIHJ1bm5pbmcgXHU1RjUzXHU1MjREXHU2M0EyXHU2RDRCXHU1MjMwXHU3Njg0IFNub3dMdW1hIFx1OEZEMFx1ODg0Q1x1NzJCNlx1NjAwMVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAqL1xyXG4gIHJlY29uY2lsZUF0dGFjaChydW5uaW5nOiBib29sZWFuKTogUHJvbWlzZTx2b2lkPlxyXG4gIC8qKiBcdThGREVcdTRFMEFcdTRFNEJcdTU0MEVcdTY4MzhcdTVCRjlcdTc2N0JcdTVGNTVcdTc2ODRcdTUzRjdcdUZGMUFcdTRFMERcdTY2MkZcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTVDMzFcdTY0QTRcdTk1MDBcdTkwQTNcdTZCMjFcdTYzQTVcdTUxNjVcdTMwMDIgKi9cclxuICBjb25maXJtTG9naW4odWluOiBzdHJpbmcpOiBQcm9taXNlPGJvb2xlYW4+XHJcbiAgLyoqIFx1NjcwMFx1OEZEMVx1NEUwMFx1NkIyMVx1NURGMlx1NzdFNVx1NzY4NFx1NjNBN1x1NTIzNlx1NTNGMFx1NzY3Qlx1NUY1NVx1N0VEM1x1OEJCQVx1RkYwOFx1NTNFQVx1OEJGQlx1N0YxM1x1NUI1OFx1RkYwQ1x1NEUwRFx1NEYxQVx1ODlFNlx1NTNEMVx1NzY3Qlx1NUY1NVx1RkYwOVx1MzAwMiAqL1xyXG4gIGxvZ2luU3RhdGUoKTogeyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nOyBjb2RlOiBzdHJpbmcgfVxyXG4gIC8qKiBcdTczQjBcdTU3MjhcdTVCNThcdTc2ODRcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQzZcdTc4MDFcdUZGMDhcdTk3NjJcdTY3N0ZcdTMwMENcdTY2M0VcdTc5M0FcdTVCQzZcdTc4MDFcdTMwMERcdTc1MjhcdUZGMENcdTUzRUFcdTU3MjhcdTY3MkNcdTY3M0FcdTk3NjJcdTY3N0ZcdTkxQ0NcdTc3MEJcdTVGOTdcdTUyMzBcdUZGMDlcdTMwMDIgKi9cclxuICBwYXNzd29yZCgpOiBzdHJpbmdcclxuICAvKiogXHU5MUNEXHU3RjZFXHU2M0E3XHU1MjM2XHU1M0YwXHU1QkM2XHU3ODAxXHVGRjFBXHU1MDVDXHU2Mzg5IFNub3dMdW1hIFx1MjE5MiBcdTUyMjBcdTY1RTdcdTUxRURcdTYzNkUgXHUyMTkyIFx1NzUyOFx1NjVCMFx1NUJDNlx1NzgwMVx1OTFDRFx1NTQyRlx1MzAwMiAqL1xyXG4gIHJlc2V0UGFzc3dvcmQoKTogUHJvbWlzZTxTbm93THVtYVJlc3VsdD5cclxuICAvKiogXHU2M0QyXHU0RUY2XHU1Mzc4XHU4RjdEXHU2NUY2XHU4QzAzXHU3NTI4XHVGRjFBXHU1M0VBXHU1MTczXHU2Mzg5XHU4MUVBXHU1REYxXHU1NDJGXHU1MkE4XHU3Njg0XHU5MEEzXHU0RTJBXHU4RkRCXHU3QTBCXHUzMDAyICovXHJcbiAgZGlzcG9zZSgpOiB2b2lkXHJcbiAgLyoqIFx1NjNEMlx1NEVGNlx1NTQyRlx1NTJBOFx1NzY4NFx1OTBBM1x1NEUyQSBTbm93THVtYSBcdThGREJcdTdBMEJcdUZGMDhcdTk3NjJcdTY3N0ZcdTYzNkVcdTZCNjRcdTUxQjNcdTVCOUFcdTg5ODFcdTRFMERcdTg5ODFcdTY2M0VcdTc5M0FcdTMwMENcdTUwNUNcdTZCNjJcdTMwMERcdUZGMDlcdTMwMDIgKi9cclxuICByZWFkb25seSBvd25zUHJvY2VzczogYm9vbGVhblxyXG4gIC8qKiBcdTY3MDBcdThGRDFcdTRFMDBcdTZCMjFcdTYzQTVcdTUxNjVcdTc2ODRcdTdFRDNcdThCQkFcdTMwMDIgKi9cclxuICByZWFkb25seSBsYXN0QXR0YWNoOiBBdHRhY2hSZXN1bHRcclxuICAvKiogXHU2NzAwXHU4RkQxXHU0RTAwXHU2QjIxXHU0RUNFXHU4RkRCXHU3QTBCXHU1MjE3XHU4ODY4XHU5MUNDXHU4QkE0XHU1MjMwXHU3Njg0XHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU2NjM1XHU3OUYwXHVGRjA4XHU4RkQ4XHU2Q0ExXHU4QkE0XHU1MjMwXHU1QzMxXHU2NjJGXHU3QTdBXHU0RTMyXHVGRjA5XHUzMDAyICovXHJcbiAgcmVhZG9ubHkgYm90Tmlja25hbWU6IHN0cmluZ1xyXG4gIC8qKiBcdTYzQTdcdTUyMzZcdTUzRjBcdTU3MzBcdTU3NDBcdUZGMDhcdTk3NjJcdTY3N0ZcdTMwMENcdTYyNTNcdTVGMDBcdTYzQTdcdTUyMzZcdTUzRjBcdTMwMERcdTc1MjhcdUZGMDlcdTMwMDIgKi9cclxuICByZWFkb25seSB3ZWJ1aVVybDogc3RyaW5nXHJcbn1cclxuXHJcbi8qKiBcdTdCNDlcdTYzQTdcdTUyMzZcdTUzRjBcdThENzdcdTY3NjVcdTc2ODRcdTY3MDBcdTk1N0ZcdTY1RjZcdTk1RjRcdTRFMEVcdThGNkVcdThCRTJcdTk1RjRcdTk2OTRcdUZGMDhcdTZCRUJcdTc5RDJcdUZGMDlcdTMwMDIgKi9cclxuY29uc3QgU1RBUlRfVElNRU9VVCA9IDIwMDAwXHJcbmNvbnN0IFNUQVJUX0lOVEVSVkFMID0gNTAwXHJcblxyXG4vKiogXHU2M0E1XHU1MTY1XHU3MkI2XHU2MDAxXHU1QkY5XHU4RDI2XHVGRjFBXHU4RkRCXHU3QTBCXHU1MjE3XHU4ODY4XHU2ODM4XHU1QkY5XHU3Njg0XHU2NzAwXHU1QzBGXHU5NUY0XHU5Njk0XHVGRjA4L3N0YXR1cyBcdTRFMjRcdTc5RDJcdTRFMDBcdThGNkVcdUZGMENcdTUyMkJcdTZCQ0ZcdThGNkVcdTkwRkRcdTYyNTNcdTYyNzBcdTYzQTdcdTUyMzZcdTUzRjBcdUZGMDlcdTMwMDIgKi9cclxuY29uc3QgUkVDT05DSUxFX0lOVEVSVkFMID0gNTAwMFxyXG4vKiogXHU2M0E1XHU1MTY1XHU3MkI2XHU2MDAxXHU1QkY5XHU4RDI2XHVGRjFBXHU1MjFBXHU2M0E1XHU1MTY1XHU2MjEwXHU1MjlGXHU3Njg0XHU1QkJEXHU5NjUwXHU2NzFGXHVGRjA4XHU2QkVCXHU3OUQyXHVGRjA5XHVGRjBDaG9vayBcdThGREVcdTYzQTVcdThGRDhcdTZDQTFcdTVFRkFcdTU5N0RcdTc2ODRcdThGRDlcdTUxRTBcdTc5RDJcdTUxODVcdTUzRUFcdTg4NjVcdTRFMERcdTRGNUNcdTVFOUZcdTMwMDIgKi9cclxuY29uc3QgUkVDT05DSUxFX0dSQUNFID0gMTUwMDBcclxuXHJcbi8qKiBcdThGNkNcdTUzRDEgU25vd0x1bWEgXHU4RjkzXHU1MUZBXHU2NUY2XHU0RkREXHU3NTU5XHU3Njg0XHU4ODRDXHVGRjFBXHU1NDRBXHU4QjY2L1x1OTUxOVx1OEJFRlx1MzAwMVx1NjNBNVx1NTE2NVx1NkQ0MVx1N0EwQlx1RkYwOEhvb2tcdUZGMDlcdTMwMDFPbmVCb3QgXHU3MkI2XHU2MDAxXHU0RTBFXHU1NDJGXHU1MkE4XHU2ODA3XHU4QkIwXHUzMDAyICovXHJcbmNvbnN0IFJFTEFZX0tFRVAgPSAvXFxiKD86V0FSTnxFUlJPUnxGQVRBTClcXGJ8XFxbSG9va1xcXXxcXFtPbmVCb3RbLlxcXV18U25vd0x1bWEgc3RhcnRpbmcvXHJcbi8qKiBcdTdGQTRcdTYyMTBcdTU0NThcdTk4ODRcdTcwRURcdTUzRUFcdTU3MjhcdTU5MzFcdThEMjVcdTY1RjZcdTRGRERcdTc1NTlcdUZGMUFmYWlsZWQ9MCBcdTY2MkZcdTRGOEJcdTg4NENcdTdFREZcdThCQTFcdUZGMENcdTZDQTFcdTY3MDlcdTYzOTJcdTk2OUNcdTRFRjdcdTUwM0NcdTMwMDIgKi9cclxuY29uc3QgUkVMQVlfV0FSTVVQX0ZBSUxFRCA9IC9tZW1iZXIgd2FybXVwIGNvbXBsZXRlZC4qZmFpbGVkPVsxLTldL1xyXG5cclxuLyoqXHJcbiAqIFx1N0I0OVx1NEUwMFx1NEUwQlx1MzAwMlxyXG4gKiBAcGFyYW0gbXMgXHU2QkVCXHU3OUQyXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NTIzMFx1NzBCOVx1NTQwRSByZXNvbHZlXHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiBzbGVlcChtczogbnVtYmVyKTogUHJvbWlzZTx2b2lkPiB7XHJcbiAgcmV0dXJuIG5ldyBQcm9taXNlKChyZXNvbHZlKSA9PiB7XHJcbiAgICBzZXRUaW1lb3V0KHJlc29sdmUsIG1zKVxyXG4gIH0pXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBTbm93THVtYSBcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQzZcdTc4MDFcdTc2ODRcdTVGM0FcdTVFQTZcdTg5ODFcdTZDNDJcdUZGMDhcdTU0OENcdTVCODNcdTgxRUFcdTVERjFcdTc2ODRcdTg5QzRcdTUyMTlcdTRFMDBcdTgxRjRcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIHB3IFx1NUY4NVx1NjhDMFx1NjdFNVx1NzY4NFx1NUJDNlx1NzgwMVx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTZDQTFcdTZFRTFcdThEQjNcdTc2ODRcdTkwQTNcdTUxRTBcdTY3NjFcdUZGMUJcdTdBN0FcdTY1NzBcdTdFQzQgPSBcdTU0MDhcdTY4M0NcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBwYXNzd29yZFByb2JsZW1zKHB3OiBzdHJpbmcpOiBzdHJpbmdbXSB7XHJcbiAgY29uc3QgdGV4dCA9IFN0cmluZyhwdyB8fCAnJylcclxuICBjb25zdCBydWxlczogQXJyYXk8W2Jvb2xlYW4sIHN0cmluZ10+ID0gW1xyXG4gICAgW3RleHQubGVuZ3RoID49IDEwLCAnXHU4MUYzXHU1QzExIDEwIFx1NEY0RCddLFxyXG4gICAgWy9bYS16XS8udGVzdCh0ZXh0KSwgJ1x1ODk4MVx1NjcwOVx1NUMwRlx1NTE5OVx1NUI1N1x1NkJDRCddLFxyXG4gICAgWy9bQS1aXS8udGVzdCh0ZXh0KSwgJ1x1ODk4MVx1NjcwOVx1NTkyN1x1NTE5OVx1NUI1N1x1NkJDRCddLFxyXG4gICAgWy9bXkEtWmEtejAtOVxcc10vLnRlc3QodGV4dCksICdcdTg5ODFcdTY3MDlcdTdCMjZcdTUzRjdcdUZGMDhcdTZCRDRcdTU5ODIgISBAICNcdUZGMDknXSxcclxuICAgIFshL1xccy8udGVzdCh0ZXh0KSwgJ1x1NEUwRFx1ODBGRFx1NjcwOVx1N0E3QVx1NjgzQyddLFxyXG4gIF1cclxuICByZXR1cm4gcnVsZXMuZmlsdGVyKChbb2tdKSA9PiAhb2spLm1hcCgoWywgd2h5XSkgPT4gd2h5KVxyXG59XHJcblxyXG4vKipcclxuICogXHU3NTFGXHU2MjEwXHU2RUUxXHU4REIzIFNub3dMdW1hIFx1ODlDNFx1NTIxOVx1NzY4NFx1NUYzQVx1NUJDNlx1NzgwMVx1RkYxQVx1MjI2NTEwIFx1NEY0RFx1MzAwMVx1NjcwOVx1NTkyN1x1NUMwRlx1NTE5OVx1NTQ4Q1x1N0IyNlx1NTNGN1x1MzAwMVx1NjVFMFx1N0E3QVx1NjgzQ1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTVCQzZcdTc4MDFcdUZGMDhcdTRFMERcdTg5ODFcdTUxOTlcdThGREJcdTY1RTVcdTVGRDdcdUZGMDlcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBnZW5lcmF0ZVBhc3N3b3JkKCk6IHN0cmluZyB7XHJcbiAgY29uc3QgYm9keSA9IHJhbmRvbUJ5dGVzKDE4KS50b1N0cmluZygnYmFzZTY0dXJsJykucmVwbGFjZSgvWy1fXS9nLCAnJylcclxuICByZXR1cm4gYEFiJHtib2R5LnNsaWNlKDAsIDE2KX0jOSFgXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTUzRUFcdTYzMTFcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTYyNDBcdTU3MjhcdTc2ODRcdTkwQTNcdTRFMkEgUVEgXHU4RkRCXHU3QTBCXHUzMDAyXHU4QkM2XHU1MjJCXHU0RTBEXHU1MUZBXHU2NzY1XHU1QzMxXHU4RkQ0XHU1NkRFIG51bGxcdUZGMDhcdTVCODFcdTUzRUZcdTRFMERcdTYzQTVcdTUxNjVcdUZGMDlcdTMwMDJcclxuICpcclxuICogXHU4QkE0XHU0RTBEXHU1MUZBXHU1M0Y3XHU3Njg0XHU4RkRCXHU3QTBCXHU0RTBEXHU2M0E1XHU1MTY1XHVGRjFBUVEgXHU5MDAwXHU1MUZBXHU3NjdCXHU1RjU1XHU1NDBFXHU4RkRCXHU3QTBCXHU4RkQ4XHU1NzI4XHVGRjBDXHU0RjQ2IFNub3dMdW1hIFx1OEJBNFx1NEUwRFx1NTFGQVx1NUI4M1x1NzY3Qlx1NUY1NVx1NzY4NFx1NjYyRlx1NTRFQVx1NEUyQVx1NTNGN1x1RkYwQ1xyXG4gKiBcdTYzQTVcdThGREJcdTUzQkJcdTUzRUFcdTRGMUFcdTVGOTdcdTUyMzBcdTRFMDBcdTRFMkFcdThGREVcdTRFMERcdTRFMEFcdTc2ODQgaG9va1x1RkYwQ1x1OEZEOFx1NEYxQVx1NjI4QVx1MzAwQ1x1NkNBMVx1NjNBNVx1NEUwQVx1MzAwRFx1OTUxOVx1NjJBNVx1NjIxMFx1MzAwQ1x1NURGMlx1NjNBNVx1NTE2NVx1MzAwRFx1MzAwMlxyXG4gKiBcdTVERjJcdTdFQ0ZcdThCQTRcdTUxRkFcdTY2MkZcdTUyMkJcdTc2ODRcdTUzRjdcdTc2ODRcdThGREJcdTdBMEJcdTZDMzhcdThGRENcdTRFMERcdTc4QjBcdTMwMDJcclxuICogQHBhcmFtIGxpc3QgXHU2M0E3XHU1MjM2XHU1M0YwXHU3RUQ5XHU3Njg0XHU4RkRCXHU3QTBCXHU1MjE3XHU4ODY4XHUzMDAyXHJcbiAqIEBwYXJhbSBib3RVaW4gXHU2NzNBXHU1NjY4XHU0RUJBIFFRIFx1NTNGN1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTkwMDlcdTRFMkRcdTc2ODRcdThGREJcdTdBMEJcdTRFMEVcdThCRjRcdTY2MEVcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBwaWNrQm90UHJvY2VzcyhsaXN0OiByZWFkb25seSBTbm93THVtYVByb2Nlc3NbXSwgYm90VWluOiBzdHJpbmcpOiBCb3RQcm9jZXNzUGljayB7XHJcbiAgY29uc3QgYm90ID0gU3RyaW5nKGJvdFVpbiB8fCAnJykudHJpbSgpXHJcbiAgY29uc3QgYWxsID0gWy4uLmxpc3RdXHJcbiAgY29uc3QgbWluZSA9IGFsbC5maWx0ZXIoKGl0ZW0pID0+IGl0ZW0udWluID09PSBib3QpXHJcbiAgaWYgKG1pbmUubGVuZ3RoID4gMSkgcmV0dXJuIHsgcHJvYzogbnVsbCwgcmVhc29uOiAnXHU2NzA5XHU1OTFBXHU0RTJBXHU4RkRCXHU3QTBCXHU1OEYwXHU3OUYwXHU2NjJGXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHVGRjBDXHU0RTNBXHU1Qjg5XHU1MTY4XHU4RDc3XHU4OUMxXHU0RTBEXHU2M0E1XHU1MTY1JyB9XHJcbiAgY29uc3Qgb25seSA9IG1pbmVbMF1cclxuICBpZiAob25seSkgcmV0dXJuIHsgcHJvYzogb25seSwgcmVhc29uOiAnJyB9XHJcbiAgY29uc3QgdW5rbm93biA9IGFsbC5maWx0ZXIoKGl0ZW0pID0+ICFpdGVtLnVpbilcclxuICBpZiAodW5rbm93bi5sZW5ndGggPiAxKSB7XHJcbiAgICByZXR1cm4ge1xyXG4gICAgICBwcm9jOiBudWxsLFxyXG4gICAgICByZWFzb246XHJcbiAgICAgICAgJ1Nub3dMdW1hIFx1OEJBNFx1NEUwRFx1NTFGQVx1OEZEOVx1NTFFMFx1NEUyQSBRUSBcdThGREJcdTdBMEJcdTc2N0JcdTVGNTVcdTc2ODRcdTY2MkZcdTU0RUFcdTRFMkFcdTUzRjdcdUZGMENcdTRFM0FcdTVCODlcdTUxNjhcdThENzdcdTg5QzFcdTRFMERcdTYzQTVcdTUxNjVcdTMwMDJcdTUzRUFcdTVGMDBcdTc3NDBcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTkwQTNcdTRFMkEgUVEgXHU1MThEXHU3MEI5XHU0RTAwXHU2QjIxXHUzMDBDXHU2M0E1XHU1MTY1XHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHUzMDBEJyxcclxuICAgIH1cclxuICB9XHJcbiAgY29uc3QgbG9uZSA9IHVua25vd25bMF1cclxuICBpZiAobG9uZSkge1xyXG4gICAgcmV0dXJuIHtcclxuICAgICAgcHJvYzogbnVsbCxcclxuICAgICAgcmVhc29uOiBgJHtsb25lLnBpZH0gXHU4RkRCXHU3QTBCXHU3Njg0IFFRIFx1NjcyQVx1NzY3Qlx1NUY1NVx1RkYwQ1x1OEJGN1x1NTE0OFx1NzY3Qlx1NUY1NSAke2JvdH0gXHU3Njg0IFFRIFx1NUJBMlx1NjIzN1x1N0FFRmAsXHJcbiAgICB9XHJcbiAgfVxyXG4gIHJldHVybiB7IHByb2M6IG51bGwsIHJlYXNvbjogYFx1NkNBMVx1NjcwOVx1NjI1M1x1NUYwMCAke2JvdH0gXHU3Njg0IFFRIFx1NUJBMlx1NjIzN1x1N0FFRmAgfVxyXG59XHJcblxyXG4vKipcclxuICogXHU2MjhBXHUzMDBDXHU4QkZCIFFRIFx1OEZEQlx1N0EwQlx1NTIxN1x1ODg2OFx1NTkzMVx1OEQyNVx1MzAwRFx1NzY4NFx1OTUxOVx1OEJFRlx1N0ZGQlx1NjIxMFx1NEUzQlx1NEVCQVx1ODBGRFx1NjRDRFx1NEY1Q1x1NzY4NFx1OEJERFx1RkYxQVxyXG4gKiBcdTVCQzZcdTc4MDFcdTVCRjlcdTRFMERcdTRFMEFcdUZGMDh1bmF1dGhvcml6ZWRcdUZGMDlcdTY1RjZcdUZGMENcdTVGMTVcdTVCRkNcdTRFM0JcdTRFQkFcdTUzQkJcdTk3NjJcdTY3N0ZcdTcwQjlcdTMwMENcdTkxQ0RcdTdGNkVcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQzZcdTc4MDFcdTMwMERcdUZGMENcdTgwMENcdTRFMERcdTY2MkZcdTUzRUFcdTc1MjlcdTRFMDBcdTUzRTVcdTMwMENcdTVCQzZcdTc4MDFcdTk1MTlcdThCRUZcdTMwMERcdTMwMDJcclxuICogQHBhcmFtIGVycm9yIFx1NjM1NVx1ODNCN1x1NTIzMFx1NzY4NFx1OTUxOVx1OEJFRlx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTdFRDlcdTRFM0JcdTRFQkFcdTc3MEJcdTc2ODRcdThCRjRcdTY2MEVcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBkZXNjcmliZVByb2Nlc3NMaXN0RXJyb3IoZXJyb3I6IHVua25vd24pOiBzdHJpbmcge1xyXG4gIGNvbnN0IG1lc3NhZ2UgPSAoZXJyb3IgYXMgRXJyb3IpLm1lc3NhZ2VcclxuICBpZiAoZXJyb3IgaW5zdGFuY2VvZiBTbm93THVtYVdlYlVpRXJyb3IgJiYgZXJyb3IuY29kZSA9PT0gJ3VuYXV0aG9yaXplZCcpIHtcclxuICAgIHJldHVybiBgJHttZXNzYWdlfVx1RkYxQVx1NjNEMlx1NEVGNlx1NEZERFx1NUI1OFx1NzY4NFx1NUJDNlx1NzgwMVx1NTQ4Q1x1NUY1M1x1NTI0RFx1NTQyRlx1NTJBOFx1NzY4NCBTbm93THVtYSBcdTc2ODRcdTVCQzZcdTc4MDFcdTRFMERcdTRFMDBcdTgxRjRcdUZGMENcdThCRjdcdTcwQjlcdTUxRkJcdTMwMENcdTkxQ0RcdTdGNkVcdTVCQzZcdTc4MDFcdTMwMERgXHJcbiAgfVxyXG4gIHJldHVybiBtZXNzYWdlXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTUyMUJcdTVFRkEgU25vd0x1bWEgXHU3QkExXHU3NDA2XHU1NjY4XHUzMDAyXHJcbiAqIEBwYXJhbSBvcHRpb25zIFx1ODlDMSBTbm93THVtYU1hbmFnZXJPcHRpb25zXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1N0JBMVx1NzQwNlx1NTY2OFx1NUI5RVx1NEY4Qlx1RkYwOFx1OEZEQlx1N0EwQlx1NTNFNVx1NjdDNFx1NTQ4Q1x1NjNBN1x1NTIzNlx1NTNGMCB0b2tlbiBcdTkwRkRcdTVDMDFcdTg4QzVcdTU3MjhcdTk1RURcdTUzMDVcdTkxQ0NcdUZGMDlcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBjcmVhdGVTbm93THVtYU1hbmFnZXIob3B0aW9uczogU25vd0x1bWFNYW5hZ2VyT3B0aW9ucyk6IFNub3dMdW1hTWFuYWdlciB7XHJcbiAgY29uc3QgeyBkaXIsIHBvcnQsIGJvdFFRLCBlbmRwb2ludCwgbG9nIH0gPSBvcHRpb25zXHJcbiAgY29uc3Qgd2VidWk6IFNub3dMdW1hV2ViVWkgPSBjcmVhdGVTbm93THVtYVdlYlVpKHsgcG9ydCwgcGFzc3dvcmQ6IG9wdGlvbnMucGFzc3dvcmQgfSlcclxuICAvKiogXHU2M0QyXHU0RUY2XHU4MUVBXHU1REYxXHU1NDJGXHU1MkE4XHU3Njg0XHU4RkRCXHU3QTBCXHVGRjFCbnVsbCA9IFx1NEUwRFx1NjYyRlx1NjIxMVx1NEVFQ1x1NTQyRlx1NTJBOFx1NzY4NFx1RkYwQ1x1NjIxNlx1ODAwNVx1NURGMlx1N0VDRlx1OTAwMFx1NTFGQVx1NEU4Nlx1MzAwMiAqL1xyXG4gIGxldCBjaGlsZDogQ2hpbGRQcm9jZXNzIHwgbnVsbCA9IG51bGxcclxuICAvKiogXHU2QjYzXHU1NzI4XHU1NDJGXHU1MkE4XHU0RTJEXHU3Njg0XHU5MEEzXHU0RTAwXHU2QjIxXHU4QzAzXHU3NTI4XHVGRjA4XHU4RkRFXHU3MEI5XHU2MzA5XHU5NEFFXHU2NUY2XHU1OTBEXHU3NTI4XHU1QjgzXHVGRjBDXHU0RTBEXHU5MUNEXHU1OTBEIHNwYXduXHVGRjA5XHUzMDAyICovXHJcbiAgbGV0IHBlbmRpbmc6IFByb21pc2U8U25vd0x1bWFSZXN1bHQ+IHwgbnVsbCA9IG51bGxcclxuICAvKiogXHU2NzAwXHU4RkQxXHU0RTAwXHU2QjIxXHU2M0E1XHU1MTY1XHU3Njg0XHU3RUQzXHU4QkJBXHUzMDAyICovXHJcbiAgbGV0IGxhc3RBdHRhY2g6IEF0dGFjaFJlc3VsdCA9IHsgYXQ6IDAsIG9rOiBmYWxzZSwgbWVzc2FnZTogJycgfVxyXG4gIC8qKiBcdThCQTRcdTRFMERcdTUxRkFcdTUzRjdcdTMwMDFcdTk3NjBcdTRFOEJcdTU0MEVcdTY4MzhcdTVCRjlcdTYyNERcdTYzQTVcdTUxNjVcdTc2ODRcdThGREJcdTdBMEJcdUZGMDhcdTVGNTNcdTUyNERcdTYzQTVcdTUxNjVcdTZENDFcdTdBMEJcdTRFMERcdTRGMUFcdTRFQTdcdTc1MUZcdUZGMENcdTc1NTlcdTdFRDkgT25lQm90IFx1OEZERVx1NjNBNVx1NUM0Mlx1NjNBNVx1NEUwQVx1NTQwRVx1NzY4NFx1NjgzOFx1NUJGOVx1RkYwOVx1MzAwMiAqL1xyXG4gIGxldCBwZW5kaW5nVmVyaWZ5OiBudW1iZXIgfCBudWxsID0gbnVsbFxyXG4gIC8qKiBcdTY3MkNcdTZCMjFcdTc1MzFcdTYyMTFcdTRFRUNcdTYzQTVcdTUxNjVcdTc2ODRcdTkwQTNcdTRFMkFcdThGREJcdTdBMEJcdTUzRjdcdUZGMDhcdTUyMDdcdTYzNjJcdTUyQTlcdTc0MDZcdTUzRjdcdTMwMDFcdTY0QTRcdTk1MDBcdTYzQTVcdTUxNjVcdTY1RjZcdTc1MjhcdUZGMDlcdTMwMDIgKi9cclxuICBsZXQgbGFzdEluamVjdGVkUGlkOiBudW1iZXIgfCBudWxsID0gbnVsbFxyXG4gIC8qKiBcdTdGMTNcdTVCNThcdTkxQ0NcdTc2ODRcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTY2MzVcdTc5RjBcdUZGMDgvc3RhdHVzIFx1NjYyRlx1NTQwQ1x1NkI2NVx1NjJGQ1x1NzY4NFx1RkYwQ1x1NTNFQVx1ODBGRFx1OEJGQlx1N0YxM1x1NUI1OFx1RkYwOVx1MzAwMiAqL1xyXG4gIGxldCBib3ROaWNrbmFtZSA9ICcnXHJcbiAgLyoqIFx1OEZEOVx1NEUyQVx1NjYzNVx1NzlGMFx1NUJGOVx1NUU5NFx1NzY4NFx1NjYyRlx1NTRFQVx1NEUyQVx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1RkYxQlx1NjM2Mlx1NEU4Nlx1NTNGN1x1NUMzMVx1NEY1Q1x1NUU5Rlx1NjVFN1x1NjYzNVx1NzlGMFx1MzAwMiAqL1xyXG4gIGxldCBib3ROaWNrbmFtZUZvciA9ICcnXHJcbiAgLyoqIFx1NEUwQVx1NEUwMFx1NkIyMVx1NjgzOFx1NUJGOVx1OEZEQlx1N0EwQlx1NTIxN1x1ODg2OFx1NzY4NFx1NjVGNlx1OTVGNFx1RkYwOFx1NUJGOVx1OEQyNlx1ODI4Mlx1NkQ0MVx1NzUyOFx1RkYwOVx1MzAwMiAqL1xyXG4gIGxldCBsYXN0UmVjb25jaWxlQXQgPSAwXHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NEVDRVx1OEZEQlx1N0EwQlx1NTIxN1x1ODg2OFx1OTFDQ1x1OEJBNFx1NEUwMFx1OTA0RFx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1NzY4NFx1NjYzNVx1NzlGMFx1RkYwQ1x1NTE5OVx1OEZEQlx1N0YxM1x1NUI1OFx1MzAwMlxyXG4gICAqIEBwYXJhbSBsaXN0IFNub3dMdW1hIFx1NzcwQlx1NTIzMFx1NzY4NCBRUSBcdThGREJcdTdBMEJcdTUyMTdcdTg4NjhcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiByZW1lbWJlckJvdE5pY2tuYW1lKGxpc3Q6IFNub3dMdW1hUHJvY2Vzc1tdKTogdm9pZCB7XHJcbiAgICBjb25zdCBib3QgPSBib3RRUSgpXHJcbiAgICBpZiAoYm90Tmlja25hbWVGb3IgIT09IGJvdCkge1xyXG4gICAgICBib3ROaWNrbmFtZSA9ICcnXHJcbiAgICAgIGJvdE5pY2tuYW1lRm9yID0gYm90XHJcbiAgICB9XHJcbiAgICBjb25zdCBmb3VuZCA9IGxpc3QuZmluZCgoaXRlbSkgPT4gaXRlbS51aW4gPT09IGJvdCAmJiBpdGVtLm5pY2tuYW1lKVxyXG4gICAgaWYgKGZvdW5kKSBib3ROaWNrbmFtZSA9IGZvdW5kLm5pY2tuYW1lXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTYzRDJcdTRFRjZcdTU0MkZcdTUyQThcdTc2ODRcdTkwQTNcdTRFMkFcdThGREJcdTdBMEJcdThGRDhcdTZEM0JcdTc3NDBcdTU0MTdcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdThGREJcdTdBMEJcdTVCNThcdTU3MjhcdTRFMTRcdTZDQTFcdTkwMDBcdTUxRkFcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBhbGl2ZSgpOiBib29sZWFuIHtcclxuICAgIHJldHVybiBCb29sZWFuKGNoaWxkICYmIGNoaWxkLmV4aXRDb2RlID09PSBudWxsICYmICFjaGlsZC5raWxsZWQpXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTdGNTFcdTUxNzNcdTdBRUZcdTUzRTMvXHU2M0E1XHU1M0UzXHU2NzA5XHU2Q0ExXHU2NzA5XHU1NENEXHU1RTk0XHVGRjA4XHU4MEZEXHU1NENEXHU1RTk0ID0gXHU1REYyXHU3RUNGXHU2NzA5XHU1QjlFXHU0RjhCXHU1NzI4XHU4REQxXHVGRjBDXHU1MjJCXHU4RDc3XHU3QjJDXHU0RThDXHU0RTJBXHVGRjA5XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NjJGXHU1NDI2XHU1REYyXHU1NzI4XHU4RkQwXHU4ODRDXHUzMDAyXHJcbiAgICovXHJcbiAgYXN5bmMgZnVuY3Rpb24gcHJvYmVMaXN0ZW5pbmcoKTogUHJvbWlzZTxib29sZWFuPiB7XHJcbiAgICBpZiAoYXdhaXQgZ2F0ZXdheUhlYWx0aHkoZW5kcG9pbnQoKSkpIHJldHVybiB0cnVlXHJcbiAgICBjb25zdCB0YXJnZXQgPSBlbmRwb2ludEhvc3RQb3J0KGVuZHBvaW50KCkuaHR0cFVybCkgPz8gZW5kcG9pbnRIb3N0UG9ydChlbmRwb2ludCgpLndzVXJsKVxyXG4gICAgcmV0dXJuIHRhcmdldCA/IHBvcnRPcGVuKHRhcmdldCkgOiBmYWxzZVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU2MjdFXHU1MUZBXHU1MzYwXHU3NzQwXHU2M0E3XHU1MjM2XHU1M0YwXHU3QUVGXHU1M0UzXHUzMDAxXHU0RTE0XHU3ODZFXHU1QjlFXHU2NjJGXHU5MTREXHU3RjZFXHU3NkVFXHU1RjU1XHU5MUNDXHU5MEEzXHU0RUZEIFNub3dMdW1hIFx1NzY4NFx1OEZEQlx1N0EwQlx1RkYwOFx1OTFDRFx1N0Y2RVx1NUJDNlx1NzgwMVx1NjVGNlx1ODk4MVx1NTE0OFx1NTA1Q1x1NjM4OVx1NUI4M1x1RkYwOVx1MzAwMlxyXG4gICAqIFx1NTNFQVx1OEJBNFx1OERFRlx1NUY4NFx1NTcyOCBTbm93THVtYSBcdTc2RUVcdTVGNTVcdTRFMEJcdTc2ODRcdThGREJcdTdBMEJcdUZGMUFcdTUyMkJcdTc2ODRcdTdBMEJcdTVFOEZcdTUzNjBcdTc3NDBcdThGRDlcdTRFMkFcdTdBRUZcdTUzRTNcdTVDMzFcdTRFMERcdTUyQThcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdThGREJcdTdBMEJcdTUzRjdcdUZGMUJcdTYyN0VcdTRFMERcdTUyMzBcdTdFRDkgMFx1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIGZpbmRSdW5uaW5nUGlkKCk6IFByb21pc2U8bnVtYmVyPiB7XHJcbiAgICBjb25zdCBpbnN0ID0gZGV0ZWN0SW5zdGFsbChkaXIoKSlcclxuICAgIGlmICghaW5zdC5pbnN0YWxsZWQpIHJldHVybiAwXHJcbiAgICBjb25zdCBvdXQgPSBhd2FpdCBuZXcgUHJvbWlzZTxzdHJpbmc+KChyZXNvbHZlKSA9PiB7XHJcbiAgICAgIGV4ZWNGaWxlKCduZXRzdGF0JywgWyctYW5vJywgJy1wJywgJ1RDUCddLCB7IHdpbmRvd3NIaWRlOiB0cnVlIH0sIChlcnJvciwgc3Rkb3V0KSA9PlxyXG4gICAgICAgIHJlc29sdmUoU3RyaW5nKHN0ZG91dCB8fCAnJykpLFxyXG4gICAgICApXHJcbiAgICB9KVxyXG4gICAgY29uc3QgbGluZSA9IG91dFxyXG4gICAgICAuc3BsaXQoL1xccj9cXG4vKVxyXG4gICAgICAuZmluZCgoaXRlbSkgPT4gbmV3IFJlZ0V4cChgMTI3XFxcXC4wXFxcXC4wXFxcXC4xOiR7cG9ydCgpfVxcXFxzK1xcXFxTK1xcXFxzK0xJU1RFTklOR2ApLnRlc3QoaXRlbSkpXHJcbiAgICBjb25zdCBwaWQgPSBOdW1iZXIobGluZSA/IGxpbmUudHJpbSgpLnNwbGl0KC9cXHMrLykucG9wKCkgOiAwKVxyXG4gICAgaWYgKCFwaWQpIHJldHVybiAwXHJcbiAgICBjb25zdCBleGVQYXRoID0gYXdhaXQgbmV3IFByb21pc2U8c3RyaW5nPigocmVzb2x2ZSkgPT4ge1xyXG4gICAgICBleGVjRmlsZShcclxuICAgICAgICAncG93ZXJzaGVsbC5leGUnLFxyXG4gICAgICAgIFsnLU5vUHJvZmlsZScsICctTm9uSW50ZXJhY3RpdmUnLCAnLUNvbW1hbmQnLCBgKEdldC1Qcm9jZXNzIC1JZCAke3BpZH0pLlBhdGhgXSxcclxuICAgICAgICB7IHdpbmRvd3NIaWRlOiB0cnVlIH0sXHJcbiAgICAgICAgKGVycm9yLCBzdGRvdXQpID0+IHJlc29sdmUoU3RyaW5nKHN0ZG91dCB8fCAnJykudHJpbSgpKSxcclxuICAgICAgKVxyXG4gICAgfSlcclxuICAgIHJldHVybiBleGVQYXRoLnRvTG93ZXJDYXNlKCkuc3RhcnRzV2l0aChpbnN0LmRpci50b0xvd2VyQ2FzZSgpKSA/IHBpZCA6IDBcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1OEJCMFx1NEUwMFx1Njc2MVx1NjNBNVx1NTE2NVx1N0VEM1x1OEJCQVx1MzAwMlxyXG4gICAqIEBwYXJhbSBvayBcdTYyMTBcdTUyOUZcdTRFMEVcdTU0MjZcdTMwMDJcclxuICAgKiBAcGFyYW0gbWVzc2FnZSBcdThCRjRcdTY2MEVcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTdFRDNcdThCQkFcdUZGMDhcdTU0MENcdTY1RjZcdTUxOTlcdThGREIgbGFzdEF0dGFjaFx1RkYwOVx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIHJlY29yZChvazogYm9vbGVhbiwgbWVzc2FnZTogc3RyaW5nKTogQXR0YWNoUmVzdWx0IHtcclxuICAgIGxhc3RBdHRhY2ggPSB7IGF0OiBEYXRlLm5vdygpLCBvaywgbWVzc2FnZSB9XHJcbiAgICBpZiAob2spIGxvZy5pbmZvKG1lc3NhZ2UpXHJcbiAgICBlbHNlIGxvZy53YXJuKG1lc3NhZ2UpXHJcbiAgICByZXR1cm4gbGFzdEF0dGFjaFxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU3NzFGXHU2QjYzXHU2MkM5XHU4RDc3XHU4RkRCXHU3QTBCXHVGRjFBXHU2OEMwXHU2RDRCXHU3NkVFXHU1RjU1IFx1MjE5MiBcdTkwN0ZcdTVGMDBcdTVERjJcdTY3MDlcdTVCOUVcdTRGOEIgXHUyMTkyIHNwYXduIFx1MjE5MiBcdTdCNDlcdTYzQTdcdTUyMzZcdTUzRjBcdTU2REVcdThCRERcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTU0MkZcdTUyQThcdTdFRDNcdTY3OUNcdTMwMDJcclxuICAgKi9cclxuICBhc3luYyBmdW5jdGlvbiBsYXVuY2goKTogUHJvbWlzZTxTbm93THVtYVJlc3VsdD4ge1xyXG4gICAgY29uc3QgaW5zdCA9IGRldGVjdEluc3RhbGwoZGlyKCkpXHJcbiAgICBpZiAoIWluc3QuaW5zdGFsbGVkKSB7XHJcbiAgICAgIGxvZy53YXJuKGBcdTRFMERcdTgwRkRcdTU0MkZcdTUyQTggU25vd0x1bWFcdUZGMUEke2luc3QucmVhc29ufWApXHJcbiAgICAgIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogaW5zdC5yZWFzb24gfVxyXG4gICAgfVxyXG4gICAgLy8gXHU2M0E3XHU1MjM2XHU1M0YwXHU1NzI4XHUzMDAxXHU2MjE2XHU4MDA1IE9uZUJvdCBcdTdBRUZcdTUzRTNcdTU3MjhcdUZGMENcdTkwRkRcdThCRjRcdTY2MEVcdTVERjJcdTdFQ0ZcdTY3MDlcdTRFMDBcdTRFMkFcdTVCOUVcdTRGOEJcdUZGMUFcdTdFRERcdTRFMERcdTUxOERcdThENzdcdTdCMkNcdTRFOENcdTRFMkFcdUZGMDhcdTRGMUFcdTYyQTJcdTdBRUZcdTUzRTNcdUZGMDlcclxuICAgIGlmICgoYXdhaXQgd2VidWkucnVubmluZygpKSB8fCAoYXdhaXQgcHJvYmVMaXN0ZW5pbmcoKSkpIHtcclxuICAgICAgbG9nLmluZm8oJ1Nub3dMdW1hIFx1NURGMlx1N0VDRlx1NTcyOFx1OEZEMFx1ODg0Q1x1RkYwQ1x1NEUwRFx1NTE4RFx1NTQyRlx1NTJBOFx1N0IyQ1x1NEU4Q1x1NEUyQVx1NUI5RVx1NEY4QicpXHJcbiAgICAgIHJldHVybiB7IG9rOiB0cnVlLCBtZXNzYWdlOiAnU25vd0x1bWEgXHU1REYyXHU3RUNGXHU1NzI4XHU4RkQwXHU4ODRDJyB9XHJcbiAgICB9XHJcbiAgICAvLyBcdTY1QjBcdThGREJcdTdBMEJcdThENzdcdTY3NjVcdTU0MEVcdTY1RTdcdTc2ODRcdTYzQTVcdTUxNjVcdTkwRkRcdTRFMERcdTU3MjhcdTRFODZcdUZGMENcdTYzQTVcdTUxNjVcdTdFRDNcdThCQkFcdTRGNUNcdTVFOUZcdUZGMUJcdTVERjJcdTdFQ0ZcdTU3MjhcdThERDFcdTc2ODRcdTYwQzVcdTUxQjVcdTRFMERcdTUyQThcclxuICAgIGxhc3RBdHRhY2ggPSB7IGF0OiAwLCBvazogZmFsc2UsIG1lc3NhZ2U6ICcnIH1cclxuICAgIGxhc3RJbmplY3RlZFBpZCA9IG51bGxcclxuICAgIHBlbmRpbmdWZXJpZnkgPSBudWxsXHJcbiAgICBjb25zdCBleGUgPSBpbnN0Lm5vZGVFeGUgfHwgcHJvY2Vzcy5leGVjUGF0aFxyXG4gICAgY29uc3QgZW52OiBOb2RlSlMuUHJvY2Vzc0VudiA9IHsgLi4ucHJvY2Vzcy5lbnYsIFNOT1dMVU1BX0hPT0tfQVVUT0xPQUQ6ICcwJywgU05PV0xVTUFfVVBEQVRFX0NIRUNLOiAnMCcgfVxyXG4gICAgZGVsZXRlIGVudi5TTk9XTFVNQV9IT09LX0FVVE9MT0FEX0FMTFxyXG4gICAgZGVsZXRlIGVudi5FTEVDVFJPTl9SVU5fQVNfTk9ERVxyXG4gICAgZGVsZXRlIGVudi5OT0RFX09QVElPTlNcclxuICAgIGRlbGV0ZSBlbnYuU05PV0xVTUFfV0VCVUlfQk9PVFNUUkFQX1BBU1NXT1JEXHJcbiAgICAvLyBcdTZDQTFcdTVFMjZcdTgxRUFcdTVERjFcdTc2ODQgbm9kZS5leGVcdUZGMUFcdTc1MjhcdTVCQkZcdTRFM0JcdThGREJcdTdBMEJcdTc2ODQgTm9kZSBcdThENzdcdTY3NjVcdUZGMDhFbGVjdHJvbiBcdTVCQkZcdTRFM0JcdTg5ODFcdTk3NjBcdThGRDlcdTRFMkFcdTVGMDBcdTUxNzNcdTVGNTNcdTY2NkVcdTkwMUEgTm9kZSBcdThERDFcdUZGMDlcclxuICAgIGlmICghaW5zdC5ub2RlRXhlKSBlbnYuRUxFQ1RST05fUlVOX0FTX05PREUgPSAnMSdcclxuICAgIC8vIFx1NjNBN1x1NTIzNlx1NTNGMFx1NUJDNlx1NzgwMVx1NTE2OFx1ODFFQVx1NTJBOFx1RkYxQVx1OEZEOFx1NkNBMVx1NjcwOVx1NTFFRFx1NjM2RVx1NjU4N1x1NEVGNlx1RkYwOFx1N0IyQ1x1NEUwMFx1NkIyMVx1NTQyRlx1NTJBOCAvIFx1NTIxQVx1OTFDRFx1N0Y2RVx1RkYwOVx1NjVGNlx1RkYwQ1x1NzUzMVx1NjNEMlx1NEVGNlx1NzUxRlx1NjIxMFx1NUYzQVx1NUJDNlx1NzgwMVx1NEVBNFx1N0VEOSBTbm93THVtYSBcdTVGNTNcdTUyMURcdTU5Q0JcdTVCQzZcdTc4MDFcclxuICAgIGlmICghZXhpc3RzU3luYyhqb2luKGluc3QuZGlyLCAnY29uZmlnJywgJ3dlYnVpLmpzb24nKSkpIHtcclxuICAgICAgbGV0IHB3ID0gb3B0aW9ucy5wYXNzd29yZCgpXHJcbiAgICAgIGlmICghcHcpIHtcclxuICAgICAgICBwdyA9IGdlbmVyYXRlUGFzc3dvcmQoKVxyXG4gICAgICAgIG9wdGlvbnMuc2F2ZVBhc3N3b3JkKHB3LCB0cnVlKVxyXG4gICAgICAgIGxvZy5pbmZvKCdcdTVERjJcdTRFM0EgU25vd0x1bWEgXHU2M0E3XHU1MjM2XHU1M0YwXHU4MUVBXHU1MkE4XHU3NTFGXHU2MjEwXHU1QkM2XHU3ODAxJylcclxuICAgICAgfVxyXG4gICAgICBlbnYuU05PV0xVTUFfV0VCVUlfQk9PVFNUUkFQX1BBU1NXT1JEID0gcHdcclxuICAgIH1cclxuICAgIGxldCBwcm9jOiBDaGlsZFByb2Nlc3NcclxuICAgIHRyeSB7XHJcbiAgICAgIHByb2MgPSBzcGF3bihleGUsIFsnLi9pbmRleC5tanMnXSwge1xyXG4gICAgICAgIGN3ZDogaW5zdC5kaXIsXHJcbiAgICAgICAgZW52LFxyXG4gICAgICAgIHdpbmRvd3NIaWRlOiB0cnVlLFxyXG4gICAgICAgIGRldGFjaGVkOiBmYWxzZSxcclxuICAgICAgICBzdGRpbzogWydpZ25vcmUnLCAncGlwZScsICdwaXBlJ10sXHJcbiAgICAgIH0pXHJcbiAgICB9IGNhdGNoIChlcnJvcikge1xyXG4gICAgICByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6IGBcdTU0MkZcdTUyQThcdTU5MzFcdThEMjVcdUZGMUEkeyhlcnJvciBhcyBFcnJvcikubWVzc2FnZX1gIH1cclxuICAgIH1cclxuICAgIGNoaWxkID0gcHJvY1xyXG4gICAgLy8gXHU2MzYyXHU4RkRCXHU3QTBCXHU0RTg2XHVGRjBDXHU2NUU3IHRva2VuIFx1NEUwMFx1NUY4Qlx1NEY1Q1x1NUU5RlxyXG4gICAgd2VidWkucmVzZXRUb2tlbigpXHJcbiAgICAvKipcclxuICAgICAqIFx1OEY2Q1x1NTNEMVx1NUI1MFx1OEZEQlx1N0EwQlx1OEY5M1x1NTFGQVx1RkYxQVx1NTNFQVx1NzU1OVx1NjM5Mlx1OTY5Q1x1OTcwMFx1ODk4MVx1NzY4NFx1NTQ0QVx1OEI2Nlx1NEUwRVx1NTE3M1x1OTUyRVx1NzJCNlx1NjAwMVx1RkYxQlx1NTFFRFx1NjM2RVx1MzAwMVx1ODA0QVx1NTkyOVx1NjYwRVx1N0VDNlx1NTQ4Q1x1NEY4Qlx1ODg0Q1x1N0VERlx1OEJBMVx1NEUwRFx1OEZEQlx1NjVFNVx1NUZEN1x1MzAwMlxyXG4gICAgICogQHBhcmFtIGNodW5rIFx1NEUwMFx1NkJCNVx1OEY5M1x1NTFGQVx1MzAwMlxyXG4gICAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICAgKi9cclxuICAgIGNvbnN0IHJlbGF5ID0gKGNodW5rOiBCdWZmZXIpOiB2b2lkID0+IHtcclxuICAgICAgZm9yIChjb25zdCBsaW5lIG9mIGNodW5rLnRvU3RyaW5nKCd1dGY4Jykuc3BsaXQoL1xccj9cXG4vKSkge1xyXG4gICAgICAgIGNvbnN0IHRleHQgPSBsaW5lLnRyaW0oKVxyXG4gICAgICAgIGlmICghdGV4dCkgY29udGludWVcclxuICAgICAgICBpZiAoL1x1NUJDNlx1NzgwMXxwYXNzd29yZHxjcmVkZW50aWFsfFx1NTFFRFx1NjM2RXx0b2tlbi9pLnRlc3QodGV4dCkpIGNvbnRpbnVlXHJcbiAgICAgICAgaWYgKHRleHQuaW5jbHVkZXMoJ1tFdmVudF0nKSB8fCB0ZXh0LmluY2x1ZGVzKCdbQnJpZGdlLkFjdGlvbl0nKSkgY29udGludWVcclxuICAgICAgICAvLyBcdTc2N0RcdTU0MERcdTUzNTVcdUZGMUFcdTU0NEFcdThCNjYvXHU5NTE5XHU4QkVGXHUzMDAxXHU2M0E1XHU1MTY1XHU2RDQxXHU3QTBCXHUzMDAxT25lQm90IFx1NzJCNlx1NjAwMVx1NEUwRVx1NTQyRlx1NTJBOFx1NjgwN1x1OEJCMFx1RkYxQlx1ODA1NFx1N0NGQlx1NEVCQVx1N0YxM1x1NUI1OFx1N0I0OVx1NEY4Qlx1ODg0Q1x1N0VERlx1OEJBMVx1NzZGNFx1NjNBNVx1NEUyMlx1NjM4OVx1MzAwMlxyXG4gICAgICAgIGlmICh0ZXh0LmluY2x1ZGVzKCdya2V5cyBsb2FkZWQnKSkgY29udGludWVcclxuICAgICAgICBjb25zdCBpbXBvcnRhbnQgPSBSRUxBWV9LRUVQLnRlc3QodGV4dCkgfHwgUkVMQVlfV0FSTVVQX0ZBSUxFRC50ZXN0KHRleHQpXHJcbiAgICAgICAgaWYgKCFpbXBvcnRhbnQpIGNvbnRpbnVlXHJcbiAgICAgICAgY29uc3QgY3V0ID0gdGV4dC5zbGljZSgwLCA0MDApXHJcbiAgICAgICAgLy8gXHU2MjhBIFNub3dMdW1hIFx1ODFFQVx1NUUyNlx1NzY4NFx1N0VBN1x1NTIyQlx1NUUyNlx1OEZDN1x1Njc2NVx1RkYwQ1x1OTc2Mlx1Njc3Rlx1NjMwOVx1N0VBN1x1NTIyQlx1OEZDN1x1NkVFNFx1NjVGNlx1NTQ0QVx1OEI2Nlx1NEUwRFx1NEYxQVx1ODhBQiBkZWJ1ZyBcdTZERjlcdTZDQTFcdTMwMDJcclxuICAgICAgICBpZiAoL1xcYihFUlJPUnxGQVRBTClcXGIvLnRlc3QodGV4dCkpIGxvZy5lcnJvcihjdXQpXHJcbiAgICAgICAgZWxzZSBpZiAoL1xcYldBUk5cXGIvLnRlc3QodGV4dCkpIGxvZy53YXJuKGN1dClcclxuICAgICAgICBlbHNlIGxvZy5kZWJ1ZyhjdXQpXHJcbiAgICAgIH1cclxuICAgIH1cclxuICAgIHByb2Muc3Rkb3V0Py5vbignZGF0YScsIHJlbGF5KVxyXG4gICAgcHJvYy5zdGRlcnI/Lm9uKCdkYXRhJywgcmVsYXkpXHJcbiAgICBwcm9jLm9uKCdleGl0JywgKGNvZGUpID0+IHtcclxuICAgICAgbG9nLndhcm4oYFNub3dMdW1hIFx1OTAwMFx1NTFGQVx1NEU4Nlx1RkYwOGNvZGUgJHtjb2RlfVx1RkYwOWApXHJcbiAgICAgIGlmIChjaGlsZCA9PT0gcHJvYykgY2hpbGQgPSBudWxsXHJcbiAgICB9KVxyXG4gICAgcHJvYy5vbignZXJyb3InLCAoZXJyb3IpID0+IHtcclxuICAgICAgbG9nLndhcm4oJ1x1NTQyRlx1NTJBOCBTbm93THVtYSBcdTUxRkFcdTk1MTlcdUZGMUEnLCBlcnJvci5tZXNzYWdlKVxyXG4gICAgICBpZiAoY2hpbGQgPT09IHByb2MpIGNoaWxkID0gbnVsbFxyXG4gICAgfSlcclxuICAgIGxvZy5pbmZvKGBcdTVERjJcdTU3MjhcdTU0MEVcdTUzRjBcdTU0MkZcdTUyQTggU25vd0x1bWFcdUZGMDhwaWQgJHtwcm9jLnBpZCA/PyAnPyd9XHVGRjA5YClcclxuXHJcbiAgICBmb3IgKGxldCB3YWl0ZWQgPSAwOyB3YWl0ZWQgPCBTVEFSVF9USU1FT1VUOyB3YWl0ZWQgKz0gU1RBUlRfSU5URVJWQUwpIHtcclxuICAgICAgYXdhaXQgc2xlZXAoU1RBUlRfSU5URVJWQUwpXHJcbiAgICAgIGlmIChhd2FpdCB3ZWJ1aS5ydW5uaW5nKCkpIHtcclxuICAgICAgICBsb2cuaW5mbyhgU25vd0x1bWEgXHU2M0E3XHU1MjM2XHU1M0YwXHU1REYyXHU1NDJGXHU1MkE4XHVGRjA4JHt3ZWJ1aS5iYXNlKCl9XHVGRjA5YClcclxuICAgICAgICAvLyBcdTUyMUFcdTU0MkZcdTUyQThcdTY1RjZcdTVCQzZcdTc4MDFcdTY2MkZcdTYzRDJcdTRFRjZcdTgxRUFcdTVERjFcdTRFQTRcdThGQzdcdTUzQkJcdTc2ODRcdUZGMENcdTc2N0JcdTVGNTVcdTRFMDBcdTZCMjFcdTVGQzVcdTYyMTBcdUZGMUJcdTRFNEJcdTU0MEVcdTk3NjJcdTY3N0ZcdTVDMzFcdTgwRkRcdTY2M0VcdTc5M0FcdTUxQzZcdTc4NkVcdTcyQjZcdTYwMDFcclxuICAgICAgICB2b2lkIHdlYnVpLmxvZ2luKCkuY2F0Y2goKCkgPT4ge30pXHJcbiAgICAgICAgcmV0dXJuIHsgb2s6IHRydWUsIG1lc3NhZ2U6ICdcdTVERjJcdTU0MkZcdTUyQTgnIH1cclxuICAgICAgfVxyXG4gICAgICBpZiAoIWFsaXZlKCkpIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogJ1Nub3dMdW1hIFx1NTQyRlx1NTJBOFx1NTQwRVx1OUE2Q1x1NEUwQVx1OTAwMFx1NTFGQVx1NEU4Nlx1RkYwOFx1NzcwQlx1NjVFNVx1NUZEN1x1OTFDQ1x1NzY4NCBzbm93bHVtYSBcdTZCQjVcdUZGMDknIH1cclxuICAgIH1cclxuICAgIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogJ1x1N0I0OVx1NEU4NiAyMCBcdTc5RDJcdTYzQTdcdTUyMzZcdTUzRjBcdThGRDhcdTZDQTFcdThENzdcdTY3NjVcdUZGMDhcdTc3MEJcdTY1RTVcdTVGRDdcdTkxQ0NcdTc2ODQgc25vd2x1bWEgXHU2QkI1XHVGRjA5JyB9XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTU0MkZcdTUyQThcdTRFMDBcdTZCMjFcdUZGMDhcdThGREVcdTcwQjlcdTU5MERcdTc1MjhcdTU0MENcdTRFMDBcdTRFMkEgUHJvbWlzZVx1RkYwOVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NTQyRlx1NTJBOFx1N0VEM1x1Njc5Q1x1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIHN0YXJ0T25jZSgpOiBQcm9taXNlPFNub3dMdW1hUmVzdWx0PiB7XHJcbiAgICBpZiAoIXBlbmRpbmcpIHtcclxuICAgICAgcGVuZGluZyA9IGxhdW5jaCgpLmZpbmFsbHkoKCkgPT4ge1xyXG4gICAgICAgIHBlbmRpbmcgPSBudWxsXHJcbiAgICAgIH0pXHJcbiAgICB9XHJcbiAgICByZXR1cm4gcGVuZGluZ1xyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU4RkQ5XHU0RTJBXHU4RkRCXHU3QTBCXHU4RkQ4XHU1NzI4XHU0RTBEXHU1NzI4XHVGRjA4XHU1MjI0XHU2NUFEIFFRIFx1NjYyRlx1NTQyNlx1ODhBQlx1NTE3M1x1NjM4OVx1RkYxQlx1NEUwRFx1NEY5RFx1OEQ1NiBTbm93THVtYSBcdTYzQTdcdTUyMzZcdTUzRjBcdTc2N0JcdTVGNTVcdUZGMDlcdTMwMDJcclxuICAgKiBAcGFyYW0gcGlkIFx1OEZEQlx1N0EwQlx1NTNGN1x1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1OEZEQlx1N0EwQlx1NUI1OFx1NTcyOFx1RkYwOFx1NTQyQlx1NjVFMFx1Njc0M1x1OTY1MFx1NjdFNVx1OEJFMlx1RkYwQ1x1OTBBM1x1NEU1Rlx1OEJGNFx1NjYwRVx1NUI4M1x1OEZEOFx1NkQzQlx1Nzc0MFx1RkYwOVx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIHBpZEFsaXZlKHBpZDogbnVtYmVyKTogYm9vbGVhbiB7XHJcbiAgICB0cnkge1xyXG4gICAgICBwcm9jZXNzLmtpbGwocGlkLCAwKVxyXG4gICAgICByZXR1cm4gdHJ1ZVxyXG4gICAgfSBjYXRjaCAoZXJyb3IpIHtcclxuICAgICAgLy8gRVNSQ0ggPSBcdThGREJcdTdBMEJcdTRFMERcdTVCNThcdTU3MjhcdUZGMUJFUEVSTSA9IFx1OEZEQlx1N0EwQlx1NTcyOFx1NEY0Nlx1NkNBMVx1Njc0M1x1OTY1MFx1RkYwQ1x1NEVDRFx1NzEzNlx1N0I5N1x1NkQzQlx1Nzc0MFxyXG4gICAgICByZXR1cm4gKGVycm9yIGFzIE5vZGVKUy5FcnJub0V4Y2VwdGlvbikuY29kZSA9PT0gJ0VQRVJNJ1xyXG4gICAgfVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU1NDBFXHU1M0YwXHU1QkY5XHU4RDI2XHVGRjFBXHU4QkE5XHUzMDBDUVEgXHU1REYyXHU2M0E1XHU1MTY1XHUzMDBEXHU4RERGXHU0RTBBXHU3NzFGXHU1QjlFXHU3MkI2XHU2MDAxXHVGRjA4XHU1M0VBXHU4QkIwXHU3MkI2XHU2MDAxXHU3RkZCXHU4RjZDXHVGRjBDXHU0RTBEXHU1MjM3XHU2NUY2XHU5NUY0XHU3RUJGXHVGRjA5XHUzMDAyXHJcbiAgICogQHBhcmFtIHJ1bm5pbmcgXHU1RjUzXHU1MjREXHU2M0EyXHU2RDRCXHU1MjMwXHU3Njg0IFNub3dMdW1hIFx1OEZEMFx1ODg0Q1x1NzJCNlx1NjAwMVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIHJlY29uY2lsZUF0dGFjaChydW5uaW5nOiBib29sZWFuKTogUHJvbWlzZTx2b2lkPiB7XHJcbiAgICBpZiAoIXJ1bm5pbmcpIHtcclxuICAgICAgLy8gU25vd0x1bWEgXHU2Q0ExXHU0RTg2XHVGRjBDXHU2Q0U4XHU1MTY1XHU5NjhGXHU1QjgzXHU0RTAwXHU4RDc3XHU2Q0ExXHVGRjFBXHU2NUU3XHU3RUQzXHU4QkJBXHUzMDAxXHU4RkRCXHU3QTBCXHU1M0Y3XHUzMDAxXHU1Rjg1XHU2ODM4XHU1QkY5XHU0RTAwXHU1RjhCXHU0RjVDXHU1RTlGXHJcbiAgICAgIGlmIChsYXN0QXR0YWNoLm9rKSB7XHJcbiAgICAgICAgbGFzdEF0dGFjaCA9IHsgYXQ6IDAsIG9rOiBmYWxzZSwgbWVzc2FnZTogJycgfVxyXG4gICAgICAgIGxvZy5pbmZvKCdTbm93THVtYSBcdTVERjJcdTUwNUNcdTZCNjJcdUZGMENcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTc2ODRcdTYzQTVcdTUxNjVcdTRFMDBcdTVFNzZcdTU5MzFcdTY1NDgnKVxyXG4gICAgICB9XHJcbiAgICAgIGxhc3RJbmplY3RlZFBpZCA9IG51bGxcclxuICAgICAgcGVuZGluZ1ZlcmlmeSA9IG51bGxcclxuICAgICAgcmV0dXJuXHJcbiAgICB9XHJcbiAgICAvLyBcdTdCMkNcdTRFMDBcdTkwNTNcdUZGMDhcdTRFMERcdTk3MDBcdTg5ODFcdTYzQTdcdTUyMzZcdTUzRjBcdTc2N0JcdTVGNTVcdUZGMDlcdUZGMUFcdTYyMTFcdTRFRUNcdTZDRThcdTUxNjVcdThGQzdcdTc2ODRcdTkwQTNcdTRFMkEgUVEgXHU4RkRCXHU3QTBCXHU2Q0ExXHU0RTg2XHVGRjBDXHU2Q0U4XHU1MTY1XHU0RTAwXHU1QjlBXHU4RERGXHU3NzQwXHU2Q0ExXHU0RTg2XHJcbiAgICBpZiAobGFzdEluamVjdGVkUGlkICE9PSBudWxsICYmICFwaWRBbGl2ZShsYXN0SW5qZWN0ZWRQaWQpKSB7XHJcbiAgICAgIGNvbnN0IHBpZCA9IGxhc3RJbmplY3RlZFBpZFxyXG4gICAgICBsYXN0QXR0YWNoID0geyBhdDogMCwgb2s6IGZhbHNlLCBtZXNzYWdlOiAnJyB9XHJcbiAgICAgIGxhc3RJbmplY3RlZFBpZCA9IG51bGxcclxuICAgICAgaWYgKHBlbmRpbmdWZXJpZnkgPT09IHBpZCkgcGVuZGluZ1ZlcmlmeSA9IG51bGxcclxuICAgICAgbG9nLmluZm8oYFx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1NzY4NCBRUSBcdThGREJcdTdBMEJcdUZGMDhwaWQgJHtwaWR9XHVGRjA5XHU1REYyXHU5MDAwXHU1MUZBXHVGRjBDXHU2M0E1XHU1MTY1XHU3MkI2XHU2MDAxXHU1REYyXHU2NkY0XHU2QjYzXHU0RTNBXHU2NzJBXHU2M0E1XHU1MTY1YClcclxuICAgICAgcmV0dXJuXHJcbiAgICB9XHJcbiAgICAvLyBcdTVGODVcdTY4MzhcdTVCRjlcdTc2ODRcdThGREJcdTdBMEJcdTRFNUZcdTZDQTFcdTRFODZcdUZGMUFcdTZDQTFcdTY3MDkgaG9vayBcdTUzRUZcdTY4MzhcdTVCRjlcdUZGMENcdTYyNEJcdTY3QzRcdTRFMDBcdThENzdcdTRGNUNcdTVFOUZcclxuICAgIGlmIChwZW5kaW5nVmVyaWZ5ICE9PSBudWxsICYmICFwaWRBbGl2ZShwZW5kaW5nVmVyaWZ5KSkgcGVuZGluZ1ZlcmlmeSA9IG51bGxcclxuICAgIC8vIFx1N0IyQ1x1NEU4Q1x1OTA1M1x1OTcwMFx1ODk4MVx1NzY3Qlx1NUY1NVx1RkYxQVx1NkNBMSB0b2tlbiBcdTY1RjZcdThERjNcdThGQzdcdThGREJcdTdBMEJcdTY4MzhcdTVCRjlcdUZGMENcdTdFRERcdTRFMERcdTRFM0FcdTRFODZcdTVCRjlcdThEMjZcdTUzQkJcdTYyNTMgL2FwaS9sb2dpblxyXG4gICAgaWYgKCF3ZWJ1aS5oYXNUb2tlbigpKSByZXR1cm5cclxuICAgIGlmIChEYXRlLm5vdygpIC0gbGFzdFJlY29uY2lsZUF0IDwgUkVDT05DSUxFX0lOVEVSVkFMKSByZXR1cm5cclxuICAgIGxhc3RSZWNvbmNpbGVBdCA9IERhdGUubm93KClcclxuICAgIC8vIFx1NTIxQVx1NjNBNVx1NTE2NVx1NjIxMFx1NTI5Rlx1NzY4NFx1NTFFMFx1NzlEMlx1NTE4NSBob29rIFx1OEZERVx1NjNBNVx1NTNFRlx1ODBGRFx1OEZEOFx1NkNBMVx1NUVGQVx1NTk3RFx1RkYwQ1x1OEZEOVx1NjcxRlx1OTVGNFx1NTNFQVx1ODg2NVx1NEUwRFx1NEY1Q1x1NUU5RlxyXG4gICAgY29uc3QgaW5HcmFjZSA9IGxhc3RBdHRhY2gub2sgJiYgRGF0ZS5ub3coKSAtIGxhc3RBdHRhY2guYXQgPCBSRUNPTkNJTEVfR1JBQ0VcclxuICAgIGxldCBsaXN0OiBTbm93THVtYVByb2Nlc3NbXVxyXG4gICAgdHJ5IHtcclxuICAgICAgbGlzdCA9IGF3YWl0IHdlYnVpLnByb2Nlc3NlcygpXHJcbiAgICB9IGNhdGNoIHtcclxuICAgICAgLy8gXHU2M0E3XHU1MjM2XHU1M0YwXHU4RkQ5XHU4RjZFXHU2Q0ExXHU1NkRFXHU4QkREXHVGRjFBXHU0RkREXHU2MzAxXHU3M0IwXHU3MkI2XHVGRjBDXHU0RTBCXHU0RTAwXHU4RjZFXHU1MThEXHU1QkY5XHJcbiAgICAgIHJldHVyblxyXG4gICAgfVxyXG4gICAgcmVtZW1iZXJCb3ROaWNrbmFtZShsaXN0KVxyXG4gICAgY29uc3QgYm90ID0gYm90UVEoKVxyXG4gICAgLyoqXHJcbiAgICAgKiBcdThGRDlcdTRFMkFcdThGREJcdTdBMEJcdTY2MkZcdTRFMERcdTY2MkZcdTYyMTFcdTRFRUNcdTZDRThcdTUxNjVcdTc2ODRcdUZGMDhcdTY3MkNcdTZCMjFcdThCQjBcdTVGNTVcdTYyMTZcdTVGODVcdTY4MzhcdTVCRjlcdTc2ODRcdUZGMDlcdTMwMDJcdTUyMkJcdTRFQkFcdTYyNEJcdTUyQThcdTYzQTVcdTUxNjVcdTc2ODRcdThGREJcdTdBMEJcdTRFMDBcdTVGOEJcdTRFMERcdTc4QjBcdTMwMDJcclxuICAgICAqIEBwYXJhbSBpdGVtIFx1OEZEQlx1N0EwQlx1MzAwMlxyXG4gICAgICogQHJldHVybnMgXHU2NjJGID0gXHU1M0VGXHU0RUU1XHU2MzA5XHU1QkY5XHU4RDI2XHU3RUQzXHU4QkJBXHU1OTA0XHU3NDA2XHUzMDAyXHJcbiAgICAgKi9cclxuICAgIGNvbnN0IG91cnMgPSAoaXRlbTogU25vd0x1bWFQcm9jZXNzKTogYm9vbGVhbiA9PiBpdGVtLnBpZCA9PT0gbGFzdEluamVjdGVkUGlkIHx8IGl0ZW0ucGlkID09PSBwZW5kaW5nVmVyaWZ5XHJcbiAgICAvLyBcdThFQUJcdTRFRkRcdTVERjJcdTc4NkVcdThCQTRcdTRFMTRcdTRFMERcdTY2MkZcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdUZGMUFcdTdBQ0JcdTUyM0JcdTY0QTRcdTk1MDBcdTMwMDJcdTRFM0JcdTRFQkFcdTc2ODRcdTRFM0JcdTUzRjdcdTdFRERcdTRFMERcdTgwRkRcdTc1NTlcdTU3MjggaG9vayBcdTRFMEFcdUZGMDhcdTg5QzFcdTY1ODdcdTRFRjZcdTU5MzRcdTc2ODRcdTc4NkNcdTdFQTZcdTY3NUZcdUZGMDlcclxuICAgIGNvbnN0IGltcG9zdG9yID0gbGlzdC5maW5kKFxyXG4gICAgICAoaXRlbSkgPT4gb3VycyhpdGVtKSAmJiBpdGVtLmluamVjdGVkICYmIGJvdCAhPT0gJycgJiYgaXRlbS51aW4gIT09ICcnICYmIGl0ZW0udWluICE9PSBib3QsXHJcbiAgICApXHJcbiAgICBpZiAoaW1wb3N0b3IpIHtcclxuICAgICAgY29uc3QgcGlkID0gaW1wb3N0b3IucGlkXHJcbiAgICAgIGxldCB1bmRvbmUgPSBmYWxzZVxyXG4gICAgICB0cnkge1xyXG4gICAgICAgIHVuZG9uZSA9IChhd2FpdCB3ZWJ1aS51bmxvYWQocGlkKSkub2tcclxuICAgICAgfSBjYXRjaCAoZXJyb3IpIHtcclxuICAgICAgICBsb2cud2FybihgXHU2NEE0XHU5NTAwIHBpZCAke3BpZH0gXHU3Njg0XHU2Q0U4XHU1MTY1XHU1MUZBXHU5NTE5XHVGRjFBJHsoZXJyb3IgYXMgRXJyb3IpLm1lc3NhZ2V9YClcclxuICAgICAgfVxyXG4gICAgICBpZiAodW5kb25lKSB7XHJcbiAgICAgICAgbGFzdEF0dGFjaCA9IHtcclxuICAgICAgICAgIGF0OiBEYXRlLm5vdygpLFxyXG4gICAgICAgICAgb2s6IGZhbHNlLFxyXG4gICAgICAgICAgbWVzc2FnZTogYHBpZCAke3BpZH0gXHU3NjdCXHU1RjU1XHU3Njg0XHU2NjJGICR7aW1wb3N0b3IudWlufVx1RkYwQ1x1NEUwRFx1NjYyRlx1NjczQVx1NTY2OFx1NEVCQVx1NTNGNyAke2JvdH1cdUZGMENcdTVERjJcdTY0QTRcdTk1MDBcdTYzQTVcdTUxNjVgLFxyXG4gICAgICAgIH1cclxuICAgICAgICBsYXN0SW5qZWN0ZWRQaWQgPSBudWxsXHJcbiAgICAgICAgcGVuZGluZ1ZlcmlmeSA9IG51bGxcclxuICAgICAgICBsb2cud2FybihsYXN0QXR0YWNoLm1lc3NhZ2UpXHJcbiAgICAgIH0gZWxzZSB7XHJcbiAgICAgICAgLy8gXHU2NEE0XHU0RTBEXHU2Mzg5XHU1QzMxXHU2MzA5XHU2NzJBXHU2M0E1XHU1MTY1XHU1OTA0XHU3NDA2XHVGRjBDXHU0RTBCXHU0RTAwXHU4RjZFXHU2M0E1XHU3NzQwXHU2NEE0XHVGRjFBXHU1MjJCXHU4QkE5XHU5NTE5XHU4QkVGXHU4RDI2XHU1M0Y3XHU0RTAwXHU3NkY0XHU2MzAyXHU1NzI4IGhvb2sgXHU0RTBBXHJcbiAgICAgICAgbGFzdEF0dGFjaCA9IHsgYXQ6IDAsIG9rOiBmYWxzZSwgbWVzc2FnZTogJycgfVxyXG4gICAgICAgIGxvZy53YXJuKGBwaWQgJHtwaWR9IFx1NzY3Qlx1NUY1NVx1NzY4NFx1NjYyRiAke2ltcG9zdG9yLnVpbn1cdUZGMENcdTRFMERcdTY2MkZcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjcgJHtib3R9XHVGRjBDXHU0RjQ2XHU2NEE0XHU5NTAwXHU2Q0U4XHU1MTY1XHU1OTMxXHU4RDI1XHVGRjBDXHU0RTBCXHU0RTAwXHU4RjZFXHU5MUNEXHU4QkQ1YClcclxuICAgICAgfVxyXG4gICAgICByZXR1cm5cclxuICAgIH1cclxuICAgIC8vIFx1NTNFQVx1OEJBNFx1MzAwQ1x1OEQyNlx1NTNGN1x1Nzg2RVx1OEJBNFx1NjYyRlx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1MzAwRFx1NzY4NFx1OEZEQlx1N0EwQlx1RkYxQlx1OEJBNFx1NEUwRFx1NTFGQVx1NTNGN1x1NzY4NFx1N0VERFx1NEUwRFx1NTM0N1x1N0VBN1x1NjIxMFx1NURGMlx1NjNBNVx1NTE2NVxyXG4gICAgY29uc3QgbWluZSA9IGxpc3QuZmluZCgoaXRlbSkgPT4gaXRlbS5pbmplY3RlZCAmJiBpdGVtLmNvbm5lY3RlZCAmJiBib3QgIT09ICcnICYmIGl0ZW0udWluID09PSBib3QpXHJcbiAgICAvLyBcdTYyMTFcdTRFRUNcdTZDRThcdTUxNjVcdTc2ODRcdThGREJcdTdBMEJcdThGRDhcdTU3MjhcdTMwMDFcdThGREVcdTYzQTVcdTRFNUZcdTZCNjNcdTVFMzhcdUZGMENcdTUzRUFcdTY2MkYgU25vd0x1bWEgXHU4RkQ4XHU2Q0ExXHU2MkE1XHU1MUZBXHU4RDI2XHU1M0Y3XHVGRjFBXHU0RkREXHU2MzAxXHU1Rjg1XHU2ODM4XHU1QkY5XHVGRjBDXHU2NUUyXHU0RTBEXHU1MzQ3XHU3RUE3XHU0RTVGXHU0RTBEXHU0RjVDXHU1RTlGXHJcbiAgICBjb25zdCB1bnJlc29sdmVkID1cclxuICAgICAgcGVuZGluZ1ZlcmlmeSAhPT0gbnVsbCAmJlxyXG4gICAgICBsaXN0LnNvbWUoKGl0ZW0pID0+IGl0ZW0ucGlkID09PSBwZW5kaW5nVmVyaWZ5ICYmIGl0ZW0uaW5qZWN0ZWQgJiYgaXRlbS5jb25uZWN0ZWQgJiYgaXRlbS51aW4gPT09ICcnKVxyXG4gICAgaWYgKG1pbmUpIHtcclxuICAgICAgbGFzdEluamVjdGVkUGlkID0gbWluZS5waWRcclxuICAgICAgaWYgKCFsYXN0QXR0YWNoLm9rKSB7XHJcbiAgICAgICAgbGFzdEF0dGFjaCA9IHsgYXQ6IERhdGUubm93KCksIG9rOiB0cnVlLCBtZXNzYWdlOiBgXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHVGRjA4cGlkICR7bWluZS5waWR9XHVGRjA5XHU1REYyXHU2M0E1XHU1MTY1YCB9XHJcbiAgICAgICAgbG9nLmluZm8oYFx1NTNEMVx1NzNCMFx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1NURGMlx1NjNBNVx1NTE2NVx1RkYwOHBpZCAke21pbmUucGlkfVx1RkYwOVx1RkYwQ1x1NjNBNVx1NTE2NVx1NzJCNlx1NjAwMVx1NURGMlx1NjZGNFx1NkI2M2ApXHJcbiAgICAgIH1cclxuICAgIH0gZWxzZSBpZiAobGFzdEF0dGFjaC5vayAmJiAhaW5HcmFjZSAmJiAhdW5yZXNvbHZlZCkge1xyXG4gICAgICBsYXN0QXR0YWNoID0geyBhdDogMCwgb2s6IGZhbHNlLCBtZXNzYWdlOiAnJyB9XHJcbiAgICAgIC8vIGhvb2sgXHU4RkQ4XHU1NzI4XHU3Njg0XHU0RkREXHU3NTU5XHU4RkRCXHU3QTBCXHU1M0Y3XHVGRjA4XHU2NEE0XHU5NTAwXHU2NUY2XHU3NTI4XHVGRjA5XHVGRjBDaG9vayBcdTZDQTFcdTRFODZcdTc2ODRcdTRFMjJcdTYzODlcdUZGMUJcdTY4MzhcdTVCRjlcdTYyNEJcdTY3QzRcdTUzRUFcdTU3MjggaG9vayBcdTZDQTFcdTRFODZcdTY1RjZcdTRGNUNcdTVFOUZcclxuICAgICAgY29uc3QgaG9va2VkID0gbGFzdEluamVjdGVkUGlkICE9PSBudWxsICYmIGxpc3Quc29tZSgoaXRlbSkgPT4gaXRlbS5waWQgPT09IGxhc3RJbmplY3RlZFBpZCAmJiBpdGVtLmluamVjdGVkKVxyXG4gICAgICBpZiAoIWhvb2tlZCkgbGFzdEluamVjdGVkUGlkID0gbnVsbFxyXG4gICAgICBpZiAocGVuZGluZ1ZlcmlmeSAhPT0gbnVsbCAmJiAhbGlzdC5zb21lKChpdGVtKSA9PiBpdGVtLnBpZCA9PT0gcGVuZGluZ1ZlcmlmeSAmJiBpdGVtLmluamVjdGVkKSkge1xyXG4gICAgICAgIHBlbmRpbmdWZXJpZnkgPSBudWxsXHJcbiAgICAgIH1cclxuICAgICAgbG9nLmluZm8oJ1x1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1NzY4NFx1NjNBNVx1NTE2NVx1NURGMlx1NTkzMVx1NjU0OFx1RkYwOFx1OEZEQlx1N0EwQlx1NEUwRFx1NTcyOFx1NjIxNiBob29rIFx1ODhBQlx1NjRBNFx1OTUwMFx1RkYwOVx1RkYwQ1x1NjNBNVx1NTE2NVx1NzJCNlx1NjAwMVx1NURGMlx1NjZGNFx1NkI2M1x1NEUzQVx1NjcyQVx1NjNBNVx1NTE2NScpXHJcbiAgICB9XHJcbiAgfVxyXG5cclxuICByZXR1cm4ge1xyXG4gICAgYXN5bmMgcnVubmluZygpOiBQcm9taXNlPGJvb2xlYW4+IHtcclxuICAgICAgcmV0dXJuIGFsaXZlKCkgfHwgKGF3YWl0IHdlYnVpLnJ1bm5pbmcoKSkgfHwgKGF3YWl0IHByb2JlTGlzdGVuaW5nKCkpXHJcbiAgICB9LFxyXG4gICAgaXNTdGFydGluZygpOiBib29sZWFuIHtcclxuICAgICAgcmV0dXJuIHBlbmRpbmcgIT09IG51bGxcclxuICAgIH0sXHJcbiAgICBzdGFydDogc3RhcnRPbmNlLFxyXG4gICAgcHJvY2Vzc2VzKCk6IFByb21pc2U8U25vd0x1bWFQcm9jZXNzW10+IHtcclxuICAgICAgcmV0dXJuIHdlYnVpLnByb2Nlc3NlcygpLnRoZW4oKGxpc3QpID0+IHtcclxuICAgICAgICByZW1lbWJlckJvdE5pY2tuYW1lKGxpc3QpXHJcbiAgICAgICAgcmV0dXJuIGxpc3RcclxuICAgICAgfSlcclxuICAgIH0sXHJcbiAgICByZWZyZXNoUHJvY2VzcyhwaWQ6IG51bWJlcik6IFByb21pc2U8U25vd0x1bWFQcm9jZXNzIHwgbnVsbD4ge1xyXG4gICAgICByZXR1cm4gd2VidWkucmVmcmVzaFByb2Nlc3MocGlkKS50aGVuKChwcm9jKSA9PiB7XHJcbiAgICAgICAgaWYgKHByb2MpIHJlbWVtYmVyQm90Tmlja25hbWUoW3Byb2NdKVxyXG4gICAgICAgIHJldHVybiBwcm9jXHJcbiAgICAgIH0pXHJcbiAgICB9LFxyXG4gICAgYXN5bmMgYXR0YWNoQm90KHBpZD86IG51bWJlcik6IFByb21pc2U8QXR0YWNoUmVzdWx0PiB7XHJcbiAgICAgIGNvbnN0IGJvdCA9IGJvdFFRKClcclxuICAgICAgaWYgKCFib3QpIHJldHVybiByZWNvcmQoZmFsc2UsICdcdThGRDhcdTZDQTFcdTU4NkJcdTY3M0FcdTU2NjhcdTRFQkEgUVEgXHU1M0Y3JylcclxuICAgICAgLy8gXHU4QkZCXHU4RkRCXHU3QTBCXHU1MjE3XHU4ODY4XHU1RkM1XHU5ODdCXHU5NzYwXHU2M0E3XHU1MjM2XHU1M0YwXHVGRjFBXHU1QjgzXHU2Q0ExXHU1NzI4XHU4REQxXHU2NUY2XHU1MTQ4XHU3RUQ5XHU1MUZBXHU2NjBFXHU3ODZFXHU1MzlGXHU1NkUwXHVGRjBDXHU1MjJCXHU2MjhBIGZldGNoIFx1NzY4NFx1NUU5NVx1NUM0Mlx1NjJBNVx1OTUxOVx1NzZGNFx1NjNBNVx1NzUyOVx1N0VEOVx1NEUzQlx1NEVCQVxyXG4gICAgICBpZiAoIShhd2FpdCB3ZWJ1aS5ydW5uaW5nKCkpKSB7XHJcbiAgICAgICAgcmV0dXJuIHJlY29yZChcclxuICAgICAgICAgIGZhbHNlLFxyXG4gICAgICAgICAgcGVuZGluZyA/ICdTbm93THVtYSBcdTZCNjNcdTU3MjhcdTU0MkZcdTUyQThcdUZGMUFcdTdCNDlcdTYzQTdcdTUyMzZcdTUzRjBcdThENzdcdTY3NjVcdTUxOERcdTYzQTVcdTUxNjUnIDogJ1Nub3dMdW1hIFx1NjcyQVx1NTQyRlx1NTJBOFx1RkYxQVx1NTE0OFx1NTQyRlx1NTJBOCBTbm93THVtYSBcdTUxOERcdTYzQTVcdTUxNjUnLFxyXG4gICAgICAgIClcclxuICAgICAgfVxyXG4gICAgICBsZXQgbGlzdDogU25vd0x1bWFQcm9jZXNzW11cclxuICAgICAgdHJ5IHtcclxuICAgICAgICBsaXN0ID0gYXdhaXQgd2VidWkucHJvY2Vzc2VzKClcclxuICAgICAgfSBjYXRjaCAoZXJyb3IpIHtcclxuICAgICAgICByZXR1cm4gcmVjb3JkKGZhbHNlLCBgXHU4QkZCXHU0RTBEXHU1MjMwIFFRIFx1OEZEQlx1N0EwQlx1NTIxN1x1ODg2OFx1RkYxQSR7ZGVzY3JpYmVQcm9jZXNzTGlzdEVycm9yKGVycm9yKX1gKVxyXG4gICAgICB9XHJcbiAgICAgIC8vIFNub3dMdW1hIFx1NzY4NFx1OEQyNlx1NTNGN1x1N0YxM1x1NUI1OFx1NTNFQVx1NTcyOFx1NUI4M1x1ODFFQVx1NURGMVx1ODlDOVx1NUY5N1x1MzAwQ1x1ODEwRlx1MzAwRFx1NjVGNlx1NjI0RFx1NTIzN1x1NjVCMFx1RkYxQVFRIFx1OTAwMFx1NTFGQVx1NTE4RFx1NzY3Qlx1NUY1NVx1NTQwRVx1NTNFRlx1ODBGRFx1NEUwMFx1NzZGNFx1N0VEOVx1NjVFN1x1NzY4NCBudWxsXHUzMDAyXHJcbiAgICAgIC8vIFx1NkNBMVx1OEJBNFx1NTFGQVx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1MzAwMVx1NTNDOFx1NjcwOVx1OEJBNFx1NEUwRFx1NTFGQVx1NTNGN1x1NzY4NFx1OEZEQlx1N0EwQlx1NjVGNlx1RkYwQ1x1NTE0OFx1OEJBOVx1NjNBN1x1NTIzNlx1NTNGMFx1OTAxMFx1NEUyQVx1OTFDRFx1NjVCMFx1NjNBMlx1NkQ0Qlx1RkYwQ1x1NTE4RFx1NjMxMVx1MzAwMlxyXG4gICAgICBpZiAoIWxpc3Quc29tZSgoaXRlbSkgPT4gaXRlbS51aW4gPT09IGJvdCkgJiYgbGlzdC5zb21lKChpdGVtKSA9PiAhaXRlbS51aW4pKSB7XHJcbiAgICAgICAgbGlzdCA9IGF3YWl0IFByb21pc2UuYWxsKFxyXG4gICAgICAgICAgbGlzdC5tYXAoYXN5bmMgKGl0ZW0pID0+IHtcclxuICAgICAgICAgICAgaWYgKGl0ZW0udWluKSByZXR1cm4gaXRlbVxyXG4gICAgICAgICAgICB0cnkge1xyXG4gICAgICAgICAgICAgIHJldHVybiAoYXdhaXQgd2VidWkucmVmcmVzaFByb2Nlc3MoaXRlbS5waWQpKSA/PyBpdGVtXHJcbiAgICAgICAgICAgIH0gY2F0Y2gge1xyXG4gICAgICAgICAgICAgIHJldHVybiBpdGVtXHJcbiAgICAgICAgICAgIH1cclxuICAgICAgICAgIH0pLFxyXG4gICAgICAgIClcclxuICAgICAgfVxyXG4gICAgICBsZXQgcHJvYzogU25vd0x1bWFQcm9jZXNzIHwgbnVsbCA9IG51bGxcclxuICAgICAgbGV0IHJlYXNvbiA9ICcnXHJcbiAgICAgIGlmICh0eXBlb2YgcGlkID09PSAnbnVtYmVyJyAmJiBwaWQgPiAwKSB7XHJcbiAgICAgICAgLy8gXHU1NDExXHU1QkZDXHU5MDEwXHU4ODRDXHU2M0E1XHU1MTY1XHVGRjFBXHU1M0VBXHU4QkE0XHU3NTI4XHU2MjM3XHU3MEI5XHU3Njg0XHU5MEEzXHU0RTAwXHU0RTJBXHU4RkRCXHU3QTBCXHVGRjBDXHU0RTBEXHU1MThEXHU2MzA5XHU1M0Y3XHU5MUNEXHU2NUIwXHU2MzExXHJcbiAgICAgICAgY29uc3QgZm91bmQgPSBsaXN0LmZpbmQoKGl0ZW0pID0+IGl0ZW0ucGlkID09PSBwaWQpXHJcbiAgICAgICAgaWYgKCFmb3VuZCkgcmV0dXJuIHJlY29yZChmYWxzZSwgYFx1OEZEQlx1N0EwQiAke3BpZH0gXHU1REYyXHU3RUNGXHU0RTBEXHU1NzI4XHU0RTg2XHVGRjBDXHU1MjM3XHU2NUIwXHU1MjE3XHU4ODY4XHU1MThEXHU4QkQ1YClcclxuICAgICAgICBpZiAoIWZvdW5kLnVpbikgcmV0dXJuIHJlY29yZChmYWxzZSwgJ1x1OEZEOVx1NEUyQVx1OEZEQlx1N0EwQlx1OEJBNFx1NEUwRFx1NTFGQVx1NzY3Qlx1NUY1NVx1NzY4NFx1NTNGN1x1RkYxQlx1NTE0OFx1NzY3Qlx1NUY1NVx1NTJBOVx1NzQwNlx1NTNGN1x1RkYwQ1x1N0I0OSBTbm93THVtYSBcdThCQzZcdTUyMkJcdTU0MEVcdTUxOERcdThCRDUnKVxyXG4gICAgICAgIGlmIChmb3VuZC51aW4gIT09IGJvdCkgcmV0dXJuIHJlY29yZChmYWxzZSwgYFx1OEZEOVx1NEUyQVx1OEZEQlx1N0EwQlx1NzY3Qlx1NUY1NVx1NzY4NFx1NjYyRiAke2ZvdW5kLnVpbn1cdUZGMENcdTRFMERcdTY2MkZcdTUyQTlcdTc0MDZcdTUzRjcgJHtib3R9YClcclxuICAgICAgICBwcm9jID0gZm91bmRcclxuICAgICAgfSBlbHNlIHtcclxuICAgICAgICBjb25zdCBwaWNrID0gcGlja0JvdFByb2Nlc3MobGlzdCwgYm90KVxyXG4gICAgICAgIHByb2MgPSBwaWNrLnByb2NcclxuICAgICAgICByZWFzb24gPSBwaWNrLnJlYXNvblxyXG4gICAgICB9XHJcbiAgICAgIGlmICghcHJvYykgcmV0dXJuIHJlY29yZChmYWxzZSwgcmVhc29uKVxyXG4gICAgICByZW1lbWJlckJvdE5pY2tuYW1lKFtwcm9jXSlcclxuICAgICAgLy8gXHU1NDBDXHU0RTAwXHU2NUY2XHU5NUY0XHU1M0VBXHU0RkREXHU3NTU5XHU0RTAwXHU0RTJBXHU2M0E1XHU1MTY1XHVGRjFBXHU2M0E1XHU1MTY1XHU1MjREXHU1MTQ4XHU2NEE0XHU5NTAwXHU5NjY0XHU3NkVFXHU2ODA3XHU4RkRCXHU3QTBCXHU1OTE2XHU2MjQwXHU2NzA5XHU1REYyXHU2M0E1XHU1MTY1XHU3Njg0XHU4RkRCXHU3QTBCXHJcbiAgICAgIGNvbnN0IHN0YWxlID0gbmV3IFNldDxudW1iZXI+KClcclxuICAgICAgZm9yIChjb25zdCBpdGVtIG9mIGxpc3QpIHtcclxuICAgICAgICBpZiAoKGl0ZW0uaW5qZWN0ZWQgfHwgaXRlbS5jb25uZWN0ZWQpICYmIGl0ZW0ucGlkICE9PSBwcm9jLnBpZCkgc3RhbGUuYWRkKGl0ZW0ucGlkKVxyXG4gICAgICB9XHJcbiAgICAgIGZvciAoY29uc3Qgb2xkUGlkIG9mIHN0YWxlKSB7XHJcbiAgICAgICAgdHJ5IHtcclxuICAgICAgICAgIGNvbnN0IHVuZG9uZSA9IGF3YWl0IHdlYnVpLnVubG9hZChvbGRQaWQpXHJcbiAgICAgICAgICBpZiAoIXVuZG9uZS5vaykge1xyXG4gICAgICAgICAgICByZXR1cm4gcmVjb3JkKFxyXG4gICAgICAgICAgICAgIGZhbHNlLFxyXG4gICAgICAgICAgICAgIGBcdTUyMDdcdTYzNjJcdTUyQTlcdTc0MDZcdTUzRjdcdTU5MzFcdThEMjVcdUZGMUFcdTY0QTRcdTk1MDAgcGlkICR7b2xkUGlkfSBcdTc2ODRcdTYzQTVcdTUxNjVcdTZDQTFcdTYyMTBcdTUyOUZcdUZGMDgke3VuZG9uZS5tZXNzYWdlfVx1RkYwOVx1RkYwQ1x1NjcyQ1x1NkIyMVx1NkNBMVx1NjcwOVx1NjNBNVx1NTE2NVx1NjVCMFx1NTNGN2AsXHJcbiAgICAgICAgICAgIClcclxuICAgICAgICAgIH1cclxuICAgICAgICAgIGlmIChwZW5kaW5nVmVyaWZ5ID09PSBvbGRQaWQpIHBlbmRpbmdWZXJpZnkgPSBudWxsXHJcbiAgICAgICAgICBpZiAobGFzdEluamVjdGVkUGlkID09PSBvbGRQaWQpIGxhc3RJbmplY3RlZFBpZCA9IG51bGxcclxuICAgICAgICAgIGxvZy5pbmZvKGBcdTUyMDdcdTYzNjJcdTUyQTlcdTc0MDZcdTUzRjdcdUZGMUFcdTVERjJcdTY0QTRcdTk1MDAgcGlkICR7b2xkUGlkfSBcdTc2ODRcdTYzQTVcdTUxNjVgKVxyXG4gICAgICAgIH0gY2F0Y2ggKGVycm9yKSB7XHJcbiAgICAgICAgICByZXR1cm4gcmVjb3JkKFxyXG4gICAgICAgICAgICBmYWxzZSxcclxuICAgICAgICAgICAgYFx1NTIwN1x1NjM2Mlx1NTJBOVx1NzQwNlx1NTNGN1x1NTkzMVx1OEQyNVx1RkYxQVx1NjRBNFx1OTUwMCBwaWQgJHtvbGRQaWR9IFx1NzY4NFx1NjNBNVx1NTE2NVx1NTFGQVx1OTUxOVx1RkYwOCR7KGVycm9yIGFzIEVycm9yKS5tZXNzYWdlfVx1RkYwOVx1RkYwQ1x1NjcyQ1x1NkIyMVx1NkNBMVx1NjcwOVx1NjNBNVx1NTE2NVx1NjVCMFx1NTNGN2AsXHJcbiAgICAgICAgICApXHJcbiAgICAgICAgfVxyXG4gICAgICB9XHJcbiAgICAgIGlmIChwcm9jLmluamVjdGVkICYmIHByb2MuY29ubmVjdGVkKSB7XHJcbiAgICAgICAgbGFzdEluamVjdGVkUGlkID0gcHJvYy5waWRcclxuICAgICAgICBsYXN0QXR0YWNoID0geyBhdDogRGF0ZS5ub3coKSwgb2s6IHRydWUsIG1lc3NhZ2U6IGBcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdUZGMDhwaWQgJHtwcm9jLnBpZH1cdUZGMDlcdTVERjJcdTYzQTVcdTUxNjVgIH1cclxuICAgICAgICByZXR1cm4gbGFzdEF0dGFjaFxyXG4gICAgICB9XHJcbiAgICAgIHRyeSB7XHJcbiAgICAgICAgY29uc3QgcmVzdWx0ID0gYXdhaXQgd2VidWkubG9hZChwcm9jLnBpZClcclxuICAgICAgICBpZiAocmVzdWx0Lm9rKSBsYXN0SW5qZWN0ZWRQaWQgPSBwcm9jLnBpZFxyXG4gICAgICAgIHJldHVybiByZWNvcmQocmVzdWx0Lm9rLCByZXN1bHQub2sgPyBgXHU1REYyXHU2M0E1XHU1MTY1IFFRIFx1OEZEQlx1N0EwQlx1RkYwOHBpZCAke3Byb2MucGlkfVx1RkYwOWAgOiBgXHU2M0E1XHU1MTY1XHU1OTMxXHU4RDI1XHVGRjFBJHtyZXN1bHQubWVzc2FnZX1gKVxyXG4gICAgICB9IGNhdGNoIChlcnJvcikge1xyXG4gICAgICAgIHJldHVybiByZWNvcmQoZmFsc2UsIGBcdTYzQTVcdTUxNjVcdTU5MzFcdThEMjVcdUZGMUEkeyhlcnJvciBhcyBFcnJvcikubWVzc2FnZX1gKVxyXG4gICAgICB9XHJcbiAgICB9LFxyXG4gICAgYXN5bmMgdW5sb2FkTGFzdChwaWQ/OiBudW1iZXIpOiBQcm9taXNlPFNub3dMdW1hUmVzdWx0PiB7XHJcbiAgICAgIGxldCB0YXJnZXQgPSB0eXBlb2YgcGlkID09PSAnbnVtYmVyJyAmJiBwaWQgPiAwID8gcGlkIDogbGFzdEluamVjdGVkUGlkXHJcbiAgICAgIGlmICghdGFyZ2V0KSB7XHJcbiAgICAgICAgLy8gXHU2Q0ExXHU2NzA5XHU2NzJDXHU2QjIxXHU4QkIwXHU1RjU1XHVGRjA4XHU2QkQ0XHU1OTgyXHU2NjJGXHU0RTBBXHU2QjIxXHU0RjFBXHU4QkREXHU2M0E1XHU1MTY1XHU3Njg0XHVGRjA5XHVGRjFBXHU2MzA5XHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU2MjdFXHU5MEEzXHU0RTJBXHU1REYyXHU2M0E1XHU1MTY1XHU3Njg0XHU4RkRCXHU3QTBCXHJcbiAgICAgICAgdHJ5IHtcclxuICAgICAgICAgIGNvbnN0IGxpc3QgPSBhd2FpdCB3ZWJ1aS5wcm9jZXNzZXMoKVxyXG4gICAgICAgICAgY29uc3QgYm90ID0gYm90UVEoKVxyXG4gICAgICAgICAgY29uc3QgZm91bmQgPSBsaXN0LmZpbmQoKGl0ZW0pID0+IGl0ZW0udWluID09PSBib3QgJiYgKGl0ZW0uaW5qZWN0ZWQgfHwgaXRlbS5jb25uZWN0ZWQpKVxyXG4gICAgICAgICAgdGFyZ2V0ID0gZm91bmQ/LnBpZCA/PyAwXHJcbiAgICAgICAgfSBjYXRjaCAoZXJyb3IpIHtcclxuICAgICAgICAgIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogYFx1OEJGQlx1NEUwRFx1NTIzMCBRUSBcdThGREJcdTdBMEJcdTUyMTdcdTg4NjhcdUZGMUEke2Rlc2NyaWJlUHJvY2Vzc0xpc3RFcnJvcihlcnJvcil9YCB9XHJcbiAgICAgICAgfVxyXG4gICAgICB9XHJcbiAgICAgIGlmICghdGFyZ2V0KSByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6ICdcdTZDQTFcdTY3MDlcdTUzRUZcdTY0QTRcdTk1MDBcdTc2ODRcdTYzQTVcdTUxNjVcdUZGMUFcdTUxNDhcdTU3MjhcdTdCMkMgMyBcdTZCNjVcdTYzQTVcdTUxNjVcdTUyQTlcdTc0MDZcdTUzRjcnIH1cclxuICAgICAgdHJ5IHtcclxuICAgICAgICBjb25zdCByZXN1bHQgPSBhd2FpdCB3ZWJ1aS51bmxvYWQodGFyZ2V0KVxyXG4gICAgICAgIGlmIChyZXN1bHQub2spIHtcclxuICAgICAgICAgIHBlbmRpbmdWZXJpZnkgPSBudWxsXHJcbiAgICAgICAgICBpZiAobGFzdEluamVjdGVkUGlkID09PSB0YXJnZXQpIGxhc3RJbmplY3RlZFBpZCA9IG51bGxcclxuICAgICAgICAgIGxhc3RBdHRhY2ggPSB7IGF0OiBEYXRlLm5vdygpLCBvazogZmFsc2UsIG1lc3NhZ2U6IGBcdTVERjJcdTY0QTRcdTk1MDAgcGlkICR7dGFyZ2V0fSBcdTc2ODRcdTYzQTVcdTUxNjVgIH1cclxuICAgICAgICAgIGxvZy5pbmZvKGxhc3RBdHRhY2gubWVzc2FnZSlcclxuICAgICAgICB9IGVsc2Uge1xyXG4gICAgICAgICAgbG9nLndhcm4oYFx1NjRBNFx1OTUwMCBwaWQgJHt0YXJnZXR9IFx1NzY4NFx1NjNBNVx1NTE2NVx1NTkzMVx1OEQyNVx1RkYxQSR7cmVzdWx0Lm1lc3NhZ2UgfHwgJ1x1NjRBNFx1OTUwMFx1NTkzMVx1OEQyNSd9YClcclxuICAgICAgICB9XHJcbiAgICAgICAgcmV0dXJuIHJlc3VsdFxyXG4gICAgICB9IGNhdGNoIChlcnJvcikge1xyXG4gICAgICAgIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogYFx1NjRBNFx1OTUwMFx1NjNBNVx1NTE2NVx1NTkzMVx1OEQyNVx1RkYxQSR7KGVycm9yIGFzIEVycm9yKS5tZXNzYWdlfWAgfVxyXG4gICAgICB9XHJcbiAgICB9LFxyXG4gICAgcmVjb25jaWxlQXR0YWNoLFxyXG4gICAgYXN5bmMgY29uZmlybUxvZ2luKHVpbjogc3RyaW5nKTogUHJvbWlzZTxib29sZWFuPiB7XHJcbiAgICAgIGNvbnN0IGJvdCA9IGJvdFFRKClcclxuICAgICAgY29uc3QgcGVuZCA9IHBlbmRpbmdWZXJpZnlcclxuICAgICAgaWYgKFN0cmluZyh1aW4pID09PSBib3QpIHtcclxuICAgICAgICBpZiAocGVuZCAhPT0gbnVsbCkge1xyXG4gICAgICAgICAgcGVuZGluZ1ZlcmlmeSA9IG51bGxcclxuICAgICAgICAgIGxhc3RBdHRhY2ggPSB7IGF0OiBEYXRlLm5vdygpLCBvazogdHJ1ZSwgbWVzc2FnZTogYFx1NURGMlx1NjgzOFx1NUJGOVx1RkYxQXBpZCAke3BlbmR9IFx1NzY3Qlx1NUY1NVx1NzY4NFx1NUMzMVx1NjYyRlx1NjczQVx1NTY2OFx1NEVCQVx1NTNGNyAke2JvdH1gIH1cclxuICAgICAgICAgIGxvZy5pbmZvKGxhc3RBdHRhY2gubWVzc2FnZSlcclxuICAgICAgICB9XHJcbiAgICAgICAgcmV0dXJuIHRydWVcclxuICAgICAgfVxyXG4gICAgICBwZW5kaW5nVmVyaWZ5ID0gbnVsbFxyXG4gICAgICBsZXQgdW5kb25lID0gZmFsc2VcclxuICAgICAgaWYgKHBlbmQgIT09IG51bGwpIHtcclxuICAgICAgICBpZiAobGFzdEluamVjdGVkUGlkID09PSBwZW5kKSBsYXN0SW5qZWN0ZWRQaWQgPSBudWxsXHJcbiAgICAgICAgdHJ5IHtcclxuICAgICAgICAgIHVuZG9uZSA9IChhd2FpdCB3ZWJ1aS51bmxvYWQocGVuZCkpLm9rXHJcbiAgICAgICAgfSBjYXRjaCAoZXJyb3IpIHtcclxuICAgICAgICAgIGxvZy53YXJuKCdcdTY0QTRcdTk1MDBcdTYzQTVcdTUxNjVcdTU5MzFcdThEMjVcdUZGMUEnLCAoZXJyb3IgYXMgRXJyb3IpLm1lc3NhZ2UpXHJcbiAgICAgICAgfVxyXG4gICAgICB9XHJcbiAgICAgIGNvbnN0IHRhaWwgPSBwZW5kID09PSBudWxsID8gJycgOiB1bmRvbmUgPyAnXHVGRjBDXHU1RTc2XHU2NEE0XHU5NTAwXHU0RTg2XHU2M0E1XHU1MTY1JyA6IGBcdUZGMUJwaWQgJHtwZW5kfSBcdTc2ODRcdTYzQTVcdTUxNjVcdTY0QTRcdTRFMERcdTYzODlcdUZGMENcdTkxQ0RcdTU0MkZcdTkwQTNcdTRFMkEgUVEgXHU1QzMxXHU2Q0ExXHU0RTg2YFxyXG4gICAgICByZXR1cm4gcmVjb3JkKGZhbHNlLCBgXHU4RkRFXHU0RTBBXHU3Njg0XHU2NjJGICR7dWluIHx8ICdcdTY3MkFcdTc3RTVcdTUzRjcnfVx1RkYwQ1x1NEUwRFx1NjYyRlx1NjczQVx1NTY2OFx1NEVCQVx1NTNGNyAke2JvdH1cdUZGMENcdTVERjJcdTY1QURcdTVGMDBcdTRFMERcdTc1Mjgke3RhaWx9YCkub2tcclxuICAgIH0sXHJcbiAgICBsb2dpblN0YXRlKCk6IHsgb2s6IGJvb2xlYW47IG1lc3NhZ2U6IHN0cmluZzsgY29kZTogc3RyaW5nIH0ge1xyXG4gICAgICByZXR1cm4gd2VidWkubG9naW5TdGF0ZSgpXHJcbiAgICB9LFxyXG4gICAgcGFzc3dvcmQoKTogc3RyaW5nIHtcclxuICAgICAgcmV0dXJuIG9wdGlvbnMucGFzc3dvcmQoKVxyXG4gICAgfSxcclxuICAgIGFzeW5jIHJlc2V0UGFzc3dvcmQoKTogUHJvbWlzZTxTbm93THVtYVJlc3VsdD4ge1xyXG4gICAgICBjb25zdCBpbnN0ID0gZGV0ZWN0SW5zdGFsbChkaXIoKSlcclxuICAgICAgaWYgKCFpbnN0Lmluc3RhbGxlZCkgcmV0dXJuIHsgb2s6IGZhbHNlLCBtZXNzYWdlOiBpbnN0LnJlYXNvbiB9XHJcbiAgICAgIGlmIChjaGlsZCkge1xyXG4gICAgICAgIHRyeSB7XHJcbiAgICAgICAgICBjaGlsZC5raWxsKClcclxuICAgICAgICB9IGNhdGNoIHtcclxuICAgICAgICAgIC8vIFx1NURGMlx1N0VDRlx1OTAwMFx1NEU4NlxyXG4gICAgICAgIH1cclxuICAgICAgfSBlbHNlIGlmIChhd2FpdCB3ZWJ1aS5ydW5uaW5nKCkpIHtcclxuICAgICAgICAvLyBcdTRFMERcdTY2MkZcdTYzRDJcdTRFRjZcdTU0MkZcdTUyQThcdTc2ODRcdUZGMUFcdTc4NkVcdThCQTRcdTUzNjBcdTc3NDBcdTYzQTdcdTUyMzZcdTUzRjBcdTdBRUZcdTUzRTNcdTc2ODRcdTVDMzFcdTY2MkZcdTkxNERcdTdGNkVcdTc2RUVcdTVGNTVcdTkxQ0NcdTkwQTNcdTRFRkRcdUZGMENcdTYyNERcdTY1NjJcdTUwNUNcdTVCODNcclxuICAgICAgICBjb25zdCBwaWQgPSBhd2FpdCBmaW5kUnVubmluZ1BpZCgpXHJcbiAgICAgICAgaWYgKCFwaWQpIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogJ1x1NjcwOVx1NEUwMFx1NEUyQSBTbm93THVtYSBcdTU3MjhcdThGRDBcdTg4NENcdUZGMENcdTRGNDZcdTRFMERcdTY2MkZcdTkxNERcdTdGNkVcdTc2RUVcdTVGNTVcdTkxQ0NcdTkwQTNcdTRFRkRcdUZGMENcdTZDQTFcdTZDRDVcdTY2RkZcdTRGNjBcdTkxQ0RcdTdGNkUnIH1cclxuICAgICAgICB0cnkge1xyXG4gICAgICAgICAgcHJvY2Vzcy5raWxsKHBpZClcclxuICAgICAgICB9IGNhdGNoIChlcnJvcikge1xyXG4gICAgICAgICAgcmV0dXJuIHsgb2s6IGZhbHNlLCBtZXNzYWdlOiBgXHU1MDVDXHU0RTBEXHU2Mzg5XHU2QjYzXHU1NzI4XHU4RkQwXHU4ODRDXHU3Njg0IFNub3dMdW1hXHVGRjFBJHsoZXJyb3IgYXMgRXJyb3IpLm1lc3NhZ2V9YCB9XHJcbiAgICAgICAgfVxyXG4gICAgICB9XHJcbiAgICAgIGZvciAobGV0IGkgPSAwOyBpIDwgMjAgJiYgKGF3YWl0IHdlYnVpLnJ1bm5pbmcoKSk7IGkgKz0gMSkgYXdhaXQgc2xlZXAoNTAwKVxyXG4gICAgICB0cnkge1xyXG4gICAgICAgIHVubGlua1N5bmMoam9pbihpbnN0LmRpciwgJ2NvbmZpZycsICd3ZWJ1aS5qc29uJykpXHJcbiAgICAgIH0gY2F0Y2gge1xyXG4gICAgICAgIC8vIFx1NjcyQ1x1Njc2NVx1NUMzMVx1NkNBMVx1NjcwOVxyXG4gICAgICB9XHJcbiAgICAgIHdlYnVpLnJlc2V0VG9rZW4oKVxyXG4gICAgICBvcHRpb25zLnNhdmVQYXNzd29yZChnZW5lcmF0ZVBhc3N3b3JkKCksIHRydWUpXHJcbiAgICAgIHJldHVybiBzdGFydE9uY2UoKVxyXG4gICAgfSxcclxuICAgIGRpc3Bvc2UoKTogdm9pZCB7XHJcbiAgICAgIGNvbnN0IHByb2MgPSBjaGlsZFxyXG4gICAgICBjaGlsZCA9IG51bGxcclxuICAgICAgaWYgKCFwcm9jIHx8IHByb2MuZXhpdENvZGUgIT09IG51bGwpIHJldHVyblxyXG4gICAgICB0cnkge1xyXG4gICAgICAgIHByb2Mua2lsbCgpXHJcbiAgICAgICAgbG9nLmluZm8oJ1x1NjNEMlx1NEVGNlx1NjUzNlx1NUMzRVx1RkYxQVx1NURGMlx1NTA1Q1x1NjM4OVx1ODFFQVx1NURGMVx1NTQyRlx1NTJBOFx1NzY4NCBTbm93THVtYScpXHJcbiAgICAgIH0gY2F0Y2gge1xyXG4gICAgICAgIC8vIFx1OEZEQlx1N0EwQlx1NURGMlx1N0VDRlx1ODFFQVx1NURGMVx1OTAwMFx1NTFGQVx1NEU4NlxyXG4gICAgICB9XHJcbiAgICB9LFxyXG4gICAgZ2V0IG93bnNQcm9jZXNzKCk6IGJvb2xlYW4ge1xyXG4gICAgICByZXR1cm4gQm9vbGVhbihjaGlsZClcclxuICAgIH0sXHJcbiAgICBnZXQgbGFzdEF0dGFjaCgpOiBBdHRhY2hSZXN1bHQge1xyXG4gICAgICByZXR1cm4gbGFzdEF0dGFjaFxyXG4gICAgfSxcclxuICAgIGdldCBib3ROaWNrbmFtZSgpOiBzdHJpbmcge1xyXG4gICAgICByZXR1cm4gYm90Tmlja25hbWVcclxuICAgIH0sXHJcbiAgICBnZXQgd2VidWlVcmwoKTogc3RyaW5nIHtcclxuICAgICAgcmV0dXJuIGAke3dlYnVpLmJhc2UoKX0vYFxyXG4gICAgfSxcclxuICB9XHJcbn1cclxuIiwgIi8vIEx1bWEgXHUwMEI3IFNub3dMdW1hIFx1NjNBN1x1NTIzNlx1NTNGMFx1RkYwOFdlYlVJXHVGRjA5XHU1QkEyXHU2MjM3XHU3QUVGXHVGRjFBXHU3NjdCXHU1RjU1XHU2MzYyIHRva2VuXHUzMDAxXHU4QkZCIFFRIFx1OEZEQlx1N0EwQlx1NTIxN1x1ODg2OFx1MzAwMVx1NkNFOFx1NTE2NSAvIFx1NjRBNFx1OTUwMFx1NkNFOFx1NTE2NVx1MzAwMlxyXG4vL1xyXG4vLyBcdTUzRUFcdTU3MjggMTI3LjAuMC4xOjx3ZWJ1aVBvcnQ+IFx1NEUwQVx1NTQ4Q1x1NjcyQ1x1NjczQVx1NzY4NCBTbm93THVtYSBcdThCRjRcdThCRERcdUZGMENcdTRFMERcdTc4QjBcdTVCODNcdTc2ODRcdTc1MjhcdTYyMzdcdTUzNEZcdThCQUVcdUZGMDhcdTU0MENcdTYxMEZcdTRFMEVcdTU0MjZcdTc1MzFcdTRFM0JcdTRFQkFcdTUxQjNcdTVCOUFcdUZGMDlcdTMwMDJcclxuLy8gXHU1QkM2XHU3ODAxXHU3NTMxXHU2M0QyXHU0RUY2XHU3NTFGXHU2MjEwXHU1RTc2XHU0RkREXHU1QjU4XHVGRjA4XHU3QjJDXHU0RTAwXHU2QjIxXHU1NDJGXHU1MkE4IFNub3dMdW1hIFx1NjVGNlx1OTAxQVx1OEZDNyBTTk9XTFVNQV9XRUJVSV9CT09UU1RSQVBfUEFTU1dPUkQgXHU0RUE0XHU3RUQ5XHU1QjgzXHVGRjA5XHVGRjBDXHJcbi8vIFx1NjI0MFx1NEVFNVx1OEZEOVx1OTFDQ1x1NTNFQVx1N0JBMVx1MzAwQ1x1NjJGRlx1NUJDNlx1NzgwMVx1NjM2MiB0b2tlblx1MzAwRFx1RkYwQ3Rva2VuIFx1OEZDN1x1NjcxRlx1NjIxNlx1NUJDNlx1NzgwMVx1NTNEOFx1NEU4Nlx1NUMzMVx1OTFDRFx1NjVCMFx1NzY3Qlx1NUY1NVx1MzAwMlxyXG5cclxuaW1wb3J0IHsgcmVnaXN0ZXJTZWNyZXQgfSBmcm9tICcuLi8uLi9jb3JlL3JlZGFjdC5qcydcclxuXHJcbi8qKiBcdTYzQTdcdTUyMzZcdTUzRjBcdTkxQ0NcdTRFMDBcdTRFMkEgUVEgXHU4RkRCXHU3QTBCXHU3Njg0XHU3MkI2XHU2MDAxXHVGRjA4XHU1QjU3XHU2QkI1XHU4OEMxXHU1MjZBXHU4MUVBIC9hcGkvcHJvY2Vzc2VzXHVGRjA5XHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgU25vd0x1bWFQcm9jZXNzIHtcclxuICAvKiogXHU4RkRCXHU3QTBCXHU1M0Y3XHUzMDAyICovXHJcbiAgcGlkOiBudW1iZXJcclxuICAvKiogXHU4RkRCXHU3QTBCXHU1NDBEXHVGRjA4XHU0RTAwXHU4MjJDXHU2NjJGIFFRLmV4ZVx1RkYwOVx1MzAwMiAqL1xyXG4gIG5hbWU6IHN0cmluZ1xyXG4gIC8qKiBTbm93THVtYSBcdTVERjJcdTdFQ0ZcdTYyOEFcdThGRDlcdTRFMkFcdThGREJcdTdBMEIgaG9vayBcdTRFMEFcdTRFODZcdTMwMDIgKi9cclxuICBpbmplY3RlZDogYm9vbGVhblxyXG4gIC8qKiBob29rIFx1NEU0Qlx1NTQwRVx1NzY4NFx1OEZERVx1NjNBNVx1NjYyRlx1NTQyNlx1NkI2M1x1NUUzOFx1MzAwMiAqL1xyXG4gIGNvbm5lY3RlZDogYm9vbGVhblxyXG4gIC8qKiBcdThGRDlcdTRFMkFcdThGREJcdTdBMEJcdTkxQ0NcdTc2ODQgUVEgXHU1REYyXHU3RUNGXHU3NjdCXHU1RjU1XHUzMDAyICovXHJcbiAgbG9nZ2VkSW46IGJvb2xlYW5cclxuICAvKiogU25vd0x1bWEgXHU3RUQ5XHU3Njg0XHU1MzlGXHU1OUNCXHU3MkI2XHU2MDAxXHU2NTg3XHU1QjU3XHUzMDAyICovXHJcbiAgc3RhdHVzOiBzdHJpbmdcclxuICAvKiogU25vd0x1bWEgXHU3RUQ5XHU3Njg0XHU5NTE5XHU4QkVGXHVGRjA4XHU2Q0ExXHU2NzA5XHU1QzMxXHU2NjJGXHU3QTdBXHU0RTMyXHVGRjA5XHUzMDAyICovXHJcbiAgZXJyb3I6IHN0cmluZ1xyXG4gIC8qKiBcdTc2N0JcdTVGNTVcdTc2ODQgUVEgXHU1M0Y3XHVGRjFCXHU4QkE0XHU0RTBEXHU1MUZBXHU2NzY1XHU2NjJGXHU3QTdBXHU0RTMyXHUzMDAyICovXHJcbiAgdWluOiBzdHJpbmdcclxuICAvKiogXHU2NjM1XHU3OUYwXHUzMDAyICovXHJcbiAgbmlja25hbWU6IHN0cmluZ1xyXG59XHJcblxyXG4vKiogXHU2M0E3XHU1MjM2XHU1M0YwXHU1QkEyXHU2MjM3XHU3QUVGXHU5NzAwXHU4OTgxXHU3Njg0XHU4RjkzXHU1MTY1XHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgU25vd0x1bWFXZWJVaU9wdGlvbnMge1xyXG4gIC8qKiBcdTYzQTdcdTUyMzZcdTUzRjBcdTdBRUZcdTUzRTNcdUZGMDhcdTczQjBcdTUzRDZcdUZGMENcdTk3NjJcdTY3N0ZcdTY1MzlcdTRFODZcdTRFMERcdTc1MjhcdTkxQ0RcdTVFRkFcdUZGMDlcdTMwMDIgKi9cclxuICBwb3J0OiAoKSA9PiBudW1iZXJcclxuICAvKiogXHU2M0E3XHU1MjM2XHU1M0YwXHU1QkM2XHU3ODAxXHVGRjA4XHU3M0IwXHU1M0Q2XHVGRjA5XHUzMDAyICovXHJcbiAgcGFzc3dvcmQ6ICgpID0+IHN0cmluZ1xyXG59XHJcblxyXG4vKiogXHU2M0E3XHU1MjM2XHU1M0YwXHU1QkEyXHU2MjM3XHU3QUVGXHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgU25vd0x1bWFXZWJVaSB7XHJcbiAgLyoqIFx1NjNBN1x1NTIzNlx1NTNGMFx1NTczMFx1NTc0MFx1RkYwOFx1OTc2Mlx1Njc3Rlx1NEUwQVx1MzAwQ1x1NjI1M1x1NUYwMFx1NjNBN1x1NTIzNlx1NTNGMFx1MzAwRFx1NzUyOFx1RkYwOVx1MzAwMiAqL1xyXG4gIGJhc2UoKTogc3RyaW5nXHJcbiAgLyoqIFx1NzY3Qlx1NUY1NVx1NjM2MiB0b2tlblx1RkYxQlx1NkNBMVx1NUJDNlx1NzgwMSAvIFx1NUJDNlx1NzgwMVx1NEUwRFx1NUJGOVx1NEYxQVx1NjI5Qlx1OTUxOVx1MzAwMiAqL1xyXG4gIGxvZ2luKCk6IFByb21pc2U8c3RyaW5nPlxyXG4gIC8qKiBcdTYzQTdcdTUyMzZcdTUzRjBcdThGREJcdTdBMEJcdTY2MkZcdTU0MjZcdTU3MjhcdUZGMDhcdTgwRkRcdTU2REUgL2FwaS9zdGF0dXMgXHU1QzMxXHU3Qjk3XHVGRjA5XHUzMDAyICovXHJcbiAgcnVubmluZygpOiBQcm9taXNlPGJvb2xlYW4+XHJcbiAgLyoqIFx1NjcwMFx1OEZEMVx1NEUwMFx1NkIyMVx1NURGMlx1NzdFNVx1NzY4NFx1NzY3Qlx1NUY1NVx1N0VEM1x1OEJCQVx1RkYwOFx1NTNFQVx1OEJGQlx1N0YxM1x1NUI1OFx1RkYwQ1x1NEUwRFx1NEYxQVx1ODlFNlx1NTNEMVx1NzcxRlx1NUI5RVx1NzY3Qlx1NUY1NVx1RkYwOVx1MzAwMiAqL1xyXG4gIGxvZ2luU3RhdGUoKTogeyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nOyBjb2RlOiBzdHJpbmcgfVxyXG4gIC8qKiBcdTYyNEJcdTkxQ0NcdTY3MDlcdTZDQTFcdTY3MDlcdThGRDhcdTU3MjhcdTY3MDlcdTY1NDhcdTY3MUZcdTUxODVcdTc2ODRcdTc2N0JcdTVGNTUgdG9rZW5cdUZGMDhcdTU0MEVcdTUzRjBcdTVCRjlcdThEMjZcdTYzNkVcdTZCNjRcdTUxQjNcdTVCOUFcdTgwRkRcdTRFMERcdTgwRkRcdTY3RTVcdThGREJcdTdBMEJcdTUyMTdcdTg4NjhcdUZGMUJcdTZDQTEgdG9rZW4gXHU1QzMxXHU4REYzXHU4RkM3XHVGRjBDXHU3RUREXHU0RTBEXHU4OUU2XHU1M0QxXHU3NjdCXHU1RjU1XHVGRjA5XHUzMDAyICovXHJcbiAgaGFzVG9rZW4oKTogYm9vbGVhblxyXG4gIC8qKiBcdThCRkIgUVEgXHU4RkRCXHU3QTBCXHU1MjE3XHU4ODY4XHUzMDAyICovXHJcbiAgcHJvY2Vzc2VzKCk6IFByb21pc2U8U25vd0x1bWFQcm9jZXNzW10+XHJcbiAgLyoqXHJcbiAgICogXHU4QkE5IFNub3dMdW1hIFx1OTFDRFx1NjVCMFx1NjNBMlx1NkQ0Qlx1NjdEMFx1NEUyQVx1OEZEQlx1N0EwQlx1NzY3Qlx1NUY1NVx1NzY4NFx1OEQyNlx1NTNGN1x1RkYwOFx1NEYxQVx1NUYzQVx1NTIzNlx1NEY1Q1x1NUU5Rlx1NUI4M1x1NzY4NFx1OEQyNlx1NTNGN1x1N0YxM1x1NUI1OFx1RkYwOVx1RkYwQ1x1OEZENFx1NTZERVx1NjcwMFx1NjVCMFx1NzY4NFx1OEZEQlx1N0EwQlx1NEZFMVx1NjA2Rlx1MzAwMlxyXG4gICAqIEBwYXJhbSBwaWQgXHU4RkRCXHU3QTBCXHU1M0Y3XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NzAwXHU2NUIwXHU4RkRCXHU3QTBCXHU0RkUxXHU2MDZGXHVGRjFCXHU2M0E3XHU1MjM2XHU1M0YwXHU2Q0ExXHU3RUQ5XHU1NkRFXHU2NzY1XHU2NUY2XHU2NjJGIG51bGxcdTMwMDJcclxuICAgKi9cclxuICByZWZyZXNoUHJvY2VzcyhwaWQ6IG51bWJlcik6IFByb21pc2U8U25vd0x1bWFQcm9jZXNzIHwgbnVsbD5cclxuICAvKiogXHU3RUQ5XHU2N0QwXHU0RTJBXHU4RkRCXHU3QTBCXHU2Q0U4XHU1MTY1IGhvb2tcdTMwMDIgKi9cclxuICBsb2FkKHBpZDogbnVtYmVyKTogUHJvbWlzZTx7IG9rOiBib29sZWFuOyBtZXNzYWdlOiBzdHJpbmcgfT5cclxuICAvKiogXHU2NEE0XHU5NTAwXHU2N0QwXHU0RTJBXHU4RkRCXHU3QTBCXHU3Njg0XHU2Q0U4XHU1MTY1XHUzMDAyICovXHJcbiAgdW5sb2FkKHBpZDogbnVtYmVyKTogUHJvbWlzZTx7IG9rOiBib29sZWFuOyBtZXNzYWdlOiBzdHJpbmcgfT5cclxuICAvKiogXHU1RkQ4XHU2Mzg5XHU3RjEzXHU1QjU4XHU3Njg0IHRva2VuXHVGRjA4XHU5MUNEXHU1NDJGIFNub3dMdW1hIC8gXHU2NTM5XHU1QkM2XHU3ODAxXHU1NDBFXHU4QzAzXHU3NTI4XHVGRjA5XHUzMDAyICovXHJcbiAgcmVzZXRUb2tlbigpOiB2b2lkXHJcbn1cclxuXHJcbi8qKiB0b2tlbiBcdTY3MDlcdTY1NDhcdTY3MUZcdUZGMUEzMCBcdTUyMDZcdTk0OUZcdTVDMzFcdTkxQ0RcdTY1QjBcdTc2N0JcdTVGNTVcdTRFMDBcdTZCMjFcdUZGMENcdTkwN0ZcdTUxNERcdTYyRkZcdTc3NDBcdThGQzdcdTY3MUYgdG9rZW4gXHU0RTAwXHU3NkY0IDQwMVx1MzAwMiAqL1xyXG5jb25zdCBUT0tFTl9UVEwgPSAzMCAqIDYwXzAwMFxyXG5cclxuLyoqIFx1NzY3Qlx1NUY1NVx1NTkzMVx1OEQyNVx1NTQwRVx1NzY4NFx1NUMwMVx1OTUwMVx1RkYxQVx1NTQwQ1x1NEUwMFx1NUJDNlx1NzgwMVx1MzAwMVx1NTFCN1x1NTM3NFx1NkNBMVx1NTIzMFx1NEU0Qlx1NTI0RFx1NEUwRFx1NTE4RFx1NjI1MyAvYXBpL2xvZ2luXHVGRjA4XHU5NjMyXHU2QjYyXHU2MjhBXHU1QzFEXHU4QkQ1XHU2QjIxXHU2NTcwXHU4MDE3XHU1MTQ5XHVGRjA5XHUzMDAyICovXHJcbmludGVyZmFjZSBMb2dpbkJsb2NrIHtcclxuICAvKiogXHU4OUU2XHU1M0QxXHU1QzAxXHU5NTAxXHU2NUY2XHU3Njg0XHU1QkM2XHU3ODAxXHVGRjFBXHU1QkM2XHU3ODAxXHU2MzYyXHU0RTg2XHU1QzMxXHU4MUVBXHU1MkE4XHU4OUUzXHU5NjY0XHUzMDAyICovXHJcbiAgcGFzc3dvcmQ6IHN0cmluZ1xyXG4gIC8qKiBcdTVDMDFcdTk1MDFcdTUzOUZcdTU2RTBcdTUyMDZcdTdDN0JcdUZGMDhcdTRFMEUgU25vd0x1bWFXZWJVaUVycm9yLmNvZGUgXHU0RTAwXHU4MUY0XHVGRjA5XHUzMDAyICovXHJcbiAgY29kZTogc3RyaW5nXHJcbiAgLyoqIFx1N0VEOVx1NEUzQlx1NEVCQVx1NzcwQlx1NzY4NFx1OEJGNFx1NjYwRVx1MzAwMiAqL1xyXG4gIG1lc3NhZ2U6IHN0cmluZ1xyXG4gIC8qKiBcdTg5RTNcdTk2NjRcdTY1RjZcdTk1RjRcdUZGMDhcdTZCRUJcdTc5RDJcdUZGMDlcdUZGMUJJbmZpbml0eSA9IFx1N0I0OVx1NUJDNlx1NzgwMVx1NTNEOFx1NjZGNFx1NjIxNiByZXNldFRva2VuIFx1NjI0RFx1ODlFM1x1OTY2NFx1MzAwMiAqL1xyXG4gIHVudGlsOiBudW1iZXJcclxufVxyXG5cclxuLyoqIFx1NjNBN1x1NTIzNlx1NTNGMFx1NjNBNVx1NTNFM1x1OEMwM1x1NzUyOFx1NTkzMVx1OEQyNVx1RkYxQXN0YXR1cyBcdTY2MkYgSFRUUCBcdTcyQjZcdTYwMDFcdTc4MDFcdUZGMENjb2RlIFx1NjYyRlx1NjNEMlx1NEVGNlx1ODFFQVx1NURGMVx1NzY4NFx1NTIwNlx1N0M3Qlx1MzAwMiAqL1xyXG5leHBvcnQgY2xhc3MgU25vd0x1bWFXZWJVaUVycm9yIGV4dGVuZHMgRXJyb3Ige1xyXG4gIHJlYWRvbmx5IHN0YXR1czogbnVtYmVyXHJcbiAgcmVhZG9ubHkgY29kZTogc3RyaW5nXHJcblxyXG4gIC8qKlxyXG4gICAqIEBwYXJhbSBtZXNzYWdlIFx1N0VEOVx1NEUzQlx1NEVCQVx1NzcwQlx1NzY4NFx1OEJGNFx1NjYwRVx1MzAwMlxyXG4gICAqIEBwYXJhbSBvcHRpb25zLnN0YXR1cyBIVFRQIFx1NzJCNlx1NjAwMVx1NzgwMVx1RkYwODAgPSBcdTY4MzlcdTY3MkNcdTZDQTFcdThGREVcdTRFMEFcdUZGMDlcdTMwMDJcclxuICAgKiBAcGFyYW0gb3B0aW9ucy5jb2RlIFx1NTIwNlx1N0M3Qlx1RkYxQW5vLXBhc3N3b3JkIC8gbXVzdC1jaGFuZ2UgLyB1bmF1dGhvcml6ZWQgLyBsb2NrZWQgLyBzdGFsZSAvIG9mZmxpbmVcdTMwMDJcclxuICAgKi9cclxuICBjb25zdHJ1Y3RvcihtZXNzYWdlOiBzdHJpbmcsIG9wdGlvbnM6IHsgc3RhdHVzPzogbnVtYmVyOyBjb2RlPzogc3RyaW5nIH0gPSB7fSkge1xyXG4gICAgc3VwZXIobWVzc2FnZSlcclxuICAgIHRoaXMubmFtZSA9ICdTbm93THVtYVdlYlVpRXJyb3InXHJcbiAgICB0aGlzLnN0YXR1cyA9IG9wdGlvbnMuc3RhdHVzID8/IDBcclxuICAgIHRoaXMuY29kZSA9IG9wdGlvbnMuY29kZSA/PyAnJ1xyXG4gIH1cclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NjI4QVx1NEUwMFx1NEUyQSAvYXBpL3Byb2Nlc3NlcyBcdTY3NjFcdTc2RUVcdTg4QzFcdTUyNkFcdTYyMTBcdTk3NjJcdTY3N0ZcdTc1MjhcdTc2ODRcdTdFRDNcdTY3ODRcdTMwMDJcclxuICogQHBhcmFtIGl0ZW0gXHU2M0E3XHU1MjM2XHU1M0YwXHU4RkQ0XHU1NkRFXHU3Njg0XHU1MzlGXHU1OUNCXHU2NzYxXHU3NkVFXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1OEZEQlx1N0EwQlx1NEZFMVx1NjA2Rlx1RkYxQlx1NEUwRFx1NjYyRlx1NUJGOVx1OEM2MVx1NjIxNiBwaWQgXHU0RTBEXHU1NDA4XHU2Q0Q1XHU2NUY2XHU3RUQ5IG51bGxcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIHRvUHJvY2VzcyhpdGVtOiB1bmtub3duKTogU25vd0x1bWFQcm9jZXNzIHwgbnVsbCB7XHJcbiAgaWYgKCFpdGVtIHx8IHR5cGVvZiBpdGVtICE9PSAnb2JqZWN0JykgcmV0dXJuIG51bGxcclxuICBjb25zdCByYXcgPSBpdGVtIGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+XHJcbiAgY29uc3QgcGlkID0gTnVtYmVyKHJhdy5waWQpIHx8IDBcclxuICBpZiAocGlkIDw9IDApIHJldHVybiBudWxsXHJcbiAgY29uc3QgYWNjb3VudCA9IChyYXcuYWNjb3VudCAmJiB0eXBlb2YgcmF3LmFjY291bnQgPT09ICdvYmplY3QnID8gcmF3LmFjY291bnQgOiB7fSkgYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj5cclxuICAvLyBTbm93THVtYSBcdThCQTRcdTRFMERcdTUxRkFcdTUzRjdcdTY1RjZcdTUzRUZcdTgwRkRcdTdFRDkgbnVsbCAvICcnIC8gJzAnXHVGRjFBXHU3RURGXHU0RTAwXHU2MzA5XHU3QTdBXHU0RTMyXHU1OTA0XHU3NDA2XHVGRjBDXHU1MjJCXHU1RjUzXHU2MjEwXHU3NzFGXHU1QjlFXHU4RDI2XHU1M0Y3XHJcbiAgY29uc3QgcmF3VWluID0gU3RyaW5nKGFjY291bnQudWluID8/IHJhdy51aW4gPz8gJycpLnRyaW0oKVxyXG4gIHJldHVybiB7XHJcbiAgICBwaWQsXHJcbiAgICBuYW1lOiB0eXBlb2YgcmF3Lm5hbWUgPT09ICdzdHJpbmcnID8gcmF3Lm5hbWUgOiAnJyxcclxuICAgIGluamVjdGVkOiByYXcuaW5qZWN0ZWQgPT09IHRydWUsXHJcbiAgICBjb25uZWN0ZWQ6IHJhdy5jb25uZWN0ZWQgPT09IHRydWUsXHJcbiAgICBsb2dnZWRJbjogcmF3LmxvZ2dlZEluID09PSB0cnVlLFxyXG4gICAgc3RhdHVzOiB0eXBlb2YgcmF3LnN0YXR1cyA9PT0gJ3N0cmluZycgPyByYXcuc3RhdHVzIDogJycsXHJcbiAgICBlcnJvcjogdHlwZW9mIHJhdy5lcnJvciA9PT0gJ3N0cmluZycgPyByYXcuZXJyb3IgOiAnJyxcclxuICAgIHVpbjogcmF3VWluID09PSAnMCcgPyAnJyA6IHJhd1VpbixcclxuICAgIG5pY2tuYW1lOiB0eXBlb2YgYWNjb3VudC5uaWNrbmFtZSA9PT0gJ3N0cmluZycgPyBhY2NvdW50Lm5pY2tuYW1lIDogJycsXHJcbiAgfVxyXG59XHJcblxyXG4vKipcclxuICogXHU1MjFCXHU1RUZBXHU2M0E3XHU1MjM2XHU1M0YwXHU1QkEyXHU2MjM3XHU3QUVGXHUzMDAyXHJcbiAqIEBwYXJhbSBvcHRpb25zIFx1ODlDMSBTbm93THVtYVdlYlVpT3B0aW9uc1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTVCQTJcdTYyMzdcdTdBRUZcdTVCOUVcdTRGOEJcdUZGMDh0b2tlbiBcdTdGMTNcdTVCNThcdTU3MjhcdTk1RURcdTUzMDVcdTkxQ0NcdUZGMDlcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBjcmVhdGVTbm93THVtYVdlYlVpKG9wdGlvbnM6IFNub3dMdW1hV2ViVWlPcHRpb25zKTogU25vd0x1bWFXZWJVaSB7XHJcbiAgY29uc3QgeyBwb3J0LCBwYXNzd29yZCB9ID0gb3B0aW9uc1xyXG4gIGxldCB0b2tlbiA9ICcnXHJcbiAgbGV0IHRva2VuQXQgPSAwXHJcbiAgbGV0IHRva2VuUGFzc3dvcmQgPSAnJ1xyXG4gIC8qKiBcdTZCNjNcdTU3MjhcdThGREJcdTg4NENcdTc2ODRcdTc2N0JcdTVGNTVcdUZGMDhcdTVFNzZcdTUzRDFcdThDMDNcdTc1MjhcdTUxNzFcdTRFQUJcdTVCODNcdUZGMENcdTkwN0ZcdTUxNERcdTU0MENcdTY1RjZcdTYyNTNcdTU5N0RcdTUxRTBcdTZCMjEgL2FwaS9sb2dpblx1RkYwOVx1MzAwMiAqL1xyXG4gIGxldCBpbmZsaWdodDogUHJvbWlzZTxzdHJpbmc+IHwgbnVsbCA9IG51bGxcclxuICAvKiogXHU3NjdCXHU1RjU1XHU1OTMxXHU4RDI1XHU1NDBFXHU3Njg0XHU1QzAxXHU5NTAxXHVGRjFCXHU1QkM2XHU3ODAxXHU2MzYyXHU0RTg2XHU2MjE2IHJlc2V0VG9rZW4gXHU0RTRCXHU1MjREXHU0RTBEXHU1MThEXHU1QzFEXHU4QkQ1XHUzMDAyICovXHJcbiAgbGV0IGJsb2NrZWQ6IExvZ2luQmxvY2sgfCBudWxsID0gbnVsbFxyXG4gIC8qKiBcdTY3MDBcdThGRDFcdTRFMDBcdTZCMjFcdTVERjJcdTc3RTVcdTc2ODRcdTc2N0JcdTVGNTVcdTdFRDNcdThCQkFcdUZGMDhcdTk3NjJcdTY3N0ZcdTcyQjZcdTYwMDFcdTUzRUFcdThCRkJcdTVCODNcdUZGMENcdTRFMERcdTUxOERcdThGNkVcdThCRTJcdTg5RTZcdTUzRDFcdTc2N0JcdTVGNTVcdUZGMDlcdTMwMDIgKi9cclxuICBsZXQgbGFzdDogeyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nOyBjb2RlOiBzdHJpbmcgfSA9IHtcclxuICAgIG9rOiBmYWxzZSxcclxuICAgIG1lc3NhZ2U6ICdcdThGRDhcdTZDQTFcdTlBOENcdThCQzFcdTYzQTdcdTUyMzZcdTUzRjBcdTc2N0JcdTVGNTVcdUZGMUJcdTcwQjlcdTMwMENcdTYzQTVcdTUxNjVcdTMwMERcdTYyMTZcdTMwMENcdTc3MEJcdTc3MEJcdTY3MDlcdTU0RUFcdTRFOUIgUVEgXHU4RkRCXHU3QTBCXHUzMDBEXHU2NUY2XHU2MjREXHU0RjFBXHU3NjdCXHU1RjU1JyxcclxuICAgIGNvZGU6ICd1bmtub3duJyxcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NjNBN1x1NTIzNlx1NTNGMFx1NjgzOVx1NTczMFx1NTc0MFx1MzAwMlxyXG4gICAqIEByZXR1cm5zIGh0dHA6Ly8xMjcuMC4wLjE6PHBvcnQ+XHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gYmFzZSgpOiBzdHJpbmcge1xyXG4gICAgcmV0dXJuIGBodHRwOi8vMTI3LjAuMC4xOiR7cG9ydCgpfWBcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NEVDRSA0MjkgXHU1NENEXHU1RTk0XHU5MUNDXHU3Qjk3XHU1MUZBXHU4OTgxXHU3QjQ5XHU1OTFBXHU1QzExXHU3OUQyXHVGRjFBXHU0RjE4XHU1MTQ4IFJldHJ5LUFmdGVyXHVGRjBDXHU1MTc2XHU2QjIxXHU4QkZCXHU2M0QwXHU3OTNBXHU5MUNDXHU3Njg0XHUzMDBDTiBcdTc5RDJcdTMwMERcdTMwMDJcclxuICAgKiBAcGFyYW0gcmVzcG9uc2UgXHU1OTMxXHU4RDI1XHU1NENEXHU1RTk0XHUzMDAyXHJcbiAgICogQHBhcmFtIG1lc3NhZ2UgU25vd0x1bWEgXHU3RUQ5XHU3Njg0XHU2M0QwXHU3OTNBXHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU1MUI3XHU1Mzc0XHU3OUQyXHU2NTcwXHVGRjA4XHU4MUYzXHU1QzExIDFcdUZGMDlcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBsb2NrU2Vjb25kcyhyZXNwb25zZTogUmVzcG9uc2UsIG1lc3NhZ2U6IHN0cmluZyk6IG51bWJlciB7XHJcbiAgICBjb25zdCBoZWFkZXIgPSByZXNwb25zZS5oZWFkZXJzLmdldCgncmV0cnktYWZ0ZXInKVxyXG4gICAgaWYgKGhlYWRlcikge1xyXG4gICAgICBjb25zdCBzZWNvbmRzID0gTnVtYmVyKGhlYWRlcilcclxuICAgICAgaWYgKE51bWJlci5pc0Zpbml0ZShzZWNvbmRzKSAmJiBzZWNvbmRzID4gMCkgcmV0dXJuIHNlY29uZHNcclxuICAgICAgY29uc3QgYXQgPSBEYXRlLnBhcnNlKGhlYWRlcilcclxuICAgICAgaWYgKE51bWJlci5pc0Zpbml0ZShhdCkpIHJldHVybiBNYXRoLm1heCgxLCBNYXRoLmNlaWwoKGF0IC0gRGF0ZS5ub3coKSkgLyAxMDAwKSlcclxuICAgIH1cclxuICAgIGNvbnN0IGZvdW5kID0gLyhcXGQrKVxccypcdTc5RDIvLmV4ZWMobWVzc2FnZSlcclxuICAgIHJldHVybiBmb3VuZCA/IE51bWJlcihmb3VuZFsxXSkgOiA2MFxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU3NzBCXHU1RjUzXHU1MjREXHU1QkM2XHU3ODAxXHU2NzA5XHU2Q0ExXHU2NzA5XHU4RkQ4XHU1NzI4XHU3NTFGXHU2NTQ4XHU3Njg0XHU1QzAxXHU5NTAxXHVGRjA4XHU1QkM2XHU3ODAxXHU2MzYyXHU0RTg2XHU1QzMxXHU4MUVBXHU1MkE4XHU4OUUzXHU5NjY0XHVGRjA5XHUzMDAyXHJcbiAgICogQHBhcmFtIHB3IFx1NUY1M1x1NTI0RFx1NUJDNlx1NzgwMVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NzUxRlx1NjU0OFx1NEUyRFx1NzY4NFx1NUMwMVx1OTUwMVx1RkYxQlx1NkNBMVx1NjcwOVx1NTIxOSBudWxsXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gYWN0aXZlQmxvY2socHc6IHN0cmluZyk6IExvZ2luQmxvY2sgfCBudWxsIHtcclxuICAgIGlmICghYmxvY2tlZCkgcmV0dXJuIG51bGxcclxuICAgIGlmIChibG9ja2VkLnBhc3N3b3JkICE9PSBwdyB8fCBEYXRlLm5vdygpID49IGJsb2NrZWQudW50aWwpIHtcclxuICAgICAgLy8gXHU1MUI3XHU1Mzc0XHU3RUQzXHU2NzVGXHU1NDBFXHU2MDYyXHU1OTBEXHU2MjEwXHUzMDBDXHU2NzJBXHU3N0U1XHUzMDBEXHVGRjFBXHU0RTBCXHU2QjIxXHU2NENEXHU0RjVDXHU0RjFBXHU5MUNEXHU2NUIwXHU3NjdCXHU1RjU1XHVGRjBDXHU1MjJCXHU4QkE5XHU5NzYyXHU2NzdGXHU0RTAwXHU3NkY0XHU1MDVDXHU1NzI4XHU5MEEzXHU1M0U1XHU2NUU3XHU2M0QwXHU3OTNBXHU0RTBBXHJcbiAgICAgIGlmIChibG9ja2VkLmNvZGUgPT09ICdsb2NrZWQnKSB7XHJcbiAgICAgICAgbGFzdCA9IHsgb2s6IGZhbHNlLCBtZXNzYWdlOiAnXHU3NjdCXHU1RjU1XHU1MUI3XHU1Mzc0XHU1REYyXHU3RUQzXHU2NzVGXHVGRjFCXHU0RTBCXHU2QjIxXHU2NENEXHU0RjVDXHU0RjFBXHU5MUNEXHU2NUIwXHU3NjdCXHU1RjU1JywgY29kZTogJ3Vua25vd24nIH1cclxuICAgICAgfVxyXG4gICAgICBibG9ja2VkID0gbnVsbFxyXG4gICAgICByZXR1cm4gbnVsbFxyXG4gICAgfVxyXG4gICAgcmV0dXJuIGJsb2NrZWRcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NzcxRlx1NkI2M1x1NTNEMVx1NEUwMFx1NkIyMVx1NzY3Qlx1NUY1NVx1OEJGN1x1NkM0Mlx1RkYwOFx1NzUzMSBsb2dpbiBcdTc2ODQgc2luZ2xlLWZsaWdodCBcdTUzMDVcdTRGNEZcdUZGMDlcdTMwMDJcclxuICAgKiBAcGFyYW0gcHcgXHU1RjUzXHU1MjREXHU1QkM2XHU3ODAxXHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU4QkJGXHU5NUVFXHU0RUU0XHU3MjRDXHUzMDAyXHJcbiAgICovXHJcbiAgYXN5bmMgZnVuY3Rpb24gZG9Mb2dpbihwdzogc3RyaW5nKTogUHJvbWlzZTxzdHJpbmc+IHtcclxuICAgIHJlZ2lzdGVyU2VjcmV0KHB3KVxyXG4gICAgbGV0IHJlc3BvbnNlOiBSZXNwb25zZVxyXG4gICAgdHJ5IHtcclxuICAgICAgcmVzcG9uc2UgPSBhd2FpdCBmZXRjaChgJHtiYXNlKCl9L2FwaS9sb2dpbmAsIHtcclxuICAgICAgICBtZXRob2Q6ICdQT1NUJyxcclxuICAgICAgICBoZWFkZXJzOiB7ICdjb250ZW50LXR5cGUnOiAnYXBwbGljYXRpb24vanNvbicgfSxcclxuICAgICAgICBib2R5OiBKU09OLnN0cmluZ2lmeSh7IHBhc3N3b3JkOiBwdyB9KSxcclxuICAgICAgICBzaWduYWw6IEFib3J0U2lnbmFsLnRpbWVvdXQoMTUwMDApLFxyXG4gICAgICB9KVxyXG4gICAgfSBjYXRjaCAoZXJyb3IpIHtcclxuICAgICAgbGFzdCA9IHsgb2s6IGZhbHNlLCBtZXNzYWdlOiBgXHU4RkRFXHU0RTBEXHU0RTBBIFNub3dMdW1hIFx1NjNBN1x1NTIzNlx1NTNGMFx1RkYwOCR7YmFzZSgpfVx1RkYwOVx1RkYxQSR7KGVycm9yIGFzIEVycm9yKS5tZXNzYWdlfWAsIGNvZGU6ICdvZmZsaW5lJyB9XHJcbiAgICAgIHRocm93IG5ldyBTbm93THVtYVdlYlVpRXJyb3IobGFzdC5tZXNzYWdlLCB7IGNvZGU6ICdvZmZsaW5lJyB9KVxyXG4gICAgfVxyXG4gICAgY29uc3QgYm9keSA9IChhd2FpdCByZXNwb25zZS5qc29uKCkuY2F0Y2goKCkgPT4gKHt9KSkpIGFzIHtcclxuICAgICAgc3VjY2Vzcz86IGJvb2xlYW5cclxuICAgICAgdG9rZW4/OiBzdHJpbmdcclxuICAgICAgbWVzc2FnZT86IHN0cmluZ1xyXG4gICAgICBtdXN0Q2hhbmdlUGFzc3dvcmQ/OiBib29sZWFuXHJcbiAgICB9XHJcbiAgICBpZiAoYm9keS5tdXN0Q2hhbmdlUGFzc3dvcmQpIHtcclxuICAgICAgbGFzdCA9IHsgb2s6IGZhbHNlLCBtZXNzYWdlOiAnU25vd0x1bWEgXHU4OTgxXHU2QzQyXHU1MTQ4XHU1NzI4XHU1QjgzXHU4MUVBXHU1REYxXHU3Njg0XHU2M0E3XHU1MjM2XHU1M0YwXHU5MUNDXHU2NTM5XHU0RTAwXHU2QjIxXHU1QkM2XHU3ODAxJywgY29kZTogJ211c3QtY2hhbmdlJyB9XHJcbiAgICAgIGJsb2NrZWQgPSB7IHBhc3N3b3JkOiBwdywgY29kZTogJ211c3QtY2hhbmdlJywgbWVzc2FnZTogbGFzdC5tZXNzYWdlLCB1bnRpbDogSW5maW5pdHkgfVxyXG4gICAgICB0aHJvdyBuZXcgU25vd0x1bWFXZWJVaUVycm9yKGxhc3QubWVzc2FnZSwgeyBzdGF0dXM6IDQwMywgY29kZTogJ211c3QtY2hhbmdlJyB9KVxyXG4gICAgfVxyXG4gICAgaWYgKCFib2R5LnN1Y2Nlc3MgfHwgIWJvZHkudG9rZW4pIHtcclxuICAgICAgY29uc3QgbWVzc2FnZSA9IGJvZHkubWVzc2FnZSB8fCAnXHU3NjdCXHU1RjU1IFNub3dMdW1hIFx1NjNBN1x1NTIzNlx1NTNGMFx1NTkzMVx1OEQyNVx1RkYwOFx1NUJDNlx1NzgwMVx1NEUwRFx1NUJGOVx1RkYxRlx1RkYwOSdcclxuICAgICAgLy8gU25vd0x1bWEgXHU1M0VBXHU1QkY5XHU3NjdCXHU1RjU1XHU1QzFEXHU4QkQ1XHU5NjUwXHU2RDQxXHVGRjFBXHU2NDlFXHU0RTBBXHU5NjUwXHU1NDBFXHU1QzMxXHU2MzA5XHU1QjgzXHU3RUQ5XHU3Njg0XHU3OUQyXHU2NTcwXHU1MUI3XHU1Mzc0XHVGRjBDXHU2NzFGXHU5NUY0XHU3RUREXHU0RTBEXHU1MThEXHU2MjUzIC9hcGkvbG9naW5cclxuICAgICAgaWYgKHJlc3BvbnNlLnN0YXR1cyA9PT0gNDI5IHx8IC9cdTVDMURcdThCRDVcdThGQzdcdTU5MUF8dG9vIG1hbnkvaS50ZXN0KG1lc3NhZ2UpKSB7XHJcbiAgICAgICAgY29uc3Qgc2Vjb25kcyA9IGxvY2tTZWNvbmRzKHJlc3BvbnNlLCBtZXNzYWdlKVxyXG4gICAgICAgIGxhc3QgPSB7IG9rOiBmYWxzZSwgbWVzc2FnZTogYFx1NzY3Qlx1NUY1NVx1NUMxRFx1OEJENVx1OEZDN1x1NTkxQVx1RkYwQ1x1OEJGNyAke3NlY29uZHN9IFx1NzlEMlx1NTQwRVx1OTFDRFx1OEJENWAsIGNvZGU6ICdsb2NrZWQnIH1cclxuICAgICAgICBibG9ja2VkID0geyBwYXNzd29yZDogcHcsIGNvZGU6ICdsb2NrZWQnLCBtZXNzYWdlOiBsYXN0Lm1lc3NhZ2UsIHVudGlsOiBEYXRlLm5vdygpICsgc2Vjb25kcyAqIDEwMDAgfVxyXG4gICAgICAgIHRocm93IG5ldyBTbm93THVtYVdlYlVpRXJyb3IobGFzdC5tZXNzYWdlLCB7IHN0YXR1czogcmVzcG9uc2Uuc3RhdHVzLCBjb2RlOiAnbG9ja2VkJyB9KVxyXG4gICAgICB9XHJcbiAgICAgIC8vIFx1NUJDNlx1NzgwMVx1NEUwRFx1NUJGOSAvIFx1ODk4MVx1NkM0Mlx1NTE0OFx1NjUzOVx1NUJDNlx1NzgwMVx1OEZEOVx1N0M3Qlx1NTkzMVx1OEQyNVx1OTFDRFx1OEJENVx1NEU1Rlx1NkNBMVx1NzUyOFx1RkYxQVx1NTFCQlx1N0VEM1x1NTIzMFx1NUJDNlx1NzgwMVx1NTNEOFx1NjZGNFx1NjIxNiByZXNldFRva2VuXHJcbiAgICAgIGxhc3QgPSB7IG9rOiBmYWxzZSwgbWVzc2FnZSwgY29kZTogJ3VuYXV0aG9yaXplZCcgfVxyXG4gICAgICBibG9ja2VkID0geyBwYXNzd29yZDogcHcsIGNvZGU6ICd1bmF1dGhvcml6ZWQnLCBtZXNzYWdlLCB1bnRpbDogSW5maW5pdHkgfVxyXG4gICAgICB0aHJvdyBuZXcgU25vd0x1bWFXZWJVaUVycm9yKG1lc3NhZ2UsIHsgc3RhdHVzOiByZXNwb25zZS5zdGF0dXMsIGNvZGU6ICd1bmF1dGhvcml6ZWQnIH0pXHJcbiAgICB9XHJcbiAgICByZWdpc3RlclNlY3JldChib2R5LnRva2VuKVxyXG4gICAgdG9rZW4gPSBib2R5LnRva2VuXHJcbiAgICB0b2tlbkF0ID0gRGF0ZS5ub3coKVxyXG4gICAgdG9rZW5QYXNzd29yZCA9IHB3XHJcbiAgICBibG9ja2VkID0gbnVsbFxyXG4gICAgbGFzdCA9IHsgb2s6IHRydWUsIG1lc3NhZ2U6ICcnLCBjb2RlOiAnJyB9XHJcbiAgICByZXR1cm4gdG9rZW5cclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NzY3Qlx1NUY1NVx1NjM2MiB0b2tlblx1RkYwODMwIFx1NTIwNlx1OTQ5Rlx1NTE4NVx1NTkwRFx1NzUyOFx1RkYxQlx1NTQwQ1x1NEUwMFx1NjVGNlx1NTIzQlx1NTNFQVx1NTNEMVx1NEUwMFx1NkIyMVx1OEJGN1x1NkM0Mlx1RkYwOVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1OEJCRlx1OTVFRVx1NEVFNFx1NzI0Q1x1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIGxvZ2luKCk6IFByb21pc2U8c3RyaW5nPiB7XHJcbiAgICBjb25zdCBwdyA9IHBhc3N3b3JkKClcclxuICAgIGlmICh0b2tlbiAmJiB0b2tlblBhc3N3b3JkID09PSBwdyAmJiBEYXRlLm5vdygpIC0gdG9rZW5BdCA8IFRPS0VOX1RUTCkgcmV0dXJuIHRva2VuXHJcbiAgICBpZiAoIXB3KSB0aHJvdyBuZXcgU25vd0x1bWFXZWJVaUVycm9yKCdcdThGRDhcdTZDQTFcdTYyRkZcdTUyMzAgU25vd0x1bWEgXHU2M0E3XHU1MjM2XHU1M0YwXHU1QkM2XHU3ODAxJywgeyBjb2RlOiAnbm8tcGFzc3dvcmQnIH0pXHJcbiAgICBjb25zdCBibG9jayA9IGFjdGl2ZUJsb2NrKHB3KVxyXG4gICAgaWYgKGJsb2NrKSB7XHJcbiAgICAgIGNvbnN0IHdhaXQgPSBibG9jay51bnRpbCA9PT0gSW5maW5pdHkgPyAwIDogTWF0aC5tYXgoMSwgTWF0aC5jZWlsKChibG9jay51bnRpbCAtIERhdGUubm93KCkpIC8gMTAwMCkpXHJcbiAgICAgIGNvbnN0IG1lc3NhZ2UgPSBibG9jay5jb2RlID09PSAnbG9ja2VkJyAmJiB3YWl0ID8gYFx1NzY3Qlx1NUY1NVx1NUMxRFx1OEJENVx1OEZDN1x1NTkxQVx1RkYwQ1x1OEJGNyAke3dhaXR9IFx1NzlEMlx1NTQwRVx1OTFDRFx1OEJENWAgOiBibG9jay5tZXNzYWdlXHJcbiAgICAgIHRocm93IG5ldyBTbm93THVtYVdlYlVpRXJyb3IobWVzc2FnZSwgeyBjb2RlOiBibG9jay5jb2RlIH0pXHJcbiAgICB9XHJcbiAgICBpZiAoIWluZmxpZ2h0KSB7XHJcbiAgICAgIGluZmxpZ2h0ID0gZG9Mb2dpbihwdykuZmluYWxseSgoKSA9PiB7XHJcbiAgICAgICAgaW5mbGlnaHQgPSBudWxsXHJcbiAgICAgIH0pXHJcbiAgICB9XHJcbiAgICByZXR1cm4gaW5mbGlnaHRcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1OEMwM1x1NEUwMFx1NEUyQVx1NjNBN1x1NTIzNlx1NTNGMFx1NjNBNVx1NTNFM1x1MzAwMlxyXG4gICAqIEBwYXJhbSBwYXRoIFx1NzZGOFx1NUJGOVx1OERFRlx1NUY4NFx1RkYwQ1x1NEY4Qlx1NTk4MiAvYXBpL3Byb2Nlc3Nlc1x1MzAwMlxyXG4gICAqIEBwYXJhbSBpbml0IFx1OEJGN1x1NkM0Mlx1NTNDMlx1NjU3MFx1MzAwMlxyXG4gICAqIEBwYXJhbSBhdXRoIFx1NjYyRlx1NTQyNlx1NUUyNiB0b2tlblx1RkYwOFx1NzY3Qlx1NUY1NVx1MzAwMVx1NzJCNlx1NjAwMVx1NjNBNVx1NTNFM1x1NEUwRFx1OTcwMFx1ODk4MVx1RkYwOVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1ODlFM1x1Njc5MFx1NTQwRVx1NzY4NFx1NTRDRFx1NUU5NFx1NEY1M1x1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIGFwaTxUPihwYXRoOiBzdHJpbmcsIGluaXQ6IHsgbWV0aG9kPzogc3RyaW5nOyBib2R5PzogdW5rbm93biB9ID0ge30sIGF1dGggPSB0cnVlKTogUHJvbWlzZTxUPiB7XHJcbiAgICBjb25zdCBoZWFkZXJzOiBSZWNvcmQ8c3RyaW5nLCBzdHJpbmc+ID0geyAnY29udGVudC10eXBlJzogJ2FwcGxpY2F0aW9uL2pzb24nIH1cclxuICAgIGlmIChhdXRoKSBoZWFkZXJzWyd4LXNub3dsdW1hLXRva2VuJ10gPSBhd2FpdCBsb2dpbigpXHJcbiAgICBsZXQgcmVzcG9uc2U6IFJlc3BvbnNlXHJcbiAgICB0cnkge1xyXG4gICAgICByZXNwb25zZSA9IGF3YWl0IGZldGNoKGJhc2UoKSArIHBhdGgsIHtcclxuICAgICAgICBtZXRob2Q6IGluaXQubWV0aG9kID8/ICdHRVQnLFxyXG4gICAgICAgIGhlYWRlcnMsXHJcbiAgICAgICAgYm9keTogaW5pdC5ib2R5ID09PSB1bmRlZmluZWQgPyB1bmRlZmluZWQgOiBKU09OLnN0cmluZ2lmeShpbml0LmJvZHkpLFxyXG4gICAgICAgIHNpZ25hbDogQWJvcnRTaWduYWwudGltZW91dCgyMDAwMCksXHJcbiAgICAgIH0pXHJcbiAgICB9IGNhdGNoIChlcnJvcikge1xyXG4gICAgICB0aHJvdyBuZXcgU25vd0x1bWFXZWJVaUVycm9yKGBcdThGREVcdTRFMERcdTRFMEEgU25vd0x1bWEgXHU2M0E3XHU1MjM2XHU1M0YwXHVGRjA4JHtiYXNlKCl9XHVGRjA5XHVGRjFBJHsoZXJyb3IgYXMgRXJyb3IpLm1lc3NhZ2V9YCwge1xyXG4gICAgICAgIGNvZGU6ICdvZmZsaW5lJyxcclxuICAgICAgfSlcclxuICAgIH1cclxuICAgIGNvbnN0IGJvZHkgPSAoYXdhaXQgcmVzcG9uc2UuanNvbigpLmNhdGNoKCgpID0+ICh7fSkpKSBhcyBUICYgeyBtZXNzYWdlPzogc3RyaW5nIH1cclxuICAgIGlmIChyZXNwb25zZS5zdGF0dXMgPT09IDQwMSAmJiBhdXRoKSB7XHJcbiAgICAgIC8vIHRva2VuIFx1OEZDN1x1NjcxRiAvIFNub3dMdW1hIFx1OTFDRFx1NTQyRlx1RkYxQVx1NTNFQVx1NkUwNSB0b2tlblx1RkYwQ1x1NEUwQlx1NkIyMVx1NjRDRFx1NEY1Q1x1NEYxQVx1OTFDRFx1NjVCMFx1NzY3Qlx1NUY1NVx1NEUwMFx1NkIyMVxyXG4gICAgICB0b2tlbiA9ICcnXHJcbiAgICAgIGxhc3QgPSB7IG9rOiBmYWxzZSwgbWVzc2FnZTogJ1x1NjNBN1x1NTIzNlx1NTNGMFx1NzY3Qlx1NUY1NVx1NURGMlx1NTkzMVx1NjU0OFx1RkYwQ1x1NEUwQlx1NkIyMVx1NjRDRFx1NEY1Q1x1NEYxQVx1ODFFQVx1NTJBOFx1OTFDRFx1NjVCMFx1NzY3Qlx1NUY1NScsIGNvZGU6ICdzdGFsZScgfVxyXG4gICAgfVxyXG4gICAgaWYgKCFyZXNwb25zZS5vaykge1xyXG4gICAgICB0aHJvdyBuZXcgU25vd0x1bWFXZWJVaUVycm9yKGJvZHk/Lm1lc3NhZ2UgfHwgYFNub3dMdW1hIFx1NjNBN1x1NTIzNlx1NTNGMFx1OEZENFx1NTZERSBIVFRQICR7cmVzcG9uc2Uuc3RhdHVzfWAsIHtcclxuICAgICAgICBzdGF0dXM6IHJlc3BvbnNlLnN0YXR1cyxcclxuICAgICAgICBjb2RlOiByZXNwb25zZS5zdGF0dXMgPT09IDQwMSA/ICd1bmF1dGhvcml6ZWQnIDogJycsXHJcbiAgICAgIH0pXHJcbiAgICB9XHJcbiAgICByZXR1cm4gYm9keVxyXG4gIH1cclxuXHJcbiAgcmV0dXJuIHtcclxuICAgIGJhc2UsXHJcbiAgICBsb2dpbixcclxuICAgIGxvZ2luU3RhdGUoKTogeyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nOyBjb2RlOiBzdHJpbmcgfSB7XHJcbiAgICAgIC8vIFx1NTFCN1x1NTM3NFx1NEUyRFx1NzY4NFx1NzlEMlx1NjU3MFx1ODk4MVx1NzNCMFx1N0I5N1x1RkYwQ1x1OTc2Mlx1Njc3Rlx1NkJDRiAyIFx1NzlEMlx1OEY2RVx1OEJFMlx1NjI0RFx1ODBGRFx1NzcwQlx1NTIzMFx1NTAxMlx1OEJBMVx1NjVGNlx1NTcyOFx1OEQ3MFxyXG4gICAgICBjb25zdCBibG9jayA9IGFjdGl2ZUJsb2NrKHBhc3N3b3JkKCkpXHJcbiAgICAgIGlmIChibG9jayAmJiBibG9jay5jb2RlID09PSAnbG9ja2VkJykge1xyXG4gICAgICAgIGNvbnN0IHdhaXQgPSBNYXRoLm1heCgxLCBNYXRoLmNlaWwoKGJsb2NrLnVudGlsIC0gRGF0ZS5ub3coKSkgLyAxMDAwKSlcclxuICAgICAgICByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6IGBcdTc2N0JcdTVGNTVcdTVDMURcdThCRDVcdThGQzdcdTU5MUFcdUZGMENcdThCRjcgJHt3YWl0fSBcdTc5RDJcdTU0MEVcdTkxQ0RcdThCRDVgLCBjb2RlOiAnbG9ja2VkJyB9XHJcbiAgICAgIH1cclxuICAgICAgcmV0dXJuIHsgLi4ubGFzdCB9XHJcbiAgICB9LFxyXG4gICAgYXN5bmMgcnVubmluZygpOiBQcm9taXNlPGJvb2xlYW4+IHtcclxuICAgICAgdHJ5IHtcclxuICAgICAgICBjb25zdCByZXNwb25zZSA9IGF3YWl0IGZldGNoKGAke2Jhc2UoKX0vYXBpL3N0YXR1c2AsIHsgc2lnbmFsOiBBYm9ydFNpZ25hbC50aW1lb3V0KDMwMDApIH0pXHJcbiAgICAgICAgcmV0dXJuIHJlc3BvbnNlLnN0YXR1cyA+IDBcclxuICAgICAgfSBjYXRjaCB7XHJcbiAgICAgICAgcmV0dXJuIGZhbHNlXHJcbiAgICAgIH1cclxuICAgIH0sXHJcbiAgICBoYXNUb2tlbigpOiBib29sZWFuIHtcclxuICAgICAgcmV0dXJuIEJvb2xlYW4odG9rZW4gJiYgdG9rZW5QYXNzd29yZCA9PT0gcGFzc3dvcmQoKSAmJiBEYXRlLm5vdygpIC0gdG9rZW5BdCA8IFRPS0VOX1RUTClcclxuICAgIH0sXHJcbiAgICBhc3luYyBwcm9jZXNzZXMoKTogUHJvbWlzZTxTbm93THVtYVByb2Nlc3NbXT4ge1xyXG4gICAgICBjb25zdCBib2R5ID0gYXdhaXQgYXBpPHsgbGlzdD86IHVua25vd25bXSB9PignL2FwaS9wcm9jZXNzZXMnKVxyXG4gICAgICBjb25zdCBsaXN0ID0gQXJyYXkuaXNBcnJheShib2R5Lmxpc3QpID8gYm9keS5saXN0IDogW11cclxuICAgICAgcmV0dXJuIGxpc3QubWFwKHRvUHJvY2VzcykuZmlsdGVyKChpdGVtKTogaXRlbSBpcyBTbm93THVtYVByb2Nlc3MgPT4gaXRlbSAhPT0gbnVsbClcclxuICAgIH0sXHJcbiAgICAvKipcclxuICAgICAqIFx1OEJBOSBTbm93THVtYSBcdTkxQ0RcdTY1QjBcdTYzQTJcdTZENEJcdTY3RDBcdTRFMkFcdThGREJcdTdBMEJcdTc2N0JcdTVGNTVcdTc2ODRcdThEMjZcdTUzRjdcdUZGMDhcdTRGMUFcdTVGM0FcdTUyMzZcdTRGNUNcdTVFOUZcdTVCODNcdTc2ODRcdThEMjZcdTUzRjdcdTdGMTNcdTVCNThcdUZGMDlcdTMwMDJcclxuICAgICAqIEBwYXJhbSBwaWQgXHU4RkRCXHU3QTBCXHU1M0Y3XHUzMDAyXHJcbiAgICAgKiBAcmV0dXJucyBcdTY3MDBcdTY1QjBcdThGREJcdTdBMEJcdTRGRTFcdTYwNkZcdUZGMUJcdTYzQTdcdTUyMzZcdTUzRjBcdTZDQTFcdTdFRDlcdTU2REVcdTY3NjVcdTY1RjZcdTY2MkYgbnVsbFx1MzAwMlxyXG4gICAgICovXHJcbiAgICBhc3luYyByZWZyZXNoUHJvY2VzcyhwaWQ6IG51bWJlcik6IFByb21pc2U8U25vd0x1bWFQcm9jZXNzIHwgbnVsbD4ge1xyXG4gICAgICBjb25zdCBib2R5ID0gYXdhaXQgYXBpPHsgc3VjY2Vzcz86IGJvb2xlYW47IHByb2Nlc3M/OiB1bmtub3duIH0+KCcvYXBpL3Byb2Nlc3Nlcy8nICsgcGlkICsgJy9yZWZyZXNoJywge1xyXG4gICAgICAgIG1ldGhvZDogJ1BPU1QnLFxyXG4gICAgICB9KVxyXG4gICAgICByZXR1cm4gYm9keS5zdWNjZXNzID09PSB0cnVlID8gdG9Qcm9jZXNzKGJvZHkucHJvY2VzcykgOiBudWxsXHJcbiAgICB9LFxyXG4gICAgYXN5bmMgbG9hZChwaWQ6IG51bWJlcik6IFByb21pc2U8eyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nIH0+IHtcclxuICAgICAgY29uc3QgYm9keSA9IGF3YWl0IGFwaTx7IHN1Y2Nlc3M/OiBib29sZWFuOyBtZXNzYWdlPzogc3RyaW5nIH0+KGAvYXBpL3Byb2Nlc3Nlcy8ke3BpZH0vbG9hZGAsIHsgbWV0aG9kOiAnUE9TVCcgfSlcclxuICAgICAgcmV0dXJuIHsgb2s6IGJvZHkuc3VjY2VzcyA9PT0gdHJ1ZSwgbWVzc2FnZTogYm9keS5tZXNzYWdlIHx8IChib2R5LnN1Y2Nlc3MgPyAnJyA6ICdcdTZDRThcdTUxNjVcdTU5MzFcdThEMjUnKSB9XHJcbiAgICB9LFxyXG4gICAgYXN5bmMgdW5sb2FkKHBpZDogbnVtYmVyKTogUHJvbWlzZTx7IG9rOiBib29sZWFuOyBtZXNzYWdlOiBzdHJpbmcgfT4ge1xyXG4gICAgICBjb25zdCBib2R5ID0gYXdhaXQgYXBpPHsgc3VjY2Vzcz86IGJvb2xlYW47IG1lc3NhZ2U/OiBzdHJpbmcgfT4oYC9hcGkvcHJvY2Vzc2VzLyR7cGlkfS91bmxvYWRgLCB7XHJcbiAgICAgICAgbWV0aG9kOiAnUE9TVCcsXHJcbiAgICAgIH0pXHJcbiAgICAgIHJldHVybiB7IG9rOiBib2R5LnN1Y2Nlc3MgPT09IHRydWUsIG1lc3NhZ2U6IGJvZHkubWVzc2FnZSB8fCAoYm9keS5zdWNjZXNzID8gJycgOiAnXHU2NEE0XHU5NTAwXHU1OTMxXHU4RDI1JykgfVxyXG4gICAgfSxcclxuICAgIHJlc2V0VG9rZW4oKTogdm9pZCB7XHJcbiAgICAgIHRva2VuID0gJydcclxuICAgICAgdG9rZW5BdCA9IDBcclxuICAgICAgdG9rZW5QYXNzd29yZCA9ICcnXHJcbiAgICAgIGJsb2NrZWQgPSBudWxsXHJcbiAgICAgIGxhc3QgPSB7XHJcbiAgICAgICAgb2s6IGZhbHNlLFxyXG4gICAgICAgIG1lc3NhZ2U6ICdcdThGRDhcdTZDQTFcdTlBOENcdThCQzFcdTYzQTdcdTUyMzZcdTUzRjBcdTc2N0JcdTVGNTVcdUZGMUJcdTcwQjlcdTMwMENcdTYzQTVcdTUxNjVcdTMwMERcdTYyMTZcdTMwMENcdTc3MEJcdTc3MEJcdTY3MDlcdTU0RUFcdTRFOUIgUVEgXHU4RkRCXHU3QTBCXHUzMDBEXHU2NUY2XHU2MjREXHU0RjFBXHU3NjdCXHU1RjU1JyxcclxuICAgICAgICBjb2RlOiAndW5rbm93bicsXHJcbiAgICAgIH1cclxuICAgIH0sXHJcbiAgfVxyXG59XHJcbiIsICIvLyBMdW1hIFx1MDBCNyBcdTk3NjJcdTY3N0YgSFRUUCBcdTVDNDJcdUZGMUFcdTYyOEEgL2x1bWEvYXBpLyogXHU3Njg0XHU4REVGXHU3NTMxXHU2MzAyXHU1MjMwXHU1QkJGXHU0RTNCIHdlYlNlcnZlciBcdTRFMEFcdTMwMDJcclxuLy9cclxuLy8gXHU1MjA2XHU1QzQyXHVGRjFBXHU4RkQ5XHU5MUNDXHU1M0VBXHU1MDVBXHUzMDBDSFRUUCBcdThCRURcdTRFNDlcdTMwMERcdTIwMTRcdTIwMTRcdThCRkJcdThCRjdcdTZDNDJcdTRGNTNcdTMwMDFcdTYyRkMgSlNPTiBcdTU0Q0RcdTVFOTRcdTMwMDFcdTUzMDVcdTVGMDJcdTVFMzhcdTMwMDFcdTg5RTNcdTY3OTBcdTY3RTVcdThCRTJcdTUzQzJcdTY1NzBcdUZGMUJcclxuLy8gXHU0RTFBXHU1MkExXHU1MjI0XHU2NUFEXHU1MTY4XHU5MEU4XHU4RjZDXHU1M0QxXHU3RUQ5IGhvc3QvY29udHJvbC50c1x1MzAwMlx1NjI0MFx1NEVFNVx1NTJBMFx1NEUwMFx1Njc2MVx1NjVCMFx1NjNBNVx1NTNFM1x1NjVGNlx1RkYwQ1x1NTNFQVx1OTcwMFx1ODk4MVx1NTcyOCBjb250cm9sIFx1NTJBMFx1NEUwMFx1NEUyQVx1NjVCOVx1NkNENVx1MzAwMlxyXG5cclxuaW1wb3J0IHR5cGUgeyBEaXNwb3NhYmxlLCBIdHRwUmVxdWVzdCwgSHR0cFJlc3BvbnNlLCBXZWJTZXJ2ZXJTZXJ2aWNlIH0gZnJvbSAnLi4vdHlwZXMvaG9zdC1jb250ZXh0LmpzJ1xyXG5pbXBvcnQgeyByZWRhY3QgfSBmcm9tICcuLi9jb3JlL3JlZGFjdC5qcydcclxuaW1wb3J0IHR5cGUgeyBMdW1hQ29udHJvbCB9IGZyb20gJy4vY29udHJvbC5qcydcclxuXHJcbi8qKiBcdTRFMDBcdTY3NjFcdThERUZcdTc1MzFcdTc2ODRcdTU5MDRcdTc0MDZcdTUxRkRcdTY1NzBcdUZGMUFcdThGRDRcdTU2REVcdTc2ODRcdTVCRjlcdThDNjFcdTRGMUFcdTg4QUJcdTVFOEZcdTUyMTdcdTUzMTZcdTYyMTAgSlNPTlx1MzAwMiAqL1xyXG50eXBlIEhhbmRsZXIgPSAocmVxOiBIdHRwUmVxdWVzdCwgcmVzOiBIdHRwUmVzcG9uc2UpID0+IHVua25vd24gfCBQcm9taXNlPHVua25vd24+XHJcblxyXG4vKiogXHU2Q0U4XHU1MThDXHU4REVGXHU3NTMxXHU5NzAwXHU4OTgxXHU3Njg0XHU0RjlEXHU4RDU2XHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgUmVnaXN0ZXJSb3V0ZXNPcHRpb25zIHtcclxuICAvKiogXHU1QkJGXHU0RTNCXHU2M0QwXHU0RjlCXHU3Njg0XHU5NzYyXHU2NzdGIEhUVFAgXHU2NzBEXHU1MkExXHUzMDAyICovXHJcbiAgd2ViU2VydmVyOiBXZWJTZXJ2ZXJTZXJ2aWNlXHJcbiAgLyoqIFx1NUJCRlx1NEUzQlx1NzUxRlx1NTQ3RFx1NTQ2OFx1NjcxRlx1NkNFOFx1NTE4Q1x1NTY2OFx1RkYwOGN0eC5lZmZlY3RcdUZGMDlcdUZGMENcdTc1MjhcdTY3NjVcdTU3MjhcdTYzRDJcdTRFRjZcdTUzNzhcdThGN0RcdTY1RjZcdTY0NThcdTYzODlcdThERUZcdTc1MzFcdTMwMDIgKi9cclxuICBlZmZlY3QoaW5zdGFsbDogKCkgPT4gRGlzcG9zYWJsZSB8IHZvaWQsIGxhYmVsPzogc3RyaW5nKTogdm9pZFxyXG4gIC8qKiBcdTYzQTVcdTUzRTNcdTUyNERcdTdGMDBcdUZGMENcdTRGOEJcdTU5ODIgL2x1bWEvYXBpXHUzMDAyICovXHJcbiAgcHJlZml4OiBzdHJpbmdcclxuICAvKiogXHU4RkRFXHU2M0E1XHU2M0E3XHU1MjM2XHU5NzYyXHUzMDAyICovXHJcbiAgY29udHJvbDogTHVtYUNvbnRyb2xcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NkNFOFx1NTE4Q1x1NTE2OFx1OTBFOFx1OTc2Mlx1Njc3Rlx1NjNBNVx1NTNFM1x1MzAwMlxyXG4gKiBAcGFyYW0gb3B0aW9ucyBcdTg5QzEgUmVnaXN0ZXJSb3V0ZXNPcHRpb25zXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NjVFMFx1RkYwOFx1OERFRlx1NzUzMVx1OTY4Rlx1NjNEMlx1NEVGNlx1NzUxRlx1NTQ3RFx1NTQ2OFx1NjcxRlx1ODFFQVx1NTJBOFx1NkNFOFx1OTUwMFx1RkYwOVx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIHJlZ2lzdGVyUm91dGVzKG9wdGlvbnM6IFJlZ2lzdGVyUm91dGVzT3B0aW9ucyk6IHZvaWQge1xyXG4gIGNvbnN0IHsgd2ViU2VydmVyLCBlZmZlY3QsIHByZWZpeCwgY29udHJvbCB9ID0gb3B0aW9uc1xyXG5cclxuICAvKipcclxuICAgKiBcdThGRDRcdTU2REUgSlNPTiBcdTU0Q0RcdTVFOTRcdTMwMDJcclxuICAgKiBAcGFyYW0gcmVzIFx1NTRDRFx1NUU5NFx1NUJGOVx1OEM2MVx1MzAwMlxyXG4gICAqIEBwYXJhbSBjb2RlIEhUVFAgXHU3MkI2XHU2MDAxXHU3ODAxXHUzMDAyXHJcbiAgICogQHBhcmFtIGJvZHkgXHU1NENEXHU1RTk0XHU0RjUzXHVGRjA4XHU4MUVBXHU1MkE4IEpTT04gXHU1RThGXHU1MjE3XHU1MzE2XHVGRjA5XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gc2VuZChyZXM6IEh0dHBSZXNwb25zZSwgY29kZTogbnVtYmVyLCBib2R5OiB1bmtub3duKTogdm9pZCB7XHJcbiAgICB0cnkge1xyXG4gICAgICByZXMuc3RhdHVzQ29kZSA9IGNvZGVcclxuICAgICAgcmVzLnNldEhlYWRlcj8uKCdjb250ZW50LXR5cGUnLCAnYXBwbGljYXRpb24vanNvbjsgY2hhcnNldD11dGYtOCcpXHJcbiAgICAgIHJlcy5zZXRIZWFkZXI/LignY2FjaGUtY29udHJvbCcsICduby1zdG9yZScpXHJcbiAgICAgIHJlcy5lbmQ/LihKU09OLnN0cmluZ2lmeShib2R5KSlcclxuICAgIH0gY2F0Y2gge1xyXG4gICAgICAvLyBcdThGREVcdTYzQTVcdTVERjJcdTdFQ0ZcdTY1QURcdTRFODZcdUZGMENcdTUxOTlcdTRFMERcdThGREJcdTUzQkJcdTVDMzFcdTdCOTdcdTRFODZcclxuICAgIH1cclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1OEJGQlx1NUI4Q1x1NjU3NFx1NEUyQVx1OEJGN1x1NkM0Mlx1NEY1M1x1NUU3Nlx1ODlFM1x1Njc5MFx1NjIxMCBKU09OXHVGRjFCXHU4OUUzXHU2NzkwXHU1OTMxXHU4RDI1XHU3RUQ5XHU3QTdBXHU1QkY5XHU4QzYxXHUzMDAyXHJcbiAgICogQHBhcmFtIHJlcSBcdThCRjdcdTZDNDJcdTVCRjlcdThDNjFcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTg5RTNcdTY3OTBcdTdFRDNcdTY3OUNcdTMwMDJcclxuICAgKi9cclxuICBhc3luYyBmdW5jdGlvbiByZWFkQm9keShyZXE6IEh0dHBSZXF1ZXN0KTogUHJvbWlzZTx1bmtub3duPiB7XHJcbiAgICBsZXQgdGV4dCA9ICcnXHJcbiAgICB0cnkge1xyXG4gICAgICBmb3IgYXdhaXQgKGNvbnN0IGNodW5rIG9mIHJlcSkgdGV4dCArPSB0eXBlb2YgY2h1bmsgPT09ICdzdHJpbmcnID8gY2h1bmsgOiBCdWZmZXIuZnJvbShjaHVuaykudG9TdHJpbmcoJ3V0ZjgnKVxyXG4gICAgfSBjYXRjaCB7XHJcbiAgICAgIHJldHVybiB7fVxyXG4gICAgfVxyXG4gICAgdHJ5IHtcclxuICAgICAgcmV0dXJuIEpTT04ucGFyc2UodGV4dCB8fCAne30nKSBhcyB1bmtub3duXHJcbiAgICB9IGNhdGNoIHtcclxuICAgICAgcmV0dXJuIHt9XHJcbiAgICB9XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTRFQ0VcdThCRjdcdTZDNDJcdTRGNTNcdTkxQ0NcdTUzRDZcdThGREJcdTdBMEJcdTUzRjdcdUZGMUJcdTZDQTFcdTdFRDlcdTYyMTZcdTRFMERcdTY2MkZcdTZCNjNcdTY1NzRcdTY1NzBcdTVDMzFcdThGRDRcdTU2REUgdW5kZWZpbmVkXHUzMDAyXHJcbiAgICogQHBhcmFtIGJvZHkgXHU4OUUzXHU2NzkwXHU1NDBFXHU3Njg0XHU4QkY3XHU2QzQyXHU0RjUzXHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU1NDA4XHU2Q0Q1XHU3Njg0IHBpZCBcdTYyMTYgdW5kZWZpbmVkXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gcGlkT2YoYm9keTogdW5rbm93bik6IG51bWJlciB8IHVuZGVmaW5lZCB7XHJcbiAgICBjb25zdCBzcmMgPSBib2R5ICYmIHR5cGVvZiBib2R5ID09PSAnb2JqZWN0JyA/IChib2R5IGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+KSA6IHt9XHJcbiAgICBjb25zdCB2YWx1ZSA9IHR5cGVvZiBzcmMucGlkID09PSAnbnVtYmVyJyA/IHNyYy5waWQgOiBOdW1iZXIoc3JjLnBpZClcclxuICAgIHJldHVybiBOdW1iZXIuaXNJbnRlZ2VyKHZhbHVlKSAmJiB2YWx1ZSA+IDAgPyB2YWx1ZSA6IHVuZGVmaW5lZFxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU2MjY3XHU4ODRDXHU1OTA0XHU3NDA2XHU1MUZEXHU2NTcwXHU1RTc2XHU2MjhBXHU3RUQzXHU2NzlDXHU1MTk5XHU2MjEwIEpTT05cdUZGMUJcdTVGMDJcdTVFMzhcdTRFNUZcdTUzMDVcdTYyMTAgMjAwICsgb2s6ZmFsc2VcdUZGMDhcdTk3NjJcdTY3N0ZcdTdFREZcdTRFMDBcdTU5MDRcdTc0MDZcdUZGMDlcdTMwMDJcclxuICAgKiBAcGFyYW0gcmVzIFx1NTRDRFx1NUU5NFx1NUJGOVx1OEM2MVx1MzAwMlxyXG4gICAqIEBwYXJhbSBoYW5kbGVyIFx1NTkwNFx1NzQwNlx1NTFGRFx1NjU3MFx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIGFuc3dlcihyZXM6IEh0dHBSZXNwb25zZSwgaGFuZGxlcjogKCkgPT4gdW5rbm93biB8IFByb21pc2U8dW5rbm93bj4pOiBQcm9taXNlPHZvaWQ+IHtcclxuICAgIHRyeSB7XHJcbiAgICAgIGNvbnN0IHJlc3VsdCA9IGF3YWl0IGhhbmRsZXIoKVxyXG4gICAgICBpZiAocmVzdWx0ICE9PSB1bmRlZmluZWQpIHNlbmQocmVzLCAyMDAsIHJlc3VsdClcclxuICAgIH0gY2F0Y2ggKGVycm9yKSB7XHJcbiAgICAgIHNlbmQocmVzLCAyMDAsIHsgb2s6IGZhbHNlLCBtZXNzYWdlOiByZWRhY3QoKGVycm9yIGFzIEVycm9yKT8ubWVzc2FnZSA/PyBTdHJpbmcoZXJyb3IpKSB9KVxyXG4gICAgfVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU2Q0U4XHU1MThDXHU0RTAwXHU2NzYxXHU3Q0JFXHU3ODZFXHU4REVGXHU1Rjg0XHU3Njg0XHU5NzYyXHU2NzdGXHU2M0E1XHU1M0UzXHVGRjBDXHU2M0QyXHU0RUY2XHU1Mzc4XHU4RjdEXHU2NUY2XHU4MUVBXHU1MkE4XHU2NDU4XHU2Mzg5XHUzMDAyXHJcbiAgICogQHBhcmFtIHBhdGggXHU3NkY4XHU1QkY5IHByZWZpeCBcdTc2ODRcdThERUZcdTVGODRcdTMwMDJcclxuICAgKiBAcGFyYW0gaGFuZGxlciBcdTU5MDRcdTc0MDZcdTUxRkRcdTY1NzBcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiByb3V0ZShwYXRoOiBzdHJpbmcsIGhhbmRsZXI6IEhhbmRsZXIpOiB2b2lkIHtcclxuICAgIGVmZmVjdChcclxuICAgICAgKCkgPT5cclxuICAgICAgICB3ZWJTZXJ2ZXIucmVnaXN0ZXIoe1xyXG4gICAgICAgICAga2luZDogJ2V4YWN0JyxcclxuICAgICAgICAgIHBhdGg6IHByZWZpeCArIHBhdGgsXHJcbiAgICAgICAgICBoYW5kbGVyOiAocmVxLCByZXMpID0+IHtcclxuICAgICAgICAgICAgdm9pZCBhbnN3ZXIocmVzLCAoKSA9PiBoYW5kbGVyKHJlcSwgcmVzKSlcclxuICAgICAgICAgIH0sXHJcbiAgICAgICAgfSksXHJcbiAgICAgIGBsdW1hOiBcdThERUZcdTc1MzEgJHtwYXRofWAsXHJcbiAgICApXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTRFQ0VcdTY3RTVcdThCRTJcdTRFMzJcdTkxQ0NcdTUzRDZcdTY1RTVcdTVGRDdcdTY3NjFcdTY1NzBcdUZGMDgxXHUyMDEzNTAwXHVGRjBDXHU5RUQ4XHU4QkE0IDIwMFx1RkYwOVx1MzAwMlxyXG4gICAqIEBwYXJhbSByZXEgXHU4QkY3XHU2QzQyXHU1QkY5XHU4QzYxXHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU1NDA4XHU2Q0Q1XHU2NzYxXHU2NTcwXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gbG9nTGltaXQocmVxOiBIdHRwUmVxdWVzdCk6IG51bWJlciB7XHJcbiAgICB0cnkge1xyXG4gICAgICBjb25zdCBxdWVyeSA9IG5ldyBVUkwocmVxLnVybCA/PyAnLycsICdodHRwOi8veCcpLnNlYXJjaFBhcmFtcy5nZXQoJ2xpbWl0JylcclxuICAgICAgaWYgKHF1ZXJ5KSByZXR1cm4gTWF0aC5tYXgoMSwgTWF0aC5taW4oNTAwLCBOdW1iZXIocXVlcnkpIHx8IDIwMCkpXHJcbiAgICB9IGNhdGNoIHtcclxuICAgICAgLy8gVVJMIFx1NEUwRFx1NTQwOFx1NkNENVx1NUMzMVx1NzUyOFx1OUVEOFx1OEJBNFx1Njc2MVx1NjU3MFxyXG4gICAgfVxyXG4gICAgcmV0dXJuIDIwMFxyXG4gIH1cclxuXHJcbiAgcm91dGUoJy9zdGF0dXMnLCAoKSA9PiBjb250cm9sLnN0YXR1cygpKVxyXG5cclxuICByb3V0ZSgnL2NvbmZpZycsIGFzeW5jIChyZXEpID0+IHtcclxuICAgIC8vIEdFVCBcdThCRkJcdTkxNERcdTdGNkVcdUZGMENQT1NUIFx1NUI1OFx1OTE0RFx1N0Y2RVx1RkYwOFx1NTQyQiB0b2tlblx1RkYwQ1x1NjcyQ1x1NjczQVx1OTc2Mlx1Njc3Rlx1ODFFQVx1NURGMVx1NzUyOFx1RkYwOVxyXG4gICAgaWYgKHJlcS5tZXRob2QgIT09ICdQT1NUJykgcmV0dXJuIGNvbnRyb2wuY29uZmlnKClcclxuICAgIHJldHVybiBjb250cm9sLnNhdmUoYXdhaXQgcmVhZEJvZHkocmVxKSlcclxuICB9KVxyXG5cclxuICByb3V0ZSgnL2xvZ3MnLCAocmVxKSA9PiBjb250cm9sLmxvZ3MobG9nTGltaXQocmVxKSkpXHJcblxyXG4gIC8vIFx1NTNFQVx1NjNBNVx1NTNENyBQT1NUXHVGRjFBXHU5MDdGXHU1MTREIEdFVCBcdTk4ODRcdTUzRDYgLyBcdTY2NkVcdTkwMUFcdTk0RkVcdTYzQTVcdThCRUZcdTg5RTZcdUZGMENcdTk4N0FcdTYyNEJcdTY1MzZcdTdBODRcdThERThcdTdBRDlcdTg5RTZcdTUzRDFcdTk3NjJcclxuICByb3V0ZSgnL2xvZ3Mvb3BlbicsIChyZXEpID0+XHJcbiAgICByZXEubWV0aG9kID09PSAnUE9TVCcgPyBjb250cm9sLm9wZW5Mb2dzRGlyKCkgOiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogJ1x1OEJGN1x1NzUyOCBQT1NUIFx1NjI1M1x1NUYwMFx1NjVFNVx1NUZEN1x1NjU4N1x1NEVGNlx1NTkzOScgfSxcclxuICApXHJcblxyXG4gIHJvdXRlKCcvc25vd2x1bWEvY2hlY2snLCAocmVxKSA9PiB7XHJcbiAgICBsZXQgZGlyID0gJydcclxuICAgIHRyeSB7XHJcbiAgICAgIGRpciA9IG5ldyBVUkwocmVxLnVybCA/PyAnLycsICdodHRwOi8veCcpLnNlYXJjaFBhcmFtcy5nZXQoJ2RpcicpID8/ICcnXHJcbiAgICB9IGNhdGNoIHtcclxuICAgICAgLy8gVVJMIFx1NEUwRFx1NTQwOFx1NkNENVx1NUMzMVx1NjMwOVx1N0E3QVx1NzZFRVx1NUY1NVx1NjhDMFx1NjdFNVx1RkYwOFx1OEZENFx1NTZERVx1MzAwQ1x1OEZEOFx1NkNBMVx1NTg2Qlx1MzAwRFx1RkYwOVxyXG4gICAgfVxyXG4gICAgcmV0dXJuIGNvbnRyb2wuY2hlY2tEaXIoZGlyKVxyXG4gIH0pXHJcblxyXG4gIHJvdXRlKCcvc25vd2x1bWEvc3RhcnQnLCAoKSA9PiBjb250cm9sLnNub3dsdW1hU3RhcnQoKSlcclxuXHJcbiAgcm91dGUoJy9zbm93bHVtYS9hdHRhY2gnLCBhc3luYyAocmVxKSA9PiBjb250cm9sLnNub3dsdW1hQXR0YWNoKHBpZE9mKGF3YWl0IHJlYWRCb2R5KHJlcSkpKSlcclxuICByb3V0ZSgnL3Nub3dsdW1hL3VubG9hZCcsIGFzeW5jIChyZXEpID0+IGNvbnRyb2wuc25vd2x1bWFVbmxvYWQocGlkT2YoYXdhaXQgcmVhZEJvZHkocmVxKSkpKVxyXG5cclxuICByb3V0ZSgnL3Nub3dsdW1hL3Byb2Nlc3NlcycsICgpID0+IGNvbnRyb2wuc25vd2x1bWFQcm9jZXNzZXMoKSlcclxuXHJcbiAgcm91dGUoJy9zbm93bHVtYS90ZXN0LXNlbmQnLCAoKSA9PiBjb250cm9sLnNub3dsdW1hVGVzdFNlbmQoKSlcclxuXHJcbiAgcm91dGUoJy9zbm93bHVtYS9yZXNldC1wYXNzd29yZCcsICgpID0+IGNvbnRyb2wuc25vd2x1bWFSZXNldFBhc3N3b3JkKCkpXHJcblxyXG4gIHJvdXRlKCcvc25vd2x1bWEvcGFzc3dvcmQnLCAoKSA9PiBjb250cm9sLnNub3dsdW1hUGFzc3dvcmQoKSlcclxufVxyXG4iLCAiLy8gTHVtYSBcdTAwQjcgXHU1QkJGXHU0RTNCXHU1MzRBXHU4RkI5XHVGRjA4RFNIIFx1NjNEMlx1NEVGNlx1NTE2NVx1NTNFM1x1RkYwOVxyXG4vL1xyXG4vLyBcdTUzRUFcdTUwNUFcdTg4QzVcdTkxNERcdUZGMUFcdTVFRkFcdTY1RTVcdTVGRDdcdTU2NjggXHUyMTkyIFx1NUVGQVx1NjNBN1x1NTIzNlx1OTc2MiBcdTIxOTIgXHU2MzAyXHU5NzYyXHU2NzdGXHU4REVGXHU3NTMxIFx1MjE5MiBcdTYzQTVcdTYzRDJcdTRFRjZcdTc1MUZcdTU0N0RcdTU0NjhcdTY3MUZcdTMwMDJcclxuLy8gXHU1MTc3XHU0RjUzXHU1MjA2XHU1QzQyXHVGRjFBXHJcbi8vICAgLSBob3N0L2NvbnRyb2wudHNcdUZGMUFcdTkxNERcdTdGNkVcdTMwMDFTbm93THVtYSBcdThGREJcdTdBMEJcdTRFMEVcdTYzQTVcdTUxNjVcdTMwMDFcdTcyQjZcdTYwMDFcdTVGRUJcdTcxNjdcdUZGMDhcdTRFMERcdThCQTQgSFRUUFx1RkYwOVxyXG4vLyAgIC0gaG9zdC9yb3V0ZXMudHNcdUZGMUEvbHVtYS9hcGkvKiBcdTc2ODQgSFRUUCBcdThCRURcdTRFNDlcdUZGMDhcdTRFMERcdTUwNUFcdTRFMUFcdTUyQTFcdTUyMjRcdTY1QURcdUZGMDlcclxuLy8gICAtIG9uZWJvdC9zbm93bHVtYS9cdUZGMUFTbm93THVtYSBcdTY4QzBcdTZENEJcdTMwMDFcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQTJcdTYyMzdcdTdBRUZcdTMwMDFcdThGREJcdTdBMEJcdTdCQTFcdTc0MDZcclxuLy8gXHU4RkQ4XHU2Q0ExXHU1MDVBXHU3Njg0XHVGRjFBUVEgXHU3RjUxXHU1MTczXHU4RkRFXHU2M0E1XHVGRjA4T25lQm90IHYxMVx1RkYwQ1x1NkI2M1x1NTcyOFx1OTFDRFx1NTE5OVx1RkYwOVx1MzAwMVx1ODA0QVx1NTkyOVx1NEUyRFx1NjdBMlx1MzAwMlxyXG4vL1xyXG4vLyBcdTZDRThcdTYxMEZcdUZGMUFcdThGRDlcdTRFMkFcdTY1ODdcdTRFRjZcdTY2MkYgVHlwZVNjcmlwdCBcdTZFOTBcdTc4MDFcdUZGMENEU0ggXHU1QjlFXHU5NjQ1XHU1MkEwXHU4RjdEXHU3Njg0XHU2NjJGIHNjcmlwdHMvYnVpbGQtaG9zdC5tanMgXHU2MjUzXHU1MUZBXHU2NzY1XHU3Njg0IGRpc3QvaG9zdC5qc1x1MzAwMlxyXG4vLyBcdTY1MzlcdTVCOENcdTVGQzVcdTk4N0IgYG5wbSBydW4gYnVpbGQ6aG9zdGAgXHU1RTc2XHU5MUNEXHU1NDJGIERTSFx1MzAwMlxyXG5cclxuaW1wb3J0IHsgY3JlYXRlTG9nZ2VyIH0gZnJvbSAnLi9jb3JlL2xvZ2dlci5qcydcclxuaW1wb3J0IHsgY3JlYXRlQ29udHJvbCB9IGZyb20gJy4vaG9zdC9jb250cm9sLmpzJ1xyXG5pbXBvcnQgeyByZWdpc3RlclJvdXRlcyB9IGZyb20gJy4vaG9zdC9yb3V0ZXMuanMnXHJcbmltcG9ydCB0eXBlIHsgSG9zdENvbnRleHQgfSBmcm9tICcuL3R5cGVzL2hvc3QtY29udGV4dC5qcydcclxuXHJcbi8qKiBcdTYzRDJcdTRFRjZcdTU0MERcdUZGMUFcdTRFMEUgY29yZGlzLnBhdGNoLnltbCBcdTkxQ0NcdTc2ODQgaWQgXHU0RTAwXHU4MUY0XHVGRjBDXHU2NUU1XHU1RkQ3XHU1NDhDXHU5NzYyXHU2NzdGXHU5MUNDXHU5MEZEXHU2MzA5XHU4RkQ5XHU0RTJBXHU1NDBEXHU1QjU3XHU2MjdFXHU1QjgzXHUzMDAyICovXHJcbmV4cG9ydCBjb25zdCBuYW1lID0gJ2x1bWEnXHJcblxyXG4vKiogXHU5NzAwXHU4OTgxXHU3Njg0XHU1QkJGXHU0RTNCXHU2NzBEXHU1MkExXHVGRjFBXHU5NzYyXHU2NzdGXHU2M0E1XHU1M0UzXHU4OTgxXHU3NTI4IHdlYlNlcnZlclx1RkYxQlx1NkNBMVx1NjcwOVx1NUI4M1x1NUMzMVx1NTNFQVx1OEREMVx1NTQwRVx1NTNGMFx1NzY4NCBTbm93THVtYSBcdTdCQTFcdTc0MDZcdTMwMDIgKi9cclxuZXhwb3J0IGNvbnN0IGluamVjdCA9IFsnd2ViU2VydmVyJ11cclxuXHJcbi8qKiBcdTk3NjJcdTY3N0ZcdTYzQTVcdTUzRTNcdTUyNERcdTdGMDBcdUZGMENcdTdGNTFcdTk4NzVcdTUzNEFcdThGQjlcdTUxOTlcdTZCN0JcdTU0MENcdTRFMDBcdTRFMkFcdTUwM0NcdTMwMDIgKi9cclxuY29uc3QgUFJFRklYID0gJy9sdW1hL2FwaSdcclxuXHJcbi8qKlxyXG4gKiBcdTYzRDJcdTRFRjZcdTYzMDJcdThGN0RcdTUxNjVcdTUzRTNcdUZGMENcdTc1MzEgRFNIIFx1NTcyOFx1NkZDMFx1NkQzQlx1OEJFNVx1NjNEMlx1NEVGNlx1NjVGNlx1OEMwM1x1NzUyOFx1MzAwMlxyXG4gKiBAcGFyYW0gY3R4IERTSCBcdTVCQkZcdTRFM0JcdTRFMEFcdTRFMEJcdTY1ODdcdUZGMDhcdTc1MjhcdTUyMzBcdTc2ODRcdTY3MERcdTUyQTFcdTg5QzEgc3JjL3R5cGVzL2hvc3QtY29udGV4dC50c1x1RkYwOVx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIGFwcGx5KGN0eDogSG9zdENvbnRleHQpOiB2b2lkIHtcclxuICBjb25zdCBsb2dnZXIgPSBjcmVhdGVMb2dnZXIoeyBkc2g6IGN0eCB9KVxyXG4gIGNvbnN0IGxvZyA9IGxvZ2dlci5jaGlsZCgnY29yZScpXHJcbiAgY29uc3QgY29udHJvbCA9IGNyZWF0ZUNvbnRyb2wobG9nZ2VyKVxyXG5cclxuICBjb25zdCB3ZWJTZXJ2ZXIgPSBjdHgud2ViU2VydmVyXHJcbiAgaWYgKCF3ZWJTZXJ2ZXIpIHtcclxuICAgIGxvZy53YXJuKCdcdTVCQkZcdTRFM0JcdTZDQTFcdTY3MDkgd2ViU2VydmVyIFx1NjcwRFx1NTJBMVx1RkYwQ1x1OTc2Mlx1Njc3Rlx1NjNBNVx1NTNFM1x1NEUwRFx1NkNFOFx1NTE4Q1x1RkYwOFx1NTQwRVx1NTNGMFx1NzY4NCBTbm93THVtYSBcdTdCQTFcdTc0MDZcdTcxNjdcdTVFMzhcdUZGMDknKVxyXG4gIH0gZWxzZSB7XHJcbiAgICByZWdpc3RlclJvdXRlcyh7XHJcbiAgICAgIHdlYlNlcnZlcixcclxuICAgICAgZWZmZWN0OiAoaW5zdGFsbCwgbGFiZWwpID0+IGN0eC5lZmZlY3QoaW5zdGFsbCwgbGFiZWwpLFxyXG4gICAgICBwcmVmaXg6IFBSRUZJWCxcclxuICAgICAgY29udHJvbCxcclxuICAgIH0pXHJcbiAgfVxyXG5cclxuICBjdHguZWZmZWN0KCgpID0+IHtcclxuICAgIC8vIFx1NTJGRVx1NEU4Nlx1MzAwQ1x1ODFFQVx1NTJBOFx1NTQyRlx1NTJBOFx1MzAwRFx1NUMzMVx1NjI4QSBTbm93THVtYSBcdTYyQzlcdThENzdcdTY3NjVcdUZGMUJcdTZDQTFcdTY3MDlcdTVDMzFcdTUzRUFcdTdCNDlcdTRFM0JcdTRFQkFcdTU3MjhcdTk3NjJcdTY3N0ZcdTkxQ0NcdTcwQjlcclxuICAgIGNvbnRyb2wuc3RhcnQoKVxyXG4gICAgcmV0dXJuICgpID0+IHtcclxuICAgICAgY29udHJvbC5zdG9wKClcclxuICAgIH1cclxuICB9LCAnbHVtYTogU25vd0x1bWEgXHU3QkExXHU3NDA2JylcclxufVxyXG4iXSwKICAibWFwcGluZ3MiOiAiO0FBS0EsU0FBUyxnQkFBZ0IsYUFBYSxVQUFVLGtCQUFrQjtBQUNsRSxTQUFTLFFBQUFBLGFBQVk7OztBQ0RyQixTQUFTLFlBQVksV0FBVyxjQUFjLFlBQVkscUJBQXFCO0FBQy9FLFNBQVMsZUFBZTtBQUN4QixTQUFTLFNBQVMsWUFBWTtBQVF2QixTQUFTLFVBQWtCO0FBQ2hDLFNBQU8sUUFBUSxJQUFJLFlBQVksS0FBSyxRQUFRLEdBQUcsTUFBTTtBQUN2RDtBQU9PLFNBQVMsV0FBVyxPQUF5QjtBQUNsRCxRQUFNLE9BQU8sUUFBUSxJQUFJLGlCQUFpQixLQUFLLFFBQVEsR0FBRyxnQkFBZ0IsTUFBTTtBQUNoRixTQUFPLEtBQUssTUFBTSxHQUFHLEtBQUs7QUFDNUI7QUFNTyxTQUFTLGFBQXFCO0FBQ25DLFNBQU8sUUFBUSxhQUFhO0FBQzlCO0FBT08sU0FBUyxVQUFVLE1BQXNCO0FBQzlDLFlBQVUsTUFBTSxFQUFFLFdBQVcsS0FBSyxDQUFDO0FBQ25DLFNBQU87QUFDVDtBQVFPLFNBQVMsU0FBWSxNQUFjLFVBQWdCO0FBQ3hELE1BQUk7QUFDRixRQUFJLE9BQU8sYUFBYSxNQUFNLE1BQU07QUFDcEMsUUFBSSxLQUFLLFdBQVcsQ0FBQyxNQUFNLE1BQVEsUUFBTyxLQUFLLE1BQU0sQ0FBQztBQUN0RCxXQUFPLEtBQUssTUFBTSxJQUFJO0FBQUEsRUFDeEIsUUFBUTtBQUNOLFdBQU87QUFBQSxFQUNUO0FBQ0Y7QUFRTyxTQUFTLFVBQVUsTUFBYyxPQUFzQjtBQUM1RCxZQUFVLFFBQVEsSUFBSSxDQUFDO0FBQ3ZCLFFBQU0sTUFBTSxHQUFHLElBQUksUUFBUSxRQUFRLEdBQUc7QUFDdEMsZ0JBQWMsS0FBSyxLQUFLLFVBQVUsT0FBTyxNQUFNLENBQUMsR0FBRyxNQUFNO0FBQ3pELGFBQVcsS0FBSyxJQUFJO0FBQ3RCOzs7QUN2RUEsSUFBTSxXQUFxRDtBQUFBO0FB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QU0sUUFBUSxjQUFjLENBQUM7QUFFdEQsUUFBTSxvQkFBb0IsT0FBTyxRQUFRLFFBQVEsZUFBZSxNQUFNLE1BQU0sU0FBUyxHQUFHLENBQUMsQ0FBQyxDQUFDO0FBQzNGLFFBQU0sb0JBQW9CLE9BQU8sUUFBUSxRQUFRLGVBQWUsTUFBTSxNQUFNLFNBQVMsR0FBRyxDQUFDLENBQUMsQ0FBQztBQUUzRixRQUFNLHVCQUF1QixNQUFNLFFBQVEsa0JBQWtCLENBQUM7QUFFOUQsUUFBTSx1QkFBdUIsTUFBTSxRQUFRLGlCQUFpQixDQUFDO0FBRTdELFFBQU0sNEJBQTRCLE1BQU0sUUFBUSxzQkFBc0IsQ0FBQztBQUV2RSxRQUFNLHNCQUFzQixNQUFNLFFBQVEsaUJBQWlCLENBQUM7QUFDOUQ7OztBQ3JKTyxJQUFNLE9BQU87QUFHYixJQUFNLFNBQVMsQ0FBQyxXQUFXO0FBR2xDLElBQU0sU0FBUztBQU1SLFNBQVMsTUFBTSxLQUF3QjtBQUM1QyxRQUFNLFNBQVMsYUFBYSxFQUFFLEtBQUssSUFBSSxDQUFDO0FBQ3hDLFFBQU0sTUFBTSxPQUFPLE1BQU0sTUFBTTtBQUMvQixRQUFNLFVBQVUsY0FBYyxNQUFNO0FBRXBDLFFBQU0sWUFBWSxJQUFJO0FBQ3RCLE1BQUksQ0FBQyxXQUFXO0FBQ2QsUUFBSSxLQUFLLGlLQUE4QztBQUFBLEVBQ3pELE9BQU87QUFDTCxtQkFBZTtBQUFBLE1BQ2I7QUFBQSxNQUNBLFFBQVEsQ0FBQyxTQUFTLFVBQVUsSUFBSSxPQUFPLFNBQVMsS0FBSztBQUFBLE1BQ3JELFFBQVE7QUFBQSxNQUNSO0FBQUEsSUFDRixDQUFDO0FBQUEsRUFDSDtBQUVBLE1BQUksT0FBTyxNQUFNO0FBRWYsWUFBUSxNQUFNO0FBQ2QsV0FBTyxNQUFNO0FBQ1gsY0FBUSxLQUFLO0FBQUEsSUFDZjtBQUFBLEVBQ0YsR0FBRyw2QkFBbUI7QUFDeEI7IiwKICAibmFtZXMiOiBbImpvaW4iLCAibmFtZSIsICJqb2luIiwgInNwYXduIiwgImV4aXN0c1N5bmMiLCAicmVhZEZpbGVTeW5jIiwgImpvaW4iLCAicmVhZEZpbGVTeW5jIiwgImpvaW4iLCAiZXhpc3RzU3luYyIsICJleGlzdHNTeW5jIiwgInVubGlua1N5bmMiLCAiam9pbiIsICJleGlzdHNTeW5jIiwgImpvaW4iLCAidW5saW5rU3luYyIsICJzcGF3biJdCn0K
