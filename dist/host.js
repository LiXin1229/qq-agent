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

// src/delivery/delivery.ts
import { appendFileSync as appendFileSync2, mkdirSync as mkdirSync2 } from "node:fs";
import { join as join4 } from "node:path";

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

// src/delivery/policy.ts
import { join as join3 } from "node:path";
var POLICY_FILE = "policy.json";
var DEFAULT_POLICY = {
  masterSwitch: true,
  capabilities: ["group.read", "group.post", "user.dm"],
  rateLimit: { "group.post": "3/hour", "user.dm": "5/hour" }
};
function asStringArray(value, fallback) {
  if (!Array.isArray(value)) return [...fallback];
  return value.filter((item) => typeof item === "string").map((item) => item.trim()).filter((item) => item !== "");
}
function asRateLimit(value, fallback) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return { ...fallback };
  const out = {};
  for (const [key, rule] of Object.entries(value)) {
    if (typeof rule === "string" && rule.trim() !== "") out[key.trim()] = rule.trim();
  }
  return out;
}
function normalizePolicy(raw) {
  const src = raw && typeof raw === "object" ? raw : {};
  return {
    masterSwitch: typeof src.masterSwitch === "boolean" ? src.masterSwitch : DEFAULT_POLICY.masterSwitch,
    capabilities: asStringArray(src.capabilities, DEFAULT_POLICY.capabilities),
    rateLimit: asRateLimit(src.rateLimit, DEFAULT_POLICY.rateLimit)
  };
}
function createPolicyStore(options) {
  const file = join3(options.dataDir, POLICY_FILE);
  return {
    file,
    current() {
      return normalizePolicy(readJson(file, null));
    }
  };
}

// src/delivery/delivery.ts
var CHECK_ORDER = [
  "target",
  "access",
  "masterSwitch",
  "capability",
  "endpoint",
  "rateLimit",
  "send"
];
var RATE_UNITS = {
  minute: 6e4,
  hour: 36e5,
  day: 864e5,
  \u5206\u949F: 6e4,
  \u5C0F\u65F6: 36e5,
  \u5929: 864e5
};
function resolveTarget(target) {
  const raw = target.kind === "private" ? target.userId : target.groupId;
  const text = String(raw ?? "").trim();
  if (!/^\d{1,12}$/.test(text)) return null;
  const id = Number(text);
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  return target.kind === "private" ? {
    chatId: `private:${id}`,
    id,
    idField: "user_id",
    action: "send_private_msg",
    capability: "user.dm"
  } : { chatId: `group:${id}`, id, idField: "group_id", action: "send_group_msg", capability: "group.post" };
}
function parseRateRule(rule) {
  const match = /^(\d+)\s*\/\s*([a-z\u4e00-\u9fa5]+)$/i.exec(rule.trim());
  if (!match) return null;
  const max = Number(match[1] ?? "");
  const windowMs = RATE_UNITS[(match[2] ?? "").toLowerCase()];
  if (!Number.isSafeInteger(max) || max <= 0 || windowMs === void 0) return null;
  return { max, windowMs };
}
function describeTarget(target) {
  return target.kind === "private" ? `\u79C1\u804A ${target.userId}` : `\u7FA4 ${target.groupId}`;
}
function createDelivery(options) {
  const now = options.now ?? Date.now;
  const log = options.log;
  const send = options.send ?? callAction;
  const timeoutMs = Math.max(1, options.timeoutMs ?? 5e3);
  const policies = createPolicyStore({ dataDir: options.dataDir });
  const auditFile = join4(options.dataDir, "delivery.jsonl");
  const buckets = /* @__PURE__ */ new Map();
  let seq = 0;
  function recordAudit(entry) {
    try {
      mkdirSync2(options.dataDir, { recursive: true });
      appendFileSync2(auditFile, `${redact(JSON.stringify(entry))}
`, "utf8");
    } catch (error) {
      log?.warn(`\u6295\u9012\u5BA1\u8BA1\u5199\u5165\u5931\u8D25\uFF1A${error instanceof Error ? error.message : String(error)}`);
    }
  }
  function checkRate(capability, rule, at) {
    if (rule === void 0) return { ok: true, detail: "\u672A\u914D\u7F6E\u9650\u9891", limit: null, hits: [] };
    const limit = parseRateRule(rule);
    if (limit === null) return { ok: true, detail: `\u89C4\u5219\u65E0\u6548\uFF1A${rule}\uFF0C\u672A\u9650\u9891`, limit: null, hits: [] };
    const hits = (buckets.get(capability) ?? []).filter((time) => at - time < limit.windowMs);
    buckets.set(capability, hits);
    return {
      ok: hits.length < limit.max,
      detail: `\u5DF2\u7528 ${hits.length}/${limit.max}\uFF08${rule}\uFF09`,
      limit,
      hits
    };
  }
  async function deliver(request) {
    const at = now();
    seq += 1;
    const auditId = `dlv_${at}_${seq}`;
    const checks = /* @__PURE__ */ new Map();
    let action = null;
    let capability = null;
    const mark = (name2, status, detail) => {
      checks.set(name2, { name: name2, status, detail });
    };
    const finish = (status, message, extra = {}) => {
      const list = CHECK_ORDER.map(
        (name2) => checks.get(name2) ?? { name: name2, status: "skip", detail: "\u672A\u6267\u884C\uFF08\u524D\u5E8F\u672A\u901A\u8FC7\uFF09" }
      );
      const entry = {
        at,
        id: auditId,
        who: request.origin,
        why: request.reason ?? "",
        target: request.target,
        action,
        capability,
        content: request.text,
        checks: list,
        result: status,
        ...extra
      };
      recordAudit(entry);
      if (status === "sent") log?.info(`\u6295\u9012\u6210\u529F\uFF1A${request.origin} \u2192 ${describeTarget(request.target)}`);
      else log?.warn(`\u6295\u9012\u672A\u53D1\u51FA\uFF08${status}\uFF09\uFF1A${describeTarget(request.target)}\uFF1B${message}`);
      return {
        ok: status === "sent",
        status,
        message,
        action,
        capability,
        auditId,
        checks: list,
        ...extra.retcode === void 0 ? {} : { retcode: extra.retcode }
      };
    };
    const resolved = resolveTarget(request.target);
    if (resolved === null) {
      mark("target", "fail", `\u76EE\u6807\u4E0D\u5408\u6CD5\uFF1A${describeTarget(request.target)}`);
      return finish("blocked", "\u6295\u9012\u76EE\u6807\u4E0D\u5408\u6CD5\uFF1AQQ \u53F7 / \u7FA4\u53F7\u8981\u662F\u6B63\u6574\u6570");
    }
    action = resolved.action;
    capability = resolved.capability;
    mark("target", "pass", describeTarget(request.target));
    const access = options.access?.();
    const isOwner = access !== void 0 && access.ownerChatId() === resolved.chatId;
    if (access === void 0) {
      mark("access", "skip", "\u672A\u63A5\u5165\u6743\u9650\u8868\uFF08\u5355\u6D4B / \u964D\u7EA7\u8DEF\u5F84\uFF09");
    } else if (!access.canWrite(resolved.chatId)) {
      mark("access", "fail", `${resolved.chatId} \u65E0\u5199\u6743\u9650`);
      return finish("blocked", `\u4F1A\u8BDD\u672A\u6388\u6743\u5199\u5165\uFF1A${resolved.chatId}`);
    } else {
      mark("access", "pass", isOwner ? `${resolved.chatId}\uFF08\u4E3B\u4EBA\u901A\u9053\uFF0C\u6052\u53EF\u5199\uFF09` : resolved.chatId);
    }
    const policy = policies.current();
    if (!policy.masterSwitch) {
      mark("masterSwitch", "fail", "\u603B\u5F00\u5173\u5173\u95ED");
      return finish("blocked", "\u603B\u5F00\u5173\u5173\u95ED\uFF1A\u672C\u6B21\u53EA\u5199\u5BA1\u8BA1\uFF0C\u6CA1\u6709\u53D1\u51FA");
    }
    mark("masterSwitch", "pass", "\u5F00\u542F");
    if (!policy.capabilities.includes(capability)) {
      mark("capability", "fail", `\u7F3A\u5C11 ${capability}`);
      return finish("blocked", `\u7F3A\u5C11\u6295\u9012\u80FD\u529B\uFF1A${capability}`);
    }
    mark("capability", "pass", capability);
    const endpoint = options.endpoint();
    if (!endpoint.httpUrl) {
      mark("endpoint", "fail", "\u6CA1\u6709 OneBot HTTP \u5730\u5740");
      return finish("failed", "SnowLuma \u914D\u7F6E\u91CC\u6CA1\u8BFB\u5230 OneBot HTTP \u5730\u5740\uFF1A\u5728 SnowLuma \u63A7\u5236\u53F0\u91CC\u7ED9\u5B83\u5F00\u4E00\u4E2A HTTP \u670D\u52A1");
    }
    mark("endpoint", "pass", endpoint.httpUrl);
    if (isOwner) {
      mark("rateLimit", "pass", "\u4E3B\u4EBA\u901A\u9053\u514D\u9650\u9891");
    } else {
      const rate = checkRate(capability, policy.rateLimit[capability], at);
      if (!rate.ok) {
        mark("rateLimit", "fail", rate.detail);
        return finish("rate-limited", `\u89E6\u53D1\u9650\u9891\uFF1A${capability} ${policy.rateLimit[capability] ?? ""}\uFF1B\u672C\u6B21\u53EA\u5199\u5BA1\u8BA1`);
      }
      mark("rateLimit", "pass", rate.detail);
      if (rate.limit !== null) buckets.set(capability, [...rate.hits, at]);
    }
    const payload = {
      [resolved.idField]: resolved.id,
      message: request.text,
      auto_escape: true
    };
    let json;
    try {
      json = await send(endpoint, action, payload, timeoutMs);
    } catch (error) {
      const detail = errorDetail(error);
      mark("send", "fail", detail);
      log?.warn(`\u6295\u9012\u8BF7\u6C42\u5931\u8D25\uFF1A${detail}`);
      return finish("failed", `\u6CA1\u8FDE\u4E0A QQ \u7F51\u5173\uFF1A${error instanceof Error ? error.message : String(error)}`);
    }
    const ok = json.status === "ok" || json.retcode === 0;
    const retcode = typeof json.retcode === "number" ? json.retcode : void 0;
    if (!ok) {
      const reason = failText(json);
      mark("send", "fail", `retcode=${String(json.retcode ?? "")} ${reason}`);
      return finish("failed", `\u53D1\u9001\u5931\u8D25\uFF1A${reason}`, {
        ...retcode === void 0 ? {} : { retcode },
        gatewayMessage: reason
      });
    }
    mark("send", "pass", retcode === void 0 ? "\u7F51\u5173\u5DF2\u63A5\u53D7" : `retcode=${retcode}`);
    return finish("sent", "\u6D88\u606F\u5DF2\u53D1\u51FA", retcode === void 0 ? {} : { retcode });
  }
  return { deliver, policyFile: policies.file, auditFile };
}

// src/onebot/snowluma/detect.ts
import net from "node:net";
import { existsSync as existsSync2, readFileSync as readFileSync2 } from "node:fs";
import { join as join5 } from "node:path";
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
  const entry = join5(target, "index.mjs");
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
  const nodeExe = join5(target, "node.exe");
  const release = readJsonSafe(join5(target, "release.json"));
  const pkg = readJsonSafe(join5(target, "package.json"));
  const version = stringAt(release, "version") || stringAt(pkg, "version") || "?";
  return { installed: true, reason: "", dir: target, entry, nodeExe: existsSync2(nodeExe) ? nodeExe : "", version };
}
function readOneBotEndpoint(dir, uin) {
  const cfgDir = join5(String(dir || "").trim(), "config");
  const global = readJsonSafe(join5(cfgDir, "onebot.json"));
  const per = readJsonSafe(join5(cfgDir, `onebot_${String(uin || "").trim()}.json`));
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
import { join as join6 } from "node:path";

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
    const credentialFile = join6(inst.dir, "config", "webui.json");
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
    if (!existsSync3(join6(inst.dir, "config", "webui.json"))) {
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
        unlinkSync2(join6(inst.dir, "config", "webui.json"));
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
function createControl(logger, deps) {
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
  const delivery = createDelivery({
    dataDir: dataDir(),
    endpoint: () => snowlumaEndpoint(),
    access: deps?.access,
    log: logger.child("delivery")
  });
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
    const result = await delivery.deliver({
      target: { kind: "private", userId: owner },
      text: "\u3010Luma \u81EA\u6D4B\u3011\u6536\u5230\u8FD9\u6761\u6D88\u606F\u8BF4\u660E\u673A\u5668\u4EBA\u53F7\u5DF2\u7ECF\u80FD\u6B63\u5E38\u53D1\u6D88\u606F\u4E86\u3002",
      origin: "self-test",
      reason: "\u5411\u5BFC / \u8FDE\u63A5\u9762\u677F\u7684\u81EA\u6D4B\u6D88\u606F"
    });
    if (result.status === "sent") {
      log.info("\u81EA\u6D4B\u6D88\u606F\u5DF2\u53D1\u5230\u7BA1\u7406\u5458 QQ");
      return { ok: true, message: "\u81EA\u6D4B\u6D88\u606F\u5DF2\u53D1\u51FA" };
    }
    log.warn(`\u81EA\u6D4B\u6D88\u606F\u6CA1\u53D1\u51FA\u53BB\uFF1A${result.message}`);
    return { ok: false, message: result.message };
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
    },
    delivery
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
import { join as join7 } from "node:path";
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
  const file = join7(options.dataDir ?? dataDir(), ACCESS_FILE);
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

// src/store/audit.ts
import { appendFileSync as appendFileSync3, mkdirSync as mkdirSync3, readFileSync as readFileSync3 } from "node:fs";
import { join as join8 } from "node:path";
function createAudit(options) {
  const now = options.now ?? Date.now;
  const log = options.log;
  const file = join8(options.dataDir, "audit.jsonl");
  function toLine(entry) {
    return redact(JSON.stringify(entry));
  }
  return {
    record(entry) {
      try {
        mkdirSync3(options.dataDir, { recursive: true });
        appendFileSync3(file, `${toLine({ ...entry, at: now() })}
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
import { join as join9 } from "node:path";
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
  const file = join9(options.dataDir, "cursors.json");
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
  const file = join9(options.dataDir, "gaps.json");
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
  mkdirSync as mkdirSync4,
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
import { join as join10 } from "node:path";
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
  const feedDir = join10(options.dataDir, "feed");
  mkdirSync4(feedDir, { recursive: true });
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
      return readFileSync4(join10(feedDir, name2), "utf8").split("\n");
    } catch {
      return [];
    }
  }
  function ensureTrailingNewline(name2) {
    const path = join10(feedDir, name2);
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
        unlinkSync3(join10(feedDir, name2));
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
      const path = join10(feedDir, name2);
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
          await appendFile(join10(feedDir, `${day}.jsonl`), lines.map((line) => `${line}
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
        const path = join10(feedDir, name2);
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
  const control = createControl(logger, {
    // 会话写权限热表：runtime 在 control 之后创建，这里用惰性取值接上（与 endpoint 同款模式）
    access: () => runtime?.access
  });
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
//# sourceMappingURL=data:application/json;base64,ewogICJ2ZXJzaW9uIjogMywKICAic291cmNlcyI6IFsic3JjL2NvcmUvbG9nZ2VyLnRzIiwgInNyYy9jb3JlL3N0b3JlLnRzIiwgInNyYy9jb3JlL3JlZGFjdC50cyIsICJzcmMvaG9zdC9jb250cm9sLnRzIiwgInNyYy9jb3JlL2NvbmZpZy50cyIsICJzcmMvZGVsaXZlcnkvZGVsaXZlcnkudHMiLCAic3JjL29uZWJvdC9hY3Rpb24udHMiLCAic3JjL2RlbGl2ZXJ5L3BvbGljeS50cyIsICJzcmMvb25lYm90L3Nub3dsdW1hL2RldGVjdC50cyIsICJzcmMvb25lYm90L3Nub3dsdW1hL21hbmFnZXIudHMiLCAic3JjL29uZWJvdC9zbm93bHVtYS93ZWJ1aS50cyIsICJzcmMvaG9zdC9yb3V0ZXMudHMiLCAic3JjL29uZWJvdC9nYXRld2F5LnRzIiwgInNyYy9vbmVib3QvaGlzdG9yeS50cyIsICJzcmMvY29yZS9zdG9yZS9hY2Nlc3MudHMiLCAic3JjL3N0b3JlL2F1ZGl0LnRzIiwgInNyYy9zdG9yZS9iYWNrZmlsbC50cyIsICJzcmMvc3RvcmUvY3Vyc29ycy50cyIsICJzcmMvc3RvcmUvZmVlZC50cyIsICJzcmMvc3RvcmUvaW5ncmVzcy50cyIsICJzcmMvc3RvcmUvcnVudGltZS50cyIsICJzcmMvaG9zdC50cyJdLAogICJzb3VyY2VzQ29udGVudCI6IFsiLy8gTHVtYSBcdTAwQjcgXHU2NUU1XHU1RkQ3XHVGRjFBXHU2MzA5XHU1OTI5XHU1MTk5XHU2NTg3XHU0RUY2ICsgXHU1MTg1XHU1QjU4XHU3M0FGXHU1RjYyXHU3RjEzXHU1MUIyXHU3RUQ5XHU5NzYyXHU2NzdGXHU3NzBCXHUzMDAyXHU2MjQwXHU2NzA5XHU2NTg3XHU2NzJDXHU1MTQ4XHU4MTMxXHU2NTRGXHUzMDAyXHJcbi8vXHJcbi8vIFx1NEUzQVx1NEVDMFx1NEU0OFx1NEUwRFx1NzZGNFx1NjNBNSBjb25zb2xlLmxvZ1x1RkYxQVx1NUJCRlx1NEUzQlx1OEREMVx1NTcyOCBEU0ggXHU3Njg0IE5vZGUgXHU4RkRCXHU3QTBCXHU5MUNDXHVGRjBDXHU5NzYyXHU2NzdGXHU4OTgxXHU4MEZEXHU3NzBCXHU1MjMwXHUzMDBDXHU1MjFBXHU2MjREXHU1M0QxXHU3NTFGXHU0RTg2XHU0RUMwXHU0RTQ4XHUzMDBEXHVGRjBDXHJcbi8vIFx1NjI0MFx1NEVFNVx1NUZDNVx1OTg3Qlx1NzU1OVx1NEUwMFx1NEVGRFx1NTcyOFx1NTE4NVx1NUI1OFx1OTFDQ1x1RkYwQ1x1NzUzMSAvbHVtYS9hcGkvbG9ncyBcdThCRkJcdTUxRkFcdTY3NjVcdTMwMDJcclxuXHJcbmltcG9ydCB7IGFwcGVuZEZpbGVTeW5jLCByZWFkZGlyU3luYywgcm1TeW5jLCBzdGF0U3luYywgdW5saW5rU3luYyB9IGZyb20gJ25vZGU6ZnMnXHJcbmltcG9ydCB7IGpvaW4gfSBmcm9tICdub2RlOnBhdGgnXHJcblxyXG5pbXBvcnQgeyBkYXRhRGlyLCBlbnN1cmVEaXIgfSBmcm9tICcuL3N0b3JlLmpzJ1xyXG5pbXBvcnQgeyByZWRhY3QgfSBmcm9tICcuL3JlZGFjdC5qcydcclxuXHJcbi8qKiBcdTY1RTVcdTVGRDdcdTdFQTdcdTUyMkJcdUZGMDhcdTY1NzBcdTUwM0NcdThEOEFcdTU5MjdcdThEOEFcdTRFMjVcdTkxQ0RcdUZGMENcdTk3NjJcdTY3N0ZcdTYzMDlcdTdFQTdcdTUyMkJcdThGQzdcdTZFRTRcdTY1RjZcdTc1MjhcdUZGMDlcdTMwMDIgKi9cclxuZXhwb3J0IHR5cGUgTG9nTGV2ZWwgPSAnZGVidWcnIHwgJ2luZm8nIHwgJ3dhcm4nIHwgJ2Vycm9yJ1xyXG5cclxuLyoqIFx1NEUwMFx1Njc2MVx1NjVFNVx1NUZEN1x1RkYxQVx1OTc2Mlx1Njc3Rlx1NTM5Rlx1NjgzN1x1NUM1NVx1NzkzQVx1RkYwQ1x1NEUwRFx1NTE4RFx1ODlFM1x1Njc5MFx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIExvZ0VudHJ5IHtcclxuICAvKiogXHU2QkVCXHU3OUQyXHU2NUY2XHU5NUY0XHU2MjMzXHUzMDAyICovXHJcbiAgdDogbnVtYmVyXHJcbiAgLyoqIFx1NURGMlx1NjgzQ1x1NUYwRlx1NTMxNlx1NzY4NCBISDptbTpzc1x1MzAwMiAqL1xyXG4gIHRpbWU6IHN0cmluZ1xyXG4gIGxldmVsOiBMb2dMZXZlbFxyXG4gIC8qKiBcdTY3NjVcdTZFOTBcdTY4MDdcdTdCN0VcdUZGMUFjb3JlIC8gb25lYm90IC8gc25vd2x1bWFcdTMwMDIgKi9cclxuICBhcmVhOiBzdHJpbmdcclxuICAvKiogXHU1REYyXHU4MTMxXHU2NTRGXHU3Njg0XHU2QjYzXHU2NTg3XHUzMDAyICovXHJcbiAgdGV4dDogc3RyaW5nXHJcbn1cclxuXHJcbi8qKiBcdTk3NjJcdTU0MTFcdTY3RDBcdTRFMkFcdTUzM0FcdTU3REZcdTc2ODRcdTY1RTVcdTVGRDdcdTUxRkFcdTUzRTNcdUZGMDhsb2dnZXIuY2hpbGQoLi4uKSBcdTc2ODRcdThGRDRcdTU2REVcdTUwM0NcdUZGMDlcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBMb2dTaW5rIHtcclxuICBkZWJ1ZyguLi5hcmdzOiB1bmtub3duW10pOiB2b2lkXHJcbiAgaW5mbyguLi5hcmdzOiB1bmtub3duW10pOiB2b2lkXHJcbiAgd2FybiguLi5hcmdzOiB1bmtub3duW10pOiB2b2lkXHJcbiAgZXJyb3IoLi4uYXJnczogdW5rbm93bltdKTogdm9pZFxyXG59XHJcblxyXG4vKiogXHU2NUU1XHU1RkQ3XHU1NjY4XHVGRjFBXHU4RDFGXHU4RDIzXHU1MTk5XHU2NTg3XHU0RUY2XHUzMDAxXHU3NTU5XHU3RjEzXHU1MUIyXHUzMDAxXHU4RjZDXHU1M0QxXHU3RUQ5IERTSCBcdTgxRUFcdTVERjFcdTc2ODQgbG9nZ2VyXHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgTG9nZ2VyIHtcclxuICAvKiogXHU1M0Q2XHU0RTAwXHU0RTJBXHU1RTI2XHU1MzNBXHU1N0RGXHU2ODA3XHU3QjdFXHU3Njg0XHU2NUU1XHU1RkQ3XHU1MUZBXHU1M0UzXHUzMDAyICovXHJcbiAgY2hpbGQoYXJlYTogc3RyaW5nKTogTG9nU2lua1xyXG4gIC8qKiBcdTUzRDZcdTY3MDBcdThGRDFcdTc2ODRcdTgyRTVcdTVFNzJcdTY3NjFcdUZGMDhcdTY1QjBcdTc2ODRcdTU3MjhcdTU0MEVcdUZGMDlcdTMwMDIgKi9cclxuICByZWNlbnQobGltaXQ/OiBudW1iZXIpOiBMb2dFbnRyeVtdXHJcbiAgLyoqIFx1NkUwNVx1N0E3QVx1NTE4NVx1NUI1OFx1N0YxM1x1NTFCMlx1NTQ4Q1x1NjVFNVx1NUZEN1x1NjU4N1x1NEVGNlx1RkYwOFx1OEMwM1x1OEJENVx1NzUyOFx1MzAwQ1x1NkUwNVx1N0E3QVx1NjNEMlx1NEVGNlx1NjU3MFx1NjM2RVx1MzAwRFx1RkYwOVx1MzAwMiAqL1xyXG4gIGNsZWFyKCk6IHZvaWRcclxufVxyXG5cclxuLyoqIERTSCBcdTVCQkZcdTRFM0IgbG9nZ2VyIFx1NzY4NFx1NjcwMFx1NUMwRlx1NUY2Mlx1NjAwMVx1RkYwOFx1NkNBMVx1NjcwOVx1NEU1Rlx1NEUwRFx1NUY3MVx1NTRDRFx1NjNEMlx1NEVGNlx1NjVFNVx1NUZEN1x1RkYwOVx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIERzaExvZ2dlckhvc3Qge1xyXG4gIGxvZ2dlcj86IHtcclxuICAgIGluZm8/KG1lc3NhZ2U6IHN0cmluZyk6IHZvaWRcclxuICAgIHdhcm4/KG1lc3NhZ2U6IHN0cmluZyk6IHZvaWRcclxuICAgIGVycm9yPyhtZXNzYWdlOiBzdHJpbmcpOiB2b2lkXHJcbiAgfVxyXG59XHJcblxyXG4vKiogXHU1MTg1XHU1QjU4XHU5MUNDXHU0RkREXHU3NTU5XHU1OTFBXHU1QzExXHU2NzYxXHU3RUQ5XHU5NzYyXHU2NzdGXHUzMDAyICovXHJcbmNvbnN0IFJJTkdfU0laRSA9IDUwMFxyXG5jb25zdCBMRVZFTFM6IHJlYWRvbmx5IExvZ0xldmVsW10gPSBbJ2RlYnVnJywgJ2luZm8nLCAnd2FybicsICdlcnJvciddXHJcblxyXG4vKipcclxuICogXHU2MjhBXHU0RUZCXHU2MTBGXHU1M0MyXHU2NTcwXHU2MkZDXHU2MjEwXHU0RTAwXHU4ODRDXHU2NTg3XHU2NzJDXHVGRjFBRXJyb3IgXHU1M0Q2IG1lc3NhZ2VcdUZGMENcdTVCRjlcdThDNjFcdThENzAgSlNPTlx1MzAwMlxyXG4gKiBAcGFyYW0gdmFsdWUgXHU1MzU1XHU0RTJBXHU1M0MyXHU2NTcwXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NTNFRlx1NzZGNFx1NjNBNVx1NTE5OVx1OEZEQlx1NjVFNVx1NUZEN1x1NzY4NFx1NUI1N1x1N0IyNlx1NEUzMlx1MzAwMlxyXG4gKi9cclxuZnVuY3Rpb24gZm9ybWF0KHZhbHVlOiB1bmtub3duKTogc3RyaW5nIHtcclxuICBpZiAodmFsdWUgaW5zdGFuY2VvZiBFcnJvcikgcmV0dXJuIHZhbHVlLm1lc3NhZ2VcclxuICBpZiAodHlwZW9mIHZhbHVlID09PSAnc3RyaW5nJykgcmV0dXJuIHZhbHVlXHJcbiAgdHJ5IHtcclxuICAgIHJldHVybiBKU09OLnN0cmluZ2lmeSh2YWx1ZSlcclxuICB9IGNhdGNoIHtcclxuICAgIHJldHVybiBTdHJpbmcodmFsdWUpXHJcbiAgfVxyXG59XHJcblxyXG4vKipcclxuICogXHU1MjFCXHU1RUZBXHU2NUU1XHU1RkQ3XHU1NjY4XHUzMDAyXHJcbiAqIEBwYXJhbSBvcHRpb25zLmRzaCBEU0ggXHU1QkJGXHU0RTNCXHU0RTBBXHU0RTBCXHU2NTg3XHVGRjA4XHU2NzA5IGxvZ2dlciBcdTVDMzFcdTU0MENcdTZCNjVcdThGNkNcdTRFMDBcdTRFRkRcdThGQzdcdTUzQkJcdUZGMENcdTY1QjlcdTRGQkZcdTU3MjggRFNIIFx1N0VDOFx1N0FFRlx1OTFDQ1x1NzcwQlx1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gb3B0aW9ucy5yZXRhaW5EYXlzIFx1NjVFNVx1NUZEN1x1NjU4N1x1NEVGNlx1NEZERFx1NzU1OVx1NTkyOVx1NjU3MFx1RkYwQ1x1OEQ4NVx1NjcxRlx1NTcyOFx1NEUwQlx1NkIyMVx1NTE5OVx1NjVFNVx1NUZEN1x1NjVGNlx1NkUwNVx1NzQwNlx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTY1RTVcdTVGRDdcdTU2NjhcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBjcmVhdGVMb2dnZXIob3B0aW9uczogeyBkc2g/OiBEc2hMb2dnZXJIb3N0OyByZXRhaW5EYXlzPzogbnVtYmVyIH0gPSB7fSk6IExvZ2dlciB7XHJcbiAgY29uc3QgcmV0YWluRGF5cyA9IG9wdGlvbnMucmV0YWluRGF5cyA/PyAxNFxyXG4gIGNvbnN0IHJpbmc6IExvZ0VudHJ5W10gPSBbXVxyXG4gIGxldCBsYXN0Q2xlYW51cCA9IDBcclxuXHJcbiAgLyoqXHJcbiAgICogXHU1MjIwXHU2Mzg5XHU4RDg1XHU4RkM3XHU0RkREXHU3NTU5XHU1OTI5XHU2NTcwXHU3Njg0XHU2NUU1XHU1RkQ3XHU2NTg3XHU0RUY2XHVGRjA4XHU2NzAwXHU1OTFBIDYgXHU1QzBGXHU2NUY2XHU1MDVBXHU0RTAwXHU2QjIxXHVGRjA5XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gY2xlYW51cCgpOiB2b2lkIHtcclxuICAgIGNvbnN0IG5vdyA9IERhdGUubm93KClcclxuICAgIGlmIChub3cgLSBsYXN0Q2xlYW51cCA8IDYgKiAzNjAwXzAwMCkgcmV0dXJuXHJcbiAgICBsYXN0Q2xlYW51cCA9IG5vd1xyXG4gICAgY29uc3QgZGlyID0gZW5zdXJlRGlyKGRhdGFEaXIoJ2xvZ3MnKSlcclxuICAgIHRyeSB7XHJcbiAgICAgIGZvciAoY29uc3QgbmFtZSBvZiByZWFkZGlyU3luYyhkaXIpKSB7XHJcbiAgICAgICAgY29uc3QgcGF0aCA9IGpvaW4oZGlyLCBuYW1lKVxyXG4gICAgICAgIGlmIChub3cgLSBzdGF0U3luYyhwYXRoKS5tdGltZU1zID4gcmV0YWluRGF5cyAqIDg2NDAwXzAwMCkgdW5saW5rU3luYyhwYXRoKVxyXG4gICAgICB9XHJcbiAgICB9IGNhdGNoIHtcclxuICAgICAgLy8gXHU2RTA1XHU3NDA2XHU1OTMxXHU4RDI1XHU0RTBEXHU1RjcxXHU1NENEXHU1MTk5XHU2NUU1XHU1RkQ3XHJcbiAgICB9XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTUxOTlcdTRFMDBcdTY3NjFcdTY1RTVcdTVGRDdcdUZGMUFcdTgxMzFcdTY1NEYgXHUyMTkyIFx1OEZEQlx1NzNBRlx1NUY2Mlx1N0YxM1x1NTFCMiBcdTIxOTIgXHU4RkZEXHU1MkEwXHU2NTg3XHU0RUY2IFx1MjE5MiBcdThGNkNcdTdFRDkgRFNIXHUzMDAyXHJcbiAgICogQHBhcmFtIGxldmVsIFx1N0VBN1x1NTIyQlx1MzAwMlxyXG4gICAqIEBwYXJhbSBhcmVhIFx1NTMzQVx1NTdERlx1NjgwN1x1N0I3RVx1MzAwMlxyXG4gICAqIEBwYXJhbSBtZXNzYWdlIFx1NjcyQVx1ODEzMVx1NjU0Rlx1NzY4NFx1NkI2M1x1NjU4N1x1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NTE5OVx1NTE2NVx1NzY4NFx1OTBBM1x1Njc2MVx1OEJCMFx1NUY1NVx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIHdyaXRlKGxldmVsOiBMb2dMZXZlbCwgYXJlYTogc3RyaW5nLCBtZXNzYWdlOiBzdHJpbmcpOiBMb2dFbnRyeSB7XHJcbiAgICBjb25zdCB0ZXh0ID0gcmVkYWN0KG1lc3NhZ2UpXHJcbiAgICBjb25zdCBub3cgPSBuZXcgRGF0ZSgpXHJcbiAgICBjb25zdCBwYWQgPSAobjogbnVtYmVyKTogc3RyaW5nID0+IFN0cmluZyhuKS5wYWRTdGFydCgyLCAnMCcpXHJcbiAgICBjb25zdCBkYXkgPSBgJHtub3cuZ2V0RnVsbFllYXIoKX0tJHtwYWQobm93LmdldE1vbnRoKCkgKyAxKX0tJHtwYWQobm93LmdldERhdGUoKSl9YFxyXG4gICAgY29uc3QgdGltZSA9IGAke3BhZChub3cuZ2V0SG91cnMoKSl9OiR7cGFkKG5vdy5nZXRNaW51dGVzKCkpfToke3BhZChub3cuZ2V0U2Vjb25kcygpKX1gXHJcbiAgICBjb25zdCBlbnRyeTogTG9nRW50cnkgPSB7IHQ6IG5vdy5nZXRUaW1lKCksIHRpbWUsIGxldmVsLCBhcmVhLCB0ZXh0IH1cclxuICAgIHJpbmcucHVzaChlbnRyeSlcclxuICAgIGlmIChyaW5nLmxlbmd0aCA+IFJJTkdfU0laRSkgcmluZy5zaGlmdCgpXHJcbiAgICB0cnkge1xyXG4gICAgICBhcHBlbmRGaWxlU3luYyhqb2luKGVuc3VyZURpcihkYXRhRGlyKCdsb2dzJykpLCBgbHVtYS0ke2RheX0ubG9nYCksIGAke2RheX0gJHt0aW1lfSBbJHtsZXZlbH1dIFske2FyZWF9XSAke3RleHR9XFxuYCwgJ3V0ZjgnKVxyXG4gICAgfSBjYXRjaCB7XHJcbiAgICAgIC8vIFx1NzhDMVx1NzZEOFx1NkVFMSAvIFx1Njc0M1x1OTY1MFx1NEUwRFx1OERCM1x1NjVGNlx1NTNFQVx1NzU1OVx1NTE4NVx1NUI1OFx1OTFDQ1x1NzY4NFxyXG4gICAgfVxyXG4gICAgdHJ5IHtcclxuICAgICAgY29uc3QgaG9zdCA9IG9wdGlvbnMuZHNoPy5sb2dnZXJcclxuICAgICAgY29uc3QgbGluZSA9IGBsdW1hWyR7YXJlYX1dOiAke3RleHR9YFxyXG4gICAgICBpZiAobGV2ZWwgPT09ICdlcnJvcicpIGhvc3Q/LmVycm9yPy4obGluZSlcclxuICAgICAgZWxzZSBpZiAobGV2ZWwgPT09ICd3YXJuJykgaG9zdD8ud2Fybj8uKGxpbmUpXHJcbiAgICAgIGVsc2UgaWYgKGxldmVsID09PSAnaW5mbycpIGhvc3Q/LmluZm8/LihsaW5lKVxyXG4gICAgfSBjYXRjaCB7XHJcbiAgICAgIC8vIERTSCBsb2dnZXIgXHU1RjYyXHU3MkI2XHU1M0Q4XHU0RTg2XHU0RTVGXHU0RTBEXHU1RjcxXHU1NENEXHU2NzJDXHU2M0QyXHU0RUY2XHU2NUU1XHU1RkQ3XHJcbiAgICB9XHJcbiAgICBjbGVhbnVwKClcclxuICAgIHJldHVybiBlbnRyeVxyXG4gIH1cclxuXHJcbiAgcmV0dXJuIHtcclxuICAgIGNoaWxkKGFyZWE6IHN0cmluZyk6IExvZ1Npbmsge1xyXG4gICAgICBjb25zdCBzaW5rID0ge30gYXMgTG9nU2lua1xyXG4gICAgICBmb3IgKGNvbnN0IGxldmVsIG9mIExFVkVMUykge1xyXG4gICAgICAgIHNpbmtbbGV2ZWxdID0gKC4uLmFyZ3M6IHVua25vd25bXSk6IHZvaWQgPT4ge1xyXG4gICAgICAgICAgd3JpdGUobGV2ZWwsIGFyZWEsIGFyZ3MubWFwKGZvcm1hdCkuam9pbignICcpKVxyXG4gICAgICAgIH1cclxuICAgICAgfVxyXG4gICAgICByZXR1cm4gc2lua1xyXG4gICAgfSxcclxuICAgIHJlY2VudChsaW1pdCA9IDIwMCk6IExvZ0VudHJ5W10ge1xyXG4gICAgICByZXR1cm4gcmluZy5zbGljZSgtbGltaXQpXHJcbiAgICB9LFxyXG4gICAgY2xlYXIoKTogdm9pZCB7XHJcbiAgICAgIHJpbmcubGVuZ3RoID0gMFxyXG4gICAgICB0cnkge1xyXG4gICAgICAgIHJtU3luYyhkYXRhRGlyKCdsb2dzJyksIHsgcmVjdXJzaXZlOiB0cnVlLCBmb3JjZTogdHJ1ZSB9KVxyXG4gICAgICB9IGNhdGNoIHtcclxuICAgICAgICAvLyBcdTUyMjBcdTRFMERcdTYzODlcdTVDMzFcdTc1NTlcdTc3NDBcdUZGMENcdTRFMERcdTVGNzFcdTU0Q0RcdTkxNERcdTdGNkVcdTkxQ0RcdTdGNkVcclxuICAgICAgfVxyXG4gICAgfSxcclxuICB9XHJcbn1cclxuIiwgIi8vIEx1bWEgXHUwMEI3IFx1NjU3MFx1NjM2RVx1NzZFRVx1NUY1NVx1NEUwRSBKU09OIFx1OEJGQlx1NTE5OVx1RkYwOFx1NjcyQ1x1NUM0Mlx1NEUwRFx1NEY5RFx1OEQ1Nlx1NEVGQlx1NEY1NSBEU0ggLyBPbmVCb3QgXHU0RUUzXHU3ODAxXHVGRjA5XHJcbi8vXHJcbi8vIFx1NjI0MFx1NjcwOVx1ODQzRFx1NzZEOFx1NzY4NFx1NEUxQ1x1ODk3Rlx1OTBGRFx1NjUzRSAlVVNFUlBST0ZJTEUlXFwuZHNoXFxwbHVnaW5zLWRhdGFcXGx1bWFcXCBcdTRFMEJcdUZGMENcdTkxQ0RcdTg4QzVcdTUzNDdcdTdFQTdcdTRFMERcdTRFMjJcdTMwMDJcclxuLy8gXHU1MTk5XHU2NTg3XHU0RUY2XHU0RTAwXHU1RjhCXHUzMDBDXHU1MTQ4XHU1MTk5XHU0RTM0XHU2NUY2XHU2NTg3XHU0RUY2XHU1MThEXHU2NTM5XHU1NDBEXHUzMDBEXHVGRjBDXHU5MDdGXHU1MTREXHU4RkRCXHU3QTBCXHU4OEFCXHU1RjNBXHU2NzQwXHU2NUY2XHU3NTU5XHU0RTBCXHU1MzRBXHU2MjJBIEpTT05cdTMwMDJcclxuXHJcbmltcG9ydCB7IGV4aXN0c1N5bmMsIG1rZGlyU3luYywgcmVhZEZpbGVTeW5jLCByZW5hbWVTeW5jLCB3cml0ZUZpbGVTeW5jIH0gZnJvbSAnbm9kZTpmcydcclxuaW1wb3J0IHsgaG9tZWRpciB9IGZyb20gJ25vZGU6b3MnXHJcbmltcG9ydCB7IGRpcm5hbWUsIGpvaW4gfSBmcm9tICdub2RlOnBhdGgnXHJcblxyXG5leHBvcnQgeyBleGlzdHNTeW5jIH1cclxuXHJcbi8qKlxyXG4gKiBEU0ggXHU0RTNCXHU3NkVFXHU1RjU1XHVGRjFBXHU0RjE4XHU1MTQ4XHU4QkZCXHU3M0FGXHU1ODgzXHU1M0Q4XHU5MUNGIERTSF9IT01FXHVGRjBDXHU1NDI2XHU1MjE5XHU3NTI4IH4vLmRzaFx1MzAwMlxyXG4gKiBAcmV0dXJucyBEU0ggXHU2NTcwXHU2MzZFXHU2ODM5XHU3NkVFXHU1RjU1XHU3Njg0XHU3RUREXHU1QkY5XHU4REVGXHU1Rjg0XHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gZHNoSG9tZSgpOiBzdHJpbmcge1xyXG4gIHJldHVybiBwcm9jZXNzLmVudi5EU0hfSE9NRSB8fCBqb2luKGhvbWVkaXIoKSwgJy5kc2gnKVxyXG59XHJcblxyXG4vKipcclxuICogXHU2M0QyXHU0RUY2XHU2NTcwXHU2MzZFXHU3NkVFXHU1RjU1XHVGRjFBXHU5RUQ4XHU4QkE0IH4vLmRzaC9wbHVnaW5zLWRhdGEvbHVtYS9cdUZGMENcdTUzRUZcdTc1MjggTFVNQV9EQVRBX0RJUiBcdTg5ODZcdTc2RDZcdUZGMDhcdTZENEJcdThCRDVcdTc1MjhcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIHBhcnRzIFx1NEY5RFx1NkIyMVx1NjJGQ1x1NTcyOFx1NjU3MFx1NjM2RVx1NzZFRVx1NUY1NVx1NTQwRVx1OTc2Mlx1NzY4NFx1NUI1MFx1OERFRlx1NUY4NFx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTYyRkNcdTU5N0RcdTc2ODRcdTdFRERcdTVCRjlcdThERUZcdTVGODRcdUZGMDhcdTRFMERcdTRGRERcdThCQzFcdTVCNThcdTU3MjhcdUZGMDlcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBkYXRhRGlyKC4uLnBhcnRzOiBzdHJpbmdbXSk6IHN0cmluZyB7XHJcbiAgY29uc3QgYmFzZSA9IHByb2Nlc3MuZW52LkxVTUFfREFUQV9ESVIgfHwgam9pbihkc2hIb21lKCksICdwbHVnaW5zLWRhdGEnLCAnbHVtYScpXHJcbiAgcmV0dXJuIGpvaW4oYmFzZSwgLi4ucGFydHMpXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTkxNERcdTdGNkVcdTY1ODdcdTRFRjZcdThERUZcdTVGODRcdUZGMUF+Ly5kc2gvcGx1Z2lucy1kYXRhL2x1bWEvY29uZmlnLmpzb25cdTMwMDJcclxuICogQHJldHVybnMgXHU3RUREXHU1QkY5XHU4REVGXHU1Rjg0XHVGRjA4XHU0RTBEXHU0RkREXHU4QkMxXHU1QjU4XHU1NzI4XHVGRjA5XHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gY29uZmlnRmlsZSgpOiBzdHJpbmcge1xyXG4gIHJldHVybiBkYXRhRGlyKCdjb25maWcuanNvbicpXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTc4NkVcdTRGRERcdTc2RUVcdTVGNTVcdTVCNThcdTU3MjhcdUZGMDhcdTkwMTJcdTVGNTJcdTUyMUJcdTVFRkFcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIHBhdGggXHU3NkVFXHU2ODA3XHU3NkVFXHU1RjU1XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NTQwQ1x1NEUwMFx1NEUyQVx1OERFRlx1NUY4NFx1RkYwQ1x1NjVCOVx1NEZCRlx1OTRGRVx1NUYwRlx1NEY3Rlx1NzUyOFx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIGVuc3VyZURpcihwYXRoOiBzdHJpbmcpOiBzdHJpbmcge1xyXG4gIG1rZGlyU3luYyhwYXRoLCB7IHJlY3Vyc2l2ZTogdHJ1ZSB9KVxyXG4gIHJldHVybiBwYXRoXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdThCRkIgSlNPTiBcdTY1ODdcdTRFRjZcdUZGMUJcdTY1ODdcdTRFRjZcdTRFMERcdTVCNThcdTU3MjhcdTMwMDFcdTUxODVcdTVCQjlcdTU3NEZcdTYzODlcdTMwMDFcdTVCNTdcdTZCQjVcdTdDN0JcdTU3OEJcdTRFMERcdTVCRjlcdTkwRkRcdTkwMDBcdTU2REUgZmFsbGJhY2tcdUZGMENcdTRFMERcdTYyOUJcdTVGMDJcdTVFMzhcdTMwMDJcclxuICogQHBhcmFtIGZpbGUgXHU2NTg3XHU0RUY2XHU3RUREXHU1QkY5XHU4REVGXHU1Rjg0XHUzMDAyXHJcbiAqIEBwYXJhbSBmYWxsYmFjayBcdTlFRDhcdThCQTRcdTUwM0NcdUZGMDhcdTRGMjBcdTUxRkRcdTY1NzBcdTUyMTlcdTZCQ0ZcdTZCMjFcdTczQjBcdTdCOTdcdUZGMDlcdTMwMDJcclxuICogQHJldHVybnMgXHU4OUUzXHU2NzkwXHU1MUZBXHU3Njg0XHU1MDNDXHU2MjE2IGZhbGxiYWNrXHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gcmVhZEpzb248VD4oZmlsZTogc3RyaW5nLCBmYWxsYmFjazogVCk6IFQge1xyXG4gIHRyeSB7XHJcbiAgICBsZXQgdGV4dCA9IHJlYWRGaWxlU3luYyhmaWxlLCAndXRmOCcpXHJcbiAgICBpZiAodGV4dC5jaGFyQ29kZUF0KDApID09PSAweGZlZmYpIHRleHQgPSB0ZXh0LnNsaWNlKDEpXHJcbiAgICByZXR1cm4gSlNPTi5wYXJzZSh0ZXh0KSBhcyBUXHJcbiAgfSBjYXRjaCB7XHJcbiAgICByZXR1cm4gZmFsbGJhY2tcclxuICB9XHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTUxOTkgSlNPTiBcdTY1ODdcdTRFRjZcdUZGMDhVVEYtOFx1MzAwMTIgXHU3QTdBXHU2ODNDXHU3RjI5XHU4RkRCXHUzMDAxXHU1MTQ4XHU1MTk5XHU0RTM0XHU2NUY2XHU2NTg3XHU0RUY2XHU1MThEXHU2NTM5XHU1NDBEXHVGRjA5XHUzMDAyXHJcbiAqIEBwYXJhbSBmaWxlIFx1NjU4N1x1NEVGNlx1N0VERFx1NUJGOVx1OERFRlx1NUY4NFx1RkYwQ1x1NzIzNlx1NzZFRVx1NUY1NVx1NEYxQVx1ODFFQVx1NTJBOFx1NTIxQlx1NUVGQVx1MzAwMlxyXG4gKiBAcGFyYW0gdmFsdWUgXHU0RUZCXHU2MTBGXHU1M0VGXHU1RThGXHU1MjE3XHU1MzE2XHU1MDNDXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIHdyaXRlSnNvbihmaWxlOiBzdHJpbmcsIHZhbHVlOiB1bmtub3duKTogdm9pZCB7XHJcbiAgZW5zdXJlRGlyKGRpcm5hbWUoZmlsZSkpXHJcbiAgY29uc3QgdG1wID0gYCR7ZmlsZX0udG1wLSR7cHJvY2Vzcy5waWR9YFxyXG4gIHdyaXRlRmlsZVN5bmModG1wLCBKU09OLnN0cmluZ2lmeSh2YWx1ZSwgbnVsbCwgMiksICd1dGY4JylcclxuICByZW5hbWVTeW5jKHRtcCwgZmlsZSlcclxufVxyXG4iLCAiLy8gTHVtYSBcdTAwQjcgXHU4MTMxXHU2NTRGXHVGRjFBdG9rZW5cdTMwMDFcdTVCQzZcdTc4MDFcdTMwMDFDb29raWUgXHU0RTBEXHU4QkI4XHU1MzlGXHU2ODM3XHU1MUZBXHU3M0IwXHU1NzI4XHU2NUU1XHU1RkQ3XHU1NDhDXHU5NzYyXHU2NzdGXHU2M0E1XHU1M0UzXHU5MUNDXHUzMDAyXHJcblxyXG4vKiogXHU1NkZBXHU1QjlBXHU4OUM0XHU1MjE5XHVGRjFBXHU1RTM4XHU4OUMxXHU3Njg0XHUzMDBDXHU3NzBCXHU4RDc3XHU2NzY1XHU1QzMxXHU2NjJGXHU1QkM2XHU5NEE1XHUzMDBEXHU3Njg0XHU1MTk5XHU2Q0Q1XHVGRjBDXHU0RTAwXHU1RjhCXHU2MkI5XHU2MjEwICoqKlx1MzAwMiAqL1xyXG5jb25zdCBQQVRURVJOUzogUmVhZG9ubHlBcnJheTxyZWFkb25seSBbUmVnRXhwLCBzdHJpbmddPiA9IFtcclxuICAvLyBBdXRob3JpemF0aW9uOiBCZWFyZXIgeHh4XHVGRjA4XHU4OTgxXHU1MTQ4XHU0RThFXHU0RTBCXHU5NzYyXHU3Njg0IGtleT12YWx1ZVx1RkYwQ1x1NTQyNlx1NTIxOVx1NTNFQVx1NTI2OSBcIkJlYXJlclwiIFx1ODhBQlx1NjJCOVx1NjM4OVx1RkYwOVxyXG4gIFsvKEF1dGhvcml6YXRpb25bXCInXT9cXHMqWzo9XVxccypbXCInXT8pKD86QmVhcmVyXFxzKyk/W0EtWmEtejAtOS5ffisvPS1dezgsfS9naSwgJyQxKioqJ10sXHJcbiAgLy8ga2V5PXZhbHVlIC8ga2V5OiB2YWx1ZVxyXG4gIFsvKCg/OmFjY2Vzc1tfLV0/dG9rZW58dG9rZW58cGFzc3dvcmR8cGFzc3dkfHB3ZHxzZWNyZXR8YXBpW18tXT9rZXl8Y29va2llfGF1dGhvcml6YXRpb24pW1wiJ10/XFxzKls6PV1cXHMqW1wiJ10/KShbXlxcc1wiJyw7Jl17NCx9KS9naSwgJyQxKioqJ10sXHJcbiAgLy8gQmVhcmVyIHh4eFxyXG4gIFsvKEJlYXJlclxccyspW0EtWmEtejAtOS5ffisvPS1dezgsfS9nLCAnJDEqKionXSxcclxuICAvLyBzay0gXHU1RjAwXHU1OTM0XHU3Njg0XHU1QkM2XHU5NEE1XHJcbiAgWy9cXGJzay1bQS1aYS16MC05Xy1dezE2LH1cXGIvZywgJ3NrLSoqKiddLFxyXG4gIC8vIFVSTCBcdTY3RTVcdThCRTJcdTUzQzJcdTY1NzBcdTkxQ0NcdTc2ODQgdG9rZW5cclxuICBbLyhbPyZdKD86dG9rZW58YWNjZXNzX3Rva2VufGtleSk9KVteJlxcc10rL2dpLCAnJDEqKionXSxcclxuXVxyXG5cclxuLyoqIFx1OEZEMFx1ODg0Q1x1NjVGNlx1NzY3Qlx1OEJCMFx1NzY4NFx1NjU0Rlx1NjExRlx1NTAzQ1x1RkYwOFx1NkJENFx1NTk4Mlx1NUY1M1x1NTI0RCBPbmVCb3QgdG9rZW5cdUZGMDlcdUZGMUFcdTUxRkFcdTczQjBcdTVDMzFcdTY1NzRcdTZCQjVcdTY2RkZcdTYzNjJcdTMwMDIgKi9cclxuY29uc3Qga25vd24gPSBuZXcgU2V0PHN0cmluZz4oKVxyXG5cclxuLyoqXHJcbiAqIFx1NzY3Qlx1OEJCMFx1NEUwMFx1NEUyQVx1NjU0Rlx1NjExRlx1NTAzQ1x1RkYwQ1x1NEU0Qlx1NTQwRVx1NjI0MFx1NjcwOVx1NjVFNVx1NUZENyAvIFx1NjNBNVx1NTNFM1x1NjU4N1x1NjcyQ1x1OTFDQ1x1NTFGQVx1NzNCMFx1NUI4M1x1OTBGRFx1NEYxQVx1ODhBQlx1NjJCOVx1NjM4OVx1MzAwMlxyXG4gKiBAcGFyYW0gdmFsdWUgXHU2NTRGXHU2MTFGXHU1MDNDXHVGRjFCXHU3N0VEXHU0RThFIDYgXHU1QjU3XHU3QjI2XHU3Njg0XHU0RTBEXHU3NjdCXHU4QkIwXHVGRjA4XHU1OTJBXHU1QkI5XHU2NjEzXHU4QkVGXHU0RjI0XHU2QjYzXHU1RTM4XHU2NTg3XHU2NzJDXHVGRjA5XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIHJlZ2lzdGVyU2VjcmV0KHZhbHVlOiB1bmtub3duKTogdm9pZCB7XHJcbiAgY29uc3QgdGV4dCA9IFN0cmluZyh2YWx1ZSA/PyAnJylcclxuICBpZiAodGV4dC5sZW5ndGggPj0gNikga25vd24uYWRkKHRleHQpXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTYyOEFcdTRFMDBcdTZCQjVcdTY1ODdcdTY3MkNcdTkxQ0NcdTVERjJcdTc3RTVcdTc2ODRcdTY1NEZcdTYxMUZcdTUwM0NcdTMwMDFcdTVFMzhcdTg5QzFcdTVCQzZcdTk0QTVcdTUxOTlcdTZDRDVcdTUxNjhcdTkwRThcdTY2RkZcdTYzNjJcdTYyMTAgKioqXHUzMDAyXHJcbiAqIEBwYXJhbSB0ZXh0IFx1NTM5Rlx1NTlDQlx1NjU4N1x1NjcyQ1x1RkYwOFx1NEVGQlx1NjEwRlx1N0M3Qlx1NTc4Qlx1RkYwQ1x1NTE4NVx1OTBFOFx1OEY2Q1x1NUI1N1x1N0IyNlx1NEUzMlx1RkYwOVx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTgxMzFcdTY1NEZcdTU0MEVcdTc2ODRcdTY1ODdcdTY3MkNcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiByZWRhY3QodGV4dDogdW5rbm93bik6IHN0cmluZyB7XHJcbiAgbGV0IG91dCA9IFN0cmluZyh0ZXh0ID8/ICcnKVxyXG4gIGZvciAoY29uc3QgdmFsdWUgb2Yga25vd24pIHtcclxuICAgIGlmICh2YWx1ZSAmJiBvdXQuaW5jbHVkZXModmFsdWUpKSBvdXQgPSBvdXQuc3BsaXQodmFsdWUpLmpvaW4oJyoqKicpXHJcbiAgfVxyXG4gIGZvciAoY29uc3QgW3JlLCByZXBdIG9mIFBBVFRFUk5TKSBvdXQgPSBvdXQucmVwbGFjZShyZSwgcmVwKVxyXG4gIHJldHVybiBvdXRcclxufVxyXG4iLCAiLy8gTHVtYSBcdTAwQjcgXHU2M0E3XHU1MjM2XHU5NzYyXHVGRjFBXHU5MTREXHU3RjZFXHUzMDAxU25vd0x1bWEgXHU4RkRCXHU3QTBCXHU0RTBFXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU2M0E1XHU1MTY1XHUzMDAxXHU5NzYyXHU2NzdGXHU3MkI2XHU2MDAxXHUzMDAyXHJcbi8vXHJcbi8vIFx1MjZBMCBRUSBcdTdGNTFcdTUxNzNcdUZGMDhPbmVCb3RcdUZGMDlcdTc2ODRcdThGREVcdTYzQTVcdTkwM0JcdThGOTFcdTVERjJcdTc5RkJcdTk2NjRcdUZGMENcdTdCNDlcdTc3NDBcdTkxQ0RcdTUxOTlcdUZGMUFcdThGRDlcdTkxQ0NcdTRFMERcdTYzMDFcdTY3MDlcdTRFRkJcdTRGNTVcdThGREVcdTYzQTVcdTcyQjZcdTYwMDFcdUZGMENcclxuLy8gICBcdTUzRUFcdTRGRERcdTc1NTlcdTMwMENcdThCRkIgU25vd0x1bWEgXHU5MTREXHU3RjZFXHU5MUNDXHU3Njg0XHU1NzMwXHU1NzQwXHUzMDBEXHU4RkQ5XHU0RTAwXHU0RTJBXHU4MEZEXHU1MjlCXHVGRjA4XHU3NTI4XHU2NzY1XHU1MjI0XHU2NUFEXHU1QjgzXHU2NzA5XHU2Q0ExXHU2NzA5XHU1NzI4XHU4REQxXHUzMDAxXHU3QUVGXHU1M0UzXHU1NzI4XHU1NEVBXHVGRjA5XHUzMDAyXHJcbi8vIFx1NTIwNlx1NUM0Mlx1RkYxQVx1OEZEOVx1OTFDQ1x1NTNFQVx1OEJBNFx1MzAwQ1x1OTE0RFx1N0Y2RSArIFNub3dMdW1hIFx1N0JBMVx1NzQwNlx1NTY2OCArIFx1ODQzRFx1NzZEOFx1MzAwRFx1RkYwQ1x1NEUwRFx1OEJBNCBIVFRQXHVGRjA4cmVxL3JlcyBcdTU3MjggaG9zdC9yb3V0ZXMudHNcdUZGMDlcdTMwMDFcclxuLy8gXHU0RTBEXHU4QkE0XHU5NzYyXHU2NzdGIFVJXHVGRjBDXHU2MjQwXHU0RUU1XHU4MEZEXHU4MTMxXHU3OUJCIHdlYlNlcnZlciBcdTUzNTVcdTcyRUNcdTZENEJcdThCRDVcdTMwMDJcclxuXHJcbmltcG9ydCB7IHNwYXduIH0gZnJvbSAnbm9kZTpjaGlsZF9wcm9jZXNzJ1xyXG5pbXBvcnQgeyBybVN5bmMgfSBmcm9tICdub2RlOmZzJ1xyXG5cclxuaW1wb3J0IHsgbG9hZENvbmZpZywgbWVyZ2VDb25maWcsIHNhdmVDb25maWcgfSBmcm9tICcuLi9jb3JlL2NvbmZpZy5qcydcclxuaW1wb3J0IHR5cGUgeyBMdW1hQ29uZmlnIH0gZnJvbSAnLi4vY29yZS9jb25maWcuanMnXHJcbmltcG9ydCB0eXBlIHsgTG9nZ2VyLCBMb2dFbnRyeSB9IGZyb20gJy4uL2NvcmUvbG9nZ2VyLmpzJ1xyXG5pbXBvcnQgeyByZWdpc3RlclNlY3JldCB9IGZyb20gJy4uL2NvcmUvcmVkYWN0LmpzJ1xyXG5pbXBvcnQgeyBjb25maWdGaWxlLCBkYXRhRGlyLCBlbnN1cmVEaXIgfSBmcm9tICcuLi9jb3JlL3N0b3JlLmpzJ1xyXG5pbXBvcnQgeyBjcmVhdGVEZWxpdmVyeSB9IGZyb20gJy4uL2RlbGl2ZXJ5L2RlbGl2ZXJ5LmpzJ1xyXG5pbXBvcnQgdHlwZSB7IERlbGl2ZXJ5LCBEZWxpdmVyeUFjY2VzcyB9IGZyb20gJy4uL2RlbGl2ZXJ5L2RlbGl2ZXJ5LmpzJ1xyXG5pbXBvcnQgeyBkZXRlY3RJbnN0YWxsLCBET1dOTE9BRF9QQUdFLCByZWFkT25lQm90RW5kcG9pbnQgfSBmcm9tICcuLi9vbmVib3Qvc25vd2x1bWEvZGV0ZWN0LmpzJ1xyXG5pbXBvcnQgdHlwZSB7IERldGVjdGVkRW5kcG9pbnQsIEluc3RhbGxJbmZvIH0gZnJvbSAnLi4vb25lYm90L3Nub3dsdW1hL2RldGVjdC5qcydcclxuaW1wb3J0IHsgY3JlYXRlU25vd0x1bWFNYW5hZ2VyLCBkZXNjcmliZVByb2Nlc3NMaXN0RXJyb3IgfSBmcm9tICcuLi9vbmVib3Qvc25vd2x1bWEvbWFuYWdlci5qcydcclxuaW1wb3J0IHR5cGUgeyBBdHRhY2hSZXN1bHQsIFNub3dMdW1hTWFuYWdlciB9IGZyb20gJy4uL29uZWJvdC9zbm93bHVtYS9tYW5hZ2VyLmpzJ1xyXG5pbXBvcnQgdHlwZSB7IFNub3dMdW1hUHJvY2VzcyB9IGZyb20gJy4uL29uZWJvdC9zbm93bHVtYS93ZWJ1aS5qcydcclxuXHJcbi8qKiBcdTk3NjJcdTY3N0YgL3N0YXR1cyBcdThGRDRcdTU2REVcdTc2ODRcdTVCOENcdTY1NzRcdTVGRUJcdTcxNjdcdUZGMDhcdTUyNERcdTdBRUYgc3JjL2NsaWVudC9hcGkudHMgXHU3Njg0IFN0YXR1c1BheWxvYWQgXHU0RTBFXHU2QjY0XHU1QkY5XHU1RTk0XHVGRjA5XHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgUGFuZWxTdGF0dXMge1xyXG4gIG9rOiB0cnVlXHJcbiAgYm90UVE6IHN0cmluZ1xyXG4gIC8qKiBcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTc2ODRcdTY2MzVcdTc5RjBcdUZGMDhcdTRFQ0VcdThGREJcdTdBMEJcdTUyMTdcdTg4NjhcdTkxQ0NcdThCQTRcdTUyMzBcdTc2ODRcdUZGMUJcdThGRDhcdTZDQTFcdThCQTRcdTUyMzBcdTVDMzFcdTY2MkZcdTdBN0FcdTRFMzJcdUZGMDlcdTMwMDIgKi9cclxuICBib3ROaWNrbmFtZTogc3RyaW5nXHJcbiAgc25vd2x1bWE6IHtcclxuICAgIGRpcjogc3RyaW5nXHJcbiAgICBpbnN0YWxsZWQ6IGJvb2xlYW5cclxuICAgIHJlYXNvbjogc3RyaW5nXHJcbiAgICB2ZXJzaW9uOiBzdHJpbmdcclxuICAgIC8qKiBTbm93THVtYSBcdTkxNERcdTdGNkVcdTkxQ0NcdThCRkJcdTUyMzBcdTc2ODQgT25lQm90IFx1NTczMFx1NTc0MFx1RkYwOFx1OEJDQVx1NjVBRFx1NzUyOFx1RkYxQVx1N0FFRlx1NTNFM1x1OTE0RFx1NTcyOFx1NTRFQVx1RkYwOVx1MzAwMiAqL1xyXG4gICAgZW5kcG9pbnRGb3VuZDogYm9vbGVhblxyXG4gICAgaHR0cFVybDogc3RyaW5nXHJcbiAgICB3c1VybDogc3RyaW5nXHJcbiAgICAvKiogXHU3M0IwXHU1NzI4XHU2NzA5XHU2Q0ExXHU2NzA5XHU1NzI4XHU4RkQwXHU4ODRDXHVGRjA4XHU2M0E3XHU1MjM2XHU1M0YwXHU4MEZEXHU1NkRFXHU4QkREXHVGRjBDXHU2MjE2XHU3QUVGXHU1M0UzXHU1NzI4XHU3NkQxXHU1NDJDXHVGRjBDXHU2MjE2XHU2M0QyXHU0RUY2XHU1NDJGXHU1MkE4XHU3Njg0XHU4RkRCXHU3QTBCXHU4RkQ4XHU2RDNCXHU3NzQwXHVGRjA5XHUzMDAyICovXHJcbiAgICBydW5uaW5nOiBib29sZWFuXHJcbiAgICAvKiogXHU5NzYyXHU2NzdGXHU1MjFBXHU3MEI5XHU0RTg2XHUzMDBDXHU1NDJGXHU1MkE4XHUzMDBEXHVGRjBDXHU4RkQ4XHU1NzI4XHU3QjQ5XHU3RUQzXHU2NzlDXHUzMDAyICovXHJcbiAgICBzdGFydGluZzogYm9vbGVhblxyXG4gICAgLyoqIFx1NkJDRlx1NkIyMVx1NTQyRlx1NTJBOCBEU0ggXHU2NUY2XHU4MUVBXHU1MkE4XHU1NDJGXHU1MkE4XHVGRjA4XHU5NzYyXHU2NzdGXHU1RjAwXHU1MTczXHVGRjA5XHUzMDAyICovXHJcbiAgICBhdXRvU3RhcnQ6IGJvb2xlYW5cclxuICAgIC8qKiBcdTY2MkZcdTRFMERcdTY2MkZcdTYzRDJcdTRFRjZcdTgxRUFcdTVERjFcdTU0MkZcdTUyQThcdTc2ODRcdThGRDlcdTRFMkFcdThGREJcdTdBMEJcdTMwMDIgKi9cclxuICAgIG93bnM6IGJvb2xlYW5cclxuICAgIC8qKiBcdTYzQTdcdTUyMzZcdTUzRjBcdUZGMDhXZWJVSVx1RkYwOVx1OEZEOVx1NEUwMFx1NEZBN1x1RkYxQVx1OTc2Mlx1Njc3Rlx1ODk4MVx1NzUyOFx1NUI4M1x1NTIyNFx1NjVBRFx1MzAwQ1x1ODBGRFx1NEUwRFx1ODBGRFx1NjNBNVx1NTE2NVx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1MzAwRFx1MzAwMiAqL1xyXG4gICAgd2VidWk6IHtcclxuICAgICAgLyoqIFx1NjNBN1x1NTIzNlx1NTNGMFx1NTczMFx1NTc0MFx1MzAwMiAqL1xyXG4gICAgICB1cmw6IHN0cmluZ1xyXG4gICAgICAvKiogXHU2M0QyXHU0RUY2XHU2NzAwXHU4RkQxXHU0RTAwXHU2QjIxXHU1REYyXHU3N0U1XHU3Njg0XHU3NjdCXHU1RjU1XHU3RUQzXHU4QkJBXHVGRjA4XHU0RTBEXHU1MThEXHU3NTI4XHU4RjZFXHU4QkUyXHU4OUU2XHU1M0QxXHU3NjdCXHU1RjU1XHVGRjA5XHUzMDAyICovXHJcbiAgICAgIGxvZ2dlZEluOiBib29sZWFuXHJcbiAgICAgIC8qKiBcdTc2N0JcdTVGNTVcdTRFMERcdTRFMEFcdTY1RjZcdTc2ODRcdTRFMDBcdTUzRTVcdTRFQkFcdThCRERcdTMwMDIgKi9cclxuICAgICAgbWVzc2FnZTogc3RyaW5nXHJcbiAgICAgIC8qKiBcdTc2N0JcdTVGNTVcdTcyQjZcdTYwMDFcdTUyMDZcdTdDN0JcdUZGMUF1bmtub3duIC8gdW5hdXRob3JpemVkIC8gbXVzdC1jaGFuZ2UgLyBsb2NrZWQgLyBzdGFsZSBcdTdCNDlcdTMwMDIgKi9cclxuICAgICAgY29kZTogc3RyaW5nXHJcbiAgICAgIC8qKiBcdTVCQzZcdTc4MDFcdTY2MkZcdTYzRDJcdTRFRjZcdTgxRUFcdTUyQThcdTc1MUZcdTYyMTBcdTc2ODRcdUZGMDhcdTk3NjJcdTY3N0ZcdTUzRUZcdTRFRTVcdTY2M0VcdTc5M0FcdUZGMDlcdTMwMDIgKi9cclxuICAgICAgcGFzc3dvcmRBdXRvOiBib29sZWFuXHJcbiAgICB9XHJcbiAgICAvKiogXHU2NzAwXHU4RkQxXHU0RTAwXHU2QjIxXHUzMDBDXHU2M0E1XHU1MTY1XHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHUzMDBEXHU3Njg0XHU3RUQzXHU4QkJBXHUzMDAyICovXHJcbiAgICBhdHRhY2g6IEF0dGFjaFJlc3VsdFxyXG4gIH1cclxuICBjb25maWdGaWxlOiBzdHJpbmdcclxuICBkb3dubG9hZFBhZ2U6IHN0cmluZ1xyXG4gIGxvZ3M6IExvZ0VudHJ5W11cclxufVxyXG5cclxuLyoqIFx1NjNBN1x1NTIzNlx1OTc2Mlx1NUJGOVx1NTkxNlx1NjZCNFx1OTczMlx1NzY4NFx1NTJBOFx1NEY1Q1x1RkYxQVx1OERFRlx1NzUzMVx1NUM0Mlx1OTAxMFx1NEUyQVx1OEY2Q1x1NTNEMVx1RkYwQ1x1ODFFQVx1OEVBQlx1NEUwRFx1NTA1QVx1NEUxQVx1NTJBMVx1NTIyNFx1NjVBRFx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIEx1bWFDb250cm9sIHtcclxuICAvKiogXHU2M0QyXHU0RUY2XHU4OEM1XHU4RjdEXHU2NUY2XHU4QzAzXHU3NTI4XHVGRjFBXHU1MkZFXHU0RTg2XHUzMDBDXHU4MUVBXHU1MkE4XHU1NDJGXHU1MkE4XHUzMDBEXHU1QzMxXHU2MjhBIFNub3dMdW1hIFx1NjJDOVx1OEQ3N1x1Njc2NVx1RkYxQnJlc29sdmUgXHU2NUY2XHU4MUVBXHU1MkE4XHU1NDJGXHU1MkE4IC8gXHU4MUVBXHU1MkE4XHU2M0E1XHU1MTY1XHU1REYyXHU1QzNEXHU1MjlCXHU1MDVBXHU4RkM3XHUzMDAyICovXHJcbiAgc3RhcnQoKTogUHJvbWlzZTx2b2lkPlxyXG4gIC8qKiBcdTYzRDJcdTRFRjZcdTUzNzhcdThGN0RcdTY1RjZcdThDMDNcdTc1MjhcdUZGMUFcdTUwNUNcdTYzODlcdTgxRUFcdTVERjFcdTU0MkZcdTUyQThcdTc2ODQgU25vd0x1bWFcdTMwMDIgKi9cclxuICBzdG9wKCk6IHZvaWRcclxuICAvKiogXHU2MkZDXHU0RTAwXHU0RUZEXHU5NzYyXHU2NzdGXHU4OTgxXHU3Njg0XHU1QjhDXHU2NTc0XHU3MkI2XHU2MDAxXHUzMDAyICovXHJcbiAgc3RhdHVzKCk6IFBhbmVsU3RhdHVzXHJcbiAgLyoqIFx1OEJGQlx1NUY1M1x1NTI0RFx1OTE0RFx1N0Y2RVx1RkYwOFx1OTc2Mlx1Njc3RiBHRVQgL2NvbmZpZ1x1RkYwOVx1MzAwMiAqL1xyXG4gIGNvbmZpZygpOiB7IG9rOiB0cnVlOyBjb25maWc6IEx1bWFDb25maWc7IGNvbmZpZ0ZpbGU6IHN0cmluZyB9XHJcbiAgLyoqIFx1NTQwOFx1NUU3Nlx1NUU3Nlx1NEZERFx1NUI1OFx1OTc2Mlx1Njc3Rlx1NjNEMFx1NEVBNFx1NzY4NFx1OTE0RFx1N0Y2RVx1RkYwOFx1OTc2Mlx1Njc3RiBQT1NUIC9jb25maWdcdUZGMDlcdTMwMDIgKi9cclxuICBzYXZlKHBhdGNoOiB1bmtub3duKTogeyBvazogdHJ1ZTsgY29uZmlnOiBMdW1hQ29uZmlnOyBzdGF0dXM6IFBhbmVsU3RhdHVzIH1cclxuICAvKiogXHU1M0Q2XHU2NzAwXHU4RkQxXHU2NUU1XHU1RkQ3XHVGRjA4XHU5NzYyXHU2NzdGIEdFVCAvbG9nc1x1RkYwOVx1MzAwMiAqL1xyXG4gIGxvZ3MobGltaXQ/OiBudW1iZXIpOiB7IG9rOiB0cnVlOyBsb2dzOiBMb2dFbnRyeVtdIH1cclxuICAvKiogXHU1NzI4XHU3Q0ZCXHU3RURGXHU2NTg3XHU0RUY2XHU3QkExXHU3NDA2XHU1NjY4XHU5MUNDXHU2MjUzXHU1RjAwXHU2NUU1XHU1RkQ3XHU2NTg3XHU0RUY2XHU1OTM5XHVGRjA4XHU5NzYyXHU2NzdGXHUzMDBDXHU2MjUzXHU1RjAwXHU2NUU1XHU1RkQ3XHU2NTg3XHU0RUY2XHU1OTM5XHUzMDBEXHU2MzA5XHU5NEFFXHVGRjA5XHUzMDAyICovXHJcbiAgb3BlbkxvZ3NEaXIoKTogUHJvbWlzZTx7IG9rOiBib29sZWFuOyBtZXNzYWdlOiBzdHJpbmcgfT5cclxuICAvKiogXHU2RTA1XHU3QTdBXHU2M0QyXHU0RUY2XHU2NTcwXHU2MzZFXHVGRjA4XHU5MTREXHU3RjZFICsgXHU2NUU1XHU1RkQ3ICsgXHU0RjFBXHU4QkREXHU3RjEzXHU1QjU4XHVGRjA5XHVGRjBDXHU5NzYyXHU2NzdGXHUzMDBDXHU4QzAzXHU4QkQ1XHUzMDBEXHU2MzA5XHU5NEFFXHU3NTI4XHUzMDAyICovXHJcbiAgcmVzZXQoKTogeyBvazogdHJ1ZTsgY29uZmlnOiBMdW1hQ29uZmlnOyBzdGF0dXM6IFBhbmVsU3RhdHVzIH1cclxuICAvKiogXHU2ODIxXHU5QThDXHU2N0QwXHU0RTJBXHU3NkVFXHU1RjU1XHU2NjJGXHU0RTBEXHU2NjJGXHU4MEZEXHU3NTI4XHU3Njg0IFNub3dMdW1hXHVGRjA4XHU5NzYyXHU2NzdGXHU4RjkzXHU1MTY1XHU2ODQ2XHU4RkI5XHU0RTBBXHU3Njg0XHU1MzczXHU2NUY2XHU2OEMwXHU2N0U1XHVGRjBDXHU0RTBEXHU1MkE4XHU1REYyXHU0RkREXHU1QjU4XHU3Njg0XHU5MTREXHU3RjZFXHVGRjA5XHUzMDAyICovXHJcbiAgY2hlY2tEaXIoZGlyOiBzdHJpbmcpOiB7IG9rOiB0cnVlOyBpbnN0YWxsZWQ6IGJvb2xlYW47IHJlYXNvbjogc3RyaW5nOyB2ZXJzaW9uOiBzdHJpbmcgfVxyXG4gIC8qKiBcdTU0MkZcdTUyQTggU25vd0x1bWFcdUZGMDhcdTk3NjJcdTY3N0ZcdTMwMENcdTU0MkZcdTUyQTggU25vd0x1bWFcdTMwMERcdTYzMDlcdTk0QUVcdUZGMDlcdTMwMDIgKi9cclxuICBzbm93bHVtYVN0YXJ0KCk6IFByb21pc2U8eyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nIH0+XHJcbiAgLyoqIFx1NTNFQVx1N0VEOVx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1NkNFOFx1NTE2NSBob29rXHVGRjA4XHU5NzYyXHU2NzdGXHUzMDBDXHU2M0E1XHU1MTY1XHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHUzMDBEXHU2MzA5XHU5NEFFXHVGRjA5XHUzMDAyXHU0RjIwIHBpZCBcdTY1RjZcdTUzRUFcdTZDRThcdTUxNjVcdThGRDlcdTRFMDBcdTRFMkFcdThGREJcdTdBMEJcdTMwMDIgKi9cclxuICBzbm93bHVtYUF0dGFjaChwaWQ/OiBudW1iZXIpOiBQcm9taXNlPHsgb2s6IGJvb2xlYW47IG1lc3NhZ2U6IHN0cmluZyB9PlxyXG4gIC8qKiBcdTY0QTRcdTk1MDBcdTZDRThcdTUxNjVcdTMwMDIgKi9cclxuICBzbm93bHVtYVVubG9hZChwaWQ/OiBudW1iZXIpOiBQcm9taXNlPHsgb2s6IGJvb2xlYW47IG1lc3NhZ2U6IHN0cmluZyB9PlxyXG4gIC8qKiBcdThCRkIgUVEgXHU4RkRCXHU3QTBCXHU1MjE3XHU4ODY4XHVGRjA4XHU5NzYyXHU2NzdGXHUzMDBDXHU3NzBCXHU3NzBCXHU2NzA5XHU1NEVBXHU0RTlCIFFRIFx1OEZEQlx1N0EwQlx1MzAwRFx1RkYwOVx1MzAwMiAqL1xyXG4gIHNub3dsdW1hUHJvY2Vzc2VzKCk6IFByb21pc2U8eyBvazogYm9vbGVhbjsgbWVzc2FnZT86IHN0cmluZzsgbGlzdDogU25vd0x1bWFQcm9jZXNzW10gfT5cclxuICAvKiogXHU4QkE5XHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU3RUQ5XHU3QkExXHU3NDA2XHU1NDU4XHU1M0QxXHU0RTAwXHU2NzYxXHU4MUVBXHU2RDRCXHU2RDg4XHU2MDZGXHVGRjA4XHU1NDExXHU1QkZDXHU3QjJDIDUgXHU2QjY1XHVGRjA5XHUzMDAyICovXHJcbiAgc25vd2x1bWFUZXN0U2VuZCgpOiBQcm9taXNlPHsgb2s6IGJvb2xlYW47IG1lc3NhZ2U6IHN0cmluZyB9PlxyXG4gIC8qKiBcdTkxQ0RcdTdGNkUgU25vd0x1bWEgXHU2M0E3XHU1MjM2XHU1M0YwXHU1QkM2XHU3ODAxXHVGRjA4XHU0RTRCXHU1MjREXHU2MjRCXHU1MkE4XHU4QkJFXHU4RkM3XHU1QkM2XHU3ODAxXHUzMDAxXHU2M0QyXHU0RUY2XHU3NjdCXHU0RTBEXHU0RTBBXHU2NUY2XHU3NTI4XHVGRjA5XHUzMDAyICovXHJcbiAgc25vd2x1bWFSZXNldFBhc3N3b3JkKCk6IFByb21pc2U8eyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nIH0+XHJcbiAgLyoqIFx1NzNCMFx1NTcyOFx1NUI1OFx1NzY4NFx1NjNBN1x1NTIzNlx1NTNGMFx1NUJDNlx1NzgwMVx1RkYwOFx1OTc2Mlx1Njc3Rlx1MzAwQ1x1NjYzRVx1NzkzQVx1NUJDNlx1NzgwMVx1MzAwRFx1RkYwQ1x1NTNFQVx1NTcyOFx1NjcyQ1x1NjczQVx1OTc2Mlx1Njc3Rlx1OTFDQ1x1NzcwQlx1RkYwOVx1MzAwMiAqL1xyXG4gIHNub3dsdW1hUGFzc3dvcmQoKTogeyBvazogdHJ1ZTsgcGFzc3dvcmQ6IHN0cmluZzsgYXV0bzogYm9vbGVhbiB9XHJcbiAgLyoqIFx1NzNCMFx1OEJGQiBPbmVCb3QgXHU3RjUxXHU1MTczXHU1NzMwXHU1NzQwXHVGRjA4XHU1NkRFXHU4ODY1XHU2QkNGXHU2QjIxXHU5MEZEXHU1M0Q2XHU2NzAwXHU2NUIwXHU5MTREXHU3RjZFXHVGRjBDXHU2NTM5XHU3QUVGXHU1M0UzXHU1NDBFXHU0RTBCXHU0RTAwXHU4RjZFXHU4MUVBXHU1MkE4XHU3NTFGXHU2NTQ4XHVGRjA5XHUzMDAyICovXHJcbiAgZW5kcG9pbnQoKTogRGV0ZWN0ZWRFbmRwb2ludFxyXG4gIC8qKiBcdTU1MkZcdTRFMDBcdTYyOTVcdTkwMTJcdTUxRkFcdTUzRTNcdUZGMUFcdTgxRUFcdTZENEJcdTRFMEVcdTU0MEVcdTdFRUQgU2Vzc2lvbiAvIEF1dG9tYXRpb24gLyBUYXNrIFx1NTE3MVx1NzUyOFx1NTQwQ1x1NEUwMFx1NEUyQVx1NUI5RVx1NEY4Qlx1MzAwMiAqL1xyXG4gIGRlbGl2ZXJ5OiBEZWxpdmVyeVxyXG59XHJcblxyXG4vKiogXHU4MUVBXHU1MkE4XHU2M0E1XHU1MTY1XHU3Njg0XHU5MUNEXHU4QkQ1XHU3QTk3XHU1M0UzXHU0RTBFXHU5NUY0XHU5Njk0XHVGRjA4XHU2QkVCXHU3OUQyXHVGRjA5XHVGRjFBUVEgXHU3NjdCXHU1RjU1XHU2MTYyXHU2NUY2XHU1OTFBXHU3QjQ5XHU0RTAwXHU0RjFBXHU1MTNGXHVGRjBDXHU4RDg1XHU2NUY2XHU1QzMxXHU2NTNFXHU1RjAzXHUzMDAyICovXHJcbmNvbnN0IEFVVE9fQVRUQUNIX1dJTkRPVyA9IDYwMDAwXHJcbmNvbnN0IEFVVE9fQVRUQUNIX0lOVEVSVkFMID0gMTAwMDBcclxuXHJcbi8qKiBcdTZCQ0ZcdTRFMkFcdTVCNTdcdTZCQjVcdTU3MjhcdTY1RTVcdTVGRDdcdTkxQ0NcdTc2ODRcdTVDNTVcdTc5M0FcdTU0MERcdUZGMUFcdTk1MkVcdTY2MkZcdTYyQ0RcdTVFNzNcdTU0MEVcdTc2ODRcdThERUZcdTVGODRcdUZGMENcdTUwM0NcdTY2MkZcdTdFRDlcdTRFM0JcdTRFQkFcdTc3MEJcdTc2ODRcdTU0MERcdTVCNTdcdTMwMDIgKi9cclxuY29uc3QgQ09ORklHX0xBQkVMUzogUmVjb3JkPHN0cmluZywgc3RyaW5nPiA9IHtcclxuICBib3RRUTogJ1x1NTJBOVx1NjI0QiBRUSBcdTUzRjcnLFxyXG4gIHVzZXJRUTogJ1x1N0JBMVx1NzQwNlx1NTQ1OCBRUSBcdTUzRjcnLFxyXG4gIGF1dG9BdHRhY2g6ICdcdTgxRUFcdTUyQThcdTYzQTVcdTUxNjUnLFxyXG4gICdzbm93bHVtYS5kaXInOiAnU25vd0x1bWEgXHU3NkVFXHU1RjU1JyxcclxuICAnc25vd2x1bWEuYXV0b1N0YXJ0JzogJ1x1ODFFQVx1NTJBOFx1NTQyRlx1NTJBOCcsXHJcbiAgJ3Nub3dsdW1hLndlYnVpUG9ydCc6ICdcdTYzQTdcdTUyMzZcdTUzRjBcdTdBRUZcdTUzRTMnLFxyXG4gICdzbm93bHVtYS53ZWJ1aVBhc3N3b3JkJzogJ1x1NjNBN1x1NTIzNlx1NTNGMFx1NUJDNlx1NzgwMScsXHJcbiAgJ3Nub3dsdW1hLnBhc3N3b3JkQXV0byc6ICdcdTVCQzZcdTc4MDFcdTgxRUFcdTUyQThcdTc1MUZcdTYyMTBcdTY4MDdcdThCQjAnLFxyXG59XHJcblxyXG4vKiogXHU5MTREXHU3RjZFXHU1MDNDXHU1NzI4XHU2NUU1XHU1RkQ3XHU5MUNDXHU3Njg0XHU1RjYyXHU2MDAxXHVGRjA4XHU1MzlGXHU1OUNCXHU3QzdCXHU1NzhCXHU1MzczXHU1M0VGXHVGRjBDXHU2QkQ0XHU4RjgzXHU3NTI4XHU0RTI1XHU2ODNDXHU3NkY4XHU3QjQ5XHVGRjA5XHUzMDAyICovXHJcbnR5cGUgQ29uZmlnVmFsdWUgPSBzdHJpbmcgfCBudW1iZXIgfCBib29sZWFuXHJcblxyXG4vKipcclxuICogXHU2MjhBXHU5MTREXHU3RjZFXHU2MkNEXHU1RTczXHU2MjEwXHUzMDBDXHU1QjU3XHU2QkI1XHU4REVGXHU1Rjg0IFx1MjE5MiBcdTUwM0NcdTMwMERcdUZGMENcdTY1QjlcdTRGQkZcdTkwMTBcdTk4NzlcdTZCRDRcdThGODNcdTMwMDJcclxuICogQHBhcmFtIGNmZyBcdTVCOENcdTY1NzRcdTkxNERcdTdGNkVcdTMwMDJcclxuICogQHJldHVybnMgXHU1QjU3XHU2QkI1XHU4REVGXHU1Rjg0XHU0RTBFXHU1QkY5XHU1RTk0XHU3Njg0XHU1MzlGXHU1OUNCXHU1MDNDXHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiBmbGF0dGVuQ29uZmlnKGNmZzogTHVtYUNvbmZpZyk6IEFycmF5PFtzdHJpbmcsIENvbmZpZ1ZhbHVlXT4ge1xyXG4gIHJldHVybiBbXHJcbiAgICBbJ2JvdFFRJywgY2ZnLmJvdFFRXSxcclxuICAgIFsndXNlclFRJywgY2ZnLnVzZXJRUV0sXHJcbiAgICBbJ2F1dG9BdHRhY2gnLCBjZmcuYXV0b0F0dGFjaF0sXHJcbiAgICBbJ3Nub3dsdW1hLmRpcicsIGNmZy5zbm93bHVtYS5kaXJdLFxyXG4gICAgWydzbm93bHVtYS5hdXRvU3RhcnQnLCBjZmcuc25vd2x1bWEuYXV0b1N0YXJ0XSxcclxuICAgIFsnc25vd2x1bWEud2VidWlQb3J0JywgY2ZnLnNub3dsdW1hLndlYnVpUG9ydF0sXHJcbiAgICBbJ3Nub3dsdW1hLndlYnVpUGFzc3dvcmQnLCBjZmcuc25vd2x1bWEud2VidWlQYXNzd29yZF0sXHJcbiAgICBbJ3Nub3dsdW1hLnBhc3N3b3JkQXV0bycsIGNmZy5zbm93bHVtYS5wYXNzd29yZEF1dG9dLFxyXG4gIF1cclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NjI4QVx1OTE0RFx1N0Y2RVx1NTAzQ1x1OEY2Q1x1NjIxMFx1NjVFNVx1NUZEN1x1OTFDQ1x1NTk3RFx1OEJGQlx1NzY4NFx1NjU4N1x1NjcyQ1x1RkYxQVx1N0E3QVx1NEUzMlx1NjYzRVx1NzkzQSAoXHU3QTdBKVx1RkYwQ1x1NUI1N1x1N0IyNlx1NEUzMlx1NUUyNlx1NUYxNVx1NTNGN1x1MzAwMlxyXG4gKiBAcGFyYW0gdmFsdWUgXHU5MTREXHU3RjZFXHU1MDNDXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NUM1NVx1NzkzQVx1NjU4N1x1NjcyQ1x1MzAwMlxyXG4gKi9cclxuZnVuY3Rpb24gZm9ybWF0Q29uZmlnVmFsdWUodmFsdWU6IENvbmZpZ1ZhbHVlIHwgdW5kZWZpbmVkKTogc3RyaW5nIHtcclxuICBpZiAodmFsdWUgPT09IHVuZGVmaW5lZCkgcmV0dXJuICcoXHU2NUUwKSdcclxuICBpZiAodHlwZW9mIHZhbHVlID09PSAnc3RyaW5nJykgcmV0dXJuIHZhbHVlID8gSlNPTi5zdHJpbmdpZnkodmFsdWUpIDogJyhcdTdBN0EpJ1xyXG4gIHJldHVybiBTdHJpbmcodmFsdWUpXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTc1MUZcdTYyMTBcdTkxNERcdTdGNkVcdTUzRDhcdTY2RjRcdThCRjRcdTY2MEVcdUZGMUFcdTUzRUFcdTUyMTdcdTUxRkFcdTUyNERcdTU0MEVcdTRFMERcdTU0MENcdTc2ODRcdTVCNTdcdTZCQjVcdUZGMENcdTVFNzZcdTVFMjZcdTRFMEFcdTY1RTdcdTUwM0NcdTU0OENcdTY1QjBcdTUwM0NcdTMwMDJcclxuICogXHU2M0E3XHU1MjM2XHU1M0YwXHU1QkM2XHU3ODAxXHU0RTBEXHU2MjUzXHU1MzcwXHU2NjBFXHU2NTg3XHVGRjA4XHU2NUIwXHU2NUU3XHU1MDNDXHU5MEZEXHU0RTBEXHU1MUZBXHU3M0IwXHVGRjA5XHVGRjBDXHU1M0VBXHU4QkY0XHU1QjgzXHU2NzA5XHU2Q0ExXHU2NzA5XHU4OEFCXHU2NTM5XHU1MkE4XHUzMDAyXHJcbiAqIEBwYXJhbSBiZWZvcmUgXHU0RkREXHU1QjU4XHU1MjREXHU3Njg0XHU5MTREXHU3RjZFXHUzMDAyXHJcbiAqIEBwYXJhbSBhZnRlciBcdTRGRERcdTVCNThcdTU0MEVcdTc2ODRcdTkxNERcdTdGNkVcdTMwMDJcclxuICogQHJldHVybnMgXHU1RjYyXHU1OTgyIGBcdTUyQTlcdTYyNEIgUVEgXHU1M0Y3OiBcIjExMVwiIFx1MjE5MiBcIjIyMlwiXHVGRjFCXHU2M0E3XHU1MjM2XHU1M0YwXHU3QUVGXHU1M0UzOiA1MDk5IFx1MjE5MiA2MDAwYFx1RkYxQlx1NjVFMFx1NTNEOFx1NTMxNlx1NjVGNlx1OEZENFx1NTZERVx1N0E3QVx1NEUzMlx1MzAwMlxyXG4gKi9cclxuZnVuY3Rpb24gZGVzY3JpYmVDb25maWdDaGFuZ2VzKGJlZm9yZTogTHVtYUNvbmZpZywgYWZ0ZXI6IEx1bWFDb25maWcpOiBzdHJpbmcge1xyXG4gIGNvbnN0IHByZXYgPSBuZXcgTWFwKGZsYXR0ZW5Db25maWcoYmVmb3JlKSlcclxuICBjb25zdCBwYXJ0czogc3RyaW5nW10gPSBbXVxyXG4gIGZvciAoY29uc3QgW2tleSwgdmFsdWVdIG9mIGZsYXR0ZW5Db25maWcoYWZ0ZXIpKSB7XHJcbiAgICBjb25zdCBvbGRWYWx1ZSA9IHByZXYuZ2V0KGtleSlcclxuICAgIGlmIChvbGRWYWx1ZSA9PT0gdmFsdWUpIGNvbnRpbnVlXHJcbiAgICBjb25zdCBsYWJlbCA9IENPTkZJR19MQUJFTFNba2V5XSA/PyBrZXlcclxuICAgIGlmIChrZXkgPT09ICdzbm93bHVtYS53ZWJ1aVBhc3N3b3JkJykge1xyXG4gICAgICBwYXJ0cy5wdXNoKGAke2xhYmVsfTogKFx1NURGMlx1NjUzOVx1NTJBOFx1RkYwQ1x1NEUwRFx1NjI1M1x1NTM3MClgKVxyXG4gICAgICBjb250aW51ZVxyXG4gICAgfVxyXG4gICAgcGFydHMucHVzaChgJHtsYWJlbH06ICR7Zm9ybWF0Q29uZmlnVmFsdWUob2xkVmFsdWUpfSBcdTIxOTIgJHtmb3JtYXRDb25maWdWYWx1ZSh2YWx1ZSl9YClcclxuICB9XHJcbiAgcmV0dXJuIHBhcnRzLmpvaW4oJ1x1RkYxQicpXHJcbn1cclxuXHJcbi8qKiBjcmVhdGVDb250cm9sIFx1NzY4NFx1NTNFRlx1OTAwOVx1NEY5RFx1OEQ1Nlx1RkYxQVx1NUJCRlx1NEUzQlx1ODhDNVx1OTE0RFx1NUM0Mlx1NkNFOFx1NTE2NVx1RkYwQ1x1NTM1NVx1NkQ0Qlx1NEUwRFx1NEYyMFx1NzUyOFx1OUVEOFx1OEJBNFx1ODg0Q1x1NEUzQVx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIENvbnRyb2xEZXBzIHtcclxuICAvKiogXHU0RjFBXHU4QkREXHU1MTk5XHU2NzQzXHU5NjUwXHU3MEVEXHU4ODY4XHVGRjA4YWNjZXNzLmpzb25cdUZGMDlcdUZGMUJcdTZCQ0ZcdTZCMjFcdTYyOTVcdTkwMTJcdTczQjBcdTUzRDZcdTMwMDJcclxuICAgKiAgY29udHJvbCBcdTUxNDhcdTRFOEUgc3RvcmUgcnVudGltZSBcdTUyMUJcdTVFRkFcdUZGMENcdTYyNDBcdTRFRTVcdThGRDlcdTkxQ0NcdTY1MzZcdTYwRjBcdTYwMjdcdTUzRDZcdTUwM0NcdTUxRkRcdTY1NzBcdUZGMENcdTUzRDZcdTRFMERcdTUyMzBcdUZGMDhcdTY3MkFcdTg4QzVcdTkxNERcdUZGMDlcdTY1RjZcdTYyOTVcdTkwMTJcdTk0RkVcdThERUZcdThCQjAgc2tpcFx1MzAwMiAqL1xyXG4gIGFjY2Vzcz86ICgpID0+IERlbGl2ZXJ5QWNjZXNzIHwgdW5kZWZpbmVkXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTUyMUJcdTVFRkFcdTYzQTdcdTUyMzZcdTk3NjJcdTMwMDJcclxuICogQHBhcmFtIGxvZ2dlciBcdTYzRDJcdTRFRjZcdTY1RTVcdTVGRDdcdTU2NjhcdUZGMDhcdTUxODVcdTkwRThcdTYzMDlcdTUzM0FcdTU3REZcdTUzRDYgY29yZSAvIHNub3dsdW1hIFx1NEUyNFx1NEUyQVx1NTFGQVx1NTNFM1x1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gZGVwcyBcdTUzRUZcdTkwMDlcdTRGOURcdThENTZcdUZGMDhcdTVCQkZcdTRFM0JcdTg4QzVcdTkxNERcdTVDNDJcdTZDRThcdTUxNjUgYWNjZXNzIFx1NzBFRFx1ODg2OFx1RkYwOVx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTYzQTdcdTUyMzZcdTk3NjJcdTVCOUVcdTRGOEJcdUZGMENcdTcyQjZcdTYwMDFcdTUxNjhcdTkwRThcdTVDMDFcdTg4QzVcdTU3MjhcdTk1RURcdTUzMDVcdTkxQ0NcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBjcmVhdGVDb250cm9sKGxvZ2dlcjogTG9nZ2VyLCBkZXBzPzogQ29udHJvbERlcHMpOiBMdW1hQ29udHJvbCB7XHJcbiAgY29uc3QgbG9nID0gbG9nZ2VyLmNoaWxkKCdjb3JlJylcclxuXHJcbiAgbGV0IGNmZzogTHVtYUNvbmZpZyA9IGxvYWRDb25maWcoKVxyXG4gIC8qKiBcdTdGMTNcdTVCNThcdTRFMEFcdTRFMDBcdTZCMjFcdTYzQTJcdTZENEJcdTUyMzBcdTc2ODRcdTMwMENTbm93THVtYSBcdTU3MjhcdThGRDBcdTg4NENcdTMwMERcdUZGMDhcdTk3NjJcdTY3N0ZcdTcyQjZcdTYwMDFcdTY2MkZcdTU0MENcdTZCNjVcdTYyRkNcdTc2ODRcdUZGMENcdTYzQTJcdTZENEJcdTU3MjhcdTU0MEVcdTUzRjBcdTUyMzdcdTY1QjBcdUZGMDlcdTMwMDIgKi9cclxuICBsZXQgc25vd2x1bWFSdW5uaW5nID0gZmFsc2VcclxuICAvKiogXHU2QjYzXHU1NzI4XHU2M0EyXHU2RDRCXHU0RTJEXHVGRjFBXHU1NDBDXHU2NUY2XHU2NzY1XHU1MUUwXHU0RTJBIC9zdGF0dXMgXHU1M0VBXHU2M0EyXHU0RTAwXHU2QjIxXHUzMDAyICovXHJcbiAgbGV0IHByb2JpbmdTbm93THVtYSA9IGZhbHNlXHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NzY3Qlx1OEJCMFx1NUY1M1x1NTI0RFx1OTE0RFx1N0Y2RVx1OTFDQ1x1NzY4NFx1NjI0MFx1NjcwOVx1NjU0Rlx1NjExRlx1NTAzQ1x1RkYwOFx1NjNBN1x1NTIzNlx1NTNGMFx1NUJDNlx1NzgwMVx1RkYwOVx1RkYwQ1x1NEZERFx1OEJDMVx1NjVFNVx1NUZEN1x1OTFDQ1x1NTFGQVx1NzNCMFx1NUMzMVx1ODhBQlx1NjJCOVx1NjM4OVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIHN5bmNTZWNyZXRzKCk6IHZvaWQge1xyXG4gICAgcmVnaXN0ZXJTZWNyZXQoY2ZnLnNub3dsdW1hLndlYnVpUGFzc3dvcmQpXHJcbiAgfVxyXG5cclxuICBzeW5jU2VjcmV0cygpXHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NEVDRSBTbm93THVtYSBcdTc2ODRcdTkxNERcdTdGNkVcdTkxQ0NcdThCRkIgT25lQm90IFx1NTczMFx1NTc0MFx1RkYwOFx1NTNFQVx1N0JBMVx1OEJGQlx1RkYwQ1x1NEUwRFx1OEZERVx1NjNBNVx1RkYwOVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjhDMFx1NkQ0Qlx1N0VEM1x1Njc5Q1x1RkYxQlx1NkNBMVx1NTg2Qlx1NzZFRVx1NUY1NVx1NjVGNiBmb3VuZD1mYWxzZVx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIHNub3dsdW1hRW5kcG9pbnQoKTogRGV0ZWN0ZWRFbmRwb2ludCB7XHJcbiAgICBpZiAoIWNmZy5zbm93bHVtYS5kaXIpIHJldHVybiB7IGh0dHBVcmw6ICcnLCB3c1VybDogJycsIGh0dHBUb2tlbjogJycsIHdzVG9rZW46ICcnLCBmb3VuZDogZmFsc2UgfVxyXG4gICAgcmV0dXJuIHJlYWRPbmVCb3RFbmRwb2ludChjZmcuc25vd2x1bWEuZGlyLCBjZmcuYm90UVEpXHJcbiAgfVxyXG5cclxuICAvLyBcdTU1MkZcdTRFMDBcdTYyOTVcdTkwMTJcdTUxRkFcdTUzRTNcdUZGMUFQb2xpY3kgXHU2QkNGXHU2QjIxXHU3M0IwXHU4QkZCXHVGRjBDXHU1NzMwXHU1NzQwXHU2QkNGXHU2QjIxXHU3M0IwXHU4QkZCXHVGRjFCXHU4MUVBXHU2RDRCXHU0RTBFXHU1NDBFXHU3RUVEXHU2QTIxXHU1NzU3XHU5MEZEXHU4RDcwXHU4RkQ5XHU0RTAwXHU0RTJBXHU1QjlFXHU0RjhCXHUzMDAyXHJcbiAgLy8gYWNjZXNzIFx1NzBFRFx1ODg2OFx1NzUzMVx1NUJCRlx1NEUzQlx1ODhDNVx1OTE0RFx1NUM0Mlx1NkNFOFx1NTE2NVx1RkYwOGhvc3QudHMgXHU2M0E1IHJ1bnRpbWUuYWNjZXNzXHVGRjA5XHVGRjBDXHU2Q0ExXHU2Q0U4XHU1MTY1XHU2NUY2XHU2OEMwXHU2N0U1XHU4QkIwIHNraXBcdTMwMDJcclxuICBjb25zdCBkZWxpdmVyeSA9IGNyZWF0ZURlbGl2ZXJ5KHtcclxuICAgIGRhdGFEaXI6IGRhdGFEaXIoKSxcclxuICAgIGVuZHBvaW50OiAoKSA9PiBzbm93bHVtYUVuZHBvaW50KCksXHJcbiAgICBhY2Nlc3M6IGRlcHM/LmFjY2VzcyxcclxuICAgIGxvZzogbG9nZ2VyLmNoaWxkKCdkZWxpdmVyeScpLFxyXG4gIH0pXHJcblxyXG4gIGNvbnN0IHNub3dsdW1hOiBTbm93THVtYU1hbmFnZXIgPSBjcmVhdGVTbm93THVtYU1hbmFnZXIoe1xyXG4gICAgZGlyOiAoKSA9PiBjZmcuc25vd2x1bWEuZGlyLFxyXG4gICAgcG9ydDogKCkgPT4gY2ZnLnNub3dsdW1hLndlYnVpUG9ydCxcclxuICAgIHBhc3N3b3JkOiAoKSA9PiBjZmcuc25vd2x1bWEud2VidWlQYXNzd29yZCxcclxuICAgIGJvdFFROiAoKSA9PiBjZmcuYm90UVEsXHJcbiAgICBlbmRwb2ludDogKCkgPT4gc25vd2x1bWFFbmRwb2ludCgpLFxyXG4gICAgLy8gXHU2M0E3XHU1MjM2XHU1M0YwXHU1QkM2XHU3ODAxXHU3NTMxXHU2M0QyXHU0RUY2XHU4MUVBXHU1MkE4XHU3NTFGXHU2MjEwXHU1RTc2XHU0RkREXHU1QjU4XHVGRjBDXHU0RTNCXHU0RUJBXHU0RTBEXHU3NTI4XHU3QkExXHJcbiAgICBzYXZlUGFzc3dvcmQ6IChwdzogc3RyaW5nLCBhdXRvOiBib29sZWFuKTogdm9pZCA9PiB7XHJcbiAgICAgIGNmZyA9IHNhdmVDb25maWcoeyAuLi5jZmcsIHNub3dsdW1hOiB7IC4uLmNmZy5zbm93bHVtYSwgd2VidWlQYXNzd29yZDogcHcsIHBhc3N3b3JkQXV0bzogYXV0byB9IH0pXHJcbiAgICAgIHN5bmNTZWNyZXRzKClcclxuICAgIH0sXHJcbiAgICBsb2c6IGxvZ2dlci5jaGlsZCgnc25vd2x1bWEnKSxcclxuICB9KVxyXG5cclxuICAvKipcclxuICAgKiBcdTU0MEVcdTUzRjBcdTUyMzdcdTY1QjBcdTMwMENTbm93THVtYSBcdTU3MjhcdThGRDBcdTg4NENcdTMwMERcdTc2ODRcdTdGMTNcdTVCNThcdUZGMDgvc3RhdHVzIFx1NkJDRiAyIFx1NzlEMlx1NEYxQVx1OEMwM1x1NEUwMFx1NkIyMVx1RkYwQ1x1OEZEOVx1OTFDQ1x1NEUwRFx1OTYzQlx1NTg1RVx1NUI4M1x1RkYwOVx1MzAwMlxyXG4gICAqIFx1OTg3QVx1NEZCRlx1OEJBOVx1MzAwQ1FRIFx1NURGMlx1NjNBNVx1NTE2NVx1MzAwRFx1OERERlx1NEUwQVx1NzcxRlx1NUI5RVx1NzJCNlx1NjAwMVx1RkYxQVNub3dMdW1hIFx1NTA1Q1x1NEU4Nlx1MzAwMVFRIFx1NTE3M1x1NEU4Nlx1OTBGRFx1N0I5N1x1NjcyQVx1NjNBNVx1NTE2NVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NTIzN1x1NjVCMFx1NTQwRVx1NzY4NFx1N0VEM1x1Njc5Q1x1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIHJlZnJlc2hTbm93THVtYVJ1bm5pbmcoKTogUHJvbWlzZTxib29sZWFuPiB7XHJcbiAgICBpZiAocHJvYmluZ1Nub3dMdW1hKSByZXR1cm4gc25vd2x1bWFSdW5uaW5nXHJcbiAgICBwcm9iaW5nU25vd0x1bWEgPSB0cnVlXHJcbiAgICB0cnkge1xyXG4gICAgICAvLyBcdTYzRDJcdTRFRjZcdTY1NzBcdTYzNkVcdTg4QUJcdTZFMDVcdThGQzdcdTMwMDFTbm93THVtYSBcdThGRDhcdTc1NTlcdTc3NDBcdTY1RTdcdTUxRURcdTYzNkVcdTY1RjZcdUZGMENcdTUxNDhcdTYyOEFcdTU5MzFcdTY1NDhcdTc2ODRcdTVCQzZcdTc4MDFcdTgxRUFcdTYxMDhcdTYzODlcdUZGMENcdTU0MjZcdTUyMTlcdTRGMUFcdTRFMDBcdTc2RjRcdTc2N0JcdTVGNTVcdTRFMERcdTRFMEFcclxuICAgICAgaWYgKGNmZy5zbm93bHVtYS5kaXIpIGF3YWl0IHNub3dsdW1hLmhlYWxNaXNzaW5nUGFzc3dvcmQoKVxyXG4gICAgICBzbm93bHVtYVJ1bm5pbmcgPSBhd2FpdCBzbm93bHVtYS5ydW5uaW5nKClcclxuICAgIH0gY2F0Y2gge1xyXG4gICAgICBzbm93bHVtYVJ1bm5pbmcgPSBmYWxzZVxyXG4gICAgfSBmaW5hbGx5IHtcclxuICAgICAgcHJvYmluZ1Nub3dMdW1hID0gZmFsc2VcclxuICAgIH1cclxuICAgIHRyeSB7XHJcbiAgICAgIGF3YWl0IHNub3dsdW1hLnJlY29uY2lsZUF0dGFjaChzbm93bHVtYVJ1bm5pbmcpXHJcbiAgICB9IGNhdGNoIHtcclxuICAgICAgLy8gXHU1QkY5XHU4RDI2XHU1OTMxXHU4RDI1XHU0RTBEXHU1RjcxXHU1NENEXHU3MkI2XHU2MDAxXHU2NzJDXHU4RUFCXHVGRjBDXHU0RTBCXHU0RTAwXHU4RjZFXHU1MThEXHU1QkY5XHJcbiAgICB9XHJcbiAgICByZXR1cm4gc25vd2x1bWFSdW5uaW5nXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTYzRDJcdTRFRjZcdTg4QzVcdThGN0RcdTY1RjZcdTU5ODJcdTY3OUNcdTUyRkVcdTRFODZcdTMwMENcdTgxRUFcdTUyQThcdTU0MkZcdTUyQThcdTMwMERcdUZGMUFcdTYyOEEgU25vd0x1bWEgXHU2MkM5XHU4RDc3XHU2NzY1XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICovXHJcbiAgYXN5bmMgZnVuY3Rpb24gYXV0b1N0YXJ0U25vd0x1bWEoKTogUHJvbWlzZTx2b2lkPiB7XHJcbiAgICBjb25zdCBpbnN0ID0gZGV0ZWN0SW5zdGFsbChjZmcuc25vd2x1bWEuZGlyKVxyXG4gICAgaWYgKCFpbnN0Lmluc3RhbGxlZCkge1xyXG4gICAgICBsb2cuaW5mbyhgXHU2Q0ExXHU4MUVBXHU1MkE4XHU1NDJGXHU1MkE4IFNub3dMdW1hXHVGRjFBJHtpbnN0LnJlYXNvbn1gKVxyXG4gICAgICByZXR1cm5cclxuICAgIH1cclxuICAgIGlmIChhd2FpdCBzbm93bHVtYS5ydW5uaW5nKCkpIHtcclxuICAgICAgc25vd2x1bWFSdW5uaW5nID0gdHJ1ZVxyXG4gICAgICBsb2cuaW5mbygnU25vd0x1bWEgXHU1REYyXHU3RUNGXHU1NzI4XHU4RkQwXHU4ODRDJylcclxuICAgICAgcmV0dXJuXHJcbiAgICB9XHJcbiAgICBjb25zdCByZXN1bHQgPSBhd2FpdCBzbm93bHVtYS5zdGFydCgpXHJcbiAgICBzbm93bHVtYVJ1bm5pbmcgPSByZXN1bHQub2tcclxuICAgIGxvZy5pbmZvKGBcdTgxRUFcdTUyQThcdTU0MkZcdTUyQTggU25vd0x1bWFcdUZGMUEke3Jlc3VsdC5tZXNzYWdlfWApXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTYzRDJcdTRFRjZcdTg4QzVcdThGN0RcdTY1RjZcdTU5ODJcdTY3OUNcdTUyRkVcdTRFODZcdTMwMENcdTgxRUFcdTUyQThcdTYzQTVcdTUxNjVcdTMwMERcdUZGMUFcdTYzMDlcdTVERjJcdTRGRERcdTVCNThcdTc2ODRcdTUyQTlcdTYyNEJcdTUzRjdcdTZDRThcdTUxNjVcdUZGMENcdTk2NTBcdTY1RjZcdTkxQ0RcdThCRDVcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICAgKi9cclxuICBhc3luYyBmdW5jdGlvbiBhdXRvQXR0YWNoQm90KCk6IFByb21pc2U8dm9pZD4ge1xyXG4gICAgaWYgKCFjZmcuYm90UVEpIHtcclxuICAgICAgbG9nLmluZm8oJ1x1NkNBMVx1ODFFQVx1NTJBOFx1NjNBNVx1NTE2NVx1RkYxQVx1OEZEOFx1NkNBMVx1NTg2Qlx1NTJBOVx1NjI0QiBRUSBcdTUzRjcnKVxyXG4gICAgICByZXR1cm5cclxuICAgIH1cclxuICAgIGlmICghKGF3YWl0IHNub3dsdW1hLnJ1bm5pbmcoKSkpIHtcclxuICAgICAgbG9nLmluZm8oJ1x1NkNBMVx1ODFFQVx1NTJBOFx1NjNBNVx1NTE2NVx1RkYxQVNub3dMdW1hIFx1NkNBMVx1NTcyOFx1OEZEMFx1ODg0QycpXHJcbiAgICAgIHJldHVyblxyXG4gICAgfVxyXG4gICAgY29uc3QgZGVhZGxpbmUgPSBEYXRlLm5vdygpICsgQVVUT19BVFRBQ0hfV0lORE9XXHJcbiAgICBmb3IgKDs7KSB7XHJcbiAgICAgIGNvbnN0IHJlc3VsdCA9IGF3YWl0IHNub3dsdW1hLmF0dGFjaEJvdCgpXHJcbiAgICAgIGlmIChyZXN1bHQub2spIHJldHVyblxyXG4gICAgICBpZiAoRGF0ZS5ub3coKSA+PSBkZWFkbGluZSkgcmV0dXJuXHJcbiAgICAgIGF3YWl0IG5ldyBQcm9taXNlKChyZXNvbHZlKSA9PiBzZXRUaW1lb3V0KHJlc29sdmUsIEFVVE9fQVRUQUNIX0lOVEVSVkFMKSlcclxuICAgIH1cclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NjJGQ1x1NEUwMFx1NEVGRFx1OTc2Mlx1Njc3Rlx1ODk4MVx1NzY4NFx1NUI4Q1x1NjU3NFx1NzJCNlx1NjAwMVx1RkYwOFx1OTc2Mlx1Njc3Rlx1NkJDRiAyIFx1NzlEMlx1OEY2RVx1OEJFMlx1NEUwMFx1NkIyMVx1RkYwOVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NzJCNlx1NjAwMVx1NUJGOVx1OEM2MVx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIHN0YXR1cygpOiBQYW5lbFN0YXR1cyB7XHJcbiAgICBjb25zdCBpbnN0OiBJbnN0YWxsSW5mbyA9IGRldGVjdEluc3RhbGwoY2ZnLnNub3dsdW1hLmRpcilcclxuICAgIGNvbnN0IGF1dG8gPSBzbm93bHVtYUVuZHBvaW50KClcclxuICAgIGNvbnN0IHdlYnVpU3RhdGUgPSBzbm93bHVtYS5sb2dpblN0YXRlKClcclxuICAgIC8vIFx1NTNFQVx1NTcyOFx1NTQwRVx1NTNGMFx1NjNBMlx1MzAwQ1Nub3dMdW1hIFx1NTcyOFx1NEUwRFx1NTcyOFx1OEREMVx1MzAwRFx1RkYxQlx1NzY3Qlx1NUY1NVx1NjYyRlx1NjBGMFx1NjAyN1x1NzY4NFx1RkYwQ1x1OEY2RVx1OEJFMlx1N0VERFx1NEUwRFx1ODlFNlx1NTNEMSAvYXBpL2xvZ2luXHJcbiAgICB2b2lkIHJlZnJlc2hTbm93THVtYVJ1bm5pbmcoKVxyXG4gICAgcmV0dXJuIHtcclxuICAgICAgb2s6IHRydWUsXHJcbiAgICAgIGJvdFFROiBjZmcuYm90UVEsXHJcbiAgICAgIGJvdE5pY2tuYW1lOiBzbm93bHVtYS5ib3ROaWNrbmFtZSxcclxuICAgICAgc25vd2x1bWE6IHtcclxuICAgICAgICBkaXI6IGNmZy5zbm93bHVtYS5kaXIsXHJcbiAgICAgICAgaW5zdGFsbGVkOiBpbnN0Lmluc3RhbGxlZCxcclxuICAgICAgICByZWFzb246IGluc3QucmVhc29uLFxyXG4gICAgICAgIHZlcnNpb246IGluc3QudmVyc2lvbixcclxuICAgICAgICBlbmRwb2ludEZvdW5kOiBhdXRvLmZvdW5kLFxyXG4gICAgICAgIGh0dHBVcmw6IGF1dG8uaHR0cFVybCxcclxuICAgICAgICB3c1VybDogYXV0by53c1VybCxcclxuICAgICAgICBydW5uaW5nOiBzbm93bHVtYVJ1bm5pbmcsXHJcbiAgICAgICAgc3RhcnRpbmc6IHNub3dsdW1hLmlzU3RhcnRpbmcoKSxcclxuICAgICAgICBhdXRvU3RhcnQ6IGNmZy5zbm93bHVtYS5hdXRvU3RhcnQsXHJcbiAgICAgICAgb3duczogc25vd2x1bWEub3duc1Byb2Nlc3MsXHJcbiAgICAgICAgd2VidWk6IHtcclxuICAgICAgICAgIHVybDogc25vd2x1bWEud2VidWlVcmwsXHJcbiAgICAgICAgICBsb2dnZWRJbjogd2VidWlTdGF0ZS5vayxcclxuICAgICAgICAgIG1lc3NhZ2U6IHdlYnVpU3RhdGUubWVzc2FnZSxcclxuICAgICAgICAgIGNvZGU6IHdlYnVpU3RhdGUuY29kZSxcclxuICAgICAgICAgIHBhc3N3b3JkQXV0bzogY2ZnLnNub3dsdW1hLnBhc3N3b3JkQXV0byxcclxuICAgICAgICB9LFxyXG4gICAgICAgIGF0dGFjaDogc25vd2x1bWEubGFzdEF0dGFjaCxcclxuICAgICAgfSxcclxuICAgICAgY29uZmlnRmlsZTogY29uZmlnRmlsZSgpLFxyXG4gICAgICBkb3dubG9hZFBhZ2U6IERPV05MT0FEX1BBR0UsXHJcbiAgICAgIGxvZ3M6IGxvZ2dlci5yZWNlbnQoMjAwKSxcclxuICAgIH1cclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1OTc2Mlx1Njc3Rlx1NzBCOVx1MzAwQ1x1NTQyRlx1NTJBOCBTbm93THVtYVx1MzAwRFx1RkYxQVx1NjJDOVx1OEQ3N1x1OEZEQlx1N0EwQlx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NTQyRlx1NTJBOFx1N0VEM1x1Njc5Q1x1NEUwRVx1NEUwMFx1NTNFNVx1OEJERFx1OEJGNFx1NjYwRVx1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIHNub3dsdW1hU3RhcnQoKTogUHJvbWlzZTx7IG9rOiBib29sZWFuOyBtZXNzYWdlOiBzdHJpbmcgfT4ge1xyXG4gICAgY29uc3QgcmVzdWx0ID0gYXdhaXQgc25vd2x1bWEuc3RhcnQoKVxyXG4gICAgc25vd2x1bWFSdW5uaW5nID0gcmVzdWx0Lm9rIHx8IChhd2FpdCBzbm93bHVtYS5ydW5uaW5nKCkpXHJcbiAgICByZXR1cm4gcmVzdWx0XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTk3NjJcdTY3N0ZcdTcwQjlcdTMwMENcdTYzQTVcdTUxNjVcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTMwMERcdUZGMUFcdTUzRUFcdTdFRDlcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTZDRThcdTUxNjVcdTMwMDJcclxuICAgKiBAcGFyYW0gcGlkIFx1NjMwN1x1NUI5QVx1ODk4MVx1NkNFOFx1NTE2NVx1NzY4NFx1OEZEQlx1N0EwQlx1NTNGN1x1RkYwOFx1NTQxMVx1NUJGQ1x1OTAxMFx1ODg0Q1x1NkNFOFx1NTE2NVx1NjVGNlx1NEYyMFx1RkYwOVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjNBNVx1NTE2NVx1N0VEM1x1Njc5Q1x1NEUwRVx1NEUwMFx1NTNFNVx1OEJERFx1OEJGNFx1NjYwRVx1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIHNub3dsdW1hQXR0YWNoKHBpZD86IG51bWJlcik6IFByb21pc2U8eyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nIH0+IHtcclxuICAgIGNvbnN0IHJlc3VsdCA9IGF3YWl0IHNub3dsdW1hLmF0dGFjaEJvdChwaWQpXHJcbiAgICByZXR1cm4geyBvazogcmVzdWx0Lm9rLCBtZXNzYWdlOiByZXN1bHQubWVzc2FnZSB9XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTY0QTRcdTk1MDBcdTY3RDBcdTRFMkFcdThGREJcdTdBMEJcdTc2ODRcdTZDRThcdTUxNjVcdTMwMDJcclxuICAgKiBAcGFyYW0gcGlkIFx1NjMwN1x1NUI5QVx1OEZEQlx1N0EwQlx1NTNGN1x1RkYxQlx1NEUwRFx1NEYyMFx1NjVGNlx1NjRBNFx1OTUwMFx1NjcwMFx1OEZEMVx1NEUwMFx1NkIyMVx1NkNFOFx1NTE2NVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjRBNFx1OTUwMFx1N0VEM1x1Njc5Q1x1NEUwRVx1NEUwMFx1NTNFNVx1OEJERFx1OEJGNFx1NjYwRVx1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIHNub3dsdW1hVW5sb2FkKHBpZD86IG51bWJlcik6IFByb21pc2U8eyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nIH0+IHtcclxuICAgIHJldHVybiBzbm93bHVtYS51bmxvYWRMYXN0KHBpZClcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1OEJGQiBRUSBcdThGREJcdTdBMEJcdTUyMTdcdTg4NjhcdUZGMDhcdTk3NjJcdTY3N0ZcdTMwMENcdTc3MEJcdTc3MEJcdTY3MDlcdTU0RUFcdTRFOUIgUVEgXHU4RkRCXHU3QTBCXHUzMDBEXHVGRjA5XHUzMDAyXHJcbiAgICogXHU4QkE0XHU0RTBEXHU1MUZBXHU1M0Y3XHU3Njg0XHU4RkRCXHU3QTBCXHU0RjFBXHU4QkE5IFNub3dMdW1hIFx1OTFDRFx1NjVCMFx1NjNBMlx1NkQ0Qlx1NEUwMFx1NkIyMVx1OEQyNlx1NTNGN1x1RkYxQVx1NUI4M1x1NzY4NFx1OEQyNlx1NTNGN1x1N0YxM1x1NUI1OFx1NTNFQVx1NTcyOFx1MzAwQ1x1ODEwRlx1MzAwRFx1NjVGNlx1NTIzN1x1NjVCMFx1RkYwQ1xyXG4gICAqIFx1OTAwMFx1NTFGQVx1NTE4RFx1NzY3Qlx1NUY1NVx1NTQwRVx1NTNFRlx1ODBGRFx1NEUwMFx1NzZGNFx1OEZENFx1NTZERVx1NjVFN1x1NzY4NCBudWxsXHVGRjBDXHU1MTQ5XHU5NzYwXHU4QkZCXHU1MjE3XHU4ODY4XHU3RUEwXHU2QjYzXHU0RTBEXHU4RkM3XHU2NzY1XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU4RkRCXHU3QTBCXHU1MjE3XHU4ODY4XHVGRjFCXHU2M0E3XHU1MjM2XHU1M0YwXHU3NjdCXHU0RTBEXHU0RTBBXHU2NUY2IG9rPWZhbHNlICsgXHU1MzlGXHU1NkUwXHUzMDAyXHJcbiAgICovXHJcbiAgYXN5bmMgZnVuY3Rpb24gc25vd2x1bWFQcm9jZXNzZXMoKTogUHJvbWlzZTx7IG9rOiBib29sZWFuOyBtZXNzYWdlPzogc3RyaW5nOyBsaXN0OiBTbm93THVtYVByb2Nlc3NbXSB9PiB7XHJcbiAgICB0cnkge1xyXG4gICAgICBjb25zdCBsaXN0ID0gYXdhaXQgc25vd2x1bWEucHJvY2Vzc2VzKClcclxuICAgICAgY29uc3QgcmVmcmVzaGVkID0gYXdhaXQgUHJvbWlzZS5hbGwoXHJcbiAgICAgICAgbGlzdC5tYXAoYXN5bmMgKGl0ZW0pID0+IHtcclxuICAgICAgICAgIGxvZy5pbmZvKGBcdThGREJcdTdBMEIgJHtpdGVtLnBpZH0gXHU3Njg0XHU4RDI2XHU1M0Y3ICB1aW46ICR7aXRlbS51aW59YClcclxuICAgICAgICAgIGlmIChpdGVtLnVpbikgcmV0dXJuIGl0ZW1cclxuICAgICAgICAgIHRyeSB7XHJcbiAgICAgICAgICAgIHJldHVybiAoYXdhaXQgc25vd2x1bWEucmVmcmVzaFByb2Nlc3MoaXRlbS5waWQpKSA/PyBpdGVtXHJcbiAgICAgICAgICB9IGNhdGNoIHtcclxuICAgICAgICAgICAgLy8gXHU1MzU1XHU0RTJBXHU4RkRCXHU3QTBCXHU1MjM3XHU2NUIwXHU1OTMxXHU4RDI1XHU0RTBEXHU1RjcxXHU1NENEXHU2NTc0XHU1RjIwXHU1MjE3XHU4ODY4XHVGRjFBXHU0RkREXHU3NTU5XHU1MzlGXHU2ODM3XHVGRjBDXHU0RTNCXHU0RUJBXHU4RkQ4XHU4MEZEXHU3NzBCXHU1MjMwXHU1MTc2XHU0RUQ2XHU4RkRCXHU3QTBCXHJcbiAgICAgICAgICAgIHJldHVybiBpdGVtXHJcbiAgICAgICAgICB9XHJcbiAgICAgICAgfSksXHJcbiAgICAgIClcclxuICAgICAgcmV0dXJuIHtcclxuICAgICAgICBvazogdHJ1ZSxcclxuICAgICAgICBsaXN0OiByZWZyZXNoZWQsXHJcbiAgICAgICAgbWVzc2FnZTogcmVmcmVzaGVkLmxlbmd0aCA/ICcnIDogJ1Nub3dMdW1hIFx1OEZEOFx1NkNBMVx1NzcwQlx1NTIzMCBRUSBcdThGREJcdTdBMEJcdUZGMUFcdTUxNDhcdTYyOEFcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTkwQTNcdTRFMkEgUVEgXHU2MjUzXHU1RjAwJyxcclxuICAgICAgfVxyXG4gICAgfSBjYXRjaCAoZXJyb3IpIHtcclxuICAgICAgcmV0dXJuIHsgb2s6IGZhbHNlLCBtZXNzYWdlOiBkZXNjcmliZVByb2Nlc3NMaXN0RXJyb3IoZXJyb3IpLCBsaXN0OiBbXSB9XHJcbiAgICB9XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdThCQTlcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTdFRDlcdTdCQTFcdTc0MDZcdTU0NThcdTUzRDFcdTRFMDBcdTY3NjFcdTgxRUFcdTZENEJcdTZEODhcdTYwNkZcdUZGMUFcdTUxNDhcdTc4NkVcdThCQTRcdTkxNERcdTdGNkVcdTU0OEMgU25vd0x1bWEgXHU5MEZEXHU1NzI4XHU0RjREXHVGRjBDXHU1MThEXHU4RDcwXHU3RURGXHU0RTAwXHU2Mjk1XHU5MDEyXHU1MUZBXHU1M0UzXHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU1M0QxXHU5MDAxXHU3RUQzXHU2NzlDXHU0RTBFXHU0RTAwXHU1M0U1XHU4QkREXHU4QkY0XHU2NjBFXHUzMDAyXHJcbiAgICovXHJcbiAgYXN5bmMgZnVuY3Rpb24gc25vd2x1bWFUZXN0U2VuZCgpOiBQcm9taXNlPHsgb2s6IGJvb2xlYW47IG1lc3NhZ2U6IHN0cmluZyB9PiB7XHJcbiAgICBjb25zdCBib3QgPSBjZmcuYm90UVEudHJpbSgpXHJcbiAgICBjb25zdCBvd25lciA9IGNmZy51c2VyUVEudHJpbSgpXHJcbiAgICBpZiAoIS9eXFxkezUsMTF9JC8udGVzdChib3QpKSByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6ICdcdTY3M0FcdTU2NjhcdTRFQkEgUVEgXHU1M0Y3XHU4OTgxIDV+MTEgXHU0RjREXHU3RUFGXHU2NTcwXHU1QjU3JyB9XHJcbiAgICBpZiAoIS9eXFxkezUsMTF9JC8udGVzdChvd25lcikpIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogJ1x1N0JBMVx1NzQwNlx1NTQ1OCBRUSBcdTUzRjdcdTg5ODEgNX4xMSBcdTRGNERcdTdFQUZcdTY1NzBcdTVCNTcnIH1cclxuICAgIGlmIChib3QgPT09IG93bmVyKSByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6ICdcdTdCQTFcdTc0MDZcdTU0NTggUVEgXHU1M0Y3XHU1NDhDXHU2NzNBXHU1NjY4XHU0RUJBIFFRIFx1NTNGN1x1NEUwRFx1ODBGRFx1NzZGOFx1NTQwQycgfVxyXG4gICAgY29uc3QgaW5zdDogSW5zdGFsbEluZm8gPSBkZXRlY3RJbnN0YWxsKGNmZy5zbm93bHVtYS5kaXIpXHJcbiAgICBpZiAoIWluc3QuaW5zdGFsbGVkKSByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6IGluc3QucmVhc29uIH1cclxuICAgIGlmICghKGF3YWl0IHNub3dsdW1hLnJ1bm5pbmcoKSkpIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogJ1Nub3dMdW1hIFx1NkNBMVx1NTcyOFx1OEZEMFx1ODg0Q1x1RkYxQVx1NTE0OFx1NjI4QVx1NUI4M1x1NTQyRlx1NTJBOFx1OEQ3N1x1Njc2NScgfVxyXG4gICAgY29uc3QgcmVzdWx0ID0gYXdhaXQgZGVsaXZlcnkuZGVsaXZlcih7XHJcbiAgICAgIHRhcmdldDogeyBraW5kOiAncHJpdmF0ZScsIHVzZXJJZDogb3duZXIgfSxcclxuICAgICAgdGV4dDogJ1x1MzAxMEx1bWEgXHU4MUVBXHU2RDRCXHUzMDExXHU2NTM2XHU1MjMwXHU4RkQ5XHU2NzYxXHU2RDg4XHU2MDZGXHU4QkY0XHU2NjBFXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU1REYyXHU3RUNGXHU4MEZEXHU2QjYzXHU1RTM4XHU1M0QxXHU2RDg4XHU2MDZGXHU0RTg2XHUzMDAyJyxcclxuICAgICAgb3JpZ2luOiAnc2VsZi10ZXN0JyxcclxuICAgICAgcmVhc29uOiAnXHU1NDExXHU1QkZDIC8gXHU4RkRFXHU2M0E1XHU5NzYyXHU2NzdGXHU3Njg0XHU4MUVBXHU2RDRCXHU2RDg4XHU2MDZGJyxcclxuICAgIH0pXHJcbiAgICBpZiAocmVzdWx0LnN0YXR1cyA9PT0gJ3NlbnQnKSB7XHJcbiAgICAgIGxvZy5pbmZvKCdcdTgxRUFcdTZENEJcdTZEODhcdTYwNkZcdTVERjJcdTUzRDFcdTUyMzBcdTdCQTFcdTc0MDZcdTU0NTggUVEnKVxyXG4gICAgICByZXR1cm4geyBvazogdHJ1ZSwgbWVzc2FnZTogJ1x1ODFFQVx1NkQ0Qlx1NkQ4OFx1NjA2Rlx1NURGMlx1NTNEMVx1NTFGQScgfVxyXG4gICAgfVxyXG4gICAgbG9nLndhcm4oYFx1ODFFQVx1NkQ0Qlx1NkQ4OFx1NjA2Rlx1NkNBMVx1NTNEMVx1NTFGQVx1NTNCQlx1RkYxQSR7cmVzdWx0Lm1lc3NhZ2V9YClcclxuICAgIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogcmVzdWx0Lm1lc3NhZ2UgfVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU5MUNEXHU3RjZFXHU2M0E3XHU1MjM2XHU1M0YwXHU1QkM2XHU3ODAxXHVGRjFBXHU1MDVDIFNub3dMdW1hIFx1MjE5MiBcdTUyMjBcdTY1RTdcdTUxRURcdTYzNkUgXHUyMTkyIFx1NzUyOFx1NjNEMlx1NEVGNlx1NzUxRlx1NjIxMFx1NzY4NFx1NjVCMFx1NUJDNlx1NzgwMVx1OTFDRFx1NTQyRlx1MzAwMlxyXG4gICAqIFx1NzUyOFx1NEU4RVx1MzAwQ1x1NEU0Qlx1NTI0RFx1NjI0Qlx1NTJBOFx1OEJCRVx1OEZDN1x1NUJDNlx1NzgwMVx1RkYwQ1x1NjNEMlx1NEVGNlx1NzY3Qlx1NEUwRFx1NEUwQVx1MzAwRFx1NzY4NFx1NjBDNVx1NTFCNVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1N0VEM1x1Njc5Q1x1NEUwRVx1NEUwMFx1NTNFNVx1OEJERFx1OEJGNFx1NjYwRVx1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIHNub3dsdW1hUmVzZXRQYXNzd29yZCgpOiBQcm9taXNlPHsgb2s6IGJvb2xlYW47IG1lc3NhZ2U6IHN0cmluZyB9PiB7XHJcbiAgICBjb25zdCByZXN1bHQgPSBhd2FpdCBzbm93bHVtYS5yZXNldFBhc3N3b3JkKClcclxuICAgIHNub3dsdW1hUnVubmluZyA9IHJlc3VsdC5vayB8fCAoYXdhaXQgc25vd2x1bWEucnVubmluZygpKVxyXG4gICAgcmV0dXJuIHJlc3VsdFxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU1NzI4XHU3Q0ZCXHU3RURGXHU2NTg3XHU0RUY2XHU3QkExXHU3NDA2XHU1NjY4XHU5MUNDXHU2MjUzXHU1RjAwXHU2NUU1XHU1RkQ3XHU2NTg3XHU0RUY2XHU1OTM5XHVGRjA4XHU0RTBEXHU1QjU4XHU1NzI4XHU1QzMxXHU1MTQ4XHU1RUZBXHU1MUZBXHU2NzY1XHVGRjA5XHUzMDAyXHJcbiAgICogXHU0RTBEXHU4MEZEXHU1RTI2IHdpbmRvd3NIaWRlXHVGRjFBTm9kZSBcdTRGMUFcdTYyOEFcdTVCODNcdTdGRkJcdThCRDFcdTYyMTAgU1RBUlRVUElORk8gXHU3Njg0IFNXX0hJREVcdUZGMENcdThENDRcdTZFOTBcdTdCQTFcdTc0MDZcdTU2NjhcdTdBOTdcdTUzRTNcdTRGMUFcdThEREZcdTc3NDBcdTg4QUJcdTk2OTBcdTg1Q0ZcdUZGMDhcdTYyNTNcdTVGMDBcdTUzNzRcdTc3MEJcdTRFMERcdTg5QzFcdUZGMDlcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTdFRDNcdTY3OUNcdTRFMEVcdTY1ODdcdTRFRjZcdTU5MzlcdThERUZcdTVGODRcdTMwMDJcclxuICAgKi9cclxuICBhc3luYyBmdW5jdGlvbiBvcGVuTG9nc0RpcigpOiBQcm9taXNlPHsgb2s6IGJvb2xlYW47IG1lc3NhZ2U6IHN0cmluZyB9PiB7XHJcbiAgICBjb25zdCBkaXIgPSBlbnN1cmVEaXIoZGF0YURpcignbG9ncycpKVxyXG4gICAgcmV0dXJuIG5ldyBQcm9taXNlKChyZXNvbHZlKSA9PiB7XHJcbiAgICAgIGNvbnN0IGNoaWxkID0gc3Bhd24oJ2V4cGxvcmVyLmV4ZScsIFtkaXJdLCB7IGRldGFjaGVkOiB0cnVlLCBzdGRpbzogJ2lnbm9yZScgfSlcclxuICAgICAgY2hpbGQub25jZSgnZXJyb3InLCAoZXJyb3I6IEVycm9yKSA9PiB7XHJcbiAgICAgICAgbG9nLndhcm4oYFx1NjI1M1x1NUYwMFx1NjVFNVx1NUZEN1x1NjU4N1x1NEVGNlx1NTkzOVx1NTkzMVx1OEQyNVx1RkYxQSR7ZXJyb3IubWVzc2FnZX1gKVxyXG4gICAgICAgIHJlc29sdmUoeyBvazogZmFsc2UsIG1lc3NhZ2U6IGBcdTYyNTNcdTRFMERcdTVGMDBcdTY1RTVcdTVGRDdcdTY1ODdcdTRFRjZcdTU5MzlcdUZGMUEke2Vycm9yLm1lc3NhZ2V9YCB9KVxyXG4gICAgICB9KVxyXG4gICAgICBjaGlsZC5vbmNlKCdzcGF3bicsICgpID0+IHtcclxuICAgICAgICBjaGlsZC51bnJlZigpXHJcbiAgICAgICAgcmVzb2x2ZSh7IG9rOiB0cnVlLCBtZXNzYWdlOiBgXHU2NUU1XHU1RkQ3XHU2NTg3XHU0RUY2XHU1OTM5XHU3NkVFXHU1RjU1XHVGRjFBJHtkaXJ9YCB9KVxyXG4gICAgICB9KVxyXG4gICAgfSlcclxuICB9XHJcblxyXG4gIHJldHVybiB7XHJcbiAgICAvKipcclxuICAgICAqIFx1NjNEMlx1NEVGNlx1ODhDNVx1OEY3RFx1NjVGNlx1OEMwM1x1NzUyOFx1RkYxQVx1NTE0OFx1NjMwOVx1OTcwMFx1NjJDOVx1OEQ3NyBTbm93THVtYVx1RkYwQ1x1NTE4RFx1NjMwOVx1OTcwMFx1ODFFQVx1NTJBOFx1NjNBNVx1NTE2NVx1NTJBOVx1NjI0Qlx1NTNGN1x1MzAwMlxyXG4gICAgICogQHJldHVybnMgXHU0RTI0XHU5ODc5XHU5MEZEXHU1QzNEXHU1MjlCXHU1MDVBXHU1QjhDXHVGRjA4XHU2MjE2XHU1OTMxXHU4RDI1XHU4QkIwXHU2NUU1XHU1RkQ3XHVGRjA5XHU1NDBFIHJlc29sdmVcdTMwMDJcclxuICAgICAqL1xyXG4gICAgc3RhcnQoKTogUHJvbWlzZTx2b2lkPiB7XHJcbiAgICAgIHJldHVybiAoYXN5bmMgKCkgPT4ge1xyXG4gICAgICAgIGlmIChjZmcuc25vd2x1bWEuYXV0b1N0YXJ0KSBhd2FpdCBhdXRvU3RhcnRTbm93THVtYSgpXHJcbiAgICAgICAgaWYgKGNmZy5hdXRvQXR0YWNoKSBhd2FpdCBhdXRvQXR0YWNoQm90KClcclxuICAgICAgfSkoKS5jYXRjaCgoZXJyb3I6IHVua25vd24pID0+IHtcclxuICAgICAgICBsb2cud2FybignXHU4MUVBXHU1MkE4XHU1NDJGXHU1MkE4IC8gXHU4MUVBXHU1MkE4XHU2M0E1XHU1MTY1XHU1MUZBXHU5NTE5XHVGRjFBJywgKGVycm9yIGFzIEVycm9yKS5tZXNzYWdlKVxyXG4gICAgICB9KVxyXG4gICAgfSxcclxuICAgIHN0b3AoKTogdm9pZCB7XHJcbiAgICAgIHNub3dsdW1hLmRpc3Bvc2UoKVxyXG4gICAgfSxcclxuICAgIHN0YXR1cyxcclxuICAgIGNvbmZpZygpOiB7IG9rOiB0cnVlOyBjb25maWc6IEx1bWFDb25maWc7IGNvbmZpZ0ZpbGU6IHN0cmluZyB9IHtcclxuICAgICAgcmV0dXJuIHsgb2s6IHRydWUsIGNvbmZpZzogY2ZnLCBjb25maWdGaWxlOiBjb25maWdGaWxlKCkgfVxyXG4gICAgfSxcclxuICAgIHNhdmUocGF0Y2g6IHVua25vd24pOiB7IG9rOiB0cnVlOyBjb25maWc6IEx1bWFDb25maWc7IHN0YXR1czogUGFuZWxTdGF0dXMgfSB7XHJcbiAgICAgIGNvbnN0IGJlZm9yZSA9IGNmZ1xyXG4gICAgICBjZmcgPSBzYXZlQ29uZmlnKG1lcmdlQ29uZmlnKGNmZywgcGF0Y2gpKVxyXG4gICAgICBzeW5jU2VjcmV0cygpXHJcbiAgICAgIGNvbnN0IGNoYW5nZXMgPSBkZXNjcmliZUNvbmZpZ0NoYW5nZXMoYmVmb3JlLCBjZmcpXHJcbiAgICAgIGxvZy5pbmZvKGNoYW5nZXMgPyBgXHU5MTREXHU3RjZFXHU1REYyXHU0RkREXHU1QjU4XHVGRjFBJHtjaGFuZ2VzfWAgOiAnXHU5MTREXHU3RjZFXHU1REYyXHU0RkREXHU1QjU4XHVGRjFBXHU2Q0ExXHU2NzA5XHU1M0Q4XHU1MzE2JylcclxuICAgICAgcmV0dXJuIHsgb2s6IHRydWUsIGNvbmZpZzogY2ZnLCBzdGF0dXM6IHN0YXR1cygpIH1cclxuICAgIH0sXHJcbiAgICBsb2dzKGxpbWl0ID0gMjAwKTogeyBvazogdHJ1ZTsgbG9nczogTG9nRW50cnlbXSB9IHtcclxuICAgICAgcmV0dXJuIHsgb2s6IHRydWUsIGxvZ3M6IGxvZ2dlci5yZWNlbnQobGltaXQpIH1cclxuICAgIH0sXHJcbiAgICByZXNldCgpOiB7IG9rOiB0cnVlOyBjb25maWc6IEx1bWFDb25maWc7IHN0YXR1czogUGFuZWxTdGF0dXMgfSB7XHJcbiAgICAgIC8vIFx1NTE0OFx1NkUwNVx1NEYxQVx1OEJERFx1N0YxM1x1NUI1OFx1RkYwQ1x1OTA3Rlx1NTE0RFx1OTFDRFx1N0Y2RVx1NTQwRVx1OEZEOFx1NjYzRVx1NzkzQVx1NjVFN1x1NzY4NFx1NjNBNVx1NTE2NVx1N0VEM1x1OEJCQSAvIFx1NjYzNVx1NzlGMCAvIFx1NzY3Qlx1NUY1NSB0b2tlblxyXG4gICAgICBzbm93bHVtYS5yZXNldCgpXHJcbiAgICAgIHNub3dsdW1hUnVubmluZyA9IGZhbHNlXHJcbiAgICAgIHRyeSB7XHJcbiAgICAgICAgcm1TeW5jKGRhdGFEaXIoKSwgeyByZWN1cnNpdmU6IHRydWUsIGZvcmNlOiB0cnVlIH0pXHJcbiAgICAgIH0gY2F0Y2ggKGVycm9yKSB7XHJcbiAgICAgICAgbG9nLndhcm4oYFx1NTIyMFx1OTY2NFx1NjNEMlx1NEVGNlx1NjU3MFx1NjM2RVx1NzZFRVx1NUY1NVx1NTkzMVx1OEQyNVx1RkYxQSR7KGVycm9yIGFzIEVycm9yKS5tZXNzYWdlfWApXHJcbiAgICAgIH1cclxuICAgICAgbG9nZ2VyLmNsZWFyKClcclxuICAgICAgY2ZnID0gbG9hZENvbmZpZygpXHJcbiAgICAgIGxvZy5pbmZvKCdcdTVERjJcdTZFMDVcdTdBN0FcdTYzRDJcdTRFRjZcdTY1NzBcdTYzNkVcdUZGMUFcdTkxNERcdTdGNkVcdTU0OENcdTY1RTVcdTVGRDdcdTU2REVcdTUyMzBcdTUyMURcdTU5Q0JcdTcyQjZcdTYwMDEnKVxyXG4gICAgICByZXR1cm4geyBvazogdHJ1ZSwgY29uZmlnOiBjZmcsIHN0YXR1czogc3RhdHVzKCkgfVxyXG4gICAgfSxcclxuICAgIG9wZW5Mb2dzRGlyLFxyXG4gICAgY2hlY2tEaXIoZGlyOiBzdHJpbmcpOiB7IG9rOiB0cnVlOyBpbnN0YWxsZWQ6IGJvb2xlYW47IHJlYXNvbjogc3RyaW5nOyB2ZXJzaW9uOiBzdHJpbmcgfSB7XHJcbiAgICAgIGNvbnN0IGluc3Q6IEluc3RhbGxJbmZvID0gZGV0ZWN0SW5zdGFsbCh0eXBlb2YgZGlyID09PSAnc3RyaW5nJyA/IGRpciA6ICcnKVxyXG4gICAgICByZXR1cm4geyBvazogdHJ1ZSwgaW5zdGFsbGVkOiBpbnN0Lmluc3RhbGxlZCwgcmVhc29uOiBpbnN0LnJlYXNvbiwgdmVyc2lvbjogaW5zdC52ZXJzaW9uIH1cclxuICAgIH0sXHJcbiAgICBzbm93bHVtYVN0YXJ0LFxyXG4gICAgc25vd2x1bWFBdHRhY2gsXHJcbiAgICBzbm93bHVtYVVubG9hZCxcclxuICAgIHNub3dsdW1hUHJvY2Vzc2VzLFxyXG4gICAgc25vd2x1bWFUZXN0U2VuZCxcclxuICAgIHNub3dsdW1hUmVzZXRQYXNzd29yZCxcclxuICAgIHNub3dsdW1hUGFzc3dvcmQoKTogeyBvazogdHJ1ZTsgcGFzc3dvcmQ6IHN0cmluZzsgYXV0bzogYm9vbGVhbiB9IHtcclxuICAgICAgcmV0dXJuIHsgb2s6IHRydWUsIHBhc3N3b3JkOiBzbm93bHVtYS5wYXNzd29yZCgpLCBhdXRvOiBjZmcuc25vd2x1bWEucGFzc3dvcmRBdXRvIH1cclxuICAgIH0sXHJcbiAgICBlbmRwb2ludCgpOiBEZXRlY3RlZEVuZHBvaW50IHtcclxuICAgICAgcmV0dXJuIHNub3dsdW1hRW5kcG9pbnQoKVxyXG4gICAgfSxcclxuICAgIGRlbGl2ZXJ5LFxyXG4gIH1cclxufVxyXG4iLCAiLy8gTHVtYSBcdTAwQjcgXHU5MTREXHU3RjZFXHU4QkZCXHU1MTk5XHVGRjFBXHU5RUQ4XHU4QkE0XHU1MDNDXHUzMDAxXHU3QzdCXHU1NzhCXHU2NTM2XHU3QTg0XHUzMDAxXHU1NDA4XHU1RTc2XHU5NzYyXHU2NzdGXHU2M0QwXHU0RUE0XHU3Njg0XHU4ODY1XHU0RTAxXHUzMDAyXHJcbi8vXHJcbi8vIFx1NEUwRFx1NTA1QSB6b2RcdUZGMUFcdTVCNTdcdTZCQjVcdTVDMzFcdTkwQTNcdTRFNDhcdTUxRTBcdTRFMkFcdUZGMENcdTYyNEJcdTUxOTlcdTY1MzZcdTdBODRcdTUxRkRcdTY1NzBcdTVERjJcdTdFQ0ZcdTU5MUZcdTc1MjhcdUZGMENcdTRFNUZcdTkwN0ZcdTUxNERcdTVGMTVcdTUxNjVcdThGRDBcdTg4NENcdTY1RjZcdTRGOURcdThENTZcdTMwMDJcclxuLy8gXHU5MTREXHU3RjZFXHU4NDNEXHU1NzI4IH4vLmRzaC9wbHVnaW5zLWRhdGEvbHVtYS9jb25maWcuanNvblx1RkYwQ1x1OTc2Mlx1Njc3Rlx1NTNFRlx1NEVFNVx1OTAxQVx1OEZDNyAvbHVtYS9hcGkvY29uZmlnIFx1NjUzOVx1MzAwMlxyXG5cclxuaW1wb3J0IHsgY29uZmlnRmlsZSwgcmVhZEpzb24sIHdyaXRlSnNvbiB9IGZyb20gJy4vc3RvcmUuanMnXHJcblxyXG4vKiogU25vd0x1bWEgXHU3NkY4XHU1MTczXHU3Njg0XHU5MTREXHU3RjZFXHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgU25vd0x1bWFDb25maWcge1xyXG4gIC8qKiBcdTRFM0JcdTRFQkFcdTgxRUFcdTVERjFcdTg5RTNcdTUzOEJcdTUxRkFcdTY3NjVcdTc2ODQgU25vd0x1bWEgXHU3NkVFXHU1RjU1XHVGRjFCXHU3QTdBID0gXHU4RkQ4XHU2Q0ExXHU1ODZCXHUzMDAyICovXHJcbiAgZGlyOiBzdHJpbmdcclxuICAvKiogXHU2M0QyXHU0RUY2XHU4OEM1XHU4RjdEXHVGRjA4PSBcdTU0MkZcdTUyQTggRFNIXHVGRjA5XHU2NUY2XHU5ODdBXHU2MjRCXHU1NDJGXHU1MkE4IFNub3dMdW1hXHVGRjFCXHU5NzYyXHU2NzdGXHU0RTBBXHU3Njg0XHU1RjAwXHU1MTczXHVGRjBDXHU5RUQ4XHU4QkE0XHU1MTczXHUzMDAyICovXHJcbiAgYXV0b1N0YXJ0OiBib29sZWFuXHJcbiAgLyoqIFNub3dMdW1hIFx1NjNBN1x1NTIzNlx1NTNGMFx1RkYwOFdlYlVJXHVGRjA5XHU3QUVGXHU1M0UzXHVGRjFBXHU4QzAzXHU1QjgzXHU3Njg0XHU3QkExXHU3NDA2XHU2M0E1XHU1M0UzXHU4OTgxXHU3NTI4XHVGRjBDXHU5RUQ4XHU4QkE0IDUwOTlcdTMwMDIgKi9cclxuICB3ZWJ1aVBvcnQ6IG51bWJlclxyXG4gIC8qKiBcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQzZcdTc4MDFcdUZGMUFcdTYzRDJcdTRFRjZcdTgxRUFcdTUyQThcdTc1MUZcdTYyMTBcdTVFNzZcdTRGRERcdTVCNThcdUZGMENcdTc1MjhcdTY3NjVcdTc2N0JcdTVGNTVcdTVCODNcdTc2ODRcdTdCQTFcdTc0MDZcdTYzQTVcdTUzRTNcdUZGMDhcdTYzQTVcdTUxNjVcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTMwMDFcdTU0MENcdTYxMEZcdTUzNEZcdThCQUVcdUZGMDlcdTMwMDIgKi9cclxuICB3ZWJ1aVBhc3N3b3JkOiBzdHJpbmdcclxuICAvKiogXHU1QkM2XHU3ODAxXHU2NjJGXHU2M0QyXHU0RUY2XHU4MUVBXHU1MkE4XHU3NTFGXHU2MjEwXHU3Njg0XHVGRjA4XHU5NzYyXHU2NzdGXHU1M0VGXHU0RUU1XHU2NjNFXHU3OTNBXHU1MUZBXHU2NzY1XHVGRjBDXHU0RTNCXHU0RUJBXHU4MUVBXHU1REYxXHU4QkJFXHU3Njg0XHU1MjE5XHU2NjNFXHU3OTNBXHU0RTNBXHU3QTdBXHVGRjA5XHUzMDAyICovXHJcbiAgcGFzc3dvcmRBdXRvOiBib29sZWFuXHJcbn1cclxuXHJcbi8qKiBcdTYzRDJcdTRFRjZcdTUxNjhcdTkwRThcdTkxNERcdTdGNkVcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBMdW1hQ29uZmlnIHtcclxuICAvKiogXHU2NzNBXHU1NjY4XHU0RUJBIFFRIFx1NTNGN1x1RkYxQlx1NzUyOFx1Njc2NVx1NTcyOCBTbm93THVtYSBcdTkxQ0NcdThCQTRcdTUxRkFcdThCRTVcdTZDRThcdTUxNjVcdTU0RUFcdTRFMkEgUVEgXHU4RkRCXHU3QTBCXHUzMDAyICovXHJcbiAgYm90UVE6IHN0cmluZ1xyXG4gIC8qKiBcdTRFM0JcdTRFQkEgUVEgXHU1M0Y3XHVGRjFCXHU2NzQzXHU5NjUwXHU1MjI0XHU2NUFEXHU3NTI4XHVGRjBDXHU2M0QyXHU0RUY2XHU1M0VBXHU2NzBEXHU1MkExXHU4RkQ5XHU0RTJBXHU1M0Y3XHUzMDAyICovXHJcbiAgdXNlclFROiBzdHJpbmdcclxuICAvKiogXHU2M0QyXHU0RUY2XHU4OEM1XHU4RjdEXHVGRjA4PSBcdTU0MkZcdTUyQTggRFNIXHVGRjA5XHU2NUY2XHU3NTI4XHU1REYyXHU0RkREXHU1QjU4XHU3Njg0XHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU4MUVBXHU1MkE4XHU2M0E1XHU1MTY1XHVGRjFCXHU5NzYyXHU2NzdGXHU1RjAwXHU1MTczXHVGRjBDXHU5RUQ4XHU4QkE0XHU1MTczXHUzMDAyICovXHJcbiAgYXV0b0F0dGFjaDogYm9vbGVhblxyXG4gIHNub3dsdW1hOiBTbm93THVtYUNvbmZpZ1xyXG59XHJcblxyXG4vKiogXHU5RUQ4XHU4QkE0XHU5MTREXHU3RjZFXHVGRjFBXHU1MTY4XHU5MEU4XHU0RTNBXHU3QTdBXHUzMDAyXHU3QTdBXHU3NkVFXHU1RjU1ID0gXHU2Q0ExXHU4OEM1IFNub3dMdW1hXHUzMDAyICovXHJcbmV4cG9ydCBjb25zdCBERUZBVUxUX0NPTkZJRzogTHVtYUNvbmZpZyA9IHtcclxuICBib3RRUTogJycsXHJcbiAgdXNlclFROiAnJyxcclxuICBhdXRvQXR0YWNoOiBmYWxzZSxcclxuICBzbm93bHVtYTogeyBkaXI6ICcnLCBhdXRvU3RhcnQ6IGZhbHNlLCB3ZWJ1aVBvcnQ6IDUwOTksIHdlYnVpUGFzc3dvcmQ6ICcnLCBwYXNzd29yZEF1dG86IGZhbHNlIH0sXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTYyOEFcdTY3MkFcdTc3RTVcdTUwM0NcdTY1MzZcdTdBODRcdTYyMTBcdTVCNTdcdTdCMjZcdTRFMzJcdUZGMDhcdTUzQkJcdTYzODlcdTk5OTZcdTVDM0VcdTdBN0FcdTc2N0RcdUZGMDlcdUZGMENcdTk3NUVcdTVCNTdcdTdCMjZcdTRFMzJcdTRFMDBcdTVGOEJcdTVGNTNcdTdBN0FcdTMwMDJcclxuICogQHBhcmFtIHZhbHVlIFx1NTkxNlx1OTBFOFx1NEYyMFx1OEZEQlx1Njc2NVx1NzY4NFx1NTAzQ1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTY1MzZcdTdBODRcdTU0MEVcdTc2ODRcdTVCNTdcdTdCMjZcdTRFMzJcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIGFzU3RyaW5nKHZhbHVlOiB1bmtub3duKTogc3RyaW5nIHtcclxuICByZXR1cm4gdHlwZW9mIHZhbHVlID09PSAnc3RyaW5nJyA/IHZhbHVlLnRyaW0oKSA6ICcnXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTYyOEFcdTY3MkFcdTc3RTVcdTUwM0NcdTY1MzZcdTdBODRcdTYyMTBcdTVFMDNcdTVDMTRcdUZGMDhcdTUzRUFcdTY3MDlcdTc3MUZcdTZCNjNcdTc2ODQgdHJ1ZSAvIGZhbHNlIFx1NjI0RFx1N0I5N1x1NjU3MFx1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gdmFsdWUgXHU1OTE2XHU5MEU4XHU0RjIwXHU4RkRCXHU2NzY1XHU3Njg0XHU1MDNDXHUzMDAyXHJcbiAqIEBwYXJhbSBmYWxsYmFjayBcdTRFMERcdTY2MkZcdTVFMDNcdTVDMTRcdTY1RjZcdTc1MjhcdTc2ODRcdTlFRDhcdThCQTRcdTUwM0NcdTMwMDJcclxuICogQHJldHVybnMgXHU2NTM2XHU3QTg0XHU1NDBFXHU3Njg0XHU1RTAzXHU1QzE0XHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiBhc0Jvb2xlYW4odmFsdWU6IHVua25vd24sIGZhbGxiYWNrOiBib29sZWFuKTogYm9vbGVhbiB7XHJcbiAgcmV0dXJuIHR5cGVvZiB2YWx1ZSA9PT0gJ2Jvb2xlYW4nID8gdmFsdWUgOiBmYWxsYmFja1xyXG59XHJcblxyXG4vKipcclxuICogXHU2MjhBXHU2NzJBXHU3N0U1XHU1MDNDXHU2NTM2XHU3QTg0XHU2MjEwXHU1NDA4XHU2Q0Q1XHU3QUVGXHU1M0UzXHU1M0Y3XHVGRjA4MVx1MjAxMzY1NTM1XHVGRjA5XHUzMDAyXHJcbiAqIEBwYXJhbSB2YWx1ZSBcdTU5MTZcdTkwRThcdTRGMjBcdThGREJcdTY3NjVcdTc2ODRcdTUwM0NcdUZGMDhcdTY1NzBcdTVCNTdcdTYyMTZcdTY1NzBcdTVCNTdcdTVCNTdcdTdCMjZcdTRFMzJcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIGZhbGxiYWNrIFx1NEUwRFx1NTQwOFx1NkNENVx1NjVGNlx1NzUyOFx1NzY4NFx1OUVEOFx1OEJBNFx1N0FFRlx1NTNFM1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTY1MzZcdTdBODRcdTU0MEVcdTc2ODRcdTdBRUZcdTUzRTNcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIGFzUG9ydCh2YWx1ZTogdW5rbm93biwgZmFsbGJhY2s6IG51bWJlcik6IG51bWJlciB7XHJcbiAgY29uc3QgcGFyc2VkID0gdHlwZW9mIHZhbHVlID09PSAnbnVtYmVyJyA/IHZhbHVlIDogdHlwZW9mIHZhbHVlID09PSAnc3RyaW5nJyA/IE51bWJlcih2YWx1ZSkgOiBOdW1iZXIuTmFOXHJcbiAgcmV0dXJuIE51bWJlci5pc0ludGVnZXIocGFyc2VkKSAmJiBwYXJzZWQgPiAwICYmIHBhcnNlZCA8IDY1NTM2ID8gcGFyc2VkIDogZmFsbGJhY2tcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NjI4QVx1NTkxNlx1OTBFOFx1NjU3MFx1NjM2RVx1NjUzNlx1N0E4NFx1NjIxMFx1OTE0RFx1N0Y2RVx1NUJGOVx1OEM2MVx1RkYwQ1x1N0YzQVx1NUI1N1x1NkJCNVx1NTg2Qlx1OUVEOFx1OEJBNFx1NTAzQ1x1MzAwMlxyXG4gKiBcdTc1MjhcdTRFOEVcdTMwMENcdThCRkJcdTY1ODdcdTRFRjZcdTMwMERcdTU0OENcdTMwMENcdThCRkJcdTk3NjJcdTY3N0ZcdTYzRDBcdTRFQTRcdTc2ODQgSlNPTlx1MzAwRFx1NEUyNFx1NTkwNFx1MzAwMlxyXG4gKiBAcGFyYW0gcmF3IFx1NjcyQVx1NzdFNVx1N0VEM1x1Njc4NFx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTVCOENcdTY1NzRcdTkxNERcdTdGNkVcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBub3JtYWxpemVDb25maWcocmF3OiB1bmtub3duKTogTHVtYUNvbmZpZyB7XHJcbiAgY29uc3Qgc3JjID0gKHJhdyAmJiB0eXBlb2YgcmF3ID09PSAnb2JqZWN0JyA/IHJhdyA6IHt9KSBhcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPlxyXG4gIGNvbnN0IHNub3dsdW1hID0gKHNyYy5zbm93bHVtYSAmJiB0eXBlb2Ygc3JjLnNub3dsdW1hID09PSAnb2JqZWN0JyA/IHNyYy5zbm93bHVtYSA6IHt9KSBhcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPlxyXG4gIGNvbnN0IGF1dG9TdGFydCA9IGFzQm9vbGVhbihzbm93bHVtYS5hdXRvU3RhcnQsIERFRkFVTFRfQ09ORklHLnNub3dsdW1hLmF1dG9TdGFydClcclxuICByZXR1cm4ge1xyXG4gICAgYm90UVE6IGFzU3RyaW5nKHNyYy5ib3RRUSksXHJcbiAgICB1c2VyUVE6IGFzU3RyaW5nKHNyYy51c2VyUVEpLFxyXG4gICAgLy8gXHU4MUVBXHU1MkE4XHU2M0E1XHU1MTY1XHU0RjlEXHU4RDU2IFNub3dMdW1hIFx1NTcyOFx1OEZEMFx1ODg0Q1x1RkYxQVx1NkNBMVx1NUYwMFx1ODFFQVx1NTJBOFx1NTQyRlx1NTJBOFx1NjVGNlx1OEZEOVx1NEUyQVx1NUYwMFx1NTE3M1x1NkNBMVx1NjcwOVx1NjEwRlx1NEU0OVx1RkYwQ1x1N0VERlx1NEUwMFx1NjUzNlx1NjIxMCBmYWxzZVxyXG4gICAgYXV0b0F0dGFjaDogYXV0b1N0YXJ0ID8gYXNCb29sZWFuKHNyYy5hdXRvQXR0YWNoLCBERUZBVUxUX0NPTkZJRy5hdXRvQXR0YWNoKSA6IGZhbHNlLFxyXG4gICAgc25vd2x1bWE6IHtcclxuICAgICAgZGlyOiBhc1N0cmluZyhzbm93bHVtYS5kaXIpLFxyXG4gICAgICBhdXRvU3RhcnQsXHJcbiAgICAgIHdlYnVpUG9ydDogYXNQb3J0KHNub3dsdW1hLndlYnVpUG9ydCwgREVGQVVMVF9DT05GSUcuc25vd2x1bWEud2VidWlQb3J0KSxcclxuICAgICAgd2VidWlQYXNzd29yZDogYXNTdHJpbmcoc25vd2x1bWEud2VidWlQYXNzd29yZCksXHJcbiAgICAgIHBhc3N3b3JkQXV0bzogYXNCb29sZWFuKHNub3dsdW1hLnBhc3N3b3JkQXV0bywgREVGQVVMVF9DT05GSUcuc25vd2x1bWEucGFzc3dvcmRBdXRvKSxcclxuICAgIH0sXHJcbiAgfVxyXG59XHJcblxyXG4vKipcclxuICogXHU3NTI4XHU5NzYyXHU2NzdGXHU2M0QwXHU0RUE0XHU3Njg0XHU4ODY1XHU0RTAxXHU4OTg2XHU3NkQ2XHU3M0IwXHU2NzA5XHU5MTREXHU3RjZFXHVGRjFBXHU1M0VBXHU4QkE0XHU1MUZBXHU3M0IwXHU0RTE0XHU2NjJGXHU1QjU3XHU3QjI2XHU0RTMyXHU3Njg0XHU1QjU3XHU2QkI1XHVGRjBDXHU1MTc2XHU0RjU5XHU0RkREXHU2MzAxXHU1MzlGXHU1MDNDXHUzMDAyXHJcbiAqIEBwYXJhbSBiYXNlIFx1NzNCMFx1NjcwOVx1OTE0RFx1N0Y2RVx1MzAwMlxyXG4gKiBAcGFyYW0gcGF0Y2ggXHU5NzYyXHU2NzdGXHU2M0QwXHU0RUE0XHU3Njg0XHU2NzJBXHU3N0U1XHU3RUQzXHU2Nzg0XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NTQwOFx1NUU3Nlx1NTQwRVx1NzY4NFx1NjVCMFx1OTE0RFx1N0Y2RVx1RkYwOFx1NEUwRFx1NTE5OVx1NzZEOFx1RkYwOVx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIG1lcmdlQ29uZmlnKGJhc2U6IEx1bWFDb25maWcsIHBhdGNoOiB1bmtub3duKTogTHVtYUNvbmZpZyB7XHJcbiAgY29uc3Qgc3JjID0gKHBhdGNoICYmIHR5cGVvZiBwYXRjaCA9PT0gJ29iamVjdCcgPyBwYXRjaCA6IHt9KSBhcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPlxyXG4gIGNvbnN0IHBpY2sgPSAob2JqOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiwga2V5OiBzdHJpbmcsIGZhbGxiYWNrOiBzdHJpbmcpOiBzdHJpbmcgPT4ge1xyXG4gICAgY29uc3QgdmFsdWUgPSBvYmpba2V5XVxyXG4gICAgcmV0dXJuIHR5cGVvZiB2YWx1ZSA9PT0gJ3N0cmluZycgPyB2YWx1ZS50cmltKCkgOiBmYWxsYmFja1xyXG4gIH1cclxuICBjb25zdCBwaWNrQm9vbGVhbiA9IChvYmo6IFJlY29yZDxzdHJpbmcsIHVua25vd24+LCBrZXk6IHN0cmluZywgZmFsbGJhY2s6IGJvb2xlYW4pOiBib29sZWFuID0+IHtcclxuICAgIGNvbnN0IHZhbHVlID0gb2JqW2tleV1cclxuICAgIHJldHVybiB0eXBlb2YgdmFsdWUgPT09ICdib29sZWFuJyA/IHZhbHVlIDogZmFsbGJhY2tcclxuICB9XHJcbiAgY29uc3QgcGlja1BvcnQgPSAob2JqOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiwga2V5OiBzdHJpbmcsIGZhbGxiYWNrOiBudW1iZXIpOiBudW1iZXIgPT4ge1xyXG4gICAgcmV0dXJuIGFzUG9ydChvYmpba2V5XSwgZmFsbGJhY2spXHJcbiAgfVxyXG4gIGNvbnN0IHNub3dsdW1hID0gKHNyYy5zbm93bHVtYSAmJiB0eXBlb2Ygc3JjLnNub3dsdW1hID09PSAnb2JqZWN0JyA/IHNyYy5zbm93bHVtYSA6IHt9KSBhcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPlxyXG4gIGNvbnN0IGF1dG9TdGFydCA9IHBpY2tCb29sZWFuKHNub3dsdW1hLCAnYXV0b1N0YXJ0JywgYmFzZS5zbm93bHVtYS5hdXRvU3RhcnQpXHJcbiAgcmV0dXJuIHtcclxuICAgIGJvdFFROiBwaWNrKHNyYywgJ2JvdFFRJywgYmFzZS5ib3RRUSksXHJcbiAgICB1c2VyUVE6IHBpY2soc3JjLCAndXNlclFRJywgYmFzZS51c2VyUVEpLFxyXG4gICAgLy8gXHU4MUVBXHU1MkE4XHU2M0E1XHU1MTY1XHU0RjlEXHU4RDU2IFNub3dMdW1hIFx1NTcyOFx1OEZEMFx1ODg0Q1x1RkYxQVx1NkNBMVx1NUYwMFx1ODFFQVx1NTJBOFx1NTQyRlx1NTJBOFx1NjVGNlx1OEZEOVx1NEUyQVx1NUYwMFx1NTE3M1x1NkNBMVx1NjcwOVx1NjEwRlx1NEU0OVx1RkYwQ1x1N0VERlx1NEUwMFx1NjUzNlx1NjIxMCBmYWxzZVxyXG4gICAgYXV0b0F0dGFjaDogYXV0b1N0YXJ0ID8gcGlja0Jvb2xlYW4oc3JjLCAnYXV0b0F0dGFjaCcsIGJhc2UuYXV0b0F0dGFjaCkgOiBmYWxzZSxcclxuICAgIHNub3dsdW1hOiB7XHJcbiAgICAgIGRpcjogcGljayhzbm93bHVtYSwgJ2RpcicsIGJhc2Uuc25vd2x1bWEuZGlyKSxcclxuICAgICAgYXV0b1N0YXJ0LFxyXG4gICAgICB3ZWJ1aVBvcnQ6IHBpY2tQb3J0KHNub3dsdW1hLCAnd2VidWlQb3J0JywgYmFzZS5zbm93bHVtYS53ZWJ1aVBvcnQpLFxyXG4gICAgICB3ZWJ1aVBhc3N3b3JkOiBwaWNrKHNub3dsdW1hLCAnd2VidWlQYXNzd29yZCcsIGJhc2Uuc25vd2x1bWEud2VidWlQYXNzd29yZCksXHJcbiAgICAgIHBhc3N3b3JkQXV0bzogcGlja0Jvb2xlYW4oc25vd2x1bWEsICdwYXNzd29yZEF1dG8nLCBiYXNlLnNub3dsdW1hLnBhc3N3b3JkQXV0byksXHJcbiAgICB9LFxyXG4gIH1cclxufVxyXG5cclxuLyoqXHJcbiAqIFx1OEJGQlx1OTE0RFx1N0Y2RVx1RkYxQVx1NjU4N1x1NEVGNlx1NEUwRFx1NUI1OFx1NTcyOFx1NjIxNlx1NUI1N1x1NkJCNVx1NTc0Rlx1NEU4Nlx1OTBGRFx1OTAwMFx1NTZERVx1OUVEOFx1OEJBNFx1NTAzQ1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTVCOENcdTY1NzRcdTkxNERcdTdGNkVcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBsb2FkQ29uZmlnKCk6IEx1bWFDb25maWcge1xyXG4gIHJldHVybiBub3JtYWxpemVDb25maWcocmVhZEpzb248dW5rbm93bj4oY29uZmlnRmlsZSgpLCBERUZBVUxUX0NPTkZJRykpXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTUxOTlcdTkxNERcdTdGNkVcdUZGMUFcdTUxNDhcdTY1MzZcdTdBODRcdTUxOERcdTg0M0RcdTc2RDhcdUZGMENcdTRGRERcdThCQzFcdTc4QzFcdTc2RDhcdTRFMEFcdTZDMzhcdThGRENcdTY2MkZcdTVCOENcdTY1NzRcdTdFRDNcdTY3ODRcdTMwMDJcclxuICogQHBhcmFtIG5leHQgXHU1Rjg1XHU0RkREXHU1QjU4XHU3Njg0XHU5MTREXHU3RjZFXHVGRjA4XHU1M0VGXHU0RUU1XHU2NjJGXHU0RUZCXHU2MTBGXHU3RUQzXHU2Nzg0XHVGRjA5XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NUI5RVx1OTY0NVx1NTE5OVx1OEZEQlx1NTNCQlx1NzY4NFx1OTE0RFx1N0Y2RVx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIHNhdmVDb25maWcobmV4dDogdW5rbm93bik6IEx1bWFDb25maWcge1xyXG4gIGNvbnN0IGNvbmZpZyA9IG5vcm1hbGl6ZUNvbmZpZyhuZXh0KVxyXG4gIHdyaXRlSnNvbihjb25maWdGaWxlKCksIGNvbmZpZylcclxuICByZXR1cm4gY29uZmlnXHJcbn1cclxuIiwgIi8vIEx1bWEgXHUwMEI3IFx1NjI5NVx1OTAxMlx1NTUyRlx1NEUwMFx1NTFGQVx1NTNFM1x1RkYwOFx1NTIwNlx1NkI2NVx1NUI5RVx1NzNCMFx1NjVCOVx1Njg0OFx1N0IyQyAyIFx1NkI2NVx1RkYwOVxuLy9cbi8vIFx1NjI0MFx1NjcwOVx1NUJGOVx1NTkxNlx1NTNEMVx1OTAwMVx1OTBGRFx1NUZDNVx1OTg3Qlx1OEQ3MFx1OEZEOVx1OTFDQ1x1RkYwQ1x1OTg3QVx1NUU4Rlx1NTZGQVx1NUI5QVx1RkYxQVxuLy8gICBcdTc2RUVcdTY4MDdcdTg5RTNcdTY3OTAgXHUyMTkyIFx1NEYxQVx1OEJERFx1NTE5OVx1Njc0M1x1OTY1MCBcdTIxOTIgbWFzdGVyU3dpdGNoIFx1MjE5MiBjYXBhYmlsaXRpZXMgXHUyMTkyIFx1N0Y1MVx1NTE3M1x1NTczMFx1NTc0MCBcdTIxOTIgXHU5NjUwXHU5ODkxIFx1MjE5MiBcdTUzRDFcdTkwMDEgXHUyMTkyIFx1NUJBMVx1OEJBMVxuLy9cbi8vIFx1NEUyNFx1NUM0Mlx1Njc0M1x1OTY1MFx1NTcyOFx1OEZEOVx1OTFDQ1x1NjUzNlx1NTNFM1x1RkYwQ1x1NTNENlx1NEVBNFx1OTZDNlx1RkYwOEFORFx1RkYwOVx1RkYwQ1x1OEMwMVx1OTBGRFx1NTNFQVx1ODBGRFx1NjJEMlx1MzAwMVx1NEUwRFx1ODBGRFx1OEQ4QVx1OEZDN1x1NUJGOVx1NjVCOVx1NjUzRVx1ODg0Q1x1RkYxQVxuLy8gICAtIGFjY2Vzc1x1RkYwOGFjY2Vzcy5qc29uIFx1NzBFRFx1ODg2OFx1RkYwOVx1RkYxQVx1OEZEOVx1NEUyQVx1NEYxQVx1OEJERFx1NTFDNlx1NEUwRFx1NTFDNlx1NTE5OVx1RkYwQ1x1NjczQVx1NTY2OFx1NjM4OFx1NEU4OCAvIFx1NjRBNFx1OTUwMFx1RkYwQ1x1NjRBNFx1OTUwMFx1NEUwQlx1NEUwMFx1Njc2MVx1NTM3M1x1NzUxRlx1NjU0OFx1RkYxQlxuLy8gICAtIHBvbGljeVx1RkYwOHBvbGljeS5qc29uIFx1NTE2OFx1NUM0MFx1NTlGRlx1NjAwMVx1RkYwOVx1RkYxQVx1NjU3NFx1NEY1M1x1NTFDNlx1NEUwRFx1NTFDNlx1MzAwMVx1NTNEMVx1NTkxQVx1NUZFQlx1RkYwQ1x1NEVCQVx1NjI0Qlx1NjUzOVx1MzAwMVx1NzBFRFx1NzUxRlx1NjU0OFx1MzAwMlxuLy8gXHU0RTNCXHU0RUJBXHU3OUMxXHU4MDRBXHU5MDFBXHU5MDUzXHVGRjFBYWNjZXNzIFx1NjA1Mlx1NTNFRlx1NTE5OVx1RkYwOFx1NEVFM1x1NzgwMVx1NzdFRFx1OERFRlx1RkYwOVx1MzAwMVx1OTY1MFx1OTg5MVx1OEM0MVx1NTE0RFx1RkYwOFx1NEZERFx1NUU5NVx1OTAxQVx1NzdFNVx1NEUwRFx1ODhBQlx1NkQyQVx1NkNEQlx1NjJENlx1N0QyRlx1RkYwOVx1RkYwQ1xuLy8gICBcdTRGNDZcdTYwM0JcdTVGMDBcdTUxNzMgLyBcdTgwRkRcdTUyOUJcdTY4QzBcdTY3RTVcdTcxNjdcdTYyRTZcdTIwMTRcdTIwMTRcdTkwQTNcdTY2MkZcdTRFQkFcdTgwODlcdTYwMjVcdTUwNUNcdTRFMEVcdTUxNjhcdTVDNDBcdTU5RkZcdTYwMDFcdTMwMDJcbi8vXG4vLyAgIC0gUG9saWN5IFx1NkJDRlx1NkIyMVx1NzNCMFx1OEJGQlx1RkYwOHNyYy9kZWxpdmVyeS9wb2xpY3kudHNcdUZGMDlcdUZGMENcdTY1MzlcdTY1ODdcdTRFRjZcdTRFMERcdTc1MjhcdTkxQ0RcdTU0MkZcdUZGMUJcbi8vICAgLSBcdTk2NTBcdTk4OTFcdTYzMDlcdTUyQThcdTRGNUNcdTUwNUFcdTUxODVcdTVCNThcdTZFRDFcdTUyQThcdTdBOTdcdTUzRTNcdUZGMDhcdTkxQ0RcdTU0MkZcdTZFMDVcdTk2RjZcdUZGMENcdTY3MkNcdTZCNjVcdTRFMERcdTg0M0RcdTc2RDhcdUZGMDlcdUZGMUJcbi8vICAgLSBcdTZCQ0ZcdTZCMjFcdTVDMURcdThCRDVcdTkwRkRcdTUxOTkgPGRhdGFEaXI+L2RlbGl2ZXJ5Lmpzb25sXHVGRjFBXHU4QzAxXHUzMDAxXHU1M0QxXHU1MjMwXHU1NEVBXHUzMDAxXHU1MTg1XHU1QkI5XHUzMDAxXHU2QkNGXHU5MDUzXHU2OEMwXHU2N0U1XHU3Njg0XHU3RUQzXHU2NzlDXHVGRjFCXG4vLyAgIC0gXHU2MkFCXHU5NzMyIC8gXHU1QkExXHU2Mjc5IC8gXHU2NTRGXHU2MTFGXHU1QjU3XHU2QkI1XHU3QjQ5XHU1NDBFXHU3RUVEXHU3RUY0XHU1RUE2XHU1MjMwXHU1QkY5XHU1RTk0XHU2QjY1XHU5QUE0XHU1MThEXHU1RjgwXHU4RkQ5XHU2NzYxXHU3QkExXHU5MDUzXHU5MUNDXHU2M0QyXHU2OEMwXHU2N0U1XHUzMDAyXG4vL1xuLy8gXHU5RUQ4XHU4QkE0XHU0RjIwXHU4RjkzXHU1QzMxXHU2NjJGIE9uZUJvdCBIVFRQXHVGRjA4Y2FsbEFjdGlvblx1RkYwOVx1MzAwMlx1NkQ0Qlx1OEJENVx1NkNFOFx1NTE2NSBzZW5kIFx1NTM3M1x1NTNFRlx1NjM2Mlx1NjIxMFx1NTA0N1x1N0Y1MVx1NTE3M1x1MzAwMlxuXG5pbXBvcnQgeyBhcHBlbmRGaWxlU3luYywgbWtkaXJTeW5jIH0gZnJvbSAnbm9kZTpmcydcbmltcG9ydCB7IGpvaW4gfSBmcm9tICdub2RlOnBhdGgnXG5cbmltcG9ydCB0eXBlIHsgTG9nU2luayB9IGZyb20gJy4uL2NvcmUvbG9nZ2VyLmpzJ1xuaW1wb3J0IHsgcmVkYWN0IH0gZnJvbSAnLi4vY29yZS9yZWRhY3QuanMnXG5pbXBvcnQgeyBjYWxsQWN0aW9uLCBlcnJvckRldGFpbCwgZmFpbFRleHQgfSBmcm9tICcuLi9vbmVib3QvYWN0aW9uLmpzJ1xuaW1wb3J0IHR5cGUgeyBPbmVCb3RFbmRwb2ludCB9IGZyb20gJy4uL29uZWJvdC90eXBlcy5qcydcbmltcG9ydCB7IGNyZWF0ZVBvbGljeVN0b3JlIH0gZnJvbSAnLi9wb2xpY3kuanMnXG5pbXBvcnQgdHlwZSB7IFBvbGljeSB9IGZyb20gJy4vcG9saWN5LmpzJ1xuXG4vKiogXHU2Mjk1XHU5MDEyXHU3NkVFXHU2ODA3XHVGRjFBXHU3OUMxXHU4MDRBXHU2N0QwXHU0RUJBXHVGRjBDXHU2MjE2XHU1M0QxXHU1MjMwXHU2N0QwXHU0RTJBXHU3RkE0XHUzMDAyICovXG5leHBvcnQgdHlwZSBEZWxpdmVyeVRhcmdldCA9IHsga2luZDogJ3ByaXZhdGUnOyB1c2VySWQ6IHN0cmluZyB9IHwgeyBraW5kOiAnZ3JvdXAnOyBncm91cElkOiBzdHJpbmcgfVxuXG4vKiogXHU0RjFBXHU4QkREXHU1MTk5XHU2NzQzXHU5NjUwXHU1MUZBXHU1M0UzXHVGRjFBQWNjZXNzU3RvcmVcdUZGMDhjb3JlL3N0b3JlL2FjY2Vzcy50c1x1RkYwOVx1N0VEM1x1Njc4NFx1NEUwQVx1NUMzMVx1NkVFMVx1OERCM1x1NUI4M1x1MzAwMiAqL1xuZXhwb3J0IGludGVyZmFjZSBEZWxpdmVyeUFjY2VzcyB7XG4gIC8qKiBcdThCRTVcdTRGMUFcdThCRERcdTczQjBcdTU3MjhcdTgwRkRcdTRFMERcdTgwRkRcdTUxOTlcdUZGMDhhY2Nlc3MuanNvbiBcdTcwRURcdTg4NjhcdUZGMUJcdTRFM0JcdTRFQkFcdTc5QzFcdTgwNEFcdTYwNTIgdHJ1ZVx1RkYwOVx1MzAwMiAqL1xuICBjYW5Xcml0ZShjaGF0SWQ6IHN0cmluZyk6IGJvb2xlYW5cbiAgLyoqIFx1NEUzQlx1NEVCQVx1NzlDMVx1ODA0QVx1NzY4NFx1NEYxQVx1OEJERCBpZFx1RkYwOFx1NUY2Mlx1NTk4MiBwcml2YXRlOjEwMDAxXHVGRjA5XHVGRjFCXHU2Q0ExXHU5MTREXHU0RTNCXHU0RUJBXHU1M0Y3XHU2NUY2XHU0RTNBXHU3QTdBXHU0RTMyXHUzMDAyICovXG4gIG93bmVyQ2hhdElkKCk6IHN0cmluZ1xufVxuXG4vKiogXHU2Mjk1XHU5MDEyXHU3RUQzXHU2NzlDXHVGRjFBc2VudCBcdTg4NjhcdTc5M0FcdTc3MUZcdTc2ODRcdTUzRDFcdTUxRkFcdTUzQkJcdTRFODZcdUZGMENcdTUxNzZcdTRGNTlcdTkwRkRcdTUzRUFcdTUxOTlcdTVCQTFcdThCQTFcdTMwMDIgKi9cbmV4cG9ydCB0eXBlIERlbGl2ZXJ5U3RhdHVzID0gJ3NlbnQnIHwgJ2Jsb2NrZWQnIHwgJ3JhdGUtbGltaXRlZCcgfCAnZmFpbGVkJ1xuXG4vKiogXHU1MzU1XHU5MDUzXHU2OEMwXHU2N0U1XHU3Njg0XHU3RUQzXHU2NzlDXHUzMDAyc2tpcCBcdTg4NjhcdTc5M0FcdTUyNERcdTVFOEZcdTY4QzBcdTY3RTVcdTY3MkFcdTkwMUFcdThGQzdcdUZGMENcdThGRDlcdTRFMDBcdTkwNTNcdTZDQTFcdTY3MDlcdTYyNjdcdTg4NENcdTMwMDIgKi9cbmV4cG9ydCBpbnRlcmZhY2UgRGVsaXZlcnlDaGVjayB7XG4gIC8qKiBcdTY4QzBcdTY3RTVcdTU0MERcdUZGMUF0YXJnZXQgLyBtYXN0ZXJTd2l0Y2ggLyBjYXBhYmlsaXR5IC8gZW5kcG9pbnQgLyByYXRlTGltaXQgLyBzZW5kXHUzMDAyICovXG4gIG5hbWU6IHN0cmluZ1xuICAvKiogXHU5MDFBXHU4RkM3IC8gXHU1OTMxXHU4RDI1IC8gXHU2NzJBXHU2MjY3XHU4ODRDXHUzMDAyICovXG4gIHN0YXR1czogJ3Bhc3MnIHwgJ2ZhaWwnIHwgJ3NraXAnXG4gIC8qKiBcdTdFRDlcdTVCQTFcdThCQTFcdTU0OENcdTYzOTJcdTk2OUNcdTc3MEJcdTc2ODRcdThCRjRcdTY2MEVcdTMwMDIgKi9cbiAgZGV0YWlsOiBzdHJpbmdcbn1cblxuLyoqIFx1NEUwMFx1NkIyMVx1NjI5NVx1OTAxMlx1OEJGN1x1NkM0Mlx1MzAwMiAqL1xuZXhwb3J0IGludGVyZmFjZSBEZWxpdmVyeVJlcXVlc3Qge1xuICAvKiogXHU1M0QxXHU1MjMwXHU1NEVBXHUzMDAyICovXG4gIHRhcmdldDogRGVsaXZlcnlUYXJnZXRcbiAgLyoqIFx1NkQ4OFx1NjA2Rlx1NkI2M1x1NjU4N1x1RkYwOFx1N0VBRlx1NjU4N1x1NjcyQ1x1RkYwQ2F1dG9fZXNjYXBlXHVGRjA5XHUzMDAyICovXG4gIHRleHQ6IHN0cmluZ1xuICAvKiogXHU4QzAxXHU1M0QxXHU4RDc3XHU3Njg0XHVGRjFBc2VsZi10ZXN0IC8gc2Vzc2lvbiAvIGF1dG9tYXRpb24gLyB0YXNrIC8gb3duZXJcdUZGMENcdTUxOTlcdThGREJcdTVCQTFcdThCQTFcdTc2ODQgd2hvXHUzMDAyICovXG4gIG9yaWdpbjogc3RyaW5nXG4gIC8qKiBcdTRFM0FcdTRFQzBcdTRFNDhcdTUzRDFcdUZGMUFcdTUxOTlcdThGREJcdTVCQTFcdThCQTFcdTc2ODQgd2h5XHVGRjBDXHU5NzYyXHU2NzdGXHU0RTBFXHU2MzkyXHU5NjlDXHU3NTI4XHUzMDAyICovXG4gIHJlYXNvbj86IHN0cmluZ1xufVxuXG4vKiogXHU0RTAwXHU2QjIxXHU2Mjk1XHU5MDEyXHU3Njg0XHU3RUQzXHU2NzlDXHUzMDAyICovXG5leHBvcnQgaW50ZXJmYWNlIERlbGl2ZXJ5UmVzdWx0IHtcbiAgLyoqIFx1NjYyRlx1NTQyNlx1NzcxRlx1NzY4NFx1NTNEMVx1NTFGQVx1RkYwOFx1N0I0OVx1NEVGN1x1NEU4RSBzdGF0dXMgPT09ICdzZW50J1x1RkYwOVx1MzAwMiAqL1xuICBvazogYm9vbGVhblxuICAvKiogXHU3RUQzXHU2NzlDXHU1MjA2XHU3QzdCXHUzMDAyICovXG4gIHN0YXR1czogRGVsaXZlcnlTdGF0dXNcbiAgLyoqIFx1OTc2Mlx1NTQxMVx1OEMwM1x1NzUyOFx1NjVCOVx1NzY4NFx1NEUwMFx1NTNFNVx1OEJERFx1MzAwMiAqL1xuICBtZXNzYWdlOiBzdHJpbmdcbiAgLyoqIFx1ODlFM1x1Njc5MFx1NTFGQVx1NzY4NCBPbmVCb3QgXHU1MkE4XHU0RjVDXHVGRjFCXHU3NkVFXHU2ODA3XHU0RTBEXHU1NDA4XHU2Q0Q1XHU2NUY2XHU0RTNBIG51bGxcdTMwMDIgKi9cbiAgYWN0aW9uOiBzdHJpbmcgfCBudWxsXG4gIC8qKiBcdTg5RTNcdTY3OTBcdTUxRkFcdTc2ODRcdTgwRkRcdTUyOUJcdUZGMUJcdTc2RUVcdTY4MDdcdTRFMERcdTU0MDhcdTZDRDVcdTY1RjZcdTRFM0EgbnVsbFx1MzAwMiAqL1xuICBjYXBhYmlsaXR5OiBzdHJpbmcgfCBudWxsXG4gIC8qKiBcdTY3MkNcdTZCMjFcdTVCQTFcdThCQTFcdThCQjBcdTVGNTUgaWRcdUZGMDhkZWxpdmVyeS5qc29ubCBcdTkxQ0NcdTUzRUZcdTY3RTVcdUZGMDlcdTMwMDIgKi9cbiAgYXVkaXRJZDogc3RyaW5nXG4gIC8qKiBcdTZCQ0ZcdTkwNTNcdTY4QzBcdTY3RTVcdTc2ODRcdTdFRDNcdTY3OUNcdUZGMDhcdTY3MkFcdTYyNjdcdTg4NENcdTc2ODRcdTY4MDdcdThCQjAgc2tpcFx1RkYwOVx1MzAwMiAqL1xuICBjaGVja3M6IERlbGl2ZXJ5Q2hlY2tbXVxuICAvKiogXHU3RjUxXHU1MTczIHJldGNvZGVcdUZGMDhcdTYyRkZcdTUyMzBcdTU0Q0RcdTVFOTRcdTY1RjZcdTY3MDlcdUZGMDlcdTMwMDIgKi9cbiAgcmV0Y29kZT86IG51bWJlclxufVxuXG4vKiogXHU0RTAwXHU2NzYxXHU2Mjk1XHU5MDEyXHU1QkExXHU4QkExXHUzMDAyICovXG5leHBvcnQgaW50ZXJmYWNlIERlbGl2ZXJ5QXVkaXRFbnRyeSB7XG4gIC8qKiBcdTVDMURcdThCRDVcdTY1RjZcdTUyM0JcdUZGMDhtc1x1RkYwOVx1MzAwMiAqL1xuICBhdDogbnVtYmVyXG4gIC8qKiBcdTVCQTFcdThCQTEgaWRcdTMwMDIgKi9cbiAgaWQ6IHN0cmluZ1xuICAvKiogXHU4QzAxXHU1M0QxXHU4RDc3XHU3Njg0XHVGRjA4XHU1QkY5XHU1RTk0IERlbGl2ZXJ5UmVxdWVzdC5vcmlnaW5cdUZGMDlcdTMwMDIgKi9cbiAgd2hvOiBzdHJpbmdcbiAgLyoqIFx1NEUzQVx1NEVDMFx1NEU0OFx1NTNEMVx1RkYwOFx1NUJGOVx1NUU5NCBEZWxpdmVyeVJlcXVlc3QucmVhc29uXHVGRjA5XHUzMDAyICovXG4gIHdoeTogc3RyaW5nXG4gIC8qKiBcdTUzRDFcdTUyMzBcdTU0RUFcdTMwMDIgKi9cbiAgdGFyZ2V0OiBEZWxpdmVyeVRhcmdldFxuICAvKiogT25lQm90IFx1NTJBOFx1NEY1Q1x1RkYxQlx1NzZFRVx1NjgwN1x1NEUwRFx1NTQwOFx1NkNENVx1NjVGNlx1NEUzQSBudWxsXHUzMDAyICovXG4gIGFjdGlvbjogc3RyaW5nIHwgbnVsbFxuICAvKiogXHU4MEZEXHU1MjlCXHVGRjFCXHU3NkVFXHU2ODA3XHU0RTBEXHU1NDA4XHU2Q0Q1XHU2NUY2XHU0RTNBIG51bGxcdTMwMDIgKi9cbiAgY2FwYWJpbGl0eTogc3RyaW5nIHwgbnVsbFxuICAvKiogXHU2RDg4XHU2MDZGXHU2QjYzXHU2NTg3XHVGRjA4XHU4NDNEXHU3NkQ4XHU1MjREXHU3RURGXHU0RTAwXHU4RkM3IHJlZGFjdFx1RkYwOVx1MzAwMiAqL1xuICBjb250ZW50OiBzdHJpbmdcbiAgLyoqIFx1NkJDRlx1OTA1M1x1NjhDMFx1NjdFNVx1NzY4NFx1N0VEM1x1Njc5Q1x1MzAwMiAqL1xuICBjaGVja3M6IERlbGl2ZXJ5Q2hlY2tbXVxuICAvKiogXHU2NzAwXHU3RUM4XHU3RUQzXHU2NzlDXHUzMDAyICovXG4gIHJlc3VsdDogRGVsaXZlcnlTdGF0dXNcbiAgLyoqIFx1N0Y1MVx1NTE3MyByZXRjb2RlXHUzMDAyICovXG4gIHJldGNvZGU/OiBudW1iZXJcbiAgLyoqIFx1N0Y1MVx1NTE3M1x1NTkzMVx1OEQyNVx1OEJGNFx1NjYwRVx1MzAwMiAqL1xuICBnYXRld2F5TWVzc2FnZT86IHN0cmluZ1xufVxuXG4vKiogXHU0RjIwXHU4RjkzXHU1MUZEXHU2NTcwXHU3QjdFXHU1NDBEXHVGRjFBXHU5RUQ4XHU4QkE0XHU2NjJGIGNhbGxBY3Rpb25cdUZGMENcdTZENEJcdThCRDVcdTUzRUZcdTZDRThcdTUxNjVcdTUwNDdcdTdGNTFcdTUxNzNcdTMwMDIgKi9cbmV4cG9ydCB0eXBlIERlbGl2ZXJ5VHJhbnNwb3J0ID0gKFxuICBlbmRwb2ludDogT25lQm90RW5kcG9pbnQsXG4gIGFjdGlvbjogc3RyaW5nLFxuICBwYXlsb2FkOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPixcbiAgdGltZW91dE1zOiBudW1iZXIsXG4pID0+IFByb21pc2U8UmVjb3JkPHN0cmluZywgdW5rbm93bj4+XG5cbi8qKiBcdTUyMUJcdTVFRkFcdTYyOTVcdTkwMTJcdTUxRkFcdTUzRTNcdTc2ODRcdTRGOURcdThENTZcdTMwMDIgKi9cbmV4cG9ydCBpbnRlcmZhY2UgRGVsaXZlcnlPcHRpb25zIHtcbiAgLyoqIFx1NjNEMlx1NEVGNlx1NjU3MFx1NjM2RVx1NzZFRVx1NUY1NVx1RkYxQXBvbGljeS5qc29uIFx1NEUwRSBkZWxpdmVyeS5qc29ubCBcdTkwRkRcdTY1M0VcdThGRDlcdTkxQ0NcdTMwMDIgKi9cbiAgZGF0YURpcjogc3RyaW5nXG4gIC8qKiBcdTczQjBcdThCRkIgT25lQm90IFx1NTczMFx1NTc0MFx1RkYwOFx1OTc2Mlx1Njc3Rlx1NjUzOVx1N0FFRlx1NTNFM1x1NTQwRVx1NEUwQlx1NEUwMFx1Njc2MVx1NTJBOFx1NEY1Q1x1NzUxRlx1NjU0OFx1RkYwOVx1MzAwMiAqL1xuICBlbmRwb2ludDogKCkgPT4gT25lQm90RW5kcG9pbnRcbiAgLyoqIFx1NEYyMFx1OEY5M1x1NUI5RVx1NzNCMFx1RkYxQlx1OUVEOFx1OEJBNCBPbmVCb3QgSFRUUFx1MzAwMiAqL1xuICBzZW5kPzogRGVsaXZlcnlUcmFuc3BvcnRcbiAgLyoqIFx1NTNENlx1NUY1M1x1NTI0RFx1NjVGNlx1NTIzQlx1RkYwQ1x1OUVEOFx1OEJBNCBEYXRlLm5vd1x1RkYxQlx1NkQ0Qlx1OEJENVx1NkNFOFx1NTE2NVx1NTA0N1x1NjVGNlx1OTQ5Rlx1MzAwMiAqL1xuICBub3c/OiAoKSA9PiBudW1iZXJcbiAgLyoqIFx1NTM1NVx1NkIyMVx1OEJGN1x1NkM0Mlx1OEQ4NVx1NjVGNlx1RkYwOG1zXHVGRjA5XHVGRjBDXHU5RUQ4XHU4QkE0IDUwMDBcdTMwMDIgKi9cbiAgdGltZW91dE1zPzogbnVtYmVyXG4gIC8qKiBcdTRGMUFcdThCRERcdTUxOTlcdTY3NDNcdTk2NTBcdTcwRURcdTg4NjhcdUZGMUJcdTZCQ0ZcdTZCMjFcdTYyOTVcdTkwMTJcdTczQjBcdTUzRDZcdUZGMENcdTY0QTRcdTk1MDBcdTRFMEJcdTRFMDBcdTY3NjFcdTUzNzNcdTc1MUZcdTY1NDhcdTMwMDJcbiAgICogIFx1NEUwRFx1NkNFOFx1NTE2NVx1NjVGNlx1NjcyQ1x1OTA1M1x1NjhDMFx1NjdFNVx1OEJCMCBza2lwIFx1NUU3Nlx1NjUzRVx1ODg0Q1x1RkYwOFx1NTM1NVx1NkQ0QiAvIFx1OTY0RFx1N0VBN1x1OERFRlx1NUY4NFx1NzUyOFx1RkYxQlx1NUJCRlx1NEUzQlx1ODhDNVx1OTE0RFx1NjA1Mlx1NkNFOFx1NTE2NVx1RkYwOVx1MzAwMiAqL1xuICBhY2Nlc3M/OiAoKSA9PiBEZWxpdmVyeUFjY2VzcyB8IHVuZGVmaW5lZFxuICAvKiogXHU2NUU1XHU1RkQ3XHU1MUZBXHU1M0UzXHUzMDAyICovXG4gIGxvZz86IExvZ1Npbmtcbn1cblxuLyoqIFx1NjI5NVx1OTAxMlx1NTFGQVx1NTNFM1x1MzAwMiAqL1xuZXhwb3J0IGludGVyZmFjZSBEZWxpdmVyeSB7XG4gIC8qKiBcdTYyOTVcdTkwMTJcdTRFMDBcdTY3NjFcdTZEODhcdTYwNkZcdUZGMUJcdTRFMERcdTRGMUFcdTYyOUJcdTVGMDJcdTVFMzhcdUZGMENcdTU5MzFcdThEMjVcdTkwRkRcdTg0M0RcdTU3MjhcdThGRDRcdTU2REVcdTUwM0NcdTRFMEVcdTVCQTFcdThCQTFcdTkxQ0NcdTMwMDIgKi9cbiAgZGVsaXZlcihyZXF1ZXN0OiBEZWxpdmVyeVJlcXVlc3QpOiBQcm9taXNlPERlbGl2ZXJ5UmVzdWx0PlxuICAvKiogcG9saWN5Lmpzb24gXHU3Njg0XHU3RUREXHU1QkY5XHU4REVGXHU1Rjg0XHUzMDAyICovXG4gIHBvbGljeUZpbGU6IHN0cmluZ1xuICAvKiogZGVsaXZlcnkuanNvbmwgXHU3Njg0XHU3RUREXHU1QkY5XHU4REVGXHU1Rjg0XHUzMDAyICovXG4gIGF1ZGl0RmlsZTogc3RyaW5nXG59XG5cbi8qKiBcdTY4QzBcdTY3RTVcdTk4N0FcdTVFOEZcdUZGMUFcdTVCQTFcdThCQTFcdTkxQ0NcdTU2RkFcdTVCOUFcdTc2ODRcdTVCNTdcdTZCQjVcdTk4N0FcdTVFOEZcdUZGMENcdTY1QjlcdTRGQkZcdTRFQkFcdThCRkJcdTMwMDIgKi9cbmNvbnN0IENIRUNLX09SREVSID0gW1xuICAndGFyZ2V0JyxcbiAgJ2FjY2VzcycsXG4gICdtYXN0ZXJTd2l0Y2gnLFxuICAnY2FwYWJpbGl0eScsXG4gICdlbmRwb2ludCcsXG4gICdyYXRlTGltaXQnLFxuICAnc2VuZCcsXG5dIGFzIGNvbnN0XG5cbi8qKiBcdTg5RTNcdTY3OTBcdTU0MEVcdTc2ODRcdTc2RUVcdTY4MDdcdUZGMUFcdTUyQThcdTRGNUNcdTMwMDFcdTgwRkRcdTUyOUJcdTMwMDFcdTUzQzJcdTY1NzBcdTU0MERcdTRFMEVcdTY3MERcdTUyQTFcdTdBRUYgaWRcdTMwMDIgKi9cbmludGVyZmFjZSBSZXNvbHZlZFRhcmdldCB7XG4gIC8qKiBhY2Nlc3MuanNvbiBcdTc1MjhcdTc2ODRcdTRGMUFcdThCREQgaWRcdUZGMDhncm91cDoxMjMgLyBwcml2YXRlOjQ1Nlx1RkYwOVx1MzAwMiAqL1xuICBjaGF0SWQ6IHN0cmluZ1xuICAvKiogXHU3OUMxXHU4MDRBIHVzZXJJZCAvIFx1N0ZBNCBncm91cElkXHUzMDAyICovXG4gIGlkOiBudW1iZXJcbiAgLyoqIE9uZUJvdCBcdTUzQzJcdTY1NzBcdTU0MERcdTMwMDIgKi9cbiAgaWRGaWVsZDogJ3VzZXJfaWQnIHwgJ2dyb3VwX2lkJ1xuICAvKiogT25lQm90IFx1NTJBOFx1NEY1Q1x1NTQwRFx1MzAwMiAqL1xuICBhY3Rpb246ICdzZW5kX3ByaXZhdGVfbXNnJyB8ICdzZW5kX2dyb3VwX21zZydcbiAgLyoqIFBvbGljeSBcdTgwRkRcdTUyOUJcdTU0MERcdTMwMDIgKi9cbiAgY2FwYWJpbGl0eTogJ3VzZXIuZG0nIHwgJ2dyb3VwLnBvc3QnXG59XG5cbi8qKiBcdTk2NTBcdTk4OTFcdTg5QzRcdTUyMTlcdTg5RTNcdTY3OTBcdTdFRDNcdTY3OUNcdTMwMDIgKi9cbmludGVyZmFjZSBSYXRlTGltaXQge1xuICAvKiogXHU3QTk3XHU1M0UzXHU1MTg1XHU2NzAwXHU1OTFBXHU1MUUwXHU2NzYxXHUzMDAyICovXG4gIG1heDogbnVtYmVyXG4gIC8qKiBcdTdBOTdcdTUzRTNcdTk1N0ZcdTVFQTZcdUZGMDhtc1x1RkYwOVx1MzAwMiAqL1xuICB3aW5kb3dNczogbnVtYmVyXG59XG5cbi8qKiBcdTY1RjZcdTk1RjRcdTUzNTVcdTRGNEQgXHUyMTkyIFx1NkJFQlx1NzlEMlx1MzAwMiAqL1xuY29uc3QgUkFURV9VTklUUzogUmVjb3JkPHN0cmluZywgbnVtYmVyPiA9IHtcbiAgbWludXRlOiA2MF8wMDAsXG4gIGhvdXI6IDNfNjAwXzAwMCxcbiAgZGF5OiA4Nl80MDBfMDAwLFxuICBcdTUyMDZcdTk0OUY6IDYwXzAwMCxcbiAgXHU1QzBGXHU2NUY2OiAzXzYwMF8wMDAsXG4gIFx1NTkyOTogODZfNDAwXzAwMCxcbn1cblxuLyoqXG4gKiBcdTYyOEFcdTYyOTVcdTkwMTJcdTc2RUVcdTY4MDdcdTg5RTNcdTY3OTBcdTYyMTAgT25lQm90IFx1NTJBOFx1NEY1Q1x1NEUwRVx1ODBGRFx1NTI5Qlx1RkYxQmlkIFx1NUZDNVx1OTg3Qlx1NjYyRlx1NkI2M1x1NjU3NFx1NjU3MFx1MzAwMlxuICogQHBhcmFtIHRhcmdldCBcdTYyOTVcdTkwMTJcdTc2RUVcdTY4MDdcdTMwMDJcbiAqIEByZXR1cm5zIFx1ODlFM1x1Njc5MFx1N0VEM1x1Njc5Q1x1RkYxQlx1NEUwRFx1NTQwOFx1NkNENVx1NjVGNlx1OEZENFx1NTZERSBudWxsXHUzMDAyXG4gKi9cbmZ1bmN0aW9uIHJlc29sdmVUYXJnZXQodGFyZ2V0OiBEZWxpdmVyeVRhcmdldCk6IFJlc29sdmVkVGFyZ2V0IHwgbnVsbCB7XG4gIGNvbnN0IHJhdyA9IHRhcmdldC5raW5kID09PSAncHJpdmF0ZScgPyB0YXJnZXQudXNlcklkIDogdGFyZ2V0Lmdyb3VwSWRcbiAgY29uc3QgdGV4dCA9IFN0cmluZyhyYXcgPz8gJycpLnRyaW0oKVxuICBpZiAoIS9eXFxkezEsMTJ9JC8udGVzdCh0ZXh0KSkgcmV0dXJuIG51bGxcbiAgY29uc3QgaWQgPSBOdW1iZXIodGV4dClcbiAgaWYgKCFOdW1iZXIuaXNTYWZlSW50ZWdlcihpZCkgfHwgaWQgPD0gMCkgcmV0dXJuIG51bGxcbiAgcmV0dXJuIHRhcmdldC5raW5kID09PSAncHJpdmF0ZSdcbiAgICA/IHtcbiAgICAgICAgY2hhdElkOiBgcHJpdmF0ZToke2lkfWAsXG4gICAgICAgIGlkLFxuICAgICAgICBpZEZpZWxkOiAndXNlcl9pZCcsXG4gICAgICAgIGFjdGlvbjogJ3NlbmRfcHJpdmF0ZV9tc2cnLFxuICAgICAgICBjYXBhYmlsaXR5OiAndXNlci5kbScsXG4gICAgICB9XG4gICAgOiB7IGNoYXRJZDogYGdyb3VwOiR7aWR9YCwgaWQsIGlkRmllbGQ6ICdncm91cF9pZCcsIGFjdGlvbjogJ3NlbmRfZ3JvdXBfbXNnJywgY2FwYWJpbGl0eTogJ2dyb3VwLnBvc3QnIH1cbn1cblxuLyoqXG4gKiBcdTg5RTNcdTY3OTAgXCIzL2hvdXJcIiBcdThGRDlcdTdDN0JcdTk2NTBcdTk4OTFcdTg5QzRcdTUyMTlcdTMwMDJcbiAqIEBwYXJhbSBydWxlIFx1ODlDNFx1NTIxOVx1NjU4N1x1NjcyQ1x1MzAwMlxuICogQHJldHVybnMgXHU4OUUzXHU2NzkwXHU3RUQzXHU2NzlDXHVGRjFCXHU2ODNDXHU1RjBGXHU0RTBEXHU4QkE0XHU4QkM2XHU2NUY2XHU4RkQ0XHU1NkRFIG51bGxcdTMwMDJcbiAqL1xuZnVuY3Rpb24gcGFyc2VSYXRlUnVsZShydWxlOiBzdHJpbmcpOiBSYXRlTGltaXQgfCBudWxsIHtcbiAgY29uc3QgbWF0Y2ggPSAvXihcXGQrKVxccypcXC9cXHMqKFthLXpcXHU0ZTAwLVxcdTlmYTVdKykkL2kuZXhlYyhydWxlLnRyaW0oKSlcbiAgaWYgKCFtYXRjaCkgcmV0dXJuIG51bGxcbiAgY29uc3QgbWF4ID0gTnVtYmVyKG1hdGNoWzFdID8/ICcnKVxuICBjb25zdCB3aW5kb3dNcyA9IFJBVEVfVU5JVFNbKG1hdGNoWzJdID8/ICcnKS50b0xvd2VyQ2FzZSgpXVxuICBpZiAoIU51bWJlci5pc1NhZmVJbnRlZ2VyKG1heCkgfHwgbWF4IDw9IDAgfHwgd2luZG93TXMgPT09IHVuZGVmaW5lZCkgcmV0dXJuIG51bGxcbiAgcmV0dXJuIHsgbWF4LCB3aW5kb3dNcyB9XG59XG5cbi8qKlxuICogXHU3RUQ5XHU1QkExXHU4QkExXHU3NTI4XHU3Njg0XHU0RTAwXHU1M0U1XHU4QkREXHU3NkVFXHU2ODA3XHU2M0NGXHU4RkYwXHUzMDAyXG4gKiBAcGFyYW0gdGFyZ2V0IFx1NjI5NVx1OTAxMlx1NzZFRVx1NjgwN1x1MzAwMlxuICogQHJldHVybnMgXHU1RjYyXHU1OTgyXHUzMDBDXHU3OUMxXHU4MDRBIDEwMDAyXHUzMDBEL1x1MzAwQ1x1N0ZBNCAxMjM0NTZcdTMwMERcdTMwMDJcbiAqL1xuZnVuY3Rpb24gZGVzY3JpYmVUYXJnZXQodGFyZ2V0OiBEZWxpdmVyeVRhcmdldCk6IHN0cmluZyB7XG4gIHJldHVybiB0YXJnZXQua2luZCA9PT0gJ3ByaXZhdGUnID8gYFx1NzlDMVx1ODA0QSAke3RhcmdldC51c2VySWR9YCA6IGBcdTdGQTQgJHt0YXJnZXQuZ3JvdXBJZH1gXG59XG5cbi8qKlxuICogXHU1MjFCXHU1RUZBXHU2Mjk1XHU5MDEyXHU1MUZBXHU1M0UzXHUzMDAyXG4gKiBAcGFyYW0gb3B0aW9ucyBcdTg5QzEgRGVsaXZlcnlPcHRpb25zXHUzMDAyXG4gKiBAcmV0dXJucyBcdTYyOTVcdTkwMTJcdTUxRkFcdTUzRTNcdUZGMUJwb2xpY3kgLyBcdTk2NTBcdTk4OTFcdTdBOTdcdTUzRTMgLyBcdTVCQTFcdThCQTEgaWQgXHU5MEZEXHU1QzAxXHU4OEM1XHU1NzI4XHU5NUVEXHU1MzA1XHU5MUNDXHUzMDAyXG4gKi9cbmV4cG9ydCBmdW5jdGlvbiBjcmVhdGVEZWxpdmVyeShvcHRpb25zOiBEZWxpdmVyeU9wdGlvbnMpOiBEZWxpdmVyeSB7XG4gIGNvbnN0IG5vdyA9IG9wdGlvbnMubm93ID8/IERhdGUubm93XG4gIGNvbnN0IGxvZyA9IG9wdGlvbnMubG9nXG4gIGNvbnN0IHNlbmQgPSBvcHRpb25zLnNlbmQgPz8gY2FsbEFjdGlvblxuICBjb25zdCB0aW1lb3V0TXMgPSBNYXRoLm1heCgxLCBvcHRpb25zLnRpbWVvdXRNcyA/PyA1MDAwKVxuICBjb25zdCBwb2xpY2llcyA9IGNyZWF0ZVBvbGljeVN0b3JlKHsgZGF0YURpcjogb3B0aW9ucy5kYXRhRGlyIH0pXG4gIGNvbnN0IGF1ZGl0RmlsZSA9IGpvaW4ob3B0aW9ucy5kYXRhRGlyLCAnZGVsaXZlcnkuanNvbmwnKVxuXG4gIC8qKiBcdTYzMDlcdTUyQThcdTRGNUNcdTdFREZcdThCQTFcdTc2ODRcdTZFRDFcdTUyQThcdTdBOTdcdTUzRTNcdUZGMUFrZXkgXHU2NjJGIGNhcGFiaWxpdHlcdUZGMENcdTUwM0NcdTY2MkZcdTdBOTdcdTUzRTNcdTUxODVcdTc2ODRcdTYyOTVcdTkwMTJcdTY1RjZcdTUyM0JcdTMwMDIgKi9cbiAgY29uc3QgYnVja2V0cyA9IG5ldyBNYXA8c3RyaW5nLCBudW1iZXJbXT4oKVxuICAvKiogXHU1QkExXHU4QkExIGlkIFx1NzY4NFx1ODFFQVx1NTg5RVx1NUU4Rlx1NTNGN1x1RkYxQVx1NTQwQ1x1NEUwMFx1NkJFQlx1NzlEMlx1NTE4NVx1NTkxQVx1NkIyMVx1NjI5NVx1OTAxMlx1NEU1Rlx1ODBGRFx1NTMzQVx1NTIwNlx1MzAwMiAqL1xuICBsZXQgc2VxID0gMFxuXG4gIC8qKlxuICAgKiBcdThGRkRcdTUyQTBcdTRFMDBcdTY3NjFcdTVCQTFcdThCQTFcdUZGMUJcdTUxOTlcdTU5MzFcdThEMjVcdTUzRUFcdTU0NEFcdThCNjZcdUZGMENcdTRFMERcdTVGNzFcdTU0Q0RcdTYyOTVcdTkwMTJcdTdFRDNcdTY3OUNcdTMwMDJcbiAgICogQHBhcmFtIGVudHJ5IFx1NUI4Q1x1NjU3NFx1NUJBMVx1OEJBMVx1OEJCMFx1NUY1NVx1MzAwMlxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcbiAgICovXG4gIGZ1bmN0aW9uIHJlY29yZEF1ZGl0KGVudHJ5OiBEZWxpdmVyeUF1ZGl0RW50cnkpOiB2b2lkIHtcbiAgICB0cnkge1xuICAgICAgbWtkaXJTeW5jKG9wdGlvbnMuZGF0YURpciwgeyByZWN1cnNpdmU6IHRydWUgfSlcbiAgICAgIGFwcGVuZEZpbGVTeW5jKGF1ZGl0RmlsZSwgYCR7cmVkYWN0KEpTT04uc3RyaW5naWZ5KGVudHJ5KSl9XFxuYCwgJ3V0ZjgnKVxuICAgIH0gY2F0Y2ggKGVycm9yKSB7XG4gICAgICBsb2c/Lndhcm4oYFx1NjI5NVx1OTAxMlx1NUJBMVx1OEJBMVx1NTE5OVx1NTE2NVx1NTkzMVx1OEQyNVx1RkYxQSR7ZXJyb3IgaW5zdGFuY2VvZiBFcnJvciA/IGVycm9yLm1lc3NhZ2UgOiBTdHJpbmcoZXJyb3IpfWApXG4gICAgfVxuICB9XG5cbiAgLyoqXG4gICAqIFx1NzNCMFx1OEJGQiBQb2xpY3kgXHU1RTc2XHU1MDVBXHU5NjUwXHU5ODkxXHU2OEMwXHU2N0U1XHVGRjA4XHU1M0VBXHU4QkZCXHU0RTBEXHU1MTk5XHU3QTk3XHU1M0UzXHVGRjA5XHUzMDAyXG4gICAqIEBwYXJhbSBjYXBhYmlsaXR5IFx1ODBGRFx1NTI5Qlx1NTQwRFx1MzAwMlxuICAgKiBAcGFyYW0gcnVsZSBcdTk2NTBcdTk4OTFcdTg5QzRcdTUyMTlcdUZGMUJcdTZDQTFcdTkxNERcdTdGNkVcdTY1RjZcdTRGMjAgdW5kZWZpbmVkXHUzMDAyXG4gICAqIEBwYXJhbSBhdCBcdTVGNTNcdTUyNERcdTY1RjZcdTUyM0JcdTMwMDJcbiAgICogQHJldHVybnMgXHU2NjJGXHU1NDI2XHU5MDFBXHU4RkM3XHUzMDAxXHU4QkY0XHU2NjBFXHUzMDAxXHU4OUUzXHU2NzkwXHU1MUZBXHU3Njg0XHU4OUM0XHU1MjE5XHU0RTBFXHU3QTk3XHU1M0UzXHU1MTg1XHU1REYyXHU3NTI4XHU2QjIxXHU2NTcwXHUzMDAyXG4gICAqL1xuICBmdW5jdGlvbiBjaGVja1JhdGUoXG4gICAgY2FwYWJpbGl0eTogc3RyaW5nLFxuICAgIHJ1bGU6IHN0cmluZyB8IHVuZGVmaW5lZCxcbiAgICBhdDogbnVtYmVyLFxuICApOiB7IG9rOiBib29sZWFuOyBkZXRhaWw6IHN0cmluZzsgbGltaXQ6IFJhdGVMaW1pdCB8IG51bGw7IGhpdHM6IG51bWJlcltdIH0ge1xuICAgIGlmIChydWxlID09PSB1bmRlZmluZWQpIHJldHVybiB7IG9rOiB0cnVlLCBkZXRhaWw6ICdcdTY3MkFcdTkxNERcdTdGNkVcdTk2NTBcdTk4OTEnLCBsaW1pdDogbnVsbCwgaGl0czogW10gfVxuICAgIGNvbnN0IGxpbWl0ID0gcGFyc2VSYXRlUnVsZShydWxlKVxuICAgIGlmIChsaW1pdCA9PT0gbnVsbCkgcmV0dXJuIHsgb2s6IHRydWUsIGRldGFpbDogYFx1ODlDNFx1NTIxOVx1NjVFMFx1NjU0OFx1RkYxQSR7cnVsZX1cdUZGMENcdTY3MkFcdTk2NTBcdTk4OTFgLCBsaW1pdDogbnVsbCwgaGl0czogW10gfVxuICAgIGNvbnN0IGhpdHMgPSAoYnVja2V0cy5nZXQoY2FwYWJpbGl0eSkgPz8gW10pLmZpbHRlcigodGltZSkgPT4gYXQgLSB0aW1lIDwgbGltaXQud2luZG93TXMpXG4gICAgYnVja2V0cy5zZXQoY2FwYWJpbGl0eSwgaGl0cylcbiAgICByZXR1cm4ge1xuICAgICAgb2s6IGhpdHMubGVuZ3RoIDwgbGltaXQubWF4LFxuICAgICAgZGV0YWlsOiBgXHU1REYyXHU3NTI4ICR7aGl0cy5sZW5ndGh9LyR7bGltaXQubWF4fVx1RkYwOCR7cnVsZX1cdUZGMDlgLFxuICAgICAgbGltaXQsXG4gICAgICBoaXRzLFxuICAgIH1cbiAgfVxuXG4gIC8qKlxuICAgKiBcdTYyOTVcdTkwMTJcdTRFMDBcdTY3NjFcdTZEODhcdTYwNkZcdUZGMUFcdTYyNDBcdTY3MDlcdTY4QzBcdTY3RTVcdTMwMDFcdTUzRDFcdTkwMDFcdTRFMEVcdTVCQTFcdThCQTFcdTkwRkRcdTU3MjhcdThGRDlcdTkxQ0NcdTY1MzZcdTUzRTNcdTMwMDJcbiAgICogQHBhcmFtIHJlcXVlc3QgXHU2Mjk1XHU5MDEyXHU4QkY3XHU2QzQyXHUzMDAyXG4gICAqIEByZXR1cm5zIFx1NjI5NVx1OTAxMlx1N0VEM1x1Njc5Q1x1RkYwOFx1NEUwRFx1NjI5Qlx1NUYwMlx1NUUzOFx1RkYwOVx1MzAwMlxuICAgKi9cbiAgYXN5bmMgZnVuY3Rpb24gZGVsaXZlcihyZXF1ZXN0OiBEZWxpdmVyeVJlcXVlc3QpOiBQcm9taXNlPERlbGl2ZXJ5UmVzdWx0PiB7XG4gICAgY29uc3QgYXQgPSBub3coKVxuICAgIHNlcSArPSAxXG4gICAgY29uc3QgYXVkaXRJZCA9IGBkbHZfJHthdH1fJHtzZXF9YFxuICAgIGNvbnN0IGNoZWNrcyA9IG5ldyBNYXA8c3RyaW5nLCBEZWxpdmVyeUNoZWNrPigpXG4gICAgbGV0IGFjdGlvbjogc3RyaW5nIHwgbnVsbCA9IG51bGxcbiAgICBsZXQgY2FwYWJpbGl0eTogc3RyaW5nIHwgbnVsbCA9IG51bGxcblxuICAgIC8qKlxuICAgICAqIFx1OEJCMFx1NEUwMFx1OTA1M1x1NjhDMFx1NjdFNVx1MzAwMlxuICAgICAqIEBwYXJhbSBuYW1lIFx1NjhDMFx1NjdFNVx1NTQwRFx1MzAwMlxuICAgICAqIEBwYXJhbSBzdGF0dXMgXHU3RUQzXHU2NzlDXHUzMDAyXG4gICAgICogQHBhcmFtIGRldGFpbCBcdThCRjRcdTY2MEVcdTMwMDJcbiAgICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcbiAgICAgKi9cbiAgICBjb25zdCBtYXJrID0gKG5hbWU6IHN0cmluZywgc3RhdHVzOiBEZWxpdmVyeUNoZWNrWydzdGF0dXMnXSwgZGV0YWlsOiBzdHJpbmcpOiB2b2lkID0+IHtcbiAgICAgIGNoZWNrcy5zZXQobmFtZSwgeyBuYW1lLCBzdGF0dXMsIGRldGFpbCB9KVxuICAgIH1cblxuICAgIC8qKlxuICAgICAqIFx1NjUzNlx1NUMzRVx1RkYxQVx1ODg2NVx1OUY1MFx1NjcyQVx1NjI2N1x1ODg0Q1x1NzY4NFx1NjhDMFx1NjdFNSBcdTIxOTIgXHU1MTk5XHU1QkExXHU4QkExIFx1MjE5MiBcdThCQjBcdTY1RTVcdTVGRDcgXHUyMTkyIFx1OEZENFx1NTZERVx1N0VEM1x1Njc5Q1x1MzAwMlxuICAgICAqIEBwYXJhbSBzdGF0dXMgXHU3RUQzXHU2NzlDXHU1MjA2XHU3QzdCXHUzMDAyXG4gICAgICogQHBhcmFtIG1lc3NhZ2UgXHU0RTAwXHU1M0U1XHU4QkREXHU4QkY0XHU2NjBFXHUzMDAyXG4gICAgICogQHBhcmFtIGV4dHJhIFx1N0Y1MVx1NTE3M1x1OTY0NFx1NTJBMFx1NEZFMVx1NjA2Rlx1MzAwMlxuICAgICAqIEByZXR1cm5zIFx1NjI5NVx1OTAxMlx1N0VEM1x1Njc5Q1x1MzAwMlxuICAgICAqL1xuICAgIGNvbnN0IGZpbmlzaCA9IChcbiAgICAgIHN0YXR1czogRGVsaXZlcnlTdGF0dXMsXG4gICAgICBtZXNzYWdlOiBzdHJpbmcsXG4gICAgICBleHRyYTogeyByZXRjb2RlPzogbnVtYmVyOyBnYXRld2F5TWVzc2FnZT86IHN0cmluZyB9ID0ge30sXG4gICAgKTogRGVsaXZlcnlSZXN1bHQgPT4ge1xuICAgICAgY29uc3QgbGlzdCA9IENIRUNLX09SREVSLm1hcChcbiAgICAgICAgKG5hbWUpOiBEZWxpdmVyeUNoZWNrID0+IGNoZWNrcy5nZXQobmFtZSkgPz8geyBuYW1lLCBzdGF0dXM6ICdza2lwJywgZGV0YWlsOiAnXHU2NzJBXHU2MjY3XHU4ODRDXHVGRjA4XHU1MjREXHU1RThGXHU2NzJBXHU5MDFBXHU4RkM3XHVGRjA5JyB9LFxuICAgICAgKVxuICAgICAgY29uc3QgZW50cnk6IERlbGl2ZXJ5QXVkaXRFbnRyeSA9IHtcbiAgICAgICAgYXQsXG4gICAgICAgIGlkOiBhdWRpdElkLFxuICAgICAgICB3aG86IHJlcXVlc3Qub3JpZ2luLFxuICAgICAgICB3aHk6IHJlcXVlc3QucmVhc29uID8/ICcnLFxuICAgICAgICB0YXJnZXQ6IHJlcXVlc3QudGFyZ2V0LFxuICAgICAgICBhY3Rpb24sXG4gICAgICAgIGNhcGFiaWxpdHksXG4gICAgICAgIGNvbnRlbnQ6IHJlcXVlc3QudGV4dCxcbiAgICAgICAgY2hlY2tzOiBsaXN0LFxuICAgICAgICByZXN1bHQ6IHN0YXR1cyxcbiAgICAgICAgLi4uZXh0cmEsXG4gICAgICB9XG4gICAgICByZWNvcmRBdWRpdChlbnRyeSlcbiAgICAgIGlmIChzdGF0dXMgPT09ICdzZW50JykgbG9nPy5pbmZvKGBcdTYyOTVcdTkwMTJcdTYyMTBcdTUyOUZcdUZGMUEke3JlcXVlc3Qub3JpZ2lufSBcdTIxOTIgJHtkZXNjcmliZVRhcmdldChyZXF1ZXN0LnRhcmdldCl9YClcbiAgICAgIGVsc2UgbG9nPy53YXJuKGBcdTYyOTVcdTkwMTJcdTY3MkFcdTUzRDFcdTUxRkFcdUZGMDgke3N0YXR1c31cdUZGMDlcdUZGMUEke2Rlc2NyaWJlVGFyZ2V0KHJlcXVlc3QudGFyZ2V0KX1cdUZGMUIke21lc3NhZ2V9YClcbiAgICAgIHJldHVybiB7XG4gICAgICAgIG9rOiBzdGF0dXMgPT09ICdzZW50JyxcbiAgICAgICAgc3RhdHVzLFxuICAgICAgICBtZXNzYWdlLFxuICAgICAgICBhY3Rpb24sXG4gICAgICAgIGNhcGFiaWxpdHksXG4gICAgICAgIGF1ZGl0SWQsXG4gICAgICAgIGNoZWNrczogbGlzdCxcbiAgICAgICAgLi4uKGV4dHJhLnJldGNvZGUgPT09IHVuZGVmaW5lZCA/IHt9IDogeyByZXRjb2RlOiBleHRyYS5yZXRjb2RlIH0pLFxuICAgICAgfVxuICAgIH1cblxuICAgIGNvbnN0IHJlc29sdmVkID0gcmVzb2x2ZVRhcmdldChyZXF1ZXN0LnRhcmdldClcbiAgICBpZiAocmVzb2x2ZWQgPT09IG51bGwpIHtcbiAgICAgIG1hcmsoJ3RhcmdldCcsICdmYWlsJywgYFx1NzZFRVx1NjgwN1x1NEUwRFx1NTQwOFx1NkNENVx1RkYxQSR7ZGVzY3JpYmVUYXJnZXQocmVxdWVzdC50YXJnZXQpfWApXG4gICAgICByZXR1cm4gZmluaXNoKCdibG9ja2VkJywgJ1x1NjI5NVx1OTAxMlx1NzZFRVx1NjgwN1x1NEUwRFx1NTQwOFx1NkNENVx1RkYxQVFRIFx1NTNGNyAvIFx1N0ZBNFx1NTNGN1x1ODk4MVx1NjYyRlx1NkI2M1x1NjU3NFx1NjU3MCcpXG4gICAgfVxuICAgIGFjdGlvbiA9IHJlc29sdmVkLmFjdGlvblxuICAgIGNhcGFiaWxpdHkgPSByZXNvbHZlZC5jYXBhYmlsaXR5XG4gICAgbWFyaygndGFyZ2V0JywgJ3Bhc3MnLCBkZXNjcmliZVRhcmdldChyZXF1ZXN0LnRhcmdldCkpXG5cbiAgICAvLyBcdTRGMUFcdThCRERcdTUxOTlcdTY3NDNcdTk2NTBcdUZGMDhhY2Nlc3MuanNvbiBcdTcwRURcdTg4NjhcdUZGMDlcdUZGMUFcdTZCQ0ZcdTZCMjFcdTYyOTVcdTkwMTJcdTczQjBcdTUzRDZcdUZGMENcdTY0QTRcdTk1MDBcdTRFMEJcdTRFMDBcdTY3NjFcdTUzNzNcdTc1MUZcdTY1NDhcbiAgICBjb25zdCBhY2Nlc3MgPSBvcHRpb25zLmFjY2Vzcz8uKClcbiAgICBjb25zdCBpc093bmVyID0gYWNjZXNzICE9PSB1bmRlZmluZWQgJiYgYWNjZXNzLm93bmVyQ2hhdElkKCkgPT09IHJlc29sdmVkLmNoYXRJZFxuICAgIGlmIChhY2Nlc3MgPT09IHVuZGVmaW5lZCkge1xuICAgICAgbWFyaygnYWNjZXNzJywgJ3NraXAnLCAnXHU2NzJBXHU2M0E1XHU1MTY1XHU2NzQzXHU5NjUwXHU4ODY4XHVGRjA4XHU1MzU1XHU2RDRCIC8gXHU5NjREXHU3RUE3XHU4REVGXHU1Rjg0XHVGRjA5JylcbiAgICB9IGVsc2UgaWYgKCFhY2Nlc3MuY2FuV3JpdGUocmVzb2x2ZWQuY2hhdElkKSkge1xuICAgICAgbWFyaygnYWNjZXNzJywgJ2ZhaWwnLCBgJHtyZXNvbHZlZC5jaGF0SWR9IFx1NjVFMFx1NTE5OVx1Njc0M1x1OTY1MGApXG4gICAgICByZXR1cm4gZmluaXNoKCdibG9ja2VkJywgYFx1NEYxQVx1OEJERFx1NjcyQVx1NjM4OFx1Njc0M1x1NTE5OVx1NTE2NVx1RkYxQSR7cmVzb2x2ZWQuY2hhdElkfWApXG4gICAgfSBlbHNlIHtcbiAgICAgIG1hcmsoJ2FjY2VzcycsICdwYXNzJywgaXNPd25lciA/IGAke3Jlc29sdmVkLmNoYXRJZH1cdUZGMDhcdTRFM0JcdTRFQkFcdTkwMUFcdTkwNTNcdUZGMENcdTYwNTJcdTUzRUZcdTUxOTlcdUZGMDlgIDogcmVzb2x2ZWQuY2hhdElkKVxuICAgIH1cblxuICAgIC8vIFx1NkJDRlx1NkIyMVx1NjI5NVx1OTAxMlx1NzNCMFx1OEJGQiBQb2xpY3lcdUZGMUFcdTY1MzlcdTY1ODdcdTRFRjZcdTU0MEVcdTRFMEJcdTRFMDBcdTY3NjFcdTUyQThcdTRGNUNcdTdBQ0JcdTUzNzNcdTc1MUZcdTY1NDhcbiAgICBjb25zdCBwb2xpY3k6IFBvbGljeSA9IHBvbGljaWVzLmN1cnJlbnQoKVxuICAgIGlmICghcG9saWN5Lm1hc3RlclN3aXRjaCkge1xuICAgICAgbWFyaygnbWFzdGVyU3dpdGNoJywgJ2ZhaWwnLCAnXHU2MDNCXHU1RjAwXHU1MTczXHU1MTczXHU5NUVEJylcbiAgICAgIHJldHVybiBmaW5pc2goJ2Jsb2NrZWQnLCAnXHU2MDNCXHU1RjAwXHU1MTczXHU1MTczXHU5NUVEXHVGRjFBXHU2NzJDXHU2QjIxXHU1M0VBXHU1MTk5XHU1QkExXHU4QkExXHVGRjBDXHU2Q0ExXHU2NzA5XHU1M0QxXHU1MUZBJylcbiAgICB9XG4gICAgbWFyaygnbWFzdGVyU3dpdGNoJywgJ3Bhc3MnLCAnXHU1RjAwXHU1NDJGJylcblxuICAgIGlmICghcG9saWN5LmNhcGFiaWxpdGllcy5pbmNsdWRlcyhjYXBhYmlsaXR5KSkge1xuICAgICAgbWFyaygnY2FwYWJpbGl0eScsICdmYWlsJywgYFx1N0YzQVx1NUMxMSAke2NhcGFiaWxpdHl9YClcbiAgICAgIHJldHVybiBmaW5pc2goJ2Jsb2NrZWQnLCBgXHU3RjNBXHU1QzExXHU2Mjk1XHU5MDEyXHU4MEZEXHU1MjlCXHVGRjFBJHtjYXBhYmlsaXR5fWApXG4gICAgfVxuICAgIG1hcmsoJ2NhcGFiaWxpdHknLCAncGFzcycsIGNhcGFiaWxpdHkpXG5cbiAgICBjb25zdCBlbmRwb2ludCA9IG9wdGlvbnMuZW5kcG9pbnQoKVxuICAgIGlmICghZW5kcG9pbnQuaHR0cFVybCkge1xuICAgICAgbWFyaygnZW5kcG9pbnQnLCAnZmFpbCcsICdcdTZDQTFcdTY3MDkgT25lQm90IEhUVFAgXHU1NzMwXHU1NzQwJylcbiAgICAgIHJldHVybiBmaW5pc2goJ2ZhaWxlZCcsICdTbm93THVtYSBcdTkxNERcdTdGNkVcdTkxQ0NcdTZDQTFcdThCRkJcdTUyMzAgT25lQm90IEhUVFAgXHU1NzMwXHU1NzQwXHVGRjFBXHU1NzI4IFNub3dMdW1hIFx1NjNBN1x1NTIzNlx1NTNGMFx1OTFDQ1x1N0VEOVx1NUI4M1x1NUYwMFx1NEUwMFx1NEUyQSBIVFRQIFx1NjcwRFx1NTJBMScpXG4gICAgfVxuICAgIG1hcmsoJ2VuZHBvaW50JywgJ3Bhc3MnLCBlbmRwb2ludC5odHRwVXJsKVxuXG4gICAgaWYgKGlzT3duZXIpIHtcbiAgICAgIC8vIFx1NEZERFx1NUU5NVx1OTAxQVx1OTA1M1x1NEUwRFx1NTNEN1x1OTY1MFx1OTg5MVx1NjJENlx1N0QyRlx1RkYxQVx1OTg5RFx1NUVBNlx1ODhBQlx1NjdEMFx1NTkwNCBidWcgXHU2RDJBXHU2Q0RCXHU4MDE3XHU1MTQ5XHU2NUY2XHVGRjBDXHU3MTk0XHU2NUFEIC8gXHU1QkExXHU2Mjc5XHU5MDFBXHU3N0U1XHU0RUNEXHU4OTgxXHU4MEZEXHU1MjMwXHU0RTNCXHU0RUJBXHU2MjRCXHU5MUNDXG4gICAgICBtYXJrKCdyYXRlTGltaXQnLCAncGFzcycsICdcdTRFM0JcdTRFQkFcdTkwMUFcdTkwNTNcdTUxNERcdTk2NTBcdTk4OTEnKVxuICAgIH0gZWxzZSB7XG4gICAgICBjb25zdCByYXRlID0gY2hlY2tSYXRlKGNhcGFiaWxpdHksIHBvbGljeS5yYXRlTGltaXRbY2FwYWJpbGl0eV0sIGF0KVxuICAgICAgaWYgKCFyYXRlLm9rKSB7XG4gICAgICAgIG1hcmsoJ3JhdGVMaW1pdCcsICdmYWlsJywgcmF0ZS5kZXRhaWwpXG4gICAgICAgIHJldHVybiBmaW5pc2goJ3JhdGUtbGltaXRlZCcsIGBcdTg5RTZcdTUzRDFcdTk2NTBcdTk4OTFcdUZGMUEke2NhcGFiaWxpdHl9ICR7cG9saWN5LnJhdGVMaW1pdFtjYXBhYmlsaXR5XSA/PyAnJ31cdUZGMUJcdTY3MkNcdTZCMjFcdTUzRUFcdTUxOTlcdTVCQTFcdThCQTFgKVxuICAgICAgfVxuICAgICAgbWFyaygncmF0ZUxpbWl0JywgJ3Bhc3MnLCByYXRlLmRldGFpbClcbiAgICAgIGlmIChyYXRlLmxpbWl0ICE9PSBudWxsKSBidWNrZXRzLnNldChjYXBhYmlsaXR5LCBbLi4ucmF0ZS5oaXRzLCBhdF0pXG4gICAgfVxuXG4gICAgY29uc3QgcGF5bG9hZDogUmVjb3JkPHN0cmluZywgdW5rbm93bj4gPSB7XG4gICAgICBbcmVzb2x2ZWQuaWRGaWVsZF06IHJlc29sdmVkLmlkLFxuICAgICAgbWVzc2FnZTogcmVxdWVzdC50ZXh0LFxuICAgICAgYXV0b19lc2NhcGU6IHRydWUsXG4gICAgfVxuICAgIGxldCBqc29uOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPlxuICAgIHRyeSB7XG4gICAgICBqc29uID0gYXdhaXQgc2VuZChlbmRwb2ludCwgYWN0aW9uLCBwYXlsb2FkLCB0aW1lb3V0TXMpXG4gICAgfSBjYXRjaCAoZXJyb3IpIHtcbiAgICAgIGNvbnN0IGRldGFpbCA9IGVycm9yRGV0YWlsKGVycm9yKVxuICAgICAgbWFyaygnc2VuZCcsICdmYWlsJywgZGV0YWlsKVxuICAgICAgbG9nPy53YXJuKGBcdTYyOTVcdTkwMTJcdThCRjdcdTZDNDJcdTU5MzFcdThEMjVcdUZGMUEke2RldGFpbH1gKVxuICAgICAgcmV0dXJuIGZpbmlzaCgnZmFpbGVkJywgYFx1NkNBMVx1OEZERVx1NEUwQSBRUSBcdTdGNTFcdTUxNzNcdUZGMUEke2Vycm9yIGluc3RhbmNlb2YgRXJyb3IgPyBlcnJvci5tZXNzYWdlIDogU3RyaW5nKGVycm9yKX1gKVxuICAgIH1cblxuICAgIGNvbnN0IG9rID0ganNvbi5zdGF0dXMgPT09ICdvaycgfHwganNvbi5yZXRjb2RlID09PSAwXG4gICAgY29uc3QgcmV0Y29kZSA9IHR5cGVvZiBqc29uLnJldGNvZGUgPT09ICdudW1iZXInID8ganNvbi5yZXRjb2RlIDogdW5kZWZpbmVkXG4gICAgaWYgKCFvaykge1xuICAgICAgY29uc3QgcmVhc29uID0gZmFpbFRleHQoanNvbilcbiAgICAgIG1hcmsoJ3NlbmQnLCAnZmFpbCcsIGByZXRjb2RlPSR7U3RyaW5nKGpzb24ucmV0Y29kZSA/PyAnJyl9ICR7cmVhc29ufWApXG4gICAgICByZXR1cm4gZmluaXNoKCdmYWlsZWQnLCBgXHU1M0QxXHU5MDAxXHU1OTMxXHU4RDI1XHVGRjFBJHtyZWFzb259YCwge1xuICAgICAgICAuLi4ocmV0Y29kZSA9PT0gdW5kZWZpbmVkID8ge30gOiB7IHJldGNvZGUgfSksXG4gICAgICAgIGdhdGV3YXlNZXNzYWdlOiByZWFzb24sXG4gICAgICB9KVxuICAgIH1cbiAgICBtYXJrKCdzZW5kJywgJ3Bhc3MnLCByZXRjb2RlID09PSB1bmRlZmluZWQgPyAnXHU3RjUxXHU1MTczXHU1REYyXHU2M0E1XHU1M0Q3JyA6IGByZXRjb2RlPSR7cmV0Y29kZX1gKVxuICAgIHJldHVybiBmaW5pc2goJ3NlbnQnLCAnXHU2RDg4XHU2MDZGXHU1REYyXHU1M0QxXHU1MUZBJywgcmV0Y29kZSA9PT0gdW5kZWZpbmVkID8ge30gOiB7IHJldGNvZGUgfSlcbiAgfVxuXG4gIHJldHVybiB7IGRlbGl2ZXIsIHBvbGljeUZpbGU6IHBvbGljaWVzLmZpbGUsIGF1ZGl0RmlsZSB9XG59XG4iLCAiLy8gTHVtYSBcdTAwQjcgT25lQm90IHYxMSBIVFRQIFx1NTJBOFx1NEY1Q1x1RkYxQVx1NzZGNFx1OEZERSBTbm93THVtYSBcdTc2ODQgSFRUUCBcdTYzQTVcdTUzRTNcdTUzRDFcdTZEODhcdTYwNkZcdTMwMDJcclxuLy9cclxuLy8gXHU4RkQ5XHU5MUNDXHU0RTBEXHU1RUZBIFdlYlNvY2tldCBcdThGREVcdTYzQTVcdUZGMDhcdTRFOEJcdTRFRjZcdThCQTJcdTk2MDVcdThGRDhcdTZDQTFcdTkxQ0RcdTUxOTlcdUZGMDlcdUZGMENcdTUzRUFcdTUwNUFcdTMwMENcdThDMDNcdTRFMDBcdTZCMjFcdTUyQThcdTRGNUNcdTMwMDFcdTc3MEJcdThGRDRcdTU2REVcdTUwM0NcdTMwMERcdThGRDlcdTRFMDBcdTRFRjZcdTRFOEJcdTMwMDJcclxuLy8gXHU1NzMwXHU1NzQwXHU0RTBFIHRva2VuIFx1Njc2NVx1ODFFQSBTbm93THVtYSBcdTc2ODRcdTkxNERcdTdGNkVcdUZGMDhcdTg5QzEgc25vd2x1bWEvZGV0ZWN0LnRzIFx1NzY4NCByZWFkT25lQm90RW5kcG9pbnRcdUZGMDlcdTMwMDJcclxuXHJcbmltcG9ydCB0eXBlIHsgT25lQm90RW5kcG9pbnQgfSBmcm9tICcuL3R5cGVzLmpzJ1xyXG5cclxuLyoqXHJcbiAqIFx1OEMwM1x1NEUwMFx1NkIyMSBPbmVCb3QgSFRUUCBcdTUyQThcdTRGNUNcdTMwMDJcclxuICogQHBhcmFtIGVuZHBvaW50IFx1N0Y1MVx1NTE3M1x1NTczMFx1NTc0MFx1RkYwOFx1NUZDNVx1OTg3Qlx1NjcwOSBodHRwVXJsXHVGRjA5XHUzMDAyXHJcbiAqIEBwYXJhbSBhY3Rpb24gXHU1MkE4XHU0RjVDXHU1NDBEXHVGRjBDXHU0RjhCXHU1OTgyIHNlbmRfcHJpdmF0ZV9tc2dcdTMwMDJcclxuICogQHBhcmFtIHBheWxvYWQgXHU1MkE4XHU0RjVDXHU1M0MyXHU2NTcwXHUzMDAyXHJcbiAqIEBwYXJhbSB0aW1lb3V0TXMgXHU4RDg1XHU2NUY2XHVGRjA4XHU2QkVCXHU3OUQyXHVGRjA5XHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1N0Y1MVx1NTE3M1x1OEZENFx1NTZERVx1NzY4NCBKU09OXHVGRjFCXHU4RkRFXHU0RTBEXHU0RTBBIC8gXHU0RTBEXHU2NjJGIEpTT04gXHU2NUY2XHU2MjlCXHU5NTE5XHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgYXN5bmMgZnVuY3Rpb24gY2FsbEFjdGlvbihcclxuICBlbmRwb2ludDogT25lQm90RW5kcG9pbnQsXHJcbiAgYWN0aW9uOiBzdHJpbmcsXHJcbiAgcGF5bG9hZDogUmVjb3JkPHN0cmluZywgdW5rbm93bj4sXHJcbiAgdGltZW91dE1zOiBudW1iZXIsXHJcbik6IFByb21pc2U8UmVjb3JkPHN0cmluZywgdW5rbm93bj4+IHtcclxuICBjb25zdCBoZWFkZXJzOiBSZWNvcmQ8c3RyaW5nLCBzdHJpbmc+ID0geyAnY29udGVudC10eXBlJzogJ2FwcGxpY2F0aW9uL2pzb24nIH1cclxuICBpZiAoZW5kcG9pbnQuaHR0cFRva2VuKSBoZWFkZXJzLmF1dGhvcml6YXRpb24gPSBgQmVhcmVyICR7ZW5kcG9pbnQuaHR0cFRva2VufWBcclxuICBjb25zdCByZXNwb25zZSA9IGF3YWl0IGZldGNoKGAke2VuZHBvaW50Lmh0dHBVcmwucmVwbGFjZSgvXFwvKyQvLCAnJyl9LyR7YWN0aW9ufWAsIHtcclxuICAgIG1ldGhvZDogJ1BPU1QnLFxyXG4gICAgaGVhZGVycyxcclxuICAgIGJvZHk6IEpTT04uc3RyaW5naWZ5KHBheWxvYWQpLFxyXG4gICAgc2lnbmFsOiBBYm9ydFNpZ25hbC50aW1lb3V0KHRpbWVvdXRNcyksXHJcbiAgfSlcclxuICBjb25zdCB0ZXh0ID0gYXdhaXQgcmVzcG9uc2UudGV4dCgpXHJcbiAgdHJ5IHtcclxuICAgIGNvbnN0IGpzb24gPSBKU09OLnBhcnNlKHRleHQpIGFzIHVua25vd25cclxuICAgIHJldHVybiBqc29uICYmIHR5cGVvZiBqc29uID09PSAnb2JqZWN0JyA/IChqc29uIGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+KSA6IHt9XHJcbiAgfSBjYXRjaCB7XHJcbiAgICB0aHJvdyBuZXcgRXJyb3IoYEhUVFAgJHtyZXNwb25zZS5zdGF0dXN9XHVGRjFBXHU3RjUxXHU1MTczXHU4RkQ0XHU1NkRFXHU3Njg0XHU0RTBEXHU2NjJGIEpTT05gKVxyXG4gIH1cclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NTNENlx1N0Y1MVx1NTE3M1x1NTRDRFx1NUU5NFx1OTFDQ1x1NzY4NFx1NEUwMFx1NTNFNVx1OEJERFx1RkYwOFx1NTkzMVx1OEQyNVx1NjVGNlx1N0VEOVx1NEUzQlx1NEVCQVx1NzcwQlx1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0ganNvbiBcdTdGNTFcdTUxNzNcdTU0Q0RcdTVFOTRcdTMwMDJcclxuICogQHJldHVybnMgXHU4QkY0XHU2NjBFXHU2NTg3XHU1QjU3XHVGRjFCXHU3RjUxXHU1MTczXHU2Q0ExXHU3RUQ5XHU1QzMxXHU3NTI4XHU5MDFBXHU3NTI4XHU2M0FBXHU4RjlFXHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gZmFpbFRleHQoanNvbjogUmVjb3JkPHN0cmluZywgdW5rbm93bj4pOiBzdHJpbmcge1xyXG4gIGNvbnN0IG1lc3NhZ2UgPSB0eXBlb2YganNvbi5tZXNzYWdlID09PSAnc3RyaW5nJyA/IGpzb24ubWVzc2FnZSA6ICcnXHJcbiAgY29uc3Qgd29yZGluZyA9IHR5cGVvZiBqc29uLndvcmRpbmcgPT09ICdzdHJpbmcnID8ganNvbi53b3JkaW5nIDogJydcclxuICByZXR1cm4gbWVzc2FnZSB8fCB3b3JkaW5nIHx8ICdcdTdGNTFcdTUxNzNcdTZDQTFcdTY3MDlcdThCRjRcdTY2MEVcdTUzOUZcdTU2RTAnXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTYyOEFcdTUzOUZcdTU5Q0JcdTk1MTlcdThCRUZcdTYyRkNcdTYyMTBcdTRFMDBcdTg4NENcdTUzRUZcdThCRkJcdTY1ODdcdTY3MkNcdUZGMUFcdTVFMjZcdTk1MTlcdThCRUZcdTdDN0JcdTU3OEJcdTMwMDFcdTZEODhcdTYwNkZcdTU0OEMgY2F1c2VcdUZGMDhmZXRjaCBcdTc2ODRcdTc3MUZcdTVCOUVcdTUzOUZcdTU2RTBcdTg1Q0ZcdTU3MjggY2F1c2UgXHU5MUNDXHVGRjA5XHUzMDAyXHJcbiAqIEBwYXJhbSBlcnJvciBjYXRjaCBcdTUyMzBcdTc2ODRcdTRFRkJcdTYxMEZcdTUwM0NcdTMwMDJcclxuICogQHJldHVybnMgXHU0RTAwXHU4ODRDXHU4QkY0XHU2NjBFXHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gZXJyb3JEZXRhaWwoZXJyb3I6IHVua25vd24pOiBzdHJpbmcge1xyXG4gIGlmICghKGVycm9yIGluc3RhbmNlb2YgRXJyb3IpKSByZXR1cm4gU3RyaW5nKGVycm9yKVxyXG4gIGNvbnN0IGNhdXNlID0gKGVycm9yIGFzIHsgY2F1c2U/OiB1bmtub3duIH0pLmNhdXNlXHJcbiAgY29uc3QgY2F1c2VUZXh0ID0gY2F1c2UgaW5zdGFuY2VvZiBFcnJvciA/IGNhdXNlLm1lc3NhZ2UgOiBjYXVzZSA/IFN0cmluZyhjYXVzZSkgOiAnJ1xyXG4gIHJldHVybiBjYXVzZVRleHQgPyBgJHtlcnJvci5uYW1lfTogJHtlcnJvci5tZXNzYWdlfVx1RkYwOFx1NTM5Rlx1NTZFMFx1RkYxQSR7Y2F1c2VUZXh0fVx1RkYwOWAgOiBgJHtlcnJvci5uYW1lfTogJHtlcnJvci5tZXNzYWdlfWBcclxufVxyXG4iLCAiLy8gTHVtYSBcdTAwQjcgXHU2Mjk1XHU5MDEyXHU3QjU2XHU3NTY1XHVGRjA4XHU1MTY4XHU1QzQwXHU1OUZGXHU2MDAxXHVGRjA5XG4vL1xuLy8gUG9saWN5IFx1NjYyRlx1MzAwQ1x1NjU3NFx1NEY1M1x1ODBGRFx1NEUwRFx1ODBGRFx1NTNEMVx1MzAwMVx1NTNEMVx1NTkxQVx1NUZFQlx1MzAwRFx1NzY4NFx1NTUyRlx1NEUwMFx1OTE0RFx1N0Y2RVx1Njc2NVx1NkU5MFx1RkYwQ1x1ODQzRFx1NTcyOCA8ZGF0YURpcj4vcG9saWN5Lmpzb25cdUZGMUFcbi8vICAgLSBcdTZCQ0ZcdTZCMjFcdTYyOTVcdTkwMTJcdTkwRkRcdTczQjBcdThCRkJcdTY1ODdcdTRFRjZcdUZGMENcdTY1MzlcdTVCOENcdTRFMERcdTc1MjhcdTkxQ0RcdTU0MkZcdUZGMENcdTRFMEJcdTRFMDBcdTY3NjFcdTUyQThcdTRGNUNcdTdBQ0JcdTUzNzNcdTc1MUZcdTY1NDhcdUZGMDhcdThCQkVcdThCQTFcdTY1ODdcdTY4NjNcdTg5ODFcdTZDNDJcdTc2ODRcdTcwRURcdTc1MUZcdTY1NDhcdUZGMDlcdUZGMUJcbi8vICAgLSBcdTY1ODdcdTRFRjZcdTRFMERcdTVCNThcdTU3MjggLyBKU09OIFx1NTc0Rlx1NjM4OSAvIFx1NUI1N1x1NkJCNVx1N0M3Qlx1NTc4Qlx1NEUwRFx1NUJGOVx1NjVGNlx1OTAwMFx1NTZERVx1OUVEOFx1OEJBNFx1NTAzQ1x1RkYwQ1x1NEUwRFx1OTYzQlx1NTg1RVx1NjI5NVx1OTAxMlx1RkYxQlxuLy8gICAtIFx1NUJBMVx1NjI3OSAvIFx1NjJBQlx1OTczMiAvIFx1NjU0Rlx1NjExRlx1NUI1N1x1NkJCNVx1N0I0OVx1N0VGNFx1NUVBNlx1N0I0OVx1NUJGOVx1NUU5NFx1NkI2NVx1OUFBNFx1ODQzRFx1NTczMFx1NjVGNlx1RkYwQ1x1NUUyNlx1Nzc0MFx1NkQ4OFx1OEQzOVx1OTAzQlx1OEY5MVx1NEUwMFx1OEQ3N1x1NTZERVx1NTIzMFx1OEZEOVx1OTFDQ1x1RkYwQ1x1NEUwRFx1NjNEMFx1NTI0RFx1NTM2MFx1NEY0RFx1MzAwMlxuLy9cbi8vIFx1NEUwRVx1MzAwQ1x1NEYxQVx1OEJERFx1Njc0M1x1OTY1MFx1MzAwRFx1RkYwOGFjY2Vzcy5qc29uXHVGRjBDXHU4OUMxIGNvcmUvc3RvcmUvYWNjZXNzLnRzXHVGRjA5XHU3Njg0XHU1MjA2XHU1REU1XHVGRjFBXG4vLyAgIFBvbGljeSBcdTdCQTFcdTUxNjhcdTVDNDBcdTU5RkZcdTYwMDFcdUZGMDhcdTRFQkFcdTYyNEJcdThDMDNcdTMwMDFcdTcwRURcdTc1MUZcdTY1NDhcdUZGMDlcdUZGMENhY2Nlc3MgXHU3QkExXHU1MzU1XHU0RTJBXHU0RjFBXHU4QkREXHU3Njg0XHU4QkZCXHU1MTk5XHU2Mzg4XHU2NzQzXHVGRjA4XHU2NzNBXHU1NjY4XHU1MTk5XHUzMDAxXHU2NEE0XHU5NTAwXHU1MzczXHU3NTFGXHU2NTQ4XHVGRjA5XHVGRjFCXG4vLyAgIFx1NEUyNFx1OEZCOVx1OTBGRFx1OEZDN1x1NjI0RFx1NTNEMVx1RkYwQ1x1NEVGQlx1NEY1NVx1NEUwMFx1OEZCOVx1OTBGRFx1ODBGRFx1NjJEMlx1RkYwQ1x1OEMwMVx1NEU1Rlx1NEUwRFx1ODBGRFx1OEQ4QVx1OEZDN1x1NTNFNlx1NEUwMFx1OEZCOVx1NjUzRVx1ODg0Q1x1MzAwMlxuLy9cbi8vIFx1OUVEOFx1OEJBNFx1NTAzQ1x1NTIzQlx1NjEwRlx1NEUwRVx1OEJCRVx1OEJBMVx1NjU4N1x1Njg2M1x1NUJGOVx1OUY1MFx1RkYxQVx1N0ZBNFx1NkQ4OFx1NjA2RiAzIFx1Njc2MS9cdTVDMEZcdTY1RjZcdTMwMDFcdTc5QzFcdTgwNEEgNSBcdTY3NjEvXHU1QzBGXHU2NUY2XHVGRjBDXHU2MDNCXHU1RjAwXHU1MTczXHU5RUQ4XHU4QkE0XHU1RjAwXHUzMDAyXG5cbmltcG9ydCB7IGpvaW4gfSBmcm9tICdub2RlOnBhdGgnXG5cbmltcG9ydCB7IHJlYWRKc29uIH0gZnJvbSAnLi4vY29yZS9zdG9yZS5qcydcblxuLyoqIFBvbGljeSBcdTY1ODdcdTRFRjZcdTU0MERcdTMwMDIgKi9cbmV4cG9ydCBjb25zdCBQT0xJQ1lfRklMRSA9ICdwb2xpY3kuanNvbidcblxuLyoqIFx1N0I1Nlx1NzU2NVx1N0VEM1x1Njc4NFx1RkYxQVx1NTNFQVx1NjcwOVx1OEZEOVx1NEUwOVx1OTg3OVx1NTcyOFx1NjI5NVx1OTAxMlx1OTRGRVx1OERFRlx1OTFDQ1x1NzUxRlx1NjU0OFx1RkYwQ1x1NTE3Nlx1NEY1OVx1N0VGNFx1NUVBNlx1NTQwRVx1N0VFRFx1NkI2NVx1OUFBNFx1NTE4RFx1NUUyNlx1NTZERVx1Njc2NVx1MzAwMiAqL1xuZXhwb3J0IGludGVyZmFjZSBQb2xpY3kge1xuICAvKiogXHU2MDNCXHU1RjAwXHU1MTczXHVGRjFBXHU1MTczXHU5NUVEXHU2NUY2XHU0RTAwXHU1MjA3XHU1QkY5XHU1OTE2XHU1MkE4XHU0RjVDXHU1M0VBXHU1MTk5XHU1QkExXHU4QkExXHUzMDAxXHU0RTBEXHU3NzFGXHU1M0QxXHVGRjA4XHU0RTNCXHU0RUJBXHU5MDFBXHU5MDUzXHU0RTVGXHU0RTBEXHU0RjhCXHU1OTE2XHVGRjA5XHUzMDAyICovXG4gIG1hc3RlclN3aXRjaDogYm9vbGVhblxuICAvKiogXHU1MTQxXHU4QkI4XHU3Njg0XHU1MkE4XHU0RjVDXHU4MEZEXHU1MjlCXHVGRjBDXHU0RjhCXHU1OTgyIGdyb3VwLnBvc3QgLyB1c2VyLmRtXHUzMDAyICovXG4gIGNhcGFiaWxpdGllczogc3RyaW5nW11cbiAgLyoqIFx1OTY1MFx1OTg5MVx1ODlDNFx1NTIxOVx1RkYwQ1x1NEY4Qlx1NTk4MiB7IFwiZ3JvdXAucG9zdFwiOiBcIjMvaG91clwiIH1cdUZGMUJcdTRFM0JcdTRFQkFcdTkwMUFcdTkwNTNcdTUxNERcdTk2NTBcdTk4OTFcdUZGMDhcdTRGRERcdTVFOTVcdTkwMUFcdTc3RTVcdTRFMERcdTUzRDdcdTZEMkFcdTZDREJcdTYyRDZcdTdEMkZcdUZGMDlcdTMwMDIgKi9cbiAgcmF0ZUxpbWl0OiBSZWNvcmQ8c3RyaW5nLCBzdHJpbmc+XG59XG5cbi8qKiBcdTlFRDhcdThCQTRcdTdCNTZcdTc1NjVcdUZGMUFcdTYwM0JcdTVGMDBcdTUxNzNcdTVGMDBcdTMwMDFcdTdGQTQgMyBcdTY3NjEvXHU1QzBGXHU2NUY2XHUzMDAxXHU3OUMxXHU4MDRBIDUgXHU2NzYxL1x1NUMwRlx1NjVGNlx1MzAwMiAqL1xuZXhwb3J0IGNvbnN0IERFRkFVTFRfUE9MSUNZOiBQb2xpY3kgPSB7XG4gIG1hc3RlclN3aXRjaDogdHJ1ZSxcbiAgY2FwYWJpbGl0aWVzOiBbJ2dyb3VwLnJlYWQnLCAnZ3JvdXAucG9zdCcsICd1c2VyLmRtJ10sXG4gIHJhdGVMaW1pdDogeyAnZ3JvdXAucG9zdCc6ICczL2hvdXInLCAndXNlci5kbSc6ICc1L2hvdXInIH0sXG59XG5cbi8qKlxuICogXHU2MjhBXHU2NzJBXHU3N0U1XHU1MDNDXHU2NTM2XHU3QTg0XHU2MjEwXHU1QjU3XHU3QjI2XHU0RTMyXHU2NTcwXHU3RUM0XHVGRjFCXHU0RTBEXHU2NjJGXHU2NTcwXHU3RUM0XHU2NUY2XHU3NTI4XHU5RUQ4XHU4QkE0XHU1MDNDXHVGRjBDXHU3QTdBXHU2NTcwXHU3RUM0XHU0RkREXHU2MzAxXHU0RTNBXHU3QTdBXHUzMDAyXG4gKiBAcGFyYW0gdmFsdWUgXHU1OTE2XHU5MEU4XHU1MDNDXHUzMDAyXG4gKiBAcGFyYW0gZmFsbGJhY2sgXHU5RUQ4XHU4QkE0XHU1MDNDXHUzMDAyXG4gKiBAcmV0dXJucyBcdTY1MzZcdTdBODRcdTU0MEVcdTc2ODRcdTY1NzBcdTdFQzRcdTMwMDJcbiAqL1xuZnVuY3Rpb24gYXNTdHJpbmdBcnJheSh2YWx1ZTogdW5rbm93biwgZmFsbGJhY2s6IHJlYWRvbmx5IHN0cmluZ1tdKTogc3RyaW5nW10ge1xuICBpZiAoIUFycmF5LmlzQXJyYXkodmFsdWUpKSByZXR1cm4gWy4uLmZhbGxiYWNrXVxuICByZXR1cm4gdmFsdWVcbiAgICAuZmlsdGVyKChpdGVtKTogaXRlbSBpcyBzdHJpbmcgPT4gdHlwZW9mIGl0ZW0gPT09ICdzdHJpbmcnKVxuICAgIC5tYXAoKGl0ZW0pID0+IGl0ZW0udHJpbSgpKVxuICAgIC5maWx0ZXIoKGl0ZW0pID0+IGl0ZW0gIT09ICcnKVxufVxuXG4vKipcbiAqIFx1NjI4QVx1NjcyQVx1NzdFNVx1NTAzQ1x1NjUzNlx1N0E4NFx1NjIxMFx1MzAwQ1x1ODBGRFx1NTI5QiBcdTIxOTIgXHU5NjUwXHU5ODkxXHU4OUM0XHU1MjE5XHUzMDBEXHU4ODY4XHVGRjFCXHU3RjNBXHU1QjU3XHU2QkI1XHU3NTI4XHU5RUQ4XHU4QkE0XHU1MDNDXHVGRjBDXHU2NjNFXHU1RjBGXHU3QTdBXHU1QkY5XHU4QzYxXHU4ODY4XHU3OTNBXHU0RTBEXHU5NjUwXHU5ODkxXHUzMDAyXG4gKiBAcGFyYW0gdmFsdWUgXHU1OTE2XHU5MEU4XHU1MDNDXHUzMDAyXG4gKiBAcGFyYW0gZmFsbGJhY2sgXHU5RUQ4XHU4QkE0XHU1MDNDXHUzMDAyXG4gKiBAcmV0dXJucyBcdTY1MzZcdTdBODRcdTU0MEVcdTc2ODRcdTk2NTBcdTk4OTFcdTg4NjhcdTMwMDJcbiAqL1xuZnVuY3Rpb24gYXNSYXRlTGltaXQodmFsdWU6IHVua25vd24sIGZhbGxiYWNrOiBSZWNvcmQ8c3RyaW5nLCBzdHJpbmc+KTogUmVjb3JkPHN0cmluZywgc3RyaW5nPiB7XG4gIGlmICh2YWx1ZSA9PT0gbnVsbCB8fCB0eXBlb2YgdmFsdWUgIT09ICdvYmplY3QnIHx8IEFycmF5LmlzQXJyYXkodmFsdWUpKSByZXR1cm4geyAuLi5mYWxsYmFjayB9XG4gIGNvbnN0IG91dDogUmVjb3JkPHN0cmluZywgc3RyaW5nPiA9IHt9XG4gIGZvciAoY29uc3QgW2tleSwgcnVsZV0gb2YgT2JqZWN0LmVudHJpZXModmFsdWUgYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj4pKSB7XG4gICAgaWYgKHR5cGVvZiBydWxlID09PSAnc3RyaW5nJyAmJiBydWxlLnRyaW0oKSAhPT0gJycpIG91dFtrZXkudHJpbSgpXSA9IHJ1bGUudHJpbSgpXG4gIH1cbiAgcmV0dXJuIG91dFxufVxuXG4vKipcbiAqIFx1NjI4QVx1NTkxNlx1OTBFOFx1NjU3MFx1NjM2RVx1NjUzNlx1N0E4NFx1NjIxMFx1NUI4Q1x1NjU3NCBQb2xpY3lcdUZGMUJcdTdGM0FcdTVCNTdcdTZCQjVcdTU4NkJcdTlFRDhcdThCQTRcdTUwM0NcdTMwMDJcbiAqIFx1NjU4N1x1NEVGNlx1OTFDQ1x1NTkxQVx1NTFGQVx1Njc2NVx1NzY4NFx1NjcyQVx1NzdFNVx1NUI1N1x1NkJCNVx1RkYwOFx1NkJENFx1NTk4Mlx1NjVFN1x1NzI0OFx1NTM2MFx1NEY0RFx1NUI1N1x1NkJCNVx1RkYwOVx1NzZGNFx1NjNBNVx1NUZGRFx1NzU2NVx1RkYwQ1x1NEUwRFx1NjJBNVx1OTUxOVx1MzAwMlxuICogQHBhcmFtIHJhdyBcdTY3MkFcdTc3RTVcdTdFRDNcdTY3ODRcdTMwMDJcbiAqIEByZXR1cm5zIFx1NUI4Q1x1NjU3NFx1N0I1Nlx1NzU2NVx1MzAwMlxuICovXG5leHBvcnQgZnVuY3Rpb24gbm9ybWFsaXplUG9saWN5KHJhdzogdW5rbm93bik6IFBvbGljeSB7XG4gIGNvbnN0IHNyYyA9IChyYXcgJiYgdHlwZW9mIHJhdyA9PT0gJ29iamVjdCcgPyByYXcgOiB7fSkgYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj5cbiAgcmV0dXJuIHtcbiAgICBtYXN0ZXJTd2l0Y2g6IHR5cGVvZiBzcmMubWFzdGVyU3dpdGNoID09PSAnYm9vbGVhbicgPyBzcmMubWFzdGVyU3dpdGNoIDogREVGQVVMVF9QT0xJQ1kubWFzdGVyU3dpdGNoLFxuICAgIGNhcGFiaWxpdGllczogYXNTdHJpbmdBcnJheShzcmMuY2FwYWJpbGl0aWVzLCBERUZBVUxUX1BPTElDWS5jYXBhYmlsaXRpZXMpLFxuICAgIHJhdGVMaW1pdDogYXNSYXRlTGltaXQoc3JjLnJhdGVMaW1pdCwgREVGQVVMVF9QT0xJQ1kucmF0ZUxpbWl0KSxcbiAgfVxufVxuXG4vKiogXHU3QjU2XHU3NTY1XHU4QkZCXHU1M0Q2XHU1MUZBXHU1M0UzXHUzMDAyICovXG5leHBvcnQgaW50ZXJmYWNlIFBvbGljeVN0b3JlIHtcbiAgLyoqIHBvbGljeS5qc29uIFx1NzY4NFx1N0VERFx1NUJGOVx1OERFRlx1NUY4NFx1RkYwOFx1OTc2Mlx1Njc3RiAvIFx1NjM5Mlx1OTY5Q1x1NzUyOFx1RkYwOVx1MzAwMiAqL1xuICBmaWxlOiBzdHJpbmdcbiAgLyoqIFx1NzNCMFx1OEJGQlx1NUY1M1x1NTI0RFx1N0I1Nlx1NzU2NVx1RkYxQlx1OEJGQlx1NEUwRFx1NTIzMFx1NzUyOFx1OUVEOFx1OEJBNFx1NTAzQ1x1MzAwMiAqL1xuICBjdXJyZW50KCk6IFBvbGljeVxufVxuXG4vKipcbiAqIFx1NjI1M1x1NUYwMFx1N0I1Nlx1NzU2NVx1NUI1OFx1NTBBOFx1MzAwMlxuICogXHU0RTBEXHU3RjEzXHU1QjU4XHVGRjFBXHU2NTg3XHU0RUY2XHU1Rjg4XHU1QzBGXHVGRjBDXHU2QkNGXHU2QjIxXHU2Mjk1XHU5MDEyXHU4QkZCXHU0RTAwXHU2QjIxXHVGRjBDXHU2MjREXHU4MEZEXHU0RkREXHU4QkMxXHU2NTM5XHU1QjhDIFBvbGljeSBcdTRFMEJcdTRFMDBcdTY3NjFcdTUyQThcdTRGNUNcdTUzNzNcdTc1MUZcdTY1NDhcdTMwMDJcbiAqIEBwYXJhbSBvcHRpb25zLmRhdGFEaXIgXHU2M0QyXHU0RUY2XHU2NTcwXHU2MzZFXHU3NkVFXHU1RjU1XHUzMDAyXG4gKiBAcmV0dXJucyBcdTdCNTZcdTc1NjVcdTUxRkFcdTUzRTNcdTMwMDJcbiAqL1xuZXhwb3J0IGZ1bmN0aW9uIGNyZWF0ZVBvbGljeVN0b3JlKG9wdGlvbnM6IHsgZGF0YURpcjogc3RyaW5nIH0pOiBQb2xpY3lTdG9yZSB7XG4gIGNvbnN0IGZpbGUgPSBqb2luKG9wdGlvbnMuZGF0YURpciwgUE9MSUNZX0ZJTEUpXG4gIHJldHVybiB7XG4gICAgZmlsZSxcbiAgICBjdXJyZW50KCk6IFBvbGljeSB7XG4gICAgICByZXR1cm4gbm9ybWFsaXplUG9saWN5KHJlYWRKc29uPHVua25vd24+KGZpbGUsIG51bGwpKVxuICAgIH0sXG4gIH1cbn1cbiIsICIvLyBMdW1hIFx1MDBCNyBTbm93THVtYSBcdTY4QzBcdTZENEJcdUZGMUFcdTRFM0JcdTRFQkFcdTgxRUFcdTVERjFcdTg5RTNcdTUzOEJcdTU5N0RcdTc2ODRcdTkwQTNcdTRFRkRcdTU3MjhcdTRFMERcdTU3MjhcdTMwMDFcdTVCODNcdTc2ODQgT25lQm90IFx1N0FFRlx1NTNFM1x1NTQ4QyB0b2tlbiBcdTY2MkZcdTU5MUFcdTVDMTFcdTMwMDFcdTdGNTFcdTUxNzNcdTZEM0JcdTZDQTFcdTZEM0JcdTMwMDJcclxuLy9cclxuLy8gXHU1M0VBXHUzMDBDXHU3NzBCXHUzMDBEXHU0RTBEXHUzMDBDXHU3QkExXHUzMDBEXHVGRjFBXHU0RTBEXHU0RTBCXHU4RjdEXHUzMDAxXHU0RTBEXHU4OUUzXHU1MzhCXHUzMDAxXHU0RTBEXHU1NDJGXHU1MkE4XHUzMDAxXHU0RTBEXHU2NkZGXHU0RTNCXHU0RUJBXHU1NDBDXHU2MTBGXHU1MzRGXHU4QkFFXHVGRjA4RVVMQSA1LjQgXHU3Njg0XHU4RkI5XHU3NTRDXHVGRjA5XHUzMDAyXHJcbi8vIFx1NTQyRlx1NTA1Q1x1MzAwMVx1NkNFOFx1NTE2NVx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1NjUzRVx1NTcyOCBtYW5hZ2VyLnRzXHVGRjA4XHU0RTBCXHU0RTAwXHU5NjM2XHU2QkI1XHVGRjA5XHVGRjBDXHU4RkQ5XHU5MUNDXHU1M0VBXHU2M0QwXHU0RjlCXHU2NzAwXHU1QzBGXHU4RkRFXHU2M0E1XHU5NUVEXHU3M0FGXHU4OTgxXHU3NTI4XHU3Njg0XHU4QkZCXHU4MEZEXHU1MjlCXHUzMDAyXHJcblxyXG5pbXBvcnQgbmV0IGZyb20gJ25vZGU6bmV0J1xyXG5pbXBvcnQgeyBleGlzdHNTeW5jLCByZWFkRmlsZVN5bmMgfSBmcm9tICdub2RlOmZzJ1xyXG5pbXBvcnQgeyBqb2luIH0gZnJvbSAnbm9kZTpwYXRoJ1xyXG5cclxuaW1wb3J0IHsgcmVnaXN0ZXJTZWNyZXQgfSBmcm9tICcuLi8uLi9jb3JlL3JlZGFjdC5qcydcclxuaW1wb3J0IHR5cGUgeyBPbmVCb3RFbmRwb2ludCB9IGZyb20gJy4uL3R5cGVzLmpzJ1xyXG5cclxuLyoqIFNub3dMdW1hIFx1NzY4NFx1NEUwQlx1OEY3RFx1NTczMFx1NTc0MFx1RkYxQVx1OTc2Mlx1Njc3Rlx1NEUwQVx1N0VEOVx1NEUzQlx1NEVCQVx1NjMwN1x1OERFRlx1NzUyOFx1MzAwMiAqL1xyXG5leHBvcnQgY29uc3QgRE9XTkxPQURfUEFHRSA9ICdodHRwczovL2dpdGh1Yi5jb20vU25vd0x1bWEvU25vd0x1bWEvcmVsZWFzZXMvbGF0ZXN0J1xyXG5cclxuLyoqIFx1NUI4OVx1ODhDNVx1NjhDMFx1NkQ0Qlx1N0VEM1x1Njc5Q1x1RkYxQVx1NUI1N1x1NkJCNVx1NjA1Mlx1NUI5QVx1NUI1OFx1NTcyOFx1RkYwQ1x1ODhDNVx1NkNBMVx1ODhDNVx1NzcwQiBpbnN0YWxsZWRcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBJbnN0YWxsSW5mbyB7XHJcbiAgLyoqIFx1NzZFRVx1NUY1NVx1OTFDQ1x1NjcwOVx1NkNBMVx1NjcwOSBpbmRleC5tanNcdTMwMDIgKi9cclxuICBpbnN0YWxsZWQ6IGJvb2xlYW5cclxuICAvKiogXHU2Q0ExXHU4OEM1IC8gXHU4OEM1XHU1Rjk3XHU0RTBEXHU1QkY5XHU3Njg0XHU1MzlGXHU1NkUwXHVGRjFCXHU4OEM1XHU1OTdEXHU0RTg2XHU2NjJGXHU3QTdBXHU0RTMyXHUzMDAyICovXHJcbiAgcmVhc29uOiBzdHJpbmdcclxuICAvKiogXHU4OUM0XHU4MzAzXHU1MzE2XHU1NDBFXHU3Njg0XHU3NkVFXHU1RjU1XHU4REVGXHU1Rjg0XHUzMDAyICovXHJcbiAgZGlyOiBzdHJpbmdcclxuICAvKiogXHU1MTY1XHU1M0UzXHU2NTg3XHU0RUY2XHU3RUREXHU1QkY5XHU4REVGXHU1Rjg0XHUzMDAyICovXHJcbiAgZW50cnk6IHN0cmluZ1xyXG4gIC8qKiBcdTgxRUFcdTVFMjZcdTc2ODQgbm9kZS5leGVcdUZGMUJcdTdBN0EgPSBcdTc1MjhcdTVCQkZcdTRFM0JcdThGREJcdTdBMEJcdTc2ODQgTm9kZSBcdTU0MkZcdTUyQThcdTMwMDIgKi9cclxuICBub2RlRXhlOiBzdHJpbmdcclxuICAvKiogXHU3MjQ4XHU2NzJDXHU1M0Y3XHVGRjBDXHU4QkZCXHU0RTBEXHU1MjMwXHU1QzMxXHU2NjJGICc/J1x1MzAwMiAqL1xyXG4gIHZlcnNpb246IHN0cmluZ1xyXG59XHJcblxyXG4vKiogXHU0RUNFIFNub3dMdW1hIFx1OTE0RFx1N0Y2RVx1OTFDQ1x1OEJGQlx1NTFGQVx1Njc2NVx1NzY4NFx1N0Y1MVx1NTE3M1x1NTczMFx1NTc0MFx1RkYwOFx1NUUyNiBmb3VuZCBcdTg4NjhcdTc5M0FcdTgxRjNcdTVDMTFcdThCRkJcdTUyMzBcdTRFMDBcdTRFMkFcdUZGMDlcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBEZXRlY3RlZEVuZHBvaW50IGV4dGVuZHMgT25lQm90RW5kcG9pbnQge1xyXG4gIGZvdW5kOiBib29sZWFuXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdThCRkIgSlNPTiBcdTY1ODdcdTRFRjZcdUZGMENcdTU3NEZcdTYzODlcdTVDMzFcdThGRDRcdTU2REUgbnVsbFx1RkYwOFNub3dMdW1hIFx1NzY4NFx1OTE0RFx1N0Y2RVx1NTNFRlx1ODBGRFx1ODhBQlx1NEVCQVx1NjI0Qlx1NjUzOVx1OEZDN1x1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gZmlsZSBcdTY1ODdcdTRFRjZcdThERUZcdTVGODRcdTMwMDJcclxuICogQHJldHVybnMgXHU4OUUzXHU2NzkwXHU3RUQzXHU2NzlDXHU2MjE2IG51bGxcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIHJlYWRKc29uU2FmZShmaWxlOiBzdHJpbmcpOiB1bmtub3duIHtcclxuICB0cnkge1xyXG4gICAgbGV0IHRleHQgPSByZWFkRmlsZVN5bmMoZmlsZSwgJ3V0ZjgnKVxyXG4gICAgaWYgKHRleHQuY2hhckNvZGVBdCgwKSA9PT0gMHhmZWZmKSB0ZXh0ID0gdGV4dC5zbGljZSgxKVxyXG4gICAgcmV0dXJuIEpTT04ucGFyc2UodGV4dClcclxuICB9IGNhdGNoIHtcclxuICAgIHJldHVybiBudWxsXHJcbiAgfVxyXG59XHJcblxyXG4vKipcclxuICogXHU1M0Q2XHU1QkY5XHU4QzYxXHU0RTBBXHU3Njg0XHU2N0QwXHU0RTJBXHU1QjUwXHU1QkY5XHU4QzYxXHVGRjA4XHU0RTBEXHU2NjJGXHU1QkY5XHU4QzYxXHU1QzMxXHU3RUQ5XHU3QTdBXHU1QkY5XHU4QzYxXHVGRjA5XHUzMDAyXHJcbiAqIEBwYXJhbSB2YWx1ZSBcdTY3MkFcdTc3RTVcdTUwM0NcdTMwMDJcclxuICogQHBhcmFtIGtleSBcdTk1MkVcdTU0MERcdTMwMDJcclxuICogQHJldHVybnMgXHU1QjUwXHU1QkY5XHU4QzYxXHVGRjBDXHU0RkREXHU4QkMxXHU1M0VGXHU1Qjg5XHU1MTY4XHU4QkZCXHU1QzVFXHU2MDI3XHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiBvYmplY3RBdCh2YWx1ZTogdW5rbm93biwga2V5OiBzdHJpbmcpOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiB7XHJcbiAgaWYgKCF2YWx1ZSB8fCB0eXBlb2YgdmFsdWUgIT09ICdvYmplY3QnKSByZXR1cm4ge31cclxuICBjb25zdCBjaGlsZCA9ICh2YWx1ZSBhcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPilba2V5XVxyXG4gIHJldHVybiBjaGlsZCAmJiB0eXBlb2YgY2hpbGQgPT09ICdvYmplY3QnID8gKGNoaWxkIGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+KSA6IHt9XHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTUzRDZcdTVCRjlcdThDNjFcdTRFMEFcdTc2ODRcdTVCNTdcdTdCMjZcdTRFMzJcdTVCNTdcdTZCQjVcdTMwMDJcclxuICogQHBhcmFtIHZhbHVlIFx1NjcyQVx1NzdFNVx1NTAzQ1x1MzAwMlxyXG4gKiBAcGFyYW0ga2V5IFx1OTUyRVx1NTQwRFx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTVCNTdcdTdCMjZcdTRFMzJcdUZGMUJcdTRFMERcdTY2MkZcdTVCNTdcdTdCMjZcdTRFMzJcdTY1RjZcdTdFRDlcdTdBN0FcdTRFMzJcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIHN0cmluZ0F0KHZhbHVlOiB1bmtub3duLCBrZXk6IHN0cmluZyk6IHN0cmluZyB7XHJcbiAgaWYgKCF2YWx1ZSB8fCB0eXBlb2YgdmFsdWUgIT09ICdvYmplY3QnKSByZXR1cm4gJydcclxuICBjb25zdCBjaGlsZCA9ICh2YWx1ZSBhcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPilba2V5XVxyXG4gIHJldHVybiB0eXBlb2YgY2hpbGQgPT09ICdzdHJpbmcnID8gY2hpbGQgOiAnJ1xyXG59XHJcblxyXG4vKipcclxuICogXHU1M0Q2XHU2NTcwXHU3RUM0XHU5MUNDXHU3QjJDXHU0RTAwXHU0RTJBXHUzMDBDZW5hYmxlIFx1NEUwRFx1NEUzQSBmYWxzZVx1MzAwRFx1NzY4NFx1NTE0M1x1N0QyMFx1RkYxQlx1OTBGRFx1NkNBMVx1NjcwOVx1NUMzMVx1OTAwMFx1NTZERVx1N0IyQ1x1NEUwMFx1NEUyQVx1NTE0M1x1N0QyMFx1MzAwMlxyXG4gKiBAcGFyYW0gbGlzdCBcdTY3MkFcdTc3RTVcdTUwM0NcdUZGMDhcdTY3MUZcdTY3MUJcdTY2MkZcdTY1NzBcdTdFQzRcdUZGMDlcdTMwMDJcclxuICogQHJldHVybnMgXHU2MjdFXHU1MjMwXHU3Njg0XHU1MTQzXHU3RDIwXHVGRjFCXHU2Q0ExXHU2NzA5XHU1MjE5IG51bGxcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIHBpY2tTZXJ2ZXIobGlzdDogdW5rbm93bik6IFJlY29yZDxzdHJpbmcsIHVua25vd24+IHwgbnVsbCB7XHJcbiAgaWYgKCFBcnJheS5pc0FycmF5KGxpc3QpKSByZXR1cm4gbnVsbFxyXG4gIGNvbnN0IGl0ZW1zID0gbGlzdC5maWx0ZXIoKGl0ZW0pOiBpdGVtIGlzIFJlY29yZDxzdHJpbmcsIHVua25vd24+ID0+IEJvb2xlYW4oaXRlbSkgJiYgdHlwZW9mIGl0ZW0gPT09ICdvYmplY3QnKVxyXG4gIHJldHVybiBpdGVtcy5maW5kKChpdGVtKSA9PiBpdGVtLmVuYWJsZSAhPT0gZmFsc2UpID8/IGl0ZW1zWzBdID8/IG51bGxcclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NjhDMFx1NkQ0QiBTbm93THVtYSBcdTY2MkZcdTU0MjZcdTg4QzVcdTU5N0RcdTMwMDJcclxuICogQHBhcmFtIGRpciBcdTRFM0JcdTRFQkFcdTU4NkJcdTc2ODRcdTc2RUVcdTVGNTVcdTMwMDJcclxuICogQHJldHVybnMgXHU2OEMwXHU2RDRCXHU3RUQzXHU2NzlDXHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gZGV0ZWN0SW5zdGFsbChkaXI6IHN0cmluZyk6IEluc3RhbGxJbmZvIHtcclxuICBjb25zdCB0YXJnZXQgPSBTdHJpbmcoZGlyIHx8ICcnKS50cmltKClcclxuICBpZiAoIXRhcmdldCkgcmV0dXJuIHsgaW5zdGFsbGVkOiBmYWxzZSwgcmVhc29uOiAnXHU4RkQ4XHU2Q0ExXHU1ODZCIFNub3dMdW1hIFx1NzZFRVx1NUY1NScsIGRpcjogJycsIGVudHJ5OiAnJywgbm9kZUV4ZTogJycsIHZlcnNpb246ICcnIH1cclxuICBpZiAoL1teXFx4MDAtXFx4N2ZdLy50ZXN0KHRhcmdldCkpIHtcclxuICAgIHJldHVybiB7XHJcbiAgICAgIGluc3RhbGxlZDogZmFsc2UsXHJcbiAgICAgIHJlYXNvbjogJ1x1NzZFRVx1NUY1NVx1OTFDQ1x1NjcwOVx1NEUyRFx1NjU4N1x1RkYwQ1x1OEJGN1x1NjM2Mlx1NjIxMFx1N0VBRlx1ODJGMVx1NjU4N1x1OERFRlx1NUY4NFx1RkYwOFx1NEY4Qlx1NTk4MiBEOlxcXFxTbm93THVtYVx1RkYwOScsXHJcbiAgICAgIGRpcjogdGFyZ2V0LFxyXG4gICAgICBlbnRyeTogJycsXHJcbiAgICAgIG5vZGVFeGU6ICcnLFxyXG4gICAgICB2ZXJzaW9uOiAnJyxcclxuICAgIH1cclxuICB9XHJcbiAgY29uc3QgZW50cnkgPSBqb2luKHRhcmdldCwgJ2luZGV4Lm1qcycpXHJcbiAgaWYgKCFleGlzdHNTeW5jKGVudHJ5KSkge1xyXG4gICAgcmV0dXJuIHtcclxuICAgICAgaW5zdGFsbGVkOiBmYWxzZSxcclxuICAgICAgcmVhc29uOiBgXHU1NzI4ICR7dGFyZ2V0fSBcdTkxQ0NcdTZDQTFcdTYyN0VcdTUyMzAgaW5kZXgubWpzXHVGRjBDXHU4QkY3XHU3ODZFXHU4QkE0IFNub3dMdW1hIFx1NzZFRVx1NUY1NVx1NEY0RFx1N0Y2RWAsXHJcbiAgICAgIGRpcjogdGFyZ2V0LFxyXG4gICAgICBlbnRyeTogJycsXHJcbiAgICAgIG5vZGVFeGU6ICcnLFxyXG4gICAgICB2ZXJzaW9uOiAnJyxcclxuICAgIH1cclxuICB9XHJcbiAgY29uc3Qgbm9kZUV4ZSA9IGpvaW4odGFyZ2V0LCAnbm9kZS5leGUnKVxyXG4gIGNvbnN0IHJlbGVhc2UgPSByZWFkSnNvblNhZmUoam9pbih0YXJnZXQsICdyZWxlYXNlLmpzb24nKSlcclxuICBjb25zdCBwa2cgPSByZWFkSnNvblNhZmUoam9pbih0YXJnZXQsICdwYWNrYWdlLmpzb24nKSlcclxuICBjb25zdCB2ZXJzaW9uID0gc3RyaW5nQXQocmVsZWFzZSwgJ3ZlcnNpb24nKSB8fCBzdHJpbmdBdChwa2csICd2ZXJzaW9uJykgfHwgJz8nXHJcbiAgcmV0dXJuIHsgaW5zdGFsbGVkOiB0cnVlLCByZWFzb246ICcnLCBkaXI6IHRhcmdldCwgZW50cnksIG5vZGVFeGU6IGV4aXN0c1N5bmMobm9kZUV4ZSkgPyBub2RlRXhlIDogJycsIHZlcnNpb24gfVxyXG59XHJcblxyXG4vKipcclxuICogXHU0RUNFIFNub3dMdW1hIFx1NzY4NFx1OTE0RFx1N0Y2RVx1OTFDQ1x1OEJGQlx1NTFGQVx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1NzY4NCBPbmVCb3QgSFRUUCAvIFdTIFx1NTczMFx1NTc0MFx1NEUwRSB0b2tlblx1MzAwMlxyXG4gKiBcdTUzNTVcdTUzRjdcdTg5ODZcdTc2RDZcdTY1ODdcdTRFRjYgb25lYm90Xzx1aW4+Lmpzb24gXHU5MUNDIG1vZGU9c25hcHNob3QgXHU2NUY2XHU4ODY4XHU3OTNBXHUzMDBDXHU2NTc0XHU0RUZEXHU1RkVCXHU3MTY3XHUzMDBEXHVGRjBDXHU0RTBEXHU1MThEXHU1NDhDXHU1MTY4XHU1QzQwXHU1M0UwXHU1MkEwXHUzMDAyXHJcbiAqIEBwYXJhbSBkaXIgU25vd0x1bWEgXHU3NkVFXHU1RjU1XHUzMDAyXHJcbiAqIEBwYXJhbSB1aW4gXHU2NzNBXHU1NjY4XHU0RUJBIFFRIFx1NTNGN1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTU3MzBcdTU3NDBcdUZGMUJcdTRFMDBcdTRFMkFcdTkwRkRcdTZDQTFcdThCRkJcdTUyMzBcdTY1RjYgZm91bmQ9ZmFsc2VcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiByZWFkT25lQm90RW5kcG9pbnQoZGlyOiBzdHJpbmcsIHVpbjogc3RyaW5nKTogRGV0ZWN0ZWRFbmRwb2ludCB7XHJcbiAgY29uc3QgY2ZnRGlyID0gam9pbihTdHJpbmcoZGlyIHx8ICcnKS50cmltKCksICdjb25maWcnKVxyXG4gIGNvbnN0IGdsb2JhbCA9IHJlYWRKc29uU2FmZShqb2luKGNmZ0RpciwgJ29uZWJvdC5qc29uJykpXHJcbiAgY29uc3QgcGVyID0gcmVhZEpzb25TYWZlKGpvaW4oY2ZnRGlyLCBgb25lYm90XyR7U3RyaW5nKHVpbiB8fCAnJykudHJpbSgpfS5qc29uYCkpXHJcbiAgY29uc3Qgc25hcHNob3QgPSBzdHJpbmdBdChwZXIsICdtb2RlJykgPT09ICdzbmFwc2hvdCdcclxuICBjb25zdCBzb3VyY2VzID0gc25hcHNob3QgPyBbcGVyXSA6IFtnbG9iYWwsIHBlcl0uZmlsdGVyKChpdGVtKSA9PiBpdGVtICE9PSBudWxsKVxyXG4gIGxldCBodHRwOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiB8IG51bGwgPSBudWxsXHJcbiAgbGV0IHdzOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiB8IG51bGwgPSBudWxsXHJcbiAgZm9yIChjb25zdCBzb3VyY2Ugb2Ygc291cmNlcykge1xyXG4gICAgY29uc3QgbmV0d29ya3MgPSBvYmplY3RBdChzb3VyY2UsICduZXR3b3JrcycpXHJcbiAgICBjb25zdCBmb3VuZEh0dHAgPSBwaWNrU2VydmVyKG5ldHdvcmtzLmh0dHBTZXJ2ZXJzKVxyXG4gICAgY29uc3QgZm91bmRXcyA9IHBpY2tTZXJ2ZXIobmV0d29ya3Mud3NTZXJ2ZXJzKVxyXG4gICAgaWYgKGZvdW5kSHR0cCkgaHR0cCA9IGZvdW5kSHR0cFxyXG4gICAgaWYgKGZvdW5kV3MpIHdzID0gZm91bmRXc1xyXG4gIH1cclxuICBjb25zdCBodHRwU2VydmVyOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiB8IG51bGwgPSBodHRwXHJcbiAgY29uc3Qgd3NTZXJ2ZXI6IFJlY29yZDxzdHJpbmcsIHVua25vd24+IHwgbnVsbCA9IHdzXHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NzZEMVx1NTQyQ1x1NTcyOCAwLjAuMC4wIC8gOjogXHU2NUY2XHU2MzYyXHU2MjEwXHU2NzJDXHU2NzNBXHU1NkRFXHU3M0FGXHU1NzMwXHU1NzQwXHUzMDAyXHJcbiAgICogQHBhcmFtIHNlcnZlciBcdTkxNERcdTdGNkVcdTkxQ0NcdTc2ODRcdTY3MERcdTUyQTFcdTk4NzlcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTUzRUZcdTc1MjhcdTRFOEVcdThGREVcdTYzQTVcdTc2ODQgaG9zdFx1MzAwMlxyXG4gICAqL1xyXG4gIGNvbnN0IGhvc3RPZiA9IChzZXJ2ZXI6IFJlY29yZDxzdHJpbmcsIHVua25vd24+IHwgbnVsbCk6IHN0cmluZyA9PiB7XHJcbiAgICBjb25zdCBob3N0ID0gc3RyaW5nQXQoc2VydmVyLCAnaG9zdCcpXHJcbiAgICByZXR1cm4gIWhvc3QgfHwgaG9zdCA9PT0gJzAuMC4wLjAnIHx8IGhvc3QgPT09ICc6OicgPyAnMTI3LjAuMC4xJyA6IGhvc3RcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NTNENlx1NjcwRFx1NTJBMVx1OTg3OVx1OTFDQ1x1NzY4NFx1N0FFRlx1NTNFM1x1RkYwOFx1NTNFRlx1ODBGRFx1NjYyRlx1NjU3MFx1NUI1N1x1NjIxNlx1NUI1N1x1N0IyNlx1NEUzMlx1RkYwOVx1MzAwMlxyXG4gICAqIEBwYXJhbSBzZXJ2ZXIgXHU5MTREXHU3RjZFXHU5MUNDXHU3Njg0XHU2NzBEXHU1MkExXHU5ODc5XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU3QUVGXHU1M0UzXHU1QjU3XHU3QjI2XHU0RTMyXHVGRjFCXHU4QkZCXHU0RTBEXHU1MjMwXHU3RUQ5XHU3QTdBXHU0RTMyXHUzMDAyXHJcbiAgICovXHJcbiAgY29uc3QgcG9ydE9mID0gKHNlcnZlcjogUmVjb3JkPHN0cmluZywgdW5rbm93bj4gfCBudWxsKTogc3RyaW5nID0+IHtcclxuICAgIGlmICghc2VydmVyKSByZXR1cm4gJydcclxuICAgIGNvbnN0IHBvcnQgPSBzZXJ2ZXIucG9ydFxyXG4gICAgcmV0dXJuIHR5cGVvZiBwb3J0ID09PSAnbnVtYmVyJyA/IFN0cmluZyhwb3J0KSA6IHR5cGVvZiBwb3J0ID09PSAnc3RyaW5nJyA/IHBvcnQgOiAnJ1xyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU1M0Q2XHU2NzBEXHU1MkExXHU5ODc5XHU5MUNDXHU3Njg0IHBhdGhcdUZGMDgnLycgXHU3QjQ5XHU0RThFXHU2Q0ExXHU2NzA5XHVGRjA5XHUzMDAyXHJcbiAgICogQHBhcmFtIHNlcnZlciBcdTkxNERcdTdGNkVcdTkxQ0NcdTc2ODRcdTY3MERcdTUyQTFcdTk4NzlcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTRFRTUgLyBcdTVGMDBcdTU5MzRcdTc2ODRcdThERUZcdTVGODRcdTYyMTZcdTdBN0FcdTRFMzJcdTMwMDJcclxuICAgKi9cclxuICBjb25zdCBwYXRoT2YgPSAoc2VydmVyOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiB8IG51bGwpOiBzdHJpbmcgPT4ge1xyXG4gICAgY29uc3QgcGF0aCA9IHN0cmluZ0F0KHNlcnZlciwgJ3BhdGgnKVxyXG4gICAgcmV0dXJuIHBhdGggJiYgcGF0aCAhPT0gJy8nID8gKHBhdGguc3RhcnRzV2l0aCgnLycpID8gcGF0aCA6IGAvJHtwYXRofWApIDogJydcclxuICB9XHJcblxyXG4gIGNvbnN0IGh0dHBQb3J0ID0gcG9ydE9mKGh0dHBTZXJ2ZXIpXHJcbiAgY29uc3Qgd3NQb3J0ID0gcG9ydE9mKHdzU2VydmVyKVxyXG4gIGNvbnN0IGh0dHBUb2tlbiA9IHN0cmluZ0F0KGh0dHBTZXJ2ZXIsICdhY2Nlc3NUb2tlbicpXHJcbiAgY29uc3Qgd3NUb2tlbiA9IHN0cmluZ0F0KHdzU2VydmVyLCAnYWNjZXNzVG9rZW4nKVxyXG4gIHJlZ2lzdGVyU2VjcmV0KGh0dHBUb2tlbilcclxuICByZWdpc3RlclNlY3JldCh3c1Rva2VuKVxyXG4gIHJldHVybiB7XHJcbiAgICBodHRwVXJsOiBodHRwUG9ydCA/IGBodHRwOi8vJHtob3N0T2YoaHR0cFNlcnZlcil9OiR7aHR0cFBvcnR9JHtwYXRoT2YoaHR0cFNlcnZlcil9YCA6ICcnLFxyXG4gICAgd3NVcmw6IHdzUG9ydCA/IGB3czovLyR7aG9zdE9mKHdzU2VydmVyKX06JHt3c1BvcnR9JHtwYXRoT2Yod3NTZXJ2ZXIpfWAgOiAnJyxcclxuICAgIGh0dHBUb2tlbixcclxuICAgIHdzVG9rZW4sXHJcbiAgICBmb3VuZDogQm9vbGVhbihodHRwUG9ydCB8fCB3c1BvcnQpLFxyXG4gIH1cclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NEVDRVx1NTczMFx1NTc0MFx1OTFDQ1x1NjJDNiBob3N0IC8gcG9ydFx1RkYwOFx1NjNBMlx1N0FFRlx1NTNFM1x1NzUyOFx1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gdXJsIGh0dHAocykvd3MocykgXHU1NzMwXHU1NzQwXHUzMDAyXHJcbiAqIEByZXR1cm5zIGhvc3QgXHU0RTBFIHBvcnRcdUZGMUJcdTg5RTNcdTY3OTBcdTRFMERcdTUxRkFcdTY3NjVcdTdFRDkgbnVsbFx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIGVuZHBvaW50SG9zdFBvcnQodXJsOiBzdHJpbmcpOiB7IGhvc3Q6IHN0cmluZzsgcG9ydDogbnVtYmVyIH0gfCBudWxsIHtcclxuICB0cnkge1xyXG4gICAgY29uc3QgcGFyc2VkID0gbmV3IFVSTChTdHJpbmcodXJsIHx8ICcnKSlcclxuICAgIGNvbnN0IHBvcnQgPSBOdW1iZXIocGFyc2VkLnBvcnQgfHwgKHBhcnNlZC5wcm90b2NvbCA9PT0gJ2h0dHBzOicgfHwgcGFyc2VkLnByb3RvY29sID09PSAnd3NzOicgPyA0NDMgOiA4MCkpXHJcbiAgICByZXR1cm4gcGFyc2VkLmhvc3RuYW1lICYmIHBvcnQgPyB7IGhvc3Q6IHBhcnNlZC5ob3N0bmFtZSwgcG9ydCB9IDogbnVsbFxyXG4gIH0gY2F0Y2gge1xyXG4gICAgcmV0dXJuIG51bGxcclxuICB9XHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdThGRDlcdTRFMkFcdTdBRUZcdTUzRTNcdTczQjBcdTU3MjhcdTgwRkRcdTRFMERcdTgwRkRcdThGREVcdTRFMEFcdUZGMDhcdTgwRkRcdThGREUgPSBcdTY3MDlcdTdBMEJcdTVFOEZcdTU3MjhcdTc2RDFcdTU0MkNcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIHRhcmdldCBob3N0IFx1NEUwRSBwb3J0XHUzMDAyXHJcbiAqIEBwYXJhbSBvcHRpb25zLnRpbWVvdXRNcyBcdThGREVcdTYzQTVcdThEODVcdTY1RjZcdTMwMDJcclxuICogQHJldHVybnMgXHU2NjJGXHU1NDI2XHU4RkRFXHU1Rjk3XHU0RTBBXHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gcG9ydE9wZW4oXHJcbiAgdGFyZ2V0OiB7IGhvc3Q6IHN0cmluZzsgcG9ydDogbnVtYmVyIH0sXHJcbiAgb3B0aW9uczogeyB0aW1lb3V0TXM/OiBudW1iZXIgfSA9IHt9LFxyXG4pOiBQcm9taXNlPGJvb2xlYW4+IHtcclxuICBjb25zdCB0aW1lb3V0TXMgPSBvcHRpb25zLnRpbWVvdXRNcyA/PyA4MDBcclxuICByZXR1cm4gbmV3IFByb21pc2U8Ym9vbGVhbj4oKHJlc29sdmUpID0+IHtcclxuICAgIGxldCBzZXR0bGVkID0gZmFsc2VcclxuICAgIGNvbnN0IHNvY2tldCA9IG5ldC5jb25uZWN0KHsgaG9zdDogdGFyZ2V0Lmhvc3QsIHBvcnQ6IHRhcmdldC5wb3J0IH0pXHJcbiAgICAvKipcclxuICAgICAqIFx1NjUzNlx1NUMzRVx1RkYxQVx1NEZERFx1OEJDMVx1NTNFQSByZXNvbHZlIFx1NEUwMFx1NkIyMVx1RkYwQ1x1NUU3Nlx1OTUwMFx1NkJDMVx1NjNBMlx1NkQ0Qlx1NzUyOFx1NzY4NFx1OEZERVx1NjNBNVx1MzAwMlxyXG4gICAgICogQHBhcmFtIHZhbHVlIFx1N0VEM1x1Njc5Q1x1MzAwMlxyXG4gICAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICAgKi9cclxuICAgIGNvbnN0IGZpbmlzaCA9ICh2YWx1ZTogYm9vbGVhbik6IHZvaWQgPT4ge1xyXG4gICAgICBpZiAoc2V0dGxlZCkgcmV0dXJuXHJcbiAgICAgIHNldHRsZWQgPSB0cnVlXHJcbiAgICAgIHNvY2tldC5kZXN0cm95KClcclxuICAgICAgcmVzb2x2ZSh2YWx1ZSlcclxuICAgIH1cclxuICAgIHNvY2tldC5zZXRUaW1lb3V0KHRpbWVvdXRNcywgKCkgPT4gZmluaXNoKGZhbHNlKSlcclxuICAgIHNvY2tldC5vbmNlKCdjb25uZWN0JywgKCkgPT4gZmluaXNoKHRydWUpKVxyXG4gICAgc29ja2V0Lm9uY2UoJ2Vycm9yJywgKCkgPT4gZmluaXNoKGZhbHNlKSlcclxuICB9KVxyXG59XHJcblxyXG4vKipcclxuICogXHU3RjUxXHU1MTczXHU2NjJGXHU0RTBEXHU2NjJGXHU3NzFGXHU3Njg0XHU2RDNCXHU3NzQwXHVGRjA4XHU0RTBEXHU1M0VBXHU3NzBCXHU3QUVGXHU1M0UzXHVGRjBDXHU4MDBDXHU2NjJGXHU3NzFGXHU4MEZEXHU1NkRFXHU0RTAwXHU2QjIxIE9uZUJvdCBcdThCRjdcdTZDNDJcdUZGMDlcdTMwMDJcclxuICogXHU3NTI4XHU2NzY1XHU1MjI0XHU2NUFEXHUzMDBDXHU1REYyXHU3RUNGXHU2NzA5XHU0RTAwXHU0RTJBIFNub3dMdW1hIFx1NTcyOFx1OEREMVx1RkYwQ1x1NzZGNFx1NjNBNVx1NTkwRFx1NzUyOFx1MzAwRFx1MzAwMlxyXG4gKiBAcGFyYW0gZW5kcG9pbnQgXHU3RjUxXHU1MTczXHU1NzMwXHU1NzQwXHUzMDAyXHJcbiAqIEBwYXJhbSBvcHRpb25zLnRpbWVvdXRNcyBcdThEODVcdTY1RjZcdTMwMDJcclxuICogQHJldHVybnMgXHU2NjJGXHU1NDI2XHU1M0VGXHU3NTI4XHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgYXN5bmMgZnVuY3Rpb24gZ2F0ZXdheUhlYWx0aHkoZW5kcG9pbnQ6IE9uZUJvdEVuZHBvaW50LCBvcHRpb25zOiB7IHRpbWVvdXRNcz86IG51bWJlciB9ID0ge30pOiBQcm9taXNlPGJvb2xlYW4+IHtcclxuICBpZiAoIWVuZHBvaW50Lmh0dHBVcmwpIHJldHVybiBmYWxzZVxyXG4gIHRyeSB7XHJcbiAgICBjb25zdCBoZWFkZXJzOiBSZWNvcmQ8c3RyaW5nLCBzdHJpbmc+ID0geyAnY29udGVudC10eXBlJzogJ2FwcGxpY2F0aW9uL2pzb24nIH1cclxuICAgIGlmIChlbmRwb2ludC5odHRwVG9rZW4pIGhlYWRlcnMuYXV0aG9yaXphdGlvbiA9IGBCZWFyZXIgJHtlbmRwb2ludC5odHRwVG9rZW59YFxyXG4gICAgY29uc3QgcmVzcG9uc2UgPSBhd2FpdCBmZXRjaChgJHtlbmRwb2ludC5odHRwVXJsLnJlcGxhY2UoL1xcLyskLywgJycpfS9nZXRfbG9naW5faW5mb2AsIHtcclxuICAgICAgbWV0aG9kOiAnUE9TVCcsXHJcbiAgICAgIGhlYWRlcnMsXHJcbiAgICAgIGJvZHk6ICd7fScsXHJcbiAgICAgIHNpZ25hbDogQWJvcnRTaWduYWwudGltZW91dChvcHRpb25zLnRpbWVvdXRNcyA/PyAxNTAwKSxcclxuICAgIH0pXHJcbiAgICBjb25zdCBqc29uID0gKGF3YWl0IHJlc3BvbnNlLmpzb24oKS5jYXRjaCgoKSA9PiBudWxsKSkgYXMgeyBzdGF0dXM/OiBzdHJpbmc7IHJldGNvZGU/OiBudW1iZXIgfSB8IG51bGxcclxuICAgIHJldHVybiBCb29sZWFuKGpzb24gJiYgKGpzb24uc3RhdHVzID09PSAnb2snIHx8IGpzb24ucmV0Y29kZSA9PT0gMCkpXHJcbiAgfSBjYXRjaCB7XHJcbiAgICByZXR1cm4gZmFsc2VcclxuICB9XHJcbn1cclxuIiwgIi8vIEx1bWEgXHUwMEI3IFNub3dMdW1hIFx1OEZEQlx1N0EwQlx1N0JBMVx1NzQwNiArIFx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1NjNBNVx1NTE2NVx1MzAwMlxyXG4vL1xyXG4vLyBcdTI2QTAgU25vd0x1bWEgXHU3Njg0IEVVTEEgXHU3QjJDIDUuNCBcdTY3NjFcdUZGMUFcdTYyOEFcdTVCODNcdTMwMENcdTVFNzZcdTUxNjVcdTdCMkNcdTRFMDlcdTY1QjlcdTVCODlcdTg4QzVcdTUzMDVcdTYyMTZcdTkwMUFcdThGQzdcdTgxRUFcdTUyQThcdTUzMTZcdTgxMUFcdTY3MkNcdTkwRThcdTdGNzJcdTMwMERcdTk3MDBcdTg5ODFcdTRGNUNcdTgwMDVcdTRFNjZcdTk3NjJcdTYzODhcdTY3NDNcdTMwMDJcclxuLy8gICBcdTYyNDBcdTRFRTVcdThGRDlcdTkxQ0NcdTRFMERcdTRFMEJcdThGN0RcdTMwMDFcdTRFMERcdTg5RTNcdTUzOEJcdTMwMDFcdTRFMERcdTY2RkZcdTRFM0JcdTRFQkFcdTU0MENcdTYxMEZcdTUzNEZcdThCQUVcdTIwMTRcdTIwMTRcdTUzRUFcdTdCQTFcdTc0MDZcdTRFM0JcdTRFQkFcdTgxRUFcdTVERjFcdTg4QzVcdTU5N0RcdTMwMDFcdTVFNzZcdTU3MjhcdTVCODNcdTgxRUFcdTVERjFcdTc2ODRcdTc1NENcdTk3NjJcdTkxQ0NcdTU0MENcdTYxMEZcdThGQzdcdTUzNEZcdThCQUVcdTc2ODRcdTkwQTNcdTRFRkRcdTUyNkZcdTY3MkNcdTMwMDJcclxuLy8gXHUyNkEwIFx1NkMzOFx1OEZEQ1x1NEUwRFx1NUYwMCBob29rQXV0b0xvYWRcdUZGMUFcdTUzRUFcdTdFRDlcdTMwMENcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTYyNDBcdTU3MjhcdTc2ODRcdTkwQTNcdTRFMkEgUVEgXHU4RkRCXHU3QTBCXHUzMDBEXHU2MjRCXHU1MkE4XHU2M0E1XHU1MTY1XHVGRjBDXHU0RTNCXHU0RUJBXHU3Njg0XHU0RTNCXHU1M0Y3XHU3OEIwXHU5MEZEXHU0RTBEXHU3OEIwXHUzMDAyXHJcbi8vICAgXHU4QkE0XHU0RTBEXHU1MUZBXHU4RkRCXHU3QTBCXHU3NjdCXHU1RjU1XHU3Njg0XHU2NjJGXHU1NEVBXHU0RTJBXHU1M0Y3XHU2NUY2XHU1QjgxXHU1M0VGXHU0RTBEXHU2M0E1XHU1MTY1XHVGRjFBXHU5MDAwXHU1MUZBXHU3NjdCXHU1RjU1XHU3Njg0IFFRIFx1OEZEQlx1N0EwQlx1OEJBNFx1NEUwRFx1NTFGQVx1NTNGN1x1RkYwQ1x1NjNBNVx1OEZEQlx1NTNCQlx1NTNFQVx1NEYxQVx1NUY5N1x1NTIzMFx1NEUwMFx1NEUyQVx1OEZERVx1NEUwRFx1NEUwQVx1NzY4NCBob29rXHUzMDAyXHJcblxyXG5pbXBvcnQgeyBleGVjRmlsZSwgc3Bhd24gfSBmcm9tICdub2RlOmNoaWxkX3Byb2Nlc3MnXHJcbmltcG9ydCB0eXBlIHsgQ2hpbGRQcm9jZXNzIH0gZnJvbSAnbm9kZTpjaGlsZF9wcm9jZXNzJ1xyXG5pbXBvcnQgeyByYW5kb21CeXRlcyB9IGZyb20gJ25vZGU6Y3J5cHRvJ1xyXG5pbXBvcnQgeyBleGlzdHNTeW5jLCB1bmxpbmtTeW5jIH0gZnJvbSAnbm9kZTpmcydcclxuaW1wb3J0IHsgam9pbiB9IGZyb20gJ25vZGU6cGF0aCdcclxuXHJcbmltcG9ydCB0eXBlIHsgTG9nU2luayB9IGZyb20gJy4uLy4uL2NvcmUvbG9nZ2VyLmpzJ1xyXG5pbXBvcnQgdHlwZSB7IE9uZUJvdEVuZHBvaW50IH0gZnJvbSAnLi4vdHlwZXMuanMnXHJcbmltcG9ydCB7IGRldGVjdEluc3RhbGwsIGVuZHBvaW50SG9zdFBvcnQsIGdhdGV3YXlIZWFsdGh5LCBwb3J0T3BlbiB9IGZyb20gJy4vZGV0ZWN0LmpzJ1xyXG5pbXBvcnQgeyBjcmVhdGVTbm93THVtYVdlYlVpLCBTbm93THVtYVdlYlVpRXJyb3IgfSBmcm9tICcuL3dlYnVpLmpzJ1xyXG5pbXBvcnQgdHlwZSB7IFNub3dMdW1hUHJvY2VzcywgU25vd0x1bWFXZWJVaSB9IGZyb20gJy4vd2VidWkuanMnXHJcblxyXG4vKiogXHU1NDJGXHU1MkE4IC8gXHU2M0E1XHU1MTY1XHU3Njg0XHU3RUQzXHU2NzlDXHVGRjFBXHU3RUQ5XHU5NzYyXHU2NzdGXHU3Njg0XHU0RTAwXHU1M0U1XHU4QkREXHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgU25vd0x1bWFSZXN1bHQge1xyXG4gIC8qKiBcdTUyQThcdTRGNUNcdTY2MkZcdTU0MjZcdTYyMTBcdTUyOUZcdTMwMDIgKi9cclxuICBvazogYm9vbGVhblxyXG4gIC8qKiBcdTk3NjJcdTU0MTFcdTRFM0JcdTRFQkFcdTc2ODRcdThCRjRcdTY2MEVcdTMwMDIgKi9cclxuICBtZXNzYWdlOiBzdHJpbmdcclxufVxyXG5cclxuLyoqIFx1NEUwMFx1NkIyMVx1MzAwQ1x1NjNBNVx1NTE2NVx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1MzAwRFx1NzY4NFx1N0VEM1x1OEJCQVx1RkYwOFx1OTc2Mlx1Njc3Rlx1NUM1NVx1NzkzQVx1NjVGNlx1OTVGNFx1N0VCRlx1NzUyOFx1RkYwOVx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIEF0dGFjaFJlc3VsdCBleHRlbmRzIFNub3dMdW1hUmVzdWx0IHtcclxuICAvKiogXHU2QkVCXHU3OUQyXHU2NUY2XHU5NUY0XHU2MjMzXHUzMDAyICovXHJcbiAgYXQ6IG51bWJlclxyXG59XHJcblxyXG4vKiogXHU2MzExXHU5MDA5XHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU4RkRCXHU3QTBCXHU3Njg0XHU3RUQzXHU4QkJBXHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgQm90UHJvY2Vzc1BpY2sge1xyXG4gIC8qKiBcdTkwMDlcdTRFMkRcdTc2ODRcdThGREJcdTdBMEJcdUZGMUJudWxsID0gXHU2Q0ExXHU2Q0Q1XHU1Qjg5XHU1MTY4XHU1NzMwXHU5MDA5XHUzMDAyICovXHJcbiAgcHJvYzogU25vd0x1bWFQcm9jZXNzIHwgbnVsbFxyXG4gIC8qKiBcdTZDQTFcdTkwMDlcdTRFMkRcdTY1RjZcdTc2ODRcdTUzOUZcdTU2RTBcdUZGMDhcdTdFRDlcdTRFM0JcdTRFQkFcdTc3MEJcdUZGMDlcdTMwMDIgKi9cclxuICByZWFzb246IHN0cmluZ1xyXG59XHJcblxyXG4vKiogXHU3QkExXHU3NDA2IFNub3dMdW1hIFx1OTcwMFx1ODk4MVx1NzY4NFx1NTkxNlx1OTBFOFx1OEY5M1x1NTE2NVx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIFNub3dMdW1hTWFuYWdlck9wdGlvbnMge1xyXG4gIC8qKiBcdTRFM0JcdTRFQkFcdTU4NkJcdTc2ODQgU25vd0x1bWEgXHU3NkVFXHU1RjU1XHVGRjA4XHU3M0IwXHU1M0Q2XHVGRjFBXHU5NzYyXHU2NzdGXHU2NTM5XHU5MTREXHU3RjZFXHU1NDBFXHU0RTBEXHU3NTI4XHU5MUNEXHU1RUZBXHU3QkExXHU3NDA2XHU1NjY4XHVGRjA5XHUzMDAyICovXHJcbiAgZGlyOiAoKSA9PiBzdHJpbmdcclxuICAvKiogXHU2M0E3XHU1MjM2XHU1M0YwXHU3QUVGXHU1M0UzXHUzMDAyICovXHJcbiAgcG9ydDogKCkgPT4gbnVtYmVyXHJcbiAgLyoqIFx1NjNBN1x1NTIzNlx1NTNGMFx1NUJDNlx1NzgwMVx1MzAwMiAqL1xyXG4gIHBhc3N3b3JkOiAoKSA9PiBzdHJpbmdcclxuICAvKiogXHU0RkREXHU1QjU4XHVGRjA4XHU2MjE2XHU2NTM5XHU2Mzg5XHVGRjA5XHU2M0E3XHU1MjM2XHU1M0YwXHU1QkM2XHU3ODAxXHVGRjFCYXV0bz10cnVlIFx1ODg2OFx1NzkzQVx1NjYyRlx1NjNEMlx1NEVGNlx1ODFFQVx1NTJBOFx1NzUxRlx1NjIxMFx1NzY4NFx1MzAwMiAqL1xyXG4gIHNhdmVQYXNzd29yZDogKHB3OiBzdHJpbmcsIGF1dG86IGJvb2xlYW4pID0+IHZvaWRcclxuICAvKiogXHU2NzNBXHU1NjY4XHU0RUJBIFFRIFx1NTNGN1x1RkYwOFx1NTNFQVx1N0VEOVx1NUI4M1x1NjNBNVx1NTE2NVx1RkYwOVx1MzAwMiAqL1xyXG4gIGJvdFFROiAoKSA9PiBzdHJpbmdcclxuICAvKiogXHU1RjUzXHU1MjREXHU3NTFGXHU2NTQ4XHU3Njg0IE9uZUJvdCBcdTU3MzBcdTU3NDBcdUZGMDhcdTUyMjRcdTY1QURcdTMwMENcdTVERjJcdTdFQ0ZcdTY3MDlcdTVCOUVcdTRGOEJcdTU3MjhcdThERDFcdTMwMERcdTc1MjhcdUZGMDlcdTMwMDIgKi9cclxuICBlbmRwb2ludDogKCkgPT4gT25lQm90RW5kcG9pbnRcclxuICAvKiogXHU2NUU1XHU1RkQ3XHU1MUZBXHU1M0UzXHVGRjA4c25vd2x1bWEgXHU1MzNBXHU1N0RGXHVGRjA5XHUzMDAyICovXHJcbiAgbG9nOiBMb2dTaW5rXHJcbn1cclxuXHJcbi8qKiBcdTVCRjlcdTU5MTZcdTY2QjRcdTk3MzJcdTc2ODRcdTdCQTFcdTc0MDZcdTU2NjhcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBTbm93THVtYU1hbmFnZXIge1xyXG4gIC8qKiBcdTczQjBcdTU3MjhcdTY3MDlcdTZDQTFcdTY3MDlcdTU3MjhcdThGRDBcdTg4NENcdUZGMDhcdTYzQTdcdTUyMzZcdTUzRjBcdTgwRkRcdTU2REVcdThCRERcdUZGMENcdTYyMTZcdTdBRUZcdTUzRTNcdTU3MjhcdTc2RDFcdTU0MkNcdUZGMENcdTYyMTZcdTYzRDJcdTRFRjZcdTU0MkZcdTUyQThcdTc2ODRcdThGREJcdTdBMEJcdThGRDhcdTZEM0JcdTc3NDBcdUZGMDlcdTMwMDIgKi9cclxuICBydW5uaW5nKCk6IFByb21pc2U8Ym9vbGVhbj5cclxuICAvKiogXHU1NDJGXHU1MkE4XHU4QkY3XHU2QzQyXHU4RkQ4XHU2Q0ExXHU3RUQzXHU2NzVGXHVGRjA4XHU5NzYyXHU2NzdGXHU2MjhBXHU2MzA5XHU5NEFFXHU2NjNFXHU3OTNBXHU2MjEwXHUzMDBDXHU2QjYzXHU1NzI4XHU1NDJGXHU1MkE4XHUzMDBEXHVGRjA5XHUzMDAyICovXHJcbiAgaXNTdGFydGluZygpOiBib29sZWFuXHJcbiAgLyoqIFx1NTQyRlx1NTJBOFx1RkYwOFx1OEZERVx1NzBCOVx1NEU1Rlx1NTNFQVx1NEYxQSBzcGF3biBcdTRFMDBcdTZCMjFcdUZGMDlcdTMwMDIgKi9cclxuICBzdGFydCgpOiBQcm9taXNlPFNub3dMdW1hUmVzdWx0PlxyXG4gIC8qKiBcdThCRkIgUVEgXHU4RkRCXHU3QTBCXHU1MjE3XHU4ODY4XHVGRjA4XHU5NzYyXHU2NzdGXHUzMDBDXHU3NzBCXHU3NzBCXHU2NzA5XHU1NEVBXHU0RTlCIFFRIFx1OEZEQlx1N0EwQlx1MzAwRFx1RkYwOVx1MzAwMiAqL1xyXG4gIHByb2Nlc3NlcygpOiBQcm9taXNlPFNub3dMdW1hUHJvY2Vzc1tdPlxyXG4gIC8qKlxyXG4gICAqIFx1OEJBOSBTbm93THVtYSBcdTkxQ0RcdTY1QjBcdTYzQTJcdTZENEJcdTY3RDBcdTRFMkFcdThGREJcdTdBMEJcdTc2N0JcdTVGNTVcdTc2ODRcdThEMjZcdTUzRjdcdUZGMDhcdTVGM0FcdTUyMzZcdTRGNUNcdTVFOUZcdTVCODNcdTc2ODRcdThEMjZcdTUzRjdcdTdGMTNcdTVCNThcdUZGMDlcdTMwMDJcclxuICAgKiBAcGFyYW0gcGlkIFx1OEZEQlx1N0EwQlx1NTNGN1x1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjcwMFx1NjVCMFx1OEZEQlx1N0EwQlx1NEZFMVx1NjA2Rlx1RkYxQlx1NjNBN1x1NTIzNlx1NTNGMFx1NkNBMVx1N0VEOVx1NTZERVx1Njc2NVx1NjVGNlx1NjYyRiBudWxsXHUzMDAyXHJcbiAgICovXHJcbiAgcmVmcmVzaFByb2Nlc3MocGlkOiBudW1iZXIpOiBQcm9taXNlPFNub3dMdW1hUHJvY2VzcyB8IG51bGw+XHJcbiAgLyoqIFx1NTNFQVx1N0VEOVx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1NjNBNVx1NTE2NVx1RkYxQlx1NTIyQlx1NzY4NFx1NTNGN1x1NEUwRFx1NzhCMFx1MzAwMlx1NEYyMCBwaWQgXHU2NUY2XHU1M0VBXHU2M0E1XHU1MTY1XHU4RkQ5XHU0RTAwXHU0RTJBXHU4RkRCXHU3QTBCXHVGRjA4XHU1NDExXHU1QkZDXHU5MDEwXHU4ODRDXHU2M0E1XHU1MTY1XHU3NTI4XHVGRjA5XHUzMDAyICovXHJcbiAgYXR0YWNoQm90KHBpZD86IG51bWJlcik6IFByb21pc2U8QXR0YWNoUmVzdWx0PlxyXG4gIC8qKiBcdTY0QTRcdTk1MDBcdTY3MDBcdThGRDFcdTRFMDBcdTZCMjFcdUZGMDhcdTYyMTZcdTYzMDdcdTVCOUEgcGlkXHVGRjA5XHU3Njg0XHU2M0E1XHU1MTY1XHUzMDAyICovXHJcbiAgdW5sb2FkTGFzdChwaWQ/OiBudW1iZXIpOiBQcm9taXNlPFNub3dMdW1hUmVzdWx0PlxyXG4gIC8qKlxyXG4gICAqIFx1NTQwRVx1NTNGMFx1NUJGOVx1OEQyNlx1RkYwOFx1NzUzMSAvc3RhdHVzIFx1OEY2RVx1OEJFMlx1OUE3MVx1NTJBOFx1RkYwOVx1RkYxQVx1OEJBOVx1MzAwQ1FRIFx1NURGMlx1NjNBNVx1NTE2NVx1MzAwRFx1OERERlx1NEUwQVx1NzcxRlx1NUI5RVx1NzJCNlx1NjAwMVx1MzAwMlxyXG4gICAqIFNub3dMdW1hIFx1NkNBMVx1NTcyOFx1OEREMVx1NjVGNlx1NkNFOFx1NTE2NVx1OTY4Rlx1NEU0Qlx1NkQ4OFx1NTkzMVx1RkYwQ1x1NEY1Q1x1NUU5Rlx1NjVFN1x1N0VEM1x1OEJCQVx1RkYxQlx1NTcyOFx1OEREMVx1NEUxNFx1NjI0Qlx1OTFDQ1x1NjcwOVx1NjcwOVx1NjU0OFx1NzY3Qlx1NUY1NSB0b2tlbiBcdTY1RjZcdTY4MzhcdTVCRjlcdThGREJcdTdBMEJcdTUyMTdcdTg4NjhcdUZGMUFcclxuICAgKiBcdTUzRUFcdTYyOEFcdTMwMENcdThEMjZcdTUzRjdcdTc4NkVcdThCQTRcdTY2MkZcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTMwMERcdTc2ODRcdThGREJcdTdBMEJcdTdCOTdcdTRGNUNcdTVERjJcdTYzQTVcdTUxNjVcdUZGMUJcdThCQTRcdTUxRkFcdTY3NjVcdTRFMERcdTY2MkZcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTc2ODRcdTdBQ0JcdTUyM0JcdTY0QTRcdTk1MDBcdTZDRThcdTUxNjVcdUZGMUJcclxuICAgKiBcdThCQTRcdTRFMERcdTUxRkFcdTUzRjdcdTc2ODRcdTdFRERcdTRFMERcdTUzNDdcdTdFQTdcdTYyMTBcdTVERjJcdTYzQTVcdTUxNjVcdTMwMDJcclxuICAgKiBcdTdFRERcdTRFMERcdTg5RTZcdTUzRDFcdTc2N0JcdTVGNTVcdUZGMUFcdTZDQTEgdG9rZW4gXHU2NUY2XHU1M0VBXHU2MzA5XHU4RkQwXHU4ODRDXHU3MkI2XHU2MDAxXHU1QkY5XHU4RDI2XHUzMDAyXHJcbiAgICogQHBhcmFtIHJ1bm5pbmcgXHU1RjUzXHU1MjREXHU2M0EyXHU2RDRCXHU1MjMwXHU3Njg0IFNub3dMdW1hIFx1OEZEMFx1ODg0Q1x1NzJCNlx1NjAwMVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAqL1xyXG4gIHJlY29uY2lsZUF0dGFjaChydW5uaW5nOiBib29sZWFuKTogUHJvbWlzZTx2b2lkPlxyXG4gIC8qKiBcdThGREVcdTRFMEFcdTRFNEJcdTU0MEVcdTY4MzhcdTVCRjlcdTc2N0JcdTVGNTVcdTc2ODRcdTUzRjdcdUZGMUFcdTRFMERcdTY2MkZcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTVDMzFcdTY0QTRcdTk1MDBcdTkwQTNcdTZCMjFcdTYzQTVcdTUxNjVcdTMwMDIgKi9cclxuICBjb25maXJtTG9naW4odWluOiBzdHJpbmcpOiBQcm9taXNlPGJvb2xlYW4+XHJcbiAgLyoqIFx1NjcwMFx1OEZEMVx1NEUwMFx1NkIyMVx1NURGMlx1NzdFNVx1NzY4NFx1NjNBN1x1NTIzNlx1NTNGMFx1NzY3Qlx1NUY1NVx1N0VEM1x1OEJCQVx1RkYwOFx1NTNFQVx1OEJGQlx1N0YxM1x1NUI1OFx1RkYwQ1x1NEUwRFx1NEYxQVx1ODlFNlx1NTNEMVx1NzY3Qlx1NUY1NVx1RkYwOVx1MzAwMiAqL1xyXG4gIGxvZ2luU3RhdGUoKTogeyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nOyBjb2RlOiBzdHJpbmcgfVxyXG4gIC8qKiBcdTczQjBcdTU3MjhcdTVCNThcdTc2ODRcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQzZcdTc4MDFcdUZGMDhcdTk3NjJcdTY3N0ZcdTMwMENcdTY2M0VcdTc5M0FcdTVCQzZcdTc4MDFcdTMwMERcdTc1MjhcdUZGMENcdTUzRUFcdTU3MjhcdTY3MkNcdTY3M0FcdTk3NjJcdTY3N0ZcdTkxQ0NcdTc3MEJcdTVGOTdcdTUyMzBcdUZGMDlcdTMwMDIgKi9cclxuICBwYXNzd29yZCgpOiBzdHJpbmdcclxuICAvKiogXHU5MUNEXHU3RjZFXHU2M0E3XHU1MjM2XHU1M0YwXHU1QkM2XHU3ODAxXHVGRjFBXHU1MDVDXHU2Mzg5IFNub3dMdW1hIFx1MjE5MiBcdTUyMjBcdTY1RTdcdTUxRURcdTYzNkUgXHUyMTkyIFx1NzUyOFx1NjVCMFx1NUJDNlx1NzgwMVx1OTFDRFx1NTQyRlx1MzAwMiAqL1xyXG4gIHJlc2V0UGFzc3dvcmQoKTogUHJvbWlzZTxTbm93THVtYVJlc3VsdD5cclxuICAvKipcclxuICAgKiBcdTgxRUFcdTYxMDhcdTMwMENcdTYzRDJcdTRFRjZcdTkxNERcdTdGNkVcdTkxQ0NcdTZDQTFcdTY3MDlcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQzZcdTc4MDFcdTMwMDFcdTRGNDYgU25vd0x1bWEgXHU4RkQ4XHU3NTU5XHU3NzQwXHU2NUU3XHU1MUVEXHU2MzZFXHUzMDBEXHVGRjFBXHJcbiAgICogXHU2NUU3XHU1QkM2XHU3ODAxXHU1REYyXHU2NUUwXHU0RUNFXHU1Rjk3XHU3N0U1XHVGRjBDXHU1M0VBXHU4MEZEXHU1MjIwXHU2Mzg5XHU2NUU3XHU1MUVEXHU2MzZFXHU1RTc2XHU3NTFGXHU2MjEwXHU2NUIwXHU1QkM2XHU3ODAxXHVGRjA4XHU2QjYzXHU1NzI4XHU4RkQwXHU4ODRDXHU2NUY2XHU0RjFBXHU1MTQ4XHU1MDVDXHU2Mzg5XHU1QjgzXHVGRjA5XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NjJGXHU1NDI2XHU1MDVBXHU0RTg2XHU4MUVBXHU2MTA4XHVGRjA4dHJ1ZSBcdTg4NjhcdTc5M0FcdTY1RTdcdTUxRURcdTYzNkVcdTVERjJcdTUyMjBcdTMwMDFcdTY1QjBcdTVCQzZcdTc4MDFcdTVERjJcdTRGRERcdTVCNThcdUZGMENcdTkxQ0RcdTU0MkYgU25vd0x1bWEgXHU1NDBFXHU3NTFGXHU2NTQ4XHVGRjA5XHUzMDAyXHJcbiAgICovXHJcbiAgaGVhbE1pc3NpbmdQYXNzd29yZCgpOiBQcm9taXNlPGJvb2xlYW4+XHJcbiAgLyoqIFx1NkUwNVx1N0E3QVx1NjcyQ1x1NkIyMVx1NEYxQVx1OEJERFx1NzY4NFx1N0YxM1x1NUI1OFx1RkYwOFx1NjNBNVx1NTE2NVx1N0VEM1x1OEJCQSAvIFx1NjYzNVx1NzlGMCAvIFx1NjNBN1x1NTIzNlx1NTNGMCB0b2tlblx1RkYwOVx1RkYwQ1x1NEUwRFx1NTJBOFx1NkI2M1x1NTcyOFx1OEZEMFx1ODg0Q1x1NzY4NFx1OEZEQlx1N0EwQlx1MzAwMiAqL1xyXG4gIHJlc2V0KCk6IHZvaWRcclxuICAvKiogXHU2M0QyXHU0RUY2XHU1Mzc4XHU4RjdEXHU2NUY2XHU4QzAzXHU3NTI4XHVGRjFBXHU1M0VBXHU1MTczXHU2Mzg5XHU4MUVBXHU1REYxXHU1NDJGXHU1MkE4XHU3Njg0XHU5MEEzXHU0RTJBXHU4RkRCXHU3QTBCXHUzMDAyICovXHJcbiAgZGlzcG9zZSgpOiB2b2lkXHJcbiAgLyoqIFx1NjNEMlx1NEVGNlx1NTQyRlx1NTJBOFx1NzY4NFx1OTBBM1x1NEUyQSBTbm93THVtYSBcdThGREJcdTdBMEJcdUZGMDhcdTk3NjJcdTY3N0ZcdTYzNkVcdTZCNjRcdTUxQjNcdTVCOUFcdTg5ODFcdTRFMERcdTg5ODFcdTY2M0VcdTc5M0FcdTMwMENcdTUwNUNcdTZCNjJcdTMwMERcdUZGMDlcdTMwMDIgKi9cclxuICByZWFkb25seSBvd25zUHJvY2VzczogYm9vbGVhblxyXG4gIC8qKiBcdTY3MDBcdThGRDFcdTRFMDBcdTZCMjFcdTYzQTVcdTUxNjVcdTc2ODRcdTdFRDNcdThCQkFcdTMwMDIgKi9cclxuICByZWFkb25seSBsYXN0QXR0YWNoOiBBdHRhY2hSZXN1bHRcclxuICAvKiogXHU2NzAwXHU4RkQxXHU0RTAwXHU2QjIxXHU0RUNFXHU4RkRCXHU3QTBCXHU1MjE3XHU4ODY4XHU5MUNDXHU4QkE0XHU1MjMwXHU3Njg0XHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU2NjM1XHU3OUYwXHVGRjA4XHU4RkQ4XHU2Q0ExXHU4QkE0XHU1MjMwXHU1QzMxXHU2NjJGXHU3QTdBXHU0RTMyXHVGRjA5XHUzMDAyICovXHJcbiAgcmVhZG9ubHkgYm90Tmlja25hbWU6IHN0cmluZ1xyXG4gIC8qKiBcdTYzQTdcdTUyMzZcdTUzRjBcdTU3MzBcdTU3NDBcdUZGMDhcdTk3NjJcdTY3N0ZcdTMwMENcdTYyNTNcdTVGMDBcdTYzQTdcdTUyMzZcdTUzRjBcdTMwMERcdTc1MjhcdUZGMDlcdTMwMDIgKi9cclxuICByZWFkb25seSB3ZWJ1aVVybDogc3RyaW5nXHJcbn1cclxuXHJcbi8qKiBcdTdCNDlcdTYzQTdcdTUyMzZcdTUzRjBcdThENzdcdTY3NjVcdTc2ODRcdTY3MDBcdTk1N0ZcdTY1RjZcdTk1RjRcdTRFMEVcdThGNkVcdThCRTJcdTk1RjRcdTk2OTRcdUZGMDhcdTZCRUJcdTc5RDJcdUZGMDlcdTMwMDIgKi9cclxuY29uc3QgU1RBUlRfVElNRU9VVCA9IDIwMDAwXHJcbmNvbnN0IFNUQVJUX0lOVEVSVkFMID0gNTAwXHJcblxyXG4vKiogXHU2M0E1XHU1MTY1XHU3MkI2XHU2MDAxXHU1QkY5XHU4RDI2XHVGRjFBXHU4RkRCXHU3QTBCXHU1MjE3XHU4ODY4XHU2ODM4XHU1QkY5XHU3Njg0XHU2NzAwXHU1QzBGXHU5NUY0XHU5Njk0XHVGRjA4L3N0YXR1cyBcdTRFMjRcdTc5RDJcdTRFMDBcdThGNkVcdUZGMENcdTUyMkJcdTZCQ0ZcdThGNkVcdTkwRkRcdTYyNTNcdTYyNzBcdTYzQTdcdTUyMzZcdTUzRjBcdUZGMDlcdTMwMDIgKi9cclxuY29uc3QgUkVDT05DSUxFX0lOVEVSVkFMID0gNTAwMFxyXG4vKiogXHU2M0E1XHU1MTY1XHU3MkI2XHU2MDAxXHU1QkY5XHU4RDI2XHVGRjFBXHU1MjFBXHU2M0E1XHU1MTY1XHU2MjEwXHU1MjlGXHU3Njg0XHU1QkJEXHU5NjUwXHU2NzFGXHVGRjA4XHU2QkVCXHU3OUQyXHVGRjA5XHVGRjBDaG9vayBcdThGREVcdTYzQTVcdThGRDhcdTZDQTFcdTVFRkFcdTU5N0RcdTc2ODRcdThGRDlcdTUxRTBcdTc5RDJcdTUxODVcdTUzRUFcdTg4NjVcdTRFMERcdTRGNUNcdTVFOUZcdTMwMDIgKi9cclxuY29uc3QgUkVDT05DSUxFX0dSQUNFID0gMTUwMDBcclxuXHJcbi8qKiBcdThGNkNcdTUzRDEgU25vd0x1bWEgXHU4RjkzXHU1MUZBXHU2NUY2XHU0RkREXHU3NTU5XHU3Njg0XHU4ODRDXHVGRjFBXHU1NDRBXHU4QjY2L1x1OTUxOVx1OEJFRlx1MzAwMVx1NjNBNVx1NTE2NVx1NkQ0MVx1N0EwQlx1RkYwOEhvb2tcdUZGMDlcdTMwMDFPbmVCb3QgXHU3MkI2XHU2MDAxXHU0RTBFXHU1NDJGXHU1MkE4XHU2ODA3XHU4QkIwXHUzMDAyICovXHJcbmNvbnN0IFJFTEFZX0tFRVAgPSAvXFxiKD86V0FSTnxFUlJPUnxGQVRBTClcXGJ8XFxbSG9va1xcXXxcXFtPbmVCb3RbLlxcXV18U25vd0x1bWEgc3RhcnRpbmcvXHJcbi8qKiBcdTdGQTRcdTYyMTBcdTU0NThcdTk4ODRcdTcwRURcdTUzRUFcdTU3MjhcdTU5MzFcdThEMjVcdTY1RjZcdTRGRERcdTc1NTlcdUZGMUFmYWlsZWQ9MCBcdTY2MkZcdTRGOEJcdTg4NENcdTdFREZcdThCQTFcdUZGMENcdTZDQTFcdTY3MDlcdTYzOTJcdTk2OUNcdTRFRjdcdTUwM0NcdTMwMDIgKi9cclxuY29uc3QgUkVMQVlfV0FSTVVQX0ZBSUxFRCA9IC9tZW1iZXIgd2FybXVwIGNvbXBsZXRlZC4qZmFpbGVkPVsxLTldL1xyXG5cclxuLyoqXHJcbiAqIFx1N0I0OVx1NEUwMFx1NEUwQlx1MzAwMlxyXG4gKiBAcGFyYW0gbXMgXHU2QkVCXHU3OUQyXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NTIzMFx1NzBCOVx1NTQwRSByZXNvbHZlXHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiBzbGVlcChtczogbnVtYmVyKTogUHJvbWlzZTx2b2lkPiB7XHJcbiAgcmV0dXJuIG5ldyBQcm9taXNlKChyZXNvbHZlKSA9PiB7XHJcbiAgICBzZXRUaW1lb3V0KHJlc29sdmUsIG1zKVxyXG4gIH0pXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBTbm93THVtYSBcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQzZcdTc4MDFcdTc2ODRcdTVGM0FcdTVFQTZcdTg5ODFcdTZDNDJcdUZGMDhcdTU0OENcdTVCODNcdTgxRUFcdTVERjFcdTc2ODRcdTg5QzRcdTUyMTlcdTRFMDBcdTgxRjRcdUZGMDlcdTMwMDJcclxuICogQHBhcmFtIHB3IFx1NUY4NVx1NjhDMFx1NjdFNVx1NzY4NFx1NUJDNlx1NzgwMVx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTZDQTFcdTZFRTFcdThEQjNcdTc2ODRcdTkwQTNcdTUxRTBcdTY3NjFcdUZGMUJcdTdBN0FcdTY1NzBcdTdFQzQgPSBcdTU0MDhcdTY4M0NcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBwYXNzd29yZFByb2JsZW1zKHB3OiBzdHJpbmcpOiBzdHJpbmdbXSB7XHJcbiAgY29uc3QgdGV4dCA9IFN0cmluZyhwdyB8fCAnJylcclxuICBjb25zdCBydWxlczogQXJyYXk8W2Jvb2xlYW4sIHN0cmluZ10+ID0gW1xyXG4gICAgW3RleHQubGVuZ3RoID49IDEwLCAnXHU4MUYzXHU1QzExIDEwIFx1NEY0RCddLFxyXG4gICAgWy9bYS16XS8udGVzdCh0ZXh0KSwgJ1x1ODk4MVx1NjcwOVx1NUMwRlx1NTE5OVx1NUI1N1x1NkJDRCddLFxyXG4gICAgWy9bQS1aXS8udGVzdCh0ZXh0KSwgJ1x1ODk4MVx1NjcwOVx1NTkyN1x1NTE5OVx1NUI1N1x1NkJDRCddLFxyXG4gICAgWy9bXkEtWmEtejAtOVxcc10vLnRlc3QodGV4dCksICdcdTg5ODFcdTY3MDlcdTdCMjZcdTUzRjdcdUZGMDhcdTZCRDRcdTU5ODIgISBAICNcdUZGMDknXSxcclxuICAgIFshL1xccy8udGVzdCh0ZXh0KSwgJ1x1NEUwRFx1ODBGRFx1NjcwOVx1N0E3QVx1NjgzQyddLFxyXG4gIF1cclxuICByZXR1cm4gcnVsZXMuZmlsdGVyKChbb2tdKSA9PiAhb2spLm1hcCgoWywgd2h5XSkgPT4gd2h5KVxyXG59XHJcblxyXG4vKipcclxuICogXHU3NTFGXHU2MjEwXHU2RUUxXHU4REIzIFNub3dMdW1hIFx1ODlDNFx1NTIxOVx1NzY4NFx1NUYzQVx1NUJDNlx1NzgwMVx1RkYxQVx1MjI2NTEwIFx1NEY0RFx1MzAwMVx1NjcwOVx1NTkyN1x1NUMwRlx1NTE5OVx1NTQ4Q1x1N0IyNlx1NTNGN1x1MzAwMVx1NjVFMFx1N0E3QVx1NjgzQ1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTVCQzZcdTc4MDFcdUZGMDhcdTRFMERcdTg5ODFcdTUxOTlcdThGREJcdTY1RTVcdTVGRDdcdUZGMDlcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBnZW5lcmF0ZVBhc3N3b3JkKCk6IHN0cmluZyB7XHJcbiAgY29uc3QgYm9keSA9IHJhbmRvbUJ5dGVzKDE4KS50b1N0cmluZygnYmFzZTY0dXJsJykucmVwbGFjZSgvWy1fXS9nLCAnJylcclxuICByZXR1cm4gYEFiJHtib2R5LnNsaWNlKDAsIDE2KX0jOSFgXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTUzRUFcdTYzMTFcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTYyNDBcdTU3MjhcdTc2ODRcdTkwQTNcdTRFMkEgUVEgXHU4RkRCXHU3QTBCXHUzMDAyXHU4QkM2XHU1MjJCXHU0RTBEXHU1MUZBXHU2NzY1XHU1QzMxXHU4RkQ0XHU1NkRFIG51bGxcdUZGMDhcdTVCODFcdTUzRUZcdTRFMERcdTYzQTVcdTUxNjVcdUZGMDlcdTMwMDJcclxuICpcclxuICogXHU4QkE0XHU0RTBEXHU1MUZBXHU1M0Y3XHU3Njg0XHU4RkRCXHU3QTBCXHU0RTBEXHU2M0E1XHU1MTY1XHVGRjFBUVEgXHU5MDAwXHU1MUZBXHU3NjdCXHU1RjU1XHU1NDBFXHU4RkRCXHU3QTBCXHU4RkQ4XHU1NzI4XHVGRjBDXHU0RjQ2IFNub3dMdW1hIFx1OEJBNFx1NEUwRFx1NTFGQVx1NUI4M1x1NzY3Qlx1NUY1NVx1NzY4NFx1NjYyRlx1NTRFQVx1NEUyQVx1NTNGN1x1RkYwQ1xyXG4gKiBcdTYzQTVcdThGREJcdTUzQkJcdTUzRUFcdTRGMUFcdTVGOTdcdTUyMzBcdTRFMDBcdTRFMkFcdThGREVcdTRFMERcdTRFMEFcdTc2ODQgaG9va1x1RkYwQ1x1OEZEOFx1NEYxQVx1NjI4QVx1MzAwQ1x1NkNBMVx1NjNBNVx1NEUwQVx1MzAwRFx1OTUxOVx1NjJBNVx1NjIxMFx1MzAwQ1x1NURGMlx1NjNBNVx1NTE2NVx1MzAwRFx1MzAwMlxyXG4gKiBcdTVERjJcdTdFQ0ZcdThCQTRcdTUxRkFcdTY2MkZcdTUyMkJcdTc2ODRcdTUzRjdcdTc2ODRcdThGREJcdTdBMEJcdTZDMzhcdThGRENcdTRFMERcdTc4QjBcdTMwMDJcclxuICogQHBhcmFtIGxpc3QgXHU2M0E3XHU1MjM2XHU1M0YwXHU3RUQ5XHU3Njg0XHU4RkRCXHU3QTBCXHU1MjE3XHU4ODY4XHUzMDAyXHJcbiAqIEBwYXJhbSBib3RVaW4gXHU2NzNBXHU1NjY4XHU0RUJBIFFRIFx1NTNGN1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTkwMDlcdTRFMkRcdTc2ODRcdThGREJcdTdBMEJcdTRFMEVcdThCRjRcdTY2MEVcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBwaWNrQm90UHJvY2VzcyhsaXN0OiByZWFkb25seSBTbm93THVtYVByb2Nlc3NbXSwgYm90VWluOiBzdHJpbmcpOiBCb3RQcm9jZXNzUGljayB7XHJcbiAgY29uc3QgYm90ID0gU3RyaW5nKGJvdFVpbiB8fCAnJykudHJpbSgpXHJcbiAgY29uc3QgYWxsID0gWy4uLmxpc3RdXHJcbiAgY29uc3QgbWluZSA9IGFsbC5maWx0ZXIoKGl0ZW0pID0+IGl0ZW0udWluID09PSBib3QpXHJcbiAgaWYgKG1pbmUubGVuZ3RoID4gMSkgcmV0dXJuIHsgcHJvYzogbnVsbCwgcmVhc29uOiAnXHU2NzA5XHU1OTFBXHU0RTJBXHU4RkRCXHU3QTBCXHU1OEYwXHU3OUYwXHU2NjJGXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHVGRjBDXHU0RTNBXHU1Qjg5XHU1MTY4XHU4RDc3XHU4OUMxXHU0RTBEXHU2M0E1XHU1MTY1JyB9XHJcbiAgY29uc3Qgb25seSA9IG1pbmVbMF1cclxuICBpZiAob25seSkgcmV0dXJuIHsgcHJvYzogb25seSwgcmVhc29uOiAnJyB9XHJcbiAgY29uc3QgdW5rbm93biA9IGFsbC5maWx0ZXIoKGl0ZW0pID0+ICFpdGVtLnVpbilcclxuICBpZiAodW5rbm93bi5sZW5ndGggPiAxKSB7XHJcbiAgICByZXR1cm4ge1xyXG4gICAgICBwcm9jOiBudWxsLFxyXG4gICAgICByZWFzb246XHJcbiAgICAgICAgJ1Nub3dMdW1hIFx1OEJBNFx1NEUwRFx1NTFGQVx1OEZEOVx1NTFFMFx1NEUyQSBRUSBcdThGREJcdTdBMEJcdTc2N0JcdTVGNTVcdTc2ODRcdTY2MkZcdTU0RUFcdTRFMkFcdTUzRjdcdUZGMENcdTRFM0FcdTVCODlcdTUxNjhcdThENzdcdTg5QzFcdTRFMERcdTYzQTVcdTUxNjVcdTMwMDJcdTUzRUFcdTVGMDBcdTc3NDBcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTkwQTNcdTRFMkEgUVEgXHU1MThEXHU3MEI5XHU0RTAwXHU2QjIxXHUzMDBDXHU2M0E1XHU1MTY1XHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHUzMDBEJyxcclxuICAgIH1cclxuICB9XHJcbiAgY29uc3QgbG9uZSA9IHVua25vd25bMF1cclxuICBpZiAobG9uZSkge1xyXG4gICAgcmV0dXJuIHtcclxuICAgICAgcHJvYzogbnVsbCxcclxuICAgICAgcmVhc29uOiBgJHtsb25lLnBpZH0gXHU4RkRCXHU3QTBCXHU3Njg0IFFRIFx1NjcyQVx1NzY3Qlx1NUY1NVx1RkYwQ1x1OEJGN1x1NTE0OFx1NzY3Qlx1NUY1NSAke2JvdH0gXHU3Njg0IFFRIFx1NUJBMlx1NjIzN1x1N0FFRmAsXHJcbiAgICB9XHJcbiAgfVxyXG4gIHJldHVybiB7IHByb2M6IG51bGwsIHJlYXNvbjogYFx1OEJGN1x1NjI1M1x1NUYwMCAke2JvdH0gXHU3Njg0IFFRIFx1NUJBMlx1NjIzN1x1N0FFRmAgfVxyXG59XHJcblxyXG4vKipcclxuICogXHU2MjhBXHUzMDBDXHU4QkZCIFFRIFx1OEZEQlx1N0EwQlx1NTIxN1x1ODg2OFx1NTkzMVx1OEQyNVx1MzAwRFx1NzY4NFx1OTUxOVx1OEJFRlx1N0ZGQlx1NjIxMFx1NEUzQlx1NEVCQVx1ODBGRFx1NjRDRFx1NEY1Q1x1NzY4NFx1OEJERFx1RkYxQVxyXG4gKiBcdTVCQzZcdTc4MDFcdTVCRjlcdTRFMERcdTRFMEFcdUZGMDh1bmF1dGhvcml6ZWRcdUZGMDlcdTY1RjZcdUZGMENcdTVGMTVcdTVCRkNcdTRFM0JcdTRFQkFcdTUzQkJcdTk3NjJcdTY3N0ZcdTcwQjlcdTMwMENcdTkxQ0RcdTdGNkVcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQzZcdTc4MDFcdTMwMERcdUZGMENcdTgwMENcdTRFMERcdTY2MkZcdTUzRUFcdTc1MjlcdTRFMDBcdTUzRTVcdTMwMENcdTVCQzZcdTc4MDFcdTk1MTlcdThCRUZcdTMwMERcdTMwMDJcclxuICogQHBhcmFtIGVycm9yIFx1NjM1NVx1ODNCN1x1NTIzMFx1NzY4NFx1OTUxOVx1OEJFRlx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTdFRDlcdTRFM0JcdTRFQkFcdTc3MEJcdTc2ODRcdThCRjRcdTY2MEVcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBkZXNjcmliZVByb2Nlc3NMaXN0RXJyb3IoZXJyb3I6IHVua25vd24pOiBzdHJpbmcge1xyXG4gIGNvbnN0IG1lc3NhZ2UgPSAoZXJyb3IgYXMgRXJyb3IpLm1lc3NhZ2VcclxuICBpZiAoZXJyb3IgaW5zdGFuY2VvZiBTbm93THVtYVdlYlVpRXJyb3IgJiYgZXJyb3IuY29kZSA9PT0gJ3VuYXV0aG9yaXplZCcpIHtcclxuICAgIHJldHVybiBgJHttZXNzYWdlfVx1RkYxQVx1NjNEMlx1NEVGNlx1NEZERFx1NUI1OFx1NzY4NFx1NUJDNlx1NzgwMVx1NTQ4Q1x1NUY1M1x1NTI0RFx1NTQyRlx1NTJBOFx1NzY4NCBTbm93THVtYSBcdTc2ODRcdTVCQzZcdTc4MDFcdTRFMERcdTRFMDBcdTgxRjRcdUZGMENcdThCRjdcdTcwQjlcdTUxRkJcdTMwMENcdTkxQ0RcdTdGNkVcdTVCQzZcdTc4MDFcdTMwMERgXHJcbiAgfVxyXG4gIHJldHVybiBtZXNzYWdlXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTUyMUJcdTVFRkEgU25vd0x1bWEgXHU3QkExXHU3NDA2XHU1NjY4XHUzMDAyXHJcbiAqIEBwYXJhbSBvcHRpb25zIFx1ODlDMSBTbm93THVtYU1hbmFnZXJPcHRpb25zXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1N0JBMVx1NzQwNlx1NTY2OFx1NUI5RVx1NEY4Qlx1RkYwOFx1OEZEQlx1N0EwQlx1NTNFNVx1NjdDNFx1NTQ4Q1x1NjNBN1x1NTIzNlx1NTNGMCB0b2tlbiBcdTkwRkRcdTVDMDFcdTg4QzVcdTU3MjhcdTk1RURcdTUzMDVcdTkxQ0NcdUZGMDlcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBjcmVhdGVTbm93THVtYU1hbmFnZXIob3B0aW9uczogU25vd0x1bWFNYW5hZ2VyT3B0aW9ucyk6IFNub3dMdW1hTWFuYWdlciB7XHJcbiAgY29uc3QgeyBkaXIsIHBvcnQsIGJvdFFRLCBlbmRwb2ludCwgbG9nIH0gPSBvcHRpb25zXHJcbiAgY29uc3Qgd2VidWk6IFNub3dMdW1hV2ViVWkgPSBjcmVhdGVTbm93THVtYVdlYlVpKHsgcG9ydCwgcGFzc3dvcmQ6IG9wdGlvbnMucGFzc3dvcmQgfSlcclxuICAvKiogXHU2M0QyXHU0RUY2XHU4MUVBXHU1REYxXHU1NDJGXHU1MkE4XHU3Njg0XHU4RkRCXHU3QTBCXHVGRjFCbnVsbCA9IFx1NEUwRFx1NjYyRlx1NjIxMVx1NEVFQ1x1NTQyRlx1NTJBOFx1NzY4NFx1RkYwQ1x1NjIxNlx1ODAwNVx1NURGMlx1N0VDRlx1OTAwMFx1NTFGQVx1NEU4Nlx1MzAwMiAqL1xyXG4gIGxldCBjaGlsZDogQ2hpbGRQcm9jZXNzIHwgbnVsbCA9IG51bGxcclxuICAvKiogXHU2QjYzXHU1NzI4XHU1NDJGXHU1MkE4XHU0RTJEXHU3Njg0XHU5MEEzXHU0RTAwXHU2QjIxXHU4QzAzXHU3NTI4XHVGRjA4XHU4RkRFXHU3MEI5XHU2MzA5XHU5NEFFXHU2NUY2XHU1OTBEXHU3NTI4XHU1QjgzXHVGRjBDXHU0RTBEXHU5MUNEXHU1OTBEIHNwYXduXHVGRjA5XHUzMDAyICovXHJcbiAgbGV0IHBlbmRpbmc6IFByb21pc2U8U25vd0x1bWFSZXN1bHQ+IHwgbnVsbCA9IG51bGxcclxuICAvKiogXHU2NzAwXHU4RkQxXHU0RTAwXHU2QjIxXHU2M0E1XHU1MTY1XHU3Njg0XHU3RUQzXHU4QkJBXHUzMDAyICovXHJcbiAgbGV0IGxhc3RBdHRhY2g6IEF0dGFjaFJlc3VsdCA9IHsgYXQ6IDAsIG9rOiBmYWxzZSwgbWVzc2FnZTogJycgfVxyXG4gIC8qKiBcdThCQTRcdTRFMERcdTUxRkFcdTUzRjdcdTMwMDFcdTk3NjBcdTRFOEJcdTU0MEVcdTY4MzhcdTVCRjlcdTYyNERcdTYzQTVcdTUxNjVcdTc2ODRcdThGREJcdTdBMEJcdUZGMDhcdTVGNTNcdTUyNERcdTYzQTVcdTUxNjVcdTZENDFcdTdBMEJcdTRFMERcdTRGMUFcdTRFQTdcdTc1MUZcdUZGMENcdTc1NTlcdTdFRDkgT25lQm90IFx1OEZERVx1NjNBNVx1NUM0Mlx1NjNBNVx1NEUwQVx1NTQwRVx1NzY4NFx1NjgzOFx1NUJGOVx1RkYwOVx1MzAwMiAqL1xyXG4gIGxldCBwZW5kaW5nVmVyaWZ5OiBudW1iZXIgfCBudWxsID0gbnVsbFxyXG4gIC8qKiBcdTY3MkNcdTZCMjFcdTc1MzFcdTYyMTFcdTRFRUNcdTYzQTVcdTUxNjVcdTc2ODRcdTkwQTNcdTRFMkFcdThGREJcdTdBMEJcdTUzRjdcdUZGMDhcdTUyMDdcdTYzNjJcdTUyQTlcdTc0MDZcdTUzRjdcdTMwMDFcdTY0QTRcdTk1MDBcdTYzQTVcdTUxNjVcdTY1RjZcdTc1MjhcdUZGMDlcdTMwMDIgKi9cclxuICBsZXQgbGFzdEluamVjdGVkUGlkOiBudW1iZXIgfCBudWxsID0gbnVsbFxyXG4gIC8qKiBcdTdGMTNcdTVCNThcdTkxQ0NcdTc2ODRcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTY2MzVcdTc5RjBcdUZGMDgvc3RhdHVzIFx1NjYyRlx1NTQwQ1x1NkI2NVx1NjJGQ1x1NzY4NFx1RkYwQ1x1NTNFQVx1ODBGRFx1OEJGQlx1N0YxM1x1NUI1OFx1RkYwOVx1MzAwMiAqL1xyXG4gIGxldCBib3ROaWNrbmFtZSA9ICcnXHJcbiAgLyoqIFx1OEZEOVx1NEUyQVx1NjYzNVx1NzlGMFx1NUJGOVx1NUU5NFx1NzY4NFx1NjYyRlx1NTRFQVx1NEUyQVx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1RkYxQlx1NjM2Mlx1NEU4Nlx1NTNGN1x1NUMzMVx1NEY1Q1x1NUU5Rlx1NjVFN1x1NjYzNVx1NzlGMFx1MzAwMiAqL1xyXG4gIGxldCBib3ROaWNrbmFtZUZvciA9ICcnXHJcbiAgLyoqIFx1NEUwQVx1NEUwMFx1NkIyMVx1NjgzOFx1NUJGOVx1OEZEQlx1N0EwQlx1NTIxN1x1ODg2OFx1NzY4NFx1NjVGNlx1OTVGNFx1RkYwOFx1NUJGOVx1OEQyNlx1ODI4Mlx1NkQ0MVx1NzUyOFx1RkYwOVx1MzAwMiAqL1xyXG4gIGxldCBsYXN0UmVjb25jaWxlQXQgPSAwXHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NEVDRVx1OEZEQlx1N0EwQlx1NTIxN1x1ODg2OFx1OTFDQ1x1OEJBNFx1NEUwMFx1OTA0RFx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1NzY4NFx1NjYzNVx1NzlGMFx1RkYwQ1x1NTE5OVx1OEZEQlx1N0YxM1x1NUI1OFx1MzAwMlxyXG4gICAqIEBwYXJhbSBsaXN0IFNub3dMdW1hIFx1NzcwQlx1NTIzMFx1NzY4NCBRUSBcdThGREJcdTdBMEJcdTUyMTdcdTg4NjhcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiByZW1lbWJlckJvdE5pY2tuYW1lKGxpc3Q6IFNub3dMdW1hUHJvY2Vzc1tdKTogdm9pZCB7XHJcbiAgICBjb25zdCBib3QgPSBib3RRUSgpXHJcbiAgICBpZiAoYm90Tmlja25hbWVGb3IgIT09IGJvdCkge1xyXG4gICAgICBib3ROaWNrbmFtZSA9ICcnXHJcbiAgICAgIGJvdE5pY2tuYW1lRm9yID0gYm90XHJcbiAgICB9XHJcbiAgICBjb25zdCBmb3VuZCA9IGxpc3QuZmluZCgoaXRlbSkgPT4gaXRlbS51aW4gPT09IGJvdCAmJiBpdGVtLm5pY2tuYW1lKVxyXG4gICAgaWYgKGZvdW5kKSBib3ROaWNrbmFtZSA9IGZvdW5kLm5pY2tuYW1lXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTYzRDJcdTRFRjZcdTU0MkZcdTUyQThcdTc2ODRcdTkwQTNcdTRFMkFcdThGREJcdTdBMEJcdThGRDhcdTZEM0JcdTc3NDBcdTU0MTdcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdThGREJcdTdBMEJcdTVCNThcdTU3MjhcdTRFMTRcdTZDQTFcdTkwMDBcdTUxRkFcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBhbGl2ZSgpOiBib29sZWFuIHtcclxuICAgIHJldHVybiBCb29sZWFuKGNoaWxkICYmIGNoaWxkLmV4aXRDb2RlID09PSBudWxsICYmICFjaGlsZC5raWxsZWQpXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTdGNTFcdTUxNzNcdTdBRUZcdTUzRTMvXHU2M0E1XHU1M0UzXHU2NzA5XHU2Q0ExXHU2NzA5XHU1NENEXHU1RTk0XHVGRjA4XHU4MEZEXHU1NENEXHU1RTk0ID0gXHU1REYyXHU3RUNGXHU2NzA5XHU1QjlFXHU0RjhCXHU1NzI4XHU4REQxXHVGRjBDXHU1MjJCXHU4RDc3XHU3QjJDXHU0RThDXHU0RTJBXHVGRjA5XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NjJGXHU1NDI2XHU1REYyXHU1NzI4XHU4RkQwXHU4ODRDXHUzMDAyXHJcbiAgICovXHJcbiAgYXN5bmMgZnVuY3Rpb24gcHJvYmVMaXN0ZW5pbmcoKTogUHJvbWlzZTxib29sZWFuPiB7XHJcbiAgICBpZiAoYXdhaXQgZ2F0ZXdheUhlYWx0aHkoZW5kcG9pbnQoKSkpIHJldHVybiB0cnVlXHJcbiAgICBjb25zdCB0YXJnZXQgPSBlbmRwb2ludEhvc3RQb3J0KGVuZHBvaW50KCkuaHR0cFVybCkgPz8gZW5kcG9pbnRIb3N0UG9ydChlbmRwb2ludCgpLndzVXJsKVxyXG4gICAgcmV0dXJuIHRhcmdldCA/IHBvcnRPcGVuKHRhcmdldCkgOiBmYWxzZVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU2MjdFXHU1MUZBXHU1MzYwXHU3NzQwXHU2M0E3XHU1MjM2XHU1M0YwXHU3QUVGXHU1M0UzXHUzMDAxXHU0RTE0XHU3ODZFXHU1QjlFXHU2NjJGXHU5MTREXHU3RjZFXHU3NkVFXHU1RjU1XHU5MUNDXHU5MEEzXHU0RUZEIFNub3dMdW1hIFx1NzY4NFx1OEZEQlx1N0EwQlx1RkYwOFx1OTFDRFx1N0Y2RVx1NUJDNlx1NzgwMVx1NjVGNlx1ODk4MVx1NTE0OFx1NTA1Q1x1NjM4OVx1NUI4M1x1RkYwOVx1MzAwMlxyXG4gICAqIFx1NTNFQVx1OEJBNFx1OERFRlx1NUY4NFx1NTcyOCBTbm93THVtYSBcdTc2RUVcdTVGNTVcdTRFMEJcdTc2ODRcdThGREJcdTdBMEJcdUZGMUFcdTUyMkJcdTc2ODRcdTdBMEJcdTVFOEZcdTUzNjBcdTc3NDBcdThGRDlcdTRFMkFcdTdBRUZcdTUzRTNcdTVDMzFcdTRFMERcdTUyQThcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdThGREJcdTdBMEJcdTUzRjdcdUZGMUJcdTYyN0VcdTRFMERcdTUyMzBcdTdFRDkgMFx1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIGZpbmRSdW5uaW5nUGlkKCk6IFByb21pc2U8bnVtYmVyPiB7XHJcbiAgICBjb25zdCBpbnN0ID0gZGV0ZWN0SW5zdGFsbChkaXIoKSlcclxuICAgIGlmICghaW5zdC5pbnN0YWxsZWQpIHJldHVybiAwXHJcbiAgICBjb25zdCBvdXQgPSBhd2FpdCBuZXcgUHJvbWlzZTxzdHJpbmc+KChyZXNvbHZlKSA9PiB7XHJcbiAgICAgIGV4ZWNGaWxlKCduZXRzdGF0JywgWyctYW5vJywgJy1wJywgJ1RDUCddLCB7IHdpbmRvd3NIaWRlOiB0cnVlIH0sIChlcnJvciwgc3Rkb3V0KSA9PlxyXG4gICAgICAgIHJlc29sdmUoU3RyaW5nKHN0ZG91dCB8fCAnJykpLFxyXG4gICAgICApXHJcbiAgICB9KVxyXG4gICAgY29uc3QgbGluZSA9IG91dFxyXG4gICAgICAuc3BsaXQoL1xccj9cXG4vKVxyXG4gICAgICAuZmluZCgoaXRlbSkgPT4gbmV3IFJlZ0V4cChgMTI3XFxcXC4wXFxcXC4wXFxcXC4xOiR7cG9ydCgpfVxcXFxzK1xcXFxTK1xcXFxzK0xJU1RFTklOR2ApLnRlc3QoaXRlbSkpXHJcbiAgICBjb25zdCBwaWQgPSBOdW1iZXIobGluZSA/IGxpbmUudHJpbSgpLnNwbGl0KC9cXHMrLykucG9wKCkgOiAwKVxyXG4gICAgaWYgKCFwaWQpIHJldHVybiAwXHJcbiAgICBjb25zdCBleGVQYXRoID0gYXdhaXQgbmV3IFByb21pc2U8c3RyaW5nPigocmVzb2x2ZSkgPT4ge1xyXG4gICAgICBleGVjRmlsZShcclxuICAgICAgICAncG93ZXJzaGVsbC5leGUnLFxyXG4gICAgICAgIFsnLU5vUHJvZmlsZScsICctTm9uSW50ZXJhY3RpdmUnLCAnLUNvbW1hbmQnLCBgKEdldC1Qcm9jZXNzIC1JZCAke3BpZH0pLlBhdGhgXSxcclxuICAgICAgICB7IHdpbmRvd3NIaWRlOiB0cnVlIH0sXHJcbiAgICAgICAgKGVycm9yLCBzdGRvdXQpID0+IHJlc29sdmUoU3RyaW5nKHN0ZG91dCB8fCAnJykudHJpbSgpKSxcclxuICAgICAgKVxyXG4gICAgfSlcclxuICAgIHJldHVybiBleGVQYXRoLnRvTG93ZXJDYXNlKCkuc3RhcnRzV2l0aChpbnN0LmRpci50b0xvd2VyQ2FzZSgpKSA/IHBpZCA6IDBcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1ODFFQVx1NjEwOFx1MzAwQ1x1NjNEMlx1NEVGNlx1OTE0RFx1N0Y2RVx1OTFDQ1x1NkNBMVx1NjcwOVx1NjNBN1x1NTIzNlx1NTNGMFx1NUJDNlx1NzgwMVx1MzAwMVx1NEY0NiBTbm93THVtYSBcdThGRDhcdTc1NTlcdTc3NDBcdTY1RTdcdTUxRURcdTYzNkVcdTMwMERcdTMwMDJcclxuICAgKiBcdTUxNzhcdTU3OEJcdTU3M0FcdTY2NkZcdUZGMUFcdTYzRDJcdTRFRjZcdTY1NzBcdTYzNkVcdTc2RUVcdTVGNTVcdTg4QUJcdTZFMDVcdTdBN0EgLyBcdTkxQ0RcdTg4QzVcdUZGMENcdTRGNDYgU25vd0x1bWEgXHU2Q0ExXHU5MUNEXHU4OEM1XHVGRjBDXHU1QjgzXHU3Njg0IGNvbmZpZy93ZWJ1aS5qc29uIFx1OEZEOFx1NTcyOFx1MzAwMlxyXG4gICAqIFx1NjVFN1x1NUJDNlx1NzgwMVx1NkNBMVx1NTczMFx1NjVCOVx1NjI3RVx1NTZERVx1Njc2NVx1RkYwQ1x1NTNFQVx1ODBGRFx1NTA1Q1x1NjM4OVx1NkI2M1x1NTcyOFx1OEZEMFx1ODg0Q1x1NzY4NFx1NUI5RVx1NEY4Qlx1MzAwMVx1NTIyMFx1NjM4OVx1NTFFRFx1NjM2RVx1RkYwQ1x1NTE4RFx1NzUxRlx1NjIxMFx1NEUwMFx1NEUyQVx1NjVCMFx1NUJDNlx1NzgwMVx1NUI1OFx1OEZEQlx1OTE0RFx1N0Y2RVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjYyRlx1NTQyNlx1NTA1QVx1NEU4Nlx1ODFFQVx1NjEwOFx1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIGhlYWxNaXNzaW5nUGFzc3dvcmQoKTogUHJvbWlzZTxib29sZWFuPiB7XHJcbiAgICBpZiAob3B0aW9ucy5wYXNzd29yZCgpKSByZXR1cm4gZmFsc2VcclxuICAgIGNvbnN0IGluc3QgPSBkZXRlY3RJbnN0YWxsKGRpcigpKVxyXG4gICAgaWYgKCFpbnN0Lmluc3RhbGxlZCkgcmV0dXJuIGZhbHNlXHJcbiAgICBjb25zdCBjcmVkZW50aWFsRmlsZSA9IGpvaW4oaW5zdC5kaXIsICdjb25maWcnLCAnd2VidWkuanNvbicpXHJcbiAgICBpZiAoIWV4aXN0c1N5bmMoY3JlZGVudGlhbEZpbGUpKSByZXR1cm4gZmFsc2VcclxuICAgIC8vIFx1NTFFRFx1NjM2RVx1NTNFQVx1NTcyOFx1NTQyRlx1NTJBOFx1NjVGNlx1OEJGQlx1NTNENlx1RkYxQVx1NEUwRFx1OTFDRFx1NTQyRlx1NUMzMVx1NjM2Mlx1NEUwRFx1NjM4OVx1NUJDNlx1NzgwMVx1RkYwQ1x1NjI0MFx1NEVFNVx1NTE0OFx1NjI4QVx1NkI2M1x1NTcyOFx1OEZEMFx1ODg0Q1x1NzY4NFx1NUI5RVx1NEY4Qlx1NTA1Q1x1NjM4OVxyXG4gICAgaWYgKGNoaWxkKSB7XHJcbiAgICAgIHRyeSB7XHJcbiAgICAgICAgY2hpbGQua2lsbCgpXHJcbiAgICAgIH0gY2F0Y2gge1xyXG4gICAgICAgIC8vIFx1NURGMlx1N0VDRlx1OTAwMFx1NEU4NlxyXG4gICAgICB9XHJcbiAgICB9IGVsc2UgaWYgKGF3YWl0IHdlYnVpLnJ1bm5pbmcoKSkge1xyXG4gICAgICBjb25zdCBwaWQgPSBhd2FpdCBmaW5kUnVubmluZ1BpZCgpXHJcbiAgICAgIGlmICghcGlkKSByZXR1cm4gZmFsc2UgLy8gXHU3QUVGXHU1M0UzXHU4OEFCXHU1MjJCXHU3Njg0XHU3QTBCXHU1RThGXHU1MzYwXHU3NzQwXHVGRjBDXHU1MjJCXHU0RTcxXHU1MkE4XHJcbiAgICAgIHRyeSB7XHJcbiAgICAgICAgcHJvY2Vzcy5raWxsKHBpZClcclxuICAgICAgfSBjYXRjaCAoZXJyb3IpIHtcclxuICAgICAgICBsb2cud2FybihgXHU4MUVBXHU2MTA4XHU2M0E3XHU1MjM2XHU1M0YwXHU1QkM2XHU3ODAxXHU1OTMxXHU4RDI1XHVGRjFBXHU1MDVDXHU0RTBEXHU2Mzg5IFNub3dMdW1hXHVGRjA4JHsoZXJyb3IgYXMgRXJyb3IpLm1lc3NhZ2V9XHVGRjA5YClcclxuICAgICAgICByZXR1cm4gZmFsc2VcclxuICAgICAgfVxyXG4gICAgfVxyXG4gICAgZm9yIChsZXQgaSA9IDA7IGkgPCAyMCAmJiAoYXdhaXQgd2VidWkucnVubmluZygpKTsgaSArPSAxKSBhd2FpdCBzbGVlcCg1MDApXHJcbiAgICB0cnkge1xyXG4gICAgICB1bmxpbmtTeW5jKGNyZWRlbnRpYWxGaWxlKVxyXG4gICAgfSBjYXRjaCB7XHJcbiAgICAgIC8vIFx1NTIyMFx1NEUwRFx1NjM4OVx1NUMzMVx1N0VFN1x1N0VFRFx1NzUxRlx1NjIxMFx1NUJDNlx1NzgwMVx1RkYwQ1x1NEUwQlx1NkIyMVx1NTQyRlx1NTJBOFx1NTNFRlx1ODBGRFx1NEVDRFx1NzEzNlx1NzY3Qlx1NUY1NVx1NEUwRFx1NEUwQVxyXG4gICAgfVxyXG4gICAgb3B0aW9ucy5zYXZlUGFzc3dvcmQoZ2VuZXJhdGVQYXNzd29yZCgpLCB0cnVlKVxyXG4gICAgd2VidWkucmVzZXRUb2tlbigpXHJcbiAgICBsb2cuaW5mbygnXHU5MTREXHU3RjZFXHU5MUNDXHU2Q0ExXHU2NzA5XHU2M0E3XHU1MjM2XHU1M0YwXHU1QkM2XHU3ODAxXHVGRjFBXHU1REYyXHU1MjIwXHU5NjY0IFNub3dMdW1hIFx1NjVFN1x1NTFFRFx1NjM2RVx1NUU3Nlx1NzUxRlx1NjIxMFx1NjVCMFx1NUJDNlx1NzgwMVx1RkYwQ1x1OTFDRFx1NTQyRiBTbm93THVtYSBcdTU0MEVcdTc1MUZcdTY1NDgnKVxyXG4gICAgcmV0dXJuIHRydWVcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1OEJCMFx1NEUwMFx1Njc2MVx1NjNBNVx1NTE2NVx1N0VEM1x1OEJCQVx1MzAwMlxyXG4gICAqIEBwYXJhbSBvayBcdTYyMTBcdTUyOUZcdTRFMEVcdTU0MjZcdTMwMDJcclxuICAgKiBAcGFyYW0gbWVzc2FnZSBcdThCRjRcdTY2MEVcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTdFRDNcdThCQkFcdUZGMDhcdTU0MENcdTY1RjZcdTUxOTlcdThGREIgbGFzdEF0dGFjaFx1RkYwOVx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIHJlY29yZChvazogYm9vbGVhbiwgbWVzc2FnZTogc3RyaW5nKTogQXR0YWNoUmVzdWx0IHtcclxuICAgIGxhc3RBdHRhY2ggPSB7IGF0OiBEYXRlLm5vdygpLCBvaywgbWVzc2FnZSB9XHJcbiAgICBpZiAob2spIGxvZy5pbmZvKG1lc3NhZ2UpXHJcbiAgICBlbHNlIGxvZy53YXJuKG1lc3NhZ2UpXHJcbiAgICByZXR1cm4gbGFzdEF0dGFjaFxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU3NzFGXHU2QjYzXHU2MkM5XHU4RDc3XHU4RkRCXHU3QTBCXHVGRjFBXHU2OEMwXHU2RDRCXHU3NkVFXHU1RjU1IFx1MjE5MiBcdTkwN0ZcdTVGMDBcdTVERjJcdTY3MDlcdTVCOUVcdTRGOEIgXHUyMTkyIHNwYXduIFx1MjE5MiBcdTdCNDlcdTYzQTdcdTUyMzZcdTUzRjBcdTU2REVcdThCRERcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTU0MkZcdTUyQThcdTdFRDNcdTY3OUNcdTMwMDJcclxuICAgKi9cclxuICBhc3luYyBmdW5jdGlvbiBsYXVuY2goKTogUHJvbWlzZTxTbm93THVtYVJlc3VsdD4ge1xyXG4gICAgY29uc3QgaW5zdCA9IGRldGVjdEluc3RhbGwoZGlyKCkpXHJcbiAgICBpZiAoIWluc3QuaW5zdGFsbGVkKSB7XHJcbiAgICAgIGxvZy53YXJuKGBcdTRFMERcdTgwRkRcdTU0MkZcdTUyQTggU25vd0x1bWFcdUZGMUEke2luc3QucmVhc29ufWApXHJcbiAgICAgIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogaW5zdC5yZWFzb24gfVxyXG4gICAgfVxyXG4gICAgLy8gXHU2M0QyXHU0RUY2XHU2NTcwXHU2MzZFXHU4OEFCXHU2RTA1XHU4RkM3XHUzMDAxU25vd0x1bWEgXHU4RkQ4XHU3NTU5XHU3NzQwXHU2NUU3XHU1MUVEXHU2MzZFXHVGRjFBXHU1MTQ4XHU3NTI4XHU2NUIwXHU1QkM2XHU3ODAxXHU2NkZGXHU2Mzg5XHVGRjBDXHU1NDI2XHU1MjE5XHU2MkZGXHU3QTdBXHU1QkM2XHU3ODAxXHU3NjdCXHU1RjU1XHU0RTBEXHU0RTBBXHJcbiAgICBhd2FpdCBoZWFsTWlzc2luZ1Bhc3N3b3JkKClcclxuICAgIC8vIFx1NjNBN1x1NTIzNlx1NTNGMFx1NTcyOFx1MzAwMVx1NjIxNlx1ODAwNSBPbmVCb3QgXHU3QUVGXHU1M0UzXHU1NzI4XHVGRjBDXHU5MEZEXHU4QkY0XHU2NjBFXHU1REYyXHU3RUNGXHU2NzA5XHU0RTAwXHU0RTJBXHU1QjlFXHU0RjhCXHVGRjFBXHU3RUREXHU0RTBEXHU1MThEXHU4RDc3XHU3QjJDXHU0RThDXHU0RTJBXHVGRjA4XHU0RjFBXHU2MkEyXHU3QUVGXHU1M0UzXHVGRjA5XHJcbiAgICBpZiAoKGF3YWl0IHdlYnVpLnJ1bm5pbmcoKSkgfHwgKGF3YWl0IHByb2JlTGlzdGVuaW5nKCkpKSB7XHJcbiAgICAgIGxvZy5pbmZvKCdTbm93THVtYSBcdTVERjJcdTdFQ0ZcdTU3MjhcdThGRDBcdTg4NENcdUZGMENcdTRFMERcdTUxOERcdTU0MkZcdTUyQThcdTdCMkNcdTRFOENcdTRFMkFcdTVCOUVcdTRGOEInKVxyXG4gICAgICByZXR1cm4geyBvazogdHJ1ZSwgbWVzc2FnZTogJ1Nub3dMdW1hIFx1NURGMlx1N0VDRlx1NTcyOFx1OEZEMFx1ODg0QycgfVxyXG4gICAgfVxyXG4gICAgLy8gXHU2NUIwXHU4RkRCXHU3QTBCXHU4RDc3XHU2NzY1XHU1NDBFXHU2NUU3XHU3Njg0XHU2M0E1XHU1MTY1XHU5MEZEXHU0RTBEXHU1NzI4XHU0RTg2XHVGRjBDXHU2M0E1XHU1MTY1XHU3RUQzXHU4QkJBXHU0RjVDXHU1RTlGXHVGRjFCXHU1REYyXHU3RUNGXHU1NzI4XHU4REQxXHU3Njg0XHU2MEM1XHU1MUI1XHU0RTBEXHU1MkE4XHJcbiAgICBsYXN0QXR0YWNoID0geyBhdDogMCwgb2s6IGZhbHNlLCBtZXNzYWdlOiAnJyB9XHJcbiAgICBsYXN0SW5qZWN0ZWRQaWQgPSBudWxsXHJcbiAgICBwZW5kaW5nVmVyaWZ5ID0gbnVsbFxyXG4gICAgY29uc3QgZXhlID0gaW5zdC5ub2RlRXhlIHx8IHByb2Nlc3MuZXhlY1BhdGhcclxuICAgIGNvbnN0IGVudjogTm9kZUpTLlByb2Nlc3NFbnYgPSB7IC4uLnByb2Nlc3MuZW52LCBTTk9XTFVNQV9IT09LX0FVVE9MT0FEOiAnMCcsIFNOT1dMVU1BX1VQREFURV9DSEVDSzogJzAnIH1cclxuICAgIGRlbGV0ZSBlbnYuU05PV0xVTUFfSE9PS19BVVRPTE9BRF9BTExcclxuICAgIGRlbGV0ZSBlbnYuRUxFQ1RST05fUlVOX0FTX05PREVcclxuICAgIGRlbGV0ZSBlbnYuTk9ERV9PUFRJT05TXHJcbiAgICBkZWxldGUgZW52LlNOT1dMVU1BX1dFQlVJX0JPT1RTVFJBUF9QQVNTV09SRFxyXG4gICAgLy8gXHU2Q0ExXHU1RTI2XHU4MUVBXHU1REYxXHU3Njg0IG5vZGUuZXhlXHVGRjFBXHU3NTI4XHU1QkJGXHU0RTNCXHU4RkRCXHU3QTBCXHU3Njg0IE5vZGUgXHU4RDc3XHU2NzY1XHVGRjA4RWxlY3Ryb24gXHU1QkJGXHU0RTNCXHU4OTgxXHU5NzYwXHU4RkQ5XHU0RTJBXHU1RjAwXHU1MTczXHU1RjUzXHU2NjZFXHU5MDFBIE5vZGUgXHU4REQxXHVGRjA5XHJcbiAgICBpZiAoIWluc3Qubm9kZUV4ZSkgZW52LkVMRUNUUk9OX1JVTl9BU19OT0RFID0gJzEnXHJcbiAgICAvLyBcdTYzQTdcdTUyMzZcdTUzRjBcdTVCQzZcdTc4MDFcdTUxNjhcdTgxRUFcdTUyQThcdUZGMUFcdThGRDhcdTZDQTFcdTY3MDlcdTUxRURcdTYzNkVcdTY1ODdcdTRFRjZcdUZGMDhcdTdCMkNcdTRFMDBcdTZCMjFcdTU0MkZcdTUyQTggLyBcdTUyMUFcdTkxQ0RcdTdGNkVcdUZGMDlcdTY1RjZcdUZGMENcdTc1MzFcdTYzRDJcdTRFRjZcdTc1MUZcdTYyMTBcdTVGM0FcdTVCQzZcdTc4MDFcdTRFQTRcdTdFRDkgU25vd0x1bWEgXHU1RjUzXHU1MjFEXHU1OUNCXHU1QkM2XHU3ODAxXHJcbiAgICBpZiAoIWV4aXN0c1N5bmMoam9pbihpbnN0LmRpciwgJ2NvbmZpZycsICd3ZWJ1aS5qc29uJykpKSB7XHJcbiAgICAgIGxldCBwdyA9IG9wdGlvbnMucGFzc3dvcmQoKVxyXG4gICAgICBpZiAoIXB3KSB7XHJcbiAgICAgICAgcHcgPSBnZW5lcmF0ZVBhc3N3b3JkKClcclxuICAgICAgICBvcHRpb25zLnNhdmVQYXNzd29yZChwdywgdHJ1ZSlcclxuICAgICAgICBsb2cuaW5mbygnXHU1REYyXHU0RTNBIFNub3dMdW1hIFx1NjNBN1x1NTIzNlx1NTNGMFx1ODFFQVx1NTJBOFx1NzUxRlx1NjIxMFx1NUJDNlx1NzgwMScpXHJcbiAgICAgIH1cclxuICAgICAgZW52LlNOT1dMVU1BX1dFQlVJX0JPT1RTVFJBUF9QQVNTV09SRCA9IHB3XHJcbiAgICB9XHJcbiAgICBsZXQgcHJvYzogQ2hpbGRQcm9jZXNzXHJcbiAgICB0cnkge1xyXG4gICAgICBwcm9jID0gc3Bhd24oZXhlLCBbJy4vaW5kZXgubWpzJ10sIHtcclxuICAgICAgICBjd2Q6IGluc3QuZGlyLFxyXG4gICAgICAgIGVudixcclxuICAgICAgICB3aW5kb3dzSGlkZTogdHJ1ZSxcclxuICAgICAgICBkZXRhY2hlZDogZmFsc2UsXHJcbiAgICAgICAgc3RkaW86IFsnaWdub3JlJywgJ3BpcGUnLCAncGlwZSddLFxyXG4gICAgICB9KVxyXG4gICAgfSBjYXRjaCAoZXJyb3IpIHtcclxuICAgICAgcmV0dXJuIHsgb2s6IGZhbHNlLCBtZXNzYWdlOiBgXHU1NDJGXHU1MkE4XHU1OTMxXHU4RDI1XHVGRjFBJHsoZXJyb3IgYXMgRXJyb3IpLm1lc3NhZ2V9YCB9XHJcbiAgICB9XHJcbiAgICBjaGlsZCA9IHByb2NcclxuICAgIC8vIFx1NjM2Mlx1OEZEQlx1N0EwQlx1NEU4Nlx1RkYwQ1x1NjVFNyB0b2tlbiBcdTRFMDBcdTVGOEJcdTRGNUNcdTVFOUZcclxuICAgIHdlYnVpLnJlc2V0VG9rZW4oKVxyXG4gICAgLyoqXHJcbiAgICAgKiBcdThGNkNcdTUzRDFcdTVCNTBcdThGREJcdTdBMEJcdThGOTNcdTUxRkFcdUZGMUFcdTUzRUFcdTc1NTlcdTYzOTJcdTk2OUNcdTk3MDBcdTg5ODFcdTc2ODRcdTU0NEFcdThCNjZcdTRFMEVcdTUxNzNcdTk1MkVcdTcyQjZcdTYwMDFcdUZGMUJcdTUxRURcdTYzNkVcdTMwMDFcdTgwNEFcdTU5MjlcdTY2MEVcdTdFQzZcdTU0OENcdTRGOEJcdTg4NENcdTdFREZcdThCQTFcdTRFMERcdThGREJcdTY1RTVcdTVGRDdcdTMwMDJcclxuICAgICAqIEBwYXJhbSBjaHVuayBcdTRFMDBcdTZCQjVcdThGOTNcdTUxRkFcdTMwMDJcclxuICAgICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAgICovXHJcbiAgICBjb25zdCByZWxheSA9IChjaHVuazogQnVmZmVyKTogdm9pZCA9PiB7XHJcbiAgICAgIGZvciAoY29uc3QgbGluZSBvZiBjaHVuay50b1N0cmluZygndXRmOCcpLnNwbGl0KC9cXHI/XFxuLykpIHtcclxuICAgICAgICBjb25zdCB0ZXh0ID0gbGluZS50cmltKClcclxuICAgICAgICBpZiAoIXRleHQpIGNvbnRpbnVlXHJcbiAgICAgICAgaWYgKC9cdTVCQzZcdTc4MDF8cGFzc3dvcmR8Y3JlZGVudGlhbHxcdTUxRURcdTYzNkV8dG9rZW4vaS50ZXN0KHRleHQpKSBjb250aW51ZVxyXG4gICAgICAgIGlmICh0ZXh0LmluY2x1ZGVzKCdbRXZlbnRdJykgfHwgdGV4dC5pbmNsdWRlcygnW0JyaWRnZS5BY3Rpb25dJykpIGNvbnRpbnVlXHJcbiAgICAgICAgLy8gXHU3NjdEXHU1NDBEXHU1MzU1XHVGRjFBXHU1NDRBXHU4QjY2L1x1OTUxOVx1OEJFRlx1MzAwMVx1NjNBNVx1NTE2NVx1NkQ0MVx1N0EwQlx1MzAwMU9uZUJvdCBcdTcyQjZcdTYwMDFcdTRFMEVcdTU0MkZcdTUyQThcdTY4MDdcdThCQjBcdUZGMUJcdTgwNTRcdTdDRkJcdTRFQkFcdTdGMTNcdTVCNThcdTdCNDlcdTRGOEJcdTg4NENcdTdFREZcdThCQTFcdTc2RjRcdTYzQTVcdTRFMjJcdTYzODlcdTMwMDJcclxuICAgICAgICBpZiAodGV4dC5pbmNsdWRlcygncmtleXMgbG9hZGVkJykpIGNvbnRpbnVlXHJcbiAgICAgICAgY29uc3QgaW1wb3J0YW50ID0gUkVMQVlfS0VFUC50ZXN0KHRleHQpIHx8IFJFTEFZX1dBUk1VUF9GQUlMRUQudGVzdCh0ZXh0KVxyXG4gICAgICAgIGlmICghaW1wb3J0YW50KSBjb250aW51ZVxyXG4gICAgICAgIGNvbnN0IGN1dCA9IHRleHQuc2xpY2UoMCwgNDAwKVxyXG4gICAgICAgIC8vIFx1NjI4QSBTbm93THVtYSBcdTgxRUFcdTVFMjZcdTc2ODRcdTdFQTdcdTUyMkJcdTVFMjZcdThGQzdcdTY3NjVcdUZGMENcdTk3NjJcdTY3N0ZcdTYzMDlcdTdFQTdcdTUyMkJcdThGQzdcdTZFRTRcdTY1RjZcdTU0NEFcdThCNjZcdTRFMERcdTRGMUFcdTg4QUIgZGVidWcgXHU2REY5XHU2Q0ExXHUzMDAyXHJcbiAgICAgICAgaWYgKC9cXGIoRVJST1J8RkFUQUwpXFxiLy50ZXN0KHRleHQpKSBsb2cuZXJyb3IoY3V0KVxyXG4gICAgICAgIGVsc2UgaWYgKC9cXGJXQVJOXFxiLy50ZXN0KHRleHQpKSBsb2cud2FybihjdXQpXHJcbiAgICAgICAgZWxzZSBsb2cuZGVidWcoY3V0KVxyXG4gICAgICB9XHJcbiAgICB9XHJcbiAgICBwcm9jLnN0ZG91dD8ub24oJ2RhdGEnLCByZWxheSlcclxuICAgIHByb2Muc3RkZXJyPy5vbignZGF0YScsIHJlbGF5KVxyXG4gICAgcHJvYy5vbignZXhpdCcsIChjb2RlKSA9PiB7XHJcbiAgICAgIGxvZy53YXJuKGBTbm93THVtYSBcdTkwMDBcdTUxRkFcdTRFODZcdUZGMDhjb2RlICR7Y29kZX1cdUZGMDlgKVxyXG4gICAgICBpZiAoY2hpbGQgPT09IHByb2MpIGNoaWxkID0gbnVsbFxyXG4gICAgfSlcclxuICAgIHByb2Mub24oJ2Vycm9yJywgKGVycm9yKSA9PiB7XHJcbiAgICAgIGxvZy53YXJuKCdcdTU0MkZcdTUyQTggU25vd0x1bWEgXHU1MUZBXHU5NTE5XHVGRjFBJywgZXJyb3IubWVzc2FnZSlcclxuICAgICAgaWYgKGNoaWxkID09PSBwcm9jKSBjaGlsZCA9IG51bGxcclxuICAgIH0pXHJcbiAgICBsb2cuaW5mbyhgXHU1REYyXHU1NzI4XHU1NDBFXHU1M0YwXHU1NDJGXHU1MkE4IFNub3dMdW1hXHVGRjA4cGlkICR7cHJvYy5waWQgPz8gJz8nfVx1RkYwOWApXHJcblxyXG4gICAgZm9yIChsZXQgd2FpdGVkID0gMDsgd2FpdGVkIDwgU1RBUlRfVElNRU9VVDsgd2FpdGVkICs9IFNUQVJUX0lOVEVSVkFMKSB7XHJcbiAgICAgIGF3YWl0IHNsZWVwKFNUQVJUX0lOVEVSVkFMKVxyXG4gICAgICBpZiAoYXdhaXQgd2VidWkucnVubmluZygpKSB7XHJcbiAgICAgICAgbG9nLmluZm8oYFNub3dMdW1hIFx1NjNBN1x1NTIzNlx1NTNGMFx1NURGMlx1NTQyRlx1NTJBOFx1RkYwOCR7d2VidWkuYmFzZSgpfVx1RkYwOWApXHJcbiAgICAgICAgLy8gXHU1MjFBXHU1NDJGXHU1MkE4XHU2NUY2XHU1QkM2XHU3ODAxXHU2NjJGXHU2M0QyXHU0RUY2XHU4MUVBXHU1REYxXHU0RUE0XHU4RkM3XHU1M0JCXHU3Njg0XHVGRjBDXHU3NjdCXHU1RjU1XHU0RTAwXHU2QjIxXHU1RkM1XHU2MjEwXHVGRjFCXHU0RTRCXHU1NDBFXHU5NzYyXHU2NzdGXHU1QzMxXHU4MEZEXHU2NjNFXHU3OTNBXHU1MUM2XHU3ODZFXHU3MkI2XHU2MDAxXHJcbiAgICAgICAgdm9pZCB3ZWJ1aS5sb2dpbigpLmNhdGNoKCgpID0+IHt9KVxyXG4gICAgICAgIHJldHVybiB7IG9rOiB0cnVlLCBtZXNzYWdlOiAnXHU1REYyXHU1NDJGXHU1MkE4JyB9XHJcbiAgICAgIH1cclxuICAgICAgaWYgKCFhbGl2ZSgpKSByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6ICdTbm93THVtYSBcdTU0MkZcdTUyQThcdTU0MEVcdTlBNkNcdTRFMEFcdTkwMDBcdTUxRkFcdTRFODZcdUZGMDhcdTc3MEJcdTY1RTVcdTVGRDdcdTkxQ0NcdTc2ODQgc25vd2x1bWEgXHU2QkI1XHVGRjA5JyB9XHJcbiAgICB9XHJcbiAgICByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6ICdcdTdCNDlcdTRFODYgMjAgXHU3OUQyXHU2M0E3XHU1MjM2XHU1M0YwXHU4RkQ4XHU2Q0ExXHU4RDc3XHU2NzY1XHVGRjA4XHU3NzBCXHU2NUU1XHU1RkQ3XHU5MUNDXHU3Njg0IHNub3dsdW1hIFx1NkJCNVx1RkYwOScgfVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU1NDJGXHU1MkE4XHU0RTAwXHU2QjIxXHVGRjA4XHU4RkRFXHU3MEI5XHU1OTBEXHU3NTI4XHU1NDBDXHU0RTAwXHU0RTJBIFByb21pc2VcdUZGMDlcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTU0MkZcdTUyQThcdTdFRDNcdTY3OUNcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBzdGFydE9uY2UoKTogUHJvbWlzZTxTbm93THVtYVJlc3VsdD4ge1xyXG4gICAgaWYgKCFwZW5kaW5nKSB7XHJcbiAgICAgIHBlbmRpbmcgPSBsYXVuY2goKS5maW5hbGx5KCgpID0+IHtcclxuICAgICAgICBwZW5kaW5nID0gbnVsbFxyXG4gICAgICB9KVxyXG4gICAgfVxyXG4gICAgcmV0dXJuIHBlbmRpbmdcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1OEZEOVx1NEUyQVx1OEZEQlx1N0EwQlx1OEZEOFx1NTcyOFx1NEUwRFx1NTcyOFx1RkYwOFx1NTIyNFx1NjVBRCBRUSBcdTY2MkZcdTU0MjZcdTg4QUJcdTUxNzNcdTYzODlcdUZGMUJcdTRFMERcdTRGOURcdThENTYgU25vd0x1bWEgXHU2M0E3XHU1MjM2XHU1M0YwXHU3NjdCXHU1RjU1XHVGRjA5XHUzMDAyXHJcbiAgICogQHBhcmFtIHBpZCBcdThGREJcdTdBMEJcdTUzRjdcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdThGREJcdTdBMEJcdTVCNThcdTU3MjhcdUZGMDhcdTU0MkJcdTY1RTBcdTY3NDNcdTk2NTBcdTY3RTVcdThCRTJcdUZGMENcdTkwQTNcdTRFNUZcdThCRjRcdTY2MEVcdTVCODNcdThGRDhcdTZEM0JcdTc3NDBcdUZGMDlcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBwaWRBbGl2ZShwaWQ6IG51bWJlcik6IGJvb2xlYW4ge1xyXG4gICAgdHJ5IHtcclxuICAgICAgcHJvY2Vzcy5raWxsKHBpZCwgMClcclxuICAgICAgcmV0dXJuIHRydWVcclxuICAgIH0gY2F0Y2ggKGVycm9yKSB7XHJcbiAgICAgIC8vIEVTUkNIID0gXHU4RkRCXHU3QTBCXHU0RTBEXHU1QjU4XHU1NzI4XHVGRjFCRVBFUk0gPSBcdThGREJcdTdBMEJcdTU3MjhcdTRGNDZcdTZDQTFcdTY3NDNcdTk2NTBcdUZGMENcdTRFQ0RcdTcxMzZcdTdCOTdcdTZEM0JcdTc3NDBcclxuICAgICAgcmV0dXJuIChlcnJvciBhcyBOb2RlSlMuRXJybm9FeGNlcHRpb24pLmNvZGUgPT09ICdFUEVSTSdcclxuICAgIH1cclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NTQwRVx1NTNGMFx1NUJGOVx1OEQyNlx1RkYxQVx1OEJBOVx1MzAwQ1FRIFx1NURGMlx1NjNBNVx1NTE2NVx1MzAwRFx1OERERlx1NEUwQVx1NzcxRlx1NUI5RVx1NzJCNlx1NjAwMVx1RkYwOFx1NTNFQVx1OEJCMFx1NzJCNlx1NjAwMVx1N0ZGQlx1OEY2Q1x1RkYwQ1x1NEUwRFx1NTIzN1x1NjVGNlx1OTVGNFx1N0VCRlx1RkYwOVx1MzAwMlxyXG4gICAqIEBwYXJhbSBydW5uaW5nIFx1NUY1M1x1NTI0RFx1NjNBMlx1NkQ0Qlx1NTIzMFx1NzY4NCBTbm93THVtYSBcdThGRDBcdTg4NENcdTcyQjZcdTYwMDFcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICAgKi9cclxuICBhc3luYyBmdW5jdGlvbiByZWNvbmNpbGVBdHRhY2gocnVubmluZzogYm9vbGVhbik6IFByb21pc2U8dm9pZD4ge1xyXG4gICAgaWYgKCFydW5uaW5nKSB7XHJcbiAgICAgIC8vIFNub3dMdW1hIFx1NkNBMVx1NEU4Nlx1RkYwQ1x1NkNFOFx1NTE2NVx1OTY4Rlx1NUI4M1x1NEUwMFx1OEQ3N1x1NkNBMVx1RkYxQVx1NjVFN1x1N0VEM1x1OEJCQVx1MzAwMVx1OEZEQlx1N0EwQlx1NTNGN1x1MzAwMVx1NUY4NVx1NjgzOFx1NUJGOVx1NEUwMFx1NUY4Qlx1NEY1Q1x1NUU5RlxyXG4gICAgICBpZiAobGFzdEF0dGFjaC5vaykge1xyXG4gICAgICAgIGxhc3RBdHRhY2ggPSB7IGF0OiAwLCBvazogZmFsc2UsIG1lc3NhZ2U6ICcnIH1cclxuICAgICAgICBsb2cuaW5mbygnU25vd0x1bWEgXHU1REYyXHU1MDVDXHU2QjYyXHVGRjBDXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU3Njg0XHU2M0E1XHU1MTY1XHU0RTAwXHU1RTc2XHU1OTMxXHU2NTQ4JylcclxuICAgICAgfVxyXG4gICAgICBsYXN0SW5qZWN0ZWRQaWQgPSBudWxsXHJcbiAgICAgIHBlbmRpbmdWZXJpZnkgPSBudWxsXHJcbiAgICAgIHJldHVyblxyXG4gICAgfVxyXG4gICAgLy8gXHU3QjJDXHU0RTAwXHU5MDUzXHVGRjA4XHU0RTBEXHU5NzAwXHU4OTgxXHU2M0E3XHU1MjM2XHU1M0YwXHU3NjdCXHU1RjU1XHVGRjA5XHVGRjFBXHU2MjExXHU0RUVDXHU2Q0U4XHU1MTY1XHU4RkM3XHU3Njg0XHU5MEEzXHU0RTJBIFFRIFx1OEZEQlx1N0EwQlx1NkNBMVx1NEU4Nlx1RkYwQ1x1NkNFOFx1NTE2NVx1NEUwMFx1NUI5QVx1OERERlx1Nzc0MFx1NkNBMVx1NEU4NlxyXG4gICAgaWYgKGxhc3RJbmplY3RlZFBpZCAhPT0gbnVsbCAmJiAhcGlkQWxpdmUobGFzdEluamVjdGVkUGlkKSkge1xyXG4gICAgICBjb25zdCBwaWQgPSBsYXN0SW5qZWN0ZWRQaWRcclxuICAgICAgbGFzdEF0dGFjaCA9IHsgYXQ6IDAsIG9rOiBmYWxzZSwgbWVzc2FnZTogJycgfVxyXG4gICAgICBsYXN0SW5qZWN0ZWRQaWQgPSBudWxsXHJcbiAgICAgIGlmIChwZW5kaW5nVmVyaWZ5ID09PSBwaWQpIHBlbmRpbmdWZXJpZnkgPSBudWxsXHJcbiAgICAgIGxvZy5pbmZvKGBcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTc2ODQgUVEgXHU4RkRCXHU3QTBCXHVGRjA4cGlkICR7cGlkfVx1RkYwOVx1NURGMlx1OTAwMFx1NTFGQVx1RkYwQ1x1NjNBNVx1NTE2NVx1NzJCNlx1NjAwMVx1NURGMlx1NjZGNFx1NkI2M1x1NEUzQVx1NjcyQVx1NjNBNVx1NTE2NWApXHJcbiAgICAgIHJldHVyblxyXG4gICAgfVxyXG4gICAgLy8gXHU1Rjg1XHU2ODM4XHU1QkY5XHU3Njg0XHU4RkRCXHU3QTBCXHU0RTVGXHU2Q0ExXHU0RTg2XHVGRjFBXHU2Q0ExXHU2NzA5IGhvb2sgXHU1M0VGXHU2ODM4XHU1QkY5XHVGRjBDXHU2MjRCXHU2N0M0XHU0RTAwXHU4RDc3XHU0RjVDXHU1RTlGXHJcbiAgICBpZiAocGVuZGluZ1ZlcmlmeSAhPT0gbnVsbCAmJiAhcGlkQWxpdmUocGVuZGluZ1ZlcmlmeSkpIHBlbmRpbmdWZXJpZnkgPSBudWxsXHJcbiAgICAvLyBcdTdCMkNcdTRFOENcdTkwNTNcdTk3MDBcdTg5ODFcdTc2N0JcdTVGNTVcdUZGMUFcdTZDQTEgdG9rZW4gXHU2NUY2XHU4REYzXHU4RkM3XHU4RkRCXHU3QTBCXHU2ODM4XHU1QkY5XHVGRjBDXHU3RUREXHU0RTBEXHU0RTNBXHU0RTg2XHU1QkY5XHU4RDI2XHU1M0JCXHU2MjUzIC9hcGkvbG9naW5cclxuICAgIGlmICghd2VidWkuaGFzVG9rZW4oKSkgcmV0dXJuXHJcbiAgICBpZiAoRGF0ZS5ub3coKSAtIGxhc3RSZWNvbmNpbGVBdCA8IFJFQ09OQ0lMRV9JTlRFUlZBTCkgcmV0dXJuXHJcbiAgICBsYXN0UmVjb25jaWxlQXQgPSBEYXRlLm5vdygpXHJcbiAgICAvLyBcdTUyMUFcdTYzQTVcdTUxNjVcdTYyMTBcdTUyOUZcdTc2ODRcdTUxRTBcdTc5RDJcdTUxODUgaG9vayBcdThGREVcdTYzQTVcdTUzRUZcdTgwRkRcdThGRDhcdTZDQTFcdTVFRkFcdTU5N0RcdUZGMENcdThGRDlcdTY3MUZcdTk1RjRcdTUzRUFcdTg4NjVcdTRFMERcdTRGNUNcdTVFOUZcclxuICAgIGNvbnN0IGluR3JhY2UgPSBsYXN0QXR0YWNoLm9rICYmIERhdGUubm93KCkgLSBsYXN0QXR0YWNoLmF0IDwgUkVDT05DSUxFX0dSQUNFXHJcbiAgICBsZXQgbGlzdDogU25vd0x1bWFQcm9jZXNzW11cclxuICAgIHRyeSB7XHJcbiAgICAgIGxpc3QgPSBhd2FpdCB3ZWJ1aS5wcm9jZXNzZXMoKVxyXG4gICAgfSBjYXRjaCB7XHJcbiAgICAgIC8vIFx1NjNBN1x1NTIzNlx1NTNGMFx1OEZEOVx1OEY2RVx1NkNBMVx1NTZERVx1OEJERFx1RkYxQVx1NEZERFx1NjMwMVx1NzNCMFx1NzJCNlx1RkYwQ1x1NEUwQlx1NEUwMFx1OEY2RVx1NTE4RFx1NUJGOVxyXG4gICAgICByZXR1cm5cclxuICAgIH1cclxuICAgIHJlbWVtYmVyQm90Tmlja25hbWUobGlzdClcclxuICAgIGNvbnN0IGJvdCA9IGJvdFFRKClcclxuICAgIC8qKlxyXG4gICAgICogXHU4RkQ5XHU0RTJBXHU4RkRCXHU3QTBCXHU2NjJGXHU0RTBEXHU2NjJGXHU2MjExXHU0RUVDXHU2Q0U4XHU1MTY1XHU3Njg0XHVGRjA4XHU2NzJDXHU2QjIxXHU4QkIwXHU1RjU1XHU2MjE2XHU1Rjg1XHU2ODM4XHU1QkY5XHU3Njg0XHVGRjA5XHUzMDAyXHU1MjJCXHU0RUJBXHU2MjRCXHU1MkE4XHU2M0E1XHU1MTY1XHU3Njg0XHU4RkRCXHU3QTBCXHU0RTAwXHU1RjhCXHU0RTBEXHU3OEIwXHUzMDAyXHJcbiAgICAgKiBAcGFyYW0gaXRlbSBcdThGREJcdTdBMEJcdTMwMDJcclxuICAgICAqIEByZXR1cm5zIFx1NjYyRiA9IFx1NTNFRlx1NEVFNVx1NjMwOVx1NUJGOVx1OEQyNlx1N0VEM1x1OEJCQVx1NTkwNFx1NzQwNlx1MzAwMlxyXG4gICAgICovXHJcbiAgICBjb25zdCBvdXJzID0gKGl0ZW06IFNub3dMdW1hUHJvY2Vzcyk6IGJvb2xlYW4gPT4gaXRlbS5waWQgPT09IGxhc3RJbmplY3RlZFBpZCB8fCBpdGVtLnBpZCA9PT0gcGVuZGluZ1ZlcmlmeVxyXG4gICAgLy8gXHU4RUFCXHU0RUZEXHU1REYyXHU3ODZFXHU4QkE0XHU0RTE0XHU0RTBEXHU2NjJGXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHVGRjFBXHU3QUNCXHU1MjNCXHU2NEE0XHU5NTAwXHUzMDAyXHU0RTNCXHU0RUJBXHU3Njg0XHU0RTNCXHU1M0Y3XHU3RUREXHU0RTBEXHU4MEZEXHU3NTU5XHU1NzI4IGhvb2sgXHU0RTBBXHVGRjA4XHU4OUMxXHU2NTg3XHU0RUY2XHU1OTM0XHU3Njg0XHU3ODZDXHU3RUE2XHU2NzVGXHVGRjA5XHJcbiAgICBjb25zdCBpbXBvc3RvciA9IGxpc3QuZmluZChcclxuICAgICAgKGl0ZW0pID0+IG91cnMoaXRlbSkgJiYgaXRlbS5pbmplY3RlZCAmJiBib3QgIT09ICcnICYmIGl0ZW0udWluICE9PSAnJyAmJiBpdGVtLnVpbiAhPT0gYm90LFxyXG4gICAgKVxyXG4gICAgaWYgKGltcG9zdG9yKSB7XHJcbiAgICAgIGNvbnN0IHBpZCA9IGltcG9zdG9yLnBpZFxyXG4gICAgICBsZXQgdW5kb25lID0gZmFsc2VcclxuICAgICAgdHJ5IHtcclxuICAgICAgICB1bmRvbmUgPSAoYXdhaXQgd2VidWkudW5sb2FkKHBpZCkpLm9rXHJcbiAgICAgIH0gY2F0Y2ggKGVycm9yKSB7XHJcbiAgICAgICAgbG9nLndhcm4oYFx1NjRBNFx1OTUwMCBwaWQgJHtwaWR9IFx1NzY4NFx1NkNFOFx1NTE2NVx1NTFGQVx1OTUxOVx1RkYxQSR7KGVycm9yIGFzIEVycm9yKS5tZXNzYWdlfWApXHJcbiAgICAgIH1cclxuICAgICAgaWYgKHVuZG9uZSkge1xyXG4gICAgICAgIGxhc3RBdHRhY2ggPSB7XHJcbiAgICAgICAgICBhdDogRGF0ZS5ub3coKSxcclxuICAgICAgICAgIG9rOiBmYWxzZSxcclxuICAgICAgICAgIG1lc3NhZ2U6IGBwaWQgJHtwaWR9IFx1NzY3Qlx1NUY1NVx1NzY4NFx1NjYyRiAke2ltcG9zdG9yLnVpbn1cdUZGMENcdTRFMERcdTY2MkZcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjcgJHtib3R9XHVGRjBDXHU1REYyXHU2NEE0XHU5NTAwXHU2M0E1XHU1MTY1YCxcclxuICAgICAgICB9XHJcbiAgICAgICAgbGFzdEluamVjdGVkUGlkID0gbnVsbFxyXG4gICAgICAgIHBlbmRpbmdWZXJpZnkgPSBudWxsXHJcbiAgICAgICAgbG9nLndhcm4obGFzdEF0dGFjaC5tZXNzYWdlKVxyXG4gICAgICB9IGVsc2Uge1xyXG4gICAgICAgIC8vIFx1NjRBNFx1NEUwRFx1NjM4OVx1NUMzMVx1NjMwOVx1NjcyQVx1NjNBNVx1NTE2NVx1NTkwNFx1NzQwNlx1RkYwQ1x1NEUwQlx1NEUwMFx1OEY2RVx1NjNBNVx1Nzc0MFx1NjRBNFx1RkYxQVx1NTIyQlx1OEJBOVx1OTUxOVx1OEJFRlx1OEQyNlx1NTNGN1x1NEUwMFx1NzZGNFx1NjMwMlx1NTcyOCBob29rIFx1NEUwQVxyXG4gICAgICAgIGxhc3RBdHRhY2ggPSB7IGF0OiAwLCBvazogZmFsc2UsIG1lc3NhZ2U6ICcnIH1cclxuICAgICAgICBsb2cud2FybihgcGlkICR7cGlkfSBcdTc2N0JcdTVGNTVcdTc2ODRcdTY2MkYgJHtpbXBvc3Rvci51aW59XHVGRjBDXHU0RTBEXHU2NjJGXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3ICR7Ym90fVx1RkYwQ1x1NEY0Nlx1NjRBNFx1OTUwMFx1NkNFOFx1NTE2NVx1NTkzMVx1OEQyNVx1RkYwQ1x1NEUwQlx1NEUwMFx1OEY2RVx1OTFDRFx1OEJENWApXHJcbiAgICAgIH1cclxuICAgICAgcmV0dXJuXHJcbiAgICB9XHJcbiAgICAvLyBcdTUzRUFcdThCQTRcdTMwMENcdThEMjZcdTUzRjdcdTc4NkVcdThCQTRcdTY2MkZcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTMwMERcdTc2ODRcdThGREJcdTdBMEJcdUZGMUJcdThCQTRcdTRFMERcdTUxRkFcdTUzRjdcdTc2ODRcdTdFRERcdTRFMERcdTUzNDdcdTdFQTdcdTYyMTBcdTVERjJcdTYzQTVcdTUxNjVcclxuICAgIGNvbnN0IG1pbmUgPSBsaXN0LmZpbmQoKGl0ZW0pID0+IGl0ZW0uaW5qZWN0ZWQgJiYgaXRlbS5jb25uZWN0ZWQgJiYgYm90ICE9PSAnJyAmJiBpdGVtLnVpbiA9PT0gYm90KVxyXG4gICAgLy8gXHU2MjExXHU0RUVDXHU2Q0U4XHU1MTY1XHU3Njg0XHU4RkRCXHU3QTBCXHU4RkQ4XHU1NzI4XHUzMDAxXHU4RkRFXHU2M0E1XHU0RTVGXHU2QjYzXHU1RTM4XHVGRjBDXHU1M0VBXHU2NjJGIFNub3dMdW1hIFx1OEZEOFx1NkNBMVx1NjJBNVx1NTFGQVx1OEQyNlx1NTNGN1x1RkYxQVx1NEZERFx1NjMwMVx1NUY4NVx1NjgzOFx1NUJGOVx1RkYwQ1x1NjVFMlx1NEUwRFx1NTM0N1x1N0VBN1x1NEU1Rlx1NEUwRFx1NEY1Q1x1NUU5RlxyXG4gICAgY29uc3QgdW5yZXNvbHZlZCA9XHJcbiAgICAgIHBlbmRpbmdWZXJpZnkgIT09IG51bGwgJiZcclxuICAgICAgbGlzdC5zb21lKChpdGVtKSA9PiBpdGVtLnBpZCA9PT0gcGVuZGluZ1ZlcmlmeSAmJiBpdGVtLmluamVjdGVkICYmIGl0ZW0uY29ubmVjdGVkICYmIGl0ZW0udWluID09PSAnJylcclxuICAgIGlmIChtaW5lKSB7XHJcbiAgICAgIGxhc3RJbmplY3RlZFBpZCA9IG1pbmUucGlkXHJcbiAgICAgIGlmICghbGFzdEF0dGFjaC5vaykge1xyXG4gICAgICAgIGxhc3RBdHRhY2ggPSB7IGF0OiBEYXRlLm5vdygpLCBvazogdHJ1ZSwgbWVzc2FnZTogYFx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1RkYwOHBpZCAke21pbmUucGlkfVx1RkYwOVx1NURGMlx1NjNBNVx1NTE2NWAgfVxyXG4gICAgICAgIGxvZy5pbmZvKGBcdTUzRDFcdTczQjBcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTVERjJcdTYzQTVcdTUxNjVcdUZGMDhwaWQgJHttaW5lLnBpZH1cdUZGMDlcdUZGMENcdTYzQTVcdTUxNjVcdTcyQjZcdTYwMDFcdTVERjJcdTY2RjRcdTZCNjNgKVxyXG4gICAgICB9XHJcbiAgICB9IGVsc2UgaWYgKGxhc3RBdHRhY2gub2sgJiYgIWluR3JhY2UgJiYgIXVucmVzb2x2ZWQpIHtcclxuICAgICAgbGFzdEF0dGFjaCA9IHsgYXQ6IDAsIG9rOiBmYWxzZSwgbWVzc2FnZTogJycgfVxyXG4gICAgICAvLyBob29rIFx1OEZEOFx1NTcyOFx1NzY4NFx1NEZERFx1NzU1OVx1OEZEQlx1N0EwQlx1NTNGN1x1RkYwOFx1NjRBNFx1OTUwMFx1NjVGNlx1NzUyOFx1RkYwOVx1RkYwQ2hvb2sgXHU2Q0ExXHU0RTg2XHU3Njg0XHU0RTIyXHU2Mzg5XHVGRjFCXHU2ODM4XHU1QkY5XHU2MjRCXHU2N0M0XHU1M0VBXHU1NzI4IGhvb2sgXHU2Q0ExXHU0RTg2XHU2NUY2XHU0RjVDXHU1RTlGXHJcbiAgICAgIGNvbnN0IGhvb2tlZCA9IGxhc3RJbmplY3RlZFBpZCAhPT0gbnVsbCAmJiBsaXN0LnNvbWUoKGl0ZW0pID0+IGl0ZW0ucGlkID09PSBsYXN0SW5qZWN0ZWRQaWQgJiYgaXRlbS5pbmplY3RlZClcclxuICAgICAgaWYgKCFob29rZWQpIGxhc3RJbmplY3RlZFBpZCA9IG51bGxcclxuICAgICAgaWYgKHBlbmRpbmdWZXJpZnkgIT09IG51bGwgJiYgIWxpc3Quc29tZSgoaXRlbSkgPT4gaXRlbS5waWQgPT09IHBlbmRpbmdWZXJpZnkgJiYgaXRlbS5pbmplY3RlZCkpIHtcclxuICAgICAgICBwZW5kaW5nVmVyaWZ5ID0gbnVsbFxyXG4gICAgICB9XHJcbiAgICAgIGxvZy5pbmZvKCdcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTc2ODRcdTYzQTVcdTUxNjVcdTVERjJcdTU5MzFcdTY1NDhcdUZGMDhcdThGREJcdTdBMEJcdTRFMERcdTU3MjhcdTYyMTYgaG9vayBcdTg4QUJcdTY0QTRcdTk1MDBcdUZGMDlcdUZGMENcdTYzQTVcdTUxNjVcdTcyQjZcdTYwMDFcdTVERjJcdTY2RjRcdTZCNjNcdTRFM0FcdTY3MkFcdTYzQTVcdTUxNjUnKVxyXG4gICAgfVxyXG4gIH1cclxuXHJcbiAgcmV0dXJuIHtcclxuICAgIGFzeW5jIHJ1bm5pbmcoKTogUHJvbWlzZTxib29sZWFuPiB7XHJcbiAgICAgIHJldHVybiBhbGl2ZSgpIHx8IChhd2FpdCB3ZWJ1aS5ydW5uaW5nKCkpIHx8IChhd2FpdCBwcm9iZUxpc3RlbmluZygpKVxyXG4gICAgfSxcclxuICAgIGlzU3RhcnRpbmcoKTogYm9vbGVhbiB7XHJcbiAgICAgIHJldHVybiBwZW5kaW5nICE9PSBudWxsXHJcbiAgICB9LFxyXG4gICAgc3RhcnQ6IHN0YXJ0T25jZSxcclxuICAgIHByb2Nlc3NlcygpOiBQcm9taXNlPFNub3dMdW1hUHJvY2Vzc1tdPiB7XHJcbiAgICAgIHJldHVybiB3ZWJ1aS5wcm9jZXNzZXMoKS50aGVuKChsaXN0KSA9PiB7XHJcbiAgICAgICAgcmVtZW1iZXJCb3ROaWNrbmFtZShsaXN0KVxyXG4gICAgICAgIHJldHVybiBsaXN0XHJcbiAgICAgIH0pXHJcbiAgICB9LFxyXG4gICAgcmVmcmVzaFByb2Nlc3MocGlkOiBudW1iZXIpOiBQcm9taXNlPFNub3dMdW1hUHJvY2VzcyB8IG51bGw+IHtcclxuICAgICAgcmV0dXJuIHdlYnVpLnJlZnJlc2hQcm9jZXNzKHBpZCkudGhlbigocHJvYykgPT4ge1xyXG4gICAgICAgIGlmIChwcm9jKSByZW1lbWJlckJvdE5pY2tuYW1lKFtwcm9jXSlcclxuICAgICAgICByZXR1cm4gcHJvY1xyXG4gICAgICB9KVxyXG4gICAgfSxcclxuICAgIGFzeW5jIGF0dGFjaEJvdChwaWQ/OiBudW1iZXIpOiBQcm9taXNlPEF0dGFjaFJlc3VsdD4ge1xyXG4gICAgICBjb25zdCBib3QgPSBib3RRUSgpXHJcbiAgICAgIGlmICghYm90KSByZXR1cm4gcmVjb3JkKGZhbHNlLCAnXHU4RkQ4XHU2Q0ExXHU1ODZCXHU2NzNBXHU1NjY4XHU0RUJBIFFRIFx1NTNGNycpXHJcbiAgICAgIC8vIFx1OEJGQlx1OEZEQlx1N0EwQlx1NTIxN1x1ODg2OFx1NUZDNVx1OTg3Qlx1OTc2MFx1NjNBN1x1NTIzNlx1NTNGMFx1RkYxQVx1NUI4M1x1NkNBMVx1NTcyOFx1OEREMVx1NjVGNlx1NTE0OFx1N0VEOVx1NTFGQVx1NjYwRVx1Nzg2RVx1NTM5Rlx1NTZFMFx1RkYwQ1x1NTIyQlx1NjI4QSBmZXRjaCBcdTc2ODRcdTVFOTVcdTVDNDJcdTYyQTVcdTk1MTlcdTc2RjRcdTYzQTVcdTc1MjlcdTdFRDlcdTRFM0JcdTRFQkFcclxuICAgICAgaWYgKCEoYXdhaXQgd2VidWkucnVubmluZygpKSkge1xyXG4gICAgICAgIHJldHVybiByZWNvcmQoXHJcbiAgICAgICAgICBmYWxzZSxcclxuICAgICAgICAgIHBlbmRpbmcgPyAnU25vd0x1bWEgXHU2QjYzXHU1NzI4XHU1NDJGXHU1MkE4XHVGRjFBXHU3QjQ5XHU2M0E3XHU1MjM2XHU1M0YwXHU4RDc3XHU2NzY1XHU1MThEXHU2M0E1XHU1MTY1JyA6ICdTbm93THVtYSBcdTY3MkFcdTU0MkZcdTUyQThcdUZGMUFcdTUxNDhcdTU0MkZcdTUyQTggU25vd0x1bWEgXHU1MThEXHU2M0E1XHU1MTY1JyxcclxuICAgICAgICApXHJcbiAgICAgIH1cclxuICAgICAgbGV0IGxpc3Q6IFNub3dMdW1hUHJvY2Vzc1tdXHJcbiAgICAgIHRyeSB7XHJcbiAgICAgICAgbGlzdCA9IGF3YWl0IHdlYnVpLnByb2Nlc3NlcygpXHJcbiAgICAgIH0gY2F0Y2ggKGVycm9yKSB7XHJcbiAgICAgICAgcmV0dXJuIHJlY29yZChmYWxzZSwgYFx1OEJGQlx1NEUwRFx1NTIzMCBRUSBcdThGREJcdTdBMEJcdTUyMTdcdTg4NjhcdUZGMUEke2Rlc2NyaWJlUHJvY2Vzc0xpc3RFcnJvcihlcnJvcil9YClcclxuICAgICAgfVxyXG4gICAgICAvLyBTbm93THVtYSBcdTc2ODRcdThEMjZcdTUzRjdcdTdGMTNcdTVCNThcdTUzRUFcdTU3MjhcdTVCODNcdTgxRUFcdTVERjFcdTg5QzlcdTVGOTdcdTMwMENcdTgxMEZcdTMwMERcdTY1RjZcdTYyNERcdTUyMzdcdTY1QjBcdUZGMUFRUSBcdTkwMDBcdTUxRkFcdTUxOERcdTc2N0JcdTVGNTVcdTU0MEVcdTUzRUZcdTgwRkRcdTRFMDBcdTc2RjRcdTdFRDlcdTY1RTdcdTc2ODQgbnVsbFx1MzAwMlxyXG4gICAgICAvLyBcdTZDQTFcdThCQTRcdTUxRkFcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTMwMDFcdTUzQzhcdTY3MDlcdThCQTRcdTRFMERcdTUxRkFcdTUzRjdcdTc2ODRcdThGREJcdTdBMEJcdTY1RjZcdUZGMENcdTUxNDhcdThCQTlcdTYzQTdcdTUyMzZcdTUzRjBcdTkwMTBcdTRFMkFcdTkxQ0RcdTY1QjBcdTYzQTJcdTZENEJcdUZGMENcdTUxOERcdTYzMTFcdTMwMDJcclxuICAgICAgaWYgKCFsaXN0LnNvbWUoKGl0ZW0pID0+IGl0ZW0udWluID09PSBib3QpICYmIGxpc3Quc29tZSgoaXRlbSkgPT4gIWl0ZW0udWluKSkge1xyXG4gICAgICAgIGxpc3QgPSBhd2FpdCBQcm9taXNlLmFsbChcclxuICAgICAgICAgIGxpc3QubWFwKGFzeW5jIChpdGVtKSA9PiB7XHJcbiAgICAgICAgICAgIGlmIChpdGVtLnVpbikgcmV0dXJuIGl0ZW1cclxuICAgICAgICAgICAgdHJ5IHtcclxuICAgICAgICAgICAgICByZXR1cm4gKGF3YWl0IHdlYnVpLnJlZnJlc2hQcm9jZXNzKGl0ZW0ucGlkKSkgPz8gaXRlbVxyXG4gICAgICAgICAgICB9IGNhdGNoIHtcclxuICAgICAgICAgICAgICByZXR1cm4gaXRlbVxyXG4gICAgICAgICAgICB9XHJcbiAgICAgICAgICB9KSxcclxuICAgICAgICApXHJcbiAgICAgIH1cclxuICAgICAgbGV0IHByb2M6IFNub3dMdW1hUHJvY2VzcyB8IG51bGwgPSBudWxsXHJcbiAgICAgIGxldCByZWFzb24gPSAnJ1xyXG4gICAgICBpZiAodHlwZW9mIHBpZCA9PT0gJ251bWJlcicgJiYgcGlkID4gMCkge1xyXG4gICAgICAgIC8vIFx1NTQxMVx1NUJGQ1x1OTAxMFx1ODg0Q1x1NjNBNVx1NTE2NVx1RkYxQVx1NTNFQVx1OEJBNFx1NzUyOFx1NjIzN1x1NzBCOVx1NzY4NFx1OTBBM1x1NEUwMFx1NEUyQVx1OEZEQlx1N0EwQlx1RkYwQ1x1NEUwRFx1NTE4RFx1NjMwOVx1NTNGN1x1OTFDRFx1NjVCMFx1NjMxMVxyXG4gICAgICAgIGNvbnN0IGZvdW5kID0gbGlzdC5maW5kKChpdGVtKSA9PiBpdGVtLnBpZCA9PT0gcGlkKVxyXG4gICAgICAgIGlmICghZm91bmQpIHJldHVybiByZWNvcmQoZmFsc2UsIGBcdThGREJcdTdBMEIgJHtwaWR9IFx1NURGMlx1N0VDRlx1NEUwRFx1NTcyOFx1NEU4Nlx1RkYwQ1x1NTIzN1x1NjVCMFx1NTIxN1x1ODg2OFx1NTE4RFx1OEJENWApXHJcbiAgICAgICAgaWYgKCFmb3VuZC51aW4pIHJldHVybiByZWNvcmQoZmFsc2UsICdcdThGRDlcdTRFMkFcdThGREJcdTdBMEJcdThCQTRcdTRFMERcdTUxRkFcdTc2N0JcdTVGNTVcdTc2ODRcdTUzRjdcdUZGMUJcdTUxNDhcdTc2N0JcdTVGNTVcdTUyQTlcdTc0MDZcdTUzRjdcdUZGMENcdTdCNDkgU25vd0x1bWEgXHU4QkM2XHU1MjJCXHU1NDBFXHU1MThEXHU4QkQ1JylcclxuICAgICAgICBpZiAoZm91bmQudWluICE9PSBib3QpIHJldHVybiByZWNvcmQoZmFsc2UsIGBcdThGRDlcdTRFMkFcdThGREJcdTdBMEJcdTc2N0JcdTVGNTVcdTc2ODRcdTY2MkYgJHtmb3VuZC51aW59XHVGRjBDXHU0RTBEXHU2NjJGXHU1MkE5XHU3NDA2XHU1M0Y3ICR7Ym90fWApXHJcbiAgICAgICAgcHJvYyA9IGZvdW5kXHJcbiAgICAgIH0gZWxzZSB7XHJcbiAgICAgICAgY29uc3QgcGljayA9IHBpY2tCb3RQcm9jZXNzKGxpc3QsIGJvdClcclxuICAgICAgICBwcm9jID0gcGljay5wcm9jXHJcbiAgICAgICAgcmVhc29uID0gcGljay5yZWFzb25cclxuICAgICAgfVxyXG4gICAgICBpZiAoIXByb2MpIHJldHVybiByZWNvcmQoZmFsc2UsIHJlYXNvbilcclxuICAgICAgcmVtZW1iZXJCb3ROaWNrbmFtZShbcHJvY10pXHJcbiAgICAgIC8vIFx1NTQwQ1x1NEUwMFx1NjVGNlx1OTVGNFx1NTNFQVx1NEZERFx1NzU1OVx1NEUwMFx1NEUyQVx1NjNBNVx1NTE2NVx1RkYxQVx1NjNBNVx1NTE2NVx1NTI0RFx1NTE0OFx1NjRBNFx1OTUwMFx1OTY2NFx1NzZFRVx1NjgwN1x1OEZEQlx1N0EwQlx1NTkxNlx1NjI0MFx1NjcwOVx1NURGMlx1NjNBNVx1NTE2NVx1NzY4NFx1OEZEQlx1N0EwQlxyXG4gICAgICBjb25zdCBzdGFsZSA9IG5ldyBTZXQ8bnVtYmVyPigpXHJcbiAgICAgIGZvciAoY29uc3QgaXRlbSBvZiBsaXN0KSB7XHJcbiAgICAgICAgaWYgKChpdGVtLmluamVjdGVkIHx8IGl0ZW0uY29ubmVjdGVkKSAmJiBpdGVtLnBpZCAhPT0gcHJvYy5waWQpIHN0YWxlLmFkZChpdGVtLnBpZClcclxuICAgICAgfVxyXG4gICAgICBmb3IgKGNvbnN0IG9sZFBpZCBvZiBzdGFsZSkge1xyXG4gICAgICAgIHRyeSB7XHJcbiAgICAgICAgICBjb25zdCB1bmRvbmUgPSBhd2FpdCB3ZWJ1aS51bmxvYWQob2xkUGlkKVxyXG4gICAgICAgICAgaWYgKCF1bmRvbmUub2spIHtcclxuICAgICAgICAgICAgcmV0dXJuIHJlY29yZChcclxuICAgICAgICAgICAgICBmYWxzZSxcclxuICAgICAgICAgICAgICBgXHU1MjA3XHU2MzYyXHU1MkE5XHU3NDA2XHU1M0Y3XHU1OTMxXHU4RDI1XHVGRjFBXHU2NEE0XHU5NTAwIHBpZCAke29sZFBpZH0gXHU3Njg0XHU2M0E1XHU1MTY1XHU2Q0ExXHU2MjEwXHU1MjlGXHVGRjA4JHt1bmRvbmUubWVzc2FnZX1cdUZGMDlcdUZGMENcdTY3MkNcdTZCMjFcdTZDQTFcdTY3MDlcdTYzQTVcdTUxNjVcdTY1QjBcdTUzRjdgLFxyXG4gICAgICAgICAgICApXHJcbiAgICAgICAgICB9XHJcbiAgICAgICAgICBpZiAocGVuZGluZ1ZlcmlmeSA9PT0gb2xkUGlkKSBwZW5kaW5nVmVyaWZ5ID0gbnVsbFxyXG4gICAgICAgICAgaWYgKGxhc3RJbmplY3RlZFBpZCA9PT0gb2xkUGlkKSBsYXN0SW5qZWN0ZWRQaWQgPSBudWxsXHJcbiAgICAgICAgICBsb2cuaW5mbyhgXHU1MjA3XHU2MzYyXHU1MkE5XHU3NDA2XHU1M0Y3XHVGRjFBXHU1REYyXHU2NEE0XHU5NTAwIHBpZCAke29sZFBpZH0gXHU3Njg0XHU2M0E1XHU1MTY1YClcclxuICAgICAgICB9IGNhdGNoIChlcnJvcikge1xyXG4gICAgICAgICAgcmV0dXJuIHJlY29yZChcclxuICAgICAgICAgICAgZmFsc2UsXHJcbiAgICAgICAgICAgIGBcdTUyMDdcdTYzNjJcdTUyQTlcdTc0MDZcdTUzRjdcdTU5MzFcdThEMjVcdUZGMUFcdTY0QTRcdTk1MDAgcGlkICR7b2xkUGlkfSBcdTc2ODRcdTYzQTVcdTUxNjVcdTUxRkFcdTk1MTlcdUZGMDgkeyhlcnJvciBhcyBFcnJvcikubWVzc2FnZX1cdUZGMDlcdUZGMENcdTY3MkNcdTZCMjFcdTZDQTFcdTY3MDlcdTYzQTVcdTUxNjVcdTY1QjBcdTUzRjdgLFxyXG4gICAgICAgICAgKVxyXG4gICAgICAgIH1cclxuICAgICAgfVxyXG4gICAgICBpZiAocHJvYy5pbmplY3RlZCAmJiBwcm9jLmNvbm5lY3RlZCkge1xyXG4gICAgICAgIGxhc3RJbmplY3RlZFBpZCA9IHByb2MucGlkXHJcbiAgICAgICAgbGFzdEF0dGFjaCA9IHsgYXQ6IERhdGUubm93KCksIG9rOiB0cnVlLCBtZXNzYWdlOiBgXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHVGRjA4cGlkICR7cHJvYy5waWR9XHVGRjA5XHU1REYyXHU2M0E1XHU1MTY1YCB9XHJcbiAgICAgICAgcmV0dXJuIGxhc3RBdHRhY2hcclxuICAgICAgfVxyXG4gICAgICB0cnkge1xyXG4gICAgICAgIGNvbnN0IHJlc3VsdCA9IGF3YWl0IHdlYnVpLmxvYWQocHJvYy5waWQpXHJcbiAgICAgICAgaWYgKHJlc3VsdC5vaykgbGFzdEluamVjdGVkUGlkID0gcHJvYy5waWRcclxuICAgICAgICByZXR1cm4gcmVjb3JkKHJlc3VsdC5vaywgcmVzdWx0Lm9rID8gYFx1NURGMlx1NjNBNVx1NTE2NSBRUSBcdThGREJcdTdBMEJcdUZGMDhwaWQgJHtwcm9jLnBpZH1cdUZGMDlgIDogYFx1NjNBNVx1NTE2NVx1NTkzMVx1OEQyNVx1RkYxQSR7cmVzdWx0Lm1lc3NhZ2V9YClcclxuICAgICAgfSBjYXRjaCAoZXJyb3IpIHtcclxuICAgICAgICByZXR1cm4gcmVjb3JkKGZhbHNlLCBgXHU2M0E1XHU1MTY1XHU1OTMxXHU4RDI1XHVGRjFBJHsoZXJyb3IgYXMgRXJyb3IpLm1lc3NhZ2V9YClcclxuICAgICAgfVxyXG4gICAgfSxcclxuICAgIGFzeW5jIHVubG9hZExhc3QocGlkPzogbnVtYmVyKTogUHJvbWlzZTxTbm93THVtYVJlc3VsdD4ge1xyXG4gICAgICBsZXQgdGFyZ2V0ID0gdHlwZW9mIHBpZCA9PT0gJ251bWJlcicgJiYgcGlkID4gMCA/IHBpZCA6IGxhc3RJbmplY3RlZFBpZFxyXG4gICAgICBpZiAoIXRhcmdldCkge1xyXG4gICAgICAgIC8vIFx1NkNBMVx1NjcwOVx1NjcyQ1x1NkIyMVx1OEJCMFx1NUY1NVx1RkYwOFx1NkJENFx1NTk4Mlx1NjYyRlx1NEUwQVx1NkIyMVx1NEYxQVx1OEJERFx1NjNBNVx1NTE2NVx1NzY4NFx1RkYwOVx1RkYxQVx1NjMwOVx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1NjI3RVx1OTBBM1x1NEUyQVx1NURGMlx1NjNBNVx1NTE2NVx1NzY4NFx1OEZEQlx1N0EwQlxyXG4gICAgICAgIHRyeSB7XHJcbiAgICAgICAgICBjb25zdCBsaXN0ID0gYXdhaXQgd2VidWkucHJvY2Vzc2VzKClcclxuICAgICAgICAgIGNvbnN0IGJvdCA9IGJvdFFRKClcclxuICAgICAgICAgIGNvbnN0IGZvdW5kID0gbGlzdC5maW5kKChpdGVtKSA9PiBpdGVtLnVpbiA9PT0gYm90ICYmIChpdGVtLmluamVjdGVkIHx8IGl0ZW0uY29ubmVjdGVkKSlcclxuICAgICAgICAgIHRhcmdldCA9IGZvdW5kPy5waWQgPz8gMFxyXG4gICAgICAgIH0gY2F0Y2ggKGVycm9yKSB7XHJcbiAgICAgICAgICByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6IGBcdThCRkJcdTRFMERcdTUyMzAgUVEgXHU4RkRCXHU3QTBCXHU1MjE3XHU4ODY4XHVGRjFBJHtkZXNjcmliZVByb2Nlc3NMaXN0RXJyb3IoZXJyb3IpfWAgfVxyXG4gICAgICAgIH1cclxuICAgICAgfVxyXG4gICAgICBpZiAoIXRhcmdldCkgcmV0dXJuIHsgb2s6IGZhbHNlLCBtZXNzYWdlOiAnXHU2Q0ExXHU2NzA5XHU1M0VGXHU2NEE0XHU5NTAwXHU3Njg0XHU2M0E1XHU1MTY1XHVGRjFBXHU1MTQ4XHU1NzI4XHU3QjJDIDMgXHU2QjY1XHU2M0E1XHU1MTY1XHU1MkE5XHU3NDA2XHU1M0Y3JyB9XHJcbiAgICAgIHRyeSB7XHJcbiAgICAgICAgY29uc3QgcmVzdWx0ID0gYXdhaXQgd2VidWkudW5sb2FkKHRhcmdldClcclxuICAgICAgICBpZiAocmVzdWx0Lm9rKSB7XHJcbiAgICAgICAgICBwZW5kaW5nVmVyaWZ5ID0gbnVsbFxyXG4gICAgICAgICAgaWYgKGxhc3RJbmplY3RlZFBpZCA9PT0gdGFyZ2V0KSBsYXN0SW5qZWN0ZWRQaWQgPSBudWxsXHJcbiAgICAgICAgICBsYXN0QXR0YWNoID0geyBhdDogRGF0ZS5ub3coKSwgb2s6IGZhbHNlLCBtZXNzYWdlOiBgXHU1REYyXHU2NEE0XHU5NTAwIHBpZCAke3RhcmdldH0gXHU3Njg0XHU2M0E1XHU1MTY1YCB9XHJcbiAgICAgICAgICBsb2cuaW5mbyhsYXN0QXR0YWNoLm1lc3NhZ2UpXHJcbiAgICAgICAgfSBlbHNlIHtcclxuICAgICAgICAgIGxvZy53YXJuKGBcdTY0QTRcdTk1MDAgcGlkICR7dGFyZ2V0fSBcdTc2ODRcdTYzQTVcdTUxNjVcdTU5MzFcdThEMjVcdUZGMUEke3Jlc3VsdC5tZXNzYWdlIHx8ICdcdTY0QTRcdTk1MDBcdTU5MzFcdThEMjUnfWApXHJcbiAgICAgICAgfVxyXG4gICAgICAgIHJldHVybiByZXN1bHRcclxuICAgICAgfSBjYXRjaCAoZXJyb3IpIHtcclxuICAgICAgICByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6IGBcdTY0QTRcdTk1MDBcdTYzQTVcdTUxNjVcdTU5MzFcdThEMjVcdUZGMUEkeyhlcnJvciBhcyBFcnJvcikubWVzc2FnZX1gIH1cclxuICAgICAgfVxyXG4gICAgfSxcclxuICAgIHJlY29uY2lsZUF0dGFjaCxcclxuICAgIGFzeW5jIGNvbmZpcm1Mb2dpbih1aW46IHN0cmluZyk6IFByb21pc2U8Ym9vbGVhbj4ge1xyXG4gICAgICBjb25zdCBib3QgPSBib3RRUSgpXHJcbiAgICAgIGNvbnN0IHBlbmQgPSBwZW5kaW5nVmVyaWZ5XHJcbiAgICAgIGlmIChTdHJpbmcodWluKSA9PT0gYm90KSB7XHJcbiAgICAgICAgaWYgKHBlbmQgIT09IG51bGwpIHtcclxuICAgICAgICAgIHBlbmRpbmdWZXJpZnkgPSBudWxsXHJcbiAgICAgICAgICBsYXN0QXR0YWNoID0geyBhdDogRGF0ZS5ub3coKSwgb2s6IHRydWUsIG1lc3NhZ2U6IGBcdTVERjJcdTY4MzhcdTVCRjlcdUZGMUFwaWQgJHtwZW5kfSBcdTc2N0JcdTVGNTVcdTc2ODRcdTVDMzFcdTY2MkZcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjcgJHtib3R9YCB9XHJcbiAgICAgICAgICBsb2cuaW5mbyhsYXN0QXR0YWNoLm1lc3NhZ2UpXHJcbiAgICAgICAgfVxyXG4gICAgICAgIHJldHVybiB0cnVlXHJcbiAgICAgIH1cclxuICAgICAgcGVuZGluZ1ZlcmlmeSA9IG51bGxcclxuICAgICAgbGV0IHVuZG9uZSA9IGZhbHNlXHJcbiAgICAgIGlmIChwZW5kICE9PSBudWxsKSB7XHJcbiAgICAgICAgaWYgKGxhc3RJbmplY3RlZFBpZCA9PT0gcGVuZCkgbGFzdEluamVjdGVkUGlkID0gbnVsbFxyXG4gICAgICAgIHRyeSB7XHJcbiAgICAgICAgICB1bmRvbmUgPSAoYXdhaXQgd2VidWkudW5sb2FkKHBlbmQpKS5va1xyXG4gICAgICAgIH0gY2F0Y2ggKGVycm9yKSB7XHJcbiAgICAgICAgICBsb2cud2FybignXHU2NEE0XHU5NTAwXHU2M0E1XHU1MTY1XHU1OTMxXHU4RDI1XHVGRjFBJywgKGVycm9yIGFzIEVycm9yKS5tZXNzYWdlKVxyXG4gICAgICAgIH1cclxuICAgICAgfVxyXG4gICAgICBjb25zdCB0YWlsID0gcGVuZCA9PT0gbnVsbCA/ICcnIDogdW5kb25lID8gJ1x1RkYwQ1x1NUU3Nlx1NjRBNFx1OTUwMFx1NEU4Nlx1NjNBNVx1NTE2NScgOiBgXHVGRjFCcGlkICR7cGVuZH0gXHU3Njg0XHU2M0E1XHU1MTY1XHU2NEE0XHU0RTBEXHU2Mzg5XHVGRjBDXHU5MUNEXHU1NDJGXHU5MEEzXHU0RTJBIFFRIFx1NUMzMVx1NkNBMVx1NEU4NmBcclxuICAgICAgcmV0dXJuIHJlY29yZChmYWxzZSwgYFx1OEZERVx1NEUwQVx1NzY4NFx1NjYyRiAke3VpbiB8fCAnXHU2NzJBXHU3N0U1XHU1M0Y3J31cdUZGMENcdTRFMERcdTY2MkZcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjcgJHtib3R9XHVGRjBDXHU1REYyXHU2NUFEXHU1RjAwXHU0RTBEXHU3NTI4JHt0YWlsfWApLm9rXHJcbiAgICB9LFxyXG4gICAgbG9naW5TdGF0ZSgpOiB7IG9rOiBib29sZWFuOyBtZXNzYWdlOiBzdHJpbmc7IGNvZGU6IHN0cmluZyB9IHtcclxuICAgICAgcmV0dXJuIHdlYnVpLmxvZ2luU3RhdGUoKVxyXG4gICAgfSxcclxuICAgIHBhc3N3b3JkKCk6IHN0cmluZyB7XHJcbiAgICAgIHJldHVybiBvcHRpb25zLnBhc3N3b3JkKClcclxuICAgIH0sXHJcbiAgICBhc3luYyByZXNldFBhc3N3b3JkKCk6IFByb21pc2U8U25vd0x1bWFSZXN1bHQ+IHtcclxuICAgICAgY29uc3QgaW5zdCA9IGRldGVjdEluc3RhbGwoZGlyKCkpXHJcbiAgICAgIGlmICghaW5zdC5pbnN0YWxsZWQpIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogaW5zdC5yZWFzb24gfVxyXG4gICAgICBpZiAoY2hpbGQpIHtcclxuICAgICAgICB0cnkge1xyXG4gICAgICAgICAgY2hpbGQua2lsbCgpXHJcbiAgICAgICAgfSBjYXRjaCB7XHJcbiAgICAgICAgICAvLyBcdTVERjJcdTdFQ0ZcdTkwMDBcdTRFODZcclxuICAgICAgICB9XHJcbiAgICAgIH0gZWxzZSBpZiAoYXdhaXQgd2VidWkucnVubmluZygpKSB7XHJcbiAgICAgICAgLy8gXHU0RTBEXHU2NjJGXHU2M0QyXHU0RUY2XHU1NDJGXHU1MkE4XHU3Njg0XHVGRjFBXHU3ODZFXHU4QkE0XHU1MzYwXHU3NzQwXHU2M0E3XHU1MjM2XHU1M0YwXHU3QUVGXHU1M0UzXHU3Njg0XHU1QzMxXHU2NjJGXHU5MTREXHU3RjZFXHU3NkVFXHU1RjU1XHU5MUNDXHU5MEEzXHU0RUZEXHVGRjBDXHU2MjREXHU2NTYyXHU1MDVDXHU1QjgzXHJcbiAgICAgICAgY29uc3QgcGlkID0gYXdhaXQgZmluZFJ1bm5pbmdQaWQoKVxyXG4gICAgICAgIGlmICghcGlkKSByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6ICdcdTY3MDlcdTRFMDBcdTRFMkEgU25vd0x1bWEgXHU1NzI4XHU4RkQwXHU4ODRDXHVGRjBDXHU0RjQ2XHU0RTBEXHU2NjJGXHU5MTREXHU3RjZFXHU3NkVFXHU1RjU1XHU5MUNDXHU5MEEzXHU0RUZEXHVGRjBDXHU2Q0ExXHU2Q0Q1XHU2NkZGXHU0RjYwXHU5MUNEXHU3RjZFJyB9XHJcbiAgICAgICAgdHJ5IHtcclxuICAgICAgICAgIHByb2Nlc3Mua2lsbChwaWQpXHJcbiAgICAgICAgfSBjYXRjaCAoZXJyb3IpIHtcclxuICAgICAgICAgIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogYFx1NTA1Q1x1NEUwRFx1NjM4OVx1NkI2M1x1NTcyOFx1OEZEMFx1ODg0Q1x1NzY4NCBTbm93THVtYVx1RkYxQSR7KGVycm9yIGFzIEVycm9yKS5tZXNzYWdlfWAgfVxyXG4gICAgICAgIH1cclxuICAgICAgfVxyXG4gICAgICBmb3IgKGxldCBpID0gMDsgaSA8IDIwICYmIChhd2FpdCB3ZWJ1aS5ydW5uaW5nKCkpOyBpICs9IDEpIGF3YWl0IHNsZWVwKDUwMClcclxuICAgICAgdHJ5IHtcclxuICAgICAgICB1bmxpbmtTeW5jKGpvaW4oaW5zdC5kaXIsICdjb25maWcnLCAnd2VidWkuanNvbicpKVxyXG4gICAgICB9IGNhdGNoIHtcclxuICAgICAgICAvLyBcdTY3MkNcdTY3NjVcdTVDMzFcdTZDQTFcdTY3MDlcclxuICAgICAgfVxyXG4gICAgICB3ZWJ1aS5yZXNldFRva2VuKClcclxuICAgICAgb3B0aW9ucy5zYXZlUGFzc3dvcmQoZ2VuZXJhdGVQYXNzd29yZCgpLCB0cnVlKVxyXG4gICAgICByZXR1cm4gc3RhcnRPbmNlKClcclxuICAgIH0sXHJcbiAgICBoZWFsTWlzc2luZ1Bhc3N3b3JkLFxyXG4gICAgcmVzZXQoKTogdm9pZCB7XHJcbiAgICAgIGxhc3RBdHRhY2ggPSB7IGF0OiAwLCBvazogZmFsc2UsIG1lc3NhZ2U6ICcnIH1cclxuICAgICAgcGVuZGluZ1ZlcmlmeSA9IG51bGxcclxuICAgICAgbGFzdEluamVjdGVkUGlkID0gbnVsbFxyXG4gICAgICBib3ROaWNrbmFtZSA9ICcnXHJcbiAgICAgIGJvdE5pY2tuYW1lRm9yID0gJydcclxuICAgICAgbGFzdFJlY29uY2lsZUF0ID0gMFxyXG4gICAgICB3ZWJ1aS5yZXNldFRva2VuKClcclxuICAgICAgbG9nLmluZm8oJ1x1NURGMlx1NkUwNVx1N0E3QSBTbm93THVtYSBcdTRGMUFcdThCRERcdTdGMTNcdTVCNTgnKVxyXG4gICAgfSxcclxuICAgIGRpc3Bvc2UoKTogdm9pZCB7XHJcbiAgICAgIGNvbnN0IHByb2MgPSBjaGlsZFxyXG4gICAgICBjaGlsZCA9IG51bGxcclxuICAgICAgaWYgKCFwcm9jIHx8IHByb2MuZXhpdENvZGUgIT09IG51bGwpIHJldHVyblxyXG4gICAgICB0cnkge1xyXG4gICAgICAgIHByb2Mua2lsbCgpXHJcbiAgICAgICAgbG9nLmluZm8oJ1x1NjNEMlx1NEVGNlx1NjUzNlx1NUMzRVx1RkYxQVx1NURGMlx1NTA1Q1x1NjM4OVx1ODFFQVx1NURGMVx1NTQyRlx1NTJBOFx1NzY4NCBTbm93THVtYScpXHJcbiAgICAgIH0gY2F0Y2gge1xyXG4gICAgICAgIC8vIFx1OEZEQlx1N0EwQlx1NURGMlx1N0VDRlx1ODFFQVx1NURGMVx1OTAwMFx1NTFGQVx1NEU4NlxyXG4gICAgICB9XHJcbiAgICB9LFxyXG4gICAgZ2V0IG93bnNQcm9jZXNzKCk6IGJvb2xlYW4ge1xyXG4gICAgICByZXR1cm4gQm9vbGVhbihjaGlsZClcclxuICAgIH0sXHJcbiAgICBnZXQgbGFzdEF0dGFjaCgpOiBBdHRhY2hSZXN1bHQge1xyXG4gICAgICByZXR1cm4gbGFzdEF0dGFjaFxyXG4gICAgfSxcclxuICAgIGdldCBib3ROaWNrbmFtZSgpOiBzdHJpbmcge1xyXG4gICAgICByZXR1cm4gYm90Tmlja25hbWVcclxuICAgIH0sXHJcbiAgICBnZXQgd2VidWlVcmwoKTogc3RyaW5nIHtcclxuICAgICAgcmV0dXJuIGAke3dlYnVpLmJhc2UoKX0vYFxyXG4gICAgfSxcclxuICB9XHJcbn1cclxuIiwgIi8vIEx1bWEgXHUwMEI3IFNub3dMdW1hIFx1NjNBN1x1NTIzNlx1NTNGMFx1RkYwOFdlYlVJXHVGRjA5XHU1QkEyXHU2MjM3XHU3QUVGXHVGRjFBXHU3NjdCXHU1RjU1XHU2MzYyIHRva2VuXHUzMDAxXHU4QkZCIFFRIFx1OEZEQlx1N0EwQlx1NTIxN1x1ODg2OFx1MzAwMVx1NkNFOFx1NTE2NSAvIFx1NjRBNFx1OTUwMFx1NkNFOFx1NTE2NVx1MzAwMlxyXG4vL1xyXG4vLyBcdTUzRUFcdTU3MjggMTI3LjAuMC4xOjx3ZWJ1aVBvcnQ+IFx1NEUwQVx1NTQ4Q1x1NjcyQ1x1NjczQVx1NzY4NCBTbm93THVtYSBcdThCRjRcdThCRERcdUZGMENcdTRFMERcdTc4QjBcdTVCODNcdTc2ODRcdTc1MjhcdTYyMzdcdTUzNEZcdThCQUVcdUZGMDhcdTU0MENcdTYxMEZcdTRFMEVcdTU0MjZcdTc1MzFcdTRFM0JcdTRFQkFcdTUxQjNcdTVCOUFcdUZGMDlcdTMwMDJcclxuLy8gXHU1QkM2XHU3ODAxXHU3NTMxXHU2M0QyXHU0RUY2XHU3NTFGXHU2MjEwXHU1RTc2XHU0RkREXHU1QjU4XHVGRjA4XHU3QjJDXHU0RTAwXHU2QjIxXHU1NDJGXHU1MkE4IFNub3dMdW1hIFx1NjVGNlx1OTAxQVx1OEZDNyBTTk9XTFVNQV9XRUJVSV9CT09UU1RSQVBfUEFTU1dPUkQgXHU0RUE0XHU3RUQ5XHU1QjgzXHVGRjA5XHVGRjBDXHJcbi8vIFx1NjI0MFx1NEVFNVx1OEZEOVx1OTFDQ1x1NTNFQVx1N0JBMVx1MzAwQ1x1NjJGRlx1NUJDNlx1NzgwMVx1NjM2MiB0b2tlblx1MzAwRFx1RkYwQ3Rva2VuIFx1OEZDN1x1NjcxRlx1NjIxNlx1NUJDNlx1NzgwMVx1NTNEOFx1NEU4Nlx1NUMzMVx1OTFDRFx1NjVCMFx1NzY3Qlx1NUY1NVx1MzAwMlxyXG5cclxuaW1wb3J0IHsgcmVnaXN0ZXJTZWNyZXQgfSBmcm9tICcuLi8uLi9jb3JlL3JlZGFjdC5qcydcclxuXHJcbi8qKiBcdTYzQTdcdTUyMzZcdTUzRjBcdTkxQ0NcdTRFMDBcdTRFMkEgUVEgXHU4RkRCXHU3QTBCXHU3Njg0XHU3MkI2XHU2MDAxXHVGRjA4XHU1QjU3XHU2QkI1XHU4OEMxXHU1MjZBXHU4MUVBIC9hcGkvcHJvY2Vzc2VzXHVGRjA5XHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgU25vd0x1bWFQcm9jZXNzIHtcclxuICAvKiogXHU4RkRCXHU3QTBCXHU1M0Y3XHUzMDAyICovXHJcbiAgcGlkOiBudW1iZXJcclxuICAvKiogXHU4RkRCXHU3QTBCXHU1NDBEXHVGRjA4XHU0RTAwXHU4MjJDXHU2NjJGIFFRLmV4ZVx1RkYwOVx1MzAwMiAqL1xyXG4gIG5hbWU6IHN0cmluZ1xyXG4gIC8qKiBTbm93THVtYSBcdTVERjJcdTdFQ0ZcdTYyOEFcdThGRDlcdTRFMkFcdThGREJcdTdBMEIgaG9vayBcdTRFMEFcdTRFODZcdTMwMDIgKi9cclxuICBpbmplY3RlZDogYm9vbGVhblxyXG4gIC8qKiBob29rIFx1NEU0Qlx1NTQwRVx1NzY4NFx1OEZERVx1NjNBNVx1NjYyRlx1NTQyNlx1NkI2M1x1NUUzOFx1MzAwMiAqL1xyXG4gIGNvbm5lY3RlZDogYm9vbGVhblxyXG4gIC8qKiBcdThGRDlcdTRFMkFcdThGREJcdTdBMEJcdTkxQ0NcdTc2ODQgUVEgXHU1REYyXHU3RUNGXHU3NjdCXHU1RjU1XHUzMDAyICovXHJcbiAgbG9nZ2VkSW46IGJvb2xlYW5cclxuICAvKiogU25vd0x1bWEgXHU3RUQ5XHU3Njg0XHU1MzlGXHU1OUNCXHU3MkI2XHU2MDAxXHU2NTg3XHU1QjU3XHUzMDAyICovXHJcbiAgc3RhdHVzOiBzdHJpbmdcclxuICAvKiogU25vd0x1bWEgXHU3RUQ5XHU3Njg0XHU5NTE5XHU4QkVGXHVGRjA4XHU2Q0ExXHU2NzA5XHU1QzMxXHU2NjJGXHU3QTdBXHU0RTMyXHVGRjA5XHUzMDAyICovXHJcbiAgZXJyb3I6IHN0cmluZ1xyXG4gIC8qKiBcdTc2N0JcdTVGNTVcdTc2ODQgUVEgXHU1M0Y3XHVGRjFCXHU4QkE0XHU0RTBEXHU1MUZBXHU2NzY1XHU2NjJGXHU3QTdBXHU0RTMyXHUzMDAyICovXHJcbiAgdWluOiBzdHJpbmdcclxuICAvKiogXHU2NjM1XHU3OUYwXHUzMDAyICovXHJcbiAgbmlja25hbWU6IHN0cmluZ1xyXG59XHJcblxyXG4vKiogXHU2M0E3XHU1MjM2XHU1M0YwXHU1QkEyXHU2MjM3XHU3QUVGXHU5NzAwXHU4OTgxXHU3Njg0XHU4RjkzXHU1MTY1XHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgU25vd0x1bWFXZWJVaU9wdGlvbnMge1xyXG4gIC8qKiBcdTYzQTdcdTUyMzZcdTUzRjBcdTdBRUZcdTUzRTNcdUZGMDhcdTczQjBcdTUzRDZcdUZGMENcdTk3NjJcdTY3N0ZcdTY1MzlcdTRFODZcdTRFMERcdTc1MjhcdTkxQ0RcdTVFRkFcdUZGMDlcdTMwMDIgKi9cclxuICBwb3J0OiAoKSA9PiBudW1iZXJcclxuICAvKiogXHU2M0E3XHU1MjM2XHU1M0YwXHU1QkM2XHU3ODAxXHVGRjA4XHU3M0IwXHU1M0Q2XHVGRjA5XHUzMDAyICovXHJcbiAgcGFzc3dvcmQ6ICgpID0+IHN0cmluZ1xyXG59XHJcblxyXG4vKiogXHU2M0E3XHU1MjM2XHU1M0YwXHU1QkEyXHU2MjM3XHU3QUVGXHUzMDAyICovXHJcbmV4cG9ydCBpbnRlcmZhY2UgU25vd0x1bWFXZWJVaSB7XHJcbiAgLyoqIFx1NjNBN1x1NTIzNlx1NTNGMFx1NTczMFx1NTc0MFx1RkYwOFx1OTc2Mlx1Njc3Rlx1NEUwQVx1MzAwQ1x1NjI1M1x1NUYwMFx1NjNBN1x1NTIzNlx1NTNGMFx1MzAwRFx1NzUyOFx1RkYwOVx1MzAwMiAqL1xyXG4gIGJhc2UoKTogc3RyaW5nXHJcbiAgLyoqIFx1NzY3Qlx1NUY1NVx1NjM2MiB0b2tlblx1RkYxQlx1NkNBMVx1NUJDNlx1NzgwMSAvIFx1NUJDNlx1NzgwMVx1NEUwRFx1NUJGOVx1NEYxQVx1NjI5Qlx1OTUxOVx1MzAwMiAqL1xyXG4gIGxvZ2luKCk6IFByb21pc2U8c3RyaW5nPlxyXG4gIC8qKiBcdTYzQTdcdTUyMzZcdTUzRjBcdThGREJcdTdBMEJcdTY2MkZcdTU0MjZcdTU3MjhcdUZGMDhcdTgwRkRcdTU2REUgL2FwaS9zdGF0dXMgXHU1QzMxXHU3Qjk3XHVGRjA5XHUzMDAyICovXHJcbiAgcnVubmluZygpOiBQcm9taXNlPGJvb2xlYW4+XHJcbiAgLyoqIFx1NjcwMFx1OEZEMVx1NEUwMFx1NkIyMVx1NURGMlx1NzdFNVx1NzY4NFx1NzY3Qlx1NUY1NVx1N0VEM1x1OEJCQVx1RkYwOFx1NTNFQVx1OEJGQlx1N0YxM1x1NUI1OFx1RkYwQ1x1NEUwRFx1NEYxQVx1ODlFNlx1NTNEMVx1NzcxRlx1NUI5RVx1NzY3Qlx1NUY1NVx1RkYwOVx1MzAwMiAqL1xyXG4gIGxvZ2luU3RhdGUoKTogeyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nOyBjb2RlOiBzdHJpbmcgfVxyXG4gIC8qKiBcdTYyNEJcdTkxQ0NcdTY3MDlcdTZDQTFcdTY3MDlcdThGRDhcdTU3MjhcdTY3MDlcdTY1NDhcdTY3MUZcdTUxODVcdTc2ODRcdTc2N0JcdTVGNTUgdG9rZW5cdUZGMDhcdTU0MEVcdTUzRjBcdTVCRjlcdThEMjZcdTYzNkVcdTZCNjRcdTUxQjNcdTVCOUFcdTgwRkRcdTRFMERcdTgwRkRcdTY3RTVcdThGREJcdTdBMEJcdTUyMTdcdTg4NjhcdUZGMUJcdTZDQTEgdG9rZW4gXHU1QzMxXHU4REYzXHU4RkM3XHVGRjBDXHU3RUREXHU0RTBEXHU4OUU2XHU1M0QxXHU3NjdCXHU1RjU1XHVGRjA5XHUzMDAyICovXHJcbiAgaGFzVG9rZW4oKTogYm9vbGVhblxyXG4gIC8qKiBcdThCRkIgUVEgXHU4RkRCXHU3QTBCXHU1MjE3XHU4ODY4XHUzMDAyICovXHJcbiAgcHJvY2Vzc2VzKCk6IFByb21pc2U8U25vd0x1bWFQcm9jZXNzW10+XHJcbiAgLyoqXHJcbiAgICogXHU4QkE5IFNub3dMdW1hIFx1OTFDRFx1NjVCMFx1NjNBMlx1NkQ0Qlx1NjdEMFx1NEUyQVx1OEZEQlx1N0EwQlx1NzY3Qlx1NUY1NVx1NzY4NFx1OEQyNlx1NTNGN1x1RkYwOFx1NEYxQVx1NUYzQVx1NTIzNlx1NEY1Q1x1NUU5Rlx1NUI4M1x1NzY4NFx1OEQyNlx1NTNGN1x1N0YxM1x1NUI1OFx1RkYwOVx1RkYwQ1x1OEZENFx1NTZERVx1NjcwMFx1NjVCMFx1NzY4NFx1OEZEQlx1N0EwQlx1NEZFMVx1NjA2Rlx1MzAwMlxyXG4gICAqIEBwYXJhbSBwaWQgXHU4RkRCXHU3QTBCXHU1M0Y3XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NzAwXHU2NUIwXHU4RkRCXHU3QTBCXHU0RkUxXHU2MDZGXHVGRjFCXHU2M0E3XHU1MjM2XHU1M0YwXHU2Q0ExXHU3RUQ5XHU1NkRFXHU2NzY1XHU2NUY2XHU2NjJGIG51bGxcdTMwMDJcclxuICAgKi9cclxuICByZWZyZXNoUHJvY2VzcyhwaWQ6IG51bWJlcik6IFByb21pc2U8U25vd0x1bWFQcm9jZXNzIHwgbnVsbD5cclxuICAvKiogXHU3RUQ5XHU2N0QwXHU0RTJBXHU4RkRCXHU3QTBCXHU2Q0U4XHU1MTY1IGhvb2tcdTMwMDIgKi9cclxuICBsb2FkKHBpZDogbnVtYmVyKTogUHJvbWlzZTx7IG9rOiBib29sZWFuOyBtZXNzYWdlOiBzdHJpbmcgfT5cclxuICAvKiogXHU2NEE0XHU5NTAwXHU2N0QwXHU0RTJBXHU4RkRCXHU3QTBCXHU3Njg0XHU2Q0U4XHU1MTY1XHUzMDAyICovXHJcbiAgdW5sb2FkKHBpZDogbnVtYmVyKTogUHJvbWlzZTx7IG9rOiBib29sZWFuOyBtZXNzYWdlOiBzdHJpbmcgfT5cclxuICAvKiogXHU1RkQ4XHU2Mzg5XHU3RjEzXHU1QjU4XHU3Njg0IHRva2VuXHVGRjA4XHU5MUNEXHU1NDJGIFNub3dMdW1hIC8gXHU2NTM5XHU1QkM2XHU3ODAxXHU1NDBFXHU4QzAzXHU3NTI4XHVGRjA5XHUzMDAyICovXHJcbiAgcmVzZXRUb2tlbigpOiB2b2lkXHJcbn1cclxuXHJcbi8qKiB0b2tlbiBcdTY3MDlcdTY1NDhcdTY3MUZcdUZGMUEzMCBcdTUyMDZcdTk0OUZcdTVDMzFcdTkxQ0RcdTY1QjBcdTc2N0JcdTVGNTVcdTRFMDBcdTZCMjFcdUZGMENcdTkwN0ZcdTUxNERcdTYyRkZcdTc3NDBcdThGQzdcdTY3MUYgdG9rZW4gXHU0RTAwXHU3NkY0IDQwMVx1MzAwMiAqL1xyXG5jb25zdCBUT0tFTl9UVEwgPSAzMCAqIDYwXzAwMFxyXG5cclxuLyoqIFx1NzY3Qlx1NUY1NVx1NTkzMVx1OEQyNVx1NTQwRVx1NzY4NFx1NUMwMVx1OTUwMVx1RkYxQVx1NTQwQ1x1NEUwMFx1NUJDNlx1NzgwMVx1MzAwMVx1NTFCN1x1NTM3NFx1NkNBMVx1NTIzMFx1NEU0Qlx1NTI0RFx1NEUwRFx1NTE4RFx1NjI1MyAvYXBpL2xvZ2luXHVGRjA4XHU5NjMyXHU2QjYyXHU2MjhBXHU1QzFEXHU4QkQ1XHU2QjIxXHU2NTcwXHU4MDE3XHU1MTQ5XHVGRjA5XHUzMDAyICovXHJcbmludGVyZmFjZSBMb2dpbkJsb2NrIHtcclxuICAvKiogXHU4OUU2XHU1M0QxXHU1QzAxXHU5NTAxXHU2NUY2XHU3Njg0XHU1QkM2XHU3ODAxXHVGRjFBXHU1QkM2XHU3ODAxXHU2MzYyXHU0RTg2XHU1QzMxXHU4MUVBXHU1MkE4XHU4OUUzXHU5NjY0XHUzMDAyICovXHJcbiAgcGFzc3dvcmQ6IHN0cmluZ1xyXG4gIC8qKiBcdTVDMDFcdTk1MDFcdTUzOUZcdTU2RTBcdTUyMDZcdTdDN0JcdUZGMDhcdTRFMEUgU25vd0x1bWFXZWJVaUVycm9yLmNvZGUgXHU0RTAwXHU4MUY0XHVGRjA5XHUzMDAyICovXHJcbiAgY29kZTogc3RyaW5nXHJcbiAgLyoqIFx1N0VEOVx1NEUzQlx1NEVCQVx1NzcwQlx1NzY4NFx1OEJGNFx1NjYwRVx1MzAwMiAqL1xyXG4gIG1lc3NhZ2U6IHN0cmluZ1xyXG4gIC8qKiBcdTg5RTNcdTk2NjRcdTY1RjZcdTk1RjRcdUZGMDhcdTZCRUJcdTc5RDJcdUZGMDlcdUZGMUJJbmZpbml0eSA9IFx1N0I0OVx1NUJDNlx1NzgwMVx1NTNEOFx1NjZGNFx1NjIxNiByZXNldFRva2VuIFx1NjI0RFx1ODlFM1x1OTY2NFx1MzAwMiAqL1xyXG4gIHVudGlsOiBudW1iZXJcclxufVxyXG5cclxuLyoqIFx1NjNBN1x1NTIzNlx1NTNGMFx1NjNBNVx1NTNFM1x1OEMwM1x1NzUyOFx1NTkzMVx1OEQyNVx1RkYxQXN0YXR1cyBcdTY2MkYgSFRUUCBcdTcyQjZcdTYwMDFcdTc4MDFcdUZGMENjb2RlIFx1NjYyRlx1NjNEMlx1NEVGNlx1ODFFQVx1NURGMVx1NzY4NFx1NTIwNlx1N0M3Qlx1MzAwMiAqL1xyXG5leHBvcnQgY2xhc3MgU25vd0x1bWFXZWJVaUVycm9yIGV4dGVuZHMgRXJyb3Ige1xyXG4gIHJlYWRvbmx5IHN0YXR1czogbnVtYmVyXHJcbiAgcmVhZG9ubHkgY29kZTogc3RyaW5nXHJcblxyXG4gIC8qKlxyXG4gICAqIEBwYXJhbSBtZXNzYWdlIFx1N0VEOVx1NEUzQlx1NEVCQVx1NzcwQlx1NzY4NFx1OEJGNFx1NjYwRVx1MzAwMlxyXG4gICAqIEBwYXJhbSBvcHRpb25zLnN0YXR1cyBIVFRQIFx1NzJCNlx1NjAwMVx1NzgwMVx1RkYwODAgPSBcdTY4MzlcdTY3MkNcdTZDQTFcdThGREVcdTRFMEFcdUZGMDlcdTMwMDJcclxuICAgKiBAcGFyYW0gb3B0aW9ucy5jb2RlIFx1NTIwNlx1N0M3Qlx1RkYxQW5vLXBhc3N3b3JkIC8gbXVzdC1jaGFuZ2UgLyB1bmF1dGhvcml6ZWQgLyBsb2NrZWQgLyBzdGFsZSAvIG9mZmxpbmVcdTMwMDJcclxuICAgKi9cclxuICBjb25zdHJ1Y3RvcihtZXNzYWdlOiBzdHJpbmcsIG9wdGlvbnM6IHsgc3RhdHVzPzogbnVtYmVyOyBjb2RlPzogc3RyaW5nIH0gPSB7fSkge1xyXG4gICAgc3VwZXIobWVzc2FnZSlcclxuICAgIHRoaXMubmFtZSA9ICdTbm93THVtYVdlYlVpRXJyb3InXHJcbiAgICB0aGlzLnN0YXR1cyA9IG9wdGlvbnMuc3RhdHVzID8/IDBcclxuICAgIHRoaXMuY29kZSA9IG9wdGlvbnMuY29kZSA/PyAnJ1xyXG4gIH1cclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NjI4QVx1NEUwMFx1NEUyQSAvYXBpL3Byb2Nlc3NlcyBcdTY3NjFcdTc2RUVcdTg4QzFcdTUyNkFcdTYyMTBcdTk3NjJcdTY3N0ZcdTc1MjhcdTc2ODRcdTdFRDNcdTY3ODRcdTMwMDJcclxuICogQHBhcmFtIGl0ZW0gXHU2M0E3XHU1MjM2XHU1M0YwXHU4RkQ0XHU1NkRFXHU3Njg0XHU1MzlGXHU1OUNCXHU2NzYxXHU3NkVFXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1OEZEQlx1N0EwQlx1NEZFMVx1NjA2Rlx1RkYxQlx1NEUwRFx1NjYyRlx1NUJGOVx1OEM2MVx1NjIxNiBwaWQgXHU0RTBEXHU1NDA4XHU2Q0Q1XHU2NUY2XHU3RUQ5IG51bGxcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIHRvUHJvY2VzcyhpdGVtOiB1bmtub3duKTogU25vd0x1bWFQcm9jZXNzIHwgbnVsbCB7XHJcbiAgaWYgKCFpdGVtIHx8IHR5cGVvZiBpdGVtICE9PSAnb2JqZWN0JykgcmV0dXJuIG51bGxcclxuICBjb25zdCByYXcgPSBpdGVtIGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+XHJcbiAgY29uc3QgcGlkID0gTnVtYmVyKHJhdy5waWQpIHx8IDBcclxuICBpZiAocGlkIDw9IDApIHJldHVybiBudWxsXHJcbiAgY29uc3QgYWNjb3VudCA9IChyYXcuYWNjb3VudCAmJiB0eXBlb2YgcmF3LmFjY291bnQgPT09ICdvYmplY3QnID8gcmF3LmFjY291bnQgOiB7fSkgYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj5cclxuICAvLyBTbm93THVtYSBcdThCQTRcdTRFMERcdTUxRkFcdTUzRjdcdTY1RjZcdTUzRUZcdTgwRkRcdTdFRDkgbnVsbCAvICcnIC8gJzAnXHVGRjFBXHU3RURGXHU0RTAwXHU2MzA5XHU3QTdBXHU0RTMyXHU1OTA0XHU3NDA2XHVGRjBDXHU1MjJCXHU1RjUzXHU2MjEwXHU3NzFGXHU1QjlFXHU4RDI2XHU1M0Y3XHJcbiAgY29uc3QgcmF3VWluID0gU3RyaW5nKGFjY291bnQudWluID8/IHJhdy51aW4gPz8gJycpLnRyaW0oKVxyXG4gIHJldHVybiB7XHJcbiAgICBwaWQsXHJcbiAgICBuYW1lOiB0eXBlb2YgcmF3Lm5hbWUgPT09ICdzdHJpbmcnID8gcmF3Lm5hbWUgOiAnJyxcclxuICAgIGluamVjdGVkOiByYXcuaW5qZWN0ZWQgPT09IHRydWUsXHJcbiAgICBjb25uZWN0ZWQ6IHJhdy5jb25uZWN0ZWQgPT09IHRydWUsXHJcbiAgICBsb2dnZWRJbjogcmF3LmxvZ2dlZEluID09PSB0cnVlLFxyXG4gICAgc3RhdHVzOiB0eXBlb2YgcmF3LnN0YXR1cyA9PT0gJ3N0cmluZycgPyByYXcuc3RhdHVzIDogJycsXHJcbiAgICBlcnJvcjogdHlwZW9mIHJhdy5lcnJvciA9PT0gJ3N0cmluZycgPyByYXcuZXJyb3IgOiAnJyxcclxuICAgIHVpbjogcmF3VWluID09PSAnMCcgPyAnJyA6IHJhd1VpbixcclxuICAgIG5pY2tuYW1lOiB0eXBlb2YgYWNjb3VudC5uaWNrbmFtZSA9PT0gJ3N0cmluZycgPyBhY2NvdW50Lm5pY2tuYW1lIDogJycsXHJcbiAgfVxyXG59XHJcblxyXG4vKipcclxuICogXHU1MjFCXHU1RUZBXHU2M0E3XHU1MjM2XHU1M0YwXHU1QkEyXHU2MjM3XHU3QUVGXHUzMDAyXHJcbiAqIEBwYXJhbSBvcHRpb25zIFx1ODlDMSBTbm93THVtYVdlYlVpT3B0aW9uc1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTVCQTJcdTYyMzdcdTdBRUZcdTVCOUVcdTRGOEJcdUZGMDh0b2tlbiBcdTdGMTNcdTVCNThcdTU3MjhcdTk1RURcdTUzMDVcdTkxQ0NcdUZGMDlcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBjcmVhdGVTbm93THVtYVdlYlVpKG9wdGlvbnM6IFNub3dMdW1hV2ViVWlPcHRpb25zKTogU25vd0x1bWFXZWJVaSB7XHJcbiAgY29uc3QgeyBwb3J0LCBwYXNzd29yZCB9ID0gb3B0aW9uc1xyXG4gIGxldCB0b2tlbiA9ICcnXHJcbiAgbGV0IHRva2VuQXQgPSAwXHJcbiAgbGV0IHRva2VuUGFzc3dvcmQgPSAnJ1xyXG4gIC8qKiBcdTZCNjNcdTU3MjhcdThGREJcdTg4NENcdTc2ODRcdTc2N0JcdTVGNTVcdUZGMDhcdTVFNzZcdTUzRDFcdThDMDNcdTc1MjhcdTUxNzFcdTRFQUJcdTVCODNcdUZGMENcdTkwN0ZcdTUxNERcdTU0MENcdTY1RjZcdTYyNTNcdTU5N0RcdTUxRTBcdTZCMjEgL2FwaS9sb2dpblx1RkYwOVx1MzAwMiAqL1xyXG4gIGxldCBpbmZsaWdodDogUHJvbWlzZTxzdHJpbmc+IHwgbnVsbCA9IG51bGxcclxuICAvKiogXHU3NjdCXHU1RjU1XHU1OTMxXHU4RDI1XHU1NDBFXHU3Njg0XHU1QzAxXHU5NTAxXHVGRjFCXHU1QkM2XHU3ODAxXHU2MzYyXHU0RTg2XHU2MjE2IHJlc2V0VG9rZW4gXHU0RTRCXHU1MjREXHU0RTBEXHU1MThEXHU1QzFEXHU4QkQ1XHUzMDAyICovXHJcbiAgbGV0IGJsb2NrZWQ6IExvZ2luQmxvY2sgfCBudWxsID0gbnVsbFxyXG4gIC8qKiBcdTY3MDBcdThGRDFcdTRFMDBcdTZCMjFcdTVERjJcdTc3RTVcdTc2ODRcdTc2N0JcdTVGNTVcdTdFRDNcdThCQkFcdUZGMDhcdTk3NjJcdTY3N0ZcdTcyQjZcdTYwMDFcdTUzRUFcdThCRkJcdTVCODNcdUZGMENcdTRFMERcdTUxOERcdThGNkVcdThCRTJcdTg5RTZcdTUzRDFcdTc2N0JcdTVGNTVcdUZGMDlcdTMwMDIgKi9cclxuICBsZXQgbGFzdDogeyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nOyBjb2RlOiBzdHJpbmcgfSA9IHtcclxuICAgIG9rOiBmYWxzZSxcclxuICAgIG1lc3NhZ2U6ICdcdThGRDhcdTZDQTFcdTlBOENcdThCQzFcdTYzQTdcdTUyMzZcdTUzRjBcdTc2N0JcdTVGNTVcdUZGMUJcdTcwQjlcdTMwMENcdTYzQTVcdTUxNjVcdTMwMERcdTYyMTZcdTMwMENcdTc3MEJcdTc3MEJcdTY3MDlcdTU0RUFcdTRFOUIgUVEgXHU4RkRCXHU3QTBCXHUzMDBEXHU2NUY2XHU2MjREXHU0RjFBXHU3NjdCXHU1RjU1JyxcclxuICAgIGNvZGU6ICd1bmtub3duJyxcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NjNBN1x1NTIzNlx1NTNGMFx1NjgzOVx1NTczMFx1NTc0MFx1MzAwMlxyXG4gICAqIEByZXR1cm5zIGh0dHA6Ly8xMjcuMC4wLjE6PHBvcnQ+XHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gYmFzZSgpOiBzdHJpbmcge1xyXG4gICAgcmV0dXJuIGBodHRwOi8vMTI3LjAuMC4xOiR7cG9ydCgpfWBcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NEVDRSA0MjkgXHU1NENEXHU1RTk0XHU5MUNDXHU3Qjk3XHU1MUZBXHU4OTgxXHU3QjQ5XHU1OTFBXHU1QzExXHU3OUQyXHVGRjFBXHU0RjE4XHU1MTQ4IFJldHJ5LUFmdGVyXHVGRjBDXHU1MTc2XHU2QjIxXHU4QkZCXHU2M0QwXHU3OTNBXHU5MUNDXHU3Njg0XHUzMDBDTiBcdTc5RDJcdTMwMERcdTMwMDJcclxuICAgKiBAcGFyYW0gcmVzcG9uc2UgXHU1OTMxXHU4RDI1XHU1NENEXHU1RTk0XHUzMDAyXHJcbiAgICogQHBhcmFtIG1lc3NhZ2UgU25vd0x1bWEgXHU3RUQ5XHU3Njg0XHU2M0QwXHU3OTNBXHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU1MUI3XHU1Mzc0XHU3OUQyXHU2NTcwXHVGRjA4XHU4MUYzXHU1QzExIDFcdUZGMDlcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBsb2NrU2Vjb25kcyhyZXNwb25zZTogUmVzcG9uc2UsIG1lc3NhZ2U6IHN0cmluZyk6IG51bWJlciB7XHJcbiAgICBjb25zdCBoZWFkZXIgPSByZXNwb25zZS5oZWFkZXJzLmdldCgncmV0cnktYWZ0ZXInKVxyXG4gICAgaWYgKGhlYWRlcikge1xyXG4gICAgICBjb25zdCBzZWNvbmRzID0gTnVtYmVyKGhlYWRlcilcclxuICAgICAgaWYgKE51bWJlci5pc0Zpbml0ZShzZWNvbmRzKSAmJiBzZWNvbmRzID4gMCkgcmV0dXJuIHNlY29uZHNcclxuICAgICAgY29uc3QgYXQgPSBEYXRlLnBhcnNlKGhlYWRlcilcclxuICAgICAgaWYgKE51bWJlci5pc0Zpbml0ZShhdCkpIHJldHVybiBNYXRoLm1heCgxLCBNYXRoLmNlaWwoKGF0IC0gRGF0ZS5ub3coKSkgLyAxMDAwKSlcclxuICAgIH1cclxuICAgIGNvbnN0IGZvdW5kID0gLyhcXGQrKVxccypcdTc5RDIvLmV4ZWMobWVzc2FnZSlcclxuICAgIHJldHVybiBmb3VuZCA/IE51bWJlcihmb3VuZFsxXSkgOiA2MFxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU3NzBCXHU1RjUzXHU1MjREXHU1QkM2XHU3ODAxXHU2NzA5XHU2Q0ExXHU2NzA5XHU4RkQ4XHU1NzI4XHU3NTFGXHU2NTQ4XHU3Njg0XHU1QzAxXHU5NTAxXHVGRjA4XHU1QkM2XHU3ODAxXHU2MzYyXHU0RTg2XHU1QzMxXHU4MUVBXHU1MkE4XHU4OUUzXHU5NjY0XHVGRjA5XHUzMDAyXHJcbiAgICogQHBhcmFtIHB3IFx1NUY1M1x1NTI0RFx1NUJDNlx1NzgwMVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NzUxRlx1NjU0OFx1NEUyRFx1NzY4NFx1NUMwMVx1OTUwMVx1RkYxQlx1NkNBMVx1NjcwOVx1NTIxOSBudWxsXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gYWN0aXZlQmxvY2socHc6IHN0cmluZyk6IExvZ2luQmxvY2sgfCBudWxsIHtcclxuICAgIGlmICghYmxvY2tlZCkgcmV0dXJuIG51bGxcclxuICAgIGlmIChibG9ja2VkLnBhc3N3b3JkICE9PSBwdyB8fCBEYXRlLm5vdygpID49IGJsb2NrZWQudW50aWwpIHtcclxuICAgICAgLy8gXHU1MUI3XHU1Mzc0XHU3RUQzXHU2NzVGXHU1NDBFXHU2MDYyXHU1OTBEXHU2MjEwXHUzMDBDXHU2NzJBXHU3N0U1XHUzMDBEXHVGRjFBXHU0RTBCXHU2QjIxXHU2NENEXHU0RjVDXHU0RjFBXHU5MUNEXHU2NUIwXHU3NjdCXHU1RjU1XHVGRjBDXHU1MjJCXHU4QkE5XHU5NzYyXHU2NzdGXHU0RTAwXHU3NkY0XHU1MDVDXHU1NzI4XHU5MEEzXHU1M0U1XHU2NUU3XHU2M0QwXHU3OTNBXHU0RTBBXHJcbiAgICAgIGlmIChibG9ja2VkLmNvZGUgPT09ICdsb2NrZWQnKSB7XHJcbiAgICAgICAgbGFzdCA9IHsgb2s6IGZhbHNlLCBtZXNzYWdlOiAnXHU3NjdCXHU1RjU1XHU1MUI3XHU1Mzc0XHU1REYyXHU3RUQzXHU2NzVGXHVGRjFCXHU0RTBCXHU2QjIxXHU2NENEXHU0RjVDXHU0RjFBXHU5MUNEXHU2NUIwXHU3NjdCXHU1RjU1JywgY29kZTogJ3Vua25vd24nIH1cclxuICAgICAgfVxyXG4gICAgICBibG9ja2VkID0gbnVsbFxyXG4gICAgICByZXR1cm4gbnVsbFxyXG4gICAgfVxyXG4gICAgcmV0dXJuIGJsb2NrZWRcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NzcxRlx1NkI2M1x1NTNEMVx1NEUwMFx1NkIyMVx1NzY3Qlx1NUY1NVx1OEJGN1x1NkM0Mlx1RkYwOFx1NzUzMSBsb2dpbiBcdTc2ODQgc2luZ2xlLWZsaWdodCBcdTUzMDVcdTRGNEZcdUZGMDlcdTMwMDJcclxuICAgKiBAcGFyYW0gcHcgXHU1RjUzXHU1MjREXHU1QkM2XHU3ODAxXHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU4QkJGXHU5NUVFXHU0RUU0XHU3MjRDXHUzMDAyXHJcbiAgICovXHJcbiAgYXN5bmMgZnVuY3Rpb24gZG9Mb2dpbihwdzogc3RyaW5nKTogUHJvbWlzZTxzdHJpbmc+IHtcclxuICAgIHJlZ2lzdGVyU2VjcmV0KHB3KVxyXG4gICAgbGV0IHJlc3BvbnNlOiBSZXNwb25zZVxyXG4gICAgdHJ5IHtcclxuICAgICAgcmVzcG9uc2UgPSBhd2FpdCBmZXRjaChgJHtiYXNlKCl9L2FwaS9sb2dpbmAsIHtcclxuICAgICAgICBtZXRob2Q6ICdQT1NUJyxcclxuICAgICAgICBoZWFkZXJzOiB7ICdjb250ZW50LXR5cGUnOiAnYXBwbGljYXRpb24vanNvbicgfSxcclxuICAgICAgICBib2R5OiBKU09OLnN0cmluZ2lmeSh7IHBhc3N3b3JkOiBwdyB9KSxcclxuICAgICAgICBzaWduYWw6IEFib3J0U2lnbmFsLnRpbWVvdXQoMTUwMDApLFxyXG4gICAgICB9KVxyXG4gICAgfSBjYXRjaCAoZXJyb3IpIHtcclxuICAgICAgbGFzdCA9IHsgb2s6IGZhbHNlLCBtZXNzYWdlOiBgXHU4RkRFXHU0RTBEXHU0RTBBIFNub3dMdW1hIFx1NjNBN1x1NTIzNlx1NTNGMFx1RkYwOCR7YmFzZSgpfVx1RkYwOVx1RkYxQSR7KGVycm9yIGFzIEVycm9yKS5tZXNzYWdlfWAsIGNvZGU6ICdvZmZsaW5lJyB9XHJcbiAgICAgIHRocm93IG5ldyBTbm93THVtYVdlYlVpRXJyb3IobGFzdC5tZXNzYWdlLCB7IGNvZGU6ICdvZmZsaW5lJyB9KVxyXG4gICAgfVxyXG4gICAgY29uc3QgYm9keSA9IChhd2FpdCByZXNwb25zZS5qc29uKCkuY2F0Y2goKCkgPT4gKHt9KSkpIGFzIHtcclxuICAgICAgc3VjY2Vzcz86IGJvb2xlYW5cclxuICAgICAgdG9rZW4/OiBzdHJpbmdcclxuICAgICAgbWVzc2FnZT86IHN0cmluZ1xyXG4gICAgICBtdXN0Q2hhbmdlUGFzc3dvcmQ/OiBib29sZWFuXHJcbiAgICB9XHJcbiAgICBpZiAoYm9keS5tdXN0Q2hhbmdlUGFzc3dvcmQpIHtcclxuICAgICAgbGFzdCA9IHsgb2s6IGZhbHNlLCBtZXNzYWdlOiAnU25vd0x1bWEgXHU4OTgxXHU2QzQyXHU1MTQ4XHU1NzI4XHU1QjgzXHU4MUVBXHU1REYxXHU3Njg0XHU2M0E3XHU1MjM2XHU1M0YwXHU5MUNDXHU2NTM5XHU0RTAwXHU2QjIxXHU1QkM2XHU3ODAxJywgY29kZTogJ211c3QtY2hhbmdlJyB9XHJcbiAgICAgIGJsb2NrZWQgPSB7IHBhc3N3b3JkOiBwdywgY29kZTogJ211c3QtY2hhbmdlJywgbWVzc2FnZTogbGFzdC5tZXNzYWdlLCB1bnRpbDogSW5maW5pdHkgfVxyXG4gICAgICB0aHJvdyBuZXcgU25vd0x1bWFXZWJVaUVycm9yKGxhc3QubWVzc2FnZSwgeyBzdGF0dXM6IDQwMywgY29kZTogJ211c3QtY2hhbmdlJyB9KVxyXG4gICAgfVxyXG4gICAgaWYgKCFib2R5LnN1Y2Nlc3MgfHwgIWJvZHkudG9rZW4pIHtcclxuICAgICAgY29uc3QgbWVzc2FnZSA9IGJvZHkubWVzc2FnZSB8fCAnXHU3NjdCXHU1RjU1IFNub3dMdW1hIFx1NjNBN1x1NTIzNlx1NTNGMFx1NTkzMVx1OEQyNVx1RkYwOFx1NUJDNlx1NzgwMVx1NEUwRFx1NUJGOVx1RkYxRlx1RkYwOSdcclxuICAgICAgLy8gU25vd0x1bWEgXHU1M0VBXHU1QkY5XHU3NjdCXHU1RjU1XHU1QzFEXHU4QkQ1XHU5NjUwXHU2RDQxXHVGRjFBXHU2NDlFXHU0RTBBXHU5NjUwXHU1NDBFXHU1QzMxXHU2MzA5XHU1QjgzXHU3RUQ5XHU3Njg0XHU3OUQyXHU2NTcwXHU1MUI3XHU1Mzc0XHVGRjBDXHU2NzFGXHU5NUY0XHU3RUREXHU0RTBEXHU1MThEXHU2MjUzIC9hcGkvbG9naW5cclxuICAgICAgaWYgKHJlc3BvbnNlLnN0YXR1cyA9PT0gNDI5IHx8IC9cdTVDMURcdThCRDVcdThGQzdcdTU5MUF8dG9vIG1hbnkvaS50ZXN0KG1lc3NhZ2UpKSB7XHJcbiAgICAgICAgY29uc3Qgc2Vjb25kcyA9IGxvY2tTZWNvbmRzKHJlc3BvbnNlLCBtZXNzYWdlKVxyXG4gICAgICAgIGxhc3QgPSB7IG9rOiBmYWxzZSwgbWVzc2FnZTogYFx1NzY3Qlx1NUY1NVx1NUMxRFx1OEJENVx1OEZDN1x1NTkxQVx1RkYwQ1x1OEJGNyAke3NlY29uZHN9IFx1NzlEMlx1NTQwRVx1OTFDRFx1OEJENWAsIGNvZGU6ICdsb2NrZWQnIH1cclxuICAgICAgICBibG9ja2VkID0geyBwYXNzd29yZDogcHcsIGNvZGU6ICdsb2NrZWQnLCBtZXNzYWdlOiBsYXN0Lm1lc3NhZ2UsIHVudGlsOiBEYXRlLm5vdygpICsgc2Vjb25kcyAqIDEwMDAgfVxyXG4gICAgICAgIHRocm93IG5ldyBTbm93THVtYVdlYlVpRXJyb3IobGFzdC5tZXNzYWdlLCB7IHN0YXR1czogcmVzcG9uc2Uuc3RhdHVzLCBjb2RlOiAnbG9ja2VkJyB9KVxyXG4gICAgICB9XHJcbiAgICAgIC8vIFx1NUJDNlx1NzgwMVx1NEUwRFx1NUJGOSAvIFx1ODk4MVx1NkM0Mlx1NTE0OFx1NjUzOVx1NUJDNlx1NzgwMVx1OEZEOVx1N0M3Qlx1NTkzMVx1OEQyNVx1OTFDRFx1OEJENVx1NEU1Rlx1NkNBMVx1NzUyOFx1RkYxQVx1NTFCQlx1N0VEM1x1NTIzMFx1NUJDNlx1NzgwMVx1NTNEOFx1NjZGNFx1NjIxNiByZXNldFRva2VuXHJcbiAgICAgIGxhc3QgPSB7IG9rOiBmYWxzZSwgbWVzc2FnZSwgY29kZTogJ3VuYXV0aG9yaXplZCcgfVxyXG4gICAgICBibG9ja2VkID0geyBwYXNzd29yZDogcHcsIGNvZGU6ICd1bmF1dGhvcml6ZWQnLCBtZXNzYWdlLCB1bnRpbDogSW5maW5pdHkgfVxyXG4gICAgICB0aHJvdyBuZXcgU25vd0x1bWFXZWJVaUVycm9yKG1lc3NhZ2UsIHsgc3RhdHVzOiByZXNwb25zZS5zdGF0dXMsIGNvZGU6ICd1bmF1dGhvcml6ZWQnIH0pXHJcbiAgICB9XHJcbiAgICByZWdpc3RlclNlY3JldChib2R5LnRva2VuKVxyXG4gICAgdG9rZW4gPSBib2R5LnRva2VuXHJcbiAgICB0b2tlbkF0ID0gRGF0ZS5ub3coKVxyXG4gICAgdG9rZW5QYXNzd29yZCA9IHB3XHJcbiAgICBibG9ja2VkID0gbnVsbFxyXG4gICAgbGFzdCA9IHsgb2s6IHRydWUsIG1lc3NhZ2U6ICcnLCBjb2RlOiAnJyB9XHJcbiAgICByZXR1cm4gdG9rZW5cclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NzY3Qlx1NUY1NVx1NjM2MiB0b2tlblx1RkYwODMwIFx1NTIwNlx1OTQ5Rlx1NTE4NVx1NTkwRFx1NzUyOFx1RkYxQlx1NTQwQ1x1NEUwMFx1NjVGNlx1NTIzQlx1NTNFQVx1NTNEMVx1NEUwMFx1NkIyMVx1OEJGN1x1NkM0Mlx1RkYwOVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1OEJCRlx1OTVFRVx1NEVFNFx1NzI0Q1x1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIGxvZ2luKCk6IFByb21pc2U8c3RyaW5nPiB7XHJcbiAgICBjb25zdCBwdyA9IHBhc3N3b3JkKClcclxuICAgIGlmICh0b2tlbiAmJiB0b2tlblBhc3N3b3JkID09PSBwdyAmJiBEYXRlLm5vdygpIC0gdG9rZW5BdCA8IFRPS0VOX1RUTCkgcmV0dXJuIHRva2VuXHJcbiAgICBpZiAoIXB3KSB0aHJvdyBuZXcgU25vd0x1bWFXZWJVaUVycm9yKCdcdThGRDhcdTZDQTFcdTYyRkZcdTUyMzAgU25vd0x1bWEgXHU2M0E3XHU1MjM2XHU1M0YwXHU1QkM2XHU3ODAxJywgeyBjb2RlOiAnbm8tcGFzc3dvcmQnIH0pXHJcbiAgICBjb25zdCBibG9jayA9IGFjdGl2ZUJsb2NrKHB3KVxyXG4gICAgaWYgKGJsb2NrKSB7XHJcbiAgICAgIGNvbnN0IHdhaXQgPSBibG9jay51bnRpbCA9PT0gSW5maW5pdHkgPyAwIDogTWF0aC5tYXgoMSwgTWF0aC5jZWlsKChibG9jay51bnRpbCAtIERhdGUubm93KCkpIC8gMTAwMCkpXHJcbiAgICAgIGNvbnN0IG1lc3NhZ2UgPSBibG9jay5jb2RlID09PSAnbG9ja2VkJyAmJiB3YWl0ID8gYFx1NzY3Qlx1NUY1NVx1NUMxRFx1OEJENVx1OEZDN1x1NTkxQVx1RkYwQ1x1OEJGNyAke3dhaXR9IFx1NzlEMlx1NTQwRVx1OTFDRFx1OEJENWAgOiBibG9jay5tZXNzYWdlXHJcbiAgICAgIHRocm93IG5ldyBTbm93THVtYVdlYlVpRXJyb3IobWVzc2FnZSwgeyBjb2RlOiBibG9jay5jb2RlIH0pXHJcbiAgICB9XHJcbiAgICBpZiAoIWluZmxpZ2h0KSB7XHJcbiAgICAgIGluZmxpZ2h0ID0gZG9Mb2dpbihwdykuZmluYWxseSgoKSA9PiB7XHJcbiAgICAgICAgaW5mbGlnaHQgPSBudWxsXHJcbiAgICAgIH0pXHJcbiAgICB9XHJcbiAgICByZXR1cm4gaW5mbGlnaHRcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1OEMwM1x1NEUwMFx1NEUyQVx1NjNBN1x1NTIzNlx1NTNGMFx1NjNBNVx1NTNFM1x1MzAwMlxyXG4gICAqIEBwYXJhbSBwYXRoIFx1NzZGOFx1NUJGOVx1OERFRlx1NUY4NFx1RkYwQ1x1NEY4Qlx1NTk4MiAvYXBpL3Byb2Nlc3Nlc1x1MzAwMlxyXG4gICAqIEBwYXJhbSBpbml0IFx1OEJGN1x1NkM0Mlx1NTNDMlx1NjU3MFx1MzAwMlxyXG4gICAqIEBwYXJhbSBhdXRoIFx1NjYyRlx1NTQyNlx1NUUyNiB0b2tlblx1RkYwOFx1NzY3Qlx1NUY1NVx1MzAwMVx1NzJCNlx1NjAwMVx1NjNBNVx1NTNFM1x1NEUwRFx1OTcwMFx1ODk4MVx1RkYwOVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1ODlFM1x1Njc5MFx1NTQwRVx1NzY4NFx1NTRDRFx1NUU5NFx1NEY1M1x1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIGFwaTxUPihwYXRoOiBzdHJpbmcsIGluaXQ6IHsgbWV0aG9kPzogc3RyaW5nOyBib2R5PzogdW5rbm93biB9ID0ge30sIGF1dGggPSB0cnVlKTogUHJvbWlzZTxUPiB7XHJcbiAgICBjb25zdCBoZWFkZXJzOiBSZWNvcmQ8c3RyaW5nLCBzdHJpbmc+ID0geyAnY29udGVudC10eXBlJzogJ2FwcGxpY2F0aW9uL2pzb24nIH1cclxuICAgIGlmIChhdXRoKSBoZWFkZXJzWyd4LXNub3dsdW1hLXRva2VuJ10gPSBhd2FpdCBsb2dpbigpXHJcbiAgICBsZXQgcmVzcG9uc2U6IFJlc3BvbnNlXHJcbiAgICB0cnkge1xyXG4gICAgICByZXNwb25zZSA9IGF3YWl0IGZldGNoKGJhc2UoKSArIHBhdGgsIHtcclxuICAgICAgICBtZXRob2Q6IGluaXQubWV0aG9kID8/ICdHRVQnLFxyXG4gICAgICAgIGhlYWRlcnMsXHJcbiAgICAgICAgYm9keTogaW5pdC5ib2R5ID09PSB1bmRlZmluZWQgPyB1bmRlZmluZWQgOiBKU09OLnN0cmluZ2lmeShpbml0LmJvZHkpLFxyXG4gICAgICAgIHNpZ25hbDogQWJvcnRTaWduYWwudGltZW91dCgyMDAwMCksXHJcbiAgICAgIH0pXHJcbiAgICB9IGNhdGNoIChlcnJvcikge1xyXG4gICAgICB0aHJvdyBuZXcgU25vd0x1bWFXZWJVaUVycm9yKGBcdThGREVcdTRFMERcdTRFMEEgU25vd0x1bWEgXHU2M0E3XHU1MjM2XHU1M0YwXHVGRjA4JHtiYXNlKCl9XHVGRjA5XHVGRjFBJHsoZXJyb3IgYXMgRXJyb3IpLm1lc3NhZ2V9YCwge1xyXG4gICAgICAgIGNvZGU6ICdvZmZsaW5lJyxcclxuICAgICAgfSlcclxuICAgIH1cclxuICAgIGNvbnN0IGJvZHkgPSAoYXdhaXQgcmVzcG9uc2UuanNvbigpLmNhdGNoKCgpID0+ICh7fSkpKSBhcyBUICYgeyBtZXNzYWdlPzogc3RyaW5nIH1cclxuICAgIGlmIChyZXNwb25zZS5zdGF0dXMgPT09IDQwMSAmJiBhdXRoKSB7XHJcbiAgICAgIC8vIHRva2VuIFx1OEZDN1x1NjcxRiAvIFNub3dMdW1hIFx1OTFDRFx1NTQyRlx1RkYxQVx1NTNFQVx1NkUwNSB0b2tlblx1RkYwQ1x1NEUwQlx1NkIyMVx1NjRDRFx1NEY1Q1x1NEYxQVx1OTFDRFx1NjVCMFx1NzY3Qlx1NUY1NVx1NEUwMFx1NkIyMVxyXG4gICAgICB0b2tlbiA9ICcnXHJcbiAgICAgIGxhc3QgPSB7IG9rOiBmYWxzZSwgbWVzc2FnZTogJ1x1NjNBN1x1NTIzNlx1NTNGMFx1NzY3Qlx1NUY1NVx1NURGMlx1NTkzMVx1NjU0OFx1RkYwQ1x1NEUwQlx1NkIyMVx1NjRDRFx1NEY1Q1x1NEYxQVx1ODFFQVx1NTJBOFx1OTFDRFx1NjVCMFx1NzY3Qlx1NUY1NScsIGNvZGU6ICdzdGFsZScgfVxyXG4gICAgfVxyXG4gICAgaWYgKCFyZXNwb25zZS5vaykge1xyXG4gICAgICB0aHJvdyBuZXcgU25vd0x1bWFXZWJVaUVycm9yKGJvZHk/Lm1lc3NhZ2UgfHwgYFNub3dMdW1hIFx1NjNBN1x1NTIzNlx1NTNGMFx1OEZENFx1NTZERSBIVFRQICR7cmVzcG9uc2Uuc3RhdHVzfWAsIHtcclxuICAgICAgICBzdGF0dXM6IHJlc3BvbnNlLnN0YXR1cyxcclxuICAgICAgICBjb2RlOiByZXNwb25zZS5zdGF0dXMgPT09IDQwMSA/ICd1bmF1dGhvcml6ZWQnIDogJycsXHJcbiAgICAgIH0pXHJcbiAgICB9XHJcbiAgICByZXR1cm4gYm9keVxyXG4gIH1cclxuXHJcbiAgcmV0dXJuIHtcclxuICAgIGJhc2UsXHJcbiAgICBsb2dpbixcclxuICAgIGxvZ2luU3RhdGUoKTogeyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nOyBjb2RlOiBzdHJpbmcgfSB7XHJcbiAgICAgIC8vIFx1NTFCN1x1NTM3NFx1NEUyRFx1NzY4NFx1NzlEMlx1NjU3MFx1ODk4MVx1NzNCMFx1N0I5N1x1RkYwQ1x1OTc2Mlx1Njc3Rlx1NkJDRiAyIFx1NzlEMlx1OEY2RVx1OEJFMlx1NjI0RFx1ODBGRFx1NzcwQlx1NTIzMFx1NTAxMlx1OEJBMVx1NjVGNlx1NTcyOFx1OEQ3MFxyXG4gICAgICBjb25zdCBibG9jayA9IGFjdGl2ZUJsb2NrKHBhc3N3b3JkKCkpXHJcbiAgICAgIGlmIChibG9jayAmJiBibG9jay5jb2RlID09PSAnbG9ja2VkJykge1xyXG4gICAgICAgIGNvbnN0IHdhaXQgPSBNYXRoLm1heCgxLCBNYXRoLmNlaWwoKGJsb2NrLnVudGlsIC0gRGF0ZS5ub3coKSkgLyAxMDAwKSlcclxuICAgICAgICByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6IGBcdTc2N0JcdTVGNTVcdTVDMURcdThCRDVcdThGQzdcdTU5MUFcdUZGMENcdThCRjcgJHt3YWl0fSBcdTc5RDJcdTU0MEVcdTkxQ0RcdThCRDVgLCBjb2RlOiAnbG9ja2VkJyB9XHJcbiAgICAgIH1cclxuICAgICAgcmV0dXJuIHsgLi4ubGFzdCB9XHJcbiAgICB9LFxyXG4gICAgYXN5bmMgcnVubmluZygpOiBQcm9taXNlPGJvb2xlYW4+IHtcclxuICAgICAgdHJ5IHtcclxuICAgICAgICBjb25zdCByZXNwb25zZSA9IGF3YWl0IGZldGNoKGAke2Jhc2UoKX0vYXBpL3N0YXR1c2AsIHsgc2lnbmFsOiBBYm9ydFNpZ25hbC50aW1lb3V0KDMwMDApIH0pXHJcbiAgICAgICAgcmV0dXJuIHJlc3BvbnNlLnN0YXR1cyA+IDBcclxuICAgICAgfSBjYXRjaCB7XHJcbiAgICAgICAgcmV0dXJuIGZhbHNlXHJcbiAgICAgIH1cclxuICAgIH0sXHJcbiAgICBoYXNUb2tlbigpOiBib29sZWFuIHtcclxuICAgICAgcmV0dXJuIEJvb2xlYW4odG9rZW4gJiYgdG9rZW5QYXNzd29yZCA9PT0gcGFzc3dvcmQoKSAmJiBEYXRlLm5vdygpIC0gdG9rZW5BdCA8IFRPS0VOX1RUTClcclxuICAgIH0sXHJcbiAgICBhc3luYyBwcm9jZXNzZXMoKTogUHJvbWlzZTxTbm93THVtYVByb2Nlc3NbXT4ge1xyXG4gICAgICBjb25zdCBib2R5ID0gYXdhaXQgYXBpPHsgbGlzdD86IHVua25vd25bXSB9PignL2FwaS9wcm9jZXNzZXMnKVxyXG4gICAgICBjb25zdCBsaXN0ID0gQXJyYXkuaXNBcnJheShib2R5Lmxpc3QpID8gYm9keS5saXN0IDogW11cclxuICAgICAgcmV0dXJuIGxpc3QubWFwKHRvUHJvY2VzcykuZmlsdGVyKChpdGVtKTogaXRlbSBpcyBTbm93THVtYVByb2Nlc3MgPT4gaXRlbSAhPT0gbnVsbClcclxuICAgIH0sXHJcbiAgICAvKipcclxuICAgICAqIFx1OEJBOSBTbm93THVtYSBcdTkxQ0RcdTY1QjBcdTYzQTJcdTZENEJcdTY3RDBcdTRFMkFcdThGREJcdTdBMEJcdTc2N0JcdTVGNTVcdTc2ODRcdThEMjZcdTUzRjdcdUZGMDhcdTRGMUFcdTVGM0FcdTUyMzZcdTRGNUNcdTVFOUZcdTVCODNcdTc2ODRcdThEMjZcdTUzRjdcdTdGMTNcdTVCNThcdUZGMDlcdTMwMDJcclxuICAgICAqIEBwYXJhbSBwaWQgXHU4RkRCXHU3QTBCXHU1M0Y3XHUzMDAyXHJcbiAgICAgKiBAcmV0dXJucyBcdTY3MDBcdTY1QjBcdThGREJcdTdBMEJcdTRGRTFcdTYwNkZcdUZGMUJcdTYzQTdcdTUyMzZcdTUzRjBcdTZDQTFcdTdFRDlcdTU2REVcdTY3NjVcdTY1RjZcdTY2MkYgbnVsbFx1MzAwMlxyXG4gICAgICovXHJcbiAgICBhc3luYyByZWZyZXNoUHJvY2VzcyhwaWQ6IG51bWJlcik6IFByb21pc2U8U25vd0x1bWFQcm9jZXNzIHwgbnVsbD4ge1xyXG4gICAgICBjb25zdCBib2R5ID0gYXdhaXQgYXBpPHsgc3VjY2Vzcz86IGJvb2xlYW47IHByb2Nlc3M/OiB1bmtub3duIH0+KCcvYXBpL3Byb2Nlc3Nlcy8nICsgcGlkICsgJy9yZWZyZXNoJywge1xyXG4gICAgICAgIG1ldGhvZDogJ1BPU1QnLFxyXG4gICAgICB9KVxyXG4gICAgICByZXR1cm4gYm9keS5zdWNjZXNzID09PSB0cnVlID8gdG9Qcm9jZXNzKGJvZHkucHJvY2VzcykgOiBudWxsXHJcbiAgICB9LFxyXG4gICAgYXN5bmMgbG9hZChwaWQ6IG51bWJlcik6IFByb21pc2U8eyBvazogYm9vbGVhbjsgbWVzc2FnZTogc3RyaW5nIH0+IHtcclxuICAgICAgY29uc3QgYm9keSA9IGF3YWl0IGFwaTx7IHN1Y2Nlc3M/OiBib29sZWFuOyBtZXNzYWdlPzogc3RyaW5nIH0+KGAvYXBpL3Byb2Nlc3Nlcy8ke3BpZH0vbG9hZGAsIHsgbWV0aG9kOiAnUE9TVCcgfSlcclxuICAgICAgcmV0dXJuIHsgb2s6IGJvZHkuc3VjY2VzcyA9PT0gdHJ1ZSwgbWVzc2FnZTogYm9keS5tZXNzYWdlIHx8IChib2R5LnN1Y2Nlc3MgPyAnJyA6ICdcdTZDRThcdTUxNjVcdTU5MzFcdThEMjUnKSB9XHJcbiAgICB9LFxyXG4gICAgYXN5bmMgdW5sb2FkKHBpZDogbnVtYmVyKTogUHJvbWlzZTx7IG9rOiBib29sZWFuOyBtZXNzYWdlOiBzdHJpbmcgfT4ge1xyXG4gICAgICBjb25zdCBib2R5ID0gYXdhaXQgYXBpPHsgc3VjY2Vzcz86IGJvb2xlYW47IG1lc3NhZ2U/OiBzdHJpbmcgfT4oYC9hcGkvcHJvY2Vzc2VzLyR7cGlkfS91bmxvYWRgLCB7XHJcbiAgICAgICAgbWV0aG9kOiAnUE9TVCcsXHJcbiAgICAgIH0pXHJcbiAgICAgIHJldHVybiB7IG9rOiBib2R5LnN1Y2Nlc3MgPT09IHRydWUsIG1lc3NhZ2U6IGJvZHkubWVzc2FnZSB8fCAoYm9keS5zdWNjZXNzID8gJycgOiAnXHU2NEE0XHU5NTAwXHU1OTMxXHU4RDI1JykgfVxyXG4gICAgfSxcclxuICAgIHJlc2V0VG9rZW4oKTogdm9pZCB7XHJcbiAgICAgIHRva2VuID0gJydcclxuICAgICAgdG9rZW5BdCA9IDBcclxuICAgICAgdG9rZW5QYXNzd29yZCA9ICcnXHJcbiAgICAgIGJsb2NrZWQgPSBudWxsXHJcbiAgICAgIGxhc3QgPSB7XHJcbiAgICAgICAgb2s6IGZhbHNlLFxyXG4gICAgICAgIG1lc3NhZ2U6ICdcdThGRDhcdTZDQTFcdTlBOENcdThCQzFcdTYzQTdcdTUyMzZcdTUzRjBcdTc2N0JcdTVGNTVcdUZGMUJcdTcwQjlcdTMwMENcdTYzQTVcdTUxNjVcdTMwMERcdTYyMTZcdTMwMENcdTc3MEJcdTc3MEJcdTY3MDlcdTU0RUFcdTRFOUIgUVEgXHU4RkRCXHU3QTBCXHUzMDBEXHU2NUY2XHU2MjREXHU0RjFBXHU3NjdCXHU1RjU1JyxcclxuICAgICAgICBjb2RlOiAndW5rbm93bicsXHJcbiAgICAgIH1cclxuICAgIH0sXHJcbiAgfVxyXG59XHJcbiIsICIvLyBMdW1hIFx1MDBCNyBcdTk3NjJcdTY3N0YgSFRUUCBcdTVDNDJcdUZGMUFcdTYyOEEgL2x1bWEvYXBpLyogXHU3Njg0XHU4REVGXHU3NTMxXHU2MzAyXHU1MjMwXHU1QkJGXHU0RTNCIHdlYlNlcnZlciBcdTRFMEFcdTMwMDJcclxuLy9cclxuLy8gXHU1MjA2XHU1QzQyXHVGRjFBXHU4RkQ5XHU5MUNDXHU1M0VBXHU1MDVBXHUzMDBDSFRUUCBcdThCRURcdTRFNDlcdTMwMERcdTIwMTRcdTIwMTRcdThCRkJcdThCRjdcdTZDNDJcdTRGNTNcdTMwMDFcdTYyRkMgSlNPTiBcdTU0Q0RcdTVFOTRcdTMwMDFcdTUzMDVcdTVGMDJcdTVFMzhcdTMwMDFcdTg5RTNcdTY3OTBcdTY3RTVcdThCRTJcdTUzQzJcdTY1NzBcdUZGMUJcclxuLy8gXHU0RTFBXHU1MkExXHU1MjI0XHU2NUFEXHU4RjZDXHU1M0QxXHU3RUQ5IGhvc3QvY29udHJvbC50c1x1RkYwOFNub3dMdW1hIFx1NjNBN1x1NTIzNlx1OTc2Mlx1RkYwOVx1NEUwRSBzdG9yZS9ydW50aW1lLnRzXHVGRjA4XHU2MTFGXHU3N0U1XHU1QzQyXHVGRjA5XHUzMDAyXHJcbi8vIFx1NjI0MFx1NEVFNVx1NTJBMFx1NEUwMFx1Njc2MVx1NjVCMFx1NjNBNVx1NTNFM1x1NjVGNlx1RkYwQ1x1NTNFQVx1OTcwMFx1ODk4MVx1NTcyOCBjb250cm9sIC8gcnVudGltZSBcdTUyQTBcdTRFMDBcdTRFMkFcdTY1QjlcdTZDRDVcdTMwMDJcclxuXHJcbmltcG9ydCB0eXBlIHsgRGlzcG9zYWJsZSwgSHR0cFJlcXVlc3QsIEh0dHBSZXNwb25zZSwgV2ViU2VydmVyU2VydmljZSB9IGZyb20gJy4uL3R5cGVzL2hvc3QtY29udGV4dC5qcydcclxuaW1wb3J0IHsgcmVkYWN0IH0gZnJvbSAnLi4vY29yZS9yZWRhY3QuanMnXHJcbmltcG9ydCB0eXBlIHsgRmVlZFJ1bnRpbWUgfSBmcm9tICcuLi9zdG9yZS9ydW50aW1lLmpzJ1xyXG5pbXBvcnQgdHlwZSB7IEx1bWFDb250cm9sIH0gZnJvbSAnLi9jb250cm9sLmpzJ1xyXG5cclxuLyoqIFx1NEUwMFx1Njc2MVx1OERFRlx1NzUzMVx1NzY4NFx1NTkwNFx1NzQwNlx1NTFGRFx1NjU3MFx1RkYxQVx1OEZENFx1NTZERVx1NzY4NFx1NUJGOVx1OEM2MVx1NEYxQVx1ODhBQlx1NUU4Rlx1NTIxN1x1NTMxNlx1NjIxMCBKU09OXHUzMDAyICovXHJcbnR5cGUgSGFuZGxlciA9IChyZXE6IEh0dHBSZXF1ZXN0LCByZXM6IEh0dHBSZXNwb25zZSkgPT4gdW5rbm93biB8IFByb21pc2U8dW5rbm93bj5cclxuXHJcbi8qKiBcdTZDRThcdTUxOENcdThERUZcdTc1MzFcdTk3MDBcdTg5ODFcdTc2ODRcdTRGOURcdThENTZcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBSZWdpc3RlclJvdXRlc09wdGlvbnMge1xyXG4gIC8qKiBcdTVCQkZcdTRFM0JcdTYzRDBcdTRGOUJcdTc2ODRcdTk3NjJcdTY3N0YgSFRUUCBcdTY3MERcdTUyQTFcdTMwMDIgKi9cclxuICB3ZWJTZXJ2ZXI6IFdlYlNlcnZlclNlcnZpY2VcclxuICAvKiogXHU1QkJGXHU0RTNCXHU3NTFGXHU1NDdEXHU1NDY4XHU2NzFGXHU2Q0U4XHU1MThDXHU1NjY4XHVGRjA4Y3R4LmVmZmVjdFx1RkYwOVx1RkYwQ1x1NzUyOFx1Njc2NVx1NTcyOFx1NjNEMlx1NEVGNlx1NTM3OFx1OEY3RFx1NjVGNlx1NjQ1OFx1NjM4OVx1OERFRlx1NzUzMVx1MzAwMiAqL1xyXG4gIGVmZmVjdChpbnN0YWxsOiAoKSA9PiBEaXNwb3NhYmxlIHwgdm9pZCwgbGFiZWw/OiBzdHJpbmcpOiB2b2lkXHJcbiAgLyoqIFx1NjNBNVx1NTNFM1x1NTI0RFx1N0YwMFx1RkYwQ1x1NEY4Qlx1NTk4MiAvbHVtYS9hcGlcdTMwMDIgKi9cclxuICBwcmVmaXg6IHN0cmluZ1xyXG4gIC8qKiBcdThGREVcdTYzQTVcdTYzQTdcdTUyMzZcdTk3NjJcdTMwMDIgKi9cclxuICBjb250cm9sOiBMdW1hQ29udHJvbFxyXG4gIC8qKiBcdTYxMUZcdTc3RTVcdTVDNDJcdThGRDBcdTg4NENcdTY1RjZcdUZGMDhcdTY3NDNcdTk2NTAgLyBcdTVCNThcdTUwQTggLyBcdTU2REVcdTg4NjUgLyBcdTZFMDVcdTk2NjRcdUZGMDlcdTMwMDIgKi9cclxuICBydW50aW1lOiBGZWVkUnVudGltZVxyXG59XHJcblxyXG4vKipcclxuICogXHU2Q0U4XHU1MThDXHU1MTY4XHU5MEU4XHU5NzYyXHU2NzdGXHU2M0E1XHU1M0UzXHUzMDAyXHJcbiAqIEBwYXJhbSBvcHRpb25zIFx1ODlDMSBSZWdpc3RlclJvdXRlc09wdGlvbnNcdTMwMDJcclxuICogQHJldHVybnMgXHU2NUUwXHVGRjA4XHU4REVGXHU3NTMxXHU5NjhGXHU2M0QyXHU0RUY2XHU3NTFGXHU1NDdEXHU1NDY4XHU2NzFGXHU4MUVBXHU1MkE4XHU2Q0U4XHU5NTAwXHVGRjA5XHUzMDAyXHJcbiAqL1xyXG5leHBvcnQgZnVuY3Rpb24gcmVnaXN0ZXJSb3V0ZXMob3B0aW9uczogUmVnaXN0ZXJSb3V0ZXNPcHRpb25zKTogdm9pZCB7XHJcbiAgY29uc3QgeyB3ZWJTZXJ2ZXIsIGVmZmVjdCwgcHJlZml4LCBjb250cm9sLCBydW50aW1lIH0gPSBvcHRpb25zXHJcblxyXG4gIC8qKlxyXG4gICAqIFx1OEZENFx1NTZERSBKU09OIFx1NTRDRFx1NUU5NFx1MzAwMlxyXG4gICAqIEBwYXJhbSByZXMgXHU1NENEXHU1RTk0XHU1QkY5XHU4QzYxXHUzMDAyXHJcbiAgICogQHBhcmFtIGNvZGUgSFRUUCBcdTcyQjZcdTYwMDFcdTc4MDFcdTMwMDJcclxuICAgKiBAcGFyYW0gYm9keSBcdTU0Q0RcdTVFOTRcdTRGNTNcdUZGMDhcdTgxRUFcdTUyQTggSlNPTiBcdTVFOEZcdTUyMTdcdTUzMTZcdUZGMDlcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBzZW5kKHJlczogSHR0cFJlc3BvbnNlLCBjb2RlOiBudW1iZXIsIGJvZHk6IHVua25vd24pOiB2b2lkIHtcclxuICAgIHRyeSB7XHJcbiAgICAgIHJlcy5zdGF0dXNDb2RlID0gY29kZVxyXG4gICAgICByZXMuc2V0SGVhZGVyPy4oJ2NvbnRlbnQtdHlwZScsICdhcHBsaWNhdGlvbi9qc29uOyBjaGFyc2V0PXV0Zi04JylcclxuICAgICAgcmVzLnNldEhlYWRlcj8uKCdjYWNoZS1jb250cm9sJywgJ25vLXN0b3JlJylcclxuICAgICAgcmVzLmVuZD8uKEpTT04uc3RyaW5naWZ5KGJvZHkpKVxyXG4gICAgfSBjYXRjaCB7XHJcbiAgICAgIC8vIFx1OEZERVx1NjNBNVx1NURGMlx1N0VDRlx1NjVBRFx1NEU4Nlx1RkYwQ1x1NTE5OVx1NEUwRFx1OEZEQlx1NTNCQlx1NUMzMVx1N0I5N1x1NEU4NlxyXG4gICAgfVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU4QkZCXHU1QjhDXHU2NTc0XHU0RTJBXHU4QkY3XHU2QzQyXHU0RjUzXHU1RTc2XHU4OUUzXHU2NzkwXHU2MjEwIEpTT05cdUZGMUJcdTg5RTNcdTY3OTBcdTU5MzFcdThEMjVcdTdFRDlcdTdBN0FcdTVCRjlcdThDNjFcdTMwMDJcclxuICAgKiBAcGFyYW0gcmVxIFx1OEJGN1x1NkM0Mlx1NUJGOVx1OEM2MVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1ODlFM1x1Njc5MFx1N0VEM1x1Njc5Q1x1MzAwMlxyXG4gICAqL1xyXG4gIGFzeW5jIGZ1bmN0aW9uIHJlYWRCb2R5KHJlcTogSHR0cFJlcXVlc3QpOiBQcm9taXNlPHVua25vd24+IHtcclxuICAgIGxldCB0ZXh0ID0gJydcclxuICAgIHRyeSB7XHJcbiAgICAgIGZvciBhd2FpdCAoY29uc3QgY2h1bmsgb2YgcmVxKSB0ZXh0ICs9IHR5cGVvZiBjaHVuayA9PT0gJ3N0cmluZycgPyBjaHVuayA6IEJ1ZmZlci5mcm9tKGNodW5rKS50b1N0cmluZygndXRmOCcpXHJcbiAgICB9IGNhdGNoIHtcclxuICAgICAgcmV0dXJuIHt9XHJcbiAgICB9XHJcbiAgICB0cnkge1xyXG4gICAgICByZXR1cm4gSlNPTi5wYXJzZSh0ZXh0IHx8ICd7fScpIGFzIHVua25vd25cclxuICAgIH0gY2F0Y2gge1xyXG4gICAgICByZXR1cm4ge31cclxuICAgIH1cclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NEVDRVx1OEJGN1x1NkM0Mlx1NEY1M1x1OTFDQ1x1NTNENlx1OEZEQlx1N0EwQlx1NTNGN1x1RkYxQlx1NkNBMVx1N0VEOVx1NjIxNlx1NEUwRFx1NjYyRlx1NkI2M1x1NjU3NFx1NjU3MFx1NUMzMVx1OEZENFx1NTZERSB1bmRlZmluZWRcdTMwMDJcclxuICAgKiBAcGFyYW0gYm9keSBcdTg5RTNcdTY3OTBcdTU0MEVcdTc2ODRcdThCRjdcdTZDNDJcdTRGNTNcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTU0MDhcdTZDRDVcdTc2ODQgcGlkIFx1NjIxNiB1bmRlZmluZWRcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBwaWRPZihib2R5OiB1bmtub3duKTogbnVtYmVyIHwgdW5kZWZpbmVkIHtcclxuICAgIGNvbnN0IHNyYyA9IGJvZHkgJiYgdHlwZW9mIGJvZHkgPT09ICdvYmplY3QnID8gKGJvZHkgYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj4pIDoge31cclxuICAgIGNvbnN0IHZhbHVlID0gdHlwZW9mIHNyYy5waWQgPT09ICdudW1iZXInID8gc3JjLnBpZCA6IE51bWJlcihzcmMucGlkKVxyXG4gICAgcmV0dXJuIE51bWJlci5pc0ludGVnZXIodmFsdWUpICYmIHZhbHVlID4gMCA/IHZhbHVlIDogdW5kZWZpbmVkXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTYyNjdcdTg4NENcdTU5MDRcdTc0MDZcdTUxRkRcdTY1NzBcdTVFNzZcdTYyOEFcdTdFRDNcdTY3OUNcdTUxOTlcdTYyMTAgSlNPTlx1RkYxQlx1NUYwMlx1NUUzOFx1NEU1Rlx1NTMwNVx1NjIxMCAyMDAgKyBvazpmYWxzZVx1RkYwOFx1OTc2Mlx1Njc3Rlx1N0VERlx1NEUwMFx1NTkwNFx1NzQwNlx1RkYwOVx1MzAwMlxyXG4gICAqIEBwYXJhbSByZXMgXHU1NENEXHU1RTk0XHU1QkY5XHU4QzYxXHUzMDAyXHJcbiAgICogQHBhcmFtIGhhbmRsZXIgXHU1OTA0XHU3NDA2XHU1MUZEXHU2NTcwXHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICovXHJcbiAgYXN5bmMgZnVuY3Rpb24gYW5zd2VyKHJlczogSHR0cFJlc3BvbnNlLCBoYW5kbGVyOiAoKSA9PiB1bmtub3duIHwgUHJvbWlzZTx1bmtub3duPik6IFByb21pc2U8dm9pZD4ge1xyXG4gICAgdHJ5IHtcclxuICAgICAgY29uc3QgcmVzdWx0ID0gYXdhaXQgaGFuZGxlcigpXHJcbiAgICAgIGlmIChyZXN1bHQgIT09IHVuZGVmaW5lZCkgc2VuZChyZXMsIDIwMCwgcmVzdWx0KVxyXG4gICAgfSBjYXRjaCAoZXJyb3IpIHtcclxuICAgICAgc2VuZChyZXMsIDIwMCwgeyBvazogZmFsc2UsIG1lc3NhZ2U6IHJlZGFjdCgoZXJyb3IgYXMgRXJyb3IpPy5tZXNzYWdlID8/IFN0cmluZyhlcnJvcikpIH0pXHJcbiAgICB9XHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTZDRThcdTUxOENcdTRFMDBcdTY3NjFcdTdDQkVcdTc4NkVcdThERUZcdTVGODRcdTc2ODRcdTk3NjJcdTY3N0ZcdTYzQTVcdTUzRTNcdUZGMENcdTYzRDJcdTRFRjZcdTUzNzhcdThGN0RcdTY1RjZcdTgxRUFcdTUyQThcdTY0NThcdTYzODlcdTMwMDJcclxuICAgKiBAcGFyYW0gcGF0aCBcdTc2RjhcdTVCRjkgcHJlZml4IFx1NzY4NFx1OERFRlx1NUY4NFx1MzAwMlxyXG4gICAqIEBwYXJhbSBoYW5kbGVyIFx1NTkwNFx1NzQwNlx1NTFGRFx1NjU3MFx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIHJvdXRlKHBhdGg6IHN0cmluZywgaGFuZGxlcjogSGFuZGxlcik6IHZvaWQge1xyXG4gICAgZWZmZWN0KFxyXG4gICAgICAoKSA9PlxyXG4gICAgICAgIHdlYlNlcnZlci5yZWdpc3Rlcih7XHJcbiAgICAgICAgICBraW5kOiAnZXhhY3QnLFxyXG4gICAgICAgICAgcGF0aDogcHJlZml4ICsgcGF0aCxcclxuICAgICAgICAgIGhhbmRsZXI6IChyZXEsIHJlcykgPT4ge1xyXG4gICAgICAgICAgICB2b2lkIGFuc3dlcihyZXMsICgpID0+IGhhbmRsZXIocmVxLCByZXMpKVxyXG4gICAgICAgICAgfSxcclxuICAgICAgICB9KSxcclxuICAgICAgYGx1bWE6IFx1OERFRlx1NzUzMSAke3BhdGh9YCxcclxuICAgIClcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NEVDRVx1NjdFNVx1OEJFMlx1NEUzMlx1OTFDQ1x1NTNENlx1NjVFNVx1NUZEN1x1Njc2MVx1NjU3MFx1RkYwODFcdTIwMTM1MDBcdUZGMENcdTlFRDhcdThCQTQgMjAwXHVGRjA5XHUzMDAyXHJcbiAgICogQHBhcmFtIHJlcSBcdThCRjdcdTZDNDJcdTVCRjlcdThDNjFcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTU0MDhcdTZDRDVcdTY3NjFcdTY1NzBcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBsb2dMaW1pdChyZXE6IEh0dHBSZXF1ZXN0KTogbnVtYmVyIHtcclxuICAgIHRyeSB7XHJcbiAgICAgIGNvbnN0IHF1ZXJ5ID0gbmV3IFVSTChyZXEudXJsID8/ICcvJywgJ2h0dHA6Ly94Jykuc2VhcmNoUGFyYW1zLmdldCgnbGltaXQnKVxyXG4gICAgICBpZiAocXVlcnkpIHJldHVybiBNYXRoLm1heCgxLCBNYXRoLm1pbig1MDAsIE51bWJlcihxdWVyeSkgfHwgMjAwKSlcclxuICAgIH0gY2F0Y2gge1xyXG4gICAgICAvLyBVUkwgXHU0RTBEXHU1NDA4XHU2Q0Q1XHU1QzMxXHU3NTI4XHU5RUQ4XHU4QkE0XHU2NzYxXHU2NTcwXHJcbiAgICB9XHJcbiAgICByZXR1cm4gMjAwXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTZDRThcdTUxOENcdTRFMDBcdTY3NjFcdTVFMjZcdTRGMUFcdThCREQgaWQgXHU3Njg0XHU5NzYyXHU2NzdGXHU2M0E1XHU1M0UzXHVGRjA4XHU4REVGXHU1Rjg0XHU1RjYyXHU1OTgyIC9hY2Nlc3MvOmNoYXRJZFx1RkYwOVx1RkYwQ1x1NjNEMlx1NEVGNlx1NTM3OFx1OEY3RFx1NjVGNlx1ODFFQVx1NTJBOFx1NjQ1OFx1NjM4OVx1MzAwMlxyXG4gICAqIHdlYlNlcnZlciBcdTUzRUFcdThCQTQgZXhhY3QgLyBwcmVmaXggXHU0RTI0XHU3OUNEXHU1MzM5XHU5MTREXHVGRjBDXHU0RTE0XHU1MjREXHU3RjAwXHU4REVGXHU1Rjg0XHU0RTBEXHU4MEZEXHU1RTI2XHU3RUQzXHU1QzNFXHU2NTlDXHU2NzYwXHVGRjBDXHJcbiAgICogXHU2MjQwXHU0RUU1XHU4RkQ5XHU5MUNDXHU2MzA5XHU2NUUwXHU2NTlDXHU2NzYwXHU1MjREXHU3RjAwXHU2Q0U4XHU1MThDXHVGRjBDXHU1MThEXHU4MUVBXHU1REYxXHU0RUNFIFVSTCBcdTVDM0VcdTZCQjVcdTUzRDZcdTRGMUFcdThCREQgaWRcdTMwMDJcclxuICAgKiBAcGFyYW0gYmFzZSBcdTc2RjhcdTVCRjkgcHJlZml4IFx1NzY4NFx1NTI0RFx1N0YwMFx1RkYwOFx1NEUwRFx1NUUyNlx1N0VEM1x1NUMzRVx1NjU5Q1x1Njc2MFx1RkYwOVx1RkYwQ1x1NEY4Qlx1NTk4MiAvYWNjZXNzXHUzMDAyXHJcbiAgICogQHBhcmFtIGhhbmRsZXIgXHU1OTA0XHU3NDA2XHU1MUZEXHU2NTcwXHVGRjBDXHU3QjJDXHU0RTAwXHU0RTJBXHU1M0MyXHU2NTcwXHU2NjJGXHU4OUUzXHU3ODAxXHU1NDBFXHU3Njg0XHU0RjFBXHU4QkREIGlkXHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gcm91dGVQcmVmaXgoYmFzZTogc3RyaW5nLCBoYW5kbGVyOiAoY2hhdElkOiBzdHJpbmcsIHJlcTogSHR0cFJlcXVlc3QpID0+IHVua25vd24gfCBQcm9taXNlPHVua25vd24+KTogdm9pZCB7XHJcbiAgICBjb25zdCBmdWxsID0gcHJlZml4ICsgYmFzZVxyXG4gICAgZWZmZWN0KFxyXG4gICAgICAoKSA9PlxyXG4gICAgICAgIHdlYlNlcnZlci5yZWdpc3Rlcih7XHJcbiAgICAgICAgICBraW5kOiAncHJlZml4JyxcclxuICAgICAgICAgIHBhdGg6IGZ1bGwsXHJcbiAgICAgICAgICBoYW5kbGVyOiAocmVxLCByZXMpID0+IHtcclxuICAgICAgICAgICAgdm9pZCBhbnN3ZXIocmVzLCAoKSA9PiB7XHJcbiAgICAgICAgICAgICAgY29uc3QgY2hhdElkID0gY2hhdElkRnJvbShyZXEsIGAke2Z1bGx9L2ApXHJcbiAgICAgICAgICAgICAgaWYgKGNoYXRJZCA9PT0gbnVsbCkgcmV0dXJuIHsgb2s6IGZhbHNlLCBtZXNzYWdlOiAnXHU3RjNBXHU1QzExXHU0RjFBXHU4QkREIGlkJyB9XHJcbiAgICAgICAgICAgICAgcmV0dXJuIGhhbmRsZXIoY2hhdElkLCByZXEpXHJcbiAgICAgICAgICAgIH0pXHJcbiAgICAgICAgICB9LFxyXG4gICAgICAgIH0pLFxyXG4gICAgICBgbHVtYTogXHU4REVGXHU3NTMxICR7YmFzZX0vOmNoYXRJZGAsXHJcbiAgICApXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdTRFQ0UgVVJMIFx1OTFDQ1x1NTNENlx1NTFGQVx1NTI0RFx1N0YwMFx1NTQwRVx1OTc2Mlx1NzY4NFx1NEYxQVx1OEJERCBpZCBcdTVFNzZcdTg5RTNcdTc4MDFcdTMwMDJcclxuICAgKiBAcGFyYW0gcmVxIFx1OEJGN1x1NkM0Mlx1NUJGOVx1OEM2MVx1MzAwMlxyXG4gICAqIEBwYXJhbSBiYXNlIFx1NUI4Q1x1NjU3NFx1NTI0RFx1N0YwMFx1RkYwOFx1NTQyQlx1N0VEM1x1NUMzRVx1NjU5Q1x1Njc2MFx1RkYwOVx1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NEYxQVx1OEJERCBpZFx1RkYxQlx1OERFRlx1NUY4NFx1NEUwRFx1NTMzOVx1OTE0RFx1NjIxNlx1NUMzRVx1NkJCNVx1NEUzQVx1N0E3QVx1NjVGNlx1OEZENFx1NTZERSBudWxsXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gY2hhdElkRnJvbShyZXE6IEh0dHBSZXF1ZXN0LCBiYXNlOiBzdHJpbmcpOiBzdHJpbmcgfCBudWxsIHtcclxuICAgIGNvbnN0IHBhdGggPSAocmVxLnVybCA/PyAnLycpLnNwbGl0KCc/JylbMF0gPz8gJydcclxuICAgIGlmICghcGF0aC5zdGFydHNXaXRoKGJhc2UpKSByZXR1cm4gbnVsbFxyXG4gICAgY29uc3QgcmVzdCA9IHBhdGguc2xpY2UoYmFzZS5sZW5ndGgpXHJcbiAgICBpZiAocmVzdCA9PT0gJycpIHJldHVybiBudWxsXHJcbiAgICB0cnkge1xyXG4gICAgICByZXR1cm4gZGVjb2RlVVJJQ29tcG9uZW50KHJlc3QpXHJcbiAgICB9IGNhdGNoIHtcclxuICAgICAgcmV0dXJuIHJlc3RcclxuICAgIH1cclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NEVDRVx1OEJGN1x1NkM0Mlx1NEY1M1x1OTFDQ1x1NTNENlx1OEJGQlx1NTE5OVx1NUYwMFx1NTE3M1x1RkYxQlx1OTc1RVx1NUUwM1x1NUMxNFx1NTAzQ1x1NEUwMFx1NUY4Qlx1NUZGRFx1NzU2NVx1MzAwMlxyXG4gICAqIEBwYXJhbSBib2R5IFx1ODlFM1x1Njc5MFx1NTQwRVx1NzY4NFx1OEJGN1x1NkM0Mlx1NEY1M1x1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1NTNFQVx1NTQyQlx1NTQwOFx1NkNENVx1NUI1N1x1NkJCNVx1NzY4NFx1ODg2NVx1NEUwMVx1MzAwMlxyXG4gICAqL1xyXG4gIGZ1bmN0aW9uIGFjY2Vzc1BhdGNoKGJvZHk6IHVua25vd24pOiB7IHJlYWQ/OiBib29sZWFuOyB3cml0ZT86IGJvb2xlYW4gfSB7XHJcbiAgICBjb25zdCBzcmMgPSBib2R5ICYmIHR5cGVvZiBib2R5ID09PSAnb2JqZWN0JyA/IChib2R5IGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+KSA6IHt9XHJcbiAgICBjb25zdCBwYXRjaDogeyByZWFkPzogYm9vbGVhbjsgd3JpdGU/OiBib29sZWFuIH0gPSB7fVxyXG4gICAgaWYgKHR5cGVvZiBzcmMucmVhZCA9PT0gJ2Jvb2xlYW4nKSBwYXRjaC5yZWFkID0gc3JjLnJlYWRcclxuICAgIGlmICh0eXBlb2Ygc3JjLndyaXRlID09PSAnYm9vbGVhbicpIHBhdGNoLndyaXRlID0gc3JjLndyaXRlXHJcbiAgICByZXR1cm4gcGF0Y2hcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NEVDRVx1NjdFNVx1OEJFMlx1NEUzMlx1OTFDQ1x1NTNENlx1NEUwMFx1NEUyQVx1NTNDMlx1NjU3MFx1RkYwOFx1NTNENlx1NEUwRFx1NTIzMFx1OEZENFx1NTZERVx1N0E3QVx1NEUzMlx1RkYwOVx1MzAwMlxyXG4gICAqIEBwYXJhbSByZXEgXHU4QkY3XHU2QzQyXHU1QkY5XHU4QzYxXHUzMDAyXHJcbiAgICogQHBhcmFtIG5hbWUgXHU1M0MyXHU2NTcwXHU1NDBEXHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU1M0MyXHU2NTcwXHU1MDNDXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gcXVlcnlWYWx1ZShyZXE6IEh0dHBSZXF1ZXN0LCBuYW1lOiBzdHJpbmcpOiBzdHJpbmcge1xyXG4gICAgdHJ5IHtcclxuICAgICAgcmV0dXJuIG5ldyBVUkwocmVxLnVybCA/PyAnLycsICdodHRwOi8veCcpLnNlYXJjaFBhcmFtcy5nZXQobmFtZSkgPz8gJydcclxuICAgIH0gY2F0Y2gge1xyXG4gICAgICByZXR1cm4gJydcclxuICAgIH1cclxuICB9XHJcblxyXG4gIHJvdXRlKCcvc3RhdHVzJywgKCkgPT4gY29udHJvbC5zdGF0dXMoKSlcclxuXHJcbiAgcm91dGUoJy9jb25maWcnLCBhc3luYyAocmVxKSA9PiB7XHJcbiAgICAvLyBHRVQgXHU4QkZCXHU5MTREXHU3RjZFXHVGRjBDUE9TVCBcdTVCNThcdTkxNERcdTdGNkVcdUZGMDhcdTU0MkIgdG9rZW5cdUZGMENcdTY3MkNcdTY3M0FcdTk3NjJcdTY3N0ZcdTgxRUFcdTVERjFcdTc1MjhcdUZGMDlcclxuICAgIGlmIChyZXEubWV0aG9kICE9PSAnUE9TVCcpIHJldHVybiBjb250cm9sLmNvbmZpZygpXHJcbiAgICByZXR1cm4gY29udHJvbC5zYXZlKGF3YWl0IHJlYWRCb2R5KHJlcSkpXHJcbiAgfSlcclxuXHJcbiAgcm91dGUoJy9sb2dzJywgKHJlcSkgPT4gY29udHJvbC5sb2dzKGxvZ0xpbWl0KHJlcSkpKVxyXG5cclxuICAvLyBcdThDMDNcdThCRDVcdTc1MjhcdUZGMUFcdTZFMDVcdTdBN0FcdTkxNERcdTdGNkVcdTMwMDFcdTY1RTVcdTVGRDdcdTU0OENcdTRGMUFcdThCRERcdTdGMTNcdTVCNThcdTMwMDJcdTUzRUFcdTYzQTVcdTUzRDcgUE9TVFx1RkYwQ1x1OTA3Rlx1NTE0RFx1OEJFRlx1ODlFNlxyXG4gIHJvdXRlKCcvcmVzZXQnLCAocmVxKSA9PiAocmVxLm1ldGhvZCA9PT0gJ1BPU1QnID8gY29udHJvbC5yZXNldCgpIDogeyBvazogZmFsc2UsIG1lc3NhZ2U6ICdcdThCRjdcdTc1MjggUE9TVCBcdTZFMDVcdTdBN0FcdTYzRDJcdTRFRjZcdTY1NzBcdTYzNkUnIH0pKVxyXG5cclxuICAvLyBcdTUzRUFcdTYzQTVcdTUzRDcgUE9TVFx1RkYxQVx1OTA3Rlx1NTE0RCBHRVQgXHU5ODg0XHU1M0Q2IC8gXHU2NjZFXHU5MDFBXHU5NEZFXHU2M0E1XHU4QkVGXHU4OUU2XHVGRjBDXHU5ODdBXHU2MjRCXHU2NTM2XHU3QTg0XHU4REU4XHU3QUQ5XHU4OUU2XHU1M0QxXHU5NzYyXHJcbiAgcm91dGUoJy9sb2dzL29wZW4nLCAocmVxKSA9PlxyXG4gICAgcmVxLm1ldGhvZCA9PT0gJ1BPU1QnID8gY29udHJvbC5vcGVuTG9nc0RpcigpIDogeyBvazogZmFsc2UsIG1lc3NhZ2U6ICdcdThCRjdcdTc1MjggUE9TVCBcdTYyNTNcdTVGMDBcdTY1RTVcdTVGRDdcdTY1ODdcdTRFRjZcdTU5MzknIH0sXHJcbiAgKVxyXG5cclxuICByb3V0ZSgnL3Nub3dsdW1hL2NoZWNrJywgKHJlcSkgPT4ge1xyXG4gICAgbGV0IGRpciA9ICcnXHJcbiAgICB0cnkge1xyXG4gICAgICBkaXIgPSBuZXcgVVJMKHJlcS51cmwgPz8gJy8nLCAnaHR0cDovL3gnKS5zZWFyY2hQYXJhbXMuZ2V0KCdkaXInKSA/PyAnJ1xyXG4gICAgfSBjYXRjaCB7XHJcbiAgICAgIC8vIFVSTCBcdTRFMERcdTU0MDhcdTZDRDVcdTVDMzFcdTYzMDlcdTdBN0FcdTc2RUVcdTVGNTVcdTY4QzBcdTY3RTVcdUZGMDhcdThGRDRcdTU2REVcdTMwMENcdThGRDhcdTZDQTFcdTU4NkJcdTMwMERcdUZGMDlcclxuICAgIH1cclxuICAgIHJldHVybiBjb250cm9sLmNoZWNrRGlyKGRpcilcclxuICB9KVxyXG5cclxuICByb3V0ZSgnL3Nub3dsdW1hL3N0YXJ0JywgYXN5bmMgKCkgPT4ge1xyXG4gICAgY29uc3QgcmVzdWx0ID0gYXdhaXQgY29udHJvbC5zbm93bHVtYVN0YXJ0KClcclxuICAgIC8vIFx1N0Y1MVx1NTE3M1x1NTIxQVx1OEQ3N1x1Njc2NVx1RkYxQVx1NjI4QSBEU0ggXHU1MTczXHU5NUVEXHU2NzFGXHU5NUY0XHU3Njg0XHU2RDg4XHU2MDZGXHU4ODY1XHU0RTAwXHU2QjIxXHVGRjA4XHU1OTMxXHU4RDI1XHU0RTBEXHU4OTgxXHU3RDI3XHVGRjBDXHU0RTBCXHU2QjIxXHU1NDJGXHU1MkE4IC8gXHU5MUNEXHU4RkRFXHU0RjFBXHU1MThEXHU4QkQ1XHVGRjA5XHJcbiAgICBpZiAocmVzdWx0Lm9rKSBydW50aW1lLnN0YXJ0KClcclxuICAgIHJldHVybiByZXN1bHRcclxuICB9KVxyXG5cclxuICByb3V0ZSgnL3Nub3dsdW1hL2F0dGFjaCcsIGFzeW5jIChyZXEpID0+IGNvbnRyb2wuc25vd2x1bWFBdHRhY2gocGlkT2YoYXdhaXQgcmVhZEJvZHkocmVxKSkpKVxyXG4gIHJvdXRlKCcvc25vd2x1bWEvdW5sb2FkJywgYXN5bmMgKHJlcSkgPT4gY29udHJvbC5zbm93bHVtYVVubG9hZChwaWRPZihhd2FpdCByZWFkQm9keShyZXEpKSkpXHJcblxyXG4gIHJvdXRlKCcvc25vd2x1bWEvcHJvY2Vzc2VzJywgKCkgPT4gY29udHJvbC5zbm93bHVtYVByb2Nlc3NlcygpKVxyXG5cclxuICByb3V0ZSgnL3Nub3dsdW1hL3Rlc3Qtc2VuZCcsICgpID0+IGNvbnRyb2wuc25vd2x1bWFUZXN0U2VuZCgpKVxyXG5cclxuICByb3V0ZSgnL3Nub3dsdW1hL3Jlc2V0LXBhc3N3b3JkJywgKCkgPT4gY29udHJvbC5zbm93bHVtYVJlc2V0UGFzc3dvcmQoKSlcclxuXHJcbiAgcm91dGUoJy9zbm93bHVtYS9wYXNzd29yZCcsICgpID0+IGNvbnRyb2wuc25vd2x1bWFQYXNzd29yZCgpKVxyXG5cclxuICAvLyAtLS0tLS0tLS0tIFx1NjExRlx1NzdFNVx1NUM0Mlx1RkYxQVx1NEYxQVx1OEJERFx1Njc0M1x1OTY1MCAvIFx1NTZERVx1ODg2NVx1OEZEQlx1NUVBNiAvIFx1N0YzQVx1NTNFMyAvIFx1NjMwOVx1NEYxQVx1OEJERFx1NkUwNVx1OTY2NCAtLS0tLS0tLS0tXHJcblxyXG4gIHJvdXRlKCcvYWNjZXNzJywgKCkgPT4gKHsgb2s6IHRydWUsIG93bmVyOiBydW50aW1lLmFjY2Vzcy5vd25lckNoYXRJZCgpLCBjaGF0czogcnVudGltZS5hY2Nlc3MubGlzdCgpIH0pKVxyXG5cclxuICByb3V0ZSgnL2JhY2tmaWxsJywgKCkgPT4gKHsgb2s6IHRydWUsIC4uLnJ1bnRpbWUuYmFja2ZpbGxTdGF0ZSgpIH0pKVxyXG5cclxuICByb3V0ZSgnL2dhcHMnLCAocmVxKSA9PiB7XHJcbiAgICBjb25zdCBjaGF0SWQgPSBxdWVyeVZhbHVlKHJlcSwgJ2NoYXRJZCcpXHJcbiAgICByZXR1cm4geyBvazogdHJ1ZSwgZ2FwczogcnVudGltZS5nYXBzLmxpc3QoY2hhdElkID09PSAnJyA/IHVuZGVmaW5lZCA6IGNoYXRJZCkgfVxyXG4gIH0pXHJcblxyXG4gIHJvdXRlUHJlZml4KCcvYWNjZXNzJywgYXN5bmMgKGNoYXRJZCwgcmVxKSA9PiB7XHJcbiAgICBpZiAoKHJlcS5tZXRob2QgPz8gJ0dFVCcpLnRvVXBwZXJDYXNlKCkgIT09ICdQVVQnKSByZXR1cm4geyBvazogZmFsc2UsIG1lc3NhZ2U6ICdcdThCRjdcdTc1MjggUFVUIFx1NEZFRVx1NjUzOVx1NEYxQVx1OEJERFx1Njc0M1x1OTY1MCcgfVxyXG4gICAgcmV0dXJuIHsgb2s6IHRydWUsIC4uLnJ1bnRpbWUuc2V0QWNjZXNzKGNoYXRJZCwgYWNjZXNzUGF0Y2goYXdhaXQgcmVhZEJvZHkocmVxKSkpIH1cclxuICB9KVxyXG5cclxuICAvLyBcdTUyNERcdTdBRUZcdTRGMUFcdTUxNDhcdTUwNUFcdTRFOENcdTZCMjFcdTc4NkVcdThCQTRcdUZGMENcdTRGNDZcdTU0MEVcdTdBRUZcdTRFMERcdTRGOURcdThENTZcdTVCODNcdUZGMUFcdTc2RjRcdTYzQTVcdThDMDNcdTRFNUZcdTYyNjdcdTg4NENcdUZGMENhdWRpdCBcdTkxQ0NcdTcxNjdcdTY4MzdcdTc1NTlcdTc1RDVcclxuICByb3V0ZVByZWZpeCgnL2ZlZWQnLCBhc3luYyAoY2hhdElkLCByZXEpID0+IHtcclxuICAgIGlmICgocmVxLm1ldGhvZCA/PyAnR0VUJykudG9VcHBlckNhc2UoKSAhPT0gJ0RFTEVURScpIHJldHVybiB7IG9rOiBmYWxzZSwgbWVzc2FnZTogJ1x1OEJGN1x1NzUyOCBERUxFVEUgXHU2RTA1XHU5NjY0XHU0RjFBXHU4QkREXHU2NTcwXHU2MzZFJyB9XHJcbiAgICByZXR1cm4geyBvazogdHJ1ZSwgLi4uKGF3YWl0IHJ1bnRpbWUucmVtb3ZlQ2hhdChjaGF0SWQsICdhcGknKSkgfVxyXG4gIH0pXHJcbn1cclxuIiwgIi8vIEx1bWEgXHUwMEI3IE9uZUJvdCBcdTRFOEJcdTRFRjZcdTYzQTVcdTUxNjVcdUZGMDhcdTUyMDZcdTZCNjVcdTVCOUVcdTczQjBcdTY1QjlcdTY4NDhcdTdCMkMgMCBcdTZCNjVcdUZGMDlcdUZGMUFcdThGREUgU25vd0x1bWEgXHU3Njg0XHU2QjYzXHU1NDExIFdTXHVGRjBDXHU2NTM2XHU1MTY4XHU5MUNGXHU0RThCXHU0RUY2XHUzMDAyXHJcbi8vXHJcbi8vIFx1ODA0Q1x1OEQyM1x1NTIzQlx1NjEwRlx1NjUzNlx1N0E4NFx1RkYxQVxyXG4vLyAgIC0gXHU1M0VBXHU4RDFGXHU4RDIzXHUzMDBDXHU4RkRFXHU2M0E1IFx1MjE5MiBcdTY1MzZcdTRFOEJcdTRFRjYgXHUyMTkyIFx1NTZERVx1OEMwMyBvbkV2ZW50XHUzMDBEXHVGRjBDXHU0RTBEXHU4OUUzXHU2NzkwXHUzMDAxXHU0RTBEXHU4RkM3XHU2RUU0XHUzMDAxXHU0RTBEXHU4NDNEXHU3NkQ4XHVGRjA4XHU5MEEzXHU2NjJGIHN0b3JlL2luZ3Jlc3MudHMgXHU3Njg0XHU0RThCXHVGRjA5XHVGRjFCXHJcbi8vICAgLSBcdTY1QURcdTdFQkZcdTgxRUFcdTUyQThcdTkxQ0RcdThGREVcdUZGMUFcdTYzMDdcdTY1NzBcdTkwMDBcdTkwN0ZcdUZGMDhcdTlFRDhcdThCQTQgNXMgXHU4RDc3XHU2QjY1XHUzMDAxNjBzIFx1NUMwMVx1OTg3Nlx1RkYwOVx1RkYwQ1x1NkJDRlx1NkIyMVx1NUMxRFx1OEJENVx1OTBGRFx1NzNCMFx1OEJGQiBlbmRwb2ludFx1RkYwQ1xyXG4vLyAgICAgXHU5NzYyXHU2NzdGXHU5MUNDXHU2NTM5XHU0RTg2IFNub3dMdW1hIFx1NzZFRVx1NUY1NSAvIFx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1RkYwQ1x1NEUwQlx1NEUwMFx1OEY2RVx1ODFFQVx1NTJBOFx1NzUxRlx1NjU0OFx1RkYxQlxyXG4vLyAgIC0gXHUzMDBDXHU2NkZFXHU3RUNGXHU4RkRFXHU0RTBBXHU4RkM3IFx1MjE5MiBcdTYzODlcdTdFQkYgXHUyMTkyIFx1NTE4RFx1OEZERVx1NEUwQVx1MzAwRFx1ODlDNlx1NEUzQVx1NjVBRFx1N0VCRlx1N0E5N1x1NTNFM1x1RkYwQ1x1NTZERVx1OEMwMyBvblJlY29ubmVjdCh7IGZyb20sIHRvIH0pXHVGRjBDXHJcbi8vICAgICBcdTc1MzFcdTg4QzVcdTkxNERcdTVDNDJcdThCQjBcdTdGM0FcdTUzRTNcdTVFNzZcdTYzOTIgcmVjb25uZWN0IFx1NTZERVx1ODg2NVx1RkYwOFx1OEZERVx1NjNBNVx1NUM0Mlx1ODFFQVx1NURGMVx1NEUwRFx1NzdFNVx1OTA1MyBmZWVkIFx1NEUwRVx1NTZERVx1ODg2NVx1RkYwOVx1RkYxQlxyXG4vLyAgIC0gXHU3NjdCXHU1RjU1XHU1M0Y3XHU2ODM4XHU1QkY5XHVGRjFBXHU0RThCXHU0RUY2IHNlbGZfaWQgXHU0RTBFXHU2NzFGXHU2NzFCXHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHU0RTBEXHU3QjI2XHU2NUY2XHU0RTIyXHU1RjAzXHU4QkU1XHU0RThCXHU0RUY2XHU1RTc2XHU2NUFEXHU1RjAwXHVGRjBDXHJcbi8vICAgICBcdTYzMDlcdTY3MDBcdTk1N0ZcdTkwMDBcdTkwN0ZcdTkxQ0RcdThCRDVcdTIwMTRcdTIwMTRcdTRFM0JcdTRFQkFcdTYzNjJcdTU2REVcdTZCNjNcdTc4NkVcdTc2ODRcdTc2N0JcdTVGNTVcdTUzRjdcdTU0MEVcdTgwRkRcdTgxRUFcdTYxMDhcdUZGMUJcclxuLy8gICAtIHRva2VuIFx1OEQ3MCBVUkwgXHU2N0U1XHU4QkUyXHU1M0MyXHU2NTcwIGFjY2Vzc190b2tlblx1RkYxQU5vZGUgXHU4MUVBXHU1RTI2XHU3Njg0IFdlYlNvY2tldCBcdTRFMERcdTY1MkZcdTYzMDFcdTgxRUFcdTVCOUFcdTRFNDlcdThCRjdcdTZDNDJcdTU5MzRcdUZGMENcclxuLy8gICAgIE9uZUJvdCB2MTEgXHU1MTQxXHU4QkI4XHU2N0U1XHU4QkUyXHU1M0MyXHU2NTcwXHU5Mjc0XHU2NzQzXHUzMDAyXHJcbi8vXHJcbi8vIFx1NkNBMVx1OTE0RCBXUyBcdTU3MzBcdTU3NDBcdTY1RjZcdTRFMERcdTY2MkZcdTk1MTlcdThCRUZcdUZGMUFcdThCQjBcdTRFMDBcdTY3NjFcdTU0NEFcdThCNjZcdTU0MEVcdTVCOUFcdTY3MUZcdTkxQ0RcdTYzQTJcdUZGMDhcdTc1MjhcdTYyMzdcdTY1MzlcdTU5N0QgU25vd0x1bWEgXHU5MTREXHU3RjZFXHU1MzczXHU4MUVBXHU1MkE4XHU2M0E1XHU0RTBBXHVGRjA5XHUzMDAyXHJcblxyXG5pbXBvcnQgdHlwZSB7IExvZ1NpbmsgfSBmcm9tICcuLi9jb3JlL2xvZ2dlci5qcydcclxuaW1wb3J0IHR5cGUgeyBPbmVib3RFdmVudCB9IGZyb20gJy4vdHlwZXMuanMnXHJcblxyXG4vKiogXHU2RDRGXHU4OUM4XHU1NjY4XHU1RjBGIFdlYlNvY2tldCBcdTc2ODRcdTY3MDBcdTVDMEZcdTVGNjJcdTYwMDFcdUZGMDhOb2RlIFx1MjI2NSAyMiBcdTgxRUFcdTVFMjZcdUZGMENcdThGRDlcdTkxQ0NcdTUzRUFcdTc1MjhcdTUyMzBcdThGRDlcdTUxRTBcdTRFMkFcdTYyMTBcdTU0NThcdUZGMDlcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBSYXdTb2NrZXQge1xyXG4gIGNsb3NlKGNvZGU/OiBudW1iZXIsIHJlYXNvbj86IHN0cmluZyk6IHZvaWRcclxuICBhZGRFdmVudExpc3RlbmVyKHR5cGU6IHN0cmluZywgbGlzdGVuZXI6IChldmVudDogeyBkYXRhPzogdW5rbm93biB9KSA9PiB2b2lkKTogdm9pZFxyXG59XHJcblxyXG4vKiogXHU5MDIwXHU0RTAwXHU2NzYxXHU4RkRFXHU2M0E1XHU3Njg0XHU1REU1XHU1MzgyXHVGRjFCXHU5RUQ4XHU4QkE0XHU3NTI4XHU1MTY4XHU1QzQwIFdlYlNvY2tldFx1RkYwQ1x1NkQ0Qlx1OEJENVx1NkNFOFx1NTE2NVx1NTA0N1x1NEVGNlx1MzAwMiAqL1xyXG5leHBvcnQgdHlwZSBTb2NrZXRGYWN0b3J5ID0gKHVybDogc3RyaW5nKSA9PiBSYXdTb2NrZXRcclxuXHJcbi8qKiBcdThGREVcdTYzQTVcdTc2RUVcdTY4MDdcdUZGMUFcdTRFQ0UgU25vd0x1bWEgXHU5MTREXHU3RjZFXHU4QkZCXHU1MUZBXHU2NzY1XHU3Njg0IFdTIFx1NTczMFx1NTc0MFx1NEUwRSB0b2tlblx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIEdhdGV3YXlUYXJnZXQge1xyXG4gIHdzVXJsOiBzdHJpbmdcclxuICB3c1Rva2VuOiBzdHJpbmdcclxufVxyXG5cclxuLyoqIFx1NjVBRFx1N0VCRlx1N0E5N1x1NTNFM1x1RkYxQVx1NEVDRVx1NjhDMFx1NkQ0Qlx1NTIzMFx1NjM4OVx1N0VCRlx1NTIzMFx1OTFDRFx1NjVCMFx1OEZERVx1NEUwQVx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIFJlY29ubmVjdEluZm8ge1xyXG4gIC8qKiBcdTY4QzBcdTZENEJcdTUyMzBcdTYzODlcdTdFQkZcdTc2ODRcdTY1RjZcdTUyM0JcdUZGMDhtc1x1RkYwOVx1MzAwMiAqL1xyXG4gIGZyb206IG51bWJlclxyXG4gIC8qKiBcdTkxQ0RcdTY1QjBcdThGREVcdTRFMEFcdTc2ODRcdTY1RjZcdTUyM0JcdUZGMDhtc1x1RkYwOVx1MzAwMiAqL1xyXG4gIHRvOiBudW1iZXJcclxufVxyXG5cclxuLyoqIFx1NTIxQlx1NUVGQVx1NEU4Qlx1NEVGNlx1NUJBMlx1NjIzN1x1N0FFRlx1OTcwMFx1ODk4MVx1NzY4NFx1NEY5RFx1OEQ1Nlx1MzAwMiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIEV2ZW50Q2xpZW50T3B0aW9ucyB7XHJcbiAgLyoqIFx1NkJDRlx1NkIyMVx1NUMxRFx1OEJENVx1OTBGRFx1NzNCMFx1OEJGQlx1RkYwOFx1OTE0RFx1N0Y2RVx1NjUzOVx1NEU4Nlx1NEUwQlx1NEUwMFx1OEY2RVx1NzUxRlx1NjU0OFx1RkYwOVx1MzAwMiAqL1xyXG4gIGVuZHBvaW50OiAoKSA9PiBHYXRld2F5VGFyZ2V0XHJcbiAgLyoqIFx1NjUzNlx1NTIzMFx1NEUwMFx1NEUyQVx1NEU4Qlx1NEVGNlx1NUMzMVx1NTZERVx1OEMwM1x1RkYwOFx1NEUwRFx1ODlFM1x1Njc5MFx1MzAwMVx1NEUwRFx1OEZDN1x1NkVFNFx1MjAxNFx1MjAxNFx1OTBBM1x1NjYyRiBpbmdyZXNzIFx1NzY4NFx1NEU4Qlx1RkYwOVx1MzAwMiAqL1xyXG4gIG9uRXZlbnQ6IChldjogT25lYm90RXZlbnQpID0+IHZvaWRcclxuICAvKiogXHU2NzFGXHU2NzFCXHU3Njg0XHU2NzNBXHU1NjY4XHU0RUJBXHU1M0Y3XHVGRjFBXHU0RThCXHU0RUY2IHNlbGZfaWQgXHU0RTBEXHU3QjI2XHU2NUY2XHU0RTIyXHU1RjAzXHU1RTc2XHU2NUFEXHU1RjAwXHVGRjFCXHU3QTdBXHU0RTMyXHU4ODY4XHU3OTNBXHU0RTBEXHU2ODM4XHU1QkY5XHUzMDAyICovXHJcbiAgZXhwZWN0VWluPzogc3RyaW5nXHJcbiAgLyoqIFx1N0IyQ1x1NEUwMFx1NkIyMVx1OEZERVx1NEUwQVx1NjVGNlx1NTZERVx1OEMwM1x1RkYwOFx1ODhDNVx1OTE0RFx1NUM0Mlx1NTcyOFx1OEZEOVx1OTFDQ1x1NjM5MiByZXN0YXJ0IFx1NTZERVx1ODg2NVx1RkYwOVx1MzAwMiAqL1xyXG4gIG9uUmVhZHk/OiAoKSA9PiB2b2lkXHJcbiAgLyoqIFx1NjZGRVx1N0VDRlx1OEZERVx1NEUwQVx1OEZDN1x1MzAwMVx1NjM4OVx1N0VCRlx1NTQwRVx1NTE4RFx1OEZERVx1NEUwQVx1NjVGNlx1NTZERVx1OEMwM1x1RkYwOFx1ODhDNVx1OTE0RFx1NUM0Mlx1OEJCMFx1N0YzQVx1NTNFM1x1MzAwMVx1NjM5MiByZWNvbm5lY3QgXHU1NkRFXHU4ODY1XHVGRjA5XHUzMDAyICovXHJcbiAgb25SZWNvbm5lY3Q/OiAoaW5mbzogUmVjb25uZWN0SW5mbykgPT4gdm9pZFxyXG4gIC8qKiBcdTUzRDZcdTVGNTNcdTUyNERcdTY1RjZcdTUyM0JcdUZGMENcdTlFRDhcdThCQTQgRGF0ZS5ub3dcdUZGMUJcdTZENEJcdThCRDVcdTZDRThcdTUxNjVcdTUwNDdcdTY1RjZcdTk0OUZcdTMwMDIgKi9cclxuICBub3c/OiAoKSA9PiBudW1iZXJcclxuICAvKiogXHU5MDAwXHU5MDdGIC8gXHU2M0EyXHU2RDRCXHU3QjQ5XHU1Rjg1XHVGRjBDXHU5RUQ4XHU4QkE0IHNldFRpbWVvdXRcdUZGMUJcdTZENEJcdThCRDVcdTZDRThcdTUxNjVcdTUxNERcdTc3MUZcdTdCNDlcdTMwMDIgKi9cclxuICB3YWl0PzogKG1zOiBudW1iZXIpID0+IFByb21pc2U8dm9pZD5cclxuICAvKiogXHU5MUNEXHU4QkQ1XHU5MDAwXHU5MDdGXHU4RDc3XHU2QjY1XHU5NUY0XHU5Njk0XHVGRjA4bXNcdUZGMDlcdUZGMENcdTlFRDhcdThCQTQgNTAwMFx1MzAwMiAqL1xyXG4gIHJldHJ5QmFzZU1zPzogbnVtYmVyXHJcbiAgLyoqIFx1OTFDRFx1OEJENVx1OTAwMFx1OTA3Rlx1NUMwMVx1OTg3Nlx1RkYwOG1zXHVGRjA5XHVGRjBDXHU5RUQ4XHU4QkE0IDYwMDAwXHUzMDAyICovXHJcbiAgcmV0cnlNYXhNcz86IG51bWJlclxyXG4gIC8qKiBcdTZDQTFcdTkxNEQgV1MgXHU1NzMwXHU1NzQwXHU2NUY2XHU3Njg0XHU5MUNEXHU2M0EyXHU5NUY0XHU5Njk0XHVGRjA4bXNcdUZGMDlcdUZGMENcdTlFRDhcdThCQTQgMzAwMDBcdTMwMDIgKi9cclxuICBwcm9iZU1zPzogbnVtYmVyXHJcbiAgLyoqIFx1NUVGQVx1OEZERVx1OEQ4NVx1NjVGNlx1RkYwOG1zXHVGRjA5XHVGRjBDXHU5RUQ4XHU4QkE0IDEwMDAwXHUzMDAyICovXHJcbiAgY29ubmVjdFRpbWVvdXRNcz86IG51bWJlclxyXG4gIC8qKiBcdTkwMjBcdThGREVcdTYzQTVcdTc2ODRcdTVERTVcdTUzODJcdUZGMUJcdTRFMERcdTRGMjBcdTc1MjhcdTUxNjhcdTVDNDAgV2ViU29ja2V0XHVGRjA4XHU2Q0ExXHU2NzA5XHU1MTY4XHU1QzQwXHU1QkY5XHU4QzYxXHU2NUY2XHU1QkEyXHU2MjM3XHU3QUVGXHU0RTBEXHU1NDJGXHU1MkE4XHU1RTc2XHU1NDRBXHU4QjY2XHVGRjA5XHUzMDAyICovXHJcbiAgc29ja2V0PzogU29ja2V0RmFjdG9yeVxyXG4gIC8qKiBcdTY1RTVcdTVGRDdcdTUxRkFcdTUzRTNcdTMwMDIgKi9cclxuICBsb2c/OiBMb2dTaW5rXHJcbn1cclxuXHJcbi8qKiBcdTRFOEJcdTRFRjZcdTVCQTJcdTYyMzdcdTdBRUZcdTUxRkFcdTUzRTNcdTMwMDIgKi9cclxuZXhwb3J0IGludGVyZmFjZSBFdmVudENsaWVudCB7XHJcbiAgLyoqIFx1NUYwMFx1NTlDQlx1OEZERVx1NjNBNVx1NUZBQVx1NzNBRlx1RkYwOFx1NUU0Mlx1N0I0OVx1RkYxQVx1NURGMlx1NTQyRlx1NTJBOFx1NTE4RFx1OEMwM1x1NjYyRlx1N0E3QVx1NjRDRFx1NEY1Q1x1RkYwOVx1MzAwMiAqL1xyXG4gIHN0YXJ0KCk6IHZvaWRcclxuICAvKiogXHU1MDVDXHU2QjYyXHVGRjFBXHU2NUFEXHU1RjAwXHU1RjUzXHU1MjREXHU4RkRFXHU2M0E1XHU1RTc2XHU3QjQ5XHU1RkFBXHU3M0FGXHU3NzFGXHU2QjYzXHU5MDAwXHU1MUZBXHUzMDAyICovXHJcbiAgc3RvcCgpOiBQcm9taXNlPHZvaWQ+XHJcbiAgLyoqIFx1OEZEMFx1ODg0Q1x1NjVGNlx1NzJCNlx1NjAwMVx1NUZFQlx1NzE2N1x1MzAwMiAqL1xyXG4gIHN0YXRlKCk6IHsgY29ubmVjdGVkOiBib29sZWFuOyBhdHRlbXB0czogbnVtYmVyIH1cclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NzcxRlx1N0I0OVx1NUY4NVx1RkYxQVx1NzUxRlx1NEVBN1x1NzNBRlx1NTg4M1x1NzUyOFx1RkYwQ3VucmVmIFx1NEZERFx1OEJDMVx1NEUwRFx1NjJENlx1NEY0Rlx1NUJCRlx1NEUzQlx1OTAwMFx1NTFGQVx1MzAwMlxyXG4gKiBAcGFyYW0gbXMgXHU2QkVCXHU3OUQyXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NTIzMFx1NzBCOVx1NTQwRSByZXNvbHZlXHUzMDAyXHJcbiAqL1xyXG5mdW5jdGlvbiBkZWZhdWx0V2FpdChtczogbnVtYmVyKTogUHJvbWlzZTx2b2lkPiB7XHJcbiAgcmV0dXJuIG5ldyBQcm9taXNlPHZvaWQ+KChyZXNvbHZlKSA9PiB7XHJcbiAgICBjb25zdCB0aW1lciA9IHNldFRpbWVvdXQocmVzb2x2ZSwgbXMpXHJcbiAgICB0aW1lci51bnJlZj8uKClcclxuICB9KVxyXG59XHJcblxyXG4vKipcclxuICogXHU5RUQ4XHU4QkE0XHU4RkRFXHU2M0E1XHU1REU1XHU1MzgyXHVGRjFBXHU3NTI4IE5vZGUgXHU4MUVBXHU1RTI2XHU3Njg0XHU1MTY4XHU1QzQwIFdlYlNvY2tldFx1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTVERTVcdTUzODJcdUZGMUJcdTZDQTFcdTY3MDlcdTUxNjhcdTVDNDBcdTVCRjlcdThDNjFcdUZGMDhOb2RlIDwgMjJcdUZGMDlcdTY1RjZcdThGRDRcdTU2REUgbnVsbFx1MzAwMlxyXG4gKi9cclxuZnVuY3Rpb24gZGVmYXVsdFNvY2tldEZhY3RvcnkoKTogU29ja2V0RmFjdG9yeSB8IG51bGwge1xyXG4gIGNvbnN0IGNhbmRpZGF0ZSA9IChnbG9iYWxUaGlzIGFzIHsgV2ViU29ja2V0PzogdW5rbm93biB9KS5XZWJTb2NrZXRcclxuICBpZiAodHlwZW9mIGNhbmRpZGF0ZSAhPT0gJ2Z1bmN0aW9uJykgcmV0dXJuIG51bGxcclxuICBjb25zdCBDdG9yID0gY2FuZGlkYXRlIGFzIG5ldyAodXJsOiBzdHJpbmcpID0+IFJhd1NvY2tldFxyXG4gIHJldHVybiAodXJsOiBzdHJpbmcpOiBSYXdTb2NrZXQgPT4gbmV3IEN0b3IodXJsKVxyXG59XHJcblxyXG4vKipcclxuICogXHU1M0Q2XHU1NzMwXHU1NzQwXHU5MUNDXHU3Njg0IGhvc3Q6cG9ydFx1RkYwOFx1NjVFNVx1NUZEN1x1OTFDQ1x1NTNFQVx1NTFGQVx1NzNCMFx1OEZEOVx1NEUyQVx1RkYwQ1x1NEUwRFx1NTFGQVx1NzNCMCB0b2tlblx1RkYwOVx1MzAwMlxyXG4gKiBAcGFyYW0gdXJsIFx1NUI4Q1x1NjU3NFx1NTczMFx1NTc0MFx1MzAwMlxyXG4gKiBAcmV0dXJucyBob3N0OnBvcnRcdUZGMUJcdTg5RTNcdTY3OTBcdTRFMERcdTUxRkFcdTY3NjVcdThGRDRcdTU2REVcdTUzOUZcdTY1ODdcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIGhvc3RPZih1cmw6IHN0cmluZyk6IHN0cmluZyB7XHJcbiAgdHJ5IHtcclxuICAgIHJldHVybiBuZXcgVVJMKHVybCkuaG9zdFxyXG4gIH0gY2F0Y2gge1xyXG4gICAgcmV0dXJuIHVybFxyXG4gIH1cclxufVxyXG5cclxuLyoqXHJcbiAqIFx1NjI4QSB0b2tlbiBcdTYyRkNcdThGREJcdTU3MzBcdTU3NDBcdTY3RTVcdThCRTJcdTUzQzJcdTY1NzBcdUZGMDhXZWJTb2NrZXQgXHU2Q0ExXHU2Q0Q1XHU1RTI2XHU4MUVBXHU1QjlBXHU0RTQ5XHU4QkY3XHU2QzQyXHU1OTM0XHVGRjA5XHUzMDAyXHJcbiAqIEBwYXJhbSB3c1VybCBXUyBcdTU3MzBcdTU3NDBcdTMwMDJcclxuICogQHBhcmFtIHRva2VuIFx1OEJCRlx1OTVFRVx1NEVFNFx1NzI0Q1x1RkYxQlx1N0E3QVx1NEUzMlx1NEUwRFx1NjJGQ1x1MzAwMlxyXG4gKiBAcmV0dXJucyBcdTYyRkNcdTU5N0RcdTc2ODRcdTU3MzBcdTU3NDBcdTMwMDJcclxuICovXHJcbmZ1bmN0aW9uIHdpdGhUb2tlbih3c1VybDogc3RyaW5nLCB0b2tlbjogc3RyaW5nKTogc3RyaW5nIHtcclxuICBjb25zdCBjbGVhbiA9IHdzVXJsLnRyaW0oKVxyXG4gIGlmICh0b2tlbiA9PT0gJycpIHJldHVybiBjbGVhblxyXG4gIHJldHVybiBgJHtjbGVhbn0ke2NsZWFuLmluY2x1ZGVzKCc/JykgPyAnJicgOiAnPyd9YWNjZXNzX3Rva2VuPSR7ZW5jb2RlVVJJQ29tcG9uZW50KHRva2VuKX1gXHJcbn1cclxuXHJcbi8qKlxyXG4gKiBcdTUyMUJcdTVFRkEgT25lQm90IFx1NEU4Qlx1NEVGNlx1NUJBMlx1NjIzN1x1N0FFRlx1MzAwMlxyXG4gKiBAcGFyYW0gb3B0aW9ucyBcdTg5QzEgRXZlbnRDbGllbnRPcHRpb25zXHUzMDAyXHJcbiAqIEByZXR1cm5zIFx1NEU4Qlx1NEVGNlx1NUJBMlx1NjIzN1x1N0FFRlx1MzAwMlxyXG4gKi9cclxuZXhwb3J0IGZ1bmN0aW9uIGNyZWF0ZUV2ZW50Q2xpZW50KG9wdGlvbnM6IEV2ZW50Q2xpZW50T3B0aW9ucyk6IEV2ZW50Q2xpZW50IHtcclxuICBjb25zdCBub3cgPSBvcHRpb25zLm5vdyA/PyBEYXRlLm5vd1xyXG4gIGNvbnN0IGxvZyA9IG9wdGlvbnMubG9nXHJcbiAgY29uc3QgcmV0cnlCYXNlTXMgPSBNYXRoLm1heCgwLCBvcHRpb25zLnJldHJ5QmFzZU1zID8/IDUwMDApXHJcbiAgY29uc3QgcmV0cnlNYXhNcyA9IE1hdGgubWF4KHJldHJ5QmFzZU1zLCBvcHRpb25zLnJldHJ5TWF4TXMgPz8gNjBfMDAwKVxyXG4gIGNvbnN0IHByb2JlTXMgPSBNYXRoLm1heCgxLCBvcHRpb25zLnByb2JlTXMgPz8gMzBfMDAwKVxyXG4gIGNvbnN0IGNvbm5lY3RUaW1lb3V0TXMgPSBNYXRoLm1heCgxLCBvcHRpb25zLmNvbm5lY3RUaW1lb3V0TXMgPz8gMTBfMDAwKVxyXG4gIGNvbnN0IHdhaXQgPSBvcHRpb25zLndhaXQgPz8gZGVmYXVsdFdhaXRcclxuICBjb25zdCBmYWN0b3J5OiBTb2NrZXRGYWN0b3J5IHwgbnVsbCA9IG9wdGlvbnMuc29ja2V0ID8/IGRlZmF1bHRTb2NrZXRGYWN0b3J5KClcclxuXHJcbiAgbGV0IHN0YXJ0ZWQgPSBmYWxzZVxyXG4gIGxldCBzdG9wcGVkID0gZmFsc2VcclxuICBsZXQgY29ubmVjdGVkID0gZmFsc2VcclxuICBsZXQgYXR0ZW1wdHMgPSAwXHJcbiAgbGV0IGV2ZXJPcGVuID0gZmFsc2VcclxuICBsZXQgd2FybmVkTm9VcmwgPSBmYWxzZVxyXG4gIGxldCBjb25zZWN1dGl2ZUZhaWxzID0gMFxyXG4gIGxldCBsb29wRG9uZTogUHJvbWlzZTx2b2lkPiA9IFByb21pc2UucmVzb2x2ZSgpXHJcbiAgLyoqIFx1NjhDMFx1NkQ0Qlx1NTIzMFx1NjM4OVx1N0VCRlx1NzY4NFx1NjVGNlx1NTIzQlx1RkYxQm51bGwgXHU4ODY4XHU3OTNBXHU1RjUzXHU1MjREXHU1NzI4XHU3RUJGXHU2MjE2XHU0RUNFXHU2Q0ExXHU4RkRFXHU0RTBBXHU4RkM3XHUzMDAyICovXHJcbiAgbGV0IGRpc2Nvbm5lY3RlZEF0OiBudW1iZXIgfCBudWxsID0gbnVsbFxyXG4gIC8qKiBcdTVGNTNcdTUyNERcdThGREVcdTYzQTVcdUZGMUJcdTc2N0JcdTk1MTlcdTUzRjdcdTY1RjZcdTg5ODFcdTRFQ0VcdTZEODhcdTYwNkZcdTU2REVcdThDMDNcdTkxQ0NcdTYyOEFcdTVCODNcdTUxNzNcdTYzODlcdTMwMDIgKi9cclxuICBsZXQgY3VycmVudDogUmF3U29ja2V0IHwgbnVsbCA9IG51bGxcclxuICAvKiogc3RvcCBcdTY1RjZcdTY1M0VcdTg4NENcdTYyNDBcdTY3MDlcdTU3MjhcdTdCNDlcdTc2ODRcdTkwMDBcdTkwN0YgLyBcdTYzQTJcdTZENEJcdTMwMDIgKi9cclxuICBsZXQgcmVsZWFzZTogKCkgPT4gdm9pZCA9ICgpID0+IHt9XHJcbiAgY29uc3Qgc3RvcFNpZ25hbCA9IG5ldyBQcm9taXNlPHZvaWQ+KChyZXNvbHZlKSA9PiB7XHJcbiAgICByZWxlYXNlID0gcmVzb2x2ZVxyXG4gIH0pXHJcblxyXG4gIC8qKlxyXG4gICAqIFx1N0I0OVx1NUY4NVx1RkYwQ1x1NEY0NiBzdG9wIFx1NEYxOFx1NTE0OFx1RkYxQVx1NTA1Q1x1NUJBMlx1NjIzN1x1N0FFRlx1NEUwRFx1NUZDNVx1N0I0OVx1NUI4Q1x1OTAwMFx1OTA3Rlx1MzAwMlxyXG4gICAqIEBwYXJhbSBtcyBcdTY3MkNcdTY3NjVcdTg5ODFcdTdCNDlcdTU5MUFcdTRFNDVcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICAgKi9cclxuICBhc3luYyBmdW5jdGlvbiB3YWl0T3JTdG9wKG1zOiBudW1iZXIpOiBQcm9taXNlPHZvaWQ+IHtcclxuICAgIGF3YWl0IFByb21pc2UucmFjZShbd2FpdChtcyksIHN0b3BTaWduYWxdKVxyXG4gIH1cclxuXHJcbiAgLyoqXHJcbiAgICogXHU1OTA0XHU3NDA2XHU0RTAwXHU2NzYxXHU2M0E4XHU5MDAxXHVGRjFBSlNPTiBcdTIxOTIgXHU0RThCXHU0RUY2IFx1MjE5MiBvbkV2ZW50XHUzMDAyXHU5NzVFIEpTT05cdTMwMDFcdTk3NUVcdTRFOEJcdTRFRjZcdTMwMDFcdTc2N0JcdTk1MTlcdTUzRjdcdTkwRkRcdTVDMzFcdTU3MzBcdTRFMjJcdTVGMDNcdTMwMDJcclxuICAgKiBAcGFyYW0gZGF0YSBcdTRFMDBcdTVFMjdcdTUzOUZcdTY1ODdcdUZGMDhcdTUzRUFcdTUzRUZcdTgwRkRcdTY2MkZcdTY1ODdcdTY3MkNcdTVFMjdcdUZGMENcdTRFOENcdThGREJcdTUyMzZcdTVFMjdcdTc2RjRcdTYzQTVcdTRFMjJcdUZGMDlcdTMwMDJcclxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcclxuICAgKi9cclxuICBmdW5jdGlvbiBoYW5kbGVNZXNzYWdlKGRhdGE6IHVua25vd24pOiB2b2lkIHtcclxuICAgIGlmICh0eXBlb2YgZGF0YSAhPT0gJ3N0cmluZycpIHJldHVyblxyXG4gICAgbGV0IHBhcnNlZDogdW5rbm93blxyXG4gICAgdHJ5IHtcclxuICAgICAgcGFyc2VkID0gSlNPTi5wYXJzZShkYXRhKVxyXG4gICAgfSBjYXRjaCB7XHJcbiAgICAgIGxvZz8ud2FybignT25lQm90IFx1NjNBOFx1Njc2NVx1NzY4NFx1NEUwRFx1NjYyRiBKU09OXHVGRjBDXHU1REYyXHU0RTIyXHU1RjAzJylcclxuICAgICAgcmV0dXJuXHJcbiAgICB9XHJcbiAgICBpZiAocGFyc2VkID09PSBudWxsIHx8IHR5cGVvZiBwYXJzZWQgIT09ICdvYmplY3QnIHx8IEFycmF5LmlzQXJyYXkocGFyc2VkKSkgcmV0dXJuXHJcbiAgICBjb25zdCBldiA9IHBhcnNlZCBhcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPlxyXG4gICAgLy8gZWNobyBcdTY2MkYgV1MgXHU1MkE4XHU0RjVDXHU1NENEXHU1RTk0XHVGRjA4XHU1QzA2XHU2NzY1XHU1NzI4IFdTIFx1NEUwQVx1OEMwM1x1NTJBOFx1NEY1Q1x1NjI0RFx1NjcwOVx1RkYwOVx1RkYwQ1x1NEUwRFx1NjYyRlx1NEU4Qlx1NEVGNlxyXG4gICAgaWYgKHR5cGVvZiBldi5lY2hvID09PSAnc3RyaW5nJyAmJiBldi5lY2hvICE9PSAnJykgcmV0dXJuXHJcbiAgICBpZiAodHlwZW9mIGV2LnBvc3RfdHlwZSAhPT0gJ3N0cmluZycpIHJldHVyblxyXG5cclxuICAgIGNvbnN0IGV4cGVjdGVkID0gKG9wdGlvbnMuZXhwZWN0VWluID8/ICcnKS50cmltKClcclxuICAgIGlmIChleHBlY3RlZCAhPT0gJycpIHtcclxuICAgICAgY29uc3Qgc2VsZiA9IGV2LnNlbGZfaWRcclxuICAgICAgaWYgKHNlbGYgIT09IHVuZGVmaW5lZCAmJiBzZWxmICE9PSBudWxsICYmIFN0cmluZyhzZWxmKSAhPT0gZXhwZWN0ZWQpIHtcclxuICAgICAgICBsb2c/LmVycm9yKGBPbmVCb3QgXHU3NjdCXHU5NTE5XHU1M0Y3XHVGRjFBXHU0RThCXHU0RUY2IHNlbGZfaWQ9JHtTdHJpbmcoc2VsZil9XHVGRjBDXHU2NzFGXHU2NzFCICR7ZXhwZWN0ZWR9XHUzMDAyXHU2NUFEXHU1RjAwXHU4RkRFXHU2M0E1XHU1RTc2XHU0RTIyXHU1RjAzXHU4QkU1XHU0RThCXHU0RUY2YClcclxuICAgICAgICAvLyBcdTYzMDlcdTY3MDBcdTk1N0ZcdTkwMDBcdTkwN0ZcdTkxQ0RcdThCRDVcdUZGMUFcdTRFM0JcdTRFQkFcdTYzNjJcdTU2REVcdTZCNjNcdTc4NkVcdTc2N0JcdTVGNTVcdTUzRjdcdTU0MEVcdTgwRkRcdTgxRUFcdTYxMDhcclxuICAgICAgICBjb25zZWN1dGl2ZUZhaWxzID0gOTlcclxuICAgICAgICB0cnkge1xyXG4gICAgICAgICAgY3VycmVudD8uY2xvc2UoKVxyXG4gICAgICAgIH0gY2F0Y2gge1xyXG4gICAgICAgICAgLy8gXHU1REYyXHU2NUFEXHU1RjAwXHJcbiAgICAgICAgfVxyXG4gICAgICAgIHJldHVyblxyXG4gICAgICB9XHJcbiAgICB9XHJcbiAgICBvcHRpb25zLm9uRXZlbnQoZXYgYXMgT25lYm90RXZlbnQpXHJcbiAgfVxyXG5cclxuICAvKipcclxuICAgKiBcdThGREVcdTRFMDBcdTZCMjFcdTVFNzZcdTdCNDlcdTUyMzBcdTVCODNcdTUxNzNcdTk1RURcdUZGMDhcdTVFRkFcdThGREVcdTU5MzFcdThEMjVcdTRFNUZcdTU3MjhcdThGRDlcdTY3NjEgcHJvbWlzZSBcdTkxQ0NcdTY1MzZcdTVDM0VcdUZGMDlcdTMwMDJcclxuICAgKiBAcGFyYW0gdGFyZ2V0IFx1OEZERVx1NjNBNVx1NzZFRVx1NjgwN1x1MzAwMlxyXG4gICAqIEByZXR1cm5zIFx1OEZERVx1NjNBNVx1NTE3M1x1OTVFRFx1NTQwRSByZXNvbHZlXHUzMDAyXHJcbiAgICovXHJcbiAgZnVuY3Rpb24gY29ubmVjdE9uY2UobWFrZTogU29ja2V0RmFjdG9yeSwgdGFyZ2V0OiBHYXRld2F5VGFyZ2V0KTogUHJvbWlzZTx2b2lkPiB7XHJcbiAgICByZXR1cm4gbmV3IFByb21pc2U8dm9pZD4oKHJlc29sdmUpID0+IHtcclxuICAgICAgY29uc3QgdXJsID0gd2l0aFRva2VuKHRhcmdldC53c1VybCwgdGFyZ2V0LndzVG9rZW4pXHJcbiAgICAgIGxldCBzb2NrOiBSYXdTb2NrZXRcclxuICAgICAgdHJ5IHtcclxuICAgICAgICBzb2NrID0gbWFrZSh1cmwpXHJcbiAgICAgIH0gY2F0Y2ggKGVycikge1xyXG4gICAgICAgIGxvZz8ud2FybihgT25lQm90IFdTIFx1NTczMFx1NTc0MFx1NEUwRFx1NTQwOFx1NkNENVx1RkYwQ1x1NjVFMFx1NkNENVx1OEZERVx1NjNBNVx1RkYxQSR7ZXJyIGluc3RhbmNlb2YgRXJyb3IgPyBlcnIubWVzc2FnZSA6IFN0cmluZyhlcnIpfWApXHJcbiAgICAgICAgY29uc2VjdXRpdmVGYWlscyArPSAxXHJcbiAgICAgICAgcmVzb2x2ZSgpXHJcbiAgICAgICAgcmV0dXJuXHJcbiAgICAgIH1cclxuICAgICAgY3VycmVudCA9IHNvY2tcclxuICAgICAgbGV0IHNldHRsZWQgPSBmYWxzZVxyXG4gICAgICBsZXQgb3BlbmVkID0gZmFsc2VcclxuXHJcbiAgICAgIC8qKiBcdTY1MzZcdTVDM0VcdUZGMUFcdTUzRUEgcmVzb2x2ZSBcdTRFMDBcdTZCMjFcdUZGMENcdTUwNUNcdTYzODlcdTVFRkFcdThGREVcdThEODVcdTY1RjZcdTVCOUFcdTY1RjZcdTU2NjhcdTMwMDIgKi9cclxuICAgICAgY29uc3QgZmluaXNoID0gKCk6IHZvaWQgPT4ge1xyXG4gICAgICAgIGlmIChzZXR0bGVkKSByZXR1cm5cclxuICAgICAgICBzZXR0bGVkID0gdHJ1ZVxyXG4gICAgICAgIGNsZWFyVGltZW91dCh0aW1lcilcclxuICAgICAgICBpZiAoY3VycmVudCA9PT0gc29jaykgY3VycmVudCA9IG51bGxcclxuICAgICAgICByZXNvbHZlKClcclxuICAgICAgfVxyXG5cclxuICAgICAgLy8gXHU1RUZBXHU4RkRFXHU4RDg1XHU2NUY2XHVGRjFBXHU2M0UxXHU2MjRCXHU0RTBEXHU1QjhDXHU1QzMxXHU2NUFEXHU2Mzg5XHVGRjBDXHU0RUE0XHU3RUQ5IGNsb3NlIFx1NjUzNlx1NUMzRVx1RkYwOFx1OTYzMlx1NkI2Mlx1NTM0QVx1OEZERVx1NjNBNVx1NjI4QVx1NUZBQVx1NzNBRlx1NjMwMlx1NkI3Qlx1RkYwOVxyXG4gICAgICBjb25zdCB0aW1lciA9IHNldFRpbWVvdXQoKCkgPT4ge1xyXG4gICAgICAgIGxvZz8ud2FybihgT25lQm90IFdTIFx1NUVGQVx1OEZERVx1OEQ4NVx1NjVGNlx1RkYwOCR7Y29ubmVjdFRpbWVvdXRNc31tc1x1RkYwOVx1RkYwQ1x1NjcyQ1x1OEY2RVx1NjUzRVx1NUYwM2ApXHJcbiAgICAgICAgdHJ5IHtcclxuICAgICAgICAgIHNvY2suY2xvc2UoKVxyXG4gICAgICAgIH0gY2F0Y2gge1xyXG4gICAgICAgICAgLy8gXHU1REYyXHU3RUNGXHU2QjdCXHU0RTg2XHJcbiAgICAgICAgfVxyXG4gICAgICB9LCBjb25uZWN0VGltZW91dE1zKVxyXG4gICAgICB0aW1lci51bnJlZj8uKClcclxuXHJcbiAgICAgIHNvY2suYWRkRXZlbnRMaXN0ZW5lcignb3BlbicsICgpID0+IHtcclxuICAgICAgICBjbGVhclRpbWVvdXQodGltZXIpXHJcbiAgICAgICAgb3BlbmVkID0gdHJ1ZVxyXG4gICAgICAgIGNvbm5lY3RlZCA9IHRydWVcclxuICAgICAgICBjb25zZWN1dGl2ZUZhaWxzID0gMFxyXG4gICAgICAgIGNvbnN0IGF0ID0gbm93KClcclxuICAgICAgICBpZiAoIWV2ZXJPcGVuKSB7XHJcbiAgICAgICAgICBldmVyT3BlbiA9IHRydWVcclxuICAgICAgICAgIGxvZz8uaW5mbyhgT25lQm90IFx1NEU4Qlx1NEVGNlx1OEZERVx1NjNBNVx1NURGMlx1NUVGQVx1N0FDQlx1RkYxQSR7aG9zdE9mKHRhcmdldC53c1VybCl9YClcclxuICAgICAgICAgIG9wdGlvbnMub25SZWFkeT8uKClcclxuICAgICAgICB9IGVsc2Uge1xyXG4gICAgICAgICAgY29uc3QgZnJvbSA9IGRpc2Nvbm5lY3RlZEF0XHJcbiAgICAgICAgICBpZiAoZnJvbSAhPT0gbnVsbCkge1xyXG4gICAgICAgICAgICBsb2c/LmluZm8oYE9uZUJvdCBcdTRFOEJcdTRFRjZcdThGREVcdTYzQTVcdTVERjJcdTYwNjJcdTU5MERcdUZGMDhcdTY1QURcdTdFQkYgJHtNYXRoLnJvdW5kKChhdCAtIGZyb20pIC8gMTAwMCl9IFx1NzlEMlx1RkYwOWApXHJcbiAgICAgICAgICAgIG9wdGlvbnMub25SZWNvbm5lY3Q/Lih7IGZyb20sIHRvOiBhdCB9KVxyXG4gICAgICAgICAgfVxyXG4gICAgICAgICAgZGlzY29ubmVjdGVkQXQgPSBudWxsXHJcbiAgICAgICAgfVxyXG4gICAgICB9KVxyXG5cclxuICAgICAgc29jay5hZGRFdmVudExpc3RlbmVyKCdtZXNzYWdlJywgKGV2ZW50KSA9PiB7XHJcbiAgICAgICAgaWYgKG9wZW5lZCkgaGFuZGxlTWVzc2FnZShldmVudC5kYXRhKVxyXG4gICAgICB9KVxyXG5cclxuICAgICAgc29jay5hZGRFdmVudExpc3RlbmVyKCdlcnJvcicsICgpID0+IHtcclxuICAgICAgICBpZiAob3BlbmVkKSByZXR1cm5cclxuICAgICAgICBsb2c/Lndhcm4oYE9uZUJvdCBXUyBcdThGREVcdTRFMERcdTRFMEFcdUZGMUEke2hvc3RPZih0YXJnZXQud3NVcmwpfVx1RkYwOFx1NEUwQlx1NEUwMFx1OEY2RVx1ODFFQVx1NTJBOFx1OTFDRFx1OEJENVx1RkYwOWApXHJcbiAgICAgICAgLy8gXHU2M0UxXHU2MjRCXHU4OEFCXHU2MkQyXHVGRjA4dG9rZW4gXHU0RTBEXHU1QkY5XHVGRjA5XHU2NUY2XHU2NzA5XHU3Njg0XHU1QjlFXHU3M0IwXHU1M0VBXHU1M0QxIGVycm9yIFx1NEUwRFx1NTNEMSBjbG9zZVx1RkYxQVxyXG4gICAgICAgIC8vIFx1NEUzQlx1NTJBOFx1NjUzNlx1NUMzRVx1RkYwQ1x1OEJBOVx1NEUzQlx1NUZBQVx1NzNBRlx1NzE2N1x1NUUzOFx1OTAwMFx1OTA3Rlx1OTFDRFx1OEJENVx1RkYwQ1x1NTIyQlx1NTcyOFx1OEZEOVx1Njc2MVx1NkI3Qlx1OEZERVx1NjNBNVx1NEUwQVx1NUU3Mlx1N0I0OVxyXG4gICAgICAgIHRyeSB7XHJcbiAgICAgICAgICBzb2NrLmNsb3NlKClcclxuICAgICAgICB9IGNhdGNoIHtcclxuICAgICAgICAgIC8vIFx1NURGMlx1N0VDRlx1NkI3Qlx1NEU4NlxyXG4gICAgICAgIH1cclxuICAgICAgICBmaW5pc2goKVxyXG4gICAgICB9KVxyXG5cclxuICAgICAgc29jay5hZGRFdmVudExpc3RlbmVyKCdjbG9zZScsICgpID0+IHtcclxuICAgICAgICBpZiAob3BlbmVkKSB7XHJcbiAgICAgICAgICBvcGVuZWQgPSBmYWxzZVxyXG4gICAgICAgICAgY29ubmVjdGVkID0gZmFsc2VcclxuICAgICAgICAgIGRpc2Nvbm5lY3RlZEF0ID0gbm93KClcclxuICAgICAgICB9IGVsc2Uge1xyXG4gICAgICAgICAgY29uc2VjdXRpdmVGYWlscyArPSAxXHJcbiAgICAgICAgfVxyXG4gICAgICAgIGZpbmlzaCgpXHJcbiAgICAgIH0pXHJcblxyXG4gICAgICAvLyBcdTUwNUNcdTY3M0FcdTUxNUNcdTVFOTVcdUZGMUFcdTY3RDBcdTRFOUJcdTU5MzFcdThEMjVcdThERUZcdTVGODRcdUZGMDhcdTYzRTFcdTYyNEJcdTg4QUJcdTYyRDJcdTU0MEVcdThGREVcdTYzQTVcdTg4QUJcdTYzOTBcdTY1QURcdUZGMDlcdTRFMERcdTRGRERcdThCQzFcdTg5RTZcdTUzRDEgY2xvc2VcdUZGMENcclxuICAgICAgLy8gXHU3QjQ5XHU1QjgzXHU1QzMxXHU3QjQ5XHU2MjEwXHU0RTg2XHU2MzAyXHU2QjdCXHUyMDE0XHUyMDE0c3RvcCBcdTY1RjZcdTRFM0JcdTUyQThcdTY1MzZcdTVDM0VcdUZGMENcdThCQTlcdTRFM0JcdTVGQUFcdTczQUZcdTgwRkRcdTkwMDBcdTUxRkFcclxuICAgICAgdm9pZCBzdG9wU2lnbmFsLnRoZW4oKCkgPT4ge1xyXG4gICAgICAgIHRyeSB7XHJcbiAgICAgICAgICBzb2NrLmNsb3NlKClcclxuICAgICAgICB9IGNhdGNoIHtcclxuICAgICAgICAgIC8vIFx1NURGMlx1NjVBRFx1NUYwMFxyXG4gICAgICAgIH1cclxuICAgICAgICBmaW5pc2goKVxyXG4gICAgICB9KVxyXG4gICAgfSlcclxuICB9XHJcblxyXG4gIC8qKlxyXG4gICAqIFx1NEUzQlx1NUZBQVx1NzNBRlx1RkYxQVx1OEJGQlx1NTczMFx1NTc0MCBcdTIxOTIgXHU4RkRFIFx1MjE5MiBcdTdCNDlcdTVCODNcdTY1QUQgXHUyMTkyIFx1OTAwMFx1OTA3RiBcdTIxOTIgXHU1MThEXHU2NzY1XHUzMDAyXHJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXHJcbiAgICovXHJcbiAgYXN5bmMgZnVuY3Rpb24gbG9vcChtYWtlOiBTb2NrZXRGYWN0b3J5KTogUHJvbWlzZTx2b2lkPiB7XHJcbiAgICB3aGlsZSAoIXN0b3BwZWQpIHtcclxuICAgICAgY29uc3QgdGFyZ2V0ID0gb3B0aW9ucy5lbmRwb2ludCgpXHJcbiAgICAgIGlmICghdGFyZ2V0LndzVXJsKSB7XHJcbiAgICAgICAgaWYgKCF3YXJuZWROb1VybCkge1xyXG4gICAgICAgICAgd2FybmVkTm9VcmwgPSB0cnVlXHJcbiAgICAgICAgICBsb2c/Lndhcm4oJ1Nub3dMdW1hIFx1OTE0RFx1N0Y2RVx1OTFDQ1x1NkNBMVx1OEJGQlx1NTIzMCBPbmVCb3QgV1MgXHU1NzMwXHU1NzQwXHVGRjFBXHU2NjgyXHU2NUY2XHU2NTM2XHU0RTBEXHU1MjMwXHU1QjlFXHU2NUY2XHU0RThCXHU0RUY2XHVGRjBDXHU5MTREXHU3RjZFXHU2NTM5XHU1OTdEXHU1NDBFXHU0RjFBXHU4MUVBXHU1MkE4XHU2M0E1XHU0RTBBJylcclxuICAgICAgICB9XHJcbiAgICAgICAgYXdhaXQgd2FpdE9yU3RvcChwcm9iZU1zKVxyXG4gICAgICAgIGNvbnRpbnVlXHJcbiAgICAgIH1cclxuICAgICAgd2FybmVkTm9VcmwgPSBmYWxzZVxyXG4gICAgICBhdHRlbXB0cyArPSAxXHJcbiAgICAgIGF3YWl0IGNvbm5lY3RPbmNlKG1ha2UsIHRhcmdldClcclxuICAgICAgaWYgKHN0b3BwZWQpIGJyZWFrXHJcbiAgICAgIGNvbnN0IGJhY2tvZmYgPSBNYXRoLm1pbihyZXRyeU1heE1zLCByZXRyeUJhc2VNcyAqIDIgKiogTWF0aC5taW4oY29uc2VjdXRpdmVGYWlscywgMzApKVxyXG4gICAgICBhd2FpdCB3YWl0T3JTdG9wKGJhY2tvZmYpXHJcbiAgICB9XHJcbiAgfVxyXG5cclxuICByZXR1cm4ge1xyXG4gICAgc3RhcnQoKTogdm9pZCB7XHJcbiAgICAgIGlmIChzdGFydGVkKSByZXR1cm5cclxuICAgICAgc3RhcnRlZCA9IHRydWVcclxuICAgICAgaWYgKGZhY3RvcnkgPT09IG51bGwpIHtcclxuICAgICAgICBsb2c/LmVycm9yKCdcdTVGNTNcdTUyNEQgTm9kZSBcdTZDQTFcdTY3MDkgV2ViU29ja2V0IFx1NTE2OFx1NUM0MFx1NUJGOVx1OEM2MVx1RkYwQ09uZUJvdCBcdTRFOEJcdTRFRjZcdTYzQTVcdTUxNjVcdTRFMERcdTUzRUZcdTc1MjhcdUZGMDhcdTk3MDBcdTg5ODEgTm9kZSBcdTIyNjUgMjJcdUZGMDknKVxyXG4gICAgICAgIHJldHVyblxyXG4gICAgICB9XHJcbiAgICAgIGxvb3BEb25lID0gbG9vcChmYWN0b3J5KVxyXG4gICAgfSxcclxuXHJcbiAgICBhc3luYyBzdG9wKCk6IFByb21pc2U8dm9pZD4ge1xyXG4gICAgICBzdG9wcGVkID0gdHJ1ZVxyXG4gICAgICByZWxlYXNlKClcclxuICAgICAgdHJ5IHtcclxuICAgICAgICBjdXJyZW50Py5jbG9zZSgpXHJcbiAgICAgIH0gY2F0Y2gge1xyXG4gICAgICAgIC8vIFx1NURGMlx1NjVBRFx1NUYwMFxyXG4gICAgICB9XHJcbiAgICAgIGF3YWl0IGxvb3BEb25lXHJcbiAgICB9LFxyXG5cclxuICAgIHN0YXRlKCk6IHsgY29ubmVjdGVkOiBib29sZWFuOyBhdHRlbXB0czogbnVtYmVyIH0ge1xyXG4gICAgICByZXR1cm4geyBjb25uZWN0ZWQsIGF0dGVtcHRzIH1cclxuICAgIH0sXHJcbiAgfVxyXG59XHJcbiIsICIvLyBMdW1hIFx1MDBCNyBPbmVCb3QgXHU1Mzg2XHU1M0YyXHU2RDg4XHU2MDZGXHU1MkE4XHU0RjVDXHU0RTBFXHU1RjUyXHU0RTAwXHU1MzE2XG4vL1xuLy8gXHU2NzJDXHU1QzQyXHU1M0VBXHU1MDVBXHU0RTI0XHU0RUY2XHU0RThCXHVGRjFBXHU4QzAzXHU0RTAwXHU2QjIxIGdldF9ncm91cF9tc2dfaGlzdG9yeSAvIGdldF9mcmllbmRfbXNnX2hpc3RvcnlcdUZGMENcdTYyOEFcdTUzOUZcdTU5Q0JcdTZEODhcdTYwNkZcdTVGNTJcdTRFMDBcdTUzMTZcdTYyMTAgRmVlZFJlY29yZFx1MzAwMlxuLy8gXHU0RTBEXHU1MDVBXHU5MUNEXHU4QkQ1XHUzMDAxXHU0RTBEXHU1MDVBXHU5NjUwXHU2RDQxXHUzMDAxXHU0RTBEXHU1MDVBXHU3QjU2XHU3NTY1XHUyMDE0XHUyMDE0XHU2MzkyXHU5NjFGXHU0RTBFXHU5ODg0XHU3Qjk3XHU1NzI4IHN0b3JlL2JhY2tmaWxsLnRzXHUzMDAyXG4vL1xuLy8gXHU1QjlFXHU2NUY2XHU0RThCXHU0RUY2XHU0RTBFXHU1NkRFXHU4ODY1XHU1MTcxXHU3NTI4IHRvRmVlZFJlY29yZFx1RkYwQ1x1NEZERFx1OEJDMVx1NEUyNFx1OEZCOVx1NTE5OVx1NTFGQVx1Njc2NVx1NzY4NFx1NUU0Mlx1N0I0OVx1OTUyRVx1NTNFM1x1NUY4NFx1NEUwMFx1ODFGNFx1RkYwOFx1ODlDMVx1MzAwQVFRXHU2RDg4XHU2MDZGXHU2M0E1XHU2NTM2XHU0RTBFXHU1QjU4XHU1MEE4XHU2NzNBXHU1MjM2XHUzMDBCXHUwMEE3My4zXHVGRjA5XHUzMDAyXG4vLyBcdTdGRkJcdTk4NzVcdTUzQzJcdTY1NzBcdTc1MjggbWVzc2FnZV9zZXFcdUZGMDhcdThCQkVcdThCQTFcdTY1ODdcdTY4NjNcdTY4MDdcdTRFODZcdTMwMENcdTVGQzVcdTk4N0JcdTc3MUZcdTY3M0FcdTlBOENcdThCQzFcdTMwMERcdUZGMUJcdTdGNTFcdTUxNzNcdTRFMERcdTY1MkZcdTYzMDFcdTY1RjZcdTUzRUFcdTgwRkRcdTUzRDZcdTY3MDBcdThGRDEgTiBcdTY3NjFcdTk3NjAgbWlkIFx1NTQ3RFx1NEUyRFx1RkYwOVx1MzAwMlxuXG5pbXBvcnQgdHlwZSB7IEZlZWRSZWNvcmQgfSBmcm9tICcuLi9zdG9yZS90eXBlcy5qcydcbmltcG9ydCB7IGNhbGxBY3Rpb24sIGVycm9yRGV0YWlsLCBmYWlsVGV4dCB9IGZyb20gJy4vYWN0aW9uLmpzJ1xuaW1wb3J0IHR5cGUgeyBPbmVCb3RFbmRwb2ludCB9IGZyb20gJy4vdHlwZXMuanMnXG5cbi8qKiBcdTdGNTFcdTUxNzNcdThGRDRcdTU2REVcdTc2ODRcdTRFMDBcdTY3NjFcdTUzODZcdTUzRjJcdTZEODhcdTYwNkZcdUZGMUFPbmVCb3QgdjExIFx1NkQ4OFx1NjA2Rlx1NEU4Qlx1NEVGNlx1NTNCQlx1NjM4OVx1NjNBOFx1OTAwMVx1NTkxNlx1NThGM1x1NTQwRVx1NzY4NFx1NUY2Mlx1NzJCNlx1MzAwMiAqL1xuZXhwb3J0IGludGVyZmFjZSBIaXN0b3J5TXNnIHtcbiAgLyoqIFFRIFx1NkQ4OFx1NjA2RiBpZFx1RkYwQ1x1NUU0Mlx1N0I0OVx1NEUzQlx1OTUyRVx1OTk5Nlx1OTAwOVx1MzAwMiAqL1xuICBtZXNzYWdlX2lkPzogbnVtYmVyIHwgc3RyaW5nXG4gIC8qKiBTbm93THVtYSBcdTUzRTZcdTdFRDlcdTc2ODRcdTc3MUZcdTVCOUVcdTZEODhcdTYwNkYgaWRcdUZGMENtZXNzYWdlX2lkIFx1N0YzQVx1NTkzMVx1NjVGNlx1NTE1Q1x1NUU5NVx1MzAwMiAqL1xuICByZWFsX2lkPzogbnVtYmVyIHwgc3RyaW5nXG4gIC8qKiBPbmVCb3QgbWVzc2FnZV9zZXFcdUZGMENcdTdGRkJcdTk4NzVcdTk1MUFcdTcwQjlcdTMwMDIgKi9cbiAgbWVzc2FnZV9zZXE/OiBudW1iZXIgfCBzdHJpbmdcbiAgLyoqIFx1NzlEMlx1N0VBN1x1NjVGNlx1OTVGNFx1NjIzM1x1RkYwOFx1NEUyQVx1NTIyQlx1NUI5RVx1NzNCMFx1N0VEOVx1NkJFQlx1NzlEMlx1RkYwQ3RvRmVlZFJlY29yZCBcdTRGMUFcdTUyMjRcdTY1QURcdUZGMDlcdTMwMDIgKi9cbiAgdGltZT86IG51bWJlclxuICAvKiogZ3JvdXAgLyBwcml2YXRlXHVGRjBDXHU1Mzg2XHU1M0YyXHU2M0E1XHU1M0UzXHU5MUNDXHU1M0VGXHU4MEZEXHU0RTBEXHU3RUQ5XHVGRjBDXHU2MzA5XHU4QkY3XHU2QzQyXHU3Njg0XHU0RjFBXHU4QkREXHU3QzdCXHU1NzhCXHU4OTg2XHU3NkQ2XHUzMDAyICovXG4gIG1lc3NhZ2VfdHlwZT86IHN0cmluZ1xuICAvKiogXHU1M0QxXHU5MDAxXHU4MDA1IFFRIFx1NTNGN1x1RkYwOHNlbmRlciBcdTkxQ0NcdTRFNUZcdTUzRUZcdTgwRkRcdTY3MDlcdUZGMDlcdTMwMDIgKi9cbiAgdXNlcl9pZD86IG51bWJlciB8IHN0cmluZ1xuICAvKiogXHU3RkE0XHU1M0Y3XHVGRjBDXHU3OUMxXHU4MDRBXHU2Q0ExXHU2NzA5XHUzMDAyICovXG4gIGdyb3VwX2lkPzogbnVtYmVyIHwgc3RyaW5nXG4gIC8qKiBcdTZEODhcdTYwNkZcdTZCQjVcdTY1NzBcdTdFQzRcdUZGMENcdTYyMTZcdTVCNTdcdTdCMjZcdTRFMzJcdTVGNjJcdTVGMEZcdTc2ODQgQ1EgXHU3ODAxXHUzMDAyICovXG4gIG1lc3NhZ2U/OiB1bmtub3duXG4gIC8qKiBcdTUzOUZcdTU5Q0IgQ1EgXHU3ODAxXHU2NTg3XHU2NzJDXHVGRjBDbWVzc2FnZSBcdTdGM0FcdTU5MzFcdTY1RjZcdTUxNUNcdTVFOTVcdTMwMDIgKi9cbiAgcmF3X21lc3NhZ2U/OiBzdHJpbmdcbiAgLyoqIFx1NTNEMVx1OTAwMVx1ODAwNVx1NEZFMVx1NjA2Rlx1MzAwMiAqL1xuICBzZW5kZXI/OiB7XG4gICAgdXNlcl9pZD86IG51bWJlciB8IHN0cmluZ1xuICAgIG5pY2tuYW1lPzogc3RyaW5nXG4gICAgY2FyZD86IHN0cmluZ1xuICAgIHJvbGU/OiBzdHJpbmdcbiAgfVxufVxuXG4vKiogXHU2MkM5XHU1Mzg2XHU1M0YyXHU2NUY2XHU3Njg0XHU1M0VGXHU5MDA5XHU1M0MyXHU2NTcwXHUzMDAyICovXG5leHBvcnQgaW50ZXJmYWNlIEhpc3RvcnlPcHRpb25zIHtcbiAgLyoqIFx1N0ZGQlx1OTg3NVx1OTUxQVx1NzBCOVx1RkYxQVx1NEVDRVx1OEZEOVx1NEUyQSBzZXEgXHU1RjgwXHU1NkRFXHU1M0Q2XHVGRjFCXHU0RTBEXHU0RjIwID0gXHU1M0Q2XHU2NzAwXHU4RkQxXHU0RTAwXHU5ODc1XHUzMDAyICovXG4gIHNlcT86IG51bWJlclxuICAvKiogXHU1MzU1XHU5ODc1XHU2NzYxXHU2NTcwXHVGRjBDXHU5RUQ4XHU4QkE0IDUwXHUzMDAyICovXG4gIGNvdW50PzogbnVtYmVyXG4gIC8qKiBcdThEODVcdTY1RjZcdUZGMDhcdTZCRUJcdTc5RDJcdUZGMDlcdUZGMENcdTlFRDhcdThCQTQgOCBcdTc5RDJcdTMwMDIgKi9cbiAgdGltZW91dE1zPzogbnVtYmVyXG59XG5cbi8qKiBcdTVGNTJcdTRFMDBcdTUzMTZcdTRFMDBcdTY3NjFcdTZEODhcdTYwNkZcdTY1RjZcdTc1MjhcdTUyMzBcdTc2ODRcdTU5MTZcdTkwRThcdTRGRTFcdTYwNkZcdTMwMDIgKi9cbmV4cG9ydCBpbnRlcmZhY2UgTm9ybWFsaXplT3B0aW9ucyB7XG4gIC8qKiBcdTY3M0FcdTU2NjhcdTRFQkEgUVEgXHU1M0Y3XHVGRjFBXHU3NTI4XHU2NzY1XHU1MjI0XHU1QjlBIGF0Qm90XHVGRjBDXHU0RTVGXHU3NTI4XHU2NzY1XHU1M0JCXHU2Mzg5XHU1QkY5XHU2NzNBXHU1NjY4XHU0RUJBXHU4MUVBXHU1REYxXHU3Njg0IEAgXHU2NTg3XHU2NzJDXHUzMDAyICovXG4gIHNlbGZVaW4/OiBzdHJpbmdcbn1cblxuLyoqXG4gKiBcdTYyOEFcdTY3MkFcdTc3RTVcdTUwM0NcdTY1MzZcdTdBODRcdTYyMTBcdTY3MDlcdTk2NTBcdTY1NzBcdTVCNTdcdUZGMENcdTk3NUVcdTY1NzBcdTVCNTdcdThGRDRcdTU2REUgbnVsbFx1MzAwMlxuICogQHBhcmFtIHZhbHVlIFx1NTM5Rlx1NTlDQlx1NTAzQ1x1RkYwOFx1NTNFRlx1ODBGRFx1NjYyRlx1NjU3MFx1NUI1N1x1NUI1N1x1N0IyNlx1NEUzMlx1RkYwOVx1MzAwMlxuICogQHJldHVybnMgXHU2NTcwXHU1QjU3XHU2MjE2IG51bGxcdTMwMDJcbiAqL1xuZnVuY3Rpb24gbnVtYmVyT3JOdWxsKHZhbHVlOiB1bmtub3duKTogbnVtYmVyIHwgbnVsbCB7XG4gIGNvbnN0IHBhcnNlZCA9XG4gICAgdHlwZW9mIHZhbHVlID09PSAnbnVtYmVyJyA/IHZhbHVlIDogdHlwZW9mIHZhbHVlID09PSAnc3RyaW5nJyAmJiB2YWx1ZS50cmltKCkgIT09ICcnID8gTnVtYmVyKHZhbHVlKSA6IE51bWJlci5OYU5cbiAgcmV0dXJuIE51bWJlci5pc0Zpbml0ZShwYXJzZWQpID8gcGFyc2VkIDogbnVsbFxufVxuXG4vKipcbiAqIFx1NjI4QVx1NzlEMlx1N0VBNyAvIFx1NkJFQlx1NzlEMlx1N0VBN1x1NjVGNlx1OTVGNFx1NjIzM1x1N0VERlx1NEUwMFx1NjIxMFx1NkJFQlx1NzlEMlx1RkYxQlx1N0YzQVx1NjVGNlx1OTVGNFx1OEZENFx1NTZERSAwXHVGRjA4XHU4QzAzXHU3NTI4XHU2NUI5XHU2MzA5XHUzMDBDXHU2NzJBXHU3N0U1XHU2NUY2XHU5NUY0XHUzMDBEXHU1OTA0XHU3NDA2XHVGRjA5XHUzMDAyXG4gKiBAcGFyYW0gdGltZSBcdTdGNTFcdTUxNzNcdTdFRDlcdTc2ODQgdGltZSBcdTVCNTdcdTZCQjVcdTMwMDJcbiAqIEByZXR1cm5zIFx1NkJFQlx1NzlEMlx1NjVGNlx1OTVGNFx1NjIzM1x1MzAwMlxuICovXG5mdW5jdGlvbiB0b01pbGxpcyh0aW1lOiB1bmtub3duKTogbnVtYmVyIHtcbiAgY29uc3QgdmFsdWUgPSBudW1iZXJPck51bGwodGltZSlcbiAgaWYgKHZhbHVlID09PSBudWxsIHx8IHZhbHVlIDw9IDApIHJldHVybiAwXG4gIHJldHVybiBNYXRoLnJvdW5kKHZhbHVlID4gMWUxMiA/IHZhbHVlIDogdmFsdWUgKiAxMDAwKVxufVxuXG4vKipcbiAqIFx1NjI4QVx1NkQ4OFx1NjA2Rlx1NkJCNVx1NUY1Mlx1NEUwMFx1NTMxNlx1NjIxMFx1N0VBRlx1NjU4N1x1NUI1N1x1MzAwMVx1NkJCNVx1N0M3Qlx1NTc4Qlx1MzAwMUBcdTY3M0FcdTU2NjhcdTRFQkFcdTMwMDFcdTU2REVcdTU5MERcdTc2RUVcdTY4MDdcdTMwMDJcbiAqIFx1NUI1N1x1N0IyNlx1NEUzMlx1NUY2Mlx1NUYwRlx1NzY4NCBDUSBcdTc4MDFcdTUzRUFcdTUzRDZcdTUzQkJcdTYzODkgQ1EgXHU2ODA3XHU4QkIwXHU1NDBFXHU3Njg0XHU3RUFGXHU2NTg3XHU1QjU3XHVGRjA4XHU0RTBFXHU1M0MyXHU4MDAzXHU5ODc5XHU3NkVFIGluYm91bmQuanMgXHU1NDBDXHU1M0UzXHU1Rjg0XHVGRjA5XHUzMDAyXG4gKiBAcGFyYW0gcmF3IFx1NkQ4OFx1NjA2Rlx1NkJCNVx1NjU3MFx1N0VDNFx1NjIxNlx1NTM5Rlx1NTlDQlx1NUI1N1x1N0IyNlx1NEUzMlx1MzAwMlxuICogQHBhcmFtIHNlbGZVaW4gXHU2NzNBXHU1NjY4XHU0RUJBIFFRIFx1NTNGN1x1RkYwOFx1N0E3QVx1NEUzMlx1ODg2OFx1NzkzQVx1NEUwRFx1NzdFNVx1OTA1M1x1RkYwQ1x1NkI2NFx1NjVGNlx1NEVGQlx1NEY1NSBAIFx1OTBGRFx1NjMwOVx1MzAwQ0BcdTY3RDBcdTRFQkFcdTMwMERcdThCQjBcdTVGNTVcdUZGMDlcdTMwMDJcbiAqIEByZXR1cm5zIFx1NUY1Mlx1NEUwMFx1NTMxNlx1N0VEM1x1Njc5Q1x1MzAwMlxuICovXG5mdW5jdGlvbiBub3JtYWxpemVNZXNzYWdlKFxuICByYXc6IHVua25vd24sXG4gIHNlbGZVaW46IHN0cmluZyxcbik6IHsgdGV4dDogc3RyaW5nOyBzZWdzOiBzdHJpbmdbXTsgYXRCb3Q6IGJvb2xlYW47IHJlcGx5VG86IHN0cmluZyB8IG51bGwgfSB7XG4gIGNvbnN0IHNlZ3M6IHN0cmluZ1tdID0gW11cbiAgY29uc3QgdGV4dHM6IHN0cmluZ1tdID0gW11cbiAgbGV0IGF0Qm90ID0gZmFsc2VcbiAgbGV0IHJlcGx5VG86IHN0cmluZyB8IG51bGwgPSBudWxsXG5cbiAgY29uc3Qgc2VnbWVudHM6IHVua25vd25bXSA9IEFycmF5LmlzQXJyYXkocmF3KVxuICAgID8gcmF3XG4gICAgOiB0eXBlb2YgcmF3ID09PSAnc3RyaW5nJ1xuICAgICAgPyBbeyB0eXBlOiAndGV4dCcsIGRhdGE6IHsgdGV4dDogcmF3LnJlcGxhY2UoL1xcW0NROlteXFxdXSpcXF0vZywgJycpIH0gfV1cbiAgICAgIDogW11cblxuICBmb3IgKGNvbnN0IGl0ZW0gb2Ygc2VnbWVudHMpIHtcbiAgICBpZiAoIWl0ZW0gfHwgdHlwZW9mIGl0ZW0gIT09ICdvYmplY3QnKSBjb250aW51ZVxuICAgIGNvbnN0IHNlZyA9IGl0ZW0gYXMgeyB0eXBlPzogdW5rbm93bjsgZGF0YT86IHVua25vd24gfVxuICAgIGNvbnN0IHR5cGUgPSB0eXBlb2Ygc2VnLnR5cGUgPT09ICdzdHJpbmcnID8gc2VnLnR5cGUgOiAnJ1xuICAgIGNvbnN0IGRhdGEgPSAoc2VnLmRhdGEgJiYgdHlwZW9mIHNlZy5kYXRhID09PSAnb2JqZWN0JyA/IHNlZy5kYXRhIDoge30pIGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+XG4gICAgaWYgKHR5cGUpIHNlZ3MucHVzaCh0eXBlKVxuICAgIHN3aXRjaCAodHlwZSkge1xuICAgICAgY2FzZSAndGV4dCc6XG4gICAgICAgIHRleHRzLnB1c2goU3RyaW5nKGRhdGEudGV4dCA/PyAnJykpXG4gICAgICAgIGJyZWFrXG4gICAgICBjYXNlICdhdCc6IHtcbiAgICAgICAgY29uc3QgcXEgPSBTdHJpbmcoZGF0YS5xcSA/PyAnJylcbiAgICAgICAgaWYgKHNlbGZVaW4gIT09ICcnICYmIHFxID09PSBzZWxmVWluKSBhdEJvdCA9IHRydWVcbiAgICAgICAgZWxzZSB0ZXh0cy5wdXNoKGBAJHtTdHJpbmcoZGF0YS5uYW1lID8/IHFxKX0gYClcbiAgICAgICAgYnJlYWtcbiAgICAgIH1cbiAgICAgIGNhc2UgJ3JlcGx5JzpcbiAgICAgICAgcmVwbHlUbyA9IFN0cmluZyhkYXRhLmlkID8/ICcnKSB8fCBudWxsXG4gICAgICAgIGJyZWFrXG4gICAgICBjYXNlICdmYWNlJzpcbiAgICAgICAgdGV4dHMucHVzaCgnW1x1ODg2OFx1NjBDNV0nKVxuICAgICAgICBicmVha1xuICAgICAgY2FzZSAnbWZhY2UnOlxuICAgICAgICB0ZXh0cy5wdXNoKCdbXHU4ODY4XHU2MEM1XHU1MzA1XScpXG4gICAgICAgIGJyZWFrXG4gICAgICBjYXNlICdpbWFnZSc6XG4gICAgICAgIHRleHRzLnB1c2goJ1tcdTU2RkVcdTcyNDddJylcbiAgICAgICAgYnJlYWtcbiAgICAgIGNhc2UgJ3JlY29yZCc6XG4gICAgICAgIHRleHRzLnB1c2goJ1tcdThCRURcdTk3RjNdJylcbiAgICAgICAgYnJlYWtcbiAgICAgIGNhc2UgJ3ZpZGVvJzpcbiAgICAgICAgdGV4dHMucHVzaCgnW1x1ODlDNlx1OTg5MV0nKVxuICAgICAgICBicmVha1xuICAgICAgY2FzZSAnZmlsZSc6XG4gICAgICAgIHRleHRzLnB1c2goYFtcdTY1ODdcdTRFRjYgJHtTdHJpbmcoZGF0YS5uYW1lID8/IGRhdGEuZmlsZSA/PyAnJyl9XWApXG4gICAgICAgIGJyZWFrXG4gICAgICBjYXNlICdqc29uJzpcbiAgICAgIGNhc2UgJ3htbCc6XG4gICAgICAgIHRleHRzLnB1c2goJ1tcdTUzNjFcdTcyNDdcdTZEODhcdTYwNkZdJylcbiAgICAgICAgYnJlYWtcbiAgICAgIGNhc2UgJ3Bva2UnOlxuICAgICAgICB0ZXh0cy5wdXNoKCdbXHU2MjMzXHU0RTAwXHU2MjMzXScpXG4gICAgICAgIGJyZWFrXG4gICAgICBjYXNlICdmb3J3YXJkJzpcbiAgICAgICAgdGV4dHMucHVzaCgnW1x1NTQwOFx1NUU3Nlx1OEY2Q1x1NTNEMV0nKVxuICAgICAgICBicmVha1xuICAgICAgZGVmYXVsdDpcbiAgICAgICAgYnJlYWtcbiAgICB9XG4gIH1cblxuICAvLyBAIFx1NkJCNVx1ODFFQVx1NUUyNlx1NUMzRVx1OTY4Rlx1N0E3QVx1NjgzQ1x1RkYwQ1x1NzI0N1x1NkJCNVx1OTk5Nlx1NUMzRVx1NTNDOFx1NUUzOFx1NjcwOVx1N0E3QVx1NjgzQ1x1RkYxQVx1NTQwOFx1NUU3Nlx1NTQwRVx1NjI4QVx1OEZERVx1N0VFRFx1N0E3QVx1NjgzQ1x1NjUzNlx1NjIxMFx1NEUwMFx1NEUyQVx1RkYwQ1x1OTA3Rlx1NTE0RFx1MzAwQ0BcdTY3NEVcdTU2REIgIFx1NEUwMFx1OEQ3N1x1MzAwRFxuICBjb25zdCB0ZXh0ID0gdGV4dHNcbiAgICAuam9pbignJylcbiAgICAucmVwbGFjZSgvWyBcXHRdezIsfS9nLCAnICcpXG4gICAgLnJlcGxhY2UoL1xccytcXG4vZywgJ1xcbicpXG4gICAgLnRyaW0oKVxuICByZXR1cm4geyB0ZXh0LCBzZWdzLCBhdEJvdCwgcmVwbHlUbyB9XG59XG5cbi8qKlxuICogXHU2MjhBIE9uZUJvdCBcdTUzOUZcdTU5Q0JcdTZEODhcdTYwNkZcdTVGNTJcdTRFMDBcdTUzMTZcdTYyMTAgZmVlZCBcdThCQjBcdTVGNTVcdTMwMDJcbiAqIFx1NUI5RVx1NjVGNlx1NEU4Qlx1NEVGNlx1NEUwRVx1NTM4Nlx1NTNGMlx1NTZERVx1ODg2NVx1OTBGRFx1OEQ3MFx1OEZEOVx1NEUwMFx1NEVGRFx1RkYwQ1x1NEZERFx1OEJDMVx1NUU0Mlx1N0I0OVx1OTUyRVx1RkYwOG1pZCAvIHNlcSAvIFx1NTE4NVx1NUJCOVx1NTRDOFx1NUUwQ1x1RkYwOVx1NTNFM1x1NUY4NFx1NEUwMFx1ODFGNFx1MzAwMlxuICogQHBhcmFtIG1zZyBcdTUzOUZcdTU5Q0JcdTZEODhcdTYwNkZcdTMwMDJcbiAqIEBwYXJhbSBjaGF0SWQgXHU0RjFBXHU4QkREIGlkXHVGRjA4J2dyb3VwOjEyMycgfCAncHJpdmF0ZTo3ODknXHVGRjA5XHUzMDAyXG4gKiBAcGFyYW0gYmYgXHU1NkRFXHU4ODY1XHU1MzlGXHU1NkUwXHVGRjFCXHU1QjlFXHU2NUY2XHU2RDg4XHU2MDZGXHU0RjIwIG51bGxcdTMwMDJcbiAqIEBwYXJhbSBvcHRpb25zLnNlbGZVaW4gXHU2NzNBXHU1NjY4XHU0RUJBIFFRIFx1NTNGN1x1RkYwQ1x1NzUyOFx1Njc2NVx1NTIyNFx1NUI5QSBhdEJvdFx1MzAwMlxuICogQHJldHVybnMgZmVlZCBcdThCQjBcdTVGNTVcdTMwMDJcbiAqL1xuZXhwb3J0IGZ1bmN0aW9uIHRvRmVlZFJlY29yZChcbiAgbXNnOiBIaXN0b3J5TXNnLFxuICBjaGF0SWQ6IHN0cmluZyxcbiAgYmY6IEZlZWRSZWNvcmRbJ2JmJ10sXG4gIG9wdGlvbnM6IE5vcm1hbGl6ZU9wdGlvbnMgPSB7fSxcbik6IEZlZWRSZWNvcmQge1xuICBjb25zdCBzZW5kZXIgPSBtc2cuc2VuZGVyID8/IHt9XG4gIGNvbnN0IHVpZCA9IFN0cmluZyhzZW5kZXIudXNlcl9pZCA/PyBtc2cudXNlcl9pZCA/PyAnJylcbiAgY29uc3QgbWVzc2FnZUlkID0gbXNnLm1lc3NhZ2VfaWQgPz8gbXNnLnJlYWxfaWRcbiAgY29uc3Qgbm9ybWFsaXplZCA9IG5vcm1hbGl6ZU1lc3NhZ2UobXNnLm1lc3NhZ2UgPz8gbXNnLnJhd19tZXNzYWdlLCBvcHRpb25zLnNlbGZVaW4gPz8gJycpXG5cbiAgcmV0dXJuIHtcbiAgICB2OiAxLFxuICAgIGNoYXRJZCxcbiAgICBraW5kOiBjaGF0SWQuc3RhcnRzV2l0aCgnZ3JvdXA6JykgPyAnZ3JvdXAnIDogJ3ByaXZhdGUnLFxuICAgIG1pZDogbWVzc2FnZUlkID09PSB1bmRlZmluZWQgfHwgbWVzc2FnZUlkID09PSBudWxsIHx8IG1lc3NhZ2VJZCA9PT0gJycgPyBudWxsIDogU3RyaW5nKG1lc3NhZ2VJZCksXG4gICAgc2VxOiBudW1iZXJPck51bGwobXNnLm1lc3NhZ2Vfc2VxKSxcbiAgICBhdDogdG9NaWxsaXMobXNnLnRpbWUpLFxuICAgIHVpZCxcbiAgICBuaWNrOiBTdHJpbmcoc2VuZGVyLmNhcmQgfHwgc2VuZGVyLm5pY2tuYW1lIHx8IHVpZCksXG4gICAgcm9sZTogU3RyaW5nKHNlbmRlci5yb2xlID8/ICcnKSxcbiAgICB0ZXh0OiBub3JtYWxpemVkLnRleHQsXG4gICAgc2Vnczogbm9ybWFsaXplZC5zZWdzLFxuICAgIGF0Qm90OiBub3JtYWxpemVkLmF0Qm90LFxuICAgIHJlcGx5VG86IG5vcm1hbGl6ZWQucmVwbHlUbyxcbiAgICByZWNhbGxlZDogZmFsc2UsXG4gICAgc3JjOiBiZiA9PT0gbnVsbCA/ICdsaXZlJyA6ICdiYWNrZmlsbCcsXG4gICAgYmYsXG4gIH1cbn1cblxuLyoqXG4gKiBcdTRFQ0VcdTdGNTFcdTUxNzNcdTU0Q0RcdTVFOTRcdTkxQ0NcdTUzRDZcdTUxRkFcdTZEODhcdTYwNkZcdTY1NzBcdTdFQzRcdUZGMDhcdTUxN0NcdTVCQjkgZGF0YS5tZXNzYWdlcyBcdTRFMEVcdTk4NzZcdTVDNDIgbWVzc2FnZXMgXHU0RTI0XHU3OUNEXHU1MzA1XHU2Q0Q1XHVGRjA5XHUzMDAyXG4gKiBAcGFyYW0ganNvbiBcdTdGNTFcdTUxNzNcdTU0Q0RcdTVFOTRcdTMwMDJcbiAqIEByZXR1cm5zIFx1NkQ4OFx1NjA2Rlx1NjU3MFx1N0VDNFx1RkYwOFx1OTc1RVx1NUJGOVx1OEM2MVx1Njc2MVx1NzZFRVx1NzZGNFx1NjNBNVx1NEUyMlx1NUYwM1x1RkYwOVx1MzAwMlxuICovXG5mdW5jdGlvbiBtZXNzYWdlc09mKGpzb246IFJlY29yZDxzdHJpbmcsIHVua25vd24+KTogSGlzdG9yeU1zZ1tdIHtcbiAgY29uc3QgZGF0YSA9IGpzb24uZGF0YSAmJiB0eXBlb2YganNvbi5kYXRhID09PSAnb2JqZWN0JyA/IChqc29uLmRhdGEgYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj4pIDoge31cbiAgY29uc3QgbGlzdCA9IGRhdGEubWVzc2FnZXMgPz8ganNvbi5tZXNzYWdlc1xuICByZXR1cm4gQXJyYXkuaXNBcnJheShsaXN0KSA/IGxpc3QuZmlsdGVyKChpdGVtKTogaXRlbSBpcyBIaXN0b3J5TXNnID0+IEJvb2xlYW4oaXRlbSkgJiYgdHlwZW9mIGl0ZW0gPT09ICdvYmplY3QnKSA6IFtdXG59XG5cbi8qKlxuICogXHU2MkM5XHU0RTAwXHU5ODc1XHU1Mzg2XHU1M0YyXHU2RDg4XHU2MDZGXHVGRjA4XHU3RkE0IC8gXHU3OUMxXHU4MDRBXHU1MTcxXHU3NTI4XHVGRjA5XHUzMDAyXG4gKiBAcGFyYW0gZW5kcG9pbnQgXHU3RjUxXHU1MTczXHU1NzMwXHU1NzQwXHUzMDAyXG4gKiBAcGFyYW0gYWN0aW9uIFx1NTJBOFx1NEY1Q1x1NTQwRFx1MzAwMlxuICogQHBhcmFtIGlkRmllbGQgXHU0RjFBXHU4QkREIGlkIFx1NzY4NFx1NUI1N1x1NkJCNVx1NTQwRFx1RkYwOGdyb3VwX2lkIC8gdXNlcl9pZFx1RkYwOVx1MzAwMlxuICogQHBhcmFtIGlkIFx1NEYxQVx1OEJERFx1NTNGN1x1MzAwMlxuICogQHBhcmFtIG9wdHMgXHU3RkZCXHU5ODc1XHU0RTBFXHU4RDg1XHU2NUY2XHU1M0MyXHU2NTcwXHUzMDAyXG4gKiBAcmV0dXJucyBcdTUzOUZcdTU5Q0JcdTZEODhcdTYwNkZcdTY1NzBcdTdFQzRcdUZGMUJcdTU5MzFcdThEMjVcdTYyOUJcdTk1MTlcdUZGMDhcdTk1MTlcdThCRUZcdTRGRTFcdTYwNkZcdTU0MkJcdTUzOUZcdTU2RTBcdUZGMDlcdUZGMENcdTRFMERcdTkxQ0RcdThCRDVcdTMwMDJcbiAqL1xuYXN5bmMgZnVuY3Rpb24gZmV0Y2hIaXN0b3J5KFxuICBlbmRwb2ludDogT25lQm90RW5kcG9pbnQsXG4gIGFjdGlvbjogc3RyaW5nLFxuICBpZEZpZWxkOiAnZ3JvdXBfaWQnIHwgJ3VzZXJfaWQnLFxuICBpZDogc3RyaW5nLFxuICBvcHRzOiBIaXN0b3J5T3B0aW9ucyxcbik6IFByb21pc2U8SGlzdG9yeU1zZ1tdPiB7XG4gIGlmICghZW5kcG9pbnQuaHR0cFVybCkgdGhyb3cgbmV3IEVycm9yKCdcdTZDQTFcdTY3MDkgT25lQm90IEhUVFAgXHU1NzMwXHU1NzQwXHVGRjFBXHU4QkY3XHU1MTQ4XHU1NzI4IFNub3dMdW1hIFx1NjNBN1x1NTIzNlx1NTNGMFx1OTFDQ1x1NUYwMFx1NEUwMFx1NEUyQSBIVFRQIFx1NjcwRFx1NTJBMScpXG4gIGNvbnN0IG51bWVyaWMgPSBOdW1iZXIoU3RyaW5nKGlkIHx8ICcnKS50cmltKCkpXG4gIGlmICghTnVtYmVyLmlzSW50ZWdlcihudW1lcmljKSB8fCBudW1lcmljIDw9IDApIHRocm93IG5ldyBFcnJvcihgJHtpZEZpZWxkfSBcdTRFMERcdTU0MDhcdTZDRDVcdUZGMUEke2lkfWApXG5cbiAgY29uc3QgcGF5bG9hZDogUmVjb3JkPHN0cmluZywgdW5rbm93bj4gPSB7IFtpZEZpZWxkXTogbnVtZXJpYywgY291bnQ6IG9wdHMuY291bnQgPz8gNTAgfVxuICBpZiAob3B0cy5zZXEgIT09IHVuZGVmaW5lZCkgcGF5bG9hZC5tZXNzYWdlX3NlcSA9IG9wdHMuc2VxXG5cbiAgbGV0IGpzb246IFJlY29yZDxzdHJpbmcsIHVua25vd24+XG4gIHRyeSB7XG4gICAganNvbiA9IGF3YWl0IGNhbGxBY3Rpb24oZW5kcG9pbnQsIGFjdGlvbiwgcGF5bG9hZCwgb3B0cy50aW1lb3V0TXMgPz8gODAwMClcbiAgfSBjYXRjaCAoZXJyb3IpIHtcbiAgICB0aHJvdyBuZXcgRXJyb3IoYCR7YWN0aW9ufSBcdThCRjdcdTZDNDJcdTU5MzFcdThEMjVcdUZGMUEke2Vycm9yRGV0YWlsKGVycm9yKX1gKVxuICB9XG4gIGlmICghKGpzb24uc3RhdHVzID09PSAnb2snIHx8IGpzb24ucmV0Y29kZSA9PT0gMCkpIHRocm93IG5ldyBFcnJvcihgJHthY3Rpb259IFx1NTkzMVx1OEQyNVx1RkYxQSR7ZmFpbFRleHQoanNvbil9YClcbiAgcmV0dXJuIG1lc3NhZ2VzT2YoanNvbilcbn1cblxuLyoqXG4gKiBcdTYyQzlcdTdGQTRcdTgwNEFcdTUzODZcdTUzRjJcdTMwMDJcbiAqIEBwYXJhbSBlbmRwb2ludCBcdTdGNTFcdTUxNzNcdTU3MzBcdTU3NDBcdTMwMDJcbiAqIEBwYXJhbSBncm91cElkIFx1N0ZBNFx1NTNGN1x1MzAwMlxuICogQHBhcmFtIG9wdHMgXHU3RkZCXHU5ODc1XHU0RTBFXHU4RDg1XHU2NUY2XHU1M0MyXHU2NTcwXHUzMDAyXG4gKiBAcmV0dXJucyBcdTUzOUZcdTU5Q0JcdTZEODhcdTYwNkZcdTY1NzBcdTdFQzRcdUZGMDhcdTdGNTFcdTUxNzNcdTdFRDlcdTc2ODRcdTk4N0FcdTVFOEZcdUZGMENcdTkwMUFcdTVFMzhcdTYzMDlcdTY1RjZcdTk1RjRcdTUzNDdcdTVFOEZcdUZGMDlcdTMwMDJcbiAqL1xuZXhwb3J0IGFzeW5jIGZ1bmN0aW9uIGZldGNoR3JvdXBIaXN0b3J5KFxuICBlbmRwb2ludDogT25lQm90RW5kcG9pbnQsXG4gIGdyb3VwSWQ6IHN0cmluZyxcbiAgb3B0czogSGlzdG9yeU9wdGlvbnMgPSB7fSxcbik6IFByb21pc2U8SGlzdG9yeU1zZ1tdPiB7XG4gIHJldHVybiBmZXRjaEhpc3RvcnkoZW5kcG9pbnQsICdnZXRfZ3JvdXBfbXNnX2hpc3RvcnknLCAnZ3JvdXBfaWQnLCBncm91cElkLCBvcHRzKVxufVxuXG4vKipcbiAqIFx1NjJDOVx1NzlDMVx1ODA0QVx1NTM4Nlx1NTNGMlx1MzAwMlxuICogQHBhcmFtIGVuZHBvaW50IFx1N0Y1MVx1NTE3M1x1NTczMFx1NTc0MFx1MzAwMlxuICogQHBhcmFtIHVzZXJJZCBcdTVCRjlcdTY1QjkgUVEgXHU1M0Y3XHUzMDAyXG4gKiBAcGFyYW0gb3B0cyBcdTdGRkJcdTk4NzVcdTRFMEVcdThEODVcdTY1RjZcdTUzQzJcdTY1NzBcdTMwMDJcbiAqIEByZXR1cm5zIFx1NTM5Rlx1NTlDQlx1NkQ4OFx1NjA2Rlx1NjU3MFx1N0VDNFx1MzAwMlxuICovXG5leHBvcnQgYXN5bmMgZnVuY3Rpb24gZmV0Y2hGcmllbmRIaXN0b3J5KFxuICBlbmRwb2ludDogT25lQm90RW5kcG9pbnQsXG4gIHVzZXJJZDogc3RyaW5nLFxuICBvcHRzOiBIaXN0b3J5T3B0aW9ucyA9IHt9LFxuKTogUHJvbWlzZTxIaXN0b3J5TXNnW10+IHtcbiAgcmV0dXJuIGZldGNoSGlzdG9yeShlbmRwb2ludCwgJ2dldF9mcmllbmRfbXNnX2hpc3RvcnknLCAndXNlcl9pZCcsIHVzZXJJZCwgb3B0cylcbn1cbiIsICIvLyBMdW1hIFx1MDBCNyBcdTRGMUFcdThCRERcdThCRkJcdTUxOTlcdTY3NDNcdTk2NTBcdUZGMDhcdTY3MkNcdTVDNDJcdTRFMERcdTRGOURcdThENTZcdTRFRkJcdTRGNTUgRFNIIC8gT25lQm90IFx1NEVFM1x1NzgwMVx1RkYwOVxuLy9cbi8vIFx1OEJCRVx1OEJBMVx1ODlDMVx1MzAwQVFRIFx1NkQ4OFx1NjA2Rlx1NjNBNVx1NjUzNlx1NEUwRVx1NUI1OFx1NTBBOFx1NjczQVx1NTIzNlx1MzAwQlx1MDBBN1x1NEU4Q1x1RkYxQVx1NkJDRlx1NEUyQVx1NEYxQVx1OEJERFx1NEUyNFx1NEUyQVx1NzJFQ1x1N0FDQlx1NUYwMFx1NTE3M1x1RkYwQ1xuLy8gICBcdThCRkJcdTY3NDNcdTk2NTAgPSBcdTUxNDFcdThCQjhcdTYzQTVcdTY1MzZcdTMwMDFcdTVCNThcdTUwQThcdTMwMDFcdTZEODhcdThEMzlcdThCRTVcdTRGMUFcdThCRERcdTc2ODRcdTZEODhcdTYwNkZcdUZGMDhcdTRFOEJcdTRFRjZcdTUxNjVcdTUzRTNcdTdCMkNcdTRFMDBcdTkwNTNcdTk1RjhcdUZGMENcdTdCQTFcdTUyMzBcdTg0M0RcdTc2RDhcdUZGMDlcdUZGMUJcbi8vICAgXHU1MTk5XHU2NzQzXHU5NjUwID0gXHU1MTQxXHU4QkI4XHU1NDExXHU4QkU1XHU0RjFBXHU4QkREXHU1M0QxXHU5MDAxXHU0RUZCXHU0RjU1XHU1MTg1XHU1QkI5XHVGRjA4XHU2Mjk1XHU5MDEyXHU1QzQyXHU1NTJGXHU0RTAwXHU1MUZBXHU1M0UzXHU2OEMwXHU2N0U1XHVGRjA5XHUzMDAyXG4vL1xuLy8gXHU0RTA5XHU2NzYxXHU3ODZDXHU4OUM0XHU1MjE5XHVGRjFBXG4vLyAgIDEuIFx1NEUzQlx1NEVCQVx1NzlDMVx1ODA0QVx1NjA1Mlx1NEUzQVx1OEJGQiArIFx1NTE5OVx1RkYwQ1x1NzUzMVx1NEVFM1x1NzgwMVx1NzdFRFx1OERFRlx1NEZERFx1OEJDMVx1RkYwQ1x1NEUwRFx1NTE5OVx1OEZEQiBhY2Nlc3MuanNvblx1RkYwOFx1OTY5MFx1NzlDMVx1OTc2Mlx1NjcwMFx1NUMwRlx1RkYwOVx1RkYxQlxuLy8gICAyLiBcdTY3NDNcdTk2NTBcdTRFMDBcdTVGOEJcdTY3RTVcdTUxODVcdTVCNThcdTcwRURcdTg4NjhcdUZGMENcdTZCQ0ZcdTZCMjFcdTczQjBcdTY3RTVcdTVGNTNcdTRFMEJcdTUwM0NcdUZGMENcdTRFMERcdTdGMTNcdTVCNThcdTUyMjRcdTVCOUFcdTdFRDNcdTY3OUNcdUZGMDhcdTY0QTRcdTk1MDBcdTdBQ0JcdTUzNzNcdTc1MUZcdTY1NDhcdUZGMDlcdUZGMUJcbi8vICAgMy4gXHU1M0VBXHU2NzA5IGZhbHNlIFx1MjE5MiB0cnVlIC8gdHJ1ZSBcdTIxOTIgZmFsc2UgXHU2MjREXHU3Qjk3XHU1M0Q4XHU2NkY0XHVGRjBDXHU5MUNEXHU1OTBEXHU2Mzg4XHU0RTg4XHU0RTBEXHU5MUNEXHU1MTk5XHU2NTg3XHU0RUY2XHUzMDAyXG5cbmltcG9ydCB7IGV4aXN0c1N5bmMgfSBmcm9tICdub2RlOmZzJ1xuaW1wb3J0IHsgam9pbiB9IGZyb20gJ25vZGU6cGF0aCdcblxuaW1wb3J0IHR5cGUgeyBMb2dTaW5rIH0gZnJvbSAnLi4vbG9nZ2VyLmpzJ1xuaW1wb3J0IHsgZGF0YURpciBhcyBsdW1hRGF0YURpciwgcmVhZEpzb24sIHdyaXRlSnNvbiB9IGZyb20gJy4uL3N0b3JlLmpzJ1xuXG4vKiogXHU0RTAwXHU0RTJBXHU0RjFBXHU4QkREXHU3Njg0XHU2NzQzXHU5NjUwXHU4QkIwXHU1RjU1XHVGRjA4YWNjZXNzLmpzb24gXHU3Njg0XHU0RTAwXHU2ODNDXHVGRjA5XHUzMDAyICovXG5leHBvcnQgaW50ZXJmYWNlIENoYXRQZXJtcyB7XG4gIC8qKiBcdThCRkJcdTY3NDNcdTk2NTBcdUZGMUFcdTUxNDFcdThCQjhcdTYzQTVcdTY1MzZcdTMwMDFcdTVCNThcdTUwQThcdTMwMDFcdTZEODhcdThEMzlcdThCRTVcdTRGMUFcdThCRERcdTc2ODRcdTZEODhcdTYwNkZcdTMwMDIgKi9cbiAgcmVhZDogYm9vbGVhblxuICAvKiogXHU1MTk5XHU2NzQzXHU5NjUwXHVGRjFBXHU1MTQxXHU4QkI4XHU1NDExXHU4QkU1XHU0RjFBXHU4QkREXHU1M0QxXHU5MDAxXHU0RUZCXHU0RjU1XHU1MTg1XHU1QkI5XHUzMDAyICovXG4gIHdyaXRlOiBib29sZWFuXG4gIC8qKiBcdThCRkJcdTY3NDNcdTk2NTBcdTYzODhcdTRFODhcdTY1RjZcdTUyM0JcdUZGMDhtc1x1RkYwOVx1RkYwQ1x1NTM4Nlx1NTNGMlx1NTZERVx1ODg2NVx1NzY4NFx1OEQ3N1x1NzBCOVx1NTIyNFx1NUI5QVx1NzUyOFx1RkYxQlx1NEVDRVx1NjcyQVx1NjM4OFx1NEU4OFx1NEUzQSBudWxsXHUzMDAyICovXG4gIHJlYWRHcmFudGVkQXQ6IG51bWJlciB8IG51bGxcbiAgLyoqIFx1NTE5OVx1Njc0M1x1OTY1MFx1NjM4OFx1NEU4OFx1NjVGNlx1NTIzQlx1RkYwOG1zXHVGRjA5XHUzMDAyICovXG4gIHdyaXRlR3JhbnRlZEF0OiBudW1iZXIgfCBudWxsXG4gIC8qKiBcdThCRkJcdTY3NDNcdTk2NTBcdTY0QTRcdTk1MDBcdTY1RjZcdTUyM0JcdUZGMDhtc1x1RkYwOVx1RkYwQ1x1NzUyOFx1Njc2NVx1ODlFM1x1OTFDQVx1MzAwQ1x1OEZEOVx1NkJCNVx1NjVGNlx1OTVGNFx1NEUzQVx1NEVDMFx1NEU0OFx1NkNBMVx1NjcwOVx1OEJFNVx1NEYxQVx1OEJERFx1NzY4NFx1NkQ4OFx1NjA2Rlx1MzAwRFx1MzAwMiAqL1xuICByZXZva2VkUmVhZEF0OiBudW1iZXIgfCBudWxsXG4gIC8qKiBcdTUxOTlcdTY3NDNcdTk2NTBcdTY0QTRcdTk1MDBcdTY1RjZcdTUyM0JcdUZGMDhtc1x1RkYwOVx1MzAwMiAqL1xuICByZXZva2VkV3JpdGVBdDogbnVtYmVyIHwgbnVsbFxufVxuXG4vKiogXHU2NzQzXHU5NjUwXHU1MUZBXHU1M0UzXHVGRjFBXHU0RThCXHU0RUY2XHU1MTY1XHU1M0UzXHU0RTBFXHU2Mjk1XHU5MDEyXHU1QzQyXHU1M0VBXHU3NTI4XHU4RkQ5XHU1MUUwXHU0RTJBXHU2NUI5XHU2Q0Q1XHVGRjBDXHU0RTBEXHU3OEIwXHU1QjU4XHU1MEE4XHU3RUM2XHU4MjgyXHUzMDAyICovXG5leHBvcnQgaW50ZXJmYWNlIEFjY2Vzc1N0b3JlIHtcbiAgLyoqIFx1OEJFNVx1NEYxQVx1OEJERFx1NzNCMFx1NTcyOFx1ODBGRFx1NEUwRFx1ODBGRFx1OEJGQlx1RkYwOFx1NEUzQlx1NEVCQVx1NzlDMVx1ODA0QVx1NjA1Mlx1NEUzQSB0cnVlXHVGRjA5XHUzMDAyICovXG4gIGNhblJlYWQoY2hhdElkOiBzdHJpbmcpOiBib29sZWFuXG4gIC8qKiBcdThCRTVcdTRGMUFcdThCRERcdTczQjBcdTU3MjhcdTgwRkRcdTRFMERcdTgwRkRcdTUxOTlcdUZGMDhcdTRFM0JcdTRFQkFcdTc5QzFcdTgwNEFcdTYwNTJcdTRFM0EgdHJ1ZVx1RkYwOVx1MzAwMiAqL1xuICBjYW5Xcml0ZShjaGF0SWQ6IHN0cmluZyk6IGJvb2xlYW5cbiAgLyoqIFx1NjM4OFx1NEU4OFx1OEJGQlx1Njc0M1x1OTY1MFx1RkYxQlx1OEZENFx1NTZERVx1NjYyRlx1NTQyNlx1NzcxRlx1NzY4NFx1NTNEMVx1NzUxRlx1NEU4NiBmYWxzZSBcdTIxOTIgdHJ1ZVx1RkYwOFx1NTZERVx1ODg2NVx1OTYxRlx1NTIxN1x1OTc2MFx1NUI4M1x1ODlFNlx1NTNEMVx1RkYwOVx1MzAwMiAqL1xuICBncmFudFJlYWQoY2hhdElkOiBzdHJpbmcpOiB7IGNoYW5nZWQ6IGJvb2xlYW4gfVxuICAvKiogXHU2NEE0XHU5NTAwXHU4QkZCXHU2NzQzXHU5NjUwXHVGRjA4XHU1REYyXHU1QjU4XHU2NTcwXHU2MzZFXHU0RkREXHU3NTU5XHVGRjBDXHU1M0VBXHU2NjJGXHU1MDVDXHU2QjYyXHU2M0E1XHU2NTM2XHU0RTBFXHU2RDg4XHU4RDM5XHVGRjA5XHUzMDAyICovXG4gIHJldm9rZVJlYWQoY2hhdElkOiBzdHJpbmcpOiB7IGNoYW5nZWQ6IGJvb2xlYW4gfVxuICAvKiogXHU2Mzg4XHU0RTg4XHU1MTk5XHU2NzQzXHU5NjUwXHUzMDAyICovXG4gIGdyYW50V3JpdGUoY2hhdElkOiBzdHJpbmcpOiB7IGNoYW5nZWQ6IGJvb2xlYW4gfVxuICAvKiogXHU2NEE0XHU5NTAwXHU1MTk5XHU2NzQzXHU5NjUwXHVGRjA4XHU3QUNCXHU1MzczXHU3NTFGXHU2NTQ4XHVGRjBDXHU2Mjk1XHU5MDEyXHU1QzQyXHU0RTBCXHU2QjIxXHU2OEMwXHU2N0U1XHU1QzMxXHU2MkQyXHVGRjA5XHUzMDAyICovXG4gIHJldm9rZVdyaXRlKGNoYXRJZDogc3RyaW5nKTogeyBjaGFuZ2VkOiBib29sZWFuIH1cbiAgLyoqIFx1NTIxN1x1NTFGQVx1NjI0MFx1NjcwOVx1ODQzRFx1OEZDN1x1NzZEOFx1NzY4NFx1NEYxQVx1OEJERFx1Njc0M1x1OTY1MFx1RkYwOFx1NEUwRFx1NTQyQlx1NEUzQlx1NEVCQVx1NzlDMVx1ODA0QVx1RkYwOVx1RkYwQ1x1NjMwOSBjaGF0SWQgXHU2MzkyXHU1RThGXHUzMDAyICovXG4gIGxpc3QoKTogQXJyYXk8eyBjaGF0SWQ6IHN0cmluZyB9ICYgQ2hhdFBlcm1zPlxuICAvKiogXHU0RTNCXHU0RUJBXHU3OUMxXHU4MDRBXHU3Njg0XHU0RjFBXHU4QkREIGlkXHVGRjA4XHU1RjYyXHU1OTgyIHByaXZhdGU6MTAwMDFcdUZGMDlcdUZGMUJcdTZDQTFcdTkxNERcdTRFM0JcdTRFQkFcdTUzRjdcdTY1RjZcdTRFM0FcdTdBN0FcdTRFMzJcdTMwMDIgKi9cbiAgb3duZXJDaGF0SWQoKTogc3RyaW5nXG59XG5cbi8qKiBcdTUyMUJcdTVFRkFcdTY3NDNcdTk2NTBcdTg4NjhcdTYyNDBcdTk3MDBcdTc2ODRcdTRGOURcdThENTZcdTMwMDIgKi9cbmV4cG9ydCBpbnRlcmZhY2UgQWNjZXNzT3B0aW9ucyB7XG4gIC8qKiBcdTY1NzBcdTYzNkVcdTc2RUVcdTVGNTVcdUZGMUJcdTRFMERcdTRGMjBcdTUyMTlcdTc1Mjggc3RvcmUudHMgXHU3Njg0IGRhdGFEaXIoKVx1RkYwOFx1NTNENyBMVU1BX0RBVEFfRElSIFx1NUY3MVx1NTRDRFx1RkYwOVx1MzAwMiAqL1xuICBkYXRhRGlyPzogc3RyaW5nXG4gIC8qKiBcdTRFM0JcdTRFQkEgUVEgXHU1M0Y3XHVGRjA4XHU2NzY1XHU4MUVBXHU5MTREXHU3RjZFXHVGRjA5XHVGRjFCXHU0RTNBXHU3QTdBXHU2NUY2XHU0RTBEXHU1MDVBXHUzMDBDXHU0RTNCXHU0RUJBXHU3OUMxXHU4MDRBXHU2MDUyXHU4QkZCXHU1MTk5XHUzMDBEXHU3N0VEXHU4REVGXHUzMDAyXG4gICAqICBcdTRGMjBcdTUxRkRcdTY1NzBcdTY1RjZcdTZCQ0ZcdTZCMjFcdTczQjBcdTUzRDZcdUZGMDhcdTk3NjJcdTY3N0ZcdTY1MzlcdTUzRjdcdTU0MEVcdTdBQ0JcdTUzNzNcdTc1MUZcdTY1NDhcdUZGMENcdTRFMEUgUG9saWN5IFx1NzBFRFx1NzUxRlx1NjU0OFx1NTNFM1x1NUY4NFx1NEUwMFx1ODFGNFx1RkYwOVx1MzAwMiAqL1xuICBvd25lclVpbjogc3RyaW5nIHwgKCgpID0+IHN0cmluZylcbiAgLyoqIFx1NTNENlx1NUY1M1x1NTI0RFx1NjVGNlx1NTIzQlx1RkYwQ1x1OUVEOFx1OEJBNCBEYXRlLm5vd1x1RkYxQlx1NkQ0Qlx1OEJENVx1NkNFOFx1NTE2NVx1NTA0N1x1NjVGNlx1OTQ5Rlx1MzAwMiAqL1xuICBub3c/OiAoKSA9PiBudW1iZXJcbiAgLyoqIFx1NjVFNVx1NUZEN1x1NTFGQVx1NTNFM1x1RkYxQmFjY2Vzcy5qc29uIFx1NTc0Rlx1NjM4OVx1NjVGNlx1NTcyOFx1OEZEOVx1OTFDQ1x1NTQ0QVx1OEI2Nlx1MzAwMiAqL1xuICBsb2c/OiBMb2dTaW5rXG59XG5cbi8qKiBcdTY1ODdcdTRFRjZcdTU0MERcdUZGMUFcdTY3NDNcdTk2NTBcdTg0M0RcdTU3MjhcdTY1NzBcdTYzNkVcdTc2RUVcdTVGNTVcdTRFMEJcdTc2ODQgYWNjZXNzLmpzb25cdTMwMDIgKi9cbmNvbnN0IEFDQ0VTU19GSUxFID0gJ2FjY2Vzcy5qc29uJ1xuXG4vKiogXHU2NTg3XHU0RUY2XHU1MTg1XHU1QkI5XHU1RjYyXHU3MkI2XHVGRjFBXHU1M0VBXHU2NzA5IGNoYXRzIFx1NEUwMFx1NUM0Mlx1RkYwQ2lkIFx1NUY2Mlx1NTk4MiAnZ3JvdXA6MTIzJyAvICdwcml2YXRlOjc4OSdcdTMwMDIgKi9cbmludGVyZmFjZSBBY2Nlc3NGaWxlIHtcbiAgY2hhdHM6IFJlY29yZDxzdHJpbmcsIHVua25vd24+XG59XG5cbi8qKlxuICogXHU5MDIwXHU0RTAwXHU0RUZEXHU3QTdBXHU2NzQzXHU5NjUwXHVGRjFBXHU4QkZCXHU1MTk5XHU5MEZEXHU1MTczXHUzMDAxXHU1NkRCXHU0RTJBXHU2NUY2XHU1MjNCXHU5MEZEXHU3QTdBXHUzMDAyXG4gKiBAcmV0dXJucyBcdTY1QjBcdTc2ODRcdTY3NDNcdTk2NTBcdTVCRjlcdThDNjFcdUZGMDhcdTZCQ0ZcdTZCMjFcdThDMDNcdTc1MjhcdTkwRkRcdTY2MkZcdTY1QjBcdTVCOUVcdTRGOEJcdUZGMENcdTkwN0ZcdTUxNERcdTUxNzFcdTRFQUJcdTVGMTVcdTc1MjhcdUZGMDlcdTMwMDJcbiAqL1xuZnVuY3Rpb24gZW1wdHlQZXJtcygpOiBDaGF0UGVybXMge1xuICByZXR1cm4ge1xuICAgIHJlYWQ6IGZhbHNlLFxuICAgIHdyaXRlOiBmYWxzZSxcbiAgICByZWFkR3JhbnRlZEF0OiBudWxsLFxuICAgIHdyaXRlR3JhbnRlZEF0OiBudWxsLFxuICAgIHJldm9rZWRSZWFkQXQ6IG51bGwsXG4gICAgcmV2b2tlZFdyaXRlQXQ6IG51bGwsXG4gIH1cbn1cblxuLyoqXG4gKiBcdTYyOEFcdTY3MkFcdTc3RTVcdTUwM0NcdTY1MzZcdTdBODRcdTYyMTBcdTZCRUJcdTc5RDJcdTY1RjZcdTk1RjRcdTYyMzNcdUZGMDhcdTUzRUFcdThCQTRcdTY3MDlcdTk2NTBcdTY1NzBcdTVCNTdcdUZGMENcdTUxNzZcdTRGNTlcdTVGNTMgbnVsbFx1RkYwOVx1MzAwMlxuICogQHBhcmFtIHZhbHVlIFx1NjU4N1x1NEVGNlx1OTFDQ1x1OEJGQlx1NTIzMFx1NzY4NFx1NTM5Rlx1NTlDQlx1NTAzQ1x1MzAwMlxuICogQHJldHVybnMgXHU1M0VGXHU3NTI4XHU3Njg0XHU2NUY2XHU5NUY0XHU2MjMzXHU2MjE2IG51bGxcdTMwMDJcbiAqL1xuZnVuY3Rpb24gYXNUaW1lKHZhbHVlOiB1bmtub3duKTogbnVtYmVyIHwgbnVsbCB7XG4gIHJldHVybiB0eXBlb2YgdmFsdWUgPT09ICdudW1iZXInICYmIE51bWJlci5pc0Zpbml0ZSh2YWx1ZSkgPyB2YWx1ZSA6IG51bGxcbn1cblxuLyoqXG4gKiBcdTYyOEFcdTY1ODdcdTRFRjZcdTkxQ0NcdTc2ODRcdTRFMDBcdTY4M0NcdTY1MzZcdTdBODRcdTYyMTAgQ2hhdFBlcm1zXHVGRjBDXHU1QjU3XHU2QkI1XHU3QzdCXHU1NzhCXHU0RTBEXHU1QkY5XHU0RTAwXHU1RjhCXHU2MzA5XHU5RUQ4XHU4QkE0XHU1MDNDXHUzMDAyXG4gKiBAcGFyYW0gcmF3IGFjY2Vzcy5qc29uIFx1OTFDQ1x1NTM1NVx1NEUyQVx1NEYxQVx1OEJERFx1NzY4NFx1NTM5Rlx1NTlDQlx1NTAzQ1x1MzAwMlxuICogQHJldHVybnMgXHU2NTM2XHU3QTg0XHU1NDBFXHU3Njg0XHU2NzQzXHU5NjUwXHUzMDAyXG4gKi9cbmZ1bmN0aW9uIG5vcm1hbGl6ZVBlcm1zKHJhdzogdW5rbm93bik6IENoYXRQZXJtcyB7XG4gIGNvbnN0IHNyYyA9IChyYXcgJiYgdHlwZW9mIHJhdyA9PT0gJ29iamVjdCcgPyByYXcgOiB7fSkgYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj5cbiAgcmV0dXJuIHtcbiAgICByZWFkOiBzcmMucmVhZCA9PT0gdHJ1ZSxcbiAgICB3cml0ZTogc3JjLndyaXRlID09PSB0cnVlLFxuICAgIHJlYWRHcmFudGVkQXQ6IGFzVGltZShzcmMucmVhZEdyYW50ZWRBdCksXG4gICAgd3JpdGVHcmFudGVkQXQ6IGFzVGltZShzcmMud3JpdGVHcmFudGVkQXQpLFxuICAgIHJldm9rZWRSZWFkQXQ6IGFzVGltZShzcmMucmV2b2tlZFJlYWRBdCksXG4gICAgcmV2b2tlZFdyaXRlQXQ6IGFzVGltZShzcmMucmV2b2tlZFdyaXRlQXQpLFxuICB9XG59XG5cbi8qKlxuICogXHU1MjFCXHU1RUZBXHU2NzQzXHU5NjUwXHU4ODY4XHVGRjFBXHU1NDJGXHU1MkE4XHU2NUY2XHU4RjdEXHU1MTY1IGFjY2Vzcy5qc29uIFx1NUVGQVx1NTE4NVx1NUI1OFx1NzBFRFx1ODg2OFx1RkYwQ1x1NEU0Qlx1NTQwRVx1NkJDRlx1NkIyMVx1NTNEOFx1NjZGNFx1NTIzN1x1NzBFRFx1ODg2OCArIFx1NTM5Rlx1NUI1MFx1ODQzRFx1NzZEOFx1MzAwMlxuICogQHBhcmFtIG9wdGlvbnMgXHU4OUMxIEFjY2Vzc09wdGlvbnNcdTMwMDJcbiAqIEByZXR1cm5zIFx1Njc0M1x1OTY1MFx1NTFGQVx1NTNFM1x1MzAwMlxuICovXG5leHBvcnQgZnVuY3Rpb24gY3JlYXRlQWNjZXNzU3RvcmUob3B0aW9uczogQWNjZXNzT3B0aW9ucyk6IEFjY2Vzc1N0b3JlIHtcbiAgY29uc3QgZmlsZSA9IGpvaW4ob3B0aW9ucy5kYXRhRGlyID8/IGx1bWFEYXRhRGlyKCksIEFDQ0VTU19GSUxFKVxuICBjb25zdCBub3cgPSBvcHRpb25zLm5vdyA/PyBEYXRlLm5vd1xuICBjb25zdCBsb2cgPSBvcHRpb25zLmxvZ1xuXG4gIC8qKlxuICAgKiBcdTczQjBcdTUzRDZcdTRFM0JcdTRFQkFcdTc5QzFcdTgwNEFcdTc2ODRcdTRGMUFcdThCREQgaWRcdUZGMDhcdTkxNERcdTdGNkVcdTY1MzlcdTUzRjdcdTU0MEVcdTdBQ0JcdTUzNzNcdThEREZcdTk2OEZcdUZGMENcdTRFMERcdTdGMTNcdTVCNThcdUZGMDlcdTMwMDJcbiAgICogQHJldHVybnMgXHU1RjYyXHU1OTgyIHByaXZhdGU6MTAwMDFcdUZGMUJcdTZDQTFcdTkxNERcdTRFM0JcdTRFQkFcdTUzRjdcdTY1RjZcdTRFM0FcdTdBN0FcdTRFMzJcdTMwMDJcbiAgICovXG4gIGZ1bmN0aW9uIGN1cnJlbnRPd25lcklkKCk6IHN0cmluZyB7XG4gICAgY29uc3QgdWluID0gdHlwZW9mIG9wdGlvbnMub3duZXJVaW4gPT09ICdmdW5jdGlvbicgPyBvcHRpb25zLm93bmVyVWluKCkgOiBvcHRpb25zLm93bmVyVWluXG4gICAgcmV0dXJuIHVpbiA/IGBwcml2YXRlOiR7dWlufWAgOiAnJ1xuICB9XG5cbiAgLyoqIFx1NTE4NVx1NUI1OFx1NzBFRFx1ODg2OFx1RkYxQVx1NEU4Qlx1NEVGNlx1NTE2NVx1NTNFM1x1NkJDRlx1Njc2MVx1NkQ4OFx1NjA2Rlx1OTBGRFx1ODk4MVx1NjdFNVx1RkYwQ1x1NjI0MFx1NEVFNVx1NTNFQVx1NjdFNVx1OEZEOVx1OTFDQ1x1MzAwMVx1NEUwRFx1NjdFNVx1NzhDMVx1NzZEOFx1MzAwMiAqL1xuICBjb25zdCB0YWJsZSA9IG5ldyBNYXA8c3RyaW5nLCBDaGF0UGVybXM+KClcblxuICAvKiogcmVhZEpzb24gXHU3Njg0IGZhbGxiYWNrIFx1NzUyOFx1NEUwMFx1NEUyQVx1NTZGQVx1NUI5QVx1NUJGOVx1OEM2MVx1RkYwQ1x1OTc2MFx1NUYxNVx1NzUyOFx1NzZGOFx1N0I0OVx1NTIyNFx1NjVBRFx1MzAwQ1x1NjU4N1x1NEVGNlx1NTcyOFx1NEY0Nlx1OEJGQlx1NEUwRFx1NTFGQVx1Njc2NVx1MzAwRFx1MzAwMiAqL1xuICBjb25zdCBmYWxsYmFjazogQWNjZXNzRmlsZSA9IHsgY2hhdHM6IHt9IH1cbiAgY29uc3QgcmF3ID0gcmVhZEpzb248QWNjZXNzRmlsZT4oZmlsZSwgZmFsbGJhY2spXG4gIGlmIChyYXcgPT09IGZhbGxiYWNrICYmIGV4aXN0c1N5bmMoZmlsZSkpIHtcbiAgICBsb2c/Lndhcm4oYGFjY2Vzcy5qc29uIFx1OEJGQlx1NTNENlx1NTkzMVx1OEQyNVx1RkYwQ1x1NURGMlx1NjMwOVx1MzAwQ1x1NTE2OFx1OTBFOFx1NjcyQVx1NjM4OFx1Njc0M1x1MzAwRFx1NTkwNFx1NzQwNlx1RkYxQSR7ZmlsZX1gKVxuICB9XG4gIGNvbnN0IGNoYXRzID0gcmF3ICYmIHR5cGVvZiByYXcuY2hhdHMgPT09ICdvYmplY3QnICYmIHJhdy5jaGF0cyAhPT0gbnVsbCA/IHJhdy5jaGF0cyA6IHt9XG4gIGZvciAoY29uc3QgW2NoYXRJZCwgdmFsdWVdIG9mIE9iamVjdC5lbnRyaWVzKGNoYXRzKSkgdGFibGUuc2V0KGNoYXRJZCwgbm9ybWFsaXplUGVybXModmFsdWUpKVxuXG4gIC8qKlxuICAgKiBcdTUyMjRcdTY1QURcdTY2MkZcdTRFMERcdTY2MkZcdTRFM0JcdTRFQkFcdTc5QzFcdTgwNEFcdUZGMDhcdTYwNTJcdThCRkJcdTUxOTlcdTMwMDFcdTRFMERcdTUzRUZcdTUxNzNcdTc2ODRcdTkwQTNcdTRFMDBcdTY4M0NcdUZGMDlcdTMwMDJcbiAgICogQHBhcmFtIGNoYXRJZCBcdTRGMUFcdThCREQgaWRcdTMwMDJcbiAgICogQHJldHVybnMgXHU2NjJGXHU0RTNCXHU0RUJBXHU3OUMxXHU4MDRBXHU4RkQ0XHU1NkRFIHRydWVcdTMwMDJcbiAgICovXG4gIGZ1bmN0aW9uIGlzT3duZXIoY2hhdElkOiBzdHJpbmcpOiBib29sZWFuIHtcbiAgICBjb25zdCBvd25lcklkID0gY3VycmVudE93bmVySWQoKVxuICAgIHJldHVybiBvd25lcklkICE9PSAnJyAmJiBjaGF0SWQgPT09IG93bmVySWRcbiAgfVxuXG4gIC8qKlxuICAgKiBcdTUzRDZcdTRFMDBcdTY4M0NcdTY3NDNcdTk2NTBcdUZGMENcdTZDQTFcdTY3MDlcdTVDMzFcdTYzMDlcdTdBN0FcdTY3NDNcdTk2NTBcdTVFRkFcdTRFMDBcdTY4M0NcdUZGMDhcdThDMDNcdTc1MjhcdTY1QjlcdTk2OEZcdTU0MEVcdTY1MzlcdTVCNTdcdTZCQjVcdUZGMDlcdTMwMDJcbiAgICogQHBhcmFtIGNoYXRJZCBcdTRGMUFcdThCREQgaWRcdTMwMDJcbiAgICogQHJldHVybnMgXHU3MEVEXHU4ODY4XHU5MUNDXHU3Njg0XHU2NzQzXHU5NjUwXHU1QkY5XHU4QzYxXHVGRjA4XHU1M0VGXHU3NkY0XHU2M0E1XHU2NTM5XHVGRjA5XHUzMDAyXG4gICAqL1xuICBmdW5jdGlvbiBlbnN1cmUoY2hhdElkOiBzdHJpbmcpOiBDaGF0UGVybXMge1xuICAgIGNvbnN0IGV4aXN0aW5nID0gdGFibGUuZ2V0KGNoYXRJZClcbiAgICBpZiAoZXhpc3RpbmcgIT09IHVuZGVmaW5lZCkgcmV0dXJuIGV4aXN0aW5nXG4gICAgY29uc3QgZnJlc2ggPSBlbXB0eVBlcm1zKClcbiAgICB0YWJsZS5zZXQoY2hhdElkLCBmcmVzaClcbiAgICByZXR1cm4gZnJlc2hcbiAgfVxuXG4gIC8qKlxuICAgKiBcdTYyOEFcdTcwRURcdTg4NjhcdTY1NzRcdTRGNTNcdTUxOTlcdTYyMTAgYWNjZXNzLmpzb25cdUZGMDhcdTUzOUZcdTVCNTBcdTUxOTlcdUZGMUFcdTUxNDhcdTRFMzRcdTY1RjZcdTY1ODdcdTRFRjZcdTUxOERcdTY1MzlcdTU0MERcdUZGMDlcdTMwMDJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXG4gICAqL1xuICBmdW5jdGlvbiBwZXJzaXN0KCk6IHZvaWQge1xuICAgIGNvbnN0IG91dDogUmVjb3JkPHN0cmluZywgQ2hhdFBlcm1zPiA9IHt9XG4gICAgZm9yIChjb25zdCBbY2hhdElkLCBwZXJtc10gb2YgdGFibGUpIG91dFtjaGF0SWRdID0gcGVybXNcbiAgICB3cml0ZUpzb24oZmlsZSwgeyBjaGF0czogb3V0IH0pXG4gIH1cblxuICByZXR1cm4ge1xuICAgIGNhblJlYWQoY2hhdElkOiBzdHJpbmcpOiBib29sZWFuIHtcbiAgICAgIGlmIChpc093bmVyKGNoYXRJZCkpIHJldHVybiB0cnVlXG4gICAgICByZXR1cm4gdGFibGUuZ2V0KGNoYXRJZCk/LnJlYWQgPT09IHRydWVcbiAgICB9LFxuXG4gICAgY2FuV3JpdGUoY2hhdElkOiBzdHJpbmcpOiBib29sZWFuIHtcbiAgICAgIGlmIChpc093bmVyKGNoYXRJZCkpIHJldHVybiB0cnVlXG4gICAgICByZXR1cm4gdGFibGUuZ2V0KGNoYXRJZCk/LndyaXRlID09PSB0cnVlXG4gICAgfSxcblxuICAgIGdyYW50UmVhZChjaGF0SWQ6IHN0cmluZyk6IHsgY2hhbmdlZDogYm9vbGVhbiB9IHtcbiAgICAgIGlmIChpc093bmVyKGNoYXRJZCkgfHwgdGFibGUuZ2V0KGNoYXRJZCk/LnJlYWQgPT09IHRydWUpIHJldHVybiB7IGNoYW5nZWQ6IGZhbHNlIH1cbiAgICAgIGNvbnN0IHBlcm1zID0gZW5zdXJlKGNoYXRJZClcbiAgICAgIHBlcm1zLnJlYWQgPSB0cnVlXG4gICAgICBwZXJtcy5yZWFkR3JhbnRlZEF0ID0gbm93KClcbiAgICAgIHBlcm1zLnJldm9rZWRSZWFkQXQgPSBudWxsXG4gICAgICBwZXJzaXN0KClcbiAgICAgIHJldHVybiB7IGNoYW5nZWQ6IHRydWUgfVxuICAgIH0sXG5cbiAgICByZXZva2VSZWFkKGNoYXRJZDogc3RyaW5nKTogeyBjaGFuZ2VkOiBib29sZWFuIH0ge1xuICAgICAgY29uc3QgcGVybXMgPSB0YWJsZS5nZXQoY2hhdElkKVxuICAgICAgaWYgKGlzT3duZXIoY2hhdElkKSB8fCBwZXJtcz8ucmVhZCAhPT0gdHJ1ZSkgcmV0dXJuIHsgY2hhbmdlZDogZmFsc2UgfVxuICAgICAgcGVybXMucmVhZCA9IGZhbHNlXG4gICAgICBwZXJtcy5yZXZva2VkUmVhZEF0ID0gbm93KClcbiAgICAgIHBlcnNpc3QoKVxuICAgICAgcmV0dXJuIHsgY2hhbmdlZDogdHJ1ZSB9XG4gICAgfSxcblxuICAgIGdyYW50V3JpdGUoY2hhdElkOiBzdHJpbmcpOiB7IGNoYW5nZWQ6IGJvb2xlYW4gfSB7XG4gICAgICBpZiAoaXNPd25lcihjaGF0SWQpIHx8IHRhYmxlLmdldChjaGF0SWQpPy53cml0ZSA9PT0gdHJ1ZSkgcmV0dXJuIHsgY2hhbmdlZDogZmFsc2UgfVxuICAgICAgY29uc3QgcGVybXMgPSBlbnN1cmUoY2hhdElkKVxuICAgICAgcGVybXMud3JpdGUgPSB0cnVlXG4gICAgICBwZXJtcy53cml0ZUdyYW50ZWRBdCA9IG5vdygpXG4gICAgICBwZXJtcy5yZXZva2VkV3JpdGVBdCA9IG51bGxcbiAgICAgIHBlcnNpc3QoKVxuICAgICAgcmV0dXJuIHsgY2hhbmdlZDogdHJ1ZSB9XG4gICAgfSxcblxuICAgIHJldm9rZVdyaXRlKGNoYXRJZDogc3RyaW5nKTogeyBjaGFuZ2VkOiBib29sZWFuIH0ge1xuICAgICAgY29uc3QgcGVybXMgPSB0YWJsZS5nZXQoY2hhdElkKVxuICAgICAgaWYgKGlzT3duZXIoY2hhdElkKSB8fCBwZXJtcz8ud3JpdGUgIT09IHRydWUpIHJldHVybiB7IGNoYW5nZWQ6IGZhbHNlIH1cbiAgICAgIHBlcm1zLndyaXRlID0gZmFsc2VcbiAgICAgIHBlcm1zLnJldm9rZWRXcml0ZUF0ID0gbm93KClcbiAgICAgIHBlcnNpc3QoKVxuICAgICAgcmV0dXJuIHsgY2hhbmdlZDogdHJ1ZSB9XG4gICAgfSxcblxuICAgIGxpc3QoKTogQXJyYXk8eyBjaGF0SWQ6IHN0cmluZyB9ICYgQ2hhdFBlcm1zPiB7XG4gICAgICBjb25zdCBvd25lcklkID0gY3VycmVudE93bmVySWQoKVxuICAgICAgcmV0dXJuIFsuLi50YWJsZS5lbnRyaWVzKCldXG4gICAgICAgIC5maWx0ZXIoKFtjaGF0SWRdKSA9PiBjaGF0SWQgIT09IG93bmVySWQpXG4gICAgICAgIC5tYXAoKFtjaGF0SWQsIHBlcm1zXSkgPT4gKHsgY2hhdElkLCAuLi5wZXJtcyB9KSlcbiAgICAgICAgLnNvcnQoKGEsIGIpID0+IChhLmNoYXRJZCA8IGIuY2hhdElkID8gLTEgOiBhLmNoYXRJZCA+IGIuY2hhdElkID8gMSA6IDApKVxuICAgIH0sXG5cbiAgICBvd25lckNoYXRJZCgpOiBzdHJpbmcge1xuICAgICAgcmV0dXJuIGN1cnJlbnRPd25lcklkKClcbiAgICB9LFxuICB9XG59XG4iLCAiLy8gTHVtYSBcdTAwQjcgXHU2NTRGXHU2MTFGXHU1MkE4XHU0RjVDXHU3NTU5XHU3NUQ1XHVGRjA4XHU2NzJDXHU1QzQyXHU0RTBEXHU0RjlEXHU4RDU2IERTSCAvIE9uZUJvdFx1RkYwOVxuLy9cbi8vIFx1NTNFQVx1OEJCMFx1MzAwQ1x1NTIyMFx1NEU4Nlx1NEVDMFx1NEU0OFx1NEUxQ1x1ODk3Rlx1MzAwRFx1OEZEOVx1N0M3Qlx1NEUwRFx1NTNFRlx1NjA2Mlx1NTkwRFx1NzY4NFx1NTJBOFx1NEY1Q1x1RkYwQ1x1ODQzRFx1NTcyOCA8ZGF0YURpcj4vYXVkaXQuanNvbmxcdUZGMUFcbi8vICAgLSBcdTRFMDBcdTZCMjFcdTUyQThcdTRGNUNcdTRFMDBcdTg4NEMgSlNPTlx1RkYwQ2FwcGVuZC1vbmx5XHVGRjBDXHU0RTBEXHU1MDVBXHU4RjZFXHU4RjZDXHVGRjFCXG4vLyAgIC0gXHU1MTk5XHU1MTY1XHU1MjREXHU3RURGXHU0RTAwXHU4RkM3IHJlZGFjdFx1RkYwQ1x1OTA3Rlx1NTE0RFx1NTJBOFx1NEY1Q1x1NjNDRlx1OEZGMFx1OTFDQ1x1NkRGN1x1OEZEQiB0b2tlbiAvIFx1NUJDNlx1NzgwMVx1RkYxQlxuLy8gICAtIFx1NTI0RFx1N0FFRlx1NEU4Q1x1NkIyMVx1Nzg2RVx1OEJBNFx1NTNFQVx1NjYyRlx1NEY1M1x1OUE4Q1x1RkYwQ1x1NTQwRVx1N0FFRlx1NzU1OVx1NzVENVx1NjYyRlx1NUU5NVx1N0VCRlx1RkYxQVx1NzZGNFx1NjNBNVx1OEMwMyBBUEkgXHU0RTVGXHU0RjFBXHU3NTU5XHU0RTAwXHU2NzYxXHUzMDAyXG5cbmltcG9ydCB7IGFwcGVuZEZpbGVTeW5jLCBta2RpclN5bmMsIHJlYWRGaWxlU3luYyB9IGZyb20gJ25vZGU6ZnMnXG5pbXBvcnQgeyBqb2luIH0gZnJvbSAnbm9kZTpwYXRoJ1xuXG5pbXBvcnQgdHlwZSB7IExvZ1NpbmsgfSBmcm9tICcuLi9jb3JlL2xvZ2dlci5qcydcbmltcG9ydCB7IHJlZGFjdCB9IGZyb20gJy4uL2NvcmUvcmVkYWN0LmpzJ1xuXG4vKiogXHU3NTU5XHU3NUQ1XHU3Njg0XHU1MkE4XHU0RjVDXHU3QzdCXHU1NzhCXHVGRjA4XHU1QzA2XHU2NzY1XHU2NzA5XHU2NUIwXHU3Njg0XHU0RTBEXHU1M0VGXHU2MDYyXHU1OTBEXHU1MkE4XHU0RjVDXHU1QzMxXHU1RjgwXHU4RkQ5XHU5MUNDXHU1MkEwXHVGRjA5XHUzMDAyICovXG5leHBvcnQgdHlwZSBBdWRpdEFjdGlvbiA9ICdmZWVkLnJlbW92ZSdcblxuLyoqIFx1NEUwMFx1Njc2MVx1NzU1OVx1NzVENVx1OEJCMFx1NUY1NVx1MzAwMiAqL1xuZXhwb3J0IGludGVyZmFjZSBBdWRpdEVudHJ5IHtcbiAgLyoqIFx1NTJBOFx1NEY1Q1x1NTNEMVx1NzUxRlx1NzY4NFx1NjVGNlx1NTIzQlx1RkYwOG1zXHVGRjA5XHUzMDAyICovXG4gIGF0OiBudW1iZXJcbiAgLyoqIFx1NTJBOFx1NEY1Q1x1N0M3Qlx1NTc4Qlx1MzAwMiAqL1xuICBhY3Rpb246IEF1ZGl0QWN0aW9uXG4gIC8qKiBcdTZEODlcdTUzQ0FcdTc2ODRcdTRGMUFcdThCREQgaWRcdTMwMDIgKi9cbiAgY2hhdElkOiBzdHJpbmdcbiAgLyoqIFx1NjcyQ1x1NkIyMVx1NTIyMFx1NjM4OVx1NzY4NFx1NkQ4OFx1NjA2Rlx1Njc2MVx1NjU3MFx1MzAwMiAqL1xuICByZW1vdmVkOiBudW1iZXJcbiAgLyoqIFx1NkUzOFx1NjgwN1x1NjYyRlx1NTQyNlx1NEUwMFx1NUU3Nlx1NTIyMFx1OTY2NFx1MzAwMiAqL1xuICBjdXJzb3JzPzogYm9vbGVhblxuICAvKiogXHU0RTAwXHU1RTc2XHU1MjIwXHU5NjY0XHU3Njg0XHU3RjNBXHU1M0UzXHU2NzYxXHU2NTcwXHUzMDAyICovXG4gIGdhcHM/OiBudW1iZXJcbiAgLyoqIFx1ODlFNlx1NTNEMVx1Njc2NVx1NkU5MFx1RkYxQWFwaSA9IFx1OTc2Mlx1Njc3Rlx1NjNBNVx1NTNFM1x1NzZGNFx1NjNBNVx1OEMwM1x1NzUyOFx1MzAwMiAqL1xuICB2aWE/OiBzdHJpbmdcbn1cblxuLyoqIFx1NzU1OVx1NzVENVx1NTFGQVx1NTNFM1x1MzAwMiAqL1xuZXhwb3J0IGludGVyZmFjZSBBdWRpdFN0b3JlIHtcbiAgLyoqIFx1OEZGRFx1NTJBMFx1NEUwMFx1Njc2MVx1NzU1OVx1NzVENVx1NUU3Nlx1ODQzRFx1NzZEOFx1RkYwOFx1NTkzMVx1OEQyNVx1NTNFQVx1NTQ0QVx1OEI2Nlx1RkYwQ1x1NEUwRFx1NUY3MVx1NTRDRFx1NEUzQlx1NkQ0MVx1N0EwQlx1RkYwOVx1MzAwMiAqL1xuICByZWNvcmQoZW50cnk6IE9taXQ8QXVkaXRFbnRyeSwgJ2F0Jz4pOiB2b2lkXG4gIC8qKiBcdThCRkJcdTY3MDBcdThGRDEgbGltaXQgXHU2NzYxXHVGRjA4XHU2NUIwXHU3Njg0XHU1NzI4XHU1NDBFXHVGRjA5XHVGRjBDXHU0RjlCXHU2RDRCXHU4QkQ1XHU0RTBFXHU2MzkyXHU5NjlDXHUzMDAyICovXG4gIGxpc3QobGltaXQ/OiBudW1iZXIpOiBBdWRpdEVudHJ5W11cbn1cblxuLyoqIFx1NjI1M1x1NUYwMFx1NzU1OVx1NzVENVx1NUI1OFx1NTBBOFx1OTcwMFx1ODk4MVx1NzY4NFx1NEY5RFx1OEQ1Nlx1MzAwMiAqL1xuZXhwb3J0IGludGVyZmFjZSBBdWRpdE9wdGlvbnMge1xuICAvKiogXHU2M0QyXHU0RUY2XHU2NTcwXHU2MzZFXHU2ODM5XHU3NkVFXHU1RjU1XHVGRjFCXHU2NTg3XHU0RUY2XHU4NDNEXHU1NzI4IDxkYXRhRGlyPi9hdWRpdC5qc29ubFx1MzAwMiAqL1xuICBkYXRhRGlyOiBzdHJpbmdcbiAgLyoqIFx1NTNENlx1NUY1M1x1NTI0RFx1NjVGNlx1NTIzQlx1RkYwQ1x1OUVEOFx1OEJBNCBEYXRlLm5vd1x1RkYxQlx1NkQ0Qlx1OEJENVx1NkNFOFx1NTE2NVx1NTA0N1x1NjVGNlx1OTQ5Rlx1MzAwMiAqL1xuICBub3c/OiAoKSA9PiBudW1iZXJcbiAgLyoqIFx1NjVFNVx1NUZEN1x1NTFGQVx1NTNFM1x1RkYxQVx1NTE5OVx1NTkzMVx1OEQyNVx1NjVGNlx1NTQ0QVx1OEI2Nlx1MzAwMiAqL1xuICBsb2c/OiBMb2dTaW5rXG59XG5cbi8qKlxuICogXHU2MjUzXHU1RjAwXHU3NTU5XHU3NUQ1XHU1QjU4XHU1MEE4XHUzMDAyXG4gKiBAcGFyYW0gb3B0aW9ucyBcdTg5QzEgQXVkaXRPcHRpb25zXHUzMDAyXG4gKiBAcmV0dXJucyBcdTc1NTlcdTc1RDVcdTUxRkFcdTUzRTNcdTMwMDJcbiAqL1xuZXhwb3J0IGZ1bmN0aW9uIGNyZWF0ZUF1ZGl0KG9wdGlvbnM6IEF1ZGl0T3B0aW9ucyk6IEF1ZGl0U3RvcmUge1xuICBjb25zdCBub3cgPSBvcHRpb25zLm5vdyA/PyBEYXRlLm5vd1xuICBjb25zdCBsb2cgPSBvcHRpb25zLmxvZ1xuICBjb25zdCBmaWxlID0gam9pbihvcHRpb25zLmRhdGFEaXIsICdhdWRpdC5qc29ubCcpXG5cbiAgLyoqXG4gICAqIFx1NjI4QVx1NEUwMFx1Njc2MVx1OEJCMFx1NUY1NVx1NUU4Rlx1NTIxN1x1NTMxNlx1NjIxMFx1NEUwMFx1ODg0Q1x1RkYwOFx1NTE0OFx1ODEzMVx1NjU0Rlx1NTE4RFx1ODQzRFx1NzZEOFx1RkYwOVx1MzAwMlxuICAgKiBAcGFyYW0gZW50cnkgXHU1QjhDXHU2NTc0XHU4QkIwXHU1RjU1XHUzMDAyXG4gICAqIEByZXR1cm5zIFx1NEUwMFx1ODg0QyBKU09OXHVGRjA4XHU0RTBEXHU1NDJCXHU2MzYyXHU4ODRDXHVGRjA5XHUzMDAyXG4gICAqL1xuICBmdW5jdGlvbiB0b0xpbmUoZW50cnk6IEF1ZGl0RW50cnkpOiBzdHJpbmcge1xuICAgIHJldHVybiByZWRhY3QoSlNPTi5zdHJpbmdpZnkoZW50cnkpKVxuICB9XG5cbiAgcmV0dXJuIHtcbiAgICByZWNvcmQoZW50cnk6IE9taXQ8QXVkaXRFbnRyeSwgJ2F0Jz4pOiB2b2lkIHtcbiAgICAgIHRyeSB7XG4gICAgICAgIG1rZGlyU3luYyhvcHRpb25zLmRhdGFEaXIsIHsgcmVjdXJzaXZlOiB0cnVlIH0pXG4gICAgICAgIGFwcGVuZEZpbGVTeW5jKGZpbGUsIGAke3RvTGluZSh7IC4uLmVudHJ5LCBhdDogbm93KCkgfSl9XFxuYCwgJ3V0ZjgnKVxuICAgICAgfSBjYXRjaCAoZXJyb3IpIHtcbiAgICAgICAgbG9nPy53YXJuKGBcdTc1NTlcdTc1RDVcdTUxOTlcdTUxNjVcdTU5MzFcdThEMjVcdUZGMUEke2Vycm9yIGluc3RhbmNlb2YgRXJyb3IgPyBlcnJvci5tZXNzYWdlIDogU3RyaW5nKGVycm9yKX1gKVxuICAgICAgfVxuICAgIH0sXG5cbiAgICBsaXN0KGxpbWl0PzogbnVtYmVyKTogQXVkaXRFbnRyeVtdIHtcbiAgICAgIGxldCB0ZXh0ID0gJydcbiAgICAgIHRyeSB7XG4gICAgICAgIHRleHQgPSByZWFkRmlsZVN5bmMoZmlsZSwgJ3V0ZjgnKVxuICAgICAgfSBjYXRjaCB7XG4gICAgICAgIHJldHVybiBbXVxuICAgICAgfVxuICAgICAgY29uc3Qgb3V0OiBBdWRpdEVudHJ5W10gPSBbXVxuICAgICAgZm9yIChjb25zdCBsaW5lIG9mIHRleHQuc3BsaXQoJ1xcbicpKSB7XG4gICAgICAgIGlmIChsaW5lLnRyaW0oKSA9PT0gJycpIGNvbnRpbnVlXG4gICAgICAgIHRyeSB7XG4gICAgICAgICAgb3V0LnB1c2goSlNPTi5wYXJzZShsaW5lKSBhcyBBdWRpdEVudHJ5KVxuICAgICAgICB9IGNhdGNoIHtcbiAgICAgICAgICAvLyBcdTUzNEFcdTg4NENcdTUxOTlcdTUxNjVcdTRFMERcdTk2M0JcdTU4NUVcdThCRkJcdTUzRDZcdUZGMENcdThERjNcdThGQzdcdTUzNzNcdTUzRUZcbiAgICAgICAgfVxuICAgICAgfVxuICAgICAgcmV0dXJuIGxpbWl0ICE9PSB1bmRlZmluZWQgJiYgb3V0Lmxlbmd0aCA+IGxpbWl0ID8gb3V0LnNsaWNlKC1saW1pdCkgOiBvdXRcbiAgICB9LFxuICB9XG59XG4iLCAiLy8gTHVtYSBcdTAwQjcgXHU1NkRFXHU4ODY1IHdvcmtlclx1RkYxQVx1NjI4QVx1N0Y1MVx1NTE3M1x1NTM4Nlx1NTNGMlx1ODg2NVx1OEZEQiBmZWVkXHVGRjBDXHU1RTc2XHU2MjhBXHUzMDBDXHU4ODY1XHU1MjMwXHU1NEVBXHUzMDBEXHUzMDBDXHU4ODY1XHU0RTBEXHU1MjMwXHU1NEVBXHUzMDBEXHU4QkIwXHU0RTBCXHU2NzY1XG4vL1xuLy8gXHU4QkJFXHU4QkExXHU4OUMxXHUzMDBBUVEgXHU2RDg4XHU2MDZGXHU2M0E1XHU2NTM2XHU0RTBFXHU1QjU4XHU1MEE4XHU2NzNBXHU1MjM2XHUzMDBCXHUwMEE3XHU1NkRCIC8gXHUwMEE3XHU0RTk0XHVGRjFBXG4vLyAgIC0gXHU1MTY4XHU1QzQwXHU1MzU1IHdvcmtlclx1RkYwQ0ZJRk8gXHU0RTMyXHU4ODRDXHVGRjBDXHU0RTAwXHU0RTJBXHU0RjFBXHU4QkREXHU2MkM5XHU1QjhDXHU1MThEXHU0RTBCXHU0RTAwXHU0RTJBXHVGRjA4XHU5NjUwXHU5MDFGXHU5NzYwXHU2Q0U4XHU1MTY1XHU3Njg0IHNsZWVwXHVGRjBDXHU2RDRCXHU4QkQ1XHU0RTBEXHU3NzFGXHU3QjQ5XHVGRjA5XHVGRjFCXG4vLyAgIC0gXHU0RUNFXHU2NzAwXHU2NUIwXHU1RjgwXHU1NkRFXHU3RkZCXHU5ODc1XHVGRjBDXHU3NkY0XHU1MjMwXHU1NDdEXHU0RTJEXHU2RTM4XHU2ODA3IGxhc3RNaWQgLyBcdTdGRkJcdTUyMzBcdTU5MzQgLyBcdThGQkVcdTRFMEFcdTk2NTBcdUZGMUJcbi8vICAgLSBcdTU0N0RcdTRFMkRcdTZFMzhcdTY4MDcgXHUyMTkyIFx1NTA1Q1x1NkI2Mlx1N0ZGQlx1OTg3NVx1RkYxQlx1N0ZGQlx1NTIzMFx1NTkzNFx1NjcyQVx1NTQ3RFx1NEUyRCAvIFx1OEQ4NVx1NEUwQVx1OTY1MCBcdTIxOTIgXHU4QkIwIGdhcHMuanNvblx1RkYwQ1x1NTZERVx1N0I1NFx1MzAwQ1x1NEUzQVx1NEVDMFx1NEU0OFx1NjZGNFx1NjVFOVx1NzY4NFx1NkNBMVx1NjcwOVx1NEU4Nlx1MzAwRFx1RkYxQlxuLy8gICAtIFx1NjJDOVx1NTIzMFx1NzY4NFx1NkQ4OFx1NjA2Rlx1N0VERlx1NEUwMFx1OEQ3MCB0b0ZlZWRSZWNvcmQgKyBmZWVkLmFwcGVuZElmQWJzZW50XHVGRjBDXHU0RTBFIGxpdmUgXHU2RDQxXHU5NzYwXHU1RTQyXHU3QjQ5XHU5NTJFXHU4MUVBXHU3MTM2XHU5MUNEXHU1M0UwXHU1M0JCXHU5MUNEXHVGRjFCXG4vLyAgIC0gXHU2N0QwXHU5ODc1XHU1OTMxXHU4RDI1XHU1M0VBXHU4QkIwXHU2NUU1XHU1RkQ3XHUzMDAxXHU0RTBEXHU4MUVBXHU1MkE4XHU5MUNEXHU4QkQ1XHVGRjBDXHU3RUU3XHU3RUVEXHU0RTBCXHU0RTAwXHU0RTJBXHU0RjFBXHU4QkREXHVGRjA4XHU5NTE5XHU4QkVGXHU4QkExXHU2NTcwXHU0RTBFXHU5MUNEXHU4QkQ1XHU3NTU5XHU3RUQ5XHU3QjU2XHU3NTY1XHU1QzQyXHVGRjA5XHUzMDAyXG5cbmltcG9ydCB0eXBlIHsgTG9nU2luayB9IGZyb20gJy4uL2NvcmUvbG9nZ2VyLmpzJ1xuaW1wb3J0IHsgdG9GZWVkUmVjb3JkLCB0eXBlIEhpc3RvcnlNc2cgfSBmcm9tICcuLi9vbmVib3QvaGlzdG9yeS5qcydcbmltcG9ydCB0eXBlIHsgRmVlZCB9IGZyb20gJy4vZmVlZC5qcydcbmltcG9ydCB0eXBlIHsgQ3Vyc29yU3RvcmUsIEdhcFN0b3JlIH0gZnJvbSAnLi9jdXJzb3JzLmpzJ1xuaW1wb3J0IHR5cGUgeyBDdXJzb3IsIEZlZWRSZWNvcmQgfSBmcm9tICcuL3R5cGVzLmpzJ1xuXG4vKiogXHU1NkRFXHU4ODY1XHU1MzlGXHU1NkUwXHVGRjFBXHU5OTk2XHU2QjIxXHU2Mzg4XHU0RTg4IC8gXHU1RjAwXHU2NzNBXHU4ODY1XHU5RjUwIC8gXHU5MUNEXHU4RkRFXHU4ODY1XHU5RjUwXHUzMDAyICovXG5leHBvcnQgdHlwZSBCYWNrZmlsbFJlYXNvbiA9ICdncmFudCcgfCAncmVzdGFydCcgfCAncmVjb25uZWN0J1xuXG4vKiogXHU1NkRFXHU4ODY1XHU4RkRCXHU1RUE2XHVGRjFBXHU5NzYyXHU2NzdGXHU0RTBBXHU3Njg0XHUzMDBDXHU2QjYzXHU1NzI4XHU1NDBDXHU2QjY1XHU1Mzg2XHU1M0YyXHVGRjFBZG9uZS90b3RhbFx1MzAwRFx1MzAwMiAqL1xuZXhwb3J0IGludGVyZmFjZSBCYWNrZmlsbFByb2dyZXNzIHtcbiAgLyoqIFx1NEYxQVx1OEJERCBpZFx1MzAwMiAqL1xuICBjaGF0SWQ6IHN0cmluZ1xuICAvKiogXHU1REYyXHU1MTY1XHU1RTkzXHU2NzYxXHU2NTcwXHUzMDAyICovXG4gIGRvbmU6IG51bWJlclxuICAvKiogXHU2NzJDXHU2QjIxXHU0RTBBXHU5NjUwXHVGRjA4XHU2MDNCXHU2NzYxXHU2NTcwXHVGRjA5XHUzMDAyICovXG4gIHRvdGFsOiBudW1iZXJcbn1cblxuLyoqIFx1NTZERVx1ODg2NVx1NEY1Q1x1NEUxQVx1N0VEM1x1Njc1Rlx1NzY4NFx1OTAxQVx1NzdFNVx1RkYxQVx1NjIxMFx1NTI5Rlx1NEUwRVx1NTQyNlx1OTBGRFx1NTNEMVx1NEUwMFx1NkIyMVx1RkYwQ1x1ODhDNVx1OTE0RFx1NUM0Mlx1NzUyOFx1NUI4M1x1NkUwNVx1OEZEQlx1NUVBNlx1MzAwMiAqL1xuZXhwb3J0IGludGVyZmFjZSBCYWNrZmlsbERvbmUge1xuICAvKiogXHU0RjFBXHU4QkREIGlkXHUzMDAyICovXG4gIGNoYXRJZDogc3RyaW5nXG4gIC8qKiBcdTU2REVcdTg4NjVcdTUzOUZcdTU2RTBcdTMwMDIgKi9cbiAgcmVhc29uOiBCYWNrZmlsbFJlYXNvblxuICAvKiogXHU2NzJDXHU2QjIxXHU0RjVDXHU0RTFBXHU2NjJGXHU1NDI2XHU1NkUwXHU1RjAyXHU1RTM4XHU2M0QwXHU1MjREXHU3RUQzXHU2NzVGXHVGRjA4XHU3RkZCXHU5ODc1XHU1OTMxXHU4RDI1XHU0RTBEXHU3Qjk3XHU1RjAyXHU1RTM4XHVGRjBDXHU1M0VBXHU2NzA5XHU2MTBGXHU1OTE2XHU2MjREXHU0RTNBIHRydWVcdUZGMDlcdTMwMDIgKi9cbiAgZXJyb3I6IGJvb2xlYW5cbn1cblxuLyoqIFx1NTZERVx1ODg2NSB3b3JrZXIgXHU1MUZBXHU1M0UzXHUzMDAyICovXG5leHBvcnQgaW50ZXJmYWNlIEJhY2tmaWxsV29ya2VyIHtcbiAgLyoqIFx1NTE2NVx1OTYxRlx1NEUwMFx1NkIyMVx1NTZERVx1ODg2NVx1RkYxQlx1NEUzMlx1ODg0Q1x1NjI2N1x1ODg0Q1x1RkYwQ1x1OEMwM1x1NzUyOFx1NTM3M1x1OEZENFx1NTZERVx1MzAwMiAqL1xuICBlbnF1ZXVlKGpvYjogeyBjaGF0SWQ6IHN0cmluZzsgcmVhc29uOiBCYWNrZmlsbFJlYXNvbiB9KTogdm9pZFxuICAvKiogXHU2Q0U4XHU1MThDXHU4RkRCXHU1RUE2XHU1NkRFXHU4QzAzXHVGRjA4XHU1M0VGXHU1OTFBXHU2QjIxXHU2Q0U4XHU1MThDXHVGRjA5XHUzMDAyICovXG4gIG9uUHJvZ3Jlc3MoY2I6IChwcm9ncmVzczogQmFja2ZpbGxQcm9ncmVzcykgPT4gdm9pZCk6IHZvaWRcbiAgLyoqIFx1NkNFOFx1NTE4Q1x1NEY1Q1x1NEUxQVx1N0VEM1x1Njc1Rlx1NTZERVx1OEMwM1x1RkYwOFx1NTNFRlx1NTkxQVx1NkIyMVx1NkNFOFx1NTE4Q1x1RkYwOVx1RkYwQ1x1NzUyOFx1Njc2NVx1NjI4QVx1MzAwQ1x1NkI2M1x1NTcyOFx1NTQwQ1x1NkI2NVx1MzAwRFx1NkUwNVx1NjM4OVx1MzAwMiAqL1xuICBvbkRvbmUoY2I6IChkb25lOiBCYWNrZmlsbERvbmUpID0+IHZvaWQpOiB2b2lkXG4gIC8qKiBcdTdCNDlcdTk2MUZcdTUyMTdcdTkxQ0NcdTYyNDBcdTY3MDlcdTRGNUNcdTRFMUFcdThERDFcdTVCOENcdUZGMDhcdTZENEJcdThCRDVcdTRFMEVcdTUzNzhcdThGN0RcdTY1RjZcdTc1MjhcdUZGMDlcdTMwMDIgKi9cbiAgaWRsZSgpOiBQcm9taXNlPHZvaWQ+XG59XG5cbi8qKiBcdTYyNTNcdTVGMDBcdTU2REVcdTg4NjUgd29ya2VyIFx1OTcwMFx1ODk4MVx1NzY4NFx1NEY5RFx1OEQ1Nlx1MzAwMiAqL1xuZXhwb3J0IGludGVyZmFjZSBCYWNrZmlsbE9wdGlvbnMge1xuICAvKiogZmVlZFx1RkYxQVx1NTZERVx1ODg2NVx1N0VEM1x1Njc5Q1x1ODQzRFx1NTIzMFx1OEZEOVx1OTFDQ1x1MzAwMiAqL1xuICBmZWVkOiBGZWVkXG4gIC8qKiBcdTZFMzhcdTY4MDdcdUZGMUFcdTUxQjNcdTVCOUFcdTRFQ0VcdTU0RUFcdTYzQTVcdTRFMEFcdTMwMDFcdTg4NjVcdTVCOENcdTUxOTlcdTU2REVcdTMwMDIgKi9cbiAgY3Vyc29yczogQ3Vyc29yU3RvcmVcbiAgLyoqIFx1N0YzQVx1NTNFM1x1RkYxQVx1ODg2NVx1NEUwRFx1NTIzMFx1NzY4NFx1OTBFOFx1NTIwNlx1NzU1OVx1NzVENVx1MzAwMiAqL1xuICBnYXBzOiBHYXBTdG9yZVxuICAvKiogXHU2MkM5XHU0RTAwXHU5ODc1XHU1Mzg2XHU1M0YyXHVGRjFCc2VxIFx1NEUzQSB1bmRlZmluZWQgXHU4ODY4XHU3OTNBXHUzMDBDXHU2NzAwXHU2NUIwXHU0RTAwXHU5ODc1XHUzMDBEXHUzMDAyICovXG4gIGZldGNoOiAoY2hhdElkOiBzdHJpbmcsIHBhZ2U6IHsgc2VxPzogbnVtYmVyOyBjb3VudDogbnVtYmVyIH0pID0+IFByb21pc2U8SGlzdG9yeU1zZ1tdPlxuICAvKiogXHU2QkNGXHU3OUNEXHU1MzlGXHU1NkUwXHU3Njg0XHU2QjIxXHU2NTcwXHU0RTBBXHU5NjUwXHVGRjBDXHU5RUQ4XHU4QkE0XHU5MTREIDUwMCAvIDIwMCAvIDUwXHUzMDAyICovXG4gIGxpbWl0czogUmVjb3JkPEJhY2tmaWxsUmVhc29uLCBudW1iZXI+XG4gIC8qKiBcdTUzNTVcdTk4NzVcdTY3NjFcdTY1NzBcdUZGMENcdTlFRDhcdThCQTQgNTBcdTMwMDIgKi9cbiAgcGFnZVNpemU/OiBudW1iZXJcbiAgLyoqIFx1NzZGOFx1OTBCQlx1NEUyNFx1NkIyMVx1OEJGN1x1NkM0Mlx1NEU0Qlx1OTVGNFx1NzY4NFx1N0I0OVx1NUY4NVx1RkYwQ1x1OUVEOFx1OEJBNCA1MDBtc1x1MzAwMiAqL1xuICByZXF1ZXN0SW50ZXJ2YWxNcz86IG51bWJlclxuICAvKiogXHU3QjQ5XHU1Rjg1XHU1QjlFXHU3M0IwXHVGRjFCXHU2RDRCXHU4QkQ1XHU2Q0U4XHU1MTY1XHUzMDBDXHU1M0VBXHU2M0E4XHU4RkRCXHU1MDQ3XHU2NUY2XHU5NDlGXHUzMDBEXHU3Njg0XHU3MjQ4XHU2NzJDXHUzMDAyICovXG4gIHNsZWVwPzogKG1zOiBudW1iZXIpID0+IFByb21pc2U8dm9pZD5cbiAgLyoqIFx1NTNENlx1NUY1M1x1NTI0RFx1NjVGNlx1NTIzQlx1RkYwQ1x1OUVEOFx1OEJBNCBEYXRlLm5vd1x1RkYxQlx1NkQ0Qlx1OEJENVx1NkNFOFx1NTE2NVx1NTA0N1x1NjVGNlx1OTQ5Rlx1MzAwMiAqL1xuICBub3c/OiAoKSA9PiBudW1iZXJcbiAgLyoqIFx1NjczQVx1NTY2OFx1NEVCQSBRUSBcdTUzRjdcdUZGMUFcdTVGNTJcdTRFMDBcdTUzMTZcdTY1RjZcdTUyMjRcdTVCOUEgYXRCb3RcdTMwMDIgKi9cbiAgc2VsZlVpbj86IHN0cmluZ1xuICAvKiogXHU2NUU1XHU1RkQ3XHU1MUZBXHU1M0UzXHVGRjFBXHU1MzU1XHU5ODc1XHU1OTMxXHU4RDI1XHUzMDAxXHU0RjVDXHU0RTFBXHU1OTMxXHU4RDI1XHU2NUY2XHU1NDRBXHU4QjY2XHUzMDAyICovXG4gIGxvZz86IExvZ1Npbmtcbn1cblxuLyoqIFx1N0YzQVx1NTNFM1x1NTM5Rlx1NTZFMFx1NjU4N1x1Njg0OFx1RkYwOFx1OTc2Mlx1Njc3Rlx1NEUwRVx1NkQ0Qlx1OEJENVx1OTBGRFx1NjMwOVx1OEZEOVx1NEUwOVx1NEUyQVx1NUI1N1x1N0IyNlx1NEUzMlx1NjVBRFx1OEEwMFx1RkYwOVx1MzAwMiAqL1xuY29uc3QgR0FQX1JFQVNPTiA9IHtcbiAgLyoqIFx1OEZCRVx1NTIzMFx1NkIyMVx1NjU3MFx1NEUwQVx1OTY1MFx1RkYwQ1x1NjZGNFx1NjVFOVx1NzY4NFx1NkNBMVx1NjJDOVx1MzAwMiAqL1xuICBsaW1pdDogJ1x1OEQ4NVx1NEUwQVx1OTY1MCcsXG4gIC8qKiBcdTY3MDlcdTZFMzhcdTY4MDdcdTRGNDZcdTdGRkJcdTUyMzBcdTU5MzRcdTRFNUZcdTZDQTFcdTU0N0RcdTRFMkRcdUZGMENcdThCRjRcdTY2MEVcdTRFMkRcdTk1RjRcdTY3MDlcdTY1QURcdTVDNDJcdTMwMDIgKi9cbiAgY3Vyc29yTWlzczogJ1x1NTZERVx1NkVBRlx1NEUwRFx1NTIzMFx1NkUzOFx1NjgwNycsXG4gIC8qKiBcdTk5OTZcdTZCMjFcdTYzODhcdTRFODhcdTZDQTFcdTY3MDlcdTZFMzhcdTY4MDdcdUZGMENcdTdGRkJcdTUyMzBcdTdGNTFcdTUxNzNcdTVDM0RcdTU5MzRcdTRFM0FcdTZCNjJcdTMwMDIgKi9cbiAgZ3JhbnRFbmQ6ICdncmFudFx1NTZERVx1ODg2NVx1NTIzMFx1NTkzNCcsXG4gIC8qKiBcdTVGMDBcdTY3M0EgLyBcdTkxQ0RcdThGREVcdTY1RjZcdTZDQTFcdTY3MDlcdTZFMzhcdTY4MDdcdUZGMENcdTdGRkJcdTUyMzBcdTdGNTFcdTUxNzNcdTVDM0RcdTU5MzRcdTRFM0FcdTZCNjJcdTMwMDIgKi9cbiAgc3RhcnRFbmQ6ICdcdTU0MkZcdTUyQThcdTU2REVcdTg4NjVcdTUyMzBcdTU5MzQnLFxufVxuXG4vKipcbiAqIFx1NzcxRlx1N0I0OVx1NUY4NVx1RkYxQVx1NzUxRlx1NEVBN1x1NzNBRlx1NTg4M1x1NzUyOFx1RkYwQ1x1NkQ0Qlx1OEJENVx1NEUwMFx1NUY4Qlx1NkNFOFx1NTE2NVx1NTA0N1x1NzY4NFx1MzAwMlxuICogQHBhcmFtIG1zIFx1NkJFQlx1NzlEMlx1MzAwMlxuICogQHJldHVybnMgXHU1MjMwXHU3MEI5XHU1NDBFIHJlc29sdmVcdTMwMDJcbiAqL1xuZnVuY3Rpb24gcmVhbFNsZWVwKG1zOiBudW1iZXIpOiBQcm9taXNlPHZvaWQ+IHtcbiAgcmV0dXJuIG5ldyBQcm9taXNlKChyZXNvbHZlKSA9PiBzZXRUaW1lb3V0KHJlc29sdmUsIG1zKSlcbn1cblxuLyoqXG4gKiBcdTRFQ0VcdTRFMDBcdTk4NzVcdTUzOUZcdTU5Q0JcdTZEODhcdTYwNkZcdTkxQ0NcdTUzRDZcdTdGRkJcdTk4NzVcdTk1MUFcdTcwQjlcdUZGMDhcdTY3MkNcdTk4NzVcdTY3MDBcdTY1RTlcdTRFMDBcdTY3NjFcdTc2ODQgbWVzc2FnZV9zZXFcdUZGMDlcdTMwMDJcbiAqIEBwYXJhbSBwYWdlIFx1NjcyQ1x1OTg3NVx1NkQ4OFx1NjA2Rlx1RkYwOFx1N0Y1MVx1NTE3M1x1NEUwMFx1ODIyQ1x1NjMwOVx1NjVGNlx1OTVGNFx1NTM0N1x1NUU4Rlx1RkYwOVx1MzAwMlxuICogQHJldHVybnMgXHU5NTFBXHU3MEI5IHNlcVx1RkYxQlx1NjJGRlx1NEUwRFx1NTIzMFx1OEZENFx1NTZERSBudWxsXHUzMDAyXG4gKi9cbmZ1bmN0aW9uIG9sZGVzdFNlcShwYWdlOiBIaXN0b3J5TXNnW10pOiBudW1iZXIgfCBudWxsIHtcbiAgY29uc3QgZmlyc3QgPSBwYWdlWzBdXG4gIGNvbnN0IHZhbHVlID0gZmlyc3Q/Lm1lc3NhZ2Vfc2VxXG4gIGNvbnN0IHBhcnNlZCA9XG4gICAgdHlwZW9mIHZhbHVlID09PSAnbnVtYmVyJyA/IHZhbHVlIDogdHlwZW9mIHZhbHVlID09PSAnc3RyaW5nJyAmJiB2YWx1ZSAhPT0gJycgPyBOdW1iZXIodmFsdWUpIDogTnVtYmVyLk5hTlxuICByZXR1cm4gTnVtYmVyLmlzRmluaXRlKHBhcnNlZCkgPyBwYXJzZWQgOiBudWxsXG59XG5cbi8qKlxuICogXHU1MjFCXHU1RUZBXHU1NkRFXHU4ODY1IHdvcmtlclx1RkYxQVx1NTNFQVx1NjcwOVx1NEUwMFx1Njc2MVx1NjI2N1x1ODg0Q1x1OTRGRVx1RkYwQ1x1NTE2NVx1OTYxRlx1NTM3M1x1NjM5Mlx1OTYxRlx1MzAwMlxuICogQHBhcmFtIG9wdGlvbnMgXHU4OUMxIEJhY2tmaWxsT3B0aW9uc1x1MzAwMlxuICogQHJldHVybnMgXHU1NkRFXHU4ODY1IHdvcmtlclx1MzAwMlxuICovXG5leHBvcnQgZnVuY3Rpb24gY3JlYXRlQmFja2ZpbGxXb3JrZXIob3B0aW9uczogQmFja2ZpbGxPcHRpb25zKTogQmFja2ZpbGxXb3JrZXIge1xuICBjb25zdCB7XG4gICAgZmVlZCxcbiAgICBjdXJzb3JzLFxuICAgIGdhcHMsXG4gICAgZmV0Y2g6IGZldGNoUGFnZSxcbiAgICBsaW1pdHMsXG4gICAgcGFnZVNpemUgPSA1MCxcbiAgICByZXF1ZXN0SW50ZXJ2YWxNcyA9IDUwMCxcbiAgICBzbGVlcCA9IHJlYWxTbGVlcCxcbiAgICBub3cgPSBEYXRlLm5vdyxcbiAgICBzZWxmVWluID0gJycsXG4gICAgbG9nLFxuICB9ID0gb3B0aW9uc1xuXG4gIC8qKiBcdTRFMzJcdTg4NENcdTYyNjdcdTg4NENcdTk0RkVcdUZGMUFcdTYyNDBcdTY3MDlcdTRGNUNcdTRFMUFcdTYzOTJcdTU3MjhcdThGRDlcdTRFMDBcdTY3NjFcdTk0RkVcdTRFMEFcdTMwMDIgKi9cbiAgbGV0IHRhaWw6IFByb21pc2U8dm9pZD4gPSBQcm9taXNlLnJlc29sdmUoKVxuICAvKiogXHU1MTY4XHU1QzQwXHU1REYyXHU1M0QxXHU1MUZBXHU3Njg0XHU4QkY3XHU2QzQyXHU2NTcwXHVGRjFBXHU1M0VBXHU2NzA5XHU1QjgzXHU0RTNBIDAgXHU2NUY2XHU3QjJDXHU0RTAwXHU5ODc1XHU3QUNCXHU1MjNCXHU1M0QxXHVGRjBDXHU0RTRCXHU1NDBFXHU2QkNGXHU5ODc1XHU1MTQ4XHU3QjQ5XHU0RTAwXHU2QjIxXHUzMDAyICovXG4gIGxldCByZXF1ZXN0cyA9IDBcbiAgLyoqIFx1OEZEQlx1NUVBNlx1NTZERVx1OEMwM1x1NTIxN1x1ODg2OFx1MzAwMiAqL1xuICBjb25zdCBwcm9ncmVzc0NiczogQXJyYXk8KHByb2dyZXNzOiBCYWNrZmlsbFByb2dyZXNzKSA9PiB2b2lkPiA9IFtdXG4gIC8qKiBcdTRGNUNcdTRFMUFcdTdFRDNcdTY3NUZcdTU2REVcdThDMDNcdTUyMTdcdTg4NjhcdTMwMDIgKi9cbiAgY29uc3QgZG9uZUNiczogQXJyYXk8KGRvbmU6IEJhY2tmaWxsRG9uZSkgPT4gdm9pZD4gPSBbXVxuXG4gIC8qKlxuICAgKiBcdTVFN0ZcdTY0QURcdThGREJcdTVFQTZcdTdFRDlcdTYyNDBcdTY3MDlcdTZDRThcdTUxOENcdTY1QjlcdUZGMUJcdTU2REVcdThDMDNcdTc1MjhcdTVCODNcdTgxRUFcdTVERjFcdTUxRkFcdTk1MTlcdTRFNUZcdTRFMERcdTgwRkRcdTVFMjZcdTVEMjkgd29ya2VyXHUzMDAyXG4gICAqIEBwYXJhbSBwcm9ncmVzcyBcdThGREJcdTVFQTZcdTMwMDJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXG4gICAqL1xuICBmdW5jdGlvbiBlbWl0KHByb2dyZXNzOiBCYWNrZmlsbFByb2dyZXNzKTogdm9pZCB7XG4gICAgZm9yIChjb25zdCBjYiBvZiBwcm9ncmVzc0Nicykge1xuICAgICAgdHJ5IHtcbiAgICAgICAgY2IocHJvZ3Jlc3MpXG4gICAgICB9IGNhdGNoIChlcnJvcikge1xuICAgICAgICBsb2c/Lndhcm4oYFx1NTZERVx1ODg2NVx1OEZEQlx1NUVBNlx1NTZERVx1OEMwM1x1NUYwMlx1NUUzOFx1RkYxQSR7ZXJyb3IgaW5zdGFuY2VvZiBFcnJvciA/IGVycm9yLm1lc3NhZ2UgOiBTdHJpbmcoZXJyb3IpfWApXG4gICAgICB9XG4gICAgfVxuICB9XG5cbiAgLyoqXG4gICAqIFx1NUU3Rlx1NjRBRFx1NEY1Q1x1NEUxQVx1N0VEM1x1Njc1Rlx1RkYxQlx1NTQwQ1x1NjgzN1x1NEUwRFx1NTE0MVx1OEJCOFx1NTZERVx1OEMwM1x1NUYwMlx1NUUzOFx1NUY3MVx1NTRDRFx1OTYxRlx1NTIxN1x1MzAwMlxuICAgKiBAcGFyYW0gZG9uZSBcdTdFRDNcdTY3NUZcdTRGRTFcdTYwNkZcdTMwMDJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXG4gICAqL1xuICBmdW5jdGlvbiBlbWl0RG9uZShkb25lOiBCYWNrZmlsbERvbmUpOiB2b2lkIHtcbiAgICBmb3IgKGNvbnN0IGNiIG9mIGRvbmVDYnMpIHtcbiAgICAgIHRyeSB7XG4gICAgICAgIGNiKGRvbmUpXG4gICAgICB9IGNhdGNoIChlcnJvcikge1xuICAgICAgICBsb2c/Lndhcm4oYFx1NTZERVx1ODg2NVx1N0VEM1x1Njc1Rlx1NTZERVx1OEMwM1x1NUYwMlx1NUUzOFx1RkYxQSR7ZXJyb3IgaW5zdGFuY2VvZiBFcnJvciA/IGVycm9yLm1lc3NhZ2UgOiBTdHJpbmcoZXJyb3IpfWApXG4gICAgICB9XG4gICAgfVxuICB9XG5cbiAgLyoqXG4gICAqIFx1OEREMVx1NEUwMFx1NEUyQVx1NEYxQVx1OEJERFx1NzY4NFx1NTZERVx1ODg2NVx1RkYxQVx1N0ZGQlx1OTg3NSBcdTIxOTIgXHU1MTY1XHU1RTkzIFx1MjE5MiBcdTU0N0RcdTRFMkQvXHU1MjMwXHU1OTM0L1x1OEQ4NVx1OTY1MCBcdTIxOTIgXHU1MTk5XHU2RTM4XHU2ODA3XHU0RTBFXHU3RjNBXHU1M0UzXHUzMDAyXG4gICAqIEBwYXJhbSBqb2IgXHU0RjFBXHU4QkREXHU0RTBFXHU1MzlGXHU1NkUwXHUzMDAyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxuICAgKi9cbiAgYXN5bmMgZnVuY3Rpb24gYmFja2ZpbGxDaGF0KGpvYjogeyBjaGF0SWQ6IHN0cmluZzsgcmVhc29uOiBCYWNrZmlsbFJlYXNvbiB9KTogUHJvbWlzZTx2b2lkPiB7XG4gICAgY29uc3QgY2FwID0gTWF0aC5tYXgoMCwgbGltaXRzW2pvYi5yZWFzb25dKVxuICAgIGNvbnN0IGN1cnNvciA9IGN1cnNvcnMuZ2V0KGpvYi5jaGF0SWQpXG4gICAgLyoqIFx1NjcwOVx1NkUzOFx1NjgwN1x1NjI0RFx1OEMwOFx1NUY5N1x1NEUwQVx1MzAwQ1x1NTQ3RFx1NEUyRFx1MzAwRFx1RkYxQlx1NkNBMVx1NjcwOVx1NkUzOFx1NjgwN1x1NUMzMVx1NjYyRlx1OTk5Nlx1NkIyMVx1NjM4OFx1NEU4OFx1MzAwMiAqL1xuICAgIGNvbnN0IGhpdE1pZCA9IGN1cnNvcj8ubGFzdE1pZCA/PyBudWxsXG4gICAgY29uc3QgY29sbGVjdGVkOiBGZWVkUmVjb3JkW10gPSBbXVxuICAgIGxldCBzZXE6IG51bWJlciB8IHVuZGVmaW5lZFxuICAgIGxldCBmZXRjaGVkID0gMFxuICAgIGxldCBoaXQgPSBmYWxzZVxuICAgIGxldCByZWFjaGVkRW5kID0gZmFsc2VcblxuICAgIHdoaWxlIChmZXRjaGVkIDwgY2FwKSB7XG4gICAgICBpZiAocmVxdWVzdHMgPiAwKSBhd2FpdCBzbGVlcChyZXF1ZXN0SW50ZXJ2YWxNcylcbiAgICAgIGNvbnN0IGNvdW50ID0gTWF0aC5taW4ocGFnZVNpemUsIGNhcCAtIGZldGNoZWQpXG4gICAgICBsZXQgcGFnZTogSGlzdG9yeU1zZ1tdXG4gICAgICB0cnkge1xuICAgICAgICBwYWdlID0gYXdhaXQgZmV0Y2hQYWdlKGpvYi5jaGF0SWQsIHsgc2VxLCBjb3VudCB9KVxuICAgICAgICByZXF1ZXN0cyArPSAxXG4gICAgICB9IGNhdGNoIChlcnJvcikge1xuICAgICAgICBsb2c/Lndhcm4oXG4gICAgICAgICAgYFx1NTZERVx1ODg2NSAke2pvYi5jaGF0SWR9IFx1N0IyQyAke3JlcXVlc3RzICsgMX0gXHU2QjIxXHU4QkY3XHU2QzQyXHU1OTMxXHU4RDI1XHVGRjFBJHtlcnJvciBpbnN0YW5jZW9mIEVycm9yID8gZXJyb3IubWVzc2FnZSA6IFN0cmluZyhlcnJvcil9YCxcbiAgICAgICAgKVxuICAgICAgICByZXR1cm5cbiAgICAgIH1cblxuICAgICAgaWYgKHBhZ2UubGVuZ3RoID09PSAwKSB7XG4gICAgICAgIHJlYWNoZWRFbmQgPSB0cnVlXG4gICAgICAgIGJyZWFrXG4gICAgICB9XG5cbiAgICAgIGNvbnN0IHJlY29yZHMgPSBwYWdlLm1hcCgobXNnKSA9PiB0b0ZlZWRSZWNvcmQobXNnLCBqb2IuY2hhdElkLCBqb2IucmVhc29uLCB7IHNlbGZVaW4gfSkpXG4gICAgICBmZWVkLmFwcGVuZElmQWJzZW50KHJlY29yZHMpXG4gICAgICBjb2xsZWN0ZWQucHVzaCguLi5yZWNvcmRzKVxuICAgICAgZmV0Y2hlZCArPSBwYWdlLmxlbmd0aFxuICAgICAgZW1pdCh7IGNoYXRJZDogam9iLmNoYXRJZCwgZG9uZTogZmV0Y2hlZCwgdG90YWw6IGNhcCB9KVxuXG4gICAgICBpZiAoaGl0TWlkICE9PSBudWxsICYmIHBhZ2Uuc29tZSgobXNnKSA9PiBTdHJpbmcobXNnLm1lc3NhZ2VfaWQgPz8gbXNnLnJlYWxfaWQgPz8gJycpID09PSBoaXRNaWQpKSB7XG4gICAgICAgIGhpdCA9IHRydWVcbiAgICAgICAgYnJlYWtcbiAgICAgIH1cblxuICAgICAgY29uc3QgbmV4dFNlcSA9IG9sZGVzdFNlcShwYWdlKVxuICAgICAgaWYgKHBhZ2UubGVuZ3RoIDwgY291bnQgfHwgbmV4dFNlcSA9PT0gbnVsbCB8fCBuZXh0U2VxID09PSBzZXEpIHtcbiAgICAgICAgcmVhY2hlZEVuZCA9IHRydWVcbiAgICAgICAgYnJlYWtcbiAgICAgIH1cbiAgICAgIHNlcSA9IG5leHRTZXFcbiAgICB9XG5cbiAgICAvLyBcdTZDQTFcdTU0N0RcdTRFMkRcdTZFMzhcdTY4MDdcdUZGMUFcdTg5ODFcdTRFNDhcdThEODVcdTRFODZcdTRFMEFcdTk2NTBcdUZGMENcdTg5ODFcdTRFNDhcdTdGNTFcdTUxNzNcdTVDMzFcdThGRDlcdTRFNDhcdTU5MUFcdUZGMENcdTRFMjRcdTc5Q0RcdTkwRkRcdTg5ODFcdTc1NTlcdTc1RDVcbiAgICBpZiAoIWhpdCkge1xuICAgICAgaWYgKGZldGNoZWQgPj0gY2FwKSB7XG4gICAgICAgIGdhcHMucmVjb3JkKHsgY2hhdElkOiBqb2IuY2hhdElkLCBhdDogbm93KCksIHJlYXNvbjogR0FQX1JFQVNPTi5saW1pdCwgYmY6IGpvYi5yZWFzb24gfSlcbiAgICAgIH0gZWxzZSBpZiAocmVhY2hlZEVuZCkge1xuICAgICAgICBnYXBzLnJlY29yZCh7XG4gICAgICAgICAgY2hhdElkOiBqb2IuY2hhdElkLFxuICAgICAgICAgIGF0OiBub3coKSxcbiAgICAgICAgICByZWFzb246XG4gICAgICAgICAgICBoaXRNaWQgPT09IG51bGxcbiAgICAgICAgICAgICAgPyBqb2IucmVhc29uID09PSAnZ3JhbnQnXG4gICAgICAgICAgICAgICAgPyBHQVBfUkVBU09OLmdyYW50RW5kXG4gICAgICAgICAgICAgICAgOiBHQVBfUkVBU09OLnN0YXJ0RW5kXG4gICAgICAgICAgICAgIDogR0FQX1JFQVNPTi5jdXJzb3JNaXNzLFxuICAgICAgICAgIGZyb21NaWQ6IGhpdE1pZCxcbiAgICAgICAgICBiZjogam9iLnJlYXNvbixcbiAgICAgICAgfSlcbiAgICAgIH1cbiAgICB9XG5cbiAgICAvLyBcdTZFMzhcdTY4MDdcdTUzRDZcdTMwMENcdTY3MkNcdTZCMjFcdTYyQzlcdTUyMzBcdTc2ODRcdTY3MDBcdTY1QjBcdTRFMDBcdTY3NjFcdTMwMERcdUZGMUFcdTRFMEJcdTZCMjFcdTVGMDBcdTY3M0EvXHU5MUNEXHU4RkRFXHU0RUNFXHU4RkQ5XHU5MUNDXHU1RjgwXHU0RTBBXHU2M0E1XG4gICAgaWYgKGNvbGxlY3RlZC5sZW5ndGggPiAwKSB7XG4gICAgICBsZXQgbmV3ZXN0ID0gY29sbGVjdGVkWzBdIGFzIEZlZWRSZWNvcmRcbiAgICAgIGZvciAoY29uc3QgcmVjIG9mIGNvbGxlY3RlZCkgaWYgKHJlYy5hdCA+PSBuZXdlc3QuYXQpIG5ld2VzdCA9IHJlY1xuICAgICAgY3Vyc29ycy5zZXQoam9iLmNoYXRJZCwgeyBsYXN0TWlkOiBuZXdlc3QubWlkLCBsYXN0U2VxOiBuZXdlc3Quc2VxLCBsYXN0QXQ6IG5ld2VzdC5hdCB9IHNhdGlzZmllcyBDdXJzb3IpXG4gICAgfVxuICB9XG5cbiAgLyoqXG4gICAqIFx1OEREMVx1NEUwMFx1NEUyQVx1NEY1Q1x1NEUxQVx1RkYxQVx1NEVGQlx1NEY1NVx1NUYwMlx1NUUzOFx1OTBGRFx1NTNFQVx1OEJCMFx1NjVFNVx1NUZEN1x1RkYwQ1x1NEZERFx1OEJDMVx1OTYxRlx1NTIxN1x1NEUwRFx1NjVBRFx1MzAwMlxuICAgKiBAcGFyYW0gam9iIFx1NEY1Q1x1NEUxQVx1MzAwMlxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcbiAgICovXG4gIGFzeW5jIGZ1bmN0aW9uIHJ1bihqb2I6IHsgY2hhdElkOiBzdHJpbmc7IHJlYXNvbjogQmFja2ZpbGxSZWFzb24gfSk6IFByb21pc2U8dm9pZD4ge1xuICAgIGxldCBlcnJvciA9IGZhbHNlXG4gICAgdHJ5IHtcbiAgICAgIGF3YWl0IGJhY2tmaWxsQ2hhdChqb2IpXG4gICAgfSBjYXRjaCAoZXJyKSB7XG4gICAgICBlcnJvciA9IHRydWVcbiAgICAgIGxvZz8ud2FybihgXHU1NkRFXHU4ODY1ICR7am9iLmNoYXRJZH0gXHU1RjAyXHU1RTM4XHVGRjFBJHtlcnIgaW5zdGFuY2VvZiBFcnJvciA/IGVyci5tZXNzYWdlIDogU3RyaW5nKGVycil9YClcbiAgICB9IGZpbmFsbHkge1xuICAgICAgZW1pdERvbmUoeyBjaGF0SWQ6IGpvYi5jaGF0SWQsIHJlYXNvbjogam9iLnJlYXNvbiwgZXJyb3IgfSlcbiAgICB9XG4gIH1cblxuICByZXR1cm4ge1xuICAgIGVucXVldWUoam9iOiB7IGNoYXRJZDogc3RyaW5nOyByZWFzb246IEJhY2tmaWxsUmVhc29uIH0pOiB2b2lkIHtcbiAgICAgIHRhaWwgPSB0YWlsLnRoZW4oKCkgPT4gcnVuKGpvYikpXG4gICAgfSxcblxuICAgIG9uUHJvZ3Jlc3MoY2I6IChwcm9ncmVzczogQmFja2ZpbGxQcm9ncmVzcykgPT4gdm9pZCk6IHZvaWQge1xuICAgICAgcHJvZ3Jlc3NDYnMucHVzaChjYilcbiAgICB9LFxuXG4gICAgb25Eb25lKGNiOiAoZG9uZTogQmFja2ZpbGxEb25lKSA9PiB2b2lkKTogdm9pZCB7XG4gICAgICBkb25lQ2JzLnB1c2goY2IpXG4gICAgfSxcblxuICAgIGFzeW5jIGlkbGUoKTogUHJvbWlzZTx2b2lkPiB7XG4gICAgICBhd2FpdCB0YWlsXG4gICAgfSxcbiAgfVxufVxuIiwgIi8vIEx1bWEgXHUwMEI3IFx1NkUzOFx1NjgwN1x1NEUwRVx1N0YzQVx1NTNFM1x1NzY4NFx1NUMwRlx1OEJGQlx1NTE5OVx1NUMwMVx1ODhDNVx1RkYwOFx1N0VBRlx1OTAzQlx1OEY5MVx1RkYwQ1x1NEUwRFx1NEY5RFx1OEQ1NiBEU0ggLyBPbmVCb3RcdUZGMDlcbi8vXG4vLyBcdTRFMjRcdTRFMkFcdTY1ODdcdTRFRjZcdUZGMUFcbi8vICAgY3Vyc29ycy5qc29uICBcdTZCQ0ZcdTRGMUFcdThCRERcdTRFMDBcdTY4M0NcdTZFMzhcdTY4MDdcdUZGMENcdTVFNzNcdTk0RkFcdTYyMTAgeyBcImdyb3VwOjEyM1wiOiB7IGxhc3RNaWQsIGxhc3RTZXEsIGxhc3RBdCB9IH1cdUZGMDhcdThCQkVcdThCQTEgXHUwMEE3NS4zXHVGRjA5XG4vLyAgIGdhcHMuanNvbiAgICAgXHU4ODY1XHU0RTBEXHU1NkRFXHU2NzY1XHU3Njg0XHU3RjNBXHU1M0UzXHU2NTcwXHU3RUM0XHVGRjBDXHU1NkRFXHU3QjU0XHUzMDBDXHU0RTNBXHU0RUMwXHU0RTQ4XHU2NkY0XHU2NUU5L1x1NjdEMFx1NkJCNVx1NjVGNlx1OTVGNFx1NkNBMVx1NjcwOVx1NEU4Nlx1MzAwRFx1RkYwOFx1OEJCRVx1OEJBMSBcdTAwQTc1LjRcdUZGMDlcbi8vXG4vLyBcdThCRkJcdTUxOTlcdTUzRTNcdTVGODRcdUZGMUFcdThGN0RcdTUxNjVcdTRFMDBcdTZCMjFcdThGREJcdTUxODVcdTVCNThcdUZGMENcdTZCQ0ZcdTZCMjFcdTUzRDhcdTY2RjRcdTY1NzRcdTRGNTNcdTUzOUZcdTVCNTBcdTg0M0RcdTc2RDhcdUZGMDhjb3JlL3N0b3JlLnRzIFx1NzY4NCB3cml0ZUpzb25cdUZGMDlcdUZGMUJcbi8vIFx1NjU4N1x1NEVGNlx1NTE5OVx1NTc0Rlx1NjVGNlx1NjMwOVx1N0E3QVx1NjU3MFx1NjM2RVx1NTkwNFx1NzQwNlx1NUU3Nlx1NTQ0QVx1OEI2Nlx1RkYwQ1x1OEZEQlx1N0EwQlx1NEUwRFx1NUQyOVx1MzAwMlxuXG5pbXBvcnQgeyBleGlzdHNTeW5jIH0gZnJvbSAnbm9kZTpmcydcbmltcG9ydCB7IGpvaW4gfSBmcm9tICdub2RlOnBhdGgnXG5cbmltcG9ydCB0eXBlIHsgTG9nU2luayB9IGZyb20gJy4uL2NvcmUvbG9nZ2VyLmpzJ1xuaW1wb3J0IHsgcmVhZEpzb24sIHdyaXRlSnNvbiB9IGZyb20gJy4uL2NvcmUvc3RvcmUuanMnXG5pbXBvcnQgdHlwZSB7IEN1cnNvciwgR2FwIH0gZnJvbSAnLi90eXBlcy5qcydcblxuLyoqIFx1NkUzOFx1NjgwN1x1NTFGQVx1NTNFM1x1RkYxQVx1NTZERVx1ODg2NSB3b3JrZXIgXHU1M0VBXHU3NTI4IGdldCAvIHNldFx1MzAwMiAqL1xuZXhwb3J0IGludGVyZmFjZSBDdXJzb3JTdG9yZSB7XG4gIC8qKiBcdThCRkJcdTY3RDBcdTRGMUFcdThCRERcdTc2ODRcdTZFMzhcdTY4MDdcdUZGMUJcdTZDQTFcdTY3MDlcdThGRDRcdTU2REUgbnVsbFx1MzAwMiAqL1xuICBnZXQoY2hhdElkOiBzdHJpbmcpOiBDdXJzb3IgfCBudWxsXG4gIC8qKiBcdTUxOTlcdTY3RDBcdTRGMUFcdThCRERcdTZFMzhcdTY4MDdcdTVFNzZcdTg0M0RcdTc2RDhcdTMwMDIgKi9cbiAgc2V0KGNoYXRJZDogc3RyaW5nLCBjdXJzb3I6IEN1cnNvcik6IHZvaWRcbiAgLyoqIFx1NTIyMFx1NjM4OVx1NjdEMFx1NEYxQVx1OEJERFx1NkUzOFx1NjgwN1x1NUU3Nlx1ODQzRFx1NzZEOFx1RkYxQlx1NjcyQ1x1Njc2NVx1NkNBMVx1NjcwOVx1NUMzMVx1OEZENFx1NTZERSBmYWxzZVx1MzAwMiAqL1xuICByZW1vdmUoY2hhdElkOiBzdHJpbmcpOiBib29sZWFuXG4gIC8qKiBcdTUyMTdcdTUxRkFcdTUxNjhcdTkwRThcdTZFMzhcdTY4MDdcdUZGMENcdTYzMDkgbGFzdEF0IFx1OTY0RFx1NUU4Rlx1RkYwOFx1NjcwMFx1OEZEMVx1NkQzQlx1OERDM1x1NTcyOFx1NTI0RFx1RkYwQ1x1NEY5Qlx1NUYwMFx1NjczQVx1NTZERVx1ODg2NVx1NjM5Mlx1NEYxOFx1NTE0OFx1N0VBN1x1RkYwOVx1MzAwMiAqL1xuICBsaXN0KCk6IEFycmF5PHsgY2hhdElkOiBzdHJpbmcgfSAmIEN1cnNvcj5cbn1cblxuLyoqIFx1N0YzQVx1NTNFM1x1NTFGQVx1NTNFM1x1MzAwMiAqL1xuZXhwb3J0IGludGVyZmFjZSBHYXBTdG9yZSB7XG4gIC8qKiBcdThGRkRcdTUyQTBcdTRFMDBcdTY3NjFcdTdGM0FcdTUzRTNcdTVFNzZcdTg0M0RcdTc2RDhcdTMwMDIgKi9cbiAgcmVjb3JkKGdhcDogR2FwKTogdm9pZFxuICAvKiogXHU2RTA1XHU3QTdBXHU2N0QwXHU0RjFBXHU4QkREXHU3Njg0XHU3RjNBXHU1M0UzXHU1RTc2XHU4NDNEXHU3NkQ4XHVGRjBDXHU4RkQ0XHU1NkRFXHU1MjIwXHU2Mzg5XHU3Njg0XHU2NzYxXHU2NTcwXHUzMDAyICovXG4gIGNsZWFyKGNoYXRJZDogc3RyaW5nKTogbnVtYmVyXG4gIC8qKiBcdTUyMTdcdTUxRkFcdTdGM0FcdTUzRTNcdUZGMDhcdTUzRUZcdTYzMDlcdTRGMUFcdThCRERcdThGQzdcdTZFRTRcdUZGMDlcdUZGMENcdTYzMDkgYXQgXHU1MzQ3XHU1RThGXHUzMDAyICovXG4gIGxpc3QoY2hhdElkPzogc3RyaW5nKTogR2FwW11cbn1cblxuLyoqIFx1NjI1M1x1NUYwMFx1NkUzOFx1NjgwNyAvIFx1N0YzQVx1NTNFM1x1NUI1OFx1NTBBOFx1OTcwMFx1ODk4MVx1NzY4NFx1NEY5RFx1OEQ1Nlx1MzAwMiAqL1xuZXhwb3J0IGludGVyZmFjZSBTdG9yZU9wdGlvbnMge1xuICAvKiogXHU2M0QyXHU0RUY2XHU2NTcwXHU2MzZFXHU2ODM5XHU3NkVFXHU1RjU1XHVGRjA4Y3Vyc29ycy5qc29uIC8gZ2Fwcy5qc29uIFx1NzZGNFx1NjNBNVx1ODQzRFx1NTcyOFx1NUI4M1x1NEUwQlx1OTc2Mlx1RkYwOVx1MzAwMiAqL1xuICBkYXRhRGlyOiBzdHJpbmdcbiAgLyoqIFx1NjVFNVx1NUZEN1x1NTFGQVx1NTNFM1x1RkYxQVx1NjU4N1x1NEVGNlx1NTE5OVx1NTc0Rlx1NjVGNlx1NTQ0QVx1OEI2Nlx1MzAwMiAqL1xuICBsb2c/OiBMb2dTaW5rXG59XG5cbi8qKiBcdTZFMzhcdTY4MDdcdTY1ODdcdTRFRjZcdTUxODVcdTVCQjlcdUZGMUFcdTVFNzNcdTk0RkFcdTc2ODQgY2hhdElkIFx1MjE5MiBDdXJzb3JcdTMwMDIgKi9cbnR5cGUgQ3Vyc29yRmlsZSA9IFJlY29yZDxzdHJpbmcsIHVua25vd24+XG5cbi8qKiBcdTdGM0FcdTUzRTNcdTY1ODdcdTRFRjZcdTUxODVcdTVCQjlcdUZGMUFcdTRFMDBcdTRFMkFcdTY1NzBcdTdFQzRcdTMwMDIgKi9cbmludGVyZmFjZSBHYXBGaWxlIHtcbiAgZ2Fwcz86IHVua25vd25cbn1cblxuLyoqXG4gKiBcdTYyOEFcdTY3MkFcdTc3RTVcdTUwM0NcdTY1MzZcdTdBODRcdTYyMTBcdTY3MDlcdTk2NTBcdTY1NzBcdTVCNTdcdUZGMENcdTk3NUVcdTY1NzBcdTVCNTdcdThGRDRcdTU2REUgbnVsbFx1MzAwMlxuICogQHBhcmFtIHZhbHVlIFx1NTM5Rlx1NTlDQlx1NTAzQ1x1MzAwMlxuICogQHJldHVybnMgXHU2NTcwXHU1QjU3XHU2MjE2IG51bGxcdTMwMDJcbiAqL1xuZnVuY3Rpb24gbnVtYmVyT3JOdWxsKHZhbHVlOiB1bmtub3duKTogbnVtYmVyIHwgbnVsbCB7XG4gIHJldHVybiB0eXBlb2YgdmFsdWUgPT09ICdudW1iZXInICYmIE51bWJlci5pc0Zpbml0ZSh2YWx1ZSkgPyB2YWx1ZSA6IG51bGxcbn1cblxuLyoqXG4gKiBcdTYyOEFcdTY1ODdcdTRFRjZcdTkxQ0NcdTc2ODRcdTRFMDBcdTY4M0NcdTY1MzZcdTdBODRcdTYyMTAgQ3Vyc29yXHVGRjBDXHU1QjU3XHU2QkI1XHU3QzdCXHU1NzhCXHU0RTBEXHU1QkY5XHU0RTAwXHU1RjhCXHU2MzA5XHU5RUQ4XHU4QkE0XHU1MDNDXHUzMDAyXG4gKiBAcGFyYW0gcmF3IFx1NTM5Rlx1NTlDQlx1NTAzQ1x1MzAwMlxuICogQHJldHVybnMgXHU2NTM2XHU3QTg0XHU1NDBFXHU3Njg0XHU2RTM4XHU2ODA3XHUzMDAyXG4gKi9cbmZ1bmN0aW9uIG5vcm1hbGl6ZUN1cnNvcihyYXc6IHVua25vd24pOiBDdXJzb3Ige1xuICBjb25zdCBzcmMgPSAocmF3ICYmIHR5cGVvZiByYXcgPT09ICdvYmplY3QnID8gcmF3IDoge30pIGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+XG4gIHJldHVybiB7XG4gICAgbGFzdE1pZDogdHlwZW9mIHNyYy5sYXN0TWlkID09PSAnc3RyaW5nJyAmJiBzcmMubGFzdE1pZCAhPT0gJycgPyBzcmMubGFzdE1pZCA6IG51bGwsXG4gICAgbGFzdFNlcTogbnVtYmVyT3JOdWxsKHNyYy5sYXN0U2VxKSxcbiAgICBsYXN0QXQ6IG51bWJlck9yTnVsbChzcmMubGFzdEF0KSA/PyAwLFxuICB9XG59XG5cbi8qKlxuICogXHU2MjhBXHU2NTg3XHU0RUY2XHU5MUNDXHU3Njg0XHU0RTAwXHU2NzYxXHU2NTM2XHU3QTg0XHU2MjEwIEdhcFx1RkYwQ1x1N0YzQVx1NTE3M1x1OTUyRVx1NUI1N1x1NkJCNVx1NzY4NFx1NzZGNFx1NjNBNVx1NEUyMlx1NUYwM1x1RkYwOFx1OEZENFx1NTZERSBudWxsXHVGRjA5XHUzMDAyXG4gKiBAcGFyYW0gcmF3IFx1NTM5Rlx1NTlDQlx1NTAzQ1x1MzAwMlxuICogQHJldHVybnMgXHU3RjNBXHU1M0UzXHU2MjE2IG51bGxcdTMwMDJcbiAqL1xuZnVuY3Rpb24gbm9ybWFsaXplR2FwKHJhdzogdW5rbm93bik6IEdhcCB8IG51bGwge1xuICBpZiAoIXJhdyB8fCB0eXBlb2YgcmF3ICE9PSAnb2JqZWN0JykgcmV0dXJuIG51bGxcbiAgY29uc3Qgc3JjID0gcmF3IGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+XG4gIGlmICh0eXBlb2Ygc3JjLmNoYXRJZCAhPT0gJ3N0cmluZycgfHwgc3JjLmNoYXRJZCA9PT0gJycpIHJldHVybiBudWxsXG4gIGlmICh0eXBlb2Ygc3JjLnJlYXNvbiAhPT0gJ3N0cmluZycpIHJldHVybiBudWxsXG4gIGlmICh0eXBlb2Ygc3JjLmF0ICE9PSAnbnVtYmVyJyB8fCAhTnVtYmVyLmlzRmluaXRlKHNyYy5hdCkpIHJldHVybiBudWxsXG4gIGNvbnN0IGJmID0gc3JjLmJmID09PSAnZ3JhbnQnIHx8IHNyYy5iZiA9PT0gJ3Jlc3RhcnQnIHx8IHNyYy5iZiA9PT0gJ3JlY29ubmVjdCcgPyBzcmMuYmYgOiAnZ3JhbnQnXG4gIHJldHVybiB7XG4gICAgY2hhdElkOiBzcmMuY2hhdElkLFxuICAgIGF0OiBzcmMuYXQsXG4gICAgcmVhc29uOiBzcmMucmVhc29uLFxuICAgIGZyb21NaWQ6IHR5cGVvZiBzcmMuZnJvbU1pZCA9PT0gJ3N0cmluZycgPyBzcmMuZnJvbU1pZCA6IG51bGwsXG4gICAgYmYsXG4gICAgZnJvbUF0OiBudW1iZXJPck51bGwoc3JjLmZyb21BdCksXG4gICAgdG9BdDogbnVtYmVyT3JOdWxsKHNyYy50b0F0KSxcbiAgfVxufVxuXG4vKipcbiAqIFx1NjI1M1x1NUYwMFx1NkUzOFx1NjgwN1x1NUI1OFx1NTBBOFx1RkYxQVx1NTQyRlx1NTJBOFx1NjVGNlx1OEY3RFx1NTE2NSBjdXJzb3JzLmpzb25cdUZGMENcdTUzRDhcdTY2RjRcdTUzNzNcdTY1NzRcdTRGNTNcdTg0M0RcdTc2RDhcdTMwMDJcbiAqIEBwYXJhbSBvcHRpb25zIFx1ODlDMSBTdG9yZU9wdGlvbnNcdTMwMDJcbiAqIEByZXR1cm5zIFx1NkUzOFx1NjgwN1x1NTFGQVx1NTNFM1x1MzAwMlxuICovXG5leHBvcnQgZnVuY3Rpb24gb3BlbkN1cnNvcnMob3B0aW9uczogU3RvcmVPcHRpb25zKTogQ3Vyc29yU3RvcmUge1xuICBjb25zdCBmaWxlID0gam9pbihvcHRpb25zLmRhdGFEaXIsICdjdXJzb3JzLmpzb24nKVxuICBjb25zdCBmYWxsYmFjazogQ3Vyc29yRmlsZSA9IHt9XG4gIGNvbnN0IHJhdyA9IHJlYWRKc29uPEN1cnNvckZpbGU+KGZpbGUsIGZhbGxiYWNrKVxuICBpZiAocmF3ID09PSBmYWxsYmFjayAmJiBleGlzdHNTeW5jKGZpbGUpKSBvcHRpb25zLmxvZz8ud2FybihgY3Vyc29ycy5qc29uIFx1OEJGQlx1NTNENlx1NTkzMVx1OEQyNVx1RkYwQ1x1NURGMlx1NjMwOVx1N0E3QVx1NkUzOFx1NjgwN1x1NTkwNFx1NzQwNlx1RkYxQSR7ZmlsZX1gKVxuXG4gIC8qKiBcdTUxODVcdTVCNThcdTcwRURcdTY1NzBcdTYzNkVcdUZGMUF3b3JrZXIgXHU2QkNGXHU5ODc1XHU5MEZEXHU4OTgxIGdldFx1RkYwQ1x1NEUwRFx1NzhCMFx1NzhDMVx1NzZEOFx1MzAwMiAqL1xuICBjb25zdCB0YWJsZSA9IG5ldyBNYXA8c3RyaW5nLCBDdXJzb3I+KClcbiAgZm9yIChjb25zdCBbY2hhdElkLCB2YWx1ZV0gb2YgT2JqZWN0LmVudHJpZXMocmF3ID8/IHt9KSkgdGFibGUuc2V0KGNoYXRJZCwgbm9ybWFsaXplQ3Vyc29yKHZhbHVlKSlcblxuICAvKipcbiAgICogXHU2MjhBXHU1MTg1XHU1QjU4XHU2NTc0XHU0RjUzXHU1MTk5XHU2MjEwIGN1cnNvcnMuanNvblx1RkYwOFx1NTM5Rlx1NUI1MFx1NTE5OVx1RkYwOVx1MzAwMlxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcbiAgICovXG4gIGZ1bmN0aW9uIHBlcnNpc3QoKTogdm9pZCB7XG4gICAgY29uc3Qgb3V0OiBSZWNvcmQ8c3RyaW5nLCBDdXJzb3I+ID0ge31cbiAgICBmb3IgKGNvbnN0IFtjaGF0SWQsIGN1cnNvcl0gb2YgdGFibGUpIG91dFtjaGF0SWRdID0gY3Vyc29yXG4gICAgd3JpdGVKc29uKGZpbGUsIG91dClcbiAgfVxuXG4gIHJldHVybiB7XG4gICAgZ2V0KGNoYXRJZDogc3RyaW5nKTogQ3Vyc29yIHwgbnVsbCB7XG4gICAgICByZXR1cm4gdGFibGUuZ2V0KGNoYXRJZCkgPz8gbnVsbFxuICAgIH0sXG5cbiAgICBzZXQoY2hhdElkOiBzdHJpbmcsIGN1cnNvcjogQ3Vyc29yKTogdm9pZCB7XG4gICAgICB0YWJsZS5zZXQoY2hhdElkLCBub3JtYWxpemVDdXJzb3IoY3Vyc29yKSlcbiAgICAgIHBlcnNpc3QoKVxuICAgIH0sXG5cbiAgICByZW1vdmUoY2hhdElkOiBzdHJpbmcpOiBib29sZWFuIHtcbiAgICAgIGlmICghdGFibGUuZGVsZXRlKGNoYXRJZCkpIHJldHVybiBmYWxzZVxuICAgICAgcGVyc2lzdCgpXG4gICAgICByZXR1cm4gdHJ1ZVxuICAgIH0sXG5cbiAgICBsaXN0KCk6IEFycmF5PHsgY2hhdElkOiBzdHJpbmcgfSAmIEN1cnNvcj4ge1xuICAgICAgcmV0dXJuIFsuLi50YWJsZS5lbnRyaWVzKCldLm1hcCgoW2NoYXRJZCwgY3Vyc29yXSkgPT4gKHsgY2hhdElkLCAuLi5jdXJzb3IgfSkpLnNvcnQoKGEsIGIpID0+IGIubGFzdEF0IC0gYS5sYXN0QXQpXG4gICAgfSxcbiAgfVxufVxuXG4vKipcbiAqIFx1NjI1M1x1NUYwMFx1N0YzQVx1NTNFM1x1NUI1OFx1NTBBOFx1RkYxQVx1NTQyRlx1NTJBOFx1NjVGNlx1OEY3RFx1NTE2NSBnYXBzLmpzb25cdUZGMENcdThGRkRcdTUyQTBcdTUzNzNcdTY1NzRcdTRGNTNcdTg0M0RcdTc2RDhcdTMwMDJcbiAqIEBwYXJhbSBvcHRpb25zIFx1ODlDMSBTdG9yZU9wdGlvbnNcdTMwMDJcbiAqIEByZXR1cm5zIFx1N0YzQVx1NTNFM1x1NTFGQVx1NTNFM1x1MzAwMlxuICovXG5leHBvcnQgZnVuY3Rpb24gb3BlbkdhcHMob3B0aW9uczogU3RvcmVPcHRpb25zKTogR2FwU3RvcmUge1xuICBjb25zdCBmaWxlID0gam9pbihvcHRpb25zLmRhdGFEaXIsICdnYXBzLmpzb24nKVxuICBjb25zdCBmYWxsYmFjazogR2FwRmlsZSA9IHsgZ2FwczogW10gfVxuICBjb25zdCByYXcgPSByZWFkSnNvbjxHYXBGaWxlPihmaWxlLCBmYWxsYmFjaylcbiAgaWYgKHJhdyA9PT0gZmFsbGJhY2sgJiYgZXhpc3RzU3luYyhmaWxlKSkgb3B0aW9ucy5sb2c/Lndhcm4oYGdhcHMuanNvbiBcdThCRkJcdTUzRDZcdTU5MzFcdThEMjVcdUZGMENcdTVERjJcdTYzMDlcdTdBN0FcdTdGM0FcdTUzRTNcdTU5MDRcdTc0MDZcdUZGMUEke2ZpbGV9YClcblxuICAvKiogXHU1MTg1XHU1QjU4XHU5MUNDXHU3Njg0XHU3RjNBXHU1M0UzXHU1MjE3XHU4ODY4XHVGRjA4XHU2MzA5XHU4RkZEXHU1MkEwXHU5ODdBXHU1RThGXHVGRjA5XHUzMDAyICovXG4gIGNvbnN0IGl0ZW1zOiBHYXBbXSA9IFtdXG4gIGlmIChBcnJheS5pc0FycmF5KHJhdz8uZ2FwcykpIHtcbiAgICBmb3IgKGNvbnN0IHZhbHVlIG9mIHJhdy5nYXBzKSB7XG4gICAgICBjb25zdCBnYXAgPSBub3JtYWxpemVHYXAodmFsdWUpXG4gICAgICBpZiAoZ2FwKSBpdGVtcy5wdXNoKGdhcClcbiAgICB9XG4gIH1cblxuICAvKipcbiAgICogXHU2MjhBXHU1MTg1XHU1QjU4XHU2NTc0XHU0RjUzXHU1MTk5XHU2MjEwIGdhcHMuanNvblx1RkYwOFx1NTM5Rlx1NUI1MFx1NTE5OVx1RkYwOVx1MzAwMlxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcbiAgICovXG4gIGZ1bmN0aW9uIHBlcnNpc3QoKTogdm9pZCB7XG4gICAgd3JpdGVKc29uKGZpbGUsIHsgZ2FwczogaXRlbXMgfSlcbiAgfVxuXG4gIHJldHVybiB7XG4gICAgcmVjb3JkKGdhcDogR2FwKTogdm9pZCB7XG4gICAgICBjb25zdCBub3JtYWxpemVkID0gbm9ybWFsaXplR2FwKGdhcClcbiAgICAgIGlmIChub3JtYWxpemVkID09PSBudWxsKSByZXR1cm5cbiAgICAgIGl0ZW1zLnB1c2gobm9ybWFsaXplZClcbiAgICAgIHBlcnNpc3QoKVxuICAgIH0sXG5cbiAgICBjbGVhcihjaGF0SWQ6IHN0cmluZyk6IG51bWJlciB7XG4gICAgICBsZXQgcmVtb3ZlZCA9IDBcbiAgICAgIGZvciAobGV0IGkgPSBpdGVtcy5sZW5ndGggLSAxOyBpID49IDA7IGkgLT0gMSkge1xuICAgICAgICBpZiAoaXRlbXNbaV0/LmNoYXRJZCAhPT0gY2hhdElkKSBjb250aW51ZVxuICAgICAgICBpdGVtcy5zcGxpY2UoaSwgMSlcbiAgICAgICAgcmVtb3ZlZCArPSAxXG4gICAgICB9XG4gICAgICBpZiAocmVtb3ZlZCA+IDApIHBlcnNpc3QoKVxuICAgICAgcmV0dXJuIHJlbW92ZWRcbiAgICB9LFxuXG4gICAgbGlzdChjaGF0SWQ/OiBzdHJpbmcpOiBHYXBbXSB7XG4gICAgICBjb25zdCBvdXQgPSBjaGF0SWQgPT09IHVuZGVmaW5lZCA/IFsuLi5pdGVtc10gOiBpdGVtcy5maWx0ZXIoKGdhcCkgPT4gZ2FwLmNoYXRJZCA9PT0gY2hhdElkKVxuICAgICAgcmV0dXJuIG91dC5zb3J0KChhLCBiKSA9PiBhLmF0IC0gYi5hdClcbiAgICB9LFxuICB9XG59XG4iLCAiLy8gTHVtYSBcdTAwQjcgZmVlZCBcdTVCNThcdTUwQThcdUZGMUFcdTYzODhcdTY3NDNcdTRGMUFcdThCRERcdTc2ODRcdTUxNjhcdTkxQ0ZcdTRFOEJcdTRFRjZcdUZGMENcdTYzMDlcdTU5MjlcdTUyMDZcdTcyNDcgYXBwZW5kLW9ubHlcdUZGMDhcdTY3MkNcdTVDNDJcdTRFMERcdTRGOURcdThENTYgRFNIIC8gT25lQm90XHVGRjA5XG4vL1xuLy8gXHU4QkJFXHU4QkExXHU4OUMxXHUzMDBBUVEgXHU2RDg4XHU2MDZGXHU2M0E1XHU2NTM2XHU0RTBFXHU1QjU4XHU1MEE4XHU2NzNBXHU1MjM2XHUzMDBCXHUwMEE3XHU0RTA5XHVGRjFBXG4vLyAgIC0gXHU0RTAwXHU4ODRDXHU0RTAwXHU2NzYxIEpTT05cdUZGMENcdTg0M0RcdTU3MjggPGRhdGFEaXI+L2ZlZWQvWVlZWS1NTS1ERC5qc29ubFx1RkYwQ1x1NjMwOVx1NTE5OVx1NTE2NVx1NjVGNlx1NTIzQlx1NTIwNlx1NzI0N1x1RkYxQlxuLy8gICAtIFx1ODQzRFx1NzZEOFx1OTg3QVx1NUU4Rlx1NjYyRlx1NTIzMFx1OEZCRVx1OTg3QVx1NUU4Rlx1RkYwQ1x1OEJGQlx1NTNENlx1N0FFRlx1NEUwMFx1NUY4Qlx1NjMwOSBhdCBcdTYzOTJcdTVFOEZcdUZGMDhcdTU2REVcdTg4NjVcdTRGMUFcdTYzRDJcdTUxNjVcdTY2RjRcdTY1RTlcdTc2ODRcdTZEODhcdTYwNkZcdUZGMDlcdUZGMUJcbi8vICAgLSBcdTVFNDJcdTdCNDkga2V5ID0gY2hhdElkICsgJyMnICsgKG1pZCB8fCBzZXEgfHwgc2hhMShhdHx1aWR8dGV4dCkpXHVGRjBDXHU1NkRFXHU4ODY1XHU0RTBFXHU1QjlFXHU2NUY2XHU2RDQxXHU1RkM1XHU3MTM2XHU5MUNEXHU1M0UwXHVGRjFCXG4vLyAgIC0gXHU1MTg1XHU1QjU4XHU3RjEzXHU1MUIyXHU2Mjc5XHU5MUNGXHU1MTk5XHVGRjA4MjAwbXMgXHU2MjE2IDUwIFx1Njc2MVx1RkYwOVx1RkYwQ2ZsdXNoIFx1OEQyM1x1NEVGQlx1NEVBNFx1N0VEOVx1NUJCRlx1NEUzQlx1NzUxRlx1NTQ3RFx1NTQ2OFx1NjcxRlx1RkYwQ1x1NEUwRFx1NjMwMiBwcm9jZXNzLm9uKCdleGl0JylcdUZGMUJcbi8vICAgLSBcdTU0MkZcdTUyQThcdTY1RjZcdTdFRDlcdTMwMENcdTZDQTFcdTY3MDlcdTYzNjJcdTg4NENcdTdFRDNcdTVDM0VcdTMwMERcdTc2ODRcdTUyMDZcdTcyNDdcdTg4NjVcdTRFMDBcdTRFMkEgJ1xcbidcdUZGMENcdTkwN0ZcdTUxNERcdTVEMjlcdTZFODNcdTc1NTlcdTRFMEJcdTc2ODRcdTUzNEFcdTg4NENcdTU0MUVcdTYzODlcdTkxQ0RcdTU0MkZcdTU0MEVcdTc2ODRcdTdCMkNcdTRFMDBcdTY3NjFcdThCQjBcdTVGNTVcdUZGMUJcbi8vICAgLSBcdTUzNTVcdThGREJcdTdBMEJcdTUxOTlcdTUwNDdcdThCQkVcdUZGMUFcdTU5MUFcdTVCOUVcdTRGOEJcdTRGMUFcdTY0OUVcdTVFNDJcdTdCNDlcdTdEMjJcdTVGMTVcdUZGMENcdTY3MkNcdTVDNDJcdTRFMERcdTUwNUFcdTUyMDZcdTVFMDNcdTVGMEZcdTMwMDJcblxuaW1wb3J0IHsgY3JlYXRlSGFzaCB9IGZyb20gJ25vZGU6Y3J5cHRvJ1xuaW1wb3J0IHtcbiAgY2xvc2VTeW5jLFxuICBta2RpclN5bmMsXG4gIG9wZW5TeW5jLFxuICByZWFkRmlsZVN5bmMsXG4gIHJlYWRkaXJTeW5jLFxuICByZWFkU3luYyxcbiAgcmVuYW1lU3luYyxcbiAgc3RhdFN5bmMsXG4gIHVubGlua1N5bmMsXG4gIHdyaXRlRmlsZVN5bmMsXG4gIHdyaXRlU3luYyxcbn0gZnJvbSAnbm9kZTpmcydcbmltcG9ydCB7IGFwcGVuZEZpbGUgfSBmcm9tICdub2RlOmZzL3Byb21pc2VzJ1xuaW1wb3J0IHsgam9pbiB9IGZyb20gJ25vZGU6cGF0aCdcblxuaW1wb3J0IHR5cGUgeyBMb2dTaW5rIH0gZnJvbSAnLi4vY29yZS9sb2dnZXIuanMnXG5pbXBvcnQgdHlwZSB7IEZlZWRSZWNvcmQgfSBmcm9tICcuL3R5cGVzLmpzJ1xuXG4vKiogXHU2NUU1XHU1MjA2XHU3MjQ3XHU2NTg3XHU0RUY2XHU1NDBEXHVGRjFBZmVlZC9ZWVlZLU1NLURELmpzb25sXHUzMDAyICovXG5jb25zdCBTSEFSRF9QQVRURVJOID0gL15cXGR7NH0tXFxkezJ9LVxcZHsyfVxcLmpzb25sJC9cblxuLyoqIFx1NTQyRlx1NTJBOFx1NjVGNlx1OTFDRFx1NUVGQVx1NUU0Mlx1N0I0OVx1N0QyMlx1NUYxNVx1NTZERVx1NjUzRVx1NzY4NFx1NjcwMFx1OEZEMVx1NTkyOVx1NjU3MFx1MzAwMiAqL1xuY29uc3QgSU5ERVhfREFZUyA9IDJcblxuLyoqIFx1OEJGQlx1NTNENlx1NjVGNlx1N0I1Qlx1OTAwOVx1NzUyOFx1NzY4NFx1NEUwMFx1N0VDNFx1Njc2MVx1NEVGNlx1RkYwOFx1NTE2OFx1OTBFOFx1NTNFRlx1OTAwOVx1RkYwQ1x1OTBGRFx1N0VEOVx1NUMzMVx1NjYyRlx1NEVBNFx1OTZDNlx1RkYwOVx1MzAwMiAqL1xuZXhwb3J0IGludGVyZmFjZSBSZWFkT3B0aW9ucyB7XG4gIC8qKiBcdThENzdcdTU5Q0JcdTRFOEJcdTRFRjZcdTY1RjZcdTk1RjRcdUZGMDhcdTU0MkJcdUZGMDlcdTMwMDIgKi9cbiAgZnJvbUF0PzogbnVtYmVyXG4gIC8qKiBcdTdFRDNcdTY3NUZcdTRFOEJcdTRFRjZcdTY1RjZcdTk1RjRcdUZGMDhcdTU0MkJcdUZGMDlcdTMwMDIgKi9cbiAgdG9BdD86IG51bWJlclxuICAvKiogXHU1M0VBXHU1M0Q2XHU2MzA5IGF0IFx1NTM0N1x1NUU4Rlx1NTQwRVx1NzY4NFx1NjcwMFx1NTQwRSBsaW1pdCBcdTY3NjFcdUZGMDhcdTUzNzNcdTMwMENcdTY3MDBcdThGRDEgTiBcdTY3NjFcdTMwMERcdUZGMDlcdTMwMDIgKi9cbiAgbGltaXQ/OiBudW1iZXJcbn1cblxuLyoqIGZlZWQgXHU1MUZBXHU1M0UzXHVGRjFBXHU1MTk5XHU1MTY1XHUzMDAxXHU4QkZCXHU1M0Q2XHUzMDAxXHU2NEE0XHU1NkRFXHU1ODkzXHU3ODkxXHUzMDAxXHU1MjM3XHU3NkQ4XHUzMDAyICovXG5leHBvcnQgaW50ZXJmYWNlIEZlZWQge1xuICAvKiogXHU1QjlFXHU2NUY2XHU4REVGXHU1Rjg0XHVGRjFBXHU1M0JCXHU5MUNEXHU1NDBFXHU4RkRCXHU3RjEzXHU1MUIyXHVGRjBDXHU4RkQ0XHU1NkRFXHU2NUIwXHU1ODlFXHU2NzYxXHU2NTcwXHVGRjA4XHU1RTQyXHU3QjQ5XHU1NDdEXHU0RTJEXHU0RTBEXHU4QkExXHVGRjA5XHUzMDAyICovXG4gIGFwcGVuZChyZWNzOiBGZWVkUmVjb3JkW10pOiBudW1iZXJcbiAgLyoqIFx1NTZERVx1ODg2NVx1OERFRlx1NUY4NFx1RkYxQVx1NTQwQ1x1NEUwQVx1RkYwQ1x1OEJFRFx1NEU0OVx1NEUwQVx1NUYzQVx1OEMwM1x1MzAwQ1x1NURGMlx1N0VDRlx1NjcwOVx1NUMzMVx1OERGM1x1OEZDN1x1MzAwRFx1MzAwMiAqL1xuICBhcHBlbmRJZkFic2VudChyZWNzOiBGZWVkUmVjb3JkW10pOiBudW1iZXJcbiAgLyoqIFx1NjMwOVx1NEYxQVx1OEJERFx1OEJGQlx1NTNENlx1RkYxQVx1NTNFQVx1NjMwOSBjaGF0SWQgXHU4RkM3XHU2RUU0XHVGRjBDXHU4RjkzXHU1MUZBXHU0RTAwXHU1RjhCXHU2MzA5IGF0IFx1NTM0N1x1NUU4Rlx1MzAwMiAqL1xuICByZWFkKGNoYXRJZDogc3RyaW5nLCBvcHRzPzogUmVhZE9wdGlvbnMpOiBGZWVkUmVjb3JkW11cbiAgLyoqIFx1NjRBNFx1NTZERVx1NTg5M1x1Nzg5MVx1RkYxQVx1NjI4QVx1OEJFNVx1NEYxQVx1OEJERFx1OEJFNSBtaWQgXHU3Njg0XHU4ODRDXHU2NTM5XHU2MjEwIHJlY2FsbGVkOnRydWVcdUZGMENcdTUzOUZcdTY1ODdcdTRGRERcdTc1NTlcdUZGMUJcdTYyN0VcdTRFMERcdTUyMzBcdThGRDRcdTU2REUgZmFsc2VcdTMwMDIgKi9cbiAgbWFya1JlY2FsbGVkKGNoYXRJZDogc3RyaW5nLCBtaWQ6IHN0cmluZyk6IGJvb2xlYW5cbiAgLyoqIFx1NjMwOVx1NEYxQVx1OEJERFx1NkUwNVx1OTY2NFx1RkYxQVx1OTFDRFx1NTE5OVx1NjVFNVx1NTIwNlx1NzI0N1x1NTI1NFx1OTY2NFx1OEJFNVx1NEYxQVx1OEJERFx1NzY4NFx1ODg0Q1x1RkYwOFx1NTE0OFx1NTE5OVx1NEUzNFx1NjVGNlx1NjU4N1x1NEVGNlx1NTE4RFx1NjUzOVx1NTQwRFx1RkYwOVx1RkYwQ1x1OEZENFx1NTZERVx1NTIyMFx1OTY2NFx1Njc2MVx1NjU3MFx1MzAwMiAqL1xuICByZW1vdmVDaGF0KGNoYXRJZDogc3RyaW5nKTogUHJvbWlzZTxudW1iZXI+XG4gIC8qKiBcdTYyOEFcdTdGMTNcdTUxQjJcdTUxNjhcdTkwRThcdTg0M0RcdTc2RDhcdUZGMDhcdTVFNzZcdTUzRDFcdThDMDNcdTc1MjhcdTgxRUFcdTUyQThcdTYzOTJcdTk2MUZcdUZGMENcdTdCNDlcdTc2ODRcdTY2MkZcdTk2MUZcdTUyMTdcdTVDM0VcdUZGMDlcdTMwMDIgKi9cbiAgZmx1c2goKTogUHJvbWlzZTx2b2lkPlxuICAvKiogXHU4RkQwXHU4ODRDXHU2NUY2XHU0RjUzXHU2OEMwXHU2NTcwXHU1QjU3XHVGRjFBXHU4QkZCXHU1M0Q2XHU5MDQ3XHU1MjMwXHU3Njg0XHU1NzRGXHU4ODRDXHU2NTcwXHUzMDAxXHU2NzJBXHU4NDNEXHU3NkQ4XHU2NzYxXHU2NTcwXHUzMDAxXHU2NUU1XHU1MjA2XHU3MjQ3XHU0RTJBXHU2NTcwXHUzMDAyICovXG4gIHN0YXRzKCk6IHsgYmFkTGluZXM6IG51bWJlcjsgYnVmZmVyZWQ6IG51bWJlcjsgZmlsZXM6IG51bWJlciB9XG4gIC8qKiBcdTUwNUNcdTVCOUFcdTY1RjZcdTU2NjhcdTVFNzZcdTVGM0FcdTUyMzYgZmx1c2hcdUZGMENcdTRFNEJcdTU0MEVcdTRFMERcdTUxOERcdTUxOTlcdTc2RDhcdTMwMDIgKi9cbiAgY2xvc2UoKTogUHJvbWlzZTx2b2lkPlxufVxuXG4vKiogXHU2MjUzXHU1RjAwIGZlZWQgXHU5NzAwXHU4OTgxXHU3Njg0XHU0RjlEXHU4RDU2XHUzMDAyICovXG5leHBvcnQgaW50ZXJmYWNlIE9wZW5GZWVkT3B0aW9ucyB7XG4gIC8qKiBcdTYzRDJcdTRFRjZcdTY1NzBcdTYzNkVcdTY4MzlcdTc2RUVcdTVGNTVcdUZGMUJcdTY1RTVcdTUyMDZcdTcyNDdcdTVCOUVcdTk2NDVcdTg0M0RcdTU3MjggPGRhdGFEaXI+L2ZlZWQvIFx1NEUwQlx1MzAwMiAqL1xuICBkYXRhRGlyOiBzdHJpbmdcbiAgLyoqIFx1NTNENlx1NUY1M1x1NTI0RFx1NjVGNlx1NTIzQlx1RkYwQ1x1OUVEOFx1OEJBNCBEYXRlLm5vd1x1RkYxQlx1NkQ0Qlx1OEJENVx1NkNFOFx1NTE2NVx1NTA0N1x1NjVGNlx1OTQ5Rlx1RkYwOFx1NTIwNlx1NzI0N1x1NjVFNVx1NjcxRlx1MzAwMVx1NEZERFx1NzU1OVx1NjcxRlx1OTBGRFx1OTc2MFx1NUI4M1x1RkYwOVx1MzAwMiAqL1xuICBub3c/OiAoKSA9PiBudW1iZXJcbiAgLyoqIFx1NUI5QVx1NjVGNlx1NTIzN1x1NzZEOFx1OTVGNFx1OTY5NFx1RkYwOG1zXHVGRjA5XHVGRjBDXHU5RUQ4XHU4QkE0IDIwMFx1MzAwMiAqL1xuICBmbHVzaEludGVydmFsTXM/OiBudW1iZXJcbiAgLyoqIFx1N0YxM1x1NTFCMlx1NTIzMFx1NTkxQVx1NUMxMVx1Njc2MVx1N0FDQlx1NTM3M1x1NTIzN1x1NzZEOFx1RkYwQ1x1OUVEOFx1OEJBNCA1MFx1MzAwMiAqL1xuICBmbHVzaFRocmVzaG9sZD86IG51bWJlclxuICAvKiogXHU2NUU1XHU1MjA2XHU3MjQ3XHU0RkREXHU3NTU5XHU1OTI5XHU2NTcwXHVGRjBDXHU5RUQ4XHU4QkE0IDMwXHVGRjFCXHU4RDg1XHU2NzFGXHU1NzI4XHU1NDJGXHU1MkE4XHU1NDhDXHU4REU4XHU1OTI5XHU2NUY2XHU1MjIwXHU5NjY0XHUzMDAyICovXG4gIHJldGVudGlvbkRheXM/OiBudW1iZXJcbiAgLyoqIFx1NjVFNVx1NUZEN1x1NTFGQVx1NTNFM1x1RkYxQVx1NTIzN1x1NzZEOFx1NTkzMVx1OEQyNVx1MzAwMVx1NkUwNVx1NzQwNlx1NTkzMVx1OEQyNVx1NjVGNlx1NTQ0QVx1OEI2Nlx1MzAwMiAqL1xuICBsb2c/OiBMb2dTaW5rXG59XG5cbi8qKiBcdTdGMTNcdTUxQjJcdTkxQ0NcdTc2ODRcdTRFMDBcdTY3NjFcdUZGMUFcdTVFMjZcdTRFMEFcdTUxOTlcdTUxNjVcdTVGNTNcdTU5MjlcdUZGMENcdTRGRERcdThCQzFcdThERThcdTU5MjkgZmx1c2ggXHU0RUNEXHU4MEZEXHU1MjA2XHU1MjMwXHU2QjYzXHU3ODZFXHU1MjA2XHU3MjQ3XHUzMDAyICovXG5pbnRlcmZhY2UgUGVuZGluZyB7XG4gIHJlYzogRmVlZFJlY29yZFxuICBkYXk6IHN0cmluZ1xufVxuXG4vKipcbiAqIFx1NUU0Mlx1N0I0OVx1OTUyRVx1RkYxQWNoYXRJZCArICcjJyArIChtaWQgfHwgc2VxIHx8IHNoYTEoYXR8dWlkfHRleHQpKVx1MzAwMlxuICogXHU0RTA5XHU3RUE3XHU1NkRFXHU5MDAwXHU0RkREXHU4QkMxXHUzMDBDbWlkIFx1N0YzQVx1NTkzMVx1OTAwMCBzZXFcdUZGMENcdTRFMjRcdTgwMDVcdTkwRkRcdTdGM0FcdTU5MzFcdTkwMDBcdTUxODVcdTVCQjlcdTU0QzhcdTVFMENcdTMwMERcdTMwMDJcbiAqIEBwYXJhbSByZWMgZmVlZCBcdThCQjBcdTVGNTVcdTMwMDJcbiAqIEByZXR1cm5zIFx1NUU0Mlx1N0I0OVx1OTUyRVx1MzAwMlxuICovXG5leHBvcnQgZnVuY3Rpb24gaWRlbXBvdGVuY3lLZXkocmVjOiBGZWVkUmVjb3JkKTogc3RyaW5nIHtcbiAgY29uc3QgaWQgPVxuICAgIHJlYy5taWQgfHxcbiAgICAocmVjLnNlcSAhPT0gbnVsbCA/IFN0cmluZyhyZWMuc2VxKSA6IGNyZWF0ZUhhc2goJ3NoYTEnKS51cGRhdGUoYCR7cmVjLmF0fXwke3JlYy51aWR9fCR7cmVjLnRleHR9YCkuZGlnZXN0KCdoZXgnKSlcbiAgcmV0dXJuIGAke3JlYy5jaGF0SWR9IyR7aWR9YFxufVxuXG4vKipcbiAqIFx1NjI4QVx1NkJFQlx1NzlEMlx1NjVGNlx1OTVGNFx1NjIzM1x1NjgzQ1x1NUYwRlx1NTMxNlx1NjIxMFx1NjcyQ1x1NTczMFx1NjVFNVx1NjcxRlx1RkYwOHl5eXktTU0tZGRcdUZGMDlcdUZGMENcdTUyMDZcdTcyNDdcdTY1ODdcdTRFRjZcdTU0MERcdTc1MjhcdTMwMDJcbiAqIEBwYXJhbSB0cyBcdTZCRUJcdTc5RDJcdTY1RjZcdTk1RjRcdTYyMzNcdTMwMDJcbiAqIEByZXR1cm5zIFx1NjcyQ1x1NTczMFx1NjVFNVx1NjcxRlx1NUI1N1x1N0IyNlx1NEUzMlx1MzAwMlxuICovXG5mdW5jdGlvbiBkYXlLZXkodHM6IG51bWJlcik6IHN0cmluZyB7XG4gIGNvbnN0IGQgPSBuZXcgRGF0ZSh0cylcbiAgY29uc3QgcGFkID0gKG46IG51bWJlcik6IHN0cmluZyA9PiBTdHJpbmcobikucGFkU3RhcnQoMiwgJzAnKVxuICByZXR1cm4gYCR7ZC5nZXRGdWxsWWVhcigpfS0ke3BhZChkLmdldE1vbnRoKCkgKyAxKX0tJHtwYWQoZC5nZXREYXRlKCkpfWBcbn1cblxuLyoqXG4gKiBcdTg5RTNcdTY3OTBcdTRFMDBcdTg4NEMgSlNPTkxcdUZGMUJcdTdBN0FcdTg4NENcdThGRDRcdTU2REUgbnVsbCBcdTRFMTRcdTRFMERcdTdCOTdcdTU3NEZcdTg4NENcdUZGMENcdTdFRDNcdTY3ODRcdTRFMERcdTVCRjlcdThGRDRcdTU2REUgbnVsbCBcdTRFMTRcdTdCOTdcdTU3NEZcdTg4NENcdTMwMDJcbiAqIEBwYXJhbSBsaW5lIFx1NEUwMFx1ODg0Q1x1NTM5Rlx1NjU4N1x1MzAwMlxuICogQHJldHVybnMgXHU4QkIwXHU1RjU1XHU2MjE2IG51bGxcdTMwMDJcbiAqL1xuZnVuY3Rpb24gcGFyc2VMaW5lKGxpbmU6IHN0cmluZyk6IEZlZWRSZWNvcmQgfCBudWxsIHtcbiAgaWYgKGxpbmUudHJpbSgpID09PSAnJykgcmV0dXJuIG51bGxcbiAgdHJ5IHtcbiAgICBjb25zdCB2YWx1ZSA9IEpTT04ucGFyc2UobGluZSkgYXMgRmVlZFJlY29yZFxuICAgIGlmICh2YWx1ZSAmJiB0eXBlb2YgdmFsdWUuY2hhdElkID09PSAnc3RyaW5nJyAmJiB0eXBlb2YgdmFsdWUuYXQgPT09ICdudW1iZXInKSByZXR1cm4gdmFsdWVcbiAgfSBjYXRjaCB7XG4gICAgLy8gXHU1MzRBXHU4ODRDXHU1MTk5XHU1MTY1XHU2NjJGXHU1RDI5XHU2RTgzXHU1NDBFXHU3Njg0XHU2QjYzXHU1RTM4XHU3M0IwXHU4QzYxXHVGRjBDXHU0RUE0XHU3RUQ5XHU4QzAzXHU3NTI4XHU2NUI5XHU4QkExXHU2NTcwXG4gIH1cbiAgcmV0dXJuIG51bGxcbn1cblxuLyoqXG4gKiBcdTYyNTNcdTVGMDAgZmVlZFx1RkYxQVx1Nzg2RVx1NEZERFx1NzZFRVx1NUY1NVx1NUI1OFx1NTcyOFx1MzAwMVx1NkUwNVx1NzQwNlx1OEQ4NVx1NjcxRlx1NTIwNlx1NzI0N1x1MzAwMVx1OTFDRFx1NjUzRVx1NjcwMFx1OEZEMVx1NEUyNFx1NTkyOVx1OTFDRFx1NUVGQVx1NUU0Mlx1N0I0OVx1N0QyMlx1NUYxNVx1MzAwMlxuICogQHBhcmFtIG9wdGlvbnMgXHU4OUMxIE9wZW5GZWVkT3B0aW9uc1x1MzAwMlxuICogQHJldHVybnMgZmVlZCBcdTUxRkFcdTUzRTNcdTMwMDJcbiAqL1xuZXhwb3J0IGZ1bmN0aW9uIG9wZW5GZWVkKG9wdGlvbnM6IE9wZW5GZWVkT3B0aW9ucyk6IEZlZWQge1xuICBjb25zdCBub3cgPSBvcHRpb25zLm5vdyA/PyBEYXRlLm5vd1xuICBjb25zdCBmbHVzaEludGVydmFsTXMgPSBvcHRpb25zLmZsdXNoSW50ZXJ2YWxNcyA/PyAyMDBcbiAgY29uc3QgZmx1c2hUaHJlc2hvbGQgPSBvcHRpb25zLmZsdXNoVGhyZXNob2xkID8/IDUwXG4gIGNvbnN0IHJldGVudGlvbkRheXMgPSBNYXRoLm1heCgxLCBvcHRpb25zLnJldGVudGlvbkRheXMgPz8gMzApXG4gIGNvbnN0IGxvZyA9IG9wdGlvbnMubG9nXG4gIGNvbnN0IGZlZWREaXIgPSBqb2luKG9wdGlvbnMuZGF0YURpciwgJ2ZlZWQnKVxuICBta2RpclN5bmMoZmVlZERpciwgeyByZWN1cnNpdmU6IHRydWUgfSlcblxuICAvKiogXHU1RTQyXHU3QjQ5XHU3RDIyXHU1RjE1XHVGRjFBXHU1M0VBXHU0RkREXHU3NTU5XHU2NzAwXHU4RkQxXHU0RTI0XHU1OTI5XHU3Njg0IGtleVx1RkYwQ1x1NTQyRlx1NTJBOFx1NjVGNlx1OTFDRFx1NjUzRVx1OTFDRFx1NUVGQVx1MzAwMiAqL1xuICBjb25zdCBpbmRleCA9IG5ldyBTZXQ8c3RyaW5nPigpXG4gIC8qKiBcdTVGODVcdTUxOTlcdTdGMTNcdTUxQjJcdTMwMDIgKi9cbiAgY29uc3QgYnVmZmVyOiBQZW5kaW5nW10gPSBbXVxuICAvKiogXHU2QjYzXHU1NzI4XHU1MTk5XHU1MTY1XHU3OEMxXHU3NkQ4XHU3Njg0XHU0RTAwXHU2Mjc5XHVGRjA4XHU4QkZCXHU1M0Q2XHU2NUY2XHU4OTgxXHU1NDA4XHU1RTc2XHVGRjBDXHU5MDdGXHU1MTREXHU1MjFBIGZsdXNoIFx1NUMzMVx1MzAwQ1x1NkQ4OFx1NTkzMVx1MzAwRFx1RkYwOVx1MzAwMiAqL1xuICBjb25zdCBpbmZsaWdodDogRmVlZFJlY29yZFtdID0gW11cbiAgLyoqIFx1OEJGQlx1NTNENlx1NjVGNlx1OTA0N1x1NTIzMFx1NzY4NFx1NTc0Rlx1ODg0Q1x1RkYwOGZpbGUjbGluZSBcdTUzQkJcdTkxQ0RcdUZGMENcdTkxQ0RcdTU5MEQgcmVhZCBcdTRFMERcdTkxQ0RcdTU5MERcdThCQTFcdTY1NzBcdUZGMDlcdTMwMDIgKi9cbiAgY29uc3QgYmFkS2V5cyA9IG5ldyBTZXQ8c3RyaW5nPigpXG4gIC8qKiBcdTUxOTlcdTUxNjVcdTkwMTRcdTRFMkRcdTg4QUJcdTY0QTRcdTU2REVcdTc2ODRcdThCQjBcdTVGNTVcdUZGMENcdTdCNDlcdThGRDlcdTYyNzlcdTUxOTlcdTVCOENcdTUxOERcdTg4NjVcdTU4OTNcdTc4OTFcdTMwMDIgKi9cbiAgY29uc3QgcGVuZGluZ1JlY2FsbCA9IG5ldyBNYXA8c3RyaW5nLCB7IGNoYXRJZDogc3RyaW5nOyBtaWQ6IHN0cmluZyB9PigpXG4gIC8qKiBcdTUxOTlcdTc2RDhcdTk2MUZcdTUyMTdcdUZGMUFcdTYyNDBcdTY3MDlcdTYyNzlcdTZCMjFcdTRFMzJcdTg4NENcdTYyNjdcdTg4NENcdUZGMENcdTRGRERcdThCQzFcdTg0M0RcdTc2RDhcdTk4N0FcdTVFOEZcdTMwMDIgKi9cbiAgbGV0IHdyaXRpbmc6IFByb21pc2U8dm9pZD4gPSBQcm9taXNlLnJlc29sdmUoKVxuICAvKiogXHU1QjlBXHU2NUY2XHU1MjM3XHU3NkQ4XHU1M0U1XHU2N0M0XHUzMDAyICovXG4gIGxldCB0aW1lcjogUmV0dXJuVHlwZTx0eXBlb2Ygc2V0VGltZW91dD4gfCBudWxsID0gbnVsbFxuICBsZXQgY2xvc2VkID0gZmFsc2VcblxuICAvKipcbiAgICogXHU1MjE3XHU1MUZBXHU1RjUzXHU1MjREXHU2MjQwXHU2NzA5XHU2NUU1XHU1MjA2XHU3MjQ3XHU2NTg3XHU0RUY2XHU1NDBEXHVGRjA4XHU1MzQ3XHU1RThGID0gXHU2NUY2XHU5NUY0XHU1MzQ3XHU1RThGXHVGRjA5XHUzMDAyXG4gICAqIEByZXR1cm5zIFx1NjU4N1x1NEVGNlx1NTQwRFx1NjU3MFx1N0VDNFx1MzAwMlxuICAgKi9cbiAgZnVuY3Rpb24gc2hhcmROYW1lcygpOiBzdHJpbmdbXSB7XG4gICAgdHJ5IHtcbiAgICAgIHJldHVybiByZWFkZGlyU3luYyhmZWVkRGlyKVxuICAgICAgICAuZmlsdGVyKChuYW1lKSA9PiBTSEFSRF9QQVRURVJOLnRlc3QobmFtZSkpXG4gICAgICAgIC5zb3J0KClcbiAgICB9IGNhdGNoIHtcbiAgICAgIHJldHVybiBbXVxuICAgIH1cbiAgfVxuXG4gIC8qKlxuICAgKiBcdThCRkJcdTRFMDBcdTRFMkFcdTY1RTVcdTUyMDZcdTcyNDdcdTc2ODRcdTUxNjhcdTkwRThcdTg4NENcdUZGMDhcdThCRkJcdTRFMERcdTUyMzBcdTVDMzFcdTVGNTNcdTdBN0FcdTY1ODdcdTRFRjZcdUZGMDlcdTMwMDJcbiAgICogQHBhcmFtIG5hbWUgXHU1MjA2XHU3MjQ3XHU2NTg3XHU0RUY2XHU1NDBEXHUzMDAyXG4gICAqIEByZXR1cm5zIFx1ODg0Q1x1NjU3MFx1N0VDNFx1MzAwMlxuICAgKi9cbiAgZnVuY3Rpb24gcmVhZFNoYXJkKG5hbWU6IHN0cmluZyk6IHN0cmluZ1tdIHtcbiAgICB0cnkge1xuICAgICAgcmV0dXJuIHJlYWRGaWxlU3luYyhqb2luKGZlZWREaXIsIG5hbWUpLCAndXRmOCcpLnNwbGl0KCdcXG4nKVxuICAgIH0gY2F0Y2gge1xuICAgICAgcmV0dXJuIFtdXG4gICAgfVxuICB9XG5cbiAgLyoqXG4gICAqIFx1NEZERFx1OEJDMVx1NTIwNlx1NzI0N1x1NEVFNVx1NjM2Mlx1ODg0Q1x1N0VEM1x1NUMzRVx1RkYxQVx1NUQyOVx1NkU4M1x1NTNFRlx1ODBGRFx1NzU1OVx1NEUwQlx1NkNBMVx1NjcwOVx1NjM2Mlx1ODg0Q1x1NzY4NFx1NTM0QVx1ODg0Q1x1RkYwQ1x1OTFDRFx1NTQyRlx1NTQwRVx1NjVCMFx1OEJCMFx1NUY1NVx1NEYxQVx1NzZGNFx1NjNBNVx1N0M5OFx1NTcyOFx1NUI4M1x1NTQwRVx1OTc2Mlx1RkYwQ1xuICAgKiBcdThGREVcdTVFMjZcdTYyOEFcdTkxQ0RcdTU0MkZcdTU0MEVcdTc2ODRcdTdCMkNcdTRFMDBcdTY3NjFcdTRFNUZcdTUzRDhcdTYyMTBcdTU3NEZcdTg4NENcdTgwMENcdTZDMzhcdTRFNDVcdTRFMjJcdTU5MzFcdTMwMDJcdThGRDlcdTkxQ0NcdTUzRUFcdTg4NjVcdTRFMDBcdTRFMkEgJ1xcbidcdUZGMENcdTRFMERcdTY1MzlcdTUyQThcdTRFRkJcdTRGNTVcdTVERjJcdTY3MDlcdTUxODVcdTVCQjlcdTMwMDJcbiAgICogQHBhcmFtIG5hbWUgXHU1MjA2XHU3MjQ3XHU2NTg3XHU0RUY2XHU1NDBEXHUzMDAyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxuICAgKi9cbiAgZnVuY3Rpb24gZW5zdXJlVHJhaWxpbmdOZXdsaW5lKG5hbWU6IHN0cmluZyk6IHZvaWQge1xuICAgIGNvbnN0IHBhdGggPSBqb2luKGZlZWREaXIsIG5hbWUpXG4gICAgbGV0IGZkOiBudW1iZXIgfCBudWxsID0gbnVsbFxuICAgIHRyeSB7XG4gICAgICBjb25zdCBzaXplID0gc3RhdFN5bmMocGF0aCkuc2l6ZVxuICAgICAgaWYgKHNpemUgPT09IDApIHJldHVyblxuICAgICAgZmQgPSBvcGVuU3luYyhwYXRoLCAncisnKVxuICAgICAgY29uc3QgbGFzdCA9IEJ1ZmZlci5hbGxvYygxKVxuICAgICAgcmVhZFN5bmMoZmQsIGxhc3QsIDAsIDEsIHNpemUgLSAxKVxuICAgICAgaWYgKGxhc3RbMF0gPT09IDB4MGEpIHJldHVyblxuICAgICAgd3JpdGVTeW5jKGZkLCAnXFxuJywgc2l6ZSlcbiAgICAgIGxvZz8ud2FybihgZmVlZCBcdTUyMDZcdTcyNDcgJHtuYW1lfSBcdTY3MkJcdTVDM0VcdTdGM0FcdTYzNjJcdTg4NENcdUZGMDhcdTc1OTFcdTRGM0NcdTVEMjlcdTZFODNcdTUzNEFcdTg4NENcdUZGMDlcdUZGMENcdTVERjJcdTg4NjVcdTYzNjJcdTg4NENcdTk2OTRcdTc5QkJcdUZGMENcdThCRkJcdTUzRDZcdTY1RjZcdTRGMUFcdThERjNcdThGQzdcdThCRTVcdTg4NENgKVxuICAgIH0gY2F0Y2ggKGVycikge1xuICAgICAgbG9nPy53YXJuKGBmZWVkIFx1NTIwNlx1NzI0N1x1ODg2NVx1NjM2Mlx1ODg0Q1x1NTkzMVx1OEQyNVx1RkYxQSR7bmFtZX0gJHtlcnIgaW5zdGFuY2VvZiBFcnJvciA/IGVyci5tZXNzYWdlIDogU3RyaW5nKGVycil9YClcbiAgICB9IGZpbmFsbHkge1xuICAgICAgaWYgKGZkICE9PSBudWxsKSBjbG9zZVN5bmMoZmQpXG4gICAgfVxuICB9XG5cbiAgLyoqXG4gICAqIFx1NTIyMFx1OTY2NFx1OEQ4NVx1OEZDN1x1NEZERFx1NzU1OVx1NjcxRlx1NzY4NFx1NjVFNVx1NTIwNlx1NzI0N1x1MzAwMlxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcbiAgICovXG4gIGZ1bmN0aW9uIGNsZWFudXAoKTogdm9pZCB7XG4gICAgY29uc3Qga2VlcCA9IG5ldyBTZXQ8c3RyaW5nPigpXG4gICAgZm9yIChsZXQgaSA9IDA7IGkgPCByZXRlbnRpb25EYXlzOyBpICs9IDEpIGtlZXAuYWRkKGRheUtleShub3coKSAtIGkgKiA4Nl80MDBfMDAwKSlcbiAgICBmb3IgKGNvbnN0IG5hbWUgb2Ygc2hhcmROYW1lcygpKSB7XG4gICAgICBpZiAoa2VlcC5oYXMobmFtZS5zbGljZSgwLCAxMCkpKSBjb250aW51ZVxuICAgICAgdHJ5IHtcbiAgICAgICAgdW5saW5rU3luYyhqb2luKGZlZWREaXIsIG5hbWUpKVxuICAgICAgfSBjYXRjaCB7XG4gICAgICAgIGxvZz8ud2FybihgZmVlZCBcdTUyMDZcdTcyNDdcdTUyMjBcdTk2NjRcdTU5MzFcdThEMjVcdUZGMENcdTRGRERcdTc1NTlcdUZGMUEke25hbWV9YClcbiAgICAgIH1cbiAgICB9XG4gIH1cblxuICAvKipcbiAgICogXHU5MUNEXHU2NTNFXHU2NzAwXHU4RkQxXHU0RTI0XHU1OTI5XHU3Njg0XHU1MjA2XHU3MjQ3XHVGRjBDXHU5MUNEXHU1RUZBXHU1RTQyXHU3QjQ5XHU3RDIyXHU1RjE1XHVGRjA4XHU1NzRGXHU4ODRDXHU4REYzXHU4RkM3XHVGRjBDXHU0RTBEXHU1NDRBXHU4QjY2XHU1MjM3XHU1QzRGXHVGRjA5XHUzMDAyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxuICAgKi9cbiAgZnVuY3Rpb24gcmVidWlsZEluZGV4KCk6IHZvaWQge1xuICAgIGNvbnN0IHJlY2VudCA9IG5ldyBTZXQ8c3RyaW5nPigpXG4gICAgZm9yIChsZXQgaSA9IDA7IGkgPCBJTkRFWF9EQVlTOyBpICs9IDEpIHJlY2VudC5hZGQoZGF5S2V5KG5vdygpIC0gaSAqIDg2XzQwMF8wMDApKVxuICAgIGZvciAoY29uc3QgbmFtZSBvZiBzaGFyZE5hbWVzKCkpIHtcbiAgICAgIGlmICghcmVjZW50LmhhcyhuYW1lLnNsaWNlKDAsIDEwKSkpIGNvbnRpbnVlXG4gICAgICBmb3IgKGNvbnN0IGxpbmUgb2YgcmVhZFNoYXJkKG5hbWUpKSB7XG4gICAgICAgIGNvbnN0IHJlYyA9IHBhcnNlTGluZShsaW5lKVxuICAgICAgICBpZiAocmVjKSBpbmRleC5hZGQoaWRlbXBvdGVuY3lLZXkocmVjKSlcbiAgICAgIH1cbiAgICB9XG4gIH1cblxuICAvKipcbiAgICogXHU1NzI4XHU2NUU1XHU1MjA2XHU3MjQ3XHU5MUNDXHU2MjdFXHU1MjMwXHU2N0QwXHU2NzYxXHU2RDg4XHU2MDZGXHU1RTc2XHU2MjhBIHJlY2FsbGVkIFx1NjUzOVx1NjIxMCB0cnVlXHVGRjA4XHU1MTQ4XHU1MTk5XHU0RTM0XHU2NUY2XHU2NTg3XHU0RUY2XHU1MThEXHU2NTM5XHU1NDBEXHVGRjA5XHUzMDAyXG4gICAqIEBwYXJhbSBjaGF0SWQgXHU0RjFBXHU4QkREIGlkXHUzMDAyXG4gICAqIEBwYXJhbSBtaWQgXHU2RDg4XHU2MDZGIGlkXHUzMDAyXG4gICAqIEByZXR1cm5zIFx1NjI3RVx1NTIzMFx1NUU3Nlx1NTkwNFx1NzQwNlx1OEZENFx1NTZERSB0cnVlXHUzMDAyXG4gICAqL1xuICBmdW5jdGlvbiBwYXRjaFNoYXJkKGNoYXRJZDogc3RyaW5nLCBtaWQ6IHN0cmluZyk6IGJvb2xlYW4ge1xuICAgIGZvciAoY29uc3QgbmFtZSBvZiBzaGFyZE5hbWVzKCkucmV2ZXJzZSgpKSB7XG4gICAgICBjb25zdCBwYXRoID0gam9pbihmZWVkRGlyLCBuYW1lKVxuICAgICAgbGV0IHRleHQ6IHN0cmluZ1xuICAgICAgdHJ5IHtcbiAgICAgICAgdGV4dCA9IHJlYWRGaWxlU3luYyhwYXRoLCAndXRmOCcpXG4gICAgICB9IGNhdGNoIHtcbiAgICAgICAgY29udGludWVcbiAgICAgIH1cbiAgICAgIGNvbnN0IGxpbmVzID0gdGV4dC5zcGxpdCgnXFxuJylcbiAgICAgIGxldCBoaXQgPSBmYWxzZVxuICAgICAgZm9yIChsZXQgaSA9IDA7IGkgPCBsaW5lcy5sZW5ndGg7IGkgKz0gMSkge1xuICAgICAgICBjb25zdCBsaW5lID0gbGluZXNbaV1cbiAgICAgICAgaWYgKGxpbmUgPT09IHVuZGVmaW5lZCB8fCAhbGluZS5pbmNsdWRlcyhtaWQpKSBjb250aW51ZVxuICAgICAgICBjb25zdCByZWMgPSBwYXJzZUxpbmUobGluZSlcbiAgICAgICAgaWYgKCFyZWMgfHwgcmVjLmNoYXRJZCAhPT0gY2hhdElkIHx8IHJlYy5taWQgIT09IG1pZCkgY29udGludWVcbiAgICAgICAgaWYgKHJlYy5yZWNhbGxlZCkgcmV0dXJuIHRydWVcbiAgICAgICAgbGluZXNbaV0gPSBKU09OLnN0cmluZ2lmeSh7IC4uLnJlYywgcmVjYWxsZWQ6IHRydWUgfSlcbiAgICAgICAgaGl0ID0gdHJ1ZVxuICAgICAgfVxuICAgICAgaWYgKCFoaXQpIGNvbnRpbnVlXG4gICAgICB0cnkge1xuICAgICAgICBjb25zdCB0bXAgPSBgJHtwYXRofS50bXAtJHtwcm9jZXNzLnBpZH1gXG4gICAgICAgIHdyaXRlRmlsZVN5bmModG1wLCBsaW5lcy5qb2luKCdcXG4nKSwgJ3V0ZjgnKVxuICAgICAgICByZW5hbWVTeW5jKHRtcCwgcGF0aClcbiAgICAgICAgcmV0dXJuIHRydWVcbiAgICAgIH0gY2F0Y2ggKGVycikge1xuICAgICAgICBsb2c/Lndhcm4oYGZlZWQgXHU2NEE0XHU1NkRFXHU1ODkzXHU3ODkxXHU1MTk5XHU1MTY1XHU1OTMxXHU4RDI1XHVGRjFBJHtuYW1lfSAke2VyciBpbnN0YW5jZW9mIEVycm9yID8gZXJyLm1lc3NhZ2UgOiBTdHJpbmcoZXJyKX1gKVxuICAgICAgICByZXR1cm4gZmFsc2VcbiAgICAgIH1cbiAgICB9XG4gICAgcmV0dXJuIGZhbHNlXG4gIH1cblxuICAvKipcbiAgICogXHU1MDVDXHU2Mzg5XHU1QjlBXHU2NUY2XHU1NjY4XHVGRjA4XHU1MjM3XHU3NkQ4XHU1MjREXHU1MTQ4XHU1MDVDXHVGRjBDXHU5MDdGXHU1MTREXHU5MUNEXHU1OTBEXHU4OUU2XHU1M0QxXHVGRjA5XHUzMDAyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxuICAgKi9cbiAgZnVuY3Rpb24gY2xlYXJUaW1lcigpOiB2b2lkIHtcbiAgICBpZiAodGltZXIgPT09IG51bGwpIHJldHVyblxuICAgIGNsZWFyVGltZW91dCh0aW1lcilcbiAgICB0aW1lciA9IG51bGxcbiAgfVxuXG4gIC8qKlxuICAgKiBcdTVCODlcdTYzOTJcdTRFMDBcdTZCMjFcdTVCOUFcdTY1RjZcdTUyMzdcdTc2RDhcdUZGMDhcdTVERjJcdTY3MDlcdTVCOUFcdTY1RjZcdTU2NjhcdTVDMzFcdTRFMERcdTkxQ0RcdTU5MERcdTVCODlcdTYzOTJcdUZGMDlcdTMwMDJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXG4gICAqL1xuICBmdW5jdGlvbiBzY2hlZHVsZUZsdXNoKCk6IHZvaWQge1xuICAgIGlmICh0aW1lciAhPT0gbnVsbCkgcmV0dXJuXG4gICAgdGltZXIgPSBzZXRUaW1lb3V0KCgpID0+IHtcbiAgICAgIHRpbWVyID0gbnVsbFxuICAgICAgdm9pZCBmbHVzaCgpXG4gICAgfSwgZmx1c2hJbnRlcnZhbE1zKVxuICAgIHRpbWVyLnVucmVmPy4oKVxuICB9XG5cbiAgLyoqXG4gICAqIFx1NUYwMFx1NEUwMFx1NEUyQVx1NTE5OVx1NjI3OVx1NkIyMVx1RkYxQVx1NTQwQ1x1NkI2NVx1NjI4QVx1N0YxM1x1NTFCMlx1NjMyQVx1NTIzMCBpbmZsaWdodFx1RkYwQ1x1NTE4RFx1NjM5Mlx1OEZEQlx1NEUzMlx1ODg0Q1x1NTE5OVx1NzY4NFx1OTYxRlx1NTIxN1x1MzAwMlxuICAgKiBcdTU0MENcdTZCNjVcdTYzMkFcdThENzBcdTc2ODRcdTU5N0RcdTU5MDRcdTY2MkYgc3RhdHMoKS5idWZmZXJlZCBcdTdBQ0JcdTUyM0JcdTVGNTJcdTk2RjZcdUZGMENcdTZENEJcdThCRDVcdTRFMEVcdTk3NjJcdTY3N0ZcdTkwRkRcdTRFMERcdTc1MjhcdTdCNDkgSU9cdTMwMDJcbiAgICogQHJldHVybnMgXHU2MzkyXHU5NjFGXHU1QzNFXHU3Njg0IHByb21pc2VcdTMwMDJcbiAgICovXG4gIGZ1bmN0aW9uIHN0YXJ0QmF0Y2goKTogUHJvbWlzZTx2b2lkPiB7XG4gICAgY2xlYXJUaW1lcigpXG4gICAgaWYgKGJ1ZmZlci5sZW5ndGggPT09IDApIHJldHVybiB3cml0aW5nXG4gICAgY29uc3QgYmF0Y2ggPSBidWZmZXIuc3BsaWNlKDAsIGJ1ZmZlci5sZW5ndGgpXG4gICAgZm9yIChjb25zdCBpdGVtIG9mIGJhdGNoKSBpbmZsaWdodC5wdXNoKGl0ZW0ucmVjKVxuXG4gICAgY29uc3QgYnlEYXkgPSBuZXcgTWFwPHN0cmluZywgc3RyaW5nW10+KClcbiAgICBmb3IgKGNvbnN0IHsgcmVjLCBkYXkgfSBvZiBiYXRjaCkge1xuICAgICAgY29uc3QgbGluZSA9IEpTT04uc3RyaW5naWZ5KHJlYylcbiAgICAgIGNvbnN0IGxpbmVzID0gYnlEYXkuZ2V0KGRheSlcbiAgICAgIGlmIChsaW5lcyA9PT0gdW5kZWZpbmVkKSBieURheS5zZXQoZGF5LCBbbGluZV0pXG4gICAgICBlbHNlIGxpbmVzLnB1c2gobGluZSlcbiAgICB9XG5cbiAgICAvKiogXHU0RTAwXHU2Mjc5XHU1MTk5XHU1QjhDXHVGRjA4XHU2MjEwXHU1MjlGXHU2MjE2XHU1OTMxXHU4RDI1XHVGRjA5XHU5MEZEXHU4OTgxXHU2MjhBXHU1QjgzXHU0RUNFIGluZmxpZ2h0IFx1NjQ1OFx1NjM4OVx1MzAwMiAqL1xuICAgIGNvbnN0IHNldHRsZSA9ICgpOiB2b2lkID0+IHtcbiAgICAgIGZvciAoY29uc3QgeyByZWMgfSBvZiBiYXRjaCkge1xuICAgICAgICBjb25zdCBhdCA9IGluZmxpZ2h0LmluZGV4T2YocmVjKVxuICAgICAgICBpZiAoYXQgPj0gMCkgaW5mbGlnaHQuc3BsaWNlKGF0LCAxKVxuICAgICAgfVxuICAgIH1cblxuICAgIC8qKiBcdTc3MUZcdTZCNjNcdTUxOTlcdTc2RDhcdUZGMUFcdTYzMDlcdTU5MjlcdThGRkRcdTUyQTBcdUZGMUJcdTU5MzFcdThEMjVcdTUyMTlcdTYyOEFcdThGRDlcdTRFMDBcdTYyNzlcdTY1M0VcdTU2REVcdTdGMTNcdTUxQjJcdTdCNDlcdTRFMEJcdTZCMjFcdTMwMDIgKi9cbiAgICBjb25zdCB3cml0ZSA9IGFzeW5jICgpOiBQcm9taXNlPHZvaWQ+ID0+IHtcbiAgICAgIHRyeSB7XG4gICAgICAgIGZvciAoY29uc3QgW2RheSwgbGluZXNdIG9mIGJ5RGF5KSB7XG4gICAgICAgICAgYXdhaXQgYXBwZW5kRmlsZShqb2luKGZlZWREaXIsIGAke2RheX0uanNvbmxgKSwgbGluZXMubWFwKChsaW5lKSA9PiBgJHtsaW5lfVxcbmApLmpvaW4oJycpLCAndXRmOCcpXG4gICAgICAgIH1cbiAgICAgICAgaWYgKHBlbmRpbmdSZWNhbGwuc2l6ZSA+IDApIHtcbiAgICAgICAgICBmb3IgKGNvbnN0IHsgY2hhdElkLCBtaWQgfSBvZiBwZW5kaW5nUmVjYWxsLnZhbHVlcygpKSBwYXRjaFNoYXJkKGNoYXRJZCwgbWlkKVxuICAgICAgICAgIHBlbmRpbmdSZWNhbGwuY2xlYXIoKVxuICAgICAgICB9XG4gICAgICB9IGNhdGNoIChlcnIpIHtcbiAgICAgICAgYnVmZmVyLnVuc2hpZnQoLi4uYmF0Y2gpXG4gICAgICAgIGxvZz8ud2FybihgZmVlZCBcdTUxOTlcdTc2RDhcdTU5MzFcdThEMjVcdUZGMEMke2JhdGNoLmxlbmd0aH0gXHU2NzYxXHU2NTNFXHU1NkRFXHU3RjEzXHU1MUIyXHVGRjFBJHtlcnIgaW5zdGFuY2VvZiBFcnJvciA/IGVyci5tZXNzYWdlIDogU3RyaW5nKGVycil9YClcbiAgICAgIH0gZmluYWxseSB7XG4gICAgICAgIHNldHRsZSgpXG4gICAgICB9XG4gICAgfVxuXG4gICAgd3JpdGluZyA9IHdyaXRpbmcudGhlbih3cml0ZSwgd3JpdGUpXG4gICAgcmV0dXJuIHdyaXRpbmdcbiAgfVxuXG4gIC8qKlxuICAgKiBcdTUyMzdcdTc2RDhcdUZGMUFcdTYyOEFcdTVGNTNcdTUyNERcdTdGMTNcdTUxQjJcdTUxNjhcdTkwRThcdTRFQTRcdTdFRDlcdTUxOTlcdTk2MUZcdTUyMTdcdUZGMENcdTVFNzZcdTdCNDlcdTk2MUZcdTUyMTdcdThERDFcdTVCOENcdTMwMDJcbiAgICogQHJldHVybnMgXHU5NjFGXHU1MjE3XHU1QzNFXHU3Njg0IHByb21pc2VcdTMwMDJcbiAgICovXG4gIGFzeW5jIGZ1bmN0aW9uIGZsdXNoKCk6IFByb21pc2U8dm9pZD4ge1xuICAgIGNvbnN0IHRhaWwgPSBzdGFydEJhdGNoKClcbiAgICBhd2FpdCB0YWlsXG4gIH1cblxuICAvKipcbiAgICogXHU1MTk5XHU1MTY1XHU0RTAwXHU2Mjc5XHU4QkIwXHU1RjU1XHVGRjFBXHU2MzA5XHU1RTQyXHU3QjQ5XHU5NTJFXHU1M0JCXHU5MUNEXHU1NDBFXHU4RkRCXHU3RjEzXHU1MUIyXHVGRjBDXHU4RkJFXHU1MjMwXHU5NjA4XHU1MDNDXHU3QUNCXHU1MzczXHU1RjAwXHU2Mjc5XHU2QjIxXHUzMDAyXG4gICAqIEBwYXJhbSByZWNzIFx1NUY4NVx1NTE5OVx1OEJCMFx1NUY1NVx1MzAwMlxuICAgKiBAcmV0dXJucyBcdTc3MUZcdTZCNjNcdTY1QjBcdTU4OUVcdTc2ODRcdTY3NjFcdTY1NzBcdTMwMDJcbiAgICovXG4gIGZ1bmN0aW9uIHB1c2gocmVjczogRmVlZFJlY29yZFtdKTogbnVtYmVyIHtcbiAgICBsZXQgYWRkZWQgPSAwXG4gICAgZm9yIChjb25zdCByZWMgb2YgcmVjcykge1xuICAgICAgY29uc3Qga2V5ID0gaWRlbXBvdGVuY3lLZXkocmVjKVxuICAgICAgaWYgKGluZGV4LmhhcyhrZXkpKSBjb250aW51ZVxuICAgICAgaW5kZXguYWRkKGtleSlcbiAgICAgIGJ1ZmZlci5wdXNoKHsgcmVjLCBkYXk6IGRheUtleShub3coKSkgfSlcbiAgICAgIGFkZGVkICs9IDFcbiAgICB9XG4gICAgaWYgKGFkZGVkID09PSAwKSByZXR1cm4gMFxuICAgIGlmIChidWZmZXIubGVuZ3RoID49IGZsdXNoVGhyZXNob2xkKSB2b2lkIHN0YXJ0QmF0Y2goKVxuICAgIGVsc2Ugc2NoZWR1bGVGbHVzaCgpXG4gICAgcmV0dXJuIGFkZGVkXG4gIH1cblxuICAvLyBcdTU0MkZcdTUyQThcdTk4N0FcdTVFOEZcdUZGMUFcdTUxNDhcdTZFMDVcdThEODVcdTY3MUZcdTUyMDZcdTcyNDdcdUZGMENcdTUxOERcdTdFRDlcdTZCOEJcdTc1NTlcdTc2ODRcdTU3NEZcdTVDM0VcdTVERjRcdTg4NjVcdTYzNjJcdTg4NENcdUZGMENcdTY3MDBcdTU0MEVcdTkxQ0RcdTVFRkFcdTdEMjJcdTVGMTVcdUZGMDhcdTkwN0ZcdTUxNERcdTYyOEFcdTlBNkNcdTRFMEFcdTg5ODFcdTUyMjBcdTc2ODRcdTUyMDZcdTcyNDdcdThCRkJcdThGREJcdTUxODVcdTVCNThcdUZGMDlcdTMwMDJcbiAgY2xlYW51cCgpXG4gIGZvciAoY29uc3QgbmFtZSBvZiBzaGFyZE5hbWVzKCkpIGVuc3VyZVRyYWlsaW5nTmV3bGluZShuYW1lKVxuICByZWJ1aWxkSW5kZXgoKVxuXG4gIHJldHVybiB7XG4gICAgYXBwZW5kKHJlY3M6IEZlZWRSZWNvcmRbXSk6IG51bWJlciB7XG4gICAgICByZXR1cm4gcHVzaChyZWNzKVxuICAgIH0sXG5cbiAgICBhcHBlbmRJZkFic2VudChyZWNzOiBGZWVkUmVjb3JkW10pOiBudW1iZXIge1xuICAgICAgcmV0dXJuIHB1c2gocmVjcylcbiAgICB9LFxuXG4gICAgcmVhZChjaGF0SWQ6IHN0cmluZywgb3B0czogUmVhZE9wdGlvbnMgPSB7fSk6IEZlZWRSZWNvcmRbXSB7XG4gICAgICBjb25zdCBzZWVuID0gbmV3IFNldDxzdHJpbmc+KClcbiAgICAgIGNvbnN0IG91dDogRmVlZFJlY29yZFtdID0gW11cblxuICAgICAgLyoqIFx1NTQwOFx1NkQ0MVx1NzUyOFx1RkYxQVx1Njc2MVx1NEVGNlx1NTQ3RFx1NEUyRFx1NEUxNFx1NkNBMVx1OTFDRFx1NTkwRFx1NjI0RFx1NjUzNlx1OEZEQlx1N0VEM1x1Njc5Q1x1MzAwMiAqL1xuICAgICAgY29uc3QgdGFrZSA9IChyZWM6IEZlZWRSZWNvcmQpOiB2b2lkID0+IHtcbiAgICAgICAgaWYgKHJlYy5jaGF0SWQgIT09IGNoYXRJZCkgcmV0dXJuXG4gICAgICAgIGlmIChvcHRzLmZyb21BdCAhPT0gdW5kZWZpbmVkICYmIHJlYy5hdCA8IG9wdHMuZnJvbUF0KSByZXR1cm5cbiAgICAgICAgaWYgKG9wdHMudG9BdCAhPT0gdW5kZWZpbmVkICYmIHJlYy5hdCA+IG9wdHMudG9BdCkgcmV0dXJuXG4gICAgICAgIGNvbnN0IGtleSA9IGlkZW1wb3RlbmN5S2V5KHJlYylcbiAgICAgICAgaWYgKHNlZW4uaGFzKGtleSkpIHJldHVyblxuICAgICAgICBzZWVuLmFkZChrZXkpXG4gICAgICAgIG91dC5wdXNoKHJlYylcbiAgICAgIH1cblxuICAgICAgZm9yIChjb25zdCBuYW1lIG9mIHNoYXJkTmFtZXMoKSkge1xuICAgICAgICBjb25zdCBsaW5lcyA9IHJlYWRTaGFyZChuYW1lKVxuICAgICAgICBmb3IgKGxldCBpID0gMDsgaSA8IGxpbmVzLmxlbmd0aDsgaSArPSAxKSB7XG4gICAgICAgICAgY29uc3QgbGluZSA9IGxpbmVzW2ldXG4gICAgICAgICAgaWYgKGxpbmUgPT09IHVuZGVmaW5lZCB8fCBsaW5lLnRyaW0oKSA9PT0gJycpIGNvbnRpbnVlXG4gICAgICAgICAgY29uc3QgcmVjID0gcGFyc2VMaW5lKGxpbmUpXG4gICAgICAgICAgaWYgKHJlYyA9PT0gbnVsbCkge1xuICAgICAgICAgICAgYmFkS2V5cy5hZGQoYCR7bmFtZX06JHtpfWApXG4gICAgICAgICAgICBjb250aW51ZVxuICAgICAgICAgIH1cbiAgICAgICAgICB0YWtlKHJlYylcbiAgICAgICAgfVxuICAgICAgfVxuICAgICAgZm9yIChjb25zdCByZWMgb2YgaW5mbGlnaHQpIHRha2UocmVjKVxuICAgICAgZm9yIChjb25zdCBpdGVtIG9mIGJ1ZmZlcikgdGFrZShpdGVtLnJlYylcblxuICAgICAgb3V0LnNvcnQoKGEsIGIpID0+IGEuYXQgLSBiLmF0KVxuICAgICAgcmV0dXJuIG9wdHMubGltaXQgIT09IHVuZGVmaW5lZCAmJiBvdXQubGVuZ3RoID4gb3B0cy5saW1pdCA/IG91dC5zbGljZSgtb3B0cy5saW1pdCkgOiBvdXRcbiAgICB9LFxuXG4gICAgbWFya1JlY2FsbGVkKGNoYXRJZDogc3RyaW5nLCBtaWQ6IHN0cmluZyk6IGJvb2xlYW4ge1xuICAgICAgZm9yIChjb25zdCByZWMgb2YgYnVmZmVyKSB7XG4gICAgICAgIGlmIChyZWMucmVjLmNoYXRJZCA9PT0gY2hhdElkICYmIHJlYy5yZWMubWlkID09PSBtaWQpIHtcbiAgICAgICAgICByZWMucmVjLnJlY2FsbGVkID0gdHJ1ZVxuICAgICAgICAgIHJldHVybiB0cnVlXG4gICAgICAgIH1cbiAgICAgIH1cbiAgICAgIGZvciAoY29uc3QgcmVjIG9mIGluZmxpZ2h0KSB7XG4gICAgICAgIGlmIChyZWMuY2hhdElkID09PSBjaGF0SWQgJiYgcmVjLm1pZCA9PT0gbWlkKSB7XG4gICAgICAgICAgcmVjLnJlY2FsbGVkID0gdHJ1ZVxuICAgICAgICAgIHBlbmRpbmdSZWNhbGwuc2V0KGAke2NoYXRJZH0jJHttaWR9YCwgeyBjaGF0SWQsIG1pZCB9KVxuICAgICAgICAgIHJldHVybiB0cnVlXG4gICAgICAgIH1cbiAgICAgIH1cbiAgICAgIHJldHVybiBwYXRjaFNoYXJkKGNoYXRJZCwgbWlkKVxuICAgIH0sXG5cbiAgICBhc3luYyByZW1vdmVDaGF0KGNoYXRJZDogc3RyaW5nKTogUHJvbWlzZTxudW1iZXI+IHtcbiAgICAgIC8vIFx1NTE0OFx1N0I0OVx1NTE5OVx1OTYxRlx1NTIxN1x1NjM5Mlx1N0E3QVx1RkYwQ1x1OTA3Rlx1NTE0RFx1OTFDRFx1NTE5OVx1NTIwNlx1NzI0N1x1NTQwRVx1OEZEOFx1NjcwOVx1NjVFN1x1NjI3OVx1NkIyMVx1NjI4QVx1ODg0Q1x1NTE5OVx1NTZERVx1Njc2NVxuICAgICAgYXdhaXQgZmx1c2goKVxuICAgICAgbGV0IHJlbW92ZWQgPSAwXG5cbiAgICAgIC8qKlxuICAgICAgICogXHU0RUNFXHU1MTg1XHU1QjU4XHU5MUNDXHU2NDU4XHU2Mzg5XHU0RTAwXHU2NzYxXHU4QkU1XHU0RjFBXHU4QkREXHU3Njg0XHU4QkIwXHU1RjU1XHVGRjBDXHU1RTc2XHU1NDBDXHU2QjY1XHU1MjIwXHU2Mzg5XHU1RTQyXHU3QjQ5XHU3RDIyXHU1RjE1XHU5MUNDXHU3Njg0IGtleVx1MzAwMlxuICAgICAgICogQHBhcmFtIHJlYyBcdThCQjBcdTVGNTVcdTMwMDJcbiAgICAgICAqIEByZXR1cm5zIFx1NjQ1OFx1NjM4OVx1OEZENFx1NTZERSB0cnVlXHUzMDAyXG4gICAgICAgKi9cbiAgICAgIGNvbnN0IGRyb3AgPSAocmVjOiBGZWVkUmVjb3JkKTogYm9vbGVhbiA9PiB7XG4gICAgICAgIGlmIChyZWMuY2hhdElkICE9PSBjaGF0SWQpIHJldHVybiBmYWxzZVxuICAgICAgICBpbmRleC5kZWxldGUoaWRlbXBvdGVuY3lLZXkocmVjKSlcbiAgICAgICAgcmVtb3ZlZCArPSAxXG4gICAgICAgIHJldHVybiB0cnVlXG4gICAgICB9XG5cbiAgICAgIGZvciAobGV0IGkgPSBidWZmZXIubGVuZ3RoIC0gMTsgaSA+PSAwOyBpIC09IDEpIHtcbiAgICAgICAgY29uc3QgaXRlbSA9IGJ1ZmZlcltpXVxuICAgICAgICBpZiAoaXRlbSAhPT0gdW5kZWZpbmVkICYmIGRyb3AoaXRlbS5yZWMpKSBidWZmZXIuc3BsaWNlKGksIDEpXG4gICAgICB9XG4gICAgICBmb3IgKGxldCBpID0gaW5mbGlnaHQubGVuZ3RoIC0gMTsgaSA+PSAwOyBpIC09IDEpIHtcbiAgICAgICAgY29uc3QgcmVjID0gaW5mbGlnaHRbaV1cbiAgICAgICAgaWYgKHJlYyAhPT0gdW5kZWZpbmVkICYmIGRyb3AocmVjKSkgaW5mbGlnaHQuc3BsaWNlKGksIDEpXG4gICAgICB9XG5cbiAgICAgIC8vIFx1OTAxMFx1NTIwNlx1NzI0N1x1OTFDRFx1NTE5OVx1RkYxQVx1OEZDN1x1NkVFNFx1OEJFNVx1NEYxQVx1OEJERFx1NzY4NFx1ODg0Q1x1RkYwQ1x1NTE0OFx1NTE5OVx1NEUzNFx1NjVGNlx1NjU4N1x1NEVGNlx1NTE4RFx1NjUzOVx1NTQwRFx1RkYwQ1x1NEUyRFx1NjVBRFx1NEUwRFx1NEYxQVx1NzU1OVx1NEUwQlx1NTM0QVx1NTIyMFx1NzJCNlx1NjAwMVxuICAgICAgZm9yIChjb25zdCBuYW1lIG9mIHNoYXJkTmFtZXMoKSkge1xuICAgICAgICBjb25zdCBwYXRoID0gam9pbihmZWVkRGlyLCBuYW1lKVxuICAgICAgICBsZXQgdGV4dDogc3RyaW5nXG4gICAgICAgIHRyeSB7XG4gICAgICAgICAgdGV4dCA9IHJlYWRGaWxlU3luYyhwYXRoLCAndXRmOCcpXG4gICAgICAgIH0gY2F0Y2gge1xuICAgICAgICAgIGNvbnRpbnVlXG4gICAgICAgIH1cbiAgICAgICAgY29uc3QgbGluZXMgPSB0ZXh0LnNwbGl0KCdcXG4nKVxuICAgICAgICBjb25zdCBrZXB0OiBzdHJpbmdbXSA9IFtdXG4gICAgICAgIGxldCBoaXQgPSBmYWxzZVxuICAgICAgICBmb3IgKGNvbnN0IGxpbmUgb2YgbGluZXMpIHtcbiAgICAgICAgICBpZiAobGluZS50cmltKCkgPT09ICcnKSBjb250aW51ZVxuICAgICAgICAgIGNvbnN0IHJlYyA9IHBhcnNlTGluZShsaW5lKVxuICAgICAgICAgIGlmIChyZWMgIT09IG51bGwgJiYgcmVjLmNoYXRJZCA9PT0gY2hhdElkKSB7XG4gICAgICAgICAgICBoaXQgPSB0cnVlXG4gICAgICAgICAgICBpbmRleC5kZWxldGUoaWRlbXBvdGVuY3lLZXkocmVjKSlcbiAgICAgICAgICAgIHJlbW92ZWQgKz0gMVxuICAgICAgICAgICAgY29udGludWVcbiAgICAgICAgICB9XG4gICAgICAgICAga2VwdC5wdXNoKGxpbmUpXG4gICAgICAgIH1cbiAgICAgICAgaWYgKCFoaXQpIGNvbnRpbnVlXG4gICAgICAgIHRyeSB7XG4gICAgICAgICAgY29uc3QgdG1wID0gYCR7cGF0aH0udG1wLSR7cHJvY2Vzcy5waWR9LXJtYFxuICAgICAgICAgIHdyaXRlRmlsZVN5bmModG1wLCBrZXB0Lm1hcCgobGluZSkgPT4gYCR7bGluZX1cXG5gKS5qb2luKCcnKSwgJ3V0ZjgnKVxuICAgICAgICAgIHJlbmFtZVN5bmModG1wLCBwYXRoKVxuICAgICAgICB9IGNhdGNoIChlcnIpIHtcbiAgICAgICAgICBsb2c/Lndhcm4oYGZlZWQgXHU2RTA1XHU5NjY0ICR7Y2hhdElkfSBcdTU5MzFcdThEMjVcdUZGMUEke25hbWV9ICR7ZXJyIGluc3RhbmNlb2YgRXJyb3IgPyBlcnIubWVzc2FnZSA6IFN0cmluZyhlcnIpfWApXG4gICAgICAgIH1cbiAgICAgIH1cbiAgICAgIHJldHVybiByZW1vdmVkXG4gICAgfSxcblxuICAgIGZsdXNoLFxuXG4gICAgc3RhdHMoKTogeyBiYWRMaW5lczogbnVtYmVyOyBidWZmZXJlZDogbnVtYmVyOyBmaWxlczogbnVtYmVyIH0ge1xuICAgICAgcmV0dXJuIHsgYmFkTGluZXM6IGJhZEtleXMuc2l6ZSwgYnVmZmVyZWQ6IGJ1ZmZlci5sZW5ndGgsIGZpbGVzOiBzaGFyZE5hbWVzKCkubGVuZ3RoIH1cbiAgICB9LFxuXG4gICAgYXN5bmMgY2xvc2UoKTogUHJvbWlzZTx2b2lkPiB7XG4gICAgICBpZiAoY2xvc2VkKSByZXR1cm5cbiAgICAgIGNsb3NlZCA9IHRydWVcbiAgICAgIGNsZWFyVGltZXIoKVxuICAgICAgYXdhaXQgZmx1c2goKVxuICAgIH0sXG4gIH1cbn1cbiIsICIvLyBMdW1hIFx1MDBCNyBcdTRFOEJcdTRFRjZcdTUxNjVcdTUzRTNcdUZGMUFcdTY3NDNcdTk2NTBcdTk1RjggXHUyMTkyIFx1Nzg2Q1x1OEZDN1x1NkVFNCBcdTIxOTIgXHU4NDNEXHU3NkQ4IFx1MjE5MiBcdTUyMDZcdTUzRDFcdUZGMDhcdTdFQUZcdTkwM0JcdThGOTFcdUZGMENcdTRFMERcdTc4QjBcdThGREVcdTYzQTVcdTVDNDJcdUZGMDlcbi8vXG4vLyBcdThCQkVcdThCQTFcdTg5QzFcdTMwMEFRUSBcdTZEODhcdTYwNkZcdTYzQTVcdTY1MzZcdTRFMEVcdTVCNThcdTUwQThcdTY3M0FcdTUyMzZcdTMwMEJcdTAwQTczLjVcdUZGMUFcbi8vICAgb25FdmVudChldik6XG4vLyAgICAgMS4gXHU4OUUzXHU2NzkwIGNoYXRJZFx1RkYwOFx1N0ZBNCAvIFx1NzlDMVx1ODA0QVx1RkYxQlx1NjRBNFx1NTZERVx1OTAxQVx1NzdFNVx1NjMwOVx1N0ZBNFx1NjIxNlx1NTk3RFx1NTNDQlx1RkYwOVxuLy8gICAgIDIuIFx1NjdFNVx1Njc0M1x1OTY1MFx1NzBFRFx1ODg2OFx1RkYxQVx1NjVFMFx1OEJGQlx1Njc0M1x1OTY1MCBcdTIxOTIgXHU3NkY0XHU2M0E1IHJldHVyblx1RkYwOFx1NEUwRFx1ODQzRFx1NzZEOFx1MzAwMVx1NEUwRFx1NTIwNlx1NTNEMVx1RkYwOVxuLy8gICAgIDMuIFx1Nzg2Q1x1OEZDN1x1NkVFNFx1RkYxQVx1ODFFQVx1NURGMVx1NTNEMVx1NzY4NFx1MzAwMVx1N0E3QVx1NkQ4OFx1NjA2RlxuLy8gICAgIDQuIGZlZWQuYXBwZW5kIFx1ODQzRFx1NzZEOFx1RkYwQ1x1NTNFQVx1NjcwOVx1NzcxRlx1NkI2M1x1NjVCMFx1NTg5RVx1RkYwOFx1OTc1RVx1NUU0Mlx1N0I0OVx1NTQ3RFx1NEUyRFx1RkYwOVx1NjI0RCBkaXNwYXRjaFxuLy9cbi8vIHJlcXVlc3QgXHU3QzdCXHU0RThCXHU0RUY2XHU1M0VBXHU2MTFGXHU3N0U1XHU4NDNEXHU3NkQ4XHUzMDAxXHU0RTBEXHU1MjA2XHU1M0QxXHVGRjA4XHU1NDBDXHU2MTBGL1x1NjJEMlx1N0VERFx1NUZDNVx1OTg3Qlx1NzUzMVx1NEUzQlx1NEVCQVx1NjYzRVx1NUYwRlx1NjMwN1x1NEVFNFx1NjIxNlx1NUJBMVx1NjI3OVx1ODlFNlx1NTNEMVx1RkYwOVx1RkYxQlxuLy8gbm90aWNlIFx1N0M3Qlx1NTNFQVx1NTkwNFx1NzQwNlx1NjRBNFx1NTZERVx1RkYwQ1x1NjUzOVx1NjIxMFx1NTg5M1x1Nzg5MVx1RkYwQ1x1NEUwRFx1NjVCMFx1NTg5RVx1ODg0Q1x1MzAwMlxuLy8gXHU2MTFGXHU3N0U1XHU1QzQyXHU0RTBEXHU1MDVBXHU0RTFBXHU1MkExXHU4RkM3XHU2RUU0XHVGRjA4XHU1OTM0XHU4ODU0XHUzMDAxXHU4RkRFXHU1M0QxXHU1NDA4XHU1RTc2XHU1QzVFXHU0RThFXHU3RjE2XHU2MzkyXHU1QzQyXHVGRjA5XHVGRjBDXHU0RjQ2XHU2NzQzXHU5NjUwXHU1QzVFXHU0RThFXHU1MUM2XHU1MTY1XHVGRjBDXHU1RkM1XHU5ODdCXHU1NzI4XHU4RkQ5XHU0RTAwXHU1QzQyXHUzMDAyXG5cbmltcG9ydCB0eXBlIHsgQWNjZXNzU3RvcmUgfSBmcm9tICcuLi9jb3JlL3N0b3JlL2FjY2Vzcy5qcydcbmltcG9ydCB0eXBlIHsgTG9nU2luayB9IGZyb20gJy4uL2NvcmUvbG9nZ2VyLmpzJ1xuaW1wb3J0IHR5cGUgeyBPbmVib3RFdmVudCB9IGZyb20gJy4uL29uZWJvdC90eXBlcy5qcydcbmltcG9ydCB7IHRvRmVlZFJlY29yZCB9IGZyb20gJy4uL29uZWJvdC9oaXN0b3J5LmpzJ1xuaW1wb3J0IHR5cGUgeyBGZWVkIH0gZnJvbSAnLi9mZWVkLmpzJ1xuaW1wb3J0IHR5cGUgeyBGZWVkUmVjb3JkIH0gZnJvbSAnLi90eXBlcy5qcydcblxuLyoqIFx1NEU4Qlx1NEVGNlx1NTE2NVx1NTNFM1x1NTFGQVx1NTNFM1x1MzAwMiAqL1xuZXhwb3J0IGludGVyZmFjZSBJbmdyZXNzIHtcbiAgLyoqIFx1OEZERVx1NjNBNVx1NUM0Mlx1NkJDRlx1NjUzNlx1NTIzMFx1NEUwMFx1NEUyQVx1NEU4Qlx1NEVGNlx1NUMzMVx1OEMwM1x1NEUwMFx1NkIyMVx1RkYxQlx1NTE4NVx1OTBFOFx1NEUwRFx1NjI5Qlx1OTUxOVx1RkYwOFx1NTNFQVx1OEJCMFx1NjVFNVx1NUZEN1x1RkYwOVx1MzAwMiAqL1xuICBvbkV2ZW50KGV2OiBPbmVib3RFdmVudCk6IHZvaWRcbn1cblxuLyoqIFx1NTIxQlx1NUVGQVx1NEU4Qlx1NEVGNlx1NTE2NVx1NTNFM1x1OTcwMFx1ODk4MVx1NzY4NFx1NEY5RFx1OEQ1Nlx1MzAwMiAqL1xuZXhwb3J0IGludGVyZmFjZSBJbmdyZXNzT3B0aW9ucyB7XG4gIC8qKiBcdTY3NDNcdTk2NTBcdTcwRURcdTg4NjhcdUZGMUFcdThCRkJcdTY3NDNcdTk2NTBcdTY2MkZcdTUxQzZcdTUxNjVcdTk1RjhcdTMwMDIgKi9cbiAgYWNjZXNzOiBBY2Nlc3NTdG9yZVxuICAvKiogZmVlZFx1RkYxQVx1NjM4OFx1Njc0M1x1NEYxQVx1OEJERFx1NzY4NFx1NkQ4OFx1NjA2Rlx1ODQzRFx1OEZEOVx1OTFDQ1x1MzAwMiAqL1xuICBmZWVkOiBGZWVkXG4gIC8qKiBcdTg0M0RcdTc2RDhcdTU0MEVcdTc2ODRcdTUyMDZcdTUzRDFcdTUxRkFcdTUzRTNcdUZGMDhTaWduYWwgXHU3NTFGXHU2MjEwIC8gXHU0RjFBXHU4QkREXHU4REVGXHU3NTMxXHU2M0E1XHU1NzI4XHU4RkQ5XHU5MUNDXHVGRjA5XHUzMDAyICovXG4gIGRpc3BhdGNoOiAocmVjOiBGZWVkUmVjb3JkKSA9PiB2b2lkXG4gIC8qKiBcdTY3M0FcdTU2NjhcdTRFQkFcdTgxRUFcdTVERjFcdTc2ODQgUVEgXHU1M0Y3XHVGRjFBXHU3NTI4XHU2NzY1XHU3ODZDXHU4RkM3XHU2RUU0XHU4MUVBXHU1M0QxXHU2RDg4XHU2MDZGXHUzMDAyICovXG4gIHNlbGZVaW46IHN0cmluZ1xuICAvKiogXHU2NUU1XHU1RkQ3XHU1MUZBXHU1M0UzXHVGRjFBXHU1MzU1XHU0RTJBXHU0RThCXHU0RUY2XHU1OTA0XHU3NDA2XHU1RjAyXHU1RTM4XHU2NUY2XHU1NDRBXHU4QjY2XHVGRjBDXHU0RTBEXHU2MjUzXHU2NUFEXHU4RkRFXHU2M0E1XHUzMDAyICovXG4gIGxvZz86IExvZ1Npbmtcbn1cblxuLyoqXG4gKiBcdTYyOEEgT25lQm90IFx1NEU4Qlx1NEVGNlx1ODlFM1x1Njc5MFx1NjIxMFx1NEYxQVx1OEJERCBpZFx1RkYxQlx1ODlFM1x1Njc5MFx1NEUwRFx1NTFGQVx1Njc2NVx1RkYwOFx1NUZDM1x1OERGM1x1N0I0OVx1RkYwOVx1OEZENFx1NTZERSBudWxsXHUzMDAyXG4gKiBAcGFyYW0gZXYgXHU0RThCXHU0RUY2XHUzMDAyXG4gKiBAcmV0dXJucyAnZ3JvdXA6MTIzJyAvICdwcml2YXRlOjc4OScgLyBudWxsXHUzMDAyXG4gKi9cbmZ1bmN0aW9uIGNoYXRJZE9mKGV2OiBPbmVib3RFdmVudCk6IHN0cmluZyB8IG51bGwge1xuICBjb25zdCBncm91cElkID0gZXYuZ3JvdXBfaWQgPT09IHVuZGVmaW5lZCB8fCBldi5ncm91cF9pZCA9PT0gbnVsbCA/ICcnIDogU3RyaW5nKGV2Lmdyb3VwX2lkKVxuICBjb25zdCB1c2VySWQgPSBldi51c2VyX2lkID09PSB1bmRlZmluZWQgfHwgZXYudXNlcl9pZCA9PT0gbnVsbCA/ICcnIDogU3RyaW5nKGV2LnVzZXJfaWQpXG5cbiAgaWYgKGV2LnBvc3RfdHlwZSA9PT0gJ21lc3NhZ2UnIHx8IGV2LnBvc3RfdHlwZSA9PT0gJ21lc3NhZ2Vfc2VudCcpIHtcbiAgICBpZiAoZXYubWVzc2FnZV90eXBlID09PSAnZ3JvdXAnICYmIGdyb3VwSWQgIT09ICcnKSByZXR1cm4gYGdyb3VwOiR7Z3JvdXBJZH1gXG4gICAgaWYgKGV2Lm1lc3NhZ2VfdHlwZSA9PT0gJ3ByaXZhdGUnICYmIHVzZXJJZCAhPT0gJycpIHJldHVybiBgcHJpdmF0ZToke3VzZXJJZH1gXG4gICAgcmV0dXJuIG51bGxcbiAgfVxuICBpZiAoZXYucG9zdF90eXBlID09PSAncmVxdWVzdCcpIHtcbiAgICBpZiAoZ3JvdXBJZCAhPT0gJycpIHJldHVybiBgZ3JvdXA6JHtncm91cElkfWBcbiAgICBpZiAodXNlcklkICE9PSAnJykgcmV0dXJuIGBwcml2YXRlOiR7dXNlcklkfWBcbiAgICByZXR1cm4gbnVsbFxuICB9XG4gIGlmIChldi5wb3N0X3R5cGUgPT09ICdub3RpY2UnKSB7XG4gICAgaWYgKGV2Lm5vdGljZV90eXBlID09PSAnZ3JvdXBfcmVjYWxsJyAmJiBncm91cElkICE9PSAnJykgcmV0dXJuIGBncm91cDoke2dyb3VwSWR9YFxuICAgIGlmIChldi5ub3RpY2VfdHlwZSA9PT0gJ2ZyaWVuZF9yZWNhbGwnICYmIHVzZXJJZCAhPT0gJycpIHJldHVybiBgcHJpdmF0ZToke3VzZXJJZH1gXG4gICAgcmV0dXJuIG51bGxcbiAgfVxuICByZXR1cm4gbnVsbFxufVxuXG4vKipcbiAqIFx1NTIyNFx1NjVBRFx1NjYyRlx1NEUwRFx1NjYyRlx1NjczQVx1NTY2OFx1NEVCQVx1ODFFQVx1NURGMVx1NTNEMVx1NzY4NFx1RkYwOFx1ODFFQVx1NURGMVx1NTNEMVx1NzY4NFx1NEUwRFx1NTE2NVx1NUU5M1x1RkYwQ1x1OTA3Rlx1NTE0RFx1ODFFQVx1OTVFRVx1ODFFQVx1N0I1NFx1RkYwOVx1MzAwMlxuICogQHBhcmFtIGV2IFx1NEU4Qlx1NEVGNlx1MzAwMlxuICogQHBhcmFtIHNlbGZVaW4gXHU2NzNBXHU1NjY4XHU0RUJBIFFRIFx1NTNGN1x1MzAwMlxuICogQHJldHVybnMgXHU2NjJGXHU4MUVBXHU1M0QxXHU2RDg4XHU2MDZGXHU4RkQ0XHU1NkRFIHRydWVcdTMwMDJcbiAqL1xuZnVuY3Rpb24gaXNTZWxmKGV2OiBPbmVib3RFdmVudCwgc2VsZlVpbjogc3RyaW5nKTogYm9vbGVhbiB7XG4gIGlmIChldi5wb3N0X3R5cGUgPT09ICdtZXNzYWdlX3NlbnQnKSByZXR1cm4gdHJ1ZVxuICBpZiAoc2VsZlVpbiA9PT0gJycpIHJldHVybiBmYWxzZVxuICByZXR1cm4gU3RyaW5nKGV2LnVzZXJfaWQgPz8gJycpID09PSBzZWxmVWluIHx8IFN0cmluZyhldi5zZW5kZXI/LnVzZXJfaWQgPz8gJycpID09PSBzZWxmVWluXG59XG5cbi8qKlxuICogXHU1MjI0XHU2NUFEXHU2RDg4XHU2MDZGXHU2NjJGXHU1NDI2XHU0RTNBXHU3QTdBXHVGRjA4XHU2Q0ExXHU2NzA5XHU2QkI1XHUzMDAxXHU0RTVGXHU2Q0ExXHU2NzA5XHU1MzlGXHU1OUNCXHU2NTg3XHU2NzJDXHVGRjA5XHUzMDAyXG4gKiBAcGFyYW0gZXYgXHU0RThCXHU0RUY2XHUzMDAyXG4gKiBAcmV0dXJucyBcdTdBN0FcdTZEODhcdTYwNkZcdThGRDRcdTU2REUgdHJ1ZVx1MzAwMlxuICovXG5mdW5jdGlvbiBpc0VtcHR5KGV2OiBPbmVib3RFdmVudCk6IGJvb2xlYW4ge1xuICBjb25zdCBoYXNSYXcgPSB0eXBlb2YgZXYucmF3X21lc3NhZ2UgPT09ICdzdHJpbmcnICYmIGV2LnJhd19tZXNzYWdlLnRyaW0oKSAhPT0gJydcbiAgY29uc3QgbWVzc2FnZSA9IGV2Lm1lc3NhZ2VcbiAgaWYgKEFycmF5LmlzQXJyYXkobWVzc2FnZSkpIHJldHVybiBtZXNzYWdlLmxlbmd0aCA9PT0gMCAmJiAhaGFzUmF3XG4gIGlmICh0eXBlb2YgbWVzc2FnZSA9PT0gJ3N0cmluZycpIHJldHVybiBtZXNzYWdlLnRyaW0oKSA9PT0gJycgJiYgIWhhc1Jhd1xuICByZXR1cm4gbWVzc2FnZSA9PT0gdW5kZWZpbmVkIHx8IG1lc3NhZ2UgPT09IG51bGwgPyAhaGFzUmF3IDogZmFsc2Vcbn1cblxuLyoqXG4gKiBcdTUyMUJcdTVFRkFcdTRFOEJcdTRFRjZcdTUxNjVcdTUzRTNcdTMwMDJcbiAqIEBwYXJhbSBvcHRpb25zIFx1ODlDMSBJbmdyZXNzT3B0aW9uc1x1MzAwMlxuICogQHJldHVybnMgXHU0RThCXHU0RUY2XHU1MTY1XHU1M0UzXHVGRjA4b25FdmVudFx1RkYwOVx1MzAwMlxuICovXG5leHBvcnQgZnVuY3Rpb24gY3JlYXRlSW5ncmVzcyhvcHRpb25zOiBJbmdyZXNzT3B0aW9ucyk6IEluZ3Jlc3Mge1xuICBjb25zdCB7IGFjY2VzcywgZmVlZCwgZGlzcGF0Y2gsIHNlbGZVaW4sIGxvZyB9ID0gb3B0aW9uc1xuXG4gIC8qKlxuICAgKiBcdTU5MDRcdTc0MDZcdTRFMDBcdTY3NjEgcmVxdWVzdFx1RkYxQVx1NTNFQVx1ODQzRFx1NzZEOFx1RkYwQ1x1NEUwRFx1ODlFNlx1NTNEMVx1NEVGQlx1NEY1NVx1ODFFQVx1NTJBOFx1NTJBOFx1NEY1Q1x1MzAwMlxuICAgKiBAcGFyYW0gZXYgXHU0RThCXHU0RUY2XHUzMDAyXG4gICAqIEBwYXJhbSBjaGF0SWQgXHU0RjFBXHU4QkREIGlkXHUzMDAyXG4gICAqIEByZXR1cm5zIFx1NjVFMFx1MzAwMlxuICAgKi9cbiAgZnVuY3Rpb24gaGFuZGxlUmVxdWVzdChldjogT25lYm90RXZlbnQsIGNoYXRJZDogc3RyaW5nKTogdm9pZCB7XG4gICAgY29uc3QgcmVjID0gdG9GZWVkUmVjb3JkKGV2LCBjaGF0SWQsIG51bGwsIHsgc2VsZlVpbiB9KVxuICAgIHJlYy50ZXh0ID0gSlNPTi5zdHJpbmdpZnkoZXYpXG4gICAgcmVjLnNlZ3MgPSBbJ3JlcXVlc3QnXVxuICAgIHJlYy5taWQgPSB0eXBlb2YgZXYuZmxhZyA9PT0gJ3N0cmluZycgJiYgZXYuZmxhZyAhPT0gJycgPyBldi5mbGFnIDogcmVjLm1pZFxuICAgIGZlZWQuYXBwZW5kKFtyZWNdKVxuICB9XG5cbiAgLyoqXG4gICAqIFx1NTkwNFx1NzQwNiBub3RpY2VcdUZGMUFcdTUzRUFcdThCQTRcdTY0QTRcdTU2REVcdUZGMENcdTUxNzZcdTRGNTlcdTVGRkRcdTc1NjVcdTMwMDJcbiAgICogQHBhcmFtIGV2IFx1NEU4Qlx1NEVGNlx1MzAwMlxuICAgKiBAcGFyYW0gY2hhdElkIFx1NEYxQVx1OEJERCBpZFx1MzAwMlxuICAgKiBAcmV0dXJucyBcdTY1RTBcdTMwMDJcbiAgICovXG4gIGZ1bmN0aW9uIGhhbmRsZU5vdGljZShldjogT25lYm90RXZlbnQsIGNoYXRJZDogc3RyaW5nKTogdm9pZCB7XG4gICAgaWYgKGV2Lm5vdGljZV90eXBlICE9PSAnZ3JvdXBfcmVjYWxsJyAmJiBldi5ub3RpY2VfdHlwZSAhPT0gJ2ZyaWVuZF9yZWNhbGwnKSByZXR1cm5cbiAgICBjb25zdCBtaWQgPSBldi5tZXNzYWdlX2lkID09PSB1bmRlZmluZWQgfHwgZXYubWVzc2FnZV9pZCA9PT0gbnVsbCA/ICcnIDogU3RyaW5nKGV2Lm1lc3NhZ2VfaWQpXG4gICAgaWYgKG1pZCA9PT0gJycpIHJldHVyblxuICAgIGZlZWQubWFya1JlY2FsbGVkKGNoYXRJZCwgbWlkKVxuICB9XG5cbiAgLyoqXG4gICAqIFx1NEU4Qlx1NEVGNlx1NEUzQlx1NkQ0MVx1N0EwQlx1RkYxQVx1ODlFM1x1Njc5MFx1NEYxQVx1OEJERCBcdTIxOTIgXHU2NzQzXHU5NjUwXHU5NUY4IFx1MjE5MiBcdTc4NkNcdThGQzdcdTZFRTQgXHUyMTkyIFx1ODQzRFx1NzZEOCBcdTIxOTIgXHU1MjA2XHU1M0QxXHUzMDAyXG4gICAqIEBwYXJhbSBldiBcdTRFOEJcdTRFRjZcdTMwMDJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXG4gICAqL1xuICBmdW5jdGlvbiBoYW5kbGUoZXY6IE9uZWJvdEV2ZW50KTogdm9pZCB7XG4gICAgY29uc3QgY2hhdElkID0gY2hhdElkT2YoZXYpXG4gICAgaWYgKGNoYXRJZCA9PT0gbnVsbCkgcmV0dXJuXG4gICAgaWYgKCFhY2Nlc3MuY2FuUmVhZChjaGF0SWQpKSByZXR1cm5cblxuICAgIGlmIChldi5wb3N0X3R5cGUgPT09ICdub3RpY2UnKSB7XG4gICAgICBoYW5kbGVOb3RpY2UoZXYsIGNoYXRJZClcbiAgICAgIHJldHVyblxuICAgIH1cbiAgICBpZiAoZXYucG9zdF90eXBlID09PSAncmVxdWVzdCcpIHtcbiAgICAgIGhhbmRsZVJlcXVlc3QoZXYsIGNoYXRJZClcbiAgICAgIHJldHVyblxuICAgIH1cbiAgICBpZiAoZXYucG9zdF90eXBlICE9PSAnbWVzc2FnZScgJiYgZXYucG9zdF90eXBlICE9PSAnbWVzc2FnZV9zZW50JykgcmV0dXJuXG4gICAgaWYgKGlzU2VsZihldiwgc2VsZlVpbikgfHwgaXNFbXB0eShldikpIHJldHVyblxuXG4gICAgY29uc3QgcmVjID0gdG9GZWVkUmVjb3JkKGV2LCBjaGF0SWQsIG51bGwsIHsgc2VsZlVpbiB9KVxuICAgIC8vIFx1NUU0Mlx1N0I0OVx1NTQ3RFx1NEUyRFx1RkYwOFx1OTFDRFx1NTkwRFx1NjI5NVx1OTAxMlx1RkYwOVx1NEUwRFx1NTE4RFx1NTIwNlx1NTNEMVx1RkYwQ1x1OTA3Rlx1NTE0RFx1NEUwQlx1NkUzOFx1NjI4QVx1NTQwQ1x1NEUwMFx1Njc2MVx1NTkwNFx1NzQwNlx1NEUyNFx1NkIyMVxuICAgIGlmIChmZWVkLmFwcGVuZChbcmVjXSkgPiAwKSB7XG4gICAgICBsb2c/LmRlYnVnKGAke2NoYXRJZH0gWyR7cmVjLnNyY31dICR7cmVjLm5pY2t9KCR7cmVjLnVpZH0pOiAke3JlYy50ZXh0fWApXG4gICAgICBkaXNwYXRjaChyZWMpXG4gICAgfVxuICB9XG5cbiAgcmV0dXJuIHtcbiAgICBvbkV2ZW50KGV2OiBPbmVib3RFdmVudCk6IHZvaWQge1xuICAgICAgdHJ5IHtcbiAgICAgICAgaGFuZGxlKGV2KVxuICAgICAgfSBjYXRjaCAoZXJyb3IpIHtcbiAgICAgICAgbG9nPy53YXJuKGBcdTRFOEJcdTRFRjZcdTUxNjVcdTUzRTNcdTU5MDRcdTc0MDZcdTU5MzFcdThEMjVcdUZGMUEke2Vycm9yIGluc3RhbmNlb2YgRXJyb3IgPyBlcnJvci5tZXNzYWdlIDogU3RyaW5nKGVycm9yKX1gKVxuICAgICAgfVxuICAgIH0sXG4gIH1cbn1cbiIsICIvLyBMdW1hIFx1MDBCNyBcdTYxMUZcdTc3RTVcdTVDNDJcdThGRDBcdTg4NENcdTY1RjZcdTg4QzVcdTkxNERcdUZGMUFcdTYyOEFcdTY3NDNcdTk2NTAgLyBmZWVkIC8gXHU2RTM4XHU2ODA3IC8gXHU3RjNBXHU1M0UzIC8gXHU1NkRFXHU4ODY1IC8gXHU0RThCXHU0RUY2XHU1MTY1XHU1M0UzXHU0RTMyXHU2MjEwXHU0RTAwXHU0RTJBXHU1MzU1XHU0RjhCXG4vL1xuLy8gXHU4RkQ5XHU2NjJGXHU2QjY1XHU5QUE0IDcgXHU3Njg0XHU2NzAwXHU1QzBGXHU4OEM1XHU5MTREXHU1QzQyXHVGRjA4XHU1QjhDXHU2NTc0XHU1QkJGXHU0RTNCXHU4OEM1XHU5MTREXHU1NzI4XHU1NDBFXHU3RUVEXHU2QjY1XHU5QUE0XHVGRjA5XHVGRjFBXG4vLyAgIC0gXHU4REVGXHU3NTMxXHU1QzQyXHU1M0VBXHU2MkZGXHU4RkQ5XHU0RTAwXHU0RTJBXHU1MUZBXHU1M0UzXHVGRjBDXHU0RTBEXHU1MTczXHU1RkMzXHU0RTBCXHU5NzYyXHU1NDA0IHN0b3JlIFx1NjAwRVx1NEU0OFx1NUVGQVx1RkYxQlxuLy8gICAtIGdyYW50UmVhZCBcdThGRDRcdTU2REUgY2hhbmdlZDp0cnVlIFx1NjVGNlx1N0FDQlx1NTIzQlx1NjI4QVx1NEYxQVx1OEJERFx1NjM5Mlx1OEZEQlx1NTZERVx1ODg2NVx1OTYxRlx1NTIxN1x1RkYwOFx1OEZEOVx1NEUwMFx1NkI2NVx1NTcyOFx1OEZEOVx1OTFDQ1x1NjNBNVx1RkYwOVx1RkYxQlxuLy8gICAtIFx1NTZERVx1ODg2NVx1OEZEQlx1NUVBNlx1NjUzNlx1NjIxMFx1NEUwMFx1NEVGRFx1NTE4NVx1NUI1OFx1NUZFQlx1NzE2N1x1RkYwQ1x1OTc2Mlx1Njc3Rlx1OEY2RVx1OEJFMiAvYmFja2ZpbGwgXHU1QzMxXHU4MEZEXHU3NzBCXHU1MjMwXHUzMDBDXHU2QjYzXHU1NzI4XHU1NDBDXHU2QjY1XHVGRjFBZG9uZS90b3RhbFx1MzAwRFx1RkYxQlxuLy8gICAtIFx1NjMwOVx1NEYxQVx1OEJERFx1NkUwNVx1OTY2NFx1N0VERlx1NEUwMFx1OEQ3MFx1OEZEOVx1OTFDQ1x1RkYxQWZlZWQgXHU4ODRDICsgXHU2RTM4XHU2ODA3ICsgXHU3RjNBXHU1M0UzXHU0RTAwXHU4RDc3XHU1MjIwXHVGRjBDXHU1RTc2XHU1MTk5XHU0RTAwXHU2NzYxIGF1ZGl0IFx1NzU1OVx1NzVENVx1MzAwMlxuXG5pbXBvcnQgdHlwZSB7IExvZ1NpbmsgfSBmcm9tICcuLi9jb3JlL2xvZ2dlci5qcydcbmltcG9ydCB7IHJlZGFjdCB9IGZyb20gJy4uL2NvcmUvcmVkYWN0LmpzJ1xuaW1wb3J0IHsgZGF0YURpciBhcyBsdW1hRGF0YURpciB9IGZyb20gJy4uL2NvcmUvc3RvcmUuanMnXG5pbXBvcnQgeyBjcmVhdGVBY2Nlc3NTdG9yZSB9IGZyb20gJy4uL2NvcmUvc3RvcmUvYWNjZXNzLmpzJ1xuaW1wb3J0IHR5cGUgeyBBY2Nlc3NTdG9yZSwgQ2hhdFBlcm1zIH0gZnJvbSAnLi4vY29yZS9zdG9yZS9hY2Nlc3MuanMnXG5pbXBvcnQgdHlwZSB7IEhpc3RvcnlNc2cgfSBmcm9tICcuLi9vbmVib3QvaGlzdG9yeS5qcydcbmltcG9ydCB7IGNyZWF0ZUF1ZGl0IH0gZnJvbSAnLi9hdWRpdC5qcydcbmltcG9ydCB0eXBlIHsgQXVkaXRTdG9yZSB9IGZyb20gJy4vYXVkaXQuanMnXG5pbXBvcnQgeyBjcmVhdGVCYWNrZmlsbFdvcmtlciB9IGZyb20gJy4vYmFja2ZpbGwuanMnXG5pbXBvcnQgdHlwZSB7IEJhY2tmaWxsUHJvZ3Jlc3MsIEJhY2tmaWxsUmVhc29uLCBCYWNrZmlsbFdvcmtlciB9IGZyb20gJy4vYmFja2ZpbGwuanMnXG5pbXBvcnQgeyBvcGVuQ3Vyc29ycywgb3BlbkdhcHMgfSBmcm9tICcuL2N1cnNvcnMuanMnXG5pbXBvcnQgdHlwZSB7IEN1cnNvclN0b3JlLCBHYXBTdG9yZSB9IGZyb20gJy4vY3Vyc29ycy5qcydcbmltcG9ydCB7IG9wZW5GZWVkIH0gZnJvbSAnLi9mZWVkLmpzJ1xuaW1wb3J0IHR5cGUgeyBGZWVkIH0gZnJvbSAnLi9mZWVkLmpzJ1xuaW1wb3J0IHsgY3JlYXRlSW5ncmVzcyB9IGZyb20gJy4vaW5ncmVzcy5qcydcbmltcG9ydCB0eXBlIHsgSW5ncmVzcyB9IGZyb20gJy4vaW5ncmVzcy5qcydcbmltcG9ydCB0eXBlIHsgRmVlZFJlY29yZCB9IGZyb20gJy4vdHlwZXMuanMnXG5cbi8qKiBcdTk3NjJcdTY3N0ZcdTRFMEFcdTg5ODFcdTc3MEJcdTc2ODRcdTU2REVcdTg4NjVcdThGREJcdTVFQTZcdTVGRUJcdTcxNjdcdTMwMDIgKi9cbmV4cG9ydCBpbnRlcmZhY2UgQmFja2ZpbGxWaWV3IHtcbiAgLyoqIFx1NkI2M1x1NTcyOFx1NTZERVx1ODg2NVx1NzY4NFx1NEYxQVx1OEJERFx1NEUwRVx1OEZEQlx1NUVBNlx1RkYxQlx1N0E3QVx1OTVGMlx1NjVGNlx1NEUzQSBudWxsXHUzMDAyICovXG4gIGN1cnJlbnQ6IHsgY2hhdElkOiBzdHJpbmc7IGRvbmU6IG51bWJlcjsgdG90YWw6IG51bWJlciB9IHwgbnVsbFxuICAvKiogXHU1REYyXHU1MTY1XHU5NjFGXHU0RjQ2XHU4RkQ4XHU2Q0ExXHU4REQxXHU1QjhDXHU3Njg0XHU0RjVDXHU0RTFBXHU2NTcwXHVGRjA4XHU1NDJCXHU2QjYzXHU1NzI4XHU4REQxXHU3Njg0XHVGRjA5XHUzMDAyICovXG4gIHBlbmRpbmc6IG51bWJlclxuICAvKiogXHU2NzAwXHU4RkQxXHU0RTAwXHU2QjIxXHU1NkRFXHU4ODY1XHU1QjhDXHU2MjEwXHU3Njg0XHU0RjFBXHU4QkREXHVGRjFCXHU0RTAwXHU2QjIxXHU5MEZEXHU2Q0ExXHU4REQxXHU4RkM3XHU2NUY2XHU0RTNBIG51bGxcdTMwMDIgKi9cbiAgbGFzdDogeyBjaGF0SWQ6IHN0cmluZzsgYXQ6IG51bWJlciB9IHwgbnVsbFxufVxuXG4vKiogXHU2NTM5XHU2NzQzXHU5NjUwXHU3Njg0XHU3RUQzXHU2NzlDXHVGRjA4XHU3NkY0XHU2M0E1XHU3RUQ5XHU5NzYyXHU2NzdGXHU2M0E1XHU1M0UzXHU1RjUzXHU1NENEXHU1RTk0XHU0RjUzXHVGRjA5XHUzMDAyICovXG5leHBvcnQgaW50ZXJmYWNlIEFjY2Vzc0NoYW5nZSB7XG4gIC8qKiBcdTRGMUFcdThCREQgaWRcdTMwMDIgKi9cbiAgY2hhdElkOiBzdHJpbmdcbiAgLyoqIFx1NjUzOVx1NUI4Q1x1NEU0Qlx1NTQwRVx1NzY4NFx1OEJGQlx1Njc0M1x1OTY1MFx1MzAwMiAqL1xuICByZWFkOiBib29sZWFuXG4gIC8qKiBcdTY1MzlcdTVCOENcdTRFNEJcdTU0MEVcdTc2ODRcdTUxOTlcdTY3NDNcdTk2NTBcdTMwMDIgKi9cbiAgd3JpdGU6IGJvb2xlYW5cbiAgLyoqIFx1NjcyQ1x1NkIyMVx1NjYyRlx1NTQyNlx1NzcxRlx1NzY4NFx1NjUzOVx1NEU4Nlx1Njc0M1x1OTY1MFx1RkYwOFx1OTFDRFx1NTkwRFx1NjM4OFx1NEU4OFx1NEUzQSBmYWxzZVx1RkYwOVx1MzAwMiAqL1xuICBjaGFuZ2VkOiBib29sZWFuXG4gIC8qKiBcdTY2MkZcdTU0MjZcdTU2RTBcdTZCNjRcdTU0MkZcdTUyQThcdTRFODZcdTUzODZcdTUzRjJcdTU2REVcdTg4NjVcdTMwMDIgKi9cbiAgYmFja2ZpbGxTdGFydGVkOiBib29sZWFuXG4gIC8qKiBcdTVCOENcdTY1NzRcdTY3NDNcdTk2NTBcdThCQjBcdTVGNTVcdUZGMDhcdTU0MkJcdTYzODhcdTRFODggLyBcdTY0QTRcdTk1MDBcdTY1RjZcdTUyM0JcdUZGMDlcdTMwMDIgKi9cbiAgcGVybXM6IENoYXRQZXJtc1xufVxuXG4vKiogXHU2MzA5XHU0RjFBXHU4QkREXHU2RTA1XHU5NjY0XHU3Njg0XHU3RUQzXHU2NzlDXHUzMDAyICovXG5leHBvcnQgaW50ZXJmYWNlIFJlbW92ZVJlc3VsdCB7XG4gIC8qKiBcdTRGMUFcdThCREQgaWRcdTMwMDIgKi9cbiAgY2hhdElkOiBzdHJpbmdcbiAgLyoqIFx1NTIyMFx1NjM4OVx1NzY4NFx1NkQ4OFx1NjA2Rlx1Njc2MVx1NjU3MFx1MzAwMiAqL1xuICByZW1vdmVkOiBudW1iZXJcbiAgLyoqIFx1NkUzOFx1NjgwN1x1NjYyRlx1NTQyNlx1NEUwMFx1NUU3Nlx1NTIyMFx1OTY2NFx1MzAwMiAqL1xuICBjdXJzb3JzOiBib29sZWFuXG4gIC8qKiBcdTUyMjBcdTYzODlcdTc2ODRcdTdGM0FcdTUzRTNcdTY3NjFcdTY1NzBcdTMwMDIgKi9cbiAgZ2FwczogbnVtYmVyXG59XG5cbi8qKiBcdTUyMUJcdTVFRkFcdThGRDBcdTg4NENcdTY1RjZcdTk3MDBcdTg5ODFcdTc2ODRcdTRGOURcdThENTZcdTMwMDIgKi9cbmV4cG9ydCBpbnRlcmZhY2UgRmVlZFJ1bnRpbWVPcHRpb25zIHtcbiAgLyoqIFx1NjNEMlx1NEVGNlx1NjU3MFx1NjM2RVx1NjgzOVx1NzZFRVx1NUY1NVx1RkYxQlx1NEUwRFx1NEYyMFx1NzUyOCBzdG9yZS50cyBcdTc2ODQgZGF0YURpcigpXHVGRjA4XHU1M0Q3IExVTUFfREFUQV9ESVIgXHU1RjcxXHU1NENEXHVGRjA5XHUzMDAyICovXG4gIGRhdGFEaXI/OiBzdHJpbmdcbiAgLyoqIFx1NEUzQlx1NEVCQSBRUSBcdTUzRjdcdUZGMUFcdTRFM0JcdTRFQkFcdTc5QzFcdTgwNEFcdTYwNTJcdThCRkJcdTUxOTlcdTMwMDFcdTRFMERcdTg0M0QgYWNjZXNzLmpzb25cdTMwMDJcbiAgICogIFx1NEYyMFx1NTFGRFx1NjU3MFx1NjVGNlx1NkJDRlx1NkIyMVx1NzNCMFx1NTNENlx1RkYwOFx1OTc2Mlx1Njc3Rlx1NjUzOVx1NTNGN1x1NTQwRVx1N0FDQlx1NTM3M1x1NzUxRlx1NjU0OFx1RkYwOVx1MzAwMiAqL1xuICBvd25lclVpbjogc3RyaW5nIHwgKCgpID0+IHN0cmluZylcbiAgLyoqIFx1NjczQVx1NTY2OFx1NEVCQSBRUSBcdTUzRjdcdUZGMUFcdTc4NkNcdThGQzdcdTZFRTRcdTgxRUFcdTUzRDFcdTZEODhcdTYwNkZcdTMwMDFcdTUyMjRcdTVCOUEgYXRCb3RcdTMwMDIgKi9cbiAgc2VsZlVpbjogc3RyaW5nXG4gIC8qKiBcdTUzRDZcdTVGNTNcdTUyNERcdTY1RjZcdTUyM0JcdUZGMENcdTlFRDhcdThCQTQgRGF0ZS5ub3dcdUZGMUJcdTZENEJcdThCRDVcdTZDRThcdTUxNjVcdTUwNDdcdTY1RjZcdTk0OUZcdTMwMDIgKi9cbiAgbm93PzogKCkgPT4gbnVtYmVyXG4gIC8qKiBcdTY1RTVcdTVGRDdcdTUxRkFcdTUzRTNcdTMwMDIgKi9cbiAgbG9nPzogTG9nU2lua1xuICAvKiogXHU2MkM5XHU0RTAwXHU5ODc1XHU1Mzg2XHU1M0YyXHVGRjFCXHU4RkRFXHU2M0E1XHU1QzQyXHU2M0E1XHU1OTdEXHU1NDBFXHU3NTMxXHU4OEM1XHU5MTREXHU1QzQyXHU2Q0U4XHU1MTY1XHVGRjBDXHU0RTBEXHU0RjIwXHU2NUY2XHU1NkRFXHU4ODY1XHU1M0VBXHU4QkIwXHU2NUU1XHU1RkQ3XHUzMDAyICovXG4gIGZldGNoPzogKGNoYXRJZDogc3RyaW5nLCBwYWdlOiB7IHNlcT86IG51bWJlcjsgY291bnQ6IG51bWJlciB9KSA9PiBQcm9taXNlPEhpc3RvcnlNc2dbXT5cbiAgLyoqIFx1NkJDRlx1NzlDRFx1NTZERVx1ODg2NVx1NTM5Rlx1NTZFMFx1NzY4NFx1NkIyMVx1NjU3MFx1NEUwQVx1OTY1MFx1RkYwQ1x1OUVEOFx1OEJBNCA1MDAgLyAyMDAgLyA1MFx1MzAwMiAqL1xuICBsaW1pdHM/OiBSZWNvcmQ8QmFja2ZpbGxSZWFzb24sIG51bWJlcj5cbiAgLyoqIFx1NTM1NVx1OTg3NVx1Njc2MVx1NjU3MFx1RkYwQ1x1OUVEOFx1OEJBNCA1MFx1MzAwMiAqL1xuICBwYWdlU2l6ZT86IG51bWJlclxuICAvKiogXHU3NkY4XHU5MEJCXHU0RTI0XHU2QjIxXHU4QkY3XHU2QzQyXHU0RTRCXHU5NUY0XHU3Njg0XHU3QjQ5XHU1Rjg1XHVGRjBDXHU5RUQ4XHU4QkE0IDUwMG1zXHUzMDAyICovXG4gIHJlcXVlc3RJbnRlcnZhbE1zPzogbnVtYmVyXG4gIC8qKiBcdTdCNDlcdTVGODVcdTVCOUVcdTczQjBcdUZGMUJcdTZENEJcdThCRDVcdTZDRThcdTUxNjVcdTMwMENcdTUzRUFcdTYzQThcdThGREJcdTUwNDdcdTY1RjZcdTk0OUZcdTMwMERcdTc2ODRcdTcyNDhcdTY3MkNcdTMwMDIgKi9cbiAgc2xlZXA/OiAobXM6IG51bWJlcikgPT4gUHJvbWlzZTx2b2lkPlxuICAvKiogXHU4NDNEXHU3NkQ4XHU1NDBFXHU3Njg0XHU1MjA2XHU1M0QxXHU1MUZBXHU1M0UzXHVGRjA4U2lnbmFsIC8gXHU0RjFBXHU4QkREXHU4REVGXHU3NTMxXHU3Njg0XHU2MzAyXHU3MEI5XHVGRjA5XHVGRjFCXHU5RUQ4XHU4QkE0XHU0RUMwXHU0RTQ4XHU5MEZEXHU0RTBEXHU1MDVBXHUzMDAyICovXG4gIGRpc3BhdGNoPzogKHJlYzogRmVlZFJlY29yZCkgPT4gdm9pZFxufVxuXG4vKiogXHU4RkQwXHU4ODRDXHU2NUY2XHU1MUZBXHU1M0UzXHVGRjFBXHU4REVGXHU3NTMxXHU0RTBFXHU5NzYyXHU2NzdGXHU1M0VBXHU4QkE0XHU4RkQ5XHU0RTAwXHU1QzQyXHUzMDAyICovXG5leHBvcnQgaW50ZXJmYWNlIEZlZWRSdW50aW1lIHtcbiAgLyoqIFx1Njc0M1x1OTY1MFx1NzBFRFx1ODg2OFx1MzAwMiAqL1xuICBhY2Nlc3M6IEFjY2Vzc1N0b3JlXG4gIC8qKiBcdTZEODhcdTYwNkZcdTVCNThcdTUwQThcdTMwMDIgKi9cbiAgZmVlZDogRmVlZFxuICAvKiogXHU2RTM4XHU2ODA3XHUzMDAyICovXG4gIGN1cnNvcnM6IEN1cnNvclN0b3JlXG4gIC8qKiBcdTdGM0FcdTUzRTNcdTMwMDIgKi9cbiAgZ2FwczogR2FwU3RvcmVcbiAgLyoqIFx1NjU0Rlx1NjExRlx1NTJBOFx1NEY1Q1x1NzU1OVx1NzVENVx1MzAwMiAqL1xuICBhdWRpdDogQXVkaXRTdG9yZVxuICAvKiogXHU1NkRFXHU4ODY1XHU5NjFGXHU1MjE3XHUzMDAyICovXG4gIGJhY2tmaWxsOiBCYWNrZmlsbFdvcmtlclxuICAvKiogXHU0RThCXHU0RUY2XHU1MTY1XHU1M0UzXHVGRjA4XHU4RkRFXHU2M0E1XHU1QzQyXHU2M0E1XHU0RTBBXHU1NDBFXHU3NTMxXHU1QjgzXHU1NTgyXHU0RThCXHU0RUY2XHVGRjA5XHUzMDAyICovXG4gIGluZ3Jlc3M6IEluZ3Jlc3NcbiAgLyoqIFx1NjM5Mlx1NEUwMFx1NkIyMSByZXN0YXJ0IFx1NTZERVx1ODg2NVx1RkYwOFx1NEUzQlx1NEVCQVx1NzlDMVx1ODA0QSArIFx1NURGMlx1NjM4OFx1Njc0M1x1NEYxQVx1OEJERFx1RkYwOVx1RkYwQ1x1ODg2NVx1NEUwQSBEU0ggXHU1MTczXHU5NUVEXHU2NzFGXHU5NUY0XHU3Njg0XHU2RDg4XHU2MDZGXHVGRjFCXHU1M0VGXHU5MUNEXHU1OTBEXHU4QzAzXHU3NTI4XHVGRjBDXHU1RTQyXHU3QjQ5XHU5NzYwIGZlZWQgXHU0RTBFXHU2RTM4XHU2ODA3XHUzMDAyICovXG4gIHN0YXJ0KCk6IHZvaWRcbiAgLyoqIFx1NUI5RVx1NjVGNlx1OEZERVx1NjNBNVx1NjVBRFx1N0VCRlx1NTQwRVx1OTFDRFx1NjVCMFx1OEZERVx1NEUwQVx1RkYwOGZyb21cdTIxOTJ0byBcdTdBOTdcdTUzRTNcdTZDQTFcdTU3MjhcdTY1MzZcdUZGMDlcdUZGMUFcdTdFRDlcdTYzODhcdTY3NDNcdTRGMUFcdThCRERcdThCQjBcdTdGM0FcdTUzRTNcdTVFNzZcdTYzOTIgcmVjb25uZWN0IFx1NTZERVx1ODg2NVx1MzAwMiAqL1xuICBub3RlRGlzY29ubmVjdChmcm9tOiBudW1iZXIsIHRvOiBudW1iZXIpOiB2b2lkXG4gIC8qKiBcdTY1MzlcdThCRkIgLyBcdTUxOTlcdTY3NDNcdTk2NTBcdUZGMUJcdTYzODhcdTRFODhcdThCRkJcdTY3NDNcdTk2NTBcdTRFMTRcdTc3MUZcdTc2ODRcdTUzRDhcdTY2RjRcdTY1RjZcdTgxRUFcdTUyQThcdTYzOTJcdTU2REVcdTg4NjVcdTMwMDIgKi9cbiAgc2V0QWNjZXNzKGNoYXRJZDogc3RyaW5nLCBwYXRjaDogeyByZWFkPzogYm9vbGVhbjsgd3JpdGU/OiBib29sZWFuIH0pOiBBY2Nlc3NDaGFuZ2VcbiAgLyoqIFx1NTNENlx1NTZERVx1ODg2NVx1OEZEQlx1NUVBNlx1NUZFQlx1NzE2N1x1RkYwOFx1OTc2Mlx1Njc3Rlx1OEY2RVx1OEJFMlx1RkYwOVx1MzAwMiAqL1xuICBiYWNrZmlsbFN0YXRlKCk6IEJhY2tmaWxsVmlld1xuICAvKiogXHU2MzA5XHU0RjFBXHU4QkREXHU2RTA1XHU5NjY0XHU2RDg4XHU2MDZGXHUzMDAxXHU2RTM4XHU2ODA3XHUzMDAxXHU3RjNBXHU1M0UzXHU1RTc2XHU3NTU5XHU3NUQ1XHUzMDAyICovXG4gIHJlbW92ZUNoYXQoY2hhdElkOiBzdHJpbmcsIHZpYT86IHN0cmluZyk6IFByb21pc2U8UmVtb3ZlUmVzdWx0PlxuICAvKiogXHU3QjQ5XHU1NkRFXHU4ODY1XHU5NjFGXHU1MjE3XHU4REQxXHU1QjhDXHVGRjA4XHU2RDRCXHU4QkQ1XHU0RTBFXHU1Mzc4XHU4RjdEXHU2NUY2XHU3NTI4XHVGRjA5XHUzMDAyICovXG4gIGlkbGUoKTogUHJvbWlzZTx2b2lkPlxuICAvKiogXHU1RjNBXHU1MjM2IGZsdXNoIFx1NUU3Nlx1NTA1Q1x1NUI5QVx1NjVGNlx1NTY2OFx1RkYwOFx1NjMwMlx1NUJCRlx1NEUzQlx1NzUxRlx1NTQ3RFx1NTQ2OFx1NjcxRlx1RkYwOVx1MzAwMiAqL1xuICBjbG9zZSgpOiBQcm9taXNlPHZvaWQ+XG59XG5cbi8qKiBcdTU2REVcdTg4NjVcdTRFMEFcdTk2NTBcdTlFRDhcdThCQTRcdTUwM0NcdUZGMUFcdTk5OTZcdTZCMjFcdTYzODhcdTRFODggLyBcdTVGMDBcdTY3M0FcdTg4NjVcdTlGNTAgLyBcdTkxQ0RcdThGREVcdTg4NjVcdTlGNTBcdTMwMDIgKi9cbmNvbnN0IERFRkFVTFRfTElNSVRTOiBSZWNvcmQ8QmFja2ZpbGxSZWFzb24sIG51bWJlcj4gPSB7IGdyYW50OiA1MDAsIHJlc3RhcnQ6IDIwMCwgcmVjb25uZWN0OiA1MCB9XG5cbi8qKlxuICogXHU2Nzg0XHU5MDIwXHU4RkQwXHU4ODRDXHU2NUY2XHVGRjFBXHU2MjQwXHU2NzA5IHN0b3JlIFx1NTE3MVx1NzUyOFx1NEUwMFx1NEUyQVx1NjU3MFx1NjM2RVx1NzZFRVx1NUY1NVx1NEUwRVx1NjVGNlx1OTQ5Rlx1MzAwMlxuICogQHBhcmFtIG9wdGlvbnMgXHU4OUMxIEZlZWRSdW50aW1lT3B0aW9uc1x1MzAwMlxuICogQHJldHVybnMgXHU4RkQwXHU4ODRDXHU2NUY2XHU1MUZBXHU1M0UzXHUzMDAyXG4gKi9cbmV4cG9ydCBmdW5jdGlvbiBjcmVhdGVGZWVkUnVudGltZShvcHRpb25zOiBGZWVkUnVudGltZU9wdGlvbnMpOiBGZWVkUnVudGltZSB7XG4gIGNvbnN0IG5vdyA9IG9wdGlvbnMubm93ID8/IERhdGUubm93XG4gIGNvbnN0IGxvZyA9IG9wdGlvbnMubG9nXG4gIGNvbnN0IGRpciA9IG9wdGlvbnMuZGF0YURpciA/PyBsdW1hRGF0YURpcigpXG5cbiAgY29uc3QgYWNjZXNzID0gY3JlYXRlQWNjZXNzU3RvcmUoeyBkYXRhRGlyOiBkaXIsIG93bmVyVWluOiBvcHRpb25zLm93bmVyVWluLCBub3csIGxvZyB9KVxuICBjb25zdCBmZWVkID0gb3BlbkZlZWQoeyBkYXRhRGlyOiBkaXIsIG5vdywgbG9nIH0pXG4gIGNvbnN0IGN1cnNvcnMgPSBvcGVuQ3Vyc29ycyh7IGRhdGFEaXI6IGRpciwgbG9nIH0pXG4gIGNvbnN0IGdhcHMgPSBvcGVuR2Fwcyh7IGRhdGFEaXI6IGRpciwgbG9nIH0pXG4gIGNvbnN0IGF1ZGl0ID0gY3JlYXRlQXVkaXQoeyBkYXRhRGlyOiBkaXIsIG5vdywgbG9nIH0pXG5cbiAgLyoqIFx1NkI2M1x1NTcyOFx1OEREMVx1NzY4NFx1NEYxQVx1OEJERFx1OEZEQlx1NUVBNlx1RkYxQlx1N0E3QVx1OTVGMlx1NjVGNlx1NEUzQSBudWxsXHUzMDAyICovXG4gIGxldCBjdXJyZW50OiB7IGNoYXRJZDogc3RyaW5nOyBkb25lOiBudW1iZXI7IHRvdGFsOiBudW1iZXIgfSB8IG51bGwgPSBudWxsXG4gIC8qKiBcdTVERjJcdTUxNjVcdTk2MUZcdTRGNDZcdThGRDhcdTZDQTFcdThERDFcdTVCOENcdTc2ODRcdTRGNUNcdTRFMUFcdTY1NzBcdTMwMDIgKi9cbiAgbGV0IHBlbmRpbmcgPSAwXG4gIC8qKiBcdTY3MDBcdThGRDFcdTRFMDBcdTZCMjFcdTU2REVcdTg4NjVcdTVCOENcdTYyMTBcdTc2ODRcdTRGMUFcdThCRERcdTMwMDIgKi9cbiAgbGV0IGxhc3Q6IHsgY2hhdElkOiBzdHJpbmc7IGF0OiBudW1iZXIgfSB8IG51bGwgPSBudWxsXG5cbiAgY29uc3QgYmFja2ZpbGwgPSBjcmVhdGVCYWNrZmlsbFdvcmtlcih7XG4gICAgZmVlZCxcbiAgICBjdXJzb3JzLFxuICAgIGdhcHMsXG4gICAgZmV0Y2g6XG4gICAgICBvcHRpb25zLmZldGNoID8/XG4gICAgICAoYXN5bmMgKCkgPT4ge1xuICAgICAgICB0aHJvdyBuZXcgRXJyb3IoJ09uZUJvdCBcdTdGNTFcdTUxNzNcdThGRDhcdTZDQTFcdTYzQTVcdTUxNjVcdUZGMENcdTU2REVcdTg4NjVcdTY2ODJcdTRFMERcdTUzRUZcdTc1MjgnKVxuICAgICAgfSksXG4gICAgbGltaXRzOiBvcHRpb25zLmxpbWl0cyA/PyBERUZBVUxUX0xJTUlUUyxcbiAgICBwYWdlU2l6ZTogb3B0aW9ucy5wYWdlU2l6ZSxcbiAgICByZXF1ZXN0SW50ZXJ2YWxNczogb3B0aW9ucy5yZXF1ZXN0SW50ZXJ2YWxNcyxcbiAgICBzbGVlcDogb3B0aW9ucy5zbGVlcCxcbiAgICBub3csXG4gICAgc2VsZlVpbjogb3B0aW9ucy5zZWxmVWluLFxuICAgIGxvZyxcbiAgfSlcblxuICBiYWNrZmlsbC5vblByb2dyZXNzKChwcm9ncmVzczogQmFja2ZpbGxQcm9ncmVzcyk6IHZvaWQgPT4ge1xuICAgIGN1cnJlbnQgPSB7IGNoYXRJZDogcHJvZ3Jlc3MuY2hhdElkLCBkb25lOiBwcm9ncmVzcy5kb25lLCB0b3RhbDogcHJvZ3Jlc3MudG90YWwgfVxuICB9KVxuICBiYWNrZmlsbC5vbkRvbmUoKGRvbmUpOiB2b2lkID0+IHtcbiAgICBwZW5kaW5nID0gTWF0aC5tYXgoMCwgcGVuZGluZyAtIDEpXG4gICAgaWYgKGN1cnJlbnQ/LmNoYXRJZCA9PT0gZG9uZS5jaGF0SWQpIGN1cnJlbnQgPSBudWxsXG4gICAgbGFzdCA9IHsgY2hhdElkOiBkb25lLmNoYXRJZCwgYXQ6IG5vdygpIH1cbiAgfSlcblxuICBjb25zdCBpbmdyZXNzID0gY3JlYXRlSW5ncmVzcyh7XG4gICAgYWNjZXNzLFxuICAgIGZlZWQsXG4gICAgZGlzcGF0Y2g6IG9wdGlvbnMuZGlzcGF0Y2ggPz8gKCgpID0+IHt9KSxcbiAgICBzZWxmVWluOiBvcHRpb25zLnNlbGZVaW4sXG4gICAgbG9nLFxuICB9KVxuXG4gIC8qKlxuICAgKiBcdTYyOEFcdTRGMUFcdThCRERcdTYzOTJcdThGREJcdTU2REVcdTg4NjVcdTk2MUZcdTUyMTdcdUZGMENcdTVFNzZcdThCQjBcdThEMjZcdTdCNDlcdTVCODNcdTdFRDNcdTY3NUZcdTMwMDJcbiAgICogQHBhcmFtIGNoYXRJZCBcdTRGMUFcdThCREQgaWRcdTMwMDJcbiAgICogQHBhcmFtIHJlYXNvbiBcdTU2REVcdTg4NjVcdTUzOUZcdTU2RTBcdTMwMDJcbiAgICogQHJldHVybnMgXHU2NUUwXHUzMDAyXG4gICAqL1xuICBmdW5jdGlvbiBlbnF1ZXVlQmFja2ZpbGwoY2hhdElkOiBzdHJpbmcsIHJlYXNvbjogQmFja2ZpbGxSZWFzb24pOiB2b2lkIHtcbiAgICBwZW5kaW5nICs9IDFcbiAgICBiYWNrZmlsbC5lbnF1ZXVlKHsgY2hhdElkLCByZWFzb24gfSlcbiAgfVxuXG4gIC8qKlxuICAgKiBcdTUzRDZcdTY3RDBcdTRGMUFcdThCRERcdTc2ODRcdTVCOENcdTY1NzRcdTY3NDNcdTk2NTBcdUZGMUJcdTZDQTFcdTY3MDlcdThCQjBcdTVGNTVcdTY1RjZcdTYzMDlcdTlFRDhcdThCQTRcdTUwM0MgKyBcdTVGNTNcdTRFMEJcdTVGMDBcdTUxNzNcdTYyRkNcdTRFMDBcdTY4M0NcdTMwMDJcbiAgICogQHBhcmFtIGNoYXRJZCBcdTRGMUFcdThCREQgaWRcdTMwMDJcbiAgICogQHJldHVybnMgXHU2NzQzXHU5NjUwXHU4QkIwXHU1RjU1XHUzMDAyXG4gICAqL1xuICBmdW5jdGlvbiBwZXJtc09mKGNoYXRJZDogc3RyaW5nKTogQ2hhdFBlcm1zIHtcbiAgICBjb25zdCBmb3VuZCA9IGFjY2Vzcy5saXN0KCkuZmluZCgoaXRlbSkgPT4gaXRlbS5jaGF0SWQgPT09IGNoYXRJZClcbiAgICBpZiAoZm91bmQpIHtcbiAgICAgIHJldHVybiB7XG4gICAgICAgIHJlYWQ6IGZvdW5kLnJlYWQsXG4gICAgICAgIHdyaXRlOiBmb3VuZC53cml0ZSxcbiAgICAgICAgcmVhZEdyYW50ZWRBdDogZm91bmQucmVhZEdyYW50ZWRBdCxcbiAgICAgICAgd3JpdGVHcmFudGVkQXQ6IGZvdW5kLndyaXRlR3JhbnRlZEF0LFxuICAgICAgICByZXZva2VkUmVhZEF0OiBmb3VuZC5yZXZva2VkUmVhZEF0LFxuICAgICAgICByZXZva2VkV3JpdGVBdDogZm91bmQucmV2b2tlZFdyaXRlQXQsXG4gICAgICB9XG4gICAgfVxuICAgIHJldHVybiB7XG4gICAgICByZWFkOiBhY2Nlc3MuY2FuUmVhZChjaGF0SWQpLFxuICAgICAgd3JpdGU6IGFjY2Vzcy5jYW5Xcml0ZShjaGF0SWQpLFxuICAgICAgcmVhZEdyYW50ZWRBdDogbnVsbCxcbiAgICAgIHdyaXRlR3JhbnRlZEF0OiBudWxsLFxuICAgICAgcmV2b2tlZFJlYWRBdDogbnVsbCxcbiAgICAgIHJldm9rZWRXcml0ZUF0OiBudWxsLFxuICAgIH1cbiAgfVxuXG4gIHJldHVybiB7XG4gICAgYWNjZXNzLFxuICAgIGZlZWQsXG4gICAgY3Vyc29ycyxcbiAgICBnYXBzLFxuICAgIGF1ZGl0LFxuICAgIGJhY2tmaWxsLFxuICAgIGluZ3Jlc3MsXG5cbiAgICBzdGFydCgpOiB2b2lkIHtcbiAgICAgIC8vIFx1NEUzQlx1NEVCQVx1NzlDMVx1ODA0QVx1NEUwRFx1NTcyOCBhY2Nlc3MubGlzdCgpIFx1OTFDQ1x1RkYwOFx1NjA1Mlx1OEJGQlx1NTE5OVx1MzAwMVx1NEUwRFx1ODQzRFx1NzZEOFx1RkYwOVx1RkYwQ1x1ODk4MVx1NTM1NVx1NzJFQ1x1NTJBMFx1OEZEQlx1Njc2NVxuICAgICAgY29uc3QgY2hhdHMgPSBuZXcgU2V0PHN0cmluZz4oKVxuICAgICAgY29uc3Qgb3duZXIgPSBhY2Nlc3Mub3duZXJDaGF0SWQoKVxuICAgICAgaWYgKG93bmVyICE9PSAnJykgY2hhdHMuYWRkKG93bmVyKVxuICAgICAgZm9yIChjb25zdCBpdGVtIG9mIGFjY2Vzcy5saXN0KCkpIGlmIChpdGVtLnJlYWQpIGNoYXRzLmFkZChpdGVtLmNoYXRJZClcbiAgICAgIGZvciAoY29uc3QgY2hhdElkIG9mIGNoYXRzKSBlbnF1ZXVlQmFja2ZpbGwoY2hhdElkLCAncmVzdGFydCcpXG4gICAgICBpZiAoY2hhdHMuc2l6ZSA+IDApIGxvZz8uaW5mbyhgXHU1NDJGXHU1MkE4XHU1NkRFXHU4ODY1XHVGRjFBJHtjaGF0cy5zaXplfSBcdTRFMkFcdTRGMUFcdThCRERcdUZGMDhcdTU0MkJcdTRFM0JcdTRFQkFcdTc5QzFcdTgwNEFcdUZGMDlgKVxuICAgIH0sXG5cbiAgICBub3RlRGlzY29ubmVjdChmcm9tOiBudW1iZXIsIHRvOiBudW1iZXIpOiB2b2lkIHtcbiAgICAgIC8vIFx1NTNFQVx1NjcwOVx1NjM4OFx1Njc0M1x1NEYxQVx1OEJERFx1NjI0RFx1NTNFRlx1ODBGRFx1NEUyMlx1NUI5RVx1NjVGNlx1NkQ4OFx1NjA2Rlx1RkYwQ1x1N0YzQVx1NTNFM1x1NEU1Rlx1NUMzMVx1NTNFQVx1NEUzQVx1NUI4M1x1NEVFQ1x1OEJCMFxuICAgICAgY29uc3QgY2hhdHMgPSBuZXcgU2V0PHN0cmluZz4oKVxuICAgICAgY29uc3Qgb3duZXIgPSBhY2Nlc3Mub3duZXJDaGF0SWQoKVxuICAgICAgaWYgKG93bmVyICE9PSAnJykgY2hhdHMuYWRkKG93bmVyKVxuICAgICAgZm9yIChjb25zdCBpdGVtIG9mIGFjY2Vzcy5saXN0KCkpIGlmIChpdGVtLnJlYWQpIGNoYXRzLmFkZChpdGVtLmNoYXRJZClcbiAgICAgIGlmIChjaGF0cy5zaXplID09PSAwKSByZXR1cm5cbiAgICAgIGZvciAoY29uc3QgY2hhdElkIG9mIGNoYXRzKSB7XG4gICAgICAgIC8vIFx1NTE0OFx1OEJCMFx1N0YzQVx1NTNFM1x1NTE4RFx1NjM5Mlx1NTZERVx1ODg2NVx1RkYxQVx1NTZERVx1ODg2NVx1ODg2NVx1NUY5N1x1NEUwQVx1NzY4NFx1OTBFOFx1NTIwNlx1NEYxQVx1ODhBQlx1NUU0Mlx1N0I0OVx1N0QyMlx1NUYxNVx1NjMyMVx1NEY0Rlx1OTFDRFx1NTkwRFx1NTE2NVx1NUU5M1x1RkYwQ1x1ODg2NVx1NEUwRFx1NEUwQVx1NzY4NFx1NzU1OVx1Nzc0MFx1N0YzQVx1NTNFM1x1NTNFRlx1ODlFM1x1OTFDQVxuICAgICAgICBnYXBzLnJlY29yZCh7IGNoYXRJZCwgYXQ6IHRvLCByZWFzb246ICdcdThGREVcdTYzQTVcdTRFMkRcdTY1QUQnLCBmcm9tQXQ6IGZyb20sIHRvQXQ6IHRvLCBiZjogJ3JlY29ubmVjdCcgfSlcbiAgICAgICAgZW5xdWV1ZUJhY2tmaWxsKGNoYXRJZCwgJ3JlY29ubmVjdCcpXG4gICAgICB9XG4gICAgICBsb2c/LmluZm8oXG4gICAgICAgIHJlZGFjdChgXHU1QjlFXHU2NUY2XHU4RkRFXHU2M0E1XHU2NUFEXHU3RUJGICR7TWF0aC5yb3VuZCgodG8gLSBmcm9tKSAvIDEwMDApfSBcdTc5RDJcdTU0MEVcdTYwNjJcdTU5MERcdUZGMUEke2NoYXRzLnNpemV9IFx1NEUyQVx1NEYxQVx1OEJERFx1OEJCMFx1N0YzQVx1NTNFM1x1NUU3Nlx1NjM5Mlx1OTFDRFx1OEZERVx1NTZERVx1ODg2NWApLFxuICAgICAgKVxuICAgIH0sXG5cbiAgICBzZXRBY2Nlc3MoY2hhdElkOiBzdHJpbmcsIHBhdGNoOiB7IHJlYWQ/OiBib29sZWFuOyB3cml0ZT86IGJvb2xlYW4gfSk6IEFjY2Vzc0NoYW5nZSB7XG4gICAgICBsZXQgY2hhbmdlZCA9IGZhbHNlXG4gICAgICBsZXQgYmFja2ZpbGxTdGFydGVkID0gZmFsc2VcbiAgICAgIGlmIChwYXRjaC5yZWFkID09PSB0cnVlKSB7XG4gICAgICAgIGNvbnN0IHJlc3VsdCA9IGFjY2Vzcy5ncmFudFJlYWQoY2hhdElkKVxuICAgICAgICBjaGFuZ2VkID0gY2hhbmdlZCB8fCByZXN1bHQuY2hhbmdlZFxuICAgICAgICBpZiAocmVzdWx0LmNoYW5nZWQpIHtcbiAgICAgICAgICBlbnF1ZXVlQmFja2ZpbGwoY2hhdElkLCAnZ3JhbnQnKVxuICAgICAgICAgIGJhY2tmaWxsU3RhcnRlZCA9IHRydWVcbiAgICAgICAgfVxuICAgICAgfSBlbHNlIGlmIChwYXRjaC5yZWFkID09PSBmYWxzZSkge1xuICAgICAgICBjaGFuZ2VkID0gYWNjZXNzLnJldm9rZVJlYWQoY2hhdElkKS5jaGFuZ2VkIHx8IGNoYW5nZWRcbiAgICAgIH1cbiAgICAgIGlmIChwYXRjaC53cml0ZSA9PT0gdHJ1ZSkgY2hhbmdlZCA9IGFjY2Vzcy5ncmFudFdyaXRlKGNoYXRJZCkuY2hhbmdlZCB8fCBjaGFuZ2VkXG4gICAgICBlbHNlIGlmIChwYXRjaC53cml0ZSA9PT0gZmFsc2UpIGNoYW5nZWQgPSBhY2Nlc3MucmV2b2tlV3JpdGUoY2hhdElkKS5jaGFuZ2VkIHx8IGNoYW5nZWRcblxuICAgICAgY29uc3QgcGVybXMgPSBwZXJtc09mKGNoYXRJZClcbiAgICAgIC8vIFx1NEYxQVx1OEJERCBpZCBcdTRFMERcdTY2MkZcdTY1NEZcdTYxMUZcdTUwM0NcdUZGMENcdTRGNDZcdTRFQ0RcdTdFREZcdTRFMDBcdThGQzcgcmVkYWN0XHVGRjBDXHU5MDdGXHU1MTREXHU1QzA2XHU2NzY1XHU2NUU1XHU1RkQ3XHU5MUNDXHU2REY3XHU4RkRCXHU1MjJCXHU3Njg0XHU1QjU3XHU2QkI1XG4gICAgICBsb2c/LmluZm8oXG4gICAgICAgIHJlZGFjdChcbiAgICAgICAgICBgXHU0RjFBXHU4QkREXHU2NzQzXHU5NjUwICR7Y2hhdElkfVx1RkYxQVx1OEJGQj0ke3Blcm1zLnJlYWQgPyAnXHU1RjAwJyA6ICdcdTUxNzMnfSBcdTUxOTk9JHtwZXJtcy53cml0ZSA/ICdcdTVGMDAnIDogJ1x1NTE3Myd9JHtjaGFuZ2VkID8gJ1x1RkYwOFx1NURGMlx1NTNEOFx1NjZGNFx1RkYwOScgOiAnXHVGRjA4XHU2NUUwXHU1M0Q4XHU1MzE2XHVGRjA5J31gLFxuICAgICAgICApLFxuICAgICAgKVxuICAgICAgcmV0dXJuIHsgY2hhdElkLCByZWFkOiBwZXJtcy5yZWFkLCB3cml0ZTogcGVybXMud3JpdGUsIGNoYW5nZWQsIGJhY2tmaWxsU3RhcnRlZCwgcGVybXMgfVxuICAgIH0sXG5cbiAgICBiYWNrZmlsbFN0YXRlKCk6IEJhY2tmaWxsVmlldyB7XG4gICAgICByZXR1cm4geyBjdXJyZW50LCBwZW5kaW5nLCBsYXN0IH1cbiAgICB9LFxuXG4gICAgYXN5bmMgcmVtb3ZlQ2hhdChjaGF0SWQ6IHN0cmluZywgdmlhID0gJ2FwaScpOiBQcm9taXNlPFJlbW92ZVJlc3VsdD4ge1xuICAgICAgY29uc3QgcmVtb3ZlZCA9IGF3YWl0IGZlZWQucmVtb3ZlQ2hhdChjaGF0SWQpXG4gICAgICBjb25zdCBjdXJzb3JzUmVtb3ZlZCA9IGN1cnNvcnMucmVtb3ZlKGNoYXRJZClcbiAgICAgIGNvbnN0IGdhcHNSZW1vdmVkID0gZ2Fwcy5jbGVhcihjaGF0SWQpXG4gICAgICBhdWRpdC5yZWNvcmQoeyBhY3Rpb246ICdmZWVkLnJlbW92ZScsIGNoYXRJZCwgcmVtb3ZlZCwgY3Vyc29yczogY3Vyc29yc1JlbW92ZWQsIGdhcHM6IGdhcHNSZW1vdmVkLCB2aWEgfSlcbiAgICAgIGxvZz8uaW5mbyhcbiAgICAgICAgcmVkYWN0KFxuICAgICAgICAgIGBcdTZFMDVcdTk2NjRcdTRGMUFcdThCRERcdTY1NzBcdTYzNkUgJHtjaGF0SWR9XHVGRjFBXHU2RDg4XHU2MDZGICR7cmVtb3ZlZH0gXHU2NzYxXHVGRjBDXHU2RTM4XHU2ODA3ICR7Y3Vyc29yc1JlbW92ZWQgPyAnXHU1REYyXHU1MjIwJyA6ICdcdTY1RTAnfVx1RkYwQ1x1N0YzQVx1NTNFMyAke2dhcHNSZW1vdmVkfSBcdTY3NjFgLFxuICAgICAgICApLFxuICAgICAgKVxuICAgICAgcmV0dXJuIHsgY2hhdElkLCByZW1vdmVkLCBjdXJzb3JzOiBjdXJzb3JzUmVtb3ZlZCwgZ2FwczogZ2Fwc1JlbW92ZWQgfVxuICAgIH0sXG5cbiAgICBhc3luYyBpZGxlKCk6IFByb21pc2U8dm9pZD4ge1xuICAgICAgYXdhaXQgYmFja2ZpbGwuaWRsZSgpXG4gICAgfSxcblxuICAgIGFzeW5jIGNsb3NlKCk6IFByb21pc2U8dm9pZD4ge1xuICAgICAgYXdhaXQgZmVlZC5jbG9zZSgpXG4gICAgfSxcbiAgfVxufVxuIiwgIi8vIEx1bWEgXHUwMEI3IFx1NUJCRlx1NEUzQlx1NTM0QVx1OEZCOVx1RkYwOERTSCBcdTYzRDJcdTRFRjZcdTUxNjVcdTUzRTNcdUZGMDlcclxuLy9cclxuLy8gXHU1M0VBXHU1MDVBXHU4OEM1XHU5MTREXHVGRjFBXHU1RUZBXHU2NUU1XHU1RkQ3XHU1NjY4IFx1MjE5MiBcdTVFRkFcdTYzQTdcdTUyMzZcdTk3NjIgXHUyMTkyIFx1NjMwMlx1OTc2Mlx1Njc3Rlx1OERFRlx1NzUzMSBcdTIxOTIgXHU2M0E1XHU2M0QyXHU0RUY2XHU3NTFGXHU1NDdEXHU1NDY4XHU2NzFGXHUzMDAyXHJcbi8vIFx1NTE3N1x1NEY1M1x1NTIwNlx1NUM0Mlx1RkYxQVxyXG4vLyAgIC0gaG9zdC9jb250cm9sLnRzXHVGRjFBXHU5MTREXHU3RjZFXHUzMDAxU25vd0x1bWEgXHU4RkRCXHU3QTBCXHU0RTBFXHU2M0E1XHU1MTY1XHUzMDAxXHU3MkI2XHU2MDAxXHU1RkVCXHU3MTY3XHVGRjA4XHU0RTBEXHU4QkE0IEhUVFBcdUZGMDlcclxuLy8gICAtIGhvc3Qvcm91dGVzLnRzXHVGRjFBL2x1bWEvYXBpLyogXHU3Njg0IEhUVFAgXHU4QkVEXHU0RTQ5XHVGRjA4XHU0RTBEXHU1MDVBXHU0RTFBXHU1MkExXHU1MjI0XHU2NUFEXHVGRjA5XHJcbi8vICAgLSBvbmVib3Qvc25vd2x1bWEvXHVGRjFBU25vd0x1bWEgXHU2OEMwXHU2RDRCXHUzMDAxXHU2M0E3XHU1MjM2XHU1M0YwXHU1QkEyXHU2MjM3XHU3QUVGXHUzMDAxXHU4RkRCXHU3QTBCXHU3QkExXHU3NDA2XHJcbi8vICAgLSBvbmVib3QvZ2F0ZXdheS50c1x1RkYxQU9uZUJvdCBcdTRFOEJcdTRFRjZcdTYzQTVcdTUxNjVcdUZGMDhcdTZCNjNcdTU0MTEgV1MgKyBcdTY1QURcdTdFQkZcdTkxQ0RcdThGREVcdUZGMDlcclxuLy8gICAtIHN0b3JlL3J1bnRpbWUudHNcdUZGMUFcdTYxMUZcdTc3RTVcdTVDNDJcdThGRDBcdTg4NENcdTY1RjZcdUZGMDhcdTY3NDNcdTk2NTAgLyBmZWVkIC8gXHU1NkRFXHU4ODY1IC8gXHU0RThCXHU0RUY2XHU1MTY1XHU1M0UzXHVGRjA5XHJcbi8vICAgLSBwZXJjZXB0aW9uL1x1RkYxQVNpZ25hbCBcdTc1MUZcdTYyMTBcdUZGMDhmZWVkIFx1MjE5MiBcdTRGRTFcdTUzRjdcdUZGMDlcclxuLy8gICAtIGRlbGl2ZXJ5L1x1RkYxQVx1NTUyRlx1NEUwMFx1NjI5NVx1OTAxMlx1NTFGQVx1NTNFM1x1RkYwOFBvbGljeSAvIFx1NjAzQlx1NUYwMFx1NTE3MyAvIFx1ODBGRFx1NTI5QiAvIFx1OTY1MFx1OTg5MSAvIFx1NUJBMVx1OEJBMVx1RkYwOVxyXG4vLyBcdThGRDhcdTZDQTFcdTUwNUFcdTc2ODRcdUZGMUFcdTRGMUFcdThCREQgLyBcdThCQTJcdTk2MDUgLyBcdTRFRkJcdTUyQTEgLyBcdTVCQTFcdTYyNzlcdTU2REVcdThERUZcdUZGMDhcdTg5QzEgbWFya2Rvd24vXHU1MjA2XHU2QjY1XHU1QjlFXHU3M0IwXHU2NUI5XHU2ODQ4Lm1kIFx1N0IyQyAzIFx1NkI2NVx1OEQ3N1x1RkYwOVx1MzAwMlxyXG4vL1xyXG4vLyBcdTZDRThcdTYxMEZcdUZGMUFcdThGRDlcdTRFMkFcdTY1ODdcdTRFRjZcdTY2MkYgVHlwZVNjcmlwdCBcdTZFOTBcdTc4MDFcdUZGMENEU0ggXHU1QjlFXHU5NjQ1XHU1MkEwXHU4RjdEXHU3Njg0XHU2NjJGIHNjcmlwdHMvYnVpbGQtaG9zdC5tanMgXHU2MjUzXHU1MUZBXHU2NzY1XHU3Njg0IGRpc3QvaG9zdC5qc1x1MzAwMlxyXG4vLyBcdTY1MzlcdTVCOENcdTVGQzVcdTk4N0IgYG5wbSBydW4gYnVpbGQ6aG9zdGAgXHU1RTc2XHU5MUNEXHU1NDJGIERTSFx1MzAwMlxyXG5cclxuaW1wb3J0IHsgY3JlYXRlTG9nZ2VyIH0gZnJvbSAnLi9jb3JlL2xvZ2dlci5qcydcclxuaW1wb3J0IHsgY3JlYXRlQ29udHJvbCB9IGZyb20gJy4vaG9zdC9jb250cm9sLmpzJ1xyXG5pbXBvcnQgeyByZWdpc3RlclJvdXRlcyB9IGZyb20gJy4vaG9zdC9yb3V0ZXMuanMnXHJcbmltcG9ydCB7IGNyZWF0ZUV2ZW50Q2xpZW50IH0gZnJvbSAnLi9vbmVib3QvZ2F0ZXdheS5qcydcclxuaW1wb3J0IHsgZmV0Y2hGcmllbmRIaXN0b3J5LCBmZXRjaEdyb3VwSGlzdG9yeSB9IGZyb20gJy4vb25lYm90L2hpc3RvcnkuanMnXHJcbmltcG9ydCB7IGNyZWF0ZUZlZWRSdW50aW1lIH0gZnJvbSAnLi9zdG9yZS9ydW50aW1lLmpzJ1xyXG5pbXBvcnQgdHlwZSB7IEhvc3RDb250ZXh0IH0gZnJvbSAnLi90eXBlcy9ob3N0LWNvbnRleHQuanMnXHJcblxyXG4vKiogXHU2M0QyXHU0RUY2XHU1NDBEXHVGRjFBXHU0RTBFIGNvcmRpcy5wYXRjaC55bWwgXHU5MUNDXHU3Njg0IGlkIFx1NEUwMFx1ODFGNFx1RkYwQ1x1NjVFNVx1NUZEN1x1NTQ4Q1x1OTc2Mlx1Njc3Rlx1OTFDQ1x1OTBGRFx1NjMwOVx1OEZEOVx1NEUyQVx1NTQwRFx1NUI1N1x1NjI3RVx1NUI4M1x1MzAwMiAqL1xyXG5leHBvcnQgY29uc3QgbmFtZSA9ICdsdW1hJ1xyXG5cclxuLyoqIFx1OTcwMFx1ODk4MVx1NzY4NFx1NUJCRlx1NEUzQlx1NjcwRFx1NTJBMVx1RkYxQVx1OTc2Mlx1Njc3Rlx1NjNBNVx1NTNFM1x1ODk4MVx1NzUyOCB3ZWJTZXJ2ZXJcdUZGMUJcdTZDQTFcdTY3MDlcdTVCODNcdTVDMzFcdTUzRUFcdThERDFcdTU0MEVcdTUzRjBcdTc2ODQgU25vd0x1bWEgXHU3QkExXHU3NDA2XHUzMDAyICovXHJcbmV4cG9ydCBjb25zdCBpbmplY3QgPSBbJ3dlYlNlcnZlciddXHJcblxyXG4vKiogXHU5NzYyXHU2NzdGXHU2M0E1XHU1M0UzXHU1MjREXHU3RjAwXHVGRjBDXHU3RjUxXHU5ODc1XHU1MzRBXHU4RkI5XHU1MTk5XHU2QjdCXHU1NDBDXHU0RTAwXHU0RTJBXHU1MDNDXHUzMDAyICovXHJcbmNvbnN0IFBSRUZJWCA9ICcvbHVtYS9hcGknXHJcblxyXG4vKipcclxuICogXHU2M0QyXHU0RUY2XHU2MzAyXHU4RjdEXHU1MTY1XHU1M0UzXHVGRjBDXHU3NTMxIERTSCBcdTU3MjhcdTZGQzBcdTZEM0JcdThCRTVcdTYzRDJcdTRFRjZcdTY1RjZcdThDMDNcdTc1MjhcdTMwMDJcclxuICogQHBhcmFtIGN0eCBEU0ggXHU1QkJGXHU0RTNCXHU0RTBBXHU0RTBCXHU2NTg3XHVGRjA4XHU3NTI4XHU1MjMwXHU3Njg0XHU2NzBEXHU1MkExXHU4OUMxIHNyYy90eXBlcy9ob3N0LWNvbnRleHQudHNcdUZGMDlcdTMwMDJcclxuICovXHJcbmV4cG9ydCBmdW5jdGlvbiBhcHBseShjdHg6IEhvc3RDb250ZXh0KTogdm9pZCB7XHJcbiAgY29uc3QgbG9nZ2VyID0gY3JlYXRlTG9nZ2VyKHsgZHNoOiBjdHggfSlcclxuICBjb25zdCBsb2cgPSBsb2dnZXIuY2hpbGQoJ2NvcmUnKVxyXG4gIGNvbnN0IGNvbnRyb2wgPSBjcmVhdGVDb250cm9sKGxvZ2dlciwge1xyXG4gICAgLy8gXHU0RjFBXHU4QkREXHU1MTk5XHU2NzQzXHU5NjUwXHU3MEVEXHU4ODY4XHVGRjFBcnVudGltZSBcdTU3MjggY29udHJvbCBcdTRFNEJcdTU0MEVcdTUyMUJcdTVFRkFcdUZGMENcdThGRDlcdTkxQ0NcdTc1MjhcdTYwRjBcdTYwMjdcdTUzRDZcdTUwM0NcdTYzQTVcdTRFMEFcdUZGMDhcdTRFMEUgZW5kcG9pbnQgXHU1NDBDXHU2QjNFXHU2QTIxXHU1RjBGXHVGRjA5XHJcbiAgICBhY2Nlc3M6ICgpID0+IHJ1bnRpbWU/LmFjY2VzcyxcclxuICB9KVxyXG4gIC8vIFx1Njc0M1x1OTY1MCAvIFx1NUI1OFx1NTBBOCAvIFx1NTZERVx1ODg2NVx1NzY4NFx1OEZEMFx1ODg0Q1x1NjVGNlx1RkYxQlx1NjczQVx1NTY2OFx1NEVCQVx1NTNGN1x1NTNENlx1NUY1M1x1NTI0RFx1OTE0RFx1N0Y2RVx1NUZFQlx1NzE2N1x1RkYwOFx1NjUzOVx1NTNGN1x1NTQwRVx1OTc2MFx1OTFDRFx1NTQyRlx1OERERlx1OTY4Rlx1RkYwOVx1RkYwQ1xyXG4gIC8vIFx1NEUzQlx1NEVCQVx1NTNGN1x1NkJDRlx1NkIyMVx1NzNCMFx1NTNENlx1RkYwOFx1Njc0M1x1OTY1MFx1NzdFRFx1OERFRlx1NEUwRVx1NjI5NVx1OTAxMlx1NTIyNFx1NUI5QVx1N0FDQlx1NTM3M1x1OERERlx1OTY4Rlx1RkYwOVx1MzAwMlxyXG4gIGNvbnN0IHNldHRpbmdzID0gY29udHJvbC5jb25maWcoKS5jb25maWdcclxuICBjb25zdCBydW50aW1lID0gY3JlYXRlRmVlZFJ1bnRpbWUoe1xyXG4gICAgLy8gXHU0RTNCXHU0RUJBXHU1M0Y3XHU2QkNGXHU2QjIxXHU3M0IwXHU1M0Q2XHVGRjFBXHU5NzYyXHU2NzdGXHU2NTM5XHU1M0Y3XHU1NDBFXHU2NzQzXHU5NjUwXHU3N0VEXHU4REVGXHU0RTBFXHU1NkRFXHU4ODY1XHU3QUNCXHU1MzczXHU4RERGXHU5NjhGXHVGRjA4XHU0RTBFIFBvbGljeSBcdTcwRURcdTc1MUZcdTY1NDhcdTUzRTNcdTVGODRcdTRFMDBcdTgxRjRcdUZGMDlcclxuICAgIG93bmVyVWluOiAoKSA9PiBjb250cm9sLmNvbmZpZygpLmNvbmZpZy51c2VyUVEsXHJcbiAgICBzZWxmVWluOiBzZXR0aW5ncy5ib3RRUSxcclxuICAgIGxvZzogbG9nZ2VyLmNoaWxkKCdzdG9yZScpLFxyXG4gICAgLy8gXHU1NkRFXHU4ODY1XHU5NzYwXHU1QjgzXHU2MkM5XHU3RjUxXHU1MTczXHU1Mzg2XHU1M0YyXHVGRjFCXHU1NzMwXHU1NzQwXHU2QkNGXHU2QjIxXHU3M0IwXHU4QkZCXHVGRjBDXHU5NzYyXHU2NzdGXHU2NTM5XHU0RTg2XHU5MTREXHU3RjZFXHU0RTBCXHU0RTAwXHU4RjZFXHU4MUVBXHU1MkE4XHU3NTFGXHU2NTQ4XHJcbiAgICBmZXRjaDogYXN5bmMgKGNoYXRJZCwgcGFnZSkgPT4ge1xyXG4gICAgICBjb25zdCBlbmRwb2ludCA9IGNvbnRyb2wuZW5kcG9pbnQoKVxyXG4gICAgICBpZiAoY2hhdElkLnN0YXJ0c1dpdGgoJ2dyb3VwOicpKSB7XHJcbiAgICAgICAgcmV0dXJuIGZldGNoR3JvdXBIaXN0b3J5KGVuZHBvaW50LCBjaGF0SWQuc2xpY2UoJ2dyb3VwOicubGVuZ3RoKSwgeyBzZXE6IHBhZ2Uuc2VxLCBjb3VudDogcGFnZS5jb3VudCB9KVxyXG4gICAgICB9XHJcbiAgICAgIGlmIChjaGF0SWQuc3RhcnRzV2l0aCgncHJpdmF0ZTonKSkge1xyXG4gICAgICAgIHJldHVybiBmZXRjaEZyaWVuZEhpc3RvcnkoZW5kcG9pbnQsIGNoYXRJZC5zbGljZSgncHJpdmF0ZTonLmxlbmd0aCksIHtcclxuICAgICAgICAgIHNlcTogcGFnZS5zZXEsXHJcbiAgICAgICAgICBjb3VudDogcGFnZS5jb3VudCxcclxuICAgICAgICB9KVxyXG4gICAgICB9XHJcbiAgICAgIHRocm93IG5ldyBFcnJvcihgXHU0RjFBXHU4QkREIGlkIFx1NEUwRFx1NTQwOFx1NkNENVx1RkYxQSR7Y2hhdElkfWApXHJcbiAgICB9LFxyXG4gIH0pXHJcblxyXG4gIGNvbnN0IHdlYlNlcnZlciA9IGN0eC53ZWJTZXJ2ZXJcclxuICBpZiAoIXdlYlNlcnZlcikge1xyXG4gICAgbG9nLndhcm4oJ1x1NUJCRlx1NEUzQlx1NkNBMVx1NjcwOSB3ZWJTZXJ2ZXIgXHU2NzBEXHU1MkExXHVGRjBDXHU5NzYyXHU2NzdGXHU2M0E1XHU1M0UzXHU0RTBEXHU2Q0U4XHU1MThDXHVGRjA4XHU1NDBFXHU1M0YwXHU3Njg0IFNub3dMdW1hIFx1N0JBMVx1NzQwNlx1NzE2N1x1NUUzOFx1RkYwOScpXHJcbiAgfSBlbHNlIHtcclxuICAgIHJlZ2lzdGVyUm91dGVzKHtcclxuICAgICAgd2ViU2VydmVyLFxyXG4gICAgICBlZmZlY3Q6IChpbnN0YWxsLCBsYWJlbCkgPT4gY3R4LmVmZmVjdChpbnN0YWxsLCBsYWJlbCksXHJcbiAgICAgIHByZWZpeDogUFJFRklYLFxyXG4gICAgICBjb250cm9sLFxyXG4gICAgICBydW50aW1lLFxyXG4gICAgfSlcclxuICB9XHJcblxyXG4gIC8vIE9uZUJvdCBcdTRFOEJcdTRFRjZcdTYzQTVcdTUxNjVcdUZGMDhcdTUyMDZcdTZCNjVcdTVCOUVcdTczQjBcdTY1QjlcdTY4NDhcdTdCMkMgMCBcdTZCNjVcdUZGMDlcdUZGMUFcdThGREUgU25vd0x1bWEgXHU3Njg0XHU2QjYzXHU1NDExIFdTIFx1NjUzNlx1NTE2OFx1OTFDRlx1NEU4Qlx1NEVGNlx1MzAwMlxyXG4gIC8vIFx1NTczMFx1NTc0MFx1NkJDRlx1NkIyMVx1NUMxRFx1OEJENVx1OTBGRFx1NzNCMFx1OEJGQlx1RkYwQ1x1OTc2Mlx1Njc3Rlx1NjUzOVx1NEU4NiBTbm93THVtYSBcdTc2RUVcdTVGNTUgLyBcdTY3M0FcdTU2NjhcdTRFQkFcdTUzRjdcdTRFMEJcdTRFMDBcdThGNkVcdTgxRUFcdTUyQThcdTc1MUZcdTY1NDhcdTMwMDJcclxuICBjb25zdCBsaXZlID0gY3JlYXRlRXZlbnRDbGllbnQoe1xyXG4gICAgZW5kcG9pbnQ6ICgpID0+IGNvbnRyb2wuZW5kcG9pbnQoKSxcclxuICAgIGV4cGVjdFVpbjogc2V0dGluZ3MuYm90UVEsXHJcbiAgICBvbkV2ZW50OiAoZXYpID0+IHtcclxuICAgICAgLy8gbG9nLmRlYnVnKGByYXcgZXZlbnQ6ICR7ZXYucG9zdF90eXBlfSAke0pTT04uc3RyaW5naWZ5KGV2KS5zbGljZSgwLCAzMDApfWApXHJcbiAgICAgIHJ1bnRpbWUuaW5ncmVzcy5vbkV2ZW50KGV2KVxyXG4gICAgfSxcclxuICAgIC8vIFx1OEZERVx1NjNBNVx1NUMzMVx1N0VFQSArIFx1NzY3Qlx1NUY1NVx1NTNGN1x1NjgzOFx1NUJGOVx1OTAxQVx1OEZDN1x1RkYwOHNlbGZfaWQgXHU0RTBEXHU3QjI2XHU3Njg0XHU0RjFBXHU4OEFCXHU0RTIyXHU1RjAzXHU1RTc2XHU2NUFEXHU1RjAwXHVGRjA5XHUyMTkyIFx1NjM5Mlx1NEUwMFx1NkIyMSByZXN0YXJ0IFx1NTZERVx1ODg2NVx1RkYxQlxyXG4gICAgLy8gXHU0RTBBXHU5NzYyIFNub3dMdW1hIFx1NTQyRlx1NTJBOFx1NTQwRVx1OTBBM1x1Njc2MVx1NEVDRFx1NzEzNlx1NEZERFx1NzU1OVx1RkYxQVx1NkNBMVx1OTE0RCBXUyBcdTU3MzBcdTU3NDBcdTY1RjZcdTk3NjBcdTVCODNcdTUxNUNcdTVFOTVcclxuICAgIG9uUmVhZHk6ICgpID0+IHJ1bnRpbWUuc3RhcnQoKSxcclxuICAgIG9uUmVjb25uZWN0OiAoeyBmcm9tLCB0byB9KSA9PiBydW50aW1lLm5vdGVEaXNjb25uZWN0KGZyb20sIHRvKSxcclxuICAgIGxvZzogbG9nZ2VyLmNoaWxkKCdnYXRld2F5JyksXHJcbiAgfSlcclxuXHJcbiAgY3R4LmVmZmVjdChcclxuICAgICgpID0+ICgpID0+IHtcclxuICAgICAgLy8gXHU1Mzc4XHU4RjdEXHU1MzczIGZsdXNoXHVGRjBDXHU0RTBEXHU2MzAyIHByb2Nlc3Mub24oJ2V4aXQnKVxyXG4gICAgICB2b2lkIHJ1bnRpbWUuY2xvc2UoKVxyXG4gICAgfSxcclxuICAgICdsdW1hOiBcdTYxMUZcdTc3RTVcdTVDNDJcdTVCNThcdTUwQTgnLFxyXG4gIClcclxuXHJcbiAgY3R4LmVmZmVjdCgoKSA9PiB7XHJcbiAgICAvLyBcdTUyRkVcdTRFODZcdTMwMENcdTgxRUFcdTUyQThcdTU0MkZcdTUyQThcdTMwMERcdTVDMzFcdTYyOEEgU25vd0x1bWEgXHU2MkM5XHU4RDc3XHU2NzY1XHVGRjFCXHU4RDc3XHU2NzY1XHU0RTRCXHU1NDBFXHU1MThEXHU4ODY1XHU0RTAwXHU2QjIxXHU1Mzg2XHU1M0YyXHVGRjFBXHJcbiAgICAvLyBEU0ggXHU1MTczXHU5NUVEXHU2NzFGXHU5NUY0XHU3Njg0XHU2RDg4XHU2MDZGXHU4RkQ4XHU1NzI4XHU3RjUxXHU1MTczXHU5MUNDXHVGRjBDXHU1OTJBXHU2NUU5XHU2MkM5XHU0RjFBXHU4RkRFXHU0RTBEXHU0RTBBXHJcbiAgICB2b2lkIGNvbnRyb2wuc3RhcnQoKS50aGVuKCgpID0+IHJ1bnRpbWUuc3RhcnQoKSlcclxuICAgIHJldHVybiAoKSA9PiB7XHJcbiAgICAgIGNvbnRyb2wuc3RvcCgpXHJcbiAgICB9XHJcbiAgfSwgJ2x1bWE6IFNub3dMdW1hIFx1N0JBMVx1NzQwNicpXHJcblxyXG4gIGN0eC5lZmZlY3QoKCkgPT4ge1xyXG4gICAgLy8gXHU0RThCXHU0RUY2XHU1QkEyXHU2MjM3XHU3QUVGXHVGRjFBXHU4RkRFXHU2M0E1XHU1RkFBXHU3M0FGXHU4MUVBXHU1RTI2XHU5MUNEXHU4QkQ1XHU0RTBFXHU5MDAwXHU5MDdGXHVGRjBDU25vd0x1bWEgXHU2Q0ExXHU4RDc3XHU2NzY1XHU1QzMxXHU1MTQ4XHU3QTdBXHU4RjZDXHU5MUNEXHU2M0EyXHJcbiAgICBsaXZlLnN0YXJ0KClcclxuICAgIHJldHVybiAoKSA9PiB7XHJcbiAgICAgIHZvaWQgbGl2ZS5zdG9wKClcclxuICAgIH1cclxuICB9LCAnbHVtYTogT25lQm90IFx1NEU4Qlx1NEVGNlx1NjNBNVx1NTE2NScpXHJcbn1cclxuIl0sCiAgIm1hcHBpbmdzIjogIjtBQUtBLFNBQVMsZ0JBQWdCLGFBQWEsUUFBUSxVQUFVLGtCQUFrQjtBQUMxRSxTQUFTLFFBQUFBLGFBQVk7OztBQ0RyQixTQUFTLFlBQVksV0FBVyxjQUFjLFlBQVkscUJBQXFCO0FBQy9FLFNBQVMsZUFBZTtBQUN4QixTQUFTLFNBQVMsWUFBWTtBQVF2QixTQUFTLFVBQWtCO0FBQ2hDLFNBQU8sUUFBUSxJQUFJLFlBQVksS0FBSyxRQUFRLEdBQUcsTUFBTTtBQUN2RDtBQU9PLFNBQVMsV0FBVyxPQUF5QjtBQUNsRCxRQUFNLE9BQU8sUUFBUSxJQUFJLGlCQUFpQixLQUFLLFFBQVEsR0FBRyxnQkFBZ0IsTUFBTTtBQUNoRixTQUFPLEtBQUssTUFBTSxHQUFHLEtBQUs7QUFDNUI7QUFNTyxTQUFTLGFBQXFCO0FBQ25DLFNBQU8sUUFBUSxhQUFhO0FBQzlCO0FBT08sU0FBUyxVQUFVLE1BQXNCO0FBQzlDLFlBQVUsTUFBTSxFQUFFLFdBQVcsS0FBSyxDQUFDO0FBQ25DLFNBQU87QUFDVDtBQVFPLFNBQVMsU0FBWSxNQUFjLFVBQWdCO0FBQ3hELE1BQUk7QUFDRixRQUFJLE9BQU8sYUFBYSxNQUFNLE1BQU07QUFDcEMsUUFBSSxLQUFLLFdBQVcsQ0FBQyxNQUFNLE1BQVEsUUFBTyxLQUFLLE1BQU0sQ0FBQztBQUN0RCxXQUFPLEtBQUssTUFBTSxJQUFJO0FBQUEsRUFDeEIsUUFBUTtBQUNOLFdBQU87QUFBQSxFQUNUO0FBQ0Y7QUFRTyxTQUFTLFVBQVUsTUFBYyxPQUFzQjtBQUM1RCxZQUFVLFFBQVEsSUFBSSxDQUFDO0FBQ3ZCLFFBQU0sTUFBTSxHQUFHLElBQUksUUFBUSxRQUFRLEdBQUc7QUFDdEMsZ0JBQWMsS0FBSyxLQUFLLFVBQVUsT0FBTyxNQUFNLENBQUMsR0FBRyxNQUFNO0FBQ3pELGFBQVcsS0FBSyxJQUFJO0FBQ3RCOzs7QUN2RUEsSUFBTSxXQUFxRDtBQUFBO0FBQUEsRUFFekQsQ0FBQyw2RUFBNkUsT0FBTztBQUFBO0FBQUEsRUFFckYsQ0FBQyxrSUFBa0ksT0FBTztBQUFBO0FBQUEsRUFFMUksQ0FBQyxzQ0FBc0MsT0FBTztBQUFBO0FBQUEsRUFFOUMsQ0FBQyw4QkFBOEIsUUFBUTtBQUFBO0FBQUEsRUFFdkMsQ0FBQyw4Q0FBOEMsT0FBTztBQUN4RDtBQUdBLElBQU0sUUFBUSxvQkFBSSxJQUFZO0FBT3ZCLFNBQVMsZUFBZSxPQUFzQjtBQUNuRCxRQUFNLE9BQU8sT0FBTyxTQUFTLEVBQUU7QUFDL0IsTUFBSSxLQUFLLFVBQVUsRUFBRyxPQUFNLElBQUksSUFBSTtBQUN0QztBQU9PLFNBQVMsT0FBTyxNQUF1QjtBQUM1QyxNQUFJLE1BQU0sT0FBTyxRQUFRLEVBQUU7QUFDM0IsYUFBVyxTQUFTLE9BQU87QUFDekIsUUFBSSxTQUFTLElBQUksU0FBUyxLQUFLLEVBQUcsT0FBTSxJQUFJLE1BQU0sS0FBSyxFQUFFLEtBQUssS0FBSztBQUFBLEVBQ3JFO0FBQ0EsYUFBVyxDQUFDLElBQUksR0FBRyxLQUFLLFNBQVUsT0FBTSxJQUFJLFFBQVEsSUFBSSxHQUFHO0FBQzNELFNBQU87QUFDVDs7O0FGY0EsSUFBTSxZQUFZO0FBQ2xCLElBQU0sU0FBOEIsQ0FBQyxTQUFTLFFBQVEsUUFBUSxPQUFPO0FBT3JFLFNBQVMsT0FBTyxPQUF3QjtBQUN0QyxNQUFJLGlCQUFpQixNQUFPLFFBQU8sTUFBTTtBQUN6QyxNQUFJLE9BQU8sVUFBVSxTQUFVLFFBQU87QUFDdEMsTUFBSTtBQUNGLFdBQU8sS0FBSyxVQUFVLEtBQUs7QUFBQSxFQUM3QixRQUFRO0FBQ04sV0FBTyxPQUFPLEtBQUs7QUFBQSxFQUNyQjtBQUNGO0FBUU8sU0FBUyxhQUFhLFVBQXdELENBQUMsR0FBVztBQUMvRixRQUFNLGFBQWEsUUFBUSxjQUFjO0FBQ3pDLFFBQU0sT0FBbUIsQ0FBQztBQUMxQixNQUFJLGNBQWM7QUFNbEIsV0FBUyxVQUFnQjtBQUN2QixVQUFNLE1BQU0sS0FBSyxJQUFJO0FBQ3JCLFFBQUksTUFBTSxjQUFjLElBQUksS0FBVTtBQUN0QyxrQkFBYztBQUNkLFVBQU0sTUFBTSxVQUFVLFFBQVEsTUFBTSxDQUFDO0FBQ3JDLFFBQUk7QUFDRixpQkFBV0MsU0FBUSxZQUFZLEdBQUcsR0FBRztBQUNuQyxjQUFNLE9BQU9DLE1BQUssS0FBS0QsS0FBSTtBQUMzQixZQUFJLE1BQU0sU0FBUyxJQUFJLEVBQUUsVUFBVSxhQUFhLE1BQVcsWUFBVyxJQUFJO0FBQUEsTUFDNUU7QUFBQSxJQUNGLFFBQVE7QUFBQSxJQUVSO0FBQUEsRUFDRjtBQVNBLFdBQVMsTUFBTSxPQUFpQixNQUFjLFNBQTJCO0FBQ3ZFLFVBQU0sT0FBTyxPQUFPLE9BQU87QUFDM0IsVUFBTSxNQUFNLG9CQUFJLEtBQUs7QUFDckIsVUFBTSxNQUFNLENBQUMsTUFBc0IsT0FBTyxDQUFDLEVBQUUsU0FBUyxHQUFHLEdBQUc7QUFDNUQsVUFBTSxNQUFNLEdBQUcsSUFBSSxZQUFZLENBQUMsSUFBSSxJQUFJLElBQUksU0FBUyxJQUFJLENBQUMsQ0FBQyxJQUFJLElBQUksSUFBSSxRQUFRLENBQUMsQ0FBQztBQUNqRixVQUFNLE9BQU8sR0FBRyxJQUFJLElBQUksU0FBUyxDQUFDLENBQUMsSUFBSSxJQUFJLElBQUksV0FBVyxDQUFDLENBQUMsSUFBSSxJQUFJLElBQUksV0FBVyxDQUFDLENBQUM7QUFDckYsVUFBTSxRQUFrQixFQUFFLEdBQUcsSUFBSSxRQUFRLEdBQUcsTUFBTSxPQUFPLE1BQU0sS0FBSztBQUNwRSxTQUFLLEtBQUssS0FBSztBQUNmLFFBQUksS0FBSyxTQUFTLFVBQVcsTUFBSyxNQUFNO0FBQ3hDLFFBQUk7QUFDRixxQkFBZUMsTUFBSyxVQUFVLFFBQVEsTUFBTSxDQUFDLEdBQUcsUUFBUSxHQUFHLE1BQU0sR0FBRyxHQUFHLEdBQUcsSUFBSSxJQUFJLEtBQUssS0FBSyxNQUFNLElBQUksS0FBSyxJQUFJO0FBQUEsR0FBTSxNQUFNO0FBQUEsSUFDN0gsUUFBUTtBQUFBLElBRVI7QUFDQSxRQUFJO0FBQ0YsWUFBTSxPQUFPLFFBQVEsS0FBSztBQUMxQixZQUFNLE9BQU8sUUFBUSxJQUFJLE1BQU0sSUFBSTtBQUNuQyxVQUFJLFVBQVUsUUFBUyxPQUFNLFFBQVEsSUFBSTtBQUFBLGVBQ2hDLFVBQVUsT0FBUSxPQUFNLE9BQU8sSUFBSTtBQUFBLGVBQ25DLFVBQVUsT0FBUSxPQUFNLE9BQU8sSUFBSTtBQUFBLElBQzlDLFFBQVE7QUFBQSxJQUVSO0FBQ0EsWUFBUTtBQUNSLFdBQU87QUFBQSxFQUNUO0FBRUEsU0FBTztBQUFBLElBQ0wsTUFBTSxNQUF1QjtBQUMzQixZQUFNLE9BQU8sQ0FBQztBQUNkLGlCQUFXLFNBQVMsUUFBUTtBQUMxQixhQUFLLEtBQUssSUFBSSxJQUFJLFNBQTBCO0FBQzFDLGdCQUFNLE9BQU8sTUFBTSxLQUFLLElBQUksTUFBTSxFQUFFLEtBQUssR0FBRyxDQUFDO0FBQUEsUUFDL0M7QUFBQSxNQUNGO0FBQ0EsYUFBTztBQUFBLElBQ1Q7QUFBQSxJQUNBLE9BQU8sUUFBUSxLQUFpQjtBQUM5QixhQUFPLEtBQUssTUFBTSxDQUFDLEtBQUs7QUFBQSxJQUMxQjtBQUFBLElBQ0EsUUFBYztBQUNaLFdBQUssU0FBUztBQUNkLFVBQUk7QUFDRixlQUFPLFFBQVEsTUFBTSxHQUFHLEVBQUUsV0FBVyxNQUFNLE9BQU8sS0FBSyxDQUFDO0FBQUEsTUFDMUQsUUFBUTtBQUFBLE1BRVI7QUFBQSxJQUNGO0FBQUEsRUFDRjtBQUNGOzs7QUd4SkEsU0FBUyxTQUFBQyxjQUFhO0FBQ3RCLFNBQVMsVUFBQUMsZUFBYzs7O0FDeUJoQixJQUFNLGlCQUE2QjtBQUFBLEVBQ3hDLE9BQU87QUFBQSxFQUNQLFFBQVE7QUFBQSxFQUNSLFlBQVk7QUFBQSxFQUNaLFVBQVUsRUFBRSxLQUFLLElBQUksV0FBVyxPQUFPLFdBQVcsTUFBTSxlQUFlLElBQUksY0FBYyxNQUFNO0FBQ2pHO0FBT0EsU0FBUyxTQUFTLE9BQXdCO0FBQ3hDLFNBQU8sT0FBTyxVQUFVLFdBQVcsTUFBTSxLQUFLLElBQUk7QUFDcEQ7QUFRQSxTQUFTLFVBQVUsT0FBZ0IsVUFBNEI7QUFDN0QsU0FBTyxPQUFPLFVBQVUsWUFBWSxRQUFRO0FBQzlDO0FBUUEsU0FBUyxPQUFPLE9BQWdCLFVBQTBCO0FBQ3hELFFBQU0sU0FBUyxPQUFPLFVBQVUsV0FBVyxRQUFRLE9BQU8sVUFBVSxXQUFXLE9BQU8sS0FBSyxJQUFJLE9BQU87QUFDdEcsU0FBTyxPQUFPLFVBQVUsTUFBTSxLQUFLLFNBQVMsS0FBSyxTQUFTLFFBQVEsU0FBUztBQUM3RTtBQVFPLFNBQVMsZ0JBQWdCLEtBQTBCO0FBQ3hELFFBQU0sTUFBTyxPQUFPLE9BQU8sUUFBUSxXQUFXLE1BQU0sQ0FBQztBQUNyRCxRQUFNLFdBQVksSUFBSSxZQUFZLE9BQU8sSUFBSSxhQUFhLFdBQVcsSUFBSSxXQUFXLENBQUM7QUFDckYsUUFBTSxZQUFZLFVBQVUsU0FBUyxXQUFXLGVBQWUsU0FBUyxTQUFTO0FBQ2pGLFNBQU87QUFBQSxJQUNMLE9BQU8sU0FBUyxJQUFJLEtBQUs7QUFBQSxJQUN6QixRQUFRLFNBQVMsSUFBSSxNQUFNO0FBQUE7QUFBQSxJQUUzQixZQUFZLFlBQVksVUFBVSxJQUFJLFlBQVksZUFBZSxVQUFVLElBQUk7QUFBQSxJQUMvRSxVQUFVO0FBQUEsTUFDUixLQUFLLFNBQVMsU0FBUyxHQUFHO0FBQUEsTUFDMUI7QUFBQSxNQUNBLFdBQVcsT0FBTyxTQUFTLFdBQVcsZUFBZSxTQUFTLFNBQVM7QUFBQSxNQUN2RSxlQUFlLFNBQVMsU0FBUyxhQUFhO0FBQUEsTUFDOUMsY0FBYyxVQUFVLFNBQVMsY0FBYyxlQUFlLFNBQVMsWUFBWTtBQUFBLElBQ3JGO0FBQUEsRUFDRjtBQUNGO0FBUU8sU0FBUyxZQUFZLE1BQWtCLE9BQTRCO0FBQ3hFLFFBQU0sTUFBTyxTQUFTLE9BQU8sVUFBVSxXQUFXLFFBQVEsQ0FBQztBQUMzRCxRQUFNLE9BQU8sQ0FBQyxLQUE4QixLQUFhLGFBQTZCO0FBQ3BGLFVBQU0sUUFBUSxJQUFJLEdBQUc7QUFDckIsV0FBTyxPQUFPLFVBQVUsV0FBVyxNQUFNLEtBQUssSUFBSTtBQUFBLEVBQ3BEO0FBQ0EsUUFBTSxjQUFjLENBQUMsS0FBOEIsS0FBYSxhQUErQjtBQUM3RixVQUFNLFFBQVEsSUFBSSxHQUFHO0FBQ3JCLFdBQU8sT0FBTyxVQUFVLFlBQVksUUFBUTtBQUFBLEVBQzlDO0FBQ0EsUUFBTSxXQUFXLENBQUMsS0FBOEIsS0FBYSxhQUE2QjtBQUN4RixXQUFPLE9BQU8sSUFBSSxHQUFHLEdBQUcsUUFBUTtBQUFBLEVBQ2xDO0FBQ0EsUUFBTSxXQUFZLElBQUksWUFBWSxPQUFPLElBQUksYUFBYSxXQUFXLElBQUksV0FBVyxDQUFDO0FBQ3JGLFFBQU0sWUFBWSxZQUFZLFVBQVUsYUFBYSxLQUFLLFNBQVMsU0FBUztBQUM1RSxTQUFPO0FBQUEsSUFDTCxPQUFPLEtBQUssS0FBSyxTQUFTLEtBQUssS0FBSztBQUFBLElBQ3BDLFFBQVEsS0FBSyxLQUFLLFVBQVUsS0FBSyxNQUFNO0FBQUE7QUFBQSxJQUV2QyxZQUFZLFlBQVksWUFBWSxLQUFLLGNBQWMsS0FBSyxVQUFVLElBQUk7QUFBQSxJQUMxRSxVQUFVO0FBQUEsTUFDUixLQUFLLEtBQUssVUFBVSxPQUFPLEtBQUssU0FBUyxHQUFHO0FBQUEsTUFDNUM7QUFBQSxNQUNBLFdBQVcsU0FBUyxVQUFVLGFBQWEsS0FBSyxTQUFTLFNBQVM7QUFBQSxNQUNsRSxlQUFlLEtBQUssVUFBVSxpQkFBaUIsS0FBSyxTQUFTLGFBQWE7QUFBQSxNQUMxRSxjQUFjLFlBQVksVUFBVSxnQkFBZ0IsS0FBSyxTQUFTLFlBQVk7QUFBQSxJQUNoRjtBQUFBLEVBQ0Y7QUFDRjtBQU1PLFNBQVMsYUFBeUI7QUFDdkMsU0FBTyxnQkFBZ0IsU0FBa0IsV0FBVyxHQUFHLGNBQWMsQ0FBQztBQUN4RTtBQU9PLFNBQVMsV0FBVyxNQUEyQjtBQUNwRCxRQUFNLFNBQVMsZ0JBQWdCLElBQUk7QUFDbkMsWUFBVSxXQUFXLEdBQUcsTUFBTTtBQUM5QixTQUFPO0FBQ1Q7OztBQ2xJQSxTQUFTLGtCQUFBQyxpQkFBZ0IsYUFBQUMsa0JBQWlCO0FBQzFDLFNBQVMsUUFBQUMsYUFBWTs7O0FDSnJCLGVBQXNCLFdBQ3BCLFVBQ0EsUUFDQSxTQUNBLFdBQ2tDO0FBQ2xDLFFBQU0sVUFBa0MsRUFBRSxnQkFBZ0IsbUJBQW1CO0FBQzdFLE1BQUksU0FBUyxVQUFXLFNBQVEsZ0JBQWdCLFVBQVUsU0FBUyxTQUFTO0FBQzVFLFFBQU0sV0FBVyxNQUFNLE1BQU0sR0FBRyxTQUFTLFFBQVEsUUFBUSxRQUFRLEVBQUUsQ0FBQyxJQUFJLE1BQU0sSUFBSTtBQUFBLElBQ2hGLFFBQVE7QUFBQSxJQUNSO0FBQUEsSUFDQSxNQUFNLEtBQUssVUFBVSxPQUFPO0FBQUEsSUFDNUIsUUFBUSxZQUFZLFFBQVEsU0FBUztBQUFBLEVBQ3ZDLENBQUM7QUFDRCxRQUFNLE9BQU8sTUFBTSxTQUFTLEtBQUs7QUFDakMsTUFBSTtBQUNGLFVBQU0sT0FBTyxLQUFLLE1BQU0sSUFBSTtBQUM1QixXQUFPLFFBQVEsT0FBTyxTQUFTLFdBQVksT0FBbUMsQ0FBQztBQUFBLEVBQ2pGLFFBQVE7QUFDTixVQUFNLElBQUksTUFBTSxRQUFRLFNBQVMsTUFBTSx1REFBZTtBQUFBLEVBQ3hEO0FBQ0Y7QUFPTyxTQUFTLFNBQVMsTUFBdUM7QUFDOUQsUUFBTSxVQUFVLE9BQU8sS0FBSyxZQUFZLFdBQVcsS0FBSyxVQUFVO0FBQ2xFLFFBQU0sVUFBVSxPQUFPLEtBQUssWUFBWSxXQUFXLEtBQUssVUFBVTtBQUNsRSxTQUFPLFdBQVcsV0FBVztBQUMvQjtBQU9PLFNBQVMsWUFBWSxPQUF3QjtBQUNsRCxNQUFJLEVBQUUsaUJBQWlCLE9BQVEsUUFBTyxPQUFPLEtBQUs7QUFDbEQsUUFBTSxRQUFTLE1BQThCO0FBQzdDLFFBQU0sWUFBWSxpQkFBaUIsUUFBUSxNQUFNLFVBQVUsUUFBUSxPQUFPLEtBQUssSUFBSTtBQUNuRixTQUFPLFlBQVksR0FBRyxNQUFNLElBQUksS0FBSyxNQUFNLE9BQU8sMkJBQU8sU0FBUyxXQUFNLEdBQUcsTUFBTSxJQUFJLEtBQUssTUFBTSxPQUFPO0FBQ3pHOzs7QUM5Q0EsU0FBUyxRQUFBQyxhQUFZO0FBS2QsSUFBTSxjQUFjO0FBYXBCLElBQU0saUJBQXlCO0FBQUEsRUFDcEMsY0FBYztBQUFBLEVBQ2QsY0FBYyxDQUFDLGNBQWMsY0FBYyxTQUFTO0FBQUEsRUFDcEQsV0FBVyxFQUFFLGNBQWMsVUFBVSxXQUFXLFNBQVM7QUFDM0Q7QUFRQSxTQUFTLGNBQWMsT0FBZ0IsVUFBdUM7QUFDNUUsTUFBSSxDQUFDLE1BQU0sUUFBUSxLQUFLLEVBQUcsUUFBTyxDQUFDLEdBQUcsUUFBUTtBQUM5QyxTQUFPLE1BQ0osT0FBTyxDQUFDLFNBQXlCLE9BQU8sU0FBUyxRQUFRLEVBQ3pELElBQUksQ0FBQyxTQUFTLEtBQUssS0FBSyxDQUFDLEVBQ3pCLE9BQU8sQ0FBQyxTQUFTLFNBQVMsRUFBRTtBQUNqQztBQVFBLFNBQVMsWUFBWSxPQUFnQixVQUEwRDtBQUM3RixNQUFJLFVBQVUsUUFBUSxPQUFPLFVBQVUsWUFBWSxNQUFNLFFBQVEsS0FBSyxFQUFHLFFBQU8sRUFBRSxHQUFHLFNBQVM7QUFDOUYsUUFBTSxNQUE4QixDQUFDO0FBQ3JDLGFBQVcsQ0FBQyxLQUFLLElBQUksS0FBSyxPQUFPLFFBQVEsS0FBZ0MsR0FBRztBQUMxRSxRQUFJLE9BQU8sU0FBUyxZQUFZLEtBQUssS0FBSyxNQUFNLEdBQUksS0FBSSxJQUFJLEtBQUssQ0FBQyxJQUFJLEtBQUssS0FBSztBQUFBLEVBQ2xGO0FBQ0EsU0FBTztBQUNUO0FBUU8sU0FBUyxnQkFBZ0IsS0FBc0I7QUFDcEQsUUFBTSxNQUFPLE9BQU8sT0FBTyxRQUFRLFdBQVcsTUFBTSxDQUFDO0FBQ3JELFNBQU87QUFBQSxJQUNMLGNBQWMsT0FBTyxJQUFJLGlCQUFpQixZQUFZLElBQUksZUFBZSxlQUFlO0FBQUEsSUFDeEYsY0FBYyxjQUFjLElBQUksY0FBYyxlQUFlLFlBQVk7QUFBQSxJQUN6RSxXQUFXLFlBQVksSUFBSSxXQUFXLGVBQWUsU0FBUztBQUFBLEVBQ2hFO0FBQ0Y7QUFnQk8sU0FBUyxrQkFBa0IsU0FBMkM7QUFDM0UsUUFBTSxPQUFPQyxNQUFLLFFBQVEsU0FBUyxXQUFXO0FBQzlDLFNBQU87QUFBQSxJQUNMO0FBQUEsSUFDQSxVQUFrQjtBQUNoQixhQUFPLGdCQUFnQixTQUFrQixNQUFNLElBQUksQ0FBQztBQUFBLElBQ3REO0FBQUEsRUFDRjtBQUNGOzs7QUYrQ0EsSUFBTSxjQUFjO0FBQUEsRUFDbEI7QUFBQSxFQUNBO0FBQUEsRUFDQTtBQUFBLEVBQ0E7QUFBQSxFQUNBO0FBQUEsRUFDQTtBQUFBLEVBQ0E7QUFDRjtBQXlCQSxJQUFNLGFBQXFDO0FBQUEsRUFDekMsUUFBUTtBQUFBLEVBQ1IsTUFBTTtBQUFBLEVBQ04sS0FBSztBQUFBLEVBQ0wsY0FBSTtBQUFBLEVBQ0osY0FBSTtBQUFBLEVBQ0osUUFBRztBQUNMO0FBT0EsU0FBUyxjQUFjLFFBQStDO0FBQ3BFLFFBQU0sTUFBTSxPQUFPLFNBQVMsWUFBWSxPQUFPLFNBQVMsT0FBTztBQUMvRCxRQUFNLE9BQU8sT0FBTyxPQUFPLEVBQUUsRUFBRSxLQUFLO0FBQ3BDLE1BQUksQ0FBQyxhQUFhLEtBQUssSUFBSSxFQUFHLFFBQU87QUFDckMsUUFBTSxLQUFLLE9BQU8sSUFBSTtBQUN0QixNQUFJLENBQUMsT0FBTyxjQUFjLEVBQUUsS0FBSyxNQUFNLEVBQUcsUUFBTztBQUNqRCxTQUFPLE9BQU8sU0FBUyxZQUNuQjtBQUFBLElBQ0UsUUFBUSxXQUFXLEVBQUU7QUFBQSxJQUNyQjtBQUFBLElBQ0EsU0FBUztBQUFBLElBQ1QsUUFBUTtBQUFBLElBQ1IsWUFBWTtBQUFBLEVBQ2QsSUFDQSxFQUFFLFFBQVEsU0FBUyxFQUFFLElBQUksSUFBSSxTQUFTLFlBQVksUUFBUSxrQkFBa0IsWUFBWSxhQUFhO0FBQzNHO0FBT0EsU0FBUyxjQUFjLE1BQWdDO0FBQ3JELFFBQU0sUUFBUSx3Q0FBd0MsS0FBSyxLQUFLLEtBQUssQ0FBQztBQUN0RSxNQUFJLENBQUMsTUFBTyxRQUFPO0FBQ25CLFFBQU0sTUFBTSxPQUFPLE1BQU0sQ0FBQyxLQUFLLEVBQUU7QUFDakMsUUFBTSxXQUFXLFlBQVksTUFBTSxDQUFDLEtBQUssSUFBSSxZQUFZLENBQUM7QUFDMUQsTUFBSSxDQUFDLE9BQU8sY0FBYyxHQUFHLEtBQUssT0FBTyxLQUFLLGFBQWEsT0FBVyxRQUFPO0FBQzdFLFNBQU8sRUFBRSxLQUFLLFNBQVM7QUFDekI7QUFPQSxTQUFTLGVBQWUsUUFBZ0M7QUFDdEQsU0FBTyxPQUFPLFNBQVMsWUFBWSxnQkFBTSxPQUFPLE1BQU0sS0FBSyxVQUFLLE9BQU8sT0FBTztBQUNoRjtBQU9PLFNBQVMsZUFBZSxTQUFvQztBQUNqRSxRQUFNLE1BQU0sUUFBUSxPQUFPLEtBQUs7QUFDaEMsUUFBTSxNQUFNLFFBQVE7QUFDcEIsUUFBTSxPQUFPLFFBQVEsUUFBUTtBQUM3QixRQUFNLFlBQVksS0FBSyxJQUFJLEdBQUcsUUFBUSxhQUFhLEdBQUk7QUFDdkQsUUFBTSxXQUFXLGtCQUFrQixFQUFFLFNBQVMsUUFBUSxRQUFRLENBQUM7QUFDL0QsUUFBTSxZQUFZQyxNQUFLLFFBQVEsU0FBUyxnQkFBZ0I7QUFHeEQsUUFBTSxVQUFVLG9CQUFJLElBQXNCO0FBRTFDLE1BQUksTUFBTTtBQU9WLFdBQVMsWUFBWSxPQUFpQztBQUNwRCxRQUFJO0FBQ0YsTUFBQUMsV0FBVSxRQUFRLFNBQVMsRUFBRSxXQUFXLEtBQUssQ0FBQztBQUM5QyxNQUFBQyxnQkFBZSxXQUFXLEdBQUcsT0FBTyxLQUFLLFVBQVUsS0FBSyxDQUFDLENBQUM7QUFBQSxHQUFNLE1BQU07QUFBQSxJQUN4RSxTQUFTLE9BQU87QUFDZCxXQUFLLEtBQUsseURBQVksaUJBQWlCLFFBQVEsTUFBTSxVQUFVLE9BQU8sS0FBSyxDQUFDLEVBQUU7QUFBQSxJQUNoRjtBQUFBLEVBQ0Y7QUFTQSxXQUFTLFVBQ1AsWUFDQSxNQUNBLElBQzBFO0FBQzFFLFFBQUksU0FBUyxPQUFXLFFBQU8sRUFBRSxJQUFJLE1BQU0sUUFBUSxrQ0FBUyxPQUFPLE1BQU0sTUFBTSxDQUFDLEVBQUU7QUFDbEYsVUFBTSxRQUFRLGNBQWMsSUFBSTtBQUNoQyxRQUFJLFVBQVUsS0FBTSxRQUFPLEVBQUUsSUFBSSxNQUFNLFFBQVEsaUNBQVEsSUFBSSw0QkFBUSxPQUFPLE1BQU0sTUFBTSxDQUFDLEVBQUU7QUFDekYsVUFBTSxRQUFRLFFBQVEsSUFBSSxVQUFVLEtBQUssQ0FBQyxHQUFHLE9BQU8sQ0FBQyxTQUFTLEtBQUssT0FBTyxNQUFNLFFBQVE7QUFDeEYsWUFBUSxJQUFJLFlBQVksSUFBSTtBQUM1QixXQUFPO0FBQUEsTUFDTCxJQUFJLEtBQUssU0FBUyxNQUFNO0FBQUEsTUFDeEIsUUFBUSxnQkFBTSxLQUFLLE1BQU0sSUFBSSxNQUFNLEdBQUcsU0FBSSxJQUFJO0FBQUEsTUFDOUM7QUFBQSxNQUNBO0FBQUEsSUFDRjtBQUFBLEVBQ0Y7QUFPQSxpQkFBZSxRQUFRLFNBQW1EO0FBQ3hFLFVBQU0sS0FBSyxJQUFJO0FBQ2YsV0FBTztBQUNQLFVBQU0sVUFBVSxPQUFPLEVBQUUsSUFBSSxHQUFHO0FBQ2hDLFVBQU0sU0FBUyxvQkFBSSxJQUEyQjtBQUM5QyxRQUFJLFNBQXdCO0FBQzVCLFFBQUksYUFBNEI7QUFTaEMsVUFBTSxPQUFPLENBQUNDLE9BQWMsUUFBaUMsV0FBeUI7QUFDcEYsYUFBTyxJQUFJQSxPQUFNLEVBQUUsTUFBQUEsT0FBTSxRQUFRLE9BQU8sQ0FBQztBQUFBLElBQzNDO0FBU0EsVUFBTSxTQUFTLENBQ2IsUUFDQSxTQUNBLFFBQXVELENBQUMsTUFDckM7QUFDbkIsWUFBTSxPQUFPLFlBQVk7QUFBQSxRQUN2QixDQUFDQSxVQUF3QixPQUFPLElBQUlBLEtBQUksS0FBSyxFQUFFLE1BQUFBLE9BQU0sUUFBUSxRQUFRLFFBQVEsK0RBQWE7QUFBQSxNQUM1RjtBQUNBLFlBQU0sUUFBNEI7QUFBQSxRQUNoQztBQUFBLFFBQ0EsSUFBSTtBQUFBLFFBQ0osS0FBSyxRQUFRO0FBQUEsUUFDYixLQUFLLFFBQVEsVUFBVTtBQUFBLFFBQ3ZCLFFBQVEsUUFBUTtBQUFBLFFBQ2hCO0FBQUEsUUFDQTtBQUFBLFFBQ0EsU0FBUyxRQUFRO0FBQUEsUUFDakIsUUFBUTtBQUFBLFFBQ1IsUUFBUTtBQUFBLFFBQ1IsR0FBRztBQUFBLE1BQ0w7QUFDQSxrQkFBWSxLQUFLO0FBQ2pCLFVBQUksV0FBVyxPQUFRLE1BQUssS0FBSyxpQ0FBUSxRQUFRLE1BQU0sV0FBTSxlQUFlLFFBQVEsTUFBTSxDQUFDLEVBQUU7QUFBQSxVQUN4RixNQUFLLEtBQUssdUNBQVMsTUFBTSxlQUFLLGVBQWUsUUFBUSxNQUFNLENBQUMsU0FBSSxPQUFPLEVBQUU7QUFDOUUsYUFBTztBQUFBLFFBQ0wsSUFBSSxXQUFXO0FBQUEsUUFDZjtBQUFBLFFBQ0E7QUFBQSxRQUNBO0FBQUEsUUFDQTtBQUFBLFFBQ0E7QUFBQSxRQUNBLFFBQVE7QUFBQSxRQUNSLEdBQUksTUFBTSxZQUFZLFNBQVksQ0FBQyxJQUFJLEVBQUUsU0FBUyxNQUFNLFFBQVE7QUFBQSxNQUNsRTtBQUFBLElBQ0Y7QUFFQSxVQUFNLFdBQVcsY0FBYyxRQUFRLE1BQU07QUFDN0MsUUFBSSxhQUFhLE1BQU07QUFDckIsV0FBSyxVQUFVLFFBQVEsdUNBQVMsZUFBZSxRQUFRLE1BQU0sQ0FBQyxFQUFFO0FBQ2hFLGFBQU8sT0FBTyxXQUFXLHdHQUF3QjtBQUFBLElBQ25EO0FBQ0EsYUFBUyxTQUFTO0FBQ2xCLGlCQUFhLFNBQVM7QUFDdEIsU0FBSyxVQUFVLFFBQVEsZUFBZSxRQUFRLE1BQU0sQ0FBQztBQUdyRCxVQUFNLFNBQVMsUUFBUSxTQUFTO0FBQ2hDLFVBQU0sVUFBVSxXQUFXLFVBQWEsT0FBTyxZQUFZLE1BQU0sU0FBUztBQUMxRSxRQUFJLFdBQVcsUUFBVztBQUN4QixXQUFLLFVBQVUsUUFBUSx5RkFBbUI7QUFBQSxJQUM1QyxXQUFXLENBQUMsT0FBTyxTQUFTLFNBQVMsTUFBTSxHQUFHO0FBQzVDLFdBQUssVUFBVSxRQUFRLEdBQUcsU0FBUyxNQUFNLDJCQUFPO0FBQ2hELGFBQU8sT0FBTyxXQUFXLG1EQUFXLFNBQVMsTUFBTSxFQUFFO0FBQUEsSUFDdkQsT0FBTztBQUNMLFdBQUssVUFBVSxRQUFRLFVBQVUsR0FBRyxTQUFTLE1BQU0saUVBQWUsU0FBUyxNQUFNO0FBQUEsSUFDbkY7QUFHQSxVQUFNLFNBQWlCLFNBQVMsUUFBUTtBQUN4QyxRQUFJLENBQUMsT0FBTyxjQUFjO0FBQ3hCLFdBQUssZ0JBQWdCLFFBQVEsZ0NBQU87QUFDcEMsYUFBTyxPQUFPLFdBQVcsd0dBQW1CO0FBQUEsSUFDOUM7QUFDQSxTQUFLLGdCQUFnQixRQUFRLGNBQUk7QUFFakMsUUFBSSxDQUFDLE9BQU8sYUFBYSxTQUFTLFVBQVUsR0FBRztBQUM3QyxXQUFLLGNBQWMsUUFBUSxnQkFBTSxVQUFVLEVBQUU7QUFDN0MsYUFBTyxPQUFPLFdBQVcsNkNBQVUsVUFBVSxFQUFFO0FBQUEsSUFDakQ7QUFDQSxTQUFLLGNBQWMsUUFBUSxVQUFVO0FBRXJDLFVBQU0sV0FBVyxRQUFRLFNBQVM7QUFDbEMsUUFBSSxDQUFDLFNBQVMsU0FBUztBQUNyQixXQUFLLFlBQVksUUFBUSx1Q0FBbUI7QUFDNUMsYUFBTyxPQUFPLFVBQVUsc0tBQTZEO0FBQUEsSUFDdkY7QUFDQSxTQUFLLFlBQVksUUFBUSxTQUFTLE9BQU87QUFFekMsUUFBSSxTQUFTO0FBRVgsV0FBSyxhQUFhLFFBQVEsNENBQVM7QUFBQSxJQUNyQyxPQUFPO0FBQ0wsWUFBTSxPQUFPLFVBQVUsWUFBWSxPQUFPLFVBQVUsVUFBVSxHQUFHLEVBQUU7QUFDbkUsVUFBSSxDQUFDLEtBQUssSUFBSTtBQUNaLGFBQUssYUFBYSxRQUFRLEtBQUssTUFBTTtBQUNyQyxlQUFPLE9BQU8sZ0JBQWdCLGlDQUFRLFVBQVUsSUFBSSxPQUFPLFVBQVUsVUFBVSxLQUFLLEVBQUUsNENBQVM7QUFBQSxNQUNqRztBQUNBLFdBQUssYUFBYSxRQUFRLEtBQUssTUFBTTtBQUNyQyxVQUFJLEtBQUssVUFBVSxLQUFNLFNBQVEsSUFBSSxZQUFZLENBQUMsR0FBRyxLQUFLLE1BQU0sRUFBRSxDQUFDO0FBQUEsSUFDckU7QUFFQSxVQUFNLFVBQW1DO0FBQUEsTUFDdkMsQ0FBQyxTQUFTLE9BQU8sR0FBRyxTQUFTO0FBQUEsTUFDN0IsU0FBUyxRQUFRO0FBQUEsTUFDakIsYUFBYTtBQUFBLElBQ2Y7QUFDQSxRQUFJO0FBQ0osUUFBSTtBQUNGLGFBQU8sTUFBTSxLQUFLLFVBQVUsUUFBUSxTQUFTLFNBQVM7QUFBQSxJQUN4RCxTQUFTLE9BQU87QUFDZCxZQUFNLFNBQVMsWUFBWSxLQUFLO0FBQ2hDLFdBQUssUUFBUSxRQUFRLE1BQU07QUFDM0IsV0FBSyxLQUFLLDZDQUFVLE1BQU0sRUFBRTtBQUM1QixhQUFPLE9BQU8sVUFBVSwyQ0FBYSxpQkFBaUIsUUFBUSxNQUFNLFVBQVUsT0FBTyxLQUFLLENBQUMsRUFBRTtBQUFBLElBQy9GO0FBRUEsVUFBTSxLQUFLLEtBQUssV0FBVyxRQUFRLEtBQUssWUFBWTtBQUNwRCxVQUFNLFVBQVUsT0FBTyxLQUFLLFlBQVksV0FBVyxLQUFLLFVBQVU7QUFDbEUsUUFBSSxDQUFDLElBQUk7QUFDUCxZQUFNLFNBQVMsU0FBUyxJQUFJO0FBQzVCLFdBQUssUUFBUSxRQUFRLFdBQVcsT0FBTyxLQUFLLFdBQVcsRUFBRSxDQUFDLElBQUksTUFBTSxFQUFFO0FBQ3RFLGFBQU8sT0FBTyxVQUFVLGlDQUFRLE1BQU0sSUFBSTtBQUFBLFFBQ3hDLEdBQUksWUFBWSxTQUFZLENBQUMsSUFBSSxFQUFFLFFBQVE7QUFBQSxRQUMzQyxnQkFBZ0I7QUFBQSxNQUNsQixDQUFDO0FBQUEsSUFDSDtBQUNBLFNBQUssUUFBUSxRQUFRLFlBQVksU0FBWSxtQ0FBVSxXQUFXLE9BQU8sRUFBRTtBQUMzRSxXQUFPLE9BQU8sUUFBUSxrQ0FBUyxZQUFZLFNBQVksQ0FBQyxJQUFJLEVBQUUsUUFBUSxDQUFDO0FBQUEsRUFDekU7QUFFQSxTQUFPLEVBQUUsU0FBUyxZQUFZLFNBQVMsTUFBTSxVQUFVO0FBQ3pEOzs7QUd6YkEsT0FBTyxTQUFTO0FBQ2hCLFNBQVMsY0FBQUMsYUFBWSxnQkFBQUMscUJBQW9CO0FBQ3pDLFNBQVMsUUFBQUMsYUFBWTtBQU1kLElBQU0sZ0JBQWdCO0FBNEI3QixTQUFTLGFBQWEsTUFBdUI7QUFDM0MsTUFBSTtBQUNGLFFBQUksT0FBT0MsY0FBYSxNQUFNLE1BQU07QUFDcEMsUUFBSSxLQUFLLFdBQVcsQ0FBQyxNQUFNLE1BQVEsUUFBTyxLQUFLLE1BQU0sQ0FBQztBQUN0RCxXQUFPLEtBQUssTUFBTSxJQUFJO0FBQUEsRUFDeEIsUUFBUTtBQUNOLFdBQU87QUFBQSxFQUNUO0FBQ0Y7QUFRQSxTQUFTLFNBQVMsT0FBZ0IsS0FBc0M7QUFDdEUsTUFBSSxDQUFDLFNBQVMsT0FBTyxVQUFVLFNBQVUsUUFBTyxDQUFDO0FBQ2pELFFBQU0sUUFBUyxNQUFrQyxHQUFHO0FBQ3BELFNBQU8sU0FBUyxPQUFPLFVBQVUsV0FBWSxRQUFvQyxDQUFDO0FBQ3BGO0FBUUEsU0FBUyxTQUFTLE9BQWdCLEtBQXFCO0FBQ3JELE1BQUksQ0FBQyxTQUFTLE9BQU8sVUFBVSxTQUFVLFFBQU87QUFDaEQsUUFBTSxRQUFTLE1BQWtDLEdBQUc7QUFDcEQsU0FBTyxPQUFPLFVBQVUsV0FBVyxRQUFRO0FBQzdDO0FBT0EsU0FBUyxXQUFXLE1BQStDO0FBQ2pFLE1BQUksQ0FBQyxNQUFNLFFBQVEsSUFBSSxFQUFHLFFBQU87QUFDakMsUUFBTSxRQUFRLEtBQUssT0FBTyxDQUFDLFNBQTBDLFFBQVEsSUFBSSxLQUFLLE9BQU8sU0FBUyxRQUFRO0FBQzlHLFNBQU8sTUFBTSxLQUFLLENBQUMsU0FBUyxLQUFLLFdBQVcsS0FBSyxLQUFLLE1BQU0sQ0FBQyxLQUFLO0FBQ3BFO0FBT08sU0FBUyxjQUFjLEtBQTBCO0FBQ3RELFFBQU0sU0FBUyxPQUFPLE9BQU8sRUFBRSxFQUFFLEtBQUs7QUFDdEMsTUFBSSxDQUFDLE9BQVEsUUFBTyxFQUFFLFdBQVcsT0FBTyxRQUFRLDRDQUFtQixLQUFLLElBQUksT0FBTyxJQUFJLFNBQVMsSUFBSSxTQUFTLEdBQUc7QUFDaEgsTUFBSSxlQUFlLEtBQUssTUFBTSxHQUFHO0FBQy9CLFdBQU87QUFBQSxNQUNMLFdBQVc7QUFBQSxNQUNYLFFBQVE7QUFBQSxNQUNSLEtBQUs7QUFBQSxNQUNMLE9BQU87QUFBQSxNQUNQLFNBQVM7QUFBQSxNQUNULFNBQVM7QUFBQSxJQUNYO0FBQUEsRUFDRjtBQUNBLFFBQU0sUUFBUUMsTUFBSyxRQUFRLFdBQVc7QUFDdEMsTUFBSSxDQUFDQyxZQUFXLEtBQUssR0FBRztBQUN0QixXQUFPO0FBQUEsTUFDTCxXQUFXO0FBQUEsTUFDWCxRQUFRLFVBQUssTUFBTTtBQUFBLE1BQ25CLEtBQUs7QUFBQSxNQUNMLE9BQU87QUFBQSxNQUNQLFNBQVM7QUFBQSxNQUNULFNBQVM7QUFBQSxJQUNYO0FBQUEsRUFDRjtBQUNBLFFBQU0sVUFBVUQsTUFBSyxRQUFRLFVBQVU7QUFDdkMsUUFBTSxVQUFVLGFBQWFBLE1BQUssUUFBUSxjQUFjLENBQUM7QUFDekQsUUFBTSxNQUFNLGFBQWFBLE1BQUssUUFBUSxjQUFjLENBQUM7QUFDckQsUUFBTSxVQUFVLFNBQVMsU0FBUyxTQUFTLEtBQUssU0FBUyxLQUFLLFNBQVMsS0FBSztBQUM1RSxTQUFPLEVBQUUsV0FBVyxNQUFNLFFBQVEsSUFBSSxLQUFLLFFBQVEsT0FBTyxTQUFTQyxZQUFXLE9BQU8sSUFBSSxVQUFVLElBQUksUUFBUTtBQUNqSDtBQVNPLFNBQVMsbUJBQW1CLEtBQWEsS0FBK0I7QUFDN0UsUUFBTSxTQUFTRCxNQUFLLE9BQU8sT0FBTyxFQUFFLEVBQUUsS0FBSyxHQUFHLFFBQVE7QUFDdEQsUUFBTSxTQUFTLGFBQWFBLE1BQUssUUFBUSxhQUFhLENBQUM7QUFDdkQsUUFBTSxNQUFNLGFBQWFBLE1BQUssUUFBUSxVQUFVLE9BQU8sT0FBTyxFQUFFLEVBQUUsS0FBSyxDQUFDLE9BQU8sQ0FBQztBQUNoRixRQUFNLFdBQVcsU0FBUyxLQUFLLE1BQU0sTUFBTTtBQUMzQyxRQUFNLFVBQVUsV0FBVyxDQUFDLEdBQUcsSUFBSSxDQUFDLFFBQVEsR0FBRyxFQUFFLE9BQU8sQ0FBQyxTQUFTLFNBQVMsSUFBSTtBQUMvRSxNQUFJLE9BQXVDO0FBQzNDLE1BQUksS0FBcUM7QUFDekMsYUFBVyxVQUFVLFNBQVM7QUFDNUIsVUFBTSxXQUFXLFNBQVMsUUFBUSxVQUFVO0FBQzVDLFVBQU0sWUFBWSxXQUFXLFNBQVMsV0FBVztBQUNqRCxVQUFNLFVBQVUsV0FBVyxTQUFTLFNBQVM7QUFDN0MsUUFBSSxVQUFXLFFBQU87QUFDdEIsUUFBSSxRQUFTLE1BQUs7QUFBQSxFQUNwQjtBQUNBLFFBQU0sYUFBNkM7QUFDbkQsUUFBTSxXQUEyQztBQU9qRCxRQUFNRSxVQUFTLENBQUMsV0FBbUQ7QUFDakUsVUFBTSxPQUFPLFNBQVMsUUFBUSxNQUFNO0FBQ3BDLFdBQU8sQ0FBQyxRQUFRLFNBQVMsYUFBYSxTQUFTLE9BQU8sY0FBYztBQUFBLEVBQ3RFO0FBT0EsUUFBTSxTQUFTLENBQUMsV0FBbUQ7QUFDakUsUUFBSSxDQUFDLE9BQVEsUUFBTztBQUNwQixVQUFNLE9BQU8sT0FBTztBQUNwQixXQUFPLE9BQU8sU0FBUyxXQUFXLE9BQU8sSUFBSSxJQUFJLE9BQU8sU0FBUyxXQUFXLE9BQU87QUFBQSxFQUNyRjtBQU9BLFFBQU0sU0FBUyxDQUFDLFdBQW1EO0FBQ2pFLFVBQU0sT0FBTyxTQUFTLFFBQVEsTUFBTTtBQUNwQyxXQUFPLFFBQVEsU0FBUyxNQUFPLEtBQUssV0FBVyxHQUFHLElBQUksT0FBTyxJQUFJLElBQUksS0FBTTtBQUFBLEVBQzdFO0FBRUEsUUFBTSxXQUFXLE9BQU8sVUFBVTtBQUNsQyxRQUFNLFNBQVMsT0FBTyxRQUFRO0FBQzlCLFFBQU0sWUFBWSxTQUFTLFlBQVksYUFBYTtBQUNwRCxRQUFNLFVBQVUsU0FBUyxVQUFVLGFBQWE7QUFDaEQsaUJBQWUsU0FBUztBQUN4QixpQkFBZSxPQUFPO0FBQ3RCLFNBQU87QUFBQSxJQUNMLFNBQVMsV0FBVyxVQUFVQSxRQUFPLFVBQVUsQ0FBQyxJQUFJLFFBQVEsR0FBRyxPQUFPLFVBQVUsQ0FBQyxLQUFLO0FBQUEsSUFDdEYsT0FBTyxTQUFTLFFBQVFBLFFBQU8sUUFBUSxDQUFDLElBQUksTUFBTSxHQUFHLE9BQU8sUUFBUSxDQUFDLEtBQUs7QUFBQSxJQUMxRTtBQUFBLElBQ0E7QUFBQSxJQUNBLE9BQU8sUUFBUSxZQUFZLE1BQU07QUFBQSxFQUNuQztBQUNGO0FBT08sU0FBUyxpQkFBaUIsS0FBb0Q7QUFDbkYsTUFBSTtBQUNGLFVBQU0sU0FBUyxJQUFJLElBQUksT0FBTyxPQUFPLEVBQUUsQ0FBQztBQUN4QyxVQUFNLE9BQU8sT0FBTyxPQUFPLFNBQVMsT0FBTyxhQUFhLFlBQVksT0FBTyxhQUFhLFNBQVMsTUFBTSxHQUFHO0FBQzFHLFdBQU8sT0FBTyxZQUFZLE9BQU8sRUFBRSxNQUFNLE9BQU8sVUFBVSxLQUFLLElBQUk7QUFBQSxFQUNyRSxRQUFRO0FBQ04sV0FBTztBQUFBLEVBQ1Q7QUFDRjtBQVFPLFNBQVMsU0FDZCxRQUNBLFVBQWtDLENBQUMsR0FDakI7QUFDbEIsUUFBTSxZQUFZLFFBQVEsYUFBYTtBQUN2QyxTQUFPLElBQUksUUFBaUIsQ0FBQyxZQUFZO0FBQ3ZDLFFBQUksVUFBVTtBQUNkLFVBQU0sU0FBUyxJQUFJLFFBQVEsRUFBRSxNQUFNLE9BQU8sTUFBTSxNQUFNLE9BQU8sS0FBSyxDQUFDO0FBTW5FLFVBQU0sU0FBUyxDQUFDLFVBQXlCO0FBQ3ZDLFVBQUksUUFBUztBQUNiLGdCQUFVO0FBQ1YsYUFBTyxRQUFRO0FBQ2YsY0FBUSxLQUFLO0FBQUEsSUFDZjtBQUNBLFdBQU8sV0FBVyxXQUFXLE1BQU0sT0FBTyxLQUFLLENBQUM7QUFDaEQsV0FBTyxLQUFLLFdBQVcsTUFBTSxPQUFPLElBQUksQ0FBQztBQUN6QyxXQUFPLEtBQUssU0FBUyxNQUFNLE9BQU8sS0FBSyxDQUFDO0FBQUEsRUFDMUMsQ0FBQztBQUNIO0FBU0EsZUFBc0IsZUFBZSxVQUEwQixVQUFrQyxDQUFDLEdBQXFCO0FBQ3JILE1BQUksQ0FBQyxTQUFTLFFBQVMsUUFBTztBQUM5QixNQUFJO0FBQ0YsVUFBTSxVQUFrQyxFQUFFLGdCQUFnQixtQkFBbUI7QUFDN0UsUUFBSSxTQUFTLFVBQVcsU0FBUSxnQkFBZ0IsVUFBVSxTQUFTLFNBQVM7QUFDNUUsVUFBTSxXQUFXLE1BQU0sTUFBTSxHQUFHLFNBQVMsUUFBUSxRQUFRLFFBQVEsRUFBRSxDQUFDLG1CQUFtQjtBQUFBLE1BQ3JGLFFBQVE7QUFBQSxNQUNSO0FBQUEsTUFDQSxNQUFNO0FBQUEsTUFDTixRQUFRLFlBQVksUUFBUSxRQUFRLGFBQWEsSUFBSTtBQUFBLElBQ3ZELENBQUM7QUFDRCxVQUFNLE9BQVEsTUFBTSxTQUFTLEtBQUssRUFBRSxNQUFNLE1BQU0sSUFBSTtBQUNwRCxXQUFPLFFBQVEsU0FBUyxLQUFLLFdBQVcsUUFBUSxLQUFLLFlBQVksRUFBRTtBQUFBLEVBQ3JFLFFBQVE7QUFDTixXQUFPO0FBQUEsRUFDVDtBQUNGOzs7QUMvUEEsU0FBUyxVQUFVLGFBQWE7QUFFaEMsU0FBUyxtQkFBbUI7QUFDNUIsU0FBUyxjQUFBQyxhQUFZLGNBQUFDLG1CQUFrQjtBQUN2QyxTQUFTLFFBQUFDLGFBQVk7OztBQ3dEckIsSUFBTSxZQUFZLEtBQUs7QUFlaEIsSUFBTSxxQkFBTixjQUFpQyxNQUFNO0FBQUEsRUFDbkM7QUFBQSxFQUNBO0FBQUE7QUFBQTtBQUFBO0FBQUE7QUFBQTtBQUFBLEVBT1QsWUFBWSxTQUFpQixVQUE4QyxDQUFDLEdBQUc7QUFDN0UsVUFBTSxPQUFPO0FBQ2IsU0FBSyxPQUFPO0FBQ1osU0FBSyxTQUFTLFFBQVEsVUFBVTtBQUNoQyxTQUFLLE9BQU8sUUFBUSxRQUFRO0FBQUEsRUFDOUI7QUFDRjtBQU9BLFNBQVMsVUFBVSxNQUF1QztBQUN4RCxNQUFJLENBQUMsUUFBUSxPQUFPLFNBQVMsU0FBVSxRQUFPO0FBQzlDLFFBQU0sTUFBTTtBQUNaLFFBQU0sTUFBTSxPQUFPLElBQUksR0FBRyxLQUFLO0FBQy9CLE1BQUksT0FBTyxFQUFHLFFBQU87QUFDckIsUUFBTSxVQUFXLElBQUksV0FBVyxPQUFPLElBQUksWUFBWSxXQUFXLElBQUksVUFBVSxDQUFDO0FBRWpGLFFBQU0sU0FBUyxPQUFPLFFBQVEsT0FBTyxJQUFJLE9BQU8sRUFBRSxFQUFFLEtBQUs7QUFDekQsU0FBTztBQUFBLElBQ0w7QUFBQSxJQUNBLE1BQU0sT0FBTyxJQUFJLFNBQVMsV0FBVyxJQUFJLE9BQU87QUFBQSxJQUNoRCxVQUFVLElBQUksYUFBYTtBQUFBLElBQzNCLFdBQVcsSUFBSSxjQUFjO0FBQUEsSUFDN0IsVUFBVSxJQUFJLGFBQWE7QUFBQSxJQUMzQixRQUFRLE9BQU8sSUFBSSxXQUFXLFdBQVcsSUFBSSxTQUFTO0FBQUEsSUFDdEQsT0FBTyxPQUFPLElBQUksVUFBVSxXQUFXLElBQUksUUFBUTtBQUFBLElBQ25ELEtBQUssV0FBVyxNQUFNLEtBQUs7QUFBQSxJQUMzQixVQUFVLE9BQU8sUUFBUSxhQUFhLFdBQVcsUUFBUSxXQUFXO0FBQUEsRUFDdEU7QUFDRjtBQU9PLFNBQVMsb0JBQW9CLFNBQThDO0FBQ2hGLFFBQU0sRUFBRSxNQUFNLFNBQVMsSUFBSTtBQUMzQixNQUFJLFFBQVE7QUFDWixNQUFJLFVBQVU7QUFDZCxNQUFJLGdCQUFnQjtBQUVwQixNQUFJLFdBQW1DO0FBRXZDLE1BQUksVUFBNkI7QUFFakMsTUFBSSxPQUF1RDtBQUFBLElBQ3pELElBQUk7QUFBQSxJQUNKLFNBQVM7QUFBQSxJQUNULE1BQU07QUFBQSxFQUNSO0FBTUEsV0FBUyxPQUFlO0FBQ3RCLFdBQU8sb0JBQW9CLEtBQUssQ0FBQztBQUFBLEVBQ25DO0FBUUEsV0FBUyxZQUFZLFVBQW9CLFNBQXlCO0FBQ2hFLFVBQU0sU0FBUyxTQUFTLFFBQVEsSUFBSSxhQUFhO0FBQ2pELFFBQUksUUFBUTtBQUNWLFlBQU0sVUFBVSxPQUFPLE1BQU07QUFDN0IsVUFBSSxPQUFPLFNBQVMsT0FBTyxLQUFLLFVBQVUsRUFBRyxRQUFPO0FBQ3BELFlBQU0sS0FBSyxLQUFLLE1BQU0sTUFBTTtBQUM1QixVQUFJLE9BQU8sU0FBUyxFQUFFLEVBQUcsUUFBTyxLQUFLLElBQUksR0FBRyxLQUFLLE1BQU0sS0FBSyxLQUFLLElBQUksS0FBSyxHQUFJLENBQUM7QUFBQSxJQUNqRjtBQUNBLFVBQU0sUUFBUSxZQUFZLEtBQUssT0FBTztBQUN0QyxXQUFPLFFBQVEsT0FBTyxNQUFNLENBQUMsQ0FBQyxJQUFJO0FBQUEsRUFDcEM7QUFPQSxXQUFTLFlBQVksSUFBK0I7QUFDbEQsUUFBSSxDQUFDLFFBQVMsUUFBTztBQUNyQixRQUFJLFFBQVEsYUFBYSxNQUFNLEtBQUssSUFBSSxLQUFLLFFBQVEsT0FBTztBQUUxRCxVQUFJLFFBQVEsU0FBUyxVQUFVO0FBQzdCLGVBQU8sRUFBRSxJQUFJLE9BQU8sU0FBUywwR0FBcUIsTUFBTSxVQUFVO0FBQUEsTUFDcEU7QUFDQSxnQkFBVTtBQUNWLGFBQU87QUFBQSxJQUNUO0FBQ0EsV0FBTztBQUFBLEVBQ1Q7QUFPQSxpQkFBZSxRQUFRLElBQTZCO0FBQ2xELG1CQUFlLEVBQUU7QUFDakIsUUFBSTtBQUNKLFFBQUk7QUFDRixpQkFBVyxNQUFNLE1BQU0sR0FBRyxLQUFLLENBQUMsY0FBYztBQUFBLFFBQzVDLFFBQVE7QUFBQSxRQUNSLFNBQVMsRUFBRSxnQkFBZ0IsbUJBQW1CO0FBQUEsUUFDOUMsTUFBTSxLQUFLLFVBQVUsRUFBRSxVQUFVLEdBQUcsQ0FBQztBQUFBLFFBQ3JDLFFBQVEsWUFBWSxRQUFRLElBQUs7QUFBQSxNQUNuQyxDQUFDO0FBQUEsSUFDSCxTQUFTLE9BQU87QUFDZCxhQUFPLEVBQUUsSUFBSSxPQUFPLFNBQVMsdURBQW9CLEtBQUssQ0FBQyxlQUFNLE1BQWdCLE9BQU8sSUFBSSxNQUFNLFVBQVU7QUFDeEcsWUFBTSxJQUFJLG1CQUFtQixLQUFLLFNBQVMsRUFBRSxNQUFNLFVBQVUsQ0FBQztBQUFBLElBQ2hFO0FBQ0EsVUFBTSxPQUFRLE1BQU0sU0FBUyxLQUFLLEVBQUUsTUFBTSxPQUFPLENBQUMsRUFBRTtBQU1wRCxRQUFJLEtBQUssb0JBQW9CO0FBQzNCLGFBQU8sRUFBRSxJQUFJLE9BQU8sU0FBUyxtSEFBOEIsTUFBTSxjQUFjO0FBQy9FLGdCQUFVLEVBQUUsVUFBVSxJQUFJLE1BQU0sZUFBZSxTQUFTLEtBQUssU0FBUyxPQUFPLFNBQVM7QUFDdEYsWUFBTSxJQUFJLG1CQUFtQixLQUFLLFNBQVMsRUFBRSxRQUFRLEtBQUssTUFBTSxjQUFjLENBQUM7QUFBQSxJQUNqRjtBQUNBLFFBQUksQ0FBQyxLQUFLLFdBQVcsQ0FBQyxLQUFLLE9BQU87QUFDaEMsWUFBTSxVQUFVLEtBQUssV0FBVztBQUVoQyxVQUFJLFNBQVMsV0FBVyxPQUFPLGlCQUFpQixLQUFLLE9BQU8sR0FBRztBQUM3RCxjQUFNLFVBQVUsWUFBWSxVQUFVLE9BQU87QUFDN0MsZUFBTyxFQUFFLElBQUksT0FBTyxTQUFTLG9EQUFZLE9BQU8sNkJBQVMsTUFBTSxTQUFTO0FBQ3hFLGtCQUFVLEVBQUUsVUFBVSxJQUFJLE1BQU0sVUFBVSxTQUFTLEtBQUssU0FBUyxPQUFPLEtBQUssSUFBSSxJQUFJLFVBQVUsSUFBSztBQUNwRyxjQUFNLElBQUksbUJBQW1CLEtBQUssU0FBUyxFQUFFLFFBQVEsU0FBUyxRQUFRLE1BQU0sU0FBUyxDQUFDO0FBQUEsTUFDeEY7QUFFQSxhQUFPLEVBQUUsSUFBSSxPQUFPLFNBQVMsTUFBTSxlQUFlO0FBQ2xELGdCQUFVLEVBQUUsVUFBVSxJQUFJLE1BQU0sZ0JBQWdCLFNBQVMsT0FBTyxTQUFTO0FBQ3pFLFlBQU0sSUFBSSxtQkFBbUIsU0FBUyxFQUFFLFFBQVEsU0FBUyxRQUFRLE1BQU0sZUFBZSxDQUFDO0FBQUEsSUFDekY7QUFDQSxtQkFBZSxLQUFLLEtBQUs7QUFDekIsWUFBUSxLQUFLO0FBQ2IsY0FBVSxLQUFLLElBQUk7QUFDbkIsb0JBQWdCO0FBQ2hCLGNBQVU7QUFDVixXQUFPLEVBQUUsSUFBSSxNQUFNLFNBQVMsSUFBSSxNQUFNLEdBQUc7QUFDekMsV0FBTztBQUFBLEVBQ1Q7QUFNQSxpQkFBZSxRQUF5QjtBQUN0QyxVQUFNLEtBQUssU0FBUztBQUNwQixRQUFJLFNBQVMsa0JBQWtCLE1BQU0sS0FBSyxJQUFJLElBQUksVUFBVSxVQUFXLFFBQU87QUFDOUUsUUFBSSxDQUFDLEdBQUksT0FBTSxJQUFJLG1CQUFtQixvRUFBdUIsRUFBRSxNQUFNLGNBQWMsQ0FBQztBQUNwRixVQUFNLFFBQVEsWUFBWSxFQUFFO0FBQzVCLFFBQUksT0FBTztBQUNULFlBQU0sT0FBTyxNQUFNLFVBQVUsV0FBVyxJQUFJLEtBQUssSUFBSSxHQUFHLEtBQUssTUFBTSxNQUFNLFFBQVEsS0FBSyxJQUFJLEtBQUssR0FBSSxDQUFDO0FBQ3BHLFlBQU0sVUFBVSxNQUFNLFNBQVMsWUFBWSxPQUFPLG9EQUFZLElBQUksOEJBQVUsTUFBTTtBQUNsRixZQUFNLElBQUksbUJBQW1CLFNBQVMsRUFBRSxNQUFNLE1BQU0sS0FBSyxDQUFDO0FBQUEsSUFDNUQ7QUFDQSxRQUFJLENBQUMsVUFBVTtBQUNiLGlCQUFXLFFBQVEsRUFBRSxFQUFFLFFBQVEsTUFBTTtBQUNuQyxtQkFBVztBQUFBLE1BQ2IsQ0FBQztBQUFBLElBQ0g7QUFDQSxXQUFPO0FBQUEsRUFDVDtBQVNBLGlCQUFlLElBQU8sTUFBYyxPQUE0QyxDQUFDLEdBQUcsT0FBTyxNQUFrQjtBQUMzRyxVQUFNLFVBQWtDLEVBQUUsZ0JBQWdCLG1CQUFtQjtBQUM3RSxRQUFJLEtBQU0sU0FBUSxrQkFBa0IsSUFBSSxNQUFNLE1BQU07QUFDcEQsUUFBSTtBQUNKLFFBQUk7QUFDRixpQkFBVyxNQUFNLE1BQU0sS0FBSyxJQUFJLE1BQU07QUFBQSxRQUNwQyxRQUFRLEtBQUssVUFBVTtBQUFBLFFBQ3ZCO0FBQUEsUUFDQSxNQUFNLEtBQUssU0FBUyxTQUFZLFNBQVksS0FBSyxVQUFVLEtBQUssSUFBSTtBQUFBLFFBQ3BFLFFBQVEsWUFBWSxRQUFRLEdBQUs7QUFBQSxNQUNuQyxDQUFDO0FBQUEsSUFDSCxTQUFTLE9BQU87QUFDZCxZQUFNLElBQUksbUJBQW1CLHVEQUFvQixLQUFLLENBQUMsZUFBTSxNQUFnQixPQUFPLElBQUk7QUFBQSxRQUN0RixNQUFNO0FBQUEsTUFDUixDQUFDO0FBQUEsSUFDSDtBQUNBLFVBQU0sT0FBUSxNQUFNLFNBQVMsS0FBSyxFQUFFLE1BQU0sT0FBTyxDQUFDLEVBQUU7QUFDcEQsUUFBSSxTQUFTLFdBQVcsT0FBTyxNQUFNO0FBRW5DLGNBQVE7QUFDUixhQUFPLEVBQUUsSUFBSSxPQUFPLFNBQVMsNEhBQXdCLE1BQU0sUUFBUTtBQUFBLElBQ3JFO0FBQ0EsUUFBSSxDQUFDLFNBQVMsSUFBSTtBQUNoQixZQUFNLElBQUksbUJBQW1CLE1BQU0sV0FBVyxnREFBdUIsU0FBUyxNQUFNLElBQUk7QUFBQSxRQUN0RixRQUFRLFNBQVM7QUFBQSxRQUNqQixNQUFNLFNBQVMsV0FBVyxNQUFNLGlCQUFpQjtBQUFBLE1BQ25ELENBQUM7QUFBQSxJQUNIO0FBQ0EsV0FBTztBQUFBLEVBQ1Q7QUFFQSxTQUFPO0FBQUEsSUFDTDtBQUFBLElBQ0E7QUFBQSxJQUNBLGFBQTZEO0FBRTNELFlBQU0sUUFBUSxZQUFZLFNBQVMsQ0FBQztBQUNwQyxVQUFJLFNBQVMsTUFBTSxTQUFTLFVBQVU7QUFDcEMsY0FBTSxPQUFPLEtBQUssSUFBSSxHQUFHLEtBQUssTUFBTSxNQUFNLFFBQVEsS0FBSyxJQUFJLEtBQUssR0FBSSxDQUFDO0FBQ3JFLGVBQU8sRUFBRSxJQUFJLE9BQU8sU0FBUyxvREFBWSxJQUFJLDZCQUFTLE1BQU0sU0FBUztBQUFBLE1BQ3ZFO0FBQ0EsYUFBTyxFQUFFLEdBQUcsS0FBSztBQUFBLElBQ25CO0FBQUEsSUFDQSxNQUFNLFVBQTRCO0FBQ2hDLFVBQUk7QUFDRixjQUFNLFdBQVcsTUFBTSxNQUFNLEdBQUcsS0FBSyxDQUFDLGVBQWUsRUFBRSxRQUFRLFlBQVksUUFBUSxHQUFJLEVBQUUsQ0FBQztBQUMxRixlQUFPLFNBQVMsU0FBUztBQUFBLE1BQzNCLFFBQVE7QUFDTixlQUFPO0FBQUEsTUFDVDtBQUFBLElBQ0Y7QUFBQSxJQUNBLFdBQW9CO0FBQ2xCLGFBQU8sUUFBUSxTQUFTLGtCQUFrQixTQUFTLEtBQUssS0FBSyxJQUFJLElBQUksVUFBVSxTQUFTO0FBQUEsSUFDMUY7QUFBQSxJQUNBLE1BQU0sWUFBd0M7QUFDNUMsWUFBTSxPQUFPLE1BQU0sSUFBMEIsZ0JBQWdCO0FBQzdELFlBQU0sT0FBTyxNQUFNLFFBQVEsS0FBSyxJQUFJLElBQUksS0FBSyxPQUFPLENBQUM7QUFDckQsYUFBTyxLQUFLLElBQUksU0FBUyxFQUFFLE9BQU8sQ0FBQyxTQUFrQyxTQUFTLElBQUk7QUFBQSxJQUNwRjtBQUFBO0FBQUE7QUFBQTtBQUFBO0FBQUE7QUFBQSxJQU1BLE1BQU0sZUFBZSxLQUE4QztBQUNqRSxZQUFNLE9BQU8sTUFBTSxJQUE4QyxvQkFBb0IsTUFBTSxZQUFZO0FBQUEsUUFDckcsUUFBUTtBQUFBLE1BQ1YsQ0FBQztBQUNELGFBQU8sS0FBSyxZQUFZLE9BQU8sVUFBVSxLQUFLLE9BQU8sSUFBSTtBQUFBLElBQzNEO0FBQUEsSUFDQSxNQUFNLEtBQUssS0FBd0Q7QUFDakUsWUFBTSxPQUFPLE1BQU0sSUFBNkMsa0JBQWtCLEdBQUcsU0FBUyxFQUFFLFFBQVEsT0FBTyxDQUFDO0FBQ2hILGFBQU8sRUFBRSxJQUFJLEtBQUssWUFBWSxNQUFNLFNBQVMsS0FBSyxZQUFZLEtBQUssVUFBVSxLQUFLLDRCQUFRO0FBQUEsSUFDNUY7QUFBQSxJQUNBLE1BQU0sT0FBTyxLQUF3RDtBQUNuRSxZQUFNLE9BQU8sTUFBTSxJQUE2QyxrQkFBa0IsR0FBRyxXQUFXO0FBQUEsUUFDOUYsUUFBUTtBQUFBLE1BQ1YsQ0FBQztBQUNELGFBQU8sRUFBRSxJQUFJLEtBQUssWUFBWSxNQUFNLFNBQVMsS0FBSyxZQUFZLEtBQUssVUFBVSxLQUFLLDRCQUFRO0FBQUEsSUFDNUY7QUFBQSxJQUNBLGFBQW1CO0FBQ2pCLGNBQVE7QUFDUixnQkFBVTtBQUNWLHNCQUFnQjtBQUNoQixnQkFBVTtBQUNWLGFBQU87QUFBQSxRQUNMLElBQUk7QUFBQSxRQUNKLFNBQVM7QUFBQSxRQUNULE1BQU07QUFBQSxNQUNSO0FBQUEsSUFDRjtBQUFBLEVBQ0Y7QUFDRjs7O0FEdFBBLElBQU0sZ0JBQWdCO0FBQ3RCLElBQU0saUJBQWlCO0FBR3ZCLElBQU0scUJBQXFCO0FBRTNCLElBQU0sa0JBQWtCO0FBR3hCLElBQU0sYUFBYTtBQUVuQixJQUFNLHNCQUFzQjtBQU81QixTQUFTLE1BQU0sSUFBMkI7QUFDeEMsU0FBTyxJQUFJLFFBQVEsQ0FBQyxZQUFZO0FBQzlCLGVBQVcsU0FBUyxFQUFFO0FBQUEsRUFDeEIsQ0FBQztBQUNIO0FBdUJPLFNBQVMsbUJBQTJCO0FBQ3pDLFFBQU0sT0FBTyxZQUFZLEVBQUUsRUFBRSxTQUFTLFdBQVcsRUFBRSxRQUFRLFNBQVMsRUFBRTtBQUN0RSxTQUFPLEtBQUssS0FBSyxNQUFNLEdBQUcsRUFBRSxDQUFDO0FBQy9CO0FBWU8sU0FBUyxlQUFlLE1BQWtDLFFBQWdDO0FBQy9GLFFBQU0sTUFBTSxPQUFPLFVBQVUsRUFBRSxFQUFFLEtBQUs7QUFDdEMsUUFBTSxNQUFNLENBQUMsR0FBRyxJQUFJO0FBQ3BCLFFBQU0sT0FBTyxJQUFJLE9BQU8sQ0FBQyxTQUFTLEtBQUssUUFBUSxHQUFHO0FBQ2xELE1BQUksS0FBSyxTQUFTLEVBQUcsUUFBTyxFQUFFLE1BQU0sTUFBTSxRQUFRLGlJQUF3QjtBQUMxRSxRQUFNLE9BQU8sS0FBSyxDQUFDO0FBQ25CLE1BQUksS0FBTSxRQUFPLEVBQUUsTUFBTSxNQUFNLFFBQVEsR0FBRztBQUMxQyxRQUFNLFVBQVUsSUFBSSxPQUFPLENBQUMsU0FBUyxDQUFDLEtBQUssR0FBRztBQUM5QyxNQUFJLFFBQVEsU0FBUyxHQUFHO0FBQ3RCLFdBQU87QUFBQSxNQUNMLE1BQU07QUFBQSxNQUNOLFFBQ0U7QUFBQSxJQUNKO0FBQUEsRUFDRjtBQUNBLFFBQU0sT0FBTyxRQUFRLENBQUM7QUFDdEIsTUFBSSxNQUFNO0FBQ1IsV0FBTztBQUFBLE1BQ0wsTUFBTTtBQUFBLE1BQ04sUUFBUSxHQUFHLEtBQUssR0FBRywyRUFBb0IsR0FBRztBQUFBLElBQzVDO0FBQUEsRUFDRjtBQUNBLFNBQU8sRUFBRSxNQUFNLE1BQU0sUUFBUSxzQkFBTyxHQUFHLGdDQUFZO0FBQ3JEO0FBUU8sU0FBUyx5QkFBeUIsT0FBd0I7QUFDL0QsUUFBTSxVQUFXLE1BQWdCO0FBQ2pDLE1BQUksaUJBQWlCLHNCQUFzQixNQUFNLFNBQVMsZ0JBQWdCO0FBQ3hFLFdBQU8sR0FBRyxPQUFPO0FBQUEsRUFDbkI7QUFDQSxTQUFPO0FBQ1Q7QUFPTyxTQUFTLHNCQUFzQixTQUFrRDtBQUN0RixRQUFNLEVBQUUsS0FBSyxNQUFNLE9BQU8sVUFBVSxJQUFJLElBQUk7QUFDNUMsUUFBTSxRQUF1QixvQkFBb0IsRUFBRSxNQUFNLFVBQVUsUUFBUSxTQUFTLENBQUM7QUFFckYsTUFBSSxRQUE2QjtBQUVqQyxNQUFJLFVBQTBDO0FBRTlDLE1BQUksYUFBMkIsRUFBRSxJQUFJLEdBQUcsSUFBSSxPQUFPLFNBQVMsR0FBRztBQUUvRCxNQUFJLGdCQUErQjtBQUVuQyxNQUFJLGtCQUFpQztBQUVyQyxNQUFJLGNBQWM7QUFFbEIsTUFBSSxpQkFBaUI7QUFFckIsTUFBSSxrQkFBa0I7QUFPdEIsV0FBUyxvQkFBb0IsTUFBK0I7QUFDMUQsVUFBTSxNQUFNLE1BQU07QUFDbEIsUUFBSSxtQkFBbUIsS0FBSztBQUMxQixvQkFBYztBQUNkLHVCQUFpQjtBQUFBLElBQ25CO0FBQ0EsVUFBTSxRQUFRLEtBQUssS0FBSyxDQUFDLFNBQVMsS0FBSyxRQUFRLE9BQU8sS0FBSyxRQUFRO0FBQ25FLFFBQUksTUFBTyxlQUFjLE1BQU07QUFBQSxFQUNqQztBQU1BLFdBQVMsUUFBaUI7QUFDeEIsV0FBTyxRQUFRLFNBQVMsTUFBTSxhQUFhLFFBQVEsQ0FBQyxNQUFNLE1BQU07QUFBQSxFQUNsRTtBQU1BLGlCQUFlLGlCQUFtQztBQUNoRCxRQUFJLE1BQU0sZUFBZSxTQUFTLENBQUMsRUFBRyxRQUFPO0FBQzdDLFVBQU0sU0FBUyxpQkFBaUIsU0FBUyxFQUFFLE9BQU8sS0FBSyxpQkFBaUIsU0FBUyxFQUFFLEtBQUs7QUFDeEYsV0FBTyxTQUFTLFNBQVMsTUFBTSxJQUFJO0FBQUEsRUFDckM7QUFPQSxpQkFBZSxpQkFBa0M7QUFDL0MsVUFBTSxPQUFPLGNBQWMsSUFBSSxDQUFDO0FBQ2hDLFFBQUksQ0FBQyxLQUFLLFVBQVcsUUFBTztBQUM1QixVQUFNLE1BQU0sTUFBTSxJQUFJLFFBQWdCLENBQUMsWUFBWTtBQUNqRDtBQUFBLFFBQVM7QUFBQSxRQUFXLENBQUMsUUFBUSxNQUFNLEtBQUs7QUFBQSxRQUFHLEVBQUUsYUFBYSxLQUFLO0FBQUEsUUFBRyxDQUFDLE9BQU8sV0FDeEUsUUFBUSxPQUFPLFVBQVUsRUFBRSxDQUFDO0FBQUEsTUFDOUI7QUFBQSxJQUNGLENBQUM7QUFDRCxVQUFNLE9BQU8sSUFDVixNQUFNLE9BQU8sRUFDYixLQUFLLENBQUMsU0FBUyxJQUFJLE9BQU8sbUJBQW1CLEtBQUssQ0FBQyx1QkFBdUIsRUFBRSxLQUFLLElBQUksQ0FBQztBQUN6RixVQUFNLE1BQU0sT0FBTyxPQUFPLEtBQUssS0FBSyxFQUFFLE1BQU0sS0FBSyxFQUFFLElBQUksSUFBSSxDQUFDO0FBQzVELFFBQUksQ0FBQyxJQUFLLFFBQU87QUFDakIsVUFBTSxVQUFVLE1BQU0sSUFBSSxRQUFnQixDQUFDLFlBQVk7QUFDckQ7QUFBQSxRQUNFO0FBQUEsUUFDQSxDQUFDLGNBQWMsbUJBQW1CLFlBQVksb0JBQW9CLEdBQUcsUUFBUTtBQUFBLFFBQzdFLEVBQUUsYUFBYSxLQUFLO0FBQUEsUUFDcEIsQ0FBQyxPQUFPLFdBQVcsUUFBUSxPQUFPLFVBQVUsRUFBRSxFQUFFLEtBQUssQ0FBQztBQUFBLE1BQ3hEO0FBQUEsSUFDRixDQUFDO0FBQ0QsV0FBTyxRQUFRLFlBQVksRUFBRSxXQUFXLEtBQUssSUFBSSxZQUFZLENBQUMsSUFBSSxNQUFNO0FBQUEsRUFDMUU7QUFRQSxpQkFBZSxzQkFBd0M7QUFDckQsUUFBSSxRQUFRLFNBQVMsRUFBRyxRQUFPO0FBQy9CLFVBQU0sT0FBTyxjQUFjLElBQUksQ0FBQztBQUNoQyxRQUFJLENBQUMsS0FBSyxVQUFXLFFBQU87QUFDNUIsVUFBTSxpQkFBaUJDLE1BQUssS0FBSyxLQUFLLFVBQVUsWUFBWTtBQUM1RCxRQUFJLENBQUNDLFlBQVcsY0FBYyxFQUFHLFFBQU87QUFFeEMsUUFBSSxPQUFPO0FBQ1QsVUFBSTtBQUNGLGNBQU0sS0FBSztBQUFBLE1BQ2IsUUFBUTtBQUFBLE1BRVI7QUFBQSxJQUNGLFdBQVcsTUFBTSxNQUFNLFFBQVEsR0FBRztBQUNoQyxZQUFNLE1BQU0sTUFBTSxlQUFlO0FBQ2pDLFVBQUksQ0FBQyxJQUFLLFFBQU87QUFDakIsVUFBSTtBQUNGLGdCQUFRLEtBQUssR0FBRztBQUFBLE1BQ2xCLFNBQVMsT0FBTztBQUNkLFlBQUksS0FBSyxnR0FBMkIsTUFBZ0IsT0FBTyxRQUFHO0FBQzlELGVBQU87QUFBQSxNQUNUO0FBQUEsSUFDRjtBQUNBLGFBQVMsSUFBSSxHQUFHLElBQUksTUFBTyxNQUFNLE1BQU0sUUFBUSxHQUFJLEtBQUssRUFBRyxPQUFNLE1BQU0sR0FBRztBQUMxRSxRQUFJO0FBQ0YsTUFBQUMsWUFBVyxjQUFjO0FBQUEsSUFDM0IsUUFBUTtBQUFBLElBRVI7QUFDQSxZQUFRLGFBQWEsaUJBQWlCLEdBQUcsSUFBSTtBQUM3QyxVQUFNLFdBQVc7QUFDakIsUUFBSSxLQUFLLG9NQUFtRDtBQUM1RCxXQUFPO0FBQUEsRUFDVDtBQVFBLFdBQVMsT0FBTyxJQUFhLFNBQStCO0FBQzFELGlCQUFhLEVBQUUsSUFBSSxLQUFLLElBQUksR0FBRyxJQUFJLFFBQVE7QUFDM0MsUUFBSSxHQUFJLEtBQUksS0FBSyxPQUFPO0FBQUEsUUFDbkIsS0FBSSxLQUFLLE9BQU87QUFDckIsV0FBTztBQUFBLEVBQ1Q7QUFNQSxpQkFBZSxTQUFrQztBQUMvQyxVQUFNLE9BQU8sY0FBYyxJQUFJLENBQUM7QUFDaEMsUUFBSSxDQUFDLEtBQUssV0FBVztBQUNuQixVQUFJLEtBQUssMENBQWlCLEtBQUssTUFBTSxFQUFFO0FBQ3ZDLGFBQU8sRUFBRSxJQUFJLE9BQU8sU0FBUyxLQUFLLE9BQU87QUFBQSxJQUMzQztBQUVBLFVBQU0sb0JBQW9CO0FBRTFCLFFBQUssTUFBTSxNQUFNLFFBQVEsS0FBTyxNQUFNLGVBQWUsR0FBSTtBQUN2RCxVQUFJLEtBQUsscUdBQTBCO0FBQ25DLGFBQU8sRUFBRSxJQUFJLE1BQU0sU0FBUywwQ0FBaUI7QUFBQSxJQUMvQztBQUVBLGlCQUFhLEVBQUUsSUFBSSxHQUFHLElBQUksT0FBTyxTQUFTLEdBQUc7QUFDN0Msc0JBQWtCO0FBQ2xCLG9CQUFnQjtBQUNoQixVQUFNLE1BQU0sS0FBSyxXQUFXLFFBQVE7QUFDcEMsVUFBTSxNQUF5QixFQUFFLEdBQUcsUUFBUSxLQUFLLHdCQUF3QixLQUFLLHVCQUF1QixJQUFJO0FBQ3pHLFdBQU8sSUFBSTtBQUNYLFdBQU8sSUFBSTtBQUNYLFdBQU8sSUFBSTtBQUNYLFdBQU8sSUFBSTtBQUVYLFFBQUksQ0FBQyxLQUFLLFFBQVMsS0FBSSx1QkFBdUI7QUFFOUMsUUFBSSxDQUFDRCxZQUFXRCxNQUFLLEtBQUssS0FBSyxVQUFVLFlBQVksQ0FBQyxHQUFHO0FBQ3ZELFVBQUksS0FBSyxRQUFRLFNBQVM7QUFDMUIsVUFBSSxDQUFDLElBQUk7QUFDUCxhQUFLLGlCQUFpQjtBQUN0QixnQkFBUSxhQUFhLElBQUksSUFBSTtBQUM3QixZQUFJLEtBQUssOEVBQXVCO0FBQUEsTUFDbEM7QUFDQSxVQUFJLG9DQUFvQztBQUFBLElBQzFDO0FBQ0EsUUFBSTtBQUNKLFFBQUk7QUFDRixhQUFPLE1BQU0sS0FBSyxDQUFDLGFBQWEsR0FBRztBQUFBLFFBQ2pDLEtBQUssS0FBSztBQUFBLFFBQ1Y7QUFBQSxRQUNBLGFBQWE7QUFBQSxRQUNiLFVBQVU7QUFBQSxRQUNWLE9BQU8sQ0FBQyxVQUFVLFFBQVEsTUFBTTtBQUFBLE1BQ2xDLENBQUM7QUFBQSxJQUNILFNBQVMsT0FBTztBQUNkLGFBQU8sRUFBRSxJQUFJLE9BQU8sU0FBUyxpQ0FBUyxNQUFnQixPQUFPLEdBQUc7QUFBQSxJQUNsRTtBQUNBLFlBQVE7QUFFUixVQUFNLFdBQVc7QUFNakIsVUFBTSxRQUFRLENBQUMsVUFBd0I7QUFDckMsaUJBQVcsUUFBUSxNQUFNLFNBQVMsTUFBTSxFQUFFLE1BQU0sT0FBTyxHQUFHO0FBQ3hELGNBQU0sT0FBTyxLQUFLLEtBQUs7QUFDdkIsWUFBSSxDQUFDLEtBQU07QUFDWCxZQUFJLG1DQUFtQyxLQUFLLElBQUksRUFBRztBQUNuRCxZQUFJLEtBQUssU0FBUyxTQUFTLEtBQUssS0FBSyxTQUFTLGlCQUFpQixFQUFHO0FBRWxFLFlBQUksS0FBSyxTQUFTLGNBQWMsRUFBRztBQUNuQyxjQUFNLFlBQVksV0FBVyxLQUFLLElBQUksS0FBSyxvQkFBb0IsS0FBSyxJQUFJO0FBQ3hFLFlBQUksQ0FBQyxVQUFXO0FBQ2hCLGNBQU0sTUFBTSxLQUFLLE1BQU0sR0FBRyxHQUFHO0FBRTdCLFlBQUksb0JBQW9CLEtBQUssSUFBSSxFQUFHLEtBQUksTUFBTSxHQUFHO0FBQUEsaUJBQ3hDLFdBQVcsS0FBSyxJQUFJLEVBQUcsS0FBSSxLQUFLLEdBQUc7QUFBQSxZQUN2QyxLQUFJLE1BQU0sR0FBRztBQUFBLE1BQ3BCO0FBQUEsSUFDRjtBQUNBLFNBQUssUUFBUSxHQUFHLFFBQVEsS0FBSztBQUM3QixTQUFLLFFBQVEsR0FBRyxRQUFRLEtBQUs7QUFDN0IsU0FBSyxHQUFHLFFBQVEsQ0FBQyxTQUFTO0FBQ3hCLFVBQUksS0FBSyx5Q0FBcUIsSUFBSSxRQUFHO0FBQ3JDLFVBQUksVUFBVSxLQUFNLFNBQVE7QUFBQSxJQUM5QixDQUFDO0FBQ0QsU0FBSyxHQUFHLFNBQVMsQ0FBQyxVQUFVO0FBQzFCLFVBQUksS0FBSyw0Q0FBbUIsTUFBTSxPQUFPO0FBQ3pDLFVBQUksVUFBVSxLQUFNLFNBQVE7QUFBQSxJQUM5QixDQUFDO0FBQ0QsUUFBSSxLQUFLLDBEQUF1QixLQUFLLE9BQU8sR0FBRyxRQUFHO0FBRWxELGFBQVMsU0FBUyxHQUFHLFNBQVMsZUFBZSxVQUFVLGdCQUFnQjtBQUNyRSxZQUFNLE1BQU0sY0FBYztBQUMxQixVQUFJLE1BQU0sTUFBTSxRQUFRLEdBQUc7QUFDekIsWUFBSSxLQUFLLHNEQUFtQixNQUFNLEtBQUssQ0FBQyxRQUFHO0FBRTNDLGFBQUssTUFBTSxNQUFNLEVBQUUsTUFBTSxNQUFNO0FBQUEsUUFBQyxDQUFDO0FBQ2pDLGVBQU8sRUFBRSxJQUFJLE1BQU0sU0FBUyxxQkFBTTtBQUFBLE1BQ3BDO0FBQ0EsVUFBSSxDQUFDLE1BQU0sRUFBRyxRQUFPLEVBQUUsSUFBSSxPQUFPLFNBQVMsc0hBQXNDO0FBQUEsSUFDbkY7QUFDQSxXQUFPLEVBQUUsSUFBSSxPQUFPLFNBQVMsNkhBQW1DO0FBQUEsRUFDbEU7QUFNQSxXQUFTLFlBQXFDO0FBQzVDLFFBQUksQ0FBQyxTQUFTO0FBQ1osZ0JBQVUsT0FBTyxFQUFFLFFBQVEsTUFBTTtBQUMvQixrQkFBVTtBQUFBLE1BQ1osQ0FBQztBQUFBLElBQ0g7QUFDQSxXQUFPO0FBQUEsRUFDVDtBQU9BLFdBQVMsU0FBUyxLQUFzQjtBQUN0QyxRQUFJO0FBQ0YsY0FBUSxLQUFLLEtBQUssQ0FBQztBQUNuQixhQUFPO0FBQUEsSUFDVCxTQUFTLE9BQU87QUFFZCxhQUFRLE1BQWdDLFNBQVM7QUFBQSxJQUNuRDtBQUFBLEVBQ0Y7QUFPQSxpQkFBZSxnQkFBZ0IsU0FBaUM7QUFDOUQsUUFBSSxDQUFDLFNBQVM7QUFFWixVQUFJLFdBQVcsSUFBSTtBQUNqQixxQkFBYSxFQUFFLElBQUksR0FBRyxJQUFJLE9BQU8sU0FBUyxHQUFHO0FBQzdDLFlBQUksS0FBSyxxR0FBMEI7QUFBQSxNQUNyQztBQUNBLHdCQUFrQjtBQUNsQixzQkFBZ0I7QUFDaEI7QUFBQSxJQUNGO0FBRUEsUUFBSSxvQkFBb0IsUUFBUSxDQUFDLFNBQVMsZUFBZSxHQUFHO0FBQzFELFlBQU0sTUFBTTtBQUNaLG1CQUFhLEVBQUUsSUFBSSxHQUFHLElBQUksT0FBTyxTQUFTLEdBQUc7QUFDN0Msd0JBQWtCO0FBQ2xCLFVBQUksa0JBQWtCLElBQUssaUJBQWdCO0FBQzNDLFVBQUksS0FBSywyREFBbUIsR0FBRyxrR0FBa0I7QUFDakQ7QUFBQSxJQUNGO0FBRUEsUUFBSSxrQkFBa0IsUUFBUSxDQUFDLFNBQVMsYUFBYSxFQUFHLGlCQUFnQjtBQUV4RSxRQUFJLENBQUMsTUFBTSxTQUFTLEVBQUc7QUFDdkIsUUFBSSxLQUFLLElBQUksSUFBSSxrQkFBa0IsbUJBQW9CO0FBQ3ZELHNCQUFrQixLQUFLLElBQUk7QUFFM0IsVUFBTSxVQUFVLFdBQVcsTUFBTSxLQUFLLElBQUksSUFBSSxXQUFXLEtBQUs7QUFDOUQsUUFBSTtBQUNKLFFBQUk7QUFDRixhQUFPLE1BQU0sTUFBTSxVQUFVO0FBQUEsSUFDL0IsUUFBUTtBQUVOO0FBQUEsSUFDRjtBQUNBLHdCQUFvQixJQUFJO0FBQ3hCLFVBQU0sTUFBTSxNQUFNO0FBTWxCLFVBQU0sT0FBTyxDQUFDLFNBQW1DLEtBQUssUUFBUSxtQkFBbUIsS0FBSyxRQUFRO0FBRTlGLFVBQU0sV0FBVyxLQUFLO0FBQUEsTUFDcEIsQ0FBQyxTQUFTLEtBQUssSUFBSSxLQUFLLEtBQUssWUFBWSxRQUFRLE1BQU0sS0FBSyxRQUFRLE1BQU0sS0FBSyxRQUFRO0FBQUEsSUFDekY7QUFDQSxRQUFJLFVBQVU7QUFDWixZQUFNLE1BQU0sU0FBUztBQUNyQixVQUFJLFNBQVM7QUFDYixVQUFJO0FBQ0Ysa0JBQVUsTUFBTSxNQUFNLE9BQU8sR0FBRyxHQUFHO0FBQUEsTUFDckMsU0FBUyxPQUFPO0FBQ2QsWUFBSSxLQUFLLG9CQUFVLEdBQUcsd0NBQVcsTUFBZ0IsT0FBTyxFQUFFO0FBQUEsTUFDNUQ7QUFDQSxVQUFJLFFBQVE7QUFDVixxQkFBYTtBQUFBLFVBQ1gsSUFBSSxLQUFLLElBQUk7QUFBQSxVQUNiLElBQUk7QUFBQSxVQUNKLFNBQVMsT0FBTyxHQUFHLDZCQUFTLFNBQVMsR0FBRyw4Q0FBVyxHQUFHO0FBQUEsUUFDeEQ7QUFDQSwwQkFBa0I7QUFDbEIsd0JBQWdCO0FBQ2hCLFlBQUksS0FBSyxXQUFXLE9BQU87QUFBQSxNQUM3QixPQUFPO0FBRUwscUJBQWEsRUFBRSxJQUFJLEdBQUcsSUFBSSxPQUFPLFNBQVMsR0FBRztBQUM3QyxZQUFJLEtBQUssT0FBTyxHQUFHLDZCQUFTLFNBQVMsR0FBRyw4Q0FBVyxHQUFHLHNGQUFnQjtBQUFBLE1BQ3hFO0FBQ0E7QUFBQSxJQUNGO0FBRUEsVUFBTSxPQUFPLEtBQUssS0FBSyxDQUFDLFNBQVMsS0FBSyxZQUFZLEtBQUssYUFBYSxRQUFRLE1BQU0sS0FBSyxRQUFRLEdBQUc7QUFFbEcsVUFBTSxhQUNKLGtCQUFrQixRQUNsQixLQUFLLEtBQUssQ0FBQyxTQUFTLEtBQUssUUFBUSxpQkFBaUIsS0FBSyxZQUFZLEtBQUssYUFBYSxLQUFLLFFBQVEsRUFBRTtBQUN0RyxRQUFJLE1BQU07QUFDUix3QkFBa0IsS0FBSztBQUN2QixVQUFJLENBQUMsV0FBVyxJQUFJO0FBQ2xCLHFCQUFhLEVBQUUsSUFBSSxLQUFLLElBQUksR0FBRyxJQUFJLE1BQU0sU0FBUyxxQ0FBWSxLQUFLLEdBQUcsMkJBQU87QUFDN0UsWUFBSSxLQUFLLG1FQUFpQixLQUFLLEdBQUcsd0RBQVc7QUFBQSxNQUMvQztBQUFBLElBQ0YsV0FBVyxXQUFXLE1BQU0sQ0FBQyxXQUFXLENBQUMsWUFBWTtBQUNuRCxtQkFBYSxFQUFFLElBQUksR0FBRyxJQUFJLE9BQU8sU0FBUyxHQUFHO0FBRTdDLFlBQU0sU0FBUyxvQkFBb0IsUUFBUSxLQUFLLEtBQUssQ0FBQyxTQUFTLEtBQUssUUFBUSxtQkFBbUIsS0FBSyxRQUFRO0FBQzVHLFVBQUksQ0FBQyxPQUFRLG1CQUFrQjtBQUMvQixVQUFJLGtCQUFrQixRQUFRLENBQUMsS0FBSyxLQUFLLENBQUMsU0FBUyxLQUFLLFFBQVEsaUJBQWlCLEtBQUssUUFBUSxHQUFHO0FBQy9GLHdCQUFnQjtBQUFBLE1BQ2xCO0FBQ0EsVUFBSSxLQUFLLHdNQUF3QztBQUFBLElBQ25EO0FBQUEsRUFDRjtBQUVBLFNBQU87QUFBQSxJQUNMLE1BQU0sVUFBNEI7QUFDaEMsYUFBTyxNQUFNLEtBQU0sTUFBTSxNQUFNLFFBQVEsS0FBTyxNQUFNLGVBQWU7QUFBQSxJQUNyRTtBQUFBLElBQ0EsYUFBc0I7QUFDcEIsYUFBTyxZQUFZO0FBQUEsSUFDckI7QUFBQSxJQUNBLE9BQU87QUFBQSxJQUNQLFlBQXdDO0FBQ3RDLGFBQU8sTUFBTSxVQUFVLEVBQUUsS0FBSyxDQUFDLFNBQVM7QUFDdEMsNEJBQW9CLElBQUk7QUFDeEIsZUFBTztBQUFBLE1BQ1QsQ0FBQztBQUFBLElBQ0g7QUFBQSxJQUNBLGVBQWUsS0FBOEM7QUFDM0QsYUFBTyxNQUFNLGVBQWUsR0FBRyxFQUFFLEtBQUssQ0FBQyxTQUFTO0FBQzlDLFlBQUksS0FBTSxxQkFBb0IsQ0FBQyxJQUFJLENBQUM7QUFDcEMsZUFBTztBQUFBLE1BQ1QsQ0FBQztBQUFBLElBQ0g7QUFBQSxJQUNBLE1BQU0sVUFBVSxLQUFxQztBQUNuRCxZQUFNLE1BQU0sTUFBTTtBQUNsQixVQUFJLENBQUMsSUFBSyxRQUFPLE9BQU8sT0FBTyxnREFBYTtBQUU1QyxVQUFJLENBQUUsTUFBTSxNQUFNLFFBQVEsR0FBSTtBQUM1QixlQUFPO0FBQUEsVUFDTDtBQUFBLFVBQ0EsVUFBVSxrR0FBNEI7QUFBQSxRQUN4QztBQUFBLE1BQ0Y7QUFDQSxVQUFJO0FBQ0osVUFBSTtBQUNGLGVBQU8sTUFBTSxNQUFNLFVBQVU7QUFBQSxNQUMvQixTQUFTLE9BQU87QUFDZCxlQUFPLE9BQU8sT0FBTyx1REFBZSx5QkFBeUIsS0FBSyxDQUFDLEVBQUU7QUFBQSxNQUN2RTtBQUdBLFVBQUksQ0FBQyxLQUFLLEtBQUssQ0FBQyxTQUFTLEtBQUssUUFBUSxHQUFHLEtBQUssS0FBSyxLQUFLLENBQUMsU0FBUyxDQUFDLEtBQUssR0FBRyxHQUFHO0FBQzVFLGVBQU8sTUFBTSxRQUFRO0FBQUEsVUFDbkIsS0FBSyxJQUFJLE9BQU8sU0FBUztBQUN2QixnQkFBSSxLQUFLLElBQUssUUFBTztBQUNyQixnQkFBSTtBQUNGLHFCQUFRLE1BQU0sTUFBTSxlQUFlLEtBQUssR0FBRyxLQUFNO0FBQUEsWUFDbkQsUUFBUTtBQUNOLHFCQUFPO0FBQUEsWUFDVDtBQUFBLFVBQ0YsQ0FBQztBQUFBLFFBQ0g7QUFBQSxNQUNGO0FBQ0EsVUFBSSxPQUErQjtBQUNuQyxVQUFJLFNBQVM7QUFDYixVQUFJLE9BQU8sUUFBUSxZQUFZLE1BQU0sR0FBRztBQUV0QyxjQUFNLFFBQVEsS0FBSyxLQUFLLENBQUMsU0FBUyxLQUFLLFFBQVEsR0FBRztBQUNsRCxZQUFJLENBQUMsTUFBTyxRQUFPLE9BQU8sT0FBTyxnQkFBTSxHQUFHLDJFQUFlO0FBQ3pELFlBQUksQ0FBQyxNQUFNLElBQUssUUFBTyxPQUFPLE9BQU8sa0tBQXFDO0FBQzFFLFlBQUksTUFBTSxRQUFRLElBQUssUUFBTyxPQUFPLE9BQU8sb0RBQVksTUFBTSxHQUFHLHdDQUFVLEdBQUcsRUFBRTtBQUNoRixlQUFPO0FBQUEsTUFDVCxPQUFPO0FBQ0wsY0FBTSxPQUFPLGVBQWUsTUFBTSxHQUFHO0FBQ3JDLGVBQU8sS0FBSztBQUNaLGlCQUFTLEtBQUs7QUFBQSxNQUNoQjtBQUNBLFVBQUksQ0FBQyxLQUFNLFFBQU8sT0FBTyxPQUFPLE1BQU07QUFDdEMsMEJBQW9CLENBQUMsSUFBSSxDQUFDO0FBRTFCLFlBQU0sUUFBUSxvQkFBSSxJQUFZO0FBQzlCLGlCQUFXLFFBQVEsTUFBTTtBQUN2QixhQUFLLEtBQUssWUFBWSxLQUFLLGNBQWMsS0FBSyxRQUFRLEtBQUssSUFBSyxPQUFNLElBQUksS0FBSyxHQUFHO0FBQUEsTUFDcEY7QUFDQSxpQkFBVyxVQUFVLE9BQU87QUFDMUIsWUFBSTtBQUNGLGdCQUFNLFNBQVMsTUFBTSxNQUFNLE9BQU8sTUFBTTtBQUN4QyxjQUFJLENBQUMsT0FBTyxJQUFJO0FBQ2QsbUJBQU87QUFBQSxjQUNMO0FBQUEsY0FDQSxvRUFBa0IsTUFBTSw4Q0FBVyxPQUFPLE9BQU87QUFBQSxZQUNuRDtBQUFBLFVBQ0Y7QUFDQSxjQUFJLGtCQUFrQixPQUFRLGlCQUFnQjtBQUM5QyxjQUFJLG9CQUFvQixPQUFRLG1CQUFrQjtBQUNsRCxjQUFJLEtBQUssOERBQWlCLE1BQU0scUJBQU07QUFBQSxRQUN4QyxTQUFTLE9BQU87QUFDZCxpQkFBTztBQUFBLFlBQ0w7QUFBQSxZQUNBLG9FQUFrQixNQUFNLHdDQUFXLE1BQWdCLE9BQU87QUFBQSxVQUM1RDtBQUFBLFFBQ0Y7QUFBQSxNQUNGO0FBQ0EsVUFBSSxLQUFLLFlBQVksS0FBSyxXQUFXO0FBQ25DLDBCQUFrQixLQUFLO0FBQ3ZCLHFCQUFhLEVBQUUsSUFBSSxLQUFLLElBQUksR0FBRyxJQUFJLE1BQU0sU0FBUyxxQ0FBWSxLQUFLLEdBQUcsMkJBQU87QUFDN0UsZUFBTztBQUFBLE1BQ1Q7QUFDQSxVQUFJO0FBQ0YsY0FBTSxTQUFTLE1BQU0sTUFBTSxLQUFLLEtBQUssR0FBRztBQUN4QyxZQUFJLE9BQU8sR0FBSSxtQkFBa0IsS0FBSztBQUN0QyxlQUFPLE9BQU8sT0FBTyxJQUFJLE9BQU8sS0FBSywrQ0FBaUIsS0FBSyxHQUFHLFdBQU0saUNBQVEsT0FBTyxPQUFPLEVBQUU7QUFBQSxNQUM5RixTQUFTLE9BQU87QUFDZCxlQUFPLE9BQU8sT0FBTyxpQ0FBUyxNQUFnQixPQUFPLEVBQUU7QUFBQSxNQUN6RDtBQUFBLElBQ0Y7QUFBQSxJQUNBLE1BQU0sV0FBVyxLQUF1QztBQUN0RCxVQUFJLFNBQVMsT0FBTyxRQUFRLFlBQVksTUFBTSxJQUFJLE1BQU07QUFDeEQsVUFBSSxDQUFDLFFBQVE7QUFFWCxZQUFJO0FBQ0YsZ0JBQU0sT0FBTyxNQUFNLE1BQU0sVUFBVTtBQUNuQyxnQkFBTSxNQUFNLE1BQU07QUFDbEIsZ0JBQU0sUUFBUSxLQUFLLEtBQUssQ0FBQyxTQUFTLEtBQUssUUFBUSxRQUFRLEtBQUssWUFBWSxLQUFLLFVBQVU7QUFDdkYsbUJBQVMsT0FBTyxPQUFPO0FBQUEsUUFDekIsU0FBUyxPQUFPO0FBQ2QsaUJBQU8sRUFBRSxJQUFJLE9BQU8sU0FBUyx1REFBZSx5QkFBeUIsS0FBSyxDQUFDLEdBQUc7QUFBQSxRQUNoRjtBQUFBLE1BQ0Y7QUFDQSxVQUFJLENBQUMsT0FBUSxRQUFPLEVBQUUsSUFBSSxPQUFPLFNBQVMsa0hBQXdCO0FBQ2xFLFVBQUk7QUFDRixjQUFNLFNBQVMsTUFBTSxNQUFNLE9BQU8sTUFBTTtBQUN4QyxZQUFJLE9BQU8sSUFBSTtBQUNiLDBCQUFnQjtBQUNoQixjQUFJLG9CQUFvQixPQUFRLG1CQUFrQjtBQUNsRCx1QkFBYSxFQUFFLElBQUksS0FBSyxJQUFJLEdBQUcsSUFBSSxPQUFPLFNBQVMsMEJBQVcsTUFBTSxzQkFBTztBQUMzRSxjQUFJLEtBQUssV0FBVyxPQUFPO0FBQUEsUUFDN0IsT0FBTztBQUNMLGNBQUksS0FBSyxvQkFBVSxNQUFNLHdDQUFVLE9BQU8sV0FBVywwQkFBTSxFQUFFO0FBQUEsUUFDL0Q7QUFDQSxlQUFPO0FBQUEsTUFDVCxTQUFTLE9BQU87QUFDZCxlQUFPLEVBQUUsSUFBSSxPQUFPLFNBQVMsNkNBQVcsTUFBZ0IsT0FBTyxHQUFHO0FBQUEsTUFDcEU7QUFBQSxJQUNGO0FBQUEsSUFDQTtBQUFBLElBQ0EsTUFBTSxhQUFhLEtBQStCO0FBQ2hELFlBQU0sTUFBTSxNQUFNO0FBQ2xCLFlBQU0sT0FBTztBQUNiLFVBQUksT0FBTyxHQUFHLE1BQU0sS0FBSztBQUN2QixZQUFJLFNBQVMsTUFBTTtBQUNqQiwwQkFBZ0I7QUFDaEIsdUJBQWEsRUFBRSxJQUFJLEtBQUssSUFBSSxHQUFHLElBQUksTUFBTSxTQUFTLCtCQUFXLElBQUksMkRBQWMsR0FBRyxHQUFHO0FBQ3JGLGNBQUksS0FBSyxXQUFXLE9BQU87QUFBQSxRQUM3QjtBQUNBLGVBQU87QUFBQSxNQUNUO0FBQ0Esc0JBQWdCO0FBQ2hCLFVBQUksU0FBUztBQUNiLFVBQUksU0FBUyxNQUFNO0FBQ2pCLFlBQUksb0JBQW9CLEtBQU0sbUJBQWtCO0FBQ2hELFlBQUk7QUFDRixvQkFBVSxNQUFNLE1BQU0sT0FBTyxJQUFJLEdBQUc7QUFBQSxRQUN0QyxTQUFTLE9BQU87QUFDZCxjQUFJLEtBQUssOENBQVksTUFBZ0IsT0FBTztBQUFBLFFBQzlDO0FBQUEsTUFDRjtBQUNBLFlBQU0sT0FBTyxTQUFTLE9BQU8sS0FBSyxTQUFTLCtDQUFZLGFBQVEsSUFBSTtBQUNuRSxhQUFPLE9BQU8sT0FBTyw0QkFBUSxPQUFPLG9CQUFLLDhDQUFXLEdBQUcsdUNBQVMsSUFBSSxFQUFFLEVBQUU7QUFBQSxJQUMxRTtBQUFBLElBQ0EsYUFBNkQ7QUFDM0QsYUFBTyxNQUFNLFdBQVc7QUFBQSxJQUMxQjtBQUFBLElBQ0EsV0FBbUI7QUFDakIsYUFBTyxRQUFRLFNBQVM7QUFBQSxJQUMxQjtBQUFBLElBQ0EsTUFBTSxnQkFBeUM7QUFDN0MsWUFBTSxPQUFPLGNBQWMsSUFBSSxDQUFDO0FBQ2hDLFVBQUksQ0FBQyxLQUFLLFVBQVcsUUFBTyxFQUFFLElBQUksT0FBTyxTQUFTLEtBQUssT0FBTztBQUM5RCxVQUFJLE9BQU87QUFDVCxZQUFJO0FBQ0YsZ0JBQU0sS0FBSztBQUFBLFFBQ2IsUUFBUTtBQUFBLFFBRVI7QUFBQSxNQUNGLFdBQVcsTUFBTSxNQUFNLFFBQVEsR0FBRztBQUVoQyxjQUFNLE1BQU0sTUFBTSxlQUFlO0FBQ2pDLFlBQUksQ0FBQyxJQUFLLFFBQU8sRUFBRSxJQUFJLE9BQU8sU0FBUyw2SkFBcUM7QUFDNUUsWUFBSTtBQUNGLGtCQUFRLEtBQUssR0FBRztBQUFBLFFBQ2xCLFNBQVMsT0FBTztBQUNkLGlCQUFPLEVBQUUsSUFBSSxPQUFPLFNBQVMsa0VBQXNCLE1BQWdCLE9BQU8sR0FBRztBQUFBLFFBQy9FO0FBQUEsTUFDRjtBQUNBLGVBQVMsSUFBSSxHQUFHLElBQUksTUFBTyxNQUFNLE1BQU0sUUFBUSxHQUFJLEtBQUssRUFBRyxPQUFNLE1BQU0sR0FBRztBQUMxRSxVQUFJO0FBQ0YsUUFBQUUsWUFBV0YsTUFBSyxLQUFLLEtBQUssVUFBVSxZQUFZLENBQUM7QUFBQSxNQUNuRCxRQUFRO0FBQUEsTUFFUjtBQUNBLFlBQU0sV0FBVztBQUNqQixjQUFRLGFBQWEsaUJBQWlCLEdBQUcsSUFBSTtBQUM3QyxhQUFPLFVBQVU7QUFBQSxJQUNuQjtBQUFBLElBQ0E7QUFBQSxJQUNBLFFBQWM7QUFDWixtQkFBYSxFQUFFLElBQUksR0FBRyxJQUFJLE9BQU8sU0FBUyxHQUFHO0FBQzdDLHNCQUFnQjtBQUNoQix3QkFBa0I7QUFDbEIsb0JBQWM7QUFDZCx1QkFBaUI7QUFDakIsd0JBQWtCO0FBQ2xCLFlBQU0sV0FBVztBQUNqQixVQUFJLEtBQUssc0RBQW1CO0FBQUEsSUFDOUI7QUFBQSxJQUNBLFVBQWdCO0FBQ2QsWUFBTSxPQUFPO0FBQ2IsY0FBUTtBQUNSLFVBQUksQ0FBQyxRQUFRLEtBQUssYUFBYSxLQUFNO0FBQ3JDLFVBQUk7QUFDRixhQUFLLEtBQUs7QUFDVixZQUFJLEtBQUsseUZBQXdCO0FBQUEsTUFDbkMsUUFBUTtBQUFBLE1BRVI7QUFBQSxJQUNGO0FBQUEsSUFDQSxJQUFJLGNBQXVCO0FBQ3pCLGFBQU8sUUFBUSxLQUFLO0FBQUEsSUFDdEI7QUFBQSxJQUNBLElBQUksYUFBMkI7QUFDN0IsYUFBTztBQUFBLElBQ1Q7QUFBQSxJQUNBLElBQUksY0FBc0I7QUFDeEIsYUFBTztBQUFBLElBQ1Q7QUFBQSxJQUNBLElBQUksV0FBbUI7QUFDckIsYUFBTyxHQUFHLE1BQU0sS0FBSyxDQUFDO0FBQUEsSUFDeEI7QUFBQSxFQUNGO0FBQ0Y7OztBTmxzQkEsSUFBTSxxQkFBcUI7QUFDM0IsSUFBTSx1QkFBdUI7QUFHN0IsSUFBTSxnQkFBd0M7QUFBQSxFQUM1QyxPQUFPO0FBQUEsRUFDUCxRQUFRO0FBQUEsRUFDUixZQUFZO0FBQUEsRUFDWixnQkFBZ0I7QUFBQSxFQUNoQixzQkFBc0I7QUFBQSxFQUN0QixzQkFBc0I7QUFBQSxFQUN0QiwwQkFBMEI7QUFBQSxFQUMxQix5QkFBeUI7QUFDM0I7QUFVQSxTQUFTLGNBQWMsS0FBK0M7QUFDcEUsU0FBTztBQUFBLElBQ0wsQ0FBQyxTQUFTLElBQUksS0FBSztBQUFBLElBQ25CLENBQUMsVUFBVSxJQUFJLE1BQU07QUFBQSxJQUNyQixDQUFDLGNBQWMsSUFBSSxVQUFVO0FBQUEsSUFDN0IsQ0FBQyxnQkFBZ0IsSUFBSSxTQUFTLEdBQUc7QUFBQSxJQUNqQyxDQUFDLHNCQUFzQixJQUFJLFNBQVMsU0FBUztBQUFBLElBQzdDLENBQUMsc0JBQXNCLElBQUksU0FBUyxTQUFTO0FBQUEsSUFDN0MsQ0FBQywwQkFBMEIsSUFBSSxTQUFTLGFBQWE7QUFBQSxJQUNyRCxDQUFDLHlCQUF5QixJQUFJLFNBQVMsWUFBWTtBQUFBLEVBQ3JEO0FBQ0Y7QUFPQSxTQUFTLGtCQUFrQixPQUF3QztBQUNqRSxNQUFJLFVBQVUsT0FBVyxRQUFPO0FBQ2hDLE1BQUksT0FBTyxVQUFVLFNBQVUsUUFBTyxRQUFRLEtBQUssVUFBVSxLQUFLLElBQUk7QUFDdEUsU0FBTyxPQUFPLEtBQUs7QUFDckI7QUFTQSxTQUFTLHNCQUFzQixRQUFvQixPQUEyQjtBQUM1RSxRQUFNLE9BQU8sSUFBSSxJQUFJLGNBQWMsTUFBTSxDQUFDO0FBQzFDLFFBQU0sUUFBa0IsQ0FBQztBQUN6QixhQUFXLENBQUMsS0FBSyxLQUFLLEtBQUssY0FBYyxLQUFLLEdBQUc7QUFDL0MsVUFBTSxXQUFXLEtBQUssSUFBSSxHQUFHO0FBQzdCLFFBQUksYUFBYSxNQUFPO0FBQ3hCLFVBQU0sUUFBUSxjQUFjLEdBQUcsS0FBSztBQUNwQyxRQUFJLFFBQVEsMEJBQTBCO0FBQ3BDLFlBQU0sS0FBSyxHQUFHLEtBQUssZ0RBQWE7QUFDaEM7QUFBQSxJQUNGO0FBQ0EsVUFBTSxLQUFLLEdBQUcsS0FBSyxLQUFLLGtCQUFrQixRQUFRLENBQUMsV0FBTSxrQkFBa0IsS0FBSyxDQUFDLEVBQUU7QUFBQSxFQUNyRjtBQUNBLFNBQU8sTUFBTSxLQUFLLFFBQUc7QUFDdkI7QUFlTyxTQUFTLGNBQWMsUUFBZ0IsTUFBaUM7QUFDN0UsUUFBTSxNQUFNLE9BQU8sTUFBTSxNQUFNO0FBRS9CLE1BQUksTUFBa0IsV0FBVztBQUVqQyxNQUFJLGtCQUFrQjtBQUV0QixNQUFJLGtCQUFrQjtBQU10QixXQUFTLGNBQW9CO0FBQzNCLG1CQUFlLElBQUksU0FBUyxhQUFhO0FBQUEsRUFDM0M7QUFFQSxjQUFZO0FBTVosV0FBUyxtQkFBcUM7QUFDNUMsUUFBSSxDQUFDLElBQUksU0FBUyxJQUFLLFFBQU8sRUFBRSxTQUFTLElBQUksT0FBTyxJQUFJLFdBQVcsSUFBSSxTQUFTLElBQUksT0FBTyxNQUFNO0FBQ2pHLFdBQU8sbUJBQW1CLElBQUksU0FBUyxLQUFLLElBQUksS0FBSztBQUFBLEVBQ3ZEO0FBSUEsUUFBTSxXQUFXLGVBQWU7QUFBQSxJQUM5QixTQUFTLFFBQVE7QUFBQSxJQUNqQixVQUFVLE1BQU0saUJBQWlCO0FBQUEsSUFDakMsUUFBUSxNQUFNO0FBQUEsSUFDZCxLQUFLLE9BQU8sTUFBTSxVQUFVO0FBQUEsRUFDOUIsQ0FBQztBQUVELFFBQU0sV0FBNEIsc0JBQXNCO0FBQUEsSUFDdEQsS0FBSyxNQUFNLElBQUksU0FBUztBQUFBLElBQ3hCLE1BQU0sTUFBTSxJQUFJLFNBQVM7QUFBQSxJQUN6QixVQUFVLE1BQU0sSUFBSSxTQUFTO0FBQUEsSUFDN0IsT0FBTyxNQUFNLElBQUk7QUFBQSxJQUNqQixVQUFVLE1BQU0saUJBQWlCO0FBQUE7QUFBQSxJQUVqQyxjQUFjLENBQUMsSUFBWSxTQUF3QjtBQUNqRCxZQUFNLFdBQVcsRUFBRSxHQUFHLEtBQUssVUFBVSxFQUFFLEdBQUcsSUFBSSxVQUFVLGVBQWUsSUFBSSxjQUFjLEtBQUssRUFBRSxDQUFDO0FBQ2pHLGtCQUFZO0FBQUEsSUFDZDtBQUFBLElBQ0EsS0FBSyxPQUFPLE1BQU0sVUFBVTtBQUFBLEVBQzlCLENBQUM7QUFPRCxpQkFBZSx5QkFBMkM7QUFDeEQsUUFBSSxnQkFBaUIsUUFBTztBQUM1QixzQkFBa0I7QUFDbEIsUUFBSTtBQUVGLFVBQUksSUFBSSxTQUFTLElBQUssT0FBTSxTQUFTLG9CQUFvQjtBQUN6RCx3QkFBa0IsTUFBTSxTQUFTLFFBQVE7QUFBQSxJQUMzQyxRQUFRO0FBQ04sd0JBQWtCO0FBQUEsSUFDcEIsVUFBRTtBQUNBLHdCQUFrQjtBQUFBLElBQ3BCO0FBQ0EsUUFBSTtBQUNGLFlBQU0sU0FBUyxnQkFBZ0IsZUFBZTtBQUFBLElBQ2hELFFBQVE7QUFBQSxJQUVSO0FBQ0EsV0FBTztBQUFBLEVBQ1Q7QUFNQSxpQkFBZSxvQkFBbUM7QUFDaEQsVUFBTSxPQUFPLGNBQWMsSUFBSSxTQUFTLEdBQUc7QUFDM0MsUUFBSSxDQUFDLEtBQUssV0FBVztBQUNuQixVQUFJLEtBQUssZ0RBQWtCLEtBQUssTUFBTSxFQUFFO0FBQ3hDO0FBQUEsSUFDRjtBQUNBLFFBQUksTUFBTSxTQUFTLFFBQVEsR0FBRztBQUM1Qix3QkFBa0I7QUFDbEIsVUFBSSxLQUFLLHlDQUFnQjtBQUN6QjtBQUFBLElBQ0Y7QUFDQSxVQUFNLFNBQVMsTUFBTSxTQUFTLE1BQU07QUFDcEMsc0JBQWtCLE9BQU87QUFDekIsUUFBSSxLQUFLLDBDQUFpQixPQUFPLE9BQU8sRUFBRTtBQUFBLEVBQzVDO0FBTUEsaUJBQWUsZ0JBQStCO0FBQzVDLFFBQUksQ0FBQyxJQUFJLE9BQU87QUFDZCxVQUFJLEtBQUssOEVBQWtCO0FBQzNCO0FBQUEsSUFDRjtBQUNBLFFBQUksQ0FBRSxNQUFNLFNBQVMsUUFBUSxHQUFJO0FBQy9CLFVBQUksS0FBSyx1RUFBcUI7QUFDOUI7QUFBQSxJQUNGO0FBQ0EsVUFBTSxXQUFXLEtBQUssSUFBSSxJQUFJO0FBQzlCLGVBQVM7QUFDUCxZQUFNLFNBQVMsTUFBTSxTQUFTLFVBQVU7QUFDeEMsVUFBSSxPQUFPLEdBQUk7QUFDZixVQUFJLEtBQUssSUFBSSxLQUFLLFNBQVU7QUFDNUIsWUFBTSxJQUFJLFFBQVEsQ0FBQyxZQUFZLFdBQVcsU0FBUyxvQkFBb0IsQ0FBQztBQUFBLElBQzFFO0FBQUEsRUFDRjtBQU1BLFdBQVMsU0FBc0I7QUFDN0IsVUFBTSxPQUFvQixjQUFjLElBQUksU0FBUyxHQUFHO0FBQ3hELFVBQU0sT0FBTyxpQkFBaUI7QUFDOUIsVUFBTSxhQUFhLFNBQVMsV0FBVztBQUV2QyxTQUFLLHVCQUF1QjtBQUM1QixXQUFPO0FBQUEsTUFDTCxJQUFJO0FBQUEsTUFDSixPQUFPLElBQUk7QUFBQSxNQUNYLGFBQWEsU0FBUztBQUFBLE1BQ3RCLFVBQVU7QUFBQSxRQUNSLEtBQUssSUFBSSxTQUFTO0FBQUEsUUFDbEIsV0FBVyxLQUFLO0FBQUEsUUFDaEIsUUFBUSxLQUFLO0FBQUEsUUFDYixTQUFTLEtBQUs7QUFBQSxRQUNkLGVBQWUsS0FBSztBQUFBLFFBQ3BCLFNBQVMsS0FBSztBQUFBLFFBQ2QsT0FBTyxLQUFLO0FBQUEsUUFDWixTQUFTO0FBQUEsUUFDVCxVQUFVLFNBQVMsV0FBVztBQUFBLFFBQzlCLFdBQVcsSUFBSSxTQUFTO0FBQUEsUUFDeEIsTUFBTSxTQUFTO0FBQUEsUUFDZixPQUFPO0FBQUEsVUFDTCxLQUFLLFNBQVM7QUFBQSxVQUNkLFVBQVUsV0FBVztBQUFBLFVBQ3JCLFNBQVMsV0FBVztBQUFBLFVBQ3BCLE1BQU0sV0FBVztBQUFBLFVBQ2pCLGNBQWMsSUFBSSxTQUFTO0FBQUEsUUFDN0I7QUFBQSxRQUNBLFFBQVEsU0FBUztBQUFBLE1BQ25CO0FBQUEsTUFDQSxZQUFZLFdBQVc7QUFBQSxNQUN2QixjQUFjO0FBQUEsTUFDZCxNQUFNLE9BQU8sT0FBTyxHQUFHO0FBQUEsSUFDekI7QUFBQSxFQUNGO0FBTUEsaUJBQWUsZ0JBQTJEO0FBQ3hFLFVBQU0sU0FBUyxNQUFNLFNBQVMsTUFBTTtBQUNwQyxzQkFBa0IsT0FBTyxNQUFPLE1BQU0sU0FBUyxRQUFRO0FBQ3ZELFdBQU87QUFBQSxFQUNUO0FBT0EsaUJBQWUsZUFBZSxLQUF5RDtBQUNyRixVQUFNLFNBQVMsTUFBTSxTQUFTLFVBQVUsR0FBRztBQUMzQyxXQUFPLEVBQUUsSUFBSSxPQUFPLElBQUksU0FBUyxPQUFPLFFBQVE7QUFBQSxFQUNsRDtBQU9BLGlCQUFlLGVBQWUsS0FBeUQ7QUFDckYsV0FBTyxTQUFTLFdBQVcsR0FBRztBQUFBLEVBQ2hDO0FBUUEsaUJBQWUsb0JBQXlGO0FBQ3RHLFFBQUk7QUFDRixZQUFNLE9BQU8sTUFBTSxTQUFTLFVBQVU7QUFDdEMsWUFBTSxZQUFZLE1BQU0sUUFBUTtBQUFBLFFBQzlCLEtBQUssSUFBSSxPQUFPLFNBQVM7QUFDdkIsY0FBSSxLQUFLLGdCQUFNLEtBQUssR0FBRyw2QkFBYyxLQUFLLEdBQUcsRUFBRTtBQUMvQyxjQUFJLEtBQUssSUFBSyxRQUFPO0FBQ3JCLGNBQUk7QUFDRixtQkFBUSxNQUFNLFNBQVMsZUFBZSxLQUFLLEdBQUcsS0FBTTtBQUFBLFVBQ3RELFFBQVE7QUFFTixtQkFBTztBQUFBLFVBQ1Q7QUFBQSxRQUNGLENBQUM7QUFBQSxNQUNIO0FBQ0EsYUFBTztBQUFBLFFBQ0wsSUFBSTtBQUFBLFFBQ0osTUFBTTtBQUFBLFFBQ04sU0FBUyxVQUFVLFNBQVMsS0FBSztBQUFBLE1BQ25DO0FBQUEsSUFDRixTQUFTLE9BQU87QUFDZCxhQUFPLEVBQUUsSUFBSSxPQUFPLFNBQVMseUJBQXlCLEtBQUssR0FBRyxNQUFNLENBQUMsRUFBRTtBQUFBLElBQ3pFO0FBQUEsRUFDRjtBQU1BLGlCQUFlLG1CQUE4RDtBQUMzRSxVQUFNLE1BQU0sSUFBSSxNQUFNLEtBQUs7QUFDM0IsVUFBTSxRQUFRLElBQUksT0FBTyxLQUFLO0FBQzlCLFFBQUksQ0FBQyxhQUFhLEtBQUssR0FBRyxFQUFHLFFBQU8sRUFBRSxJQUFJLE9BQU8sU0FBUyxtRUFBc0I7QUFDaEYsUUFBSSxDQUFDLGFBQWEsS0FBSyxLQUFLLEVBQUcsUUFBTyxFQUFFLElBQUksT0FBTyxTQUFTLG1FQUFzQjtBQUNsRixRQUFJLFFBQVEsTUFBTyxRQUFPLEVBQUUsSUFBSSxPQUFPLFNBQVMseUZBQXdCO0FBQ3hFLFVBQU0sT0FBb0IsY0FBYyxJQUFJLFNBQVMsR0FBRztBQUN4RCxRQUFJLENBQUMsS0FBSyxVQUFXLFFBQU8sRUFBRSxJQUFJLE9BQU8sU0FBUyxLQUFLLE9BQU87QUFDOUQsUUFBSSxDQUFFLE1BQU0sU0FBUyxRQUFRLEVBQUksUUFBTyxFQUFFLElBQUksT0FBTyxTQUFTLG9GQUF3QjtBQUN0RixVQUFNLFNBQVMsTUFBTSxTQUFTLFFBQVE7QUFBQSxNQUNwQyxRQUFRLEVBQUUsTUFBTSxXQUFXLFFBQVEsTUFBTTtBQUFBLE1BQ3pDLE1BQU07QUFBQSxNQUNOLFFBQVE7QUFBQSxNQUNSLFFBQVE7QUFBQSxJQUNWLENBQUM7QUFDRCxRQUFJLE9BQU8sV0FBVyxRQUFRO0FBQzVCLFVBQUksS0FBSyxpRUFBZTtBQUN4QixhQUFPLEVBQUUsSUFBSSxNQUFNLFNBQVMsNkNBQVU7QUFBQSxJQUN4QztBQUNBLFFBQUksS0FBSyx5REFBWSxPQUFPLE9BQU8sRUFBRTtBQUNyQyxXQUFPLEVBQUUsSUFBSSxPQUFPLFNBQVMsT0FBTyxRQUFRO0FBQUEsRUFDOUM7QUFPQSxpQkFBZSx3QkFBbUU7QUFDaEYsVUFBTSxTQUFTLE1BQU0sU0FBUyxjQUFjO0FBQzVDLHNCQUFrQixPQUFPLE1BQU8sTUFBTSxTQUFTLFFBQVE7QUFDdkQsV0FBTztBQUFBLEVBQ1Q7QUFPQSxpQkFBZSxjQUF5RDtBQUN0RSxVQUFNLE1BQU0sVUFBVSxRQUFRLE1BQU0sQ0FBQztBQUNyQyxXQUFPLElBQUksUUFBUSxDQUFDLFlBQVk7QUFDOUIsWUFBTSxRQUFRRyxPQUFNLGdCQUFnQixDQUFDLEdBQUcsR0FBRyxFQUFFLFVBQVUsTUFBTSxPQUFPLFNBQVMsQ0FBQztBQUM5RSxZQUFNLEtBQUssU0FBUyxDQUFDLFVBQWlCO0FBQ3BDLFlBQUksS0FBSywrREFBYSxNQUFNLE9BQU8sRUFBRTtBQUNyQyxnQkFBUSxFQUFFLElBQUksT0FBTyxTQUFTLHlEQUFZLE1BQU0sT0FBTyxHQUFHLENBQUM7QUFBQSxNQUM3RCxDQUFDO0FBQ0QsWUFBTSxLQUFLLFNBQVMsTUFBTTtBQUN4QixjQUFNLE1BQU07QUFDWixnQkFBUSxFQUFFLElBQUksTUFBTSxTQUFTLG1EQUFXLEdBQUcsR0FBRyxDQUFDO0FBQUEsTUFDakQsQ0FBQztBQUFBLElBQ0gsQ0FBQztBQUFBLEVBQ0g7QUFFQSxTQUFPO0FBQUE7QUFBQTtBQUFBO0FBQUE7QUFBQSxJQUtMLFFBQXVCO0FBQ3JCLGNBQVEsWUFBWTtBQUNsQixZQUFJLElBQUksU0FBUyxVQUFXLE9BQU0sa0JBQWtCO0FBQ3BELFlBQUksSUFBSSxXQUFZLE9BQU0sY0FBYztBQUFBLE1BQzFDLEdBQUcsRUFBRSxNQUFNLENBQUMsVUFBbUI7QUFDN0IsWUFBSSxLQUFLLHlFQUFtQixNQUFnQixPQUFPO0FBQUEsTUFDckQsQ0FBQztBQUFBLElBQ0g7QUFBQSxJQUNBLE9BQWE7QUFDWCxlQUFTLFFBQVE7QUFBQSxJQUNuQjtBQUFBLElBQ0E7QUFBQSxJQUNBLFNBQStEO0FBQzdELGFBQU8sRUFBRSxJQUFJLE1BQU0sUUFBUSxLQUFLLFlBQVksV0FBVyxFQUFFO0FBQUEsSUFDM0Q7QUFBQSxJQUNBLEtBQUssT0FBdUU7QUFDMUUsWUFBTSxTQUFTO0FBQ2YsWUFBTSxXQUFXLFlBQVksS0FBSyxLQUFLLENBQUM7QUFDeEMsa0JBQVk7QUFDWixZQUFNLFVBQVUsc0JBQXNCLFFBQVEsR0FBRztBQUNqRCxVQUFJLEtBQUssVUFBVSx1Q0FBUyxPQUFPLEtBQUssOERBQVk7QUFDcEQsYUFBTyxFQUFFLElBQUksTUFBTSxRQUFRLEtBQUssUUFBUSxPQUFPLEVBQUU7QUFBQSxJQUNuRDtBQUFBLElBQ0EsS0FBSyxRQUFRLEtBQXFDO0FBQ2hELGFBQU8sRUFBRSxJQUFJLE1BQU0sTUFBTSxPQUFPLE9BQU8sS0FBSyxFQUFFO0FBQUEsSUFDaEQ7QUFBQSxJQUNBLFFBQStEO0FBRTdELGVBQVMsTUFBTTtBQUNmLHdCQUFrQjtBQUNsQixVQUFJO0FBQ0YsUUFBQUMsUUFBTyxRQUFRLEdBQUcsRUFBRSxXQUFXLE1BQU0sT0FBTyxLQUFLLENBQUM7QUFBQSxNQUNwRCxTQUFTLE9BQU87QUFDZCxZQUFJLEtBQUsscUVBQWUsTUFBZ0IsT0FBTyxFQUFFO0FBQUEsTUFDbkQ7QUFDQSxhQUFPLE1BQU07QUFDYixZQUFNLFdBQVc7QUFDakIsVUFBSSxLQUFLLG9IQUFxQjtBQUM5QixhQUFPLEVBQUUsSUFBSSxNQUFNLFFBQVEsS0FBSyxRQUFRLE9BQU8sRUFBRTtBQUFBLElBQ25EO0FBQUEsSUFDQTtBQUFBLElBQ0EsU0FBUyxLQUFnRjtBQUN2RixZQUFNLE9BQW9CLGNBQWMsT0FBTyxRQUFRLFdBQVcsTUFBTSxFQUFFO0FBQzFFLGFBQU8sRUFBRSxJQUFJLE1BQU0sV0FBVyxLQUFLLFdBQVcsUUFBUSxLQUFLLFFBQVEsU0FBUyxLQUFLLFFBQVE7QUFBQSxJQUMzRjtBQUFBLElBQ0E7QUFBQSxJQUNBO0FBQUEsSUFDQTtBQUFBLElBQ0E7QUFBQSxJQUNBO0FBQUEsSUFDQTtBQUFBLElBQ0EsbUJBQWtFO0FBQ2hFLGFBQU8sRUFBRSxJQUFJLE1BQU0sVUFBVSxTQUFTLFNBQVMsR0FBRyxNQUFNLElBQUksU0FBUyxhQUFhO0FBQUEsSUFDcEY7QUFBQSxJQUNBLFdBQTZCO0FBQzNCLGFBQU8saUJBQWlCO0FBQUEsSUFDMUI7QUFBQSxJQUNBO0FBQUEsRUFDRjtBQUNGOzs7QVFuZk8sU0FBUyxlQUFlLFNBQXNDO0FBQ25FLFFBQU0sRUFBRSxXQUFXLFFBQVEsUUFBUSxTQUFTLFFBQVEsSUFBSTtBQVN4RCxXQUFTLEtBQUssS0FBbUIsTUFBYyxNQUFxQjtBQUNsRSxRQUFJO0FBQ0YsVUFBSSxhQUFhO0FBQ2pCLFVBQUksWUFBWSxnQkFBZ0IsaUNBQWlDO0FBQ2pFLFVBQUksWUFBWSxpQkFBaUIsVUFBVTtBQUMzQyxVQUFJLE1BQU0sS0FBSyxVQUFVLElBQUksQ0FBQztBQUFBLElBQ2hDLFFBQVE7QUFBQSxJQUVSO0FBQUEsRUFDRjtBQU9BLGlCQUFlLFNBQVMsS0FBb0M7QUFDMUQsUUFBSSxPQUFPO0FBQ1gsUUFBSTtBQUNGLHVCQUFpQixTQUFTLElBQUssU0FBUSxPQUFPLFVBQVUsV0FBVyxRQUFRLE9BQU8sS0FBSyxLQUFLLEVBQUUsU0FBUyxNQUFNO0FBQUEsSUFDL0csUUFBUTtBQUNOLGFBQU8sQ0FBQztBQUFBLElBQ1Y7QUFDQSxRQUFJO0FBQ0YsYUFBTyxLQUFLLE1BQU0sUUFBUSxJQUFJO0FBQUEsSUFDaEMsUUFBUTtBQUNOLGFBQU8sQ0FBQztBQUFBLElBQ1Y7QUFBQSxFQUNGO0FBT0EsV0FBUyxNQUFNLE1BQW1DO0FBQ2hELFVBQU0sTUFBTSxRQUFRLE9BQU8sU0FBUyxXQUFZLE9BQW1DLENBQUM7QUFDcEYsVUFBTSxRQUFRLE9BQU8sSUFBSSxRQUFRLFdBQVcsSUFBSSxNQUFNLE9BQU8sSUFBSSxHQUFHO0FBQ3BFLFdBQU8sT0FBTyxVQUFVLEtBQUssS0FBSyxRQUFRLElBQUksUUFBUTtBQUFBLEVBQ3hEO0FBUUEsaUJBQWUsT0FBTyxLQUFtQixTQUEwRDtBQUNqRyxRQUFJO0FBQ0YsWUFBTSxTQUFTLE1BQU0sUUFBUTtBQUM3QixVQUFJLFdBQVcsT0FBVyxNQUFLLEtBQUssS0FBSyxNQUFNO0FBQUEsSUFDakQsU0FBUyxPQUFPO0FBQ2QsV0FBSyxLQUFLLEtBQUssRUFBRSxJQUFJLE9BQU8sU0FBUyxPQUFRLE9BQWlCLFdBQVcsT0FBTyxLQUFLLENBQUMsRUFBRSxDQUFDO0FBQUEsSUFDM0Y7QUFBQSxFQUNGO0FBUUEsV0FBUyxNQUFNLE1BQWMsU0FBd0I7QUFDbkQ7QUFBQSxNQUNFLE1BQ0UsVUFBVSxTQUFTO0FBQUEsUUFDakIsTUFBTTtBQUFBLFFBQ04sTUFBTSxTQUFTO0FBQUEsUUFDZixTQUFTLENBQUMsS0FBSyxRQUFRO0FBQ3JCLGVBQUssT0FBTyxLQUFLLE1BQU0sUUFBUSxLQUFLLEdBQUcsQ0FBQztBQUFBLFFBQzFDO0FBQUEsTUFDRixDQUFDO0FBQUEsTUFDSCxzQkFBWSxJQUFJO0FBQUEsSUFDbEI7QUFBQSxFQUNGO0FBT0EsV0FBUyxTQUFTLEtBQTBCO0FBQzFDLFFBQUk7QUFDRixZQUFNLFFBQVEsSUFBSSxJQUFJLElBQUksT0FBTyxLQUFLLFVBQVUsRUFBRSxhQUFhLElBQUksT0FBTztBQUMxRSxVQUFJLE1BQU8sUUFBTyxLQUFLLElBQUksR0FBRyxLQUFLLElBQUksS0FBSyxPQUFPLEtBQUssS0FBSyxHQUFHLENBQUM7QUFBQSxJQUNuRSxRQUFRO0FBQUEsSUFFUjtBQUNBLFdBQU87QUFBQSxFQUNUO0FBVUEsV0FBUyxZQUFZLE1BQWMsU0FBaUY7QUFDbEgsVUFBTSxPQUFPLFNBQVM7QUFDdEI7QUFBQSxNQUNFLE1BQ0UsVUFBVSxTQUFTO0FBQUEsUUFDakIsTUFBTTtBQUFBLFFBQ04sTUFBTTtBQUFBLFFBQ04sU0FBUyxDQUFDLEtBQUssUUFBUTtBQUNyQixlQUFLLE9BQU8sS0FBSyxNQUFNO0FBQ3JCLGtCQUFNLFNBQVMsV0FBVyxLQUFLLEdBQUcsSUFBSSxHQUFHO0FBQ3pDLGdCQUFJLFdBQVcsS0FBTSxRQUFPLEVBQUUsSUFBSSxPQUFPLFNBQVMsOEJBQVU7QUFDNUQsbUJBQU8sUUFBUSxRQUFRLEdBQUc7QUFBQSxVQUM1QixDQUFDO0FBQUEsUUFDSDtBQUFBLE1BQ0YsQ0FBQztBQUFBLE1BQ0gsc0JBQVksSUFBSTtBQUFBLElBQ2xCO0FBQUEsRUFDRjtBQVFBLFdBQVMsV0FBVyxLQUFrQixNQUE2QjtBQUNqRSxVQUFNLFFBQVEsSUFBSSxPQUFPLEtBQUssTUFBTSxHQUFHLEVBQUUsQ0FBQyxLQUFLO0FBQy9DLFFBQUksQ0FBQyxLQUFLLFdBQVcsSUFBSSxFQUFHLFFBQU87QUFDbkMsVUFBTSxPQUFPLEtBQUssTUFBTSxLQUFLLE1BQU07QUFDbkMsUUFBSSxTQUFTLEdBQUksUUFBTztBQUN4QixRQUFJO0FBQ0YsYUFBTyxtQkFBbUIsSUFBSTtBQUFBLElBQ2hDLFFBQVE7QUFDTixhQUFPO0FBQUEsSUFDVDtBQUFBLEVBQ0Y7QUFPQSxXQUFTLFlBQVksTUFBb0Q7QUFDdkUsVUFBTSxNQUFNLFFBQVEsT0FBTyxTQUFTLFdBQVksT0FBbUMsQ0FBQztBQUNwRixVQUFNLFFBQTZDLENBQUM7QUFDcEQsUUFBSSxPQUFPLElBQUksU0FBUyxVQUFXLE9BQU0sT0FBTyxJQUFJO0FBQ3BELFFBQUksT0FBTyxJQUFJLFVBQVUsVUFBVyxPQUFNLFFBQVEsSUFBSTtBQUN0RCxXQUFPO0FBQUEsRUFDVDtBQVFBLFdBQVMsV0FBVyxLQUFrQkMsT0FBc0I7QUFDMUQsUUFBSTtBQUNGLGFBQU8sSUFBSSxJQUFJLElBQUksT0FBTyxLQUFLLFVBQVUsRUFBRSxhQUFhLElBQUlBLEtBQUksS0FBSztBQUFBLElBQ3ZFLFFBQVE7QUFDTixhQUFPO0FBQUEsSUFDVDtBQUFBLEVBQ0Y7QUFFQSxRQUFNLFdBQVcsTUFBTSxRQUFRLE9BQU8sQ0FBQztBQUV2QyxRQUFNLFdBQVcsT0FBTyxRQUFRO0FBRTlCLFFBQUksSUFBSSxXQUFXLE9BQVEsUUFBTyxRQUFRLE9BQU87QUFDakQsV0FBTyxRQUFRLEtBQUssTUFBTSxTQUFTLEdBQUcsQ0FBQztBQUFBLEVBQ3pDLENBQUM7QUFFRCxRQUFNLFNBQVMsQ0FBQyxRQUFRLFFBQVEsS0FBSyxTQUFTLEdBQUcsQ0FBQyxDQUFDO0FBR25ELFFBQU0sVUFBVSxDQUFDLFFBQVMsSUFBSSxXQUFXLFNBQVMsUUFBUSxNQUFNLElBQUksRUFBRSxJQUFJLE9BQU8sU0FBUyx5REFBaUIsQ0FBRTtBQUc3RztBQUFBLElBQU07QUFBQSxJQUFjLENBQUMsUUFDbkIsSUFBSSxXQUFXLFNBQVMsUUFBUSxZQUFZLElBQUksRUFBRSxJQUFJLE9BQU8sU0FBUywrREFBa0I7QUFBQSxFQUMxRjtBQUVBLFFBQU0sbUJBQW1CLENBQUMsUUFBUTtBQUNoQyxRQUFJLE1BQU07QUFDVixRQUFJO0FBQ0YsWUFBTSxJQUFJLElBQUksSUFBSSxPQUFPLEtBQUssVUFBVSxFQUFFLGFBQWEsSUFBSSxLQUFLLEtBQUs7QUFBQSxJQUN2RSxRQUFRO0FBQUEsSUFFUjtBQUNBLFdBQU8sUUFBUSxTQUFTLEdBQUc7QUFBQSxFQUM3QixDQUFDO0FBRUQsUUFBTSxtQkFBbUIsWUFBWTtBQUNuQyxVQUFNLFNBQVMsTUFBTSxRQUFRLGNBQWM7QUFFM0MsUUFBSSxPQUFPLEdBQUksU0FBUSxNQUFNO0FBQzdCLFdBQU87QUFBQSxFQUNULENBQUM7QUFFRCxRQUFNLG9CQUFvQixPQUFPLFFBQVEsUUFBUSxlQUFlLE1BQU0sTUFBTSxTQUFTLEdBQUcsQ0FBQyxDQUFDLENBQUM7QUFDM0YsUUFBTSxvQkFBb0IsT0FBTyxRQUFRLFFBQVEsZUFBZSxNQUFNLE1BQU0sU0FBUyxHQUFHLENBQUMsQ0FBQyxDQUFDO0FBRTNGLFFBQU0sdUJBQXVCLE1BQU0sUUFBUSxrQkFBa0IsQ0FBQztBQUU5RCxRQUFNLHVCQUF1QixNQUFNLFFBQVEsaUJBQWlCLENBQUM7QUFFN0QsUUFBTSw0QkFBNEIsTUFBTSxRQUFRLHNCQUFzQixDQUFDO0FBRXZFLFFBQU0sc0JBQXNCLE1BQU0sUUFBUSxpQkFBaUIsQ0FBQztBQUk1RCxRQUFNLFdBQVcsT0FBTyxFQUFFLElBQUksTUFBTSxPQUFPLFFBQVEsT0FBTyxZQUFZLEdBQUcsT0FBTyxRQUFRLE9BQU8sS0FBSyxFQUFFLEVBQUU7QUFFeEcsUUFBTSxhQUFhLE9BQU8sRUFBRSxJQUFJLE1BQU0sR0FBRyxRQUFRLGNBQWMsRUFBRSxFQUFFO0FBRW5FLFFBQU0sU0FBUyxDQUFDLFFBQVE7QUFDdEIsVUFBTSxTQUFTLFdBQVcsS0FBSyxRQUFRO0FBQ3ZDLFdBQU8sRUFBRSxJQUFJLE1BQU0sTUFBTSxRQUFRLEtBQUssS0FBSyxXQUFXLEtBQUssU0FBWSxNQUFNLEVBQUU7QUFBQSxFQUNqRixDQUFDO0FBRUQsY0FBWSxXQUFXLE9BQU8sUUFBUSxRQUFRO0FBQzVDLFNBQUssSUFBSSxVQUFVLE9BQU8sWUFBWSxNQUFNLE1BQU8sUUFBTyxFQUFFLElBQUksT0FBTyxTQUFTLHdEQUFnQjtBQUNoRyxXQUFPLEVBQUUsSUFBSSxNQUFNLEdBQUcsUUFBUSxVQUFVLFFBQVEsWUFBWSxNQUFNLFNBQVMsR0FBRyxDQUFDLENBQUMsRUFBRTtBQUFBLEVBQ3BGLENBQUM7QUFHRCxjQUFZLFNBQVMsT0FBTyxRQUFRLFFBQVE7QUFDMUMsU0FBSyxJQUFJLFVBQVUsT0FBTyxZQUFZLE1BQU0sU0FBVSxRQUFPLEVBQUUsSUFBSSxPQUFPLFNBQVMsMkRBQW1CO0FBQ3RHLFdBQU8sRUFBRSxJQUFJLE1BQU0sR0FBSSxNQUFNLFFBQVEsV0FBVyxRQUFRLEtBQUssRUFBRztBQUFBLEVBQ2xFLENBQUM7QUFDSDs7O0FDM0xBLFNBQVMsWUFBWSxJQUEyQjtBQUM5QyxTQUFPLElBQUksUUFBYyxDQUFDLFlBQVk7QUFDcEMsVUFBTSxRQUFRLFdBQVcsU0FBUyxFQUFFO0FBQ3BDLFVBQU0sUUFBUTtBQUFBLEVBQ2hCLENBQUM7QUFDSDtBQU1BLFNBQVMsdUJBQTZDO0FBQ3BELFFBQU0sWUFBYSxXQUF1QztBQUMxRCxNQUFJLE9BQU8sY0FBYyxXQUFZLFFBQU87QUFDNUMsUUFBTSxPQUFPO0FBQ2IsU0FBTyxDQUFDLFFBQTJCLElBQUksS0FBSyxHQUFHO0FBQ2pEO0FBT0EsU0FBUyxPQUFPLEtBQXFCO0FBQ25DLE1BQUk7QUFDRixXQUFPLElBQUksSUFBSSxHQUFHLEVBQUU7QUFBQSxFQUN0QixRQUFRO0FBQ04sV0FBTztBQUFBLEVBQ1Q7QUFDRjtBQVFBLFNBQVMsVUFBVSxPQUFlLE9BQXVCO0FBQ3ZELFFBQU0sUUFBUSxNQUFNLEtBQUs7QUFDekIsTUFBSSxVQUFVLEdBQUksUUFBTztBQUN6QixTQUFPLEdBQUcsS0FBSyxHQUFHLE1BQU0sU0FBUyxHQUFHLElBQUksTUFBTSxHQUFHLGdCQUFnQixtQkFBbUIsS0FBSyxDQUFDO0FBQzVGO0FBT08sU0FBUyxrQkFBa0IsU0FBMEM7QUFDMUUsUUFBTSxNQUFNLFFBQVEsT0FBTyxLQUFLO0FBQ2hDLFFBQU0sTUFBTSxRQUFRO0FBQ3BCLFFBQU0sY0FBYyxLQUFLLElBQUksR0FBRyxRQUFRLGVBQWUsR0FBSTtBQUMzRCxRQUFNLGFBQWEsS0FBSyxJQUFJLGFBQWEsUUFBUSxjQUFjLEdBQU07QUFDckUsUUFBTSxVQUFVLEtBQUssSUFBSSxHQUFHLFFBQVEsV0FBVyxHQUFNO0FBQ3JELFFBQU0sbUJBQW1CLEtBQUssSUFBSSxHQUFHLFFBQVEsb0JBQW9CLEdBQU07QUFDdkUsUUFBTSxPQUFPLFFBQVEsUUFBUTtBQUM3QixRQUFNLFVBQWdDLFFBQVEsVUFBVSxxQkFBcUI7QUFFN0UsTUFBSSxVQUFVO0FBQ2QsTUFBSSxVQUFVO0FBQ2QsTUFBSSxZQUFZO0FBQ2hCLE1BQUksV0FBVztBQUNmLE1BQUksV0FBVztBQUNmLE1BQUksY0FBYztBQUNsQixNQUFJLG1CQUFtQjtBQUN2QixNQUFJLFdBQTBCLFFBQVEsUUFBUTtBQUU5QyxNQUFJLGlCQUFnQztBQUVwQyxNQUFJLFVBQTRCO0FBRWhDLE1BQUksVUFBc0IsTUFBTTtBQUFBLEVBQUM7QUFDakMsUUFBTSxhQUFhLElBQUksUUFBYyxDQUFDLFlBQVk7QUFDaEQsY0FBVTtBQUFBLEVBQ1osQ0FBQztBQU9ELGlCQUFlLFdBQVcsSUFBMkI7QUFDbkQsVUFBTSxRQUFRLEtBQUssQ0FBQyxLQUFLLEVBQUUsR0FBRyxVQUFVLENBQUM7QUFBQSxFQUMzQztBQU9BLFdBQVMsY0FBYyxNQUFxQjtBQUMxQyxRQUFJLE9BQU8sU0FBUyxTQUFVO0FBQzlCLFFBQUk7QUFDSixRQUFJO0FBQ0YsZUFBUyxLQUFLLE1BQU0sSUFBSTtBQUFBLElBQzFCLFFBQVE7QUFDTixXQUFLLEtBQUssb0VBQXVCO0FBQ2pDO0FBQUEsSUFDRjtBQUNBLFFBQUksV0FBVyxRQUFRLE9BQU8sV0FBVyxZQUFZLE1BQU0sUUFBUSxNQUFNLEVBQUc7QUFDNUUsVUFBTSxLQUFLO0FBRVgsUUFBSSxPQUFPLEdBQUcsU0FBUyxZQUFZLEdBQUcsU0FBUyxHQUFJO0FBQ25ELFFBQUksT0FBTyxHQUFHLGNBQWMsU0FBVTtBQUV0QyxVQUFNLFlBQVksUUFBUSxhQUFhLElBQUksS0FBSztBQUNoRCxRQUFJLGFBQWEsSUFBSTtBQUNuQixZQUFNLE9BQU8sR0FBRztBQUNoQixVQUFJLFNBQVMsVUFBYSxTQUFTLFFBQVEsT0FBTyxJQUFJLE1BQU0sVUFBVTtBQUNwRSxhQUFLLE1BQU0sdURBQXlCLE9BQU8sSUFBSSxDQUFDLHNCQUFPLFFBQVEsb0VBQWE7QUFFNUUsMkJBQW1CO0FBQ25CLFlBQUk7QUFDRixtQkFBUyxNQUFNO0FBQUEsUUFDakIsUUFBUTtBQUFBLFFBRVI7QUFDQTtBQUFBLE1BQ0Y7QUFBQSxJQUNGO0FBQ0EsWUFBUSxRQUFRLEVBQWlCO0FBQUEsRUFDbkM7QUFPQSxXQUFTLFlBQVksTUFBcUIsUUFBc0M7QUFDOUUsV0FBTyxJQUFJLFFBQWMsQ0FBQyxZQUFZO0FBQ3BDLFlBQU0sTUFBTSxVQUFVLE9BQU8sT0FBTyxPQUFPLE9BQU87QUFDbEQsVUFBSTtBQUNKLFVBQUk7QUFDRixlQUFPLEtBQUssR0FBRztBQUFBLE1BQ2pCLFNBQVMsS0FBSztBQUNaLGFBQUssS0FBSywrRUFBd0IsZUFBZSxRQUFRLElBQUksVUFBVSxPQUFPLEdBQUcsQ0FBQyxFQUFFO0FBQ3BGLDRCQUFvQjtBQUNwQixnQkFBUTtBQUNSO0FBQUEsTUFDRjtBQUNBLGdCQUFVO0FBQ1YsVUFBSSxVQUFVO0FBQ2QsVUFBSSxTQUFTO0FBR2IsWUFBTSxTQUFTLE1BQVk7QUFDekIsWUFBSSxRQUFTO0FBQ2Isa0JBQVU7QUFDVixxQkFBYSxLQUFLO0FBQ2xCLFlBQUksWUFBWSxLQUFNLFdBQVU7QUFDaEMsZ0JBQVE7QUFBQSxNQUNWO0FBR0EsWUFBTSxRQUFRLFdBQVcsTUFBTTtBQUM3QixhQUFLLEtBQUssMkNBQWtCLGdCQUFnQix3Q0FBVTtBQUN0RCxZQUFJO0FBQ0YsZUFBSyxNQUFNO0FBQUEsUUFDYixRQUFRO0FBQUEsUUFFUjtBQUFBLE1BQ0YsR0FBRyxnQkFBZ0I7QUFDbkIsWUFBTSxRQUFRO0FBRWQsV0FBSyxpQkFBaUIsUUFBUSxNQUFNO0FBQ2xDLHFCQUFhLEtBQUs7QUFDbEIsaUJBQVM7QUFDVCxvQkFBWTtBQUNaLDJCQUFtQjtBQUNuQixjQUFNLEtBQUssSUFBSTtBQUNmLFlBQUksQ0FBQyxVQUFVO0FBQ2IscUJBQVc7QUFDWCxlQUFLLEtBQUssMERBQWtCLE9BQU8sT0FBTyxLQUFLLENBQUMsRUFBRTtBQUNsRCxrQkFBUSxVQUFVO0FBQUEsUUFDcEIsT0FBTztBQUNMLGdCQUFNLE9BQU87QUFDYixjQUFJLFNBQVMsTUFBTTtBQUNqQixpQkFBSyxLQUFLLHVFQUFxQixLQUFLLE9BQU8sS0FBSyxRQUFRLEdBQUksQ0FBQyxlQUFLO0FBQ2xFLG9CQUFRLGNBQWMsRUFBRSxNQUFNLElBQUksR0FBRyxDQUFDO0FBQUEsVUFDeEM7QUFDQSwyQkFBaUI7QUFBQSxRQUNuQjtBQUFBLE1BQ0YsQ0FBQztBQUVELFdBQUssaUJBQWlCLFdBQVcsQ0FBQyxVQUFVO0FBQzFDLFlBQUksT0FBUSxlQUFjLE1BQU0sSUFBSTtBQUFBLE1BQ3RDLENBQUM7QUFFRCxXQUFLLGlCQUFpQixTQUFTLE1BQU07QUFDbkMsWUFBSSxPQUFRO0FBQ1osYUFBSyxLQUFLLHFDQUFpQixPQUFPLE9BQU8sS0FBSyxDQUFDLHdEQUFXO0FBRzFELFlBQUk7QUFDRixlQUFLLE1BQU07QUFBQSxRQUNiLFFBQVE7QUFBQSxRQUVSO0FBQ0EsZUFBTztBQUFBLE1BQ1QsQ0FBQztBQUVELFdBQUssaUJBQWlCLFNBQVMsTUFBTTtBQUNuQyxZQUFJLFFBQVE7QUFDVixtQkFBUztBQUNULHNCQUFZO0FBQ1osMkJBQWlCLElBQUk7QUFBQSxRQUN2QixPQUFPO0FBQ0wsOEJBQW9CO0FBQUEsUUFDdEI7QUFDQSxlQUFPO0FBQUEsTUFDVCxDQUFDO0FBSUQsV0FBSyxXQUFXLEtBQUssTUFBTTtBQUN6QixZQUFJO0FBQ0YsZUFBSyxNQUFNO0FBQUEsUUFDYixRQUFRO0FBQUEsUUFFUjtBQUNBLGVBQU87QUFBQSxNQUNULENBQUM7QUFBQSxJQUNILENBQUM7QUFBQSxFQUNIO0FBTUEsaUJBQWUsS0FBSyxNQUFvQztBQUN0RCxXQUFPLENBQUMsU0FBUztBQUNmLFlBQU0sU0FBUyxRQUFRLFNBQVM7QUFDaEMsVUFBSSxDQUFDLE9BQU8sT0FBTztBQUNqQixZQUFJLENBQUMsYUFBYTtBQUNoQix3QkFBYztBQUNkLGVBQUssS0FBSyxvTUFBbUQ7QUFBQSxRQUMvRDtBQUNBLGNBQU0sV0FBVyxPQUFPO0FBQ3hCO0FBQUEsTUFDRjtBQUNBLG9CQUFjO0FBQ2Qsa0JBQVk7QUFDWixZQUFNLFlBQVksTUFBTSxNQUFNO0FBQzlCLFVBQUksUUFBUztBQUNiLFlBQU0sVUFBVSxLQUFLLElBQUksWUFBWSxjQUFjLEtBQUssS0FBSyxJQUFJLGtCQUFrQixFQUFFLENBQUM7QUFDdEYsWUFBTSxXQUFXLE9BQU87QUFBQSxJQUMxQjtBQUFBLEVBQ0Y7QUFFQSxTQUFPO0FBQUEsSUFDTCxRQUFjO0FBQ1osVUFBSSxRQUFTO0FBQ2IsZ0JBQVU7QUFDVixVQUFJLFlBQVksTUFBTTtBQUNwQixhQUFLLE1BQU0saUtBQXdEO0FBQ25FO0FBQUEsTUFDRjtBQUNBLGlCQUFXLEtBQUssT0FBTztBQUFBLElBQ3pCO0FBQUEsSUFFQSxNQUFNLE9BQXNCO0FBQzFCLGdCQUFVO0FBQ1YsY0FBUTtBQUNSLFVBQUk7QUFDRixpQkFBUyxNQUFNO0FBQUEsTUFDakIsUUFBUTtBQUFBLE1BRVI7QUFDQSxZQUFNO0FBQUEsSUFDUjtBQUFBLElBRUEsUUFBa0Q7QUFDaEQsYUFBTyxFQUFFLFdBQVcsU0FBUztBQUFBLElBQy9CO0FBQUEsRUFDRjtBQUNGOzs7QUMzU0EsU0FBUyxhQUFhLE9BQStCO0FBQ25ELFFBQU0sU0FDSixPQUFPLFVBQVUsV0FBVyxRQUFRLE9BQU8sVUFBVSxZQUFZLE1BQU0sS0FBSyxNQUFNLEtBQUssT0FBTyxLQUFLLElBQUksT0FBTztBQUNoSCxTQUFPLE9BQU8sU0FBUyxNQUFNLElBQUksU0FBUztBQUM1QztBQU9BLFNBQVMsU0FBUyxNQUF1QjtBQUN2QyxRQUFNLFFBQVEsYUFBYSxJQUFJO0FBQy9CLE1BQUksVUFBVSxRQUFRLFNBQVMsRUFBRyxRQUFPO0FBQ3pDLFNBQU8sS0FBSyxNQUFNLFFBQVEsT0FBTyxRQUFRLFFBQVEsR0FBSTtBQUN2RDtBQVNBLFNBQVMsaUJBQ1AsS0FDQSxTQUMwRTtBQUMxRSxRQUFNLE9BQWlCLENBQUM7QUFDeEIsUUFBTSxRQUFrQixDQUFDO0FBQ3pCLE1BQUksUUFBUTtBQUNaLE1BQUksVUFBeUI7QUFFN0IsUUFBTSxXQUFzQixNQUFNLFFBQVEsR0FBRyxJQUN6QyxNQUNBLE9BQU8sUUFBUSxXQUNiLENBQUMsRUFBRSxNQUFNLFFBQVEsTUFBTSxFQUFFLE1BQU0sSUFBSSxRQUFRLGtCQUFrQixFQUFFLEVBQUUsRUFBRSxDQUFDLElBQ3BFLENBQUM7QUFFUCxhQUFXLFFBQVEsVUFBVTtBQUMzQixRQUFJLENBQUMsUUFBUSxPQUFPLFNBQVMsU0FBVTtBQUN2QyxVQUFNLE1BQU07QUFDWixVQUFNLE9BQU8sT0FBTyxJQUFJLFNBQVMsV0FBVyxJQUFJLE9BQU87QUFDdkQsVUFBTSxPQUFRLElBQUksUUFBUSxPQUFPLElBQUksU0FBUyxXQUFXLElBQUksT0FBTyxDQUFDO0FBQ3JFLFFBQUksS0FBTSxNQUFLLEtBQUssSUFBSTtBQUN4QixZQUFRLE1BQU07QUFBQSxNQUNaLEtBQUs7QUFDSCxjQUFNLEtBQUssT0FBTyxLQUFLLFFBQVEsRUFBRSxDQUFDO0FBQ2xDO0FBQUEsTUFDRixLQUFLLE1BQU07QUFDVCxjQUFNLEtBQUssT0FBTyxLQUFLLE1BQU0sRUFBRTtBQUMvQixZQUFJLFlBQVksTUFBTSxPQUFPLFFBQVMsU0FBUTtBQUFBLFlBQ3pDLE9BQU0sS0FBSyxJQUFJLE9BQU8sS0FBSyxRQUFRLEVBQUUsQ0FBQyxHQUFHO0FBQzlDO0FBQUEsTUFDRjtBQUFBLE1BQ0EsS0FBSztBQUNILGtCQUFVLE9BQU8sS0FBSyxNQUFNLEVBQUUsS0FBSztBQUNuQztBQUFBLE1BQ0YsS0FBSztBQUNILGNBQU0sS0FBSyxnQkFBTTtBQUNqQjtBQUFBLE1BQ0YsS0FBSztBQUNILGNBQU0sS0FBSyxzQkFBTztBQUNsQjtBQUFBLE1BQ0YsS0FBSztBQUNILGNBQU0sS0FBSyxnQkFBTTtBQUNqQjtBQUFBLE1BQ0YsS0FBSztBQUNILGNBQU0sS0FBSyxnQkFBTTtBQUNqQjtBQUFBLE1BQ0YsS0FBSztBQUNILGNBQU0sS0FBSyxnQkFBTTtBQUNqQjtBQUFBLE1BQ0YsS0FBSztBQUNILGNBQU0sS0FBSyxpQkFBTyxPQUFPLEtBQUssUUFBUSxLQUFLLFFBQVEsRUFBRSxDQUFDLEdBQUc7QUFDekQ7QUFBQSxNQUNGLEtBQUs7QUFBQSxNQUNMLEtBQUs7QUFDSCxjQUFNLEtBQUssNEJBQVE7QUFDbkI7QUFBQSxNQUNGLEtBQUs7QUFDSCxjQUFNLEtBQUssc0JBQU87QUFDbEI7QUFBQSxNQUNGLEtBQUs7QUFDSCxjQUFNLEtBQUssNEJBQVE7QUFDbkI7QUFBQSxNQUNGO0FBQ0U7QUFBQSxJQUNKO0FBQUEsRUFDRjtBQUdBLFFBQU0sT0FBTyxNQUNWLEtBQUssRUFBRSxFQUNQLFFBQVEsY0FBYyxHQUFHLEVBQ3pCLFFBQVEsVUFBVSxJQUFJLEVBQ3RCLEtBQUs7QUFDUixTQUFPLEVBQUUsTUFBTSxNQUFNLE9BQU8sUUFBUTtBQUN0QztBQVdPLFNBQVMsYUFDZCxLQUNBLFFBQ0EsSUFDQSxVQUE0QixDQUFDLEdBQ2pCO0FBQ1osUUFBTSxTQUFTLElBQUksVUFBVSxDQUFDO0FBQzlCLFFBQU0sTUFBTSxPQUFPLE9BQU8sV0FBVyxJQUFJLFdBQVcsRUFBRTtBQUN0RCxRQUFNLFlBQVksSUFBSSxjQUFjLElBQUk7QUFDeEMsUUFBTSxhQUFhLGlCQUFpQixJQUFJLFdBQVcsSUFBSSxhQUFhLFFBQVEsV0FBVyxFQUFFO0FBRXpGLFNBQU87QUFBQSxJQUNMLEdBQUc7QUFBQSxJQUNIO0FBQUEsSUFDQSxNQUFNLE9BQU8sV0FBVyxRQUFRLElBQUksVUFBVTtBQUFBLElBQzlDLEtBQUssY0FBYyxVQUFhLGNBQWMsUUFBUSxjQUFjLEtBQUssT0FBTyxPQUFPLFNBQVM7QUFBQSxJQUNoRyxLQUFLLGFBQWEsSUFBSSxXQUFXO0FBQUEsSUFDakMsSUFBSSxTQUFTLElBQUksSUFBSTtBQUFBLElBQ3JCO0FBQUEsSUFDQSxNQUFNLE9BQU8sT0FBTyxRQUFRLE9BQU8sWUFBWSxHQUFHO0FBQUEsSUFDbEQsTUFBTSxPQUFPLE9BQU8sUUFBUSxFQUFFO0FBQUEsSUFDOUIsTUFBTSxXQUFXO0FBQUEsSUFDakIsTUFBTSxXQUFXO0FBQUEsSUFDakIsT0FBTyxXQUFXO0FBQUEsSUFDbEIsU0FBUyxXQUFXO0FBQUEsSUFDcEIsVUFBVTtBQUFBLElBQ1YsS0FBSyxPQUFPLE9BQU8sU0FBUztBQUFBLElBQzVCO0FBQUEsRUFDRjtBQUNGO0FBT0EsU0FBUyxXQUFXLE1BQTZDO0FBQy9ELFFBQU0sT0FBTyxLQUFLLFFBQVEsT0FBTyxLQUFLLFNBQVMsV0FBWSxLQUFLLE9BQW1DLENBQUM7QUFDcEcsUUFBTSxPQUFPLEtBQUssWUFBWSxLQUFLO0FBQ25DLFNBQU8sTUFBTSxRQUFRLElBQUksSUFBSSxLQUFLLE9BQU8sQ0FBQyxTQUE2QixRQUFRLElBQUksS0FBSyxPQUFPLFNBQVMsUUFBUSxJQUFJLENBQUM7QUFDdkg7QUFXQSxlQUFlLGFBQ2IsVUFDQSxRQUNBLFNBQ0EsSUFDQSxNQUN1QjtBQUN2QixNQUFJLENBQUMsU0FBUyxRQUFTLE9BQU0sSUFBSSxNQUFNLHFJQUFnRDtBQUN2RixRQUFNLFVBQVUsT0FBTyxPQUFPLE1BQU0sRUFBRSxFQUFFLEtBQUssQ0FBQztBQUM5QyxNQUFJLENBQUMsT0FBTyxVQUFVLE9BQU8sS0FBSyxXQUFXLEVBQUcsT0FBTSxJQUFJLE1BQU0sR0FBRyxPQUFPLDRCQUFRLEVBQUUsRUFBRTtBQUV0RixRQUFNLFVBQW1DLEVBQUUsQ0FBQyxPQUFPLEdBQUcsU0FBUyxPQUFPLEtBQUssU0FBUyxHQUFHO0FBQ3ZGLE1BQUksS0FBSyxRQUFRLE9BQVcsU0FBUSxjQUFjLEtBQUs7QUFFdkQsTUFBSTtBQUNKLE1BQUk7QUFDRixXQUFPLE1BQU0sV0FBVyxVQUFVLFFBQVEsU0FBUyxLQUFLLGFBQWEsR0FBSTtBQUFBLEVBQzNFLFNBQVMsT0FBTztBQUNkLFVBQU0sSUFBSSxNQUFNLEdBQUcsTUFBTSxrQ0FBUyxZQUFZLEtBQUssQ0FBQyxFQUFFO0FBQUEsRUFDeEQ7QUFDQSxNQUFJLEVBQUUsS0FBSyxXQUFXLFFBQVEsS0FBSyxZQUFZLEdBQUksT0FBTSxJQUFJLE1BQU0sR0FBRyxNQUFNLHNCQUFPLFNBQVMsSUFBSSxDQUFDLEVBQUU7QUFDbkcsU0FBTyxXQUFXLElBQUk7QUFDeEI7QUFTQSxlQUFzQixrQkFDcEIsVUFDQSxTQUNBLE9BQXVCLENBQUMsR0FDRDtBQUN2QixTQUFPLGFBQWEsVUFBVSx5QkFBeUIsWUFBWSxTQUFTLElBQUk7QUFDbEY7QUFTQSxlQUFzQixtQkFDcEIsVUFDQSxRQUNBLE9BQXVCLENBQUMsR0FDRDtBQUN2QixTQUFPLGFBQWEsVUFBVSwwQkFBMEIsV0FBVyxRQUFRLElBQUk7QUFDakY7OztBQ3ZRQSxTQUFTLGNBQUFDLG1CQUFrQjtBQUMzQixTQUFTLFFBQUFDLGFBQVk7QUF1RHJCLElBQU0sY0FBYztBQVdwQixTQUFTLGFBQXdCO0FBQy9CLFNBQU87QUFBQSxJQUNMLE1BQU07QUFBQSxJQUNOLE9BQU87QUFBQSxJQUNQLGVBQWU7QUFBQSxJQUNmLGdCQUFnQjtBQUFBLElBQ2hCLGVBQWU7QUFBQSxJQUNmLGdCQUFnQjtBQUFBLEVBQ2xCO0FBQ0Y7QUFPQSxTQUFTLE9BQU8sT0FBK0I7QUFDN0MsU0FBTyxPQUFPLFVBQVUsWUFBWSxPQUFPLFNBQVMsS0FBSyxJQUFJLFFBQVE7QUFDdkU7QUFPQSxTQUFTLGVBQWUsS0FBeUI7QUFDL0MsUUFBTSxNQUFPLE9BQU8sT0FBTyxRQUFRLFdBQVcsTUFBTSxDQUFDO0FBQ3JELFNBQU87QUFBQSxJQUNMLE1BQU0sSUFBSSxTQUFTO0FBQUEsSUFDbkIsT0FBTyxJQUFJLFVBQVU7QUFBQSxJQUNyQixlQUFlLE9BQU8sSUFBSSxhQUFhO0FBQUEsSUFDdkMsZ0JBQWdCLE9BQU8sSUFBSSxjQUFjO0FBQUEsSUFDekMsZUFBZSxPQUFPLElBQUksYUFBYTtBQUFBLElBQ3ZDLGdCQUFnQixPQUFPLElBQUksY0FBYztBQUFBLEVBQzNDO0FBQ0Y7QUFPTyxTQUFTLGtCQUFrQixTQUFxQztBQUNyRSxRQUFNLE9BQU9DLE1BQUssUUFBUSxXQUFXLFFBQVksR0FBRyxXQUFXO0FBQy9ELFFBQU0sTUFBTSxRQUFRLE9BQU8sS0FBSztBQUNoQyxRQUFNLE1BQU0sUUFBUTtBQU1wQixXQUFTLGlCQUF5QjtBQUNoQyxVQUFNLE1BQU0sT0FBTyxRQUFRLGFBQWEsYUFBYSxRQUFRLFNBQVMsSUFBSSxRQUFRO0FBQ2xGLFdBQU8sTUFBTSxXQUFXLEdBQUcsS0FBSztBQUFBLEVBQ2xDO0FBR0EsUUFBTSxRQUFRLG9CQUFJLElBQXVCO0FBR3pDLFFBQU0sV0FBdUIsRUFBRSxPQUFPLENBQUMsRUFBRTtBQUN6QyxRQUFNLE1BQU0sU0FBcUIsTUFBTSxRQUFRO0FBQy9DLE1BQUksUUFBUSxZQUFZQyxZQUFXLElBQUksR0FBRztBQUN4QyxTQUFLLEtBQUsscUhBQWdDLElBQUksRUFBRTtBQUFBLEVBQ2xEO0FBQ0EsUUFBTSxRQUFRLE9BQU8sT0FBTyxJQUFJLFVBQVUsWUFBWSxJQUFJLFVBQVUsT0FBTyxJQUFJLFFBQVEsQ0FBQztBQUN4RixhQUFXLENBQUMsUUFBUSxLQUFLLEtBQUssT0FBTyxRQUFRLEtBQUssRUFBRyxPQUFNLElBQUksUUFBUSxlQUFlLEtBQUssQ0FBQztBQU81RixXQUFTLFFBQVEsUUFBeUI7QUFDeEMsVUFBTSxVQUFVLGVBQWU7QUFDL0IsV0FBTyxZQUFZLE1BQU0sV0FBVztBQUFBLEVBQ3RDO0FBT0EsV0FBUyxPQUFPLFFBQTJCO0FBQ3pDLFVBQU0sV0FBVyxNQUFNLElBQUksTUFBTTtBQUNqQyxRQUFJLGFBQWEsT0FBVyxRQUFPO0FBQ25DLFVBQU0sUUFBUSxXQUFXO0FBQ3pCLFVBQU0sSUFBSSxRQUFRLEtBQUs7QUFDdkIsV0FBTztBQUFBLEVBQ1Q7QUFNQSxXQUFTLFVBQWdCO0FBQ3ZCLFVBQU0sTUFBaUMsQ0FBQztBQUN4QyxlQUFXLENBQUMsUUFBUSxLQUFLLEtBQUssTUFBTyxLQUFJLE1BQU0sSUFBSTtBQUNuRCxjQUFVLE1BQU0sRUFBRSxPQUFPLElBQUksQ0FBQztBQUFBLEVBQ2hDO0FBRUEsU0FBTztBQUFBLElBQ0wsUUFBUSxRQUF5QjtBQUMvQixVQUFJLFFBQVEsTUFBTSxFQUFHLFFBQU87QUFDNUIsYUFBTyxNQUFNLElBQUksTUFBTSxHQUFHLFNBQVM7QUFBQSxJQUNyQztBQUFBLElBRUEsU0FBUyxRQUF5QjtBQUNoQyxVQUFJLFFBQVEsTUFBTSxFQUFHLFFBQU87QUFDNUIsYUFBTyxNQUFNLElBQUksTUFBTSxHQUFHLFVBQVU7QUFBQSxJQUN0QztBQUFBLElBRUEsVUFBVSxRQUFzQztBQUM5QyxVQUFJLFFBQVEsTUFBTSxLQUFLLE1BQU0sSUFBSSxNQUFNLEdBQUcsU0FBUyxLQUFNLFFBQU8sRUFBRSxTQUFTLE1BQU07QUFDakYsWUFBTSxRQUFRLE9BQU8sTUFBTTtBQUMzQixZQUFNLE9BQU87QUFDYixZQUFNLGdCQUFnQixJQUFJO0FBQzFCLFlBQU0sZ0JBQWdCO0FBQ3RCLGNBQVE7QUFDUixhQUFPLEVBQUUsU0FBUyxLQUFLO0FBQUEsSUFDekI7QUFBQSxJQUVBLFdBQVcsUUFBc0M7QUFDL0MsWUFBTSxRQUFRLE1BQU0sSUFBSSxNQUFNO0FBQzlCLFVBQUksUUFBUSxNQUFNLEtBQUssT0FBTyxTQUFTLEtBQU0sUUFBTyxFQUFFLFNBQVMsTUFBTTtBQUNyRSxZQUFNLE9BQU87QUFDYixZQUFNLGdCQUFnQixJQUFJO0FBQzFCLGNBQVE7QUFDUixhQUFPLEVBQUUsU0FBUyxLQUFLO0FBQUEsSUFDekI7QUFBQSxJQUVBLFdBQVcsUUFBc0M7QUFDL0MsVUFBSSxRQUFRLE1BQU0sS0FBSyxNQUFNLElBQUksTUFBTSxHQUFHLFVBQVUsS0FBTSxRQUFPLEVBQUUsU0FBUyxNQUFNO0FBQ2xGLFlBQU0sUUFBUSxPQUFPLE1BQU07QUFDM0IsWUFBTSxRQUFRO0FBQ2QsWUFBTSxpQkFBaUIsSUFBSTtBQUMzQixZQUFNLGlCQUFpQjtBQUN2QixjQUFRO0FBQ1IsYUFBTyxFQUFFLFNBQVMsS0FBSztBQUFBLElBQ3pCO0FBQUEsSUFFQSxZQUFZLFFBQXNDO0FBQ2hELFlBQU0sUUFBUSxNQUFNLElBQUksTUFBTTtBQUM5QixVQUFJLFFBQVEsTUFBTSxLQUFLLE9BQU8sVUFBVSxLQUFNLFFBQU8sRUFBRSxTQUFTLE1BQU07QUFDdEUsWUFBTSxRQUFRO0FBQ2QsWUFBTSxpQkFBaUIsSUFBSTtBQUMzQixjQUFRO0FBQ1IsYUFBTyxFQUFFLFNBQVMsS0FBSztBQUFBLElBQ3pCO0FBQUEsSUFFQSxPQUE4QztBQUM1QyxZQUFNLFVBQVUsZUFBZTtBQUMvQixhQUFPLENBQUMsR0FBRyxNQUFNLFFBQVEsQ0FBQyxFQUN2QixPQUFPLENBQUMsQ0FBQyxNQUFNLE1BQU0sV0FBVyxPQUFPLEVBQ3ZDLElBQUksQ0FBQyxDQUFDLFFBQVEsS0FBSyxPQUFPLEVBQUUsUUFBUSxHQUFHLE1BQU0sRUFBRSxFQUMvQyxLQUFLLENBQUMsR0FBRyxNQUFPLEVBQUUsU0FBUyxFQUFFLFNBQVMsS0FBSyxFQUFFLFNBQVMsRUFBRSxTQUFTLElBQUksQ0FBRTtBQUFBLElBQzVFO0FBQUEsSUFFQSxjQUFzQjtBQUNwQixhQUFPLGVBQWU7QUFBQSxJQUN4QjtBQUFBLEVBQ0Y7QUFDRjs7O0FDek9BLFNBQVMsa0JBQUFDLGlCQUFnQixhQUFBQyxZQUFXLGdCQUFBQyxxQkFBb0I7QUFDeEQsU0FBUyxRQUFBQyxhQUFZO0FBaURkLFNBQVMsWUFBWSxTQUFtQztBQUM3RCxRQUFNLE1BQU0sUUFBUSxPQUFPLEtBQUs7QUFDaEMsUUFBTSxNQUFNLFFBQVE7QUFDcEIsUUFBTSxPQUFPQyxNQUFLLFFBQVEsU0FBUyxhQUFhO0FBT2hELFdBQVMsT0FBTyxPQUEyQjtBQUN6QyxXQUFPLE9BQU8sS0FBSyxVQUFVLEtBQUssQ0FBQztBQUFBLEVBQ3JDO0FBRUEsU0FBTztBQUFBLElBQ0wsT0FBTyxPQUFxQztBQUMxQyxVQUFJO0FBQ0YsUUFBQUMsV0FBVSxRQUFRLFNBQVMsRUFBRSxXQUFXLEtBQUssQ0FBQztBQUM5QyxRQUFBQyxnQkFBZSxNQUFNLEdBQUcsT0FBTyxFQUFFLEdBQUcsT0FBTyxJQUFJLElBQUksRUFBRSxDQUFDLENBQUM7QUFBQSxHQUFNLE1BQU07QUFBQSxNQUNyRSxTQUFTLE9BQU87QUFDZCxhQUFLLEtBQUssNkNBQVUsaUJBQWlCLFFBQVEsTUFBTSxVQUFVLE9BQU8sS0FBSyxDQUFDLEVBQUU7QUFBQSxNQUM5RTtBQUFBLElBQ0Y7QUFBQSxJQUVBLEtBQUssT0FBOEI7QUFDakMsVUFBSSxPQUFPO0FBQ1gsVUFBSTtBQUNGLGVBQU9DLGNBQWEsTUFBTSxNQUFNO0FBQUEsTUFDbEMsUUFBUTtBQUNOLGVBQU8sQ0FBQztBQUFBLE1BQ1Y7QUFDQSxZQUFNLE1BQW9CLENBQUM7QUFDM0IsaUJBQVcsUUFBUSxLQUFLLE1BQU0sSUFBSSxHQUFHO0FBQ25DLFlBQUksS0FBSyxLQUFLLE1BQU0sR0FBSTtBQUN4QixZQUFJO0FBQ0YsY0FBSSxLQUFLLEtBQUssTUFBTSxJQUFJLENBQWU7QUFBQSxRQUN6QyxRQUFRO0FBQUEsUUFFUjtBQUFBLE1BQ0Y7QUFDQSxhQUFPLFVBQVUsVUFBYSxJQUFJLFNBQVMsUUFBUSxJQUFJLE1BQU0sQ0FBQyxLQUFLLElBQUk7QUFBQSxJQUN6RTtBQUFBLEVBQ0Y7QUFDRjs7O0FDdkJBLElBQU0sYUFBYTtBQUFBO0FBQUEsRUFFakIsT0FBTztBQUFBO0FBQUEsRUFFUCxZQUFZO0FBQUE7QUFBQSxFQUVaLFVBQVU7QUFBQTtBQUFBLEVBRVYsVUFBVTtBQUNaO0FBT0EsU0FBUyxVQUFVLElBQTJCO0FBQzVDLFNBQU8sSUFBSSxRQUFRLENBQUMsWUFBWSxXQUFXLFNBQVMsRUFBRSxDQUFDO0FBQ3pEO0FBT0EsU0FBUyxVQUFVLE1BQW1DO0FBQ3BELFFBQU0sUUFBUSxLQUFLLENBQUM7QUFDcEIsUUFBTSxRQUFRLE9BQU87QUFDckIsUUFBTSxTQUNKLE9BQU8sVUFBVSxXQUFXLFFBQVEsT0FBTyxVQUFVLFlBQVksVUFBVSxLQUFLLE9BQU8sS0FBSyxJQUFJLE9BQU87QUFDekcsU0FBTyxPQUFPLFNBQVMsTUFBTSxJQUFJLFNBQVM7QUFDNUM7QUFPTyxTQUFTLHFCQUFxQixTQUEwQztBQUM3RSxRQUFNO0FBQUEsSUFDSjtBQUFBLElBQ0E7QUFBQSxJQUNBO0FBQUEsSUFDQSxPQUFPO0FBQUEsSUFDUDtBQUFBLElBQ0EsV0FBVztBQUFBLElBQ1gsb0JBQW9CO0FBQUEsSUFDcEIsT0FBQUMsU0FBUTtBQUFBLElBQ1IsTUFBTSxLQUFLO0FBQUEsSUFDWCxVQUFVO0FBQUEsSUFDVjtBQUFBLEVBQ0YsSUFBSTtBQUdKLE1BQUksT0FBc0IsUUFBUSxRQUFRO0FBRTFDLE1BQUksV0FBVztBQUVmLFFBQU0sY0FBMkQsQ0FBQztBQUVsRSxRQUFNLFVBQStDLENBQUM7QUFPdEQsV0FBUyxLQUFLLFVBQWtDO0FBQzlDLGVBQVcsTUFBTSxhQUFhO0FBQzVCLFVBQUk7QUFDRixXQUFHLFFBQVE7QUFBQSxNQUNiLFNBQVMsT0FBTztBQUNkLGFBQUssS0FBSyx5REFBWSxpQkFBaUIsUUFBUSxNQUFNLFVBQVUsT0FBTyxLQUFLLENBQUMsRUFBRTtBQUFBLE1BQ2hGO0FBQUEsSUFDRjtBQUFBLEVBQ0Y7QUFPQSxXQUFTLFNBQVMsTUFBMEI7QUFDMUMsZUFBVyxNQUFNLFNBQVM7QUFDeEIsVUFBSTtBQUNGLFdBQUcsSUFBSTtBQUFBLE1BQ1QsU0FBUyxPQUFPO0FBQ2QsYUFBSyxLQUFLLHlEQUFZLGlCQUFpQixRQUFRLE1BQU0sVUFBVSxPQUFPLEtBQUssQ0FBQyxFQUFFO0FBQUEsTUFDaEY7QUFBQSxJQUNGO0FBQUEsRUFDRjtBQU9BLGlCQUFlLGFBQWEsS0FBZ0U7QUFDMUYsVUFBTSxNQUFNLEtBQUssSUFBSSxHQUFHLE9BQU8sSUFBSSxNQUFNLENBQUM7QUFDMUMsVUFBTSxTQUFTLFFBQVEsSUFBSSxJQUFJLE1BQU07QUFFckMsVUFBTSxTQUFTLFFBQVEsV0FBVztBQUNsQyxVQUFNLFlBQTBCLENBQUM7QUFDakMsUUFBSTtBQUNKLFFBQUksVUFBVTtBQUNkLFFBQUksTUFBTTtBQUNWLFFBQUksYUFBYTtBQUVqQixXQUFPLFVBQVUsS0FBSztBQUNwQixVQUFJLFdBQVcsRUFBRyxPQUFNQSxPQUFNLGlCQUFpQjtBQUMvQyxZQUFNLFFBQVEsS0FBSyxJQUFJLFVBQVUsTUFBTSxPQUFPO0FBQzlDLFVBQUk7QUFDSixVQUFJO0FBQ0YsZUFBTyxNQUFNLFVBQVUsSUFBSSxRQUFRLEVBQUUsS0FBSyxNQUFNLENBQUM7QUFDakQsb0JBQVk7QUFBQSxNQUNkLFNBQVMsT0FBTztBQUNkLGFBQUs7QUFBQSxVQUNILGdCQUFNLElBQUksTUFBTSxXQUFNLFdBQVcsQ0FBQyx3Q0FBVSxpQkFBaUIsUUFBUSxNQUFNLFVBQVUsT0FBTyxLQUFLLENBQUM7QUFBQSxRQUNwRztBQUNBO0FBQUEsTUFDRjtBQUVBLFVBQUksS0FBSyxXQUFXLEdBQUc7QUFDckIscUJBQWE7QUFDYjtBQUFBLE1BQ0Y7QUFFQSxZQUFNLFVBQVUsS0FBSyxJQUFJLENBQUMsUUFBUSxhQUFhLEtBQUssSUFBSSxRQUFRLElBQUksUUFBUSxFQUFFLFFBQVEsQ0FBQyxDQUFDO0FBQ3hGLFdBQUssZUFBZSxPQUFPO0FBQzNCLGdCQUFVLEtBQUssR0FBRyxPQUFPO0FBQ3pCLGlCQUFXLEtBQUs7QUFDaEIsV0FBSyxFQUFFLFFBQVEsSUFBSSxRQUFRLE1BQU0sU0FBUyxPQUFPLElBQUksQ0FBQztBQUV0RCxVQUFJLFdBQVcsUUFBUSxLQUFLLEtBQUssQ0FBQyxRQUFRLE9BQU8sSUFBSSxjQUFjLElBQUksV0FBVyxFQUFFLE1BQU0sTUFBTSxHQUFHO0FBQ2pHLGNBQU07QUFDTjtBQUFBLE1BQ0Y7QUFFQSxZQUFNLFVBQVUsVUFBVSxJQUFJO0FBQzlCLFVBQUksS0FBSyxTQUFTLFNBQVMsWUFBWSxRQUFRLFlBQVksS0FBSztBQUM5RCxxQkFBYTtBQUNiO0FBQUEsTUFDRjtBQUNBLFlBQU07QUFBQSxJQUNSO0FBR0EsUUFBSSxDQUFDLEtBQUs7QUFDUixVQUFJLFdBQVcsS0FBSztBQUNsQixhQUFLLE9BQU8sRUFBRSxRQUFRLElBQUksUUFBUSxJQUFJLElBQUksR0FBRyxRQUFRLFdBQVcsT0FBTyxJQUFJLElBQUksT0FBTyxDQUFDO0FBQUEsTUFDekYsV0FBVyxZQUFZO0FBQ3JCLGFBQUssT0FBTztBQUFBLFVBQ1YsUUFBUSxJQUFJO0FBQUEsVUFDWixJQUFJLElBQUk7QUFBQSxVQUNSLFFBQ0UsV0FBVyxPQUNQLElBQUksV0FBVyxVQUNiLFdBQVcsV0FDWCxXQUFXLFdBQ2IsV0FBVztBQUFBLFVBQ2pCLFNBQVM7QUFBQSxVQUNULElBQUksSUFBSTtBQUFBLFFBQ1YsQ0FBQztBQUFBLE1BQ0g7QUFBQSxJQUNGO0FBR0EsUUFBSSxVQUFVLFNBQVMsR0FBRztBQUN4QixVQUFJLFNBQVMsVUFBVSxDQUFDO0FBQ3hCLGlCQUFXLE9BQU8sVUFBVyxLQUFJLElBQUksTUFBTSxPQUFPLEdBQUksVUFBUztBQUMvRCxjQUFRLElBQUksSUFBSSxRQUFRLEVBQUUsU0FBUyxPQUFPLEtBQUssU0FBUyxPQUFPLEtBQUssUUFBUSxPQUFPLEdBQUcsQ0FBa0I7QUFBQSxJQUMxRztBQUFBLEVBQ0Y7QUFPQSxpQkFBZSxJQUFJLEtBQWdFO0FBQ2pGLFFBQUksUUFBUTtBQUNaLFFBQUk7QUFDRixZQUFNLGFBQWEsR0FBRztBQUFBLElBQ3hCLFNBQVMsS0FBSztBQUNaLGNBQVE7QUFDUixXQUFLLEtBQUssZ0JBQU0sSUFBSSxNQUFNLHNCQUFPLGVBQWUsUUFBUSxJQUFJLFVBQVUsT0FBTyxHQUFHLENBQUMsRUFBRTtBQUFBLElBQ3JGLFVBQUU7QUFDQSxlQUFTLEVBQUUsUUFBUSxJQUFJLFFBQVEsUUFBUSxJQUFJLFFBQVEsTUFBTSxDQUFDO0FBQUEsSUFDNUQ7QUFBQSxFQUNGO0FBRUEsU0FBTztBQUFBLElBQ0wsUUFBUSxLQUF1RDtBQUM3RCxhQUFPLEtBQUssS0FBSyxNQUFNLElBQUksR0FBRyxDQUFDO0FBQUEsSUFDakM7QUFBQSxJQUVBLFdBQVcsSUFBZ0Q7QUFDekQsa0JBQVksS0FBSyxFQUFFO0FBQUEsSUFDckI7QUFBQSxJQUVBLE9BQU8sSUFBd0M7QUFDN0MsY0FBUSxLQUFLLEVBQUU7QUFBQSxJQUNqQjtBQUFBLElBRUEsTUFBTSxPQUFzQjtBQUMxQixZQUFNO0FBQUEsSUFDUjtBQUFBLEVBQ0Y7QUFDRjs7O0FDcFJBLFNBQVMsY0FBQUMsbUJBQWtCO0FBQzNCLFNBQVMsUUFBQUMsYUFBWTtBQWlEckIsU0FBU0MsY0FBYSxPQUErQjtBQUNuRCxTQUFPLE9BQU8sVUFBVSxZQUFZLE9BQU8sU0FBUyxLQUFLLElBQUksUUFBUTtBQUN2RTtBQU9BLFNBQVMsZ0JBQWdCLEtBQXNCO0FBQzdDLFFBQU0sTUFBTyxPQUFPLE9BQU8sUUFBUSxXQUFXLE1BQU0sQ0FBQztBQUNyRCxTQUFPO0FBQUEsSUFDTCxTQUFTLE9BQU8sSUFBSSxZQUFZLFlBQVksSUFBSSxZQUFZLEtBQUssSUFBSSxVQUFVO0FBQUEsSUFDL0UsU0FBU0EsY0FBYSxJQUFJLE9BQU87QUFBQSxJQUNqQyxRQUFRQSxjQUFhLElBQUksTUFBTSxLQUFLO0FBQUEsRUFDdEM7QUFDRjtBQU9BLFNBQVMsYUFBYSxLQUEwQjtBQUM5QyxNQUFJLENBQUMsT0FBTyxPQUFPLFFBQVEsU0FBVSxRQUFPO0FBQzVDLFFBQU0sTUFBTTtBQUNaLE1BQUksT0FBTyxJQUFJLFdBQVcsWUFBWSxJQUFJLFdBQVcsR0FBSSxRQUFPO0FBQ2hFLE1BQUksT0FBTyxJQUFJLFdBQVcsU0FBVSxRQUFPO0FBQzNDLE1BQUksT0FBTyxJQUFJLE9BQU8sWUFBWSxDQUFDLE9BQU8sU0FBUyxJQUFJLEVBQUUsRUFBRyxRQUFPO0FBQ25FLFFBQU0sS0FBSyxJQUFJLE9BQU8sV0FBVyxJQUFJLE9BQU8sYUFBYSxJQUFJLE9BQU8sY0FBYyxJQUFJLEtBQUs7QUFDM0YsU0FBTztBQUFBLElBQ0wsUUFBUSxJQUFJO0FBQUEsSUFDWixJQUFJLElBQUk7QUFBQSxJQUNSLFFBQVEsSUFBSTtBQUFBLElBQ1osU0FBUyxPQUFPLElBQUksWUFBWSxXQUFXLElBQUksVUFBVTtBQUFBLElBQ3pEO0FBQUEsSUFDQSxRQUFRQSxjQUFhLElBQUksTUFBTTtBQUFBLElBQy9CLE1BQU1BLGNBQWEsSUFBSSxJQUFJO0FBQUEsRUFDN0I7QUFDRjtBQU9PLFNBQVMsWUFBWSxTQUFvQztBQUM5RCxRQUFNLE9BQU9DLE1BQUssUUFBUSxTQUFTLGNBQWM7QUFDakQsUUFBTSxXQUF1QixDQUFDO0FBQzlCLFFBQU0sTUFBTSxTQUFxQixNQUFNLFFBQVE7QUFDL0MsTUFBSSxRQUFRLFlBQVlDLFlBQVcsSUFBSSxFQUFHLFNBQVEsS0FBSyxLQUFLLDhGQUE2QixJQUFJLEVBQUU7QUFHL0YsUUFBTSxRQUFRLG9CQUFJLElBQW9CO0FBQ3RDLGFBQVcsQ0FBQyxRQUFRLEtBQUssS0FBSyxPQUFPLFFBQVEsT0FBTyxDQUFDLENBQUMsRUFBRyxPQUFNLElBQUksUUFBUSxnQkFBZ0IsS0FBSyxDQUFDO0FBTWpHLFdBQVMsVUFBZ0I7QUFDdkIsVUFBTSxNQUE4QixDQUFDO0FBQ3JDLGVBQVcsQ0FBQyxRQUFRLE1BQU0sS0FBSyxNQUFPLEtBQUksTUFBTSxJQUFJO0FBQ3BELGNBQVUsTUFBTSxHQUFHO0FBQUEsRUFDckI7QUFFQSxTQUFPO0FBQUEsSUFDTCxJQUFJLFFBQStCO0FBQ2pDLGFBQU8sTUFBTSxJQUFJLE1BQU0sS0FBSztBQUFBLElBQzlCO0FBQUEsSUFFQSxJQUFJLFFBQWdCLFFBQXNCO0FBQ3hDLFlBQU0sSUFBSSxRQUFRLGdCQUFnQixNQUFNLENBQUM7QUFDekMsY0FBUTtBQUFBLElBQ1Y7QUFBQSxJQUVBLE9BQU8sUUFBeUI7QUFDOUIsVUFBSSxDQUFDLE1BQU0sT0FBTyxNQUFNLEVBQUcsUUFBTztBQUNsQyxjQUFRO0FBQ1IsYUFBTztBQUFBLElBQ1Q7QUFBQSxJQUVBLE9BQTJDO0FBQ3pDLGFBQU8sQ0FBQyxHQUFHLE1BQU0sUUFBUSxDQUFDLEVBQUUsSUFBSSxDQUFDLENBQUMsUUFBUSxNQUFNLE9BQU8sRUFBRSxRQUFRLEdBQUcsT0FBTyxFQUFFLEVBQUUsS0FBSyxDQUFDLEdBQUcsTUFBTSxFQUFFLFNBQVMsRUFBRSxNQUFNO0FBQUEsSUFDbkg7QUFBQSxFQUNGO0FBQ0Y7QUFPTyxTQUFTLFNBQVMsU0FBaUM7QUFDeEQsUUFBTSxPQUFPRCxNQUFLLFFBQVEsU0FBUyxXQUFXO0FBQzlDLFFBQU0sV0FBb0IsRUFBRSxNQUFNLENBQUMsRUFBRTtBQUNyQyxRQUFNLE1BQU0sU0FBa0IsTUFBTSxRQUFRO0FBQzVDLE1BQUksUUFBUSxZQUFZQyxZQUFXLElBQUksRUFBRyxTQUFRLEtBQUssS0FBSywyRkFBMEIsSUFBSSxFQUFFO0FBRzVGLFFBQU0sUUFBZSxDQUFDO0FBQ3RCLE1BQUksTUFBTSxRQUFRLEtBQUssSUFBSSxHQUFHO0FBQzVCLGVBQVcsU0FBUyxJQUFJLE1BQU07QUFDNUIsWUFBTSxNQUFNLGFBQWEsS0FBSztBQUM5QixVQUFJLElBQUssT0FBTSxLQUFLLEdBQUc7QUFBQSxJQUN6QjtBQUFBLEVBQ0Y7QUFNQSxXQUFTLFVBQWdCO0FBQ3ZCLGNBQVUsTUFBTSxFQUFFLE1BQU0sTUFBTSxDQUFDO0FBQUEsRUFDakM7QUFFQSxTQUFPO0FBQUEsSUFDTCxPQUFPLEtBQWdCO0FBQ3JCLFlBQU0sYUFBYSxhQUFhLEdBQUc7QUFDbkMsVUFBSSxlQUFlLEtBQU07QUFDekIsWUFBTSxLQUFLLFVBQVU7QUFDckIsY0FBUTtBQUFBLElBQ1Y7QUFBQSxJQUVBLE1BQU0sUUFBd0I7QUFDNUIsVUFBSSxVQUFVO0FBQ2QsZUFBUyxJQUFJLE1BQU0sU0FBUyxHQUFHLEtBQUssR0FBRyxLQUFLLEdBQUc7QUFDN0MsWUFBSSxNQUFNLENBQUMsR0FBRyxXQUFXLE9BQVE7QUFDakMsY0FBTSxPQUFPLEdBQUcsQ0FBQztBQUNqQixtQkFBVztBQUFBLE1BQ2I7QUFDQSxVQUFJLFVBQVUsRUFBRyxTQUFRO0FBQ3pCLGFBQU87QUFBQSxJQUNUO0FBQUEsSUFFQSxLQUFLLFFBQXdCO0FBQzNCLFlBQU0sTUFBTSxXQUFXLFNBQVksQ0FBQyxHQUFHLEtBQUssSUFBSSxNQUFNLE9BQU8sQ0FBQyxRQUFRLElBQUksV0FBVyxNQUFNO0FBQzNGLGFBQU8sSUFBSSxLQUFLLENBQUMsR0FBRyxNQUFNLEVBQUUsS0FBSyxFQUFFLEVBQUU7QUFBQSxJQUN2QztBQUFBLEVBQ0Y7QUFDRjs7O0FDN0xBLFNBQVMsa0JBQWtCO0FBQzNCO0FBQUEsRUFDRTtBQUFBLEVBQ0EsYUFBQUM7QUFBQSxFQUNBO0FBQUEsRUFDQSxnQkFBQUM7QUFBQSxFQUNBLGVBQUFDO0FBQUEsRUFDQTtBQUFBLEVBQ0EsY0FBQUM7QUFBQSxFQUNBLFlBQUFDO0FBQUEsRUFDQSxjQUFBQztBQUFBLEVBQ0EsaUJBQUFDO0FBQUEsRUFDQTtBQUFBLE9BQ0s7QUFDUCxTQUFTLGtCQUFrQjtBQUMzQixTQUFTLFFBQUFDLGNBQVk7QUFNckIsSUFBTSxnQkFBZ0I7QUFHdEIsSUFBTSxhQUFhO0FBNERaLFNBQVMsZUFBZSxLQUF5QjtBQUN0RCxRQUFNLEtBQ0osSUFBSSxRQUNILElBQUksUUFBUSxPQUFPLE9BQU8sSUFBSSxHQUFHLElBQUksV0FBVyxNQUFNLEVBQUUsT0FBTyxHQUFHLElBQUksRUFBRSxJQUFJLElBQUksR0FBRyxJQUFJLElBQUksSUFBSSxFQUFFLEVBQUUsT0FBTyxLQUFLO0FBQ2xILFNBQU8sR0FBRyxJQUFJLE1BQU0sSUFBSSxFQUFFO0FBQzVCO0FBT0EsU0FBUyxPQUFPLElBQW9CO0FBQ2xDLFFBQU0sSUFBSSxJQUFJLEtBQUssRUFBRTtBQUNyQixRQUFNLE1BQU0sQ0FBQyxNQUFzQixPQUFPLENBQUMsRUFBRSxTQUFTLEdBQUcsR0FBRztBQUM1RCxTQUFPLEdBQUcsRUFBRSxZQUFZLENBQUMsSUFBSSxJQUFJLEVBQUUsU0FBUyxJQUFJLENBQUMsQ0FBQyxJQUFJLElBQUksRUFBRSxRQUFRLENBQUMsQ0FBQztBQUN4RTtBQU9BLFNBQVMsVUFBVSxNQUFpQztBQUNsRCxNQUFJLEtBQUssS0FBSyxNQUFNLEdBQUksUUFBTztBQUMvQixNQUFJO0FBQ0YsVUFBTSxRQUFRLEtBQUssTUFBTSxJQUFJO0FBQzdCLFFBQUksU0FBUyxPQUFPLE1BQU0sV0FBVyxZQUFZLE9BQU8sTUFBTSxPQUFPLFNBQVUsUUFBTztBQUFBLEVBQ3hGLFFBQVE7QUFBQSxFQUVSO0FBQ0EsU0FBTztBQUNUO0FBT08sU0FBUyxTQUFTLFNBQWdDO0FBQ3ZELFFBQU0sTUFBTSxRQUFRLE9BQU8sS0FBSztBQUNoQyxRQUFNLGtCQUFrQixRQUFRLG1CQUFtQjtBQUNuRCxRQUFNLGlCQUFpQixRQUFRLGtCQUFrQjtBQUNqRCxRQUFNLGdCQUFnQixLQUFLLElBQUksR0FBRyxRQUFRLGlCQUFpQixFQUFFO0FBQzdELFFBQU0sTUFBTSxRQUFRO0FBQ3BCLFFBQU0sVUFBVUEsT0FBSyxRQUFRLFNBQVMsTUFBTTtBQUM1QyxFQUFBUCxXQUFVLFNBQVMsRUFBRSxXQUFXLEtBQUssQ0FBQztBQUd0QyxRQUFNLFFBQVEsb0JBQUksSUFBWTtBQUU5QixRQUFNLFNBQW9CLENBQUM7QUFFM0IsUUFBTSxXQUF5QixDQUFDO0FBRWhDLFFBQU0sVUFBVSxvQkFBSSxJQUFZO0FBRWhDLFFBQU0sZ0JBQWdCLG9CQUFJLElBQTZDO0FBRXZFLE1BQUksVUFBeUIsUUFBUSxRQUFRO0FBRTdDLE1BQUksUUFBOEM7QUFDbEQsTUFBSSxTQUFTO0FBTWIsV0FBUyxhQUF1QjtBQUM5QixRQUFJO0FBQ0YsYUFBT0UsYUFBWSxPQUFPLEVBQ3ZCLE9BQU8sQ0FBQ00sVUFBUyxjQUFjLEtBQUtBLEtBQUksQ0FBQyxFQUN6QyxLQUFLO0FBQUEsSUFDVixRQUFRO0FBQ04sYUFBTyxDQUFDO0FBQUEsSUFDVjtBQUFBLEVBQ0Y7QUFPQSxXQUFTLFVBQVVBLE9BQXdCO0FBQ3pDLFFBQUk7QUFDRixhQUFPUCxjQUFhTSxPQUFLLFNBQVNDLEtBQUksR0FBRyxNQUFNLEVBQUUsTUFBTSxJQUFJO0FBQUEsSUFDN0QsUUFBUTtBQUNOLGFBQU8sQ0FBQztBQUFBLElBQ1Y7QUFBQSxFQUNGO0FBUUEsV0FBUyxzQkFBc0JBLE9BQW9CO0FBQ2pELFVBQU0sT0FBT0QsT0FBSyxTQUFTQyxLQUFJO0FBQy9CLFFBQUksS0FBb0I7QUFDeEIsUUFBSTtBQUNGLFlBQU0sT0FBT0osVUFBUyxJQUFJLEVBQUU7QUFDNUIsVUFBSSxTQUFTLEVBQUc7QUFDaEIsV0FBSyxTQUFTLE1BQU0sSUFBSTtBQUN4QixZQUFNLE9BQU8sT0FBTyxNQUFNLENBQUM7QUFDM0IsZUFBUyxJQUFJLE1BQU0sR0FBRyxHQUFHLE9BQU8sQ0FBQztBQUNqQyxVQUFJLEtBQUssQ0FBQyxNQUFNLEdBQU07QUFDdEIsZ0JBQVUsSUFBSSxNQUFNLElBQUk7QUFDeEIsV0FBSyxLQUFLLHFCQUFXSSxLQUFJLGlMQUFnQztBQUFBLElBQzNELFNBQVMsS0FBSztBQUNaLFdBQUssS0FBSyx3REFBZ0JBLEtBQUksSUFBSSxlQUFlLFFBQVEsSUFBSSxVQUFVLE9BQU8sR0FBRyxDQUFDLEVBQUU7QUFBQSxJQUN0RixVQUFFO0FBQ0EsVUFBSSxPQUFPLEtBQU0sV0FBVSxFQUFFO0FBQUEsSUFDL0I7QUFBQSxFQUNGO0FBTUEsV0FBUyxVQUFnQjtBQUN2QixVQUFNLE9BQU8sb0JBQUksSUFBWTtBQUM3QixhQUFTLElBQUksR0FBRyxJQUFJLGVBQWUsS0FBSyxFQUFHLE1BQUssSUFBSSxPQUFPLElBQUksSUFBSSxJQUFJLEtBQVUsQ0FBQztBQUNsRixlQUFXQSxTQUFRLFdBQVcsR0FBRztBQUMvQixVQUFJLEtBQUssSUFBSUEsTUFBSyxNQUFNLEdBQUcsRUFBRSxDQUFDLEVBQUc7QUFDakMsVUFBSTtBQUNGLFFBQUFILFlBQVdFLE9BQUssU0FBU0MsS0FBSSxDQUFDO0FBQUEsTUFDaEMsUUFBUTtBQUNOLGFBQUssS0FBSyxvRUFBa0JBLEtBQUksRUFBRTtBQUFBLE1BQ3BDO0FBQUEsSUFDRjtBQUFBLEVBQ0Y7QUFNQSxXQUFTLGVBQXFCO0FBQzVCLFVBQU0sU0FBUyxvQkFBSSxJQUFZO0FBQy9CLGFBQVMsSUFBSSxHQUFHLElBQUksWUFBWSxLQUFLLEVBQUcsUUFBTyxJQUFJLE9BQU8sSUFBSSxJQUFJLElBQUksS0FBVSxDQUFDO0FBQ2pGLGVBQVdBLFNBQVEsV0FBVyxHQUFHO0FBQy9CLFVBQUksQ0FBQyxPQUFPLElBQUlBLE1BQUssTUFBTSxHQUFHLEVBQUUsQ0FBQyxFQUFHO0FBQ3BDLGlCQUFXLFFBQVEsVUFBVUEsS0FBSSxHQUFHO0FBQ2xDLGNBQU0sTUFBTSxVQUFVLElBQUk7QUFDMUIsWUFBSSxJQUFLLE9BQU0sSUFBSSxlQUFlLEdBQUcsQ0FBQztBQUFBLE1BQ3hDO0FBQUEsSUFDRjtBQUFBLEVBQ0Y7QUFRQSxXQUFTLFdBQVcsUUFBZ0IsS0FBc0I7QUFDeEQsZUFBV0EsU0FBUSxXQUFXLEVBQUUsUUFBUSxHQUFHO0FBQ3pDLFlBQU0sT0FBT0QsT0FBSyxTQUFTQyxLQUFJO0FBQy9CLFVBQUk7QUFDSixVQUFJO0FBQ0YsZUFBT1AsY0FBYSxNQUFNLE1BQU07QUFBQSxNQUNsQyxRQUFRO0FBQ047QUFBQSxNQUNGO0FBQ0EsWUFBTSxRQUFRLEtBQUssTUFBTSxJQUFJO0FBQzdCLFVBQUksTUFBTTtBQUNWLGVBQVMsSUFBSSxHQUFHLElBQUksTUFBTSxRQUFRLEtBQUssR0FBRztBQUN4QyxjQUFNLE9BQU8sTUFBTSxDQUFDO0FBQ3BCLFlBQUksU0FBUyxVQUFhLENBQUMsS0FBSyxTQUFTLEdBQUcsRUFBRztBQUMvQyxjQUFNLE1BQU0sVUFBVSxJQUFJO0FBQzFCLFlBQUksQ0FBQyxPQUFPLElBQUksV0FBVyxVQUFVLElBQUksUUFBUSxJQUFLO0FBQ3RELFlBQUksSUFBSSxTQUFVLFFBQU87QUFDekIsY0FBTSxDQUFDLElBQUksS0FBSyxVQUFVLEVBQUUsR0FBRyxLQUFLLFVBQVUsS0FBSyxDQUFDO0FBQ3BELGNBQU07QUFBQSxNQUNSO0FBQ0EsVUFBSSxDQUFDLElBQUs7QUFDVixVQUFJO0FBQ0YsY0FBTSxNQUFNLEdBQUcsSUFBSSxRQUFRLFFBQVEsR0FBRztBQUN0QyxRQUFBSyxlQUFjLEtBQUssTUFBTSxLQUFLLElBQUksR0FBRyxNQUFNO0FBQzNDLFFBQUFILFlBQVcsS0FBSyxJQUFJO0FBQ3BCLGVBQU87QUFBQSxNQUNULFNBQVMsS0FBSztBQUNaLGFBQUssS0FBSyw4REFBaUJLLEtBQUksSUFBSSxlQUFlLFFBQVEsSUFBSSxVQUFVLE9BQU8sR0FBRyxDQUFDLEVBQUU7QUFDckYsZUFBTztBQUFBLE1BQ1Q7QUFBQSxJQUNGO0FBQ0EsV0FBTztBQUFBLEVBQ1Q7QUFNQSxXQUFTLGFBQW1CO0FBQzFCLFFBQUksVUFBVSxLQUFNO0FBQ3BCLGlCQUFhLEtBQUs7QUFDbEIsWUFBUTtBQUFBLEVBQ1Y7QUFNQSxXQUFTLGdCQUFzQjtBQUM3QixRQUFJLFVBQVUsS0FBTTtBQUNwQixZQUFRLFdBQVcsTUFBTTtBQUN2QixjQUFRO0FBQ1IsV0FBSyxNQUFNO0FBQUEsSUFDYixHQUFHLGVBQWU7QUFDbEIsVUFBTSxRQUFRO0FBQUEsRUFDaEI7QUFPQSxXQUFTLGFBQTRCO0FBQ25DLGVBQVc7QUFDWCxRQUFJLE9BQU8sV0FBVyxFQUFHLFFBQU87QUFDaEMsVUFBTSxRQUFRLE9BQU8sT0FBTyxHQUFHLE9BQU8sTUFBTTtBQUM1QyxlQUFXLFFBQVEsTUFBTyxVQUFTLEtBQUssS0FBSyxHQUFHO0FBRWhELFVBQU0sUUFBUSxvQkFBSSxJQUFzQjtBQUN4QyxlQUFXLEVBQUUsS0FBSyxJQUFJLEtBQUssT0FBTztBQUNoQyxZQUFNLE9BQU8sS0FBSyxVQUFVLEdBQUc7QUFDL0IsWUFBTSxRQUFRLE1BQU0sSUFBSSxHQUFHO0FBQzNCLFVBQUksVUFBVSxPQUFXLE9BQU0sSUFBSSxLQUFLLENBQUMsSUFBSSxDQUFDO0FBQUEsVUFDekMsT0FBTSxLQUFLLElBQUk7QUFBQSxJQUN0QjtBQUdBLFVBQU0sU0FBUyxNQUFZO0FBQ3pCLGlCQUFXLEVBQUUsSUFBSSxLQUFLLE9BQU87QUFDM0IsY0FBTSxLQUFLLFNBQVMsUUFBUSxHQUFHO0FBQy9CLFlBQUksTUFBTSxFQUFHLFVBQVMsT0FBTyxJQUFJLENBQUM7QUFBQSxNQUNwQztBQUFBLElBQ0Y7QUFHQSxVQUFNLFFBQVEsWUFBMkI7QUFDdkMsVUFBSTtBQUNGLG1CQUFXLENBQUMsS0FBSyxLQUFLLEtBQUssT0FBTztBQUNoQyxnQkFBTSxXQUFXRCxPQUFLLFNBQVMsR0FBRyxHQUFHLFFBQVEsR0FBRyxNQUFNLElBQUksQ0FBQyxTQUFTLEdBQUcsSUFBSTtBQUFBLENBQUksRUFBRSxLQUFLLEVBQUUsR0FBRyxNQUFNO0FBQUEsUUFDbkc7QUFDQSxZQUFJLGNBQWMsT0FBTyxHQUFHO0FBQzFCLHFCQUFXLEVBQUUsUUFBUSxJQUFJLEtBQUssY0FBYyxPQUFPLEVBQUcsWUFBVyxRQUFRLEdBQUc7QUFDNUUsd0JBQWMsTUFBTTtBQUFBLFFBQ3RCO0FBQUEsTUFDRixTQUFTLEtBQUs7QUFDWixlQUFPLFFBQVEsR0FBRyxLQUFLO0FBQ3ZCLGFBQUssS0FBSyxzQ0FBYSxNQUFNLE1BQU0sd0NBQVUsZUFBZSxRQUFRLElBQUksVUFBVSxPQUFPLEdBQUcsQ0FBQyxFQUFFO0FBQUEsTUFDakcsVUFBRTtBQUNBLGVBQU87QUFBQSxNQUNUO0FBQUEsSUFDRjtBQUVBLGNBQVUsUUFBUSxLQUFLLE9BQU8sS0FBSztBQUNuQyxXQUFPO0FBQUEsRUFDVDtBQU1BLGlCQUFlLFFBQXVCO0FBQ3BDLFVBQU0sT0FBTyxXQUFXO0FBQ3hCLFVBQU07QUFBQSxFQUNSO0FBT0EsV0FBUyxLQUFLLE1BQTRCO0FBQ3hDLFFBQUksUUFBUTtBQUNaLGVBQVcsT0FBTyxNQUFNO0FBQ3RCLFlBQU0sTUFBTSxlQUFlLEdBQUc7QUFDOUIsVUFBSSxNQUFNLElBQUksR0FBRyxFQUFHO0FBQ3BCLFlBQU0sSUFBSSxHQUFHO0FBQ2IsYUFBTyxLQUFLLEVBQUUsS0FBSyxLQUFLLE9BQU8sSUFBSSxDQUFDLEVBQUUsQ0FBQztBQUN2QyxlQUFTO0FBQUEsSUFDWDtBQUNBLFFBQUksVUFBVSxFQUFHLFFBQU87QUFDeEIsUUFBSSxPQUFPLFVBQVUsZUFBZ0IsTUFBSyxXQUFXO0FBQUEsUUFDaEQsZUFBYztBQUNuQixXQUFPO0FBQUEsRUFDVDtBQUdBLFVBQVE7QUFDUixhQUFXQyxTQUFRLFdBQVcsRUFBRyx1QkFBc0JBLEtBQUk7QUFDM0QsZUFBYTtBQUViLFNBQU87QUFBQSxJQUNMLE9BQU8sTUFBNEI7QUFDakMsYUFBTyxLQUFLLElBQUk7QUFBQSxJQUNsQjtBQUFBLElBRUEsZUFBZSxNQUE0QjtBQUN6QyxhQUFPLEtBQUssSUFBSTtBQUFBLElBQ2xCO0FBQUEsSUFFQSxLQUFLLFFBQWdCLE9BQW9CLENBQUMsR0FBaUI7QUFDekQsWUFBTSxPQUFPLG9CQUFJLElBQVk7QUFDN0IsWUFBTSxNQUFvQixDQUFDO0FBRzNCLFlBQU0sT0FBTyxDQUFDLFFBQTBCO0FBQ3RDLFlBQUksSUFBSSxXQUFXLE9BQVE7QUFDM0IsWUFBSSxLQUFLLFdBQVcsVUFBYSxJQUFJLEtBQUssS0FBSyxPQUFRO0FBQ3ZELFlBQUksS0FBSyxTQUFTLFVBQWEsSUFBSSxLQUFLLEtBQUssS0FBTTtBQUNuRCxjQUFNLE1BQU0sZUFBZSxHQUFHO0FBQzlCLFlBQUksS0FBSyxJQUFJLEdBQUcsRUFBRztBQUNuQixhQUFLLElBQUksR0FBRztBQUNaLFlBQUksS0FBSyxHQUFHO0FBQUEsTUFDZDtBQUVBLGlCQUFXQSxTQUFRLFdBQVcsR0FBRztBQUMvQixjQUFNLFFBQVEsVUFBVUEsS0FBSTtBQUM1QixpQkFBUyxJQUFJLEdBQUcsSUFBSSxNQUFNLFFBQVEsS0FBSyxHQUFHO0FBQ3hDLGdCQUFNLE9BQU8sTUFBTSxDQUFDO0FBQ3BCLGNBQUksU0FBUyxVQUFhLEtBQUssS0FBSyxNQUFNLEdBQUk7QUFDOUMsZ0JBQU0sTUFBTSxVQUFVLElBQUk7QUFDMUIsY0FBSSxRQUFRLE1BQU07QUFDaEIsb0JBQVEsSUFBSSxHQUFHQSxLQUFJLElBQUksQ0FBQyxFQUFFO0FBQzFCO0FBQUEsVUFDRjtBQUNBLGVBQUssR0FBRztBQUFBLFFBQ1Y7QUFBQSxNQUNGO0FBQ0EsaUJBQVcsT0FBTyxTQUFVLE1BQUssR0FBRztBQUNwQyxpQkFBVyxRQUFRLE9BQVEsTUFBSyxLQUFLLEdBQUc7QUFFeEMsVUFBSSxLQUFLLENBQUMsR0FBRyxNQUFNLEVBQUUsS0FBSyxFQUFFLEVBQUU7QUFDOUIsYUFBTyxLQUFLLFVBQVUsVUFBYSxJQUFJLFNBQVMsS0FBSyxRQUFRLElBQUksTUFBTSxDQUFDLEtBQUssS0FBSyxJQUFJO0FBQUEsSUFDeEY7QUFBQSxJQUVBLGFBQWEsUUFBZ0IsS0FBc0I7QUFDakQsaUJBQVcsT0FBTyxRQUFRO0FBQ3hCLFlBQUksSUFBSSxJQUFJLFdBQVcsVUFBVSxJQUFJLElBQUksUUFBUSxLQUFLO0FBQ3BELGNBQUksSUFBSSxXQUFXO0FBQ25CLGlCQUFPO0FBQUEsUUFDVDtBQUFBLE1BQ0Y7QUFDQSxpQkFBVyxPQUFPLFVBQVU7QUFDMUIsWUFBSSxJQUFJLFdBQVcsVUFBVSxJQUFJLFFBQVEsS0FBSztBQUM1QyxjQUFJLFdBQVc7QUFDZix3QkFBYyxJQUFJLEdBQUcsTUFBTSxJQUFJLEdBQUcsSUFBSSxFQUFFLFFBQVEsSUFBSSxDQUFDO0FBQ3JELGlCQUFPO0FBQUEsUUFDVDtBQUFBLE1BQ0Y7QUFDQSxhQUFPLFdBQVcsUUFBUSxHQUFHO0FBQUEsSUFDL0I7QUFBQSxJQUVBLE1BQU0sV0FBVyxRQUFpQztBQUVoRCxZQUFNLE1BQU07QUFDWixVQUFJLFVBQVU7QUFPZCxZQUFNLE9BQU8sQ0FBQyxRQUE2QjtBQUN6QyxZQUFJLElBQUksV0FBVyxPQUFRLFFBQU87QUFDbEMsY0FBTSxPQUFPLGVBQWUsR0FBRyxDQUFDO0FBQ2hDLG1CQUFXO0FBQ1gsZUFBTztBQUFBLE1BQ1Q7QUFFQSxlQUFTLElBQUksT0FBTyxTQUFTLEdBQUcsS0FBSyxHQUFHLEtBQUssR0FBRztBQUM5QyxjQUFNLE9BQU8sT0FBTyxDQUFDO0FBQ3JCLFlBQUksU0FBUyxVQUFhLEtBQUssS0FBSyxHQUFHLEVBQUcsUUFBTyxPQUFPLEdBQUcsQ0FBQztBQUFBLE1BQzlEO0FBQ0EsZUFBUyxJQUFJLFNBQVMsU0FBUyxHQUFHLEtBQUssR0FBRyxLQUFLLEdBQUc7QUFDaEQsY0FBTSxNQUFNLFNBQVMsQ0FBQztBQUN0QixZQUFJLFFBQVEsVUFBYSxLQUFLLEdBQUcsRUFBRyxVQUFTLE9BQU8sR0FBRyxDQUFDO0FBQUEsTUFDMUQ7QUFHQSxpQkFBV0EsU0FBUSxXQUFXLEdBQUc7QUFDL0IsY0FBTSxPQUFPRCxPQUFLLFNBQVNDLEtBQUk7QUFDL0IsWUFBSTtBQUNKLFlBQUk7QUFDRixpQkFBT1AsY0FBYSxNQUFNLE1BQU07QUFBQSxRQUNsQyxRQUFRO0FBQ047QUFBQSxRQUNGO0FBQ0EsY0FBTSxRQUFRLEtBQUssTUFBTSxJQUFJO0FBQzdCLGNBQU0sT0FBaUIsQ0FBQztBQUN4QixZQUFJLE1BQU07QUFDVixtQkFBVyxRQUFRLE9BQU87QUFDeEIsY0FBSSxLQUFLLEtBQUssTUFBTSxHQUFJO0FBQ3hCLGdCQUFNLE1BQU0sVUFBVSxJQUFJO0FBQzFCLGNBQUksUUFBUSxRQUFRLElBQUksV0FBVyxRQUFRO0FBQ3pDLGtCQUFNO0FBQ04sa0JBQU0sT0FBTyxlQUFlLEdBQUcsQ0FBQztBQUNoQyx1QkFBVztBQUNYO0FBQUEsVUFDRjtBQUNBLGVBQUssS0FBSyxJQUFJO0FBQUEsUUFDaEI7QUFDQSxZQUFJLENBQUMsSUFBSztBQUNWLFlBQUk7QUFDRixnQkFBTSxNQUFNLEdBQUcsSUFBSSxRQUFRLFFBQVEsR0FBRztBQUN0QyxVQUFBSyxlQUFjLEtBQUssS0FBSyxJQUFJLENBQUMsU0FBUyxHQUFHLElBQUk7QUFBQSxDQUFJLEVBQUUsS0FBSyxFQUFFLEdBQUcsTUFBTTtBQUNuRSxVQUFBSCxZQUFXLEtBQUssSUFBSTtBQUFBLFFBQ3RCLFNBQVMsS0FBSztBQUNaLGVBQUssS0FBSyxxQkFBVyxNQUFNLHNCQUFPSyxLQUFJLElBQUksZUFBZSxRQUFRLElBQUksVUFBVSxPQUFPLEdBQUcsQ0FBQyxFQUFFO0FBQUEsUUFDOUY7QUFBQSxNQUNGO0FBQ0EsYUFBTztBQUFBLElBQ1Q7QUFBQSxJQUVBO0FBQUEsSUFFQSxRQUErRDtBQUM3RCxhQUFPLEVBQUUsVUFBVSxRQUFRLE1BQU0sVUFBVSxPQUFPLFFBQVEsT0FBTyxXQUFXLEVBQUUsT0FBTztBQUFBLElBQ3ZGO0FBQUEsSUFFQSxNQUFNLFFBQXVCO0FBQzNCLFVBQUksT0FBUTtBQUNaLGVBQVM7QUFDVCxpQkFBVztBQUNYLFlBQU0sTUFBTTtBQUFBLElBQ2Q7QUFBQSxFQUNGO0FBQ0Y7OztBQy9kQSxTQUFTLFNBQVMsSUFBZ0M7QUFDaEQsUUFBTSxVQUFVLEdBQUcsYUFBYSxVQUFhLEdBQUcsYUFBYSxPQUFPLEtBQUssT0FBTyxHQUFHLFFBQVE7QUFDM0YsUUFBTSxTQUFTLEdBQUcsWUFBWSxVQUFhLEdBQUcsWUFBWSxPQUFPLEtBQUssT0FBTyxHQUFHLE9BQU87QUFFdkYsTUFBSSxHQUFHLGNBQWMsYUFBYSxHQUFHLGNBQWMsZ0JBQWdCO0FBQ2pFLFFBQUksR0FBRyxpQkFBaUIsV0FBVyxZQUFZLEdBQUksUUFBTyxTQUFTLE9BQU87QUFDMUUsUUFBSSxHQUFHLGlCQUFpQixhQUFhLFdBQVcsR0FBSSxRQUFPLFdBQVcsTUFBTTtBQUM1RSxXQUFPO0FBQUEsRUFDVDtBQUNBLE1BQUksR0FBRyxjQUFjLFdBQVc7QUFDOUIsUUFBSSxZQUFZLEdBQUksUUFBTyxTQUFTLE9BQU87QUFDM0MsUUFBSSxXQUFXLEdBQUksUUFBTyxXQUFXLE1BQU07QUFDM0MsV0FBTztBQUFBLEVBQ1Q7QUFDQSxNQUFJLEdBQUcsY0FBYyxVQUFVO0FBQzdCLFFBQUksR0FBRyxnQkFBZ0Isa0JBQWtCLFlBQVksR0FBSSxRQUFPLFNBQVMsT0FBTztBQUNoRixRQUFJLEdBQUcsZ0JBQWdCLG1CQUFtQixXQUFXLEdBQUksUUFBTyxXQUFXLE1BQU07QUFDakYsV0FBTztBQUFBLEVBQ1Q7QUFDQSxTQUFPO0FBQ1Q7QUFRQSxTQUFTLE9BQU8sSUFBaUIsU0FBMEI7QUFDekQsTUFBSSxHQUFHLGNBQWMsZUFBZ0IsUUFBTztBQUM1QyxNQUFJLFlBQVksR0FBSSxRQUFPO0FBQzNCLFNBQU8sT0FBTyxHQUFHLFdBQVcsRUFBRSxNQUFNLFdBQVcsT0FBTyxHQUFHLFFBQVEsV0FBVyxFQUFFLE1BQU07QUFDdEY7QUFPQSxTQUFTLFFBQVEsSUFBMEI7QUFDekMsUUFBTSxTQUFTLE9BQU8sR0FBRyxnQkFBZ0IsWUFBWSxHQUFHLFlBQVksS0FBSyxNQUFNO0FBQy9FLFFBQU0sVUFBVSxHQUFHO0FBQ25CLE1BQUksTUFBTSxRQUFRLE9BQU8sRUFBRyxRQUFPLFFBQVEsV0FBVyxLQUFLLENBQUM7QUFDNUQsTUFBSSxPQUFPLFlBQVksU0FBVSxRQUFPLFFBQVEsS0FBSyxNQUFNLE1BQU0sQ0FBQztBQUNsRSxTQUFPLFlBQVksVUFBYSxZQUFZLE9BQU8sQ0FBQyxTQUFTO0FBQy9EO0FBT08sU0FBUyxjQUFjLFNBQWtDO0FBQzlELFFBQU0sRUFBRSxRQUFRLE1BQU0sVUFBVSxTQUFTLElBQUksSUFBSTtBQVFqRCxXQUFTLGNBQWMsSUFBaUIsUUFBc0I7QUFDNUQsVUFBTSxNQUFNLGFBQWEsSUFBSSxRQUFRLE1BQU0sRUFBRSxRQUFRLENBQUM7QUFDdEQsUUFBSSxPQUFPLEtBQUssVUFBVSxFQUFFO0FBQzVCLFFBQUksT0FBTyxDQUFDLFNBQVM7QUFDckIsUUFBSSxNQUFNLE9BQU8sR0FBRyxTQUFTLFlBQVksR0FBRyxTQUFTLEtBQUssR0FBRyxPQUFPLElBQUk7QUFDeEUsU0FBSyxPQUFPLENBQUMsR0FBRyxDQUFDO0FBQUEsRUFDbkI7QUFRQSxXQUFTLGFBQWEsSUFBaUIsUUFBc0I7QUFDM0QsUUFBSSxHQUFHLGdCQUFnQixrQkFBa0IsR0FBRyxnQkFBZ0IsZ0JBQWlCO0FBQzdFLFVBQU0sTUFBTSxHQUFHLGVBQWUsVUFBYSxHQUFHLGVBQWUsT0FBTyxLQUFLLE9BQU8sR0FBRyxVQUFVO0FBQzdGLFFBQUksUUFBUSxHQUFJO0FBQ2hCLFNBQUssYUFBYSxRQUFRLEdBQUc7QUFBQSxFQUMvQjtBQU9BLFdBQVMsT0FBTyxJQUF1QjtBQUNyQyxVQUFNLFNBQVMsU0FBUyxFQUFFO0FBQzFCLFFBQUksV0FBVyxLQUFNO0FBQ3JCLFFBQUksQ0FBQyxPQUFPLFFBQVEsTUFBTSxFQUFHO0FBRTdCLFFBQUksR0FBRyxjQUFjLFVBQVU7QUFDN0IsbUJBQWEsSUFBSSxNQUFNO0FBQ3ZCO0FBQUEsSUFDRjtBQUNBLFFBQUksR0FBRyxjQUFjLFdBQVc7QUFDOUIsb0JBQWMsSUFBSSxNQUFNO0FBQ3hCO0FBQUEsSUFDRjtBQUNBLFFBQUksR0FBRyxjQUFjLGFBQWEsR0FBRyxjQUFjLGVBQWdCO0FBQ25FLFFBQUksT0FBTyxJQUFJLE9BQU8sS0FBSyxRQUFRLEVBQUUsRUFBRztBQUV4QyxVQUFNLE1BQU0sYUFBYSxJQUFJLFFBQVEsTUFBTSxFQUFFLFFBQVEsQ0FBQztBQUV0RCxRQUFJLEtBQUssT0FBTyxDQUFDLEdBQUcsQ0FBQyxJQUFJLEdBQUc7QUFDMUIsV0FBSyxNQUFNLEdBQUcsTUFBTSxLQUFLLElBQUksR0FBRyxLQUFLLElBQUksSUFBSSxJQUFJLElBQUksR0FBRyxNQUFNLElBQUksSUFBSSxFQUFFO0FBQ3hFLGVBQVMsR0FBRztBQUFBLElBQ2Q7QUFBQSxFQUNGO0FBRUEsU0FBTztBQUFBLElBQ0wsUUFBUSxJQUF1QjtBQUM3QixVQUFJO0FBQ0YsZUFBTyxFQUFFO0FBQUEsTUFDWCxTQUFTLE9BQU87QUFDZCxhQUFLLEtBQUsseURBQVksaUJBQWlCLFFBQVEsTUFBTSxVQUFVLE9BQU8sS0FBSyxDQUFDLEVBQUU7QUFBQSxNQUNoRjtBQUFBLElBQ0Y7QUFBQSxFQUNGO0FBQ0Y7OztBQ3pDQSxJQUFNLGlCQUFpRCxFQUFFLE9BQU8sS0FBSyxTQUFTLEtBQUssV0FBVyxHQUFHO0FBTzFGLFNBQVMsa0JBQWtCLFNBQTBDO0FBQzFFLFFBQU0sTUFBTSxRQUFRLE9BQU8sS0FBSztBQUNoQyxRQUFNLE1BQU0sUUFBUTtBQUNwQixRQUFNLE1BQU0sUUFBUSxXQUFXLFFBQVk7QUFFM0MsUUFBTSxTQUFTLGtCQUFrQixFQUFFLFNBQVMsS0FBSyxVQUFVLFFBQVEsVUFBVSxLQUFLLElBQUksQ0FBQztBQUN2RixRQUFNLE9BQU8sU0FBUyxFQUFFLFNBQVMsS0FBSyxLQUFLLElBQUksQ0FBQztBQUNoRCxRQUFNLFVBQVUsWUFBWSxFQUFFLFNBQVMsS0FBSyxJQUFJLENBQUM7QUFDakQsUUFBTSxPQUFPLFNBQVMsRUFBRSxTQUFTLEtBQUssSUFBSSxDQUFDO0FBQzNDLFFBQU0sUUFBUSxZQUFZLEVBQUUsU0FBUyxLQUFLLEtBQUssSUFBSSxDQUFDO0FBR3BELE1BQUksVUFBa0U7QUFFdEUsTUFBSSxVQUFVO0FBRWQsTUFBSSxPQUE4QztBQUVsRCxRQUFNLFdBQVcscUJBQXFCO0FBQUEsSUFDcEM7QUFBQSxJQUNBO0FBQUEsSUFDQTtBQUFBLElBQ0EsT0FDRSxRQUFRLFVBQ1AsWUFBWTtBQUNYLFlBQU0sSUFBSSxNQUFNLHVGQUFzQjtBQUFBLElBQ3hDO0FBQUEsSUFDRixRQUFRLFFBQVEsVUFBVTtBQUFBLElBQzFCLFVBQVUsUUFBUTtBQUFBLElBQ2xCLG1CQUFtQixRQUFRO0FBQUEsSUFDM0IsT0FBTyxRQUFRO0FBQUEsSUFDZjtBQUFBLElBQ0EsU0FBUyxRQUFRO0FBQUEsSUFDakI7QUFBQSxFQUNGLENBQUM7QUFFRCxXQUFTLFdBQVcsQ0FBQyxhQUFxQztBQUN4RCxjQUFVLEVBQUUsUUFBUSxTQUFTLFFBQVEsTUFBTSxTQUFTLE1BQU0sT0FBTyxTQUFTLE1BQU07QUFBQSxFQUNsRixDQUFDO0FBQ0QsV0FBUyxPQUFPLENBQUMsU0FBZTtBQUM5QixjQUFVLEtBQUssSUFBSSxHQUFHLFVBQVUsQ0FBQztBQUNqQyxRQUFJLFNBQVMsV0FBVyxLQUFLLE9BQVEsV0FBVTtBQUMvQyxXQUFPLEVBQUUsUUFBUSxLQUFLLFFBQVEsSUFBSSxJQUFJLEVBQUU7QUFBQSxFQUMxQyxDQUFDO0FBRUQsUUFBTSxVQUFVLGNBQWM7QUFBQSxJQUM1QjtBQUFBLElBQ0E7QUFBQSxJQUNBLFVBQVUsUUFBUSxhQUFhLE1BQU07QUFBQSxJQUFDO0FBQUEsSUFDdEMsU0FBUyxRQUFRO0FBQUEsSUFDakI7QUFBQSxFQUNGLENBQUM7QUFRRCxXQUFTLGdCQUFnQixRQUFnQixRQUE4QjtBQUNyRSxlQUFXO0FBQ1gsYUFBUyxRQUFRLEVBQUUsUUFBUSxPQUFPLENBQUM7QUFBQSxFQUNyQztBQU9BLFdBQVMsUUFBUSxRQUEyQjtBQUMxQyxVQUFNLFFBQVEsT0FBTyxLQUFLLEVBQUUsS0FBSyxDQUFDLFNBQVMsS0FBSyxXQUFXLE1BQU07QUFDakUsUUFBSSxPQUFPO0FBQ1QsYUFBTztBQUFBLFFBQ0wsTUFBTSxNQUFNO0FBQUEsUUFDWixPQUFPLE1BQU07QUFBQSxRQUNiLGVBQWUsTUFBTTtBQUFBLFFBQ3JCLGdCQUFnQixNQUFNO0FBQUEsUUFDdEIsZUFBZSxNQUFNO0FBQUEsUUFDckIsZ0JBQWdCLE1BQU07QUFBQSxNQUN4QjtBQUFBLElBQ0Y7QUFDQSxXQUFPO0FBQUEsTUFDTCxNQUFNLE9BQU8sUUFBUSxNQUFNO0FBQUEsTUFDM0IsT0FBTyxPQUFPLFNBQVMsTUFBTTtBQUFBLE1BQzdCLGVBQWU7QUFBQSxNQUNmLGdCQUFnQjtBQUFBLE1BQ2hCLGVBQWU7QUFBQSxNQUNmLGdCQUFnQjtBQUFBLElBQ2xCO0FBQUEsRUFDRjtBQUVBLFNBQU87QUFBQSxJQUNMO0FBQUEsSUFDQTtBQUFBLElBQ0E7QUFBQSxJQUNBO0FBQUEsSUFDQTtBQUFBLElBQ0E7QUFBQSxJQUNBO0FBQUEsSUFFQSxRQUFjO0FBRVosWUFBTSxRQUFRLG9CQUFJLElBQVk7QUFDOUIsWUFBTSxRQUFRLE9BQU8sWUFBWTtBQUNqQyxVQUFJLFVBQVUsR0FBSSxPQUFNLElBQUksS0FBSztBQUNqQyxpQkFBVyxRQUFRLE9BQU8sS0FBSyxFQUFHLEtBQUksS0FBSyxLQUFNLE9BQU0sSUFBSSxLQUFLLE1BQU07QUFDdEUsaUJBQVcsVUFBVSxNQUFPLGlCQUFnQixRQUFRLFNBQVM7QUFDN0QsVUFBSSxNQUFNLE9BQU8sRUFBRyxNQUFLLEtBQUssaUNBQVEsTUFBTSxJQUFJLCtEQUFhO0FBQUEsSUFDL0Q7QUFBQSxJQUVBLGVBQWUsTUFBYyxJQUFrQjtBQUU3QyxZQUFNLFFBQVEsb0JBQUksSUFBWTtBQUM5QixZQUFNLFFBQVEsT0FBTyxZQUFZO0FBQ2pDLFVBQUksVUFBVSxHQUFJLE9BQU0sSUFBSSxLQUFLO0FBQ2pDLGlCQUFXLFFBQVEsT0FBTyxLQUFLLEVBQUcsS0FBSSxLQUFLLEtBQU0sT0FBTSxJQUFJLEtBQUssTUFBTTtBQUN0RSxVQUFJLE1BQU0sU0FBUyxFQUFHO0FBQ3RCLGlCQUFXLFVBQVUsT0FBTztBQUUxQixhQUFLLE9BQU8sRUFBRSxRQUFRLElBQUksSUFBSSxRQUFRLDRCQUFRLFFBQVEsTUFBTSxNQUFNLElBQUksSUFBSSxZQUFZLENBQUM7QUFDdkYsd0JBQWdCLFFBQVEsV0FBVztBQUFBLE1BQ3JDO0FBQ0EsV0FBSztBQUFBLFFBQ0gsT0FBTyx3Q0FBVSxLQUFLLE9BQU8sS0FBSyxRQUFRLEdBQUksQ0FBQyxrQ0FBUyxNQUFNLElBQUksMkVBQWU7QUFBQSxNQUNuRjtBQUFBLElBQ0Y7QUFBQSxJQUVBLFVBQVUsUUFBZ0IsT0FBMEQ7QUFDbEYsVUFBSSxVQUFVO0FBQ2QsVUFBSSxrQkFBa0I7QUFDdEIsVUFBSSxNQUFNLFNBQVMsTUFBTTtBQUN2QixjQUFNLFNBQVMsT0FBTyxVQUFVLE1BQU07QUFDdEMsa0JBQVUsV0FBVyxPQUFPO0FBQzVCLFlBQUksT0FBTyxTQUFTO0FBQ2xCLDBCQUFnQixRQUFRLE9BQU87QUFDL0IsNEJBQWtCO0FBQUEsUUFDcEI7QUFBQSxNQUNGLFdBQVcsTUFBTSxTQUFTLE9BQU87QUFDL0Isa0JBQVUsT0FBTyxXQUFXLE1BQU0sRUFBRSxXQUFXO0FBQUEsTUFDakQ7QUFDQSxVQUFJLE1BQU0sVUFBVSxLQUFNLFdBQVUsT0FBTyxXQUFXLE1BQU0sRUFBRSxXQUFXO0FBQUEsZUFDaEUsTUFBTSxVQUFVLE1BQU8sV0FBVSxPQUFPLFlBQVksTUFBTSxFQUFFLFdBQVc7QUFFaEYsWUFBTSxRQUFRLFFBQVEsTUFBTTtBQUU1QixXQUFLO0FBQUEsUUFDSDtBQUFBLFVBQ0UsNEJBQVEsTUFBTSxnQkFBTSxNQUFNLE9BQU8sV0FBTSxRQUFHLFdBQU0sTUFBTSxRQUFRLFdBQU0sUUFBRyxHQUFHLFVBQVUsbUNBQVUsZ0NBQU87QUFBQSxRQUN2RztBQUFBLE1BQ0Y7QUFDQSxhQUFPLEVBQUUsUUFBUSxNQUFNLE1BQU0sTUFBTSxPQUFPLE1BQU0sT0FBTyxTQUFTLGlCQUFpQixNQUFNO0FBQUEsSUFDekY7QUFBQSxJQUVBLGdCQUE4QjtBQUM1QixhQUFPLEVBQUUsU0FBUyxTQUFTLEtBQUs7QUFBQSxJQUNsQztBQUFBLElBRUEsTUFBTSxXQUFXLFFBQWdCLE1BQU0sT0FBOEI7QUFDbkUsWUFBTSxVQUFVLE1BQU0sS0FBSyxXQUFXLE1BQU07QUFDNUMsWUFBTSxpQkFBaUIsUUFBUSxPQUFPLE1BQU07QUFDNUMsWUFBTSxjQUFjLEtBQUssTUFBTSxNQUFNO0FBQ3JDLFlBQU0sT0FBTyxFQUFFLFFBQVEsZUFBZSxRQUFRLFNBQVMsU0FBUyxnQkFBZ0IsTUFBTSxhQUFhLElBQUksQ0FBQztBQUN4RyxXQUFLO0FBQUEsUUFDSDtBQUFBLFVBQ0Usd0NBQVUsTUFBTSxzQkFBTyxPQUFPLDZCQUFTLGlCQUFpQixpQkFBTyxRQUFHLHNCQUFPLFdBQVc7QUFBQSxRQUN0RjtBQUFBLE1BQ0Y7QUFDQSxhQUFPLEVBQUUsUUFBUSxTQUFTLFNBQVMsZ0JBQWdCLE1BQU0sWUFBWTtBQUFBLElBQ3ZFO0FBQUEsSUFFQSxNQUFNLE9BQXNCO0FBQzFCLFlBQU0sU0FBUyxLQUFLO0FBQUEsSUFDdEI7QUFBQSxJQUVBLE1BQU0sUUFBdUI7QUFDM0IsWUFBTSxLQUFLLE1BQU07QUFBQSxJQUNuQjtBQUFBLEVBQ0Y7QUFDRjs7O0FDNVJPLElBQU0sT0FBTztBQUdiLElBQU0sU0FBUyxDQUFDLFdBQVc7QUFHbEMsSUFBTSxTQUFTO0FBTVIsU0FBUyxNQUFNLEtBQXdCO0FBQzVDLFFBQU0sU0FBUyxhQUFhLEVBQUUsS0FBSyxJQUFJLENBQUM7QUFDeEMsUUFBTSxNQUFNLE9BQU8sTUFBTSxNQUFNO0FBQy9CLFFBQU0sVUFBVSxjQUFjLFFBQVE7QUFBQTtBQUFBLElBRXBDLFFBQVEsTUFBTSxTQUFTO0FBQUEsRUFDekIsQ0FBQztBQUdELFFBQU0sV0FBVyxRQUFRLE9BQU8sRUFBRTtBQUNsQyxRQUFNLFVBQVUsa0JBQWtCO0FBQUE7QUFBQSxJQUVoQyxVQUFVLE1BQU0sUUFBUSxPQUFPLEVBQUUsT0FBTztBQUFBLElBQ3hDLFNBQVMsU0FBUztBQUFBLElBQ2xCLEtBQUssT0FBTyxNQUFNLE9BQU87QUFBQTtBQUFBLElBRXpCLE9BQU8sT0FBTyxRQUFRLFNBQVM7QUFDN0IsWUFBTSxXQUFXLFFBQVEsU0FBUztBQUNsQyxVQUFJLE9BQU8sV0FBVyxRQUFRLEdBQUc7QUFDL0IsZUFBTyxrQkFBa0IsVUFBVSxPQUFPLE1BQU0sU0FBUyxNQUFNLEdBQUcsRUFBRSxLQUFLLEtBQUssS0FBSyxPQUFPLEtBQUssTUFBTSxDQUFDO0FBQUEsTUFDeEc7QUFDQSxVQUFJLE9BQU8sV0FBVyxVQUFVLEdBQUc7QUFDakMsZUFBTyxtQkFBbUIsVUFBVSxPQUFPLE1BQU0sV0FBVyxNQUFNLEdBQUc7QUFBQSxVQUNuRSxLQUFLLEtBQUs7QUFBQSxVQUNWLE9BQU8sS0FBSztBQUFBLFFBQ2QsQ0FBQztBQUFBLE1BQ0g7QUFDQSxZQUFNLElBQUksTUFBTSwyQ0FBYSxNQUFNLEVBQUU7QUFBQSxJQUN2QztBQUFBLEVBQ0YsQ0FBQztBQUVELFFBQU0sWUFBWSxJQUFJO0FBQ3RCLE1BQUksQ0FBQyxXQUFXO0FBQ2QsUUFBSSxLQUFLLGlLQUE4QztBQUFBLEVBQ3pELE9BQU87QUFDTCxtQkFBZTtBQUFBLE1BQ2I7QUFBQSxNQUNBLFFBQVEsQ0FBQyxTQUFTLFVBQVUsSUFBSSxPQUFPLFNBQVMsS0FBSztBQUFBLE1BQ3JELFFBQVE7QUFBQSxNQUNSO0FBQUEsTUFDQTtBQUFBLElBQ0YsQ0FBQztBQUFBLEVBQ0g7QUFJQSxRQUFNLE9BQU8sa0JBQWtCO0FBQUEsSUFDN0IsVUFBVSxNQUFNLFFBQVEsU0FBUztBQUFBLElBQ2pDLFdBQVcsU0FBUztBQUFBLElBQ3BCLFNBQVMsQ0FBQyxPQUFPO0FBRWYsY0FBUSxRQUFRLFFBQVEsRUFBRTtBQUFBLElBQzVCO0FBQUE7QUFBQTtBQUFBLElBR0EsU0FBUyxNQUFNLFFBQVEsTUFBTTtBQUFBLElBQzdCLGFBQWEsQ0FBQyxFQUFFLE1BQU0sR0FBRyxNQUFNLFFBQVEsZUFBZSxNQUFNLEVBQUU7QUFBQSxJQUM5RCxLQUFLLE9BQU8sTUFBTSxTQUFTO0FBQUEsRUFDN0IsQ0FBQztBQUVELE1BQUk7QUFBQSxJQUNGLE1BQU0sTUFBTTtBQUVWLFdBQUssUUFBUSxNQUFNO0FBQUEsSUFDckI7QUFBQSxJQUNBO0FBQUEsRUFDRjtBQUVBLE1BQUksT0FBTyxNQUFNO0FBR2YsU0FBSyxRQUFRLE1BQU0sRUFBRSxLQUFLLE1BQU0sUUFBUSxNQUFNLENBQUM7QUFDL0MsV0FBTyxNQUFNO0FBQ1gsY0FBUSxLQUFLO0FBQUEsSUFDZjtBQUFBLEVBQ0YsR0FBRyw2QkFBbUI7QUFFdEIsTUFBSSxPQUFPLE1BQU07QUFFZixTQUFLLE1BQU07QUFDWCxXQUFPLE1BQU07QUFDWCxXQUFLLEtBQUssS0FBSztBQUFBLElBQ2pCO0FBQUEsRUFDRixHQUFHLHVDQUFtQjtBQUN4QjsiLAogICJuYW1lcyI6IFsiam9pbiIsICJuYW1lIiwgImpvaW4iLCAic3Bhd24iLCAicm1TeW5jIiwgImFwcGVuZEZpbGVTeW5jIiwgIm1rZGlyU3luYyIsICJqb2luIiwgImpvaW4iLCAiam9pbiIsICJqb2luIiwgIm1rZGlyU3luYyIsICJhcHBlbmRGaWxlU3luYyIsICJuYW1lIiwgImV4aXN0c1N5bmMiLCAicmVhZEZpbGVTeW5jIiwgImpvaW4iLCAicmVhZEZpbGVTeW5jIiwgImpvaW4iLCAiZXhpc3RzU3luYyIsICJob3N0T2YiLCAiZXhpc3RzU3luYyIsICJ1bmxpbmtTeW5jIiwgImpvaW4iLCAiam9pbiIsICJleGlzdHNTeW5jIiwgInVubGlua1N5bmMiLCAic3Bhd24iLCAicm1TeW5jIiwgIm5hbWUiLCAiZXhpc3RzU3luYyIsICJqb2luIiwgImpvaW4iLCAiZXhpc3RzU3luYyIsICJhcHBlbmRGaWxlU3luYyIsICJta2RpclN5bmMiLCAicmVhZEZpbGVTeW5jIiwgImpvaW4iLCAiam9pbiIsICJta2RpclN5bmMiLCAiYXBwZW5kRmlsZVN5bmMiLCAicmVhZEZpbGVTeW5jIiwgInNsZWVwIiwgImV4aXN0c1N5bmMiLCAiam9pbiIsICJudW1iZXJPck51bGwiLCAiam9pbiIsICJleGlzdHNTeW5jIiwgIm1rZGlyU3luYyIsICJyZWFkRmlsZVN5bmMiLCAicmVhZGRpclN5bmMiLCAicmVuYW1lU3luYyIsICJzdGF0U3luYyIsICJ1bmxpbmtTeW5jIiwgIndyaXRlRmlsZVN5bmMiLCAiam9pbiIsICJuYW1lIl0KfQo=
