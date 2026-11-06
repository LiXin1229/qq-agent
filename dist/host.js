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

// src/core/config.ts
var DEFAULT_CONFIG = {
  botQQ: "",
  snowluma: { dir: "", autoStart: false, webuiPort: 5099, webuiPassword: "", passwordAuto: false },
  gateway: { httpUrl: "", wsUrl: "", httpToken: "", wsToken: "" }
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
  const gateway = src.gateway && typeof src.gateway === "object" ? src.gateway : {};
  return {
    botQQ: asString(src.botQQ),
    snowluma: {
      dir: asString(snowluma.dir),
      autoStart: asBoolean(snowluma.autoStart, DEFAULT_CONFIG.snowluma.autoStart),
      webuiPort: asPort(snowluma.webuiPort, DEFAULT_CONFIG.snowluma.webuiPort),
      webuiPassword: asString(snowluma.webuiPassword),
      passwordAuto: asBoolean(snowluma.passwordAuto, DEFAULT_CONFIG.snowluma.passwordAuto)
    },
    gateway: {
      httpUrl: asString(gateway.httpUrl),
      wsUrl: asString(gateway.wsUrl),
      httpToken: asString(gateway.httpToken),
      wsToken: asString(gateway.wsToken)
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
  const gateway = src.gateway && typeof src.gateway === "object" ? src.gateway : {};
  return {
    botQQ: pick(src, "botQQ", base.botQQ),
    snowluma: {
      dir: pick(snowluma, "dir", base.snowluma.dir),
      autoStart: pickBoolean(snowluma, "autoStart", base.snowluma.autoStart),
      webuiPort: pickPort(snowluma, "webuiPort", base.snowluma.webuiPort),
      webuiPassword: pick(snowluma, "webuiPassword", base.snowluma.webuiPassword),
      passwordAuto: pickBoolean(snowluma, "passwordAuto", base.snowluma.passwordAuto)
    },
    gateway: {
      httpUrl: pick(gateway, "httpUrl", base.gateway.httpUrl),
      wsUrl: pick(gateway, "wsUrl", base.gateway.wsUrl),
      httpToken: pick(gateway, "httpToken", base.gateway.httpToken),
      wsToken: pick(gateway, "wsToken", base.gateway.wsToken)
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

// src/onebot/client.ts
var RECONNECT_MIN = 2e3;
var RECONNECT_MAX = 3e4;
var RETRY_DELAYS = [1e3, 3e3, 5e3];
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
var OneBotError = class extends Error {
  action;
  data;
  transport;
  /**
   * @param action 接口名。
   * @param data 回包或错误信息。
   * @param options.transport 是否是网络层失败。
   */
  constructor(action, data, options = {}) {
    super(`${action} \u5931\u8D25\uFF1A${data.message || data.wording || data.retcode || "\u672A\u77E5\u9519\u8BEF"}`);
    this.name = "OneBotError";
    this.action = action;
    this.data = data;
    this.transport = options.transport === true;
  }
};
function decodeWsData(data) {
  if (typeof data === "string") return data;
  if (data instanceof ArrayBuffer) return Buffer.from(data).toString("utf8");
  if (ArrayBuffer.isView(data)) return Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString("utf8");
  return "";
}
function isOk(json) {
  return Boolean(json && (json.status === "ok" || json.retcode === 0));
}
function createOneBotClient(options) {
  const retryDelays = options.retryDelays ?? RETRY_DELAYS;
  let ws = null;
  let stopped = true;
  let timer = null;
  let backoff = RECONNECT_MIN;
  let state = "stopped";
  let echoSeq = 0;
  const pending = /* @__PURE__ */ new Map();
  function setState(next, detail) {
    if (state === next) return;
    state = next;
    try {
      options.onState?.(next, detail);
    } catch {
    }
  }
  function callWs(action, params, timeoutMs) {
    const socket = ws;
    if (!socket || socket.readyState !== 1) {
      return Promise.reject(new OneBotError(action, { message: "\u6CA1\u8FDE\u4E0A QQ \u7F51\u5173" }, { transport: true }));
    }
    const echo = `luma-${Date.now()}-${++echoSeq}`;
    return new Promise((resolve, reject) => {
      const handle = setTimeout(() => {
        pending.delete(echo);
        reject(new OneBotError(action, { message: "\u8D85\u65F6" }));
      }, timeoutMs);
      pending.set(echo, { resolve, reject, timer: handle });
      socket.send(JSON.stringify({ action, params, echo }));
    });
  }
  function describeNetError(error, endpoint) {
    const where = endpoint.httpUrl || endpoint.wsUrl || "(\u6CA1\u914D\u5730\u5740)";
    const cause = error;
    const why = cause?.cause?.code || cause?.cause?.message || cause?.message || String(error);
    return `\u8FDE\u4E0D\u4E0A QQ \u7F51\u5173\uFF08${where}\uFF09\uFF1A${why}`;
  }
  async function callOnce(action, params, timeoutMs) {
    const endpoint = options.endpoint();
    if (!endpoint.httpUrl) return callWs(action, params, timeoutMs);
    const controller = new AbortController();
    const abortTimer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const headers = { "content-type": "application/json" };
      if (endpoint.httpToken) headers.authorization = `Bearer ${endpoint.httpToken}`;
      const response = await fetch(`${endpoint.httpUrl.replace(/\/+$/, "")}/${action}`, {
        method: "POST",
        headers,
        body: JSON.stringify(params),
        signal: controller.signal
      });
      const json = await response.json().catch(() => ({ status: "failed", retcode: response.status, message: `HTTP ${response.status}` }));
      if (isOk(json)) return json.data;
      throw new OneBotError(action, json);
    } catch (error) {
      if (error instanceof OneBotError) throw error;
      if (error instanceof Error && error.name === "AbortError") throw new OneBotError(action, { message: "\u8D85\u65F6" });
      if (ws && ws.readyState === 1) return callWs(action, params, timeoutMs);
      throw new OneBotError(action, { message: describeNetError(error, endpoint) }, { transport: true });
    } finally {
      clearTimeout(abortTimer);
    }
  }
  async function call(action, params = {}, callOptions = {}) {
    const timeoutMs = callOptions.timeoutMs ?? 3e4;
    const retries = callOptions.retries ?? retryDelays.length;
    const current = options.endpoint();
    if (!current.httpUrl && !current.wsUrl) {
      throw new OneBotError(action, { message: "\u8FD8\u6CA1\u914D\u7F6E QQ \u7F51\u5173\u5730\u5740" }, { transport: true });
    }
    let lastError = null;
    for (let attempt = 0; attempt <= retries; attempt += 1) {
      try {
        return await callOnce(action, params, timeoutMs);
      } catch (error) {
        lastError = error;
        if (!(error instanceof OneBotError) || !error.transport) throw error;
        if (attempt === retries) break;
        const wait = retryDelays[attempt] ?? retryDelays[retryDelays.length - 1] ?? 3e3;
        options.log.warn(`${action}\uFF1A\u7F51\u5173\u6682\u65F6\u8FDE\u4E0D\u4E0A\uFF0C${wait / 1e3}s \u540E\u91CD\u8BD5\uFF08${attempt + 1}/${retries}\uFF09`);
        await sleep(wait);
      }
    }
    throw lastError instanceof Error ? lastError : new OneBotError(action, { message: "\u672A\u77E5\u9519\u8BEF" });
  }
  function schedule() {
    if (timer) clearTimeout(timer);
    if (stopped) return;
    timer = setTimeout(connect, backoff);
    backoff = Math.min(RECONNECT_MAX, backoff * 2);
  }
  function connect() {
    if (stopped) return;
    const endpoint = options.endpoint();
    if (!endpoint.wsUrl) {
      setState("unconfigured", "\u6CA1\u6709 WS \u5730\u5740");
      schedule();
      return;
    }
    const Ctor = globalThis.WebSocket;
    if (!Ctor) {
      setState("disconnected", "\u5F53\u524D Node \u6CA1\u6709 WebSocket\uFF08\u9700\u8981 Node 22+\uFF09");
      return;
    }
    setState("connecting");
    let url = endpoint.wsUrl;
    if (endpoint.wsToken) url += `${url.includes("?") ? "&" : "?"}access_token=${encodeURIComponent(endpoint.wsToken)}`;
    let socket;
    try {
      socket = new Ctor(url);
    } catch (error) {
      options.log.warn("WS \u8FDE\u63A5\u5931\u8D25\uFF1A", error.message);
      schedule();
      return;
    }
    ws = socket;
    socket.onopen = () => {
      backoff = RECONNECT_MIN;
      setState("connected");
      options.log.info("\u5DF2\u8FDE\u4E0A QQ \u7F51\u5173\uFF08WS\uFF09");
    };
    socket.onmessage = (event) => {
      let payload;
      try {
        payload = JSON.parse(decodeWsData(event.data));
      } catch {
        return;
      }
      const json = payload && typeof payload === "object" ? payload : {};
      if (json.echo && pending.has(json.echo)) {
        const task = pending.get(json.echo);
        if (!task) return;
        pending.delete(json.echo);
        clearTimeout(task.timer);
        if (json.status === "ok" || json.retcode === 0) task.resolve(json.data);
        else task.reject(new OneBotError("ws", json));
        return;
      }
      if (json.post_type) {
        try {
          options.onEvent?.(json);
        } catch (error) {
          options.log.warn("\u5904\u7406\u4E8B\u4EF6\u51FA\u9519\uFF1A", error.message);
        }
      }
    };
    socket.onclose = (event) => {
      if (ws === socket) ws = null;
      for (const [echo, task] of pending) {
        clearTimeout(task.timer);
        task.reject(new OneBotError("ws", { message: "\u8FDE\u63A5\u65AD\u5F00" }));
        pending.delete(echo);
      }
      if (!stopped) {
        setState("disconnected", `code ${event?.code ?? ""}`);
        schedule();
      }
    };
    socket.onerror = () => {
    };
  }
  return {
    call,
    start() {
      if (!stopped) return;
      stopped = false;
      backoff = RECONNECT_MIN;
      connect();
    },
    stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      timer = null;
      setState("stopped");
      try {
        ws?.close();
      } catch {
      }
      ws = null;
    },
    restart() {
      this.stop();
      this.start();
    },
    get state() {
      return state;
    }
  };
}

// src/onebot/events.ts
function segmentsOf(message) {
  if (Array.isArray(message)) return message;
  if (typeof message === "string" && message) return [{ type: "text", data: { text: message } }];
  return [];
}
function dataString(segment, key) {
  const value = segment.data?.[key];
  return typeof value === "string" ? value : typeof value === "number" ? String(value) : "";
}
function plainText(message) {
  return segmentsOf(message).map((segment) => {
    if (segment.type === "text") return dataString(segment, "text");
    if (segment.type === "at") return `[at:${dataString(segment, "qq")}]`;
    if (segment.type === "reply") return `[reply:${dataString(segment, "id")}]`;
    return `[${segment.type}]`;
  }).join("");
}
function chatOf(event) {
  if (event.post_type !== "message" && event.post_type !== "message_sent") return { chat: "other", chatId: "", key: "" };
  if (event.message_type === "group" && event.group_id !== void 0) {
    const chatId = String(event.group_id);
    return { chat: "group", chatId, key: `group:${chatId}` };
  }
  if (event.message_type === "private" && event.user_id !== void 0) {
    const chatId = String(event.user_id);
    return { chat: "private", chatId, key: `private:${chatId}` };
  }
  return { chat: "other", chatId: "", key: "" };
}
function describeEvent(event) {
  const post = event.post_type || "?";
  if (post !== "message" && post !== "message_sent") {
    const extra = event.notice_type || event.request_type || event.meta_event_type || "";
    return `${post}${extra ? "/" + String(extra) : ""}`;
  }
  const { chat, chatId } = chatOf(event);
  const who = String(event.user_id ?? "?");
  const name2 = event.sender?.card || event.sender?.nickname || "";
  const text = plainText(event.message);
  const short = text.length > 60 ? `${text.slice(0, 60)}\u2026` : text;
  return `${post}/${chat} ${chatId} \u2190 ${who}${name2 ? `(${name2})` : ""}: ${short}`;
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
    return { installed: false, reason: "\u76EE\u5F55\u91CC\u6709\u4E2D\u6587\uFF0C\u8BF7\u6362\u6210\u7EAF\u82F1\u6587\u8DEF\u5F84\uFF08\u4F8B\u5982 D:\\SnowLuma\uFF09", dir: target, entry: "", nodeExe: "", version: "" };
  }
  const entry = join3(target, "index.mjs");
  if (!existsSync2(entry)) {
    return { installed: false, reason: `\u5728 ${target} \u91CC\u6CA1\u627E\u5230 index.mjs\uFF0C\u8BF7\u786E\u8BA4\u89E3\u538B\u4F4D\u7F6E`, dir: target, entry: "", nodeExe: "", version: "" };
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
   * @param options.code 分类：no-password / must-change / unauthorized / offline。
   */
  constructor(message, options = {}) {
    super(message);
    this.name = "SnowLumaWebUiError";
    this.status = options.status ?? 0;
    this.code = options.code ?? "";
  }
};
function createSnowLumaWebUi(options) {
  const { port, password, log } = options;
  let token = "";
  let tokenAt = 0;
  let tokenPassword = "";
  function base() {
    return `http://127.0.0.1:${port()}`;
  }
  async function login() {
    const pw = password();
    if (token && tokenPassword === pw && Date.now() - tokenAt < TOKEN_TTL) return token;
    if (!pw) throw new SnowLumaWebUiError("\u8FD8\u6CA1\u62FF\u5230 SnowLuma \u63A7\u5236\u53F0\u5BC6\u7801", { code: "no-password" });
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
      throw new SnowLumaWebUiError(`\u8FDE\u4E0D\u4E0A SnowLuma \u63A7\u5236\u53F0\uFF08${base()}\uFF09\uFF1A${error.message}`, { code: "offline" });
    }
    const body = await response.json().catch(() => ({}));
    if (body.mustChangePassword) {
      throw new SnowLumaWebUiError("SnowLuma \u8981\u6C42\u5148\u5728\u5B83\u81EA\u5DF1\u7684\u63A7\u5236\u53F0\u91CC\u6539\u4E00\u6B21\u5BC6\u7801", { status: 403, code: "must-change" });
    }
    if (!body.success || !body.token) {
      throw new SnowLumaWebUiError(body.message || "\u767B\u5F55 SnowLuma \u63A7\u5236\u53F0\u5931\u8D25\uFF08\u5BC6\u7801\u4E0D\u5BF9\uFF1F\uFF09", { status: response.status, code: "unauthorized" });
    }
    registerSecret(body.token);
    token = body.token;
    tokenAt = Date.now();
    tokenPassword = pw;
    return token;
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
      throw new SnowLumaWebUiError(`\u8FDE\u4E0D\u4E0A SnowLuma \u63A7\u5236\u53F0\uFF08${base()}\uFF09\uFF1A${error.message}`, { code: "offline" });
    }
    const body = await response.json().catch(() => ({}));
    if (response.status === 401 && auth) token = "";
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
    async running() {
      try {
        const response = await fetch(`${base()}/api/status`, { signal: AbortSignal.timeout(3e3) });
        return response.status > 0;
      } catch {
        return false;
      }
    },
    async processes() {
      const body = await api("/api/processes");
      const list = Array.isArray(body.list) ? body.list : [];
      return list.filter((item) => Boolean(item) && typeof item === "object").map((item) => {
        const account = item.account && typeof item.account === "object" ? item.account : {};
        const uin = account.uin ?? item.uin ?? "";
        return {
          pid: Number(item.pid) || 0,
          name: typeof item.name === "string" ? item.name : "",
          injected: item.injected === true,
          connected: item.connected === true,
          loggedIn: item.loggedIn === true,
          status: typeof item.status === "string" ? item.status : "",
          error: typeof item.error === "string" ? item.error : "",
          uin: uin === 0 ? "" : String(uin ?? "").trim(),
          nickname: typeof account.nickname === "string" ? account.nickname : ""
        };
      }).filter((item) => item.pid > 0);
    },
    async load(pid) {
      const body = await api(`/api/processes/${pid}/load`, { method: "POST" });
      log.info(`\u7ED9 QQ \u8FDB\u7A0B ${pid} \u6CE8\u5165\uFF1A${body.success ? "\u6210\u529F" : body.message || "\u5931\u8D25"}`);
      return { ok: body.success === true, message: body.message || (body.success ? "" : "\u6CE8\u5165\u5931\u8D25") };
    },
    async unload(pid) {
      const body = await api(`/api/processes/${pid}/unload`, { method: "POST" });
      log.info(`\u64A4\u9500 QQ \u8FDB\u7A0B ${pid} \u7684\u6CE8\u5165\uFF1A${body.success ? "\u6210\u529F" : body.message || "\u5931\u8D25"}`);
      return { ok: body.success === true, message: body.message || (body.success ? "" : "\u64A4\u9500\u5931\u8D25") };
    },
    resetToken() {
      token = "";
      tokenAt = 0;
      tokenPassword = "";
    }
  };
}

// src/onebot/snowluma/manager.ts
var START_TIMEOUT = 2e4;
var START_INTERVAL = 500;
function sleep2(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}
function generatePassword() {
  const body = randomBytes(18).toString("base64url").replace(/[-_]/g, "");
  return `Ab${body.slice(0, 16)}#9!`;
}
function pickBotProcess(list, botUin, options = {}) {
  const bot = String(botUin || "").trim();
  const all = [...list];
  const mine = all.filter((item) => item.uin === bot);
  if (mine.length > 1) return { proc: null, reason: "\u6709\u591A\u4E2A\u8FDB\u7A0B\u58F0\u79F0\u662F\u673A\u5668\u4EBA\u53F7\uFF0C\u4E3A\u5B89\u5168\u8D77\u89C1\u4E0D\u6CE8\u5165" };
  const only = mine[0];
  if (only) return { proc: only, reason: "" };
  const skip = new Set((options.exclude ?? []).map(Number));
  const unknown = all.filter((item) => !item.uin && !skip.has(Number(item.pid)));
  if (unknown.length === 1) {
    const [proc] = unknown;
    if (proc) return { proc, reason: "", unverified: true };
  }
  if (unknown.length > 1) {
    return {
      proc: null,
      reason: "SnowLuma \u8BA4\u4E0D\u51FA\u8FD9\u51E0\u4E2A QQ \u8FDB\u7A0B\u767B\u5F55\u7684\u662F\u54EA\u4E2A\u53F7\uFF0C\u4E3A\u5B89\u5168\u8D77\u89C1\u4E0D\u6CE8\u5165\u3002\u53EA\u5F00\u7740\u673A\u5668\u4EBA\u53F7\u90A3\u4E2A QQ \u518D\u70B9\u4E00\u6B21\u300C\u63A5\u5165\u673A\u5668\u4EBA\u53F7\u300D"
    };
  }
  return { proc: null, reason: `\u6CA1\u627E\u5230\u767B\u5F55\u673A\u5668\u4EBA\u53F7 ${bot || "\uFF08\u8FD8\u6CA1\u586B\uFF09"} \u7684 QQ \u8FDB\u7A0B` };
}
function createSnowLumaManager(options) {
  const { dir, port, botQQ, endpoint, log } = options;
  const webui = createSnowLumaWebUi({ port, password: options.password, log });
  let child = null;
  let pending = null;
  let lastAttach = { at: 0, ok: false, message: "" };
  let pendingVerify = null;
  const rejected = /* @__PURE__ */ new Set();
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
      execFile("netstat", ["-ano", "-p", "TCP"], { windowsHide: true }, (error, stdout) => resolve(String(stdout || "")));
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
        log.info("\u5DF2\u4E3A SnowLuma \u63A7\u5236\u53F0\u81EA\u52A8\u751F\u6210\u5BC6\u7801\uFF08\u5B58\u5728\u672C\u673A\u914D\u7F6E\u91CC\uFF0C\u9762\u677F\u4E0A\u80FD\u770B\uFF09");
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
        log.debug(text.slice(0, 400));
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
    log.info(`\u5DF2\u5728\u540E\u53F0\u542F\u52A8 SnowLuma\uFF08pid ${proc.pid ?? "?"}\uFF0C\u4E0D\u5F39\u7A97\u53E3\uFF09`);
    for (let waited = 0; waited < START_TIMEOUT; waited += START_INTERVAL) {
      await sleep2(START_INTERVAL);
      if (await webui.running()) {
        log.info(`SnowLuma \u63A7\u5236\u53F0\u5DF2\u8D77\u6765\uFF08${webui.base()}\uFF09`);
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
  return {
    async running() {
      return alive() || await webui.running() || await probeListening();
    },
    isStarting() {
      return pending !== null;
    },
    start: startOnce,
    processes() {
      return webui.processes();
    },
    async attachBot() {
      const bot = botQQ();
      if (!bot) return record(false, "\u8FD8\u6CA1\u586B\u673A\u5668\u4EBA QQ \u53F7");
      let list;
      try {
        list = await webui.processes();
      } catch (error) {
        return record(false, `\u8BFB\u4E0D\u5230 QQ \u8FDB\u7A0B\u5217\u8868\uFF1A${error.message}`);
      }
      const { proc, reason, unverified } = pickBotProcess(list, bot, { exclude: [...rejected] });
      if (!proc) return record(false, reason);
      if (unverified) pendingVerify = proc.pid;
      const note = unverified ? "\uFF08SnowLuma \u6CA1\u62A5\u8D26\u53F7\uFF0C\u8FDE\u4E0A\u540E\u4F1A\u6838\u5BF9\u662F\u4E0D\u662F\u673A\u5668\u4EBA\u53F7\uFF0C\u4E0D\u662F\u5C31\u7ACB\u523B\u65AD\u5F00\uFF09" : "";
      if (proc.injected && proc.connected) {
        lastAttach = { at: Date.now(), ok: true, message: `\u673A\u5668\u4EBA\u53F7\uFF08pid ${proc.pid}\uFF09\u5DF2\u63A5\u5165${note}` };
        return lastAttach;
      }
      try {
        const result = await webui.load(proc.pid);
        return record(result.ok, result.ok ? `\u5DF2\u7ED9 QQ \u8FDB\u7A0B\uFF08pid ${proc.pid}\uFF09\u6CE8\u5165${note}` : `\u6CE8\u5165\u5931\u8D25\uFF1A${result.message}`);
      } catch (error) {
        return record(false, `\u6CE8\u5165\u5931\u8D25\uFF1A${error.message}`);
      }
    },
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
        rejected.add(pend);
        try {
          undone = (await webui.unload(pend)).ok;
        } catch (error) {
          log.warn("\u64A4\u9500\u6CE8\u5165\u5931\u8D25\uFF1A", error.message);
        }
      }
      const tail = pend === null ? "" : undone ? "\uFF0C\u5E76\u64A4\u9500\u4E86\u6CE8\u5165" : `\uFF1Bpid ${pend} \u7684\u6CE8\u5165\u64A4\u4E0D\u6389\uFF0C\u91CD\u542F\u90A3\u4E2A QQ \u5C31\u6CA1\u4E86`;
      return record(false, `\u8FDE\u4E0A\u7684\u662F ${uin || "\u672A\u77E5\u53F7"}\uFF0C\u4E0D\u662F\u673A\u5668\u4EBA\u53F7 ${bot}\uFF0C\u5DF2\u65AD\u5F00\u4E0D\u7528${tail}`).ok;
    },
    clearRejected() {
      rejected.clear();
    },
    async canLogin() {
      try {
        await webui.login();
        return { ok: true, message: "", code: "" };
      } catch (error) {
        const err = error;
        return { ok: false, message: err.message || "\u767B\u5F55 SnowLuma \u63A7\u5236\u53F0\u5931\u8D25", code: err.code || "" };
      }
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
      for (let i = 0; i < 20 && await webui.running(); i += 1) await sleep2(500);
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
    get webuiUrl() {
      return `${webui.base()}/`;
    }
  };
}

// src/host/control.ts
function createControl(logger) {
  const log = logger.child("core");
  const onebotLog = logger.child("onebot");
  let cfg = loadConfig();
  let state = "stopped";
  let stateDetail = "";
  let login = null;
  let wanted = false;
  let wrongAccount = "";
  let snowlumaRunning = false;
  let probingSnowLuma = false;
  let webuiLogin = { ok: false, message: "", code: "" };
  let webuiCheckedAt = 0;
  function syncSecrets() {
    registerSecret(cfg.gateway.httpToken);
    registerSecret(cfg.gateway.wsToken);
    registerSecret(cfg.snowluma.webuiPassword);
  }
  syncSecrets();
  function autoEndpoint() {
    if (!cfg.snowluma.dir) return { httpUrl: "", wsUrl: "", httpToken: "", wsToken: "", found: false };
    return readOneBotEndpoint(cfg.snowluma.dir, cfg.botQQ);
  }
  function resolveEndpoint() {
    const auto = autoEndpoint();
    const gateway = cfg.gateway;
    const pick = (manual, detected) => manual || detected;
    const endpoint = {
      httpUrl: pick(gateway.httpUrl, auto.httpUrl),
      wsUrl: pick(gateway.wsUrl, auto.wsUrl),
      httpToken: pick(gateway.httpToken, auto.httpToken),
      wsToken: pick(gateway.wsToken, auto.wsToken)
    };
    registerSecret(endpoint.httpToken);
    registerSecret(endpoint.wsToken);
    return { endpoint, auto, manual: Boolean(gateway.httpUrl || gateway.wsUrl) };
  }
  const snowluma = createSnowLumaManager({
    dir: () => cfg.snowluma.dir,
    port: () => cfg.snowluma.webuiPort,
    password: () => cfg.snowluma.webuiPassword,
    botQQ: () => cfg.botQQ,
    endpoint: () => resolveEndpoint().endpoint,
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
    return snowlumaRunning;
  }
  async function refreshWebuiLogin() {
    if (Date.now() - webuiCheckedAt < 8e3) return;
    webuiCheckedAt = Date.now();
    if (!snowlumaRunning) {
      webuiLogin = { ok: false, message: "SnowLuma \u8FD8\u6CA1\u5728\u8FD0\u884C", code: "offline" };
      return;
    }
    webuiLogin = await snowluma.canLogin();
  }
  function problem() {
    const { endpoint, auto } = resolveEndpoint();
    if (login?.mismatch) {
      return `\u8FDE\u4E0A\u7684\u662F ${login.uin}\uFF0C\u4E0D\u662F\u673A\u5668\u4EBA\u53F7 ${cfg.botQQ}\uFF1A\u8BA9\u7F51\u5173\u767B\u5F55\u673A\u5668\u4EBA\u53F7`;
    }
    if (wrongAccount) {
      return `\u4E0A\u4E00\u6B21\u8FDE\u4E0A\u7684\u662F ${wrongAccount}\uFF0C\u4E0D\u662F\u673A\u5668\u4EBA\u53F7 ${cfg.botQQ}\uFF1A\u70B9\u300C\u63A5\u5165\u673A\u5668\u4EBA\u53F7\u300D\u53EA\u628A\u8FD9\u4E2A\u53F7\u6CE8\u5165 SnowLuma`;
    }
    if (!cfg.botQQ) return "\u8FD8\u6CA1\u586B\u673A\u5668\u4EBA QQ \u53F7";
    const inst = detectInstall(cfg.snowluma.dir);
    if (!endpoint.wsUrl) {
      if (!inst.installed) return `\u8FD8\u6CA1\u8FDE\u4E0A\uFF1A${inst.reason}`;
      if (!auto.found) return `SnowLuma \u91CC\u6CA1\u627E\u5230\u673A\u5668\u4EBA\u53F7 ${cfg.botQQ} \u7684 OneBot \u7AEF\u53E3\uFF1A\u786E\u8BA4\u8FD9\u4E2A\u53F7\u5DF2\u767B\u5F55\u5E76\u5728 SnowLuma \u91CC\u63A5\u5165`;
      return "\u8FD8\u6CA1\u586B OneBot \u7684 WS \u5730\u5740";
    }
    if (state === "unconfigured") return "\u6CA1\u6709 WS \u5730\u5740\uFF0C\u6536\u4E0D\u5230\u6D88\u606F";
    return `\u8FDE ${endpoint.wsUrl} \u6CA1\u8FDE\u4E0A\uFF1A\u786E\u8BA4 SnowLuma \u5728\u8FD0\u884C\u3001\u673A\u5668\u4EBA\u53F7\u5DF2\u767B\u5F55`;
  }
  async function checkLogin() {
    try {
      const info = await onebot.call("get_login_info", {}, { timeoutMs: 1e4, retries: 1 });
      if (state !== "connected") return;
      const uin = String(info?.user_id ?? "");
      const nickname = typeof info?.nickname === "string" ? info.nickname : "";
      if (!uin) {
        login = null;
        onebotLog.warn("\u7F51\u5173\u8FDE\u4E0A\u4E86\uFF0C\u4F46\u62FF\u4E0D\u5230\u767B\u5F55\u7684 QQ \u53F7");
        return;
      }
      const mismatch = Boolean(cfg.botQQ) && uin !== cfg.botQQ;
      login = { uin, nickname, mismatch };
      if (!mismatch) {
        onebotLog.info(`\u7F51\u5173\u767B\u5F55\u7684\u53F7\uFF1A${uin}${nickname ? `\uFF08${nickname}\uFF09` : ""}`);
        wrongAccount = "";
        await snowluma.confirmLogin(uin);
        return;
      }
      onebotLog.warn(`\u8FDE\u4E0A\u7684\u662F ${uin}${nickname ? `\uFF08${nickname}\uFF09` : ""}\uFF0C\u4E0D\u662F\u673A\u5668\u4EBA\u53F7 ${cfg.botQQ}`);
      wrongAccount = uin;
      await snowluma.confirmLogin(uin);
      wanted = false;
      onebot.stop();
    } catch (error) {
      onebotLog.warn("\u6838\u5BF9\u767B\u5F55\u7684 QQ \u53F7\u5931\u8D25\uFF1A", error.message);
    }
  }
  const onebot = createOneBotClient({
    endpoint: () => resolveEndpoint().endpoint,
    log: onebotLog,
    onState: (next, detail) => {
      state = next;
      stateDetail = detail || "";
      if (next !== "connected") login = null;
      else void checkLogin();
      log.info(`QQ \u7F51\u5173\uFF1A${next}${detail ? `\uFF08${detail}\uFF09` : ""}`);
    },
    onEvent: (event) => {
      onebotLog.debug(describeEvent(event));
    }
  });
  function status() {
    const { endpoint, auto, manual } = resolveEndpoint();
    const inst = detectInstall(cfg.snowluma.dir);
    void refreshSnowLumaRunning().then(() => refreshWebuiLogin());
    return {
      ok: true,
      state,
      stateDetail,
      botQQ: cfg.botQQ,
      login,
      // 连上了、号也对，就没有问题；否则给一句人话
      problem: state === "connected" && login && !login.mismatch ? "" : problem(),
      endpoint: {
        httpUrl: endpoint.httpUrl,
        wsUrl: endpoint.wsUrl,
        httpTokenSet: Boolean(endpoint.httpToken),
        wsTokenSet: Boolean(endpoint.wsToken),
        manual
      },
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
          loggedIn: webuiLogin.ok,
          message: webuiLogin.message,
          passwordAuto: cfg.snowluma.passwordAuto
        },
        attach: snowluma.lastAttach
      },
      configFile: configFile(),
      downloadPage: DOWNLOAD_PAGE,
      logs: logger.recent(80)
    };
  }
  function connect() {
    const { endpoint } = resolveEndpoint();
    if (!endpoint.httpUrl && !endpoint.wsUrl) {
      log.warn("\u8FD8\u6CA1\u6709\u53EF\u7528\u7684 OneBot \u5730\u5740\uFF0C\u5148\u586B SnowLuma \u76EE\u5F55\u6216\u624B\u52A8\u5730\u5740");
      return { ok: false, message: problem() };
    }
    wanted = true;
    onebot.restart();
    return { ok: true, message: "\u6B63\u5728\u8FDE\u63A5\u2026" };
  }
  function connectIfPossible() {
    const { endpoint } = resolveEndpoint();
    if (endpoint.httpUrl || endpoint.wsUrl) {
      wanted = true;
      onebot.start();
      return;
    }
    log.info("\u8FD8\u6CA1\u6709 OneBot \u5730\u5740\uFF0C\u7B49\u5F85\u5728\u9762\u677F\u91CC\u914D\u7F6E");
  }
  async function autoStartSnowLuma() {
    const inst = detectInstall(cfg.snowluma.dir);
    if (!inst.installed) {
      log.info(`\u6CA1\u81EA\u52A8\u542F\u52A8 SnowLuma\uFF1A${inst.reason}`);
      return;
    }
    if (await snowluma.running()) {
      snowlumaRunning = true;
      log.info("SnowLuma \u5DF2\u7ECF\u5728\u8FD0\u884C\uFF0C\u76F4\u63A5\u8FDE\u7F51\u5173");
      return;
    }
    const result = await snowluma.start();
    snowlumaRunning = result.ok;
    log.info(`\u81EA\u52A8\u542F\u52A8 SnowLuma\uFF1A${result.message}`);
    if (result.ok) connectIfPossible();
  }
  async function snowlumaStart() {
    const result = await snowluma.start();
    snowlumaRunning = result.ok || await snowluma.running();
    if (result.ok) connectIfPossible();
    return result;
  }
  async function snowlumaAttach() {
    const result = await snowluma.attachBot();
    if (result.ok) {
      wrongAccount = "";
      snowluma.clearRejected();
      connect();
    }
    return { ok: result.ok, message: result.message };
  }
  async function snowlumaProcesses() {
    try {
      const list = await snowluma.processes();
      return { ok: true, list, message: list.length ? "" : "SnowLuma \u8FD8\u6CA1\u770B\u5230 QQ \u8FDB\u7A0B\uFF1A\u5148\u628A\u673A\u5668\u4EBA\u53F7\u90A3\u4E2A QQ \u6253\u5F00" };
    } catch (error) {
      return { ok: false, message: error.message, list: [] };
    }
  }
  async function snowlumaResetPassword() {
    const result = await snowluma.resetPassword();
    snowlumaRunning = result.ok || await snowluma.running();
    webuiCheckedAt = 0;
    webuiLogin = { ok: false, message: "", code: "" };
    if (result.ok) connectIfPossible();
    return result;
  }
  function disconnect() {
    wanted = false;
    onebot.stop();
    log.info("\u5DF2\u6309\u8981\u6C42\u65AD\u5F00 QQ \u7F51\u5173");
    return { ok: true, message: "\u5DF2\u65AD\u5F00" };
  }
  function save(patch) {
    const before = JSON.stringify(cfg);
    cfg = saveConfig(mergeConfig(cfg, patch));
    syncSecrets();
    log.info("\u914D\u7F6E\u5DF2\u4FDD\u5B58");
    if (JSON.stringify(cfg) !== before) {
      const { endpoint } = resolveEndpoint();
      if (endpoint.httpUrl || endpoint.wsUrl) connect();
      else if (wanted) {
        wanted = false;
        onebot.stop();
      }
    }
    return { ok: true, config: cfg, status: status() };
  }
  return {
    /**
     * 插件装载时调用：勾了「自动启动」就先把 SnowLuma 拉起来；
     * 配置里已有地址就接着连网关，没有地址就等主人填。
     * @returns 无。
     */
    start() {
      if (cfg.snowluma.autoStart) {
        void autoStartSnowLuma().catch((error) => {
          log.warn("\u81EA\u52A8\u542F\u52A8 SnowLuma \u51FA\u9519\uFF1A", error.message);
        });
      }
      connectIfPossible();
    },
    stop() {
      onebot.stop();
      snowluma.dispose();
    },
    status,
    config() {
      return { ok: true, config: cfg, configFile: configFile() };
    },
    save,
    connect,
    disconnect,
    logs(limit = 200) {
      return { ok: true, logs: logger.recent(limit) };
    },
    checkDir(dir) {
      const inst = detectInstall(typeof dir === "string" ? dir : "");
      return { ok: true, installed: inst.installed, reason: inst.reason, version: inst.version };
    },
    snowlumaStart,
    snowlumaAttach,
    snowlumaProcesses,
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
  route("/connect", () => control.connect());
  route("/disconnect", () => control.disconnect());
  route("/logs", (req) => control.logs(logLimit(req)));
  route("/snowluma/check", (req) => {
    let dir = "";
    try {
      dir = new URL(req.url ?? "/", "http://x").searchParams.get("dir") ?? "";
    } catch {
    }
    return control.checkDir(dir);
  });
  route("/snowluma/start", () => control.snowlumaStart());
  route("/snowluma/attach", () => control.snowlumaAttach());
  route("/snowluma/processes", () => control.snowlumaProcesses());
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
    log.warn("\u5BBF\u4E3B\u6CA1\u6709 webServer \u670D\u52A1\uFF0C\u9762\u677F\u63A5\u53E3\u4E0D\u6CE8\u518C\uFF08\u540E\u53F0\u8FDE\u63A5\u7167\u5E38\uFF09");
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
  }, "luma: QQ \u7F51\u5173\u8FDE\u63A5");
}
export {
  apply,
  inject,
  name
};
//# sourceMappingURL=data:application/json;base64,ewogICJ2ZXJzaW9uIjogMywKICAic291cmNlcyI6IFsic3JjL2NvcmUvbG9nZ2VyLnRzIiwgInNyYy9jb3JlL3N0b3JlLnRzIiwgInNyYy9jb3JlL3JlZGFjdC50cyIsICJzcmMvY29yZS9jb25maWcudHMiLCAic3JjL29uZWJvdC9jbGllbnQudHMiLCAic3JjL29uZWJvdC9ldmVudHMudHMiLCAic3JjL29uZWJvdC9zbm93bHVtYS9kZXRlY3QudHMiLCAic3JjL29uZWJvdC9zbm93bHVtYS9tYW5hZ2VyLnRzIiwgInNyYy9vbmVib3Qvc25vd2x1bWEvd2VidWkudHMiLCAic3JjL2hvc3QvY29udHJvbC50cyIsICJzcmMvaG9zdC9yb3V0ZXMudHMiLCAic3JjL2hvc3QudHMiXSwKICAic291cmNlc0NvbnRlbnQiOiBbIi8vIEx1bWEgXHUwMEI3IFx1NjVFNVx1NUZEN1x1RkYxQVx1NjMwOVx1NTkyOVx1NTE5OVx1NjU4N1x1NEVGNiArIFx1NTE4NVx1NUI1OFx1NzNBRlx1NUY2Mlx1N0YxM1x1NTFCMlx1N0VEOVx1OTc2Mlx1Njc3Rlx1NzcwQlx1MzAwMlx1NjI0MFx1NjcwOVx1NjU4N1x1NjcyQ1x1NTE0OFx1ODEzMVx1NjU0Rlx1MzAwMlxyXG4vL1xyXG4vLyBcdTRFM0FcdTRFQzBcdTRFNDhcdTRFMERcdTc2RjRcdTYzQTUgY29uc29sZS5sb2dcdUZGMUFcdTVCQkZcdTRFM0JcdThERDFcdTU3MjggRFNIIFx1NzY4NCBOb2RlIFx1OEZEQlx1N0EwQlx1OTFDQ1x1RkYwQ1x1OTc2Mlx1Njc3Rlx1ODk4MVx1ODBGRFx1NzcwQlx1NTIzMFx1MzAwQ1x1NTIxQVx1NjI0RFx1NTNEMVx1NzUxRlx1NEU4Nlx1NEVDMFx1NEU0OFx1MzAwRFx1RkYwQ1xyXG4vLyBcdTYyNDBcdTRFRTVcdTVGQzVcdTk4N0JcdTc1NTlcdTRFMDBcdTRFRkRcdTU3MjhcdTUxODVcdTVCNThcdTkxQ0NcdUZGMENcdTc1MzEgL2x1bWEvYXBpL2xvZ3MgXHU4QkZCXHU1MUZBXHU2NzY1XHUzMDAyXHJcblxyXG5pbXBvcnQgeyBhcHBlbmRGaWxlU3luYywgcmVhZGRpclN5bmMsIHN0YXRTeW5jLCB1bmxpbmtTeW5jIH0gZnJvbSAnbm9kZTpmcydcclxuaW1wb3J0IHsgam9pbiB9IGZyb20gJ25vZGU6cGF0aCdcclxuXHJcbmltcG9ydCB7IGRhdGFEaXIsIGVuc3VyZURpciB9IGZyb20gJy4vc3RvcmUuanMnXHJcbmltcG9ydCB7IHJlZGFjdCB9IGZyb20gJy4vcmVkYWN0LmpzJ1xyXG5cclxuLyoqIFx1NjVFNVx1NUZEN1x1N0VBN1x1NTIyQlx1RkYwOFx1NjU3MFx1NTAzQ1x1OEQ4QVx1NTkyN1x1OEQ4QVx1NEUyNVx1OTFDRFx1RkYwQ1x1OTc2Mlx1Njc3Rlx1NjMwOVx1N0VBN1x1NTIyQlx1OEZDN1x1NkVFNFx1NjVGNlx1NzUyOFx1RkYwOVx1MzAwMiAqL1xyXG5leHBvcnQgdHlwZSBMb2dMZXZlbCA9ICdkZWJ1ZycgfCAnaW5mbycgfCAnd2FybicgfCAnZXJyb3InXHJcblxyXG4vKiogXHU0RTAwXHU2NzYxXHU2NUU1XHU1RkQ3XHVGRjFBXHU5NzYyXHU2NzdGXHU1MzlGXHU2ODM3XHU1QzU1XHU3OTNBXHVGRjBDXHU0RTBEXHU1MThEXHU4OUUzXHU2NzkwXHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgTG9nRW50cnkge1xyXG4gIC8qKiBcdTZCRUJcdTc5RDJcdTY1RjZcdTk1RjRcdTYyMzNcdTMwMDIgKi9cclxuICB0OiBudW1iZXJcclxuICAvKiogXHU1REYyXHU2ODNDXHU1RjBGXHU1MzE2XHU3Njg0IEhIOm1tOnNzXHUzMDAyICovXHJcbiAgdGltZTogc3RyaW5nXHJcbiAgbGV2ZWw6IExvZ0xldmVsXHJcbiAgLyoqIFx1Njc2NVx1NkU5MFx1NjgwN1x1N0I3RVx1RkYxQWNvcmUgLyBvbmVib3QgLyBzbm93bHVtYVx1MzAwMiAqL1xyXG4gIGFyZWE6IHN0cmluZ1xyXG4gIC8qKiBcdTVERjJcdTgxMzFcdTY1NEZcdTc2ODRcdTZCNjNcdTY1ODdcdTMwMDIgKi9cclxuICB0ZXh0OiBzdHJpbmdcclxufVxyXG5cclxuLyoqIFx1OTc2Mlx1NTQxMVx1NjdEMFx1NEUyQVx1NTMzQVx1NTdERlx1NzY4NFx1NjVFNVx1NUZEN1x1NTFGQVx1NTNFM1x1RkYwOGxvZ2dlci5jaGlsZCguLi4pIFx1NzY4NFx1OEZENFx1NTZERVx1NTAzQ1x1RkYwOVx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIExvZ1Npbmsge1xyXG4gIGRlYnVnKC4uLmFyZ3M6IHVua25vd25bXSk6IHZvaWRcclxuICBpbmZvKC4uLmFyZ3M6IHVua25vd25bXSk6IHZvaWRcclxuICB3YXJuKC4uLmFyZ3M6IHVua25vd25bXSk6IHZvaWRcclxuICBlcnJvciguLi5hcmdzOiB1bmtub3duW10pOiB2b2lkXHJcbn1cclxuXHJcbi8qKiBcdTY1RTVcdTVGRDdcdTU2NjhcdUZGMUFcdThEMUZcdThEMjNcdTUxOTlcdTY1ODdcdTRFRjZcdTMwMDFcdTc1NTlcdTdGMTNcdTUxQjJcdTMwMDFcdThGNkNcdTUzRDFcdTdFRDkgRFNIIFx1ODFFQVx1NURGMVx1NzY4NCBsb2dnZXJcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBMb2dnZXIge1xyXG4gIC8qKiBcdTUzRDZcdTRFMDBcdTRFMkFcdTVFMjZcdTUzM0FcdTU3REZcdTY4MDdcdTdCN0VcdTc2ODRcdTY1RTVcdTVGRDdcdTUxRkFcdTUzRTNcdTMwMDIgKi9cclxuICBjaGlsZChhcmVhOiBzdHJpbmcpOiBMb2dTaW5rXHJcbiAgLyoqIFx1NTNENlx1NjcwMFx1OEZEMVx1NzY4NFx1ODJFNVx1NUU3Mlx1Njc2MVx1RkYwOFx1NjVCMFx1NzY4NFx1NTcyOFx1NTQwRVx1RkYwOVx1MzAwMiAqL1xyXG4gIHJlY2VudChsaW1pdD86IG51bWJlcik6IExvZ0VudHJ5W11cclxufVxyXG5cclxuLyoqIERTSCBcdTVCQkZcdTRFM0IgbG9nZ2VyIFx1NzY4NFx1NjcwMFx1NUMwRlx1NUY2Mlx1NjAwMVx1RkYwOFx1NkNBMVx1NjcwOVx1NEU1Rlx1NEUwRFx1NUY3MVx1NTRDRFx1NjNEMlx1NEVGNlx1NjVFNVx1NUZEN1x1RkYwOVx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIERzaExvZ2dlckhvc3Qge1xyXG4gIGxvZ2dlcj86IHtcclxuICAgIGluZm8/KG1lc3NhZ2U6IHN0cmluZyk6IHZvaWRcclxuICAgIHdhcm4/KG1lc3NhZ2U6IHN0cmluZyk6IHZvaWRcclxuICAgIGVycm9yPyhtZXNzYWdlOiBzdHJpbmcpOiB2b2lkXHJcbiAgfVxyXG59XHJcblxyXG4vKiogXHU1MTg1XHU1QjU4XHU5MUNDXHU0RkREXHU3NTU5XHU1OTFBXHU1QzExXHU2NzYxXHU3RUQ5XHU5NzYyXHU2NzdGXHUzMDAyICovXHJcbmNvbnN0IFJJTkdfU0laRSA9IDUwMFxyXG5jb25zdCBMRVZFTFM6IHJlYWRvbmx5IExvZ0xldmVsW10gPSBbJ2RlYnVnJywgJ2luZm8nLCAnd2FybicsICdlcnJvciddXHJcblxyXG4vKipcclxuICogXHU2MjhBXHU0RUZCXHU2MTBGXHU1M0MyXHU2NTcwXHU2MkZDXHU2MjEwXHU0RTAwXHU4ODRDXHU2NTg3XHU2NzJDXHVGRjFBRXJyb3IgXHU1M0Q2IG1lc3NhZ2VcdUZGMENcdTVCRjlcdThDNjFcdThENzAgSlNPTlx1MzAwMlxyXG4gKiBAcGFyYW0gdmFsdWUgXHU1MzU1XHU0RTJBXHU1M0MyXHU2NTcwXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NTNFRlx1NzZGNFx1NjNBNVx1NTE5OVx1OEZEQlx1NjVFNVx1NUZEN1x1NzY4NFx1NUI1N1x1N0IyNlx1NEUzMlx1MzAwMlxyXG4gKi9cclxuZnVuY3Rpb24gZm9ybWF0KHZhbHVlOiB1bmtub3duKTogc3RyaW5nIHtcclxuICBpZiAodmFsdWUgaW5zdGFuY2VvZiBFcnJvcikgcmV0dXJuIHZhbHVlLm1lc3NhZ2VcclxuICBpZiAodHlwZW9mIHZhbHVlID09PSAnc3RyaW5nJykgcmV0dXJuIHZhbHVlXHJcbiAgdHJ5IHtcclxuICAgIHJldHVybiBKU09OLnN0cmluZ2lmeSh2YWx1ZSlcclxuICB9IGNhdGNoIHtcclxuICAgIHJldHVybiBTdHJpbmcodmFsdWUpXHJcbiAgfVxyXG59XHJcblxyXG4vKipcclxuICogXHU1MjFCXHU1RUZBXHU2NUU1XHU1RkQ3XHU1NjY4XHUzMDAyXHJcbiAqIEBwYXJhbSBvcHRpb25zLmRzaCBEU0ggXHU1QkJGXHU0RTNCXHU0RTBBXHU0RTBCXHU2NTg3XHVGRjA4XHU2NzA5IGxvZ2dlciBcdTVDMzFcdTU0MENcdTZCNjVcdThGNkNcdTRFMDBcdTRFRkRcdThGQzdcdTUzQkJcdUZGMENcdTY1QjlcdTRGQkZcdTU3MjggRFNIIFx1N0VDOFx1N0FFRlx1OTFDQ1x1NzcwQlx1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gb3B0aW9ucy5yZXRhaW5EYXlzIFx1NjVFNVx1NUZEN1x1NjU4N1x1NEVGNlx1NEZERFx1NzU1OVx1NTkyOVx1NjU3MFx1RkYwQ1x1OEQ4NVx1NjcxRlx1NTcyOFx1NEUwQlx1NkIyMVx1NTE5OVx1NjVFNVx1NUZEN1x1NjVGNlx1NkUwNVx1NzQwNlx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTY1RTVcdTVGRDdcdTU2NjhcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBjcmVhdGVMb2dnZXIob3B0aW9uczogeyBkc2g/OiBEc2hMb2dnZXJIb3N0OyByZXRhaW5EYXlzPzogbnVtYmVyIH0gPSB7fSk6IExvZ2dlciB7XHJcbiAgY29uc3QgcmV0YWluRGF5cyA9IG9wdGlvbnMucmV0YWluRGF5cyA/PyAxNFxyXG4gIGNvbnN0IHJpbmc6IExvZ0VudHJ5W10gPSBbXVxyXG4gIGxldCBsYXN0Q2xlYW51cCA9IDBcclxuXHJcbiAgLyoqXHJcbiAgICogXHU1MjIwXHU2Mzg5XHU4RDg1XHU4RkM3XHU0RkREXHU3NTU5XHU1OTI5XHU2NTcwXHU3Njg0XHU2NUU1XHU1RkQ3XHU2NTg3XHU0RUY2XHVGRjA4XHU2NzAwXHU1OTFBIDYgXHU1QzBGXHU2NUY2XHU1MDVBXHU0RTAwXHU2QjIxXHVGRjA5XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gY2xlYW51cCgpOiB2b2lkIHtcclxuICAgIGNvbnN0IG5vdyA9IERhdGUubm93KClcclxuICAgIGlmIChub3cgLSBsYXN0Q2xlYW51cCA8IDYgKiAzNjAwXzAwMCkgcmV0dXJuXHJcbiAgICBsYXN0Q2xlYW51cCA9IG5vd1xyXG4gICAgY29uc3QgZGlyID0gZW5zdXJlRGlyKGRhdGFEaXIoJ2xvZ3MnKSlcclxuICAgIHRyeSB7XHJcbiAgICAgIGZvciAoY29uc3QgbmFtZSBvZiByZWFkZGlyU3luYyhkaXIpKSB7XHJcbiAgICAgICAgY29uc3QgcGF0aCA9IGpvaW4oZGlyLCBuYW1lKVxyXG4gICAgICAgIGlmIChub3cgLSBzdGF0U3luYyhwYXRoKS5tdGltZU1zID4gcmV0YWluRGF5cyAqIDg2NDAwXzAwMCkgdW5saW5rU3luYyhwYXRoKVxyXG4gICAgICB9XHJcbiAgICB9IGNhdGNoIHtcclxuICAgICAgLy8gXHU2RTA1XHU3NDA2XHU1OTMxXHU4RDI1XHU0RTBEXHU1RjcxXHU1NENEXHU1MTk5XHU2NUU1XHU1RkQ3XHJcbiAgICB9XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTUxOTlcdTRFMDBcdTY3NjFcdTY1RTVcdTVGRDdcdUZGMUFcdTgxMzFcdTY1NEYgXHUyMTkyIFx1OEZEQlx1NzNBRlx1NUY2Mlx1N0YxM1x1NTFCMiBcdTIxOTIgXHU4RkZEXHU1MkEwXHU2NTg3XHU0RUY2IFx1MjE5MiBcdThGNkNcdTdFRDkgRFNIXHUzMDAyXHJcbiAgICogQHBhcmFtIGxldmVsIFx1N0VBN1x1NTIyQlx1MzAwMlxyXG4gICAqIEBwYXJhbSBhcmVhIFx1NTMzQVx1NTdERlx1NjgwN1x1N0I3RVx1MzAwMlxyXG4gICAqIEBwYXJhbSBtZXNzYWdlIFx1NjcyQVx1ODEzMVx1NjU0Rlx1NzY4NFx1NkI2M1x1NjU4N1x1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NTE5OVx1NTE2NVx1NzY4NFx1OTBBM1x1Njc2MVx1OEJCMFx1NUY1NVx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIHdyaXRlKGxldmVsOiBMb2dMZXZlbCwgYXJlYTogc3RyaW5nLCBtZXNzYWdlOiBzdHJpbmcpOiBMb2dFbnRyeSB7XHJcbiAgICBjb25zdCB0ZXh0ID0gcmVkYWN0KG1lc3NhZ2UpXHJcbiAgICBjb25zdCBub3cgPSBuZXcgRGF0ZSgpXHJcbiAgICBjb25zdCBwYWQgPSAobjogbnVtYmVyKTogc3RyaW5nID0+IFN0cmluZyhuKS5wYWRTdGFydCgyLCAnMCcpXHJcbiAgICBjb25zdCBkYXkgPSBgJHtub3cuZ2V0RnVsbFllYXIoKX0tJHtwYWQobm93LmdldE1vbnRoKCkgKyAxKX0tJHtwYWQobm93LmdldERhdGUoKSl9YFxyXG4gICAgY29uc3QgdGltZSA9IGAke3BhZChub3cuZ2V0SG91cnMoKSl9OiR7cGFkKG5vdy5nZXRNaW51dGVzKCkpfToke3BhZChub3cuZ2V0U2Vjb25kcygpKX1gXHJcbiAgICBjb25zdCBlbnRyeTogTG9nRW50cnkgPSB7IHQ6IG5vdy5nZXRUaW1lKCksIHRpbWUsIGxldmVsLCBhcmVhLCB0ZXh0IH1cclxuICAgIHJpbmcucHVzaChlbnRyeSlcclxuICAgIGlmIChyaW5nLmxlbmd0aCA+IFJJTkdfU0laRSkgcmluZy5zaGlmdCgpXHJcbiAgICB0cnkge1xyXG4gICAgICBhcHBlbmRGaWxlU3luYyhqb2luKGVuc3VyZURpcihkYXRhRGlyKCdsb2dzJykpLCBgbHVtYS0ke2RheX0ubG9nYCksIGAke2RheX0gJHt0aW1lfSBbJHtsZXZlbH1dIFske2FyZWF9XSAke3RleHR9XFxuYCwgJ3V0ZjgnKVxyXG4gICAgfSBjYXRjaCB7XHJcbiAgICAgIC8vIFx1NzhDMVx1NzZEOFx1NkVFMSAvIFx1Njc0M1x1OTY1MFx1NEUwRFx1OERCM1x1NjVGNlx1NTNFQVx1NzU1OVx1NTE4NVx1NUI1OFx1OTFDQ1x1NzY4NFxyXG4gICAgfVxyXG4gICAgdHJ5IHtcclxuICAgICAgY29uc3QgaG9zdCA9IG9wdGlvbnMuZHNoPy5sb2dnZXJcclxuICAgICAgY29uc3QgbGluZSA9IGBsdW1hWyR7YXJlYX1dOiAke3RleHR9YFxyXG4gICAgICBpZiAobGV2ZWwgPT09ICdlcnJvcicpIGhvc3Q/LmVycm9yPy4obGluZSlcclxuICAgICAgZWxzZSBpZiAobGV2ZWwgPT09ICd3YXJuJykgaG9zdD8ud2Fybj8uKGxpbmUpXHJcbiAgICAgIGVsc2UgaWYgKGxldmVsID09PSAnaW5mbycpIGhvc3Q/LmluZm8/LihsaW5lKVxyXG4gICAgfSBjYXRjaCB7XHJcbiAgICAgIC8vIERTSCBsb2dnZXIgXHU1RjYyXHU3MkI2XHU1M0Q4XHU0RTg2XHU0RTVGXHU0RTBEXHU1RjcxXHU1NENEXHU2NzJDXHU2M0QyXHU0RUY2XHU2NUU1XHU1RkQ3XHJcbiAgICB9XHJcbiAgICBjbGVhbnVwKClcclxuICAgIHJldHVybiBlbnRyeVxyXG4gIH1cclxuXHJcbiAgcmV0dXJuIHtcclxuICAgIGNoaWxkKGFyZWE6IHN0cmluZyk6IExvZ1Npbmsge1xyXG4gICAgICBjb25zdCBzaW5rID0ge30gYXMgTG9nU2lua1xyXG4gICAgICBmb3IgKGNvbnN0IGxldmVsIG9mIExFVkVMUykge1xyXG4gICAgICAgIHNpbmtbbGV2ZWxdID0gKC4uLmFyZ3M6IHVua25vd25bXSk6IHZvaWQgPT4ge1xyXG4gICAgICAgICAgd3JpdGUobGV2ZWwsIGFyZWEsIGFyZ3MubWFwKGZvcm1hdCkuam9pbignICcpKVxyXG4gICAgICAgIH1cclxuICAgICAgfVxyXG4gICAgICByZXR1cm4gc2lua1xyXG4gICAgfSxcclxuICAgIHJlY2VudChsaW1pdCA9IDIwMCk6IExvZ0VudHJ5W10ge1xyXG4gICAgICByZXR1cm4gcmluZy5zbGljZSgtbGltaXQpXHJcbiAgICB9LFxyXG4gIH1cclxufVxyXG4iLCAiLy8gTHVtYSBcdTAwQjcgXHU2NTcwXHU2MzZFXHU3NkVFXHU1RjU1XHU0RTBFIEpTT04gXHU4QkZCXHU1MTk5XHVGRjA4XHU2NzJDXHU1QzQyXHU0RTBEXHU0RjlEXHU4RDU2XHU0RUZCXHU0RjU1IERTSCAvIE9uZUJvdCBcdTRFRTNcdTc4MDFcdUZGMDlcclxuLy9cclxuLy8gXHU2MjQwXHU2NzA5XHU4NDNEXHU3NkQ4XHU3Njg0XHU0RTFDXHU4OTdGXHU5MEZEXHU2NTNFICVVU0VSUFJPRklMRSVcXC5kc2hcXHBsdWdpbnMtZGF0YVxcbHVtYVxcIFx1NEUwQlx1RkYwQ1x1OTFDRFx1ODhDNVx1NTM0N1x1N0VBN1x1NEUwRFx1NEUyMlx1MzAwMlxyXG4vLyBcdTUxOTlcdTY1ODdcdTRFRjZcdTRFMDBcdTVGOEJcdTMwMENcdTUxNDhcdTUxOTlcdTRFMzRcdTY1RjZcdTY1ODdcdTRFRjZcdTUxOERcdTY1MzlcdTU0MERcdTMwMERcdUZGMENcdTkwN0ZcdTUxNERcdThGREJcdTdBMEJcdTg4QUJcdTVGM0FcdTY3NDBcdTY1RjZcdTc1NTlcdTRFMEJcdTUzNEFcdTYyMkEgSlNPTlx1MzAwMlxyXG5cclxuaW1wb3J0IHsgZXhpc3RzU3luYywgbWtkaXJTeW5jLCByZWFkRmlsZVN5bmMsIHJlbmFtZVN5bmMsIHdyaXRlRmlsZVN5bmMgfSBmcm9tICdub2RlOmZzJ1xyXG5pbXBvcnQgeyBob21lZGlyIH0gZnJvbSAnbm9kZTpvcydcclxuaW1wb3J0IHsgZGlybmFtZSwgam9pbiB9IGZyb20gJ25vZGU6cGF0aCdcclxuXHJcbmV4cG9ydCB7IGV4aXN0c1N5bmMgfVxyXG5cclxuLyoqXHJcbiAqIERTSCBcdTRFM0JcdTc2RUVcdTVGNTVcdUZGMUFcdTRGMThcdTUxNDhcdThCRkJcdTczQUZcdTU4ODNcdTUzRDhcdTkxQ0YgRFNIX0hPTUVcdUZGMENcdTU0MjZcdTUyMTlcdTc1Mjggfi8uZHNoXHUzMDAyXHJcbiAqIEByZXR1cm5zIERTSCBcdTY1NzBcdTYzNkVcdTY4MzlcdTc2RUVcdTVGNTVcdTc2ODRcdTdFRERcdTVCRjlcdThERUZcdTVGODRcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBkc2hIb21lKCk6IHN0cmluZyB7XHJcbiAgcmV0dXJuIHByb2Nlc3MuZW52LkRTSF9IT01FIHx8IGpvaW4oaG9tZWRpcigpLCAnLmRzaCcpXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTYzRDJcdTRFRjZcdTY1NzBcdTYzNkVcdTc2RUVcdTVGNTVcdUZGMUFcdTlFRDhcdThCQTQgfi8uZHNoL3BsdWdpbnMtZGF0YS9sdW1hL1x1RkYwQ1x1NTNFRlx1NzUyOCBMVU1BX0RBVEFfRElSIFx1ODk4Nlx1NzZENlx1RkYwOFx1NkQ0Qlx1OEJENVx1NzUyOFx1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gcGFydHMgXHU0RjlEXHU2QjIxXHU2MkZDXHU1NzI4XHU2NTcwXHU2MzZFXHU3NkVFXHU1RjU1XHU1NDBFXHU5NzYyXHU3Njg0XHU1QjUwXHU4REVGXHU1Rjg0XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NjJGQ1x1NTk3RFx1NzY4NFx1N0VERFx1NUJGOVx1OERFRlx1NUY4NFx1RkYwOFx1NEUwRFx1NEZERFx1OEJDMVx1NUI1OFx1NTcyOFx1RkYwOVx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIGRhdGFEaXIoLi4ucGFydHM6IHN0cmluZ1tdKTogc3RyaW5nIHtcclxuICBjb25zdCBiYXNlID0gcHJvY2Vzcy5lbnYuTFVNQV9EQVRBX0RJUiB8fCBqb2luKGRzaEhvbWUoKSwgJ3BsdWdpbnMtZGF0YScsICdsdW1hJylcclxuICByZXR1cm4gam9pbihiYXNlLCAuLi5wYXJ0cylcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1OTE0RFx1N0Y2RVx1NjU4N1x1NEVGNlx1OERFRlx1NUY4NFx1RkYxQX4vLmRzaC9wbHVnaW5zLWRhdGEvbHVtYS9jb25maWcuanNvblx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTdFRERcdTVCRjlcdThERUZcdTVGODRcdUZGMDhcdTRFMERcdTRGRERcdThCQzFcdTVCNThcdTU3MjhcdUZGMDlcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBjb25maWdGaWxlKCk6IHN0cmluZyB7XHJcbiAgcmV0dXJuIGRhdGFEaXIoJ2NvbmZpZy5qc29uJylcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1Nzg2RVx1NEZERFx1NzZFRVx1NUY1NVx1NUI1OFx1NTcyOFx1RkYwOFx1OTAxMlx1NUY1Mlx1NTIxQlx1NUVGQVx1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gcGF0aCBcdTc2RUVcdTY4MDdcdTc2RUVcdTVGNTVcdTMwMDJcclxuICogQHJldHVybnMgXHU1NDBDXHU0RTAwXHU0RTJBXHU4REVGXHU1Rjg0XHVGRjBDXHU2NUI5XHU0RkJGXHU5NEZFXHU1RjBGXHU0RjdGXHU3NTI4XHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gZW5zdXJlRGlyKHBhdGg6IHN0cmluZyk6IHN0cmluZyB7XHJcbiAgbWtkaXJTeW5jKHBhdGgsIHsgcmVjdXJzaXZlOiB0cnVlIH0pXHJcbiAgcmV0dXJuIHBhdGhcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1OEJGQiBKU09OIFx1NjU4N1x1NEVGNlx1RkYxQlx1NjU4N1x1NEVGNlx1NEUwRFx1NUI1OFx1NTcyOFx1MzAwMVx1NTE4NVx1NUJCOVx1NTc0Rlx1NjM4OVx1MzAwMVx1NUI1N1x1NkJCNVx1N0M3Qlx1NTc4Qlx1NEUwRFx1NUJGOVx1OTBGRFx1OTAwMFx1NTZERSBmYWxsYmFja1x1RkYwQ1x1NEUwRFx1NjI5Qlx1NUYwMlx1NUUzOFx1MzAwMlxyXG4gKiBAcGFyYW0gZmlsZSBcdTY1ODdcdTRFRjZcdTdFRERcdTVCRjlcdThERUZcdTVGODRcdTMwMDJcclxuICogQHBhcmFtIGZhbGxiYWNrIFx1OUVEOFx1OEJBNFx1NTAzQ1x1RkYwOFx1NEYyMFx1NTFGRFx1NjU3MFx1NTIxOVx1NkJDRlx1NkIyMVx1NzNCMFx1N0I5N1x1RkYwOVx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTg5RTNcdTY3OTBcdTUxRkFcdTc2ODRcdTUwM0NcdTYyMTYgZmFsbGJhY2tcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiByZWFkSnNvbjxUPihmaWxlOiBzdHJpbmcsIGZhbGxiYWNrOiBUKTogVCB7XHJcbiAgdHJ5IHtcclxuICAgIGxldCB0ZXh0ID0gcmVhZEZpbGVTeW5jKGZpbGUsICd1dGY4JylcclxuICAgIGlmICh0ZXh0LmNoYXJDb2RlQXQoMCkgPT09IDB4ZmVmZikgdGV4dCA9IHRleHQuc2xpY2UoMSlcclxuICAgIHJldHVybiBKU09OLnBhcnNlKHRleHQpIGFzIFRcclxuICB9IGNhdGNoIHtcclxuICAgIHJldHVybiBmYWxsYmFja1xyXG4gIH1cclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NTE5OSBKU09OIFx1NjU4N1x1NEVGNlx1RkYwOFVURi04XHUzMDAxMiBcdTdBN0FcdTY4M0NcdTdGMjlcdThGREJcdTMwMDFcdTUxNDhcdTUxOTlcdTRFMzRcdTY1RjZcdTY1ODdcdTRFRjZcdTUxOERcdTY1MzlcdTU0MERcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIGZpbGUgXHU2NTg3XHU0RUY2XHU3RUREXHU1QkY5XHU4REVGXHU1Rjg0XHVGRjBDXHU3MjM2XHU3NkVFXHU1RjU1XHU0RjFBXHU4MUVBXHU1MkE4XHU1MjFCXHU1RUZBXHUzMDAyXHJcbiAqIEBwYXJhbSB2YWx1ZSBcdTRFRkJcdTYxMEZcdTUzRUZcdTVFOEZcdTUyMTdcdTUzMTZcdTUwM0NcdTMwMDJcclxuICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gd3JpdGVKc29uKGZpbGU6IHN0cmluZywgdmFsdWU6IHVua25vd24pOiB2b2lkIHtcclxuICBlbnN1cmVEaXIoZGlybmFtZShmaWxlKSlcclxuICBjb25zdCB0bXAgPSBgJHtmaWxlfS50bXAtJHtwcm9jZXNzLnBpZH1gXHJcbiAgd3JpdGVGaWxlU3luYyh0bXAsIEpTT04uc3RyaW5naWZ5KHZhbHVlLCBudWxsLCAyKSwgJ3V0ZjgnKVxyXG4gIHJlbmFtZVN5bmModG1wLCBmaWxlKVxyXG59XHJcbiIsICIvLyBMdW1hIFx1MDBCNyBcdTgxMzFcdTY1NEZcdUZGMUF0b2tlblx1MzAwMVx1NUJDNlx1NzgwMVx1MzAwMUNvb2tpZSBcdTRFMERcdThCQjhcdTUzOUZcdTY4MzdcdTUxRkFcdTczQjBcdTU3MjhcdTY1RTVcdTVGRDdcdTU0OENcdTk3NjJcdTY3N0ZcdTYzQTVcdTUzRTNcdTkxQ0NcdTMwMDJcclxuXHJcbi8qKiBcdTU2RkFcdTVCOUFcdTg5QzRcdTUyMTlcdUZGMUFcdTVFMzhcdTg5QzFcdTc2ODRcdTMwMENcdTc3MEJcdThENzdcdTY3NjVcdTVDMzFcdTY2MkZcdTVCQzZcdTk0QTVcdTMwMERcdTc2ODRcdTUxOTlcdTZDRDVcdUZGMENcdTRFMDBcdTVGOEJcdTYyQjlcdTYyMTAgKioqXHUzMDAyICovXHJcbmNvbnN0IFBBVFRFUk5TOiBSZWFkb25seUFycmF5PHJlYWRvbmx5IFtSZWdFeHAsIHN0cmluZ10+ID0gW1xyXG4gIC8vIEF1dGhvcml6YXRpb246IEJlYXJlciB4eHhcdUZGMDhcdTg5ODFcdTUxNDhcdTRFOEVcdTRFMEJcdTk3NjJcdTc2ODQga2V5PXZhbHVlXHVGRjBDXHU1NDI2XHU1MjE5XHU1M0VBXHU1MjY5IFwiQmVhcmVyXCIgXHU4OEFCXHU2MkI5XHU2Mzg5XHVGRjA5XHJcbiAgWy8oQXV0aG9yaXphdGlvbltcIiddP1xccypbOj1dXFxzKltcIiddPykoPzpCZWFyZXJcXHMrKT9bQS1aYS16MC05Ll9+Ky89LV17OCx9L2dpLCAnJDEqKionXSxcclxuICAvLyBrZXk9dmFsdWUgLyBrZXk6IHZhbHVlXHJcbiAgWy8oKD86YWNjZXNzW18tXT90b2tlbnx0b2tlbnxwYXNzd29yZHxwYXNzd2R8cHdkfHNlY3JldHxhcGlbXy1dP2tleXxjb29raWV8YXV0aG9yaXphdGlvbilbXCInXT9cXHMqWzo9XVxccypbXCInXT8pKFteXFxzXCInLDsmXXs0LH0pL2dpLCAnJDEqKionXSxcclxuICAvLyBCZWFyZXIgeHh4XHJcbiAgWy8oQmVhcmVyXFxzKylbQS1aYS16MC05Ll9+Ky89LV17OCx9L2csICckMSoqKiddLFxyXG4gIC8vIHNrLSBcdTVGMDBcdTU5MzRcdTc2ODRcdTVCQzZcdTk0QTVcclxuICBbL1xcYnNrLVtBLVphLXowLTlfLV17MTYsfVxcYi9nLCAnc2stKioqJ10sXHJcbiAgLy8gVVJMIFx1NjdFNVx1OEJFMlx1NTNDMlx1NjU3MFx1OTFDQ1x1NzY4NCB0b2tlblxyXG4gIFsvKFs/Jl0oPzp0b2tlbnxhY2Nlc3NfdG9rZW58a2V5KT0pW14mXFxzXSsvZ2ksICckMSoqKiddLFxyXG5dXHJcblxyXG4vKiogXHU4RkQwXHU4ODRDXHU2NUY2XHU3NjdCXHU4QkIwXHU3Njg0XHU2NTRGXHU2MTFGXHU1MDNDXHVGRjA4XHU2QkQ0XHU1OTgyXHU1RjUzXHU1MjREIE9uZUJvdCB0b2tlblx1RkYwOVx1RkYxQVx1NTFGQVx1NzNCMFx1NUMzMVx1NjU3NFx1NkJCNVx1NjZGRlx1NjM2Mlx1MzAwMiAqL1xyXG5jb25zdCBrbm93biA9IG5ldyBTZXQ8c3RyaW5nPigpXHJcblxyXG4vKipcclxuICogXHU3NjdCXHU4QkIwXHU0RTAwXHU0RTJBXHU2NTRGXHU2MTFGXHU1MDNDXHVGRjBDXHU0RTRCXHU1NDBFXHU2MjQwXHU2NzA5XHU2NUU1XHU1RkQ3IC8gXHU2M0E1XHU1M0UzXHU2NTg3XHU2NzJDXHU5MUNDXHU1MUZBXHU3M0IwXHU1QjgzXHU5MEZEXHU0RjFBXHU4OEFCXHU2MkI5XHU2Mzg5XHUzMDAyXHJcbiAqIEBwYXJhbSB2YWx1ZSBcdTY1NEZcdTYxMUZcdTUwM0NcdUZGMUJcdTc3RURcdTRFOEUgNiBcdTVCNTdcdTdCMjZcdTc2ODRcdTRFMERcdTc2N0JcdThCQjBcdUZGMDhcdTU5MkFcdTVCQjlcdTY2MTNcdThCRUZcdTRGMjRcdTZCNjNcdTVFMzhcdTY1ODdcdTY3MkNcdUZGMDlcdTMwMDJcclxuICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gcmVnaXN0ZXJTZWNyZXQodmFsdWU6IHVua25vd24pOiB2b2lkIHtcclxuICBjb25zdCB0ZXh0ID0gU3RyaW5nKHZhbHVlID8/ICcnKVxyXG4gIGlmICh0ZXh0Lmxlbmd0aCA+PSA2KSBrbm93bi5hZGQodGV4dClcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NjI4QVx1NEUwMFx1NkJCNVx1NjU4N1x1NjcyQ1x1OTFDQ1x1NURGMlx1NzdFNVx1NzY4NFx1NjU0Rlx1NjExRlx1NTAzQ1x1MzAwMVx1NUUzOFx1ODlDMVx1NUJDNlx1OTRBNVx1NTE5OVx1NkNENVx1NTE2OFx1OTBFOFx1NjZGRlx1NjM2Mlx1NjIxMCAqKipcdTMwMDJcclxuICogQHBhcmFtIHRleHQgXHU1MzlGXHU1OUNCXHU2NTg3XHU2NzJDXHVGRjA4XHU0RUZCXHU2MTBGXHU3QzdCXHU1NzhCXHVGRjBDXHU1MTg1XHU5MEU4XHU4RjZDXHU1QjU3XHU3QjI2XHU0RTMyXHVGRjA5XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1ODEzMVx1NjU0Rlx1NTQwRVx1NzY4NFx1NjU4N1x1NjcyQ1x1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIHJlZGFjdCh0ZXh0OiB1bmtub3duKTogc3RyaW5nIHtcclxuICBsZXQgb3V0ID0gU3RyaW5nKHRleHQgPz8gJycpXHJcbiAgZm9yIChjb25zdCB2YWx1ZSBvZiBrbm93bikge1xyXG4gICAgaWYgKHZhbHVlICYmIG91dC5pbmNsdWRlcyh2YWx1ZSkpIG91dCA9IG91dC5zcGxpdCh2YWx1ZSkuam9pbignKioqJylcclxuICB9XHJcbiAgZm9yIChjb25zdCBbcmUsIHJlcF0gb2YgUEFUVEVSTlMpIG91dCA9IG91dC5yZXBsYWNlKHJlLCByZXApXHJcbiAgcmV0dXJuIG91dFxyXG59XHJcbiIsICIvLyBMdW1hIFx1MDBCNyBcdTkxNERcdTdGNkVcdThCRkJcdTUxOTlcdUZGMUFcdTlFRDhcdThCQTRcdTUwM0NcdTMwMDFcdTdDN0JcdTU3OEJcdTY1MzZcdTdBODRcdTMwMDFcdTU0MDhcdTVFNzZcdTk3NjJcdTY3N0ZcdTYzRDBcdTRFQTRcdTc2ODRcdTg4NjVcdTRFMDFcdTMwMDJcclxuLy9cclxuLy8gXHU0RTBEXHU1MDVBIHpvZFx1RkYxQVx1NUI1N1x1NkJCNVx1NUMzMVx1OTBBM1x1NEU0OFx1NTFFMFx1NEUyQVx1RkYwQ1x1NjI0Qlx1NTE5OVx1NjUzNlx1N0E4NFx1NTFGRFx1NjU3MFx1NURGMlx1N0VDRlx1NTkxRlx1NzUyOFx1RkYwQ1x1NEU1Rlx1OTA3Rlx1NTE0RFx1NUYxNVx1NTE2NVx1OEZEMFx1ODg0Q1x1NjVGNlx1NEY5RFx1OEQ1Nlx1MzAwMlxyXG4vLyBcdTkxNERcdTdGNkVcdTg0M0RcdTU3Mjggfi8uZHNoL3BsdWdpbnMtZGF0YS9sdW1hL2NvbmZpZy5qc29uXHVGRjBDXHU5NzYyXHU2NzdGXHU1M0VGXHU0RUU1XHU5MDFBXHU4RkM3IC9sdW1hL2FwaS9jb25maWcgXHU2NTM5XHUzMDAyXHJcblxyXG5pbXBvcnQgeyBjb25maWdGaWxlLCByZWFkSnNvbiwgd3JpdGVKc29uIH0gZnJvbSAnLi9zdG9yZS5qcydcclxuXHJcbi8qKiBTbm93THVtYSBcdTc2RjhcdTUxNzNcdTc2ODRcdTkxNERcdTdGNkVcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBTbm93THVtYUNvbmZpZyB7XHJcbiAgLyoqIFx1NEUzQlx1NEVCQVx1ODFFQVx1NURGMVx1ODlFM1x1NTM4Qlx1NTFGQVx1Njc2NVx1NzY4NCBTbm93THVtYSBcdTc2RUVcdTVGNTVcdUZGMUJcdTdBN0EgPSBcdThGRDhcdTZDQTFcdTU4NkJcdTMwMDIgKi9cclxuICBkaXI6IHN0cmluZ1xyXG4gIC8qKiBcdTYzRDJcdTRFRjZcdTg4QzVcdThGN0RcdUZGMDg9IFx1NTQyRlx1NTJBOCBEU0hcdUZGMDlcdTY1RjZcdTk4N0FcdTYyNEJcdTU0MkZcdTUyQTggU25vd0x1bWFcdUZGMUJcdTk3NjJcdTY3N0ZcdTRFMEFcdTc2ODRcdTVGMDBcdTUxNzNcdUZGMENcdTlFRDhcdThCQTRcdTUxNzNcdTMwMDIgKi9cclxuICBhdXRvU3RhcnQ6IGJvb2xlYW5cclxuICAvKiogU25vd0x1bWEgXHU2M0E3XHU1MjM2XHU1M0YwXHVGRjA4V2ViVUlcdUZGMDlcdTdBRUZcdTUzRTNcdUZGMUFcdThDMDNcdTVCODNcdTc2ODRcdTdCQTFcdTc0MDZcdTYzQTVcdTUzRTNcdTg5ODFcdTc1MjhcdUZGMENcdTlFRDhcdThCQTQgNTA5OVx1MzAwMiAqL1xyXG4gIHdlYnVpUG9ydDogbnVtYmVyXHJcbiAgLyoqIFx1NjNBN1x1NTIzNlx1NTNGMFx1NUJDNlx1NzgwMVx1RkYxQVx1NjNEMlx1NEVGNlx1ODFFQVx1NTJBOFx1NzUxRlx1NjIxMFx1NUU3Nlx1NEZERFx1NUI1OFx1RkYwQ1x1NzUyOFx1Njc2NVx1NzY3Qlx1NUY1NVx1NUI4M1x1NzY4NFx1N0JBMVx1NzQwNlx1NjNBNVx1NTNFM1x1RkYwOFx1NjNBNVx1NTE2NVx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1MzAwMVx1NTQwQ1x1NjEwRlx1NTM0Rlx1OEJBRVx1RkYwOVx1MzAwMiAqL1xyXG4gIHdlYnVpUGFzc3dvcmQ6IHN0cmluZ1xyXG4gIC8qKiBcdTVCQzZcdTc4MDFcdTY2MkZcdTYzRDJcdTRFRjZcdTgxRUFcdTUyQThcdTc1MUZcdTYyMTBcdTc2ODRcdUZGMDhcdTk3NjJcdTY3N0ZcdTUzRUZcdTRFRTVcdTY2M0VcdTc5M0FcdTUxRkFcdTY3NjVcdUZGMENcdTRFM0JcdTRFQkFcdTgxRUFcdTVERjFcdThCQkVcdTc2ODRcdTUyMTlcdTY2M0VcdTc5M0FcdTRFM0FcdTdBN0FcdUZGMDlcdTMwMDIgKi9cclxuICBwYXNzd29yZEF1dG86IGJvb2xlYW5cclxufVxyXG5cclxuLyoqIE9uZUJvdCBcdTdGNTFcdTUxNzNcdTU3MzBcdTU3NDBcdUZGMUFcdTc1NTlcdTdBN0FcdTUyMTlcdTRFQ0UgU25vd0x1bWEgXHU3Njg0XHU5MTREXHU3RjZFXHU5MUNDXHU4MUVBXHU1MkE4XHU4QkZCXHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgR2F0ZXdheUNvbmZpZyB7XHJcbiAgLyoqIE9uZUJvdCB2MTEgSFRUUCBcdTYzQTVcdTUzRTNcdTU3MzBcdTU3NDBcdUZGMENcdTRGOEJcdTU5ODIgaHR0cDovLzEyNy4wLjAuMTozMDAwXHUzMDAyICovXHJcbiAgaHR0cFVybDogc3RyaW5nXHJcbiAgLyoqIE9uZUJvdCB2MTEgXHU2QjYzXHU1NDExIFdTIFx1NTczMFx1NTc0MFx1RkYwQ1x1NEY4Qlx1NTk4MiB3czovLzEyNy4wLjAuMTozMDAxXHUzMDAyXHU2NTM2XHU0RThCXHU0RUY2XHU1RkM1XHU5ODdCXHU5NzYwXHU1QjgzXHUzMDAyICovXHJcbiAgd3NVcmw6IHN0cmluZ1xyXG4gIC8qKiBIVFRQIFx1NjNBNVx1NTNFM1x1NzY4NCBhY2Nlc3MgdG9rZW5cdTMwMDIgKi9cclxuICBodHRwVG9rZW46IHN0cmluZ1xyXG4gIC8qKiBXUyBcdTc2ODQgYWNjZXNzIHRva2VuXHUzMDAyICovXHJcbiAgd3NUb2tlbjogc3RyaW5nXHJcbn1cclxuXHJcbi8qKiBcdTYzRDJcdTRFRjZcdTUxNjhcdTkwRThcdTkxNERcdTdGNkVcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBMdW1hQ29uZmlnIHtcclxuICAvKiogXHU2NzNBXHU1NjY4XHU0RUJBIFFRIFx1NTNGN1x1RkYxQlx1NzUyOFx1Njc2NVx1NjgzOFx1NUJGOVx1N0Y1MVx1NTE3M1x1OEZERVx1NEUwQVx1NzY4NFx1NTIzMFx1NUU5NVx1NjYyRlx1NEUwRFx1NjYyRlx1NjczQVx1NTY2OFx1NEVCQVx1MzAwMiAqL1xyXG4gIGJvdFFROiBzdHJpbmdcclxuICBzbm93bHVtYTogU25vd0x1bWFDb25maWdcclxuICBnYXRld2F5OiBHYXRld2F5Q29uZmlnXHJcbn1cclxuXHJcbi8qKiBcdTlFRDhcdThCQTRcdTkxNERcdTdGNkVcdUZGMUFcdTUxNjhcdTkwRThcdTRFM0FcdTdBN0FcdTMwMDJcdTdBN0FcdTc2RUVcdTVGNTUgPSBcdTZDQTFcdTg4QzUgU25vd0x1bWFcdUZGMENcdTdBN0FcdTU3MzBcdTU3NDAgPSBcdTgxRUFcdTUyQThcdThCRkJcdTMwMDIgKi9cclxuZXhwb3J0IGNvbnN0IERFRkFVTFRfQ09ORklHOiBMdW1hQ29uZmlnID0ge1xyXG4gIGJvdFFROiAnJyxcclxuICBzbm93bHVtYTogeyBkaXI6ICcnLCBhdXRvU3RhcnQ6IGZhbHNlLCB3ZWJ1aVBvcnQ6IDUwOTksIHdlYnVpUGFzc3dvcmQ6ICcnLCBwYXNzd29yZEF1dG86IGZhbHNlIH0sXHJcbiAgZ2F0ZXdheTogeyBodHRwVXJsOiAnJywgd3NVcmw6ICcnLCBodHRwVG9rZW46ICcnLCB3c1Rva2VuOiAnJyB9LFxyXG59XHJcblxyXG4vKipcclxuICogXHU2MjhBXHU2NzJBXHU3N0U1XHU1MDNDXHU2NTM2XHU3QTg0XHU2MjEwXHU1QjU3XHU3QjI2XHU0RTMyXHVGRjA4XHU1M0JCXHU2Mzg5XHU5OTk2XHU1QzNFXHU3QTdBXHU3NjdEXHVGRjA5XHVGRjBDXHU5NzVFXHU1QjU3XHU3QjI2XHU0RTMyXHU0RTAwXHU1RjhCXHU1RjUzXHU3QTdBXHUzMDAyXHJcbiAqIEBwYXJhbSB2YWx1ZSBcdTU5MTZcdTkwRThcdTRGMjBcdThGREJcdTY3NjVcdTc2ODRcdTUwM0NcdTMwMDJcclxuICogQHJldHVybnMgXHU2NTM2XHU3QTg0XHU1NDBFXHU3Njg0XHU1QjU3XHU3QjI2XHU0RTMyXHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiBhc1N0cmluZyh2YWx1ZTogdW5rbm93bik6IHN0cmluZyB7XHJcbiAgcmV0dXJuIHR5cGVvZiB2YWx1ZSA9PT0gJ3N0cmluZycgPyB2YWx1ZS50cmltKCkgOiAnJ1xyXG59XHJcblxyXG4vKipcclxuICogXHU2MjhBXHU2NzJBXHU3N0U1XHU1MDNDXHU2NTM2XHU3QTg0XHU2MjEwXHU1RTAzXHU1QzE0XHVGRjA4XHU1M0VBXHU2NzA5XHU3NzFGXHU2QjYzXHU3Njg0IHRydWUgLyBmYWxzZSBcdTYyNERcdTdCOTdcdTY1NzBcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIHZhbHVlIFx1NTkxNlx1OTBFOFx1NEYyMFx1OEZEQlx1Njc2NVx1NzY4NFx1NTAzQ1x1MzAwMlxyXG4gKiBAcGFyYW0gZmFsbGJhY2sgXHU0RTBEXHU2NjJGXHU1RTAzXHU1QzE0XHU2NUY2XHU3NTI4XHU3Njg0XHU5RUQ4XHU4QkE0XHU1MDNDXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NjUzNlx1N0E4NFx1NTQwRVx1NzY4NFx1NUUwM1x1NUMxNFx1MzAwMlxyXG4gKi9cclxuZnVuY3Rpb24gYXNCb29sZWFuKHZhbHVlOiB1bmtub3duLCBmYWxsYmFjazogYm9vbGVhbik6IGJvb2xlYW4ge1xyXG4gIHJldHVybiB0eXBlb2YgdmFsdWUgPT09ICdib29sZWFuJyA/IHZhbHVlIDogZmFsbGJhY2tcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NjI4QVx1NjcyQVx1NzdFNVx1NTAzQ1x1NjUzNlx1N0E4NFx1NjIxMFx1NTQwOFx1NkNENVx1N0FFRlx1NTNFM1x1NTNGN1x1RkYwODFcdTIwMTM2NTUzNVx1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gdmFsdWUgXHU1OTE2XHU5MEU4XHU0RjIwXHU4RkRCXHU2NzY1XHU3Njg0XHU1MDNDXHVGRjA4XHU2NTcwXHU1QjU3XHU2MjE2XHU2NTcwXHU1QjU3XHU1QjU3XHU3QjI2XHU0RTMyXHVGRjA5XHUzMDAyXHJcbiAqIEBwYXJhbSBmYWxsYmFjayBcdTRFMERcdTU0MDhcdTZDRDVcdTY1RjZcdTc1MjhcdTc2ODRcdTlFRDhcdThCQTRcdTdBRUZcdTUzRTNcdTMwMDJcclxuICogQHJldHVybnMgXHU2NTM2XHU3QTg0XHU1NDBFXHU3Njg0XHU3QUVGXHU1M0UzXHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiBhc1BvcnQodmFsdWU6IHVua25vd24sIGZhbGxiYWNrOiBudW1iZXIpOiBudW1iZXIge1xyXG4gIGNvbnN0IHBhcnNlZCA9IHR5cGVvZiB2YWx1ZSA9PT0gJ251bWJlcicgPyB2YWx1ZSA6IHR5cGVvZiB2YWx1ZSA9PT0gJ3N0cmluZycgPyBOdW1iZXIodmFsdWUpIDogTnVtYmVyLk5hTlxyXG4gIHJldHVybiBOdW1iZXIuaXNJbnRlZ2VyKHBhcnNlZCkgJiYgcGFyc2VkID4gMCAmJiBwYXJzZWQgPCA2NTUzNiA/IHBhcnNlZCA6IGZhbGxiYWNrXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTYyOEFcdTU5MTZcdTkwRThcdTY1NzBcdTYzNkVcdTY1MzZcdTdBODRcdTYyMTBcdTkxNERcdTdGNkVcdTVCRjlcdThDNjFcdUZGMENcdTdGM0FcdTVCNTdcdTZCQjVcdTU4NkJcdTlFRDhcdThCQTRcdTUwM0NcdTMwMDJcclxuICogXHU3NTI4XHU0RThFXHUzMDBDXHU4QkZCXHU2NTg3XHU0RUY2XHUzMDBEXHU1NDhDXHUzMDBDXHU4QkZCXHU5NzYyXHU2NzdGXHU2M0QwXHU0RUE0XHU3Njg0IEpTT05cdTMwMERcdTRFMjRcdTU5MDRcdTMwMDJcclxuICogQHBhcmFtIHJhdyBcdTY3MkFcdTc3RTVcdTdFRDNcdTY3ODRcdTMwMDJcclxuICogQHJldHVybnMgXHU1QjhDXHU2NTc0XHU5MTREXHU3RjZFXHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gbm9ybWFsaXplQ29uZmlnKHJhdzogdW5rbm93bik6IEx1bWFDb25maWcge1xyXG4gIGNvbnN0IHNyYyA9IChyYXcgJiYgdHlwZW9mIHJhdyA9PT0gJ29iamVjdCcgPyByYXcgOiB7fSkgYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj5cclxuICBjb25zdCBzbm93bHVtYSA9IChzcmMuc25vd2x1bWEgJiYgdHlwZW9mIHNyYy5zbm93bHVtYSA9PT0gJ29iamVjdCcgPyBzcmMuc25vd2x1bWEgOiB7fSkgYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj5cclxuICBjb25zdCBnYXRld2F5ID0gKHNyYy5nYXRld2F5ICYmIHR5cGVvZiBzcmMuZ2F0ZXdheSA9PT0gJ29iamVjdCcgPyBzcmMuZ2F0ZXdheSA6IHt9KSBhcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPlxyXG4gIHJldHVybiB7XHJcbiAgICBib3RRUTogYXNTdHJpbmcoc3JjLmJvdFFRKSxcclxuICAgIHNub3dsdW1hOiB7XHJcbiAgICAgIGRpcjogYXNTdHJpbmcoc25vd2x1bWEuZGlyKSxcclxuICAgICAgYXV0b1N0YXJ0OiBhc0Jvb2xlYW4oc25vd2x1bWEuYXV0b1N0YXJ0LCBERUZBVUxUX0NPTkZJRy5zbm93bHVtYS5hdXRvU3RhcnQpLFxyXG4gICAgICB3ZWJ1aVBvcnQ6IGFzUG9ydChzbm93bHVtYS53ZWJ1aVBvcnQsIERFRkFVTFRfQ09ORklHLnNub3dsdW1hLndlYnVpUG9ydCksXHJcbiAgICAgIHdlYnVpUGFzc3dvcmQ6IGFzU3RyaW5nKHNub3dsdW1hLndlYnVpUGFzc3dvcmQpLFxyXG4gICAgICBwYXNzd29yZEF1dG86IGFzQm9vbGVhbihzbm93bHVtYS5wYXNzd29yZEF1dG8sIERFRkFVTFRfQ09ORklHLnNub3dsdW1hLnBhc3N3b3JkQXV0byksXHJcbiAgICB9LFxyXG4gICAgZ2F0ZXdheToge1xyXG4gICAgICBodHRwVXJsOiBhc1N0cmluZyhnYXRld2F5Lmh0dHBVcmwpLFxyXG4gICAgICB3c1VybDogYXNTdHJpbmcoZ2F0ZXdheS53c1VybCksXHJcbiAgICAgIGh0dHBUb2tlbjogYXNTdHJpbmcoZ2F0ZXdheS5odHRwVG9rZW4pLFxyXG4gICAgICB3c1Rva2VuOiBhc1N0cmluZyhnYXRld2F5LndzVG9rZW4pLFxyXG4gICAgfSxcclxuICB9XHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTc1MjhcdTk3NjJcdTY3N0ZcdTYzRDBcdTRFQTRcdTc2ODRcdTg4NjVcdTRFMDFcdTg5ODZcdTc2RDZcdTczQjBcdTY3MDlcdTkxNERcdTdGNkVcdUZGMUFcdTUzRUFcdThCQTRcdTUxRkFcdTczQjBcdTRFMTRcdTY2MkZcdTVCNTdcdTdCMjZcdTRFMzJcdTc2ODRcdTVCNTdcdTZCQjVcdUZGMENcdTUxNzZcdTRGNTlcdTRGRERcdTYzMDFcdTUzOUZcdTUwM0NcdTMwMDJcclxuICogQHBhcmFtIGJhc2UgXHU3M0IwXHU2NzA5XHU5MTREXHU3RjZFXHUzMDAyXHJcbiAqIEBwYXJhbSBwYXRjaCBcdTk3NjJcdTY3N0ZcdTYzRDBcdTRFQTRcdTc2ODRcdTY3MkFcdTc3RTVcdTdFRDNcdTY3ODRcdTMwMDJcclxuICogQHJldHVybnMgXHU1NDA4XHU1RTc2XHU1NDBFXHU3Njg0XHU2NUIwXHU5MTREXHU3RjZFXHVGRjA4XHU0RTBEXHU1MTk5XHU3NkQ4XHVGRjA5XHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gbWVyZ2VDb25maWcoYmFzZTogTHVtYUNvbmZpZywgcGF0Y2g6IHVua25vd24pOiBMdW1hQ29uZmlnIHtcclxuICBjb25zdCBzcmMgPSAocGF0Y2ggJiYgdHlwZW9mIHBhdGNoID09PSAnb2JqZWN0JyA/IHBhdGNoIDoge30pIGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+XHJcbiAgY29uc3QgcGljayA9IChvYmo6IFJlY29yZDxzdHJpbmcsIHVua25vd24+LCBrZXk6IHN0cmluZywgZmFsbGJhY2s6IHN0cmluZyk6IHN0cmluZyA9PiB7XHJcbiAgICBjb25zdCB2YWx1ZSA9IG9ialtrZXldXHJcbiAgICByZXR1cm4gdHlwZW9mIHZhbHVlID09PSAnc3RyaW5nJyA/IHZhbHVlLnRyaW0oKSA6IGZhbGxiYWNrXHJcbiAgfVxyXG4gIGNvbnN0IHBpY2tCb29sZWFuID0gKG9iajogUmVjb3JkPHN0cmluZywgdW5rbm93bj4sIGtleTogc3RyaW5nLCBmYWxsYmFjazogYm9vbGVhbik6IGJvb2xlYW4gPT4ge1xyXG4gICAgY29uc3QgdmFsdWUgPSBvYmpba2V5XVxyXG4gICAgcmV0dXJuIHR5cGVvZiB2YWx1ZSA9PT0gJ2Jvb2xlYW4nID8gdmFsdWUgOiBmYWxsYmFja1xyXG4gIH1cclxuICBjb25zdCBwaWNrUG9ydCA9IChvYmo6IFJlY29yZDxzdHJpbmcsIHVua25vd24+LCBrZXk6IHN0cmluZywgZmFsbGJhY2s6IG51bWJlcik6IG51bWJlciA9PiB7XHJcbiAgICByZXR1cm4gYXNQb3J0KG9ialtrZXldLCBmYWxsYmFjaylcclxuICB9XHJcbiAgY29uc3Qgc25vd2x1bWEgPSAoc3JjLnNub3dsdW1hICYmIHR5cGVvZiBzcmMuc25vd2x1bWEgPT09ICdvYmplY3QnID8gc3JjLnNub3dsdW1hIDoge30pIGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+XHJcbiAgY29uc3QgZ2F0ZXdheSA9IChzcmMuZ2F0ZXdheSAmJiB0eXBlb2Ygc3JjLmdhdGV3YXkgPT09ICdvYmplY3QnID8gc3JjLmdhdGV3YXkgOiB7fSkgYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj5cclxuICByZXR1cm4ge1xyXG4gICAgYm90UVE6IHBpY2soc3JjLCAnYm90UVEnLCBiYXNlLmJvdFFRKSxcclxuICAgIHNub3dsdW1hOiB7XHJcbiAgICAgIGRpcjogcGljayhzbm93bHVtYSwgJ2RpcicsIGJhc2Uuc25vd2x1bWEuZGlyKSxcclxuICAgICAgYXV0b1N0YXJ0OiBwaWNrQm9vbGVhbihzbm93bHVtYSwgJ2F1dG9TdGFydCcsIGJhc2Uuc25vd2x1bWEuYXV0b1N0YXJ0KSxcclxuICAgICAgd2VidWlQb3J0OiBwaWNrUG9ydChzbm93bHVtYSwgJ3dlYnVpUG9ydCcsIGJhc2Uuc25vd2x1bWEud2VidWlQb3J0KSxcclxuICAgICAgd2VidWlQYXNzd29yZDogcGljayhzbm93bHVtYSwgJ3dlYnVpUGFzc3dvcmQnLCBiYXNlLnNub3dsdW1hLndlYnVpUGFzc3dvcmQpLFxyXG4gICAgICBwYXNzd29yZEF1dG86IHBpY2tCb29sZWFuKHNub3dsdW1hLCAncGFzc3dvcmRBdXRvJywgYmFzZS5zbm93bHVtYS5wYXNzd29yZEF1dG8pLFxyXG4gICAgfSxcclxuICAgIGdhdGV3YXk6IHtcclxuICAgICAgaHR0cFVybDogcGljayhnYXRld2F5LCAnaHR0cFVybCcsIGJhc2UuZ2F0ZXdheS5odHRwVXJsKSxcclxuICAgICAgd3NVcmw6IHBpY2soZ2F0ZXdheSwgJ3dzVXJsJywgYmFzZS5nYXRld2F5LndzVXJsKSxcclxuICAgICAgaHR0cFRva2VuOiBwaWNrKGdhdGV3YXksICdodHRwVG9rZW4nLCBiYXNlLmdhdGV3YXkuaHR0cFRva2VuKSxcclxuICAgICAgd3NUb2tlbjogcGljayhnYXRld2F5LCAnd3NUb2tlbicsIGJhc2UuZ2F0ZXdheS53c1Rva2VuKSxcclxuICAgIH0sXHJcbiAgfVxyXG59XHJcblxyXG4vKipcclxuICogXHU4QkZCXHU5MTREXHU3RjZFXHVGRjFBXHU2NTg3XHU0RUY2XHU0RTBEXHU1QjU4XHU1NzI4XHU2MjE2XHU1QjU3XHU2QkI1XHU1NzRGXHU0RTg2XHU5MEZEXHU5MDAwXHU1NkRFXHU5RUQ4XHU4QkE0XHU1MDNDXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NUI4Q1x1NjU3NFx1OTE0RFx1N0Y2RVx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIGxvYWRDb25maWcoKTogTHVtYUNvbmZpZyB7XHJcbiAgcmV0dXJuIG5vcm1hbGl6ZUNvbmZpZyhyZWFkSnNvbjx1bmtub3duPihjb25maWdGaWxlKCksIERFRkFVTFRfQ09ORklHKSlcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NTE5OVx1OTE0RFx1N0Y2RVx1RkYxQVx1NTE0OFx1NjUzNlx1N0E4NFx1NTE4RFx1ODQzRFx1NzZEOFx1RkYwQ1x1NEZERFx1OEJDMVx1NzhDMVx1NzZEOFx1NEUwQVx1NkMzOFx1OEZEQ1x1NjYyRlx1NUI4Q1x1NjU3NFx1N0VEM1x1Njc4NFx1MzAwMlxyXG4gKiBAcGFyYW0gbmV4dCBcdTVGODVcdTRGRERcdTVCNThcdTc2ODRcdTkxNERcdTdGNkVcdUZGMDhcdTUzRUZcdTRFRTVcdTY2MkZcdTRFRkJcdTYxMEZcdTdFRDNcdTY3ODRcdUZGMDlcdTMwMDJcclxuICogQHJldHVybnMgXHU1QjlFXHU5NjQ1XHU1MTk5XHU4RkRCXHU1M0JCXHU3Njg0XHU5MTREXHU3RjZFXHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gc2F2ZUNvbmZpZyhuZXh0OiB1bmtub3duKTogTHVtYUNvbmZpZyB7XHJcbiAgY29uc3QgY29uZmlnID0gbm9ybWFsaXplQ29uZmlnKG5leHQpXHJcbiAgd3JpdGVKc29uKGNvbmZpZ0ZpbGUoKSwgY29uZmlnKVxyXG4gIHJldHVybiBjb25maWdcclxufVxyXG4iLCAiLy8gTHVtYSBcdTAwQjcgT25lQm90IHYxMSBcdTVCQTJcdTYyMzdcdTdBRUZcdUZGMUFIVFRQIFx1OEMwM1x1NjNBNVx1NTNFMyArIFdTXHVGRjA4VW5pdmVyc2FsXHVGRjA5XHU2NTM2XHU0RThCXHU0RUY2ICsgXHU2NUFEXHU3RUJGXHU5MDAwXHU5MDdGXHU5MUNEXHU4RkRFXHUzMDAyXHJcbi8vXHJcbi8vIFx1NTNFQVx1NzUyOCBOb2RlIDIyIFx1ODFFQVx1NUUyNlx1NzY4NCBmZXRjaCAvIFdlYlNvY2tldFx1RkYwQ1x1NEUwRFx1NUYxNVx1N0IyQ1x1NEUwOVx1NjVCOVx1NEY5RFx1OEQ1Nlx1MzAwMlxyXG4vLyBcdTUyMDZcdTVDNDJcdTdFQTZcdTY3NUZcdUZGMUFcdThGRDlcdTkxQ0NcdTRFMERcdThCQTRcdThCQzYgRFNIXHVGRjBDXHU0RTVGXHU0RTBEXHU4QkE0XHU4QkM2XHU4MDRBXHU1OTI5XHU0RTFBXHU1MkExXHVGRjBDXHU1M0VBXHU4QkE0IE9uZUJvdCBcdTUzNEZcdThCQUVcdTMwMDJcclxuXHJcbmltcG9ydCB0eXBlIHsgT25lQm90QXBpUmVzcG9uc2UsIE9uZUJvdEVuZHBvaW50LCBPbmVCb3RFdmVudCwgT25lQm90U3RhdGUgfSBmcm9tICcuL3R5cGVzLmpzJ1xyXG5cclxuLyoqIFx1OTFDRFx1OEZERVx1OTAwMFx1OTA3Rlx1RkYxQVx1NEVDRSAyIFx1NzlEMlx1OEQ3N1x1N0ZGQlx1NTAwRFx1RkYwQ1x1NUMwMVx1OTg3NiAzMCBcdTc5RDJcdTMwMDIgKi9cclxuY29uc3QgUkVDT05ORUNUX01JTiA9IDIwMDBcclxuY29uc3QgUkVDT05ORUNUX01BWCA9IDMwMDAwXHJcblxyXG4vKiogXHU3RjUxXHU3RURDXHU1QzQyXHU1OTMxXHU4RDI1XHU2NUY2XHU3Njg0XHU5MUNEXHU4QkQ1XHU5NUY0XHU5Njk0XHVGRjA4XHU3RjUxXHU1MTczXHU1MjFBXHU5MUNEXHU1NDJGXHUzMDAxXHU3QUVGXHU1M0UzXHU4RkQ4XHU2Q0ExXHU5MUNBXHU2NTNFXHU2NUY2XHU1MjJCXHU2MDI1XHU3NzQwXHU0RTIyXHU2RDg4XHU2MDZGXHVGRjA5XHUzMDAyICovXHJcbmNvbnN0IFJFVFJZX0RFTEFZUzogcmVhZG9ubHkgbnVtYmVyW10gPSBbMTAwMCwgMzAwMCwgNTAwMF1cclxuXHJcbi8qKlxyXG4gKiBcdTdCNDlcdTVGODVcdTgyRTVcdTVFNzJcdTZCRUJcdTc5RDJcdTMwMDJcclxuICogQHBhcmFtIG1zIFx1NkJFQlx1NzlEMlx1NjU3MFx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTUyMzBcdTcwQjlcdTU0MEUgcmVzb2x2ZVx1MzAwMlxyXG4gKi9cclxuZnVuY3Rpb24gc2xlZXAobXM6IG51bWJlcik6IFByb21pc2U8dm9pZD4ge1xyXG4gIHJldHVybiBuZXcgUHJvbWlzZSgocmVzb2x2ZSkgPT4gc2V0VGltZW91dChyZXNvbHZlLCBtcykpXHJcbn1cclxuXHJcbi8qKiBPbmVCb3QgXHU1QkEyXHU2MjM3XHU3QUVGXHU5NzAwXHU4OTgxXHU3Njg0XHU2NUU1XHU1RkQ3XHU1MUZBXHU1M0UzXHVGRjA4XHU3RUQzXHU2Nzg0XHU0RTBBXHU1MTdDXHU1QkI5IGNvcmUvbG9nZ2VyIFx1NzY4NCBMb2dTaW5rXHVGRjA5XHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgT25lQm90TG9nIHtcclxuICBpbmZvKC4uLmFyZ3M6IHVua25vd25bXSk6IHZvaWRcclxuICB3YXJuKC4uLmFyZ3M6IHVua25vd25bXSk6IHZvaWRcclxuICBkZWJ1ZyguLi5hcmdzOiB1bmtub3duW10pOiB2b2lkXHJcbn1cclxuXHJcbi8qKiBXUyBcdTVCQTJcdTYyMzdcdTdBRUZcdTc2ODRcdTY3MDBcdTVDMEZcdTVGNjJcdTcyQjZcdUZGMUFcdTUzRUFcdTU4RjBcdTY2MEVcdTY3MkNcdTY1ODdcdTRFRjZcdTc1MjhcdTUyMzBcdTc2ODRcdTYyMTBcdTU0NThcdUZGMENcdTkwN0ZcdTVGMDAgQHR5cGVzL25vZGUgXHU5MUNDXHU2Q0ExXHU1MTY4XHU1QzQwXHU1OEYwXHU2NjBFXHU3Njg0IFdlYlNvY2tldFx1MzAwMiAqL1xyXG5pbnRlcmZhY2UgV3NTb2NrZXQge1xyXG4gIHJlYWR5U3RhdGU6IG51bWJlclxyXG4gIHNlbmQoZGF0YTogc3RyaW5nKTogdm9pZFxyXG4gIGNsb3NlKCk6IHZvaWRcclxuICBvbm9wZW46ICgoZXZlbnQ6IHVua25vd24pID0+IHZvaWQpIHwgbnVsbFxyXG4gIG9ubWVzc2FnZTogKChldmVudDogeyBkYXRhOiB1bmtub3duIH0pID0+IHZvaWQpIHwgbnVsbFxyXG4gIG9uY2xvc2U6ICgoZXZlbnQ6IHsgY29kZT86IG51bWJlciB9KSA9PiB2b2lkKSB8IG51bGxcclxuICBvbmVycm9yOiAoKGV2ZW50OiB1bmtub3duKSA9PiB2b2lkKSB8IG51bGxcclxufVxyXG5cclxuLyoqIFdlYlNvY2tldCBcdTY3ODRcdTkwMjBcdTUxRkRcdTY1NzBcdTc2ODRcdTY3MDBcdTVDMEZcdTVGNjJcdTcyQjZcdTMwMDIgKi9cclxudHlwZSBXc0NvbnN0cnVjdG9yID0gbmV3ICh1cmw6IHN0cmluZykgPT4gV3NTb2NrZXRcclxuXHJcbi8qKiBcdTRFMDBcdTZCMjEgY2FsbCBcdTc2ODRcdTUzRUZcdTkwMDlcdTk4NzlcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBPbmVCb3RDYWxsT3B0aW9ucyB7XHJcbiAgLyoqIFx1NTM1NVx1NkIyMVx1OEJGN1x1NkM0Mlx1OEQ4NVx1NjVGNlx1RkYwOFx1NkJFQlx1NzlEMlx1RkYwOVx1MzAwMiAqL1xyXG4gIHRpbWVvdXRNcz86IG51bWJlclxyXG4gIC8qKiBcdTdGNTFcdTdFRENcdTVDNDJcdTU5MzFcdThEMjVcdTY1RjZcdTY3MDBcdTU5MUFcdTkxQ0RcdThCRDVcdTUxRTBcdTZCMjFcdTMwMDIgKi9cclxuICByZXRyaWVzPzogbnVtYmVyXHJcbn1cclxuXHJcbi8qKiBcdTVCQTJcdTYyMzdcdTdBRUZcdTVERTVcdTUzODJcdTUzQzJcdTY1NzBcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBPbmVCb3RDbGllbnRPcHRpb25zIHtcclxuICAvKiogXHU2QkNGXHU2QjIxXHU4RkRFXHU2M0E1IC8gXHU2QkNGXHU2QjIxXHU4QzAzXHU3NTI4XHU2NUY2XHU3M0IwXHU1M0Q2XHU1NzMwXHU1NzQwXHVGRjFBXHU2NTM5XHU0RTg2XHU5MTREXHU3RjZFXHU0RTBEXHU3NTI4XHU5MUNEXHU1RUZBXHU1QkEyXHU2MjM3XHU3QUVGXHUzMDAyICovXHJcbiAgZW5kcG9pbnQ6ICgpID0+IE9uZUJvdEVuZHBvaW50XHJcbiAgLyoqIFx1NjUzNlx1NTIzMFx1NEU4Qlx1NEVGNlx1RkYwOFx1NURGMlx1Nzg2RVx1OEJBNFx1NEUwRFx1NjYyRlx1NjNBNVx1NTNFM1x1NTZERVx1NTMwNVx1RkYwOVx1MzAwMiAqL1xyXG4gIG9uRXZlbnQ/OiAoZXZlbnQ6IE9uZUJvdEV2ZW50KSA9PiB2b2lkXHJcbiAgLyoqIFx1NzJCNlx1NjAwMVx1NTNEOFx1NTMxNlx1NTZERVx1OEMwM1x1MzAwMiAqL1xyXG4gIG9uU3RhdGU/OiAoc3RhdGU6IE9uZUJvdFN0YXRlLCBkZXRhaWw/OiBzdHJpbmcpID0+IHZvaWRcclxuICBsb2c6IE9uZUJvdExvZ1xyXG4gIC8qKiBcdTg5ODZcdTc2RDZcdTkxQ0RcdThCRDVcdTk1RjRcdTk2OTRcdUZGMDhcdTZENEJcdThCRDVcdTc1MjhcdUZGMDlcdTMwMDIgKi9cclxuICByZXRyeURlbGF5cz86IHJlYWRvbmx5IG51bWJlcltdXHJcbn1cclxuXHJcbi8qKiBcdTVCRjlcdTU5MTZcdTY2QjRcdTk3MzJcdTc2ODRcdTVCQTJcdTYyMzdcdTdBRUZcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBPbmVCb3RDbGllbnQge1xyXG4gIC8qKiBcdThDMDNcdTRFMDBcdTRFMkEgT25lQm90IFx1NjNBNVx1NTNFM1x1RkYwQ1x1OEZENFx1NTZERSBkYXRhXHUzMDAyICovXHJcbiAgY2FsbDxUID0gdW5rbm93bj4oYWN0aW9uOiBzdHJpbmcsIHBhcmFtcz86IFJlY29yZDxzdHJpbmcsIHVua25vd24+LCBvcHRpb25zPzogT25lQm90Q2FsbE9wdGlvbnMpOiBQcm9taXNlPFQ+XHJcbiAgLyoqIFx1NUYwMFx1NTlDQlx1OEZERVx1NjNBNVx1RkYwOFx1NUU0Mlx1N0I0OVx1RkYwOVx1MzAwMiAqL1xyXG4gIHN0YXJ0KCk6IHZvaWRcclxuICAvKiogXHU0RTNCXHU1MkE4XHU2NUFEXHU1RjAwXHU1RTc2XHU1MDVDXHU2QjYyXHU5MUNEXHU4RkRFXHUzMDAyICovXHJcbiAgc3RvcCgpOiB2b2lkXHJcbiAgLyoqIFx1NjVBRFx1NUYwMFx1NTQwRVx1OTFDRFx1OEZERVx1MzAwMiAqL1xyXG4gIHJlc3RhcnQoKTogdm9pZFxyXG4gIC8qKiBcdTVGNTNcdTUyNERcdTcyQjZcdTYwMDFcdTMwMDIgKi9cclxuICByZWFkb25seSBzdGF0ZTogT25lQm90U3RhdGVcclxufVxyXG5cclxuLyoqIFx1NTkzMVx1OEQyNVx1NEZFMVx1NjA2Rlx1RkYxQU9uZUJvdCBcdTU2REVcdTUzMDVcdTYyMTZcdTY3MkNcdTU3MzBcdTYyRkNcdTc2ODRcdTk1MTlcdThCRUZcdTkwRkRcdTU3MjhcdThGRDlcdTRFMkFcdTVGNjJcdTcyQjZcdTkxQ0NcdTUzRDZcdThCRjRcdTY2MEVcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBPbmVCb3RGYWlsdXJlIHtcclxuICBtZXNzYWdlPzogc3RyaW5nXHJcbiAgd29yZGluZz86IHN0cmluZ1xyXG4gIHJldGNvZGU/OiBudW1iZXIgfCBzdHJpbmdcclxuICBzdGF0dXM/OiBzdHJpbmdcclxuICBkYXRhPzogdW5rbm93blxyXG59XHJcblxyXG4vKiogT25lQm90IFx1OEMwM1x1NzUyOFx1NTkzMVx1OEQyNVx1RkYxQXRyYW5zcG9ydD10cnVlIFx1ODg2OFx1NzkzQVx1MzAwQ1x1NjgzOVx1NjcyQ1x1NkNBMVx1OEZERVx1NEUwQVx1N0Y1MVx1NTE3M1x1MzAwRFx1RkYwQ1x1NTNFRlx1NEVFNVx1OTFDRFx1OEJENVx1MzAwMiAqL1xyXG5leHBvcnQgY2xhc3MgT25lQm90RXJyb3IgZXh0ZW5kcyBFcnJvciB7XHJcbiAgcmVhZG9ubHkgYWN0aW9uOiBzdHJpbmdcclxuICByZWFkb25seSBkYXRhOiBPbmVCb3RGYWlsdXJlXHJcbiAgcmVhZG9ubHkgdHJhbnNwb3J0OiBib29sZWFuXHJcblxyXG4gIC8qKlxyXG4gICAqIEBwYXJhbSBhY3Rpb24gXHU2M0E1XHU1M0UzXHU1NDBEXHUzMDAyXHJcbiAgICogQHBhcmFtIGRhdGEgXHU1NkRFXHU1MzA1XHU2MjE2XHU5NTE5XHU4QkVGXHU0RkUxXHU2MDZGXHUzMDAyXHJcbiAgICogQHBhcmFtIG9wdGlvbnMudHJhbnNwb3J0IFx1NjYyRlx1NTQyNlx1NjYyRlx1N0Y1MVx1N0VEQ1x1NUM0Mlx1NTkzMVx1OEQyNVx1MzAwMlxyXG4gICAqL1xyXG4gIGNvbnN0cnVjdG9yKGFjdGlvbjogc3RyaW5nLCBkYXRhOiBPbmVCb3RGYWlsdXJlLCBvcHRpb25zOiB7IHRyYW5zcG9ydD86IGJvb2xlYW4gfSA9IHt9KSB7XHJcbiAgICBzdXBlcihgJHthY3Rpb259IFx1NTkzMVx1OEQyNVx1RkYxQSR7ZGF0YS5tZXNzYWdlIHx8IGRhdGEud29yZGluZyB8fCBkYXRhLnJldGNvZGUgfHwgJ1x1NjcyQVx1NzdFNVx1OTUxOVx1OEJFRid9YClcclxuICAgIHRoaXMubmFtZSA9ICdPbmVCb3RFcnJvcidcclxuICAgIHRoaXMuYWN0aW9uID0gYWN0aW9uXHJcbiAgICB0aGlzLmRhdGEgPSBkYXRhXHJcbiAgICB0aGlzLnRyYW5zcG9ydCA9IG9wdGlvbnMudHJhbnNwb3J0ID09PSB0cnVlXHJcbiAgfVxyXG59XHJcblxyXG4vKipcclxuICogXHU2MjhBIFdTIFx1NjUzNlx1NTIzMFx1NzY4NFx1NjU3MFx1NjM2RVx1OEY2Q1x1NjIxMFx1NUI1N1x1N0IyNlx1NEUzMlx1RkYwOFx1N0VERlx1NEUwMFx1NjMwOSBVVEYtOCBcdTg5RTNcdTc4MDFcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIGRhdGEgV2ViU29ja2V0IFx1NzY4NCBtZXNzYWdlLmRhdGFcdUZGMDhzdHJpbmcgLyBBcnJheUJ1ZmZlciAvIFR5cGVkQXJyYXlcdUZGMDlcdTMwMDJcclxuICogQHJldHVybnMgXHU4OUUzXHU3ODAxXHU1NDBFXHU3Njg0XHU2NTg3XHU2NzJDXHVGRjFCXHU0RTBEXHU4QkE0XHU4QkM2XHU3Njg0XHU1QzMxXHU3RUQ5XHU3QTdBXHU0RTMyXHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiBkZWNvZGVXc0RhdGEoZGF0YTogdW5rbm93bik6IHN0cmluZyB7XHJcbiAgaWYgKHR5cGVvZiBkYXRhID09PSAnc3RyaW5nJykgcmV0dXJuIGRhdGFcclxuICBpZiAoZGF0YSBpbnN0YW5jZW9mIEFycmF5QnVmZmVyKSByZXR1cm4gQnVmZmVyLmZyb20oZGF0YSkudG9TdHJpbmcoJ3V0ZjgnKVxyXG4gIGlmIChBcnJheUJ1ZmZlci5pc1ZpZXcoZGF0YSkpIHJldHVybiBCdWZmZXIuZnJvbShkYXRhLmJ1ZmZlciwgZGF0YS5ieXRlT2Zmc2V0LCBkYXRhLmJ5dGVMZW5ndGgpLnRvU3RyaW5nKCd1dGY4JylcclxuICByZXR1cm4gJydcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NTIyNFx1NjVBRFx1NTZERVx1NTMwNVx1NjYyRlx1NEUwRFx1NjYyRlx1NjIxMFx1NTI5Rlx1RkYwOE9uZUJvdCB2MTEgXHU3NTI4IHN0YXR1cz0nb2snIFx1NjIxNiByZXRjb2RlPTAgXHU4ODY4XHU4RkJFXHVGRjA5XHUzMDAyXHJcbiAqIEBwYXJhbSBqc29uIFx1NTZERVx1NTMwNVx1NEY1M1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTY2MkZcdTU0MjZcdTYyMTBcdTUyOUZcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIGlzT2soanNvbjogT25lQm90QXBpUmVzcG9uc2UgfCBudWxsKTogYm9vbGVhbiB7XHJcbiAgcmV0dXJuIEJvb2xlYW4oanNvbiAmJiAoanNvbi5zdGF0dXMgPT09ICdvaycgfHwganNvbi5yZXRjb2RlID09PSAwKSlcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NTIxQlx1NUVGQSBPbmVCb3QgXHU1QkEyXHU2MjM3XHU3QUVGXHUzMDAyXHJcbiAqIEBwYXJhbSBvcHRpb25zIFx1ODlDMSBPbmVCb3RDbGllbnRPcHRpb25zXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NUJBMlx1NjIzN1x1N0FFRlx1NUI5RVx1NEY4Qlx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIGNyZWF0ZU9uZUJvdENsaWVudChvcHRpb25zOiBPbmVCb3RDbGllbnRPcHRpb25zKTogT25lQm90Q2xpZW50IHtcclxuICBjb25zdCByZXRyeURlbGF5cyA9IG9wdGlvbnMucmV0cnlEZWxheXMgPz8gUkVUUllfREVMQVlTXHJcbiAgbGV0IHdzOiBXc1NvY2tldCB8IG51bGwgPSBudWxsXHJcbiAgbGV0IHN0b3BwZWQgPSB0cnVlXHJcbiAgbGV0IHRpbWVyOiBSZXR1cm5UeXBlPHR5cGVvZiBzZXRUaW1lb3V0PiB8IG51bGwgPSBudWxsXHJcbiAgbGV0IGJhY2tvZmYgPSBSRUNPTk5FQ1RfTUlOXHJcbiAgbGV0IHN0YXRlOiBPbmVCb3RTdGF0ZSA9ICdzdG9wcGVkJ1xyXG4gIGxldCBlY2hvU2VxID0gMFxyXG4gIGNvbnN0IHBlbmRpbmcgPSBuZXcgTWFwPHN0cmluZywgeyByZXNvbHZlOiAodmFsdWU6IHVua25vd24pID0+IHZvaWQ7IHJlamVjdDogKGVycm9yOiBFcnJvcikgPT4gdm9pZDsgdGltZXI6IFJldHVyblR5cGU8dHlwZW9mIHNldFRpbWVvdXQ+IH0+KClcclxuXHJcbiAgLyoqXHJcbiAgICogXHU1MjA3XHU2MzYyXHU3MkI2XHU2MDAxXHU1RTc2XHU5MDFBXHU3N0U1XHU1OTE2XHU5MEU4XHVGRjA4XHU1NDBDXHU3MkI2XHU2MDAxXHU0RTBEXHU5MUNEXHU1OTBEXHU5MDFBXHU3N0U1XHVGRjA5XHUzMDAyXHJcbiAgICogQHBhcmFtIG5leHQgXHU2NUIwXHU3MkI2XHU2MDAxXHUzMDAyXHJcbiAgICogQHBhcmFtIGRldGFpbCBcdTk2NDRcdTUyQTBcdThCRjRcdTY2MEVcdUZGMDhcdTY1QURcdTVGMDBcdTUzOUZcdTU2RTBcdTRFNEJcdTdDN0JcdUZGMDlcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBzZXRTdGF0ZShuZXh0OiBPbmVCb3RTdGF0ZSwgZGV0YWlsPzogc3RyaW5nKTogdm9pZCB7XHJcbiAgICBpZiAoc3RhdGUgPT09IG5leHQpIHJldHVyblxyXG4gICAgc3RhdGUgPSBuZXh0XHJcbiAgICB0cnkge1xyXG4gICAgICBvcHRpb25zLm9uU3RhdGU/LihuZXh0LCBkZXRhaWwpXHJcbiAgICB9IGNhdGNoIHtcclxuICAgICAgLy8gXHU1OTE2XHU5MEU4XHU1NkRFXHU4QzAzXHU1MUZBXHU5NTE5XHU0RTBEXHU1RjcxXHU1NENEXHU1QkEyXHU2MjM3XHU3QUVGXHJcbiAgICB9XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdThENzAgV1MgXHU4QzAzXHU0RTAwXHU2QjIxXHU2M0E1XHU1M0UzXHVGRjA4SFRUUCBcdTRFMERcdTUzRUZcdTc1MjhcdTY1RjZcdTc2ODRcdTkwMDBcdThERUZcdUZGMDlcdTMwMDJcclxuICAgKiBAcGFyYW0gYWN0aW9uIFx1NjNBNVx1NTNFM1x1NTQwRFx1MzAwMlxyXG4gICAqIEBwYXJhbSBwYXJhbXMgXHU1M0MyXHU2NTcwXHUzMDAyXHJcbiAgICogQHBhcmFtIHRpbWVvdXRNcyBcdThEODVcdTY1RjZcdTZCRUJcdTc5RDJcdTMwMDJcclxuICAgKiBAcmV0dXJucyBkYXRhXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gY2FsbFdzKGFjdGlvbjogc3RyaW5nLCBwYXJhbXM6IFJlY29yZDxzdHJpbmcsIHVua25vd24+LCB0aW1lb3V0TXM6IG51bWJlcik6IFByb21pc2U8dW5rbm93bj4ge1xyXG4gICAgY29uc3Qgc29ja2V0ID0gd3NcclxuICAgIGlmICghc29ja2V0IHx8IHNvY2tldC5yZWFkeVN0YXRlICE9PSAxKSB7XHJcbiAgICAgIHJldHVybiBQcm9taXNlLnJlamVjdChuZXcgT25lQm90RXJyb3IoYWN0aW9uLCB7IG1lc3NhZ2U6ICdcdTZDQTFcdThGREVcdTRFMEEgUVEgXHU3RjUxXHU1MTczJyB9LCB7IHRyYW5zcG9ydDogdHJ1ZSB9KSlcclxuICAgIH1cclxuICAgIGNvbnN0IGVjaG8gPSBgbHVtYS0ke0RhdGUubm93KCl9LSR7KytlY2hvU2VxfWBcclxuICAgIHJldHVybiBuZXcgUHJvbWlzZTx1bmtub3duPigocmVzb2x2ZSwgcmVqZWN0KSA9PiB7XHJcbiAgICAgIGNvbnN0IGhhbmRsZSA9IHNldFRpbWVvdXQoKCkgPT4ge1xyXG4gICAgICAgIHBlbmRpbmcuZGVsZXRlKGVjaG8pXHJcbiAgICAgICAgcmVqZWN0KG5ldyBPbmVCb3RFcnJvcihhY3Rpb24sIHsgbWVzc2FnZTogJ1x1OEQ4NVx1NjVGNicgfSkpXHJcbiAgICAgIH0sIHRpbWVvdXRNcylcclxuICAgICAgcGVuZGluZy5zZXQoZWNobywgeyByZXNvbHZlLCByZWplY3QsIHRpbWVyOiBoYW5kbGUgfSlcclxuICAgICAgc29ja2V0LnNlbmQoSlNPTi5zdHJpbmdpZnkoeyBhY3Rpb24sIHBhcmFtcywgZWNobyB9KSlcclxuICAgIH0pXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTYyRkNcdTRFMDBcdTUzRTVcdTRFQkFcdTgwRkRcdTc3MEJcdTYxQzJcdTc2ODRcdTMwMENcdThGREVcdTRFMERcdTRFMEFcdTMwMERcdThCRjRcdTY2MEVcdTMwMDJcclxuICAgKiBAcGFyYW0gZXJyb3IgXHU1MzlGXHU1OUNCXHU5NTE5XHU4QkVGXHUzMDAyXHJcbiAgICogQHBhcmFtIGVuZHBvaW50IFx1NUY1M1x1NTI0RFx1NTczMFx1NTc0MFx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1OEJGNFx1NjYwRVx1NjU4N1x1NjcyQ1x1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIGRlc2NyaWJlTmV0RXJyb3IoZXJyb3I6IHVua25vd24sIGVuZHBvaW50OiBPbmVCb3RFbmRwb2ludCk6IHN0cmluZyB7XHJcbiAgICBjb25zdCB3aGVyZSA9IGVuZHBvaW50Lmh0dHBVcmwgfHwgZW5kcG9pbnQud3NVcmwgfHwgJyhcdTZDQTFcdTkxNERcdTU3MzBcdTU3NDApJ1xyXG4gICAgY29uc3QgY2F1c2UgPSBlcnJvciBhcyB7IGNhdXNlPzogeyBjb2RlPzogc3RyaW5nOyBtZXNzYWdlPzogc3RyaW5nIH07IG1lc3NhZ2U/OiBzdHJpbmcgfVxyXG4gICAgY29uc3Qgd2h5ID0gY2F1c2U/LmNhdXNlPy5jb2RlIHx8IGNhdXNlPy5jYXVzZT8ubWVzc2FnZSB8fCBjYXVzZT8ubWVzc2FnZSB8fCBTdHJpbmcoZXJyb3IpXHJcbiAgICByZXR1cm4gYFx1OEZERVx1NEUwRFx1NEUwQSBRUSBcdTdGNTFcdTUxNzNcdUZGMDgke3doZXJlfVx1RkYwOVx1RkYxQSR7d2h5fWBcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NUMxRFx1OEJENVx1NEUwMFx1NkIyMVx1OEMwM1x1NzUyOFx1RkYxQVx1NEYxOFx1NTE0OCBIVFRQXHVGRjBDSFRUUCBcdTRFMERcdTkwMUFcdTRFMTQgV1MgXHU4RkRFXHU3NzQwXHU1QzMxXHU4RDcwIFdTXHUzMDAyXHJcbiAgICogQHBhcmFtIGFjdGlvbiBcdTYzQTVcdTUzRTNcdTU0MERcdTMwMDJcclxuICAgKiBAcGFyYW0gcGFyYW1zIFx1NTNDMlx1NjU3MFx1MzAwMlxyXG4gICAqIEBwYXJhbSB0aW1lb3V0TXMgXHU4RDg1XHU2NUY2XHU2QkVCXHU3OUQyXHUzMDAyXHJcbiAgICogQHJldHVybnMgZGF0YVx1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIGNhbGxPbmNlKGFjdGlvbjogc3RyaW5nLCBwYXJhbXM6IFJlY29yZDxzdHJpbmcsIHVua25vd24+LCB0aW1lb3V0TXM6IG51bWJlcik6IFByb21pc2U8dW5rbm93bj4ge1xyXG4gICAgY29uc3QgZW5kcG9pbnQgPSBvcHRpb25zLmVuZHBvaW50KClcclxuICAgIGlmICghZW5kcG9pbnQuaHR0cFVybCkgcmV0dXJuIGNhbGxXcyhhY3Rpb24sIHBhcmFtcywgdGltZW91dE1zKVxyXG4gICAgY29uc3QgY29udHJvbGxlciA9IG5ldyBBYm9ydENvbnRyb2xsZXIoKVxyXG4gICAgY29uc3QgYWJvcnRUaW1lciA9IHNldFRpbWVvdXQoKCkgPT4gY29udHJvbGxlci5hYm9ydCgpLCB0aW1lb3V0TXMpXHJcbiAgICB0cnkge1xyXG4gICAgICBjb25zdCBoZWFkZXJzOiBSZWNvcmQ8c3RyaW5nLCBzdHJpbmc+ID0geyAnY29udGVudC10eXBlJzogJ2FwcGxpY2F0aW9uL2pzb24nIH1cclxuICAgICAgaWYgKGVuZHBvaW50Lmh0dHBUb2tlbikgaGVhZGVycy5hdXRob3JpemF0aW9uID0gYEJlYXJlciAke2VuZHBvaW50Lmh0dHBUb2tlbn1gXHJcbiAgICAgIGNvbnN0IHJlc3BvbnNlID0gYXdhaXQgZmV0Y2goYCR7ZW5kcG9pbnQuaHR0cFVybC5yZXBsYWNlKC9cXC8rJC8sICcnKX0vJHthY3Rpb259YCwge1xyXG4gICAgICAgIG1ldGhvZDogJ1BPU1QnLFxyXG4gICAgICAgIGhlYWRlcnMsXHJcbiAgICAgICAgYm9keTogSlNPTi5zdHJpbmdpZnkocGFyYW1zKSxcclxuICAgICAgICBzaWduYWw6IGNvbnRyb2xsZXIuc2lnbmFsLFxyXG4gICAgICB9KVxyXG4gICAgICBjb25zdCBqc29uID0gKGF3YWl0IHJlc3BvbnNlLmpzb24oKS5jYXRjaCgoKSA9PiAoeyBzdGF0dXM6ICdmYWlsZWQnLCByZXRjb2RlOiByZXNwb25zZS5zdGF0dXMsIG1lc3NhZ2U6IGBIVFRQICR7cmVzcG9uc2Uuc3RhdHVzfWAgfSkpKSBhcyBPbmVCb3RBcGlSZXNwb25zZVxyXG4gICAgICBpZiAoaXNPayhqc29uKSkgcmV0dXJuIGpzb24uZGF0YVxyXG4gICAgICB0aHJvdyBuZXcgT25lQm90RXJyb3IoYWN0aW9uLCBqc29uKVxyXG4gICAgfSBjYXRjaCAoZXJyb3IpIHtcclxuICAgICAgaWYgKGVycm9yIGluc3RhbmNlb2YgT25lQm90RXJyb3IpIHRocm93IGVycm9yXHJcbiAgICAgIC8vIFx1OEQ4NVx1NjVGNlx1NTNFRlx1ODBGRFx1NjYyRlx1MzAwQ1x1NURGMlx1N0VDRlx1NTNEMVx1NTFGQVx1NTNCQlx1NEU4Nlx1NTNFQVx1NjYyRlx1NkNBMVx1N0I0OVx1NTIzMFx1NTZERVx1NjI2N1x1MzAwRFx1RkYwQ1x1OTFDRFx1OEJENVx1NEYxQVx1OTFDRFx1NTkwRFx1NTNEMVx1NkQ4OFx1NjA2RiBcdTIwMTRcdTIwMTQgXHU0RTBEXHU5MUNEXHU4QkQ1XHJcbiAgICAgIGlmIChlcnJvciBpbnN0YW5jZW9mIEVycm9yICYmIGVycm9yLm5hbWUgPT09ICdBYm9ydEVycm9yJykgdGhyb3cgbmV3IE9uZUJvdEVycm9yKGFjdGlvbiwgeyBtZXNzYWdlOiAnXHU4RDg1XHU2NUY2JyB9KVxyXG4gICAgICBpZiAod3MgJiYgd3MucmVhZHlTdGF0ZSA9PT0gMSkgcmV0dXJuIGNhbGxXcyhhY3Rpb24sIHBhcmFtcywgdGltZW91dE1zKVxyXG4gICAgICB0aHJvdyBuZXcgT25lQm90RXJyb3IoYWN0aW9uLCB7IG1lc3NhZ2U6IGRlc2NyaWJlTmV0RXJyb3IoZXJyb3IsIGVuZHBvaW50KSB9LCB7IHRyYW5zcG9ydDogdHJ1ZSB9KVxyXG4gICAgfSBmaW5hbGx5IHtcclxuICAgICAgY2xlYXJUaW1lb3V0KGFib3J0VGltZXIpXHJcbiAgICB9XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdThDMDNcdTRFMDBcdTRFMkEgT25lQm90IFx1NjNBNVx1NTNFM1x1RkYwQ1x1N0Y1MVx1N0VEQ1x1NUM0Mlx1NTkzMVx1OEQyNVx1NjVGNlx1NjMwOSByZXRyeURlbGF5cyBcdTkxQ0RcdThCRDVcdTMwMDJcclxuICAgKiBAcGFyYW0gYWN0aW9uIFx1NjNBNVx1NTNFM1x1NTQwRFx1RkYwQ1x1NEY4Qlx1NTk4MiBnZXRfbG9naW5faW5mb1x1MzAwMlxyXG4gICAqIEBwYXJhbSBwYXJhbXMgXHU1M0MyXHU2NTcwXHUzMDAyXHJcbiAgICogQHBhcmFtIGNhbGxPcHRpb25zIFx1OEQ4NVx1NjVGNiAvIFx1OTFDRFx1OEJENVx1NkIyMVx1NjU3MFx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjNBNVx1NTNFM1x1OEZENFx1NTZERVx1NzY4NCBkYXRhXHUzMDAyXHJcbiAgICovXHJcbiAgYXN5bmMgZnVuY3Rpb24gY2FsbDxUID0gdW5rbm93bj4oYWN0aW9uOiBzdHJpbmcsIHBhcmFtczogUmVjb3JkPHN0cmluZywgdW5rbm93bj4gPSB7fSwgY2FsbE9wdGlvbnM6IE9uZUJvdENhbGxPcHRpb25zID0ge30pOiBQcm9taXNlPFQ+IHtcclxuICAgIGNvbnN0IHRpbWVvdXRNcyA9IGNhbGxPcHRpb25zLnRpbWVvdXRNcyA/PyAzMDAwMFxyXG4gICAgY29uc3QgcmV0cmllcyA9IGNhbGxPcHRpb25zLnJldHJpZXMgPz8gcmV0cnlEZWxheXMubGVuZ3RoXHJcbiAgICBjb25zdCBjdXJyZW50ID0gb3B0aW9ucy5lbmRwb2ludCgpXHJcbiAgICAvLyBcdTUzOEJcdTY4MzlcdTZDQTFcdTkxNERcdTdGNTFcdTUxNzNcdUZGMUFcdTdBQ0JcdTUzNzNcdTU5MzFcdThEMjVcdUZGMENcdTUyMkJcdThCQTlcdThDMDNcdTc1MjhcdTY1QjlcdTc2N0RcdTdCNDlcdTkxQ0RcdThCRDVcclxuICAgIGlmICghY3VycmVudC5odHRwVXJsICYmICFjdXJyZW50LndzVXJsKSB7XHJcbiAgICAgIHRocm93IG5ldyBPbmVCb3RFcnJvcihhY3Rpb24sIHsgbWVzc2FnZTogJ1x1OEZEOFx1NkNBMVx1OTE0RFx1N0Y2RSBRUSBcdTdGNTFcdTUxNzNcdTU3MzBcdTU3NDAnIH0sIHsgdHJhbnNwb3J0OiB0cnVlIH0pXHJcbiAgICB9XHJcbiAgICBsZXQgbGFzdEVycm9yOiB1bmtub3duID0gbnVsbFxyXG4gICAgZm9yIChsZXQgYXR0ZW1wdCA9IDA7IGF0dGVtcHQgPD0gcmV0cmllczsgYXR0ZW1wdCArPSAxKSB7XHJcbiAgICAgIHRyeSB7XHJcbiAgICAgICAgcmV0dXJuIChhd2FpdCBjYWxsT25jZShhY3Rpb24sIHBhcmFtcywgdGltZW91dE1zKSkgYXMgVFxyXG4gICAgICB9IGNhdGNoIChlcnJvcikge1xyXG4gICAgICAgIGxhc3RFcnJvciA9IGVycm9yXHJcbiAgICAgICAgLy8gXHU0RTFBXHU1MkExXHU5NTE5XHU4QkVGXHVGRjA4XHU2Q0ExXHU2NzQzXHU5NjUwXHUzMDAxXHU1M0MyXHU2NTcwXHU0RTBEXHU1QkY5XHVGRjA5XHU5MUNEXHU4QkQ1XHU0RTVGXHU2Q0ExXHU3NTI4XHJcbiAgICAgICAgaWYgKCEoZXJyb3IgaW5zdGFuY2VvZiBPbmVCb3RFcnJvcikgfHwgIWVycm9yLnRyYW5zcG9ydCkgdGhyb3cgZXJyb3JcclxuICAgICAgICBpZiAoYXR0ZW1wdCA9PT0gcmV0cmllcykgYnJlYWtcclxuICAgICAgICBjb25zdCB3YWl0ID0gcmV0cnlEZWxheXNbYXR0ZW1wdF0gPz8gcmV0cnlEZWxheXNbcmV0cnlEZWxheXMubGVuZ3RoIC0gMV0gPz8gMzAwMFxyXG4gICAgICAgIG9wdGlvbnMubG9nLndhcm4oYCR7YWN0aW9ufVx1RkYxQVx1N0Y1MVx1NTE3M1x1NjY4Mlx1NjVGNlx1OEZERVx1NEUwRFx1NEUwQVx1RkYwQyR7d2FpdCAvIDEwMDB9cyBcdTU0MEVcdTkxQ0RcdThCRDVcdUZGMDgke2F0dGVtcHQgKyAxfS8ke3JldHJpZXN9XHVGRjA5YClcclxuICAgICAgICBhd2FpdCBzbGVlcCh3YWl0KVxyXG4gICAgICB9XHJcbiAgICB9XHJcbiAgICB0aHJvdyBsYXN0RXJyb3IgaW5zdGFuY2VvZiBFcnJvciA/IGxhc3RFcnJvciA6IG5ldyBPbmVCb3RFcnJvcihhY3Rpb24sIHsgbWVzc2FnZTogJ1x1NjcyQVx1NzdFNVx1OTUxOVx1OEJFRicgfSlcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NUI4OVx1NjM5Mlx1NEUwQlx1NEUwMFx1NkIyMVx1OTFDRFx1OEZERVx1RkYwOFx1NjMwN1x1NjU3MFx1OTAwMFx1OTA3Rlx1RkYwOVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIHNjaGVkdWxlKCk6IHZvaWQge1xyXG4gICAgaWYgKHRpbWVyKSBjbGVhclRpbWVvdXQodGltZXIpXHJcbiAgICBpZiAoc3RvcHBlZCkgcmV0dXJuXHJcbiAgICB0aW1lciA9IHNldFRpbWVvdXQoY29ubmVjdCwgYmFja29mZilcclxuICAgIGJhY2tvZmYgPSBNYXRoLm1pbihSRUNPTk5FQ1RfTUFYLCBiYWNrb2ZmICogMilcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NTNEMVx1OEQ3N1x1NEUwMFx1NkIyMSBXUyBcdThGREVcdTYzQTVcdTMwMDJcdTU5MzFcdThEMjVcdTYyMTZcdTY1QURcdTVGMDBcdTU0MEVcdTc1MzEgc2NoZWR1bGUoKSBcdTkxQ0RcdTY1QjBcdTY3NjVcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBjb25uZWN0KCk6IHZvaWQge1xyXG4gICAgaWYgKHN0b3BwZWQpIHJldHVyblxyXG4gICAgY29uc3QgZW5kcG9pbnQgPSBvcHRpb25zLmVuZHBvaW50KClcclxuICAgIGlmICghZW5kcG9pbnQud3NVcmwpIHtcclxuICAgICAgc2V0U3RhdGUoJ3VuY29uZmlndXJlZCcsICdcdTZDQTFcdTY3MDkgV1MgXHU1NzMwXHU1NzQwJylcclxuICAgICAgc2NoZWR1bGUoKVxyXG4gICAgICByZXR1cm5cclxuICAgIH1cclxuICAgIGNvbnN0IEN0b3IgPSAoZ2xvYmFsVGhpcyBhcyB7IFdlYlNvY2tldD86IFdzQ29uc3RydWN0b3IgfSkuV2ViU29ja2V0XHJcbiAgICBpZiAoIUN0b3IpIHtcclxuICAgICAgc2V0U3RhdGUoJ2Rpc2Nvbm5lY3RlZCcsICdcdTVGNTNcdTUyNEQgTm9kZSBcdTZDQTFcdTY3MDkgV2ViU29ja2V0XHVGRjA4XHU5NzAwXHU4OTgxIE5vZGUgMjIrXHVGRjA5JylcclxuICAgICAgcmV0dXJuXHJcbiAgICB9XHJcbiAgICBzZXRTdGF0ZSgnY29ubmVjdGluZycpXHJcbiAgICBsZXQgdXJsID0gZW5kcG9pbnQud3NVcmxcclxuICAgIGlmIChlbmRwb2ludC53c1Rva2VuKSB1cmwgKz0gYCR7dXJsLmluY2x1ZGVzKCc/JykgPyAnJicgOiAnPyd9YWNjZXNzX3Rva2VuPSR7ZW5jb2RlVVJJQ29tcG9uZW50KGVuZHBvaW50LndzVG9rZW4pfWBcclxuICAgIGxldCBzb2NrZXQ6IFdzU29ja2V0XHJcbiAgICB0cnkge1xyXG4gICAgICBzb2NrZXQgPSBuZXcgQ3Rvcih1cmwpXHJcbiAgICB9IGNhdGNoIChlcnJvcikge1xyXG4gICAgICBvcHRpb25zLmxvZy53YXJuKCdXUyBcdThGREVcdTYzQTVcdTU5MzFcdThEMjVcdUZGMUEnLCAoZXJyb3IgYXMgRXJyb3IpLm1lc3NhZ2UpXHJcbiAgICAgIHNjaGVkdWxlKClcclxuICAgICAgcmV0dXJuXHJcbiAgICB9XHJcbiAgICB3cyA9IHNvY2tldFxyXG4gICAgc29ja2V0Lm9ub3BlbiA9ICgpOiB2b2lkID0+IHtcclxuICAgICAgYmFja29mZiA9IFJFQ09OTkVDVF9NSU5cclxuICAgICAgc2V0U3RhdGUoJ2Nvbm5lY3RlZCcpXHJcbiAgICAgIG9wdGlvbnMubG9nLmluZm8oJ1x1NURGMlx1OEZERVx1NEUwQSBRUSBcdTdGNTFcdTUxNzNcdUZGMDhXU1x1RkYwOScpXHJcbiAgICB9XHJcbiAgICBzb2NrZXQub25tZXNzYWdlID0gKGV2ZW50KTogdm9pZCA9PiB7XHJcbiAgICAgIGxldCBwYXlsb2FkOiB1bmtub3duXHJcbiAgICAgIHRyeSB7XHJcbiAgICAgICAgcGF5bG9hZCA9IEpTT04ucGFyc2UoZGVjb2RlV3NEYXRhKGV2ZW50LmRhdGEpKVxyXG4gICAgICAgIC8vIG9wdGlvbnMubG9nLmluZm8oJ1tvbm1lc3NhZ2VdJywgcGF5bG9hZClcclxuICAgICAgfSBjYXRjaCB7XHJcbiAgICAgICAgcmV0dXJuXHJcbiAgICAgIH1cclxuICAgICAgY29uc3QganNvbiA9IChwYXlsb2FkICYmIHR5cGVvZiBwYXlsb2FkID09PSAnb2JqZWN0JyA/IHBheWxvYWQgOiB7fSkgYXMgT25lQm90QXBpUmVzcG9uc2UgJiB7IGVjaG8/OiBzdHJpbmc7IHBvc3RfdHlwZT86IHN0cmluZyB9XHJcbiAgICAgIGlmIChqc29uLmVjaG8gJiYgcGVuZGluZy5oYXMoanNvbi5lY2hvKSkge1xyXG4gICAgICAgIGNvbnN0IHRhc2sgPSBwZW5kaW5nLmdldChqc29uLmVjaG8pXHJcbiAgICAgICAgaWYgKCF0YXNrKSByZXR1cm5cclxuICAgICAgICBwZW5kaW5nLmRlbGV0ZShqc29uLmVjaG8pXHJcbiAgICAgICAgY2xlYXJUaW1lb3V0KHRhc2sudGltZXIpXHJcbiAgICAgICAgaWYgKGpzb24uc3RhdHVzID09PSAnb2snIHx8IGpzb24ucmV0Y29kZSA9PT0gMCkgdGFzay5yZXNvbHZlKGpzb24uZGF0YSlcclxuICAgICAgICBlbHNlIHRhc2sucmVqZWN0KG5ldyBPbmVCb3RFcnJvcignd3MnLCBqc29uKSlcclxuICAgICAgICByZXR1cm5cclxuICAgICAgfVxyXG4gICAgICBpZiAoanNvbi5wb3N0X3R5cGUpIHtcclxuICAgICAgICB0cnkge1xyXG4gICAgICAgICAgb3B0aW9ucy5vbkV2ZW50Py4oanNvbiBhcyBPbmVCb3RFdmVudClcclxuICAgICAgICB9IGNhdGNoIChlcnJvcikge1xyXG4gICAgICAgICAgb3B0aW9ucy5sb2cud2FybignXHU1OTA0XHU3NDA2XHU0RThCXHU0RUY2XHU1MUZBXHU5NTE5XHVGRjFBJywgKGVycm9yIGFzIEVycm9yKS5tZXNzYWdlKVxyXG4gICAgICAgIH1cclxuICAgICAgfVxyXG4gICAgfVxyXG4gICAgc29ja2V0Lm9uY2xvc2UgPSAoZXZlbnQpOiB2b2lkID0+IHtcclxuICAgICAgaWYgKHdzID09PSBzb2NrZXQpIHdzID0gbnVsbFxyXG4gICAgICBmb3IgKGNvbnN0IFtlY2hvLCB0YXNrXSBvZiBwZW5kaW5nKSB7XHJcbiAgICAgICAgY2xlYXJUaW1lb3V0KHRhc2sudGltZXIpXHJcbiAgICAgICAgdGFzay5yZWplY3QobmV3IE9uZUJvdEVycm9yKCd3cycsIHsgbWVzc2FnZTogJ1x1OEZERVx1NjNBNVx1NjVBRFx1NUYwMCcgfSkpXHJcbiAgICAgICAgcGVuZGluZy5kZWxldGUoZWNobylcclxuICAgICAgfVxyXG4gICAgICBpZiAoIXN0b3BwZWQpIHtcclxuICAgICAgICBzZXRTdGF0ZSgnZGlzY29ubmVjdGVkJywgYGNvZGUgJHtldmVudD8uY29kZSA/PyAnJ31gKVxyXG4gICAgICAgIHNjaGVkdWxlKClcclxuICAgICAgfVxyXG4gICAgfVxyXG4gICAgc29ja2V0Lm9uZXJyb3IgPSAoKTogdm9pZCA9PiB7XHJcbiAgICAgIC8vIFx1OTUxOVx1OEJFRlx1N0VDNlx1ODI4Mlx1NzUzMSBvbmNsb3NlIFx1N0VERlx1NEUwMFx1NTkwNFx1NzQwNlx1RkYwQ1x1OEZEOVx1OTFDQ1x1NEZERFx1NjMwMVx1NUI4OVx1OTc1OVxyXG4gICAgfVxyXG4gIH1cclxuXHJcbiAgcmV0dXJuIHtcclxuICAgIGNhbGwsXHJcbiAgICBzdGFydCgpOiB2b2lkIHtcclxuICAgICAgaWYgKCFzdG9wcGVkKSByZXR1cm5cclxuICAgICAgc3RvcHBlZCA9IGZhbHNlXHJcbiAgICAgIGJhY2tvZmYgPSBSRUNPTk5FQ1RfTUlOXHJcbiAgICAgIGNvbm5lY3QoKVxyXG4gICAgfSxcclxuICAgIHN0b3AoKTogdm9pZCB7XHJcbiAgICAgIHN0b3BwZWQgPSB0cnVlXHJcbiAgICAgIGlmICh0aW1lcikgY2xlYXJUaW1lb3V0KHRpbWVyKVxyXG4gICAgICB0aW1lciA9IG51bGxcclxuICAgICAgc2V0U3RhdGUoJ3N0b3BwZWQnKVxyXG4gICAgICB0cnkge1xyXG4gICAgICAgIHdzPy5jbG9zZSgpXHJcbiAgICAgIH0gY2F0Y2gge1xyXG4gICAgICAgIC8vIFx1NTE3M1x1NEUwRFx1NEUwQVx1NUMzMVx1N0I5N1x1NEU4Nlx1RkYwQ1x1NEUwQlx1NkIyMSBzdGFydCBcdTRGMUFcdTY1QjBcdTVFRkFcclxuICAgICAgfVxyXG4gICAgICB3cyA9IG51bGxcclxuICAgIH0sXHJcbiAgICByZXN0YXJ0KCk6IHZvaWQge1xyXG4gICAgICB0aGlzLnN0b3AoKVxyXG4gICAgICB0aGlzLnN0YXJ0KClcclxuICAgIH0sXHJcbiAgICBnZXQgc3RhdGUoKTogT25lQm90U3RhdGUge1xyXG4gICAgICByZXR1cm4gc3RhdGVcclxuICAgIH0sXHJcbiAgfVxyXG59XHJcbiIsICIvLyBMdW1hIFx1MDBCNyBPbmVCb3QgXHU0RThCXHU0RUY2IC8gXHU2RDg4XHU2MDZGXHU2QkI1XHU3Njg0XHU4OUUzXHU2NzkwXHVGRjA4XHU3RUFGXHU1MUZEXHU2NTcwXHVGRjBDXHU0RTBEXHU0RjlEXHU4RDU2XHU0RUZCXHU0RjU1XHU1OTE2XHU5MEU4XHU2QTIxXHU1NzU3XHVGRjA5XHJcbi8vXHJcbi8vIFx1OEZEOVx1NEUwMFx1NUM0Mlx1NTNFQVx1NTA1QVx1MzAwQ1x1NjI4QVx1NTM0Rlx1OEJBRVx1NjU3MFx1NjM2RVx1NTNEOFx1NjIxMFx1NEUwMFx1NEUyQVx1ODBGRFx1OEJGQlx1NzY4NFx1N0VEM1x1Njc4NFx1MzAwRFx1RkYwQ1x1NEUwRFx1NTA1QVx1NEUxQVx1NTJBMVx1NTIyNFx1NjVBRFx1RkYwOFx1NzY3RFx1NTQwRFx1NTM1NVx1MzAwMVx1NTZERVx1NEUwRFx1NTZERVx1OTBGRFx1NTcyOCBjaGF0LyBcdTVDNDJcdUZGMDlcdTMwMDJcclxuXHJcbmltcG9ydCB0eXBlIHsgT25lQm90RXZlbnQsIE9uZUJvdE1lc3NhZ2UsIE9uZUJvdFNlZ21lbnQgfSBmcm9tICcuL3R5cGVzLmpzJ1xyXG5cclxuLyoqXHJcbiAqIFx1NjI4QVx1NkQ4OFx1NjA2Rlx1NjcyQ1x1NEY1M1x1N0VERlx1NEUwMFx1NjIxMFx1NkQ4OFx1NjA2Rlx1NkJCNVx1NjU3MFx1N0VDNFx1MzAwMlx1NUI1N1x1N0IyNlx1NEUzMlx1NUY2Mlx1NjAwMVx1RkYwOENRIFx1NzgwMVx1RkYwOVx1NUY1M1x1NEY1Q1x1NEUwMFx1NkJCNSB0ZXh0XHVGRjBDXHU0RTBEXHU4OUUzXHU2NzkwIENRIFx1NzgwMVx1MzAwMlxyXG4gKiBAcGFyYW0gbWVzc2FnZSBcdTRFOEJcdTRFRjZcdTkxQ0NcdTc2ODQgbWVzc2FnZSBcdTVCNTdcdTZCQjVcdTMwMDJcclxuICogQHJldHVybnMgXHU2RDg4XHU2MDZGXHU2QkI1XHU2NTcwXHU3RUM0XHVGRjFCXHU2Q0ExXHU2NzA5XHU2RDg4XHU2MDZGXHU2NUY2XHU2NjJGXHU3QTdBXHU2NTcwXHU3RUM0XHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gc2VnbWVudHNPZihtZXNzYWdlOiBPbmVCb3RNZXNzYWdlIHwgdW5kZWZpbmVkKTogT25lQm90U2VnbWVudFtdIHtcclxuICBpZiAoQXJyYXkuaXNBcnJheShtZXNzYWdlKSkgcmV0dXJuIG1lc3NhZ2VcclxuICBpZiAodHlwZW9mIG1lc3NhZ2UgPT09ICdzdHJpbmcnICYmIG1lc3NhZ2UpIHJldHVybiBbeyB0eXBlOiAndGV4dCcsIGRhdGE6IHsgdGV4dDogbWVzc2FnZSB9IH1dXHJcbiAgcmV0dXJuIFtdXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTUzRDZcdTRFMDBcdTRFMkFcdTZEODhcdTYwNkZcdTZCQjVcdTkxQ0NcdTc2ODRcdTVCNTdcdTdCMjZcdTRFMzJcdTVCNTdcdTZCQjVcdTMwMDJcclxuICogQHBhcmFtIHNlZ21lbnQgXHU2RDg4XHU2MDZGXHU2QkI1XHUzMDAyXHJcbiAqIEBwYXJhbSBrZXkgZGF0YSBcdTkxQ0NcdTc2ODRcdTk1MkVcdTU0MERcdTMwMDJcclxuICogQHJldHVybnMgXHU1QjU3XHU3QjI2XHU0RTMyXHU1MDNDXHVGRjFCXHU0RTBEXHU2NjJGXHU1QjU3XHU3QjI2XHU0RTMyXHU2NUY2XHU3RUQ5XHU3QTdBXHU0RTMyXHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiBkYXRhU3RyaW5nKHNlZ21lbnQ6IE9uZUJvdFNlZ21lbnQsIGtleTogc3RyaW5nKTogc3RyaW5nIHtcclxuICBjb25zdCB2YWx1ZSA9IHNlZ21lbnQuZGF0YT8uW2tleV1cclxuICByZXR1cm4gdHlwZW9mIHZhbHVlID09PSAnc3RyaW5nJyA/IHZhbHVlIDogdHlwZW9mIHZhbHVlID09PSAnbnVtYmVyJyA/IFN0cmluZyh2YWx1ZSkgOiAnJ1xyXG59XHJcblxyXG4vKipcclxuICogXHU2MjhBXHU2RDg4XHU2MDZGXHU2QkI1XHU2MkZDXHU2MjEwXHU3RUFGXHU2NTg3XHU2NzJDXHVGRjFBdGV4dCBcdTZCQjVcdTUzOUZcdTY4MzdcdTYyRkNcdUZGMENcdTUxNzZcdTVCODNcdTZCQjVcdTc1MjggW1x1NTZGRVx1NzI0N10gLyBbYXQ6MTIzXSBcdTRFNEJcdTdDN0JcdTc2ODRcdTUzNjBcdTRGNERcdTdCMjZcdUZGMENcclxuICogXHU4RkQ5XHU2ODM3XHU2NUU1XHU1RkQ3XHU1NDhDXHU1NDBFXHU3RUVEXHU3Njg0XHU0RTBBXHU0RTBCXHU2NTg3XHU2MkZDXHU4OEM1XHU5MEZEXHU0RTBEXHU0RjFBXHU0RTIyXHU3RUQzXHU2Nzg0XHU0RkUxXHU2MDZGXHUzMDAyXHJcbiAqIEBwYXJhbSBtZXNzYWdlIFx1NEU4Qlx1NEVGNlx1OTFDQ1x1NzY4NCBtZXNzYWdlIFx1NUI1N1x1NkJCNVx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTUzRUZcdTc2RjRcdTYzQTVcdTVDNTVcdTc5M0FcdTc2ODRcdTRFMDBcdTg4NENcdTY1ODdcdTY3MkNcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBwbGFpblRleHQobWVzc2FnZTogT25lQm90TWVzc2FnZSB8IHVuZGVmaW5lZCk6IHN0cmluZyB7XHJcbiAgcmV0dXJuIHNlZ21lbnRzT2YobWVzc2FnZSlcclxuICAgIC5tYXAoKHNlZ21lbnQpID0+IHtcclxuICAgICAgaWYgKHNlZ21lbnQudHlwZSA9PT0gJ3RleHQnKSByZXR1cm4gZGF0YVN0cmluZyhzZWdtZW50LCAndGV4dCcpXHJcbiAgICAgIGlmIChzZWdtZW50LnR5cGUgPT09ICdhdCcpIHJldHVybiBgW2F0OiR7ZGF0YVN0cmluZyhzZWdtZW50LCAncXEnKX1dYFxyXG4gICAgICBpZiAoc2VnbWVudC50eXBlID09PSAncmVwbHknKSByZXR1cm4gYFtyZXBseToke2RhdGFTdHJpbmcoc2VnbWVudCwgJ2lkJyl9XWBcclxuICAgICAgcmV0dXJuIGBbJHtzZWdtZW50LnR5cGV9XWBcclxuICAgIH0pXHJcbiAgICAuam9pbignJylcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NjUzNlx1OTZDNlx1NkQ4OFx1NjA2Rlx1OTFDQyBAIFx1NTIzMFx1NzY4NCBRUSBcdTUzRjdcdUZGMDhcdTRFMERcdTU0MkIgQFx1NTE2OFx1NEY1M1x1NjIxMFx1NTQ1OFx1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gbWVzc2FnZSBcdTRFOEJcdTRFRjZcdTkxQ0NcdTc2ODQgbWVzc2FnZSBcdTVCNTdcdTZCQjVcdTMwMDJcclxuICogQHJldHVybnMgUVEgXHU1M0Y3XHU1QjU3XHU3QjI2XHU0RTMyXHU2NTcwXHU3RUM0XHVGRjBDXHU2MzA5XHU1MUZBXHU3M0IwXHU5ODdBXHU1RThGXHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gYXRUYXJnZXRzKG1lc3NhZ2U6IE9uZUJvdE1lc3NhZ2UgfCB1bmRlZmluZWQpOiBzdHJpbmdbXSB7XHJcbiAgY29uc3Qgb3V0OiBzdHJpbmdbXSA9IFtdXHJcbiAgZm9yIChjb25zdCBzZWdtZW50IG9mIHNlZ21lbnRzT2YobWVzc2FnZSkpIHtcclxuICAgIGlmIChzZWdtZW50LnR5cGUgIT09ICdhdCcpIGNvbnRpbnVlXHJcbiAgICBjb25zdCBxcSA9IGRhdGFTdHJpbmcoc2VnbWVudCwgJ3FxJylcclxuICAgIGlmIChxcSAmJiBxcSAhPT0gJ2FsbCcpIG91dC5wdXNoKHFxKVxyXG4gIH1cclxuICByZXR1cm4gb3V0XHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTUzRDZcdTZEODhcdTYwNkZcdTVGMTVcdTc1MjhcdTc2ODRcdTkwQTNcdTY3NjFcdTZEODhcdTYwNkYgaWRcdUZGMDhcdTVGMTVcdTc1MjhcdTU2REVcdTU5MERcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIG1lc3NhZ2UgXHU0RThCXHU0RUY2XHU5MUNDXHU3Njg0IG1lc3NhZ2UgXHU1QjU3XHU2QkI1XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NkQ4OFx1NjA2RiBpZCBcdTVCNTdcdTdCMjZcdTRFMzJcdUZGMUJcdTZDQTFcdTY3MDlcdTVGMTVcdTc1MjhcdTY1RjZcdTY2MkZcdTdBN0FcdTRFMzJcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiByZXBseUlkT2YobWVzc2FnZTogT25lQm90TWVzc2FnZSB8IHVuZGVmaW5lZCk6IHN0cmluZyB7XHJcbiAgZm9yIChjb25zdCBzZWdtZW50IG9mIHNlZ21lbnRzT2YobWVzc2FnZSkpIHtcclxuICAgIGlmIChzZWdtZW50LnR5cGUgPT09ICdyZXBseScpIHJldHVybiBkYXRhU3RyaW5nKHNlZ21lbnQsICdpZCcpXHJcbiAgfVxyXG4gIHJldHVybiAnJ1xyXG59XHJcblxyXG4vKipcclxuICogXHU1MjI0XHU2NUFEXHU0RThCXHU0RUY2XHU1QzVFXHU0RThFXHU1NEVBXHU3OUNEXHU0RjFBXHU4QkREXHVGRjBDXHU1RTc2XHU3RUQ5XHU1MUZBXHU0RjFBXHU4QkREXHU5NTJFXHUzMDAyXHJcbiAqIFx1NEYxQVx1OEJERFx1OTUyRVx1NjYyRlx1MzAwQ1x1NEUwMFx1NEUyQSBRUSBcdTRGMUFcdThCRERcdTVCRjlcdTVFOTRcdTRFMDBcdTRFMkEgRFNIIFx1NEYxQVx1OEJERFx1MzAwRFx1NzY4NFx1N0QyMlx1NUYxNVx1RkYwQ1x1NEUwQlx1NEUwMFx1NkI2NVx1NTA1QVx1ODA0QVx1NTkyOVx1NjVGNlx1NzZGNFx1NjNBNVx1NzUyOFx1MzAwMlxyXG4gKiBAcGFyYW0gZXZlbnQgXHU1MzlGXHU1OUNCXHU0RThCXHU0RUY2XHUzMDAyXHJcbiAqIEByZXR1cm5zIGNoYXQgXHU3QzdCXHU1NzhCXHUzMDAxY2hhdElkIFx1NTQ4Q1x1OTUyRVx1RkYxQlx1NEUwRFx1NjYyRlx1NkQ4OFx1NjA2Rlx1NEU4Qlx1NEVGNlx1NjVGNiBjaGF0IFx1NEUzQSBvdGhlclx1MzAwMVx1OTUyRVx1NEUzQVx1N0E3QVx1NEUzMlx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIGNoYXRPZihldmVudDogT25lQm90RXZlbnQpOiB7IGNoYXQ6ICdwcml2YXRlJyB8ICdncm91cCcgfCAnb3RoZXInOyBjaGF0SWQ6IHN0cmluZzsga2V5OiBzdHJpbmcgfSB7XHJcbiAgaWYgKGV2ZW50LnBvc3RfdHlwZSAhPT0gJ21lc3NhZ2UnICYmIGV2ZW50LnBvc3RfdHlwZSAhPT0gJ21lc3NhZ2Vfc2VudCcpIHJldHVybiB7IGNoYXQ6ICdvdGhlcicsIGNoYXRJZDogJycsIGtleTogJycgfVxyXG4gIGlmIChldmVudC5tZXNzYWdlX3R5cGUgPT09ICdncm91cCcgJiYgZXZlbnQuZ3JvdXBfaWQgIT09IHVuZGVmaW5lZCkge1xyXG4gICAgY29uc3QgY2hhdElkID0gU3RyaW5nKGV2ZW50Lmdyb3VwX2lkKVxyXG4gICAgcmV0dXJuIHsgY2hhdDogJ2dyb3VwJywgY2hhdElkLCBrZXk6IGBncm91cDoke2NoYXRJZH1gIH1cclxuICB9XHJcbiAgaWYgKGV2ZW50Lm1lc3NhZ2VfdHlwZSA9PT0gJ3ByaXZhdGUnICYmIGV2ZW50LnVzZXJfaWQgIT09IHVuZGVmaW5lZCkge1xyXG4gICAgY29uc3QgY2hhdElkID0gU3RyaW5nKGV2ZW50LnVzZXJfaWQpXHJcbiAgICByZXR1cm4geyBjaGF0OiAncHJpdmF0ZScsIGNoYXRJZCwga2V5OiBgcHJpdmF0ZToke2NoYXRJZH1gIH1cclxuICB9XHJcbiAgcmV0dXJuIHsgY2hhdDogJ290aGVyJywgY2hhdElkOiAnJywga2V5OiAnJyB9XHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTdFRDlcdTY1RTVcdTVGRDdcdTc1MjhcdTc2ODRcdTRFMDBcdTUzRTVcdThCRERcdTY0NThcdTg5ODFcdUZGMUFcdTdDN0JcdTU3OEIgKyBcdThDMDFcdTUzRDFcdTc2ODQgKyBcdThCRjRcdTRFODZcdTRFQzBcdTRFNDhcdUZGMDhcdTYyMkFcdTY1QURcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIGV2ZW50IFx1NTM5Rlx1NTlDQlx1NEU4Qlx1NEVGNlx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTRFMDBcdTg4NENcdTYzQ0ZcdThGRjBcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBkZXNjcmliZUV2ZW50KGV2ZW50OiBPbmVCb3RFdmVudCk6IHN0cmluZyB7XHJcbiAgY29uc3QgcG9zdCA9IGV2ZW50LnBvc3RfdHlwZSB8fCAnPydcclxuICBpZiAocG9zdCAhPT0gJ21lc3NhZ2UnICYmIHBvc3QgIT09ICdtZXNzYWdlX3NlbnQnKSB7XHJcbiAgICBjb25zdCBleHRyYSA9IGV2ZW50Lm5vdGljZV90eXBlIHx8IGV2ZW50LnJlcXVlc3RfdHlwZSB8fCBldmVudC5tZXRhX2V2ZW50X3R5cGUgfHwgJydcclxuICAgIHJldHVybiBgJHtwb3N0fSR7ZXh0cmEgPyAnLycgKyBTdHJpbmcoZXh0cmEpIDogJyd9YFxyXG4gIH1cclxuICBjb25zdCB7IGNoYXQsIGNoYXRJZCB9ID0gY2hhdE9mKGV2ZW50KVxyXG4gIGNvbnN0IHdobyA9IFN0cmluZyhldmVudC51c2VyX2lkID8/ICc/JylcclxuICBjb25zdCBuYW1lID0gZXZlbnQuc2VuZGVyPy5jYXJkIHx8IGV2ZW50LnNlbmRlcj8ubmlja25hbWUgfHwgJydcclxuICBjb25zdCB0ZXh0ID0gcGxhaW5UZXh0KGV2ZW50Lm1lc3NhZ2UpXHJcbiAgY29uc3Qgc2hvcnQgPSB0ZXh0Lmxlbmd0aCA+IDYwID8gYCR7dGV4dC5zbGljZSgwLCA2MCl9XHUyMDI2YCA6IHRleHRcclxuICByZXR1cm4gYCR7cG9zdH0vJHtjaGF0fSAke2NoYXRJZH0gXHUyMTkwICR7d2hvfSR7bmFtZSA/IGAoJHtuYW1lfSlgIDogJyd9OiAke3Nob3J0fWBcclxufVxyXG4iLCAiLy8gTHVtYSBcdTAwQjcgU25vd0x1bWEgXHU2OEMwXHU2RDRCXHVGRjFBXHU0RTNCXHU0RUJBXHU4MUVBXHU1REYxXHU4OUUzXHU1MzhCXHU1OTdEXHU3Njg0XHU5MEEzXHU0RUZEXHU1NzI4XHU0RTBEXHU1NzI4XHUzMDAxXHU1QjgzXHU3Njg0IE9uZUJvdCBcdTdBRUZcdTUzRTNcdTU0OEMgdG9rZW4gXHU2NjJGXHU1OTFBXHU1QzExXHUzMDAxXHU3RjUxXHU1MTczXHU2RDNCXHU2Q0ExXHU2RDNCXHUzMDAyXHJcbi8vXHJcbi8vIFx1NTNFQVx1MzAwQ1x1NzcwQlx1MzAwRFx1NEUwRFx1MzAwQ1x1N0JBMVx1MzAwRFx1RkYxQVx1NEUwRFx1NEUwQlx1OEY3RFx1MzAwMVx1NEUwRFx1ODlFM1x1NTM4Qlx1MzAwMVx1NEUwRFx1NTQyRlx1NTJBOFx1MzAwMVx1NEUwRFx1NjZGRlx1NEUzQlx1NEVCQVx1NTQwQ1x1NjEwRlx1NTM0Rlx1OEJBRVx1RkYwOEVVTEEgNS40IFx1NzY4NFx1OEZCOVx1NzU0Q1x1RkYwOVx1MzAwMlxyXG4vLyBcdTU0MkZcdTUwNUNcdTMwMDFcdTZDRThcdTUxNjVcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTY1M0VcdTU3MjggbWFuYWdlci50c1x1RkYwOFx1NEUwQlx1NEUwMFx1OTYzNlx1NkJCNVx1RkYwOVx1RkYwQ1x1OEZEOVx1OTFDQ1x1NTNFQVx1NjNEMFx1NEY5Qlx1NjcwMFx1NUMwRlx1OEZERVx1NjNBNVx1OTVFRFx1NzNBRlx1ODk4MVx1NzUyOFx1NzY4NFx1OEJGQlx1ODBGRFx1NTI5Qlx1MzAwMlxyXG5cclxuaW1wb3J0IG5ldCBmcm9tICdub2RlOm5ldCdcclxuaW1wb3J0IHsgZXhpc3RzU3luYywgcmVhZEZpbGVTeW5jIH0gZnJvbSAnbm9kZTpmcydcclxuaW1wb3J0IHsgam9pbiB9IGZyb20gJ25vZGU6cGF0aCdcclxuXHJcbmltcG9ydCB7IHJlZ2lzdGVyU2VjcmV0IH0gZnJvbSAnLi4vLi4vY29yZS9yZWRhY3QuanMnXHJcbmltcG9ydCB0eXBlIHsgT25lQm90RW5kcG9pbnQgfSBmcm9tICcuLi90eXBlcy5qcydcclxuXHJcbi8qKiBTbm93THVtYSBcdTc2ODRcdTRFMEJcdThGN0RcdTU3MzBcdTU3NDBcdUZGMUFcdTk3NjJcdTY3N0ZcdTRFMEFcdTdFRDlcdTRFM0JcdTRFQkFcdTYzMDdcdThERUZcdTc1MjhcdTMwMDIgKi9cclxuZXhwb3J0IGNvbnN0IERPV05MT0FEX1BBR0UgPSAnaHR0cHM6Ly9naXRodWIuY29tL1Nub3dMdW1hL1Nub3dMdW1hL3JlbGVhc2VzL2xhdGVzdCdcclxuXHJcbi8qKiBcdTVCODlcdTg4QzVcdTY4QzBcdTZENEJcdTdFRDNcdTY3OUNcdUZGMUFcdTVCNTdcdTZCQjVcdTYwNTJcdTVCOUFcdTVCNThcdTU3MjhcdUZGMENcdTg4QzVcdTZDQTFcdTg4QzVcdTc3MEIgaW5zdGFsbGVkXHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgSW5zdGFsbEluZm8ge1xyXG4gIC8qKiBcdTc2RUVcdTVGNTVcdTkxQ0NcdTY3MDlcdTZDQTFcdTY3MDkgaW5kZXgubWpzXHUzMDAyICovXHJcbiAgaW5zdGFsbGVkOiBib29sZWFuXHJcbiAgLyoqIFx1NkNBMVx1ODhDNSAvIFx1ODhDNVx1NUY5N1x1NEUwRFx1NUJGOVx1NzY4NFx1NTM5Rlx1NTZFMFx1RkYxQlx1ODhDNVx1NTk3RFx1NEU4Nlx1NjYyRlx1N0E3QVx1NEUzMlx1MzAwMiAqL1xyXG4gIHJlYXNvbjogc3RyaW5nXHJcbiAgLyoqIFx1ODlDNFx1ODMwM1x1NTMxNlx1NTQwRVx1NzY4NFx1NzZFRVx1NUY1NVx1OERFRlx1NUY4NFx1MzAwMiAqL1xyXG4gIGRpcjogc3RyaW5nXHJcbiAgLyoqIFx1NTE2NVx1NTNFM1x1NjU4N1x1NEVGNlx1N0VERFx1NUJGOVx1OERFRlx1NUY4NFx1MzAwMiAqL1xyXG4gIGVudHJ5OiBzdHJpbmdcclxuICAvKiogXHU4MUVBXHU1RTI2XHU3Njg0IG5vZGUuZXhlXHVGRjFCXHU3QTdBID0gXHU3NTI4XHU1QkJGXHU0RTNCXHU4RkRCXHU3QTBCXHU3Njg0IE5vZGUgXHU1NDJGXHU1MkE4XHUzMDAyICovXHJcbiAgbm9kZUV4ZTogc3RyaW5nXHJcbiAgLyoqIFx1NzI0OFx1NjcyQ1x1NTNGN1x1RkYwQ1x1OEJGQlx1NEUwRFx1NTIzMFx1NUMzMVx1NjYyRiAnPydcdTMwMDIgKi9cclxuICB2ZXJzaW9uOiBzdHJpbmdcclxufVxyXG5cclxuLyoqIFx1NEVDRSBTbm93THVtYSBcdTkxNERcdTdGNkVcdTkxQ0NcdThCRkJcdTUxRkFcdTY3NjVcdTc2ODRcdTdGNTFcdTUxNzNcdTU3MzBcdTU3NDBcdUZGMDhcdTVFMjYgZm91bmQgXHU4ODY4XHU3OTNBXHU4MUYzXHU1QzExXHU4QkZCXHU1MjMwXHU0RTAwXHU0RTJBXHVGRjA5XHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgRGV0ZWN0ZWRFbmRwb2ludCBleHRlbmRzIE9uZUJvdEVuZHBvaW50IHtcclxuICBmb3VuZDogYm9vbGVhblxyXG59XHJcblxyXG4vKipcclxuICogXHU4QkZCIEpTT04gXHU2NTg3XHU0RUY2XHVGRjBDXHU1NzRGXHU2Mzg5XHU1QzMxXHU4RkQ0XHU1NkRFIG51bGxcdUZGMDhTbm93THVtYSBcdTc2ODRcdTkxNERcdTdGNkVcdTUzRUZcdTgwRkRcdTg4QUJcdTRFQkFcdTYyNEJcdTY1MzlcdThGQzdcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIGZpbGUgXHU2NTg3XHU0RUY2XHU4REVGXHU1Rjg0XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1ODlFM1x1Njc5MFx1N0VEM1x1Njc5Q1x1NjIxNiBudWxsXHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiByZWFkSnNvblNhZmUoZmlsZTogc3RyaW5nKTogdW5rbm93biB7XHJcbiAgdHJ5IHtcclxuICAgIGxldCB0ZXh0ID0gcmVhZEZpbGVTeW5jKGZpbGUsICd1dGY4JylcclxuICAgIGlmICh0ZXh0LmNoYXJDb2RlQXQoMCkgPT09IDB4ZmVmZikgdGV4dCA9IHRleHQuc2xpY2UoMSlcclxuICAgIHJldHVybiBKU09OLnBhcnNlKHRleHQpXHJcbiAgfSBjYXRjaCB7XHJcbiAgICByZXR1cm4gbnVsbFxyXG4gIH1cclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NTNENlx1NUJGOVx1OEM2MVx1NEUwQVx1NzY4NFx1NjdEMFx1NEUyQVx1NUI1MFx1NUJGOVx1OEM2MVx1RkYwOFx1NEUwRFx1NjYyRlx1NUJGOVx1OEM2MVx1NUMzMVx1N0VEOVx1N0E3QVx1NUJGOVx1OEM2MVx1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gdmFsdWUgXHU2NzJBXHU3N0U1XHU1MDNDXHUzMDAyXHJcbiAqIEBwYXJhbSBrZXkgXHU5NTJFXHU1NDBEXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NUI1MFx1NUJGOVx1OEM2MVx1RkYwQ1x1NEZERFx1OEJDMVx1NTNFRlx1NUI4OVx1NTE2OFx1OEJGQlx1NUM1RVx1NjAyN1x1MzAwMlxyXG4gKi9cclxuZnVuY3Rpb24gb2JqZWN0QXQodmFsdWU6IHVua25vd24sIGtleTogc3RyaW5nKTogUmVjb3JkPHN0cmluZywgdW5rbm93bj4ge1xyXG4gIGlmICghdmFsdWUgfHwgdHlwZW9mIHZhbHVlICE9PSAnb2JqZWN0JykgcmV0dXJuIHt9XHJcbiAgY29uc3QgY2hpbGQgPSAodmFsdWUgYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj4pW2tleV1cclxuICByZXR1cm4gY2hpbGQgJiYgdHlwZW9mIGNoaWxkID09PSAnb2JqZWN0JyA/IChjaGlsZCBhcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPikgOiB7fVxyXG59XHJcblxyXG4vKipcclxuICogXHU1M0Q2XHU1QkY5XHU4QzYxXHU0RTBBXHU3Njg0XHU1QjU3XHU3QjI2XHU0RTMyXHU1QjU3XHU2QkI1XHUzMDAyXHJcbiAqIEBwYXJhbSB2YWx1ZSBcdTY3MkFcdTc3RTVcdTUwM0NcdTMwMDJcclxuICogQHBhcmFtIGtleSBcdTk1MkVcdTU0MERcdTMwMDJcclxuICogQHJldHVybnMgXHU1QjU3XHU3QjI2XHU0RTMyXHVGRjFCXHU0RTBEXHU2NjJGXHU1QjU3XHU3QjI2XHU0RTMyXHU2NUY2XHU3RUQ5XHU3QTdBXHU0RTMyXHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiBzdHJpbmdBdCh2YWx1ZTogdW5rbm93biwga2V5OiBzdHJpbmcpOiBzdHJpbmcge1xyXG4gIGlmICghdmFsdWUgfHwgdHlwZW9mIHZhbHVlICE9PSAnb2JqZWN0JykgcmV0dXJuICcnXHJcbiAgY29uc3QgY2hpbGQgPSAodmFsdWUgYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj4pW2tleV1cclxuICByZXR1cm4gdHlwZW9mIGNoaWxkID09PSAnc3RyaW5nJyA/IGNoaWxkIDogJydcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NTNENlx1NjU3MFx1N0VDNFx1OTFDQ1x1N0IyQ1x1NEUwMFx1NEUyQVx1MzAwQ2VuYWJsZSBcdTRFMERcdTRFM0EgZmFsc2VcdTMwMERcdTc2ODRcdTUxNDNcdTdEMjBcdUZGMUJcdTkwRkRcdTZDQTFcdTY3MDlcdTVDMzFcdTkwMDBcdTU2REVcdTdCMkNcdTRFMDBcdTRFMkFcdTUxNDNcdTdEMjBcdTMwMDJcclxuICogQHBhcmFtIGxpc3QgXHU2NzJBXHU3N0U1XHU1MDNDXHVGRjA4XHU2NzFGXHU2NzFCXHU2NjJGXHU2NTcwXHU3RUM0XHVGRjA5XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NjI3RVx1NTIzMFx1NzY4NFx1NTE0M1x1N0QyMFx1RkYxQlx1NkNBMVx1NjcwOVx1NTIxOSBudWxsXHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiBwaWNrU2VydmVyKGxpc3Q6IHVua25vd24pOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiB8IG51bGwge1xyXG4gIGlmICghQXJyYXkuaXNBcnJheShsaXN0KSkgcmV0dXJuIG51bGxcclxuICBjb25zdCBpdGVtcyA9IGxpc3QuZmlsdGVyKChpdGVtKTogaXRlbSBpcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiA9PiBCb29sZWFuKGl0ZW0pICYmIHR5cGVvZiBpdGVtID09PSAnb2JqZWN0JylcclxuICByZXR1cm4gaXRlbXMuZmluZCgoaXRlbSkgPT4gaXRlbS5lbmFibGUgIT09IGZhbHNlKSA/PyBpdGVtc1swXSA/PyBudWxsXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTY4QzBcdTZENEIgU25vd0x1bWEgXHU2NjJGXHU1NDI2XHU4OEM1XHU1OTdEXHUzMDAyXHJcbiAqIEBwYXJhbSBkaXIgXHU0RTNCXHU0RUJBXHU1ODZCXHU3Njg0XHU3NkVFXHU1RjU1XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NjhDMFx1NkQ0Qlx1N0VEM1x1Njc5Q1x1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIGRldGVjdEluc3RhbGwoZGlyOiBzdHJpbmcpOiBJbnN0YWxsSW5mbyB7XHJcbiAgY29uc3QgdGFyZ2V0ID0gU3RyaW5nKGRpciB8fCAnJykudHJpbSgpXHJcbiAgaWYgKCF0YXJnZXQpIHJldHVybiB7IGluc3RhbGxlZDogZmFsc2UsIHJlYXNvbjogJ1x1OEZEOFx1NkNBMVx1NTg2QiBTbm93THVtYSBcdTc2RUVcdTVGNTUnLCBkaXI6ICcnLCBlbnRyeTogJycsIG5vZGVFeGU6ICcnLCB2ZXJzaW9uOiAnJyB9XHJcbiAgaWYgKC9bXlxceDAwLVxceDdmXS8udGVzdCh0YXJnZXQpKSB7XHJcbiAgICByZXR1cm4geyBpbnN0YWxsZWQ6IGZhbHNlLCByZWFzb246ICdcdTc2RUVcdTVGNTVcdTkxQ0NcdTY3MDlcdTRFMkRcdTY1ODdcdUZGMENcdThCRjdcdTYzNjJcdTYyMTBcdTdFQUZcdTgyRjFcdTY1ODdcdThERUZcdTVGODRcdUZGMDhcdTRGOEJcdTU5ODIgRDpcXFxcU25vd0x1bWFcdUZGMDknLCBkaXI6IHRhcmdldCwgZW50cnk6ICcnLCBub2RlRXhlOiAnJywgdmVyc2lvbjogJycgfVxyXG4gIH1cclxuICBjb25zdCBlbnRyeSA9IGpvaW4odGFyZ2V0LCAnaW5kZXgubWpzJylcclxuICBpZiAoIWV4aXN0c1N5bmMoZW50cnkpKSB7XHJcbiAgICByZXR1cm4geyBpbnN0YWxsZWQ6IGZhbHNlLCByZWFzb246IGBcdTU3MjggJHt0YXJnZXR9IFx1OTFDQ1x1NkNBMVx1NjI3RVx1NTIzMCBpbmRleC5tanNcdUZGMENcdThCRjdcdTc4NkVcdThCQTRcdTg5RTNcdTUzOEJcdTRGNERcdTdGNkVgLCBkaXI6IHRhcmdldCwgZW50cnk6ICcnLCBub2RlRXhlOiAnJywgdmVyc2lvbjogJycgfVxyXG4gIH1cclxuICBjb25zdCBub2RlRXhlID0gam9pbih0YXJnZXQsICdub2RlLmV4ZScpXHJcbiAgY29uc3QgcmVsZWFzZSA9IHJlYWRKc29uU2FmZShqb2luKHRhcmdldCwgJ3JlbGVhc2UuanNvbicpKVxyXG4gIGNvbnN0IHBrZyA9IHJlYWRKc29uU2FmZShqb2luKHRhcmdldCwgJ3BhY2thZ2UuanNvbicpKVxyXG4gIGNvbnN0IHZlcnNpb24gPSBzdHJpbmdBdChyZWxlYXNlLCAndmVyc2lvbicpIHx8IHN0cmluZ0F0KHBrZywgJ3ZlcnNpb24nKSB8fCAnPydcclxuICByZXR1cm4geyBpbnN0YWxsZWQ6IHRydWUsIHJlYXNvbjogJycsIGRpcjogdGFyZ2V0LCBlbnRyeSwgbm9kZUV4ZTogZXhpc3RzU3luYyhub2RlRXhlKSA/IG5vZGVFeGUgOiAnJywgdmVyc2lvbiB9XHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTRFQ0UgU25vd0x1bWEgXHU3Njg0XHU5MTREXHU3RjZFXHU5MUNDXHU4QkZCXHU1MUZBXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU3Njg0IE9uZUJvdCBIVFRQIC8gV1MgXHU1NzMwXHU1NzQwXHU0RTBFIHRva2VuXHUzMDAyXHJcbiAqIFx1NTM1NVx1NTNGN1x1ODk4Nlx1NzZENlx1NjU4N1x1NEVGNiBvbmVib3RfPHVpbj4uanNvbiBcdTkxQ0MgbW9kZT1zbmFwc2hvdCBcdTY1RjZcdTg4NjhcdTc5M0FcdTMwMENcdTY1NzRcdTRFRkRcdTVGRUJcdTcxNjdcdTMwMERcdUZGMENcdTRFMERcdTUxOERcdTU0OENcdTUxNjhcdTVDNDBcdTUzRTBcdTUyQTBcdTMwMDJcclxuICogQHBhcmFtIGRpciBTbm93THVtYSBcdTc2RUVcdTVGNTVcdTMwMDJcclxuICogQHBhcmFtIHVpbiBcdTY3M0FcdTU2NjhcdTRFQkEgUVEgXHU1M0Y3XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NTczMFx1NTc0MFx1RkYxQlx1NEUwMFx1NEUyQVx1OTBGRFx1NkNBMVx1OEJGQlx1NTIzMFx1NjVGNiBmb3VuZD1mYWxzZVx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIHJlYWRPbmVCb3RFbmRwb2ludChkaXI6IHN0cmluZywgdWluOiBzdHJpbmcpOiBEZXRlY3RlZEVuZHBvaW50IHtcclxuICBjb25zdCBjZmdEaXIgPSBqb2luKFN0cmluZyhkaXIgfHwgJycpLnRyaW0oKSwgJ2NvbmZpZycpXHJcbiAgY29uc3QgZ2xvYmFsID0gcmVhZEpzb25TYWZlKGpvaW4oY2ZnRGlyLCAnb25lYm90Lmpzb24nKSlcclxuICBjb25zdCBwZXIgPSByZWFkSnNvblNhZmUoam9pbihjZmdEaXIsIGBvbmVib3RfJHtTdHJpbmcodWluIHx8ICcnKS50cmltKCl9Lmpzb25gKSlcclxuICBjb25zdCBzbmFwc2hvdCA9IHN0cmluZ0F0KHBlciwgJ21vZGUnKSA9PT0gJ3NuYXBzaG90J1xyXG4gIGNvbnN0IHNvdXJjZXMgPSBzbmFwc2hvdCA/IFtwZXJdIDogW2dsb2JhbCwgcGVyXS5maWx0ZXIoKGl0ZW0pID0+IGl0ZW0gIT09IG51bGwpXHJcbiAgbGV0IGh0dHA6IFJlY29yZDxzdHJpbmcsIHVua25vd24+IHwgbnVsbCA9IG51bGxcclxuICBsZXQgd3M6IFJlY29yZDxzdHJpbmcsIHVua25vd24+IHwgbnVsbCA9IG51bGxcclxuICBmb3IgKGNvbnN0IHNvdXJjZSBvZiBzb3VyY2VzKSB7XHJcbiAgICBjb25zdCBuZXR3b3JrcyA9IG9iamVjdEF0KHNvdXJjZSwgJ25ldHdvcmtzJylcclxuICAgIGNvbnN0IGZvdW5kSHR0cCA9IHBpY2tTZXJ2ZXIobmV0d29ya3MuaHR0cFNlcnZlcnMpXHJcbiAgICBjb25zdCBmb3VuZFdzID0gcGlja1NlcnZlcihuZXR3b3Jrcy53c1NlcnZlcnMpXHJcbiAgICBpZiAoZm91bmRIdHRwKSBodHRwID0gZm91bmRIdHRwXHJcbiAgICBpZiAoZm91bmRXcykgd3MgPSBmb3VuZFdzXHJcbiAgfVxyXG4gIGNvbnN0IGh0dHBTZXJ2ZXI6IFJlY29yZDxzdHJpbmcsIHVua25vd24+IHwgbnVsbCA9IGh0dHBcclxuICBjb25zdCB3c1NlcnZlcjogUmVjb3JkPHN0cmluZywgdW5rbm93bj4gfCBudWxsID0gd3NcclxuXHJcbiAgLyoqXHJcbiAgICogXHU3NkQxXHU1NDJDXHU1NzI4IDAuMC4wLjAgLyA6OiBcdTY1RjZcdTYzNjJcdTYyMTBcdTY3MkNcdTY3M0FcdTU2REVcdTczQUZcdTU3MzBcdTU3NDBcdTMwMDJcclxuICAgKiBAcGFyYW0gc2VydmVyIFx1OTE0RFx1N0Y2RVx1OTFDQ1x1NzY4NFx1NjcwRFx1NTJBMVx1OTg3OVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NTNFRlx1NzUyOFx1NEU4RVx1OEZERVx1NjNBNVx1NzY4NCBob3N0XHUzMDAyXHJcbiAgICovXHJcbiAgY29uc3QgaG9zdE9mID0gKHNlcnZlcjogUmVjb3JkPHN0cmluZywgdW5rbm93bj4gfCBudWxsKTogc3RyaW5nID0+IHtcclxuICAgIGNvbnN0IGhvc3QgPSBzdHJpbmdBdChzZXJ2ZXIsICdob3N0JylcclxuICAgIHJldHVybiAhaG9zdCB8fCBob3N0ID09PSAnMC4wLjAuMCcgfHwgaG9zdCA9PT0gJzo6JyA/ICcxMjcuMC4wLjEnIDogaG9zdFxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU1M0Q2XHU2NzBEXHU1MkExXHU5ODc5XHU5MUNDXHU3Njg0XHU3QUVGXHU1M0UzXHVGRjA4XHU1M0VGXHU4MEZEXHU2NjJGXHU2NTcwXHU1QjU3XHU2MjE2XHU1QjU3XHU3QjI2XHU0RTMyXHVGRjA5XHUzMDAyXHJcbiAgICogQHBhcmFtIHNlcnZlciBcdTkxNERcdTdGNkVcdTkxQ0NcdTc2ODRcdTY3MERcdTUyQTFcdTk4NzlcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTdBRUZcdTUzRTNcdTVCNTdcdTdCMjZcdTRFMzJcdUZGMUJcdThCRkJcdTRFMERcdTUyMzBcdTdFRDlcdTdBN0FcdTRFMzJcdTMwMDJcclxuICAgKi9cclxuICBjb25zdCBwb3J0T2YgPSAoc2VydmVyOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiB8IG51bGwpOiBzdHJpbmcgPT4ge1xyXG4gICAgaWYgKCFzZXJ2ZXIpIHJldHVybiAnJ1xyXG4gICAgY29uc3QgcG9ydCA9IHNlcnZlci5wb3J0XHJcbiAgICByZXR1cm4gdHlwZW9mIHBvcnQgPT09ICdudW1iZXInID8gU3RyaW5nKHBvcnQpIDogdHlwZW9mIHBvcnQgPT09ICdzdHJpbmcnID8gcG9ydCA6ICcnXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTUzRDZcdTY3MERcdTUyQTFcdTk4NzlcdTkxQ0NcdTc2ODQgcGF0aFx1RkYwOCcvJyBcdTdCNDlcdTRFOEVcdTZDQTFcdTY3MDlcdUZGMDlcdTMwMDJcclxuICAgKiBAcGFyYW0gc2VydmVyIFx1OTE0RFx1N0Y2RVx1OTFDQ1x1NzY4NFx1NjcwRFx1NTJBMVx1OTg3OVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NEVFNSAvIFx1NUYwMFx1NTkzNFx1NzY4NFx1OERFRlx1NUY4NFx1NjIxNlx1N0E3QVx1NEUzMlx1MzAwMlxyXG4gICAqL1xyXG4gIGNvbnN0IHBhdGhPZiA9IChzZXJ2ZXI6IFJlY29yZDxzdHJpbmcsIHVua25vd24+IHwgbnVsbCk6IHN0cmluZyA9PiB7XHJcbiAgICBjb25zdCBwYXRoID0gc3RyaW5nQXQoc2VydmVyLCAncGF0aCcpXHJcbiAgICByZXR1cm4gcGF0aCAmJiBwYXRoICE9PSAnLycgPyAocGF0aC5zdGFydHNXaXRoKCcvJykgPyBwYXRoIDogYC8ke3BhdGh9YCkgOiAnJ1xyXG4gIH1cclxuXHJcbiAgY29uc3QgaHR0cFBvcnQgPSBwb3J0T2YoaHR0cFNlcnZlcilcclxuICBjb25zdCB3c1BvcnQgPSBwb3J0T2Yod3NTZXJ2ZXIpXHJcbiAgY29uc3QgaHR0cFRva2VuID0gc3RyaW5nQXQoaHR0cFNlcnZlciwgJ2FjY2Vzc1Rva2VuJylcclxuICBjb25zdCB3c1Rva2VuID0gc3RyaW5nQXQod3NTZXJ2ZXIsICdhY2Nlc3NUb2tlbicpXHJcbiAgcmVnaXN0ZXJTZWNyZXQoaHR0cFRva2VuKVxyXG4gIHJlZ2lzdGVyU2VjcmV0KHdzVG9rZW4pXHJcbiAgcmV0dXJuIHtcclxuICAgIGh0dHBVcmw6IGh0dHBQb3J0ID8gYGh0dHA6Ly8ke2hvc3RPZihodHRwU2VydmVyKX06JHtodHRwUG9ydH0ke3BhdGhPZihodHRwU2VydmVyKX1gIDogJycsXHJcbiAgICB3c1VybDogd3NQb3J0ID8gYHdzOi8vJHtob3N0T2Yod3NTZXJ2ZXIpfToke3dzUG9ydH0ke3BhdGhPZih3c1NlcnZlcil9YCA6ICcnLFxyXG4gICAgaHR0cFRva2VuLFxyXG4gICAgd3NUb2tlbixcclxuICAgIGZvdW5kOiBCb29sZWFuKGh0dHBQb3J0IHx8IHdzUG9ydCksXHJcbiAgfVxyXG59XHJcblxyXG4vKipcclxuICogXHU0RUNFXHU1NzMwXHU1NzQwXHU5MUNDXHU2MkM2IGhvc3QgLyBwb3J0XHVGRjA4XHU2M0EyXHU3QUVGXHU1M0UzXHU3NTI4XHVGRjA5XHUzMDAyXHJcbiAqIEBwYXJhbSB1cmwgaHR0cChzKS93cyhzKSBcdTU3MzBcdTU3NDBcdTMwMDJcclxuICogQHJldHVybnMgaG9zdCBcdTRFMEUgcG9ydFx1RkYxQlx1ODlFM1x1Njc5MFx1NEUwRFx1NTFGQVx1Njc2NVx1N0VEOSBudWxsXHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gZW5kcG9pbnRIb3N0UG9ydCh1cmw6IHN0cmluZyk6IHsgaG9zdDogc3RyaW5nOyBwb3J0OiBudW1iZXIgfSB8IG51bGwge1xyXG4gIHRyeSB7XHJcbiAgICBjb25zdCBwYXJzZWQgPSBuZXcgVVJMKFN0cmluZyh1cmwgfHwgJycpKVxyXG4gICAgY29uc3QgcG9ydCA9IE51bWJlcihwYXJzZWQucG9ydCB8fCAocGFyc2VkLnByb3RvY29sID09PSAnaHR0cHM6JyB8fCBwYXJzZWQucHJvdG9jb2wgPT09ICd3c3M6JyA/IDQ0MyA6IDgwKSlcclxuICAgIHJldHVybiBwYXJzZWQuaG9zdG5hbWUgJiYgcG9ydCA/IHsgaG9zdDogcGFyc2VkLmhvc3RuYW1lLCBwb3J0IH0gOiBudWxsXHJcbiAgfSBjYXRjaCB7XHJcbiAgICByZXR1cm4gbnVsbFxyXG4gIH1cclxufVxyXG5cclxuLyoqXHJcbiAqIFx1OEZEOVx1NEUyQVx1N0FFRlx1NTNFM1x1NzNCMFx1NTcyOFx1ODBGRFx1NEUwRFx1ODBGRFx1OEZERVx1NEUwQVx1RkYwOFx1ODBGRFx1OEZERSA9IFx1NjcwOVx1N0EwQlx1NUU4Rlx1NTcyOFx1NzZEMVx1NTQyQ1x1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gdGFyZ2V0IGhvc3QgXHU0RTBFIHBvcnRcdTMwMDJcclxuICogQHBhcmFtIG9wdGlvbnMudGltZW91dE1zIFx1OEZERVx1NjNBNVx1OEQ4NVx1NjVGNlx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTY2MkZcdTU0MjZcdThGREVcdTVGOTdcdTRFMEFcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBwb3J0T3Blbih0YXJnZXQ6IHsgaG9zdDogc3RyaW5nOyBwb3J0OiBudW1iZXIgfSwgb3B0aW9uczogeyB0aW1lb3V0TXM/OiBudW1iZXIgfSA9IHt9KTogUHJvbWlzZTxib29sZWFuPiB7XHJcbiAgY29uc3QgdGltZW91dE1zID0gb3B0aW9ucy50aW1lb3V0TXMgPz8gODAwXHJcbiAgcmV0dXJuIG5ldyBQcm9taXNlPGJvb2xlYW4+KChyZXNvbHZlKSA9PiB7XHJcbiAgICBsZXQgc2V0dGxlZCA9IGZhbHNlXHJcbiAgICBjb25zdCBzb2NrZXQgPSBuZXQuY29ubmVjdCh7IGhvc3Q6IHRhcmdldC5ob3N0LCBwb3J0OiB0YXJnZXQucG9ydCB9KVxyXG4gICAgLyoqXHJcbiAgICAgKiBcdTY1MzZcdTVDM0VcdUZGMUFcdTRGRERcdThCQzFcdTUzRUEgcmVzb2x2ZSBcdTRFMDBcdTZCMjFcdUZGMENcdTVFNzZcdTk1MDBcdTZCQzFcdTYzQTJcdTZENEJcdTc1MjhcdTc2ODRcdThGREVcdTYzQTVcdTMwMDJcclxuICAgICAqIEBwYXJhbSB2YWx1ZSBcdTdFRDNcdTY3OUNcdTMwMDJcclxuICAgICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAgICovXHJcbiAgICBjb25zdCBmaW5pc2ggPSAodmFsdWU6IGJvb2xlYW4pOiB2b2lkID0+IHtcclxuICAgICAgaWYgKHNldHRsZWQpIHJldHVyblxyXG4gICAgICBzZXR0bGVkID0gdHJ1ZVxyXG4gICAgICBzb2NrZXQuZGVzdHJveSgpXHJcbiAgICAgIHJlc29sdmUodmFsdWUpXHJcbiAgICB9XHJcbiAgICBzb2NrZXQuc2V0VGltZW91dCh0aW1lb3V0TXMsICgpID0+IGZpbmlzaChmYWxzZSkpXHJcbiAgICBzb2NrZXQub25jZSgnY29ubmVjdCcsICgpID0+IGZpbmlzaCh0cnVlKSlcclxuICAgIHNvY2tldC5vbmNlKCdlcnJvcicsICgpID0+IGZpbmlzaChmYWxzZSkpXHJcbiAgfSlcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1N0Y1MVx1NTE3M1x1NjYyRlx1NEUwRFx1NjYyRlx1NzcxRlx1NzY4NFx1NkQzQlx1Nzc0MFx1RkYwOFx1NEUwRFx1NTNFQVx1NzcwQlx1N0FFRlx1NTNFM1x1RkYwQ1x1ODAwQ1x1NjYyRlx1NzcxRlx1ODBGRFx1NTZERVx1NEUwMFx1NkIyMSBPbmVCb3QgXHU4QkY3XHU2QzQyXHVGRjA5XHUzMDAyXHJcbiAqIFx1NzUyOFx1Njc2NVx1NTIyNFx1NjVBRFx1MzAwQ1x1NURGMlx1N0VDRlx1NjcwOVx1NEUwMFx1NEUyQSBTbm93THVtYSBcdTU3MjhcdThERDFcdUZGMENcdTc2RjRcdTYzQTVcdTU5MERcdTc1MjhcdTMwMERcdTMwMDJcclxuICogQHBhcmFtIGVuZHBvaW50IFx1N0Y1MVx1NTE3M1x1NTczMFx1NTc0MFx1MzAwMlxyXG4gKiBAcGFyYW0gb3B0aW9ucy50aW1lb3V0TXMgXHU4RDg1XHU2NUY2XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NjYyRlx1NTQyNlx1NTNFRlx1NzUyOFx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGFzeW5jIGZ1bmN0aW9uIGdhdGV3YXlIZWFsdGh5KGVuZHBvaW50OiBPbmVCb3RFbmRwb2ludCwgb3B0aW9uczogeyB0aW1lb3V0TXM/OiBudW1iZXIgfSA9IHt9KTogUHJvbWlzZTxib29sZWFuPiB7XHJcbiAgaWYgKCFlbmRwb2ludC5odHRwVXJsKSByZXR1cm4gZmFsc2VcclxuICB0cnkge1xyXG4gICAgY29uc3QgaGVhZGVyczogUmVjb3JkPHN0cmluZywgc3RyaW5nPiA9IHsgJ2NvbnRlbnQtdHlwZSc6ICdhcHBsaWNhdGlvbi9qc29uJyB9XHJcbiAgICBpZiAoZW5kcG9pbnQuaHR0cFRva2VuKSBoZWFkZXJzLmF1dGhvcml6YXRpb24gPSBgQmVhcmVyICR7ZW5kcG9pbnQuaHR0cFRva2VufWBcclxuICAgIGNvbnN0IHJlc3BvbnNlID0gYXdhaXQgZmV0Y2goYCR7ZW5kcG9pbnQuaHR0cFVybC5yZXBsYWNlKC9cXC8rJC8sICcnKX0vZ2V0X2xvZ2luX2luZm9gLCB7XHJcbiAgICAgIG1ldGhvZDogJ1BPU1QnLFxyXG4gICAgICBoZWFkZXJzLFxyXG4gICAgICBib2R5OiAne30nLFxyXG4gICAgICBzaWduYWw6IEFib3J0U2lnbmFsLnRpbWVvdXQob3B0aW9ucy50aW1lb3V0TXMgPz8gMTUwMCksXHJcbiAgICB9KVxyXG4gICAgY29uc3QganNvbiA9IChhd2FpdCByZXNwb25zZS5qc29uKCkuY2F0Y2goKCkgPT4gbnVsbCkpIGFzIHsgc3RhdHVzPzogc3RyaW5nOyByZXRjb2RlPzogbnVtYmVyIH0gfCBudWxsXHJcbiAgICByZXR1cm4gQm9vbGVhbihqc29uICYmIChqc29uLnN0YXR1cyA9PT0gJ29rJyB8fCBqc29uLnJldGNvZGUgPT09IDApKVxyXG4gIH0gY2F0Y2gge1xyXG4gICAgcmV0dXJuIGZhbHNlXHJcbiAgfVxyXG59XHJcbiIsICIvLyBMdW1hIFx1MDBCNyBTbm93THVtYSBcdThGREJcdTdBMEJcdTdCQTFcdTc0MDYgKyBcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTYzQTVcdTUxNjVcdTMwMDJcclxuLy9cclxuLy8gXHUyNkEwIFNub3dMdW1hIFx1NzY4NCBFVUxBIFx1N0IyQyA1LjQgXHU2NzYxXHVGRjFBXHU2MjhBXHU1QjgzXHUzMDBDXHU1RTc2XHU1MTY1XHU3QjJDXHU0RTA5XHU2NUI5XHU1Qjg5XHU4OEM1XHU1MzA1XHU2MjE2XHU5MDFBXHU4RkM3XHU4MUVBXHU1MkE4XHU1MzE2XHU4MTFBXHU2NzJDXHU5MEU4XHU3RjcyXHUzMDBEXHU5NzAwXHU4OTgxXHU0RjVDXHU4MDA1XHU0RTY2XHU5NzYyXHU2Mzg4XHU2NzQzXHUzMDAyXHJcbi8vICAgXHU2MjQwXHU0RUU1XHU4RkQ5XHU5MUNDXHU0RTBEXHU0RTBCXHU4RjdEXHUzMDAxXHU0RTBEXHU4OUUzXHU1MzhCXHUzMDAxXHU0RTBEXHU2NkZGXHU0RTNCXHU0RUJBXHU1NDBDXHU2MTBGXHU1MzRGXHU4QkFFXHUyMDE0XHUyMDE0XHU1M0VBXHU3QkExXHU3NDA2XHU0RTNCXHU0RUJBXHU4MUVBXHU1REYxXHU4OEM1XHU1OTdEXHUzMDAxXHU1RTc2XHU1NzI4XHU1QjgzXHU4MUVBXHU1REYxXHU3Njg0XHU3NTRDXHU5NzYyXHU5MUNDXHU1NDBDXHU2MTBGXHU4RkM3XHU1MzRGXHU4QkFFXHU3Njg0XHU5MEEzXHU0RUZEXHU1MjZGXHU2NzJDXHUzMDAyXHJcbi8vIFx1MjZBMCBcdTZDMzhcdThGRENcdTRFMERcdTVGMDAgaG9va0F1dG9Mb2FkXHVGRjFBXHU1M0VBXHU3RUQ5XHUzMDBDXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU2MjQwXHU1NzI4XHU3Njg0XHU5MEEzXHU0RTJBIFFRIFx1OEZEQlx1N0EwQlx1MzAwRFx1NjI0Qlx1NTJBOFx1NkNFOFx1NTE2NVx1RkYwQ1x1NEUzQlx1NEVCQVx1NzY4NFx1NEUzQlx1NTNGN1x1NzhCMFx1OTBGRFx1NEUwRFx1NzhCMFx1MzAwMlxyXG4vLyAgIFx1OEJBNFx1NEUwRFx1NTFGQVx1OEZEQlx1N0EwQlx1NzY3Qlx1NUY1NVx1NzY4NFx1NjYyRlx1NTRFQVx1NEUyQVx1NTNGN1x1NjVGNlx1RkYwQ1x1NkNFOFx1NTE2NVx1NTQwRVx1NUZDNVx1OTg3Qlx1NzUyOCBPbmVCb3QgXHU3Njg0IGdldF9sb2dpbl9pbmZvIFx1NjgzOFx1NUJGOVx1RkYwQ1x1NEUwRFx1NjYyRlx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1NUMzMVx1N0FDQlx1NTIzQlx1NjRBNFx1OTUwMFx1MzAwMlxyXG5cclxuaW1wb3J0IHsgZXhlY0ZpbGUsIHNwYXduIH0gZnJvbSAnbm9kZTpjaGlsZF9wcm9jZXNzJ1xyXG5pbXBvcnQgdHlwZSB7IENoaWxkUHJvY2VzcyB9IGZyb20gJ25vZGU6Y2hpbGRfcHJvY2VzcydcclxuaW1wb3J0IHsgcmFuZG9tQnl0ZXMgfSBmcm9tICdub2RlOmNyeXB0bydcclxuaW1wb3J0IHsgZXhpc3RzU3luYywgdW5saW5rU3luYyB9IGZyb20gJ25vZGU6ZnMnXHJcbmltcG9ydCB7IGpvaW4gfSBmcm9tICdub2RlOnBhdGgnXHJcblxyXG5pbXBvcnQgdHlwZSB7IExvZ1NpbmsgfSBmcm9tICcuLi8uLi9jb3JlL2xvZ2dlci5qcydcclxuaW1wb3J0IHR5cGUgeyBPbmVCb3RFbmRwb2ludCB9IGZyb20gJy4uL3R5cGVzLmpzJ1xyXG5pbXBvcnQgeyBkZXRlY3RJbnN0YWxsLCBlbmRwb2ludEhvc3RQb3J0LCBnYXRld2F5SGVhbHRoeSwgcG9ydE9wZW4gfSBmcm9tICcuL2RldGVjdC5qcydcclxuaW1wb3J0IHsgY3JlYXRlU25vd0x1bWFXZWJVaSB9IGZyb20gJy4vd2VidWkuanMnXHJcbmltcG9ydCB0eXBlIHsgU25vd0x1bWFQcm9jZXNzLCBTbm93THVtYVdlYlVpIH0gZnJvbSAnLi93ZWJ1aS5qcydcclxuXHJcbi8qKiBcdTU0MkZcdTUyQTggLyBcdTYzQTVcdTUxNjVcdTc2ODRcdTdFRDNcdTY3OUNcdUZGMUFcdTdFRDlcdTk3NjJcdTY3N0ZcdTc2ODRcdTRFMDBcdTUzRTVcdThCRERcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBTbm93THVtYVJlc3VsdCB7XHJcbiAgLyoqIFx1NTJBOFx1NEY1Q1x1NjYyRlx1NTQyNlx1NjIxMFx1NTI5Rlx1MzAwMiAqL1xyXG4gIG9rOiBib29sZWFuXHJcbiAgLyoqIFx1OTc2Mlx1NTQxMVx1NEUzQlx1NEVCQVx1NzY4NFx1OEJGNFx1NjYwRVx1MzAwMiAqL1xyXG4gIG1lc3NhZ2U6IHN0cmluZ1xyXG59XHJcblxyXG4vKiogXHU0RTAwXHU2QjIxXHUzMDBDXHU2M0E1XHU1MTY1XHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHUzMDBEXHU3Njg0XHU3RUQzXHU4QkJBXHVGRjA4XHU5NzYyXHU2NzdGXHU1QzU1XHU3OTNBXHU2NUY2XHU5NUY0XHU3RUJGXHU3NTI4XHVGRjA5XHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgQXR0YWNoUmVzdWx0IGV4dGVuZHMgU25vd0x1bWFSZXN1bHQge1xyXG4gIC8qKiBcdTZCRUJcdTc5RDJcdTY1RjZcdTk1RjRcdTYyMzNcdTMwMDIgKi9cclxuICBhdDogbnVtYmVyXHJcbn1cclxuXHJcbi8qKiBcdTYzMTFcdTkwMDlcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdThGREJcdTdBMEJcdTc2ODRcdTdFRDNcdThCQkFcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBCb3RQcm9jZXNzUGljayB7XHJcbiAgLyoqIFx1OTAwOVx1NEUyRFx1NzY4NFx1OEZEQlx1N0EwQlx1RkYxQm51bGwgPSBcdTZDQTFcdTZDRDVcdTVCODlcdTUxNjhcdTU3MzBcdTkwMDlcdTMwMDIgKi9cclxuICBwcm9jOiBTbm93THVtYVByb2Nlc3MgfCBudWxsXHJcbiAgLyoqIFx1NkNBMVx1OTAwOVx1NEUyRFx1NjVGNlx1NzY4NFx1NTM5Rlx1NTZFMFx1RkYwOFx1N0VEOVx1NEUzQlx1NEVCQVx1NzcwQlx1RkYwOVx1MzAwMiAqL1xyXG4gIHJlYXNvbjogc3RyaW5nXHJcbiAgLyoqIFx1OEZEOVx1NEUyQVx1OEZEQlx1N0EwQlx1OEJBNFx1NEUwRFx1NTFGQVx1NzY3Qlx1NUY1NVx1NzY4NFx1NTNGN1x1RkYxQVx1NkNFOFx1NTE2NVx1NTQwRVx1NUZDNVx1OTg3Qlx1NjgzOFx1NUJGOVx1MzAwMiAqL1xyXG4gIHVudmVyaWZpZWQ/OiBib29sZWFuXHJcbn1cclxuXHJcbi8qKiBcdTdCQTFcdTc0MDYgU25vd0x1bWEgXHU5NzAwXHU4OTgxXHU3Njg0XHU1OTE2XHU5MEU4XHU4RjkzXHU1MTY1XHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgU25vd0x1bWFNYW5hZ2VyT3B0aW9ucyB7XHJcbiAgLyoqIFx1NEUzQlx1NEVCQVx1NTg2Qlx1NzY4NCBTbm93THVtYSBcdTc2RUVcdTVGNTVcdUZGMDhcdTczQjBcdTUzRDZcdUZGMUFcdTk3NjJcdTY3N0ZcdTY1MzlcdTkxNERcdTdGNkVcdTU0MEVcdTRFMERcdTc1MjhcdTkxQ0RcdTVFRkFcdTdCQTFcdTc0MDZcdTU2NjhcdUZGMDlcdTMwMDIgKi9cclxuICBkaXI6ICgpID0+IHN0cmluZ1xyXG4gIC8qKiBcdTYzQTdcdTUyMzZcdTUzRjBcdTdBRUZcdTUzRTNcdTMwMDIgKi9cclxuICBwb3J0OiAoKSA9PiBudW1iZXJcclxuICAvKiogXHU2M0E3XHU1MjM2XHU1M0YwXHU1QkM2XHU3ODAxXHUzMDAyICovXHJcbiAgcGFzc3dvcmQ6ICgpID0+IHN0cmluZ1xyXG4gIC8qKiBcdTRGRERcdTVCNThcdUZGMDhcdTYyMTZcdTY1MzlcdTYzODlcdUZGMDlcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQzZcdTc4MDFcdUZGMUJhdXRvPXRydWUgXHU4ODY4XHU3OTNBXHU2NjJGXHU2M0QyXHU0RUY2XHU4MUVBXHU1MkE4XHU3NTFGXHU2MjEwXHU3Njg0XHUzMDAyICovXHJcbiAgc2F2ZVBhc3N3b3JkOiAocHc6IHN0cmluZywgYXV0bzogYm9vbGVhbikgPT4gdm9pZFxyXG4gIC8qKiBcdTY3M0FcdTU2NjhcdTRFQkEgUVEgXHU1M0Y3XHVGRjA4XHU1M0VBXHU3RUQ5XHU1QjgzXHU2Q0U4XHU1MTY1XHVGRjA5XHUzMDAyICovXHJcbiAgYm90UVE6ICgpID0+IHN0cmluZ1xyXG4gIC8qKiBcdTVGNTNcdTUyNERcdTc1MUZcdTY1NDhcdTc2ODQgT25lQm90IFx1NTczMFx1NTc0MFx1RkYwOFx1NTIyNFx1NjVBRFx1MzAwQ1x1NURGMlx1N0VDRlx1NjcwOVx1NUI5RVx1NEY4Qlx1NTcyOFx1OEREMVx1MzAwRFx1NzUyOFx1RkYwOVx1MzAwMiAqL1xyXG4gIGVuZHBvaW50OiAoKSA9PiBPbmVCb3RFbmRwb2ludFxyXG4gIC8qKiBcdTY1RTVcdTVGRDdcdTUxRkFcdTUzRTNcdUZGMDhzbm93bHVtYSBcdTUzM0FcdTU3REZcdUZGMDlcdTMwMDIgKi9cclxuICBsb2c6IExvZ1NpbmtcclxufVxyXG5cclxuLyoqIFx1NUJGOVx1NTkxNlx1NjZCNFx1OTczMlx1NzY4NFx1N0JBMVx1NzQwNlx1NTY2OFx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIFNub3dMdW1hTWFuYWdlciB7XHJcbiAgLyoqIFx1NzNCMFx1NTcyOFx1NjcwOVx1NkNBMVx1NjcwOVx1NTcyOFx1OEZEMFx1ODg0Q1x1RkYwOFx1NjNBN1x1NTIzNlx1NTNGMFx1ODBGRFx1NTZERVx1OEJERFx1RkYwQ1x1NjIxNlx1N0FFRlx1NTNFM1x1NTcyOFx1NzZEMVx1NTQyQ1x1RkYwQ1x1NjIxNlx1NjNEMlx1NEVGNlx1NTQyRlx1NTJBOFx1NzY4NFx1OEZEQlx1N0EwQlx1OEZEOFx1NkQzQlx1Nzc0MFx1RkYwOVx1MzAwMiAqL1xyXG4gIHJ1bm5pbmcoKTogUHJvbWlzZTxib29sZWFuPlxyXG4gIC8qKiBcdTU0MkZcdTUyQThcdThCRjdcdTZDNDJcdThGRDhcdTZDQTFcdTdFRDNcdTY3NUZcdUZGMDhcdTk3NjJcdTY3N0ZcdTYyOEFcdTYzMDlcdTk0QUVcdTY2M0VcdTc5M0FcdTYyMTBcdTMwMENcdTZCNjNcdTU3MjhcdTU0MkZcdTUyQThcdTMwMERcdUZGMDlcdTMwMDIgKi9cclxuICBpc1N0YXJ0aW5nKCk6IGJvb2xlYW5cclxuICAvKiogXHU1NDJGXHU1MkE4XHVGRjA4XHU4RkRFXHU3MEI5XHU0RTVGXHU1M0VBXHU0RjFBIHNwYXduIFx1NEUwMFx1NkIyMVx1RkYwOVx1MzAwMiAqL1xyXG4gIHN0YXJ0KCk6IFByb21pc2U8U25vd0x1bWFSZXN1bHQ+XHJcbiAgLyoqIFx1OEJGQiBRUSBcdThGREJcdTdBMEJcdTUyMTdcdTg4NjhcdUZGMDhcdTk3NjJcdTY3N0ZcdTMwMENcdTc3MEJcdTc3MEJcdTY3MDlcdTU0RUFcdTRFOUIgUVEgXHU4RkRCXHU3QTBCXHUzMDBEXHVGRjA5XHUzMDAyICovXHJcbiAgcHJvY2Vzc2VzKCk6IFByb21pc2U8U25vd0x1bWFQcm9jZXNzW10+XHJcbiAgLyoqIFx1NTNFQVx1N0VEOVx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1NkNFOFx1NTE2NVx1RkYxQlx1NTIyQlx1NzY4NFx1NTNGN1x1NEUwRFx1NzhCMFx1MzAwMiAqL1xyXG4gIGF0dGFjaEJvdCgpOiBQcm9taXNlPEF0dGFjaFJlc3VsdD5cclxuICAvKiogXHU4RkRFXHU0RTBBXHU0RTRCXHU1NDBFXHU2ODM4XHU1QkY5XHU3NjdCXHU1RjU1XHU3Njg0XHU1M0Y3XHVGRjFBXHU0RTBEXHU2NjJGXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU1QzMxXHU2NEE0XHU5NTAwXHU5MEEzXHU2QjIxXHU2Q0U4XHU1MTY1XHVGRjBDXHU1RTc2XHU4QkIwXHU0RjRGXHU4RkQ5XHU0RTJBXHU4RkRCXHU3QTBCXHUzMDAyICovXHJcbiAgY29uZmlybUxvZ2luKHVpbjogc3RyaW5nKTogUHJvbWlzZTxib29sZWFuPlxyXG4gIC8qKiBcdTYyNEJcdTUyQThcdTkxQ0RcdThCRDVcdTY1RjZcdTZFMDVcdTYzODlcdTMwMENcdTY4MzhcdTVCRjlcdTU5MzFcdThEMjVcdThGQzdcdTMwMERcdTc2ODRcdThCQjBcdTVGNTVcdTMwMDIgKi9cclxuICBjbGVhclJlamVjdGVkKCk6IHZvaWRcclxuICAvKiogXHU2M0QyXHU0RUY2XHU4MEZEXHU0RTBEXHU4MEZEXHU3NjdCXHU1RjU1XHU2M0E3XHU1MjM2XHU1M0YwXHVGRjA4XHU1QkM2XHU3ODAxXHU1QkY5XHU0RTBEXHU1QkY5XHVGRjA5XHUzMDAyICovXHJcbiAgY2FuTG9naW4oKTogUHJvbWlzZTx7IG9rOiBib29sZWFuOyBtZXNzYWdlOiBzdHJpbmc7IGNvZGU6IHN0cmluZyB9PlxyXG4gIC8qKiBcdTczQjBcdTU3MjhcdTVCNThcdTc2ODRcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQzZcdTc4MDFcdUZGMDhcdTk3NjJcdTY3N0ZcdTMwMENcdTY2M0VcdTc5M0FcdTVCQzZcdTc4MDFcdTMwMERcdTc1MjhcdUZGMENcdTUzRUFcdTU3MjhcdTY3MkNcdTY3M0FcdTk3NjJcdTY3N0ZcdTkxQ0NcdTc3MEJcdTVGOTdcdTUyMzBcdUZGMDlcdTMwMDIgKi9cclxuICBwYXNzd29yZCgpOiBzdHJpbmdcclxuICAvKiogXHU5MUNEXHU3RjZFXHU2M0E3XHU1MjM2XHU1M0YwXHU1QkM2XHU3ODAxXHVGRjFBXHU1MDVDXHU2Mzg5IFNub3dMdW1hIFx1MjE5MiBcdTUyMjBcdTY1RTdcdTUxRURcdTYzNkUgXHUyMTkyIFx1NzUyOFx1NjVCMFx1NUJDNlx1NzgwMVx1OTFDRFx1NTQyRlx1MzAwMiAqL1xyXG4gIHJlc2V0UGFzc3dvcmQoKTogUHJvbWlzZTxTbm93THVtYVJlc3VsdD5cclxuICAvKiogXHU2M0QyXHU0RUY2XHU1Mzc4XHU4RjdEXHU2NUY2XHU4QzAzXHU3NTI4XHVGRjFBXHU1M0VBXHU1MTczXHU2Mzg5XHU4MUVBXHU1REYxXHU1NDJGXHU1MkE4XHU3Njg0XHU5MEEzXHU0RTJBXHU4RkRCXHU3QTBCXHUzMDAyICovXHJcbiAgZGlzcG9zZSgpOiB2b2lkXHJcbiAgLyoqIFx1NjNEMlx1NEVGNlx1NTQyRlx1NTJBOFx1NzY4NFx1OTBBM1x1NEUyQSBTbm93THVtYSBcdThGREJcdTdBMEJcdUZGMDhcdTk3NjJcdTY3N0ZcdTYzNkVcdTZCNjRcdTUxQjNcdTVCOUFcdTg5ODFcdTRFMERcdTg5ODFcdTY2M0VcdTc5M0FcdTMwMENcdTUwNUNcdTZCNjJcdTMwMERcdUZGMDlcdTMwMDIgKi9cclxuICByZWFkb25seSBvd25zUHJvY2VzczogYm9vbGVhblxyXG4gIC8qKiBcdTY3MDBcdThGRDFcdTRFMDBcdTZCMjFcdTYzQTVcdTUxNjVcdTc2ODRcdTdFRDNcdThCQkFcdTMwMDIgKi9cclxuICByZWFkb25seSBsYXN0QXR0YWNoOiBBdHRhY2hSZXN1bHRcclxuICAvKiogXHU2M0E3XHU1MjM2XHU1M0YwXHU1NzMwXHU1NzQwXHVGRjA4XHU5NzYyXHU2NzdGXHUzMDBDXHU2MjUzXHU1RjAwXHU2M0E3XHU1MjM2XHU1M0YwXHUzMDBEXHU3NTI4XHVGRjA5XHUzMDAyICovXHJcbiAgcmVhZG9ubHkgd2VidWlVcmw6IHN0cmluZ1xyXG59XHJcblxyXG4vKiogXHU3QjQ5XHU2M0E3XHU1MjM2XHU1M0YwXHU4RDc3XHU2NzY1XHU3Njg0XHU2NzAwXHU5NTdGXHU2NUY2XHU5NUY0XHU0RTBFXHU4RjZFXHU4QkUyXHU5NUY0XHU5Njk0XHVGRjA4XHU2QkVCXHU3OUQyXHVGRjA5XHUzMDAyICovXHJcbmNvbnN0IFNUQVJUX1RJTUVPVVQgPSAyMDAwMFxyXG5jb25zdCBTVEFSVF9JTlRFUlZBTCA9IDUwMFxyXG5cclxuLyoqXHJcbiAqIFx1N0I0OVx1NEUwMFx1NEUwQlx1MzAwMlxyXG4gKiBAcGFyYW0gbXMgXHU2QkVCXHU3OUQyXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NTIzMFx1NzBCOVx1NTQwRSByZXNvbHZlXHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiBzbGVlcChtczogbnVtYmVyKTogUHJvbWlzZTx2b2lkPiB7XHJcbiAgcmV0dXJuIG5ldyBQcm9taXNlKChyZXNvbHZlKSA9PiB7XHJcbiAgICBzZXRUaW1lb3V0KHJlc29sdmUsIG1zKVxyXG4gIH0pXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBTbm93THVtYSBcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQzZcdTc4MDFcdTc2ODRcdTVGM0FcdTVFQTZcdTg5ODFcdTZDNDJcdUZGMDhcdTU0OENcdTVCODNcdTgxRUFcdTVERjFcdTc2ODRcdTg5QzRcdTUyMTlcdTRFMDBcdTgxRjRcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIHB3IFx1NUY4NVx1NjhDMFx1NjdFNVx1NzY4NFx1NUJDNlx1NzgwMVx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTZDQTFcdTZFRTFcdThEQjNcdTc2ODRcdTkwQTNcdTUxRTBcdTY3NjFcdUZGMUJcdTdBN0FcdTY1NzBcdTdFQzQgPSBcdTU0MDhcdTY4M0NcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBwYXNzd29yZFByb2JsZW1zKHB3OiBzdHJpbmcpOiBzdHJpbmdbXSB7XHJcbiAgY29uc3QgdGV4dCA9IFN0cmluZyhwdyB8fCAnJylcclxuICBjb25zdCBydWxlczogQXJyYXk8W2Jvb2xlYW4sIHN0cmluZ10+ID0gW1xyXG4gICAgW3RleHQubGVuZ3RoID49IDEwLCAnXHU4MUYzXHU1QzExIDEwIFx1NEY0RCddLFxyXG4gICAgWy9bYS16XS8udGVzdCh0ZXh0KSwgJ1x1ODk4MVx1NjcwOVx1NUMwRlx1NTE5OVx1NUI1N1x1NkJDRCddLFxyXG4gICAgWy9bQS1aXS8udGVzdCh0ZXh0KSwgJ1x1ODk4MVx1NjcwOVx1NTkyN1x1NTE5OVx1NUI1N1x1NkJDRCddLFxyXG4gICAgWy9bXkEtWmEtejAtOVxcc10vLnRlc3QodGV4dCksICdcdTg5ODFcdTY3MDlcdTdCMjZcdTUzRjdcdUZGMDhcdTZCRDRcdTU5ODIgISBAICNcdUZGMDknXSxcclxuICAgIFshL1xccy8udGVzdCh0ZXh0KSwgJ1x1NEUwRFx1ODBGRFx1NjcwOVx1N0E3QVx1NjgzQyddLFxyXG4gIF1cclxuICByZXR1cm4gcnVsZXMuZmlsdGVyKChbb2tdKSA9PiAhb2spLm1hcCgoWywgd2h5XSkgPT4gd2h5KVxyXG59XHJcblxyXG4vKipcclxuICogXHU3NTFGXHU2MjEwXHU2RUUxXHU4REIzIFNub3dMdW1hIFx1ODlDNFx1NTIxOVx1NzY4NFx1NUYzQVx1NUJDNlx1NzgwMVx1RkYxQVx1MjI2NTEwIFx1NEY0RFx1MzAwMVx1NjcwOVx1NTkyN1x1NUMwRlx1NTE5OVx1NTQ4Q1x1N0IyNlx1NTNGN1x1MzAwMVx1NjVFMFx1N0E3QVx1NjgzQ1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTVCQzZcdTc4MDFcdUZGMDhcdTRFMERcdTg5ODFcdTUxOTlcdThGREJcdTY1RTVcdTVGRDdcdUZGMDlcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBnZW5lcmF0ZVBhc3N3b3JkKCk6IHN0cmluZyB7XHJcbiAgY29uc3QgYm9keSA9IHJhbmRvbUJ5dGVzKDE4KS50b1N0cmluZygnYmFzZTY0dXJsJykucmVwbGFjZSgvWy1fXS9nLCAnJylcclxuICByZXR1cm4gYEFiJHtib2R5LnNsaWNlKDAsIDE2KX0jOSFgXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTUzRUFcdTYzMTFcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTYyNDBcdTU3MjhcdTc2ODRcdTkwQTNcdTRFMkEgUVEgXHU4RkRCXHU3QTBCXHUzMDAyXHU4QkM2XHU1MjJCXHU0RTBEXHU1MUZBXHU2NzY1XHU1QzMxXHU4RkQ0XHU1NkRFIG51bGxcdUZGMDhcdTVCODFcdTUzRUZcdTRFMERcdTZDRThcdTUxNjVcdUZGMDlcdTMwMDJcclxuICpcclxuICogXHU2NzA5XHU3Njg0XHU2NzNBXHU1NjY4XHU0RTBBIFNub3dMdW1hIFx1OEJBNFx1NEUwRFx1NTFGQVx1OEZEQlx1N0EwQlx1NzY3Qlx1NUY1NVx1NzY4NFx1NTNGN1x1RkYwOGFjY291bnQ6IG51bGxcdUZGMDlcdTMwMDJcdThGRDlcdTY1RjZcdTU5ODJcdTY3OUMqKlx1NTNFQVx1NjcwOVx1NEUwMFx1NEUyQSoqXHU4QkE0XHU0RTBEXHU1MUZBXHU1M0Y3XHU3Njg0IFFRIFx1OEZEQlx1N0EwQlx1RkYwQ1xyXG4gKiBcdTVDMzFcdTYyOEFcdTVCODNcdTVGNTNcdTUwMTlcdTkwMDlcdThGRDRcdTU2REVcdTVFNzZcdTY4MDcgYHVudmVyaWZpZWRgXHVGRjFBXHU2Q0U4XHU1MTY1XHU1NDBFXHU1RkM1XHU5ODdCXHU3NTI4IE9uZUJvdCBcdTc2ODQgZ2V0X2xvZ2luX2luZm8gXHU2ODM4XHU1QkY5XHVGRjBDXHU0RTBEXHU2NjJGXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU1QzMxXHU2NEE0XHU5NTAwXHUzMDAyXHJcbiAqIFx1NURGMlx1N0VDRlx1OEJBNFx1NTFGQVx1NjYyRlx1NTIyQlx1NzY4NFx1NTNGN1x1NzY4NFx1OEZEQlx1N0EwQlx1NkMzOFx1OEZEQ1x1NEUwRFx1NzhCMFx1RkYxQlx1NjgzOFx1NUJGOVx1NTkzMVx1OEQyNVx1OEZDN1x1NzY4NFx1OEZEQlx1N0EwQlx1RkYwOGV4Y2x1ZGVcdUZGMDlcdTRFNUZcdTRFMERcdTUxOERcdThCRDVcdTMwMDJcclxuICogQHBhcmFtIGxpc3QgXHU2M0E3XHU1MjM2XHU1M0YwXHU3RUQ5XHU3Njg0XHU4RkRCXHU3QTBCXHU1MjE3XHU4ODY4XHUzMDAyXHJcbiAqIEBwYXJhbSBib3RVaW4gXHU2NzNBXHU1NjY4XHU0RUJBIFFRIFx1NTNGN1x1MzAwMlxyXG4gKiBAcGFyYW0gb3B0aW9ucy5leGNsdWRlIFx1NTIyQlx1NTE4RFx1OEJENVx1NzY4NFx1OEZEQlx1N0EwQlx1NTNGN1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTkwMDlcdTRFMkRcdTc2ODRcdThGREJcdTdBMEJcdTRFMEVcdThCRjRcdTY2MEVcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBwaWNrQm90UHJvY2VzcyhcclxuICBsaXN0OiByZWFkb25seSBTbm93THVtYVByb2Nlc3NbXSxcclxuICBib3RVaW46IHN0cmluZyxcclxuICBvcHRpb25zOiB7IGV4Y2x1ZGU/OiByZWFkb25seSBudW1iZXJbXSB9ID0ge30sXHJcbik6IEJvdFByb2Nlc3NQaWNrIHtcclxuICBjb25zdCBib3QgPSBTdHJpbmcoYm90VWluIHx8ICcnKS50cmltKClcclxuICBjb25zdCBhbGwgPSBbLi4ubGlzdF1cclxuICBjb25zdCBtaW5lID0gYWxsLmZpbHRlcigoaXRlbSkgPT4gaXRlbS51aW4gPT09IGJvdClcclxuICBpZiAobWluZS5sZW5ndGggPiAxKSByZXR1cm4geyBwcm9jOiBudWxsLCByZWFzb246ICdcdTY3MDlcdTU5MUFcdTRFMkFcdThGREJcdTdBMEJcdTU4RjBcdTc5RjBcdTY2MkZcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdUZGMENcdTRFM0FcdTVCODlcdTUxNjhcdThENzdcdTg5QzFcdTRFMERcdTZDRThcdTUxNjUnIH1cclxuICBjb25zdCBvbmx5ID0gbWluZVswXVxyXG4gIGlmIChvbmx5KSByZXR1cm4geyBwcm9jOiBvbmx5LCByZWFzb246ICcnIH1cclxuICBjb25zdCBza2lwID0gbmV3IFNldCgob3B0aW9ucy5leGNsdWRlID8/IFtdKS5tYXAoTnVtYmVyKSlcclxuICBjb25zdCB1bmtub3duID0gYWxsLmZpbHRlcigoaXRlbSkgPT4gIWl0ZW0udWluICYmICFza2lwLmhhcyhOdW1iZXIoaXRlbS5waWQpKSlcclxuICBpZiAodW5rbm93bi5sZW5ndGggPT09IDEpIHtcclxuICAgIGNvbnN0IFtwcm9jXSA9IHVua25vd25cclxuICAgIGlmIChwcm9jKSByZXR1cm4geyBwcm9jLCByZWFzb246ICcnLCB1bnZlcmlmaWVkOiB0cnVlIH1cclxuICB9XHJcbiAgaWYgKHVua25vd24ubGVuZ3RoID4gMSkge1xyXG4gICAgcmV0dXJuIHtcclxuICAgICAgcHJvYzogbnVsbCxcclxuICAgICAgcmVhc29uOiAnU25vd0x1bWEgXHU4QkE0XHU0RTBEXHU1MUZBXHU4RkQ5XHU1MUUwXHU0RTJBIFFRIFx1OEZEQlx1N0EwQlx1NzY3Qlx1NUY1NVx1NzY4NFx1NjYyRlx1NTRFQVx1NEUyQVx1NTNGN1x1RkYwQ1x1NEUzQVx1NUI4OVx1NTE2OFx1OEQ3N1x1ODlDMVx1NEUwRFx1NkNFOFx1NTE2NVx1MzAwMlx1NTNFQVx1NUYwMFx1Nzc0MFx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1OTBBM1x1NEUyQSBRUSBcdTUxOERcdTcwQjlcdTRFMDBcdTZCMjFcdTMwMENcdTYzQTVcdTUxNjVcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTMwMEQnLFxyXG4gICAgfVxyXG4gIH1cclxuICByZXR1cm4geyBwcm9jOiBudWxsLCByZWFzb246IGBcdTZDQTFcdTYyN0VcdTUyMzBcdTc2N0JcdTVGNTVcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjcgJHtib3QgfHwgJ1x1RkYwOFx1OEZEOFx1NkNBMVx1NTg2Qlx1RkYwOSd9IFx1NzY4NCBRUSBcdThGREJcdTdBMEJgIH1cclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NTIxQlx1NUVGQSBTbm93THVtYSBcdTdCQTFcdTc0MDZcdTU2NjhcdTMwMDJcclxuICogQHBhcmFtIG9wdGlvbnMgXHU4OUMxIFNub3dMdW1hTWFuYWdlck9wdGlvbnNcdTMwMDJcclxuICogQHJldHVybnMgXHU3QkExXHU3NDA2XHU1NjY4XHU1QjlFXHU0RjhCXHVGRjA4XHU4RkRCXHU3QTBCXHU1M0U1XHU2N0M0XHU1NDhDXHU2M0E3XHU1MjM2XHU1M0YwIHRva2VuIFx1OTBGRFx1NUMwMVx1ODhDNVx1NTcyOFx1OTVFRFx1NTMwNVx1OTFDQ1x1RkYwOVx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIGNyZWF0ZVNub3dMdW1hTWFuYWdlcihvcHRpb25zOiBTbm93THVtYU1hbmFnZXJPcHRpb25zKTogU25vd0x1bWFNYW5hZ2VyIHtcclxuICBjb25zdCB7IGRpciwgcG9ydCwgYm90UVEsIGVuZHBvaW50LCBsb2cgfSA9IG9wdGlvbnNcclxuICBjb25zdCB3ZWJ1aTogU25vd0x1bWFXZWJVaSA9IGNyZWF0ZVNub3dMdW1hV2ViVWkoeyBwb3J0LCBwYXNzd29yZDogb3B0aW9ucy5wYXNzd29yZCwgbG9nIH0pXHJcbiAgLyoqIFx1NjNEMlx1NEVGNlx1ODFFQVx1NURGMVx1NTQyRlx1NTJBOFx1NzY4NFx1OEZEQlx1N0EwQlx1RkYxQm51bGwgPSBcdTRFMERcdTY2MkZcdTYyMTFcdTRFRUNcdTU0MkZcdTUyQThcdTc2ODRcdUZGMENcdTYyMTZcdTgwMDVcdTVERjJcdTdFQ0ZcdTkwMDBcdTUxRkFcdTRFODZcdTMwMDIgKi9cclxuICBsZXQgY2hpbGQ6IENoaWxkUHJvY2VzcyB8IG51bGwgPSBudWxsXHJcbiAgLyoqIFx1NkI2M1x1NTcyOFx1NTQyRlx1NTJBOFx1NEUyRFx1NzY4NFx1OTBBM1x1NEUwMFx1NkIyMVx1OEMwM1x1NzUyOFx1RkYwOFx1OEZERVx1NzBCOVx1NjMwOVx1OTRBRVx1NjVGNlx1NTkwRFx1NzUyOFx1NUI4M1x1RkYwQ1x1NEUwRFx1OTFDRFx1NTkwRCBzcGF3blx1RkYwOVx1MzAwMiAqL1xyXG4gIGxldCBwZW5kaW5nOiBQcm9taXNlPFNub3dMdW1hUmVzdWx0PiB8IG51bGwgPSBudWxsXHJcbiAgLyoqIFx1NjcwMFx1OEZEMVx1NEUwMFx1NkIyMVx1NjNBNVx1NTE2NVx1NzY4NFx1N0VEM1x1OEJCQVx1MzAwMiAqL1xyXG4gIGxldCBsYXN0QXR0YWNoOiBBdHRhY2hSZXN1bHQgPSB7IGF0OiAwLCBvazogZmFsc2UsIG1lc3NhZ2U6ICcnIH1cclxuICAvKiogXHU4QkE0XHU0RTBEXHU1MUZBXHU1M0Y3XHUzMDAxXHU5NzYwXHU0RThCXHU1NDBFXHU2ODM4XHU1QkY5XHU2MjREXHU2Q0U4XHU1MTY1XHU3Njg0XHU4RkRCXHU3QTBCXHUzMDAyICovXHJcbiAgbGV0IHBlbmRpbmdWZXJpZnk6IG51bWJlciB8IG51bGwgPSBudWxsXHJcbiAgLyoqIFx1NjgzOFx1NUJGOVx1NTNEMVx1NzNCMFx1NEUwRFx1NjYyRlx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1NzY4NFx1OEZEQlx1N0EwQlx1NTNGN1x1RkYxQVx1NEVFNVx1NTQwRVx1NEUwRFx1NTE4RFx1NzhCMFx1MzAwMiAqL1xyXG4gIGNvbnN0IHJlamVjdGVkID0gbmV3IFNldDxudW1iZXI+KClcclxuXHJcbiAgLyoqXHJcbiAgICogXHU2M0QyXHU0RUY2XHU1NDJGXHU1MkE4XHU3Njg0XHU5MEEzXHU0RTJBXHU4RkRCXHU3QTBCXHU4RkQ4XHU2RDNCXHU3NzQwXHU1NDE3XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU4RkRCXHU3QTBCXHU1QjU4XHU1NzI4XHU0RTE0XHU2Q0ExXHU5MDAwXHU1MUZBXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gYWxpdmUoKTogYm9vbGVhbiB7XHJcbiAgICByZXR1cm4gQm9vbGVhbihjaGlsZCAmJiBjaGlsZC5leGl0Q29kZSA9PT0gbnVsbCAmJiAhY2hpbGQua2lsbGVkKVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU3RjUxXHU1MTczXHU3QUVGXHU1M0UzL1x1NjNBNVx1NTNFM1x1NjcwOVx1NkNBMVx1NjcwOVx1NTRDRFx1NUU5NFx1RkYwOFx1ODBGRFx1NTRDRFx1NUU5NCA9IFx1NURGMlx1N0VDRlx1NjcwOVx1NUI5RVx1NEY4Qlx1NTcyOFx1OEREMVx1RkYwQ1x1NTIyQlx1OEQ3N1x1N0IyQ1x1NEU4Q1x1NEUyQVx1RkYwOVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjYyRlx1NTQyNlx1NURGMlx1NTcyOFx1OEZEMFx1ODg0Q1x1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIHByb2JlTGlzdGVuaW5nKCk6IFByb21pc2U8Ym9vbGVhbj4ge1xyXG4gICAgaWYgKGF3YWl0IGdhdGV3YXlIZWFsdGh5KGVuZHBvaW50KCkpKSByZXR1cm4gdHJ1ZVxyXG4gICAgY29uc3QgdGFyZ2V0ID0gZW5kcG9pbnRIb3N0UG9ydChlbmRwb2ludCgpLmh0dHBVcmwpID8/IGVuZHBvaW50SG9zdFBvcnQoZW5kcG9pbnQoKS53c1VybClcclxuICAgIHJldHVybiB0YXJnZXQgPyBwb3J0T3Blbih0YXJnZXQpIDogZmFsc2VcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NjI3RVx1NTFGQVx1NTM2MFx1Nzc0MFx1NjNBN1x1NTIzNlx1NTNGMFx1N0FFRlx1NTNFM1x1MzAwMVx1NEUxNFx1Nzg2RVx1NUI5RVx1NjYyRlx1OTE0RFx1N0Y2RVx1NzZFRVx1NUY1NVx1OTFDQ1x1OTBBM1x1NEVGRCBTbm93THVtYSBcdTc2ODRcdThGREJcdTdBMEJcdUZGMDhcdTkxQ0RcdTdGNkVcdTVCQzZcdTc4MDFcdTY1RjZcdTg5ODFcdTUxNDhcdTUwNUNcdTYzODlcdTVCODNcdUZGMDlcdTMwMDJcclxuICAgKiBcdTUzRUFcdThCQTRcdThERUZcdTVGODRcdTU3MjggU25vd0x1bWEgXHU3NkVFXHU1RjU1XHU0RTBCXHU3Njg0XHU4RkRCXHU3QTBCXHVGRjFBXHU1MjJCXHU3Njg0XHU3QTBCXHU1RThGXHU1MzYwXHU3NzQwXHU4RkQ5XHU0RTJBXHU3QUVGXHU1M0UzXHU1QzMxXHU0RTBEXHU1MkE4XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU4RkRCXHU3QTBCXHU1M0Y3XHVGRjFCXHU2MjdFXHU0RTBEXHU1MjMwXHU3RUQ5IDBcdTMwMDJcclxuICAgKi9cclxuICBhc3luYyBmdW5jdGlvbiBmaW5kUnVubmluZ1BpZCgpOiBQcm9taXNlPG51bWJlcj4ge1xyXG4gICAgY29uc3QgaW5zdCA9IGRldGVjdEluc3RhbGwoZGlyKCkpXHJcbiAgICBpZiAoIWluc3QuaW5zdGFsbGVkKSByZXR1cm4gMFxyXG4gICAgY29uc3Qgb3V0ID0gYXdhaXQgbmV3IFByb21pc2U8c3RyaW5nPigocmVzb2x2ZSkgPT4ge1xyXG4gICAgICBleGVjRmlsZSgnbmV0c3RhdCcsIFsnLWFubycsICctcCcsICdUQ1AnXSwgeyB3aW5kb3dzSGlkZTogdHJ1ZSB9LCAoZXJyb3IsIHN0ZG91dCkgPT4gcmVzb2x2ZShTdHJpbmcoc3Rkb3V0IHx8ICcnKSkpXHJcbiAgICB9KVxyXG4gICAgY29uc3QgbGluZSA9IG91dC5zcGxpdCgvXFxyP1xcbi8pLmZpbmQoKGl0ZW0pID0+IG5ldyBSZWdFeHAoYDEyN1xcXFwuMFxcXFwuMFxcXFwuMToke3BvcnQoKX1cXFxccytcXFxcUytcXFxccytMSVNURU5JTkdgKS50ZXN0KGl0ZW0pKVxyXG4gICAgY29uc3QgcGlkID0gTnVtYmVyKGxpbmUgPyBsaW5lLnRyaW0oKS5zcGxpdCgvXFxzKy8pLnBvcCgpIDogMClcclxuICAgIGlmICghcGlkKSByZXR1cm4gMFxyXG4gICAgY29uc3QgZXhlUGF0aCA9IGF3YWl0IG5ldyBQcm9taXNlPHN0cmluZz4oKHJlc29sdmUpID0+IHtcclxuICAgICAgZXhlY0ZpbGUoXHJcbiAgICAgICAgJ3Bvd2Vyc2hlbGwuZXhlJyxcclxuICAgICAgICBbJy1Ob1Byb2ZpbGUnLCAnLU5vbkludGVyYWN0aXZlJywgJy1Db21tYW5kJywgYChHZXQtUHJvY2VzcyAtSWQgJHtwaWR9KS5QYXRoYF0sXHJcbiAgICAgICAgeyB3aW5kb3dzSGlkZTogdHJ1ZSB9LFxyXG4gICAgICAgIChlcnJvciwgc3Rkb3V0KSA9PiByZXNvbHZlKFN0cmluZyhzdGRvdXQgfHwgJycpLnRyaW0oKSksXHJcbiAgICAgIClcclxuICAgIH0pXHJcbiAgICByZXR1cm4gZXhlUGF0aC50b0xvd2VyQ2FzZSgpLnN0YXJ0c1dpdGgoaW5zdC5kaXIudG9Mb3dlckNhc2UoKSkgPyBwaWQgOiAwXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdThCQjBcdTRFMDBcdTY3NjFcdTYzQTVcdTUxNjVcdTdFRDNcdThCQkFcdTMwMDJcclxuICAgKiBAcGFyYW0gb2sgXHU2MjEwXHU1MjlGXHU0RTBFXHU1NDI2XHUzMDAyXHJcbiAgICogQHBhcmFtIG1lc3NhZ2UgXHU4QkY0XHU2NjBFXHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU3RUQzXHU4QkJBXHVGRjA4XHU1NDBDXHU2NUY2XHU1MTk5XHU4RkRCIGxhc3RBdHRhY2hcdUZGMDlcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiByZWNvcmQob2s6IGJvb2xlYW4sIG1lc3NhZ2U6IHN0cmluZyk6IEF0dGFjaFJlc3VsdCB7XHJcbiAgICBsYXN0QXR0YWNoID0geyBhdDogRGF0ZS5ub3coKSwgb2ssIG1lc3NhZ2UgfVxyXG4gICAgaWYgKG9rKSBsb2cuaW5mbyhtZXNzYWdlKVxyXG4gICAgZWxzZSBsb2cud2FybihtZXNzYWdlKVxyXG4gICAgcmV0dXJuIGxhc3RBdHRhY2hcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NzcxRlx1NkI2M1x1NjJDOVx1OEQ3N1x1OEZEQlx1N0EwQlx1RkYxQVx1NjhDMFx1NkQ0Qlx1NzZFRVx1NUY1NSBcdTIxOTIgXHU5MDdGXHU1RjAwXHU1REYyXHU2NzA5XHU1QjlFXHU0RjhCIFx1MjE5MiBzcGF3biBcdTIxOTIgXHU3QjQ5XHU2M0E3XHU1MjM2XHU1M0YwXHU1NkRFXHU4QkREXHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU1NDJGXHU1MkE4XHU3RUQzXHU2NzlDXHUzMDAyXHJcbiAgICovXHJcbiAgYXN5bmMgZnVuY3Rpb24gbGF1bmNoKCk6IFByb21pc2U8U25vd0x1bWFSZXN1bHQ+IHtcclxuICAgIGNvbnN0IGluc3QgPSBkZXRlY3RJbnN0YWxsKGRpcigpKVxyXG4gICAgaWYgKCFpbnN0Lmluc3RhbGxlZCkge1xyXG4gICAgICBsb2cud2FybihgXHU0RTBEXHU4MEZEXHU1NDJGXHU1MkE4IFNub3dMdW1hXHVGRjFBJHtpbnN0LnJlYXNvbn1gKVxyXG4gICAgICByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6IGluc3QucmVhc29uIH1cclxuICAgIH1cclxuICAgIC8vIFx1NjNBN1x1NTIzNlx1NTNGMFx1NTcyOFx1MzAwMVx1NjIxNlx1ODAwNSBPbmVCb3QgXHU3QUVGXHU1M0UzXHU1NzI4XHVGRjBDXHU5MEZEXHU4QkY0XHU2NjBFXHU1REYyXHU3RUNGXHU2NzA5XHU0RTAwXHU0RTJBXHU1QjlFXHU0RjhCXHVGRjFBXHU3RUREXHU0RTBEXHU1MThEXHU4RDc3XHU3QjJDXHU0RThDXHU0RTJBXHVGRjA4XHU0RjFBXHU2MkEyXHU3QUVGXHU1M0UzXHVGRjA5XHJcbiAgICBpZiAoKGF3YWl0IHdlYnVpLnJ1bm5pbmcoKSkgfHwgKGF3YWl0IHByb2JlTGlzdGVuaW5nKCkpKSB7XHJcbiAgICAgIGxvZy5pbmZvKCdTbm93THVtYSBcdTVERjJcdTdFQ0ZcdTU3MjhcdThGRDBcdTg4NENcdUZGMENcdTRFMERcdTUxOERcdTU0MkZcdTUyQThcdTdCMkNcdTRFOENcdTRFMkFcdTVCOUVcdTRGOEInKVxyXG4gICAgICByZXR1cm4geyBvazogdHJ1ZSwgbWVzc2FnZTogJ1Nub3dMdW1hIFx1NURGMlx1N0VDRlx1NTcyOFx1OEZEMFx1ODg0QycgfVxyXG4gICAgfVxyXG4gICAgY29uc3QgZXhlID0gaW5zdC5ub2RlRXhlIHx8IHByb2Nlc3MuZXhlY1BhdGhcclxuICAgIGNvbnN0IGVudjogTm9kZUpTLlByb2Nlc3NFbnYgPSB7IC4uLnByb2Nlc3MuZW52LCBTTk9XTFVNQV9IT09LX0FVVE9MT0FEOiAnMCcsIFNOT1dMVU1BX1VQREFURV9DSEVDSzogJzAnIH1cclxuICAgIGRlbGV0ZSBlbnYuU05PV0xVTUFfSE9PS19BVVRPTE9BRF9BTExcclxuICAgIGRlbGV0ZSBlbnYuRUxFQ1RST05fUlVOX0FTX05PREVcclxuICAgIGRlbGV0ZSBlbnYuTk9ERV9PUFRJT05TXHJcbiAgICBkZWxldGUgZW52LlNOT1dMVU1BX1dFQlVJX0JPT1RTVFJBUF9QQVNTV09SRFxyXG4gICAgLy8gXHU2Q0ExXHU1RTI2XHU4MUVBXHU1REYxXHU3Njg0IG5vZGUuZXhlXHVGRjFBXHU3NTI4XHU1QkJGXHU0RTNCXHU4RkRCXHU3QTBCXHU3Njg0IE5vZGUgXHU4RDc3XHU2NzY1XHVGRjA4RWxlY3Ryb24gXHU1QkJGXHU0RTNCXHU4OTgxXHU5NzYwXHU4RkQ5XHU0RTJBXHU1RjAwXHU1MTczXHU1RjUzXHU2NjZFXHU5MDFBIE5vZGUgXHU4REQxXHVGRjA5XHJcbiAgICBpZiAoIWluc3Qubm9kZUV4ZSkgZW52LkVMRUNUUk9OX1JVTl9BU19OT0RFID0gJzEnXHJcbiAgICAvLyBcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQzZcdTc4MDFcdTUxNjhcdTgxRUFcdTUyQThcdUZGMUFcdThGRDhcdTZDQTFcdTY3MDlcdTUxRURcdTYzNkVcdTY1ODdcdTRFRjZcdUZGMDhcdTdCMkNcdTRFMDBcdTZCMjFcdTU0MkZcdTUyQTggLyBcdTUyMUFcdTkxQ0RcdTdGNkVcdUZGMDlcdTY1RjZcdUZGMENcdTc1MzFcdTYzRDJcdTRFRjZcdTc1MUZcdTYyMTBcdTVGM0FcdTVCQzZcdTc4MDFcdTRFQTRcdTdFRDkgU25vd0x1bWEgXHU1RjUzXHU1MjFEXHU1OUNCXHU1QkM2XHU3ODAxXHJcbiAgICBpZiAoIWV4aXN0c1N5bmMoam9pbihpbnN0LmRpciwgJ2NvbmZpZycsICd3ZWJ1aS5qc29uJykpKSB7XHJcbiAgICAgIGxldCBwdyA9IG9wdGlvbnMucGFzc3dvcmQoKVxyXG4gICAgICBpZiAoIXB3KSB7XHJcbiAgICAgICAgcHcgPSBnZW5lcmF0ZVBhc3N3b3JkKClcclxuICAgICAgICBvcHRpb25zLnNhdmVQYXNzd29yZChwdywgdHJ1ZSlcclxuICAgICAgICBsb2cuaW5mbygnXHU1REYyXHU0RTNBIFNub3dMdW1hIFx1NjNBN1x1NTIzNlx1NTNGMFx1ODFFQVx1NTJBOFx1NzUxRlx1NjIxMFx1NUJDNlx1NzgwMVx1RkYwOFx1NUI1OFx1NTcyOFx1NjcyQ1x1NjczQVx1OTE0RFx1N0Y2RVx1OTFDQ1x1RkYwQ1x1OTc2Mlx1Njc3Rlx1NEUwQVx1ODBGRFx1NzcwQlx1RkYwOScpXHJcbiAgICAgIH1cclxuICAgICAgZW52LlNOT1dMVU1BX1dFQlVJX0JPT1RTVFJBUF9QQVNTV09SRCA9IHB3XHJcbiAgICB9XHJcbiAgICBsZXQgcHJvYzogQ2hpbGRQcm9jZXNzXHJcbiAgICB0cnkge1xyXG4gICAgICBwcm9jID0gc3Bhd24oZXhlLCBbJy4vaW5kZXgubWpzJ10sIHtcclxuICAgICAgICBjd2Q6IGluc3QuZGlyLFxyXG4gICAgICAgIGVudixcclxuICAgICAgICB3aW5kb3dzSGlkZTogdHJ1ZSxcclxuICAgICAgICBkZXRhY2hlZDogZmFsc2UsXHJcbiAgICAgICAgc3RkaW86IFsnaWdub3JlJywgJ3BpcGUnLCAncGlwZSddLFxyXG4gICAgICB9KVxyXG4gICAgfSBjYXRjaCAoZXJyb3IpIHtcclxuICAgICAgcmV0dXJuIHsgb2s6IGZhbHNlLCBtZXNzYWdlOiBgXHU1NDJGXHU1MkE4XHU1OTMxXHU4RDI1XHVGRjFBJHsoZXJyb3IgYXMgRXJyb3IpLm1lc3NhZ2V9YCB9XHJcbiAgICB9XHJcbiAgICBjaGlsZCA9IHByb2NcclxuICAgIC8vIFx1NjM2Mlx1OEZEQlx1N0EwQlx1NEU4Nlx1RkYwQ1x1NjVFNyB0b2tlbiBcdTRFMDBcdTVGOEJcdTRGNUNcdTVFOUZcclxuICAgIHdlYnVpLnJlc2V0VG9rZW4oKVxyXG4gICAgLyoqXHJcbiAgICAgKiBcdThGNkNcdTUzRDFcdTVCNTBcdThGREJcdTdBMEJcdThGOTNcdTUxRkFcdUZGMUFcdTUxRURcdTYzNkVcdTU0OENcdTgwNEFcdTU5MjlcdTY2MEVcdTdFQzZcdTRFMERcdThGREJcdTY1RTVcdTVGRDdcdTMwMDJcclxuICAgICAqIEBwYXJhbSBjaHVuayBcdTRFMDBcdTZCQjVcdThGOTNcdTUxRkFcdTMwMDJcclxuICAgICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAgICovXHJcbiAgICBjb25zdCByZWxheSA9IChjaHVuazogQnVmZmVyKTogdm9pZCA9PiB7XHJcbiAgICAgIGZvciAoY29uc3QgbGluZSBvZiBjaHVuay50b1N0cmluZygndXRmOCcpLnNwbGl0KC9cXHI/XFxuLykpIHtcclxuICAgICAgICBjb25zdCB0ZXh0ID0gbGluZS50cmltKClcclxuICAgICAgICBpZiAoIXRleHQpIGNvbnRpbnVlXHJcbiAgICAgICAgaWYgKC9cdTVCQzZcdTc4MDF8cGFzc3dvcmR8Y3JlZGVudGlhbHxcdTUxRURcdTYzNkV8dG9rZW4vaS50ZXN0KHRleHQpKSBjb250aW51ZVxyXG4gICAgICAgIGlmICh0ZXh0LmluY2x1ZGVzKCdbRXZlbnRdJykgfHwgdGV4dC5pbmNsdWRlcygnW0JyaWRnZS5BY3Rpb25dJykpIGNvbnRpbnVlXHJcbiAgICAgICAgbG9nLmRlYnVnKHRleHQuc2xpY2UoMCwgNDAwKSlcclxuICAgICAgfVxyXG4gICAgfVxyXG4gICAgcHJvYy5zdGRvdXQ/Lm9uKCdkYXRhJywgcmVsYXkpXHJcbiAgICBwcm9jLnN0ZGVycj8ub24oJ2RhdGEnLCByZWxheSlcclxuICAgIHByb2Mub24oJ2V4aXQnLCAoY29kZSkgPT4ge1xyXG4gICAgICBsb2cud2FybihgU25vd0x1bWEgXHU5MDAwXHU1MUZBXHU0RTg2XHVGRjA4Y29kZSAke2NvZGV9XHVGRjA5YClcclxuICAgICAgaWYgKGNoaWxkID09PSBwcm9jKSBjaGlsZCA9IG51bGxcclxuICAgIH0pXHJcbiAgICBwcm9jLm9uKCdlcnJvcicsIChlcnJvcikgPT4ge1xyXG4gICAgICBsb2cud2FybignXHU1NDJGXHU1MkE4IFNub3dMdW1hIFx1NTFGQVx1OTUxOVx1RkYxQScsIGVycm9yLm1lc3NhZ2UpXHJcbiAgICAgIGlmIChjaGlsZCA9PT0gcHJvYykgY2hpbGQgPSBudWxsXHJcbiAgICB9KVxyXG4gICAgbG9nLmluZm8oYFx1NURGMlx1NTcyOFx1NTQwRVx1NTNGMFx1NTQyRlx1NTJBOCBTbm93THVtYVx1RkYwOHBpZCAke3Byb2MucGlkID8/ICc/J31cdUZGMENcdTRFMERcdTVGMzlcdTdBOTdcdTUzRTNcdUZGMDlgKVxyXG5cclxuICAgIGZvciAobGV0IHdhaXRlZCA9IDA7IHdhaXRlZCA8IFNUQVJUX1RJTUVPVVQ7IHdhaXRlZCArPSBTVEFSVF9JTlRFUlZBTCkge1xyXG4gICAgICBhd2FpdCBzbGVlcChTVEFSVF9JTlRFUlZBTClcclxuICAgICAgaWYgKGF3YWl0IHdlYnVpLnJ1bm5pbmcoKSkge1xyXG4gICAgICAgIGxvZy5pbmZvKGBTbm93THVtYSBcdTYzQTdcdTUyMzZcdTUzRjBcdTVERjJcdThENzdcdTY3NjVcdUZGMDgke3dlYnVpLmJhc2UoKX1cdUZGMDlgKVxyXG4gICAgICAgIHJldHVybiB7IG9rOiB0cnVlLCBtZXNzYWdlOiAnXHU1REYyXHU1NDJGXHU1MkE4JyB9XHJcbiAgICAgIH1cclxuICAgICAgaWYgKCFhbGl2ZSgpKSByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6ICdTbm93THVtYSBcdTU0MkZcdTUyQThcdTU0MEVcdTlBNkNcdTRFMEFcdTkwMDBcdTUxRkFcdTRFODZcdUZGMDhcdTc3MEJcdTY1RTVcdTVGRDdcdTkxQ0NcdTc2ODQgc25vd2x1bWEgXHU2QkI1XHVGRjA5JyB9XHJcbiAgICB9XHJcbiAgICByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6ICdcdTdCNDlcdTRFODYgMjAgXHU3OUQyXHU2M0E3XHU1MjM2XHU1M0YwXHU4RkQ4XHU2Q0ExXHU4RDc3XHU2NzY1XHVGRjA4XHU3NzBCXHU2NUU1XHU1RkQ3XHU5MUNDXHU3Njg0IHNub3dsdW1hIFx1NkJCNVx1RkYwOScgfVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU1NDJGXHU1MkE4XHU0RTAwXHU2QjIxXHVGRjA4XHU4RkRFXHU3MEI5XHU1OTBEXHU3NTI4XHU1NDBDXHU0RTAwXHU0RTJBIFByb21pc2VcdUZGMDlcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTU0MkZcdTUyQThcdTdFRDNcdTY3OUNcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBzdGFydE9uY2UoKTogUHJvbWlzZTxTbm93THVtYVJlc3VsdD4ge1xyXG4gICAgaWYgKCFwZW5kaW5nKSB7XHJcbiAgICAgIHBlbmRpbmcgPSBsYXVuY2goKS5maW5hbGx5KCgpID0+IHtcclxuICAgICAgICBwZW5kaW5nID0gbnVsbFxyXG4gICAgICB9KVxyXG4gICAgfVxyXG4gICAgcmV0dXJuIHBlbmRpbmdcclxuICB9XHJcblxyXG4gIHJldHVybiB7XHJcbiAgICBhc3luYyBydW5uaW5nKCk6IFByb21pc2U8Ym9vbGVhbj4ge1xyXG4gICAgICByZXR1cm4gYWxpdmUoKSB8fCAoYXdhaXQgd2VidWkucnVubmluZygpKSB8fCAoYXdhaXQgcHJvYmVMaXN0ZW5pbmcoKSlcclxuICAgIH0sXHJcbiAgICBpc1N0YXJ0aW5nKCk6IGJvb2xlYW4ge1xyXG4gICAgICByZXR1cm4gcGVuZGluZyAhPT0gbnVsbFxyXG4gICAgfSxcclxuICAgIHN0YXJ0OiBzdGFydE9uY2UsXHJcbiAgICBwcm9jZXNzZXMoKTogUHJvbWlzZTxTbm93THVtYVByb2Nlc3NbXT4ge1xyXG4gICAgICByZXR1cm4gd2VidWkucHJvY2Vzc2VzKClcclxuICAgIH0sXHJcbiAgICBhc3luYyBhdHRhY2hCb3QoKTogUHJvbWlzZTxBdHRhY2hSZXN1bHQ+IHtcclxuICAgICAgY29uc3QgYm90ID0gYm90UVEoKVxyXG4gICAgICBpZiAoIWJvdCkgcmV0dXJuIHJlY29yZChmYWxzZSwgJ1x1OEZEOFx1NkNBMVx1NTg2Qlx1NjczQVx1NTY2OFx1NEVCQSBRUSBcdTUzRjcnKVxyXG4gICAgICBsZXQgbGlzdDogU25vd0x1bWFQcm9jZXNzW11cclxuICAgICAgdHJ5IHtcclxuICAgICAgICBsaXN0ID0gYXdhaXQgd2VidWkucHJvY2Vzc2VzKClcclxuICAgICAgfSBjYXRjaCAoZXJyb3IpIHtcclxuICAgICAgICByZXR1cm4gcmVjb3JkKGZhbHNlLCBgXHU4QkZCXHU0RTBEXHU1MjMwIFFRIFx1OEZEQlx1N0EwQlx1NTIxN1x1ODg2OFx1RkYxQSR7KGVycm9yIGFzIEVycm9yKS5tZXNzYWdlfWApXHJcbiAgICAgIH1cclxuICAgICAgY29uc3QgeyBwcm9jLCByZWFzb24sIHVudmVyaWZpZWQgfSA9IHBpY2tCb3RQcm9jZXNzKGxpc3QsIGJvdCwgeyBleGNsdWRlOiBbLi4ucmVqZWN0ZWRdIH0pXHJcbiAgICAgIGlmICghcHJvYykgcmV0dXJuIHJlY29yZChmYWxzZSwgcmVhc29uKVxyXG4gICAgICBpZiAodW52ZXJpZmllZCkgcGVuZGluZ1ZlcmlmeSA9IHByb2MucGlkXHJcbiAgICAgIGNvbnN0IG5vdGUgPSB1bnZlcmlmaWVkID8gJ1x1RkYwOFNub3dMdW1hIFx1NkNBMVx1NjJBNVx1OEQyNlx1NTNGN1x1RkYwQ1x1OEZERVx1NEUwQVx1NTQwRVx1NEYxQVx1NjgzOFx1NUJGOVx1NjYyRlx1NEUwRFx1NjYyRlx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1RkYwQ1x1NEUwRFx1NjYyRlx1NUMzMVx1N0FDQlx1NTIzQlx1NjVBRFx1NUYwMFx1RkYwOScgOiAnJ1xyXG4gICAgICBpZiAocHJvYy5pbmplY3RlZCAmJiBwcm9jLmNvbm5lY3RlZCkge1xyXG4gICAgICAgIGxhc3RBdHRhY2ggPSB7IGF0OiBEYXRlLm5vdygpLCBvazogdHJ1ZSwgbWVzc2FnZTogYFx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1RkYwOHBpZCAke3Byb2MucGlkfVx1RkYwOVx1NURGMlx1NjNBNVx1NTE2NSR7bm90ZX1gIH1cclxuICAgICAgICByZXR1cm4gbGFzdEF0dGFjaFxyXG4gICAgICB9XHJcbiAgICAgIHRyeSB7XHJcbiAgICAgICAgY29uc3QgcmVzdWx0ID0gYXdhaXQgd2VidWkubG9hZChwcm9jLnBpZClcclxuICAgICAgICByZXR1cm4gcmVjb3JkKHJlc3VsdC5vaywgcmVzdWx0Lm9rID8gYFx1NURGMlx1N0VEOSBRUSBcdThGREJcdTdBMEJcdUZGMDhwaWQgJHtwcm9jLnBpZH1cdUZGMDlcdTZDRThcdTUxNjUke25vdGV9YCA6IGBcdTZDRThcdTUxNjVcdTU5MzFcdThEMjVcdUZGMUEke3Jlc3VsdC5tZXNzYWdlfWApXHJcbiAgICAgIH0gY2F0Y2ggKGVycm9yKSB7XHJcbiAgICAgICAgcmV0dXJuIHJlY29yZChmYWxzZSwgYFx1NkNFOFx1NTE2NVx1NTkzMVx1OEQyNVx1RkYxQSR7KGVycm9yIGFzIEVycm9yKS5tZXNzYWdlfWApXHJcbiAgICAgIH1cclxuICAgIH0sXHJcbiAgICBhc3luYyBjb25maXJtTG9naW4odWluOiBzdHJpbmcpOiBQcm9taXNlPGJvb2xlYW4+IHtcclxuICAgICAgY29uc3QgYm90ID0gYm90UVEoKVxyXG4gICAgICBjb25zdCBwZW5kID0gcGVuZGluZ1ZlcmlmeVxyXG4gICAgICBpZiAoU3RyaW5nKHVpbikgPT09IGJvdCkge1xyXG4gICAgICAgIGlmIChwZW5kICE9PSBudWxsKSB7XHJcbiAgICAgICAgICBwZW5kaW5nVmVyaWZ5ID0gbnVsbFxyXG4gICAgICAgICAgbGFzdEF0dGFjaCA9IHsgYXQ6IERhdGUubm93KCksIG9rOiB0cnVlLCBtZXNzYWdlOiBgXHU1REYyXHU2ODM4XHU1QkY5XHVGRjFBcGlkICR7cGVuZH0gXHU3NjdCXHU1RjU1XHU3Njg0XHU1QzMxXHU2NjJGXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3ICR7Ym90fWAgfVxyXG4gICAgICAgICAgbG9nLmluZm8obGFzdEF0dGFjaC5tZXNzYWdlKVxyXG4gICAgICAgIH1cclxuICAgICAgICByZXR1cm4gdHJ1ZVxyXG4gICAgICB9XHJcbiAgICAgIHBlbmRpbmdWZXJpZnkgPSBudWxsXHJcbiAgICAgIGxldCB1bmRvbmUgPSBmYWxzZVxyXG4gICAgICBpZiAocGVuZCAhPT0gbnVsbCkge1xyXG4gICAgICAgIHJlamVjdGVkLmFkZChwZW5kKVxyXG4gICAgICAgIHRyeSB7XHJcbiAgICAgICAgICB1bmRvbmUgPSAoYXdhaXQgd2VidWkudW5sb2FkKHBlbmQpKS5va1xyXG4gICAgICAgIH0gY2F0Y2ggKGVycm9yKSB7XHJcbiAgICAgICAgICBsb2cud2FybignXHU2NEE0XHU5NTAwXHU2Q0U4XHU1MTY1XHU1OTMxXHU4RDI1XHVGRjFBJywgKGVycm9yIGFzIEVycm9yKS5tZXNzYWdlKVxyXG4gICAgICAgIH1cclxuICAgICAgfVxyXG4gICAgICBjb25zdCB0YWlsID0gcGVuZCA9PT0gbnVsbCA/ICcnIDogdW5kb25lID8gJ1x1RkYwQ1x1NUU3Nlx1NjRBNFx1OTUwMFx1NEU4Nlx1NkNFOFx1NTE2NScgOiBgXHVGRjFCcGlkICR7cGVuZH0gXHU3Njg0XHU2Q0U4XHU1MTY1XHU2NEE0XHU0RTBEXHU2Mzg5XHVGRjBDXHU5MUNEXHU1NDJGXHU5MEEzXHU0RTJBIFFRIFx1NUMzMVx1NkNBMVx1NEU4NmBcclxuICAgICAgcmV0dXJuIHJlY29yZChmYWxzZSwgYFx1OEZERVx1NEUwQVx1NzY4NFx1NjYyRiAke3VpbiB8fCAnXHU2NzJBXHU3N0U1XHU1M0Y3J31cdUZGMENcdTRFMERcdTY2MkZcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjcgJHtib3R9XHVGRjBDXHU1REYyXHU2NUFEXHU1RjAwXHU0RTBEXHU3NTI4JHt0YWlsfWApLm9rXHJcbiAgICB9LFxyXG4gICAgY2xlYXJSZWplY3RlZCgpOiB2b2lkIHtcclxuICAgICAgcmVqZWN0ZWQuY2xlYXIoKVxyXG4gICAgfSxcclxuICAgIGFzeW5jIGNhbkxvZ2luKCk6IFByb21pc2U8eyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nOyBjb2RlOiBzdHJpbmcgfT4ge1xyXG4gICAgICB0cnkge1xyXG4gICAgICAgIGF3YWl0IHdlYnVpLmxvZ2luKClcclxuICAgICAgICByZXR1cm4geyBvazogdHJ1ZSwgbWVzc2FnZTogJycsIGNvZGU6ICcnIH1cclxuICAgICAgfSBjYXRjaCAoZXJyb3IpIHtcclxuICAgICAgICBjb25zdCBlcnIgPSBlcnJvciBhcyB7IG1lc3NhZ2U/OiBzdHJpbmc7IGNvZGU/OiBzdHJpbmcgfVxyXG4gICAgICAgIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogZXJyLm1lc3NhZ2UgfHwgJ1x1NzY3Qlx1NUY1NSBTbm93THVtYSBcdTYzQTdcdTUyMzZcdTUzRjBcdTU5MzFcdThEMjUnLCBjb2RlOiBlcnIuY29kZSB8fCAnJyB9XHJcbiAgICAgIH1cclxuICAgIH0sXHJcbiAgICBwYXNzd29yZCgpOiBzdHJpbmcge1xyXG4gICAgICByZXR1cm4gb3B0aW9ucy5wYXNzd29yZCgpXHJcbiAgICB9LFxyXG4gICAgYXN5bmMgcmVzZXRQYXNzd29yZCgpOiBQcm9taXNlPFNub3dMdW1hUmVzdWx0PiB7XHJcbiAgICAgIGNvbnN0IGluc3QgPSBkZXRlY3RJbnN0YWxsKGRpcigpKVxyXG4gICAgICBpZiAoIWluc3QuaW5zdGFsbGVkKSByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6IGluc3QucmVhc29uIH1cclxuICAgICAgaWYgKGNoaWxkKSB7XHJcbiAgICAgICAgdHJ5IHtcclxuICAgICAgICAgIGNoaWxkLmtpbGwoKVxyXG4gICAgICAgIH0gY2F0Y2gge1xyXG4gICAgICAgICAgLy8gXHU1REYyXHU3RUNGXHU5MDAwXHU0RTg2XHJcbiAgICAgICAgfVxyXG4gICAgICB9IGVsc2UgaWYgKGF3YWl0IHdlYnVpLnJ1bm5pbmcoKSkge1xyXG4gICAgICAgIC8vIFx1NEUwRFx1NjYyRlx1NjNEMlx1NEVGNlx1NTQyRlx1NTJBOFx1NzY4NFx1RkYxQVx1Nzg2RVx1OEJBNFx1NTM2MFx1Nzc0MFx1NjNBN1x1NTIzNlx1NTNGMFx1N0FFRlx1NTNFM1x1NzY4NFx1NUMzMVx1NjYyRlx1OTE0RFx1N0Y2RVx1NzZFRVx1NUY1NVx1OTFDQ1x1OTBBM1x1NEVGRFx1RkYwQ1x1NjI0RFx1NjU2Mlx1NTA1Q1x1NUI4M1xyXG4gICAgICAgIGNvbnN0IHBpZCA9IGF3YWl0IGZpbmRSdW5uaW5nUGlkKClcclxuICAgICAgICBpZiAoIXBpZCkgcmV0dXJuIHsgb2s6IGZhbHNlLCBtZXNzYWdlOiAnXHU2NzA5XHU0RTAwXHU0RTJBIFNub3dMdW1hIFx1NTcyOFx1OEZEMFx1ODg0Q1x1RkYwQ1x1NEY0Nlx1NEUwRFx1NjYyRlx1OTE0RFx1N0Y2RVx1NzZFRVx1NUY1NVx1OTFDQ1x1OTBBM1x1NEVGRFx1RkYwQ1x1NkNBMVx1NkNENVx1NjZGRlx1NEY2MFx1OTFDRFx1N0Y2RScgfVxyXG4gICAgICAgIHRyeSB7XHJcbiAgICAgICAgICBwcm9jZXNzLmtpbGwocGlkKVxyXG4gICAgICAgIH0gY2F0Y2ggKGVycm9yKSB7XHJcbiAgICAgICAgICByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6IGBcdTUwNUNcdTRFMERcdTYzODlcdTZCNjNcdTU3MjhcdThGRDBcdTg4NENcdTc2ODQgU25vd0x1bWFcdUZGMUEkeyhlcnJvciBhcyBFcnJvcikubWVzc2FnZX1gIH1cclxuICAgICAgICB9XHJcbiAgICAgIH1cclxuICAgICAgZm9yIChsZXQgaSA9IDA7IGkgPCAyMCAmJiAoYXdhaXQgd2VidWkucnVubmluZygpKTsgaSArPSAxKSBhd2FpdCBzbGVlcCg1MDApXHJcbiAgICAgIHRyeSB7XHJcbiAgICAgICAgdW5saW5rU3luYyhqb2luKGluc3QuZGlyLCAnY29uZmlnJywgJ3dlYnVpLmpzb24nKSlcclxuICAgICAgfSBjYXRjaCB7XHJcbiAgICAgICAgLy8gXHU2NzJDXHU2NzY1XHU1QzMxXHU2Q0ExXHU2NzA5XHJcbiAgICAgIH1cclxuICAgICAgd2VidWkucmVzZXRUb2tlbigpXHJcbiAgICAgIG9wdGlvbnMuc2F2ZVBhc3N3b3JkKGdlbmVyYXRlUGFzc3dvcmQoKSwgdHJ1ZSlcclxuICAgICAgcmV0dXJuIHN0YXJ0T25jZSgpXHJcbiAgICB9LFxyXG4gICAgZGlzcG9zZSgpOiB2b2lkIHtcclxuICAgICAgY29uc3QgcHJvYyA9IGNoaWxkXHJcbiAgICAgIGNoaWxkID0gbnVsbFxyXG4gICAgICBpZiAoIXByb2MgfHwgcHJvYy5leGl0Q29kZSAhPT0gbnVsbCkgcmV0dXJuXHJcbiAgICAgIHRyeSB7XHJcbiAgICAgICAgcHJvYy5raWxsKClcclxuICAgICAgICBsb2cuaW5mbygnXHU2M0QyXHU0RUY2XHU2NTM2XHU1QzNFXHVGRjFBXHU1REYyXHU1MDVDXHU2Mzg5XHU4MUVBXHU1REYxXHU1NDJGXHU1MkE4XHU3Njg0IFNub3dMdW1hJylcclxuICAgICAgfSBjYXRjaCB7XHJcbiAgICAgICAgLy8gXHU4RkRCXHU3QTBCXHU1REYyXHU3RUNGXHU4MUVBXHU1REYxXHU5MDAwXHU1MUZBXHU0RTg2XHJcbiAgICAgIH1cclxuICAgIH0sXHJcbiAgICBnZXQgb3duc1Byb2Nlc3MoKTogYm9vbGVhbiB7XHJcbiAgICAgIHJldHVybiBCb29sZWFuKGNoaWxkKVxyXG4gICAgfSxcclxuICAgIGdldCBsYXN0QXR0YWNoKCk6IEF0dGFjaFJlc3VsdCB7XHJcbiAgICAgIHJldHVybiBsYXN0QXR0YWNoXHJcbiAgICB9LFxyXG4gICAgZ2V0IHdlYnVpVXJsKCk6IHN0cmluZyB7XHJcbiAgICAgIHJldHVybiBgJHt3ZWJ1aS5iYXNlKCl9L2BcclxuICAgIH0sXHJcbiAgfVxyXG59XHJcbiIsICIvLyBMdW1hIFx1MDBCNyBTbm93THVtYSBcdTYzQTdcdTUyMzZcdTUzRjBcdUZGMDhXZWJVSVx1RkYwOVx1NUJBMlx1NjIzN1x1N0FFRlx1RkYxQVx1NzY3Qlx1NUY1NVx1NjM2MiB0b2tlblx1MzAwMVx1OEJGQiBRUSBcdThGREJcdTdBMEJcdTUyMTdcdTg4NjhcdTMwMDFcdTZDRThcdTUxNjUgLyBcdTY0QTRcdTk1MDBcdTZDRThcdTUxNjVcdTMwMDJcclxuLy9cclxuLy8gXHU1M0VBXHU1NzI4IDEyNy4wLjAuMTo8d2VidWlQb3J0PiBcdTRFMEFcdTU0OENcdTY3MkNcdTY3M0FcdTc2ODQgU25vd0x1bWEgXHU4QkY0XHU4QkREXHVGRjBDXHU0RTBEXHU3OEIwXHU1QjgzXHU3Njg0XHU3NTI4XHU2MjM3XHU1MzRGXHU4QkFFXHVGRjA4XHU1NDBDXHU2MTBGXHU0RTBFXHU1NDI2XHU3NTMxXHU0RTNCXHU0RUJBXHU1MUIzXHU1QjlBXHVGRjA5XHUzMDAyXHJcbi8vIFx1NUJDNlx1NzgwMVx1NzUzMVx1NjNEMlx1NEVGNlx1NzUxRlx1NjIxMFx1NUU3Nlx1NEZERFx1NUI1OFx1RkYwOFx1N0IyQ1x1NEUwMFx1NkIyMVx1NTQyRlx1NTJBOCBTbm93THVtYSBcdTY1RjZcdTkwMUFcdThGQzcgU05PV0xVTUFfV0VCVUlfQk9PVFNUUkFQX1BBU1NXT1JEIFx1NEVBNFx1N0VEOVx1NUI4M1x1RkYwOVx1RkYwQ1xyXG4vLyBcdTYyNDBcdTRFRTVcdThGRDlcdTkxQ0NcdTUzRUFcdTdCQTFcdTMwMENcdTYyRkZcdTVCQzZcdTc4MDFcdTYzNjIgdG9rZW5cdTMwMERcdUZGMEN0b2tlbiBcdThGQzdcdTY3MUZcdTYyMTZcdTVCQzZcdTc4MDFcdTUzRDhcdTRFODZcdTVDMzFcdTkxQ0RcdTY1QjBcdTc2N0JcdTVGNTVcdTMwMDJcclxuXHJcbmltcG9ydCB7IHJlZ2lzdGVyU2VjcmV0IH0gZnJvbSAnLi4vLi4vY29yZS9yZWRhY3QuanMnXHJcbmltcG9ydCB0eXBlIHsgTG9nU2luayB9IGZyb20gJy4uLy4uL2NvcmUvbG9nZ2VyLmpzJ1xyXG5cclxuLyoqIFx1NjNBN1x1NTIzNlx1NTNGMFx1OTFDQ1x1NEUwMFx1NEUyQSBRUSBcdThGREJcdTdBMEJcdTc2ODRcdTcyQjZcdTYwMDFcdUZGMDhcdTVCNTdcdTZCQjVcdTg4QzFcdTUyNkFcdTgxRUEgL2FwaS9wcm9jZXNzZXNcdUZGMDlcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBTbm93THVtYVByb2Nlc3Mge1xyXG4gIC8qKiBcdThGREJcdTdBMEJcdTUzRjdcdTMwMDIgKi9cclxuICBwaWQ6IG51bWJlclxyXG4gIC8qKiBcdThGREJcdTdBMEJcdTU0MERcdUZGMDhcdTRFMDBcdTgyMkNcdTY2MkYgUVEuZXhlXHVGRjA5XHUzMDAyICovXHJcbiAgbmFtZTogc3RyaW5nXHJcbiAgLyoqIFNub3dMdW1hIFx1NURGMlx1N0VDRlx1NjI4QVx1OEZEOVx1NEUyQVx1OEZEQlx1N0EwQiBob29rIFx1NEUwQVx1NEU4Nlx1MzAwMiAqL1xyXG4gIGluamVjdGVkOiBib29sZWFuXHJcbiAgLyoqIGhvb2sgXHU0RTRCXHU1NDBFXHU3Njg0XHU4RkRFXHU2M0E1XHU2NjJGXHU1NDI2XHU2QjYzXHU1RTM4XHUzMDAyICovXHJcbiAgY29ubmVjdGVkOiBib29sZWFuXHJcbiAgLyoqIFx1OEZEOVx1NEUyQVx1OEZEQlx1N0EwQlx1OTFDQ1x1NzY4NCBRUSBcdTVERjJcdTdFQ0ZcdTc2N0JcdTVGNTVcdTMwMDIgKi9cclxuICBsb2dnZWRJbjogYm9vbGVhblxyXG4gIC8qKiBTbm93THVtYSBcdTdFRDlcdTc2ODRcdTUzOUZcdTU5Q0JcdTcyQjZcdTYwMDFcdTY1ODdcdTVCNTdcdTMwMDIgKi9cclxuICBzdGF0dXM6IHN0cmluZ1xyXG4gIC8qKiBTbm93THVtYSBcdTdFRDlcdTc2ODRcdTk1MTlcdThCRUZcdUZGMDhcdTZDQTFcdTY3MDlcdTVDMzFcdTY2MkZcdTdBN0FcdTRFMzJcdUZGMDlcdTMwMDIgKi9cclxuICBlcnJvcjogc3RyaW5nXHJcbiAgLyoqIFx1NzY3Qlx1NUY1NVx1NzY4NCBRUSBcdTUzRjdcdUZGMUJcdThCQTRcdTRFMERcdTUxRkFcdTY3NjVcdTY2MkZcdTdBN0FcdTRFMzJcdTMwMDIgKi9cclxuICB1aW46IHN0cmluZ1xyXG4gIC8qKiBcdTY2MzVcdTc5RjBcdTMwMDIgKi9cclxuICBuaWNrbmFtZTogc3RyaW5nXHJcbn1cclxuXHJcbi8qKiBcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQTJcdTYyMzdcdTdBRUZcdTk3MDBcdTg5ODFcdTc2ODRcdThGOTNcdTUxNjVcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBTbm93THVtYVdlYlVpT3B0aW9ucyB7XHJcbiAgLyoqIFx1NjNBN1x1NTIzNlx1NTNGMFx1N0FFRlx1NTNFM1x1RkYwOFx1NzNCMFx1NTNENlx1RkYwQ1x1OTc2Mlx1Njc3Rlx1NjUzOVx1NEU4Nlx1NEUwRFx1NzUyOFx1OTFDRFx1NUVGQVx1RkYwOVx1MzAwMiAqL1xyXG4gIHBvcnQ6ICgpID0+IG51bWJlclxyXG4gIC8qKiBcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQzZcdTc4MDFcdUZGMDhcdTczQjBcdTUzRDZcdUZGMDlcdTMwMDIgKi9cclxuICBwYXNzd29yZDogKCkgPT4gc3RyaW5nXHJcbiAgLyoqIFx1NjVFNVx1NUZEN1x1NTFGQVx1NTNFM1x1MzAwMiAqL1xyXG4gIGxvZzogTG9nU2lua1xyXG59XHJcblxyXG4vKiogXHU2M0E3XHU1MjM2XHU1M0YwXHU1QkEyXHU2MjM3XHU3QUVGXHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgU25vd0x1bWFXZWJVaSB7XHJcbiAgLyoqIFx1NjNBN1x1NTIzNlx1NTNGMFx1NTczMFx1NTc0MFx1RkYwOFx1OTc2Mlx1Njc3Rlx1NEUwQVx1MzAwQ1x1NjI1M1x1NUYwMFx1NjNBN1x1NTIzNlx1NTNGMFx1MzAwRFx1NzUyOFx1RkYwOVx1MzAwMiAqL1xyXG4gIGJhc2UoKTogc3RyaW5nO1xyXG4gIC8qKiBcdTc2N0JcdTVGNTVcdTYzNjIgdG9rZW5cdUZGMUJcdTZDQTFcdTVCQzZcdTc4MDEgLyBcdTVCQzZcdTc4MDFcdTRFMERcdTVCRjlcdTRGMUFcdTYyOUJcdTk1MTlcdTMwMDIgKi9cclxuICBsb2dpbigpOiBQcm9taXNlPHN0cmluZz5cclxuICAvKiogXHU2M0E3XHU1MjM2XHU1M0YwXHU4RkRCXHU3QTBCXHU2NjJGXHU1NDI2XHU1NzI4XHVGRjA4XHU4MEZEXHU1NkRFIC9hcGkvc3RhdHVzIFx1NUMzMVx1N0I5N1x1RkYwOVx1MzAwMiAqL1xyXG4gIHJ1bm5pbmcoKTogUHJvbWlzZTxib29sZWFuPlxyXG4gIC8qKiBcdThCRkIgUVEgXHU4RkRCXHU3QTBCXHU1MjE3XHU4ODY4XHUzMDAyICovXHJcbiAgcHJvY2Vzc2VzKCk6IFByb21pc2U8U25vd0x1bWFQcm9jZXNzW10+XHJcbiAgLyoqIFx1N0VEOVx1NjdEMFx1NEUyQVx1OEZEQlx1N0EwQlx1NkNFOFx1NTE2NSBob29rXHUzMDAyICovXHJcbiAgbG9hZChwaWQ6IG51bWJlcik6IFByb21pc2U8eyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nIH0+XHJcbiAgLyoqIFx1NjRBNFx1OTUwMFx1NjdEMFx1NEUyQVx1OEZEQlx1N0EwQlx1NzY4NFx1NkNFOFx1NTE2NVx1MzAwMiAqL1xyXG4gIHVubG9hZChwaWQ6IG51bWJlcik6IFByb21pc2U8eyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nIH0+XHJcbiAgLyoqIFx1NUZEOFx1NjM4OVx1N0YxM1x1NUI1OFx1NzY4NCB0b2tlblx1RkYwOFx1OTFDRFx1NTQyRiBTbm93THVtYSAvIFx1NjUzOVx1NUJDNlx1NzgwMVx1NTQwRVx1OEMwM1x1NzUyOFx1RkYwOVx1MzAwMiAqL1xyXG4gIHJlc2V0VG9rZW4oKTogdm9pZFxyXG59XHJcblxyXG4vKiogdG9rZW4gXHU2NzA5XHU2NTQ4XHU2NzFGXHVGRjFBMzAgXHU1MjA2XHU5NDlGXHU1QzMxXHU5MUNEXHU2NUIwXHU3NjdCXHU1RjU1XHU0RTAwXHU2QjIxXHVGRjBDXHU5MDdGXHU1MTREXHU2MkZGXHU3NzQwXHU4RkM3XHU2NzFGIHRva2VuIFx1NEUwMFx1NzZGNCA0MDFcdTMwMDIgKi9cclxuY29uc3QgVE9LRU5fVFRMID0gMzAgKiA2MF8wMDBcclxuXHJcbi8qKiBcdTYzQTdcdTUyMzZcdTUzRjBcdTYzQTVcdTUzRTNcdThDMDNcdTc1MjhcdTU5MzFcdThEMjVcdUZGMUFzdGF0dXMgXHU2NjJGIEhUVFAgXHU3MkI2XHU2MDAxXHU3ODAxXHVGRjBDY29kZSBcdTY2MkZcdTYzRDJcdTRFRjZcdTgxRUFcdTVERjFcdTc2ODRcdTUyMDZcdTdDN0JcdTMwMDIgKi9cclxuZXhwb3J0IGNsYXNzIFNub3dMdW1hV2ViVWlFcnJvciBleHRlbmRzIEVycm9yIHtcclxuICByZWFkb25seSBzdGF0dXM6IG51bWJlclxyXG4gIHJlYWRvbmx5IGNvZGU6IHN0cmluZ1xyXG5cclxuICAvKipcclxuICAgKiBAcGFyYW0gbWVzc2FnZSBcdTdFRDlcdTRFM0JcdTRFQkFcdTc3MEJcdTc2ODRcdThCRjRcdTY2MEVcdTMwMDJcclxuICAgKiBAcGFyYW0gb3B0aW9ucy5zdGF0dXMgSFRUUCBcdTcyQjZcdTYwMDFcdTc4MDFcdUZGMDgwID0gXHU2ODM5XHU2NzJDXHU2Q0ExXHU4RkRFXHU0RTBBXHVGRjA5XHUzMDAyXHJcbiAgICogQHBhcmFtIG9wdGlvbnMuY29kZSBcdTUyMDZcdTdDN0JcdUZGMUFuby1wYXNzd29yZCAvIG11c3QtY2hhbmdlIC8gdW5hdXRob3JpemVkIC8gb2ZmbGluZVx1MzAwMlxyXG4gICAqL1xyXG4gIGNvbnN0cnVjdG9yKG1lc3NhZ2U6IHN0cmluZywgb3B0aW9uczogeyBzdGF0dXM/OiBudW1iZXI7IGNvZGU/OiBzdHJpbmcgfSA9IHt9KSB7XHJcbiAgICBzdXBlcihtZXNzYWdlKVxyXG4gICAgdGhpcy5uYW1lID0gJ1Nub3dMdW1hV2ViVWlFcnJvcidcclxuICAgIHRoaXMuc3RhdHVzID0gb3B0aW9ucy5zdGF0dXMgPz8gMFxyXG4gICAgdGhpcy5jb2RlID0gb3B0aW9ucy5jb2RlID8/ICcnXHJcbiAgfVxyXG59XHJcblxyXG4vKipcclxuICogXHU1MjFCXHU1RUZBXHU2M0E3XHU1MjM2XHU1M0YwXHU1QkEyXHU2MjM3XHU3QUVGXHUzMDAyXHJcbiAqIEBwYXJhbSBvcHRpb25zIFx1ODlDMSBTbm93THVtYVdlYlVpT3B0aW9uc1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTVCQTJcdTYyMzdcdTdBRUZcdTVCOUVcdTRGOEJcdUZGMDh0b2tlbiBcdTdGMTNcdTVCNThcdTU3MjhcdTk1RURcdTUzMDVcdTkxQ0NcdUZGMDlcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBjcmVhdGVTbm93THVtYVdlYlVpKG9wdGlvbnM6IFNub3dMdW1hV2ViVWlPcHRpb25zKTogU25vd0x1bWFXZWJVaSB7XHJcbiAgY29uc3QgeyBwb3J0LCBwYXNzd29yZCwgbG9nIH0gPSBvcHRpb25zXHJcbiAgbGV0IHRva2VuID0gJydcclxuICBsZXQgdG9rZW5BdCA9IDBcclxuICBsZXQgdG9rZW5QYXNzd29yZCA9ICcnXHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NjNBN1x1NTIzNlx1NTNGMFx1NjgzOVx1NTczMFx1NTc0MFx1MzAwMlxyXG4gICAqIEByZXR1cm5zIGh0dHA6Ly8xMjcuMC4wLjE6PHBvcnQ+XHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gYmFzZSgpOiBzdHJpbmcge1xyXG4gICAgcmV0dXJuIGBodHRwOi8vMTI3LjAuMC4xOiR7cG9ydCgpfWBcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NzY3Qlx1NUY1NVx1NjM2MiB0b2tlblx1RkYwODMwIFx1NTIwNlx1OTQ5Rlx1NTE4NVx1NTkwRFx1NzUyOFx1RkYwOVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1OEJCRlx1OTVFRVx1NEVFNFx1NzI0Q1x1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIGxvZ2luKCk6IFByb21pc2U8c3RyaW5nPiB7XHJcbiAgICBjb25zdCBwdyA9IHBhc3N3b3JkKClcclxuICAgIGlmICh0b2tlbiAmJiB0b2tlblBhc3N3b3JkID09PSBwdyAmJiBEYXRlLm5vdygpIC0gdG9rZW5BdCA8IFRPS0VOX1RUTCkgcmV0dXJuIHRva2VuXHJcbiAgICBpZiAoIXB3KSB0aHJvdyBuZXcgU25vd0x1bWFXZWJVaUVycm9yKCdcdThGRDhcdTZDQTFcdTYyRkZcdTUyMzAgU25vd0x1bWEgXHU2M0E3XHU1MjM2XHU1M0YwXHU1QkM2XHU3ODAxJywgeyBjb2RlOiAnbm8tcGFzc3dvcmQnIH0pXHJcbiAgICByZWdpc3RlclNlY3JldChwdylcclxuICAgIGxldCByZXNwb25zZTogUmVzcG9uc2VcclxuICAgIHRyeSB7XHJcbiAgICAgIHJlc3BvbnNlID0gYXdhaXQgZmV0Y2goYCR7YmFzZSgpfS9hcGkvbG9naW5gLCB7XHJcbiAgICAgICAgbWV0aG9kOiAnUE9TVCcsXHJcbiAgICAgICAgaGVhZGVyczogeyAnY29udGVudC10eXBlJzogJ2FwcGxpY2F0aW9uL2pzb24nIH0sXHJcbiAgICAgICAgYm9keTogSlNPTi5zdHJpbmdpZnkoeyBwYXNzd29yZDogcHcgfSksXHJcbiAgICAgICAgc2lnbmFsOiBBYm9ydFNpZ25hbC50aW1lb3V0KDE1MDAwKSxcclxuICAgICAgfSlcclxuICAgIH0gY2F0Y2ggKGVycm9yKSB7XHJcbiAgICAgIHRocm93IG5ldyBTbm93THVtYVdlYlVpRXJyb3IoYFx1OEZERVx1NEUwRFx1NEUwQSBTbm93THVtYSBcdTYzQTdcdTUyMzZcdTUzRjBcdUZGMDgke2Jhc2UoKX1cdUZGMDlcdUZGMUEkeyhlcnJvciBhcyBFcnJvcikubWVzc2FnZX1gLCB7IGNvZGU6ICdvZmZsaW5lJyB9KVxyXG4gICAgfVxyXG4gICAgY29uc3QgYm9keSA9IChhd2FpdCByZXNwb25zZS5qc29uKCkuY2F0Y2goKCkgPT4gKHt9KSkpIGFzIHsgc3VjY2Vzcz86IGJvb2xlYW47IHRva2VuPzogc3RyaW5nOyBtZXNzYWdlPzogc3RyaW5nOyBtdXN0Q2hhbmdlUGFzc3dvcmQ/OiBib29sZWFuIH1cclxuICAgIGlmIChib2R5Lm11c3RDaGFuZ2VQYXNzd29yZCkge1xyXG4gICAgICB0aHJvdyBuZXcgU25vd0x1bWFXZWJVaUVycm9yKCdTbm93THVtYSBcdTg5ODFcdTZDNDJcdTUxNDhcdTU3MjhcdTVCODNcdTgxRUFcdTVERjFcdTc2ODRcdTYzQTdcdTUyMzZcdTUzRjBcdTkxQ0NcdTY1MzlcdTRFMDBcdTZCMjFcdTVCQzZcdTc4MDEnLCB7IHN0YXR1czogNDAzLCBjb2RlOiAnbXVzdC1jaGFuZ2UnIH0pXHJcbiAgICB9XHJcbiAgICBpZiAoIWJvZHkuc3VjY2VzcyB8fCAhYm9keS50b2tlbikge1xyXG4gICAgICB0aHJvdyBuZXcgU25vd0x1bWFXZWJVaUVycm9yKGJvZHkubWVzc2FnZSB8fCAnXHU3NjdCXHU1RjU1IFNub3dMdW1hIFx1NjNBN1x1NTIzNlx1NTNGMFx1NTkzMVx1OEQyNVx1RkYwOFx1NUJDNlx1NzgwMVx1NEUwRFx1NUJGOVx1RkYxRlx1RkYwOScsIHsgc3RhdHVzOiByZXNwb25zZS5zdGF0dXMsIGNvZGU6ICd1bmF1dGhvcml6ZWQnIH0pXHJcbiAgICB9XHJcbiAgICByZWdpc3RlclNlY3JldChib2R5LnRva2VuKVxyXG4gICAgdG9rZW4gPSBib2R5LnRva2VuXHJcbiAgICB0b2tlbkF0ID0gRGF0ZS5ub3coKVxyXG4gICAgdG9rZW5QYXNzd29yZCA9IHB3XHJcbiAgICByZXR1cm4gdG9rZW5cclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1OEMwM1x1NEUwMFx1NEUyQVx1NjNBN1x1NTIzNlx1NTNGMFx1NjNBNVx1NTNFM1x1MzAwMlxyXG4gICAqIEBwYXJhbSBwYXRoIFx1NzZGOFx1NUJGOVx1OERFRlx1NUY4NFx1RkYwQ1x1NEY4Qlx1NTk4MiAvYXBpL3Byb2Nlc3Nlc1x1MzAwMlxyXG4gICAqIEBwYXJhbSBpbml0IFx1OEJGN1x1NkM0Mlx1NTNDMlx1NjU3MFx1MzAwMlxyXG4gICAqIEBwYXJhbSBhdXRoIFx1NjYyRlx1NTQyNlx1NUUyNiB0b2tlblx1RkYwOFx1NzY3Qlx1NUY1NVx1MzAwMVx1NzJCNlx1NjAwMVx1NjNBNVx1NTNFM1x1NEUwRFx1OTcwMFx1ODk4MVx1RkYwOVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1ODlFM1x1Njc5MFx1NTQwRVx1NzY4NFx1NTRDRFx1NUU5NFx1NEY1M1x1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIGFwaTxUPihwYXRoOiBzdHJpbmcsIGluaXQ6IHsgbWV0aG9kPzogc3RyaW5nOyBib2R5PzogdW5rbm93biB9ID0ge30sIGF1dGggPSB0cnVlKTogUHJvbWlzZTxUPiB7XHJcbiAgICBjb25zdCBoZWFkZXJzOiBSZWNvcmQ8c3RyaW5nLCBzdHJpbmc+ID0geyAnY29udGVudC10eXBlJzogJ2FwcGxpY2F0aW9uL2pzb24nIH1cclxuICAgIGlmIChhdXRoKSBoZWFkZXJzWyd4LXNub3dsdW1hLXRva2VuJ10gPSBhd2FpdCBsb2dpbigpXHJcbiAgICBsZXQgcmVzcG9uc2U6IFJlc3BvbnNlXHJcbiAgICB0cnkge1xyXG4gICAgICByZXNwb25zZSA9IGF3YWl0IGZldGNoKGJhc2UoKSArIHBhdGgsIHtcclxuICAgICAgICBtZXRob2Q6IGluaXQubWV0aG9kID8/ICdHRVQnLFxyXG4gICAgICAgIGhlYWRlcnMsXHJcbiAgICAgICAgYm9keTogaW5pdC5ib2R5ID09PSB1bmRlZmluZWQgPyB1bmRlZmluZWQgOiBKU09OLnN0cmluZ2lmeShpbml0LmJvZHkpLFxyXG4gICAgICAgIHNpZ25hbDogQWJvcnRTaWduYWwudGltZW91dCgyMDAwMCksXHJcbiAgICAgIH0pXHJcbiAgICB9IGNhdGNoIChlcnJvcikge1xyXG4gICAgICB0aHJvdyBuZXcgU25vd0x1bWFXZWJVaUVycm9yKGBcdThGREVcdTRFMERcdTRFMEEgU25vd0x1bWEgXHU2M0E3XHU1MjM2XHU1M0YwXHVGRjA4JHtiYXNlKCl9XHVGRjA5XHVGRjFBJHsoZXJyb3IgYXMgRXJyb3IpLm1lc3NhZ2V9YCwgeyBjb2RlOiAnb2ZmbGluZScgfSlcclxuICAgIH1cclxuICAgIGNvbnN0IGJvZHkgPSAoYXdhaXQgcmVzcG9uc2UuanNvbigpLmNhdGNoKCgpID0+ICh7fSkpKSBhcyBUICYgeyBtZXNzYWdlPzogc3RyaW5nIH1cclxuICAgIGlmIChyZXNwb25zZS5zdGF0dXMgPT09IDQwMSAmJiBhdXRoKSB0b2tlbiA9ICcnXHJcbiAgICBpZiAoIXJlc3BvbnNlLm9rKSB7XHJcbiAgICAgIHRocm93IG5ldyBTbm93THVtYVdlYlVpRXJyb3IoYm9keT8ubWVzc2FnZSB8fCBgU25vd0x1bWEgXHU2M0E3XHU1MjM2XHU1M0YwXHU4RkQ0XHU1NkRFIEhUVFAgJHtyZXNwb25zZS5zdGF0dXN9YCwge1xyXG4gICAgICAgIHN0YXR1czogcmVzcG9uc2Uuc3RhdHVzLFxyXG4gICAgICAgIGNvZGU6IHJlc3BvbnNlLnN0YXR1cyA9PT0gNDAxID8gJ3VuYXV0aG9yaXplZCcgOiAnJyxcclxuICAgICAgfSlcclxuICAgIH1cclxuICAgIHJldHVybiBib2R5XHJcbiAgfVxyXG5cclxuICByZXR1cm4ge1xyXG4gICAgYmFzZSxcclxuICAgIGxvZ2luLFxyXG4gICAgYXN5bmMgcnVubmluZygpOiBQcm9taXNlPGJvb2xlYW4+IHtcclxuICAgICAgdHJ5IHtcclxuICAgICAgICBjb25zdCByZXNwb25zZSA9IGF3YWl0IGZldGNoKGAke2Jhc2UoKX0vYXBpL3N0YXR1c2AsIHsgc2lnbmFsOiBBYm9ydFNpZ25hbC50aW1lb3V0KDMwMDApIH0pXHJcbiAgICAgICAgcmV0dXJuIHJlc3BvbnNlLnN0YXR1cyA+IDBcclxuICAgICAgfSBjYXRjaCB7XHJcbiAgICAgICAgcmV0dXJuIGZhbHNlXHJcbiAgICAgIH1cclxuICAgIH0sXHJcbiAgICBhc3luYyBwcm9jZXNzZXMoKTogUHJvbWlzZTxTbm93THVtYVByb2Nlc3NbXT4ge1xyXG4gICAgICBjb25zdCBib2R5ID0gYXdhaXQgYXBpPHsgbGlzdD86IHVua25vd25bXSB9PignL2FwaS9wcm9jZXNzZXMnKVxyXG4gICAgICBjb25zdCBsaXN0ID0gQXJyYXkuaXNBcnJheShib2R5Lmxpc3QpID8gYm9keS5saXN0IDogW11cclxuICAgICAgcmV0dXJuIGxpc3RcclxuICAgICAgICAuZmlsdGVyKChpdGVtKTogaXRlbSBpcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiA9PiBCb29sZWFuKGl0ZW0pICYmIHR5cGVvZiBpdGVtID09PSAnb2JqZWN0JylcclxuICAgICAgICAubWFwKChpdGVtKSA9PiB7XHJcbiAgICAgICAgICBjb25zdCBhY2NvdW50ID0gKGl0ZW0uYWNjb3VudCAmJiB0eXBlb2YgaXRlbS5hY2NvdW50ID09PSAnb2JqZWN0JyA/IGl0ZW0uYWNjb3VudCA6IHt9KSBhcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPlxyXG4gICAgICAgICAgY29uc3QgdWluID0gYWNjb3VudC51aW4gPz8gaXRlbS51aW4gPz8gJydcclxuICAgICAgICAgIHJldHVybiB7XHJcbiAgICAgICAgICAgIHBpZDogTnVtYmVyKGl0ZW0ucGlkKSB8fCAwLFxyXG4gICAgICAgICAgICBuYW1lOiB0eXBlb2YgaXRlbS5uYW1lID09PSAnc3RyaW5nJyA/IGl0ZW0ubmFtZSA6ICcnLFxyXG4gICAgICAgICAgICBpbmplY3RlZDogaXRlbS5pbmplY3RlZCA9PT0gdHJ1ZSxcclxuICAgICAgICAgICAgY29ubmVjdGVkOiBpdGVtLmNvbm5lY3RlZCA9PT0gdHJ1ZSxcclxuICAgICAgICAgICAgbG9nZ2VkSW46IGl0ZW0ubG9nZ2VkSW4gPT09IHRydWUsXHJcbiAgICAgICAgICAgIHN0YXR1czogdHlwZW9mIGl0ZW0uc3RhdHVzID09PSAnc3RyaW5nJyA/IGl0ZW0uc3RhdHVzIDogJycsXHJcbiAgICAgICAgICAgIGVycm9yOiB0eXBlb2YgaXRlbS5lcnJvciA9PT0gJ3N0cmluZycgPyBpdGVtLmVycm9yIDogJycsXHJcbiAgICAgICAgICAgIHVpbjogdWluID09PSAwID8gJycgOiBTdHJpbmcodWluID8/ICcnKS50cmltKCksXHJcbiAgICAgICAgICAgIG5pY2tuYW1lOiB0eXBlb2YgYWNjb3VudC5uaWNrbmFtZSA9PT0gJ3N0cmluZycgPyBhY2NvdW50Lm5pY2tuYW1lIDogJycsXHJcbiAgICAgICAgICB9XHJcbiAgICAgICAgfSlcclxuICAgICAgICAuZmlsdGVyKChpdGVtKSA9PiBpdGVtLnBpZCA+IDApXHJcbiAgICB9LFxyXG4gICAgYXN5bmMgbG9hZChwaWQ6IG51bWJlcik6IFByb21pc2U8eyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nIH0+IHtcclxuICAgICAgY29uc3QgYm9keSA9IGF3YWl0IGFwaTx7IHN1Y2Nlc3M/OiBib29sZWFuOyBtZXNzYWdlPzogc3RyaW5nIH0+KGAvYXBpL3Byb2Nlc3Nlcy8ke3BpZH0vbG9hZGAsIHsgbWV0aG9kOiAnUE9TVCcgfSlcclxuICAgICAgbG9nLmluZm8oYFx1N0VEOSBRUSBcdThGREJcdTdBMEIgJHtwaWR9IFx1NkNFOFx1NTE2NVx1RkYxQSR7Ym9keS5zdWNjZXNzID8gJ1x1NjIxMFx1NTI5RicgOiBib2R5Lm1lc3NhZ2UgfHwgJ1x1NTkzMVx1OEQyNSd9YClcclxuICAgICAgcmV0dXJuIHsgb2s6IGJvZHkuc3VjY2VzcyA9PT0gdHJ1ZSwgbWVzc2FnZTogYm9keS5tZXNzYWdlIHx8IChib2R5LnN1Y2Nlc3MgPyAnJyA6ICdcdTZDRThcdTUxNjVcdTU5MzFcdThEMjUnKSB9XHJcbiAgICB9LFxyXG4gICAgYXN5bmMgdW5sb2FkKHBpZDogbnVtYmVyKTogUHJvbWlzZTx7IG9rOiBib29sZWFuOyBtZXNzYWdlOiBzdHJpbmcgfT4ge1xyXG4gICAgICBjb25zdCBib2R5ID0gYXdhaXQgYXBpPHsgc3VjY2Vzcz86IGJvb2xlYW47IG1lc3NhZ2U/OiBzdHJpbmcgfT4oYC9hcGkvcHJvY2Vzc2VzLyR7cGlkfS91bmxvYWRgLCB7IG1ldGhvZDogJ1BPU1QnIH0pXHJcbiAgICAgIGxvZy5pbmZvKGBcdTY0QTRcdTk1MDAgUVEgXHU4RkRCXHU3QTBCICR7cGlkfSBcdTc2ODRcdTZDRThcdTUxNjVcdUZGMUEke2JvZHkuc3VjY2VzcyA/ICdcdTYyMTBcdTUyOUYnIDogYm9keS5tZXNzYWdlIHx8ICdcdTU5MzFcdThEMjUnfWApXHJcbiAgICAgIHJldHVybiB7IG9rOiBib2R5LnN1Y2Nlc3MgPT09IHRydWUsIG1lc3NhZ2U6IGJvZHkubWVzc2FnZSB8fCAoYm9keS5zdWNjZXNzID8gJycgOiAnXHU2NEE0XHU5NTAwXHU1OTMxXHU4RDI1JykgfVxyXG4gICAgfSxcclxuICAgIHJlc2V0VG9rZW4oKTogdm9pZCB7XHJcbiAgICAgIHRva2VuID0gJydcclxuICAgICAgdG9rZW5BdCA9IDBcclxuICAgICAgdG9rZW5QYXNzd29yZCA9ICcnXHJcbiAgICB9LFxyXG4gIH1cclxufVxyXG4iLCAiLy8gTHVtYSBcdTAwQjcgXHU4RkRFXHU2M0E1XHU2M0E3XHU1MjM2XHU5NzYyXHVGRjFBXHU0RTAwXHU2NzYxIFFRIFx1N0Y1MVx1NTE3M1x1OEZERVx1NjNBNVx1NzY4NFx1NTE2OFx1OTBFOFx1NEUxQVx1NTJBMVx1NzJCNlx1NjAwMVx1MzAwMlxyXG4vL1xyXG4vLyBcdTUyMDZcdTVDNDJcdUZGMUFcdThGRDlcdTkxQ0NcdTUzRUFcdThCQTRcdTMwMENcdTkxNERcdTdGNkUgKyBPbmVCb3QgXHU1QkEyXHU2MjM3XHU3QUVGICsgXHU4NDNEXHU3NkQ4XHUzMDBEXHVGRjBDXHU0RTBEXHU4QkE0IEhUVFBcdUZGMDhyZXEvcmVzIFx1NTcyOCBob3N0L3JvdXRlcy50c1x1RkYwOVx1MzAwMVxyXG4vLyBcdTRFMERcdThCQTRcdTk3NjJcdTY3N0YgVUlcdTMwMDJcdTVCRjlcdTU5MTZcdTUzRUFcdTY3MDlcdTUyQThcdTRGNUNcdUZGMDhzdGFydCAvIHN0b3AgLyBjb25uZWN0IC8gc2F2ZSBcdTIwMjZcdUZGMDlcdTU0OENcdTRFMDBcdTRFRkRcdTcyQjZcdTYwMDFcdTVGRUJcdTcxNjdcdUZGMENcclxuLy8gXHU2MjQwXHU0RUU1XHU4MEZEXHU4MTMxXHU3OUJCIHdlYlNlcnZlciBcdTUzNTVcdTcyRUNcdTZENEJcdThCRDVcdUZGMENcdTRFNUZcdTY1QjlcdTRGQkZcdTRFRTVcdTU0MEVcdTYzQTVcdTgwNEFcdTU5MjlcdTRFMkRcdTY3QTJcdTY1RjZcdTU3MjhcdThGRDlcdTkxQ0NcdTUyQTBcdTZEODhcdTYwNkZcdTUxNjVcdTUzRTNcdTMwMDJcclxuXHJcbmltcG9ydCB7IGxvYWRDb25maWcsIG1lcmdlQ29uZmlnLCBzYXZlQ29uZmlnIH0gZnJvbSAnLi4vY29yZS9jb25maWcuanMnXHJcbmltcG9ydCB0eXBlIHsgTHVtYUNvbmZpZyB9IGZyb20gJy4uL2NvcmUvY29uZmlnLmpzJ1xyXG5pbXBvcnQgdHlwZSB7IExvZ2dlciwgTG9nRW50cnkgfSBmcm9tICcuLi9jb3JlL2xvZ2dlci5qcydcclxuaW1wb3J0IHsgcmVnaXN0ZXJTZWNyZXQgfSBmcm9tICcuLi9jb3JlL3JlZGFjdC5qcydcclxuaW1wb3J0IHsgY29uZmlnRmlsZSB9IGZyb20gJy4uL2NvcmUvc3RvcmUuanMnXHJcbmltcG9ydCB7IGNyZWF0ZU9uZUJvdENsaWVudCB9IGZyb20gJy4uL29uZWJvdC9jbGllbnQuanMnXHJcbmltcG9ydCB0eXBlIHsgT25lQm90Q2xpZW50IH0gZnJvbSAnLi4vb25lYm90L2NsaWVudC5qcydcclxuaW1wb3J0IHsgZGVzY3JpYmVFdmVudCB9IGZyb20gJy4uL29uZWJvdC9ldmVudHMuanMnXHJcbmltcG9ydCB7IGRldGVjdEluc3RhbGwsIERPV05MT0FEX1BBR0UsIHJlYWRPbmVCb3RFbmRwb2ludCB9IGZyb20gJy4uL29uZWJvdC9zbm93bHVtYS9kZXRlY3QuanMnXHJcbmltcG9ydCB0eXBlIHsgRGV0ZWN0ZWRFbmRwb2ludCwgSW5zdGFsbEluZm8gfSBmcm9tICcuLi9vbmVib3Qvc25vd2x1bWEvZGV0ZWN0LmpzJ1xyXG5pbXBvcnQgeyBjcmVhdGVTbm93THVtYU1hbmFnZXIgfSBmcm9tICcuLi9vbmVib3Qvc25vd2x1bWEvbWFuYWdlci5qcydcclxuaW1wb3J0IHR5cGUgeyBBdHRhY2hSZXN1bHQsIFNub3dMdW1hTWFuYWdlciB9IGZyb20gJy4uL29uZWJvdC9zbm93bHVtYS9tYW5hZ2VyLmpzJ1xyXG5pbXBvcnQgdHlwZSB7IFNub3dMdW1hUHJvY2VzcyB9IGZyb20gJy4uL29uZWJvdC9zbm93bHVtYS93ZWJ1aS5qcydcclxuaW1wb3J0IHR5cGUgeyBPbmVCb3RFbmRwb2ludCwgT25lQm90TG9naW5JbmZvLCBPbmVCb3RTdGF0ZSB9IGZyb20gJy4uL29uZWJvdC90eXBlcy5qcydcclxuXHJcbi8qKiBcdTY4MzhcdTVCRjlcdTUxRkFcdTY3NjVcdTc2ODRcdTc2N0JcdTVGNTVcdTRGRTFcdTYwNkZcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBMb2dpbkluZm8ge1xyXG4gIC8qKiBcdTdGNTFcdTUxNzNcdTVCOUVcdTk2NDVcdTc2N0JcdTVGNTVcdTc2ODQgUVEgXHU1M0Y3XHUzMDAyICovXHJcbiAgdWluOiBzdHJpbmdcclxuICAvKiogXHU2NjM1XHU3OUYwXHVGRjA4T25lQm90IFx1NkNBMVx1N0VEOVx1NUMzMVx1NjYyRlx1N0E3QVx1NEUzMlx1RkYwOVx1MzAwMiAqL1xyXG4gIG5pY2tuYW1lOiBzdHJpbmdcclxuICAvKiogXHU1NDhDXHU5MTREXHU3RjZFXHU5MUNDXHU3Njg0XHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU0RTBEXHU0RTAwXHU4MUY0XHVGRjFBXHU4QkY0XHU2NjBFXHU4RkRFXHU5NTE5XHU1M0Y3XHU0RTg2XHUzMDAyICovXHJcbiAgbWlzbWF0Y2g6IGJvb2xlYW5cclxufVxyXG5cclxuLyoqIFx1NTczMFx1NTc0MFx1ODlFM1x1Njc5MFx1N0VEM1x1Njc5Q1x1RkYxQVx1NjI0Qlx1NTJBOFx1NTg2Qlx1NzY4NFx1NEYxOFx1NTE0OFx1RkYwQ1x1NTI2OVx1NEUwQlx1NEVDRSBTbm93THVtYSBcdTkxNERcdTdGNkVcdTkxQ0NcdThCRkJcdTMwMDIgKi9cclxuaW50ZXJmYWNlIFJlc29sdmVkRW5kcG9pbnQge1xyXG4gIGVuZHBvaW50OiBPbmVCb3RFbmRwb2ludFxyXG4gIC8qKiBTbm93THVtYSBcdTkwQTNcdThGQjlcdThCRkJcdTUyMzBcdTc2ODRcdUZGMDhcdTk3NjJcdTY3N0ZcdTg5ODFcdTVDNTVcdTc5M0FcdTMwMENcdTgxRUFcdTUyQThcdThCRkJcdTUyMzBcdTZDQTFcdTY3MDlcdTMwMERcdUZGMDlcdTMwMDIgKi9cclxuICBhdXRvOiBEZXRlY3RlZEVuZHBvaW50XHJcbiAgLyoqIFx1NjcwOVx1NkNBMVx1NjcwOVx1NjI0Qlx1NTJBOFx1ODk4Nlx1NzZENlx1OEZDN1x1MzAwMiAqL1xyXG4gIG1hbnVhbDogYm9vbGVhblxyXG59XHJcblxyXG4vKiogXHU5NzYyXHU2NzdGIC9zdGF0dXMgXHU4RkQ0XHU1NkRFXHU3Njg0XHU1QjhDXHU2NTc0XHU1RkVCXHU3MTY3XHVGRjA4XHU1MjREXHU3QUVGIHNyYy9jbGllbnQvaW5kZXgudHN4IFx1NzY4NCBTdGF0dXNQYXlsb2FkIFx1NEUwRVx1NkI2NFx1NUJGOVx1NUU5NFx1RkYwOVx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIFBhbmVsU3RhdHVzIHtcclxuICBvazogdHJ1ZVxyXG4gIHN0YXRlOiBPbmVCb3RTdGF0ZVxyXG4gIHN0YXRlRGV0YWlsOiBzdHJpbmdcclxuICBib3RRUTogc3RyaW5nXHJcbiAgbG9naW46IExvZ2luSW5mbyB8IG51bGxcclxuICBwcm9ibGVtOiBzdHJpbmdcclxuICBlbmRwb2ludDoge1xyXG4gICAgaHR0cFVybDogc3RyaW5nXHJcbiAgICB3c1VybDogc3RyaW5nXHJcbiAgICBodHRwVG9rZW5TZXQ6IGJvb2xlYW5cclxuICAgIHdzVG9rZW5TZXQ6IGJvb2xlYW5cclxuICAgIG1hbnVhbDogYm9vbGVhblxyXG4gIH1cclxuICBzbm93bHVtYToge1xyXG4gICAgZGlyOiBzdHJpbmdcclxuICAgIGluc3RhbGxlZDogYm9vbGVhblxyXG4gICAgcmVhc29uOiBzdHJpbmdcclxuICAgIHZlcnNpb246IHN0cmluZ1xyXG4gICAgZW5kcG9pbnRGb3VuZDogYm9vbGVhblxyXG4gICAgaHR0cFVybDogc3RyaW5nXHJcbiAgICB3c1VybDogc3RyaW5nXHJcbiAgICAvKiogXHU3M0IwXHU1NzI4XHU2NzA5XHU2Q0ExXHU2NzA5XHU1NzI4XHU4RkQwXHU4ODRDXHVGRjA4XHU3QUVGXHU1M0UzXHU1NzI4XHU3NkQxXHU1NDJDXHVGRjBDXHU2MjE2XHU2M0QyXHU0RUY2XHU1NDJGXHU1MkE4XHU3Njg0XHU5MEEzXHU0RTJBXHU4RkRCXHU3QTBCXHU4RkQ4XHU2RDNCXHU3NzQwXHVGRjA5XHUzMDAyICovXHJcbiAgICBydW5uaW5nOiBib29sZWFuXHJcbiAgICAvKiogXHU5NzYyXHU2NzdGXHU1MjFBXHU3MEI5XHU0RTg2XHUzMDBDXHU1NDJGXHU1MkE4XHUzMDBEXHVGRjBDXHU4RkQ4XHU1NzI4XHU3QjQ5XHU3RUQzXHU2NzlDXHUzMDAyICovXHJcbiAgICBzdGFydGluZzogYm9vbGVhblxyXG4gICAgLyoqIFx1NkJDRlx1NkIyMVx1NTQyRlx1NTJBOCBEU0ggXHU2NUY2XHU4MUVBXHU1MkE4XHU1NDJGXHU1MkE4XHVGRjA4XHU5NzYyXHU2NzdGXHU1RjAwXHU1MTczXHVGRjA5XHUzMDAyICovXHJcbiAgICBhdXRvU3RhcnQ6IGJvb2xlYW5cclxuICAgIC8qKiBcdTY2MkZcdTRFMERcdTY2MkZcdTYzRDJcdTRFRjZcdTgxRUFcdTVERjFcdTU0MkZcdTUyQThcdTc2ODRcdThGRDlcdTRFMkFcdThGREJcdTdBMEJcdUZGMDhcdTUxQjNcdTVCOUFcdTg5ODFcdTRFMERcdTg5ODFcdTY2M0VcdTc5M0FcdTMwMENcdTUwNUNcdTZCNjJcdTMwMERcdUZGMDlcdTMwMDIgKi9cclxuICAgIG93bnM6IGJvb2xlYW5cclxuICAgIC8qKiBcdTYzQTdcdTUyMzZcdTUzRjBcdUZGMDhXZWJVSVx1RkYwOVx1OEZEOVx1NEUwMFx1NEZBN1x1RkYxQVx1OTc2Mlx1Njc3Rlx1ODk4MVx1NzUyOFx1NUI4M1x1NTIyNFx1NjVBRFx1MzAwQ1x1ODBGRFx1NEUwRFx1ODBGRFx1NjNBNVx1NTE2NVx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1MzAwRFx1MzAwMiAqL1xyXG4gICAgd2VidWk6IHtcclxuICAgICAgLyoqIFx1NjNBN1x1NTIzNlx1NTNGMFx1NTczMFx1NTc0MFx1MzAwMiAqL1xyXG4gICAgICB1cmw6IHN0cmluZ1xyXG4gICAgICAvKiogXHU2M0QyXHU0RUY2XHU4MEZEXHU0RTBEXHU4MEZEXHU3NjdCXHU1RjU1XHU2M0E3XHU1MjM2XHU1M0YwXHVGRjA4XHU1QkM2XHU3ODAxXHU1QkY5XHU0RTBEXHU1QkY5XHVGRjA5XHUzMDAyICovXHJcbiAgICAgIGxvZ2dlZEluOiBib29sZWFuXHJcbiAgICAgIC8qKiBcdTc2N0JcdTVGNTVcdTRFMERcdTRFMEFcdTY1RjZcdTc2ODRcdTRFMDBcdTUzRTVcdTRFQkFcdThCRERcdTMwMDIgKi9cclxuICAgICAgbWVzc2FnZTogc3RyaW5nXHJcbiAgICAgIC8qKiBcdTVCQzZcdTc4MDFcdTY2MkZcdTYzRDJcdTRFRjZcdTgxRUFcdTUyQThcdTc1MUZcdTYyMTBcdTc2ODRcdUZGMDhcdTk3NjJcdTY3N0ZcdTUzRUZcdTRFRTVcdTY2M0VcdTc5M0FcdUZGMDlcdTMwMDIgKi9cclxuICAgICAgcGFzc3dvcmRBdXRvOiBib29sZWFuXHJcbiAgICB9XHJcbiAgICAvKiogXHU2NzAwXHU4RkQxXHU0RTAwXHU2QjIxXHUzMDBDXHU2M0E1XHU1MTY1XHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHUzMDBEXHU3Njg0XHU3RUQzXHU4QkJBXHUzMDAyICovXHJcbiAgICBhdHRhY2g6IEF0dGFjaFJlc3VsdFxyXG4gIH1cclxuICBjb25maWdGaWxlOiBzdHJpbmdcclxuICBkb3dubG9hZFBhZ2U6IHN0cmluZ1xyXG4gIGxvZ3M6IExvZ0VudHJ5W11cclxufVxyXG5cclxuLyoqIFx1NjNBN1x1NTIzNlx1OTc2Mlx1NUJGOVx1NTkxNlx1NjZCNFx1OTczMlx1NzY4NFx1NTJBOFx1NEY1Q1x1RkYxQVx1OERFRlx1NzUzMVx1NUM0Mlx1OTAxMFx1NEUyQVx1OEY2Q1x1NTNEMVx1RkYwQ1x1ODFFQVx1OEVBQlx1NEUwRFx1NTA1QVx1NEUxQVx1NTJBMVx1NTIyNFx1NjVBRFx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIEx1bWFDb250cm9sIHtcclxuICAvKiogXHU2M0QyXHU0RUY2XHU4OEM1XHU4RjdEXHU2NUY2XHU4QzAzXHU3NTI4XHVGRjFBXHU5MTREXHU3RjZFXHU5MUNDXHU1REYyXHU2NzA5XHU1NzMwXHU1NzQwXHU1QzMxXHU4MUVBXHU1MkE4XHU4RkRFXHVGRjA4XHU2Q0ExXHU2NzA5XHU1QzMxXHU3QjQ5XHU5NzYyXHU2NzdGXHU1ODZCXHVGRjA5XHUzMDAyICovXHJcbiAgc3RhcnQoKTogdm9pZFxyXG4gIC8qKiBcdTYzRDJcdTRFRjZcdTUzNzhcdThGN0RcdTY1RjZcdThDMDNcdTc1MjhcdUZGMUFcdTY1QURcdTVGMDBcdTVFNzZcdTUwNUNcdTZCNjJcdTkxQ0RcdThGREVcdTMwMDIgKi9cclxuICBzdG9wKCk6IHZvaWRcclxuICAvKiogXHU2MkZDXHU0RTAwXHU0RUZEXHU5NzYyXHU2NzdGXHU4OTgxXHU3Njg0XHU1QjhDXHU2NTc0XHU3MkI2XHU2MDAxXHUzMDAyICovXHJcbiAgc3RhdHVzKCk6IFBhbmVsU3RhdHVzXHJcbiAgLyoqIFx1OEJGQlx1NUY1M1x1NTI0RFx1OTE0RFx1N0Y2RVx1RkYwOFx1OTc2Mlx1Njc3RiBHRVQgL2NvbmZpZ1x1RkYwOVx1MzAwMiAqL1xyXG4gIGNvbmZpZygpOiB7IG9rOiB0cnVlOyBjb25maWc6IEx1bWFDb25maWc7IGNvbmZpZ0ZpbGU6IHN0cmluZyB9XHJcbiAgLyoqIFx1NTQwOFx1NUU3Nlx1NUU3Nlx1NEZERFx1NUI1OFx1OTc2Mlx1Njc3Rlx1NjNEMFx1NEVBNFx1NzY4NFx1OTE0RFx1N0Y2RVx1RkYwQ1x1NUZDNVx1ODk4MVx1NjVGNlx1OTFDRFx1OEZERSAvIFx1NjVBRFx1NUYwMFx1RkYwOFx1OTc2Mlx1Njc3RiBQT1NUIC9jb25maWdcdUZGMDlcdTMwMDIgKi9cclxuICBzYXZlKHBhdGNoOiB1bmtub3duKTogeyBvazogdHJ1ZTsgY29uZmlnOiBMdW1hQ29uZmlnOyBzdGF0dXM6IFBhbmVsU3RhdHVzIH1cclxuICAvKiogXHU2MzA5XHU1RjUzXHU1MjREXHU5MTREXHU3RjZFXHU4RkRFXHU2M0E1XHVGRjFCXHU2Q0ExXHU2NzA5XHU1NzMwXHU1NzQwXHU2NUY2XHU0RTBEXHU1M0QxXHU4RDc3XHU4RkRFXHU2M0E1XHUzMDAyICovXHJcbiAgY29ubmVjdCgpOiB7IG9rOiBib29sZWFuOyBtZXNzYWdlOiBzdHJpbmcgfVxyXG4gIC8qKiBcdTRFM0JcdTUyQThcdTY1QURcdTVGMDBcdTVFNzZcdTUwNUNcdTZCNjJcdTkxQ0RcdThGREVcdTMwMDIgKi9cclxuICBkaXNjb25uZWN0KCk6IHsgb2s6IHRydWU7IG1lc3NhZ2U6IHN0cmluZyB9XHJcbiAgLyoqIFx1NTNENlx1NjcwMFx1OEZEMVx1NjVFNVx1NUZEN1x1RkYwOFx1OTc2Mlx1Njc3RiBHRVQgL2xvZ3NcdUZGMDlcdTMwMDIgKi9cclxuICBsb2dzKGxpbWl0PzogbnVtYmVyKTogeyBvazogdHJ1ZTsgbG9nczogTG9nRW50cnlbXSB9XHJcbiAgLyoqIFx1NjgyMVx1OUE4Q1x1NjdEMFx1NEUyQVx1NzZFRVx1NUY1NVx1NjYyRlx1NEUwRFx1NjYyRlx1ODBGRFx1NzUyOFx1NzY4NCBTbm93THVtYVx1RkYwOFx1OTc2Mlx1Njc3Rlx1OEY5M1x1NTE2NVx1Njg0Nlx1OEZCOVx1NEUwQVx1NzY4NFx1NTM3M1x1NjVGNlx1NjhDMFx1NjdFNVx1RkYwQ1x1NEUwRFx1NTJBOFx1NURGMlx1NEZERFx1NUI1OFx1NzY4NFx1OTE0RFx1N0Y2RVx1RkYwOVx1MzAwMiAqL1xyXG4gIGNoZWNrRGlyKGRpcjogc3RyaW5nKTogeyBvazogdHJ1ZTsgaW5zdGFsbGVkOiBib29sZWFuOyByZWFzb246IHN0cmluZzsgdmVyc2lvbjogc3RyaW5nIH1cclxuICAvKiogXHU1NDJGXHU1MkE4IFNub3dMdW1hXHVGRjA4XHU5NzYyXHU2NzdGXHUzMDBDXHU1NDJGXHU1MkE4IFNub3dMdW1hXHUzMDBEXHU2MzA5XHU5NEFFXHVGRjA5XHVGRjFCXHU4RDc3XHU2NzY1XHU1NDBFXHU5ODdBXHU2MjRCXHU2MjhBXHU3RjUxXHU1MTczXHU4RkRFXHU0RTBBXHUzMDAyICovXHJcbiAgc25vd2x1bWFTdGFydCgpOiBQcm9taXNlPHsgb2s6IGJvb2xlYW47IG1lc3NhZ2U6IHN0cmluZyB9PlxyXG4gIC8qKiBcdTUzRUFcdTdFRDlcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTZDRThcdTUxNjUgaG9va1x1RkYwOFx1OTc2Mlx1Njc3Rlx1MzAwQ1x1NjNBNVx1NTE2NVx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1MzAwRFx1NjMwOVx1OTRBRVx1RkYwOVx1MzAwMiAqL1xyXG4gIHNub3dsdW1hQXR0YWNoKCk6IFByb21pc2U8eyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nIH0+XHJcbiAgLyoqIFx1OEJGQiBRUSBcdThGREJcdTdBMEJcdTUyMTdcdTg4NjhcdUZGMDhcdTk3NjJcdTY3N0ZcdTMwMENcdTc3MEJcdTc3MEJcdTY3MDlcdTU0RUFcdTRFOUIgUVEgXHU4RkRCXHU3QTBCXHUzMDBEXHVGRjA5XHUzMDAyICovXHJcbiAgc25vd2x1bWFQcm9jZXNzZXMoKTogUHJvbWlzZTx7IG9rOiBib29sZWFuOyBtZXNzYWdlPzogc3RyaW5nOyBsaXN0OiBTbm93THVtYVByb2Nlc3NbXSB9PlxyXG4gIC8qKiBcdTkxQ0RcdTdGNkUgU25vd0x1bWEgXHU2M0E3XHU1MjM2XHU1M0YwXHU1QkM2XHU3ODAxXHVGRjA4XHU0RTRCXHU1MjREXHU2MjRCXHU1MkE4XHU4QkJFXHU4RkM3XHU1QkM2XHU3ODAxXHUzMDAxXHU2M0QyXHU0RUY2XHU3NjdCXHU0RTBEXHU0RTBBXHU2NUY2XHU3NTI4XHVGRjA5XHUzMDAyICovXHJcbiAgc25vd2x1bWFSZXNldFBhc3N3b3JkKCk6IFByb21pc2U8eyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nIH0+XHJcbiAgLyoqIFx1NzNCMFx1NTcyOFx1NUI1OFx1NzY4NFx1NjNBN1x1NTIzNlx1NTNGMFx1NUJDNlx1NzgwMVx1RkYwOFx1OTc2Mlx1Njc3Rlx1MzAwQ1x1NjYzRVx1NzkzQVx1NUJDNlx1NzgwMVx1MzAwRFx1RkYwQ1x1NTNFQVx1NTcyOFx1NjcyQ1x1NjczQVx1OTc2Mlx1Njc3Rlx1OTFDQ1x1NzcwQlx1RkYwOVx1MzAwMiAqL1xyXG4gIHNub3dsdW1hUGFzc3dvcmQoKTogeyBvazogdHJ1ZTsgcGFzc3dvcmQ6IHN0cmluZzsgYXV0bzogYm9vbGVhbiB9XHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTUyMUJcdTVFRkFcdThGREVcdTYzQTVcdTYzQTdcdTUyMzZcdTk3NjJcdTMwMDJcclxuICogQHBhcmFtIGxvZ2dlciBcdTYzRDJcdTRFRjZcdTY1RTVcdTVGRDdcdTU2NjhcdUZGMDhcdTUxODVcdTkwRThcdTYzMDlcdTUzM0FcdTU3REZcdTUzRDYgY29yZSAvIG9uZWJvdCBcdTRFMjRcdTRFMkFcdTUxRkFcdTUzRTNcdUZGMDlcdTMwMDJcclxuICogQHJldHVybnMgXHU2M0E3XHU1MjM2XHU5NzYyXHU1QjlFXHU0RjhCXHVGRjBDXHU3MkI2XHU2MDAxXHU1MTY4XHU5MEU4XHU1QzAxXHU4OEM1XHU1NzI4XHU5NUVEXHU1MzA1XHU5MUNDXHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gY3JlYXRlQ29udHJvbChsb2dnZXI6IExvZ2dlcik6IEx1bWFDb250cm9sIHtcclxuICBjb25zdCBsb2cgPSBsb2dnZXIuY2hpbGQoJ2NvcmUnKVxyXG4gIGNvbnN0IG9uZWJvdExvZyA9IGxvZ2dlci5jaGlsZCgnb25lYm90JylcclxuXHJcbiAgbGV0IGNmZzogTHVtYUNvbmZpZyA9IGxvYWRDb25maWcoKVxyXG4gIGxldCBzdGF0ZTogT25lQm90U3RhdGUgPSAnc3RvcHBlZCdcclxuICBsZXQgc3RhdGVEZXRhaWwgPSAnJ1xyXG4gIGxldCBsb2dpbjogTG9naW5JbmZvIHwgbnVsbCA9IG51bGxcclxuICAvKiogXHU0RTNCXHU0RUJBXHU1RTBDXHU2NzFCXHU4RkRFXHU3NzQwXHVGRjA4XHU0RkREXHU1QjU4XHU5MTREXHU3RjZFXHU1NDBFXHU2MzZFXHU2QjY0XHU1MUIzXHU1QjlBXHU4OTgxXHU0RTBEXHU4OTgxXHU5MUNEXHU4RkRFXHVGRjA5XHVGRjFCXHU3MEI5XHUzMDBDXHU2NUFEXHU1RjAwXHUzMDBEXHU0RjFBXHU3RjZFIGZhbHNlXHUzMDAyICovXHJcbiAgbGV0IHdhbnRlZCA9IGZhbHNlXHJcbiAgLyoqIFx1NEUwQVx1NkIyMVx1NjgzOFx1NUJGOVx1NTNEMVx1NzNCMFx1OEZERVx1NEUwQVx1NEU4Nlx1NTIyQlx1NzY4NFx1NTNGN1x1RkYxQVx1OEJCMFx1NEY0Rlx1NUI4M1x1RkYwQ1x1NTIyQlx1OEJBOVx1OTc2Mlx1Njc3Rlx1NEUwMFx1NzZGNFx1NjYzRVx1NzkzQVx1MzAwQ1x1OEZERVx1NjNBNVx1NEUyRFx1MzAwRFx1NzY4NFx1NkEyMVx1N0NDQVx1NjNEMFx1NzkzQVx1MzAwMiAqL1xyXG4gIGxldCB3cm9uZ0FjY291bnQgPSAnJ1xyXG4gIC8qKiBcdTdGMTNcdTVCNThcdTRFMEFcdTRFMDBcdTZCMjFcdTYzQTJcdTZENEJcdTUyMzBcdTc2ODRcdTMwMENTbm93THVtYSBcdTU3MjhcdThGRDBcdTg4NENcdTMwMERcdUZGMDhcdTk3NjJcdTY3N0ZcdTcyQjZcdTYwMDFcdTY2MkZcdTU0MENcdTZCNjVcdTYyRkNcdTc2ODRcdUZGMENcdTYzQTJcdTZENEJcdTU3MjhcdTU0MEVcdTUzRjBcdTUyMzdcdTY1QjBcdUZGMDlcdTMwMDIgKi9cclxuICBsZXQgc25vd2x1bWFSdW5uaW5nID0gZmFsc2VcclxuICAvKiogXHU2QjYzXHU1NzI4XHU2M0EyXHU2RDRCXHU0RTJEXHVGRjFBXHU1NDBDXHU2NUY2XHU2NzY1XHU1MUUwXHU0RTJBIC9zdGF0dXMgXHU1M0VBXHU2M0EyXHU0RTAwXHU2QjIxXHUzMDAyICovXHJcbiAgbGV0IHByb2JpbmdTbm93THVtYSA9IGZhbHNlXHJcbiAgLyoqIFx1N0YxM1x1NUI1OFx1MzAwQ1x1NjNEMlx1NEVGNlx1ODBGRFx1NEUwRFx1ODBGRFx1NzY3Qlx1NUY1NSBTbm93THVtYSBcdTYzQTdcdTUyMzZcdTUzRjBcdTMwMERcdTMwMDIgKi9cclxuICBsZXQgd2VidWlMb2dpbiA9IHsgb2s6IGZhbHNlLCBtZXNzYWdlOiAnJywgY29kZTogJycgfVxyXG4gIC8qKiBcdTRFMEFcdTZCMjFcdTY4QzBcdTY3RTVcdTYzQTdcdTUyMzZcdTUzRjBcdTc2N0JcdTVGNTVcdTc2ODRcdTY1RjZcdTk1RjRcdUZGMDhcdTZCRUJcdTc5RDJcdUZGMDlcdTMwMDIgKi9cclxuICBsZXQgd2VidWlDaGVja2VkQXQgPSAwXHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NzY3Qlx1OEJCMFx1NUY1M1x1NTI0RFx1OTE0RFx1N0Y2RVx1OTFDQ1x1NzY4NFx1NjI0MFx1NjcwOVx1NjU0Rlx1NjExRlx1NTAzQ1x1RkYwOHRva2VuIC8gXHU2M0E3XHU1MjM2XHU1M0YwXHU1QkM2XHU3ODAxXHVGRjA5XHVGRjBDXHU0RkREXHU4QkMxXHU2NUU1XHU1RkQ3XHU5MUNDXHU1MUZBXHU3M0IwXHU1QzMxXHU4OEFCXHU2MkI5XHU2Mzg5XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gc3luY1NlY3JldHMoKTogdm9pZCB7XHJcbiAgICByZWdpc3RlclNlY3JldChjZmcuZ2F0ZXdheS5odHRwVG9rZW4pXHJcbiAgICByZWdpc3RlclNlY3JldChjZmcuZ2F0ZXdheS53c1Rva2VuKVxyXG4gICAgcmVnaXN0ZXJTZWNyZXQoY2ZnLnNub3dsdW1hLndlYnVpUGFzc3dvcmQpXHJcbiAgfVxyXG5cclxuICBzeW5jU2VjcmV0cygpXHJcblxyXG4gIC8qKlxyXG4gICAqIFx1OEJGQiBTbm93THVtYSBcdTkxNERcdTdGNkVcdTYyRkYgT25lQm90IFx1NTczMFx1NTc0MFx1RkYxQlx1NkNBMVx1NTg2Qlx1NzZFRVx1NUY1NVx1NUMzMVx1OEZENFx1NTZERVx1N0E3QVx1N0VEM1x1Njc5Q1x1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjhDMFx1NkQ0Qlx1N0VEM1x1Njc5Q1x1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIGF1dG9FbmRwb2ludCgpOiBEZXRlY3RlZEVuZHBvaW50IHtcclxuICAgIGlmICghY2ZnLnNub3dsdW1hLmRpcikgcmV0dXJuIHsgaHR0cFVybDogJycsIHdzVXJsOiAnJywgaHR0cFRva2VuOiAnJywgd3NUb2tlbjogJycsIGZvdW5kOiBmYWxzZSB9XHJcbiAgICByZXR1cm4gcmVhZE9uZUJvdEVuZHBvaW50KGNmZy5zbm93bHVtYS5kaXIsIGNmZy5ib3RRUSlcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1N0I5N1x1NTFGQVx1NUI5RVx1OTY0NVx1ODk4MVx1OEZERVx1NzY4NFx1NTczMFx1NTc0MFx1RkYxQVx1NjI0Qlx1NTJBOFx1NTg2Qlx1NzY4NFx1NUI1N1x1NkJCNVx1NEYxOFx1NTE0OFx1RkYwQ1x1N0E3QVx1Nzc0MFx1NzY4NFx1NEVDRSBTbm93THVtYSBcdTkxNERcdTdGNkVcdTkxQ0NcdTg4NjVcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTU3MzBcdTU3NDBcdTRFMEVcdTY3NjVcdTZFOTBcdTRGRTFcdTYwNkZcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiByZXNvbHZlRW5kcG9pbnQoKTogUmVzb2x2ZWRFbmRwb2ludCB7XHJcbiAgICBjb25zdCBhdXRvID0gYXV0b0VuZHBvaW50KClcclxuICAgIGNvbnN0IGdhdGV3YXkgPSBjZmcuZ2F0ZXdheVxyXG4gICAgLyoqXHJcbiAgICAgKiBcdTYyNEJcdTUyQThcdTUwM0NcdTRGMThcdTUxNDhcdTMwMDJcclxuICAgICAqIEBwYXJhbSBtYW51YWwgXHU5NzYyXHU2NzdGXHU5MUNDXHU1ODZCXHU3Njg0XHU1MDNDXHUzMDAyXHJcbiAgICAgKiBAcGFyYW0gZGV0ZWN0ZWQgU25vd0x1bWEgXHU5MUNDXHU4QkZCXHU1MjMwXHU3Njg0XHU1MDNDXHUzMDAyXHJcbiAgICAgKiBAcmV0dXJucyBcdTY3MDBcdTdFQzhcdTRGN0ZcdTc1MjhcdTc2ODRcdTUwM0NcdTMwMDJcclxuICAgICAqL1xyXG4gICAgY29uc3QgcGljayA9IChtYW51YWw6IHN0cmluZywgZGV0ZWN0ZWQ6IHN0cmluZyk6IHN0cmluZyA9PiBtYW51YWwgfHwgZGV0ZWN0ZWRcclxuICAgIGNvbnN0IGVuZHBvaW50OiBPbmVCb3RFbmRwb2ludCA9IHtcclxuICAgICAgaHR0cFVybDogcGljayhnYXRld2F5Lmh0dHBVcmwsIGF1dG8uaHR0cFVybCksXHJcbiAgICAgIHdzVXJsOiBwaWNrKGdhdGV3YXkud3NVcmwsIGF1dG8ud3NVcmwpLFxyXG4gICAgICBodHRwVG9rZW46IHBpY2soZ2F0ZXdheS5odHRwVG9rZW4sIGF1dG8uaHR0cFRva2VuKSxcclxuICAgICAgd3NUb2tlbjogcGljayhnYXRld2F5LndzVG9rZW4sIGF1dG8ud3NUb2tlbiksXHJcbiAgICB9XHJcbiAgICByZWdpc3RlclNlY3JldChlbmRwb2ludC5odHRwVG9rZW4pXHJcbiAgICByZWdpc3RlclNlY3JldChlbmRwb2ludC53c1Rva2VuKVxyXG4gICAgcmV0dXJuIHsgZW5kcG9pbnQsIGF1dG8sIG1hbnVhbDogQm9vbGVhbihnYXRld2F5Lmh0dHBVcmwgfHwgZ2F0ZXdheS53c1VybCkgfVxyXG4gIH1cclxuXHJcbiAgY29uc3Qgc25vd2x1bWE6IFNub3dMdW1hTWFuYWdlciA9IGNyZWF0ZVNub3dMdW1hTWFuYWdlcih7XHJcbiAgICBkaXI6ICgpID0+IGNmZy5zbm93bHVtYS5kaXIsXHJcbiAgICBwb3J0OiAoKSA9PiBjZmcuc25vd2x1bWEud2VidWlQb3J0LFxyXG4gICAgcGFzc3dvcmQ6ICgpID0+IGNmZy5zbm93bHVtYS53ZWJ1aVBhc3N3b3JkLFxyXG4gICAgYm90UVE6ICgpID0+IGNmZy5ib3RRUSxcclxuICAgIGVuZHBvaW50OiAoKSA9PiByZXNvbHZlRW5kcG9pbnQoKS5lbmRwb2ludCxcclxuICAgIC8vIFx1NjNBN1x1NTIzNlx1NTNGMFx1NUJDNlx1NzgwMVx1NzUzMVx1NjNEMlx1NEVGNlx1ODFFQVx1NTJBOFx1NzUxRlx1NjIxMFx1NUU3Nlx1NEZERFx1NUI1OFx1RkYwQ1x1NEUzQlx1NEVCQVx1NEUwRFx1NzUyOFx1N0JBMVxyXG4gICAgc2F2ZVBhc3N3b3JkOiAocHc6IHN0cmluZywgYXV0bzogYm9vbGVhbik6IHZvaWQgPT4ge1xyXG4gICAgICBjZmcgPSBzYXZlQ29uZmlnKHsgLi4uY2ZnLCBzbm93bHVtYTogeyAuLi5jZmcuc25vd2x1bWEsIHdlYnVpUGFzc3dvcmQ6IHB3LCBwYXNzd29yZEF1dG86IGF1dG8gfSB9KVxyXG4gICAgICBzeW5jU2VjcmV0cygpXHJcbiAgICB9LFxyXG4gICAgbG9nOiBsb2dnZXIuY2hpbGQoJ3Nub3dsdW1hJyksXHJcbiAgfSlcclxuXHJcbiAgLyoqXHJcbiAgICogXHU1NDBFXHU1M0YwXHU1MjM3XHU2NUIwXHUzMDBDU25vd0x1bWEgXHU1NzI4XHU4RkQwXHU4ODRDXHUzMDBEXHU3Njg0XHU3RjEzXHU1QjU4XHVGRjA4L3N0YXR1cyBcdTZCQ0YgMiBcdTc5RDJcdTRGMUFcdThDMDNcdTRFMDBcdTZCMjFcdUZGMENcdThGRDlcdTkxQ0NcdTRFMERcdTk2M0JcdTU4NUVcdTVCODNcdUZGMDlcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTUyMzdcdTY1QjBcdTU0MEVcdTc2ODRcdTdFRDNcdTY3OUNcdTMwMDJcclxuICAgKi9cclxuICBhc3luYyBmdW5jdGlvbiByZWZyZXNoU25vd0x1bWFSdW5uaW5nKCk6IFByb21pc2U8Ym9vbGVhbj4ge1xyXG4gICAgaWYgKHByb2JpbmdTbm93THVtYSkgcmV0dXJuIHNub3dsdW1hUnVubmluZ1xyXG4gICAgcHJvYmluZ1Nub3dMdW1hID0gdHJ1ZVxyXG4gICAgdHJ5IHtcclxuICAgICAgc25vd2x1bWFSdW5uaW5nID0gYXdhaXQgc25vd2x1bWEucnVubmluZygpXHJcbiAgICB9IGNhdGNoIHtcclxuICAgICAgc25vd2x1bWFSdW5uaW5nID0gZmFsc2VcclxuICAgIH0gZmluYWxseSB7XHJcbiAgICAgIHByb2JpbmdTbm93THVtYSA9IGZhbHNlXHJcbiAgICB9XHJcbiAgICByZXR1cm4gc25vd2x1bWFSdW5uaW5nXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTU0MEVcdTUzRjBcdTUyMzdcdTY1QjBcdTMwMENcdTYzRDJcdTRFRjZcdTgwRkRcdTRFMERcdTgwRkRcdTc2N0JcdTVGNTVcdTYzQTdcdTUyMzZcdTUzRjBcdTMwMERcdTc2ODRcdTdGMTNcdTVCNThcdUZGMDg4IFx1NzlEMlx1NTE4NVx1NTNFQVx1NjdFNVx1NEUwMFx1NkIyMVx1RkYxQlx1NkNBMVx1OEZEMFx1ODg0Q1x1NjVGNlx1NEUwRFx1NTNCQlx1NjI1M1x1NjNBNVx1NTNFM1x1RkYwOVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIHJlZnJlc2hXZWJ1aUxvZ2luKCk6IFByb21pc2U8dm9pZD4ge1xyXG4gICAgaWYgKERhdGUubm93KCkgLSB3ZWJ1aUNoZWNrZWRBdCA8IDhfMDAwKSByZXR1cm5cclxuICAgIHdlYnVpQ2hlY2tlZEF0ID0gRGF0ZS5ub3coKVxyXG4gICAgaWYgKCFzbm93bHVtYVJ1bm5pbmcpIHtcclxuICAgICAgd2VidWlMb2dpbiA9IHsgb2s6IGZhbHNlLCBtZXNzYWdlOiAnU25vd0x1bWEgXHU4RkQ4XHU2Q0ExXHU1NzI4XHU4RkQwXHU4ODRDJywgY29kZTogJ29mZmxpbmUnIH1cclxuICAgICAgcmV0dXJuXHJcbiAgICB9XHJcbiAgICB3ZWJ1aUxvZ2luID0gYXdhaXQgc25vd2x1bWEuY2FuTG9naW4oKVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU4RkRFXHU0RTBEXHU0RTBBXHU2NUY2XHU3RUQ5XHU0RTAwXHU1M0U1XHU0RUJBXHU4QkREXHVGRjBDXHU4QkY0XHU2NjBFXHU1MzYxXHU1NzI4XHU1NEVBXHU0RTAwXHU2QjY1XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU4QkY0XHU2NjBFXHU2NTg3XHU2NzJDXHVGRjFCXHU0RTAwXHU1MjA3XHU2QjYzXHU1RTM4XHU2NUY2XHU2NjJGXHU3QTdBXHU0RTMyXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gcHJvYmxlbSgpOiBzdHJpbmcge1xyXG4gICAgY29uc3QgeyBlbmRwb2ludCwgYXV0byB9ID0gcmVzb2x2ZUVuZHBvaW50KClcclxuICAgIGlmIChsb2dpbj8ubWlzbWF0Y2gpIHtcclxuICAgICAgcmV0dXJuIGBcdThGREVcdTRFMEFcdTc2ODRcdTY2MkYgJHtsb2dpbi51aW59XHVGRjBDXHU0RTBEXHU2NjJGXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3ICR7Y2ZnLmJvdFFRfVx1RkYxQVx1OEJBOVx1N0Y1MVx1NTE3M1x1NzY3Qlx1NUY1NVx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN2BcclxuICAgIH1cclxuICAgIGlmICh3cm9uZ0FjY291bnQpIHtcclxuICAgICAgcmV0dXJuIGBcdTRFMEFcdTRFMDBcdTZCMjFcdThGREVcdTRFMEFcdTc2ODRcdTY2MkYgJHt3cm9uZ0FjY291bnR9XHVGRjBDXHU0RTBEXHU2NjJGXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3ICR7Y2ZnLmJvdFFRfVx1RkYxQVx1NzBCOVx1MzAwQ1x1NjNBNVx1NTE2NVx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1MzAwRFx1NTNFQVx1NjI4QVx1OEZEOVx1NEUyQVx1NTNGN1x1NkNFOFx1NTE2NSBTbm93THVtYWBcclxuICAgIH1cclxuICAgIGlmICghY2ZnLmJvdFFRKSByZXR1cm4gJ1x1OEZEOFx1NkNBMVx1NTg2Qlx1NjczQVx1NTY2OFx1NEVCQSBRUSBcdTUzRjcnXHJcbiAgICBjb25zdCBpbnN0OiBJbnN0YWxsSW5mbyA9IGRldGVjdEluc3RhbGwoY2ZnLnNub3dsdW1hLmRpcilcclxuICAgIGlmICghZW5kcG9pbnQud3NVcmwpIHtcclxuICAgICAgaWYgKCFpbnN0Lmluc3RhbGxlZCkgcmV0dXJuIGBcdThGRDhcdTZDQTFcdThGREVcdTRFMEFcdUZGMUEke2luc3QucmVhc29ufWBcclxuICAgICAgaWYgKCFhdXRvLmZvdW5kKSByZXR1cm4gYFNub3dMdW1hIFx1OTFDQ1x1NkNBMVx1NjI3RVx1NTIzMFx1NjczQVx1NTY2OFx1NEVCQVx1NTNGNyAke2NmZy5ib3RRUX0gXHU3Njg0IE9uZUJvdCBcdTdBRUZcdTUzRTNcdUZGMUFcdTc4NkVcdThCQTRcdThGRDlcdTRFMkFcdTUzRjdcdTVERjJcdTc2N0JcdTVGNTVcdTVFNzZcdTU3MjggU25vd0x1bWEgXHU5MUNDXHU2M0E1XHU1MTY1YFxyXG4gICAgICByZXR1cm4gJ1x1OEZEOFx1NkNBMVx1NTg2QiBPbmVCb3QgXHU3Njg0IFdTIFx1NTczMFx1NTc0MCdcclxuICAgIH1cclxuICAgIGlmIChzdGF0ZSA9PT0gJ3VuY29uZmlndXJlZCcpIHJldHVybiAnXHU2Q0ExXHU2NzA5IFdTIFx1NTczMFx1NTc0MFx1RkYwQ1x1NjUzNlx1NEUwRFx1NTIzMFx1NkQ4OFx1NjA2RidcclxuICAgIHJldHVybiBgXHU4RkRFICR7ZW5kcG9pbnQud3NVcmx9IFx1NkNBMVx1OEZERVx1NEUwQVx1RkYxQVx1Nzg2RVx1OEJBNCBTbm93THVtYSBcdTU3MjhcdThGRDBcdTg4NENcdTMwMDFcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTVERjJcdTc2N0JcdTVGNTVgXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdThGREVcdTRFMEFcdTRFNEJcdTU0MEVcdTY4MzhcdTVCRjlcdTc2N0JcdTVGNTVcdTc2ODRcdTUyMzBcdTVFOTVcdTY2MkZcdTRFMERcdTY2MkZcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTMwMDJcclxuICAgKiBcdTUzRjdcdTRFMERcdTVCRjlcdUZGMUFcdTY0QTRcdTk1MDBcdThGRDlcdTZCMjFcdTZDRThcdTUxNjVcdUZGMDhcdTU5ODJcdTY3OUNcdTY2MkZcdTMwMENcdThCQTRcdTRFMERcdTUxRkFcdTUzRjdcdTMwMERcdTYyNERcdTZDRThcdTUxNjVcdTc2ODRcdUZGMDlcdUZGMENcdTRFNUZcdTRFMERcdTdFRTdcdTdFRURcdTc1MjhcdThGRDlcdTY3NjFcdThGREVcdTYzQTVcdTIwMTRcdTIwMTRcclxuICAgKiBcdTVCODFcdTUzRUZcdTRFMERcdTRFMEFcdTdFQkZcdUZGMENcdTRFNUZcdTRFMERcdTgwRkRcdThCQTlcdTRFM0JcdTRFQkFcdTc2ODRcdTUzRjdcdTY2RkZcdTY3M0FcdTU2NjhcdTRFQkFcdThCRjRcdThCRERcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY1RTBcdUZGMDhcdTdFRDNcdTY3OUNcdTUxOTlcdThGREIgbG9naW5cdUZGMDlcdTMwMDJcclxuICAgKi9cclxuICBhc3luYyBmdW5jdGlvbiBjaGVja0xvZ2luKCk6IFByb21pc2U8dm9pZD4ge1xyXG4gICAgdHJ5IHtcclxuICAgICAgY29uc3QgaW5mbyA9IGF3YWl0IG9uZWJvdC5jYWxsPE9uZUJvdExvZ2luSW5mbz4oJ2dldF9sb2dpbl9pbmZvJywge30sIHsgdGltZW91dE1zOiAxMDAwMCwgcmV0cmllczogMSB9KVxyXG4gICAgICBpZiAoc3RhdGUgIT09ICdjb25uZWN0ZWQnKSByZXR1cm5cclxuICAgICAgY29uc3QgdWluID0gU3RyaW5nKGluZm8/LnVzZXJfaWQgPz8gJycpXHJcbiAgICAgIGNvbnN0IG5pY2tuYW1lID0gdHlwZW9mIGluZm8/Lm5pY2tuYW1lID09PSAnc3RyaW5nJyA/IGluZm8ubmlja25hbWUgOiAnJ1xyXG4gICAgICBpZiAoIXVpbikge1xyXG4gICAgICAgIGxvZ2luID0gbnVsbFxyXG4gICAgICAgIG9uZWJvdExvZy53YXJuKCdcdTdGNTFcdTUxNzNcdThGREVcdTRFMEFcdTRFODZcdUZGMENcdTRGNDZcdTYyRkZcdTRFMERcdTUyMzBcdTc2N0JcdTVGNTVcdTc2ODQgUVEgXHU1M0Y3JylcclxuICAgICAgICByZXR1cm5cclxuICAgICAgfVxyXG4gICAgICBjb25zdCBtaXNtYXRjaCA9IEJvb2xlYW4oY2ZnLmJvdFFRKSAmJiB1aW4gIT09IGNmZy5ib3RRUVxyXG4gICAgICBsb2dpbiA9IHsgdWluLCBuaWNrbmFtZSwgbWlzbWF0Y2ggfVxyXG4gICAgICBpZiAoIW1pc21hdGNoKSB7XHJcbiAgICAgICAgb25lYm90TG9nLmluZm8oYFx1N0Y1MVx1NTE3M1x1NzY3Qlx1NUY1NVx1NzY4NFx1NTNGN1x1RkYxQSR7dWlufSR7bmlja25hbWUgPyBgXHVGRjA4JHtuaWNrbmFtZX1cdUZGMDlgIDogJyd9YClcclxuICAgICAgICB3cm9uZ0FjY291bnQgPSAnJ1xyXG4gICAgICAgIGF3YWl0IHNub3dsdW1hLmNvbmZpcm1Mb2dpbih1aW4pXHJcbiAgICAgICAgcmV0dXJuXHJcbiAgICAgIH1cclxuICAgICAgb25lYm90TG9nLndhcm4oYFx1OEZERVx1NEUwQVx1NzY4NFx1NjYyRiAke3Vpbn0ke25pY2tuYW1lID8gYFx1RkYwOCR7bmlja25hbWV9XHVGRjA5YCA6ICcnfVx1RkYwQ1x1NEUwRFx1NjYyRlx1NjczQVx1NTY2OFx1NEVCQVx1NTNGNyAke2NmZy5ib3RRUX1gKVxyXG4gICAgICB3cm9uZ0FjY291bnQgPSB1aW5cclxuICAgICAgYXdhaXQgc25vd2x1bWEuY29uZmlybUxvZ2luKHVpbilcclxuICAgICAgd2FudGVkID0gZmFsc2VcclxuICAgICAgb25lYm90LnN0b3AoKVxyXG4gICAgfSBjYXRjaCAoZXJyb3IpIHtcclxuICAgICAgb25lYm90TG9nLndhcm4oJ1x1NjgzOFx1NUJGOVx1NzY3Qlx1NUY1NVx1NzY4NCBRUSBcdTUzRjdcdTU5MzFcdThEMjVcdUZGMUEnLCAoZXJyb3IgYXMgRXJyb3IpLm1lc3NhZ2UpXHJcbiAgICB9XHJcbiAgfVxyXG5cclxuICBjb25zdCBvbmVib3Q6IE9uZUJvdENsaWVudCA9IGNyZWF0ZU9uZUJvdENsaWVudCh7XHJcbiAgICBlbmRwb2ludDogKCkgPT4gcmVzb2x2ZUVuZHBvaW50KCkuZW5kcG9pbnQsXHJcbiAgICBsb2c6IG9uZWJvdExvZyxcclxuICAgIG9uU3RhdGU6IChuZXh0OiBPbmVCb3RTdGF0ZSwgZGV0YWlsPzogc3RyaW5nKTogdm9pZCA9PiB7XHJcbiAgICAgIHN0YXRlID0gbmV4dFxyXG4gICAgICBzdGF0ZURldGFpbCA9IGRldGFpbCB8fCAnJ1xyXG4gICAgICBpZiAobmV4dCAhPT0gJ2Nvbm5lY3RlZCcpIGxvZ2luID0gbnVsbFxyXG4gICAgICBlbHNlIHZvaWQgY2hlY2tMb2dpbigpXHJcbiAgICAgIGxvZy5pbmZvKGBRUSBcdTdGNTFcdTUxNzNcdUZGMUEke25leHR9JHtkZXRhaWwgPyBgXHVGRjA4JHtkZXRhaWx9XHVGRjA5YCA6ICcnfWApXHJcbiAgICB9LFxyXG4gICAgb25FdmVudDogKGV2ZW50KTogdm9pZCA9PiB7XHJcbiAgICAgIC8vIFx1OEZEOVx1OEY2RVx1NTNFQVx1NjI4QVx1NEU4Qlx1NEVGNlx1OEJCMFx1NTIzMFx1OEMwM1x1OEJENVx1NjVFNVx1NUZEN1x1RkYwQ1x1OEJDMVx1NjYwRSBXUyBcdTc3MUZcdTc2ODRcdTY1MzZcdTUyMzBcdTRFODZcdTRFMUNcdTg5N0ZcdUZGMUJcdTgwNEFcdTU5MjlcdTRFMkRcdTY3QTJcdTYzQTVcdTUxNjVcdTU0MEVcdTY1MzlcdTU1ODIgaHViXHUzMDAyXHJcbiAgICAgIG9uZWJvdExvZy5kZWJ1ZyhkZXNjcmliZUV2ZW50KGV2ZW50KSlcclxuICAgIH0sXHJcbiAgfSlcclxuXHJcbiAgLyoqXHJcbiAgICogXHU2MkZDXHU0RTAwXHU0RUZEXHU5NzYyXHU2NzdGXHU4OTgxXHU3Njg0XHU1QjhDXHU2NTc0XHU3MkI2XHU2MDAxXHVGRjA4XHU5NzYyXHU2NzdGXHU2QkNGIDIgXHU3OUQyXHU4RjZFXHU4QkUyXHU0RTAwXHU2QjIxXHVGRjA5XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU3MkI2XHU2MDAxXHU1QkY5XHU4QzYxXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gc3RhdHVzKCk6IFBhbmVsU3RhdHVzIHtcclxuICAgIGNvbnN0IHsgZW5kcG9pbnQsIGF1dG8sIG1hbnVhbCB9ID0gcmVzb2x2ZUVuZHBvaW50KClcclxuICAgIGNvbnN0IGluc3QgPSBkZXRlY3RJbnN0YWxsKGNmZy5zbm93bHVtYS5kaXIpXHJcbiAgICAvLyBcdTk4N0FcdTVFMjZcdTU3MjhcdTU0MEVcdTUzRjBcdTYzQTJcdTRFMDBcdTZCMjFcdTMwMENTbm93THVtYSBcdTU3MjhcdTRFMERcdTU3MjhcdThERDFcdTMwMERcdTMwMENcdTYzQTdcdTUyMzZcdTUzRjBcdTc2N0JcdTRFMERcdTc2N0JcdTVGOTdcdTRFMEFcdTMwMERcdUZGMENcdTRFMEJcdTZCMjFcdThGNkVcdThCRTJcdTVDMzFcdTgwRkRcdTY2M0VcdTc5M0FcdTUxQzZcclxuICAgIHZvaWQgcmVmcmVzaFNub3dMdW1hUnVubmluZygpLnRoZW4oKCkgPT4gcmVmcmVzaFdlYnVpTG9naW4oKSlcclxuICAgIHJldHVybiB7XHJcbiAgICAgIG9rOiB0cnVlLFxyXG4gICAgICBzdGF0ZSxcclxuICAgICAgc3RhdGVEZXRhaWwsXHJcbiAgICAgIGJvdFFROiBjZmcuYm90UVEsXHJcbiAgICAgIGxvZ2luLFxyXG4gICAgICAvLyBcdThGREVcdTRFMEFcdTRFODZcdTMwMDFcdTUzRjdcdTRFNUZcdTVCRjlcdUZGMENcdTVDMzFcdTZDQTFcdTY3MDlcdTk1RUVcdTk4OThcdUZGMUJcdTU0MjZcdTUyMTlcdTdFRDlcdTRFMDBcdTUzRTVcdTRFQkFcdThCRERcclxuICAgICAgcHJvYmxlbTogc3RhdGUgPT09ICdjb25uZWN0ZWQnICYmIGxvZ2luICYmICFsb2dpbi5taXNtYXRjaCA/ICcnIDogcHJvYmxlbSgpLFxyXG4gICAgICBlbmRwb2ludDoge1xyXG4gICAgICAgIGh0dHBVcmw6IGVuZHBvaW50Lmh0dHBVcmwsXHJcbiAgICAgICAgd3NVcmw6IGVuZHBvaW50LndzVXJsLFxyXG4gICAgICAgIGh0dHBUb2tlblNldDogQm9vbGVhbihlbmRwb2ludC5odHRwVG9rZW4pLFxyXG4gICAgICAgIHdzVG9rZW5TZXQ6IEJvb2xlYW4oZW5kcG9pbnQud3NUb2tlbiksXHJcbiAgICAgICAgbWFudWFsLFxyXG4gICAgICB9LFxyXG4gICAgICBzbm93bHVtYToge1xyXG4gICAgICAgIGRpcjogY2ZnLnNub3dsdW1hLmRpcixcclxuICAgICAgICBpbnN0YWxsZWQ6IGluc3QuaW5zdGFsbGVkLFxyXG4gICAgICAgIHJlYXNvbjogaW5zdC5yZWFzb24sXHJcbiAgICAgICAgdmVyc2lvbjogaW5zdC52ZXJzaW9uLFxyXG4gICAgICAgIGVuZHBvaW50Rm91bmQ6IGF1dG8uZm91bmQsXHJcbiAgICAgICAgaHR0cFVybDogYXV0by5odHRwVXJsLFxyXG4gICAgICAgIHdzVXJsOiBhdXRvLndzVXJsLFxyXG4gICAgICAgIHJ1bm5pbmc6IHNub3dsdW1hUnVubmluZyxcclxuICAgICAgICBzdGFydGluZzogc25vd2x1bWEuaXNTdGFydGluZygpLFxyXG4gICAgICAgIGF1dG9TdGFydDogY2ZnLnNub3dsdW1hLmF1dG9TdGFydCxcclxuICAgICAgICBvd25zOiBzbm93bHVtYS5vd25zUHJvY2VzcyxcclxuICAgICAgICB3ZWJ1aToge1xyXG4gICAgICAgICAgdXJsOiBzbm93bHVtYS53ZWJ1aVVybCxcclxuICAgICAgICAgIGxvZ2dlZEluOiB3ZWJ1aUxvZ2luLm9rLFxyXG4gICAgICAgICAgbWVzc2FnZTogd2VidWlMb2dpbi5tZXNzYWdlLFxyXG4gICAgICAgICAgcGFzc3dvcmRBdXRvOiBjZmcuc25vd2x1bWEucGFzc3dvcmRBdXRvLFxyXG4gICAgICAgIH0sXHJcbiAgICAgICAgYXR0YWNoOiBzbm93bHVtYS5sYXN0QXR0YWNoLFxyXG4gICAgICB9LFxyXG4gICAgICBjb25maWdGaWxlOiBjb25maWdGaWxlKCksXHJcbiAgICAgIGRvd25sb2FkUGFnZTogRE9XTkxPQURfUEFHRSxcclxuICAgICAgbG9nczogbG9nZ2VyLnJlY2VudCg4MCksXHJcbiAgICB9XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTYzMDlcdTVGNTNcdTUyNERcdTkxNERcdTdGNkVcdTVDMURcdThCRDVcdThGREVcdTYzQTVcdUZGMDhcdTU3MzBcdTU3NDBcdTkwRkRcdTRFMERcdTVCNThcdTU3MjhcdTVDMzFcdTUzRUFcdThCQjBcdTRFMDBcdTY3NjFcdTY1RTVcdTVGRDdcdUZGMDlcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY2MkZcdTU0MjZcdTUzRDFcdThENzdcdThGREVcdTYzQTVcdUZGMENcdTRFRTVcdTUzQ0FcdTdFRDlcdTk3NjJcdTY3N0ZcdTc2ODRcdTRFMDBcdTUzRTVcdThCRERcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBjb25uZWN0KCk6IHsgb2s6IGJvb2xlYW47IG1lc3NhZ2U6IHN0cmluZyB9IHtcclxuICAgIGNvbnN0IHsgZW5kcG9pbnQgfSA9IHJlc29sdmVFbmRwb2ludCgpXHJcbiAgICBpZiAoIWVuZHBvaW50Lmh0dHBVcmwgJiYgIWVuZHBvaW50LndzVXJsKSB7XHJcbiAgICAgIGxvZy53YXJuKCdcdThGRDhcdTZDQTFcdTY3MDlcdTUzRUZcdTc1MjhcdTc2ODQgT25lQm90IFx1NTczMFx1NTc0MFx1RkYwQ1x1NTE0OFx1NTg2QiBTbm93THVtYSBcdTc2RUVcdTVGNTVcdTYyMTZcdTYyNEJcdTUyQThcdTU3MzBcdTU3NDAnKVxyXG4gICAgICByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6IHByb2JsZW0oKSB9XHJcbiAgICB9XHJcbiAgICB3YW50ZWQgPSB0cnVlXHJcbiAgICBvbmVib3QucmVzdGFydCgpXHJcbiAgICByZXR1cm4geyBvazogdHJ1ZSwgbWVzc2FnZTogJ1x1NkI2M1x1NTcyOFx1OEZERVx1NjNBNVx1MjAyNicgfVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU2NzA5XHU1NzMwXHU1NzQwXHU1QzMxXHU2M0E1XHU3NzQwXHU4RkRFXHVGRjA4XHU2Q0ExXHU2NzA5XHU1QzMxXHU3QjQ5XHU0RTNCXHU0RUJBXHU1NzI4XHU5NzYyXHU2NzdGXHU5MUNDXHU1ODZCXHVGRjA5XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gY29ubmVjdElmUG9zc2libGUoKTogdm9pZCB7XHJcbiAgICBjb25zdCB7IGVuZHBvaW50IH0gPSByZXNvbHZlRW5kcG9pbnQoKVxyXG4gICAgaWYgKGVuZHBvaW50Lmh0dHBVcmwgfHwgZW5kcG9pbnQud3NVcmwpIHtcclxuICAgICAgd2FudGVkID0gdHJ1ZVxyXG4gICAgICBvbmVib3Quc3RhcnQoKVxyXG4gICAgICByZXR1cm5cclxuICAgIH1cclxuICAgIGxvZy5pbmZvKCdcdThGRDhcdTZDQTFcdTY3MDkgT25lQm90IFx1NTczMFx1NTc0MFx1RkYwQ1x1N0I0OVx1NUY4NVx1NTcyOFx1OTc2Mlx1Njc3Rlx1OTFDQ1x1OTE0RFx1N0Y2RScpXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTYzRDJcdTRFRjZcdTg4QzVcdThGN0RcdTY1RjZcdTU5ODJcdTY3OUNcdTUyRkVcdTRFODZcdTMwMENcdTgxRUFcdTUyQThcdTU0MkZcdTUyQThcdTMwMERcdUZGMUFcdTUxNDhcdTYyQzlcdThENzcgU25vd0x1bWFcdUZGMENcdTUxOERcdThGREVcdTdGNTFcdTUxNzNcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICAgKi9cclxuICBhc3luYyBmdW5jdGlvbiBhdXRvU3RhcnRTbm93THVtYSgpOiBQcm9taXNlPHZvaWQ+IHtcclxuICAgIGNvbnN0IGluc3QgPSBkZXRlY3RJbnN0YWxsKGNmZy5zbm93bHVtYS5kaXIpXHJcbiAgICBpZiAoIWluc3QuaW5zdGFsbGVkKSB7XHJcbiAgICAgIGxvZy5pbmZvKGBcdTZDQTFcdTgxRUFcdTUyQThcdTU0MkZcdTUyQTggU25vd0x1bWFcdUZGMUEke2luc3QucmVhc29ufWApXHJcbiAgICAgIHJldHVyblxyXG4gICAgfVxyXG4gICAgaWYgKGF3YWl0IHNub3dsdW1hLnJ1bm5pbmcoKSkge1xyXG4gICAgICBzbm93bHVtYVJ1bm5pbmcgPSB0cnVlXHJcbiAgICAgIGxvZy5pbmZvKCdTbm93THVtYSBcdTVERjJcdTdFQ0ZcdTU3MjhcdThGRDBcdTg4NENcdUZGMENcdTc2RjRcdTYzQTVcdThGREVcdTdGNTFcdTUxNzMnKVxyXG4gICAgICByZXR1cm5cclxuICAgIH1cclxuICAgIGNvbnN0IHJlc3VsdCA9IGF3YWl0IHNub3dsdW1hLnN0YXJ0KClcclxuICAgIHNub3dsdW1hUnVubmluZyA9IHJlc3VsdC5va1xyXG4gICAgbG9nLmluZm8oYFx1ODFFQVx1NTJBOFx1NTQyRlx1NTJBOCBTbm93THVtYVx1RkYxQSR7cmVzdWx0Lm1lc3NhZ2V9YClcclxuICAgIGlmIChyZXN1bHQub2spIGNvbm5lY3RJZlBvc3NpYmxlKClcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1OTc2Mlx1Njc3Rlx1NzBCOVx1MzAwQ1x1NTQyRlx1NTJBOCBTbm93THVtYVx1MzAwRFx1RkYxQVx1NjJDOVx1OEQ3N1x1OEZEQlx1N0EwQlx1RkYwQ1x1OEQ3N1x1Njc2NVx1NTQwRVx1OTg3QVx1NjI0Qlx1OEZERVx1N0Y1MVx1NTE3M1x1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NTQyRlx1NTJBOFx1N0VEM1x1Njc5Q1x1NEUwRVx1NEUwMFx1NTNFNVx1OEJERFx1OEJGNFx1NjYwRVx1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIHNub3dsdW1hU3RhcnQoKTogUHJvbWlzZTx7IG9rOiBib29sZWFuOyBtZXNzYWdlOiBzdHJpbmcgfT4ge1xyXG4gICAgY29uc3QgcmVzdWx0ID0gYXdhaXQgc25vd2x1bWEuc3RhcnQoKVxyXG4gICAgc25vd2x1bWFSdW5uaW5nID0gcmVzdWx0Lm9rIHx8IChhd2FpdCBzbm93bHVtYS5ydW5uaW5nKCkpXHJcbiAgICBpZiAocmVzdWx0Lm9rKSBjb25uZWN0SWZQb3NzaWJsZSgpXHJcbiAgICByZXR1cm4gcmVzdWx0XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTk3NjJcdTY3N0ZcdTcwQjlcdTMwMENcdTYzQTVcdTUxNjVcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTMwMERcdUZGMUFcdTUzRUFcdTdFRDlcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTZDRThcdTUxNjVcdUZGMENcdTcxMzZcdTU0MEVcdTdBQ0JcdTUyM0JcdTkxQ0RcdThGREVcdTdGNTFcdTUxNzNcdUZGMDhcdTdBRUZcdTUzRTNcdThGRDlcdTY1RjZcdTYyNERcdTUzRUZcdTgwRkRcdThENzdcdTY3NjVcdUZGMDlcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTYzQTVcdTUxNjVcdTdFRDNcdTY3OUNcdTRFMEVcdTRFMDBcdTUzRTVcdThCRERcdThCRjRcdTY2MEVcdTMwMDJcclxuICAgKi9cclxuICBhc3luYyBmdW5jdGlvbiBzbm93bHVtYUF0dGFjaCgpOiBQcm9taXNlPHsgb2s6IGJvb2xlYW47IG1lc3NhZ2U6IHN0cmluZyB9PiB7XHJcbiAgICBjb25zdCByZXN1bHQgPSBhd2FpdCBzbm93bHVtYS5hdHRhY2hCb3QoKVxyXG4gICAgaWYgKHJlc3VsdC5vaykge1xyXG4gICAgICB3cm9uZ0FjY291bnQgPSAnJ1xyXG4gICAgICBzbm93bHVtYS5jbGVhclJlamVjdGVkKClcclxuICAgICAgY29ubmVjdCgpXHJcbiAgICB9XHJcbiAgICByZXR1cm4geyBvazogcmVzdWx0Lm9rLCBtZXNzYWdlOiByZXN1bHQubWVzc2FnZSB9XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdThCRkIgUVEgXHU4RkRCXHU3QTBCXHU1MjE3XHU4ODY4XHVGRjA4XHU5NzYyXHU2NzdGXHUzMDBDXHU3NzBCXHU3NzBCXHU2NzA5XHU1NEVBXHU0RTlCIFFRIFx1OEZEQlx1N0EwQlx1MzAwRFx1RkYwOVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1OEZEQlx1N0EwQlx1NTIxN1x1ODg2OFx1RkYxQlx1NjNBN1x1NTIzNlx1NTNGMFx1NzY3Qlx1NEUwRFx1NEUwQVx1NjVGNiBvaz1mYWxzZSArIFx1NTM5Rlx1NTZFMFx1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIHNub3dsdW1hUHJvY2Vzc2VzKCk6IFByb21pc2U8eyBvazogYm9vbGVhbjsgbWVzc2FnZT86IHN0cmluZzsgbGlzdDogU25vd0x1bWFQcm9jZXNzW10gfT4ge1xyXG4gICAgdHJ5IHtcclxuICAgICAgY29uc3QgbGlzdCA9IGF3YWl0IHNub3dsdW1hLnByb2Nlc3NlcygpXHJcbiAgICAgIHJldHVybiB7IG9rOiB0cnVlLCBsaXN0LCBtZXNzYWdlOiBsaXN0Lmxlbmd0aCA/ICcnIDogJ1Nub3dMdW1hIFx1OEZEOFx1NkNBMVx1NzcwQlx1NTIzMCBRUSBcdThGREJcdTdBMEJcdUZGMUFcdTUxNDhcdTYyOEFcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTkwQTNcdTRFMkEgUVEgXHU2MjUzXHU1RjAwJyB9XHJcbiAgICB9IGNhdGNoIChlcnJvcikge1xyXG4gICAgICByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6IChlcnJvciBhcyBFcnJvcikubWVzc2FnZSwgbGlzdDogW10gfVxyXG4gICAgfVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU5MUNEXHU3RjZFXHU2M0E3XHU1MjM2XHU1M0YwXHU1QkM2XHU3ODAxXHVGRjFBXHU1MDVDIFNub3dMdW1hIFx1MjE5MiBcdTUyMjBcdTY1RTdcdTUxRURcdTYzNkUgXHUyMTkyIFx1NzUyOFx1NjNEMlx1NEVGNlx1NzUxRlx1NjIxMFx1NzY4NFx1NjVCMFx1NUJDNlx1NzgwMVx1OTFDRFx1NTQyRlx1MzAwMlxyXG4gICAqIFx1NzUyOFx1NEU4RVx1MzAwQ1x1NEU0Qlx1NTI0RFx1NjI0Qlx1NTJBOFx1OEJCRVx1OEZDN1x1NUJDNlx1NzgwMVx1RkYwQ1x1NjNEMlx1NEVGNlx1NzY3Qlx1NEUwRFx1NEUwQVx1MzAwRFx1NzY4NFx1NjBDNVx1NTFCNVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1N0VEM1x1Njc5Q1x1NEUwRVx1NEUwMFx1NTNFNVx1OEJERFx1OEJGNFx1NjYwRVx1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIHNub3dsdW1hUmVzZXRQYXNzd29yZCgpOiBQcm9taXNlPHsgb2s6IGJvb2xlYW47IG1lc3NhZ2U6IHN0cmluZyB9PiB7XHJcbiAgICBjb25zdCByZXN1bHQgPSBhd2FpdCBzbm93bHVtYS5yZXNldFBhc3N3b3JkKClcclxuICAgIHNub3dsdW1hUnVubmluZyA9IHJlc3VsdC5vayB8fCAoYXdhaXQgc25vd2x1bWEucnVubmluZygpKVxyXG4gICAgd2VidWlDaGVja2VkQXQgPSAwXHJcbiAgICB3ZWJ1aUxvZ2luID0geyBvazogZmFsc2UsIG1lc3NhZ2U6ICcnLCBjb2RlOiAnJyB9XHJcbiAgICBpZiAocmVzdWx0Lm9rKSBjb25uZWN0SWZQb3NzaWJsZSgpXHJcbiAgICByZXR1cm4gcmVzdWx0XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTRFM0JcdTUyQThcdTY1QURcdTVGMDBcdTdGNTFcdTUxNzNcdTVFNzZcdTUwNUNcdTZCNjJcdTkxQ0RcdThGREVcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTdFRDlcdTk3NjJcdTY3N0ZcdTc2ODRcdTc4NkVcdThCQTRcdTRGRTFcdTYwNkZcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBkaXNjb25uZWN0KCk6IHsgb2s6IHRydWU7IG1lc3NhZ2U6IHN0cmluZyB9IHtcclxuICAgIHdhbnRlZCA9IGZhbHNlXHJcbiAgICBvbmVib3Quc3RvcCgpXHJcbiAgICBsb2cuaW5mbygnXHU1REYyXHU2MzA5XHU4OTgxXHU2QzQyXHU2NUFEXHU1RjAwIFFRIFx1N0Y1MVx1NTE3MycpXHJcbiAgICByZXR1cm4geyBvazogdHJ1ZSwgbWVzc2FnZTogJ1x1NURGMlx1NjVBRFx1NUYwMCcgfVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU1NDA4XHU1RTc2XHU1RTc2XHU0RkREXHU1QjU4XHU5NzYyXHU2NzdGXHU2M0QwXHU0RUE0XHU3Njg0XHU5MTREXHU3RjZFXHVGRjFCXHU1MTg1XHU1QkI5XHU2NzA5XHU1M0Q4XHU1MzE2XHU2NUY2XHU2MzA5XHU2NUIwXHU1NzMwXHU1NzQwXHU5MUNEXHU4RkRFXHU2MjE2XHU2NUFEXHU1RjAwXHUzMDAyXHJcbiAgICogQHBhcmFtIHBhdGNoIFx1OTc2Mlx1Njc3Rlx1NjNEMFx1NEVBNFx1NzY4NFx1ODg2NVx1NEUwMVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NEZERFx1NUI1OFx1NTQwRVx1NzY4NFx1OTE0RFx1N0Y2RVx1NEUwRVx1NjcwMFx1NjVCMFx1NzJCNlx1NjAwMVx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIHNhdmUocGF0Y2g6IHVua25vd24pOiB7IG9rOiB0cnVlOyBjb25maWc6IEx1bWFDb25maWc7IHN0YXR1czogUGFuZWxTdGF0dXMgfSB7XHJcbiAgICBjb25zdCBiZWZvcmUgPSBKU09OLnN0cmluZ2lmeShjZmcpXHJcbiAgICBjZmcgPSBzYXZlQ29uZmlnKG1lcmdlQ29uZmlnKGNmZywgcGF0Y2gpKVxyXG4gICAgc3luY1NlY3JldHMoKVxyXG4gICAgbG9nLmluZm8oJ1x1OTE0RFx1N0Y2RVx1NURGMlx1NEZERFx1NUI1OCcpXHJcbiAgICAvLyBcdTRGRERcdTVCNThcdThGREVcdTYzQTVcdThCQkVcdTdGNkVcdTdCNDlcdTRFOEVcdTMwMENcdTYwRjNcdThGREVcdTMwMERcdUZGMUFcdTY3MDlcdTU3MzBcdTU3NDBcdTVDMzFcdTYzMDlcdTY1QjBcdTkxNERcdTdGNkVcdTkxQ0RcdThGREVcdUZGMENcdTZDQTFcdTU3MzBcdTU3NDBcdTVDMzFcdTYyOEFcdTY1RTdcdThGREVcdTYzQTVcdTY1QURcdTYzODlcclxuICAgIGlmIChKU09OLnN0cmluZ2lmeShjZmcpICE9PSBiZWZvcmUpIHtcclxuICAgICAgY29uc3QgeyBlbmRwb2ludCB9ID0gcmVzb2x2ZUVuZHBvaW50KClcclxuICAgICAgaWYgKGVuZHBvaW50Lmh0dHBVcmwgfHwgZW5kcG9pbnQud3NVcmwpIGNvbm5lY3QoKVxyXG4gICAgICBlbHNlIGlmICh3YW50ZWQpIHtcclxuICAgICAgICB3YW50ZWQgPSBmYWxzZVxyXG4gICAgICAgIG9uZWJvdC5zdG9wKClcclxuICAgICAgfVxyXG4gICAgfVxyXG4gICAgcmV0dXJuIHsgb2s6IHRydWUsIGNvbmZpZzogY2ZnLCBzdGF0dXM6IHN0YXR1cygpIH1cclxuICB9XHJcblxyXG4gIHJldHVybiB7XHJcbiAgICAvKipcclxuICAgICAqIFx1NjNEMlx1NEVGNlx1ODhDNVx1OEY3RFx1NjVGNlx1OEMwM1x1NzUyOFx1RkYxQVx1NTJGRVx1NEU4Nlx1MzAwQ1x1ODFFQVx1NTJBOFx1NTQyRlx1NTJBOFx1MzAwRFx1NUMzMVx1NTE0OFx1NjI4QSBTbm93THVtYSBcdTYyQzlcdThENzdcdTY3NjVcdUZGMUJcclxuICAgICAqIFx1OTE0RFx1N0Y2RVx1OTFDQ1x1NURGMlx1NjcwOVx1NTczMFx1NTc0MFx1NUMzMVx1NjNBNVx1Nzc0MFx1OEZERVx1N0Y1MVx1NTE3M1x1RkYwQ1x1NkNBMVx1NjcwOVx1NTczMFx1NTc0MFx1NUMzMVx1N0I0OVx1NEUzQlx1NEVCQVx1NTg2Qlx1MzAwMlxyXG4gICAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICAgKi9cclxuICAgIHN0YXJ0KCk6IHZvaWQge1xyXG4gICAgICBpZiAoY2ZnLnNub3dsdW1hLmF1dG9TdGFydCkge1xyXG4gICAgICAgIHZvaWQgYXV0b1N0YXJ0U25vd0x1bWEoKS5jYXRjaCgoZXJyb3I6IHVua25vd24pID0+IHtcclxuICAgICAgICAgIGxvZy53YXJuKCdcdTgxRUFcdTUyQThcdTU0MkZcdTUyQTggU25vd0x1bWEgXHU1MUZBXHU5NTE5XHVGRjFBJywgKGVycm9yIGFzIEVycm9yKS5tZXNzYWdlKVxyXG4gICAgICAgIH0pXHJcbiAgICAgIH1cclxuICAgICAgY29ubmVjdElmUG9zc2libGUoKVxyXG4gICAgfSxcclxuICAgIHN0b3AoKTogdm9pZCB7XHJcbiAgICAgIG9uZWJvdC5zdG9wKClcclxuICAgICAgc25vd2x1bWEuZGlzcG9zZSgpXHJcbiAgICB9LFxyXG4gICAgc3RhdHVzLFxyXG4gICAgY29uZmlnKCk6IHsgb2s6IHRydWU7IGNvbmZpZzogTHVtYUNvbmZpZzsgY29uZmlnRmlsZTogc3RyaW5nIH0ge1xyXG4gICAgICByZXR1cm4geyBvazogdHJ1ZSwgY29uZmlnOiBjZmcsIGNvbmZpZ0ZpbGU6IGNvbmZpZ0ZpbGUoKSB9XHJcbiAgICB9LFxyXG4gICAgc2F2ZSxcclxuICAgIGNvbm5lY3QsXHJcbiAgICBkaXNjb25uZWN0LFxyXG4gICAgbG9ncyhsaW1pdCA9IDIwMCk6IHsgb2s6IHRydWU7IGxvZ3M6IExvZ0VudHJ5W10gfSB7XHJcbiAgICAgIHJldHVybiB7IG9rOiB0cnVlLCBsb2dzOiBsb2dnZXIucmVjZW50KGxpbWl0KSB9XHJcbiAgICB9LFxyXG4gICAgY2hlY2tEaXIoZGlyOiBzdHJpbmcpOiB7IG9rOiB0cnVlOyBpbnN0YWxsZWQ6IGJvb2xlYW47IHJlYXNvbjogc3RyaW5nOyB2ZXJzaW9uOiBzdHJpbmcgfSB7XHJcbiAgICAgIGNvbnN0IGluc3Q6IEluc3RhbGxJbmZvID0gZGV0ZWN0SW5zdGFsbCh0eXBlb2YgZGlyID09PSAnc3RyaW5nJyA/IGRpciA6ICcnKVxyXG4gICAgICByZXR1cm4geyBvazogdHJ1ZSwgaW5zdGFsbGVkOiBpbnN0Lmluc3RhbGxlZCwgcmVhc29uOiBpbnN0LnJlYXNvbiwgdmVyc2lvbjogaW5zdC52ZXJzaW9uIH1cclxuICAgIH0sXHJcbiAgICBzbm93bHVtYVN0YXJ0LFxyXG4gICAgc25vd2x1bWFBdHRhY2gsXHJcbiAgICBzbm93bHVtYVByb2Nlc3NlcyxcclxuICAgIHNub3dsdW1hUmVzZXRQYXNzd29yZCxcclxuICAgIHNub3dsdW1hUGFzc3dvcmQoKTogeyBvazogdHJ1ZTsgcGFzc3dvcmQ6IHN0cmluZzsgYXV0bzogYm9vbGVhbiB9IHtcclxuICAgICAgcmV0dXJuIHsgb2s6IHRydWUsIHBhc3N3b3JkOiBzbm93bHVtYS5wYXNzd29yZCgpLCBhdXRvOiBjZmcuc25vd2x1bWEucGFzc3dvcmRBdXRvIH1cclxuICAgIH0sXHJcbiAgfVxyXG59XHJcbiIsICIvLyBMdW1hIFx1MDBCNyBcdTk3NjJcdTY3N0YgSFRUUCBcdTVDNDJcdUZGMUFcdTYyOEEgL2x1bWEvYXBpLyogXHU3Njg0XHU4REVGXHU3NTMxXHU2MzAyXHU1MjMwXHU1QkJGXHU0RTNCIHdlYlNlcnZlciBcdTRFMEFcdTMwMDJcclxuLy9cclxuLy8gXHU1MjA2XHU1QzQyXHVGRjFBXHU4RkQ5XHU5MUNDXHU1M0VBXHU1MDVBXHUzMDBDSFRUUCBcdThCRURcdTRFNDlcdTMwMERcdTIwMTRcdTIwMTRcdThCRkJcdThCRjdcdTZDNDJcdTRGNTNcdTMwMDFcdTYyRkMgSlNPTiBcdTU0Q0RcdTVFOTRcdTMwMDFcdTUzMDVcdTVGMDJcdTVFMzhcdTMwMDFcdTg5RTNcdTY3OTBcdTY3RTVcdThCRTJcdTUzQzJcdTY1NzBcdUZGMUJcclxuLy8gXHU0RTFBXHU1MkExXHU1MjI0XHU2NUFEXHU1MTY4XHU5MEU4XHU4RjZDXHU1M0QxXHU3RUQ5IGhvc3QvY29udHJvbC50c1x1MzAwMlx1NjI0MFx1NEVFNVx1NTJBMFx1NEUwMFx1Njc2MVx1NjVCMFx1NjNBNVx1NTNFM1x1NjVGNlx1RkYwQ1x1NTNFQVx1OTcwMFx1ODk4MVx1NTcyOCBjb250cm9sIFx1NTJBMFx1NEUwMFx1NEUyQVx1NjVCOVx1NkNENVx1MzAwMlxyXG5cclxuaW1wb3J0IHR5cGUgeyBEaXNwb3NhYmxlLCBIdHRwUmVxdWVzdCwgSHR0cFJlc3BvbnNlLCBXZWJTZXJ2ZXJTZXJ2aWNlIH0gZnJvbSAnLi4vdHlwZXMvaG9zdC1jb250ZXh0LmpzJ1xyXG5pbXBvcnQgeyByZWRhY3QgfSBmcm9tICcuLi9jb3JlL3JlZGFjdC5qcydcclxuaW1wb3J0IHR5cGUgeyBMdW1hQ29udHJvbCB9IGZyb20gJy4vY29udHJvbC5qcydcclxuXHJcbi8qKiBcdTRFMDBcdTY3NjFcdThERUZcdTc1MzFcdTc2ODRcdTU5MDRcdTc0MDZcdTUxRkRcdTY1NzBcdUZGMUFcdThGRDRcdTU2REVcdTc2ODRcdTVCRjlcdThDNjFcdTRGMUFcdTg4QUJcdTVFOEZcdTUyMTdcdTUzMTZcdTYyMTAgSlNPTlx1MzAwMiAqL1xyXG50eXBlIEhhbmRsZXIgPSAocmVxOiBIdHRwUmVxdWVzdCwgcmVzOiBIdHRwUmVzcG9uc2UpID0+IHVua25vd24gfCBQcm9taXNlPHVua25vd24+XHJcblxyXG4vKiogXHU2Q0U4XHU1MThDXHU4REVGXHU3NTMxXHU5NzAwXHU4OTgxXHU3Njg0XHU0RjlEXHU4RDU2XHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgUmVnaXN0ZXJSb3V0ZXNPcHRpb25zIHtcclxuICAvKiogXHU1QkJGXHU0RTNCXHU2M0QwXHU0RjlCXHU3Njg0XHU5NzYyXHU2NzdGIEhUVFAgXHU2NzBEXHU1MkExXHUzMDAyICovXHJcbiAgd2ViU2VydmVyOiBXZWJTZXJ2ZXJTZXJ2aWNlXHJcbiAgLyoqIFx1NUJCRlx1NEUzQlx1NzUxRlx1NTQ3RFx1NTQ2OFx1NjcxRlx1NkNFOFx1NTE4Q1x1NTY2OFx1RkYwOGN0eC5lZmZlY3RcdUZGMDlcdUZGMENcdTc1MjhcdTY3NjVcdTU3MjhcdTYzRDJcdTRFRjZcdTUzNzhcdThGN0RcdTY1RjZcdTY0NThcdTYzODlcdThERUZcdTc1MzFcdTMwMDIgKi9cclxuICBlZmZlY3QoaW5zdGFsbDogKCkgPT4gRGlzcG9zYWJsZSB8IHZvaWQsIGxhYmVsPzogc3RyaW5nKTogdm9pZFxyXG4gIC8qKiBcdTYzQTVcdTUzRTNcdTUyNERcdTdGMDBcdUZGMENcdTRGOEJcdTU5ODIgL2x1bWEvYXBpXHUzMDAyICovXHJcbiAgcHJlZml4OiBzdHJpbmdcclxuICAvKiogXHU4RkRFXHU2M0E1XHU2M0E3XHU1MjM2XHU5NzYyXHUzMDAyICovXHJcbiAgY29udHJvbDogTHVtYUNvbnRyb2xcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NkNFOFx1NTE4Q1x1NTE2OFx1OTBFOFx1OTc2Mlx1Njc3Rlx1NjNBNVx1NTNFM1x1MzAwMlxyXG4gKiBAcGFyYW0gb3B0aW9ucyBcdTg5QzEgUmVnaXN0ZXJSb3V0ZXNPcHRpb25zXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NjVFMFx1RkYwOFx1OERFRlx1NzUzMVx1OTY4Rlx1NjNEMlx1NEVGNlx1NzUxRlx1NTQ3RFx1NTQ2OFx1NjcxRlx1ODFFQVx1NTJBOFx1NkNFOFx1OTUwMFx1RkYwOVx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIHJlZ2lzdGVyUm91dGVzKG9wdGlvbnM6IFJlZ2lzdGVyUm91dGVzT3B0aW9ucyk6IHZvaWQge1xyXG4gIGNvbnN0IHsgd2ViU2VydmVyLCBlZmZlY3QsIHByZWZpeCwgY29udHJvbCB9ID0gb3B0aW9uc1xyXG5cclxuICAvKipcclxuICAgKiBcdThGRDRcdTU2REUgSlNPTiBcdTU0Q0RcdTVFOTRcdTMwMDJcclxuICAgKiBAcGFyYW0gcmVzIFx1NTRDRFx1NUU5NFx1NUJGOVx1OEM2MVx1MzAwMlxyXG4gICAqIEBwYXJhbSBjb2RlIEhUVFAgXHU3MkI2XHU2MDAxXHU3ODAxXHUzMDAyXHJcbiAgICogQHBhcmFtIGJvZHkgXHU1NENEXHU1RTk0XHU0RjUzXHVGRjA4XHU4MUVBXHU1MkE4IEpTT04gXHU1RThGXHU1MjE3XHU1MzE2XHVGRjA5XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gc2VuZChyZXM6IEh0dHBSZXNwb25zZSwgY29kZTogbnVtYmVyLCBib2R5OiB1bmtub3duKTogdm9pZCB7XHJcbiAgICB0cnkge1xyXG4gICAgICByZXMuc3RhdHVzQ29kZSA9IGNvZGVcclxuICAgICAgcmVzLnNldEhlYWRlcj8uKCdjb250ZW50LXR5cGUnLCAnYXBwbGljYXRpb24vanNvbjsgY2hhcnNldD11dGYtOCcpXHJcbiAgICAgIHJlcy5zZXRIZWFkZXI/LignY2FjaGUtY29udHJvbCcsICduby1zdG9yZScpXHJcbiAgICAgIHJlcy5lbmQ/LihKU09OLnN0cmluZ2lmeShib2R5KSlcclxuICAgIH0gY2F0Y2gge1xyXG4gICAgICAvLyBcdThGREVcdTYzQTVcdTVERjJcdTdFQ0ZcdTY1QURcdTRFODZcdUZGMENcdTUxOTlcdTRFMERcdThGREJcdTUzQkJcdTVDMzFcdTdCOTdcdTRFODZcclxuICAgIH1cclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1OEJGQlx1NUI4Q1x1NjU3NFx1NEUyQVx1OEJGN1x1NkM0Mlx1NEY1M1x1NUU3Nlx1ODlFM1x1Njc5MFx1NjIxMCBKU09OXHVGRjFCXHU4OUUzXHU2NzkwXHU1OTMxXHU4RDI1XHU3RUQ5XHU3QTdBXHU1QkY5XHU4QzYxXHUzMDAyXHJcbiAgICogQHBhcmFtIHJlcSBcdThCRjdcdTZDNDJcdTVCRjlcdThDNjFcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTg5RTNcdTY3OTBcdTdFRDNcdTY3OUNcdTMwMDJcclxuICAgKi9cclxuICBhc3luYyBmdW5jdGlvbiByZWFkQm9keShyZXE6IEh0dHBSZXF1ZXN0KTogUHJvbWlzZTx1bmtub3duPiB7XHJcbiAgICBsZXQgdGV4dCA9ICcnXHJcbiAgICB0cnkge1xyXG4gICAgICBmb3IgYXdhaXQgKGNvbnN0IGNodW5rIG9mIHJlcSkgdGV4dCArPSB0eXBlb2YgY2h1bmsgPT09ICdzdHJpbmcnID8gY2h1bmsgOiBCdWZmZXIuZnJvbShjaHVuaykudG9TdHJpbmcoJ3V0ZjgnKVxyXG4gICAgfSBjYXRjaCB7XHJcbiAgICAgIHJldHVybiB7fVxyXG4gICAgfVxyXG4gICAgdHJ5IHtcclxuICAgICAgcmV0dXJuIEpTT04ucGFyc2UodGV4dCB8fCAne30nKSBhcyB1bmtub3duXHJcbiAgICB9IGNhdGNoIHtcclxuICAgICAgcmV0dXJuIHt9XHJcbiAgICB9XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTYyNjdcdTg4NENcdTU5MDRcdTc0MDZcdTUxRkRcdTY1NzBcdTVFNzZcdTYyOEFcdTdFRDNcdTY3OUNcdTUxOTlcdTYyMTAgSlNPTlx1RkYxQlx1NUYwMlx1NUUzOFx1NEU1Rlx1NTMwNVx1NjIxMCAyMDAgKyBvazpmYWxzZVx1RkYwOFx1OTc2Mlx1Njc3Rlx1N0VERlx1NEUwMFx1NTkwNFx1NzQwNlx1RkYwOVx1MzAwMlxyXG4gICAqIEBwYXJhbSByZXMgXHU1NENEXHU1RTk0XHU1QkY5XHU4QzYxXHUzMDAyXHJcbiAgICogQHBhcmFtIGhhbmRsZXIgXHU1OTA0XHU3NDA2XHU1MUZEXHU2NTcwXHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICovXHJcbiAgYXN5bmMgZnVuY3Rpb24gYW5zd2VyKHJlczogSHR0cFJlc3BvbnNlLCBoYW5kbGVyOiAoKSA9PiB1bmtub3duIHwgUHJvbWlzZTx1bmtub3duPik6IFByb21pc2U8dm9pZD4ge1xyXG4gICAgdHJ5IHtcclxuICAgICAgY29uc3QgcmVzdWx0ID0gYXdhaXQgaGFuZGxlcigpXHJcbiAgICAgIGlmIChyZXN1bHQgIT09IHVuZGVmaW5lZCkgc2VuZChyZXMsIDIwMCwgcmVzdWx0KVxyXG4gICAgfSBjYXRjaCAoZXJyb3IpIHtcclxuICAgICAgc2VuZChyZXMsIDIwMCwgeyBvazogZmFsc2UsIG1lc3NhZ2U6IHJlZGFjdCgoZXJyb3IgYXMgRXJyb3IpPy5tZXNzYWdlID8/IFN0cmluZyhlcnJvcikpIH0pXHJcbiAgICB9XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTZDRThcdTUxOENcdTRFMDBcdTY3NjFcdTdDQkVcdTc4NkVcdThERUZcdTVGODRcdTc2ODRcdTk3NjJcdTY3N0ZcdTYzQTVcdTUzRTNcdUZGMENcdTYzRDJcdTRFRjZcdTUzNzhcdThGN0RcdTY1RjZcdTgxRUFcdTUyQThcdTY0NThcdTYzODlcdTMwMDJcclxuICAgKiBAcGFyYW0gcGF0aCBcdTc2RjhcdTVCRjkgcHJlZml4IFx1NzY4NFx1OERFRlx1NUY4NFx1MzAwMlxyXG4gICAqIEBwYXJhbSBoYW5kbGVyIFx1NTkwNFx1NzQwNlx1NTFGRFx1NjU3MFx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIHJvdXRlKHBhdGg6IHN0cmluZywgaGFuZGxlcjogSGFuZGxlcik6IHZvaWQge1xyXG4gICAgZWZmZWN0KFxyXG4gICAgICAoKSA9PlxyXG4gICAgICAgIHdlYlNlcnZlci5yZWdpc3Rlcih7XHJcbiAgICAgICAgICBraW5kOiAnZXhhY3QnLFxyXG4gICAgICAgICAgcGF0aDogcHJlZml4ICsgcGF0aCxcclxuICAgICAgICAgIGhhbmRsZXI6IChyZXEsIHJlcykgPT4ge1xyXG4gICAgICAgICAgICB2b2lkIGFuc3dlcihyZXMsICgpID0+IGhhbmRsZXIocmVxLCByZXMpKVxyXG4gICAgICAgICAgfSxcclxuICAgICAgICB9KSxcclxuICAgICAgYGx1bWE6IFx1OERFRlx1NzUzMSAke3BhdGh9YCxcclxuICAgIClcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NEVDRVx1NjdFNVx1OEJFMlx1NEUzMlx1OTFDQ1x1NTNENlx1NjVFNVx1NUZEN1x1Njc2MVx1NjU3MFx1RkYwODFcdTIwMTM1MDBcdUZGMENcdTlFRDhcdThCQTQgMjAwXHVGRjA5XHUzMDAyXHJcbiAgICogQHBhcmFtIHJlcSBcdThCRjdcdTZDNDJcdTVCRjlcdThDNjFcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTU0MDhcdTZDRDVcdTY3NjFcdTY1NzBcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBsb2dMaW1pdChyZXE6IEh0dHBSZXF1ZXN0KTogbnVtYmVyIHtcclxuICAgIHRyeSB7XHJcbiAgICAgIGNvbnN0IHF1ZXJ5ID0gbmV3IFVSTChyZXEudXJsID8/ICcvJywgJ2h0dHA6Ly94Jykuc2VhcmNoUGFyYW1zLmdldCgnbGltaXQnKVxyXG4gICAgICBpZiAocXVlcnkpIHJldHVybiBNYXRoLm1heCgxLCBNYXRoLm1pbig1MDAsIE51bWJlcihxdWVyeSkgfHwgMjAwKSlcclxuICAgIH0gY2F0Y2gge1xyXG4gICAgICAvLyBVUkwgXHU0RTBEXHU1NDA4XHU2Q0Q1XHU1QzMxXHU3NTI4XHU5RUQ4XHU4QkE0XHU2NzYxXHU2NTcwXHJcbiAgICB9XHJcbiAgICByZXR1cm4gMjAwXHJcbiAgfVxyXG5cclxuICByb3V0ZSgnL3N0YXR1cycsICgpID0+IGNvbnRyb2wuc3RhdHVzKCkpXHJcblxyXG4gIHJvdXRlKCcvY29uZmlnJywgYXN5bmMgKHJlcSkgPT4ge1xyXG4gICAgLy8gR0VUIFx1OEJGQlx1OTE0RFx1N0Y2RVx1RkYwQ1BPU1QgXHU1QjU4XHU5MTREXHU3RjZFXHVGRjA4XHU1NDJCIHRva2VuXHVGRjBDXHU2NzJDXHU2NzNBXHU5NzYyXHU2NzdGXHU4MUVBXHU1REYxXHU3NTI4XHVGRjA5XHJcbiAgICBpZiAocmVxLm1ldGhvZCAhPT0gJ1BPU1QnKSByZXR1cm4gY29udHJvbC5jb25maWcoKVxyXG4gICAgcmV0dXJuIGNvbnRyb2wuc2F2ZShhd2FpdCByZWFkQm9keShyZXEpKVxyXG4gIH0pXHJcblxyXG4gIHJvdXRlKCcvY29ubmVjdCcsICgpID0+IGNvbnRyb2wuY29ubmVjdCgpKVxyXG5cclxuICByb3V0ZSgnL2Rpc2Nvbm5lY3QnLCAoKSA9PiBjb250cm9sLmRpc2Nvbm5lY3QoKSlcclxuXHJcbiAgcm91dGUoJy9sb2dzJywgKHJlcSkgPT4gY29udHJvbC5sb2dzKGxvZ0xpbWl0KHJlcSkpKVxyXG5cclxuICByb3V0ZSgnL3Nub3dsdW1hL2NoZWNrJywgKHJlcSkgPT4ge1xyXG4gICAgbGV0IGRpciA9ICcnXHJcbiAgICB0cnkge1xyXG4gICAgICBkaXIgPSBuZXcgVVJMKHJlcS51cmwgPz8gJy8nLCAnaHR0cDovL3gnKS5zZWFyY2hQYXJhbXMuZ2V0KCdkaXInKSA/PyAnJ1xyXG4gICAgfSBjYXRjaCB7XHJcbiAgICAgIC8vIFVSTCBcdTRFMERcdTU0MDhcdTZDRDVcdTVDMzFcdTYzMDlcdTdBN0FcdTc2RUVcdTVGNTVcdTY4QzBcdTY3RTVcdUZGMDhcdThGRDRcdTU2REVcdTMwMENcdThGRDhcdTZDQTFcdTU4NkJcdTMwMERcdUZGMDlcclxuICAgIH1cclxuICAgIHJldHVybiBjb250cm9sLmNoZWNrRGlyKGRpcilcclxuICB9KVxyXG5cclxuICByb3V0ZSgnL3Nub3dsdW1hL3N0YXJ0JywgKCkgPT4gY29udHJvbC5zbm93bHVtYVN0YXJ0KCkpXHJcblxyXG4gIHJvdXRlKCcvc25vd2x1bWEvYXR0YWNoJywgKCkgPT4gY29udHJvbC5zbm93bHVtYUF0dGFjaCgpKVxyXG5cclxuICByb3V0ZSgnL3Nub3dsdW1hL3Byb2Nlc3NlcycsICgpID0+IGNvbnRyb2wuc25vd2x1bWFQcm9jZXNzZXMoKSlcclxuXHJcbiAgcm91dGUoJy9zbm93bHVtYS9yZXNldC1wYXNzd29yZCcsICgpID0+IGNvbnRyb2wuc25vd2x1bWFSZXNldFBhc3N3b3JkKCkpXHJcblxyXG4gIHJvdXRlKCcvc25vd2x1bWEvcGFzc3dvcmQnLCAoKSA9PiBjb250cm9sLnNub3dsdW1hUGFzc3dvcmQoKSlcclxufVxyXG4iLCAiLy8gTHVtYSBcdTAwQjcgXHU1QkJGXHU0RTNCXHU1MzRBXHU4RkI5XHVGRjA4RFNIIFx1NjNEMlx1NEVGNlx1NTE2NVx1NTNFM1x1RkYwOVxyXG4vL1xyXG4vLyBcdTUzRUFcdTUwNUFcdTg4QzVcdTkxNERcdUZGMUFcdTVFRkFcdTY1RTVcdTVGRDdcdTU2NjggXHUyMTkyIFx1NUVGQVx1OEZERVx1NjNBNVx1NjNBN1x1NTIzNlx1OTc2MiBcdTIxOTIgXHU2MzAyXHU5NzYyXHU2NzdGXHU4REVGXHU3NTMxIFx1MjE5MiBcdTYzQTVcdTYzRDJcdTRFRjZcdTc1MUZcdTU0N0RcdTU0NjhcdTY3MUZcdTMwMDJcclxuLy8gXHU1MTc3XHU0RjUzXHU1MjA2XHU1QzQyXHVGRjFBXHJcbi8vICAgLSBob3N0L2NvbnRyb2wudHNcdUZGMUFcdThGREVcdTYzQTVcdTcyQjZcdTYwMDFcdTY3M0FcdTMwMDFcdTU3MzBcdTU3NDBcdTg5RTNcdTY3OTBcdTMwMDFcdTc2N0JcdTVGNTVcdTY4MzhcdTVCRjlcdTMwMDFcdTcyQjZcdTYwMDFcdTVGRUJcdTcxNjdcdUZGMDhcdTRFMERcdThCQTQgSFRUUFx1RkYwOVxyXG4vLyAgIC0gaG9zdC9yb3V0ZXMudHNcdUZGMUEvbHVtYS9hcGkvKiBcdTc2ODQgSFRUUCBcdThCRURcdTRFNDlcdUZGMDhcdTRFMERcdTUwNUFcdTRFMUFcdTUyQTFcdTUyMjRcdTY1QURcdUZGMDlcclxuLy8gICAtIG9uZWJvdC9cdUZGMUFPbmVCb3QgdjExIFx1NTM0Rlx1OEJBRVx1RkYxQmNvcmUvXHVGRjFBXHU5MTREXHU3RjZFXHU0RTBFXHU4NDNEXHU3NkQ4XHJcbi8vIFx1OEZEOFx1NkNBMVx1NTA1QVx1NzY4NFx1RkYxQVx1ODA0QVx1NTkyOVx1NEUyRFx1NjdBMlx1RkYwOGNoYXQvXHVGRjA5XHUzMDAxXHU1M0QxXHU2RDg4XHU2MDZGXHUzMDAyXHJcbi8vXHJcbi8vIFx1NkNFOFx1NjEwRlx1RkYxQVx1OEZEOVx1NEUyQVx1NjU4N1x1NEVGNlx1NjYyRiBUeXBlU2NyaXB0IFx1NkU5MFx1NzgwMVx1RkYwQ0RTSCBcdTVCOUVcdTk2NDVcdTUyQTBcdThGN0RcdTc2ODRcdTY2MkYgc2NyaXB0cy9idWlsZC1ob3N0Lm1qcyBcdTYyNTNcdTUxRkFcdTY3NjVcdTc2ODQgZGlzdC9ob3N0LmpzXHUzMDAyXHJcbi8vIFx1NjUzOVx1NUI4Q1x1NUZDNVx1OTg3QiBgbnBtIHJ1biBidWlsZDpob3N0YCBcdTVFNzZcdTkxQ0RcdTU0MkYgRFNIXHUzMDAyXHJcblxyXG5pbXBvcnQgeyBjcmVhdGVMb2dnZXIgfSBmcm9tICcuL2NvcmUvbG9nZ2VyLmpzJ1xyXG5pbXBvcnQgeyBjcmVhdGVDb250cm9sIH0gZnJvbSAnLi9ob3N0L2NvbnRyb2wuanMnXHJcbmltcG9ydCB7IHJlZ2lzdGVyUm91dGVzIH0gZnJvbSAnLi9ob3N0L3JvdXRlcy5qcydcclxuaW1wb3J0IHR5cGUgeyBIb3N0Q29udGV4dCB9IGZyb20gJy4vdHlwZXMvaG9zdC1jb250ZXh0LmpzJ1xyXG5cclxuLyoqIFx1NjNEMlx1NEVGNlx1NTQwRFx1RkYxQVx1NEUwRSBjb3JkaXMucGF0Y2gueW1sIFx1OTFDQ1x1NzY4NCBpZCBcdTRFMDBcdTgxRjRcdUZGMENcdTY1RTVcdTVGRDdcdTU0OENcdTk3NjJcdTY3N0ZcdTkxQ0NcdTkwRkRcdTYzMDlcdThGRDlcdTRFMkFcdTU0MERcdTVCNTdcdTYyN0VcdTVCODNcdTMwMDIgKi9cclxuZXhwb3J0IGNvbnN0IG5hbWUgPSAnbHVtYSdcclxuXHJcbi8qKiBcdTk3MDBcdTg5ODFcdTc2ODRcdTVCQkZcdTRFM0JcdTY3MERcdTUyQTFcdUZGMUFcdTk3NjJcdTY3N0ZcdTYzQTVcdTUzRTNcdTg5ODFcdTc1Mjggd2ViU2VydmVyXHVGRjFCXHU2Q0ExXHU2NzA5XHU1QjgzXHU1QzMxXHU1M0VBXHU4REQxXHU1NDBFXHU1M0YwXHU4RkRFXHU2M0E1XHUzMDAyICovXHJcbmV4cG9ydCBjb25zdCBpbmplY3QgPSBbJ3dlYlNlcnZlciddXHJcblxyXG4vKiogXHU5NzYyXHU2NzdGXHU2M0E1XHU1M0UzXHU1MjREXHU3RjAwXHVGRjBDXHU3RjUxXHU5ODc1XHU1MzRBXHU4RkI5XHU1MTk5XHU2QjdCXHU1NDBDXHU0RTAwXHU0RTJBXHU1MDNDXHUzMDAyICovXHJcbmNvbnN0IFBSRUZJWCA9ICcvbHVtYS9hcGknXHJcblxyXG4vKipcclxuICogXHU2M0QyXHU0RUY2XHU2MzAyXHU4RjdEXHU1MTY1XHU1M0UzXHVGRjBDXHU3NTMxIERTSCBcdTU3MjhcdTZGQzBcdTZEM0JcdThCRTVcdTYzRDJcdTRFRjZcdTY1RjZcdThDMDNcdTc1MjhcdTMwMDJcclxuICogQHBhcmFtIGN0eCBEU0ggXHU1QkJGXHU0RTNCXHU0RTBBXHU0RTBCXHU2NTg3XHVGRjA4XHU3NTI4XHU1MjMwXHU3Njg0XHU2NzBEXHU1MkExXHU4OUMxIHNyYy90eXBlcy9ob3N0LWNvbnRleHQudHNcdUZGMDlcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBhcHBseShjdHg6IEhvc3RDb250ZXh0KTogdm9pZCB7XHJcbiAgY29uc3QgbG9nZ2VyID0gY3JlYXRlTG9nZ2VyKHsgZHNoOiBjdHggfSlcclxuICBjb25zdCBsb2cgPSBsb2dnZXIuY2hpbGQoJ2NvcmUnKVxyXG4gIGNvbnN0IGNvbnRyb2wgPSBjcmVhdGVDb250cm9sKGxvZ2dlcilcclxuXHJcbiAgY29uc3Qgd2ViU2VydmVyID0gY3R4LndlYlNlcnZlclxyXG4gIGlmICghd2ViU2VydmVyKSB7XHJcbiAgICBsb2cud2FybignXHU1QkJGXHU0RTNCXHU2Q0ExXHU2NzA5IHdlYlNlcnZlciBcdTY3MERcdTUyQTFcdUZGMENcdTk3NjJcdTY3N0ZcdTYzQTVcdTUzRTNcdTRFMERcdTZDRThcdTUxOENcdUZGMDhcdTU0MEVcdTUzRjBcdThGREVcdTYzQTVcdTcxNjdcdTVFMzhcdUZGMDknKVxyXG4gIH0gZWxzZSB7XHJcbiAgICByZWdpc3RlclJvdXRlcyh7XHJcbiAgICAgIHdlYlNlcnZlcixcclxuICAgICAgZWZmZWN0OiAoaW5zdGFsbCwgbGFiZWwpID0+IGN0eC5lZmZlY3QoaW5zdGFsbCwgbGFiZWwpLFxyXG4gICAgICBwcmVmaXg6IFBSRUZJWCxcclxuICAgICAgY29udHJvbCxcclxuICAgIH0pXHJcbiAgfVxyXG5cclxuICBjdHguZWZmZWN0KCgpID0+IHtcclxuICAgIC8vIFx1NEUwQVx1NkIyMVx1NzUyOFx1OEZDN1x1NzY4NFx1OTE0RFx1N0Y2RVx1OTFDQ1x1NURGMlx1N0VDRlx1NjcwOVx1NTczMFx1NTc0MFx1RkYxQVx1NjNEMlx1NEVGNlx1NEUwMFx1NTQyRlx1NTJBOFx1NUMzMVx1NjNBNVx1Nzc0MFx1OEZERVx1RkYwOFx1NkNBMVx1NjcwOVx1NTczMFx1NTc0MFx1NUMzMVx1N0I0OVx1NEUzQlx1NEVCQVx1NTcyOFx1OTc2Mlx1Njc3Rlx1OTFDQ1x1NTg2Qlx1RkYwOVxyXG4gICAgY29udHJvbC5zdGFydCgpXHJcbiAgICByZXR1cm4gKCkgPT4ge1xyXG4gICAgICBjb250cm9sLnN0b3AoKVxyXG4gICAgfVxyXG4gIH0sICdsdW1hOiBRUSBcdTdGNTFcdTUxNzNcdThGREVcdTYzQTUnKVxyXG59XHJcbiJdLAogICJtYXBwaW5ncyI6ICI7QUFLQSxTQUFTLGdCQUFnQixhQUFhLFVBQVUsa0JBQWtCO0FBQ2xFLFNBQVMsUUFBQUEsYUFBWTs7O0FDRHJCLFNBQVMsWUFBWSxXQUFXLGNBQWMsWUFBWSxxQkFBcUI7QUFDL0UsU0FBUyxlQUFlO0FBQ3hCLFNBQVMsU0FBUyxZQUFZO0FBUXZCLFNBQVMsVUFBa0I7QUFDaEMsU0FBTyxRQUFRLElBQUksWUFBWSxLQUFLLFFBQVEsR0FBRyxNQUFNO0FBQ3ZEO0FBT08sU0FBUyxXQUFXLE9BQXlCO0FBQ2xELFFBQU0sT0FBTyxRQUFRLElBQUksaUJBQWlCLEtBQUssUUFBUSxHQUFHLGdCQUFnQixNQUFNO0FBQ2hGLFNBQU8sS0FBSyxNQUFNLEdBQUcsS0FBSztBQUM1QjtBQU1PLFNBQVMsYUFBcUI7QUFDbkMsU0FBTyxRQUFRLGFBQWE7QUFDOUI7QUFPTyxTQUFTLFVBQVUsTUFBc0I7QUFDOUMsWUFBVSxNQUFNLEVBQUUsV0FBVyxLQUFLLENBQUM7QUFDbkMsU0FBTztBQUNUO0FBUU8sU0FBUyxTQUFZLE1BQWMsVUFBZ0I7QUFDeEQsTUFBSTtBQUNGLFFBQUksT0FBTyxhQUFhLE1BQU0sTUFBTTtBQUNwQyxRQUFJLEtBQUssV0FBVyxDQUFDLE1BQU0sTUFBUSxRQUFPLEtBQUssTUFBTSxDQUFDO0FBQ3RELFdBQU8sS0FBSyxNQUFNLElBQUk7QUFBQSxFQUN4QixRQUFRO0FBQ04sV0FBTztBQUFBLEVBQ1Q7QUFDRjtBQVFPLFNBQVMsVUFBVSxNQUFjLE9BQXNCO0FBQzVELFlBQVUsUUFBUSxJQUFJLENBQUM7QUFDdkIsUUFBTSxNQUFNLEdBQUcsSUFBSSxRQUFRLFFBQVEsR0FBRztBQUN0QyxnQkFBYyxLQUFLLEtBQUssVUFBVSxPQUFPLE1BQU0sQ0FBQyxHQUFHLE1BQU07QUFDekQsYUFBVyxLQUFLLElBQUk7QUFDdEI7OztBQ3ZFQSxJQUFNLFdBQXFEO0FBQUE7QUFBQSxFQUV6RCxDQUFDLDZFQUE2RSxPQUFPO0FBQUE7QUFBQSxFQUVyRixDQUFDLGtJQUFrSSxPQUFPO0FBQUE7QUFBQSxFQUUxSSxDQUFDLHNDQUFzQyxPQUFPO0FBQUE7QUFBQSxFQUU5QyxDQUFDLDhCQUE4QixRQUFRO0FBQUE7QUFBQSxFQUV2QyxDQUFDLDhDQUE4QyxPQUFPO0FBQ3hEO0FBR0EsSUFBTSxRQUFRLG9CQUFJLElBQVk7QUFPdkIsU0FBUyxlQUFlLE9BQXNCO0FBQ25ELFFBQU0sT0FBTyxPQUFPLFNBQVMsRUFBRTtBQUMvQixNQUFJLEtBQUssVUFBVSxFQUFHLE9BQU0sSUFBSSxJQUFJO0FBQ3RDO0FBT08sU0FBUyxPQUFPLE1BQXVCO0FBQzVDLE1BQUksTUFBTSxPQUFPLFFBQVEsRUFBRTtBQUMzQixhQUFXLFNBQVMsT0FBTztBQUN6QixRQUFJLFNBQVMsSUFBSSxTQUFTLEtBQUssRUFBRyxPQUFNLElBQUksTUFBTSxLQUFLLEVBQUUsS0FBSyxLQUFLO0FBQUEsRUFDckU7QUFDQSxhQUFXLENBQUMsSUFBSSxHQUFHLEtBQUssU0FBVSxPQUFNLElBQUksUUFBUSxJQUFJLEdBQUc7QUFDM0QsU0FBTztBQUNUOzs7QUZZQSxJQUFNLFlBQVk7QUFDbEIsSUFBTSxTQUE4QixDQUFDLFNBQVMsUUFBUSxRQUFRLE9BQU87QUFPckUsU0FBUyxPQUFPLE9BQXdCO0FBQ3RDLE1BQUksaUJBQWlCLE1BQU8sUUFBTyxNQUFNO0FBQ3pDLE1BQUksT0FBTyxVQUFVLFNBQVUsUUFBTztBQUN0QyxNQUFJO0FBQ0YsV0FBTyxLQUFLLFVBQVUsS0FBSztBQUFBLEVBQzdCLFFBQVE7QUFDTixXQUFPLE9BQU8sS0FBSztBQUFBLEVBQ3JCO0FBQ0Y7QUFRTyxTQUFTLGFBQWEsVUFBd0QsQ0FBQyxHQUFXO0FBQy9GLFFBQU0sYUFBYSxRQUFRLGNBQWM7QUFDekMsUUFBTSxPQUFtQixDQUFDO0FBQzFCLE1BQUksY0FBYztBQU1sQixXQUFTLFVBQWdCO0FBQ3ZCLFVBQU0sTUFBTSxLQUFLLElBQUk7QUFDckIsUUFBSSxNQUFNLGNBQWMsSUFBSSxLQUFVO0FBQ3RDLGtCQUFjO0FBQ2QsVUFBTSxNQUFNLFVBQVUsUUFBUSxNQUFNLENBQUM7QUFDckMsUUFBSTtBQUNGLGlCQUFXQyxTQUFRLFlBQVksR0FBRyxHQUFHO0FBQ25DLGNBQU0sT0FBT0MsTUFBSyxLQUFLRCxLQUFJO0FBQzNCLFlBQUksTUFBTSxTQUFTLElBQUksRUFBRSxVQUFVLGFBQWEsTUFBVyxZQUFXLElBQUk7QUFBQSxNQUM1RTtBQUFBLElBQ0YsUUFBUTtBQUFBLElBRVI7QUFBQSxFQUNGO0FBU0EsV0FBUyxNQUFNLE9BQWlCLE1BQWMsU0FBMkI7QUFDdkUsVUFBTSxPQUFPLE9BQU8sT0FBTztBQUMzQixVQUFNLE1BQU0sb0JBQUksS0FBSztBQUNyQixVQUFNLE1BQU0sQ0FBQyxNQUFzQixPQUFPLENBQUMsRUFBRSxTQUFTLEdBQUcsR0FBRztBQUM1RCxVQUFNLE1BQU0sR0FBRyxJQUFJLFlBQVksQ0FBQyxJQUFJLElBQUksSUFBSSxTQUFTLElBQUksQ0FBQyxDQUFDLElBQUksSUFBSSxJQUFJLFFBQVEsQ0FBQyxDQUFDO0FBQ2pGLFVBQU0sT0FBTyxHQUFHLElBQUksSUFBSSxTQUFTLENBQUMsQ0FBQyxJQUFJLElBQUksSUFBSSxXQUFXLENBQUMsQ0FBQyxJQUFJLElBQUksSUFBSSxXQUFXLENBQUMsQ0FBQztBQUNyRixVQUFNLFFBQWtCLEVBQUUsR0FBRyxJQUFJLFFBQVEsR0FBRyxNQUFNLE9BQU8sTUFBTSxLQUFLO0FBQ3BFLFNBQUssS0FBSyxLQUFLO0FBQ2YsUUFBSSxLQUFLLFNBQVMsVUFBVyxNQUFLLE1BQU07QUFDeEMsUUFBSTtBQUNGLHFCQUFlQyxNQUFLLFVBQVUsUUFBUSxNQUFNLENBQUMsR0FBRyxRQUFRLEdBQUcsTUFBTSxHQUFHLEdBQUcsR0FBRyxJQUFJLElBQUksS0FBSyxLQUFLLE1BQU0sSUFBSSxLQUFLLElBQUk7QUFBQSxHQUFNLE1BQU07QUFBQSxJQUM3SCxRQUFRO0FBQUEsSUFFUjtBQUNBLFFBQUk7QUFDRixZQUFNLE9BQU8sUUFBUSxLQUFLO0FBQzFCLFlBQU0sT0FBTyxRQUFRLElBQUksTUFBTSxJQUFJO0FBQ25DLFVBQUksVUFBVSxRQUFTLE9BQU0sUUFBUSxJQUFJO0FBQUEsZUFDaEMsVUFBVSxPQUFRLE9BQU0sT0FBTyxJQUFJO0FBQUEsZUFDbkMsVUFBVSxPQUFRLE9BQU0sT0FBTyxJQUFJO0FBQUEsSUFDOUMsUUFBUTtBQUFBLElBRVI7QUFDQSxZQUFRO0FBQ1IsV0FBTztBQUFBLEVBQ1Q7QUFFQSxTQUFPO0FBQUEsSUFDTCxNQUFNLE1BQXVCO0FBQzNCLFlBQU0sT0FBTyxDQUFDO0FBQ2QsaUJBQVcsU0FBUyxRQUFRO0FBQzFCLGFBQUssS0FBSyxJQUFJLElBQUksU0FBMEI7QUFDMUMsZ0JBQU0sT0FBTyxNQUFNLEtBQUssSUFBSSxNQUFNLEVBQUUsS0FBSyxHQUFHLENBQUM7QUFBQSxRQUMvQztBQUFBLE1BQ0Y7QUFDQSxhQUFPO0FBQUEsSUFDVDtBQUFBLElBQ0EsT0FBTyxRQUFRLEtBQWlCO0FBQzlCLGFBQU8sS0FBSyxNQUFNLENBQUMsS0FBSztBQUFBLElBQzFCO0FBQUEsRUFDRjtBQUNGOzs7QUczR08sSUFBTSxpQkFBNkI7QUFBQSxFQUN4QyxPQUFPO0FBQUEsRUFDUCxVQUFVLEVBQUUsS0FBSyxJQUFJLFdBQVcsT0FBTyxXQUFXLE1BQU0sZUFBZSxJQUFJLGNBQWMsTUFBTTtBQUFBLEVBQy9GLFNBQVMsRUFBRSxTQUFTLElBQUksT0FBTyxJQUFJLFdBQVcsSUFBSSxTQUFTLEdBQUc7QUFDaEU7QUFPQSxTQUFTLFNBQVMsT0FBd0I7QUFDeEMsU0FBTyxPQUFPLFVBQVUsV0FBVyxNQUFNLEtBQUssSUFBSTtBQUNwRDtBQVFBLFNBQVMsVUFBVSxPQUFnQixVQUE0QjtBQUM3RCxTQUFPLE9BQU8sVUFBVSxZQUFZLFFBQVE7QUFDOUM7QUFRQSxTQUFTLE9BQU8sT0FBZ0IsVUFBMEI7QUFDeEQsUUFBTSxTQUFTLE9BQU8sVUFBVSxXQUFXLFFBQVEsT0FBTyxVQUFVLFdBQVcsT0FBTyxLQUFLLElBQUksT0FBTztBQUN0RyxTQUFPLE9BQU8sVUFBVSxNQUFNLEtBQUssU0FBUyxLQUFLLFNBQVMsUUFBUSxTQUFTO0FBQzdFO0FBUU8sU0FBUyxnQkFBZ0IsS0FBMEI7QUFDeEQsUUFBTSxNQUFPLE9BQU8sT0FBTyxRQUFRLFdBQVcsTUFBTSxDQUFDO0FBQ3JELFFBQU0sV0FBWSxJQUFJLFlBQVksT0FBTyxJQUFJLGFBQWEsV0FBVyxJQUFJLFdBQVcsQ0FBQztBQUNyRixRQUFNLFVBQVcsSUFBSSxXQUFXLE9BQU8sSUFBSSxZQUFZLFdBQVcsSUFBSSxVQUFVLENBQUM7QUFDakYsU0FBTztBQUFBLElBQ0wsT0FBTyxTQUFTLElBQUksS0FBSztBQUFBLElBQ3pCLFVBQVU7QUFBQSxNQUNSLEtBQUssU0FBUyxTQUFTLEdBQUc7QUFBQSxNQUMxQixXQUFXLFVBQVUsU0FBUyxXQUFXLGVBQWUsU0FBUyxTQUFTO0FBQUEsTUFDMUUsV0FBVyxPQUFPLFNBQVMsV0FBVyxlQUFlLFNBQVMsU0FBUztBQUFBLE1BQ3ZFLGVBQWUsU0FBUyxTQUFTLGFBQWE7QUFBQSxNQUM5QyxjQUFjLFVBQVUsU0FBUyxjQUFjLGVBQWUsU0FBUyxZQUFZO0FBQUEsSUFDckY7QUFBQSxJQUNBLFNBQVM7QUFBQSxNQUNQLFNBQVMsU0FBUyxRQUFRLE9BQU87QUFBQSxNQUNqQyxPQUFPLFNBQVMsUUFBUSxLQUFLO0FBQUEsTUFDN0IsV0FBVyxTQUFTLFFBQVEsU0FBUztBQUFBLE1BQ3JDLFNBQVMsU0FBUyxRQUFRLE9BQU87QUFBQSxJQUNuQztBQUFBLEVBQ0Y7QUFDRjtBQVFPLFNBQVMsWUFBWSxNQUFrQixPQUE0QjtBQUN4RSxRQUFNLE1BQU8sU0FBUyxPQUFPLFVBQVUsV0FBVyxRQUFRLENBQUM7QUFDM0QsUUFBTSxPQUFPLENBQUMsS0FBOEIsS0FBYSxhQUE2QjtBQUNwRixVQUFNLFFBQVEsSUFBSSxHQUFHO0FBQ3JCLFdBQU8sT0FBTyxVQUFVLFdBQVcsTUFBTSxLQUFLLElBQUk7QUFBQSxFQUNwRDtBQUNBLFFBQU0sY0FBYyxDQUFDLEtBQThCLEtBQWEsYUFBK0I7QUFDN0YsVUFBTSxRQUFRLElBQUksR0FBRztBQUNyQixXQUFPLE9BQU8sVUFBVSxZQUFZLFFBQVE7QUFBQSxFQUM5QztBQUNBLFFBQU0sV0FBVyxDQUFDLEtBQThCLEtBQWEsYUFBNkI7QUFDeEYsV0FBTyxPQUFPLElBQUksR0FBRyxHQUFHLFFBQVE7QUFBQSxFQUNsQztBQUNBLFFBQU0sV0FBWSxJQUFJLFlBQVksT0FBTyxJQUFJLGFBQWEsV0FBVyxJQUFJLFdBQVcsQ0FBQztBQUNyRixRQUFNLFVBQVcsSUFBSSxXQUFXLE9BQU8sSUFBSSxZQUFZLFdBQVcsSUFBSSxVQUFVLENBQUM7QUFDakYsU0FBTztBQUFBLElBQ0wsT0FBTyxLQUFLLEtBQUssU0FBUyxLQUFLLEtBQUs7QUFBQSxJQUNwQyxVQUFVO0FBQUEsTUFDUixLQUFLLEtBQUssVUFBVSxPQUFPLEtBQUssU0FBUyxHQUFHO0FBQUEsTUFDNUMsV0FBVyxZQUFZLFVBQVUsYUFBYSxLQUFLLFNBQVMsU0FBUztBQUFBLE1BQ3JFLFdBQVcsU0FBUyxVQUFVLGFBQWEsS0FBSyxTQUFTLFNBQVM7QUFBQSxNQUNsRSxlQUFlLEtBQUssVUFBVSxpQkFBaUIsS0FBSyxTQUFTLGFBQWE7QUFBQSxNQUMxRSxjQUFjLFlBQVksVUFBVSxnQkFBZ0IsS0FBSyxTQUFTLFlBQVk7QUFBQSxJQUNoRjtBQUFBLElBQ0EsU0FBUztBQUFBLE1BQ1AsU0FBUyxLQUFLLFNBQVMsV0FBVyxLQUFLLFFBQVEsT0FBTztBQUFBLE1BQ3RELE9BQU8sS0FBSyxTQUFTLFNBQVMsS0FBSyxRQUFRLEtBQUs7QUFBQSxNQUNoRCxXQUFXLEtBQUssU0FBUyxhQUFhLEtBQUssUUFBUSxTQUFTO0FBQUEsTUFDNUQsU0FBUyxLQUFLLFNBQVMsV0FBVyxLQUFLLFFBQVEsT0FBTztBQUFBLElBQ3hEO0FBQUEsRUFDRjtBQUNGO0FBTU8sU0FBUyxhQUF5QjtBQUN2QyxTQUFPLGdCQUFnQixTQUFrQixXQUFXLEdBQUcsY0FBYyxDQUFDO0FBQ3hFO0FBT08sU0FBUyxXQUFXLE1BQTJCO0FBQ3BELFFBQU0sU0FBUyxnQkFBZ0IsSUFBSTtBQUNuQyxZQUFVLFdBQVcsR0FBRyxNQUFNO0FBQzlCLFNBQU87QUFDVDs7O0FDMUpBLElBQU0sZ0JBQWdCO0FBQ3RCLElBQU0sZ0JBQWdCO0FBR3RCLElBQU0sZUFBa0MsQ0FBQyxLQUFNLEtBQU0sR0FBSTtBQU96RCxTQUFTLE1BQU0sSUFBMkI7QUFDeEMsU0FBTyxJQUFJLFFBQVEsQ0FBQyxZQUFZLFdBQVcsU0FBUyxFQUFFLENBQUM7QUFDekQ7QUFvRU8sSUFBTSxjQUFOLGNBQTBCLE1BQU07QUFBQSxFQUM1QjtBQUFBLEVBQ0E7QUFBQSxFQUNBO0FBQUE7QUFBQTtBQUFBO0FBQUE7QUFBQTtBQUFBLEVBT1QsWUFBWSxRQUFnQixNQUFxQixVQUFtQyxDQUFDLEdBQUc7QUFDdEYsVUFBTSxHQUFHLE1BQU0sc0JBQU8sS0FBSyxXQUFXLEtBQUssV0FBVyxLQUFLLFdBQVcsMEJBQU0sRUFBRTtBQUM5RSxTQUFLLE9BQU87QUFDWixTQUFLLFNBQVM7QUFDZCxTQUFLLE9BQU87QUFDWixTQUFLLFlBQVksUUFBUSxjQUFjO0FBQUEsRUFDekM7QUFDRjtBQU9BLFNBQVMsYUFBYSxNQUF1QjtBQUMzQyxNQUFJLE9BQU8sU0FBUyxTQUFVLFFBQU87QUFDckMsTUFBSSxnQkFBZ0IsWUFBYSxRQUFPLE9BQU8sS0FBSyxJQUFJLEVBQUUsU0FBUyxNQUFNO0FBQ3pFLE1BQUksWUFBWSxPQUFPLElBQUksRUFBRyxRQUFPLE9BQU8sS0FBSyxLQUFLLFFBQVEsS0FBSyxZQUFZLEtBQUssVUFBVSxFQUFFLFNBQVMsTUFBTTtBQUMvRyxTQUFPO0FBQ1Q7QUFPQSxTQUFTLEtBQUssTUFBeUM7QUFDckQsU0FBTyxRQUFRLFNBQVMsS0FBSyxXQUFXLFFBQVEsS0FBSyxZQUFZLEVBQUU7QUFDckU7QUFPTyxTQUFTLG1CQUFtQixTQUE0QztBQUM3RSxRQUFNLGNBQWMsUUFBUSxlQUFlO0FBQzNDLE1BQUksS0FBc0I7QUFDMUIsTUFBSSxVQUFVO0FBQ2QsTUFBSSxRQUE4QztBQUNsRCxNQUFJLFVBQVU7QUFDZCxNQUFJLFFBQXFCO0FBQ3pCLE1BQUksVUFBVTtBQUNkLFFBQU0sVUFBVSxvQkFBSSxJQUF5SDtBQVE3SSxXQUFTLFNBQVMsTUFBbUIsUUFBdUI7QUFDMUQsUUFBSSxVQUFVLEtBQU07QUFDcEIsWUFBUTtBQUNSLFFBQUk7QUFDRixjQUFRLFVBQVUsTUFBTSxNQUFNO0FBQUEsSUFDaEMsUUFBUTtBQUFBLElBRVI7QUFBQSxFQUNGO0FBU0EsV0FBUyxPQUFPLFFBQWdCLFFBQWlDLFdBQXFDO0FBQ3BHLFVBQU0sU0FBUztBQUNmLFFBQUksQ0FBQyxVQUFVLE9BQU8sZUFBZSxHQUFHO0FBQ3RDLGFBQU8sUUFBUSxPQUFPLElBQUksWUFBWSxRQUFRLEVBQUUsU0FBUyxxQ0FBWSxHQUFHLEVBQUUsV0FBVyxLQUFLLENBQUMsQ0FBQztBQUFBLElBQzlGO0FBQ0EsVUFBTSxPQUFPLFFBQVEsS0FBSyxJQUFJLENBQUMsSUFBSSxFQUFFLE9BQU87QUFDNUMsV0FBTyxJQUFJLFFBQWlCLENBQUMsU0FBUyxXQUFXO0FBQy9DLFlBQU0sU0FBUyxXQUFXLE1BQU07QUFDOUIsZ0JBQVEsT0FBTyxJQUFJO0FBQ25CLGVBQU8sSUFBSSxZQUFZLFFBQVEsRUFBRSxTQUFTLGVBQUssQ0FBQyxDQUFDO0FBQUEsTUFDbkQsR0FBRyxTQUFTO0FBQ1osY0FBUSxJQUFJLE1BQU0sRUFBRSxTQUFTLFFBQVEsT0FBTyxPQUFPLENBQUM7QUFDcEQsYUFBTyxLQUFLLEtBQUssVUFBVSxFQUFFLFFBQVEsUUFBUSxLQUFLLENBQUMsQ0FBQztBQUFBLElBQ3RELENBQUM7QUFBQSxFQUNIO0FBUUEsV0FBUyxpQkFBaUIsT0FBZ0IsVUFBa0M7QUFDMUUsVUFBTSxRQUFRLFNBQVMsV0FBVyxTQUFTLFNBQVM7QUFDcEQsVUFBTSxRQUFRO0FBQ2QsVUFBTSxNQUFNLE9BQU8sT0FBTyxRQUFRLE9BQU8sT0FBTyxXQUFXLE9BQU8sV0FBVyxPQUFPLEtBQUs7QUFDekYsV0FBTywyQ0FBYSxLQUFLLGVBQUssR0FBRztBQUFBLEVBQ25DO0FBU0EsaUJBQWUsU0FBUyxRQUFnQixRQUFpQyxXQUFxQztBQUM1RyxVQUFNLFdBQVcsUUFBUSxTQUFTO0FBQ2xDLFFBQUksQ0FBQyxTQUFTLFFBQVMsUUFBTyxPQUFPLFFBQVEsUUFBUSxTQUFTO0FBQzlELFVBQU0sYUFBYSxJQUFJLGdCQUFnQjtBQUN2QyxVQUFNLGFBQWEsV0FBVyxNQUFNLFdBQVcsTUFBTSxHQUFHLFNBQVM7QUFDakUsUUFBSTtBQUNGLFlBQU0sVUFBa0MsRUFBRSxnQkFBZ0IsbUJBQW1CO0FBQzdFLFVBQUksU0FBUyxVQUFXLFNBQVEsZ0JBQWdCLFVBQVUsU0FBUyxTQUFTO0FBQzVFLFlBQU0sV0FBVyxNQUFNLE1BQU0sR0FBRyxTQUFTLFFBQVEsUUFBUSxRQUFRLEVBQUUsQ0FBQyxJQUFJLE1BQU0sSUFBSTtBQUFBLFFBQ2hGLFFBQVE7QUFBQSxRQUNSO0FBQUEsUUFDQSxNQUFNLEtBQUssVUFBVSxNQUFNO0FBQUEsUUFDM0IsUUFBUSxXQUFXO0FBQUEsTUFDckIsQ0FBQztBQUNELFlBQU0sT0FBUSxNQUFNLFNBQVMsS0FBSyxFQUFFLE1BQU0sT0FBTyxFQUFFLFFBQVEsVUFBVSxTQUFTLFNBQVMsUUFBUSxTQUFTLFFBQVEsU0FBUyxNQUFNLEdBQUcsRUFBRTtBQUNwSSxVQUFJLEtBQUssSUFBSSxFQUFHLFFBQU8sS0FBSztBQUM1QixZQUFNLElBQUksWUFBWSxRQUFRLElBQUk7QUFBQSxJQUNwQyxTQUFTLE9BQU87QUFDZCxVQUFJLGlCQUFpQixZQUFhLE9BQU07QUFFeEMsVUFBSSxpQkFBaUIsU0FBUyxNQUFNLFNBQVMsYUFBYyxPQUFNLElBQUksWUFBWSxRQUFRLEVBQUUsU0FBUyxlQUFLLENBQUM7QUFDMUcsVUFBSSxNQUFNLEdBQUcsZUFBZSxFQUFHLFFBQU8sT0FBTyxRQUFRLFFBQVEsU0FBUztBQUN0RSxZQUFNLElBQUksWUFBWSxRQUFRLEVBQUUsU0FBUyxpQkFBaUIsT0FBTyxRQUFRLEVBQUUsR0FBRyxFQUFFLFdBQVcsS0FBSyxDQUFDO0FBQUEsSUFDbkcsVUFBRTtBQUNBLG1CQUFhLFVBQVU7QUFBQSxJQUN6QjtBQUFBLEVBQ0Y7QUFTQSxpQkFBZSxLQUFrQixRQUFnQixTQUFrQyxDQUFDLEdBQUcsY0FBaUMsQ0FBQyxHQUFlO0FBQ3RJLFVBQU0sWUFBWSxZQUFZLGFBQWE7QUFDM0MsVUFBTSxVQUFVLFlBQVksV0FBVyxZQUFZO0FBQ25ELFVBQU0sVUFBVSxRQUFRLFNBQVM7QUFFakMsUUFBSSxDQUFDLFFBQVEsV0FBVyxDQUFDLFFBQVEsT0FBTztBQUN0QyxZQUFNLElBQUksWUFBWSxRQUFRLEVBQUUsU0FBUyx1REFBZSxHQUFHLEVBQUUsV0FBVyxLQUFLLENBQUM7QUFBQSxJQUNoRjtBQUNBLFFBQUksWUFBcUI7QUFDekIsYUFBUyxVQUFVLEdBQUcsV0FBVyxTQUFTLFdBQVcsR0FBRztBQUN0RCxVQUFJO0FBQ0YsZUFBUSxNQUFNLFNBQVMsUUFBUSxRQUFRLFNBQVM7QUFBQSxNQUNsRCxTQUFTLE9BQU87QUFDZCxvQkFBWTtBQUVaLFlBQUksRUFBRSxpQkFBaUIsZ0JBQWdCLENBQUMsTUFBTSxVQUFXLE9BQU07QUFDL0QsWUFBSSxZQUFZLFFBQVM7QUFDekIsY0FBTSxPQUFPLFlBQVksT0FBTyxLQUFLLFlBQVksWUFBWSxTQUFTLENBQUMsS0FBSztBQUM1RSxnQkFBUSxJQUFJLEtBQUssR0FBRyxNQUFNLHlEQUFZLE9BQU8sR0FBSSw2QkFBUyxVQUFVLENBQUMsSUFBSSxPQUFPLFFBQUc7QUFDbkYsY0FBTSxNQUFNLElBQUk7QUFBQSxNQUNsQjtBQUFBLElBQ0Y7QUFDQSxVQUFNLHFCQUFxQixRQUFRLFlBQVksSUFBSSxZQUFZLFFBQVEsRUFBRSxTQUFTLDJCQUFPLENBQUM7QUFBQSxFQUM1RjtBQU1BLFdBQVMsV0FBaUI7QUFDeEIsUUFBSSxNQUFPLGNBQWEsS0FBSztBQUM3QixRQUFJLFFBQVM7QUFDYixZQUFRLFdBQVcsU0FBUyxPQUFPO0FBQ25DLGNBQVUsS0FBSyxJQUFJLGVBQWUsVUFBVSxDQUFDO0FBQUEsRUFDL0M7QUFNQSxXQUFTLFVBQWdCO0FBQ3ZCLFFBQUksUUFBUztBQUNiLFVBQU0sV0FBVyxRQUFRLFNBQVM7QUFDbEMsUUFBSSxDQUFDLFNBQVMsT0FBTztBQUNuQixlQUFTLGdCQUFnQiw4QkFBVTtBQUNuQyxlQUFTO0FBQ1Q7QUFBQSxJQUNGO0FBQ0EsVUFBTSxPQUFRLFdBQTZDO0FBQzNELFFBQUksQ0FBQyxNQUFNO0FBQ1QsZUFBUyxnQkFBZ0IsMkVBQW1DO0FBQzVEO0FBQUEsSUFDRjtBQUNBLGFBQVMsWUFBWTtBQUNyQixRQUFJLE1BQU0sU0FBUztBQUNuQixRQUFJLFNBQVMsUUFBUyxRQUFPLEdBQUcsSUFBSSxTQUFTLEdBQUcsSUFBSSxNQUFNLEdBQUcsZ0JBQWdCLG1CQUFtQixTQUFTLE9BQU8sQ0FBQztBQUNqSCxRQUFJO0FBQ0osUUFBSTtBQUNGLGVBQVMsSUFBSSxLQUFLLEdBQUc7QUFBQSxJQUN2QixTQUFTLE9BQU87QUFDZCxjQUFRLElBQUksS0FBSyxxQ0FBYSxNQUFnQixPQUFPO0FBQ3JELGVBQVM7QUFDVDtBQUFBLElBQ0Y7QUFDQSxTQUFLO0FBQ0wsV0FBTyxTQUFTLE1BQVk7QUFDMUIsZ0JBQVU7QUFDVixlQUFTLFdBQVc7QUFDcEIsY0FBUSxJQUFJLEtBQUssa0RBQWU7QUFBQSxJQUNsQztBQUNBLFdBQU8sWUFBWSxDQUFDLFVBQWdCO0FBQ2xDLFVBQUk7QUFDSixVQUFJO0FBQ0Ysa0JBQVUsS0FBSyxNQUFNLGFBQWEsTUFBTSxJQUFJLENBQUM7QUFBQSxNQUUvQyxRQUFRO0FBQ047QUFBQSxNQUNGO0FBQ0EsWUFBTSxPQUFRLFdBQVcsT0FBTyxZQUFZLFdBQVcsVUFBVSxDQUFDO0FBQ2xFLFVBQUksS0FBSyxRQUFRLFFBQVEsSUFBSSxLQUFLLElBQUksR0FBRztBQUN2QyxjQUFNLE9BQU8sUUFBUSxJQUFJLEtBQUssSUFBSTtBQUNsQyxZQUFJLENBQUMsS0FBTTtBQUNYLGdCQUFRLE9BQU8sS0FBSyxJQUFJO0FBQ3hCLHFCQUFhLEtBQUssS0FBSztBQUN2QixZQUFJLEtBQUssV0FBVyxRQUFRLEtBQUssWUFBWSxFQUFHLE1BQUssUUFBUSxLQUFLLElBQUk7QUFBQSxZQUNqRSxNQUFLLE9BQU8sSUFBSSxZQUFZLE1BQU0sSUFBSSxDQUFDO0FBQzVDO0FBQUEsTUFDRjtBQUNBLFVBQUksS0FBSyxXQUFXO0FBQ2xCLFlBQUk7QUFDRixrQkFBUSxVQUFVLElBQW1CO0FBQUEsUUFDdkMsU0FBUyxPQUFPO0FBQ2Qsa0JBQVEsSUFBSSxLQUFLLDhDQUFZLE1BQWdCLE9BQU87QUFBQSxRQUN0RDtBQUFBLE1BQ0Y7QUFBQSxJQUNGO0FBQ0EsV0FBTyxVQUFVLENBQUMsVUFBZ0I7QUFDaEMsVUFBSSxPQUFPLE9BQVEsTUFBSztBQUN4QixpQkFBVyxDQUFDLE1BQU0sSUFBSSxLQUFLLFNBQVM7QUFDbEMscUJBQWEsS0FBSyxLQUFLO0FBQ3ZCLGFBQUssT0FBTyxJQUFJLFlBQVksTUFBTSxFQUFFLFNBQVMsMkJBQU8sQ0FBQyxDQUFDO0FBQ3RELGdCQUFRLE9BQU8sSUFBSTtBQUFBLE1BQ3JCO0FBQ0EsVUFBSSxDQUFDLFNBQVM7QUFDWixpQkFBUyxnQkFBZ0IsUUFBUSxPQUFPLFFBQVEsRUFBRSxFQUFFO0FBQ3BELGlCQUFTO0FBQUEsTUFDWDtBQUFBLElBQ0Y7QUFDQSxXQUFPLFVBQVUsTUFBWTtBQUFBLElBRTdCO0FBQUEsRUFDRjtBQUVBLFNBQU87QUFBQSxJQUNMO0FBQUEsSUFDQSxRQUFjO0FBQ1osVUFBSSxDQUFDLFFBQVM7QUFDZCxnQkFBVTtBQUNWLGdCQUFVO0FBQ1YsY0FBUTtBQUFBLElBQ1Y7QUFBQSxJQUNBLE9BQWE7QUFDWCxnQkFBVTtBQUNWLFVBQUksTUFBTyxjQUFhLEtBQUs7QUFDN0IsY0FBUTtBQUNSLGVBQVMsU0FBUztBQUNsQixVQUFJO0FBQ0YsWUFBSSxNQUFNO0FBQUEsTUFDWixRQUFRO0FBQUEsTUFFUjtBQUNBLFdBQUs7QUFBQSxJQUNQO0FBQUEsSUFDQSxVQUFnQjtBQUNkLFdBQUssS0FBSztBQUNWLFdBQUssTUFBTTtBQUFBLElBQ2I7QUFBQSxJQUNBLElBQUksUUFBcUI7QUFDdkIsYUFBTztBQUFBLElBQ1Q7QUFBQSxFQUNGO0FBQ0Y7OztBQ2hYTyxTQUFTLFdBQVcsU0FBcUQ7QUFDOUUsTUFBSSxNQUFNLFFBQVEsT0FBTyxFQUFHLFFBQU87QUFDbkMsTUFBSSxPQUFPLFlBQVksWUFBWSxRQUFTLFFBQU8sQ0FBQyxFQUFFLE1BQU0sUUFBUSxNQUFNLEVBQUUsTUFBTSxRQUFRLEVBQUUsQ0FBQztBQUM3RixTQUFPLENBQUM7QUFDVjtBQVFBLFNBQVMsV0FBVyxTQUF3QixLQUFxQjtBQUMvRCxRQUFNLFFBQVEsUUFBUSxPQUFPLEdBQUc7QUFDaEMsU0FBTyxPQUFPLFVBQVUsV0FBVyxRQUFRLE9BQU8sVUFBVSxXQUFXLE9BQU8sS0FBSyxJQUFJO0FBQ3pGO0FBUU8sU0FBUyxVQUFVLFNBQTRDO0FBQ3BFLFNBQU8sV0FBVyxPQUFPLEVBQ3RCLElBQUksQ0FBQyxZQUFZO0FBQ2hCLFFBQUksUUFBUSxTQUFTLE9BQVEsUUFBTyxXQUFXLFNBQVMsTUFBTTtBQUM5RCxRQUFJLFFBQVEsU0FBUyxLQUFNLFFBQU8sT0FBTyxXQUFXLFNBQVMsSUFBSSxDQUFDO0FBQ2xFLFFBQUksUUFBUSxTQUFTLFFBQVMsUUFBTyxVQUFVLFdBQVcsU0FBUyxJQUFJLENBQUM7QUFDeEUsV0FBTyxJQUFJLFFBQVEsSUFBSTtBQUFBLEVBQ3pCLENBQUMsRUFDQSxLQUFLLEVBQUU7QUFDWjtBQW1DTyxTQUFTLE9BQU8sT0FBMEY7QUFDL0csTUFBSSxNQUFNLGNBQWMsYUFBYSxNQUFNLGNBQWMsZUFBZ0IsUUFBTyxFQUFFLE1BQU0sU0FBUyxRQUFRLElBQUksS0FBSyxHQUFHO0FBQ3JILE1BQUksTUFBTSxpQkFBaUIsV0FBVyxNQUFNLGFBQWEsUUFBVztBQUNsRSxVQUFNLFNBQVMsT0FBTyxNQUFNLFFBQVE7QUFDcEMsV0FBTyxFQUFFLE1BQU0sU0FBUyxRQUFRLEtBQUssU0FBUyxNQUFNLEdBQUc7QUFBQSxFQUN6RDtBQUNBLE1BQUksTUFBTSxpQkFBaUIsYUFBYSxNQUFNLFlBQVksUUFBVztBQUNuRSxVQUFNLFNBQVMsT0FBTyxNQUFNLE9BQU87QUFDbkMsV0FBTyxFQUFFLE1BQU0sV0FBVyxRQUFRLEtBQUssV0FBVyxNQUFNLEdBQUc7QUFBQSxFQUM3RDtBQUNBLFNBQU8sRUFBRSxNQUFNLFNBQVMsUUFBUSxJQUFJLEtBQUssR0FBRztBQUM5QztBQU9PLFNBQVMsY0FBYyxPQUE0QjtBQUN4RCxRQUFNLE9BQU8sTUFBTSxhQUFhO0FBQ2hDLE1BQUksU0FBUyxhQUFhLFNBQVMsZ0JBQWdCO0FBQ2pELFVBQU0sUUFBUSxNQUFNLGVBQWUsTUFBTSxnQkFBZ0IsTUFBTSxtQkFBbUI7QUFDbEYsV0FBTyxHQUFHLElBQUksR0FBRyxRQUFRLE1BQU0sT0FBTyxLQUFLLElBQUksRUFBRTtBQUFBLEVBQ25EO0FBQ0EsUUFBTSxFQUFFLE1BQU0sT0FBTyxJQUFJLE9BQU8sS0FBSztBQUNyQyxRQUFNLE1BQU0sT0FBTyxNQUFNLFdBQVcsR0FBRztBQUN2QyxRQUFNQyxRQUFPLE1BQU0sUUFBUSxRQUFRLE1BQU0sUUFBUSxZQUFZO0FBQzdELFFBQU0sT0FBTyxVQUFVLE1BQU0sT0FBTztBQUNwQyxRQUFNLFFBQVEsS0FBSyxTQUFTLEtBQUssR0FBRyxLQUFLLE1BQU0sR0FBRyxFQUFFLENBQUMsV0FBTTtBQUMzRCxTQUFPLEdBQUcsSUFBSSxJQUFJLElBQUksSUFBSSxNQUFNLFdBQU0sR0FBRyxHQUFHQSxRQUFPLElBQUlBLEtBQUksTUFBTSxFQUFFLEtBQUssS0FBSztBQUMvRTs7O0FDdkdBLE9BQU8sU0FBUztBQUNoQixTQUFTLGNBQUFDLGFBQVksZ0JBQUFDLHFCQUFvQjtBQUN6QyxTQUFTLFFBQUFDLGFBQVk7QUFNZCxJQUFNLGdCQUFnQjtBQTRCN0IsU0FBUyxhQUFhLE1BQXVCO0FBQzNDLE1BQUk7QUFDRixRQUFJLE9BQU9DLGNBQWEsTUFBTSxNQUFNO0FBQ3BDLFFBQUksS0FBSyxXQUFXLENBQUMsTUFBTSxNQUFRLFFBQU8sS0FBSyxNQUFNLENBQUM7QUFDdEQsV0FBTyxLQUFLLE1BQU0sSUFBSTtBQUFBLEVBQ3hCLFFBQVE7QUFDTixXQUFPO0FBQUEsRUFDVDtBQUNGO0FBUUEsU0FBUyxTQUFTLE9BQWdCLEtBQXNDO0FBQ3RFLE1BQUksQ0FBQyxTQUFTLE9BQU8sVUFBVSxTQUFVLFFBQU8sQ0FBQztBQUNqRCxRQUFNLFFBQVMsTUFBa0MsR0FBRztBQUNwRCxTQUFPLFNBQVMsT0FBTyxVQUFVLFdBQVksUUFBb0MsQ0FBQztBQUNwRjtBQVFBLFNBQVMsU0FBUyxPQUFnQixLQUFxQjtBQUNyRCxNQUFJLENBQUMsU0FBUyxPQUFPLFVBQVUsU0FBVSxRQUFPO0FBQ2hELFFBQU0sUUFBUyxNQUFrQyxHQUFHO0FBQ3BELFNBQU8sT0FBTyxVQUFVLFdBQVcsUUFBUTtBQUM3QztBQU9BLFNBQVMsV0FBVyxNQUErQztBQUNqRSxNQUFJLENBQUMsTUFBTSxRQUFRLElBQUksRUFBRyxRQUFPO0FBQ2pDLFFBQU0sUUFBUSxLQUFLLE9BQU8sQ0FBQyxTQUEwQyxRQUFRLElBQUksS0FBSyxPQUFPLFNBQVMsUUFBUTtBQUM5RyxTQUFPLE1BQU0sS0FBSyxDQUFDLFNBQVMsS0FBSyxXQUFXLEtBQUssS0FBSyxNQUFNLENBQUMsS0FBSztBQUNwRTtBQU9PLFNBQVMsY0FBYyxLQUEwQjtBQUN0RCxRQUFNLFNBQVMsT0FBTyxPQUFPLEVBQUUsRUFBRSxLQUFLO0FBQ3RDLE1BQUksQ0FBQyxPQUFRLFFBQU8sRUFBRSxXQUFXLE9BQU8sUUFBUSw0Q0FBbUIsS0FBSyxJQUFJLE9BQU8sSUFBSSxTQUFTLElBQUksU0FBUyxHQUFHO0FBQ2hILE1BQUksZUFBZSxLQUFLLE1BQU0sR0FBRztBQUMvQixXQUFPLEVBQUUsV0FBVyxPQUFPLFFBQVEsbUlBQW9DLEtBQUssUUFBUSxPQUFPLElBQUksU0FBUyxJQUFJLFNBQVMsR0FBRztBQUFBLEVBQzFIO0FBQ0EsUUFBTSxRQUFRQyxNQUFLLFFBQVEsV0FBVztBQUN0QyxNQUFJLENBQUNDLFlBQVcsS0FBSyxHQUFHO0FBQ3RCLFdBQU8sRUFBRSxXQUFXLE9BQU8sUUFBUSxVQUFLLE1BQU0sdUZBQTJCLEtBQUssUUFBUSxPQUFPLElBQUksU0FBUyxJQUFJLFNBQVMsR0FBRztBQUFBLEVBQzVIO0FBQ0EsUUFBTSxVQUFVRCxNQUFLLFFBQVEsVUFBVTtBQUN2QyxRQUFNLFVBQVUsYUFBYUEsTUFBSyxRQUFRLGNBQWMsQ0FBQztBQUN6RCxRQUFNLE1BQU0sYUFBYUEsTUFBSyxRQUFRLGNBQWMsQ0FBQztBQUNyRCxRQUFNLFVBQVUsU0FBUyxTQUFTLFNBQVMsS0FBSyxTQUFTLEtBQUssU0FBUyxLQUFLO0FBQzVFLFNBQU8sRUFBRSxXQUFXLE1BQU0sUUFBUSxJQUFJLEtBQUssUUFBUSxPQUFPLFNBQVNDLFlBQVcsT0FBTyxJQUFJLFVBQVUsSUFBSSxRQUFRO0FBQ2pIO0FBU08sU0FBUyxtQkFBbUIsS0FBYSxLQUErQjtBQUM3RSxRQUFNLFNBQVNELE1BQUssT0FBTyxPQUFPLEVBQUUsRUFBRSxLQUFLLEdBQUcsUUFBUTtBQUN0RCxRQUFNLFNBQVMsYUFBYUEsTUFBSyxRQUFRLGFBQWEsQ0FBQztBQUN2RCxRQUFNLE1BQU0sYUFBYUEsTUFBSyxRQUFRLFVBQVUsT0FBTyxPQUFPLEVBQUUsRUFBRSxLQUFLLENBQUMsT0FBTyxDQUFDO0FBQ2hGLFFBQU0sV0FBVyxTQUFTLEtBQUssTUFBTSxNQUFNO0FBQzNDLFFBQU0sVUFBVSxXQUFXLENBQUMsR0FBRyxJQUFJLENBQUMsUUFBUSxHQUFHLEVBQUUsT0FBTyxDQUFDLFNBQVMsU0FBUyxJQUFJO0FBQy9FLE1BQUksT0FBdUM7QUFDM0MsTUFBSSxLQUFxQztBQUN6QyxhQUFXLFVBQVUsU0FBUztBQUM1QixVQUFNLFdBQVcsU0FBUyxRQUFRLFVBQVU7QUFDNUMsVUFBTSxZQUFZLFdBQVcsU0FBUyxXQUFXO0FBQ2pELFVBQU0sVUFBVSxXQUFXLFNBQVMsU0FBUztBQUM3QyxRQUFJLFVBQVcsUUFBTztBQUN0QixRQUFJLFFBQVMsTUFBSztBQUFBLEVBQ3BCO0FBQ0EsUUFBTSxhQUE2QztBQUNuRCxRQUFNLFdBQTJDO0FBT2pELFFBQU0sU0FBUyxDQUFDLFdBQW1EO0FBQ2pFLFVBQU0sT0FBTyxTQUFTLFFBQVEsTUFBTTtBQUNwQyxXQUFPLENBQUMsUUFBUSxTQUFTLGFBQWEsU0FBUyxPQUFPLGNBQWM7QUFBQSxFQUN0RTtBQU9BLFFBQU0sU0FBUyxDQUFDLFdBQW1EO0FBQ2pFLFFBQUksQ0FBQyxPQUFRLFFBQU87QUFDcEIsVUFBTSxPQUFPLE9BQU87QUFDcEIsV0FBTyxPQUFPLFNBQVMsV0FBVyxPQUFPLElBQUksSUFBSSxPQUFPLFNBQVMsV0FBVyxPQUFPO0FBQUEsRUFDckY7QUFPQSxRQUFNLFNBQVMsQ0FBQyxXQUFtRDtBQUNqRSxVQUFNLE9BQU8sU0FBUyxRQUFRLE1BQU07QUFDcEMsV0FBTyxRQUFRLFNBQVMsTUFBTyxLQUFLLFdBQVcsR0FBRyxJQUFJLE9BQU8sSUFBSSxJQUFJLEtBQU07QUFBQSxFQUM3RTtBQUVBLFFBQU0sV0FBVyxPQUFPLFVBQVU7QUFDbEMsUUFBTSxTQUFTLE9BQU8sUUFBUTtBQUM5QixRQUFNLFlBQVksU0FBUyxZQUFZLGFBQWE7QUFDcEQsUUFBTSxVQUFVLFNBQVMsVUFBVSxhQUFhO0FBQ2hELGlCQUFlLFNBQVM7QUFDeEIsaUJBQWUsT0FBTztBQUN0QixTQUFPO0FBQUEsSUFDTCxTQUFTLFdBQVcsVUFBVSxPQUFPLFVBQVUsQ0FBQyxJQUFJLFFBQVEsR0FBRyxPQUFPLFVBQVUsQ0FBQyxLQUFLO0FBQUEsSUFDdEYsT0FBTyxTQUFTLFFBQVEsT0FBTyxRQUFRLENBQUMsSUFBSSxNQUFNLEdBQUcsT0FBTyxRQUFRLENBQUMsS0FBSztBQUFBLElBQzFFO0FBQUEsSUFDQTtBQUFBLElBQ0EsT0FBTyxRQUFRLFlBQVksTUFBTTtBQUFBLEVBQ25DO0FBQ0Y7QUFPTyxTQUFTLGlCQUFpQixLQUFvRDtBQUNuRixNQUFJO0FBQ0YsVUFBTSxTQUFTLElBQUksSUFBSSxPQUFPLE9BQU8sRUFBRSxDQUFDO0FBQ3hDLFVBQU0sT0FBTyxPQUFPLE9BQU8sU0FBUyxPQUFPLGFBQWEsWUFBWSxPQUFPLGFBQWEsU0FBUyxNQUFNLEdBQUc7QUFDMUcsV0FBTyxPQUFPLFlBQVksT0FBTyxFQUFFLE1BQU0sT0FBTyxVQUFVLEtBQUssSUFBSTtBQUFBLEVBQ3JFLFFBQVE7QUFDTixXQUFPO0FBQUEsRUFDVDtBQUNGO0FBUU8sU0FBUyxTQUFTLFFBQXdDLFVBQWtDLENBQUMsR0FBcUI7QUFDdkgsUUFBTSxZQUFZLFFBQVEsYUFBYTtBQUN2QyxTQUFPLElBQUksUUFBaUIsQ0FBQyxZQUFZO0FBQ3ZDLFFBQUksVUFBVTtBQUNkLFVBQU0sU0FBUyxJQUFJLFFBQVEsRUFBRSxNQUFNLE9BQU8sTUFBTSxNQUFNLE9BQU8sS0FBSyxDQUFDO0FBTW5FLFVBQU0sU0FBUyxDQUFDLFVBQXlCO0FBQ3ZDLFVBQUksUUFBUztBQUNiLGdCQUFVO0FBQ1YsYUFBTyxRQUFRO0FBQ2YsY0FBUSxLQUFLO0FBQUEsSUFDZjtBQUNBLFdBQU8sV0FBVyxXQUFXLE1BQU0sT0FBTyxLQUFLLENBQUM7QUFDaEQsV0FBTyxLQUFLLFdBQVcsTUFBTSxPQUFPLElBQUksQ0FBQztBQUN6QyxXQUFPLEtBQUssU0FBUyxNQUFNLE9BQU8sS0FBSyxDQUFDO0FBQUEsRUFDMUMsQ0FBQztBQUNIO0FBU0EsZUFBc0IsZUFBZSxVQUEwQixVQUFrQyxDQUFDLEdBQXFCO0FBQ3JILE1BQUksQ0FBQyxTQUFTLFFBQVMsUUFBTztBQUM5QixNQUFJO0FBQ0YsVUFBTSxVQUFrQyxFQUFFLGdCQUFnQixtQkFBbUI7QUFDN0UsUUFBSSxTQUFTLFVBQVcsU0FBUSxnQkFBZ0IsVUFBVSxTQUFTLFNBQVM7QUFDNUUsVUFBTSxXQUFXLE1BQU0sTUFBTSxHQUFHLFNBQVMsUUFBUSxRQUFRLFFBQVEsRUFBRSxDQUFDLG1CQUFtQjtBQUFBLE1BQ3JGLFFBQVE7QUFBQSxNQUNSO0FBQUEsTUFDQSxNQUFNO0FBQUEsTUFDTixRQUFRLFlBQVksUUFBUSxRQUFRLGFBQWEsSUFBSTtBQUFBLElBQ3ZELENBQUM7QUFDRCxVQUFNLE9BQVEsTUFBTSxTQUFTLEtBQUssRUFBRSxNQUFNLE1BQU0sSUFBSTtBQUNwRCxXQUFPLFFBQVEsU0FBUyxLQUFLLFdBQVcsUUFBUSxLQUFLLFlBQVksRUFBRTtBQUFBLEVBQ3JFLFFBQVE7QUFDTixXQUFPO0FBQUEsRUFDVDtBQUNGOzs7QUM5T0EsU0FBUyxVQUFVLGFBQWE7QUFFaEMsU0FBUyxtQkFBbUI7QUFDNUIsU0FBUyxjQUFBRSxhQUFZLGNBQUFDLG1CQUFrQjtBQUN2QyxTQUFTLFFBQUFDLGFBQVk7OztBQ2lEckIsSUFBTSxZQUFZLEtBQUs7QUFHaEIsSUFBTSxxQkFBTixjQUFpQyxNQUFNO0FBQUEsRUFDbkM7QUFBQSxFQUNBO0FBQUE7QUFBQTtBQUFBO0FBQUE7QUFBQTtBQUFBLEVBT1QsWUFBWSxTQUFpQixVQUE4QyxDQUFDLEdBQUc7QUFDN0UsVUFBTSxPQUFPO0FBQ2IsU0FBSyxPQUFPO0FBQ1osU0FBSyxTQUFTLFFBQVEsVUFBVTtBQUNoQyxTQUFLLE9BQU8sUUFBUSxRQUFRO0FBQUEsRUFDOUI7QUFDRjtBQU9PLFNBQVMsb0JBQW9CLFNBQThDO0FBQ2hGLFFBQU0sRUFBRSxNQUFNLFVBQVUsSUFBSSxJQUFJO0FBQ2hDLE1BQUksUUFBUTtBQUNaLE1BQUksVUFBVTtBQUNkLE1BQUksZ0JBQWdCO0FBTXBCLFdBQVMsT0FBZTtBQUN0QixXQUFPLG9CQUFvQixLQUFLLENBQUM7QUFBQSxFQUNuQztBQU1BLGlCQUFlLFFBQXlCO0FBQ3RDLFVBQU0sS0FBSyxTQUFTO0FBQ3BCLFFBQUksU0FBUyxrQkFBa0IsTUFBTSxLQUFLLElBQUksSUFBSSxVQUFVLFVBQVcsUUFBTztBQUM5RSxRQUFJLENBQUMsR0FBSSxPQUFNLElBQUksbUJBQW1CLG9FQUF1QixFQUFFLE1BQU0sY0FBYyxDQUFDO0FBQ3BGLG1CQUFlLEVBQUU7QUFDakIsUUFBSTtBQUNKLFFBQUk7QUFDRixpQkFBVyxNQUFNLE1BQU0sR0FBRyxLQUFLLENBQUMsY0FBYztBQUFBLFFBQzVDLFFBQVE7QUFBQSxRQUNSLFNBQVMsRUFBRSxnQkFBZ0IsbUJBQW1CO0FBQUEsUUFDOUMsTUFBTSxLQUFLLFVBQVUsRUFBRSxVQUFVLEdBQUcsQ0FBQztBQUFBLFFBQ3JDLFFBQVEsWUFBWSxRQUFRLElBQUs7QUFBQSxNQUNuQyxDQUFDO0FBQUEsSUFDSCxTQUFTLE9BQU87QUFDZCxZQUFNLElBQUksbUJBQW1CLHVEQUFvQixLQUFLLENBQUMsZUFBTSxNQUFnQixPQUFPLElBQUksRUFBRSxNQUFNLFVBQVUsQ0FBQztBQUFBLElBQzdHO0FBQ0EsVUFBTSxPQUFRLE1BQU0sU0FBUyxLQUFLLEVBQUUsTUFBTSxPQUFPLENBQUMsRUFBRTtBQUNwRCxRQUFJLEtBQUssb0JBQW9CO0FBQzNCLFlBQU0sSUFBSSxtQkFBbUIsbUhBQThCLEVBQUUsUUFBUSxLQUFLLE1BQU0sY0FBYyxDQUFDO0FBQUEsSUFDakc7QUFDQSxRQUFJLENBQUMsS0FBSyxXQUFXLENBQUMsS0FBSyxPQUFPO0FBQ2hDLFlBQU0sSUFBSSxtQkFBbUIsS0FBSyxXQUFXLGtHQUE0QixFQUFFLFFBQVEsU0FBUyxRQUFRLE1BQU0sZUFBZSxDQUFDO0FBQUEsSUFDNUg7QUFDQSxtQkFBZSxLQUFLLEtBQUs7QUFDekIsWUFBUSxLQUFLO0FBQ2IsY0FBVSxLQUFLLElBQUk7QUFDbkIsb0JBQWdCO0FBQ2hCLFdBQU87QUFBQSxFQUNUO0FBU0EsaUJBQWUsSUFBTyxNQUFjLE9BQTRDLENBQUMsR0FBRyxPQUFPLE1BQWtCO0FBQzNHLFVBQU0sVUFBa0MsRUFBRSxnQkFBZ0IsbUJBQW1CO0FBQzdFLFFBQUksS0FBTSxTQUFRLGtCQUFrQixJQUFJLE1BQU0sTUFBTTtBQUNwRCxRQUFJO0FBQ0osUUFBSTtBQUNGLGlCQUFXLE1BQU0sTUFBTSxLQUFLLElBQUksTUFBTTtBQUFBLFFBQ3BDLFFBQVEsS0FBSyxVQUFVO0FBQUEsUUFDdkI7QUFBQSxRQUNBLE1BQU0sS0FBSyxTQUFTLFNBQVksU0FBWSxLQUFLLFVBQVUsS0FBSyxJQUFJO0FBQUEsUUFDcEUsUUFBUSxZQUFZLFFBQVEsR0FBSztBQUFBLE1BQ25DLENBQUM7QUFBQSxJQUNILFNBQVMsT0FBTztBQUNkLFlBQU0sSUFBSSxtQkFBbUIsdURBQW9CLEtBQUssQ0FBQyxlQUFNLE1BQWdCLE9BQU8sSUFBSSxFQUFFLE1BQU0sVUFBVSxDQUFDO0FBQUEsSUFDN0c7QUFDQSxVQUFNLE9BQVEsTUFBTSxTQUFTLEtBQUssRUFBRSxNQUFNLE9BQU8sQ0FBQyxFQUFFO0FBQ3BELFFBQUksU0FBUyxXQUFXLE9BQU8sS0FBTSxTQUFRO0FBQzdDLFFBQUksQ0FBQyxTQUFTLElBQUk7QUFDaEIsWUFBTSxJQUFJLG1CQUFtQixNQUFNLFdBQVcsZ0RBQXVCLFNBQVMsTUFBTSxJQUFJO0FBQUEsUUFDdEYsUUFBUSxTQUFTO0FBQUEsUUFDakIsTUFBTSxTQUFTLFdBQVcsTUFBTSxpQkFBaUI7QUFBQSxNQUNuRCxDQUFDO0FBQUEsSUFDSDtBQUNBLFdBQU87QUFBQSxFQUNUO0FBRUEsU0FBTztBQUFBLElBQ0w7QUFBQSxJQUNBO0FBQUEsSUFDQSxNQUFNLFVBQTRCO0FBQ2hDLFVBQUk7QUFDRixjQUFNLFdBQVcsTUFBTSxNQUFNLEdBQUcsS0FBSyxDQUFDLGVBQWUsRUFBRSxRQUFRLFlBQVksUUFBUSxHQUFJLEVBQUUsQ0FBQztBQUMxRixlQUFPLFNBQVMsU0FBUztBQUFBLE1BQzNCLFFBQVE7QUFDTixlQUFPO0FBQUEsTUFDVDtBQUFBLElBQ0Y7QUFBQSxJQUNBLE1BQU0sWUFBd0M7QUFDNUMsWUFBTSxPQUFPLE1BQU0sSUFBMEIsZ0JBQWdCO0FBQzdELFlBQU0sT0FBTyxNQUFNLFFBQVEsS0FBSyxJQUFJLElBQUksS0FBSyxPQUFPLENBQUM7QUFDckQsYUFBTyxLQUNKLE9BQU8sQ0FBQyxTQUEwQyxRQUFRLElBQUksS0FBSyxPQUFPLFNBQVMsUUFBUSxFQUMzRixJQUFJLENBQUMsU0FBUztBQUNiLGNBQU0sVUFBVyxLQUFLLFdBQVcsT0FBTyxLQUFLLFlBQVksV0FBVyxLQUFLLFVBQVUsQ0FBQztBQUNwRixjQUFNLE1BQU0sUUFBUSxPQUFPLEtBQUssT0FBTztBQUN2QyxlQUFPO0FBQUEsVUFDTCxLQUFLLE9BQU8sS0FBSyxHQUFHLEtBQUs7QUFBQSxVQUN6QixNQUFNLE9BQU8sS0FBSyxTQUFTLFdBQVcsS0FBSyxPQUFPO0FBQUEsVUFDbEQsVUFBVSxLQUFLLGFBQWE7QUFBQSxVQUM1QixXQUFXLEtBQUssY0FBYztBQUFBLFVBQzlCLFVBQVUsS0FBSyxhQUFhO0FBQUEsVUFDNUIsUUFBUSxPQUFPLEtBQUssV0FBVyxXQUFXLEtBQUssU0FBUztBQUFBLFVBQ3hELE9BQU8sT0FBTyxLQUFLLFVBQVUsV0FBVyxLQUFLLFFBQVE7QUFBQSxVQUNyRCxLQUFLLFFBQVEsSUFBSSxLQUFLLE9BQU8sT0FBTyxFQUFFLEVBQUUsS0FBSztBQUFBLFVBQzdDLFVBQVUsT0FBTyxRQUFRLGFBQWEsV0FBVyxRQUFRLFdBQVc7QUFBQSxRQUN0RTtBQUFBLE1BQ0YsQ0FBQyxFQUNBLE9BQU8sQ0FBQyxTQUFTLEtBQUssTUFBTSxDQUFDO0FBQUEsSUFDbEM7QUFBQSxJQUNBLE1BQU0sS0FBSyxLQUF3RDtBQUNqRSxZQUFNLE9BQU8sTUFBTSxJQUE2QyxrQkFBa0IsR0FBRyxTQUFTLEVBQUUsUUFBUSxPQUFPLENBQUM7QUFDaEgsVUFBSSxLQUFLLDBCQUFXLEdBQUcsc0JBQU8sS0FBSyxVQUFVLGlCQUFPLEtBQUssV0FBVyxjQUFJLEVBQUU7QUFDMUUsYUFBTyxFQUFFLElBQUksS0FBSyxZQUFZLE1BQU0sU0FBUyxLQUFLLFlBQVksS0FBSyxVQUFVLEtBQUssNEJBQVE7QUFBQSxJQUM1RjtBQUFBLElBQ0EsTUFBTSxPQUFPLEtBQXdEO0FBQ25FLFlBQU0sT0FBTyxNQUFNLElBQTZDLGtCQUFrQixHQUFHLFdBQVcsRUFBRSxRQUFRLE9BQU8sQ0FBQztBQUNsSCxVQUFJLEtBQUssZ0NBQVksR0FBRyw0QkFBUSxLQUFLLFVBQVUsaUJBQU8sS0FBSyxXQUFXLGNBQUksRUFBRTtBQUM1RSxhQUFPLEVBQUUsSUFBSSxLQUFLLFlBQVksTUFBTSxTQUFTLEtBQUssWUFBWSxLQUFLLFVBQVUsS0FBSyw0QkFBUTtBQUFBLElBQzVGO0FBQUEsSUFDQSxhQUFtQjtBQUNqQixjQUFRO0FBQ1IsZ0JBQVU7QUFDVixzQkFBZ0I7QUFBQSxJQUNsQjtBQUFBLEVBQ0Y7QUFDRjs7O0FEeEhBLElBQU0sZ0JBQWdCO0FBQ3RCLElBQU0saUJBQWlCO0FBT3ZCLFNBQVNDLE9BQU0sSUFBMkI7QUFDeEMsU0FBTyxJQUFJLFFBQVEsQ0FBQyxZQUFZO0FBQzlCLGVBQVcsU0FBUyxFQUFFO0FBQUEsRUFDeEIsQ0FBQztBQUNIO0FBdUJPLFNBQVMsbUJBQTJCO0FBQ3pDLFFBQU0sT0FBTyxZQUFZLEVBQUUsRUFBRSxTQUFTLFdBQVcsRUFBRSxRQUFRLFNBQVMsRUFBRTtBQUN0RSxTQUFPLEtBQUssS0FBSyxNQUFNLEdBQUcsRUFBRSxDQUFDO0FBQy9CO0FBYU8sU0FBUyxlQUNkLE1BQ0EsUUFDQSxVQUEyQyxDQUFDLEdBQzVCO0FBQ2hCLFFBQU0sTUFBTSxPQUFPLFVBQVUsRUFBRSxFQUFFLEtBQUs7QUFDdEMsUUFBTSxNQUFNLENBQUMsR0FBRyxJQUFJO0FBQ3BCLFFBQU0sT0FBTyxJQUFJLE9BQU8sQ0FBQyxTQUFTLEtBQUssUUFBUSxHQUFHO0FBQ2xELE1BQUksS0FBSyxTQUFTLEVBQUcsUUFBTyxFQUFFLE1BQU0sTUFBTSxRQUFRLGlJQUF3QjtBQUMxRSxRQUFNLE9BQU8sS0FBSyxDQUFDO0FBQ25CLE1BQUksS0FBTSxRQUFPLEVBQUUsTUFBTSxNQUFNLFFBQVEsR0FBRztBQUMxQyxRQUFNLE9BQU8sSUFBSSxLQUFLLFFBQVEsV0FBVyxDQUFDLEdBQUcsSUFBSSxNQUFNLENBQUM7QUFDeEQsUUFBTSxVQUFVLElBQUksT0FBTyxDQUFDLFNBQVMsQ0FBQyxLQUFLLE9BQU8sQ0FBQyxLQUFLLElBQUksT0FBTyxLQUFLLEdBQUcsQ0FBQyxDQUFDO0FBQzdFLE1BQUksUUFBUSxXQUFXLEdBQUc7QUFDeEIsVUFBTSxDQUFDLElBQUksSUFBSTtBQUNmLFFBQUksS0FBTSxRQUFPLEVBQUUsTUFBTSxRQUFRLElBQUksWUFBWSxLQUFLO0FBQUEsRUFDeEQ7QUFDQSxNQUFJLFFBQVEsU0FBUyxHQUFHO0FBQ3RCLFdBQU87QUFBQSxNQUNMLE1BQU07QUFBQSxNQUNOLFFBQVE7QUFBQSxJQUNWO0FBQUEsRUFDRjtBQUNBLFNBQU8sRUFBRSxNQUFNLE1BQU0sUUFBUSwwREFBYSxPQUFPLGdDQUFPLDBCQUFXO0FBQ3JFO0FBT08sU0FBUyxzQkFBc0IsU0FBa0Q7QUFDdEYsUUFBTSxFQUFFLEtBQUssTUFBTSxPQUFPLFVBQVUsSUFBSSxJQUFJO0FBQzVDLFFBQU0sUUFBdUIsb0JBQW9CLEVBQUUsTUFBTSxVQUFVLFFBQVEsVUFBVSxJQUFJLENBQUM7QUFFMUYsTUFBSSxRQUE2QjtBQUVqQyxNQUFJLFVBQTBDO0FBRTlDLE1BQUksYUFBMkIsRUFBRSxJQUFJLEdBQUcsSUFBSSxPQUFPLFNBQVMsR0FBRztBQUUvRCxNQUFJLGdCQUErQjtBQUVuQyxRQUFNLFdBQVcsb0JBQUksSUFBWTtBQU1qQyxXQUFTLFFBQWlCO0FBQ3hCLFdBQU8sUUFBUSxTQUFTLE1BQU0sYUFBYSxRQUFRLENBQUMsTUFBTSxNQUFNO0FBQUEsRUFDbEU7QUFNQSxpQkFBZSxpQkFBbUM7QUFDaEQsUUFBSSxNQUFNLGVBQWUsU0FBUyxDQUFDLEVBQUcsUUFBTztBQUM3QyxVQUFNLFNBQVMsaUJBQWlCLFNBQVMsRUFBRSxPQUFPLEtBQUssaUJBQWlCLFNBQVMsRUFBRSxLQUFLO0FBQ3hGLFdBQU8sU0FBUyxTQUFTLE1BQU0sSUFBSTtBQUFBLEVBQ3JDO0FBT0EsaUJBQWUsaUJBQWtDO0FBQy9DLFVBQU0sT0FBTyxjQUFjLElBQUksQ0FBQztBQUNoQyxRQUFJLENBQUMsS0FBSyxVQUFXLFFBQU87QUFDNUIsVUFBTSxNQUFNLE1BQU0sSUFBSSxRQUFnQixDQUFDLFlBQVk7QUFDakQsZUFBUyxXQUFXLENBQUMsUUFBUSxNQUFNLEtBQUssR0FBRyxFQUFFLGFBQWEsS0FBSyxHQUFHLENBQUMsT0FBTyxXQUFXLFFBQVEsT0FBTyxVQUFVLEVBQUUsQ0FBQyxDQUFDO0FBQUEsSUFDcEgsQ0FBQztBQUNELFVBQU0sT0FBTyxJQUFJLE1BQU0sT0FBTyxFQUFFLEtBQUssQ0FBQyxTQUFTLElBQUksT0FBTyxtQkFBbUIsS0FBSyxDQUFDLHVCQUF1QixFQUFFLEtBQUssSUFBSSxDQUFDO0FBQ3RILFVBQU0sTUFBTSxPQUFPLE9BQU8sS0FBSyxLQUFLLEVBQUUsTUFBTSxLQUFLLEVBQUUsSUFBSSxJQUFJLENBQUM7QUFDNUQsUUFBSSxDQUFDLElBQUssUUFBTztBQUNqQixVQUFNLFVBQVUsTUFBTSxJQUFJLFFBQWdCLENBQUMsWUFBWTtBQUNyRDtBQUFBLFFBQ0U7QUFBQSxRQUNBLENBQUMsY0FBYyxtQkFBbUIsWUFBWSxvQkFBb0IsR0FBRyxRQUFRO0FBQUEsUUFDN0UsRUFBRSxhQUFhLEtBQUs7QUFBQSxRQUNwQixDQUFDLE9BQU8sV0FBVyxRQUFRLE9BQU8sVUFBVSxFQUFFLEVBQUUsS0FBSyxDQUFDO0FBQUEsTUFDeEQ7QUFBQSxJQUNGLENBQUM7QUFDRCxXQUFPLFFBQVEsWUFBWSxFQUFFLFdBQVcsS0FBSyxJQUFJLFlBQVksQ0FBQyxJQUFJLE1BQU07QUFBQSxFQUMxRTtBQVFBLFdBQVMsT0FBTyxJQUFhLFNBQStCO0FBQzFELGlCQUFhLEVBQUUsSUFBSSxLQUFLLElBQUksR0FBRyxJQUFJLFFBQVE7QUFDM0MsUUFBSSxHQUFJLEtBQUksS0FBSyxPQUFPO0FBQUEsUUFDbkIsS0FBSSxLQUFLLE9BQU87QUFDckIsV0FBTztBQUFBLEVBQ1Q7QUFNQSxpQkFBZSxTQUFrQztBQUMvQyxVQUFNLE9BQU8sY0FBYyxJQUFJLENBQUM7QUFDaEMsUUFBSSxDQUFDLEtBQUssV0FBVztBQUNuQixVQUFJLEtBQUssMENBQWlCLEtBQUssTUFBTSxFQUFFO0FBQ3ZDLGFBQU8sRUFBRSxJQUFJLE9BQU8sU0FBUyxLQUFLLE9BQU87QUFBQSxJQUMzQztBQUVBLFFBQUssTUFBTSxNQUFNLFFBQVEsS0FBTyxNQUFNLGVBQWUsR0FBSTtBQUN2RCxVQUFJLEtBQUsscUdBQTBCO0FBQ25DLGFBQU8sRUFBRSxJQUFJLE1BQU0sU0FBUywwQ0FBaUI7QUFBQSxJQUMvQztBQUNBLFVBQU0sTUFBTSxLQUFLLFdBQVcsUUFBUTtBQUNwQyxVQUFNLE1BQXlCLEVBQUUsR0FBRyxRQUFRLEtBQUssd0JBQXdCLEtBQUssdUJBQXVCLElBQUk7QUFDekcsV0FBTyxJQUFJO0FBQ1gsV0FBTyxJQUFJO0FBQ1gsV0FBTyxJQUFJO0FBQ1gsV0FBTyxJQUFJO0FBRVgsUUFBSSxDQUFDLEtBQUssUUFBUyxLQUFJLHVCQUF1QjtBQUU5QyxRQUFJLENBQUNDLFlBQVdDLE1BQUssS0FBSyxLQUFLLFVBQVUsWUFBWSxDQUFDLEdBQUc7QUFDdkQsVUFBSSxLQUFLLFFBQVEsU0FBUztBQUMxQixVQUFJLENBQUMsSUFBSTtBQUNQLGFBQUssaUJBQWlCO0FBQ3RCLGdCQUFRLGFBQWEsSUFBSSxJQUFJO0FBQzdCLFlBQUksS0FBSyx3S0FBc0M7QUFBQSxNQUNqRDtBQUNBLFVBQUksb0NBQW9DO0FBQUEsSUFDMUM7QUFDQSxRQUFJO0FBQ0osUUFBSTtBQUNGLGFBQU8sTUFBTSxLQUFLLENBQUMsYUFBYSxHQUFHO0FBQUEsUUFDakMsS0FBSyxLQUFLO0FBQUEsUUFDVjtBQUFBLFFBQ0EsYUFBYTtBQUFBLFFBQ2IsVUFBVTtBQUFBLFFBQ1YsT0FBTyxDQUFDLFVBQVUsUUFBUSxNQUFNO0FBQUEsTUFDbEMsQ0FBQztBQUFBLElBQ0gsU0FBUyxPQUFPO0FBQ2QsYUFBTyxFQUFFLElBQUksT0FBTyxTQUFTLGlDQUFTLE1BQWdCLE9BQU8sR0FBRztBQUFBLElBQ2xFO0FBQ0EsWUFBUTtBQUVSLFVBQU0sV0FBVztBQU1qQixVQUFNLFFBQVEsQ0FBQyxVQUF3QjtBQUNyQyxpQkFBVyxRQUFRLE1BQU0sU0FBUyxNQUFNLEVBQUUsTUFBTSxPQUFPLEdBQUc7QUFDeEQsY0FBTSxPQUFPLEtBQUssS0FBSztBQUN2QixZQUFJLENBQUMsS0FBTTtBQUNYLFlBQUksbUNBQW1DLEtBQUssSUFBSSxFQUFHO0FBQ25ELFlBQUksS0FBSyxTQUFTLFNBQVMsS0FBSyxLQUFLLFNBQVMsaUJBQWlCLEVBQUc7QUFDbEUsWUFBSSxNQUFNLEtBQUssTUFBTSxHQUFHLEdBQUcsQ0FBQztBQUFBLE1BQzlCO0FBQUEsSUFDRjtBQUNBLFNBQUssUUFBUSxHQUFHLFFBQVEsS0FBSztBQUM3QixTQUFLLFFBQVEsR0FBRyxRQUFRLEtBQUs7QUFDN0IsU0FBSyxHQUFHLFFBQVEsQ0FBQyxTQUFTO0FBQ3hCLFVBQUksS0FBSyx5Q0FBcUIsSUFBSSxRQUFHO0FBQ3JDLFVBQUksVUFBVSxLQUFNLFNBQVE7QUFBQSxJQUM5QixDQUFDO0FBQ0QsU0FBSyxHQUFHLFNBQVMsQ0FBQyxVQUFVO0FBQzFCLFVBQUksS0FBSyw0Q0FBbUIsTUFBTSxPQUFPO0FBQ3pDLFVBQUksVUFBVSxLQUFNLFNBQVE7QUFBQSxJQUM5QixDQUFDO0FBQ0QsUUFBSSxLQUFLLDBEQUF1QixLQUFLLE9BQU8sR0FBRyxzQ0FBUTtBQUV2RCxhQUFTLFNBQVMsR0FBRyxTQUFTLGVBQWUsVUFBVSxnQkFBZ0I7QUFDckUsWUFBTUMsT0FBTSxjQUFjO0FBQzFCLFVBQUksTUFBTSxNQUFNLFFBQVEsR0FBRztBQUN6QixZQUFJLEtBQUssc0RBQW1CLE1BQU0sS0FBSyxDQUFDLFFBQUc7QUFDM0MsZUFBTyxFQUFFLElBQUksTUFBTSxTQUFTLHFCQUFNO0FBQUEsTUFDcEM7QUFDQSxVQUFJLENBQUMsTUFBTSxFQUFHLFFBQU8sRUFBRSxJQUFJLE9BQU8sU0FBUyxzSEFBc0M7QUFBQSxJQUNuRjtBQUNBLFdBQU8sRUFBRSxJQUFJLE9BQU8sU0FBUyw2SEFBbUM7QUFBQSxFQUNsRTtBQU1BLFdBQVMsWUFBcUM7QUFDNUMsUUFBSSxDQUFDLFNBQVM7QUFDWixnQkFBVSxPQUFPLEVBQUUsUUFBUSxNQUFNO0FBQy9CLGtCQUFVO0FBQUEsTUFDWixDQUFDO0FBQUEsSUFDSDtBQUNBLFdBQU87QUFBQSxFQUNUO0FBRUEsU0FBTztBQUFBLElBQ0wsTUFBTSxVQUE0QjtBQUNoQyxhQUFPLE1BQU0sS0FBTSxNQUFNLE1BQU0sUUFBUSxLQUFPLE1BQU0sZUFBZTtBQUFBLElBQ3JFO0FBQUEsSUFDQSxhQUFzQjtBQUNwQixhQUFPLFlBQVk7QUFBQSxJQUNyQjtBQUFBLElBQ0EsT0FBTztBQUFBLElBQ1AsWUFBd0M7QUFDdEMsYUFBTyxNQUFNLFVBQVU7QUFBQSxJQUN6QjtBQUFBLElBQ0EsTUFBTSxZQUFtQztBQUN2QyxZQUFNLE1BQU0sTUFBTTtBQUNsQixVQUFJLENBQUMsSUFBSyxRQUFPLE9BQU8sT0FBTyxnREFBYTtBQUM1QyxVQUFJO0FBQ0osVUFBSTtBQUNGLGVBQU8sTUFBTSxNQUFNLFVBQVU7QUFBQSxNQUMvQixTQUFTLE9BQU87QUFDZCxlQUFPLE9BQU8sT0FBTyx1REFBZ0IsTUFBZ0IsT0FBTyxFQUFFO0FBQUEsTUFDaEU7QUFDQSxZQUFNLEVBQUUsTUFBTSxRQUFRLFdBQVcsSUFBSSxlQUFlLE1BQU0sS0FBSyxFQUFFLFNBQVMsQ0FBQyxHQUFHLFFBQVEsRUFBRSxDQUFDO0FBQ3pGLFVBQUksQ0FBQyxLQUFNLFFBQU8sT0FBTyxPQUFPLE1BQU07QUFDdEMsVUFBSSxXQUFZLGlCQUFnQixLQUFLO0FBQ3JDLFlBQU0sT0FBTyxhQUFhLHNMQUEwQztBQUNwRSxVQUFJLEtBQUssWUFBWSxLQUFLLFdBQVc7QUFDbkMscUJBQWEsRUFBRSxJQUFJLEtBQUssSUFBSSxHQUFHLElBQUksTUFBTSxTQUFTLHFDQUFZLEtBQUssR0FBRywyQkFBTyxJQUFJLEdBQUc7QUFDcEYsZUFBTztBQUFBLE1BQ1Q7QUFDQSxVQUFJO0FBQ0YsY0FBTSxTQUFTLE1BQU0sTUFBTSxLQUFLLEtBQUssR0FBRztBQUN4QyxlQUFPLE9BQU8sT0FBTyxJQUFJLE9BQU8sS0FBSyx5Q0FBZ0IsS0FBSyxHQUFHLHFCQUFNLElBQUksS0FBSyxpQ0FBUSxPQUFPLE9BQU8sRUFBRTtBQUFBLE1BQ3RHLFNBQVMsT0FBTztBQUNkLGVBQU8sT0FBTyxPQUFPLGlDQUFTLE1BQWdCLE9BQU8sRUFBRTtBQUFBLE1BQ3pEO0FBQUEsSUFDRjtBQUFBLElBQ0EsTUFBTSxhQUFhLEtBQStCO0FBQ2hELFlBQU0sTUFBTSxNQUFNO0FBQ2xCLFlBQU0sT0FBTztBQUNiLFVBQUksT0FBTyxHQUFHLE1BQU0sS0FBSztBQUN2QixZQUFJLFNBQVMsTUFBTTtBQUNqQiwwQkFBZ0I7QUFDaEIsdUJBQWEsRUFBRSxJQUFJLEtBQUssSUFBSSxHQUFHLElBQUksTUFBTSxTQUFTLCtCQUFXLElBQUksMkRBQWMsR0FBRyxHQUFHO0FBQ3JGLGNBQUksS0FBSyxXQUFXLE9BQU87QUFBQSxRQUM3QjtBQUNBLGVBQU87QUFBQSxNQUNUO0FBQ0Esc0JBQWdCO0FBQ2hCLFVBQUksU0FBUztBQUNiLFVBQUksU0FBUyxNQUFNO0FBQ2pCLGlCQUFTLElBQUksSUFBSTtBQUNqQixZQUFJO0FBQ0Ysb0JBQVUsTUFBTSxNQUFNLE9BQU8sSUFBSSxHQUFHO0FBQUEsUUFDdEMsU0FBUyxPQUFPO0FBQ2QsY0FBSSxLQUFLLDhDQUFZLE1BQWdCLE9BQU87QUFBQSxRQUM5QztBQUFBLE1BQ0Y7QUFDQSxZQUFNLE9BQU8sU0FBUyxPQUFPLEtBQUssU0FBUywrQ0FBWSxhQUFRLElBQUk7QUFDbkUsYUFBTyxPQUFPLE9BQU8sNEJBQVEsT0FBTyxvQkFBSyw4Q0FBVyxHQUFHLHVDQUFTLElBQUksRUFBRSxFQUFFO0FBQUEsSUFDMUU7QUFBQSxJQUNBLGdCQUFzQjtBQUNwQixlQUFTLE1BQU07QUFBQSxJQUNqQjtBQUFBLElBQ0EsTUFBTSxXQUFvRTtBQUN4RSxVQUFJO0FBQ0YsY0FBTSxNQUFNLE1BQU07QUFDbEIsZUFBTyxFQUFFLElBQUksTUFBTSxTQUFTLElBQUksTUFBTSxHQUFHO0FBQUEsTUFDM0MsU0FBUyxPQUFPO0FBQ2QsY0FBTSxNQUFNO0FBQ1osZUFBTyxFQUFFLElBQUksT0FBTyxTQUFTLElBQUksV0FBVyx3REFBcUIsTUFBTSxJQUFJLFFBQVEsR0FBRztBQUFBLE1BQ3hGO0FBQUEsSUFDRjtBQUFBLElBQ0EsV0FBbUI7QUFDakIsYUFBTyxRQUFRLFNBQVM7QUFBQSxJQUMxQjtBQUFBLElBQ0EsTUFBTSxnQkFBeUM7QUFDN0MsWUFBTSxPQUFPLGNBQWMsSUFBSSxDQUFDO0FBQ2hDLFVBQUksQ0FBQyxLQUFLLFVBQVcsUUFBTyxFQUFFLElBQUksT0FBTyxTQUFTLEtBQUssT0FBTztBQUM5RCxVQUFJLE9BQU87QUFDVCxZQUFJO0FBQ0YsZ0JBQU0sS0FBSztBQUFBLFFBQ2IsUUFBUTtBQUFBLFFBRVI7QUFBQSxNQUNGLFdBQVcsTUFBTSxNQUFNLFFBQVEsR0FBRztBQUVoQyxjQUFNLE1BQU0sTUFBTSxlQUFlO0FBQ2pDLFlBQUksQ0FBQyxJQUFLLFFBQU8sRUFBRSxJQUFJLE9BQU8sU0FBUyw2SkFBcUM7QUFDNUUsWUFBSTtBQUNGLGtCQUFRLEtBQUssR0FBRztBQUFBLFFBQ2xCLFNBQVMsT0FBTztBQUNkLGlCQUFPLEVBQUUsSUFBSSxPQUFPLFNBQVMsa0VBQXNCLE1BQWdCLE9BQU8sR0FBRztBQUFBLFFBQy9FO0FBQUEsTUFDRjtBQUNBLGVBQVMsSUFBSSxHQUFHLElBQUksTUFBTyxNQUFNLE1BQU0sUUFBUSxHQUFJLEtBQUssRUFBRyxPQUFNQSxPQUFNLEdBQUc7QUFDMUUsVUFBSTtBQUNGLFFBQUFDLFlBQVdGLE1BQUssS0FBSyxLQUFLLFVBQVUsWUFBWSxDQUFDO0FBQUEsTUFDbkQsUUFBUTtBQUFBLE1BRVI7QUFDQSxZQUFNLFdBQVc7QUFDakIsY0FBUSxhQUFhLGlCQUFpQixHQUFHLElBQUk7QUFDN0MsYUFBTyxVQUFVO0FBQUEsSUFDbkI7QUFBQSxJQUNBLFVBQWdCO0FBQ2QsWUFBTSxPQUFPO0FBQ2IsY0FBUTtBQUNSLFVBQUksQ0FBQyxRQUFRLEtBQUssYUFBYSxLQUFNO0FBQ3JDLFVBQUk7QUFDRixhQUFLLEtBQUs7QUFDVixZQUFJLEtBQUsseUZBQXdCO0FBQUEsTUFDbkMsUUFBUTtBQUFBLE1BRVI7QUFBQSxJQUNGO0FBQUEsSUFDQSxJQUFJLGNBQXVCO0FBQ3pCLGFBQU8sUUFBUSxLQUFLO0FBQUEsSUFDdEI7QUFBQSxJQUNBLElBQUksYUFBMkI7QUFDN0IsYUFBTztBQUFBLElBQ1Q7QUFBQSxJQUNBLElBQUksV0FBbUI7QUFDckIsYUFBTyxHQUFHLE1BQU0sS0FBSyxDQUFDO0FBQUEsSUFDeEI7QUFBQSxFQUNGO0FBQ0Y7OztBRXJWTyxTQUFTLGNBQWMsUUFBNkI7QUFDekQsUUFBTSxNQUFNLE9BQU8sTUFBTSxNQUFNO0FBQy9CLFFBQU0sWUFBWSxPQUFPLE1BQU0sUUFBUTtBQUV2QyxNQUFJLE1BQWtCLFdBQVc7QUFDakMsTUFBSSxRQUFxQjtBQUN6QixNQUFJLGNBQWM7QUFDbEIsTUFBSSxRQUEwQjtBQUU5QixNQUFJLFNBQVM7QUFFYixNQUFJLGVBQWU7QUFFbkIsTUFBSSxrQkFBa0I7QUFFdEIsTUFBSSxrQkFBa0I7QUFFdEIsTUFBSSxhQUFhLEVBQUUsSUFBSSxPQUFPLFNBQVMsSUFBSSxNQUFNLEdBQUc7QUFFcEQsTUFBSSxpQkFBaUI7QUFNckIsV0FBUyxjQUFvQjtBQUMzQixtQkFBZSxJQUFJLFFBQVEsU0FBUztBQUNwQyxtQkFBZSxJQUFJLFFBQVEsT0FBTztBQUNsQyxtQkFBZSxJQUFJLFNBQVMsYUFBYTtBQUFBLEVBQzNDO0FBRUEsY0FBWTtBQU1aLFdBQVMsZUFBaUM7QUFDeEMsUUFBSSxDQUFDLElBQUksU0FBUyxJQUFLLFFBQU8sRUFBRSxTQUFTLElBQUksT0FBTyxJQUFJLFdBQVcsSUFBSSxTQUFTLElBQUksT0FBTyxNQUFNO0FBQ2pHLFdBQU8sbUJBQW1CLElBQUksU0FBUyxLQUFLLElBQUksS0FBSztBQUFBLEVBQ3ZEO0FBTUEsV0FBUyxrQkFBb0M7QUFDM0MsVUFBTSxPQUFPLGFBQWE7QUFDMUIsVUFBTSxVQUFVLElBQUk7QUFPcEIsVUFBTSxPQUFPLENBQUMsUUFBZ0IsYUFBNkIsVUFBVTtBQUNyRSxVQUFNLFdBQTJCO0FBQUEsTUFDL0IsU0FBUyxLQUFLLFFBQVEsU0FBUyxLQUFLLE9BQU87QUFBQSxNQUMzQyxPQUFPLEtBQUssUUFBUSxPQUFPLEtBQUssS0FBSztBQUFBLE1BQ3JDLFdBQVcsS0FBSyxRQUFRLFdBQVcsS0FBSyxTQUFTO0FBQUEsTUFDakQsU0FBUyxLQUFLLFFBQVEsU0FBUyxLQUFLLE9BQU87QUFBQSxJQUM3QztBQUNBLG1CQUFlLFNBQVMsU0FBUztBQUNqQyxtQkFBZSxTQUFTLE9BQU87QUFDL0IsV0FBTyxFQUFFLFVBQVUsTUFBTSxRQUFRLFFBQVEsUUFBUSxXQUFXLFFBQVEsS0FBSyxFQUFFO0FBQUEsRUFDN0U7QUFFQSxRQUFNLFdBQTRCLHNCQUFzQjtBQUFBLElBQ3RELEtBQUssTUFBTSxJQUFJLFNBQVM7QUFBQSxJQUN4QixNQUFNLE1BQU0sSUFBSSxTQUFTO0FBQUEsSUFDekIsVUFBVSxNQUFNLElBQUksU0FBUztBQUFBLElBQzdCLE9BQU8sTUFBTSxJQUFJO0FBQUEsSUFDakIsVUFBVSxNQUFNLGdCQUFnQixFQUFFO0FBQUE7QUFBQSxJQUVsQyxjQUFjLENBQUMsSUFBWSxTQUF3QjtBQUNqRCxZQUFNLFdBQVcsRUFBRSxHQUFHLEtBQUssVUFBVSxFQUFFLEdBQUcsSUFBSSxVQUFVLGVBQWUsSUFBSSxjQUFjLEtBQUssRUFBRSxDQUFDO0FBQ2pHLGtCQUFZO0FBQUEsSUFDZDtBQUFBLElBQ0EsS0FBSyxPQUFPLE1BQU0sVUFBVTtBQUFBLEVBQzlCLENBQUM7QUFNRCxpQkFBZSx5QkFBMkM7QUFDeEQsUUFBSSxnQkFBaUIsUUFBTztBQUM1QixzQkFBa0I7QUFDbEIsUUFBSTtBQUNGLHdCQUFrQixNQUFNLFNBQVMsUUFBUTtBQUFBLElBQzNDLFFBQVE7QUFDTix3QkFBa0I7QUFBQSxJQUNwQixVQUFFO0FBQ0Esd0JBQWtCO0FBQUEsSUFDcEI7QUFDQSxXQUFPO0FBQUEsRUFDVDtBQU1BLGlCQUFlLG9CQUFtQztBQUNoRCxRQUFJLEtBQUssSUFBSSxJQUFJLGlCQUFpQixJQUFPO0FBQ3pDLHFCQUFpQixLQUFLLElBQUk7QUFDMUIsUUFBSSxDQUFDLGlCQUFpQjtBQUNwQixtQkFBYSxFQUFFLElBQUksT0FBTyxTQUFTLDJDQUFrQixNQUFNLFVBQVU7QUFDckU7QUFBQSxJQUNGO0FBQ0EsaUJBQWEsTUFBTSxTQUFTLFNBQVM7QUFBQSxFQUN2QztBQU1BLFdBQVMsVUFBa0I7QUFDekIsVUFBTSxFQUFFLFVBQVUsS0FBSyxJQUFJLGdCQUFnQjtBQUMzQyxRQUFJLE9BQU8sVUFBVTtBQUNuQixhQUFPLDRCQUFRLE1BQU0sR0FBRyw4Q0FBVyxJQUFJLEtBQUs7QUFBQSxJQUM5QztBQUNBLFFBQUksY0FBYztBQUNoQixhQUFPLDhDQUFXLFlBQVksOENBQVcsSUFBSSxLQUFLO0FBQUEsSUFDcEQ7QUFDQSxRQUFJLENBQUMsSUFBSSxNQUFPLFFBQU87QUFDdkIsVUFBTSxPQUFvQixjQUFjLElBQUksU0FBUyxHQUFHO0FBQ3hELFFBQUksQ0FBQyxTQUFTLE9BQU87QUFDbkIsVUFBSSxDQUFDLEtBQUssVUFBVyxRQUFPLGlDQUFRLEtBQUssTUFBTTtBQUMvQyxVQUFJLENBQUMsS0FBSyxNQUFPLFFBQU8sNkRBQXFCLElBQUksS0FBSztBQUN0RCxhQUFPO0FBQUEsSUFDVDtBQUNBLFFBQUksVUFBVSxlQUFnQixRQUFPO0FBQ3JDLFdBQU8sVUFBSyxTQUFTLEtBQUs7QUFBQSxFQUM1QjtBQVFBLGlCQUFlLGFBQTRCO0FBQ3pDLFFBQUk7QUFDRixZQUFNLE9BQU8sTUFBTSxPQUFPLEtBQXNCLGtCQUFrQixDQUFDLEdBQUcsRUFBRSxXQUFXLEtBQU8sU0FBUyxFQUFFLENBQUM7QUFDdEcsVUFBSSxVQUFVLFlBQWE7QUFDM0IsWUFBTSxNQUFNLE9BQU8sTUFBTSxXQUFXLEVBQUU7QUFDdEMsWUFBTSxXQUFXLE9BQU8sTUFBTSxhQUFhLFdBQVcsS0FBSyxXQUFXO0FBQ3RFLFVBQUksQ0FBQyxLQUFLO0FBQ1IsZ0JBQVE7QUFDUixrQkFBVSxLQUFLLDBGQUFvQjtBQUNuQztBQUFBLE1BQ0Y7QUFDQSxZQUFNLFdBQVcsUUFBUSxJQUFJLEtBQUssS0FBSyxRQUFRLElBQUk7QUFDbkQsY0FBUSxFQUFFLEtBQUssVUFBVSxTQUFTO0FBQ2xDLFVBQUksQ0FBQyxVQUFVO0FBQ2Isa0JBQVUsS0FBSyw2Q0FBVSxHQUFHLEdBQUcsV0FBVyxTQUFJLFFBQVEsV0FBTSxFQUFFLEVBQUU7QUFDaEUsdUJBQWU7QUFDZixjQUFNLFNBQVMsYUFBYSxHQUFHO0FBQy9CO0FBQUEsTUFDRjtBQUNBLGdCQUFVLEtBQUssNEJBQVEsR0FBRyxHQUFHLFdBQVcsU0FBSSxRQUFRLFdBQU0sRUFBRSw4Q0FBVyxJQUFJLEtBQUssRUFBRTtBQUNsRixxQkFBZTtBQUNmLFlBQU0sU0FBUyxhQUFhLEdBQUc7QUFDL0IsZUFBUztBQUNULGFBQU8sS0FBSztBQUFBLElBQ2QsU0FBUyxPQUFPO0FBQ2QsZ0JBQVUsS0FBSyw4REFBa0IsTUFBZ0IsT0FBTztBQUFBLElBQzFEO0FBQUEsRUFDRjtBQUVBLFFBQU0sU0FBdUIsbUJBQW1CO0FBQUEsSUFDOUMsVUFBVSxNQUFNLGdCQUFnQixFQUFFO0FBQUEsSUFDbEMsS0FBSztBQUFBLElBQ0wsU0FBUyxDQUFDLE1BQW1CLFdBQTBCO0FBQ3JELGNBQVE7QUFDUixvQkFBYyxVQUFVO0FBQ3hCLFVBQUksU0FBUyxZQUFhLFNBQVE7QUFBQSxVQUM3QixNQUFLLFdBQVc7QUFDckIsVUFBSSxLQUFLLHdCQUFTLElBQUksR0FBRyxTQUFTLFNBQUksTUFBTSxXQUFNLEVBQUUsRUFBRTtBQUFBLElBQ3hEO0FBQUEsSUFDQSxTQUFTLENBQUMsVUFBZ0I7QUFFeEIsZ0JBQVUsTUFBTSxjQUFjLEtBQUssQ0FBQztBQUFBLElBQ3RDO0FBQUEsRUFDRixDQUFDO0FBTUQsV0FBUyxTQUFzQjtBQUM3QixVQUFNLEVBQUUsVUFBVSxNQUFNLE9BQU8sSUFBSSxnQkFBZ0I7QUFDbkQsVUFBTSxPQUFPLGNBQWMsSUFBSSxTQUFTLEdBQUc7QUFFM0MsU0FBSyx1QkFBdUIsRUFBRSxLQUFLLE1BQU0sa0JBQWtCLENBQUM7QUFDNUQsV0FBTztBQUFBLE1BQ0wsSUFBSTtBQUFBLE1BQ0o7QUFBQSxNQUNBO0FBQUEsTUFDQSxPQUFPLElBQUk7QUFBQSxNQUNYO0FBQUE7QUFBQSxNQUVBLFNBQVMsVUFBVSxlQUFlLFNBQVMsQ0FBQyxNQUFNLFdBQVcsS0FBSyxRQUFRO0FBQUEsTUFDMUUsVUFBVTtBQUFBLFFBQ1IsU0FBUyxTQUFTO0FBQUEsUUFDbEIsT0FBTyxTQUFTO0FBQUEsUUFDaEIsY0FBYyxRQUFRLFNBQVMsU0FBUztBQUFBLFFBQ3hDLFlBQVksUUFBUSxTQUFTLE9BQU87QUFBQSxRQUNwQztBQUFBLE1BQ0Y7QUFBQSxNQUNBLFVBQVU7QUFBQSxRQUNSLEtBQUssSUFBSSxTQUFTO0FBQUEsUUFDbEIsV0FBVyxLQUFLO0FBQUEsUUFDaEIsUUFBUSxLQUFLO0FBQUEsUUFDYixTQUFTLEtBQUs7QUFBQSxRQUNkLGVBQWUsS0FBSztBQUFBLFFBQ3BCLFNBQVMsS0FBSztBQUFBLFFBQ2QsT0FBTyxLQUFLO0FBQUEsUUFDWixTQUFTO0FBQUEsUUFDVCxVQUFVLFNBQVMsV0FBVztBQUFBLFFBQzlCLFdBQVcsSUFBSSxTQUFTO0FBQUEsUUFDeEIsTUFBTSxTQUFTO0FBQUEsUUFDZixPQUFPO0FBQUEsVUFDTCxLQUFLLFNBQVM7QUFBQSxVQUNkLFVBQVUsV0FBVztBQUFBLFVBQ3JCLFNBQVMsV0FBVztBQUFBLFVBQ3BCLGNBQWMsSUFBSSxTQUFTO0FBQUEsUUFDN0I7QUFBQSxRQUNBLFFBQVEsU0FBUztBQUFBLE1BQ25CO0FBQUEsTUFDQSxZQUFZLFdBQVc7QUFBQSxNQUN2QixjQUFjO0FBQUEsTUFDZCxNQUFNLE9BQU8sT0FBTyxFQUFFO0FBQUEsSUFDeEI7QUFBQSxFQUNGO0FBTUEsV0FBUyxVQUE0QztBQUNuRCxVQUFNLEVBQUUsU0FBUyxJQUFJLGdCQUFnQjtBQUNyQyxRQUFJLENBQUMsU0FBUyxXQUFXLENBQUMsU0FBUyxPQUFPO0FBQ3hDLFVBQUksS0FBSyxnSUFBc0M7QUFDL0MsYUFBTyxFQUFFLElBQUksT0FBTyxTQUFTLFFBQVEsRUFBRTtBQUFBLElBQ3pDO0FBQ0EsYUFBUztBQUNULFdBQU8sUUFBUTtBQUNmLFdBQU8sRUFBRSxJQUFJLE1BQU0sU0FBUyxpQ0FBUTtBQUFBLEVBQ3RDO0FBTUEsV0FBUyxvQkFBMEI7QUFDakMsVUFBTSxFQUFFLFNBQVMsSUFBSSxnQkFBZ0I7QUFDckMsUUFBSSxTQUFTLFdBQVcsU0FBUyxPQUFPO0FBQ3RDLGVBQVM7QUFDVCxhQUFPLE1BQU07QUFDYjtBQUFBLElBQ0Y7QUFDQSxRQUFJLEtBQUssOEZBQXdCO0FBQUEsRUFDbkM7QUFNQSxpQkFBZSxvQkFBbUM7QUFDaEQsVUFBTSxPQUFPLGNBQWMsSUFBSSxTQUFTLEdBQUc7QUFDM0MsUUFBSSxDQUFDLEtBQUssV0FBVztBQUNuQixVQUFJLEtBQUssZ0RBQWtCLEtBQUssTUFBTSxFQUFFO0FBQ3hDO0FBQUEsSUFDRjtBQUNBLFFBQUksTUFBTSxTQUFTLFFBQVEsR0FBRztBQUM1Qix3QkFBa0I7QUFDbEIsVUFBSSxLQUFLLDZFQUFzQjtBQUMvQjtBQUFBLElBQ0Y7QUFDQSxVQUFNLFNBQVMsTUFBTSxTQUFTLE1BQU07QUFDcEMsc0JBQWtCLE9BQU87QUFDekIsUUFBSSxLQUFLLDBDQUFpQixPQUFPLE9BQU8sRUFBRTtBQUMxQyxRQUFJLE9BQU8sR0FBSSxtQkFBa0I7QUFBQSxFQUNuQztBQU1BLGlCQUFlLGdCQUEyRDtBQUN4RSxVQUFNLFNBQVMsTUFBTSxTQUFTLE1BQU07QUFDcEMsc0JBQWtCLE9BQU8sTUFBTyxNQUFNLFNBQVMsUUFBUTtBQUN2RCxRQUFJLE9BQU8sR0FBSSxtQkFBa0I7QUFDakMsV0FBTztBQUFBLEVBQ1Q7QUFNQSxpQkFBZSxpQkFBNEQ7QUFDekUsVUFBTSxTQUFTLE1BQU0sU0FBUyxVQUFVO0FBQ3hDLFFBQUksT0FBTyxJQUFJO0FBQ2IscUJBQWU7QUFDZixlQUFTLGNBQWM7QUFDdkIsY0FBUTtBQUFBLElBQ1Y7QUFDQSxXQUFPLEVBQUUsSUFBSSxPQUFPLElBQUksU0FBUyxPQUFPLFFBQVE7QUFBQSxFQUNsRDtBQU1BLGlCQUFlLG9CQUF5RjtBQUN0RyxRQUFJO0FBQ0YsWUFBTSxPQUFPLE1BQU0sU0FBUyxVQUFVO0FBQ3RDLGFBQU8sRUFBRSxJQUFJLE1BQU0sTUFBTSxTQUFTLEtBQUssU0FBUyxLQUFLLDBIQUFxQztBQUFBLElBQzVGLFNBQVMsT0FBTztBQUNkLGFBQU8sRUFBRSxJQUFJLE9BQU8sU0FBVSxNQUFnQixTQUFTLE1BQU0sQ0FBQyxFQUFFO0FBQUEsSUFDbEU7QUFBQSxFQUNGO0FBT0EsaUJBQWUsd0JBQW1FO0FBQ2hGLFVBQU0sU0FBUyxNQUFNLFNBQVMsY0FBYztBQUM1QyxzQkFBa0IsT0FBTyxNQUFPLE1BQU0sU0FBUyxRQUFRO0FBQ3ZELHFCQUFpQjtBQUNqQixpQkFBYSxFQUFFLElBQUksT0FBTyxTQUFTLElBQUksTUFBTSxHQUFHO0FBQ2hELFFBQUksT0FBTyxHQUFJLG1CQUFrQjtBQUNqQyxXQUFPO0FBQUEsRUFDVDtBQU1BLFdBQVMsYUFBNEM7QUFDbkQsYUFBUztBQUNULFdBQU8sS0FBSztBQUNaLFFBQUksS0FBSyxzREFBYztBQUN2QixXQUFPLEVBQUUsSUFBSSxNQUFNLFNBQVMscUJBQU07QUFBQSxFQUNwQztBQU9BLFdBQVMsS0FBSyxPQUF1RTtBQUNuRixVQUFNLFNBQVMsS0FBSyxVQUFVLEdBQUc7QUFDakMsVUFBTSxXQUFXLFlBQVksS0FBSyxLQUFLLENBQUM7QUFDeEMsZ0JBQVk7QUFDWixRQUFJLEtBQUssZ0NBQU87QUFFaEIsUUFBSSxLQUFLLFVBQVUsR0FBRyxNQUFNLFFBQVE7QUFDbEMsWUFBTSxFQUFFLFNBQVMsSUFBSSxnQkFBZ0I7QUFDckMsVUFBSSxTQUFTLFdBQVcsU0FBUyxNQUFPLFNBQVE7QUFBQSxlQUN2QyxRQUFRO0FBQ2YsaUJBQVM7QUFDVCxlQUFPLEtBQUs7QUFBQSxNQUNkO0FBQUEsSUFDRjtBQUNBLFdBQU8sRUFBRSxJQUFJLE1BQU0sUUFBUSxLQUFLLFFBQVEsT0FBTyxFQUFFO0FBQUEsRUFDbkQ7QUFFQSxTQUFPO0FBQUE7QUFBQTtBQUFBO0FBQUE7QUFBQTtBQUFBLElBTUwsUUFBYztBQUNaLFVBQUksSUFBSSxTQUFTLFdBQVc7QUFDMUIsYUFBSyxrQkFBa0IsRUFBRSxNQUFNLENBQUMsVUFBbUI7QUFDakQsY0FBSSxLQUFLLHdEQUFzQixNQUFnQixPQUFPO0FBQUEsUUFDeEQsQ0FBQztBQUFBLE1BQ0g7QUFDQSx3QkFBa0I7QUFBQSxJQUNwQjtBQUFBLElBQ0EsT0FBYTtBQUNYLGFBQU8sS0FBSztBQUNaLGVBQVMsUUFBUTtBQUFBLElBQ25CO0FBQUEsSUFDQTtBQUFBLElBQ0EsU0FBK0Q7QUFDN0QsYUFBTyxFQUFFLElBQUksTUFBTSxRQUFRLEtBQUssWUFBWSxXQUFXLEVBQUU7QUFBQSxJQUMzRDtBQUFBLElBQ0E7QUFBQSxJQUNBO0FBQUEsSUFDQTtBQUFBLElBQ0EsS0FBSyxRQUFRLEtBQXFDO0FBQ2hELGFBQU8sRUFBRSxJQUFJLE1BQU0sTUFBTSxPQUFPLE9BQU8sS0FBSyxFQUFFO0FBQUEsSUFDaEQ7QUFBQSxJQUNBLFNBQVMsS0FBZ0Y7QUFDdkYsWUFBTSxPQUFvQixjQUFjLE9BQU8sUUFBUSxXQUFXLE1BQU0sRUFBRTtBQUMxRSxhQUFPLEVBQUUsSUFBSSxNQUFNLFdBQVcsS0FBSyxXQUFXLFFBQVEsS0FBSyxRQUFRLFNBQVMsS0FBSyxRQUFRO0FBQUEsSUFDM0Y7QUFBQSxJQUNBO0FBQUEsSUFDQTtBQUFBLElBQ0E7QUFBQSxJQUNBO0FBQUEsSUFDQSxtQkFBa0U7QUFDaEUsYUFBTyxFQUFFLElBQUksTUFBTSxVQUFVLFNBQVMsU0FBUyxHQUFHLE1BQU0sSUFBSSxTQUFTLGFBQWE7QUFBQSxJQUNwRjtBQUFBLEVBQ0Y7QUFDRjs7O0FDN2ZPLFNBQVMsZUFBZSxTQUFzQztBQUNuRSxRQUFNLEVBQUUsV0FBVyxRQUFRLFFBQVEsUUFBUSxJQUFJO0FBUy9DLFdBQVMsS0FBSyxLQUFtQixNQUFjLE1BQXFCO0FBQ2xFLFFBQUk7QUFDRixVQUFJLGFBQWE7QUFDakIsVUFBSSxZQUFZLGdCQUFnQixpQ0FBaUM7QUFDakUsVUFBSSxZQUFZLGlCQUFpQixVQUFVO0FBQzNDLFVBQUksTUFBTSxLQUFLLFVBQVUsSUFBSSxDQUFDO0FBQUEsSUFDaEMsUUFBUTtBQUFBLElBRVI7QUFBQSxFQUNGO0FBT0EsaUJBQWUsU0FBUyxLQUFvQztBQUMxRCxRQUFJLE9BQU87QUFDWCxRQUFJO0FBQ0YsdUJBQWlCLFNBQVMsSUFBSyxTQUFRLE9BQU8sVUFBVSxXQUFXLFFBQVEsT0FBTyxLQUFLLEtBQUssRUFBRSxTQUFTLE1BQU07QUFBQSxJQUMvRyxRQUFRO0FBQ04sYUFBTyxDQUFDO0FBQUEsSUFDVjtBQUNBLFFBQUk7QUFDRixhQUFPLEtBQUssTUFBTSxRQUFRLElBQUk7QUFBQSxJQUNoQyxRQUFRO0FBQ04sYUFBTyxDQUFDO0FBQUEsSUFDVjtBQUFBLEVBQ0Y7QUFRQSxpQkFBZSxPQUFPLEtBQW1CLFNBQTBEO0FBQ2pHLFFBQUk7QUFDRixZQUFNLFNBQVMsTUFBTSxRQUFRO0FBQzdCLFVBQUksV0FBVyxPQUFXLE1BQUssS0FBSyxLQUFLLE1BQU07QUFBQSxJQUNqRCxTQUFTLE9BQU87QUFDZCxXQUFLLEtBQUssS0FBSyxFQUFFLElBQUksT0FBTyxTQUFTLE9BQVEsT0FBaUIsV0FBVyxPQUFPLEtBQUssQ0FBQyxFQUFFLENBQUM7QUFBQSxJQUMzRjtBQUFBLEVBQ0Y7QUFRQSxXQUFTLE1BQU0sTUFBYyxTQUF3QjtBQUNuRDtBQUFBLE1BQ0UsTUFDRSxVQUFVLFNBQVM7QUFBQSxRQUNqQixNQUFNO0FBQUEsUUFDTixNQUFNLFNBQVM7QUFBQSxRQUNmLFNBQVMsQ0FBQyxLQUFLLFFBQVE7QUFDckIsZUFBSyxPQUFPLEtBQUssTUFBTSxRQUFRLEtBQUssR0FBRyxDQUFDO0FBQUEsUUFDMUM7QUFBQSxNQUNGLENBQUM7QUFBQSxNQUNILHNCQUFZLElBQUk7QUFBQSxJQUNsQjtBQUFBLEVBQ0Y7QUFPQSxXQUFTLFNBQVMsS0FBMEI7QUFDMUMsUUFBSTtBQUNGLFlBQU0sUUFBUSxJQUFJLElBQUksSUFBSSxPQUFPLEtBQUssVUFBVSxFQUFFLGFBQWEsSUFBSSxPQUFPO0FBQzFFLFVBQUksTUFBTyxRQUFPLEtBQUssSUFBSSxHQUFHLEtBQUssSUFBSSxLQUFLLE9BQU8sS0FBSyxLQUFLLEdBQUcsQ0FBQztBQUFBLElBQ25FLFFBQVE7QUFBQSxJQUVSO0FBQ0EsV0FBTztBQUFBLEVBQ1Q7QUFFQSxRQUFNLFdBQVcsTUFBTSxRQUFRLE9BQU8sQ0FBQztBQUV2QyxRQUFNLFdBQVcsT0FBTyxRQUFRO0FBRTlCLFFBQUksSUFBSSxXQUFXLE9BQVEsUUFBTyxRQUFRLE9BQU87QUFDakQsV0FBTyxRQUFRLEtBQUssTUFBTSxTQUFTLEdBQUcsQ0FBQztBQUFBLEVBQ3pDLENBQUM7QUFFRCxRQUFNLFlBQVksTUFBTSxRQUFRLFFBQVEsQ0FBQztBQUV6QyxRQUFNLGVBQWUsTUFBTSxRQUFRLFdBQVcsQ0FBQztBQUUvQyxRQUFNLFNBQVMsQ0FBQyxRQUFRLFFBQVEsS0FBSyxTQUFTLEdBQUcsQ0FBQyxDQUFDO0FBRW5ELFFBQU0sbUJBQW1CLENBQUMsUUFBUTtBQUNoQyxRQUFJLE1BQU07QUFDVixRQUFJO0FBQ0YsWUFBTSxJQUFJLElBQUksSUFBSSxPQUFPLEtBQUssVUFBVSxFQUFFLGFBQWEsSUFBSSxLQUFLLEtBQUs7QUFBQSxJQUN2RSxRQUFRO0FBQUEsSUFFUjtBQUNBLFdBQU8sUUFBUSxTQUFTLEdBQUc7QUFBQSxFQUM3QixDQUFDO0FBRUQsUUFBTSxtQkFBbUIsTUFBTSxRQUFRLGNBQWMsQ0FBQztBQUV0RCxRQUFNLG9CQUFvQixNQUFNLFFBQVEsZUFBZSxDQUFDO0FBRXhELFFBQU0sdUJBQXVCLE1BQU0sUUFBUSxrQkFBa0IsQ0FBQztBQUU5RCxRQUFNLDRCQUE0QixNQUFNLFFBQVEsc0JBQXNCLENBQUM7QUFFdkUsUUFBTSxzQkFBc0IsTUFBTSxRQUFRLGlCQUFpQixDQUFDO0FBQzlEOzs7QUN0SU8sSUFBTSxPQUFPO0FBR2IsSUFBTSxTQUFTLENBQUMsV0FBVztBQUdsQyxJQUFNLFNBQVM7QUFNUixTQUFTLE1BQU0sS0FBd0I7QUFDNUMsUUFBTSxTQUFTLGFBQWEsRUFBRSxLQUFLLElBQUksQ0FBQztBQUN4QyxRQUFNLE1BQU0sT0FBTyxNQUFNLE1BQU07QUFDL0IsUUFBTSxVQUFVLGNBQWMsTUFBTTtBQUVwQyxRQUFNLFlBQVksSUFBSTtBQUN0QixNQUFJLENBQUMsV0FBVztBQUNkLFFBQUksS0FBSyxpSkFBbUM7QUFBQSxFQUM5QyxPQUFPO0FBQ0wsbUJBQWU7QUFBQSxNQUNiO0FBQUEsTUFDQSxRQUFRLENBQUMsU0FBUyxVQUFVLElBQUksT0FBTyxTQUFTLEtBQUs7QUFBQSxNQUNyRCxRQUFRO0FBQUEsTUFDUjtBQUFBLElBQ0YsQ0FBQztBQUFBLEVBQ0g7QUFFQSxNQUFJLE9BQU8sTUFBTTtBQUVmLFlBQVEsTUFBTTtBQUNkLFdBQU8sTUFBTTtBQUNYLGNBQVEsS0FBSztBQUFBLElBQ2Y7QUFBQSxFQUNGLEdBQUcsbUNBQWU7QUFDcEI7IiwKICAibmFtZXMiOiBbImpvaW4iLCAibmFtZSIsICJqb2luIiwgIm5hbWUiLCAiZXhpc3RzU3luYyIsICJyZWFkRmlsZVN5bmMiLCAiam9pbiIsICJyZWFkRmlsZVN5bmMiLCAiam9pbiIsICJleGlzdHNTeW5jIiwgImV4aXN0c1N5bmMiLCAidW5saW5rU3luYyIsICJqb2luIiwgInNsZWVwIiwgImV4aXN0c1N5bmMiLCAiam9pbiIsICJzbGVlcCIsICJ1bmxpbmtTeW5jIl0KfQo=
