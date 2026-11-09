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
//# sourceMappingURL=data:application/json;base64,ewogICJ2ZXJzaW9uIjogMywKICAic291cmNlcyI6IFsic3JjL2NvcmUvbG9nZ2VyLnRzIiwgInNyYy9jb3JlL3N0b3JlLnRzIiwgInNyYy9jb3JlL3JlZGFjdC50cyIsICJzcmMvaG9zdC9jb250cm9sLnRzIiwgInNyYy9jb3JlL2NvbmZpZy50cyIsICJzcmMvb25lYm90L2FjdGlvbi50cyIsICJzcmMvb25lYm90L3Nub3dsdW1hL2RldGVjdC50cyIsICJzcmMvb25lYm90L3Nub3dsdW1hL21hbmFnZXIudHMiLCAic3JjL29uZWJvdC9zbm93bHVtYS93ZWJ1aS50cyIsICJzcmMvaG9zdC9yb3V0ZXMudHMiLCAic3JjL2hvc3QudHMiXSwKICAic291cmNlc0NvbnRlbnQiOiBbIi8vIEx1bWEgXHUwMEI3IFx1NjVFNVx1NUZEN1x1RkYxQVx1NjMwOVx1NTkyOVx1NTE5OVx1NjU4N1x1NEVGNiArIFx1NTE4NVx1NUI1OFx1NzNBRlx1NUY2Mlx1N0YxM1x1NTFCMlx1N0VEOVx1OTc2Mlx1Njc3Rlx1NzcwQlx1MzAwMlx1NjI0MFx1NjcwOVx1NjU4N1x1NjcyQ1x1NTE0OFx1ODEzMVx1NjU0Rlx1MzAwMlxyXG4vL1xyXG4vLyBcdTRFM0FcdTRFQzBcdTRFNDhcdTRFMERcdTc2RjRcdTYzQTUgY29uc29sZS5sb2dcdUZGMUFcdTVCQkZcdTRFM0JcdThERDFcdTU3MjggRFNIIFx1NzY4NCBOb2RlIFx1OEZEQlx1N0EwQlx1OTFDQ1x1RkYwQ1x1OTc2Mlx1Njc3Rlx1ODk4MVx1ODBGRFx1NzcwQlx1NTIzMFx1MzAwQ1x1NTIxQVx1NjI0RFx1NTNEMVx1NzUxRlx1NEU4Nlx1NEVDMFx1NEU0OFx1MzAwRFx1RkYwQ1xyXG4vLyBcdTYyNDBcdTRFRTVcdTVGQzVcdTk4N0JcdTc1NTlcdTRFMDBcdTRFRkRcdTU3MjhcdTUxODVcdTVCNThcdTkxQ0NcdUZGMENcdTc1MzEgL2x1bWEvYXBpL2xvZ3MgXHU4QkZCXHU1MUZBXHU2NzY1XHUzMDAyXHJcblxyXG5pbXBvcnQgeyBhcHBlbmRGaWxlU3luYywgcmVhZGRpclN5bmMsIHJtU3luYywgc3RhdFN5bmMsIHVubGlua1N5bmMgfSBmcm9tICdub2RlOmZzJ1xyXG5pbXBvcnQgeyBqb2luIH0gZnJvbSAnbm9kZTpwYXRoJ1xyXG5cclxuaW1wb3J0IHsgZGF0YURpciwgZW5zdXJlRGlyIH0gZnJvbSAnLi9zdG9yZS5qcydcclxuaW1wb3J0IHsgcmVkYWN0IH0gZnJvbSAnLi9yZWRhY3QuanMnXHJcblxyXG4vKiogXHU2NUU1XHU1RkQ3XHU3RUE3XHU1MjJCXHVGRjA4XHU2NTcwXHU1MDNDXHU4RDhBXHU1OTI3XHU4RDhBXHU0RTI1XHU5MUNEXHVGRjBDXHU5NzYyXHU2NzdGXHU2MzA5XHU3RUE3XHU1MjJCXHU4RkM3XHU2RUU0XHU2NUY2XHU3NTI4XHVGRjA5XHUzMDAyICovXHJcbmV4cG9ydCB0eXBlIExvZ0xldmVsID0gJ2RlYnVnJyB8ICdpbmZvJyB8ICd3YXJuJyB8ICdlcnJvcidcclxuXHJcbi8qKiBcdTRFMDBcdTY3NjFcdTY1RTVcdTVGRDdcdUZGMUFcdTk3NjJcdTY3N0ZcdTUzOUZcdTY4MzdcdTVDNTVcdTc5M0FcdUZGMENcdTRFMERcdTUxOERcdTg5RTNcdTY3OTBcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBMb2dFbnRyeSB7XHJcbiAgLyoqIFx1NkJFQlx1NzlEMlx1NjVGNlx1OTVGNFx1NjIzM1x1MzAwMiAqL1xyXG4gIHQ6IG51bWJlclxyXG4gIC8qKiBcdTVERjJcdTY4M0NcdTVGMEZcdTUzMTZcdTc2ODQgSEg6bW06c3NcdTMwMDIgKi9cclxuICB0aW1lOiBzdHJpbmdcclxuICBsZXZlbDogTG9nTGV2ZWxcclxuICAvKiogXHU2NzY1XHU2RTkwXHU2ODA3XHU3QjdFXHVGRjFBY29yZSAvIG9uZWJvdCAvIHNub3dsdW1hXHUzMDAyICovXHJcbiAgYXJlYTogc3RyaW5nXHJcbiAgLyoqIFx1NURGMlx1ODEzMVx1NjU0Rlx1NzY4NFx1NkI2M1x1NjU4N1x1MzAwMiAqL1xyXG4gIHRleHQ6IHN0cmluZ1xyXG59XHJcblxyXG4vKiogXHU5NzYyXHU1NDExXHU2N0QwXHU0RTJBXHU1MzNBXHU1N0RGXHU3Njg0XHU2NUU1XHU1RkQ3XHU1MUZBXHU1M0UzXHVGRjA4bG9nZ2VyLmNoaWxkKC4uLikgXHU3Njg0XHU4RkQ0XHU1NkRFXHU1MDNDXHVGRjA5XHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgTG9nU2luayB7XHJcbiAgZGVidWcoLi4uYXJnczogdW5rbm93bltdKTogdm9pZFxyXG4gIGluZm8oLi4uYXJnczogdW5rbm93bltdKTogdm9pZFxyXG4gIHdhcm4oLi4uYXJnczogdW5rbm93bltdKTogdm9pZFxyXG4gIGVycm9yKC4uLmFyZ3M6IHVua25vd25bXSk6IHZvaWRcclxufVxyXG5cclxuLyoqIFx1NjVFNVx1NUZEN1x1NTY2OFx1RkYxQVx1OEQxRlx1OEQyM1x1NTE5OVx1NjU4N1x1NEVGNlx1MzAwMVx1NzU1OVx1N0YxM1x1NTFCMlx1MzAwMVx1OEY2Q1x1NTNEMVx1N0VEOSBEU0ggXHU4MUVBXHU1REYxXHU3Njg0IGxvZ2dlclx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIExvZ2dlciB7XHJcbiAgLyoqIFx1NTNENlx1NEUwMFx1NEUyQVx1NUUyNlx1NTMzQVx1NTdERlx1NjgwN1x1N0I3RVx1NzY4NFx1NjVFNVx1NUZEN1x1NTFGQVx1NTNFM1x1MzAwMiAqL1xyXG4gIGNoaWxkKGFyZWE6IHN0cmluZyk6IExvZ1NpbmtcclxuICAvKiogXHU1M0Q2XHU2NzAwXHU4RkQxXHU3Njg0XHU4MkU1XHU1RTcyXHU2NzYxXHVGRjA4XHU2NUIwXHU3Njg0XHU1NzI4XHU1NDBFXHVGRjA5XHUzMDAyICovXHJcbiAgcmVjZW50KGxpbWl0PzogbnVtYmVyKTogTG9nRW50cnlbXVxyXG4gIC8qKiBcdTZFMDVcdTdBN0FcdTUxODVcdTVCNThcdTdGMTNcdTUxQjJcdTU0OENcdTY1RTVcdTVGRDdcdTY1ODdcdTRFRjZcdUZGMDhcdThDMDNcdThCRDVcdTc1MjhcdTMwMENcdTZFMDVcdTdBN0FcdTYzRDJcdTRFRjZcdTY1NzBcdTYzNkVcdTMwMERcdUZGMDlcdTMwMDIgKi9cclxuICBjbGVhcigpOiB2b2lkXHJcbn1cclxuXHJcbi8qKiBEU0ggXHU1QkJGXHU0RTNCIGxvZ2dlciBcdTc2ODRcdTY3MDBcdTVDMEZcdTVGNjJcdTYwMDFcdUZGMDhcdTZDQTFcdTY3MDlcdTRFNUZcdTRFMERcdTVGNzFcdTU0Q0RcdTYzRDJcdTRFRjZcdTY1RTVcdTVGRDdcdUZGMDlcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBEc2hMb2dnZXJIb3N0IHtcclxuICBsb2dnZXI/OiB7XHJcbiAgICBpbmZvPyhtZXNzYWdlOiBzdHJpbmcpOiB2b2lkXHJcbiAgICB3YXJuPyhtZXNzYWdlOiBzdHJpbmcpOiB2b2lkXHJcbiAgICBlcnJvcj8obWVzc2FnZTogc3RyaW5nKTogdm9pZFxyXG4gIH1cclxufVxyXG5cclxuLyoqIFx1NTE4NVx1NUI1OFx1OTFDQ1x1NEZERFx1NzU1OVx1NTkxQVx1NUMxMVx1Njc2MVx1N0VEOVx1OTc2Mlx1Njc3Rlx1MzAwMiAqL1xyXG5jb25zdCBSSU5HX1NJWkUgPSA1MDBcclxuY29uc3QgTEVWRUxTOiByZWFkb25seSBMb2dMZXZlbFtdID0gWydkZWJ1ZycsICdpbmZvJywgJ3dhcm4nLCAnZXJyb3InXVxyXG5cclxuLyoqXHJcbiAqIFx1NjI4QVx1NEVGQlx1NjEwRlx1NTNDMlx1NjU3MFx1NjJGQ1x1NjIxMFx1NEUwMFx1ODg0Q1x1NjU4N1x1NjcyQ1x1RkYxQUVycm9yIFx1NTNENiBtZXNzYWdlXHVGRjBDXHU1QkY5XHU4QzYxXHU4RDcwIEpTT05cdTMwMDJcclxuICogQHBhcmFtIHZhbHVlIFx1NTM1NVx1NEUyQVx1NTNDMlx1NjU3MFx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTUzRUZcdTc2RjRcdTYzQTVcdTUxOTlcdThGREJcdTY1RTVcdTVGRDdcdTc2ODRcdTVCNTdcdTdCMjZcdTRFMzJcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIGZvcm1hdCh2YWx1ZTogdW5rbm93bik6IHN0cmluZyB7XHJcbiAgaWYgKHZhbHVlIGluc3RhbmNlb2YgRXJyb3IpIHJldHVybiB2YWx1ZS5tZXNzYWdlXHJcbiAgaWYgKHR5cGVvZiB2YWx1ZSA9PT0gJ3N0cmluZycpIHJldHVybiB2YWx1ZVxyXG4gIHRyeSB7XHJcbiAgICByZXR1cm4gSlNPTi5zdHJpbmdpZnkodmFsdWUpXHJcbiAgfSBjYXRjaCB7XHJcbiAgICByZXR1cm4gU3RyaW5nKHZhbHVlKVxyXG4gIH1cclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NTIxQlx1NUVGQVx1NjVFNVx1NUZEN1x1NTY2OFx1MzAwMlxyXG4gKiBAcGFyYW0gb3B0aW9ucy5kc2ggRFNIIFx1NUJCRlx1NEUzQlx1NEUwQVx1NEUwQlx1NjU4N1x1RkYwOFx1NjcwOSBsb2dnZXIgXHU1QzMxXHU1NDBDXHU2QjY1XHU4RjZDXHU0RTAwXHU0RUZEXHU4RkM3XHU1M0JCXHVGRjBDXHU2NUI5XHU0RkJGXHU1NzI4IERTSCBcdTdFQzhcdTdBRUZcdTkxQ0NcdTc3MEJcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIG9wdGlvbnMucmV0YWluRGF5cyBcdTY1RTVcdTVGRDdcdTY1ODdcdTRFRjZcdTRGRERcdTc1NTlcdTU5MjlcdTY1NzBcdUZGMENcdThEODVcdTY3MUZcdTU3MjhcdTRFMEJcdTZCMjFcdTUxOTlcdTY1RTVcdTVGRDdcdTY1RjZcdTZFMDVcdTc0MDZcdTMwMDJcclxuICogQHJldHVybnMgXHU2NUU1XHU1RkQ3XHU1NjY4XHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gY3JlYXRlTG9nZ2VyKG9wdGlvbnM6IHsgZHNoPzogRHNoTG9nZ2VySG9zdDsgcmV0YWluRGF5cz86IG51bWJlciB9ID0ge30pOiBMb2dnZXIge1xyXG4gIGNvbnN0IHJldGFpbkRheXMgPSBvcHRpb25zLnJldGFpbkRheXMgPz8gMTRcclxuICBjb25zdCByaW5nOiBMb2dFbnRyeVtdID0gW11cclxuICBsZXQgbGFzdENsZWFudXAgPSAwXHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NTIyMFx1NjM4OVx1OEQ4NVx1OEZDN1x1NEZERFx1NzU1OVx1NTkyOVx1NjU3MFx1NzY4NFx1NjVFNVx1NUZEN1x1NjU4N1x1NEVGNlx1RkYwOFx1NjcwMFx1NTkxQSA2IFx1NUMwRlx1NjVGNlx1NTA1QVx1NEUwMFx1NkIyMVx1RkYwOVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIGNsZWFudXAoKTogdm9pZCB7XHJcbiAgICBjb25zdCBub3cgPSBEYXRlLm5vdygpXHJcbiAgICBpZiAobm93IC0gbGFzdENsZWFudXAgPCA2ICogMzYwMF8wMDApIHJldHVyblxyXG4gICAgbGFzdENsZWFudXAgPSBub3dcclxuICAgIGNvbnN0IGRpciA9IGVuc3VyZURpcihkYXRhRGlyKCdsb2dzJykpXHJcbiAgICB0cnkge1xyXG4gICAgICBmb3IgKGNvbnN0IG5hbWUgb2YgcmVhZGRpclN5bmMoZGlyKSkge1xyXG4gICAgICAgIGNvbnN0IHBhdGggPSBqb2luKGRpciwgbmFtZSlcclxuICAgICAgICBpZiAobm93IC0gc3RhdFN5bmMocGF0aCkubXRpbWVNcyA+IHJldGFpbkRheXMgKiA4NjQwMF8wMDApIHVubGlua1N5bmMocGF0aClcclxuICAgICAgfVxyXG4gICAgfSBjYXRjaCB7XHJcbiAgICAgIC8vIFx1NkUwNVx1NzQwNlx1NTkzMVx1OEQyNVx1NEUwRFx1NUY3MVx1NTRDRFx1NTE5OVx1NjVFNVx1NUZEN1xyXG4gICAgfVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU1MTk5XHU0RTAwXHU2NzYxXHU2NUU1XHU1RkQ3XHVGRjFBXHU4MTMxXHU2NTRGIFx1MjE5MiBcdThGREJcdTczQUZcdTVGNjJcdTdGMTNcdTUxQjIgXHUyMTkyIFx1OEZGRFx1NTJBMFx1NjU4N1x1NEVGNiBcdTIxOTIgXHU4RjZDXHU3RUQ5IERTSFx1MzAwMlxyXG4gICAqIEBwYXJhbSBsZXZlbCBcdTdFQTdcdTUyMkJcdTMwMDJcclxuICAgKiBAcGFyYW0gYXJlYSBcdTUzM0FcdTU3REZcdTY4MDdcdTdCN0VcdTMwMDJcclxuICAgKiBAcGFyYW0gbWVzc2FnZSBcdTY3MkFcdTgxMzFcdTY1NEZcdTc2ODRcdTZCNjNcdTY1ODdcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTUxOTlcdTUxNjVcdTc2ODRcdTkwQTNcdTY3NjFcdThCQjBcdTVGNTVcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiB3cml0ZShsZXZlbDogTG9nTGV2ZWwsIGFyZWE6IHN0cmluZywgbWVzc2FnZTogc3RyaW5nKTogTG9nRW50cnkge1xyXG4gICAgY29uc3QgdGV4dCA9IHJlZGFjdChtZXNzYWdlKVxyXG4gICAgY29uc3Qgbm93ID0gbmV3IERhdGUoKVxyXG4gICAgY29uc3QgcGFkID0gKG46IG51bWJlcik6IHN0cmluZyA9PiBTdHJpbmcobikucGFkU3RhcnQoMiwgJzAnKVxyXG4gICAgY29uc3QgZGF5ID0gYCR7bm93LmdldEZ1bGxZZWFyKCl9LSR7cGFkKG5vdy5nZXRNb250aCgpICsgMSl9LSR7cGFkKG5vdy5nZXREYXRlKCkpfWBcclxuICAgIGNvbnN0IHRpbWUgPSBgJHtwYWQobm93LmdldEhvdXJzKCkpfToke3BhZChub3cuZ2V0TWludXRlcygpKX06JHtwYWQobm93LmdldFNlY29uZHMoKSl9YFxyXG4gICAgY29uc3QgZW50cnk6IExvZ0VudHJ5ID0geyB0OiBub3cuZ2V0VGltZSgpLCB0aW1lLCBsZXZlbCwgYXJlYSwgdGV4dCB9XHJcbiAgICByaW5nLnB1c2goZW50cnkpXHJcbiAgICBpZiAocmluZy5sZW5ndGggPiBSSU5HX1NJWkUpIHJpbmcuc2hpZnQoKVxyXG4gICAgdHJ5IHtcclxuICAgICAgYXBwZW5kRmlsZVN5bmMoam9pbihlbnN1cmVEaXIoZGF0YURpcignbG9ncycpKSwgYGx1bWEtJHtkYXl9LmxvZ2ApLCBgJHtkYXl9ICR7dGltZX0gWyR7bGV2ZWx9XSBbJHthcmVhfV0gJHt0ZXh0fVxcbmAsICd1dGY4JylcclxuICAgIH0gY2F0Y2gge1xyXG4gICAgICAvLyBcdTc4QzFcdTc2RDhcdTZFRTEgLyBcdTY3NDNcdTk2NTBcdTRFMERcdThEQjNcdTY1RjZcdTUzRUFcdTc1NTlcdTUxODVcdTVCNThcdTkxQ0NcdTc2ODRcclxuICAgIH1cclxuICAgIHRyeSB7XHJcbiAgICAgIGNvbnN0IGhvc3QgPSBvcHRpb25zLmRzaD8ubG9nZ2VyXHJcbiAgICAgIGNvbnN0IGxpbmUgPSBgbHVtYVske2FyZWF9XTogJHt0ZXh0fWBcclxuICAgICAgaWYgKGxldmVsID09PSAnZXJyb3InKSBob3N0Py5lcnJvcj8uKGxpbmUpXHJcbiAgICAgIGVsc2UgaWYgKGxldmVsID09PSAnd2FybicpIGhvc3Q/Lndhcm4/LihsaW5lKVxyXG4gICAgICBlbHNlIGlmIChsZXZlbCA9PT0gJ2luZm8nKSBob3N0Py5pbmZvPy4obGluZSlcclxuICAgIH0gY2F0Y2gge1xyXG4gICAgICAvLyBEU0ggbG9nZ2VyIFx1NUY2Mlx1NzJCNlx1NTNEOFx1NEU4Nlx1NEU1Rlx1NEUwRFx1NUY3MVx1NTRDRFx1NjcyQ1x1NjNEMlx1NEVGNlx1NjVFNVx1NUZEN1xyXG4gICAgfVxyXG4gICAgY2xlYW51cCgpXHJcbiAgICByZXR1cm4gZW50cnlcclxuICB9XHJcblxyXG4gIHJldHVybiB7XHJcbiAgICBjaGlsZChhcmVhOiBzdHJpbmcpOiBMb2dTaW5rIHtcclxuICAgICAgY29uc3Qgc2luayA9IHt9IGFzIExvZ1NpbmtcclxuICAgICAgZm9yIChjb25zdCBsZXZlbCBvZiBMRVZFTFMpIHtcclxuICAgICAgICBzaW5rW2xldmVsXSA9ICguLi5hcmdzOiB1bmtub3duW10pOiB2b2lkID0+IHtcclxuICAgICAgICAgIHdyaXRlKGxldmVsLCBhcmVhLCBhcmdzLm1hcChmb3JtYXQpLmpvaW4oJyAnKSlcclxuICAgICAgICB9XHJcbiAgICAgIH1cclxuICAgICAgcmV0dXJuIHNpbmtcclxuICAgIH0sXHJcbiAgICByZWNlbnQobGltaXQgPSAyMDApOiBMb2dFbnRyeVtdIHtcclxuICAgICAgcmV0dXJuIHJpbmcuc2xpY2UoLWxpbWl0KVxyXG4gICAgfSxcclxuICAgIGNsZWFyKCk6IHZvaWQge1xyXG4gICAgICByaW5nLmxlbmd0aCA9IDBcclxuICAgICAgdHJ5IHtcclxuICAgICAgICBybVN5bmMoZGF0YURpcignbG9ncycpLCB7IHJlY3Vyc2l2ZTogdHJ1ZSwgZm9yY2U6IHRydWUgfSlcclxuICAgICAgfSBjYXRjaCB7XHJcbiAgICAgICAgLy8gXHU1MjIwXHU0RTBEXHU2Mzg5XHU1QzMxXHU3NTU5XHU3NzQwXHVGRjBDXHU0RTBEXHU1RjcxXHU1NENEXHU5MTREXHU3RjZFXHU5MUNEXHU3RjZFXHJcbiAgICAgIH1cclxuICAgIH0sXHJcbiAgfVxyXG59XHJcbiIsICIvLyBMdW1hIFx1MDBCNyBcdTY1NzBcdTYzNkVcdTc2RUVcdTVGNTVcdTRFMEUgSlNPTiBcdThCRkJcdTUxOTlcdUZGMDhcdTY3MkNcdTVDNDJcdTRFMERcdTRGOURcdThENTZcdTRFRkJcdTRGNTUgRFNIIC8gT25lQm90IFx1NEVFM1x1NzgwMVx1RkYwOVxyXG4vL1xyXG4vLyBcdTYyNDBcdTY3MDlcdTg0M0RcdTc2RDhcdTc2ODRcdTRFMUNcdTg5N0ZcdTkwRkRcdTY1M0UgJVVTRVJQUk9GSUxFJVxcLmRzaFxccGx1Z2lucy1kYXRhXFxsdW1hXFwgXHU0RTBCXHVGRjBDXHU5MUNEXHU4OEM1XHU1MzQ3XHU3RUE3XHU0RTBEXHU0RTIyXHUzMDAyXHJcbi8vIFx1NTE5OVx1NjU4N1x1NEVGNlx1NEUwMFx1NUY4Qlx1MzAwQ1x1NTE0OFx1NTE5OVx1NEUzNFx1NjVGNlx1NjU4N1x1NEVGNlx1NTE4RFx1NjUzOVx1NTQwRFx1MzAwRFx1RkYwQ1x1OTA3Rlx1NTE0RFx1OEZEQlx1N0EwQlx1ODhBQlx1NUYzQVx1Njc0MFx1NjVGNlx1NzU1OVx1NEUwQlx1NTM0QVx1NjIyQSBKU09OXHUzMDAyXHJcblxyXG5pbXBvcnQgeyBleGlzdHNTeW5jLCBta2RpclN5bmMsIHJlYWRGaWxlU3luYywgcmVuYW1lU3luYywgd3JpdGVGaWxlU3luYyB9IGZyb20gJ25vZGU6ZnMnXHJcbmltcG9ydCB7IGhvbWVkaXIgfSBmcm9tICdub2RlOm9zJ1xyXG5pbXBvcnQgeyBkaXJuYW1lLCBqb2luIH0gZnJvbSAnbm9kZTpwYXRoJ1xyXG5cclxuZXhwb3J0IHsgZXhpc3RzU3luYyB9XHJcblxyXG4vKipcclxuICogRFNIIFx1NEUzQlx1NzZFRVx1NUY1NVx1RkYxQVx1NEYxOFx1NTE0OFx1OEJGQlx1NzNBRlx1NTg4M1x1NTNEOFx1OTFDRiBEU0hfSE9NRVx1RkYwQ1x1NTQyNlx1NTIxOVx1NzUyOCB+Ly5kc2hcdTMwMDJcclxuICogQHJldHVybnMgRFNIIFx1NjU3MFx1NjM2RVx1NjgzOVx1NzZFRVx1NUY1NVx1NzY4NFx1N0VERFx1NUJGOVx1OERFRlx1NUY4NFx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIGRzaEhvbWUoKTogc3RyaW5nIHtcclxuICByZXR1cm4gcHJvY2Vzcy5lbnYuRFNIX0hPTUUgfHwgam9pbihob21lZGlyKCksICcuZHNoJylcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NjNEMlx1NEVGNlx1NjU3MFx1NjM2RVx1NzZFRVx1NUY1NVx1RkYxQVx1OUVEOFx1OEJBNCB+Ly5kc2gvcGx1Z2lucy1kYXRhL2x1bWEvXHVGRjBDXHU1M0VGXHU3NTI4IExVTUFfREFUQV9ESVIgXHU4OTg2XHU3NkQ2XHVGRjA4XHU2RDRCXHU4QkQ1XHU3NTI4XHVGRjA5XHUzMDAyXHJcbiAqIEBwYXJhbSBwYXJ0cyBcdTRGOURcdTZCMjFcdTYyRkNcdTU3MjhcdTY1NzBcdTYzNkVcdTc2RUVcdTVGNTVcdTU0MEVcdTk3NjJcdTc2ODRcdTVCNTBcdThERUZcdTVGODRcdTMwMDJcclxuICogQHJldHVybnMgXHU2MkZDXHU1OTdEXHU3Njg0XHU3RUREXHU1QkY5XHU4REVGXHU1Rjg0XHVGRjA4XHU0RTBEXHU0RkREXHU4QkMxXHU1QjU4XHU1NzI4XHVGRjA5XHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gZGF0YURpciguLi5wYXJ0czogc3RyaW5nW10pOiBzdHJpbmcge1xyXG4gIGNvbnN0IGJhc2UgPSBwcm9jZXNzLmVudi5MVU1BX0RBVEFfRElSIHx8IGpvaW4oZHNoSG9tZSgpLCAncGx1Z2lucy1kYXRhJywgJ2x1bWEnKVxyXG4gIHJldHVybiBqb2luKGJhc2UsIC4uLnBhcnRzKVxyXG59XHJcblxyXG4vKipcclxuICogXHU5MTREXHU3RjZFXHU2NTg3XHU0RUY2XHU4REVGXHU1Rjg0XHVGRjFBfi8uZHNoL3BsdWdpbnMtZGF0YS9sdW1hL2NvbmZpZy5qc29uXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1N0VERFx1NUJGOVx1OERFRlx1NUY4NFx1RkYwOFx1NEUwRFx1NEZERFx1OEJDMVx1NUI1OFx1NTcyOFx1RkYwOVx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIGNvbmZpZ0ZpbGUoKTogc3RyaW5nIHtcclxuICByZXR1cm4gZGF0YURpcignY29uZmlnLmpzb24nKVxyXG59XHJcblxyXG4vKipcclxuICogXHU3ODZFXHU0RkREXHU3NkVFXHU1RjU1XHU1QjU4XHU1NzI4XHVGRjA4XHU5MDEyXHU1RjUyXHU1MjFCXHU1RUZBXHVGRjA5XHUzMDAyXHJcbiAqIEBwYXJhbSBwYXRoIFx1NzZFRVx1NjgwN1x1NzZFRVx1NUY1NVx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTU0MENcdTRFMDBcdTRFMkFcdThERUZcdTVGODRcdUZGMENcdTY1QjlcdTRGQkZcdTk0RkVcdTVGMEZcdTRGN0ZcdTc1MjhcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBlbnN1cmVEaXIocGF0aDogc3RyaW5nKTogc3RyaW5nIHtcclxuICBta2RpclN5bmMocGF0aCwgeyByZWN1cnNpdmU6IHRydWUgfSlcclxuICByZXR1cm4gcGF0aFxyXG59XHJcblxyXG4vKipcclxuICogXHU4QkZCIEpTT04gXHU2NTg3XHU0RUY2XHVGRjFCXHU2NTg3XHU0RUY2XHU0RTBEXHU1QjU4XHU1NzI4XHUzMDAxXHU1MTg1XHU1QkI5XHU1NzRGXHU2Mzg5XHUzMDAxXHU1QjU3XHU2QkI1XHU3QzdCXHU1NzhCXHU0RTBEXHU1QkY5XHU5MEZEXHU5MDAwXHU1NkRFIGZhbGxiYWNrXHVGRjBDXHU0RTBEXHU2MjlCXHU1RjAyXHU1RTM4XHUzMDAyXHJcbiAqIEBwYXJhbSBmaWxlIFx1NjU4N1x1NEVGNlx1N0VERFx1NUJGOVx1OERFRlx1NUY4NFx1MzAwMlxyXG4gKiBAcGFyYW0gZmFsbGJhY2sgXHU5RUQ4XHU4QkE0XHU1MDNDXHVGRjA4XHU0RjIwXHU1MUZEXHU2NTcwXHU1MjE5XHU2QkNGXHU2QjIxXHU3M0IwXHU3Qjk3XHVGRjA5XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1ODlFM1x1Njc5MFx1NTFGQVx1NzY4NFx1NTAzQ1x1NjIxNiBmYWxsYmFja1x1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIHJlYWRKc29uPFQ+KGZpbGU6IHN0cmluZywgZmFsbGJhY2s6IFQpOiBUIHtcclxuICB0cnkge1xyXG4gICAgbGV0IHRleHQgPSByZWFkRmlsZVN5bmMoZmlsZSwgJ3V0ZjgnKVxyXG4gICAgaWYgKHRleHQuY2hhckNvZGVBdCgwKSA9PT0gMHhmZWZmKSB0ZXh0ID0gdGV4dC5zbGljZSgxKVxyXG4gICAgcmV0dXJuIEpTT04ucGFyc2UodGV4dCkgYXMgVFxyXG4gIH0gY2F0Y2gge1xyXG4gICAgcmV0dXJuIGZhbGxiYWNrXHJcbiAgfVxyXG59XHJcblxyXG4vKipcclxuICogXHU1MTk5IEpTT04gXHU2NTg3XHU0RUY2XHVGRjA4VVRGLThcdTMwMDEyIFx1N0E3QVx1NjgzQ1x1N0YyOVx1OEZEQlx1MzAwMVx1NTE0OFx1NTE5OVx1NEUzNFx1NjVGNlx1NjU4N1x1NEVGNlx1NTE4RFx1NjUzOVx1NTQwRFx1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gZmlsZSBcdTY1ODdcdTRFRjZcdTdFRERcdTVCRjlcdThERUZcdTVGODRcdUZGMENcdTcyMzZcdTc2RUVcdTVGNTVcdTRGMUFcdTgxRUFcdTUyQThcdTUyMUJcdTVFRkFcdTMwMDJcclxuICogQHBhcmFtIHZhbHVlIFx1NEVGQlx1NjEwRlx1NTNFRlx1NUU4Rlx1NTIxN1x1NTMxNlx1NTAzQ1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiB3cml0ZUpzb24oZmlsZTogc3RyaW5nLCB2YWx1ZTogdW5rbm93bik6IHZvaWQge1xyXG4gIGVuc3VyZURpcihkaXJuYW1lKGZpbGUpKVxyXG4gIGNvbnN0IHRtcCA9IGAke2ZpbGV9LnRtcC0ke3Byb2Nlc3MucGlkfWBcclxuICB3cml0ZUZpbGVTeW5jKHRtcCwgSlNPTi5zdHJpbmdpZnkodmFsdWUsIG51bGwsIDIpLCAndXRmOCcpXHJcbiAgcmVuYW1lU3luYyh0bXAsIGZpbGUpXHJcbn1cclxuIiwgIi8vIEx1bWEgXHUwMEI3IFx1ODEzMVx1NjU0Rlx1RkYxQXRva2VuXHUzMDAxXHU1QkM2XHU3ODAxXHUzMDAxQ29va2llIFx1NEUwRFx1OEJCOFx1NTM5Rlx1NjgzN1x1NTFGQVx1NzNCMFx1NTcyOFx1NjVFNVx1NUZEN1x1NTQ4Q1x1OTc2Mlx1Njc3Rlx1NjNBNVx1NTNFM1x1OTFDQ1x1MzAwMlxyXG5cclxuLyoqIFx1NTZGQVx1NUI5QVx1ODlDNFx1NTIxOVx1RkYxQVx1NUUzOFx1ODlDMVx1NzY4NFx1MzAwQ1x1NzcwQlx1OEQ3N1x1Njc2NVx1NUMzMVx1NjYyRlx1NUJDNlx1OTRBNVx1MzAwRFx1NzY4NFx1NTE5OVx1NkNENVx1RkYwQ1x1NEUwMFx1NUY4Qlx1NjJCOVx1NjIxMCAqKipcdTMwMDIgKi9cclxuY29uc3QgUEFUVEVSTlM6IFJlYWRvbmx5QXJyYXk8cmVhZG9ubHkgW1JlZ0V4cCwgc3RyaW5nXT4gPSBbXHJcbiAgLy8gQXV0aG9yaXphdGlvbjogQmVhcmVyIHh4eFx1RkYwOFx1ODk4MVx1NTE0OFx1NEU4RVx1NEUwQlx1OTc2Mlx1NzY4NCBrZXk9dmFsdWVcdUZGMENcdTU0MjZcdTUyMTlcdTUzRUFcdTUyNjkgXCJCZWFyZXJcIiBcdTg4QUJcdTYyQjlcdTYzODlcdUZGMDlcclxuICBbLyhBdXRob3JpemF0aW9uW1wiJ10/XFxzKls6PV1cXHMqW1wiJ10/KSg/OkJlYXJlclxccyspP1tBLVphLXowLTkuX34rLz0tXXs4LH0vZ2ksICckMSoqKiddLFxyXG4gIC8vIGtleT12YWx1ZSAvIGtleTogdmFsdWVcclxuICBbLygoPzphY2Nlc3NbXy1dP3Rva2VufHRva2VufHBhc3N3b3JkfHBhc3N3ZHxwd2R8c2VjcmV0fGFwaVtfLV0/a2V5fGNvb2tpZXxhdXRob3JpemF0aW9uKVtcIiddP1xccypbOj1dXFxzKltcIiddPykoW15cXHNcIicsOyZdezQsfSkvZ2ksICckMSoqKiddLFxyXG4gIC8vIEJlYXJlciB4eHhcclxuICBbLyhCZWFyZXJcXHMrKVtBLVphLXowLTkuX34rLz0tXXs4LH0vZywgJyQxKioqJ10sXHJcbiAgLy8gc2stIFx1NUYwMFx1NTkzNFx1NzY4NFx1NUJDNlx1OTRBNVxyXG4gIFsvXFxic2stW0EtWmEtejAtOV8tXXsxNix9XFxiL2csICdzay0qKionXSxcclxuICAvLyBVUkwgXHU2N0U1XHU4QkUyXHU1M0MyXHU2NTcwXHU5MUNDXHU3Njg0IHRva2VuXHJcbiAgWy8oWz8mXSg/OnRva2VufGFjY2Vzc190b2tlbnxrZXkpPSlbXiZcXHNdKy9naSwgJyQxKioqJ10sXHJcbl1cclxuXHJcbi8qKiBcdThGRDBcdTg4NENcdTY1RjZcdTc2N0JcdThCQjBcdTc2ODRcdTY1NEZcdTYxMUZcdTUwM0NcdUZGMDhcdTZCRDRcdTU5ODJcdTVGNTNcdTUyNEQgT25lQm90IHRva2VuXHVGRjA5XHVGRjFBXHU1MUZBXHU3M0IwXHU1QzMxXHU2NTc0XHU2QkI1XHU2NkZGXHU2MzYyXHUzMDAyICovXHJcbmNvbnN0IGtub3duID0gbmV3IFNldDxzdHJpbmc+KClcclxuXHJcbi8qKlxyXG4gKiBcdTc2N0JcdThCQjBcdTRFMDBcdTRFMkFcdTY1NEZcdTYxMUZcdTUwM0NcdUZGMENcdTRFNEJcdTU0MEVcdTYyNDBcdTY3MDlcdTY1RTVcdTVGRDcgLyBcdTYzQTVcdTUzRTNcdTY1ODdcdTY3MkNcdTkxQ0NcdTUxRkFcdTczQjBcdTVCODNcdTkwRkRcdTRGMUFcdTg4QUJcdTYyQjlcdTYzODlcdTMwMDJcclxuICogQHBhcmFtIHZhbHVlIFx1NjU0Rlx1NjExRlx1NTAzQ1x1RkYxQlx1NzdFRFx1NEU4RSA2IFx1NUI1N1x1N0IyNlx1NzY4NFx1NEUwRFx1NzY3Qlx1OEJCMFx1RkYwOFx1NTkyQVx1NUJCOVx1NjYxM1x1OEJFRlx1NEYyNFx1NkI2M1x1NUUzOFx1NjU4N1x1NjcyQ1x1RkYwOVx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiByZWdpc3RlclNlY3JldCh2YWx1ZTogdW5rbm93bik6IHZvaWQge1xyXG4gIGNvbnN0IHRleHQgPSBTdHJpbmcodmFsdWUgPz8gJycpXHJcbiAgaWYgKHRleHQubGVuZ3RoID49IDYpIGtub3duLmFkZCh0ZXh0KVxyXG59XHJcblxyXG4vKipcclxuICogXHU2MjhBXHU0RTAwXHU2QkI1XHU2NTg3XHU2NzJDXHU5MUNDXHU1REYyXHU3N0U1XHU3Njg0XHU2NTRGXHU2MTFGXHU1MDNDXHUzMDAxXHU1RTM4XHU4OUMxXHU1QkM2XHU5NEE1XHU1MTk5XHU2Q0Q1XHU1MTY4XHU5MEU4XHU2NkZGXHU2MzYyXHU2MjEwICoqKlx1MzAwMlxyXG4gKiBAcGFyYW0gdGV4dCBcdTUzOUZcdTU5Q0JcdTY1ODdcdTY3MkNcdUZGMDhcdTRFRkJcdTYxMEZcdTdDN0JcdTU3OEJcdUZGMENcdTUxODVcdTkwRThcdThGNkNcdTVCNTdcdTdCMjZcdTRFMzJcdUZGMDlcdTMwMDJcclxuICogQHJldHVybnMgXHU4MTMxXHU2NTRGXHU1NDBFXHU3Njg0XHU2NTg3XHU2NzJDXHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gcmVkYWN0KHRleHQ6IHVua25vd24pOiBzdHJpbmcge1xyXG4gIGxldCBvdXQgPSBTdHJpbmcodGV4dCA/PyAnJylcclxuICBmb3IgKGNvbnN0IHZhbHVlIG9mIGtub3duKSB7XHJcbiAgICBpZiAodmFsdWUgJiYgb3V0LmluY2x1ZGVzKHZhbHVlKSkgb3V0ID0gb3V0LnNwbGl0KHZhbHVlKS5qb2luKCcqKionKVxyXG4gIH1cclxuICBmb3IgKGNvbnN0IFtyZSwgcmVwXSBvZiBQQVRURVJOUykgb3V0ID0gb3V0LnJlcGxhY2UocmUsIHJlcClcclxuICByZXR1cm4gb3V0XHJcbn1cclxuIiwgIi8vIEx1bWEgXHUwMEI3IFx1NjNBN1x1NTIzNlx1OTc2Mlx1RkYxQVx1OTE0RFx1N0Y2RVx1MzAwMVNub3dMdW1hIFx1OEZEQlx1N0EwQlx1NEUwRVx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1NjNBNVx1NTE2NVx1MzAwMVx1OTc2Mlx1Njc3Rlx1NzJCNlx1NjAwMVx1MzAwMlxyXG4vL1xyXG4vLyBcdTI2QTAgUVEgXHU3RjUxXHU1MTczXHVGRjA4T25lQm90XHVGRjA5XHU3Njg0XHU4RkRFXHU2M0E1XHU5MDNCXHU4RjkxXHU1REYyXHU3OUZCXHU5NjY0XHVGRjBDXHU3QjQ5XHU3NzQwXHU5MUNEXHU1MTk5XHVGRjFBXHU4RkQ5XHU5MUNDXHU0RTBEXHU2MzAxXHU2NzA5XHU0RUZCXHU0RjU1XHU4RkRFXHU2M0E1XHU3MkI2XHU2MDAxXHVGRjBDXHJcbi8vICAgXHU1M0VBXHU0RkREXHU3NTU5XHUzMDBDXHU4QkZCIFNub3dMdW1hIFx1OTE0RFx1N0Y2RVx1OTFDQ1x1NzY4NFx1NTczMFx1NTc0MFx1MzAwRFx1OEZEOVx1NEUwMFx1NEUyQVx1ODBGRFx1NTI5Qlx1RkYwOFx1NzUyOFx1Njc2NVx1NTIyNFx1NjVBRFx1NUI4M1x1NjcwOVx1NkNBMVx1NjcwOVx1NTcyOFx1OEREMVx1MzAwMVx1N0FFRlx1NTNFM1x1NTcyOFx1NTRFQVx1RkYwOVx1MzAwMlxyXG4vLyBcdTUyMDZcdTVDNDJcdUZGMUFcdThGRDlcdTkxQ0NcdTUzRUFcdThCQTRcdTMwMENcdTkxNERcdTdGNkUgKyBTbm93THVtYSBcdTdCQTFcdTc0MDZcdTU2NjggKyBcdTg0M0RcdTc2RDhcdTMwMERcdUZGMENcdTRFMERcdThCQTQgSFRUUFx1RkYwOHJlcS9yZXMgXHU1NzI4IGhvc3Qvcm91dGVzLnRzXHVGRjA5XHUzMDAxXHJcbi8vIFx1NEUwRFx1OEJBNFx1OTc2Mlx1Njc3RiBVSVx1RkYwQ1x1NjI0MFx1NEVFNVx1ODBGRFx1ODEzMVx1NzlCQiB3ZWJTZXJ2ZXIgXHU1MzU1XHU3MkVDXHU2RDRCXHU4QkQ1XHUzMDAyXHJcblxyXG5pbXBvcnQgeyBzcGF3biB9IGZyb20gJ25vZGU6Y2hpbGRfcHJvY2VzcydcclxuaW1wb3J0IHsgcm1TeW5jIH0gZnJvbSAnbm9kZTpmcydcclxuXHJcbmltcG9ydCB7IGxvYWRDb25maWcsIG1lcmdlQ29uZmlnLCBzYXZlQ29uZmlnIH0gZnJvbSAnLi4vY29yZS9jb25maWcuanMnXHJcbmltcG9ydCB0eXBlIHsgTHVtYUNvbmZpZyB9IGZyb20gJy4uL2NvcmUvY29uZmlnLmpzJ1xyXG5pbXBvcnQgdHlwZSB7IExvZ2dlciwgTG9nRW50cnkgfSBmcm9tICcuLi9jb3JlL2xvZ2dlci5qcydcclxuaW1wb3J0IHsgcmVnaXN0ZXJTZWNyZXQgfSBmcm9tICcuLi9jb3JlL3JlZGFjdC5qcydcclxuaW1wb3J0IHsgY29uZmlnRmlsZSwgZGF0YURpciwgZW5zdXJlRGlyIH0gZnJvbSAnLi4vY29yZS9zdG9yZS5qcydcclxuaW1wb3J0IHsgc2VuZFByaXZhdGVNZXNzYWdlIH0gZnJvbSAnLi4vb25lYm90L2FjdGlvbi5qcydcclxuaW1wb3J0IHsgZGV0ZWN0SW5zdGFsbCwgRE9XTkxPQURfUEFHRSwgcmVhZE9uZUJvdEVuZHBvaW50IH0gZnJvbSAnLi4vb25lYm90L3Nub3dsdW1hL2RldGVjdC5qcydcclxuaW1wb3J0IHR5cGUgeyBEZXRlY3RlZEVuZHBvaW50LCBJbnN0YWxsSW5mbyB9IGZyb20gJy4uL29uZWJvdC9zbm93bHVtYS9kZXRlY3QuanMnXHJcbmltcG9ydCB7IGNyZWF0ZVNub3dMdW1hTWFuYWdlciwgZGVzY3JpYmVQcm9jZXNzTGlzdEVycm9yIH0gZnJvbSAnLi4vb25lYm90L3Nub3dsdW1hL21hbmFnZXIuanMnXHJcbmltcG9ydCB0eXBlIHsgQXR0YWNoUmVzdWx0LCBTbm93THVtYU1hbmFnZXIgfSBmcm9tICcuLi9vbmVib3Qvc25vd2x1bWEvbWFuYWdlci5qcydcclxuaW1wb3J0IHR5cGUgeyBTbm93THVtYVByb2Nlc3MgfSBmcm9tICcuLi9vbmVib3Qvc25vd2x1bWEvd2VidWkuanMnXHJcblxyXG4vKiogXHU5NzYyXHU2NzdGIC9zdGF0dXMgXHU4RkQ0XHU1NkRFXHU3Njg0XHU1QjhDXHU2NTc0XHU1RkVCXHU3MTY3XHVGRjA4XHU1MjREXHU3QUVGIHNyYy9jbGllbnQvYXBpLnRzIFx1NzY4NCBTdGF0dXNQYXlsb2FkIFx1NEUwRVx1NkI2NFx1NUJGOVx1NUU5NFx1RkYwOVx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIFBhbmVsU3RhdHVzIHtcclxuICBvazogdHJ1ZVxyXG4gIGJvdFFROiBzdHJpbmdcclxuICAvKiogXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU3Njg0XHU2NjM1XHU3OUYwXHVGRjA4XHU0RUNFXHU4RkRCXHU3QTBCXHU1MjE3XHU4ODY4XHU5MUNDXHU4QkE0XHU1MjMwXHU3Njg0XHVGRjFCXHU4RkQ4XHU2Q0ExXHU4QkE0XHU1MjMwXHU1QzMxXHU2NjJGXHU3QTdBXHU0RTMyXHVGRjA5XHUzMDAyICovXHJcbiAgYm90Tmlja25hbWU6IHN0cmluZ1xyXG4gIHNub3dsdW1hOiB7XHJcbiAgICBkaXI6IHN0cmluZ1xyXG4gICAgaW5zdGFsbGVkOiBib29sZWFuXHJcbiAgICByZWFzb246IHN0cmluZ1xyXG4gICAgdmVyc2lvbjogc3RyaW5nXHJcbiAgICAvKiogU25vd0x1bWEgXHU5MTREXHU3RjZFXHU5MUNDXHU4QkZCXHU1MjMwXHU3Njg0IE9uZUJvdCBcdTU3MzBcdTU3NDBcdUZGMDhcdThCQ0FcdTY1QURcdTc1MjhcdUZGMUFcdTdBRUZcdTUzRTNcdTkxNERcdTU3MjhcdTU0RUFcdUZGMDlcdTMwMDIgKi9cclxuICAgIGVuZHBvaW50Rm91bmQ6IGJvb2xlYW5cclxuICAgIGh0dHBVcmw6IHN0cmluZ1xyXG4gICAgd3NVcmw6IHN0cmluZ1xyXG4gICAgLyoqIFx1NzNCMFx1NTcyOFx1NjcwOVx1NkNBMVx1NjcwOVx1NTcyOFx1OEZEMFx1ODg0Q1x1RkYwOFx1NjNBN1x1NTIzNlx1NTNGMFx1ODBGRFx1NTZERVx1OEJERFx1RkYwQ1x1NjIxNlx1N0FFRlx1NTNFM1x1NTcyOFx1NzZEMVx1NTQyQ1x1RkYwQ1x1NjIxNlx1NjNEMlx1NEVGNlx1NTQyRlx1NTJBOFx1NzY4NFx1OEZEQlx1N0EwQlx1OEZEOFx1NkQzQlx1Nzc0MFx1RkYwOVx1MzAwMiAqL1xyXG4gICAgcnVubmluZzogYm9vbGVhblxyXG4gICAgLyoqIFx1OTc2Mlx1Njc3Rlx1NTIxQVx1NzBCOVx1NEU4Nlx1MzAwQ1x1NTQyRlx1NTJBOFx1MzAwRFx1RkYwQ1x1OEZEOFx1NTcyOFx1N0I0OVx1N0VEM1x1Njc5Q1x1MzAwMiAqL1xyXG4gICAgc3RhcnRpbmc6IGJvb2xlYW5cclxuICAgIC8qKiBcdTZCQ0ZcdTZCMjFcdTU0MkZcdTUyQTggRFNIIFx1NjVGNlx1ODFFQVx1NTJBOFx1NTQyRlx1NTJBOFx1RkYwOFx1OTc2Mlx1Njc3Rlx1NUYwMFx1NTE3M1x1RkYwOVx1MzAwMiAqL1xyXG4gICAgYXV0b1N0YXJ0OiBib29sZWFuXHJcbiAgICAvKiogXHU2NjJGXHU0RTBEXHU2NjJGXHU2M0QyXHU0RUY2XHU4MUVBXHU1REYxXHU1NDJGXHU1MkE4XHU3Njg0XHU4RkQ5XHU0RTJBXHU4RkRCXHU3QTBCXHUzMDAyICovXHJcbiAgICBvd25zOiBib29sZWFuXHJcbiAgICAvKiogXHU2M0E3XHU1MjM2XHU1M0YwXHVGRjA4V2ViVUlcdUZGMDlcdThGRDlcdTRFMDBcdTRGQTdcdUZGMUFcdTk3NjJcdTY3N0ZcdTg5ODFcdTc1MjhcdTVCODNcdTUyMjRcdTY1QURcdTMwMENcdTgwRkRcdTRFMERcdTgwRkRcdTYzQTVcdTUxNjVcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTMwMERcdTMwMDIgKi9cclxuICAgIHdlYnVpOiB7XHJcbiAgICAgIC8qKiBcdTYzQTdcdTUyMzZcdTUzRjBcdTU3MzBcdTU3NDBcdTMwMDIgKi9cclxuICAgICAgdXJsOiBzdHJpbmdcclxuICAgICAgLyoqIFx1NjNEMlx1NEVGNlx1NjcwMFx1OEZEMVx1NEUwMFx1NkIyMVx1NURGMlx1NzdFNVx1NzY4NFx1NzY3Qlx1NUY1NVx1N0VEM1x1OEJCQVx1RkYwOFx1NEUwRFx1NTE4RFx1NzUyOFx1OEY2RVx1OEJFMlx1ODlFNlx1NTNEMVx1NzY3Qlx1NUY1NVx1RkYwOVx1MzAwMiAqL1xyXG4gICAgICBsb2dnZWRJbjogYm9vbGVhblxyXG4gICAgICAvKiogXHU3NjdCXHU1RjU1XHU0RTBEXHU0RTBBXHU2NUY2XHU3Njg0XHU0RTAwXHU1M0U1XHU0RUJBXHU4QkREXHUzMDAyICovXHJcbiAgICAgIG1lc3NhZ2U6IHN0cmluZ1xyXG4gICAgICAvKiogXHU3NjdCXHU1RjU1XHU3MkI2XHU2MDAxXHU1MjA2XHU3QzdCXHVGRjFBdW5rbm93biAvIHVuYXV0aG9yaXplZCAvIG11c3QtY2hhbmdlIC8gbG9ja2VkIC8gc3RhbGUgXHU3QjQ5XHUzMDAyICovXHJcbiAgICAgIGNvZGU6IHN0cmluZ1xyXG4gICAgICAvKiogXHU1QkM2XHU3ODAxXHU2NjJGXHU2M0QyXHU0RUY2XHU4MUVBXHU1MkE4XHU3NTFGXHU2MjEwXHU3Njg0XHVGRjA4XHU5NzYyXHU2NzdGXHU1M0VGXHU0RUU1XHU2NjNFXHU3OTNBXHVGRjA5XHUzMDAyICovXHJcbiAgICAgIHBhc3N3b3JkQXV0bzogYm9vbGVhblxyXG4gICAgfVxyXG4gICAgLyoqIFx1NjcwMFx1OEZEMVx1NEUwMFx1NkIyMVx1MzAwQ1x1NjNBNVx1NTE2NVx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1MzAwRFx1NzY4NFx1N0VEM1x1OEJCQVx1MzAwMiAqL1xyXG4gICAgYXR0YWNoOiBBdHRhY2hSZXN1bHRcclxuICB9XHJcbiAgY29uZmlnRmlsZTogc3RyaW5nXHJcbiAgZG93bmxvYWRQYWdlOiBzdHJpbmdcclxuICBsb2dzOiBMb2dFbnRyeVtdXHJcbn1cclxuXHJcbi8qKiBcdTYzQTdcdTUyMzZcdTk3NjJcdTVCRjlcdTU5MTZcdTY2QjRcdTk3MzJcdTc2ODRcdTUyQThcdTRGNUNcdUZGMUFcdThERUZcdTc1MzFcdTVDNDJcdTkwMTBcdTRFMkFcdThGNkNcdTUzRDFcdUZGMENcdTgxRUFcdThFQUJcdTRFMERcdTUwNUFcdTRFMUFcdTUyQTFcdTUyMjRcdTY1QURcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBMdW1hQ29udHJvbCB7XHJcbiAgLyoqIFx1NjNEMlx1NEVGNlx1ODhDNVx1OEY3RFx1NjVGNlx1OEMwM1x1NzUyOFx1RkYxQVx1NTJGRVx1NEU4Nlx1MzAwQ1x1ODFFQVx1NTJBOFx1NTQyRlx1NTJBOFx1MzAwRFx1NUMzMVx1NjI4QSBTbm93THVtYSBcdTYyQzlcdThENzdcdTY3NjVcdTMwMDIgKi9cclxuICBzdGFydCgpOiB2b2lkXHJcbiAgLyoqIFx1NjNEMlx1NEVGNlx1NTM3OFx1OEY3RFx1NjVGNlx1OEMwM1x1NzUyOFx1RkYxQVx1NTA1Q1x1NjM4OVx1ODFFQVx1NURGMVx1NTQyRlx1NTJBOFx1NzY4NCBTbm93THVtYVx1MzAwMiAqL1xyXG4gIHN0b3AoKTogdm9pZFxyXG4gIC8qKiBcdTYyRkNcdTRFMDBcdTRFRkRcdTk3NjJcdTY3N0ZcdTg5ODFcdTc2ODRcdTVCOENcdTY1NzRcdTcyQjZcdTYwMDFcdTMwMDIgKi9cclxuICBzdGF0dXMoKTogUGFuZWxTdGF0dXNcclxuICAvKiogXHU4QkZCXHU1RjUzXHU1MjREXHU5MTREXHU3RjZFXHVGRjA4XHU5NzYyXHU2NzdGIEdFVCAvY29uZmlnXHVGRjA5XHUzMDAyICovXHJcbiAgY29uZmlnKCk6IHsgb2s6IHRydWU7IGNvbmZpZzogTHVtYUNvbmZpZzsgY29uZmlnRmlsZTogc3RyaW5nIH1cclxuICAvKiogXHU1NDA4XHU1RTc2XHU1RTc2XHU0RkREXHU1QjU4XHU5NzYyXHU2NzdGXHU2M0QwXHU0RUE0XHU3Njg0XHU5MTREXHU3RjZFXHVGRjA4XHU5NzYyXHU2NzdGIFBPU1QgL2NvbmZpZ1x1RkYwOVx1MzAwMiAqL1xyXG4gIHNhdmUocGF0Y2g6IHVua25vd24pOiB7IG9rOiB0cnVlOyBjb25maWc6IEx1bWFDb25maWc7IHN0YXR1czogUGFuZWxTdGF0dXMgfVxyXG4gIC8qKiBcdTUzRDZcdTY3MDBcdThGRDFcdTY1RTVcdTVGRDdcdUZGMDhcdTk3NjJcdTY3N0YgR0VUIC9sb2dzXHVGRjA5XHUzMDAyICovXHJcbiAgbG9ncyhsaW1pdD86IG51bWJlcik6IHsgb2s6IHRydWU7IGxvZ3M6IExvZ0VudHJ5W10gfVxyXG4gIC8qKiBcdTU3MjhcdTdDRkJcdTdFREZcdTY1ODdcdTRFRjZcdTdCQTFcdTc0MDZcdTU2NjhcdTkxQ0NcdTYyNTNcdTVGMDBcdTY1RTVcdTVGRDdcdTY1ODdcdTRFRjZcdTU5MzlcdUZGMDhcdTk3NjJcdTY3N0ZcdTMwMENcdTYyNTNcdTVGMDBcdTY1RTVcdTVGRDdcdTY1ODdcdTRFRjZcdTU5MzlcdTMwMERcdTYzMDlcdTk0QUVcdUZGMDlcdTMwMDIgKi9cclxuICBvcGVuTG9nc0RpcigpOiBQcm9taXNlPHsgb2s6IGJvb2xlYW47IG1lc3NhZ2U6IHN0cmluZyB9PlxyXG4gIC8qKiBcdTZFMDVcdTdBN0FcdTYzRDJcdTRFRjZcdTY1NzBcdTYzNkVcdUZGMDhcdTkxNERcdTdGNkUgKyBcdTY1RTVcdTVGRDcgKyBcdTRGMUFcdThCRERcdTdGMTNcdTVCNThcdUZGMDlcdUZGMENcdTk3NjJcdTY3N0ZcdTMwMENcdThDMDNcdThCRDVcdTMwMERcdTYzMDlcdTk0QUVcdTc1MjhcdTMwMDIgKi9cclxuICByZXNldCgpOiB7IG9rOiB0cnVlOyBjb25maWc6IEx1bWFDb25maWc7IHN0YXR1czogUGFuZWxTdGF0dXMgfVxyXG4gIC8qKiBcdTY4MjFcdTlBOENcdTY3RDBcdTRFMkFcdTc2RUVcdTVGNTVcdTY2MkZcdTRFMERcdTY2MkZcdTgwRkRcdTc1MjhcdTc2ODQgU25vd0x1bWFcdUZGMDhcdTk3NjJcdTY3N0ZcdThGOTNcdTUxNjVcdTY4NDZcdThGQjlcdTRFMEFcdTc2ODRcdTUzNzNcdTY1RjZcdTY4QzBcdTY3RTVcdUZGMENcdTRFMERcdTUyQThcdTVERjJcdTRGRERcdTVCNThcdTc2ODRcdTkxNERcdTdGNkVcdUZGMDlcdTMwMDIgKi9cclxuICBjaGVja0RpcihkaXI6IHN0cmluZyk6IHsgb2s6IHRydWU7IGluc3RhbGxlZDogYm9vbGVhbjsgcmVhc29uOiBzdHJpbmc7IHZlcnNpb246IHN0cmluZyB9XHJcbiAgLyoqIFx1NTQyRlx1NTJBOCBTbm93THVtYVx1RkYwOFx1OTc2Mlx1Njc3Rlx1MzAwQ1x1NTQyRlx1NTJBOCBTbm93THVtYVx1MzAwRFx1NjMwOVx1OTRBRVx1RkYwOVx1MzAwMiAqL1xyXG4gIHNub3dsdW1hU3RhcnQoKTogUHJvbWlzZTx7IG9rOiBib29sZWFuOyBtZXNzYWdlOiBzdHJpbmcgfT5cclxuICAvKiogXHU1M0VBXHU3RUQ5XHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU2Q0U4XHU1MTY1IGhvb2tcdUZGMDhcdTk3NjJcdTY3N0ZcdTMwMENcdTYzQTVcdTUxNjVcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTMwMERcdTYzMDlcdTk0QUVcdUZGMDlcdTMwMDJcdTRGMjAgcGlkIFx1NjVGNlx1NTNFQVx1NkNFOFx1NTE2NVx1OEZEOVx1NEUwMFx1NEUyQVx1OEZEQlx1N0EwQlx1MzAwMiAqL1xyXG4gIHNub3dsdW1hQXR0YWNoKHBpZD86IG51bWJlcik6IFByb21pc2U8eyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nIH0+XHJcbiAgLyoqIFx1NjRBNFx1OTUwMFx1NkNFOFx1NTE2NVx1MzAwMiAqL1xyXG4gIHNub3dsdW1hVW5sb2FkKHBpZD86IG51bWJlcik6IFByb21pc2U8eyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nIH0+XHJcbiAgLyoqIFx1OEJGQiBRUSBcdThGREJcdTdBMEJcdTUyMTdcdTg4NjhcdUZGMDhcdTk3NjJcdTY3N0ZcdTMwMENcdTc3MEJcdTc3MEJcdTY3MDlcdTU0RUFcdTRFOUIgUVEgXHU4RkRCXHU3QTBCXHUzMDBEXHVGRjA5XHUzMDAyICovXHJcbiAgc25vd2x1bWFQcm9jZXNzZXMoKTogUHJvbWlzZTx7IG9rOiBib29sZWFuOyBtZXNzYWdlPzogc3RyaW5nOyBsaXN0OiBTbm93THVtYVByb2Nlc3NbXSB9PlxyXG4gIC8qKiBcdThCQTlcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTdFRDlcdTdCQTFcdTc0MDZcdTU0NThcdTUzRDFcdTRFMDBcdTY3NjFcdTgxRUFcdTZENEJcdTZEODhcdTYwNkZcdUZGMDhcdTU0MTFcdTVCRkNcdTdCMkMgNSBcdTZCNjVcdUZGMDlcdTMwMDIgKi9cclxuICBzbm93bHVtYVRlc3RTZW5kKCk6IFByb21pc2U8eyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nIH0+XHJcbiAgLyoqIFx1OTFDRFx1N0Y2RSBTbm93THVtYSBcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQzZcdTc4MDFcdUZGMDhcdTRFNEJcdTUyNERcdTYyNEJcdTUyQThcdThCQkVcdThGQzdcdTVCQzZcdTc4MDFcdTMwMDFcdTYzRDJcdTRFRjZcdTc2N0JcdTRFMERcdTRFMEFcdTY1RjZcdTc1MjhcdUZGMDlcdTMwMDIgKi9cclxuICBzbm93bHVtYVJlc2V0UGFzc3dvcmQoKTogUHJvbWlzZTx7IG9rOiBib29sZWFuOyBtZXNzYWdlOiBzdHJpbmcgfT5cclxuICAvKiogXHU3M0IwXHU1NzI4XHU1QjU4XHU3Njg0XHU2M0E3XHU1MjM2XHU1M0YwXHU1QkM2XHU3ODAxXHVGRjA4XHU5NzYyXHU2NzdGXHUzMDBDXHU2NjNFXHU3OTNBXHU1QkM2XHU3ODAxXHUzMDBEXHVGRjBDXHU1M0VBXHU1NzI4XHU2NzJDXHU2NzNBXHU5NzYyXHU2NzdGXHU5MUNDXHU3NzBCXHVGRjA5XHUzMDAyICovXHJcbiAgc25vd2x1bWFQYXNzd29yZCgpOiB7IG9rOiB0cnVlOyBwYXNzd29yZDogc3RyaW5nOyBhdXRvOiBib29sZWFuIH1cclxufVxyXG5cclxuLyoqIFx1ODFFQVx1NTJBOFx1NjNBNVx1NTE2NVx1NzY4NFx1OTFDRFx1OEJENVx1N0E5N1x1NTNFM1x1NEUwRVx1OTVGNFx1OTY5NFx1RkYwOFx1NkJFQlx1NzlEMlx1RkYwOVx1RkYxQVFRIFx1NzY3Qlx1NUY1NVx1NjE2Mlx1NjVGNlx1NTkxQVx1N0I0OVx1NEUwMFx1NEYxQVx1NTEzRlx1RkYwQ1x1OEQ4NVx1NjVGNlx1NUMzMVx1NjUzRVx1NUYwM1x1MzAwMiAqL1xyXG5jb25zdCBBVVRPX0FUVEFDSF9XSU5ET1cgPSA2MDAwMFxyXG5jb25zdCBBVVRPX0FUVEFDSF9JTlRFUlZBTCA9IDEwMDAwXHJcblxyXG4vKiogXHU2QkNGXHU0RTJBXHU1QjU3XHU2QkI1XHU1NzI4XHU2NUU1XHU1RkQ3XHU5MUNDXHU3Njg0XHU1QzU1XHU3OTNBXHU1NDBEXHVGRjFBXHU5NTJFXHU2NjJGXHU2MkNEXHU1RTczXHU1NDBFXHU3Njg0XHU4REVGXHU1Rjg0XHVGRjBDXHU1MDNDXHU2NjJGXHU3RUQ5XHU0RTNCXHU0RUJBXHU3NzBCXHU3Njg0XHU1NDBEXHU1QjU3XHUzMDAyICovXHJcbmNvbnN0IENPTkZJR19MQUJFTFM6IFJlY29yZDxzdHJpbmcsIHN0cmluZz4gPSB7XHJcbiAgYm90UVE6ICdcdTUyQTlcdTYyNEIgUVEgXHU1M0Y3JyxcclxuICB1c2VyUVE6ICdcdTdCQTFcdTc0MDZcdTU0NTggUVEgXHU1M0Y3JyxcclxuICBhdXRvQXR0YWNoOiAnXHU4MUVBXHU1MkE4XHU2M0E1XHU1MTY1JyxcclxuICAnc25vd2x1bWEuZGlyJzogJ1Nub3dMdW1hIFx1NzZFRVx1NUY1NScsXHJcbiAgJ3Nub3dsdW1hLmF1dG9TdGFydCc6ICdcdTgxRUFcdTUyQThcdTU0MkZcdTUyQTgnLFxyXG4gICdzbm93bHVtYS53ZWJ1aVBvcnQnOiAnXHU2M0E3XHU1MjM2XHU1M0YwXHU3QUVGXHU1M0UzJyxcclxuICAnc25vd2x1bWEud2VidWlQYXNzd29yZCc6ICdcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQzZcdTc4MDEnLFxyXG4gICdzbm93bHVtYS5wYXNzd29yZEF1dG8nOiAnXHU1QkM2XHU3ODAxXHU4MUVBXHU1MkE4XHU3NTFGXHU2MjEwXHU2ODA3XHU4QkIwJyxcclxufVxyXG5cclxuLyoqIFx1OTE0RFx1N0Y2RVx1NTAzQ1x1NTcyOFx1NjVFNVx1NUZEN1x1OTFDQ1x1NzY4NFx1NUY2Mlx1NjAwMVx1RkYwOFx1NTM5Rlx1NTlDQlx1N0M3Qlx1NTc4Qlx1NTM3M1x1NTNFRlx1RkYwQ1x1NkJENFx1OEY4M1x1NzUyOFx1NEUyNVx1NjgzQ1x1NzZGOFx1N0I0OVx1RkYwOVx1MzAwMiAqL1xyXG50eXBlIENvbmZpZ1ZhbHVlID0gc3RyaW5nIHwgbnVtYmVyIHwgYm9vbGVhblxyXG5cclxuLyoqXHJcbiAqIFx1NjI4QVx1OTE0RFx1N0Y2RVx1NjJDRFx1NUU3M1x1NjIxMFx1MzAwQ1x1NUI1N1x1NkJCNVx1OERFRlx1NUY4NCBcdTIxOTIgXHU1MDNDXHUzMDBEXHVGRjBDXHU2NUI5XHU0RkJGXHU5MDEwXHU5ODc5XHU2QkQ0XHU4RjgzXHUzMDAyXHJcbiAqIEBwYXJhbSBjZmcgXHU1QjhDXHU2NTc0XHU5MTREXHU3RjZFXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NUI1N1x1NkJCNVx1OERFRlx1NUY4NFx1NEUwRVx1NUJGOVx1NUU5NFx1NzY4NFx1NTM5Rlx1NTlDQlx1NTAzQ1x1MzAwMlxyXG4gKi9cclxuZnVuY3Rpb24gZmxhdHRlbkNvbmZpZyhjZmc6IEx1bWFDb25maWcpOiBBcnJheTxbc3RyaW5nLCBDb25maWdWYWx1ZV0+IHtcclxuICByZXR1cm4gW1xyXG4gICAgWydib3RRUScsIGNmZy5ib3RRUV0sXHJcbiAgICBbJ3VzZXJRUScsIGNmZy51c2VyUVFdLFxyXG4gICAgWydhdXRvQXR0YWNoJywgY2ZnLmF1dG9BdHRhY2hdLFxyXG4gICAgWydzbm93bHVtYS5kaXInLCBjZmcuc25vd2x1bWEuZGlyXSxcclxuICAgIFsnc25vd2x1bWEuYXV0b1N0YXJ0JywgY2ZnLnNub3dsdW1hLmF1dG9TdGFydF0sXHJcbiAgICBbJ3Nub3dsdW1hLndlYnVpUG9ydCcsIGNmZy5zbm93bHVtYS53ZWJ1aVBvcnRdLFxyXG4gICAgWydzbm93bHVtYS53ZWJ1aVBhc3N3b3JkJywgY2ZnLnNub3dsdW1hLndlYnVpUGFzc3dvcmRdLFxyXG4gICAgWydzbm93bHVtYS5wYXNzd29yZEF1dG8nLCBjZmcuc25vd2x1bWEucGFzc3dvcmRBdXRvXSxcclxuICBdXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTYyOEFcdTkxNERcdTdGNkVcdTUwM0NcdThGNkNcdTYyMTBcdTY1RTVcdTVGRDdcdTkxQ0NcdTU5N0RcdThCRkJcdTc2ODRcdTY1ODdcdTY3MkNcdUZGMUFcdTdBN0FcdTRFMzJcdTY2M0VcdTc5M0EgKFx1N0E3QSlcdUZGMENcdTVCNTdcdTdCMjZcdTRFMzJcdTVFMjZcdTVGMTVcdTUzRjdcdTMwMDJcclxuICogQHBhcmFtIHZhbHVlIFx1OTE0RFx1N0Y2RVx1NTAzQ1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTVDNTVcdTc5M0FcdTY1ODdcdTY3MkNcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIGZvcm1hdENvbmZpZ1ZhbHVlKHZhbHVlOiBDb25maWdWYWx1ZSB8IHVuZGVmaW5lZCk6IHN0cmluZyB7XHJcbiAgaWYgKHZhbHVlID09PSB1bmRlZmluZWQpIHJldHVybiAnKFx1NjVFMCknXHJcbiAgaWYgKHR5cGVvZiB2YWx1ZSA9PT0gJ3N0cmluZycpIHJldHVybiB2YWx1ZSA/IEpTT04uc3RyaW5naWZ5KHZhbHVlKSA6ICcoXHU3QTdBKSdcclxuICByZXR1cm4gU3RyaW5nKHZhbHVlKVxyXG59XHJcblxyXG4vKipcclxuICogXHU3NTFGXHU2MjEwXHU5MTREXHU3RjZFXHU1M0Q4XHU2NkY0XHU4QkY0XHU2NjBFXHVGRjFBXHU1M0VBXHU1MjE3XHU1MUZBXHU1MjREXHU1NDBFXHU0RTBEXHU1NDBDXHU3Njg0XHU1QjU3XHU2QkI1XHVGRjBDXHU1RTc2XHU1RTI2XHU0RTBBXHU2NUU3XHU1MDNDXHU1NDhDXHU2NUIwXHU1MDNDXHUzMDAyXHJcbiAqIFx1NjNBN1x1NTIzNlx1NTNGMFx1NUJDNlx1NzgwMVx1NEUwRFx1NjI1M1x1NTM3MFx1NjYwRVx1NjU4N1x1RkYwOFx1NjVCMFx1NjVFN1x1NTAzQ1x1OTBGRFx1NEUwRFx1NTFGQVx1NzNCMFx1RkYwOVx1RkYwQ1x1NTNFQVx1OEJGNFx1NUI4M1x1NjcwOVx1NkNBMVx1NjcwOVx1ODhBQlx1NjUzOVx1NTJBOFx1MzAwMlxyXG4gKiBAcGFyYW0gYmVmb3JlIFx1NEZERFx1NUI1OFx1NTI0RFx1NzY4NFx1OTE0RFx1N0Y2RVx1MzAwMlxyXG4gKiBAcGFyYW0gYWZ0ZXIgXHU0RkREXHU1QjU4XHU1NDBFXHU3Njg0XHU5MTREXHU3RjZFXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NUY2Mlx1NTk4MiBgXHU1MkE5XHU2MjRCIFFRIFx1NTNGNzogXCIxMTFcIiBcdTIxOTIgXCIyMjJcIlx1RkYxQlx1NjNBN1x1NTIzNlx1NTNGMFx1N0FFRlx1NTNFMzogNTA5OSBcdTIxOTIgNjAwMGBcdUZGMUJcdTY1RTBcdTUzRDhcdTUzMTZcdTY1RjZcdThGRDRcdTU2REVcdTdBN0FcdTRFMzJcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIGRlc2NyaWJlQ29uZmlnQ2hhbmdlcyhiZWZvcmU6IEx1bWFDb25maWcsIGFmdGVyOiBMdW1hQ29uZmlnKTogc3RyaW5nIHtcclxuICBjb25zdCBwcmV2ID0gbmV3IE1hcChmbGF0dGVuQ29uZmlnKGJlZm9yZSkpXHJcbiAgY29uc3QgcGFydHM6IHN0cmluZ1tdID0gW11cclxuICBmb3IgKGNvbnN0IFtrZXksIHZhbHVlXSBvZiBmbGF0dGVuQ29uZmlnKGFmdGVyKSkge1xyXG4gICAgY29uc3Qgb2xkVmFsdWUgPSBwcmV2LmdldChrZXkpXHJcbiAgICBpZiAob2xkVmFsdWUgPT09IHZhbHVlKSBjb250aW51ZVxyXG4gICAgY29uc3QgbGFiZWwgPSBDT05GSUdfTEFCRUxTW2tleV0gPz8ga2V5XHJcbiAgICBpZiAoa2V5ID09PSAnc25vd2x1bWEud2VidWlQYXNzd29yZCcpIHtcclxuICAgICAgcGFydHMucHVzaChgJHtsYWJlbH06IChcdTVERjJcdTY1MzlcdTUyQThcdUZGMENcdTRFMERcdTYyNTNcdTUzNzApYClcclxuICAgICAgY29udGludWVcclxuICAgIH1cclxuICAgIHBhcnRzLnB1c2goYCR7bGFiZWx9OiAke2Zvcm1hdENvbmZpZ1ZhbHVlKG9sZFZhbHVlKX0gXHUyMTkyICR7Zm9ybWF0Q29uZmlnVmFsdWUodmFsdWUpfWApXHJcbiAgfVxyXG4gIHJldHVybiBwYXJ0cy5qb2luKCdcdUZGMUInKVxyXG59XHJcblxyXG4vKipcclxuICogXHU1MjFCXHU1RUZBXHU2M0E3XHU1MjM2XHU5NzYyXHUzMDAyXHJcbiAqIEBwYXJhbSBsb2dnZXIgXHU2M0QyXHU0RUY2XHU2NUU1XHU1RkQ3XHU1NjY4XHVGRjA4XHU1MTg1XHU5MEU4XHU2MzA5XHU1MzNBXHU1N0RGXHU1M0Q2IGNvcmUgLyBzbm93bHVtYSBcdTRFMjRcdTRFMkFcdTUxRkFcdTUzRTNcdUZGMDlcdTMwMDJcclxuICogQHJldHVybnMgXHU2M0E3XHU1MjM2XHU5NzYyXHU1QjlFXHU0RjhCXHVGRjBDXHU3MkI2XHU2MDAxXHU1MTY4XHU5MEU4XHU1QzAxXHU4OEM1XHU1NzI4XHU5NUVEXHU1MzA1XHU5MUNDXHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gY3JlYXRlQ29udHJvbChsb2dnZXI6IExvZ2dlcik6IEx1bWFDb250cm9sIHtcclxuICBjb25zdCBsb2cgPSBsb2dnZXIuY2hpbGQoJ2NvcmUnKVxyXG5cclxuICBsZXQgY2ZnOiBMdW1hQ29uZmlnID0gbG9hZENvbmZpZygpXHJcbiAgLyoqIFx1N0YxM1x1NUI1OFx1NEUwQVx1NEUwMFx1NkIyMVx1NjNBMlx1NkQ0Qlx1NTIzMFx1NzY4NFx1MzAwQ1Nub3dMdW1hIFx1NTcyOFx1OEZEMFx1ODg0Q1x1MzAwRFx1RkYwOFx1OTc2Mlx1Njc3Rlx1NzJCNlx1NjAwMVx1NjYyRlx1NTQwQ1x1NkI2NVx1NjJGQ1x1NzY4NFx1RkYwQ1x1NjNBMlx1NkQ0Qlx1NTcyOFx1NTQwRVx1NTNGMFx1NTIzN1x1NjVCMFx1RkYwOVx1MzAwMiAqL1xyXG4gIGxldCBzbm93bHVtYVJ1bm5pbmcgPSBmYWxzZVxyXG4gIC8qKiBcdTZCNjNcdTU3MjhcdTYzQTJcdTZENEJcdTRFMkRcdUZGMUFcdTU0MENcdTY1RjZcdTY3NjVcdTUxRTBcdTRFMkEgL3N0YXR1cyBcdTUzRUFcdTYzQTJcdTRFMDBcdTZCMjFcdTMwMDIgKi9cclxuICBsZXQgcHJvYmluZ1Nub3dMdW1hID0gZmFsc2VcclxuXHJcbiAgLyoqXHJcbiAgICogXHU3NjdCXHU4QkIwXHU1RjUzXHU1MjREXHU5MTREXHU3RjZFXHU5MUNDXHU3Njg0XHU2MjQwXHU2NzA5XHU2NTRGXHU2MTFGXHU1MDNDXHVGRjA4XHU2M0E3XHU1MjM2XHU1M0YwXHU1QkM2XHU3ODAxXHVGRjA5XHVGRjBDXHU0RkREXHU4QkMxXHU2NUU1XHU1RkQ3XHU5MUNDXHU1MUZBXHU3M0IwXHU1QzMxXHU4OEFCXHU2MkI5XHU2Mzg5XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gc3luY1NlY3JldHMoKTogdm9pZCB7XHJcbiAgICByZWdpc3RlclNlY3JldChjZmcuc25vd2x1bWEud2VidWlQYXNzd29yZClcclxuICB9XHJcblxyXG4gIHN5bmNTZWNyZXRzKClcclxuXHJcbiAgLyoqXHJcbiAgICogXHU0RUNFIFNub3dMdW1hIFx1NzY4NFx1OTE0RFx1N0Y2RVx1OTFDQ1x1OEJGQiBPbmVCb3QgXHU1NzMwXHU1NzQwXHVGRjA4XHU1M0VBXHU3QkExXHU4QkZCXHVGRjBDXHU0RTBEXHU4RkRFXHU2M0E1XHVGRjA5XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2OEMwXHU2RDRCXHU3RUQzXHU2NzlDXHVGRjFCXHU2Q0ExXHU1ODZCXHU3NkVFXHU1RjU1XHU2NUY2IGZvdW5kPWZhbHNlXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gc25vd2x1bWFFbmRwb2ludCgpOiBEZXRlY3RlZEVuZHBvaW50IHtcclxuICAgIGlmICghY2ZnLnNub3dsdW1hLmRpcikgcmV0dXJuIHsgaHR0cFVybDogJycsIHdzVXJsOiAnJywgaHR0cFRva2VuOiAnJywgd3NUb2tlbjogJycsIGZvdW5kOiBmYWxzZSB9XHJcbiAgICByZXR1cm4gcmVhZE9uZUJvdEVuZHBvaW50KGNmZy5zbm93bHVtYS5kaXIsIGNmZy5ib3RRUSlcclxuICB9XHJcblxyXG4gIGNvbnN0IHNub3dsdW1hOiBTbm93THVtYU1hbmFnZXIgPSBjcmVhdGVTbm93THVtYU1hbmFnZXIoe1xyXG4gICAgZGlyOiAoKSA9PiBjZmcuc25vd2x1bWEuZGlyLFxyXG4gICAgcG9ydDogKCkgPT4gY2ZnLnNub3dsdW1hLndlYnVpUG9ydCxcclxuICAgIHBhc3N3b3JkOiAoKSA9PiBjZmcuc25vd2x1bWEud2VidWlQYXNzd29yZCxcclxuICAgIGJvdFFROiAoKSA9PiBjZmcuYm90UVEsXHJcbiAgICBlbmRwb2ludDogKCkgPT4gc25vd2x1bWFFbmRwb2ludCgpLFxyXG4gICAgLy8gXHU2M0E3XHU1MjM2XHU1M0YwXHU1QkM2XHU3ODAxXHU3NTMxXHU2M0QyXHU0RUY2XHU4MUVBXHU1MkE4XHU3NTFGXHU2MjEwXHU1RTc2XHU0RkREXHU1QjU4XHVGRjBDXHU0RTNCXHU0RUJBXHU0RTBEXHU3NTI4XHU3QkExXHJcbiAgICBzYXZlUGFzc3dvcmQ6IChwdzogc3RyaW5nLCBhdXRvOiBib29sZWFuKTogdm9pZCA9PiB7XHJcbiAgICAgIGNmZyA9IHNhdmVDb25maWcoeyAuLi5jZmcsIHNub3dsdW1hOiB7IC4uLmNmZy5zbm93bHVtYSwgd2VidWlQYXNzd29yZDogcHcsIHBhc3N3b3JkQXV0bzogYXV0byB9IH0pXHJcbiAgICAgIHN5bmNTZWNyZXRzKClcclxuICAgIH0sXHJcbiAgICBsb2c6IGxvZ2dlci5jaGlsZCgnc25vd2x1bWEnKSxcclxuICB9KVxyXG5cclxuICAvKipcclxuICAgKiBcdTU0MEVcdTUzRjBcdTUyMzdcdTY1QjBcdTMwMENTbm93THVtYSBcdTU3MjhcdThGRDBcdTg4NENcdTMwMERcdTc2ODRcdTdGMTNcdTVCNThcdUZGMDgvc3RhdHVzIFx1NkJDRiAyIFx1NzlEMlx1NEYxQVx1OEMwM1x1NEUwMFx1NkIyMVx1RkYwQ1x1OEZEOVx1OTFDQ1x1NEUwRFx1OTYzQlx1NTg1RVx1NUI4M1x1RkYwOVx1MzAwMlxyXG4gICAqIFx1OTg3QVx1NEZCRlx1OEJBOVx1MzAwQ1FRIFx1NURGMlx1NjNBNVx1NTE2NVx1MzAwRFx1OERERlx1NEUwQVx1NzcxRlx1NUI5RVx1NzJCNlx1NjAwMVx1RkYxQVNub3dMdW1hIFx1NTA1Q1x1NEU4Nlx1MzAwMVFRIFx1NTE3M1x1NEU4Nlx1OTBGRFx1N0I5N1x1NjcyQVx1NjNBNVx1NTE2NVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NTIzN1x1NjVCMFx1NTQwRVx1NzY4NFx1N0VEM1x1Njc5Q1x1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIHJlZnJlc2hTbm93THVtYVJ1bm5pbmcoKTogUHJvbWlzZTxib29sZWFuPiB7XHJcbiAgICBpZiAocHJvYmluZ1Nub3dMdW1hKSByZXR1cm4gc25vd2x1bWFSdW5uaW5nXHJcbiAgICBwcm9iaW5nU25vd0x1bWEgPSB0cnVlXHJcbiAgICB0cnkge1xyXG4gICAgICBzbm93bHVtYVJ1bm5pbmcgPSBhd2FpdCBzbm93bHVtYS5ydW5uaW5nKClcclxuICAgIH0gY2F0Y2gge1xyXG4gICAgICBzbm93bHVtYVJ1bm5pbmcgPSBmYWxzZVxyXG4gICAgfSBmaW5hbGx5IHtcclxuICAgICAgcHJvYmluZ1Nub3dMdW1hID0gZmFsc2VcclxuICAgIH1cclxuICAgIHRyeSB7XHJcbiAgICAgIGF3YWl0IHNub3dsdW1hLnJlY29uY2lsZUF0dGFjaChzbm93bHVtYVJ1bm5pbmcpXHJcbiAgICB9IGNhdGNoIHtcclxuICAgICAgLy8gXHU1QkY5XHU4RDI2XHU1OTMxXHU4RDI1XHU0RTBEXHU1RjcxXHU1NENEXHU3MkI2XHU2MDAxXHU2NzJDXHU4RUFCXHVGRjBDXHU0RTBCXHU0RTAwXHU4RjZFXHU1MThEXHU1QkY5XHJcbiAgICB9XHJcbiAgICByZXR1cm4gc25vd2x1bWFSdW5uaW5nXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTYzRDJcdTRFRjZcdTg4QzVcdThGN0RcdTY1RjZcdTU5ODJcdTY3OUNcdTUyRkVcdTRFODZcdTMwMENcdTgxRUFcdTUyQThcdTU0MkZcdTUyQThcdTMwMERcdUZGMUFcdTYyOEEgU25vd0x1bWEgXHU2MkM5XHU4RDc3XHU2NzY1XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICovXHJcbiAgYXN5bmMgZnVuY3Rpb24gYXV0b1N0YXJ0U25vd0x1bWEoKTogUHJvbWlzZTx2b2lkPiB7XHJcbiAgICBjb25zdCBpbnN0ID0gZGV0ZWN0SW5zdGFsbChjZmcuc25vd2x1bWEuZGlyKVxyXG4gICAgaWYgKCFpbnN0Lmluc3RhbGxlZCkge1xyXG4gICAgICBsb2cuaW5mbyhgXHU2Q0ExXHU4MUVBXHU1MkE4XHU1NDJGXHU1MkE4IFNub3dMdW1hXHVGRjFBJHtpbnN0LnJlYXNvbn1gKVxyXG4gICAgICByZXR1cm5cclxuICAgIH1cclxuICAgIGlmIChhd2FpdCBzbm93bHVtYS5ydW5uaW5nKCkpIHtcclxuICAgICAgc25vd2x1bWFSdW5uaW5nID0gdHJ1ZVxyXG4gICAgICBsb2cuaW5mbygnU25vd0x1bWEgXHU1REYyXHU3RUNGXHU1NzI4XHU4RkQwXHU4ODRDJylcclxuICAgICAgcmV0dXJuXHJcbiAgICB9XHJcbiAgICBjb25zdCByZXN1bHQgPSBhd2FpdCBzbm93bHVtYS5zdGFydCgpXHJcbiAgICBzbm93bHVtYVJ1bm5pbmcgPSByZXN1bHQub2tcclxuICAgIGxvZy5pbmZvKGBcdTgxRUFcdTUyQThcdTU0MkZcdTUyQTggU25vd0x1bWFcdUZGMUEke3Jlc3VsdC5tZXNzYWdlfWApXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTYzRDJcdTRFRjZcdTg4QzVcdThGN0RcdTY1RjZcdTU5ODJcdTY3OUNcdTUyRkVcdTRFODZcdTMwMENcdTgxRUFcdTUyQThcdTYzQTVcdTUxNjVcdTMwMERcdUZGMUFcdTYzMDlcdTVERjJcdTRGRERcdTVCNThcdTc2ODRcdTUyQTlcdTYyNEJcdTUzRjdcdTZDRThcdTUxNjVcdUZGMENcdTk2NTBcdTY1RjZcdTkxQ0RcdThCRDVcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICAgKi9cclxuICBhc3luYyBmdW5jdGlvbiBhdXRvQXR0YWNoQm90KCk6IFByb21pc2U8dm9pZD4ge1xyXG4gICAgaWYgKCFjZmcuYm90UVEpIHtcclxuICAgICAgbG9nLmluZm8oJ1x1NkNBMVx1ODFFQVx1NTJBOFx1NjNBNVx1NTE2NVx1RkYxQVx1OEZEOFx1NkNBMVx1NTg2Qlx1NTJBOVx1NjI0QiBRUSBcdTUzRjcnKVxyXG4gICAgICByZXR1cm5cclxuICAgIH1cclxuICAgIGlmICghKGF3YWl0IHNub3dsdW1hLnJ1bm5pbmcoKSkpIHtcclxuICAgICAgbG9nLmluZm8oJ1x1NkNBMVx1ODFFQVx1NTJBOFx1NjNBNVx1NTE2NVx1RkYxQVNub3dMdW1hIFx1NkNBMVx1NTcyOFx1OEZEMFx1ODg0QycpXHJcbiAgICAgIHJldHVyblxyXG4gICAgfVxyXG4gICAgY29uc3QgZGVhZGxpbmUgPSBEYXRlLm5vdygpICsgQVVUT19BVFRBQ0hfV0lORE9XXHJcbiAgICBmb3IgKDs7KSB7XHJcbiAgICAgIGNvbnN0IHJlc3VsdCA9IGF3YWl0IHNub3dsdW1hLmF0dGFjaEJvdCgpXHJcbiAgICAgIGlmIChyZXN1bHQub2spIHJldHVyblxyXG4gICAgICBpZiAoRGF0ZS5ub3coKSA+PSBkZWFkbGluZSkgcmV0dXJuXHJcbiAgICAgIGF3YWl0IG5ldyBQcm9taXNlKChyZXNvbHZlKSA9PiBzZXRUaW1lb3V0KHJlc29sdmUsIEFVVE9fQVRUQUNIX0lOVEVSVkFMKSlcclxuICAgIH1cclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NjJGQ1x1NEUwMFx1NEVGRFx1OTc2Mlx1Njc3Rlx1ODk4MVx1NzY4NFx1NUI4Q1x1NjU3NFx1NzJCNlx1NjAwMVx1RkYwOFx1OTc2Mlx1Njc3Rlx1NkJDRiAyIFx1NzlEMlx1OEY2RVx1OEJFMlx1NEUwMFx1NkIyMVx1RkYwOVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NzJCNlx1NjAwMVx1NUJGOVx1OEM2MVx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIHN0YXR1cygpOiBQYW5lbFN0YXR1cyB7XHJcbiAgICBjb25zdCBpbnN0OiBJbnN0YWxsSW5mbyA9IGRldGVjdEluc3RhbGwoY2ZnLnNub3dsdW1hLmRpcilcclxuICAgIGNvbnN0IGF1dG8gPSBzbm93bHVtYUVuZHBvaW50KClcclxuICAgIGNvbnN0IHdlYnVpU3RhdGUgPSBzbm93bHVtYS5sb2dpblN0YXRlKClcclxuICAgIC8vIFx1NTNFQVx1NTcyOFx1NTQwRVx1NTNGMFx1NjNBMlx1MzAwQ1Nub3dMdW1hIFx1NTcyOFx1NEUwRFx1NTcyOFx1OEREMVx1MzAwRFx1RkYxQlx1NzY3Qlx1NUY1NVx1NjYyRlx1NjBGMFx1NjAyN1x1NzY4NFx1RkYwQ1x1OEY2RVx1OEJFMlx1N0VERFx1NEUwRFx1ODlFNlx1NTNEMSAvYXBpL2xvZ2luXHJcbiAgICB2b2lkIHJlZnJlc2hTbm93THVtYVJ1bm5pbmcoKVxyXG4gICAgcmV0dXJuIHtcclxuICAgICAgb2s6IHRydWUsXHJcbiAgICAgIGJvdFFROiBjZmcuYm90UVEsXHJcbiAgICAgIGJvdE5pY2tuYW1lOiBzbm93bHVtYS5ib3ROaWNrbmFtZSxcclxuICAgICAgc25vd2x1bWE6IHtcclxuICAgICAgICBkaXI6IGNmZy5zbm93bHVtYS5kaXIsXHJcbiAgICAgICAgaW5zdGFsbGVkOiBpbnN0Lmluc3RhbGxlZCxcclxuICAgICAgICByZWFzb246IGluc3QucmVhc29uLFxyXG4gICAgICAgIHZlcnNpb246IGluc3QudmVyc2lvbixcclxuICAgICAgICBlbmRwb2ludEZvdW5kOiBhdXRvLmZvdW5kLFxyXG4gICAgICAgIGh0dHBVcmw6IGF1dG8uaHR0cFVybCxcclxuICAgICAgICB3c1VybDogYXV0by53c1VybCxcclxuICAgICAgICBydW5uaW5nOiBzbm93bHVtYVJ1bm5pbmcsXHJcbiAgICAgICAgc3RhcnRpbmc6IHNub3dsdW1hLmlzU3RhcnRpbmcoKSxcclxuICAgICAgICBhdXRvU3RhcnQ6IGNmZy5zbm93bHVtYS5hdXRvU3RhcnQsXHJcbiAgICAgICAgb3duczogc25vd2x1bWEub3duc1Byb2Nlc3MsXHJcbiAgICAgICAgd2VidWk6IHtcclxuICAgICAgICAgIHVybDogc25vd2x1bWEud2VidWlVcmwsXHJcbiAgICAgICAgICBsb2dnZWRJbjogd2VidWlTdGF0ZS5vayxcclxuICAgICAgICAgIG1lc3NhZ2U6IHdlYnVpU3RhdGUubWVzc2FnZSxcclxuICAgICAgICAgIGNvZGU6IHdlYnVpU3RhdGUuY29kZSxcclxuICAgICAgICAgIHBhc3N3b3JkQXV0bzogY2ZnLnNub3dsdW1hLnBhc3N3b3JkQXV0byxcclxuICAgICAgICB9LFxyXG4gICAgICAgIGF0dGFjaDogc25vd2x1bWEubGFzdEF0dGFjaCxcclxuICAgICAgfSxcclxuICAgICAgY29uZmlnRmlsZTogY29uZmlnRmlsZSgpLFxyXG4gICAgICBkb3dubG9hZFBhZ2U6IERPV05MT0FEX1BBR0UsXHJcbiAgICAgIGxvZ3M6IGxvZ2dlci5yZWNlbnQoMjAwKSxcclxuICAgIH1cclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1OTc2Mlx1Njc3Rlx1NzBCOVx1MzAwQ1x1NTQyRlx1NTJBOCBTbm93THVtYVx1MzAwRFx1RkYxQVx1NjJDOVx1OEQ3N1x1OEZEQlx1N0EwQlx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NTQyRlx1NTJBOFx1N0VEM1x1Njc5Q1x1NEUwRVx1NEUwMFx1NTNFNVx1OEJERFx1OEJGNFx1NjYwRVx1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIHNub3dsdW1hU3RhcnQoKTogUHJvbWlzZTx7IG9rOiBib29sZWFuOyBtZXNzYWdlOiBzdHJpbmcgfT4ge1xyXG4gICAgY29uc3QgcmVzdWx0ID0gYXdhaXQgc25vd2x1bWEuc3RhcnQoKVxyXG4gICAgc25vd2x1bWFSdW5uaW5nID0gcmVzdWx0Lm9rIHx8IChhd2FpdCBzbm93bHVtYS5ydW5uaW5nKCkpXHJcbiAgICByZXR1cm4gcmVzdWx0XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTk3NjJcdTY3N0ZcdTcwQjlcdTMwMENcdTYzQTVcdTUxNjVcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTMwMERcdUZGMUFcdTUzRUFcdTdFRDlcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTZDRThcdTUxNjVcdTMwMDJcclxuICAgKiBAcGFyYW0gcGlkIFx1NjMwN1x1NUI5QVx1ODk4MVx1NkNFOFx1NTE2NVx1NzY4NFx1OEZEQlx1N0EwQlx1NTNGN1x1RkYwOFx1NTQxMVx1NUJGQ1x1OTAxMFx1ODg0Q1x1NkNFOFx1NTE2NVx1NjVGNlx1NEYyMFx1RkYwOVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjNBNVx1NTE2NVx1N0VEM1x1Njc5Q1x1NEUwRVx1NEUwMFx1NTNFNVx1OEJERFx1OEJGNFx1NjYwRVx1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIHNub3dsdW1hQXR0YWNoKHBpZD86IG51bWJlcik6IFByb21pc2U8eyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nIH0+IHtcclxuICAgIGNvbnN0IHJlc3VsdCA9IGF3YWl0IHNub3dsdW1hLmF0dGFjaEJvdChwaWQpXHJcbiAgICByZXR1cm4geyBvazogcmVzdWx0Lm9rLCBtZXNzYWdlOiByZXN1bHQubWVzc2FnZSB9XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTY0QTRcdTk1MDBcdTY3RDBcdTRFMkFcdThGREJcdTdBMEJcdTc2ODRcdTZDRThcdTUxNjVcdTMwMDJcclxuICAgKiBAcGFyYW0gcGlkIFx1NjMwN1x1NUI5QVx1OEZEQlx1N0EwQlx1NTNGN1x1RkYxQlx1NEUwRFx1NEYyMFx1NjVGNlx1NjRBNFx1OTUwMFx1NjcwMFx1OEZEMVx1NEUwMFx1NkIyMVx1NkNFOFx1NTE2NVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjRBNFx1OTUwMFx1N0VEM1x1Njc5Q1x1NEUwRVx1NEUwMFx1NTNFNVx1OEJERFx1OEJGNFx1NjYwRVx1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIHNub3dsdW1hVW5sb2FkKHBpZD86IG51bWJlcik6IFByb21pc2U8eyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nIH0+IHtcclxuICAgIHJldHVybiBzbm93bHVtYS51bmxvYWRMYXN0KHBpZClcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1OEJGQiBRUSBcdThGREJcdTdBMEJcdTUyMTdcdTg4NjhcdUZGMDhcdTk3NjJcdTY3N0ZcdTMwMENcdTc3MEJcdTc3MEJcdTY3MDlcdTU0RUFcdTRFOUIgUVEgXHU4RkRCXHU3QTBCXHUzMDBEXHVGRjA5XHUzMDAyXHJcbiAgICogXHU4QkE0XHU0RTBEXHU1MUZBXHU1M0Y3XHU3Njg0XHU4RkRCXHU3QTBCXHU0RjFBXHU4QkE5IFNub3dMdW1hIFx1OTFDRFx1NjVCMFx1NjNBMlx1NkQ0Qlx1NEUwMFx1NkIyMVx1OEQyNlx1NTNGN1x1RkYxQVx1NUI4M1x1NzY4NFx1OEQyNlx1NTNGN1x1N0YxM1x1NUI1OFx1NTNFQVx1NTcyOFx1MzAwQ1x1ODEwRlx1MzAwRFx1NjVGNlx1NTIzN1x1NjVCMFx1RkYwQ1xyXG4gICAqIFx1OTAwMFx1NTFGQVx1NTE4RFx1NzY3Qlx1NUY1NVx1NTQwRVx1NTNFRlx1ODBGRFx1NEUwMFx1NzZGNFx1OEZENFx1NTZERVx1NjVFN1x1NzY4NCBudWxsXHVGRjBDXHU1MTQ5XHU5NzYwXHU4QkZCXHU1MjE3XHU4ODY4XHU3RUEwXHU2QjYzXHU0RTBEXHU4RkM3XHU2NzY1XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU4RkRCXHU3QTBCXHU1MjE3XHU4ODY4XHVGRjFCXHU2M0E3XHU1MjM2XHU1M0YwXHU3NjdCXHU0RTBEXHU0RTBBXHU2NUY2IG9rPWZhbHNlICsgXHU1MzlGXHU1NkUwXHUzMDAyXHJcbiAgICovXHJcbiAgYXN5bmMgZnVuY3Rpb24gc25vd2x1bWFQcm9jZXNzZXMoKTogUHJvbWlzZTx7IG9rOiBib29sZWFuOyBtZXNzYWdlPzogc3RyaW5nOyBsaXN0OiBTbm93THVtYVByb2Nlc3NbXSB9PiB7XHJcbiAgICB0cnkge1xyXG4gICAgICBjb25zdCBsaXN0ID0gYXdhaXQgc25vd2x1bWEucHJvY2Vzc2VzKClcclxuICAgICAgY29uc3QgcmVmcmVzaGVkID0gYXdhaXQgUHJvbWlzZS5hbGwoXHJcbiAgICAgICAgbGlzdC5tYXAoYXN5bmMgKGl0ZW0pID0+IHtcclxuICAgICAgICAgIGxvZy5pbmZvKGBcdThGREJcdTdBMEIgJHtpdGVtLnBpZH0gXHU3Njg0XHU4RDI2XHU1M0Y3ICB1aW46ICR7aXRlbS51aW59YClcclxuICAgICAgICAgIGlmIChpdGVtLnVpbikgcmV0dXJuIGl0ZW1cclxuICAgICAgICAgIHRyeSB7XHJcbiAgICAgICAgICAgIHJldHVybiAoYXdhaXQgc25vd2x1bWEucmVmcmVzaFByb2Nlc3MoaXRlbS5waWQpKSA/PyBpdGVtXHJcbiAgICAgICAgICB9IGNhdGNoIHtcclxuICAgICAgICAgICAgLy8gXHU1MzU1XHU0RTJBXHU4RkRCXHU3QTBCXHU1MjM3XHU2NUIwXHU1OTMxXHU4RDI1XHU0RTBEXHU1RjcxXHU1NENEXHU2NTc0XHU1RjIwXHU1MjE3XHU4ODY4XHVGRjFBXHU0RkREXHU3NTU5XHU1MzlGXHU2ODM3XHVGRjBDXHU0RTNCXHU0RUJBXHU4RkQ4XHU4MEZEXHU3NzBCXHU1MjMwXHU1MTc2XHU0RUQ2XHU4RkRCXHU3QTBCXHJcbiAgICAgICAgICAgIHJldHVybiBpdGVtXHJcbiAgICAgICAgICB9XHJcbiAgICAgICAgfSksXHJcbiAgICAgIClcclxuICAgICAgcmV0dXJuIHtcclxuICAgICAgICBvazogdHJ1ZSxcclxuICAgICAgICBsaXN0OiByZWZyZXNoZWQsXHJcbiAgICAgICAgbWVzc2FnZTogcmVmcmVzaGVkLmxlbmd0aCA/ICcnIDogJ1Nub3dMdW1hIFx1OEZEOFx1NkNBMVx1NzcwQlx1NTIzMCBRUSBcdThGREJcdTdBMEJcdUZGMUFcdTUxNDhcdTYyOEFcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTkwQTNcdTRFMkEgUVEgXHU2MjUzXHU1RjAwJyxcclxuICAgICAgfVxyXG4gICAgfSBjYXRjaCAoZXJyb3IpIHtcclxuICAgICAgcmV0dXJuIHsgb2s6IGZhbHNlLCBtZXNzYWdlOiBkZXNjcmliZVByb2Nlc3NMaXN0RXJyb3IoZXJyb3IpLCBsaXN0OiBbXSB9XHJcbiAgICB9XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdThCQTlcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTdFRDlcdTdCQTFcdTc0MDZcdTU0NThcdTUzRDFcdTRFMDBcdTY3NjFcdTgxRUFcdTZENEJcdTZEODhcdTYwNkZcdUZGMUFcdTUxNDhcdTc4NkVcdThCQTRcdTkxNERcdTdGNkVcdTU0OEMgU25vd0x1bWEgXHU5MEZEXHU1NzI4XHU0RjREXHVGRjBDXHU1MThEXHU4RDcwIE9uZUJvdCBIVFRQXHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU1M0QxXHU5MDAxXHU3RUQzXHU2NzlDXHU0RTBFXHU0RTAwXHU1M0U1XHU4QkREXHU4QkY0XHU2NjBFXHUzMDAyXHJcbiAgICovXHJcbiAgYXN5bmMgZnVuY3Rpb24gc25vd2x1bWFUZXN0U2VuZCgpOiBQcm9taXNlPHsgb2s6IGJvb2xlYW47IG1lc3NhZ2U6IHN0cmluZyB9PiB7XHJcbiAgICBjb25zdCBib3QgPSBjZmcuYm90UVEudHJpbSgpXHJcbiAgICBjb25zdCBvd25lciA9IGNmZy51c2VyUVEudHJpbSgpXHJcbiAgICBpZiAoIS9eXFxkezUsMTF9JC8udGVzdChib3QpKSByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6ICdcdTY3M0FcdTU2NjhcdTRFQkEgUVEgXHU1M0Y3XHU4OTgxIDV+MTEgXHU0RjREXHU3RUFGXHU2NTcwXHU1QjU3JyB9XHJcbiAgICBpZiAoIS9eXFxkezUsMTF9JC8udGVzdChvd25lcikpIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogJ1x1N0JBMVx1NzQwNlx1NTQ1OCBRUSBcdTUzRjdcdTg5ODEgNX4xMSBcdTRGNERcdTdFQUZcdTY1NzBcdTVCNTcnIH1cclxuICAgIGlmIChib3QgPT09IG93bmVyKSByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6ICdcdTdCQTFcdTc0MDZcdTU0NTggUVEgXHU1M0Y3XHU1NDhDXHU2NzNBXHU1NjY4XHU0RUJBIFFRIFx1NTNGN1x1NEUwRFx1ODBGRFx1NzZGOFx1NTQwQycgfVxyXG4gICAgY29uc3QgaW5zdDogSW5zdGFsbEluZm8gPSBkZXRlY3RJbnN0YWxsKGNmZy5zbm93bHVtYS5kaXIpXHJcbiAgICBpZiAoIWluc3QuaW5zdGFsbGVkKSByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6IGluc3QucmVhc29uIH1cclxuICAgIGlmICghKGF3YWl0IHNub3dsdW1hLnJ1bm5pbmcoKSkpIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogJ1Nub3dMdW1hIFx1NkNBMVx1NTcyOFx1OEZEMFx1ODg0Q1x1RkYxQVx1NTE0OFx1NjI4QVx1NUI4M1x1NTQyRlx1NTJBOFx1OEQ3N1x1Njc2NScgfVxyXG4gICAgY29uc3QgcmVzdWx0ID0gYXdhaXQgc2VuZFByaXZhdGVNZXNzYWdlKFxyXG4gICAgICBzbm93bHVtYUVuZHBvaW50KCksXHJcbiAgICAgIG93bmVyLFxyXG4gICAgICAnXHUzMDEwTHVtYSBcdTgxRUFcdTZENEJcdTMwMTFcdTY1MzZcdTUyMzBcdThGRDlcdTY3NjFcdTZEODhcdTYwNkZcdThCRjRcdTY2MEVcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTVERjJcdTdFQ0ZcdTgwRkRcdTZCNjNcdTVFMzhcdTUzRDFcdTZEODhcdTYwNkZcdTRFODZcdTMwMDInLFxyXG4gICAgICB7IGxvZyB9LFxyXG4gICAgKVxyXG4gICAgaWYgKHJlc3VsdC5vaykgbG9nLmluZm8oJ1x1ODFFQVx1NkQ0Qlx1NkQ4OFx1NjA2Rlx1NURGMlx1NTNEMVx1NTIzMFx1N0JBMVx1NzQwNlx1NTQ1OCBRUScpXHJcbiAgICBlbHNlIGxvZy53YXJuKGBcdTgxRUFcdTZENEJcdTZEODhcdTYwNkZcdTZDQTFcdTUzRDFcdTUxRkFcdTUzQkJcdUZGMUEke3Jlc3VsdC5tZXNzYWdlfWApXHJcbiAgICByZXR1cm4gcmVzdWx0XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTkxQ0RcdTdGNkVcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQzZcdTc4MDFcdUZGMUFcdTUwNUMgU25vd0x1bWEgXHUyMTkyIFx1NTIyMFx1NjVFN1x1NTFFRFx1NjM2RSBcdTIxOTIgXHU3NTI4XHU2M0QyXHU0RUY2XHU3NTFGXHU2MjEwXHU3Njg0XHU2NUIwXHU1QkM2XHU3ODAxXHU5MUNEXHU1NDJGXHUzMDAyXHJcbiAgICogXHU3NTI4XHU0RThFXHUzMDBDXHU0RTRCXHU1MjREXHU2MjRCXHU1MkE4XHU4QkJFXHU4RkM3XHU1QkM2XHU3ODAxXHVGRjBDXHU2M0QyXHU0RUY2XHU3NjdCXHU0RTBEXHU0RTBBXHUzMDBEXHU3Njg0XHU2MEM1XHU1MUI1XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU3RUQzXHU2NzlDXHU0RTBFXHU0RTAwXHU1M0U1XHU4QkREXHU4QkY0XHU2NjBFXHUzMDAyXHJcbiAgICovXHJcbiAgYXN5bmMgZnVuY3Rpb24gc25vd2x1bWFSZXNldFBhc3N3b3JkKCk6IFByb21pc2U8eyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nIH0+IHtcclxuICAgIGNvbnN0IHJlc3VsdCA9IGF3YWl0IHNub3dsdW1hLnJlc2V0UGFzc3dvcmQoKVxyXG4gICAgc25vd2x1bWFSdW5uaW5nID0gcmVzdWx0Lm9rIHx8IChhd2FpdCBzbm93bHVtYS5ydW5uaW5nKCkpXHJcbiAgICByZXR1cm4gcmVzdWx0XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTU3MjhcdTdDRkJcdTdFREZcdTY1ODdcdTRFRjZcdTdCQTFcdTc0MDZcdTU2NjhcdTkxQ0NcdTYyNTNcdTVGMDBcdTY1RTVcdTVGRDdcdTY1ODdcdTRFRjZcdTU5MzlcdUZGMDhcdTRFMERcdTVCNThcdTU3MjhcdTVDMzFcdTUxNDhcdTVFRkFcdTUxRkFcdTY3NjVcdUZGMDlcdTMwMDJcclxuICAgKiBcdTRFMERcdTgwRkRcdTVFMjYgd2luZG93c0hpZGVcdUZGMUFOb2RlIFx1NEYxQVx1NjI4QVx1NUI4M1x1N0ZGQlx1OEJEMVx1NjIxMCBTVEFSVFVQSU5GTyBcdTc2ODQgU1dfSElERVx1RkYwQ1x1OEQ0NFx1NkU5MFx1N0JBMVx1NzQwNlx1NTY2OFx1N0E5N1x1NTNFM1x1NEYxQVx1OERERlx1Nzc0MFx1ODhBQlx1OTY5MFx1ODVDRlx1RkYwOFx1NjI1M1x1NUYwMFx1NTM3NFx1NzcwQlx1NEUwRFx1ODlDMVx1RkYwOVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1N0VEM1x1Njc5Q1x1NEUwRVx1NjU4N1x1NEVGNlx1NTkzOVx1OERFRlx1NUY4NFx1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIG9wZW5Mb2dzRGlyKCk6IFByb21pc2U8eyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nIH0+IHtcclxuICAgIGNvbnN0IGRpciA9IGVuc3VyZURpcihkYXRhRGlyKCdsb2dzJykpXHJcbiAgICByZXR1cm4gbmV3IFByb21pc2UoKHJlc29sdmUpID0+IHtcclxuICAgICAgY29uc3QgY2hpbGQgPSBzcGF3bignZXhwbG9yZXIuZXhlJywgW2Rpcl0sIHsgZGV0YWNoZWQ6IHRydWUsIHN0ZGlvOiAnaWdub3JlJyB9KVxyXG4gICAgICBjaGlsZC5vbmNlKCdlcnJvcicsIChlcnJvcjogRXJyb3IpID0+IHtcclxuICAgICAgICBsb2cud2FybihgXHU2MjUzXHU1RjAwXHU2NUU1XHU1RkQ3XHU2NTg3XHU0RUY2XHU1OTM5XHU1OTMxXHU4RDI1XHVGRjFBJHtlcnJvci5tZXNzYWdlfWApXHJcbiAgICAgICAgcmVzb2x2ZSh7IG9rOiBmYWxzZSwgbWVzc2FnZTogYFx1NjI1M1x1NEUwRFx1NUYwMFx1NjVFNVx1NUZEN1x1NjU4N1x1NEVGNlx1NTkzOVx1RkYxQSR7ZXJyb3IubWVzc2FnZX1gIH0pXHJcbiAgICAgIH0pXHJcbiAgICAgIGNoaWxkLm9uY2UoJ3NwYXduJywgKCkgPT4ge1xyXG4gICAgICAgIGNoaWxkLnVucmVmKClcclxuICAgICAgICByZXNvbHZlKHsgb2s6IHRydWUsIG1lc3NhZ2U6IGBcdTY1RTVcdTVGRDdcdTY1ODdcdTRFRjZcdTU5MzlcdTc2RUVcdTVGNTVcdUZGMUEke2Rpcn1gIH0pXHJcbiAgICAgIH0pXHJcbiAgICB9KVxyXG4gIH1cclxuXHJcbiAgcmV0dXJuIHtcclxuICAgIC8qKlxyXG4gICAgICogXHU2M0QyXHU0RUY2XHU4OEM1XHU4RjdEXHU2NUY2XHU4QzAzXHU3NTI4XHVGRjFBXHU1MTQ4XHU2MzA5XHU5NzAwXHU2MkM5XHU4RDc3IFNub3dMdW1hXHVGRjBDXHU1MThEXHU2MzA5XHU5NzAwXHU4MUVBXHU1MkE4XHU2M0E1XHU1MTY1XHU1MkE5XHU2MjRCXHU1M0Y3XHUzMDAyXHJcbiAgICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICAgICAqL1xyXG4gICAgc3RhcnQoKTogdm9pZCB7XHJcbiAgICAgIHZvaWQgKGFzeW5jICgpID0+IHtcclxuICAgICAgICBpZiAoY2ZnLnNub3dsdW1hLmF1dG9TdGFydCkgYXdhaXQgYXV0b1N0YXJ0U25vd0x1bWEoKVxyXG4gICAgICAgIGlmIChjZmcuYXV0b0F0dGFjaCkgYXdhaXQgYXV0b0F0dGFjaEJvdCgpXHJcbiAgICAgIH0pKCkuY2F0Y2goKGVycm9yOiB1bmtub3duKSA9PiB7XHJcbiAgICAgICAgbG9nLndhcm4oJ1x1ODFFQVx1NTJBOFx1NTQyRlx1NTJBOCAvIFx1ODFFQVx1NTJBOFx1NjNBNVx1NTE2NVx1NTFGQVx1OTUxOVx1RkYxQScsIChlcnJvciBhcyBFcnJvcikubWVzc2FnZSlcclxuICAgICAgfSlcclxuICAgIH0sXHJcbiAgICBzdG9wKCk6IHZvaWQge1xyXG4gICAgICBzbm93bHVtYS5kaXNwb3NlKClcclxuICAgIH0sXHJcbiAgICBzdGF0dXMsXHJcbiAgICBjb25maWcoKTogeyBvazogdHJ1ZTsgY29uZmlnOiBMdW1hQ29uZmlnOyBjb25maWdGaWxlOiBzdHJpbmcgfSB7XHJcbiAgICAgIHJldHVybiB7IG9rOiB0cnVlLCBjb25maWc6IGNmZywgY29uZmlnRmlsZTogY29uZmlnRmlsZSgpIH1cclxuICAgIH0sXHJcbiAgICBzYXZlKHBhdGNoOiB1bmtub3duKTogeyBvazogdHJ1ZTsgY29uZmlnOiBMdW1hQ29uZmlnOyBzdGF0dXM6IFBhbmVsU3RhdHVzIH0ge1xyXG4gICAgICBjb25zdCBiZWZvcmUgPSBjZmdcclxuICAgICAgY2ZnID0gc2F2ZUNvbmZpZyhtZXJnZUNvbmZpZyhjZmcsIHBhdGNoKSlcclxuICAgICAgc3luY1NlY3JldHMoKVxyXG4gICAgICBjb25zdCBjaGFuZ2VzID0gZGVzY3JpYmVDb25maWdDaGFuZ2VzKGJlZm9yZSwgY2ZnKVxyXG4gICAgICBsb2cuaW5mbyhjaGFuZ2VzID8gYFx1OTE0RFx1N0Y2RVx1NURGMlx1NEZERFx1NUI1OFx1RkYxQSR7Y2hhbmdlc31gIDogJ1x1OTE0RFx1N0Y2RVx1NURGMlx1NEZERFx1NUI1OFx1RkYxQVx1NkNBMVx1NjcwOVx1NTNEOFx1NTMxNicpXHJcbiAgICAgIHJldHVybiB7IG9rOiB0cnVlLCBjb25maWc6IGNmZywgc3RhdHVzOiBzdGF0dXMoKSB9XHJcbiAgICB9LFxyXG4gICAgbG9ncyhsaW1pdCA9IDIwMCk6IHsgb2s6IHRydWU7IGxvZ3M6IExvZ0VudHJ5W10gfSB7XHJcbiAgICAgIHJldHVybiB7IG9rOiB0cnVlLCBsb2dzOiBsb2dnZXIucmVjZW50KGxpbWl0KSB9XHJcbiAgICB9LFxyXG4gICAgcmVzZXQoKTogeyBvazogdHJ1ZTsgY29uZmlnOiBMdW1hQ29uZmlnOyBzdGF0dXM6IFBhbmVsU3RhdHVzIH0ge1xyXG4gICAgICAvLyBcdTUxNDhcdTZFMDVcdTRGMUFcdThCRERcdTdGMTNcdTVCNThcdUZGMENcdTkwN0ZcdTUxNERcdTkxQ0RcdTdGNkVcdTU0MEVcdThGRDhcdTY2M0VcdTc5M0FcdTY1RTdcdTc2ODRcdTYzQTVcdTUxNjVcdTdFRDNcdThCQkEgLyBcdTY2MzVcdTc5RjAgLyBcdTc2N0JcdTVGNTUgdG9rZW5cclxuICAgICAgc25vd2x1bWEucmVzZXQoKVxyXG4gICAgICBzbm93bHVtYVJ1bm5pbmcgPSBmYWxzZVxyXG4gICAgICB0cnkge1xyXG4gICAgICAgIHJtU3luYyhkYXRhRGlyKCksIHsgcmVjdXJzaXZlOiB0cnVlLCBmb3JjZTogdHJ1ZSB9KVxyXG4gICAgICB9IGNhdGNoIChlcnJvcikge1xyXG4gICAgICAgIGxvZy53YXJuKGBcdTUyMjBcdTk2NjRcdTYzRDJcdTRFRjZcdTY1NzBcdTYzNkVcdTc2RUVcdTVGNTVcdTU5MzFcdThEMjVcdUZGMUEkeyhlcnJvciBhcyBFcnJvcikubWVzc2FnZX1gKVxyXG4gICAgICB9XHJcbiAgICAgIGxvZ2dlci5jbGVhcigpXHJcbiAgICAgIGNmZyA9IGxvYWRDb25maWcoKVxyXG4gICAgICBsb2cuaW5mbygnXHU1REYyXHU2RTA1XHU3QTdBXHU2M0QyXHU0RUY2XHU2NTcwXHU2MzZFXHVGRjFBXHU5MTREXHU3RjZFXHU1NDhDXHU2NUU1XHU1RkQ3XHU1NkRFXHU1MjMwXHU1MjFEXHU1OUNCXHU3MkI2XHU2MDAxJylcclxuICAgICAgcmV0dXJuIHsgb2s6IHRydWUsIGNvbmZpZzogY2ZnLCBzdGF0dXM6IHN0YXR1cygpIH1cclxuICAgIH0sXHJcbiAgICBvcGVuTG9nc0RpcixcclxuICAgIGNoZWNrRGlyKGRpcjogc3RyaW5nKTogeyBvazogdHJ1ZTsgaW5zdGFsbGVkOiBib29sZWFuOyByZWFzb246IHN0cmluZzsgdmVyc2lvbjogc3RyaW5nIH0ge1xyXG4gICAgICBjb25zdCBpbnN0OiBJbnN0YWxsSW5mbyA9IGRldGVjdEluc3RhbGwodHlwZW9mIGRpciA9PT0gJ3N0cmluZycgPyBkaXIgOiAnJylcclxuICAgICAgcmV0dXJuIHsgb2s6IHRydWUsIGluc3RhbGxlZDogaW5zdC5pbnN0YWxsZWQsIHJlYXNvbjogaW5zdC5yZWFzb24sIHZlcnNpb246IGluc3QudmVyc2lvbiB9XHJcbiAgICB9LFxyXG4gICAgc25vd2x1bWFTdGFydCxcclxuICAgIHNub3dsdW1hQXR0YWNoLFxyXG4gICAgc25vd2x1bWFVbmxvYWQsXHJcbiAgICBzbm93bHVtYVByb2Nlc3NlcyxcclxuICAgIHNub3dsdW1hVGVzdFNlbmQsXHJcbiAgICBzbm93bHVtYVJlc2V0UGFzc3dvcmQsXHJcbiAgICBzbm93bHVtYVBhc3N3b3JkKCk6IHsgb2s6IHRydWU7IHBhc3N3b3JkOiBzdHJpbmc7IGF1dG86IGJvb2xlYW4gfSB7XHJcbiAgICAgIHJldHVybiB7IG9rOiB0cnVlLCBwYXNzd29yZDogc25vd2x1bWEucGFzc3dvcmQoKSwgYXV0bzogY2ZnLnNub3dsdW1hLnBhc3N3b3JkQXV0byB9XHJcbiAgICB9LFxyXG4gIH1cclxufVxyXG4iLCAiLy8gTHVtYSBcdTAwQjcgXHU5MTREXHU3RjZFXHU4QkZCXHU1MTk5XHVGRjFBXHU5RUQ4XHU4QkE0XHU1MDNDXHUzMDAxXHU3QzdCXHU1NzhCXHU2NTM2XHU3QTg0XHUzMDAxXHU1NDA4XHU1RTc2XHU5NzYyXHU2NzdGXHU2M0QwXHU0RUE0XHU3Njg0XHU4ODY1XHU0RTAxXHUzMDAyXHJcbi8vXHJcbi8vIFx1NEUwRFx1NTA1QSB6b2RcdUZGMUFcdTVCNTdcdTZCQjVcdTVDMzFcdTkwQTNcdTRFNDhcdTUxRTBcdTRFMkFcdUZGMENcdTYyNEJcdTUxOTlcdTY1MzZcdTdBODRcdTUxRkRcdTY1NzBcdTVERjJcdTdFQ0ZcdTU5MUZcdTc1MjhcdUZGMENcdTRFNUZcdTkwN0ZcdTUxNERcdTVGMTVcdTUxNjVcdThGRDBcdTg4NENcdTY1RjZcdTRGOURcdThENTZcdTMwMDJcclxuLy8gXHU5MTREXHU3RjZFXHU4NDNEXHU1NzI4IH4vLmRzaC9wbHVnaW5zLWRhdGEvbHVtYS9jb25maWcuanNvblx1RkYwQ1x1OTc2Mlx1Njc3Rlx1NTNFRlx1NEVFNVx1OTAxQVx1OEZDNyAvbHVtYS9hcGkvY29uZmlnIFx1NjUzOVx1MzAwMlxyXG5cclxuaW1wb3J0IHsgY29uZmlnRmlsZSwgcmVhZEpzb24sIHdyaXRlSnNvbiB9IGZyb20gJy4vc3RvcmUuanMnXHJcblxyXG4vKiogU25vd0x1bWEgXHU3NkY4XHU1MTczXHU3Njg0XHU5MTREXHU3RjZFXHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgU25vd0x1bWFDb25maWcge1xyXG4gIC8qKiBcdTRFM0JcdTRFQkFcdTgxRUFcdTVERjFcdTg5RTNcdTUzOEJcdTUxRkFcdTY3NjVcdTc2ODQgU25vd0x1bWEgXHU3NkVFXHU1RjU1XHVGRjFCXHU3QTdBID0gXHU4RkQ4XHU2Q0ExXHU1ODZCXHUzMDAyICovXHJcbiAgZGlyOiBzdHJpbmdcclxuICAvKiogXHU2M0QyXHU0RUY2XHU4OEM1XHU4RjdEXHVGRjA4PSBcdTU0MkZcdTUyQTggRFNIXHVGRjA5XHU2NUY2XHU5ODdBXHU2MjRCXHU1NDJGXHU1MkE4IFNub3dMdW1hXHVGRjFCXHU5NzYyXHU2NzdGXHU0RTBBXHU3Njg0XHU1RjAwXHU1MTczXHVGRjBDXHU5RUQ4XHU4QkE0XHU1MTczXHUzMDAyICovXHJcbiAgYXV0b1N0YXJ0OiBib29sZWFuXHJcbiAgLyoqIFNub3dMdW1hIFx1NjNBN1x1NTIzNlx1NTNGMFx1RkYwOFdlYlVJXHVGRjA5XHU3QUVGXHU1M0UzXHVGRjFBXHU4QzAzXHU1QjgzXHU3Njg0XHU3QkExXHU3NDA2XHU2M0E1XHU1M0UzXHU4OTgxXHU3NTI4XHVGRjBDXHU5RUQ4XHU4QkE0IDUwOTlcdTMwMDIgKi9cclxuICB3ZWJ1aVBvcnQ6IG51bWJlclxyXG4gIC8qKiBcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQzZcdTc4MDFcdUZGMUFcdTYzRDJcdTRFRjZcdTgxRUFcdTUyQThcdTc1MUZcdTYyMTBcdTVFNzZcdTRGRERcdTVCNThcdUZGMENcdTc1MjhcdTY3NjVcdTc2N0JcdTVGNTVcdTVCODNcdTc2ODRcdTdCQTFcdTc0MDZcdTYzQTVcdTUzRTNcdUZGMDhcdTYzQTVcdTUxNjVcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTMwMDFcdTU0MENcdTYxMEZcdTUzNEZcdThCQUVcdUZGMDlcdTMwMDIgKi9cclxuICB3ZWJ1aVBhc3N3b3JkOiBzdHJpbmdcclxuICAvKiogXHU1QkM2XHU3ODAxXHU2NjJGXHU2M0QyXHU0RUY2XHU4MUVBXHU1MkE4XHU3NTFGXHU2MjEwXHU3Njg0XHVGRjA4XHU5NzYyXHU2NzdGXHU1M0VGXHU0RUU1XHU2NjNFXHU3OTNBXHU1MUZBXHU2NzY1XHVGRjBDXHU0RTNCXHU0RUJBXHU4MUVBXHU1REYxXHU4QkJFXHU3Njg0XHU1MjE5XHU2NjNFXHU3OTNBXHU0RTNBXHU3QTdBXHVGRjA5XHUzMDAyICovXHJcbiAgcGFzc3dvcmRBdXRvOiBib29sZWFuXHJcbn1cclxuXHJcbi8qKiBcdTYzRDJcdTRFRjZcdTUxNjhcdTkwRThcdTkxNERcdTdGNkVcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBMdW1hQ29uZmlnIHtcclxuICAvKiogXHU2NzNBXHU1NjY4XHU0RUJBIFFRIFx1NTNGN1x1RkYxQlx1NzUyOFx1Njc2NVx1NTcyOCBTbm93THVtYSBcdTkxQ0NcdThCQTRcdTUxRkFcdThCRTVcdTZDRThcdTUxNjVcdTU0RUFcdTRFMkEgUVEgXHU4RkRCXHU3QTBCXHUzMDAyICovXHJcbiAgYm90UVE6IHN0cmluZ1xyXG4gIC8qKiBcdTRFM0JcdTRFQkEgUVEgXHU1M0Y3XHVGRjFCXHU2NzQzXHU5NjUwXHU1MjI0XHU2NUFEXHU3NTI4XHVGRjBDXHU2M0QyXHU0RUY2XHU1M0VBXHU2NzBEXHU1MkExXHU4RkQ5XHU0RTJBXHU1M0Y3XHUzMDAyICovXHJcbiAgdXNlclFROiBzdHJpbmdcclxuICAvKiogXHU2M0QyXHU0RUY2XHU4OEM1XHU4RjdEXHVGRjA4PSBcdTU0MkZcdTUyQTggRFNIXHVGRjA5XHU2NUY2XHU3NTI4XHU1REYyXHU0RkREXHU1QjU4XHU3Njg0XHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU4MUVBXHU1MkE4XHU2M0E1XHU1MTY1XHVGRjFCXHU5NzYyXHU2NzdGXHU1RjAwXHU1MTczXHVGRjBDXHU5RUQ4XHU4QkE0XHU1MTczXHUzMDAyICovXHJcbiAgYXV0b0F0dGFjaDogYm9vbGVhblxyXG4gIHNub3dsdW1hOiBTbm93THVtYUNvbmZpZ1xyXG59XHJcblxyXG4vKiogXHU5RUQ4XHU4QkE0XHU5MTREXHU3RjZFXHVGRjFBXHU1MTY4XHU5MEU4XHU0RTNBXHU3QTdBXHUzMDAyXHU3QTdBXHU3NkVFXHU1RjU1ID0gXHU2Q0ExXHU4OEM1IFNub3dMdW1hXHUzMDAyICovXHJcbmV4cG9ydCBjb25zdCBERUZBVUxUX0NPTkZJRzogTHVtYUNvbmZpZyA9IHtcclxuICBib3RRUTogJycsXHJcbiAgdXNlclFROiAnJyxcclxuICBhdXRvQXR0YWNoOiBmYWxzZSxcclxuICBzbm93bHVtYTogeyBkaXI6ICcnLCBhdXRvU3RhcnQ6IGZhbHNlLCB3ZWJ1aVBvcnQ6IDUwOTksIHdlYnVpUGFzc3dvcmQ6ICcnLCBwYXNzd29yZEF1dG86IGZhbHNlIH0sXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTYyOEFcdTY3MkFcdTc3RTVcdTUwM0NcdTY1MzZcdTdBODRcdTYyMTBcdTVCNTdcdTdCMjZcdTRFMzJcdUZGMDhcdTUzQkJcdTYzODlcdTk5OTZcdTVDM0VcdTdBN0FcdTc2N0RcdUZGMDlcdUZGMENcdTk3NUVcdTVCNTdcdTdCMjZcdTRFMzJcdTRFMDBcdTVGOEJcdTVGNTNcdTdBN0FcdTMwMDJcclxuICogQHBhcmFtIHZhbHVlIFx1NTkxNlx1OTBFOFx1NEYyMFx1OEZEQlx1Njc2NVx1NzY4NFx1NTAzQ1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTY1MzZcdTdBODRcdTU0MEVcdTc2ODRcdTVCNTdcdTdCMjZcdTRFMzJcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIGFzU3RyaW5nKHZhbHVlOiB1bmtub3duKTogc3RyaW5nIHtcclxuICByZXR1cm4gdHlwZW9mIHZhbHVlID09PSAnc3RyaW5nJyA/IHZhbHVlLnRyaW0oKSA6ICcnXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTYyOEFcdTY3MkFcdTc3RTVcdTUwM0NcdTY1MzZcdTdBODRcdTYyMTBcdTVFMDNcdTVDMTRcdUZGMDhcdTUzRUFcdTY3MDlcdTc3MUZcdTZCNjNcdTc2ODQgdHJ1ZSAvIGZhbHNlIFx1NjI0RFx1N0I5N1x1NjU3MFx1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gdmFsdWUgXHU1OTE2XHU5MEU4XHU0RjIwXHU4RkRCXHU2NzY1XHU3Njg0XHU1MDNDXHUzMDAyXHJcbiAqIEBwYXJhbSBmYWxsYmFjayBcdTRFMERcdTY2MkZcdTVFMDNcdTVDMTRcdTY1RjZcdTc1MjhcdTc2ODRcdTlFRDhcdThCQTRcdTUwM0NcdTMwMDJcclxuICogQHJldHVybnMgXHU2NTM2XHU3QTg0XHU1NDBFXHU3Njg0XHU1RTAzXHU1QzE0XHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiBhc0Jvb2xlYW4odmFsdWU6IHVua25vd24sIGZhbGxiYWNrOiBib29sZWFuKTogYm9vbGVhbiB7XHJcbiAgcmV0dXJuIHR5cGVvZiB2YWx1ZSA9PT0gJ2Jvb2xlYW4nID8gdmFsdWUgOiBmYWxsYmFja1xyXG59XHJcblxyXG4vKipcclxuICogXHU2MjhBXHU2NzJBXHU3N0U1XHU1MDNDXHU2NTM2XHU3QTg0XHU2MjEwXHU1NDA4XHU2Q0Q1XHU3QUVGXHU1M0UzXHU1M0Y3XHVGRjA4MVx1MjAxMzY1NTM1XHVGRjA5XHUzMDAyXHJcbiAqIEBwYXJhbSB2YWx1ZSBcdTU5MTZcdTkwRThcdTRGMjBcdThGREJcdTY3NjVcdTc2ODRcdTUwM0NcdUZGMDhcdTY1NzBcdTVCNTdcdTYyMTZcdTY1NzBcdTVCNTdcdTVCNTdcdTdCMjZcdTRFMzJcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIGZhbGxiYWNrIFx1NEUwRFx1NTQwOFx1NkNENVx1NjVGNlx1NzUyOFx1NzY4NFx1OUVEOFx1OEJBNFx1N0FFRlx1NTNFM1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTY1MzZcdTdBODRcdTU0MEVcdTc2ODRcdTdBRUZcdTUzRTNcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIGFzUG9ydCh2YWx1ZTogdW5rbm93biwgZmFsbGJhY2s6IG51bWJlcik6IG51bWJlciB7XHJcbiAgY29uc3QgcGFyc2VkID0gdHlwZW9mIHZhbHVlID09PSAnbnVtYmVyJyA/IHZhbHVlIDogdHlwZW9mIHZhbHVlID09PSAnc3RyaW5nJyA/IE51bWJlcih2YWx1ZSkgOiBOdW1iZXIuTmFOXHJcbiAgcmV0dXJuIE51bWJlci5pc0ludGVnZXIocGFyc2VkKSAmJiBwYXJzZWQgPiAwICYmIHBhcnNlZCA8IDY1NTM2ID8gcGFyc2VkIDogZmFsbGJhY2tcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NjI4QVx1NTkxNlx1OTBFOFx1NjU3MFx1NjM2RVx1NjUzNlx1N0E4NFx1NjIxMFx1OTE0RFx1N0Y2RVx1NUJGOVx1OEM2MVx1RkYwQ1x1N0YzQVx1NUI1N1x1NkJCNVx1NTg2Qlx1OUVEOFx1OEJBNFx1NTAzQ1x1MzAwMlxyXG4gKiBcdTc1MjhcdTRFOEVcdTMwMENcdThCRkJcdTY1ODdcdTRFRjZcdTMwMERcdTU0OENcdTMwMENcdThCRkJcdTk3NjJcdTY3N0ZcdTYzRDBcdTRFQTRcdTc2ODQgSlNPTlx1MzAwRFx1NEUyNFx1NTkwNFx1MzAwMlxyXG4gKiBAcGFyYW0gcmF3IFx1NjcyQVx1NzdFNVx1N0VEM1x1Njc4NFx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTVCOENcdTY1NzRcdTkxNERcdTdGNkVcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBub3JtYWxpemVDb25maWcocmF3OiB1bmtub3duKTogTHVtYUNvbmZpZyB7XHJcbiAgY29uc3Qgc3JjID0gKHJhdyAmJiB0eXBlb2YgcmF3ID09PSAnb2JqZWN0JyA/IHJhdyA6IHt9KSBhcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPlxyXG4gIGNvbnN0IHNub3dsdW1hID0gKHNyYy5zbm93bHVtYSAmJiB0eXBlb2Ygc3JjLnNub3dsdW1hID09PSAnb2JqZWN0JyA/IHNyYy5zbm93bHVtYSA6IHt9KSBhcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPlxyXG4gIGNvbnN0IGF1dG9TdGFydCA9IGFzQm9vbGVhbihzbm93bHVtYS5hdXRvU3RhcnQsIERFRkFVTFRfQ09ORklHLnNub3dsdW1hLmF1dG9TdGFydClcclxuICByZXR1cm4ge1xyXG4gICAgYm90UVE6IGFzU3RyaW5nKHNyYy5ib3RRUSksXHJcbiAgICB1c2VyUVE6IGFzU3RyaW5nKHNyYy51c2VyUVEpLFxyXG4gICAgLy8gXHU4MUVBXHU1MkE4XHU2M0E1XHU1MTY1XHU0RjlEXHU4RDU2IFNub3dMdW1hIFx1NTcyOFx1OEZEMFx1ODg0Q1x1RkYxQVx1NkNBMVx1NUYwMFx1ODFFQVx1NTJBOFx1NTQyRlx1NTJBOFx1NjVGNlx1OEZEOVx1NEUyQVx1NUYwMFx1NTE3M1x1NkNBMVx1NjcwOVx1NjEwRlx1NEU0OVx1RkYwQ1x1N0VERlx1NEUwMFx1NjUzNlx1NjIxMCBmYWxzZVxyXG4gICAgYXV0b0F0dGFjaDogYXV0b1N0YXJ0ID8gYXNCb29sZWFuKHNyYy5hdXRvQXR0YWNoLCBERUZBVUxUX0NPTkZJRy5hdXRvQXR0YWNoKSA6IGZhbHNlLFxyXG4gICAgc25vd2x1bWE6IHtcclxuICAgICAgZGlyOiBhc1N0cmluZyhzbm93bHVtYS5kaXIpLFxyXG4gICAgICBhdXRvU3RhcnQsXHJcbiAgICAgIHdlYnVpUG9ydDogYXNQb3J0KHNub3dsdW1hLndlYnVpUG9ydCwgREVGQVVMVF9DT05GSUcuc25vd2x1bWEud2VidWlQb3J0KSxcclxuICAgICAgd2VidWlQYXNzd29yZDogYXNTdHJpbmcoc25vd2x1bWEud2VidWlQYXNzd29yZCksXHJcbiAgICAgIHBhc3N3b3JkQXV0bzogYXNCb29sZWFuKHNub3dsdW1hLnBhc3N3b3JkQXV0bywgREVGQVVMVF9DT05GSUcuc25vd2x1bWEucGFzc3dvcmRBdXRvKSxcclxuICAgIH0sXHJcbiAgfVxyXG59XHJcblxyXG4vKipcclxuICogXHU3NTI4XHU5NzYyXHU2NzdGXHU2M0QwXHU0RUE0XHU3Njg0XHU4ODY1XHU0RTAxXHU4OTg2XHU3NkQ2XHU3M0IwXHU2NzA5XHU5MTREXHU3RjZFXHVGRjFBXHU1M0VBXHU4QkE0XHU1MUZBXHU3M0IwXHU0RTE0XHU2NjJGXHU1QjU3XHU3QjI2XHU0RTMyXHU3Njg0XHU1QjU3XHU2QkI1XHVGRjBDXHU1MTc2XHU0RjU5XHU0RkREXHU2MzAxXHU1MzlGXHU1MDNDXHUzMDAyXHJcbiAqIEBwYXJhbSBiYXNlIFx1NzNCMFx1NjcwOVx1OTE0RFx1N0Y2RVx1MzAwMlxyXG4gKiBAcGFyYW0gcGF0Y2ggXHU5NzYyXHU2NzdGXHU2M0QwXHU0RUE0XHU3Njg0XHU2NzJBXHU3N0U1XHU3RUQzXHU2Nzg0XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NTQwOFx1NUU3Nlx1NTQwRVx1NzY4NFx1NjVCMFx1OTE0RFx1N0Y2RVx1RkYwOFx1NEUwRFx1NTE5OVx1NzZEOFx1RkYwOVx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIG1lcmdlQ29uZmlnKGJhc2U6IEx1bWFDb25maWcsIHBhdGNoOiB1bmtub3duKTogTHVtYUNvbmZpZyB7XHJcbiAgY29uc3Qgc3JjID0gKHBhdGNoICYmIHR5cGVvZiBwYXRjaCA9PT0gJ29iamVjdCcgPyBwYXRjaCA6IHt9KSBhcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPlxyXG4gIGNvbnN0IHBpY2sgPSAob2JqOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiwga2V5OiBzdHJpbmcsIGZhbGxiYWNrOiBzdHJpbmcpOiBzdHJpbmcgPT4ge1xyXG4gICAgY29uc3QgdmFsdWUgPSBvYmpba2V5XVxyXG4gICAgcmV0dXJuIHR5cGVvZiB2YWx1ZSA9PT0gJ3N0cmluZycgPyB2YWx1ZS50cmltKCkgOiBmYWxsYmFja1xyXG4gIH1cclxuICBjb25zdCBwaWNrQm9vbGVhbiA9IChvYmo6IFJlY29yZDxzdHJpbmcsIHVua25vd24+LCBrZXk6IHN0cmluZywgZmFsbGJhY2s6IGJvb2xlYW4pOiBib29sZWFuID0+IHtcclxuICAgIGNvbnN0IHZhbHVlID0gb2JqW2tleV1cclxuICAgIHJldHVybiB0eXBlb2YgdmFsdWUgPT09ICdib29sZWFuJyA/IHZhbHVlIDogZmFsbGJhY2tcclxuICB9XHJcbiAgY29uc3QgcGlja1BvcnQgPSAob2JqOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiwga2V5OiBzdHJpbmcsIGZhbGxiYWNrOiBudW1iZXIpOiBudW1iZXIgPT4ge1xyXG4gICAgcmV0dXJuIGFzUG9ydChvYmpba2V5XSwgZmFsbGJhY2spXHJcbiAgfVxyXG4gIGNvbnN0IHNub3dsdW1hID0gKHNyYy5zbm93bHVtYSAmJiB0eXBlb2Ygc3JjLnNub3dsdW1hID09PSAnb2JqZWN0JyA/IHNyYy5zbm93bHVtYSA6IHt9KSBhcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPlxyXG4gIGNvbnN0IGF1dG9TdGFydCA9IHBpY2tCb29sZWFuKHNub3dsdW1hLCAnYXV0b1N0YXJ0JywgYmFzZS5zbm93bHVtYS5hdXRvU3RhcnQpXHJcbiAgcmV0dXJuIHtcclxuICAgIGJvdFFROiBwaWNrKHNyYywgJ2JvdFFRJywgYmFzZS5ib3RRUSksXHJcbiAgICB1c2VyUVE6IHBpY2soc3JjLCAndXNlclFRJywgYmFzZS51c2VyUVEpLFxyXG4gICAgLy8gXHU4MUVBXHU1MkE4XHU2M0E1XHU1MTY1XHU0RjlEXHU4RDU2IFNub3dMdW1hIFx1NTcyOFx1OEZEMFx1ODg0Q1x1RkYxQVx1NkNBMVx1NUYwMFx1ODFFQVx1NTJBOFx1NTQyRlx1NTJBOFx1NjVGNlx1OEZEOVx1NEUyQVx1NUYwMFx1NTE3M1x1NkNBMVx1NjcwOVx1NjEwRlx1NEU0OVx1RkYwQ1x1N0VERlx1NEUwMFx1NjUzNlx1NjIxMCBmYWxzZVxyXG4gICAgYXV0b0F0dGFjaDogYXV0b1N0YXJ0ID8gcGlja0Jvb2xlYW4oc3JjLCAnYXV0b0F0dGFjaCcsIGJhc2UuYXV0b0F0dGFjaCkgOiBmYWxzZSxcclxuICAgIHNub3dsdW1hOiB7XHJcbiAgICAgIGRpcjogcGljayhzbm93bHVtYSwgJ2RpcicsIGJhc2Uuc25vd2x1bWEuZGlyKSxcclxuICAgICAgYXV0b1N0YXJ0LFxyXG4gICAgICB3ZWJ1aVBvcnQ6IHBpY2tQb3J0KHNub3dsdW1hLCAnd2VidWlQb3J0JywgYmFzZS5zbm93bHVtYS53ZWJ1aVBvcnQpLFxyXG4gICAgICB3ZWJ1aVBhc3N3b3JkOiBwaWNrKHNub3dsdW1hLCAnd2VidWlQYXNzd29yZCcsIGJhc2Uuc25vd2x1bWEud2VidWlQYXNzd29yZCksXHJcbiAgICAgIHBhc3N3b3JkQXV0bzogcGlja0Jvb2xlYW4oc25vd2x1bWEsICdwYXNzd29yZEF1dG8nLCBiYXNlLnNub3dsdW1hLnBhc3N3b3JkQXV0byksXHJcbiAgICB9LFxyXG4gIH1cclxufVxyXG5cclxuLyoqXHJcbiAqIFx1OEJGQlx1OTE0RFx1N0Y2RVx1RkYxQVx1NjU4N1x1NEVGNlx1NEUwRFx1NUI1OFx1NTcyOFx1NjIxNlx1NUI1N1x1NkJCNVx1NTc0Rlx1NEU4Nlx1OTBGRFx1OTAwMFx1NTZERVx1OUVEOFx1OEJBNFx1NTAzQ1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTVCOENcdTY1NzRcdTkxNERcdTdGNkVcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBsb2FkQ29uZmlnKCk6IEx1bWFDb25maWcge1xyXG4gIHJldHVybiBub3JtYWxpemVDb25maWcocmVhZEpzb248dW5rbm93bj4oY29uZmlnRmlsZSgpLCBERUZBVUxUX0NPTkZJRykpXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTUxOTlcdTkxNERcdTdGNkVcdUZGMUFcdTUxNDhcdTY1MzZcdTdBODRcdTUxOERcdTg0M0RcdTc2RDhcdUZGMENcdTRGRERcdThCQzFcdTc4QzFcdTc2RDhcdTRFMEFcdTZDMzhcdThGRENcdTY2MkZcdTVCOENcdTY1NzRcdTdFRDNcdTY3ODRcdTMwMDJcclxuICogQHBhcmFtIG5leHQgXHU1Rjg1XHU0RkREXHU1QjU4XHU3Njg0XHU5MTREXHU3RjZFXHVGRjA4XHU1M0VGXHU0RUU1XHU2NjJGXHU0RUZCXHU2MTBGXHU3RUQzXHU2Nzg0XHVGRjA5XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NUI5RVx1OTY0NVx1NTE5OVx1OEZEQlx1NTNCQlx1NzY4NFx1OTE0RFx1N0Y2RVx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIHNhdmVDb25maWcobmV4dDogdW5rbm93bik6IEx1bWFDb25maWcge1xyXG4gIGNvbnN0IGNvbmZpZyA9IG5vcm1hbGl6ZUNvbmZpZyhuZXh0KVxyXG4gIHdyaXRlSnNvbihjb25maWdGaWxlKCksIGNvbmZpZylcclxuICByZXR1cm4gY29uZmlnXHJcbn1cclxuIiwgIi8vIEx1bWEgXHUwMEI3IE9uZUJvdCB2MTEgSFRUUCBcdTUyQThcdTRGNUNcdUZGMUFcdTc2RjRcdThGREUgU25vd0x1bWEgXHU3Njg0IEhUVFAgXHU2M0E1XHU1M0UzXHU1M0QxXHU2RDg4XHU2MDZGXHUzMDAyXG4vL1xuLy8gXHU4RkQ5XHU5MUNDXHU0RTBEXHU1RUZBIFdlYlNvY2tldCBcdThGREVcdTYzQTVcdUZGMDhcdTRFOEJcdTRFRjZcdThCQTJcdTk2MDVcdThGRDhcdTZDQTFcdTkxQ0RcdTUxOTlcdUZGMDlcdUZGMENcdTUzRUFcdTUwNUFcdTMwMENcdThDMDNcdTRFMDBcdTZCMjFcdTUyQThcdTRGNUNcdTMwMDFcdTc3MEJcdThGRDRcdTU2REVcdTUwM0NcdTMwMERcdThGRDlcdTRFMDBcdTRFRjZcdTRFOEJcdTMwMDJcbi8vIFx1NTczMFx1NTc0MFx1NEUwRSB0b2tlbiBcdTY3NjVcdTgxRUEgU25vd0x1bWEgXHU3Njg0XHU5MTREXHU3RjZFXHVGRjA4XHU4OUMxIHNub3dsdW1hL2RldGVjdC50cyBcdTc2ODQgcmVhZE9uZUJvdEVuZHBvaW50XHVGRjA5XHUzMDAyXG5cbmltcG9ydCB0eXBlIHsgTG9nU2luayB9IGZyb20gJy4uL2NvcmUvbG9nZ2VyLmpzJ1xuaW1wb3J0IHR5cGUgeyBPbmVCb3RFbmRwb2ludCB9IGZyb20gJy4vdHlwZXMuanMnXG5cbi8qKiBcdTRFMDBcdTZCMjFcdTUyQThcdTRGNUNcdThDMDNcdTc1MjhcdTc2ODRcdTdFRDNcdTY3OUNcdUZGMUFcdTdFRDlcdTk3NjJcdTY3N0ZcdTc2ODRcdTRFMDBcdTUzRTVcdThCRERcdTMwMDIgKi9cbmV4cG9ydCBpbnRlcmZhY2UgQWN0aW9uUmVzdWx0IHtcbiAgLyoqIFx1N0Y1MVx1NTE3M1x1NjcwOVx1NkNBMVx1NjcwOVx1NjNBNVx1NTNEN1x1OEZEOVx1NkIyMVx1NTJBOFx1NEY1Q1x1MzAwMiAqL1xuICBvazogYm9vbGVhblxuICAvKiogXHU5NzYyXHU1NDExXHU0RTNCXHU0RUJBXHU3Njg0XHU4QkY0XHU2NjBFXHUzMDAyICovXG4gIG1lc3NhZ2U6IHN0cmluZ1xufVxuXG4vKipcbiAqIFx1OEMwM1x1NEUwMFx1NkIyMSBPbmVCb3QgSFRUUCBcdTUyQThcdTRGNUNcdTMwMDJcbiAqIEBwYXJhbSBlbmRwb2ludCBcdTdGNTFcdTUxNzNcdTU3MzBcdTU3NDBcdUZGMDhcdTVGQzVcdTk4N0JcdTY3MDkgaHR0cFVybFx1RkYwOVx1MzAwMlxuICogQHBhcmFtIGFjdGlvbiBcdTUyQThcdTRGNUNcdTU0MERcdUZGMENcdTRGOEJcdTU5ODIgc2VuZF9wcml2YXRlX21zZ1x1MzAwMlxuICogQHBhcmFtIHBheWxvYWQgXHU1MkE4XHU0RjVDXHU1M0MyXHU2NTcwXHUzMDAyXG4gKiBAcGFyYW0gdGltZW91dE1zIFx1OEQ4NVx1NjVGNlx1RkYwOFx1NkJFQlx1NzlEMlx1RkYwOVx1MzAwMlxuICogQHJldHVybnMgXHU3RjUxXHU1MTczXHU4RkQ0XHU1NkRFXHU3Njg0IEpTT05cdUZGMUJcdThGREVcdTRFMERcdTRFMEEgLyBcdTRFMERcdTY2MkYgSlNPTiBcdTY1RjZcdTYyOUJcdTk1MTlcdTMwMDJcbiAqL1xuYXN5bmMgZnVuY3Rpb24gY2FsbEFjdGlvbihcbiAgZW5kcG9pbnQ6IE9uZUJvdEVuZHBvaW50LFxuICBhY3Rpb246IHN0cmluZyxcbiAgcGF5bG9hZDogUmVjb3JkPHN0cmluZywgdW5rbm93bj4sXG4gIHRpbWVvdXRNczogbnVtYmVyLFxuKTogUHJvbWlzZTxSZWNvcmQ8c3RyaW5nLCB1bmtub3duPj4ge1xuICBjb25zdCBoZWFkZXJzOiBSZWNvcmQ8c3RyaW5nLCBzdHJpbmc+ID0geyAnY29udGVudC10eXBlJzogJ2FwcGxpY2F0aW9uL2pzb24nIH1cbiAgaWYgKGVuZHBvaW50Lmh0dHBUb2tlbikgaGVhZGVycy5hdXRob3JpemF0aW9uID0gYEJlYXJlciAke2VuZHBvaW50Lmh0dHBUb2tlbn1gXG4gIGNvbnN0IHJlc3BvbnNlID0gYXdhaXQgZmV0Y2goYCR7ZW5kcG9pbnQuaHR0cFVybC5yZXBsYWNlKC9cXC8rJC8sICcnKX0vJHthY3Rpb259YCwge1xuICAgIG1ldGhvZDogJ1BPU1QnLFxuICAgIGhlYWRlcnMsXG4gICAgYm9keTogSlNPTi5zdHJpbmdpZnkocGF5bG9hZCksXG4gICAgc2lnbmFsOiBBYm9ydFNpZ25hbC50aW1lb3V0KHRpbWVvdXRNcyksXG4gIH0pXG4gIGNvbnN0IHRleHQgPSBhd2FpdCByZXNwb25zZS50ZXh0KClcbiAgdHJ5IHtcbiAgICBjb25zdCBqc29uID0gSlNPTi5wYXJzZSh0ZXh0KSBhcyB1bmtub3duXG4gICAgcmV0dXJuIGpzb24gJiYgdHlwZW9mIGpzb24gPT09ICdvYmplY3QnID8gKGpzb24gYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj4pIDoge31cbiAgfSBjYXRjaCB7XG4gICAgdGhyb3cgbmV3IEVycm9yKGBIVFRQICR7cmVzcG9uc2Uuc3RhdHVzfVx1RkYxQVx1N0Y1MVx1NTE3M1x1OEZENFx1NTZERVx1NzY4NFx1NEUwRFx1NjYyRiBKU09OYClcbiAgfVxufVxuXG4vKipcbiAqIFx1NTNENlx1N0Y1MVx1NTE3M1x1NTRDRFx1NUU5NFx1OTFDQ1x1NzY4NFx1NEUwMFx1NTNFNVx1OEJERFx1RkYwOFx1NTkzMVx1OEQyNVx1NjVGNlx1N0VEOVx1NEUzQlx1NEVCQVx1NzcwQlx1RkYwOVx1MzAwMlxuICogQHBhcmFtIGpzb24gXHU3RjUxXHU1MTczXHU1NENEXHU1RTk0XHUzMDAyXG4gKiBAcmV0dXJucyBcdThCRjRcdTY2MEVcdTY1ODdcdTVCNTdcdUZGMUJcdTdGNTFcdTUxNzNcdTZDQTFcdTdFRDlcdTVDMzFcdTc1MjhcdTkwMUFcdTc1MjhcdTYzQUFcdThGOUVcdTMwMDJcbiAqL1xuZnVuY3Rpb24gZmFpbFRleHQoanNvbjogUmVjb3JkPHN0cmluZywgdW5rbm93bj4pOiBzdHJpbmcge1xuICBjb25zdCBtZXNzYWdlID0gdHlwZW9mIGpzb24ubWVzc2FnZSA9PT0gJ3N0cmluZycgPyBqc29uLm1lc3NhZ2UgOiAnJ1xuICBjb25zdCB3b3JkaW5nID0gdHlwZW9mIGpzb24ud29yZGluZyA9PT0gJ3N0cmluZycgPyBqc29uLndvcmRpbmcgOiAnJ1xuICByZXR1cm4gbWVzc2FnZSB8fCB3b3JkaW5nIHx8ICdcdTdGNTFcdTUxNzNcdTZDQTFcdTY3MDlcdThCRjRcdTY2MEVcdTUzOUZcdTU2RTAnXG59XG5cbi8qKlxuICogXHU2MjhBXHU1MzlGXHU1OUNCXHU5NTE5XHU4QkVGXHU2MkZDXHU2MjEwXHU0RTAwXHU4ODRDXHU1M0VGXHU4QkZCXHU2NTg3XHU2NzJDXHVGRjFBXHU1RTI2XHU5NTE5XHU4QkVGXHU3QzdCXHU1NzhCXHUzMDAxXHU2RDg4XHU2MDZGXHU1NDhDIGNhdXNlXHVGRjA4ZmV0Y2ggXHU3Njg0XHU3NzFGXHU1QjlFXHU1MzlGXHU1NkUwXHU4NUNGXHU1NzI4IGNhdXNlIFx1OTFDQ1x1RkYwOVx1MzAwMlxuICogQHBhcmFtIGVycm9yIGNhdGNoIFx1NTIzMFx1NzY4NFx1NEVGQlx1NjEwRlx1NTAzQ1x1MzAwMlxuICogQHJldHVybnMgXHU0RTAwXHU4ODRDXHU4QkY0XHU2NjBFXHUzMDAyXG4gKi9cbmZ1bmN0aW9uIGVycm9yRGV0YWlsKGVycm9yOiB1bmtub3duKTogc3RyaW5nIHtcbiAgaWYgKCEoZXJyb3IgaW5zdGFuY2VvZiBFcnJvcikpIHJldHVybiBTdHJpbmcoZXJyb3IpXG4gIGNvbnN0IGNhdXNlID0gKGVycm9yIGFzIHsgY2F1c2U/OiB1bmtub3duIH0pLmNhdXNlXG4gIGNvbnN0IGNhdXNlVGV4dCA9IGNhdXNlIGluc3RhbmNlb2YgRXJyb3IgPyBjYXVzZS5tZXNzYWdlIDogY2F1c2UgPyBTdHJpbmcoY2F1c2UpIDogJydcbiAgcmV0dXJuIGNhdXNlVGV4dCA/IGAke2Vycm9yLm5hbWV9OiAke2Vycm9yLm1lc3NhZ2V9XHVGRjA4XHU1MzlGXHU1NkUwXHVGRjFBJHtjYXVzZVRleHR9XHVGRjA5YCA6IGAke2Vycm9yLm5hbWV9OiAke2Vycm9yLm1lc3NhZ2V9YFxufVxuXG4vKipcbiAqIFx1NzUyOFx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1N0VEOVx1NjdEMFx1NEUyQSBRUSBcdTUzRDFcdTRFMDBcdTY3NjFcdTc5QzFcdTgwNEFcdTZEODhcdTYwNkZcdTMwMDJcbiAqIEBwYXJhbSBlbmRwb2ludCBcdTdGNTFcdTUxNzNcdTU3MzBcdTU3NDBcdUZGMDhcdTZDQTFcdTY3MDkgaHR0cFVybCBcdTY1RjZcdTc2RjRcdTYzQTVcdThGRDRcdTU2REVcdTU5MzFcdThEMjVcdUZGMDlcdTMwMDJcbiAqIEBwYXJhbSB1c2VySWQgXHU2M0E1XHU2NTM2XHU4MDA1XHU3Njg0IFFRIFx1NTNGN1x1MzAwMlxuICogQHBhcmFtIG1lc3NhZ2UgXHU2RDg4XHU2MDZGXHU2QjYzXHU2NTg3XHVGRjA4XHU3RUFGXHU2NTg3XHU2NzJDXHVGRjA5XHUzMDAyXG4gKiBAcGFyYW0gb3B0aW9ucy50aW1lb3V0TXMgXHU4RDg1XHU2NUY2XHVGRjA4XHU5RUQ4XHU4QkE0IDUgXHU3OUQyXHVGRjA5XHUzMDAyXG4gKiBAcGFyYW0gb3B0aW9ucy5sb2cgXHU2NUU1XHU1RkQ3XHU1MUZBXHU1M0UzXHVGRjA4XHU0RjIwXHU0RTg2XHU1QzMxXHU2MjhBXHU4RkRFXHU0RTBEXHU0RTBBXHU3Njg0XHU1MzlGXHU1OUNCXHU5NTE5XHU4QkVGXHU4QkIwXHU4RkRCXHU1M0JCXHVGRjA5XHUzMDAyXG4gKiBAcmV0dXJucyBcdTUzRDFcdTkwMDFcdTdFRDNcdTY3OUNcdTRFMEVcdTRFMDBcdTUzRTVcdThCRERcdThCRjRcdTY2MEVcdTMwMDJcbiAqL1xuZXhwb3J0IGFzeW5jIGZ1bmN0aW9uIHNlbmRQcml2YXRlTWVzc2FnZShcbiAgZW5kcG9pbnQ6IE9uZUJvdEVuZHBvaW50LFxuICB1c2VySWQ6IHN0cmluZyxcbiAgbWVzc2FnZTogc3RyaW5nLFxuICBvcHRpb25zOiB7IHRpbWVvdXRNcz86IG51bWJlcjsgbG9nPzogTG9nU2luayB9ID0ge30sXG4pOiBQcm9taXNlPEFjdGlvblJlc3VsdD4ge1xuICBpZiAoIWVuZHBvaW50Lmh0dHBVcmwpIHtcbiAgICByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6ICdTbm93THVtYSBcdTkxNERcdTdGNkVcdTkxQ0NcdTZDQTFcdThCRkJcdTUyMzAgT25lQm90IEhUVFAgXHU1NzMwXHU1NzQwXHVGRjFBXHU1NzI4IFNub3dMdW1hIFx1NjNBN1x1NTIzNlx1NTNGMFx1OTFDQ1x1N0VEOVx1NUI4M1x1NUYwMFx1NEUwMFx1NEUyQSBIVFRQIFx1NjcwRFx1NTJBMScgfVxuICB9XG4gIGNvbnN0IHVpbiA9IE51bWJlcihTdHJpbmcodXNlcklkIHx8ICcnKS50cmltKCkpXG4gIGlmICghTnVtYmVyLmlzSW50ZWdlcih1aW4pIHx8IHVpbiA8PSAwKSByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6ICdcdTYzQTVcdTY1MzZcdTZEODhcdTYwNkZcdTc2ODQgUVEgXHU1M0Y3XHU0RTBEXHU1NDA4XHU2Q0Q1JyB9XG5cbiAgbGV0IGpzb246IFJlY29yZDxzdHJpbmcsIHVua25vd24+XG4gIHRyeSB7XG4gICAganNvbiA9IGF3YWl0IGNhbGxBY3Rpb24oXG4gICAgICBlbmRwb2ludCxcbiAgICAgICdzZW5kX3ByaXZhdGVfbXNnJyxcbiAgICAgIHsgdXNlcl9pZDogdWluLCBtZXNzYWdlLCBhdXRvX2VzY2FwZTogdHJ1ZSB9LFxuICAgICAgb3B0aW9ucy50aW1lb3V0TXMgPz8gNTAwMCxcbiAgICApXG4gIH0gY2F0Y2ggKGVycm9yKSB7XG4gICAgLy8gXHU5NzYyXHU2NzdGXHU1M0VBXHU2NjNFXHU3OTNBXHU0RTAwXHU1M0U1XHU4QkREXHVGRjBDXHU4RkQ5XHU5MUNDXHU2MjhBXHU1MzlGXHU1OUNCXHU5NTE5XHU4QkVGXHVGRjA4XHU1NDJCIGZldGNoIFx1NzY4NCBjYXVzZVx1RkYwOVx1OEZEQlx1NjVFNVx1NUZEN1x1RkYwQ1x1NjVCOVx1NEZCRlx1NjM5Mlx1OTY5Q1xuICAgIG9wdGlvbnMubG9nPy5lcnJvcihgc2VuZF9wcml2YXRlX21zZyBcdThCRjdcdTZDNDJcdTU5MzFcdThEMjVcdUZGMUEke2Vycm9yRGV0YWlsKGVycm9yKX1gKVxuICAgIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogYFx1NkNBMVx1OEZERVx1NEUwQSBRUSBcdTdGNTFcdTUxNzNcdUZGMUEkeyhlcnJvciBhcyBFcnJvcikubWVzc2FnZX1gIH1cbiAgfVxuXG4gIGNvbnN0IG9rID0ganNvbi5zdGF0dXMgPT09ICdvaycgfHwganNvbi5yZXRjb2RlID09PSAwXG4gIHJldHVybiBvayA/IHsgb2s6IHRydWUsIG1lc3NhZ2U6ICdcdTgxRUFcdTZENEJcdTZEODhcdTYwNkZcdTVERjJcdTUzRDFcdTUxRkEnIH0gOiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogYFx1NTNEMVx1OTAwMVx1NTkzMVx1OEQyNVx1RkYxQSR7ZmFpbFRleHQoanNvbil9YCB9XG59XG4iLCAiLy8gTHVtYSBcdTAwQjcgU25vd0x1bWEgXHU2OEMwXHU2RDRCXHVGRjFBXHU0RTNCXHU0RUJBXHU4MUVBXHU1REYxXHU4OUUzXHU1MzhCXHU1OTdEXHU3Njg0XHU5MEEzXHU0RUZEXHU1NzI4XHU0RTBEXHU1NzI4XHUzMDAxXHU1QjgzXHU3Njg0IE9uZUJvdCBcdTdBRUZcdTUzRTNcdTU0OEMgdG9rZW4gXHU2NjJGXHU1OTFBXHU1QzExXHUzMDAxXHU3RjUxXHU1MTczXHU2RDNCXHU2Q0ExXHU2RDNCXHUzMDAyXHJcbi8vXHJcbi8vIFx1NTNFQVx1MzAwQ1x1NzcwQlx1MzAwRFx1NEUwRFx1MzAwQ1x1N0JBMVx1MzAwRFx1RkYxQVx1NEUwRFx1NEUwQlx1OEY3RFx1MzAwMVx1NEUwRFx1ODlFM1x1NTM4Qlx1MzAwMVx1NEUwRFx1NTQyRlx1NTJBOFx1MzAwMVx1NEUwRFx1NjZGRlx1NEUzQlx1NEVCQVx1NTQwQ1x1NjEwRlx1NTM0Rlx1OEJBRVx1RkYwOEVVTEEgNS40IFx1NzY4NFx1OEZCOVx1NzU0Q1x1RkYwOVx1MzAwMlxyXG4vLyBcdTU0MkZcdTUwNUNcdTMwMDFcdTZDRThcdTUxNjVcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTY1M0VcdTU3MjggbWFuYWdlci50c1x1RkYwOFx1NEUwQlx1NEUwMFx1OTYzNlx1NkJCNVx1RkYwOVx1RkYwQ1x1OEZEOVx1OTFDQ1x1NTNFQVx1NjNEMFx1NEY5Qlx1NjcwMFx1NUMwRlx1OEZERVx1NjNBNVx1OTVFRFx1NzNBRlx1ODk4MVx1NzUyOFx1NzY4NFx1OEJGQlx1ODBGRFx1NTI5Qlx1MzAwMlxyXG5cclxuaW1wb3J0IG5ldCBmcm9tICdub2RlOm5ldCdcclxuaW1wb3J0IHsgZXhpc3RzU3luYywgcmVhZEZpbGVTeW5jIH0gZnJvbSAnbm9kZTpmcydcclxuaW1wb3J0IHsgam9pbiB9IGZyb20gJ25vZGU6cGF0aCdcclxuXHJcbmltcG9ydCB7IHJlZ2lzdGVyU2VjcmV0IH0gZnJvbSAnLi4vLi4vY29yZS9yZWRhY3QuanMnXHJcbmltcG9ydCB0eXBlIHsgT25lQm90RW5kcG9pbnQgfSBmcm9tICcuLi90eXBlcy5qcydcclxuXHJcbi8qKiBTbm93THVtYSBcdTc2ODRcdTRFMEJcdThGN0RcdTU3MzBcdTU3NDBcdUZGMUFcdTk3NjJcdTY3N0ZcdTRFMEFcdTdFRDlcdTRFM0JcdTRFQkFcdTYzMDdcdThERUZcdTc1MjhcdTMwMDIgKi9cclxuZXhwb3J0IGNvbnN0IERPV05MT0FEX1BBR0UgPSAnaHR0cHM6Ly9naXRodWIuY29tL1Nub3dMdW1hL1Nub3dMdW1hL3JlbGVhc2VzL2xhdGVzdCdcclxuXHJcbi8qKiBcdTVCODlcdTg4QzVcdTY4QzBcdTZENEJcdTdFRDNcdTY3OUNcdUZGMUFcdTVCNTdcdTZCQjVcdTYwNTJcdTVCOUFcdTVCNThcdTU3MjhcdUZGMENcdTg4QzVcdTZDQTFcdTg4QzVcdTc3MEIgaW5zdGFsbGVkXHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgSW5zdGFsbEluZm8ge1xyXG4gIC8qKiBcdTc2RUVcdTVGNTVcdTkxQ0NcdTY3MDlcdTZDQTFcdTY3MDkgaW5kZXgubWpzXHUzMDAyICovXHJcbiAgaW5zdGFsbGVkOiBib29sZWFuXHJcbiAgLyoqIFx1NkNBMVx1ODhDNSAvIFx1ODhDNVx1NUY5N1x1NEUwRFx1NUJGOVx1NzY4NFx1NTM5Rlx1NTZFMFx1RkYxQlx1ODhDNVx1NTk3RFx1NEU4Nlx1NjYyRlx1N0E3QVx1NEUzMlx1MzAwMiAqL1xyXG4gIHJlYXNvbjogc3RyaW5nXHJcbiAgLyoqIFx1ODlDNFx1ODMwM1x1NTMxNlx1NTQwRVx1NzY4NFx1NzZFRVx1NUY1NVx1OERFRlx1NUY4NFx1MzAwMiAqL1xyXG4gIGRpcjogc3RyaW5nXHJcbiAgLyoqIFx1NTE2NVx1NTNFM1x1NjU4N1x1NEVGNlx1N0VERFx1NUJGOVx1OERFRlx1NUY4NFx1MzAwMiAqL1xyXG4gIGVudHJ5OiBzdHJpbmdcclxuICAvKiogXHU4MUVBXHU1RTI2XHU3Njg0IG5vZGUuZXhlXHVGRjFCXHU3QTdBID0gXHU3NTI4XHU1QkJGXHU0RTNCXHU4RkRCXHU3QTBCXHU3Njg0IE5vZGUgXHU1NDJGXHU1MkE4XHUzMDAyICovXHJcbiAgbm9kZUV4ZTogc3RyaW5nXHJcbiAgLyoqIFx1NzI0OFx1NjcyQ1x1NTNGN1x1RkYwQ1x1OEJGQlx1NEUwRFx1NTIzMFx1NUMzMVx1NjYyRiAnPydcdTMwMDIgKi9cclxuICB2ZXJzaW9uOiBzdHJpbmdcclxufVxyXG5cclxuLyoqIFx1NEVDRSBTbm93THVtYSBcdTkxNERcdTdGNkVcdTkxQ0NcdThCRkJcdTUxRkFcdTY3NjVcdTc2ODRcdTdGNTFcdTUxNzNcdTU3MzBcdTU3NDBcdUZGMDhcdTVFMjYgZm91bmQgXHU4ODY4XHU3OTNBXHU4MUYzXHU1QzExXHU4QkZCXHU1MjMwXHU0RTAwXHU0RTJBXHVGRjA5XHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgRGV0ZWN0ZWRFbmRwb2ludCBleHRlbmRzIE9uZUJvdEVuZHBvaW50IHtcclxuICBmb3VuZDogYm9vbGVhblxyXG59XHJcblxyXG4vKipcclxuICogXHU4QkZCIEpTT04gXHU2NTg3XHU0RUY2XHVGRjBDXHU1NzRGXHU2Mzg5XHU1QzMxXHU4RkQ0XHU1NkRFIG51bGxcdUZGMDhTbm93THVtYSBcdTc2ODRcdTkxNERcdTdGNkVcdTUzRUZcdTgwRkRcdTg4QUJcdTRFQkFcdTYyNEJcdTY1MzlcdThGQzdcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIGZpbGUgXHU2NTg3XHU0RUY2XHU4REVGXHU1Rjg0XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1ODlFM1x1Njc5MFx1N0VEM1x1Njc5Q1x1NjIxNiBudWxsXHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiByZWFkSnNvblNhZmUoZmlsZTogc3RyaW5nKTogdW5rbm93biB7XHJcbiAgdHJ5IHtcclxuICAgIGxldCB0ZXh0ID0gcmVhZEZpbGVTeW5jKGZpbGUsICd1dGY4JylcclxuICAgIGlmICh0ZXh0LmNoYXJDb2RlQXQoMCkgPT09IDB4ZmVmZikgdGV4dCA9IHRleHQuc2xpY2UoMSlcclxuICAgIHJldHVybiBKU09OLnBhcnNlKHRleHQpXHJcbiAgfSBjYXRjaCB7XHJcbiAgICByZXR1cm4gbnVsbFxyXG4gIH1cclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NTNENlx1NUJGOVx1OEM2MVx1NEUwQVx1NzY4NFx1NjdEMFx1NEUyQVx1NUI1MFx1NUJGOVx1OEM2MVx1RkYwOFx1NEUwRFx1NjYyRlx1NUJGOVx1OEM2MVx1NUMzMVx1N0VEOVx1N0E3QVx1NUJGOVx1OEM2MVx1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gdmFsdWUgXHU2NzJBXHU3N0U1XHU1MDNDXHUzMDAyXHJcbiAqIEBwYXJhbSBrZXkgXHU5NTJFXHU1NDBEXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NUI1MFx1NUJGOVx1OEM2MVx1RkYwQ1x1NEZERFx1OEJDMVx1NTNFRlx1NUI4OVx1NTE2OFx1OEJGQlx1NUM1RVx1NjAyN1x1MzAwMlxyXG4gKi9cclxuZnVuY3Rpb24gb2JqZWN0QXQodmFsdWU6IHVua25vd24sIGtleTogc3RyaW5nKTogUmVjb3JkPHN0cmluZywgdW5rbm93bj4ge1xyXG4gIGlmICghdmFsdWUgfHwgdHlwZW9mIHZhbHVlICE9PSAnb2JqZWN0JykgcmV0dXJuIHt9XHJcbiAgY29uc3QgY2hpbGQgPSAodmFsdWUgYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj4pW2tleV1cclxuICByZXR1cm4gY2hpbGQgJiYgdHlwZW9mIGNoaWxkID09PSAnb2JqZWN0JyA/IChjaGlsZCBhcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPikgOiB7fVxyXG59XHJcblxyXG4vKipcclxuICogXHU1M0Q2XHU1QkY5XHU4QzYxXHU0RTBBXHU3Njg0XHU1QjU3XHU3QjI2XHU0RTMyXHU1QjU3XHU2QkI1XHUzMDAyXHJcbiAqIEBwYXJhbSB2YWx1ZSBcdTY3MkFcdTc3RTVcdTUwM0NcdTMwMDJcclxuICogQHBhcmFtIGtleSBcdTk1MkVcdTU0MERcdTMwMDJcclxuICogQHJldHVybnMgXHU1QjU3XHU3QjI2XHU0RTMyXHVGRjFCXHU0RTBEXHU2NjJGXHU1QjU3XHU3QjI2XHU0RTMyXHU2NUY2XHU3RUQ5XHU3QTdBXHU0RTMyXHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiBzdHJpbmdBdCh2YWx1ZTogdW5rbm93biwga2V5OiBzdHJpbmcpOiBzdHJpbmcge1xyXG4gIGlmICghdmFsdWUgfHwgdHlwZW9mIHZhbHVlICE9PSAnb2JqZWN0JykgcmV0dXJuICcnXHJcbiAgY29uc3QgY2hpbGQgPSAodmFsdWUgYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj4pW2tleV1cclxuICByZXR1cm4gdHlwZW9mIGNoaWxkID09PSAnc3RyaW5nJyA/IGNoaWxkIDogJydcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NTNENlx1NjU3MFx1N0VDNFx1OTFDQ1x1N0IyQ1x1NEUwMFx1NEUyQVx1MzAwQ2VuYWJsZSBcdTRFMERcdTRFM0EgZmFsc2VcdTMwMERcdTc2ODRcdTUxNDNcdTdEMjBcdUZGMUJcdTkwRkRcdTZDQTFcdTY3MDlcdTVDMzFcdTkwMDBcdTU2REVcdTdCMkNcdTRFMDBcdTRFMkFcdTUxNDNcdTdEMjBcdTMwMDJcclxuICogQHBhcmFtIGxpc3QgXHU2NzJBXHU3N0U1XHU1MDNDXHVGRjA4XHU2NzFGXHU2NzFCXHU2NjJGXHU2NTcwXHU3RUM0XHVGRjA5XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NjI3RVx1NTIzMFx1NzY4NFx1NTE0M1x1N0QyMFx1RkYxQlx1NkNBMVx1NjcwOVx1NTIxOSBudWxsXHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiBwaWNrU2VydmVyKGxpc3Q6IHVua25vd24pOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiB8IG51bGwge1xyXG4gIGlmICghQXJyYXkuaXNBcnJheShsaXN0KSkgcmV0dXJuIG51bGxcclxuICBjb25zdCBpdGVtcyA9IGxpc3QuZmlsdGVyKChpdGVtKTogaXRlbSBpcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiA9PiBCb29sZWFuKGl0ZW0pICYmIHR5cGVvZiBpdGVtID09PSAnb2JqZWN0JylcclxuICByZXR1cm4gaXRlbXMuZmluZCgoaXRlbSkgPT4gaXRlbS5lbmFibGUgIT09IGZhbHNlKSA/PyBpdGVtc1swXSA/PyBudWxsXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTY4QzBcdTZENEIgU25vd0x1bWEgXHU2NjJGXHU1NDI2XHU4OEM1XHU1OTdEXHUzMDAyXHJcbiAqIEBwYXJhbSBkaXIgXHU0RTNCXHU0RUJBXHU1ODZCXHU3Njg0XHU3NkVFXHU1RjU1XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NjhDMFx1NkQ0Qlx1N0VEM1x1Njc5Q1x1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIGRldGVjdEluc3RhbGwoZGlyOiBzdHJpbmcpOiBJbnN0YWxsSW5mbyB7XHJcbiAgY29uc3QgdGFyZ2V0ID0gU3RyaW5nKGRpciB8fCAnJykudHJpbSgpXHJcbiAgaWYgKCF0YXJnZXQpIHJldHVybiB7IGluc3RhbGxlZDogZmFsc2UsIHJlYXNvbjogJ1x1OEZEOFx1NkNBMVx1NTg2QiBTbm93THVtYSBcdTc2RUVcdTVGNTUnLCBkaXI6ICcnLCBlbnRyeTogJycsIG5vZGVFeGU6ICcnLCB2ZXJzaW9uOiAnJyB9XHJcbiAgaWYgKC9bXlxceDAwLVxceDdmXS8udGVzdCh0YXJnZXQpKSB7XHJcbiAgICByZXR1cm4ge1xyXG4gICAgICBpbnN0YWxsZWQ6IGZhbHNlLFxyXG4gICAgICByZWFzb246ICdcdTc2RUVcdTVGNTVcdTkxQ0NcdTY3MDlcdTRFMkRcdTY1ODdcdUZGMENcdThCRjdcdTYzNjJcdTYyMTBcdTdFQUZcdTgyRjFcdTY1ODdcdThERUZcdTVGODRcdUZGMDhcdTRGOEJcdTU5ODIgRDpcXFxcU25vd0x1bWFcdUZGMDknLFxyXG4gICAgICBkaXI6IHRhcmdldCxcclxuICAgICAgZW50cnk6ICcnLFxyXG4gICAgICBub2RlRXhlOiAnJyxcclxuICAgICAgdmVyc2lvbjogJycsXHJcbiAgICB9XHJcbiAgfVxyXG4gIGNvbnN0IGVudHJ5ID0gam9pbih0YXJnZXQsICdpbmRleC5tanMnKVxyXG4gIGlmICghZXhpc3RzU3luYyhlbnRyeSkpIHtcclxuICAgIHJldHVybiB7XHJcbiAgICAgIGluc3RhbGxlZDogZmFsc2UsXHJcbiAgICAgIHJlYXNvbjogYFx1NTcyOCAke3RhcmdldH0gXHU5MUNDXHU2Q0ExXHU2MjdFXHU1MjMwIGluZGV4Lm1qc1x1RkYwQ1x1OEJGN1x1Nzg2RVx1OEJBNCBTbm93THVtYSBcdTc2RUVcdTVGNTVcdTRGNERcdTdGNkVgLFxyXG4gICAgICBkaXI6IHRhcmdldCxcclxuICAgICAgZW50cnk6ICcnLFxyXG4gICAgICBub2RlRXhlOiAnJyxcclxuICAgICAgdmVyc2lvbjogJycsXHJcbiAgICB9XHJcbiAgfVxyXG4gIGNvbnN0IG5vZGVFeGUgPSBqb2luKHRhcmdldCwgJ25vZGUuZXhlJylcclxuICBjb25zdCByZWxlYXNlID0gcmVhZEpzb25TYWZlKGpvaW4odGFyZ2V0LCAncmVsZWFzZS5qc29uJykpXHJcbiAgY29uc3QgcGtnID0gcmVhZEpzb25TYWZlKGpvaW4odGFyZ2V0LCAncGFja2FnZS5qc29uJykpXHJcbiAgY29uc3QgdmVyc2lvbiA9IHN0cmluZ0F0KHJlbGVhc2UsICd2ZXJzaW9uJykgfHwgc3RyaW5nQXQocGtnLCAndmVyc2lvbicpIHx8ICc/J1xyXG4gIHJldHVybiB7IGluc3RhbGxlZDogdHJ1ZSwgcmVhc29uOiAnJywgZGlyOiB0YXJnZXQsIGVudHJ5LCBub2RlRXhlOiBleGlzdHNTeW5jKG5vZGVFeGUpID8gbm9kZUV4ZSA6ICcnLCB2ZXJzaW9uIH1cclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NEVDRSBTbm93THVtYSBcdTc2ODRcdTkxNERcdTdGNkVcdTkxQ0NcdThCRkJcdTUxRkFcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTc2ODQgT25lQm90IEhUVFAgLyBXUyBcdTU3MzBcdTU3NDBcdTRFMEUgdG9rZW5cdTMwMDJcclxuICogXHU1MzU1XHU1M0Y3XHU4OTg2XHU3NkQ2XHU2NTg3XHU0RUY2IG9uZWJvdF88dWluPi5qc29uIFx1OTFDQyBtb2RlPXNuYXBzaG90IFx1NjVGNlx1ODg2OFx1NzkzQVx1MzAwQ1x1NjU3NFx1NEVGRFx1NUZFQlx1NzE2N1x1MzAwRFx1RkYwQ1x1NEUwRFx1NTE4RFx1NTQ4Q1x1NTE2OFx1NUM0MFx1NTNFMFx1NTJBMFx1MzAwMlxyXG4gKiBAcGFyYW0gZGlyIFNub3dMdW1hIFx1NzZFRVx1NUY1NVx1MzAwMlxyXG4gKiBAcGFyYW0gdWluIFx1NjczQVx1NTY2OFx1NEVCQSBRUSBcdTUzRjdcdTMwMDJcclxuICogQHJldHVybnMgXHU1NzMwXHU1NzQwXHVGRjFCXHU0RTAwXHU0RTJBXHU5MEZEXHU2Q0ExXHU4QkZCXHU1MjMwXHU2NUY2IGZvdW5kPWZhbHNlXHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gcmVhZE9uZUJvdEVuZHBvaW50KGRpcjogc3RyaW5nLCB1aW46IHN0cmluZyk6IERldGVjdGVkRW5kcG9pbnQge1xyXG4gIGNvbnN0IGNmZ0RpciA9IGpvaW4oU3RyaW5nKGRpciB8fCAnJykudHJpbSgpLCAnY29uZmlnJylcclxuICBjb25zdCBnbG9iYWwgPSByZWFkSnNvblNhZmUoam9pbihjZmdEaXIsICdvbmVib3QuanNvbicpKVxyXG4gIGNvbnN0IHBlciA9IHJlYWRKc29uU2FmZShqb2luKGNmZ0RpciwgYG9uZWJvdF8ke1N0cmluZyh1aW4gfHwgJycpLnRyaW0oKX0uanNvbmApKVxyXG4gIGNvbnN0IHNuYXBzaG90ID0gc3RyaW5nQXQocGVyLCAnbW9kZScpID09PSAnc25hcHNob3QnXHJcbiAgY29uc3Qgc291cmNlcyA9IHNuYXBzaG90ID8gW3Blcl0gOiBbZ2xvYmFsLCBwZXJdLmZpbHRlcigoaXRlbSkgPT4gaXRlbSAhPT0gbnVsbClcclxuICBsZXQgaHR0cDogUmVjb3JkPHN0cmluZywgdW5rbm93bj4gfCBudWxsID0gbnVsbFxyXG4gIGxldCB3czogUmVjb3JkPHN0cmluZywgdW5rbm93bj4gfCBudWxsID0gbnVsbFxyXG4gIGZvciAoY29uc3Qgc291cmNlIG9mIHNvdXJjZXMpIHtcclxuICAgIGNvbnN0IG5ldHdvcmtzID0gb2JqZWN0QXQoc291cmNlLCAnbmV0d29ya3MnKVxyXG4gICAgY29uc3QgZm91bmRIdHRwID0gcGlja1NlcnZlcihuZXR3b3Jrcy5odHRwU2VydmVycylcclxuICAgIGNvbnN0IGZvdW5kV3MgPSBwaWNrU2VydmVyKG5ldHdvcmtzLndzU2VydmVycylcclxuICAgIGlmIChmb3VuZEh0dHApIGh0dHAgPSBmb3VuZEh0dHBcclxuICAgIGlmIChmb3VuZFdzKSB3cyA9IGZvdW5kV3NcclxuICB9XHJcbiAgY29uc3QgaHR0cFNlcnZlcjogUmVjb3JkPHN0cmluZywgdW5rbm93bj4gfCBudWxsID0gaHR0cFxyXG4gIGNvbnN0IHdzU2VydmVyOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiB8IG51bGwgPSB3c1xyXG5cclxuICAvKipcclxuICAgKiBcdTc2RDFcdTU0MkNcdTU3MjggMC4wLjAuMCAvIDo6IFx1NjVGNlx1NjM2Mlx1NjIxMFx1NjcyQ1x1NjczQVx1NTZERVx1NzNBRlx1NTczMFx1NTc0MFx1MzAwMlxyXG4gICAqIEBwYXJhbSBzZXJ2ZXIgXHU5MTREXHU3RjZFXHU5MUNDXHU3Njg0XHU2NzBEXHU1MkExXHU5ODc5XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU1M0VGXHU3NTI4XHU0RThFXHU4RkRFXHU2M0E1XHU3Njg0IGhvc3RcdTMwMDJcclxuICAgKi9cclxuICBjb25zdCBob3N0T2YgPSAoc2VydmVyOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiB8IG51bGwpOiBzdHJpbmcgPT4ge1xyXG4gICAgY29uc3QgaG9zdCA9IHN0cmluZ0F0KHNlcnZlciwgJ2hvc3QnKVxyXG4gICAgcmV0dXJuICFob3N0IHx8IGhvc3QgPT09ICcwLjAuMC4wJyB8fCBob3N0ID09PSAnOjonID8gJzEyNy4wLjAuMScgOiBob3N0XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTUzRDZcdTY3MERcdTUyQTFcdTk4NzlcdTkxQ0NcdTc2ODRcdTdBRUZcdTUzRTNcdUZGMDhcdTUzRUZcdTgwRkRcdTY2MkZcdTY1NzBcdTVCNTdcdTYyMTZcdTVCNTdcdTdCMjZcdTRFMzJcdUZGMDlcdTMwMDJcclxuICAgKiBAcGFyYW0gc2VydmVyIFx1OTE0RFx1N0Y2RVx1OTFDQ1x1NzY4NFx1NjcwRFx1NTJBMVx1OTg3OVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1N0FFRlx1NTNFM1x1NUI1N1x1N0IyNlx1NEUzMlx1RkYxQlx1OEJGQlx1NEUwRFx1NTIzMFx1N0VEOVx1N0E3QVx1NEUzMlx1MzAwMlxyXG4gICAqL1xyXG4gIGNvbnN0IHBvcnRPZiA9IChzZXJ2ZXI6IFJlY29yZDxzdHJpbmcsIHVua25vd24+IHwgbnVsbCk6IHN0cmluZyA9PiB7XHJcbiAgICBpZiAoIXNlcnZlcikgcmV0dXJuICcnXHJcbiAgICBjb25zdCBwb3J0ID0gc2VydmVyLnBvcnRcclxuICAgIHJldHVybiB0eXBlb2YgcG9ydCA9PT0gJ251bWJlcicgPyBTdHJpbmcocG9ydCkgOiB0eXBlb2YgcG9ydCA9PT0gJ3N0cmluZycgPyBwb3J0IDogJydcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NTNENlx1NjcwRFx1NTJBMVx1OTg3OVx1OTFDQ1x1NzY4NCBwYXRoXHVGRjA4Jy8nIFx1N0I0OVx1NEU4RVx1NkNBMVx1NjcwOVx1RkYwOVx1MzAwMlxyXG4gICAqIEBwYXJhbSBzZXJ2ZXIgXHU5MTREXHU3RjZFXHU5MUNDXHU3Njg0XHU2NzBEXHU1MkExXHU5ODc5XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU0RUU1IC8gXHU1RjAwXHU1OTM0XHU3Njg0XHU4REVGXHU1Rjg0XHU2MjE2XHU3QTdBXHU0RTMyXHUzMDAyXHJcbiAgICovXHJcbiAgY29uc3QgcGF0aE9mID0gKHNlcnZlcjogUmVjb3JkPHN0cmluZywgdW5rbm93bj4gfCBudWxsKTogc3RyaW5nID0+IHtcclxuICAgIGNvbnN0IHBhdGggPSBzdHJpbmdBdChzZXJ2ZXIsICdwYXRoJylcclxuICAgIHJldHVybiBwYXRoICYmIHBhdGggIT09ICcvJyA/IChwYXRoLnN0YXJ0c1dpdGgoJy8nKSA/IHBhdGggOiBgLyR7cGF0aH1gKSA6ICcnXHJcbiAgfVxyXG5cclxuICBjb25zdCBodHRwUG9ydCA9IHBvcnRPZihodHRwU2VydmVyKVxyXG4gIGNvbnN0IHdzUG9ydCA9IHBvcnRPZih3c1NlcnZlcilcclxuICBjb25zdCBodHRwVG9rZW4gPSBzdHJpbmdBdChodHRwU2VydmVyLCAnYWNjZXNzVG9rZW4nKVxyXG4gIGNvbnN0IHdzVG9rZW4gPSBzdHJpbmdBdCh3c1NlcnZlciwgJ2FjY2Vzc1Rva2VuJylcclxuICByZWdpc3RlclNlY3JldChodHRwVG9rZW4pXHJcbiAgcmVnaXN0ZXJTZWNyZXQod3NUb2tlbilcclxuICByZXR1cm4ge1xyXG4gICAgaHR0cFVybDogaHR0cFBvcnQgPyBgaHR0cDovLyR7aG9zdE9mKGh0dHBTZXJ2ZXIpfToke2h0dHBQb3J0fSR7cGF0aE9mKGh0dHBTZXJ2ZXIpfWAgOiAnJyxcclxuICAgIHdzVXJsOiB3c1BvcnQgPyBgd3M6Ly8ke2hvc3RPZih3c1NlcnZlcil9OiR7d3NQb3J0fSR7cGF0aE9mKHdzU2VydmVyKX1gIDogJycsXHJcbiAgICBodHRwVG9rZW4sXHJcbiAgICB3c1Rva2VuLFxyXG4gICAgZm91bmQ6IEJvb2xlYW4oaHR0cFBvcnQgfHwgd3NQb3J0KSxcclxuICB9XHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTRFQ0VcdTU3MzBcdTU3NDBcdTkxQ0NcdTYyQzYgaG9zdCAvIHBvcnRcdUZGMDhcdTYzQTJcdTdBRUZcdTUzRTNcdTc1MjhcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIHVybCBodHRwKHMpL3dzKHMpIFx1NTczMFx1NTc0MFx1MzAwMlxyXG4gKiBAcmV0dXJucyBob3N0IFx1NEUwRSBwb3J0XHVGRjFCXHU4OUUzXHU2NzkwXHU0RTBEXHU1MUZBXHU2NzY1XHU3RUQ5IG51bGxcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBlbmRwb2ludEhvc3RQb3J0KHVybDogc3RyaW5nKTogeyBob3N0OiBzdHJpbmc7IHBvcnQ6IG51bWJlciB9IHwgbnVsbCB7XHJcbiAgdHJ5IHtcclxuICAgIGNvbnN0IHBhcnNlZCA9IG5ldyBVUkwoU3RyaW5nKHVybCB8fCAnJykpXHJcbiAgICBjb25zdCBwb3J0ID0gTnVtYmVyKHBhcnNlZC5wb3J0IHx8IChwYXJzZWQucHJvdG9jb2wgPT09ICdodHRwczonIHx8IHBhcnNlZC5wcm90b2NvbCA9PT0gJ3dzczonID8gNDQzIDogODApKVxyXG4gICAgcmV0dXJuIHBhcnNlZC5ob3N0bmFtZSAmJiBwb3J0ID8geyBob3N0OiBwYXJzZWQuaG9zdG5hbWUsIHBvcnQgfSA6IG51bGxcclxuICB9IGNhdGNoIHtcclxuICAgIHJldHVybiBudWxsXHJcbiAgfVxyXG59XHJcblxyXG4vKipcclxuICogXHU4RkQ5XHU0RTJBXHU3QUVGXHU1M0UzXHU3M0IwXHU1NzI4XHU4MEZEXHU0RTBEXHU4MEZEXHU4RkRFXHU0RTBBXHVGRjA4XHU4MEZEXHU4RkRFID0gXHU2NzA5XHU3QTBCXHU1RThGXHU1NzI4XHU3NkQxXHU1NDJDXHVGRjA5XHUzMDAyXHJcbiAqIEBwYXJhbSB0YXJnZXQgaG9zdCBcdTRFMEUgcG9ydFx1MzAwMlxyXG4gKiBAcGFyYW0gb3B0aW9ucy50aW1lb3V0TXMgXHU4RkRFXHU2M0E1XHU4RDg1XHU2NUY2XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NjYyRlx1NTQyNlx1OEZERVx1NUY5N1x1NEUwQVx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIHBvcnRPcGVuKFxyXG4gIHRhcmdldDogeyBob3N0OiBzdHJpbmc7IHBvcnQ6IG51bWJlciB9LFxyXG4gIG9wdGlvbnM6IHsgdGltZW91dE1zPzogbnVtYmVyIH0gPSB7fSxcclxuKTogUHJvbWlzZTxib29sZWFuPiB7XHJcbiAgY29uc3QgdGltZW91dE1zID0gb3B0aW9ucy50aW1lb3V0TXMgPz8gODAwXHJcbiAgcmV0dXJuIG5ldyBQcm9taXNlPGJvb2xlYW4+KChyZXNvbHZlKSA9PiB7XHJcbiAgICBsZXQgc2V0dGxlZCA9IGZhbHNlXHJcbiAgICBjb25zdCBzb2NrZXQgPSBuZXQuY29ubmVjdCh7IGhvc3Q6IHRhcmdldC5ob3N0LCBwb3J0OiB0YXJnZXQucG9ydCB9KVxyXG4gICAgLyoqXHJcbiAgICAgKiBcdTY1MzZcdTVDM0VcdUZGMUFcdTRGRERcdThCQzFcdTUzRUEgcmVzb2x2ZSBcdTRFMDBcdTZCMjFcdUZGMENcdTVFNzZcdTk1MDBcdTZCQzFcdTYzQTJcdTZENEJcdTc1MjhcdTc2ODRcdThGREVcdTYzQTVcdTMwMDJcclxuICAgICAqIEBwYXJhbSB2YWx1ZSBcdTdFRDNcdTY3OUNcdTMwMDJcclxuICAgICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAgICovXHJcbiAgICBjb25zdCBmaW5pc2ggPSAodmFsdWU6IGJvb2xlYW4pOiB2b2lkID0+IHtcclxuICAgICAgaWYgKHNldHRsZWQpIHJldHVyblxyXG4gICAgICBzZXR0bGVkID0gdHJ1ZVxyXG4gICAgICBzb2NrZXQuZGVzdHJveSgpXHJcbiAgICAgIHJlc29sdmUodmFsdWUpXHJcbiAgICB9XHJcbiAgICBzb2NrZXQuc2V0VGltZW91dCh0aW1lb3V0TXMsICgpID0+IGZpbmlzaChmYWxzZSkpXHJcbiAgICBzb2NrZXQub25jZSgnY29ubmVjdCcsICgpID0+IGZpbmlzaCh0cnVlKSlcclxuICAgIHNvY2tldC5vbmNlKCdlcnJvcicsICgpID0+IGZpbmlzaChmYWxzZSkpXHJcbiAgfSlcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1N0Y1MVx1NTE3M1x1NjYyRlx1NEUwRFx1NjYyRlx1NzcxRlx1NzY4NFx1NkQzQlx1Nzc0MFx1RkYwOFx1NEUwRFx1NTNFQVx1NzcwQlx1N0FFRlx1NTNFM1x1RkYwQ1x1ODAwQ1x1NjYyRlx1NzcxRlx1ODBGRFx1NTZERVx1NEUwMFx1NkIyMSBPbmVCb3QgXHU4QkY3XHU2QzQyXHVGRjA5XHUzMDAyXHJcbiAqIFx1NzUyOFx1Njc2NVx1NTIyNFx1NjVBRFx1MzAwQ1x1NURGMlx1N0VDRlx1NjcwOVx1NEUwMFx1NEUyQSBTbm93THVtYSBcdTU3MjhcdThERDFcdUZGMENcdTc2RjRcdTYzQTVcdTU5MERcdTc1MjhcdTMwMERcdTMwMDJcclxuICogQHBhcmFtIGVuZHBvaW50IFx1N0Y1MVx1NTE3M1x1NTczMFx1NTc0MFx1MzAwMlxyXG4gKiBAcGFyYW0gb3B0aW9ucy50aW1lb3V0TXMgXHU4RDg1XHU2NUY2XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NjYyRlx1NTQyNlx1NTNFRlx1NzUyOFx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGFzeW5jIGZ1bmN0aW9uIGdhdGV3YXlIZWFsdGh5KGVuZHBvaW50OiBPbmVCb3RFbmRwb2ludCwgb3B0aW9uczogeyB0aW1lb3V0TXM/OiBudW1iZXIgfSA9IHt9KTogUHJvbWlzZTxib29sZWFuPiB7XHJcbiAgaWYgKCFlbmRwb2ludC5odHRwVXJsKSByZXR1cm4gZmFsc2VcclxuICB0cnkge1xyXG4gICAgY29uc3QgaGVhZGVyczogUmVjb3JkPHN0cmluZywgc3RyaW5nPiA9IHsgJ2NvbnRlbnQtdHlwZSc6ICdhcHBsaWNhdGlvbi9qc29uJyB9XHJcbiAgICBpZiAoZW5kcG9pbnQuaHR0cFRva2VuKSBoZWFkZXJzLmF1dGhvcml6YXRpb24gPSBgQmVhcmVyICR7ZW5kcG9pbnQuaHR0cFRva2VufWBcclxuICAgIGNvbnN0IHJlc3BvbnNlID0gYXdhaXQgZmV0Y2goYCR7ZW5kcG9pbnQuaHR0cFVybC5yZXBsYWNlKC9cXC8rJC8sICcnKX0vZ2V0X2xvZ2luX2luZm9gLCB7XHJcbiAgICAgIG1ldGhvZDogJ1BPU1QnLFxyXG4gICAgICBoZWFkZXJzLFxyXG4gICAgICBib2R5OiAne30nLFxyXG4gICAgICBzaWduYWw6IEFib3J0U2lnbmFsLnRpbWVvdXQob3B0aW9ucy50aW1lb3V0TXMgPz8gMTUwMCksXHJcbiAgICB9KVxyXG4gICAgY29uc3QganNvbiA9IChhd2FpdCByZXNwb25zZS5qc29uKCkuY2F0Y2goKCkgPT4gbnVsbCkpIGFzIHsgc3RhdHVzPzogc3RyaW5nOyByZXRjb2RlPzogbnVtYmVyIH0gfCBudWxsXHJcbiAgICByZXR1cm4gQm9vbGVhbihqc29uICYmIChqc29uLnN0YXR1cyA9PT0gJ29rJyB8fCBqc29uLnJldGNvZGUgPT09IDApKVxyXG4gIH0gY2F0Y2gge1xyXG4gICAgcmV0dXJuIGZhbHNlXHJcbiAgfVxyXG59XHJcbiIsICIvLyBMdW1hIFx1MDBCNyBTbm93THVtYSBcdThGREJcdTdBMEJcdTdCQTFcdTc0MDYgKyBcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTYzQTVcdTUxNjVcdTMwMDJcclxuLy9cclxuLy8gXHUyNkEwIFNub3dMdW1hIFx1NzY4NCBFVUxBIFx1N0IyQyA1LjQgXHU2NzYxXHVGRjFBXHU2MjhBXHU1QjgzXHUzMDBDXHU1RTc2XHU1MTY1XHU3QjJDXHU0RTA5XHU2NUI5XHU1Qjg5XHU4OEM1XHU1MzA1XHU2MjE2XHU5MDFBXHU4RkM3XHU4MUVBXHU1MkE4XHU1MzE2XHU4MTFBXHU2NzJDXHU5MEU4XHU3RjcyXHUzMDBEXHU5NzAwXHU4OTgxXHU0RjVDXHU4MDA1XHU0RTY2XHU5NzYyXHU2Mzg4XHU2NzQzXHUzMDAyXHJcbi8vICAgXHU2MjQwXHU0RUU1XHU4RkQ5XHU5MUNDXHU0RTBEXHU0RTBCXHU4RjdEXHUzMDAxXHU0RTBEXHU4OUUzXHU1MzhCXHUzMDAxXHU0RTBEXHU2NkZGXHU0RTNCXHU0RUJBXHU1NDBDXHU2MTBGXHU1MzRGXHU4QkFFXHUyMDE0XHUyMDE0XHU1M0VBXHU3QkExXHU3NDA2XHU0RTNCXHU0RUJBXHU4MUVBXHU1REYxXHU4OEM1XHU1OTdEXHUzMDAxXHU1RTc2XHU1NzI4XHU1QjgzXHU4MUVBXHU1REYxXHU3Njg0XHU3NTRDXHU5NzYyXHU5MUNDXHU1NDBDXHU2MTBGXHU4RkM3XHU1MzRGXHU4QkFFXHU3Njg0XHU5MEEzXHU0RUZEXHU1MjZGXHU2NzJDXHUzMDAyXHJcbi8vIFx1MjZBMCBcdTZDMzhcdThGRENcdTRFMERcdTVGMDAgaG9va0F1dG9Mb2FkXHVGRjFBXHU1M0VBXHU3RUQ5XHUzMDBDXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU2MjQwXHU1NzI4XHU3Njg0XHU5MEEzXHU0RTJBIFFRIFx1OEZEQlx1N0EwQlx1MzAwRFx1NjI0Qlx1NTJBOFx1NjNBNVx1NTE2NVx1RkYwQ1x1NEUzQlx1NEVCQVx1NzY4NFx1NEUzQlx1NTNGN1x1NzhCMFx1OTBGRFx1NEUwRFx1NzhCMFx1MzAwMlxyXG4vLyAgIFx1OEJBNFx1NEUwRFx1NTFGQVx1OEZEQlx1N0EwQlx1NzY3Qlx1NUY1NVx1NzY4NFx1NjYyRlx1NTRFQVx1NEUyQVx1NTNGN1x1NjVGNlx1NUI4MVx1NTNFRlx1NEUwRFx1NjNBNVx1NTE2NVx1RkYxQVx1OTAwMFx1NTFGQVx1NzY3Qlx1NUY1NVx1NzY4NCBRUSBcdThGREJcdTdBMEJcdThCQTRcdTRFMERcdTUxRkFcdTUzRjdcdUZGMENcdTYzQTVcdThGREJcdTUzQkJcdTUzRUFcdTRGMUFcdTVGOTdcdTUyMzBcdTRFMDBcdTRFMkFcdThGREVcdTRFMERcdTRFMEFcdTc2ODQgaG9va1x1MzAwMlxyXG5cclxuaW1wb3J0IHsgZXhlY0ZpbGUsIHNwYXduIH0gZnJvbSAnbm9kZTpjaGlsZF9wcm9jZXNzJ1xyXG5pbXBvcnQgdHlwZSB7IENoaWxkUHJvY2VzcyB9IGZyb20gJ25vZGU6Y2hpbGRfcHJvY2VzcydcclxuaW1wb3J0IHsgcmFuZG9tQnl0ZXMgfSBmcm9tICdub2RlOmNyeXB0bydcclxuaW1wb3J0IHsgZXhpc3RzU3luYywgdW5saW5rU3luYyB9IGZyb20gJ25vZGU6ZnMnXHJcbmltcG9ydCB7IGpvaW4gfSBmcm9tICdub2RlOnBhdGgnXHJcblxyXG5pbXBvcnQgdHlwZSB7IExvZ1NpbmsgfSBmcm9tICcuLi8uLi9jb3JlL2xvZ2dlci5qcydcclxuaW1wb3J0IHR5cGUgeyBPbmVCb3RFbmRwb2ludCB9IGZyb20gJy4uL3R5cGVzLmpzJ1xyXG5pbXBvcnQgeyBkZXRlY3RJbnN0YWxsLCBlbmRwb2ludEhvc3RQb3J0LCBnYXRld2F5SGVhbHRoeSwgcG9ydE9wZW4gfSBmcm9tICcuL2RldGVjdC5qcydcclxuaW1wb3J0IHsgY3JlYXRlU25vd0x1bWFXZWJVaSwgU25vd0x1bWFXZWJVaUVycm9yIH0gZnJvbSAnLi93ZWJ1aS5qcydcclxuaW1wb3J0IHR5cGUgeyBTbm93THVtYVByb2Nlc3MsIFNub3dMdW1hV2ViVWkgfSBmcm9tICcuL3dlYnVpLmpzJ1xyXG5cclxuLyoqIFx1NTQyRlx1NTJBOCAvIFx1NjNBNVx1NTE2NVx1NzY4NFx1N0VEM1x1Njc5Q1x1RkYxQVx1N0VEOVx1OTc2Mlx1Njc3Rlx1NzY4NFx1NEUwMFx1NTNFNVx1OEJERFx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIFNub3dMdW1hUmVzdWx0IHtcclxuICAvKiogXHU1MkE4XHU0RjVDXHU2NjJGXHU1NDI2XHU2MjEwXHU1MjlGXHUzMDAyICovXHJcbiAgb2s6IGJvb2xlYW5cclxuICAvKiogXHU5NzYyXHU1NDExXHU0RTNCXHU0RUJBXHU3Njg0XHU4QkY0XHU2NjBFXHUzMDAyICovXHJcbiAgbWVzc2FnZTogc3RyaW5nXHJcbn1cclxuXHJcbi8qKiBcdTRFMDBcdTZCMjFcdTMwMENcdTYzQTVcdTUxNjVcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTMwMERcdTc2ODRcdTdFRDNcdThCQkFcdUZGMDhcdTk3NjJcdTY3N0ZcdTVDNTVcdTc5M0FcdTY1RjZcdTk1RjRcdTdFQkZcdTc1MjhcdUZGMDlcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBBdHRhY2hSZXN1bHQgZXh0ZW5kcyBTbm93THVtYVJlc3VsdCB7XHJcbiAgLyoqIFx1NkJFQlx1NzlEMlx1NjVGNlx1OTVGNFx1NjIzM1x1MzAwMiAqL1xyXG4gIGF0OiBudW1iZXJcclxufVxyXG5cclxuLyoqIFx1NjMxMVx1OTAwOVx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1OEZEQlx1N0EwQlx1NzY4NFx1N0VEM1x1OEJCQVx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIEJvdFByb2Nlc3NQaWNrIHtcclxuICAvKiogXHU5MDA5XHU0RTJEXHU3Njg0XHU4RkRCXHU3QTBCXHVGRjFCbnVsbCA9IFx1NkNBMVx1NkNENVx1NUI4OVx1NTE2OFx1NTczMFx1OTAwOVx1MzAwMiAqL1xyXG4gIHByb2M6IFNub3dMdW1hUHJvY2VzcyB8IG51bGxcclxuICAvKiogXHU2Q0ExXHU5MDA5XHU0RTJEXHU2NUY2XHU3Njg0XHU1MzlGXHU1NkUwXHVGRjA4XHU3RUQ5XHU0RTNCXHU0RUJBXHU3NzBCXHVGRjA5XHUzMDAyICovXHJcbiAgcmVhc29uOiBzdHJpbmdcclxufVxyXG5cclxuLyoqIFx1N0JBMVx1NzQwNiBTbm93THVtYSBcdTk3MDBcdTg5ODFcdTc2ODRcdTU5MTZcdTkwRThcdThGOTNcdTUxNjVcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBTbm93THVtYU1hbmFnZXJPcHRpb25zIHtcclxuICAvKiogXHU0RTNCXHU0RUJBXHU1ODZCXHU3Njg0IFNub3dMdW1hIFx1NzZFRVx1NUY1NVx1RkYwOFx1NzNCMFx1NTNENlx1RkYxQVx1OTc2Mlx1Njc3Rlx1NjUzOVx1OTE0RFx1N0Y2RVx1NTQwRVx1NEUwRFx1NzUyOFx1OTFDRFx1NUVGQVx1N0JBMVx1NzQwNlx1NTY2OFx1RkYwOVx1MzAwMiAqL1xyXG4gIGRpcjogKCkgPT4gc3RyaW5nXHJcbiAgLyoqIFx1NjNBN1x1NTIzNlx1NTNGMFx1N0FFRlx1NTNFM1x1MzAwMiAqL1xyXG4gIHBvcnQ6ICgpID0+IG51bWJlclxyXG4gIC8qKiBcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQzZcdTc4MDFcdTMwMDIgKi9cclxuICBwYXNzd29yZDogKCkgPT4gc3RyaW5nXHJcbiAgLyoqIFx1NEZERFx1NUI1OFx1RkYwOFx1NjIxNlx1NjUzOVx1NjM4OVx1RkYwOVx1NjNBN1x1NTIzNlx1NTNGMFx1NUJDNlx1NzgwMVx1RkYxQmF1dG89dHJ1ZSBcdTg4NjhcdTc5M0FcdTY2MkZcdTYzRDJcdTRFRjZcdTgxRUFcdTUyQThcdTc1MUZcdTYyMTBcdTc2ODRcdTMwMDIgKi9cclxuICBzYXZlUGFzc3dvcmQ6IChwdzogc3RyaW5nLCBhdXRvOiBib29sZWFuKSA9PiB2b2lkXHJcbiAgLyoqIFx1NjczQVx1NTY2OFx1NEVCQSBRUSBcdTUzRjdcdUZGMDhcdTUzRUFcdTdFRDlcdTVCODNcdTYzQTVcdTUxNjVcdUZGMDlcdTMwMDIgKi9cclxuICBib3RRUTogKCkgPT4gc3RyaW5nXHJcbiAgLyoqIFx1NUY1M1x1NTI0RFx1NzUxRlx1NjU0OFx1NzY4NCBPbmVCb3QgXHU1NzMwXHU1NzQwXHVGRjA4XHU1MjI0XHU2NUFEXHUzMDBDXHU1REYyXHU3RUNGXHU2NzA5XHU1QjlFXHU0RjhCXHU1NzI4XHU4REQxXHUzMDBEXHU3NTI4XHVGRjA5XHUzMDAyICovXHJcbiAgZW5kcG9pbnQ6ICgpID0+IE9uZUJvdEVuZHBvaW50XHJcbiAgLyoqIFx1NjVFNVx1NUZEN1x1NTFGQVx1NTNFM1x1RkYwOHNub3dsdW1hIFx1NTMzQVx1NTdERlx1RkYwOVx1MzAwMiAqL1xyXG4gIGxvZzogTG9nU2lua1xyXG59XHJcblxyXG4vKiogXHU1QkY5XHU1OTE2XHU2NkI0XHU5NzMyXHU3Njg0XHU3QkExXHU3NDA2XHU1NjY4XHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgU25vd0x1bWFNYW5hZ2VyIHtcclxuICAvKiogXHU3M0IwXHU1NzI4XHU2NzA5XHU2Q0ExXHU2NzA5XHU1NzI4XHU4RkQwXHU4ODRDXHVGRjA4XHU2M0E3XHU1MjM2XHU1M0YwXHU4MEZEXHU1NkRFXHU4QkREXHVGRjBDXHU2MjE2XHU3QUVGXHU1M0UzXHU1NzI4XHU3NkQxXHU1NDJDXHVGRjBDXHU2MjE2XHU2M0QyXHU0RUY2XHU1NDJGXHU1MkE4XHU3Njg0XHU4RkRCXHU3QTBCXHU4RkQ4XHU2RDNCXHU3NzQwXHVGRjA5XHUzMDAyICovXHJcbiAgcnVubmluZygpOiBQcm9taXNlPGJvb2xlYW4+XHJcbiAgLyoqIFx1NTQyRlx1NTJBOFx1OEJGN1x1NkM0Mlx1OEZEOFx1NkNBMVx1N0VEM1x1Njc1Rlx1RkYwOFx1OTc2Mlx1Njc3Rlx1NjI4QVx1NjMwOVx1OTRBRVx1NjYzRVx1NzkzQVx1NjIxMFx1MzAwQ1x1NkI2M1x1NTcyOFx1NTQyRlx1NTJBOFx1MzAwRFx1RkYwOVx1MzAwMiAqL1xyXG4gIGlzU3RhcnRpbmcoKTogYm9vbGVhblxyXG4gIC8qKiBcdTU0MkZcdTUyQThcdUZGMDhcdThGREVcdTcwQjlcdTRFNUZcdTUzRUFcdTRGMUEgc3Bhd24gXHU0RTAwXHU2QjIxXHVGRjA5XHUzMDAyICovXHJcbiAgc3RhcnQoKTogUHJvbWlzZTxTbm93THVtYVJlc3VsdD5cclxuICAvKiogXHU4QkZCIFFRIFx1OEZEQlx1N0EwQlx1NTIxN1x1ODg2OFx1RkYwOFx1OTc2Mlx1Njc3Rlx1MzAwQ1x1NzcwQlx1NzcwQlx1NjcwOVx1NTRFQVx1NEU5QiBRUSBcdThGREJcdTdBMEJcdTMwMERcdUZGMDlcdTMwMDIgKi9cclxuICBwcm9jZXNzZXMoKTogUHJvbWlzZTxTbm93THVtYVByb2Nlc3NbXT5cclxuICAvKipcclxuICAgKiBcdThCQTkgU25vd0x1bWEgXHU5MUNEXHU2NUIwXHU2M0EyXHU2RDRCXHU2N0QwXHU0RTJBXHU4RkRCXHU3QTBCXHU3NjdCXHU1RjU1XHU3Njg0XHU4RDI2XHU1M0Y3XHVGRjA4XHU1RjNBXHU1MjM2XHU0RjVDXHU1RTlGXHU1QjgzXHU3Njg0XHU4RDI2XHU1M0Y3XHU3RjEzXHU1QjU4XHVGRjA5XHUzMDAyXHJcbiAgICogQHBhcmFtIHBpZCBcdThGREJcdTdBMEJcdTUzRjdcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY3MDBcdTY1QjBcdThGREJcdTdBMEJcdTRGRTFcdTYwNkZcdUZGMUJcdTYzQTdcdTUyMzZcdTUzRjBcdTZDQTFcdTdFRDlcdTU2REVcdTY3NjVcdTY1RjZcdTY2MkYgbnVsbFx1MzAwMlxyXG4gICAqL1xyXG4gIHJlZnJlc2hQcm9jZXNzKHBpZDogbnVtYmVyKTogUHJvbWlzZTxTbm93THVtYVByb2Nlc3MgfCBudWxsPlxyXG4gIC8qKiBcdTUzRUFcdTdFRDlcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTYzQTVcdTUxNjVcdUZGMUJcdTUyMkJcdTc2ODRcdTUzRjdcdTRFMERcdTc4QjBcdTMwMDJcdTRGMjAgcGlkIFx1NjVGNlx1NTNFQVx1NjNBNVx1NTE2NVx1OEZEOVx1NEUwMFx1NEUyQVx1OEZEQlx1N0EwQlx1RkYwOFx1NTQxMVx1NUJGQ1x1OTAxMFx1ODg0Q1x1NjNBNVx1NTE2NVx1NzUyOFx1RkYwOVx1MzAwMiAqL1xyXG4gIGF0dGFjaEJvdChwaWQ/OiBudW1iZXIpOiBQcm9taXNlPEF0dGFjaFJlc3VsdD5cclxuICAvKiogXHU2NEE0XHU5NTAwXHU2NzAwXHU4RkQxXHU0RTAwXHU2QjIxXHVGRjA4XHU2MjE2XHU2MzA3XHU1QjlBIHBpZFx1RkYwOVx1NzY4NFx1NjNBNVx1NTE2NVx1MzAwMiAqL1xyXG4gIHVubG9hZExhc3QocGlkPzogbnVtYmVyKTogUHJvbWlzZTxTbm93THVtYVJlc3VsdD5cclxuICAvKipcclxuICAgKiBcdTU0MEVcdTUzRjBcdTVCRjlcdThEMjZcdUZGMDhcdTc1MzEgL3N0YXR1cyBcdThGNkVcdThCRTJcdTlBNzFcdTUyQThcdUZGMDlcdUZGMUFcdThCQTlcdTMwMENRUSBcdTVERjJcdTYzQTVcdTUxNjVcdTMwMERcdThEREZcdTRFMEFcdTc3MUZcdTVCOUVcdTcyQjZcdTYwMDFcdTMwMDJcclxuICAgKiBTbm93THVtYSBcdTZDQTFcdTU3MjhcdThERDFcdTY1RjZcdTZDRThcdTUxNjVcdTk2OEZcdTRFNEJcdTZEODhcdTU5MzFcdUZGMENcdTRGNUNcdTVFOUZcdTY1RTdcdTdFRDNcdThCQkFcdUZGMUJcdTU3MjhcdThERDFcdTRFMTRcdTYyNEJcdTkxQ0NcdTY3MDlcdTY3MDlcdTY1NDhcdTc2N0JcdTVGNTUgdG9rZW4gXHU2NUY2XHU2ODM4XHU1QkY5XHU4RkRCXHU3QTBCXHU1MjE3XHU4ODY4XHVGRjFBXHJcbiAgICogXHU1M0VBXHU2MjhBXHUzMDBDXHU4RDI2XHU1M0Y3XHU3ODZFXHU4QkE0XHU2NjJGXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHUzMDBEXHU3Njg0XHU4RkRCXHU3QTBCXHU3Qjk3XHU0RjVDXHU1REYyXHU2M0E1XHU1MTY1XHVGRjFCXHU4QkE0XHU1MUZBXHU2NzY1XHU0RTBEXHU2NjJGXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU3Njg0XHU3QUNCXHU1MjNCXHU2NEE0XHU5NTAwXHU2Q0U4XHU1MTY1XHVGRjFCXHJcbiAgICogXHU4QkE0XHU0RTBEXHU1MUZBXHU1M0Y3XHU3Njg0XHU3RUREXHU0RTBEXHU1MzQ3XHU3RUE3XHU2MjEwXHU1REYyXHU2M0E1XHU1MTY1XHUzMDAyXHJcbiAgICogXHU3RUREXHU0RTBEXHU4OUU2XHU1M0QxXHU3NjdCXHU1RjU1XHVGRjFBXHU2Q0ExIHRva2VuIFx1NjVGNlx1NTNFQVx1NjMwOVx1OEZEMFx1ODg0Q1x1NzJCNlx1NjAwMVx1NUJGOVx1OEQyNlx1MzAwMlxyXG4gICAqIEBwYXJhbSBydW5uaW5nIFx1NUY1M1x1NTI0RFx1NjNBMlx1NkQ0Qlx1NTIzMFx1NzY4NCBTbm93THVtYSBcdThGRDBcdTg4NENcdTcyQjZcdTYwMDFcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICAgKi9cclxuICByZWNvbmNpbGVBdHRhY2gocnVubmluZzogYm9vbGVhbik6IFByb21pc2U8dm9pZD5cclxuICAvKiogXHU4RkRFXHU0RTBBXHU0RTRCXHU1NDBFXHU2ODM4XHU1QkY5XHU3NjdCXHU1RjU1XHU3Njg0XHU1M0Y3XHVGRjFBXHU0RTBEXHU2NjJGXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU1QzMxXHU2NEE0XHU5NTAwXHU5MEEzXHU2QjIxXHU2M0E1XHU1MTY1XHUzMDAyICovXHJcbiAgY29uZmlybUxvZ2luKHVpbjogc3RyaW5nKTogUHJvbWlzZTxib29sZWFuPlxyXG4gIC8qKiBcdTY3MDBcdThGRDFcdTRFMDBcdTZCMjFcdTVERjJcdTc3RTVcdTc2ODRcdTYzQTdcdTUyMzZcdTUzRjBcdTc2N0JcdTVGNTVcdTdFRDNcdThCQkFcdUZGMDhcdTUzRUFcdThCRkJcdTdGMTNcdTVCNThcdUZGMENcdTRFMERcdTRGMUFcdTg5RTZcdTUzRDFcdTc2N0JcdTVGNTVcdUZGMDlcdTMwMDIgKi9cclxuICBsb2dpblN0YXRlKCk6IHsgb2s6IGJvb2xlYW47IG1lc3NhZ2U6IHN0cmluZzsgY29kZTogc3RyaW5nIH1cclxuICAvKiogXHU3M0IwXHU1NzI4XHU1QjU4XHU3Njg0XHU2M0E3XHU1MjM2XHU1M0YwXHU1QkM2XHU3ODAxXHVGRjA4XHU5NzYyXHU2NzdGXHUzMDBDXHU2NjNFXHU3OTNBXHU1QkM2XHU3ODAxXHUzMDBEXHU3NTI4XHVGRjBDXHU1M0VBXHU1NzI4XHU2NzJDXHU2NzNBXHU5NzYyXHU2NzdGXHU5MUNDXHU3NzBCXHU1Rjk3XHU1MjMwXHVGRjA5XHUzMDAyICovXHJcbiAgcGFzc3dvcmQoKTogc3RyaW5nXHJcbiAgLyoqIFx1OTFDRFx1N0Y2RVx1NjNBN1x1NTIzNlx1NTNGMFx1NUJDNlx1NzgwMVx1RkYxQVx1NTA1Q1x1NjM4OSBTbm93THVtYSBcdTIxOTIgXHU1MjIwXHU2NUU3XHU1MUVEXHU2MzZFIFx1MjE5MiBcdTc1MjhcdTY1QjBcdTVCQzZcdTc4MDFcdTkxQ0RcdTU0MkZcdTMwMDIgKi9cclxuICByZXNldFBhc3N3b3JkKCk6IFByb21pc2U8U25vd0x1bWFSZXN1bHQ+XHJcbiAgLyoqIFx1NkUwNVx1N0E3QVx1NjcyQ1x1NkIyMVx1NEYxQVx1OEJERFx1NzY4NFx1N0YxM1x1NUI1OFx1RkYwOFx1NjNBNVx1NTE2NVx1N0VEM1x1OEJCQSAvIFx1NjYzNVx1NzlGMCAvIFx1NjNBN1x1NTIzNlx1NTNGMCB0b2tlblx1RkYwOVx1RkYwQ1x1NEUwRFx1NTJBOFx1NkI2M1x1NTcyOFx1OEZEMFx1ODg0Q1x1NzY4NFx1OEZEQlx1N0EwQlx1MzAwMiAqL1xyXG4gIHJlc2V0KCk6IHZvaWRcclxuICAvKiogXHU2M0QyXHU0RUY2XHU1Mzc4XHU4RjdEXHU2NUY2XHU4QzAzXHU3NTI4XHVGRjFBXHU1M0VBXHU1MTczXHU2Mzg5XHU4MUVBXHU1REYxXHU1NDJGXHU1MkE4XHU3Njg0XHU5MEEzXHU0RTJBXHU4RkRCXHU3QTBCXHUzMDAyICovXHJcbiAgZGlzcG9zZSgpOiB2b2lkXHJcbiAgLyoqIFx1NjNEMlx1NEVGNlx1NTQyRlx1NTJBOFx1NzY4NFx1OTBBM1x1NEUyQSBTbm93THVtYSBcdThGREJcdTdBMEJcdUZGMDhcdTk3NjJcdTY3N0ZcdTYzNkVcdTZCNjRcdTUxQjNcdTVCOUFcdTg5ODFcdTRFMERcdTg5ODFcdTY2M0VcdTc5M0FcdTMwMENcdTUwNUNcdTZCNjJcdTMwMERcdUZGMDlcdTMwMDIgKi9cclxuICByZWFkb25seSBvd25zUHJvY2VzczogYm9vbGVhblxyXG4gIC8qKiBcdTY3MDBcdThGRDFcdTRFMDBcdTZCMjFcdTYzQTVcdTUxNjVcdTc2ODRcdTdFRDNcdThCQkFcdTMwMDIgKi9cclxuICByZWFkb25seSBsYXN0QXR0YWNoOiBBdHRhY2hSZXN1bHRcclxuICAvKiogXHU2NzAwXHU4RkQxXHU0RTAwXHU2QjIxXHU0RUNFXHU4RkRCXHU3QTBCXHU1MjE3XHU4ODY4XHU5MUNDXHU4QkE0XHU1MjMwXHU3Njg0XHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU2NjM1XHU3OUYwXHVGRjA4XHU4RkQ4XHU2Q0ExXHU4QkE0XHU1MjMwXHU1QzMxXHU2NjJGXHU3QTdBXHU0RTMyXHVGRjA5XHUzMDAyICovXHJcbiAgcmVhZG9ubHkgYm90Tmlja25hbWU6IHN0cmluZ1xyXG4gIC8qKiBcdTYzQTdcdTUyMzZcdTUzRjBcdTU3MzBcdTU3NDBcdUZGMDhcdTk3NjJcdTY3N0ZcdTMwMENcdTYyNTNcdTVGMDBcdTYzQTdcdTUyMzZcdTUzRjBcdTMwMERcdTc1MjhcdUZGMDlcdTMwMDIgKi9cclxuICByZWFkb25seSB3ZWJ1aVVybDogc3RyaW5nXHJcbn1cclxuXHJcbi8qKiBcdTdCNDlcdTYzQTdcdTUyMzZcdTUzRjBcdThENzdcdTY3NjVcdTc2ODRcdTY3MDBcdTk1N0ZcdTY1RjZcdTk1RjRcdTRFMEVcdThGNkVcdThCRTJcdTk1RjRcdTk2OTRcdUZGMDhcdTZCRUJcdTc5RDJcdUZGMDlcdTMwMDIgKi9cclxuY29uc3QgU1RBUlRfVElNRU9VVCA9IDIwMDAwXHJcbmNvbnN0IFNUQVJUX0lOVEVSVkFMID0gNTAwXHJcblxyXG4vKiogXHU2M0E1XHU1MTY1XHU3MkI2XHU2MDAxXHU1QkY5XHU4RDI2XHVGRjFBXHU4RkRCXHU3QTBCXHU1MjE3XHU4ODY4XHU2ODM4XHU1QkY5XHU3Njg0XHU2NzAwXHU1QzBGXHU5NUY0XHU5Njk0XHVGRjA4L3N0YXR1cyBcdTRFMjRcdTc5RDJcdTRFMDBcdThGNkVcdUZGMENcdTUyMkJcdTZCQ0ZcdThGNkVcdTkwRkRcdTYyNTNcdTYyNzBcdTYzQTdcdTUyMzZcdTUzRjBcdUZGMDlcdTMwMDIgKi9cclxuY29uc3QgUkVDT05DSUxFX0lOVEVSVkFMID0gNTAwMFxyXG4vKiogXHU2M0E1XHU1MTY1XHU3MkI2XHU2MDAxXHU1QkY5XHU4RDI2XHVGRjFBXHU1MjFBXHU2M0E1XHU1MTY1XHU2MjEwXHU1MjlGXHU3Njg0XHU1QkJEXHU5NjUwXHU2NzFGXHVGRjA4XHU2QkVCXHU3OUQyXHVGRjA5XHVGRjBDaG9vayBcdThGREVcdTYzQTVcdThGRDhcdTZDQTFcdTVFRkFcdTU5N0RcdTc2ODRcdThGRDlcdTUxRTBcdTc5RDJcdTUxODVcdTUzRUFcdTg4NjVcdTRFMERcdTRGNUNcdTVFOUZcdTMwMDIgKi9cclxuY29uc3QgUkVDT05DSUxFX0dSQUNFID0gMTUwMDBcclxuXHJcbi8qKiBcdThGNkNcdTUzRDEgU25vd0x1bWEgXHU4RjkzXHU1MUZBXHU2NUY2XHU0RkREXHU3NTU5XHU3Njg0XHU4ODRDXHVGRjFBXHU1NDRBXHU4QjY2L1x1OTUxOVx1OEJFRlx1MzAwMVx1NjNBNVx1NTE2NVx1NkQ0MVx1N0EwQlx1RkYwOEhvb2tcdUZGMDlcdTMwMDFPbmVCb3QgXHU3MkI2XHU2MDAxXHU0RTBFXHU1NDJGXHU1MkE4XHU2ODA3XHU4QkIwXHUzMDAyICovXHJcbmNvbnN0IFJFTEFZX0tFRVAgPSAvXFxiKD86V0FSTnxFUlJPUnxGQVRBTClcXGJ8XFxbSG9va1xcXXxcXFtPbmVCb3RbLlxcXV18U25vd0x1bWEgc3RhcnRpbmcvXHJcbi8qKiBcdTdGQTRcdTYyMTBcdTU0NThcdTk4ODRcdTcwRURcdTUzRUFcdTU3MjhcdTU5MzFcdThEMjVcdTY1RjZcdTRGRERcdTc1NTlcdUZGMUFmYWlsZWQ9MCBcdTY2MkZcdTRGOEJcdTg4NENcdTdFREZcdThCQTFcdUZGMENcdTZDQTFcdTY3MDlcdTYzOTJcdTk2OUNcdTRFRjdcdTUwM0NcdTMwMDIgKi9cclxuY29uc3QgUkVMQVlfV0FSTVVQX0ZBSUxFRCA9IC9tZW1iZXIgd2FybXVwIGNvbXBsZXRlZC4qZmFpbGVkPVsxLTldL1xyXG5cclxuLyoqXHJcbiAqIFx1N0I0OVx1NEUwMFx1NEUwQlx1MzAwMlxyXG4gKiBAcGFyYW0gbXMgXHU2QkVCXHU3OUQyXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NTIzMFx1NzBCOVx1NTQwRSByZXNvbHZlXHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiBzbGVlcChtczogbnVtYmVyKTogUHJvbWlzZTx2b2lkPiB7XHJcbiAgcmV0dXJuIG5ldyBQcm9taXNlKChyZXNvbHZlKSA9PiB7XHJcbiAgICBzZXRUaW1lb3V0KHJlc29sdmUsIG1zKVxyXG4gIH0pXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBTbm93THVtYSBcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQzZcdTc4MDFcdTc2ODRcdTVGM0FcdTVFQTZcdTg5ODFcdTZDNDJcdUZGMDhcdTU0OENcdTVCODNcdTgxRUFcdTVERjFcdTc2ODRcdTg5QzRcdTUyMTlcdTRFMDBcdTgxRjRcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIHB3IFx1NUY4NVx1NjhDMFx1NjdFNVx1NzY4NFx1NUJDNlx1NzgwMVx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTZDQTFcdTZFRTFcdThEQjNcdTc2ODRcdTkwQTNcdTUxRTBcdTY3NjFcdUZGMUJcdTdBN0FcdTY1NzBcdTdFQzQgPSBcdTU0MDhcdTY4M0NcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBwYXNzd29yZFByb2JsZW1zKHB3OiBzdHJpbmcpOiBzdHJpbmdbXSB7XHJcbiAgY29uc3QgdGV4dCA9IFN0cmluZyhwdyB8fCAnJylcclxuICBjb25zdCBydWxlczogQXJyYXk8W2Jvb2xlYW4sIHN0cmluZ10+ID0gW1xyXG4gICAgW3RleHQubGVuZ3RoID49IDEwLCAnXHU4MUYzXHU1QzExIDEwIFx1NEY0RCddLFxyXG4gICAgWy9bYS16XS8udGVzdCh0ZXh0KSwgJ1x1ODk4MVx1NjcwOVx1NUMwRlx1NTE5OVx1NUI1N1x1NkJDRCddLFxyXG4gICAgWy9bQS1aXS8udGVzdCh0ZXh0KSwgJ1x1ODk4MVx1NjcwOVx1NTkyN1x1NTE5OVx1NUI1N1x1NkJDRCddLFxyXG4gICAgWy9bXkEtWmEtejAtOVxcc10vLnRlc3QodGV4dCksICdcdTg5ODFcdTY3MDlcdTdCMjZcdTUzRjdcdUZGMDhcdTZCRDRcdTU5ODIgISBAICNcdUZGMDknXSxcclxuICAgIFshL1xccy8udGVzdCh0ZXh0KSwgJ1x1NEUwRFx1ODBGRFx1NjcwOVx1N0E3QVx1NjgzQyddLFxyXG4gIF1cclxuICByZXR1cm4gcnVsZXMuZmlsdGVyKChbb2tdKSA9PiAhb2spLm1hcCgoWywgd2h5XSkgPT4gd2h5KVxyXG59XHJcblxyXG4vKipcclxuICogXHU3NTFGXHU2MjEwXHU2RUUxXHU4REIzIFNub3dMdW1hIFx1ODlDNFx1NTIxOVx1NzY4NFx1NUYzQVx1NUJDNlx1NzgwMVx1RkYxQVx1MjI2NTEwIFx1NEY0RFx1MzAwMVx1NjcwOVx1NTkyN1x1NUMwRlx1NTE5OVx1NTQ4Q1x1N0IyNlx1NTNGN1x1MzAwMVx1NjVFMFx1N0E3QVx1NjgzQ1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTVCQzZcdTc4MDFcdUZGMDhcdTRFMERcdTg5ODFcdTUxOTlcdThGREJcdTY1RTVcdTVGRDdcdUZGMDlcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBnZW5lcmF0ZVBhc3N3b3JkKCk6IHN0cmluZyB7XHJcbiAgY29uc3QgYm9keSA9IHJhbmRvbUJ5dGVzKDE4KS50b1N0cmluZygnYmFzZTY0dXJsJykucmVwbGFjZSgvWy1fXS9nLCAnJylcclxuICByZXR1cm4gYEFiJHtib2R5LnNsaWNlKDAsIDE2KX0jOSFgXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTUzRUFcdTYzMTFcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTYyNDBcdTU3MjhcdTc2ODRcdTkwQTNcdTRFMkEgUVEgXHU4RkRCXHU3QTBCXHUzMDAyXHU4QkM2XHU1MjJCXHU0RTBEXHU1MUZBXHU2NzY1XHU1QzMxXHU4RkQ0XHU1NkRFIG51bGxcdUZGMDhcdTVCODFcdTUzRUZcdTRFMERcdTYzQTVcdTUxNjVcdUZGMDlcdTMwMDJcclxuICpcclxuICogXHU4QkE0XHU0RTBEXHU1MUZBXHU1M0Y3XHU3Njg0XHU4RkRCXHU3QTBCXHU0RTBEXHU2M0E1XHU1MTY1XHVGRjFBUVEgXHU5MDAwXHU1MUZBXHU3NjdCXHU1RjU1XHU1NDBFXHU4RkRCXHU3QTBCXHU4RkQ4XHU1NzI4XHVGRjBDXHU0RjQ2IFNub3dMdW1hIFx1OEJBNFx1NEUwRFx1NTFGQVx1NUI4M1x1NzY3Qlx1NUY1NVx1NzY4NFx1NjYyRlx1NTRFQVx1NEUyQVx1NTNGN1x1RkYwQ1xyXG4gKiBcdTYzQTVcdThGREJcdTUzQkJcdTUzRUFcdTRGMUFcdTVGOTdcdTUyMzBcdTRFMDBcdTRFMkFcdThGREVcdTRFMERcdTRFMEFcdTc2ODQgaG9va1x1RkYwQ1x1OEZEOFx1NEYxQVx1NjI4QVx1MzAwQ1x1NkNBMVx1NjNBNVx1NEUwQVx1MzAwRFx1OTUxOVx1NjJBNVx1NjIxMFx1MzAwQ1x1NURGMlx1NjNBNVx1NTE2NVx1MzAwRFx1MzAwMlxyXG4gKiBcdTVERjJcdTdFQ0ZcdThCQTRcdTUxRkFcdTY2MkZcdTUyMkJcdTc2ODRcdTUzRjdcdTc2ODRcdThGREJcdTdBMEJcdTZDMzhcdThGRENcdTRFMERcdTc4QjBcdTMwMDJcclxuICogQHBhcmFtIGxpc3QgXHU2M0E3XHU1MjM2XHU1M0YwXHU3RUQ5XHU3Njg0XHU4RkRCXHU3QTBCXHU1MjE3XHU4ODY4XHUzMDAyXHJcbiAqIEBwYXJhbSBib3RVaW4gXHU2NzNBXHU1NjY4XHU0RUJBIFFRIFx1NTNGN1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTkwMDlcdTRFMkRcdTc2ODRcdThGREJcdTdBMEJcdTRFMEVcdThCRjRcdTY2MEVcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBwaWNrQm90UHJvY2VzcyhsaXN0OiByZWFkb25seSBTbm93THVtYVByb2Nlc3NbXSwgYm90VWluOiBzdHJpbmcpOiBCb3RQcm9jZXNzUGljayB7XHJcbiAgY29uc3QgYm90ID0gU3RyaW5nKGJvdFVpbiB8fCAnJykudHJpbSgpXHJcbiAgY29uc3QgYWxsID0gWy4uLmxpc3RdXHJcbiAgY29uc3QgbWluZSA9IGFsbC5maWx0ZXIoKGl0ZW0pID0+IGl0ZW0udWluID09PSBib3QpXHJcbiAgaWYgKG1pbmUubGVuZ3RoID4gMSkgcmV0dXJuIHsgcHJvYzogbnVsbCwgcmVhc29uOiAnXHU2NzA5XHU1OTFBXHU0RTJBXHU4RkRCXHU3QTBCXHU1OEYwXHU3OUYwXHU2NjJGXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHVGRjBDXHU0RTNBXHU1Qjg5XHU1MTY4XHU4RDc3XHU4OUMxXHU0RTBEXHU2M0E1XHU1MTY1JyB9XHJcbiAgY29uc3Qgb25seSA9IG1pbmVbMF1cclxuICBpZiAob25seSkgcmV0dXJuIHsgcHJvYzogb25seSwgcmVhc29uOiAnJyB9XHJcbiAgY29uc3QgdW5rbm93biA9IGFsbC5maWx0ZXIoKGl0ZW0pID0+ICFpdGVtLnVpbilcclxuICBpZiAodW5rbm93bi5sZW5ndGggPiAxKSB7XHJcbiAgICByZXR1cm4ge1xyXG4gICAgICBwcm9jOiBudWxsLFxyXG4gICAgICByZWFzb246XHJcbiAgICAgICAgJ1Nub3dMdW1hIFx1OEJBNFx1NEUwRFx1NTFGQVx1OEZEOVx1NTFFMFx1NEUyQSBRUSBcdThGREJcdTdBMEJcdTc2N0JcdTVGNTVcdTc2ODRcdTY2MkZcdTU0RUFcdTRFMkFcdTUzRjdcdUZGMENcdTRFM0FcdTVCODlcdTUxNjhcdThENzdcdTg5QzFcdTRFMERcdTYzQTVcdTUxNjVcdTMwMDJcdTUzRUFcdTVGMDBcdTc3NDBcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTkwQTNcdTRFMkEgUVEgXHU1MThEXHU3MEI5XHU0RTAwXHU2QjIxXHUzMDBDXHU2M0E1XHU1MTY1XHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHUzMDBEJyxcclxuICAgIH1cclxuICB9XHJcbiAgY29uc3QgbG9uZSA9IHVua25vd25bMF1cclxuICBpZiAobG9uZSkge1xyXG4gICAgcmV0dXJuIHtcclxuICAgICAgcHJvYzogbnVsbCxcclxuICAgICAgcmVhc29uOiBgJHtsb25lLnBpZH0gXHU4RkRCXHU3QTBCXHU3Njg0IFFRIFx1NjcyQVx1NzY3Qlx1NUY1NVx1RkYwQ1x1OEJGN1x1NTE0OFx1NzY3Qlx1NUY1NSAke2JvdH0gXHU3Njg0IFFRIFx1NUJBMlx1NjIzN1x1N0FFRmAsXHJcbiAgICB9XHJcbiAgfVxyXG4gIHJldHVybiB7IHByb2M6IG51bGwsIHJlYXNvbjogYFx1NkNBMVx1NjcwOVx1NjI1M1x1NUYwMCAke2JvdH0gXHU3Njg0IFFRIFx1NUJBMlx1NjIzN1x1N0FFRmAgfVxyXG59XHJcblxyXG4vKipcclxuICogXHU2MjhBXHUzMDBDXHU4QkZCIFFRIFx1OEZEQlx1N0EwQlx1NTIxN1x1ODg2OFx1NTkzMVx1OEQyNVx1MzAwRFx1NzY4NFx1OTUxOVx1OEJFRlx1N0ZGQlx1NjIxMFx1NEUzQlx1NEVCQVx1ODBGRFx1NjRDRFx1NEY1Q1x1NzY4NFx1OEJERFx1RkYxQVxyXG4gKiBcdTVCQzZcdTc4MDFcdTVCRjlcdTRFMERcdTRFMEFcdUZGMDh1bmF1dGhvcml6ZWRcdUZGMDlcdTY1RjZcdUZGMENcdTVGMTVcdTVCRkNcdTRFM0JcdTRFQkFcdTUzQkJcdTk3NjJcdTY3N0ZcdTcwQjlcdTMwMENcdTkxQ0RcdTdGNkVcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQzZcdTc4MDFcdTMwMERcdUZGMENcdTgwMENcdTRFMERcdTY2MkZcdTUzRUFcdTc1MjlcdTRFMDBcdTUzRTVcdTMwMENcdTVCQzZcdTc4MDFcdTk1MTlcdThCRUZcdTMwMERcdTMwMDJcclxuICogQHBhcmFtIGVycm9yIFx1NjM1NVx1ODNCN1x1NTIzMFx1NzY4NFx1OTUxOVx1OEJFRlx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTdFRDlcdTRFM0JcdTRFQkFcdTc3MEJcdTc2ODRcdThCRjRcdTY2MEVcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBkZXNjcmliZVByb2Nlc3NMaXN0RXJyb3IoZXJyb3I6IHVua25vd24pOiBzdHJpbmcge1xyXG4gIGNvbnN0IG1lc3NhZ2UgPSAoZXJyb3IgYXMgRXJyb3IpLm1lc3NhZ2VcclxuICBpZiAoZXJyb3IgaW5zdGFuY2VvZiBTbm93THVtYVdlYlVpRXJyb3IgJiYgZXJyb3IuY29kZSA9PT0gJ3VuYXV0aG9yaXplZCcpIHtcclxuICAgIHJldHVybiBgJHttZXNzYWdlfVx1RkYxQVx1NjNEMlx1NEVGNlx1NEZERFx1NUI1OFx1NzY4NFx1NUJDNlx1NzgwMVx1NTQ4Q1x1NUY1M1x1NTI0RFx1NTQyRlx1NTJBOFx1NzY4NCBTbm93THVtYSBcdTc2ODRcdTVCQzZcdTc4MDFcdTRFMERcdTRFMDBcdTgxRjRcdUZGMENcdThCRjdcdTcwQjlcdTUxRkJcdTMwMENcdTkxQ0RcdTdGNkVcdTVCQzZcdTc4MDFcdTMwMERgXHJcbiAgfVxyXG4gIHJldHVybiBtZXNzYWdlXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTUyMUJcdTVFRkEgU25vd0x1bWEgXHU3QkExXHU3NDA2XHU1NjY4XHUzMDAyXHJcbiAqIEBwYXJhbSBvcHRpb25zIFx1ODlDMSBTbm93THVtYU1hbmFnZXJPcHRpb25zXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1N0JBMVx1NzQwNlx1NTY2OFx1NUI5RVx1NEY4Qlx1RkYwOFx1OEZEQlx1N0EwQlx1NTNFNVx1NjdDNFx1NTQ4Q1x1NjNBN1x1NTIzNlx1NTNGMCB0b2tlbiBcdTkwRkRcdTVDMDFcdTg4QzVcdTU3MjhcdTk1RURcdTUzMDVcdTkxQ0NcdUZGMDlcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBjcmVhdGVTbm93THVtYU1hbmFnZXIob3B0aW9uczogU25vd0x1bWFNYW5hZ2VyT3B0aW9ucyk6IFNub3dMdW1hTWFuYWdlciB7XHJcbiAgY29uc3QgeyBkaXIsIHBvcnQsIGJvdFFRLCBlbmRwb2ludCwgbG9nIH0gPSBvcHRpb25zXHJcbiAgY29uc3Qgd2VidWk6IFNub3dMdW1hV2ViVWkgPSBjcmVhdGVTbm93THVtYVdlYlVpKHsgcG9ydCwgcGFzc3dvcmQ6IG9wdGlvbnMucGFzc3dvcmQgfSlcclxuICAvKiogXHU2M0QyXHU0RUY2XHU4MUVBXHU1REYxXHU1NDJGXHU1MkE4XHU3Njg0XHU4RkRCXHU3QTBCXHVGRjFCbnVsbCA9IFx1NEUwRFx1NjYyRlx1NjIxMVx1NEVFQ1x1NTQyRlx1NTJBOFx1NzY4NFx1RkYwQ1x1NjIxNlx1ODAwNVx1NURGMlx1N0VDRlx1OTAwMFx1NTFGQVx1NEU4Nlx1MzAwMiAqL1xyXG4gIGxldCBjaGlsZDogQ2hpbGRQcm9jZXNzIHwgbnVsbCA9IG51bGxcclxuICAvKiogXHU2QjYzXHU1NzI4XHU1NDJGXHU1MkE4XHU0RTJEXHU3Njg0XHU5MEEzXHU0RTAwXHU2QjIxXHU4QzAzXHU3NTI4XHVGRjA4XHU4RkRFXHU3MEI5XHU2MzA5XHU5NEFFXHU2NUY2XHU1OTBEXHU3NTI4XHU1QjgzXHVGRjBDXHU0RTBEXHU5MUNEXHU1OTBEIHNwYXduXHVGRjA5XHUzMDAyICovXHJcbiAgbGV0IHBlbmRpbmc6IFByb21pc2U8U25vd0x1bWFSZXN1bHQ+IHwgbnVsbCA9IG51bGxcclxuICAvKiogXHU2NzAwXHU4RkQxXHU0RTAwXHU2QjIxXHU2M0E1XHU1MTY1XHU3Njg0XHU3RUQzXHU4QkJBXHUzMDAyICovXHJcbiAgbGV0IGxhc3RBdHRhY2g6IEF0dGFjaFJlc3VsdCA9IHsgYXQ6IDAsIG9rOiBmYWxzZSwgbWVzc2FnZTogJycgfVxyXG4gIC8qKiBcdThCQTRcdTRFMERcdTUxRkFcdTUzRjdcdTMwMDFcdTk3NjBcdTRFOEJcdTU0MEVcdTY4MzhcdTVCRjlcdTYyNERcdTYzQTVcdTUxNjVcdTc2ODRcdThGREJcdTdBMEJcdUZGMDhcdTVGNTNcdTUyNERcdTYzQTVcdTUxNjVcdTZENDFcdTdBMEJcdTRFMERcdTRGMUFcdTRFQTdcdTc1MUZcdUZGMENcdTc1NTlcdTdFRDkgT25lQm90IFx1OEZERVx1NjNBNVx1NUM0Mlx1NjNBNVx1NEUwQVx1NTQwRVx1NzY4NFx1NjgzOFx1NUJGOVx1RkYwOVx1MzAwMiAqL1xyXG4gIGxldCBwZW5kaW5nVmVyaWZ5OiBudW1iZXIgfCBudWxsID0gbnVsbFxyXG4gIC8qKiBcdTY3MkNcdTZCMjFcdTc1MzFcdTYyMTFcdTRFRUNcdTYzQTVcdTUxNjVcdTc2ODRcdTkwQTNcdTRFMkFcdThGREJcdTdBMEJcdTUzRjdcdUZGMDhcdTUyMDdcdTYzNjJcdTUyQTlcdTc0MDZcdTUzRjdcdTMwMDFcdTY0QTRcdTk1MDBcdTYzQTVcdTUxNjVcdTY1RjZcdTc1MjhcdUZGMDlcdTMwMDIgKi9cclxuICBsZXQgbGFzdEluamVjdGVkUGlkOiBudW1iZXIgfCBudWxsID0gbnVsbFxyXG4gIC8qKiBcdTdGMTNcdTVCNThcdTkxQ0NcdTc2ODRcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTY2MzVcdTc5RjBcdUZGMDgvc3RhdHVzIFx1NjYyRlx1NTQwQ1x1NkI2NVx1NjJGQ1x1NzY4NFx1RkYwQ1x1NTNFQVx1ODBGRFx1OEJGQlx1N0YxM1x1NUI1OFx1RkYwOVx1MzAwMiAqL1xyXG4gIGxldCBib3ROaWNrbmFtZSA9ICcnXHJcbiAgLyoqIFx1OEZEOVx1NEUyQVx1NjYzNVx1NzlGMFx1NUJGOVx1NUU5NFx1NzY4NFx1NjYyRlx1NTRFQVx1NEUyQVx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1RkYxQlx1NjM2Mlx1NEU4Nlx1NTNGN1x1NUMzMVx1NEY1Q1x1NUU5Rlx1NjVFN1x1NjYzNVx1NzlGMFx1MzAwMiAqL1xyXG4gIGxldCBib3ROaWNrbmFtZUZvciA9ICcnXHJcbiAgLyoqIFx1NEUwQVx1NEUwMFx1NkIyMVx1NjgzOFx1NUJGOVx1OEZEQlx1N0EwQlx1NTIxN1x1ODg2OFx1NzY4NFx1NjVGNlx1OTVGNFx1RkYwOFx1NUJGOVx1OEQyNlx1ODI4Mlx1NkQ0MVx1NzUyOFx1RkYwOVx1MzAwMiAqL1xyXG4gIGxldCBsYXN0UmVjb25jaWxlQXQgPSAwXHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NEVDRVx1OEZEQlx1N0EwQlx1NTIxN1x1ODg2OFx1OTFDQ1x1OEJBNFx1NEUwMFx1OTA0RFx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1NzY4NFx1NjYzNVx1NzlGMFx1RkYwQ1x1NTE5OVx1OEZEQlx1N0YxM1x1NUI1OFx1MzAwMlxyXG4gICAqIEBwYXJhbSBsaXN0IFNub3dMdW1hIFx1NzcwQlx1NTIzMFx1NzY4NCBRUSBcdThGREJcdTdBMEJcdTUyMTdcdTg4NjhcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiByZW1lbWJlckJvdE5pY2tuYW1lKGxpc3Q6IFNub3dMdW1hUHJvY2Vzc1tdKTogdm9pZCB7XHJcbiAgICBjb25zdCBib3QgPSBib3RRUSgpXHJcbiAgICBpZiAoYm90Tmlja25hbWVGb3IgIT09IGJvdCkge1xyXG4gICAgICBib3ROaWNrbmFtZSA9ICcnXHJcbiAgICAgIGJvdE5pY2tuYW1lRm9yID0gYm90XHJcbiAgICB9XHJcbiAgICBjb25zdCBmb3VuZCA9IGxpc3QuZmluZCgoaXRlbSkgPT4gaXRlbS51aW4gPT09IGJvdCAmJiBpdGVtLm5pY2tuYW1lKVxyXG4gICAgaWYgKGZvdW5kKSBib3ROaWNrbmFtZSA9IGZvdW5kLm5pY2tuYW1lXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTYzRDJcdTRFRjZcdTU0MkZcdTUyQThcdTc2ODRcdTkwQTNcdTRFMkFcdThGREJcdTdBMEJcdThGRDhcdTZEM0JcdTc3NDBcdTU0MTdcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdThGREJcdTdBMEJcdTVCNThcdTU3MjhcdTRFMTRcdTZDQTFcdTkwMDBcdTUxRkFcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBhbGl2ZSgpOiBib29sZWFuIHtcclxuICAgIHJldHVybiBCb29sZWFuKGNoaWxkICYmIGNoaWxkLmV4aXRDb2RlID09PSBudWxsICYmICFjaGlsZC5raWxsZWQpXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTdGNTFcdTUxNzNcdTdBRUZcdTUzRTMvXHU2M0E1XHU1M0UzXHU2NzA5XHU2Q0ExXHU2NzA5XHU1NENEXHU1RTk0XHVGRjA4XHU4MEZEXHU1NENEXHU1RTk0ID0gXHU1REYyXHU3RUNGXHU2NzA5XHU1QjlFXHU0RjhCXHU1NzI4XHU4REQxXHVGRjBDXHU1MjJCXHU4RDc3XHU3QjJDXHU0RThDXHU0RTJBXHVGRjA5XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NjJGXHU1NDI2XHU1REYyXHU1NzI4XHU4RkQwXHU4ODRDXHUzMDAyXHJcbiAgICovXHJcbiAgYXN5bmMgZnVuY3Rpb24gcHJvYmVMaXN0ZW5pbmcoKTogUHJvbWlzZTxib29sZWFuPiB7XHJcbiAgICBpZiAoYXdhaXQgZ2F0ZXdheUhlYWx0aHkoZW5kcG9pbnQoKSkpIHJldHVybiB0cnVlXHJcbiAgICBjb25zdCB0YXJnZXQgPSBlbmRwb2ludEhvc3RQb3J0KGVuZHBvaW50KCkuaHR0cFVybCkgPz8gZW5kcG9pbnRIb3N0UG9ydChlbmRwb2ludCgpLndzVXJsKVxyXG4gICAgcmV0dXJuIHRhcmdldCA/IHBvcnRPcGVuKHRhcmdldCkgOiBmYWxzZVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU2MjdFXHU1MUZBXHU1MzYwXHU3NzQwXHU2M0E3XHU1MjM2XHU1M0YwXHU3QUVGXHU1M0UzXHUzMDAxXHU0RTE0XHU3ODZFXHU1QjlFXHU2NjJGXHU5MTREXHU3RjZFXHU3NkVFXHU1RjU1XHU5MUNDXHU5MEEzXHU0RUZEIFNub3dMdW1hIFx1NzY4NFx1OEZEQlx1N0EwQlx1RkYwOFx1OTFDRFx1N0Y2RVx1NUJDNlx1NzgwMVx1NjVGNlx1ODk4MVx1NTE0OFx1NTA1Q1x1NjM4OVx1NUI4M1x1RkYwOVx1MzAwMlxyXG4gICAqIFx1NTNFQVx1OEJBNFx1OERFRlx1NUY4NFx1NTcyOCBTbm93THVtYSBcdTc2RUVcdTVGNTVcdTRFMEJcdTc2ODRcdThGREJcdTdBMEJcdUZGMUFcdTUyMkJcdTc2ODRcdTdBMEJcdTVFOEZcdTUzNjBcdTc3NDBcdThGRDlcdTRFMkFcdTdBRUZcdTUzRTNcdTVDMzFcdTRFMERcdTUyQThcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdThGREJcdTdBMEJcdTUzRjdcdUZGMUJcdTYyN0VcdTRFMERcdTUyMzBcdTdFRDkgMFx1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIGZpbmRSdW5uaW5nUGlkKCk6IFByb21pc2U8bnVtYmVyPiB7XHJcbiAgICBjb25zdCBpbnN0ID0gZGV0ZWN0SW5zdGFsbChkaXIoKSlcclxuICAgIGlmICghaW5zdC5pbnN0YWxsZWQpIHJldHVybiAwXHJcbiAgICBjb25zdCBvdXQgPSBhd2FpdCBuZXcgUHJvbWlzZTxzdHJpbmc+KChyZXNvbHZlKSA9PiB7XHJcbiAgICAgIGV4ZWNGaWxlKCduZXRzdGF0JywgWyctYW5vJywgJy1wJywgJ1RDUCddLCB7IHdpbmRvd3NIaWRlOiB0cnVlIH0sIChlcnJvciwgc3Rkb3V0KSA9PlxyXG4gICAgICAgIHJlc29sdmUoU3RyaW5nKHN0ZG91dCB8fCAnJykpLFxyXG4gICAgICApXHJcbiAgICB9KVxyXG4gICAgY29uc3QgbGluZSA9IG91dFxyXG4gICAgICAuc3BsaXQoL1xccj9cXG4vKVxyXG4gICAgICAuZmluZCgoaXRlbSkgPT4gbmV3IFJlZ0V4cChgMTI3XFxcXC4wXFxcXC4wXFxcXC4xOiR7cG9ydCgpfVxcXFxzK1xcXFxTK1xcXFxzK0xJU1RFTklOR2ApLnRlc3QoaXRlbSkpXHJcbiAgICBjb25zdCBwaWQgPSBOdW1iZXIobGluZSA/IGxpbmUudHJpbSgpLnNwbGl0KC9cXHMrLykucG9wKCkgOiAwKVxyXG4gICAgaWYgKCFwaWQpIHJldHVybiAwXHJcbiAgICBjb25zdCBleGVQYXRoID0gYXdhaXQgbmV3IFByb21pc2U8c3RyaW5nPigocmVzb2x2ZSkgPT4ge1xyXG4gICAgICBleGVjRmlsZShcclxuICAgICAgICAncG93ZXJzaGVsbC5leGUnLFxyXG4gICAgICAgIFsnLU5vUHJvZmlsZScsICctTm9uSW50ZXJhY3RpdmUnLCAnLUNvbW1hbmQnLCBgKEdldC1Qcm9jZXNzIC1JZCAke3BpZH0pLlBhdGhgXSxcclxuICAgICAgICB7IHdpbmRvd3NIaWRlOiB0cnVlIH0sXHJcbiAgICAgICAgKGVycm9yLCBzdGRvdXQpID0+IHJlc29sdmUoU3RyaW5nKHN0ZG91dCB8fCAnJykudHJpbSgpKSxcclxuICAgICAgKVxyXG4gICAgfSlcclxuICAgIHJldHVybiBleGVQYXRoLnRvTG93ZXJDYXNlKCkuc3RhcnRzV2l0aChpbnN0LmRpci50b0xvd2VyQ2FzZSgpKSA/IHBpZCA6IDBcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1OEJCMFx1NEUwMFx1Njc2MVx1NjNBNVx1NTE2NVx1N0VEM1x1OEJCQVx1MzAwMlxyXG4gICAqIEBwYXJhbSBvayBcdTYyMTBcdTUyOUZcdTRFMEVcdTU0MjZcdTMwMDJcclxuICAgKiBAcGFyYW0gbWVzc2FnZSBcdThCRjRcdTY2MEVcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTdFRDNcdThCQkFcdUZGMDhcdTU0MENcdTY1RjZcdTUxOTlcdThGREIgbGFzdEF0dGFjaFx1RkYwOVx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIHJlY29yZChvazogYm9vbGVhbiwgbWVzc2FnZTogc3RyaW5nKTogQXR0YWNoUmVzdWx0IHtcclxuICAgIGxhc3RBdHRhY2ggPSB7IGF0OiBEYXRlLm5vdygpLCBvaywgbWVzc2FnZSB9XHJcbiAgICBpZiAob2spIGxvZy5pbmZvKG1lc3NhZ2UpXHJcbiAgICBlbHNlIGxvZy53YXJuKG1lc3NhZ2UpXHJcbiAgICByZXR1cm4gbGFzdEF0dGFjaFxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU3NzFGXHU2QjYzXHU2MkM5XHU4RDc3XHU4RkRCXHU3QTBCXHVGRjFBXHU2OEMwXHU2RDRCXHU3NkVFXHU1RjU1IFx1MjE5MiBcdTkwN0ZcdTVGMDBcdTVERjJcdTY3MDlcdTVCOUVcdTRGOEIgXHUyMTkyIHNwYXduIFx1MjE5MiBcdTdCNDlcdTYzQTdcdTUyMzZcdTUzRjBcdTU2REVcdThCRERcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTU0MkZcdTUyQThcdTdFRDNcdTY3OUNcdTMwMDJcclxuICAgKi9cclxuICBhc3luYyBmdW5jdGlvbiBsYXVuY2goKTogUHJvbWlzZTxTbm93THVtYVJlc3VsdD4ge1xyXG4gICAgY29uc3QgaW5zdCA9IGRldGVjdEluc3RhbGwoZGlyKCkpXHJcbiAgICBpZiAoIWluc3QuaW5zdGFsbGVkKSB7XHJcbiAgICAgIGxvZy53YXJuKGBcdTRFMERcdTgwRkRcdTU0MkZcdTUyQTggU25vd0x1bWFcdUZGMUEke2luc3QucmVhc29ufWApXHJcbiAgICAgIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogaW5zdC5yZWFzb24gfVxyXG4gICAgfVxyXG4gICAgLy8gXHU2M0E3XHU1MjM2XHU1M0YwXHU1NzI4XHUzMDAxXHU2MjE2XHU4MDA1IE9uZUJvdCBcdTdBRUZcdTUzRTNcdTU3MjhcdUZGMENcdTkwRkRcdThCRjRcdTY2MEVcdTVERjJcdTdFQ0ZcdTY3MDlcdTRFMDBcdTRFMkFcdTVCOUVcdTRGOEJcdUZGMUFcdTdFRERcdTRFMERcdTUxOERcdThENzdcdTdCMkNcdTRFOENcdTRFMkFcdUZGMDhcdTRGMUFcdTYyQTJcdTdBRUZcdTUzRTNcdUZGMDlcclxuICAgIGlmICgoYXdhaXQgd2VidWkucnVubmluZygpKSB8fCAoYXdhaXQgcHJvYmVMaXN0ZW5pbmcoKSkpIHtcclxuICAgICAgbG9nLmluZm8oJ1Nub3dMdW1hIFx1NURGMlx1N0VDRlx1NTcyOFx1OEZEMFx1ODg0Q1x1RkYwQ1x1NEUwRFx1NTE4RFx1NTQyRlx1NTJBOFx1N0IyQ1x1NEU4Q1x1NEUyQVx1NUI5RVx1NEY4QicpXHJcbiAgICAgIHJldHVybiB7IG9rOiB0cnVlLCBtZXNzYWdlOiAnU25vd0x1bWEgXHU1REYyXHU3RUNGXHU1NzI4XHU4RkQwXHU4ODRDJyB9XHJcbiAgICB9XHJcbiAgICAvLyBcdTY1QjBcdThGREJcdTdBMEJcdThENzdcdTY3NjVcdTU0MEVcdTY1RTdcdTc2ODRcdTYzQTVcdTUxNjVcdTkwRkRcdTRFMERcdTU3MjhcdTRFODZcdUZGMENcdTYzQTVcdTUxNjVcdTdFRDNcdThCQkFcdTRGNUNcdTVFOUZcdUZGMUJcdTVERjJcdTdFQ0ZcdTU3MjhcdThERDFcdTc2ODRcdTYwQzVcdTUxQjVcdTRFMERcdTUyQThcclxuICAgIGxhc3RBdHRhY2ggPSB7IGF0OiAwLCBvazogZmFsc2UsIG1lc3NhZ2U6ICcnIH1cclxuICAgIGxhc3RJbmplY3RlZFBpZCA9IG51bGxcclxuICAgIHBlbmRpbmdWZXJpZnkgPSBudWxsXHJcbiAgICBjb25zdCBleGUgPSBpbnN0Lm5vZGVFeGUgfHwgcHJvY2Vzcy5leGVjUGF0aFxyXG4gICAgY29uc3QgZW52OiBOb2RlSlMuUHJvY2Vzc0VudiA9IHsgLi4ucHJvY2Vzcy5lbnYsIFNOT1dMVU1BX0hPT0tfQVVUT0xPQUQ6ICcwJywgU05PV0xVTUFfVVBEQVRFX0NIRUNLOiAnMCcgfVxyXG4gICAgZGVsZXRlIGVudi5TTk9XTFVNQV9IT09LX0FVVE9MT0FEX0FMTFxyXG4gICAgZGVsZXRlIGVudi5FTEVDVFJPTl9SVU5fQVNfTk9ERVxyXG4gICAgZGVsZXRlIGVudi5OT0RFX09QVElPTlNcclxuICAgIGRlbGV0ZSBlbnYuU05PV0xVTUFfV0VCVUlfQk9PVFNUUkFQX1BBU1NXT1JEXHJcbiAgICAvLyBcdTZDQTFcdTVFMjZcdTgxRUFcdTVERjFcdTc2ODQgbm9kZS5leGVcdUZGMUFcdTc1MjhcdTVCQkZcdTRFM0JcdThGREJcdTdBMEJcdTc2ODQgTm9kZSBcdThENzdcdTY3NjVcdUZGMDhFbGVjdHJvbiBcdTVCQkZcdTRFM0JcdTg5ODFcdTk3NjBcdThGRDlcdTRFMkFcdTVGMDBcdTUxNzNcdTVGNTNcdTY2NkVcdTkwMUEgTm9kZSBcdThERDFcdUZGMDlcclxuICAgIGlmICghaW5zdC5ub2RlRXhlKSBlbnYuRUxFQ1RST05fUlVOX0FTX05PREUgPSAnMSdcclxuICAgIC8vIFx1NjNBN1x1NTIzNlx1NTNGMFx1NUJDNlx1NzgwMVx1NTE2OFx1ODFFQVx1NTJBOFx1RkYxQVx1OEZEOFx1NkNBMVx1NjcwOVx1NTFFRFx1NjM2RVx1NjU4N1x1NEVGNlx1RkYwOFx1N0IyQ1x1NEUwMFx1NkIyMVx1NTQyRlx1NTJBOCAvIFx1NTIxQVx1OTFDRFx1N0Y2RVx1RkYwOVx1NjVGNlx1RkYwQ1x1NzUzMVx1NjNEMlx1NEVGNlx1NzUxRlx1NjIxMFx1NUYzQVx1NUJDNlx1NzgwMVx1NEVBNFx1N0VEOSBTbm93THVtYSBcdTVGNTNcdTUyMURcdTU5Q0JcdTVCQzZcdTc4MDFcclxuICAgIGlmICghZXhpc3RzU3luYyhqb2luKGluc3QuZGlyLCAnY29uZmlnJywgJ3dlYnVpLmpzb24nKSkpIHtcclxuICAgICAgbGV0IHB3ID0gb3B0aW9ucy5wYXNzd29yZCgpXHJcbiAgICAgIGlmICghcHcpIHtcclxuICAgICAgICBwdyA9IGdlbmVyYXRlUGFzc3dvcmQoKVxyXG4gICAgICAgIG9wdGlvbnMuc2F2ZVBhc3N3b3JkKHB3LCB0cnVlKVxyXG4gICAgICAgIGxvZy5pbmZvKCdcdTVERjJcdTRFM0EgU25vd0x1bWEgXHU2M0E3XHU1MjM2XHU1M0YwXHU4MUVBXHU1MkE4XHU3NTFGXHU2MjEwXHU1QkM2XHU3ODAxJylcclxuICAgICAgfVxyXG4gICAgICBlbnYuU05PV0xVTUFfV0VCVUlfQk9PVFNUUkFQX1BBU1NXT1JEID0gcHdcclxuICAgIH1cclxuICAgIGxldCBwcm9jOiBDaGlsZFByb2Nlc3NcclxuICAgIHRyeSB7XHJcbiAgICAgIHByb2MgPSBzcGF3bihleGUsIFsnLi9pbmRleC5tanMnXSwge1xyXG4gICAgICAgIGN3ZDogaW5zdC5kaXIsXHJcbiAgICAgICAgZW52LFxyXG4gICAgICAgIHdpbmRvd3NIaWRlOiB0cnVlLFxyXG4gICAgICAgIGRldGFjaGVkOiBmYWxzZSxcclxuICAgICAgICBzdGRpbzogWydpZ25vcmUnLCAncGlwZScsICdwaXBlJ10sXHJcbiAgICAgIH0pXHJcbiAgICB9IGNhdGNoIChlcnJvcikge1xyXG4gICAgICByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6IGBcdTU0MkZcdTUyQThcdTU5MzFcdThEMjVcdUZGMUEkeyhlcnJvciBhcyBFcnJvcikubWVzc2FnZX1gIH1cclxuICAgIH1cclxuICAgIGNoaWxkID0gcHJvY1xyXG4gICAgLy8gXHU2MzYyXHU4RkRCXHU3QTBCXHU0RTg2XHVGRjBDXHU2NUU3IHRva2VuIFx1NEUwMFx1NUY4Qlx1NEY1Q1x1NUU5RlxyXG4gICAgd2VidWkucmVzZXRUb2tlbigpXHJcbiAgICAvKipcclxuICAgICAqIFx1OEY2Q1x1NTNEMVx1NUI1MFx1OEZEQlx1N0EwQlx1OEY5M1x1NTFGQVx1RkYxQVx1NTNFQVx1NzU1OVx1NjM5Mlx1OTY5Q1x1OTcwMFx1ODk4MVx1NzY4NFx1NTQ0QVx1OEI2Nlx1NEUwRVx1NTE3M1x1OTUyRVx1NzJCNlx1NjAwMVx1RkYxQlx1NTFFRFx1NjM2RVx1MzAwMVx1ODA0QVx1NTkyOVx1NjYwRVx1N0VDNlx1NTQ4Q1x1NEY4Qlx1ODg0Q1x1N0VERlx1OEJBMVx1NEUwRFx1OEZEQlx1NjVFNVx1NUZEN1x1MzAwMlxyXG4gICAgICogQHBhcmFtIGNodW5rIFx1NEUwMFx1NkJCNVx1OEY5M1x1NTFGQVx1MzAwMlxyXG4gICAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICAgKi9cclxuICAgIGNvbnN0IHJlbGF5ID0gKGNodW5rOiBCdWZmZXIpOiB2b2lkID0+IHtcclxuICAgICAgZm9yIChjb25zdCBsaW5lIG9mIGNodW5rLnRvU3RyaW5nKCd1dGY4Jykuc3BsaXQoL1xccj9cXG4vKSkge1xyXG4gICAgICAgIGNvbnN0IHRleHQgPSBsaW5lLnRyaW0oKVxyXG4gICAgICAgIGlmICghdGV4dCkgY29udGludWVcclxuICAgICAgICBpZiAoL1x1NUJDNlx1NzgwMXxwYXNzd29yZHxjcmVkZW50aWFsfFx1NTFFRFx1NjM2RXx0b2tlbi9pLnRlc3QodGV4dCkpIGNvbnRpbnVlXHJcbiAgICAgICAgaWYgKHRleHQuaW5jbHVkZXMoJ1tFdmVudF0nKSB8fCB0ZXh0LmluY2x1ZGVzKCdbQnJpZGdlLkFjdGlvbl0nKSkgY29udGludWVcclxuICAgICAgICAvLyBcdTc2N0RcdTU0MERcdTUzNTVcdUZGMUFcdTU0NEFcdThCNjYvXHU5NTE5XHU4QkVGXHUzMDAxXHU2M0E1XHU1MTY1XHU2RDQxXHU3QTBCXHUzMDAxT25lQm90IFx1NzJCNlx1NjAwMVx1NEUwRVx1NTQyRlx1NTJBOFx1NjgwN1x1OEJCMFx1RkYxQlx1ODA1NFx1N0NGQlx1NEVCQVx1N0YxM1x1NUI1OFx1N0I0OVx1NEY4Qlx1ODg0Q1x1N0VERlx1OEJBMVx1NzZGNFx1NjNBNVx1NEUyMlx1NjM4OVx1MzAwMlxyXG4gICAgICAgIGlmICh0ZXh0LmluY2x1ZGVzKCdya2V5cyBsb2FkZWQnKSkgY29udGludWVcclxuICAgICAgICBjb25zdCBpbXBvcnRhbnQgPSBSRUxBWV9LRUVQLnRlc3QodGV4dCkgfHwgUkVMQVlfV0FSTVVQX0ZBSUxFRC50ZXN0KHRleHQpXHJcbiAgICAgICAgaWYgKCFpbXBvcnRhbnQpIGNvbnRpbnVlXHJcbiAgICAgICAgY29uc3QgY3V0ID0gdGV4dC5zbGljZSgwLCA0MDApXHJcbiAgICAgICAgLy8gXHU2MjhBIFNub3dMdW1hIFx1ODFFQVx1NUUyNlx1NzY4NFx1N0VBN1x1NTIyQlx1NUUyNlx1OEZDN1x1Njc2NVx1RkYwQ1x1OTc2Mlx1Njc3Rlx1NjMwOVx1N0VBN1x1NTIyQlx1OEZDN1x1NkVFNFx1NjVGNlx1NTQ0QVx1OEI2Nlx1NEUwRFx1NEYxQVx1ODhBQiBkZWJ1ZyBcdTZERjlcdTZDQTFcdTMwMDJcclxuICAgICAgICBpZiAoL1xcYihFUlJPUnxGQVRBTClcXGIvLnRlc3QodGV4dCkpIGxvZy5lcnJvcihjdXQpXHJcbiAgICAgICAgZWxzZSBpZiAoL1xcYldBUk5cXGIvLnRlc3QodGV4dCkpIGxvZy53YXJuKGN1dClcclxuICAgICAgICBlbHNlIGxvZy5kZWJ1ZyhjdXQpXHJcbiAgICAgIH1cclxuICAgIH1cclxuICAgIHByb2Muc3Rkb3V0Py5vbignZGF0YScsIHJlbGF5KVxyXG4gICAgcHJvYy5zdGRlcnI/Lm9uKCdkYXRhJywgcmVsYXkpXHJcbiAgICBwcm9jLm9uKCdleGl0JywgKGNvZGUpID0+IHtcclxuICAgICAgbG9nLndhcm4oYFNub3dMdW1hIFx1OTAwMFx1NTFGQVx1NEU4Nlx1RkYwOGNvZGUgJHtjb2RlfVx1RkYwOWApXHJcbiAgICAgIGlmIChjaGlsZCA9PT0gcHJvYykgY2hpbGQgPSBudWxsXHJcbiAgICB9KVxyXG4gICAgcHJvYy5vbignZXJyb3InLCAoZXJyb3IpID0+IHtcclxuICAgICAgbG9nLndhcm4oJ1x1NTQyRlx1NTJBOCBTbm93THVtYSBcdTUxRkFcdTk1MTlcdUZGMUEnLCBlcnJvci5tZXNzYWdlKVxyXG4gICAgICBpZiAoY2hpbGQgPT09IHByb2MpIGNoaWxkID0gbnVsbFxyXG4gICAgfSlcclxuICAgIGxvZy5pbmZvKGBcdTVERjJcdTU3MjhcdTU0MEVcdTUzRjBcdTU0MkZcdTUyQTggU25vd0x1bWFcdUZGMDhwaWQgJHtwcm9jLnBpZCA/PyAnPyd9XHVGRjA5YClcclxuXHJcbiAgICBmb3IgKGxldCB3YWl0ZWQgPSAwOyB3YWl0ZWQgPCBTVEFSVF9USU1FT1VUOyB3YWl0ZWQgKz0gU1RBUlRfSU5URVJWQUwpIHtcclxuICAgICAgYXdhaXQgc2xlZXAoU1RBUlRfSU5URVJWQUwpXHJcbiAgICAgIGlmIChhd2FpdCB3ZWJ1aS5ydW5uaW5nKCkpIHtcclxuICAgICAgICBsb2cuaW5mbyhgU25vd0x1bWEgXHU2M0E3XHU1MjM2XHU1M0YwXHU1REYyXHU1NDJGXHU1MkE4XHVGRjA4JHt3ZWJ1aS5iYXNlKCl9XHVGRjA5YClcclxuICAgICAgICAvLyBcdTUyMUFcdTU0MkZcdTUyQThcdTY1RjZcdTVCQzZcdTc4MDFcdTY2MkZcdTYzRDJcdTRFRjZcdTgxRUFcdTVERjFcdTRFQTRcdThGQzdcdTUzQkJcdTc2ODRcdUZGMENcdTc2N0JcdTVGNTVcdTRFMDBcdTZCMjFcdTVGQzVcdTYyMTBcdUZGMUJcdTRFNEJcdTU0MEVcdTk3NjJcdTY3N0ZcdTVDMzFcdTgwRkRcdTY2M0VcdTc5M0FcdTUxQzZcdTc4NkVcdTcyQjZcdTYwMDFcclxuICAgICAgICB2b2lkIHdlYnVpLmxvZ2luKCkuY2F0Y2goKCkgPT4ge30pXHJcbiAgICAgICAgcmV0dXJuIHsgb2s6IHRydWUsIG1lc3NhZ2U6ICdcdTVERjJcdTU0MkZcdTUyQTgnIH1cclxuICAgICAgfVxyXG4gICAgICBpZiAoIWFsaXZlKCkpIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogJ1Nub3dMdW1hIFx1NTQyRlx1NTJBOFx1NTQwRVx1OUE2Q1x1NEUwQVx1OTAwMFx1NTFGQVx1NEU4Nlx1RkYwOFx1NzcwQlx1NjVFNVx1NUZEN1x1OTFDQ1x1NzY4NCBzbm93bHVtYSBcdTZCQjVcdUZGMDknIH1cclxuICAgIH1cclxuICAgIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogJ1x1N0I0OVx1NEU4NiAyMCBcdTc5RDJcdTYzQTdcdTUyMzZcdTUzRjBcdThGRDhcdTZDQTFcdThENzdcdTY3NjVcdUZGMDhcdTc3MEJcdTY1RTVcdTVGRDdcdTkxQ0NcdTc2ODQgc25vd2x1bWEgXHU2QkI1XHVGRjA5JyB9XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTU0MkZcdTUyQThcdTRFMDBcdTZCMjFcdUZGMDhcdThGREVcdTcwQjlcdTU5MERcdTc1MjhcdTU0MENcdTRFMDBcdTRFMkEgUHJvbWlzZVx1RkYwOVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NTQyRlx1NTJBOFx1N0VEM1x1Njc5Q1x1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIHN0YXJ0T25jZSgpOiBQcm9taXNlPFNub3dMdW1hUmVzdWx0PiB7XHJcbiAgICBpZiAoIXBlbmRpbmcpIHtcclxuICAgICAgcGVuZGluZyA9IGxhdW5jaCgpLmZpbmFsbHkoKCkgPT4ge1xyXG4gICAgICAgIHBlbmRpbmcgPSBudWxsXHJcbiAgICAgIH0pXHJcbiAgICB9XHJcbiAgICByZXR1cm4gcGVuZGluZ1xyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU4RkQ5XHU0RTJBXHU4RkRCXHU3QTBCXHU4RkQ4XHU1NzI4XHU0RTBEXHU1NzI4XHVGRjA4XHU1MjI0XHU2NUFEIFFRIFx1NjYyRlx1NTQyNlx1ODhBQlx1NTE3M1x1NjM4OVx1RkYxQlx1NEUwRFx1NEY5RFx1OEQ1NiBTbm93THVtYSBcdTYzQTdcdTUyMzZcdTUzRjBcdTc2N0JcdTVGNTVcdUZGMDlcdTMwMDJcclxuICAgKiBAcGFyYW0gcGlkIFx1OEZEQlx1N0EwQlx1NTNGN1x1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1OEZEQlx1N0EwQlx1NUI1OFx1NTcyOFx1RkYwOFx1NTQyQlx1NjVFMFx1Njc0M1x1OTY1MFx1NjdFNVx1OEJFMlx1RkYwQ1x1OTBBM1x1NEU1Rlx1OEJGNFx1NjYwRVx1NUI4M1x1OEZEOFx1NkQzQlx1Nzc0MFx1RkYwOVx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIHBpZEFsaXZlKHBpZDogbnVtYmVyKTogYm9vbGVhbiB7XHJcbiAgICB0cnkge1xyXG4gICAgICBwcm9jZXNzLmtpbGwocGlkLCAwKVxyXG4gICAgICByZXR1cm4gdHJ1ZVxyXG4gICAgfSBjYXRjaCAoZXJyb3IpIHtcclxuICAgICAgLy8gRVNSQ0ggPSBcdThGREJcdTdBMEJcdTRFMERcdTVCNThcdTU3MjhcdUZGMUJFUEVSTSA9IFx1OEZEQlx1N0EwQlx1NTcyOFx1NEY0Nlx1NkNBMVx1Njc0M1x1OTY1MFx1RkYwQ1x1NEVDRFx1NzEzNlx1N0I5N1x1NkQzQlx1Nzc0MFxyXG4gICAgICByZXR1cm4gKGVycm9yIGFzIE5vZGVKUy5FcnJub0V4Y2VwdGlvbikuY29kZSA9PT0gJ0VQRVJNJ1xyXG4gICAgfVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU1NDBFXHU1M0YwXHU1QkY5XHU4RDI2XHVGRjFBXHU4QkE5XHUzMDBDUVEgXHU1REYyXHU2M0E1XHU1MTY1XHUzMDBEXHU4RERGXHU0RTBBXHU3NzFGXHU1QjlFXHU3MkI2XHU2MDAxXHVGRjA4XHU1M0VBXHU4QkIwXHU3MkI2XHU2MDAxXHU3RkZCXHU4RjZDXHVGRjBDXHU0RTBEXHU1MjM3XHU2NUY2XHU5NUY0XHU3RUJGXHVGRjA5XHUzMDAyXHJcbiAgICogQHBhcmFtIHJ1bm5pbmcgXHU1RjUzXHU1MjREXHU2M0EyXHU2RDRCXHU1MjMwXHU3Njg0IFNub3dMdW1hIFx1OEZEMFx1ODg0Q1x1NzJCNlx1NjAwMVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIHJlY29uY2lsZUF0dGFjaChydW5uaW5nOiBib29sZWFuKTogUHJvbWlzZTx2b2lkPiB7XHJcbiAgICBpZiAoIXJ1bm5pbmcpIHtcclxuICAgICAgLy8gU25vd0x1bWEgXHU2Q0ExXHU0RTg2XHVGRjBDXHU2Q0U4XHU1MTY1XHU5NjhGXHU1QjgzXHU0RTAwXHU4RDc3XHU2Q0ExXHVGRjFBXHU2NUU3XHU3RUQzXHU4QkJBXHUzMDAxXHU4RkRCXHU3QTBCXHU1M0Y3XHUzMDAxXHU1Rjg1XHU2ODM4XHU1QkY5XHU0RTAwXHU1RjhCXHU0RjVDXHU1RTlGXHJcbiAgICAgIGlmIChsYXN0QXR0YWNoLm9rKSB7XHJcbiAgICAgICAgbGFzdEF0dGFjaCA9IHsgYXQ6IDAsIG9rOiBmYWxzZSwgbWVzc2FnZTogJycgfVxyXG4gICAgICAgIGxvZy5pbmZvKCdTbm93THVtYSBcdTVERjJcdTUwNUNcdTZCNjJcdUZGMENcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTc2ODRcdTYzQTVcdTUxNjVcdTRFMDBcdTVFNzZcdTU5MzFcdTY1NDgnKVxyXG4gICAgICB9XHJcbiAgICAgIGxhc3RJbmplY3RlZFBpZCA9IG51bGxcclxuICAgICAgcGVuZGluZ1ZlcmlmeSA9IG51bGxcclxuICAgICAgcmV0dXJuXHJcbiAgICB9XHJcbiAgICAvLyBcdTdCMkNcdTRFMDBcdTkwNTNcdUZGMDhcdTRFMERcdTk3MDBcdTg5ODFcdTYzQTdcdTUyMzZcdTUzRjBcdTc2N0JcdTVGNTVcdUZGMDlcdUZGMUFcdTYyMTFcdTRFRUNcdTZDRThcdTUxNjVcdThGQzdcdTc2ODRcdTkwQTNcdTRFMkEgUVEgXHU4RkRCXHU3QTBCXHU2Q0ExXHU0RTg2XHVGRjBDXHU2Q0U4XHU1MTY1XHU0RTAwXHU1QjlBXHU4RERGXHU3NzQwXHU2Q0ExXHU0RTg2XHJcbiAgICBpZiAobGFzdEluamVjdGVkUGlkICE9PSBudWxsICYmICFwaWRBbGl2ZShsYXN0SW5qZWN0ZWRQaWQpKSB7XHJcbiAgICAgIGNvbnN0IHBpZCA9IGxhc3RJbmplY3RlZFBpZFxyXG4gICAgICBsYXN0QXR0YWNoID0geyBhdDogMCwgb2s6IGZhbHNlLCBtZXNzYWdlOiAnJyB9XHJcbiAgICAgIGxhc3RJbmplY3RlZFBpZCA9IG51bGxcclxuICAgICAgaWYgKHBlbmRpbmdWZXJpZnkgPT09IHBpZCkgcGVuZGluZ1ZlcmlmeSA9IG51bGxcclxuICAgICAgbG9nLmluZm8oYFx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1NzY4NCBRUSBcdThGREJcdTdBMEJcdUZGMDhwaWQgJHtwaWR9XHVGRjA5XHU1REYyXHU5MDAwXHU1MUZBXHVGRjBDXHU2M0E1XHU1MTY1XHU3MkI2XHU2MDAxXHU1REYyXHU2NkY0XHU2QjYzXHU0RTNBXHU2NzJBXHU2M0E1XHU1MTY1YClcclxuICAgICAgcmV0dXJuXHJcbiAgICB9XHJcbiAgICAvLyBcdTVGODVcdTY4MzhcdTVCRjlcdTc2ODRcdThGREJcdTdBMEJcdTRFNUZcdTZDQTFcdTRFODZcdUZGMUFcdTZDQTFcdTY3MDkgaG9vayBcdTUzRUZcdTY4MzhcdTVCRjlcdUZGMENcdTYyNEJcdTY3QzRcdTRFMDBcdThENzdcdTRGNUNcdTVFOUZcclxuICAgIGlmIChwZW5kaW5nVmVyaWZ5ICE9PSBudWxsICYmICFwaWRBbGl2ZShwZW5kaW5nVmVyaWZ5KSkgcGVuZGluZ1ZlcmlmeSA9IG51bGxcclxuICAgIC8vIFx1N0IyQ1x1NEU4Q1x1OTA1M1x1OTcwMFx1ODk4MVx1NzY3Qlx1NUY1NVx1RkYxQVx1NkNBMSB0b2tlbiBcdTY1RjZcdThERjNcdThGQzdcdThGREJcdTdBMEJcdTY4MzhcdTVCRjlcdUZGMENcdTdFRERcdTRFMERcdTRFM0FcdTRFODZcdTVCRjlcdThEMjZcdTUzQkJcdTYyNTMgL2FwaS9sb2dpblxyXG4gICAgaWYgKCF3ZWJ1aS5oYXNUb2tlbigpKSByZXR1cm5cclxuICAgIGlmIChEYXRlLm5vdygpIC0gbGFzdFJlY29uY2lsZUF0IDwgUkVDT05DSUxFX0lOVEVSVkFMKSByZXR1cm5cclxuICAgIGxhc3RSZWNvbmNpbGVBdCA9IERhdGUubm93KClcclxuICAgIC8vIFx1NTIxQVx1NjNBNVx1NTE2NVx1NjIxMFx1NTI5Rlx1NzY4NFx1NTFFMFx1NzlEMlx1NTE4NSBob29rIFx1OEZERVx1NjNBNVx1NTNFRlx1ODBGRFx1OEZEOFx1NkNBMVx1NUVGQVx1NTk3RFx1RkYwQ1x1OEZEOVx1NjcxRlx1OTVGNFx1NTNFQVx1ODg2NVx1NEUwRFx1NEY1Q1x1NUU5RlxyXG4gICAgY29uc3QgaW5HcmFjZSA9IGxhc3RBdHRhY2gub2sgJiYgRGF0ZS5ub3coKSAtIGxhc3RBdHRhY2guYXQgPCBSRUNPTkNJTEVfR1JBQ0VcclxuICAgIGxldCBsaXN0OiBTbm93THVtYVByb2Nlc3NbXVxyXG4gICAgdHJ5IHtcclxuICAgICAgbGlzdCA9IGF3YWl0IHdlYnVpLnByb2Nlc3NlcygpXHJcbiAgICB9IGNhdGNoIHtcclxuICAgICAgLy8gXHU2M0E3XHU1MjM2XHU1M0YwXHU4RkQ5XHU4RjZFXHU2Q0ExXHU1NkRFXHU4QkREXHVGRjFBXHU0RkREXHU2MzAxXHU3M0IwXHU3MkI2XHVGRjBDXHU0RTBCXHU0RTAwXHU4RjZFXHU1MThEXHU1QkY5XHJcbiAgICAgIHJldHVyblxyXG4gICAgfVxyXG4gICAgcmVtZW1iZXJCb3ROaWNrbmFtZShsaXN0KVxyXG4gICAgY29uc3QgYm90ID0gYm90UVEoKVxyXG4gICAgLyoqXHJcbiAgICAgKiBcdThGRDlcdTRFMkFcdThGREJcdTdBMEJcdTY2MkZcdTRFMERcdTY2MkZcdTYyMTFcdTRFRUNcdTZDRThcdTUxNjVcdTc2ODRcdUZGMDhcdTY3MkNcdTZCMjFcdThCQjBcdTVGNTVcdTYyMTZcdTVGODVcdTY4MzhcdTVCRjlcdTc2ODRcdUZGMDlcdTMwMDJcdTUyMkJcdTRFQkFcdTYyNEJcdTUyQThcdTYzQTVcdTUxNjVcdTc2ODRcdThGREJcdTdBMEJcdTRFMDBcdTVGOEJcdTRFMERcdTc4QjBcdTMwMDJcclxuICAgICAqIEBwYXJhbSBpdGVtIFx1OEZEQlx1N0EwQlx1MzAwMlxyXG4gICAgICogQHJldHVybnMgXHU2NjJGID0gXHU1M0VGXHU0RUU1XHU2MzA5XHU1QkY5XHU4RDI2XHU3RUQzXHU4QkJBXHU1OTA0XHU3NDA2XHUzMDAyXHJcbiAgICAgKi9cclxuICAgIGNvbnN0IG91cnMgPSAoaXRlbTogU25vd0x1bWFQcm9jZXNzKTogYm9vbGVhbiA9PiBpdGVtLnBpZCA9PT0gbGFzdEluamVjdGVkUGlkIHx8IGl0ZW0ucGlkID09PSBwZW5kaW5nVmVyaWZ5XHJcbiAgICAvLyBcdThFQUJcdTRFRkRcdTVERjJcdTc4NkVcdThCQTRcdTRFMTRcdTRFMERcdTY2MkZcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdUZGMUFcdTdBQ0JcdTUyM0JcdTY0QTRcdTk1MDBcdTMwMDJcdTRFM0JcdTRFQkFcdTc2ODRcdTRFM0JcdTUzRjdcdTdFRERcdTRFMERcdTgwRkRcdTc1NTlcdTU3MjggaG9vayBcdTRFMEFcdUZGMDhcdTg5QzFcdTY1ODdcdTRFRjZcdTU5MzRcdTc2ODRcdTc4NkNcdTdFQTZcdTY3NUZcdUZGMDlcclxuICAgIGNvbnN0IGltcG9zdG9yID0gbGlzdC5maW5kKFxyXG4gICAgICAoaXRlbSkgPT4gb3VycyhpdGVtKSAmJiBpdGVtLmluamVjdGVkICYmIGJvdCAhPT0gJycgJiYgaXRlbS51aW4gIT09ICcnICYmIGl0ZW0udWluICE9PSBib3QsXHJcbiAgICApXHJcbiAgICBpZiAoaW1wb3N0b3IpIHtcclxuICAgICAgY29uc3QgcGlkID0gaW1wb3N0b3IucGlkXHJcbiAgICAgIGxldCB1bmRvbmUgPSBmYWxzZVxyXG4gICAgICB0cnkge1xyXG4gICAgICAgIHVuZG9uZSA9IChhd2FpdCB3ZWJ1aS51bmxvYWQocGlkKSkub2tcclxuICAgICAgfSBjYXRjaCAoZXJyb3IpIHtcclxuICAgICAgICBsb2cud2FybihgXHU2NEE0XHU5NTAwIHBpZCAke3BpZH0gXHU3Njg0XHU2Q0U4XHU1MTY1XHU1MUZBXHU5NTE5XHVGRjFBJHsoZXJyb3IgYXMgRXJyb3IpLm1lc3NhZ2V9YClcclxuICAgICAgfVxyXG4gICAgICBpZiAodW5kb25lKSB7XHJcbiAgICAgICAgbGFzdEF0dGFjaCA9IHtcclxuICAgICAgICAgIGF0OiBEYXRlLm5vdygpLFxyXG4gICAgICAgICAgb2s6IGZhbHNlLFxyXG4gICAgICAgICAgbWVzc2FnZTogYHBpZCAke3BpZH0gXHU3NjdCXHU1RjU1XHU3Njg0XHU2NjJGICR7aW1wb3N0b3IudWlufVx1RkYwQ1x1NEUwRFx1NjYyRlx1NjczQVx1NTY2OFx1NEVCQVx1NTNGNyAke2JvdH1cdUZGMENcdTVERjJcdTY0QTRcdTk1MDBcdTYzQTVcdTUxNjVgLFxyXG4gICAgICAgIH1cclxuICAgICAgICBsYXN0SW5qZWN0ZWRQaWQgPSBudWxsXHJcbiAgICAgICAgcGVuZGluZ1ZlcmlmeSA9IG51bGxcclxuICAgICAgICBsb2cud2FybihsYXN0QXR0YWNoLm1lc3NhZ2UpXHJcbiAgICAgIH0gZWxzZSB7XHJcbiAgICAgICAgLy8gXHU2NEE0XHU0RTBEXHU2Mzg5XHU1QzMxXHU2MzA5XHU2NzJBXHU2M0E1XHU1MTY1XHU1OTA0XHU3NDA2XHVGRjBDXHU0RTBCXHU0RTAwXHU4RjZFXHU2M0E1XHU3NzQwXHU2NEE0XHVGRjFBXHU1MjJCXHU4QkE5XHU5NTE5XHU4QkVGXHU4RDI2XHU1M0Y3XHU0RTAwXHU3NkY0XHU2MzAyXHU1NzI4IGhvb2sgXHU0RTBBXHJcbiAgICAgICAgbGFzdEF0dGFjaCA9IHsgYXQ6IDAsIG9rOiBmYWxzZSwgbWVzc2FnZTogJycgfVxyXG4gICAgICAgIGxvZy53YXJuKGBwaWQgJHtwaWR9IFx1NzY3Qlx1NUY1NVx1NzY4NFx1NjYyRiAke2ltcG9zdG9yLnVpbn1cdUZGMENcdTRFMERcdTY2MkZcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjcgJHtib3R9XHVGRjBDXHU0RjQ2XHU2NEE0XHU5NTAwXHU2Q0U4XHU1MTY1XHU1OTMxXHU4RDI1XHVGRjBDXHU0RTBCXHU0RTAwXHU4RjZFXHU5MUNEXHU4QkQ1YClcclxuICAgICAgfVxyXG4gICAgICByZXR1cm5cclxuICAgIH1cclxuICAgIC8vIFx1NTNFQVx1OEJBNFx1MzAwQ1x1OEQyNlx1NTNGN1x1Nzg2RVx1OEJBNFx1NjYyRlx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1MzAwRFx1NzY4NFx1OEZEQlx1N0EwQlx1RkYxQlx1OEJBNFx1NEUwRFx1NTFGQVx1NTNGN1x1NzY4NFx1N0VERFx1NEUwRFx1NTM0N1x1N0VBN1x1NjIxMFx1NURGMlx1NjNBNVx1NTE2NVxyXG4gICAgY29uc3QgbWluZSA9IGxpc3QuZmluZCgoaXRlbSkgPT4gaXRlbS5pbmplY3RlZCAmJiBpdGVtLmNvbm5lY3RlZCAmJiBib3QgIT09ICcnICYmIGl0ZW0udWluID09PSBib3QpXHJcbiAgICAvLyBcdTYyMTFcdTRFRUNcdTZDRThcdTUxNjVcdTc2ODRcdThGREJcdTdBMEJcdThGRDhcdTU3MjhcdTMwMDFcdThGREVcdTYzQTVcdTRFNUZcdTZCNjNcdTVFMzhcdUZGMENcdTUzRUFcdTY2MkYgU25vd0x1bWEgXHU4RkQ4XHU2Q0ExXHU2MkE1XHU1MUZBXHU4RDI2XHU1M0Y3XHVGRjFBXHU0RkREXHU2MzAxXHU1Rjg1XHU2ODM4XHU1QkY5XHVGRjBDXHU2NUUyXHU0RTBEXHU1MzQ3XHU3RUE3XHU0RTVGXHU0RTBEXHU0RjVDXHU1RTlGXHJcbiAgICBjb25zdCB1bnJlc29sdmVkID1cclxuICAgICAgcGVuZGluZ1ZlcmlmeSAhPT0gbnVsbCAmJlxyXG4gICAgICBsaXN0LnNvbWUoKGl0ZW0pID0+IGl0ZW0ucGlkID09PSBwZW5kaW5nVmVyaWZ5ICYmIGl0ZW0uaW5qZWN0ZWQgJiYgaXRlbS5jb25uZWN0ZWQgJiYgaXRlbS51aW4gPT09ICcnKVxyXG4gICAgaWYgKG1pbmUpIHtcclxuICAgICAgbGFzdEluamVjdGVkUGlkID0gbWluZS5waWRcclxuICAgICAgaWYgKCFsYXN0QXR0YWNoLm9rKSB7XHJcbiAgICAgICAgbGFzdEF0dGFjaCA9IHsgYXQ6IERhdGUubm93KCksIG9rOiB0cnVlLCBtZXNzYWdlOiBgXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHVGRjA4cGlkICR7bWluZS5waWR9XHVGRjA5XHU1REYyXHU2M0E1XHU1MTY1YCB9XHJcbiAgICAgICAgbG9nLmluZm8oYFx1NTNEMVx1NzNCMFx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1NURGMlx1NjNBNVx1NTE2NVx1RkYwOHBpZCAke21pbmUucGlkfVx1RkYwOVx1RkYwQ1x1NjNBNVx1NTE2NVx1NzJCNlx1NjAwMVx1NURGMlx1NjZGNFx1NkI2M2ApXHJcbiAgICAgIH1cclxuICAgIH0gZWxzZSBpZiAobGFzdEF0dGFjaC5vayAmJiAhaW5HcmFjZSAmJiAhdW5yZXNvbHZlZCkge1xyXG4gICAgICBsYXN0QXR0YWNoID0geyBhdDogMCwgb2s6IGZhbHNlLCBtZXNzYWdlOiAnJyB9XHJcbiAgICAgIC8vIGhvb2sgXHU4RkQ4XHU1NzI4XHU3Njg0XHU0RkREXHU3NTU5XHU4RkRCXHU3QTBCXHU1M0Y3XHVGRjA4XHU2NEE0XHU5NTAwXHU2NUY2XHU3NTI4XHVGRjA5XHVGRjBDaG9vayBcdTZDQTFcdTRFODZcdTc2ODRcdTRFMjJcdTYzODlcdUZGMUJcdTY4MzhcdTVCRjlcdTYyNEJcdTY3QzRcdTUzRUFcdTU3MjggaG9vayBcdTZDQTFcdTRFODZcdTY1RjZcdTRGNUNcdTVFOUZcclxuICAgICAgY29uc3QgaG9va2VkID0gbGFzdEluamVjdGVkUGlkICE9PSBudWxsICYmIGxpc3Quc29tZSgoaXRlbSkgPT4gaXRlbS5waWQgPT09IGxhc3RJbmplY3RlZFBpZCAmJiBpdGVtLmluamVjdGVkKVxyXG4gICAgICBpZiAoIWhvb2tlZCkgbGFzdEluamVjdGVkUGlkID0gbnVsbFxyXG4gICAgICBpZiAocGVuZGluZ1ZlcmlmeSAhPT0gbnVsbCAmJiAhbGlzdC5zb21lKChpdGVtKSA9PiBpdGVtLnBpZCA9PT0gcGVuZGluZ1ZlcmlmeSAmJiBpdGVtLmluamVjdGVkKSkge1xyXG4gICAgICAgIHBlbmRpbmdWZXJpZnkgPSBudWxsXHJcbiAgICAgIH1cclxuICAgICAgbG9nLmluZm8oJ1x1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1NzY4NFx1NjNBNVx1NTE2NVx1NURGMlx1NTkzMVx1NjU0OFx1RkYwOFx1OEZEQlx1N0EwQlx1NEUwRFx1NTcyOFx1NjIxNiBob29rIFx1ODhBQlx1NjRBNFx1OTUwMFx1RkYwOVx1RkYwQ1x1NjNBNVx1NTE2NVx1NzJCNlx1NjAwMVx1NURGMlx1NjZGNFx1NkI2M1x1NEUzQVx1NjcyQVx1NjNBNVx1NTE2NScpXHJcbiAgICB9XHJcbiAgfVxyXG5cclxuICByZXR1cm4ge1xyXG4gICAgYXN5bmMgcnVubmluZygpOiBQcm9taXNlPGJvb2xlYW4+IHtcclxuICAgICAgcmV0dXJuIGFsaXZlKCkgfHwgKGF3YWl0IHdlYnVpLnJ1bm5pbmcoKSkgfHwgKGF3YWl0IHByb2JlTGlzdGVuaW5nKCkpXHJcbiAgICB9LFxyXG4gICAgaXNTdGFydGluZygpOiBib29sZWFuIHtcclxuICAgICAgcmV0dXJuIHBlbmRpbmcgIT09IG51bGxcclxuICAgIH0sXHJcbiAgICBzdGFydDogc3RhcnRPbmNlLFxyXG4gICAgcHJvY2Vzc2VzKCk6IFByb21pc2U8U25vd0x1bWFQcm9jZXNzW10+IHtcclxuICAgICAgcmV0dXJuIHdlYnVpLnByb2Nlc3NlcygpLnRoZW4oKGxpc3QpID0+IHtcclxuICAgICAgICByZW1lbWJlckJvdE5pY2tuYW1lKGxpc3QpXHJcbiAgICAgICAgcmV0dXJuIGxpc3RcclxuICAgICAgfSlcclxuICAgIH0sXHJcbiAgICByZWZyZXNoUHJvY2VzcyhwaWQ6IG51bWJlcik6IFByb21pc2U8U25vd0x1bWFQcm9jZXNzIHwgbnVsbD4ge1xyXG4gICAgICByZXR1cm4gd2VidWkucmVmcmVzaFByb2Nlc3MocGlkKS50aGVuKChwcm9jKSA9PiB7XHJcbiAgICAgICAgaWYgKHByb2MpIHJlbWVtYmVyQm90Tmlja25hbWUoW3Byb2NdKVxyXG4gICAgICAgIHJldHVybiBwcm9jXHJcbiAgICAgIH0pXHJcbiAgICB9LFxyXG4gICAgYXN5bmMgYXR0YWNoQm90KHBpZD86IG51bWJlcik6IFByb21pc2U8QXR0YWNoUmVzdWx0PiB7XHJcbiAgICAgIGNvbnN0IGJvdCA9IGJvdFFRKClcclxuICAgICAgaWYgKCFib3QpIHJldHVybiByZWNvcmQoZmFsc2UsICdcdThGRDhcdTZDQTFcdTU4NkJcdTY3M0FcdTU2NjhcdTRFQkEgUVEgXHU1M0Y3JylcclxuICAgICAgLy8gXHU4QkZCXHU4RkRCXHU3QTBCXHU1MjE3XHU4ODY4XHU1RkM1XHU5ODdCXHU5NzYwXHU2M0E3XHU1MjM2XHU1M0YwXHVGRjFBXHU1QjgzXHU2Q0ExXHU1NzI4XHU4REQxXHU2NUY2XHU1MTQ4XHU3RUQ5XHU1MUZBXHU2NjBFXHU3ODZFXHU1MzlGXHU1NkUwXHVGRjBDXHU1MjJCXHU2MjhBIGZldGNoIFx1NzY4NFx1NUU5NVx1NUM0Mlx1NjJBNVx1OTUxOVx1NzZGNFx1NjNBNVx1NzUyOVx1N0VEOVx1NEUzQlx1NEVCQVxyXG4gICAgICBpZiAoIShhd2FpdCB3ZWJ1aS5ydW5uaW5nKCkpKSB7XHJcbiAgICAgICAgcmV0dXJuIHJlY29yZChcclxuICAgICAgICAgIGZhbHNlLFxyXG4gICAgICAgICAgcGVuZGluZyA/ICdTbm93THVtYSBcdTZCNjNcdTU3MjhcdTU0MkZcdTUyQThcdUZGMUFcdTdCNDlcdTYzQTdcdTUyMzZcdTUzRjBcdThENzdcdTY3NjVcdTUxOERcdTYzQTVcdTUxNjUnIDogJ1Nub3dMdW1hIFx1NjcyQVx1NTQyRlx1NTJBOFx1RkYxQVx1NTE0OFx1NTQyRlx1NTJBOCBTbm93THVtYSBcdTUxOERcdTYzQTVcdTUxNjUnLFxyXG4gICAgICAgIClcclxuICAgICAgfVxyXG4gICAgICBsZXQgbGlzdDogU25vd0x1bWFQcm9jZXNzW11cclxuICAgICAgdHJ5IHtcclxuICAgICAgICBsaXN0ID0gYXdhaXQgd2VidWkucHJvY2Vzc2VzKClcclxuICAgICAgfSBjYXRjaCAoZXJyb3IpIHtcclxuICAgICAgICByZXR1cm4gcmVjb3JkKGZhbHNlLCBgXHU4QkZCXHU0RTBEXHU1MjMwIFFRIFx1OEZEQlx1N0EwQlx1NTIxN1x1ODg2OFx1RkYxQSR7ZGVzY3JpYmVQcm9jZXNzTGlzdEVycm9yKGVycm9yKX1gKVxyXG4gICAgICB9XHJcbiAgICAgIC8vIFNub3dMdW1hIFx1NzY4NFx1OEQyNlx1NTNGN1x1N0YxM1x1NUI1OFx1NTNFQVx1NTcyOFx1NUI4M1x1ODFFQVx1NURGMVx1ODlDOVx1NUY5N1x1MzAwQ1x1ODEwRlx1MzAwRFx1NjVGNlx1NjI0RFx1NTIzN1x1NjVCMFx1RkYxQVFRIFx1OTAwMFx1NTFGQVx1NTE4RFx1NzY3Qlx1NUY1NVx1NTQwRVx1NTNFRlx1ODBGRFx1NEUwMFx1NzZGNFx1N0VEOVx1NjVFN1x1NzY4NCBudWxsXHUzMDAyXHJcbiAgICAgIC8vIFx1NkNBMVx1OEJBNFx1NTFGQVx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1MzAwMVx1NTNDOFx1NjcwOVx1OEJBNFx1NEUwRFx1NTFGQVx1NTNGN1x1NzY4NFx1OEZEQlx1N0EwQlx1NjVGNlx1RkYwQ1x1NTE0OFx1OEJBOVx1NjNBN1x1NTIzNlx1NTNGMFx1OTAxMFx1NEUyQVx1OTFDRFx1NjVCMFx1NjNBMlx1NkQ0Qlx1RkYwQ1x1NTE4RFx1NjMxMVx1MzAwMlxyXG4gICAgICBpZiAoIWxpc3Quc29tZSgoaXRlbSkgPT4gaXRlbS51aW4gPT09IGJvdCkgJiYgbGlzdC5zb21lKChpdGVtKSA9PiAhaXRlbS51aW4pKSB7XHJcbiAgICAgICAgbGlzdCA9IGF3YWl0IFByb21pc2UuYWxsKFxyXG4gICAgICAgICAgbGlzdC5tYXAoYXN5bmMgKGl0ZW0pID0+IHtcclxuICAgICAgICAgICAgaWYgKGl0ZW0udWluKSByZXR1cm4gaXRlbVxyXG4gICAgICAgICAgICB0cnkge1xyXG4gICAgICAgICAgICAgIHJldHVybiAoYXdhaXQgd2VidWkucmVmcmVzaFByb2Nlc3MoaXRlbS5waWQpKSA/PyBpdGVtXHJcbiAgICAgICAgICAgIH0gY2F0Y2gge1xyXG4gICAgICAgICAgICAgIHJldHVybiBpdGVtXHJcbiAgICAgICAgICAgIH1cclxuICAgICAgICAgIH0pLFxyXG4gICAgICAgIClcclxuICAgICAgfVxyXG4gICAgICBsZXQgcHJvYzogU25vd0x1bWFQcm9jZXNzIHwgbnVsbCA9IG51bGxcclxuICAgICAgbGV0IHJlYXNvbiA9ICcnXHJcbiAgICAgIGlmICh0eXBlb2YgcGlkID09PSAnbnVtYmVyJyAmJiBwaWQgPiAwKSB7XHJcbiAgICAgICAgLy8gXHU1NDExXHU1QkZDXHU5MDEwXHU4ODRDXHU2M0E1XHU1MTY1XHVGRjFBXHU1M0VBXHU4QkE0XHU3NTI4XHU2MjM3XHU3MEI5XHU3Njg0XHU5MEEzXHU0RTAwXHU0RTJBXHU4RkRCXHU3QTBCXHVGRjBDXHU0RTBEXHU1MThEXHU2MzA5XHU1M0Y3XHU5MUNEXHU2NUIwXHU2MzExXHJcbiAgICAgICAgY29uc3QgZm91bmQgPSBsaXN0LmZpbmQoKGl0ZW0pID0+IGl0ZW0ucGlkID09PSBwaWQpXHJcbiAgICAgICAgaWYgKCFmb3VuZCkgcmV0dXJuIHJlY29yZChmYWxzZSwgYFx1OEZEQlx1N0EwQiAke3BpZH0gXHU1REYyXHU3RUNGXHU0RTBEXHU1NzI4XHU0RTg2XHVGRjBDXHU1MjM3XHU2NUIwXHU1MjE3XHU4ODY4XHU1MThEXHU4QkQ1YClcclxuICAgICAgICBpZiAoIWZvdW5kLnVpbikgcmV0dXJuIHJlY29yZChmYWxzZSwgJ1x1OEZEOVx1NEUyQVx1OEZEQlx1N0EwQlx1OEJBNFx1NEUwRFx1NTFGQVx1NzY3Qlx1NUY1NVx1NzY4NFx1NTNGN1x1RkYxQlx1NTE0OFx1NzY3Qlx1NUY1NVx1NTJBOVx1NzQwNlx1NTNGN1x1RkYwQ1x1N0I0OSBTbm93THVtYSBcdThCQzZcdTUyMkJcdTU0MEVcdTUxOERcdThCRDUnKVxyXG4gICAgICAgIGlmIChmb3VuZC51aW4gIT09IGJvdCkgcmV0dXJuIHJlY29yZChmYWxzZSwgYFx1OEZEOVx1NEUyQVx1OEZEQlx1N0EwQlx1NzY3Qlx1NUY1NVx1NzY4NFx1NjYyRiAke2ZvdW5kLnVpbn1cdUZGMENcdTRFMERcdTY2MkZcdTUyQTlcdTc0MDZcdTUzRjcgJHtib3R9YClcclxuICAgICAgICBwcm9jID0gZm91bmRcclxuICAgICAgfSBlbHNlIHtcclxuICAgICAgICBjb25zdCBwaWNrID0gcGlja0JvdFByb2Nlc3MobGlzdCwgYm90KVxyXG4gICAgICAgIHByb2MgPSBwaWNrLnByb2NcclxuICAgICAgICByZWFzb24gPSBwaWNrLnJlYXNvblxyXG4gICAgICB9XHJcbiAgICAgIGlmICghcHJvYykgcmV0dXJuIHJlY29yZChmYWxzZSwgcmVhc29uKVxyXG4gICAgICByZW1lbWJlckJvdE5pY2tuYW1lKFtwcm9jXSlcclxuICAgICAgLy8gXHU1NDBDXHU0RTAwXHU2NUY2XHU5NUY0XHU1M0VBXHU0RkREXHU3NTU5XHU0RTAwXHU0RTJBXHU2M0E1XHU1MTY1XHVGRjFBXHU2M0E1XHU1MTY1XHU1MjREXHU1MTQ4XHU2NEE0XHU5NTAwXHU5NjY0XHU3NkVFXHU2ODA3XHU4RkRCXHU3QTBCXHU1OTE2XHU2MjQwXHU2NzA5XHU1REYyXHU2M0E1XHU1MTY1XHU3Njg0XHU4RkRCXHU3QTBCXHJcbiAgICAgIGNvbnN0IHN0YWxlID0gbmV3IFNldDxudW1iZXI+KClcclxuICAgICAgZm9yIChjb25zdCBpdGVtIG9mIGxpc3QpIHtcclxuICAgICAgICBpZiAoKGl0ZW0uaW5qZWN0ZWQgfHwgaXRlbS5jb25uZWN0ZWQpICYmIGl0ZW0ucGlkICE9PSBwcm9jLnBpZCkgc3RhbGUuYWRkKGl0ZW0ucGlkKVxyXG4gICAgICB9XHJcbiAgICAgIGZvciAoY29uc3Qgb2xkUGlkIG9mIHN0YWxlKSB7XHJcbiAgICAgICAgdHJ5IHtcclxuICAgICAgICAgIGNvbnN0IHVuZG9uZSA9IGF3YWl0IHdlYnVpLnVubG9hZChvbGRQaWQpXHJcbiAgICAgICAgICBpZiAoIXVuZG9uZS5vaykge1xyXG4gICAgICAgICAgICByZXR1cm4gcmVjb3JkKFxyXG4gICAgICAgICAgICAgIGZhbHNlLFxyXG4gICAgICAgICAgICAgIGBcdTUyMDdcdTYzNjJcdTUyQTlcdTc0MDZcdTUzRjdcdTU5MzFcdThEMjVcdUZGMUFcdTY0QTRcdTk1MDAgcGlkICR7b2xkUGlkfSBcdTc2ODRcdTYzQTVcdTUxNjVcdTZDQTFcdTYyMTBcdTUyOUZcdUZGMDgke3VuZG9uZS5tZXNzYWdlfVx1RkYwOVx1RkYwQ1x1NjcyQ1x1NkIyMVx1NkNBMVx1NjcwOVx1NjNBNVx1NTE2NVx1NjVCMFx1NTNGN2AsXHJcbiAgICAgICAgICAgIClcclxuICAgICAgICAgIH1cclxuICAgICAgICAgIGlmIChwZW5kaW5nVmVyaWZ5ID09PSBvbGRQaWQpIHBlbmRpbmdWZXJpZnkgPSBudWxsXHJcbiAgICAgICAgICBpZiAobGFzdEluamVjdGVkUGlkID09PSBvbGRQaWQpIGxhc3RJbmplY3RlZFBpZCA9IG51bGxcclxuICAgICAgICAgIGxvZy5pbmZvKGBcdTUyMDdcdTYzNjJcdTUyQTlcdTc0MDZcdTUzRjdcdUZGMUFcdTVERjJcdTY0QTRcdTk1MDAgcGlkICR7b2xkUGlkfSBcdTc2ODRcdTYzQTVcdTUxNjVgKVxyXG4gICAgICAgIH0gY2F0Y2ggKGVycm9yKSB7XHJcbiAgICAgICAgICByZXR1cm4gcmVjb3JkKFxyXG4gICAgICAgICAgICBmYWxzZSxcclxuICAgICAgICAgICAgYFx1NTIwN1x1NjM2Mlx1NTJBOVx1NzQwNlx1NTNGN1x1NTkzMVx1OEQyNVx1RkYxQVx1NjRBNFx1OTUwMCBwaWQgJHtvbGRQaWR9IFx1NzY4NFx1NjNBNVx1NTE2NVx1NTFGQVx1OTUxOVx1RkYwOCR7KGVycm9yIGFzIEVycm9yKS5tZXNzYWdlfVx1RkYwOVx1RkYwQ1x1NjcyQ1x1NkIyMVx1NkNBMVx1NjcwOVx1NjNBNVx1NTE2NVx1NjVCMFx1NTNGN2AsXHJcbiAgICAgICAgICApXHJcbiAgICAgICAgfVxyXG4gICAgICB9XHJcbiAgICAgIGlmIChwcm9jLmluamVjdGVkICYmIHByb2MuY29ubmVjdGVkKSB7XHJcbiAgICAgICAgbGFzdEluamVjdGVkUGlkID0gcHJvYy5waWRcclxuICAgICAgICBsYXN0QXR0YWNoID0geyBhdDogRGF0ZS5ub3coKSwgb2s6IHRydWUsIG1lc3NhZ2U6IGBcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdUZGMDhwaWQgJHtwcm9jLnBpZH1cdUZGMDlcdTVERjJcdTYzQTVcdTUxNjVgIH1cclxuICAgICAgICByZXR1cm4gbGFzdEF0dGFjaFxyXG4gICAgICB9XHJcbiAgICAgIHRyeSB7XHJcbiAgICAgICAgY29uc3QgcmVzdWx0ID0gYXdhaXQgd2VidWkubG9hZChwcm9jLnBpZClcclxuICAgICAgICBpZiAocmVzdWx0Lm9rKSBsYXN0SW5qZWN0ZWRQaWQgPSBwcm9jLnBpZFxyXG4gICAgICAgIHJldHVybiByZWNvcmQocmVzdWx0Lm9rLCByZXN1bHQub2sgPyBgXHU1REYyXHU2M0E1XHU1MTY1IFFRIFx1OEZEQlx1N0EwQlx1RkYwOHBpZCAke3Byb2MucGlkfVx1RkYwOWAgOiBgXHU2M0E1XHU1MTY1XHU1OTMxXHU4RDI1XHVGRjFBJHtyZXN1bHQubWVzc2FnZX1gKVxyXG4gICAgICB9IGNhdGNoIChlcnJvcikge1xyXG4gICAgICAgIHJldHVybiByZWNvcmQoZmFsc2UsIGBcdTYzQTVcdTUxNjVcdTU5MzFcdThEMjVcdUZGMUEkeyhlcnJvciBhcyBFcnJvcikubWVzc2FnZX1gKVxyXG4gICAgICB9XHJcbiAgICB9LFxyXG4gICAgYXN5bmMgdW5sb2FkTGFzdChwaWQ/OiBudW1iZXIpOiBQcm9taXNlPFNub3dMdW1hUmVzdWx0PiB7XHJcbiAgICAgIGxldCB0YXJnZXQgPSB0eXBlb2YgcGlkID09PSAnbnVtYmVyJyAmJiBwaWQgPiAwID8gcGlkIDogbGFzdEluamVjdGVkUGlkXHJcbiAgICAgIGlmICghdGFyZ2V0KSB7XHJcbiAgICAgICAgLy8gXHU2Q0ExXHU2NzA5XHU2NzJDXHU2QjIxXHU4QkIwXHU1RjU1XHVGRjA4XHU2QkQ0XHU1OTgyXHU2NjJGXHU0RTBBXHU2QjIxXHU0RjFBXHU4QkREXHU2M0E1XHU1MTY1XHU3Njg0XHVGRjA5XHVGRjFBXHU2MzA5XHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU2MjdFXHU5MEEzXHU0RTJBXHU1REYyXHU2M0E1XHU1MTY1XHU3Njg0XHU4RkRCXHU3QTBCXHJcbiAgICAgICAgdHJ5IHtcclxuICAgICAgICAgIGNvbnN0IGxpc3QgPSBhd2FpdCB3ZWJ1aS5wcm9jZXNzZXMoKVxyXG4gICAgICAgICAgY29uc3QgYm90ID0gYm90UVEoKVxyXG4gICAgICAgICAgY29uc3QgZm91bmQgPSBsaXN0LmZpbmQoKGl0ZW0pID0+IGl0ZW0udWluID09PSBib3QgJiYgKGl0ZW0uaW5qZWN0ZWQgfHwgaXRlbS5jb25uZWN0ZWQpKVxyXG4gICAgICAgICAgdGFyZ2V0ID0gZm91bmQ/LnBpZCA/PyAwXHJcbiAgICAgICAgfSBjYXRjaCAoZXJyb3IpIHtcclxuICAgICAgICAgIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogYFx1OEJGQlx1NEUwRFx1NTIzMCBRUSBcdThGREJcdTdBMEJcdTUyMTdcdTg4NjhcdUZGMUEke2Rlc2NyaWJlUHJvY2Vzc0xpc3RFcnJvcihlcnJvcil9YCB9XHJcbiAgICAgICAgfVxyXG4gICAgICB9XHJcbiAgICAgIGlmICghdGFyZ2V0KSByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6ICdcdTZDQTFcdTY3MDlcdTUzRUZcdTY0QTRcdTk1MDBcdTc2ODRcdTYzQTVcdTUxNjVcdUZGMUFcdTUxNDhcdTU3MjhcdTdCMkMgMyBcdTZCNjVcdTYzQTVcdTUxNjVcdTUyQTlcdTc0MDZcdTUzRjcnIH1cclxuICAgICAgdHJ5IHtcclxuICAgICAgICBjb25zdCByZXN1bHQgPSBhd2FpdCB3ZWJ1aS51bmxvYWQodGFyZ2V0KVxyXG4gICAgICAgIGlmIChyZXN1bHQub2spIHtcclxuICAgICAgICAgIHBlbmRpbmdWZXJpZnkgPSBudWxsXHJcbiAgICAgICAgICBpZiAobGFzdEluamVjdGVkUGlkID09PSB0YXJnZXQpIGxhc3RJbmplY3RlZFBpZCA9IG51bGxcclxuICAgICAgICAgIGxhc3RBdHRhY2ggPSB7IGF0OiBEYXRlLm5vdygpLCBvazogZmFsc2UsIG1lc3NhZ2U6IGBcdTVERjJcdTY0QTRcdTk1MDAgcGlkICR7dGFyZ2V0fSBcdTc2ODRcdTYzQTVcdTUxNjVgIH1cclxuICAgICAgICAgIGxvZy5pbmZvKGxhc3RBdHRhY2gubWVzc2FnZSlcclxuICAgICAgICB9IGVsc2Uge1xyXG4gICAgICAgICAgbG9nLndhcm4oYFx1NjRBNFx1OTUwMCBwaWQgJHt0YXJnZXR9IFx1NzY4NFx1NjNBNVx1NTE2NVx1NTkzMVx1OEQyNVx1RkYxQSR7cmVzdWx0Lm1lc3NhZ2UgfHwgJ1x1NjRBNFx1OTUwMFx1NTkzMVx1OEQyNSd9YClcclxuICAgICAgICB9XHJcbiAgICAgICAgcmV0dXJuIHJlc3VsdFxyXG4gICAgICB9IGNhdGNoIChlcnJvcikge1xyXG4gICAgICAgIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogYFx1NjRBNFx1OTUwMFx1NjNBNVx1NTE2NVx1NTkzMVx1OEQyNVx1RkYxQSR7KGVycm9yIGFzIEVycm9yKS5tZXNzYWdlfWAgfVxyXG4gICAgICB9XHJcbiAgICB9LFxyXG4gICAgcmVjb25jaWxlQXR0YWNoLFxyXG4gICAgYXN5bmMgY29uZmlybUxvZ2luKHVpbjogc3RyaW5nKTogUHJvbWlzZTxib29sZWFuPiB7XHJcbiAgICAgIGNvbnN0IGJvdCA9IGJvdFFRKClcclxuICAgICAgY29uc3QgcGVuZCA9IHBlbmRpbmdWZXJpZnlcclxuICAgICAgaWYgKFN0cmluZyh1aW4pID09PSBib3QpIHtcclxuICAgICAgICBpZiAocGVuZCAhPT0gbnVsbCkge1xyXG4gICAgICAgICAgcGVuZGluZ1ZlcmlmeSA9IG51bGxcclxuICAgICAgICAgIGxhc3RBdHRhY2ggPSB7IGF0OiBEYXRlLm5vdygpLCBvazogdHJ1ZSwgbWVzc2FnZTogYFx1NURGMlx1NjgzOFx1NUJGOVx1RkYxQXBpZCAke3BlbmR9IFx1NzY3Qlx1NUY1NVx1NzY4NFx1NUMzMVx1NjYyRlx1NjczQVx1NTY2OFx1NEVCQVx1NTNGNyAke2JvdH1gIH1cclxuICAgICAgICAgIGxvZy5pbmZvKGxhc3RBdHRhY2gubWVzc2FnZSlcclxuICAgICAgICB9XHJcbiAgICAgICAgcmV0dXJuIHRydWVcclxuICAgICAgfVxyXG4gICAgICBwZW5kaW5nVmVyaWZ5ID0gbnVsbFxyXG4gICAgICBsZXQgdW5kb25lID0gZmFsc2VcclxuICAgICAgaWYgKHBlbmQgIT09IG51bGwpIHtcclxuICAgICAgICBpZiAobGFzdEluamVjdGVkUGlkID09PSBwZW5kKSBsYXN0SW5qZWN0ZWRQaWQgPSBudWxsXHJcbiAgICAgICAgdHJ5IHtcclxuICAgICAgICAgIHVuZG9uZSA9IChhd2FpdCB3ZWJ1aS51bmxvYWQocGVuZCkpLm9rXHJcbiAgICAgICAgfSBjYXRjaCAoZXJyb3IpIHtcclxuICAgICAgICAgIGxvZy53YXJuKCdcdTY0QTRcdTk1MDBcdTYzQTVcdTUxNjVcdTU5MzFcdThEMjVcdUZGMUEnLCAoZXJyb3IgYXMgRXJyb3IpLm1lc3NhZ2UpXHJcbiAgICAgICAgfVxyXG4gICAgICB9XHJcbiAgICAgIGNvbnN0IHRhaWwgPSBwZW5kID09PSBudWxsID8gJycgOiB1bmRvbmUgPyAnXHVGRjBDXHU1RTc2XHU2NEE0XHU5NTAwXHU0RTg2XHU2M0E1XHU1MTY1JyA6IGBcdUZGMUJwaWQgJHtwZW5kfSBcdTc2ODRcdTYzQTVcdTUxNjVcdTY0QTRcdTRFMERcdTYzODlcdUZGMENcdTkxQ0RcdTU0MkZcdTkwQTNcdTRFMkEgUVEgXHU1QzMxXHU2Q0ExXHU0RTg2YFxyXG4gICAgICByZXR1cm4gcmVjb3JkKGZhbHNlLCBgXHU4RkRFXHU0RTBBXHU3Njg0XHU2NjJGICR7dWluIHx8ICdcdTY3MkFcdTc3RTVcdTUzRjcnfVx1RkYwQ1x1NEUwRFx1NjYyRlx1NjczQVx1NTY2OFx1NEVCQVx1NTNGNyAke2JvdH1cdUZGMENcdTVERjJcdTY1QURcdTVGMDBcdTRFMERcdTc1Mjgke3RhaWx9YCkub2tcclxuICAgIH0sXHJcbiAgICBsb2dpblN0YXRlKCk6IHsgb2s6IGJvb2xlYW47IG1lc3NhZ2U6IHN0cmluZzsgY29kZTogc3RyaW5nIH0ge1xyXG4gICAgICByZXR1cm4gd2VidWkubG9naW5TdGF0ZSgpXHJcbiAgICB9LFxyXG4gICAgcGFzc3dvcmQoKTogc3RyaW5nIHtcclxuICAgICAgcmV0dXJuIG9wdGlvbnMucGFzc3dvcmQoKVxyXG4gICAgfSxcclxuICAgIGFzeW5jIHJlc2V0UGFzc3dvcmQoKTogUHJvbWlzZTxTbm93THVtYVJlc3VsdD4ge1xyXG4gICAgICBjb25zdCBpbnN0ID0gZGV0ZWN0SW5zdGFsbChkaXIoKSlcclxuICAgICAgaWYgKCFpbnN0Lmluc3RhbGxlZCkgcmV0dXJuIHsgb2s6IGZhbHNlLCBtZXNzYWdlOiBpbnN0LnJlYXNvbiB9XHJcbiAgICAgIGlmIChjaGlsZCkge1xyXG4gICAgICAgIHRyeSB7XHJcbiAgICAgICAgICBjaGlsZC5raWxsKClcclxuICAgICAgICB9IGNhdGNoIHtcclxuICAgICAgICAgIC8vIFx1NURGMlx1N0VDRlx1OTAwMFx1NEU4NlxyXG4gICAgICAgIH1cclxuICAgICAgfSBlbHNlIGlmIChhd2FpdCB3ZWJ1aS5ydW5uaW5nKCkpIHtcclxuICAgICAgICAvLyBcdTRFMERcdTY2MkZcdTYzRDJcdTRFRjZcdTU0MkZcdTUyQThcdTc2ODRcdUZGMUFcdTc4NkVcdThCQTRcdTUzNjBcdTc3NDBcdTYzQTdcdTUyMzZcdTUzRjBcdTdBRUZcdTUzRTNcdTc2ODRcdTVDMzFcdTY2MkZcdTkxNERcdTdGNkVcdTc2RUVcdTVGNTVcdTkxQ0NcdTkwQTNcdTRFRkRcdUZGMENcdTYyNERcdTY1NjJcdTUwNUNcdTVCODNcclxuICAgICAgICBjb25zdCBwaWQgPSBhd2FpdCBmaW5kUnVubmluZ1BpZCgpXHJcbiAgICAgICAgaWYgKCFwaWQpIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogJ1x1NjcwOVx1NEUwMFx1NEUyQSBTbm93THVtYSBcdTU3MjhcdThGRDBcdTg4NENcdUZGMENcdTRGNDZcdTRFMERcdTY2MkZcdTkxNERcdTdGNkVcdTc2RUVcdTVGNTVcdTkxQ0NcdTkwQTNcdTRFRkRcdUZGMENcdTZDQTFcdTZDRDVcdTY2RkZcdTRGNjBcdTkxQ0RcdTdGNkUnIH1cclxuICAgICAgICB0cnkge1xyXG4gICAgICAgICAgcHJvY2Vzcy5raWxsKHBpZClcclxuICAgICAgICB9IGNhdGNoIChlcnJvcikge1xyXG4gICAgICAgICAgcmV0dXJuIHsgb2s6IGZhbHNlLCBtZXNzYWdlOiBgXHU1MDVDXHU0RTBEXHU2Mzg5XHU2QjYzXHU1NzI4XHU4RkQwXHU4ODRDXHU3Njg0IFNub3dMdW1hXHVGRjFBJHsoZXJyb3IgYXMgRXJyb3IpLm1lc3NhZ2V9YCB9XHJcbiAgICAgICAgfVxyXG4gICAgICB9XHJcbiAgICAgIGZvciAobGV0IGkgPSAwOyBpIDwgMjAgJiYgKGF3YWl0IHdlYnVpLnJ1bm5pbmcoKSk7IGkgKz0gMSkgYXdhaXQgc2xlZXAoNTAwKVxyXG4gICAgICB0cnkge1xyXG4gICAgICAgIHVubGlua1N5bmMoam9pbihpbnN0LmRpciwgJ2NvbmZpZycsICd3ZWJ1aS5qc29uJykpXHJcbiAgICAgIH0gY2F0Y2gge1xyXG4gICAgICAgIC8vIFx1NjcyQ1x1Njc2NVx1NUMzMVx1NkNBMVx1NjcwOVxyXG4gICAgICB9XHJcbiAgICAgIHdlYnVpLnJlc2V0VG9rZW4oKVxyXG4gICAgICBvcHRpb25zLnNhdmVQYXNzd29yZChnZW5lcmF0ZVBhc3N3b3JkKCksIHRydWUpXHJcbiAgICAgIHJldHVybiBzdGFydE9uY2UoKVxyXG4gICAgfSxcclxuICAgIHJlc2V0KCk6IHZvaWQge1xyXG4gICAgICBsYXN0QXR0YWNoID0geyBhdDogMCwgb2s6IGZhbHNlLCBtZXNzYWdlOiAnJyB9XHJcbiAgICAgIHBlbmRpbmdWZXJpZnkgPSBudWxsXHJcbiAgICAgIGxhc3RJbmplY3RlZFBpZCA9IG51bGxcclxuICAgICAgYm90Tmlja25hbWUgPSAnJ1xyXG4gICAgICBib3ROaWNrbmFtZUZvciA9ICcnXHJcbiAgICAgIGxhc3RSZWNvbmNpbGVBdCA9IDBcclxuICAgICAgd2VidWkucmVzZXRUb2tlbigpXHJcbiAgICAgIGxvZy5pbmZvKCdcdTVERjJcdTZFMDVcdTdBN0EgU25vd0x1bWEgXHU0RjFBXHU4QkREXHU3RjEzXHU1QjU4JylcclxuICAgIH0sXHJcbiAgICBkaXNwb3NlKCk6IHZvaWQge1xyXG4gICAgICBjb25zdCBwcm9jID0gY2hpbGRcclxuICAgICAgY2hpbGQgPSBudWxsXHJcbiAgICAgIGlmICghcHJvYyB8fCBwcm9jLmV4aXRDb2RlICE9PSBudWxsKSByZXR1cm5cclxuICAgICAgdHJ5IHtcclxuICAgICAgICBwcm9jLmtpbGwoKVxyXG4gICAgICAgIGxvZy5pbmZvKCdcdTYzRDJcdTRFRjZcdTY1MzZcdTVDM0VcdUZGMUFcdTVERjJcdTUwNUNcdTYzODlcdTgxRUFcdTVERjFcdTU0MkZcdTUyQThcdTc2ODQgU25vd0x1bWEnKVxyXG4gICAgICB9IGNhdGNoIHtcclxuICAgICAgICAvLyBcdThGREJcdTdBMEJcdTVERjJcdTdFQ0ZcdTgxRUFcdTVERjFcdTkwMDBcdTUxRkFcdTRFODZcclxuICAgICAgfVxyXG4gICAgfSxcclxuICAgIGdldCBvd25zUHJvY2VzcygpOiBib29sZWFuIHtcclxuICAgICAgcmV0dXJuIEJvb2xlYW4oY2hpbGQpXHJcbiAgICB9LFxyXG4gICAgZ2V0IGxhc3RBdHRhY2goKTogQXR0YWNoUmVzdWx0IHtcclxuICAgICAgcmV0dXJuIGxhc3RBdHRhY2hcclxuICAgIH0sXHJcbiAgICBnZXQgYm90Tmlja25hbWUoKTogc3RyaW5nIHtcclxuICAgICAgcmV0dXJuIGJvdE5pY2tuYW1lXHJcbiAgICB9LFxyXG4gICAgZ2V0IHdlYnVpVXJsKCk6IHN0cmluZyB7XHJcbiAgICAgIHJldHVybiBgJHt3ZWJ1aS5iYXNlKCl9L2BcclxuICAgIH0sXHJcbiAgfVxyXG59XHJcbiIsICIvLyBMdW1hIFx1MDBCNyBTbm93THVtYSBcdTYzQTdcdTUyMzZcdTUzRjBcdUZGMDhXZWJVSVx1RkYwOVx1NUJBMlx1NjIzN1x1N0FFRlx1RkYxQVx1NzY3Qlx1NUY1NVx1NjM2MiB0b2tlblx1MzAwMVx1OEJGQiBRUSBcdThGREJcdTdBMEJcdTUyMTdcdTg4NjhcdTMwMDFcdTZDRThcdTUxNjUgLyBcdTY0QTRcdTk1MDBcdTZDRThcdTUxNjVcdTMwMDJcclxuLy9cclxuLy8gXHU1M0VBXHU1NzI4IDEyNy4wLjAuMTo8d2VidWlQb3J0PiBcdTRFMEFcdTU0OENcdTY3MkNcdTY3M0FcdTc2ODQgU25vd0x1bWEgXHU4QkY0XHU4QkREXHVGRjBDXHU0RTBEXHU3OEIwXHU1QjgzXHU3Njg0XHU3NTI4XHU2MjM3XHU1MzRGXHU4QkFFXHVGRjA4XHU1NDBDXHU2MTBGXHU0RTBFXHU1NDI2XHU3NTMxXHU0RTNCXHU0RUJBXHU1MUIzXHU1QjlBXHVGRjA5XHUzMDAyXHJcbi8vIFx1NUJDNlx1NzgwMVx1NzUzMVx1NjNEMlx1NEVGNlx1NzUxRlx1NjIxMFx1NUU3Nlx1NEZERFx1NUI1OFx1RkYwOFx1N0IyQ1x1NEUwMFx1NkIyMVx1NTQyRlx1NTJBOCBTbm93THVtYSBcdTY1RjZcdTkwMUFcdThGQzcgU05PV0xVTUFfV0VCVUlfQk9PVFNUUkFQX1BBU1NXT1JEIFx1NEVBNFx1N0VEOVx1NUI4M1x1RkYwOVx1RkYwQ1xyXG4vLyBcdTYyNDBcdTRFRTVcdThGRDlcdTkxQ0NcdTUzRUFcdTdCQTFcdTMwMENcdTYyRkZcdTVCQzZcdTc4MDFcdTYzNjIgdG9rZW5cdTMwMERcdUZGMEN0b2tlbiBcdThGQzdcdTY3MUZcdTYyMTZcdTVCQzZcdTc4MDFcdTUzRDhcdTRFODZcdTVDMzFcdTkxQ0RcdTY1QjBcdTc2N0JcdTVGNTVcdTMwMDJcclxuXHJcbmltcG9ydCB7IHJlZ2lzdGVyU2VjcmV0IH0gZnJvbSAnLi4vLi4vY29yZS9yZWRhY3QuanMnXHJcblxyXG4vKiogXHU2M0E3XHU1MjM2XHU1M0YwXHU5MUNDXHU0RTAwXHU0RTJBIFFRIFx1OEZEQlx1N0EwQlx1NzY4NFx1NzJCNlx1NjAwMVx1RkYwOFx1NUI1N1x1NkJCNVx1ODhDMVx1NTI2QVx1ODFFQSAvYXBpL3Byb2Nlc3Nlc1x1RkYwOVx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIFNub3dMdW1hUHJvY2VzcyB7XHJcbiAgLyoqIFx1OEZEQlx1N0EwQlx1NTNGN1x1MzAwMiAqL1xyXG4gIHBpZDogbnVtYmVyXHJcbiAgLyoqIFx1OEZEQlx1N0EwQlx1NTQwRFx1RkYwOFx1NEUwMFx1ODIyQ1x1NjYyRiBRUS5leGVcdUZGMDlcdTMwMDIgKi9cclxuICBuYW1lOiBzdHJpbmdcclxuICAvKiogU25vd0x1bWEgXHU1REYyXHU3RUNGXHU2MjhBXHU4RkQ5XHU0RTJBXHU4RkRCXHU3QTBCIGhvb2sgXHU0RTBBXHU0RTg2XHUzMDAyICovXHJcbiAgaW5qZWN0ZWQ6IGJvb2xlYW5cclxuICAvKiogaG9vayBcdTRFNEJcdTU0MEVcdTc2ODRcdThGREVcdTYzQTVcdTY2MkZcdTU0MjZcdTZCNjNcdTVFMzhcdTMwMDIgKi9cclxuICBjb25uZWN0ZWQ6IGJvb2xlYW5cclxuICAvKiogXHU4RkQ5XHU0RTJBXHU4RkRCXHU3QTBCXHU5MUNDXHU3Njg0IFFRIFx1NURGMlx1N0VDRlx1NzY3Qlx1NUY1NVx1MzAwMiAqL1xyXG4gIGxvZ2dlZEluOiBib29sZWFuXHJcbiAgLyoqIFNub3dMdW1hIFx1N0VEOVx1NzY4NFx1NTM5Rlx1NTlDQlx1NzJCNlx1NjAwMVx1NjU4N1x1NUI1N1x1MzAwMiAqL1xyXG4gIHN0YXR1czogc3RyaW5nXHJcbiAgLyoqIFNub3dMdW1hIFx1N0VEOVx1NzY4NFx1OTUxOVx1OEJFRlx1RkYwOFx1NkNBMVx1NjcwOVx1NUMzMVx1NjYyRlx1N0E3QVx1NEUzMlx1RkYwOVx1MzAwMiAqL1xyXG4gIGVycm9yOiBzdHJpbmdcclxuICAvKiogXHU3NjdCXHU1RjU1XHU3Njg0IFFRIFx1NTNGN1x1RkYxQlx1OEJBNFx1NEUwRFx1NTFGQVx1Njc2NVx1NjYyRlx1N0E3QVx1NEUzMlx1MzAwMiAqL1xyXG4gIHVpbjogc3RyaW5nXHJcbiAgLyoqIFx1NjYzNVx1NzlGMFx1MzAwMiAqL1xyXG4gIG5pY2tuYW1lOiBzdHJpbmdcclxufVxyXG5cclxuLyoqIFx1NjNBN1x1NTIzNlx1NTNGMFx1NUJBMlx1NjIzN1x1N0FFRlx1OTcwMFx1ODk4MVx1NzY4NFx1OEY5M1x1NTE2NVx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIFNub3dMdW1hV2ViVWlPcHRpb25zIHtcclxuICAvKiogXHU2M0E3XHU1MjM2XHU1M0YwXHU3QUVGXHU1M0UzXHVGRjA4XHU3M0IwXHU1M0Q2XHVGRjBDXHU5NzYyXHU2NzdGXHU2NTM5XHU0RTg2XHU0RTBEXHU3NTI4XHU5MUNEXHU1RUZBXHVGRjA5XHUzMDAyICovXHJcbiAgcG9ydDogKCkgPT4gbnVtYmVyXHJcbiAgLyoqIFx1NjNBN1x1NTIzNlx1NTNGMFx1NUJDNlx1NzgwMVx1RkYwOFx1NzNCMFx1NTNENlx1RkYwOVx1MzAwMiAqL1xyXG4gIHBhc3N3b3JkOiAoKSA9PiBzdHJpbmdcclxufVxyXG5cclxuLyoqIFx1NjNBN1x1NTIzNlx1NTNGMFx1NUJBMlx1NjIzN1x1N0FFRlx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIFNub3dMdW1hV2ViVWkge1xyXG4gIC8qKiBcdTYzQTdcdTUyMzZcdTUzRjBcdTU3MzBcdTU3NDBcdUZGMDhcdTk3NjJcdTY3N0ZcdTRFMEFcdTMwMENcdTYyNTNcdTVGMDBcdTYzQTdcdTUyMzZcdTUzRjBcdTMwMERcdTc1MjhcdUZGMDlcdTMwMDIgKi9cclxuICBiYXNlKCk6IHN0cmluZ1xyXG4gIC8qKiBcdTc2N0JcdTVGNTVcdTYzNjIgdG9rZW5cdUZGMUJcdTZDQTFcdTVCQzZcdTc4MDEgLyBcdTVCQzZcdTc4MDFcdTRFMERcdTVCRjlcdTRGMUFcdTYyOUJcdTk1MTlcdTMwMDIgKi9cclxuICBsb2dpbigpOiBQcm9taXNlPHN0cmluZz5cclxuICAvKiogXHU2M0E3XHU1MjM2XHU1M0YwXHU4RkRCXHU3QTBCXHU2NjJGXHU1NDI2XHU1NzI4XHVGRjA4XHU4MEZEXHU1NkRFIC9hcGkvc3RhdHVzIFx1NUMzMVx1N0I5N1x1RkYwOVx1MzAwMiAqL1xyXG4gIHJ1bm5pbmcoKTogUHJvbWlzZTxib29sZWFuPlxyXG4gIC8qKiBcdTY3MDBcdThGRDFcdTRFMDBcdTZCMjFcdTVERjJcdTc3RTVcdTc2ODRcdTc2N0JcdTVGNTVcdTdFRDNcdThCQkFcdUZGMDhcdTUzRUFcdThCRkJcdTdGMTNcdTVCNThcdUZGMENcdTRFMERcdTRGMUFcdTg5RTZcdTUzRDFcdTc3MUZcdTVCOUVcdTc2N0JcdTVGNTVcdUZGMDlcdTMwMDIgKi9cclxuICBsb2dpblN0YXRlKCk6IHsgb2s6IGJvb2xlYW47IG1lc3NhZ2U6IHN0cmluZzsgY29kZTogc3RyaW5nIH1cclxuICAvKiogXHU2MjRCXHU5MUNDXHU2NzA5XHU2Q0ExXHU2NzA5XHU4RkQ4XHU1NzI4XHU2NzA5XHU2NTQ4XHU2NzFGXHU1MTg1XHU3Njg0XHU3NjdCXHU1RjU1IHRva2VuXHVGRjA4XHU1NDBFXHU1M0YwXHU1QkY5XHU4RDI2XHU2MzZFXHU2QjY0XHU1MUIzXHU1QjlBXHU4MEZEXHU0RTBEXHU4MEZEXHU2N0U1XHU4RkRCXHU3QTBCXHU1MjE3XHU4ODY4XHVGRjFCXHU2Q0ExIHRva2VuIFx1NUMzMVx1OERGM1x1OEZDN1x1RkYwQ1x1N0VERFx1NEUwRFx1ODlFNlx1NTNEMVx1NzY3Qlx1NUY1NVx1RkYwOVx1MzAwMiAqL1xyXG4gIGhhc1Rva2VuKCk6IGJvb2xlYW5cclxuICAvKiogXHU4QkZCIFFRIFx1OEZEQlx1N0EwQlx1NTIxN1x1ODg2OFx1MzAwMiAqL1xyXG4gIHByb2Nlc3NlcygpOiBQcm9taXNlPFNub3dMdW1hUHJvY2Vzc1tdPlxyXG4gIC8qKlxyXG4gICAqIFx1OEJBOSBTbm93THVtYSBcdTkxQ0RcdTY1QjBcdTYzQTJcdTZENEJcdTY3RDBcdTRFMkFcdThGREJcdTdBMEJcdTc2N0JcdTVGNTVcdTc2ODRcdThEMjZcdTUzRjdcdUZGMDhcdTRGMUFcdTVGM0FcdTUyMzZcdTRGNUNcdTVFOUZcdTVCODNcdTc2ODRcdThEMjZcdTUzRjdcdTdGMTNcdTVCNThcdUZGMDlcdUZGMENcdThGRDRcdTU2REVcdTY3MDBcdTY1QjBcdTc2ODRcdThGREJcdTdBMEJcdTRGRTFcdTYwNkZcdTMwMDJcclxuICAgKiBAcGFyYW0gcGlkIFx1OEZEQlx1N0EwQlx1NTNGN1x1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjcwMFx1NjVCMFx1OEZEQlx1N0EwQlx1NEZFMVx1NjA2Rlx1RkYxQlx1NjNBN1x1NTIzNlx1NTNGMFx1NkNBMVx1N0VEOVx1NTZERVx1Njc2NVx1NjVGNlx1NjYyRiBudWxsXHUzMDAyXHJcbiAgICovXHJcbiAgcmVmcmVzaFByb2Nlc3MocGlkOiBudW1iZXIpOiBQcm9taXNlPFNub3dMdW1hUHJvY2VzcyB8IG51bGw+XHJcbiAgLyoqIFx1N0VEOVx1NjdEMFx1NEUyQVx1OEZEQlx1N0EwQlx1NkNFOFx1NTE2NSBob29rXHUzMDAyICovXHJcbiAgbG9hZChwaWQ6IG51bWJlcik6IFByb21pc2U8eyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nIH0+XHJcbiAgLyoqIFx1NjRBNFx1OTUwMFx1NjdEMFx1NEUyQVx1OEZEQlx1N0EwQlx1NzY4NFx1NkNFOFx1NTE2NVx1MzAwMiAqL1xyXG4gIHVubG9hZChwaWQ6IG51bWJlcik6IFByb21pc2U8eyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nIH0+XHJcbiAgLyoqIFx1NUZEOFx1NjM4OVx1N0YxM1x1NUI1OFx1NzY4NCB0b2tlblx1RkYwOFx1OTFDRFx1NTQyRiBTbm93THVtYSAvIFx1NjUzOVx1NUJDNlx1NzgwMVx1NTQwRVx1OEMwM1x1NzUyOFx1RkYwOVx1MzAwMiAqL1xyXG4gIHJlc2V0VG9rZW4oKTogdm9pZFxyXG59XHJcblxyXG4vKiogdG9rZW4gXHU2NzA5XHU2NTQ4XHU2NzFGXHVGRjFBMzAgXHU1MjA2XHU5NDlGXHU1QzMxXHU5MUNEXHU2NUIwXHU3NjdCXHU1RjU1XHU0RTAwXHU2QjIxXHVGRjBDXHU5MDdGXHU1MTREXHU2MkZGXHU3NzQwXHU4RkM3XHU2NzFGIHRva2VuIFx1NEUwMFx1NzZGNCA0MDFcdTMwMDIgKi9cclxuY29uc3QgVE9LRU5fVFRMID0gMzAgKiA2MF8wMDBcclxuXHJcbi8qKiBcdTc2N0JcdTVGNTVcdTU5MzFcdThEMjVcdTU0MEVcdTc2ODRcdTVDMDFcdTk1MDFcdUZGMUFcdTU0MENcdTRFMDBcdTVCQzZcdTc4MDFcdTMwMDFcdTUxQjdcdTUzNzRcdTZDQTFcdTUyMzBcdTRFNEJcdTUyNERcdTRFMERcdTUxOERcdTYyNTMgL2FwaS9sb2dpblx1RkYwOFx1OTYzMlx1NkI2Mlx1NjI4QVx1NUMxRFx1OEJENVx1NkIyMVx1NjU3MFx1ODAxN1x1NTE0OVx1RkYwOVx1MzAwMiAqL1xyXG5pbnRlcmZhY2UgTG9naW5CbG9jayB7XHJcbiAgLyoqIFx1ODlFNlx1NTNEMVx1NUMwMVx1OTUwMVx1NjVGNlx1NzY4NFx1NUJDNlx1NzgwMVx1RkYxQVx1NUJDNlx1NzgwMVx1NjM2Mlx1NEU4Nlx1NUMzMVx1ODFFQVx1NTJBOFx1ODlFM1x1OTY2NFx1MzAwMiAqL1xyXG4gIHBhc3N3b3JkOiBzdHJpbmdcclxuICAvKiogXHU1QzAxXHU5NTAxXHU1MzlGXHU1NkUwXHU1MjA2XHU3QzdCXHVGRjA4XHU0RTBFIFNub3dMdW1hV2ViVWlFcnJvci5jb2RlIFx1NEUwMFx1ODFGNFx1RkYwOVx1MzAwMiAqL1xyXG4gIGNvZGU6IHN0cmluZ1xyXG4gIC8qKiBcdTdFRDlcdTRFM0JcdTRFQkFcdTc3MEJcdTc2ODRcdThCRjRcdTY2MEVcdTMwMDIgKi9cclxuICBtZXNzYWdlOiBzdHJpbmdcclxuICAvKiogXHU4OUUzXHU5NjY0XHU2NUY2XHU5NUY0XHVGRjA4XHU2QkVCXHU3OUQyXHVGRjA5XHVGRjFCSW5maW5pdHkgPSBcdTdCNDlcdTVCQzZcdTc4MDFcdTUzRDhcdTY2RjRcdTYyMTYgcmVzZXRUb2tlbiBcdTYyNERcdTg5RTNcdTk2NjRcdTMwMDIgKi9cclxuICB1bnRpbDogbnVtYmVyXHJcbn1cclxuXHJcbi8qKiBcdTYzQTdcdTUyMzZcdTUzRjBcdTYzQTVcdTUzRTNcdThDMDNcdTc1MjhcdTU5MzFcdThEMjVcdUZGMUFzdGF0dXMgXHU2NjJGIEhUVFAgXHU3MkI2XHU2MDAxXHU3ODAxXHVGRjBDY29kZSBcdTY2MkZcdTYzRDJcdTRFRjZcdTgxRUFcdTVERjFcdTc2ODRcdTUyMDZcdTdDN0JcdTMwMDIgKi9cclxuZXhwb3J0IGNsYXNzIFNub3dMdW1hV2ViVWlFcnJvciBleHRlbmRzIEVycm9yIHtcclxuICByZWFkb25seSBzdGF0dXM6IG51bWJlclxyXG4gIHJlYWRvbmx5IGNvZGU6IHN0cmluZ1xyXG5cclxuICAvKipcclxuICAgKiBAcGFyYW0gbWVzc2FnZSBcdTdFRDlcdTRFM0JcdTRFQkFcdTc3MEJcdTc2ODRcdThCRjRcdTY2MEVcdTMwMDJcclxuICAgKiBAcGFyYW0gb3B0aW9ucy5zdGF0dXMgSFRUUCBcdTcyQjZcdTYwMDFcdTc4MDFcdUZGMDgwID0gXHU2ODM5XHU2NzJDXHU2Q0ExXHU4RkRFXHU0RTBBXHVGRjA5XHUzMDAyXHJcbiAgICogQHBhcmFtIG9wdGlvbnMuY29kZSBcdTUyMDZcdTdDN0JcdUZGMUFuby1wYXNzd29yZCAvIG11c3QtY2hhbmdlIC8gdW5hdXRob3JpemVkIC8gbG9ja2VkIC8gc3RhbGUgLyBvZmZsaW5lXHUzMDAyXHJcbiAgICovXHJcbiAgY29uc3RydWN0b3IobWVzc2FnZTogc3RyaW5nLCBvcHRpb25zOiB7IHN0YXR1cz86IG51bWJlcjsgY29kZT86IHN0cmluZyB9ID0ge30pIHtcclxuICAgIHN1cGVyKG1lc3NhZ2UpXHJcbiAgICB0aGlzLm5hbWUgPSAnU25vd0x1bWFXZWJVaUVycm9yJ1xyXG4gICAgdGhpcy5zdGF0dXMgPSBvcHRpb25zLnN0YXR1cyA/PyAwXHJcbiAgICB0aGlzLmNvZGUgPSBvcHRpb25zLmNvZGUgPz8gJydcclxuICB9XHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTYyOEFcdTRFMDBcdTRFMkEgL2FwaS9wcm9jZXNzZXMgXHU2NzYxXHU3NkVFXHU4OEMxXHU1MjZBXHU2MjEwXHU5NzYyXHU2NzdGXHU3NTI4XHU3Njg0XHU3RUQzXHU2Nzg0XHUzMDAyXHJcbiAqIEBwYXJhbSBpdGVtIFx1NjNBN1x1NTIzNlx1NTNGMFx1OEZENFx1NTZERVx1NzY4NFx1NTM5Rlx1NTlDQlx1Njc2MVx1NzZFRVx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdThGREJcdTdBMEJcdTRGRTFcdTYwNkZcdUZGMUJcdTRFMERcdTY2MkZcdTVCRjlcdThDNjFcdTYyMTYgcGlkIFx1NEUwRFx1NTQwOFx1NkNENVx1NjVGNlx1N0VEOSBudWxsXHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiB0b1Byb2Nlc3MoaXRlbTogdW5rbm93bik6IFNub3dMdW1hUHJvY2VzcyB8IG51bGwge1xyXG4gIGlmICghaXRlbSB8fCB0eXBlb2YgaXRlbSAhPT0gJ29iamVjdCcpIHJldHVybiBudWxsXHJcbiAgY29uc3QgcmF3ID0gaXRlbSBhcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPlxyXG4gIGNvbnN0IHBpZCA9IE51bWJlcihyYXcucGlkKSB8fCAwXHJcbiAgaWYgKHBpZCA8PSAwKSByZXR1cm4gbnVsbFxyXG4gIGNvbnN0IGFjY291bnQgPSAocmF3LmFjY291bnQgJiYgdHlwZW9mIHJhdy5hY2NvdW50ID09PSAnb2JqZWN0JyA/IHJhdy5hY2NvdW50IDoge30pIGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+XHJcbiAgLy8gU25vd0x1bWEgXHU4QkE0XHU0RTBEXHU1MUZBXHU1M0Y3XHU2NUY2XHU1M0VGXHU4MEZEXHU3RUQ5IG51bGwgLyAnJyAvICcwJ1x1RkYxQVx1N0VERlx1NEUwMFx1NjMwOVx1N0E3QVx1NEUzMlx1NTkwNFx1NzQwNlx1RkYwQ1x1NTIyQlx1NUY1M1x1NjIxMFx1NzcxRlx1NUI5RVx1OEQyNlx1NTNGN1xyXG4gIGNvbnN0IHJhd1VpbiA9IFN0cmluZyhhY2NvdW50LnVpbiA/PyByYXcudWluID8/ICcnKS50cmltKClcclxuICByZXR1cm4ge1xyXG4gICAgcGlkLFxyXG4gICAgbmFtZTogdHlwZW9mIHJhdy5uYW1lID09PSAnc3RyaW5nJyA/IHJhdy5uYW1lIDogJycsXHJcbiAgICBpbmplY3RlZDogcmF3LmluamVjdGVkID09PSB0cnVlLFxyXG4gICAgY29ubmVjdGVkOiByYXcuY29ubmVjdGVkID09PSB0cnVlLFxyXG4gICAgbG9nZ2VkSW46IHJhdy5sb2dnZWRJbiA9PT0gdHJ1ZSxcclxuICAgIHN0YXR1czogdHlwZW9mIHJhdy5zdGF0dXMgPT09ICdzdHJpbmcnID8gcmF3LnN0YXR1cyA6ICcnLFxyXG4gICAgZXJyb3I6IHR5cGVvZiByYXcuZXJyb3IgPT09ICdzdHJpbmcnID8gcmF3LmVycm9yIDogJycsXHJcbiAgICB1aW46IHJhd1VpbiA9PT0gJzAnID8gJycgOiByYXdVaW4sXHJcbiAgICBuaWNrbmFtZTogdHlwZW9mIGFjY291bnQubmlja25hbWUgPT09ICdzdHJpbmcnID8gYWNjb3VudC5uaWNrbmFtZSA6ICcnLFxyXG4gIH1cclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NTIxQlx1NUVGQVx1NjNBN1x1NTIzNlx1NTNGMFx1NUJBMlx1NjIzN1x1N0FFRlx1MzAwMlxyXG4gKiBAcGFyYW0gb3B0aW9ucyBcdTg5QzEgU25vd0x1bWFXZWJVaU9wdGlvbnNcdTMwMDJcclxuICogQHJldHVybnMgXHU1QkEyXHU2MjM3XHU3QUVGXHU1QjlFXHU0RjhCXHVGRjA4dG9rZW4gXHU3RjEzXHU1QjU4XHU1NzI4XHU5NUVEXHU1MzA1XHU5MUNDXHVGRjA5XHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gY3JlYXRlU25vd0x1bWFXZWJVaShvcHRpb25zOiBTbm93THVtYVdlYlVpT3B0aW9ucyk6IFNub3dMdW1hV2ViVWkge1xyXG4gIGNvbnN0IHsgcG9ydCwgcGFzc3dvcmQgfSA9IG9wdGlvbnNcclxuICBsZXQgdG9rZW4gPSAnJ1xyXG4gIGxldCB0b2tlbkF0ID0gMFxyXG4gIGxldCB0b2tlblBhc3N3b3JkID0gJydcclxuICAvKiogXHU2QjYzXHU1NzI4XHU4RkRCXHU4ODRDXHU3Njg0XHU3NjdCXHU1RjU1XHVGRjA4XHU1RTc2XHU1M0QxXHU4QzAzXHU3NTI4XHU1MTcxXHU0RUFCXHU1QjgzXHVGRjBDXHU5MDdGXHU1MTREXHU1NDBDXHU2NUY2XHU2MjUzXHU1OTdEXHU1MUUwXHU2QjIxIC9hcGkvbG9naW5cdUZGMDlcdTMwMDIgKi9cclxuICBsZXQgaW5mbGlnaHQ6IFByb21pc2U8c3RyaW5nPiB8IG51bGwgPSBudWxsXHJcbiAgLyoqIFx1NzY3Qlx1NUY1NVx1NTkzMVx1OEQyNVx1NTQwRVx1NzY4NFx1NUMwMVx1OTUwMVx1RkYxQlx1NUJDNlx1NzgwMVx1NjM2Mlx1NEU4Nlx1NjIxNiByZXNldFRva2VuIFx1NEU0Qlx1NTI0RFx1NEUwRFx1NTE4RFx1NUMxRFx1OEJENVx1MzAwMiAqL1xyXG4gIGxldCBibG9ja2VkOiBMb2dpbkJsb2NrIHwgbnVsbCA9IG51bGxcclxuICAvKiogXHU2NzAwXHU4RkQxXHU0RTAwXHU2QjIxXHU1REYyXHU3N0U1XHU3Njg0XHU3NjdCXHU1RjU1XHU3RUQzXHU4QkJBXHVGRjA4XHU5NzYyXHU2NzdGXHU3MkI2XHU2MDAxXHU1M0VBXHU4QkZCXHU1QjgzXHVGRjBDXHU0RTBEXHU1MThEXHU4RjZFXHU4QkUyXHU4OUU2XHU1M0QxXHU3NjdCXHU1RjU1XHVGRjA5XHUzMDAyICovXHJcbiAgbGV0IGxhc3Q6IHsgb2s6IGJvb2xlYW47IG1lc3NhZ2U6IHN0cmluZzsgY29kZTogc3RyaW5nIH0gPSB7XHJcbiAgICBvazogZmFsc2UsXHJcbiAgICBtZXNzYWdlOiAnXHU4RkQ4XHU2Q0ExXHU5QThDXHU4QkMxXHU2M0E3XHU1MjM2XHU1M0YwXHU3NjdCXHU1RjU1XHVGRjFCXHU3MEI5XHUzMDBDXHU2M0E1XHU1MTY1XHUzMDBEXHU2MjE2XHUzMDBDXHU3NzBCXHU3NzBCXHU2NzA5XHU1NEVBXHU0RTlCIFFRIFx1OEZEQlx1N0EwQlx1MzAwRFx1NjVGNlx1NjI0RFx1NEYxQVx1NzY3Qlx1NUY1NScsXHJcbiAgICBjb2RlOiAndW5rbm93bicsXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTYzQTdcdTUyMzZcdTUzRjBcdTY4MzlcdTU3MzBcdTU3NDBcdTMwMDJcclxuICAgKiBAcmV0dXJucyBodHRwOi8vMTI3LjAuMC4xOjxwb3J0Plx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIGJhc2UoKTogc3RyaW5nIHtcclxuICAgIHJldHVybiBgaHR0cDovLzEyNy4wLjAuMToke3BvcnQoKX1gXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTRFQ0UgNDI5IFx1NTRDRFx1NUU5NFx1OTFDQ1x1N0I5N1x1NTFGQVx1ODk4MVx1N0I0OVx1NTkxQVx1NUMxMVx1NzlEMlx1RkYxQVx1NEYxOFx1NTE0OCBSZXRyeS1BZnRlclx1RkYwQ1x1NTE3Nlx1NkIyMVx1OEJGQlx1NjNEMFx1NzkzQVx1OTFDQ1x1NzY4NFx1MzAwQ04gXHU3OUQyXHUzMDBEXHUzMDAyXHJcbiAgICogQHBhcmFtIHJlc3BvbnNlIFx1NTkzMVx1OEQyNVx1NTRDRFx1NUU5NFx1MzAwMlxyXG4gICAqIEBwYXJhbSBtZXNzYWdlIFNub3dMdW1hIFx1N0VEOVx1NzY4NFx1NjNEMFx1NzkzQVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NTFCN1x1NTM3NFx1NzlEMlx1NjU3MFx1RkYwOFx1ODFGM1x1NUMxMSAxXHVGRjA5XHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gbG9ja1NlY29uZHMocmVzcG9uc2U6IFJlc3BvbnNlLCBtZXNzYWdlOiBzdHJpbmcpOiBudW1iZXIge1xyXG4gICAgY29uc3QgaGVhZGVyID0gcmVzcG9uc2UuaGVhZGVycy5nZXQoJ3JldHJ5LWFmdGVyJylcclxuICAgIGlmIChoZWFkZXIpIHtcclxuICAgICAgY29uc3Qgc2Vjb25kcyA9IE51bWJlcihoZWFkZXIpXHJcbiAgICAgIGlmIChOdW1iZXIuaXNGaW5pdGUoc2Vjb25kcykgJiYgc2Vjb25kcyA+IDApIHJldHVybiBzZWNvbmRzXHJcbiAgICAgIGNvbnN0IGF0ID0gRGF0ZS5wYXJzZShoZWFkZXIpXHJcbiAgICAgIGlmIChOdW1iZXIuaXNGaW5pdGUoYXQpKSByZXR1cm4gTWF0aC5tYXgoMSwgTWF0aC5jZWlsKChhdCAtIERhdGUubm93KCkpIC8gMTAwMCkpXHJcbiAgICB9XHJcbiAgICBjb25zdCBmb3VuZCA9IC8oXFxkKylcXHMqXHU3OUQyLy5leGVjKG1lc3NhZ2UpXHJcbiAgICByZXR1cm4gZm91bmQgPyBOdW1iZXIoZm91bmRbMV0pIDogNjBcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NzcwQlx1NUY1M1x1NTI0RFx1NUJDNlx1NzgwMVx1NjcwOVx1NkNBMVx1NjcwOVx1OEZEOFx1NTcyOFx1NzUxRlx1NjU0OFx1NzY4NFx1NUMwMVx1OTUwMVx1RkYwOFx1NUJDNlx1NzgwMVx1NjM2Mlx1NEU4Nlx1NUMzMVx1ODFFQVx1NTJBOFx1ODlFM1x1OTY2NFx1RkYwOVx1MzAwMlxyXG4gICAqIEBwYXJhbSBwdyBcdTVGNTNcdTUyNERcdTVCQzZcdTc4MDFcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTc1MUZcdTY1NDhcdTRFMkRcdTc2ODRcdTVDMDFcdTk1MDFcdUZGMUJcdTZDQTFcdTY3MDlcdTUyMTkgbnVsbFx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIGFjdGl2ZUJsb2NrKHB3OiBzdHJpbmcpOiBMb2dpbkJsb2NrIHwgbnVsbCB7XHJcbiAgICBpZiAoIWJsb2NrZWQpIHJldHVybiBudWxsXHJcbiAgICBpZiAoYmxvY2tlZC5wYXNzd29yZCAhPT0gcHcgfHwgRGF0ZS5ub3coKSA+PSBibG9ja2VkLnVudGlsKSB7XHJcbiAgICAgIC8vIFx1NTFCN1x1NTM3NFx1N0VEM1x1Njc1Rlx1NTQwRVx1NjA2Mlx1NTkwRFx1NjIxMFx1MzAwQ1x1NjcyQVx1NzdFNVx1MzAwRFx1RkYxQVx1NEUwQlx1NkIyMVx1NjRDRFx1NEY1Q1x1NEYxQVx1OTFDRFx1NjVCMFx1NzY3Qlx1NUY1NVx1RkYwQ1x1NTIyQlx1OEJBOVx1OTc2Mlx1Njc3Rlx1NEUwMFx1NzZGNFx1NTA1Q1x1NTcyOFx1OTBBM1x1NTNFNVx1NjVFN1x1NjNEMFx1NzkzQVx1NEUwQVxyXG4gICAgICBpZiAoYmxvY2tlZC5jb2RlID09PSAnbG9ja2VkJykge1xyXG4gICAgICAgIGxhc3QgPSB7IG9rOiBmYWxzZSwgbWVzc2FnZTogJ1x1NzY3Qlx1NUY1NVx1NTFCN1x1NTM3NFx1NURGMlx1N0VEM1x1Njc1Rlx1RkYxQlx1NEUwQlx1NkIyMVx1NjRDRFx1NEY1Q1x1NEYxQVx1OTFDRFx1NjVCMFx1NzY3Qlx1NUY1NScsIGNvZGU6ICd1bmtub3duJyB9XHJcbiAgICAgIH1cclxuICAgICAgYmxvY2tlZCA9IG51bGxcclxuICAgICAgcmV0dXJuIG51bGxcclxuICAgIH1cclxuICAgIHJldHVybiBibG9ja2VkXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTc3MUZcdTZCNjNcdTUzRDFcdTRFMDBcdTZCMjFcdTc2N0JcdTVGNTVcdThCRjdcdTZDNDJcdUZGMDhcdTc1MzEgbG9naW4gXHU3Njg0IHNpbmdsZS1mbGlnaHQgXHU1MzA1XHU0RjRGXHVGRjA5XHUzMDAyXHJcbiAgICogQHBhcmFtIHB3IFx1NUY1M1x1NTI0RFx1NUJDNlx1NzgwMVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1OEJCRlx1OTVFRVx1NEVFNFx1NzI0Q1x1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIGRvTG9naW4ocHc6IHN0cmluZyk6IFByb21pc2U8c3RyaW5nPiB7XHJcbiAgICByZWdpc3RlclNlY3JldChwdylcclxuICAgIGxldCByZXNwb25zZTogUmVzcG9uc2VcclxuICAgIHRyeSB7XHJcbiAgICAgIHJlc3BvbnNlID0gYXdhaXQgZmV0Y2goYCR7YmFzZSgpfS9hcGkvbG9naW5gLCB7XHJcbiAgICAgICAgbWV0aG9kOiAnUE9TVCcsXHJcbiAgICAgICAgaGVhZGVyczogeyAnY29udGVudC10eXBlJzogJ2FwcGxpY2F0aW9uL2pzb24nIH0sXHJcbiAgICAgICAgYm9keTogSlNPTi5zdHJpbmdpZnkoeyBwYXNzd29yZDogcHcgfSksXHJcbiAgICAgICAgc2lnbmFsOiBBYm9ydFNpZ25hbC50aW1lb3V0KDE1MDAwKSxcclxuICAgICAgfSlcclxuICAgIH0gY2F0Y2ggKGVycm9yKSB7XHJcbiAgICAgIGxhc3QgPSB7IG9rOiBmYWxzZSwgbWVzc2FnZTogYFx1OEZERVx1NEUwRFx1NEUwQSBTbm93THVtYSBcdTYzQTdcdTUyMzZcdTUzRjBcdUZGMDgke2Jhc2UoKX1cdUZGMDlcdUZGMUEkeyhlcnJvciBhcyBFcnJvcikubWVzc2FnZX1gLCBjb2RlOiAnb2ZmbGluZScgfVxyXG4gICAgICB0aHJvdyBuZXcgU25vd0x1bWFXZWJVaUVycm9yKGxhc3QubWVzc2FnZSwgeyBjb2RlOiAnb2ZmbGluZScgfSlcclxuICAgIH1cclxuICAgIGNvbnN0IGJvZHkgPSAoYXdhaXQgcmVzcG9uc2UuanNvbigpLmNhdGNoKCgpID0+ICh7fSkpKSBhcyB7XHJcbiAgICAgIHN1Y2Nlc3M/OiBib29sZWFuXHJcbiAgICAgIHRva2VuPzogc3RyaW5nXHJcbiAgICAgIG1lc3NhZ2U/OiBzdHJpbmdcclxuICAgICAgbXVzdENoYW5nZVBhc3N3b3JkPzogYm9vbGVhblxyXG4gICAgfVxyXG4gICAgaWYgKGJvZHkubXVzdENoYW5nZVBhc3N3b3JkKSB7XHJcbiAgICAgIGxhc3QgPSB7IG9rOiBmYWxzZSwgbWVzc2FnZTogJ1Nub3dMdW1hIFx1ODk4MVx1NkM0Mlx1NTE0OFx1NTcyOFx1NUI4M1x1ODFFQVx1NURGMVx1NzY4NFx1NjNBN1x1NTIzNlx1NTNGMFx1OTFDQ1x1NjUzOVx1NEUwMFx1NkIyMVx1NUJDNlx1NzgwMScsIGNvZGU6ICdtdXN0LWNoYW5nZScgfVxyXG4gICAgICBibG9ja2VkID0geyBwYXNzd29yZDogcHcsIGNvZGU6ICdtdXN0LWNoYW5nZScsIG1lc3NhZ2U6IGxhc3QubWVzc2FnZSwgdW50aWw6IEluZmluaXR5IH1cclxuICAgICAgdGhyb3cgbmV3IFNub3dMdW1hV2ViVWlFcnJvcihsYXN0Lm1lc3NhZ2UsIHsgc3RhdHVzOiA0MDMsIGNvZGU6ICdtdXN0LWNoYW5nZScgfSlcclxuICAgIH1cclxuICAgIGlmICghYm9keS5zdWNjZXNzIHx8ICFib2R5LnRva2VuKSB7XHJcbiAgICAgIGNvbnN0IG1lc3NhZ2UgPSBib2R5Lm1lc3NhZ2UgfHwgJ1x1NzY3Qlx1NUY1NSBTbm93THVtYSBcdTYzQTdcdTUyMzZcdTUzRjBcdTU5MzFcdThEMjVcdUZGMDhcdTVCQzZcdTc4MDFcdTRFMERcdTVCRjlcdUZGMUZcdUZGMDknXHJcbiAgICAgIC8vIFNub3dMdW1hIFx1NTNFQVx1NUJGOVx1NzY3Qlx1NUY1NVx1NUMxRFx1OEJENVx1OTY1MFx1NkQ0MVx1RkYxQVx1NjQ5RVx1NEUwQVx1OTY1MFx1NTQwRVx1NUMzMVx1NjMwOVx1NUI4M1x1N0VEOVx1NzY4NFx1NzlEMlx1NjU3MFx1NTFCN1x1NTM3NFx1RkYwQ1x1NjcxRlx1OTVGNFx1N0VERFx1NEUwRFx1NTE4RFx1NjI1MyAvYXBpL2xvZ2luXHJcbiAgICAgIGlmIChyZXNwb25zZS5zdGF0dXMgPT09IDQyOSB8fCAvXHU1QzFEXHU4QkQ1XHU4RkM3XHU1OTFBfHRvbyBtYW55L2kudGVzdChtZXNzYWdlKSkge1xyXG4gICAgICAgIGNvbnN0IHNlY29uZHMgPSBsb2NrU2Vjb25kcyhyZXNwb25zZSwgbWVzc2FnZSlcclxuICAgICAgICBsYXN0ID0geyBvazogZmFsc2UsIG1lc3NhZ2U6IGBcdTc2N0JcdTVGNTVcdTVDMURcdThCRDVcdThGQzdcdTU5MUFcdUZGMENcdThCRjcgJHtzZWNvbmRzfSBcdTc5RDJcdTU0MEVcdTkxQ0RcdThCRDVgLCBjb2RlOiAnbG9ja2VkJyB9XHJcbiAgICAgICAgYmxvY2tlZCA9IHsgcGFzc3dvcmQ6IHB3LCBjb2RlOiAnbG9ja2VkJywgbWVzc2FnZTogbGFzdC5tZXNzYWdlLCB1bnRpbDogRGF0ZS5ub3coKSArIHNlY29uZHMgKiAxMDAwIH1cclxuICAgICAgICB0aHJvdyBuZXcgU25vd0x1bWFXZWJVaUVycm9yKGxhc3QubWVzc2FnZSwgeyBzdGF0dXM6IHJlc3BvbnNlLnN0YXR1cywgY29kZTogJ2xvY2tlZCcgfSlcclxuICAgICAgfVxyXG4gICAgICAvLyBcdTVCQzZcdTc4MDFcdTRFMERcdTVCRjkgLyBcdTg5ODFcdTZDNDJcdTUxNDhcdTY1MzlcdTVCQzZcdTc4MDFcdThGRDlcdTdDN0JcdTU5MzFcdThEMjVcdTkxQ0RcdThCRDVcdTRFNUZcdTZDQTFcdTc1MjhcdUZGMUFcdTUxQkJcdTdFRDNcdTUyMzBcdTVCQzZcdTc4MDFcdTUzRDhcdTY2RjRcdTYyMTYgcmVzZXRUb2tlblxyXG4gICAgICBsYXN0ID0geyBvazogZmFsc2UsIG1lc3NhZ2UsIGNvZGU6ICd1bmF1dGhvcml6ZWQnIH1cclxuICAgICAgYmxvY2tlZCA9IHsgcGFzc3dvcmQ6IHB3LCBjb2RlOiAndW5hdXRob3JpemVkJywgbWVzc2FnZSwgdW50aWw6IEluZmluaXR5IH1cclxuICAgICAgdGhyb3cgbmV3IFNub3dMdW1hV2ViVWlFcnJvcihtZXNzYWdlLCB7IHN0YXR1czogcmVzcG9uc2Uuc3RhdHVzLCBjb2RlOiAndW5hdXRob3JpemVkJyB9KVxyXG4gICAgfVxyXG4gICAgcmVnaXN0ZXJTZWNyZXQoYm9keS50b2tlbilcclxuICAgIHRva2VuID0gYm9keS50b2tlblxyXG4gICAgdG9rZW5BdCA9IERhdGUubm93KClcclxuICAgIHRva2VuUGFzc3dvcmQgPSBwd1xyXG4gICAgYmxvY2tlZCA9IG51bGxcclxuICAgIGxhc3QgPSB7IG9rOiB0cnVlLCBtZXNzYWdlOiAnJywgY29kZTogJycgfVxyXG4gICAgcmV0dXJuIHRva2VuXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTc2N0JcdTVGNTVcdTYzNjIgdG9rZW5cdUZGMDgzMCBcdTUyMDZcdTk0OUZcdTUxODVcdTU5MERcdTc1MjhcdUZGMUJcdTU0MENcdTRFMDBcdTY1RjZcdTUyM0JcdTUzRUFcdTUzRDFcdTRFMDBcdTZCMjFcdThCRjdcdTZDNDJcdUZGMDlcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdThCQkZcdTk1RUVcdTRFRTRcdTcyNENcdTMwMDJcclxuICAgKi9cclxuICBhc3luYyBmdW5jdGlvbiBsb2dpbigpOiBQcm9taXNlPHN0cmluZz4ge1xyXG4gICAgY29uc3QgcHcgPSBwYXNzd29yZCgpXHJcbiAgICBpZiAodG9rZW4gJiYgdG9rZW5QYXNzd29yZCA9PT0gcHcgJiYgRGF0ZS5ub3coKSAtIHRva2VuQXQgPCBUT0tFTl9UVEwpIHJldHVybiB0b2tlblxyXG4gICAgaWYgKCFwdykgdGhyb3cgbmV3IFNub3dMdW1hV2ViVWlFcnJvcignXHU4RkQ4XHU2Q0ExXHU2MkZGXHU1MjMwIFNub3dMdW1hIFx1NjNBN1x1NTIzNlx1NTNGMFx1NUJDNlx1NzgwMScsIHsgY29kZTogJ25vLXBhc3N3b3JkJyB9KVxyXG4gICAgY29uc3QgYmxvY2sgPSBhY3RpdmVCbG9jayhwdylcclxuICAgIGlmIChibG9jaykge1xyXG4gICAgICBjb25zdCB3YWl0ID0gYmxvY2sudW50aWwgPT09IEluZmluaXR5ID8gMCA6IE1hdGgubWF4KDEsIE1hdGguY2VpbCgoYmxvY2sudW50aWwgLSBEYXRlLm5vdygpKSAvIDEwMDApKVxyXG4gICAgICBjb25zdCBtZXNzYWdlID0gYmxvY2suY29kZSA9PT0gJ2xvY2tlZCcgJiYgd2FpdCA/IGBcdTc2N0JcdTVGNTVcdTVDMURcdThCRDVcdThGQzdcdTU5MUFcdUZGMENcdThCRjcgJHt3YWl0fSBcdTc5RDJcdTU0MEVcdTkxQ0RcdThCRDVgIDogYmxvY2subWVzc2FnZVxyXG4gICAgICB0aHJvdyBuZXcgU25vd0x1bWFXZWJVaUVycm9yKG1lc3NhZ2UsIHsgY29kZTogYmxvY2suY29kZSB9KVxyXG4gICAgfVxyXG4gICAgaWYgKCFpbmZsaWdodCkge1xyXG4gICAgICBpbmZsaWdodCA9IGRvTG9naW4ocHcpLmZpbmFsbHkoKCkgPT4ge1xyXG4gICAgICAgIGluZmxpZ2h0ID0gbnVsbFxyXG4gICAgICB9KVxyXG4gICAgfVxyXG4gICAgcmV0dXJuIGluZmxpZ2h0XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdThDMDNcdTRFMDBcdTRFMkFcdTYzQTdcdTUyMzZcdTUzRjBcdTYzQTVcdTUzRTNcdTMwMDJcclxuICAgKiBAcGFyYW0gcGF0aCBcdTc2RjhcdTVCRjlcdThERUZcdTVGODRcdUZGMENcdTRGOEJcdTU5ODIgL2FwaS9wcm9jZXNzZXNcdTMwMDJcclxuICAgKiBAcGFyYW0gaW5pdCBcdThCRjdcdTZDNDJcdTUzQzJcdTY1NzBcdTMwMDJcclxuICAgKiBAcGFyYW0gYXV0aCBcdTY2MkZcdTU0MjZcdTVFMjYgdG9rZW5cdUZGMDhcdTc2N0JcdTVGNTVcdTMwMDFcdTcyQjZcdTYwMDFcdTYzQTVcdTUzRTNcdTRFMERcdTk3MDBcdTg5ODFcdUZGMDlcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTg5RTNcdTY3OTBcdTU0MEVcdTc2ODRcdTU0Q0RcdTVFOTRcdTRGNTNcdTMwMDJcclxuICAgKi9cclxuICBhc3luYyBmdW5jdGlvbiBhcGk8VD4ocGF0aDogc3RyaW5nLCBpbml0OiB7IG1ldGhvZD86IHN0cmluZzsgYm9keT86IHVua25vd24gfSA9IHt9LCBhdXRoID0gdHJ1ZSk6IFByb21pc2U8VD4ge1xyXG4gICAgY29uc3QgaGVhZGVyczogUmVjb3JkPHN0cmluZywgc3RyaW5nPiA9IHsgJ2NvbnRlbnQtdHlwZSc6ICdhcHBsaWNhdGlvbi9qc29uJyB9XHJcbiAgICBpZiAoYXV0aCkgaGVhZGVyc1sneC1zbm93bHVtYS10b2tlbiddID0gYXdhaXQgbG9naW4oKVxyXG4gICAgbGV0IHJlc3BvbnNlOiBSZXNwb25zZVxyXG4gICAgdHJ5IHtcclxuICAgICAgcmVzcG9uc2UgPSBhd2FpdCBmZXRjaChiYXNlKCkgKyBwYXRoLCB7XHJcbiAgICAgICAgbWV0aG9kOiBpbml0Lm1ldGhvZCA/PyAnR0VUJyxcclxuICAgICAgICBoZWFkZXJzLFxyXG4gICAgICAgIGJvZHk6IGluaXQuYm9keSA9PT0gdW5kZWZpbmVkID8gdW5kZWZpbmVkIDogSlNPTi5zdHJpbmdpZnkoaW5pdC5ib2R5KSxcclxuICAgICAgICBzaWduYWw6IEFib3J0U2lnbmFsLnRpbWVvdXQoMjAwMDApLFxyXG4gICAgICB9KVxyXG4gICAgfSBjYXRjaCAoZXJyb3IpIHtcclxuICAgICAgdGhyb3cgbmV3IFNub3dMdW1hV2ViVWlFcnJvcihgXHU4RkRFXHU0RTBEXHU0RTBBIFNub3dMdW1hIFx1NjNBN1x1NTIzNlx1NTNGMFx1RkYwOCR7YmFzZSgpfVx1RkYwOVx1RkYxQSR7KGVycm9yIGFzIEVycm9yKS5tZXNzYWdlfWAsIHtcclxuICAgICAgICBjb2RlOiAnb2ZmbGluZScsXHJcbiAgICAgIH0pXHJcbiAgICB9XHJcbiAgICBjb25zdCBib2R5ID0gKGF3YWl0IHJlc3BvbnNlLmpzb24oKS5jYXRjaCgoKSA9PiAoe30pKSkgYXMgVCAmIHsgbWVzc2FnZT86IHN0cmluZyB9XHJcbiAgICBpZiAocmVzcG9uc2Uuc3RhdHVzID09PSA0MDEgJiYgYXV0aCkge1xyXG4gICAgICAvLyB0b2tlbiBcdThGQzdcdTY3MUYgLyBTbm93THVtYSBcdTkxQ0RcdTU0MkZcdUZGMUFcdTUzRUFcdTZFMDUgdG9rZW5cdUZGMENcdTRFMEJcdTZCMjFcdTY0Q0RcdTRGNUNcdTRGMUFcdTkxQ0RcdTY1QjBcdTc2N0JcdTVGNTVcdTRFMDBcdTZCMjFcclxuICAgICAgdG9rZW4gPSAnJ1xyXG4gICAgICBsYXN0ID0geyBvazogZmFsc2UsIG1lc3NhZ2U6ICdcdTYzQTdcdTUyMzZcdTUzRjBcdTc2N0JcdTVGNTVcdTVERjJcdTU5MzFcdTY1NDhcdUZGMENcdTRFMEJcdTZCMjFcdTY0Q0RcdTRGNUNcdTRGMUFcdTgxRUFcdTUyQThcdTkxQ0RcdTY1QjBcdTc2N0JcdTVGNTUnLCBjb2RlOiAnc3RhbGUnIH1cclxuICAgIH1cclxuICAgIGlmICghcmVzcG9uc2Uub2spIHtcclxuICAgICAgdGhyb3cgbmV3IFNub3dMdW1hV2ViVWlFcnJvcihib2R5Py5tZXNzYWdlIHx8IGBTbm93THVtYSBcdTYzQTdcdTUyMzZcdTUzRjBcdThGRDRcdTU2REUgSFRUUCAke3Jlc3BvbnNlLnN0YXR1c31gLCB7XHJcbiAgICAgICAgc3RhdHVzOiByZXNwb25zZS5zdGF0dXMsXHJcbiAgICAgICAgY29kZTogcmVzcG9uc2Uuc3RhdHVzID09PSA0MDEgPyAndW5hdXRob3JpemVkJyA6ICcnLFxyXG4gICAgICB9KVxyXG4gICAgfVxyXG4gICAgcmV0dXJuIGJvZHlcclxuICB9XHJcblxyXG4gIHJldHVybiB7XHJcbiAgICBiYXNlLFxyXG4gICAgbG9naW4sXHJcbiAgICBsb2dpblN0YXRlKCk6IHsgb2s6IGJvb2xlYW47IG1lc3NhZ2U6IHN0cmluZzsgY29kZTogc3RyaW5nIH0ge1xyXG4gICAgICAvLyBcdTUxQjdcdTUzNzRcdTRFMkRcdTc2ODRcdTc5RDJcdTY1NzBcdTg5ODFcdTczQjBcdTdCOTdcdUZGMENcdTk3NjJcdTY3N0ZcdTZCQ0YgMiBcdTc5RDJcdThGNkVcdThCRTJcdTYyNERcdTgwRkRcdTc3MEJcdTUyMzBcdTUwMTJcdThCQTFcdTY1RjZcdTU3MjhcdThENzBcclxuICAgICAgY29uc3QgYmxvY2sgPSBhY3RpdmVCbG9jayhwYXNzd29yZCgpKVxyXG4gICAgICBpZiAoYmxvY2sgJiYgYmxvY2suY29kZSA9PT0gJ2xvY2tlZCcpIHtcclxuICAgICAgICBjb25zdCB3YWl0ID0gTWF0aC5tYXgoMSwgTWF0aC5jZWlsKChibG9jay51bnRpbCAtIERhdGUubm93KCkpIC8gMTAwMCkpXHJcbiAgICAgICAgcmV0dXJuIHsgb2s6IGZhbHNlLCBtZXNzYWdlOiBgXHU3NjdCXHU1RjU1XHU1QzFEXHU4QkQ1XHU4RkM3XHU1OTFBXHVGRjBDXHU4QkY3ICR7d2FpdH0gXHU3OUQyXHU1NDBFXHU5MUNEXHU4QkQ1YCwgY29kZTogJ2xvY2tlZCcgfVxyXG4gICAgICB9XHJcbiAgICAgIHJldHVybiB7IC4uLmxhc3QgfVxyXG4gICAgfSxcclxuICAgIGFzeW5jIHJ1bm5pbmcoKTogUHJvbWlzZTxib29sZWFuPiB7XHJcbiAgICAgIHRyeSB7XHJcbiAgICAgICAgY29uc3QgcmVzcG9uc2UgPSBhd2FpdCBmZXRjaChgJHtiYXNlKCl9L2FwaS9zdGF0dXNgLCB7IHNpZ25hbDogQWJvcnRTaWduYWwudGltZW91dCgzMDAwKSB9KVxyXG4gICAgICAgIHJldHVybiByZXNwb25zZS5zdGF0dXMgPiAwXHJcbiAgICAgIH0gY2F0Y2gge1xyXG4gICAgICAgIHJldHVybiBmYWxzZVxyXG4gICAgICB9XHJcbiAgICB9LFxyXG4gICAgaGFzVG9rZW4oKTogYm9vbGVhbiB7XHJcbiAgICAgIHJldHVybiBCb29sZWFuKHRva2VuICYmIHRva2VuUGFzc3dvcmQgPT09IHBhc3N3b3JkKCkgJiYgRGF0ZS5ub3coKSAtIHRva2VuQXQgPCBUT0tFTl9UVEwpXHJcbiAgICB9LFxyXG4gICAgYXN5bmMgcHJvY2Vzc2VzKCk6IFByb21pc2U8U25vd0x1bWFQcm9jZXNzW10+IHtcclxuICAgICAgY29uc3QgYm9keSA9IGF3YWl0IGFwaTx7IGxpc3Q/OiB1bmtub3duW10gfT4oJy9hcGkvcHJvY2Vzc2VzJylcclxuICAgICAgY29uc3QgbGlzdCA9IEFycmF5LmlzQXJyYXkoYm9keS5saXN0KSA/IGJvZHkubGlzdCA6IFtdXHJcbiAgICAgIHJldHVybiBsaXN0Lm1hcCh0b1Byb2Nlc3MpLmZpbHRlcigoaXRlbSk6IGl0ZW0gaXMgU25vd0x1bWFQcm9jZXNzID0+IGl0ZW0gIT09IG51bGwpXHJcbiAgICB9LFxyXG4gICAgLyoqXHJcbiAgICAgKiBcdThCQTkgU25vd0x1bWEgXHU5MUNEXHU2NUIwXHU2M0EyXHU2RDRCXHU2N0QwXHU0RTJBXHU4RkRCXHU3QTBCXHU3NjdCXHU1RjU1XHU3Njg0XHU4RDI2XHU1M0Y3XHVGRjA4XHU0RjFBXHU1RjNBXHU1MjM2XHU0RjVDXHU1RTlGXHU1QjgzXHU3Njg0XHU4RDI2XHU1M0Y3XHU3RjEzXHU1QjU4XHVGRjA5XHUzMDAyXHJcbiAgICAgKiBAcGFyYW0gcGlkIFx1OEZEQlx1N0EwQlx1NTNGN1x1MzAwMlxyXG4gICAgICogQHJldHVybnMgXHU2NzAwXHU2NUIwXHU4RkRCXHU3QTBCXHU0RkUxXHU2MDZGXHVGRjFCXHU2M0E3XHU1MjM2XHU1M0YwXHU2Q0ExXHU3RUQ5XHU1NkRFXHU2NzY1XHU2NUY2XHU2NjJGIG51bGxcdTMwMDJcclxuICAgICAqL1xyXG4gICAgYXN5bmMgcmVmcmVzaFByb2Nlc3MocGlkOiBudW1iZXIpOiBQcm9taXNlPFNub3dMdW1hUHJvY2VzcyB8IG51bGw+IHtcclxuICAgICAgY29uc3QgYm9keSA9IGF3YWl0IGFwaTx7IHN1Y2Nlc3M/OiBib29sZWFuOyBwcm9jZXNzPzogdW5rbm93biB9PignL2FwaS9wcm9jZXNzZXMvJyArIHBpZCArICcvcmVmcmVzaCcsIHtcclxuICAgICAgICBtZXRob2Q6ICdQT1NUJyxcclxuICAgICAgfSlcclxuICAgICAgcmV0dXJuIGJvZHkuc3VjY2VzcyA9PT0gdHJ1ZSA/IHRvUHJvY2Vzcyhib2R5LnByb2Nlc3MpIDogbnVsbFxyXG4gICAgfSxcclxuICAgIGFzeW5jIGxvYWQocGlkOiBudW1iZXIpOiBQcm9taXNlPHsgb2s6IGJvb2xlYW47IG1lc3NhZ2U6IHN0cmluZyB9PiB7XHJcbiAgICAgIGNvbnN0IGJvZHkgPSBhd2FpdCBhcGk8eyBzdWNjZXNzPzogYm9vbGVhbjsgbWVzc2FnZT86IHN0cmluZyB9PihgL2FwaS9wcm9jZXNzZXMvJHtwaWR9L2xvYWRgLCB7IG1ldGhvZDogJ1BPU1QnIH0pXHJcbiAgICAgIHJldHVybiB7IG9rOiBib2R5LnN1Y2Nlc3MgPT09IHRydWUsIG1lc3NhZ2U6IGJvZHkubWVzc2FnZSB8fCAoYm9keS5zdWNjZXNzID8gJycgOiAnXHU2Q0U4XHU1MTY1XHU1OTMxXHU4RDI1JykgfVxyXG4gICAgfSxcclxuICAgIGFzeW5jIHVubG9hZChwaWQ6IG51bWJlcik6IFByb21pc2U8eyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nIH0+IHtcclxuICAgICAgY29uc3QgYm9keSA9IGF3YWl0IGFwaTx7IHN1Y2Nlc3M/OiBib29sZWFuOyBtZXNzYWdlPzogc3RyaW5nIH0+KGAvYXBpL3Byb2Nlc3Nlcy8ke3BpZH0vdW5sb2FkYCwge1xyXG4gICAgICAgIG1ldGhvZDogJ1BPU1QnLFxyXG4gICAgICB9KVxyXG4gICAgICByZXR1cm4geyBvazogYm9keS5zdWNjZXNzID09PSB0cnVlLCBtZXNzYWdlOiBib2R5Lm1lc3NhZ2UgfHwgKGJvZHkuc3VjY2VzcyA/ICcnIDogJ1x1NjRBNFx1OTUwMFx1NTkzMVx1OEQyNScpIH1cclxuICAgIH0sXHJcbiAgICByZXNldFRva2VuKCk6IHZvaWQge1xyXG4gICAgICB0b2tlbiA9ICcnXHJcbiAgICAgIHRva2VuQXQgPSAwXHJcbiAgICAgIHRva2VuUGFzc3dvcmQgPSAnJ1xyXG4gICAgICBibG9ja2VkID0gbnVsbFxyXG4gICAgICBsYXN0ID0ge1xyXG4gICAgICAgIG9rOiBmYWxzZSxcclxuICAgICAgICBtZXNzYWdlOiAnXHU4RkQ4XHU2Q0ExXHU5QThDXHU4QkMxXHU2M0E3XHU1MjM2XHU1M0YwXHU3NjdCXHU1RjU1XHVGRjFCXHU3MEI5XHUzMDBDXHU2M0E1XHU1MTY1XHUzMDBEXHU2MjE2XHUzMDBDXHU3NzBCXHU3NzBCXHU2NzA5XHU1NEVBXHU0RTlCIFFRIFx1OEZEQlx1N0EwQlx1MzAwRFx1NjVGNlx1NjI0RFx1NEYxQVx1NzY3Qlx1NUY1NScsXHJcbiAgICAgICAgY29kZTogJ3Vua25vd24nLFxyXG4gICAgICB9XHJcbiAgICB9LFxyXG4gIH1cclxufVxyXG4iLCAiLy8gTHVtYSBcdTAwQjcgXHU5NzYyXHU2NzdGIEhUVFAgXHU1QzQyXHVGRjFBXHU2MjhBIC9sdW1hL2FwaS8qIFx1NzY4NFx1OERFRlx1NzUzMVx1NjMwMlx1NTIzMFx1NUJCRlx1NEUzQiB3ZWJTZXJ2ZXIgXHU0RTBBXHUzMDAyXHJcbi8vXHJcbi8vIFx1NTIwNlx1NUM0Mlx1RkYxQVx1OEZEOVx1OTFDQ1x1NTNFQVx1NTA1QVx1MzAwQ0hUVFAgXHU4QkVEXHU0RTQ5XHUzMDBEXHUyMDE0XHUyMDE0XHU4QkZCXHU4QkY3XHU2QzQyXHU0RjUzXHUzMDAxXHU2MkZDIEpTT04gXHU1NENEXHU1RTk0XHUzMDAxXHU1MzA1XHU1RjAyXHU1RTM4XHUzMDAxXHU4OUUzXHU2NzkwXHU2N0U1XHU4QkUyXHU1M0MyXHU2NTcwXHVGRjFCXHJcbi8vIFx1NEUxQVx1NTJBMVx1NTIyNFx1NjVBRFx1NTE2OFx1OTBFOFx1OEY2Q1x1NTNEMVx1N0VEOSBob3N0L2NvbnRyb2wudHNcdTMwMDJcdTYyNDBcdTRFRTVcdTUyQTBcdTRFMDBcdTY3NjFcdTY1QjBcdTYzQTVcdTUzRTNcdTY1RjZcdUZGMENcdTUzRUFcdTk3MDBcdTg5ODFcdTU3MjggY29udHJvbCBcdTUyQTBcdTRFMDBcdTRFMkFcdTY1QjlcdTZDRDVcdTMwMDJcclxuXHJcbmltcG9ydCB0eXBlIHsgRGlzcG9zYWJsZSwgSHR0cFJlcXVlc3QsIEh0dHBSZXNwb25zZSwgV2ViU2VydmVyU2VydmljZSB9IGZyb20gJy4uL3R5cGVzL2hvc3QtY29udGV4dC5qcydcclxuaW1wb3J0IHsgcmVkYWN0IH0gZnJvbSAnLi4vY29yZS9yZWRhY3QuanMnXHJcbmltcG9ydCB0eXBlIHsgTHVtYUNvbnRyb2wgfSBmcm9tICcuL2NvbnRyb2wuanMnXHJcblxyXG4vKiogXHU0RTAwXHU2NzYxXHU4REVGXHU3NTMxXHU3Njg0XHU1OTA0XHU3NDA2XHU1MUZEXHU2NTcwXHVGRjFBXHU4RkQ0XHU1NkRFXHU3Njg0XHU1QkY5XHU4QzYxXHU0RjFBXHU4OEFCXHU1RThGXHU1MjE3XHU1MzE2XHU2MjEwIEpTT05cdTMwMDIgKi9cclxudHlwZSBIYW5kbGVyID0gKHJlcTogSHR0cFJlcXVlc3QsIHJlczogSHR0cFJlc3BvbnNlKSA9PiB1bmtub3duIHwgUHJvbWlzZTx1bmtub3duPlxyXG5cclxuLyoqIFx1NkNFOFx1NTE4Q1x1OERFRlx1NzUzMVx1OTcwMFx1ODk4MVx1NzY4NFx1NEY5RFx1OEQ1Nlx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIFJlZ2lzdGVyUm91dGVzT3B0aW9ucyB7XHJcbiAgLyoqIFx1NUJCRlx1NEUzQlx1NjNEMFx1NEY5Qlx1NzY4NFx1OTc2Mlx1Njc3RiBIVFRQIFx1NjcwRFx1NTJBMVx1MzAwMiAqL1xyXG4gIHdlYlNlcnZlcjogV2ViU2VydmVyU2VydmljZVxyXG4gIC8qKiBcdTVCQkZcdTRFM0JcdTc1MUZcdTU0N0RcdTU0NjhcdTY3MUZcdTZDRThcdTUxOENcdTU2NjhcdUZGMDhjdHguZWZmZWN0XHVGRjA5XHVGRjBDXHU3NTI4XHU2NzY1XHU1NzI4XHU2M0QyXHU0RUY2XHU1Mzc4XHU4RjdEXHU2NUY2XHU2NDU4XHU2Mzg5XHU4REVGXHU3NTMxXHUzMDAyICovXHJcbiAgZWZmZWN0KGluc3RhbGw6ICgpID0+IERpc3Bvc2FibGUgfCB2b2lkLCBsYWJlbD86IHN0cmluZyk6IHZvaWRcclxuICAvKiogXHU2M0E1XHU1M0UzXHU1MjREXHU3RjAwXHVGRjBDXHU0RjhCXHU1OTgyIC9sdW1hL2FwaVx1MzAwMiAqL1xyXG4gIHByZWZpeDogc3RyaW5nXHJcbiAgLyoqIFx1OEZERVx1NjNBNVx1NjNBN1x1NTIzNlx1OTc2Mlx1MzAwMiAqL1xyXG4gIGNvbnRyb2w6IEx1bWFDb250cm9sXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTZDRThcdTUxOENcdTUxNjhcdTkwRThcdTk3NjJcdTY3N0ZcdTYzQTVcdTUzRTNcdTMwMDJcclxuICogQHBhcmFtIG9wdGlvbnMgXHU4OUMxIFJlZ2lzdGVyUm91dGVzT3B0aW9uc1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTY1RTBcdUZGMDhcdThERUZcdTc1MzFcdTk2OEZcdTYzRDJcdTRFRjZcdTc1MUZcdTU0N0RcdTU0NjhcdTY3MUZcdTgxRUFcdTUyQThcdTZDRThcdTk1MDBcdUZGMDlcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiByZWdpc3RlclJvdXRlcyhvcHRpb25zOiBSZWdpc3RlclJvdXRlc09wdGlvbnMpOiB2b2lkIHtcclxuICBjb25zdCB7IHdlYlNlcnZlciwgZWZmZWN0LCBwcmVmaXgsIGNvbnRyb2wgfSA9IG9wdGlvbnNcclxuXHJcbiAgLyoqXHJcbiAgICogXHU4RkQ0XHU1NkRFIEpTT04gXHU1NENEXHU1RTk0XHUzMDAyXHJcbiAgICogQHBhcmFtIHJlcyBcdTU0Q0RcdTVFOTRcdTVCRjlcdThDNjFcdTMwMDJcclxuICAgKiBAcGFyYW0gY29kZSBIVFRQIFx1NzJCNlx1NjAwMVx1NzgwMVx1MzAwMlxyXG4gICAqIEBwYXJhbSBib2R5IFx1NTRDRFx1NUU5NFx1NEY1M1x1RkYwOFx1ODFFQVx1NTJBOCBKU09OIFx1NUU4Rlx1NTIxN1x1NTMxNlx1RkYwOVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIHNlbmQocmVzOiBIdHRwUmVzcG9uc2UsIGNvZGU6IG51bWJlciwgYm9keTogdW5rbm93bik6IHZvaWQge1xyXG4gICAgdHJ5IHtcclxuICAgICAgcmVzLnN0YXR1c0NvZGUgPSBjb2RlXHJcbiAgICAgIHJlcy5zZXRIZWFkZXI/LignY29udGVudC10eXBlJywgJ2FwcGxpY2F0aW9uL2pzb247IGNoYXJzZXQ9dXRmLTgnKVxyXG4gICAgICByZXMuc2V0SGVhZGVyPy4oJ2NhY2hlLWNvbnRyb2wnLCAnbm8tc3RvcmUnKVxyXG4gICAgICByZXMuZW5kPy4oSlNPTi5zdHJpbmdpZnkoYm9keSkpXHJcbiAgICB9IGNhdGNoIHtcclxuICAgICAgLy8gXHU4RkRFXHU2M0E1XHU1REYyXHU3RUNGXHU2NUFEXHU0RTg2XHVGRjBDXHU1MTk5XHU0RTBEXHU4RkRCXHU1M0JCXHU1QzMxXHU3Qjk3XHU0RTg2XHJcbiAgICB9XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdThCRkJcdTVCOENcdTY1NzRcdTRFMkFcdThCRjdcdTZDNDJcdTRGNTNcdTVFNzZcdTg5RTNcdTY3OTBcdTYyMTAgSlNPTlx1RkYxQlx1ODlFM1x1Njc5MFx1NTkzMVx1OEQyNVx1N0VEOVx1N0E3QVx1NUJGOVx1OEM2MVx1MzAwMlxyXG4gICAqIEBwYXJhbSByZXEgXHU4QkY3XHU2QzQyXHU1QkY5XHU4QzYxXHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU4OUUzXHU2NzkwXHU3RUQzXHU2NzlDXHUzMDAyXHJcbiAgICovXHJcbiAgYXN5bmMgZnVuY3Rpb24gcmVhZEJvZHkocmVxOiBIdHRwUmVxdWVzdCk6IFByb21pc2U8dW5rbm93bj4ge1xyXG4gICAgbGV0IHRleHQgPSAnJ1xyXG4gICAgdHJ5IHtcclxuICAgICAgZm9yIGF3YWl0IChjb25zdCBjaHVuayBvZiByZXEpIHRleHQgKz0gdHlwZW9mIGNodW5rID09PSAnc3RyaW5nJyA/IGNodW5rIDogQnVmZmVyLmZyb20oY2h1bmspLnRvU3RyaW5nKCd1dGY4JylcclxuICAgIH0gY2F0Y2gge1xyXG4gICAgICByZXR1cm4ge31cclxuICAgIH1cclxuICAgIHRyeSB7XHJcbiAgICAgIHJldHVybiBKU09OLnBhcnNlKHRleHQgfHwgJ3t9JykgYXMgdW5rbm93blxyXG4gICAgfSBjYXRjaCB7XHJcbiAgICAgIHJldHVybiB7fVxyXG4gICAgfVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU0RUNFXHU4QkY3XHU2QzQyXHU0RjUzXHU5MUNDXHU1M0Q2XHU4RkRCXHU3QTBCXHU1M0Y3XHVGRjFCXHU2Q0ExXHU3RUQ5XHU2MjE2XHU0RTBEXHU2NjJGXHU2QjYzXHU2NTc0XHU2NTcwXHU1QzMxXHU4RkQ0XHU1NkRFIHVuZGVmaW5lZFx1MzAwMlxyXG4gICAqIEBwYXJhbSBib2R5IFx1ODlFM1x1Njc5MFx1NTQwRVx1NzY4NFx1OEJGN1x1NkM0Mlx1NEY1M1x1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NTQwOFx1NkNENVx1NzY4NCBwaWQgXHU2MjE2IHVuZGVmaW5lZFx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIHBpZE9mKGJvZHk6IHVua25vd24pOiBudW1iZXIgfCB1bmRlZmluZWQge1xyXG4gICAgY29uc3Qgc3JjID0gYm9keSAmJiB0eXBlb2YgYm9keSA9PT0gJ29iamVjdCcgPyAoYm9keSBhcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPikgOiB7fVxyXG4gICAgY29uc3QgdmFsdWUgPSB0eXBlb2Ygc3JjLnBpZCA9PT0gJ251bWJlcicgPyBzcmMucGlkIDogTnVtYmVyKHNyYy5waWQpXHJcbiAgICByZXR1cm4gTnVtYmVyLmlzSW50ZWdlcih2YWx1ZSkgJiYgdmFsdWUgPiAwID8gdmFsdWUgOiB1bmRlZmluZWRcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NjI2N1x1ODg0Q1x1NTkwNFx1NzQwNlx1NTFGRFx1NjU3MFx1NUU3Nlx1NjI4QVx1N0VEM1x1Njc5Q1x1NTE5OVx1NjIxMCBKU09OXHVGRjFCXHU1RjAyXHU1RTM4XHU0RTVGXHU1MzA1XHU2MjEwIDIwMCArIG9rOmZhbHNlXHVGRjA4XHU5NzYyXHU2NzdGXHU3RURGXHU0RTAwXHU1OTA0XHU3NDA2XHVGRjA5XHUzMDAyXHJcbiAgICogQHBhcmFtIHJlcyBcdTU0Q0RcdTVFOTRcdTVCRjlcdThDNjFcdTMwMDJcclxuICAgKiBAcGFyYW0gaGFuZGxlciBcdTU5MDRcdTc0MDZcdTUxRkRcdTY1NzBcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICAgKi9cclxuICBhc3luYyBmdW5jdGlvbiBhbnN3ZXIocmVzOiBIdHRwUmVzcG9uc2UsIGhhbmRsZXI6ICgpID0+IHVua25vd24gfCBQcm9taXNlPHVua25vd24+KTogUHJvbWlzZTx2b2lkPiB7XHJcbiAgICB0cnkge1xyXG4gICAgICBjb25zdCByZXN1bHQgPSBhd2FpdCBoYW5kbGVyKClcclxuICAgICAgaWYgKHJlc3VsdCAhPT0gdW5kZWZpbmVkKSBzZW5kKHJlcywgMjAwLCByZXN1bHQpXHJcbiAgICB9IGNhdGNoIChlcnJvcikge1xyXG4gICAgICBzZW5kKHJlcywgMjAwLCB7IG9rOiBmYWxzZSwgbWVzc2FnZTogcmVkYWN0KChlcnJvciBhcyBFcnJvcik/Lm1lc3NhZ2UgPz8gU3RyaW5nKGVycm9yKSkgfSlcclxuICAgIH1cclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NkNFOFx1NTE4Q1x1NEUwMFx1Njc2MVx1N0NCRVx1Nzg2RVx1OERFRlx1NUY4NFx1NzY4NFx1OTc2Mlx1Njc3Rlx1NjNBNVx1NTNFM1x1RkYwQ1x1NjNEMlx1NEVGNlx1NTM3OFx1OEY3RFx1NjVGNlx1ODFFQVx1NTJBOFx1NjQ1OFx1NjM4OVx1MzAwMlxyXG4gICAqIEBwYXJhbSBwYXRoIFx1NzZGOFx1NUJGOSBwcmVmaXggXHU3Njg0XHU4REVGXHU1Rjg0XHUzMDAyXHJcbiAgICogQHBhcmFtIGhhbmRsZXIgXHU1OTA0XHU3NDA2XHU1MUZEXHU2NTcwXHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gcm91dGUocGF0aDogc3RyaW5nLCBoYW5kbGVyOiBIYW5kbGVyKTogdm9pZCB7XHJcbiAgICBlZmZlY3QoXHJcbiAgICAgICgpID0+XHJcbiAgICAgICAgd2ViU2VydmVyLnJlZ2lzdGVyKHtcclxuICAgICAgICAgIGtpbmQ6ICdleGFjdCcsXHJcbiAgICAgICAgICBwYXRoOiBwcmVmaXggKyBwYXRoLFxyXG4gICAgICAgICAgaGFuZGxlcjogKHJlcSwgcmVzKSA9PiB7XHJcbiAgICAgICAgICAgIHZvaWQgYW5zd2VyKHJlcywgKCkgPT4gaGFuZGxlcihyZXEsIHJlcykpXHJcbiAgICAgICAgICB9LFxyXG4gICAgICAgIH0pLFxyXG4gICAgICBgbHVtYTogXHU4REVGXHU3NTMxICR7cGF0aH1gLFxyXG4gICAgKVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU0RUNFXHU2N0U1XHU4QkUyXHU0RTMyXHU5MUNDXHU1M0Q2XHU2NUU1XHU1RkQ3XHU2NzYxXHU2NTcwXHVGRjA4MVx1MjAxMzUwMFx1RkYwQ1x1OUVEOFx1OEJBNCAyMDBcdUZGMDlcdTMwMDJcclxuICAgKiBAcGFyYW0gcmVxIFx1OEJGN1x1NkM0Mlx1NUJGOVx1OEM2MVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NTQwOFx1NkNENVx1Njc2MVx1NjU3MFx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIGxvZ0xpbWl0KHJlcTogSHR0cFJlcXVlc3QpOiBudW1iZXIge1xyXG4gICAgdHJ5IHtcclxuICAgICAgY29uc3QgcXVlcnkgPSBuZXcgVVJMKHJlcS51cmwgPz8gJy8nLCAnaHR0cDovL3gnKS5zZWFyY2hQYXJhbXMuZ2V0KCdsaW1pdCcpXHJcbiAgICAgIGlmIChxdWVyeSkgcmV0dXJuIE1hdGgubWF4KDEsIE1hdGgubWluKDUwMCwgTnVtYmVyKHF1ZXJ5KSB8fCAyMDApKVxyXG4gICAgfSBjYXRjaCB7XHJcbiAgICAgIC8vIFVSTCBcdTRFMERcdTU0MDhcdTZDRDVcdTVDMzFcdTc1MjhcdTlFRDhcdThCQTRcdTY3NjFcdTY1NzBcclxuICAgIH1cclxuICAgIHJldHVybiAyMDBcclxuICB9XHJcblxyXG4gIHJvdXRlKCcvc3RhdHVzJywgKCkgPT4gY29udHJvbC5zdGF0dXMoKSlcclxuXHJcbiAgcm91dGUoJy9jb25maWcnLCBhc3luYyAocmVxKSA9PiB7XHJcbiAgICAvLyBHRVQgXHU4QkZCXHU5MTREXHU3RjZFXHVGRjBDUE9TVCBcdTVCNThcdTkxNERcdTdGNkVcdUZGMDhcdTU0MkIgdG9rZW5cdUZGMENcdTY3MkNcdTY3M0FcdTk3NjJcdTY3N0ZcdTgxRUFcdTVERjFcdTc1MjhcdUZGMDlcclxuICAgIGlmIChyZXEubWV0aG9kICE9PSAnUE9TVCcpIHJldHVybiBjb250cm9sLmNvbmZpZygpXHJcbiAgICByZXR1cm4gY29udHJvbC5zYXZlKGF3YWl0IHJlYWRCb2R5KHJlcSkpXHJcbiAgfSlcclxuXHJcbiAgcm91dGUoJy9sb2dzJywgKHJlcSkgPT4gY29udHJvbC5sb2dzKGxvZ0xpbWl0KHJlcSkpKVxuXG4gIC8vIFx1OEMwM1x1OEJENVx1NzUyOFx1RkYxQVx1NkUwNVx1N0E3QVx1OTE0RFx1N0Y2RVx1MzAwMVx1NjVFNVx1NUZEN1x1NTQ4Q1x1NEYxQVx1OEJERFx1N0YxM1x1NUI1OFx1MzAwMlx1NTNFQVx1NjNBNVx1NTNENyBQT1NUXHVGRjBDXHU5MDdGXHU1MTREXHU4QkVGXHU4OUU2XG4gIHJvdXRlKCcvcmVzZXQnLCAocmVxKSA9PiAocmVxLm1ldGhvZCA9PT0gJ1BPU1QnID8gY29udHJvbC5yZXNldCgpIDogeyBvazogZmFsc2UsIG1lc3NhZ2U6ICdcdThCRjdcdTc1MjggUE9TVCBcdTZFMDVcdTdBN0FcdTYzRDJcdTRFRjZcdTY1NzBcdTYzNkUnIH0pKVxyXG5cclxuICAvLyBcdTUzRUFcdTYzQTVcdTUzRDcgUE9TVFx1RkYxQVx1OTA3Rlx1NTE0RCBHRVQgXHU5ODg0XHU1M0Q2IC8gXHU2NjZFXHU5MDFBXHU5NEZFXHU2M0E1XHU4QkVGXHU4OUU2XHVGRjBDXHU5ODdBXHU2MjRCXHU2NTM2XHU3QTg0XHU4REU4XHU3QUQ5XHU4OUU2XHU1M0QxXHU5NzYyXHJcbiAgcm91dGUoJy9sb2dzL29wZW4nLCAocmVxKSA9PlxyXG4gICAgcmVxLm1ldGhvZCA9PT0gJ1BPU1QnID8gY29udHJvbC5vcGVuTG9nc0RpcigpIDogeyBvazogZmFsc2UsIG1lc3NhZ2U6ICdcdThCRjdcdTc1MjggUE9TVCBcdTYyNTNcdTVGMDBcdTY1RTVcdTVGRDdcdTY1ODdcdTRFRjZcdTU5MzknIH0sXHJcbiAgKVxyXG5cclxuICByb3V0ZSgnL3Nub3dsdW1hL2NoZWNrJywgKHJlcSkgPT4ge1xyXG4gICAgbGV0IGRpciA9ICcnXHJcbiAgICB0cnkge1xyXG4gICAgICBkaXIgPSBuZXcgVVJMKHJlcS51cmwgPz8gJy8nLCAnaHR0cDovL3gnKS5zZWFyY2hQYXJhbXMuZ2V0KCdkaXInKSA/PyAnJ1xyXG4gICAgfSBjYXRjaCB7XHJcbiAgICAgIC8vIFVSTCBcdTRFMERcdTU0MDhcdTZDRDVcdTVDMzFcdTYzMDlcdTdBN0FcdTc2RUVcdTVGNTVcdTY4QzBcdTY3RTVcdUZGMDhcdThGRDRcdTU2REVcdTMwMENcdThGRDhcdTZDQTFcdTU4NkJcdTMwMERcdUZGMDlcclxuICAgIH1cclxuICAgIHJldHVybiBjb250cm9sLmNoZWNrRGlyKGRpcilcclxuICB9KVxyXG5cclxuICByb3V0ZSgnL3Nub3dsdW1hL3N0YXJ0JywgKCkgPT4gY29udHJvbC5zbm93bHVtYVN0YXJ0KCkpXHJcblxyXG4gIHJvdXRlKCcvc25vd2x1bWEvYXR0YWNoJywgYXN5bmMgKHJlcSkgPT4gY29udHJvbC5zbm93bHVtYUF0dGFjaChwaWRPZihhd2FpdCByZWFkQm9keShyZXEpKSkpXHJcbiAgcm91dGUoJy9zbm93bHVtYS91bmxvYWQnLCBhc3luYyAocmVxKSA9PiBjb250cm9sLnNub3dsdW1hVW5sb2FkKHBpZE9mKGF3YWl0IHJlYWRCb2R5KHJlcSkpKSlcclxuXHJcbiAgcm91dGUoJy9zbm93bHVtYS9wcm9jZXNzZXMnLCAoKSA9PiBjb250cm9sLnNub3dsdW1hUHJvY2Vzc2VzKCkpXHJcblxyXG4gIHJvdXRlKCcvc25vd2x1bWEvdGVzdC1zZW5kJywgKCkgPT4gY29udHJvbC5zbm93bHVtYVRlc3RTZW5kKCkpXHJcblxyXG4gIHJvdXRlKCcvc25vd2x1bWEvcmVzZXQtcGFzc3dvcmQnLCAoKSA9PiBjb250cm9sLnNub3dsdW1hUmVzZXRQYXNzd29yZCgpKVxyXG5cclxuICByb3V0ZSgnL3Nub3dsdW1hL3Bhc3N3b3JkJywgKCkgPT4gY29udHJvbC5zbm93bHVtYVBhc3N3b3JkKCkpXHJcbn1cclxuIiwgIi8vIEx1bWEgXHUwMEI3IFx1NUJCRlx1NEUzQlx1NTM0QVx1OEZCOVx1RkYwOERTSCBcdTYzRDJcdTRFRjZcdTUxNjVcdTUzRTNcdUZGMDlcclxuLy9cclxuLy8gXHU1M0VBXHU1MDVBXHU4OEM1XHU5MTREXHVGRjFBXHU1RUZBXHU2NUU1XHU1RkQ3XHU1NjY4IFx1MjE5MiBcdTVFRkFcdTYzQTdcdTUyMzZcdTk3NjIgXHUyMTkyIFx1NjMwMlx1OTc2Mlx1Njc3Rlx1OERFRlx1NzUzMSBcdTIxOTIgXHU2M0E1XHU2M0QyXHU0RUY2XHU3NTFGXHU1NDdEXHU1NDY4XHU2NzFGXHUzMDAyXHJcbi8vIFx1NTE3N1x1NEY1M1x1NTIwNlx1NUM0Mlx1RkYxQVxyXG4vLyAgIC0gaG9zdC9jb250cm9sLnRzXHVGRjFBXHU5MTREXHU3RjZFXHUzMDAxU25vd0x1bWEgXHU4RkRCXHU3QTBCXHU0RTBFXHU2M0E1XHU1MTY1XHUzMDAxXHU3MkI2XHU2MDAxXHU1RkVCXHU3MTY3XHVGRjA4XHU0RTBEXHU4QkE0IEhUVFBcdUZGMDlcclxuLy8gICAtIGhvc3Qvcm91dGVzLnRzXHVGRjFBL2x1bWEvYXBpLyogXHU3Njg0IEhUVFAgXHU4QkVEXHU0RTQ5XHVGRjA4XHU0RTBEXHU1MDVBXHU0RTFBXHU1MkExXHU1MjI0XHU2NUFEXHVGRjA5XHJcbi8vICAgLSBvbmVib3Qvc25vd2x1bWEvXHVGRjFBU25vd0x1bWEgXHU2OEMwXHU2RDRCXHUzMDAxXHU2M0E3XHU1MjM2XHU1M0YwXHU1QkEyXHU2MjM3XHU3QUVGXHUzMDAxXHU4RkRCXHU3QTBCXHU3QkExXHU3NDA2XHJcbi8vIFx1OEZEOFx1NkNBMVx1NTA1QVx1NzY4NFx1RkYxQVFRIFx1N0Y1MVx1NTE3M1x1OEZERVx1NjNBNVx1RkYwOE9uZUJvdCB2MTFcdUZGMENcdTZCNjNcdTU3MjhcdTkxQ0RcdTUxOTlcdUZGMDlcdTMwMDFcdTgwNEFcdTU5MjlcdTRFMkRcdTY3QTJcdTMwMDJcclxuLy9cclxuLy8gXHU2Q0U4XHU2MTBGXHVGRjFBXHU4RkQ5XHU0RTJBXHU2NTg3XHU0RUY2XHU2NjJGIFR5cGVTY3JpcHQgXHU2RTkwXHU3ODAxXHVGRjBDRFNIIFx1NUI5RVx1OTY0NVx1NTJBMFx1OEY3RFx1NzY4NFx1NjYyRiBzY3JpcHRzL2J1aWxkLWhvc3QubWpzIFx1NjI1M1x1NTFGQVx1Njc2NVx1NzY4NCBkaXN0L2hvc3QuanNcdTMwMDJcclxuLy8gXHU2NTM5XHU1QjhDXHU1RkM1XHU5ODdCIGBucG0gcnVuIGJ1aWxkOmhvc3RgIFx1NUU3Nlx1OTFDRFx1NTQyRiBEU0hcdTMwMDJcclxuXHJcbmltcG9ydCB7IGNyZWF0ZUxvZ2dlciB9IGZyb20gJy4vY29yZS9sb2dnZXIuanMnXHJcbmltcG9ydCB7IGNyZWF0ZUNvbnRyb2wgfSBmcm9tICcuL2hvc3QvY29udHJvbC5qcydcclxuaW1wb3J0IHsgcmVnaXN0ZXJSb3V0ZXMgfSBmcm9tICcuL2hvc3Qvcm91dGVzLmpzJ1xyXG5pbXBvcnQgdHlwZSB7IEhvc3RDb250ZXh0IH0gZnJvbSAnLi90eXBlcy9ob3N0LWNvbnRleHQuanMnXHJcblxyXG4vKiogXHU2M0QyXHU0RUY2XHU1NDBEXHVGRjFBXHU0RTBFIGNvcmRpcy5wYXRjaC55bWwgXHU5MUNDXHU3Njg0IGlkIFx1NEUwMFx1ODFGNFx1RkYwQ1x1NjVFNVx1NUZEN1x1NTQ4Q1x1OTc2Mlx1Njc3Rlx1OTFDQ1x1OTBGRFx1NjMwOVx1OEZEOVx1NEUyQVx1NTQwRFx1NUI1N1x1NjI3RVx1NUI4M1x1MzAwMiAqL1xyXG5leHBvcnQgY29uc3QgbmFtZSA9ICdsdW1hJ1xyXG5cclxuLyoqIFx1OTcwMFx1ODk4MVx1NzY4NFx1NUJCRlx1NEUzQlx1NjcwRFx1NTJBMVx1RkYxQVx1OTc2Mlx1Njc3Rlx1NjNBNVx1NTNFM1x1ODk4MVx1NzUyOCB3ZWJTZXJ2ZXJcdUZGMUJcdTZDQTFcdTY3MDlcdTVCODNcdTVDMzFcdTUzRUFcdThERDFcdTU0MEVcdTUzRjBcdTc2ODQgU25vd0x1bWEgXHU3QkExXHU3NDA2XHUzMDAyICovXHJcbmV4cG9ydCBjb25zdCBpbmplY3QgPSBbJ3dlYlNlcnZlciddXHJcblxyXG4vKiogXHU5NzYyXHU2NzdGXHU2M0E1XHU1M0UzXHU1MjREXHU3RjAwXHVGRjBDXHU3RjUxXHU5ODc1XHU1MzRBXHU4RkI5XHU1MTk5XHU2QjdCXHU1NDBDXHU0RTAwXHU0RTJBXHU1MDNDXHUzMDAyICovXHJcbmNvbnN0IFBSRUZJWCA9ICcvbHVtYS9hcGknXHJcblxyXG4vKipcclxuICogXHU2M0QyXHU0RUY2XHU2MzAyXHU4RjdEXHU1MTY1XHU1M0UzXHVGRjBDXHU3NTMxIERTSCBcdTU3MjhcdTZGQzBcdTZEM0JcdThCRTVcdTYzRDJcdTRFRjZcdTY1RjZcdThDMDNcdTc1MjhcdTMwMDJcclxuICogQHBhcmFtIGN0eCBEU0ggXHU1QkJGXHU0RTNCXHU0RTBBXHU0RTBCXHU2NTg3XHVGRjA4XHU3NTI4XHU1MjMwXHU3Njg0XHU2NzBEXHU1MkExXHU4OUMxIHNyYy90eXBlcy9ob3N0LWNvbnRleHQudHNcdUZGMDlcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBhcHBseShjdHg6IEhvc3RDb250ZXh0KTogdm9pZCB7XHJcbiAgY29uc3QgbG9nZ2VyID0gY3JlYXRlTG9nZ2VyKHsgZHNoOiBjdHggfSlcclxuICBjb25zdCBsb2cgPSBsb2dnZXIuY2hpbGQoJ2NvcmUnKVxyXG4gIGNvbnN0IGNvbnRyb2wgPSBjcmVhdGVDb250cm9sKGxvZ2dlcilcclxuXHJcbiAgY29uc3Qgd2ViU2VydmVyID0gY3R4LndlYlNlcnZlclxyXG4gIGlmICghd2ViU2VydmVyKSB7XHJcbiAgICBsb2cud2FybignXHU1QkJGXHU0RTNCXHU2Q0ExXHU2NzA5IHdlYlNlcnZlciBcdTY3MERcdTUyQTFcdUZGMENcdTk3NjJcdTY3N0ZcdTYzQTVcdTUzRTNcdTRFMERcdTZDRThcdTUxOENcdUZGMDhcdTU0MEVcdTUzRjBcdTc2ODQgU25vd0x1bWEgXHU3QkExXHU3NDA2XHU3MTY3XHU1RTM4XHVGRjA5JylcclxuICB9IGVsc2Uge1xyXG4gICAgcmVnaXN0ZXJSb3V0ZXMoe1xyXG4gICAgICB3ZWJTZXJ2ZXIsXHJcbiAgICAgIGVmZmVjdDogKGluc3RhbGwsIGxhYmVsKSA9PiBjdHguZWZmZWN0KGluc3RhbGwsIGxhYmVsKSxcclxuICAgICAgcHJlZml4OiBQUkVGSVgsXHJcbiAgICAgIGNvbnRyb2wsXHJcbiAgICB9KVxyXG4gIH1cclxuXHJcbiAgY3R4LmVmZmVjdCgoKSA9PiB7XHJcbiAgICAvLyBcdTUyRkVcdTRFODZcdTMwMENcdTgxRUFcdTUyQThcdTU0MkZcdTUyQThcdTMwMERcdTVDMzFcdTYyOEEgU25vd0x1bWEgXHU2MkM5XHU4RDc3XHU2NzY1XHVGRjFCXHU2Q0ExXHU2NzA5XHU1QzMxXHU1M0VBXHU3QjQ5XHU0RTNCXHU0RUJBXHU1NzI4XHU5NzYyXHU2NzdGXHU5MUNDXHU3MEI5XHJcbiAgICBjb250cm9sLnN0YXJ0KClcclxuICAgIHJldHVybiAoKSA9PiB7XHJcbiAgICAgIGNvbnRyb2wuc3RvcCgpXHJcbiAgICB9XHJcbiAgfSwgJ2x1bWE6IFNub3dMdW1hIFx1N0JBMVx1NzQwNicpXHJcbn1cclxuIl0sCiAgIm1hcHBpbmdzIjogIjtBQUtBLFNBQVMsZ0JBQWdCLGFBQWEsUUFBUSxVQUFVLGtCQUFrQjtBQUMxRSxTQUFTLFFBQUFBLGFBQVk7OztBQ0RyQixTQUFTLFlBQVksV0FBVyxjQUFjLFlBQVkscUJBQXFCO0FBQy9FLFNBQVMsZUFBZTtBQUN4QixTQUFTLFNBQVMsWUFBWTtBQVF2QixTQUFTLFVBQWtCO0FBQ2hDLFNBQU8sUUFBUSxJQUFJLFlBQVksS0FBSyxRQUFRLEdBQUcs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LFFBQU0sTUFBTSxPQUFPLE1BQU0sTUFBTTtBQUMvQixRQUFNLFVBQVUsY0FBYyxNQUFNO0FBRXBDLFFBQU0sWUFBWSxJQUFJO0FBQ3RCLE1BQUksQ0FBQyxXQUFXO0FBQ2QsUUFBSSxLQUFLLGlLQUE4QztBQUFBLEVBQ3pELE9BQU87QUFDTCxtQkFBZTtBQUFBLE1BQ2I7QUFBQSxNQUNBLFFBQVEsQ0FBQyxTQUFTLFVBQVUsSUFBSSxPQUFPLFNBQVMsS0FBSztBQUFBLE1BQ3JELFFBQVE7QUFBQSxNQUNSO0FBQUEsSUFDRixDQUFDO0FBQUEsRUFDSDtBQUVBLE1BQUksT0FBTyxNQUFNO0FBRWYsWUFBUSxNQUFNO0FBQ2QsV0FBTyxNQUFNO0FBQ1gsY0FBUSxLQUFLO0FBQUEsSUFDZjtBQUFBLEVBQ0YsR0FBRyw2QkFBbUI7QUFDeEI7IiwKICAibmFtZXMiOiBbImpvaW4iLCAibmFtZSIsICJqb2luIiwgInNwYXduIiwgInJtU3luYyIsICJleGlzdHNTeW5jIiwgInJlYWRGaWxlU3luYyIsICJqb2luIiwgInJlYWRGaWxlU3luYyIsICJqb2luIiwgImV4aXN0c1N5bmMiLCAiZXhpc3RzU3luYyIsICJ1bmxpbmtTeW5jIiwgImpvaW4iLCAiZXhpc3RzU3luYyIsICJqb2luIiwgInVubGlua1N5bmMiLCAic3Bhd24iLCAicm1TeW5jIl0KfQo=
