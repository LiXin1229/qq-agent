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
    bf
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
    if (feed.append([rec]) > 0) dispatch(rec);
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
}
export {
  apply,
  inject,
  name
};
//# sourceMappingURL=data:application/json;base64,ewogICJ2ZXJzaW9uIjogMywKICAic291cmNlcyI6IFsic3JjL2NvcmUvbG9nZ2VyLnRzIiwgInNyYy9jb3JlL3N0b3JlLnRzIiwgInNyYy9jb3JlL3JlZGFjdC50cyIsICJzcmMvaG9zdC9jb250cm9sLnRzIiwgInNyYy9jb3JlL2NvbmZpZy50cyIsICJzcmMvb25lYm90L2FjdGlvbi50cyIsICJzcmMvb25lYm90L3Nub3dsdW1hL2RldGVjdC50cyIsICJzcmMvb25lYm90L3Nub3dsdW1hL21hbmFnZXIudHMiLCAic3JjL29uZWJvdC9zbm93bHVtYS93ZWJ1aS50cyIsICJzcmMvaG9zdC9yb3V0ZXMudHMiLCAic3JjL29uZWJvdC9oaXN0b3J5LnRzIiwgInNyYy9jb3JlL3N0b3JlL2FjY2Vzcy50cyIsICJzcmMvc3RvcmUvYXVkaXQudHMiLCAic3JjL3N0b3JlL2JhY2tmaWxsLnRzIiwgInNyYy9zdG9yZS9jdXJzb3JzLnRzIiwgInNyYy9zdG9yZS9mZWVkLnRzIiwgInNyYy9zdG9yZS9pbmdyZXNzLnRzIiwgInNyYy9zdG9yZS9ydW50aW1lLnRzIiwgInNyYy9ob3N0LnRzIl0sCiAgInNvdXJjZXNDb250ZW50IjogWyIvLyBMdW1hIFx1MDBCNyBcdTY1RTVcdTVGRDdcdUZGMUFcdTYzMDlcdTU5MjlcdTUxOTlcdTY1ODdcdTRFRjYgKyBcdTUxODVcdTVCNThcdTczQUZcdTVGNjJcdTdGMTNcdTUxQjJcdTdFRDlcdTk3NjJcdTY3N0ZcdTc3MEJcdTMwMDJcdTYyNDBcdTY3MDlcdTY1ODdcdTY3MkNcdTUxNDhcdTgxMzFcdTY1NEZcdTMwMDJcclxuLy9cclxuLy8gXHU0RTNBXHU0RUMwXHU0RTQ4XHU0RTBEXHU3NkY0XHU2M0E1IGNvbnNvbGUubG9nXHVGRjFBXHU1QkJGXHU0RTNCXHU4REQxXHU1NzI4IERTSCBcdTc2ODQgTm9kZSBcdThGREJcdTdBMEJcdTkxQ0NcdUZGMENcdTk3NjJcdTY3N0ZcdTg5ODFcdTgwRkRcdTc3MEJcdTUyMzBcdTMwMENcdTUyMUFcdTYyNERcdTUzRDFcdTc1MUZcdTRFODZcdTRFQzBcdTRFNDhcdTMwMERcdUZGMENcclxuLy8gXHU2MjQwXHU0RUU1XHU1RkM1XHU5ODdCXHU3NTU5XHU0RTAwXHU0RUZEXHU1NzI4XHU1MTg1XHU1QjU4XHU5MUNDXHVGRjBDXHU3NTMxIC9sdW1hL2FwaS9sb2dzIFx1OEJGQlx1NTFGQVx1Njc2NVx1MzAwMlxyXG5cclxuaW1wb3J0IHsgYXBwZW5kRmlsZVN5bmMsIHJlYWRkaXJTeW5jLCBybVN5bmMsIHN0YXRTeW5jLCB1bmxpbmtTeW5jIH0gZnJvbSAnbm9kZTpmcydcclxuaW1wb3J0IHsgam9pbiB9IGZyb20gJ25vZGU6cGF0aCdcclxuXHJcbmltcG9ydCB7IGRhdGFEaXIsIGVuc3VyZURpciB9IGZyb20gJy4vc3RvcmUuanMnXHJcbmltcG9ydCB7IHJlZGFjdCB9IGZyb20gJy4vcmVkYWN0LmpzJ1xyXG5cclxuLyoqIFx1NjVFNVx1NUZEN1x1N0VBN1x1NTIyQlx1RkYwOFx1NjU3MFx1NTAzQ1x1OEQ4QVx1NTkyN1x1OEQ4QVx1NEUyNVx1OTFDRFx1RkYwQ1x1OTc2Mlx1Njc3Rlx1NjMwOVx1N0VBN1x1NTIyQlx1OEZDN1x1NkVFNFx1NjVGNlx1NzUyOFx1RkYwOVx1MzAwMiAqL1xyXG5leHBvcnQgdHlwZSBMb2dMZXZlbCA9ICdkZWJ1ZycgfCAnaW5mbycgfCAnd2FybicgfCAnZXJyb3InXHJcblxyXG4vKiogXHU0RTAwXHU2NzYxXHU2NUU1XHU1RkQ3XHVGRjFBXHU5NzYyXHU2NzdGXHU1MzlGXHU2ODM3XHU1QzU1XHU3OTNBXHVGRjBDXHU0RTBEXHU1MThEXHU4OUUzXHU2NzkwXHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgTG9nRW50cnkge1xyXG4gIC8qKiBcdTZCRUJcdTc5RDJcdTY1RjZcdTk1RjRcdTYyMzNcdTMwMDIgKi9cclxuICB0OiBudW1iZXJcclxuICAvKiogXHU1REYyXHU2ODNDXHU1RjBGXHU1MzE2XHU3Njg0IEhIOm1tOnNzXHUzMDAyICovXHJcbiAgdGltZTogc3RyaW5nXHJcbiAgbGV2ZWw6IExvZ0xldmVsXHJcbiAgLyoqIFx1Njc2NVx1NkU5MFx1NjgwN1x1N0I3RVx1RkYxQWNvcmUgLyBvbmVib3QgLyBzbm93bHVtYVx1MzAwMiAqL1xyXG4gIGFyZWE6IHN0cmluZ1xyXG4gIC8qKiBcdTVERjJcdTgxMzFcdTY1NEZcdTc2ODRcdTZCNjNcdTY1ODdcdTMwMDIgKi9cclxuICB0ZXh0OiBzdHJpbmdcclxufVxyXG5cclxuLyoqIFx1OTc2Mlx1NTQxMVx1NjdEMFx1NEUyQVx1NTMzQVx1NTdERlx1NzY4NFx1NjVFNVx1NUZEN1x1NTFGQVx1NTNFM1x1RkYwOGxvZ2dlci5jaGlsZCguLi4pIFx1NzY4NFx1OEZENFx1NTZERVx1NTAzQ1x1RkYwOVx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIExvZ1Npbmsge1xyXG4gIGRlYnVnKC4uLmFyZ3M6IHVua25vd25bXSk6IHZvaWRcclxuICBpbmZvKC4uLmFyZ3M6IHVua25vd25bXSk6IHZvaWRcclxuICB3YXJuKC4uLmFyZ3M6IHVua25vd25bXSk6IHZvaWRcclxuICBlcnJvciguLi5hcmdzOiB1bmtub3duW10pOiB2b2lkXHJcbn1cclxuXHJcbi8qKiBcdTY1RTVcdTVGRDdcdTU2NjhcdUZGMUFcdThEMUZcdThEMjNcdTUxOTlcdTY1ODdcdTRFRjZcdTMwMDFcdTc1NTlcdTdGMTNcdTUxQjJcdTMwMDFcdThGNkNcdTUzRDFcdTdFRDkgRFNIIFx1ODFFQVx1NURGMVx1NzY4NCBsb2dnZXJcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBMb2dnZXIge1xyXG4gIC8qKiBcdTUzRDZcdTRFMDBcdTRFMkFcdTVFMjZcdTUzM0FcdTU3REZcdTY4MDdcdTdCN0VcdTc2ODRcdTY1RTVcdTVGRDdcdTUxRkFcdTUzRTNcdTMwMDIgKi9cclxuICBjaGlsZChhcmVhOiBzdHJpbmcpOiBMb2dTaW5rXHJcbiAgLyoqIFx1NTNENlx1NjcwMFx1OEZEMVx1NzY4NFx1ODJFNVx1NUU3Mlx1Njc2MVx1RkYwOFx1NjVCMFx1NzY4NFx1NTcyOFx1NTQwRVx1RkYwOVx1MzAwMiAqL1xyXG4gIHJlY2VudChsaW1pdD86IG51bWJlcik6IExvZ0VudHJ5W11cclxuICAvKiogXHU2RTA1XHU3QTdBXHU1MTg1XHU1QjU4XHU3RjEzXHU1MUIyXHU1NDhDXHU2NUU1XHU1RkQ3XHU2NTg3XHU0RUY2XHVGRjA4XHU4QzAzXHU4QkQ1XHU3NTI4XHUzMDBDXHU2RTA1XHU3QTdBXHU2M0QyXHU0RUY2XHU2NTcwXHU2MzZFXHUzMDBEXHVGRjA5XHUzMDAyICovXHJcbiAgY2xlYXIoKTogdm9pZFxyXG59XHJcblxyXG4vKiogRFNIIFx1NUJCRlx1NEUzQiBsb2dnZXIgXHU3Njg0XHU2NzAwXHU1QzBGXHU1RjYyXHU2MDAxXHVGRjA4XHU2Q0ExXHU2NzA5XHU0RTVGXHU0RTBEXHU1RjcxXHU1NENEXHU2M0QyXHU0RUY2XHU2NUU1XHU1RkQ3XHVGRjA5XHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgRHNoTG9nZ2VySG9zdCB7XHJcbiAgbG9nZ2VyPzoge1xyXG4gICAgaW5mbz8obWVzc2FnZTogc3RyaW5nKTogdm9pZFxyXG4gICAgd2Fybj8obWVzc2FnZTogc3RyaW5nKTogdm9pZFxyXG4gICAgZXJyb3I/KG1lc3NhZ2U6IHN0cmluZyk6IHZvaWRcclxuICB9XHJcbn1cclxuXHJcbi8qKiBcdTUxODVcdTVCNThcdTkxQ0NcdTRGRERcdTc1NTlcdTU5MUFcdTVDMTFcdTY3NjFcdTdFRDlcdTk3NjJcdTY3N0ZcdTMwMDIgKi9cclxuY29uc3QgUklOR19TSVpFID0gNTAwXHJcbmNvbnN0IExFVkVMUzogcmVhZG9ubHkgTG9nTGV2ZWxbXSA9IFsnZGVidWcnLCAnaW5mbycsICd3YXJuJywgJ2Vycm9yJ11cclxuXHJcbi8qKlxyXG4gKiBcdTYyOEFcdTRFRkJcdTYxMEZcdTUzQzJcdTY1NzBcdTYyRkNcdTYyMTBcdTRFMDBcdTg4NENcdTY1ODdcdTY3MkNcdUZGMUFFcnJvciBcdTUzRDYgbWVzc2FnZVx1RkYwQ1x1NUJGOVx1OEM2MVx1OEQ3MCBKU09OXHUzMDAyXHJcbiAqIEBwYXJhbSB2YWx1ZSBcdTUzNTVcdTRFMkFcdTUzQzJcdTY1NzBcdTMwMDJcclxuICogQHJldHVybnMgXHU1M0VGXHU3NkY0XHU2M0E1XHU1MTk5XHU4RkRCXHU2NUU1XHU1RkQ3XHU3Njg0XHU1QjU3XHU3QjI2XHU0RTMyXHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiBmb3JtYXQodmFsdWU6IHVua25vd24pOiBzdHJpbmcge1xyXG4gIGlmICh2YWx1ZSBpbnN0YW5jZW9mIEVycm9yKSByZXR1cm4gdmFsdWUubWVzc2FnZVxyXG4gIGlmICh0eXBlb2YgdmFsdWUgPT09ICdzdHJpbmcnKSByZXR1cm4gdmFsdWVcclxuICB0cnkge1xyXG4gICAgcmV0dXJuIEpTT04uc3RyaW5naWZ5KHZhbHVlKVxyXG4gIH0gY2F0Y2gge1xyXG4gICAgcmV0dXJuIFN0cmluZyh2YWx1ZSlcclxuICB9XHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTUyMUJcdTVFRkFcdTY1RTVcdTVGRDdcdTU2NjhcdTMwMDJcclxuICogQHBhcmFtIG9wdGlvbnMuZHNoIERTSCBcdTVCQkZcdTRFM0JcdTRFMEFcdTRFMEJcdTY1ODdcdUZGMDhcdTY3MDkgbG9nZ2VyIFx1NUMzMVx1NTQwQ1x1NkI2NVx1OEY2Q1x1NEUwMFx1NEVGRFx1OEZDN1x1NTNCQlx1RkYwQ1x1NjVCOVx1NEZCRlx1NTcyOCBEU0ggXHU3RUM4XHU3QUVGXHU5MUNDXHU3NzBCXHVGRjA5XHUzMDAyXHJcbiAqIEBwYXJhbSBvcHRpb25zLnJldGFpbkRheXMgXHU2NUU1XHU1RkQ3XHU2NTg3XHU0RUY2XHU0RkREXHU3NTU5XHU1OTI5XHU2NTcwXHVGRjBDXHU4RDg1XHU2NzFGXHU1NzI4XHU0RTBCXHU2QjIxXHU1MTk5XHU2NUU1XHU1RkQ3XHU2NUY2XHU2RTA1XHU3NDA2XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NjVFNVx1NUZEN1x1NTY2OFx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIGNyZWF0ZUxvZ2dlcihvcHRpb25zOiB7IGRzaD86IERzaExvZ2dlckhvc3Q7IHJldGFpbkRheXM/OiBudW1iZXIgfSA9IHt9KTogTG9nZ2VyIHtcclxuICBjb25zdCByZXRhaW5EYXlzID0gb3B0aW9ucy5yZXRhaW5EYXlzID8/IDE0XHJcbiAgY29uc3QgcmluZzogTG9nRW50cnlbXSA9IFtdXHJcbiAgbGV0IGxhc3RDbGVhbnVwID0gMFxyXG5cclxuICAvKipcclxuICAgKiBcdTUyMjBcdTYzODlcdThEODVcdThGQzdcdTRGRERcdTc1NTlcdTU5MjlcdTY1NzBcdTc2ODRcdTY1RTVcdTVGRDdcdTY1ODdcdTRFRjZcdUZGMDhcdTY3MDBcdTU5MUEgNiBcdTVDMEZcdTY1RjZcdTUwNUFcdTRFMDBcdTZCMjFcdUZGMDlcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBjbGVhbnVwKCk6IHZvaWQge1xyXG4gICAgY29uc3Qgbm93ID0gRGF0ZS5ub3coKVxyXG4gICAgaWYgKG5vdyAtIGxhc3RDbGVhbnVwIDwgNiAqIDM2MDBfMDAwKSByZXR1cm5cclxuICAgIGxhc3RDbGVhbnVwID0gbm93XHJcbiAgICBjb25zdCBkaXIgPSBlbnN1cmVEaXIoZGF0YURpcignbG9ncycpKVxyXG4gICAgdHJ5IHtcclxuICAgICAgZm9yIChjb25zdCBuYW1lIG9mIHJlYWRkaXJTeW5jKGRpcikpIHtcclxuICAgICAgICBjb25zdCBwYXRoID0gam9pbihkaXIsIG5hbWUpXHJcbiAgICAgICAgaWYgKG5vdyAtIHN0YXRTeW5jKHBhdGgpLm10aW1lTXMgPiByZXRhaW5EYXlzICogODY0MDBfMDAwKSB1bmxpbmtTeW5jKHBhdGgpXHJcbiAgICAgIH1cclxuICAgIH0gY2F0Y2gge1xyXG4gICAgICAvLyBcdTZFMDVcdTc0MDZcdTU5MzFcdThEMjVcdTRFMERcdTVGNzFcdTU0Q0RcdTUxOTlcdTY1RTVcdTVGRDdcclxuICAgIH1cclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NTE5OVx1NEUwMFx1Njc2MVx1NjVFNVx1NUZEN1x1RkYxQVx1ODEzMVx1NjU0RiBcdTIxOTIgXHU4RkRCXHU3M0FGXHU1RjYyXHU3RjEzXHU1MUIyIFx1MjE5MiBcdThGRkRcdTUyQTBcdTY1ODdcdTRFRjYgXHUyMTkyIFx1OEY2Q1x1N0VEOSBEU0hcdTMwMDJcclxuICAgKiBAcGFyYW0gbGV2ZWwgXHU3RUE3XHU1MjJCXHUzMDAyXHJcbiAgICogQHBhcmFtIGFyZWEgXHU1MzNBXHU1N0RGXHU2ODA3XHU3QjdFXHUzMDAyXHJcbiAgICogQHBhcmFtIG1lc3NhZ2UgXHU2NzJBXHU4MTMxXHU2NTRGXHU3Njg0XHU2QjYzXHU2NTg3XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU1MTk5XHU1MTY1XHU3Njg0XHU5MEEzXHU2NzYxXHU4QkIwXHU1RjU1XHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gd3JpdGUobGV2ZWw6IExvZ0xldmVsLCBhcmVhOiBzdHJpbmcsIG1lc3NhZ2U6IHN0cmluZyk6IExvZ0VudHJ5IHtcclxuICAgIGNvbnN0IHRleHQgPSByZWRhY3QobWVzc2FnZSlcclxuICAgIGNvbnN0IG5vdyA9IG5ldyBEYXRlKClcclxuICAgIGNvbnN0IHBhZCA9IChuOiBudW1iZXIpOiBzdHJpbmcgPT4gU3RyaW5nKG4pLnBhZFN0YXJ0KDIsICcwJylcclxuICAgIGNvbnN0IGRheSA9IGAke25vdy5nZXRGdWxsWWVhcigpfS0ke3BhZChub3cuZ2V0TW9udGgoKSArIDEpfS0ke3BhZChub3cuZ2V0RGF0ZSgpKX1gXHJcbiAgICBjb25zdCB0aW1lID0gYCR7cGFkKG5vdy5nZXRIb3VycygpKX06JHtwYWQobm93LmdldE1pbnV0ZXMoKSl9OiR7cGFkKG5vdy5nZXRTZWNvbmRzKCkpfWBcclxuICAgIGNvbnN0IGVudHJ5OiBMb2dFbnRyeSA9IHsgdDogbm93LmdldFRpbWUoKSwgdGltZSwgbGV2ZWwsIGFyZWEsIHRleHQgfVxyXG4gICAgcmluZy5wdXNoKGVudHJ5KVxyXG4gICAgaWYgKHJpbmcubGVuZ3RoID4gUklOR19TSVpFKSByaW5nLnNoaWZ0KClcclxuICAgIHRyeSB7XHJcbiAgICAgIGFwcGVuZEZpbGVTeW5jKGpvaW4oZW5zdXJlRGlyKGRhdGFEaXIoJ2xvZ3MnKSksIGBsdW1hLSR7ZGF5fS5sb2dgKSwgYCR7ZGF5fSAke3RpbWV9IFske2xldmVsfV0gWyR7YXJlYX1dICR7dGV4dH1cXG5gLCAndXRmOCcpXHJcbiAgICB9IGNhdGNoIHtcclxuICAgICAgLy8gXHU3OEMxXHU3NkQ4XHU2RUUxIC8gXHU2NzQzXHU5NjUwXHU0RTBEXHU4REIzXHU2NUY2XHU1M0VBXHU3NTU5XHU1MTg1XHU1QjU4XHU5MUNDXHU3Njg0XHJcbiAgICB9XHJcbiAgICB0cnkge1xyXG4gICAgICBjb25zdCBob3N0ID0gb3B0aW9ucy5kc2g/LmxvZ2dlclxyXG4gICAgICBjb25zdCBsaW5lID0gYGx1bWFbJHthcmVhfV06ICR7dGV4dH1gXHJcbiAgICAgIGlmIChsZXZlbCA9PT0gJ2Vycm9yJykgaG9zdD8uZXJyb3I/LihsaW5lKVxyXG4gICAgICBlbHNlIGlmIChsZXZlbCA9PT0gJ3dhcm4nKSBob3N0Py53YXJuPy4obGluZSlcclxuICAgICAgZWxzZSBpZiAobGV2ZWwgPT09ICdpbmZvJykgaG9zdD8uaW5mbz8uKGxpbmUpXHJcbiAgICB9IGNhdGNoIHtcclxuICAgICAgLy8gRFNIIGxvZ2dlciBcdTVGNjJcdTcyQjZcdTUzRDhcdTRFODZcdTRFNUZcdTRFMERcdTVGNzFcdTU0Q0RcdTY3MkNcdTYzRDJcdTRFRjZcdTY1RTVcdTVGRDdcclxuICAgIH1cclxuICAgIGNsZWFudXAoKVxyXG4gICAgcmV0dXJuIGVudHJ5XHJcbiAgfVxyXG5cclxuICByZXR1cm4ge1xyXG4gICAgY2hpbGQoYXJlYTogc3RyaW5nKTogTG9nU2luayB7XHJcbiAgICAgIGNvbnN0IHNpbmsgPSB7fSBhcyBMb2dTaW5rXHJcbiAgICAgIGZvciAoY29uc3QgbGV2ZWwgb2YgTEVWRUxTKSB7XHJcbiAgICAgICAgc2lua1tsZXZlbF0gPSAoLi4uYXJnczogdW5rbm93bltdKTogdm9pZCA9PiB7XHJcbiAgICAgICAgICB3cml0ZShsZXZlbCwgYXJlYSwgYXJncy5tYXAoZm9ybWF0KS5qb2luKCcgJykpXHJcbiAgICAgICAgfVxyXG4gICAgICB9XHJcbiAgICAgIHJldHVybiBzaW5rXHJcbiAgICB9LFxyXG4gICAgcmVjZW50KGxpbWl0ID0gMjAwKTogTG9nRW50cnlbXSB7XHJcbiAgICAgIHJldHVybiByaW5nLnNsaWNlKC1saW1pdClcclxuICAgIH0sXHJcbiAgICBjbGVhcigpOiB2b2lkIHtcclxuICAgICAgcmluZy5sZW5ndGggPSAwXHJcbiAgICAgIHRyeSB7XHJcbiAgICAgICAgcm1TeW5jKGRhdGFEaXIoJ2xvZ3MnKSwgeyByZWN1cnNpdmU6IHRydWUsIGZvcmNlOiB0cnVlIH0pXHJcbiAgICAgIH0gY2F0Y2gge1xyXG4gICAgICAgIC8vIFx1NTIyMFx1NEUwRFx1NjM4OVx1NUMzMVx1NzU1OVx1Nzc0MFx1RkYwQ1x1NEUwRFx1NUY3MVx1NTRDRFx1OTE0RFx1N0Y2RVx1OTFDRFx1N0Y2RVxyXG4gICAgICB9XHJcbiAgICB9LFxyXG4gIH1cclxufVxyXG4iLCAiLy8gTHVtYSBcdTAwQjcgXHU2NTcwXHU2MzZFXHU3NkVFXHU1RjU1XHU0RTBFIEpTT04gXHU4QkZCXHU1MTk5XHVGRjA4XHU2NzJDXHU1QzQyXHU0RTBEXHU0RjlEXHU4RDU2XHU0RUZCXHU0RjU1IERTSCAvIE9uZUJvdCBcdTRFRTNcdTc4MDFcdUZGMDlcclxuLy9cclxuLy8gXHU2MjQwXHU2NzA5XHU4NDNEXHU3NkQ4XHU3Njg0XHU0RTFDXHU4OTdGXHU5MEZEXHU2NTNFICVVU0VSUFJPRklMRSVcXC5kc2hcXHBsdWdpbnMtZGF0YVxcbHVtYVxcIFx1NEUwQlx1RkYwQ1x1OTFDRFx1ODhDNVx1NTM0N1x1N0VBN1x1NEUwRFx1NEUyMlx1MzAwMlxyXG4vLyBcdTUxOTlcdTY1ODdcdTRFRjZcdTRFMDBcdTVGOEJcdTMwMENcdTUxNDhcdTUxOTlcdTRFMzRcdTY1RjZcdTY1ODdcdTRFRjZcdTUxOERcdTY1MzlcdTU0MERcdTMwMERcdUZGMENcdTkwN0ZcdTUxNERcdThGREJcdTdBMEJcdTg4QUJcdTVGM0FcdTY3NDBcdTY1RjZcdTc1NTlcdTRFMEJcdTUzNEFcdTYyMkEgSlNPTlx1MzAwMlxyXG5cclxuaW1wb3J0IHsgZXhpc3RzU3luYywgbWtkaXJTeW5jLCByZWFkRmlsZVN5bmMsIHJlbmFtZVN5bmMsIHdyaXRlRmlsZVN5bmMgfSBmcm9tICdub2RlOmZzJ1xyXG5pbXBvcnQgeyBob21lZGlyIH0gZnJvbSAnbm9kZTpvcydcclxuaW1wb3J0IHsgZGlybmFtZSwgam9pbiB9IGZyb20gJ25vZGU6cGF0aCdcclxuXHJcbmV4cG9ydCB7IGV4aXN0c1N5bmMgfVxyXG5cclxuLyoqXHJcbiAqIERTSCBcdTRFM0JcdTc2RUVcdTVGNTVcdUZGMUFcdTRGMThcdTUxNDhcdThCRkJcdTczQUZcdTU4ODNcdTUzRDhcdTkxQ0YgRFNIX0hPTUVcdUZGMENcdTU0MjZcdTUyMTlcdTc1Mjggfi8uZHNoXHUzMDAyXHJcbiAqIEByZXR1cm5zIERTSCBcdTY1NzBcdTYzNkVcdTY4MzlcdTc2RUVcdTVGNTVcdTc2ODRcdTdFRERcdTVCRjlcdThERUZcdTVGODRcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBkc2hIb21lKCk6IHN0cmluZyB7XHJcbiAgcmV0dXJuIHByb2Nlc3MuZW52LkRTSF9IT01FIHx8IGpvaW4oaG9tZWRpcigpLCAnLmRzaCcpXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTYzRDJcdTRFRjZcdTY1NzBcdTYzNkVcdTc2RUVcdTVGNTVcdUZGMUFcdTlFRDhcdThCQTQgfi8uZHNoL3BsdWdpbnMtZGF0YS9sdW1hL1x1RkYwQ1x1NTNFRlx1NzUyOCBMVU1BX0RBVEFfRElSIFx1ODk4Nlx1NzZENlx1RkYwOFx1NkQ0Qlx1OEJENVx1NzUyOFx1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gcGFydHMgXHU0RjlEXHU2QjIxXHU2MkZDXHU1NzI4XHU2NTcwXHU2MzZFXHU3NkVFXHU1RjU1XHU1NDBFXHU5NzYyXHU3Njg0XHU1QjUwXHU4REVGXHU1Rjg0XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NjJGQ1x1NTk3RFx1NzY4NFx1N0VERFx1NUJGOVx1OERFRlx1NUY4NFx1RkYwOFx1NEUwRFx1NEZERFx1OEJDMVx1NUI1OFx1NTcyOFx1RkYwOVx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIGRhdGFEaXIoLi4ucGFydHM6IHN0cmluZ1tdKTogc3RyaW5nIHtcclxuICBjb25zdCBiYXNlID0gcHJvY2Vzcy5lbnYuTFVNQV9EQVRBX0RJUiB8fCBqb2luKGRzaEhvbWUoKSwgJ3BsdWdpbnMtZGF0YScsICdsdW1hJylcclxuICByZXR1cm4gam9pbihiYXNlLCAuLi5wYXJ0cylcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1OTE0RFx1N0Y2RVx1NjU4N1x1NEVGNlx1OERFRlx1NUY4NFx1RkYxQX4vLmRzaC9wbHVnaW5zLWRhdGEvbHVtYS9jb25maWcuanNvblx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTdFRERcdTVCRjlcdThERUZcdTVGODRcdUZGMDhcdTRFMERcdTRGRERcdThCQzFcdTVCNThcdTU3MjhcdUZGMDlcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBjb25maWdGaWxlKCk6IHN0cmluZyB7XHJcbiAgcmV0dXJuIGRhdGFEaXIoJ2NvbmZpZy5qc29uJylcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1Nzg2RVx1NEZERFx1NzZFRVx1NUY1NVx1NUI1OFx1NTcyOFx1RkYwOFx1OTAxMlx1NUY1Mlx1NTIxQlx1NUVGQVx1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gcGF0aCBcdTc2RUVcdTY4MDdcdTc2RUVcdTVGNTVcdTMwMDJcclxuICogQHJldHVybnMgXHU1NDBDXHU0RTAwXHU0RTJBXHU4REVGXHU1Rjg0XHVGRjBDXHU2NUI5XHU0RkJGXHU5NEZFXHU1RjBGXHU0RjdGXHU3NTI4XHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gZW5zdXJlRGlyKHBhdGg6IHN0cmluZyk6IHN0cmluZyB7XHJcbiAgbWtkaXJTeW5jKHBhdGgsIHsgcmVjdXJzaXZlOiB0cnVlIH0pXHJcbiAgcmV0dXJuIHBhdGhcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1OEJGQiBKU09OIFx1NjU4N1x1NEVGNlx1RkYxQlx1NjU4N1x1NEVGNlx1NEUwRFx1NUI1OFx1NTcyOFx1MzAwMVx1NTE4NVx1NUJCOVx1NTc0Rlx1NjM4OVx1MzAwMVx1NUI1N1x1NkJCNVx1N0M3Qlx1NTc4Qlx1NEUwRFx1NUJGOVx1OTBGRFx1OTAwMFx1NTZERSBmYWxsYmFja1x1RkYwQ1x1NEUwRFx1NjI5Qlx1NUYwMlx1NUUzOFx1MzAwMlxyXG4gKiBAcGFyYW0gZmlsZSBcdTY1ODdcdTRFRjZcdTdFRERcdTVCRjlcdThERUZcdTVGODRcdTMwMDJcclxuICogQHBhcmFtIGZhbGxiYWNrIFx1OUVEOFx1OEJBNFx1NTAzQ1x1RkYwOFx1NEYyMFx1NTFGRFx1NjU3MFx1NTIxOVx1NkJDRlx1NkIyMVx1NzNCMFx1N0I5N1x1RkYwOVx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTg5RTNcdTY3OTBcdTUxRkFcdTc2ODRcdTUwM0NcdTYyMTYgZmFsbGJhY2tcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiByZWFkSnNvbjxUPihmaWxlOiBzdHJpbmcsIGZhbGxiYWNrOiBUKTogVCB7XHJcbiAgdHJ5IHtcclxuICAgIGxldCB0ZXh0ID0gcmVhZEZpbGVTeW5jKGZpbGUsICd1dGY4JylcclxuICAgIGlmICh0ZXh0LmNoYXJDb2RlQXQoMCkgPT09IDB4ZmVmZikgdGV4dCA9IHRleHQuc2xpY2UoMSlcclxuICAgIHJldHVybiBKU09OLnBhcnNlKHRleHQpIGFzIFRcclxuICB9IGNhdGNoIHtcclxuICAgIHJldHVybiBmYWxsYmFja1xyXG4gIH1cclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NTE5OSBKU09OIFx1NjU4N1x1NEVGNlx1RkYwOFVURi04XHUzMDAxMiBcdTdBN0FcdTY4M0NcdTdGMjlcdThGREJcdTMwMDFcdTUxNDhcdTUxOTlcdTRFMzRcdTY1RjZcdTY1ODdcdTRFRjZcdTUxOERcdTY1MzlcdTU0MERcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIGZpbGUgXHU2NTg3XHU0RUY2XHU3RUREXHU1QkY5XHU4REVGXHU1Rjg0XHVGRjBDXHU3MjM2XHU3NkVFXHU1RjU1XHU0RjFBXHU4MUVBXHU1MkE4XHU1MjFCXHU1RUZBXHUzMDAyXHJcbiAqIEBwYXJhbSB2YWx1ZSBcdTRFRkJcdTYxMEZcdTUzRUZcdTVFOEZcdTUyMTdcdTUzMTZcdTUwM0NcdTMwMDJcclxuICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gd3JpdGVKc29uKGZpbGU6IHN0cmluZywgdmFsdWU6IHVua25vd24pOiB2b2lkIHtcclxuICBlbnN1cmVEaXIoZGlybmFtZShmaWxlKSlcclxuICBjb25zdCB0bXAgPSBgJHtmaWxlfS50bXAtJHtwcm9jZXNzLnBpZH1gXHJcbiAgd3JpdGVGaWxlU3luYyh0bXAsIEpTT04uc3RyaW5naWZ5KHZhbHVlLCBudWxsLCAyKSwgJ3V0ZjgnKVxyXG4gIHJlbmFtZVN5bmModG1wLCBmaWxlKVxyXG59XHJcbiIsICIvLyBMdW1hIFx1MDBCNyBcdTgxMzFcdTY1NEZcdUZGMUF0b2tlblx1MzAwMVx1NUJDNlx1NzgwMVx1MzAwMUNvb2tpZSBcdTRFMERcdThCQjhcdTUzOUZcdTY4MzdcdTUxRkFcdTczQjBcdTU3MjhcdTY1RTVcdTVGRDdcdTU0OENcdTk3NjJcdTY3N0ZcdTYzQTVcdTUzRTNcdTkxQ0NcdTMwMDJcclxuXHJcbi8qKiBcdTU2RkFcdTVCOUFcdTg5QzRcdTUyMTlcdUZGMUFcdTVFMzhcdTg5QzFcdTc2ODRcdTMwMENcdTc3MEJcdThENzdcdTY3NjVcdTVDMzFcdTY2MkZcdTVCQzZcdTk0QTVcdTMwMERcdTc2ODRcdTUxOTlcdTZDRDVcdUZGMENcdTRFMDBcdTVGOEJcdTYyQjlcdTYyMTAgKioqXHUzMDAyICovXHJcbmNvbnN0IFBBVFRFUk5TOiBSZWFkb25seUFycmF5PHJlYWRvbmx5IFtSZWdFeHAsIHN0cmluZ10+ID0gW1xyXG4gIC8vIEF1dGhvcml6YXRpb246IEJlYXJlciB4eHhcdUZGMDhcdTg5ODFcdTUxNDhcdTRFOEVcdTRFMEJcdTk3NjJcdTc2ODQga2V5PXZhbHVlXHVGRjBDXHU1NDI2XHU1MjE5XHU1M0VBXHU1MjY5IFwiQmVhcmVyXCIgXHU4OEFCXHU2MkI5XHU2Mzg5XHVGRjA5XHJcbiAgWy8oQXV0aG9yaXphdGlvbltcIiddP1xccypbOj1dXFxzKltcIiddPykoPzpCZWFyZXJcXHMrKT9bQS1aYS16MC05Ll9+Ky89LV17OCx9L2dpLCAnJDEqKionXSxcclxuICAvLyBrZXk9dmFsdWUgLyBrZXk6IHZhbHVlXHJcbiAgWy8oKD86YWNjZXNzW18tXT90b2tlbnx0b2tlbnxwYXNzd29yZHxwYXNzd2R8cHdkfHNlY3JldHxhcGlbXy1dP2tleXxjb29raWV8YXV0aG9yaXphdGlvbilbXCInXT9cXHMqWzo9XVxccypbXCInXT8pKFteXFxzXCInLDsmXXs0LH0pL2dpLCAnJDEqKionXSxcclxuICAvLyBCZWFyZXIgeHh4XHJcbiAgWy8oQmVhcmVyXFxzKylbQS1aYS16MC05Ll9+Ky89LV17OCx9L2csICckMSoqKiddLFxyXG4gIC8vIHNrLSBcdTVGMDBcdTU5MzRcdTc2ODRcdTVCQzZcdTk0QTVcclxuICBbL1xcYnNrLVtBLVphLXowLTlfLV17MTYsfVxcYi9nLCAnc2stKioqJ10sXHJcbiAgLy8gVVJMIFx1NjdFNVx1OEJFMlx1NTNDMlx1NjU3MFx1OTFDQ1x1NzY4NCB0b2tlblxyXG4gIFsvKFs/Jl0oPzp0b2tlbnxhY2Nlc3NfdG9rZW58a2V5KT0pW14mXFxzXSsvZ2ksICckMSoqKiddLFxyXG5dXHJcblxyXG4vKiogXHU4RkQwXHU4ODRDXHU2NUY2XHU3NjdCXHU4QkIwXHU3Njg0XHU2NTRGXHU2MTFGXHU1MDNDXHVGRjA4XHU2QkQ0XHU1OTgyXHU1RjUzXHU1MjREIE9uZUJvdCB0b2tlblx1RkYwOVx1RkYxQVx1NTFGQVx1NzNCMFx1NUMzMVx1NjU3NFx1NkJCNVx1NjZGRlx1NjM2Mlx1MzAwMiAqL1xyXG5jb25zdCBrbm93biA9IG5ldyBTZXQ8c3RyaW5nPigpXHJcblxyXG4vKipcclxuICogXHU3NjdCXHU4QkIwXHU0RTAwXHU0RTJBXHU2NTRGXHU2MTFGXHU1MDNDXHVGRjBDXHU0RTRCXHU1NDBFXHU2MjQwXHU2NzA5XHU2NUU1XHU1RkQ3IC8gXHU2M0E1XHU1M0UzXHU2NTg3XHU2NzJDXHU5MUNDXHU1MUZBXHU3M0IwXHU1QjgzXHU5MEZEXHU0RjFBXHU4OEFCXHU2MkI5XHU2Mzg5XHUzMDAyXHJcbiAqIEBwYXJhbSB2YWx1ZSBcdTY1NEZcdTYxMUZcdTUwM0NcdUZGMUJcdTc3RURcdTRFOEUgNiBcdTVCNTdcdTdCMjZcdTc2ODRcdTRFMERcdTc2N0JcdThCQjBcdUZGMDhcdTU5MkFcdTVCQjlcdTY2MTNcdThCRUZcdTRGMjRcdTZCNjNcdTVFMzhcdTY1ODdcdTY3MkNcdUZGMDlcdTMwMDJcclxuICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gcmVnaXN0ZXJTZWNyZXQodmFsdWU6IHVua25vd24pOiB2b2lkIHtcclxuICBjb25zdCB0ZXh0ID0gU3RyaW5nKHZhbHVlID8/ICcnKVxyXG4gIGlmICh0ZXh0Lmxlbmd0aCA+PSA2KSBrbm93bi5hZGQodGV4dClcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NjI4QVx1NEUwMFx1NkJCNVx1NjU4N1x1NjcyQ1x1OTFDQ1x1NURGMlx1NzdFNVx1NzY4NFx1NjU0Rlx1NjExRlx1NTAzQ1x1MzAwMVx1NUUzOFx1ODlDMVx1NUJDNlx1OTRBNVx1NTE5OVx1NkNENVx1NTE2OFx1OTBFOFx1NjZGRlx1NjM2Mlx1NjIxMCAqKipcdTMwMDJcclxuICogQHBhcmFtIHRleHQgXHU1MzlGXHU1OUNCXHU2NTg3XHU2NzJDXHVGRjA4XHU0RUZCXHU2MTBGXHU3QzdCXHU1NzhCXHVGRjBDXHU1MTg1XHU5MEU4XHU4RjZDXHU1QjU3XHU3QjI2XHU0RTMyXHVGRjA5XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1ODEzMVx1NjU0Rlx1NTQwRVx1NzY4NFx1NjU4N1x1NjcyQ1x1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIHJlZGFjdCh0ZXh0OiB1bmtub3duKTogc3RyaW5nIHtcclxuICBsZXQgb3V0ID0gU3RyaW5nKHRleHQgPz8gJycpXHJcbiAgZm9yIChjb25zdCB2YWx1ZSBvZiBrbm93bikge1xyXG4gICAgaWYgKHZhbHVlICYmIG91dC5pbmNsdWRlcyh2YWx1ZSkpIG91dCA9IG91dC5zcGxpdCh2YWx1ZSkuam9pbignKioqJylcclxuICB9XHJcbiAgZm9yIChjb25zdCBbcmUsIHJlcF0gb2YgUEFUVEVSTlMpIG91dCA9IG91dC5yZXBsYWNlKHJlLCByZXApXHJcbiAgcmV0dXJuIG91dFxyXG59XHJcbiIsICIvLyBMdW1hIFx1MDBCNyBcdTYzQTdcdTUyMzZcdTk3NjJcdUZGMUFcdTkxNERcdTdGNkVcdTMwMDFTbm93THVtYSBcdThGREJcdTdBMEJcdTRFMEVcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTYzQTVcdTUxNjVcdTMwMDFcdTk3NjJcdTY3N0ZcdTcyQjZcdTYwMDFcdTMwMDJcclxuLy9cclxuLy8gXHUyNkEwIFFRIFx1N0Y1MVx1NTE3M1x1RkYwOE9uZUJvdFx1RkYwOVx1NzY4NFx1OEZERVx1NjNBNVx1OTAzQlx1OEY5MVx1NURGMlx1NzlGQlx1OTY2NFx1RkYwQ1x1N0I0OVx1Nzc0MFx1OTFDRFx1NTE5OVx1RkYxQVx1OEZEOVx1OTFDQ1x1NEUwRFx1NjMwMVx1NjcwOVx1NEVGQlx1NEY1NVx1OEZERVx1NjNBNVx1NzJCNlx1NjAwMVx1RkYwQ1xyXG4vLyAgIFx1NTNFQVx1NEZERFx1NzU1OVx1MzAwQ1x1OEJGQiBTbm93THVtYSBcdTkxNERcdTdGNkVcdTkxQ0NcdTc2ODRcdTU3MzBcdTU3NDBcdTMwMERcdThGRDlcdTRFMDBcdTRFMkFcdTgwRkRcdTUyOUJcdUZGMDhcdTc1MjhcdTY3NjVcdTUyMjRcdTY1QURcdTVCODNcdTY3MDlcdTZDQTFcdTY3MDlcdTU3MjhcdThERDFcdTMwMDFcdTdBRUZcdTUzRTNcdTU3MjhcdTU0RUFcdUZGMDlcdTMwMDJcclxuLy8gXHU1MjA2XHU1QzQyXHVGRjFBXHU4RkQ5XHU5MUNDXHU1M0VBXHU4QkE0XHUzMDBDXHU5MTREXHU3RjZFICsgU25vd0x1bWEgXHU3QkExXHU3NDA2XHU1NjY4ICsgXHU4NDNEXHU3NkQ4XHUzMDBEXHVGRjBDXHU0RTBEXHU4QkE0IEhUVFBcdUZGMDhyZXEvcmVzIFx1NTcyOCBob3N0L3JvdXRlcy50c1x1RkYwOVx1MzAwMVxyXG4vLyBcdTRFMERcdThCQTRcdTk3NjJcdTY3N0YgVUlcdUZGMENcdTYyNDBcdTRFRTVcdTgwRkRcdTgxMzFcdTc5QkIgd2ViU2VydmVyIFx1NTM1NVx1NzJFQ1x1NkQ0Qlx1OEJENVx1MzAwMlxyXG5cclxuaW1wb3J0IHsgc3Bhd24gfSBmcm9tICdub2RlOmNoaWxkX3Byb2Nlc3MnXHJcbmltcG9ydCB7IHJtU3luYyB9IGZyb20gJ25vZGU6ZnMnXHJcblxyXG5pbXBvcnQgeyBsb2FkQ29uZmlnLCBtZXJnZUNvbmZpZywgc2F2ZUNvbmZpZyB9IGZyb20gJy4uL2NvcmUvY29uZmlnLmpzJ1xyXG5pbXBvcnQgdHlwZSB7IEx1bWFDb25maWcgfSBmcm9tICcuLi9jb3JlL2NvbmZpZy5qcydcclxuaW1wb3J0IHR5cGUgeyBMb2dnZXIsIExvZ0VudHJ5IH0gZnJvbSAnLi4vY29yZS9sb2dnZXIuanMnXHJcbmltcG9ydCB7IHJlZ2lzdGVyU2VjcmV0IH0gZnJvbSAnLi4vY29yZS9yZWRhY3QuanMnXHJcbmltcG9ydCB7IGNvbmZpZ0ZpbGUsIGRhdGFEaXIsIGVuc3VyZURpciB9IGZyb20gJy4uL2NvcmUvc3RvcmUuanMnXHJcbmltcG9ydCB7IHNlbmRQcml2YXRlTWVzc2FnZSB9IGZyb20gJy4uL29uZWJvdC9hY3Rpb24uanMnXHJcbmltcG9ydCB7IGRldGVjdEluc3RhbGwsIERPV05MT0FEX1BBR0UsIHJlYWRPbmVCb3RFbmRwb2ludCB9IGZyb20gJy4uL29uZWJvdC9zbm93bHVtYS9kZXRlY3QuanMnXHJcbmltcG9ydCB0eXBlIHsgRGV0ZWN0ZWRFbmRwb2ludCwgSW5zdGFsbEluZm8gfSBmcm9tICcuLi9vbmVib3Qvc25vd2x1bWEvZGV0ZWN0LmpzJ1xyXG5pbXBvcnQgeyBjcmVhdGVTbm93THVtYU1hbmFnZXIsIGRlc2NyaWJlUHJvY2Vzc0xpc3RFcnJvciB9IGZyb20gJy4uL29uZWJvdC9zbm93bHVtYS9tYW5hZ2VyLmpzJ1xyXG5pbXBvcnQgdHlwZSB7IEF0dGFjaFJlc3VsdCwgU25vd0x1bWFNYW5hZ2VyIH0gZnJvbSAnLi4vb25lYm90L3Nub3dsdW1hL21hbmFnZXIuanMnXHJcbmltcG9ydCB0eXBlIHsgU25vd0x1bWFQcm9jZXNzIH0gZnJvbSAnLi4vb25lYm90L3Nub3dsdW1hL3dlYnVpLmpzJ1xyXG5cclxuLyoqIFx1OTc2Mlx1Njc3RiAvc3RhdHVzIFx1OEZENFx1NTZERVx1NzY4NFx1NUI4Q1x1NjU3NFx1NUZFQlx1NzE2N1x1RkYwOFx1NTI0RFx1N0FFRiBzcmMvY2xpZW50L2FwaS50cyBcdTc2ODQgU3RhdHVzUGF5bG9hZCBcdTRFMEVcdTZCNjRcdTVCRjlcdTVFOTRcdUZGMDlcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBQYW5lbFN0YXR1cyB7XHJcbiAgb2s6IHRydWVcclxuICBib3RRUTogc3RyaW5nXHJcbiAgLyoqIFx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1NzY4NFx1NjYzNVx1NzlGMFx1RkYwOFx1NEVDRVx1OEZEQlx1N0EwQlx1NTIxN1x1ODg2OFx1OTFDQ1x1OEJBNFx1NTIzMFx1NzY4NFx1RkYxQlx1OEZEOFx1NkNBMVx1OEJBNFx1NTIzMFx1NUMzMVx1NjYyRlx1N0E3QVx1NEUzMlx1RkYwOVx1MzAwMiAqL1xyXG4gIGJvdE5pY2tuYW1lOiBzdHJpbmdcclxuICBzbm93bHVtYToge1xyXG4gICAgZGlyOiBzdHJpbmdcclxuICAgIGluc3RhbGxlZDogYm9vbGVhblxyXG4gICAgcmVhc29uOiBzdHJpbmdcclxuICAgIHZlcnNpb246IHN0cmluZ1xyXG4gICAgLyoqIFNub3dMdW1hIFx1OTE0RFx1N0Y2RVx1OTFDQ1x1OEJGQlx1NTIzMFx1NzY4NCBPbmVCb3QgXHU1NzMwXHU1NzQwXHVGRjA4XHU4QkNBXHU2NUFEXHU3NTI4XHVGRjFBXHU3QUVGXHU1M0UzXHU5MTREXHU1NzI4XHU1NEVBXHVGRjA5XHUzMDAyICovXHJcbiAgICBlbmRwb2ludEZvdW5kOiBib29sZWFuXHJcbiAgICBodHRwVXJsOiBzdHJpbmdcclxuICAgIHdzVXJsOiBzdHJpbmdcclxuICAgIC8qKiBcdTczQjBcdTU3MjhcdTY3MDlcdTZDQTFcdTY3MDlcdTU3MjhcdThGRDBcdTg4NENcdUZGMDhcdTYzQTdcdTUyMzZcdTUzRjBcdTgwRkRcdTU2REVcdThCRERcdUZGMENcdTYyMTZcdTdBRUZcdTUzRTNcdTU3MjhcdTc2RDFcdTU0MkNcdUZGMENcdTYyMTZcdTYzRDJcdTRFRjZcdTU0MkZcdTUyQThcdTc2ODRcdThGREJcdTdBMEJcdThGRDhcdTZEM0JcdTc3NDBcdUZGMDlcdTMwMDIgKi9cclxuICAgIHJ1bm5pbmc6IGJvb2xlYW5cclxuICAgIC8qKiBcdTk3NjJcdTY3N0ZcdTUyMUFcdTcwQjlcdTRFODZcdTMwMENcdTU0MkZcdTUyQThcdTMwMERcdUZGMENcdThGRDhcdTU3MjhcdTdCNDlcdTdFRDNcdTY3OUNcdTMwMDIgKi9cclxuICAgIHN0YXJ0aW5nOiBib29sZWFuXHJcbiAgICAvKiogXHU2QkNGXHU2QjIxXHU1NDJGXHU1MkE4IERTSCBcdTY1RjZcdTgxRUFcdTUyQThcdTU0MkZcdTUyQThcdUZGMDhcdTk3NjJcdTY3N0ZcdTVGMDBcdTUxNzNcdUZGMDlcdTMwMDIgKi9cclxuICAgIGF1dG9TdGFydDogYm9vbGVhblxyXG4gICAgLyoqIFx1NjYyRlx1NEUwRFx1NjYyRlx1NjNEMlx1NEVGNlx1ODFFQVx1NURGMVx1NTQyRlx1NTJBOFx1NzY4NFx1OEZEOVx1NEUyQVx1OEZEQlx1N0EwQlx1MzAwMiAqL1xyXG4gICAgb3duczogYm9vbGVhblxyXG4gICAgLyoqIFx1NjNBN1x1NTIzNlx1NTNGMFx1RkYwOFdlYlVJXHVGRjA5XHU4RkQ5XHU0RTAwXHU0RkE3XHVGRjFBXHU5NzYyXHU2NzdGXHU4OTgxXHU3NTI4XHU1QjgzXHU1MjI0XHU2NUFEXHUzMDBDXHU4MEZEXHU0RTBEXHU4MEZEXHU2M0E1XHU1MTY1XHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHUzMDBEXHUzMDAyICovXHJcbiAgICB3ZWJ1aToge1xyXG4gICAgICAvKiogXHU2M0E3XHU1MjM2XHU1M0YwXHU1NzMwXHU1NzQwXHUzMDAyICovXHJcbiAgICAgIHVybDogc3RyaW5nXHJcbiAgICAgIC8qKiBcdTYzRDJcdTRFRjZcdTY3MDBcdThGRDFcdTRFMDBcdTZCMjFcdTVERjJcdTc3RTVcdTc2ODRcdTc2N0JcdTVGNTVcdTdFRDNcdThCQkFcdUZGMDhcdTRFMERcdTUxOERcdTc1MjhcdThGNkVcdThCRTJcdTg5RTZcdTUzRDFcdTc2N0JcdTVGNTVcdUZGMDlcdTMwMDIgKi9cclxuICAgICAgbG9nZ2VkSW46IGJvb2xlYW5cclxuICAgICAgLyoqIFx1NzY3Qlx1NUY1NVx1NEUwRFx1NEUwQVx1NjVGNlx1NzY4NFx1NEUwMFx1NTNFNVx1NEVCQVx1OEJERFx1MzAwMiAqL1xyXG4gICAgICBtZXNzYWdlOiBzdHJpbmdcclxuICAgICAgLyoqIFx1NzY3Qlx1NUY1NVx1NzJCNlx1NjAwMVx1NTIwNlx1N0M3Qlx1RkYxQXVua25vd24gLyB1bmF1dGhvcml6ZWQgLyBtdXN0LWNoYW5nZSAvIGxvY2tlZCAvIHN0YWxlIFx1N0I0OVx1MzAwMiAqL1xyXG4gICAgICBjb2RlOiBzdHJpbmdcclxuICAgICAgLyoqIFx1NUJDNlx1NzgwMVx1NjYyRlx1NjNEMlx1NEVGNlx1ODFFQVx1NTJBOFx1NzUxRlx1NjIxMFx1NzY4NFx1RkYwOFx1OTc2Mlx1Njc3Rlx1NTNFRlx1NEVFNVx1NjYzRVx1NzkzQVx1RkYwOVx1MzAwMiAqL1xyXG4gICAgICBwYXNzd29yZEF1dG86IGJvb2xlYW5cclxuICAgIH1cclxuICAgIC8qKiBcdTY3MDBcdThGRDFcdTRFMDBcdTZCMjFcdTMwMENcdTYzQTVcdTUxNjVcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTMwMERcdTc2ODRcdTdFRDNcdThCQkFcdTMwMDIgKi9cclxuICAgIGF0dGFjaDogQXR0YWNoUmVzdWx0XHJcbiAgfVxyXG4gIGNvbmZpZ0ZpbGU6IHN0cmluZ1xyXG4gIGRvd25sb2FkUGFnZTogc3RyaW5nXHJcbiAgbG9nczogTG9nRW50cnlbXVxyXG59XHJcblxyXG4vKiogXHU2M0E3XHU1MjM2XHU5NzYyXHU1QkY5XHU1OTE2XHU2NkI0XHU5NzMyXHU3Njg0XHU1MkE4XHU0RjVDXHVGRjFBXHU4REVGXHU3NTMxXHU1QzQyXHU5MDEwXHU0RTJBXHU4RjZDXHU1M0QxXHVGRjBDXHU4MUVBXHU4RUFCXHU0RTBEXHU1MDVBXHU0RTFBXHU1MkExXHU1MjI0XHU2NUFEXHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgTHVtYUNvbnRyb2wge1xyXG4gIC8qKiBcdTYzRDJcdTRFRjZcdTg4QzVcdThGN0RcdTY1RjZcdThDMDNcdTc1MjhcdUZGMUFcdTUyRkVcdTRFODZcdTMwMENcdTgxRUFcdTUyQThcdTU0MkZcdTUyQThcdTMwMERcdTVDMzFcdTYyOEEgU25vd0x1bWEgXHU2MkM5XHU4RDc3XHU2NzY1XHVGRjFCcmVzb2x2ZSBcdTY1RjZcdTgxRUFcdTUyQThcdTU0MkZcdTUyQTggLyBcdTgxRUFcdTUyQThcdTYzQTVcdTUxNjVcdTVERjJcdTVDM0RcdTUyOUJcdTUwNUFcdThGQzdcdTMwMDIgKi9cclxuICBzdGFydCgpOiBQcm9taXNlPHZvaWQ+XHJcbiAgLyoqIFx1NjNEMlx1NEVGNlx1NTM3OFx1OEY3RFx1NjVGNlx1OEMwM1x1NzUyOFx1RkYxQVx1NTA1Q1x1NjM4OVx1ODFFQVx1NURGMVx1NTQyRlx1NTJBOFx1NzY4NCBTbm93THVtYVx1MzAwMiAqL1xyXG4gIHN0b3AoKTogdm9pZFxyXG4gIC8qKiBcdTYyRkNcdTRFMDBcdTRFRkRcdTk3NjJcdTY3N0ZcdTg5ODFcdTc2ODRcdTVCOENcdTY1NzRcdTcyQjZcdTYwMDFcdTMwMDIgKi9cclxuICBzdGF0dXMoKTogUGFuZWxTdGF0dXNcclxuICAvKiogXHU4QkZCXHU1RjUzXHU1MjREXHU5MTREXHU3RjZFXHVGRjA4XHU5NzYyXHU2NzdGIEdFVCAvY29uZmlnXHVGRjA5XHUzMDAyICovXHJcbiAgY29uZmlnKCk6IHsgb2s6IHRydWU7IGNvbmZpZzogTHVtYUNvbmZpZzsgY29uZmlnRmlsZTogc3RyaW5nIH1cclxuICAvKiogXHU1NDA4XHU1RTc2XHU1RTc2XHU0RkREXHU1QjU4XHU5NzYyXHU2NzdGXHU2M0QwXHU0RUE0XHU3Njg0XHU5MTREXHU3RjZFXHVGRjA4XHU5NzYyXHU2NzdGIFBPU1QgL2NvbmZpZ1x1RkYwOVx1MzAwMiAqL1xyXG4gIHNhdmUocGF0Y2g6IHVua25vd24pOiB7IG9rOiB0cnVlOyBjb25maWc6IEx1bWFDb25maWc7IHN0YXR1czogUGFuZWxTdGF0dXMgfVxyXG4gIC8qKiBcdTUzRDZcdTY3MDBcdThGRDFcdTY1RTVcdTVGRDdcdUZGMDhcdTk3NjJcdTY3N0YgR0VUIC9sb2dzXHVGRjA5XHUzMDAyICovXHJcbiAgbG9ncyhsaW1pdD86IG51bWJlcik6IHsgb2s6IHRydWU7IGxvZ3M6IExvZ0VudHJ5W10gfVxyXG4gIC8qKiBcdTU3MjhcdTdDRkJcdTdFREZcdTY1ODdcdTRFRjZcdTdCQTFcdTc0MDZcdTU2NjhcdTkxQ0NcdTYyNTNcdTVGMDBcdTY1RTVcdTVGRDdcdTY1ODdcdTRFRjZcdTU5MzlcdUZGMDhcdTk3NjJcdTY3N0ZcdTMwMENcdTYyNTNcdTVGMDBcdTY1RTVcdTVGRDdcdTY1ODdcdTRFRjZcdTU5MzlcdTMwMERcdTYzMDlcdTk0QUVcdUZGMDlcdTMwMDIgKi9cclxuICBvcGVuTG9nc0RpcigpOiBQcm9taXNlPHsgb2s6IGJvb2xlYW47IG1lc3NhZ2U6IHN0cmluZyB9PlxyXG4gIC8qKiBcdTZFMDVcdTdBN0FcdTYzRDJcdTRFRjZcdTY1NzBcdTYzNkVcdUZGMDhcdTkxNERcdTdGNkUgKyBcdTY1RTVcdTVGRDcgKyBcdTRGMUFcdThCRERcdTdGMTNcdTVCNThcdUZGMDlcdUZGMENcdTk3NjJcdTY3N0ZcdTMwMENcdThDMDNcdThCRDVcdTMwMERcdTYzMDlcdTk0QUVcdTc1MjhcdTMwMDIgKi9cclxuICByZXNldCgpOiB7IG9rOiB0cnVlOyBjb25maWc6IEx1bWFDb25maWc7IHN0YXR1czogUGFuZWxTdGF0dXMgfVxyXG4gIC8qKiBcdTY4MjFcdTlBOENcdTY3RDBcdTRFMkFcdTc2RUVcdTVGNTVcdTY2MkZcdTRFMERcdTY2MkZcdTgwRkRcdTc1MjhcdTc2ODQgU25vd0x1bWFcdUZGMDhcdTk3NjJcdTY3N0ZcdThGOTNcdTUxNjVcdTY4NDZcdThGQjlcdTRFMEFcdTc2ODRcdTUzNzNcdTY1RjZcdTY4QzBcdTY3RTVcdUZGMENcdTRFMERcdTUyQThcdTVERjJcdTRGRERcdTVCNThcdTc2ODRcdTkxNERcdTdGNkVcdUZGMDlcdTMwMDIgKi9cclxuICBjaGVja0RpcihkaXI6IHN0cmluZyk6IHsgb2s6IHRydWU7IGluc3RhbGxlZDogYm9vbGVhbjsgcmVhc29uOiBzdHJpbmc7IHZlcnNpb246IHN0cmluZyB9XHJcbiAgLyoqIFx1NTQyRlx1NTJBOCBTbm93THVtYVx1RkYwOFx1OTc2Mlx1Njc3Rlx1MzAwQ1x1NTQyRlx1NTJBOCBTbm93THVtYVx1MzAwRFx1NjMwOVx1OTRBRVx1RkYwOVx1MzAwMiAqL1xyXG4gIHNub3dsdW1hU3RhcnQoKTogUHJvbWlzZTx7IG9rOiBib29sZWFuOyBtZXNzYWdlOiBzdHJpbmcgfT5cclxuICAvKiogXHU1M0VBXHU3RUQ5XHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU2Q0U4XHU1MTY1IGhvb2tcdUZGMDhcdTk3NjJcdTY3N0ZcdTMwMENcdTYzQTVcdTUxNjVcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTMwMERcdTYzMDlcdTk0QUVcdUZGMDlcdTMwMDJcdTRGMjAgcGlkIFx1NjVGNlx1NTNFQVx1NkNFOFx1NTE2NVx1OEZEOVx1NEUwMFx1NEUyQVx1OEZEQlx1N0EwQlx1MzAwMiAqL1xyXG4gIHNub3dsdW1hQXR0YWNoKHBpZD86IG51bWJlcik6IFByb21pc2U8eyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nIH0+XHJcbiAgLyoqIFx1NjRBNFx1OTUwMFx1NkNFOFx1NTE2NVx1MzAwMiAqL1xyXG4gIHNub3dsdW1hVW5sb2FkKHBpZD86IG51bWJlcik6IFByb21pc2U8eyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nIH0+XHJcbiAgLyoqIFx1OEJGQiBRUSBcdThGREJcdTdBMEJcdTUyMTdcdTg4NjhcdUZGMDhcdTk3NjJcdTY3N0ZcdTMwMENcdTc3MEJcdTc3MEJcdTY3MDlcdTU0RUFcdTRFOUIgUVEgXHU4RkRCXHU3QTBCXHUzMDBEXHVGRjA5XHUzMDAyICovXHJcbiAgc25vd2x1bWFQcm9jZXNzZXMoKTogUHJvbWlzZTx7IG9rOiBib29sZWFuOyBtZXNzYWdlPzogc3RyaW5nOyBsaXN0OiBTbm93THVtYVByb2Nlc3NbXSB9PlxyXG4gIC8qKiBcdThCQTlcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTdFRDlcdTdCQTFcdTc0MDZcdTU0NThcdTUzRDFcdTRFMDBcdTY3NjFcdTgxRUFcdTZENEJcdTZEODhcdTYwNkZcdUZGMDhcdTU0MTFcdTVCRkNcdTdCMkMgNSBcdTZCNjVcdUZGMDlcdTMwMDIgKi9cclxuICBzbm93bHVtYVRlc3RTZW5kKCk6IFByb21pc2U8eyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nIH0+XHJcbiAgLyoqIFx1OTFDRFx1N0Y2RSBTbm93THVtYSBcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQzZcdTc4MDFcdUZGMDhcdTRFNEJcdTUyNERcdTYyNEJcdTUyQThcdThCQkVcdThGQzdcdTVCQzZcdTc4MDFcdTMwMDFcdTYzRDJcdTRFRjZcdTc2N0JcdTRFMERcdTRFMEFcdTY1RjZcdTc1MjhcdUZGMDlcdTMwMDIgKi9cclxuICBzbm93bHVtYVJlc2V0UGFzc3dvcmQoKTogUHJvbWlzZTx7IG9rOiBib29sZWFuOyBtZXNzYWdlOiBzdHJpbmcgfT5cclxuICAvKiogXHU3M0IwXHU1NzI4XHU1QjU4XHU3Njg0XHU2M0E3XHU1MjM2XHU1M0YwXHU1QkM2XHU3ODAxXHVGRjA4XHU5NzYyXHU2NzdGXHUzMDBDXHU2NjNFXHU3OTNBXHU1QkM2XHU3ODAxXHUzMDBEXHVGRjBDXHU1M0VBXHU1NzI4XHU2NzJDXHU2NzNBXHU5NzYyXHU2NzdGXHU5MUNDXHU3NzBCXHVGRjA5XHUzMDAyICovXHJcbiAgc25vd2x1bWFQYXNzd29yZCgpOiB7IG9rOiB0cnVlOyBwYXNzd29yZDogc3RyaW5nOyBhdXRvOiBib29sZWFuIH1cclxuICAvKiogXHU3M0IwXHU4QkZCIE9uZUJvdCBcdTdGNTFcdTUxNzNcdTU3MzBcdTU3NDBcdUZGMDhcdTU2REVcdTg4NjVcdTZCQ0ZcdTZCMjFcdTkwRkRcdTUzRDZcdTY3MDBcdTY1QjBcdTkxNERcdTdGNkVcdUZGMENcdTY1MzlcdTdBRUZcdTUzRTNcdTU0MEVcdTRFMEJcdTRFMDBcdThGNkVcdTgxRUFcdTUyQThcdTc1MUZcdTY1NDhcdUZGMDlcdTMwMDIgKi9cclxuICBlbmRwb2ludCgpOiBEZXRlY3RlZEVuZHBvaW50XHJcbn1cclxuXHJcbi8qKiBcdTgxRUFcdTUyQThcdTYzQTVcdTUxNjVcdTc2ODRcdTkxQ0RcdThCRDVcdTdBOTdcdTUzRTNcdTRFMEVcdTk1RjRcdTk2OTRcdUZGMDhcdTZCRUJcdTc5RDJcdUZGMDlcdUZGMUFRUSBcdTc2N0JcdTVGNTVcdTYxNjJcdTY1RjZcdTU5MUFcdTdCNDlcdTRFMDBcdTRGMUFcdTUxM0ZcdUZGMENcdThEODVcdTY1RjZcdTVDMzFcdTY1M0VcdTVGMDNcdTMwMDIgKi9cclxuY29uc3QgQVVUT19BVFRBQ0hfV0lORE9XID0gNjAwMDBcclxuY29uc3QgQVVUT19BVFRBQ0hfSU5URVJWQUwgPSAxMDAwMFxyXG5cclxuLyoqIFx1NkJDRlx1NEUyQVx1NUI1N1x1NkJCNVx1NTcyOFx1NjVFNVx1NUZEN1x1OTFDQ1x1NzY4NFx1NUM1NVx1NzkzQVx1NTQwRFx1RkYxQVx1OTUyRVx1NjYyRlx1NjJDRFx1NUU3M1x1NTQwRVx1NzY4NFx1OERFRlx1NUY4NFx1RkYwQ1x1NTAzQ1x1NjYyRlx1N0VEOVx1NEUzQlx1NEVCQVx1NzcwQlx1NzY4NFx1NTQwRFx1NUI1N1x1MzAwMiAqL1xyXG5jb25zdCBDT05GSUdfTEFCRUxTOiBSZWNvcmQ8c3RyaW5nLCBzdHJpbmc+ID0ge1xyXG4gIGJvdFFROiAnXHU1MkE5XHU2MjRCIFFRIFx1NTNGNycsXHJcbiAgdXNlclFROiAnXHU3QkExXHU3NDA2XHU1NDU4IFFRIFx1NTNGNycsXHJcbiAgYXV0b0F0dGFjaDogJ1x1ODFFQVx1NTJBOFx1NjNBNVx1NTE2NScsXHJcbiAgJ3Nub3dsdW1hLmRpcic6ICdTbm93THVtYSBcdTc2RUVcdTVGNTUnLFxyXG4gICdzbm93bHVtYS5hdXRvU3RhcnQnOiAnXHU4MUVBXHU1MkE4XHU1NDJGXHU1MkE4JyxcclxuICAnc25vd2x1bWEud2VidWlQb3J0JzogJ1x1NjNBN1x1NTIzNlx1NTNGMFx1N0FFRlx1NTNFMycsXHJcbiAgJ3Nub3dsdW1hLndlYnVpUGFzc3dvcmQnOiAnXHU2M0E3XHU1MjM2XHU1M0YwXHU1QkM2XHU3ODAxJyxcclxuICAnc25vd2x1bWEucGFzc3dvcmRBdXRvJzogJ1x1NUJDNlx1NzgwMVx1ODFFQVx1NTJBOFx1NzUxRlx1NjIxMFx1NjgwN1x1OEJCMCcsXHJcbn1cclxuXHJcbi8qKiBcdTkxNERcdTdGNkVcdTUwM0NcdTU3MjhcdTY1RTVcdTVGRDdcdTkxQ0NcdTc2ODRcdTVGNjJcdTYwMDFcdUZGMDhcdTUzOUZcdTU5Q0JcdTdDN0JcdTU3OEJcdTUzNzNcdTUzRUZcdUZGMENcdTZCRDRcdThGODNcdTc1MjhcdTRFMjVcdTY4M0NcdTc2RjhcdTdCNDlcdUZGMDlcdTMwMDIgKi9cclxudHlwZSBDb25maWdWYWx1ZSA9IHN0cmluZyB8IG51bWJlciB8IGJvb2xlYW5cclxuXHJcbi8qKlxyXG4gKiBcdTYyOEFcdTkxNERcdTdGNkVcdTYyQ0RcdTVFNzNcdTYyMTBcdTMwMENcdTVCNTdcdTZCQjVcdThERUZcdTVGODQgXHUyMTkyIFx1NTAzQ1x1MzAwRFx1RkYwQ1x1NjVCOVx1NEZCRlx1OTAxMFx1OTg3OVx1NkJENFx1OEY4M1x1MzAwMlxyXG4gKiBAcGFyYW0gY2ZnIFx1NUI4Q1x1NjU3NFx1OTE0RFx1N0Y2RVx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTVCNTdcdTZCQjVcdThERUZcdTVGODRcdTRFMEVcdTVCRjlcdTVFOTRcdTc2ODRcdTUzOUZcdTU5Q0JcdTUwM0NcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIGZsYXR0ZW5Db25maWcoY2ZnOiBMdW1hQ29uZmlnKTogQXJyYXk8W3N0cmluZywgQ29uZmlnVmFsdWVdPiB7XHJcbiAgcmV0dXJuIFtcclxuICAgIFsnYm90UVEnLCBjZmcuYm90UVFdLFxyXG4gICAgWyd1c2VyUVEnLCBjZmcudXNlclFRXSxcclxuICAgIFsnYXV0b0F0dGFjaCcsIGNmZy5hdXRvQXR0YWNoXSxcclxuICAgIFsnc25vd2x1bWEuZGlyJywgY2ZnLnNub3dsdW1hLmRpcl0sXHJcbiAgICBbJ3Nub3dsdW1hLmF1dG9TdGFydCcsIGNmZy5zbm93bHVtYS5hdXRvU3RhcnRdLFxyXG4gICAgWydzbm93bHVtYS53ZWJ1aVBvcnQnLCBjZmcuc25vd2x1bWEud2VidWlQb3J0XSxcclxuICAgIFsnc25vd2x1bWEud2VidWlQYXNzd29yZCcsIGNmZy5zbm93bHVtYS53ZWJ1aVBhc3N3b3JkXSxcclxuICAgIFsnc25vd2x1bWEucGFzc3dvcmRBdXRvJywgY2ZnLnNub3dsdW1hLnBhc3N3b3JkQXV0b10sXHJcbiAgXVxyXG59XHJcblxyXG4vKipcclxuICogXHU2MjhBXHU5MTREXHU3RjZFXHU1MDNDXHU4RjZDXHU2MjEwXHU2NUU1XHU1RkQ3XHU5MUNDXHU1OTdEXHU4QkZCXHU3Njg0XHU2NTg3XHU2NzJDXHVGRjFBXHU3QTdBXHU0RTMyXHU2NjNFXHU3OTNBIChcdTdBN0EpXHVGRjBDXHU1QjU3XHU3QjI2XHU0RTMyXHU1RTI2XHU1RjE1XHU1M0Y3XHUzMDAyXHJcbiAqIEBwYXJhbSB2YWx1ZSBcdTkxNERcdTdGNkVcdTUwM0NcdTMwMDJcclxuICogQHJldHVybnMgXHU1QzU1XHU3OTNBXHU2NTg3XHU2NzJDXHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiBmb3JtYXRDb25maWdWYWx1ZSh2YWx1ZTogQ29uZmlnVmFsdWUgfCB1bmRlZmluZWQpOiBzdHJpbmcge1xyXG4gIGlmICh2YWx1ZSA9PT0gdW5kZWZpbmVkKSByZXR1cm4gJyhcdTY1RTApJ1xyXG4gIGlmICh0eXBlb2YgdmFsdWUgPT09ICdzdHJpbmcnKSByZXR1cm4gdmFsdWUgPyBKU09OLnN0cmluZ2lmeSh2YWx1ZSkgOiAnKFx1N0E3QSknXHJcbiAgcmV0dXJuIFN0cmluZyh2YWx1ZSlcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NzUxRlx1NjIxMFx1OTE0RFx1N0Y2RVx1NTNEOFx1NjZGNFx1OEJGNFx1NjYwRVx1RkYxQVx1NTNFQVx1NTIxN1x1NTFGQVx1NTI0RFx1NTQwRVx1NEUwRFx1NTQwQ1x1NzY4NFx1NUI1N1x1NkJCNVx1RkYwQ1x1NUU3Nlx1NUUyNlx1NEUwQVx1NjVFN1x1NTAzQ1x1NTQ4Q1x1NjVCMFx1NTAzQ1x1MzAwMlxyXG4gKiBcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQzZcdTc4MDFcdTRFMERcdTYyNTNcdTUzNzBcdTY2MEVcdTY1ODdcdUZGMDhcdTY1QjBcdTY1RTdcdTUwM0NcdTkwRkRcdTRFMERcdTUxRkFcdTczQjBcdUZGMDlcdUZGMENcdTUzRUFcdThCRjRcdTVCODNcdTY3MDlcdTZDQTFcdTY3MDlcdTg4QUJcdTY1MzlcdTUyQThcdTMwMDJcclxuICogQHBhcmFtIGJlZm9yZSBcdTRGRERcdTVCNThcdTUyNERcdTc2ODRcdTkxNERcdTdGNkVcdTMwMDJcclxuICogQHBhcmFtIGFmdGVyIFx1NEZERFx1NUI1OFx1NTQwRVx1NzY4NFx1OTE0RFx1N0Y2RVx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTVGNjJcdTU5ODIgYFx1NTJBOVx1NjI0QiBRUSBcdTUzRjc6IFwiMTExXCIgXHUyMTkyIFwiMjIyXCJcdUZGMUJcdTYzQTdcdTUyMzZcdTUzRjBcdTdBRUZcdTUzRTM6IDUwOTkgXHUyMTkyIDYwMDBgXHVGRjFCXHU2NUUwXHU1M0Q4XHU1MzE2XHU2NUY2XHU4RkQ0XHU1NkRFXHU3QTdBXHU0RTMyXHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiBkZXNjcmliZUNvbmZpZ0NoYW5nZXMoYmVmb3JlOiBMdW1hQ29uZmlnLCBhZnRlcjogTHVtYUNvbmZpZyk6IHN0cmluZyB7XHJcbiAgY29uc3QgcHJldiA9IG5ldyBNYXAoZmxhdHRlbkNvbmZpZyhiZWZvcmUpKVxyXG4gIGNvbnN0IHBhcnRzOiBzdHJpbmdbXSA9IFtdXHJcbiAgZm9yIChjb25zdCBba2V5LCB2YWx1ZV0gb2YgZmxhdHRlbkNvbmZpZyhhZnRlcikpIHtcclxuICAgIGNvbnN0IG9sZFZhbHVlID0gcHJldi5nZXQoa2V5KVxyXG4gICAgaWYgKG9sZFZhbHVlID09PSB2YWx1ZSkgY29udGludWVcclxuICAgIGNvbnN0IGxhYmVsID0gQ09ORklHX0xBQkVMU1trZXldID8/IGtleVxyXG4gICAgaWYgKGtleSA9PT0gJ3Nub3dsdW1hLndlYnVpUGFzc3dvcmQnKSB7XHJcbiAgICAgIHBhcnRzLnB1c2goYCR7bGFiZWx9OiAoXHU1REYyXHU2NTM5XHU1MkE4XHVGRjBDXHU0RTBEXHU2MjUzXHU1MzcwKWApXHJcbiAgICAgIGNvbnRpbnVlXHJcbiAgICB9XHJcbiAgICBwYXJ0cy5wdXNoKGAke2xhYmVsfTogJHtmb3JtYXRDb25maWdWYWx1ZShvbGRWYWx1ZSl9IFx1MjE5MiAke2Zvcm1hdENvbmZpZ1ZhbHVlKHZhbHVlKX1gKVxyXG4gIH1cclxuICByZXR1cm4gcGFydHMuam9pbignXHVGRjFCJylcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NTIxQlx1NUVGQVx1NjNBN1x1NTIzNlx1OTc2Mlx1MzAwMlxyXG4gKiBAcGFyYW0gbG9nZ2VyIFx1NjNEMlx1NEVGNlx1NjVFNVx1NUZEN1x1NTY2OFx1RkYwOFx1NTE4NVx1OTBFOFx1NjMwOVx1NTMzQVx1NTdERlx1NTNENiBjb3JlIC8gc25vd2x1bWEgXHU0RTI0XHU0RTJBXHU1MUZBXHU1M0UzXHVGRjA5XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NjNBN1x1NTIzNlx1OTc2Mlx1NUI5RVx1NEY4Qlx1RkYwQ1x1NzJCNlx1NjAwMVx1NTE2OFx1OTBFOFx1NUMwMVx1ODhDNVx1NTcyOFx1OTVFRFx1NTMwNVx1OTFDQ1x1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIGNyZWF0ZUNvbnRyb2wobG9nZ2VyOiBMb2dnZXIpOiBMdW1hQ29udHJvbCB7XHJcbiAgY29uc3QgbG9nID0gbG9nZ2VyLmNoaWxkKCdjb3JlJylcclxuXHJcbiAgbGV0IGNmZzogTHVtYUNvbmZpZyA9IGxvYWRDb25maWcoKVxyXG4gIC8qKiBcdTdGMTNcdTVCNThcdTRFMEFcdTRFMDBcdTZCMjFcdTYzQTJcdTZENEJcdTUyMzBcdTc2ODRcdTMwMENTbm93THVtYSBcdTU3MjhcdThGRDBcdTg4NENcdTMwMERcdUZGMDhcdTk3NjJcdTY3N0ZcdTcyQjZcdTYwMDFcdTY2MkZcdTU0MENcdTZCNjVcdTYyRkNcdTc2ODRcdUZGMENcdTYzQTJcdTZENEJcdTU3MjhcdTU0MEVcdTUzRjBcdTUyMzdcdTY1QjBcdUZGMDlcdTMwMDIgKi9cclxuICBsZXQgc25vd2x1bWFSdW5uaW5nID0gZmFsc2VcclxuICAvKiogXHU2QjYzXHU1NzI4XHU2M0EyXHU2RDRCXHU0RTJEXHVGRjFBXHU1NDBDXHU2NUY2XHU2NzY1XHU1MUUwXHU0RTJBIC9zdGF0dXMgXHU1M0VBXHU2M0EyXHU0RTAwXHU2QjIxXHUzMDAyICovXHJcbiAgbGV0IHByb2JpbmdTbm93THVtYSA9IGZhbHNlXHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NzY3Qlx1OEJCMFx1NUY1M1x1NTI0RFx1OTE0RFx1N0Y2RVx1OTFDQ1x1NzY4NFx1NjI0MFx1NjcwOVx1NjU0Rlx1NjExRlx1NTAzQ1x1RkYwOFx1NjNBN1x1NTIzNlx1NTNGMFx1NUJDNlx1NzgwMVx1RkYwOVx1RkYwQ1x1NEZERFx1OEJDMVx1NjVFNVx1NUZEN1x1OTFDQ1x1NTFGQVx1NzNCMFx1NUMzMVx1ODhBQlx1NjJCOVx1NjM4OVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIHN5bmNTZWNyZXRzKCk6IHZvaWQge1xyXG4gICAgcmVnaXN0ZXJTZWNyZXQoY2ZnLnNub3dsdW1hLndlYnVpUGFzc3dvcmQpXHJcbiAgfVxyXG5cclxuICBzeW5jU2VjcmV0cygpXHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NEVDRSBTbm93THVtYSBcdTc2ODRcdTkxNERcdTdGNkVcdTkxQ0NcdThCRkIgT25lQm90IFx1NTczMFx1NTc0MFx1RkYwOFx1NTNFQVx1N0JBMVx1OEJGQlx1RkYwQ1x1NEUwRFx1OEZERVx1NjNBNVx1RkYwOVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjhDMFx1NkQ0Qlx1N0VEM1x1Njc5Q1x1RkYxQlx1NkNBMVx1NTg2Qlx1NzZFRVx1NUY1NVx1NjVGNiBmb3VuZD1mYWxzZVx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIHNub3dsdW1hRW5kcG9pbnQoKTogRGV0ZWN0ZWRFbmRwb2ludCB7XHJcbiAgICBpZiAoIWNmZy5zbm93bHVtYS5kaXIpIHJldHVybiB7IGh0dHBVcmw6ICcnLCB3c1VybDogJycsIGh0dHBUb2tlbjogJycsIHdzVG9rZW46ICcnLCBmb3VuZDogZmFsc2UgfVxyXG4gICAgcmV0dXJuIHJlYWRPbmVCb3RFbmRwb2ludChjZmcuc25vd2x1bWEuZGlyLCBjZmcuYm90UVEpXHJcbiAgfVxyXG5cclxuICBjb25zdCBzbm93bHVtYTogU25vd0x1bWFNYW5hZ2VyID0gY3JlYXRlU25vd0x1bWFNYW5hZ2VyKHtcclxuICAgIGRpcjogKCkgPT4gY2ZnLnNub3dsdW1hLmRpcixcclxuICAgIHBvcnQ6ICgpID0+IGNmZy5zbm93bHVtYS53ZWJ1aVBvcnQsXHJcbiAgICBwYXNzd29yZDogKCkgPT4gY2ZnLnNub3dsdW1hLndlYnVpUGFzc3dvcmQsXHJcbiAgICBib3RRUTogKCkgPT4gY2ZnLmJvdFFRLFxyXG4gICAgZW5kcG9pbnQ6ICgpID0+IHNub3dsdW1hRW5kcG9pbnQoKSxcclxuICAgIC8vIFx1NjNBN1x1NTIzNlx1NTNGMFx1NUJDNlx1NzgwMVx1NzUzMVx1NjNEMlx1NEVGNlx1ODFFQVx1NTJBOFx1NzUxRlx1NjIxMFx1NUU3Nlx1NEZERFx1NUI1OFx1RkYwQ1x1NEUzQlx1NEVCQVx1NEUwRFx1NzUyOFx1N0JBMVxyXG4gICAgc2F2ZVBhc3N3b3JkOiAocHc6IHN0cmluZywgYXV0bzogYm9vbGVhbik6IHZvaWQgPT4ge1xyXG4gICAgICBjZmcgPSBzYXZlQ29uZmlnKHsgLi4uY2ZnLCBzbm93bHVtYTogeyAuLi5jZmcuc25vd2x1bWEsIHdlYnVpUGFzc3dvcmQ6IHB3LCBwYXNzd29yZEF1dG86IGF1dG8gfSB9KVxyXG4gICAgICBzeW5jU2VjcmV0cygpXHJcbiAgICB9LFxyXG4gICAgbG9nOiBsb2dnZXIuY2hpbGQoJ3Nub3dsdW1hJyksXHJcbiAgfSlcclxuXHJcbiAgLyoqXHJcbiAgICogXHU1NDBFXHU1M0YwXHU1MjM3XHU2NUIwXHUzMDBDU25vd0x1bWEgXHU1NzI4XHU4RkQwXHU4ODRDXHUzMDBEXHU3Njg0XHU3RjEzXHU1QjU4XHVGRjA4L3N0YXR1cyBcdTZCQ0YgMiBcdTc5RDJcdTRGMUFcdThDMDNcdTRFMDBcdTZCMjFcdUZGMENcdThGRDlcdTkxQ0NcdTRFMERcdTk2M0JcdTU4NUVcdTVCODNcdUZGMDlcdTMwMDJcclxuICAgKiBcdTk4N0FcdTRGQkZcdThCQTlcdTMwMENRUSBcdTVERjJcdTYzQTVcdTUxNjVcdTMwMERcdThEREZcdTRFMEFcdTc3MUZcdTVCOUVcdTcyQjZcdTYwMDFcdUZGMUFTbm93THVtYSBcdTUwNUNcdTRFODZcdTMwMDFRUSBcdTUxNzNcdTRFODZcdTkwRkRcdTdCOTdcdTY3MkFcdTYzQTVcdTUxNjVcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTUyMzdcdTY1QjBcdTU0MEVcdTc2ODRcdTdFRDNcdTY3OUNcdTMwMDJcclxuICAgKi9cclxuICBhc3luYyBmdW5jdGlvbiByZWZyZXNoU25vd0x1bWFSdW5uaW5nKCk6IFByb21pc2U8Ym9vbGVhbj4ge1xyXG4gICAgaWYgKHByb2JpbmdTbm93THVtYSkgcmV0dXJuIHNub3dsdW1hUnVubmluZ1xyXG4gICAgcHJvYmluZ1Nub3dMdW1hID0gdHJ1ZVxyXG4gICAgdHJ5IHtcclxuICAgICAgLy8gXHU2M0QyXHU0RUY2XHU2NTcwXHU2MzZFXHU4OEFCXHU2RTA1XHU4RkM3XHUzMDAxU25vd0x1bWEgXHU4RkQ4XHU3NTU5XHU3NzQwXHU2NUU3XHU1MUVEXHU2MzZFXHU2NUY2XHVGRjBDXHU1MTQ4XHU2MjhBXHU1OTMxXHU2NTQ4XHU3Njg0XHU1QkM2XHU3ODAxXHU4MUVBXHU2MTA4XHU2Mzg5XHVGRjBDXHU1NDI2XHU1MjE5XHU0RjFBXHU0RTAwXHU3NkY0XHU3NjdCXHU1RjU1XHU0RTBEXHU0RTBBXHJcbiAgICAgIGlmIChjZmcuc25vd2x1bWEuZGlyKSBhd2FpdCBzbm93bHVtYS5oZWFsTWlzc2luZ1Bhc3N3b3JkKClcclxuICAgICAgc25vd2x1bWFSdW5uaW5nID0gYXdhaXQgc25vd2x1bWEucnVubmluZygpXHJcbiAgICB9IGNhdGNoIHtcclxuICAgICAgc25vd2x1bWFSdW5uaW5nID0gZmFsc2VcclxuICAgIH0gZmluYWxseSB7XHJcbiAgICAgIHByb2JpbmdTbm93THVtYSA9IGZhbHNlXHJcbiAgICB9XHJcbiAgICB0cnkge1xyXG4gICAgICBhd2FpdCBzbm93bHVtYS5yZWNvbmNpbGVBdHRhY2goc25vd2x1bWFSdW5uaW5nKVxyXG4gICAgfSBjYXRjaCB7XHJcbiAgICAgIC8vIFx1NUJGOVx1OEQyNlx1NTkzMVx1OEQyNVx1NEUwRFx1NUY3MVx1NTRDRFx1NzJCNlx1NjAwMVx1NjcyQ1x1OEVBQlx1RkYwQ1x1NEUwQlx1NEUwMFx1OEY2RVx1NTE4RFx1NUJGOVxyXG4gICAgfVxyXG4gICAgcmV0dXJuIHNub3dsdW1hUnVubmluZ1xyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU2M0QyXHU0RUY2XHU4OEM1XHU4RjdEXHU2NUY2XHU1OTgyXHU2NzlDXHU1MkZFXHU0RTg2XHUzMDBDXHU4MUVBXHU1MkE4XHU1NDJGXHU1MkE4XHUzMDBEXHVGRjFBXHU2MjhBIFNub3dMdW1hIFx1NjJDOVx1OEQ3N1x1Njc2NVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIGF1dG9TdGFydFNub3dMdW1hKCk6IFByb21pc2U8dm9pZD4ge1xyXG4gICAgY29uc3QgaW5zdCA9IGRldGVjdEluc3RhbGwoY2ZnLnNub3dsdW1hLmRpcilcclxuICAgIGlmICghaW5zdC5pbnN0YWxsZWQpIHtcclxuICAgICAgbG9nLmluZm8oYFx1NkNBMVx1ODFFQVx1NTJBOFx1NTQyRlx1NTJBOCBTbm93THVtYVx1RkYxQSR7aW5zdC5yZWFzb259YClcclxuICAgICAgcmV0dXJuXHJcbiAgICB9XHJcbiAgICBpZiAoYXdhaXQgc25vd2x1bWEucnVubmluZygpKSB7XHJcbiAgICAgIHNub3dsdW1hUnVubmluZyA9IHRydWVcclxuICAgICAgbG9nLmluZm8oJ1Nub3dMdW1hIFx1NURGMlx1N0VDRlx1NTcyOFx1OEZEMFx1ODg0QycpXHJcbiAgICAgIHJldHVyblxyXG4gICAgfVxyXG4gICAgY29uc3QgcmVzdWx0ID0gYXdhaXQgc25vd2x1bWEuc3RhcnQoKVxyXG4gICAgc25vd2x1bWFSdW5uaW5nID0gcmVzdWx0Lm9rXHJcbiAgICBsb2cuaW5mbyhgXHU4MUVBXHU1MkE4XHU1NDJGXHU1MkE4IFNub3dMdW1hXHVGRjFBJHtyZXN1bHQubWVzc2FnZX1gKVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU2M0QyXHU0RUY2XHU4OEM1XHU4RjdEXHU2NUY2XHU1OTgyXHU2NzlDXHU1MkZFXHU0RTg2XHUzMDBDXHU4MUVBXHU1MkE4XHU2M0E1XHU1MTY1XHUzMDBEXHVGRjFBXHU2MzA5XHU1REYyXHU0RkREXHU1QjU4XHU3Njg0XHU1MkE5XHU2MjRCXHU1M0Y3XHU2Q0U4XHU1MTY1XHVGRjBDXHU5NjUwXHU2NUY2XHU5MUNEXHU4QkQ1XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICovXHJcbiAgYXN5bmMgZnVuY3Rpb24gYXV0b0F0dGFjaEJvdCgpOiBQcm9taXNlPHZvaWQ+IHtcclxuICAgIGlmICghY2ZnLmJvdFFRKSB7XHJcbiAgICAgIGxvZy5pbmZvKCdcdTZDQTFcdTgxRUFcdTUyQThcdTYzQTVcdTUxNjVcdUZGMUFcdThGRDhcdTZDQTFcdTU4NkJcdTUyQTlcdTYyNEIgUVEgXHU1M0Y3JylcclxuICAgICAgcmV0dXJuXHJcbiAgICB9XHJcbiAgICBpZiAoIShhd2FpdCBzbm93bHVtYS5ydW5uaW5nKCkpKSB7XHJcbiAgICAgIGxvZy5pbmZvKCdcdTZDQTFcdTgxRUFcdTUyQThcdTYzQTVcdTUxNjVcdUZGMUFTbm93THVtYSBcdTZDQTFcdTU3MjhcdThGRDBcdTg4NEMnKVxyXG4gICAgICByZXR1cm5cclxuICAgIH1cclxuICAgIGNvbnN0IGRlYWRsaW5lID0gRGF0ZS5ub3coKSArIEFVVE9fQVRUQUNIX1dJTkRPV1xyXG4gICAgZm9yICg7Oykge1xyXG4gICAgICBjb25zdCByZXN1bHQgPSBhd2FpdCBzbm93bHVtYS5hdHRhY2hCb3QoKVxyXG4gICAgICBpZiAocmVzdWx0Lm9rKSByZXR1cm5cclxuICAgICAgaWYgKERhdGUubm93KCkgPj0gZGVhZGxpbmUpIHJldHVyblxyXG4gICAgICBhd2FpdCBuZXcgUHJvbWlzZSgocmVzb2x2ZSkgPT4gc2V0VGltZW91dChyZXNvbHZlLCBBVVRPX0FUVEFDSF9JTlRFUlZBTCkpXHJcbiAgICB9XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTYyRkNcdTRFMDBcdTRFRkRcdTk3NjJcdTY3N0ZcdTg5ODFcdTc2ODRcdTVCOENcdTY1NzRcdTcyQjZcdTYwMDFcdUZGMDhcdTk3NjJcdTY3N0ZcdTZCQ0YgMiBcdTc5RDJcdThGNkVcdThCRTJcdTRFMDBcdTZCMjFcdUZGMDlcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTcyQjZcdTYwMDFcdTVCRjlcdThDNjFcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBzdGF0dXMoKTogUGFuZWxTdGF0dXMge1xyXG4gICAgY29uc3QgaW5zdDogSW5zdGFsbEluZm8gPSBkZXRlY3RJbnN0YWxsKGNmZy5zbm93bHVtYS5kaXIpXHJcbiAgICBjb25zdCBhdXRvID0gc25vd2x1bWFFbmRwb2ludCgpXHJcbiAgICBjb25zdCB3ZWJ1aVN0YXRlID0gc25vd2x1bWEubG9naW5TdGF0ZSgpXHJcbiAgICAvLyBcdTUzRUFcdTU3MjhcdTU0MEVcdTUzRjBcdTYzQTJcdTMwMENTbm93THVtYSBcdTU3MjhcdTRFMERcdTU3MjhcdThERDFcdTMwMERcdUZGMUJcdTc2N0JcdTVGNTVcdTY2MkZcdTYwRjBcdTYwMjdcdTc2ODRcdUZGMENcdThGNkVcdThCRTJcdTdFRERcdTRFMERcdTg5RTZcdTUzRDEgL2FwaS9sb2dpblxyXG4gICAgdm9pZCByZWZyZXNoU25vd0x1bWFSdW5uaW5nKClcclxuICAgIHJldHVybiB7XHJcbiAgICAgIG9rOiB0cnVlLFxyXG4gICAgICBib3RRUTogY2ZnLmJvdFFRLFxyXG4gICAgICBib3ROaWNrbmFtZTogc25vd2x1bWEuYm90Tmlja25hbWUsXHJcbiAgICAgIHNub3dsdW1hOiB7XHJcbiAgICAgICAgZGlyOiBjZmcuc25vd2x1bWEuZGlyLFxyXG4gICAgICAgIGluc3RhbGxlZDogaW5zdC5pbnN0YWxsZWQsXHJcbiAgICAgICAgcmVhc29uOiBpbnN0LnJlYXNvbixcclxuICAgICAgICB2ZXJzaW9uOiBpbnN0LnZlcnNpb24sXHJcbiAgICAgICAgZW5kcG9pbnRGb3VuZDogYXV0by5mb3VuZCxcclxuICAgICAgICBodHRwVXJsOiBhdXRvLmh0dHBVcmwsXHJcbiAgICAgICAgd3NVcmw6IGF1dG8ud3NVcmwsXHJcbiAgICAgICAgcnVubmluZzogc25vd2x1bWFSdW5uaW5nLFxyXG4gICAgICAgIHN0YXJ0aW5nOiBzbm93bHVtYS5pc1N0YXJ0aW5nKCksXHJcbiAgICAgICAgYXV0b1N0YXJ0OiBjZmcuc25vd2x1bWEuYXV0b1N0YXJ0LFxyXG4gICAgICAgIG93bnM6IHNub3dsdW1hLm93bnNQcm9jZXNzLFxyXG4gICAgICAgIHdlYnVpOiB7XHJcbiAgICAgICAgICB1cmw6IHNub3dsdW1hLndlYnVpVXJsLFxyXG4gICAgICAgICAgbG9nZ2VkSW46IHdlYnVpU3RhdGUub2ssXHJcbiAgICAgICAgICBtZXNzYWdlOiB3ZWJ1aVN0YXRlLm1lc3NhZ2UsXHJcbiAgICAgICAgICBjb2RlOiB3ZWJ1aVN0YXRlLmNvZGUsXHJcbiAgICAgICAgICBwYXNzd29yZEF1dG86IGNmZy5zbm93bHVtYS5wYXNzd29yZEF1dG8sXHJcbiAgICAgICAgfSxcclxuICAgICAgICBhdHRhY2g6IHNub3dsdW1hLmxhc3RBdHRhY2gsXHJcbiAgICAgIH0sXHJcbiAgICAgIGNvbmZpZ0ZpbGU6IGNvbmZpZ0ZpbGUoKSxcclxuICAgICAgZG93bmxvYWRQYWdlOiBET1dOTE9BRF9QQUdFLFxyXG4gICAgICBsb2dzOiBsb2dnZXIucmVjZW50KDIwMCksXHJcbiAgICB9XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTk3NjJcdTY3N0ZcdTcwQjlcdTMwMENcdTU0MkZcdTUyQTggU25vd0x1bWFcdTMwMERcdUZGMUFcdTYyQzlcdThENzdcdThGREJcdTdBMEJcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTU0MkZcdTUyQThcdTdFRDNcdTY3OUNcdTRFMEVcdTRFMDBcdTUzRTVcdThCRERcdThCRjRcdTY2MEVcdTMwMDJcclxuICAgKi9cclxuICBhc3luYyBmdW5jdGlvbiBzbm93bHVtYVN0YXJ0KCk6IFByb21pc2U8eyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nIH0+IHtcclxuICAgIGNvbnN0IHJlc3VsdCA9IGF3YWl0IHNub3dsdW1hLnN0YXJ0KClcclxuICAgIHNub3dsdW1hUnVubmluZyA9IHJlc3VsdC5vayB8fCAoYXdhaXQgc25vd2x1bWEucnVubmluZygpKVxyXG4gICAgcmV0dXJuIHJlc3VsdFxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU5NzYyXHU2NzdGXHU3MEI5XHUzMDBDXHU2M0E1XHU1MTY1XHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHUzMDBEXHVGRjFBXHU1M0VBXHU3RUQ5XHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU2Q0U4XHU1MTY1XHUzMDAyXHJcbiAgICogQHBhcmFtIHBpZCBcdTYzMDdcdTVCOUFcdTg5ODFcdTZDRThcdTUxNjVcdTc2ODRcdThGREJcdTdBMEJcdTUzRjdcdUZGMDhcdTU0MTFcdTVCRkNcdTkwMTBcdTg4NENcdTZDRThcdTUxNjVcdTY1RjZcdTRGMjBcdUZGMDlcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTYzQTVcdTUxNjVcdTdFRDNcdTY3OUNcdTRFMEVcdTRFMDBcdTUzRTVcdThCRERcdThCRjRcdTY2MEVcdTMwMDJcclxuICAgKi9cclxuICBhc3luYyBmdW5jdGlvbiBzbm93bHVtYUF0dGFjaChwaWQ/OiBudW1iZXIpOiBQcm9taXNlPHsgb2s6IGJvb2xlYW47IG1lc3NhZ2U6IHN0cmluZyB9PiB7XHJcbiAgICBjb25zdCByZXN1bHQgPSBhd2FpdCBzbm93bHVtYS5hdHRhY2hCb3QocGlkKVxyXG4gICAgcmV0dXJuIHsgb2s6IHJlc3VsdC5vaywgbWVzc2FnZTogcmVzdWx0Lm1lc3NhZ2UgfVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU2NEE0XHU5NTAwXHU2N0QwXHU0RTJBXHU4RkRCXHU3QTBCXHU3Njg0XHU2Q0U4XHU1MTY1XHUzMDAyXHJcbiAgICogQHBhcmFtIHBpZCBcdTYzMDdcdTVCOUFcdThGREJcdTdBMEJcdTUzRjdcdUZGMUJcdTRFMERcdTRGMjBcdTY1RjZcdTY0QTRcdTk1MDBcdTY3MDBcdThGRDFcdTRFMDBcdTZCMjFcdTZDRThcdTUxNjVcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY0QTRcdTk1MDBcdTdFRDNcdTY3OUNcdTRFMEVcdTRFMDBcdTUzRTVcdThCRERcdThCRjRcdTY2MEVcdTMwMDJcclxuICAgKi9cclxuICBhc3luYyBmdW5jdGlvbiBzbm93bHVtYVVubG9hZChwaWQ/OiBudW1iZXIpOiBQcm9taXNlPHsgb2s6IGJvb2xlYW47IG1lc3NhZ2U6IHN0cmluZyB9PiB7XHJcbiAgICByZXR1cm4gc25vd2x1bWEudW5sb2FkTGFzdChwaWQpXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdThCRkIgUVEgXHU4RkRCXHU3QTBCXHU1MjE3XHU4ODY4XHVGRjA4XHU5NzYyXHU2NzdGXHUzMDBDXHU3NzBCXHU3NzBCXHU2NzA5XHU1NEVBXHU0RTlCIFFRIFx1OEZEQlx1N0EwQlx1MzAwRFx1RkYwOVx1MzAwMlxyXG4gICAqIFx1OEJBNFx1NEUwRFx1NTFGQVx1NTNGN1x1NzY4NFx1OEZEQlx1N0EwQlx1NEYxQVx1OEJBOSBTbm93THVtYSBcdTkxQ0RcdTY1QjBcdTYzQTJcdTZENEJcdTRFMDBcdTZCMjFcdThEMjZcdTUzRjdcdUZGMUFcdTVCODNcdTc2ODRcdThEMjZcdTUzRjdcdTdGMTNcdTVCNThcdTUzRUFcdTU3MjhcdTMwMENcdTgxMEZcdTMwMERcdTY1RjZcdTUyMzdcdTY1QjBcdUZGMENcclxuICAgKiBcdTkwMDBcdTUxRkFcdTUxOERcdTc2N0JcdTVGNTVcdTU0MEVcdTUzRUZcdTgwRkRcdTRFMDBcdTc2RjRcdThGRDRcdTU2REVcdTY1RTdcdTc2ODQgbnVsbFx1RkYwQ1x1NTE0OVx1OTc2MFx1OEJGQlx1NTIxN1x1ODg2OFx1N0VBMFx1NkI2M1x1NEUwRFx1OEZDN1x1Njc2NVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1OEZEQlx1N0EwQlx1NTIxN1x1ODg2OFx1RkYxQlx1NjNBN1x1NTIzNlx1NTNGMFx1NzY3Qlx1NEUwRFx1NEUwQVx1NjVGNiBvaz1mYWxzZSArIFx1NTM5Rlx1NTZFMFx1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIHNub3dsdW1hUHJvY2Vzc2VzKCk6IFByb21pc2U8eyBvazogYm9vbGVhbjsgbWVzc2FnZT86IHN0cmluZzsgbGlzdDogU25vd0x1bWFQcm9jZXNzW10gfT4ge1xyXG4gICAgdHJ5IHtcclxuICAgICAgY29uc3QgbGlzdCA9IGF3YWl0IHNub3dsdW1hLnByb2Nlc3NlcygpXHJcbiAgICAgIGNvbnN0IHJlZnJlc2hlZCA9IGF3YWl0IFByb21pc2UuYWxsKFxyXG4gICAgICAgIGxpc3QubWFwKGFzeW5jIChpdGVtKSA9PiB7XHJcbiAgICAgICAgICBsb2cuaW5mbyhgXHU4RkRCXHU3QTBCICR7aXRlbS5waWR9IFx1NzY4NFx1OEQyNlx1NTNGNyAgdWluOiAke2l0ZW0udWlufWApXHJcbiAgICAgICAgICBpZiAoaXRlbS51aW4pIHJldHVybiBpdGVtXHJcbiAgICAgICAgICB0cnkge1xyXG4gICAgICAgICAgICByZXR1cm4gKGF3YWl0IHNub3dsdW1hLnJlZnJlc2hQcm9jZXNzKGl0ZW0ucGlkKSkgPz8gaXRlbVxyXG4gICAgICAgICAgfSBjYXRjaCB7XHJcbiAgICAgICAgICAgIC8vIFx1NTM1NVx1NEUyQVx1OEZEQlx1N0EwQlx1NTIzN1x1NjVCMFx1NTkzMVx1OEQyNVx1NEUwRFx1NUY3MVx1NTRDRFx1NjU3NFx1NUYyMFx1NTIxN1x1ODg2OFx1RkYxQVx1NEZERFx1NzU1OVx1NTM5Rlx1NjgzN1x1RkYwQ1x1NEUzQlx1NEVCQVx1OEZEOFx1ODBGRFx1NzcwQlx1NTIzMFx1NTE3Nlx1NEVENlx1OEZEQlx1N0EwQlxyXG4gICAgICAgICAgICByZXR1cm4gaXRlbVxyXG4gICAgICAgICAgfVxyXG4gICAgICAgIH0pLFxyXG4gICAgICApXHJcbiAgICAgIHJldHVybiB7XHJcbiAgICAgICAgb2s6IHRydWUsXHJcbiAgICAgICAgbGlzdDogcmVmcmVzaGVkLFxyXG4gICAgICAgIG1lc3NhZ2U6IHJlZnJlc2hlZC5sZW5ndGggPyAnJyA6ICdTbm93THVtYSBcdThGRDhcdTZDQTFcdTc3MEJcdTUyMzAgUVEgXHU4RkRCXHU3QTBCXHVGRjFBXHU1MTQ4XHU2MjhBXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU5MEEzXHU0RTJBIFFRIFx1NjI1M1x1NUYwMCcsXHJcbiAgICAgIH1cclxuICAgIH0gY2F0Y2ggKGVycm9yKSB7XHJcbiAgICAgIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogZGVzY3JpYmVQcm9jZXNzTGlzdEVycm9yKGVycm9yKSwgbGlzdDogW10gfVxyXG4gICAgfVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU4QkE5XHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU3RUQ5XHU3QkExXHU3NDA2XHU1NDU4XHU1M0QxXHU0RTAwXHU2NzYxXHU4MUVBXHU2RDRCXHU2RDg4XHU2MDZGXHVGRjFBXHU1MTQ4XHU3ODZFXHU4QkE0XHU5MTREXHU3RjZFXHU1NDhDIFNub3dMdW1hIFx1OTBGRFx1NTcyOFx1NEY0RFx1RkYwQ1x1NTE4RFx1OEQ3MCBPbmVCb3QgSFRUUFx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NTNEMVx1OTAwMVx1N0VEM1x1Njc5Q1x1NEUwRVx1NEUwMFx1NTNFNVx1OEJERFx1OEJGNFx1NjYwRVx1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIHNub3dsdW1hVGVzdFNlbmQoKTogUHJvbWlzZTx7IG9rOiBib29sZWFuOyBtZXNzYWdlOiBzdHJpbmcgfT4ge1xyXG4gICAgY29uc3QgYm90ID0gY2ZnLmJvdFFRLnRyaW0oKVxyXG4gICAgY29uc3Qgb3duZXIgPSBjZmcudXNlclFRLnRyaW0oKVxyXG4gICAgaWYgKCEvXlxcZHs1LDExfSQvLnRlc3QoYm90KSkgcmV0dXJuIHsgb2s6IGZhbHNlLCBtZXNzYWdlOiAnXHU2NzNBXHU1NjY4XHU0RUJBIFFRIFx1NTNGN1x1ODk4MSA1fjExIFx1NEY0RFx1N0VBRlx1NjU3MFx1NUI1NycgfVxyXG4gICAgaWYgKCEvXlxcZHs1LDExfSQvLnRlc3Qob3duZXIpKSByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6ICdcdTdCQTFcdTc0MDZcdTU0NTggUVEgXHU1M0Y3XHU4OTgxIDV+MTEgXHU0RjREXHU3RUFGXHU2NTcwXHU1QjU3JyB9XHJcbiAgICBpZiAoYm90ID09PSBvd25lcikgcmV0dXJuIHsgb2s6IGZhbHNlLCBtZXNzYWdlOiAnXHU3QkExXHU3NDA2XHU1NDU4IFFRIFx1NTNGN1x1NTQ4Q1x1NjczQVx1NTY2OFx1NEVCQSBRUSBcdTUzRjdcdTRFMERcdTgwRkRcdTc2RjhcdTU0MEMnIH1cclxuICAgIGNvbnN0IGluc3Q6IEluc3RhbGxJbmZvID0gZGV0ZWN0SW5zdGFsbChjZmcuc25vd2x1bWEuZGlyKVxyXG4gICAgaWYgKCFpbnN0Lmluc3RhbGxlZCkgcmV0dXJuIHsgb2s6IGZhbHNlLCBtZXNzYWdlOiBpbnN0LnJlYXNvbiB9XHJcbiAgICBpZiAoIShhd2FpdCBzbm93bHVtYS5ydW5uaW5nKCkpKSByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6ICdTbm93THVtYSBcdTZDQTFcdTU3MjhcdThGRDBcdTg4NENcdUZGMUFcdTUxNDhcdTYyOEFcdTVCODNcdTU0MkZcdTUyQThcdThENzdcdTY3NjUnIH1cclxuICAgIGNvbnN0IHJlc3VsdCA9IGF3YWl0IHNlbmRQcml2YXRlTWVzc2FnZShcclxuICAgICAgc25vd2x1bWFFbmRwb2ludCgpLFxyXG4gICAgICBvd25lcixcclxuICAgICAgJ1x1MzAxMEx1bWEgXHU4MUVBXHU2RDRCXHUzMDExXHU2NTM2XHU1MjMwXHU4RkQ5XHU2NzYxXHU2RDg4XHU2MDZGXHU4QkY0XHU2NjBFXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU1REYyXHU3RUNGXHU4MEZEXHU2QjYzXHU1RTM4XHU1M0QxXHU2RDg4XHU2MDZGXHU0RTg2XHUzMDAyJyxcclxuICAgICAgeyBsb2cgfSxcclxuICAgIClcclxuICAgIGlmIChyZXN1bHQub2spIGxvZy5pbmZvKCdcdTgxRUFcdTZENEJcdTZEODhcdTYwNkZcdTVERjJcdTUzRDFcdTUyMzBcdTdCQTFcdTc0MDZcdTU0NTggUVEnKVxyXG4gICAgZWxzZSBsb2cud2FybihgXHU4MUVBXHU2RDRCXHU2RDg4XHU2MDZGXHU2Q0ExXHU1M0QxXHU1MUZBXHU1M0JCXHVGRjFBJHtyZXN1bHQubWVzc2FnZX1gKVxyXG4gICAgcmV0dXJuIHJlc3VsdFxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU5MUNEXHU3RjZFXHU2M0E3XHU1MjM2XHU1M0YwXHU1QkM2XHU3ODAxXHVGRjFBXHU1MDVDIFNub3dMdW1hIFx1MjE5MiBcdTUyMjBcdTY1RTdcdTUxRURcdTYzNkUgXHUyMTkyIFx1NzUyOFx1NjNEMlx1NEVGNlx1NzUxRlx1NjIxMFx1NzY4NFx1NjVCMFx1NUJDNlx1NzgwMVx1OTFDRFx1NTQyRlx1MzAwMlxyXG4gICAqIFx1NzUyOFx1NEU4RVx1MzAwQ1x1NEU0Qlx1NTI0RFx1NjI0Qlx1NTJBOFx1OEJCRVx1OEZDN1x1NUJDNlx1NzgwMVx1RkYwQ1x1NjNEMlx1NEVGNlx1NzY3Qlx1NEUwRFx1NEUwQVx1MzAwRFx1NzY4NFx1NjBDNVx1NTFCNVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1N0VEM1x1Njc5Q1x1NEUwRVx1NEUwMFx1NTNFNVx1OEJERFx1OEJGNFx1NjYwRVx1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIHNub3dsdW1hUmVzZXRQYXNzd29yZCgpOiBQcm9taXNlPHsgb2s6IGJvb2xlYW47IG1lc3NhZ2U6IHN0cmluZyB9PiB7XHJcbiAgICBjb25zdCByZXN1bHQgPSBhd2FpdCBzbm93bHVtYS5yZXNldFBhc3N3b3JkKClcclxuICAgIHNub3dsdW1hUnVubmluZyA9IHJlc3VsdC5vayB8fCAoYXdhaXQgc25vd2x1bWEucnVubmluZygpKVxyXG4gICAgcmV0dXJuIHJlc3VsdFxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU1NzI4XHU3Q0ZCXHU3RURGXHU2NTg3XHU0RUY2XHU3QkExXHU3NDA2XHU1NjY4XHU5MUNDXHU2MjUzXHU1RjAwXHU2NUU1XHU1RkQ3XHU2NTg3XHU0RUY2XHU1OTM5XHVGRjA4XHU0RTBEXHU1QjU4XHU1NzI4XHU1QzMxXHU1MTQ4XHU1RUZBXHU1MUZBXHU2NzY1XHVGRjA5XHUzMDAyXHJcbiAgICogXHU0RTBEXHU4MEZEXHU1RTI2IHdpbmRvd3NIaWRlXHVGRjFBTm9kZSBcdTRGMUFcdTYyOEFcdTVCODNcdTdGRkJcdThCRDFcdTYyMTAgU1RBUlRVUElORk8gXHU3Njg0IFNXX0hJREVcdUZGMENcdThENDRcdTZFOTBcdTdCQTFcdTc0MDZcdTU2NjhcdTdBOTdcdTUzRTNcdTRGMUFcdThEREZcdTc3NDBcdTg4QUJcdTk2OTBcdTg1Q0ZcdUZGMDhcdTYyNTNcdTVGMDBcdTUzNzRcdTc3MEJcdTRFMERcdTg5QzFcdUZGMDlcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTdFRDNcdTY3OUNcdTRFMEVcdTY1ODdcdTRFRjZcdTU5MzlcdThERUZcdTVGODRcdTMwMDJcclxuICAgKi9cclxuICBhc3luYyBmdW5jdGlvbiBvcGVuTG9nc0RpcigpOiBQcm9taXNlPHsgb2s6IGJvb2xlYW47IG1lc3NhZ2U6IHN0cmluZyB9PiB7XHJcbiAgICBjb25zdCBkaXIgPSBlbnN1cmVEaXIoZGF0YURpcignbG9ncycpKVxyXG4gICAgcmV0dXJuIG5ldyBQcm9taXNlKChyZXNvbHZlKSA9PiB7XHJcbiAgICAgIGNvbnN0IGNoaWxkID0gc3Bhd24oJ2V4cGxvcmVyLmV4ZScsIFtkaXJdLCB7IGRldGFjaGVkOiB0cnVlLCBzdGRpbzogJ2lnbm9yZScgfSlcclxuICAgICAgY2hpbGQub25jZSgnZXJyb3InLCAoZXJyb3I6IEVycm9yKSA9PiB7XHJcbiAgICAgICAgbG9nLndhcm4oYFx1NjI1M1x1NUYwMFx1NjVFNVx1NUZEN1x1NjU4N1x1NEVGNlx1NTkzOVx1NTkzMVx1OEQyNVx1RkYxQSR7ZXJyb3IubWVzc2FnZX1gKVxyXG4gICAgICAgIHJlc29sdmUoeyBvazogZmFsc2UsIG1lc3NhZ2U6IGBcdTYyNTNcdTRFMERcdTVGMDBcdTY1RTVcdTVGRDdcdTY1ODdcdTRFRjZcdTU5MzlcdUZGMUEke2Vycm9yLm1lc3NhZ2V9YCB9KVxyXG4gICAgICB9KVxyXG4gICAgICBjaGlsZC5vbmNlKCdzcGF3bicsICgpID0+IHtcclxuICAgICAgICBjaGlsZC51bnJlZigpXHJcbiAgICAgICAgcmVzb2x2ZSh7IG9rOiB0cnVlLCBtZXNzYWdlOiBgXHU2NUU1XHU1RkQ3XHU2NTg3XHU0RUY2XHU1OTM5XHU3NkVFXHU1RjU1XHVGRjFBJHtkaXJ9YCB9KVxyXG4gICAgICB9KVxyXG4gICAgfSlcclxuICB9XHJcblxyXG4gIHJldHVybiB7XHJcbiAgICAvKipcclxuICAgICAqIFx1NjNEMlx1NEVGNlx1ODhDNVx1OEY3RFx1NjVGNlx1OEMwM1x1NzUyOFx1RkYxQVx1NTE0OFx1NjMwOVx1OTcwMFx1NjJDOVx1OEQ3NyBTbm93THVtYVx1RkYwQ1x1NTE4RFx1NjMwOVx1OTcwMFx1ODFFQVx1NTJBOFx1NjNBNVx1NTE2NVx1NTJBOVx1NjI0Qlx1NTNGN1x1MzAwMlxyXG4gICAgICogQHJldHVybnMgXHU0RTI0XHU5ODc5XHU5MEZEXHU1QzNEXHU1MjlCXHU1MDVBXHU1QjhDXHVGRjA4XHU2MjE2XHU1OTMxXHU4RDI1XHU4QkIwXHU2NUU1XHU1RkQ3XHVGRjA5XHU1NDBFIHJlc29sdmVcdTMwMDJcclxuICAgICAqL1xyXG4gICAgc3RhcnQoKTogUHJvbWlzZTx2b2lkPiB7XHJcbiAgICAgIHJldHVybiAoYXN5bmMgKCkgPT4ge1xyXG4gICAgICAgIGlmIChjZmcuc25vd2x1bWEuYXV0b1N0YXJ0KSBhd2FpdCBhdXRvU3RhcnRTbm93THVtYSgpXHJcbiAgICAgICAgaWYgKGNmZy5hdXRvQXR0YWNoKSBhd2FpdCBhdXRvQXR0YWNoQm90KClcclxuICAgICAgfSkoKS5jYXRjaCgoZXJyb3I6IHVua25vd24pID0+IHtcclxuICAgICAgICBsb2cud2FybignXHU4MUVBXHU1MkE4XHU1NDJGXHU1MkE4IC8gXHU4MUVBXHU1MkE4XHU2M0E1XHU1MTY1XHU1MUZBXHU5NTE5XHVGRjFBJywgKGVycm9yIGFzIEVycm9yKS5tZXNzYWdlKVxyXG4gICAgICB9KVxyXG4gICAgfSxcclxuICAgIHN0b3AoKTogdm9pZCB7XHJcbiAgICAgIHNub3dsdW1hLmRpc3Bvc2UoKVxyXG4gICAgfSxcclxuICAgIHN0YXR1cyxcclxuICAgIGNvbmZpZygpOiB7IG9rOiB0cnVlOyBjb25maWc6IEx1bWFDb25maWc7IGNvbmZpZ0ZpbGU6IHN0cmluZyB9IHtcclxuICAgICAgcmV0dXJuIHsgb2s6IHRydWUsIGNvbmZpZzogY2ZnLCBjb25maWdGaWxlOiBjb25maWdGaWxlKCkgfVxyXG4gICAgfSxcclxuICAgIHNhdmUocGF0Y2g6IHVua25vd24pOiB7IG9rOiB0cnVlOyBjb25maWc6IEx1bWFDb25maWc7IHN0YXR1czogUGFuZWxTdGF0dXMgfSB7XHJcbiAgICAgIGNvbnN0IGJlZm9yZSA9IGNmZ1xyXG4gICAgICBjZmcgPSBzYXZlQ29uZmlnKG1lcmdlQ29uZmlnKGNmZywgcGF0Y2gpKVxyXG4gICAgICBzeW5jU2VjcmV0cygpXHJcbiAgICAgIGNvbnN0IGNoYW5nZXMgPSBkZXNjcmliZUNvbmZpZ0NoYW5nZXMoYmVmb3JlLCBjZmcpXHJcbiAgICAgIGxvZy5pbmZvKGNoYW5nZXMgPyBgXHU5MTREXHU3RjZFXHU1REYyXHU0RkREXHU1QjU4XHVGRjFBJHtjaGFuZ2VzfWAgOiAnXHU5MTREXHU3RjZFXHU1REYyXHU0RkREXHU1QjU4XHVGRjFBXHU2Q0ExXHU2NzA5XHU1M0Q4XHU1MzE2JylcclxuICAgICAgcmV0dXJuIHsgb2s6IHRydWUsIGNvbmZpZzogY2ZnLCBzdGF0dXM6IHN0YXR1cygpIH1cclxuICAgIH0sXHJcbiAgICBsb2dzKGxpbWl0ID0gMjAwKTogeyBvazogdHJ1ZTsgbG9nczogTG9nRW50cnlbXSB9IHtcclxuICAgICAgcmV0dXJuIHsgb2s6IHRydWUsIGxvZ3M6IGxvZ2dlci5yZWNlbnQobGltaXQpIH1cclxuICAgIH0sXHJcbiAgICByZXNldCgpOiB7IG9rOiB0cnVlOyBjb25maWc6IEx1bWFDb25maWc7IHN0YXR1czogUGFuZWxTdGF0dXMgfSB7XHJcbiAgICAgIC8vIFx1NTE0OFx1NkUwNVx1NEYxQVx1OEJERFx1N0YxM1x1NUI1OFx1RkYwQ1x1OTA3Rlx1NTE0RFx1OTFDRFx1N0Y2RVx1NTQwRVx1OEZEOFx1NjYzRVx1NzkzQVx1NjVFN1x1NzY4NFx1NjNBNVx1NTE2NVx1N0VEM1x1OEJCQSAvIFx1NjYzNVx1NzlGMCAvIFx1NzY3Qlx1NUY1NSB0b2tlblxyXG4gICAgICBzbm93bHVtYS5yZXNldCgpXHJcbiAgICAgIHNub3dsdW1hUnVubmluZyA9IGZhbHNlXHJcbiAgICAgIHRyeSB7XHJcbiAgICAgICAgcm1TeW5jKGRhdGFEaXIoKSwgeyByZWN1cnNpdmU6IHRydWUsIGZvcmNlOiB0cnVlIH0pXHJcbiAgICAgIH0gY2F0Y2ggKGVycm9yKSB7XHJcbiAgICAgICAgbG9nLndhcm4oYFx1NTIyMFx1OTY2NFx1NjNEMlx1NEVGNlx1NjU3MFx1NjM2RVx1NzZFRVx1NUY1NVx1NTkzMVx1OEQyNVx1RkYxQSR7KGVycm9yIGFzIEVycm9yKS5tZXNzYWdlfWApXHJcbiAgICAgIH1cclxuICAgICAgbG9nZ2VyLmNsZWFyKClcclxuICAgICAgY2ZnID0gbG9hZENvbmZpZygpXHJcbiAgICAgIGxvZy5pbmZvKCdcdTVERjJcdTZFMDVcdTdBN0FcdTYzRDJcdTRFRjZcdTY1NzBcdTYzNkVcdUZGMUFcdTkxNERcdTdGNkVcdTU0OENcdTY1RTVcdTVGRDdcdTU2REVcdTUyMzBcdTUyMURcdTU5Q0JcdTcyQjZcdTYwMDEnKVxyXG4gICAgICByZXR1cm4geyBvazogdHJ1ZSwgY29uZmlnOiBjZmcsIHN0YXR1czogc3RhdHVzKCkgfVxyXG4gICAgfSxcclxuICAgIG9wZW5Mb2dzRGlyLFxyXG4gICAgY2hlY2tEaXIoZGlyOiBzdHJpbmcpOiB7IG9rOiB0cnVlOyBpbnN0YWxsZWQ6IGJvb2xlYW47IHJlYXNvbjogc3RyaW5nOyB2ZXJzaW9uOiBzdHJpbmcgfSB7XHJcbiAgICAgIGNvbnN0IGluc3Q6IEluc3RhbGxJbmZvID0gZGV0ZWN0SW5zdGFsbCh0eXBlb2YgZGlyID09PSAnc3RyaW5nJyA/IGRpciA6ICcnKVxyXG4gICAgICByZXR1cm4geyBvazogdHJ1ZSwgaW5zdGFsbGVkOiBpbnN0Lmluc3RhbGxlZCwgcmVhc29uOiBpbnN0LnJlYXNvbiwgdmVyc2lvbjogaW5zdC52ZXJzaW9uIH1cclxuICAgIH0sXHJcbiAgICBzbm93bHVtYVN0YXJ0LFxyXG4gICAgc25vd2x1bWFBdHRhY2gsXHJcbiAgICBzbm93bHVtYVVubG9hZCxcclxuICAgIHNub3dsdW1hUHJvY2Vzc2VzLFxyXG4gICAgc25vd2x1bWFUZXN0U2VuZCxcclxuICAgIHNub3dsdW1hUmVzZXRQYXNzd29yZCxcclxuICAgIHNub3dsdW1hUGFzc3dvcmQoKTogeyBvazogdHJ1ZTsgcGFzc3dvcmQ6IHN0cmluZzsgYXV0bzogYm9vbGVhbiB9IHtcclxuICAgICAgcmV0dXJuIHsgb2s6IHRydWUsIHBhc3N3b3JkOiBzbm93bHVtYS5wYXNzd29yZCgpLCBhdXRvOiBjZmcuc25vd2x1bWEucGFzc3dvcmRBdXRvIH1cclxuICAgIH0sXHJcbiAgICBlbmRwb2ludCgpOiBEZXRlY3RlZEVuZHBvaW50IHtcclxuICAgICAgcmV0dXJuIHNub3dsdW1hRW5kcG9pbnQoKVxyXG4gICAgfSxcclxuICB9XHJcbn1cclxuIiwgIi8vIEx1bWEgXHUwMEI3IFx1OTE0RFx1N0Y2RVx1OEJGQlx1NTE5OVx1RkYxQVx1OUVEOFx1OEJBNFx1NTAzQ1x1MzAwMVx1N0M3Qlx1NTc4Qlx1NjUzNlx1N0E4NFx1MzAwMVx1NTQwOFx1NUU3Nlx1OTc2Mlx1Njc3Rlx1NjNEMFx1NEVBNFx1NzY4NFx1ODg2NVx1NEUwMVx1MzAwMlxyXG4vL1xyXG4vLyBcdTRFMERcdTUwNUEgem9kXHVGRjFBXHU1QjU3XHU2QkI1XHU1QzMxXHU5MEEzXHU0RTQ4XHU1MUUwXHU0RTJBXHVGRjBDXHU2MjRCXHU1MTk5XHU2NTM2XHU3QTg0XHU1MUZEXHU2NTcwXHU1REYyXHU3RUNGXHU1OTFGXHU3NTI4XHVGRjBDXHU0RTVGXHU5MDdGXHU1MTREXHU1RjE1XHU1MTY1XHU4RkQwXHU4ODRDXHU2NUY2XHU0RjlEXHU4RDU2XHUzMDAyXHJcbi8vIFx1OTE0RFx1N0Y2RVx1ODQzRFx1NTcyOCB+Ly5kc2gvcGx1Z2lucy1kYXRhL2x1bWEvY29uZmlnLmpzb25cdUZGMENcdTk3NjJcdTY3N0ZcdTUzRUZcdTRFRTVcdTkwMUFcdThGQzcgL2x1bWEvYXBpL2NvbmZpZyBcdTY1MzlcdTMwMDJcclxuXHJcbmltcG9ydCB7IGNvbmZpZ0ZpbGUsIHJlYWRKc29uLCB3cml0ZUpzb24gfSBmcm9tICcuL3N0b3JlLmpzJ1xyXG5cclxuLyoqIFNub3dMdW1hIFx1NzZGOFx1NTE3M1x1NzY4NFx1OTE0RFx1N0Y2RVx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIFNub3dMdW1hQ29uZmlnIHtcclxuICAvKiogXHU0RTNCXHU0RUJBXHU4MUVBXHU1REYxXHU4OUUzXHU1MzhCXHU1MUZBXHU2NzY1XHU3Njg0IFNub3dMdW1hIFx1NzZFRVx1NUY1NVx1RkYxQlx1N0E3QSA9IFx1OEZEOFx1NkNBMVx1NTg2Qlx1MzAwMiAqL1xyXG4gIGRpcjogc3RyaW5nXHJcbiAgLyoqIFx1NjNEMlx1NEVGNlx1ODhDNVx1OEY3RFx1RkYwOD0gXHU1NDJGXHU1MkE4IERTSFx1RkYwOVx1NjVGNlx1OTg3QVx1NjI0Qlx1NTQyRlx1NTJBOCBTbm93THVtYVx1RkYxQlx1OTc2Mlx1Njc3Rlx1NEUwQVx1NzY4NFx1NUYwMFx1NTE3M1x1RkYwQ1x1OUVEOFx1OEJBNFx1NTE3M1x1MzAwMiAqL1xyXG4gIGF1dG9TdGFydDogYm9vbGVhblxyXG4gIC8qKiBTbm93THVtYSBcdTYzQTdcdTUyMzZcdTUzRjBcdUZGMDhXZWJVSVx1RkYwOVx1N0FFRlx1NTNFM1x1RkYxQVx1OEMwM1x1NUI4M1x1NzY4NFx1N0JBMVx1NzQwNlx1NjNBNVx1NTNFM1x1ODk4MVx1NzUyOFx1RkYwQ1x1OUVEOFx1OEJBNCA1MDk5XHUzMDAyICovXHJcbiAgd2VidWlQb3J0OiBudW1iZXJcclxuICAvKiogXHU2M0E3XHU1MjM2XHU1M0YwXHU1QkM2XHU3ODAxXHVGRjFBXHU2M0QyXHU0RUY2XHU4MUVBXHU1MkE4XHU3NTFGXHU2MjEwXHU1RTc2XHU0RkREXHU1QjU4XHVGRjBDXHU3NTI4XHU2NzY1XHU3NjdCXHU1RjU1XHU1QjgzXHU3Njg0XHU3QkExXHU3NDA2XHU2M0E1XHU1M0UzXHVGRjA4XHU2M0E1XHU1MTY1XHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHUzMDAxXHU1NDBDXHU2MTBGXHU1MzRGXHU4QkFFXHVGRjA5XHUzMDAyICovXHJcbiAgd2VidWlQYXNzd29yZDogc3RyaW5nXHJcbiAgLyoqIFx1NUJDNlx1NzgwMVx1NjYyRlx1NjNEMlx1NEVGNlx1ODFFQVx1NTJBOFx1NzUxRlx1NjIxMFx1NzY4NFx1RkYwOFx1OTc2Mlx1Njc3Rlx1NTNFRlx1NEVFNVx1NjYzRVx1NzkzQVx1NTFGQVx1Njc2NVx1RkYwQ1x1NEUzQlx1NEVCQVx1ODFFQVx1NURGMVx1OEJCRVx1NzY4NFx1NTIxOVx1NjYzRVx1NzkzQVx1NEUzQVx1N0E3QVx1RkYwOVx1MzAwMiAqL1xyXG4gIHBhc3N3b3JkQXV0bzogYm9vbGVhblxyXG59XHJcblxyXG4vKiogXHU2M0QyXHU0RUY2XHU1MTY4XHU5MEU4XHU5MTREXHU3RjZFXHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgTHVtYUNvbmZpZyB7XHJcbiAgLyoqIFx1NjczQVx1NTY2OFx1NEVCQSBRUSBcdTUzRjdcdUZGMUJcdTc1MjhcdTY3NjVcdTU3MjggU25vd0x1bWEgXHU5MUNDXHU4QkE0XHU1MUZBXHU4QkU1XHU2Q0U4XHU1MTY1XHU1NEVBXHU0RTJBIFFRIFx1OEZEQlx1N0EwQlx1MzAwMiAqL1xyXG4gIGJvdFFROiBzdHJpbmdcclxuICAvKiogXHU0RTNCXHU0RUJBIFFRIFx1NTNGN1x1RkYxQlx1Njc0M1x1OTY1MFx1NTIyNFx1NjVBRFx1NzUyOFx1RkYwQ1x1NjNEMlx1NEVGNlx1NTNFQVx1NjcwRFx1NTJBMVx1OEZEOVx1NEUyQVx1NTNGN1x1MzAwMiAqL1xyXG4gIHVzZXJRUTogc3RyaW5nXHJcbiAgLyoqIFx1NjNEMlx1NEVGNlx1ODhDNVx1OEY3RFx1RkYwOD0gXHU1NDJGXHU1MkE4IERTSFx1RkYwOVx1NjVGNlx1NzUyOFx1NURGMlx1NEZERFx1NUI1OFx1NzY4NFx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1ODFFQVx1NTJBOFx1NjNBNVx1NTE2NVx1RkYxQlx1OTc2Mlx1Njc3Rlx1NUYwMFx1NTE3M1x1RkYwQ1x1OUVEOFx1OEJBNFx1NTE3M1x1MzAwMiAqL1xyXG4gIGF1dG9BdHRhY2g6IGJvb2xlYW5cclxuICBzbm93bHVtYTogU25vd0x1bWFDb25maWdcclxufVxyXG5cclxuLyoqIFx1OUVEOFx1OEJBNFx1OTE0RFx1N0Y2RVx1RkYxQVx1NTE2OFx1OTBFOFx1NEUzQVx1N0E3QVx1MzAwMlx1N0E3QVx1NzZFRVx1NUY1NSA9IFx1NkNBMVx1ODhDNSBTbm93THVtYVx1MzAwMiAqL1xyXG5leHBvcnQgY29uc3QgREVGQVVMVF9DT05GSUc6IEx1bWFDb25maWcgPSB7XHJcbiAgYm90UVE6ICcnLFxyXG4gIHVzZXJRUTogJycsXHJcbiAgYXV0b0F0dGFjaDogZmFsc2UsXHJcbiAgc25vd2x1bWE6IHsgZGlyOiAnJywgYXV0b1N0YXJ0OiBmYWxzZSwgd2VidWlQb3J0OiA1MDk5LCB3ZWJ1aVBhc3N3b3JkOiAnJywgcGFzc3dvcmRBdXRvOiBmYWxzZSB9LFxyXG59XHJcblxyXG4vKipcclxuICogXHU2MjhBXHU2NzJBXHU3N0U1XHU1MDNDXHU2NTM2XHU3QTg0XHU2MjEwXHU1QjU3XHU3QjI2XHU0RTMyXHVGRjA4XHU1M0JCXHU2Mzg5XHU5OTk2XHU1QzNFXHU3QTdBXHU3NjdEXHVGRjA5XHVGRjBDXHU5NzVFXHU1QjU3XHU3QjI2XHU0RTMyXHU0RTAwXHU1RjhCXHU1RjUzXHU3QTdBXHUzMDAyXHJcbiAqIEBwYXJhbSB2YWx1ZSBcdTU5MTZcdTkwRThcdTRGMjBcdThGREJcdTY3NjVcdTc2ODRcdTUwM0NcdTMwMDJcclxuICogQHJldHVybnMgXHU2NTM2XHU3QTg0XHU1NDBFXHU3Njg0XHU1QjU3XHU3QjI2XHU0RTMyXHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiBhc1N0cmluZyh2YWx1ZTogdW5rbm93bik6IHN0cmluZyB7XHJcbiAgcmV0dXJuIHR5cGVvZiB2YWx1ZSA9PT0gJ3N0cmluZycgPyB2YWx1ZS50cmltKCkgOiAnJ1xyXG59XHJcblxyXG4vKipcclxuICogXHU2MjhBXHU2NzJBXHU3N0U1XHU1MDNDXHU2NTM2XHU3QTg0XHU2MjEwXHU1RTAzXHU1QzE0XHVGRjA4XHU1M0VBXHU2NzA5XHU3NzFGXHU2QjYzXHU3Njg0IHRydWUgLyBmYWxzZSBcdTYyNERcdTdCOTdcdTY1NzBcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIHZhbHVlIFx1NTkxNlx1OTBFOFx1NEYyMFx1OEZEQlx1Njc2NVx1NzY4NFx1NTAzQ1x1MzAwMlxyXG4gKiBAcGFyYW0gZmFsbGJhY2sgXHU0RTBEXHU2NjJGXHU1RTAzXHU1QzE0XHU2NUY2XHU3NTI4XHU3Njg0XHU5RUQ4XHU4QkE0XHU1MDNDXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NjUzNlx1N0E4NFx1NTQwRVx1NzY4NFx1NUUwM1x1NUMxNFx1MzAwMlxyXG4gKi9cclxuZnVuY3Rpb24gYXNCb29sZWFuKHZhbHVlOiB1bmtub3duLCBmYWxsYmFjazogYm9vbGVhbik6IGJvb2xlYW4ge1xyXG4gIHJldHVybiB0eXBlb2YgdmFsdWUgPT09ICdib29sZWFuJyA/IHZhbHVlIDogZmFsbGJhY2tcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NjI4QVx1NjcyQVx1NzdFNVx1NTAzQ1x1NjUzNlx1N0E4NFx1NjIxMFx1NTQwOFx1NkNENVx1N0FFRlx1NTNFM1x1NTNGN1x1RkYwODFcdTIwMTM2NTUzNVx1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gdmFsdWUgXHU1OTE2XHU5MEU4XHU0RjIwXHU4RkRCXHU2NzY1XHU3Njg0XHU1MDNDXHVGRjA4XHU2NTcwXHU1QjU3XHU2MjE2XHU2NTcwXHU1QjU3XHU1QjU3XHU3QjI2XHU0RTMyXHVGRjA5XHUzMDAyXHJcbiAqIEBwYXJhbSBmYWxsYmFjayBcdTRFMERcdTU0MDhcdTZDRDVcdTY1RjZcdTc1MjhcdTc2ODRcdTlFRDhcdThCQTRcdTdBRUZcdTUzRTNcdTMwMDJcclxuICogQHJldHVybnMgXHU2NTM2XHU3QTg0XHU1NDBFXHU3Njg0XHU3QUVGXHU1M0UzXHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiBhc1BvcnQodmFsdWU6IHVua25vd24sIGZhbGxiYWNrOiBudW1iZXIpOiBudW1iZXIge1xyXG4gIGNvbnN0IHBhcnNlZCA9IHR5cGVvZiB2YWx1ZSA9PT0gJ251bWJlcicgPyB2YWx1ZSA6IHR5cGVvZiB2YWx1ZSA9PT0gJ3N0cmluZycgPyBOdW1iZXIodmFsdWUpIDogTnVtYmVyLk5hTlxyXG4gIHJldHVybiBOdW1iZXIuaXNJbnRlZ2VyKHBhcnNlZCkgJiYgcGFyc2VkID4gMCAmJiBwYXJzZWQgPCA2NTUzNiA/IHBhcnNlZCA6IGZhbGxiYWNrXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTYyOEFcdTU5MTZcdTkwRThcdTY1NzBcdTYzNkVcdTY1MzZcdTdBODRcdTYyMTBcdTkxNERcdTdGNkVcdTVCRjlcdThDNjFcdUZGMENcdTdGM0FcdTVCNTdcdTZCQjVcdTU4NkJcdTlFRDhcdThCQTRcdTUwM0NcdTMwMDJcclxuICogXHU3NTI4XHU0RThFXHUzMDBDXHU4QkZCXHU2NTg3XHU0RUY2XHUzMDBEXHU1NDhDXHUzMDBDXHU4QkZCXHU5NzYyXHU2NzdGXHU2M0QwXHU0RUE0XHU3Njg0IEpTT05cdTMwMERcdTRFMjRcdTU5MDRcdTMwMDJcclxuICogQHBhcmFtIHJhdyBcdTY3MkFcdTc3RTVcdTdFRDNcdTY3ODRcdTMwMDJcclxuICogQHJldHVybnMgXHU1QjhDXHU2NTc0XHU5MTREXHU3RjZFXHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gbm9ybWFsaXplQ29uZmlnKHJhdzogdW5rbm93bik6IEx1bWFDb25maWcge1xyXG4gIGNvbnN0IHNyYyA9IChyYXcgJiYgdHlwZW9mIHJhdyA9PT0gJ29iamVjdCcgPyByYXcgOiB7fSkgYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj5cclxuICBjb25zdCBzbm93bHVtYSA9IChzcmMuc25vd2x1bWEgJiYgdHlwZW9mIHNyYy5zbm93bHVtYSA9PT0gJ29iamVjdCcgPyBzcmMuc25vd2x1bWEgOiB7fSkgYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj5cclxuICBjb25zdCBhdXRvU3RhcnQgPSBhc0Jvb2xlYW4oc25vd2x1bWEuYXV0b1N0YXJ0LCBERUZBVUxUX0NPTkZJRy5zbm93bHVtYS5hdXRvU3RhcnQpXHJcbiAgcmV0dXJuIHtcclxuICAgIGJvdFFROiBhc1N0cmluZyhzcmMuYm90UVEpLFxyXG4gICAgdXNlclFROiBhc1N0cmluZyhzcmMudXNlclFRKSxcclxuICAgIC8vIFx1ODFFQVx1NTJBOFx1NjNBNVx1NTE2NVx1NEY5RFx1OEQ1NiBTbm93THVtYSBcdTU3MjhcdThGRDBcdTg4NENcdUZGMUFcdTZDQTFcdTVGMDBcdTgxRUFcdTUyQThcdTU0MkZcdTUyQThcdTY1RjZcdThGRDlcdTRFMkFcdTVGMDBcdTUxNzNcdTZDQTFcdTY3MDlcdTYxMEZcdTRFNDlcdUZGMENcdTdFREZcdTRFMDBcdTY1MzZcdTYyMTAgZmFsc2VcclxuICAgIGF1dG9BdHRhY2g6IGF1dG9TdGFydCA/IGFzQm9vbGVhbihzcmMuYXV0b0F0dGFjaCwgREVGQVVMVF9DT05GSUcuYXV0b0F0dGFjaCkgOiBmYWxzZSxcclxuICAgIHNub3dsdW1hOiB7XHJcbiAgICAgIGRpcjogYXNTdHJpbmcoc25vd2x1bWEuZGlyKSxcclxuICAgICAgYXV0b1N0YXJ0LFxyXG4gICAgICB3ZWJ1aVBvcnQ6IGFzUG9ydChzbm93bHVtYS53ZWJ1aVBvcnQsIERFRkFVTFRfQ09ORklHLnNub3dsdW1hLndlYnVpUG9ydCksXHJcbiAgICAgIHdlYnVpUGFzc3dvcmQ6IGFzU3RyaW5nKHNub3dsdW1hLndlYnVpUGFzc3dvcmQpLFxyXG4gICAgICBwYXNzd29yZEF1dG86IGFzQm9vbGVhbihzbm93bHVtYS5wYXNzd29yZEF1dG8sIERFRkFVTFRfQ09ORklHLnNub3dsdW1hLnBhc3N3b3JkQXV0byksXHJcbiAgICB9LFxyXG4gIH1cclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NzUyOFx1OTc2Mlx1Njc3Rlx1NjNEMFx1NEVBNFx1NzY4NFx1ODg2NVx1NEUwMVx1ODk4Nlx1NzZENlx1NzNCMFx1NjcwOVx1OTE0RFx1N0Y2RVx1RkYxQVx1NTNFQVx1OEJBNFx1NTFGQVx1NzNCMFx1NEUxNFx1NjYyRlx1NUI1N1x1N0IyNlx1NEUzMlx1NzY4NFx1NUI1N1x1NkJCNVx1RkYwQ1x1NTE3Nlx1NEY1OVx1NEZERFx1NjMwMVx1NTM5Rlx1NTAzQ1x1MzAwMlxyXG4gKiBAcGFyYW0gYmFzZSBcdTczQjBcdTY3MDlcdTkxNERcdTdGNkVcdTMwMDJcclxuICogQHBhcmFtIHBhdGNoIFx1OTc2Mlx1Njc3Rlx1NjNEMFx1NEVBNFx1NzY4NFx1NjcyQVx1NzdFNVx1N0VEM1x1Njc4NFx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTU0MDhcdTVFNzZcdTU0MEVcdTc2ODRcdTY1QjBcdTkxNERcdTdGNkVcdUZGMDhcdTRFMERcdTUxOTlcdTc2RDhcdUZGMDlcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBtZXJnZUNvbmZpZyhiYXNlOiBMdW1hQ29uZmlnLCBwYXRjaDogdW5rbm93bik6IEx1bWFDb25maWcge1xyXG4gIGNvbnN0IHNyYyA9IChwYXRjaCAmJiB0eXBlb2YgcGF0Y2ggPT09ICdvYmplY3QnID8gcGF0Y2ggOiB7fSkgYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj5cclxuICBjb25zdCBwaWNrID0gKG9iajogUmVjb3JkPHN0cmluZywgdW5rbm93bj4sIGtleTogc3RyaW5nLCBmYWxsYmFjazogc3RyaW5nKTogc3RyaW5nID0+IHtcclxuICAgIGNvbnN0IHZhbHVlID0gb2JqW2tleV1cclxuICAgIHJldHVybiB0eXBlb2YgdmFsdWUgPT09ICdzdHJpbmcnID8gdmFsdWUudHJpbSgpIDogZmFsbGJhY2tcclxuICB9XHJcbiAgY29uc3QgcGlja0Jvb2xlYW4gPSAob2JqOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiwga2V5OiBzdHJpbmcsIGZhbGxiYWNrOiBib29sZWFuKTogYm9vbGVhbiA9PiB7XHJcbiAgICBjb25zdCB2YWx1ZSA9IG9ialtrZXldXHJcbiAgICByZXR1cm4gdHlwZW9mIHZhbHVlID09PSAnYm9vbGVhbicgPyB2YWx1ZSA6IGZhbGxiYWNrXHJcbiAgfVxyXG4gIGNvbnN0IHBpY2tQb3J0ID0gKG9iajogUmVjb3JkPHN0cmluZywgdW5rbm93bj4sIGtleTogc3RyaW5nLCBmYWxsYmFjazogbnVtYmVyKTogbnVtYmVyID0+IHtcclxuICAgIHJldHVybiBhc1BvcnQob2JqW2tleV0sIGZhbGxiYWNrKVxyXG4gIH1cclxuICBjb25zdCBzbm93bHVtYSA9IChzcmMuc25vd2x1bWEgJiYgdHlwZW9mIHNyYy5zbm93bHVtYSA9PT0gJ29iamVjdCcgPyBzcmMuc25vd2x1bWEgOiB7fSkgYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj5cclxuICBjb25zdCBhdXRvU3RhcnQgPSBwaWNrQm9vbGVhbihzbm93bHVtYSwgJ2F1dG9TdGFydCcsIGJhc2Uuc25vd2x1bWEuYXV0b1N0YXJ0KVxyXG4gIHJldHVybiB7XHJcbiAgICBib3RRUTogcGljayhzcmMsICdib3RRUScsIGJhc2UuYm90UVEpLFxyXG4gICAgdXNlclFROiBwaWNrKHNyYywgJ3VzZXJRUScsIGJhc2UudXNlclFRKSxcclxuICAgIC8vIFx1ODFFQVx1NTJBOFx1NjNBNVx1NTE2NVx1NEY5RFx1OEQ1NiBTbm93THVtYSBcdTU3MjhcdThGRDBcdTg4NENcdUZGMUFcdTZDQTFcdTVGMDBcdTgxRUFcdTUyQThcdTU0MkZcdTUyQThcdTY1RjZcdThGRDlcdTRFMkFcdTVGMDBcdTUxNzNcdTZDQTFcdTY3MDlcdTYxMEZcdTRFNDlcdUZGMENcdTdFREZcdTRFMDBcdTY1MzZcdTYyMTAgZmFsc2VcclxuICAgIGF1dG9BdHRhY2g6IGF1dG9TdGFydCA/IHBpY2tCb29sZWFuKHNyYywgJ2F1dG9BdHRhY2gnLCBiYXNlLmF1dG9BdHRhY2gpIDogZmFsc2UsXHJcbiAgICBzbm93bHVtYToge1xyXG4gICAgICBkaXI6IHBpY2soc25vd2x1bWEsICdkaXInLCBiYXNlLnNub3dsdW1hLmRpciksXHJcbiAgICAgIGF1dG9TdGFydCxcclxuICAgICAgd2VidWlQb3J0OiBwaWNrUG9ydChzbm93bHVtYSwgJ3dlYnVpUG9ydCcsIGJhc2Uuc25vd2x1bWEud2VidWlQb3J0KSxcclxuICAgICAgd2VidWlQYXNzd29yZDogcGljayhzbm93bHVtYSwgJ3dlYnVpUGFzc3dvcmQnLCBiYXNlLnNub3dsdW1hLndlYnVpUGFzc3dvcmQpLFxyXG4gICAgICBwYXNzd29yZEF1dG86IHBpY2tCb29sZWFuKHNub3dsdW1hLCAncGFzc3dvcmRBdXRvJywgYmFzZS5zbm93bHVtYS5wYXNzd29yZEF1dG8pLFxyXG4gICAgfSxcclxuICB9XHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdThCRkJcdTkxNERcdTdGNkVcdUZGMUFcdTY1ODdcdTRFRjZcdTRFMERcdTVCNThcdTU3MjhcdTYyMTZcdTVCNTdcdTZCQjVcdTU3NEZcdTRFODZcdTkwRkRcdTkwMDBcdTU2REVcdTlFRDhcdThCQTRcdTUwM0NcdTMwMDJcclxuICogQHJldHVybnMgXHU1QjhDXHU2NTc0XHU5MTREXHU3RjZFXHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gbG9hZENvbmZpZygpOiBMdW1hQ29uZmlnIHtcclxuICByZXR1cm4gbm9ybWFsaXplQ29uZmlnKHJlYWRKc29uPHVua25vd24+KGNvbmZpZ0ZpbGUoKSwgREVGQVVMVF9DT05GSUcpKVxyXG59XHJcblxyXG4vKipcclxuICogXHU1MTk5XHU5MTREXHU3RjZFXHVGRjFBXHU1MTQ4XHU2NTM2XHU3QTg0XHU1MThEXHU4NDNEXHU3NkQ4XHVGRjBDXHU0RkREXHU4QkMxXHU3OEMxXHU3NkQ4XHU0RTBBXHU2QzM4XHU4RkRDXHU2NjJGXHU1QjhDXHU2NTc0XHU3RUQzXHU2Nzg0XHUzMDAyXHJcbiAqIEBwYXJhbSBuZXh0IFx1NUY4NVx1NEZERFx1NUI1OFx1NzY4NFx1OTE0RFx1N0Y2RVx1RkYwOFx1NTNFRlx1NEVFNVx1NjYyRlx1NEVGQlx1NjEwRlx1N0VEM1x1Njc4NFx1RkYwOVx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTVCOUVcdTk2NDVcdTUxOTlcdThGREJcdTUzQkJcdTc2ODRcdTkxNERcdTdGNkVcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBzYXZlQ29uZmlnKG5leHQ6IHVua25vd24pOiBMdW1hQ29uZmlnIHtcclxuICBjb25zdCBjb25maWcgPSBub3JtYWxpemVDb25maWcobmV4dClcclxuICB3cml0ZUpzb24oY29uZmlnRmlsZSgpLCBjb25maWcpXHJcbiAgcmV0dXJuIGNvbmZpZ1xyXG59XHJcbiIsICIvLyBMdW1hIFx1MDBCNyBPbmVCb3QgdjExIEhUVFAgXHU1MkE4XHU0RjVDXHVGRjFBXHU3NkY0XHU4RkRFIFNub3dMdW1hIFx1NzY4NCBIVFRQIFx1NjNBNVx1NTNFM1x1NTNEMVx1NkQ4OFx1NjA2Rlx1MzAwMlxyXG4vL1xyXG4vLyBcdThGRDlcdTkxQ0NcdTRFMERcdTVFRkEgV2ViU29ja2V0IFx1OEZERVx1NjNBNVx1RkYwOFx1NEU4Qlx1NEVGNlx1OEJBMlx1OTYwNVx1OEZEOFx1NkNBMVx1OTFDRFx1NTE5OVx1RkYwOVx1RkYwQ1x1NTNFQVx1NTA1QVx1MzAwQ1x1OEMwM1x1NEUwMFx1NkIyMVx1NTJBOFx1NEY1Q1x1MzAwMVx1NzcwQlx1OEZENFx1NTZERVx1NTAzQ1x1MzAwRFx1OEZEOVx1NEUwMFx1NEVGNlx1NEU4Qlx1MzAwMlxyXG4vLyBcdTU3MzBcdTU3NDBcdTRFMEUgdG9rZW4gXHU2NzY1XHU4MUVBIFNub3dMdW1hIFx1NzY4NFx1OTE0RFx1N0Y2RVx1RkYwOFx1ODlDMSBzbm93bHVtYS9kZXRlY3QudHMgXHU3Njg0IHJlYWRPbmVCb3RFbmRwb2ludFx1RkYwOVx1MzAwMlxyXG5cclxuaW1wb3J0IHR5cGUgeyBMb2dTaW5rIH0gZnJvbSAnLi4vY29yZS9sb2dnZXIuanMnXHJcbmltcG9ydCB0eXBlIHsgT25lQm90RW5kcG9pbnQgfSBmcm9tICcuL3R5cGVzLmpzJ1xyXG5cclxuLyoqIFx1NEUwMFx1NkIyMVx1NTJBOFx1NEY1Q1x1OEMwM1x1NzUyOFx1NzY4NFx1N0VEM1x1Njc5Q1x1RkYxQVx1N0VEOVx1OTc2Mlx1Njc3Rlx1NzY4NFx1NEUwMFx1NTNFNVx1OEJERFx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIEFjdGlvblJlc3VsdCB7XHJcbiAgLyoqIFx1N0Y1MVx1NTE3M1x1NjcwOVx1NkNBMVx1NjcwOVx1NjNBNVx1NTNEN1x1OEZEOVx1NkIyMVx1NTJBOFx1NEY1Q1x1MzAwMiAqL1xyXG4gIG9rOiBib29sZWFuXHJcbiAgLyoqIFx1OTc2Mlx1NTQxMVx1NEUzQlx1NEVCQVx1NzY4NFx1OEJGNFx1NjYwRVx1MzAwMiAqL1xyXG4gIG1lc3NhZ2U6IHN0cmluZ1xyXG59XHJcblxyXG4vKipcclxuICogXHU4QzAzXHU0RTAwXHU2QjIxIE9uZUJvdCBIVFRQIFx1NTJBOFx1NEY1Q1x1MzAwMlxyXG4gKiBAcGFyYW0gZW5kcG9pbnQgXHU3RjUxXHU1MTczXHU1NzMwXHU1NzQwXHVGRjA4XHU1RkM1XHU5ODdCXHU2NzA5IGh0dHBVcmxcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIGFjdGlvbiBcdTUyQThcdTRGNUNcdTU0MERcdUZGMENcdTRGOEJcdTU5ODIgc2VuZF9wcml2YXRlX21zZ1x1MzAwMlxyXG4gKiBAcGFyYW0gcGF5bG9hZCBcdTUyQThcdTRGNUNcdTUzQzJcdTY1NzBcdTMwMDJcclxuICogQHBhcmFtIHRpbWVvdXRNcyBcdThEODVcdTY1RjZcdUZGMDhcdTZCRUJcdTc5RDJcdUZGMDlcdTMwMDJcclxuICogQHJldHVybnMgXHU3RjUxXHU1MTczXHU4RkQ0XHU1NkRFXHU3Njg0IEpTT05cdUZGMUJcdThGREVcdTRFMERcdTRFMEEgLyBcdTRFMERcdTY2MkYgSlNPTiBcdTY1RjZcdTYyOUJcdTk1MTlcdTMwMDJcclxuICovXHJcbmV4cG9ydCBhc3luYyBmdW5jdGlvbiBjYWxsQWN0aW9uKFxyXG4gIGVuZHBvaW50OiBPbmVCb3RFbmRwb2ludCxcclxuICBhY3Rpb246IHN0cmluZyxcclxuICBwYXlsb2FkOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPixcclxuICB0aW1lb3V0TXM6IG51bWJlcixcclxuKTogUHJvbWlzZTxSZWNvcmQ8c3RyaW5nLCB1bmtub3duPj4ge1xyXG4gIGNvbnN0IGhlYWRlcnM6IFJlY29yZDxzdHJpbmcsIHN0cmluZz4gPSB7ICdjb250ZW50LXR5cGUnOiAnYXBwbGljYXRpb24vanNvbicgfVxyXG4gIGlmIChlbmRwb2ludC5odHRwVG9rZW4pIGhlYWRlcnMuYXV0aG9yaXphdGlvbiA9IGBCZWFyZXIgJHtlbmRwb2ludC5odHRwVG9rZW59YFxyXG4gIGNvbnN0IHJlc3BvbnNlID0gYXdhaXQgZmV0Y2goYCR7ZW5kcG9pbnQuaHR0cFVybC5yZXBsYWNlKC9cXC8rJC8sICcnKX0vJHthY3Rpb259YCwge1xyXG4gICAgbWV0aG9kOiAnUE9TVCcsXHJcbiAgICBoZWFkZXJzLFxyXG4gICAgYm9keTogSlNPTi5zdHJpbmdpZnkocGF5bG9hZCksXHJcbiAgICBzaWduYWw6IEFib3J0U2lnbmFsLnRpbWVvdXQodGltZW91dE1zKSxcclxuICB9KVxyXG4gIGNvbnN0IHRleHQgPSBhd2FpdCByZXNwb25zZS50ZXh0KClcclxuICB0cnkge1xyXG4gICAgY29uc3QganNvbiA9IEpTT04ucGFyc2UodGV4dCkgYXMgdW5rbm93blxyXG4gICAgcmV0dXJuIGpzb24gJiYgdHlwZW9mIGpzb24gPT09ICdvYmplY3QnID8gKGpzb24gYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj4pIDoge31cclxuICB9IGNhdGNoIHtcclxuICAgIHRocm93IG5ldyBFcnJvcihgSFRUUCAke3Jlc3BvbnNlLnN0YXR1c31cdUZGMUFcdTdGNTFcdTUxNzNcdThGRDRcdTU2REVcdTc2ODRcdTRFMERcdTY2MkYgSlNPTmApXHJcbiAgfVxyXG59XHJcblxyXG4vKipcclxuICogXHU1M0Q2XHU3RjUxXHU1MTczXHU1NENEXHU1RTk0XHU5MUNDXHU3Njg0XHU0RTAwXHU1M0U1XHU4QkREXHVGRjA4XHU1OTMxXHU4RDI1XHU2NUY2XHU3RUQ5XHU0RTNCXHU0RUJBXHU3NzBCXHVGRjA5XHUzMDAyXHJcbiAqIEBwYXJhbSBqc29uIFx1N0Y1MVx1NTE3M1x1NTRDRFx1NUU5NFx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdThCRjRcdTY2MEVcdTY1ODdcdTVCNTdcdUZGMUJcdTdGNTFcdTUxNzNcdTZDQTFcdTdFRDlcdTVDMzFcdTc1MjhcdTkwMUFcdTc1MjhcdTYzQUFcdThGOUVcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBmYWlsVGV4dChqc29uOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPik6IHN0cmluZyB7XHJcbiAgY29uc3QgbWVzc2FnZSA9IHR5cGVvZiBqc29uLm1lc3NhZ2UgPT09ICdzdHJpbmcnID8ganNvbi5tZXNzYWdlIDogJydcclxuICBjb25zdCB3b3JkaW5nID0gdHlwZW9mIGpzb24ud29yZGluZyA9PT0gJ3N0cmluZycgPyBqc29uLndvcmRpbmcgOiAnJ1xyXG4gIHJldHVybiBtZXNzYWdlIHx8IHdvcmRpbmcgfHwgJ1x1N0Y1MVx1NTE3M1x1NkNBMVx1NjcwOVx1OEJGNFx1NjYwRVx1NTM5Rlx1NTZFMCdcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NjI4QVx1NTM5Rlx1NTlDQlx1OTUxOVx1OEJFRlx1NjJGQ1x1NjIxMFx1NEUwMFx1ODg0Q1x1NTNFRlx1OEJGQlx1NjU4N1x1NjcyQ1x1RkYxQVx1NUUyNlx1OTUxOVx1OEJFRlx1N0M3Qlx1NTc4Qlx1MzAwMVx1NkQ4OFx1NjA2Rlx1NTQ4QyBjYXVzZVx1RkYwOGZldGNoIFx1NzY4NFx1NzcxRlx1NUI5RVx1NTM5Rlx1NTZFMFx1ODVDRlx1NTcyOCBjYXVzZSBcdTkxQ0NcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIGVycm9yIGNhdGNoIFx1NTIzMFx1NzY4NFx1NEVGQlx1NjEwRlx1NTAzQ1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTRFMDBcdTg4NENcdThCRjRcdTY2MEVcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBlcnJvckRldGFpbChlcnJvcjogdW5rbm93bik6IHN0cmluZyB7XHJcbiAgaWYgKCEoZXJyb3IgaW5zdGFuY2VvZiBFcnJvcikpIHJldHVybiBTdHJpbmcoZXJyb3IpXHJcbiAgY29uc3QgY2F1c2UgPSAoZXJyb3IgYXMgeyBjYXVzZT86IHVua25vd24gfSkuY2F1c2VcclxuICBjb25zdCBjYXVzZVRleHQgPSBjYXVzZSBpbnN0YW5jZW9mIEVycm9yID8gY2F1c2UubWVzc2FnZSA6IGNhdXNlID8gU3RyaW5nKGNhdXNlKSA6ICcnXHJcbiAgcmV0dXJuIGNhdXNlVGV4dCA/IGAke2Vycm9yLm5hbWV9OiAke2Vycm9yLm1lc3NhZ2V9XHVGRjA4XHU1MzlGXHU1NkUwXHVGRjFBJHtjYXVzZVRleHR9XHVGRjA5YCA6IGAke2Vycm9yLm5hbWV9OiAke2Vycm9yLm1lc3NhZ2V9YFxyXG59XHJcblxyXG4vKipcclxuICogXHU3NTI4XHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU3RUQ5XHU2N0QwXHU0RTJBIFFRIFx1NTNEMVx1NEUwMFx1Njc2MVx1NzlDMVx1ODA0QVx1NkQ4OFx1NjA2Rlx1MzAwMlxyXG4gKiBAcGFyYW0gZW5kcG9pbnQgXHU3RjUxXHU1MTczXHU1NzMwXHU1NzQwXHVGRjA4XHU2Q0ExXHU2NzA5IGh0dHBVcmwgXHU2NUY2XHU3NkY0XHU2M0E1XHU4RkQ0XHU1NkRFXHU1OTMxXHU4RDI1XHVGRjA5XHUzMDAyXHJcbiAqIEBwYXJhbSB1c2VySWQgXHU2M0E1XHU2NTM2XHU4MDA1XHU3Njg0IFFRIFx1NTNGN1x1MzAwMlxyXG4gKiBAcGFyYW0gbWVzc2FnZSBcdTZEODhcdTYwNkZcdTZCNjNcdTY1ODdcdUZGMDhcdTdFQUZcdTY1ODdcdTY3MkNcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIG9wdGlvbnMudGltZW91dE1zIFx1OEQ4NVx1NjVGNlx1RkYwOFx1OUVEOFx1OEJBNCA1IFx1NzlEMlx1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gb3B0aW9ucy5sb2cgXHU2NUU1XHU1RkQ3XHU1MUZBXHU1M0UzXHVGRjA4XHU0RjIwXHU0RTg2XHU1QzMxXHU2MjhBXHU4RkRFXHU0RTBEXHU0RTBBXHU3Njg0XHU1MzlGXHU1OUNCXHU5NTE5XHU4QkVGXHU4QkIwXHU4RkRCXHU1M0JCXHVGRjA5XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NTNEMVx1OTAwMVx1N0VEM1x1Njc5Q1x1NEUwRVx1NEUwMFx1NTNFNVx1OEJERFx1OEJGNFx1NjYwRVx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGFzeW5jIGZ1bmN0aW9uIHNlbmRQcml2YXRlTWVzc2FnZShcclxuICBlbmRwb2ludDogT25lQm90RW5kcG9pbnQsXHJcbiAgdXNlcklkOiBzdHJpbmcsXHJcbiAgbWVzc2FnZTogc3RyaW5nLFxyXG4gIG9wdGlvbnM6IHsgdGltZW91dE1zPzogbnVtYmVyOyBsb2c/OiBMb2dTaW5rIH0gPSB7fSxcclxuKTogUHJvbWlzZTxBY3Rpb25SZXN1bHQ+IHtcclxuICBpZiAoIWVuZHBvaW50Lmh0dHBVcmwpIHtcclxuICAgIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogJ1Nub3dMdW1hIFx1OTE0RFx1N0Y2RVx1OTFDQ1x1NkNBMVx1OEJGQlx1NTIzMCBPbmVCb3QgSFRUUCBcdTU3MzBcdTU3NDBcdUZGMUFcdTU3MjggU25vd0x1bWEgXHU2M0E3XHU1MjM2XHU1M0YwXHU5MUNDXHU3RUQ5XHU1QjgzXHU1RjAwXHU0RTAwXHU0RTJBIEhUVFAgXHU2NzBEXHU1MkExJyB9XHJcbiAgfVxyXG4gIGNvbnN0IHVpbiA9IE51bWJlcihTdHJpbmcodXNlcklkIHx8ICcnKS50cmltKCkpXHJcbiAgaWYgKCFOdW1iZXIuaXNJbnRlZ2VyKHVpbikgfHwgdWluIDw9IDApIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogJ1x1NjNBNVx1NjUzNlx1NkQ4OFx1NjA2Rlx1NzY4NCBRUSBcdTUzRjdcdTRFMERcdTU0MDhcdTZDRDUnIH1cclxuXHJcbiAgbGV0IGpzb246IFJlY29yZDxzdHJpbmcsIHVua25vd24+XHJcbiAgdHJ5IHtcclxuICAgIGpzb24gPSBhd2FpdCBjYWxsQWN0aW9uKFxyXG4gICAgICBlbmRwb2ludCxcclxuICAgICAgJ3NlbmRfcHJpdmF0ZV9tc2cnLFxyXG4gICAgICB7IHVzZXJfaWQ6IHVpbiwgbWVzc2FnZSwgYXV0b19lc2NhcGU6IHRydWUgfSxcclxuICAgICAgb3B0aW9ucy50aW1lb3V0TXMgPz8gNTAwMCxcclxuICAgIClcclxuICB9IGNhdGNoIChlcnJvcikge1xyXG4gICAgLy8gXHU5NzYyXHU2NzdGXHU1M0VBXHU2NjNFXHU3OTNBXHU0RTAwXHU1M0U1XHU4QkREXHVGRjBDXHU4RkQ5XHU5MUNDXHU2MjhBXHU1MzlGXHU1OUNCXHU5NTE5XHU4QkVGXHVGRjA4XHU1NDJCIGZldGNoIFx1NzY4NCBjYXVzZVx1RkYwOVx1OEZEQlx1NjVFNVx1NUZEN1x1RkYwQ1x1NjVCOVx1NEZCRlx1NjM5Mlx1OTY5Q1xyXG4gICAgb3B0aW9ucy5sb2c/LmVycm9yKGBzZW5kX3ByaXZhdGVfbXNnIFx1OEJGN1x1NkM0Mlx1NTkzMVx1OEQyNVx1RkYxQSR7ZXJyb3JEZXRhaWwoZXJyb3IpfWApXHJcbiAgICByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6IGBcdTZDQTFcdThGREVcdTRFMEEgUVEgXHU3RjUxXHU1MTczXHVGRjFBJHsoZXJyb3IgYXMgRXJyb3IpLm1lc3NhZ2V9YCB9XHJcbiAgfVxyXG5cclxuICBjb25zdCBvayA9IGpzb24uc3RhdHVzID09PSAnb2snIHx8IGpzb24ucmV0Y29kZSA9PT0gMFxyXG4gIHJldHVybiBvayA/IHsgb2s6IHRydWUsIG1lc3NhZ2U6ICdcdTgxRUFcdTZENEJcdTZEODhcdTYwNkZcdTVERjJcdTUzRDFcdTUxRkEnIH0gOiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogYFx1NTNEMVx1OTAwMVx1NTkzMVx1OEQyNVx1RkYxQSR7ZmFpbFRleHQoanNvbil9YCB9XHJcbn1cclxuIiwgIi8vIEx1bWEgXHUwMEI3IFNub3dMdW1hIFx1NjhDMFx1NkQ0Qlx1RkYxQVx1NEUzQlx1NEVCQVx1ODFFQVx1NURGMVx1ODlFM1x1NTM4Qlx1NTk3RFx1NzY4NFx1OTBBM1x1NEVGRFx1NTcyOFx1NEUwRFx1NTcyOFx1MzAwMVx1NUI4M1x1NzY4NCBPbmVCb3QgXHU3QUVGXHU1M0UzXHU1NDhDIHRva2VuIFx1NjYyRlx1NTkxQVx1NUMxMVx1MzAwMVx1N0Y1MVx1NTE3M1x1NkQzQlx1NkNBMVx1NkQzQlx1MzAwMlxyXG4vL1xyXG4vLyBcdTUzRUFcdTMwMENcdTc3MEJcdTMwMERcdTRFMERcdTMwMENcdTdCQTFcdTMwMERcdUZGMUFcdTRFMERcdTRFMEJcdThGN0RcdTMwMDFcdTRFMERcdTg5RTNcdTUzOEJcdTMwMDFcdTRFMERcdTU0MkZcdTUyQThcdTMwMDFcdTRFMERcdTY2RkZcdTRFM0JcdTRFQkFcdTU0MENcdTYxMEZcdTUzNEZcdThCQUVcdUZGMDhFVUxBIDUuNCBcdTc2ODRcdThGQjlcdTc1NENcdUZGMDlcdTMwMDJcclxuLy8gXHU1NDJGXHU1MDVDXHUzMDAxXHU2Q0U4XHU1MTY1XHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU2NTNFXHU1NzI4IG1hbmFnZXIudHNcdUZGMDhcdTRFMEJcdTRFMDBcdTk2MzZcdTZCQjVcdUZGMDlcdUZGMENcdThGRDlcdTkxQ0NcdTUzRUFcdTYzRDBcdTRGOUJcdTY3MDBcdTVDMEZcdThGREVcdTYzQTVcdTk1RURcdTczQUZcdTg5ODFcdTc1MjhcdTc2ODRcdThCRkJcdTgwRkRcdTUyOUJcdTMwMDJcclxuXHJcbmltcG9ydCBuZXQgZnJvbSAnbm9kZTpuZXQnXHJcbmltcG9ydCB7IGV4aXN0c1N5bmMsIHJlYWRGaWxlU3luYyB9IGZyb20gJ25vZGU6ZnMnXHJcbmltcG9ydCB7IGpvaW4gfSBmcm9tICdub2RlOnBhdGgnXHJcblxyXG5pbXBvcnQgeyByZWdpc3RlclNlY3JldCB9IGZyb20gJy4uLy4uL2NvcmUvcmVkYWN0LmpzJ1xyXG5pbXBvcnQgdHlwZSB7IE9uZUJvdEVuZHBvaW50IH0gZnJvbSAnLi4vdHlwZXMuanMnXHJcblxyXG4vKiogU25vd0x1bWEgXHU3Njg0XHU0RTBCXHU4RjdEXHU1NzMwXHU1NzQwXHVGRjFBXHU5NzYyXHU2NzdGXHU0RTBBXHU3RUQ5XHU0RTNCXHU0RUJBXHU2MzA3XHU4REVGXHU3NTI4XHUzMDAyICovXHJcbmV4cG9ydCBjb25zdCBET1dOTE9BRF9QQUdFID0gJ2h0dHBzOi8vZ2l0aHViLmNvbS9Tbm93THVtYS9Tbm93THVtYS9yZWxlYXNlcy9sYXRlc3QnXHJcblxyXG4vKiogXHU1Qjg5XHU4OEM1XHU2OEMwXHU2RDRCXHU3RUQzXHU2NzlDXHVGRjFBXHU1QjU3XHU2QkI1XHU2MDUyXHU1QjlBXHU1QjU4XHU1NzI4XHVGRjBDXHU4OEM1XHU2Q0ExXHU4OEM1XHU3NzBCIGluc3RhbGxlZFx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIEluc3RhbGxJbmZvIHtcclxuICAvKiogXHU3NkVFXHU1RjU1XHU5MUNDXHU2NzA5XHU2Q0ExXHU2NzA5IGluZGV4Lm1qc1x1MzAwMiAqL1xyXG4gIGluc3RhbGxlZDogYm9vbGVhblxyXG4gIC8qKiBcdTZDQTFcdTg4QzUgLyBcdTg4QzVcdTVGOTdcdTRFMERcdTVCRjlcdTc2ODRcdTUzOUZcdTU2RTBcdUZGMUJcdTg4QzVcdTU5N0RcdTRFODZcdTY2MkZcdTdBN0FcdTRFMzJcdTMwMDIgKi9cclxuICByZWFzb246IHN0cmluZ1xyXG4gIC8qKiBcdTg5QzRcdTgzMDNcdTUzMTZcdTU0MEVcdTc2ODRcdTc2RUVcdTVGNTVcdThERUZcdTVGODRcdTMwMDIgKi9cclxuICBkaXI6IHN0cmluZ1xyXG4gIC8qKiBcdTUxNjVcdTUzRTNcdTY1ODdcdTRFRjZcdTdFRERcdTVCRjlcdThERUZcdTVGODRcdTMwMDIgKi9cclxuICBlbnRyeTogc3RyaW5nXHJcbiAgLyoqIFx1ODFFQVx1NUUyNlx1NzY4NCBub2RlLmV4ZVx1RkYxQlx1N0E3QSA9IFx1NzUyOFx1NUJCRlx1NEUzQlx1OEZEQlx1N0EwQlx1NzY4NCBOb2RlIFx1NTQyRlx1NTJBOFx1MzAwMiAqL1xyXG4gIG5vZGVFeGU6IHN0cmluZ1xyXG4gIC8qKiBcdTcyNDhcdTY3MkNcdTUzRjdcdUZGMENcdThCRkJcdTRFMERcdTUyMzBcdTVDMzFcdTY2MkYgJz8nXHUzMDAyICovXHJcbiAgdmVyc2lvbjogc3RyaW5nXHJcbn1cclxuXHJcbi8qKiBcdTRFQ0UgU25vd0x1bWEgXHU5MTREXHU3RjZFXHU5MUNDXHU4QkZCXHU1MUZBXHU2NzY1XHU3Njg0XHU3RjUxXHU1MTczXHU1NzMwXHU1NzQwXHVGRjA4XHU1RTI2IGZvdW5kIFx1ODg2OFx1NzkzQVx1ODFGM1x1NUMxMVx1OEJGQlx1NTIzMFx1NEUwMFx1NEUyQVx1RkYwOVx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIERldGVjdGVkRW5kcG9pbnQgZXh0ZW5kcyBPbmVCb3RFbmRwb2ludCB7XHJcbiAgZm91bmQ6IGJvb2xlYW5cclxufVxyXG5cclxuLyoqXHJcbiAqIFx1OEJGQiBKU09OIFx1NjU4N1x1NEVGNlx1RkYwQ1x1NTc0Rlx1NjM4OVx1NUMzMVx1OEZENFx1NTZERSBudWxsXHVGRjA4U25vd0x1bWEgXHU3Njg0XHU5MTREXHU3RjZFXHU1M0VGXHU4MEZEXHU4OEFCXHU0RUJBXHU2MjRCXHU2NTM5XHU4RkM3XHVGRjA5XHUzMDAyXHJcbiAqIEBwYXJhbSBmaWxlIFx1NjU4N1x1NEVGNlx1OERFRlx1NUY4NFx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTg5RTNcdTY3OTBcdTdFRDNcdTY3OUNcdTYyMTYgbnVsbFx1MzAwMlxyXG4gKi9cclxuZnVuY3Rpb24gcmVhZEpzb25TYWZlKGZpbGU6IHN0cmluZyk6IHVua25vd24ge1xyXG4gIHRyeSB7XHJcbiAgICBsZXQgdGV4dCA9IHJlYWRGaWxlU3luYyhmaWxlLCAndXRmOCcpXHJcbiAgICBpZiAodGV4dC5jaGFyQ29kZUF0KDApID09PSAweGZlZmYpIHRleHQgPSB0ZXh0LnNsaWNlKDEpXHJcbiAgICByZXR1cm4gSlNPTi5wYXJzZSh0ZXh0KVxyXG4gIH0gY2F0Y2gge1xyXG4gICAgcmV0dXJuIG51bGxcclxuICB9XHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTUzRDZcdTVCRjlcdThDNjFcdTRFMEFcdTc2ODRcdTY3RDBcdTRFMkFcdTVCNTBcdTVCRjlcdThDNjFcdUZGMDhcdTRFMERcdTY2MkZcdTVCRjlcdThDNjFcdTVDMzFcdTdFRDlcdTdBN0FcdTVCRjlcdThDNjFcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIHZhbHVlIFx1NjcyQVx1NzdFNVx1NTAzQ1x1MzAwMlxyXG4gKiBAcGFyYW0ga2V5IFx1OTUyRVx1NTQwRFx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTVCNTBcdTVCRjlcdThDNjFcdUZGMENcdTRGRERcdThCQzFcdTUzRUZcdTVCODlcdTUxNjhcdThCRkJcdTVDNUVcdTYwMjdcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIG9iamVjdEF0KHZhbHVlOiB1bmtub3duLCBrZXk6IHN0cmluZyk6IFJlY29yZDxzdHJpbmcsIHVua25vd24+IHtcclxuICBpZiAoIXZhbHVlIHx8IHR5cGVvZiB2YWx1ZSAhPT0gJ29iamVjdCcpIHJldHVybiB7fVxyXG4gIGNvbnN0IGNoaWxkID0gKHZhbHVlIGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+KVtrZXldXHJcbiAgcmV0dXJuIGNoaWxkICYmIHR5cGVvZiBjaGlsZCA9PT0gJ29iamVjdCcgPyAoY2hpbGQgYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj4pIDoge31cclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NTNENlx1NUJGOVx1OEM2MVx1NEUwQVx1NzY4NFx1NUI1N1x1N0IyNlx1NEUzMlx1NUI1N1x1NkJCNVx1MzAwMlxyXG4gKiBAcGFyYW0gdmFsdWUgXHU2NzJBXHU3N0U1XHU1MDNDXHUzMDAyXHJcbiAqIEBwYXJhbSBrZXkgXHU5NTJFXHU1NDBEXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NUI1N1x1N0IyNlx1NEUzMlx1RkYxQlx1NEUwRFx1NjYyRlx1NUI1N1x1N0IyNlx1NEUzMlx1NjVGNlx1N0VEOVx1N0E3QVx1NEUzMlx1MzAwMlxyXG4gKi9cclxuZnVuY3Rpb24gc3RyaW5nQXQodmFsdWU6IHVua25vd24sIGtleTogc3RyaW5nKTogc3RyaW5nIHtcclxuICBpZiAoIXZhbHVlIHx8IHR5cGVvZiB2YWx1ZSAhPT0gJ29iamVjdCcpIHJldHVybiAnJ1xyXG4gIGNvbnN0IGNoaWxkID0gKHZhbHVlIGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+KVtrZXldXHJcbiAgcmV0dXJuIHR5cGVvZiBjaGlsZCA9PT0gJ3N0cmluZycgPyBjaGlsZCA6ICcnXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTUzRDZcdTY1NzBcdTdFQzRcdTkxQ0NcdTdCMkNcdTRFMDBcdTRFMkFcdTMwMENlbmFibGUgXHU0RTBEXHU0RTNBIGZhbHNlXHUzMDBEXHU3Njg0XHU1MTQzXHU3RDIwXHVGRjFCXHU5MEZEXHU2Q0ExXHU2NzA5XHU1QzMxXHU5MDAwXHU1NkRFXHU3QjJDXHU0RTAwXHU0RTJBXHU1MTQzXHU3RDIwXHUzMDAyXHJcbiAqIEBwYXJhbSBsaXN0IFx1NjcyQVx1NzdFNVx1NTAzQ1x1RkYwOFx1NjcxRlx1NjcxQlx1NjYyRlx1NjU3MFx1N0VDNFx1RkYwOVx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTYyN0VcdTUyMzBcdTc2ODRcdTUxNDNcdTdEMjBcdUZGMUJcdTZDQTFcdTY3MDlcdTUyMTkgbnVsbFx1MzAwMlxyXG4gKi9cclxuZnVuY3Rpb24gcGlja1NlcnZlcihsaXN0OiB1bmtub3duKTogUmVjb3JkPHN0cmluZywgdW5rbm93bj4gfCBudWxsIHtcclxuICBpZiAoIUFycmF5LmlzQXJyYXkobGlzdCkpIHJldHVybiBudWxsXHJcbiAgY29uc3QgaXRlbXMgPSBsaXN0LmZpbHRlcigoaXRlbSk6IGl0ZW0gaXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj4gPT4gQm9vbGVhbihpdGVtKSAmJiB0eXBlb2YgaXRlbSA9PT0gJ29iamVjdCcpXHJcbiAgcmV0dXJuIGl0ZW1zLmZpbmQoKGl0ZW0pID0+IGl0ZW0uZW5hYmxlICE9PSBmYWxzZSkgPz8gaXRlbXNbMF0gPz8gbnVsbFxyXG59XHJcblxyXG4vKipcclxuICogXHU2OEMwXHU2RDRCIFNub3dMdW1hIFx1NjYyRlx1NTQyNlx1ODhDNVx1NTk3RFx1MzAwMlxyXG4gKiBAcGFyYW0gZGlyIFx1NEUzQlx1NEVCQVx1NTg2Qlx1NzY4NFx1NzZFRVx1NUY1NVx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTY4QzBcdTZENEJcdTdFRDNcdTY3OUNcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBkZXRlY3RJbnN0YWxsKGRpcjogc3RyaW5nKTogSW5zdGFsbEluZm8ge1xyXG4gIGNvbnN0IHRhcmdldCA9IFN0cmluZyhkaXIgfHwgJycpLnRyaW0oKVxyXG4gIGlmICghdGFyZ2V0KSByZXR1cm4geyBpbnN0YWxsZWQ6IGZhbHNlLCByZWFzb246ICdcdThGRDhcdTZDQTFcdTU4NkIgU25vd0x1bWEgXHU3NkVFXHU1RjU1JywgZGlyOiAnJywgZW50cnk6ICcnLCBub2RlRXhlOiAnJywgdmVyc2lvbjogJycgfVxyXG4gIGlmICgvW15cXHgwMC1cXHg3Zl0vLnRlc3QodGFyZ2V0KSkge1xyXG4gICAgcmV0dXJuIHtcclxuICAgICAgaW5zdGFsbGVkOiBmYWxzZSxcclxuICAgICAgcmVhc29uOiAnXHU3NkVFXHU1RjU1XHU5MUNDXHU2NzA5XHU0RTJEXHU2NTg3XHVGRjBDXHU4QkY3XHU2MzYyXHU2MjEwXHU3RUFGXHU4MkYxXHU2NTg3XHU4REVGXHU1Rjg0XHVGRjA4XHU0RjhCXHU1OTgyIEQ6XFxcXFNub3dMdW1hXHVGRjA5JyxcclxuICAgICAgZGlyOiB0YXJnZXQsXHJcbiAgICAgIGVudHJ5OiAnJyxcclxuICAgICAgbm9kZUV4ZTogJycsXHJcbiAgICAgIHZlcnNpb246ICcnLFxyXG4gICAgfVxyXG4gIH1cclxuICBjb25zdCBlbnRyeSA9IGpvaW4odGFyZ2V0LCAnaW5kZXgubWpzJylcclxuICBpZiAoIWV4aXN0c1N5bmMoZW50cnkpKSB7XHJcbiAgICByZXR1cm4ge1xyXG4gICAgICBpbnN0YWxsZWQ6IGZhbHNlLFxyXG4gICAgICByZWFzb246IGBcdTU3MjggJHt0YXJnZXR9IFx1OTFDQ1x1NkNBMVx1NjI3RVx1NTIzMCBpbmRleC5tanNcdUZGMENcdThCRjdcdTc4NkVcdThCQTQgU25vd0x1bWEgXHU3NkVFXHU1RjU1XHU0RjREXHU3RjZFYCxcclxuICAgICAgZGlyOiB0YXJnZXQsXHJcbiAgICAgIGVudHJ5OiAnJyxcclxuICAgICAgbm9kZUV4ZTogJycsXHJcbiAgICAgIHZlcnNpb246ICcnLFxyXG4gICAgfVxyXG4gIH1cclxuICBjb25zdCBub2RlRXhlID0gam9pbih0YXJnZXQsICdub2RlLmV4ZScpXHJcbiAgY29uc3QgcmVsZWFzZSA9IHJlYWRKc29uU2FmZShqb2luKHRhcmdldCwgJ3JlbGVhc2UuanNvbicpKVxyXG4gIGNvbnN0IHBrZyA9IHJlYWRKc29uU2FmZShqb2luKHRhcmdldCwgJ3BhY2thZ2UuanNvbicpKVxyXG4gIGNvbnN0IHZlcnNpb24gPSBzdHJpbmdBdChyZWxlYXNlLCAndmVyc2lvbicpIHx8IHN0cmluZ0F0KHBrZywgJ3ZlcnNpb24nKSB8fCAnPydcclxuICByZXR1cm4geyBpbnN0YWxsZWQ6IHRydWUsIHJlYXNvbjogJycsIGRpcjogdGFyZ2V0LCBlbnRyeSwgbm9kZUV4ZTogZXhpc3RzU3luYyhub2RlRXhlKSA/IG5vZGVFeGUgOiAnJywgdmVyc2lvbiB9XHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTRFQ0UgU25vd0x1bWEgXHU3Njg0XHU5MTREXHU3RjZFXHU5MUNDXHU4QkZCXHU1MUZBXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU3Njg0IE9uZUJvdCBIVFRQIC8gV1MgXHU1NzMwXHU1NzQwXHU0RTBFIHRva2VuXHUzMDAyXHJcbiAqIFx1NTM1NVx1NTNGN1x1ODk4Nlx1NzZENlx1NjU4N1x1NEVGNiBvbmVib3RfPHVpbj4uanNvbiBcdTkxQ0MgbW9kZT1zbmFwc2hvdCBcdTY1RjZcdTg4NjhcdTc5M0FcdTMwMENcdTY1NzRcdTRFRkRcdTVGRUJcdTcxNjdcdTMwMERcdUZGMENcdTRFMERcdTUxOERcdTU0OENcdTUxNjhcdTVDNDBcdTUzRTBcdTUyQTBcdTMwMDJcclxuICogQHBhcmFtIGRpciBTbm93THVtYSBcdTc2RUVcdTVGNTVcdTMwMDJcclxuICogQHBhcmFtIHVpbiBcdTY3M0FcdTU2NjhcdTRFQkEgUVEgXHU1M0Y3XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NTczMFx1NTc0MFx1RkYxQlx1NEUwMFx1NEUyQVx1OTBGRFx1NkNBMVx1OEJGQlx1NTIzMFx1NjVGNiBmb3VuZD1mYWxzZVx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIHJlYWRPbmVCb3RFbmRwb2ludChkaXI6IHN0cmluZywgdWluOiBzdHJpbmcpOiBEZXRlY3RlZEVuZHBvaW50IHtcclxuICBjb25zdCBjZmdEaXIgPSBqb2luKFN0cmluZyhkaXIgfHwgJycpLnRyaW0oKSwgJ2NvbmZpZycpXHJcbiAgY29uc3QgZ2xvYmFsID0gcmVhZEpzb25TYWZlKGpvaW4oY2ZnRGlyLCAnb25lYm90Lmpzb24nKSlcclxuICBjb25zdCBwZXIgPSByZWFkSnNvblNhZmUoam9pbihjZmdEaXIsIGBvbmVib3RfJHtTdHJpbmcodWluIHx8ICcnKS50cmltKCl9Lmpzb25gKSlcclxuICBjb25zdCBzbmFwc2hvdCA9IHN0cmluZ0F0KHBlciwgJ21vZGUnKSA9PT0gJ3NuYXBzaG90J1xyXG4gIGNvbnN0IHNvdXJjZXMgPSBzbmFwc2hvdCA/IFtwZXJdIDogW2dsb2JhbCwgcGVyXS5maWx0ZXIoKGl0ZW0pID0+IGl0ZW0gIT09IG51bGwpXHJcbiAgbGV0IGh0dHA6IFJlY29yZDxzdHJpbmcsIHVua25vd24+IHwgbnVsbCA9IG51bGxcclxuICBsZXQgd3M6IFJlY29yZDxzdHJpbmcsIHVua25vd24+IHwgbnVsbCA9IG51bGxcclxuICBmb3IgKGNvbnN0IHNvdXJjZSBvZiBzb3VyY2VzKSB7XHJcbiAgICBjb25zdCBuZXR3b3JrcyA9IG9iamVjdEF0KHNvdXJjZSwgJ25ldHdvcmtzJylcclxuICAgIGNvbnN0IGZvdW5kSHR0cCA9IHBpY2tTZXJ2ZXIobmV0d29ya3MuaHR0cFNlcnZlcnMpXHJcbiAgICBjb25zdCBmb3VuZFdzID0gcGlja1NlcnZlcihuZXR3b3Jrcy53c1NlcnZlcnMpXHJcbiAgICBpZiAoZm91bmRIdHRwKSBodHRwID0gZm91bmRIdHRwXHJcbiAgICBpZiAoZm91bmRXcykgd3MgPSBmb3VuZFdzXHJcbiAgfVxyXG4gIGNvbnN0IGh0dHBTZXJ2ZXI6IFJlY29yZDxzdHJpbmcsIHVua25vd24+IHwgbnVsbCA9IGh0dHBcclxuICBjb25zdCB3c1NlcnZlcjogUmVjb3JkPHN0cmluZywgdW5rbm93bj4gfCBudWxsID0gd3NcclxuXHJcbiAgLyoqXHJcbiAgICogXHU3NkQxXHU1NDJDXHU1NzI4IDAuMC4wLjAgLyA6OiBcdTY1RjZcdTYzNjJcdTYyMTBcdTY3MkNcdTY3M0FcdTU2REVcdTczQUZcdTU3MzBcdTU3NDBcdTMwMDJcclxuICAgKiBAcGFyYW0gc2VydmVyIFx1OTE0RFx1N0Y2RVx1OTFDQ1x1NzY4NFx1NjcwRFx1NTJBMVx1OTg3OVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NTNFRlx1NzUyOFx1NEU4RVx1OEZERVx1NjNBNVx1NzY4NCBob3N0XHUzMDAyXHJcbiAgICovXHJcbiAgY29uc3QgaG9zdE9mID0gKHNlcnZlcjogUmVjb3JkPHN0cmluZywgdW5rbm93bj4gfCBudWxsKTogc3RyaW5nID0+IHtcclxuICAgIGNvbnN0IGhvc3QgPSBzdHJpbmdBdChzZXJ2ZXIsICdob3N0JylcclxuICAgIHJldHVybiAhaG9zdCB8fCBob3N0ID09PSAnMC4wLjAuMCcgfHwgaG9zdCA9PT0gJzo6JyA/ICcxMjcuMC4wLjEnIDogaG9zdFxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU1M0Q2XHU2NzBEXHU1MkExXHU5ODc5XHU5MUNDXHU3Njg0XHU3QUVGXHU1M0UzXHVGRjA4XHU1M0VGXHU4MEZEXHU2NjJGXHU2NTcwXHU1QjU3XHU2MjE2XHU1QjU3XHU3QjI2XHU0RTMyXHVGRjA5XHUzMDAyXHJcbiAgICogQHBhcmFtIHNlcnZlciBcdTkxNERcdTdGNkVcdTkxQ0NcdTc2ODRcdTY3MERcdTUyQTFcdTk4NzlcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTdBRUZcdTUzRTNcdTVCNTdcdTdCMjZcdTRFMzJcdUZGMUJcdThCRkJcdTRFMERcdTUyMzBcdTdFRDlcdTdBN0FcdTRFMzJcdTMwMDJcclxuICAgKi9cclxuICBjb25zdCBwb3J0T2YgPSAoc2VydmVyOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiB8IG51bGwpOiBzdHJpbmcgPT4ge1xyXG4gICAgaWYgKCFzZXJ2ZXIpIHJldHVybiAnJ1xyXG4gICAgY29uc3QgcG9ydCA9IHNlcnZlci5wb3J0XHJcbiAgICByZXR1cm4gdHlwZW9mIHBvcnQgPT09ICdudW1iZXInID8gU3RyaW5nKHBvcnQpIDogdHlwZW9mIHBvcnQgPT09ICdzdHJpbmcnID8gcG9ydCA6ICcnXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTUzRDZcdTY3MERcdTUyQTFcdTk4NzlcdTkxQ0NcdTc2ODQgcGF0aFx1RkYwOCcvJyBcdTdCNDlcdTRFOEVcdTZDQTFcdTY3MDlcdUZGMDlcdTMwMDJcclxuICAgKiBAcGFyYW0gc2VydmVyIFx1OTE0RFx1N0Y2RVx1OTFDQ1x1NzY4NFx1NjcwRFx1NTJBMVx1OTg3OVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NEVFNSAvIFx1NUYwMFx1NTkzNFx1NzY4NFx1OERFRlx1NUY4NFx1NjIxNlx1N0E3QVx1NEUzMlx1MzAwMlxyXG4gICAqL1xyXG4gIGNvbnN0IHBhdGhPZiA9IChzZXJ2ZXI6IFJlY29yZDxzdHJpbmcsIHVua25vd24+IHwgbnVsbCk6IHN0cmluZyA9PiB7XHJcbiAgICBjb25zdCBwYXRoID0gc3RyaW5nQXQoc2VydmVyLCAncGF0aCcpXHJcbiAgICByZXR1cm4gcGF0aCAmJiBwYXRoICE9PSAnLycgPyAocGF0aC5zdGFydHNXaXRoKCcvJykgPyBwYXRoIDogYC8ke3BhdGh9YCkgOiAnJ1xyXG4gIH1cclxuXHJcbiAgY29uc3QgaHR0cFBvcnQgPSBwb3J0T2YoaHR0cFNlcnZlcilcclxuICBjb25zdCB3c1BvcnQgPSBwb3J0T2Yod3NTZXJ2ZXIpXHJcbiAgY29uc3QgaHR0cFRva2VuID0gc3RyaW5nQXQoaHR0cFNlcnZlciwgJ2FjY2Vzc1Rva2VuJylcclxuICBjb25zdCB3c1Rva2VuID0gc3RyaW5nQXQod3NTZXJ2ZXIsICdhY2Nlc3NUb2tlbicpXHJcbiAgcmVnaXN0ZXJTZWNyZXQoaHR0cFRva2VuKVxyXG4gIHJlZ2lzdGVyU2VjcmV0KHdzVG9rZW4pXHJcbiAgcmV0dXJuIHtcclxuICAgIGh0dHBVcmw6IGh0dHBQb3J0ID8gYGh0dHA6Ly8ke2hvc3RPZihodHRwU2VydmVyKX06JHtodHRwUG9ydH0ke3BhdGhPZihodHRwU2VydmVyKX1gIDogJycsXHJcbiAgICB3c1VybDogd3NQb3J0ID8gYHdzOi8vJHtob3N0T2Yod3NTZXJ2ZXIpfToke3dzUG9ydH0ke3BhdGhPZih3c1NlcnZlcil9YCA6ICcnLFxyXG4gICAgaHR0cFRva2VuLFxyXG4gICAgd3NUb2tlbixcclxuICAgIGZvdW5kOiBCb29sZWFuKGh0dHBQb3J0IHx8IHdzUG9ydCksXHJcbiAgfVxyXG59XHJcblxyXG4vKipcclxuICogXHU0RUNFXHU1NzMwXHU1NzQwXHU5MUNDXHU2MkM2IGhvc3QgLyBwb3J0XHVGRjA4XHU2M0EyXHU3QUVGXHU1M0UzXHU3NTI4XHVGRjA5XHUzMDAyXHJcbiAqIEBwYXJhbSB1cmwgaHR0cChzKS93cyhzKSBcdTU3MzBcdTU3NDBcdTMwMDJcclxuICogQHJldHVybnMgaG9zdCBcdTRFMEUgcG9ydFx1RkYxQlx1ODlFM1x1Njc5MFx1NEUwRFx1NTFGQVx1Njc2NVx1N0VEOSBudWxsXHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gZW5kcG9pbnRIb3N0UG9ydCh1cmw6IHN0cmluZyk6IHsgaG9zdDogc3RyaW5nOyBwb3J0OiBudW1iZXIgfSB8IG51bGwge1xyXG4gIHRyeSB7XHJcbiAgICBjb25zdCBwYXJzZWQgPSBuZXcgVVJMKFN0cmluZyh1cmwgfHwgJycpKVxyXG4gICAgY29uc3QgcG9ydCA9IE51bWJlcihwYXJzZWQucG9ydCB8fCAocGFyc2VkLnByb3RvY29sID09PSAnaHR0cHM6JyB8fCBwYXJzZWQucHJvdG9jb2wgPT09ICd3c3M6JyA/IDQ0MyA6IDgwKSlcclxuICAgIHJldHVybiBwYXJzZWQuaG9zdG5hbWUgJiYgcG9ydCA/IHsgaG9zdDogcGFyc2VkLmhvc3RuYW1lLCBwb3J0IH0gOiBudWxsXHJcbiAgfSBjYXRjaCB7XHJcbiAgICByZXR1cm4gbnVsbFxyXG4gIH1cclxufVxyXG5cclxuLyoqXHJcbiAqIFx1OEZEOVx1NEUyQVx1N0FFRlx1NTNFM1x1NzNCMFx1NTcyOFx1ODBGRFx1NEUwRFx1ODBGRFx1OEZERVx1NEUwQVx1RkYwOFx1ODBGRFx1OEZERSA9IFx1NjcwOVx1N0EwQlx1NUU4Rlx1NTcyOFx1NzZEMVx1NTQyQ1x1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gdGFyZ2V0IGhvc3QgXHU0RTBFIHBvcnRcdTMwMDJcclxuICogQHBhcmFtIG9wdGlvbnMudGltZW91dE1zIFx1OEZERVx1NjNBNVx1OEQ4NVx1NjVGNlx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTY2MkZcdTU0MjZcdThGREVcdTVGOTdcdTRFMEFcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBwb3J0T3BlbihcclxuICB0YXJnZXQ6IHsgaG9zdDogc3RyaW5nOyBwb3J0OiBudW1iZXIgfSxcclxuICBvcHRpb25zOiB7IHRpbWVvdXRNcz86IG51bWJlciB9ID0ge30sXHJcbik6IFByb21pc2U8Ym9vbGVhbj4ge1xyXG4gIGNvbnN0IHRpbWVvdXRNcyA9IG9wdGlvbnMudGltZW91dE1zID8/IDgwMFxyXG4gIHJldHVybiBuZXcgUHJvbWlzZTxib29sZWFuPigocmVzb2x2ZSkgPT4ge1xyXG4gICAgbGV0IHNldHRsZWQgPSBmYWxzZVxyXG4gICAgY29uc3Qgc29ja2V0ID0gbmV0LmNvbm5lY3QoeyBob3N0OiB0YXJnZXQuaG9zdCwgcG9ydDogdGFyZ2V0LnBvcnQgfSlcclxuICAgIC8qKlxyXG4gICAgICogXHU2NTM2XHU1QzNFXHVGRjFBXHU0RkREXHU4QkMxXHU1M0VBIHJlc29sdmUgXHU0RTAwXHU2QjIxXHVGRjBDXHU1RTc2XHU5NTAwXHU2QkMxXHU2M0EyXHU2RDRCXHU3NTI4XHU3Njg0XHU4RkRFXHU2M0E1XHUzMDAyXHJcbiAgICAgKiBAcGFyYW0gdmFsdWUgXHU3RUQzXHU2NzlDXHUzMDAyXHJcbiAgICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICAgICAqL1xyXG4gICAgY29uc3QgZmluaXNoID0gKHZhbHVlOiBib29sZWFuKTogdm9pZCA9PiB7XHJcbiAgICAgIGlmIChzZXR0bGVkKSByZXR1cm5cclxuICAgICAgc2V0dGxlZCA9IHRydWVcclxuICAgICAgc29ja2V0LmRlc3Ryb3koKVxyXG4gICAgICByZXNvbHZlKHZhbHVlKVxyXG4gICAgfVxyXG4gICAgc29ja2V0LnNldFRpbWVvdXQodGltZW91dE1zLCAoKSA9PiBmaW5pc2goZmFsc2UpKVxyXG4gICAgc29ja2V0Lm9uY2UoJ2Nvbm5lY3QnLCAoKSA9PiBmaW5pc2godHJ1ZSkpXHJcbiAgICBzb2NrZXQub25jZSgnZXJyb3InLCAoKSA9PiBmaW5pc2goZmFsc2UpKVxyXG4gIH0pXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTdGNTFcdTUxNzNcdTY2MkZcdTRFMERcdTY2MkZcdTc3MUZcdTc2ODRcdTZEM0JcdTc3NDBcdUZGMDhcdTRFMERcdTUzRUFcdTc3MEJcdTdBRUZcdTUzRTNcdUZGMENcdTgwMENcdTY2MkZcdTc3MUZcdTgwRkRcdTU2REVcdTRFMDBcdTZCMjEgT25lQm90IFx1OEJGN1x1NkM0Mlx1RkYwOVx1MzAwMlxyXG4gKiBcdTc1MjhcdTY3NjVcdTUyMjRcdTY1QURcdTMwMENcdTVERjJcdTdFQ0ZcdTY3MDlcdTRFMDBcdTRFMkEgU25vd0x1bWEgXHU1NzI4XHU4REQxXHVGRjBDXHU3NkY0XHU2M0E1XHU1OTBEXHU3NTI4XHUzMDBEXHUzMDAyXHJcbiAqIEBwYXJhbSBlbmRwb2ludCBcdTdGNTFcdTUxNzNcdTU3MzBcdTU3NDBcdTMwMDJcclxuICogQHBhcmFtIG9wdGlvbnMudGltZW91dE1zIFx1OEQ4NVx1NjVGNlx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTY2MkZcdTU0MjZcdTUzRUZcdTc1MjhcdTMwMDJcclxuICovXHJcbmV4cG9ydCBhc3luYyBmdW5jdGlvbiBnYXRld2F5SGVhbHRoeShlbmRwb2ludDogT25lQm90RW5kcG9pbnQsIG9wdGlvbnM6IHsgdGltZW91dE1zPzogbnVtYmVyIH0gPSB7fSk6IFByb21pc2U8Ym9vbGVhbj4ge1xyXG4gIGlmICghZW5kcG9pbnQuaHR0cFVybCkgcmV0dXJuIGZhbHNlXHJcbiAgdHJ5IHtcclxuICAgIGNvbnN0IGhlYWRlcnM6IFJlY29yZDxzdHJpbmcsIHN0cmluZz4gPSB7ICdjb250ZW50LXR5cGUnOiAnYXBwbGljYXRpb24vanNvbicgfVxyXG4gICAgaWYgKGVuZHBvaW50Lmh0dHBUb2tlbikgaGVhZGVycy5hdXRob3JpemF0aW9uID0gYEJlYXJlciAke2VuZHBvaW50Lmh0dHBUb2tlbn1gXHJcbiAgICBjb25zdCByZXNwb25zZSA9IGF3YWl0IGZldGNoKGAke2VuZHBvaW50Lmh0dHBVcmwucmVwbGFjZSgvXFwvKyQvLCAnJyl9L2dldF9sb2dpbl9pbmZvYCwge1xyXG4gICAgICBtZXRob2Q6ICdQT1NUJyxcclxuICAgICAgaGVhZGVycyxcclxuICAgICAgYm9keTogJ3t9JyxcclxuICAgICAgc2lnbmFsOiBBYm9ydFNpZ25hbC50aW1lb3V0KG9wdGlvbnMudGltZW91dE1zID8/IDE1MDApLFxyXG4gICAgfSlcclxuICAgIGNvbnN0IGpzb24gPSAoYXdhaXQgcmVzcG9uc2UuanNvbigpLmNhdGNoKCgpID0+IG51bGwpKSBhcyB7IHN0YXR1cz86IHN0cmluZzsgcmV0Y29kZT86IG51bWJlciB9IHwgbnVsbFxyXG4gICAgcmV0dXJuIEJvb2xlYW4oanNvbiAmJiAoanNvbi5zdGF0dXMgPT09ICdvaycgfHwganNvbi5yZXRjb2RlID09PSAwKSlcclxuICB9IGNhdGNoIHtcclxuICAgIHJldHVybiBmYWxzZVxyXG4gIH1cclxufVxyXG4iLCAiLy8gTHVtYSBcdTAwQjcgU25vd0x1bWEgXHU4RkRCXHU3QTBCXHU3QkExXHU3NDA2ICsgXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU2M0E1XHU1MTY1XHUzMDAyXHJcbi8vXHJcbi8vIFx1MjZBMCBTbm93THVtYSBcdTc2ODQgRVVMQSBcdTdCMkMgNS40IFx1Njc2MVx1RkYxQVx1NjI4QVx1NUI4M1x1MzAwQ1x1NUU3Nlx1NTE2NVx1N0IyQ1x1NEUwOVx1NjVCOVx1NUI4OVx1ODhDNVx1NTMwNVx1NjIxNlx1OTAxQVx1OEZDN1x1ODFFQVx1NTJBOFx1NTMxNlx1ODExQVx1NjcyQ1x1OTBFOFx1N0Y3Mlx1MzAwRFx1OTcwMFx1ODk4MVx1NEY1Q1x1ODAwNVx1NEU2Nlx1OTc2Mlx1NjM4OFx1Njc0M1x1MzAwMlxyXG4vLyAgIFx1NjI0MFx1NEVFNVx1OEZEOVx1OTFDQ1x1NEUwRFx1NEUwQlx1OEY3RFx1MzAwMVx1NEUwRFx1ODlFM1x1NTM4Qlx1MzAwMVx1NEUwRFx1NjZGRlx1NEUzQlx1NEVCQVx1NTQwQ1x1NjEwRlx1NTM0Rlx1OEJBRVx1MjAxNFx1MjAxNFx1NTNFQVx1N0JBMVx1NzQwNlx1NEUzQlx1NEVCQVx1ODFFQVx1NURGMVx1ODhDNVx1NTk3RFx1MzAwMVx1NUU3Nlx1NTcyOFx1NUI4M1x1ODFFQVx1NURGMVx1NzY4NFx1NzU0Q1x1OTc2Mlx1OTFDQ1x1NTQwQ1x1NjEwRlx1OEZDN1x1NTM0Rlx1OEJBRVx1NzY4NFx1OTBBM1x1NEVGRFx1NTI2Rlx1NjcyQ1x1MzAwMlxyXG4vLyBcdTI2QTAgXHU2QzM4XHU4RkRDXHU0RTBEXHU1RjAwIGhvb2tBdXRvTG9hZFx1RkYxQVx1NTNFQVx1N0VEOVx1MzAwQ1x1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1NjI0MFx1NTcyOFx1NzY4NFx1OTBBM1x1NEUyQSBRUSBcdThGREJcdTdBMEJcdTMwMERcdTYyNEJcdTUyQThcdTYzQTVcdTUxNjVcdUZGMENcdTRFM0JcdTRFQkFcdTc2ODRcdTRFM0JcdTUzRjdcdTc4QjBcdTkwRkRcdTRFMERcdTc4QjBcdTMwMDJcclxuLy8gICBcdThCQTRcdTRFMERcdTUxRkFcdThGREJcdTdBMEJcdTc2N0JcdTVGNTVcdTc2ODRcdTY2MkZcdTU0RUFcdTRFMkFcdTUzRjdcdTY1RjZcdTVCODFcdTUzRUZcdTRFMERcdTYzQTVcdTUxNjVcdUZGMUFcdTkwMDBcdTUxRkFcdTc2N0JcdTVGNTVcdTc2ODQgUVEgXHU4RkRCXHU3QTBCXHU4QkE0XHU0RTBEXHU1MUZBXHU1M0Y3XHVGRjBDXHU2M0E1XHU4RkRCXHU1M0JCXHU1M0VBXHU0RjFBXHU1Rjk3XHU1MjMwXHU0RTAwXHU0RTJBXHU4RkRFXHU0RTBEXHU0RTBBXHU3Njg0IGhvb2tcdTMwMDJcclxuXHJcbmltcG9ydCB7IGV4ZWNGaWxlLCBzcGF3biB9IGZyb20gJ25vZGU6Y2hpbGRfcHJvY2VzcydcclxuaW1wb3J0IHR5cGUgeyBDaGlsZFByb2Nlc3MgfSBmcm9tICdub2RlOmNoaWxkX3Byb2Nlc3MnXHJcbmltcG9ydCB7IHJhbmRvbUJ5dGVzIH0gZnJvbSAnbm9kZTpjcnlwdG8nXHJcbmltcG9ydCB7IGV4aXN0c1N5bmMsIHVubGlua1N5bmMgfSBmcm9tICdub2RlOmZzJ1xyXG5pbXBvcnQgeyBqb2luIH0gZnJvbSAnbm9kZTpwYXRoJ1xyXG5cclxuaW1wb3J0IHR5cGUgeyBMb2dTaW5rIH0gZnJvbSAnLi4vLi4vY29yZS9sb2dnZXIuanMnXHJcbmltcG9ydCB0eXBlIHsgT25lQm90RW5kcG9pbnQgfSBmcm9tICcuLi90eXBlcy5qcydcclxuaW1wb3J0IHsgZGV0ZWN0SW5zdGFsbCwgZW5kcG9pbnRIb3N0UG9ydCwgZ2F0ZXdheUhlYWx0aHksIHBvcnRPcGVuIH0gZnJvbSAnLi9kZXRlY3QuanMnXHJcbmltcG9ydCB7IGNyZWF0ZVNub3dMdW1hV2ViVWksIFNub3dMdW1hV2ViVWlFcnJvciB9IGZyb20gJy4vd2VidWkuanMnXHJcbmltcG9ydCB0eXBlIHsgU25vd0x1bWFQcm9jZXNzLCBTbm93THVtYVdlYlVpIH0gZnJvbSAnLi93ZWJ1aS5qcydcclxuXHJcbi8qKiBcdTU0MkZcdTUyQTggLyBcdTYzQTVcdTUxNjVcdTc2ODRcdTdFRDNcdTY3OUNcdUZGMUFcdTdFRDlcdTk3NjJcdTY3N0ZcdTc2ODRcdTRFMDBcdTUzRTVcdThCRERcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBTbm93THVtYVJlc3VsdCB7XHJcbiAgLyoqIFx1NTJBOFx1NEY1Q1x1NjYyRlx1NTQyNlx1NjIxMFx1NTI5Rlx1MzAwMiAqL1xyXG4gIG9rOiBib29sZWFuXHJcbiAgLyoqIFx1OTc2Mlx1NTQxMVx1NEUzQlx1NEVCQVx1NzY4NFx1OEJGNFx1NjYwRVx1MzAwMiAqL1xyXG4gIG1lc3NhZ2U6IHN0cmluZ1xyXG59XHJcblxyXG4vKiogXHU0RTAwXHU2QjIxXHUzMDBDXHU2M0E1XHU1MTY1XHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHUzMDBEXHU3Njg0XHU3RUQzXHU4QkJBXHVGRjA4XHU5NzYyXHU2NzdGXHU1QzU1XHU3OTNBXHU2NUY2XHU5NUY0XHU3RUJGXHU3NTI4XHVGRjA5XHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgQXR0YWNoUmVzdWx0IGV4dGVuZHMgU25vd0x1bWFSZXN1bHQge1xyXG4gIC8qKiBcdTZCRUJcdTc5RDJcdTY1RjZcdTk1RjRcdTYyMzNcdTMwMDIgKi9cclxuICBhdDogbnVtYmVyXHJcbn1cclxuXHJcbi8qKiBcdTYzMTFcdTkwMDlcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdThGREJcdTdBMEJcdTc2ODRcdTdFRDNcdThCQkFcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBCb3RQcm9jZXNzUGljayB7XHJcbiAgLyoqIFx1OTAwOVx1NEUyRFx1NzY4NFx1OEZEQlx1N0EwQlx1RkYxQm51bGwgPSBcdTZDQTFcdTZDRDVcdTVCODlcdTUxNjhcdTU3MzBcdTkwMDlcdTMwMDIgKi9cclxuICBwcm9jOiBTbm93THVtYVByb2Nlc3MgfCBudWxsXHJcbiAgLyoqIFx1NkNBMVx1OTAwOVx1NEUyRFx1NjVGNlx1NzY4NFx1NTM5Rlx1NTZFMFx1RkYwOFx1N0VEOVx1NEUzQlx1NEVCQVx1NzcwQlx1RkYwOVx1MzAwMiAqL1xyXG4gIHJlYXNvbjogc3RyaW5nXHJcbn1cclxuXHJcbi8qKiBcdTdCQTFcdTc0MDYgU25vd0x1bWEgXHU5NzAwXHU4OTgxXHU3Njg0XHU1OTE2XHU5MEU4XHU4RjkzXHU1MTY1XHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgU25vd0x1bWFNYW5hZ2VyT3B0aW9ucyB7XHJcbiAgLyoqIFx1NEUzQlx1NEVCQVx1NTg2Qlx1NzY4NCBTbm93THVtYSBcdTc2RUVcdTVGNTVcdUZGMDhcdTczQjBcdTUzRDZcdUZGMUFcdTk3NjJcdTY3N0ZcdTY1MzlcdTkxNERcdTdGNkVcdTU0MEVcdTRFMERcdTc1MjhcdTkxQ0RcdTVFRkFcdTdCQTFcdTc0MDZcdTU2NjhcdUZGMDlcdTMwMDIgKi9cclxuICBkaXI6ICgpID0+IHN0cmluZ1xyXG4gIC8qKiBcdTYzQTdcdTUyMzZcdTUzRjBcdTdBRUZcdTUzRTNcdTMwMDIgKi9cclxuICBwb3J0OiAoKSA9PiBudW1iZXJcclxuICAvKiogXHU2M0E3XHU1MjM2XHU1M0YwXHU1QkM2XHU3ODAxXHUzMDAyICovXHJcbiAgcGFzc3dvcmQ6ICgpID0+IHN0cmluZ1xyXG4gIC8qKiBcdTRGRERcdTVCNThcdUZGMDhcdTYyMTZcdTY1MzlcdTYzODlcdUZGMDlcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQzZcdTc4MDFcdUZGMUJhdXRvPXRydWUgXHU4ODY4XHU3OTNBXHU2NjJGXHU2M0QyXHU0RUY2XHU4MUVBXHU1MkE4XHU3NTFGXHU2MjEwXHU3Njg0XHUzMDAyICovXHJcbiAgc2F2ZVBhc3N3b3JkOiAocHc6IHN0cmluZywgYXV0bzogYm9vbGVhbikgPT4gdm9pZFxyXG4gIC8qKiBcdTY3M0FcdTU2NjhcdTRFQkEgUVEgXHU1M0Y3XHVGRjA4XHU1M0VBXHU3RUQ5XHU1QjgzXHU2M0E1XHU1MTY1XHVGRjA5XHUzMDAyICovXHJcbiAgYm90UVE6ICgpID0+IHN0cmluZ1xyXG4gIC8qKiBcdTVGNTNcdTUyNERcdTc1MUZcdTY1NDhcdTc2ODQgT25lQm90IFx1NTczMFx1NTc0MFx1RkYwOFx1NTIyNFx1NjVBRFx1MzAwQ1x1NURGMlx1N0VDRlx1NjcwOVx1NUI5RVx1NEY4Qlx1NTcyOFx1OEREMVx1MzAwRFx1NzUyOFx1RkYwOVx1MzAwMiAqL1xyXG4gIGVuZHBvaW50OiAoKSA9PiBPbmVCb3RFbmRwb2ludFxyXG4gIC8qKiBcdTY1RTVcdTVGRDdcdTUxRkFcdTUzRTNcdUZGMDhzbm93bHVtYSBcdTUzM0FcdTU3REZcdUZGMDlcdTMwMDIgKi9cclxuICBsb2c6IExvZ1NpbmtcclxufVxyXG5cclxuLyoqIFx1NUJGOVx1NTkxNlx1NjZCNFx1OTczMlx1NzY4NFx1N0JBMVx1NzQwNlx1NTY2OFx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIFNub3dMdW1hTWFuYWdlciB7XHJcbiAgLyoqIFx1NzNCMFx1NTcyOFx1NjcwOVx1NkNBMVx1NjcwOVx1NTcyOFx1OEZEMFx1ODg0Q1x1RkYwOFx1NjNBN1x1NTIzNlx1NTNGMFx1ODBGRFx1NTZERVx1OEJERFx1RkYwQ1x1NjIxNlx1N0FFRlx1NTNFM1x1NTcyOFx1NzZEMVx1NTQyQ1x1RkYwQ1x1NjIxNlx1NjNEMlx1NEVGNlx1NTQyRlx1NTJBOFx1NzY4NFx1OEZEQlx1N0EwQlx1OEZEOFx1NkQzQlx1Nzc0MFx1RkYwOVx1MzAwMiAqL1xyXG4gIHJ1bm5pbmcoKTogUHJvbWlzZTxib29sZWFuPlxyXG4gIC8qKiBcdTU0MkZcdTUyQThcdThCRjdcdTZDNDJcdThGRDhcdTZDQTFcdTdFRDNcdTY3NUZcdUZGMDhcdTk3NjJcdTY3N0ZcdTYyOEFcdTYzMDlcdTk0QUVcdTY2M0VcdTc5M0FcdTYyMTBcdTMwMENcdTZCNjNcdTU3MjhcdTU0MkZcdTUyQThcdTMwMERcdUZGMDlcdTMwMDIgKi9cclxuICBpc1N0YXJ0aW5nKCk6IGJvb2xlYW5cclxuICAvKiogXHU1NDJGXHU1MkE4XHVGRjA4XHU4RkRFXHU3MEI5XHU0RTVGXHU1M0VBXHU0RjFBIHNwYXduIFx1NEUwMFx1NkIyMVx1RkYwOVx1MzAwMiAqL1xyXG4gIHN0YXJ0KCk6IFByb21pc2U8U25vd0x1bWFSZXN1bHQ+XHJcbiAgLyoqIFx1OEJGQiBRUSBcdThGREJcdTdBMEJcdTUyMTdcdTg4NjhcdUZGMDhcdTk3NjJcdTY3N0ZcdTMwMENcdTc3MEJcdTc3MEJcdTY3MDlcdTU0RUFcdTRFOUIgUVEgXHU4RkRCXHU3QTBCXHUzMDBEXHVGRjA5XHUzMDAyICovXHJcbiAgcHJvY2Vzc2VzKCk6IFByb21pc2U8U25vd0x1bWFQcm9jZXNzW10+XHJcbiAgLyoqXHJcbiAgICogXHU4QkE5IFNub3dMdW1hIFx1OTFDRFx1NjVCMFx1NjNBMlx1NkQ0Qlx1NjdEMFx1NEUyQVx1OEZEQlx1N0EwQlx1NzY3Qlx1NUY1NVx1NzY4NFx1OEQyNlx1NTNGN1x1RkYwOFx1NUYzQVx1NTIzNlx1NEY1Q1x1NUU5Rlx1NUI4M1x1NzY4NFx1OEQyNlx1NTNGN1x1N0YxM1x1NUI1OFx1RkYwOVx1MzAwMlxyXG4gICAqIEBwYXJhbSBwaWQgXHU4RkRCXHU3QTBCXHU1M0Y3XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NzAwXHU2NUIwXHU4RkRCXHU3QTBCXHU0RkUxXHU2MDZGXHVGRjFCXHU2M0E3XHU1MjM2XHU1M0YwXHU2Q0ExXHU3RUQ5XHU1NkRFXHU2NzY1XHU2NUY2XHU2NjJGIG51bGxcdTMwMDJcclxuICAgKi9cclxuICByZWZyZXNoUHJvY2VzcyhwaWQ6IG51bWJlcik6IFByb21pc2U8U25vd0x1bWFQcm9jZXNzIHwgbnVsbD5cclxuICAvKiogXHU1M0VBXHU3RUQ5XHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU2M0E1XHU1MTY1XHVGRjFCXHU1MjJCXHU3Njg0XHU1M0Y3XHU0RTBEXHU3OEIwXHUzMDAyXHU0RjIwIHBpZCBcdTY1RjZcdTUzRUFcdTYzQTVcdTUxNjVcdThGRDlcdTRFMDBcdTRFMkFcdThGREJcdTdBMEJcdUZGMDhcdTU0MTFcdTVCRkNcdTkwMTBcdTg4NENcdTYzQTVcdTUxNjVcdTc1MjhcdUZGMDlcdTMwMDIgKi9cclxuICBhdHRhY2hCb3QocGlkPzogbnVtYmVyKTogUHJvbWlzZTxBdHRhY2hSZXN1bHQ+XHJcbiAgLyoqIFx1NjRBNFx1OTUwMFx1NjcwMFx1OEZEMVx1NEUwMFx1NkIyMVx1RkYwOFx1NjIxNlx1NjMwN1x1NUI5QSBwaWRcdUZGMDlcdTc2ODRcdTYzQTVcdTUxNjVcdTMwMDIgKi9cclxuICB1bmxvYWRMYXN0KHBpZD86IG51bWJlcik6IFByb21pc2U8U25vd0x1bWFSZXN1bHQ+XHJcbiAgLyoqXHJcbiAgICogXHU1NDBFXHU1M0YwXHU1QkY5XHU4RDI2XHVGRjA4XHU3NTMxIC9zdGF0dXMgXHU4RjZFXHU4QkUyXHU5QTcxXHU1MkE4XHVGRjA5XHVGRjFBXHU4QkE5XHUzMDBDUVEgXHU1REYyXHU2M0E1XHU1MTY1XHUzMDBEXHU4RERGXHU0RTBBXHU3NzFGXHU1QjlFXHU3MkI2XHU2MDAxXHUzMDAyXHJcbiAgICogU25vd0x1bWEgXHU2Q0ExXHU1NzI4XHU4REQxXHU2NUY2XHU2Q0U4XHU1MTY1XHU5NjhGXHU0RTRCXHU2RDg4XHU1OTMxXHVGRjBDXHU0RjVDXHU1RTlGXHU2NUU3XHU3RUQzXHU4QkJBXHVGRjFCXHU1NzI4XHU4REQxXHU0RTE0XHU2MjRCXHU5MUNDXHU2NzA5XHU2NzA5XHU2NTQ4XHU3NjdCXHU1RjU1IHRva2VuIFx1NjVGNlx1NjgzOFx1NUJGOVx1OEZEQlx1N0EwQlx1NTIxN1x1ODg2OFx1RkYxQVxyXG4gICAqIFx1NTNFQVx1NjI4QVx1MzAwQ1x1OEQyNlx1NTNGN1x1Nzg2RVx1OEJBNFx1NjYyRlx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1MzAwRFx1NzY4NFx1OEZEQlx1N0EwQlx1N0I5N1x1NEY1Q1x1NURGMlx1NjNBNVx1NTE2NVx1RkYxQlx1OEJBNFx1NTFGQVx1Njc2NVx1NEUwRFx1NjYyRlx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1NzY4NFx1N0FDQlx1NTIzQlx1NjRBNFx1OTUwMFx1NkNFOFx1NTE2NVx1RkYxQlxyXG4gICAqIFx1OEJBNFx1NEUwRFx1NTFGQVx1NTNGN1x1NzY4NFx1N0VERFx1NEUwRFx1NTM0N1x1N0VBN1x1NjIxMFx1NURGMlx1NjNBNVx1NTE2NVx1MzAwMlxyXG4gICAqIFx1N0VERFx1NEUwRFx1ODlFNlx1NTNEMVx1NzY3Qlx1NUY1NVx1RkYxQVx1NkNBMSB0b2tlbiBcdTY1RjZcdTUzRUFcdTYzMDlcdThGRDBcdTg4NENcdTcyQjZcdTYwMDFcdTVCRjlcdThEMjZcdTMwMDJcclxuICAgKiBAcGFyYW0gcnVubmluZyBcdTVGNTNcdTUyNERcdTYzQTJcdTZENEJcdTUyMzBcdTc2ODQgU25vd0x1bWEgXHU4RkQwXHU4ODRDXHU3MkI2XHU2MDAxXHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICovXHJcbiAgcmVjb25jaWxlQXR0YWNoKHJ1bm5pbmc6IGJvb2xlYW4pOiBQcm9taXNlPHZvaWQ+XHJcbiAgLyoqIFx1OEZERVx1NEUwQVx1NEU0Qlx1NTQwRVx1NjgzOFx1NUJGOVx1NzY3Qlx1NUY1NVx1NzY4NFx1NTNGN1x1RkYxQVx1NEUwRFx1NjYyRlx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1NUMzMVx1NjRBNFx1OTUwMFx1OTBBM1x1NkIyMVx1NjNBNVx1NTE2NVx1MzAwMiAqL1xyXG4gIGNvbmZpcm1Mb2dpbih1aW46IHN0cmluZyk6IFByb21pc2U8Ym9vbGVhbj5cclxuICAvKiogXHU2NzAwXHU4RkQxXHU0RTAwXHU2QjIxXHU1REYyXHU3N0U1XHU3Njg0XHU2M0E3XHU1MjM2XHU1M0YwXHU3NjdCXHU1RjU1XHU3RUQzXHU4QkJBXHVGRjA4XHU1M0VBXHU4QkZCXHU3RjEzXHU1QjU4XHVGRjBDXHU0RTBEXHU0RjFBXHU4OUU2XHU1M0QxXHU3NjdCXHU1RjU1XHVGRjA5XHUzMDAyICovXHJcbiAgbG9naW5TdGF0ZSgpOiB7IG9rOiBib29sZWFuOyBtZXNzYWdlOiBzdHJpbmc7IGNvZGU6IHN0cmluZyB9XHJcbiAgLyoqIFx1NzNCMFx1NTcyOFx1NUI1OFx1NzY4NFx1NjNBN1x1NTIzNlx1NTNGMFx1NUJDNlx1NzgwMVx1RkYwOFx1OTc2Mlx1Njc3Rlx1MzAwQ1x1NjYzRVx1NzkzQVx1NUJDNlx1NzgwMVx1MzAwRFx1NzUyOFx1RkYwQ1x1NTNFQVx1NTcyOFx1NjcyQ1x1NjczQVx1OTc2Mlx1Njc3Rlx1OTFDQ1x1NzcwQlx1NUY5N1x1NTIzMFx1RkYwOVx1MzAwMiAqL1xyXG4gIHBhc3N3b3JkKCk6IHN0cmluZ1xyXG4gIC8qKiBcdTkxQ0RcdTdGNkVcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQzZcdTc4MDFcdUZGMUFcdTUwNUNcdTYzODkgU25vd0x1bWEgXHUyMTkyIFx1NTIyMFx1NjVFN1x1NTFFRFx1NjM2RSBcdTIxOTIgXHU3NTI4XHU2NUIwXHU1QkM2XHU3ODAxXHU5MUNEXHU1NDJGXHUzMDAyICovXHJcbiAgcmVzZXRQYXNzd29yZCgpOiBQcm9taXNlPFNub3dMdW1hUmVzdWx0PlxyXG4gIC8qKlxyXG4gICAqIFx1ODFFQVx1NjEwOFx1MzAwQ1x1NjNEMlx1NEVGNlx1OTE0RFx1N0Y2RVx1OTFDQ1x1NkNBMVx1NjcwOVx1NjNBN1x1NTIzNlx1NTNGMFx1NUJDNlx1NzgwMVx1MzAwMVx1NEY0NiBTbm93THVtYSBcdThGRDhcdTc1NTlcdTc3NDBcdTY1RTdcdTUxRURcdTYzNkVcdTMwMERcdUZGMUFcclxuICAgKiBcdTY1RTdcdTVCQzZcdTc4MDFcdTVERjJcdTY1RTBcdTRFQ0VcdTVGOTdcdTc3RTVcdUZGMENcdTUzRUFcdTgwRkRcdTUyMjBcdTYzODlcdTY1RTdcdTUxRURcdTYzNkVcdTVFNzZcdTc1MUZcdTYyMTBcdTY1QjBcdTVCQzZcdTc4MDFcdUZGMDhcdTZCNjNcdTU3MjhcdThGRDBcdTg4NENcdTY1RjZcdTRGMUFcdTUxNDhcdTUwNUNcdTYzODlcdTVCODNcdUZGMDlcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY2MkZcdTU0MjZcdTUwNUFcdTRFODZcdTgxRUFcdTYxMDhcdUZGMDh0cnVlIFx1ODg2OFx1NzkzQVx1NjVFN1x1NTFFRFx1NjM2RVx1NURGMlx1NTIyMFx1MzAwMVx1NjVCMFx1NUJDNlx1NzgwMVx1NURGMlx1NEZERFx1NUI1OFx1RkYwQ1x1OTFDRFx1NTQyRiBTbm93THVtYSBcdTU0MEVcdTc1MUZcdTY1NDhcdUZGMDlcdTMwMDJcclxuICAgKi9cclxuICBoZWFsTWlzc2luZ1Bhc3N3b3JkKCk6IFByb21pc2U8Ym9vbGVhbj5cclxuICAvKiogXHU2RTA1XHU3QTdBXHU2NzJDXHU2QjIxXHU0RjFBXHU4QkREXHU3Njg0XHU3RjEzXHU1QjU4XHVGRjA4XHU2M0E1XHU1MTY1XHU3RUQzXHU4QkJBIC8gXHU2NjM1XHU3OUYwIC8gXHU2M0E3XHU1MjM2XHU1M0YwIHRva2VuXHVGRjA5XHVGRjBDXHU0RTBEXHU1MkE4XHU2QjYzXHU1NzI4XHU4RkQwXHU4ODRDXHU3Njg0XHU4RkRCXHU3QTBCXHUzMDAyICovXHJcbiAgcmVzZXQoKTogdm9pZFxyXG4gIC8qKiBcdTYzRDJcdTRFRjZcdTUzNzhcdThGN0RcdTY1RjZcdThDMDNcdTc1MjhcdUZGMUFcdTUzRUFcdTUxNzNcdTYzODlcdTgxRUFcdTVERjFcdTU0MkZcdTUyQThcdTc2ODRcdTkwQTNcdTRFMkFcdThGREJcdTdBMEJcdTMwMDIgKi9cclxuICBkaXNwb3NlKCk6IHZvaWRcclxuICAvKiogXHU2M0QyXHU0RUY2XHU1NDJGXHU1MkE4XHU3Njg0XHU5MEEzXHU0RTJBIFNub3dMdW1hIFx1OEZEQlx1N0EwQlx1RkYwOFx1OTc2Mlx1Njc3Rlx1NjM2RVx1NkI2NFx1NTFCM1x1NUI5QVx1ODk4MVx1NEUwRFx1ODk4MVx1NjYzRVx1NzkzQVx1MzAwQ1x1NTA1Q1x1NkI2Mlx1MzAwRFx1RkYwOVx1MzAwMiAqL1xyXG4gIHJlYWRvbmx5IG93bnNQcm9jZXNzOiBib29sZWFuXHJcbiAgLyoqIFx1NjcwMFx1OEZEMVx1NEUwMFx1NkIyMVx1NjNBNVx1NTE2NVx1NzY4NFx1N0VEM1x1OEJCQVx1MzAwMiAqL1xyXG4gIHJlYWRvbmx5IGxhc3RBdHRhY2g6IEF0dGFjaFJlc3VsdFxyXG4gIC8qKiBcdTY3MDBcdThGRDFcdTRFMDBcdTZCMjFcdTRFQ0VcdThGREJcdTdBMEJcdTUyMTdcdTg4NjhcdTkxQ0NcdThCQTRcdTUyMzBcdTc2ODRcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTY2MzVcdTc5RjBcdUZGMDhcdThGRDhcdTZDQTFcdThCQTRcdTUyMzBcdTVDMzFcdTY2MkZcdTdBN0FcdTRFMzJcdUZGMDlcdTMwMDIgKi9cclxuICByZWFkb25seSBib3ROaWNrbmFtZTogc3RyaW5nXHJcbiAgLyoqIFx1NjNBN1x1NTIzNlx1NTNGMFx1NTczMFx1NTc0MFx1RkYwOFx1OTc2Mlx1Njc3Rlx1MzAwQ1x1NjI1M1x1NUYwMFx1NjNBN1x1NTIzNlx1NTNGMFx1MzAwRFx1NzUyOFx1RkYwOVx1MzAwMiAqL1xyXG4gIHJlYWRvbmx5IHdlYnVpVXJsOiBzdHJpbmdcclxufVxyXG5cclxuLyoqIFx1N0I0OVx1NjNBN1x1NTIzNlx1NTNGMFx1OEQ3N1x1Njc2NVx1NzY4NFx1NjcwMFx1OTU3Rlx1NjVGNlx1OTVGNFx1NEUwRVx1OEY2RVx1OEJFMlx1OTVGNFx1OTY5NFx1RkYwOFx1NkJFQlx1NzlEMlx1RkYwOVx1MzAwMiAqL1xyXG5jb25zdCBTVEFSVF9USU1FT1VUID0gMjAwMDBcclxuY29uc3QgU1RBUlRfSU5URVJWQUwgPSA1MDBcclxuXHJcbi8qKiBcdTYzQTVcdTUxNjVcdTcyQjZcdTYwMDFcdTVCRjlcdThEMjZcdUZGMUFcdThGREJcdTdBMEJcdTUyMTdcdTg4NjhcdTY4MzhcdTVCRjlcdTc2ODRcdTY3MDBcdTVDMEZcdTk1RjRcdTk2OTRcdUZGMDgvc3RhdHVzIFx1NEUyNFx1NzlEMlx1NEUwMFx1OEY2RVx1RkYwQ1x1NTIyQlx1NkJDRlx1OEY2RVx1OTBGRFx1NjI1M1x1NjI3MFx1NjNBN1x1NTIzNlx1NTNGMFx1RkYwOVx1MzAwMiAqL1xyXG5jb25zdCBSRUNPTkNJTEVfSU5URVJWQUwgPSA1MDAwXHJcbi8qKiBcdTYzQTVcdTUxNjVcdTcyQjZcdTYwMDFcdTVCRjlcdThEMjZcdUZGMUFcdTUyMUFcdTYzQTVcdTUxNjVcdTYyMTBcdTUyOUZcdTc2ODRcdTVCQkRcdTk2NTBcdTY3MUZcdUZGMDhcdTZCRUJcdTc5RDJcdUZGMDlcdUZGMENob29rIFx1OEZERVx1NjNBNVx1OEZEOFx1NkNBMVx1NUVGQVx1NTk3RFx1NzY4NFx1OEZEOVx1NTFFMFx1NzlEMlx1NTE4NVx1NTNFQVx1ODg2NVx1NEUwRFx1NEY1Q1x1NUU5Rlx1MzAwMiAqL1xyXG5jb25zdCBSRUNPTkNJTEVfR1JBQ0UgPSAxNTAwMFxyXG5cclxuLyoqIFx1OEY2Q1x1NTNEMSBTbm93THVtYSBcdThGOTNcdTUxRkFcdTY1RjZcdTRGRERcdTc1NTlcdTc2ODRcdTg4NENcdUZGMUFcdTU0NEFcdThCNjYvXHU5NTE5XHU4QkVGXHUzMDAxXHU2M0E1XHU1MTY1XHU2RDQxXHU3QTBCXHVGRjA4SG9va1x1RkYwOVx1MzAwMU9uZUJvdCBcdTcyQjZcdTYwMDFcdTRFMEVcdTU0MkZcdTUyQThcdTY4MDdcdThCQjBcdTMwMDIgKi9cclxuY29uc3QgUkVMQVlfS0VFUCA9IC9cXGIoPzpXQVJOfEVSUk9SfEZBVEFMKVxcYnxcXFtIb29rXFxdfFxcW09uZUJvdFsuXFxdXXxTbm93THVtYSBzdGFydGluZy9cclxuLyoqIFx1N0ZBNFx1NjIxMFx1NTQ1OFx1OTg4NFx1NzBFRFx1NTNFQVx1NTcyOFx1NTkzMVx1OEQyNVx1NjVGNlx1NEZERFx1NzU1OVx1RkYxQWZhaWxlZD0wIFx1NjYyRlx1NEY4Qlx1ODg0Q1x1N0VERlx1OEJBMVx1RkYwQ1x1NkNBMVx1NjcwOVx1NjM5Mlx1OTY5Q1x1NEVGN1x1NTAzQ1x1MzAwMiAqL1xyXG5jb25zdCBSRUxBWV9XQVJNVVBfRkFJTEVEID0gL21lbWJlciB3YXJtdXAgY29tcGxldGVkLipmYWlsZWQ9WzEtOV0vXHJcblxyXG4vKipcclxuICogXHU3QjQ5XHU0RTAwXHU0RTBCXHUzMDAyXHJcbiAqIEBwYXJhbSBtcyBcdTZCRUJcdTc5RDJcdTMwMDJcclxuICogQHJldHVybnMgXHU1MjMwXHU3MEI5XHU1NDBFIHJlc29sdmVcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIHNsZWVwKG1zOiBudW1iZXIpOiBQcm9taXNlPHZvaWQ+IHtcclxuICByZXR1cm4gbmV3IFByb21pc2UoKHJlc29sdmUpID0+IHtcclxuICAgIHNldFRpbWVvdXQocmVzb2x2ZSwgbXMpXHJcbiAgfSlcclxufVxyXG5cclxuLyoqXHJcbiAqIFNub3dMdW1hIFx1NjNBN1x1NTIzNlx1NTNGMFx1NUJDNlx1NzgwMVx1NzY4NFx1NUYzQVx1NUVBNlx1ODk4MVx1NkM0Mlx1RkYwOFx1NTQ4Q1x1NUI4M1x1ODFFQVx1NURGMVx1NzY4NFx1ODlDNFx1NTIxOVx1NEUwMFx1ODFGNFx1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gcHcgXHU1Rjg1XHU2OEMwXHU2N0U1XHU3Njg0XHU1QkM2XHU3ODAxXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NkNBMVx1NkVFMVx1OERCM1x1NzY4NFx1OTBBM1x1NTFFMFx1Njc2MVx1RkYxQlx1N0E3QVx1NjU3MFx1N0VDNCA9IFx1NTQwOFx1NjgzQ1x1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIHBhc3N3b3JkUHJvYmxlbXMocHc6IHN0cmluZyk6IHN0cmluZ1tdIHtcclxuICBjb25zdCB0ZXh0ID0gU3RyaW5nKHB3IHx8ICcnKVxyXG4gIGNvbnN0IHJ1bGVzOiBBcnJheTxbYm9vbGVhbiwgc3RyaW5nXT4gPSBbXHJcbiAgICBbdGV4dC5sZW5ndGggPj0gMTAsICdcdTgxRjNcdTVDMTEgMTAgXHU0RjREJ10sXHJcbiAgICBbL1thLXpdLy50ZXN0KHRleHQpLCAnXHU4OTgxXHU2NzA5XHU1QzBGXHU1MTk5XHU1QjU3XHU2QkNEJ10sXHJcbiAgICBbL1tBLVpdLy50ZXN0KHRleHQpLCAnXHU4OTgxXHU2NzA5XHU1OTI3XHU1MTk5XHU1QjU3XHU2QkNEJ10sXHJcbiAgICBbL1teQS1aYS16MC05XFxzXS8udGVzdCh0ZXh0KSwgJ1x1ODk4MVx1NjcwOVx1N0IyNlx1NTNGN1x1RkYwOFx1NkJENFx1NTk4MiAhIEAgI1x1RkYwOSddLFxyXG4gICAgWyEvXFxzLy50ZXN0KHRleHQpLCAnXHU0RTBEXHU4MEZEXHU2NzA5XHU3QTdBXHU2ODNDJ10sXHJcbiAgXVxyXG4gIHJldHVybiBydWxlcy5maWx0ZXIoKFtva10pID0+ICFvaykubWFwKChbLCB3aHldKSA9PiB3aHkpXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTc1MUZcdTYyMTBcdTZFRTFcdThEQjMgU25vd0x1bWEgXHU4OUM0XHU1MjE5XHU3Njg0XHU1RjNBXHU1QkM2XHU3ODAxXHVGRjFBXHUyMjY1MTAgXHU0RjREXHUzMDAxXHU2NzA5XHU1OTI3XHU1QzBGXHU1MTk5XHU1NDhDXHU3QjI2XHU1M0Y3XHUzMDAxXHU2NUUwXHU3QTdBXHU2ODNDXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NUJDNlx1NzgwMVx1RkYwOFx1NEUwRFx1ODk4MVx1NTE5OVx1OEZEQlx1NjVFNVx1NUZEN1x1RkYwOVx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIGdlbmVyYXRlUGFzc3dvcmQoKTogc3RyaW5nIHtcclxuICBjb25zdCBib2R5ID0gcmFuZG9tQnl0ZXMoMTgpLnRvU3RyaW5nKCdiYXNlNjR1cmwnKS5yZXBsYWNlKC9bLV9dL2csICcnKVxyXG4gIHJldHVybiBgQWIke2JvZHkuc2xpY2UoMCwgMTYpfSM5IWBcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NTNFQVx1NjMxMVx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1NjI0MFx1NTcyOFx1NzY4NFx1OTBBM1x1NEUyQSBRUSBcdThGREJcdTdBMEJcdTMwMDJcdThCQzZcdTUyMkJcdTRFMERcdTUxRkFcdTY3NjVcdTVDMzFcdThGRDRcdTU2REUgbnVsbFx1RkYwOFx1NUI4MVx1NTNFRlx1NEUwRFx1NjNBNVx1NTE2NVx1RkYwOVx1MzAwMlxyXG4gKlxyXG4gKiBcdThCQTRcdTRFMERcdTUxRkFcdTUzRjdcdTc2ODRcdThGREJcdTdBMEJcdTRFMERcdTYzQTVcdTUxNjVcdUZGMUFRUSBcdTkwMDBcdTUxRkFcdTc2N0JcdTVGNTVcdTU0MEVcdThGREJcdTdBMEJcdThGRDhcdTU3MjhcdUZGMENcdTRGNDYgU25vd0x1bWEgXHU4QkE0XHU0RTBEXHU1MUZBXHU1QjgzXHU3NjdCXHU1RjU1XHU3Njg0XHU2NjJGXHU1NEVBXHU0RTJBXHU1M0Y3XHVGRjBDXHJcbiAqIFx1NjNBNVx1OEZEQlx1NTNCQlx1NTNFQVx1NEYxQVx1NUY5N1x1NTIzMFx1NEUwMFx1NEUyQVx1OEZERVx1NEUwRFx1NEUwQVx1NzY4NCBob29rXHVGRjBDXHU4RkQ4XHU0RjFBXHU2MjhBXHUzMDBDXHU2Q0ExXHU2M0E1XHU0RTBBXHUzMDBEXHU5NTE5XHU2MkE1XHU2MjEwXHUzMDBDXHU1REYyXHU2M0E1XHU1MTY1XHUzMDBEXHUzMDAyXHJcbiAqIFx1NURGMlx1N0VDRlx1OEJBNFx1NTFGQVx1NjYyRlx1NTIyQlx1NzY4NFx1NTNGN1x1NzY4NFx1OEZEQlx1N0EwQlx1NkMzOFx1OEZEQ1x1NEUwRFx1NzhCMFx1MzAwMlxyXG4gKiBAcGFyYW0gbGlzdCBcdTYzQTdcdTUyMzZcdTUzRjBcdTdFRDlcdTc2ODRcdThGREJcdTdBMEJcdTUyMTdcdTg4NjhcdTMwMDJcclxuICogQHBhcmFtIGJvdFVpbiBcdTY3M0FcdTU2NjhcdTRFQkEgUVEgXHU1M0Y3XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1OTAwOVx1NEUyRFx1NzY4NFx1OEZEQlx1N0EwQlx1NEUwRVx1OEJGNFx1NjYwRVx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIHBpY2tCb3RQcm9jZXNzKGxpc3Q6IHJlYWRvbmx5IFNub3dMdW1hUHJvY2Vzc1tdLCBib3RVaW46IHN0cmluZyk6IEJvdFByb2Nlc3NQaWNrIHtcclxuICBjb25zdCBib3QgPSBTdHJpbmcoYm90VWluIHx8ICcnKS50cmltKClcclxuICBjb25zdCBhbGwgPSBbLi4ubGlzdF1cclxuICBjb25zdCBtaW5lID0gYWxsLmZpbHRlcigoaXRlbSkgPT4gaXRlbS51aW4gPT09IGJvdClcclxuICBpZiAobWluZS5sZW5ndGggPiAxKSByZXR1cm4geyBwcm9jOiBudWxsLCByZWFzb246ICdcdTY3MDlcdTU5MUFcdTRFMkFcdThGREJcdTdBMEJcdTU4RjBcdTc5RjBcdTY2MkZcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdUZGMENcdTRFM0FcdTVCODlcdTUxNjhcdThENzdcdTg5QzFcdTRFMERcdTYzQTVcdTUxNjUnIH1cclxuICBjb25zdCBvbmx5ID0gbWluZVswXVxyXG4gIGlmIChvbmx5KSByZXR1cm4geyBwcm9jOiBvbmx5LCByZWFzb246ICcnIH1cclxuICBjb25zdCB1bmtub3duID0gYWxsLmZpbHRlcigoaXRlbSkgPT4gIWl0ZW0udWluKVxyXG4gIGlmICh1bmtub3duLmxlbmd0aCA+IDEpIHtcclxuICAgIHJldHVybiB7XHJcbiAgICAgIHByb2M6IG51bGwsXHJcbiAgICAgIHJlYXNvbjpcclxuICAgICAgICAnU25vd0x1bWEgXHU4QkE0XHU0RTBEXHU1MUZBXHU4RkQ5XHU1MUUwXHU0RTJBIFFRIFx1OEZEQlx1N0EwQlx1NzY3Qlx1NUY1NVx1NzY4NFx1NjYyRlx1NTRFQVx1NEUyQVx1NTNGN1x1RkYwQ1x1NEUzQVx1NUI4OVx1NTE2OFx1OEQ3N1x1ODlDMVx1NEUwRFx1NjNBNVx1NTE2NVx1MzAwMlx1NTNFQVx1NUYwMFx1Nzc0MFx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1OTBBM1x1NEUyQSBRUSBcdTUxOERcdTcwQjlcdTRFMDBcdTZCMjFcdTMwMENcdTYzQTVcdTUxNjVcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTMwMEQnLFxyXG4gICAgfVxyXG4gIH1cclxuICBjb25zdCBsb25lID0gdW5rbm93blswXVxyXG4gIGlmIChsb25lKSB7XHJcbiAgICByZXR1cm4ge1xyXG4gICAgICBwcm9jOiBudWxsLFxyXG4gICAgICByZWFzb246IGAke2xvbmUucGlkfSBcdThGREJcdTdBMEJcdTc2ODQgUVEgXHU2NzJBXHU3NjdCXHU1RjU1XHVGRjBDXHU4QkY3XHU1MTQ4XHU3NjdCXHU1RjU1ICR7Ym90fSBcdTc2ODQgUVEgXHU1QkEyXHU2MjM3XHU3QUVGYCxcclxuICAgIH1cclxuICB9XHJcbiAgcmV0dXJuIHsgcHJvYzogbnVsbCwgcmVhc29uOiBgXHU4QkY3XHU2MjUzXHU1RjAwICR7Ym90fSBcdTc2ODQgUVEgXHU1QkEyXHU2MjM3XHU3QUVGYCB9XHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTYyOEFcdTMwMENcdThCRkIgUVEgXHU4RkRCXHU3QTBCXHU1MjE3XHU4ODY4XHU1OTMxXHU4RDI1XHUzMDBEXHU3Njg0XHU5NTE5XHU4QkVGXHU3RkZCXHU2MjEwXHU0RTNCXHU0RUJBXHU4MEZEXHU2NENEXHU0RjVDXHU3Njg0XHU4QkREXHVGRjFBXHJcbiAqIFx1NUJDNlx1NzgwMVx1NUJGOVx1NEUwRFx1NEUwQVx1RkYwOHVuYXV0aG9yaXplZFx1RkYwOVx1NjVGNlx1RkYwQ1x1NUYxNVx1NUJGQ1x1NEUzQlx1NEVCQVx1NTNCQlx1OTc2Mlx1Njc3Rlx1NzBCOVx1MzAwQ1x1OTFDRFx1N0Y2RVx1NjNBN1x1NTIzNlx1NTNGMFx1NUJDNlx1NzgwMVx1MzAwRFx1RkYwQ1x1ODAwQ1x1NEUwRFx1NjYyRlx1NTNFQVx1NzUyOVx1NEUwMFx1NTNFNVx1MzAwQ1x1NUJDNlx1NzgwMVx1OTUxOVx1OEJFRlx1MzAwRFx1MzAwMlxyXG4gKiBAcGFyYW0gZXJyb3IgXHU2MzU1XHU4M0I3XHU1MjMwXHU3Njg0XHU5NTE5XHU4QkVGXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1N0VEOVx1NEUzQlx1NEVCQVx1NzcwQlx1NzY4NFx1OEJGNFx1NjYwRVx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIGRlc2NyaWJlUHJvY2Vzc0xpc3RFcnJvcihlcnJvcjogdW5rbm93bik6IHN0cmluZyB7XHJcbiAgY29uc3QgbWVzc2FnZSA9IChlcnJvciBhcyBFcnJvcikubWVzc2FnZVxyXG4gIGlmIChlcnJvciBpbnN0YW5jZW9mIFNub3dMdW1hV2ViVWlFcnJvciAmJiBlcnJvci5jb2RlID09PSAndW5hdXRob3JpemVkJykge1xyXG4gICAgcmV0dXJuIGAke21lc3NhZ2V9XHVGRjFBXHU2M0QyXHU0RUY2XHU0RkREXHU1QjU4XHU3Njg0XHU1QkM2XHU3ODAxXHU1NDhDXHU1RjUzXHU1MjREXHU1NDJGXHU1MkE4XHU3Njg0IFNub3dMdW1hIFx1NzY4NFx1NUJDNlx1NzgwMVx1NEUwRFx1NEUwMFx1ODFGNFx1RkYwQ1x1OEJGN1x1NzBCOVx1NTFGQlx1MzAwQ1x1OTFDRFx1N0Y2RVx1NUJDNlx1NzgwMVx1MzAwRGBcclxuICB9XHJcbiAgcmV0dXJuIG1lc3NhZ2VcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NTIxQlx1NUVGQSBTbm93THVtYSBcdTdCQTFcdTc0MDZcdTU2NjhcdTMwMDJcclxuICogQHBhcmFtIG9wdGlvbnMgXHU4OUMxIFNub3dMdW1hTWFuYWdlck9wdGlvbnNcdTMwMDJcclxuICogQHJldHVybnMgXHU3QkExXHU3NDA2XHU1NjY4XHU1QjlFXHU0RjhCXHVGRjA4XHU4RkRCXHU3QTBCXHU1M0U1XHU2N0M0XHU1NDhDXHU2M0E3XHU1MjM2XHU1M0YwIHRva2VuIFx1OTBGRFx1NUMwMVx1ODhDNVx1NTcyOFx1OTVFRFx1NTMwNVx1OTFDQ1x1RkYwOVx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIGNyZWF0ZVNub3dMdW1hTWFuYWdlcihvcHRpb25zOiBTbm93THVtYU1hbmFnZXJPcHRpb25zKTogU25vd0x1bWFNYW5hZ2VyIHtcclxuICBjb25zdCB7IGRpciwgcG9ydCwgYm90UVEsIGVuZHBvaW50LCBsb2cgfSA9IG9wdGlvbnNcclxuICBjb25zdCB3ZWJ1aTogU25vd0x1bWFXZWJVaSA9IGNyZWF0ZVNub3dMdW1hV2ViVWkoeyBwb3J0LCBwYXNzd29yZDogb3B0aW9ucy5wYXNzd29yZCB9KVxyXG4gIC8qKiBcdTYzRDJcdTRFRjZcdTgxRUFcdTVERjFcdTU0MkZcdTUyQThcdTc2ODRcdThGREJcdTdBMEJcdUZGMUJudWxsID0gXHU0RTBEXHU2NjJGXHU2MjExXHU0RUVDXHU1NDJGXHU1MkE4XHU3Njg0XHVGRjBDXHU2MjE2XHU4MDA1XHU1REYyXHU3RUNGXHU5MDAwXHU1MUZBXHU0RTg2XHUzMDAyICovXHJcbiAgbGV0IGNoaWxkOiBDaGlsZFByb2Nlc3MgfCBudWxsID0gbnVsbFxyXG4gIC8qKiBcdTZCNjNcdTU3MjhcdTU0MkZcdTUyQThcdTRFMkRcdTc2ODRcdTkwQTNcdTRFMDBcdTZCMjFcdThDMDNcdTc1MjhcdUZGMDhcdThGREVcdTcwQjlcdTYzMDlcdTk0QUVcdTY1RjZcdTU5MERcdTc1MjhcdTVCODNcdUZGMENcdTRFMERcdTkxQ0RcdTU5MEQgc3Bhd25cdUZGMDlcdTMwMDIgKi9cclxuICBsZXQgcGVuZGluZzogUHJvbWlzZTxTbm93THVtYVJlc3VsdD4gfCBudWxsID0gbnVsbFxyXG4gIC8qKiBcdTY3MDBcdThGRDFcdTRFMDBcdTZCMjFcdTYzQTVcdTUxNjVcdTc2ODRcdTdFRDNcdThCQkFcdTMwMDIgKi9cclxuICBsZXQgbGFzdEF0dGFjaDogQXR0YWNoUmVzdWx0ID0geyBhdDogMCwgb2s6IGZhbHNlLCBtZXNzYWdlOiAnJyB9XHJcbiAgLyoqIFx1OEJBNFx1NEUwRFx1NTFGQVx1NTNGN1x1MzAwMVx1OTc2MFx1NEU4Qlx1NTQwRVx1NjgzOFx1NUJGOVx1NjI0RFx1NjNBNVx1NTE2NVx1NzY4NFx1OEZEQlx1N0EwQlx1RkYwOFx1NUY1M1x1NTI0RFx1NjNBNVx1NTE2NVx1NkQ0MVx1N0EwQlx1NEUwRFx1NEYxQVx1NEVBN1x1NzUxRlx1RkYwQ1x1NzU1OVx1N0VEOSBPbmVCb3QgXHU4RkRFXHU2M0E1XHU1QzQyXHU2M0E1XHU0RTBBXHU1NDBFXHU3Njg0XHU2ODM4XHU1QkY5XHVGRjA5XHUzMDAyICovXHJcbiAgbGV0IHBlbmRpbmdWZXJpZnk6IG51bWJlciB8IG51bGwgPSBudWxsXHJcbiAgLyoqIFx1NjcyQ1x1NkIyMVx1NzUzMVx1NjIxMVx1NEVFQ1x1NjNBNVx1NTE2NVx1NzY4NFx1OTBBM1x1NEUyQVx1OEZEQlx1N0EwQlx1NTNGN1x1RkYwOFx1NTIwN1x1NjM2Mlx1NTJBOVx1NzQwNlx1NTNGN1x1MzAwMVx1NjRBNFx1OTUwMFx1NjNBNVx1NTE2NVx1NjVGNlx1NzUyOFx1RkYwOVx1MzAwMiAqL1xyXG4gIGxldCBsYXN0SW5qZWN0ZWRQaWQ6IG51bWJlciB8IG51bGwgPSBudWxsXHJcbiAgLyoqIFx1N0YxM1x1NUI1OFx1OTFDQ1x1NzY4NFx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1NjYzNVx1NzlGMFx1RkYwOC9zdGF0dXMgXHU2NjJGXHU1NDBDXHU2QjY1XHU2MkZDXHU3Njg0XHVGRjBDXHU1M0VBXHU4MEZEXHU4QkZCXHU3RjEzXHU1QjU4XHVGRjA5XHUzMDAyICovXHJcbiAgbGV0IGJvdE5pY2tuYW1lID0gJydcclxuICAvKiogXHU4RkQ5XHU0RTJBXHU2NjM1XHU3OUYwXHU1QkY5XHU1RTk0XHU3Njg0XHU2NjJGXHU1NEVBXHU0RTJBXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHVGRjFCXHU2MzYyXHU0RTg2XHU1M0Y3XHU1QzMxXHU0RjVDXHU1RTlGXHU2NUU3XHU2NjM1XHU3OUYwXHUzMDAyICovXHJcbiAgbGV0IGJvdE5pY2tuYW1lRm9yID0gJydcclxuICAvKiogXHU0RTBBXHU0RTAwXHU2QjIxXHU2ODM4XHU1QkY5XHU4RkRCXHU3QTBCXHU1MjE3XHU4ODY4XHU3Njg0XHU2NUY2XHU5NUY0XHVGRjA4XHU1QkY5XHU4RDI2XHU4MjgyXHU2RDQxXHU3NTI4XHVGRjA5XHUzMDAyICovXHJcbiAgbGV0IGxhc3RSZWNvbmNpbGVBdCA9IDBcclxuXHJcbiAgLyoqXHJcbiAgICogXHU0RUNFXHU4RkRCXHU3QTBCXHU1MjE3XHU4ODY4XHU5MUNDXHU4QkE0XHU0RTAwXHU5MDREXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU3Njg0XHU2NjM1XHU3OUYwXHVGRjBDXHU1MTk5XHU4RkRCXHU3RjEzXHU1QjU4XHUzMDAyXHJcbiAgICogQHBhcmFtIGxpc3QgU25vd0x1bWEgXHU3NzBCXHU1MjMwXHU3Njg0IFFRIFx1OEZEQlx1N0EwQlx1NTIxN1x1ODg2OFx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIHJlbWVtYmVyQm90Tmlja25hbWUobGlzdDogU25vd0x1bWFQcm9jZXNzW10pOiB2b2lkIHtcclxuICAgIGNvbnN0IGJvdCA9IGJvdFFRKClcclxuICAgIGlmIChib3ROaWNrbmFtZUZvciAhPT0gYm90KSB7XHJcbiAgICAgIGJvdE5pY2tuYW1lID0gJydcclxuICAgICAgYm90Tmlja25hbWVGb3IgPSBib3RcclxuICAgIH1cclxuICAgIGNvbnN0IGZvdW5kID0gbGlzdC5maW5kKChpdGVtKSA9PiBpdGVtLnVpbiA9PT0gYm90ICYmIGl0ZW0ubmlja25hbWUpXHJcbiAgICBpZiAoZm91bmQpIGJvdE5pY2tuYW1lID0gZm91bmQubmlja25hbWVcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NjNEMlx1NEVGNlx1NTQyRlx1NTJBOFx1NzY4NFx1OTBBM1x1NEUyQVx1OEZEQlx1N0EwQlx1OEZEOFx1NkQzQlx1Nzc0MFx1NTQxN1x1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1OEZEQlx1N0EwQlx1NUI1OFx1NTcyOFx1NEUxNFx1NkNBMVx1OTAwMFx1NTFGQVx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIGFsaXZlKCk6IGJvb2xlYW4ge1xyXG4gICAgcmV0dXJuIEJvb2xlYW4oY2hpbGQgJiYgY2hpbGQuZXhpdENvZGUgPT09IG51bGwgJiYgIWNoaWxkLmtpbGxlZClcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1N0Y1MVx1NTE3M1x1N0FFRlx1NTNFMy9cdTYzQTVcdTUzRTNcdTY3MDlcdTZDQTFcdTY3MDlcdTU0Q0RcdTVFOTRcdUZGMDhcdTgwRkRcdTU0Q0RcdTVFOTQgPSBcdTVERjJcdTdFQ0ZcdTY3MDlcdTVCOUVcdTRGOEJcdTU3MjhcdThERDFcdUZGMENcdTUyMkJcdThENzdcdTdCMkNcdTRFOENcdTRFMkFcdUZGMDlcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY2MkZcdTU0MjZcdTVERjJcdTU3MjhcdThGRDBcdTg4NENcdTMwMDJcclxuICAgKi9cclxuICBhc3luYyBmdW5jdGlvbiBwcm9iZUxpc3RlbmluZygpOiBQcm9taXNlPGJvb2xlYW4+IHtcclxuICAgIGlmIChhd2FpdCBnYXRld2F5SGVhbHRoeShlbmRwb2ludCgpKSkgcmV0dXJuIHRydWVcclxuICAgIGNvbnN0IHRhcmdldCA9IGVuZHBvaW50SG9zdFBvcnQoZW5kcG9pbnQoKS5odHRwVXJsKSA/PyBlbmRwb2ludEhvc3RQb3J0KGVuZHBvaW50KCkud3NVcmwpXHJcbiAgICByZXR1cm4gdGFyZ2V0ID8gcG9ydE9wZW4odGFyZ2V0KSA6IGZhbHNlXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTYyN0VcdTUxRkFcdTUzNjBcdTc3NDBcdTYzQTdcdTUyMzZcdTUzRjBcdTdBRUZcdTUzRTNcdTMwMDFcdTRFMTRcdTc4NkVcdTVCOUVcdTY2MkZcdTkxNERcdTdGNkVcdTc2RUVcdTVGNTVcdTkxQ0NcdTkwQTNcdTRFRkQgU25vd0x1bWEgXHU3Njg0XHU4RkRCXHU3QTBCXHVGRjA4XHU5MUNEXHU3RjZFXHU1QkM2XHU3ODAxXHU2NUY2XHU4OTgxXHU1MTQ4XHU1MDVDXHU2Mzg5XHU1QjgzXHVGRjA5XHUzMDAyXHJcbiAgICogXHU1M0VBXHU4QkE0XHU4REVGXHU1Rjg0XHU1NzI4IFNub3dMdW1hIFx1NzZFRVx1NUY1NVx1NEUwQlx1NzY4NFx1OEZEQlx1N0EwQlx1RkYxQVx1NTIyQlx1NzY4NFx1N0EwQlx1NUU4Rlx1NTM2MFx1Nzc0MFx1OEZEOVx1NEUyQVx1N0FFRlx1NTNFM1x1NUMzMVx1NEUwRFx1NTJBOFx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1OEZEQlx1N0EwQlx1NTNGN1x1RkYxQlx1NjI3RVx1NEUwRFx1NTIzMFx1N0VEOSAwXHUzMDAyXHJcbiAgICovXHJcbiAgYXN5bmMgZnVuY3Rpb24gZmluZFJ1bm5pbmdQaWQoKTogUHJvbWlzZTxudW1iZXI+IHtcclxuICAgIGNvbnN0IGluc3QgPSBkZXRlY3RJbnN0YWxsKGRpcigpKVxyXG4gICAgaWYgKCFpbnN0Lmluc3RhbGxlZCkgcmV0dXJuIDBcclxuICAgIGNvbnN0IG91dCA9IGF3YWl0IG5ldyBQcm9taXNlPHN0cmluZz4oKHJlc29sdmUpID0+IHtcclxuICAgICAgZXhlY0ZpbGUoJ25ldHN0YXQnLCBbJy1hbm8nLCAnLXAnLCAnVENQJ10sIHsgd2luZG93c0hpZGU6IHRydWUgfSwgKGVycm9yLCBzdGRvdXQpID0+XHJcbiAgICAgICAgcmVzb2x2ZShTdHJpbmcoc3Rkb3V0IHx8ICcnKSksXHJcbiAgICAgIClcclxuICAgIH0pXHJcbiAgICBjb25zdCBsaW5lID0gb3V0XHJcbiAgICAgIC5zcGxpdCgvXFxyP1xcbi8pXHJcbiAgICAgIC5maW5kKChpdGVtKSA9PiBuZXcgUmVnRXhwKGAxMjdcXFxcLjBcXFxcLjBcXFxcLjE6JHtwb3J0KCl9XFxcXHMrXFxcXFMrXFxcXHMrTElTVEVOSU5HYCkudGVzdChpdGVtKSlcclxuICAgIGNvbnN0IHBpZCA9IE51bWJlcihsaW5lID8gbGluZS50cmltKCkuc3BsaXQoL1xccysvKS5wb3AoKSA6IDApXHJcbiAgICBpZiAoIXBpZCkgcmV0dXJuIDBcclxuICAgIGNvbnN0IGV4ZVBhdGggPSBhd2FpdCBuZXcgUHJvbWlzZTxzdHJpbmc+KChyZXNvbHZlKSA9PiB7XHJcbiAgICAgIGV4ZWNGaWxlKFxyXG4gICAgICAgICdwb3dlcnNoZWxsLmV4ZScsXHJcbiAgICAgICAgWyctTm9Qcm9maWxlJywgJy1Ob25JbnRlcmFjdGl2ZScsICctQ29tbWFuZCcsIGAoR2V0LVByb2Nlc3MgLUlkICR7cGlkfSkuUGF0aGBdLFxyXG4gICAgICAgIHsgd2luZG93c0hpZGU6IHRydWUgfSxcclxuICAgICAgICAoZXJyb3IsIHN0ZG91dCkgPT4gcmVzb2x2ZShTdHJpbmcoc3Rkb3V0IHx8ICcnKS50cmltKCkpLFxyXG4gICAgICApXHJcbiAgICB9KVxyXG4gICAgcmV0dXJuIGV4ZVBhdGgudG9Mb3dlckNhc2UoKS5zdGFydHNXaXRoKGluc3QuZGlyLnRvTG93ZXJDYXNlKCkpID8gcGlkIDogMFxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU4MUVBXHU2MTA4XHUzMDBDXHU2M0QyXHU0RUY2XHU5MTREXHU3RjZFXHU5MUNDXHU2Q0ExXHU2NzA5XHU2M0E3XHU1MjM2XHU1M0YwXHU1QkM2XHU3ODAxXHUzMDAxXHU0RjQ2IFNub3dMdW1hIFx1OEZEOFx1NzU1OVx1Nzc0MFx1NjVFN1x1NTFFRFx1NjM2RVx1MzAwRFx1MzAwMlxyXG4gICAqIFx1NTE3OFx1NTc4Qlx1NTczQVx1NjY2Rlx1RkYxQVx1NjNEMlx1NEVGNlx1NjU3MFx1NjM2RVx1NzZFRVx1NUY1NVx1ODhBQlx1NkUwNVx1N0E3QSAvIFx1OTFDRFx1ODhDNVx1RkYwQ1x1NEY0NiBTbm93THVtYSBcdTZDQTFcdTkxQ0RcdTg4QzVcdUZGMENcdTVCODNcdTc2ODQgY29uZmlnL3dlYnVpLmpzb24gXHU4RkQ4XHU1NzI4XHUzMDAyXHJcbiAgICogXHU2NUU3XHU1QkM2XHU3ODAxXHU2Q0ExXHU1NzMwXHU2NUI5XHU2MjdFXHU1NkRFXHU2NzY1XHVGRjBDXHU1M0VBXHU4MEZEXHU1MDVDXHU2Mzg5XHU2QjYzXHU1NzI4XHU4RkQwXHU4ODRDXHU3Njg0XHU1QjlFXHU0RjhCXHUzMDAxXHU1MjIwXHU2Mzg5XHU1MUVEXHU2MzZFXHVGRjBDXHU1MThEXHU3NTFGXHU2MjEwXHU0RTAwXHU0RTJBXHU2NUIwXHU1QkM2XHU3ODAxXHU1QjU4XHU4RkRCXHU5MTREXHU3RjZFXHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NjJGXHU1NDI2XHU1MDVBXHU0RTg2XHU4MUVBXHU2MTA4XHUzMDAyXHJcbiAgICovXHJcbiAgYXN5bmMgZnVuY3Rpb24gaGVhbE1pc3NpbmdQYXNzd29yZCgpOiBQcm9taXNlPGJvb2xlYW4+IHtcclxuICAgIGlmIChvcHRpb25zLnBhc3N3b3JkKCkpIHJldHVybiBmYWxzZVxyXG4gICAgY29uc3QgaW5zdCA9IGRldGVjdEluc3RhbGwoZGlyKCkpXHJcbiAgICBpZiAoIWluc3QuaW5zdGFsbGVkKSByZXR1cm4gZmFsc2VcclxuICAgIGNvbnN0IGNyZWRlbnRpYWxGaWxlID0gam9pbihpbnN0LmRpciwgJ2NvbmZpZycsICd3ZWJ1aS5qc29uJylcclxuICAgIGlmICghZXhpc3RzU3luYyhjcmVkZW50aWFsRmlsZSkpIHJldHVybiBmYWxzZVxyXG4gICAgLy8gXHU1MUVEXHU2MzZFXHU1M0VBXHU1NzI4XHU1NDJGXHU1MkE4XHU2NUY2XHU4QkZCXHU1M0Q2XHVGRjFBXHU0RTBEXHU5MUNEXHU1NDJGXHU1QzMxXHU2MzYyXHU0RTBEXHU2Mzg5XHU1QkM2XHU3ODAxXHVGRjBDXHU2MjQwXHU0RUU1XHU1MTQ4XHU2MjhBXHU2QjYzXHU1NzI4XHU4RkQwXHU4ODRDXHU3Njg0XHU1QjlFXHU0RjhCXHU1MDVDXHU2Mzg5XHJcbiAgICBpZiAoY2hpbGQpIHtcclxuICAgICAgdHJ5IHtcclxuICAgICAgICBjaGlsZC5raWxsKClcclxuICAgICAgfSBjYXRjaCB7XHJcbiAgICAgICAgLy8gXHU1REYyXHU3RUNGXHU5MDAwXHU0RTg2XHJcbiAgICAgIH1cclxuICAgIH0gZWxzZSBpZiAoYXdhaXQgd2VidWkucnVubmluZygpKSB7XHJcbiAgICAgIGNvbnN0IHBpZCA9IGF3YWl0IGZpbmRSdW5uaW5nUGlkKClcclxuICAgICAgaWYgKCFwaWQpIHJldHVybiBmYWxzZSAvLyBcdTdBRUZcdTUzRTNcdTg4QUJcdTUyMkJcdTc2ODRcdTdBMEJcdTVFOEZcdTUzNjBcdTc3NDBcdUZGMENcdTUyMkJcdTRFNzFcdTUyQThcclxuICAgICAgdHJ5IHtcclxuICAgICAgICBwcm9jZXNzLmtpbGwocGlkKVxyXG4gICAgICB9IGNhdGNoIChlcnJvcikge1xyXG4gICAgICAgIGxvZy53YXJuKGBcdTgxRUFcdTYxMDhcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQzZcdTc4MDFcdTU5MzFcdThEMjVcdUZGMUFcdTUwNUNcdTRFMERcdTYzODkgU25vd0x1bWFcdUZGMDgkeyhlcnJvciBhcyBFcnJvcikubWVzc2FnZX1cdUZGMDlgKVxyXG4gICAgICAgIHJldHVybiBmYWxzZVxyXG4gICAgICB9XHJcbiAgICB9XHJcbiAgICBmb3IgKGxldCBpID0gMDsgaSA8IDIwICYmIChhd2FpdCB3ZWJ1aS5ydW5uaW5nKCkpOyBpICs9IDEpIGF3YWl0IHNsZWVwKDUwMClcclxuICAgIHRyeSB7XHJcbiAgICAgIHVubGlua1N5bmMoY3JlZGVudGlhbEZpbGUpXHJcbiAgICB9IGNhdGNoIHtcclxuICAgICAgLy8gXHU1MjIwXHU0RTBEXHU2Mzg5XHU1QzMxXHU3RUU3XHU3RUVEXHU3NTFGXHU2MjEwXHU1QkM2XHU3ODAxXHVGRjBDXHU0RTBCXHU2QjIxXHU1NDJGXHU1MkE4XHU1M0VGXHU4MEZEXHU0RUNEXHU3MTM2XHU3NjdCXHU1RjU1XHU0RTBEXHU0RTBBXHJcbiAgICB9XHJcbiAgICBvcHRpb25zLnNhdmVQYXNzd29yZChnZW5lcmF0ZVBhc3N3b3JkKCksIHRydWUpXHJcbiAgICB3ZWJ1aS5yZXNldFRva2VuKClcclxuICAgIGxvZy5pbmZvKCdcdTkxNERcdTdGNkVcdTkxQ0NcdTZDQTFcdTY3MDlcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQzZcdTc4MDFcdUZGMUFcdTVERjJcdTUyMjBcdTk2NjQgU25vd0x1bWEgXHU2NUU3XHU1MUVEXHU2MzZFXHU1RTc2XHU3NTFGXHU2MjEwXHU2NUIwXHU1QkM2XHU3ODAxXHVGRjBDXHU5MUNEXHU1NDJGIFNub3dMdW1hIFx1NTQwRVx1NzUxRlx1NjU0OCcpXHJcbiAgICByZXR1cm4gdHJ1ZVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU4QkIwXHU0RTAwXHU2NzYxXHU2M0E1XHU1MTY1XHU3RUQzXHU4QkJBXHUzMDAyXHJcbiAgICogQHBhcmFtIG9rIFx1NjIxMFx1NTI5Rlx1NEUwRVx1NTQyNlx1MzAwMlxyXG4gICAqIEBwYXJhbSBtZXNzYWdlIFx1OEJGNFx1NjYwRVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1N0VEM1x1OEJCQVx1RkYwOFx1NTQwQ1x1NjVGNlx1NTE5OVx1OEZEQiBsYXN0QXR0YWNoXHVGRjA5XHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gcmVjb3JkKG9rOiBib29sZWFuLCBtZXNzYWdlOiBzdHJpbmcpOiBBdHRhY2hSZXN1bHQge1xyXG4gICAgbGFzdEF0dGFjaCA9IHsgYXQ6IERhdGUubm93KCksIG9rLCBtZXNzYWdlIH1cclxuICAgIGlmIChvaykgbG9nLmluZm8obWVzc2FnZSlcclxuICAgIGVsc2UgbG9nLndhcm4obWVzc2FnZSlcclxuICAgIHJldHVybiBsYXN0QXR0YWNoXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTc3MUZcdTZCNjNcdTYyQzlcdThENzdcdThGREJcdTdBMEJcdUZGMUFcdTY4QzBcdTZENEJcdTc2RUVcdTVGNTUgXHUyMTkyIFx1OTA3Rlx1NUYwMFx1NURGMlx1NjcwOVx1NUI5RVx1NEY4QiBcdTIxOTIgc3Bhd24gXHUyMTkyIFx1N0I0OVx1NjNBN1x1NTIzNlx1NTNGMFx1NTZERVx1OEJERFx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NTQyRlx1NTJBOFx1N0VEM1x1Njc5Q1x1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIGxhdW5jaCgpOiBQcm9taXNlPFNub3dMdW1hUmVzdWx0PiB7XHJcbiAgICBjb25zdCBpbnN0ID0gZGV0ZWN0SW5zdGFsbChkaXIoKSlcclxuICAgIGlmICghaW5zdC5pbnN0YWxsZWQpIHtcclxuICAgICAgbG9nLndhcm4oYFx1NEUwRFx1ODBGRFx1NTQyRlx1NTJBOCBTbm93THVtYVx1RkYxQSR7aW5zdC5yZWFzb259YClcclxuICAgICAgcmV0dXJuIHsgb2s6IGZhbHNlLCBtZXNzYWdlOiBpbnN0LnJlYXNvbiB9XHJcbiAgICB9XHJcbiAgICAvLyBcdTYzRDJcdTRFRjZcdTY1NzBcdTYzNkVcdTg4QUJcdTZFMDVcdThGQzdcdTMwMDFTbm93THVtYSBcdThGRDhcdTc1NTlcdTc3NDBcdTY1RTdcdTUxRURcdTYzNkVcdUZGMUFcdTUxNDhcdTc1MjhcdTY1QjBcdTVCQzZcdTc4MDFcdTY2RkZcdTYzODlcdUZGMENcdTU0MjZcdTUyMTlcdTYyRkZcdTdBN0FcdTVCQzZcdTc4MDFcdTc2N0JcdTVGNTVcdTRFMERcdTRFMEFcclxuICAgIGF3YWl0IGhlYWxNaXNzaW5nUGFzc3dvcmQoKVxyXG4gICAgLy8gXHU2M0E3XHU1MjM2XHU1M0YwXHU1NzI4XHUzMDAxXHU2MjE2XHU4MDA1IE9uZUJvdCBcdTdBRUZcdTUzRTNcdTU3MjhcdUZGMENcdTkwRkRcdThCRjRcdTY2MEVcdTVERjJcdTdFQ0ZcdTY3MDlcdTRFMDBcdTRFMkFcdTVCOUVcdTRGOEJcdUZGMUFcdTdFRERcdTRFMERcdTUxOERcdThENzdcdTdCMkNcdTRFOENcdTRFMkFcdUZGMDhcdTRGMUFcdTYyQTJcdTdBRUZcdTUzRTNcdUZGMDlcclxuICAgIGlmICgoYXdhaXQgd2VidWkucnVubmluZygpKSB8fCAoYXdhaXQgcHJvYmVMaXN0ZW5pbmcoKSkpIHtcclxuICAgICAgbG9nLmluZm8oJ1Nub3dMdW1hIFx1NURGMlx1N0VDRlx1NTcyOFx1OEZEMFx1ODg0Q1x1RkYwQ1x1NEUwRFx1NTE4RFx1NTQyRlx1NTJBOFx1N0IyQ1x1NEU4Q1x1NEUyQVx1NUI5RVx1NEY4QicpXHJcbiAgICAgIHJldHVybiB7IG9rOiB0cnVlLCBtZXNzYWdlOiAnU25vd0x1bWEgXHU1REYyXHU3RUNGXHU1NzI4XHU4RkQwXHU4ODRDJyB9XHJcbiAgICB9XHJcbiAgICAvLyBcdTY1QjBcdThGREJcdTdBMEJcdThENzdcdTY3NjVcdTU0MEVcdTY1RTdcdTc2ODRcdTYzQTVcdTUxNjVcdTkwRkRcdTRFMERcdTU3MjhcdTRFODZcdUZGMENcdTYzQTVcdTUxNjVcdTdFRDNcdThCQkFcdTRGNUNcdTVFOUZcdUZGMUJcdTVERjJcdTdFQ0ZcdTU3MjhcdThERDFcdTc2ODRcdTYwQzVcdTUxQjVcdTRFMERcdTUyQThcclxuICAgIGxhc3RBdHRhY2ggPSB7IGF0OiAwLCBvazogZmFsc2UsIG1lc3NhZ2U6ICcnIH1cclxuICAgIGxhc3RJbmplY3RlZFBpZCA9IG51bGxcclxuICAgIHBlbmRpbmdWZXJpZnkgPSBudWxsXHJcbiAgICBjb25zdCBleGUgPSBpbnN0Lm5vZGVFeGUgfHwgcHJvY2Vzcy5leGVjUGF0aFxyXG4gICAgY29uc3QgZW52OiBOb2RlSlMuUHJvY2Vzc0VudiA9IHsgLi4ucHJvY2Vzcy5lbnYsIFNOT1dMVU1BX0hPT0tfQVVUT0xPQUQ6ICcwJywgU05PV0xVTUFfVVBEQVRFX0NIRUNLOiAnMCcgfVxyXG4gICAgZGVsZXRlIGVudi5TTk9XTFVNQV9IT09LX0FVVE9MT0FEX0FMTFxyXG4gICAgZGVsZXRlIGVudi5FTEVDVFJPTl9SVU5fQVNfTk9ERVxyXG4gICAgZGVsZXRlIGVudi5OT0RFX09QVElPTlNcclxuICAgIGRlbGV0ZSBlbnYuU05PV0xVTUFfV0VCVUlfQk9PVFNUUkFQX1BBU1NXT1JEXHJcbiAgICAvLyBcdTZDQTFcdTVFMjZcdTgxRUFcdTVERjFcdTc2ODQgbm9kZS5leGVcdUZGMUFcdTc1MjhcdTVCQkZcdTRFM0JcdThGREJcdTdBMEJcdTc2ODQgTm9kZSBcdThENzdcdTY3NjVcdUZGMDhFbGVjdHJvbiBcdTVCQkZcdTRFM0JcdTg5ODFcdTk3NjBcdThGRDlcdTRFMkFcdTVGMDBcdTUxNzNcdTVGNTNcdTY2NkVcdTkwMUEgTm9kZSBcdThERDFcdUZGMDlcclxuICAgIGlmICghaW5zdC5ub2RlRXhlKSBlbnYuRUxFQ1RST05fUlVOX0FTX05PREUgPSAnMSdcclxuICAgIC8vIFx1NjNBN1x1NTIzNlx1NTNGMFx1NUJDNlx1NzgwMVx1NTE2OFx1ODFFQVx1NTJBOFx1RkYxQVx1OEZEOFx1NkNBMVx1NjcwOVx1NTFFRFx1NjM2RVx1NjU4N1x1NEVGNlx1RkYwOFx1N0IyQ1x1NEUwMFx1NkIyMVx1NTQyRlx1NTJBOCAvIFx1NTIxQVx1OTFDRFx1N0Y2RVx1RkYwOVx1NjVGNlx1RkYwQ1x1NzUzMVx1NjNEMlx1NEVGNlx1NzUxRlx1NjIxMFx1NUYzQVx1NUJDNlx1NzgwMVx1NEVBNFx1N0VEOSBTbm93THVtYSBcdTVGNTNcdTUyMURcdTU5Q0JcdTVCQzZcdTc4MDFcclxuICAgIGlmICghZXhpc3RzU3luYyhqb2luKGluc3QuZGlyLCAnY29uZmlnJywgJ3dlYnVpLmpzb24nKSkpIHtcclxuICAgICAgbGV0IHB3ID0gb3B0aW9ucy5wYXNzd29yZCgpXHJcbiAgICAgIGlmICghcHcpIHtcclxuICAgICAgICBwdyA9IGdlbmVyYXRlUGFzc3dvcmQoKVxyXG4gICAgICAgIG9wdGlvbnMuc2F2ZVBhc3N3b3JkKHB3LCB0cnVlKVxyXG4gICAgICAgIGxvZy5pbmZvKCdcdTVERjJcdTRFM0EgU25vd0x1bWEgXHU2M0E3XHU1MjM2XHU1M0YwXHU4MUVBXHU1MkE4XHU3NTFGXHU2MjEwXHU1QkM2XHU3ODAxJylcclxuICAgICAgfVxyXG4gICAgICBlbnYuU05PV0xVTUFfV0VCVUlfQk9PVFNUUkFQX1BBU1NXT1JEID0gcHdcclxuICAgIH1cclxuICAgIGxldCBwcm9jOiBDaGlsZFByb2Nlc3NcclxuICAgIHRyeSB7XHJcbiAgICAgIHByb2MgPSBzcGF3bihleGUsIFsnLi9pbmRleC5tanMnXSwge1xyXG4gICAgICAgIGN3ZDogaW5zdC5kaXIsXHJcbiAgICAgICAgZW52LFxyXG4gICAgICAgIHdpbmRvd3NIaWRlOiB0cnVlLFxyXG4gICAgICAgIGRldGFjaGVkOiBmYWxzZSxcclxuICAgICAgICBzdGRpbzogWydpZ25vcmUnLCAncGlwZScsICdwaXBlJ10sXHJcbiAgICAgIH0pXHJcbiAgICB9IGNhdGNoIChlcnJvcikge1xyXG4gICAgICByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6IGBcdTU0MkZcdTUyQThcdTU5MzFcdThEMjVcdUZGMUEkeyhlcnJvciBhcyBFcnJvcikubWVzc2FnZX1gIH1cclxuICAgIH1cclxuICAgIGNoaWxkID0gcHJvY1xyXG4gICAgLy8gXHU2MzYyXHU4RkRCXHU3QTBCXHU0RTg2XHVGRjBDXHU2NUU3IHRva2VuIFx1NEUwMFx1NUY4Qlx1NEY1Q1x1NUU5RlxyXG4gICAgd2VidWkucmVzZXRUb2tlbigpXHJcbiAgICAvKipcclxuICAgICAqIFx1OEY2Q1x1NTNEMVx1NUI1MFx1OEZEQlx1N0EwQlx1OEY5M1x1NTFGQVx1RkYxQVx1NTNFQVx1NzU1OVx1NjM5Mlx1OTY5Q1x1OTcwMFx1ODk4MVx1NzY4NFx1NTQ0QVx1OEI2Nlx1NEUwRVx1NTE3M1x1OTUyRVx1NzJCNlx1NjAwMVx1RkYxQlx1NTFFRFx1NjM2RVx1MzAwMVx1ODA0QVx1NTkyOVx1NjYwRVx1N0VDNlx1NTQ4Q1x1NEY4Qlx1ODg0Q1x1N0VERlx1OEJBMVx1NEUwRFx1OEZEQlx1NjVFNVx1NUZEN1x1MzAwMlxyXG4gICAgICogQHBhcmFtIGNodW5rIFx1NEUwMFx1NkJCNVx1OEY5M1x1NTFGQVx1MzAwMlxyXG4gICAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICAgKi9cclxuICAgIGNvbnN0IHJlbGF5ID0gKGNodW5rOiBCdWZmZXIpOiB2b2lkID0+IHtcclxuICAgICAgZm9yIChjb25zdCBsaW5lIG9mIGNodW5rLnRvU3RyaW5nKCd1dGY4Jykuc3BsaXQoL1xccj9cXG4vKSkge1xyXG4gICAgICAgIGNvbnN0IHRleHQgPSBsaW5lLnRyaW0oKVxyXG4gICAgICAgIGlmICghdGV4dCkgY29udGludWVcclxuICAgICAgICBpZiAoL1x1NUJDNlx1NzgwMXxwYXNzd29yZHxjcmVkZW50aWFsfFx1NTFFRFx1NjM2RXx0b2tlbi9pLnRlc3QodGV4dCkpIGNvbnRpbnVlXHJcbiAgICAgICAgaWYgKHRleHQuaW5jbHVkZXMoJ1tFdmVudF0nKSB8fCB0ZXh0LmluY2x1ZGVzKCdbQnJpZGdlLkFjdGlvbl0nKSkgY29udGludWVcclxuICAgICAgICAvLyBcdTc2N0RcdTU0MERcdTUzNTVcdUZGMUFcdTU0NEFcdThCNjYvXHU5NTE5XHU4QkVGXHUzMDAxXHU2M0E1XHU1MTY1XHU2RDQxXHU3QTBCXHUzMDAxT25lQm90IFx1NzJCNlx1NjAwMVx1NEUwRVx1NTQyRlx1NTJBOFx1NjgwN1x1OEJCMFx1RkYxQlx1ODA1NFx1N0NGQlx1NEVCQVx1N0YxM1x1NUI1OFx1N0I0OVx1NEY4Qlx1ODg0Q1x1N0VERlx1OEJBMVx1NzZGNFx1NjNBNVx1NEUyMlx1NjM4OVx1MzAwMlxyXG4gICAgICAgIGlmICh0ZXh0LmluY2x1ZGVzKCdya2V5cyBsb2FkZWQnKSkgY29udGludWVcclxuICAgICAgICBjb25zdCBpbXBvcnRhbnQgPSBSRUxBWV9LRUVQLnRlc3QodGV4dCkgfHwgUkVMQVlfV0FSTVVQX0ZBSUxFRC50ZXN0KHRleHQpXHJcbiAgICAgICAgaWYgKCFpbXBvcnRhbnQpIGNvbnRpbnVlXHJcbiAgICAgICAgY29uc3QgY3V0ID0gdGV4dC5zbGljZSgwLCA0MDApXHJcbiAgICAgICAgLy8gXHU2MjhBIFNub3dMdW1hIFx1ODFFQVx1NUUyNlx1NzY4NFx1N0VBN1x1NTIyQlx1NUUyNlx1OEZDN1x1Njc2NVx1RkYwQ1x1OTc2Mlx1Njc3Rlx1NjMwOVx1N0VBN1x1NTIyQlx1OEZDN1x1NkVFNFx1NjVGNlx1NTQ0QVx1OEI2Nlx1NEUwRFx1NEYxQVx1ODhBQiBkZWJ1ZyBcdTZERjlcdTZDQTFcdTMwMDJcclxuICAgICAgICBpZiAoL1xcYihFUlJPUnxGQVRBTClcXGIvLnRlc3QodGV4dCkpIGxvZy5lcnJvcihjdXQpXHJcbiAgICAgICAgZWxzZSBpZiAoL1xcYldBUk5cXGIvLnRlc3QodGV4dCkpIGxvZy53YXJuKGN1dClcclxuICAgICAgICBlbHNlIGxvZy5kZWJ1ZyhjdXQpXHJcbiAgICAgIH1cclxuICAgIH1cclxuICAgIHByb2Muc3Rkb3V0Py5vbignZGF0YScsIHJlbGF5KVxyXG4gICAgcHJvYy5zdGRlcnI/Lm9uKCdkYXRhJywgcmVsYXkpXHJcbiAgICBwcm9jLm9uKCdleGl0JywgKGNvZGUpID0+IHtcclxuICAgICAgbG9nLndhcm4oYFNub3dMdW1hIFx1OTAwMFx1NTFGQVx1NEU4Nlx1RkYwOGNvZGUgJHtjb2RlfVx1RkYwOWApXHJcbiAgICAgIGlmIChjaGlsZCA9PT0gcHJvYykgY2hpbGQgPSBudWxsXHJcbiAgICB9KVxyXG4gICAgcHJvYy5vbignZXJyb3InLCAoZXJyb3IpID0+IHtcclxuICAgICAgbG9nLndhcm4oJ1x1NTQyRlx1NTJBOCBTbm93THVtYSBcdTUxRkFcdTk1MTlcdUZGMUEnLCBlcnJvci5tZXNzYWdlKVxyXG4gICAgICBpZiAoY2hpbGQgPT09IHByb2MpIGNoaWxkID0gbnVsbFxyXG4gICAgfSlcclxuICAgIGxvZy5pbmZvKGBcdTVERjJcdTU3MjhcdTU0MEVcdTUzRjBcdTU0MkZcdTUyQTggU25vd0x1bWFcdUZGMDhwaWQgJHtwcm9jLnBpZCA/PyAnPyd9XHVGRjA5YClcclxuXHJcbiAgICBmb3IgKGxldCB3YWl0ZWQgPSAwOyB3YWl0ZWQgPCBTVEFSVF9USU1FT1VUOyB3YWl0ZWQgKz0gU1RBUlRfSU5URVJWQUwpIHtcclxuICAgICAgYXdhaXQgc2xlZXAoU1RBUlRfSU5URVJWQUwpXHJcbiAgICAgIGlmIChhd2FpdCB3ZWJ1aS5ydW5uaW5nKCkpIHtcclxuICAgICAgICBsb2cuaW5mbyhgU25vd0x1bWEgXHU2M0E3XHU1MjM2XHU1M0YwXHU1REYyXHU1NDJGXHU1MkE4XHVGRjA4JHt3ZWJ1aS5iYXNlKCl9XHVGRjA5YClcclxuICAgICAgICAvLyBcdTUyMUFcdTU0MkZcdTUyQThcdTY1RjZcdTVCQzZcdTc4MDFcdTY2MkZcdTYzRDJcdTRFRjZcdTgxRUFcdTVERjFcdTRFQTRcdThGQzdcdTUzQkJcdTc2ODRcdUZGMENcdTc2N0JcdTVGNTVcdTRFMDBcdTZCMjFcdTVGQzVcdTYyMTBcdUZGMUJcdTRFNEJcdTU0MEVcdTk3NjJcdTY3N0ZcdTVDMzFcdTgwRkRcdTY2M0VcdTc5M0FcdTUxQzZcdTc4NkVcdTcyQjZcdTYwMDFcclxuICAgICAgICB2b2lkIHdlYnVpLmxvZ2luKCkuY2F0Y2goKCkgPT4ge30pXHJcbiAgICAgICAgcmV0dXJuIHsgb2s6IHRydWUsIG1lc3NhZ2U6ICdcdTVERjJcdTU0MkZcdTUyQTgnIH1cclxuICAgICAgfVxyXG4gICAgICBpZiAoIWFsaXZlKCkpIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogJ1Nub3dMdW1hIFx1NTQyRlx1NTJBOFx1NTQwRVx1OUE2Q1x1NEUwQVx1OTAwMFx1NTFGQVx1NEU4Nlx1RkYwOFx1NzcwQlx1NjVFNVx1NUZEN1x1OTFDQ1x1NzY4NCBzbm93bHVtYSBcdTZCQjVcdUZGMDknIH1cclxuICAgIH1cclxuICAgIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogJ1x1N0I0OVx1NEU4NiAyMCBcdTc5RDJcdTYzQTdcdTUyMzZcdTUzRjBcdThGRDhcdTZDQTFcdThENzdcdTY3NjVcdUZGMDhcdTc3MEJcdTY1RTVcdTVGRDdcdTkxQ0NcdTc2ODQgc25vd2x1bWEgXHU2QkI1XHVGRjA5JyB9XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTU0MkZcdTUyQThcdTRFMDBcdTZCMjFcdUZGMDhcdThGREVcdTcwQjlcdTU5MERcdTc1MjhcdTU0MENcdTRFMDBcdTRFMkEgUHJvbWlzZVx1RkYwOVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NTQyRlx1NTJBOFx1N0VEM1x1Njc5Q1x1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIHN0YXJ0T25jZSgpOiBQcm9taXNlPFNub3dMdW1hUmVzdWx0PiB7XHJcbiAgICBpZiAoIXBlbmRpbmcpIHtcclxuICAgICAgcGVuZGluZyA9IGxhdW5jaCgpLmZpbmFsbHkoKCkgPT4ge1xyXG4gICAgICAgIHBlbmRpbmcgPSBudWxsXHJcbiAgICAgIH0pXHJcbiAgICB9XHJcbiAgICByZXR1cm4gcGVuZGluZ1xyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU4RkQ5XHU0RTJBXHU4RkRCXHU3QTBCXHU4RkQ4XHU1NzI4XHU0RTBEXHU1NzI4XHVGRjA4XHU1MjI0XHU2NUFEIFFRIFx1NjYyRlx1NTQyNlx1ODhBQlx1NTE3M1x1NjM4OVx1RkYxQlx1NEUwRFx1NEY5RFx1OEQ1NiBTbm93THVtYSBcdTYzQTdcdTUyMzZcdTUzRjBcdTc2N0JcdTVGNTVcdUZGMDlcdTMwMDJcclxuICAgKiBAcGFyYW0gcGlkIFx1OEZEQlx1N0EwQlx1NTNGN1x1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1OEZEQlx1N0EwQlx1NUI1OFx1NTcyOFx1RkYwOFx1NTQyQlx1NjVFMFx1Njc0M1x1OTY1MFx1NjdFNVx1OEJFMlx1RkYwQ1x1OTBBM1x1NEU1Rlx1OEJGNFx1NjYwRVx1NUI4M1x1OEZEOFx1NkQzQlx1Nzc0MFx1RkYwOVx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIHBpZEFsaXZlKHBpZDogbnVtYmVyKTogYm9vbGVhbiB7XHJcbiAgICB0cnkge1xyXG4gICAgICBwcm9jZXNzLmtpbGwocGlkLCAwKVxyXG4gICAgICByZXR1cm4gdHJ1ZVxyXG4gICAgfSBjYXRjaCAoZXJyb3IpIHtcclxuICAgICAgLy8gRVNSQ0ggPSBcdThGREJcdTdBMEJcdTRFMERcdTVCNThcdTU3MjhcdUZGMUJFUEVSTSA9IFx1OEZEQlx1N0EwQlx1NTcyOFx1NEY0Nlx1NkNBMVx1Njc0M1x1OTY1MFx1RkYwQ1x1NEVDRFx1NzEzNlx1N0I5N1x1NkQzQlx1Nzc0MFxyXG4gICAgICByZXR1cm4gKGVycm9yIGFzIE5vZGVKUy5FcnJub0V4Y2VwdGlvbikuY29kZSA9PT0gJ0VQRVJNJ1xyXG4gICAgfVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU1NDBFXHU1M0YwXHU1QkY5XHU4RDI2XHVGRjFBXHU4QkE5XHUzMDBDUVEgXHU1REYyXHU2M0E1XHU1MTY1XHUzMDBEXHU4RERGXHU0RTBBXHU3NzFGXHU1QjlFXHU3MkI2XHU2MDAxXHVGRjA4XHU1M0VBXHU4QkIwXHU3MkI2XHU2MDAxXHU3RkZCXHU4RjZDXHVGRjBDXHU0RTBEXHU1MjM3XHU2NUY2XHU5NUY0XHU3RUJGXHVGRjA5XHUzMDAyXHJcbiAgICogQHBhcmFtIHJ1bm5pbmcgXHU1RjUzXHU1MjREXHU2M0EyXHU2RDRCXHU1MjMwXHU3Njg0IFNub3dMdW1hIFx1OEZEMFx1ODg0Q1x1NzJCNlx1NjAwMVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIHJlY29uY2lsZUF0dGFjaChydW5uaW5nOiBib29sZWFuKTogUHJvbWlzZTx2b2lkPiB7XHJcbiAgICBpZiAoIXJ1bm5pbmcpIHtcclxuICAgICAgLy8gU25vd0x1bWEgXHU2Q0ExXHU0RTg2XHVGRjBDXHU2Q0U4XHU1MTY1XHU5NjhGXHU1QjgzXHU0RTAwXHU4RDc3XHU2Q0ExXHVGRjFBXHU2NUU3XHU3RUQzXHU4QkJBXHUzMDAxXHU4RkRCXHU3QTBCXHU1M0Y3XHUzMDAxXHU1Rjg1XHU2ODM4XHU1QkY5XHU0RTAwXHU1RjhCXHU0RjVDXHU1RTlGXHJcbiAgICAgIGlmIChsYXN0QXR0YWNoLm9rKSB7XHJcbiAgICAgICAgbGFzdEF0dGFjaCA9IHsgYXQ6IDAsIG9rOiBmYWxzZSwgbWVzc2FnZTogJycgfVxyXG4gICAgICAgIGxvZy5pbmZvKCdTbm93THVtYSBcdTVERjJcdTUwNUNcdTZCNjJcdUZGMENcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTc2ODRcdTYzQTVcdTUxNjVcdTRFMDBcdTVFNzZcdTU5MzFcdTY1NDgnKVxyXG4gICAgICB9XHJcbiAgICAgIGxhc3RJbmplY3RlZFBpZCA9IG51bGxcclxuICAgICAgcGVuZGluZ1ZlcmlmeSA9IG51bGxcclxuICAgICAgcmV0dXJuXHJcbiAgICB9XHJcbiAgICAvLyBcdTdCMkNcdTRFMDBcdTkwNTNcdUZGMDhcdTRFMERcdTk3MDBcdTg5ODFcdTYzQTdcdTUyMzZcdTUzRjBcdTc2N0JcdTVGNTVcdUZGMDlcdUZGMUFcdTYyMTFcdTRFRUNcdTZDRThcdTUxNjVcdThGQzdcdTc2ODRcdTkwQTNcdTRFMkEgUVEgXHU4RkRCXHU3QTBCXHU2Q0ExXHU0RTg2XHVGRjBDXHU2Q0U4XHU1MTY1XHU0RTAwXHU1QjlBXHU4RERGXHU3NzQwXHU2Q0ExXHU0RTg2XHJcbiAgICBpZiAobGFzdEluamVjdGVkUGlkICE9PSBudWxsICYmICFwaWRBbGl2ZShsYXN0SW5qZWN0ZWRQaWQpKSB7XHJcbiAgICAgIGNvbnN0IHBpZCA9IGxhc3RJbmplY3RlZFBpZFxyXG4gICAgICBsYXN0QXR0YWNoID0geyBhdDogMCwgb2s6IGZhbHNlLCBtZXNzYWdlOiAnJyB9XHJcbiAgICAgIGxhc3RJbmplY3RlZFBpZCA9IG51bGxcclxuICAgICAgaWYgKHBlbmRpbmdWZXJpZnkgPT09IHBpZCkgcGVuZGluZ1ZlcmlmeSA9IG51bGxcclxuICAgICAgbG9nLmluZm8oYFx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1NzY4NCBRUSBcdThGREJcdTdBMEJcdUZGMDhwaWQgJHtwaWR9XHVGRjA5XHU1REYyXHU5MDAwXHU1MUZBXHVGRjBDXHU2M0E1XHU1MTY1XHU3MkI2XHU2MDAxXHU1REYyXHU2NkY0XHU2QjYzXHU0RTNBXHU2NzJBXHU2M0E1XHU1MTY1YClcclxuICAgICAgcmV0dXJuXHJcbiAgICB9XHJcbiAgICAvLyBcdTVGODVcdTY4MzhcdTVCRjlcdTc2ODRcdThGREJcdTdBMEJcdTRFNUZcdTZDQTFcdTRFODZcdUZGMUFcdTZDQTFcdTY3MDkgaG9vayBcdTUzRUZcdTY4MzhcdTVCRjlcdUZGMENcdTYyNEJcdTY3QzRcdTRFMDBcdThENzdcdTRGNUNcdTVFOUZcclxuICAgIGlmIChwZW5kaW5nVmVyaWZ5ICE9PSBudWxsICYmICFwaWRBbGl2ZShwZW5kaW5nVmVyaWZ5KSkgcGVuZGluZ1ZlcmlmeSA9IG51bGxcclxuICAgIC8vIFx1N0IyQ1x1NEU4Q1x1OTA1M1x1OTcwMFx1ODk4MVx1NzY3Qlx1NUY1NVx1RkYxQVx1NkNBMSB0b2tlbiBcdTY1RjZcdThERjNcdThGQzdcdThGREJcdTdBMEJcdTY4MzhcdTVCRjlcdUZGMENcdTdFRERcdTRFMERcdTRFM0FcdTRFODZcdTVCRjlcdThEMjZcdTUzQkJcdTYyNTMgL2FwaS9sb2dpblxyXG4gICAgaWYgKCF3ZWJ1aS5oYXNUb2tlbigpKSByZXR1cm5cclxuICAgIGlmIChEYXRlLm5vdygpIC0gbGFzdFJlY29uY2lsZUF0IDwgUkVDT05DSUxFX0lOVEVSVkFMKSByZXR1cm5cclxuICAgIGxhc3RSZWNvbmNpbGVBdCA9IERhdGUubm93KClcclxuICAgIC8vIFx1NTIxQVx1NjNBNVx1NTE2NVx1NjIxMFx1NTI5Rlx1NzY4NFx1NTFFMFx1NzlEMlx1NTE4NSBob29rIFx1OEZERVx1NjNBNVx1NTNFRlx1ODBGRFx1OEZEOFx1NkNBMVx1NUVGQVx1NTk3RFx1RkYwQ1x1OEZEOVx1NjcxRlx1OTVGNFx1NTNFQVx1ODg2NVx1NEUwRFx1NEY1Q1x1NUU5RlxyXG4gICAgY29uc3QgaW5HcmFjZSA9IGxhc3RBdHRhY2gub2sgJiYgRGF0ZS5ub3coKSAtIGxhc3RBdHRhY2guYXQgPCBSRUNPTkNJTEVfR1JBQ0VcclxuICAgIGxldCBsaXN0OiBTbm93THVtYVByb2Nlc3NbXVxyXG4gICAgdHJ5IHtcclxuICAgICAgbGlzdCA9IGF3YWl0IHdlYnVpLnByb2Nlc3NlcygpXHJcbiAgICB9IGNhdGNoIHtcclxuICAgICAgLy8gXHU2M0E3XHU1MjM2XHU1M0YwXHU4RkQ5XHU4RjZFXHU2Q0ExXHU1NkRFXHU4QkREXHVGRjFBXHU0RkREXHU2MzAxXHU3M0IwXHU3MkI2XHVGRjBDXHU0RTBCXHU0RTAwXHU4RjZFXHU1MThEXHU1QkY5XHJcbiAgICAgIHJldHVyblxyXG4gICAgfVxyXG4gICAgcmVtZW1iZXJCb3ROaWNrbmFtZShsaXN0KVxyXG4gICAgY29uc3QgYm90ID0gYm90UVEoKVxyXG4gICAgLyoqXHJcbiAgICAgKiBcdThGRDlcdTRFMkFcdThGREJcdTdBMEJcdTY2MkZcdTRFMERcdTY2MkZcdTYyMTFcdTRFRUNcdTZDRThcdTUxNjVcdTc2ODRcdUZGMDhcdTY3MkNcdTZCMjFcdThCQjBcdTVGNTVcdTYyMTZcdTVGODVcdTY4MzhcdTVCRjlcdTc2ODRcdUZGMDlcdTMwMDJcdTUyMkJcdTRFQkFcdTYyNEJcdTUyQThcdTYzQTVcdTUxNjVcdTc2ODRcdThGREJcdTdBMEJcdTRFMDBcdTVGOEJcdTRFMERcdTc4QjBcdTMwMDJcclxuICAgICAqIEBwYXJhbSBpdGVtIFx1OEZEQlx1N0EwQlx1MzAwMlxyXG4gICAgICogQHJldHVybnMgXHU2NjJGID0gXHU1M0VGXHU0RUU1XHU2MzA5XHU1QkY5XHU4RDI2XHU3RUQzXHU4QkJBXHU1OTA0XHU3NDA2XHUzMDAyXHJcbiAgICAgKi9cclxuICAgIGNvbnN0IG91cnMgPSAoaXRlbTogU25vd0x1bWFQcm9jZXNzKTogYm9vbGVhbiA9PiBpdGVtLnBpZCA9PT0gbGFzdEluamVjdGVkUGlkIHx8IGl0ZW0ucGlkID09PSBwZW5kaW5nVmVyaWZ5XHJcbiAgICAvLyBcdThFQUJcdTRFRkRcdTVERjJcdTc4NkVcdThCQTRcdTRFMTRcdTRFMERcdTY2MkZcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdUZGMUFcdTdBQ0JcdTUyM0JcdTY0QTRcdTk1MDBcdTMwMDJcdTRFM0JcdTRFQkFcdTc2ODRcdTRFM0JcdTUzRjdcdTdFRERcdTRFMERcdTgwRkRcdTc1NTlcdTU3MjggaG9vayBcdTRFMEFcdUZGMDhcdTg5QzFcdTY1ODdcdTRFRjZcdTU5MzRcdTc2ODRcdTc4NkNcdTdFQTZcdTY3NUZcdUZGMDlcclxuICAgIGNvbnN0IGltcG9zdG9yID0gbGlzdC5maW5kKFxyXG4gICAgICAoaXRlbSkgPT4gb3VycyhpdGVtKSAmJiBpdGVtLmluamVjdGVkICYmIGJvdCAhPT0gJycgJiYgaXRlbS51aW4gIT09ICcnICYmIGl0ZW0udWluICE9PSBib3QsXHJcbiAgICApXHJcbiAgICBpZiAoaW1wb3N0b3IpIHtcclxuICAgICAgY29uc3QgcGlkID0gaW1wb3N0b3IucGlkXHJcbiAgICAgIGxldCB1bmRvbmUgPSBmYWxzZVxyXG4gICAgICB0cnkge1xyXG4gICAgICAgIHVuZG9uZSA9IChhd2FpdCB3ZWJ1aS51bmxvYWQocGlkKSkub2tcclxuICAgICAgfSBjYXRjaCAoZXJyb3IpIHtcclxuICAgICAgICBsb2cud2FybihgXHU2NEE0XHU5NTAwIHBpZCAke3BpZH0gXHU3Njg0XHU2Q0U4XHU1MTY1XHU1MUZBXHU5NTE5XHVGRjFBJHsoZXJyb3IgYXMgRXJyb3IpLm1lc3NhZ2V9YClcclxuICAgICAgfVxyXG4gICAgICBpZiAodW5kb25lKSB7XHJcbiAgICAgICAgbGFzdEF0dGFjaCA9IHtcclxuICAgICAgICAgIGF0OiBEYXRlLm5vdygpLFxyXG4gICAgICAgICAgb2s6IGZhbHNlLFxyXG4gICAgICAgICAgbWVzc2FnZTogYHBpZCAke3BpZH0gXHU3NjdCXHU1RjU1XHU3Njg0XHU2NjJGICR7aW1wb3N0b3IudWlufVx1RkYwQ1x1NEUwRFx1NjYyRlx1NjczQVx1NTY2OFx1NEVCQVx1NTNGNyAke2JvdH1cdUZGMENcdTVERjJcdTY0QTRcdTk1MDBcdTYzQTVcdTUxNjVgLFxyXG4gICAgICAgIH1cclxuICAgICAgICBsYXN0SW5qZWN0ZWRQaWQgPSBudWxsXHJcbiAgICAgICAgcGVuZGluZ1ZlcmlmeSA9IG51bGxcclxuICAgICAgICBsb2cud2FybihsYXN0QXR0YWNoLm1lc3NhZ2UpXHJcbiAgICAgIH0gZWxzZSB7XHJcbiAgICAgICAgLy8gXHU2NEE0XHU0RTBEXHU2Mzg5XHU1QzMxXHU2MzA5XHU2NzJBXHU2M0E1XHU1MTY1XHU1OTA0XHU3NDA2XHVGRjBDXHU0RTBCXHU0RTAwXHU4RjZFXHU2M0E1XHU3NzQwXHU2NEE0XHVGRjFBXHU1MjJCXHU4QkE5XHU5NTE5XHU4QkVGXHU4RDI2XHU1M0Y3XHU0RTAwXHU3NkY0XHU2MzAyXHU1NzI4IGhvb2sgXHU0RTBBXHJcbiAgICAgICAgbGFzdEF0dGFjaCA9IHsgYXQ6IDAsIG9rOiBmYWxzZSwgbWVzc2FnZTogJycgfVxyXG4gICAgICAgIGxvZy53YXJuKGBwaWQgJHtwaWR9IFx1NzY3Qlx1NUY1NVx1NzY4NFx1NjYyRiAke2ltcG9zdG9yLnVpbn1cdUZGMENcdTRFMERcdTY2MkZcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjcgJHtib3R9XHVGRjBDXHU0RjQ2XHU2NEE0XHU5NTAwXHU2Q0U4XHU1MTY1XHU1OTMxXHU4RDI1XHVGRjBDXHU0RTBCXHU0RTAwXHU4RjZFXHU5MUNEXHU4QkQ1YClcclxuICAgICAgfVxyXG4gICAgICByZXR1cm5cclxuICAgIH1cclxuICAgIC8vIFx1NTNFQVx1OEJBNFx1MzAwQ1x1OEQyNlx1NTNGN1x1Nzg2RVx1OEJBNFx1NjYyRlx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1MzAwRFx1NzY4NFx1OEZEQlx1N0EwQlx1RkYxQlx1OEJBNFx1NEUwRFx1NTFGQVx1NTNGN1x1NzY4NFx1N0VERFx1NEUwRFx1NTM0N1x1N0VBN1x1NjIxMFx1NURGMlx1NjNBNVx1NTE2NVxyXG4gICAgY29uc3QgbWluZSA9IGxpc3QuZmluZCgoaXRlbSkgPT4gaXRlbS5pbmplY3RlZCAmJiBpdGVtLmNvbm5lY3RlZCAmJiBib3QgIT09ICcnICYmIGl0ZW0udWluID09PSBib3QpXHJcbiAgICAvLyBcdTYyMTFcdTRFRUNcdTZDRThcdTUxNjVcdTc2ODRcdThGREJcdTdBMEJcdThGRDhcdTU3MjhcdTMwMDFcdThGREVcdTYzQTVcdTRFNUZcdTZCNjNcdTVFMzhcdUZGMENcdTUzRUFcdTY2MkYgU25vd0x1bWEgXHU4RkQ4XHU2Q0ExXHU2MkE1XHU1MUZBXHU4RDI2XHU1M0Y3XHVGRjFBXHU0RkREXHU2MzAxXHU1Rjg1XHU2ODM4XHU1QkY5XHVGRjBDXHU2NUUyXHU0RTBEXHU1MzQ3XHU3RUE3XHU0RTVGXHU0RTBEXHU0RjVDXHU1RTlGXHJcbiAgICBjb25zdCB1bnJlc29sdmVkID1cclxuICAgICAgcGVuZGluZ1ZlcmlmeSAhPT0gbnVsbCAmJlxyXG4gICAgICBsaXN0LnNvbWUoKGl0ZW0pID0+IGl0ZW0ucGlkID09PSBwZW5kaW5nVmVyaWZ5ICYmIGl0ZW0uaW5qZWN0ZWQgJiYgaXRlbS5jb25uZWN0ZWQgJiYgaXRlbS51aW4gPT09ICcnKVxyXG4gICAgaWYgKG1pbmUpIHtcclxuICAgICAgbGFzdEluamVjdGVkUGlkID0gbWluZS5waWRcclxuICAgICAgaWYgKCFsYXN0QXR0YWNoLm9rKSB7XHJcbiAgICAgICAgbGFzdEF0dGFjaCA9IHsgYXQ6IERhdGUubm93KCksIG9rOiB0cnVlLCBtZXNzYWdlOiBgXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHVGRjA4cGlkICR7bWluZS5waWR9XHVGRjA5XHU1REYyXHU2M0E1XHU1MTY1YCB9XHJcbiAgICAgICAgbG9nLmluZm8oYFx1NTNEMVx1NzNCMFx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1NURGMlx1NjNBNVx1NTE2NVx1RkYwOHBpZCAke21pbmUucGlkfVx1RkYwOVx1RkYwQ1x1NjNBNVx1NTE2NVx1NzJCNlx1NjAwMVx1NURGMlx1NjZGNFx1NkI2M2ApXHJcbiAgICAgIH1cclxuICAgIH0gZWxzZSBpZiAobGFzdEF0dGFjaC5vayAmJiAhaW5HcmFjZSAmJiAhdW5yZXNvbHZlZCkge1xyXG4gICAgICBsYXN0QXR0YWNoID0geyBhdDogMCwgb2s6IGZhbHNlLCBtZXNzYWdlOiAnJyB9XHJcbiAgICAgIC8vIGhvb2sgXHU4RkQ4XHU1NzI4XHU3Njg0XHU0RkREXHU3NTU5XHU4RkRCXHU3QTBCXHU1M0Y3XHVGRjA4XHU2NEE0XHU5NTAwXHU2NUY2XHU3NTI4XHVGRjA5XHVGRjBDaG9vayBcdTZDQTFcdTRFODZcdTc2ODRcdTRFMjJcdTYzODlcdUZGMUJcdTY4MzhcdTVCRjlcdTYyNEJcdTY3QzRcdTUzRUFcdTU3MjggaG9vayBcdTZDQTFcdTRFODZcdTY1RjZcdTRGNUNcdTVFOUZcclxuICAgICAgY29uc3QgaG9va2VkID0gbGFzdEluamVjdGVkUGlkICE9PSBudWxsICYmIGxpc3Quc29tZSgoaXRlbSkgPT4gaXRlbS5waWQgPT09IGxhc3RJbmplY3RlZFBpZCAmJiBpdGVtLmluamVjdGVkKVxyXG4gICAgICBpZiAoIWhvb2tlZCkgbGFzdEluamVjdGVkUGlkID0gbnVsbFxyXG4gICAgICBpZiAocGVuZGluZ1ZlcmlmeSAhPT0gbnVsbCAmJiAhbGlzdC5zb21lKChpdGVtKSA9PiBpdGVtLnBpZCA9PT0gcGVuZGluZ1ZlcmlmeSAmJiBpdGVtLmluamVjdGVkKSkge1xyXG4gICAgICAgIHBlbmRpbmdWZXJpZnkgPSBudWxsXHJcbiAgICAgIH1cclxuICAgICAgbG9nLmluZm8oJ1x1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1NzY4NFx1NjNBNVx1NTE2NVx1NURGMlx1NTkzMVx1NjU0OFx1RkYwOFx1OEZEQlx1N0EwQlx1NEUwRFx1NTcyOFx1NjIxNiBob29rIFx1ODhBQlx1NjRBNFx1OTUwMFx1RkYwOVx1RkYwQ1x1NjNBNVx1NTE2NVx1NzJCNlx1NjAwMVx1NURGMlx1NjZGNFx1NkI2M1x1NEUzQVx1NjcyQVx1NjNBNVx1NTE2NScpXHJcbiAgICB9XHJcbiAgfVxyXG5cclxuICByZXR1cm4ge1xyXG4gICAgYXN5bmMgcnVubmluZygpOiBQcm9taXNlPGJvb2xlYW4+IHtcclxuICAgICAgcmV0dXJuIGFsaXZlKCkgfHwgKGF3YWl0IHdlYnVpLnJ1bm5pbmcoKSkgfHwgKGF3YWl0IHByb2JlTGlzdGVuaW5nKCkpXHJcbiAgICB9LFxyXG4gICAgaXNTdGFydGluZygpOiBib29sZWFuIHtcclxuICAgICAgcmV0dXJuIHBlbmRpbmcgIT09IG51bGxcclxuICAgIH0sXHJcbiAgICBzdGFydDogc3RhcnRPbmNlLFxyXG4gICAgcHJvY2Vzc2VzKCk6IFByb21pc2U8U25vd0x1bWFQcm9jZXNzW10+IHtcclxuICAgICAgcmV0dXJuIHdlYnVpLnByb2Nlc3NlcygpLnRoZW4oKGxpc3QpID0+IHtcclxuICAgICAgICByZW1lbWJlckJvdE5pY2tuYW1lKGxpc3QpXHJcbiAgICAgICAgcmV0dXJuIGxpc3RcclxuICAgICAgfSlcclxuICAgIH0sXHJcbiAgICByZWZyZXNoUHJvY2VzcyhwaWQ6IG51bWJlcik6IFByb21pc2U8U25vd0x1bWFQcm9jZXNzIHwgbnVsbD4ge1xyXG4gICAgICByZXR1cm4gd2VidWkucmVmcmVzaFByb2Nlc3MocGlkKS50aGVuKChwcm9jKSA9PiB7XHJcbiAgICAgICAgaWYgKHByb2MpIHJlbWVtYmVyQm90Tmlja25hbWUoW3Byb2NdKVxyXG4gICAgICAgIHJldHVybiBwcm9jXHJcbiAgICAgIH0pXHJcbiAgICB9LFxyXG4gICAgYXN5bmMgYXR0YWNoQm90KHBpZD86IG51bWJlcik6IFByb21pc2U8QXR0YWNoUmVzdWx0PiB7XHJcbiAgICAgIGNvbnN0IGJvdCA9IGJvdFFRKClcclxuICAgICAgaWYgKCFib3QpIHJldHVybiByZWNvcmQoZmFsc2UsICdcdThGRDhcdTZDQTFcdTU4NkJcdTY3M0FcdTU2NjhcdTRFQkEgUVEgXHU1M0Y3JylcclxuICAgICAgLy8gXHU4QkZCXHU4RkRCXHU3QTBCXHU1MjE3XHU4ODY4XHU1RkM1XHU5ODdCXHU5NzYwXHU2M0E3XHU1MjM2XHU1M0YwXHVGRjFBXHU1QjgzXHU2Q0ExXHU1NzI4XHU4REQxXHU2NUY2XHU1MTQ4XHU3RUQ5XHU1MUZBXHU2NjBFXHU3ODZFXHU1MzlGXHU1NkUwXHVGRjBDXHU1MjJCXHU2MjhBIGZldGNoIFx1NzY4NFx1NUU5NVx1NUM0Mlx1NjJBNVx1OTUxOVx1NzZGNFx1NjNBNVx1NzUyOVx1N0VEOVx1NEUzQlx1NEVCQVxyXG4gICAgICBpZiAoIShhd2FpdCB3ZWJ1aS5ydW5uaW5nKCkpKSB7XHJcbiAgICAgICAgcmV0dXJuIHJlY29yZChcclxuICAgICAgICAgIGZhbHNlLFxyXG4gICAgICAgICAgcGVuZGluZyA/ICdTbm93THVtYSBcdTZCNjNcdTU3MjhcdTU0MkZcdTUyQThcdUZGMUFcdTdCNDlcdTYzQTdcdTUyMzZcdTUzRjBcdThENzdcdTY3NjVcdTUxOERcdTYzQTVcdTUxNjUnIDogJ1Nub3dMdW1hIFx1NjcyQVx1NTQyRlx1NTJBOFx1RkYxQVx1NTE0OFx1NTQyRlx1NTJBOCBTbm93THVtYSBcdTUxOERcdTYzQTVcdTUxNjUnLFxyXG4gICAgICAgIClcclxuICAgICAgfVxyXG4gICAgICBsZXQgbGlzdDogU25vd0x1bWFQcm9jZXNzW11cclxuICAgICAgdHJ5IHtcclxuICAgICAgICBsaXN0ID0gYXdhaXQgd2VidWkucHJvY2Vzc2VzKClcclxuICAgICAgfSBjYXRjaCAoZXJyb3IpIHtcclxuICAgICAgICByZXR1cm4gcmVjb3JkKGZhbHNlLCBgXHU4QkZCXHU0RTBEXHU1MjMwIFFRIFx1OEZEQlx1N0EwQlx1NTIxN1x1ODg2OFx1RkYxQSR7ZGVzY3JpYmVQcm9jZXNzTGlzdEVycm9yKGVycm9yKX1gKVxyXG4gICAgICB9XHJcbiAgICAgIC8vIFNub3dMdW1hIFx1NzY4NFx1OEQyNlx1NTNGN1x1N0YxM1x1NUI1OFx1NTNFQVx1NTcyOFx1NUI4M1x1ODFFQVx1NURGMVx1ODlDOVx1NUY5N1x1MzAwQ1x1ODEwRlx1MzAwRFx1NjVGNlx1NjI0RFx1NTIzN1x1NjVCMFx1RkYxQVFRIFx1OTAwMFx1NTFGQVx1NTE4RFx1NzY3Qlx1NUY1NVx1NTQwRVx1NTNFRlx1ODBGRFx1NEUwMFx1NzZGNFx1N0VEOVx1NjVFN1x1NzY4NCBudWxsXHUzMDAyXHJcbiAgICAgIC8vIFx1NkNBMVx1OEJBNFx1NTFGQVx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1MzAwMVx1NTNDOFx1NjcwOVx1OEJBNFx1NEUwRFx1NTFGQVx1NTNGN1x1NzY4NFx1OEZEQlx1N0EwQlx1NjVGNlx1RkYwQ1x1NTE0OFx1OEJBOVx1NjNBN1x1NTIzNlx1NTNGMFx1OTAxMFx1NEUyQVx1OTFDRFx1NjVCMFx1NjNBMlx1NkQ0Qlx1RkYwQ1x1NTE4RFx1NjMxMVx1MzAwMlxyXG4gICAgICBpZiAoIWxpc3Quc29tZSgoaXRlbSkgPT4gaXRlbS51aW4gPT09IGJvdCkgJiYgbGlzdC5zb21lKChpdGVtKSA9PiAhaXRlbS51aW4pKSB7XHJcbiAgICAgICAgbGlzdCA9IGF3YWl0IFByb21pc2UuYWxsKFxyXG4gICAgICAgICAgbGlzdC5tYXAoYXN5bmMgKGl0ZW0pID0+IHtcclxuICAgICAgICAgICAgaWYgKGl0ZW0udWluKSByZXR1cm4gaXRlbVxyXG4gICAgICAgICAgICB0cnkge1xyXG4gICAgICAgICAgICAgIHJldHVybiAoYXdhaXQgd2VidWkucmVmcmVzaFByb2Nlc3MoaXRlbS5waWQpKSA/PyBpdGVtXHJcbiAgICAgICAgICAgIH0gY2F0Y2gge1xyXG4gICAgICAgICAgICAgIHJldHVybiBpdGVtXHJcbiAgICAgICAgICAgIH1cclxuICAgICAgICAgIH0pLFxyXG4gICAgICAgIClcclxuICAgICAgfVxyXG4gICAgICBsZXQgcHJvYzogU25vd0x1bWFQcm9jZXNzIHwgbnVsbCA9IG51bGxcclxuICAgICAgbGV0IHJlYXNvbiA9ICcnXHJcbiAgICAgIGlmICh0eXBlb2YgcGlkID09PSAnbnVtYmVyJyAmJiBwaWQgPiAwKSB7XHJcbiAgICAgICAgLy8gXHU1NDExXHU1QkZDXHU5MDEwXHU4ODRDXHU2M0E1XHU1MTY1XHVGRjFBXHU1M0VBXHU4QkE0XHU3NTI4XHU2MjM3XHU3MEI5XHU3Njg0XHU5MEEzXHU0RTAwXHU0RTJBXHU4RkRCXHU3QTBCXHVGRjBDXHU0RTBEXHU1MThEXHU2MzA5XHU1M0Y3XHU5MUNEXHU2NUIwXHU2MzExXHJcbiAgICAgICAgY29uc3QgZm91bmQgPSBsaXN0LmZpbmQoKGl0ZW0pID0+IGl0ZW0ucGlkID09PSBwaWQpXHJcbiAgICAgICAgaWYgKCFmb3VuZCkgcmV0dXJuIHJlY29yZChmYWxzZSwgYFx1OEZEQlx1N0EwQiAke3BpZH0gXHU1REYyXHU3RUNGXHU0RTBEXHU1NzI4XHU0RTg2XHVGRjBDXHU1MjM3XHU2NUIwXHU1MjE3XHU4ODY4XHU1MThEXHU4QkQ1YClcclxuICAgICAgICBpZiAoIWZvdW5kLnVpbikgcmV0dXJuIHJlY29yZChmYWxzZSwgJ1x1OEZEOVx1NEUyQVx1OEZEQlx1N0EwQlx1OEJBNFx1NEUwRFx1NTFGQVx1NzY3Qlx1NUY1NVx1NzY4NFx1NTNGN1x1RkYxQlx1NTE0OFx1NzY3Qlx1NUY1NVx1NTJBOVx1NzQwNlx1NTNGN1x1RkYwQ1x1N0I0OSBTbm93THVtYSBcdThCQzZcdTUyMkJcdTU0MEVcdTUxOERcdThCRDUnKVxyXG4gICAgICAgIGlmIChmb3VuZC51aW4gIT09IGJvdCkgcmV0dXJuIHJlY29yZChmYWxzZSwgYFx1OEZEOVx1NEUyQVx1OEZEQlx1N0EwQlx1NzY3Qlx1NUY1NVx1NzY4NFx1NjYyRiAke2ZvdW5kLnVpbn1cdUZGMENcdTRFMERcdTY2MkZcdTUyQTlcdTc0MDZcdTUzRjcgJHtib3R9YClcclxuICAgICAgICBwcm9jID0gZm91bmRcclxuICAgICAgfSBlbHNlIHtcclxuICAgICAgICBjb25zdCBwaWNrID0gcGlja0JvdFByb2Nlc3MobGlzdCwgYm90KVxyXG4gICAgICAgIHByb2MgPSBwaWNrLnByb2NcclxuICAgICAgICByZWFzb24gPSBwaWNrLnJlYXNvblxyXG4gICAgICB9XHJcbiAgICAgIGlmICghcHJvYykgcmV0dXJuIHJlY29yZChmYWxzZSwgcmVhc29uKVxyXG4gICAgICByZW1lbWJlckJvdE5pY2tuYW1lKFtwcm9jXSlcclxuICAgICAgLy8gXHU1NDBDXHU0RTAwXHU2NUY2XHU5NUY0XHU1M0VBXHU0RkREXHU3NTU5XHU0RTAwXHU0RTJBXHU2M0E1XHU1MTY1XHVGRjFBXHU2M0E1XHU1MTY1XHU1MjREXHU1MTQ4XHU2NEE0XHU5NTAwXHU5NjY0XHU3NkVFXHU2ODA3XHU4RkRCXHU3QTBCXHU1OTE2XHU2MjQwXHU2NzA5XHU1REYyXHU2M0E1XHU1MTY1XHU3Njg0XHU4RkRCXHU3QTBCXHJcbiAgICAgIGNvbnN0IHN0YWxlID0gbmV3IFNldDxudW1iZXI+KClcclxuICAgICAgZm9yIChjb25zdCBpdGVtIG9mIGxpc3QpIHtcclxuICAgICAgICBpZiAoKGl0ZW0uaW5qZWN0ZWQgfHwgaXRlbS5jb25uZWN0ZWQpICYmIGl0ZW0ucGlkICE9PSBwcm9jLnBpZCkgc3RhbGUuYWRkKGl0ZW0ucGlkKVxyXG4gICAgICB9XHJcbiAgICAgIGZvciAoY29uc3Qgb2xkUGlkIG9mIHN0YWxlKSB7XHJcbiAgICAgICAgdHJ5IHtcclxuICAgICAgICAgIGNvbnN0IHVuZG9uZSA9IGF3YWl0IHdlYnVpLnVubG9hZChvbGRQaWQpXHJcbiAgICAgICAgICBpZiAoIXVuZG9uZS5vaykge1xyXG4gICAgICAgICAgICByZXR1cm4gcmVjb3JkKFxyXG4gICAgICAgICAgICAgIGZhbHNlLFxyXG4gICAgICAgICAgICAgIGBcdTUyMDdcdTYzNjJcdTUyQTlcdTc0MDZcdTUzRjdcdTU5MzFcdThEMjVcdUZGMUFcdTY0QTRcdTk1MDAgcGlkICR7b2xkUGlkfSBcdTc2ODRcdTYzQTVcdTUxNjVcdTZDQTFcdTYyMTBcdTUyOUZcdUZGMDgke3VuZG9uZS5tZXNzYWdlfVx1RkYwOVx1RkYwQ1x1NjcyQ1x1NkIyMVx1NkNBMVx1NjcwOVx1NjNBNVx1NTE2NVx1NjVCMFx1NTNGN2AsXHJcbiAgICAgICAgICAgIClcclxuICAgICAgICAgIH1cclxuICAgICAgICAgIGlmIChwZW5kaW5nVmVyaWZ5ID09PSBvbGRQaWQpIHBlbmRpbmdWZXJpZnkgPSBudWxsXHJcbiAgICAgICAgICBpZiAobGFzdEluamVjdGVkUGlkID09PSBvbGRQaWQpIGxhc3RJbmplY3RlZFBpZCA9IG51bGxcclxuICAgICAgICAgIGxvZy5pbmZvKGBcdTUyMDdcdTYzNjJcdTUyQTlcdTc0MDZcdTUzRjdcdUZGMUFcdTVERjJcdTY0QTRcdTk1MDAgcGlkICR7b2xkUGlkfSBcdTc2ODRcdTYzQTVcdTUxNjVgKVxyXG4gICAgICAgIH0gY2F0Y2ggKGVycm9yKSB7XHJcbiAgICAgICAgICByZXR1cm4gcmVjb3JkKFxyXG4gICAgICAgICAgICBmYWxzZSxcclxuICAgICAgICAgICAgYFx1NTIwN1x1NjM2Mlx1NTJBOVx1NzQwNlx1NTNGN1x1NTkzMVx1OEQyNVx1RkYxQVx1NjRBNFx1OTUwMCBwaWQgJHtvbGRQaWR9IFx1NzY4NFx1NjNBNVx1NTE2NVx1NTFGQVx1OTUxOVx1RkYwOCR7KGVycm9yIGFzIEVycm9yKS5tZXNzYWdlfVx1RkYwOVx1RkYwQ1x1NjcyQ1x1NkIyMVx1NkNBMVx1NjcwOVx1NjNBNVx1NTE2NVx1NjVCMFx1NTNGN2AsXHJcbiAgICAgICAgICApXHJcbiAgICAgICAgfVxyXG4gICAgICB9XHJcbiAgICAgIGlmIChwcm9jLmluamVjdGVkICYmIHByb2MuY29ubmVjdGVkKSB7XHJcbiAgICAgICAgbGFzdEluamVjdGVkUGlkID0gcHJvYy5waWRcclxuICAgICAgICBsYXN0QXR0YWNoID0geyBhdDogRGF0ZS5ub3coKSwgb2s6IHRydWUsIG1lc3NhZ2U6IGBcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdUZGMDhwaWQgJHtwcm9jLnBpZH1cdUZGMDlcdTVERjJcdTYzQTVcdTUxNjVgIH1cclxuICAgICAgICByZXR1cm4gbGFzdEF0dGFjaFxyXG4gICAgICB9XHJcbiAgICAgIHRyeSB7XHJcbiAgICAgICAgY29uc3QgcmVzdWx0ID0gYXdhaXQgd2VidWkubG9hZChwcm9jLnBpZClcclxuICAgICAgICBpZiAocmVzdWx0Lm9rKSBsYXN0SW5qZWN0ZWRQaWQgPSBwcm9jLnBpZFxyXG4gICAgICAgIHJldHVybiByZWNvcmQocmVzdWx0Lm9rLCByZXN1bHQub2sgPyBgXHU1REYyXHU2M0E1XHU1MTY1IFFRIFx1OEZEQlx1N0EwQlx1RkYwOHBpZCAke3Byb2MucGlkfVx1RkYwOWAgOiBgXHU2M0E1XHU1MTY1XHU1OTMxXHU4RDI1XHVGRjFBJHtyZXN1bHQubWVzc2FnZX1gKVxyXG4gICAgICB9IGNhdGNoIChlcnJvcikge1xyXG4gICAgICAgIHJldHVybiByZWNvcmQoZmFsc2UsIGBcdTYzQTVcdTUxNjVcdTU5MzFcdThEMjVcdUZGMUEkeyhlcnJvciBhcyBFcnJvcikubWVzc2FnZX1gKVxyXG4gICAgICB9XHJcbiAgICB9LFxyXG4gICAgYXN5bmMgdW5sb2FkTGFzdChwaWQ/OiBudW1iZXIpOiBQcm9taXNlPFNub3dMdW1hUmVzdWx0PiB7XHJcbiAgICAgIGxldCB0YXJnZXQgPSB0eXBlb2YgcGlkID09PSAnbnVtYmVyJyAmJiBwaWQgPiAwID8gcGlkIDogbGFzdEluamVjdGVkUGlkXHJcbiAgICAgIGlmICghdGFyZ2V0KSB7XHJcbiAgICAgICAgLy8gXHU2Q0ExXHU2NzA5XHU2NzJDXHU2QjIxXHU4QkIwXHU1RjU1XHVGRjA4XHU2QkQ0XHU1OTgyXHU2NjJGXHU0RTBBXHU2QjIxXHU0RjFBXHU4QkREXHU2M0E1XHU1MTY1XHU3Njg0XHVGRjA5XHVGRjFBXHU2MzA5XHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU2MjdFXHU5MEEzXHU0RTJBXHU1REYyXHU2M0E1XHU1MTY1XHU3Njg0XHU4RkRCXHU3QTBCXHJcbiAgICAgICAgdHJ5IHtcclxuICAgICAgICAgIGNvbnN0IGxpc3QgPSBhd2FpdCB3ZWJ1aS5wcm9jZXNzZXMoKVxyXG4gICAgICAgICAgY29uc3QgYm90ID0gYm90UVEoKVxyXG4gICAgICAgICAgY29uc3QgZm91bmQgPSBsaXN0LmZpbmQoKGl0ZW0pID0+IGl0ZW0udWluID09PSBib3QgJiYgKGl0ZW0uaW5qZWN0ZWQgfHwgaXRlbS5jb25uZWN0ZWQpKVxyXG4gICAgICAgICAgdGFyZ2V0ID0gZm91bmQ/LnBpZCA/PyAwXHJcbiAgICAgICAgfSBjYXRjaCAoZXJyb3IpIHtcclxuICAgICAgICAgIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogYFx1OEJGQlx1NEUwRFx1NTIzMCBRUSBcdThGREJcdTdBMEJcdTUyMTdcdTg4NjhcdUZGMUEke2Rlc2NyaWJlUHJvY2Vzc0xpc3RFcnJvcihlcnJvcil9YCB9XHJcbiAgICAgICAgfVxyXG4gICAgICB9XHJcbiAgICAgIGlmICghdGFyZ2V0KSByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6ICdcdTZDQTFcdTY3MDlcdTUzRUZcdTY0QTRcdTk1MDBcdTc2ODRcdTYzQTVcdTUxNjVcdUZGMUFcdTUxNDhcdTU3MjhcdTdCMkMgMyBcdTZCNjVcdTYzQTVcdTUxNjVcdTUyQTlcdTc0MDZcdTUzRjcnIH1cclxuICAgICAgdHJ5IHtcclxuICAgICAgICBjb25zdCByZXN1bHQgPSBhd2FpdCB3ZWJ1aS51bmxvYWQodGFyZ2V0KVxyXG4gICAgICAgIGlmIChyZXN1bHQub2spIHtcclxuICAgICAgICAgIHBlbmRpbmdWZXJpZnkgPSBudWxsXHJcbiAgICAgICAgICBpZiAobGFzdEluamVjdGVkUGlkID09PSB0YXJnZXQpIGxhc3RJbmplY3RlZFBpZCA9IG51bGxcclxuICAgICAgICAgIGxhc3RBdHRhY2ggPSB7IGF0OiBEYXRlLm5vdygpLCBvazogZmFsc2UsIG1lc3NhZ2U6IGBcdTVERjJcdTY0QTRcdTk1MDAgcGlkICR7dGFyZ2V0fSBcdTc2ODRcdTYzQTVcdTUxNjVgIH1cclxuICAgICAgICAgIGxvZy5pbmZvKGxhc3RBdHRhY2gubWVzc2FnZSlcclxuICAgICAgICB9IGVsc2Uge1xyXG4gICAgICAgICAgbG9nLndhcm4oYFx1NjRBNFx1OTUwMCBwaWQgJHt0YXJnZXR9IFx1NzY4NFx1NjNBNVx1NTE2NVx1NTkzMVx1OEQyNVx1RkYxQSR7cmVzdWx0Lm1lc3NhZ2UgfHwgJ1x1NjRBNFx1OTUwMFx1NTkzMVx1OEQyNSd9YClcclxuICAgICAgICB9XHJcbiAgICAgICAgcmV0dXJuIHJlc3VsdFxyXG4gICAgICB9IGNhdGNoIChlcnJvcikge1xyXG4gICAgICAgIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogYFx1NjRBNFx1OTUwMFx1NjNBNVx1NTE2NVx1NTkzMVx1OEQyNVx1RkYxQSR7KGVycm9yIGFzIEVycm9yKS5tZXNzYWdlfWAgfVxyXG4gICAgICB9XHJcbiAgICB9LFxyXG4gICAgcmVjb25jaWxlQXR0YWNoLFxyXG4gICAgYXN5bmMgY29uZmlybUxvZ2luKHVpbjogc3RyaW5nKTogUHJvbWlzZTxib29sZWFuPiB7XHJcbiAgICAgIGNvbnN0IGJvdCA9IGJvdFFRKClcclxuICAgICAgY29uc3QgcGVuZCA9IHBlbmRpbmdWZXJpZnlcclxuICAgICAgaWYgKFN0cmluZyh1aW4pID09PSBib3QpIHtcclxuICAgICAgICBpZiAocGVuZCAhPT0gbnVsbCkge1xyXG4gICAgICAgICAgcGVuZGluZ1ZlcmlmeSA9IG51bGxcclxuICAgICAgICAgIGxhc3RBdHRhY2ggPSB7IGF0OiBEYXRlLm5vdygpLCBvazogdHJ1ZSwgbWVzc2FnZTogYFx1NURGMlx1NjgzOFx1NUJGOVx1RkYxQXBpZCAke3BlbmR9IFx1NzY3Qlx1NUY1NVx1NzY4NFx1NUMzMVx1NjYyRlx1NjczQVx1NTY2OFx1NEVCQVx1NTNGNyAke2JvdH1gIH1cclxuICAgICAgICAgIGxvZy5pbmZvKGxhc3RBdHRhY2gubWVzc2FnZSlcclxuICAgICAgICB9XHJcbiAgICAgICAgcmV0dXJuIHRydWVcclxuICAgICAgfVxyXG4gICAgICBwZW5kaW5nVmVyaWZ5ID0gbnVsbFxyXG4gICAgICBsZXQgdW5kb25lID0gZmFsc2VcclxuICAgICAgaWYgKHBlbmQgIT09IG51bGwpIHtcclxuICAgICAgICBpZiAobGFzdEluamVjdGVkUGlkID09PSBwZW5kKSBsYXN0SW5qZWN0ZWRQaWQgPSBudWxsXHJcbiAgICAgICAgdHJ5IHtcclxuICAgICAgICAgIHVuZG9uZSA9IChhd2FpdCB3ZWJ1aS51bmxvYWQocGVuZCkpLm9rXHJcbiAgICAgICAgfSBjYXRjaCAoZXJyb3IpIHtcclxuICAgICAgICAgIGxvZy53YXJuKCdcdTY0QTRcdTk1MDBcdTYzQTVcdTUxNjVcdTU5MzFcdThEMjVcdUZGMUEnLCAoZXJyb3IgYXMgRXJyb3IpLm1lc3NhZ2UpXHJcbiAgICAgICAgfVxyXG4gICAgICB9XHJcbiAgICAgIGNvbnN0IHRhaWwgPSBwZW5kID09PSBudWxsID8gJycgOiB1bmRvbmUgPyAnXHVGRjBDXHU1RTc2XHU2NEE0XHU5NTAwXHU0RTg2XHU2M0E1XHU1MTY1JyA6IGBcdUZGMUJwaWQgJHtwZW5kfSBcdTc2ODRcdTYzQTVcdTUxNjVcdTY0QTRcdTRFMERcdTYzODlcdUZGMENcdTkxQ0RcdTU0MkZcdTkwQTNcdTRFMkEgUVEgXHU1QzMxXHU2Q0ExXHU0RTg2YFxyXG4gICAgICByZXR1cm4gcmVjb3JkKGZhbHNlLCBgXHU4RkRFXHU0RTBBXHU3Njg0XHU2NjJGICR7dWluIHx8ICdcdTY3MkFcdTc3RTVcdTUzRjcnfVx1RkYwQ1x1NEUwRFx1NjYyRlx1NjczQVx1NTY2OFx1NEVCQVx1NTNGNyAke2JvdH1cdUZGMENcdTVERjJcdTY1QURcdTVGMDBcdTRFMERcdTc1Mjgke3RhaWx9YCkub2tcclxuICAgIH0sXHJcbiAgICBsb2dpblN0YXRlKCk6IHsgb2s6IGJvb2xlYW47IG1lc3NhZ2U6IHN0cmluZzsgY29kZTogc3RyaW5nIH0ge1xyXG4gICAgICByZXR1cm4gd2VidWkubG9naW5TdGF0ZSgpXHJcbiAgICB9LFxyXG4gICAgcGFzc3dvcmQoKTogc3RyaW5nIHtcclxuICAgICAgcmV0dXJuIG9wdGlvbnMucGFzc3dvcmQoKVxyXG4gICAgfSxcclxuICAgIGFzeW5jIHJlc2V0UGFzc3dvcmQoKTogUHJvbWlzZTxTbm93THVtYVJlc3VsdD4ge1xyXG4gICAgICBjb25zdCBpbnN0ID0gZGV0ZWN0SW5zdGFsbChkaXIoKSlcclxuICAgICAgaWYgKCFpbnN0Lmluc3RhbGxlZCkgcmV0dXJuIHsgb2s6IGZhbHNlLCBtZXNzYWdlOiBpbnN0LnJlYXNvbiB9XHJcbiAgICAgIGlmIChjaGlsZCkge1xyXG4gICAgICAgIHRyeSB7XHJcbiAgICAgICAgICBjaGlsZC5raWxsKClcclxuICAgICAgICB9IGNhdGNoIHtcclxuICAgICAgICAgIC8vIFx1NURGMlx1N0VDRlx1OTAwMFx1NEU4NlxyXG4gICAgICAgIH1cclxuICAgICAgfSBlbHNlIGlmIChhd2FpdCB3ZWJ1aS5ydW5uaW5nKCkpIHtcclxuICAgICAgICAvLyBcdTRFMERcdTY2MkZcdTYzRDJcdTRFRjZcdTU0MkZcdTUyQThcdTc2ODRcdUZGMUFcdTc4NkVcdThCQTRcdTUzNjBcdTc3NDBcdTYzQTdcdTUyMzZcdTUzRjBcdTdBRUZcdTUzRTNcdTc2ODRcdTVDMzFcdTY2MkZcdTkxNERcdTdGNkVcdTc2RUVcdTVGNTVcdTkxQ0NcdTkwQTNcdTRFRkRcdUZGMENcdTYyNERcdTY1NjJcdTUwNUNcdTVCODNcclxuICAgICAgICBjb25zdCBwaWQgPSBhd2FpdCBmaW5kUnVubmluZ1BpZCgpXHJcbiAgICAgICAgaWYgKCFwaWQpIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogJ1x1NjcwOVx1NEUwMFx1NEUyQSBTbm93THVtYSBcdTU3MjhcdThGRDBcdTg4NENcdUZGMENcdTRGNDZcdTRFMERcdTY2MkZcdTkxNERcdTdGNkVcdTc2RUVcdTVGNTVcdTkxQ0NcdTkwQTNcdTRFRkRcdUZGMENcdTZDQTFcdTZDRDVcdTY2RkZcdTRGNjBcdTkxQ0RcdTdGNkUnIH1cclxuICAgICAgICB0cnkge1xyXG4gICAgICAgICAgcHJvY2Vzcy5raWxsKHBpZClcclxuICAgICAgICB9IGNhdGNoIChlcnJvcikge1xyXG4gICAgICAgICAgcmV0dXJuIHsgb2s6IGZhbHNlLCBtZXNzYWdlOiBgXHU1MDVDXHU0RTBEXHU2Mzg5XHU2QjYzXHU1NzI4XHU4RkQwXHU4ODRDXHU3Njg0IFNub3dMdW1hXHVGRjFBJHsoZXJyb3IgYXMgRXJyb3IpLm1lc3NhZ2V9YCB9XHJcbiAgICAgICAgfVxyXG4gICAgICB9XHJcbiAgICAgIGZvciAobGV0IGkgPSAwOyBpIDwgMjAgJiYgKGF3YWl0IHdlYnVpLnJ1bm5pbmcoKSk7IGkgKz0gMSkgYXdhaXQgc2xlZXAoNTAwKVxyXG4gICAgICB0cnkge1xyXG4gICAgICAgIHVubGlua1N5bmMoam9pbihpbnN0LmRpciwgJ2NvbmZpZycsICd3ZWJ1aS5qc29uJykpXHJcbiAgICAgIH0gY2F0Y2gge1xyXG4gICAgICAgIC8vIFx1NjcyQ1x1Njc2NVx1NUMzMVx1NkNBMVx1NjcwOVxyXG4gICAgICB9XHJcbiAgICAgIHdlYnVpLnJlc2V0VG9rZW4oKVxyXG4gICAgICBvcHRpb25zLnNhdmVQYXNzd29yZChnZW5lcmF0ZVBhc3N3b3JkKCksIHRydWUpXHJcbiAgICAgIHJldHVybiBzdGFydE9uY2UoKVxyXG4gICAgfSxcclxuICAgIGhlYWxNaXNzaW5nUGFzc3dvcmQsXHJcbiAgICByZXNldCgpOiB2b2lkIHtcclxuICAgICAgbGFzdEF0dGFjaCA9IHsgYXQ6IDAsIG9rOiBmYWxzZSwgbWVzc2FnZTogJycgfVxyXG4gICAgICBwZW5kaW5nVmVyaWZ5ID0gbnVsbFxyXG4gICAgICBsYXN0SW5qZWN0ZWRQaWQgPSBudWxsXHJcbiAgICAgIGJvdE5pY2tuYW1lID0gJydcclxuICAgICAgYm90Tmlja25hbWVGb3IgPSAnJ1xyXG4gICAgICBsYXN0UmVjb25jaWxlQXQgPSAwXHJcbiAgICAgIHdlYnVpLnJlc2V0VG9rZW4oKVxyXG4gICAgICBsb2cuaW5mbygnXHU1REYyXHU2RTA1XHU3QTdBIFNub3dMdW1hIFx1NEYxQVx1OEJERFx1N0YxM1x1NUI1OCcpXHJcbiAgICB9LFxyXG4gICAgZGlzcG9zZSgpOiB2b2lkIHtcclxuICAgICAgY29uc3QgcHJvYyA9IGNoaWxkXHJcbiAgICAgIGNoaWxkID0gbnVsbFxyXG4gICAgICBpZiAoIXByb2MgfHwgcHJvYy5leGl0Q29kZSAhPT0gbnVsbCkgcmV0dXJuXHJcbiAgICAgIHRyeSB7XHJcbiAgICAgICAgcHJvYy5raWxsKClcclxuICAgICAgICBsb2cuaW5mbygnXHU2M0QyXHU0RUY2XHU2NTM2XHU1QzNFXHVGRjFBXHU1REYyXHU1MDVDXHU2Mzg5XHU4MUVBXHU1REYxXHU1NDJGXHU1MkE4XHU3Njg0IFNub3dMdW1hJylcclxuICAgICAgfSBjYXRjaCB7XHJcbiAgICAgICAgLy8gXHU4RkRCXHU3QTBCXHU1REYyXHU3RUNGXHU4MUVBXHU1REYxXHU5MDAwXHU1MUZBXHU0RTg2XHJcbiAgICAgIH1cclxuICAgIH0sXHJcbiAgICBnZXQgb3duc1Byb2Nlc3MoKTogYm9vbGVhbiB7XHJcbiAgICAgIHJldHVybiBCb29sZWFuKGNoaWxkKVxyXG4gICAgfSxcclxuICAgIGdldCBsYXN0QXR0YWNoKCk6IEF0dGFjaFJlc3VsdCB7XHJcbiAgICAgIHJldHVybiBsYXN0QXR0YWNoXHJcbiAgICB9LFxyXG4gICAgZ2V0IGJvdE5pY2tuYW1lKCk6IHN0cmluZyB7XHJcbiAgICAgIHJldHVybiBib3ROaWNrbmFtZVxyXG4gICAgfSxcclxuICAgIGdldCB3ZWJ1aVVybCgpOiBzdHJpbmcge1xyXG4gICAgICByZXR1cm4gYCR7d2VidWkuYmFzZSgpfS9gXHJcbiAgICB9LFxyXG4gIH1cclxufVxyXG4iLCAiLy8gTHVtYSBcdTAwQjcgU25vd0x1bWEgXHU2M0E3XHU1MjM2XHU1M0YwXHVGRjA4V2ViVUlcdUZGMDlcdTVCQTJcdTYyMzdcdTdBRUZcdUZGMUFcdTc2N0JcdTVGNTVcdTYzNjIgdG9rZW5cdTMwMDFcdThCRkIgUVEgXHU4RkRCXHU3QTBCXHU1MjE3XHU4ODY4XHUzMDAxXHU2Q0U4XHU1MTY1IC8gXHU2NEE0XHU5NTAwXHU2Q0U4XHU1MTY1XHUzMDAyXHJcbi8vXHJcbi8vIFx1NTNFQVx1NTcyOCAxMjcuMC4wLjE6PHdlYnVpUG9ydD4gXHU0RTBBXHU1NDhDXHU2NzJDXHU2NzNBXHU3Njg0IFNub3dMdW1hIFx1OEJGNFx1OEJERFx1RkYwQ1x1NEUwRFx1NzhCMFx1NUI4M1x1NzY4NFx1NzUyOFx1NjIzN1x1NTM0Rlx1OEJBRVx1RkYwOFx1NTQwQ1x1NjEwRlx1NEUwRVx1NTQyNlx1NzUzMVx1NEUzQlx1NEVCQVx1NTFCM1x1NUI5QVx1RkYwOVx1MzAwMlxyXG4vLyBcdTVCQzZcdTc4MDFcdTc1MzFcdTYzRDJcdTRFRjZcdTc1MUZcdTYyMTBcdTVFNzZcdTRGRERcdTVCNThcdUZGMDhcdTdCMkNcdTRFMDBcdTZCMjFcdTU0MkZcdTUyQTggU25vd0x1bWEgXHU2NUY2XHU5MDFBXHU4RkM3IFNOT1dMVU1BX1dFQlVJX0JPT1RTVFJBUF9QQVNTV09SRCBcdTRFQTRcdTdFRDlcdTVCODNcdUZGMDlcdUZGMENcclxuLy8gXHU2MjQwXHU0RUU1XHU4RkQ5XHU5MUNDXHU1M0VBXHU3QkExXHUzMDBDXHU2MkZGXHU1QkM2XHU3ODAxXHU2MzYyIHRva2VuXHUzMDBEXHVGRjBDdG9rZW4gXHU4RkM3XHU2NzFGXHU2MjE2XHU1QkM2XHU3ODAxXHU1M0Q4XHU0RTg2XHU1QzMxXHU5MUNEXHU2NUIwXHU3NjdCXHU1RjU1XHUzMDAyXHJcblxyXG5pbXBvcnQgeyByZWdpc3RlclNlY3JldCB9IGZyb20gJy4uLy4uL2NvcmUvcmVkYWN0LmpzJ1xyXG5cclxuLyoqIFx1NjNBN1x1NTIzNlx1NTNGMFx1OTFDQ1x1NEUwMFx1NEUyQSBRUSBcdThGREJcdTdBMEJcdTc2ODRcdTcyQjZcdTYwMDFcdUZGMDhcdTVCNTdcdTZCQjVcdTg4QzFcdTUyNkFcdTgxRUEgL2FwaS9wcm9jZXNzZXNcdUZGMDlcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBTbm93THVtYVByb2Nlc3Mge1xyXG4gIC8qKiBcdThGREJcdTdBMEJcdTUzRjdcdTMwMDIgKi9cclxuICBwaWQ6IG51bWJlclxyXG4gIC8qKiBcdThGREJcdTdBMEJcdTU0MERcdUZGMDhcdTRFMDBcdTgyMkNcdTY2MkYgUVEuZXhlXHVGRjA5XHUzMDAyICovXHJcbiAgbmFtZTogc3RyaW5nXHJcbiAgLyoqIFNub3dMdW1hIFx1NURGMlx1N0VDRlx1NjI4QVx1OEZEOVx1NEUyQVx1OEZEQlx1N0EwQiBob29rIFx1NEUwQVx1NEU4Nlx1MzAwMiAqL1xyXG4gIGluamVjdGVkOiBib29sZWFuXHJcbiAgLyoqIGhvb2sgXHU0RTRCXHU1NDBFXHU3Njg0XHU4RkRFXHU2M0E1XHU2NjJGXHU1NDI2XHU2QjYzXHU1RTM4XHUzMDAyICovXHJcbiAgY29ubmVjdGVkOiBib29sZWFuXHJcbiAgLyoqIFx1OEZEOVx1NEUyQVx1OEZEQlx1N0EwQlx1OTFDQ1x1NzY4NCBRUSBcdTVERjJcdTdFQ0ZcdTc2N0JcdTVGNTVcdTMwMDIgKi9cclxuICBsb2dnZWRJbjogYm9vbGVhblxyXG4gIC8qKiBTbm93THVtYSBcdTdFRDlcdTc2ODRcdTUzOUZcdTU5Q0JcdTcyQjZcdTYwMDFcdTY1ODdcdTVCNTdcdTMwMDIgKi9cclxuICBzdGF0dXM6IHN0cmluZ1xyXG4gIC8qKiBTbm93THVtYSBcdTdFRDlcdTc2ODRcdTk1MTlcdThCRUZcdUZGMDhcdTZDQTFcdTY3MDlcdTVDMzFcdTY2MkZcdTdBN0FcdTRFMzJcdUZGMDlcdTMwMDIgKi9cclxuICBlcnJvcjogc3RyaW5nXHJcbiAgLyoqIFx1NzY3Qlx1NUY1NVx1NzY4NCBRUSBcdTUzRjdcdUZGMUJcdThCQTRcdTRFMERcdTUxRkFcdTY3NjVcdTY2MkZcdTdBN0FcdTRFMzJcdTMwMDIgKi9cclxuICB1aW46IHN0cmluZ1xyXG4gIC8qKiBcdTY2MzVcdTc5RjBcdTMwMDIgKi9cclxuICBuaWNrbmFtZTogc3RyaW5nXHJcbn1cclxuXHJcbi8qKiBcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQTJcdTYyMzdcdTdBRUZcdTk3MDBcdTg5ODFcdTc2ODRcdThGOTNcdTUxNjVcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBTbm93THVtYVdlYlVpT3B0aW9ucyB7XHJcbiAgLyoqIFx1NjNBN1x1NTIzNlx1NTNGMFx1N0FFRlx1NTNFM1x1RkYwOFx1NzNCMFx1NTNENlx1RkYwQ1x1OTc2Mlx1Njc3Rlx1NjUzOVx1NEU4Nlx1NEUwRFx1NzUyOFx1OTFDRFx1NUVGQVx1RkYwOVx1MzAwMiAqL1xyXG4gIHBvcnQ6ICgpID0+IG51bWJlclxyXG4gIC8qKiBcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQzZcdTc4MDFcdUZGMDhcdTczQjBcdTUzRDZcdUZGMDlcdTMwMDIgKi9cclxuICBwYXNzd29yZDogKCkgPT4gc3RyaW5nXHJcbn1cclxuXHJcbi8qKiBcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQTJcdTYyMzdcdTdBRUZcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBTbm93THVtYVdlYlVpIHtcclxuICAvKiogXHU2M0E3XHU1MjM2XHU1M0YwXHU1NzMwXHU1NzQwXHVGRjA4XHU5NzYyXHU2NzdGXHU0RTBBXHUzMDBDXHU2MjUzXHU1RjAwXHU2M0E3XHU1MjM2XHU1M0YwXHUzMDBEXHU3NTI4XHVGRjA5XHUzMDAyICovXHJcbiAgYmFzZSgpOiBzdHJpbmdcclxuICAvKiogXHU3NjdCXHU1RjU1XHU2MzYyIHRva2VuXHVGRjFCXHU2Q0ExXHU1QkM2XHU3ODAxIC8gXHU1QkM2XHU3ODAxXHU0RTBEXHU1QkY5XHU0RjFBXHU2MjlCXHU5NTE5XHUzMDAyICovXHJcbiAgbG9naW4oKTogUHJvbWlzZTxzdHJpbmc+XHJcbiAgLyoqIFx1NjNBN1x1NTIzNlx1NTNGMFx1OEZEQlx1N0EwQlx1NjYyRlx1NTQyNlx1NTcyOFx1RkYwOFx1ODBGRFx1NTZERSAvYXBpL3N0YXR1cyBcdTVDMzFcdTdCOTdcdUZGMDlcdTMwMDIgKi9cclxuICBydW5uaW5nKCk6IFByb21pc2U8Ym9vbGVhbj5cclxuICAvKiogXHU2NzAwXHU4RkQxXHU0RTAwXHU2QjIxXHU1REYyXHU3N0U1XHU3Njg0XHU3NjdCXHU1RjU1XHU3RUQzXHU4QkJBXHVGRjA4XHU1M0VBXHU4QkZCXHU3RjEzXHU1QjU4XHVGRjBDXHU0RTBEXHU0RjFBXHU4OUU2XHU1M0QxXHU3NzFGXHU1QjlFXHU3NjdCXHU1RjU1XHVGRjA5XHUzMDAyICovXHJcbiAgbG9naW5TdGF0ZSgpOiB7IG9rOiBib29sZWFuOyBtZXNzYWdlOiBzdHJpbmc7IGNvZGU6IHN0cmluZyB9XHJcbiAgLyoqIFx1NjI0Qlx1OTFDQ1x1NjcwOVx1NkNBMVx1NjcwOVx1OEZEOFx1NTcyOFx1NjcwOVx1NjU0OFx1NjcxRlx1NTE4NVx1NzY4NFx1NzY3Qlx1NUY1NSB0b2tlblx1RkYwOFx1NTQwRVx1NTNGMFx1NUJGOVx1OEQyNlx1NjM2RVx1NkI2NFx1NTFCM1x1NUI5QVx1ODBGRFx1NEUwRFx1ODBGRFx1NjdFNVx1OEZEQlx1N0EwQlx1NTIxN1x1ODg2OFx1RkYxQlx1NkNBMSB0b2tlbiBcdTVDMzFcdThERjNcdThGQzdcdUZGMENcdTdFRERcdTRFMERcdTg5RTZcdTUzRDFcdTc2N0JcdTVGNTVcdUZGMDlcdTMwMDIgKi9cclxuICBoYXNUb2tlbigpOiBib29sZWFuXHJcbiAgLyoqIFx1OEJGQiBRUSBcdThGREJcdTdBMEJcdTUyMTdcdTg4NjhcdTMwMDIgKi9cclxuICBwcm9jZXNzZXMoKTogUHJvbWlzZTxTbm93THVtYVByb2Nlc3NbXT5cclxuICAvKipcclxuICAgKiBcdThCQTkgU25vd0x1bWEgXHU5MUNEXHU2NUIwXHU2M0EyXHU2RDRCXHU2N0QwXHU0RTJBXHU4RkRCXHU3QTBCXHU3NjdCXHU1RjU1XHU3Njg0XHU4RDI2XHU1M0Y3XHVGRjA4XHU0RjFBXHU1RjNBXHU1MjM2XHU0RjVDXHU1RTlGXHU1QjgzXHU3Njg0XHU4RDI2XHU1M0Y3XHU3RjEzXHU1QjU4XHVGRjA5XHVGRjBDXHU4RkQ0XHU1NkRFXHU2NzAwXHU2NUIwXHU3Njg0XHU4RkRCXHU3QTBCXHU0RkUxXHU2MDZGXHUzMDAyXHJcbiAgICogQHBhcmFtIHBpZCBcdThGREJcdTdBMEJcdTUzRjdcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY3MDBcdTY1QjBcdThGREJcdTdBMEJcdTRGRTFcdTYwNkZcdUZGMUJcdTYzQTdcdTUyMzZcdTUzRjBcdTZDQTFcdTdFRDlcdTU2REVcdTY3NjVcdTY1RjZcdTY2MkYgbnVsbFx1MzAwMlxyXG4gICAqL1xyXG4gIHJlZnJlc2hQcm9jZXNzKHBpZDogbnVtYmVyKTogUHJvbWlzZTxTbm93THVtYVByb2Nlc3MgfCBudWxsPlxyXG4gIC8qKiBcdTdFRDlcdTY3RDBcdTRFMkFcdThGREJcdTdBMEJcdTZDRThcdTUxNjUgaG9va1x1MzAwMiAqL1xyXG4gIGxvYWQocGlkOiBudW1iZXIpOiBQcm9taXNlPHsgb2s6IGJvb2xlYW47IG1lc3NhZ2U6IHN0cmluZyB9PlxyXG4gIC8qKiBcdTY0QTRcdTk1MDBcdTY3RDBcdTRFMkFcdThGREJcdTdBMEJcdTc2ODRcdTZDRThcdTUxNjVcdTMwMDIgKi9cclxuICB1bmxvYWQocGlkOiBudW1iZXIpOiBQcm9taXNlPHsgb2s6IGJvb2xlYW47IG1lc3NhZ2U6IHN0cmluZyB9PlxyXG4gIC8qKiBcdTVGRDhcdTYzODlcdTdGMTNcdTVCNThcdTc2ODQgdG9rZW5cdUZGMDhcdTkxQ0RcdTU0MkYgU25vd0x1bWEgLyBcdTY1MzlcdTVCQzZcdTc4MDFcdTU0MEVcdThDMDNcdTc1MjhcdUZGMDlcdTMwMDIgKi9cclxuICByZXNldFRva2VuKCk6IHZvaWRcclxufVxyXG5cclxuLyoqIHRva2VuIFx1NjcwOVx1NjU0OFx1NjcxRlx1RkYxQTMwIFx1NTIwNlx1OTQ5Rlx1NUMzMVx1OTFDRFx1NjVCMFx1NzY3Qlx1NUY1NVx1NEUwMFx1NkIyMVx1RkYwQ1x1OTA3Rlx1NTE0RFx1NjJGRlx1Nzc0MFx1OEZDN1x1NjcxRiB0b2tlbiBcdTRFMDBcdTc2RjQgNDAxXHUzMDAyICovXHJcbmNvbnN0IFRPS0VOX1RUTCA9IDMwICogNjBfMDAwXHJcblxyXG4vKiogXHU3NjdCXHU1RjU1XHU1OTMxXHU4RDI1XHU1NDBFXHU3Njg0XHU1QzAxXHU5NTAxXHVGRjFBXHU1NDBDXHU0RTAwXHU1QkM2XHU3ODAxXHUzMDAxXHU1MUI3XHU1Mzc0XHU2Q0ExXHU1MjMwXHU0RTRCXHU1MjREXHU0RTBEXHU1MThEXHU2MjUzIC9hcGkvbG9naW5cdUZGMDhcdTk2MzJcdTZCNjJcdTYyOEFcdTVDMURcdThCRDVcdTZCMjFcdTY1NzBcdTgwMTdcdTUxNDlcdUZGMDlcdTMwMDIgKi9cclxuaW50ZXJmYWNlIExvZ2luQmxvY2sge1xyXG4gIC8qKiBcdTg5RTZcdTUzRDFcdTVDMDFcdTk1MDFcdTY1RjZcdTc2ODRcdTVCQzZcdTc4MDFcdUZGMUFcdTVCQzZcdTc4MDFcdTYzNjJcdTRFODZcdTVDMzFcdTgxRUFcdTUyQThcdTg5RTNcdTk2NjRcdTMwMDIgKi9cclxuICBwYXNzd29yZDogc3RyaW5nXHJcbiAgLyoqIFx1NUMwMVx1OTUwMVx1NTM5Rlx1NTZFMFx1NTIwNlx1N0M3Qlx1RkYwOFx1NEUwRSBTbm93THVtYVdlYlVpRXJyb3IuY29kZSBcdTRFMDBcdTgxRjRcdUZGMDlcdTMwMDIgKi9cclxuICBjb2RlOiBzdHJpbmdcclxuICAvKiogXHU3RUQ5XHU0RTNCXHU0RUJBXHU3NzBCXHU3Njg0XHU4QkY0XHU2NjBFXHUzMDAyICovXHJcbiAgbWVzc2FnZTogc3RyaW5nXHJcbiAgLyoqIFx1ODlFM1x1OTY2NFx1NjVGNlx1OTVGNFx1RkYwOFx1NkJFQlx1NzlEMlx1RkYwOVx1RkYxQkluZmluaXR5ID0gXHU3QjQ5XHU1QkM2XHU3ODAxXHU1M0Q4XHU2NkY0XHU2MjE2IHJlc2V0VG9rZW4gXHU2MjREXHU4OUUzXHU5NjY0XHUzMDAyICovXHJcbiAgdW50aWw6IG51bWJlclxyXG59XHJcblxyXG4vKiogXHU2M0E3XHU1MjM2XHU1M0YwXHU2M0E1XHU1M0UzXHU4QzAzXHU3NTI4XHU1OTMxXHU4RDI1XHVGRjFBc3RhdHVzIFx1NjYyRiBIVFRQIFx1NzJCNlx1NjAwMVx1NzgwMVx1RkYwQ2NvZGUgXHU2NjJGXHU2M0QyXHU0RUY2XHU4MUVBXHU1REYxXHU3Njg0XHU1MjA2XHU3QzdCXHUzMDAyICovXHJcbmV4cG9ydCBjbGFzcyBTbm93THVtYVdlYlVpRXJyb3IgZXh0ZW5kcyBFcnJvciB7XHJcbiAgcmVhZG9ubHkgc3RhdHVzOiBudW1iZXJcclxuICByZWFkb25seSBjb2RlOiBzdHJpbmdcclxuXHJcbiAgLyoqXHJcbiAgICogQHBhcmFtIG1lc3NhZ2UgXHU3RUQ5XHU0RTNCXHU0RUJBXHU3NzBCXHU3Njg0XHU4QkY0XHU2NjBFXHUzMDAyXHJcbiAgICogQHBhcmFtIG9wdGlvbnMuc3RhdHVzIEhUVFAgXHU3MkI2XHU2MDAxXHU3ODAxXHVGRjA4MCA9IFx1NjgzOVx1NjcyQ1x1NkNBMVx1OEZERVx1NEUwQVx1RkYwOVx1MzAwMlxyXG4gICAqIEBwYXJhbSBvcHRpb25zLmNvZGUgXHU1MjA2XHU3QzdCXHVGRjFBbm8tcGFzc3dvcmQgLyBtdXN0LWNoYW5nZSAvIHVuYXV0aG9yaXplZCAvIGxvY2tlZCAvIHN0YWxlIC8gb2ZmbGluZVx1MzAwMlxyXG4gICAqL1xyXG4gIGNvbnN0cnVjdG9yKG1lc3NhZ2U6IHN0cmluZywgb3B0aW9uczogeyBzdGF0dXM/OiBudW1iZXI7IGNvZGU/OiBzdHJpbmcgfSA9IHt9KSB7XHJcbiAgICBzdXBlcihtZXNzYWdlKVxyXG4gICAgdGhpcy5uYW1lID0gJ1Nub3dMdW1hV2ViVWlFcnJvcidcclxuICAgIHRoaXMuc3RhdHVzID0gb3B0aW9ucy5zdGF0dXMgPz8gMFxyXG4gICAgdGhpcy5jb2RlID0gb3B0aW9ucy5jb2RlID8/ICcnXHJcbiAgfVxyXG59XHJcblxyXG4vKipcclxuICogXHU2MjhBXHU0RTAwXHU0RTJBIC9hcGkvcHJvY2Vzc2VzIFx1Njc2MVx1NzZFRVx1ODhDMVx1NTI2QVx1NjIxMFx1OTc2Mlx1Njc3Rlx1NzUyOFx1NzY4NFx1N0VEM1x1Njc4NFx1MzAwMlxyXG4gKiBAcGFyYW0gaXRlbSBcdTYzQTdcdTUyMzZcdTUzRjBcdThGRDRcdTU2REVcdTc2ODRcdTUzOUZcdTU5Q0JcdTY3NjFcdTc2RUVcdTMwMDJcclxuICogQHJldHVybnMgXHU4RkRCXHU3QTBCXHU0RkUxXHU2MDZGXHVGRjFCXHU0RTBEXHU2NjJGXHU1QkY5XHU4QzYxXHU2MjE2IHBpZCBcdTRFMERcdTU0MDhcdTZDRDVcdTY1RjZcdTdFRDkgbnVsbFx1MzAwMlxyXG4gKi9cclxuZnVuY3Rpb24gdG9Qcm9jZXNzKGl0ZW06IHVua25vd24pOiBTbm93THVtYVByb2Nlc3MgfCBudWxsIHtcclxuICBpZiAoIWl0ZW0gfHwgdHlwZW9mIGl0ZW0gIT09ICdvYmplY3QnKSByZXR1cm4gbnVsbFxyXG4gIGNvbnN0IHJhdyA9IGl0ZW0gYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj5cclxuICBjb25zdCBwaWQgPSBOdW1iZXIocmF3LnBpZCkgfHwgMFxyXG4gIGlmIChwaWQgPD0gMCkgcmV0dXJuIG51bGxcclxuICBjb25zdCBhY2NvdW50ID0gKHJhdy5hY2NvdW50ICYmIHR5cGVvZiByYXcuYWNjb3VudCA9PT0gJ29iamVjdCcgPyByYXcuYWNjb3VudCA6IHt9KSBhcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPlxyXG4gIC8vIFNub3dMdW1hIFx1OEJBNFx1NEUwRFx1NTFGQVx1NTNGN1x1NjVGNlx1NTNFRlx1ODBGRFx1N0VEOSBudWxsIC8gJycgLyAnMCdcdUZGMUFcdTdFREZcdTRFMDBcdTYzMDlcdTdBN0FcdTRFMzJcdTU5MDRcdTc0MDZcdUZGMENcdTUyMkJcdTVGNTNcdTYyMTBcdTc3MUZcdTVCOUVcdThEMjZcdTUzRjdcclxuICBjb25zdCByYXdVaW4gPSBTdHJpbmcoYWNjb3VudC51aW4gPz8gcmF3LnVpbiA/PyAnJykudHJpbSgpXHJcbiAgcmV0dXJuIHtcclxuICAgIHBpZCxcclxuICAgIG5hbWU6IHR5cGVvZiByYXcubmFtZSA9PT0gJ3N0cmluZycgPyByYXcubmFtZSA6ICcnLFxyXG4gICAgaW5qZWN0ZWQ6IHJhdy5pbmplY3RlZCA9PT0gdHJ1ZSxcclxuICAgIGNvbm5lY3RlZDogcmF3LmNvbm5lY3RlZCA9PT0gdHJ1ZSxcclxuICAgIGxvZ2dlZEluOiByYXcubG9nZ2VkSW4gPT09IHRydWUsXHJcbiAgICBzdGF0dXM6IHR5cGVvZiByYXcuc3RhdHVzID09PSAnc3RyaW5nJyA/IHJhdy5zdGF0dXMgOiAnJyxcclxuICAgIGVycm9yOiB0eXBlb2YgcmF3LmVycm9yID09PSAnc3RyaW5nJyA/IHJhdy5lcnJvciA6ICcnLFxyXG4gICAgdWluOiByYXdVaW4gPT09ICcwJyA/ICcnIDogcmF3VWluLFxyXG4gICAgbmlja25hbWU6IHR5cGVvZiBhY2NvdW50Lm5pY2tuYW1lID09PSAnc3RyaW5nJyA/IGFjY291bnQubmlja25hbWUgOiAnJyxcclxuICB9XHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTUyMUJcdTVFRkFcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQTJcdTYyMzdcdTdBRUZcdTMwMDJcclxuICogQHBhcmFtIG9wdGlvbnMgXHU4OUMxIFNub3dMdW1hV2ViVWlPcHRpb25zXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NUJBMlx1NjIzN1x1N0FFRlx1NUI5RVx1NEY4Qlx1RkYwOHRva2VuIFx1N0YxM1x1NUI1OFx1NTcyOFx1OTVFRFx1NTMwNVx1OTFDQ1x1RkYwOVx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIGNyZWF0ZVNub3dMdW1hV2ViVWkob3B0aW9uczogU25vd0x1bWFXZWJVaU9wdGlvbnMpOiBTbm93THVtYVdlYlVpIHtcclxuICBjb25zdCB7IHBvcnQsIHBhc3N3b3JkIH0gPSBvcHRpb25zXHJcbiAgbGV0IHRva2VuID0gJydcclxuICBsZXQgdG9rZW5BdCA9IDBcclxuICBsZXQgdG9rZW5QYXNzd29yZCA9ICcnXHJcbiAgLyoqIFx1NkI2M1x1NTcyOFx1OEZEQlx1ODg0Q1x1NzY4NFx1NzY3Qlx1NUY1NVx1RkYwOFx1NUU3Nlx1NTNEMVx1OEMwM1x1NzUyOFx1NTE3MVx1NEVBQlx1NUI4M1x1RkYwQ1x1OTA3Rlx1NTE0RFx1NTQwQ1x1NjVGNlx1NjI1M1x1NTk3RFx1NTFFMFx1NkIyMSAvYXBpL2xvZ2luXHVGRjA5XHUzMDAyICovXHJcbiAgbGV0IGluZmxpZ2h0OiBQcm9taXNlPHN0cmluZz4gfCBudWxsID0gbnVsbFxyXG4gIC8qKiBcdTc2N0JcdTVGNTVcdTU5MzFcdThEMjVcdTU0MEVcdTc2ODRcdTVDMDFcdTk1MDFcdUZGMUJcdTVCQzZcdTc4MDFcdTYzNjJcdTRFODZcdTYyMTYgcmVzZXRUb2tlbiBcdTRFNEJcdTUyNERcdTRFMERcdTUxOERcdTVDMURcdThCRDVcdTMwMDIgKi9cclxuICBsZXQgYmxvY2tlZDogTG9naW5CbG9jayB8IG51bGwgPSBudWxsXHJcbiAgLyoqIFx1NjcwMFx1OEZEMVx1NEUwMFx1NkIyMVx1NURGMlx1NzdFNVx1NzY4NFx1NzY3Qlx1NUY1NVx1N0VEM1x1OEJCQVx1RkYwOFx1OTc2Mlx1Njc3Rlx1NzJCNlx1NjAwMVx1NTNFQVx1OEJGQlx1NUI4M1x1RkYwQ1x1NEUwRFx1NTE4RFx1OEY2RVx1OEJFMlx1ODlFNlx1NTNEMVx1NzY3Qlx1NUY1NVx1RkYwOVx1MzAwMiAqL1xyXG4gIGxldCBsYXN0OiB7IG9rOiBib29sZWFuOyBtZXNzYWdlOiBzdHJpbmc7IGNvZGU6IHN0cmluZyB9ID0ge1xyXG4gICAgb2s6IGZhbHNlLFxyXG4gICAgbWVzc2FnZTogJ1x1OEZEOFx1NkNBMVx1OUE4Q1x1OEJDMVx1NjNBN1x1NTIzNlx1NTNGMFx1NzY3Qlx1NUY1NVx1RkYxQlx1NzBCOVx1MzAwQ1x1NjNBNVx1NTE2NVx1MzAwRFx1NjIxNlx1MzAwQ1x1NzcwQlx1NzcwQlx1NjcwOVx1NTRFQVx1NEU5QiBRUSBcdThGREJcdTdBMEJcdTMwMERcdTY1RjZcdTYyNERcdTRGMUFcdTc2N0JcdTVGNTUnLFxyXG4gICAgY29kZTogJ3Vua25vd24nLFxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU2M0E3XHU1MjM2XHU1M0YwXHU2ODM5XHU1NzMwXHU1NzQwXHUzMDAyXHJcbiAgICogQHJldHVybnMgaHR0cDovLzEyNy4wLjAuMTo8cG9ydD5cdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBiYXNlKCk6IHN0cmluZyB7XHJcbiAgICByZXR1cm4gYGh0dHA6Ly8xMjcuMC4wLjE6JHtwb3J0KCl9YFxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU0RUNFIDQyOSBcdTU0Q0RcdTVFOTRcdTkxQ0NcdTdCOTdcdTUxRkFcdTg5ODFcdTdCNDlcdTU5MUFcdTVDMTFcdTc5RDJcdUZGMUFcdTRGMThcdTUxNDggUmV0cnktQWZ0ZXJcdUZGMENcdTUxNzZcdTZCMjFcdThCRkJcdTYzRDBcdTc5M0FcdTkxQ0NcdTc2ODRcdTMwMENOIFx1NzlEMlx1MzAwRFx1MzAwMlxyXG4gICAqIEBwYXJhbSByZXNwb25zZSBcdTU5MzFcdThEMjVcdTU0Q0RcdTVFOTRcdTMwMDJcclxuICAgKiBAcGFyYW0gbWVzc2FnZSBTbm93THVtYSBcdTdFRDlcdTc2ODRcdTYzRDBcdTc5M0FcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTUxQjdcdTUzNzRcdTc5RDJcdTY1NzBcdUZGMDhcdTgxRjNcdTVDMTEgMVx1RkYwOVx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIGxvY2tTZWNvbmRzKHJlc3BvbnNlOiBSZXNwb25zZSwgbWVzc2FnZTogc3RyaW5nKTogbnVtYmVyIHtcclxuICAgIGNvbnN0IGhlYWRlciA9IHJlc3BvbnNlLmhlYWRlcnMuZ2V0KCdyZXRyeS1hZnRlcicpXHJcbiAgICBpZiAoaGVhZGVyKSB7XHJcbiAgICAgIGNvbnN0IHNlY29uZHMgPSBOdW1iZXIoaGVhZGVyKVxyXG4gICAgICBpZiAoTnVtYmVyLmlzRmluaXRlKHNlY29uZHMpICYmIHNlY29uZHMgPiAwKSByZXR1cm4gc2Vjb25kc1xyXG4gICAgICBjb25zdCBhdCA9IERhdGUucGFyc2UoaGVhZGVyKVxyXG4gICAgICBpZiAoTnVtYmVyLmlzRmluaXRlKGF0KSkgcmV0dXJuIE1hdGgubWF4KDEsIE1hdGguY2VpbCgoYXQgLSBEYXRlLm5vdygpKSAvIDEwMDApKVxyXG4gICAgfVxyXG4gICAgY29uc3QgZm91bmQgPSAvKFxcZCspXFxzKlx1NzlEMi8uZXhlYyhtZXNzYWdlKVxyXG4gICAgcmV0dXJuIGZvdW5kID8gTnVtYmVyKGZvdW5kWzFdKSA6IDYwXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTc3MEJcdTVGNTNcdTUyNERcdTVCQzZcdTc4MDFcdTY3MDlcdTZDQTFcdTY3MDlcdThGRDhcdTU3MjhcdTc1MUZcdTY1NDhcdTc2ODRcdTVDMDFcdTk1MDFcdUZGMDhcdTVCQzZcdTc4MDFcdTYzNjJcdTRFODZcdTVDMzFcdTgxRUFcdTUyQThcdTg5RTNcdTk2NjRcdUZGMDlcdTMwMDJcclxuICAgKiBAcGFyYW0gcHcgXHU1RjUzXHU1MjREXHU1QkM2XHU3ODAxXHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU3NTFGXHU2NTQ4XHU0RTJEXHU3Njg0XHU1QzAxXHU5NTAxXHVGRjFCXHU2Q0ExXHU2NzA5XHU1MjE5IG51bGxcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBhY3RpdmVCbG9jayhwdzogc3RyaW5nKTogTG9naW5CbG9jayB8IG51bGwge1xyXG4gICAgaWYgKCFibG9ja2VkKSByZXR1cm4gbnVsbFxyXG4gICAgaWYgKGJsb2NrZWQucGFzc3dvcmQgIT09IHB3IHx8IERhdGUubm93KCkgPj0gYmxvY2tlZC51bnRpbCkge1xyXG4gICAgICAvLyBcdTUxQjdcdTUzNzRcdTdFRDNcdTY3NUZcdTU0MEVcdTYwNjJcdTU5MERcdTYyMTBcdTMwMENcdTY3MkFcdTc3RTVcdTMwMERcdUZGMUFcdTRFMEJcdTZCMjFcdTY0Q0RcdTRGNUNcdTRGMUFcdTkxQ0RcdTY1QjBcdTc2N0JcdTVGNTVcdUZGMENcdTUyMkJcdThCQTlcdTk3NjJcdTY3N0ZcdTRFMDBcdTc2RjRcdTUwNUNcdTU3MjhcdTkwQTNcdTUzRTVcdTY1RTdcdTYzRDBcdTc5M0FcdTRFMEFcclxuICAgICAgaWYgKGJsb2NrZWQuY29kZSA9PT0gJ2xvY2tlZCcpIHtcclxuICAgICAgICBsYXN0ID0geyBvazogZmFsc2UsIG1lc3NhZ2U6ICdcdTc2N0JcdTVGNTVcdTUxQjdcdTUzNzRcdTVERjJcdTdFRDNcdTY3NUZcdUZGMUJcdTRFMEJcdTZCMjFcdTY0Q0RcdTRGNUNcdTRGMUFcdTkxQ0RcdTY1QjBcdTc2N0JcdTVGNTUnLCBjb2RlOiAndW5rbm93bicgfVxyXG4gICAgICB9XHJcbiAgICAgIGJsb2NrZWQgPSBudWxsXHJcbiAgICAgIHJldHVybiBudWxsXHJcbiAgICB9XHJcbiAgICByZXR1cm4gYmxvY2tlZFxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU3NzFGXHU2QjYzXHU1M0QxXHU0RTAwXHU2QjIxXHU3NjdCXHU1RjU1XHU4QkY3XHU2QzQyXHVGRjA4XHU3NTMxIGxvZ2luIFx1NzY4NCBzaW5nbGUtZmxpZ2h0IFx1NTMwNVx1NEY0Rlx1RkYwOVx1MzAwMlxyXG4gICAqIEBwYXJhbSBwdyBcdTVGNTNcdTUyNERcdTVCQzZcdTc4MDFcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdThCQkZcdTk1RUVcdTRFRTRcdTcyNENcdTMwMDJcclxuICAgKi9cclxuICBhc3luYyBmdW5jdGlvbiBkb0xvZ2luKHB3OiBzdHJpbmcpOiBQcm9taXNlPHN0cmluZz4ge1xyXG4gICAgcmVnaXN0ZXJTZWNyZXQocHcpXHJcbiAgICBsZXQgcmVzcG9uc2U6IFJlc3BvbnNlXHJcbiAgICB0cnkge1xyXG4gICAgICByZXNwb25zZSA9IGF3YWl0IGZldGNoKGAke2Jhc2UoKX0vYXBpL2xvZ2luYCwge1xyXG4gICAgICAgIG1ldGhvZDogJ1BPU1QnLFxyXG4gICAgICAgIGhlYWRlcnM6IHsgJ2NvbnRlbnQtdHlwZSc6ICdhcHBsaWNhdGlvbi9qc29uJyB9LFxyXG4gICAgICAgIGJvZHk6IEpTT04uc3RyaW5naWZ5KHsgcGFzc3dvcmQ6IHB3IH0pLFxyXG4gICAgICAgIHNpZ25hbDogQWJvcnRTaWduYWwudGltZW91dCgxNTAwMCksXHJcbiAgICAgIH0pXHJcbiAgICB9IGNhdGNoIChlcnJvcikge1xyXG4gICAgICBsYXN0ID0geyBvazogZmFsc2UsIG1lc3NhZ2U6IGBcdThGREVcdTRFMERcdTRFMEEgU25vd0x1bWEgXHU2M0E3XHU1MjM2XHU1M0YwXHVGRjA4JHtiYXNlKCl9XHVGRjA5XHVGRjFBJHsoZXJyb3IgYXMgRXJyb3IpLm1lc3NhZ2V9YCwgY29kZTogJ29mZmxpbmUnIH1cclxuICAgICAgdGhyb3cgbmV3IFNub3dMdW1hV2ViVWlFcnJvcihsYXN0Lm1lc3NhZ2UsIHsgY29kZTogJ29mZmxpbmUnIH0pXHJcbiAgICB9XHJcbiAgICBjb25zdCBib2R5ID0gKGF3YWl0IHJlc3BvbnNlLmpzb24oKS5jYXRjaCgoKSA9PiAoe30pKSkgYXMge1xyXG4gICAgICBzdWNjZXNzPzogYm9vbGVhblxyXG4gICAgICB0b2tlbj86IHN0cmluZ1xyXG4gICAgICBtZXNzYWdlPzogc3RyaW5nXHJcbiAgICAgIG11c3RDaGFuZ2VQYXNzd29yZD86IGJvb2xlYW5cclxuICAgIH1cclxuICAgIGlmIChib2R5Lm11c3RDaGFuZ2VQYXNzd29yZCkge1xyXG4gICAgICBsYXN0ID0geyBvazogZmFsc2UsIG1lc3NhZ2U6ICdTbm93THVtYSBcdTg5ODFcdTZDNDJcdTUxNDhcdTU3MjhcdTVCODNcdTgxRUFcdTVERjFcdTc2ODRcdTYzQTdcdTUyMzZcdTUzRjBcdTkxQ0NcdTY1MzlcdTRFMDBcdTZCMjFcdTVCQzZcdTc4MDEnLCBjb2RlOiAnbXVzdC1jaGFuZ2UnIH1cclxuICAgICAgYmxvY2tlZCA9IHsgcGFzc3dvcmQ6IHB3LCBjb2RlOiAnbXVzdC1jaGFuZ2UnLCBtZXNzYWdlOiBsYXN0Lm1lc3NhZ2UsIHVudGlsOiBJbmZpbml0eSB9XHJcbiAgICAgIHRocm93IG5ldyBTbm93THVtYVdlYlVpRXJyb3IobGFzdC5tZXNzYWdlLCB7IHN0YXR1czogNDAzLCBjb2RlOiAnbXVzdC1jaGFuZ2UnIH0pXHJcbiAgICB9XHJcbiAgICBpZiAoIWJvZHkuc3VjY2VzcyB8fCAhYm9keS50b2tlbikge1xyXG4gICAgICBjb25zdCBtZXNzYWdlID0gYm9keS5tZXNzYWdlIHx8ICdcdTc2N0JcdTVGNTUgU25vd0x1bWEgXHU2M0E3XHU1MjM2XHU1M0YwXHU1OTMxXHU4RDI1XHVGRjA4XHU1QkM2XHU3ODAxXHU0RTBEXHU1QkY5XHVGRjFGXHVGRjA5J1xyXG4gICAgICAvLyBTbm93THVtYSBcdTUzRUFcdTVCRjlcdTc2N0JcdTVGNTVcdTVDMURcdThCRDVcdTk2NTBcdTZENDFcdUZGMUFcdTY0OUVcdTRFMEFcdTk2NTBcdTU0MEVcdTVDMzFcdTYzMDlcdTVCODNcdTdFRDlcdTc2ODRcdTc5RDJcdTY1NzBcdTUxQjdcdTUzNzRcdUZGMENcdTY3MUZcdTk1RjRcdTdFRERcdTRFMERcdTUxOERcdTYyNTMgL2FwaS9sb2dpblxyXG4gICAgICBpZiAocmVzcG9uc2Uuc3RhdHVzID09PSA0MjkgfHwgL1x1NUMxRFx1OEJENVx1OEZDN1x1NTkxQXx0b28gbWFueS9pLnRlc3QobWVzc2FnZSkpIHtcclxuICAgICAgICBjb25zdCBzZWNvbmRzID0gbG9ja1NlY29uZHMocmVzcG9uc2UsIG1lc3NhZ2UpXHJcbiAgICAgICAgbGFzdCA9IHsgb2s6IGZhbHNlLCBtZXNzYWdlOiBgXHU3NjdCXHU1RjU1XHU1QzFEXHU4QkQ1XHU4RkM3XHU1OTFBXHVGRjBDXHU4QkY3ICR7c2Vjb25kc30gXHU3OUQyXHU1NDBFXHU5MUNEXHU4QkQ1YCwgY29kZTogJ2xvY2tlZCcgfVxyXG4gICAgICAgIGJsb2NrZWQgPSB7IHBhc3N3b3JkOiBwdywgY29kZTogJ2xvY2tlZCcsIG1lc3NhZ2U6IGxhc3QubWVzc2FnZSwgdW50aWw6IERhdGUubm93KCkgKyBzZWNvbmRzICogMTAwMCB9XHJcbiAgICAgICAgdGhyb3cgbmV3IFNub3dMdW1hV2ViVWlFcnJvcihsYXN0Lm1lc3NhZ2UsIHsgc3RhdHVzOiByZXNwb25zZS5zdGF0dXMsIGNvZGU6ICdsb2NrZWQnIH0pXHJcbiAgICAgIH1cclxuICAgICAgLy8gXHU1QkM2XHU3ODAxXHU0RTBEXHU1QkY5IC8gXHU4OTgxXHU2QzQyXHU1MTQ4XHU2NTM5XHU1QkM2XHU3ODAxXHU4RkQ5XHU3QzdCXHU1OTMxXHU4RDI1XHU5MUNEXHU4QkQ1XHU0RTVGXHU2Q0ExXHU3NTI4XHVGRjFBXHU1MUJCXHU3RUQzXHU1MjMwXHU1QkM2XHU3ODAxXHU1M0Q4XHU2NkY0XHU2MjE2IHJlc2V0VG9rZW5cclxuICAgICAgbGFzdCA9IHsgb2s6IGZhbHNlLCBtZXNzYWdlLCBjb2RlOiAndW5hdXRob3JpemVkJyB9XHJcbiAgICAgIGJsb2NrZWQgPSB7IHBhc3N3b3JkOiBwdywgY29kZTogJ3VuYXV0aG9yaXplZCcsIG1lc3NhZ2UsIHVudGlsOiBJbmZpbml0eSB9XHJcbiAgICAgIHRocm93IG5ldyBTbm93THVtYVdlYlVpRXJyb3IobWVzc2FnZSwgeyBzdGF0dXM6IHJlc3BvbnNlLnN0YXR1cywgY29kZTogJ3VuYXV0aG9yaXplZCcgfSlcclxuICAgIH1cclxuICAgIHJlZ2lzdGVyU2VjcmV0KGJvZHkudG9rZW4pXHJcbiAgICB0b2tlbiA9IGJvZHkudG9rZW5cclxuICAgIHRva2VuQXQgPSBEYXRlLm5vdygpXHJcbiAgICB0b2tlblBhc3N3b3JkID0gcHdcclxuICAgIGJsb2NrZWQgPSBudWxsXHJcbiAgICBsYXN0ID0geyBvazogdHJ1ZSwgbWVzc2FnZTogJycsIGNvZGU6ICcnIH1cclxuICAgIHJldHVybiB0b2tlblxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU3NjdCXHU1RjU1XHU2MzYyIHRva2VuXHVGRjA4MzAgXHU1MjA2XHU5NDlGXHU1MTg1XHU1OTBEXHU3NTI4XHVGRjFCXHU1NDBDXHU0RTAwXHU2NUY2XHU1MjNCXHU1M0VBXHU1M0QxXHU0RTAwXHU2QjIxXHU4QkY3XHU2QzQyXHVGRjA5XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU4QkJGXHU5NUVFXHU0RUU0XHU3MjRDXHUzMDAyXHJcbiAgICovXHJcbiAgYXN5bmMgZnVuY3Rpb24gbG9naW4oKTogUHJvbWlzZTxzdHJpbmc+IHtcclxuICAgIGNvbnN0IHB3ID0gcGFzc3dvcmQoKVxyXG4gICAgaWYgKHRva2VuICYmIHRva2VuUGFzc3dvcmQgPT09IHB3ICYmIERhdGUubm93KCkgLSB0b2tlbkF0IDwgVE9LRU5fVFRMKSByZXR1cm4gdG9rZW5cclxuICAgIGlmICghcHcpIHRocm93IG5ldyBTbm93THVtYVdlYlVpRXJyb3IoJ1x1OEZEOFx1NkNBMVx1NjJGRlx1NTIzMCBTbm93THVtYSBcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQzZcdTc4MDEnLCB7IGNvZGU6ICduby1wYXNzd29yZCcgfSlcclxuICAgIGNvbnN0IGJsb2NrID0gYWN0aXZlQmxvY2socHcpXHJcbiAgICBpZiAoYmxvY2spIHtcclxuICAgICAgY29uc3Qgd2FpdCA9IGJsb2NrLnVudGlsID09PSBJbmZpbml0eSA/IDAgOiBNYXRoLm1heCgxLCBNYXRoLmNlaWwoKGJsb2NrLnVudGlsIC0gRGF0ZS5ub3coKSkgLyAxMDAwKSlcclxuICAgICAgY29uc3QgbWVzc2FnZSA9IGJsb2NrLmNvZGUgPT09ICdsb2NrZWQnICYmIHdhaXQgPyBgXHU3NjdCXHU1RjU1XHU1QzFEXHU4QkQ1XHU4RkM3XHU1OTFBXHVGRjBDXHU4QkY3ICR7d2FpdH0gXHU3OUQyXHU1NDBFXHU5MUNEXHU4QkQ1YCA6IGJsb2NrLm1lc3NhZ2VcclxuICAgICAgdGhyb3cgbmV3IFNub3dMdW1hV2ViVWlFcnJvcihtZXNzYWdlLCB7IGNvZGU6IGJsb2NrLmNvZGUgfSlcclxuICAgIH1cclxuICAgIGlmICghaW5mbGlnaHQpIHtcclxuICAgICAgaW5mbGlnaHQgPSBkb0xvZ2luKHB3KS5maW5hbGx5KCgpID0+IHtcclxuICAgICAgICBpbmZsaWdodCA9IG51bGxcclxuICAgICAgfSlcclxuICAgIH1cclxuICAgIHJldHVybiBpbmZsaWdodFxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU4QzAzXHU0RTAwXHU0RTJBXHU2M0E3XHU1MjM2XHU1M0YwXHU2M0E1XHU1M0UzXHUzMDAyXHJcbiAgICogQHBhcmFtIHBhdGggXHU3NkY4XHU1QkY5XHU4REVGXHU1Rjg0XHVGRjBDXHU0RjhCXHU1OTgyIC9hcGkvcHJvY2Vzc2VzXHUzMDAyXHJcbiAgICogQHBhcmFtIGluaXQgXHU4QkY3XHU2QzQyXHU1M0MyXHU2NTcwXHUzMDAyXHJcbiAgICogQHBhcmFtIGF1dGggXHU2NjJGXHU1NDI2XHU1RTI2IHRva2VuXHVGRjA4XHU3NjdCXHU1RjU1XHUzMDAxXHU3MkI2XHU2MDAxXHU2M0E1XHU1M0UzXHU0RTBEXHU5NzAwXHU4OTgxXHVGRjA5XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU4OUUzXHU2NzkwXHU1NDBFXHU3Njg0XHU1NENEXHU1RTk0XHU0RjUzXHUzMDAyXHJcbiAgICovXHJcbiAgYXN5bmMgZnVuY3Rpb24gYXBpPFQ+KHBhdGg6IHN0cmluZywgaW5pdDogeyBtZXRob2Q/OiBzdHJpbmc7IGJvZHk/OiB1bmtub3duIH0gPSB7fSwgYXV0aCA9IHRydWUpOiBQcm9taXNlPFQ+IHtcclxuICAgIGNvbnN0IGhlYWRlcnM6IFJlY29yZDxzdHJpbmcsIHN0cmluZz4gPSB7ICdjb250ZW50LXR5cGUnOiAnYXBwbGljYXRpb24vanNvbicgfVxyXG4gICAgaWYgKGF1dGgpIGhlYWRlcnNbJ3gtc25vd2x1bWEtdG9rZW4nXSA9IGF3YWl0IGxvZ2luKClcclxuICAgIGxldCByZXNwb25zZTogUmVzcG9uc2VcclxuICAgIHRyeSB7XHJcbiAgICAgIHJlc3BvbnNlID0gYXdhaXQgZmV0Y2goYmFzZSgpICsgcGF0aCwge1xyXG4gICAgICAgIG1ldGhvZDogaW5pdC5tZXRob2QgPz8gJ0dFVCcsXHJcbiAgICAgICAgaGVhZGVycyxcclxuICAgICAgICBib2R5OiBpbml0LmJvZHkgPT09IHVuZGVmaW5lZCA/IHVuZGVmaW5lZCA6IEpTT04uc3RyaW5naWZ5KGluaXQuYm9keSksXHJcbiAgICAgICAgc2lnbmFsOiBBYm9ydFNpZ25hbC50aW1lb3V0KDIwMDAwKSxcclxuICAgICAgfSlcclxuICAgIH0gY2F0Y2ggKGVycm9yKSB7XHJcbiAgICAgIHRocm93IG5ldyBTbm93THVtYVdlYlVpRXJyb3IoYFx1OEZERVx1NEUwRFx1NEUwQSBTbm93THVtYSBcdTYzQTdcdTUyMzZcdTUzRjBcdUZGMDgke2Jhc2UoKX1cdUZGMDlcdUZGMUEkeyhlcnJvciBhcyBFcnJvcikubWVzc2FnZX1gLCB7XHJcbiAgICAgICAgY29kZTogJ29mZmxpbmUnLFxyXG4gICAgICB9KVxyXG4gICAgfVxyXG4gICAgY29uc3QgYm9keSA9IChhd2FpdCByZXNwb25zZS5qc29uKCkuY2F0Y2goKCkgPT4gKHt9KSkpIGFzIFQgJiB7IG1lc3NhZ2U/OiBzdHJpbmcgfVxyXG4gICAgaWYgKHJlc3BvbnNlLnN0YXR1cyA9PT0gNDAxICYmIGF1dGgpIHtcclxuICAgICAgLy8gdG9rZW4gXHU4RkM3XHU2NzFGIC8gU25vd0x1bWEgXHU5MUNEXHU1NDJGXHVGRjFBXHU1M0VBXHU2RTA1IHRva2VuXHVGRjBDXHU0RTBCXHU2QjIxXHU2NENEXHU0RjVDXHU0RjFBXHU5MUNEXHU2NUIwXHU3NjdCXHU1RjU1XHU0RTAwXHU2QjIxXHJcbiAgICAgIHRva2VuID0gJydcclxuICAgICAgbGFzdCA9IHsgb2s6IGZhbHNlLCBtZXNzYWdlOiAnXHU2M0E3XHU1MjM2XHU1M0YwXHU3NjdCXHU1RjU1XHU1REYyXHU1OTMxXHU2NTQ4XHVGRjBDXHU0RTBCXHU2QjIxXHU2NENEXHU0RjVDXHU0RjFBXHU4MUVBXHU1MkE4XHU5MUNEXHU2NUIwXHU3NjdCXHU1RjU1JywgY29kZTogJ3N0YWxlJyB9XHJcbiAgICB9XHJcbiAgICBpZiAoIXJlc3BvbnNlLm9rKSB7XHJcbiAgICAgIHRocm93IG5ldyBTbm93THVtYVdlYlVpRXJyb3IoYm9keT8ubWVzc2FnZSB8fCBgU25vd0x1bWEgXHU2M0E3XHU1MjM2XHU1M0YwXHU4RkQ0XHU1NkRFIEhUVFAgJHtyZXNwb25zZS5zdGF0dXN9YCwge1xyXG4gICAgICAgIHN0YXR1czogcmVzcG9uc2Uuc3RhdHVzLFxyXG4gICAgICAgIGNvZGU6IHJlc3BvbnNlLnN0YXR1cyA9PT0gNDAxID8gJ3VuYXV0aG9yaXplZCcgOiAnJyxcclxuICAgICAgfSlcclxuICAgIH1cclxuICAgIHJldHVybiBib2R5XHJcbiAgfVxyXG5cclxuICByZXR1cm4ge1xyXG4gICAgYmFzZSxcclxuICAgIGxvZ2luLFxyXG4gICAgbG9naW5TdGF0ZSgpOiB7IG9rOiBib29sZWFuOyBtZXNzYWdlOiBzdHJpbmc7IGNvZGU6IHN0cmluZyB9IHtcclxuICAgICAgLy8gXHU1MUI3XHU1Mzc0XHU0RTJEXHU3Njg0XHU3OUQyXHU2NTcwXHU4OTgxXHU3M0IwXHU3Qjk3XHVGRjBDXHU5NzYyXHU2NzdGXHU2QkNGIDIgXHU3OUQyXHU4RjZFXHU4QkUyXHU2MjREXHU4MEZEXHU3NzBCXHU1MjMwXHU1MDEyXHU4QkExXHU2NUY2XHU1NzI4XHU4RDcwXHJcbiAgICAgIGNvbnN0IGJsb2NrID0gYWN0aXZlQmxvY2socGFzc3dvcmQoKSlcclxuICAgICAgaWYgKGJsb2NrICYmIGJsb2NrLmNvZGUgPT09ICdsb2NrZWQnKSB7XHJcbiAgICAgICAgY29uc3Qgd2FpdCA9IE1hdGgubWF4KDEsIE1hdGguY2VpbCgoYmxvY2sudW50aWwgLSBEYXRlLm5vdygpKSAvIDEwMDApKVxyXG4gICAgICAgIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogYFx1NzY3Qlx1NUY1NVx1NUMxRFx1OEJENVx1OEZDN1x1NTkxQVx1RkYwQ1x1OEJGNyAke3dhaXR9IFx1NzlEMlx1NTQwRVx1OTFDRFx1OEJENWAsIGNvZGU6ICdsb2NrZWQnIH1cclxuICAgICAgfVxyXG4gICAgICByZXR1cm4geyAuLi5sYXN0IH1cclxuICAgIH0sXHJcbiAgICBhc3luYyBydW5uaW5nKCk6IFByb21pc2U8Ym9vbGVhbj4ge1xyXG4gICAgICB0cnkge1xyXG4gICAgICAgIGNvbnN0IHJlc3BvbnNlID0gYXdhaXQgZmV0Y2goYCR7YmFzZSgpfS9hcGkvc3RhdHVzYCwgeyBzaWduYWw6IEFib3J0U2lnbmFsLnRpbWVvdXQoMzAwMCkgfSlcclxuICAgICAgICByZXR1cm4gcmVzcG9uc2Uuc3RhdHVzID4gMFxyXG4gICAgICB9IGNhdGNoIHtcclxuICAgICAgICByZXR1cm4gZmFsc2VcclxuICAgICAgfVxyXG4gICAgfSxcclxuICAgIGhhc1Rva2VuKCk6IGJvb2xlYW4ge1xyXG4gICAgICByZXR1cm4gQm9vbGVhbih0b2tlbiAmJiB0b2tlblBhc3N3b3JkID09PSBwYXNzd29yZCgpICYmIERhdGUubm93KCkgLSB0b2tlbkF0IDwgVE9LRU5fVFRMKVxyXG4gICAgfSxcclxuICAgIGFzeW5jIHByb2Nlc3NlcygpOiBQcm9taXNlPFNub3dMdW1hUHJvY2Vzc1tdPiB7XHJcbiAgICAgIGNvbnN0IGJvZHkgPSBhd2FpdCBhcGk8eyBsaXN0PzogdW5rbm93bltdIH0+KCcvYXBpL3Byb2Nlc3NlcycpXHJcbiAgICAgIGNvbnN0IGxpc3QgPSBBcnJheS5pc0FycmF5KGJvZHkubGlzdCkgPyBib2R5Lmxpc3QgOiBbXVxyXG4gICAgICByZXR1cm4gbGlzdC5tYXAodG9Qcm9jZXNzKS5maWx0ZXIoKGl0ZW0pOiBpdGVtIGlzIFNub3dMdW1hUHJvY2VzcyA9PiBpdGVtICE9PSBudWxsKVxyXG4gICAgfSxcclxuICAgIC8qKlxyXG4gICAgICogXHU4QkE5IFNub3dMdW1hIFx1OTFDRFx1NjVCMFx1NjNBMlx1NkQ0Qlx1NjdEMFx1NEUyQVx1OEZEQlx1N0EwQlx1NzY3Qlx1NUY1NVx1NzY4NFx1OEQyNlx1NTNGN1x1RkYwOFx1NEYxQVx1NUYzQVx1NTIzNlx1NEY1Q1x1NUU5Rlx1NUI4M1x1NzY4NFx1OEQyNlx1NTNGN1x1N0YxM1x1NUI1OFx1RkYwOVx1MzAwMlxyXG4gICAgICogQHBhcmFtIHBpZCBcdThGREJcdTdBMEJcdTUzRjdcdTMwMDJcclxuICAgICAqIEByZXR1cm5zIFx1NjcwMFx1NjVCMFx1OEZEQlx1N0EwQlx1NEZFMVx1NjA2Rlx1RkYxQlx1NjNBN1x1NTIzNlx1NTNGMFx1NkNBMVx1N0VEOVx1NTZERVx1Njc2NVx1NjVGNlx1NjYyRiBudWxsXHUzMDAyXHJcbiAgICAgKi9cclxuICAgIGFzeW5jIHJlZnJlc2hQcm9jZXNzKHBpZDogbnVtYmVyKTogUHJvbWlzZTxTbm93THVtYVByb2Nlc3MgfCBudWxsPiB7XHJcbiAgICAgIGNvbnN0IGJvZHkgPSBhd2FpdCBhcGk8eyBzdWNjZXNzPzogYm9vbGVhbjsgcHJvY2Vzcz86IHVua25vd24gfT4oJy9hcGkvcHJvY2Vzc2VzLycgKyBwaWQgKyAnL3JlZnJlc2gnLCB7XHJcbiAgICAgICAgbWV0aG9kOiAnUE9TVCcsXHJcbiAgICAgIH0pXHJcbiAgICAgIHJldHVybiBib2R5LnN1Y2Nlc3MgPT09IHRydWUgPyB0b1Byb2Nlc3MoYm9keS5wcm9jZXNzKSA6IG51bGxcclxuICAgIH0sXHJcbiAgICBhc3luYyBsb2FkKHBpZDogbnVtYmVyKTogUHJvbWlzZTx7IG9rOiBib29sZWFuOyBtZXNzYWdlOiBzdHJpbmcgfT4ge1xyXG4gICAgICBjb25zdCBib2R5ID0gYXdhaXQgYXBpPHsgc3VjY2Vzcz86IGJvb2xlYW47IG1lc3NhZ2U/OiBzdHJpbmcgfT4oYC9hcGkvcHJvY2Vzc2VzLyR7cGlkfS9sb2FkYCwgeyBtZXRob2Q6ICdQT1NUJyB9KVxyXG4gICAgICByZXR1cm4geyBvazogYm9keS5zdWNjZXNzID09PSB0cnVlLCBtZXNzYWdlOiBib2R5Lm1lc3NhZ2UgfHwgKGJvZHkuc3VjY2VzcyA/ICcnIDogJ1x1NkNFOFx1NTE2NVx1NTkzMVx1OEQyNScpIH1cclxuICAgIH0sXHJcbiAgICBhc3luYyB1bmxvYWQocGlkOiBudW1iZXIpOiBQcm9taXNlPHsgb2s6IGJvb2xlYW47IG1lc3NhZ2U6IHN0cmluZyB9PiB7XHJcbiAgICAgIGNvbnN0IGJvZHkgPSBhd2FpdCBhcGk8eyBzdWNjZXNzPzogYm9vbGVhbjsgbWVzc2FnZT86IHN0cmluZyB9PihgL2FwaS9wcm9jZXNzZXMvJHtwaWR9L3VubG9hZGAsIHtcclxuICAgICAgICBtZXRob2Q6ICdQT1NUJyxcclxuICAgICAgfSlcclxuICAgICAgcmV0dXJuIHsgb2s6IGJvZHkuc3VjY2VzcyA9PT0gdHJ1ZSwgbWVzc2FnZTogYm9keS5tZXNzYWdlIHx8IChib2R5LnN1Y2Nlc3MgPyAnJyA6ICdcdTY0QTRcdTk1MDBcdTU5MzFcdThEMjUnKSB9XHJcbiAgICB9LFxyXG4gICAgcmVzZXRUb2tlbigpOiB2b2lkIHtcclxuICAgICAgdG9rZW4gPSAnJ1xyXG4gICAgICB0b2tlbkF0ID0gMFxyXG4gICAgICB0b2tlblBhc3N3b3JkID0gJydcclxuICAgICAgYmxvY2tlZCA9IG51bGxcclxuICAgICAgbGFzdCA9IHtcclxuICAgICAgICBvazogZmFsc2UsXHJcbiAgICAgICAgbWVzc2FnZTogJ1x1OEZEOFx1NkNBMVx1OUE4Q1x1OEJDMVx1NjNBN1x1NTIzNlx1NTNGMFx1NzY3Qlx1NUY1NVx1RkYxQlx1NzBCOVx1MzAwQ1x1NjNBNVx1NTE2NVx1MzAwRFx1NjIxNlx1MzAwQ1x1NzcwQlx1NzcwQlx1NjcwOVx1NTRFQVx1NEU5QiBRUSBcdThGREJcdTdBMEJcdTMwMERcdTY1RjZcdTYyNERcdTRGMUFcdTc2N0JcdTVGNTUnLFxyXG4gICAgICAgIGNvZGU6ICd1bmtub3duJyxcclxuICAgICAgfVxyXG4gICAgfSxcclxuICB9XHJcbn1cclxuIiwgIi8vIEx1bWEgXHUwMEI3IFx1OTc2Mlx1Njc3RiBIVFRQIFx1NUM0Mlx1RkYxQVx1NjI4QSAvbHVtYS9hcGkvKiBcdTc2ODRcdThERUZcdTc1MzFcdTYzMDJcdTUyMzBcdTVCQkZcdTRFM0Igd2ViU2VydmVyIFx1NEUwQVx1MzAwMlxyXG4vL1xyXG4vLyBcdTUyMDZcdTVDNDJcdUZGMUFcdThGRDlcdTkxQ0NcdTUzRUFcdTUwNUFcdTMwMENIVFRQIFx1OEJFRFx1NEU0OVx1MzAwRFx1MjAxNFx1MjAxNFx1OEJGQlx1OEJGN1x1NkM0Mlx1NEY1M1x1MzAwMVx1NjJGQyBKU09OIFx1NTRDRFx1NUU5NFx1MzAwMVx1NTMwNVx1NUYwMlx1NUUzOFx1MzAwMVx1ODlFM1x1Njc5MFx1NjdFNVx1OEJFMlx1NTNDMlx1NjU3MFx1RkYxQlxyXG4vLyBcdTRFMUFcdTUyQTFcdTUyMjRcdTY1QURcdThGNkNcdTUzRDFcdTdFRDkgaG9zdC9jb250cm9sLnRzXHVGRjA4U25vd0x1bWEgXHU2M0E3XHU1MjM2XHU5NzYyXHVGRjA5XHU0RTBFIHN0b3JlL3J1bnRpbWUudHNcdUZGMDhcdTYxMUZcdTc3RTVcdTVDNDJcdUZGMDlcdTMwMDJcclxuLy8gXHU2MjQwXHU0RUU1XHU1MkEwXHU0RTAwXHU2NzYxXHU2NUIwXHU2M0E1XHU1M0UzXHU2NUY2XHVGRjBDXHU1M0VBXHU5NzAwXHU4OTgxXHU1NzI4IGNvbnRyb2wgLyBydW50aW1lIFx1NTJBMFx1NEUwMFx1NEUyQVx1NjVCOVx1NkNENVx1MzAwMlxyXG5cclxuaW1wb3J0IHR5cGUgeyBEaXNwb3NhYmxlLCBIdHRwUmVxdWVzdCwgSHR0cFJlc3BvbnNlLCBXZWJTZXJ2ZXJTZXJ2aWNlIH0gZnJvbSAnLi4vdHlwZXMvaG9zdC1jb250ZXh0LmpzJ1xyXG5pbXBvcnQgeyByZWRhY3QgfSBmcm9tICcuLi9jb3JlL3JlZGFjdC5qcydcclxuaW1wb3J0IHR5cGUgeyBGZWVkUnVudGltZSB9IGZyb20gJy4uL3N0b3JlL3J1bnRpbWUuanMnXHJcbmltcG9ydCB0eXBlIHsgTHVtYUNvbnRyb2wgfSBmcm9tICcuL2NvbnRyb2wuanMnXHJcblxyXG4vKiogXHU0RTAwXHU2NzYxXHU4REVGXHU3NTMxXHU3Njg0XHU1OTA0XHU3NDA2XHU1MUZEXHU2NTcwXHVGRjFBXHU4RkQ0XHU1NkRFXHU3Njg0XHU1QkY5XHU4QzYxXHU0RjFBXHU4OEFCXHU1RThGXHU1MjE3XHU1MzE2XHU2MjEwIEpTT05cdTMwMDIgKi9cclxudHlwZSBIYW5kbGVyID0gKHJlcTogSHR0cFJlcXVlc3QsIHJlczogSHR0cFJlc3BvbnNlKSA9PiB1bmtub3duIHwgUHJvbWlzZTx1bmtub3duPlxyXG5cclxuLyoqIFx1NkNFOFx1NTE4Q1x1OERFRlx1NzUzMVx1OTcwMFx1ODk4MVx1NzY4NFx1NEY5RFx1OEQ1Nlx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIFJlZ2lzdGVyUm91dGVzT3B0aW9ucyB7XHJcbiAgLyoqIFx1NUJCRlx1NEUzQlx1NjNEMFx1NEY5Qlx1NzY4NFx1OTc2Mlx1Njc3RiBIVFRQIFx1NjcwRFx1NTJBMVx1MzAwMiAqL1xyXG4gIHdlYlNlcnZlcjogV2ViU2VydmVyU2VydmljZVxyXG4gIC8qKiBcdTVCQkZcdTRFM0JcdTc1MUZcdTU0N0RcdTU0NjhcdTY3MUZcdTZDRThcdTUxOENcdTU2NjhcdUZGMDhjdHguZWZmZWN0XHVGRjA5XHVGRjBDXHU3NTI4XHU2NzY1XHU1NzI4XHU2M0QyXHU0RUY2XHU1Mzc4XHU4RjdEXHU2NUY2XHU2NDU4XHU2Mzg5XHU4REVGXHU3NTMxXHUzMDAyICovXHJcbiAgZWZmZWN0KGluc3RhbGw6ICgpID0+IERpc3Bvc2FibGUgfCB2b2lkLCBsYWJlbD86IHN0cmluZyk6IHZvaWRcclxuICAvKiogXHU2M0E1XHU1M0UzXHU1MjREXHU3RjAwXHVGRjBDXHU0RjhCXHU1OTgyIC9sdW1hL2FwaVx1MzAwMiAqL1xyXG4gIHByZWZpeDogc3RyaW5nXHJcbiAgLyoqIFx1OEZERVx1NjNBNVx1NjNBN1x1NTIzNlx1OTc2Mlx1MzAwMiAqL1xyXG4gIGNvbnRyb2w6IEx1bWFDb250cm9sXHJcbiAgLyoqIFx1NjExRlx1NzdFNVx1NUM0Mlx1OEZEMFx1ODg0Q1x1NjVGNlx1RkYwOFx1Njc0M1x1OTY1MCAvIFx1NUI1OFx1NTBBOCAvIFx1NTZERVx1ODg2NSAvIFx1NkUwNVx1OTY2NFx1RkYwOVx1MzAwMiAqL1xyXG4gIHJ1bnRpbWU6IEZlZWRSdW50aW1lXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTZDRThcdTUxOENcdTUxNjhcdTkwRThcdTk3NjJcdTY3N0ZcdTYzQTVcdTUzRTNcdTMwMDJcclxuICogQHBhcmFtIG9wdGlvbnMgXHU4OUMxIFJlZ2lzdGVyUm91dGVzT3B0aW9uc1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTY1RTBcdUZGMDhcdThERUZcdTc1MzFcdTk2OEZcdTYzRDJcdTRFRjZcdTc1MUZcdTU0N0RcdTU0NjhcdTY3MUZcdTgxRUFcdTUyQThcdTZDRThcdTk1MDBcdUZGMDlcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiByZWdpc3RlclJvdXRlcyhvcHRpb25zOiBSZWdpc3RlclJvdXRlc09wdGlvbnMpOiB2b2lkIHtcclxuICBjb25zdCB7IHdlYlNlcnZlciwgZWZmZWN0LCBwcmVmaXgsIGNvbnRyb2wsIHJ1bnRpbWUgfSA9IG9wdGlvbnNcclxuXHJcbiAgLyoqXHJcbiAgICogXHU4RkQ0XHU1NkRFIEpTT04gXHU1NENEXHU1RTk0XHUzMDAyXHJcbiAgICogQHBhcmFtIHJlcyBcdTU0Q0RcdTVFOTRcdTVCRjlcdThDNjFcdTMwMDJcclxuICAgKiBAcGFyYW0gY29kZSBIVFRQIFx1NzJCNlx1NjAwMVx1NzgwMVx1MzAwMlxyXG4gICAqIEBwYXJhbSBib2R5IFx1NTRDRFx1NUU5NFx1NEY1M1x1RkYwOFx1ODFFQVx1NTJBOCBKU09OIFx1NUU4Rlx1NTIxN1x1NTMxNlx1RkYwOVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIHNlbmQocmVzOiBIdHRwUmVzcG9uc2UsIGNvZGU6IG51bWJlciwgYm9keTogdW5rbm93bik6IHZvaWQge1xyXG4gICAgdHJ5IHtcclxuICAgICAgcmVzLnN0YXR1c0NvZGUgPSBjb2RlXHJcbiAgICAgIHJlcy5zZXRIZWFkZXI/LignY29udGVudC10eXBlJywgJ2FwcGxpY2F0aW9uL2pzb247IGNoYXJzZXQ9dXRmLTgnKVxyXG4gICAgICByZXMuc2V0SGVhZGVyPy4oJ2NhY2hlLWNvbnRyb2wnLCAnbm8tc3RvcmUnKVxyXG4gICAgICByZXMuZW5kPy4oSlNPTi5zdHJpbmdpZnkoYm9keSkpXHJcbiAgICB9IGNhdGNoIHtcclxuICAgICAgLy8gXHU4RkRFXHU2M0E1XHU1REYyXHU3RUNGXHU2NUFEXHU0RTg2XHVGRjBDXHU1MTk5XHU0RTBEXHU4RkRCXHU1M0JCXHU1QzMxXHU3Qjk3XHU0RTg2XHJcbiAgICB9XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdThCRkJcdTVCOENcdTY1NzRcdTRFMkFcdThCRjdcdTZDNDJcdTRGNTNcdTVFNzZcdTg5RTNcdTY3OTBcdTYyMTAgSlNPTlx1RkYxQlx1ODlFM1x1Njc5MFx1NTkzMVx1OEQyNVx1N0VEOVx1N0E3QVx1NUJGOVx1OEM2MVx1MzAwMlxyXG4gICAqIEBwYXJhbSByZXEgXHU4QkY3XHU2QzQyXHU1QkY5XHU4QzYxXHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU4OUUzXHU2NzkwXHU3RUQzXHU2NzlDXHUzMDAyXHJcbiAgICovXHJcbiAgYXN5bmMgZnVuY3Rpb24gcmVhZEJvZHkocmVxOiBIdHRwUmVxdWVzdCk6IFByb21pc2U8dW5rbm93bj4ge1xyXG4gICAgbGV0IHRleHQgPSAnJ1xyXG4gICAgdHJ5IHtcclxuICAgICAgZm9yIGF3YWl0IChjb25zdCBjaHVuayBvZiByZXEpIHRleHQgKz0gdHlwZW9mIGNodW5rID09PSAnc3RyaW5nJyA/IGNodW5rIDogQnVmZmVyLmZyb20oY2h1bmspLnRvU3RyaW5nKCd1dGY4JylcclxuICAgIH0gY2F0Y2gge1xyXG4gICAgICByZXR1cm4ge31cclxuICAgIH1cclxuICAgIHRyeSB7XHJcbiAgICAgIHJldHVybiBKU09OLnBhcnNlKHRleHQgfHwgJ3t9JykgYXMgdW5rbm93blxyXG4gICAgfSBjYXRjaCB7XHJcbiAgICAgIHJldHVybiB7fVxyXG4gICAgfVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU0RUNFXHU4QkY3XHU2QzQyXHU0RjUzXHU5MUNDXHU1M0Q2XHU4RkRCXHU3QTBCXHU1M0Y3XHVGRjFCXHU2Q0ExXHU3RUQ5XHU2MjE2XHU0RTBEXHU2NjJGXHU2QjYzXHU2NTc0XHU2NTcwXHU1QzMxXHU4RkQ0XHU1NkRFIHVuZGVmaW5lZFx1MzAwMlxyXG4gICAqIEBwYXJhbSBib2R5IFx1ODlFM1x1Njc5MFx1NTQwRVx1NzY4NFx1OEJGN1x1NkM0Mlx1NEY1M1x1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NTQwOFx1NkNENVx1NzY4NCBwaWQgXHU2MjE2IHVuZGVmaW5lZFx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIHBpZE9mKGJvZHk6IHVua25vd24pOiBudW1iZXIgfCB1bmRlZmluZWQge1xyXG4gICAgY29uc3Qgc3JjID0gYm9keSAmJiB0eXBlb2YgYm9keSA9PT0gJ29iamVjdCcgPyAoYm9keSBhcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPikgOiB7fVxyXG4gICAgY29uc3QgdmFsdWUgPSB0eXBlb2Ygc3JjLnBpZCA9PT0gJ251bWJlcicgPyBzcmMucGlkIDogTnVtYmVyKHNyYy5waWQpXHJcbiAgICByZXR1cm4gTnVtYmVyLmlzSW50ZWdlcih2YWx1ZSkgJiYgdmFsdWUgPiAwID8gdmFsdWUgOiB1bmRlZmluZWRcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NjI2N1x1ODg0Q1x1NTkwNFx1NzQwNlx1NTFGRFx1NjU3MFx1NUU3Nlx1NjI4QVx1N0VEM1x1Njc5Q1x1NTE5OVx1NjIxMCBKU09OXHVGRjFCXHU1RjAyXHU1RTM4XHU0RTVGXHU1MzA1XHU2MjEwIDIwMCArIG9rOmZhbHNlXHVGRjA4XHU5NzYyXHU2NzdGXHU3RURGXHU0RTAwXHU1OTA0XHU3NDA2XHVGRjA5XHUzMDAyXHJcbiAgICogQHBhcmFtIHJlcyBcdTU0Q0RcdTVFOTRcdTVCRjlcdThDNjFcdTMwMDJcclxuICAgKiBAcGFyYW0gaGFuZGxlciBcdTU5MDRcdTc0MDZcdTUxRkRcdTY1NzBcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICAgKi9cclxuICBhc3luYyBmdW5jdGlvbiBhbnN3ZXIocmVzOiBIdHRwUmVzcG9uc2UsIGhhbmRsZXI6ICgpID0+IHVua25vd24gfCBQcm9taXNlPHVua25vd24+KTogUHJvbWlzZTx2b2lkPiB7XHJcbiAgICB0cnkge1xyXG4gICAgICBjb25zdCByZXN1bHQgPSBhd2FpdCBoYW5kbGVyKClcclxuICAgICAgaWYgKHJlc3VsdCAhPT0gdW5kZWZpbmVkKSBzZW5kKHJlcywgMjAwLCByZXN1bHQpXHJcbiAgICB9IGNhdGNoIChlcnJvcikge1xyXG4gICAgICBzZW5kKHJlcywgMjAwLCB7IG9rOiBmYWxzZSwgbWVzc2FnZTogcmVkYWN0KChlcnJvciBhcyBFcnJvcik/Lm1lc3NhZ2UgPz8gU3RyaW5nKGVycm9yKSkgfSlcclxuICAgIH1cclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NkNFOFx1NTE4Q1x1NEUwMFx1Njc2MVx1N0NCRVx1Nzg2RVx1OERFRlx1NUY4NFx1NzY4NFx1OTc2Mlx1Njc3Rlx1NjNBNVx1NTNFM1x1RkYwQ1x1NjNEMlx1NEVGNlx1NTM3OFx1OEY3RFx1NjVGNlx1ODFFQVx1NTJBOFx1NjQ1OFx1NjM4OVx1MzAwMlxyXG4gICAqIEBwYXJhbSBwYXRoIFx1NzZGOFx1NUJGOSBwcmVmaXggXHU3Njg0XHU4REVGXHU1Rjg0XHUzMDAyXHJcbiAgICogQHBhcmFtIGhhbmRsZXIgXHU1OTA0XHU3NDA2XHU1MUZEXHU2NTcwXHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gcm91dGUocGF0aDogc3RyaW5nLCBoYW5kbGVyOiBIYW5kbGVyKTogdm9pZCB7XHJcbiAgICBlZmZlY3QoXHJcbiAgICAgICgpID0+XHJcbiAgICAgICAgd2ViU2VydmVyLnJlZ2lzdGVyKHtcclxuICAgICAgICAgIGtpbmQ6ICdleGFjdCcsXHJcbiAgICAgICAgICBwYXRoOiBwcmVmaXggKyBwYXRoLFxyXG4gICAgICAgICAgaGFuZGxlcjogKHJlcSwgcmVzKSA9PiB7XHJcbiAgICAgICAgICAgIHZvaWQgYW5zd2VyKHJlcywgKCkgPT4gaGFuZGxlcihyZXEsIHJlcykpXHJcbiAgICAgICAgICB9LFxyXG4gICAgICAgIH0pLFxyXG4gICAgICBgbHVtYTogXHU4REVGXHU3NTMxICR7cGF0aH1gLFxyXG4gICAgKVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU0RUNFXHU2N0U1XHU4QkUyXHU0RTMyXHU5MUNDXHU1M0Q2XHU2NUU1XHU1RkQ3XHU2NzYxXHU2NTcwXHVGRjA4MVx1MjAxMzUwMFx1RkYwQ1x1OUVEOFx1OEJBNCAyMDBcdUZGMDlcdTMwMDJcclxuICAgKiBAcGFyYW0gcmVxIFx1OEJGN1x1NkM0Mlx1NUJGOVx1OEM2MVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NTQwOFx1NkNENVx1Njc2MVx1NjU3MFx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIGxvZ0xpbWl0KHJlcTogSHR0cFJlcXVlc3QpOiBudW1iZXIge1xyXG4gICAgdHJ5IHtcclxuICAgICAgY29uc3QgcXVlcnkgPSBuZXcgVVJMKHJlcS51cmwgPz8gJy8nLCAnaHR0cDovL3gnKS5zZWFyY2hQYXJhbXMuZ2V0KCdsaW1pdCcpXHJcbiAgICAgIGlmIChxdWVyeSkgcmV0dXJuIE1hdGgubWF4KDEsIE1hdGgubWluKDUwMCwgTnVtYmVyKHF1ZXJ5KSB8fCAyMDApKVxyXG4gICAgfSBjYXRjaCB7XHJcbiAgICAgIC8vIFVSTCBcdTRFMERcdTU0MDhcdTZDRDVcdTVDMzFcdTc1MjhcdTlFRDhcdThCQTRcdTY3NjFcdTY1NzBcclxuICAgIH1cclxuICAgIHJldHVybiAyMDBcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NkNFOFx1NTE4Q1x1NEUwMFx1Njc2MVx1NUUyNlx1NEYxQVx1OEJERCBpZCBcdTc2ODRcdTk3NjJcdTY3N0ZcdTYzQTVcdTUzRTNcdUZGMDhcdThERUZcdTVGODRcdTVGNjJcdTU5ODIgL2FjY2Vzcy86Y2hhdElkXHVGRjA5XHVGRjBDXHU2M0QyXHU0RUY2XHU1Mzc4XHU4RjdEXHU2NUY2XHU4MUVBXHU1MkE4XHU2NDU4XHU2Mzg5XHUzMDAyXHJcbiAgICogd2ViU2VydmVyIFx1NTNFQVx1OEJBNCBleGFjdCAvIHByZWZpeCBcdTRFMjRcdTc5Q0RcdTUzMzlcdTkxNERcdUZGMENcdTRFMTRcdTUyNERcdTdGMDBcdThERUZcdTVGODRcdTRFMERcdTgwRkRcdTVFMjZcdTdFRDNcdTVDM0VcdTY1OUNcdTY3NjBcdUZGMENcclxuICAgKiBcdTYyNDBcdTRFRTVcdThGRDlcdTkxQ0NcdTYzMDlcdTY1RTBcdTY1OUNcdTY3NjBcdTUyNERcdTdGMDBcdTZDRThcdTUxOENcdUZGMENcdTUxOERcdTgxRUFcdTVERjFcdTRFQ0UgVVJMIFx1NUMzRVx1NkJCNVx1NTNENlx1NEYxQVx1OEJERCBpZFx1MzAwMlxyXG4gICAqIEBwYXJhbSBiYXNlIFx1NzZGOFx1NUJGOSBwcmVmaXggXHU3Njg0XHU1MjREXHU3RjAwXHVGRjA4XHU0RTBEXHU1RTI2XHU3RUQzXHU1QzNFXHU2NTlDXHU2NzYwXHVGRjA5XHVGRjBDXHU0RjhCXHU1OTgyIC9hY2Nlc3NcdTMwMDJcclxuICAgKiBAcGFyYW0gaGFuZGxlciBcdTU5MDRcdTc0MDZcdTUxRkRcdTY1NzBcdUZGMENcdTdCMkNcdTRFMDBcdTRFMkFcdTUzQzJcdTY1NzBcdTY2MkZcdTg5RTNcdTc4MDFcdTU0MEVcdTc2ODRcdTRGMUFcdThCREQgaWRcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiByb3V0ZVByZWZpeChiYXNlOiBzdHJpbmcsIGhhbmRsZXI6IChjaGF0SWQ6IHN0cmluZywgcmVxOiBIdHRwUmVxdWVzdCkgPT4gdW5rbm93biB8IFByb21pc2U8dW5rbm93bj4pOiB2b2lkIHtcclxuICAgIGNvbnN0IGZ1bGwgPSBwcmVmaXggKyBiYXNlXHJcbiAgICBlZmZlY3QoXHJcbiAgICAgICgpID0+XHJcbiAgICAgICAgd2ViU2VydmVyLnJlZ2lzdGVyKHtcclxuICAgICAgICAgIGtpbmQ6ICdwcmVmaXgnLFxyXG4gICAgICAgICAgcGF0aDogZnVsbCxcclxuICAgICAgICAgIGhhbmRsZXI6IChyZXEsIHJlcykgPT4ge1xyXG4gICAgICAgICAgICB2b2lkIGFuc3dlcihyZXMsICgpID0+IHtcclxuICAgICAgICAgICAgICBjb25zdCBjaGF0SWQgPSBjaGF0SWRGcm9tKHJlcSwgYCR7ZnVsbH0vYClcclxuICAgICAgICAgICAgICBpZiAoY2hhdElkID09PSBudWxsKSByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6ICdcdTdGM0FcdTVDMTFcdTRGMUFcdThCREQgaWQnIH1cclxuICAgICAgICAgICAgICByZXR1cm4gaGFuZGxlcihjaGF0SWQsIHJlcSlcclxuICAgICAgICAgICAgfSlcclxuICAgICAgICAgIH0sXHJcbiAgICAgICAgfSksXHJcbiAgICAgIGBsdW1hOiBcdThERUZcdTc1MzEgJHtiYXNlfS86Y2hhdElkYCxcclxuICAgIClcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NEVDRSBVUkwgXHU5MUNDXHU1M0Q2XHU1MUZBXHU1MjREXHU3RjAwXHU1NDBFXHU5NzYyXHU3Njg0XHU0RjFBXHU4QkREIGlkIFx1NUU3Nlx1ODlFM1x1NzgwMVx1MzAwMlxyXG4gICAqIEBwYXJhbSByZXEgXHU4QkY3XHU2QzQyXHU1QkY5XHU4QzYxXHUzMDAyXHJcbiAgICogQHBhcmFtIGJhc2UgXHU1QjhDXHU2NTc0XHU1MjREXHU3RjAwXHVGRjA4XHU1NDJCXHU3RUQzXHU1QzNFXHU2NTlDXHU2NzYwXHVGRjA5XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU0RjFBXHU4QkREIGlkXHVGRjFCXHU4REVGXHU1Rjg0XHU0RTBEXHU1MzM5XHU5MTREXHU2MjE2XHU1QzNFXHU2QkI1XHU0RTNBXHU3QTdBXHU2NUY2XHU4RkQ0XHU1NkRFIG51bGxcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBjaGF0SWRGcm9tKHJlcTogSHR0cFJlcXVlc3QsIGJhc2U6IHN0cmluZyk6IHN0cmluZyB8IG51bGwge1xyXG4gICAgY29uc3QgcGF0aCA9IChyZXEudXJsID8/ICcvJykuc3BsaXQoJz8nKVswXSA/PyAnJ1xyXG4gICAgaWYgKCFwYXRoLnN0YXJ0c1dpdGgoYmFzZSkpIHJldHVybiBudWxsXHJcbiAgICBjb25zdCByZXN0ID0gcGF0aC5zbGljZShiYXNlLmxlbmd0aClcclxuICAgIGlmIChyZXN0ID09PSAnJykgcmV0dXJuIG51bGxcclxuICAgIHRyeSB7XHJcbiAgICAgIHJldHVybiBkZWNvZGVVUklDb21wb25lbnQocmVzdClcclxuICAgIH0gY2F0Y2gge1xyXG4gICAgICByZXR1cm4gcmVzdFxyXG4gICAgfVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU0RUNFXHU4QkY3XHU2QzQyXHU0RjUzXHU5MUNDXHU1M0Q2XHU4QkZCXHU1MTk5XHU1RjAwXHU1MTczXHVGRjFCXHU5NzVFXHU1RTAzXHU1QzE0XHU1MDNDXHU0RTAwXHU1RjhCXHU1RkZEXHU3NTY1XHUzMDAyXHJcbiAgICogQHBhcmFtIGJvZHkgXHU4OUUzXHU2NzkwXHU1NDBFXHU3Njg0XHU4QkY3XHU2QzQyXHU0RjUzXHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU1M0VBXHU1NDJCXHU1NDA4XHU2Q0Q1XHU1QjU3XHU2QkI1XHU3Njg0XHU4ODY1XHU0RTAxXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gYWNjZXNzUGF0Y2goYm9keTogdW5rbm93bik6IHsgcmVhZD86IGJvb2xlYW47IHdyaXRlPzogYm9vbGVhbiB9IHtcclxuICAgIGNvbnN0IHNyYyA9IGJvZHkgJiYgdHlwZW9mIGJvZHkgPT09ICdvYmplY3QnID8gKGJvZHkgYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj4pIDoge31cclxuICAgIGNvbnN0IHBhdGNoOiB7IHJlYWQ/OiBib29sZWFuOyB3cml0ZT86IGJvb2xlYW4gfSA9IHt9XHJcbiAgICBpZiAodHlwZW9mIHNyYy5yZWFkID09PSAnYm9vbGVhbicpIHBhdGNoLnJlYWQgPSBzcmMucmVhZFxyXG4gICAgaWYgKHR5cGVvZiBzcmMud3JpdGUgPT09ICdib29sZWFuJykgcGF0Y2gud3JpdGUgPSBzcmMud3JpdGVcclxuICAgIHJldHVybiBwYXRjaFxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU0RUNFXHU2N0U1XHU4QkUyXHU0RTMyXHU5MUNDXHU1M0Q2XHU0RTAwXHU0RTJBXHU1M0MyXHU2NTcwXHVGRjA4XHU1M0Q2XHU0RTBEXHU1MjMwXHU4RkQ0XHU1NkRFXHU3QTdBXHU0RTMyXHVGRjA5XHUzMDAyXHJcbiAgICogQHBhcmFtIHJlcSBcdThCRjdcdTZDNDJcdTVCRjlcdThDNjFcdTMwMDJcclxuICAgKiBAcGFyYW0gbmFtZSBcdTUzQzJcdTY1NzBcdTU0MERcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTUzQzJcdTY1NzBcdTUwM0NcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBxdWVyeVZhbHVlKHJlcTogSHR0cFJlcXVlc3QsIG5hbWU6IHN0cmluZyk6IHN0cmluZyB7XHJcbiAgICB0cnkge1xyXG4gICAgICByZXR1cm4gbmV3IFVSTChyZXEudXJsID8/ICcvJywgJ2h0dHA6Ly94Jykuc2VhcmNoUGFyYW1zLmdldChuYW1lKSA/PyAnJ1xyXG4gICAgfSBjYXRjaCB7XHJcbiAgICAgIHJldHVybiAnJ1xyXG4gICAgfVxyXG4gIH1cclxuXHJcbiAgcm91dGUoJy9zdGF0dXMnLCAoKSA9PiBjb250cm9sLnN0YXR1cygpKVxyXG5cclxuICByb3V0ZSgnL2NvbmZpZycsIGFzeW5jIChyZXEpID0+IHtcclxuICAgIC8vIEdFVCBcdThCRkJcdTkxNERcdTdGNkVcdUZGMENQT1NUIFx1NUI1OFx1OTE0RFx1N0Y2RVx1RkYwOFx1NTQyQiB0b2tlblx1RkYwQ1x1NjcyQ1x1NjczQVx1OTc2Mlx1Njc3Rlx1ODFFQVx1NURGMVx1NzUyOFx1RkYwOVxyXG4gICAgaWYgKHJlcS5tZXRob2QgIT09ICdQT1NUJykgcmV0dXJuIGNvbnRyb2wuY29uZmlnKClcclxuICAgIHJldHVybiBjb250cm9sLnNhdmUoYXdhaXQgcmVhZEJvZHkocmVxKSlcclxuICB9KVxyXG5cclxuICByb3V0ZSgnL2xvZ3MnLCAocmVxKSA9PiBjb250cm9sLmxvZ3MobG9nTGltaXQocmVxKSkpXHJcblxyXG4gIC8vIFx1OEMwM1x1OEJENVx1NzUyOFx1RkYxQVx1NkUwNVx1N0E3QVx1OTE0RFx1N0Y2RVx1MzAwMVx1NjVFNVx1NUZEN1x1NTQ4Q1x1NEYxQVx1OEJERFx1N0YxM1x1NUI1OFx1MzAwMlx1NTNFQVx1NjNBNVx1NTNENyBQT1NUXHVGRjBDXHU5MDdGXHU1MTREXHU4QkVGXHU4OUU2XHJcbiAgcm91dGUoJy9yZXNldCcsIChyZXEpID0+IChyZXEubWV0aG9kID09PSAnUE9TVCcgPyBjb250cm9sLnJlc2V0KCkgOiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogJ1x1OEJGN1x1NzUyOCBQT1NUIFx1NkUwNVx1N0E3QVx1NjNEMlx1NEVGNlx1NjU3MFx1NjM2RScgfSkpXHJcblxyXG4gIC8vIFx1NTNFQVx1NjNBNVx1NTNENyBQT1NUXHVGRjFBXHU5MDdGXHU1MTREIEdFVCBcdTk4ODRcdTUzRDYgLyBcdTY2NkVcdTkwMUFcdTk0RkVcdTYzQTVcdThCRUZcdTg5RTZcdUZGMENcdTk4N0FcdTYyNEJcdTY1MzZcdTdBODRcdThERThcdTdBRDlcdTg5RTZcdTUzRDFcdTk3NjJcclxuICByb3V0ZSgnL2xvZ3Mvb3BlbicsIChyZXEpID0+XHJcbiAgICByZXEubWV0aG9kID09PSAnUE9TVCcgPyBjb250cm9sLm9wZW5Mb2dzRGlyKCkgOiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogJ1x1OEJGN1x1NzUyOCBQT1NUIFx1NjI1M1x1NUYwMFx1NjVFNVx1NUZEN1x1NjU4N1x1NEVGNlx1NTkzOScgfSxcclxuICApXHJcblxyXG4gIHJvdXRlKCcvc25vd2x1bWEvY2hlY2snLCAocmVxKSA9PiB7XHJcbiAgICBsZXQgZGlyID0gJydcclxuICAgIHRyeSB7XHJcbiAgICAgIGRpciA9IG5ldyBVUkwocmVxLnVybCA/PyAnLycsICdodHRwOi8veCcpLnNlYXJjaFBhcmFtcy5nZXQoJ2RpcicpID8/ICcnXHJcbiAgICB9IGNhdGNoIHtcclxuICAgICAgLy8gVVJMIFx1NEUwRFx1NTQwOFx1NkNENVx1NUMzMVx1NjMwOVx1N0E3QVx1NzZFRVx1NUY1NVx1NjhDMFx1NjdFNVx1RkYwOFx1OEZENFx1NTZERVx1MzAwQ1x1OEZEOFx1NkNBMVx1NTg2Qlx1MzAwRFx1RkYwOVxyXG4gICAgfVxyXG4gICAgcmV0dXJuIGNvbnRyb2wuY2hlY2tEaXIoZGlyKVxyXG4gIH0pXHJcblxyXG4gIHJvdXRlKCcvc25vd2x1bWEvc3RhcnQnLCBhc3luYyAoKSA9PiB7XHJcbiAgICBjb25zdCByZXN1bHQgPSBhd2FpdCBjb250cm9sLnNub3dsdW1hU3RhcnQoKVxyXG4gICAgLy8gXHU3RjUxXHU1MTczXHU1MjFBXHU4RDc3XHU2NzY1XHVGRjFBXHU2MjhBIERTSCBcdTUxNzNcdTk1RURcdTY3MUZcdTk1RjRcdTc2ODRcdTZEODhcdTYwNkZcdTg4NjVcdTRFMDBcdTZCMjFcdUZGMDhcdTU5MzFcdThEMjVcdTRFMERcdTg5ODFcdTdEMjdcdUZGMENcdTRFMEJcdTZCMjFcdTU0MkZcdTUyQTggLyBcdTkxQ0RcdThGREVcdTRGMUFcdTUxOERcdThCRDVcdUZGMDlcclxuICAgIGlmIChyZXN1bHQub2spIHJ1bnRpbWUuc3RhcnQoKVxyXG4gICAgcmV0dXJuIHJlc3VsdFxyXG4gIH0pXHJcblxyXG4gIHJvdXRlKCcvc25vd2x1bWEvYXR0YWNoJywgYXN5bmMgKHJlcSkgPT4gY29udHJvbC5zbm93bHVtYUF0dGFjaChwaWRPZihhd2FpdCByZWFkQm9keShyZXEpKSkpXHJcbiAgcm91dGUoJy9zbm93bHVtYS91bmxvYWQnLCBhc3luYyAocmVxKSA9PiBjb250cm9sLnNub3dsdW1hVW5sb2FkKHBpZE9mKGF3YWl0IHJlYWRCb2R5KHJlcSkpKSlcclxuXHJcbiAgcm91dGUoJy9zbm93bHVtYS9wcm9jZXNzZXMnLCAoKSA9PiBjb250cm9sLnNub3dsdW1hUHJvY2Vzc2VzKCkpXHJcblxyXG4gIHJvdXRlKCcvc25vd2x1bWEvdGVzdC1zZW5kJywgKCkgPT4gY29udHJvbC5zbm93bHVtYVRlc3RTZW5kKCkpXHJcblxyXG4gIHJvdXRlKCcvc25vd2x1bWEvcmVzZXQtcGFzc3dvcmQnLCAoKSA9PiBjb250cm9sLnNub3dsdW1hUmVzZXRQYXNzd29yZCgpKVxyXG5cclxuICByb3V0ZSgnL3Nub3dsdW1hL3Bhc3N3b3JkJywgKCkgPT4gY29udHJvbC5zbm93bHVtYVBhc3N3b3JkKCkpXHJcblxyXG4gIC8vIC0tLS0tLS0tLS0gXHU2MTFGXHU3N0U1XHU1QzQyXHVGRjFBXHU0RjFBXHU4QkREXHU2NzQzXHU5NjUwIC8gXHU1NkRFXHU4ODY1XHU4RkRCXHU1RUE2IC8gXHU3RjNBXHU1M0UzIC8gXHU2MzA5XHU0RjFBXHU4QkREXHU2RTA1XHU5NjY0IC0tLS0tLS0tLS1cclxuXHJcbiAgcm91dGUoJy9hY2Nlc3MnLCAoKSA9PiAoeyBvazogdHJ1ZSwgb3duZXI6IHJ1bnRpbWUuYWNjZXNzLm93bmVyQ2hhdElkKCksIGNoYXRzOiBydW50aW1lLmFjY2Vzcy5saXN0KCkgfSkpXHJcblxyXG4gIHJvdXRlKCcvYmFja2ZpbGwnLCAoKSA9PiAoeyBvazogdHJ1ZSwgLi4ucnVudGltZS5iYWNrZmlsbFN0YXRlKCkgfSkpXHJcblxyXG4gIHJvdXRlKCcvZ2FwcycsIChyZXEpID0+IHtcclxuICAgIGNvbnN0IGNoYXRJZCA9IHF1ZXJ5VmFsdWUocmVxLCAnY2hhdElkJylcclxuICAgIHJldHVybiB7IG9rOiB0cnVlLCBnYXBzOiBydW50aW1lLmdhcHMubGlzdChjaGF0SWQgPT09ICcnID8gdW5kZWZpbmVkIDogY2hhdElkKSB9XHJcbiAgfSlcclxuXHJcbiAgcm91dGVQcmVmaXgoJy9hY2Nlc3MnLCBhc3luYyAoY2hhdElkLCByZXEpID0+IHtcclxuICAgIGlmICgocmVxLm1ldGhvZCA/PyAnR0VUJykudG9VcHBlckNhc2UoKSAhPT0gJ1BVVCcpIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogJ1x1OEJGN1x1NzUyOCBQVVQgXHU0RkVFXHU2NTM5XHU0RjFBXHU4QkREXHU2NzQzXHU5NjUwJyB9XHJcbiAgICByZXR1cm4geyBvazogdHJ1ZSwgLi4ucnVudGltZS5zZXRBY2Nlc3MoY2hhdElkLCBhY2Nlc3NQYXRjaChhd2FpdCByZWFkQm9keShyZXEpKSkgfVxyXG4gIH0pXHJcblxyXG4gIC8vIFx1NTI0RFx1N0FFRlx1NEYxQVx1NTE0OFx1NTA1QVx1NEU4Q1x1NkIyMVx1Nzg2RVx1OEJBNFx1RkYwQ1x1NEY0Nlx1NTQwRVx1N0FFRlx1NEUwRFx1NEY5RFx1OEQ1Nlx1NUI4M1x1RkYxQVx1NzZGNFx1NjNBNVx1OEMwM1x1NEU1Rlx1NjI2N1x1ODg0Q1x1RkYwQ2F1ZGl0IFx1OTFDQ1x1NzE2N1x1NjgzN1x1NzU1OVx1NzVENVxyXG4gIHJvdXRlUHJlZml4KCcvZmVlZCcsIGFzeW5jIChjaGF0SWQsIHJlcSkgPT4ge1xyXG4gICAgaWYgKChyZXEubWV0aG9kID8/ICdHRVQnKS50b1VwcGVyQ2FzZSgpICE9PSAnREVMRVRFJykgcmV0dXJuIHsgb2s6IGZhbHNlLCBtZXNzYWdlOiAnXHU4QkY3XHU3NTI4IERFTEVURSBcdTZFMDVcdTk2NjRcdTRGMUFcdThCRERcdTY1NzBcdTYzNkUnIH1cclxuICAgIHJldHVybiB7IG9rOiB0cnVlLCAuLi4oYXdhaXQgcnVudGltZS5yZW1vdmVDaGF0KGNoYXRJZCwgJ2FwaScpKSB9XHJcbiAgfSlcclxufVxyXG4iLCAiLy8gTHVtYSBcdTAwQjcgT25lQm90IFx1NTM4Nlx1NTNGMlx1NkQ4OFx1NjA2Rlx1NTJBOFx1NEY1Q1x1NEUwRVx1NUY1Mlx1NEUwMFx1NTMxNlxuLy9cbi8vIFx1NjcyQ1x1NUM0Mlx1NTNFQVx1NTA1QVx1NEUyNFx1NEVGNlx1NEU4Qlx1RkYxQVx1OEMwM1x1NEUwMFx1NkIyMSBnZXRfZ3JvdXBfbXNnX2hpc3RvcnkgLyBnZXRfZnJpZW5kX21zZ19oaXN0b3J5XHVGRjBDXHU2MjhBXHU1MzlGXHU1OUNCXHU2RDg4XHU2MDZGXHU1RjUyXHU0RTAwXHU1MzE2XHU2MjEwIEZlZWRSZWNvcmRcdTMwMDJcbi8vIFx1NEUwRFx1NTA1QVx1OTFDRFx1OEJENVx1MzAwMVx1NEUwRFx1NTA1QVx1OTY1MFx1NkQ0MVx1MzAwMVx1NEUwRFx1NTA1QVx1N0I1Nlx1NzU2NVx1MjAxNFx1MjAxNFx1NjM5Mlx1OTYxRlx1NEUwRVx1OTg4NFx1N0I5N1x1NTcyOCBzdG9yZS9iYWNrZmlsbC50c1x1MzAwMlxuLy9cbi8vIFx1NUI5RVx1NjVGNlx1NEU4Qlx1NEVGNlx1NEUwRVx1NTZERVx1ODg2NVx1NTE3MVx1NzUyOCB0b0ZlZWRSZWNvcmRcdUZGMENcdTRGRERcdThCQzFcdTRFMjRcdThGQjlcdTUxOTlcdTUxRkFcdTY3NjVcdTc2ODRcdTVFNDJcdTdCNDlcdTk1MkVcdTUzRTNcdTVGODRcdTRFMDBcdTgxRjRcdUZGMDhcdTg5QzFcdTMwMEFRUVx1NkQ4OFx1NjA2Rlx1NjNBNVx1NjUzNlx1NEUwRVx1NUI1OFx1NTBBOFx1NjczQVx1NTIzNlx1MzAwQlx1MDBBNzMuM1x1RkYwOVx1MzAwMlxuLy8gXHU3RkZCXHU5ODc1XHU1M0MyXHU2NTcwXHU3NTI4IG1lc3NhZ2Vfc2VxXHVGRjA4XHU4QkJFXHU4QkExXHU2NTg3XHU2ODYzXHU2ODA3XHU0RTg2XHUzMDBDXHU1RkM1XHU5ODdCXHU3NzFGXHU2NzNBXHU5QThDXHU4QkMxXHUzMDBEXHVGRjFCXHU3RjUxXHU1MTczXHU0RTBEXHU2NTJGXHU2MzAxXHU2NUY2XHU1M0VBXHU4MEZEXHU1M0Q2XHU2NzAwXHU4RkQxIE4gXHU2NzYxXHU5NzYwIG1pZCBcdTU0N0RcdTRFMkRcdUZGMDlcdTMwMDJcblxuaW1wb3J0IHR5cGUgeyBGZWVkUmVjb3JkIH0gZnJvbSAnLi4vc3RvcmUvdHlwZXMuanMnXG5pbXBvcnQgeyBjYWxsQWN0aW9uLCBlcnJvckRldGFpbCwgZmFpbFRleHQgfSBmcm9tICcuL2FjdGlvbi5qcydcbmltcG9ydCB0eXBlIHsgT25lQm90RW5kcG9pbnQgfSBmcm9tICcuL3R5cGVzLmpzJ1xuXG4vKiogXHU3RjUxXHU1MTczXHU4RkQ0XHU1NkRFXHU3Njg0XHU0RTAwXHU2NzYxXHU1Mzg2XHU1M0YyXHU2RDg4XHU2MDZGXHVGRjFBT25lQm90IHYxMSBcdTZEODhcdTYwNkZcdTRFOEJcdTRFRjZcdTUzQkJcdTYzODlcdTYzQThcdTkwMDFcdTU5MTZcdTU4RjNcdTU0MEVcdTc2ODRcdTVGNjJcdTcyQjZcdTMwMDIgKi9cbmV4cG9ydCBpbnRlcmZhY2UgSGlzdG9yeU1zZyB7XG4gIC8qKiBRUSBcdTZEODhcdTYwNkYgaWRcdUZGMENcdTVFNDJcdTdCNDlcdTRFM0JcdTk1MkVcdTk5OTZcdTkwMDlcdTMwMDIgKi9cbiAgbWVzc2FnZV9pZD86IG51bWJlciB8IHN0cmluZ1xuICAvKiogU25vd0x1bWEgXHU1M0U2XHU3RUQ5XHU3Njg0XHU3NzFGXHU1QjlFXHU2RDg4XHU2MDZGIGlkXHVGRjBDbWVzc2FnZV9pZCBcdTdGM0FcdTU5MzFcdTY1RjZcdTUxNUNcdTVFOTVcdTMwMDIgKi9cbiAgcmVhbF9pZD86IG51bWJlciB8IHN0cmluZ1xuICAvKiogT25lQm90IG1lc3NhZ2Vfc2VxXHVGRjBDXHU3RkZCXHU5ODc1XHU5NTFBXHU3MEI5XHUzMDAyICovXG4gIG1lc3NhZ2Vfc2VxPzogbnVtYmVyIHwgc3RyaW5nXG4gIC8qKiBcdTc5RDJcdTdFQTdcdTY1RjZcdTk1RjRcdTYyMzNcdUZGMDhcdTRFMkFcdTUyMkJcdTVCOUVcdTczQjBcdTdFRDlcdTZCRUJcdTc5RDJcdUZGMEN0b0ZlZWRSZWNvcmQgXHU0RjFBXHU1MjI0XHU2NUFEXHVGRjA5XHUzMDAyICovXG4gIHRpbWU/OiBudW1iZXJcbiAgLyoqIGdyb3VwIC8gcHJpdmF0ZVx1RkYwQ1x1NTM4Nlx1NTNGMlx1NjNBNVx1NTNFM1x1OTFDQ1x1NTNFRlx1ODBGRFx1NEUwRFx1N0VEOVx1RkYwQ1x1NjMwOVx1OEJGN1x1NkM0Mlx1NzY4NFx1NEYxQVx1OEJERFx1N0M3Qlx1NTc4Qlx1ODk4Nlx1NzZENlx1MzAwMiAqL1xuICBtZXNzYWdlX3R5cGU/OiBzdHJpbmdcbiAgLyoqIFx1NTNEMVx1OTAwMVx1ODAwNSBRUSBcdTUzRjdcdUZGMDhzZW5kZXIgXHU5MUNDXHU0RTVGXHU1M0VGXHU4MEZEXHU2NzA5XHVGRjA5XHUzMDAyICovXG4gIHVzZXJfaWQ/OiBudW1iZXIgfCBzdHJpbmdcbiAgLyoqIFx1N0ZBNFx1NTNGN1x1RkYwQ1x1NzlDMVx1ODA0QVx1NkNBMVx1NjcwOVx1MzAwMiAqL1xuICBncm91cF9pZD86IG51bWJlciB8IHN0cmluZ1xuICAvKiogXHU2RDg4XHU2MDZGXHU2QkI1XHU2NTcwXHU3RUM0XHVGRjBDXHU2MjE2XHU1QjU3XHU3QjI2XHU0RTMyXHU1RjYyXHU1RjBGXHU3Njg0IENRIFx1NzgwMVx1MzAwMiAqL1xuICBtZXNzYWdlPzogdW5rbm93blxuICAvKiogXHU1MzlGXHU1OUNCIENRIFx1NzgwMVx1NjU4N1x1NjcyQ1x1RkYwQ21lc3NhZ2UgXHU3RjNBXHU1OTMxXHU2NUY2XHU1MTVDXHU1RTk1XHUzMDAyICovXG4gIHJhd19tZXNzYWdlPzogc3RyaW5nXG4gIC8qKiBcdTUzRDFcdTkwMDFcdTgwMDVcdTRGRTFcdTYwNkZcdTMwMDIgKi9cbiAgc2VuZGVyPzoge1xuICAgIHVzZXJfaWQ/OiBudW1iZXIgfCBzdHJpbmdcbiAgICBuaWNrbmFtZT86IHN0cmluZ1xuICAgIGNhcmQ/OiBzdHJpbmdcbiAgICByb2xlPzogc3RyaW5nXG4gIH1cbn1cblxuLyoqIFx1NjJDOVx1NTM4Nlx1NTNGMlx1NjVGNlx1NzY4NFx1NTNFRlx1OTAwOVx1NTNDMlx1NjU3MFx1MzAwMiAqL1xuZXhwb3J0IGludGVyZmFjZSBIaXN0b3J5T3B0aW9ucyB7XG4gIC8qKiBcdTdGRkJcdTk4NzVcdTk1MUFcdTcwQjlcdUZGMUFcdTRFQ0VcdThGRDlcdTRFMkEgc2VxIFx1NUY4MFx1NTZERVx1NTNENlx1RkYxQlx1NEUwRFx1NEYyMCA9IFx1NTNENlx1NjcwMFx1OEZEMVx1NEUwMFx1OTg3NVx1MzAwMiAqL1xuICBzZXE/OiBudW1iZXJcbiAgLyoqIFx1NTM1NVx1OTg3NVx1Njc2MVx1NjU3MFx1RkYwQ1x1OUVEOFx1OEJBNCA1MFx1MzAwMiAqL1xuICBjb3VudD86IG51bWJlclxuICAvKiogXHU4RDg1XHU2NUY2XHVGRjA4XHU2QkVCXHU3OUQyXHVGRjA5XHVGRjBDXHU5RUQ4XHU4QkE0IDggXHU3OUQyXHUzMDAyICovXG4gIHRpbWVvdXRNcz86IG51bWJlclxufVxuXG4vKiogXHU1RjUyXHU0RTAwXHU1MzE2XHU0RTAwXHU2NzYxXHU2RDg4XHU2MDZGXHU2NUY2XHU3NTI4XHU1MjMwXHU3Njg0XHU1OTE2XHU5MEU4XHU0RkUxXHU2MDZGXHUzMDAyICovXG5leHBvcnQgaW50ZXJmYWNlIE5vcm1hbGl6ZU9wdGlvbnMge1xuICAvKiogXHU2NzNBXHU1NjY4XHU0RUJBIFFRIFx1NTNGN1x1RkYxQVx1NzUyOFx1Njc2NVx1NTIyNFx1NUI5QSBhdEJvdFx1RkYwQ1x1NEU1Rlx1NzUyOFx1Njc2NVx1NTNCQlx1NjM4OVx1NUJGOVx1NjczQVx1NTY2OFx1NEVCQVx1ODFFQVx1NURGMVx1NzY4NCBAIFx1NjU4N1x1NjcyQ1x1MzAwMiAqL1xuICBzZWxmVWluPzogc3RyaW5nXG59XG5cbi8qKlxuICogXHU2MjhBXHU2NzJBXHU3N0U1XHU1MDNDXHU2NTM2XHU3QTg0XHU2MjEwXHU2NzA5XHU5NjUwXHU2NTcwXHU1QjU3XHVGRjBDXHU5NzVFXHU2NTcwXHU1QjU3XHU4RkQ0XHU1NkRFIG51bGxcdTMwMDJcbiAqIEBwYXJhbSB2YWx1ZSBcdTUzOUZcdTU5Q0JcdTUwM0NcdUZGMDhcdTUzRUZcdTgwRkRcdTY2MkZcdTY1NzBcdTVCNTdcdTVCNTdcdTdCMjZcdTRFMzJcdUZGMDlcdTMwMDJcbiAqIEByZXR1cm5zIFx1NjU3MFx1NUI1N1x1NjIxNiBudWxsXHUzMDAyXG4gKi9cbmZ1bmN0aW9uIG51bWJlck9yTnVsbCh2YWx1ZTogdW5rbm93bik6IG51bWJlciB8IG51bGwge1xuICBjb25zdCBwYXJzZWQgPVxuICAgIHR5cGVvZiB2YWx1ZSA9PT0gJ251bWJlcicgPyB2YWx1ZSA6IHR5cGVvZiB2YWx1ZSA9PT0gJ3N0cmluZycgJiYgdmFsdWUudHJpbSgpICE9PSAnJyA/IE51bWJlcih2YWx1ZSkgOiBOdW1iZXIuTmFOXG4gIHJldHVybiBOdW1iZXIuaXNGaW5pdGUocGFyc2VkKSA/IHBhcnNlZCA6IG51bGxcbn1cblxuLyoqXG4gKiBcdTYyOEFcdTc5RDJcdTdFQTcgLyBcdTZCRUJcdTc5RDJcdTdFQTdcdTY1RjZcdTk1RjRcdTYyMzNcdTdFREZcdTRFMDBcdTYyMTBcdTZCRUJcdTc5RDJcdUZGMUJcdTdGM0FcdTY1RjZcdTk1RjRcdThGRDRcdTU2REUgMFx1RkYwOFx1OEMwM1x1NzUyOFx1NjVCOVx1NjMwOVx1MzAwQ1x1NjcyQVx1NzdFNVx1NjVGNlx1OTVGNFx1MzAwRFx1NTkwNFx1NzQwNlx1RkYwOVx1MzAwMlxuICogQHBhcmFtIHRpbWUgXHU3RjUxXHU1MTczXHU3RUQ5XHU3Njg0IHRpbWUgXHU1QjU3XHU2QkI1XHUzMDAyXG4gKiBAcmV0dXJucyBcdTZCRUJcdTc5RDJcdTY1RjZcdTk1RjRcdTYyMzNcdTMwMDJcbiAqL1xuZnVuY3Rpb24gdG9NaWxsaXModGltZTogdW5rbm93bik6IG51bWJlciB7XG4gIGNvbnN0IHZhbHVlID0gbnVtYmVyT3JOdWxsKHRpbWUpXG4gIGlmICh2YWx1ZSA9PT0gbnVsbCB8fCB2YWx1ZSA8PSAwKSByZXR1cm4gMFxuICByZXR1cm4gTWF0aC5yb3VuZCh2YWx1ZSA+IDFlMTIgPyB2YWx1ZSA6IHZhbHVlICogMTAwMClcbn1cblxuLyoqXG4gKiBcdTYyOEFcdTZEODhcdTYwNkZcdTZCQjVcdTVGNTJcdTRFMDBcdTUzMTZcdTYyMTBcdTdFQUZcdTY1ODdcdTVCNTdcdTMwMDFcdTZCQjVcdTdDN0JcdTU3OEJcdTMwMDFAXHU2NzNBXHU1NjY4XHU0RUJBXHUzMDAxXHU1NkRFXHU1OTBEXHU3NkVFXHU2ODA3XHUzMDAyXG4gKiBcdTVCNTdcdTdCMjZcdTRFMzJcdTVGNjJcdTVGMEZcdTc2ODQgQ1EgXHU3ODAxXHU1M0VBXHU1M0Q2XHU1M0JCXHU2Mzg5IENRIFx1NjgwN1x1OEJCMFx1NTQwRVx1NzY4NFx1N0VBRlx1NjU4N1x1NUI1N1x1RkYwOFx1NEUwRVx1NTNDMlx1ODAwM1x1OTg3OVx1NzZFRSBpbmJvdW5kLmpzIFx1NTQwQ1x1NTNFM1x1NUY4NFx1RkYwOVx1MzAwMlxuICogQHBhcmFtIHJhdyBcdTZEODhcdTYwNkZcdTZCQjVcdTY1NzBcdTdFQzRcdTYyMTZcdTUzOUZcdTU5Q0JcdTVCNTdcdTdCMjZcdTRFMzJcdTMwMDJcbiAqIEBwYXJhbSBzZWxmVWluIFx1NjczQVx1NTY2OFx1NEVCQSBRUSBcdTUzRjdcdUZGMDhcdTdBN0FcdTRFMzJcdTg4NjhcdTc5M0FcdTRFMERcdTc3RTVcdTkwNTNcdUZGMENcdTZCNjRcdTY1RjZcdTRFRkJcdTRGNTUgQCBcdTkwRkRcdTYzMDlcdTMwMENAXHU2N0QwXHU0RUJBXHUzMDBEXHU4QkIwXHU1RjU1XHVGRjA5XHUzMDAyXG4gKiBAcmV0dXJucyBcdTVGNTJcdTRFMDBcdTUzMTZcdTdFRDNcdTY3OUNcdTMwMDJcbiAqL1xuZnVuY3Rpb24gbm9ybWFsaXplTWVzc2FnZShcbiAgcmF3OiB1bmtub3duLFxuICBzZWxmVWluOiBzdHJpbmcsXG4pOiB7IHRleHQ6IHN0cmluZzsgc2Vnczogc3RyaW5nW107IGF0Qm90OiBib29sZWFuOyByZXBseVRvOiBzdHJpbmcgfCBudWxsIH0ge1xuICBjb25zdCBzZWdzOiBzdHJpbmdbXSA9IFtdXG4gIGNvbnN0IHRleHRzOiBzdHJpbmdbXSA9IFtdXG4gIGxldCBhdEJvdCA9IGZhbHNlXG4gIGxldCByZXBseVRvOiBzdHJpbmcgfCBudWxsID0gbnVsbFxuXG4gIGNvbnN0IHNlZ21lbnRzOiB1bmtub3duW10gPSBBcnJheS5pc0FycmF5KHJhdylcbiAgICA/IHJhd1xuICAgIDogdHlwZW9mIHJhdyA9PT0gJ3N0cmluZydcbiAgICAgID8gW3sgdHlwZTogJ3RleHQnLCBkYXRhOiB7IHRleHQ6IHJhdy5yZXBsYWNlKC9cXFtDUTpbXlxcXV0qXFxdL2csICcnKSB9IH1dXG4gICAgICA6IFtdXG5cbiAgZm9yIChjb25zdCBpdGVtIG9mIHNlZ21lbnRzKSB7XG4gICAgaWYgKCFpdGVtIHx8IHR5cGVvZiBpdGVtICE9PSAnb2JqZWN0JykgY29udGludWVcbiAgICBjb25zdCBzZWcgPSBpdGVtIGFzIHsgdHlwZT86IHVua25vd247IGRhdGE/OiB1bmtub3duIH1cbiAgICBjb25zdCB0eXBlID0gdHlwZW9mIHNlZy50eXBlID09PSAnc3RyaW5nJyA/IHNlZy50eXBlIDogJydcbiAgICBjb25zdCBkYXRhID0gKHNlZy5kYXRhICYmIHR5cGVvZiBzZWcuZGF0YSA9PT0gJ29iamVjdCcgPyBzZWcuZGF0YSA6IHt9KSBhcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPlxuICAgIGlmICh0eXBlKSBzZWdzLnB1c2godHlwZSlcbiAgICBzd2l0Y2ggKHR5cGUpIHtcbiAgICAgIGNhc2UgJ3RleHQnOlxuICAgICAgICB0ZXh0cy5wdXNoKFN0cmluZyhkYXRhLnRleHQgPz8gJycpKVxuICAgICAgICBicmVha1xuICAgICAgY2FzZSAnYXQnOiB7XG4gICAgICAgIGNvbnN0IHFxID0gU3RyaW5nKGRhdGEucXEgPz8gJycpXG4gICAgICAgIGlmIChzZWxmVWluICE9PSAnJyAmJiBxcSA9PT0gc2VsZlVpbikgYXRCb3QgPSB0cnVlXG4gICAgICAgIGVsc2UgdGV4dHMucHVzaChgQCR7U3RyaW5nKGRhdGEubmFtZSA/PyBxcSl9IGApXG4gICAgICAgIGJyZWFrXG4gICAgICB9XG4gICAgICBjYXNlICdyZXBseSc6XG4gICAgICAgIHJlcGx5VG8gPSBTdHJpbmcoZGF0YS5pZCA/PyAnJykgfHwgbnVsbFxuICAgICAgICBicmVha1xuICAgICAgY2FzZSAnZmFjZSc6XG4gICAgICAgIHRleHRzLnB1c2goJ1tcdTg4NjhcdTYwQzVdJylcbiAgICAgICAgYnJlYWtcbiAgICAgIGNhc2UgJ21mYWNlJzpcbiAgICAgICAgdGV4dHMucHVzaCgnW1x1ODg2OFx1NjBDNVx1NTMwNV0nKVxuICAgICAgICBicmVha1xuICAgICAgY2FzZSAnaW1hZ2UnOlxuICAgICAgICB0ZXh0cy5wdXNoKCdbXHU1NkZFXHU3MjQ3XScpXG4gICAgICAgIGJyZWFrXG4gICAgICBjYXNlICdyZWNvcmQnOlxuICAgICAgICB0ZXh0cy5wdXNoKCdbXHU4QkVEXHU5N0YzXScpXG4gICAgICAgIGJyZWFrXG4gICAgICBjYXNlICd2aWRlbyc6XG4gICAgICAgIHRleHRzLnB1c2goJ1tcdTg5QzZcdTk4OTFdJylcbiAgICAgICAgYnJlYWtcbiAgICAgIGNhc2UgJ2ZpbGUnOlxuICAgICAgICB0ZXh0cy5wdXNoKGBbXHU2NTg3XHU0RUY2ICR7U3RyaW5nKGRhdGEubmFtZSA/PyBkYXRhLmZpbGUgPz8gJycpfV1gKVxuICAgICAgICBicmVha1xuICAgICAgY2FzZSAnanNvbic6XG4gICAgICBjYXNlICd4bWwnOlxuICAgICAgICB0ZXh0cy5wdXNoKCdbXHU1MzYxXHU3MjQ3XHU2RDg4XHU2MDZGXScpXG4gICAgICAgIGJyZWFrXG4gICAgICBjYXNlICdwb2tlJzpcbiAgICAgICAgdGV4dHMucHVzaCgnW1x1NjIzM1x1NEUwMFx1NjIzM10nKVxuICAgICAgICBicmVha1xuICAgICAgY2FzZSAnZm9yd2FyZCc6XG4gICAgICAgIHRleHRzLnB1c2goJ1tcdTU0MDhcdTVFNzZcdThGNkNcdTUzRDFdJylcbiAgICAgICAgYnJlYWtcbiAgICAgIGRlZmF1bHQ6XG4gICAgICAgIGJyZWFrXG4gICAgfVxuICB9XG5cbiAgLy8gQCBcdTZCQjVcdTgxRUFcdTVFMjZcdTVDM0VcdTk2OEZcdTdBN0FcdTY4M0NcdUZGMENcdTcyNDdcdTZCQjVcdTk5OTZcdTVDM0VcdTUzQzhcdTVFMzhcdTY3MDlcdTdBN0FcdTY4M0NcdUZGMUFcdTU0MDhcdTVFNzZcdTU0MEVcdTYyOEFcdThGREVcdTdFRURcdTdBN0FcdTY4M0NcdTY1MzZcdTYyMTBcdTRFMDBcdTRFMkFcdUZGMENcdTkwN0ZcdTUxNERcdTMwMENAXHU2NzRFXHU1NkRCICBcdTRFMDBcdThENzdcdTMwMERcbiAgY29uc3QgdGV4dCA9IHRleHRzXG4gICAgLmpvaW4oJycpXG4gICAgLnJlcGxhY2UoL1sgXFx0XXsyLH0vZywgJyAnKVxuICAgIC5yZXBsYWNlKC9cXHMrXFxuL2csICdcXG4nKVxuICAgIC50cmltKClcbiAgcmV0dXJuIHsgdGV4dCwgc2VncywgYXRCb3QsIHJlcGx5VG8gfVxufVxuXG4vKipcbiAqIFx1NjI4QSBPbmVCb3QgXHU1MzlGXHU1OUNCXHU2RDg4XHU2MDZGXHU1RjUyXHU0RTAwXHU1MzE2XHU2MjEwIGZlZWQgXHU4QkIwXHU1RjU1XHUzMDAyXG4gKiBcdTVCOUVcdTY1RjZcdTRFOEJcdTRFRjZcdTRFMEVcdTUzODZcdTUzRjJcdTU2REVcdTg4NjVcdTkwRkRcdThENzBcdThGRDlcdTRFMDBcdTRFRkRcdUZGMENcdTRGRERcdThCQzFcdTVFNDJcdTdCNDlcdTk1MkVcdUZGMDhtaWQgLyBzZXEgLyBcdTUxODVcdTVCQjlcdTU0QzhcdTVFMENcdUZGMDlcdTUzRTNcdTVGODRcdTRFMDBcdTgxRjRcdTMwMDJcbiAqIEBwYXJhbSBtc2cgXHU1MzlGXHU1OUNCXHU2RDg4XHU2MDZGXHUzMDAyXG4gKiBAcGFyYW0gY2hhdElkIFx1NEYxQVx1OEJERCBpZFx1RkYwOCdncm91cDoxMjMnIHwgJ3ByaXZhdGU6Nzg5J1x1RkYwOVx1MzAwMlxuICogQHBhcmFtIGJmIFx1NTZERVx1ODg2NVx1NTM5Rlx1NTZFMFx1RkYxQlx1NUI5RVx1NjVGNlx1NkQ4OFx1NjA2Rlx1NEYyMCBudWxsXHUzMDAyXG4gKiBAcGFyYW0gb3B0aW9ucy5zZWxmVWluIFx1NjczQVx1NTY2OFx1NEVCQSBRUSBcdTUzRjdcdUZGMENcdTc1MjhcdTY3NjVcdTUyMjRcdTVCOUEgYXRCb3RcdTMwMDJcbiAqIEByZXR1cm5zIGZlZWQgXHU4QkIwXHU1RjU1XHUzMDAyXG4gKi9cbmV4cG9ydCBmdW5jdGlvbiB0b0ZlZWRSZWNvcmQoXG4gIG1zZzogSGlzdG9yeU1zZyxcbiAgY2hhdElkOiBzdHJpbmcsXG4gIGJmOiBGZWVkUmVjb3JkWydiZiddLFxuICBvcHRpb25zOiBOb3JtYWxpemVPcHRpb25zID0ge30sXG4pOiBGZWVkUmVjb3JkIHtcbiAgY29uc3Qgc2VuZGVyID0gbXNnLnNlbmRlciA/PyB7fVxuICBjb25zdCB1aWQgPSBTdHJpbmcoc2VuZGVyLnVzZXJfaWQgPz8gbXNnLnVzZXJfaWQgPz8gJycpXG4gIGNvbnN0IG1lc3NhZ2VJZCA9IG1zZy5tZXNzYWdlX2lkID8/IG1zZy5yZWFsX2lkXG4gIGNvbnN0IG5vcm1hbGl6ZWQgPSBub3JtYWxpemVNZXNzYWdlKG1zZy5tZXNzYWdlID8/IG1zZy5yYXdfbWVzc2FnZSwgb3B0aW9ucy5zZWxmVWluID8/ICcnKVxuXG4gIHJldHVybiB7XG4gICAgdjogMSxcbiAgICBjaGF0SWQsXG4gICAga2luZDogY2hhdElkLnN0YXJ0c1dpdGgoJ2dyb3VwOicpID8gJ2dyb3VwJyA6ICdwcml2YXRlJyxcbiAgICBtaWQ6IG1lc3NhZ2VJZCA9PT0gdW5kZWZpbmVkIHx8IG1lc3NhZ2VJZCA9PT0gbnVsbCB8fCBtZXNzYWdlSWQgPT09ICcnID8gbnVsbCA6IFN0cmluZyhtZXNzYWdlSWQpLFxuICAgIHNlcTogbnVtYmVyT3JOdWxsKG1zZy5tZXNzYWdlX3NlcSksXG4gICAgYXQ6IHRvTWlsbGlzKG1zZy50aW1lKSxcbiAgICB1aWQsXG4gICAgbmljazogU3RyaW5nKHNlbmRlci5jYXJkIHx8IHNlbmRlci5uaWNrbmFtZSB8fCB1aWQpLFxuICAgIHJvbGU6IFN0cmluZyhzZW5kZXIucm9sZSA/PyAnJyksXG4gICAgdGV4dDogbm9ybWFsaXplZC50ZXh0LFxuICAgIHNlZ3M6IG5vcm1hbGl6ZWQuc2VncyxcbiAgICBhdEJvdDogbm9ybWFsaXplZC5hdEJvdCxcbiAgICByZXBseVRvOiBub3JtYWxpemVkLnJlcGx5VG8sXG4gICAgcmVjYWxsZWQ6IGZhbHNlLFxuICAgIHNyYzogYmYgPT09IG51bGwgPyAnbGl2ZScgOiAnYmFja2ZpbGwnLFxuICAgIGJmLFxuICB9XG59XG5cbi8qKlxuICogXHU0RUNFXHU3RjUxXHU1MTczXHU1NENEXHU1RTk0XHU5MUNDXHU1M0Q2XHU1MUZBXHU2RDg4XHU2MDZGXHU2NTcwXHU3RUM0XHVGRjA4XHU1MTdDXHU1QkI5IGRhdGEubWVzc2FnZXMgXHU0RTBFXHU5ODc2XHU1QzQyIG1lc3NhZ2VzIFx1NEUyNFx1NzlDRFx1NTMwNVx1NkNENVx1RkYwOVx1MzAwMlxuICogQHBhcmFtIGpzb24gXHU3RjUxXHU1MTczXHU1NENEXHU1RTk0XHUzMDAyXG4gKiBAcmV0dXJucyBcdTZEODhcdTYwNkZcdTY1NzBcdTdFQzRcdUZGMDhcdTk3NUVcdTVCRjlcdThDNjFcdTY3NjFcdTc2RUVcdTc2RjRcdTYzQTVcdTRFMjJcdTVGMDNcdUZGMDlcdTMwMDJcbiAqL1xuZnVuY3Rpb24gbWVzc2FnZXNPZihqc29uOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPik6IEhpc3RvcnlNc2dbXSB7XG4gIGNvbnN0IGRhdGEgPSBqc29uLmRhdGEgJiYgdHlwZW9mIGpzb24uZGF0YSA9PT0gJ29iamVjdCcgPyAoanNvbi5kYXRhIGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+KSA6IHt9XG4gIGNvbnN0IGxpc3QgPSBkYXRhLm1lc3NhZ2VzID8/IGpzb24ubWVzc2FnZXNcbiAgcmV0dXJuIEFycmF5LmlzQXJyYXkobGlzdCkgPyBsaXN0LmZpbHRlcigoaXRlbSk6IGl0ZW0gaXMgSGlzdG9yeU1zZyA9PiBCb29sZWFuKGl0ZW0pICYmIHR5cGVvZiBpdGVtID09PSAnb2JqZWN0JykgOiBbXVxufVxuXG4vKipcbiAqIFx1NjJDOVx1NEUwMFx1OTg3NVx1NTM4Nlx1NTNGMlx1NkQ4OFx1NjA2Rlx1RkYwOFx1N0ZBNCAvIFx1NzlDMVx1ODA0QVx1NTE3MVx1NzUyOFx1RkYwOVx1MzAwMlxuICogQHBhcmFtIGVuZHBvaW50IFx1N0Y1MVx1NTE3M1x1NTczMFx1NTc0MFx1MzAwMlxuICogQHBhcmFtIGFjdGlvbiBcdTUyQThcdTRGNUNcdTU0MERcdTMwMDJcbiAqIEBwYXJhbSBpZEZpZWxkIFx1NEYxQVx1OEJERCBpZCBcdTc2ODRcdTVCNTdcdTZCQjVcdTU0MERcdUZGMDhncm91cF9pZCAvIHVzZXJfaWRcdUZGMDlcdTMwMDJcbiAqIEBwYXJhbSBpZCBcdTRGMUFcdThCRERcdTUzRjdcdTMwMDJcbiAqIEBwYXJhbSBvcHRzIFx1N0ZGQlx1OTg3NVx1NEUwRVx1OEQ4NVx1NjVGNlx1NTNDMlx1NjU3MFx1MzAwMlxuICogQHJldHVybnMgXHU1MzlGXHU1OUNCXHU2RDg4XHU2MDZGXHU2NTcwXHU3RUM0XHVGRjFCXHU1OTMxXHU4RDI1XHU2MjlCXHU5NTE5XHVGRjA4XHU5NTE5XHU4QkVGXHU0RkUxXHU2MDZGXHU1NDJCXHU1MzlGXHU1NkUwXHVGRjA5XHVGRjBDXHU0RTBEXHU5MUNEXHU4QkQ1XHUzMDAyXG4gKi9cbmFzeW5jIGZ1bmN0aW9uIGZldGNoSGlzdG9yeShcbiAgZW5kcG9pbnQ6IE9uZUJvdEVuZHBvaW50LFxuICBhY3Rpb246IHN0cmluZyxcbiAgaWRGaWVsZDogJ2dyb3VwX2lkJyB8ICd1c2VyX2lkJyxcbiAgaWQ6IHN0cmluZyxcbiAgb3B0czogSGlzdG9yeU9wdGlvbnMsXG4pOiBQcm9taXNlPEhpc3RvcnlNc2dbXT4ge1xuICBpZiAoIWVuZHBvaW50Lmh0dHBVcmwpIHRocm93IG5ldyBFcnJvcignXHU2Q0ExXHU2NzA5IE9uZUJvdCBIVFRQIFx1NTczMFx1NTc0MFx1RkYxQVx1OEJGN1x1NTE0OFx1NTcyOCBTbm93THVtYSBcdTYzQTdcdTUyMzZcdTUzRjBcdTkxQ0NcdTVGMDBcdTRFMDBcdTRFMkEgSFRUUCBcdTY3MERcdTUyQTEnKVxuICBjb25zdCBudW1lcmljID0gTnVtYmVyKFN0cmluZyhpZCB8fCAnJykudHJpbSgpKVxuICBpZiAoIU51bWJlci5pc0ludGVnZXIobnVtZXJpYykgfHwgbnVtZXJpYyA8PSAwKSB0aHJvdyBuZXcgRXJyb3IoYCR7aWRGaWVsZH0gXHU0RTBEXHU1NDA4XHU2Q0Q1XHVGRjFBJHtpZH1gKVxuXG4gIGNvbnN0IHBheWxvYWQ6IFJlY29yZDxzdHJpbmcsIHVua25vd24+ID0geyBbaWRGaWVsZF06IG51bWVyaWMsIGNvdW50OiBvcHRzLmNvdW50ID8/IDUwIH1cbiAgaWYgKG9wdHMuc2VxICE9PSB1bmRlZmluZWQpIHBheWxvYWQubWVzc2FnZV9zZXEgPSBvcHRzLnNlcVxuXG4gIGxldCBqc29uOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPlxuICB0cnkge1xuICAgIGpzb24gPSBhd2FpdCBjYWxsQWN0aW9uKGVuZHBvaW50LCBhY3Rpb24sIHBheWxvYWQsIG9wdHMudGltZW91dE1zID8/IDgwMDApXG4gIH0gY2F0Y2ggKGVycm9yKSB7XG4gICAgdGhyb3cgbmV3IEVycm9yKGAke2FjdGlvbn0gXHU4QkY3XHU2QzQyXHU1OTMxXHU4RDI1XHVGRjFBJHtlcnJvckRldGFpbChlcnJvcil9YClcbiAgfVxuICBpZiAoIShqc29uLnN0YXR1cyA9PT0gJ29rJyB8fCBqc29uLnJldGNvZGUgPT09IDApKSB0aHJvdyBuZXcgRXJyb3IoYCR7YWN0aW9ufSBcdTU5MzFcdThEMjVcdUZGMUEke2ZhaWxUZXh0KGpzb24pfWApXG4gIHJldHVybiBtZXNzYWdlc09mKGpzb24pXG59XG5cbi8qKlxuICogXHU2MkM5XHU3RkE0XHU4MDRBXHU1Mzg2XHU1M0YyXHUzMDAyXG4gKiBAcGFyYW0gZW5kcG9pbnQgXHU3RjUxXHU1MTczXHU1NzMwXHU1NzQwXHUzMDAyXG4gKiBAcGFyYW0gZ3JvdXBJZCBcdTdGQTRcdTUzRjdcdTMwMDJcbiAqIEBwYXJhbSBvcHRzIFx1N0ZGQlx1OTg3NVx1NEUwRVx1OEQ4NVx1NjVGNlx1NTNDMlx1NjU3MFx1MzAwMlxuICogQHJldHVybnMgXHU1MzlGXHU1OUNCXHU2RDg4XHU2MDZGXHU2NTcwXHU3RUM0XHVGRjA4XHU3RjUxXHU1MTczXHU3RUQ5XHU3Njg0XHU5ODdBXHU1RThGXHVGRjBDXHU5MDFBXHU1RTM4XHU2MzA5XHU2NUY2XHU5NUY0XHU1MzQ3XHU1RThGXHVGRjA5XHUzMDAyXG4gKi9cbmV4cG9ydCBhc3luYyBmdW5jdGlvbiBmZXRjaEdyb3VwSGlzdG9yeShcbiAgZW5kcG9pbnQ6IE9uZUJvdEVuZHBvaW50LFxuICBncm91cElkOiBzdHJpbmcsXG4gIG9wdHM6IEhpc3RvcnlPcHRpb25zID0ge30sXG4pOiBQcm9taXNlPEhpc3RvcnlNc2dbXT4ge1xuICByZXR1cm4gZmV0Y2hIaXN0b3J5KGVuZHBvaW50LCAnZ2V0X2dyb3VwX21zZ19oaXN0b3J5JywgJ2dyb3VwX2lkJywgZ3JvdXBJZCwgb3B0cylcbn1cblxuLyoqXG4gKiBcdTYyQzlcdTc5QzFcdTgwNEFcdTUzODZcdTUzRjJcdTMwMDJcbiAqIEBwYXJhbSBlbmRwb2ludCBcdTdGNTFcdTUxNzNcdTU3MzBcdTU3NDBcdTMwMDJcbiAqIEBwYXJhbSB1c2VySWQgXHU1QkY5XHU2NUI5IFFRIFx1NTNGN1x1MzAwMlxuICogQHBhcmFtIG9wdHMgXHU3RkZCXHU5ODc1XHU0RTBFXHU4RDg1XHU2NUY2XHU1M0MyXHU2NTcwXHUzMDAyXG4gKiBAcmV0dXJucyBcdTUzOUZcdTU5Q0JcdTZEODhcdTYwNkZcdTY1NzBcdTdFQzRcdTMwMDJcbiAqL1xuZXhwb3J0IGFzeW5jIGZ1bmN0aW9uIGZldGNoRnJpZW5kSGlzdG9yeShcbiAgZW5kcG9pbnQ6IE9uZUJvdEVuZHBvaW50LFxuICB1c2VySWQ6IHN0cmluZyxcbiAgb3B0czogSGlzdG9yeU9wdGlvbnMgPSB7fSxcbik6IFByb21pc2U8SGlzdG9yeU1zZ1tdPiB7XG4gIHJldHVybiBmZXRjaEhpc3RvcnkoZW5kcG9pbnQsICdnZXRfZnJpZW5kX21zZ19oaXN0b3J5JywgJ3VzZXJfaWQnLCB1c2VySWQsIG9wdHMpXG59XG4iLCAiLy8gTHVtYSBcdTAwQjcgXHU0RjFBXHU4QkREXHU4QkZCXHU1MTk5XHU2NzQzXHU5NjUwXHVGRjA4XHU2NzJDXHU1QzQyXHU0RTBEXHU0RjlEXHU4RDU2XHU0RUZCXHU0RjU1IERTSCAvIE9uZUJvdCBcdTRFRTNcdTc4MDFcdUZGMDlcbi8vXG4vLyBcdThCQkVcdThCQTFcdTg5QzFcdTMwMEFRUSBcdTZEODhcdTYwNkZcdTYzQTVcdTY1MzZcdTRFMEVcdTVCNThcdTUwQThcdTY3M0FcdTUyMzZcdTMwMEJcdTAwQTdcdTRFOENcdUZGMUFcdTZCQ0ZcdTRFMkFcdTRGMUFcdThCRERcdTRFMjRcdTRFMkFcdTcyRUNcdTdBQ0JcdTVGMDBcdTUxNzNcdUZGMENcbi8vICAgXHU4QkZCXHU2NzQzXHU5NjUwID0gXHU1MTQxXHU4QkI4XHU2M0E1XHU2NTM2XHUzMDAxXHU1QjU4XHU1MEE4XHUzMDAxXHU2RDg4XHU4RDM5XHU4QkU1XHU0RjFBXHU4QkREXHU3Njg0XHU2RDg4XHU2MDZGXHVGRjA4XHU0RThCXHU0RUY2XHU1MTY1XHU1M0UzXHU3QjJDXHU0RTAwXHU5MDUzXHU5NUY4XHVGRjBDXHU3QkExXHU1MjMwXHU4NDNEXHU3NkQ4XHVGRjA5XHVGRjFCXG4vLyAgIFx1NTE5OVx1Njc0M1x1OTY1MCA9IFx1NTE0MVx1OEJCOFx1NTQxMVx1OEJFNVx1NEYxQVx1OEJERFx1NTNEMVx1OTAwMVx1NEVGQlx1NEY1NVx1NTE4NVx1NUJCOVx1RkYwOFx1NjI5NVx1OTAxMlx1NUM0Mlx1NTUyRlx1NEUwMFx1NTFGQVx1NTNFM1x1NjhDMFx1NjdFNVx1RkYwOVx1MzAwMlxuLy9cbi8vIFx1NEUwOVx1Njc2MVx1Nzg2Q1x1ODlDNFx1NTIxOVx1RkYxQVxuLy8gICAxLiBcdTRFM0JcdTRFQkFcdTc5QzFcdTgwNEFcdTYwNTJcdTRFM0FcdThCRkIgKyBcdTUxOTlcdUZGMENcdTc1MzFcdTRFRTNcdTc4MDFcdTc3RURcdThERUZcdTRGRERcdThCQzFcdUZGMENcdTRFMERcdTUxOTlcdThGREIgYWNjZXNzLmpzb25cdUZGMDhcdTk2OTBcdTc5QzFcdTk3NjJcdTY3MDBcdTVDMEZcdUZGMDlcdUZGMUJcbi8vICAgMi4gXHU2NzQzXHU5NjUwXHU0RTAwXHU1RjhCXHU2N0U1XHU1MTg1XHU1QjU4XHU3MEVEXHU4ODY4XHVGRjBDXHU2QkNGXHU2QjIxXHU3M0IwXHU2N0U1XHU1RjUzXHU0RTBCXHU1MDNDXHVGRjBDXHU0RTBEXHU3RjEzXHU1QjU4XHU1MjI0XHU1QjlBXHU3RUQzXHU2NzlDXHVGRjA4XHU2NEE0XHU5NTAwXHU3QUNCXHU1MzczXHU3NTFGXHU2NTQ4XHVGRjA5XHVGRjFCXG4vLyAgIDMuIFx1NTNFQVx1NjcwOSBmYWxzZSBcdTIxOTIgdHJ1ZSAvIHRydWUgXHUyMTkyIGZhbHNlIFx1NjI0RFx1N0I5N1x1NTNEOFx1NjZGNFx1RkYwQ1x1OTFDRFx1NTkwRFx1NjM4OFx1NEU4OFx1NEUwRFx1OTFDRFx1NTE5OVx1NjU4N1x1NEVGNlx1MzAwMlxuXG5pbXBvcnQgeyBleGlzdHNTeW5jIH0gZnJvbSAnbm9kZTpmcydcbmltcG9ydCB7IGpvaW4gfSBmcm9tICdub2RlOnBhdGgnXG5cbmltcG9ydCB0eXBlIHsgTG9nU2luayB9IGZyb20gJy4uL2xvZ2dlci5qcydcbmltcG9ydCB7IGRhdGFEaXIgYXMgbHVtYURhdGFEaXIsIHJlYWRKc29uLCB3cml0ZUpzb24gfSBmcm9tICcuLi9zdG9yZS5qcydcblxuLyoqIFx1NEUwMFx1NEUyQVx1NEYxQVx1OEJERFx1NzY4NFx1Njc0M1x1OTY1MFx1OEJCMFx1NUY1NVx1RkYwOGFjY2Vzcy5qc29uIFx1NzY4NFx1NEUwMFx1NjgzQ1x1RkYwOVx1MzAwMiAqL1xuZXhwb3J0IGludGVyZmFjZSBDaGF0UGVybXMge1xuICAvKiogXHU4QkZCXHU2NzQzXHU5NjUwXHVGRjFBXHU1MTQxXHU4QkI4XHU2M0E1XHU2NTM2XHUzMDAxXHU1QjU4XHU1MEE4XHUzMDAxXHU2RDg4XHU4RDM5XHU4QkU1XHU0RjFBXHU4QkREXHU3Njg0XHU2RDg4XHU2MDZGXHUzMDAyICovXG4gIHJlYWQ6IGJvb2xlYW5cbiAgLyoqIFx1NTE5OVx1Njc0M1x1OTY1MFx1RkYxQVx1NTE0MVx1OEJCOFx1NTQxMVx1OEJFNVx1NEYxQVx1OEJERFx1NTNEMVx1OTAwMVx1NEVGQlx1NEY1NVx1NTE4NVx1NUJCOVx1MzAwMiAqL1xuICB3cml0ZTogYm9vbGVhblxuICAvKiogXHU4QkZCXHU2NzQzXHU5NjUwXHU2Mzg4XHU0RTg4XHU2NUY2XHU1MjNCXHVGRjA4bXNcdUZGMDlcdUZGMENcdTUzODZcdTUzRjJcdTU2REVcdTg4NjVcdTc2ODRcdThENzdcdTcwQjlcdTUyMjRcdTVCOUFcdTc1MjhcdUZGMUJcdTRFQ0VcdTY3MkFcdTYzODhcdTRFODhcdTRFM0EgbnVsbFx1MzAwMiAqL1xuICByZWFkR3JhbnRlZEF0OiBudW1iZXIgfCBudWxsXG4gIC8qKiBcdTUxOTlcdTY3NDNcdTk2NTBcdTYzODhcdTRFODhcdTY1RjZcdTUyM0JcdUZGMDhtc1x1RkYwOVx1MzAwMiAqL1xuICB3cml0ZUdyYW50ZWRBdDogbnVtYmVyIHwgbnVsbFxuICAvKiogXHU4QkZCXHU2NzQzXHU5NjUwXHU2NEE0XHU5NTAwXHU2NUY2XHU1MjNCXHVGRjA4bXNcdUZGMDlcdUZGMENcdTc1MjhcdTY3NjVcdTg5RTNcdTkxQ0FcdTMwMENcdThGRDlcdTZCQjVcdTY1RjZcdTk1RjRcdTRFM0FcdTRFQzBcdTRFNDhcdTZDQTFcdTY3MDlcdThCRTVcdTRGMUFcdThCRERcdTc2ODRcdTZEODhcdTYwNkZcdTMwMERcdTMwMDIgKi9cbiAgcmV2b2tlZFJlYWRBdDogbnVtYmVyIHwgbnVsbFxuICAvKiogXHU1MTk5XHU2NzQzXHU5NjUwXHU2NEE0XHU5NTAwXHU2NUY2XHU1MjNCXHVGRjA4bXNcdUZGMDlcdTMwMDIgKi9cbiAgcmV2b2tlZFdyaXRlQXQ6IG51bWJlciB8IG51bGxcbn1cblxuLyoqIFx1Njc0M1x1OTY1MFx1NTFGQVx1NTNFM1x1RkYxQVx1NEU4Qlx1NEVGNlx1NTE2NVx1NTNFM1x1NEUwRVx1NjI5NVx1OTAxMlx1NUM0Mlx1NTNFQVx1NzUyOFx1OEZEOVx1NTFFMFx1NEUyQVx1NjVCOVx1NkNENVx1RkYwQ1x1NEUwRFx1NzhCMFx1NUI1OFx1NTBBOFx1N0VDNlx1ODI4Mlx1MzAwMiAqL1xuZXhwb3J0IGludGVyZmFjZSBBY2Nlc3NTdG9yZSB7XG4gIC8qKiBcdThCRTVcdTRGMUFcdThCRERcdTczQjBcdTU3MjhcdTgwRkRcdTRFMERcdTgwRkRcdThCRkJcdUZGMDhcdTRFM0JcdTRFQkFcdTc5QzFcdTgwNEFcdTYwNTJcdTRFM0EgdHJ1ZVx1RkYwOVx1MzAwMiAqL1xuICBjYW5SZWFkKGNoYXRJZDogc3RyaW5nKTogYm9vbGVhblxuICAvKiogXHU4QkU1XHU0RjFBXHU4QkREXHU3M0IwXHU1NzI4XHU4MEZEXHU0RTBEXHU4MEZEXHU1MTk5XHVGRjA4XHU0RTNCXHU0RUJBXHU3OUMxXHU4MDRBXHU2MDUyXHU0RTNBIHRydWVcdUZGMDlcdTMwMDIgKi9cbiAgY2FuV3JpdGUoY2hhdElkOiBzdHJpbmcpOiBib29sZWFuXG4gIC8qKiBcdTYzODhcdTRFODhcdThCRkJcdTY3NDNcdTk2NTBcdUZGMUJcdThGRDRcdTU2REVcdTY2MkZcdTU0MjZcdTc3MUZcdTc2ODRcdTUzRDFcdTc1MUZcdTRFODYgZmFsc2UgXHUyMTkyIHRydWVcdUZGMDhcdTU2REVcdTg4NjVcdTk2MUZcdTUyMTdcdTk3NjBcdTVCODNcdTg5RTZcdTUzRDFcdUZGMDlcdTMwMDIgKi9cbiAgZ3JhbnRSZWFkKGNoYXRJZDogc3RyaW5nKTogeyBjaGFuZ2VkOiBib29sZWFuIH1cbiAgLyoqIFx1NjRBNFx1OTUwMFx1OEJGQlx1Njc0M1x1OTY1MFx1RkYwOFx1NURGMlx1NUI1OFx1NjU3MFx1NjM2RVx1NEZERFx1NzU1OVx1RkYwQ1x1NTNFQVx1NjYyRlx1NTA1Q1x1NkI2Mlx1NjNBNVx1NjUzNlx1NEUwRVx1NkQ4OFx1OEQzOVx1RkYwOVx1MzAwMiAqL1xuICByZXZva2VSZWFkKGNoYXRJZDogc3RyaW5nKTogeyBjaGFuZ2VkOiBib29sZWFuIH1cbiAgLyoqIFx1NjM4OFx1NEU4OFx1NTE5OVx1Njc0M1x1OTY1MFx1MzAwMiAqL1xuICBncmFudFdyaXRlKGNoYXRJZDogc3RyaW5nKTogeyBjaGFuZ2VkOiBib29sZWFuIH1cbiAgLyoqIFx1NjRBNFx1OTUwMFx1NTE5OVx1Njc0M1x1OTY1MFx1RkYwOFx1N0FDQlx1NTM3M1x1NzUxRlx1NjU0OFx1RkYwQ1x1NjI5NVx1OTAxMlx1NUM0Mlx1NEUwQlx1NkIyMVx1NjhDMFx1NjdFNVx1NUMzMVx1NjJEMlx1RkYwOVx1MzAwMiAqL1xuICByZXZva2VXcml0ZShjaGF0SWQ6IHN0cmluZyk6IHsgY2hhbmdlZDogYm9vbGVhbiB9XG4gIC8qKiBcdTUyMTdcdTUxRkFcdTYyNDBcdTY3MDlcdTg0M0RcdThGQzdcdTc2RDhcdTc2ODRcdTRGMUFcdThCRERcdTY3NDNcdTk2NTBcdUZGMDhcdTRFMERcdTU0MkJcdTRFM0JcdTRFQkFcdTc5QzFcdTgwNEFcdUZGMDlcdUZGMENcdTYzMDkgY2hhdElkIFx1NjM5Mlx1NUU4Rlx1MzAwMiAqL1xuICBsaXN0KCk6IEFycmF5PHsgY2hhdElkOiBzdHJpbmcgfSAmIENoYXRQZXJtcz5cbiAgLyoqIFx1NEUzQlx1NEVCQVx1NzlDMVx1ODA0QVx1NzY4NFx1NEYxQVx1OEJERCBpZFx1RkYwOFx1NUY2Mlx1NTk4MiBwcml2YXRlOjEwMDAxXHVGRjA5XHVGRjFCXHU2Q0ExXHU5MTREXHU0RTNCXHU0RUJBXHU1M0Y3XHU2NUY2XHU0RTNBXHU3QTdBXHU0RTMyXHUzMDAyICovXG4gIG93bmVyQ2hhdElkKCk6IHN0cmluZ1xufVxuXG4vKiogXHU1MjFCXHU1RUZBXHU2NzQzXHU5NjUwXHU4ODY4XHU2MjQwXHU5NzAwXHU3Njg0XHU0RjlEXHU4RDU2XHUzMDAyICovXG5leHBvcnQgaW50ZXJmYWNlIEFjY2Vzc09wdGlvbnMge1xuICAvKiogXHU2NTcwXHU2MzZFXHU3NkVFXHU1RjU1XHVGRjFCXHU0RTBEXHU0RjIwXHU1MjE5XHU3NTI4IHN0b3JlLnRzIFx1NzY4NCBkYXRhRGlyKClcdUZGMDhcdTUzRDcgTFVNQV9EQVRBX0RJUiBcdTVGNzFcdTU0Q0RcdUZGMDlcdTMwMDIgKi9cbiAgZGF0YURpcj86IHN0cmluZ1xuICAvKiogXHU0RTNCXHU0RUJBIFFRIFx1NTNGN1x1RkYwOFx1Njc2NVx1ODFFQVx1OTE0RFx1N0Y2RVx1RkYwOVx1RkYxQlx1NEUzQVx1N0E3QVx1NjVGNlx1NEUwRFx1NTA1QVx1MzAwQ1x1NEUzQlx1NEVCQVx1NzlDMVx1ODA0QVx1NjA1Mlx1OEJGQlx1NTE5OVx1MzAwRFx1NzdFRFx1OERFRlx1MzAwMiAqL1xuICBvd25lclVpbjogc3RyaW5nXG4gIC8qKiBcdTUzRDZcdTVGNTNcdTUyNERcdTY1RjZcdTUyM0JcdUZGMENcdTlFRDhcdThCQTQgRGF0ZS5ub3dcdUZGMUJcdTZENEJcdThCRDVcdTZDRThcdTUxNjVcdTUwNDdcdTY1RjZcdTk0OUZcdTMwMDIgKi9cbiAgbm93PzogKCkgPT4gbnVtYmVyXG4gIC8qKiBcdTY1RTVcdTVGRDdcdTUxRkFcdTUzRTNcdUZGMUJhY2Nlc3MuanNvbiBcdTU3NEZcdTYzODlcdTY1RjZcdTU3MjhcdThGRDlcdTkxQ0NcdTU0NEFcdThCNjZcdTMwMDIgKi9cbiAgbG9nPzogTG9nU2lua1xufVxuXG4vKiogXHU2NTg3XHU0RUY2XHU1NDBEXHVGRjFBXHU2NzQzXHU5NjUwXHU4NDNEXHU1NzI4XHU2NTcwXHU2MzZFXHU3NkVFXHU1RjU1XHU0RTBCXHU3Njg0IGFjY2Vzcy5qc29uXHUzMDAyICovXG5jb25zdCBBQ0NFU1NfRklMRSA9ICdhY2Nlc3MuanNvbidcblxuLyoqIFx1NjU4N1x1NEVGNlx1NTE4NVx1NUJCOVx1NUY2Mlx1NzJCNlx1RkYxQVx1NTNFQVx1NjcwOSBjaGF0cyBcdTRFMDBcdTVDNDJcdUZGMENpZCBcdTVGNjJcdTU5ODIgJ2dyb3VwOjEyMycgLyAncHJpdmF0ZTo3ODknXHUzMDAyICovXG5pbnRlcmZhY2UgQWNjZXNzRmlsZSB7XG4gIGNoYXRzOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPlxufVxuXG4vKipcbiAqIFx1OTAyMFx1NEUwMFx1NEVGRFx1N0E3QVx1Njc0M1x1OTY1MFx1RkYxQVx1OEJGQlx1NTE5OVx1OTBGRFx1NTE3M1x1MzAwMVx1NTZEQlx1NEUyQVx1NjVGNlx1NTIzQlx1OTBGRFx1N0E3QVx1MzAwMlxuICogQHJldHVybnMgXHU2NUIwXHU3Njg0XHU2NzQzXHU5NjUwXHU1QkY5XHU4QzYxXHVGRjA4XHU2QkNGXHU2QjIxXHU4QzAzXHU3NTI4XHU5MEZEXHU2NjJGXHU2NUIwXHU1QjlFXHU0RjhCXHVGRjBDXHU5MDdGXHU1MTREXHU1MTcxXHU0RUFCXHU1RjE1XHU3NTI4XHVGRjA5XHUzMDAyXG4gKi9cbmZ1bmN0aW9uIGVtcHR5UGVybXMoKTogQ2hhdFBlcm1zIHtcbiAgcmV0dXJuIHtcbiAgICByZWFkOiBmYWxzZSxcbiAgICB3cml0ZTogZmFsc2UsXG4gICAgcmVhZEdyYW50ZWRBdDogbnVsbCxcbiAgICB3cml0ZUdyYW50ZWRBdDogbnVsbCxcbiAgICByZXZva2VkUmVhZEF0OiBudWxsLFxuICAgIHJldm9rZWRXcml0ZUF0OiBudWxsLFxuICB9XG59XG5cbi8qKlxuICogXHU2MjhBXHU2NzJBXHU3N0U1XHU1MDNDXHU2NTM2XHU3QTg0XHU2MjEwXHU2QkVCXHU3OUQyXHU2NUY2XHU5NUY0XHU2MjMzXHVGRjA4XHU1M0VBXHU4QkE0XHU2NzA5XHU5NjUwXHU2NTcwXHU1QjU3XHVGRjBDXHU1MTc2XHU0RjU5XHU1RjUzIG51bGxcdUZGMDlcdTMwMDJcbiAqIEBwYXJhbSB2YWx1ZSBcdTY1ODdcdTRFRjZcdTkxQ0NcdThCRkJcdTUyMzBcdTc2ODRcdTUzOUZcdTU5Q0JcdTUwM0NcdTMwMDJcbiAqIEByZXR1cm5zIFx1NTNFRlx1NzUyOFx1NzY4NFx1NjVGNlx1OTVGNFx1NjIzM1x1NjIxNiBudWxsXHUzMDAyXG4gKi9cbmZ1bmN0aW9uIGFzVGltZSh2YWx1ZTogdW5rbm93bik6IG51bWJlciB8IG51bGwge1xuICByZXR1cm4gdHlwZW9mIHZhbHVlID09PSAnbnVtYmVyJyAmJiBOdW1iZXIuaXNGaW5pdGUodmFsdWUpID8gdmFsdWUgOiBudWxsXG59XG5cbi8qKlxuICogXHU2MjhBXHU2NTg3XHU0RUY2XHU5MUNDXHU3Njg0XHU0RTAwXHU2ODNDXHU2NTM2XHU3QTg0XHU2MjEwIENoYXRQZXJtc1x1RkYwQ1x1NUI1N1x1NkJCNVx1N0M3Qlx1NTc4Qlx1NEUwRFx1NUJGOVx1NEUwMFx1NUY4Qlx1NjMwOVx1OUVEOFx1OEJBNFx1NTAzQ1x1MzAwMlxuICogQHBhcmFtIHJhdyBhY2Nlc3MuanNvbiBcdTkxQ0NcdTUzNTVcdTRFMkFcdTRGMUFcdThCRERcdTc2ODRcdTUzOUZcdTU5Q0JcdTUwM0NcdTMwMDJcbiAqIEByZXR1cm5zIFx1NjUzNlx1N0E4NFx1NTQwRVx1NzY4NFx1Njc0M1x1OTY1MFx1MzAwMlxuICovXG5mdW5jdGlvbiBub3JtYWxpemVQZXJtcyhyYXc6IHVua25vd24pOiBDaGF0UGVybXMge1xuICBjb25zdCBzcmMgPSAocmF3ICYmIHR5cGVvZiByYXcgPT09ICdvYmplY3QnID8gcmF3IDoge30pIGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+XG4gIHJldHVybiB7XG4gICAgcmVhZDogc3JjLnJlYWQgPT09IHRydWUsXG4gICAgd3JpdGU6IHNyYy53cml0ZSA9PT0gdHJ1ZSxcbiAgICByZWFkR3JhbnRlZEF0OiBhc1RpbWUoc3JjLnJlYWRHcmFudGVkQXQpLFxuICAgIHdyaXRlR3JhbnRlZEF0OiBhc1RpbWUoc3JjLndyaXRlR3JhbnRlZEF0KSxcbiAgICByZXZva2VkUmVhZEF0OiBhc1RpbWUoc3JjLnJldm9rZWRSZWFkQXQpLFxuICAgIHJldm9rZWRXcml0ZUF0OiBhc1RpbWUoc3JjLnJldm9rZWRXcml0ZUF0KSxcbiAgfVxufVxuXG4vKipcbiAqIFx1NTIxQlx1NUVGQVx1Njc0M1x1OTY1MFx1ODg2OFx1RkYxQVx1NTQyRlx1NTJBOFx1NjVGNlx1OEY3RFx1NTE2NSBhY2Nlc3MuanNvbiBcdTVFRkFcdTUxODVcdTVCNThcdTcwRURcdTg4NjhcdUZGMENcdTRFNEJcdTU0MEVcdTZCQ0ZcdTZCMjFcdTUzRDhcdTY2RjRcdTUyMzdcdTcwRURcdTg4NjggKyBcdTUzOUZcdTVCNTBcdTg0M0RcdTc2RDhcdTMwMDJcbiAqIEBwYXJhbSBvcHRpb25zIFx1ODlDMSBBY2Nlc3NPcHRpb25zXHUzMDAyXG4gKiBAcmV0dXJucyBcdTY3NDNcdTk2NTBcdTUxRkFcdTUzRTNcdTMwMDJcbiAqL1xuZXhwb3J0IGZ1bmN0aW9uIGNyZWF0ZUFjY2Vzc1N0b3JlKG9wdGlvbnM6IEFjY2Vzc09wdGlvbnMpOiBBY2Nlc3NTdG9yZSB7XG4gIGNvbnN0IGZpbGUgPSBqb2luKG9wdGlvbnMuZGF0YURpciA/PyBsdW1hRGF0YURpcigpLCBBQ0NFU1NfRklMRSlcbiAgY29uc3Qgbm93ID0gb3B0aW9ucy5ub3cgPz8gRGF0ZS5ub3dcbiAgY29uc3QgbG9nID0gb3B0aW9ucy5sb2dcbiAgY29uc3Qgb3duZXJJZCA9IG9wdGlvbnMub3duZXJVaW4gPyBgcHJpdmF0ZToke29wdGlvbnMub3duZXJVaW59YCA6ICcnXG5cbiAgLyoqIFx1NTE4NVx1NUI1OFx1NzBFRFx1ODg2OFx1RkYxQVx1NEU4Qlx1NEVGNlx1NTE2NVx1NTNFM1x1NkJDRlx1Njc2MVx1NkQ4OFx1NjA2Rlx1OTBGRFx1ODk4MVx1NjdFNVx1RkYwQ1x1NjI0MFx1NEVFNVx1NTNFQVx1NjdFNVx1OEZEOVx1OTFDQ1x1MzAwMVx1NEUwRFx1NjdFNVx1NzhDMVx1NzZEOFx1MzAwMiAqL1xuICBjb25zdCB0YWJsZSA9IG5ldyBNYXA8c3RyaW5nLCBDaGF0UGVybXM+KClcblxuICAvKiogcmVhZEpzb24gXHU3Njg0IGZhbGxiYWNrIFx1NzUyOFx1NEUwMFx1NEUyQVx1NTZGQVx1NUI5QVx1NUJGOVx1OEM2MVx1RkYwQ1x1OTc2MFx1NUYxNVx1NzUyOFx1NzZGOFx1N0I0OVx1NTIyNFx1NjVBRFx1MzAwQ1x1NjU4N1x1NEVGNlx1NTcyOFx1NEY0Nlx1OEJGQlx1NEUwRFx1NTFGQVx1Njc2NVx1MzAwRFx1MzAwMiAqL1xuICBjb25zdCBmYWxsYmFjazogQWNjZXNzRmlsZSA9IHsgY2hhdHM6IHt9IH1cbiAgY29uc3QgcmF3ID0gcmVhZEpzb248QWNjZXNzRmlsZT4oZmlsZSwgZmFsbGJhY2spXG4gIGlmIChyYXcgPT09IGZhbGxiYWNrICYmIGV4aXN0c1N5bmMoZmlsZSkpIHtcbiAgICBsb2c/Lndhcm4oYGFjY2Vzcy5qc29uIFx1OEJGQlx1NTNENlx1NTkzMVx1OEQyNVx1RkYwQ1x1NURGMlx1NjMwOVx1MzAwQ1x1NTE2OFx1OTBFOFx1NjcyQVx1NjM4OFx1Njc0M1x1MzAwRFx1NTkwNFx1NzQwNlx1RkYxQSR7ZmlsZX1gKVxuICB9XG4gIGNvbnN0IGNoYXRzID0gcmF3ICYmIHR5cGVvZiByYXcuY2hhdHMgPT09ICdvYmplY3QnICYmIHJhdy5jaGF0cyAhPT0gbnVsbCA/IHJhdy5jaGF0cyA6IHt9XG4gIGZvciAoY29uc3QgW2NoYXRJZCwgdmFsdWVdIG9mIE9iamVjdC5lbnRyaWVzKGNoYXRzKSkgdGFibGUuc2V0KGNoYXRJZCwgbm9ybWFsaXplUGVybXModmFsdWUpKVxuXG4gIC8qKlxuICAgKiBcdTUyMjRcdTY1QURcdTY2MkZcdTRFMERcdTY2MkZcdTRFM0JcdTRFQkFcdTc5QzFcdTgwNEFcdUZGMDhcdTYwNTJcdThCRkJcdTUxOTlcdTMwMDFcdTRFMERcdTUzRUZcdTUxNzNcdTc2ODRcdTkwQTNcdTRFMDBcdTY4M0NcdUZGMDlcdTMwMDJcbiAgICogQHBhcmFtIGNoYXRJZCBcdTRGMUFcdThCREQgaWRcdTMwMDJcbiAgICogQHJldHVybnMgXHU2NjJGXHU0RTNCXHU0RUJBXHU3OUMxXHU4MDRBXHU4RkQ0XHU1NkRFIHRydWVcdTMwMDJcbiAgICovXG4gIGZ1bmN0aW9uIGlzT3duZXIoY2hhdElkOiBzdHJpbmcpOiBib29sZWFuIHtcbiAgICByZXR1cm4gb3duZXJJZCAhPT0gJycgJiYgY2hhdElkID09PSBvd25lcklkXG4gIH1cblxuICAvKipcbiAgICogXHU1M0Q2XHU0RTAwXHU2ODNDXHU2NzQzXHU5NjUwXHVGRjBDXHU2Q0ExXHU2NzA5XHU1QzMxXHU2MzA5XHU3QTdBXHU2NzQzXHU5NjUwXHU1RUZBXHU0RTAwXHU2ODNDXHVGRjA4XHU4QzAzXHU3NTI4XHU2NUI5XHU5NjhGXHU1NDBFXHU2NTM5XHU1QjU3XHU2QkI1XHVGRjA5XHUzMDAyXG4gICAqIEBwYXJhbSBjaGF0SWQgXHU0RjFBXHU4QkREIGlkXHUzMDAyXG4gICAqIEByZXR1cm5zIFx1NzBFRFx1ODg2OFx1OTFDQ1x1NzY4NFx1Njc0M1x1OTY1MFx1NUJGOVx1OEM2MVx1RkYwOFx1NTNFRlx1NzZGNFx1NjNBNVx1NjUzOVx1RkYwOVx1MzAwMlxuICAgKi9cbiAgZnVuY3Rpb24gZW5zdXJlKGNoYXRJZDogc3RyaW5nKTogQ2hhdFBlcm1zIHtcbiAgICBjb25zdCBleGlzdGluZyA9IHRhYmxlLmdldChjaGF0SWQpXG4gICAgaWYgKGV4aXN0aW5nICE9PSB1bmRlZmluZWQpIHJldHVybiBleGlzdGluZ1xuICAgIGNvbnN0IGZyZXNoID0gZW1wdHlQZXJtcygpXG4gICAgdGFibGUuc2V0KGNoYXRJZCwgZnJlc2gpXG4gICAgcmV0dXJuIGZyZXNoXG4gIH1cblxuICAvKipcbiAgICogXHU2MjhBXHU3MEVEXHU4ODY4XHU2NTc0XHU0RjUzXHU1MTk5XHU2MjEwIGFjY2Vzcy5qc29uXHVGRjA4XHU1MzlGXHU1QjUwXHU1MTk5XHVGRjFBXHU1MTQ4XHU0RTM0XHU2NUY2XHU2NTg3XHU0RUY2XHU1MThEXHU2NTM5XHU1NDBEXHVGRjA5XHUzMDAyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxuICAgKi9cbiAgZnVuY3Rpb24gcGVyc2lzdCgpOiB2b2lkIHtcbiAgICBjb25zdCBvdXQ6IFJlY29yZDxzdHJpbmcsIENoYXRQZXJtcz4gPSB7fVxuICAgIGZvciAoY29uc3QgW2NoYXRJZCwgcGVybXNdIG9mIHRhYmxlKSBvdXRbY2hhdElkXSA9IHBlcm1zXG4gICAgd3JpdGVKc29uKGZpbGUsIHsgY2hhdHM6IG91dCB9KVxuICB9XG5cbiAgcmV0dXJuIHtcbiAgICBjYW5SZWFkKGNoYXRJZDogc3RyaW5nKTogYm9vbGVhbiB7XG4gICAgICBpZiAoaXNPd25lcihjaGF0SWQpKSByZXR1cm4gdHJ1ZVxuICAgICAgcmV0dXJuIHRhYmxlLmdldChjaGF0SWQpPy5yZWFkID09PSB0cnVlXG4gICAgfSxcblxuICAgIGNhbldyaXRlKGNoYXRJZDogc3RyaW5nKTogYm9vbGVhbiB7XG4gICAgICBpZiAoaXNPd25lcihjaGF0SWQpKSByZXR1cm4gdHJ1ZVxuICAgICAgcmV0dXJuIHRhYmxlLmdldChjaGF0SWQpPy53cml0ZSA9PT0gdHJ1ZVxuICAgIH0sXG5cbiAgICBncmFudFJlYWQoY2hhdElkOiBzdHJpbmcpOiB7IGNoYW5nZWQ6IGJvb2xlYW4gfSB7XG4gICAgICBpZiAoaXNPd25lcihjaGF0SWQpIHx8IHRhYmxlLmdldChjaGF0SWQpPy5yZWFkID09PSB0cnVlKSByZXR1cm4geyBjaGFuZ2VkOiBmYWxzZSB9XG4gICAgICBjb25zdCBwZXJtcyA9IGVuc3VyZShjaGF0SWQpXG4gICAgICBwZXJtcy5yZWFkID0gdHJ1ZVxuICAgICAgcGVybXMucmVhZEdyYW50ZWRBdCA9IG5vdygpXG4gICAgICBwZXJtcy5yZXZva2VkUmVhZEF0ID0gbnVsbFxuICAgICAgcGVyc2lzdCgpXG4gICAgICByZXR1cm4geyBjaGFuZ2VkOiB0cnVlIH1cbiAgICB9LFxuXG4gICAgcmV2b2tlUmVhZChjaGF0SWQ6IHN0cmluZyk6IHsgY2hhbmdlZDogYm9vbGVhbiB9IHtcbiAgICAgIGNvbnN0IHBlcm1zID0gdGFibGUuZ2V0KGNoYXRJZClcbiAgICAgIGlmIChpc093bmVyKGNoYXRJZCkgfHwgcGVybXM/LnJlYWQgIT09IHRydWUpIHJldHVybiB7IGNoYW5nZWQ6IGZhbHNlIH1cbiAgICAgIHBlcm1zLnJlYWQgPSBmYWxzZVxuICAgICAgcGVybXMucmV2b2tlZFJlYWRBdCA9IG5vdygpXG4gICAgICBwZXJzaXN0KClcbiAgICAgIHJldHVybiB7IGNoYW5nZWQ6IHRydWUgfVxuICAgIH0sXG5cbiAgICBncmFudFdyaXRlKGNoYXRJZDogc3RyaW5nKTogeyBjaGFuZ2VkOiBib29sZWFuIH0ge1xuICAgICAgaWYgKGlzT3duZXIoY2hhdElkKSB8fCB0YWJsZS5nZXQoY2hhdElkKT8ud3JpdGUgPT09IHRydWUpIHJldHVybiB7IGNoYW5nZWQ6IGZhbHNlIH1cbiAgICAgIGNvbnN0IHBlcm1zID0gZW5zdXJlKGNoYXRJZClcbiAgICAgIHBlcm1zLndyaXRlID0gdHJ1ZVxuICAgICAgcGVybXMud3JpdGVHcmFudGVkQXQgPSBub3coKVxuICAgICAgcGVybXMucmV2b2tlZFdyaXRlQXQgPSBudWxsXG4gICAgICBwZXJzaXN0KClcbiAgICAgIHJldHVybiB7IGNoYW5nZWQ6IHRydWUgfVxuICAgIH0sXG5cbiAgICByZXZva2VXcml0ZShjaGF0SWQ6IHN0cmluZyk6IHsgY2hhbmdlZDogYm9vbGVhbiB9IHtcbiAgICAgIGNvbnN0IHBlcm1zID0gdGFibGUuZ2V0KGNoYXRJZClcbiAgICAgIGlmIChpc093bmVyKGNoYXRJZCkgfHwgcGVybXM/LndyaXRlICE9PSB0cnVlKSByZXR1cm4geyBjaGFuZ2VkOiBmYWxzZSB9XG4gICAgICBwZXJtcy53cml0ZSA9IGZhbHNlXG4gICAgICBwZXJtcy5yZXZva2VkV3JpdGVBdCA9IG5vdygpXG4gICAgICBwZXJzaXN0KClcbiAgICAgIHJldHVybiB7IGNoYW5nZWQ6IHRydWUgfVxuICAgIH0sXG5cbiAgICBsaXN0KCk6IEFycmF5PHsgY2hhdElkOiBzdHJpbmcgfSAmIENoYXRQZXJtcz4ge1xuICAgICAgcmV0dXJuIFsuLi50YWJsZS5lbnRyaWVzKCldXG4gICAgICAgIC5maWx0ZXIoKFtjaGF0SWRdKSA9PiBjaGF0SWQgIT09IG93bmVySWQpXG4gICAgICAgIC5tYXAoKFtjaGF0SWQsIHBlcm1zXSkgPT4gKHsgY2hhdElkLCAuLi5wZXJtcyB9KSlcbiAgICAgICAgLnNvcnQoKGEsIGIpID0+IChhLmNoYXRJZCA8IGIuY2hhdElkID8gLTEgOiBhLmNoYXRJZCA+IGIuY2hhdElkID8gMSA6IDApKVxuICAgIH0sXG5cbiAgICBvd25lckNoYXRJZCgpOiBzdHJpbmcge1xuICAgICAgcmV0dXJuIG93bmVySWRcbiAgICB9LFxuICB9XG59XG4iLCAiLy8gTHVtYSBcdTAwQjcgXHU2NTRGXHU2MTFGXHU1MkE4XHU0RjVDXHU3NTU5XHU3NUQ1XHVGRjA4XHU2NzJDXHU1QzQyXHU0RTBEXHU0RjlEXHU4RDU2IERTSCAvIE9uZUJvdFx1RkYwOVxuLy9cbi8vIFx1NTNFQVx1OEJCMFx1MzAwQ1x1NTIyMFx1NEU4Nlx1NEVDMFx1NEU0OFx1NEUxQ1x1ODk3Rlx1MzAwRFx1OEZEOVx1N0M3Qlx1NEUwRFx1NTNFRlx1NjA2Mlx1NTkwRFx1NzY4NFx1NTJBOFx1NEY1Q1x1RkYwQ1x1ODQzRFx1NTcyOCA8ZGF0YURpcj4vYXVkaXQuanNvbmxcdUZGMUFcbi8vICAgLSBcdTRFMDBcdTZCMjFcdTUyQThcdTRGNUNcdTRFMDBcdTg4NEMgSlNPTlx1RkYwQ2FwcGVuZC1vbmx5XHVGRjBDXHU0RTBEXHU1MDVBXHU4RjZFXHU4RjZDXHVGRjFCXG4vLyAgIC0gXHU1MTk5XHU1MTY1XHU1MjREXHU3RURGXHU0RTAwXHU4RkM3IHJlZGFjdFx1RkYwQ1x1OTA3Rlx1NTE0RFx1NTJBOFx1NEY1Q1x1NjNDRlx1OEZGMFx1OTFDQ1x1NkRGN1x1OEZEQiB0b2tlbiAvIFx1NUJDNlx1NzgwMVx1RkYxQlxuLy8gICAtIFx1NTI0RFx1N0FFRlx1NEU4Q1x1NkIyMVx1Nzg2RVx1OEJBNFx1NTNFQVx1NjYyRlx1NEY1M1x1OUE4Q1x1RkYwQ1x1NTQwRVx1N0FFRlx1NzU1OVx1NzVENVx1NjYyRlx1NUU5NVx1N0VCRlx1RkYxQVx1NzZGNFx1NjNBNVx1OEMwMyBBUEkgXHU0RTVGXHU0RjFBXHU3NTU5XHU0RTAwXHU2NzYxXHUzMDAyXG5cbmltcG9ydCB7IGFwcGVuZEZpbGVTeW5jLCBta2RpclN5bmMsIHJlYWRGaWxlU3luYyB9IGZyb20gJ25vZGU6ZnMnXG5pbXBvcnQgeyBqb2luIH0gZnJvbSAnbm9kZTpwYXRoJ1xuXG5pbXBvcnQgdHlwZSB7IExvZ1NpbmsgfSBmcm9tICcuLi9jb3JlL2xvZ2dlci5qcydcbmltcG9ydCB7IHJlZGFjdCB9IGZyb20gJy4uL2NvcmUvcmVkYWN0LmpzJ1xuXG4vKiogXHU3NTU5XHU3NUQ1XHU3Njg0XHU1MkE4XHU0RjVDXHU3QzdCXHU1NzhCXHVGRjA4XHU1QzA2XHU2NzY1XHU2NzA5XHU2NUIwXHU3Njg0XHU0RTBEXHU1M0VGXHU2MDYyXHU1OTBEXHU1MkE4XHU0RjVDXHU1QzMxXHU1RjgwXHU4RkQ5XHU5MUNDXHU1MkEwXHVGRjA5XHUzMDAyICovXG5leHBvcnQgdHlwZSBBdWRpdEFjdGlvbiA9ICdmZWVkLnJlbW92ZSdcblxuLyoqIFx1NEUwMFx1Njc2MVx1NzU1OVx1NzVENVx1OEJCMFx1NUY1NVx1MzAwMiAqL1xuZXhwb3J0IGludGVyZmFjZSBBdWRpdEVudHJ5IHtcbiAgLyoqIFx1NTJBOFx1NEY1Q1x1NTNEMVx1NzUxRlx1NzY4NFx1NjVGNlx1NTIzQlx1RkYwOG1zXHVGRjA5XHUzMDAyICovXG4gIGF0OiBudW1iZXJcbiAgLyoqIFx1NTJBOFx1NEY1Q1x1N0M3Qlx1NTc4Qlx1MzAwMiAqL1xuICBhY3Rpb246IEF1ZGl0QWN0aW9uXG4gIC8qKiBcdTZEODlcdTUzQ0FcdTc2ODRcdTRGMUFcdThCREQgaWRcdTMwMDIgKi9cbiAgY2hhdElkOiBzdHJpbmdcbiAgLyoqIFx1NjcyQ1x1NkIyMVx1NTIyMFx1NjM4OVx1NzY4NFx1NkQ4OFx1NjA2Rlx1Njc2MVx1NjU3MFx1MzAwMiAqL1xuICByZW1vdmVkOiBudW1iZXJcbiAgLyoqIFx1NkUzOFx1NjgwN1x1NjYyRlx1NTQyNlx1NEUwMFx1NUU3Nlx1NTIyMFx1OTY2NFx1MzAwMiAqL1xuICBjdXJzb3JzPzogYm9vbGVhblxuICAvKiogXHU0RTAwXHU1RTc2XHU1MjIwXHU5NjY0XHU3Njg0XHU3RjNBXHU1M0UzXHU2NzYxXHU2NTcwXHUzMDAyICovXG4gIGdhcHM/OiBudW1iZXJcbiAgLyoqIFx1ODlFNlx1NTNEMVx1Njc2NVx1NkU5MFx1RkYxQWFwaSA9IFx1OTc2Mlx1Njc3Rlx1NjNBNVx1NTNFM1x1NzZGNFx1NjNBNVx1OEMwM1x1NzUyOFx1MzAwMiAqL1xuICB2aWE/OiBzdHJpbmdcbn1cblxuLyoqIFx1NzU1OVx1NzVENVx1NTFGQVx1NTNFM1x1MzAwMiAqL1xuZXhwb3J0IGludGVyZmFjZSBBdWRpdFN0b3JlIHtcbiAgLyoqIFx1OEZGRFx1NTJBMFx1NEUwMFx1Njc2MVx1NzU1OVx1NzVENVx1NUU3Nlx1ODQzRFx1NzZEOFx1RkYwOFx1NTkzMVx1OEQyNVx1NTNFQVx1NTQ0QVx1OEI2Nlx1RkYwQ1x1NEUwRFx1NUY3MVx1NTRDRFx1NEUzQlx1NkQ0MVx1N0EwQlx1RkYwOVx1MzAwMiAqL1xuICByZWNvcmQoZW50cnk6IE9taXQ8QXVkaXRFbnRyeSwgJ2F0Jz4pOiB2b2lkXG4gIC8qKiBcdThCRkJcdTY3MDBcdThGRDEgbGltaXQgXHU2NzYxXHVGRjA4XHU2NUIwXHU3Njg0XHU1NzI4XHU1NDBFXHVGRjA5XHVGRjBDXHU0RjlCXHU2RDRCXHU4QkQ1XHU0RTBFXHU2MzkyXHU5NjlDXHUzMDAyICovXG4gIGxpc3QobGltaXQ/OiBudW1iZXIpOiBBdWRpdEVudHJ5W11cbn1cblxuLyoqIFx1NjI1M1x1NUYwMFx1NzU1OVx1NzVENVx1NUI1OFx1NTBBOFx1OTcwMFx1ODk4MVx1NzY4NFx1NEY5RFx1OEQ1Nlx1MzAwMiAqL1xuZXhwb3J0IGludGVyZmFjZSBBdWRpdE9wdGlvbnMge1xuICAvKiogXHU2M0QyXHU0RUY2XHU2NTcwXHU2MzZFXHU2ODM5XHU3NkVFXHU1RjU1XHVGRjFCXHU2NTg3XHU0RUY2XHU4NDNEXHU1NzI4IDxkYXRhRGlyPi9hdWRpdC5qc29ubFx1MzAwMiAqL1xuICBkYXRhRGlyOiBzdHJpbmdcbiAgLyoqIFx1NTNENlx1NUY1M1x1NTI0RFx1NjVGNlx1NTIzQlx1RkYwQ1x1OUVEOFx1OEJBNCBEYXRlLm5vd1x1RkYxQlx1NkQ0Qlx1OEJENVx1NkNFOFx1NTE2NVx1NTA0N1x1NjVGNlx1OTQ5Rlx1MzAwMiAqL1xuICBub3c/OiAoKSA9PiBudW1iZXJcbiAgLyoqIFx1NjVFNVx1NUZEN1x1NTFGQVx1NTNFM1x1RkYxQVx1NTE5OVx1NTkzMVx1OEQyNVx1NjVGNlx1NTQ0QVx1OEI2Nlx1MzAwMiAqL1xuICBsb2c/OiBMb2dTaW5rXG59XG5cbi8qKlxuICogXHU2MjUzXHU1RjAwXHU3NTU5XHU3NUQ1XHU1QjU4XHU1MEE4XHUzMDAyXG4gKiBAcGFyYW0gb3B0aW9ucyBcdTg5QzEgQXVkaXRPcHRpb25zXHUzMDAyXG4gKiBAcmV0dXJucyBcdTc1NTlcdTc1RDVcdTUxRkFcdTUzRTNcdTMwMDJcbiAqL1xuZXhwb3J0IGZ1bmN0aW9uIGNyZWF0ZUF1ZGl0KG9wdGlvbnM6IEF1ZGl0T3B0aW9ucyk6IEF1ZGl0U3RvcmUge1xuICBjb25zdCBub3cgPSBvcHRpb25zLm5vdyA/PyBEYXRlLm5vd1xuICBjb25zdCBsb2cgPSBvcHRpb25zLmxvZ1xuICBjb25zdCBmaWxlID0gam9pbihvcHRpb25zLmRhdGFEaXIsICdhdWRpdC5qc29ubCcpXG5cbiAgLyoqXG4gICAqIFx1NjI4QVx1NEUwMFx1Njc2MVx1OEJCMFx1NUY1NVx1NUU4Rlx1NTIxN1x1NTMxNlx1NjIxMFx1NEUwMFx1ODg0Q1x1RkYwOFx1NTE0OFx1ODEzMVx1NjU0Rlx1NTE4RFx1ODQzRFx1NzZEOFx1RkYwOVx1MzAwMlxuICAgKiBAcGFyYW0gZW50cnkgXHU1QjhDXHU2NTc0XHU4QkIwXHU1RjU1XHUzMDAyXG4gICAqIEByZXR1cm5zIFx1NEUwMFx1ODg0QyBKU09OXHVGRjA4XHU0RTBEXHU1NDJCXHU2MzYyXHU4ODRDXHVGRjA5XHUzMDAyXG4gICAqL1xuICBmdW5jdGlvbiB0b0xpbmUoZW50cnk6IEF1ZGl0RW50cnkpOiBzdHJpbmcge1xuICAgIHJldHVybiByZWRhY3QoSlNPTi5zdHJpbmdpZnkoZW50cnkpKVxuICB9XG5cbiAgcmV0dXJuIHtcbiAgICByZWNvcmQoZW50cnk6IE9taXQ8QXVkaXRFbnRyeSwgJ2F0Jz4pOiB2b2lkIHtcbiAgICAgIHRyeSB7XG4gICAgICAgIG1rZGlyU3luYyhvcHRpb25zLmRhdGFEaXIsIHsgcmVjdXJzaXZlOiB0cnVlIH0pXG4gICAgICAgIGFwcGVuZEZpbGVTeW5jKGZpbGUsIGAke3RvTGluZSh7IC4uLmVudHJ5LCBhdDogbm93KCkgfSl9XFxuYCwgJ3V0ZjgnKVxuICAgICAgfSBjYXRjaCAoZXJyb3IpIHtcbiAgICAgICAgbG9nPy53YXJuKGBcdTc1NTlcdTc1RDVcdTUxOTlcdTUxNjVcdTU5MzFcdThEMjVcdUZGMUEke2Vycm9yIGluc3RhbmNlb2YgRXJyb3IgPyBlcnJvci5tZXNzYWdlIDogU3RyaW5nKGVycm9yKX1gKVxuICAgICAgfVxuICAgIH0sXG5cbiAgICBsaXN0KGxpbWl0PzogbnVtYmVyKTogQXVkaXRFbnRyeVtdIHtcbiAgICAgIGxldCB0ZXh0ID0gJydcbiAgICAgIHRyeSB7XG4gICAgICAgIHRleHQgPSByZWFkRmlsZVN5bmMoZmlsZSwgJ3V0ZjgnKVxuICAgICAgfSBjYXRjaCB7XG4gICAgICAgIHJldHVybiBbXVxuICAgICAgfVxuICAgICAgY29uc3Qgb3V0OiBBdWRpdEVudHJ5W10gPSBbXVxuICAgICAgZm9yIChjb25zdCBsaW5lIG9mIHRleHQuc3BsaXQoJ1xcbicpKSB7XG4gICAgICAgIGlmIChsaW5lLnRyaW0oKSA9PT0gJycpIGNvbnRpbnVlXG4gICAgICAgIHRyeSB7XG4gICAgICAgICAgb3V0LnB1c2goSlNPTi5wYXJzZShsaW5lKSBhcyBBdWRpdEVudHJ5KVxuICAgICAgICB9IGNhdGNoIHtcbiAgICAgICAgICAvLyBcdTUzNEFcdTg4NENcdTUxOTlcdTUxNjVcdTRFMERcdTk2M0JcdTU4NUVcdThCRkJcdTUzRDZcdUZGMENcdThERjNcdThGQzdcdTUzNzNcdTUzRUZcbiAgICAgICAgfVxuICAgICAgfVxuICAgICAgcmV0dXJuIGxpbWl0ICE9PSB1bmRlZmluZWQgJiYgb3V0Lmxlbmd0aCA+IGxpbWl0ID8gb3V0LnNsaWNlKC1saW1pdCkgOiBvdXRcbiAgICB9LFxuICB9XG59XG4iLCAiLy8gTHVtYSBcdTAwQjcgXHU1NkRFXHU4ODY1IHdvcmtlclx1RkYxQVx1NjI4QVx1N0Y1MVx1NTE3M1x1NTM4Nlx1NTNGMlx1ODg2NVx1OEZEQiBmZWVkXHVGRjBDXHU1RTc2XHU2MjhBXHUzMDBDXHU4ODY1XHU1MjMwXHU1NEVBXHUzMDBEXHUzMDBDXHU4ODY1XHU0RTBEXHU1MjMwXHU1NEVBXHUzMDBEXHU4QkIwXHU0RTBCXHU2NzY1XG4vL1xuLy8gXHU4QkJFXHU4QkExXHU4OUMxXHUzMDBBUVEgXHU2RDg4XHU2MDZGXHU2M0E1XHU2NTM2XHU0RTBFXHU1QjU4XHU1MEE4XHU2NzNBXHU1MjM2XHUzMDBCXHUwMEE3XHU1NkRCIC8gXHUwMEE3XHU0RTk0XHVGRjFBXG4vLyAgIC0gXHU1MTY4XHU1QzQwXHU1MzU1IHdvcmtlclx1RkYwQ0ZJRk8gXHU0RTMyXHU4ODRDXHVGRjBDXHU0RTAwXHU0RTJBXHU0RjFBXHU4QkREXHU2MkM5XHU1QjhDXHU1MThEXHU0RTBCXHU0RTAwXHU0RTJBXHVGRjA4XHU5NjUwXHU5MDFGXHU5NzYwXHU2Q0U4XHU1MTY1XHU3Njg0IHNsZWVwXHVGRjBDXHU2RDRCXHU4QkQ1XHU0RTBEXHU3NzFGXHU3QjQ5XHVGRjA5XHVGRjFCXG4vLyAgIC0gXHU0RUNFXHU2NzAwXHU2NUIwXHU1RjgwXHU1NkRFXHU3RkZCXHU5ODc1XHVGRjBDXHU3NkY0XHU1MjMwXHU1NDdEXHU0RTJEXHU2RTM4XHU2ODA3IGxhc3RNaWQgLyBcdTdGRkJcdTUyMzBcdTU5MzQgLyBcdThGQkVcdTRFMEFcdTk2NTBcdUZGMUJcbi8vICAgLSBcdTU0N0RcdTRFMkRcdTZFMzhcdTY4MDcgXHUyMTkyIFx1NTA1Q1x1NkI2Mlx1N0ZGQlx1OTg3NVx1RkYxQlx1N0ZGQlx1NTIzMFx1NTkzNFx1NjcyQVx1NTQ3RFx1NEUyRCAvIFx1OEQ4NVx1NEUwQVx1OTY1MCBcdTIxOTIgXHU4QkIwIGdhcHMuanNvblx1RkYwQ1x1NTZERVx1N0I1NFx1MzAwQ1x1NEUzQVx1NEVDMFx1NEU0OFx1NjZGNFx1NjVFOVx1NzY4NFx1NkNBMVx1NjcwOVx1NEU4Nlx1MzAwRFx1RkYxQlxuLy8gICAtIFx1NjJDOVx1NTIzMFx1NzY4NFx1NkQ4OFx1NjA2Rlx1N0VERlx1NEUwMFx1OEQ3MCB0b0ZlZWRSZWNvcmQgKyBmZWVkLmFwcGVuZElmQWJzZW50XHVGRjBDXHU0RTBFIGxpdmUgXHU2RDQxXHU5NzYwXHU1RTQyXHU3QjQ5XHU5NTJFXHU4MUVBXHU3MTM2XHU5MUNEXHU1M0UwXHU1M0JCXHU5MUNEXHVGRjFCXG4vLyAgIC0gXHU2N0QwXHU5ODc1XHU1OTMxXHU4RDI1XHU1M0VBXHU4QkIwXHU2NUU1XHU1RkQ3XHUzMDAxXHU0RTBEXHU4MUVBXHU1MkE4XHU5MUNEXHU4QkQ1XHVGRjBDXHU3RUU3XHU3RUVEXHU0RTBCXHU0RTAwXHU0RTJBXHU0RjFBXHU4QkREXHVGRjA4XHU5NTE5XHU4QkVGXHU4QkExXHU2NTcwXHU0RTBFXHU5MUNEXHU4QkQ1XHU3NTU5XHU3RUQ5XHU3QjU2XHU3NTY1XHU1QzQyXHVGRjA5XHUzMDAyXG5cbmltcG9ydCB0eXBlIHsgTG9nU2luayB9IGZyb20gJy4uL2NvcmUvbG9nZ2VyLmpzJ1xuaW1wb3J0IHsgdG9GZWVkUmVjb3JkLCB0eXBlIEhpc3RvcnlNc2cgfSBmcm9tICcuLi9vbmVib3QvaGlzdG9yeS5qcydcbmltcG9ydCB0eXBlIHsgRmVlZCB9IGZyb20gJy4vZmVlZC5qcydcbmltcG9ydCB0eXBlIHsgQ3Vyc29yU3RvcmUsIEdhcFN0b3JlIH0gZnJvbSAnLi9jdXJzb3JzLmpzJ1xuaW1wb3J0IHR5cGUgeyBDdXJzb3IsIEZlZWRSZWNvcmQgfSBmcm9tICcuL3R5cGVzLmpzJ1xuXG4vKiogXHU1NkRFXHU4ODY1XHU1MzlGXHU1NkUwXHVGRjFBXHU5OTk2XHU2QjIxXHU2Mzg4XHU0RTg4IC8gXHU1RjAwXHU2NzNBXHU4ODY1XHU5RjUwIC8gXHU5MUNEXHU4RkRFXHU4ODY1XHU5RjUwXHUzMDAyICovXG5leHBvcnQgdHlwZSBCYWNrZmlsbFJlYXNvbiA9ICdncmFudCcgfCAncmVzdGFydCcgfCAncmVjb25uZWN0J1xuXG4vKiogXHU1NkRFXHU4ODY1XHU4RkRCXHU1RUE2XHVGRjFBXHU5NzYyXHU2NzdGXHU0RTBBXHU3Njg0XHUzMDBDXHU2QjYzXHU1NzI4XHU1NDBDXHU2QjY1XHU1Mzg2XHU1M0YyXHVGRjFBZG9uZS90b3RhbFx1MzAwRFx1MzAwMiAqL1xuZXhwb3J0IGludGVyZmFjZSBCYWNrZmlsbFByb2dyZXNzIHtcbiAgLyoqIFx1NEYxQVx1OEJERCBpZFx1MzAwMiAqL1xuICBjaGF0SWQ6IHN0cmluZ1xuICAvKiogXHU1REYyXHU1MTY1XHU1RTkzXHU2NzYxXHU2NTcwXHUzMDAyICovXG4gIGRvbmU6IG51bWJlclxuICAvKiogXHU2NzJDXHU2QjIxXHU0RTBBXHU5NjUwXHVGRjA4XHU2MDNCXHU2NzYxXHU2NTcwXHVGRjA5XHUzMDAyICovXG4gIHRvdGFsOiBudW1iZXJcbn1cblxuLyoqIFx1NTZERVx1ODg2NVx1NEY1Q1x1NEUxQVx1N0VEM1x1Njc1Rlx1NzY4NFx1OTAxQVx1NzdFNVx1RkYxQVx1NjIxMFx1NTI5Rlx1NEUwRVx1NTQyNlx1OTBGRFx1NTNEMVx1NEUwMFx1NkIyMVx1RkYwQ1x1ODhDNVx1OTE0RFx1NUM0Mlx1NzUyOFx1NUI4M1x1NkUwNVx1OEZEQlx1NUVBNlx1MzAwMiAqL1xuZXhwb3J0IGludGVyZmFjZSBCYWNrZmlsbERvbmUge1xuICAvKiogXHU0RjFBXHU4QkREIGlkXHUzMDAyICovXG4gIGNoYXRJZDogc3RyaW5nXG4gIC8qKiBcdTU2REVcdTg4NjVcdTUzOUZcdTU2RTBcdTMwMDIgKi9cbiAgcmVhc29uOiBCYWNrZmlsbFJlYXNvblxuICAvKiogXHU2NzJDXHU2QjIxXHU0RjVDXHU0RTFBXHU2NjJGXHU1NDI2XHU1NkUwXHU1RjAyXHU1RTM4XHU2M0QwXHU1MjREXHU3RUQzXHU2NzVGXHVGRjA4XHU3RkZCXHU5ODc1XHU1OTMxXHU4RDI1XHU0RTBEXHU3Qjk3XHU1RjAyXHU1RTM4XHVGRjBDXHU1M0VBXHU2NzA5XHU2MTBGXHU1OTE2XHU2MjREXHU0RTNBIHRydWVcdUZGMDlcdTMwMDIgKi9cbiAgZXJyb3I6IGJvb2xlYW5cbn1cblxuLyoqIFx1NTZERVx1ODg2NSB3b3JrZXIgXHU1MUZBXHU1M0UzXHUzMDAyICovXG5leHBvcnQgaW50ZXJmYWNlIEJhY2tmaWxsV29ya2VyIHtcbiAgLyoqIFx1NTE2NVx1OTYxRlx1NEUwMFx1NkIyMVx1NTZERVx1ODg2NVx1RkYxQlx1NEUzMlx1ODg0Q1x1NjI2N1x1ODg0Q1x1RkYwQ1x1OEMwM1x1NzUyOFx1NTM3M1x1OEZENFx1NTZERVx1MzAwMiAqL1xuICBlbnF1ZXVlKGpvYjogeyBjaGF0SWQ6IHN0cmluZzsgcmVhc29uOiBCYWNrZmlsbFJlYXNvbiB9KTogdm9pZFxuICAvKiogXHU2Q0U4XHU1MThDXHU4RkRCXHU1RUE2XHU1NkRFXHU4QzAzXHVGRjA4XHU1M0VGXHU1OTFBXHU2QjIxXHU2Q0U4XHU1MThDXHVGRjA5XHUzMDAyICovXG4gIG9uUHJvZ3Jlc3MoY2I6IChwcm9ncmVzczogQmFja2ZpbGxQcm9ncmVzcykgPT4gdm9pZCk6IHZvaWRcbiAgLyoqIFx1NkNFOFx1NTE4Q1x1NEY1Q1x1NEUxQVx1N0VEM1x1Njc1Rlx1NTZERVx1OEMwM1x1RkYwOFx1NTNFRlx1NTkxQVx1NkIyMVx1NkNFOFx1NTE4Q1x1RkYwOVx1RkYwQ1x1NzUyOFx1Njc2NVx1NjI4QVx1MzAwQ1x1NkI2M1x1NTcyOFx1NTQwQ1x1NkI2NVx1MzAwRFx1NkUwNVx1NjM4OVx1MzAwMiAqL1xuICBvbkRvbmUoY2I6IChkb25lOiBCYWNrZmlsbERvbmUpID0+IHZvaWQpOiB2b2lkXG4gIC8qKiBcdTdCNDlcdTk2MUZcdTUyMTdcdTkxQ0NcdTYyNDBcdTY3MDlcdTRGNUNcdTRFMUFcdThERDFcdTVCOENcdUZGMDhcdTZENEJcdThCRDVcdTRFMEVcdTUzNzhcdThGN0RcdTY1RjZcdTc1MjhcdUZGMDlcdTMwMDIgKi9cbiAgaWRsZSgpOiBQcm9taXNlPHZvaWQ+XG59XG5cbi8qKiBcdTYyNTNcdTVGMDBcdTU2REVcdTg4NjUgd29ya2VyIFx1OTcwMFx1ODk4MVx1NzY4NFx1NEY5RFx1OEQ1Nlx1MzAwMiAqL1xuZXhwb3J0IGludGVyZmFjZSBCYWNrZmlsbE9wdGlvbnMge1xuICAvKiogZmVlZFx1RkYxQVx1NTZERVx1ODg2NVx1N0VEM1x1Njc5Q1x1ODQzRFx1NTIzMFx1OEZEOVx1OTFDQ1x1MzAwMiAqL1xuICBmZWVkOiBGZWVkXG4gIC8qKiBcdTZFMzhcdTY4MDdcdUZGMUFcdTUxQjNcdTVCOUFcdTRFQ0VcdTU0RUFcdTYzQTVcdTRFMEFcdTMwMDFcdTg4NjVcdTVCOENcdTUxOTlcdTU2REVcdTMwMDIgKi9cbiAgY3Vyc29yczogQ3Vyc29yU3RvcmVcbiAgLyoqIFx1N0YzQVx1NTNFM1x1RkYxQVx1ODg2NVx1NEUwRFx1NTIzMFx1NzY4NFx1OTBFOFx1NTIwNlx1NzU1OVx1NzVENVx1MzAwMiAqL1xuICBnYXBzOiBHYXBTdG9yZVxuICAvKiogXHU2MkM5XHU0RTAwXHU5ODc1XHU1Mzg2XHU1M0YyXHVGRjFCc2VxIFx1NEUzQSB1bmRlZmluZWQgXHU4ODY4XHU3OTNBXHUzMDBDXHU2NzAwXHU2NUIwXHU0RTAwXHU5ODc1XHUzMDBEXHUzMDAyICovXG4gIGZldGNoOiAoY2hhdElkOiBzdHJpbmcsIHBhZ2U6IHsgc2VxPzogbnVtYmVyOyBjb3VudDogbnVtYmVyIH0pID0+IFByb21pc2U8SGlzdG9yeU1zZ1tdPlxuICAvKiogXHU2QkNGXHU3OUNEXHU1MzlGXHU1NkUwXHU3Njg0XHU2QjIxXHU2NTcwXHU0RTBBXHU5NjUwXHVGRjBDXHU5RUQ4XHU4QkE0XHU5MTREIDUwMCAvIDIwMCAvIDUwXHUzMDAyICovXG4gIGxpbWl0czogUmVjb3JkPEJhY2tmaWxsUmVhc29uLCBudW1iZXI+XG4gIC8qKiBcdTUzNTVcdTk4NzVcdTY3NjFcdTY1NzBcdUZGMENcdTlFRDhcdThCQTQgNTBcdTMwMDIgKi9cbiAgcGFnZVNpemU/OiBudW1iZXJcbiAgLyoqIFx1NzZGOFx1OTBCQlx1NEUyNFx1NkIyMVx1OEJGN1x1NkM0Mlx1NEU0Qlx1OTVGNFx1NzY4NFx1N0I0OVx1NUY4NVx1RkYwQ1x1OUVEOFx1OEJBNCA1MDBtc1x1MzAwMiAqL1xuICByZXF1ZXN0SW50ZXJ2YWxNcz86IG51bWJlclxuICAvKiogXHU3QjQ5XHU1Rjg1XHU1QjlFXHU3M0IwXHVGRjFCXHU2RDRCXHU4QkQ1XHU2Q0U4XHU1MTY1XHUzMDBDXHU1M0VBXHU2M0E4XHU4RkRCXHU1MDQ3XHU2NUY2XHU5NDlGXHUzMDBEXHU3Njg0XHU3MjQ4XHU2NzJDXHUzMDAyICovXG4gIHNsZWVwPzogKG1zOiBudW1iZXIpID0+IFByb21pc2U8dm9pZD5cbiAgLyoqIFx1NTNENlx1NUY1M1x1NTI0RFx1NjVGNlx1NTIzQlx1RkYwQ1x1OUVEOFx1OEJBNCBEYXRlLm5vd1x1RkYxQlx1NkQ0Qlx1OEJENVx1NkNFOFx1NTE2NVx1NTA0N1x1NjVGNlx1OTQ5Rlx1MzAwMiAqL1xuICBub3c/OiAoKSA9PiBudW1iZXJcbiAgLyoqIFx1NjczQVx1NTY2OFx1NEVCQSBRUSBcdTUzRjdcdUZGMUFcdTVGNTJcdTRFMDBcdTUzMTZcdTY1RjZcdTUyMjRcdTVCOUEgYXRCb3RcdTMwMDIgKi9cbiAgc2VsZlVpbj86IHN0cmluZ1xuICAvKiogXHU2NUU1XHU1RkQ3XHU1MUZBXHU1M0UzXHVGRjFBXHU1MzU1XHU5ODc1XHU1OTMxXHU4RDI1XHUzMDAxXHU0RjVDXHU0RTFBXHU1OTMxXHU4RDI1XHU2NUY2XHU1NDRBXHU4QjY2XHUzMDAyICovXG4gIGxvZz86IExvZ1Npbmtcbn1cblxuLyoqIFx1N0YzQVx1NTNFM1x1NTM5Rlx1NTZFMFx1NjU4N1x1Njg0OFx1RkYwOFx1OTc2Mlx1Njc3Rlx1NEUwRVx1NkQ0Qlx1OEJENVx1OTBGRFx1NjMwOVx1OEZEOVx1NEUwOVx1NEUyQVx1NUI1N1x1N0IyNlx1NEUzMlx1NjVBRFx1OEEwMFx1RkYwOVx1MzAwMiAqL1xuY29uc3QgR0FQX1JFQVNPTiA9IHtcbiAgLyoqIFx1OEZCRVx1NTIzMFx1NkIyMVx1NjU3MFx1NEUwQVx1OTY1MFx1RkYwQ1x1NjZGNFx1NjVFOVx1NzY4NFx1NkNBMVx1NjJDOVx1MzAwMiAqL1xuICBsaW1pdDogJ1x1OEQ4NVx1NEUwQVx1OTY1MCcsXG4gIC8qKiBcdTY3MDlcdTZFMzhcdTY4MDdcdTRGNDZcdTdGRkJcdTUyMzBcdTU5MzRcdTRFNUZcdTZDQTFcdTU0N0RcdTRFMkRcdUZGMENcdThCRjRcdTY2MEVcdTRFMkRcdTk1RjRcdTY3MDlcdTY1QURcdTVDNDJcdTMwMDIgKi9cbiAgY3Vyc29yTWlzczogJ1x1NTZERVx1NkVBRlx1NEUwRFx1NTIzMFx1NkUzOFx1NjgwNycsXG4gIC8qKiBcdTk5OTZcdTZCMjFcdTYzODhcdTRFODhcdTZDQTFcdTY3MDlcdTZFMzhcdTY4MDdcdUZGMENcdTdGRkJcdTUyMzBcdTdGNTFcdTUxNzNcdTVDM0RcdTU5MzRcdTRFM0FcdTZCNjJcdTMwMDIgKi9cbiAgZ3JhbnRFbmQ6ICdncmFudFx1NTZERVx1ODg2NVx1NTIzMFx1NTkzNCcsXG4gIC8qKiBcdTVGMDBcdTY3M0EgLyBcdTkxQ0RcdThGREVcdTY1RjZcdTZDQTFcdTY3MDlcdTZFMzhcdTY4MDdcdUZGMENcdTdGRkJcdTUyMzBcdTdGNTFcdTUxNzNcdTVDM0RcdTU5MzRcdTRFM0FcdTZCNjJcdTMwMDIgKi9cbiAgc3RhcnRFbmQ6ICdcdTU0MkZcdTUyQThcdTU2REVcdTg4NjVcdTUyMzBcdTU5MzQnLFxufVxuXG4vKipcbiAqIFx1NzcxRlx1N0I0OVx1NUY4NVx1RkYxQVx1NzUxRlx1NEVBN1x1NzNBRlx1NTg4M1x1NzUyOFx1RkYwQ1x1NkQ0Qlx1OEJENVx1NEUwMFx1NUY4Qlx1NkNFOFx1NTE2NVx1NTA0N1x1NzY4NFx1MzAwMlxuICogQHBhcmFtIG1zIFx1NkJFQlx1NzlEMlx1MzAwMlxuICogQHJldHVybnMgXHU1MjMwXHU3MEI5XHU1NDBFIHJlc29sdmVcdTMwMDJcbiAqL1xuZnVuY3Rpb24gcmVhbFNsZWVwKG1zOiBudW1iZXIpOiBQcm9taXNlPHZvaWQ+IHtcbiAgcmV0dXJuIG5ldyBQcm9taXNlKChyZXNvbHZlKSA9PiBzZXRUaW1lb3V0KHJlc29sdmUsIG1zKSlcbn1cblxuLyoqXG4gKiBcdTRFQ0VcdTRFMDBcdTk4NzVcdTUzOUZcdTU5Q0JcdTZEODhcdTYwNkZcdTkxQ0NcdTUzRDZcdTdGRkJcdTk4NzVcdTk1MUFcdTcwQjlcdUZGMDhcdTY3MkNcdTk4NzVcdTY3MDBcdTY1RTlcdTRFMDBcdTY3NjFcdTc2ODQgbWVzc2FnZV9zZXFcdUZGMDlcdTMwMDJcbiAqIEBwYXJhbSBwYWdlIFx1NjcyQ1x1OTg3NVx1NkQ4OFx1NjA2Rlx1RkYwOFx1N0Y1MVx1NTE3M1x1NEUwMFx1ODIyQ1x1NjMwOVx1NjVGNlx1OTVGNFx1NTM0N1x1NUU4Rlx1RkYwOVx1MzAwMlxuICogQHJldHVybnMgXHU5NTFBXHU3MEI5IHNlcVx1RkYxQlx1NjJGRlx1NEUwRFx1NTIzMFx1OEZENFx1NTZERSBudWxsXHUzMDAyXG4gKi9cbmZ1bmN0aW9uIG9sZGVzdFNlcShwYWdlOiBIaXN0b3J5TXNnW10pOiBudW1iZXIgfCBudWxsIHtcbiAgY29uc3QgZmlyc3QgPSBwYWdlWzBdXG4gIGNvbnN0IHZhbHVlID0gZmlyc3Q/Lm1lc3NhZ2Vfc2VxXG4gIGNvbnN0IHBhcnNlZCA9XG4gICAgdHlwZW9mIHZhbHVlID09PSAnbnVtYmVyJyA/IHZhbHVlIDogdHlwZW9mIHZhbHVlID09PSAnc3RyaW5nJyAmJiB2YWx1ZSAhPT0gJycgPyBOdW1iZXIodmFsdWUpIDogTnVtYmVyLk5hTlxuICByZXR1cm4gTnVtYmVyLmlzRmluaXRlKHBhcnNlZCkgPyBwYXJzZWQgOiBudWxsXG59XG5cbi8qKlxuICogXHU1MjFCXHU1RUZBXHU1NkRFXHU4ODY1IHdvcmtlclx1RkYxQVx1NTNFQVx1NjcwOVx1NEUwMFx1Njc2MVx1NjI2N1x1ODg0Q1x1OTRGRVx1RkYwQ1x1NTE2NVx1OTYxRlx1NTM3M1x1NjM5Mlx1OTYxRlx1MzAwMlxuICogQHBhcmFtIG9wdGlvbnMgXHU4OUMxIEJhY2tmaWxsT3B0aW9uc1x1MzAwMlxuICogQHJldHVybnMgXHU1NkRFXHU4ODY1IHdvcmtlclx1MzAwMlxuICovXG5leHBvcnQgZnVuY3Rpb24gY3JlYXRlQmFja2ZpbGxXb3JrZXIob3B0aW9uczogQmFja2ZpbGxPcHRpb25zKTogQmFja2ZpbGxXb3JrZXIge1xuICBjb25zdCB7XG4gICAgZmVlZCxcbiAgICBjdXJzb3JzLFxuICAgIGdhcHMsXG4gICAgZmV0Y2g6IGZldGNoUGFnZSxcbiAgICBsaW1pdHMsXG4gICAgcGFnZVNpemUgPSA1MCxcbiAgICByZXF1ZXN0SW50ZXJ2YWxNcyA9IDUwMCxcbiAgICBzbGVlcCA9IHJlYWxTbGVlcCxcbiAgICBub3cgPSBEYXRlLm5vdyxcbiAgICBzZWxmVWluID0gJycsXG4gICAgbG9nLFxuICB9ID0gb3B0aW9uc1xuXG4gIC8qKiBcdTRFMzJcdTg4NENcdTYyNjdcdTg4NENcdTk0RkVcdUZGMUFcdTYyNDBcdTY3MDlcdTRGNUNcdTRFMUFcdTYzOTJcdTU3MjhcdThGRDlcdTRFMDBcdTY3NjFcdTk0RkVcdTRFMEFcdTMwMDIgKi9cbiAgbGV0IHRhaWw6IFByb21pc2U8dm9pZD4gPSBQcm9taXNlLnJlc29sdmUoKVxuICAvKiogXHU1MTY4XHU1QzQwXHU1REYyXHU1M0QxXHU1MUZBXHU3Njg0XHU4QkY3XHU2QzQyXHU2NTcwXHVGRjFBXHU1M0VBXHU2NzA5XHU1QjgzXHU0RTNBIDAgXHU2NUY2XHU3QjJDXHU0RTAwXHU5ODc1XHU3QUNCXHU1MjNCXHU1M0QxXHVGRjBDXHU0RTRCXHU1NDBFXHU2QkNGXHU5ODc1XHU1MTQ4XHU3QjQ5XHU0RTAwXHU2QjIxXHUzMDAyICovXG4gIGxldCByZXF1ZXN0cyA9IDBcbiAgLyoqIFx1OEZEQlx1NUVBNlx1NTZERVx1OEMwM1x1NTIxN1x1ODg2OFx1MzAwMiAqL1xuICBjb25zdCBwcm9ncmVzc0NiczogQXJyYXk8KHByb2dyZXNzOiBCYWNrZmlsbFByb2dyZXNzKSA9PiB2b2lkPiA9IFtdXG4gIC8qKiBcdTRGNUNcdTRFMUFcdTdFRDNcdTY3NUZcdTU2REVcdThDMDNcdTUyMTdcdTg4NjhcdTMwMDIgKi9cbiAgY29uc3QgZG9uZUNiczogQXJyYXk8KGRvbmU6IEJhY2tmaWxsRG9uZSkgPT4gdm9pZD4gPSBbXVxuXG4gIC8qKlxuICAgKiBcdTVFN0ZcdTY0QURcdThGREJcdTVFQTZcdTdFRDlcdTYyNDBcdTY3MDlcdTZDRThcdTUxOENcdTY1QjlcdUZGMUJcdTU2REVcdThDMDNcdTc1MjhcdTVCODNcdTgxRUFcdTVERjFcdTUxRkFcdTk1MTlcdTRFNUZcdTRFMERcdTgwRkRcdTVFMjZcdTVEMjkgd29ya2VyXHUzMDAyXG4gICAqIEBwYXJhbSBwcm9ncmVzcyBcdThGREJcdTVFQTZcdTMwMDJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXG4gICAqL1xuICBmdW5jdGlvbiBlbWl0KHByb2dyZXNzOiBCYWNrZmlsbFByb2dyZXNzKTogdm9pZCB7XG4gICAgZm9yIChjb25zdCBjYiBvZiBwcm9ncmVzc0Nicykge1xuICAgICAgdHJ5IHtcbiAgICAgICAgY2IocHJvZ3Jlc3MpXG4gICAgICB9IGNhdGNoIChlcnJvcikge1xuICAgICAgICBsb2c/Lndhcm4oYFx1NTZERVx1ODg2NVx1OEZEQlx1NUVBNlx1NTZERVx1OEMwM1x1NUYwMlx1NUUzOFx1RkYxQSR7ZXJyb3IgaW5zdGFuY2VvZiBFcnJvciA/IGVycm9yLm1lc3NhZ2UgOiBTdHJpbmcoZXJyb3IpfWApXG4gICAgICB9XG4gICAgfVxuICB9XG5cbiAgLyoqXG4gICAqIFx1NUU3Rlx1NjRBRFx1NEY1Q1x1NEUxQVx1N0VEM1x1Njc1Rlx1RkYxQlx1NTQwQ1x1NjgzN1x1NEUwRFx1NTE0MVx1OEJCOFx1NTZERVx1OEMwM1x1NUYwMlx1NUUzOFx1NUY3MVx1NTRDRFx1OTYxRlx1NTIxN1x1MzAwMlxuICAgKiBAcGFyYW0gZG9uZSBcdTdFRDNcdTY3NUZcdTRGRTFcdTYwNkZcdTMwMDJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXG4gICAqL1xuICBmdW5jdGlvbiBlbWl0RG9uZShkb25lOiBCYWNrZmlsbERvbmUpOiB2b2lkIHtcbiAgICBmb3IgKGNvbnN0IGNiIG9mIGRvbmVDYnMpIHtcbiAgICAgIHRyeSB7XG4gICAgICAgIGNiKGRvbmUpXG4gICAgICB9IGNhdGNoIChlcnJvcikge1xuICAgICAgICBsb2c/Lndhcm4oYFx1NTZERVx1ODg2NVx1N0VEM1x1Njc1Rlx1NTZERVx1OEMwM1x1NUYwMlx1NUUzOFx1RkYxQSR7ZXJyb3IgaW5zdGFuY2VvZiBFcnJvciA/IGVycm9yLm1lc3NhZ2UgOiBTdHJpbmcoZXJyb3IpfWApXG4gICAgICB9XG4gICAgfVxuICB9XG5cbiAgLyoqXG4gICAqIFx1OEREMVx1NEUwMFx1NEUyQVx1NEYxQVx1OEJERFx1NzY4NFx1NTZERVx1ODg2NVx1RkYxQVx1N0ZGQlx1OTg3NSBcdTIxOTIgXHU1MTY1XHU1RTkzIFx1MjE5MiBcdTU0N0RcdTRFMkQvXHU1MjMwXHU1OTM0L1x1OEQ4NVx1OTY1MCBcdTIxOTIgXHU1MTk5XHU2RTM4XHU2ODA3XHU0RTBFXHU3RjNBXHU1M0UzXHUzMDAyXG4gICAqIEBwYXJhbSBqb2IgXHU0RjFBXHU4QkREXHU0RTBFXHU1MzlGXHU1NkUwXHUzMDAyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxuICAgKi9cbiAgYXN5bmMgZnVuY3Rpb24gYmFja2ZpbGxDaGF0KGpvYjogeyBjaGF0SWQ6IHN0cmluZzsgcmVhc29uOiBCYWNrZmlsbFJlYXNvbiB9KTogUHJvbWlzZTx2b2lkPiB7XG4gICAgY29uc3QgY2FwID0gTWF0aC5tYXgoMCwgbGltaXRzW2pvYi5yZWFzb25dKVxuICAgIGNvbnN0IGN1cnNvciA9IGN1cnNvcnMuZ2V0KGpvYi5jaGF0SWQpXG4gICAgLyoqIFx1NjcwOVx1NkUzOFx1NjgwN1x1NjI0RFx1OEMwOFx1NUY5N1x1NEUwQVx1MzAwQ1x1NTQ3RFx1NEUyRFx1MzAwRFx1RkYxQlx1NkNBMVx1NjcwOVx1NkUzOFx1NjgwN1x1NUMzMVx1NjYyRlx1OTk5Nlx1NkIyMVx1NjM4OFx1NEU4OFx1MzAwMiAqL1xuICAgIGNvbnN0IGhpdE1pZCA9IGN1cnNvcj8ubGFzdE1pZCA/PyBudWxsXG4gICAgY29uc3QgY29sbGVjdGVkOiBGZWVkUmVjb3JkW10gPSBbXVxuICAgIGxldCBzZXE6IG51bWJlciB8IHVuZGVmaW5lZFxuICAgIGxldCBmZXRjaGVkID0gMFxuICAgIGxldCBoaXQgPSBmYWxzZVxuICAgIGxldCByZWFjaGVkRW5kID0gZmFsc2VcblxuICAgIHdoaWxlIChmZXRjaGVkIDwgY2FwKSB7XG4gICAgICBpZiAocmVxdWVzdHMgPiAwKSBhd2FpdCBzbGVlcChyZXF1ZXN0SW50ZXJ2YWxNcylcbiAgICAgIGNvbnN0IGNvdW50ID0gTWF0aC5taW4ocGFnZVNpemUsIGNhcCAtIGZldGNoZWQpXG4gICAgICBsZXQgcGFnZTogSGlzdG9yeU1zZ1tdXG4gICAgICB0cnkge1xuICAgICAgICBwYWdlID0gYXdhaXQgZmV0Y2hQYWdlKGpvYi5jaGF0SWQsIHsgc2VxLCBjb3VudCB9KVxuICAgICAgICByZXF1ZXN0cyArPSAxXG4gICAgICB9IGNhdGNoIChlcnJvcikge1xuICAgICAgICBsb2c/Lndhcm4oXG4gICAgICAgICAgYFx1NTZERVx1ODg2NSAke2pvYi5jaGF0SWR9IFx1N0IyQyAke3JlcXVlc3RzICsgMX0gXHU2QjIxXHU4QkY3XHU2QzQyXHU1OTMxXHU4RDI1XHVGRjFBJHtlcnJvciBpbnN0YW5jZW9mIEVycm9yID8gZXJyb3IubWVzc2FnZSA6IFN0cmluZyhlcnJvcil9YCxcbiAgICAgICAgKVxuICAgICAgICByZXR1cm5cbiAgICAgIH1cblxuICAgICAgaWYgKHBhZ2UubGVuZ3RoID09PSAwKSB7XG4gICAgICAgIHJlYWNoZWRFbmQgPSB0cnVlXG4gICAgICAgIGJyZWFrXG4gICAgICB9XG5cbiAgICAgIGNvbnN0IHJlY29yZHMgPSBwYWdlLm1hcCgobXNnKSA9PiB0b0ZlZWRSZWNvcmQobXNnLCBqb2IuY2hhdElkLCBqb2IucmVhc29uLCB7IHNlbGZVaW4gfSkpXG4gICAgICBmZWVkLmFwcGVuZElmQWJzZW50KHJlY29yZHMpXG4gICAgICBjb2xsZWN0ZWQucHVzaCguLi5yZWNvcmRzKVxuICAgICAgZmV0Y2hlZCArPSBwYWdlLmxlbmd0aFxuICAgICAgZW1pdCh7IGNoYXRJZDogam9iLmNoYXRJZCwgZG9uZTogZmV0Y2hlZCwgdG90YWw6IGNhcCB9KVxuXG4gICAgICBpZiAoaGl0TWlkICE9PSBudWxsICYmIHBhZ2Uuc29tZSgobXNnKSA9PiBTdHJpbmcobXNnLm1lc3NhZ2VfaWQgPz8gbXNnLnJlYWxfaWQgPz8gJycpID09PSBoaXRNaWQpKSB7XG4gICAgICAgIGhpdCA9IHRydWVcbiAgICAgICAgYnJlYWtcbiAgICAgIH1cblxuICAgICAgY29uc3QgbmV4dFNlcSA9IG9sZGVzdFNlcShwYWdlKVxuICAgICAgaWYgKHBhZ2UubGVuZ3RoIDwgY291bnQgfHwgbmV4dFNlcSA9PT0gbnVsbCB8fCBuZXh0U2VxID09PSBzZXEpIHtcbiAgICAgICAgcmVhY2hlZEVuZCA9IHRydWVcbiAgICAgICAgYnJlYWtcbiAgICAgIH1cbiAgICAgIHNlcSA9IG5leHRTZXFcbiAgICB9XG5cbiAgICAvLyBcdTZDQTFcdTU0N0RcdTRFMkRcdTZFMzhcdTY4MDdcdUZGMUFcdTg5ODFcdTRFNDhcdThEODVcdTRFODZcdTRFMEFcdTk2NTBcdUZGMENcdTg5ODFcdTRFNDhcdTdGNTFcdTUxNzNcdTVDMzFcdThGRDlcdTRFNDhcdTU5MUFcdUZGMENcdTRFMjRcdTc5Q0RcdTkwRkRcdTg5ODFcdTc1NTlcdTc1RDVcbiAgICBpZiAoIWhpdCkge1xuICAgICAgaWYgKGZldGNoZWQgPj0gY2FwKSB7XG4gICAgICAgIGdhcHMucmVjb3JkKHsgY2hhdElkOiBqb2IuY2hhdElkLCBhdDogbm93KCksIHJlYXNvbjogR0FQX1JFQVNPTi5saW1pdCwgYmY6IGpvYi5yZWFzb24gfSlcbiAgICAgIH0gZWxzZSBpZiAocmVhY2hlZEVuZCkge1xuICAgICAgICBnYXBzLnJlY29yZCh7XG4gICAgICAgICAgY2hhdElkOiBqb2IuY2hhdElkLFxuICAgICAgICAgIGF0OiBub3coKSxcbiAgICAgICAgICByZWFzb246XG4gICAgICAgICAgICBoaXRNaWQgPT09IG51bGxcbiAgICAgICAgICAgICAgPyBqb2IucmVhc29uID09PSAnZ3JhbnQnXG4gICAgICAgICAgICAgICAgPyBHQVBfUkVBU09OLmdyYW50RW5kXG4gICAgICAgICAgICAgICAgOiBHQVBfUkVBU09OLnN0YXJ0RW5kXG4gICAgICAgICAgICAgIDogR0FQX1JFQVNPTi5jdXJzb3JNaXNzLFxuICAgICAgICAgIGZyb21NaWQ6IGhpdE1pZCxcbiAgICAgICAgICBiZjogam9iLnJlYXNvbixcbiAgICAgICAgfSlcbiAgICAgIH1cbiAgICB9XG5cbiAgICAvLyBcdTZFMzhcdTY4MDdcdTUzRDZcdTMwMENcdTY3MkNcdTZCMjFcdTYyQzlcdTUyMzBcdTc2ODRcdTY3MDBcdTY1QjBcdTRFMDBcdTY3NjFcdTMwMERcdUZGMUFcdTRFMEJcdTZCMjFcdTVGMDBcdTY3M0EvXHU5MUNEXHU4RkRFXHU0RUNFXHU4RkQ5XHU5MUNDXHU1RjgwXHU0RTBBXHU2M0E1XG4gICAgaWYgKGNvbGxlY3RlZC5sZW5ndGggPiAwKSB7XG4gICAgICBsZXQgbmV3ZXN0ID0gY29sbGVjdGVkWzBdIGFzIEZlZWRSZWNvcmRcbiAgICAgIGZvciAoY29uc3QgcmVjIG9mIGNvbGxlY3RlZCkgaWYgKHJlYy5hdCA+PSBuZXdlc3QuYXQpIG5ld2VzdCA9IHJlY1xuICAgICAgY3Vyc29ycy5zZXQoam9iLmNoYXRJZCwgeyBsYXN0TWlkOiBuZXdlc3QubWlkLCBsYXN0U2VxOiBuZXdlc3Quc2VxLCBsYXN0QXQ6IG5ld2VzdC5hdCB9IHNhdGlzZmllcyBDdXJzb3IpXG4gICAgfVxuICB9XG5cbiAgLyoqXG4gICAqIFx1OEREMVx1NEUwMFx1NEUyQVx1NEY1Q1x1NEUxQVx1RkYxQVx1NEVGQlx1NEY1NVx1NUYwMlx1NUUzOFx1OTBGRFx1NTNFQVx1OEJCMFx1NjVFNVx1NUZEN1x1RkYwQ1x1NEZERFx1OEJDMVx1OTYxRlx1NTIxN1x1NEUwRFx1NjVBRFx1MzAwMlxuICAgKiBAcGFyYW0gam9iIFx1NEY1Q1x1NEUxQVx1MzAwMlxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcbiAgICovXG4gIGFzeW5jIGZ1bmN0aW9uIHJ1bihqb2I6IHsgY2hhdElkOiBzdHJpbmc7IHJlYXNvbjogQmFja2ZpbGxSZWFzb24gfSk6IFByb21pc2U8dm9pZD4ge1xuICAgIGxldCBlcnJvciA9IGZhbHNlXG4gICAgdHJ5IHtcbiAgICAgIGF3YWl0IGJhY2tmaWxsQ2hhdChqb2IpXG4gICAgfSBjYXRjaCAoZXJyKSB7XG4gICAgICBlcnJvciA9IHRydWVcbiAgICAgIGxvZz8ud2FybihgXHU1NkRFXHU4ODY1ICR7am9iLmNoYXRJZH0gXHU1RjAyXHU1RTM4XHVGRjFBJHtlcnIgaW5zdGFuY2VvZiBFcnJvciA/IGVyci5tZXNzYWdlIDogU3RyaW5nKGVycil9YClcbiAgICB9IGZpbmFsbHkge1xuICAgICAgZW1pdERvbmUoeyBjaGF0SWQ6IGpvYi5jaGF0SWQsIHJlYXNvbjogam9iLnJlYXNvbiwgZXJyb3IgfSlcbiAgICB9XG4gIH1cblxuICByZXR1cm4ge1xuICAgIGVucXVldWUoam9iOiB7IGNoYXRJZDogc3RyaW5nOyByZWFzb246IEJhY2tmaWxsUmVhc29uIH0pOiB2b2lkIHtcbiAgICAgIHRhaWwgPSB0YWlsLnRoZW4oKCkgPT4gcnVuKGpvYikpXG4gICAgfSxcblxuICAgIG9uUHJvZ3Jlc3MoY2I6IChwcm9ncmVzczogQmFja2ZpbGxQcm9ncmVzcykgPT4gdm9pZCk6IHZvaWQge1xuICAgICAgcHJvZ3Jlc3NDYnMucHVzaChjYilcbiAgICB9LFxuXG4gICAgb25Eb25lKGNiOiAoZG9uZTogQmFja2ZpbGxEb25lKSA9PiB2b2lkKTogdm9pZCB7XG4gICAgICBkb25lQ2JzLnB1c2goY2IpXG4gICAgfSxcblxuICAgIGFzeW5jIGlkbGUoKTogUHJvbWlzZTx2b2lkPiB7XG4gICAgICBhd2FpdCB0YWlsXG4gICAgfSxcbiAgfVxufVxuIiwgIi8vIEx1bWEgXHUwMEI3IFx1NkUzOFx1NjgwN1x1NEUwRVx1N0YzQVx1NTNFM1x1NzY4NFx1NUMwRlx1OEJGQlx1NTE5OVx1NUMwMVx1ODhDNVx1RkYwOFx1N0VBRlx1OTAzQlx1OEY5MVx1RkYwQ1x1NEUwRFx1NEY5RFx1OEQ1NiBEU0ggLyBPbmVCb3RcdUZGMDlcbi8vXG4vLyBcdTRFMjRcdTRFMkFcdTY1ODdcdTRFRjZcdUZGMUFcbi8vICAgY3Vyc29ycy5qc29uICBcdTZCQ0ZcdTRGMUFcdThCRERcdTRFMDBcdTY4M0NcdTZFMzhcdTY4MDdcdUZGMENcdTVFNzNcdTk0RkFcdTYyMTAgeyBcImdyb3VwOjEyM1wiOiB7IGxhc3RNaWQsIGxhc3RTZXEsIGxhc3RBdCB9IH1cdUZGMDhcdThCQkVcdThCQTEgXHUwMEE3NS4zXHVGRjA5XG4vLyAgIGdhcHMuanNvbiAgICAgXHU4ODY1XHU0RTBEXHU1NkRFXHU2NzY1XHU3Njg0XHU3RjNBXHU1M0UzXHU2NTcwXHU3RUM0XHVGRjBDXHU1NkRFXHU3QjU0XHUzMDBDXHU0RTNBXHU0RUMwXHU0RTQ4XHU2NkY0XHU2NUU5L1x1NjdEMFx1NkJCNVx1NjVGNlx1OTVGNFx1NkNBMVx1NjcwOVx1NEU4Nlx1MzAwRFx1RkYwOFx1OEJCRVx1OEJBMSBcdTAwQTc1LjRcdUZGMDlcbi8vXG4vLyBcdThCRkJcdTUxOTlcdTUzRTNcdTVGODRcdUZGMUFcdThGN0RcdTUxNjVcdTRFMDBcdTZCMjFcdThGREJcdTUxODVcdTVCNThcdUZGMENcdTZCQ0ZcdTZCMjFcdTUzRDhcdTY2RjRcdTY1NzRcdTRGNTNcdTUzOUZcdTVCNTBcdTg0M0RcdTc2RDhcdUZGMDhjb3JlL3N0b3JlLnRzIFx1NzY4NCB3cml0ZUpzb25cdUZGMDlcdUZGMUJcbi8vIFx1NjU4N1x1NEVGNlx1NTE5OVx1NTc0Rlx1NjVGNlx1NjMwOVx1N0E3QVx1NjU3MFx1NjM2RVx1NTkwNFx1NzQwNlx1NUU3Nlx1NTQ0QVx1OEI2Nlx1RkYwQ1x1OEZEQlx1N0EwQlx1NEUwRFx1NUQyOVx1MzAwMlxuXG5pbXBvcnQgeyBleGlzdHNTeW5jIH0gZnJvbSAnbm9kZTpmcydcbmltcG9ydCB7IGpvaW4gfSBmcm9tICdub2RlOnBhdGgnXG5cbmltcG9ydCB0eXBlIHsgTG9nU2luayB9IGZyb20gJy4uL2NvcmUvbG9nZ2VyLmpzJ1xuaW1wb3J0IHsgcmVhZEpzb24sIHdyaXRlSnNvbiB9IGZyb20gJy4uL2NvcmUvc3RvcmUuanMnXG5pbXBvcnQgdHlwZSB7IEN1cnNvciwgR2FwIH0gZnJvbSAnLi90eXBlcy5qcydcblxuLyoqIFx1NkUzOFx1NjgwN1x1NTFGQVx1NTNFM1x1RkYxQVx1NTZERVx1ODg2NSB3b3JrZXIgXHU1M0VBXHU3NTI4IGdldCAvIHNldFx1MzAwMiAqL1xuZXhwb3J0IGludGVyZmFjZSBDdXJzb3JTdG9yZSB7XG4gIC8qKiBcdThCRkJcdTY3RDBcdTRGMUFcdThCRERcdTc2ODRcdTZFMzhcdTY4MDdcdUZGMUJcdTZDQTFcdTY3MDlcdThGRDRcdTU2REUgbnVsbFx1MzAwMiAqL1xuICBnZXQoY2hhdElkOiBzdHJpbmcpOiBDdXJzb3IgfCBudWxsXG4gIC8qKiBcdTUxOTlcdTY3RDBcdTRGMUFcdThCRERcdTZFMzhcdTY4MDdcdTVFNzZcdTg0M0RcdTc2RDhcdTMwMDIgKi9cbiAgc2V0KGNoYXRJZDogc3RyaW5nLCBjdXJzb3I6IEN1cnNvcik6IHZvaWRcbiAgLyoqIFx1NTIyMFx1NjM4OVx1NjdEMFx1NEYxQVx1OEJERFx1NkUzOFx1NjgwN1x1NUU3Nlx1ODQzRFx1NzZEOFx1RkYxQlx1NjcyQ1x1Njc2NVx1NkNBMVx1NjcwOVx1NUMzMVx1OEZENFx1NTZERSBmYWxzZVx1MzAwMiAqL1xuICByZW1vdmUoY2hhdElkOiBzdHJpbmcpOiBib29sZWFuXG4gIC8qKiBcdTUyMTdcdTUxRkFcdTUxNjhcdTkwRThcdTZFMzhcdTY4MDdcdUZGMENcdTYzMDkgbGFzdEF0IFx1OTY0RFx1NUU4Rlx1RkYwOFx1NjcwMFx1OEZEMVx1NkQzQlx1OERDM1x1NTcyOFx1NTI0RFx1RkYwQ1x1NEY5Qlx1NUYwMFx1NjczQVx1NTZERVx1ODg2NVx1NjM5Mlx1NEYxOFx1NTE0OFx1N0VBN1x1RkYwOVx1MzAwMiAqL1xuICBsaXN0KCk6IEFycmF5PHsgY2hhdElkOiBzdHJpbmcgfSAmIEN1cnNvcj5cbn1cblxuLyoqIFx1N0YzQVx1NTNFM1x1NTFGQVx1NTNFM1x1MzAwMiAqL1xuZXhwb3J0IGludGVyZmFjZSBHYXBTdG9yZSB7XG4gIC8qKiBcdThGRkRcdTUyQTBcdTRFMDBcdTY3NjFcdTdGM0FcdTUzRTNcdTVFNzZcdTg0M0RcdTc2RDhcdTMwMDIgKi9cbiAgcmVjb3JkKGdhcDogR2FwKTogdm9pZFxuICAvKiogXHU2RTA1XHU3QTdBXHU2N0QwXHU0RjFBXHU4QkREXHU3Njg0XHU3RjNBXHU1M0UzXHU1RTc2XHU4NDNEXHU3NkQ4XHVGRjBDXHU4RkQ0XHU1NkRFXHU1MjIwXHU2Mzg5XHU3Njg0XHU2NzYxXHU2NTcwXHUzMDAyICovXG4gIGNsZWFyKGNoYXRJZDogc3RyaW5nKTogbnVtYmVyXG4gIC8qKiBcdTUyMTdcdTUxRkFcdTdGM0FcdTUzRTNcdUZGMDhcdTUzRUZcdTYzMDlcdTRGMUFcdThCRERcdThGQzdcdTZFRTRcdUZGMDlcdUZGMENcdTYzMDkgYXQgXHU1MzQ3XHU1RThGXHUzMDAyICovXG4gIGxpc3QoY2hhdElkPzogc3RyaW5nKTogR2FwW11cbn1cblxuLyoqIFx1NjI1M1x1NUYwMFx1NkUzOFx1NjgwNyAvIFx1N0YzQVx1NTNFM1x1NUI1OFx1NTBBOFx1OTcwMFx1ODk4MVx1NzY4NFx1NEY5RFx1OEQ1Nlx1MzAwMiAqL1xuZXhwb3J0IGludGVyZmFjZSBTdG9yZU9wdGlvbnMge1xuICAvKiogXHU2M0QyXHU0RUY2XHU2NTcwXHU2MzZFXHU2ODM5XHU3NkVFXHU1RjU1XHVGRjA4Y3Vyc29ycy5qc29uIC8gZ2Fwcy5qc29uIFx1NzZGNFx1NjNBNVx1ODQzRFx1NTcyOFx1NUI4M1x1NEUwQlx1OTc2Mlx1RkYwOVx1MzAwMiAqL1xuICBkYXRhRGlyOiBzdHJpbmdcbiAgLyoqIFx1NjVFNVx1NUZEN1x1NTFGQVx1NTNFM1x1RkYxQVx1NjU4N1x1NEVGNlx1NTE5OVx1NTc0Rlx1NjVGNlx1NTQ0QVx1OEI2Nlx1MzAwMiAqL1xuICBsb2c/OiBMb2dTaW5rXG59XG5cbi8qKiBcdTZFMzhcdTY4MDdcdTY1ODdcdTRFRjZcdTUxODVcdTVCQjlcdUZGMUFcdTVFNzNcdTk0RkFcdTc2ODQgY2hhdElkIFx1MjE5MiBDdXJzb3JcdTMwMDIgKi9cbnR5cGUgQ3Vyc29yRmlsZSA9IFJlY29yZDxzdHJpbmcsIHVua25vd24+XG5cbi8qKiBcdTdGM0FcdTUzRTNcdTY1ODdcdTRFRjZcdTUxODVcdTVCQjlcdUZGMUFcdTRFMDBcdTRFMkFcdTY1NzBcdTdFQzRcdTMwMDIgKi9cbmludGVyZmFjZSBHYXBGaWxlIHtcbiAgZ2Fwcz86IHVua25vd25cbn1cblxuLyoqXG4gKiBcdTYyOEFcdTY3MkFcdTc3RTVcdTUwM0NcdTY1MzZcdTdBODRcdTYyMTBcdTY3MDlcdTk2NTBcdTY1NzBcdTVCNTdcdUZGMENcdTk3NUVcdTY1NzBcdTVCNTdcdThGRDRcdTU2REUgbnVsbFx1MzAwMlxuICogQHBhcmFtIHZhbHVlIFx1NTM5Rlx1NTlDQlx1NTAzQ1x1MzAwMlxuICogQHJldHVybnMgXHU2NTcwXHU1QjU3XHU2MjE2IG51bGxcdTMwMDJcbiAqL1xuZnVuY3Rpb24gbnVtYmVyT3JOdWxsKHZhbHVlOiB1bmtub3duKTogbnVtYmVyIHwgbnVsbCB7XG4gIHJldHVybiB0eXBlb2YgdmFsdWUgPT09ICdudW1iZXInICYmIE51bWJlci5pc0Zpbml0ZSh2YWx1ZSkgPyB2YWx1ZSA6IG51bGxcbn1cblxuLyoqXG4gKiBcdTYyOEFcdTY1ODdcdTRFRjZcdTkxQ0NcdTc2ODRcdTRFMDBcdTY4M0NcdTY1MzZcdTdBODRcdTYyMTAgQ3Vyc29yXHVGRjBDXHU1QjU3XHU2QkI1XHU3QzdCXHU1NzhCXHU0RTBEXHU1QkY5XHU0RTAwXHU1RjhCXHU2MzA5XHU5RUQ4XHU4QkE0XHU1MDNDXHUzMDAyXG4gKiBAcGFyYW0gcmF3IFx1NTM5Rlx1NTlDQlx1NTAzQ1x1MzAwMlxuICogQHJldHVybnMgXHU2NTM2XHU3QTg0XHU1NDBFXHU3Njg0XHU2RTM4XHU2ODA3XHUzMDAyXG4gKi9cbmZ1bmN0aW9uIG5vcm1hbGl6ZUN1cnNvcihyYXc6IHVua25vd24pOiBDdXJzb3Ige1xuICBjb25zdCBzcmMgPSAocmF3ICYmIHR5cGVvZiByYXcgPT09ICdvYmplY3QnID8gcmF3IDoge30pIGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+XG4gIHJldHVybiB7XG4gICAgbGFzdE1pZDogdHlwZW9mIHNyYy5sYXN0TWlkID09PSAnc3RyaW5nJyAmJiBzcmMubGFzdE1pZCAhPT0gJycgPyBzcmMubGFzdE1pZCA6IG51bGwsXG4gICAgbGFzdFNlcTogbnVtYmVyT3JOdWxsKHNyYy5sYXN0U2VxKSxcbiAgICBsYXN0QXQ6IG51bWJlck9yTnVsbChzcmMubGFzdEF0KSA/PyAwLFxuICB9XG59XG5cbi8qKlxuICogXHU2MjhBXHU2NTg3XHU0RUY2XHU5MUNDXHU3Njg0XHU0RTAwXHU2NzYxXHU2NTM2XHU3QTg0XHU2MjEwIEdhcFx1RkYwQ1x1N0YzQVx1NTE3M1x1OTUyRVx1NUI1N1x1NkJCNVx1NzY4NFx1NzZGNFx1NjNBNVx1NEUyMlx1NUYwM1x1RkYwOFx1OEZENFx1NTZERSBudWxsXHVGRjA5XHUzMDAyXG4gKiBAcGFyYW0gcmF3IFx1NTM5Rlx1NTlDQlx1NTAzQ1x1MzAwMlxuICogQHJldHVybnMgXHU3RjNBXHU1M0UzXHU2MjE2IG51bGxcdTMwMDJcbiAqL1xuZnVuY3Rpb24gbm9ybWFsaXplR2FwKHJhdzogdW5rbm93bik6IEdhcCB8IG51bGwge1xuICBpZiAoIXJhdyB8fCB0eXBlb2YgcmF3ICE9PSAnb2JqZWN0JykgcmV0dXJuIG51bGxcbiAgY29uc3Qgc3JjID0gcmF3IGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+XG4gIGlmICh0eXBlb2Ygc3JjLmNoYXRJZCAhPT0gJ3N0cmluZycgfHwgc3JjLmNoYXRJZCA9PT0gJycpIHJldHVybiBudWxsXG4gIGlmICh0eXBlb2Ygc3JjLnJlYXNvbiAhPT0gJ3N0cmluZycpIHJldHVybiBudWxsXG4gIGlmICh0eXBlb2Ygc3JjLmF0ICE9PSAnbnVtYmVyJyB8fCAhTnVtYmVyLmlzRmluaXRlKHNyYy5hdCkpIHJldHVybiBudWxsXG4gIGNvbnN0IGJmID0gc3JjLmJmID09PSAnZ3JhbnQnIHx8IHNyYy5iZiA9PT0gJ3Jlc3RhcnQnIHx8IHNyYy5iZiA9PT0gJ3JlY29ubmVjdCcgPyBzcmMuYmYgOiAnZ3JhbnQnXG4gIHJldHVybiB7XG4gICAgY2hhdElkOiBzcmMuY2hhdElkLFxuICAgIGF0OiBzcmMuYXQsXG4gICAgcmVhc29uOiBzcmMucmVhc29uLFxuICAgIGZyb21NaWQ6IHR5cGVvZiBzcmMuZnJvbU1pZCA9PT0gJ3N0cmluZycgPyBzcmMuZnJvbU1pZCA6IG51bGwsXG4gICAgYmYsXG4gIH1cbn1cblxuLyoqXG4gKiBcdTYyNTNcdTVGMDBcdTZFMzhcdTY4MDdcdTVCNThcdTUwQThcdUZGMUFcdTU0MkZcdTUyQThcdTY1RjZcdThGN0RcdTUxNjUgY3Vyc29ycy5qc29uXHVGRjBDXHU1M0Q4XHU2NkY0XHU1MzczXHU2NTc0XHU0RjUzXHU4NDNEXHU3NkQ4XHUzMDAyXG4gKiBAcGFyYW0gb3B0aW9ucyBcdTg5QzEgU3RvcmVPcHRpb25zXHUzMDAyXG4gKiBAcmV0dXJucyBcdTZFMzhcdTY4MDdcdTUxRkFcdTUzRTNcdTMwMDJcbiAqL1xuZXhwb3J0IGZ1bmN0aW9uIG9wZW5DdXJzb3JzKG9wdGlvbnM6IFN0b3JlT3B0aW9ucyk6IEN1cnNvclN0b3JlIHtcbiAgY29uc3QgZmlsZSA9IGpvaW4ob3B0aW9ucy5kYXRhRGlyLCAnY3Vyc29ycy5qc29uJylcbiAgY29uc3QgZmFsbGJhY2s6IEN1cnNvckZpbGUgPSB7fVxuICBjb25zdCByYXcgPSByZWFkSnNvbjxDdXJzb3JGaWxlPihmaWxlLCBmYWxsYmFjaylcbiAgaWYgKHJhdyA9PT0gZmFsbGJhY2sgJiYgZXhpc3RzU3luYyhmaWxlKSkgb3B0aW9ucy5sb2c/Lndhcm4oYGN1cnNvcnMuanNvbiBcdThCRkJcdTUzRDZcdTU5MzFcdThEMjVcdUZGMENcdTVERjJcdTYzMDlcdTdBN0FcdTZFMzhcdTY4MDdcdTU5MDRcdTc0MDZcdUZGMUEke2ZpbGV9YClcblxuICAvKiogXHU1MTg1XHU1QjU4XHU3MEVEXHU2NTcwXHU2MzZFXHVGRjFBd29ya2VyIFx1NkJDRlx1OTg3NVx1OTBGRFx1ODk4MSBnZXRcdUZGMENcdTRFMERcdTc4QjBcdTc4QzFcdTc2RDhcdTMwMDIgKi9cbiAgY29uc3QgdGFibGUgPSBuZXcgTWFwPHN0cmluZywgQ3Vyc29yPigpXG4gIGZvciAoY29uc3QgW2NoYXRJZCwgdmFsdWVdIG9mIE9iamVjdC5lbnRyaWVzKHJhdyA/PyB7fSkpIHRhYmxlLnNldChjaGF0SWQsIG5vcm1hbGl6ZUN1cnNvcih2YWx1ZSkpXG5cbiAgLyoqXG4gICAqIFx1NjI4QVx1NTE4NVx1NUI1OFx1NjU3NFx1NEY1M1x1NTE5OVx1NjIxMCBjdXJzb3JzLmpzb25cdUZGMDhcdTUzOUZcdTVCNTBcdTUxOTlcdUZGMDlcdTMwMDJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXG4gICAqL1xuICBmdW5jdGlvbiBwZXJzaXN0KCk6IHZvaWQge1xuICAgIGNvbnN0IG91dDogUmVjb3JkPHN0cmluZywgQ3Vyc29yPiA9IHt9XG4gICAgZm9yIChjb25zdCBbY2hhdElkLCBjdXJzb3JdIG9mIHRhYmxlKSBvdXRbY2hhdElkXSA9IGN1cnNvclxuICAgIHdyaXRlSnNvbihmaWxlLCBvdXQpXG4gIH1cblxuICByZXR1cm4ge1xuICAgIGdldChjaGF0SWQ6IHN0cmluZyk6IEN1cnNvciB8IG51bGwge1xuICAgICAgcmV0dXJuIHRhYmxlLmdldChjaGF0SWQpID8/IG51bGxcbiAgICB9LFxuXG4gICAgc2V0KGNoYXRJZDogc3RyaW5nLCBjdXJzb3I6IEN1cnNvcik6IHZvaWQge1xuICAgICAgdGFibGUuc2V0KGNoYXRJZCwgbm9ybWFsaXplQ3Vyc29yKGN1cnNvcikpXG4gICAgICBwZXJzaXN0KClcbiAgICB9LFxuXG4gICAgcmVtb3ZlKGNoYXRJZDogc3RyaW5nKTogYm9vbGVhbiB7XG4gICAgICBpZiAoIXRhYmxlLmRlbGV0ZShjaGF0SWQpKSByZXR1cm4gZmFsc2VcbiAgICAgIHBlcnNpc3QoKVxuICAgICAgcmV0dXJuIHRydWVcbiAgICB9LFxuXG4gICAgbGlzdCgpOiBBcnJheTx7IGNoYXRJZDogc3RyaW5nIH0gJiBDdXJzb3I+IHtcbiAgICAgIHJldHVybiBbLi4udGFibGUuZW50cmllcygpXS5tYXAoKFtjaGF0SWQsIGN1cnNvcl0pID0+ICh7IGNoYXRJZCwgLi4uY3Vyc29yIH0pKS5zb3J0KChhLCBiKSA9PiBiLmxhc3RBdCAtIGEubGFzdEF0KVxuICAgIH0sXG4gIH1cbn1cblxuLyoqXG4gKiBcdTYyNTNcdTVGMDBcdTdGM0FcdTUzRTNcdTVCNThcdTUwQThcdUZGMUFcdTU0MkZcdTUyQThcdTY1RjZcdThGN0RcdTUxNjUgZ2Fwcy5qc29uXHVGRjBDXHU4RkZEXHU1MkEwXHU1MzczXHU2NTc0XHU0RjUzXHU4NDNEXHU3NkQ4XHUzMDAyXG4gKiBAcGFyYW0gb3B0aW9ucyBcdTg5QzEgU3RvcmVPcHRpb25zXHUzMDAyXG4gKiBAcmV0dXJucyBcdTdGM0FcdTUzRTNcdTUxRkFcdTUzRTNcdTMwMDJcbiAqL1xuZXhwb3J0IGZ1bmN0aW9uIG9wZW5HYXBzKG9wdGlvbnM6IFN0b3JlT3B0aW9ucyk6IEdhcFN0b3JlIHtcbiAgY29uc3QgZmlsZSA9IGpvaW4ob3B0aW9ucy5kYXRhRGlyLCAnZ2Fwcy5qc29uJylcbiAgY29uc3QgZmFsbGJhY2s6IEdhcEZpbGUgPSB7IGdhcHM6IFtdIH1cbiAgY29uc3QgcmF3ID0gcmVhZEpzb248R2FwRmlsZT4oZmlsZSwgZmFsbGJhY2spXG4gIGlmIChyYXcgPT09IGZhbGxiYWNrICYmIGV4aXN0c1N5bmMoZmlsZSkpIG9wdGlvbnMubG9nPy53YXJuKGBnYXBzLmpzb24gXHU4QkZCXHU1M0Q2XHU1OTMxXHU4RDI1XHVGRjBDXHU1REYyXHU2MzA5XHU3QTdBXHU3RjNBXHU1M0UzXHU1OTA0XHU3NDA2XHVGRjFBJHtmaWxlfWApXG5cbiAgLyoqIFx1NTE4NVx1NUI1OFx1OTFDQ1x1NzY4NFx1N0YzQVx1NTNFM1x1NTIxN1x1ODg2OFx1RkYwOFx1NjMwOVx1OEZGRFx1NTJBMFx1OTg3QVx1NUU4Rlx1RkYwOVx1MzAwMiAqL1xuICBjb25zdCBpdGVtczogR2FwW10gPSBbXVxuICBpZiAoQXJyYXkuaXNBcnJheShyYXc/LmdhcHMpKSB7XG4gICAgZm9yIChjb25zdCB2YWx1ZSBvZiByYXcuZ2Fwcykge1xuICAgICAgY29uc3QgZ2FwID0gbm9ybWFsaXplR2FwKHZhbHVlKVxuICAgICAgaWYgKGdhcCkgaXRlbXMucHVzaChnYXApXG4gICAgfVxuICB9XG5cbiAgLyoqXG4gICAqIFx1NjI4QVx1NTE4NVx1NUI1OFx1NjU3NFx1NEY1M1x1NTE5OVx1NjIxMCBnYXBzLmpzb25cdUZGMDhcdTUzOUZcdTVCNTBcdTUxOTlcdUZGMDlcdTMwMDJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXG4gICAqL1xuICBmdW5jdGlvbiBwZXJzaXN0KCk6IHZvaWQge1xuICAgIHdyaXRlSnNvbihmaWxlLCB7IGdhcHM6IGl0ZW1zIH0pXG4gIH1cblxuICByZXR1cm4ge1xuICAgIHJlY29yZChnYXA6IEdhcCk6IHZvaWQge1xuICAgICAgY29uc3Qgbm9ybWFsaXplZCA9IG5vcm1hbGl6ZUdhcChnYXApXG4gICAgICBpZiAobm9ybWFsaXplZCA9PT0gbnVsbCkgcmV0dXJuXG4gICAgICBpdGVtcy5wdXNoKG5vcm1hbGl6ZWQpXG4gICAgICBwZXJzaXN0KClcbiAgICB9LFxuXG4gICAgY2xlYXIoY2hhdElkOiBzdHJpbmcpOiBudW1iZXIge1xuICAgICAgbGV0IHJlbW92ZWQgPSAwXG4gICAgICBmb3IgKGxldCBpID0gaXRlbXMubGVuZ3RoIC0gMTsgaSA+PSAwOyBpIC09IDEpIHtcbiAgICAgICAgaWYgKGl0ZW1zW2ldPy5jaGF0SWQgIT09IGNoYXRJZCkgY29udGludWVcbiAgICAgICAgaXRlbXMuc3BsaWNlKGksIDEpXG4gICAgICAgIHJlbW92ZWQgKz0gMVxuICAgICAgfVxuICAgICAgaWYgKHJlbW92ZWQgPiAwKSBwZXJzaXN0KClcbiAgICAgIHJldHVybiByZW1vdmVkXG4gICAgfSxcblxuICAgIGxpc3QoY2hhdElkPzogc3RyaW5nKTogR2FwW10ge1xuICAgICAgY29uc3Qgb3V0ID0gY2hhdElkID09PSB1bmRlZmluZWQgPyBbLi4uaXRlbXNdIDogaXRlbXMuZmlsdGVyKChnYXApID0+IGdhcC5jaGF0SWQgPT09IGNoYXRJZClcbiAgICAgIHJldHVybiBvdXQuc29ydCgoYSwgYikgPT4gYS5hdCAtIGIuYXQpXG4gICAgfSxcbiAgfVxufVxuIiwgIi8vIEx1bWEgXHUwMEI3IGZlZWQgXHU1QjU4XHU1MEE4XHVGRjFBXHU2Mzg4XHU2NzQzXHU0RjFBXHU4QkREXHU3Njg0XHU1MTY4XHU5MUNGXHU0RThCXHU0RUY2XHVGRjBDXHU2MzA5XHU1OTI5XHU1MjA2XHU3MjQ3IGFwcGVuZC1vbmx5XHVGRjA4XHU2NzJDXHU1QzQyXHU0RTBEXHU0RjlEXHU4RDU2IERTSCAvIE9uZUJvdFx1RkYwOVxuLy9cbi8vIFx1OEJCRVx1OEJBMVx1ODlDMVx1MzAwQVFRIFx1NkQ4OFx1NjA2Rlx1NjNBNVx1NjUzNlx1NEUwRVx1NUI1OFx1NTBBOFx1NjczQVx1NTIzNlx1MzAwQlx1MDBBN1x1NEUwOVx1RkYxQVxuLy8gICAtIFx1NEUwMFx1ODg0Q1x1NEUwMFx1Njc2MSBKU09OXHVGRjBDXHU4NDNEXHU1NzI4IDxkYXRhRGlyPi9mZWVkL1lZWVktTU0tREQuanNvbmxcdUZGMENcdTYzMDlcdTUxOTlcdTUxNjVcdTY1RjZcdTUyM0JcdTUyMDZcdTcyNDdcdUZGMUJcbi8vICAgLSBcdTg0M0RcdTc2RDhcdTk4N0FcdTVFOEZcdTY2MkZcdTUyMzBcdThGQkVcdTk4N0FcdTVFOEZcdUZGMENcdThCRkJcdTUzRDZcdTdBRUZcdTRFMDBcdTVGOEJcdTYzMDkgYXQgXHU2MzkyXHU1RThGXHVGRjA4XHU1NkRFXHU4ODY1XHU0RjFBXHU2M0QyXHU1MTY1XHU2NkY0XHU2NUU5XHU3Njg0XHU2RDg4XHU2MDZGXHVGRjA5XHVGRjFCXG4vLyAgIC0gXHU1RTQyXHU3QjQ5IGtleSA9IGNoYXRJZCArICcjJyArIChtaWQgfHwgc2VxIHx8IHNoYTEoYXR8dWlkfHRleHQpKVx1RkYwQ1x1NTZERVx1ODg2NVx1NEUwRVx1NUI5RVx1NjVGNlx1NkQ0MVx1NUZDNVx1NzEzNlx1OTFDRFx1NTNFMFx1RkYxQlxuLy8gICAtIFx1NTE4NVx1NUI1OFx1N0YxM1x1NTFCMlx1NjI3OVx1OTFDRlx1NTE5OVx1RkYwODIwMG1zIFx1NjIxNiA1MCBcdTY3NjFcdUZGMDlcdUZGMENmbHVzaCBcdThEMjNcdTRFRkJcdTRFQTRcdTdFRDlcdTVCQkZcdTRFM0JcdTc1MUZcdTU0N0RcdTU0NjhcdTY3MUZcdUZGMENcdTRFMERcdTYzMDIgcHJvY2Vzcy5vbignZXhpdCcpXHVGRjFCXG4vLyAgIC0gXHU1NDJGXHU1MkE4XHU2NUY2XHU3RUQ5XHUzMDBDXHU2Q0ExXHU2NzA5XHU2MzYyXHU4ODRDXHU3RUQzXHU1QzNFXHUzMDBEXHU3Njg0XHU1MjA2XHU3MjQ3XHU4ODY1XHU0RTAwXHU0RTJBICdcXG4nXHVGRjBDXHU5MDdGXHU1MTREXHU1RDI5XHU2RTgzXHU3NTU5XHU0RTBCXHU3Njg0XHU1MzRBXHU4ODRDXHU1NDFFXHU2Mzg5XHU5MUNEXHU1NDJGXHU1NDBFXHU3Njg0XHU3QjJDXHU0RTAwXHU2NzYxXHU4QkIwXHU1RjU1XHVGRjFCXG4vLyAgIC0gXHU1MzU1XHU4RkRCXHU3QTBCXHU1MTk5XHU1MDQ3XHU4QkJFXHVGRjFBXHU1OTFBXHU1QjlFXHU0RjhCXHU0RjFBXHU2NDlFXHU1RTQyXHU3QjQ5XHU3RDIyXHU1RjE1XHVGRjBDXHU2NzJDXHU1QzQyXHU0RTBEXHU1MDVBXHU1MjA2XHU1RTAzXHU1RjBGXHUzMDAyXG5cbmltcG9ydCB7IGNyZWF0ZUhhc2ggfSBmcm9tICdub2RlOmNyeXB0bydcbmltcG9ydCB7XG4gIGNsb3NlU3luYyxcbiAgbWtkaXJTeW5jLFxuICBvcGVuU3luYyxcbiAgcmVhZEZpbGVTeW5jLFxuICByZWFkZGlyU3luYyxcbiAgcmVhZFN5bmMsXG4gIHJlbmFtZVN5bmMsXG4gIHN0YXRTeW5jLFxuICB1bmxpbmtTeW5jLFxuICB3cml0ZUZpbGVTeW5jLFxuICB3cml0ZVN5bmMsXG59IGZyb20gJ25vZGU6ZnMnXG5pbXBvcnQgeyBhcHBlbmRGaWxlIH0gZnJvbSAnbm9kZTpmcy9wcm9taXNlcydcbmltcG9ydCB7IGpvaW4gfSBmcm9tICdub2RlOnBhdGgnXG5cbmltcG9ydCB0eXBlIHsgTG9nU2luayB9IGZyb20gJy4uL2NvcmUvbG9nZ2VyLmpzJ1xuaW1wb3J0IHR5cGUgeyBGZWVkUmVjb3JkIH0gZnJvbSAnLi90eXBlcy5qcydcblxuLyoqIFx1NjVFNVx1NTIwNlx1NzI0N1x1NjU4N1x1NEVGNlx1NTQwRFx1RkYxQWZlZWQvWVlZWS1NTS1ERC5qc29ubFx1MzAwMiAqL1xuY29uc3QgU0hBUkRfUEFUVEVSTiA9IC9eXFxkezR9LVxcZHsyfS1cXGR7Mn1cXC5qc29ubCQvXG5cbi8qKiBcdTU0MkZcdTUyQThcdTY1RjZcdTkxQ0RcdTVFRkFcdTVFNDJcdTdCNDlcdTdEMjJcdTVGMTVcdTU2REVcdTY1M0VcdTc2ODRcdTY3MDBcdThGRDFcdTU5MjlcdTY1NzBcdTMwMDIgKi9cbmNvbnN0IElOREVYX0RBWVMgPSAyXG5cbi8qKiBcdThCRkJcdTUzRDZcdTY1RjZcdTdCNUJcdTkwMDlcdTc1MjhcdTc2ODRcdTRFMDBcdTdFQzRcdTY3NjFcdTRFRjZcdUZGMDhcdTUxNjhcdTkwRThcdTUzRUZcdTkwMDlcdUZGMENcdTkwRkRcdTdFRDlcdTVDMzFcdTY2MkZcdTRFQTRcdTk2QzZcdUZGMDlcdTMwMDIgKi9cbmV4cG9ydCBpbnRlcmZhY2UgUmVhZE9wdGlvbnMge1xuICAvKiogXHU4RDc3XHU1OUNCXHU0RThCXHU0RUY2XHU2NUY2XHU5NUY0XHVGRjA4XHU1NDJCXHVGRjA5XHUzMDAyICovXG4gIGZyb21BdD86IG51bWJlclxuICAvKiogXHU3RUQzXHU2NzVGXHU0RThCXHU0RUY2XHU2NUY2XHU5NUY0XHVGRjA4XHU1NDJCXHVGRjA5XHUzMDAyICovXG4gIHRvQXQ/OiBudW1iZXJcbiAgLyoqIFx1NTNFQVx1NTNENlx1NjMwOSBhdCBcdTUzNDdcdTVFOEZcdTU0MEVcdTc2ODRcdTY3MDBcdTU0MEUgbGltaXQgXHU2NzYxXHVGRjA4XHU1MzczXHUzMDBDXHU2NzAwXHU4RkQxIE4gXHU2NzYxXHUzMDBEXHVGRjA5XHUzMDAyICovXG4gIGxpbWl0PzogbnVtYmVyXG59XG5cbi8qKiBmZWVkIFx1NTFGQVx1NTNFM1x1RkYxQVx1NTE5OVx1NTE2NVx1MzAwMVx1OEJGQlx1NTNENlx1MzAwMVx1NjRBNFx1NTZERVx1NTg5M1x1Nzg5MVx1MzAwMVx1NTIzN1x1NzZEOFx1MzAwMiAqL1xuZXhwb3J0IGludGVyZmFjZSBGZWVkIHtcbiAgLyoqIFx1NUI5RVx1NjVGNlx1OERFRlx1NUY4NFx1RkYxQVx1NTNCQlx1OTFDRFx1NTQwRVx1OEZEQlx1N0YxM1x1NTFCMlx1RkYwQ1x1OEZENFx1NTZERVx1NjVCMFx1NTg5RVx1Njc2MVx1NjU3MFx1RkYwOFx1NUU0Mlx1N0I0OVx1NTQ3RFx1NEUyRFx1NEUwRFx1OEJBMVx1RkYwOVx1MzAwMiAqL1xuICBhcHBlbmQocmVjczogRmVlZFJlY29yZFtdKTogbnVtYmVyXG4gIC8qKiBcdTU2REVcdTg4NjVcdThERUZcdTVGODRcdUZGMUFcdTU0MENcdTRFMEFcdUZGMENcdThCRURcdTRFNDlcdTRFMEFcdTVGM0FcdThDMDNcdTMwMENcdTVERjJcdTdFQ0ZcdTY3MDlcdTVDMzFcdThERjNcdThGQzdcdTMwMERcdTMwMDIgKi9cbiAgYXBwZW5kSWZBYnNlbnQocmVjczogRmVlZFJlY29yZFtdKTogbnVtYmVyXG4gIC8qKiBcdTYzMDlcdTRGMUFcdThCRERcdThCRkJcdTUzRDZcdUZGMUFcdTUzRUFcdTYzMDkgY2hhdElkIFx1OEZDN1x1NkVFNFx1RkYwQ1x1OEY5M1x1NTFGQVx1NEUwMFx1NUY4Qlx1NjMwOSBhdCBcdTUzNDdcdTVFOEZcdTMwMDIgKi9cbiAgcmVhZChjaGF0SWQ6IHN0cmluZywgb3B0cz86IFJlYWRPcHRpb25zKTogRmVlZFJlY29yZFtdXG4gIC8qKiBcdTY0QTRcdTU2REVcdTU4OTNcdTc4OTFcdUZGMUFcdTYyOEFcdThCRTVcdTRGMUFcdThCRERcdThCRTUgbWlkIFx1NzY4NFx1ODg0Q1x1NjUzOVx1NjIxMCByZWNhbGxlZDp0cnVlXHVGRjBDXHU1MzlGXHU2NTg3XHU0RkREXHU3NTU5XHVGRjFCXHU2MjdFXHU0RTBEXHU1MjMwXHU4RkQ0XHU1NkRFIGZhbHNlXHUzMDAyICovXG4gIG1hcmtSZWNhbGxlZChjaGF0SWQ6IHN0cmluZywgbWlkOiBzdHJpbmcpOiBib29sZWFuXG4gIC8qKiBcdTYzMDlcdTRGMUFcdThCRERcdTZFMDVcdTk2NjRcdUZGMUFcdTkxQ0RcdTUxOTlcdTY1RTVcdTUyMDZcdTcyNDdcdTUyNTRcdTk2NjRcdThCRTVcdTRGMUFcdThCRERcdTc2ODRcdTg4NENcdUZGMDhcdTUxNDhcdTUxOTlcdTRFMzRcdTY1RjZcdTY1ODdcdTRFRjZcdTUxOERcdTY1MzlcdTU0MERcdUZGMDlcdUZGMENcdThGRDRcdTU2REVcdTUyMjBcdTk2NjRcdTY3NjFcdTY1NzBcdTMwMDIgKi9cbiAgcmVtb3ZlQ2hhdChjaGF0SWQ6IHN0cmluZyk6IFByb21pc2U8bnVtYmVyPlxuICAvKiogXHU2MjhBXHU3RjEzXHU1MUIyXHU1MTY4XHU5MEU4XHU4NDNEXHU3NkQ4XHVGRjA4XHU1RTc2XHU1M0QxXHU4QzAzXHU3NTI4XHU4MUVBXHU1MkE4XHU2MzkyXHU5NjFGXHVGRjBDXHU3QjQ5XHU3Njg0XHU2NjJGXHU5NjFGXHU1MjE3XHU1QzNFXHVGRjA5XHUzMDAyICovXG4gIGZsdXNoKCk6IFByb21pc2U8dm9pZD5cbiAgLyoqIFx1OEZEMFx1ODg0Q1x1NjVGNlx1NEY1M1x1NjhDMFx1NjU3MFx1NUI1N1x1RkYxQVx1OEJGQlx1NTNENlx1OTA0N1x1NTIzMFx1NzY4NFx1NTc0Rlx1ODg0Q1x1NjU3MFx1MzAwMVx1NjcyQVx1ODQzRFx1NzZEOFx1Njc2MVx1NjU3MFx1MzAwMVx1NjVFNVx1NTIwNlx1NzI0N1x1NEUyQVx1NjU3MFx1MzAwMiAqL1xuICBzdGF0cygpOiB7IGJhZExpbmVzOiBudW1iZXI7IGJ1ZmZlcmVkOiBudW1iZXI7IGZpbGVzOiBudW1iZXIgfVxuICAvKiogXHU1MDVDXHU1QjlBXHU2NUY2XHU1NjY4XHU1RTc2XHU1RjNBXHU1MjM2IGZsdXNoXHVGRjBDXHU0RTRCXHU1NDBFXHU0RTBEXHU1MThEXHU1MTk5XHU3NkQ4XHUzMDAyICovXG4gIGNsb3NlKCk6IFByb21pc2U8dm9pZD5cbn1cblxuLyoqIFx1NjI1M1x1NUYwMCBmZWVkIFx1OTcwMFx1ODk4MVx1NzY4NFx1NEY5RFx1OEQ1Nlx1MzAwMiAqL1xuZXhwb3J0IGludGVyZmFjZSBPcGVuRmVlZE9wdGlvbnMge1xuICAvKiogXHU2M0QyXHU0RUY2XHU2NTcwXHU2MzZFXHU2ODM5XHU3NkVFXHU1RjU1XHVGRjFCXHU2NUU1XHU1MjA2XHU3MjQ3XHU1QjlFXHU5NjQ1XHU4NDNEXHU1NzI4IDxkYXRhRGlyPi9mZWVkLyBcdTRFMEJcdTMwMDIgKi9cbiAgZGF0YURpcjogc3RyaW5nXG4gIC8qKiBcdTUzRDZcdTVGNTNcdTUyNERcdTY1RjZcdTUyM0JcdUZGMENcdTlFRDhcdThCQTQgRGF0ZS5ub3dcdUZGMUJcdTZENEJcdThCRDVcdTZDRThcdTUxNjVcdTUwNDdcdTY1RjZcdTk0OUZcdUZGMDhcdTUyMDZcdTcyNDdcdTY1RTVcdTY3MUZcdTMwMDFcdTRGRERcdTc1NTlcdTY3MUZcdTkwRkRcdTk3NjBcdTVCODNcdUZGMDlcdTMwMDIgKi9cbiAgbm93PzogKCkgPT4gbnVtYmVyXG4gIC8qKiBcdTVCOUFcdTY1RjZcdTUyMzdcdTc2RDhcdTk1RjRcdTk2OTRcdUZGMDhtc1x1RkYwOVx1RkYwQ1x1OUVEOFx1OEJBNCAyMDBcdTMwMDIgKi9cbiAgZmx1c2hJbnRlcnZhbE1zPzogbnVtYmVyXG4gIC8qKiBcdTdGMTNcdTUxQjJcdTUyMzBcdTU5MUFcdTVDMTFcdTY3NjFcdTdBQ0JcdTUzNzNcdTUyMzdcdTc2RDhcdUZGMENcdTlFRDhcdThCQTQgNTBcdTMwMDIgKi9cbiAgZmx1c2hUaHJlc2hvbGQ/OiBudW1iZXJcbiAgLyoqIFx1NjVFNVx1NTIwNlx1NzI0N1x1NEZERFx1NzU1OVx1NTkyOVx1NjU3MFx1RkYwQ1x1OUVEOFx1OEJBNCAzMFx1RkYxQlx1OEQ4NVx1NjcxRlx1NTcyOFx1NTQyRlx1NTJBOFx1NTQ4Q1x1OERFOFx1NTkyOVx1NjVGNlx1NTIyMFx1OTY2NFx1MzAwMiAqL1xuICByZXRlbnRpb25EYXlzPzogbnVtYmVyXG4gIC8qKiBcdTY1RTVcdTVGRDdcdTUxRkFcdTUzRTNcdUZGMUFcdTUyMzdcdTc2RDhcdTU5MzFcdThEMjVcdTMwMDFcdTZFMDVcdTc0MDZcdTU5MzFcdThEMjVcdTY1RjZcdTU0NEFcdThCNjZcdTMwMDIgKi9cbiAgbG9nPzogTG9nU2lua1xufVxuXG4vKiogXHU3RjEzXHU1MUIyXHU5MUNDXHU3Njg0XHU0RTAwXHU2NzYxXHVGRjFBXHU1RTI2XHU0RTBBXHU1MTk5XHU1MTY1XHU1RjUzXHU1OTI5XHVGRjBDXHU0RkREXHU4QkMxXHU4REU4XHU1OTI5IGZsdXNoIFx1NEVDRFx1ODBGRFx1NTIwNlx1NTIzMFx1NkI2M1x1Nzg2RVx1NTIwNlx1NzI0N1x1MzAwMiAqL1xuaW50ZXJmYWNlIFBlbmRpbmcge1xuICByZWM6IEZlZWRSZWNvcmRcbiAgZGF5OiBzdHJpbmdcbn1cblxuLyoqXG4gKiBcdTVFNDJcdTdCNDlcdTk1MkVcdUZGMUFjaGF0SWQgKyAnIycgKyAobWlkIHx8IHNlcSB8fCBzaGExKGF0fHVpZHx0ZXh0KSlcdTMwMDJcbiAqIFx1NEUwOVx1N0VBN1x1NTZERVx1OTAwMFx1NEZERFx1OEJDMVx1MzAwQ21pZCBcdTdGM0FcdTU5MzFcdTkwMDAgc2VxXHVGRjBDXHU0RTI0XHU4MDA1XHU5MEZEXHU3RjNBXHU1OTMxXHU5MDAwXHU1MTg1XHU1QkI5XHU1NEM4XHU1RTBDXHUzMDBEXHUzMDAyXG4gKiBAcGFyYW0gcmVjIGZlZWQgXHU4QkIwXHU1RjU1XHUzMDAyXG4gKiBAcmV0dXJucyBcdTVFNDJcdTdCNDlcdTk1MkVcdTMwMDJcbiAqL1xuZXhwb3J0IGZ1bmN0aW9uIGlkZW1wb3RlbmN5S2V5KHJlYzogRmVlZFJlY29yZCk6IHN0cmluZyB7XG4gIGNvbnN0IGlkID1cbiAgICByZWMubWlkIHx8XG4gICAgKHJlYy5zZXEgIT09IG51bGwgPyBTdHJpbmcocmVjLnNlcSkgOiBjcmVhdGVIYXNoKCdzaGExJykudXBkYXRlKGAke3JlYy5hdH18JHtyZWMudWlkfXwke3JlYy50ZXh0fWApLmRpZ2VzdCgnaGV4JykpXG4gIHJldHVybiBgJHtyZWMuY2hhdElkfSMke2lkfWBcbn1cblxuLyoqXG4gKiBcdTYyOEFcdTZCRUJcdTc5RDJcdTY1RjZcdTk1RjRcdTYyMzNcdTY4M0NcdTVGMEZcdTUzMTZcdTYyMTBcdTY3MkNcdTU3MzBcdTY1RTVcdTY3MUZcdUZGMDh5eXl5LU1NLWRkXHVGRjA5XHVGRjBDXHU1MjA2XHU3MjQ3XHU2NTg3XHU0RUY2XHU1NDBEXHU3NTI4XHUzMDAyXG4gKiBAcGFyYW0gdHMgXHU2QkVCXHU3OUQyXHU2NUY2XHU5NUY0XHU2MjMzXHUzMDAyXG4gKiBAcmV0dXJucyBcdTY3MkNcdTU3MzBcdTY1RTVcdTY3MUZcdTVCNTdcdTdCMjZcdTRFMzJcdTMwMDJcbiAqL1xuZnVuY3Rpb24gZGF5S2V5KHRzOiBudW1iZXIpOiBzdHJpbmcge1xuICBjb25zdCBkID0gbmV3IERhdGUodHMpXG4gIGNvbnN0IHBhZCA9IChuOiBudW1iZXIpOiBzdHJpbmcgPT4gU3RyaW5nKG4pLnBhZFN0YXJ0KDIsICcwJylcbiAgcmV0dXJuIGAke2QuZ2V0RnVsbFllYXIoKX0tJHtwYWQoZC5nZXRNb250aCgpICsgMSl9LSR7cGFkKGQuZ2V0RGF0ZSgpKX1gXG59XG5cbi8qKlxuICogXHU4OUUzXHU2NzkwXHU0RTAwXHU4ODRDIEpTT05MXHVGRjFCXHU3QTdBXHU4ODRDXHU4RkQ0XHU1NkRFIG51bGwgXHU0RTE0XHU0RTBEXHU3Qjk3XHU1NzRGXHU4ODRDXHVGRjBDXHU3RUQzXHU2Nzg0XHU0RTBEXHU1QkY5XHU4RkQ0XHU1NkRFIG51bGwgXHU0RTE0XHU3Qjk3XHU1NzRGXHU4ODRDXHUzMDAyXG4gKiBAcGFyYW0gbGluZSBcdTRFMDBcdTg4NENcdTUzOUZcdTY1ODdcdTMwMDJcbiAqIEByZXR1cm5zIFx1OEJCMFx1NUY1NVx1NjIxNiBudWxsXHUzMDAyXG4gKi9cbmZ1bmN0aW9uIHBhcnNlTGluZShsaW5lOiBzdHJpbmcpOiBGZWVkUmVjb3JkIHwgbnVsbCB7XG4gIGlmIChsaW5lLnRyaW0oKSA9PT0gJycpIHJldHVybiBudWxsXG4gIHRyeSB7XG4gICAgY29uc3QgdmFsdWUgPSBKU09OLnBhcnNlKGxpbmUpIGFzIEZlZWRSZWNvcmRcbiAgICBpZiAodmFsdWUgJiYgdHlwZW9mIHZhbHVlLmNoYXRJZCA9PT0gJ3N0cmluZycgJiYgdHlwZW9mIHZhbHVlLmF0ID09PSAnbnVtYmVyJykgcmV0dXJuIHZhbHVlXG4gIH0gY2F0Y2gge1xuICAgIC8vIFx1NTM0QVx1ODg0Q1x1NTE5OVx1NTE2NVx1NjYyRlx1NUQyOVx1NkU4M1x1NTQwRVx1NzY4NFx1NkI2M1x1NUUzOFx1NzNCMFx1OEM2MVx1RkYwQ1x1NEVBNFx1N0VEOVx1OEMwM1x1NzUyOFx1NjVCOVx1OEJBMVx1NjU3MFxuICB9XG4gIHJldHVybiBudWxsXG59XG5cbi8qKlxuICogXHU2MjUzXHU1RjAwIGZlZWRcdUZGMUFcdTc4NkVcdTRGRERcdTc2RUVcdTVGNTVcdTVCNThcdTU3MjhcdTMwMDFcdTZFMDVcdTc0MDZcdThEODVcdTY3MUZcdTUyMDZcdTcyNDdcdTMwMDFcdTkxQ0RcdTY1M0VcdTY3MDBcdThGRDFcdTRFMjRcdTU5MjlcdTkxQ0RcdTVFRkFcdTVFNDJcdTdCNDlcdTdEMjJcdTVGMTVcdTMwMDJcbiAqIEBwYXJhbSBvcHRpb25zIFx1ODlDMSBPcGVuRmVlZE9wdGlvbnNcdTMwMDJcbiAqIEByZXR1cm5zIGZlZWQgXHU1MUZBXHU1M0UzXHUzMDAyXG4gKi9cbmV4cG9ydCBmdW5jdGlvbiBvcGVuRmVlZChvcHRpb25zOiBPcGVuRmVlZE9wdGlvbnMpOiBGZWVkIHtcbiAgY29uc3Qgbm93ID0gb3B0aW9ucy5ub3cgPz8gRGF0ZS5ub3dcbiAgY29uc3QgZmx1c2hJbnRlcnZhbE1zID0gb3B0aW9ucy5mbHVzaEludGVydmFsTXMgPz8gMjAwXG4gIGNvbnN0IGZsdXNoVGhyZXNob2xkID0gb3B0aW9ucy5mbHVzaFRocmVzaG9sZCA/PyA1MFxuICBjb25zdCByZXRlbnRpb25EYXlzID0gTWF0aC5tYXgoMSwgb3B0aW9ucy5yZXRlbnRpb25EYXlzID8/IDMwKVxuICBjb25zdCBsb2cgPSBvcHRpb25zLmxvZ1xuICBjb25zdCBmZWVkRGlyID0gam9pbihvcHRpb25zLmRhdGFEaXIsICdmZWVkJylcbiAgbWtkaXJTeW5jKGZlZWREaXIsIHsgcmVjdXJzaXZlOiB0cnVlIH0pXG5cbiAgLyoqIFx1NUU0Mlx1N0I0OVx1N0QyMlx1NUYxNVx1RkYxQVx1NTNFQVx1NEZERFx1NzU1OVx1NjcwMFx1OEZEMVx1NEUyNFx1NTkyOVx1NzY4NCBrZXlcdUZGMENcdTU0MkZcdTUyQThcdTY1RjZcdTkxQ0RcdTY1M0VcdTkxQ0RcdTVFRkFcdTMwMDIgKi9cbiAgY29uc3QgaW5kZXggPSBuZXcgU2V0PHN0cmluZz4oKVxuICAvKiogXHU1Rjg1XHU1MTk5XHU3RjEzXHU1MUIyXHUzMDAyICovXG4gIGNvbnN0IGJ1ZmZlcjogUGVuZGluZ1tdID0gW11cbiAgLyoqIFx1NkI2M1x1NTcyOFx1NTE5OVx1NTE2NVx1NzhDMVx1NzZEOFx1NzY4NFx1NEUwMFx1NjI3OVx1RkYwOFx1OEJGQlx1NTNENlx1NjVGNlx1ODk4MVx1NTQwOFx1NUU3Nlx1RkYwQ1x1OTA3Rlx1NTE0RFx1NTIxQSBmbHVzaCBcdTVDMzFcdTMwMENcdTZEODhcdTU5MzFcdTMwMERcdUZGMDlcdTMwMDIgKi9cbiAgY29uc3QgaW5mbGlnaHQ6IEZlZWRSZWNvcmRbXSA9IFtdXG4gIC8qKiBcdThCRkJcdTUzRDZcdTY1RjZcdTkwNDdcdTUyMzBcdTc2ODRcdTU3NEZcdTg4NENcdUZGMDhmaWxlI2xpbmUgXHU1M0JCXHU5MUNEXHVGRjBDXHU5MUNEXHU1OTBEIHJlYWQgXHU0RTBEXHU5MUNEXHU1OTBEXHU4QkExXHU2NTcwXHVGRjA5XHUzMDAyICovXG4gIGNvbnN0IGJhZEtleXMgPSBuZXcgU2V0PHN0cmluZz4oKVxuICAvKiogXHU1MTk5XHU1MTY1XHU5MDE0XHU0RTJEXHU4OEFCXHU2NEE0XHU1NkRFXHU3Njg0XHU4QkIwXHU1RjU1XHVGRjBDXHU3QjQ5XHU4RkQ5XHU2Mjc5XHU1MTk5XHU1QjhDXHU1MThEXHU4ODY1XHU1ODkzXHU3ODkxXHUzMDAyICovXG4gIGNvbnN0IHBlbmRpbmdSZWNhbGwgPSBuZXcgTWFwPHN0cmluZywgeyBjaGF0SWQ6IHN0cmluZzsgbWlkOiBzdHJpbmcgfT4oKVxuICAvKiogXHU1MTk5XHU3NkQ4XHU5NjFGXHU1MjE3XHVGRjFBXHU2MjQwXHU2NzA5XHU2Mjc5XHU2QjIxXHU0RTMyXHU4ODRDXHU2MjY3XHU4ODRDXHVGRjBDXHU0RkREXHU4QkMxXHU4NDNEXHU3NkQ4XHU5ODdBXHU1RThGXHUzMDAyICovXG4gIGxldCB3cml0aW5nOiBQcm9taXNlPHZvaWQ+ID0gUHJvbWlzZS5yZXNvbHZlKClcbiAgLyoqIFx1NUI5QVx1NjVGNlx1NTIzN1x1NzZEOFx1NTNFNVx1NjdDNFx1MzAwMiAqL1xuICBsZXQgdGltZXI6IFJldHVyblR5cGU8dHlwZW9mIHNldFRpbWVvdXQ+IHwgbnVsbCA9IG51bGxcbiAgbGV0IGNsb3NlZCA9IGZhbHNlXG5cbiAgLyoqXG4gICAqIFx1NTIxN1x1NTFGQVx1NUY1M1x1NTI0RFx1NjI0MFx1NjcwOVx1NjVFNVx1NTIwNlx1NzI0N1x1NjU4N1x1NEVGNlx1NTQwRFx1RkYwOFx1NTM0N1x1NUU4RiA9IFx1NjVGNlx1OTVGNFx1NTM0N1x1NUU4Rlx1RkYwOVx1MzAwMlxuICAgKiBAcmV0dXJucyBcdTY1ODdcdTRFRjZcdTU0MERcdTY1NzBcdTdFQzRcdTMwMDJcbiAgICovXG4gIGZ1bmN0aW9uIHNoYXJkTmFtZXMoKTogc3RyaW5nW10ge1xuICAgIHRyeSB7XG4gICAgICByZXR1cm4gcmVhZGRpclN5bmMoZmVlZERpcilcbiAgICAgICAgLmZpbHRlcigobmFtZSkgPT4gU0hBUkRfUEFUVEVSTi50ZXN0KG5hbWUpKVxuICAgICAgICAuc29ydCgpXG4gICAgfSBjYXRjaCB7XG4gICAgICByZXR1cm4gW11cbiAgICB9XG4gIH1cblxuICAvKipcbiAgICogXHU4QkZCXHU0RTAwXHU0RTJBXHU2NUU1XHU1MjA2XHU3MjQ3XHU3Njg0XHU1MTY4XHU5MEU4XHU4ODRDXHVGRjA4XHU4QkZCXHU0RTBEXHU1MjMwXHU1QzMxXHU1RjUzXHU3QTdBXHU2NTg3XHU0RUY2XHVGRjA5XHUzMDAyXG4gICAqIEBwYXJhbSBuYW1lIFx1NTIwNlx1NzI0N1x1NjU4N1x1NEVGNlx1NTQwRFx1MzAwMlxuICAgKiBAcmV0dXJucyBcdTg4NENcdTY1NzBcdTdFQzRcdTMwMDJcbiAgICovXG4gIGZ1bmN0aW9uIHJlYWRTaGFyZChuYW1lOiBzdHJpbmcpOiBzdHJpbmdbXSB7XG4gICAgdHJ5IHtcbiAgICAgIHJldHVybiByZWFkRmlsZVN5bmMoam9pbihmZWVkRGlyLCBuYW1lKSwgJ3V0ZjgnKS5zcGxpdCgnXFxuJylcbiAgICB9IGNhdGNoIHtcbiAgICAgIHJldHVybiBbXVxuICAgIH1cbiAgfVxuXG4gIC8qKlxuICAgKiBcdTRGRERcdThCQzFcdTUyMDZcdTcyNDdcdTRFRTVcdTYzNjJcdTg4NENcdTdFRDNcdTVDM0VcdUZGMUFcdTVEMjlcdTZFODNcdTUzRUZcdTgwRkRcdTc1NTlcdTRFMEJcdTZDQTFcdTY3MDlcdTYzNjJcdTg4NENcdTc2ODRcdTUzNEFcdTg4NENcdUZGMENcdTkxQ0RcdTU0MkZcdTU0MEVcdTY1QjBcdThCQjBcdTVGNTVcdTRGMUFcdTc2RjRcdTYzQTVcdTdDOThcdTU3MjhcdTVCODNcdTU0MEVcdTk3NjJcdUZGMENcbiAgICogXHU4RkRFXHU1RTI2XHU2MjhBXHU5MUNEXHU1NDJGXHU1NDBFXHU3Njg0XHU3QjJDXHU0RTAwXHU2NzYxXHU0RTVGXHU1M0Q4XHU2MjEwXHU1NzRGXHU4ODRDXHU4MDBDXHU2QzM4XHU0RTQ1XHU0RTIyXHU1OTMxXHUzMDAyXHU4RkQ5XHU5MUNDXHU1M0VBXHU4ODY1XHU0RTAwXHU0RTJBICdcXG4nXHVGRjBDXHU0RTBEXHU2NTM5XHU1MkE4XHU0RUZCXHU0RjU1XHU1REYyXHU2NzA5XHU1MTg1XHU1QkI5XHUzMDAyXG4gICAqIEBwYXJhbSBuYW1lIFx1NTIwNlx1NzI0N1x1NjU4N1x1NEVGNlx1NTQwRFx1MzAwMlxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcbiAgICovXG4gIGZ1bmN0aW9uIGVuc3VyZVRyYWlsaW5nTmV3bGluZShuYW1lOiBzdHJpbmcpOiB2b2lkIHtcbiAgICBjb25zdCBwYXRoID0gam9pbihmZWVkRGlyLCBuYW1lKVxuICAgIGxldCBmZDogbnVtYmVyIHwgbnVsbCA9IG51bGxcbiAgICB0cnkge1xuICAgICAgY29uc3Qgc2l6ZSA9IHN0YXRTeW5jKHBhdGgpLnNpemVcbiAgICAgIGlmIChzaXplID09PSAwKSByZXR1cm5cbiAgICAgIGZkID0gb3BlblN5bmMocGF0aCwgJ3IrJylcbiAgICAgIGNvbnN0IGxhc3QgPSBCdWZmZXIuYWxsb2MoMSlcbiAgICAgIHJlYWRTeW5jKGZkLCBsYXN0LCAwLCAxLCBzaXplIC0gMSlcbiAgICAgIGlmIChsYXN0WzBdID09PSAweDBhKSByZXR1cm5cbiAgICAgIHdyaXRlU3luYyhmZCwgJ1xcbicsIHNpemUpXG4gICAgfSBjYXRjaCAoZXJyKSB7XG4gICAgICBsb2c/Lndhcm4oYGZlZWQgXHU1MjA2XHU3MjQ3XHU4ODY1XHU2MzYyXHU4ODRDXHU1OTMxXHU4RDI1XHVGRjFBJHtuYW1lfSAke2VyciBpbnN0YW5jZW9mIEVycm9yID8gZXJyLm1lc3NhZ2UgOiBTdHJpbmcoZXJyKX1gKVxuICAgIH0gZmluYWxseSB7XG4gICAgICBpZiAoZmQgIT09IG51bGwpIGNsb3NlU3luYyhmZClcbiAgICB9XG4gIH1cblxuICAvKipcbiAgICogXHU1MjIwXHU5NjY0XHU4RDg1XHU4RkM3XHU0RkREXHU3NTU5XHU2NzFGXHU3Njg0XHU2NUU1XHU1MjA2XHU3MjQ3XHUzMDAyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxuICAgKi9cbiAgZnVuY3Rpb24gY2xlYW51cCgpOiB2b2lkIHtcbiAgICBjb25zdCBrZWVwID0gbmV3IFNldDxzdHJpbmc+KClcbiAgICBmb3IgKGxldCBpID0gMDsgaSA8IHJldGVudGlvbkRheXM7IGkgKz0gMSkga2VlcC5hZGQoZGF5S2V5KG5vdygpIC0gaSAqIDg2XzQwMF8wMDApKVxuICAgIGZvciAoY29uc3QgbmFtZSBvZiBzaGFyZE5hbWVzKCkpIHtcbiAgICAgIGlmIChrZWVwLmhhcyhuYW1lLnNsaWNlKDAsIDEwKSkpIGNvbnRpbnVlXG4gICAgICB0cnkge1xuICAgICAgICB1bmxpbmtTeW5jKGpvaW4oZmVlZERpciwgbmFtZSkpXG4gICAgICB9IGNhdGNoIHtcbiAgICAgICAgbG9nPy53YXJuKGBmZWVkIFx1NTIwNlx1NzI0N1x1NTIyMFx1OTY2NFx1NTkzMVx1OEQyNVx1RkYwQ1x1NEZERFx1NzU1OVx1RkYxQSR7bmFtZX1gKVxuICAgICAgfVxuICAgIH1cbiAgfVxuXG4gIC8qKlxuICAgKiBcdTkxQ0RcdTY1M0VcdTY3MDBcdThGRDFcdTRFMjRcdTU5MjlcdTc2ODRcdTUyMDZcdTcyNDdcdUZGMENcdTkxQ0RcdTVFRkFcdTVFNDJcdTdCNDlcdTdEMjJcdTVGMTVcdUZGMDhcdTU3NEZcdTg4NENcdThERjNcdThGQzdcdUZGMENcdTRFMERcdTU0NEFcdThCNjZcdTUyMzdcdTVDNEZcdUZGMDlcdTMwMDJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXG4gICAqL1xuICBmdW5jdGlvbiByZWJ1aWxkSW5kZXgoKTogdm9pZCB7XG4gICAgY29uc3QgcmVjZW50ID0gbmV3IFNldDxzdHJpbmc+KClcbiAgICBmb3IgKGxldCBpID0gMDsgaSA8IElOREVYX0RBWVM7IGkgKz0gMSkgcmVjZW50LmFkZChkYXlLZXkobm93KCkgLSBpICogODZfNDAwXzAwMCkpXG4gICAgZm9yIChjb25zdCBuYW1lIG9mIHNoYXJkTmFtZXMoKSkge1xuICAgICAgaWYgKCFyZWNlbnQuaGFzKG5hbWUuc2xpY2UoMCwgMTApKSkgY29udGludWVcbiAgICAgIGZvciAoY29uc3QgbGluZSBvZiByZWFkU2hhcmQobmFtZSkpIHtcbiAgICAgICAgY29uc3QgcmVjID0gcGFyc2VMaW5lKGxpbmUpXG4gICAgICAgIGlmIChyZWMpIGluZGV4LmFkZChpZGVtcG90ZW5jeUtleShyZWMpKVxuICAgICAgfVxuICAgIH1cbiAgfVxuXG4gIC8qKlxuICAgKiBcdTU3MjhcdTY1RTVcdTUyMDZcdTcyNDdcdTkxQ0NcdTYyN0VcdTUyMzBcdTY3RDBcdTY3NjFcdTZEODhcdTYwNkZcdTVFNzZcdTYyOEEgcmVjYWxsZWQgXHU2NTM5XHU2MjEwIHRydWVcdUZGMDhcdTUxNDhcdTUxOTlcdTRFMzRcdTY1RjZcdTY1ODdcdTRFRjZcdTUxOERcdTY1MzlcdTU0MERcdUZGMDlcdTMwMDJcbiAgICogQHBhcmFtIGNoYXRJZCBcdTRGMUFcdThCREQgaWRcdTMwMDJcbiAgICogQHBhcmFtIG1pZCBcdTZEODhcdTYwNkYgaWRcdTMwMDJcbiAgICogQHJldHVybnMgXHU2MjdFXHU1MjMwXHU1RTc2XHU1OTA0XHU3NDA2XHU4RkQ0XHU1NkRFIHRydWVcdTMwMDJcbiAgICovXG4gIGZ1bmN0aW9uIHBhdGNoU2hhcmQoY2hhdElkOiBzdHJpbmcsIG1pZDogc3RyaW5nKTogYm9vbGVhbiB7XG4gICAgZm9yIChjb25zdCBuYW1lIG9mIHNoYXJkTmFtZXMoKS5yZXZlcnNlKCkpIHtcbiAgICAgIGNvbnN0IHBhdGggPSBqb2luKGZlZWREaXIsIG5hbWUpXG4gICAgICBsZXQgdGV4dDogc3RyaW5nXG4gICAgICB0cnkge1xuICAgICAgICB0ZXh0ID0gcmVhZEZpbGVTeW5jKHBhdGgsICd1dGY4JylcbiAgICAgIH0gY2F0Y2gge1xuICAgICAgICBjb250aW51ZVxuICAgICAgfVxuICAgICAgY29uc3QgbGluZXMgPSB0ZXh0LnNwbGl0KCdcXG4nKVxuICAgICAgbGV0IGhpdCA9IGZhbHNlXG4gICAgICBmb3IgKGxldCBpID0gMDsgaSA8IGxpbmVzLmxlbmd0aDsgaSArPSAxKSB7XG4gICAgICAgIGNvbnN0IGxpbmUgPSBsaW5lc1tpXVxuICAgICAgICBpZiAobGluZSA9PT0gdW5kZWZpbmVkIHx8ICFsaW5lLmluY2x1ZGVzKG1pZCkpIGNvbnRpbnVlXG4gICAgICAgIGNvbnN0IHJlYyA9IHBhcnNlTGluZShsaW5lKVxuICAgICAgICBpZiAoIXJlYyB8fCByZWMuY2hhdElkICE9PSBjaGF0SWQgfHwgcmVjLm1pZCAhPT0gbWlkKSBjb250aW51ZVxuICAgICAgICBpZiAocmVjLnJlY2FsbGVkKSByZXR1cm4gdHJ1ZVxuICAgICAgICBsaW5lc1tpXSA9IEpTT04uc3RyaW5naWZ5KHsgLi4ucmVjLCByZWNhbGxlZDogdHJ1ZSB9KVxuICAgICAgICBoaXQgPSB0cnVlXG4gICAgICB9XG4gICAgICBpZiAoIWhpdCkgY29udGludWVcbiAgICAgIHRyeSB7XG4gICAgICAgIGNvbnN0IHRtcCA9IGAke3BhdGh9LnRtcC0ke3Byb2Nlc3MucGlkfWBcbiAgICAgICAgd3JpdGVGaWxlU3luYyh0bXAsIGxpbmVzLmpvaW4oJ1xcbicpLCAndXRmOCcpXG4gICAgICAgIHJlbmFtZVN5bmModG1wLCBwYXRoKVxuICAgICAgICByZXR1cm4gdHJ1ZVxuICAgICAgfSBjYXRjaCAoZXJyKSB7XG4gICAgICAgIGxvZz8ud2FybihgZmVlZCBcdTY0QTRcdTU2REVcdTU4OTNcdTc4OTFcdTUxOTlcdTUxNjVcdTU5MzFcdThEMjVcdUZGMUEke25hbWV9ICR7ZXJyIGluc3RhbmNlb2YgRXJyb3IgPyBlcnIubWVzc2FnZSA6IFN0cmluZyhlcnIpfWApXG4gICAgICAgIHJldHVybiBmYWxzZVxuICAgICAgfVxuICAgIH1cbiAgICByZXR1cm4gZmFsc2VcbiAgfVxuXG4gIC8qKlxuICAgKiBcdTUwNUNcdTYzODlcdTVCOUFcdTY1RjZcdTU2NjhcdUZGMDhcdTUyMzdcdTc2RDhcdTUyNERcdTUxNDhcdTUwNUNcdUZGMENcdTkwN0ZcdTUxNERcdTkxQ0RcdTU5MERcdTg5RTZcdTUzRDFcdUZGMDlcdTMwMDJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXG4gICAqL1xuICBmdW5jdGlvbiBjbGVhclRpbWVyKCk6IHZvaWQge1xuICAgIGlmICh0aW1lciA9PT0gbnVsbCkgcmV0dXJuXG4gICAgY2xlYXJUaW1lb3V0KHRpbWVyKVxuICAgIHRpbWVyID0gbnVsbFxuICB9XG5cbiAgLyoqXG4gICAqIFx1NUI4OVx1NjM5Mlx1NEUwMFx1NkIyMVx1NUI5QVx1NjVGNlx1NTIzN1x1NzZEOFx1RkYwOFx1NURGMlx1NjcwOVx1NUI5QVx1NjVGNlx1NTY2OFx1NUMzMVx1NEUwRFx1OTFDRFx1NTkwRFx1NUI4OVx1NjM5Mlx1RkYwOVx1MzAwMlxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcbiAgICovXG4gIGZ1bmN0aW9uIHNjaGVkdWxlRmx1c2goKTogdm9pZCB7XG4gICAgaWYgKHRpbWVyICE9PSBudWxsKSByZXR1cm5cbiAgICB0aW1lciA9IHNldFRpbWVvdXQoKCkgPT4ge1xuICAgICAgdGltZXIgPSBudWxsXG4gICAgICB2b2lkIGZsdXNoKClcbiAgICB9LCBmbHVzaEludGVydmFsTXMpXG4gICAgdGltZXIudW5yZWY/LigpXG4gIH1cblxuICAvKipcbiAgICogXHU1RjAwXHU0RTAwXHU0RTJBXHU1MTk5XHU2Mjc5XHU2QjIxXHVGRjFBXHU1NDBDXHU2QjY1XHU2MjhBXHU3RjEzXHU1MUIyXHU2MzJBXHU1MjMwIGluZmxpZ2h0XHVGRjBDXHU1MThEXHU2MzkyXHU4RkRCXHU0RTMyXHU4ODRDXHU1MTk5XHU3Njg0XHU5NjFGXHU1MjE3XHUzMDAyXG4gICAqIFx1NTQwQ1x1NkI2NVx1NjMyQVx1OEQ3MFx1NzY4NFx1NTk3RFx1NTkwNFx1NjYyRiBzdGF0cygpLmJ1ZmZlcmVkIFx1N0FDQlx1NTIzQlx1NUY1Mlx1OTZGNlx1RkYwQ1x1NkQ0Qlx1OEJENVx1NEUwRVx1OTc2Mlx1Njc3Rlx1OTBGRFx1NEUwRFx1NzUyOFx1N0I0OSBJT1x1MzAwMlxuICAgKiBAcmV0dXJucyBcdTYzOTJcdTk2MUZcdTVDM0VcdTc2ODQgcHJvbWlzZVx1MzAwMlxuICAgKi9cbiAgZnVuY3Rpb24gc3RhcnRCYXRjaCgpOiBQcm9taXNlPHZvaWQ+IHtcbiAgICBjbGVhclRpbWVyKClcbiAgICBpZiAoYnVmZmVyLmxlbmd0aCA9PT0gMCkgcmV0dXJuIHdyaXRpbmdcbiAgICBjb25zdCBiYXRjaCA9IGJ1ZmZlci5zcGxpY2UoMCwgYnVmZmVyLmxlbmd0aClcbiAgICBmb3IgKGNvbnN0IGl0ZW0gb2YgYmF0Y2gpIGluZmxpZ2h0LnB1c2goaXRlbS5yZWMpXG5cbiAgICBjb25zdCBieURheSA9IG5ldyBNYXA8c3RyaW5nLCBzdHJpbmdbXT4oKVxuICAgIGZvciAoY29uc3QgeyByZWMsIGRheSB9IG9mIGJhdGNoKSB7XG4gICAgICBjb25zdCBsaW5lID0gSlNPTi5zdHJpbmdpZnkocmVjKVxuICAgICAgY29uc3QgbGluZXMgPSBieURheS5nZXQoZGF5KVxuICAgICAgaWYgKGxpbmVzID09PSB1bmRlZmluZWQpIGJ5RGF5LnNldChkYXksIFtsaW5lXSlcbiAgICAgIGVsc2UgbGluZXMucHVzaChsaW5lKVxuICAgIH1cblxuICAgIC8qKiBcdTRFMDBcdTYyNzlcdTUxOTlcdTVCOENcdUZGMDhcdTYyMTBcdTUyOUZcdTYyMTZcdTU5MzFcdThEMjVcdUZGMDlcdTkwRkRcdTg5ODFcdTYyOEFcdTVCODNcdTRFQ0UgaW5mbGlnaHQgXHU2NDU4XHU2Mzg5XHUzMDAyICovXG4gICAgY29uc3Qgc2V0dGxlID0gKCk6IHZvaWQgPT4ge1xuICAgICAgZm9yIChjb25zdCB7IHJlYyB9IG9mIGJhdGNoKSB7XG4gICAgICAgIGNvbnN0IGF0ID0gaW5mbGlnaHQuaW5kZXhPZihyZWMpXG4gICAgICAgIGlmIChhdCA+PSAwKSBpbmZsaWdodC5zcGxpY2UoYXQsIDEpXG4gICAgICB9XG4gICAgfVxuXG4gICAgLyoqIFx1NzcxRlx1NkI2M1x1NTE5OVx1NzZEOFx1RkYxQVx1NjMwOVx1NTkyOVx1OEZGRFx1NTJBMFx1RkYxQlx1NTkzMVx1OEQyNVx1NTIxOVx1NjI4QVx1OEZEOVx1NEUwMFx1NjI3OVx1NjUzRVx1NTZERVx1N0YxM1x1NTFCMlx1N0I0OVx1NEUwQlx1NkIyMVx1MzAwMiAqL1xuICAgIGNvbnN0IHdyaXRlID0gYXN5bmMgKCk6IFByb21pc2U8dm9pZD4gPT4ge1xuICAgICAgdHJ5IHtcbiAgICAgICAgZm9yIChjb25zdCBbZGF5LCBsaW5lc10gb2YgYnlEYXkpIHtcbiAgICAgICAgICBhd2FpdCBhcHBlbmRGaWxlKGpvaW4oZmVlZERpciwgYCR7ZGF5fS5qc29ubGApLCBsaW5lcy5tYXAoKGxpbmUpID0+IGAke2xpbmV9XFxuYCkuam9pbignJyksICd1dGY4JylcbiAgICAgICAgfVxuICAgICAgICBpZiAocGVuZGluZ1JlY2FsbC5zaXplID4gMCkge1xuICAgICAgICAgIGZvciAoY29uc3QgeyBjaGF0SWQsIG1pZCB9IG9mIHBlbmRpbmdSZWNhbGwudmFsdWVzKCkpIHBhdGNoU2hhcmQoY2hhdElkLCBtaWQpXG4gICAgICAgICAgcGVuZGluZ1JlY2FsbC5jbGVhcigpXG4gICAgICAgIH1cbiAgICAgIH0gY2F0Y2ggKGVycikge1xuICAgICAgICBidWZmZXIudW5zaGlmdCguLi5iYXRjaClcbiAgICAgICAgbG9nPy53YXJuKGBmZWVkIFx1NTE5OVx1NzZEOFx1NTkzMVx1OEQyNVx1RkYwQyR7YmF0Y2gubGVuZ3RofSBcdTY3NjFcdTY1M0VcdTU2REVcdTdGMTNcdTUxQjJcdUZGMUEke2VyciBpbnN0YW5jZW9mIEVycm9yID8gZXJyLm1lc3NhZ2UgOiBTdHJpbmcoZXJyKX1gKVxuICAgICAgfSBmaW5hbGx5IHtcbiAgICAgICAgc2V0dGxlKClcbiAgICAgIH1cbiAgICB9XG5cbiAgICB3cml0aW5nID0gd3JpdGluZy50aGVuKHdyaXRlLCB3cml0ZSlcbiAgICByZXR1cm4gd3JpdGluZ1xuICB9XG5cbiAgLyoqXG4gICAqIFx1NTIzN1x1NzZEOFx1RkYxQVx1NjI4QVx1NUY1M1x1NTI0RFx1N0YxM1x1NTFCMlx1NTE2OFx1OTBFOFx1NEVBNFx1N0VEOVx1NTE5OVx1OTYxRlx1NTIxN1x1RkYwQ1x1NUU3Nlx1N0I0OVx1OTYxRlx1NTIxN1x1OEREMVx1NUI4Q1x1MzAwMlxuICAgKiBAcmV0dXJucyBcdTk2MUZcdTUyMTdcdTVDM0VcdTc2ODQgcHJvbWlzZVx1MzAwMlxuICAgKi9cbiAgYXN5bmMgZnVuY3Rpb24gZmx1c2goKTogUHJvbWlzZTx2b2lkPiB7XG4gICAgY29uc3QgdGFpbCA9IHN0YXJ0QmF0Y2goKVxuICAgIGF3YWl0IHRhaWxcbiAgfVxuXG4gIC8qKlxuICAgKiBcdTUxOTlcdTUxNjVcdTRFMDBcdTYyNzlcdThCQjBcdTVGNTVcdUZGMUFcdTYzMDlcdTVFNDJcdTdCNDlcdTk1MkVcdTUzQkJcdTkxQ0RcdTU0MEVcdThGREJcdTdGMTNcdTUxQjJcdUZGMENcdThGQkVcdTUyMzBcdTk2MDhcdTUwM0NcdTdBQ0JcdTUzNzNcdTVGMDBcdTYyNzlcdTZCMjFcdTMwMDJcbiAgICogQHBhcmFtIHJlY3MgXHU1Rjg1XHU1MTk5XHU4QkIwXHU1RjU1XHUzMDAyXG4gICAqIEByZXR1cm5zIFx1NzcxRlx1NkI2M1x1NjVCMFx1NTg5RVx1NzY4NFx1Njc2MVx1NjU3MFx1MzAwMlxuICAgKi9cbiAgZnVuY3Rpb24gcHVzaChyZWNzOiBGZWVkUmVjb3JkW10pOiBudW1iZXIge1xuICAgIGxldCBhZGRlZCA9IDBcbiAgICBmb3IgKGNvbnN0IHJlYyBvZiByZWNzKSB7XG4gICAgICBjb25zdCBrZXkgPSBpZGVtcG90ZW5jeUtleShyZWMpXG4gICAgICBpZiAoaW5kZXguaGFzKGtleSkpIGNvbnRpbnVlXG4gICAgICBpbmRleC5hZGQoa2V5KVxuICAgICAgYnVmZmVyLnB1c2goeyByZWMsIGRheTogZGF5S2V5KG5vdygpKSB9KVxuICAgICAgYWRkZWQgKz0gMVxuICAgIH1cbiAgICBpZiAoYWRkZWQgPT09IDApIHJldHVybiAwXG4gICAgaWYgKGJ1ZmZlci5sZW5ndGggPj0gZmx1c2hUaHJlc2hvbGQpIHZvaWQgc3RhcnRCYXRjaCgpXG4gICAgZWxzZSBzY2hlZHVsZUZsdXNoKClcbiAgICByZXR1cm4gYWRkZWRcbiAgfVxuXG4gIC8vIFx1NTQyRlx1NTJBOFx1OTg3QVx1NUU4Rlx1RkYxQVx1NTE0OFx1NkUwNVx1OEQ4NVx1NjcxRlx1NTIwNlx1NzI0N1x1RkYwQ1x1NTE4RFx1N0VEOVx1NkI4Qlx1NzU1OVx1NzY4NFx1NTc0Rlx1NUMzRVx1NURGNFx1ODg2NVx1NjM2Mlx1ODg0Q1x1RkYwQ1x1NjcwMFx1NTQwRVx1OTFDRFx1NUVGQVx1N0QyMlx1NUYxNVx1RkYwOFx1OTA3Rlx1NTE0RFx1NjI4QVx1OUE2Q1x1NEUwQVx1ODk4MVx1NTIyMFx1NzY4NFx1NTIwNlx1NzI0N1x1OEJGQlx1OEZEQlx1NTE4NVx1NUI1OFx1RkYwOVx1MzAwMlxuICBjbGVhbnVwKClcbiAgZm9yIChjb25zdCBuYW1lIG9mIHNoYXJkTmFtZXMoKSkgZW5zdXJlVHJhaWxpbmdOZXdsaW5lKG5hbWUpXG4gIHJlYnVpbGRJbmRleCgpXG5cbiAgcmV0dXJuIHtcbiAgICBhcHBlbmQocmVjczogRmVlZFJlY29yZFtdKTogbnVtYmVyIHtcbiAgICAgIHJldHVybiBwdXNoKHJlY3MpXG4gICAgfSxcblxuICAgIGFwcGVuZElmQWJzZW50KHJlY3M6IEZlZWRSZWNvcmRbXSk6IG51bWJlciB7XG4gICAgICByZXR1cm4gcHVzaChyZWNzKVxuICAgIH0sXG5cbiAgICByZWFkKGNoYXRJZDogc3RyaW5nLCBvcHRzOiBSZWFkT3B0aW9ucyA9IHt9KTogRmVlZFJlY29yZFtdIHtcbiAgICAgIGNvbnN0IHNlZW4gPSBuZXcgU2V0PHN0cmluZz4oKVxuICAgICAgY29uc3Qgb3V0OiBGZWVkUmVjb3JkW10gPSBbXVxuXG4gICAgICAvKiogXHU1NDA4XHU2RDQxXHU3NTI4XHVGRjFBXHU2NzYxXHU0RUY2XHU1NDdEXHU0RTJEXHU0RTE0XHU2Q0ExXHU5MUNEXHU1OTBEXHU2MjREXHU2NTM2XHU4RkRCXHU3RUQzXHU2NzlDXHUzMDAyICovXG4gICAgICBjb25zdCB0YWtlID0gKHJlYzogRmVlZFJlY29yZCk6IHZvaWQgPT4ge1xuICAgICAgICBpZiAocmVjLmNoYXRJZCAhPT0gY2hhdElkKSByZXR1cm5cbiAgICAgICAgaWYgKG9wdHMuZnJvbUF0ICE9PSB1bmRlZmluZWQgJiYgcmVjLmF0IDwgb3B0cy5mcm9tQXQpIHJldHVyblxuICAgICAgICBpZiAob3B0cy50b0F0ICE9PSB1bmRlZmluZWQgJiYgcmVjLmF0ID4gb3B0cy50b0F0KSByZXR1cm5cbiAgICAgICAgY29uc3Qga2V5ID0gaWRlbXBvdGVuY3lLZXkocmVjKVxuICAgICAgICBpZiAoc2Vlbi5oYXMoa2V5KSkgcmV0dXJuXG4gICAgICAgIHNlZW4uYWRkKGtleSlcbiAgICAgICAgb3V0LnB1c2gocmVjKVxuICAgICAgfVxuXG4gICAgICBmb3IgKGNvbnN0IG5hbWUgb2Ygc2hhcmROYW1lcygpKSB7XG4gICAgICAgIGNvbnN0IGxpbmVzID0gcmVhZFNoYXJkKG5hbWUpXG4gICAgICAgIGZvciAobGV0IGkgPSAwOyBpIDwgbGluZXMubGVuZ3RoOyBpICs9IDEpIHtcbiAgICAgICAgICBjb25zdCBsaW5lID0gbGluZXNbaV1cbiAgICAgICAgICBpZiAobGluZSA9PT0gdW5kZWZpbmVkIHx8IGxpbmUudHJpbSgpID09PSAnJykgY29udGludWVcbiAgICAgICAgICBjb25zdCByZWMgPSBwYXJzZUxpbmUobGluZSlcbiAgICAgICAgICBpZiAocmVjID09PSBudWxsKSB7XG4gICAgICAgICAgICBiYWRLZXlzLmFkZChgJHtuYW1lfToke2l9YClcbiAgICAgICAgICAgIGNvbnRpbnVlXG4gICAgICAgICAgfVxuICAgICAgICAgIHRha2UocmVjKVxuICAgICAgICB9XG4gICAgICB9XG4gICAgICBmb3IgKGNvbnN0IHJlYyBvZiBpbmZsaWdodCkgdGFrZShyZWMpXG4gICAgICBmb3IgKGNvbnN0IGl0ZW0gb2YgYnVmZmVyKSB0YWtlKGl0ZW0ucmVjKVxuXG4gICAgICBvdXQuc29ydCgoYSwgYikgPT4gYS5hdCAtIGIuYXQpXG4gICAgICByZXR1cm4gb3B0cy5saW1pdCAhPT0gdW5kZWZpbmVkICYmIG91dC5sZW5ndGggPiBvcHRzLmxpbWl0ID8gb3V0LnNsaWNlKC1vcHRzLmxpbWl0KSA6IG91dFxuICAgIH0sXG5cbiAgICBtYXJrUmVjYWxsZWQoY2hhdElkOiBzdHJpbmcsIG1pZDogc3RyaW5nKTogYm9vbGVhbiB7XG4gICAgICBmb3IgKGNvbnN0IHJlYyBvZiBidWZmZXIpIHtcbiAgICAgICAgaWYgKHJlYy5yZWMuY2hhdElkID09PSBjaGF0SWQgJiYgcmVjLnJlYy5taWQgPT09IG1pZCkge1xuICAgICAgICAgIHJlYy5yZWMucmVjYWxsZWQgPSB0cnVlXG4gICAgICAgICAgcmV0dXJuIHRydWVcbiAgICAgICAgfVxuICAgICAgfVxuICAgICAgZm9yIChjb25zdCByZWMgb2YgaW5mbGlnaHQpIHtcbiAgICAgICAgaWYgKHJlYy5jaGF0SWQgPT09IGNoYXRJZCAmJiByZWMubWlkID09PSBtaWQpIHtcbiAgICAgICAgICByZWMucmVjYWxsZWQgPSB0cnVlXG4gICAgICAgICAgcGVuZGluZ1JlY2FsbC5zZXQoYCR7Y2hhdElkfSMke21pZH1gLCB7IGNoYXRJZCwgbWlkIH0pXG4gICAgICAgICAgcmV0dXJuIHRydWVcbiAgICAgICAgfVxuICAgICAgfVxuICAgICAgcmV0dXJuIHBhdGNoU2hhcmQoY2hhdElkLCBtaWQpXG4gICAgfSxcblxuICAgIGFzeW5jIHJlbW92ZUNoYXQoY2hhdElkOiBzdHJpbmcpOiBQcm9taXNlPG51bWJlcj4ge1xuICAgICAgLy8gXHU1MTQ4XHU3QjQ5XHU1MTk5XHU5NjFGXHU1MjE3XHU2MzkyXHU3QTdBXHVGRjBDXHU5MDdGXHU1MTREXHU5MUNEXHU1MTk5XHU1MjA2XHU3MjQ3XHU1NDBFXHU4RkQ4XHU2NzA5XHU2NUU3XHU2Mjc5XHU2QjIxXHU2MjhBXHU4ODRDXHU1MTk5XHU1NkRFXHU2NzY1XG4gICAgICBhd2FpdCBmbHVzaCgpXG4gICAgICBsZXQgcmVtb3ZlZCA9IDBcblxuICAgICAgLyoqXG4gICAgICAgKiBcdTRFQ0VcdTUxODVcdTVCNThcdTkxQ0NcdTY0NThcdTYzODlcdTRFMDBcdTY3NjFcdThCRTVcdTRGMUFcdThCRERcdTc2ODRcdThCQjBcdTVGNTVcdUZGMENcdTVFNzZcdTU0MENcdTZCNjVcdTUyMjBcdTYzODlcdTVFNDJcdTdCNDlcdTdEMjJcdTVGMTVcdTkxQ0NcdTc2ODQga2V5XHUzMDAyXG4gICAgICAgKiBAcGFyYW0gcmVjIFx1OEJCMFx1NUY1NVx1MzAwMlxuICAgICAgICogQHJldHVybnMgXHU2NDU4XHU2Mzg5XHU4RkQ0XHU1NkRFIHRydWVcdTMwMDJcbiAgICAgICAqL1xuICAgICAgY29uc3QgZHJvcCA9IChyZWM6IEZlZWRSZWNvcmQpOiBib29sZWFuID0+IHtcbiAgICAgICAgaWYgKHJlYy5jaGF0SWQgIT09IGNoYXRJZCkgcmV0dXJuIGZhbHNlXG4gICAgICAgIGluZGV4LmRlbGV0ZShpZGVtcG90ZW5jeUtleShyZWMpKVxuICAgICAgICByZW1vdmVkICs9IDFcbiAgICAgICAgcmV0dXJuIHRydWVcbiAgICAgIH1cblxuICAgICAgZm9yIChsZXQgaSA9IGJ1ZmZlci5sZW5ndGggLSAxOyBpID49IDA7IGkgLT0gMSkge1xuICAgICAgICBjb25zdCBpdGVtID0gYnVmZmVyW2ldXG4gICAgICAgIGlmIChpdGVtICE9PSB1bmRlZmluZWQgJiYgZHJvcChpdGVtLnJlYykpIGJ1ZmZlci5zcGxpY2UoaSwgMSlcbiAgICAgIH1cbiAgICAgIGZvciAobGV0IGkgPSBpbmZsaWdodC5sZW5ndGggLSAxOyBpID49IDA7IGkgLT0gMSkge1xuICAgICAgICBjb25zdCByZWMgPSBpbmZsaWdodFtpXVxuICAgICAgICBpZiAocmVjICE9PSB1bmRlZmluZWQgJiYgZHJvcChyZWMpKSBpbmZsaWdodC5zcGxpY2UoaSwgMSlcbiAgICAgIH1cblxuICAgICAgLy8gXHU5MDEwXHU1MjA2XHU3MjQ3XHU5MUNEXHU1MTk5XHVGRjFBXHU4RkM3XHU2RUU0XHU4QkU1XHU0RjFBXHU4QkREXHU3Njg0XHU4ODRDXHVGRjBDXHU1MTQ4XHU1MTk5XHU0RTM0XHU2NUY2XHU2NTg3XHU0RUY2XHU1MThEXHU2NTM5XHU1NDBEXHVGRjBDXHU0RTJEXHU2NUFEXHU0RTBEXHU0RjFBXHU3NTU5XHU0RTBCXHU1MzRBXHU1MjIwXHU3MkI2XHU2MDAxXG4gICAgICBmb3IgKGNvbnN0IG5hbWUgb2Ygc2hhcmROYW1lcygpKSB7XG4gICAgICAgIGNvbnN0IHBhdGggPSBqb2luKGZlZWREaXIsIG5hbWUpXG4gICAgICAgIGxldCB0ZXh0OiBzdHJpbmdcbiAgICAgICAgdHJ5IHtcbiAgICAgICAgICB0ZXh0ID0gcmVhZEZpbGVTeW5jKHBhdGgsICd1dGY4JylcbiAgICAgICAgfSBjYXRjaCB7XG4gICAgICAgICAgY29udGludWVcbiAgICAgICAgfVxuICAgICAgICBjb25zdCBsaW5lcyA9IHRleHQuc3BsaXQoJ1xcbicpXG4gICAgICAgIGNvbnN0IGtlcHQ6IHN0cmluZ1tdID0gW11cbiAgICAgICAgbGV0IGhpdCA9IGZhbHNlXG4gICAgICAgIGZvciAoY29uc3QgbGluZSBvZiBsaW5lcykge1xuICAgICAgICAgIGlmIChsaW5lLnRyaW0oKSA9PT0gJycpIGNvbnRpbnVlXG4gICAgICAgICAgY29uc3QgcmVjID0gcGFyc2VMaW5lKGxpbmUpXG4gICAgICAgICAgaWYgKHJlYyAhPT0gbnVsbCAmJiByZWMuY2hhdElkID09PSBjaGF0SWQpIHtcbiAgICAgICAgICAgIGhpdCA9IHRydWVcbiAgICAgICAgICAgIGluZGV4LmRlbGV0ZShpZGVtcG90ZW5jeUtleShyZWMpKVxuICAgICAgICAgICAgcmVtb3ZlZCArPSAxXG4gICAgICAgICAgICBjb250aW51ZVxuICAgICAgICAgIH1cbiAgICAgICAgICBrZXB0LnB1c2gobGluZSlcbiAgICAgICAgfVxuICAgICAgICBpZiAoIWhpdCkgY29udGludWVcbiAgICAgICAgdHJ5IHtcbiAgICAgICAgICBjb25zdCB0bXAgPSBgJHtwYXRofS50bXAtJHtwcm9jZXNzLnBpZH0tcm1gXG4gICAgICAgICAgd3JpdGVGaWxlU3luYyh0bXAsIGtlcHQubWFwKChsaW5lKSA9PiBgJHtsaW5lfVxcbmApLmpvaW4oJycpLCAndXRmOCcpXG4gICAgICAgICAgcmVuYW1lU3luYyh0bXAsIHBhdGgpXG4gICAgICAgIH0gY2F0Y2ggKGVycikge1xuICAgICAgICAgIGxvZz8ud2FybihgZmVlZCBcdTZFMDVcdTk2NjQgJHtjaGF0SWR9IFx1NTkzMVx1OEQyNVx1RkYxQSR7bmFtZX0gJHtlcnIgaW5zdGFuY2VvZiBFcnJvciA/IGVyci5tZXNzYWdlIDogU3RyaW5nKGVycil9YClcbiAgICAgICAgfVxuICAgICAgfVxuICAgICAgcmV0dXJuIHJlbW92ZWRcbiAgICB9LFxuXG4gICAgZmx1c2gsXG5cbiAgICBzdGF0cygpOiB7IGJhZExpbmVzOiBudW1iZXI7IGJ1ZmZlcmVkOiBudW1iZXI7IGZpbGVzOiBudW1iZXIgfSB7XG4gICAgICByZXR1cm4geyBiYWRMaW5lczogYmFkS2V5cy5zaXplLCBidWZmZXJlZDogYnVmZmVyLmxlbmd0aCwgZmlsZXM6IHNoYXJkTmFtZXMoKS5sZW5ndGggfVxuICAgIH0sXG5cbiAgICBhc3luYyBjbG9zZSgpOiBQcm9taXNlPHZvaWQ+IHtcbiAgICAgIGlmIChjbG9zZWQpIHJldHVyblxuICAgICAgY2xvc2VkID0gdHJ1ZVxuICAgICAgY2xlYXJUaW1lcigpXG4gICAgICBhd2FpdCBmbHVzaCgpXG4gICAgfSxcbiAgfVxufVxuIiwgIi8vIEx1bWEgXHUwMEI3IFx1NEU4Qlx1NEVGNlx1NTE2NVx1NTNFM1x1RkYxQVx1Njc0M1x1OTY1MFx1OTVGOCBcdTIxOTIgXHU3ODZDXHU4RkM3XHU2RUU0IFx1MjE5MiBcdTg0M0RcdTc2RDggXHUyMTkyIFx1NTIwNlx1NTNEMVx1RkYwOFx1N0VBRlx1OTAzQlx1OEY5MVx1RkYwQ1x1NEUwRFx1NzhCMFx1OEZERVx1NjNBNVx1NUM0Mlx1RkYwOVxuLy9cbi8vIFx1OEJCRVx1OEJBMVx1ODlDMVx1MzAwQVFRIFx1NkQ4OFx1NjA2Rlx1NjNBNVx1NjUzNlx1NEUwRVx1NUI1OFx1NTBBOFx1NjczQVx1NTIzNlx1MzAwQlx1MDBBNzMuNVx1RkYxQVxuLy8gICBvbkV2ZW50KGV2KTpcbi8vICAgICAxLiBcdTg5RTNcdTY3OTAgY2hhdElkXHVGRjA4XHU3RkE0IC8gXHU3OUMxXHU4MDRBXHVGRjFCXHU2NEE0XHU1NkRFXHU5MDFBXHU3N0U1XHU2MzA5XHU3RkE0XHU2MjE2XHU1OTdEXHU1M0NCXHVGRjA5XG4vLyAgICAgMi4gXHU2N0U1XHU2NzQzXHU5NjUwXHU3MEVEXHU4ODY4XHVGRjFBXHU2NUUwXHU4QkZCXHU2NzQzXHU5NjUwIFx1MjE5MiBcdTc2RjRcdTYzQTUgcmV0dXJuXHVGRjA4XHU0RTBEXHU4NDNEXHU3NkQ4XHUzMDAxXHU0RTBEXHU1MjA2XHU1M0QxXHVGRjA5XG4vLyAgICAgMy4gXHU3ODZDXHU4RkM3XHU2RUU0XHVGRjFBXHU4MUVBXHU1REYxXHU1M0QxXHU3Njg0XHUzMDAxXHU3QTdBXHU2RDg4XHU2MDZGXG4vLyAgICAgNC4gZmVlZC5hcHBlbmQgXHU4NDNEXHU3NkQ4XHVGRjBDXHU1M0VBXHU2NzA5XHU3NzFGXHU2QjYzXHU2NUIwXHU1ODlFXHVGRjA4XHU5NzVFXHU1RTQyXHU3QjQ5XHU1NDdEXHU0RTJEXHVGRjA5XHU2MjREIGRpc3BhdGNoXG4vL1xuLy8gcmVxdWVzdCBcdTdDN0JcdTRFOEJcdTRFRjZcdTUzRUFcdTYxMUZcdTc3RTVcdTg0M0RcdTc2RDhcdTMwMDFcdTRFMERcdTUyMDZcdTUzRDFcdUZGMDhcdTU0MENcdTYxMEYvXHU2MkQyXHU3RUREXHU1RkM1XHU5ODdCXHU3NTMxXHU0RTNCXHU0RUJBXHU2NjNFXHU1RjBGXHU2MzA3XHU0RUU0XHU2MjE2XHU1QkExXHU2Mjc5XHU4OUU2XHU1M0QxXHVGRjA5XHVGRjFCXG4vLyBub3RpY2UgXHU3QzdCXHU1M0VBXHU1OTA0XHU3NDA2XHU2NEE0XHU1NkRFXHVGRjBDXHU2NTM5XHU2MjEwXHU1ODkzXHU3ODkxXHVGRjBDXHU0RTBEXHU2NUIwXHU1ODlFXHU4ODRDXHUzMDAyXG4vLyBcdTYxMUZcdTc3RTVcdTVDNDJcdTRFMERcdTUwNUFcdTRFMUFcdTUyQTFcdThGQzdcdTZFRTRcdUZGMDhcdTU5MzRcdTg4NTRcdTMwMDFcdThGREVcdTUzRDFcdTU0MDhcdTVFNzZcdTVDNUVcdTRFOEVcdTdGMTZcdTYzOTJcdTVDNDJcdUZGMDlcdUZGMENcdTRGNDZcdTY3NDNcdTk2NTBcdTVDNUVcdTRFOEVcdTUxQzZcdTUxNjVcdUZGMENcdTVGQzVcdTk4N0JcdTU3MjhcdThGRDlcdTRFMDBcdTVDNDJcdTMwMDJcblxuaW1wb3J0IHR5cGUgeyBBY2Nlc3NTdG9yZSB9IGZyb20gJy4uL2NvcmUvc3RvcmUvYWNjZXNzLmpzJ1xuaW1wb3J0IHR5cGUgeyBMb2dTaW5rIH0gZnJvbSAnLi4vY29yZS9sb2dnZXIuanMnXG5pbXBvcnQgdHlwZSB7IE9uZWJvdEV2ZW50IH0gZnJvbSAnLi4vb25lYm90L3R5cGVzLmpzJ1xuaW1wb3J0IHsgdG9GZWVkUmVjb3JkIH0gZnJvbSAnLi4vb25lYm90L2hpc3RvcnkuanMnXG5pbXBvcnQgdHlwZSB7IEZlZWQgfSBmcm9tICcuL2ZlZWQuanMnXG5pbXBvcnQgdHlwZSB7IEZlZWRSZWNvcmQgfSBmcm9tICcuL3R5cGVzLmpzJ1xuXG4vKiogXHU0RThCXHU0RUY2XHU1MTY1XHU1M0UzXHU1MUZBXHU1M0UzXHUzMDAyICovXG5leHBvcnQgaW50ZXJmYWNlIEluZ3Jlc3Mge1xuICAvKiogXHU4RkRFXHU2M0E1XHU1QzQyXHU2QkNGXHU2NTM2XHU1MjMwXHU0RTAwXHU0RTJBXHU0RThCXHU0RUY2XHU1QzMxXHU4QzAzXHU0RTAwXHU2QjIxXHVGRjFCXHU1MTg1XHU5MEU4XHU0RTBEXHU2MjlCXHU5NTE5XHVGRjA4XHU1M0VBXHU4QkIwXHU2NUU1XHU1RkQ3XHVGRjA5XHUzMDAyICovXG4gIG9uRXZlbnQoZXY6IE9uZWJvdEV2ZW50KTogdm9pZFxufVxuXG4vKiogXHU1MjFCXHU1RUZBXHU0RThCXHU0RUY2XHU1MTY1XHU1M0UzXHU5NzAwXHU4OTgxXHU3Njg0XHU0RjlEXHU4RDU2XHUzMDAyICovXG5leHBvcnQgaW50ZXJmYWNlIEluZ3Jlc3NPcHRpb25zIHtcbiAgLyoqIFx1Njc0M1x1OTY1MFx1NzBFRFx1ODg2OFx1RkYxQVx1OEJGQlx1Njc0M1x1OTY1MFx1NjYyRlx1NTFDNlx1NTE2NVx1OTVGOFx1MzAwMiAqL1xuICBhY2Nlc3M6IEFjY2Vzc1N0b3JlXG4gIC8qKiBmZWVkXHVGRjFBXHU2Mzg4XHU2NzQzXHU0RjFBXHU4QkREXHU3Njg0XHU2RDg4XHU2MDZGXHU4NDNEXHU4RkQ5XHU5MUNDXHUzMDAyICovXG4gIGZlZWQ6IEZlZWRcbiAgLyoqIFx1ODQzRFx1NzZEOFx1NTQwRVx1NzY4NFx1NTIwNlx1NTNEMVx1NTFGQVx1NTNFM1x1RkYwOFNpZ25hbCBcdTc1MUZcdTYyMTAgLyBcdTRGMUFcdThCRERcdThERUZcdTc1MzFcdTYzQTVcdTU3MjhcdThGRDlcdTkxQ0NcdUZGMDlcdTMwMDIgKi9cbiAgZGlzcGF0Y2g6IChyZWM6IEZlZWRSZWNvcmQpID0+IHZvaWRcbiAgLyoqIFx1NjczQVx1NTY2OFx1NEVCQVx1ODFFQVx1NURGMVx1NzY4NCBRUSBcdTUzRjdcdUZGMUFcdTc1MjhcdTY3NjVcdTc4NkNcdThGQzdcdTZFRTRcdTgxRUFcdTUzRDFcdTZEODhcdTYwNkZcdTMwMDIgKi9cbiAgc2VsZlVpbjogc3RyaW5nXG4gIC8qKiBcdTY1RTVcdTVGRDdcdTUxRkFcdTUzRTNcdUZGMUFcdTUzNTVcdTRFMkFcdTRFOEJcdTRFRjZcdTU5MDRcdTc0MDZcdTVGMDJcdTVFMzhcdTY1RjZcdTU0NEFcdThCNjZcdUZGMENcdTRFMERcdTYyNTNcdTY1QURcdThGREVcdTYzQTVcdTMwMDIgKi9cbiAgbG9nPzogTG9nU2lua1xufVxuXG4vKipcbiAqIFx1NjI4QSBPbmVCb3QgXHU0RThCXHU0RUY2XHU4OUUzXHU2NzkwXHU2MjEwXHU0RjFBXHU4QkREIGlkXHVGRjFCXHU4OUUzXHU2NzkwXHU0RTBEXHU1MUZBXHU2NzY1XHVGRjA4XHU1RkMzXHU4REYzXHU3QjQ5XHVGRjA5XHU4RkQ0XHU1NkRFIG51bGxcdTMwMDJcbiAqIEBwYXJhbSBldiBcdTRFOEJcdTRFRjZcdTMwMDJcbiAqIEByZXR1cm5zICdncm91cDoxMjMnIC8gJ3ByaXZhdGU6Nzg5JyAvIG51bGxcdTMwMDJcbiAqL1xuZnVuY3Rpb24gY2hhdElkT2YoZXY6IE9uZWJvdEV2ZW50KTogc3RyaW5nIHwgbnVsbCB7XG4gIGNvbnN0IGdyb3VwSWQgPSBldi5ncm91cF9pZCA9PT0gdW5kZWZpbmVkIHx8IGV2Lmdyb3VwX2lkID09PSBudWxsID8gJycgOiBTdHJpbmcoZXYuZ3JvdXBfaWQpXG4gIGNvbnN0IHVzZXJJZCA9IGV2LnVzZXJfaWQgPT09IHVuZGVmaW5lZCB8fCBldi51c2VyX2lkID09PSBudWxsID8gJycgOiBTdHJpbmcoZXYudXNlcl9pZClcblxuICBpZiAoZXYucG9zdF90eXBlID09PSAnbWVzc2FnZScgfHwgZXYucG9zdF90eXBlID09PSAnbWVzc2FnZV9zZW50Jykge1xuICAgIGlmIChldi5tZXNzYWdlX3R5cGUgPT09ICdncm91cCcgJiYgZ3JvdXBJZCAhPT0gJycpIHJldHVybiBgZ3JvdXA6JHtncm91cElkfWBcbiAgICBpZiAoZXYubWVzc2FnZV90eXBlID09PSAncHJpdmF0ZScgJiYgdXNlcklkICE9PSAnJykgcmV0dXJuIGBwcml2YXRlOiR7dXNlcklkfWBcbiAgICByZXR1cm4gbnVsbFxuICB9XG4gIGlmIChldi5wb3N0X3R5cGUgPT09ICdyZXF1ZXN0Jykge1xuICAgIGlmIChncm91cElkICE9PSAnJykgcmV0dXJuIGBncm91cDoke2dyb3VwSWR9YFxuICAgIGlmICh1c2VySWQgIT09ICcnKSByZXR1cm4gYHByaXZhdGU6JHt1c2VySWR9YFxuICAgIHJldHVybiBudWxsXG4gIH1cbiAgaWYgKGV2LnBvc3RfdHlwZSA9PT0gJ25vdGljZScpIHtcbiAgICBpZiAoZXYubm90aWNlX3R5cGUgPT09ICdncm91cF9yZWNhbGwnICYmIGdyb3VwSWQgIT09ICcnKSByZXR1cm4gYGdyb3VwOiR7Z3JvdXBJZH1gXG4gICAgaWYgKGV2Lm5vdGljZV90eXBlID09PSAnZnJpZW5kX3JlY2FsbCcgJiYgdXNlcklkICE9PSAnJykgcmV0dXJuIGBwcml2YXRlOiR7dXNlcklkfWBcbiAgICByZXR1cm4gbnVsbFxuICB9XG4gIHJldHVybiBudWxsXG59XG5cbi8qKlxuICogXHU1MjI0XHU2NUFEXHU2NjJGXHU0RTBEXHU2NjJGXHU2NzNBXHU1NjY4XHU0RUJBXHU4MUVBXHU1REYxXHU1M0QxXHU3Njg0XHVGRjA4XHU4MUVBXHU1REYxXHU1M0QxXHU3Njg0XHU0RTBEXHU1MTY1XHU1RTkzXHVGRjBDXHU5MDdGXHU1MTREXHU4MUVBXHU5NUVFXHU4MUVBXHU3QjU0XHVGRjA5XHUzMDAyXG4gKiBAcGFyYW0gZXYgXHU0RThCXHU0RUY2XHUzMDAyXG4gKiBAcGFyYW0gc2VsZlVpbiBcdTY3M0FcdTU2NjhcdTRFQkEgUVEgXHU1M0Y3XHUzMDAyXG4gKiBAcmV0dXJucyBcdTY2MkZcdTgxRUFcdTUzRDFcdTZEODhcdTYwNkZcdThGRDRcdTU2REUgdHJ1ZVx1MzAwMlxuICovXG5mdW5jdGlvbiBpc1NlbGYoZXY6IE9uZWJvdEV2ZW50LCBzZWxmVWluOiBzdHJpbmcpOiBib29sZWFuIHtcbiAgaWYgKGV2LnBvc3RfdHlwZSA9PT0gJ21lc3NhZ2Vfc2VudCcpIHJldHVybiB0cnVlXG4gIGlmIChzZWxmVWluID09PSAnJykgcmV0dXJuIGZhbHNlXG4gIHJldHVybiBTdHJpbmcoZXYudXNlcl9pZCA/PyAnJykgPT09IHNlbGZVaW4gfHwgU3RyaW5nKGV2LnNlbmRlcj8udXNlcl9pZCA/PyAnJykgPT09IHNlbGZVaW5cbn1cblxuLyoqXG4gKiBcdTUyMjRcdTY1QURcdTZEODhcdTYwNkZcdTY2MkZcdTU0MjZcdTRFM0FcdTdBN0FcdUZGMDhcdTZDQTFcdTY3MDlcdTZCQjVcdTMwMDFcdTRFNUZcdTZDQTFcdTY3MDlcdTUzOUZcdTU5Q0JcdTY1ODdcdTY3MkNcdUZGMDlcdTMwMDJcbiAqIEBwYXJhbSBldiBcdTRFOEJcdTRFRjZcdTMwMDJcbiAqIEByZXR1cm5zIFx1N0E3QVx1NkQ4OFx1NjA2Rlx1OEZENFx1NTZERSB0cnVlXHUzMDAyXG4gKi9cbmZ1bmN0aW9uIGlzRW1wdHkoZXY6IE9uZWJvdEV2ZW50KTogYm9vbGVhbiB7XG4gIGNvbnN0IGhhc1JhdyA9IHR5cGVvZiBldi5yYXdfbWVzc2FnZSA9PT0gJ3N0cmluZycgJiYgZXYucmF3X21lc3NhZ2UudHJpbSgpICE9PSAnJ1xuICBjb25zdCBtZXNzYWdlID0gZXYubWVzc2FnZVxuICBpZiAoQXJyYXkuaXNBcnJheShtZXNzYWdlKSkgcmV0dXJuIG1lc3NhZ2UubGVuZ3RoID09PSAwICYmICFoYXNSYXdcbiAgaWYgKHR5cGVvZiBtZXNzYWdlID09PSAnc3RyaW5nJykgcmV0dXJuIG1lc3NhZ2UudHJpbSgpID09PSAnJyAmJiAhaGFzUmF3XG4gIHJldHVybiBtZXNzYWdlID09PSB1bmRlZmluZWQgfHwgbWVzc2FnZSA9PT0gbnVsbCA/ICFoYXNSYXcgOiBmYWxzZVxufVxuXG4vKipcbiAqIFx1NTIxQlx1NUVGQVx1NEU4Qlx1NEVGNlx1NTE2NVx1NTNFM1x1MzAwMlxuICogQHBhcmFtIG9wdGlvbnMgXHU4OUMxIEluZ3Jlc3NPcHRpb25zXHUzMDAyXG4gKiBAcmV0dXJucyBcdTRFOEJcdTRFRjZcdTUxNjVcdTUzRTNcdUZGMDhvbkV2ZW50XHVGRjA5XHUzMDAyXG4gKi9cbmV4cG9ydCBmdW5jdGlvbiBjcmVhdGVJbmdyZXNzKG9wdGlvbnM6IEluZ3Jlc3NPcHRpb25zKTogSW5ncmVzcyB7XG4gIGNvbnN0IHsgYWNjZXNzLCBmZWVkLCBkaXNwYXRjaCwgc2VsZlVpbiwgbG9nIH0gPSBvcHRpb25zXG5cbiAgLyoqXG4gICAqIFx1NTkwNFx1NzQwNlx1NEUwMFx1Njc2MSByZXF1ZXN0XHVGRjFBXHU1M0VBXHU4NDNEXHU3NkQ4XHVGRjBDXHU0RTBEXHU4OUU2XHU1M0QxXHU0RUZCXHU0RjU1XHU4MUVBXHU1MkE4XHU1MkE4XHU0RjVDXHUzMDAyXG4gICAqIEBwYXJhbSBldiBcdTRFOEJcdTRFRjZcdTMwMDJcbiAgICogQHBhcmFtIGNoYXRJZCBcdTRGMUFcdThCREQgaWRcdTMwMDJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXG4gICAqL1xuICBmdW5jdGlvbiBoYW5kbGVSZXF1ZXN0KGV2OiBPbmVib3RFdmVudCwgY2hhdElkOiBzdHJpbmcpOiB2b2lkIHtcbiAgICBjb25zdCByZWMgPSB0b0ZlZWRSZWNvcmQoZXYsIGNoYXRJZCwgbnVsbCwgeyBzZWxmVWluIH0pXG4gICAgcmVjLnRleHQgPSBKU09OLnN0cmluZ2lmeShldilcbiAgICByZWMuc2VncyA9IFsncmVxdWVzdCddXG4gICAgcmVjLm1pZCA9IHR5cGVvZiBldi5mbGFnID09PSAnc3RyaW5nJyAmJiBldi5mbGFnICE9PSAnJyA/IGV2LmZsYWcgOiByZWMubWlkXG4gICAgZmVlZC5hcHBlbmQoW3JlY10pXG4gIH1cblxuICAvKipcbiAgICogXHU1OTA0XHU3NDA2IG5vdGljZVx1RkYxQVx1NTNFQVx1OEJBNFx1NjRBNFx1NTZERVx1RkYwQ1x1NTE3Nlx1NEY1OVx1NUZGRFx1NzU2NVx1MzAwMlxuICAgKiBAcGFyYW0gZXYgXHU0RThCXHU0RUY2XHUzMDAyXG4gICAqIEBwYXJhbSBjaGF0SWQgXHU0RjFBXHU4QkREIGlkXHUzMDAyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxuICAgKi9cbiAgZnVuY3Rpb24gaGFuZGxlTm90aWNlKGV2OiBPbmVib3RFdmVudCwgY2hhdElkOiBzdHJpbmcpOiB2b2lkIHtcbiAgICBpZiAoZXYubm90aWNlX3R5cGUgIT09ICdncm91cF9yZWNhbGwnICYmIGV2Lm5vdGljZV90eXBlICE9PSAnZnJpZW5kX3JlY2FsbCcpIHJldHVyblxuICAgIGNvbnN0IG1pZCA9IGV2Lm1lc3NhZ2VfaWQgPT09IHVuZGVmaW5lZCB8fCBldi5tZXNzYWdlX2lkID09PSBudWxsID8gJycgOiBTdHJpbmcoZXYubWVzc2FnZV9pZClcbiAgICBpZiAobWlkID09PSAnJykgcmV0dXJuXG4gICAgZmVlZC5tYXJrUmVjYWxsZWQoY2hhdElkLCBtaWQpXG4gIH1cblxuICAvKipcbiAgICogXHU0RThCXHU0RUY2XHU0RTNCXHU2RDQxXHU3QTBCXHVGRjFBXHU4OUUzXHU2NzkwXHU0RjFBXHU4QkREIFx1MjE5MiBcdTY3NDNcdTk2NTBcdTk1RjggXHUyMTkyIFx1Nzg2Q1x1OEZDN1x1NkVFNCBcdTIxOTIgXHU4NDNEXHU3NkQ4IFx1MjE5MiBcdTUyMDZcdTUzRDFcdTMwMDJcbiAgICogQHBhcmFtIGV2IFx1NEU4Qlx1NEVGNlx1MzAwMlxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcbiAgICovXG4gIGZ1bmN0aW9uIGhhbmRsZShldjogT25lYm90RXZlbnQpOiB2b2lkIHtcbiAgICBjb25zdCBjaGF0SWQgPSBjaGF0SWRPZihldilcbiAgICBpZiAoY2hhdElkID09PSBudWxsKSByZXR1cm5cbiAgICBpZiAoIWFjY2Vzcy5jYW5SZWFkKGNoYXRJZCkpIHJldHVyblxuXG4gICAgaWYgKGV2LnBvc3RfdHlwZSA9PT0gJ25vdGljZScpIHtcbiAgICAgIGhhbmRsZU5vdGljZShldiwgY2hhdElkKVxuICAgICAgcmV0dXJuXG4gICAgfVxuICAgIGlmIChldi5wb3N0X3R5cGUgPT09ICdyZXF1ZXN0Jykge1xuICAgICAgaGFuZGxlUmVxdWVzdChldiwgY2hhdElkKVxuICAgICAgcmV0dXJuXG4gICAgfVxuICAgIGlmIChldi5wb3N0X3R5cGUgIT09ICdtZXNzYWdlJyAmJiBldi5wb3N0X3R5cGUgIT09ICdtZXNzYWdlX3NlbnQnKSByZXR1cm5cbiAgICBpZiAoaXNTZWxmKGV2LCBzZWxmVWluKSB8fCBpc0VtcHR5KGV2KSkgcmV0dXJuXG5cbiAgICBjb25zdCByZWMgPSB0b0ZlZWRSZWNvcmQoZXYsIGNoYXRJZCwgbnVsbCwgeyBzZWxmVWluIH0pXG4gICAgLy8gXHU1RTQyXHU3QjQ5XHU1NDdEXHU0RTJEXHVGRjA4XHU5MUNEXHU1OTBEXHU2Mjk1XHU5MDEyXHVGRjA5XHU0RTBEXHU1MThEXHU1MjA2XHU1M0QxXHVGRjBDXHU5MDdGXHU1MTREXHU0RTBCXHU2RTM4XHU2MjhBXHU1NDBDXHU0RTAwXHU2NzYxXHU1OTA0XHU3NDA2XHU0RTI0XHU2QjIxXG4gICAgaWYgKGZlZWQuYXBwZW5kKFtyZWNdKSA+IDApIGRpc3BhdGNoKHJlYylcbiAgfVxuXG4gIHJldHVybiB7XG4gICAgb25FdmVudChldjogT25lYm90RXZlbnQpOiB2b2lkIHtcbiAgICAgIHRyeSB7XG4gICAgICAgIGhhbmRsZShldilcbiAgICAgIH0gY2F0Y2ggKGVycm9yKSB7XG4gICAgICAgIGxvZz8ud2FybihgXHU0RThCXHU0RUY2XHU1MTY1XHU1M0UzXHU1OTA0XHU3NDA2XHU1OTMxXHU4RDI1XHVGRjFBJHtlcnJvciBpbnN0YW5jZW9mIEVycm9yID8gZXJyb3IubWVzc2FnZSA6IFN0cmluZyhlcnJvcil9YClcbiAgICAgIH1cbiAgICB9LFxuICB9XG59XG4iLCAiLy8gTHVtYSBcdTAwQjcgXHU2MTFGXHU3N0U1XHU1QzQyXHU4RkQwXHU4ODRDXHU2NUY2XHU4OEM1XHU5MTREXHVGRjFBXHU2MjhBXHU2NzQzXHU5NjUwIC8gZmVlZCAvIFx1NkUzOFx1NjgwNyAvIFx1N0YzQVx1NTNFMyAvIFx1NTZERVx1ODg2NSAvIFx1NEU4Qlx1NEVGNlx1NTE2NVx1NTNFM1x1NEUzMlx1NjIxMFx1NEUwMFx1NEUyQVx1NTM1NVx1NEY4QlxuLy9cbi8vIFx1OEZEOVx1NjYyRlx1NkI2NVx1OUFBNCA3IFx1NzY4NFx1NjcwMFx1NUMwRlx1ODhDNVx1OTE0RFx1NUM0Mlx1RkYwOFx1NUI4Q1x1NjU3NFx1NUJCRlx1NEUzQlx1ODhDNVx1OTE0RFx1NTcyOFx1NTQwRVx1N0VFRFx1NkI2NVx1OUFBNFx1RkYwOVx1RkYxQVxuLy8gICAtIFx1OERFRlx1NzUzMVx1NUM0Mlx1NTNFQVx1NjJGRlx1OEZEOVx1NEUwMFx1NEUyQVx1NTFGQVx1NTNFM1x1RkYwQ1x1NEUwRFx1NTE3M1x1NUZDM1x1NEUwQlx1OTc2Mlx1NTQwNCBzdG9yZSBcdTYwMEVcdTRFNDhcdTVFRkFcdUZGMUJcbi8vICAgLSBncmFudFJlYWQgXHU4RkQ0XHU1NkRFIGNoYW5nZWQ6dHJ1ZSBcdTY1RjZcdTdBQ0JcdTUyM0JcdTYyOEFcdTRGMUFcdThCRERcdTYzOTJcdThGREJcdTU2REVcdTg4NjVcdTk2MUZcdTUyMTdcdUZGMDhcdThGRDlcdTRFMDBcdTZCNjVcdTU3MjhcdThGRDlcdTkxQ0NcdTYzQTVcdUZGMDlcdUZGMUJcbi8vICAgLSBcdTU2REVcdTg4NjVcdThGREJcdTVFQTZcdTY1MzZcdTYyMTBcdTRFMDBcdTRFRkRcdTUxODVcdTVCNThcdTVGRUJcdTcxNjdcdUZGMENcdTk3NjJcdTY3N0ZcdThGNkVcdThCRTIgL2JhY2tmaWxsIFx1NUMzMVx1ODBGRFx1NzcwQlx1NTIzMFx1MzAwQ1x1NkI2M1x1NTcyOFx1NTQwQ1x1NkI2NVx1RkYxQWRvbmUvdG90YWxcdTMwMERcdUZGMUJcbi8vICAgLSBcdTYzMDlcdTRGMUFcdThCRERcdTZFMDVcdTk2NjRcdTdFREZcdTRFMDBcdThENzBcdThGRDlcdTkxQ0NcdUZGMUFmZWVkIFx1ODg0QyArIFx1NkUzOFx1NjgwNyArIFx1N0YzQVx1NTNFM1x1NEUwMFx1OEQ3N1x1NTIyMFx1RkYwQ1x1NUU3Nlx1NTE5OVx1NEUwMFx1Njc2MSBhdWRpdCBcdTc1NTlcdTc1RDVcdTMwMDJcblxuaW1wb3J0IHR5cGUgeyBMb2dTaW5rIH0gZnJvbSAnLi4vY29yZS9sb2dnZXIuanMnXG5pbXBvcnQgeyByZWRhY3QgfSBmcm9tICcuLi9jb3JlL3JlZGFjdC5qcydcbmltcG9ydCB7IGRhdGFEaXIgYXMgbHVtYURhdGFEaXIgfSBmcm9tICcuLi9jb3JlL3N0b3JlLmpzJ1xuaW1wb3J0IHsgY3JlYXRlQWNjZXNzU3RvcmUgfSBmcm9tICcuLi9jb3JlL3N0b3JlL2FjY2Vzcy5qcydcbmltcG9ydCB0eXBlIHsgQWNjZXNzU3RvcmUsIENoYXRQZXJtcyB9IGZyb20gJy4uL2NvcmUvc3RvcmUvYWNjZXNzLmpzJ1xuaW1wb3J0IHR5cGUgeyBIaXN0b3J5TXNnIH0gZnJvbSAnLi4vb25lYm90L2hpc3RvcnkuanMnXG5pbXBvcnQgeyBjcmVhdGVBdWRpdCB9IGZyb20gJy4vYXVkaXQuanMnXG5pbXBvcnQgdHlwZSB7IEF1ZGl0U3RvcmUgfSBmcm9tICcuL2F1ZGl0LmpzJ1xuaW1wb3J0IHsgY3JlYXRlQmFja2ZpbGxXb3JrZXIgfSBmcm9tICcuL2JhY2tmaWxsLmpzJ1xuaW1wb3J0IHR5cGUgeyBCYWNrZmlsbFByb2dyZXNzLCBCYWNrZmlsbFJlYXNvbiwgQmFja2ZpbGxXb3JrZXIgfSBmcm9tICcuL2JhY2tmaWxsLmpzJ1xuaW1wb3J0IHsgb3BlbkN1cnNvcnMsIG9wZW5HYXBzIH0gZnJvbSAnLi9jdXJzb3JzLmpzJ1xuaW1wb3J0IHR5cGUgeyBDdXJzb3JTdG9yZSwgR2FwU3RvcmUgfSBmcm9tICcuL2N1cnNvcnMuanMnXG5pbXBvcnQgeyBvcGVuRmVlZCB9IGZyb20gJy4vZmVlZC5qcydcbmltcG9ydCB0eXBlIHsgRmVlZCB9IGZyb20gJy4vZmVlZC5qcydcbmltcG9ydCB7IGNyZWF0ZUluZ3Jlc3MgfSBmcm9tICcuL2luZ3Jlc3MuanMnXG5pbXBvcnQgdHlwZSB7IEluZ3Jlc3MgfSBmcm9tICcuL2luZ3Jlc3MuanMnXG5pbXBvcnQgdHlwZSB7IEZlZWRSZWNvcmQgfSBmcm9tICcuL3R5cGVzLmpzJ1xuXG4vKiogXHU5NzYyXHU2NzdGXHU0RTBBXHU4OTgxXHU3NzBCXHU3Njg0XHU1NkRFXHU4ODY1XHU4RkRCXHU1RUE2XHU1RkVCXHU3MTY3XHUzMDAyICovXG5leHBvcnQgaW50ZXJmYWNlIEJhY2tmaWxsVmlldyB7XG4gIC8qKiBcdTZCNjNcdTU3MjhcdTU2REVcdTg4NjVcdTc2ODRcdTRGMUFcdThCRERcdTRFMEVcdThGREJcdTVFQTZcdUZGMUJcdTdBN0FcdTk1RjJcdTY1RjZcdTRFM0EgbnVsbFx1MzAwMiAqL1xuICBjdXJyZW50OiB7IGNoYXRJZDogc3RyaW5nOyBkb25lOiBudW1iZXI7IHRvdGFsOiBudW1iZXIgfSB8IG51bGxcbiAgLyoqIFx1NURGMlx1NTE2NVx1OTYxRlx1NEY0Nlx1OEZEOFx1NkNBMVx1OEREMVx1NUI4Q1x1NzY4NFx1NEY1Q1x1NEUxQVx1NjU3MFx1RkYwOFx1NTQyQlx1NkI2M1x1NTcyOFx1OEREMVx1NzY4NFx1RkYwOVx1MzAwMiAqL1xuICBwZW5kaW5nOiBudW1iZXJcbiAgLyoqIFx1NjcwMFx1OEZEMVx1NEUwMFx1NkIyMVx1NTZERVx1ODg2NVx1NUI4Q1x1NjIxMFx1NzY4NFx1NEYxQVx1OEJERFx1RkYxQlx1NEUwMFx1NkIyMVx1OTBGRFx1NkNBMVx1OEREMVx1OEZDN1x1NjVGNlx1NEUzQSBudWxsXHUzMDAyICovXG4gIGxhc3Q6IHsgY2hhdElkOiBzdHJpbmc7IGF0OiBudW1iZXIgfSB8IG51bGxcbn1cblxuLyoqIFx1NjUzOVx1Njc0M1x1OTY1MFx1NzY4NFx1N0VEM1x1Njc5Q1x1RkYwOFx1NzZGNFx1NjNBNVx1N0VEOVx1OTc2Mlx1Njc3Rlx1NjNBNVx1NTNFM1x1NUY1M1x1NTRDRFx1NUU5NFx1NEY1M1x1RkYwOVx1MzAwMiAqL1xuZXhwb3J0IGludGVyZmFjZSBBY2Nlc3NDaGFuZ2Uge1xuICAvKiogXHU0RjFBXHU4QkREIGlkXHUzMDAyICovXG4gIGNoYXRJZDogc3RyaW5nXG4gIC8qKiBcdTY1MzlcdTVCOENcdTRFNEJcdTU0MEVcdTc2ODRcdThCRkJcdTY3NDNcdTk2NTBcdTMwMDIgKi9cbiAgcmVhZDogYm9vbGVhblxuICAvKiogXHU2NTM5XHU1QjhDXHU0RTRCXHU1NDBFXHU3Njg0XHU1MTk5XHU2NzQzXHU5NjUwXHUzMDAyICovXG4gIHdyaXRlOiBib29sZWFuXG4gIC8qKiBcdTY3MkNcdTZCMjFcdTY2MkZcdTU0MjZcdTc3MUZcdTc2ODRcdTY1MzlcdTRFODZcdTY3NDNcdTk2NTBcdUZGMDhcdTkxQ0RcdTU5MERcdTYzODhcdTRFODhcdTRFM0EgZmFsc2VcdUZGMDlcdTMwMDIgKi9cbiAgY2hhbmdlZDogYm9vbGVhblxuICAvKiogXHU2NjJGXHU1NDI2XHU1NkUwXHU2QjY0XHU1NDJGXHU1MkE4XHU0RTg2XHU1Mzg2XHU1M0YyXHU1NkRFXHU4ODY1XHUzMDAyICovXG4gIGJhY2tmaWxsU3RhcnRlZDogYm9vbGVhblxuICAvKiogXHU1QjhDXHU2NTc0XHU2NzQzXHU5NjUwXHU4QkIwXHU1RjU1XHVGRjA4XHU1NDJCXHU2Mzg4XHU0RTg4IC8gXHU2NEE0XHU5NTAwXHU2NUY2XHU1MjNCXHVGRjA5XHUzMDAyICovXG4gIHBlcm1zOiBDaGF0UGVybXNcbn1cblxuLyoqIFx1NjMwOVx1NEYxQVx1OEJERFx1NkUwNVx1OTY2NFx1NzY4NFx1N0VEM1x1Njc5Q1x1MzAwMiAqL1xuZXhwb3J0IGludGVyZmFjZSBSZW1vdmVSZXN1bHQge1xuICAvKiogXHU0RjFBXHU4QkREIGlkXHUzMDAyICovXG4gIGNoYXRJZDogc3RyaW5nXG4gIC8qKiBcdTUyMjBcdTYzODlcdTc2ODRcdTZEODhcdTYwNkZcdTY3NjFcdTY1NzBcdTMwMDIgKi9cbiAgcmVtb3ZlZDogbnVtYmVyXG4gIC8qKiBcdTZFMzhcdTY4MDdcdTY2MkZcdTU0MjZcdTRFMDBcdTVFNzZcdTUyMjBcdTk2NjRcdTMwMDIgKi9cbiAgY3Vyc29yczogYm9vbGVhblxuICAvKiogXHU1MjIwXHU2Mzg5XHU3Njg0XHU3RjNBXHU1M0UzXHU2NzYxXHU2NTcwXHUzMDAyICovXG4gIGdhcHM6IG51bWJlclxufVxuXG4vKiogXHU1MjFCXHU1RUZBXHU4RkQwXHU4ODRDXHU2NUY2XHU5NzAwXHU4OTgxXHU3Njg0XHU0RjlEXHU4RDU2XHUzMDAyICovXG5leHBvcnQgaW50ZXJmYWNlIEZlZWRSdW50aW1lT3B0aW9ucyB7XG4gIC8qKiBcdTYzRDJcdTRFRjZcdTY1NzBcdTYzNkVcdTY4MzlcdTc2RUVcdTVGNTVcdUZGMUJcdTRFMERcdTRGMjBcdTc1Mjggc3RvcmUudHMgXHU3Njg0IGRhdGFEaXIoKVx1RkYwOFx1NTNENyBMVU1BX0RBVEFfRElSIFx1NUY3MVx1NTRDRFx1RkYwOVx1MzAwMiAqL1xuICBkYXRhRGlyPzogc3RyaW5nXG4gIC8qKiBcdTRFM0JcdTRFQkEgUVEgXHU1M0Y3XHVGRjFBXHU0RTNCXHU0RUJBXHU3OUMxXHU4MDRBXHU2MDUyXHU4QkZCXHU1MTk5XHUzMDAxXHU0RTBEXHU4NDNEIGFjY2Vzcy5qc29uXHUzMDAyICovXG4gIG93bmVyVWluOiBzdHJpbmdcbiAgLyoqIFx1NjczQVx1NTY2OFx1NEVCQSBRUSBcdTUzRjdcdUZGMUFcdTc4NkNcdThGQzdcdTZFRTRcdTgxRUFcdTUzRDFcdTZEODhcdTYwNkZcdTMwMDFcdTUyMjRcdTVCOUEgYXRCb3RcdTMwMDIgKi9cbiAgc2VsZlVpbjogc3RyaW5nXG4gIC8qKiBcdTUzRDZcdTVGNTNcdTUyNERcdTY1RjZcdTUyM0JcdUZGMENcdTlFRDhcdThCQTQgRGF0ZS5ub3dcdUZGMUJcdTZENEJcdThCRDVcdTZDRThcdTUxNjVcdTUwNDdcdTY1RjZcdTk0OUZcdTMwMDIgKi9cbiAgbm93PzogKCkgPT4gbnVtYmVyXG4gIC8qKiBcdTY1RTVcdTVGRDdcdTUxRkFcdTUzRTNcdTMwMDIgKi9cbiAgbG9nPzogTG9nU2lua1xuICAvKiogXHU2MkM5XHU0RTAwXHU5ODc1XHU1Mzg2XHU1M0YyXHVGRjFCXHU4RkRFXHU2M0E1XHU1QzQyXHU2M0E1XHU1OTdEXHU1NDBFXHU3NTMxXHU4OEM1XHU5MTREXHU1QzQyXHU2Q0U4XHU1MTY1XHVGRjBDXHU0RTBEXHU0RjIwXHU2NUY2XHU1NkRFXHU4ODY1XHU1M0VBXHU4QkIwXHU2NUU1XHU1RkQ3XHUzMDAyICovXG4gIGZldGNoPzogKGNoYXRJZDogc3RyaW5nLCBwYWdlOiB7IHNlcT86IG51bWJlcjsgY291bnQ6IG51bWJlciB9KSA9PiBQcm9taXNlPEhpc3RvcnlNc2dbXT5cbiAgLyoqIFx1NkJDRlx1NzlDRFx1NTZERVx1ODg2NVx1NTM5Rlx1NTZFMFx1NzY4NFx1NkIyMVx1NjU3MFx1NEUwQVx1OTY1MFx1RkYwQ1x1OUVEOFx1OEJBNCA1MDAgLyAyMDAgLyA1MFx1MzAwMiAqL1xuICBsaW1pdHM/OiBSZWNvcmQ8QmFja2ZpbGxSZWFzb24sIG51bWJlcj5cbiAgLyoqIFx1NTM1NVx1OTg3NVx1Njc2MVx1NjU3MFx1RkYwQ1x1OUVEOFx1OEJBNCA1MFx1MzAwMiAqL1xuICBwYWdlU2l6ZT86IG51bWJlclxuICAvKiogXHU3NkY4XHU5MEJCXHU0RTI0XHU2QjIxXHU4QkY3XHU2QzQyXHU0RTRCXHU5NUY0XHU3Njg0XHU3QjQ5XHU1Rjg1XHVGRjBDXHU5RUQ4XHU4QkE0IDUwMG1zXHUzMDAyICovXG4gIHJlcXVlc3RJbnRlcnZhbE1zPzogbnVtYmVyXG4gIC8qKiBcdTdCNDlcdTVGODVcdTVCOUVcdTczQjBcdUZGMUJcdTZENEJcdThCRDVcdTZDRThcdTUxNjVcdTMwMENcdTUzRUFcdTYzQThcdThGREJcdTUwNDdcdTY1RjZcdTk0OUZcdTMwMERcdTc2ODRcdTcyNDhcdTY3MkNcdTMwMDIgKi9cbiAgc2xlZXA/OiAobXM6IG51bWJlcikgPT4gUHJvbWlzZTx2b2lkPlxuICAvKiogXHU4NDNEXHU3NkQ4XHU1NDBFXHU3Njg0XHU1MjA2XHU1M0QxXHU1MUZBXHU1M0UzXHVGRjA4U2lnbmFsIC8gXHU0RjFBXHU4QkREXHU4REVGXHU3NTMxXHU3Njg0XHU2MzAyXHU3MEI5XHVGRjA5XHVGRjFCXHU5RUQ4XHU4QkE0XHU0RUMwXHU0RTQ4XHU5MEZEXHU0RTBEXHU1MDVBXHUzMDAyICovXG4gIGRpc3BhdGNoPzogKHJlYzogRmVlZFJlY29yZCkgPT4gdm9pZFxufVxuXG4vKiogXHU4RkQwXHU4ODRDXHU2NUY2XHU1MUZBXHU1M0UzXHVGRjFBXHU4REVGXHU3NTMxXHU0RTBFXHU5NzYyXHU2NzdGXHU1M0VBXHU4QkE0XHU4RkQ5XHU0RTAwXHU1QzQyXHUzMDAyICovXG5leHBvcnQgaW50ZXJmYWNlIEZlZWRSdW50aW1lIHtcbiAgLyoqIFx1Njc0M1x1OTY1MFx1NzBFRFx1ODg2OFx1MzAwMiAqL1xuICBhY2Nlc3M6IEFjY2Vzc1N0b3JlXG4gIC8qKiBcdTZEODhcdTYwNkZcdTVCNThcdTUwQThcdTMwMDIgKi9cbiAgZmVlZDogRmVlZFxuICAvKiogXHU2RTM4XHU2ODA3XHUzMDAyICovXG4gIGN1cnNvcnM6IEN1cnNvclN0b3JlXG4gIC8qKiBcdTdGM0FcdTUzRTNcdTMwMDIgKi9cbiAgZ2FwczogR2FwU3RvcmVcbiAgLyoqIFx1NjU0Rlx1NjExRlx1NTJBOFx1NEY1Q1x1NzU1OVx1NzVENVx1MzAwMiAqL1xuICBhdWRpdDogQXVkaXRTdG9yZVxuICAvKiogXHU1NkRFXHU4ODY1XHU5NjFGXHU1MjE3XHUzMDAyICovXG4gIGJhY2tmaWxsOiBCYWNrZmlsbFdvcmtlclxuICAvKiogXHU0RThCXHU0RUY2XHU1MTY1XHU1M0UzXHVGRjA4XHU4RkRFXHU2M0E1XHU1QzQyXHU2M0E1XHU0RTBBXHU1NDBFXHU3NTMxXHU1QjgzXHU1NTgyXHU0RThCXHU0RUY2XHVGRjA5XHUzMDAyICovXG4gIGluZ3Jlc3M6IEluZ3Jlc3NcbiAgLyoqIFx1NjM5Mlx1NEUwMFx1NkIyMSByZXN0YXJ0IFx1NTZERVx1ODg2NVx1RkYwOFx1NEUzQlx1NEVCQVx1NzlDMVx1ODA0QSArIFx1NURGMlx1NjM4OFx1Njc0M1x1NEYxQVx1OEJERFx1RkYwOVx1RkYwQ1x1ODg2NVx1NEUwQSBEU0ggXHU1MTczXHU5NUVEXHU2NzFGXHU5NUY0XHU3Njg0XHU2RDg4XHU2MDZGXHVGRjFCXHU1M0VGXHU5MUNEXHU1OTBEXHU4QzAzXHU3NTI4XHVGRjBDXHU1RTQyXHU3QjQ5XHU5NzYwIGZlZWQgXHU0RTBFXHU2RTM4XHU2ODA3XHUzMDAyICovXG4gIHN0YXJ0KCk6IHZvaWRcbiAgLyoqIFx1NjUzOVx1OEJGQiAvIFx1NTE5OVx1Njc0M1x1OTY1MFx1RkYxQlx1NjM4OFx1NEU4OFx1OEJGQlx1Njc0M1x1OTY1MFx1NEUxNFx1NzcxRlx1NzY4NFx1NTNEOFx1NjZGNFx1NjVGNlx1ODFFQVx1NTJBOFx1NjM5Mlx1NTZERVx1ODg2NVx1MzAwMiAqL1xuICBzZXRBY2Nlc3MoY2hhdElkOiBzdHJpbmcsIHBhdGNoOiB7IHJlYWQ/OiBib29sZWFuOyB3cml0ZT86IGJvb2xlYW4gfSk6IEFjY2Vzc0NoYW5nZVxuICAvKiogXHU1M0Q2XHU1NkRFXHU4ODY1XHU4RkRCXHU1RUE2XHU1RkVCXHU3MTY3XHVGRjA4XHU5NzYyXHU2NzdGXHU4RjZFXHU4QkUyXHVGRjA5XHUzMDAyICovXG4gIGJhY2tmaWxsU3RhdGUoKTogQmFja2ZpbGxWaWV3XG4gIC8qKiBcdTYzMDlcdTRGMUFcdThCRERcdTZFMDVcdTk2NjRcdTZEODhcdTYwNkZcdTMwMDFcdTZFMzhcdTY4MDdcdTMwMDFcdTdGM0FcdTUzRTNcdTVFNzZcdTc1NTlcdTc1RDVcdTMwMDIgKi9cbiAgcmVtb3ZlQ2hhdChjaGF0SWQ6IHN0cmluZywgdmlhPzogc3RyaW5nKTogUHJvbWlzZTxSZW1vdmVSZXN1bHQ+XG4gIC8qKiBcdTdCNDlcdTU2REVcdTg4NjVcdTk2MUZcdTUyMTdcdThERDFcdTVCOENcdUZGMDhcdTZENEJcdThCRDVcdTRFMEVcdTUzNzhcdThGN0RcdTY1RjZcdTc1MjhcdUZGMDlcdTMwMDIgKi9cbiAgaWRsZSgpOiBQcm9taXNlPHZvaWQ+XG4gIC8qKiBcdTVGM0FcdTUyMzYgZmx1c2ggXHU1RTc2XHU1MDVDXHU1QjlBXHU2NUY2XHU1NjY4XHVGRjA4XHU2MzAyXHU1QkJGXHU0RTNCXHU3NTFGXHU1NDdEXHU1NDY4XHU2NzFGXHVGRjA5XHUzMDAyICovXG4gIGNsb3NlKCk6IFByb21pc2U8dm9pZD5cbn1cblxuLyoqIFx1NTZERVx1ODg2NVx1NEUwQVx1OTY1MFx1OUVEOFx1OEJBNFx1NTAzQ1x1RkYxQVx1OTk5Nlx1NkIyMVx1NjM4OFx1NEU4OCAvIFx1NUYwMFx1NjczQVx1ODg2NVx1OUY1MCAvIFx1OTFDRFx1OEZERVx1ODg2NVx1OUY1MFx1MzAwMiAqL1xuY29uc3QgREVGQVVMVF9MSU1JVFM6IFJlY29yZDxCYWNrZmlsbFJlYXNvbiwgbnVtYmVyPiA9IHsgZ3JhbnQ6IDUwMCwgcmVzdGFydDogMjAwLCByZWNvbm5lY3Q6IDUwIH1cblxuLyoqXG4gKiBcdTY3ODRcdTkwMjBcdThGRDBcdTg4NENcdTY1RjZcdUZGMUFcdTYyNDBcdTY3MDkgc3RvcmUgXHU1MTcxXHU3NTI4XHU0RTAwXHU0RTJBXHU2NTcwXHU2MzZFXHU3NkVFXHU1RjU1XHU0RTBFXHU2NUY2XHU5NDlGXHUzMDAyXG4gKiBAcGFyYW0gb3B0aW9ucyBcdTg5QzEgRmVlZFJ1bnRpbWVPcHRpb25zXHUzMDAyXG4gKiBAcmV0dXJucyBcdThGRDBcdTg4NENcdTY1RjZcdTUxRkFcdTUzRTNcdTMwMDJcbiAqL1xuZXhwb3J0IGZ1bmN0aW9uIGNyZWF0ZUZlZWRSdW50aW1lKG9wdGlvbnM6IEZlZWRSdW50aW1lT3B0aW9ucyk6IEZlZWRSdW50aW1lIHtcbiAgY29uc3Qgbm93ID0gb3B0aW9ucy5ub3cgPz8gRGF0ZS5ub3dcbiAgY29uc3QgbG9nID0gb3B0aW9ucy5sb2dcbiAgY29uc3QgZGlyID0gb3B0aW9ucy5kYXRhRGlyID8/IGx1bWFEYXRhRGlyKClcblxuICBjb25zdCBhY2Nlc3MgPSBjcmVhdGVBY2Nlc3NTdG9yZSh7IGRhdGFEaXI6IGRpciwgb3duZXJVaW46IG9wdGlvbnMub3duZXJVaW4sIG5vdywgbG9nIH0pXG4gIGNvbnN0IGZlZWQgPSBvcGVuRmVlZCh7IGRhdGFEaXI6IGRpciwgbm93LCBsb2cgfSlcbiAgY29uc3QgY3Vyc29ycyA9IG9wZW5DdXJzb3JzKHsgZGF0YURpcjogZGlyLCBsb2cgfSlcbiAgY29uc3QgZ2FwcyA9IG9wZW5HYXBzKHsgZGF0YURpcjogZGlyLCBsb2cgfSlcbiAgY29uc3QgYXVkaXQgPSBjcmVhdGVBdWRpdCh7IGRhdGFEaXI6IGRpciwgbm93LCBsb2cgfSlcblxuICAvKiogXHU2QjYzXHU1NzI4XHU4REQxXHU3Njg0XHU0RjFBXHU4QkREXHU4RkRCXHU1RUE2XHVGRjFCXHU3QTdBXHU5NUYyXHU2NUY2XHU0RTNBIG51bGxcdTMwMDIgKi9cbiAgbGV0IGN1cnJlbnQ6IHsgY2hhdElkOiBzdHJpbmc7IGRvbmU6IG51bWJlcjsgdG90YWw6IG51bWJlciB9IHwgbnVsbCA9IG51bGxcbiAgLyoqIFx1NURGMlx1NTE2NVx1OTYxRlx1NEY0Nlx1OEZEOFx1NkNBMVx1OEREMVx1NUI4Q1x1NzY4NFx1NEY1Q1x1NEUxQVx1NjU3MFx1MzAwMiAqL1xuICBsZXQgcGVuZGluZyA9IDBcbiAgLyoqIFx1NjcwMFx1OEZEMVx1NEUwMFx1NkIyMVx1NTZERVx1ODg2NVx1NUI4Q1x1NjIxMFx1NzY4NFx1NEYxQVx1OEJERFx1MzAwMiAqL1xuICBsZXQgbGFzdDogeyBjaGF0SWQ6IHN0cmluZzsgYXQ6IG51bWJlciB9IHwgbnVsbCA9IG51bGxcblxuICBjb25zdCBiYWNrZmlsbCA9IGNyZWF0ZUJhY2tmaWxsV29ya2VyKHtcbiAgICBmZWVkLFxuICAgIGN1cnNvcnMsXG4gICAgZ2FwcyxcbiAgICBmZXRjaDpcbiAgICAgIG9wdGlvbnMuZmV0Y2ggPz9cbiAgICAgIChhc3luYyAoKSA9PiB7XG4gICAgICAgIHRocm93IG5ldyBFcnJvcignT25lQm90IFx1N0Y1MVx1NTE3M1x1OEZEOFx1NkNBMVx1NjNBNVx1NTE2NVx1RkYwQ1x1NTZERVx1ODg2NVx1NjY4Mlx1NEUwRFx1NTNFRlx1NzUyOCcpXG4gICAgICB9KSxcbiAgICBsaW1pdHM6IG9wdGlvbnMubGltaXRzID8/IERFRkFVTFRfTElNSVRTLFxuICAgIHBhZ2VTaXplOiBvcHRpb25zLnBhZ2VTaXplLFxuICAgIHJlcXVlc3RJbnRlcnZhbE1zOiBvcHRpb25zLnJlcXVlc3RJbnRlcnZhbE1zLFxuICAgIHNsZWVwOiBvcHRpb25zLnNsZWVwLFxuICAgIG5vdyxcbiAgICBzZWxmVWluOiBvcHRpb25zLnNlbGZVaW4sXG4gICAgbG9nLFxuICB9KVxuXG4gIGJhY2tmaWxsLm9uUHJvZ3Jlc3MoKHByb2dyZXNzOiBCYWNrZmlsbFByb2dyZXNzKTogdm9pZCA9PiB7XG4gICAgY3VycmVudCA9IHsgY2hhdElkOiBwcm9ncmVzcy5jaGF0SWQsIGRvbmU6IHByb2dyZXNzLmRvbmUsIHRvdGFsOiBwcm9ncmVzcy50b3RhbCB9XG4gIH0pXG4gIGJhY2tmaWxsLm9uRG9uZSgoZG9uZSk6IHZvaWQgPT4ge1xuICAgIHBlbmRpbmcgPSBNYXRoLm1heCgwLCBwZW5kaW5nIC0gMSlcbiAgICBpZiAoY3VycmVudD8uY2hhdElkID09PSBkb25lLmNoYXRJZCkgY3VycmVudCA9IG51bGxcbiAgICBsYXN0ID0geyBjaGF0SWQ6IGRvbmUuY2hhdElkLCBhdDogbm93KCkgfVxuICB9KVxuXG4gIGNvbnN0IGluZ3Jlc3MgPSBjcmVhdGVJbmdyZXNzKHtcbiAgICBhY2Nlc3MsXG4gICAgZmVlZCxcbiAgICBkaXNwYXRjaDogb3B0aW9ucy5kaXNwYXRjaCA/PyAoKCkgPT4ge30pLFxuICAgIHNlbGZVaW46IG9wdGlvbnMuc2VsZlVpbixcbiAgICBsb2csXG4gIH0pXG5cbiAgLyoqXG4gICAqIFx1NjI4QVx1NEYxQVx1OEJERFx1NjM5Mlx1OEZEQlx1NTZERVx1ODg2NVx1OTYxRlx1NTIxN1x1RkYwQ1x1NUU3Nlx1OEJCMFx1OEQyNlx1N0I0OVx1NUI4M1x1N0VEM1x1Njc1Rlx1MzAwMlxuICAgKiBAcGFyYW0gY2hhdElkIFx1NEYxQVx1OEJERCBpZFx1MzAwMlxuICAgKiBAcGFyYW0gcmVhc29uIFx1NTZERVx1ODg2NVx1NTM5Rlx1NTZFMFx1MzAwMlxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcbiAgICovXG4gIGZ1bmN0aW9uIGVucXVldWVCYWNrZmlsbChjaGF0SWQ6IHN0cmluZywgcmVhc29uOiBCYWNrZmlsbFJlYXNvbik6IHZvaWQge1xuICAgIHBlbmRpbmcgKz0gMVxuICAgIGJhY2tmaWxsLmVucXVldWUoeyBjaGF0SWQsIHJlYXNvbiB9KVxuICB9XG5cbiAgLyoqXG4gICAqIFx1NTNENlx1NjdEMFx1NEYxQVx1OEJERFx1NzY4NFx1NUI4Q1x1NjU3NFx1Njc0M1x1OTY1MFx1RkYxQlx1NkNBMVx1NjcwOVx1OEJCMFx1NUY1NVx1NjVGNlx1NjMwOVx1OUVEOFx1OEJBNFx1NTAzQyArIFx1NUY1M1x1NEUwQlx1NUYwMFx1NTE3M1x1NjJGQ1x1NEUwMFx1NjgzQ1x1MzAwMlxuICAgKiBAcGFyYW0gY2hhdElkIFx1NEYxQVx1OEJERCBpZFx1MzAwMlxuICAgKiBAcmV0dXJucyBcdTY3NDNcdTk2NTBcdThCQjBcdTVGNTVcdTMwMDJcbiAgICovXG4gIGZ1bmN0aW9uIHBlcm1zT2YoY2hhdElkOiBzdHJpbmcpOiBDaGF0UGVybXMge1xuICAgIGNvbnN0IGZvdW5kID0gYWNjZXNzLmxpc3QoKS5maW5kKChpdGVtKSA9PiBpdGVtLmNoYXRJZCA9PT0gY2hhdElkKVxuICAgIGlmIChmb3VuZCkge1xuICAgICAgcmV0dXJuIHtcbiAgICAgICAgcmVhZDogZm91bmQucmVhZCxcbiAgICAgICAgd3JpdGU6IGZvdW5kLndyaXRlLFxuICAgICAgICByZWFkR3JhbnRlZEF0OiBmb3VuZC5yZWFkR3JhbnRlZEF0LFxuICAgICAgICB3cml0ZUdyYW50ZWRBdDogZm91bmQud3JpdGVHcmFudGVkQXQsXG4gICAgICAgIHJldm9rZWRSZWFkQXQ6IGZvdW5kLnJldm9rZWRSZWFkQXQsXG4gICAgICAgIHJldm9rZWRXcml0ZUF0OiBmb3VuZC5yZXZva2VkV3JpdGVBdCxcbiAgICAgIH1cbiAgICB9XG4gICAgcmV0dXJuIHtcbiAgICAgIHJlYWQ6IGFjY2Vzcy5jYW5SZWFkKGNoYXRJZCksXG4gICAgICB3cml0ZTogYWNjZXNzLmNhbldyaXRlKGNoYXRJZCksXG4gICAgICByZWFkR3JhbnRlZEF0OiBudWxsLFxuICAgICAgd3JpdGVHcmFudGVkQXQ6IG51bGwsXG4gICAgICByZXZva2VkUmVhZEF0OiBudWxsLFxuICAgICAgcmV2b2tlZFdyaXRlQXQ6IG51bGwsXG4gICAgfVxuICB9XG5cbiAgcmV0dXJuIHtcbiAgICBhY2Nlc3MsXG4gICAgZmVlZCxcbiAgICBjdXJzb3JzLFxuICAgIGdhcHMsXG4gICAgYXVkaXQsXG4gICAgYmFja2ZpbGwsXG4gICAgaW5ncmVzcyxcblxuICAgIHN0YXJ0KCk6IHZvaWQge1xuICAgICAgLy8gXHU0RTNCXHU0RUJBXHU3OUMxXHU4MDRBXHU0RTBEXHU1NzI4IGFjY2Vzcy5saXN0KCkgXHU5MUNDXHVGRjA4XHU2MDUyXHU4QkZCXHU1MTk5XHUzMDAxXHU0RTBEXHU4NDNEXHU3NkQ4XHVGRjA5XHVGRjBDXHU4OTgxXHU1MzU1XHU3MkVDXHU1MkEwXHU4RkRCXHU2NzY1XG4gICAgICBjb25zdCBjaGF0cyA9IG5ldyBTZXQ8c3RyaW5nPigpXG4gICAgICBjb25zdCBvd25lciA9IGFjY2Vzcy5vd25lckNoYXRJZCgpXG4gICAgICBpZiAob3duZXIgIT09ICcnKSBjaGF0cy5hZGQob3duZXIpXG4gICAgICBmb3IgKGNvbnN0IGl0ZW0gb2YgYWNjZXNzLmxpc3QoKSkgaWYgKGl0ZW0ucmVhZCkgY2hhdHMuYWRkKGl0ZW0uY2hhdElkKVxuICAgICAgZm9yIChjb25zdCBjaGF0SWQgb2YgY2hhdHMpIGVucXVldWVCYWNrZmlsbChjaGF0SWQsICdyZXN0YXJ0JylcbiAgICAgIGlmIChjaGF0cy5zaXplID4gMCkgbG9nPy5pbmZvKGBcdTU0MkZcdTUyQThcdTU2REVcdTg4NjVcdUZGMUEke2NoYXRzLnNpemV9IFx1NEUyQVx1NEYxQVx1OEJERFx1RkYwOFx1NTQyQlx1NEUzQlx1NEVCQVx1NzlDMVx1ODA0QVx1RkYwOWApXG4gICAgfSxcblxuICAgIHNldEFjY2VzcyhjaGF0SWQ6IHN0cmluZywgcGF0Y2g6IHsgcmVhZD86IGJvb2xlYW47IHdyaXRlPzogYm9vbGVhbiB9KTogQWNjZXNzQ2hhbmdlIHtcbiAgICAgIGxldCBjaGFuZ2VkID0gZmFsc2VcbiAgICAgIGxldCBiYWNrZmlsbFN0YXJ0ZWQgPSBmYWxzZVxuICAgICAgaWYgKHBhdGNoLnJlYWQgPT09IHRydWUpIHtcbiAgICAgICAgY29uc3QgcmVzdWx0ID0gYWNjZXNzLmdyYW50UmVhZChjaGF0SWQpXG4gICAgICAgIGNoYW5nZWQgPSBjaGFuZ2VkIHx8IHJlc3VsdC5jaGFuZ2VkXG4gICAgICAgIGlmIChyZXN1bHQuY2hhbmdlZCkge1xuICAgICAgICAgIGVucXVldWVCYWNrZmlsbChjaGF0SWQsICdncmFudCcpXG4gICAgICAgICAgYmFja2ZpbGxTdGFydGVkID0gdHJ1ZVxuICAgICAgICB9XG4gICAgICB9IGVsc2UgaWYgKHBhdGNoLnJlYWQgPT09IGZhbHNlKSB7XG4gICAgICAgIGNoYW5nZWQgPSBhY2Nlc3MucmV2b2tlUmVhZChjaGF0SWQpLmNoYW5nZWQgfHwgY2hhbmdlZFxuICAgICAgfVxuICAgICAgaWYgKHBhdGNoLndyaXRlID09PSB0cnVlKSBjaGFuZ2VkID0gYWNjZXNzLmdyYW50V3JpdGUoY2hhdElkKS5jaGFuZ2VkIHx8IGNoYW5nZWRcbiAgICAgIGVsc2UgaWYgKHBhdGNoLndyaXRlID09PSBmYWxzZSkgY2hhbmdlZCA9IGFjY2Vzcy5yZXZva2VXcml0ZShjaGF0SWQpLmNoYW5nZWQgfHwgY2hhbmdlZFxuXG4gICAgICBjb25zdCBwZXJtcyA9IHBlcm1zT2YoY2hhdElkKVxuICAgICAgLy8gXHU0RjFBXHU4QkREIGlkIFx1NEUwRFx1NjYyRlx1NjU0Rlx1NjExRlx1NTAzQ1x1RkYwQ1x1NEY0Nlx1NEVDRFx1N0VERlx1NEUwMFx1OEZDNyByZWRhY3RcdUZGMENcdTkwN0ZcdTUxNERcdTVDMDZcdTY3NjVcdTY1RTVcdTVGRDdcdTkxQ0NcdTZERjdcdThGREJcdTUyMkJcdTc2ODRcdTVCNTdcdTZCQjVcbiAgICAgIGxvZz8uaW5mbyhcbiAgICAgICAgcmVkYWN0KFxuICAgICAgICAgIGBcdTRGMUFcdThCRERcdTY3NDNcdTk2NTAgJHtjaGF0SWR9XHVGRjFBXHU4QkZCPSR7cGVybXMucmVhZCA/ICdcdTVGMDAnIDogJ1x1NTE3Myd9IFx1NTE5OT0ke3Blcm1zLndyaXRlID8gJ1x1NUYwMCcgOiAnXHU1MTczJ30ke2NoYW5nZWQgPyAnXHVGRjA4XHU1REYyXHU1M0Q4XHU2NkY0XHVGRjA5JyA6ICdcdUZGMDhcdTY1RTBcdTUzRDhcdTUzMTZcdUZGMDknfWAsXG4gICAgICAgICksXG4gICAgICApXG4gICAgICByZXR1cm4geyBjaGF0SWQsIHJlYWQ6IHBlcm1zLnJlYWQsIHdyaXRlOiBwZXJtcy53cml0ZSwgY2hhbmdlZCwgYmFja2ZpbGxTdGFydGVkLCBwZXJtcyB9XG4gICAgfSxcblxuICAgIGJhY2tmaWxsU3RhdGUoKTogQmFja2ZpbGxWaWV3IHtcbiAgICAgIHJldHVybiB7IGN1cnJlbnQsIHBlbmRpbmcsIGxhc3QgfVxuICAgIH0sXG5cbiAgICBhc3luYyByZW1vdmVDaGF0KGNoYXRJZDogc3RyaW5nLCB2aWEgPSAnYXBpJyk6IFByb21pc2U8UmVtb3ZlUmVzdWx0PiB7XG4gICAgICBjb25zdCByZW1vdmVkID0gYXdhaXQgZmVlZC5yZW1vdmVDaGF0KGNoYXRJZClcbiAgICAgIGNvbnN0IGN1cnNvcnNSZW1vdmVkID0gY3Vyc29ycy5yZW1vdmUoY2hhdElkKVxuICAgICAgY29uc3QgZ2Fwc1JlbW92ZWQgPSBnYXBzLmNsZWFyKGNoYXRJZClcbiAgICAgIGF1ZGl0LnJlY29yZCh7IGFjdGlvbjogJ2ZlZWQucmVtb3ZlJywgY2hhdElkLCByZW1vdmVkLCBjdXJzb3JzOiBjdXJzb3JzUmVtb3ZlZCwgZ2FwczogZ2Fwc1JlbW92ZWQsIHZpYSB9KVxuICAgICAgbG9nPy5pbmZvKFxuICAgICAgICByZWRhY3QoXG4gICAgICAgICAgYFx1NkUwNVx1OTY2NFx1NEYxQVx1OEJERFx1NjU3MFx1NjM2RSAke2NoYXRJZH1cdUZGMUFcdTZEODhcdTYwNkYgJHtyZW1vdmVkfSBcdTY3NjFcdUZGMENcdTZFMzhcdTY4MDcgJHtjdXJzb3JzUmVtb3ZlZCA/ICdcdTVERjJcdTUyMjAnIDogJ1x1NjVFMCd9XHVGRjBDXHU3RjNBXHU1M0UzICR7Z2Fwc1JlbW92ZWR9IFx1Njc2MWAsXG4gICAgICAgICksXG4gICAgICApXG4gICAgICByZXR1cm4geyBjaGF0SWQsIHJlbW92ZWQsIGN1cnNvcnM6IGN1cnNvcnNSZW1vdmVkLCBnYXBzOiBnYXBzUmVtb3ZlZCB9XG4gICAgfSxcblxuICAgIGFzeW5jIGlkbGUoKTogUHJvbWlzZTx2b2lkPiB7XG4gICAgICBhd2FpdCBiYWNrZmlsbC5pZGxlKClcbiAgICB9LFxuXG4gICAgYXN5bmMgY2xvc2UoKTogUHJvbWlzZTx2b2lkPiB7XG4gICAgICBhd2FpdCBmZWVkLmNsb3NlKClcbiAgICB9LFxuICB9XG59XG4iLCAiLy8gTHVtYSBcdTAwQjcgXHU1QkJGXHU0RTNCXHU1MzRBXHU4RkI5XHVGRjA4RFNIIFx1NjNEMlx1NEVGNlx1NTE2NVx1NTNFM1x1RkYwOVxyXG4vL1xyXG4vLyBcdTUzRUFcdTUwNUFcdTg4QzVcdTkxNERcdUZGMUFcdTVFRkFcdTY1RTVcdTVGRDdcdTU2NjggXHUyMTkyIFx1NUVGQVx1NjNBN1x1NTIzNlx1OTc2MiBcdTIxOTIgXHU2MzAyXHU5NzYyXHU2NzdGXHU4REVGXHU3NTMxIFx1MjE5MiBcdTYzQTVcdTYzRDJcdTRFRjZcdTc1MUZcdTU0N0RcdTU0NjhcdTY3MUZcdTMwMDJcclxuLy8gXHU1MTc3XHU0RjUzXHU1MjA2XHU1QzQyXHVGRjFBXHJcbi8vICAgLSBob3N0L2NvbnRyb2wudHNcdUZGMUFcdTkxNERcdTdGNkVcdTMwMDFTbm93THVtYSBcdThGREJcdTdBMEJcdTRFMEVcdTYzQTVcdTUxNjVcdTMwMDFcdTcyQjZcdTYwMDFcdTVGRUJcdTcxNjdcdUZGMDhcdTRFMERcdThCQTQgSFRUUFx1RkYwOVxyXG4vLyAgIC0gaG9zdC9yb3V0ZXMudHNcdUZGMUEvbHVtYS9hcGkvKiBcdTc2ODQgSFRUUCBcdThCRURcdTRFNDlcdUZGMDhcdTRFMERcdTUwNUFcdTRFMUFcdTUyQTFcdTUyMjRcdTY1QURcdUZGMDlcclxuLy8gICAtIG9uZWJvdC9zbm93bHVtYS9cdUZGMUFTbm93THVtYSBcdTY4QzBcdTZENEJcdTMwMDFcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQTJcdTYyMzdcdTdBRUZcdTMwMDFcdThGREJcdTdBMEJcdTdCQTFcdTc0MDZcclxuLy8gXHU4RkQ4XHU2Q0ExXHU1MDVBXHU3Njg0XHVGRjFBUVEgXHU3RjUxXHU1MTczXHU4RkRFXHU2M0E1XHVGRjA4T25lQm90IHYxMVx1RkYwQ1x1NkI2M1x1NTcyOFx1OTFDRFx1NTE5OVx1RkYwOVx1MzAwMVx1ODA0QVx1NTkyOVx1NEUyRFx1NjdBMlx1MzAwMlxyXG4vL1xyXG4vLyBcdTZDRThcdTYxMEZcdUZGMUFcdThGRDlcdTRFMkFcdTY1ODdcdTRFRjZcdTY2MkYgVHlwZVNjcmlwdCBcdTZFOTBcdTc4MDFcdUZGMENEU0ggXHU1QjlFXHU5NjQ1XHU1MkEwXHU4RjdEXHU3Njg0XHU2NjJGIHNjcmlwdHMvYnVpbGQtaG9zdC5tanMgXHU2MjUzXHU1MUZBXHU2NzY1XHU3Njg0IGRpc3QvaG9zdC5qc1x1MzAwMlxyXG4vLyBcdTY1MzlcdTVCOENcdTVGQzVcdTk4N0IgYG5wbSBydW4gYnVpbGQ6aG9zdGAgXHU1RTc2XHU5MUNEXHU1NDJGIERTSFx1MzAwMlxyXG5cclxuaW1wb3J0IHsgY3JlYXRlTG9nZ2VyIH0gZnJvbSAnLi9jb3JlL2xvZ2dlci5qcydcclxuaW1wb3J0IHsgY3JlYXRlQ29udHJvbCB9IGZyb20gJy4vaG9zdC9jb250cm9sLmpzJ1xyXG5pbXBvcnQgeyByZWdpc3RlclJvdXRlcyB9IGZyb20gJy4vaG9zdC9yb3V0ZXMuanMnXHJcbmltcG9ydCB7IGZldGNoRnJpZW5kSGlzdG9yeSwgZmV0Y2hHcm91cEhpc3RvcnkgfSBmcm9tICcuL29uZWJvdC9oaXN0b3J5LmpzJ1xyXG5pbXBvcnQgeyBjcmVhdGVGZWVkUnVudGltZSB9IGZyb20gJy4vc3RvcmUvcnVudGltZS5qcydcclxuaW1wb3J0IHR5cGUgeyBIb3N0Q29udGV4dCB9IGZyb20gJy4vdHlwZXMvaG9zdC1jb250ZXh0LmpzJ1xyXG5cclxuLyoqIFx1NjNEMlx1NEVGNlx1NTQwRFx1RkYxQVx1NEUwRSBjb3JkaXMucGF0Y2gueW1sIFx1OTFDQ1x1NzY4NCBpZCBcdTRFMDBcdTgxRjRcdUZGMENcdTY1RTVcdTVGRDdcdTU0OENcdTk3NjJcdTY3N0ZcdTkxQ0NcdTkwRkRcdTYzMDlcdThGRDlcdTRFMkFcdTU0MERcdTVCNTdcdTYyN0VcdTVCODNcdTMwMDIgKi9cclxuZXhwb3J0IGNvbnN0IG5hbWUgPSAnbHVtYSdcclxuXHJcbi8qKiBcdTk3MDBcdTg5ODFcdTc2ODRcdTVCQkZcdTRFM0JcdTY3MERcdTUyQTFcdUZGMUFcdTk3NjJcdTY3N0ZcdTYzQTVcdTUzRTNcdTg5ODFcdTc1Mjggd2ViU2VydmVyXHVGRjFCXHU2Q0ExXHU2NzA5XHU1QjgzXHU1QzMxXHU1M0VBXHU4REQxXHU1NDBFXHU1M0YwXHU3Njg0IFNub3dMdW1hIFx1N0JBMVx1NzQwNlx1MzAwMiAqL1xyXG5leHBvcnQgY29uc3QgaW5qZWN0ID0gWyd3ZWJTZXJ2ZXInXVxyXG5cclxuLyoqIFx1OTc2Mlx1Njc3Rlx1NjNBNVx1NTNFM1x1NTI0RFx1N0YwMFx1RkYwQ1x1N0Y1MVx1OTg3NVx1NTM0QVx1OEZCOVx1NTE5OVx1NkI3Qlx1NTQwQ1x1NEUwMFx1NEUyQVx1NTAzQ1x1MzAwMiAqL1xyXG5jb25zdCBQUkVGSVggPSAnL2x1bWEvYXBpJ1xyXG5cclxuLyoqXHJcbiAqIFx1NjNEMlx1NEVGNlx1NjMwMlx1OEY3RFx1NTE2NVx1NTNFM1x1RkYwQ1x1NzUzMSBEU0ggXHU1NzI4XHU2RkMwXHU2RDNCXHU4QkU1XHU2M0QyXHU0RUY2XHU2NUY2XHU4QzAzXHU3NTI4XHUzMDAyXHJcbiAqIEBwYXJhbSBjdHggRFNIIFx1NUJCRlx1NEUzQlx1NEUwQVx1NEUwQlx1NjU4N1x1RkYwOFx1NzUyOFx1NTIzMFx1NzY4NFx1NjcwRFx1NTJBMVx1ODlDMSBzcmMvdHlwZXMvaG9zdC1jb250ZXh0LnRzXHVGRjA5XHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gYXBwbHkoY3R4OiBIb3N0Q29udGV4dCk6IHZvaWQge1xyXG4gIGNvbnN0IGxvZ2dlciA9IGNyZWF0ZUxvZ2dlcih7IGRzaDogY3R4IH0pXHJcbiAgY29uc3QgbG9nID0gbG9nZ2VyLmNoaWxkKCdjb3JlJylcclxuICBjb25zdCBjb250cm9sID0gY3JlYXRlQ29udHJvbChsb2dnZXIpXHJcbiAgLy8gXHU2NzQzXHU5NjUwIC8gXHU1QjU4XHU1MEE4IC8gXHU1NkRFXHU4ODY1XHU3Njg0XHU4RkQwXHU4ODRDXHU2NUY2XHVGRjFCXHU0RTNCXHU0RUJBXHU1M0Y3XHU0RTBFXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU1M0Q2XHU1RjUzXHU1MjREXHU5MTREXHU3RjZFXHU1RkVCXHU3MTY3XHVGRjBDXHJcbiAgLy8gXHU5MTREXHU3RjZFXHU2NTM5XHU1M0Y3XHU1NDBFXHU5NzYyXHU2NzdGXHU4REVGXHU3NTMxXHU0RjFBXHU3NTI4XHU2NUU3XHU1MDNDXHUyMDE0XHUyMDE0XHU1QjhDXHU2NTc0XHU5MUNEXHU1RUZBXHU3NTU5XHU3RUQ5XHU1NDBFXHU3RUVEXHU3Njg0XHU1QkJGXHU0RTNCXHU4OEM1XHU5MTREXHU2QjY1XHU5QUE0XHUzMDAyXHJcbiAgY29uc3Qgc2V0dGluZ3MgPSBjb250cm9sLmNvbmZpZygpLmNvbmZpZ1xyXG4gIGNvbnN0IHJ1bnRpbWUgPSBjcmVhdGVGZWVkUnVudGltZSh7XHJcbiAgICBvd25lclVpbjogc2V0dGluZ3MudXNlclFRLFxyXG4gICAgc2VsZlVpbjogc2V0dGluZ3MuYm90UVEsXHJcbiAgICBsb2c6IGxvZ2dlci5jaGlsZCgnc3RvcmUnKSxcclxuICAgIC8vIFx1NTZERVx1ODg2NVx1OTc2MFx1NUI4M1x1NjJDOVx1N0Y1MVx1NTE3M1x1NTM4Nlx1NTNGMlx1RkYxQlx1NTczMFx1NTc0MFx1NkJDRlx1NkIyMVx1NzNCMFx1OEJGQlx1RkYwQ1x1OTc2Mlx1Njc3Rlx1NjUzOVx1NEU4Nlx1OTE0RFx1N0Y2RVx1NEUwQlx1NEUwMFx1OEY2RVx1ODFFQVx1NTJBOFx1NzUxRlx1NjU0OFxyXG4gICAgZmV0Y2g6IGFzeW5jIChjaGF0SWQsIHBhZ2UpID0+IHtcclxuICAgICAgY29uc3QgZW5kcG9pbnQgPSBjb250cm9sLmVuZHBvaW50KClcclxuICAgICAgaWYgKGNoYXRJZC5zdGFydHNXaXRoKCdncm91cDonKSkge1xyXG4gICAgICAgIHJldHVybiBmZXRjaEdyb3VwSGlzdG9yeShlbmRwb2ludCwgY2hhdElkLnNsaWNlKCdncm91cDonLmxlbmd0aCksIHsgc2VxOiBwYWdlLnNlcSwgY291bnQ6IHBhZ2UuY291bnQgfSlcclxuICAgICAgfVxyXG4gICAgICBpZiAoY2hhdElkLnN0YXJ0c1dpdGgoJ3ByaXZhdGU6JykpIHtcclxuICAgICAgICByZXR1cm4gZmV0Y2hGcmllbmRIaXN0b3J5KGVuZHBvaW50LCBjaGF0SWQuc2xpY2UoJ3ByaXZhdGU6Jy5sZW5ndGgpLCB7XHJcbiAgICAgICAgICBzZXE6IHBhZ2Uuc2VxLFxyXG4gICAgICAgICAgY291bnQ6IHBhZ2UuY291bnQsXHJcbiAgICAgICAgfSlcclxuICAgICAgfVxyXG4gICAgICB0aHJvdyBuZXcgRXJyb3IoYFx1NEYxQVx1OEJERCBpZCBcdTRFMERcdTU0MDhcdTZDRDVcdUZGMUEke2NoYXRJZH1gKVxyXG4gICAgfSxcclxuICB9KVxyXG5cclxuICBjb25zdCB3ZWJTZXJ2ZXIgPSBjdHgud2ViU2VydmVyXHJcbiAgaWYgKCF3ZWJTZXJ2ZXIpIHtcclxuICAgIGxvZy53YXJuKCdcdTVCQkZcdTRFM0JcdTZDQTFcdTY3MDkgd2ViU2VydmVyIFx1NjcwRFx1NTJBMVx1RkYwQ1x1OTc2Mlx1Njc3Rlx1NjNBNVx1NTNFM1x1NEUwRFx1NkNFOFx1NTE4Q1x1RkYwOFx1NTQwRVx1NTNGMFx1NzY4NCBTbm93THVtYSBcdTdCQTFcdTc0MDZcdTcxNjdcdTVFMzhcdUZGMDknKVxyXG4gIH0gZWxzZSB7XHJcbiAgICByZWdpc3RlclJvdXRlcyh7XHJcbiAgICAgIHdlYlNlcnZlcixcclxuICAgICAgZWZmZWN0OiAoaW5zdGFsbCwgbGFiZWwpID0+IGN0eC5lZmZlY3QoaW5zdGFsbCwgbGFiZWwpLFxyXG4gICAgICBwcmVmaXg6IFBSRUZJWCxcclxuICAgICAgY29udHJvbCxcclxuICAgICAgcnVudGltZSxcclxuICAgIH0pXHJcbiAgfVxyXG5cclxuICBjdHguZWZmZWN0KFxyXG4gICAgKCkgPT4gKCkgPT4ge1xyXG4gICAgICAvLyBcdTUzNzhcdThGN0RcdTUzNzMgZmx1c2hcdUZGMENcdTRFMERcdTYzMDIgcHJvY2Vzcy5vbignZXhpdCcpXHJcbiAgICAgIHZvaWQgcnVudGltZS5jbG9zZSgpXHJcbiAgICB9LFxyXG4gICAgJ2x1bWE6IFx1NjExRlx1NzdFNVx1NUM0Mlx1NUI1OFx1NTBBOCcsXHJcbiAgKVxyXG5cclxuICBjdHguZWZmZWN0KCgpID0+IHtcclxuICAgIC8vIFx1NTJGRVx1NEU4Nlx1MzAwQ1x1ODFFQVx1NTJBOFx1NTQyRlx1NTJBOFx1MzAwRFx1NUMzMVx1NjI4QSBTbm93THVtYSBcdTYyQzlcdThENzdcdTY3NjVcdUZGMUJcdThENzdcdTY3NjVcdTRFNEJcdTU0MEVcdTUxOERcdTg4NjVcdTRFMDBcdTZCMjFcdTUzODZcdTUzRjJcdUZGMUFcclxuICAgIC8vIERTSCBcdTUxNzNcdTk1RURcdTY3MUZcdTk1RjRcdTc2ODRcdTZEODhcdTYwNkZcdThGRDhcdTU3MjhcdTdGNTFcdTUxNzNcdTkxQ0NcdUZGMENcdTU5MkFcdTY1RTlcdTYyQzlcdTRGMUFcdThGREVcdTRFMERcdTRFMEFcclxuICAgIHZvaWQgY29udHJvbC5zdGFydCgpLnRoZW4oKCkgPT4gcnVudGltZS5zdGFydCgpKVxyXG4gICAgcmV0dXJuICgpID0+IHtcclxuICAgICAgY29udHJvbC5zdG9wKClcclxuICAgIH1cclxuICB9LCAnbHVtYTogU25vd0x1bWEgXHU3QkExXHU3NDA2JylcclxufVxyXG4iXSwKICAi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QyxXQUFPLE1BQU07QUFDWCxjQUFRLEtBQUs7QUFBQSxJQUNmO0FBQUEsRUFDRixHQUFHLDZCQUFtQjtBQUN4QjsiLAogICJuYW1lcyI6IFsiam9pbiIsICJuYW1lIiwgImpvaW4iLCAic3Bhd24iLCAicm1TeW5jIiwgImV4aXN0c1N5bmMiLCAicmVhZEZpbGVTeW5jIiwgImpvaW4iLCAicmVhZEZpbGVTeW5jIiwgImpvaW4iLCAiZXhpc3RzU3luYyIsICJleGlzdHNTeW5jIiwgInVubGlua1N5bmMiLCAiam9pbiIsICJqb2luIiwgImV4aXN0c1N5bmMiLCAidW5saW5rU3luYyIsICJzcGF3biIsICJybVN5bmMiLCAibmFtZSIsICJleGlzdHNTeW5jIiwgImpvaW4iLCAiam9pbiIsICJleGlzdHNTeW5jIiwgImFwcGVuZEZpbGVTeW5jIiwgIm1rZGlyU3luYyIsICJyZWFkRmlsZVN5bmMiLCAiam9pbiIsICJqb2luIiwgIm1rZGlyU3luYyIsICJhcHBlbmRGaWxlU3luYyIsICJyZWFkRmlsZVN5bmMiLCAic2xlZXAiLCAiZXhpc3RzU3luYyIsICJqb2luIiwgIm51bWJlck9yTnVsbCIsICJqb2luIiwgImV4aXN0c1N5bmMiLCAibWtkaXJTeW5jIiwgInJlYWRGaWxlU3luYyIsICJyZWFkZGlyU3luYyIsICJyZW5hbWVTeW5jIiwgInN0YXRTeW5jIiwgInVubGlua1N5bmMiLCAid3JpdGVGaWxlU3luYyIsICJqb2luIiwgIm5hbWUiXQp9Cg==
