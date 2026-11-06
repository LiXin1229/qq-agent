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
  snowluma: { dir: "" },
  gateway: { httpUrl: "", wsUrl: "", httpToken: "", wsToken: "" }
};
function asString(value) {
  return typeof value === "string" ? value.trim() : "";
}
function normalizeConfig(raw) {
  const src = raw && typeof raw === "object" ? raw : {};
  const snowluma = src.snowluma && typeof src.snowluma === "object" ? src.snowluma : {};
  const gateway = src.gateway && typeof src.gateway === "object" ? src.gateway : {};
  return {
    botQQ: asString(src.botQQ),
    snowluma: { dir: asString(snowluma.dir) },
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
  const snowluma = src.snowluma && typeof src.snowluma === "object" ? src.snowluma : {};
  const gateway = src.gateway && typeof src.gateway === "object" ? src.gateway : {};
  return {
    botQQ: pick(src, "botQQ", base.botQQ),
    snowluma: { dir: pick(snowluma, "dir", base.snowluma.dir) },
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

// src/host/control.ts
function createControl(logger) {
  const log = logger.child("core");
  const onebotLog = logger.child("onebot");
  let cfg = loadConfig();
  let state = "stopped";
  let stateDetail = "";
  let login = null;
  let wanted = false;
  function syncSecrets() {
    registerSecret(cfg.gateway.httpToken);
    registerSecret(cfg.gateway.wsToken);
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
  function problem() {
    const { endpoint, auto } = resolveEndpoint();
    if (login?.mismatch) {
      return `\u8FDE\u4E0A\u7684\u662F ${login.uin}\uFF0C\u4E0D\u662F\u673A\u5668\u4EBA\u53F7 ${cfg.botQQ}\uFF1A\u8BA9\u7F51\u5173\u767B\u5F55\u673A\u5668\u4EBA\u53F7`;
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
      if (mismatch) onebotLog.warn(`\u8FDE\u4E0A\u7684\u662F ${uin}${nickname ? `\uFF08${nickname}\uFF09` : ""}\uFF0C\u4E0D\u662F\u673A\u5668\u4EBA\u53F7 ${cfg.botQQ}`);
      else onebotLog.info(`\u7F51\u5173\u767B\u5F55\u7684\u53F7\uFF1A${uin}${nickname ? `\uFF08${nickname}\uFF09` : ""}`);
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
        wsUrl: auto.wsUrl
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
     * 插件装载时调用：配置里已有地址就接着连，没有地址就等主人填。
     * @returns 无。
     */
    start() {
      const { endpoint } = resolveEndpoint();
      if (endpoint.httpUrl || endpoint.wsUrl) {
        wanted = true;
        onebot.start();
      } else {
        log.info("\u8FD8\u6CA1\u6709 OneBot \u5730\u5740\uFF0C\u7B49\u5F85\u5728\u9762\u677F\u91CC\u914D\u7F6E");
      }
    },
    stop() {
      onebot.stop();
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
//# sourceMappingURL=data:application/json;base64,ewogICJ2ZXJzaW9uIjogMywKICAic291cmNlcyI6IFsic3JjL2NvcmUvbG9nZ2VyLnRzIiwgInNyYy9jb3JlL3N0b3JlLnRzIiwgInNyYy9jb3JlL3JlZGFjdC50cyIsICJzcmMvY29yZS9jb25maWcudHMiLCAic3JjL29uZWJvdC9jbGllbnQudHMiLCAic3JjL29uZWJvdC9ldmVudHMudHMiLCAic3JjL29uZWJvdC9zbm93bHVtYS9kZXRlY3QudHMiLCAic3JjL2hvc3QvY29udHJvbC50cyIsICJzcmMvaG9zdC9yb3V0ZXMudHMiLCAic3JjL2hvc3QudHMiXSwKICAic291cmNlc0NvbnRlbnQiOiBbIi8vIEx1bWEgXHUwMEI3IFx1NjVFNVx1NUZEN1x1RkYxQVx1NjMwOVx1NTkyOVx1NTE5OVx1NjU4N1x1NEVGNiArIFx1NTE4NVx1NUI1OFx1NzNBRlx1NUY2Mlx1N0YxM1x1NTFCMlx1N0VEOVx1OTc2Mlx1Njc3Rlx1NzcwQlx1MzAwMlx1NjI0MFx1NjcwOVx1NjU4N1x1NjcyQ1x1NTE0OFx1ODEzMVx1NjU0Rlx1MzAwMlxyXG4vL1xyXG4vLyBcdTRFM0FcdTRFQzBcdTRFNDhcdTRFMERcdTc2RjRcdTYzQTUgY29uc29sZS5sb2dcdUZGMUFcdTVCQkZcdTRFM0JcdThERDFcdTU3MjggRFNIIFx1NzY4NCBOb2RlIFx1OEZEQlx1N0EwQlx1OTFDQ1x1RkYwQ1x1OTc2Mlx1Njc3Rlx1ODk4MVx1ODBGRFx1NzcwQlx1NTIzMFx1MzAwQ1x1NTIxQVx1NjI0RFx1NTNEMVx1NzUxRlx1NEU4Nlx1NEVDMFx1NEU0OFx1MzAwRFx1RkYwQ1xyXG4vLyBcdTYyNDBcdTRFRTVcdTVGQzVcdTk4N0JcdTc1NTlcdTRFMDBcdTRFRkRcdTU3MjhcdTUxODVcdTVCNThcdTkxQ0NcdUZGMENcdTc1MzEgL2x1bWEvYXBpL2xvZ3MgXHU4QkZCXHU1MUZBXHU2NzY1XHUzMDAyXHJcblxyXG5pbXBvcnQgeyBhcHBlbmRGaWxlU3luYywgcmVhZGRpclN5bmMsIHN0YXRTeW5jLCB1bmxpbmtTeW5jIH0gZnJvbSAnbm9kZTpmcydcclxuaW1wb3J0IHsgam9pbiB9IGZyb20gJ25vZGU6cGF0aCdcclxuXHJcbmltcG9ydCB7IGRhdGFEaXIsIGVuc3VyZURpciB9IGZyb20gJy4vc3RvcmUuanMnXHJcbmltcG9ydCB7IHJlZGFjdCB9IGZyb20gJy4vcmVkYWN0LmpzJ1xyXG5cclxuLyoqIFx1NjVFNVx1NUZEN1x1N0VBN1x1NTIyQlx1RkYwOFx1NjU3MFx1NTAzQ1x1OEQ4QVx1NTkyN1x1OEQ4QVx1NEUyNVx1OTFDRFx1RkYwQ1x1OTc2Mlx1Njc3Rlx1NjMwOVx1N0VBN1x1NTIyQlx1OEZDN1x1NkVFNFx1NjVGNlx1NzUyOFx1RkYwOVx1MzAwMiAqL1xyXG5leHBvcnQgdHlwZSBMb2dMZXZlbCA9ICdkZWJ1ZycgfCAnaW5mbycgfCAnd2FybicgfCAnZXJyb3InXHJcblxyXG4vKiogXHU0RTAwXHU2NzYxXHU2NUU1XHU1RkQ3XHVGRjFBXHU5NzYyXHU2NzdGXHU1MzlGXHU2ODM3XHU1QzU1XHU3OTNBXHVGRjBDXHU0RTBEXHU1MThEXHU4OUUzXHU2NzkwXHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgTG9nRW50cnkge1xyXG4gIC8qKiBcdTZCRUJcdTc5RDJcdTY1RjZcdTk1RjRcdTYyMzNcdTMwMDIgKi9cclxuICB0OiBudW1iZXJcclxuICAvKiogXHU1REYyXHU2ODNDXHU1RjBGXHU1MzE2XHU3Njg0IEhIOm1tOnNzXHUzMDAyICovXHJcbiAgdGltZTogc3RyaW5nXHJcbiAgbGV2ZWw6IExvZ0xldmVsXHJcbiAgLyoqIFx1Njc2NVx1NkU5MFx1NjgwN1x1N0I3RVx1RkYxQWNvcmUgLyBvbmVib3QgLyBzbm93bHVtYVx1MzAwMiAqL1xyXG4gIGFyZWE6IHN0cmluZ1xyXG4gIC8qKiBcdTVERjJcdTgxMzFcdTY1NEZcdTc2ODRcdTZCNjNcdTY1ODdcdTMwMDIgKi9cclxuICB0ZXh0OiBzdHJpbmdcclxufVxyXG5cclxuLyoqIFx1OTc2Mlx1NTQxMVx1NjdEMFx1NEUyQVx1NTMzQVx1NTdERlx1NzY4NFx1NjVFNVx1NUZEN1x1NTFGQVx1NTNFM1x1RkYwOGxvZ2dlci5jaGlsZCguLi4pIFx1NzY4NFx1OEZENFx1NTZERVx1NTAzQ1x1RkYwOVx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIExvZ1Npbmsge1xyXG4gIGRlYnVnKC4uLmFyZ3M6IHVua25vd25bXSk6IHZvaWRcclxuICBpbmZvKC4uLmFyZ3M6IHVua25vd25bXSk6IHZvaWRcclxuICB3YXJuKC4uLmFyZ3M6IHVua25vd25bXSk6IHZvaWRcclxuICBlcnJvciguLi5hcmdzOiB1bmtub3duW10pOiB2b2lkXHJcbn1cclxuXHJcbi8qKiBcdTY1RTVcdTVGRDdcdTU2NjhcdUZGMUFcdThEMUZcdThEMjNcdTUxOTlcdTY1ODdcdTRFRjZcdTMwMDFcdTc1NTlcdTdGMTNcdTUxQjJcdTMwMDFcdThGNkNcdTUzRDFcdTdFRDkgRFNIIFx1ODFFQVx1NURGMVx1NzY4NCBsb2dnZXJcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBMb2dnZXIge1xyXG4gIC8qKiBcdTUzRDZcdTRFMDBcdTRFMkFcdTVFMjZcdTUzM0FcdTU3REZcdTY4MDdcdTdCN0VcdTc2ODRcdTY1RTVcdTVGRDdcdTUxRkFcdTUzRTNcdTMwMDIgKi9cclxuICBjaGlsZChhcmVhOiBzdHJpbmcpOiBMb2dTaW5rXHJcbiAgLyoqIFx1NTNENlx1NjcwMFx1OEZEMVx1NzY4NFx1ODJFNVx1NUU3Mlx1Njc2MVx1RkYwOFx1NjVCMFx1NzY4NFx1NTcyOFx1NTQwRVx1RkYwOVx1MzAwMiAqL1xyXG4gIHJlY2VudChsaW1pdD86IG51bWJlcik6IExvZ0VudHJ5W11cclxufVxyXG5cclxuLyoqIERTSCBcdTVCQkZcdTRFM0IgbG9nZ2VyIFx1NzY4NFx1NjcwMFx1NUMwRlx1NUY2Mlx1NjAwMVx1RkYwOFx1NkNBMVx1NjcwOVx1NEU1Rlx1NEUwRFx1NUY3MVx1NTRDRFx1NjNEMlx1NEVGNlx1NjVFNVx1NUZEN1x1RkYwOVx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIERzaExvZ2dlckhvc3Qge1xyXG4gIGxvZ2dlcj86IHtcclxuICAgIGluZm8/KG1lc3NhZ2U6IHN0cmluZyk6IHZvaWRcclxuICAgIHdhcm4/KG1lc3NhZ2U6IHN0cmluZyk6IHZvaWRcclxuICAgIGVycm9yPyhtZXNzYWdlOiBzdHJpbmcpOiB2b2lkXHJcbiAgfVxyXG59XHJcblxyXG4vKiogXHU1MTg1XHU1QjU4XHU5MUNDXHU0RkREXHU3NTU5XHU1OTFBXHU1QzExXHU2NzYxXHU3RUQ5XHU5NzYyXHU2NzdGXHUzMDAyICovXHJcbmNvbnN0IFJJTkdfU0laRSA9IDUwMFxyXG5jb25zdCBMRVZFTFM6IHJlYWRvbmx5IExvZ0xldmVsW10gPSBbJ2RlYnVnJywgJ2luZm8nLCAnd2FybicsICdlcnJvciddXHJcblxyXG4vKipcclxuICogXHU2MjhBXHU0RUZCXHU2MTBGXHU1M0MyXHU2NTcwXHU2MkZDXHU2MjEwXHU0RTAwXHU4ODRDXHU2NTg3XHU2NzJDXHVGRjFBRXJyb3IgXHU1M0Q2IG1lc3NhZ2VcdUZGMENcdTVCRjlcdThDNjFcdThENzAgSlNPTlx1MzAwMlxyXG4gKiBAcGFyYW0gdmFsdWUgXHU1MzU1XHU0RTJBXHU1M0MyXHU2NTcwXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NTNFRlx1NzZGNFx1NjNBNVx1NTE5OVx1OEZEQlx1NjVFNVx1NUZEN1x1NzY4NFx1NUI1N1x1N0IyNlx1NEUzMlx1MzAwMlxyXG4gKi9cclxuZnVuY3Rpb24gZm9ybWF0KHZhbHVlOiB1bmtub3duKTogc3RyaW5nIHtcclxuICBpZiAodmFsdWUgaW5zdGFuY2VvZiBFcnJvcikgcmV0dXJuIHZhbHVlLm1lc3NhZ2VcclxuICBpZiAodHlwZW9mIHZhbHVlID09PSAnc3RyaW5nJykgcmV0dXJuIHZhbHVlXHJcbiAgdHJ5IHtcclxuICAgIHJldHVybiBKU09OLnN0cmluZ2lmeSh2YWx1ZSlcclxuICB9IGNhdGNoIHtcclxuICAgIHJldHVybiBTdHJpbmcodmFsdWUpXHJcbiAgfVxyXG59XHJcblxyXG4vKipcclxuICogXHU1MjFCXHU1RUZBXHU2NUU1XHU1RkQ3XHU1NjY4XHUzMDAyXHJcbiAqIEBwYXJhbSBvcHRpb25zLmRzaCBEU0ggXHU1QkJGXHU0RTNCXHU0RTBBXHU0RTBCXHU2NTg3XHVGRjA4XHU2NzA5IGxvZ2dlciBcdTVDMzFcdTU0MENcdTZCNjVcdThGNkNcdTRFMDBcdTRFRkRcdThGQzdcdTUzQkJcdUZGMENcdTY1QjlcdTRGQkZcdTU3MjggRFNIIFx1N0VDOFx1N0FFRlx1OTFDQ1x1NzcwQlx1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gb3B0aW9ucy5yZXRhaW5EYXlzIFx1NjVFNVx1NUZEN1x1NjU4N1x1NEVGNlx1NEZERFx1NzU1OVx1NTkyOVx1NjU3MFx1RkYwQ1x1OEQ4NVx1NjcxRlx1NTcyOFx1NEUwQlx1NkIyMVx1NTE5OVx1NjVFNVx1NUZEN1x1NjVGNlx1NkUwNVx1NzQwNlx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTY1RTVcdTVGRDdcdTU2NjhcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBjcmVhdGVMb2dnZXIob3B0aW9uczogeyBkc2g/OiBEc2hMb2dnZXJIb3N0OyByZXRhaW5EYXlzPzogbnVtYmVyIH0gPSB7fSk6IExvZ2dlciB7XHJcbiAgY29uc3QgcmV0YWluRGF5cyA9IG9wdGlvbnMucmV0YWluRGF5cyA/PyAxNFxyXG4gIGNvbnN0IHJpbmc6IExvZ0VudHJ5W10gPSBbXVxyXG4gIGxldCBsYXN0Q2xlYW51cCA9IDBcclxuXHJcbiAgLyoqXHJcbiAgICogXHU1MjIwXHU2Mzg5XHU4RDg1XHU4RkM3XHU0RkREXHU3NTU5XHU1OTI5XHU2NTcwXHU3Njg0XHU2NUU1XHU1RkQ3XHU2NTg3XHU0RUY2XHVGRjA4XHU2NzAwXHU1OTFBIDYgXHU1QzBGXHU2NUY2XHU1MDVBXHU0RTAwXHU2QjIxXHVGRjA5XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gY2xlYW51cCgpOiB2b2lkIHtcclxuICAgIGNvbnN0IG5vdyA9IERhdGUubm93KClcclxuICAgIGlmIChub3cgLSBsYXN0Q2xlYW51cCA8IDYgKiAzNjAwXzAwMCkgcmV0dXJuXHJcbiAgICBsYXN0Q2xlYW51cCA9IG5vd1xyXG4gICAgY29uc3QgZGlyID0gZW5zdXJlRGlyKGRhdGFEaXIoJ2xvZ3MnKSlcclxuICAgIHRyeSB7XHJcbiAgICAgIGZvciAoY29uc3QgbmFtZSBvZiByZWFkZGlyU3luYyhkaXIpKSB7XHJcbiAgICAgICAgY29uc3QgcGF0aCA9IGpvaW4oZGlyLCBuYW1lKVxyXG4gICAgICAgIGlmIChub3cgLSBzdGF0U3luYyhwYXRoKS5tdGltZU1zID4gcmV0YWluRGF5cyAqIDg2NDAwXzAwMCkgdW5saW5rU3luYyhwYXRoKVxyXG4gICAgICB9XHJcbiAgICB9IGNhdGNoIHtcclxuICAgICAgLy8gXHU2RTA1XHU3NDA2XHU1OTMxXHU4RDI1XHU0RTBEXHU1RjcxXHU1NENEXHU1MTk5XHU2NUU1XHU1RkQ3XHJcbiAgICB9XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTUxOTlcdTRFMDBcdTY3NjFcdTY1RTVcdTVGRDdcdUZGMUFcdTgxMzFcdTY1NEYgXHUyMTkyIFx1OEZEQlx1NzNBRlx1NUY2Mlx1N0YxM1x1NTFCMiBcdTIxOTIgXHU4RkZEXHU1MkEwXHU2NTg3XHU0RUY2IFx1MjE5MiBcdThGNkNcdTdFRDkgRFNIXHUzMDAyXHJcbiAgICogQHBhcmFtIGxldmVsIFx1N0VBN1x1NTIyQlx1MzAwMlxyXG4gICAqIEBwYXJhbSBhcmVhIFx1NTMzQVx1NTdERlx1NjgwN1x1N0I3RVx1MzAwMlxyXG4gICAqIEBwYXJhbSBtZXNzYWdlIFx1NjcyQVx1ODEzMVx1NjU0Rlx1NzY4NFx1NkI2M1x1NjU4N1x1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NTE5OVx1NTE2NVx1NzY4NFx1OTBBM1x1Njc2MVx1OEJCMFx1NUY1NVx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIHdyaXRlKGxldmVsOiBMb2dMZXZlbCwgYXJlYTogc3RyaW5nLCBtZXNzYWdlOiBzdHJpbmcpOiBMb2dFbnRyeSB7XHJcbiAgICBjb25zdCB0ZXh0ID0gcmVkYWN0KG1lc3NhZ2UpXHJcbiAgICBjb25zdCBub3cgPSBuZXcgRGF0ZSgpXHJcbiAgICBjb25zdCBwYWQgPSAobjogbnVtYmVyKTogc3RyaW5nID0+IFN0cmluZyhuKS5wYWRTdGFydCgyLCAnMCcpXHJcbiAgICBjb25zdCBkYXkgPSBgJHtub3cuZ2V0RnVsbFllYXIoKX0tJHtwYWQobm93LmdldE1vbnRoKCkgKyAxKX0tJHtwYWQobm93LmdldERhdGUoKSl9YFxyXG4gICAgY29uc3QgdGltZSA9IGAke3BhZChub3cuZ2V0SG91cnMoKSl9OiR7cGFkKG5vdy5nZXRNaW51dGVzKCkpfToke3BhZChub3cuZ2V0U2Vjb25kcygpKX1gXHJcbiAgICBjb25zdCBlbnRyeTogTG9nRW50cnkgPSB7IHQ6IG5vdy5nZXRUaW1lKCksIHRpbWUsIGxldmVsLCBhcmVhLCB0ZXh0IH1cclxuICAgIHJpbmcucHVzaChlbnRyeSlcclxuICAgIGlmIChyaW5nLmxlbmd0aCA+IFJJTkdfU0laRSkgcmluZy5zaGlmdCgpXHJcbiAgICB0cnkge1xyXG4gICAgICBhcHBlbmRGaWxlU3luYyhqb2luKGVuc3VyZURpcihkYXRhRGlyKCdsb2dzJykpLCBgbHVtYS0ke2RheX0ubG9nYCksIGAke2RheX0gJHt0aW1lfSBbJHtsZXZlbH1dIFske2FyZWF9XSAke3RleHR9XFxuYCwgJ3V0ZjgnKVxyXG4gICAgfSBjYXRjaCB7XHJcbiAgICAgIC8vIFx1NzhDMVx1NzZEOFx1NkVFMSAvIFx1Njc0M1x1OTY1MFx1NEUwRFx1OERCM1x1NjVGNlx1NTNFQVx1NzU1OVx1NTE4NVx1NUI1OFx1OTFDQ1x1NzY4NFxyXG4gICAgfVxyXG4gICAgdHJ5IHtcclxuICAgICAgY29uc3QgaG9zdCA9IG9wdGlvbnMuZHNoPy5sb2dnZXJcclxuICAgICAgY29uc3QgbGluZSA9IGBsdW1hWyR7YXJlYX1dOiAke3RleHR9YFxyXG4gICAgICBpZiAobGV2ZWwgPT09ICdlcnJvcicpIGhvc3Q/LmVycm9yPy4obGluZSlcclxuICAgICAgZWxzZSBpZiAobGV2ZWwgPT09ICd3YXJuJykgaG9zdD8ud2Fybj8uKGxpbmUpXHJcbiAgICAgIGVsc2UgaWYgKGxldmVsID09PSAnaW5mbycpIGhvc3Q/LmluZm8/LihsaW5lKVxyXG4gICAgfSBjYXRjaCB7XHJcbiAgICAgIC8vIERTSCBsb2dnZXIgXHU1RjYyXHU3MkI2XHU1M0Q4XHU0RTg2XHU0RTVGXHU0RTBEXHU1RjcxXHU1NENEXHU2NzJDXHU2M0QyXHU0RUY2XHU2NUU1XHU1RkQ3XHJcbiAgICB9XHJcbiAgICBjbGVhbnVwKClcclxuICAgIHJldHVybiBlbnRyeVxyXG4gIH1cclxuXHJcbiAgcmV0dXJuIHtcclxuICAgIGNoaWxkKGFyZWE6IHN0cmluZyk6IExvZ1Npbmsge1xyXG4gICAgICBjb25zdCBzaW5rID0ge30gYXMgTG9nU2lua1xyXG4gICAgICBmb3IgKGNvbnN0IGxldmVsIG9mIExFVkVMUykge1xyXG4gICAgICAgIHNpbmtbbGV2ZWxdID0gKC4uLmFyZ3M6IHVua25vd25bXSk6IHZvaWQgPT4ge1xyXG4gICAgICAgICAgd3JpdGUobGV2ZWwsIGFyZWEsIGFyZ3MubWFwKGZvcm1hdCkuam9pbignICcpKVxyXG4gICAgICAgIH1cclxuICAgICAgfVxyXG4gICAgICByZXR1cm4gc2lua1xyXG4gICAgfSxcclxuICAgIHJlY2VudChsaW1pdCA9IDIwMCk6IExvZ0VudHJ5W10ge1xyXG4gICAgICByZXR1cm4gcmluZy5zbGljZSgtbGltaXQpXHJcbiAgICB9LFxyXG4gIH1cclxufVxyXG4iLCAiLy8gTHVtYSBcdTAwQjcgXHU2NTcwXHU2MzZFXHU3NkVFXHU1RjU1XHU0RTBFIEpTT04gXHU4QkZCXHU1MTk5XHVGRjA4XHU2NzJDXHU1QzQyXHU0RTBEXHU0RjlEXHU4RDU2XHU0RUZCXHU0RjU1IERTSCAvIE9uZUJvdCBcdTRFRTNcdTc4MDFcdUZGMDlcclxuLy9cclxuLy8gXHU2MjQwXHU2NzA5XHU4NDNEXHU3NkQ4XHU3Njg0XHU0RTFDXHU4OTdGXHU5MEZEXHU2NTNFICVVU0VSUFJPRklMRSVcXC5kc2hcXHBsdWdpbnMtZGF0YVxcbHVtYVxcIFx1NEUwQlx1RkYwQ1x1OTFDRFx1ODhDNVx1NTM0N1x1N0VBN1x1NEUwRFx1NEUyMlx1MzAwMlxyXG4vLyBcdTUxOTlcdTY1ODdcdTRFRjZcdTRFMDBcdTVGOEJcdTMwMENcdTUxNDhcdTUxOTlcdTRFMzRcdTY1RjZcdTY1ODdcdTRFRjZcdTUxOERcdTY1MzlcdTU0MERcdTMwMERcdUZGMENcdTkwN0ZcdTUxNERcdThGREJcdTdBMEJcdTg4QUJcdTVGM0FcdTY3NDBcdTY1RjZcdTc1NTlcdTRFMEJcdTUzNEFcdTYyMkEgSlNPTlx1MzAwMlxyXG5cclxuaW1wb3J0IHsgZXhpc3RzU3luYywgbWtkaXJTeW5jLCByZWFkRmlsZVN5bmMsIHJlbmFtZVN5bmMsIHdyaXRlRmlsZVN5bmMgfSBmcm9tICdub2RlOmZzJ1xyXG5pbXBvcnQgeyBob21lZGlyIH0gZnJvbSAnbm9kZTpvcydcclxuaW1wb3J0IHsgZGlybmFtZSwgam9pbiB9IGZyb20gJ25vZGU6cGF0aCdcclxuXHJcbmV4cG9ydCB7IGV4aXN0c1N5bmMgfVxyXG5cclxuLyoqXHJcbiAqIERTSCBcdTRFM0JcdTc2RUVcdTVGNTVcdUZGMUFcdTRGMThcdTUxNDhcdThCRkJcdTczQUZcdTU4ODNcdTUzRDhcdTkxQ0YgRFNIX0hPTUVcdUZGMENcdTU0MjZcdTUyMTlcdTc1Mjggfi8uZHNoXHUzMDAyXHJcbiAqIEByZXR1cm5zIERTSCBcdTY1NzBcdTYzNkVcdTY4MzlcdTc2RUVcdTVGNTVcdTc2ODRcdTdFRERcdTVCRjlcdThERUZcdTVGODRcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBkc2hIb21lKCk6IHN0cmluZyB7XHJcbiAgcmV0dXJuIHByb2Nlc3MuZW52LkRTSF9IT01FIHx8IGpvaW4oaG9tZWRpcigpLCAnLmRzaCcpXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTYzRDJcdTRFRjZcdTY1NzBcdTYzNkVcdTc2RUVcdTVGNTVcdUZGMUFcdTlFRDhcdThCQTQgfi8uZHNoL3BsdWdpbnMtZGF0YS9sdW1hL1x1RkYwQ1x1NTNFRlx1NzUyOCBMVU1BX0RBVEFfRElSIFx1ODk4Nlx1NzZENlx1RkYwOFx1NkQ0Qlx1OEJENVx1NzUyOFx1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gcGFydHMgXHU0RjlEXHU2QjIxXHU2MkZDXHU1NzI4XHU2NTcwXHU2MzZFXHU3NkVFXHU1RjU1XHU1NDBFXHU5NzYyXHU3Njg0XHU1QjUwXHU4REVGXHU1Rjg0XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NjJGQ1x1NTk3RFx1NzY4NFx1N0VERFx1NUJGOVx1OERFRlx1NUY4NFx1RkYwOFx1NEUwRFx1NEZERFx1OEJDMVx1NUI1OFx1NTcyOFx1RkYwOVx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIGRhdGFEaXIoLi4ucGFydHM6IHN0cmluZ1tdKTogc3RyaW5nIHtcclxuICBjb25zdCBiYXNlID0gcHJvY2Vzcy5lbnYuTFVNQV9EQVRBX0RJUiB8fCBqb2luKGRzaEhvbWUoKSwgJ3BsdWdpbnMtZGF0YScsICdsdW1hJylcclxuICByZXR1cm4gam9pbihiYXNlLCAuLi5wYXJ0cylcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1OTE0RFx1N0Y2RVx1NjU4N1x1NEVGNlx1OERFRlx1NUY4NFx1RkYxQX4vLmRzaC9wbHVnaW5zLWRhdGEvbHVtYS9jb25maWcuanNvblx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTdFRERcdTVCRjlcdThERUZcdTVGODRcdUZGMDhcdTRFMERcdTRGRERcdThCQzFcdTVCNThcdTU3MjhcdUZGMDlcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBjb25maWdGaWxlKCk6IHN0cmluZyB7XHJcbiAgcmV0dXJuIGRhdGFEaXIoJ2NvbmZpZy5qc29uJylcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1Nzg2RVx1NEZERFx1NzZFRVx1NUY1NVx1NUI1OFx1NTcyOFx1RkYwOFx1OTAxMlx1NUY1Mlx1NTIxQlx1NUVGQVx1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gcGF0aCBcdTc2RUVcdTY4MDdcdTc2RUVcdTVGNTVcdTMwMDJcclxuICogQHJldHVybnMgXHU1NDBDXHU0RTAwXHU0RTJBXHU4REVGXHU1Rjg0XHVGRjBDXHU2NUI5XHU0RkJGXHU5NEZFXHU1RjBGXHU0RjdGXHU3NTI4XHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gZW5zdXJlRGlyKHBhdGg6IHN0cmluZyk6IHN0cmluZyB7XHJcbiAgbWtkaXJTeW5jKHBhdGgsIHsgcmVjdXJzaXZlOiB0cnVlIH0pXHJcbiAgcmV0dXJuIHBhdGhcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1OEJGQiBKU09OIFx1NjU4N1x1NEVGNlx1RkYxQlx1NjU4N1x1NEVGNlx1NEUwRFx1NUI1OFx1NTcyOFx1MzAwMVx1NTE4NVx1NUJCOVx1NTc0Rlx1NjM4OVx1MzAwMVx1NUI1N1x1NkJCNVx1N0M3Qlx1NTc4Qlx1NEUwRFx1NUJGOVx1OTBGRFx1OTAwMFx1NTZERSBmYWxsYmFja1x1RkYwQ1x1NEUwRFx1NjI5Qlx1NUYwMlx1NUUzOFx1MzAwMlxyXG4gKiBAcGFyYW0gZmlsZSBcdTY1ODdcdTRFRjZcdTdFRERcdTVCRjlcdThERUZcdTVGODRcdTMwMDJcclxuICogQHBhcmFtIGZhbGxiYWNrIFx1OUVEOFx1OEJBNFx1NTAzQ1x1RkYwOFx1NEYyMFx1NTFGRFx1NjU3MFx1NTIxOVx1NkJDRlx1NkIyMVx1NzNCMFx1N0I5N1x1RkYwOVx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTg5RTNcdTY3OTBcdTUxRkFcdTc2ODRcdTUwM0NcdTYyMTYgZmFsbGJhY2tcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiByZWFkSnNvbjxUPihmaWxlOiBzdHJpbmcsIGZhbGxiYWNrOiBUKTogVCB7XHJcbiAgdHJ5IHtcclxuICAgIGxldCB0ZXh0ID0gcmVhZEZpbGVTeW5jKGZpbGUsICd1dGY4JylcclxuICAgIGlmICh0ZXh0LmNoYXJDb2RlQXQoMCkgPT09IDB4ZmVmZikgdGV4dCA9IHRleHQuc2xpY2UoMSlcclxuICAgIHJldHVybiBKU09OLnBhcnNlKHRleHQpIGFzIFRcclxuICB9IGNhdGNoIHtcclxuICAgIHJldHVybiBmYWxsYmFja1xyXG4gIH1cclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NTE5OSBKU09OIFx1NjU4N1x1NEVGNlx1RkYwOFVURi04XHUzMDAxMiBcdTdBN0FcdTY4M0NcdTdGMjlcdThGREJcdTMwMDFcdTUxNDhcdTUxOTlcdTRFMzRcdTY1RjZcdTY1ODdcdTRFRjZcdTUxOERcdTY1MzlcdTU0MERcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIGZpbGUgXHU2NTg3XHU0RUY2XHU3RUREXHU1QkY5XHU4REVGXHU1Rjg0XHVGRjBDXHU3MjM2XHU3NkVFXHU1RjU1XHU0RjFBXHU4MUVBXHU1MkE4XHU1MjFCXHU1RUZBXHUzMDAyXHJcbiAqIEBwYXJhbSB2YWx1ZSBcdTRFRkJcdTYxMEZcdTUzRUZcdTVFOEZcdTUyMTdcdTUzMTZcdTUwM0NcdTMwMDJcclxuICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gd3JpdGVKc29uKGZpbGU6IHN0cmluZywgdmFsdWU6IHVua25vd24pOiB2b2lkIHtcclxuICBlbnN1cmVEaXIoZGlybmFtZShmaWxlKSlcclxuICBjb25zdCB0bXAgPSBgJHtmaWxlfS50bXAtJHtwcm9jZXNzLnBpZH1gXHJcbiAgd3JpdGVGaWxlU3luYyh0bXAsIEpTT04uc3RyaW5naWZ5KHZhbHVlLCBudWxsLCAyKSwgJ3V0ZjgnKVxyXG4gIHJlbmFtZVN5bmModG1wLCBmaWxlKVxyXG59XHJcbiIsICIvLyBMdW1hIFx1MDBCNyBcdTgxMzFcdTY1NEZcdUZGMUF0b2tlblx1MzAwMVx1NUJDNlx1NzgwMVx1MzAwMUNvb2tpZSBcdTRFMERcdThCQjhcdTUzOUZcdTY4MzdcdTUxRkFcdTczQjBcdTU3MjhcdTY1RTVcdTVGRDdcdTU0OENcdTk3NjJcdTY3N0ZcdTYzQTVcdTUzRTNcdTkxQ0NcdTMwMDJcclxuXHJcbi8qKiBcdTU2RkFcdTVCOUFcdTg5QzRcdTUyMTlcdUZGMUFcdTVFMzhcdTg5QzFcdTc2ODRcdTMwMENcdTc3MEJcdThENzdcdTY3NjVcdTVDMzFcdTY2MkZcdTVCQzZcdTk0QTVcdTMwMERcdTc2ODRcdTUxOTlcdTZDRDVcdUZGMENcdTRFMDBcdTVGOEJcdTYyQjlcdTYyMTAgKioqXHUzMDAyICovXHJcbmNvbnN0IFBBVFRFUk5TOiBSZWFkb25seUFycmF5PHJlYWRvbmx5IFtSZWdFeHAsIHN0cmluZ10+ID0gW1xyXG4gIC8vIEF1dGhvcml6YXRpb246IEJlYXJlciB4eHhcdUZGMDhcdTg5ODFcdTUxNDhcdTRFOEVcdTRFMEJcdTk3NjJcdTc2ODQga2V5PXZhbHVlXHVGRjBDXHU1NDI2XHU1MjE5XHU1M0VBXHU1MjY5IFwiQmVhcmVyXCIgXHU4OEFCXHU2MkI5XHU2Mzg5XHVGRjA5XHJcbiAgWy8oQXV0aG9yaXphdGlvbltcIiddP1xccypbOj1dXFxzKltcIiddPykoPzpCZWFyZXJcXHMrKT9bQS1aYS16MC05Ll9+Ky89LV17OCx9L2dpLCAnJDEqKionXSxcclxuICAvLyBrZXk9dmFsdWUgLyBrZXk6IHZhbHVlXHJcbiAgWy8oKD86YWNjZXNzW18tXT90b2tlbnx0b2tlbnxwYXNzd29yZHxwYXNzd2R8cHdkfHNlY3JldHxhcGlbXy1dP2tleXxjb29raWV8YXV0aG9yaXphdGlvbilbXCInXT9cXHMqWzo9XVxccypbXCInXT8pKFteXFxzXCInLDsmXXs0LH0pL2dpLCAnJDEqKionXSxcclxuICAvLyBCZWFyZXIgeHh4XHJcbiAgWy8oQmVhcmVyXFxzKylbQS1aYS16MC05Ll9+Ky89LV17OCx9L2csICckMSoqKiddLFxyXG4gIC8vIHNrLSBcdTVGMDBcdTU5MzRcdTc2ODRcdTVCQzZcdTk0QTVcclxuICBbL1xcYnNrLVtBLVphLXowLTlfLV17MTYsfVxcYi9nLCAnc2stKioqJ10sXHJcbiAgLy8gVVJMIFx1NjdFNVx1OEJFMlx1NTNDMlx1NjU3MFx1OTFDQ1x1NzY4NCB0b2tlblxyXG4gIFsvKFs/Jl0oPzp0b2tlbnxhY2Nlc3NfdG9rZW58a2V5KT0pW14mXFxzXSsvZ2ksICckMSoqKiddLFxyXG5dXHJcblxyXG4vKiogXHU4RkQwXHU4ODRDXHU2NUY2XHU3NjdCXHU4QkIwXHU3Njg0XHU2NTRGXHU2MTFGXHU1MDNDXHVGRjA4XHU2QkQ0XHU1OTgyXHU1RjUzXHU1MjREIE9uZUJvdCB0b2tlblx1RkYwOVx1RkYxQVx1NTFGQVx1NzNCMFx1NUMzMVx1NjU3NFx1NkJCNVx1NjZGRlx1NjM2Mlx1MzAwMiAqL1xyXG5jb25zdCBrbm93biA9IG5ldyBTZXQ8c3RyaW5nPigpXHJcblxyXG4vKipcclxuICogXHU3NjdCXHU4QkIwXHU0RTAwXHU0RTJBXHU2NTRGXHU2MTFGXHU1MDNDXHVGRjBDXHU0RTRCXHU1NDBFXHU2MjQwXHU2NzA5XHU2NUU1XHU1RkQ3IC8gXHU2M0E1XHU1M0UzXHU2NTg3XHU2NzJDXHU5MUNDXHU1MUZBXHU3M0IwXHU1QjgzXHU5MEZEXHU0RjFBXHU4OEFCXHU2MkI5XHU2Mzg5XHUzMDAyXHJcbiAqIEBwYXJhbSB2YWx1ZSBcdTY1NEZcdTYxMUZcdTUwM0NcdUZGMUJcdTc3RURcdTRFOEUgNiBcdTVCNTdcdTdCMjZcdTc2ODRcdTRFMERcdTc2N0JcdThCQjBcdUZGMDhcdTU5MkFcdTVCQjlcdTY2MTNcdThCRUZcdTRGMjRcdTZCNjNcdTVFMzhcdTY1ODdcdTY3MkNcdUZGMDlcdTMwMDJcclxuICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gcmVnaXN0ZXJTZWNyZXQodmFsdWU6IHVua25vd24pOiB2b2lkIHtcclxuICBjb25zdCB0ZXh0ID0gU3RyaW5nKHZhbHVlID8/ICcnKVxyXG4gIGlmICh0ZXh0Lmxlbmd0aCA+PSA2KSBrbm93bi5hZGQodGV4dClcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NjI4QVx1NEUwMFx1NkJCNVx1NjU4N1x1NjcyQ1x1OTFDQ1x1NURGMlx1NzdFNVx1NzY4NFx1NjU0Rlx1NjExRlx1NTAzQ1x1MzAwMVx1NUUzOFx1ODlDMVx1NUJDNlx1OTRBNVx1NTE5OVx1NkNENVx1NTE2OFx1OTBFOFx1NjZGRlx1NjM2Mlx1NjIxMCAqKipcdTMwMDJcclxuICogQHBhcmFtIHRleHQgXHU1MzlGXHU1OUNCXHU2NTg3XHU2NzJDXHVGRjA4XHU0RUZCXHU2MTBGXHU3QzdCXHU1NzhCXHVGRjBDXHU1MTg1XHU5MEU4XHU4RjZDXHU1QjU3XHU3QjI2XHU0RTMyXHVGRjA5XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1ODEzMVx1NjU0Rlx1NTQwRVx1NzY4NFx1NjU4N1x1NjcyQ1x1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIHJlZGFjdCh0ZXh0OiB1bmtub3duKTogc3RyaW5nIHtcclxuICBsZXQgb3V0ID0gU3RyaW5nKHRleHQgPz8gJycpXHJcbiAgZm9yIChjb25zdCB2YWx1ZSBvZiBrbm93bikge1xyXG4gICAgaWYgKHZhbHVlICYmIG91dC5pbmNsdWRlcyh2YWx1ZSkpIG91dCA9IG91dC5zcGxpdCh2YWx1ZSkuam9pbignKioqJylcclxuICB9XHJcbiAgZm9yIChjb25zdCBbcmUsIHJlcF0gb2YgUEFUVEVSTlMpIG91dCA9IG91dC5yZXBsYWNlKHJlLCByZXApXHJcbiAgcmV0dXJuIG91dFxyXG59XHJcbiIsICIvLyBMdW1hIFx1MDBCNyBcdTkxNERcdTdGNkVcdThCRkJcdTUxOTlcdUZGMUFcdTlFRDhcdThCQTRcdTUwM0NcdTMwMDFcdTdDN0JcdTU3OEJcdTY1MzZcdTdBODRcdTMwMDFcdTU0MDhcdTVFNzZcdTk3NjJcdTY3N0ZcdTYzRDBcdTRFQTRcdTc2ODRcdTg4NjVcdTRFMDFcdTMwMDJcclxuLy9cclxuLy8gXHU0RTBEXHU1MDVBIHpvZFx1RkYxQVx1NUI1N1x1NkJCNVx1NUMzMVx1OTBBM1x1NEU0OFx1NTFFMFx1NEUyQVx1RkYwQ1x1NjI0Qlx1NTE5OVx1NjUzNlx1N0E4NFx1NTFGRFx1NjU3MFx1NURGMlx1N0VDRlx1NTkxRlx1NzUyOFx1RkYwQ1x1NEU1Rlx1OTA3Rlx1NTE0RFx1NUYxNVx1NTE2NVx1OEZEMFx1ODg0Q1x1NjVGNlx1NEY5RFx1OEQ1Nlx1MzAwMlxyXG4vLyBcdTkxNERcdTdGNkVcdTg0M0RcdTU3Mjggfi8uZHNoL3BsdWdpbnMtZGF0YS9sdW1hL2NvbmZpZy5qc29uXHVGRjBDXHU5NzYyXHU2NzdGXHU1M0VGXHU0RUU1XHU5MDFBXHU4RkM3IC9sdW1hL2FwaS9jb25maWcgXHU2NTM5XHUzMDAyXHJcblxyXG5pbXBvcnQgeyBjb25maWdGaWxlLCByZWFkSnNvbiwgd3JpdGVKc29uIH0gZnJvbSAnLi9zdG9yZS5qcydcclxuXHJcbi8qKiBTbm93THVtYSBcdTc2RjhcdTUxNzNcdTc2ODRcdTkxNERcdTdGNkVcdUZGMDhcdThGRDlcdThGNkVcdTUzRUFcdTc1MjhcdTUyMzBcdTVCODlcdTg4QzVcdTc2RUVcdTVGNTVcdUZGMENcdTU0MkZcdTUwNUNcdTc1NTlcdTdFRDkgbWFuYWdlciBcdTk2MzZcdTZCQjVcdUZGMDlcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBTbm93THVtYUNvbmZpZyB7XHJcbiAgLyoqIFx1NEUzQlx1NEVCQVx1ODFFQVx1NURGMVx1ODlFM1x1NTM4Qlx1NTFGQVx1Njc2NVx1NzY4NCBTbm93THVtYSBcdTc2RUVcdTVGNTVcdUZGMUJcdTdBN0EgPSBcdThGRDhcdTZDQTFcdTU4NkJcdTMwMDIgKi9cclxuICBkaXI6IHN0cmluZ1xyXG59XHJcblxyXG4vKiogT25lQm90IFx1N0Y1MVx1NTE3M1x1NTczMFx1NTc0MFx1RkYxQVx1NzU1OVx1N0E3QVx1NTIxOVx1NEVDRSBTbm93THVtYSBcdTc2ODRcdTkxNERcdTdGNkVcdTkxQ0NcdTgxRUFcdTUyQThcdThCRkJcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBHYXRld2F5Q29uZmlnIHtcclxuICAvKiogT25lQm90IHYxMSBIVFRQIFx1NjNBNVx1NTNFM1x1NTczMFx1NTc0MFx1RkYwQ1x1NEY4Qlx1NTk4MiBodHRwOi8vMTI3LjAuMC4xOjMwMDBcdTMwMDIgKi9cclxuICBodHRwVXJsOiBzdHJpbmdcclxuICAvKiogT25lQm90IHYxMSBcdTZCNjNcdTU0MTEgV1MgXHU1NzMwXHU1NzQwXHVGRjBDXHU0RjhCXHU1OTgyIHdzOi8vMTI3LjAuMC4xOjMwMDFcdTMwMDJcdTY1MzZcdTRFOEJcdTRFRjZcdTVGQzVcdTk4N0JcdTk3NjBcdTVCODNcdTMwMDIgKi9cclxuICB3c1VybDogc3RyaW5nXHJcbiAgLyoqIEhUVFAgXHU2M0E1XHU1M0UzXHU3Njg0IGFjY2VzcyB0b2tlblx1MzAwMiAqL1xyXG4gIGh0dHBUb2tlbjogc3RyaW5nXHJcbiAgLyoqIFdTIFx1NzY4NCBhY2Nlc3MgdG9rZW5cdTMwMDIgKi9cclxuICB3c1Rva2VuOiBzdHJpbmdcclxufVxyXG5cclxuLyoqIFx1NjNEMlx1NEVGNlx1NTE2OFx1OTBFOFx1OTE0RFx1N0Y2RVx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIEx1bWFDb25maWcge1xyXG4gIC8qKiBcdTY3M0FcdTU2NjhcdTRFQkEgUVEgXHU1M0Y3XHVGRjFCXHU3NTI4XHU2NzY1XHU2ODM4XHU1QkY5XHU3RjUxXHU1MTczXHU4RkRFXHU0RTBBXHU3Njg0XHU1MjMwXHU1RTk1XHU2NjJGXHU0RTBEXHU2NjJGXHU2NzNBXHU1NjY4XHU0RUJBXHUzMDAyICovXHJcbiAgYm90UVE6IHN0cmluZ1xyXG4gIHNub3dsdW1hOiBTbm93THVtYUNvbmZpZ1xyXG4gIGdhdGV3YXk6IEdhdGV3YXlDb25maWdcclxufVxyXG5cclxuLyoqIFx1OUVEOFx1OEJBNFx1OTE0RFx1N0Y2RVx1RkYxQVx1NTE2OFx1OTBFOFx1NEUzQVx1N0E3QVx1MzAwMlx1N0E3QVx1NzZFRVx1NUY1NSA9IFx1NkNBMVx1ODhDNSBTbm93THVtYVx1RkYwQ1x1N0E3QVx1NTczMFx1NTc0MCA9IFx1ODFFQVx1NTJBOFx1OEJGQlx1MzAwMiAqL1xyXG5leHBvcnQgY29uc3QgREVGQVVMVF9DT05GSUc6IEx1bWFDb25maWcgPSB7XHJcbiAgYm90UVE6ICcnLFxyXG4gIHNub3dsdW1hOiB7IGRpcjogJycgfSxcclxuICBnYXRld2F5OiB7IGh0dHBVcmw6ICcnLCB3c1VybDogJycsIGh0dHBUb2tlbjogJycsIHdzVG9rZW46ICcnIH0sXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTYyOEFcdTY3MkFcdTc3RTVcdTUwM0NcdTY1MzZcdTdBODRcdTYyMTBcdTVCNTdcdTdCMjZcdTRFMzJcdUZGMDhcdTUzQkJcdTYzODlcdTk5OTZcdTVDM0VcdTdBN0FcdTc2N0RcdUZGMDlcdUZGMENcdTk3NUVcdTVCNTdcdTdCMjZcdTRFMzJcdTRFMDBcdTVGOEJcdTVGNTNcdTdBN0FcdTMwMDJcclxuICogQHBhcmFtIHZhbHVlIFx1NTkxNlx1OTBFOFx1NEYyMFx1OEZEQlx1Njc2NVx1NzY4NFx1NTAzQ1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTY1MzZcdTdBODRcdTU0MEVcdTc2ODRcdTVCNTdcdTdCMjZcdTRFMzJcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIGFzU3RyaW5nKHZhbHVlOiB1bmtub3duKTogc3RyaW5nIHtcclxuICByZXR1cm4gdHlwZW9mIHZhbHVlID09PSAnc3RyaW5nJyA/IHZhbHVlLnRyaW0oKSA6ICcnXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTYyOEFcdTU5MTZcdTkwRThcdTY1NzBcdTYzNkVcdTY1MzZcdTdBODRcdTYyMTBcdTkxNERcdTdGNkVcdTVCRjlcdThDNjFcdUZGMENcdTdGM0FcdTVCNTdcdTZCQjVcdTU4NkJcdTlFRDhcdThCQTRcdTUwM0NcdTMwMDJcclxuICogXHU3NTI4XHU0RThFXHUzMDBDXHU4QkZCXHU2NTg3XHU0RUY2XHUzMDBEXHU1NDhDXHUzMDBDXHU4QkZCXHU5NzYyXHU2NzdGXHU2M0QwXHU0RUE0XHU3Njg0IEpTT05cdTMwMERcdTRFMjRcdTU5MDRcdTMwMDJcclxuICogQHBhcmFtIHJhdyBcdTY3MkFcdTc3RTVcdTdFRDNcdTY3ODRcdTMwMDJcclxuICogQHJldHVybnMgXHU1QjhDXHU2NTc0XHU5MTREXHU3RjZFXHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gbm9ybWFsaXplQ29uZmlnKHJhdzogdW5rbm93bik6IEx1bWFDb25maWcge1xyXG4gIGNvbnN0IHNyYyA9IChyYXcgJiYgdHlwZW9mIHJhdyA9PT0gJ29iamVjdCcgPyByYXcgOiB7fSkgYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj5cclxuICBjb25zdCBzbm93bHVtYSA9IChzcmMuc25vd2x1bWEgJiYgdHlwZW9mIHNyYy5zbm93bHVtYSA9PT0gJ29iamVjdCcgPyBzcmMuc25vd2x1bWEgOiB7fSkgYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj5cclxuICBjb25zdCBnYXRld2F5ID0gKHNyYy5nYXRld2F5ICYmIHR5cGVvZiBzcmMuZ2F0ZXdheSA9PT0gJ29iamVjdCcgPyBzcmMuZ2F0ZXdheSA6IHt9KSBhcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPlxyXG4gIHJldHVybiB7XHJcbiAgICBib3RRUTogYXNTdHJpbmcoc3JjLmJvdFFRKSxcclxuICAgIHNub3dsdW1hOiB7IGRpcjogYXNTdHJpbmcoc25vd2x1bWEuZGlyKSB9LFxyXG4gICAgZ2F0ZXdheToge1xyXG4gICAgICBodHRwVXJsOiBhc1N0cmluZyhnYXRld2F5Lmh0dHBVcmwpLFxyXG4gICAgICB3c1VybDogYXNTdHJpbmcoZ2F0ZXdheS53c1VybCksXHJcbiAgICAgIGh0dHBUb2tlbjogYXNTdHJpbmcoZ2F0ZXdheS5odHRwVG9rZW4pLFxyXG4gICAgICB3c1Rva2VuOiBhc1N0cmluZyhnYXRld2F5LndzVG9rZW4pLFxyXG4gICAgfSxcclxuICB9XHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTc1MjhcdTk3NjJcdTY3N0ZcdTYzRDBcdTRFQTRcdTc2ODRcdTg4NjVcdTRFMDFcdTg5ODZcdTc2RDZcdTczQjBcdTY3MDlcdTkxNERcdTdGNkVcdUZGMUFcdTUzRUFcdThCQTRcdTUxRkFcdTczQjBcdTRFMTRcdTY2MkZcdTVCNTdcdTdCMjZcdTRFMzJcdTc2ODRcdTVCNTdcdTZCQjVcdUZGMENcdTUxNzZcdTRGNTlcdTRGRERcdTYzMDFcdTUzOUZcdTUwM0NcdTMwMDJcclxuICogQHBhcmFtIGJhc2UgXHU3M0IwXHU2NzA5XHU5MTREXHU3RjZFXHUzMDAyXHJcbiAqIEBwYXJhbSBwYXRjaCBcdTk3NjJcdTY3N0ZcdTYzRDBcdTRFQTRcdTc2ODRcdTY3MkFcdTc3RTVcdTdFRDNcdTY3ODRcdTMwMDJcclxuICogQHJldHVybnMgXHU1NDA4XHU1RTc2XHU1NDBFXHU3Njg0XHU2NUIwXHU5MTREXHU3RjZFXHVGRjA4XHU0RTBEXHU1MTk5XHU3NkQ4XHVGRjA5XHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gbWVyZ2VDb25maWcoYmFzZTogTHVtYUNvbmZpZywgcGF0Y2g6IHVua25vd24pOiBMdW1hQ29uZmlnIHtcclxuICBjb25zdCBzcmMgPSAocGF0Y2ggJiYgdHlwZW9mIHBhdGNoID09PSAnb2JqZWN0JyA/IHBhdGNoIDoge30pIGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+XHJcbiAgY29uc3QgcGljayA9IChvYmo6IFJlY29yZDxzdHJpbmcsIHVua25vd24+LCBrZXk6IHN0cmluZywgZmFsbGJhY2s6IHN0cmluZyk6IHN0cmluZyA9PiB7XHJcbiAgICBjb25zdCB2YWx1ZSA9IG9ialtrZXldXHJcbiAgICByZXR1cm4gdHlwZW9mIHZhbHVlID09PSAnc3RyaW5nJyA/IHZhbHVlLnRyaW0oKSA6IGZhbGxiYWNrXHJcbiAgfVxyXG4gIGNvbnN0IHNub3dsdW1hID0gKHNyYy5zbm93bHVtYSAmJiB0eXBlb2Ygc3JjLnNub3dsdW1hID09PSAnb2JqZWN0JyA/IHNyYy5zbm93bHVtYSA6IHt9KSBhcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPlxyXG4gIGNvbnN0IGdhdGV3YXkgPSAoc3JjLmdhdGV3YXkgJiYgdHlwZW9mIHNyYy5nYXRld2F5ID09PSAnb2JqZWN0JyA/IHNyYy5nYXRld2F5IDoge30pIGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+XHJcbiAgcmV0dXJuIHtcclxuICAgIGJvdFFROiBwaWNrKHNyYywgJ2JvdFFRJywgYmFzZS5ib3RRUSksXHJcbiAgICBzbm93bHVtYTogeyBkaXI6IHBpY2soc25vd2x1bWEsICdkaXInLCBiYXNlLnNub3dsdW1hLmRpcikgfSxcclxuICAgIGdhdGV3YXk6IHtcclxuICAgICAgaHR0cFVybDogcGljayhnYXRld2F5LCAnaHR0cFVybCcsIGJhc2UuZ2F0ZXdheS5odHRwVXJsKSxcclxuICAgICAgd3NVcmw6IHBpY2soZ2F0ZXdheSwgJ3dzVXJsJywgYmFzZS5nYXRld2F5LndzVXJsKSxcclxuICAgICAgaHR0cFRva2VuOiBwaWNrKGdhdGV3YXksICdodHRwVG9rZW4nLCBiYXNlLmdhdGV3YXkuaHR0cFRva2VuKSxcclxuICAgICAgd3NUb2tlbjogcGljayhnYXRld2F5LCAnd3NUb2tlbicsIGJhc2UuZ2F0ZXdheS53c1Rva2VuKSxcclxuICAgIH0sXHJcbiAgfVxyXG59XHJcblxyXG4vKipcclxuICogXHU4QkZCXHU5MTREXHU3RjZFXHVGRjFBXHU2NTg3XHU0RUY2XHU0RTBEXHU1QjU4XHU1NzI4XHU2MjE2XHU1QjU3XHU2QkI1XHU1NzRGXHU0RTg2XHU5MEZEXHU5MDAwXHU1NkRFXHU5RUQ4XHU4QkE0XHU1MDNDXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NUI4Q1x1NjU3NFx1OTE0RFx1N0Y2RVx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIGxvYWRDb25maWcoKTogTHVtYUNvbmZpZyB7XHJcbiAgcmV0dXJuIG5vcm1hbGl6ZUNvbmZpZyhyZWFkSnNvbjx1bmtub3duPihjb25maWdGaWxlKCksIERFRkFVTFRfQ09ORklHKSlcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NTE5OVx1OTE0RFx1N0Y2RVx1RkYxQVx1NTE0OFx1NjUzNlx1N0E4NFx1NTE4RFx1ODQzRFx1NzZEOFx1RkYwQ1x1NEZERFx1OEJDMVx1NzhDMVx1NzZEOFx1NEUwQVx1NkMzOFx1OEZEQ1x1NjYyRlx1NUI4Q1x1NjU3NFx1N0VEM1x1Njc4NFx1MzAwMlxyXG4gKiBAcGFyYW0gbmV4dCBcdTVGODVcdTRGRERcdTVCNThcdTc2ODRcdTkxNERcdTdGNkVcdUZGMDhcdTUzRUZcdTRFRTVcdTY2MkZcdTRFRkJcdTYxMEZcdTdFRDNcdTY3ODRcdUZGMDlcdTMwMDJcclxuICogQHJldHVybnMgXHU1QjlFXHU5NjQ1XHU1MTk5XHU4RkRCXHU1M0JCXHU3Njg0XHU5MTREXHU3RjZFXHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gc2F2ZUNvbmZpZyhuZXh0OiB1bmtub3duKTogTHVtYUNvbmZpZyB7XHJcbiAgY29uc3QgY29uZmlnID0gbm9ybWFsaXplQ29uZmlnKG5leHQpXHJcbiAgd3JpdGVKc29uKGNvbmZpZ0ZpbGUoKSwgY29uZmlnKVxyXG4gIHJldHVybiBjb25maWdcclxufVxyXG4iLCAiLy8gTHVtYSBcdTAwQjcgT25lQm90IHYxMSBcdTVCQTJcdTYyMzdcdTdBRUZcdUZGMUFIVFRQIFx1OEMwM1x1NjNBNVx1NTNFMyArIFdTXHVGRjA4VW5pdmVyc2FsXHVGRjA5XHU2NTM2XHU0RThCXHU0RUY2ICsgXHU2NUFEXHU3RUJGXHU5MDAwXHU5MDdGXHU5MUNEXHU4RkRFXHUzMDAyXHJcbi8vXHJcbi8vIFx1NTNFQVx1NzUyOCBOb2RlIDIyIFx1ODFFQVx1NUUyNlx1NzY4NCBmZXRjaCAvIFdlYlNvY2tldFx1RkYwQ1x1NEUwRFx1NUYxNVx1N0IyQ1x1NEUwOVx1NjVCOVx1NEY5RFx1OEQ1Nlx1MzAwMlxyXG4vLyBcdTUyMDZcdTVDNDJcdTdFQTZcdTY3NUZcdUZGMUFcdThGRDlcdTkxQ0NcdTRFMERcdThCQTRcdThCQzYgRFNIXHVGRjBDXHU0RTVGXHU0RTBEXHU4QkE0XHU4QkM2XHU4MDRBXHU1OTI5XHU0RTFBXHU1MkExXHVGRjBDXHU1M0VBXHU4QkE0IE9uZUJvdCBcdTUzNEZcdThCQUVcdTMwMDJcclxuXHJcbmltcG9ydCB0eXBlIHsgT25lQm90QXBpUmVzcG9uc2UsIE9uZUJvdEVuZHBvaW50LCBPbmVCb3RFdmVudCwgT25lQm90U3RhdGUgfSBmcm9tICcuL3R5cGVzLmpzJ1xyXG5cclxuLyoqIFx1OTFDRFx1OEZERVx1OTAwMFx1OTA3Rlx1RkYxQVx1NEVDRSAyIFx1NzlEMlx1OEQ3N1x1N0ZGQlx1NTAwRFx1RkYwQ1x1NUMwMVx1OTg3NiAzMCBcdTc5RDJcdTMwMDIgKi9cclxuY29uc3QgUkVDT05ORUNUX01JTiA9IDIwMDBcclxuY29uc3QgUkVDT05ORUNUX01BWCA9IDMwMDAwXHJcblxyXG4vKiogXHU3RjUxXHU3RURDXHU1QzQyXHU1OTMxXHU4RDI1XHU2NUY2XHU3Njg0XHU5MUNEXHU4QkQ1XHU5NUY0XHU5Njk0XHVGRjA4XHU3RjUxXHU1MTczXHU1MjFBXHU5MUNEXHU1NDJGXHUzMDAxXHU3QUVGXHU1M0UzXHU4RkQ4XHU2Q0ExXHU5MUNBXHU2NTNFXHU2NUY2XHU1MjJCXHU2MDI1XHU3NzQwXHU0RTIyXHU2RDg4XHU2MDZGXHVGRjA5XHUzMDAyICovXHJcbmNvbnN0IFJFVFJZX0RFTEFZUzogcmVhZG9ubHkgbnVtYmVyW10gPSBbMTAwMCwgMzAwMCwgNTAwMF1cclxuXHJcbi8qKlxyXG4gKiBcdTdCNDlcdTVGODVcdTgyRTVcdTVFNzJcdTZCRUJcdTc5RDJcdTMwMDJcclxuICogQHBhcmFtIG1zIFx1NkJFQlx1NzlEMlx1NjU3MFx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTUyMzBcdTcwQjlcdTU0MEUgcmVzb2x2ZVx1MzAwMlxyXG4gKi9cclxuZnVuY3Rpb24gc2xlZXAobXM6IG51bWJlcik6IFByb21pc2U8dm9pZD4ge1xyXG4gIHJldHVybiBuZXcgUHJvbWlzZSgocmVzb2x2ZSkgPT4gc2V0VGltZW91dChyZXNvbHZlLCBtcykpXHJcbn1cclxuXHJcbi8qKiBPbmVCb3QgXHU1QkEyXHU2MjM3XHU3QUVGXHU5NzAwXHU4OTgxXHU3Njg0XHU2NUU1XHU1RkQ3XHU1MUZBXHU1M0UzXHVGRjA4XHU3RUQzXHU2Nzg0XHU0RTBBXHU1MTdDXHU1QkI5IGNvcmUvbG9nZ2VyIFx1NzY4NCBMb2dTaW5rXHVGRjA5XHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgT25lQm90TG9nIHtcclxuICBpbmZvKC4uLmFyZ3M6IHVua25vd25bXSk6IHZvaWRcclxuICB3YXJuKC4uLmFyZ3M6IHVua25vd25bXSk6IHZvaWRcclxuICBkZWJ1ZyguLi5hcmdzOiB1bmtub3duW10pOiB2b2lkXHJcbn1cclxuXHJcbi8qKiBXUyBcdTVCQTJcdTYyMzdcdTdBRUZcdTc2ODRcdTY3MDBcdTVDMEZcdTVGNjJcdTcyQjZcdUZGMUFcdTUzRUFcdTU4RjBcdTY2MEVcdTY3MkNcdTY1ODdcdTRFRjZcdTc1MjhcdTUyMzBcdTc2ODRcdTYyMTBcdTU0NThcdUZGMENcdTkwN0ZcdTVGMDAgQHR5cGVzL25vZGUgXHU5MUNDXHU2Q0ExXHU1MTY4XHU1QzQwXHU1OEYwXHU2NjBFXHU3Njg0IFdlYlNvY2tldFx1MzAwMiAqL1xyXG5pbnRlcmZhY2UgV3NTb2NrZXQge1xyXG4gIHJlYWR5U3RhdGU6IG51bWJlclxyXG4gIHNlbmQoZGF0YTogc3RyaW5nKTogdm9pZFxyXG4gIGNsb3NlKCk6IHZvaWRcclxuICBvbm9wZW46ICgoZXZlbnQ6IHVua25vd24pID0+IHZvaWQpIHwgbnVsbFxyXG4gIG9ubWVzc2FnZTogKChldmVudDogeyBkYXRhOiB1bmtub3duIH0pID0+IHZvaWQpIHwgbnVsbFxyXG4gIG9uY2xvc2U6ICgoZXZlbnQ6IHsgY29kZT86IG51bWJlciB9KSA9PiB2b2lkKSB8IG51bGxcclxuICBvbmVycm9yOiAoKGV2ZW50OiB1bmtub3duKSA9PiB2b2lkKSB8IG51bGxcclxufVxyXG5cclxuLyoqIFdlYlNvY2tldCBcdTY3ODRcdTkwMjBcdTUxRkRcdTY1NzBcdTc2ODRcdTY3MDBcdTVDMEZcdTVGNjJcdTcyQjZcdTMwMDIgKi9cclxudHlwZSBXc0NvbnN0cnVjdG9yID0gbmV3ICh1cmw6IHN0cmluZykgPT4gV3NTb2NrZXRcclxuXHJcbi8qKiBcdTRFMDBcdTZCMjEgY2FsbCBcdTc2ODRcdTUzRUZcdTkwMDlcdTk4NzlcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBPbmVCb3RDYWxsT3B0aW9ucyB7XHJcbiAgLyoqIFx1NTM1NVx1NkIyMVx1OEJGN1x1NkM0Mlx1OEQ4NVx1NjVGNlx1RkYwOFx1NkJFQlx1NzlEMlx1RkYwOVx1MzAwMiAqL1xyXG4gIHRpbWVvdXRNcz86IG51bWJlclxyXG4gIC8qKiBcdTdGNTFcdTdFRENcdTVDNDJcdTU5MzFcdThEMjVcdTY1RjZcdTY3MDBcdTU5MUFcdTkxQ0RcdThCRDVcdTUxRTBcdTZCMjFcdTMwMDIgKi9cclxuICByZXRyaWVzPzogbnVtYmVyXHJcbn1cclxuXHJcbi8qKiBcdTVCQTJcdTYyMzdcdTdBRUZcdTVERTVcdTUzODJcdTUzQzJcdTY1NzBcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBPbmVCb3RDbGllbnRPcHRpb25zIHtcclxuICAvKiogXHU2QkNGXHU2QjIxXHU4RkRFXHU2M0E1IC8gXHU2QkNGXHU2QjIxXHU4QzAzXHU3NTI4XHU2NUY2XHU3M0IwXHU1M0Q2XHU1NzMwXHU1NzQwXHVGRjFBXHU2NTM5XHU0RTg2XHU5MTREXHU3RjZFXHU0RTBEXHU3NTI4XHU5MUNEXHU1RUZBXHU1QkEyXHU2MjM3XHU3QUVGXHUzMDAyICovXHJcbiAgZW5kcG9pbnQ6ICgpID0+IE9uZUJvdEVuZHBvaW50XHJcbiAgLyoqIFx1NjUzNlx1NTIzMFx1NEU4Qlx1NEVGNlx1RkYwOFx1NURGMlx1Nzg2RVx1OEJBNFx1NEUwRFx1NjYyRlx1NjNBNVx1NTNFM1x1NTZERVx1NTMwNVx1RkYwOVx1MzAwMiAqL1xyXG4gIG9uRXZlbnQ/OiAoZXZlbnQ6IE9uZUJvdEV2ZW50KSA9PiB2b2lkXHJcbiAgLyoqIFx1NzJCNlx1NjAwMVx1NTNEOFx1NTMxNlx1NTZERVx1OEMwM1x1MzAwMiAqL1xyXG4gIG9uU3RhdGU/OiAoc3RhdGU6IE9uZUJvdFN0YXRlLCBkZXRhaWw/OiBzdHJpbmcpID0+IHZvaWRcclxuICBsb2c6IE9uZUJvdExvZ1xyXG4gIC8qKiBcdTg5ODZcdTc2RDZcdTkxQ0RcdThCRDVcdTk1RjRcdTk2OTRcdUZGMDhcdTZENEJcdThCRDVcdTc1MjhcdUZGMDlcdTMwMDIgKi9cclxuICByZXRyeURlbGF5cz86IHJlYWRvbmx5IG51bWJlcltdXHJcbn1cclxuXHJcbi8qKiBcdTVCRjlcdTU5MTZcdTY2QjRcdTk3MzJcdTc2ODRcdTVCQTJcdTYyMzdcdTdBRUZcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBPbmVCb3RDbGllbnQge1xyXG4gIC8qKiBcdThDMDNcdTRFMDBcdTRFMkEgT25lQm90IFx1NjNBNVx1NTNFM1x1RkYwQ1x1OEZENFx1NTZERSBkYXRhXHUzMDAyICovXHJcbiAgY2FsbDxUID0gdW5rbm93bj4oYWN0aW9uOiBzdHJpbmcsIHBhcmFtcz86IFJlY29yZDxzdHJpbmcsIHVua25vd24+LCBvcHRpb25zPzogT25lQm90Q2FsbE9wdGlvbnMpOiBQcm9taXNlPFQ+XHJcbiAgLyoqIFx1NUYwMFx1NTlDQlx1OEZERVx1NjNBNVx1RkYwOFx1NUU0Mlx1N0I0OVx1RkYwOVx1MzAwMiAqL1xyXG4gIHN0YXJ0KCk6IHZvaWRcclxuICAvKiogXHU0RTNCXHU1MkE4XHU2NUFEXHU1RjAwXHU1RTc2XHU1MDVDXHU2QjYyXHU5MUNEXHU4RkRFXHUzMDAyICovXHJcbiAgc3RvcCgpOiB2b2lkXHJcbiAgLyoqIFx1NjVBRFx1NUYwMFx1NTQwRVx1OTFDRFx1OEZERVx1MzAwMiAqL1xyXG4gIHJlc3RhcnQoKTogdm9pZFxyXG4gIC8qKiBcdTVGNTNcdTUyNERcdTcyQjZcdTYwMDFcdTMwMDIgKi9cclxuICByZWFkb25seSBzdGF0ZTogT25lQm90U3RhdGVcclxufVxyXG5cclxuLyoqIFx1NTkzMVx1OEQyNVx1NEZFMVx1NjA2Rlx1RkYxQU9uZUJvdCBcdTU2REVcdTUzMDVcdTYyMTZcdTY3MkNcdTU3MzBcdTYyRkNcdTc2ODRcdTk1MTlcdThCRUZcdTkwRkRcdTU3MjhcdThGRDlcdTRFMkFcdTVGNjJcdTcyQjZcdTkxQ0NcdTUzRDZcdThCRjRcdTY2MEVcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBPbmVCb3RGYWlsdXJlIHtcclxuICBtZXNzYWdlPzogc3RyaW5nXHJcbiAgd29yZGluZz86IHN0cmluZ1xyXG4gIHJldGNvZGU/OiBudW1iZXIgfCBzdHJpbmdcclxuICBzdGF0dXM/OiBzdHJpbmdcclxuICBkYXRhPzogdW5rbm93blxyXG59XHJcblxyXG4vKiogT25lQm90IFx1OEMwM1x1NzUyOFx1NTkzMVx1OEQyNVx1RkYxQXRyYW5zcG9ydD10cnVlIFx1ODg2OFx1NzkzQVx1MzAwQ1x1NjgzOVx1NjcyQ1x1NkNBMVx1OEZERVx1NEUwQVx1N0Y1MVx1NTE3M1x1MzAwRFx1RkYwQ1x1NTNFRlx1NEVFNVx1OTFDRFx1OEJENVx1MzAwMiAqL1xyXG5leHBvcnQgY2xhc3MgT25lQm90RXJyb3IgZXh0ZW5kcyBFcnJvciB7XHJcbiAgcmVhZG9ubHkgYWN0aW9uOiBzdHJpbmdcclxuICByZWFkb25seSBkYXRhOiBPbmVCb3RGYWlsdXJlXHJcbiAgcmVhZG9ubHkgdHJhbnNwb3J0OiBib29sZWFuXHJcblxyXG4gIC8qKlxyXG4gICAqIEBwYXJhbSBhY3Rpb24gXHU2M0E1XHU1M0UzXHU1NDBEXHUzMDAyXHJcbiAgICogQHBhcmFtIGRhdGEgXHU1NkRFXHU1MzA1XHU2MjE2XHU5NTE5XHU4QkVGXHU0RkUxXHU2MDZGXHUzMDAyXHJcbiAgICogQHBhcmFtIG9wdGlvbnMudHJhbnNwb3J0IFx1NjYyRlx1NTQyNlx1NjYyRlx1N0Y1MVx1N0VEQ1x1NUM0Mlx1NTkzMVx1OEQyNVx1MzAwMlxyXG4gICAqL1xyXG4gIGNvbnN0cnVjdG9yKGFjdGlvbjogc3RyaW5nLCBkYXRhOiBPbmVCb3RGYWlsdXJlLCBvcHRpb25zOiB7IHRyYW5zcG9ydD86IGJvb2xlYW4gfSA9IHt9KSB7XHJcbiAgICBzdXBlcihgJHthY3Rpb259IFx1NTkzMVx1OEQyNVx1RkYxQSR7ZGF0YS5tZXNzYWdlIHx8IGRhdGEud29yZGluZyB8fCBkYXRhLnJldGNvZGUgfHwgJ1x1NjcyQVx1NzdFNVx1OTUxOVx1OEJFRid9YClcclxuICAgIHRoaXMubmFtZSA9ICdPbmVCb3RFcnJvcidcclxuICAgIHRoaXMuYWN0aW9uID0gYWN0aW9uXHJcbiAgICB0aGlzLmRhdGEgPSBkYXRhXHJcbiAgICB0aGlzLnRyYW5zcG9ydCA9IG9wdGlvbnMudHJhbnNwb3J0ID09PSB0cnVlXHJcbiAgfVxyXG59XHJcblxyXG4vKipcclxuICogXHU2MjhBIFdTIFx1NjUzNlx1NTIzMFx1NzY4NFx1NjU3MFx1NjM2RVx1OEY2Q1x1NjIxMFx1NUI1N1x1N0IyNlx1NEUzMlx1RkYwOFx1N0VERlx1NEUwMFx1NjMwOSBVVEYtOCBcdTg5RTNcdTc4MDFcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIGRhdGEgV2ViU29ja2V0IFx1NzY4NCBtZXNzYWdlLmRhdGFcdUZGMDhzdHJpbmcgLyBBcnJheUJ1ZmZlciAvIFR5cGVkQXJyYXlcdUZGMDlcdTMwMDJcclxuICogQHJldHVybnMgXHU4OUUzXHU3ODAxXHU1NDBFXHU3Njg0XHU2NTg3XHU2NzJDXHVGRjFCXHU0RTBEXHU4QkE0XHU4QkM2XHU3Njg0XHU1QzMxXHU3RUQ5XHU3QTdBXHU0RTMyXHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiBkZWNvZGVXc0RhdGEoZGF0YTogdW5rbm93bik6IHN0cmluZyB7XHJcbiAgaWYgKHR5cGVvZiBkYXRhID09PSAnc3RyaW5nJykgcmV0dXJuIGRhdGFcclxuICBpZiAoZGF0YSBpbnN0YW5jZW9mIEFycmF5QnVmZmVyKSByZXR1cm4gQnVmZmVyLmZyb20oZGF0YSkudG9TdHJpbmcoJ3V0ZjgnKVxyXG4gIGlmIChBcnJheUJ1ZmZlci5pc1ZpZXcoZGF0YSkpIHJldHVybiBCdWZmZXIuZnJvbShkYXRhLmJ1ZmZlciwgZGF0YS5ieXRlT2Zmc2V0LCBkYXRhLmJ5dGVMZW5ndGgpLnRvU3RyaW5nKCd1dGY4JylcclxuICByZXR1cm4gJydcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NTIyNFx1NjVBRFx1NTZERVx1NTMwNVx1NjYyRlx1NEUwRFx1NjYyRlx1NjIxMFx1NTI5Rlx1RkYwOE9uZUJvdCB2MTEgXHU3NTI4IHN0YXR1cz0nb2snIFx1NjIxNiByZXRjb2RlPTAgXHU4ODY4XHU4RkJFXHVGRjA5XHUzMDAyXHJcbiAqIEBwYXJhbSBqc29uIFx1NTZERVx1NTMwNVx1NEY1M1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTY2MkZcdTU0MjZcdTYyMTBcdTUyOUZcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIGlzT2soanNvbjogT25lQm90QXBpUmVzcG9uc2UgfCBudWxsKTogYm9vbGVhbiB7XHJcbiAgcmV0dXJuIEJvb2xlYW4oanNvbiAmJiAoanNvbi5zdGF0dXMgPT09ICdvaycgfHwganNvbi5yZXRjb2RlID09PSAwKSlcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NTIxQlx1NUVGQSBPbmVCb3QgXHU1QkEyXHU2MjM3XHU3QUVGXHUzMDAyXHJcbiAqIEBwYXJhbSBvcHRpb25zIFx1ODlDMSBPbmVCb3RDbGllbnRPcHRpb25zXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NUJBMlx1NjIzN1x1N0FFRlx1NUI5RVx1NEY4Qlx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIGNyZWF0ZU9uZUJvdENsaWVudChvcHRpb25zOiBPbmVCb3RDbGllbnRPcHRpb25zKTogT25lQm90Q2xpZW50IHtcclxuICBjb25zdCByZXRyeURlbGF5cyA9IG9wdGlvbnMucmV0cnlEZWxheXMgPz8gUkVUUllfREVMQVlTXHJcbiAgbGV0IHdzOiBXc1NvY2tldCB8IG51bGwgPSBudWxsXHJcbiAgbGV0IHN0b3BwZWQgPSB0cnVlXHJcbiAgbGV0IHRpbWVyOiBSZXR1cm5UeXBlPHR5cGVvZiBzZXRUaW1lb3V0PiB8IG51bGwgPSBudWxsXHJcbiAgbGV0IGJhY2tvZmYgPSBSRUNPTk5FQ1RfTUlOXHJcbiAgbGV0IHN0YXRlOiBPbmVCb3RTdGF0ZSA9ICdzdG9wcGVkJ1xyXG4gIGxldCBlY2hvU2VxID0gMFxyXG4gIGNvbnN0IHBlbmRpbmcgPSBuZXcgTWFwPHN0cmluZywgeyByZXNvbHZlOiAodmFsdWU6IHVua25vd24pID0+IHZvaWQ7IHJlamVjdDogKGVycm9yOiBFcnJvcikgPT4gdm9pZDsgdGltZXI6IFJldHVyblR5cGU8dHlwZW9mIHNldFRpbWVvdXQ+IH0+KClcclxuXHJcbiAgLyoqXHJcbiAgICogXHU1MjA3XHU2MzYyXHU3MkI2XHU2MDAxXHU1RTc2XHU5MDFBXHU3N0U1XHU1OTE2XHU5MEU4XHVGRjA4XHU1NDBDXHU3MkI2XHU2MDAxXHU0RTBEXHU5MUNEXHU1OTBEXHU5MDFBXHU3N0U1XHVGRjA5XHUzMDAyXHJcbiAgICogQHBhcmFtIG5leHQgXHU2NUIwXHU3MkI2XHU2MDAxXHUzMDAyXHJcbiAgICogQHBhcmFtIGRldGFpbCBcdTk2NDRcdTUyQTBcdThCRjRcdTY2MEVcdUZGMDhcdTY1QURcdTVGMDBcdTUzOUZcdTU2RTBcdTRFNEJcdTdDN0JcdUZGMDlcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBzZXRTdGF0ZShuZXh0OiBPbmVCb3RTdGF0ZSwgZGV0YWlsPzogc3RyaW5nKTogdm9pZCB7XHJcbiAgICBpZiAoc3RhdGUgPT09IG5leHQpIHJldHVyblxyXG4gICAgc3RhdGUgPSBuZXh0XHJcbiAgICB0cnkge1xyXG4gICAgICBvcHRpb25zLm9uU3RhdGU/LihuZXh0LCBkZXRhaWwpXHJcbiAgICB9IGNhdGNoIHtcclxuICAgICAgLy8gXHU1OTE2XHU5MEU4XHU1NkRFXHU4QzAzXHU1MUZBXHU5NTE5XHU0RTBEXHU1RjcxXHU1NENEXHU1QkEyXHU2MjM3XHU3QUVGXHJcbiAgICB9XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdThENzAgV1MgXHU4QzAzXHU0RTAwXHU2QjIxXHU2M0E1XHU1M0UzXHVGRjA4SFRUUCBcdTRFMERcdTUzRUZcdTc1MjhcdTY1RjZcdTc2ODRcdTkwMDBcdThERUZcdUZGMDlcdTMwMDJcclxuICAgKiBAcGFyYW0gYWN0aW9uIFx1NjNBNVx1NTNFM1x1NTQwRFx1MzAwMlxyXG4gICAqIEBwYXJhbSBwYXJhbXMgXHU1M0MyXHU2NTcwXHUzMDAyXHJcbiAgICogQHBhcmFtIHRpbWVvdXRNcyBcdThEODVcdTY1RjZcdTZCRUJcdTc5RDJcdTMwMDJcclxuICAgKiBAcmV0dXJucyBkYXRhXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gY2FsbFdzKGFjdGlvbjogc3RyaW5nLCBwYXJhbXM6IFJlY29yZDxzdHJpbmcsIHVua25vd24+LCB0aW1lb3V0TXM6IG51bWJlcik6IFByb21pc2U8dW5rbm93bj4ge1xyXG4gICAgY29uc3Qgc29ja2V0ID0gd3NcclxuICAgIGlmICghc29ja2V0IHx8IHNvY2tldC5yZWFkeVN0YXRlICE9PSAxKSB7XHJcbiAgICAgIHJldHVybiBQcm9taXNlLnJlamVjdChuZXcgT25lQm90RXJyb3IoYWN0aW9uLCB7IG1lc3NhZ2U6ICdcdTZDQTFcdThGREVcdTRFMEEgUVEgXHU3RjUxXHU1MTczJyB9LCB7IHRyYW5zcG9ydDogdHJ1ZSB9KSlcclxuICAgIH1cclxuICAgIGNvbnN0IGVjaG8gPSBgbHVtYS0ke0RhdGUubm93KCl9LSR7KytlY2hvU2VxfWBcclxuICAgIHJldHVybiBuZXcgUHJvbWlzZTx1bmtub3duPigocmVzb2x2ZSwgcmVqZWN0KSA9PiB7XHJcbiAgICAgIGNvbnN0IGhhbmRsZSA9IHNldFRpbWVvdXQoKCkgPT4ge1xyXG4gICAgICAgIHBlbmRpbmcuZGVsZXRlKGVjaG8pXHJcbiAgICAgICAgcmVqZWN0KG5ldyBPbmVCb3RFcnJvcihhY3Rpb24sIHsgbWVzc2FnZTogJ1x1OEQ4NVx1NjVGNicgfSkpXHJcbiAgICAgIH0sIHRpbWVvdXRNcylcclxuICAgICAgcGVuZGluZy5zZXQoZWNobywgeyByZXNvbHZlLCByZWplY3QsIHRpbWVyOiBoYW5kbGUgfSlcclxuICAgICAgc29ja2V0LnNlbmQoSlNPTi5zdHJpbmdpZnkoeyBhY3Rpb24sIHBhcmFtcywgZWNobyB9KSlcclxuICAgIH0pXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTYyRkNcdTRFMDBcdTUzRTVcdTRFQkFcdTgwRkRcdTc3MEJcdTYxQzJcdTc2ODRcdTMwMENcdThGREVcdTRFMERcdTRFMEFcdTMwMERcdThCRjRcdTY2MEVcdTMwMDJcclxuICAgKiBAcGFyYW0gZXJyb3IgXHU1MzlGXHU1OUNCXHU5NTE5XHU4QkVGXHUzMDAyXHJcbiAgICogQHBhcmFtIGVuZHBvaW50IFx1NUY1M1x1NTI0RFx1NTczMFx1NTc0MFx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1OEJGNFx1NjYwRVx1NjU4N1x1NjcyQ1x1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIGRlc2NyaWJlTmV0RXJyb3IoZXJyb3I6IHVua25vd24sIGVuZHBvaW50OiBPbmVCb3RFbmRwb2ludCk6IHN0cmluZyB7XHJcbiAgICBjb25zdCB3aGVyZSA9IGVuZHBvaW50Lmh0dHBVcmwgfHwgZW5kcG9pbnQud3NVcmwgfHwgJyhcdTZDQTFcdTkxNERcdTU3MzBcdTU3NDApJ1xyXG4gICAgY29uc3QgY2F1c2UgPSBlcnJvciBhcyB7IGNhdXNlPzogeyBjb2RlPzogc3RyaW5nOyBtZXNzYWdlPzogc3RyaW5nIH07IG1lc3NhZ2U/OiBzdHJpbmcgfVxyXG4gICAgY29uc3Qgd2h5ID0gY2F1c2U/LmNhdXNlPy5jb2RlIHx8IGNhdXNlPy5jYXVzZT8ubWVzc2FnZSB8fCBjYXVzZT8ubWVzc2FnZSB8fCBTdHJpbmcoZXJyb3IpXHJcbiAgICByZXR1cm4gYFx1OEZERVx1NEUwRFx1NEUwQSBRUSBcdTdGNTFcdTUxNzNcdUZGMDgke3doZXJlfVx1RkYwOVx1RkYxQSR7d2h5fWBcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NUMxRFx1OEJENVx1NEUwMFx1NkIyMVx1OEMwM1x1NzUyOFx1RkYxQVx1NEYxOFx1NTE0OCBIVFRQXHVGRjBDSFRUUCBcdTRFMERcdTkwMUFcdTRFMTQgV1MgXHU4RkRFXHU3NzQwXHU1QzMxXHU4RDcwIFdTXHUzMDAyXHJcbiAgICogQHBhcmFtIGFjdGlvbiBcdTYzQTVcdTUzRTNcdTU0MERcdTMwMDJcclxuICAgKiBAcGFyYW0gcGFyYW1zIFx1NTNDMlx1NjU3MFx1MzAwMlxyXG4gICAqIEBwYXJhbSB0aW1lb3V0TXMgXHU4RDg1XHU2NUY2XHU2QkVCXHU3OUQyXHUzMDAyXHJcbiAgICogQHJldHVybnMgZGF0YVx1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIGNhbGxPbmNlKGFjdGlvbjogc3RyaW5nLCBwYXJhbXM6IFJlY29yZDxzdHJpbmcsIHVua25vd24+LCB0aW1lb3V0TXM6IG51bWJlcik6IFByb21pc2U8dW5rbm93bj4ge1xyXG4gICAgY29uc3QgZW5kcG9pbnQgPSBvcHRpb25zLmVuZHBvaW50KClcclxuICAgIGlmICghZW5kcG9pbnQuaHR0cFVybCkgcmV0dXJuIGNhbGxXcyhhY3Rpb24sIHBhcmFtcywgdGltZW91dE1zKVxyXG4gICAgY29uc3QgY29udHJvbGxlciA9IG5ldyBBYm9ydENvbnRyb2xsZXIoKVxyXG4gICAgY29uc3QgYWJvcnRUaW1lciA9IHNldFRpbWVvdXQoKCkgPT4gY29udHJvbGxlci5hYm9ydCgpLCB0aW1lb3V0TXMpXHJcbiAgICB0cnkge1xyXG4gICAgICBjb25zdCBoZWFkZXJzOiBSZWNvcmQ8c3RyaW5nLCBzdHJpbmc+ID0geyAnY29udGVudC10eXBlJzogJ2FwcGxpY2F0aW9uL2pzb24nIH1cclxuICAgICAgaWYgKGVuZHBvaW50Lmh0dHBUb2tlbikgaGVhZGVycy5hdXRob3JpemF0aW9uID0gYEJlYXJlciAke2VuZHBvaW50Lmh0dHBUb2tlbn1gXHJcbiAgICAgIGNvbnN0IHJlc3BvbnNlID0gYXdhaXQgZmV0Y2goYCR7ZW5kcG9pbnQuaHR0cFVybC5yZXBsYWNlKC9cXC8rJC8sICcnKX0vJHthY3Rpb259YCwge1xyXG4gICAgICAgIG1ldGhvZDogJ1BPU1QnLFxyXG4gICAgICAgIGhlYWRlcnMsXHJcbiAgICAgICAgYm9keTogSlNPTi5zdHJpbmdpZnkocGFyYW1zKSxcclxuICAgICAgICBzaWduYWw6IGNvbnRyb2xsZXIuc2lnbmFsLFxyXG4gICAgICB9KVxyXG4gICAgICBjb25zdCBqc29uID0gKGF3YWl0IHJlc3BvbnNlLmpzb24oKS5jYXRjaCgoKSA9PiAoeyBzdGF0dXM6ICdmYWlsZWQnLCByZXRjb2RlOiByZXNwb25zZS5zdGF0dXMsIG1lc3NhZ2U6IGBIVFRQICR7cmVzcG9uc2Uuc3RhdHVzfWAgfSkpKSBhcyBPbmVCb3RBcGlSZXNwb25zZVxyXG4gICAgICBpZiAoaXNPayhqc29uKSkgcmV0dXJuIGpzb24uZGF0YVxyXG4gICAgICB0aHJvdyBuZXcgT25lQm90RXJyb3IoYWN0aW9uLCBqc29uKVxyXG4gICAgfSBjYXRjaCAoZXJyb3IpIHtcclxuICAgICAgaWYgKGVycm9yIGluc3RhbmNlb2YgT25lQm90RXJyb3IpIHRocm93IGVycm9yXHJcbiAgICAgIC8vIFx1OEQ4NVx1NjVGNlx1NTNFRlx1ODBGRFx1NjYyRlx1MzAwQ1x1NURGMlx1N0VDRlx1NTNEMVx1NTFGQVx1NTNCQlx1NEU4Nlx1NTNFQVx1NjYyRlx1NkNBMVx1N0I0OVx1NTIzMFx1NTZERVx1NjI2N1x1MzAwRFx1RkYwQ1x1OTFDRFx1OEJENVx1NEYxQVx1OTFDRFx1NTkwRFx1NTNEMVx1NkQ4OFx1NjA2RiBcdTIwMTRcdTIwMTQgXHU0RTBEXHU5MUNEXHU4QkQ1XHJcbiAgICAgIGlmIChlcnJvciBpbnN0YW5jZW9mIEVycm9yICYmIGVycm9yLm5hbWUgPT09ICdBYm9ydEVycm9yJykgdGhyb3cgbmV3IE9uZUJvdEVycm9yKGFjdGlvbiwgeyBtZXNzYWdlOiAnXHU4RDg1XHU2NUY2JyB9KVxyXG4gICAgICBpZiAod3MgJiYgd3MucmVhZHlTdGF0ZSA9PT0gMSkgcmV0dXJuIGNhbGxXcyhhY3Rpb24sIHBhcmFtcywgdGltZW91dE1zKVxyXG4gICAgICB0aHJvdyBuZXcgT25lQm90RXJyb3IoYWN0aW9uLCB7IG1lc3NhZ2U6IGRlc2NyaWJlTmV0RXJyb3IoZXJyb3IsIGVuZHBvaW50KSB9LCB7IHRyYW5zcG9ydDogdHJ1ZSB9KVxyXG4gICAgfSBmaW5hbGx5IHtcclxuICAgICAgY2xlYXJUaW1lb3V0KGFib3J0VGltZXIpXHJcbiAgICB9XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdThDMDNcdTRFMDBcdTRFMkEgT25lQm90IFx1NjNBNVx1NTNFM1x1RkYwQ1x1N0Y1MVx1N0VEQ1x1NUM0Mlx1NTkzMVx1OEQyNVx1NjVGNlx1NjMwOSByZXRyeURlbGF5cyBcdTkxQ0RcdThCRDVcdTMwMDJcclxuICAgKiBAcGFyYW0gYWN0aW9uIFx1NjNBNVx1NTNFM1x1NTQwRFx1RkYwQ1x1NEY4Qlx1NTk4MiBnZXRfbG9naW5faW5mb1x1MzAwMlxyXG4gICAqIEBwYXJhbSBwYXJhbXMgXHU1M0MyXHU2NTcwXHUzMDAyXHJcbiAgICogQHBhcmFtIGNhbGxPcHRpb25zIFx1OEQ4NVx1NjVGNiAvIFx1OTFDRFx1OEJENVx1NkIyMVx1NjU3MFx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjNBNVx1NTNFM1x1OEZENFx1NTZERVx1NzY4NCBkYXRhXHUzMDAyXHJcbiAgICovXHJcbiAgYXN5bmMgZnVuY3Rpb24gY2FsbDxUID0gdW5rbm93bj4oYWN0aW9uOiBzdHJpbmcsIHBhcmFtczogUmVjb3JkPHN0cmluZywgdW5rbm93bj4gPSB7fSwgY2FsbE9wdGlvbnM6IE9uZUJvdENhbGxPcHRpb25zID0ge30pOiBQcm9taXNlPFQ+IHtcclxuICAgIGNvbnN0IHRpbWVvdXRNcyA9IGNhbGxPcHRpb25zLnRpbWVvdXRNcyA/PyAzMDAwMFxyXG4gICAgY29uc3QgcmV0cmllcyA9IGNhbGxPcHRpb25zLnJldHJpZXMgPz8gcmV0cnlEZWxheXMubGVuZ3RoXHJcbiAgICBjb25zdCBjdXJyZW50ID0gb3B0aW9ucy5lbmRwb2ludCgpXHJcbiAgICAvLyBcdTUzOEJcdTY4MzlcdTZDQTFcdTkxNERcdTdGNTFcdTUxNzNcdUZGMUFcdTdBQ0JcdTUzNzNcdTU5MzFcdThEMjVcdUZGMENcdTUyMkJcdThCQTlcdThDMDNcdTc1MjhcdTY1QjlcdTc2N0RcdTdCNDlcdTkxQ0RcdThCRDVcclxuICAgIGlmICghY3VycmVudC5odHRwVXJsICYmICFjdXJyZW50LndzVXJsKSB7XHJcbiAgICAgIHRocm93IG5ldyBPbmVCb3RFcnJvcihhY3Rpb24sIHsgbWVzc2FnZTogJ1x1OEZEOFx1NkNBMVx1OTE0RFx1N0Y2RSBRUSBcdTdGNTFcdTUxNzNcdTU3MzBcdTU3NDAnIH0sIHsgdHJhbnNwb3J0OiB0cnVlIH0pXHJcbiAgICB9XHJcbiAgICBsZXQgbGFzdEVycm9yOiB1bmtub3duID0gbnVsbFxyXG4gICAgZm9yIChsZXQgYXR0ZW1wdCA9IDA7IGF0dGVtcHQgPD0gcmV0cmllczsgYXR0ZW1wdCArPSAxKSB7XHJcbiAgICAgIHRyeSB7XHJcbiAgICAgICAgcmV0dXJuIChhd2FpdCBjYWxsT25jZShhY3Rpb24sIHBhcmFtcywgdGltZW91dE1zKSkgYXMgVFxyXG4gICAgICB9IGNhdGNoIChlcnJvcikge1xyXG4gICAgICAgIGxhc3RFcnJvciA9IGVycm9yXHJcbiAgICAgICAgLy8gXHU0RTFBXHU1MkExXHU5NTE5XHU4QkVGXHVGRjA4XHU2Q0ExXHU2NzQzXHU5NjUwXHUzMDAxXHU1M0MyXHU2NTcwXHU0RTBEXHU1QkY5XHVGRjA5XHU5MUNEXHU4QkQ1XHU0RTVGXHU2Q0ExXHU3NTI4XHJcbiAgICAgICAgaWYgKCEoZXJyb3IgaW5zdGFuY2VvZiBPbmVCb3RFcnJvcikgfHwgIWVycm9yLnRyYW5zcG9ydCkgdGhyb3cgZXJyb3JcclxuICAgICAgICBpZiAoYXR0ZW1wdCA9PT0gcmV0cmllcykgYnJlYWtcclxuICAgICAgICBjb25zdCB3YWl0ID0gcmV0cnlEZWxheXNbYXR0ZW1wdF0gPz8gcmV0cnlEZWxheXNbcmV0cnlEZWxheXMubGVuZ3RoIC0gMV0gPz8gMzAwMFxyXG4gICAgICAgIG9wdGlvbnMubG9nLndhcm4oYCR7YWN0aW9ufVx1RkYxQVx1N0Y1MVx1NTE3M1x1NjY4Mlx1NjVGNlx1OEZERVx1NEUwRFx1NEUwQVx1RkYwQyR7d2FpdCAvIDEwMDB9cyBcdTU0MEVcdTkxQ0RcdThCRDVcdUZGMDgke2F0dGVtcHQgKyAxfS8ke3JldHJpZXN9XHVGRjA5YClcclxuICAgICAgICBhd2FpdCBzbGVlcCh3YWl0KVxyXG4gICAgICB9XHJcbiAgICB9XHJcbiAgICB0aHJvdyBsYXN0RXJyb3IgaW5zdGFuY2VvZiBFcnJvciA/IGxhc3RFcnJvciA6IG5ldyBPbmVCb3RFcnJvcihhY3Rpb24sIHsgbWVzc2FnZTogJ1x1NjcyQVx1NzdFNVx1OTUxOVx1OEJFRicgfSlcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NUI4OVx1NjM5Mlx1NEUwQlx1NEUwMFx1NkIyMVx1OTFDRFx1OEZERVx1RkYwOFx1NjMwN1x1NjU3MFx1OTAwMFx1OTA3Rlx1RkYwOVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIHNjaGVkdWxlKCk6IHZvaWQge1xyXG4gICAgaWYgKHRpbWVyKSBjbGVhclRpbWVvdXQodGltZXIpXHJcbiAgICBpZiAoc3RvcHBlZCkgcmV0dXJuXHJcbiAgICB0aW1lciA9IHNldFRpbWVvdXQoY29ubmVjdCwgYmFja29mZilcclxuICAgIGJhY2tvZmYgPSBNYXRoLm1pbihSRUNPTk5FQ1RfTUFYLCBiYWNrb2ZmICogMilcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NTNEMVx1OEQ3N1x1NEUwMFx1NkIyMSBXUyBcdThGREVcdTYzQTVcdTMwMDJcdTU5MzFcdThEMjVcdTYyMTZcdTY1QURcdTVGMDBcdTU0MEVcdTc1MzEgc2NoZWR1bGUoKSBcdTkxQ0RcdTY1QjBcdTY3NjVcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBjb25uZWN0KCk6IHZvaWQge1xyXG4gICAgaWYgKHN0b3BwZWQpIHJldHVyblxyXG4gICAgY29uc3QgZW5kcG9pbnQgPSBvcHRpb25zLmVuZHBvaW50KClcclxuICAgIGlmICghZW5kcG9pbnQud3NVcmwpIHtcclxuICAgICAgc2V0U3RhdGUoJ3VuY29uZmlndXJlZCcsICdcdTZDQTFcdTY3MDkgV1MgXHU1NzMwXHU1NzQwJylcclxuICAgICAgc2NoZWR1bGUoKVxyXG4gICAgICByZXR1cm5cclxuICAgIH1cclxuICAgIGNvbnN0IEN0b3IgPSAoZ2xvYmFsVGhpcyBhcyB7IFdlYlNvY2tldD86IFdzQ29uc3RydWN0b3IgfSkuV2ViU29ja2V0XHJcbiAgICBpZiAoIUN0b3IpIHtcclxuICAgICAgc2V0U3RhdGUoJ2Rpc2Nvbm5lY3RlZCcsICdcdTVGNTNcdTUyNEQgTm9kZSBcdTZDQTFcdTY3MDkgV2ViU29ja2V0XHVGRjA4XHU5NzAwXHU4OTgxIE5vZGUgMjIrXHVGRjA5JylcclxuICAgICAgcmV0dXJuXHJcbiAgICB9XHJcbiAgICBzZXRTdGF0ZSgnY29ubmVjdGluZycpXHJcbiAgICBsZXQgdXJsID0gZW5kcG9pbnQud3NVcmxcclxuICAgIGlmIChlbmRwb2ludC53c1Rva2VuKSB1cmwgKz0gYCR7dXJsLmluY2x1ZGVzKCc/JykgPyAnJicgOiAnPyd9YWNjZXNzX3Rva2VuPSR7ZW5jb2RlVVJJQ29tcG9uZW50KGVuZHBvaW50LndzVG9rZW4pfWBcclxuICAgIGxldCBzb2NrZXQ6IFdzU29ja2V0XHJcbiAgICB0cnkge1xyXG4gICAgICBzb2NrZXQgPSBuZXcgQ3Rvcih1cmwpXHJcbiAgICB9IGNhdGNoIChlcnJvcikge1xyXG4gICAgICBvcHRpb25zLmxvZy53YXJuKCdXUyBcdThGREVcdTYzQTVcdTU5MzFcdThEMjVcdUZGMUEnLCAoZXJyb3IgYXMgRXJyb3IpLm1lc3NhZ2UpXHJcbiAgICAgIHNjaGVkdWxlKClcclxuICAgICAgcmV0dXJuXHJcbiAgICB9XHJcbiAgICB3cyA9IHNvY2tldFxyXG4gICAgc29ja2V0Lm9ub3BlbiA9ICgpOiB2b2lkID0+IHtcclxuICAgICAgYmFja29mZiA9IFJFQ09OTkVDVF9NSU5cclxuICAgICAgc2V0U3RhdGUoJ2Nvbm5lY3RlZCcpXHJcbiAgICAgIG9wdGlvbnMubG9nLmluZm8oJ1x1NURGMlx1OEZERVx1NEUwQSBRUSBcdTdGNTFcdTUxNzNcdUZGMDhXU1x1RkYwOScpXHJcbiAgICB9XHJcbiAgICBzb2NrZXQub25tZXNzYWdlID0gKGV2ZW50KTogdm9pZCA9PiB7XHJcbiAgICAgIGxldCBwYXlsb2FkOiB1bmtub3duXHJcbiAgICAgIHRyeSB7XHJcbiAgICAgICAgcGF5bG9hZCA9IEpTT04ucGFyc2UoZGVjb2RlV3NEYXRhKGV2ZW50LmRhdGEpKVxyXG4gICAgICAgIC8vIG9wdGlvbnMubG9nLmluZm8oJ1tvbm1lc3NhZ2VdJywgcGF5bG9hZClcclxuICAgICAgfSBjYXRjaCB7XHJcbiAgICAgICAgcmV0dXJuXHJcbiAgICAgIH1cclxuICAgICAgY29uc3QganNvbiA9IChwYXlsb2FkICYmIHR5cGVvZiBwYXlsb2FkID09PSAnb2JqZWN0JyA/IHBheWxvYWQgOiB7fSkgYXMgT25lQm90QXBpUmVzcG9uc2UgJiB7IGVjaG8/OiBzdHJpbmc7IHBvc3RfdHlwZT86IHN0cmluZyB9XHJcbiAgICAgIGlmIChqc29uLmVjaG8gJiYgcGVuZGluZy5oYXMoanNvbi5lY2hvKSkge1xyXG4gICAgICAgIGNvbnN0IHRhc2sgPSBwZW5kaW5nLmdldChqc29uLmVjaG8pXHJcbiAgICAgICAgaWYgKCF0YXNrKSByZXR1cm5cclxuICAgICAgICBwZW5kaW5nLmRlbGV0ZShqc29uLmVjaG8pXHJcbiAgICAgICAgY2xlYXJUaW1lb3V0KHRhc2sudGltZXIpXHJcbiAgICAgICAgaWYgKGpzb24uc3RhdHVzID09PSAnb2snIHx8IGpzb24ucmV0Y29kZSA9PT0gMCkgdGFzay5yZXNvbHZlKGpzb24uZGF0YSlcclxuICAgICAgICBlbHNlIHRhc2sucmVqZWN0KG5ldyBPbmVCb3RFcnJvcignd3MnLCBqc29uKSlcclxuICAgICAgICByZXR1cm5cclxuICAgICAgfVxyXG4gICAgICBpZiAoanNvbi5wb3N0X3R5cGUpIHtcclxuICAgICAgICB0cnkge1xyXG4gICAgICAgICAgb3B0aW9ucy5vbkV2ZW50Py4oanNvbiBhcyBPbmVCb3RFdmVudClcclxuICAgICAgICB9IGNhdGNoIChlcnJvcikge1xyXG4gICAgICAgICAgb3B0aW9ucy5sb2cud2FybignXHU1OTA0XHU3NDA2XHU0RThCXHU0RUY2XHU1MUZBXHU5NTE5XHVGRjFBJywgKGVycm9yIGFzIEVycm9yKS5tZXNzYWdlKVxyXG4gICAgICAgIH1cclxuICAgICAgfVxyXG4gICAgfVxyXG4gICAgc29ja2V0Lm9uY2xvc2UgPSAoZXZlbnQpOiB2b2lkID0+IHtcclxuICAgICAgaWYgKHdzID09PSBzb2NrZXQpIHdzID0gbnVsbFxyXG4gICAgICBmb3IgKGNvbnN0IFtlY2hvLCB0YXNrXSBvZiBwZW5kaW5nKSB7XHJcbiAgICAgICAgY2xlYXJUaW1lb3V0KHRhc2sudGltZXIpXHJcbiAgICAgICAgdGFzay5yZWplY3QobmV3IE9uZUJvdEVycm9yKCd3cycsIHsgbWVzc2FnZTogJ1x1OEZERVx1NjNBNVx1NjVBRFx1NUYwMCcgfSkpXHJcbiAgICAgICAgcGVuZGluZy5kZWxldGUoZWNobylcclxuICAgICAgfVxyXG4gICAgICBpZiAoIXN0b3BwZWQpIHtcclxuICAgICAgICBzZXRTdGF0ZSgnZGlzY29ubmVjdGVkJywgYGNvZGUgJHtldmVudD8uY29kZSA/PyAnJ31gKVxyXG4gICAgICAgIHNjaGVkdWxlKClcclxuICAgICAgfVxyXG4gICAgfVxyXG4gICAgc29ja2V0Lm9uZXJyb3IgPSAoKTogdm9pZCA9PiB7XHJcbiAgICAgIC8vIFx1OTUxOVx1OEJFRlx1N0VDNlx1ODI4Mlx1NzUzMSBvbmNsb3NlIFx1N0VERlx1NEUwMFx1NTkwNFx1NzQwNlx1RkYwQ1x1OEZEOVx1OTFDQ1x1NEZERFx1NjMwMVx1NUI4OVx1OTc1OVxyXG4gICAgfVxyXG4gIH1cclxuXHJcbiAgcmV0dXJuIHtcclxuICAgIGNhbGwsXHJcbiAgICBzdGFydCgpOiB2b2lkIHtcclxuICAgICAgaWYgKCFzdG9wcGVkKSByZXR1cm5cclxuICAgICAgc3RvcHBlZCA9IGZhbHNlXHJcbiAgICAgIGJhY2tvZmYgPSBSRUNPTk5FQ1RfTUlOXHJcbiAgICAgIGNvbm5lY3QoKVxyXG4gICAgfSxcclxuICAgIHN0b3AoKTogdm9pZCB7XHJcbiAgICAgIHN0b3BwZWQgPSB0cnVlXHJcbiAgICAgIGlmICh0aW1lcikgY2xlYXJUaW1lb3V0KHRpbWVyKVxyXG4gICAgICB0aW1lciA9IG51bGxcclxuICAgICAgc2V0U3RhdGUoJ3N0b3BwZWQnKVxyXG4gICAgICB0cnkge1xyXG4gICAgICAgIHdzPy5jbG9zZSgpXHJcbiAgICAgIH0gY2F0Y2gge1xyXG4gICAgICAgIC8vIFx1NTE3M1x1NEUwRFx1NEUwQVx1NUMzMVx1N0I5N1x1NEU4Nlx1RkYwQ1x1NEUwQlx1NkIyMSBzdGFydCBcdTRGMUFcdTY1QjBcdTVFRkFcclxuICAgICAgfVxyXG4gICAgICB3cyA9IG51bGxcclxuICAgIH0sXHJcbiAgICByZXN0YXJ0KCk6IHZvaWQge1xyXG4gICAgICB0aGlzLnN0b3AoKVxyXG4gICAgICB0aGlzLnN0YXJ0KClcclxuICAgIH0sXHJcbiAgICBnZXQgc3RhdGUoKTogT25lQm90U3RhdGUge1xyXG4gICAgICByZXR1cm4gc3RhdGVcclxuICAgIH0sXHJcbiAgfVxyXG59XHJcbiIsICIvLyBMdW1hIFx1MDBCNyBPbmVCb3QgXHU0RThCXHU0RUY2IC8gXHU2RDg4XHU2MDZGXHU2QkI1XHU3Njg0XHU4OUUzXHU2NzkwXHVGRjA4XHU3RUFGXHU1MUZEXHU2NTcwXHVGRjBDXHU0RTBEXHU0RjlEXHU4RDU2XHU0RUZCXHU0RjU1XHU1OTE2XHU5MEU4XHU2QTIxXHU1NzU3XHVGRjA5XHJcbi8vXHJcbi8vIFx1OEZEOVx1NEUwMFx1NUM0Mlx1NTNFQVx1NTA1QVx1MzAwQ1x1NjI4QVx1NTM0Rlx1OEJBRVx1NjU3MFx1NjM2RVx1NTNEOFx1NjIxMFx1NEUwMFx1NEUyQVx1ODBGRFx1OEJGQlx1NzY4NFx1N0VEM1x1Njc4NFx1MzAwRFx1RkYwQ1x1NEUwRFx1NTA1QVx1NEUxQVx1NTJBMVx1NTIyNFx1NjVBRFx1RkYwOFx1NzY3RFx1NTQwRFx1NTM1NVx1MzAwMVx1NTZERVx1NEUwRFx1NTZERVx1OTBGRFx1NTcyOCBjaGF0LyBcdTVDNDJcdUZGMDlcdTMwMDJcclxuXHJcbmltcG9ydCB0eXBlIHsgT25lQm90RXZlbnQsIE9uZUJvdE1lc3NhZ2UsIE9uZUJvdFNlZ21lbnQgfSBmcm9tICcuL3R5cGVzLmpzJ1xyXG5cclxuLyoqXHJcbiAqIFx1NjI4QVx1NkQ4OFx1NjA2Rlx1NjcyQ1x1NEY1M1x1N0VERlx1NEUwMFx1NjIxMFx1NkQ4OFx1NjA2Rlx1NkJCNVx1NjU3MFx1N0VDNFx1MzAwMlx1NUI1N1x1N0IyNlx1NEUzMlx1NUY2Mlx1NjAwMVx1RkYwOENRIFx1NzgwMVx1RkYwOVx1NUY1M1x1NEY1Q1x1NEUwMFx1NkJCNSB0ZXh0XHVGRjBDXHU0RTBEXHU4OUUzXHU2NzkwIENRIFx1NzgwMVx1MzAwMlxyXG4gKiBAcGFyYW0gbWVzc2FnZSBcdTRFOEJcdTRFRjZcdTkxQ0NcdTc2ODQgbWVzc2FnZSBcdTVCNTdcdTZCQjVcdTMwMDJcclxuICogQHJldHVybnMgXHU2RDg4XHU2MDZGXHU2QkI1XHU2NTcwXHU3RUM0XHVGRjFCXHU2Q0ExXHU2NzA5XHU2RDg4XHU2MDZGXHU2NUY2XHU2NjJGXHU3QTdBXHU2NTcwXHU3RUM0XHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gc2VnbWVudHNPZihtZXNzYWdlOiBPbmVCb3RNZXNzYWdlIHwgdW5kZWZpbmVkKTogT25lQm90U2VnbWVudFtdIHtcclxuICBpZiAoQXJyYXkuaXNBcnJheShtZXNzYWdlKSkgcmV0dXJuIG1lc3NhZ2VcclxuICBpZiAodHlwZW9mIG1lc3NhZ2UgPT09ICdzdHJpbmcnICYmIG1lc3NhZ2UpIHJldHVybiBbeyB0eXBlOiAndGV4dCcsIGRhdGE6IHsgdGV4dDogbWVzc2FnZSB9IH1dXHJcbiAgcmV0dXJuIFtdXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTUzRDZcdTRFMDBcdTRFMkFcdTZEODhcdTYwNkZcdTZCQjVcdTkxQ0NcdTc2ODRcdTVCNTdcdTdCMjZcdTRFMzJcdTVCNTdcdTZCQjVcdTMwMDJcclxuICogQHBhcmFtIHNlZ21lbnQgXHU2RDg4XHU2MDZGXHU2QkI1XHUzMDAyXHJcbiAqIEBwYXJhbSBrZXkgZGF0YSBcdTkxQ0NcdTc2ODRcdTk1MkVcdTU0MERcdTMwMDJcclxuICogQHJldHVybnMgXHU1QjU3XHU3QjI2XHU0RTMyXHU1MDNDXHVGRjFCXHU0RTBEXHU2NjJGXHU1QjU3XHU3QjI2XHU0RTMyXHU2NUY2XHU3RUQ5XHU3QTdBXHU0RTMyXHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiBkYXRhU3RyaW5nKHNlZ21lbnQ6IE9uZUJvdFNlZ21lbnQsIGtleTogc3RyaW5nKTogc3RyaW5nIHtcclxuICBjb25zdCB2YWx1ZSA9IHNlZ21lbnQuZGF0YT8uW2tleV1cclxuICByZXR1cm4gdHlwZW9mIHZhbHVlID09PSAnc3RyaW5nJyA/IHZhbHVlIDogdHlwZW9mIHZhbHVlID09PSAnbnVtYmVyJyA/IFN0cmluZyh2YWx1ZSkgOiAnJ1xyXG59XHJcblxyXG4vKipcclxuICogXHU2MjhBXHU2RDg4XHU2MDZGXHU2QkI1XHU2MkZDXHU2MjEwXHU3RUFGXHU2NTg3XHU2NzJDXHVGRjFBdGV4dCBcdTZCQjVcdTUzOUZcdTY4MzdcdTYyRkNcdUZGMENcdTUxNzZcdTVCODNcdTZCQjVcdTc1MjggW1x1NTZGRVx1NzI0N10gLyBbYXQ6MTIzXSBcdTRFNEJcdTdDN0JcdTc2ODRcdTUzNjBcdTRGNERcdTdCMjZcdUZGMENcclxuICogXHU4RkQ5XHU2ODM3XHU2NUU1XHU1RkQ3XHU1NDhDXHU1NDBFXHU3RUVEXHU3Njg0XHU0RTBBXHU0RTBCXHU2NTg3XHU2MkZDXHU4OEM1XHU5MEZEXHU0RTBEXHU0RjFBXHU0RTIyXHU3RUQzXHU2Nzg0XHU0RkUxXHU2MDZGXHUzMDAyXHJcbiAqIEBwYXJhbSBtZXNzYWdlIFx1NEU4Qlx1NEVGNlx1OTFDQ1x1NzY4NCBtZXNzYWdlIFx1NUI1N1x1NkJCNVx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTUzRUZcdTc2RjRcdTYzQTVcdTVDNTVcdTc5M0FcdTc2ODRcdTRFMDBcdTg4NENcdTY1ODdcdTY3MkNcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBwbGFpblRleHQobWVzc2FnZTogT25lQm90TWVzc2FnZSB8IHVuZGVmaW5lZCk6IHN0cmluZyB7XHJcbiAgcmV0dXJuIHNlZ21lbnRzT2YobWVzc2FnZSlcclxuICAgIC5tYXAoKHNlZ21lbnQpID0+IHtcclxuICAgICAgaWYgKHNlZ21lbnQudHlwZSA9PT0gJ3RleHQnKSByZXR1cm4gZGF0YVN0cmluZyhzZWdtZW50LCAndGV4dCcpXHJcbiAgICAgIGlmIChzZWdtZW50LnR5cGUgPT09ICdhdCcpIHJldHVybiBgW2F0OiR7ZGF0YVN0cmluZyhzZWdtZW50LCAncXEnKX1dYFxyXG4gICAgICBpZiAoc2VnbWVudC50eXBlID09PSAncmVwbHknKSByZXR1cm4gYFtyZXBseToke2RhdGFTdHJpbmcoc2VnbWVudCwgJ2lkJyl9XWBcclxuICAgICAgcmV0dXJuIGBbJHtzZWdtZW50LnR5cGV9XWBcclxuICAgIH0pXHJcbiAgICAuam9pbignJylcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NjUzNlx1OTZDNlx1NkQ4OFx1NjA2Rlx1OTFDQyBAIFx1NTIzMFx1NzY4NCBRUSBcdTUzRjdcdUZGMDhcdTRFMERcdTU0MkIgQFx1NTE2OFx1NEY1M1x1NjIxMFx1NTQ1OFx1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gbWVzc2FnZSBcdTRFOEJcdTRFRjZcdTkxQ0NcdTc2ODQgbWVzc2FnZSBcdTVCNTdcdTZCQjVcdTMwMDJcclxuICogQHJldHVybnMgUVEgXHU1M0Y3XHU1QjU3XHU3QjI2XHU0RTMyXHU2NTcwXHU3RUM0XHVGRjBDXHU2MzA5XHU1MUZBXHU3M0IwXHU5ODdBXHU1RThGXHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gYXRUYXJnZXRzKG1lc3NhZ2U6IE9uZUJvdE1lc3NhZ2UgfCB1bmRlZmluZWQpOiBzdHJpbmdbXSB7XHJcbiAgY29uc3Qgb3V0OiBzdHJpbmdbXSA9IFtdXHJcbiAgZm9yIChjb25zdCBzZWdtZW50IG9mIHNlZ21lbnRzT2YobWVzc2FnZSkpIHtcclxuICAgIGlmIChzZWdtZW50LnR5cGUgIT09ICdhdCcpIGNvbnRpbnVlXHJcbiAgICBjb25zdCBxcSA9IGRhdGFTdHJpbmcoc2VnbWVudCwgJ3FxJylcclxuICAgIGlmIChxcSAmJiBxcSAhPT0gJ2FsbCcpIG91dC5wdXNoKHFxKVxyXG4gIH1cclxuICByZXR1cm4gb3V0XHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTUzRDZcdTZEODhcdTYwNkZcdTVGMTVcdTc1MjhcdTc2ODRcdTkwQTNcdTY3NjFcdTZEODhcdTYwNkYgaWRcdUZGMDhcdTVGMTVcdTc1MjhcdTU2REVcdTU5MERcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIG1lc3NhZ2UgXHU0RThCXHU0RUY2XHU5MUNDXHU3Njg0IG1lc3NhZ2UgXHU1QjU3XHU2QkI1XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NkQ4OFx1NjA2RiBpZCBcdTVCNTdcdTdCMjZcdTRFMzJcdUZGMUJcdTZDQTFcdTY3MDlcdTVGMTVcdTc1MjhcdTY1RjZcdTY2MkZcdTdBN0FcdTRFMzJcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiByZXBseUlkT2YobWVzc2FnZTogT25lQm90TWVzc2FnZSB8IHVuZGVmaW5lZCk6IHN0cmluZyB7XHJcbiAgZm9yIChjb25zdCBzZWdtZW50IG9mIHNlZ21lbnRzT2YobWVzc2FnZSkpIHtcclxuICAgIGlmIChzZWdtZW50LnR5cGUgPT09ICdyZXBseScpIHJldHVybiBkYXRhU3RyaW5nKHNlZ21lbnQsICdpZCcpXHJcbiAgfVxyXG4gIHJldHVybiAnJ1xyXG59XHJcblxyXG4vKipcclxuICogXHU1MjI0XHU2NUFEXHU0RThCXHU0RUY2XHU1QzVFXHU0RThFXHU1NEVBXHU3OUNEXHU0RjFBXHU4QkREXHVGRjBDXHU1RTc2XHU3RUQ5XHU1MUZBXHU0RjFBXHU4QkREXHU5NTJFXHUzMDAyXHJcbiAqIFx1NEYxQVx1OEJERFx1OTUyRVx1NjYyRlx1MzAwQ1x1NEUwMFx1NEUyQSBRUSBcdTRGMUFcdThCRERcdTVCRjlcdTVFOTRcdTRFMDBcdTRFMkEgRFNIIFx1NEYxQVx1OEJERFx1MzAwRFx1NzY4NFx1N0QyMlx1NUYxNVx1RkYwQ1x1NEUwQlx1NEUwMFx1NkI2NVx1NTA1QVx1ODA0QVx1NTkyOVx1NjVGNlx1NzZGNFx1NjNBNVx1NzUyOFx1MzAwMlxyXG4gKiBAcGFyYW0gZXZlbnQgXHU1MzlGXHU1OUNCXHU0RThCXHU0RUY2XHUzMDAyXHJcbiAqIEByZXR1cm5zIGNoYXQgXHU3QzdCXHU1NzhCXHUzMDAxY2hhdElkIFx1NTQ4Q1x1OTUyRVx1RkYxQlx1NEUwRFx1NjYyRlx1NkQ4OFx1NjA2Rlx1NEU4Qlx1NEVGNlx1NjVGNiBjaGF0IFx1NEUzQSBvdGhlclx1MzAwMVx1OTUyRVx1NEUzQVx1N0E3QVx1NEUzMlx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIGNoYXRPZihldmVudDogT25lQm90RXZlbnQpOiB7IGNoYXQ6ICdwcml2YXRlJyB8ICdncm91cCcgfCAnb3RoZXInOyBjaGF0SWQ6IHN0cmluZzsga2V5OiBzdHJpbmcgfSB7XHJcbiAgaWYgKGV2ZW50LnBvc3RfdHlwZSAhPT0gJ21lc3NhZ2UnICYmIGV2ZW50LnBvc3RfdHlwZSAhPT0gJ21lc3NhZ2Vfc2VudCcpIHJldHVybiB7IGNoYXQ6ICdvdGhlcicsIGNoYXRJZDogJycsIGtleTogJycgfVxyXG4gIGlmIChldmVudC5tZXNzYWdlX3R5cGUgPT09ICdncm91cCcgJiYgZXZlbnQuZ3JvdXBfaWQgIT09IHVuZGVmaW5lZCkge1xyXG4gICAgY29uc3QgY2hhdElkID0gU3RyaW5nKGV2ZW50Lmdyb3VwX2lkKVxyXG4gICAgcmV0dXJuIHsgY2hhdDogJ2dyb3VwJywgY2hhdElkLCBrZXk6IGBncm91cDoke2NoYXRJZH1gIH1cclxuICB9XHJcbiAgaWYgKGV2ZW50Lm1lc3NhZ2VfdHlwZSA9PT0gJ3ByaXZhdGUnICYmIGV2ZW50LnVzZXJfaWQgIT09IHVuZGVmaW5lZCkge1xyXG4gICAgY29uc3QgY2hhdElkID0gU3RyaW5nKGV2ZW50LnVzZXJfaWQpXHJcbiAgICByZXR1cm4geyBjaGF0OiAncHJpdmF0ZScsIGNoYXRJZCwga2V5OiBgcHJpdmF0ZToke2NoYXRJZH1gIH1cclxuICB9XHJcbiAgcmV0dXJuIHsgY2hhdDogJ290aGVyJywgY2hhdElkOiAnJywga2V5OiAnJyB9XHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTdFRDlcdTY1RTVcdTVGRDdcdTc1MjhcdTc2ODRcdTRFMDBcdTUzRTVcdThCRERcdTY0NThcdTg5ODFcdUZGMUFcdTdDN0JcdTU3OEIgKyBcdThDMDFcdTUzRDFcdTc2ODQgKyBcdThCRjRcdTRFODZcdTRFQzBcdTRFNDhcdUZGMDhcdTYyMkFcdTY1QURcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIGV2ZW50IFx1NTM5Rlx1NTlDQlx1NEU4Qlx1NEVGNlx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTRFMDBcdTg4NENcdTYzQ0ZcdThGRjBcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBkZXNjcmliZUV2ZW50KGV2ZW50OiBPbmVCb3RFdmVudCk6IHN0cmluZyB7XHJcbiAgY29uc3QgcG9zdCA9IGV2ZW50LnBvc3RfdHlwZSB8fCAnPydcclxuICBpZiAocG9zdCAhPT0gJ21lc3NhZ2UnICYmIHBvc3QgIT09ICdtZXNzYWdlX3NlbnQnKSB7XHJcbiAgICBjb25zdCBleHRyYSA9IGV2ZW50Lm5vdGljZV90eXBlIHx8IGV2ZW50LnJlcXVlc3RfdHlwZSB8fCBldmVudC5tZXRhX2V2ZW50X3R5cGUgfHwgJydcclxuICAgIHJldHVybiBgJHtwb3N0fSR7ZXh0cmEgPyAnLycgKyBTdHJpbmcoZXh0cmEpIDogJyd9YFxyXG4gIH1cclxuICBjb25zdCB7IGNoYXQsIGNoYXRJZCB9ID0gY2hhdE9mKGV2ZW50KVxyXG4gIGNvbnN0IHdobyA9IFN0cmluZyhldmVudC51c2VyX2lkID8/ICc/JylcclxuICBjb25zdCBuYW1lID0gZXZlbnQuc2VuZGVyPy5jYXJkIHx8IGV2ZW50LnNlbmRlcj8ubmlja25hbWUgfHwgJydcclxuICBjb25zdCB0ZXh0ID0gcGxhaW5UZXh0KGV2ZW50Lm1lc3NhZ2UpXHJcbiAgY29uc3Qgc2hvcnQgPSB0ZXh0Lmxlbmd0aCA+IDYwID8gYCR7dGV4dC5zbGljZSgwLCA2MCl9XHUyMDI2YCA6IHRleHRcclxuICByZXR1cm4gYCR7cG9zdH0vJHtjaGF0fSAke2NoYXRJZH0gXHUyMTkwICR7d2hvfSR7bmFtZSA/IGAoJHtuYW1lfSlgIDogJyd9OiAke3Nob3J0fWBcclxufVxyXG4iLCAiLy8gTHVtYSBcdTAwQjcgU25vd0x1bWEgXHU2OEMwXHU2RDRCXHVGRjFBXHU0RTNCXHU0RUJBXHU4MUVBXHU1REYxXHU4OUUzXHU1MzhCXHU1OTdEXHU3Njg0XHU5MEEzXHU0RUZEXHU1NzI4XHU0RTBEXHU1NzI4XHUzMDAxXHU1QjgzXHU3Njg0IE9uZUJvdCBcdTdBRUZcdTUzRTNcdTU0OEMgdG9rZW4gXHU2NjJGXHU1OTFBXHU1QzExXHUzMDAxXHU3RjUxXHU1MTczXHU2RDNCXHU2Q0ExXHU2RDNCXHUzMDAyXHJcbi8vXHJcbi8vIFx1NTNFQVx1MzAwQ1x1NzcwQlx1MzAwRFx1NEUwRFx1MzAwQ1x1N0JBMVx1MzAwRFx1RkYxQVx1NEUwRFx1NEUwQlx1OEY3RFx1MzAwMVx1NEUwRFx1ODlFM1x1NTM4Qlx1MzAwMVx1NEUwRFx1NTQyRlx1NTJBOFx1MzAwMVx1NEUwRFx1NjZGRlx1NEUzQlx1NEVCQVx1NTQwQ1x1NjEwRlx1NTM0Rlx1OEJBRVx1RkYwOEVVTEEgNS40IFx1NzY4NFx1OEZCOVx1NzU0Q1x1RkYwOVx1MzAwMlxyXG4vLyBcdTU0MkZcdTUwNUNcdTMwMDFcdTZDRThcdTUxNjVcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTY1M0VcdTU3MjggbWFuYWdlci50c1x1RkYwOFx1NEUwQlx1NEUwMFx1OTYzNlx1NkJCNVx1RkYwOVx1RkYwQ1x1OEZEOVx1OTFDQ1x1NTNFQVx1NjNEMFx1NEY5Qlx1NjcwMFx1NUMwRlx1OEZERVx1NjNBNVx1OTVFRFx1NzNBRlx1ODk4MVx1NzUyOFx1NzY4NFx1OEJGQlx1ODBGRFx1NTI5Qlx1MzAwMlxyXG5cclxuaW1wb3J0IG5ldCBmcm9tICdub2RlOm5ldCdcclxuaW1wb3J0IHsgZXhpc3RzU3luYywgcmVhZEZpbGVTeW5jIH0gZnJvbSAnbm9kZTpmcydcclxuaW1wb3J0IHsgam9pbiB9IGZyb20gJ25vZGU6cGF0aCdcclxuXHJcbmltcG9ydCB7IHJlZ2lzdGVyU2VjcmV0IH0gZnJvbSAnLi4vLi4vY29yZS9yZWRhY3QuanMnXHJcbmltcG9ydCB0eXBlIHsgT25lQm90RW5kcG9pbnQgfSBmcm9tICcuLi90eXBlcy5qcydcclxuXHJcbi8qKiBTbm93THVtYSBcdTc2ODRcdTRFMEJcdThGN0RcdTU3MzBcdTU3NDBcdUZGMUFcdTk3NjJcdTY3N0ZcdTRFMEFcdTdFRDlcdTRFM0JcdTRFQkFcdTYzMDdcdThERUZcdTc1MjhcdTMwMDIgKi9cclxuZXhwb3J0IGNvbnN0IERPV05MT0FEX1BBR0UgPSAnaHR0cHM6Ly9naXRodWIuY29tL1Nub3dMdW1hL1Nub3dMdW1hL3JlbGVhc2VzL2xhdGVzdCdcclxuXHJcbi8qKiBcdTVCODlcdTg4QzVcdTY4QzBcdTZENEJcdTdFRDNcdTY3OUNcdUZGMUFcdTVCNTdcdTZCQjVcdTYwNTJcdTVCOUFcdTVCNThcdTU3MjhcdUZGMENcdTg4QzVcdTZDQTFcdTg4QzVcdTc3MEIgaW5zdGFsbGVkXHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgSW5zdGFsbEluZm8ge1xyXG4gIC8qKiBcdTc2RUVcdTVGNTVcdTkxQ0NcdTY3MDlcdTZDQTFcdTY3MDkgaW5kZXgubWpzXHUzMDAyICovXHJcbiAgaW5zdGFsbGVkOiBib29sZWFuXHJcbiAgLyoqIFx1NkNBMVx1ODhDNSAvIFx1ODhDNVx1NUY5N1x1NEUwRFx1NUJGOVx1NzY4NFx1NTM5Rlx1NTZFMFx1RkYxQlx1ODhDNVx1NTk3RFx1NEU4Nlx1NjYyRlx1N0E3QVx1NEUzMlx1MzAwMiAqL1xyXG4gIHJlYXNvbjogc3RyaW5nXHJcbiAgLyoqIFx1ODlDNFx1ODMwM1x1NTMxNlx1NTQwRVx1NzY4NFx1NzZFRVx1NUY1NVx1OERFRlx1NUY4NFx1MzAwMiAqL1xyXG4gIGRpcjogc3RyaW5nXHJcbiAgLyoqIFx1NTE2NVx1NTNFM1x1NjU4N1x1NEVGNlx1N0VERFx1NUJGOVx1OERFRlx1NUY4NFx1MzAwMiAqL1xyXG4gIGVudHJ5OiBzdHJpbmdcclxuICAvKiogXHU4MUVBXHU1RTI2XHU3Njg0IG5vZGUuZXhlXHVGRjFCXHU3QTdBID0gXHU3NTI4XHU1QkJGXHU0RTNCXHU4RkRCXHU3QTBCXHU3Njg0IE5vZGUgXHU1NDJGXHU1MkE4XHUzMDAyICovXHJcbiAgbm9kZUV4ZTogc3RyaW5nXHJcbiAgLyoqIFx1NzI0OFx1NjcyQ1x1NTNGN1x1RkYwQ1x1OEJGQlx1NEUwRFx1NTIzMFx1NUMzMVx1NjYyRiAnPydcdTMwMDIgKi9cclxuICB2ZXJzaW9uOiBzdHJpbmdcclxufVxyXG5cclxuLyoqIFx1NEVDRSBTbm93THVtYSBcdTkxNERcdTdGNkVcdTkxQ0NcdThCRkJcdTUxRkFcdTY3NjVcdTc2ODRcdTdGNTFcdTUxNzNcdTU3MzBcdTU3NDBcdUZGMDhcdTVFMjYgZm91bmQgXHU4ODY4XHU3OTNBXHU4MUYzXHU1QzExXHU4QkZCXHU1MjMwXHU0RTAwXHU0RTJBXHVGRjA5XHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgRGV0ZWN0ZWRFbmRwb2ludCBleHRlbmRzIE9uZUJvdEVuZHBvaW50IHtcclxuICBmb3VuZDogYm9vbGVhblxyXG59XHJcblxyXG4vKipcclxuICogXHU4QkZCIEpTT04gXHU2NTg3XHU0RUY2XHVGRjBDXHU1NzRGXHU2Mzg5XHU1QzMxXHU4RkQ0XHU1NkRFIG51bGxcdUZGMDhTbm93THVtYSBcdTc2ODRcdTkxNERcdTdGNkVcdTUzRUZcdTgwRkRcdTg4QUJcdTRFQkFcdTYyNEJcdTY1MzlcdThGQzdcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIGZpbGUgXHU2NTg3XHU0RUY2XHU4REVGXHU1Rjg0XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1ODlFM1x1Njc5MFx1N0VEM1x1Njc5Q1x1NjIxNiBudWxsXHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiByZWFkSnNvblNhZmUoZmlsZTogc3RyaW5nKTogdW5rbm93biB7XHJcbiAgdHJ5IHtcclxuICAgIGxldCB0ZXh0ID0gcmVhZEZpbGVTeW5jKGZpbGUsICd1dGY4JylcclxuICAgIGlmICh0ZXh0LmNoYXJDb2RlQXQoMCkgPT09IDB4ZmVmZikgdGV4dCA9IHRleHQuc2xpY2UoMSlcclxuICAgIHJldHVybiBKU09OLnBhcnNlKHRleHQpXHJcbiAgfSBjYXRjaCB7XHJcbiAgICByZXR1cm4gbnVsbFxyXG4gIH1cclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NTNENlx1NUJGOVx1OEM2MVx1NEUwQVx1NzY4NFx1NjdEMFx1NEUyQVx1NUI1MFx1NUJGOVx1OEM2MVx1RkYwOFx1NEUwRFx1NjYyRlx1NUJGOVx1OEM2MVx1NUMzMVx1N0VEOVx1N0E3QVx1NUJGOVx1OEM2MVx1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gdmFsdWUgXHU2NzJBXHU3N0U1XHU1MDNDXHUzMDAyXHJcbiAqIEBwYXJhbSBrZXkgXHU5NTJFXHU1NDBEXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NUI1MFx1NUJGOVx1OEM2MVx1RkYwQ1x1NEZERFx1OEJDMVx1NTNFRlx1NUI4OVx1NTE2OFx1OEJGQlx1NUM1RVx1NjAyN1x1MzAwMlxyXG4gKi9cclxuZnVuY3Rpb24gb2JqZWN0QXQodmFsdWU6IHVua25vd24sIGtleTogc3RyaW5nKTogUmVjb3JkPHN0cmluZywgdW5rbm93bj4ge1xyXG4gIGlmICghdmFsdWUgfHwgdHlwZW9mIHZhbHVlICE9PSAnb2JqZWN0JykgcmV0dXJuIHt9XHJcbiAgY29uc3QgY2hpbGQgPSAodmFsdWUgYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj4pW2tleV1cclxuICByZXR1cm4gY2hpbGQgJiYgdHlwZW9mIGNoaWxkID09PSAnb2JqZWN0JyA/IChjaGlsZCBhcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPikgOiB7fVxyXG59XHJcblxyXG4vKipcclxuICogXHU1M0Q2XHU1QkY5XHU4QzYxXHU0RTBBXHU3Njg0XHU1QjU3XHU3QjI2XHU0RTMyXHU1QjU3XHU2QkI1XHUzMDAyXHJcbiAqIEBwYXJhbSB2YWx1ZSBcdTY3MkFcdTc3RTVcdTUwM0NcdTMwMDJcclxuICogQHBhcmFtIGtleSBcdTk1MkVcdTU0MERcdTMwMDJcclxuICogQHJldHVybnMgXHU1QjU3XHU3QjI2XHU0RTMyXHVGRjFCXHU0RTBEXHU2NjJGXHU1QjU3XHU3QjI2XHU0RTMyXHU2NUY2XHU3RUQ5XHU3QTdBXHU0RTMyXHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiBzdHJpbmdBdCh2YWx1ZTogdW5rbm93biwga2V5OiBzdHJpbmcpOiBzdHJpbmcge1xyXG4gIGlmICghdmFsdWUgfHwgdHlwZW9mIHZhbHVlICE9PSAnb2JqZWN0JykgcmV0dXJuICcnXHJcbiAgY29uc3QgY2hpbGQgPSAodmFsdWUgYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj4pW2tleV1cclxuICByZXR1cm4gdHlwZW9mIGNoaWxkID09PSAnc3RyaW5nJyA/IGNoaWxkIDogJydcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NTNENlx1NjU3MFx1N0VDNFx1OTFDQ1x1N0IyQ1x1NEUwMFx1NEUyQVx1MzAwQ2VuYWJsZSBcdTRFMERcdTRFM0EgZmFsc2VcdTMwMERcdTc2ODRcdTUxNDNcdTdEMjBcdUZGMUJcdTkwRkRcdTZDQTFcdTY3MDlcdTVDMzFcdTkwMDBcdTU2REVcdTdCMkNcdTRFMDBcdTRFMkFcdTUxNDNcdTdEMjBcdTMwMDJcclxuICogQHBhcmFtIGxpc3QgXHU2NzJBXHU3N0U1XHU1MDNDXHVGRjA4XHU2NzFGXHU2NzFCXHU2NjJGXHU2NTcwXHU3RUM0XHVGRjA5XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NjI3RVx1NTIzMFx1NzY4NFx1NTE0M1x1N0QyMFx1RkYxQlx1NkNBMVx1NjcwOVx1NTIxOSBudWxsXHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiBwaWNrU2VydmVyKGxpc3Q6IHVua25vd24pOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiB8IG51bGwge1xyXG4gIGlmICghQXJyYXkuaXNBcnJheShsaXN0KSkgcmV0dXJuIG51bGxcclxuICBjb25zdCBpdGVtcyA9IGxpc3QuZmlsdGVyKChpdGVtKTogaXRlbSBpcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiA9PiBCb29sZWFuKGl0ZW0pICYmIHR5cGVvZiBpdGVtID09PSAnb2JqZWN0JylcclxuICByZXR1cm4gaXRlbXMuZmluZCgoaXRlbSkgPT4gaXRlbS5lbmFibGUgIT09IGZhbHNlKSA/PyBpdGVtc1swXSA/PyBudWxsXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTY4QzBcdTZENEIgU25vd0x1bWEgXHU2NjJGXHU1NDI2XHU4OEM1XHU1OTdEXHUzMDAyXHJcbiAqIEBwYXJhbSBkaXIgXHU0RTNCXHU0RUJBXHU1ODZCXHU3Njg0XHU3NkVFXHU1RjU1XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NjhDMFx1NkQ0Qlx1N0VEM1x1Njc5Q1x1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIGRldGVjdEluc3RhbGwoZGlyOiBzdHJpbmcpOiBJbnN0YWxsSW5mbyB7XHJcbiAgY29uc3QgdGFyZ2V0ID0gU3RyaW5nKGRpciB8fCAnJykudHJpbSgpXHJcbiAgaWYgKCF0YXJnZXQpIHJldHVybiB7IGluc3RhbGxlZDogZmFsc2UsIHJlYXNvbjogJ1x1OEZEOFx1NkNBMVx1NTg2QiBTbm93THVtYSBcdTc2RUVcdTVGNTUnLCBkaXI6ICcnLCBlbnRyeTogJycsIG5vZGVFeGU6ICcnLCB2ZXJzaW9uOiAnJyB9XHJcbiAgaWYgKC9bXlxceDAwLVxceDdmXS8udGVzdCh0YXJnZXQpKSB7XHJcbiAgICByZXR1cm4geyBpbnN0YWxsZWQ6IGZhbHNlLCByZWFzb246ICdcdTc2RUVcdTVGNTVcdTkxQ0NcdTY3MDlcdTRFMkRcdTY1ODdcdUZGMENcdThCRjdcdTYzNjJcdTYyMTBcdTdFQUZcdTgyRjFcdTY1ODdcdThERUZcdTVGODRcdUZGMDhcdTRGOEJcdTU5ODIgRDpcXFxcU25vd0x1bWFcdUZGMDknLCBkaXI6IHRhcmdldCwgZW50cnk6ICcnLCBub2RlRXhlOiAnJywgdmVyc2lvbjogJycgfVxyXG4gIH1cclxuICBjb25zdCBlbnRyeSA9IGpvaW4odGFyZ2V0LCAnaW5kZXgubWpzJylcclxuICBpZiAoIWV4aXN0c1N5bmMoZW50cnkpKSB7XHJcbiAgICByZXR1cm4geyBpbnN0YWxsZWQ6IGZhbHNlLCByZWFzb246IGBcdTU3MjggJHt0YXJnZXR9IFx1OTFDQ1x1NkNBMVx1NjI3RVx1NTIzMCBpbmRleC5tanNcdUZGMENcdThCRjdcdTc4NkVcdThCQTRcdTg5RTNcdTUzOEJcdTRGNERcdTdGNkVgLCBkaXI6IHRhcmdldCwgZW50cnk6ICcnLCBub2RlRXhlOiAnJywgdmVyc2lvbjogJycgfVxyXG4gIH1cclxuICBjb25zdCBub2RlRXhlID0gam9pbih0YXJnZXQsICdub2RlLmV4ZScpXHJcbiAgY29uc3QgcmVsZWFzZSA9IHJlYWRKc29uU2FmZShqb2luKHRhcmdldCwgJ3JlbGVhc2UuanNvbicpKVxyXG4gIGNvbnN0IHBrZyA9IHJlYWRKc29uU2FmZShqb2luKHRhcmdldCwgJ3BhY2thZ2UuanNvbicpKVxyXG4gIGNvbnN0IHZlcnNpb24gPSBzdHJpbmdBdChyZWxlYXNlLCAndmVyc2lvbicpIHx8IHN0cmluZ0F0KHBrZywgJ3ZlcnNpb24nKSB8fCAnPydcclxuICByZXR1cm4geyBpbnN0YWxsZWQ6IHRydWUsIHJlYXNvbjogJycsIGRpcjogdGFyZ2V0LCBlbnRyeSwgbm9kZUV4ZTogZXhpc3RzU3luYyhub2RlRXhlKSA/IG5vZGVFeGUgOiAnJywgdmVyc2lvbiB9XHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTRFQ0UgU25vd0x1bWEgXHU3Njg0XHU5MTREXHU3RjZFXHU5MUNDXHU4QkZCXHU1MUZBXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU3Njg0IE9uZUJvdCBIVFRQIC8gV1MgXHU1NzMwXHU1NzQwXHU0RTBFIHRva2VuXHUzMDAyXHJcbiAqIFx1NTM1NVx1NTNGN1x1ODk4Nlx1NzZENlx1NjU4N1x1NEVGNiBvbmVib3RfPHVpbj4uanNvbiBcdTkxQ0MgbW9kZT1zbmFwc2hvdCBcdTY1RjZcdTg4NjhcdTc5M0FcdTMwMENcdTY1NzRcdTRFRkRcdTVGRUJcdTcxNjdcdTMwMERcdUZGMENcdTRFMERcdTUxOERcdTU0OENcdTUxNjhcdTVDNDBcdTUzRTBcdTUyQTBcdTMwMDJcclxuICogQHBhcmFtIGRpciBTbm93THVtYSBcdTc2RUVcdTVGNTVcdTMwMDJcclxuICogQHBhcmFtIHVpbiBcdTY3M0FcdTU2NjhcdTRFQkEgUVEgXHU1M0Y3XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NTczMFx1NTc0MFx1RkYxQlx1NEUwMFx1NEUyQVx1OTBGRFx1NkNBMVx1OEJGQlx1NTIzMFx1NjVGNiBmb3VuZD1mYWxzZVx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIHJlYWRPbmVCb3RFbmRwb2ludChkaXI6IHN0cmluZywgdWluOiBzdHJpbmcpOiBEZXRlY3RlZEVuZHBvaW50IHtcclxuICBjb25zdCBjZmdEaXIgPSBqb2luKFN0cmluZyhkaXIgfHwgJycpLnRyaW0oKSwgJ2NvbmZpZycpXHJcbiAgY29uc3QgZ2xvYmFsID0gcmVhZEpzb25TYWZlKGpvaW4oY2ZnRGlyLCAnb25lYm90Lmpzb24nKSlcclxuICBjb25zdCBwZXIgPSByZWFkSnNvblNhZmUoam9pbihjZmdEaXIsIGBvbmVib3RfJHtTdHJpbmcodWluIHx8ICcnKS50cmltKCl9Lmpzb25gKSlcclxuICBjb25zdCBzbmFwc2hvdCA9IHN0cmluZ0F0KHBlciwgJ21vZGUnKSA9PT0gJ3NuYXBzaG90J1xyXG4gIGNvbnN0IHNvdXJjZXMgPSBzbmFwc2hvdCA/IFtwZXJdIDogW2dsb2JhbCwgcGVyXS5maWx0ZXIoKGl0ZW0pID0+IGl0ZW0gIT09IG51bGwpXHJcbiAgbGV0IGh0dHA6IFJlY29yZDxzdHJpbmcsIHVua25vd24+IHwgbnVsbCA9IG51bGxcclxuICBsZXQgd3M6IFJlY29yZDxzdHJpbmcsIHVua25vd24+IHwgbnVsbCA9IG51bGxcclxuICBmb3IgKGNvbnN0IHNvdXJjZSBvZiBzb3VyY2VzKSB7XHJcbiAgICBjb25zdCBuZXR3b3JrcyA9IG9iamVjdEF0KHNvdXJjZSwgJ25ldHdvcmtzJylcclxuICAgIGNvbnN0IGZvdW5kSHR0cCA9IHBpY2tTZXJ2ZXIobmV0d29ya3MuaHR0cFNlcnZlcnMpXHJcbiAgICBjb25zdCBmb3VuZFdzID0gcGlja1NlcnZlcihuZXR3b3Jrcy53c1NlcnZlcnMpXHJcbiAgICBpZiAoZm91bmRIdHRwKSBodHRwID0gZm91bmRIdHRwXHJcbiAgICBpZiAoZm91bmRXcykgd3MgPSBmb3VuZFdzXHJcbiAgfVxyXG4gIGNvbnN0IGh0dHBTZXJ2ZXI6IFJlY29yZDxzdHJpbmcsIHVua25vd24+IHwgbnVsbCA9IGh0dHBcclxuICBjb25zdCB3c1NlcnZlcjogUmVjb3JkPHN0cmluZywgdW5rbm93bj4gfCBudWxsID0gd3NcclxuXHJcbiAgLyoqXHJcbiAgICogXHU3NkQxXHU1NDJDXHU1NzI4IDAuMC4wLjAgLyA6OiBcdTY1RjZcdTYzNjJcdTYyMTBcdTY3MkNcdTY3M0FcdTU2REVcdTczQUZcdTU3MzBcdTU3NDBcdTMwMDJcclxuICAgKiBAcGFyYW0gc2VydmVyIFx1OTE0RFx1N0Y2RVx1OTFDQ1x1NzY4NFx1NjcwRFx1NTJBMVx1OTg3OVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NTNFRlx1NzUyOFx1NEU4RVx1OEZERVx1NjNBNVx1NzY4NCBob3N0XHUzMDAyXHJcbiAgICovXHJcbiAgY29uc3QgaG9zdE9mID0gKHNlcnZlcjogUmVjb3JkPHN0cmluZywgdW5rbm93bj4gfCBudWxsKTogc3RyaW5nID0+IHtcclxuICAgIGNvbnN0IGhvc3QgPSBzdHJpbmdBdChzZXJ2ZXIsICdob3N0JylcclxuICAgIHJldHVybiAhaG9zdCB8fCBob3N0ID09PSAnMC4wLjAuMCcgfHwgaG9zdCA9PT0gJzo6JyA/ICcxMjcuMC4wLjEnIDogaG9zdFxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU1M0Q2XHU2NzBEXHU1MkExXHU5ODc5XHU5MUNDXHU3Njg0XHU3QUVGXHU1M0UzXHVGRjA4XHU1M0VGXHU4MEZEXHU2NjJGXHU2NTcwXHU1QjU3XHU2MjE2XHU1QjU3XHU3QjI2XHU0RTMyXHVGRjA5XHUzMDAyXHJcbiAgICogQHBhcmFtIHNlcnZlciBcdTkxNERcdTdGNkVcdTkxQ0NcdTc2ODRcdTY3MERcdTUyQTFcdTk4NzlcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTdBRUZcdTUzRTNcdTVCNTdcdTdCMjZcdTRFMzJcdUZGMUJcdThCRkJcdTRFMERcdTUyMzBcdTdFRDlcdTdBN0FcdTRFMzJcdTMwMDJcclxuICAgKi9cclxuICBjb25zdCBwb3J0T2YgPSAoc2VydmVyOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiB8IG51bGwpOiBzdHJpbmcgPT4ge1xyXG4gICAgaWYgKCFzZXJ2ZXIpIHJldHVybiAnJ1xyXG4gICAgY29uc3QgcG9ydCA9IHNlcnZlci5wb3J0XHJcbiAgICByZXR1cm4gdHlwZW9mIHBvcnQgPT09ICdudW1iZXInID8gU3RyaW5nKHBvcnQpIDogdHlwZW9mIHBvcnQgPT09ICdzdHJpbmcnID8gcG9ydCA6ICcnXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTUzRDZcdTY3MERcdTUyQTFcdTk4NzlcdTkxQ0NcdTc2ODQgcGF0aFx1RkYwOCcvJyBcdTdCNDlcdTRFOEVcdTZDQTFcdTY3MDlcdUZGMDlcdTMwMDJcclxuICAgKiBAcGFyYW0gc2VydmVyIFx1OTE0RFx1N0Y2RVx1OTFDQ1x1NzY4NFx1NjcwRFx1NTJBMVx1OTg3OVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NEVFNSAvIFx1NUYwMFx1NTkzNFx1NzY4NFx1OERFRlx1NUY4NFx1NjIxNlx1N0E3QVx1NEUzMlx1MzAwMlxyXG4gICAqL1xyXG4gIGNvbnN0IHBhdGhPZiA9IChzZXJ2ZXI6IFJlY29yZDxzdHJpbmcsIHVua25vd24+IHwgbnVsbCk6IHN0cmluZyA9PiB7XHJcbiAgICBjb25zdCBwYXRoID0gc3RyaW5nQXQoc2VydmVyLCAncGF0aCcpXHJcbiAgICByZXR1cm4gcGF0aCAmJiBwYXRoICE9PSAnLycgPyAocGF0aC5zdGFydHNXaXRoKCcvJykgPyBwYXRoIDogYC8ke3BhdGh9YCkgOiAnJ1xyXG4gIH1cclxuXHJcbiAgY29uc3QgaHR0cFBvcnQgPSBwb3J0T2YoaHR0cFNlcnZlcilcclxuICBjb25zdCB3c1BvcnQgPSBwb3J0T2Yod3NTZXJ2ZXIpXHJcbiAgY29uc3QgaHR0cFRva2VuID0gc3RyaW5nQXQoaHR0cFNlcnZlciwgJ2FjY2Vzc1Rva2VuJylcclxuICBjb25zdCB3c1Rva2VuID0gc3RyaW5nQXQod3NTZXJ2ZXIsICdhY2Nlc3NUb2tlbicpXHJcbiAgcmVnaXN0ZXJTZWNyZXQoaHR0cFRva2VuKVxyXG4gIHJlZ2lzdGVyU2VjcmV0KHdzVG9rZW4pXHJcbiAgcmV0dXJuIHtcclxuICAgIGh0dHBVcmw6IGh0dHBQb3J0ID8gYGh0dHA6Ly8ke2hvc3RPZihodHRwU2VydmVyKX06JHtodHRwUG9ydH0ke3BhdGhPZihodHRwU2VydmVyKX1gIDogJycsXHJcbiAgICB3c1VybDogd3NQb3J0ID8gYHdzOi8vJHtob3N0T2Yod3NTZXJ2ZXIpfToke3dzUG9ydH0ke3BhdGhPZih3c1NlcnZlcil9YCA6ICcnLFxyXG4gICAgaHR0cFRva2VuLFxyXG4gICAgd3NUb2tlbixcclxuICAgIGZvdW5kOiBCb29sZWFuKGh0dHBQb3J0IHx8IHdzUG9ydCksXHJcbiAgfVxyXG59XHJcblxyXG4vKipcclxuICogXHU0RUNFXHU1NzMwXHU1NzQwXHU5MUNDXHU2MkM2IGhvc3QgLyBwb3J0XHVGRjA4XHU2M0EyXHU3QUVGXHU1M0UzXHU3NTI4XHVGRjA5XHUzMDAyXHJcbiAqIEBwYXJhbSB1cmwgaHR0cChzKS93cyhzKSBcdTU3MzBcdTU3NDBcdTMwMDJcclxuICogQHJldHVybnMgaG9zdCBcdTRFMEUgcG9ydFx1RkYxQlx1ODlFM1x1Njc5MFx1NEUwRFx1NTFGQVx1Njc2NVx1N0VEOSBudWxsXHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gZW5kcG9pbnRIb3N0UG9ydCh1cmw6IHN0cmluZyk6IHsgaG9zdDogc3RyaW5nOyBwb3J0OiBudW1iZXIgfSB8IG51bGwge1xyXG4gIHRyeSB7XHJcbiAgICBjb25zdCBwYXJzZWQgPSBuZXcgVVJMKFN0cmluZyh1cmwgfHwgJycpKVxyXG4gICAgY29uc3QgcG9ydCA9IE51bWJlcihwYXJzZWQucG9ydCB8fCAocGFyc2VkLnByb3RvY29sID09PSAnaHR0cHM6JyB8fCBwYXJzZWQucHJvdG9jb2wgPT09ICd3c3M6JyA/IDQ0MyA6IDgwKSlcclxuICAgIHJldHVybiBwYXJzZWQuaG9zdG5hbWUgJiYgcG9ydCA/IHsgaG9zdDogcGFyc2VkLmhvc3RuYW1lLCBwb3J0IH0gOiBudWxsXHJcbiAgfSBjYXRjaCB7XHJcbiAgICByZXR1cm4gbnVsbFxyXG4gIH1cclxufVxyXG5cclxuLyoqXHJcbiAqIFx1OEZEOVx1NEUyQVx1N0FFRlx1NTNFM1x1NzNCMFx1NTcyOFx1ODBGRFx1NEUwRFx1ODBGRFx1OEZERVx1NEUwQVx1RkYwOFx1ODBGRFx1OEZERSA9IFx1NjcwOVx1N0EwQlx1NUU4Rlx1NTcyOFx1NzZEMVx1NTQyQ1x1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gdGFyZ2V0IGhvc3QgXHU0RTBFIHBvcnRcdTMwMDJcclxuICogQHBhcmFtIG9wdGlvbnMudGltZW91dE1zIFx1OEZERVx1NjNBNVx1OEQ4NVx1NjVGNlx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTY2MkZcdTU0MjZcdThGREVcdTVGOTdcdTRFMEFcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBwb3J0T3Blbih0YXJnZXQ6IHsgaG9zdDogc3RyaW5nOyBwb3J0OiBudW1iZXIgfSwgb3B0aW9uczogeyB0aW1lb3V0TXM/OiBudW1iZXIgfSA9IHt9KTogUHJvbWlzZTxib29sZWFuPiB7XHJcbiAgY29uc3QgdGltZW91dE1zID0gb3B0aW9ucy50aW1lb3V0TXMgPz8gODAwXHJcbiAgcmV0dXJuIG5ldyBQcm9taXNlPGJvb2xlYW4+KChyZXNvbHZlKSA9PiB7XHJcbiAgICBsZXQgc2V0dGxlZCA9IGZhbHNlXHJcbiAgICBjb25zdCBzb2NrZXQgPSBuZXQuY29ubmVjdCh7IGhvc3Q6IHRhcmdldC5ob3N0LCBwb3J0OiB0YXJnZXQucG9ydCB9KVxyXG4gICAgLyoqXHJcbiAgICAgKiBcdTY1MzZcdTVDM0VcdUZGMUFcdTRGRERcdThCQzFcdTUzRUEgcmVzb2x2ZSBcdTRFMDBcdTZCMjFcdUZGMENcdTVFNzZcdTk1MDBcdTZCQzFcdTYzQTJcdTZENEJcdTc1MjhcdTc2ODRcdThGREVcdTYzQTVcdTMwMDJcclxuICAgICAqIEBwYXJhbSB2YWx1ZSBcdTdFRDNcdTY3OUNcdTMwMDJcclxuICAgICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAgICovXHJcbiAgICBjb25zdCBmaW5pc2ggPSAodmFsdWU6IGJvb2xlYW4pOiB2b2lkID0+IHtcclxuICAgICAgaWYgKHNldHRsZWQpIHJldHVyblxyXG4gICAgICBzZXR0bGVkID0gdHJ1ZVxyXG4gICAgICBzb2NrZXQuZGVzdHJveSgpXHJcbiAgICAgIHJlc29sdmUodmFsdWUpXHJcbiAgICB9XHJcbiAgICBzb2NrZXQuc2V0VGltZW91dCh0aW1lb3V0TXMsICgpID0+IGZpbmlzaChmYWxzZSkpXHJcbiAgICBzb2NrZXQub25jZSgnY29ubmVjdCcsICgpID0+IGZpbmlzaCh0cnVlKSlcclxuICAgIHNvY2tldC5vbmNlKCdlcnJvcicsICgpID0+IGZpbmlzaChmYWxzZSkpXHJcbiAgfSlcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1N0Y1MVx1NTE3M1x1NjYyRlx1NEUwRFx1NjYyRlx1NzcxRlx1NzY4NFx1NkQzQlx1Nzc0MFx1RkYwOFx1NEUwRFx1NTNFQVx1NzcwQlx1N0FFRlx1NTNFM1x1RkYwQ1x1ODAwQ1x1NjYyRlx1NzcxRlx1ODBGRFx1NTZERVx1NEUwMFx1NkIyMSBPbmVCb3QgXHU4QkY3XHU2QzQyXHVGRjA5XHUzMDAyXHJcbiAqIFx1NzUyOFx1Njc2NVx1NTIyNFx1NjVBRFx1MzAwQ1x1NURGMlx1N0VDRlx1NjcwOVx1NEUwMFx1NEUyQSBTbm93THVtYSBcdTU3MjhcdThERDFcdUZGMENcdTc2RjRcdTYzQTVcdTU5MERcdTc1MjhcdTMwMERcdTMwMDJcclxuICogQHBhcmFtIGVuZHBvaW50IFx1N0Y1MVx1NTE3M1x1NTczMFx1NTc0MFx1MzAwMlxyXG4gKiBAcGFyYW0gb3B0aW9ucy50aW1lb3V0TXMgXHU4RDg1XHU2NUY2XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NjYyRlx1NTQyNlx1NTNFRlx1NzUyOFx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGFzeW5jIGZ1bmN0aW9uIGdhdGV3YXlIZWFsdGh5KGVuZHBvaW50OiBPbmVCb3RFbmRwb2ludCwgb3B0aW9uczogeyB0aW1lb3V0TXM/OiBudW1iZXIgfSA9IHt9KTogUHJvbWlzZTxib29sZWFuPiB7XHJcbiAgaWYgKCFlbmRwb2ludC5odHRwVXJsKSByZXR1cm4gZmFsc2VcclxuICB0cnkge1xyXG4gICAgY29uc3QgaGVhZGVyczogUmVjb3JkPHN0cmluZywgc3RyaW5nPiA9IHsgJ2NvbnRlbnQtdHlwZSc6ICdhcHBsaWNhdGlvbi9qc29uJyB9XHJcbiAgICBpZiAoZW5kcG9pbnQuaHR0cFRva2VuKSBoZWFkZXJzLmF1dGhvcml6YXRpb24gPSBgQmVhcmVyICR7ZW5kcG9pbnQuaHR0cFRva2VufWBcclxuICAgIGNvbnN0IHJlc3BvbnNlID0gYXdhaXQgZmV0Y2goYCR7ZW5kcG9pbnQuaHR0cFVybC5yZXBsYWNlKC9cXC8rJC8sICcnKX0vZ2V0X2xvZ2luX2luZm9gLCB7XHJcbiAgICAgIG1ldGhvZDogJ1BPU1QnLFxyXG4gICAgICBoZWFkZXJzLFxyXG4gICAgICBib2R5OiAne30nLFxyXG4gICAgICBzaWduYWw6IEFib3J0U2lnbmFsLnRpbWVvdXQob3B0aW9ucy50aW1lb3V0TXMgPz8gMTUwMCksXHJcbiAgICB9KVxyXG4gICAgY29uc3QganNvbiA9IChhd2FpdCByZXNwb25zZS5qc29uKCkuY2F0Y2goKCkgPT4gbnVsbCkpIGFzIHsgc3RhdHVzPzogc3RyaW5nOyByZXRjb2RlPzogbnVtYmVyIH0gfCBudWxsXHJcbiAgICByZXR1cm4gQm9vbGVhbihqc29uICYmIChqc29uLnN0YXR1cyA9PT0gJ29rJyB8fCBqc29uLnJldGNvZGUgPT09IDApKVxyXG4gIH0gY2F0Y2gge1xyXG4gICAgcmV0dXJuIGZhbHNlXHJcbiAgfVxyXG59XHJcbiIsICIvLyBMdW1hIFx1MDBCNyBcdThGREVcdTYzQTVcdTYzQTdcdTUyMzZcdTk3NjJcdUZGMUFcdTRFMDBcdTY3NjEgUVEgXHU3RjUxXHU1MTczXHU4RkRFXHU2M0E1XHU3Njg0XHU1MTY4XHU5MEU4XHU0RTFBXHU1MkExXHU3MkI2XHU2MDAxXHUzMDAyXHJcbi8vXHJcbi8vIFx1NTIwNlx1NUM0Mlx1RkYxQVx1OEZEOVx1OTFDQ1x1NTNFQVx1OEJBNFx1MzAwQ1x1OTE0RFx1N0Y2RSArIE9uZUJvdCBcdTVCQTJcdTYyMzdcdTdBRUYgKyBcdTg0M0RcdTc2RDhcdTMwMERcdUZGMENcdTRFMERcdThCQTQgSFRUUFx1RkYwOHJlcS9yZXMgXHU1NzI4IGhvc3Qvcm91dGVzLnRzXHVGRjA5XHUzMDAxXHJcbi8vIFx1NEUwRFx1OEJBNFx1OTc2Mlx1Njc3RiBVSVx1MzAwMlx1NUJGOVx1NTkxNlx1NTNFQVx1NjcwOVx1NTJBOFx1NEY1Q1x1RkYwOHN0YXJ0IC8gc3RvcCAvIGNvbm5lY3QgLyBzYXZlIFx1MjAyNlx1RkYwOVx1NTQ4Q1x1NEUwMFx1NEVGRFx1NzJCNlx1NjAwMVx1NUZFQlx1NzE2N1x1RkYwQ1xyXG4vLyBcdTYyNDBcdTRFRTVcdTgwRkRcdTgxMzFcdTc5QkIgd2ViU2VydmVyIFx1NTM1NVx1NzJFQ1x1NkQ0Qlx1OEJENVx1RkYwQ1x1NEU1Rlx1NjVCOVx1NEZCRlx1NEVFNVx1NTQwRVx1NjNBNVx1ODA0QVx1NTkyOVx1NEUyRFx1NjdBMlx1NjVGNlx1NTcyOFx1OEZEOVx1OTFDQ1x1NTJBMFx1NkQ4OFx1NjA2Rlx1NTE2NVx1NTNFM1x1MzAwMlxyXG5cclxuaW1wb3J0IHsgbG9hZENvbmZpZywgbWVyZ2VDb25maWcsIHNhdmVDb25maWcgfSBmcm9tICcuLi9jb3JlL2NvbmZpZy5qcydcclxuaW1wb3J0IHR5cGUgeyBMdW1hQ29uZmlnIH0gZnJvbSAnLi4vY29yZS9jb25maWcuanMnXHJcbmltcG9ydCB0eXBlIHsgTG9nZ2VyLCBMb2dFbnRyeSB9IGZyb20gJy4uL2NvcmUvbG9nZ2VyLmpzJ1xyXG5pbXBvcnQgeyByZWdpc3RlclNlY3JldCB9IGZyb20gJy4uL2NvcmUvcmVkYWN0LmpzJ1xyXG5pbXBvcnQgeyBjb25maWdGaWxlIH0gZnJvbSAnLi4vY29yZS9zdG9yZS5qcydcclxuaW1wb3J0IHsgY3JlYXRlT25lQm90Q2xpZW50IH0gZnJvbSAnLi4vb25lYm90L2NsaWVudC5qcydcclxuaW1wb3J0IHR5cGUgeyBPbmVCb3RDbGllbnQgfSBmcm9tICcuLi9vbmVib3QvY2xpZW50LmpzJ1xyXG5pbXBvcnQgeyBkZXNjcmliZUV2ZW50IH0gZnJvbSAnLi4vb25lYm90L2V2ZW50cy5qcydcclxuaW1wb3J0IHsgZGV0ZWN0SW5zdGFsbCwgRE9XTkxPQURfUEFHRSwgcmVhZE9uZUJvdEVuZHBvaW50IH0gZnJvbSAnLi4vb25lYm90L3Nub3dsdW1hL2RldGVjdC5qcydcclxuaW1wb3J0IHR5cGUgeyBEZXRlY3RlZEVuZHBvaW50LCBJbnN0YWxsSW5mbyB9IGZyb20gJy4uL29uZWJvdC9zbm93bHVtYS9kZXRlY3QuanMnXHJcbmltcG9ydCB0eXBlIHsgT25lQm90RW5kcG9pbnQsIE9uZUJvdExvZ2luSW5mbywgT25lQm90U3RhdGUgfSBmcm9tICcuLi9vbmVib3QvdHlwZXMuanMnXHJcblxyXG4vKiogXHU2ODM4XHU1QkY5XHU1MUZBXHU2NzY1XHU3Njg0XHU3NjdCXHU1RjU1XHU0RkUxXHU2MDZGXHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgTG9naW5JbmZvIHtcclxuICAvKiogXHU3RjUxXHU1MTczXHU1QjlFXHU5NjQ1XHU3NjdCXHU1RjU1XHU3Njg0IFFRIFx1NTNGN1x1MzAwMiAqL1xyXG4gIHVpbjogc3RyaW5nXHJcbiAgLyoqIFx1NjYzNVx1NzlGMFx1RkYwOE9uZUJvdCBcdTZDQTFcdTdFRDlcdTVDMzFcdTY2MkZcdTdBN0FcdTRFMzJcdUZGMDlcdTMwMDIgKi9cclxuICBuaWNrbmFtZTogc3RyaW5nXHJcbiAgLyoqIFx1NTQ4Q1x1OTE0RFx1N0Y2RVx1OTFDQ1x1NzY4NFx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1NEUwRFx1NEUwMFx1ODFGNFx1RkYxQVx1OEJGNFx1NjYwRVx1OEZERVx1OTUxOVx1NTNGN1x1NEU4Nlx1MzAwMiAqL1xyXG4gIG1pc21hdGNoOiBib29sZWFuXHJcbn1cclxuXHJcbi8qKiBcdTU3MzBcdTU3NDBcdTg5RTNcdTY3OTBcdTdFRDNcdTY3OUNcdUZGMUFcdTYyNEJcdTUyQThcdTU4NkJcdTc2ODRcdTRGMThcdTUxNDhcdUZGMENcdTUyNjlcdTRFMEJcdTRFQ0UgU25vd0x1bWEgXHU5MTREXHU3RjZFXHU5MUNDXHU4QkZCXHUzMDAyICovXHJcbmludGVyZmFjZSBSZXNvbHZlZEVuZHBvaW50IHtcclxuICBlbmRwb2ludDogT25lQm90RW5kcG9pbnRcclxuICAvKiogU25vd0x1bWEgXHU5MEEzXHU4RkI5XHU4QkZCXHU1MjMwXHU3Njg0XHVGRjA4XHU5NzYyXHU2NzdGXHU4OTgxXHU1QzU1XHU3OTNBXHUzMDBDXHU4MUVBXHU1MkE4XHU4QkZCXHU1MjMwXHU2Q0ExXHU2NzA5XHUzMDBEXHVGRjA5XHUzMDAyICovXHJcbiAgYXV0bzogRGV0ZWN0ZWRFbmRwb2ludFxyXG4gIC8qKiBcdTY3MDlcdTZDQTFcdTY3MDlcdTYyNEJcdTUyQThcdTg5ODZcdTc2RDZcdThGQzdcdTMwMDIgKi9cclxuICBtYW51YWw6IGJvb2xlYW5cclxufVxyXG5cclxuLyoqIFx1OTc2Mlx1Njc3RiAvc3RhdHVzIFx1OEZENFx1NTZERVx1NzY4NFx1NUI4Q1x1NjU3NFx1NUZFQlx1NzE2N1x1RkYwOFx1NTI0RFx1N0FFRiBzcmMvY2xpZW50L2luZGV4LnRzeCBcdTc2ODQgU3RhdHVzUGF5bG9hZCBcdTRFMEVcdTZCNjRcdTVCRjlcdTVFOTRcdUZGMDlcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBQYW5lbFN0YXR1cyB7XHJcbiAgb2s6IHRydWVcclxuICBzdGF0ZTogT25lQm90U3RhdGVcclxuICBzdGF0ZURldGFpbDogc3RyaW5nXHJcbiAgYm90UVE6IHN0cmluZ1xyXG4gIGxvZ2luOiBMb2dpbkluZm8gfCBudWxsXHJcbiAgcHJvYmxlbTogc3RyaW5nXHJcbiAgZW5kcG9pbnQ6IHtcclxuICAgIGh0dHBVcmw6IHN0cmluZ1xyXG4gICAgd3NVcmw6IHN0cmluZ1xyXG4gICAgaHR0cFRva2VuU2V0OiBib29sZWFuXHJcbiAgICB3c1Rva2VuU2V0OiBib29sZWFuXHJcbiAgICBtYW51YWw6IGJvb2xlYW5cclxuICB9XHJcbiAgc25vd2x1bWE6IHtcclxuICAgIGRpcjogc3RyaW5nXHJcbiAgICBpbnN0YWxsZWQ6IGJvb2xlYW5cclxuICAgIHJlYXNvbjogc3RyaW5nXHJcbiAgICB2ZXJzaW9uOiBzdHJpbmdcclxuICAgIGVuZHBvaW50Rm91bmQ6IGJvb2xlYW5cclxuICAgIGh0dHBVcmw6IHN0cmluZ1xyXG4gICAgd3NVcmw6IHN0cmluZ1xyXG4gIH1cclxuICBjb25maWdGaWxlOiBzdHJpbmdcclxuICBkb3dubG9hZFBhZ2U6IHN0cmluZ1xyXG4gIGxvZ3M6IExvZ0VudHJ5W11cclxufVxyXG5cclxuLyoqIFx1NjNBN1x1NTIzNlx1OTc2Mlx1NUJGOVx1NTkxNlx1NjZCNFx1OTczMlx1NzY4NFx1NTJBOFx1NEY1Q1x1RkYxQVx1OERFRlx1NzUzMVx1NUM0Mlx1OTAxMFx1NEUyQVx1OEY2Q1x1NTNEMVx1RkYwQ1x1ODFFQVx1OEVBQlx1NEUwRFx1NTA1QVx1NEUxQVx1NTJBMVx1NTIyNFx1NjVBRFx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIEx1bWFDb250cm9sIHtcclxuICAvKiogXHU2M0QyXHU0RUY2XHU4OEM1XHU4RjdEXHU2NUY2XHU4QzAzXHU3NTI4XHVGRjFBXHU5MTREXHU3RjZFXHU5MUNDXHU1REYyXHU2NzA5XHU1NzMwXHU1NzQwXHU1QzMxXHU4MUVBXHU1MkE4XHU4RkRFXHVGRjA4XHU2Q0ExXHU2NzA5XHU1QzMxXHU3QjQ5XHU5NzYyXHU2NzdGXHU1ODZCXHVGRjA5XHUzMDAyICovXHJcbiAgc3RhcnQoKTogdm9pZFxyXG4gIC8qKiBcdTYzRDJcdTRFRjZcdTUzNzhcdThGN0RcdTY1RjZcdThDMDNcdTc1MjhcdUZGMUFcdTY1QURcdTVGMDBcdTVFNzZcdTUwNUNcdTZCNjJcdTkxQ0RcdThGREVcdTMwMDIgKi9cclxuICBzdG9wKCk6IHZvaWRcclxuICAvKiogXHU2MkZDXHU0RTAwXHU0RUZEXHU5NzYyXHU2NzdGXHU4OTgxXHU3Njg0XHU1QjhDXHU2NTc0XHU3MkI2XHU2MDAxXHUzMDAyICovXHJcbiAgc3RhdHVzKCk6IFBhbmVsU3RhdHVzXHJcbiAgLyoqIFx1OEJGQlx1NUY1M1x1NTI0RFx1OTE0RFx1N0Y2RVx1RkYwOFx1OTc2Mlx1Njc3RiBHRVQgL2NvbmZpZ1x1RkYwOVx1MzAwMiAqL1xyXG4gIGNvbmZpZygpOiB7IG9rOiB0cnVlOyBjb25maWc6IEx1bWFDb25maWc7IGNvbmZpZ0ZpbGU6IHN0cmluZyB9XHJcbiAgLyoqIFx1NTQwOFx1NUU3Nlx1NUU3Nlx1NEZERFx1NUI1OFx1OTc2Mlx1Njc3Rlx1NjNEMFx1NEVBNFx1NzY4NFx1OTE0RFx1N0Y2RVx1RkYwQ1x1NUZDNVx1ODk4MVx1NjVGNlx1OTFDRFx1OEZERSAvIFx1NjVBRFx1NUYwMFx1RkYwOFx1OTc2Mlx1Njc3RiBQT1NUIC9jb25maWdcdUZGMDlcdTMwMDIgKi9cclxuICBzYXZlKHBhdGNoOiB1bmtub3duKTogeyBvazogdHJ1ZTsgY29uZmlnOiBMdW1hQ29uZmlnOyBzdGF0dXM6IFBhbmVsU3RhdHVzIH1cclxuICAvKiogXHU2MzA5XHU1RjUzXHU1MjREXHU5MTREXHU3RjZFXHU4RkRFXHU2M0E1XHVGRjFCXHU2Q0ExXHU2NzA5XHU1NzMwXHU1NzQwXHU2NUY2XHU0RTBEXHU1M0QxXHU4RDc3XHU4RkRFXHU2M0E1XHUzMDAyICovXHJcbiAgY29ubmVjdCgpOiB7IG9rOiBib29sZWFuOyBtZXNzYWdlOiBzdHJpbmcgfVxyXG4gIC8qKiBcdTRFM0JcdTUyQThcdTY1QURcdTVGMDBcdTVFNzZcdTUwNUNcdTZCNjJcdTkxQ0RcdThGREVcdTMwMDIgKi9cclxuICBkaXNjb25uZWN0KCk6IHsgb2s6IHRydWU7IG1lc3NhZ2U6IHN0cmluZyB9XHJcbiAgLyoqIFx1NTNENlx1NjcwMFx1OEZEMVx1NjVFNVx1NUZEN1x1RkYwOFx1OTc2Mlx1Njc3RiBHRVQgL2xvZ3NcdUZGMDlcdTMwMDIgKi9cclxuICBsb2dzKGxpbWl0PzogbnVtYmVyKTogeyBvazogdHJ1ZTsgbG9nczogTG9nRW50cnlbXSB9XHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTUyMUJcdTVFRkFcdThGREVcdTYzQTVcdTYzQTdcdTUyMzZcdTk3NjJcdTMwMDJcclxuICogQHBhcmFtIGxvZ2dlciBcdTYzRDJcdTRFRjZcdTY1RTVcdTVGRDdcdTU2NjhcdUZGMDhcdTUxODVcdTkwRThcdTYzMDlcdTUzM0FcdTU3REZcdTUzRDYgY29yZSAvIG9uZWJvdCBcdTRFMjRcdTRFMkFcdTUxRkFcdTUzRTNcdUZGMDlcdTMwMDJcclxuICogQHJldHVybnMgXHU2M0E3XHU1MjM2XHU5NzYyXHU1QjlFXHU0RjhCXHVGRjBDXHU3MkI2XHU2MDAxXHU1MTY4XHU5MEU4XHU1QzAxXHU4OEM1XHU1NzI4XHU5NUVEXHU1MzA1XHU5MUNDXHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gY3JlYXRlQ29udHJvbChsb2dnZXI6IExvZ2dlcik6IEx1bWFDb250cm9sIHtcclxuICBjb25zdCBsb2cgPSBsb2dnZXIuY2hpbGQoJ2NvcmUnKVxyXG4gIGNvbnN0IG9uZWJvdExvZyA9IGxvZ2dlci5jaGlsZCgnb25lYm90JylcclxuXHJcbiAgbGV0IGNmZzogTHVtYUNvbmZpZyA9IGxvYWRDb25maWcoKVxyXG4gIGxldCBzdGF0ZTogT25lQm90U3RhdGUgPSAnc3RvcHBlZCdcclxuICBsZXQgc3RhdGVEZXRhaWwgPSAnJ1xyXG4gIGxldCBsb2dpbjogTG9naW5JbmZvIHwgbnVsbCA9IG51bGxcclxuICAvKiogXHU0RTNCXHU0RUJBXHU1RTBDXHU2NzFCXHU4RkRFXHU3NzQwXHVGRjA4XHU0RkREXHU1QjU4XHU5MTREXHU3RjZFXHU1NDBFXHU2MzZFXHU2QjY0XHU1MUIzXHU1QjlBXHU4OTgxXHU0RTBEXHU4OTgxXHU5MUNEXHU4RkRFXHVGRjA5XHVGRjFCXHU3MEI5XHUzMDBDXHU2NUFEXHU1RjAwXHUzMDBEXHU0RjFBXHU3RjZFIGZhbHNlXHUzMDAyICovXHJcbiAgbGV0IHdhbnRlZCA9IGZhbHNlXHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NzY3Qlx1OEJCMFx1NUY1M1x1NTI0RFx1OTE0RFx1N0Y2RVx1OTFDQ1x1NzY4NFx1NjI0MFx1NjcwOVx1NjU0Rlx1NjExRlx1NTAzQ1x1RkYwOHRva2VuXHVGRjA5XHVGRjBDXHU0RkREXHU4QkMxXHU2NUU1XHU1RkQ3XHU5MUNDXHU1MUZBXHU3M0IwXHU1QzMxXHU4OEFCXHU2MkI5XHU2Mzg5XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gc3luY1NlY3JldHMoKTogdm9pZCB7XHJcbiAgICByZWdpc3RlclNlY3JldChjZmcuZ2F0ZXdheS5odHRwVG9rZW4pXHJcbiAgICByZWdpc3RlclNlY3JldChjZmcuZ2F0ZXdheS53c1Rva2VuKVxyXG4gIH1cclxuXHJcbiAgc3luY1NlY3JldHMoKVxyXG5cclxuICAvKipcclxuICAgKiBcdThCRkIgU25vd0x1bWEgXHU5MTREXHU3RjZFXHU2MkZGIE9uZUJvdCBcdTU3MzBcdTU3NDBcdUZGMUJcdTZDQTFcdTU4NkJcdTc2RUVcdTVGNTVcdTVDMzFcdThGRDRcdTU2REVcdTdBN0FcdTdFRDNcdTY3OUNcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY4QzBcdTZENEJcdTdFRDNcdTY3OUNcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBhdXRvRW5kcG9pbnQoKTogRGV0ZWN0ZWRFbmRwb2ludCB7XHJcbiAgICBpZiAoIWNmZy5zbm93bHVtYS5kaXIpIHJldHVybiB7IGh0dHBVcmw6ICcnLCB3c1VybDogJycsIGh0dHBUb2tlbjogJycsIHdzVG9rZW46ICcnLCBmb3VuZDogZmFsc2UgfVxyXG4gICAgcmV0dXJuIHJlYWRPbmVCb3RFbmRwb2ludChjZmcuc25vd2x1bWEuZGlyLCBjZmcuYm90UVEpXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTdCOTdcdTUxRkFcdTVCOUVcdTk2NDVcdTg5ODFcdThGREVcdTc2ODRcdTU3MzBcdTU3NDBcdUZGMUFcdTYyNEJcdTUyQThcdTU4NkJcdTc2ODRcdTVCNTdcdTZCQjVcdTRGMThcdTUxNDhcdUZGMENcdTdBN0FcdTc3NDBcdTc2ODRcdTRFQ0UgU25vd0x1bWEgXHU5MTREXHU3RjZFXHU5MUNDXHU4ODY1XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU1NzMwXHU1NzQwXHU0RTBFXHU2NzY1XHU2RTkwXHU0RkUxXHU2MDZGXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gcmVzb2x2ZUVuZHBvaW50KCk6IFJlc29sdmVkRW5kcG9pbnQge1xyXG4gICAgY29uc3QgYXV0byA9IGF1dG9FbmRwb2ludCgpXHJcbiAgICBjb25zdCBnYXRld2F5ID0gY2ZnLmdhdGV3YXlcclxuICAgIC8qKlxyXG4gICAgICogXHU2MjRCXHU1MkE4XHU1MDNDXHU0RjE4XHU1MTQ4XHUzMDAyXHJcbiAgICAgKiBAcGFyYW0gbWFudWFsIFx1OTc2Mlx1Njc3Rlx1OTFDQ1x1NTg2Qlx1NzY4NFx1NTAzQ1x1MzAwMlxyXG4gICAgICogQHBhcmFtIGRldGVjdGVkIFNub3dMdW1hIFx1OTFDQ1x1OEJGQlx1NTIzMFx1NzY4NFx1NTAzQ1x1MzAwMlxyXG4gICAgICogQHJldHVybnMgXHU2NzAwXHU3RUM4XHU0RjdGXHU3NTI4XHU3Njg0XHU1MDNDXHUzMDAyXHJcbiAgICAgKi9cclxuICAgIGNvbnN0IHBpY2sgPSAobWFudWFsOiBzdHJpbmcsIGRldGVjdGVkOiBzdHJpbmcpOiBzdHJpbmcgPT4gbWFudWFsIHx8IGRldGVjdGVkXHJcbiAgICBjb25zdCBlbmRwb2ludDogT25lQm90RW5kcG9pbnQgPSB7XHJcbiAgICAgIGh0dHBVcmw6IHBpY2soZ2F0ZXdheS5odHRwVXJsLCBhdXRvLmh0dHBVcmwpLFxyXG4gICAgICB3c1VybDogcGljayhnYXRld2F5LndzVXJsLCBhdXRvLndzVXJsKSxcclxuICAgICAgaHR0cFRva2VuOiBwaWNrKGdhdGV3YXkuaHR0cFRva2VuLCBhdXRvLmh0dHBUb2tlbiksXHJcbiAgICAgIHdzVG9rZW46IHBpY2soZ2F0ZXdheS53c1Rva2VuLCBhdXRvLndzVG9rZW4pLFxyXG4gICAgfVxyXG4gICAgcmVnaXN0ZXJTZWNyZXQoZW5kcG9pbnQuaHR0cFRva2VuKVxyXG4gICAgcmVnaXN0ZXJTZWNyZXQoZW5kcG9pbnQud3NUb2tlbilcclxuICAgIHJldHVybiB7IGVuZHBvaW50LCBhdXRvLCBtYW51YWw6IEJvb2xlYW4oZ2F0ZXdheS5odHRwVXJsIHx8IGdhdGV3YXkud3NVcmwpIH1cclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1OEZERVx1NEUwRFx1NEUwQVx1NjVGNlx1N0VEOVx1NEUwMFx1NTNFNVx1NEVCQVx1OEJERFx1RkYwQ1x1OEJGNFx1NjYwRVx1NTM2MVx1NTcyOFx1NTRFQVx1NEUwMFx1NkI2NVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1OEJGNFx1NjYwRVx1NjU4N1x1NjcyQ1x1RkYxQlx1NEUwMFx1NTIwN1x1NkI2M1x1NUUzOFx1NjVGNlx1NjYyRlx1N0E3QVx1NEUzMlx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIHByb2JsZW0oKTogc3RyaW5nIHtcclxuICAgIGNvbnN0IHsgZW5kcG9pbnQsIGF1dG8gfSA9IHJlc29sdmVFbmRwb2ludCgpXHJcbiAgICBpZiAobG9naW4/Lm1pc21hdGNoKSB7XHJcbiAgICAgIHJldHVybiBgXHU4RkRFXHU0RTBBXHU3Njg0XHU2NjJGICR7bG9naW4udWlufVx1RkYwQ1x1NEUwRFx1NjYyRlx1NjczQVx1NTY2OFx1NEVCQVx1NTNGNyAke2NmZy5ib3RRUX1cdUZGMUFcdThCQTlcdTdGNTFcdTUxNzNcdTc2N0JcdTVGNTVcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdgXHJcbiAgICB9XHJcbiAgICBpZiAoIWNmZy5ib3RRUSkgcmV0dXJuICdcdThGRDhcdTZDQTFcdTU4NkJcdTY3M0FcdTU2NjhcdTRFQkEgUVEgXHU1M0Y3J1xyXG4gICAgY29uc3QgaW5zdDogSW5zdGFsbEluZm8gPSBkZXRlY3RJbnN0YWxsKGNmZy5zbm93bHVtYS5kaXIpXHJcbiAgICBpZiAoIWVuZHBvaW50LndzVXJsKSB7XHJcbiAgICAgIGlmICghaW5zdC5pbnN0YWxsZWQpIHJldHVybiBgXHU4RkQ4XHU2Q0ExXHU4RkRFXHU0RTBBXHVGRjFBJHtpbnN0LnJlYXNvbn1gXHJcbiAgICAgIGlmICghYXV0by5mb3VuZCkgcmV0dXJuIGBTbm93THVtYSBcdTkxQ0NcdTZDQTFcdTYyN0VcdTUyMzBcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjcgJHtjZmcuYm90UVF9IFx1NzY4NCBPbmVCb3QgXHU3QUVGXHU1M0UzXHVGRjFBXHU3ODZFXHU4QkE0XHU4RkQ5XHU0RTJBXHU1M0Y3XHU1REYyXHU3NjdCXHU1RjU1XHU1RTc2XHU1NzI4IFNub3dMdW1hIFx1OTFDQ1x1NjNBNVx1NTE2NWBcclxuICAgICAgcmV0dXJuICdcdThGRDhcdTZDQTFcdTU4NkIgT25lQm90IFx1NzY4NCBXUyBcdTU3MzBcdTU3NDAnXHJcbiAgICB9XHJcbiAgICBpZiAoc3RhdGUgPT09ICd1bmNvbmZpZ3VyZWQnKSByZXR1cm4gJ1x1NkNBMVx1NjcwOSBXUyBcdTU3MzBcdTU3NDBcdUZGMENcdTY1MzZcdTRFMERcdTUyMzBcdTZEODhcdTYwNkYnXHJcbiAgICByZXR1cm4gYFx1OEZERSAke2VuZHBvaW50LndzVXJsfSBcdTZDQTFcdThGREVcdTRFMEFcdUZGMUFcdTc4NkVcdThCQTQgU25vd0x1bWEgXHU1NzI4XHU4RkQwXHU4ODRDXHUzMDAxXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU1REYyXHU3NjdCXHU1RjU1YFxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU4RkRFXHU0RTBBXHU0RTRCXHU1NDBFXHU2ODM4XHU1QkY5XHU3NjdCXHU1RjU1XHU3Njg0XHU1MjMwXHU1RTk1XHU2NjJGXHU0RTBEXHU2NjJGXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHUzMDAyXHJcbiAgICogXHU4RkQ5XHU4RjZFXHU0RTBEXHU2Q0U4XHU1MTY1XHU0RUZCXHU0RjU1XHU4RkRCXHU3QTBCXHVGRjBDXHU2MjQwXHU0RUU1XHU1QkY5XHU0RTBEXHU0RTBBXHU1M0VBXHU2MkE1XHU4QjY2XHU1NDRBXHVGRjBDXHU0RTBEXHU1MkE4XHU4RkRFXHU2M0E1XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NUUwXHVGRjA4XHU3RUQzXHU2NzlDXHU1MTk5XHU4RkRCIGxvZ2luXHVGRjA5XHUzMDAyXHJcbiAgICovXHJcbiAgYXN5bmMgZnVuY3Rpb24gY2hlY2tMb2dpbigpOiBQcm9taXNlPHZvaWQ+IHtcclxuICAgIHRyeSB7XHJcbiAgICAgIGNvbnN0IGluZm8gPSBhd2FpdCBvbmVib3QuY2FsbDxPbmVCb3RMb2dpbkluZm8+KCdnZXRfbG9naW5faW5mbycsIHt9LCB7IHRpbWVvdXRNczogMTAwMDAsIHJldHJpZXM6IDEgfSlcclxuICAgICAgaWYgKHN0YXRlICE9PSAnY29ubmVjdGVkJykgcmV0dXJuXHJcbiAgICAgIGNvbnN0IHVpbiA9IFN0cmluZyhpbmZvPy51c2VyX2lkID8/ICcnKVxyXG4gICAgICBjb25zdCBuaWNrbmFtZSA9IHR5cGVvZiBpbmZvPy5uaWNrbmFtZSA9PT0gJ3N0cmluZycgPyBpbmZvLm5pY2tuYW1lIDogJydcclxuICAgICAgaWYgKCF1aW4pIHtcclxuICAgICAgICBsb2dpbiA9IG51bGxcclxuICAgICAgICBvbmVib3RMb2cud2FybignXHU3RjUxXHU1MTczXHU4RkRFXHU0RTBBXHU0RTg2XHVGRjBDXHU0RjQ2XHU2MkZGXHU0RTBEXHU1MjMwXHU3NjdCXHU1RjU1XHU3Njg0IFFRIFx1NTNGNycpXHJcbiAgICAgICAgcmV0dXJuXHJcbiAgICAgIH1cclxuICAgICAgY29uc3QgbWlzbWF0Y2ggPSBCb29sZWFuKGNmZy5ib3RRUSkgJiYgdWluICE9PSBjZmcuYm90UVFcclxuICAgICAgbG9naW4gPSB7IHVpbiwgbmlja25hbWUsIG1pc21hdGNoIH1cclxuICAgICAgaWYgKG1pc21hdGNoKSBvbmVib3RMb2cud2FybihgXHU4RkRFXHU0RTBBXHU3Njg0XHU2NjJGICR7dWlufSR7bmlja25hbWUgPyBgXHVGRjA4JHtuaWNrbmFtZX1cdUZGMDlgIDogJyd9XHVGRjBDXHU0RTBEXHU2NjJGXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3ICR7Y2ZnLmJvdFFRfWApXHJcbiAgICAgIGVsc2Ugb25lYm90TG9nLmluZm8oYFx1N0Y1MVx1NTE3M1x1NzY3Qlx1NUY1NVx1NzY4NFx1NTNGN1x1RkYxQSR7dWlufSR7bmlja25hbWUgPyBgXHVGRjA4JHtuaWNrbmFtZX1cdUZGMDlgIDogJyd9YClcclxuICAgIH0gY2F0Y2ggKGVycm9yKSB7XHJcbiAgICAgIG9uZWJvdExvZy53YXJuKCdcdTY4MzhcdTVCRjlcdTc2N0JcdTVGNTVcdTc2ODQgUVEgXHU1M0Y3XHU1OTMxXHU4RDI1XHVGRjFBJywgKGVycm9yIGFzIEVycm9yKS5tZXNzYWdlKVxyXG4gICAgfVxyXG4gIH1cclxuXHJcbiAgY29uc3Qgb25lYm90OiBPbmVCb3RDbGllbnQgPSBjcmVhdGVPbmVCb3RDbGllbnQoe1xyXG4gICAgZW5kcG9pbnQ6ICgpID0+IHJlc29sdmVFbmRwb2ludCgpLmVuZHBvaW50LFxyXG4gICAgbG9nOiBvbmVib3RMb2csXHJcbiAgICBvblN0YXRlOiAobmV4dDogT25lQm90U3RhdGUsIGRldGFpbD86IHN0cmluZyk6IHZvaWQgPT4ge1xyXG4gICAgICBzdGF0ZSA9IG5leHRcclxuICAgICAgc3RhdGVEZXRhaWwgPSBkZXRhaWwgfHwgJydcclxuICAgICAgaWYgKG5leHQgIT09ICdjb25uZWN0ZWQnKSBsb2dpbiA9IG51bGxcclxuICAgICAgZWxzZSB2b2lkIGNoZWNrTG9naW4oKVxyXG4gICAgICBsb2cuaW5mbyhgUVEgXHU3RjUxXHU1MTczXHVGRjFBJHtuZXh0fSR7ZGV0YWlsID8gYFx1RkYwOCR7ZGV0YWlsfVx1RkYwOWAgOiAnJ31gKVxyXG4gICAgfSxcclxuICAgIG9uRXZlbnQ6IChldmVudCk6IHZvaWQgPT4ge1xyXG4gICAgICAvLyBcdThGRDlcdThGNkVcdTUzRUFcdTYyOEFcdTRFOEJcdTRFRjZcdThCQjBcdTUyMzBcdThDMDNcdThCRDVcdTY1RTVcdTVGRDdcdUZGMENcdThCQzFcdTY2MEUgV1MgXHU3NzFGXHU3Njg0XHU2NTM2XHU1MjMwXHU0RTg2XHU0RTFDXHU4OTdGXHVGRjFCXHU4MDRBXHU1OTI5XHU0RTJEXHU2N0EyXHU2M0E1XHU1MTY1XHU1NDBFXHU2NTM5XHU1NTgyIGh1Ylx1MzAwMlxyXG4gICAgICBvbmVib3RMb2cuZGVidWcoZGVzY3JpYmVFdmVudChldmVudCkpXHJcbiAgICB9LFxyXG4gIH0pXHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NjJGQ1x1NEUwMFx1NEVGRFx1OTc2Mlx1Njc3Rlx1ODk4MVx1NzY4NFx1NUI4Q1x1NjU3NFx1NzJCNlx1NjAwMVx1RkYwOFx1OTc2Mlx1Njc3Rlx1NkJDRiAyIFx1NzlEMlx1OEY2RVx1OEJFMlx1NEUwMFx1NkIyMVx1RkYwOVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NzJCNlx1NjAwMVx1NUJGOVx1OEM2MVx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIHN0YXR1cygpOiBQYW5lbFN0YXR1cyB7XHJcbiAgICBjb25zdCB7IGVuZHBvaW50LCBhdXRvLCBtYW51YWwgfSA9IHJlc29sdmVFbmRwb2ludCgpXHJcbiAgICBjb25zdCBpbnN0ID0gZGV0ZWN0SW5zdGFsbChjZmcuc25vd2x1bWEuZGlyKVxyXG4gICAgcmV0dXJuIHtcclxuICAgICAgb2s6IHRydWUsXHJcbiAgICAgIHN0YXRlLFxyXG4gICAgICBzdGF0ZURldGFpbCxcclxuICAgICAgYm90UVE6IGNmZy5ib3RRUSxcclxuICAgICAgbG9naW4sXHJcbiAgICAgIC8vIFx1OEZERVx1NEUwQVx1NEU4Nlx1MzAwMVx1NTNGN1x1NEU1Rlx1NUJGOVx1RkYwQ1x1NUMzMVx1NkNBMVx1NjcwOVx1OTVFRVx1OTg5OFx1RkYxQlx1NTQyNlx1NTIxOVx1N0VEOVx1NEUwMFx1NTNFNVx1NEVCQVx1OEJERFxyXG4gICAgICBwcm9ibGVtOiBzdGF0ZSA9PT0gJ2Nvbm5lY3RlZCcgJiYgbG9naW4gJiYgIWxvZ2luLm1pc21hdGNoID8gJycgOiBwcm9ibGVtKCksXHJcbiAgICAgIGVuZHBvaW50OiB7XHJcbiAgICAgICAgaHR0cFVybDogZW5kcG9pbnQuaHR0cFVybCxcclxuICAgICAgICB3c1VybDogZW5kcG9pbnQud3NVcmwsXHJcbiAgICAgICAgaHR0cFRva2VuU2V0OiBCb29sZWFuKGVuZHBvaW50Lmh0dHBUb2tlbiksXHJcbiAgICAgICAgd3NUb2tlblNldDogQm9vbGVhbihlbmRwb2ludC53c1Rva2VuKSxcclxuICAgICAgICBtYW51YWwsXHJcbiAgICAgIH0sXHJcbiAgICAgIHNub3dsdW1hOiB7XHJcbiAgICAgICAgZGlyOiBjZmcuc25vd2x1bWEuZGlyLFxyXG4gICAgICAgIGluc3RhbGxlZDogaW5zdC5pbnN0YWxsZWQsXHJcbiAgICAgICAgcmVhc29uOiBpbnN0LnJlYXNvbixcclxuICAgICAgICB2ZXJzaW9uOiBpbnN0LnZlcnNpb24sXHJcbiAgICAgICAgZW5kcG9pbnRGb3VuZDogYXV0by5mb3VuZCxcclxuICAgICAgICBodHRwVXJsOiBhdXRvLmh0dHBVcmwsXHJcbiAgICAgICAgd3NVcmw6IGF1dG8ud3NVcmwsXHJcbiAgICAgIH0sXHJcbiAgICAgIGNvbmZpZ0ZpbGU6IGNvbmZpZ0ZpbGUoKSxcclxuICAgICAgZG93bmxvYWRQYWdlOiBET1dOTE9BRF9QQUdFLFxyXG4gICAgICBsb2dzOiBsb2dnZXIucmVjZW50KDgwKSxcclxuICAgIH1cclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NjMwOVx1NUY1M1x1NTI0RFx1OTE0RFx1N0Y2RVx1NUMxRFx1OEJENVx1OEZERVx1NjNBNVx1RkYwOFx1NTczMFx1NTc0MFx1OTBGRFx1NEUwRFx1NUI1OFx1NTcyOFx1NUMzMVx1NTNFQVx1OEJCMFx1NEUwMFx1Njc2MVx1NjVFNVx1NUZEN1x1RkYwOVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjYyRlx1NTQyNlx1NTNEMVx1OEQ3N1x1OEZERVx1NjNBNVx1RkYwQ1x1NEVFNVx1NTNDQVx1N0VEOVx1OTc2Mlx1Njc3Rlx1NzY4NFx1NEUwMFx1NTNFNVx1OEJERFx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIGNvbm5lY3QoKTogeyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nIH0ge1xyXG4gICAgY29uc3QgeyBlbmRwb2ludCB9ID0gcmVzb2x2ZUVuZHBvaW50KClcclxuICAgIGlmICghZW5kcG9pbnQuaHR0cFVybCAmJiAhZW5kcG9pbnQud3NVcmwpIHtcclxuICAgICAgbG9nLndhcm4oJ1x1OEZEOFx1NkNBMVx1NjcwOVx1NTNFRlx1NzUyOFx1NzY4NCBPbmVCb3QgXHU1NzMwXHU1NzQwXHVGRjBDXHU1MTQ4XHU1ODZCIFNub3dMdW1hIFx1NzZFRVx1NUY1NVx1NjIxNlx1NjI0Qlx1NTJBOFx1NTczMFx1NTc0MCcpXHJcbiAgICAgIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogcHJvYmxlbSgpIH1cclxuICAgIH1cclxuICAgIHdhbnRlZCA9IHRydWVcclxuICAgIG9uZWJvdC5yZXN0YXJ0KClcclxuICAgIHJldHVybiB7IG9rOiB0cnVlLCBtZXNzYWdlOiAnXHU2QjYzXHU1NzI4XHU4RkRFXHU2M0E1XHUyMDI2JyB9XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTRFM0JcdTUyQThcdTY1QURcdTVGMDBcdTdGNTFcdTUxNzNcdTVFNzZcdTUwNUNcdTZCNjJcdTkxQ0RcdThGREVcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTdFRDlcdTk3NjJcdTY3N0ZcdTc2ODRcdTc4NkVcdThCQTRcdTRGRTFcdTYwNkZcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBkaXNjb25uZWN0KCk6IHsgb2s6IHRydWU7IG1lc3NhZ2U6IHN0cmluZyB9IHtcclxuICAgIHdhbnRlZCA9IGZhbHNlXHJcbiAgICBvbmVib3Quc3RvcCgpXHJcbiAgICBsb2cuaW5mbygnXHU1REYyXHU2MzA5XHU4OTgxXHU2QzQyXHU2NUFEXHU1RjAwIFFRIFx1N0Y1MVx1NTE3MycpXHJcbiAgICByZXR1cm4geyBvazogdHJ1ZSwgbWVzc2FnZTogJ1x1NURGMlx1NjVBRFx1NUYwMCcgfVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU1NDA4XHU1RTc2XHU1RTc2XHU0RkREXHU1QjU4XHU5NzYyXHU2NzdGXHU2M0QwXHU0RUE0XHU3Njg0XHU5MTREXHU3RjZFXHVGRjFCXHU1MTg1XHU1QkI5XHU2NzA5XHU1M0Q4XHU1MzE2XHU2NUY2XHU2MzA5XHU2NUIwXHU1NzMwXHU1NzQwXHU5MUNEXHU4RkRFXHU2MjE2XHU2NUFEXHU1RjAwXHUzMDAyXHJcbiAgICogQHBhcmFtIHBhdGNoIFx1OTc2Mlx1Njc3Rlx1NjNEMFx1NEVBNFx1NzY4NFx1ODg2NVx1NEUwMVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NEZERFx1NUI1OFx1NTQwRVx1NzY4NFx1OTE0RFx1N0Y2RVx1NEUwRVx1NjcwMFx1NjVCMFx1NzJCNlx1NjAwMVx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIHNhdmUocGF0Y2g6IHVua25vd24pOiB7IG9rOiB0cnVlOyBjb25maWc6IEx1bWFDb25maWc7IHN0YXR1czogUGFuZWxTdGF0dXMgfSB7XHJcbiAgICBjb25zdCBiZWZvcmUgPSBKU09OLnN0cmluZ2lmeShjZmcpXHJcbiAgICBjZmcgPSBzYXZlQ29uZmlnKG1lcmdlQ29uZmlnKGNmZywgcGF0Y2gpKVxyXG4gICAgc3luY1NlY3JldHMoKVxyXG4gICAgbG9nLmluZm8oJ1x1OTE0RFx1N0Y2RVx1NURGMlx1NEZERFx1NUI1OCcpXHJcbiAgICAvLyBcdTRGRERcdTVCNThcdThGREVcdTYzQTVcdThCQkVcdTdGNkVcdTdCNDlcdTRFOEVcdTMwMENcdTYwRjNcdThGREVcdTMwMERcdUZGMUFcdTY3MDlcdTU3MzBcdTU3NDBcdTVDMzFcdTYzMDlcdTY1QjBcdTkxNERcdTdGNkVcdTkxQ0RcdThGREVcdUZGMENcdTZDQTFcdTU3MzBcdTU3NDBcdTVDMzFcdTYyOEFcdTY1RTdcdThGREVcdTYzQTVcdTY1QURcdTYzODlcclxuICAgIGlmIChKU09OLnN0cmluZ2lmeShjZmcpICE9PSBiZWZvcmUpIHtcclxuICAgICAgY29uc3QgeyBlbmRwb2ludCB9ID0gcmVzb2x2ZUVuZHBvaW50KClcclxuICAgICAgaWYgKGVuZHBvaW50Lmh0dHBVcmwgfHwgZW5kcG9pbnQud3NVcmwpIGNvbm5lY3QoKVxyXG4gICAgICBlbHNlIGlmICh3YW50ZWQpIHtcclxuICAgICAgICB3YW50ZWQgPSBmYWxzZVxyXG4gICAgICAgIG9uZWJvdC5zdG9wKClcclxuICAgICAgfVxyXG4gICAgfVxyXG4gICAgcmV0dXJuIHsgb2s6IHRydWUsIGNvbmZpZzogY2ZnLCBzdGF0dXM6IHN0YXR1cygpIH1cclxuICB9XHJcblxyXG4gIHJldHVybiB7XHJcbiAgICAvKipcclxuICAgICAqIFx1NjNEMlx1NEVGNlx1ODhDNVx1OEY3RFx1NjVGNlx1OEMwM1x1NzUyOFx1RkYxQVx1OTE0RFx1N0Y2RVx1OTFDQ1x1NURGMlx1NjcwOVx1NTczMFx1NTc0MFx1NUMzMVx1NjNBNVx1Nzc0MFx1OEZERVx1RkYwQ1x1NkNBMVx1NjcwOVx1NTczMFx1NTc0MFx1NUMzMVx1N0I0OVx1NEUzQlx1NEVCQVx1NTg2Qlx1MzAwMlxyXG4gICAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICAgKi9cclxuICAgIHN0YXJ0KCk6IHZvaWQge1xyXG4gICAgICBjb25zdCB7IGVuZHBvaW50IH0gPSByZXNvbHZlRW5kcG9pbnQoKVxyXG4gICAgICBpZiAoZW5kcG9pbnQuaHR0cFVybCB8fCBlbmRwb2ludC53c1VybCkge1xyXG4gICAgICAgIHdhbnRlZCA9IHRydWVcclxuICAgICAgICBvbmVib3Quc3RhcnQoKVxyXG4gICAgICB9IGVsc2Uge1xyXG4gICAgICAgIGxvZy5pbmZvKCdcdThGRDhcdTZDQTFcdTY3MDkgT25lQm90IFx1NTczMFx1NTc0MFx1RkYwQ1x1N0I0OVx1NUY4NVx1NTcyOFx1OTc2Mlx1Njc3Rlx1OTFDQ1x1OTE0RFx1N0Y2RScpXHJcbiAgICAgIH1cclxuICAgIH0sXHJcbiAgICBzdG9wKCk6IHZvaWQge1xyXG4gICAgICBvbmVib3Quc3RvcCgpXHJcbiAgICB9LFxyXG4gICAgc3RhdHVzLFxyXG4gICAgY29uZmlnKCk6IHsgb2s6IHRydWU7IGNvbmZpZzogTHVtYUNvbmZpZzsgY29uZmlnRmlsZTogc3RyaW5nIH0ge1xyXG4gICAgICByZXR1cm4geyBvazogdHJ1ZSwgY29uZmlnOiBjZmcsIGNvbmZpZ0ZpbGU6IGNvbmZpZ0ZpbGUoKSB9XHJcbiAgICB9LFxyXG4gICAgc2F2ZSxcclxuICAgIGNvbm5lY3QsXHJcbiAgICBkaXNjb25uZWN0LFxyXG4gICAgbG9ncyhsaW1pdCA9IDIwMCk6IHsgb2s6IHRydWU7IGxvZ3M6IExvZ0VudHJ5W10gfSB7XHJcbiAgICAgIHJldHVybiB7IG9rOiB0cnVlLCBsb2dzOiBsb2dnZXIucmVjZW50KGxpbWl0KSB9XHJcbiAgICB9LFxyXG4gIH1cclxufVxyXG4iLCAiLy8gTHVtYSBcdTAwQjcgXHU5NzYyXHU2NzdGIEhUVFAgXHU1QzQyXHVGRjFBXHU2MjhBIC9sdW1hL2FwaS8qIFx1NzY4NFx1OERFRlx1NzUzMVx1NjMwMlx1NTIzMFx1NUJCRlx1NEUzQiB3ZWJTZXJ2ZXIgXHU0RTBBXHUzMDAyXHJcbi8vXHJcbi8vIFx1NTIwNlx1NUM0Mlx1RkYxQVx1OEZEOVx1OTFDQ1x1NTNFQVx1NTA1QVx1MzAwQ0hUVFAgXHU4QkVEXHU0RTQ5XHUzMDBEXHUyMDE0XHUyMDE0XHU4QkZCXHU4QkY3XHU2QzQyXHU0RjUzXHUzMDAxXHU2MkZDIEpTT04gXHU1NENEXHU1RTk0XHUzMDAxXHU1MzA1XHU1RjAyXHU1RTM4XHUzMDAxXHU4OUUzXHU2NzkwXHU2N0U1XHU4QkUyXHU1M0MyXHU2NTcwXHVGRjFCXHJcbi8vIFx1NEUxQVx1NTJBMVx1NTIyNFx1NjVBRFx1NTE2OFx1OTBFOFx1OEY2Q1x1NTNEMVx1N0VEOSBob3N0L2NvbnRyb2wudHNcdTMwMDJcdTYyNDBcdTRFRTVcdTUyQTBcdTRFMDBcdTY3NjFcdTY1QjBcdTYzQTVcdTUzRTNcdTY1RjZcdUZGMENcdTUzRUFcdTk3MDBcdTg5ODFcdTU3MjggY29udHJvbCBcdTUyQTBcdTRFMDBcdTRFMkFcdTY1QjlcdTZDRDVcdTMwMDJcclxuXHJcbmltcG9ydCB0eXBlIHsgRGlzcG9zYWJsZSwgSHR0cFJlcXVlc3QsIEh0dHBSZXNwb25zZSwgV2ViU2VydmVyU2VydmljZSB9IGZyb20gJy4uL3R5cGVzL2hvc3QtY29udGV4dC5qcydcclxuaW1wb3J0IHsgcmVkYWN0IH0gZnJvbSAnLi4vY29yZS9yZWRhY3QuanMnXHJcbmltcG9ydCB0eXBlIHsgTHVtYUNvbnRyb2wgfSBmcm9tICcuL2NvbnRyb2wuanMnXHJcblxyXG4vKiogXHU0RTAwXHU2NzYxXHU4REVGXHU3NTMxXHU3Njg0XHU1OTA0XHU3NDA2XHU1MUZEXHU2NTcwXHVGRjFBXHU4RkQ0XHU1NkRFXHU3Njg0XHU1QkY5XHU4QzYxXHU0RjFBXHU4OEFCXHU1RThGXHU1MjE3XHU1MzE2XHU2MjEwIEpTT05cdTMwMDIgKi9cclxudHlwZSBIYW5kbGVyID0gKHJlcTogSHR0cFJlcXVlc3QsIHJlczogSHR0cFJlc3BvbnNlKSA9PiB1bmtub3duIHwgUHJvbWlzZTx1bmtub3duPlxyXG5cclxuLyoqIFx1NkNFOFx1NTE4Q1x1OERFRlx1NzUzMVx1OTcwMFx1ODk4MVx1NzY4NFx1NEY5RFx1OEQ1Nlx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIFJlZ2lzdGVyUm91dGVzT3B0aW9ucyB7XHJcbiAgLyoqIFx1NUJCRlx1NEUzQlx1NjNEMFx1NEY5Qlx1NzY4NFx1OTc2Mlx1Njc3RiBIVFRQIFx1NjcwRFx1NTJBMVx1MzAwMiAqL1xyXG4gIHdlYlNlcnZlcjogV2ViU2VydmVyU2VydmljZVxyXG4gIC8qKiBcdTVCQkZcdTRFM0JcdTc1MUZcdTU0N0RcdTU0NjhcdTY3MUZcdTZDRThcdTUxOENcdTU2NjhcdUZGMDhjdHguZWZmZWN0XHVGRjA5XHVGRjBDXHU3NTI4XHU2NzY1XHU1NzI4XHU2M0QyXHU0RUY2XHU1Mzc4XHU4RjdEXHU2NUY2XHU2NDU4XHU2Mzg5XHU4REVGXHU3NTMxXHUzMDAyICovXHJcbiAgZWZmZWN0KGluc3RhbGw6ICgpID0+IERpc3Bvc2FibGUgfCB2b2lkLCBsYWJlbD86IHN0cmluZyk6IHZvaWRcclxuICAvKiogXHU2M0E1XHU1M0UzXHU1MjREXHU3RjAwXHVGRjBDXHU0RjhCXHU1OTgyIC9sdW1hL2FwaVx1MzAwMiAqL1xyXG4gIHByZWZpeDogc3RyaW5nXHJcbiAgLyoqIFx1OEZERVx1NjNBNVx1NjNBN1x1NTIzNlx1OTc2Mlx1MzAwMiAqL1xyXG4gIGNvbnRyb2w6IEx1bWFDb250cm9sXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTZDRThcdTUxOENcdTUxNjhcdTkwRThcdTk3NjJcdTY3N0ZcdTYzQTVcdTUzRTNcdTMwMDJcclxuICogQHBhcmFtIG9wdGlvbnMgXHU4OUMxIFJlZ2lzdGVyUm91dGVzT3B0aW9uc1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTY1RTBcdUZGMDhcdThERUZcdTc1MzFcdTk2OEZcdTYzRDJcdTRFRjZcdTc1MUZcdTU0N0RcdTU0NjhcdTY3MUZcdTgxRUFcdTUyQThcdTZDRThcdTk1MDBcdUZGMDlcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiByZWdpc3RlclJvdXRlcyhvcHRpb25zOiBSZWdpc3RlclJvdXRlc09wdGlvbnMpOiB2b2lkIHtcclxuICBjb25zdCB7IHdlYlNlcnZlciwgZWZmZWN0LCBwcmVmaXgsIGNvbnRyb2wgfSA9IG9wdGlvbnNcclxuXHJcbiAgLyoqXHJcbiAgICogXHU4RkQ0XHU1NkRFIEpTT04gXHU1NENEXHU1RTk0XHUzMDAyXHJcbiAgICogQHBhcmFtIHJlcyBcdTU0Q0RcdTVFOTRcdTVCRjlcdThDNjFcdTMwMDJcclxuICAgKiBAcGFyYW0gY29kZSBIVFRQIFx1NzJCNlx1NjAwMVx1NzgwMVx1MzAwMlxyXG4gICAqIEBwYXJhbSBib2R5IFx1NTRDRFx1NUU5NFx1NEY1M1x1RkYwOFx1ODFFQVx1NTJBOCBKU09OIFx1NUU4Rlx1NTIxN1x1NTMxNlx1RkYwOVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIHNlbmQocmVzOiBIdHRwUmVzcG9uc2UsIGNvZGU6IG51bWJlciwgYm9keTogdW5rbm93bik6IHZvaWQge1xyXG4gICAgdHJ5IHtcclxuICAgICAgcmVzLnN0YXR1c0NvZGUgPSBjb2RlXHJcbiAgICAgIHJlcy5zZXRIZWFkZXI/LignY29udGVudC10eXBlJywgJ2FwcGxpY2F0aW9uL2pzb247IGNoYXJzZXQ9dXRmLTgnKVxyXG4gICAgICByZXMuc2V0SGVhZGVyPy4oJ2NhY2hlLWNvbnRyb2wnLCAnbm8tc3RvcmUnKVxyXG4gICAgICByZXMuZW5kPy4oSlNPTi5zdHJpbmdpZnkoYm9keSkpXHJcbiAgICB9IGNhdGNoIHtcclxuICAgICAgLy8gXHU4RkRFXHU2M0E1XHU1REYyXHU3RUNGXHU2NUFEXHU0RTg2XHVGRjBDXHU1MTk5XHU0RTBEXHU4RkRCXHU1M0JCXHU1QzMxXHU3Qjk3XHU0RTg2XHJcbiAgICB9XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdThCRkJcdTVCOENcdTY1NzRcdTRFMkFcdThCRjdcdTZDNDJcdTRGNTNcdTVFNzZcdTg5RTNcdTY3OTBcdTYyMTAgSlNPTlx1RkYxQlx1ODlFM1x1Njc5MFx1NTkzMVx1OEQyNVx1N0VEOVx1N0E3QVx1NUJGOVx1OEM2MVx1MzAwMlxyXG4gICAqIEBwYXJhbSByZXEgXHU4QkY3XHU2QzQyXHU1QkY5XHU4QzYxXHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU4OUUzXHU2NzkwXHU3RUQzXHU2NzlDXHUzMDAyXHJcbiAgICovXHJcbiAgYXN5bmMgZnVuY3Rpb24gcmVhZEJvZHkocmVxOiBIdHRwUmVxdWVzdCk6IFByb21pc2U8dW5rbm93bj4ge1xyXG4gICAgbGV0IHRleHQgPSAnJ1xyXG4gICAgdHJ5IHtcclxuICAgICAgZm9yIGF3YWl0IChjb25zdCBjaHVuayBvZiByZXEpIHRleHQgKz0gdHlwZW9mIGNodW5rID09PSAnc3RyaW5nJyA/IGNodW5rIDogQnVmZmVyLmZyb20oY2h1bmspLnRvU3RyaW5nKCd1dGY4JylcclxuICAgIH0gY2F0Y2gge1xyXG4gICAgICByZXR1cm4ge31cclxuICAgIH1cclxuICAgIHRyeSB7XHJcbiAgICAgIHJldHVybiBKU09OLnBhcnNlKHRleHQgfHwgJ3t9JykgYXMgdW5rbm93blxyXG4gICAgfSBjYXRjaCB7XHJcbiAgICAgIHJldHVybiB7fVxyXG4gICAgfVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU2MjY3XHU4ODRDXHU1OTA0XHU3NDA2XHU1MUZEXHU2NTcwXHU1RTc2XHU2MjhBXHU3RUQzXHU2NzlDXHU1MTk5XHU2MjEwIEpTT05cdUZGMUJcdTVGMDJcdTVFMzhcdTRFNUZcdTUzMDVcdTYyMTAgMjAwICsgb2s6ZmFsc2VcdUZGMDhcdTk3NjJcdTY3N0ZcdTdFREZcdTRFMDBcdTU5MDRcdTc0MDZcdUZGMDlcdTMwMDJcclxuICAgKiBAcGFyYW0gcmVzIFx1NTRDRFx1NUU5NFx1NUJGOVx1OEM2MVx1MzAwMlxyXG4gICAqIEBwYXJhbSBoYW5kbGVyIFx1NTkwNFx1NzQwNlx1NTFGRFx1NjU3MFx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIGFuc3dlcihyZXM6IEh0dHBSZXNwb25zZSwgaGFuZGxlcjogKCkgPT4gdW5rbm93biB8IFByb21pc2U8dW5rbm93bj4pOiBQcm9taXNlPHZvaWQ+IHtcclxuICAgIHRyeSB7XHJcbiAgICAgIGNvbnN0IHJlc3VsdCA9IGF3YWl0IGhhbmRsZXIoKVxyXG4gICAgICBpZiAocmVzdWx0ICE9PSB1bmRlZmluZWQpIHNlbmQocmVzLCAyMDAsIHJlc3VsdClcclxuICAgIH0gY2F0Y2ggKGVycm9yKSB7XHJcbiAgICAgIHNlbmQocmVzLCAyMDAsIHsgb2s6IGZhbHNlLCBtZXNzYWdlOiByZWRhY3QoKGVycm9yIGFzIEVycm9yKT8ubWVzc2FnZSA/PyBTdHJpbmcoZXJyb3IpKSB9KVxyXG4gICAgfVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU2Q0U4XHU1MThDXHU0RTAwXHU2NzYxXHU3Q0JFXHU3ODZFXHU4REVGXHU1Rjg0XHU3Njg0XHU5NzYyXHU2NzdGXHU2M0E1XHU1M0UzXHVGRjBDXHU2M0QyXHU0RUY2XHU1Mzc4XHU4RjdEXHU2NUY2XHU4MUVBXHU1MkE4XHU2NDU4XHU2Mzg5XHUzMDAyXHJcbiAgICogQHBhcmFtIHBhdGggXHU3NkY4XHU1QkY5IHByZWZpeCBcdTc2ODRcdThERUZcdTVGODRcdTMwMDJcclxuICAgKiBAcGFyYW0gaGFuZGxlciBcdTU5MDRcdTc0MDZcdTUxRkRcdTY1NzBcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiByb3V0ZShwYXRoOiBzdHJpbmcsIGhhbmRsZXI6IEhhbmRsZXIpOiB2b2lkIHtcclxuICAgIGVmZmVjdChcclxuICAgICAgKCkgPT5cclxuICAgICAgICB3ZWJTZXJ2ZXIucmVnaXN0ZXIoe1xyXG4gICAgICAgICAga2luZDogJ2V4YWN0JyxcclxuICAgICAgICAgIHBhdGg6IHByZWZpeCArIHBhdGgsXHJcbiAgICAgICAgICBoYW5kbGVyOiAocmVxLCByZXMpID0+IHtcclxuICAgICAgICAgICAgdm9pZCBhbnN3ZXIocmVzLCAoKSA9PiBoYW5kbGVyKHJlcSwgcmVzKSlcclxuICAgICAgICAgIH0sXHJcbiAgICAgICAgfSksXHJcbiAgICAgIGBsdW1hOiBcdThERUZcdTc1MzEgJHtwYXRofWAsXHJcbiAgICApXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTRFQ0VcdTY3RTVcdThCRTJcdTRFMzJcdTkxQ0NcdTUzRDZcdTY1RTVcdTVGRDdcdTY3NjFcdTY1NzBcdUZGMDgxXHUyMDEzNTAwXHVGRjBDXHU5RUQ4XHU4QkE0IDIwMFx1RkYwOVx1MzAwMlxyXG4gICAqIEBwYXJhbSByZXEgXHU4QkY3XHU2QzQyXHU1QkY5XHU4QzYxXHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU1NDA4XHU2Q0Q1XHU2NzYxXHU2NTcwXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gbG9nTGltaXQocmVxOiBIdHRwUmVxdWVzdCk6IG51bWJlciB7XHJcbiAgICB0cnkge1xyXG4gICAgICBjb25zdCBxdWVyeSA9IG5ldyBVUkwocmVxLnVybCA/PyAnLycsICdodHRwOi8veCcpLnNlYXJjaFBhcmFtcy5nZXQoJ2xpbWl0JylcclxuICAgICAgaWYgKHF1ZXJ5KSByZXR1cm4gTWF0aC5tYXgoMSwgTWF0aC5taW4oNTAwLCBOdW1iZXIocXVlcnkpIHx8IDIwMCkpXHJcbiAgICB9IGNhdGNoIHtcclxuICAgICAgLy8gVVJMIFx1NEUwRFx1NTQwOFx1NkNENVx1NUMzMVx1NzUyOFx1OUVEOFx1OEJBNFx1Njc2MVx1NjU3MFxyXG4gICAgfVxyXG4gICAgcmV0dXJuIDIwMFxyXG4gIH1cclxuXHJcbiAgcm91dGUoJy9zdGF0dXMnLCAoKSA9PiBjb250cm9sLnN0YXR1cygpKVxyXG5cclxuICByb3V0ZSgnL2NvbmZpZycsIGFzeW5jIChyZXEpID0+IHtcclxuICAgIC8vIEdFVCBcdThCRkJcdTkxNERcdTdGNkVcdUZGMENQT1NUIFx1NUI1OFx1OTE0RFx1N0Y2RVx1RkYwOFx1NTQyQiB0b2tlblx1RkYwQ1x1NjcyQ1x1NjczQVx1OTc2Mlx1Njc3Rlx1ODFFQVx1NURGMVx1NzUyOFx1RkYwOVxyXG4gICAgaWYgKHJlcS5tZXRob2QgIT09ICdQT1NUJykgcmV0dXJuIGNvbnRyb2wuY29uZmlnKClcclxuICAgIHJldHVybiBjb250cm9sLnNhdmUoYXdhaXQgcmVhZEJvZHkocmVxKSlcclxuICB9KVxyXG5cclxuICByb3V0ZSgnL2Nvbm5lY3QnLCAoKSA9PiBjb250cm9sLmNvbm5lY3QoKSlcclxuXHJcbiAgcm91dGUoJy9kaXNjb25uZWN0JywgKCkgPT4gY29udHJvbC5kaXNjb25uZWN0KCkpXHJcblxyXG4gIHJvdXRlKCcvbG9ncycsIChyZXEpID0+IGNvbnRyb2wubG9ncyhsb2dMaW1pdChyZXEpKSlcclxufVxyXG4iLCAiLy8gTHVtYSBcdTAwQjcgXHU1QkJGXHU0RTNCXHU1MzRBXHU4RkI5XHVGRjA4RFNIIFx1NjNEMlx1NEVGNlx1NTE2NVx1NTNFM1x1RkYwOVxyXG4vL1xyXG4vLyBcdTUzRUFcdTUwNUFcdTg4QzVcdTkxNERcdUZGMUFcdTVFRkFcdTY1RTVcdTVGRDdcdTU2NjggXHUyMTkyIFx1NUVGQVx1OEZERVx1NjNBNVx1NjNBN1x1NTIzNlx1OTc2MiBcdTIxOTIgXHU2MzAyXHU5NzYyXHU2NzdGXHU4REVGXHU3NTMxIFx1MjE5MiBcdTYzQTVcdTYzRDJcdTRFRjZcdTc1MUZcdTU0N0RcdTU0NjhcdTY3MUZcdTMwMDJcclxuLy8gXHU1MTc3XHU0RjUzXHU1MjA2XHU1QzQyXHVGRjFBXHJcbi8vICAgLSBob3N0L2NvbnRyb2wudHNcdUZGMUFcdThGREVcdTYzQTVcdTcyQjZcdTYwMDFcdTY3M0FcdTMwMDFcdTU3MzBcdTU3NDBcdTg5RTNcdTY3OTBcdTMwMDFcdTc2N0JcdTVGNTVcdTY4MzhcdTVCRjlcdTMwMDFcdTcyQjZcdTYwMDFcdTVGRUJcdTcxNjdcdUZGMDhcdTRFMERcdThCQTQgSFRUUFx1RkYwOVxyXG4vLyAgIC0gaG9zdC9yb3V0ZXMudHNcdUZGMUEvbHVtYS9hcGkvKiBcdTc2ODQgSFRUUCBcdThCRURcdTRFNDlcdUZGMDhcdTRFMERcdTUwNUFcdTRFMUFcdTUyQTFcdTUyMjRcdTY1QURcdUZGMDlcclxuLy8gICAtIG9uZWJvdC9cdUZGMUFPbmVCb3QgdjExIFx1NTM0Rlx1OEJBRVx1RkYxQmNvcmUvXHVGRjFBXHU5MTREXHU3RjZFXHU0RTBFXHU4NDNEXHU3NkQ4XHJcbi8vIFx1OEZEOFx1NkNBMVx1NTA1QVx1NzY4NFx1RkYxQVx1ODA0QVx1NTkyOVx1NEUyRFx1NjdBMlx1RkYwOGNoYXQvXHVGRjA5XHUzMDAxU25vd0x1bWEgXHU4RkRCXHU3QTBCXHU3QkExXHU3NDA2XHVGRjA4b25lYm90L3Nub3dsdW1hL21hbmFnZXIudHNcdUZGMDlcdTMwMDFcdTUzRDFcdTZEODhcdTYwNkZcdTMwMDJcclxuLy9cclxuLy8gXHU2Q0U4XHU2MTBGXHVGRjFBXHU4RkQ5XHU0RTJBXHU2NTg3XHU0RUY2XHU2NjJGIFR5cGVTY3JpcHQgXHU2RTkwXHU3ODAxXHVGRjBDRFNIIFx1NUI5RVx1OTY0NVx1NTJBMFx1OEY3RFx1NzY4NFx1NjYyRiBzY3JpcHRzL2J1aWxkLWhvc3QubWpzIFx1NjI1M1x1NTFGQVx1Njc2NVx1NzY4NCBkaXN0L2hvc3QuanNcdTMwMDJcclxuLy8gXHU2NTM5XHU1QjhDXHU1RkM1XHU5ODdCIGBucG0gcnVuIGJ1aWxkOmhvc3RgIFx1NUU3Nlx1OTFDRFx1NTQyRiBEU0hcdTMwMDJcclxuXHJcbmltcG9ydCB7IGNyZWF0ZUxvZ2dlciB9IGZyb20gJy4vY29yZS9sb2dnZXIuanMnXHJcbmltcG9ydCB7IGNyZWF0ZUNvbnRyb2wgfSBmcm9tICcuL2hvc3QvY29udHJvbC5qcydcclxuaW1wb3J0IHsgcmVnaXN0ZXJSb3V0ZXMgfSBmcm9tICcuL2hvc3Qvcm91dGVzLmpzJ1xyXG5pbXBvcnQgdHlwZSB7IEhvc3RDb250ZXh0IH0gZnJvbSAnLi90eXBlcy9ob3N0LWNvbnRleHQuanMnXHJcblxyXG4vKiogXHU2M0QyXHU0RUY2XHU1NDBEXHVGRjFBXHU0RTBFIGNvcmRpcy5wYXRjaC55bWwgXHU5MUNDXHU3Njg0IGlkIFx1NEUwMFx1ODFGNFx1RkYwQ1x1NjVFNVx1NUZEN1x1NTQ4Q1x1OTc2Mlx1Njc3Rlx1OTFDQ1x1OTBGRFx1NjMwOVx1OEZEOVx1NEUyQVx1NTQwRFx1NUI1N1x1NjI3RVx1NUI4M1x1MzAwMiAqL1xyXG5leHBvcnQgY29uc3QgbmFtZSA9ICdsdW1hJ1xyXG5cclxuLyoqIFx1OTcwMFx1ODk4MVx1NzY4NFx1NUJCRlx1NEUzQlx1NjcwRFx1NTJBMVx1RkYxQVx1OTc2Mlx1Njc3Rlx1NjNBNVx1NTNFM1x1ODk4MVx1NzUyOCB3ZWJTZXJ2ZXJcdUZGMUJcdTZDQTFcdTY3MDlcdTVCODNcdTVDMzFcdTUzRUFcdThERDFcdTU0MEVcdTUzRjBcdThGREVcdTYzQTVcdTMwMDIgKi9cclxuZXhwb3J0IGNvbnN0IGluamVjdCA9IFsnd2ViU2VydmVyJ11cclxuXHJcbi8qKiBcdTk3NjJcdTY3N0ZcdTYzQTVcdTUzRTNcdTUyNERcdTdGMDBcdUZGMENcdTdGNTFcdTk4NzVcdTUzNEFcdThGQjlcdTUxOTlcdTZCN0JcdTU0MENcdTRFMDBcdTRFMkFcdTUwM0NcdTMwMDIgKi9cclxuY29uc3QgUFJFRklYID0gJy9sdW1hL2FwaSdcclxuXHJcbi8qKlxyXG4gKiBcdTYzRDJcdTRFRjZcdTYzMDJcdThGN0RcdTUxNjVcdTUzRTNcdUZGMENcdTc1MzEgRFNIIFx1NTcyOFx1NkZDMFx1NkQzQlx1OEJFNVx1NjNEMlx1NEVGNlx1NjVGNlx1OEMwM1x1NzUyOFx1MzAwMlxyXG4gKiBAcGFyYW0gY3R4IERTSCBcdTVCQkZcdTRFM0JcdTRFMEFcdTRFMEJcdTY1ODdcdUZGMDhcdTc1MjhcdTUyMzBcdTc2ODRcdTY3MERcdTUyQTFcdTg5QzEgc3JjL3R5cGVzL2hvc3QtY29udGV4dC50c1x1RkYwOVx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIGFwcGx5KGN0eDogSG9zdENvbnRleHQpOiB2b2lkIHtcclxuICBjb25zdCBsb2dnZXIgPSBjcmVhdGVMb2dnZXIoeyBkc2g6IGN0eCB9KVxyXG4gIGNvbnN0IGxvZyA9IGxvZ2dlci5jaGlsZCgnY29yZScpXHJcbiAgY29uc3QgY29udHJvbCA9IGNyZWF0ZUNvbnRyb2wobG9nZ2VyKVxyXG5cclxuICBjb25zdCB3ZWJTZXJ2ZXIgPSBjdHgud2ViU2VydmVyXHJcbiAgaWYgKCF3ZWJTZXJ2ZXIpIHtcclxuICAgIGxvZy53YXJuKCdcdTVCQkZcdTRFM0JcdTZDQTFcdTY3MDkgd2ViU2VydmVyIFx1NjcwRFx1NTJBMVx1RkYwQ1x1OTc2Mlx1Njc3Rlx1NjNBNVx1NTNFM1x1NEUwRFx1NkNFOFx1NTE4Q1x1RkYwOFx1NTQwRVx1NTNGMFx1OEZERVx1NjNBNVx1NzE2N1x1NUUzOFx1RkYwOScpXHJcbiAgfSBlbHNlIHtcclxuICAgIHJlZ2lzdGVyUm91dGVzKHtcclxuICAgICAgd2ViU2VydmVyLFxyXG4gICAgICBlZmZlY3Q6IChpbnN0YWxsLCBsYWJlbCkgPT4gY3R4LmVmZmVjdChpbnN0YWxsLCBsYWJlbCksXHJcbiAgICAgIHByZWZpeDogUFJFRklYLFxyXG4gICAgICBjb250cm9sLFxyXG4gICAgfSlcclxuICB9XHJcblxyXG4gIGN0eC5lZmZlY3QoKCkgPT4ge1xyXG4gICAgLy8gXHU0RTBBXHU2QjIxXHU3NTI4XHU4RkM3XHU3Njg0XHU5MTREXHU3RjZFXHU5MUNDXHU1REYyXHU3RUNGXHU2NzA5XHU1NzMwXHU1NzQwXHVGRjFBXHU2M0QyXHU0RUY2XHU0RTAwXHU1NDJGXHU1MkE4XHU1QzMxXHU2M0E1XHU3NzQwXHU4RkRFXHVGRjA4XHU2Q0ExXHU2NzA5XHU1NzMwXHU1NzQwXHU1QzMxXHU3QjQ5XHU0RTNCXHU0RUJBXHU1NzI4XHU5NzYyXHU2NzdGXHU5MUNDXHU1ODZCXHVGRjA5XHJcbiAgICBjb250cm9sLnN0YXJ0KClcclxuICAgIHJldHVybiAoKSA9PiB7XHJcbiAgICAgIGNvbnRyb2wuc3RvcCgpXHJcbiAgICB9XHJcbiAgfSwgJ2x1bWE6IFFRIFx1N0Y1MVx1NTE3M1x1OEZERVx1NjNBNScpXHJcbn1cclxuIl0sCiAgIm1hcHBpbmdzIjogIjtBQUtBLFNBQVMsZ0JBQWdCLGFBQWEsVUFBVSxrQkFBa0I7QUFDbEUsU0FBUyxRQUFBQSxhQUFZOzs7QUNEckIsU0FBUyxZQUFZLFdBQVcsY0FBYyxZQUFZLHFCQUFxQjtBQUMvRSxTQUFTLGVBQWU7QUFDeEIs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UTtBQUNyQixlQUFLLE9BQU8sS0FBSyxNQUFNLFFBQVEsS0FBSyxHQUFHLENBQUM7QUFBQSxRQUMxQztBQUFBLE1BQ0YsQ0FBQztBQUFBLE1BQ0gsc0JBQVksSUFBSTtBQUFBLElBQ2xCO0FBQUEsRUFDRjtBQU9BLFdBQVMsU0FBUyxLQUEwQjtBQUMxQyxRQUFJO0FBQ0YsWUFBTSxRQUFRLElBQUksSUFBSSxJQUFJLE9BQU8sS0FBSyxVQUFVLEVBQUUsYUFBYSxJQUFJLE9BQU87QUFDMUUsVUFBSSxNQUFPLFFBQU8sS0FBSyxJQUFJLEdBQUcsS0FBSyxJQUFJLEtBQUssT0FBTyxLQUFLLEtBQUssR0FBRyxDQUFDO0FBQUEsSUFDbkUsUUFBUTtBQUFBLElBRVI7QUFDQSxXQUFPO0FBQUEsRUFDVDtBQUVBLFFBQU0sV0FBVyxNQUFNLFFBQVEsT0FBTyxDQUFDO0FBRXZDLFFBQU0sV0FBVyxPQUFPLFFBQVE7QUFFOUIsUUFBSSxJQUFJLFdBQVcsT0FBUSxRQUFPLFFBQVEsT0FBTztBQUNqRCxXQUFPLFFBQVEsS0FBSyxNQUFNLFNBQVMsR0FBRyxDQUFDO0FBQUEsRUFDekMsQ0FBQztBQUVELFFBQU0sWUFBWSxNQUFNLFFBQVEsUUFBUSxDQUFDO0FBRXpDLFFBQU0sZUFBZSxNQUFNLFFBQVEsV0FBVyxDQUFDO0FBRS9DLFFBQU0sU0FBUyxDQUFDLFFBQVEsUUFBUSxLQUFLLFNBQVMsR0FBRyxDQUFDLENBQUM7QUFDckQ7OztBQ2xITyxJQUFNLE9BQU87QUFHYixJQUFNLFNBQVMsQ0FBQyxXQUFXO0FBR2xDLElBQU0sU0FBUztBQU1SLFNBQVMsTUFBTSxLQUF3QjtBQUM1QyxRQUFNLFNBQVMsYUFBYSxFQUFFLEtBQUssSUFBSSxDQUFDO0FBQ3hDLFFBQU0sTUFBTSxPQUFPLE1BQU0sTUFBTTtBQUMvQixRQUFNLFVBQVUsY0FBYyxNQUFNO0FBRXBDLFFBQU0sWUFBWSxJQUFJO0FBQ3RCLE1BQUksQ0FBQyxXQUFXO0FBQ2QsUUFBSSxLQUFLLGlKQUFtQztBQUFBLEVBQzlDLE9BQU87QUFDTCxtQkFBZTtBQUFBLE1BQ2I7QUFBQSxNQUNBLFFBQVEsQ0FBQyxTQUFTLFVBQVUsSUFBSSxPQUFPLFNBQVMsS0FBSztBQUFBLE1BQ3JELFFBQVE7QUFBQSxNQUNSO0FBQUEsSUFDRixDQUFDO0FBQUEsRUFDSDtBQUVBLE1BQUksT0FBTyxNQUFNO0FBRWYsWUFBUSxNQUFNO0FBQ2QsV0FBTyxNQUFNO0FBQ1gsY0FBUSxLQUFLO0FBQUEsSUFDZjtBQUFBLEVBQ0YsR0FBRyxtQ0FBZTtBQUNwQjsiLAogICJuYW1lcyI6IFsiam9pbiIsICJuYW1lIiwgImpvaW4iLCAibmFtZSIsICJleGlzdHNTeW5jIiwgInJlYWRGaWxlU3luYyIsICJqb2luIiwgInJlYWRGaWxlU3luYyIsICJqb2luIiwgImV4aXN0c1N5bmMiXQp9Cg==
